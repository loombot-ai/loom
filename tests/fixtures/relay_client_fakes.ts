/**
 * THE CLIENT'S PAGE, RUN AS A BROWSER RUNS IT: THE SHIPPED BYTES, a fake document, and a REAL FAR END.
 *
 * WHY THIS SHAPE, and the model WAS the phone's rig (`tests/relay_peer_page_test.ts`, which went with the
 * phone page on 2026-10-19): the thing worth testing
 * is not "does boot() call start()" but WHAT A BROWSER SEES - which sentence is on the screen, whether a page
 * holding the wrong credential dials at all, whether a fact carried by an event can reach the screen, and
 * whether a reconnect takes exactly one snapshot. After the page swap the bytes that run are the BUILT
 * document (`loom-hq/apps/loom-relay/assets/client/index.html`, made by `loom/tools/client_build.ts` through
 * `loom-hq/apps/loom-relay/build.ts`), not a hand-written file
 * that resembles them, and what they talk to is the machine's own machinery.
 *
 * WHAT IS REAL HERE:
 *
 *   - THE PAGE'S OWN BYTES. `clientPageHtml()` reads the shipped document and `scriptOf` takes its one inline
 *     script out - which is the client's bundle, the same bytes the relay serves.
 *   - THE WIRE. The fake `WebSocket` is a {@link Pipe} into a REAL `deviceSessions()` session
 *     (`DeviceEnd`), so the handshake, the sealed frames, the counters, the nonce discipline and the stream
 *     grammar are the protocol's own. Only the socket and the document are made up.
 *   - THE MACHINE'S OWN DOOR: `loopbackDoor` + `StreamDoor`, exactly as `loomd/relay.ts` wires it, stamp
 *     included - so a request this page makes arrives at a route carrying the one header loomd's guard reads.
 *   - LOOMD'S OWN SOCKET. The stand-in answers `/client/ws` with a REAL `Deno.upgradeWebSocket`, because the
 *     events are pushed by the machine and the tunnel really carries that upgrade.
 *
 * WHAT IS NOT REAL: loomd itself, exactly as `tests/relay_client_transport_test.ts` stands one in. What the
 * assertions turn on is not that loomd's routes work (`tests/loomd_*` is where that is) but that a page
 * making them arrives at the machine's own paths, with no `/d/<id>` anywhere, and that the two events do
 * what the vocabulary says: they say LOOK, and nothing they carry is ever drawn.
 */
import { loopbackDoor, StreamDoor } from "../../relay/door.ts";
import { CLIENT_PREFIX, LEASE_VERSION } from "../../relay/lease.ts";
import type { LoomElement, LoomEvent, LoomLocation, LoomStorage } from "../../relay/peer/dom.ts";
import { CLIENT_WS } from "../../loomd/routes.ts";
import { VIA_RELAY_HEADER } from "../../loomd/auth.ts";
import { ADMISSION, DeviceEnd, Pipe } from "./relay_peer_fakes.ts";
import { countingBytes } from "./relay_fakes.ts";

/** The relay's own name, which is also where the client's page is served from. */
export const PAGE_ORIGIN = "https://relay.test";

/** This process's own value, as `loomd/serve.ts` mints one and hands it to the door. */
export const STAMP = "boot-secret";

/** One request, as the machine saw it. */
export interface Seen {
  readonly method: string;
  readonly path: string;
  /** What arrived in the door's own header: the fact that this request came down a relay link. */
  readonly stamp: string;
  readonly body: string;
}

/** A row of `GET /apis/sessions`, carrying the fields the client's screen names (`loomd/registry.ts`). */
export interface MockSession {
  id: string;
  title: string;
  last: string;
  path: string;
  created: number;
  at: number;
  status: string;
  running: boolean;
}

/** What `GET /apis/provider` answers, cut down to what the page draws out of `ProviderState`. */
export interface MockProvider {
  ok: boolean;
  protocols: string[];
  configured: boolean;
  running: { spec: string } | null;
  label: string | null;
}

/**
 * THE MACHINE, STANDING IN FOR LOOMD: the client's whole inventory (four paths and one socket), and a state a
 * test can move underneath the page.
 *
 * `hold()`/`release()` are the only part that is not a plain in-memory server, and they exist because one of
 * the design's claims can only be tested with time in the middle of it: an event that arrives WHILE a
 * snapshot is in flight must not start a second one.
 */
