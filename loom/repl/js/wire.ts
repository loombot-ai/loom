import { setChildLimits } from "../sendable.ts";
import { valueError } from "./value.ts";
// The two channels this process speaks to anything outside itself.
//
// `emit` sends one JSON event on THE PROTOCOL CHANNEL — a WebSocket to the harness's bridge — and `call`
// POSTs to that bridge. Every effect the repl has beyond its own memory leaves through one of those two,
// which is why they are a module of their own: a reader asking what this program can reach gets the
// whole answer here.
//
// NEITHER IS STDIO any more (tracking:repl-protocol-shares-stdio). Frames used to be lines on fd 1 and
// requests lines on fd 0, which every process the agent spawns inherits: a grandchild printing a
// result-shaped line ended an exec with a value of its choosing, and ordinary `.spawn()` output vanished.
// Now stdout is plain output the harness captures, and stdin carries one line — the credentials, read by
// `connect()` before any agent code runs — and is then at EOF for good.
//
// And the credentials are in NO environment: `Deno.env` is what every child inherits, and the token is
// the one `call` presents — spawn, purge, every tool. They live in this module's memory only.

let BRIDGE_URL = "";
let TOKEN = "";
let socket: WebSocket | undefined;
const queue: string[] = [];

/** One event, in order with every other — `console.log` lines and the `result` after them are one stream. */
export function emit(ev: Record<string, unknown>): void {
  for (const line of frames(ev)) {
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(line);
      track(line);
    } else queue.push(line);
  }
}

// ── what the socket has not written yet ──────────────────────────────────────────
// `socket.send` only QUEUES: the write is an async op, so a `Deno.exit` in the same tick ended the process
// with the frames still in memory. Measured 2026-09-25: 200 `console.log` lines then `Deno.exit(0)` put 0
// of them in the log; the stdio wire this replaced wrote fd 1 synchronously and put 200. `bufferedAmount`
// is the byte count still unwritten, and frames complete in order, so the unsent ones are exactly the
// newest frames whose sizes add up to it. `sent` keeps just enough of the tail to name them.
const sent: { line: string; bytes: number }[] = [];
let sentBytes = 0;

function track(line: string): void {
  const bytes = utf8Length(line);
  sent.push({ line, bytes });
  sentBytes += bytes;
  const pending = socket?.bufferedAmount ?? 0;
  while (sent.length && sentBytes - sent[0].bytes >= pending) sentBytes -= sent.shift()!.bytes;
}

/** UTF-8 length without encoding: what `bufferedAmount` counts a string frame in. */
function utf8Length(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      n += 4; // a surrogate pair is one 4-byte code point
      i++;
    } else n += 3;
  }
  return n;
}

/** Every frame not yet on the wire — the pre-connect queue, then the socket's unwritten tail. */
function unsent(): string[] {
  const out = [...queue];
  let pending = socket?.bufferedAmount ?? 0;
  let i = sent.length;
  while (pending > 0 && i > 0) pending -= sent[--i].bytes;
  return out.concat(sent.slice(i).map((f) => f.line));
}

/**
 * `Deno.exit`, made to keep what was logged before it. Its meaning is unchanged — it ends the repl, NOW, and
 * no statement after it runs — but the `output` frames the socket had not yet written are first put on
 * fd 1 synchronously, which the harness captures into the same log (`proc.ts` `#readOutput`). Written out
 * rather than drained: a drain is asynchronous, so the caller's next statements would run during it, and a
 * dead socket would need a timeout; a synchronous write has neither problem. An unsent `result` has nowhere
 * to go — the harness reports the death as "repl died", as it always did.
 */
function exitKeepingOutput(realExit: (code?: number) => never): (code?: number) => never {
  return (code?: number): never => {
    try {
      const enc = new TextEncoder();
      for (const line of unsent()) {
        const ev = JSON.parse(line);
        if (ev?.event !== "output" || typeof ev.text !== "string") continue;
        const bytes = enc.encode(ev.text);
        for (let off = 0; off < bytes.length;) off += Deno.stdout.writeSync(bytes.subarray(off));
      }
    } catch { /* stdout closed: exiting matters more than the last lines */ }
    return realExit(code);
  };
}

/**
 * The largest frame the harness's end of the channel ACCEPTS — Deno's WebSocket server refuses a message
 * over 64 MiB by closing the connection, and this process exits when its socket closes.
 *
 * Measured 2026-09-25: `return "x".repeat(N)` delivered at N = 64 MiB - 200 and KILLED the repl at 64 MiB - 60
 * (the frame's JSON wrapper is ~80 bytes): every global, loaded tool and sibling exec gone, and the only
 * word the agent got was "repl died". The stdio wire this replaced had no such ceiling.
 */
const MAX_FRAME = 64 * 1024 * 1024;

/**
 * One event as the frames that carry it, none over `max` bytes.
 *
 * - An `output` line too big for one frame is SPLIT across several — nothing is lost, and each piece
 *   lands in the log as a line of its own.
 * - A `result` too big is REFUSED, as a value error naming the size: the body ran, and a result cannot be
 *   split without the harness learning to reassemble one. An oversized ERROR keeps its head.
 */
