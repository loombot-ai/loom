// THE REPL'S PROTOCOL CHANNEL, harness side — where requests and events travel instead of fd 0 and fd 1.
//
// Until 2026-09-25 the repl child read its requests on stdin and wrote its events on stdout. Both are
// fds every process it spawns inherits, so a grandchild printing one result-shaped JSON line ENDED an
// exec with a value of its choosing, and a grandchild's ordinary output vanished into the parser
// (tracking:repl-protocol-shares-stdio). Now a repl child connects a WebSocket to `/repl/connect` on the
// run's bridge, presenting a credential that exists nowhere but in this process's memory and the first
// line of the child's stdin — and its stdout is plain output again, which nothing parses.
//
// A WebSocket and not one POST per event, because the channel has to keep ORDER: `console.log` lines
// and the `result` that follows them are one stream, and concurrent POSTs would race.
//
// Each credential is ONE-SHOT: `handle` forgets it the moment a socket is accepted, so once a repl has
// connected there is nothing left that would let anybody else speak as it.

/** One repl's end of the channel, as its `Proc` sees it. */
export interface ReplLink {
  /** Presented by the child as `X-Loom-Token`. Never put in an environment or an argv. */
  readonly token: string;
  /** Sent in order; queued until the child has connected. */
  send(req: unknown): void;
  /** Settles when the socket has closed — or at once, if it never opened and `abandon()` was called. */
  readonly closed: Promise<void>;
  /**
   * Did the CHILD EVER CONNECT? True once its socket has been attached, false if the credential was
   * abandoned first.
   *
   * This is the readiness signal, and it is exact rather than heuristic: the child's first act is to
   * read its init line and open this socket, so a child that never attached ran no line of agent code.
   * That is the difference between a repl that DIED (an answer to an exec - Deno.exit() in agent code,
   * which tests hold) and one that never came up at all, which is a fault of the installation
   * (repl/repl.ts #onEvent, deno_cli.ts childNeverCameUp).
   */
  readonly opened: Promise<boolean>;
  /** The child is gone: close the socket if there is one, and forget the credential if it never came. */
  abandon(): void;
}

// deno-lint-ignore no-explicit-any
type OnFrame = (ev: any) => void;

export class ReplChannels {
  /** Credentials minted and not yet presented. */
  #pending = new Map<string, Endpoint>();
  #live = new Set<Endpoint>();

  /** Mint a credential for one repl, and the link its frames arrive on. */
  open(onFrame: OnFrame): ReplLink {
    const ep = new Endpoint(crypto.randomUUID().replaceAll("-", ""), onFrame, () => {
      this.#pending.delete(ep.token);
      this.#live.delete(ep);
    });
    this.#pending.set(ep.token, ep);
    return ep;
  }

  /** `/repl/connect`. A missing, wrong or already-used credential is refused BEFORE the upgrade. */
  handle(req: Request): Response {
    const ep = this.#pending.get(req.headers.get("X-Loom-Token") ?? "");
    if (!ep) return Response.json({ ok: false, error: "unauthorized" }, { status: 403 });
    if ((req.headers.get("upgrade") ?? "").toLowerCase() !== "websocket") {
      return Response.json({ ok: false, error: "/repl/connect is a WebSocket" }, { status: 400 });
    }
    this.#pending.delete(ep.token);
    this.#live.add(ep);
    const { socket, response } = Deno.upgradeWebSocket(req);
    ep.attach(socket);
    return response;
  }

  /** How many repls are connected right now — a test's view of "the frames are on this bridge". */
  get connected(): number {
    return this.#live.size;
  }

  /** How many credentials were minted and never presented — zero after a repl that refused to start
   *  abandoned the one it took (`Repl`'s constructor). A test's view of "the credential was let go". */
  get pending(): number {
    return this.#pending.size;
  }

  close(): void {
    for (const ep of [...this.#live, ...this.#pending.values()]) ep.abandon();
  }
}

class Endpoint implements ReplLink {
  #queue: string[] = [];
  #socket?: WebSocket;
  #done!: () => void;
  #came!: (yes: boolean) => void;
  readonly closed = new Promise<void>((r) => this.#done = r);
  readonly opened = new Promise<boolean>((r) => this.#came = r);

  constructor(readonly token: string, private onFrame: OnFrame, private forget: () => void) {}

  attach(socket: WebSocket): void {
    this.#socket = socket;
    this.#came(true);
    socket.onopen = () => {
      for (const line of this.#queue.splice(0)) socket.send(line);
    };
    socket.onmessage = (e) => {
      try {
        this.onFrame(JSON.parse(String(e.data)));
      } catch { /* a frame that is not JSON is not fatal */ }
    };
    socket.onclose = () => this.#end();
    socket.onerror = () => {/* onclose follows */};
  }

  send(req: unknown): void {
    const line = JSON.stringify(req);
    const s = this.#socket;
    if (s && s.readyState === WebSocket.OPEN) {
      try {
        s.send(line);
      } catch { /* closing; the death path reports it */ }
    } else if (!s || s.readyState === WebSocket.CONNECTING) this.#queue.push(line);
  }

  abandon(): void {
    const s = this.#socket;
    if (s && s.readyState !== WebSocket.CLOSED) {
      try {
        s.close();
      } catch { /* already going */ }
      // A socket whose peer was SIGKILLed can take a while to report; the child is gone either way.
      setTimeout(() => this.#end(), 200);
    } else this.#end();
  }

  #end(): void {
    // Idempotent: abandon() may be followed by the socket's own close, and a second resolve of an
    // already-settled promise is a no-op. The SOCKET is the evidence, not a call order.
    this.#came(this.#socket !== undefined);
    this.forget();
    this.#queue = [];
    this.#done();
  }
}

// ── where a repl finds its channel ───────────────────────────────────────────────
// By the bridge URL it was handed, because that is all a `Repl` is told (`ReplOptions.bridgeUrl`) and
// the bridge is in this same process. `ToolBridge.start()` publishes, `close()` withdraws.

const published = new Map<string, ReplChannels>();

export function publishChannels(url: string, channels: ReplChannels): void {
  published.set(url, channels);
}
export function withdrawChannels(url: string): void {
  published.delete(url);
}
export function channelsAt(url: string): ReplChannels | undefined {
  return published.get(url);
}

/**
 * A channel server of its own, for a `Repl` built with no bridge behind its URL — which is only ever a
 * test (`bridgeUrl: "http://127.0.0.1:1"`). Same handler, same credential rule; the caller closes it.
 */
export function privateChannels(): {
  url: string;
  channels: ReplChannels;
  close: () => Promise<void>;
} {
  const channels = new ReplChannels();
  const server = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen: () => {} },
    (req) =>
      new URL(req.url).pathname === "/repl/connect"
        ? channels.handle(req)
        : Response.json({ ok: false, error: "not found" }, { status: 404 }),
  );
  const url = `http://127.0.0.1:${(server.addr as Deno.NetAddr).port}`;
  return {
    url,
    channels,
    close: async () => {
      channels.close();
      await server.shutdown();
    },
  };
}