export interface StandIn {
  readonly port: number;
  readonly seen: Seen[];
  readonly sessions: MockSession[];
  readonly provider: MockProvider;
  /** The client sockets the machine is holding right now: the page is connected exactly when this is non-zero. */
  readonly clients: number;
  /**
   * EVERY client socket the machine has ever accepted, in order: the count that says "the page connected
   * AGAIN" without racing the close of the one before it.
   */
  readonly accepted: number;
  /** `POST /apis/close` landed. */
  closed: boolean;
  fetch(path: string, init?: RequestInit): Promise<Response>;
  hold(): void;
  release(): void;
  /** A session opened somewhere else, and the nudge said so - the fact a later snapshot is asking about. */
  addSession(title: string): MockSession;
  /** ONE EVENT, as loomd says one: the name, and whatever a test insists on putting beside it. */
  tell(event: unknown): void;
  close(): Promise<void>;
}

/** A title, spelled the way the machine would spell one: the first line, clamped. */
function titleOf(text: string): string {
  const one = text.trim().split("\n")[0];
  return one.length > 40 ? one.slice(0, 40) : one;
}

/**
 * START THE MACHINE. It stores its state in memory, it signs and verifies nothing, and its answers carry the
 * fields the page draws rather than today's whole projections - where a shape is a choice it says so.
 */
export function startStandIn(): StandIn {
  const seen: Seen[] = [];
  const sessions: MockSession[] = [];
  const provider: MockProvider = {
    ok: true,
    protocols: ["anthropic", "openai"],
    configured: true,
    running: { spec: "openai:gpt-x" },
    label: null,
  };
  const clients = new Set<WebSocket>();
  let accepted = 0;
  let closed = false;
  let gate: { promise: Promise<void>; open: () => void } | null = null;

  const tell = (event: unknown): void => {
    for (const socket of clients) socket.send(JSON.stringify(event));
  };

  const addSession = (title: string): MockSession => {
    const at = Date.now();
    const row: MockSession = {
      id: "s-" + (sessions.length + 1),
      title: titleOf(title) || "untitled",
      last: title,
      path: "/tmp/" + (sessions.length + 1),
      created: at,
      at,
      status: "idle",
      running: false,
    };
    sessions.push(row);
    return row;
  };

  const server = Deno.serve({ port: 0, hostname: "127.0.0.1" }, async (req) => {
    const url = new URL(req.url);
    const path = url.pathname;
    const stamp = req.headers.get(VIA_RELAY_HEADER) ?? "";
    // THE CLIENT'S OWN SOCKET, and the two admissions loomd makes on it before the upgrade: the door's mark
    // (this machine cannot compare a lease, so "a lease, compared at the relay" is what opens it) and the
    // handshake itself. A plain GET of the path must not be a way to ask whether the socket is here.
    if (path === CLIENT_WS) {
      if (stamp !== STAMP) return new Response("401 unauthorized", { status: 401 });
      if (req.headers.get("upgrade")?.toLowerCase() !== "websocket") {
        return new Response("this path is the client's socket", { status: 426 });
      }
      const { socket, response } = Deno.upgradeWebSocket(req);
      socket.onopen = () => {
        clients.add(socket);
        accepted++;
      };
      socket.onclose = () => clients.delete(socket);
      socket.onmessage = () => {};
      return response;
    }
    const body = await req.text();
    seen.push({ method: req.method, path, stamp, body });
    if (gate !== null) await gate.promise;
    // GET /sessions: THE LIST ITSELF, and no lease beside it - the entitlement is the credential the page
    // holds and never a field here (1.6's shape, `client_page.ts` `entitlement`).
    if (req.method === "GET" && path === "/apis/sessions") return Response.json(sessions);
    if (req.method === "POST" && path === "/apis/sessions") {
      const asked = JSON.parse(body === "" ? "{}" : body) as { text?: string };
      const row = addSession(asked.text ?? "");
      return Response.json({ ok: true, id: row.id, name: row.title });
    }
    if (req.method === "GET" && path === "/apis/provider") return Response.json(provider);
    if (req.method === "POST" && path === "/apis/provider") {
      const asked = JSON.parse(body === "" ? "{}" : body) as { spec?: string };
      provider.running = { spec: asked.spec ?? "" };
      tell({ event: "provider" });
      return Response.json({ ok: true });
    }
    const rename = /^\/a\/([^/]+)\/rename$/.exec(path);
    if (req.method === "POST" && rename !== null) {
      const session = sessions.find((row) => row.id === rename[1]);
      if (session === undefined) return Response.json({ ok: false }, { status: 404 });
      const asked = JSON.parse(body === "" ? "{}" : body) as { name?: string };
      session.title = asked.name === "" || asked.name === undefined
        ? titleOf(session.last)
        : asked.name;
      return Response.json({ ok: true, name: session.title, from: "user" });
    }
    if (req.method === "POST" && path === "/apis/close") {
      // WHAT `/apis/close` IS TODAY: loomd's dev-only close, posted with no body (`client/panel.js`), so it is the
      // MACHINE that goes away and not a session. The path cannot name one, so the route's own meaning is
      // what the stand-in carries - which is why the client's page draws no control for it.
      closed = true;
      return Response.json({ ok: true });
    }
    return Response.json(
      { ok: false, reason: "the client's inventory has no " + req.method + " " + path },
      { status: 404 },
    );
  });

  const port = (server.addr as Deno.NetAddr).port;
  return {
    port,
    seen,
    sessions,
    provider,
    get clients() {
      return clients.size;
    },
    get accepted() {
      return accepted;
    },
    get closed() {
      return closed;
    },
    set closed(value: boolean) {
      closed = value;
    },
    fetch: (path, init) => fetch("http://127.0.0.1:" + port + path, init),
    hold: () => {
      if (gate !== null) return;
      let open: () => void = () => {};
      const promise = new Promise<void>((resolve) => (open = resolve));
      gate = { promise, open };
    },
    release: () => {
      const held = gate;
      gate = null;
      held?.open();
    },
    addSession,
    tell,
    // A TEST THAT FAILED WHILE THE MACHINE WAS HELD MUST STILL SHUT DOWN: `shutdown` waits for the requests in
    // flight, and the held one is waiting on a gate nobody will open if the assertion that opened the test
    // already threw. Releasing first is what turns a red test into a red test rather than a hung suite.
    close: () => {
      const held = gate;
      gate = null;
      held?.open();
      return server.shutdown();
    },
  };
}

