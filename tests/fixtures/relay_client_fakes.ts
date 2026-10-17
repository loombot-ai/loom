/**
 * THE MOCK RELAY, AND THE FAKE BROWSER AROUND IT, for the client page at
 * `relay/worker/assets/client/index.html` (Phase 1b of the relay rewrite; the design is loom-hq
 * `docs/pairing-account-binding-and-the-client-channel.md`, 1.6 and Phases 1b, 2 and 3).
 *
 * WHY A MOCK AT ALL, and it is the phase's own reason rather than a shortcut: the page's first cut has to
 * prove its SHAPE - one snapshot on load, one on every reconnect, no poll, every render drawn from the
 * snapshot - and Phase 2 is where the real vocabulary lands. A mock of the four paths lets this run beside
 * that work instead of after it.
 *
 * WHAT THE MOCK IS A MOCK OF: the CLIENT'S WHOLE INVENTORY, which is four paths and one socket (Phase 2) -
 * `GET /sessions` (the snapshot's list), `POST /sessions` (the one action the page has), `GET`+`POST
 * /provider`, the rename below `/a/<id>`, and `POST /close`. THE FOURTEEN THAT
 * RIDE WITH THE OLD PAGE ARE NOT HERE, and a test says so: this mock refuses everything else, so a route
 * creeping back into the client is a red test rather than a surprise in Phase 5.
 *
 * WHAT THE MOCK IS NOT: a server. It stores its state in memory, it signs and verifies nothing, and its
 * answers carry the FIELDS THE PAGE DRAWS rather than today's whole projections. Where a shape is a choice
 * it says so at the line that makes it.
 */

/** One request the page made, in the order it made it. */
export interface ClientRequest {
  method: string;
  path: string;
  body: unknown;
}

/** A row of `GET /sessions`, carrying the fields the client's screen names (`loomd/registry.ts`). */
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

/** What `GET /provider` answers, cut down to what the page draws out of `ProviderState`. */
export interface MockProvider {
  ok: boolean;
  protocols: string[];
  configured: boolean;
  running: { spec: string } | null;
  label: string | null;
}