export function frames(ev: Record<string, unknown>, max = MAX_FRAME): string[] {
  const line = JSON.stringify(ev);
  // A UTF-16 unit is at most 3 bytes of UTF-8, so the exact count is only paid near the limit.
  if (line.length * 3 <= max) return [line];
  const bytes = new TextEncoder().encode(line).length;
  if (bytes <= max) return [line];
  const mib = (bytes / 1024 / 1024).toFixed(1);
  const cap = (max / 1024 / 1024).toFixed(0) + " MiB";
  if (ev.event === "output" && typeof ev.text === "string" && ev.text.length > 1) {
    let mid = ev.text.length >> 1;
    const c = ev.text.charCodeAt(mid);
    if (c >= 0xdc00 && c <= 0xdfff) mid++; // never between the halves of a surrogate pair
    return [
      ...frames({ ...ev, text: ev.text.slice(0, mid) }, max),
      ...frames({ ...ev, text: ev.text.slice(mid) }, max),
    ];
  }
  // `background` is the same KIND of thing as `result` — a value on its way to the agent — so it is
  // refused or trimmed by the same rules, and only the event's NAME is carried through, since it names
  // no exec. A value nobody holds is not smaller than one that is held.
  if ((ev.event === "result" || ev.event === "background") && ev.parts) {
    return [JSON.stringify({
      event: ev.event,
      id: ev.id,
      error: valueError(
        `it is ${mib} MiB as sent, and one result carries at most ${cap}. Write it to a file and ` +
          `return the path, or return a slice`,
      ),
    })];
  }
  if ((ev.event === "result" || ev.event === "background") && typeof ev.error === "string") {
    const head = ev.error.slice(0, Math.max(0, Math.floor(max / 8) - 200));
    return [JSON.stringify({
      event: ev.event,
      id: ev.id,
      error: head +
        `\n[loom] error truncated: it was ${mib} MiB, and one result carries at most ${cap}`,
    })];
  }
  return [line]; // nothing smaller to say; the harness refuses it and the death is reported
}

// deno-lint-ignore no-explicit-any
export async function call(path: string, payload: unknown): Promise<any> {
  const res = await fetch(BRIDGE_URL + path, {
    method: "POST",
    headers: { "content-type": "application/json", "X-Loom-Token": TOKEN },
    body: JSON.stringify(payload),
  });
  const r = await res.json();
  if (r && r.ok === false) throw new Error(r.error ?? `${path} failed`);
  return r;
}

/**
 * Read the credentials off stdin (one JSON line, then EOF), connect the channel, and hand every request
 * to `onRequest`. Only `js_repl.ts`'s `import.meta.main` block calls this, so importing the repl — from a
 * test, say — reads nothing, connects nothing and redirects nothing.
 *
 * The socket closing means the harness is gone or has let this repl go, and the process goes with it:
 * an exec still running has nobody left to deliver to.
 */
export async function connect(
  onRequest: (req: Record<string, unknown>) => void,
  // deno-lint-ignore no-explicit-any
  onHello: (hello: any) => void = () => {},
  // Run on the socket closing, just before the exit — synchronous, since nothing after it is awaited.
  onClose: () => void = () => {},
): Promise<void> {
  const hello = JSON.parse(await new Response(Deno.stdin.readable).text());
  onHello(hello);
  BRIDGE_URL = String(hello.bridgeUrl ?? "");
  TOKEN = String(hello.token ?? "");
  // The provider's attachment limits ride the same line: one channel for a child's configuration.
  setChildLimits(hello.limits);
  redirectConsole();
  const url = String(hello.channelUrl ?? "").replace(/^http/, "ws") + "/repl/connect";
  const ws = new WebSocket(url, { headers: { "X-Loom-Token": String(hello.channelToken ?? "") } });
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = (e) =>
      reject(new Error("repl channel: " + ((e as ErrorEvent).message ?? "refused")));
  });
  socket = ws;
  for (const line of queue.splice(0)) {
    ws.send(line);
    track(line);
  }
  // Agent code's `Deno.exit` too: nothing it logged just before may be lost. See `exitKeepingOutput`.
  Deno.exit = exitKeepingOutput(Deno.exit.bind(Deno));
  ws.onmessage = (e) => {
    try {
      onRequest(JSON.parse(String(e.data)));
    } catch { /* a request that is not JSON is dropped */ }
  };
  ws.onclose = () => {
    try {
      onClose();
    } finally {
      Deno.exit(0);
    }
  };
}

// ── output ────────────────────────────────────────────────────────────────────
// Deno.inspect, not JSON.stringify: it renders our namespace objects via their
// customInspect, and doesn't throw on cycles or BigInt.
const fmt = (a: unknown) =>
  typeof a === "string" ? a : Deno.inspect(a, { depth: 4, colors: false });
// `console.log` IS the output verb — no loom-specific `print`. Plain JavaScript, the
// name JS already has, and one less thing for the prompt to teach.
//
// On the CHANNEL, not on stdout, although stdout is plain output too now: the channel is what keeps a
// line ordered with the value returned after it, and two streams could not promise that. The price: a
// line logged just before a SYNCHRONOUS spin is not sent until the event loop runs again, where the old
// `writeSync` to fd 1 got it out at once.
function emitLine(...args: unknown[]): void {
  emit({ event: "output", text: args.map(fmt).join(" ") + "\n" });
}
function redirectConsole(): void {
  console.log = emitLine;
  console.info = emitLine;
  console.warn = emitLine;
  console.debug = emitLine;
  // console.error is left alone: real stderr, drained to a log file, never context.
}
