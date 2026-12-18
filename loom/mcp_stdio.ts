// loom's own STDIO transport for an MCP server: the SDK's documented `Transport` interface, over a child
// loom spawns itself with `Deno.Command`.
//
// WHY IT EXISTS: the exit STATUS. The SDK's `StdioClientTransport` sees its child end and calls
// `onclose()` with nothing — the same call its own `close()` makes — and exposes no documented way to
// read the code. Reading its private `_process` was ruled out (Xiaohu, 2026-09-29: a test that catches a
// rename does not make a field documented). Owning the child makes `exited` vs `failed (code 3)` loom's
// own fact. Serialising and parsing are the SDK's (`serializeMessage`, `deserializeMessage`, from its
// exported `shared/stdio`), so the wire is what its transport spoke; what is re-implemented is spawn, the pipes and
// the close ladder below, which signals the server's PROCESS GROUP (`../proctree.ts`) so a wrapper's helpers
// hear the SIGTERM too; `McpConnection.close` sends the final group SIGKILL, on `pid`.
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { deserializeMessage, serializeMessage } from "@modelcontextprotocol/sdk/shared/stdio.js";
import { OWN_GROUP, OwnedGroup } from "./proctree.ts";

interface StdioSpec {
  command: string;
  args?: string[];
  /** The WHOLE environment: nothing is inherited (`clearEnv`), so the caller composes it — `mcp.ts`
   * passes `inheritableEnv()` plus its layers, which is what it passed the SDK's transport too. */
  env: Record<string, string>;
  cwd?: string;
  /** Each stderr chunk, when there is somewhere to put it; unset drops stderr (`"null"`), because a
   * pipe nobody drains fills and blocks the server. */
  onStderr?: (text: string) => void;
}

/** How long `close()` waits at each rung (end stdin, SIGTERM, SIGKILL) — the SDK transport's 2s. */
const CLOSE_STEP_MS = 2_000;

export class StdioTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;

  #child?: Deno.ChildProcess;
  #stdin?: WritableStreamDefaultWriter<Uint8Array>;
  /** The group the server leads: swept when the server exits on its own, never signalled after that. */
  #group?: OwnedGroup;
  /** Resolves when the child has exited AND both of its output pipes are drained. */
  #done?: Promise<unknown>;

  /** How the child ended, once it has — the reason this class exists. */
  exit?: Deno.CommandStatus;

  constructor(private spec: StdioSpec) {}

  /** The spawned pid — which is also its process group. */
  get pid(): number | undefined {
    return this.#child?.pid;
  }

  /** The server's process group, for the group kill in `McpConnection.close` (`OwnedGroup` guards it). */
  get group(): OwnedGroup | undefined {
    return this.#group;
  }

  start(): Promise<void> {
    if (this.#child) throw new Error("StdioTransport already started");
    const s = this.spec;
    // Throws (NotFound, PermissionDenied) straight out of `start`, so `connect` rejects as it did.
    const child = new Deno.Command(s.command, {
      args: s.args ?? [],
      env: s.env,
      clearEnv: true,
      cwd: s.cwd,
      stdin: "piped",
      stdout: "piped",
      stderr: s.onStderr ? "piped" : "null",
      // A GROUP OF ITS OWN: a real server is often a shell wrapper whose helpers are its DESCENDANTS, and
      // the group is how one signal reaches all of them (`McpConnection.close`).
      ...OWN_GROUP,
    }).spawn();
    this.#child = child;
    // BEFORE the exit handler below, so the group is swept and marked by the time `exit` is set.
    this.#group = new OwnedGroup(child);
    this.#stdin = child.stdin.getWriter();
    const reading = this.#read(child.stdout);
    const draining = s.onStderr ? this.#drain(child.stderr, s.onStderr) : Promise.resolve();
    this.#done = Promise.all([child.status, reading, draining]);
    // The EXIT, whoever caused it: recorded before `onclose`, so a listener can read it.
    child.status.then((st) => {
      this.exit = st;
      const w = this.#stdin;
      this.#stdin = undefined;
      w?.close().catch(() => {}); // the pipe is a resource even with nobody at the other end
      this.onclose?.();
    });
    return Promise.resolve();
  }

  /** Newline-delimited JSON-RPC, each line through the SDK's own `deserializeMessage`. Framed HERE, not
   * with its `ReadBuffer`: that one holds a Node `Buffer` and searches it with a STRING, which never
   * matches in a plain `Uint8Array` — measured, every handshake timed out at 15s. */
  async #read(out: ReadableStream<Uint8Array>): Promise<void> {
    let buf = "";
    try {
      for await (const text of out.pipeThrough(new TextDecoderStream())) {
        buf += text;
        let nl;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).replace(/\r$/, "");
          buf = buf.slice(nl + 1);
          if (!line.trim()) continue;
          try {
            this.onmessage?.(deserializeMessage(line));
          } catch (e) {
            this.onerror?.(e as Error); // one bad line, as the SDK reports it; the next may be fine
          }
        }
      }
    } catch (e) {
      this.onerror?.(e as Error);
    }
  }

  async #drain(err: ReadableStream<Uint8Array>, sink: (t: string) => void): Promise<void> {
    const dec = new TextDecoder();
    try {
      for await (const chunk of err) {
        try {
          sink(dec.decode(chunk, { stream: true }));
        } catch { /* a server's diagnostics must never fail the mount recording them */ }
      }
    } catch { /* the pipe went with the child */ }
  }

  async send(message: JSONRPCMessage): Promise<void> {
    if (!this.#stdin) throw new Error("Not connected");
    await this.#stdin.write(new TextEncoder().encode(serializeMessage(message)));
  }

  /**
   * End stdin, then SIGTERM, then SIGKILL, a rung every `CLOSE_STEP_MS` — the SDK transport's ladder, sent
   * to the PROCESS GROUP: a wrapper's helper gets the SIGTERM too, instead of only the SIGKILL after it.
   */
  async close(): Promise<void> {
    const child = this.#child;
    if (!child) return;
    const w = this.#stdin;
    this.#stdin = undefined;
    await w?.close().catch(() => {});
    for (const sig of [undefined, "SIGTERM", "SIGKILL"] as const) {
      if (sig && this.exit === undefined && !this.#group?.kill(sig)) {
        try {
          child.kill(sig); // no group (it is gone, or swept at the leader's exit): the leader alone
        } catch { /* already gone */ }
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const settled = await Promise.race([
        this.#done!.then(() => true),
        new Promise<false>((r) => timer = setTimeout(() => r(false), CLOSE_STEP_MS)),
      ]);
      clearTimeout(timer);
      if (settled) return;
    }
  }
}