// ---------------------------------------------------------------------------------------------------
// THE FAKE BROWSER: a document of nine nodes, a storage, and a clock
// ---------------------------------------------------------------------------------------------------

/**
 * ONE NODE, with the DOM the page is allowed to use and nothing else: `textContent`, `hidden`, `value`,
 * `disabled`, `className`, `appendChild`, `addEventListener`, and a form's `preventDefault` on an event.
 *
 * `textContent` behaves as the DOM's does and not as a string field: setting it REPLACES the children with one
 * text node, and reading it is the concatenation of the children. That is what makes reading a row honest - a
 * title with a status appended reads as both.
 */
export class FakeNode implements LoomElement {
  readonly id: string;
  className = "";
  hidden = false;
  value = "";
  disabled = false;
  readonly children: FakeNode[] = [];
  private own = "";
  private readonly listeners = new Map<string, Array<(event: unknown) => void>>();

  constructor(id = "") {
    this.id = id;
  }

  get textContent(): string {
    if (this.children.length === 0) return this.own;
    return this.children.map((child) => child.textContent).join("");
  }

  set textContent(text: string) {
    this.children.length = 0;
    this.own = "";
    if (text === "") return;
    const leaf = new FakeNode("");
    leaf.own = text;
    this.children.push(leaf);
  }

  appendChild(child: LoomElement): void {
    this.children.push(child as FakeNode);
  }

  addEventListener(type: string, listener: (event: LoomEvent) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener as (event: unknown) => void);
    this.listeners.set(type, list);
  }

  /** What the browser does when a person submits the form. */
  fire(type: string, event: unknown = { preventDefault() {} }): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }

  focus(): void {}
  getAttribute(): string | null {
    return null;
  }
  closest(): LoomElement | null {
    return null;
  }
}

/** The nine ids the page names, and the rig fires events on two of them. */
export const CLIENT_PAGE_IDS = [
  "link",
  "lease",
  "provider",
  "empty",
  "sessions",
  "new",
  "text",
  "start",
  "error",
] as const;

export interface FakeDocument {
  readonly byId: Map<string, FakeNode>;
  getElementById(id: string): FakeNode | null;
  createElement(tag: string): FakeNode;
}

export function fakeDocument(ids: readonly string[] = CLIENT_PAGE_IDS): FakeDocument {
  const byId = new Map<string, FakeNode>();
  for (const id of ids) byId.set(id, new FakeNode(id));
  return {
    byId,
    getElementById: (id: string) => byId.get(id) ?? null,
    createElement: (_tag: string) => new FakeNode(""),
  };
}

