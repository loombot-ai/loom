/**
 * THE ONE TEST THE UNIT FILE CANNOT BE: a REAL WebSocket client, through the bridge, to a REAL loombot on a
 * real port.
 *
 * `tests/relay_upgrade_test.ts` fakes the loopback socket, so it can say what the door does with bytes but
 * not that a real handshake survives the trip. This file is the other half: loombot's own `serveRegistry` on
 * a real port with its real panel route, the door's real raw dial back into it over loopback, and a real
 * `WebSocket` on the outside. If the bridge lost a byte, or dropped `connection`/`upgrade`, or forgot
 * `sec-websocket-accept`, the socket below simply would not open.
 *
 * THE OUTSIDE OF THE BRIDGE IS A RAW TCP FRONT, which is the honest stand-in for a phone: a real WebSocket
 * client's own handshake bytes are read off its socket, carried into a relay stream as the request head,
 * and the 101 is written back to the same socket. That is exactly what a page-side shim does, and it is why
 * the handshake under test is the real one END TO END rather than a re-encode of it. The relay itself (the
 * `Peer` fixture's link and seal) is the one part that is not a socket, and slice two already proved it.
 */
import { assert, assertEquals } from "@std/assert";
import { join } from "@std/path";
import { Registry } from "../loombot/registry.ts";
import { serveRegistry } from "../loombot/serve.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { loopbackDoor, StreamDoor } from "../relay/door.ts";
import { decodeResponseHead, encodeRequestHead, type ResponseHead } from "../relay/http.ts";
import { RelayStreams } from "../relay/stream.ts";
import { AUTH, authedSocket, opened } from "./authed.ts";
import { until } from "./poll.ts";
import { type Heard, Peer, RecordingAead, roleSeal } from "./fixtures/relay_fakes.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const ENC = new TextEncoder();
const DEC = new TextDecoder();

/** A real loombot: its own Registry, a real scripted session, and `serveRegistry` on a port the OS picks. */
interface Loombot {
  readonly port: number;
  readonly id: string;
  readonly home: string;
  /** The app registered on that session, and the PLAYER credential its channel server presents. */
  readonly app: string;
  readonly player: string;
  cleanup(): Promise<void>;
}

async function loombotFixture(): Promise<Loombot> {
  const root = await scratchDir("loombot_relay_upgrade_");
  const home = join(root, "home");
  await Deno.mkdir(home, { recursive: true });
  const script = join(root, "s.json");
  await Deno.writeTextFile(
    script,
    JSON.stringify(Array.from({ length: 20 }, () => ({ final: "ACK" }))),
  );
  const reg = new Registry({
    home,
    indexFile: join(home, ".loom", "loombot", "sessions.json"),
    workdir: home,
    sessionOptions: () => ({
      maxContext: DEFAULT_MAX_CONTEXT,
      workdir: join(root, "not-a-workspace"),
      provider: "scripted:" + script,
      task: "",
      mode: "interactive",
    }),
  });
  const dir = join(home, "a-workspace");
  await Deno.mkdir(dir, { recursive: true });
  const made = reg.create(dir);
  if (!made.ok) throw new Error("a real directory must register: " + made.reason);
  // AN APP, because the app-channel socket is the one route family the name check used to miss, and the
  // RELAYED shape of it is what the third test below crosses this bridge with.
  const app = reg.registered.register(
    made.sess.id,
    { name: "tally", files: { "index.html": "<!doctype html><html><body></body></html>" } },
    { worker: "w-1", agent: "root", root: true, server: "tally" },
  );
  // THE NAME A RELAYED REQUEST ARRIVES UNDER, declared the way `serve.ts` declares the relay's own name out
  // of `relay.url`. In the fixture it is a name no socket dials, so the test that uses it is the only one
  // whose `Host` is not loopback.
  const server = serveRegistry(reg, 0, {
    ...AUTH,
    scope: home,
    hostname: "127.0.0.1",
    home,
    publicHosts: ["relay.test"],
  });
  const port = (server.addr as Deno.NetAddr).port;
  return {
    port,
    id: made.sess.id,
    app: app.id,
    player: app.player,
    home,
    cleanup: async () => {
      await server.shutdown();
      await reg.closeAll();
      await Deno.remove(root, { recursive: true }).catch(() => {});
    },
  };
}