/** The browser's own `WebSocket`, as far as the page uses one. */
export interface MockSocket {
  readonly url: string;
  readonly protocols: string[];
  readyState: number;
  readonly sent: string[];
  onopen: (() => void) | null;
  onmessage: ((message: { data: string }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
  /** The far end accepts: `onopen` fires, as the browser fires it. */
  open(): void;
  /** The far end pushes an event: ONE frame, whatever the frame says. */
  tell(event: unknown): void;
  /** The connection goes away, which is what a reconnect is a response to. */
  drop(): void;
}

export interface MockRelay {
  readonly requests: ClientRequest[];
  readonly sockets: MockSocket[];
  readonly sessions: MockSession[];
  readonly provider: MockProvider;
  /** `POST /close` landed. */
  closed: boolean;
  readonly WebSocket: new (url: string, protocols?: string[]) => MockSocket;
  fetch(input: string, init?: RequestInitLike): Promise<Response>;
  /** HOLD THE ANSWERS, so a test can have an event arrive while a snapshot is in flight. */
  hold(): void;
  release(): void;
  /** A session opened somewhere else - the fact a later snapshot is asking about. */
  addSession(title: string): MockSession;
  socketAt(index: number): MockSocket;
}

/** The three fields of `RequestInit` the page is allowed to send, so a page that sends more is a red test. */
export interface RequestInitLike {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

/** A title, spelled the way the page would see one: the first request, clamped. */
function titleOf(text: string): string {
  const one = text.trim().split("\n")[0];
  return one.length > 40 ? one.slice(0, 40) : one;
}

/**
 * THE MOCK: four paths, one socket, and a state a test can move underneath the page.
 *
 * `hold()`/`release()` are the only part that is not a plain in-memory server, and they exist because one
 * of the design's claims can only be tested with time in the middle of it: an event that arrives WHILE a
 * snapshot is in flight must not start a second one.
 */
export function mockRelay(): MockRelay {
  const requests: ClientRequest[] = [];
  const sockets: MockSocket[] = [];
  const sessions: MockSession[] = [];
  let held: Array<() => void> = [];
  let holding = false;

  const relay: MockRelay = {
    requests,
    sockets,
    sessions,
    provider: {
      ok: true,
      protocols: ["anthropic", "openai"],
      configured: true,
      running: { spec: "anthropic:claude-a" },
      label: "claude-a",
    },
    closed: false,
    WebSocket: class implements MockSocket {
      readonly url: string;
      readonly protocols: string[];
      readyState = 0;
      readonly sent: string[] = [];
      onopen: (() => void) | null = null;
      onmessage: ((message: { data: string }) => void) | null = null;
      onclose: (() => void) | null = null;
      onerror: (() => void) | null = null;

      constructor(url: string, protocols?: string[]) {
        this.url = url;
        this.protocols = protocols ?? [];
        sockets.push(this);
      }

      open(): void {
        this.readyState = 1;
        this.onopen?.();
      }

      tell(event: unknown): void {
        this.onmessage?.({ data: JSON.stringify(event) });
      }

      drop(): void {
        this.readyState = 3;
        this.onclose?.();
      }
    },
    fetch: (input: string, init?: RequestInitLike): Promise<Response> => {
      const method = (init?.method ?? "GET").toUpperCase();
      const body: unknown = init?.body === undefined ? undefined : JSON.parse(init.body);
      requests.push({ method, path: input, body });
      const answer = () => route(relay, method, input, body);
      if (!holding) return Promise.resolve(answer());
      // A GATED ANSWER: the request has been made and the page is waiting on it.
      return new Promise<Response>((resolve) => {
        held.push(() => resolve(answer()));
      });
    },
    hold(): void {
      holding = true;
    },
    release(): void {
      holding = false;
      const waiting = held;
      held = [];
      for (const give of waiting) give();
    },
    addSession(title: string): MockSession {
      const session: MockSession = {
        id: "s-" + (sessions.length + 1),
        title: titleOf(title),
        last: title,
        path: "/one/workdir",
        created: 1_700_000_000_000 + sessions.length,
        at: 1_700_000_000_000 + sessions.length,
        status: "idle",
        running: true,
      };
      sessions.unshift(session);
      return session;
    },
    socketAt(index: number): MockSocket {
      const socket = sockets[index];
      if (socket === undefined) throw new Error("no socket was dialled at index " + index);
      return socket;
    },
  };
  return relay;
}

/**
 * THE ROUTE TABLE, which IS the inventory: four paths and nothing else.
 *
 * The shapes are today's (`loomd/routes.ts`, `loomd/provider_api.ts`) as far as the page reads them, with
 * one addition the design asks for: `GET /sessions` answers the LEASE beside the list, because 1.6's
 * snapshot has to answer what this client may still do and not only which sessions exist. Where that field
 * rides once Phase 2 writes the vocabulary is Phase 2's to name.
 */
function route(relay: MockRelay, method: string, path: string, body: unknown): Response {
  const field = (name: string): unknown => {
    if (body === null || typeof body !== "object") return undefined;
    return (body as Record<string, unknown>)[name];
  };
  if (method === "GET" && path === "/sessions") {
    // THE LIST AND NOTHING ELSE. A lease beside it was this mock's first shape, and it was wrong: the
    // entitlement is the credential the CLIENT holds, answered by its own expiry and by the relay's refusal
    // at the next handshake. `tests/relay_client_page_test.ts` says so from the page's side, and the page
    // carries the whole argument where it reads it.
    return Response.json(relay.sessions);
  }
  if (method === "POST" && path === "/sessions") {
    const text = field("text");
    if (typeof text !== "string" || !text.trim()) {
      return Response.json(
        { ok: false, reason: "a session starts with a request - type something and send it" },
        { status: 400 },
      );
    }
    const session = relay.addSession(text);
    // THE ID AND NOTHING ELSE: the row appears from the NEXT SNAPSHOT rather than from this answer.
    return Response.json({ ok: true, id: session.id, name: session.title });
  }
  if (method === "GET" && path === "/provider") return Response.json(relay.provider);
  if (method === "POST" && path === "/provider") {
    // TODAY'S ROUTE TAKES A WHOLE ENTRY (`loomd/provider_api.ts`: protocol, model, name, keyEnv...). The
    // mock carries the ONE field the page draws, so the test is about the page rather than about a form.
    const spec = field("spec");
    if (typeof spec !== "string" || !spec.trim()) {
      return Response.json({ ok: false, reason: "expected JSON {spec}" }, { status: 400 });
    }
    relay.provider.running = { spec };
    relay.provider.configured = true;
    relay.provider.label = spec.split(":")[1] ?? spec;
    return Response.json({ ok: true, state: relay.provider });
  }
  const rename = /^\/a\/([^/]+)\/rename$/.exec(path);
  if (rename !== null && method === "POST") {
    const id = decodeURIComponent(rename[1]);
    const name = field("name");
    if (typeof name !== "string") {
      return Response.json(
        { ok: false, reason: "expected JSON {name} - a string, empty to clear the name" },
        { status: 400 },
      );
    }
    const session = relay.sessions.find((row) => row.id === id);
    if (session === undefined) {
      return Response.json({ ok: false, reason: "no such session: " + id }, { status: 404 });
    }
    session.title = name === "" ? titleOf(session.last) : name;
    return Response.json({ ok: true, name: session.title, from: "user" });
  }
  if (method === "POST" && path === "/close") {
    // WHAT `/close` IS TODAY: loomd's dev-only close, posted with no body (`client/panel.js`), so it is
    // the MACHINE that goes away and not a session. Phase 2's prose calls the same path "closing a
    // session"; the path cannot name one, so the route's own meaning is what the mock carries.
    relay.closed = true;
    return Response.json({ ok: true });
  }
  return Response.json(
    { ok: false, reason: "the client's inventory has no " + method + " " + path },
    { status: 404 },
  );
}

// ---------------------------------------------------------------------------------------------------
// THE FAKE BROWSER: a document of nine nodes, a storage, and a clock
// ---------------------------------------------------------------------------------------------------

/**
 * ONE NODE, with the DOM the page is allowed to use and nothing else: `textContent`, `hidden`, `value`,
 * `disabled`, `className`, `appendChild`, `addEventListener`, and a form's `preventDefault` on an event.
 *
 * `textContent` behaves as the DOM's does and not as a string field: setting it REPLACES the children with
 * one text node, and reading it is the concatenation of the children. That is what makes reading a row
 * honest - a title with a status appended reads as both.
 */
export class FakeNode {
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

  appendChild(child: FakeNode): void {
    this.children.push(child);
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  /** What the browser does when a person submits the form. */
  fire(type: string, event: unknown = { preventDefault() {} }): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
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
  querySelector(selector: string): FakeNode | null;
  createElement(tag: string): FakeNode;
}

export function fakeDocument(ids: readonly string[] = CLIENT_PAGE_IDS): FakeDocument {
  const byId = new Map<string, FakeNode>();
  for (const id of ids) byId.set(id, new FakeNode(id));
  return {
    byId,
    querySelector(selector: string): FakeNode | null {
      return byId.get(selector.replace(/^#/, "")) ?? null;
    },
    createElement(_tag: string): FakeNode {
      return new FakeNode("");
    },
  };
}

export interface FakeTimers {
  readonly intervals: Array<{ ms: number; fn: () => void }>;
  /** How many one-shot timers are waiting: a poll between ticks is one of these. */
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
      // RECORDED AND NOT ARMED. A page that sets one has already failed the design's "no poll" test, and a
      // rig that quietly ran it would be hiding the thing under test.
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
 * A CLIENT LEASE AS THE WIRE CARRIES ONE: `loom-client.v1.<base64url payload>.<signature>`
 * (`relay/lease.ts` `splitWire`).
 *
 * THE SIGNATURE IS JUNK AND THAT IS FINE: the page READS a lease and never verifies one - the relay's edge
 * does that, before any socket opens - so what the page needs from a fixture is a payload whose `exp` says
 * what the test wants it to say. The two copies of the wire's own words are asserted against `relay/lease.ts`
 * rather than trusted.
 */
export function clientLease(
  options: { exp: number; clientId?: string; deviceId?: string },
): string {
  const payload = {
    v: LEASE_VERSION,
    account: "acct-fixture",
    deviceId: options.deviceId ?? "0".repeat(32),
    exp: options.exp,
    clientId: options.clientId ?? "cl-fixture",
  };
  const signature = new Uint8Array(64).fill(7);
  return CLIENT_PREFIX + LEASE_VERSION + "." +
    base64url(new TextEncoder().encode(JSON.stringify(payload))) + "." + base64url(signature);
}

/** A lease good for fifteen minutes, which is the renewal the account makes when it still believes in one. */
export function liveLease(clientId?: string): string {
  return clientLease({ exp: Date.now() + 15 * 60 * 1000, clientId: clientId });
}

/** The same lease, an instant after the account stopped renewing it. */
export function spentLease(clientId?: string): string {
  return clientLease({ exp: Date.now() - 1000, clientId: clientId });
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
import { CLIENT_PREFIX, LEASE_VERSION } from "../../relay/lease.ts";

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

export interface BootOptions {
  /** What the browser holds. The default is a client's lease, which is what a paired tab holds. */
  lease?: string | null;
  html?: string;
}

export interface PageRig {
  readonly document: FakeDocument;
  readonly relay: MockRelay;
  readonly timers: FakeTimers;
  readonly storage: Map<string, string>;
  /** The node a test reads a sentence off. */
  node(id: string): FakeNode;
  /** The `n`th socket the page dialled. */
  socket(index?: number): MockSocket;
  /** The requests the relay has answered, as sentences: `GET /sessions` and so on. */
  asked(): string[];
}

/**
 * BOOT THE PAGE: its own bytes, a fake document, a fake socket and a fake clock. The script is run through
 * `new Function` with the globals it may see INJECTED as parameters - the trick
 * `tests/relay_peer_page_test.ts` plays on the phone's page - so nothing global is touched and two tests
 * cannot leak into each other.
 */
export async function bootPage(options: BootOptions = {}): Promise<PageRig> {
  const html = options.html ?? await clientPageHtml();
  const relay = mockRelay();
  const document = fakeDocument();
  const timers = fakeTimers();
  const storage = new Map<string, string>();
  const lease = options.lease === undefined ? liveLease("one-tab") : options.lease;
  if (lease !== null) storage.set("loom.client.lease", lease);
  const sessionStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => {
      storage.set(key, value);
    },
  };
  const run = new Function(
    "document",
    "sessionStorage",
    "WebSocket",
    "fetch",
    "setTimeout",
    "clearTimeout",
    "setInterval",
    "clearInterval",
    scriptOf(html),
  ) as (
    document: FakeDocument,
    sessionStorage: {
      getItem(key: string): string | null;
      setItem(key: string, value: string): void;
    },
    WebSocket: MockRelay["WebSocket"],
    fetch: MockRelay["fetch"],
    setTimeout: (fn: () => void, ms?: number) => number,
    clearTimeout: (id: number) => void,
    setInterval: (fn: () => void, ms?: number) => number,
    clearInterval: (id: number) => void,
  ) => void;
  run(
    document,
    sessionStorage,
    relay.WebSocket,
    relay.fetch,
    timers.setTimeout,
    timers.clearTimeout,
    timers.setInterval,
    timers.clearInterval,
  );
  // THE PAGE'S OWN FIRST SNAPSHOT IS IN FLIGHT, so the rig waits for it before handing the page back: a
  // test that then counts requests is counting what the LOAD did rather than what a race did.
  await settle();
  return {
    document,
    relay,
    timers,
    storage,
    node(id: string): FakeNode {
      const found = document.byId.get(id);
      if (found === undefined) throw new Error("the page has no node " + id);
      return found;
    },
    socket(index = 0): MockSocket {
      return relay.socketAt(index);
    },
    asked(): string[] {
      return relay.requests.map((request) => request.method + " " + request.path);
    },
  };
}

/**
 * LET THE PAGE'S OWN PROMISES LAND. A real tick rather than a count of microtasks, because the bodies of
 * these answers are real `Response`s: their `json()` is Deno's, and its own timing is not ours to assume.
 */
export async function settle(turns = 3): Promise<void> {
  for (let i = 0; i < turns; i++) {
    await new Promise((resolve) => globalThis.setTimeout(resolve, 0));
  }
}