export interface FakeTimers {
  readonly intervals: Array<{ ms: number; fn: () => void }>;
  /** How many one-shot timers are waiting: the tick, and nothing else while a page is connected. */
  pending(): number;
  setTimeout(fn: () => void, ms?: number): number;
  clearTimeout(id: number): void;
  setInterval(fn: () => void, ms?: number): number;
  clearInterval(id: number): void;
  /** RUN THE CLOCK FORWARD, firing what is due in order, including whatever those fire schedules. */
  advance(ms: number): void;
}

export function fakeTimers(): FakeTimers {
  let now = 0;
  let nextId = 1;
  const due: Array<{ id: number; at: number; fn: () => void }> = [];
  const intervals: Array<{ ms: number; fn: () => void }> = [];
  return {
    intervals,
    pending: () => due.length,
    setTimeout(fn: () => void, ms = 0): number {
      const id = nextId++;
      due.push({ id, at: now + ms, fn });
      return id;
    },
    clearTimeout(id: number): void {
      const at = due.findIndex((timer) => timer.id === id);
      if (at !== -1) due.splice(at, 1);
    },
    setInterval(fn: () => void, ms = 0): number {
      // RECORDED AND NOT ARMED. A page that sets one has already failed the design's "no poll" test, and a rig
      // that quietly ran it would be hiding the thing under test.
      intervals.push({ ms, fn });
      return nextId++;
    },
    clearInterval(): void {},
    advance(ms: number): void {
      const until = now + ms;
      for (;;) {
        const ready = due.filter((timer) => timer.at <= until).sort((a, b) => a.at - b.at)[0];
        if (ready === undefined) break;
        due.splice(due.indexOf(ready), 1);
        now = ready.at;
        ready.fn();
      }
      now = until;
    },
  };
}

/**
 * A CLIENT LEASE AS THE WIRE CARRIES ONE: `loom-client.v1.<base64url payload>.<signature>` (`relay/lease.ts`
 * `splitWire`).
 *
 * THE SIGNATURE IS JUNK AND THAT IS FINE: the page READS a lease and never verifies one - the relay's edge
 * does that, before any socket opens - so what a fixture has to get right is the payload. Two fields are
 * load-bearing here and neither is decoration: `deviceId` is the MACHINE, signed for the id the rig's own key
 * makes (`DeviceEnd` presents that key in its hello) because the handshake PINS the two together
 * (`client.ts` `pinnedDeviceId` + `browserDeviceIdOfKey`), and `exp` is what the page's entitlement reads.
 *
 * AND NOTHING ELSE IS IN IT: `clientId` was the third field the account signed until 2026-10-17 and it was
 * deleted, so a fixture that put it back would be a lease the reader REFUSES (`relay/lease.ts`
 * `parseClientLease`) rather than a fuller one.
 */
export function clientLease(
  options: { exp: number; deviceId?: string },
): string {
  const payload = {
    v: LEASE_VERSION,
    account: "acct-fixture",
    deviceId: options.deviceId ?? ADMISSION.id,
    exp: options.exp,
  };
  const signature = new Uint8Array(64).fill(7);
  return CLIENT_PREFIX + LEASE_VERSION + "." +
    base64url(new TextEncoder().encode(JSON.stringify(payload))) + "." + base64url(signature);
}

/** A lease good for fifteen minutes, which is the renewal the account makes when it still believes in one. */
export function liveLease(): string {
  return clientLease({ exp: Date.now() + 15 * 60 * 1000 });
}

/** The same lease, an instant after the account stopped renewing it. */
export function spentLease(): string {
  return clientLease({ exp: Date.now() - 1000 });
}

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// ---------------------------------------------------------------------------------------------------
// THE PAGE, RUN AS THE BROWSER RUNS IT
// ---------------------------------------------------------------------------------------------------

/** The page, where the relay's own asset layer looks for it (`relay/worker/wrangler.toml`, `[assets]`). */
export const CLIENT_PAGE = new URL("../../relay/worker/assets/client/index.html", import.meta.url);

export async function clientPageHtml(): Promise<string> {
  return await Deno.readTextFile(CLIENT_PAGE);
}

/**
 * THE PAGE'S OWN SCRIPT, out of the document it ships in, and the extraction is deliberately strict: ONE
 * `<script>` and no second one, so a page that grows another file fails here rather than in the rig's
 * confusion.
 */