/** The frames this end has read, in order, and an `at` that waits for the next one. */
class RelayFeed {
  private readonly frames: Heard[] = [];
  private waiters: (() => void)[] = [];

  push(frame: Heard): void {
    this.frames.push(frame);
    const woken = this.waiters;
    this.waiters = [];
    for (const wake of woken) wake();
  }

  /** The frame at `index`, awaiting it if it has not arrived. */
  async at(index: number): Promise<Heard> {
    for (;;) {
      const frame = this.frames[index];
      if (frame !== undefined) return frame;
      await new Promise<void>((wake) => this.waiters.push(wake));
    }
  }
}

function join2(parts: readonly Uint8Array[], size: number): Uint8Array {
  const out = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** The end of the client's request head, or -1. A real scan: the first CR is the request line's, not this. */
function headEnd(bytes: Uint8Array): number {
  for (let i = 0; i + 3 < bytes.length; i++) {
    if (bytes[i] === 13 && bytes[i + 1] === 10 && bytes[i + 2] === 13 && bytes[i + 3] === 10) {
      return i;
    }
  }
  return -1;
}

/** The browser's handshake, off its socket: the request line, the headers, and whatever raced the head. */
async function readClientHead(
  conn: Deno.Conn,
): Promise<{ method: string; target: string; headers: Record<string, string>; rest: Uint8Array }> {
  let buffer: Uint8Array = new Uint8Array(0);
  for (;;) {
    const at = headEnd(buffer);
    if (at >= 0) {
      const lines = DEC.decode(buffer.subarray(0, at)).split("\r\n");
      const [method, target] = (lines[0] ?? "").split(" ");
      const headers: Record<string, string> = {};
      for (const line of lines.slice(1)) {
        const colon = line.indexOf(":");
        if (colon < 0) continue;
        headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
      }
      return { method, target, headers, rest: buffer.subarray(at + 4) };
    }
    const chunk = new Uint8Array(4096);
    const read = await conn.read(chunk);
    if (read === null) throw new Error("the client closed before its request head");
    buffer = join2([buffer, chunk.subarray(0, read)], buffer.length + read);
    if (buffer.length > 64 << 10) throw new Error("the client's request head is over 64 KiB");
  }
}

function rawHead(status: number, headers: Record<string, string>): Uint8Array {
  const lines = ["HTTP/1.1 " + status + (status === 101 ? " Switching Protocols" : "")];
  for (const [name, value] of Object.entries(headers)) lines.push(name + ": " + value);
  return ENC.encode(lines.join("\r\n") + "\r\n\r\n");
}

/**
 * EVERYTHING THE DEVICE SENDS ON ONE STREAM, from `from` on, until it closes or resets.
 *
 * A WRITE THAT FAILS IS THE CLIENT'S BUSINESS, not the bridge's: a WebSocket that refused a non-101
 * response closes its own socket at once, so the very next write to it fails. The bridge's job is done
 * either way, and turning that into a bridge failure would make a refusal look like a bug in the door.
 */
async function pumpToClient(
  writer: WritableStreamDefaultWriter<Uint8Array>,
  conn: Deno.Conn,
  feed: RelayFeed,
  from: number,
  streamId: number,
): Promise<void> {
  let at = from;
  try {
    for (;;) {
      const frame = await feed.at(at);
      at += 1;
      if (frame.streamId !== streamId) continue;
      if (frame.type === "data") await writer.write(frame.plaintext);
      else if (frame.type === "close") {
        try {
          conn.closeWrite();
        } catch { /* already gone */ }
        return;
      } else if (frame.type === "reset") {
        try {
          conn.close();
        } catch { /* already gone */ }
        return;
      }
    }
  } catch {
    try {
      conn.close();
    } catch { /* already gone */ }
  }
}

/** ONE CLIENT, END TO END: its handshake into a relay stream, then bytes both ways. */
async function bridgeOne(conn: Deno.Conn, peer: Peer, feed: RelayFeed): Promise<void> {
  const request = await readClientHead(conn);
  // ONE WRITER, because `conn.write` returns a short count and can return zero on a socket whose peer is
  // gone: the writable's writer is the thing that waits for room and fails when there is none, rather than
  // a loop that spins at zero.
  const writer = conn.writable.getWriter();
  const stream = peer.open();
  stream.write(
    encodeRequestHead({
      method: request.method,
      target: request.target,
      headers: request.headers,
    }),
  );

  // THE ANSWER HEAD, which is loombot's own 101 or its refusal.
  let index = 0;
  let head: ResponseHead | null = null;
  while (head === null) {
    const frame = await feed.at(index);
    index += 1;
    if (frame.streamId !== stream.id || frame.type !== "data") continue;
    try {
      head = decodeResponseHead(frame.plaintext);
    } catch { /* not the head */ }
  }

  if (head.status !== 101) {
    // THE SERVER DECLINED THE UPGRADE. It is an ordinary response, and it ends like one.
    try {
      await writer.write(rawHead(head.status, head.headers));
    } catch { /* the client is gone; the refusal still happened */ }
    await pumpToClient(writer, conn, feed, index, stream.id);
    return;
  }

  try {
    await writer.write(rawHead(101, head.headers));
  } catch {
    stream.reset();
    return;
  }
  const toClient = pumpToClient(writer, conn, feed, index, stream.id);
  const fromClient = (async () => {
    try {
      for (;;) {
        const buf = new Uint8Array(16 * 1024);
        const read = await conn.read(buf);
        if (read === null) {
          // THE PHONE'S HALF IS OVER: a FIN toward loombot, a half-close and not the end of an answer.
          stream.end();
          return;
        }
        if (read > 0) stream.write(buf.subarray(0, read));
      }
    } catch {
      // THE CLIENT'S SOCKET IS GONE: the stream is given up rather than left pointing at nobody.
      stream.reset();
    }
  })();
  await Promise.all([toClient, fromClient]);
}

interface Bridge {
  readonly port: number;
  /** Resolves when the one client's session is over. It never rejects; `failure()` carries what happened. */
  readonly front: Promise<void>;
  failure(): unknown;
  close(): void;
}

/**
 * A CEILING ON THE FRONT, because the front waits on frames and a MUTATED door can simply never send them.
 * A bridge that never finishes must be a FAILED test, not a hung suite - the mutation harness runs whole
 * files, and a hang there reports nothing at all.
 */
async function within<T>(what: string, work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const ceiling = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("timed out after " + ms + "ms waiting for " + what)),
      ms,
    );
  });
  try {
    return await Promise.race([work, ceiling]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** The phone-facing side of the relay: a real TCP listener, and the device link behind it. */
function bridge(fx: Loombot): Bridge {
  const listener = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  const feed = new RelayFeed();
  const aead = new RecordingAead();
  const key = new Uint8Array(32).fill(5);
  const peer = new Peer(roleSeal(aead, key, "peer"), (frame) => feed.push(frame));
  const handler = new StreamDoor({ door: loopbackDoor(fx.port) });
  const device = new RelayStreams({
    role: "device",
    seal: roleSeal(aead, key, "device"),
    handler,
    send: (message) => peer.frame(message),
  });
  peer.connect((message) => device.frame(message));
  let accepted: Deno.Conn | null = null;
  let failure: unknown = null;
  const front = (async () => {
    accepted = await listener.accept();
    await bridgeOne(accepted, peer, feed);
  })().catch((err) => {
    failure = err;
  });
  return {
    port: (listener.addr as Deno.NetAddr).port,
    front,
    failure: () => failure,
    close: () => {
      listener.close();
      try {
        accepted?.close();
      } catch { /* already gone */ }
    },
  };
}

Deno.test("e2e: the panel socket crosses the bridge to a real loombot, and a frame goes both ways", async () => {
  const fx = await loombotFixture();
  const b = bridge(fx);
  try {
    // THE CLIENT POINTS AT THE BRIDGE'S PORT, not loombot's: whatever opens below came back through the door.
    const sock = await authedSocket(`ws://127.0.0.1:${b.port}/a/${fx.id}/ws`, fx.home);
    await opened(sock);
    const got: string[] = [];
    sock.addEventListener("message", (e) => got.push(String(e.data)));

    // DOWN: loombot pushes the panel's state the moment its socket opens.
    await until("the panel's first state frame", () => got.length > 0, () => "no frame arrived");
    assert(got[0].includes('"type":"state"'), got[0].slice(0, 120));

    // UP AND BACK: the frame the client sends reaches loombot's own handler, and loombot's answer to it
    // crosses the same upgraded stream the other way.
    sock.send(JSON.stringify({ type: "send", text: "PROBE-THROUGH-THE-BRIDGE" }));
    await until(
      "a frame carrying what the client said",
      () => got.some((frame) => frame.includes("PROBE-THROUGH-THE-BRIDGE")),
      () => got.at(-1)?.slice(0, 200) ?? "(nothing)",
    );

    sock.close();
    await until("the socket to close", () => sock.readyState === WebSocket.CLOSED);
    await within("the bridge's one session to finish", b.front, 10_000);
    assertEquals(b.failure(), null, "the bridge ended early");
  } finally {
    b.close();
    await fx.cleanup();
  }
});

Deno.test("e2e: an upgrade loombot refuses comes back as a refusal, and does not hang", async () => {
  const fx = await loombotFixture();
  const b = bridge(fx);
  try {
    // A SESSION THIS LOOMBOT DOES NOT HAVE: its socket route answers 404 BEFORE any upgrade, so the door's
    // raw path sees an ordinary response - the very case the unit tests model, here against the real route.
    const sock = await authedSocket(`ws://127.0.0.1:${b.port}/a/nobody/ws`, fx.home);
    const settled = await Promise.race([
      new Promise<boolean>((resolve) => {
        sock.addEventListener("error", () => resolve(true), { once: true });
        sock.addEventListener("close", () => resolve(true), { once: true });
      }),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 5_000)),
    ]);
    assert(settled, "the client's handshake neither failed nor closed: a refusal became a hang");
    await within("the bridge's refusal to finish", b.front, 10_000);
    assertEquals(b.failure(), null, "the bridge ended early");
    assertEquals(sock.readyState === WebSocket.OPEN, false);
  } finally {
    b.close();
    await fx.cleanup();
  }
});

