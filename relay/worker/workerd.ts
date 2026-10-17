// THE RUNTIME, NAMED IN ONE PLACE: the four things this slice takes from workerd, and nothing else.
//
// A Durable Object is written against globals that exist in the Workers runtime and nowhere else -
// `WebSocketPair`, `WebSocketRequestResponsePair`, and a `Response` that carries a socket. Declaring them
// ambiently would typecheck the object against a fiction and leave it untestable outside workerd, so
// instead they are read off `globalThis` HERE, behind one small interface (`Runtime`) that the object takes
// as its third constructor argument. Two things fall out of that, and both were the point:
//
//   - THE OBJECT IS TESTABLE IN PLAIN DENO. `tests/fixtures/relay_worker_fakes.ts` supplies a fake runtime
//     whose sockets are connected to each other, so a message sent at one end really arrives at the other -
//     and the whole message path is asserted without a Worker, a port or a sleep.
//   - THE RUNTIME'S SURFACE IS FOUR NAMES WIDE: the socket pair, the auto-response pair, the 101, and the
//     clock the circuit breakers read. They are the things that differ between workerd and a test, and a
//     fifth is something somebody has to think about rather than one more global quietly reached for.
//
// `wrangler dev` runs the real thing, so these are exercised for real by `relay/worker/dev_check.ts`.
// What the rig cannot exercise is hibernation and wake-up: that is in the report, not in this comment.

/** The two methods and two properties the object uses on a socket, and no more. */
export interface RelaySocket {
  readonly readyState: number;
  send(message: string | ArrayBuffer | Uint8Array): void;
  close(code?: number, reason?: string): void;
  serializeAttachment(value: unknown): void;
  deserializeAttachment(): unknown;
}

/**
 * THE OBJECT'S OWN STATE, as this slice uses it - which is `getWebSockets` and `acceptWebSocket` and ONE
 * registration call. There is deliberately no `storage` here: the routing table this design exists to avoid
 * cannot be written by code that has no way to name it.
 */
export interface SocketHost {
  acceptWebSocket(socket: RelaySocket, tags?: string[]): void;
  getWebSockets(tag?: string): RelaySocket[];
  setWebSocketAutoResponse(pair: unknown): void;
}

/** Enough of a Durable Object namespace to route one name to one object. */
export interface DeviceNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(request: Request): Promise<Response> };
}

/** The Worker's bindings: the one namespace, which holds an object per device. */
export interface RelayEnv {
  readonly RELAY_DEVICE: DeviceNamespace;
  /**
   * THE STATIC FILES BESIDE THIS WORKER, which `wrangler.toml`'s `[assets]` directory gives every
   * Worker on this origin. ONE file is read through it: the client's own document at `/client/`, which this
   * Worker answers at a route of its own (`index.ts` `clientPage`) -- the asset layer is never reached first
   * (`run_worker_first` in `wrangler.toml`), so no file's own path is a URL on this host.
   *
   * IT IS OPTIONAL for the reason `LEASE_PUBLIC_KEY` is: a deployment (or a rig) without it must refuse
   * rather than pretend, and the refusal names the missing binding.
   */
  readonly ASSETS?: { fetch(request: Request): Promise<Response> };
  /**
   * THE SUBSCRIPTION PUBLIC KEY, base64url of the 32 raw bytes - and OPTIONAL, which is a decision:
   * `verifyLease` refuses everybody when it is absent, so a deployment that forgot the secret refuses
   * rather than admits. Production sets the real key as a worker SECRET (a secret overrides a var);
   * `relay/worker/dev_check.ts` passes a key it generates for the run, so no key lives in this repository.
   */
  readonly LEASE_PUBLIC_KEY?: string;
}

/** The four runtime facts, as one value - see the banner for why they are a value at all. */
export interface Runtime {
  /** A connected pair: what the caller sends on `client`, the object receives on `server`. */
  pair(): { client: RelaySocket; server: RelaySocket };
  /** The pair the runtime answers by itself, without waking the object. */
  autoResponse(request: string, response: string): unknown;
  /**
   * The 101 the object returns from `fetch`, carrying the client half of the pair. `subprotocol` is echoed
   * in `Sec-WebSocket-Protocol`: a client that offered one fails the handshake if the server names none.
   */
  upgraded(client: RelaySocket, subprotocol?: string): Response;
  /**
   * Milliseconds since the epoch, for the object's two circuit breakers. Behind the runtime so a test moves
   * time by assigning a number instead of sleeping. In workerd the clock advances only across I/O, which a
   * message or a handshake always is, so it moves between the events a breaker counts.
   */
  now(): number;
}

interface WorkerdGlobals {
  readonly WebSocketPair?: new () => { readonly 0: RelaySocket; readonly 1: RelaySocket };
  readonly WebSocketRequestResponsePair?: new (request: string, response: string) => unknown;
}

function globals(): WorkerdGlobals {
  return globalThis as unknown as WorkerdGlobals;
}

/**
 * THE REAL ONE. Called by the object unless a test passes its own, which is the only reason it is a value.
 *
 * Both `undefined` checks exist for the same reason: this module can be imported anywhere, and a relay that
 * silently registered NO auto-response would be a relay whose idle connections bill by the heartbeat. A
 * named refusal to run outside the Workers runtime is what keeps that from being a silent one.
 */
export const workerd: Runtime = {
  pair() {
    const Pair = globals().WebSocketPair;
    if (Pair === undefined) {
      throw new Error("WebSocketPair is not defined: this is not the Workers runtime");
    }
    const pair = new Pair();
    return { client: pair[0], server: pair[1] };
  },
  autoResponse(request, response) {
    const Pair = globals().WebSocketRequestResponsePair;
    if (Pair === undefined) {
      throw new Error(
        "WebSocketRequestResponsePair is not defined: this is not the Workers runtime",
      );
    }
    return new Pair(request, response);
  },
  now() {
    return Date.now();
  },
  upgraded(client, subprotocol) {
    // `status: 101` plus `webSocket` IS the handshake in workerd, and the cast is the shape of the runtime
    // rather than a doubt about it: `ResponseInit` has no `webSocket` field and no other way to say it.
    const headers = new Headers();
    if (subprotocol !== undefined) headers.set("sec-websocket-protocol", subprotocol);
    return new Response(null, {
      status: 101,
      headers,
      webSocket: client,
    } as unknown as ResponseInit);
  },
};