export function scriptOf(html: string): string {
  const found = /<script>([\s\S]*?)<\/script>/.exec(html);
  if (found === null) throw new Error("the client page carries no inline script");
  if (/<script/.test(html.slice(found.index + found[0].length))) {
    throw new Error("the client page carries more than one script");
  }
  return found[1];
}

/**
 * THE BROWSER'S SOCKET, as the page uses one: the transport dials it and every message goes into the Pipe.
 *
 * THE PAGE NEVER SPELLS `WebSocket` ITSELF - `LoomClient` dials with `webSocketTransport()`, which does - so
 * this class is injected under that name and the transport's own dial runs unchanged. It is the same shape the
 * phone's rig injected (tests/relay_peer_page_test.ts, deleted 2026-10-19 with the page), for the same reason.
 */
export class FakeSocket {
  binaryType = "blob";
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  readonly sent: unknown[] = [];
  private conn: { send: (data: never) => void; close: () => void } | null = null;

  constructor(
    readonly url: string,
    readonly protocols: string[],
    private readonly pipe: Pipe,
  ) {
    pipe.dial(url, protocols, {
      open: (conn) => {
        this.conn = conn as never;
        this.onopen?.();
      },
      message: (data) => this.onmessage?.({ data }),
      // A browser always hands `onclose` a CloseEvent, so the fake does too - one without it would pass for
      // code that reads `event.code` only because nothing here ever read it.
      closed: (code, reason) => this.onclose?.({ code: code ?? 1006, reason: reason ?? "" }),
    });
  }

  send(data: unknown): void {
    this.sent.push(data);
    if (this.conn !== null) (this.conn.send as (d: unknown) => void)(data);
  }

  close(): void {
    this.conn?.close();
  }
}

export interface BootOptions {
  /** What the browser holds. The default is a client's lease, which is what a paired tab holds. */
  lease?: string | null;
  html?: string;
  /** THE ADDRESS THE PAGE WAS OPENED AT: what `?ticket=` is read out of, and out of nothing else. */
  search?: string;
  /**
   * WHAT THIS PAGE'S `fetch` IS. The account is ANOTHER ORIGIN and the ticket exchange is the ONE call
   * this page makes outside its own tunnel, so a test hands the browser in and hears what was asked - the
   * module that makes the call (`relay/peer/credential.ts` `claimTicket`) takes it as an argument for
   * exactly that reason. NOTHING IS INVENTED WHEN IT IS LEFT OUT: the default records the call and refuses,
   * so a page reaching the network in a test that handed it no network is a failure with the url in it.
   */
  fetch?: typeof fetch;
}

export interface PageRig {
  readonly document: FakeDocument;
  readonly machine: StandIn;
  readonly timers: FakeTimers;
  readonly storage: Map<string, string>;
  readonly pipe: Pipe;
  /** The sockets the page dialled, in order. */
  readonly sockets: FakeSocket[];
  /** THE CALLS THIS PAGE MADE OUTSIDE ITS OWN TUNNEL, as sentences: `POST https://loombot.ai/...`. */
  accountCalls(): string[];
  /** The node a test reads a sentence off. */
  node(id: string): FakeNode;
  /** The requests the MACHINE answered, in order, as sentences: `GET /apis/sessions` and so on. */
  asked(): string[];
  /** The page is connected: the machine's own socket answered and the page accepted it. */
  connected(): boolean;
  /** ONE SECOND OF THE PAGE'S OWN CLOCK, and everything it set in motion. */
  everySecond(): Promise<void>;
  /**
   * LET THE PAGE'S SECOND RUN UNTIL `what` IS TRUE. The page's own clock is fake and the TRANSPORT's is not
   * (a session's backoff is `Date.now()`, as it is in a browser), so a reconnect is waited for in REAL time
   * while the page's ticks are driven by hand. This is what puts "one snapshot per reconnect" in reach.
   */
  until(what: () => boolean, ms?: number): Promise<boolean>;
  close(): Promise<void>;
}

/**
 * LET THE PAGE'S OWN PROMISES LAND. A real tick rather than a count of microtasks, because the bodies of these
 * answers are real `Response`s over a real socket into a real `Deno.serve`: their timing is not ours to assume.
 */
export async function settle(turns = 3): Promise<void> {
  for (let i = 0; i < turns; i++) {
    for (let j = 0; j < 4; j++) await Promise.resolve();
    await new Promise((resolve) => globalThis.setTimeout(resolve, 1));
  }
}