Deno.test("e2e: an APP socket crosses the bridge at the relay's OWN name, and is admitted", async () => {
  const fx = await loombotFixture();
  const b = bridge(fx);
  try {
    // **THE SHAPE THAT MUST NOT BREAK** (2026-10-16). A phone's app socket arrives with the name the BROWSER
    // dialled: the shell is served from the relay's own host, the credential is derived from `location.host`
    // (`appPageSnippet`), and the door forwards the head VERBATIM (`upgradeRequest`), so `Host` and `Origin`
    // are both the relay's. `serve.ts` declares that name out of `relay.url`, which is what makes the door's
    // name check — now that it runs BEFORE the app-channel branches — admit it rather than 403 it.
    const target = "/a/" + fx.id + "/app/" + fx.app + "/ws?player=" + fx.player;
    const conn = await Deno.connect({ hostname: "127.0.0.1", port: b.port });
    try {
      await conn.write(
        ENC.encode([
          "GET " + target + " HTTP/1.1",
          "Host: relay.test",
          "Origin: https://relay.test",
          "Upgrade: websocket",
          "Connection: Upgrade",
          "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
          "Sec-WebSocket-Version: 13",
          "",
          "",
        ].join("\r\n")),
      );
      // THE HEAD ONLY: a 101 has no end, and reading to EOF would hang on this very answer.
      let text = "";
      const buf = new Uint8Array(4096);
      while (!text.includes("\r\n\r\n")) {
        const read = await conn.read(buf);
        if (read === null) break;
        text += DEC.decode(buf.subarray(0, read));
      }
      assertEquals(text.split(" ")[1], "101", text.slice(0, 300));
      // A CLOSE FRAME, then the half-close: loombot's socket ends, and the tunnel with it. A bare FIN would
      // leave the app's channel open and this fixture waiting on it.
      await conn.write(new Uint8Array([0x88, 0x80, 0, 0, 0, 0]));
      try {
        conn.closeWrite();
      } catch {
        // already gone
      }
      await within("the app socket's tunnel to end", b.front, 10_000);
      assertEquals(b.failure(), null, "the bridge ended early");
    } finally {
      try {
        conn.close();
      } catch {
        // already gone
      }
    }
  } finally {
    b.close();
    await fx.cleanup();
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