/**
 * BOOT THE PAGE: the SHIPPED document's own bytes, a fake document, and a real machine behind a real session.
 * The globals the page may see are injected as parameters of `new Function` - the trick the phone's rig plays -
 * so nothing on this process's own globalThis is touched and two tests cannot leak into each other.
 */
export async function bootPage(options: BootOptions = {}): Promise<PageRig> {
  const html = options.html ?? await clientPageHtml();
  const document = fakeDocument();
  const timers = fakeTimers();
  const storage = new Map<string, string>();
  const lease = options.lease === undefined ? liveLease() : options.lease;
  if (lease !== null) storage.set("loom.client.lease", lease);
  const pipe = new Pipe();
  const machine = startStandIn();
  const sockets: FakeSocket[] = [];
  // THE ADDRESS THE PAGE WAS OPENED AT, ticket and all: `location.search` is the ONE place a ticket comes
  // from (`relay/peer/credential.ts` `ticketFromSearch`), so a test that leaves it empty is testing a page
  // nobody linked to.
  const search = options.search ?? "";
  const location: LoomLocation = {
    href: PAGE_ORIGIN + "/" + search,
    origin: PAGE_ORIGIN,
    pathname: "/",
    search,
  };
  const sessionStorage: LoomStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => {
      storage.set(key, value);
    },
  };
  class Injected extends FakeSocket {
    constructor(url: string, protocols: string | string[] = []) {
      super(url, [protocols].flat(), pipe);
      sockets.push(this);
      // THE RELAY ANSWERS EVERY DIAL AND THE MACHINE IS BEHIND IT: the socket opens, and the device side of
      // the link sends its hello. A microtask rather than the same turn, because `dial` is a call the
      // transport is in the middle of when this runs - a browser's socket never opens before its constructor
      // returned - and it is also what makes a RECONNECT work: the transport re-dials on its own backoff, and
      // a link is ready for it each time. ONE RNG STREAM FOR THE MACHINE, shared by every connection: a device
      // that reused a handshake nonce on its second dial would be a device this end rightly refuses.
      queueMicrotask(() => {
        pipe.open();
        new DeviceEnd(pipe, door(), deviceRandom).attach();
      });
    }
  }
  const deviceRandom = countingBytes();
  const door = () =>
    new StreamDoor({
      door: loopbackDoor(machine.port, { stamp: { name: VIA_RELAY_HEADER, value: STAMP } }),
    });
  // AND THE PAGE'S OWN `fetch`: the test's, or a refusal that says what was asked. It is a FREE name in the
  // page's source (`relay/peer/client_page.ts`), so this is where it comes from - the same trick the three
  // DOM names above are handed by.
  const calls: string[] = [];
  const handed = options.fetch;
  const pageFetch: typeof fetch = (input, init) => {
    calls.push((init?.method ?? "GET") + " " + String(input));
    if (handed === undefined) {
      return Promise.reject(
        new Error("this page reached the network, and no test handed it one: " + String(input)),
      );
    }
    return handed(input, init);
  };
  const run = new Function(
    "document",
    "location",
    "sessionStorage",
    "fetch",
    "WebSocket",
    "setTimeout",
    "clearTimeout",
    "setInterval",
    "clearInterval",
    scriptOf(html),
  ) as (...args: unknown[]) => void;
  run(
    document,
    location,
    sessionStorage,
    pageFetch,
    Injected,
    timers.setTimeout,
    timers.clearTimeout,
    timers.setInterval,
    timers.clearInterval,
  );
  const rig: PageRig = {
    document,
    machine,
    timers,
    storage,
    pipe,
    sockets,
    node(id: string): FakeNode {
      const found = document.byId.get(id);
      if (found === undefined) throw new Error("the page has no node " + id);
      return found;
    },
    asked(): string[] {
      return machine.seen.map((request) => request.method + " " + request.path);
    },
    accountCalls(): string[] {
      return [...calls];
    },
    connected(): boolean {
      return machine.clients > 0;
    },
    async everySecond(): Promise<void> {
      timers.advance(1000);
      await settle();
    },
    async until(what: () => boolean, ms = 5_000): Promise<boolean> {
      const deadline = Date.now() + ms;
      while (Date.now() < deadline) {
        if (what()) return true;
        timers.advance(1000);
        await new Promise((resolve) => globalThis.setTimeout(resolve, 2));
      }
      return what();
    },
    close(): Promise<void> {
      return machine.close();
    },
  };
  await settle();
  return rig;
}
