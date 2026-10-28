// THE AGREEMENT THAT MAKES AN APP FRAME A REAL ADDRESS, HELD IN TWO PLACES THAT MUST NOT DRIFT.
//
// `client/platform.relay.js` `appFrameAddress` builds `/d/<device>` + the machine's own app path, and the
// service worker (`relay/peer/sw_source.ts`) takes the `/d/<device>` back off and carries the rest to the
// machine. Two regexes, one address, and NOTHING RUNS BOTH OF THEM: the page is in a browser and the worker is
// in a worker, so a test is the only place the pair can be tried against each other (card
// t20261022-032133-ed06, and the same reason `tests/client_renewal_gate_test.ts` exists for `renewalGuard`).
import { assert, assertEquals } from "@std/assert";
import {
  CARRIED_FRAME,
  PATIENCE_MS,
  SERVICE_WORKER_PATH,
  SERVICE_WORKER_SOURCE,
} from "../relay/peer/sw_source.ts";
// THE WORDS THE BANNER SHOWS ARE THE MACHINE'S OWN (cards t20261026-050930-1717 and t20261028-040757-2093): the
// worker's source INTERPOLATES these, so importing them here is not a second copy - it is the same constants, and
// the assertions below failing would mean the interpolation stopped happening.
import { NOTIFY_TITLE, SENTENCES } from "../loomd/notify.ts";

const DEVICE = "0123456789abcdef0123456789abcdef";
const SESSION = "20261002T033536";

/**
 * THE PAGE, IMPORTED THE WAY `tests/upload_across_refresh_test.ts` imports it: the document's globals first,
 * because the module reads them at load, and no page is ever run by `deno test`.
 */
async function platform(): Promise<{
  appFrameAddress: (path: string) => string | null;
  carriedPath: (path: string) => string | null;
  machinePath: (path: string) => string;
}> {
  const g = globalThis as unknown as Record<string, unknown>;
  g.LOOM_ACCOUNT_ORIGIN = "https://account.test";
  g.LOOM_CAPS_ACCOUNT = false;
  g.LOOM_CAPS_DEVICES = false;
  g.LOOM_CAPS_PAIRING = false;
  // THE TWO THE ADDRESS IS BUILT FROM: the mount this page is at (`/s/<session>`, `machinePath`), and the
  // device the lease named (`deviceHeld`, `sessionStorage`). Both are stubbed rather than emulated: what is
  // under test is the ADDRESS, not a browser's storage.
  Object.defineProperty(globalThis, "location", {
    value: { pathname: "/s/" + SESSION, origin: "https://relay.test", host: "relay.test" },
    configurable: true,
  });
  Object.defineProperty(globalThis, "sessionStorage", {
    value: {
      getItem: (key: string) => key === "loom.client.device" ? DEVICE : null,
      setItem: () => {},
      removeItem: () => {},
    },
    configurable: true,
  });
  return await import("../client/platform.relay.js") as unknown as {
    appFrameAddress: (path: string) => string | null;
    carriedPath: (path: string) => string | null;
    machinePath: (path: string) => string;
  };
}

/**
 * **THE EDGE'S DEVICE PREFIX IS THE PAGE'S, NOT THE MACHINE'S** (2026-10-24, card t20261023-235935-762c).
 *
 * `contentBase()` is `location.pathname`, and under the relay client that is `/d/<device>/s/<id>`, so every
 * address this page builds from it begins with the device pair. It went down the tunnel still spelled
 * `/d/<device>/s/<id>/shown/<key>`, which is not an address loomd has: the fetch failed, `assetUrl` answered
 * `data:,`, and a picture became a broken glyph. The machine's own home was untouched, because there `assetUrl`
 * is the identity function.
 *
 * WHY THE TESTS ABOVE DID NOT CATCH IT: `platform()` stubs `location.pathname` to the MACHINE's spelling,
 * `/s/<session>`, so nothing in this file had ever passed a `/d/<device>` path through. This one does, for
 * every caller there is, and then holds the machine's own spelling still.
 */
Deno.test("the machine never sees the edge's device prefix: a shown picture, an upload, an api path, the root", async () => {
  const { machinePath } = await platform();
  assertEquals(
    machinePath("/d/" + DEVICE + "/s/" + SESSION + "/shown/abc.png"),
    "/a/" + SESSION + "/shown/abc.png",
    "the picture a block names, which is the one this card is about",
  );
  assertEquals(
    machinePath("/d/" + DEVICE + "/s/" + SESSION + "/upload/x"),
    "/a/" + SESSION + "/upload/x",
    "an upload from the picker, which is the case t20261022-043219-09eb added",
  );
  assertEquals(machinePath("/d/" + DEVICE + "/apis/sessions"), "/apis/sessions", "an API path");
  assertEquals(machinePath("/d/" + DEVICE), "/", "the client's root, which the machine spells /");
  // AND ON THE MACHINE'S OWN HOME NOTHING MOVES, which is the half a regression here would quietly break.
  assertEquals(machinePath("/s/" + SESSION + "/shown/abc.png"), "/a/" + SESSION + "/shown/abc.png");
  assertEquals(machinePath("/apis/provider"), "/apis/provider");
});

/**
 * A ROW'S OWN VERBS ARE THE MACHINE'S PATH, ON BOTH HOMES, AND THE RELAY MUST NOT REWRITE THEM (card
 * t20261024-035214-0959).
 *
 * `client/panel.js` builds every per-session verb as `/a/<id>/<verb>` — stop, rename, model, and now `open`,
 * which is the ask a switch makes for a row that says it is closed. Those are LOOMD's paths already
 * (`relay/peer/client.ts` `call`: the path is "LOOMD's ... never a path below /d/<id>"), so on the relay
 * they ride the tunnel as they are and the edge needs to know nothing about this route — the other half of
 * the picture and the upload above, in the other direction.
 *
 * WOULD BREAK: a rewrite that put this page's mount back on (`/s/<id>/open`), or that turned it into
 * `/d/<device>/...` — an address loomd does not have, which is exactly how a pasted picture 404ed on
 * 2026-10-24.
 */
Deno.test("a row's verbs are already the machine's paths: the relay carries /a/<id>/open untouched", async () => {
  const { machinePath } = await platform();
  for (const verb of ["open", "stop", "rename", "model", "delete"]) {
    assertEquals(
      machinePath("/a/" + SESSION + "/" + verb),
      "/a/" + SESSION + "/" + verb,
      "the machine's own spelling of the " + verb + " verb",
    );
  }
});

Deno.test("an app page's address carries the device, and the machine's own path after it", async () => {
  const { appFrameAddress } = await platform();
  // THE PAGE'S MOUNT SPELLING, which is what `conversation.js` `appUrl` gives (`/s/<session>/app/<name>/`),
  // and the version query it appends. Both must come out as an address this edge ROUTES: `/d/<id>` is the only
  // shape `routeOf` reads.
  assertEquals(
    appFrameAddress("/s/" + SESSION + "/app/board/"),
    "/d/" + DEVICE + "/a/" + SESSION + "/app/board/",
  );
  assertEquals(
    appFrameAddress("/s/" + SESSION + "/app/board/?v=3"),
    "/d/" + DEVICE + "/a/" + SESSION + "/app/board/?v=3",
  );
  // AND NOTHING ELSE IS ADDRESSED THIS WAY. An upload and a picture are not documents: they keep the blob
  // path (`assetUrl`'s), because an `<img>` has no base URL to get wrong and no socket to derive.
  assertEquals(appFrameAddress("/s/" + SESSION + "/upload/8e4ab7a9.png"), null);
  assertEquals(appFrameAddress("/s/" + SESSION + "/shown/abc"), null);
  assertEquals(appFrameAddress("/a/" + SESSION + "/apps"), null);
});

Deno.test("the worker's regex gives the page exactly the path the page will carry", async () => {
  const { appFrameAddress, carriedPath } = await platform();
  const address = appFrameAddress("/s/" + SESSION + "/app/board/");
  assert(address !== null);
  // THE ADDRESS THE FRAME IS ACTUALLY GIVEN, through the worker's own pattern: what comes out is the machine's
  // spelling, which is what the tunnel answers (`loomd/routes.ts` `^/a/([^/]+)/app/([^/]+)(?:/(.*))?$`).
  const found = CARRIED_FRAME.exec(new URL("https://relay.test" + address).pathname);
  assert(found !== null, "the worker did not recognise the address the page builds");
  // THE FIRST CAPTURE IS THE DEVICE, which the worker keeps to put a machine path back on this origin
  // (`onThisOrigin`); the second is what the page is asked to carry.
  assertEquals(found[1], DEVICE);
  assertEquals(found[2], "/a/" + SESSION + "/app/board/");
  assertEquals(carriedPath(found[2]), "/a/" + SESSION + "/app/board/");
  // AND A SUBRESOURCE IS THE SAME SHAPE, one segment further, with a query: `app.js` is the file whose absence
  // was half the measured fault.
  const script = CARRIED_FRAME.exec("/d/" + DEVICE + "/a/" + SESSION + "/app/board/app.js?v=3");
  assert(script !== null);
  assertEquals(script[2], "/a/" + SESSION + "/app/board/app.js?v=3");
  assertEquals(carriedPath(script[2]), "/a/" + SESSION + "/app/board/app.js?v=3");
});

Deno.test("everything the frame asks for that is NOT an app path is left to the network", async () => {
  const { carriedPath } = await platform();
  // THE ROOT-ABSOLUTE SHEET IS THE ONE THAT MATTERS AND IT IS DELIBERATELY NOT CARRIED: the edge's own build
  // writes `assets/theme.css` from `loom/shared/theme.ts` (`apps/loom-relay/build.ts`), so `/theme.css` on this
  // origin is answered by the asset layer - no credential, no tunnel, and no chance of a worker answering it
  // with something the machine never said.
  for (
    const outside of [
      "/theme.css",
      "/client/",
      "/client/ws",
      "/s/" + SESSION,
      "/settings",
      "/d/" + DEVICE + "/device",
      "/a/" + SESSION + "/apps",
    ]
  ) {
    assertEquals(carriedPath(outside), null, outside + " was claimed by the page");
    assertEquals(CARRIED_FRAME.test(outside), false, outside + " was claimed by the worker");
  }
});

Deno.test("the app's OWN SOCKET is not the worker's business, and cannot be: no fetch handler sees one", () => {
  // SAID OUT LOUD BECAUSE THE PATTERN DOES MATCH IT. `CARRIED_FRAME` is a path prefix over
  // `/a/<s>/app/<n>/...`, so `/d/<device>/a/<s>/app/board/ws` matches it - and that costs nothing, because
  // an engine never hands a WebSocket handshake to a `fetch` handler. What the socket needs is the other two
  // ends: the EDGE admits it as the class's fourth member and forwards it to the device (`relay_worker_test.ts`
  // arm four), and the MACHINE admits it by the page token in the page's own bytes (`loomd/routes.ts`
  // `registered.verdict("page", ...)`). A worker that tried to answer it would be answering a handshake it
  // cannot build.
  assertEquals(
    CARRIED_FRAME.exec("/d/" + DEVICE + "/a/" + SESSION + "/app/board/ws")?.[2],
    "/a/" + SESSION + "/app/board/ws",
  );
});

Deno.test("the worker is served at the origin root, so its scope covers what a frame asks for", () => {
  // THE SCOPE IS THE WHOLE MECHANISM: a worker at `/client/sw.js` controls `/client/` and would never see
  // `/d/<device>/a/...`, which is the address the frame loads from. `apps/loom-relay/build.ts` writes this
  // path into `assets/`, and the asset layer serves it at the root.
  assertEquals(SERVICE_WORKER_PATH, "/sw.js");
  assert(
    PATIENCE_MS >= 1000,
    "a worker that gives up in under a second cannot carry a cold tunnel",
  );
});

/**
 * ── AND THE WORKER ITSELF, RUN. ──────────────────────────────────────────────────────────────────────────
 *
 * Everything above checks the AGREEMENT between two spellings. This half runs the bytes that ship: the
 * string `apps/loom-relay/build.ts` writes to `assets/sw.js` is evaluated here against a fake `self`, a fake
 * `clients` and pages that answer the way `platform.relay.js` `carryFor` does - so the fetch handler's own
 * decisions are measured rather than read. Two of them were wrong until Xiaohu's review (2026-10-22): it
 * copied EVERY header the machine answered with, and it asked EVERY top-level page for every asset.
 *
 * THE SCOPE IS FAKE AND THE WORKER IS REAL - `new Function` rather than an import, because the file is a
 * string by design (it must be standalone: it imports nothing at runtime).
 */

/** The origin the worker is served from, which is the only origin it answers for. */
const ORIGIN = "https://relay.test";
/** One machine path, spelled the way the page carries it (`carriedPath`). */
const BOARD = "/a/" + SESSION + "/app/board/";

/** What a page answers with: the shape `platform.relay.js` `carryFor` posts back. */
interface Carried {
  loom: string;
  status?: number;
  reason?: string;
  headers?: [string, string][];
  body?: Uint8Array;
}

/** An answer that IS the machine's: bytes, a type, and the three headers a page must keep. */
function carriedAnswer(text: string, extra: [string, string][] = []): Carried {
  return {
    loom: "carried",
    status: 200,
    headers: [
      ["content-type", "text/html; charset=utf-8"],
      [
        "cache-control",
        "no-cache",
      ],
      ["etag", '"e1"'],
      ...extra,
    ],
    body: new TextEncoder().encode(text),
  };
}

/**
 * A PAGE THE WORKER CAN ASK: a window client with an id and a frame type, which records every path it was
 * asked to carry and answers over the port it was handed - exactly the protocol `carryFor` speaks.
 */
class FakePage {
  readonly id: string;
  readonly frameType: string;
  /** WHAT A BROWSER CALLS "is this page in front" (card t20261028-041748-2963): a visible client is the only kind
   * the worker may suppress anything for, so a test has to be able to say which it is. */
  visibilityState = "visible";
  /** Every message the worker posted to this page other than a carried request, whole. */
  readonly sent: Record<string, unknown>[] = [];
  /** Whether the worker asked this page to come forward - a press on a notification does. */
  focused = 0;
  readonly asks: string[] = [];
  /** Every message the worker sent, whole: a carried POST's method, type and body live on it. */
  readonly messages: {
    loom?: string;
    path?: string;
    method?: string;
    type?: string;
    body?: ArrayBuffer;
  }[] = [];
  private readonly reply: (path: string) => Carried;
  constructor(id: string, frameType: string, reply: (path: string) => Carried) {
    this.id = id;
    this.frameType = frameType;
    this.reply = reply;
  }
  focus(): Promise<void> {
    this.focused++;
    return Promise.resolve();
  }
  postMessage(
    message: { loom?: string; path?: string; method?: string; type?: string; body?: ArrayBuffer },
    ports?: MessagePort[],
  ): void {
    // A MESSAGE THAT IS NOT A CARRIED REQUEST IS RECORDED AND DROPPED: the worker's other direction is
    // `{loom:'open-session'}` (card t20261028-040757-2093), which a page answers by opening that session.
    if (message && message.loom !== "carry") {
      this.sent.push({ ...message });
      return;
    }
    const asked = String(message.path);
    this.asks.push(asked);
    this.messages.push({ ...message });
    const port = (ports ?? [])[0];
    if (!port) return;
    const answer = this.reply(asked);
    queueMicrotask(() => port.postMessage(answer));
  }
}

/** The options of one notification, as `showNotification` received them - the title rides beside them in `Shown`. */
interface ShownOptions {
  body?: string;
  tag?: string;
  renotify?: boolean;
  data?: { at?: number; session?: string };
}

/** One notification the worker showed, as `showNotification` received it. */
interface Shown extends ShownOptions {
  title: string;
}

/**
 * ── ONE EVALUATION OF THE SHIPPED SOURCE, AND THE HANDLERS IT REGISTERED ──────────────────────────────────
 *
 * THE STAGE GREW A REGISTRATION AND A FETCH (card t20261028-040757-2093), because the push handler now asks what
 * it was woken about and the press has to close that session's banners: `self.registration` is a fake that
 * records what it was shown, `self.fetch` is the wake-up door (so the worker's one network call is a VALUE a test
 * chooses rather than a real request), and `self.clients.openWindow` records a page that was opened. `self.fetch`
 * is the same function a worker really reaches - in a WorkerGlobalScope `self` IS the global - which is exactly why
 * the worker calls it that way.
 */
function worker(options: { wake?: () => Promise<Response> } = {}) {
  const handlers = new Map<string, (event: unknown) => unknown>();
  const pages: FakePage[] = [];
  /** Every notification shown, oldest first. */
  const shown: Shown[] = [];
  /** Every notification the fake holds and would answer `getNotifications` with, by tag. */
  const standing: { tag?: string; close: () => void; closed: boolean }[] = [];
  /** Every page the worker opened, by address. */
  const opened: string[] = [];
  /** Every wake-up ask, as `{path, headers}`. */
  const asked: { path: string; headers: Record<string, string> }[] = [];
  const scope = {
    location: { origin: ORIGIN },
    addEventListener: (name: string, fn: (event: unknown) => unknown) => {
      handlers.set(name, fn);
    },
    skipWaiting: () => {},
    clients: {
      claim: () => Promise.resolve(),
      matchAll: () => Promise.resolve(pages.slice()),
      get: (id: string) => Promise.resolve(pages.find((page) => page.id === id)),
      openWindow: (address: string) => {
        opened.push(address);
        return Promise.resolve(null);
      },
    },
    registration: {
      pushManager: {
        getSubscription: () => Promise.resolve({ endpoint: "https://push.example.test/send/one" }),
      },
      showNotification: (title: string, options: ShownOptions = {}) => {
        shown.push({ title, ...options });
        const entry = {
          tag: options.tag,
          closed: false,
          close() {
            entry.closed = true;
          },
        };
        standing.push(entry);
        return Promise.resolve();
      },
      getNotifications: (query: { tag?: string } = {}) =>
        Promise.resolve(
          standing.filter((one) =>
            !one.closed && (query.tag === undefined || one.tag === query.tag)
          ),
        ),
    },
    fetch: (path: string, init: { headers?: Record<string, string> } = {}) => {
      asked.push({ path, headers: init.headers ?? {} });
      return (options.wake ?? (() => Promise.resolve(new Response("{}", { status: 404 }))))();
    },
  };
  new Function("self", SERVICE_WORKER_SOURCE)(scope);
  const handler = (name: string) => {
    const found = handlers.get(name);
    assert(found !== undefined, "the worker registered no " + name + " handler");
    return found;
  };
  // `fetch` STAYS A PLAIN PROPERTY because every test above drives it through `through()`, which was written when
  // this worker had one handler. The three new ones are reached by name.
  return {
    pages,
    shown,
    standing,
    opened,
    asked,
    handlers,
    handler,
    registration: scope.registration,
    fetch: handler("fetch"),
  };
}

/** ONE PUSH, through the handler the worker registered, and everything it did once `waitUntil` settles. */
async function pushed(scope: ReturnType<typeof worker>): Promise<void> {
  let work: Promise<unknown> | null = null;
  scope.handler("push")({
    waitUntil: (answer: Promise<unknown>) => {
      work = answer;
    },
  });
  assert(work !== null, "the push handler said nothing to wait for");
  await work;
}

/** One page telling the worker which session it is showing - the page's half of the same card. */
function showing(scope: ReturnType<typeof worker>, page: FakePage, session: string): void {
  scope.handler("message")({ data: { loom: "showing", session }, source: page });
}

/** ONE PRESS, through the handler the worker registered. */
async function pressed(
  scope: ReturnType<typeof worker>,
  notification: { data?: Record<string, unknown>; close(): void },
): Promise<void> {
  let work: Promise<unknown> | null = null;
  scope.handler("notificationclick")({
    notification,
    waitUntil: (answer: Promise<unknown>) => {
      work = answer;
    },
  });
  assert(work !== null, "the press handler said nothing to wait for");
  await work;
}

/**
 * ONE REQUEST THROUGH THE WORKER, and the answer the frame would be handed - or null when the worker
 * RETURNED, which is how it says "not mine, let the network have it". `clientId`/`resultingClientId` are the
 * event's own two ids, and what the owner lookup reads.
 */
async function through(
  scope: { fetch: (event: unknown) => unknown },
  url: string,
  ids: {
    clientId?: string;
    resultingClientId?: string;
    method?: string;
    body?: BodyInit;
    headers?: Record<string, string>;
  } = {},
): Promise<Response | null> {
  let responded: Promise<Response> | null = null;
  await scope.fetch({
    request: new Request(ORIGIN + url, {
      method: ids.method ?? "GET",
      body: ids.body,
      headers: ids.headers,
    }),
    clientId: ids.clientId ?? "",
    resultingClientId: ids.resultingClientId ?? "",
    respondWith: (answer: Promise<Response>) => {
      responded = answer;
    },
  });
  // NOT ANSWERED MEANS NOT TOUCHED: the worker returning is the whole of what leaves a path to the network.
  return responded === null ? null : await responded;
}

Deno.test("a machine's answer keeps three headers and drops every other one", async () => {
  const scope = worker();
  // THE COOKIE IS THE HAZARD THE REVIEW NAMED: set on THIS origin it would be the relay's credential, not the
  // machine's. The rest are the headers that cannot be true here - a `content-encoding` the door already
  // undid by asking for `identity`, a `content-length` for a body rebuilt in the worker's own scope, and a
  // policy written for the machine's origin, which would refuse the app's own socket in the frame.
  const answer = carriedAnswer("<h1>Tasks</h1>", [
    ["set-cookie", "loom.session=secret; Path=/; HttpOnly"],
    ["content-encoding", "gzip"],
    ["content-length", "18473"],
    ["content-security-policy", "default-src 'self'"],
    ["server", "loomd"],
  ]);
  scope.pages.push(new FakePage("page-a", "top-level", () => answer));
  const response = await through(scope, "/d/" + DEVICE + BOARD);
  assert(response !== null, "the worker left an app page to the network");
  assertEquals(response.status, 200);
  assertEquals(await response.text(), "<h1>Tasks</h1>");
  assertEquals(response.headers.get("content-type"), "text/html; charset=utf-8");
  assertEquals(response.headers.get("cache-control"), "no-cache");
  assertEquals(response.headers.get("etag"), '"e1"');
  assertEquals(
    response.headers.get("set-cookie"),
    null,
    "a machine cookie reached the relay's origin",
  );
  assertEquals(response.headers.get("content-encoding"), null);
  assertEquals(response.headers.get("content-length"), null);
  assertEquals(response.headers.get("content-security-policy"), null);
  assertEquals(response.headers.get("server"), null);
});

Deno.test("the page that owns the frame is asked ONCE, and the other tab is not asked at all", async () => {
  const scope = worker();
  // THE OTHER TAB FIRST IN THE LIST, so an answer that came from a fan-out would show up as an ask here.
  const other = new FakePage("page-b", "top-level", () => carriedAnswer("other"));
  const owner = new FakePage("page-a", "top-level", () => carriedAnswer("mine"));
  scope.pages.push(other, owner);
  // THE FRAME'S DOCUMENT IS NAVIGATED BY THE PAGE THAT SET THE `src`, so `clientId` names it and
  // `resultingClientId` names the frame it is about to create.
  const document = await through(scope, "/d/" + DEVICE + BOARD, {
    clientId: "page-a",
    resultingClientId: "frame-1",
  });
  assert(document !== null);
  assertEquals(await document.text(), "mine");
  assertEquals(owner.asks, [BOARD], "the owner was not asked exactly once");
  assertEquals(other.asks, [], "a tab that does not own this frame was asked");
  // AND THE FRAME'S OWN REQUESTS COST ONE ASK TOO: `app.js` is made by the FRAME's client, whose carrier the
  // document taught the worker. This is the line the fan-out was costing N tunnel round trips for.
  const script = await through(scope, "/d/" + DEVICE + BOARD + "app.js", { clientId: "frame-1" });
  assert(script !== null);
  assertEquals(await script.text(), "mine");
  assertEquals(owner.asks, [BOARD, BOARD + "app.js"]);
  assertEquals(other.asks, [], "a frame's own request was fanned out to another tab");
});

Deno.test("a frame's own files go to the page that carried its document, even with no client id to go on", async () => {
  const scope = worker();
  const owner = new FakePage("page-a", "top-level", () => carriedAnswer("mine"));
  const other = new FakePage("page-b", "top-level", () => carriedAnswer("other"));
  scope.pages.push(other, owner);
  // THE DOCUMENT NAMES NOBODY: a frame restored on load, or an engine that withholds `clientId`. The fan-out
  // is what happens, and the answer teaches the worker the app's carrier.
  const document = await through(scope, "/d/" + DEVICE + BOARD);
  assert(document !== null);
  assertEquals(owner.asks.length + other.asks.length, 2, "with no owner, both pages must be asked");
  const carried = (await document.text()) === "mine" ? owner : other;
  const idle = carried === owner ? other : owner;
  // AND THIS IS THE LINE THE TWO-TAB MEASUREMENT WAS COSTING: `app.js` names a client the worker has never
  // seen (a nested frame's), so `resultingClientId` cannot help - the app's own hint is the only thing that
  // can, and it turns a fan-out into one ask, to the page that actually owns the frame.
  const script = await through(scope, "/d/" + DEVICE + BOARD + "app.js", {
    clientId: "frame-unknown",
  });
  assert(script !== null);
  assertEquals(await script.text(), carried === owner ? "mine" : "other");
  assertEquals(
    idle.asks,
    [BOARD],
    "the tab that does not carry this app was asked for a file of it",
  );
});

Deno.test("with no owner known every page is asked, and a refusal never wins over bytes", async () => {
  const scope = worker();
  // THE TWO ANSWERS ARE THE ARGUMENT: a page with no lease refuses in a sentence, and a page that can carry
  // answers with bytes. The first version settled on whichever arrived first, so the refusal was what the
  // frame showed whenever the lease-less tab was quicker - and the bytes were downloaded anyway, and thrown
  // into a port nobody read.
  const noLease = new FakePage("page-a", "top-level", () => ({
    loom: "refused",
    status: 502,
    reason: "the machine did not answer",
  }));
  const carries = new FakePage("page-b", "top-level", () => carriedAnswer("mine"));
  scope.pages.push(noLease, carries);
  // NO clientId: a frame nothing initiated, which is the one case the fan-out is for.
  const response = await through(scope, "/d/" + DEVICE + BOARD);
  assert(response !== null);
  assertEquals(
    await response.text(),
    "mine",
    "a refusal was shown while a page could carry the bytes",
  );
  assertEquals(noLease.asks, [BOARD]);
  assertEquals(carries.asks, [BOARD]);
});

Deno.test("a page with no lease is refused in a sentence, and never with a stand-in document", async () => {
  const scope = worker();
  // NOTHING IS OPEN: the frame shows this worker's own words rather than a blank page or a blob.
  const empty = await through(scope, "/d/" + DEVICE + BOARD);
  assert(empty !== null);
  assertEquals(empty.status, 503);
  assertEquals(empty.headers.get("content-type"), "application/json; charset=utf-8");
  assertEquals(await empty.json(), {
    ok: false,
    reason: "no page on this origin is open to carry the machine's bytes",
  });
  // AND A PAGE THAT REFUSES CARRIES ITS OWN REFUSAL: the machine's 404 is a truthful answer, so the worker
  // does not replace it with words of its own.
  scope.pages.push(
    new FakePage("page-a", "top-level", () => ({
      loom: "refused",
      status: 404,
      reason: "no such app: board",
    })),
  );
  const refused = await through(scope, "/d/" + DEVICE + BOARD);
  assert(refused !== null);
  assertEquals(refused.status, 404);
  assertEquals((await refused.json()).reason, "no such app: board");
});

Deno.test("a redirect the machine answers is put back on this origin", async () => {
  const scope = worker();
  // `loomd/routes.ts` answers a bare app path with `path + "/"` - the MACHINE's spelling. This edge routes
  // `/d/<id>/...` and nothing else (`routing.ts` `routeOf`), so a frame handed `/a/<s>/app/board/` would be
  // asking for a path this origin cannot route: the edge's 404, from an answer that is right on the machine.
  scope.pages.push(
    new FakePage("page-a", "top-level", () => ({
      loom: "carried",
      status: 301,
      headers: [["location", BOARD], ["content-type", "text/plain"]],
      body: new Uint8Array(0),
    })),
  );
  // A PATH THE WORKER DOES CLAIM, carrying a Location in the MACHINE'S spelling - which is the shape any
  // future machine redirect would have. (The bare `/d/<device>/a/<s>/app/<n>` - the one `loomd` redirects
  // today - is not claimed at all: `CARRIED_FRAME` requires the trailing slash, and the frame is always given
  // an address that has it, so that answer never reaches this function. The test below says so.)
  const response = await through(scope, "/d/" + DEVICE + BOARD + "index.html");
  assert(response !== null);
  assertEquals(response.status, 301);
  assertEquals(response.headers.get("location"), "/d/" + DEVICE + BOARD);
});

Deno.test("every other path on the origin is left to the network, and a POST is not the worker's", async () => {
  const scope = worker();
  scope.pages.push(new FakePage("page-a", "top-level", () => carriedAnswer("mine")));
  for (
    const outside of [
      "/",
      "/client/",
      "/client/ws",
      "/theme.css",
      "/s/" + SESSION,
      "/settings",
      "/d/" + DEVICE + "/device",
      "/a/" + SESSION + "/apps",
      // THE BARE APP PATH: `CARRIED_FRAME` wants the slash after the app name, so the 301 `loomd`
      // answers for it is never this worker's - the frame is always given `.../board/`.
      "/d/" + DEVICE + "/a/" + SESSION + "/app/board",
    ]
  ) {
    assertEquals(await through(scope, outside), null, outside + " was answered by the worker");
  }
  // THE SURFACE MATTERS AS MUCH AS THE MATCH: this worker claims scope `/`, so anything it answers is an
  // answer nobody else can give. `skipWaiting()` and `clients.claim()` make that true for every tab at once.
  assertEquals(await through(scope, "/d/" + DEVICE + BOARD, { method: "POST" }), null);
  // AND THE APP'S OWN SOCKET IS MATCHED BY THE PATTERN AND NEVER SEEN BY THIS HANDLER: an engine hands a
  // WebSocket handshake to nothing here (`tests` above hold the pattern match, and the edge admits it).
  assertEquals(scope.pages[0].asks, [], "the worker asked a page for a path it does not carry");
});

/**
 * ── THE APP'S DATA, WHICH IS THE OTHER HALF OF "ONE CARRIAGE" ────────────────────────────────────────────
 *
 * An app is fetch-first (card t20261024-022904-fb60): its data is one POST to its own `__event` path, and
 * the whole argument for putting that path under the app's directory is that THIS worker already carries
 * that prefix. If a POST were not carried, the app's data would need a second mechanism - which is the
 * socket this design deleted.
 */
const CALL = BOARD + "__event";

Deno.test("an app's data is a POST, carried with its body and its content type", async () => {
  const scope = worker();
  const page = new FakePage(
    "page-a",
    "top-level",
    () => carriedAnswer('{"action":"board","data":{}}', [["content-type", "application/json"]]),
  );
  scope.pages.push(page);
  const body = JSON.stringify({ event: "refresh", data: {} });
  const answer = await through(scope, "/d/" + DEVICE + CALL, {
    method: "POST",
    body,
    headers: { "content-type": "application/json" },
    clientId: "page-a",
  });
  assertEquals(page.asks, [CALL], "the app's own path, carried once");
  assertEquals(page.messages[0].method, "POST");
  assertEquals(page.messages[0].type, "application/json");
  // THE BYTES REACH THE PAGE, because the page is what makes the request down the tunnel and a body can
  // only be read once - the worker read it off the frame's own request.
  assertEquals(new TextDecoder().decode(page.messages[0].body), body);
  assertEquals(answer?.status, 200);
  assertEquals(await answer?.text(), '{"action":"board","data":{}}');
});

Deno.test("a POST to anything but the app's data path is left to the network", async () => {
  const scope = worker();
  const page = new FakePage("page-a", "top-level", () => carriedAnswer("mine"));
  scope.pages.push(page);
  for (
    const outside of [
      "/client/ws",
      "/s/" + SESSION + "/upload",
      "/d/" + DEVICE + "/a/" + SESSION + "/app/board/",
      "/d/" + DEVICE + "/a/" + SESSION + "/app/board/app.js",
    ]
  ) {
    assertEquals(
      await through(scope, outside, { method: "POST", body: "x" }),
      null,
      outside + " was answered by the worker",
    );
  }
  assertEquals(page.asks, [], "no page was asked for a POST the worker does not carry");
});

/**
 * ── THE PUSH, AND THE PRESS ON IT (cards t20261026-050930-1717, t20261028-040757-2093 and t20261028-041748-2963) ──
 *
 * THE HOSTED PUSH CARRIES NOTHING, so every question about a banner is a question about a worker that ASKED. These
 * tests run the shipped bytes against a fake registration, a fake `self.fetch` and fake pages, and the four
 * suppression cases are the card's own acceptance list: ONE case is silent and every other one shows.
 */

/** The wake-up the relay would answer, as the worker reads it. */
function wakeAnswer(body: Record<string, unknown>): () => Promise<Response> {
  return () => Promise.resolve(Response.json(body));
}

Deno.test("a push asks what it is about and says which DEVICE and which SESSION", async () => {
  const scope = worker({
    wake: wakeAnswer({ device: "the laptop", session: "s-1", state: "parked" }),
  });
  await pushed(scope);
  // THE ONE FETCH, AND THE ONE CREDENTIAL A SERVICE WORKER HAS: its own push endpoint, in a header (a URL lands in
  // logs and this one is a capability).
  assertEquals(scope.asked.length, 1);
  assertEquals(scope.asked[0].path, "/push/wake");
  assertEquals(
    scope.asked[0].headers["x-loom-push-endpoint"],
    "https://push.example.test/send/one",
  );
  assertEquals(scope.shown.length, 1);
  const shown = scope.shown[0];
  assertEquals(shown.title, NOTIFY_TITLE);
  // `<device> · <session> — <sentence>`, which is the card's line, and the sentence is `notify.ts`'s own for the
  // state the machine reported - not a fourth sentence invented here.
  assertEquals(shown.body, "the laptop · s-1 — " + SENTENCES.parked);
  // ONE BANNER PER SESSION, REPLACED BY THE NEXT: the tag IS the session, and `renotify` is what makes the second
  // turn in that session replace the first rather than stack under it.
  assertEquals(shown.tag, "loom:s-1");
  assertEquals(shown.renotify, true);
  assertEquals(shown.data?.session, "s-1");
});

Deno.test("all three sentences reach the banner, unchanged, and the three states are the ones in notify.ts", async () => {
  for (const state of ["finished", "parked", "asked"] as const) {
    const scope = worker({ wake: wakeAnswer({ device: "the laptop", session: "s-2", state }) });
    await pushed(scope);
    assertEquals(scope.shown[0].body, "the laptop · s-2 — " + SENTENCES[state], state);
  }
  assertEquals(Object.keys(SENTENCES).sort(), ["asked", "finished", "parked"]);
});

Deno.test("a wake-up that cannot be read shows the fixed sentence: the OLD behaviour, not an error", async () => {
  // AN OLDER RELAY, A RELAY THAT IS DOWN, AND A DEPLOYMENT THAT PREDATES THE ROUTE all answer nothing here. What a
  // person sees is what this worker showed for every push before it could ask - one sentence, one tag - which is the
  // card's backward-compatibility clause.
  for (
    const wake of [
      () => Promise.resolve(new Response("{}", { status: 404 })),
      () => Promise.resolve(new Response("not json", { status: 502 })),
      () => Promise.reject(new TypeError("network down")),
      // AND AN ANSWER WITH NO SESSION IN IT: an account that has a row and has been woken about nothing.
      wakeAnswer({ device: "the laptop", session: "", state: "finished" }),
    ]
  ) {
    const scope = worker({ wake });
    await pushed(scope);
    assertEquals(scope.shown.length, 1);
    assertEquals(scope.shown[0].body, SENTENCES.finished);
    assertEquals(
      scope.shown[0].tag,
      "loom",
      "an unidentified push is the old tag, so it still collapses",
    );
  }
});

Deno.test("the ONE suppressed case: a VISIBLE page that reported THIS session", async () => {
  const scope = worker({
    wake: wakeAnswer({ device: "the laptop", session: "s-1", state: "finished" }),
  });
  const page = new FakePage("page-a", "top-level", () => carriedAnswer(""));
  scope.pages.push(page);
  showing(scope, page, "s-1");
  await pushed(scope);
  assertEquals(scope.shown, [], "the person is looking at this very session: nothing to say");
});

Deno.test("every other case notifies: hidden, another session, no report, and a worker that saw no page", async () => {
  const cases: { what: string; visibility: string; report?: string }[] = [
    { what: "a HIDDEN page on the same session", visibility: "hidden", report: "s-1" },
    { what: "a visible page on ANOTHER session", visibility: "visible", report: "s-9" },
    { what: "a visible page that never reported", visibility: "visible" },
  ];
  for (const one of cases) {
    const scope = worker({
      wake: wakeAnswer({ device: "the laptop", session: "s-1", state: "asked" }),
    });
    const page = new FakePage("page-a", "top-level", () => carriedAnswer(""));
    page.visibilityState = one.visibility;
    scope.pages.push(page);
    if (one.report !== undefined) showing(scope, page, one.report);
    await pushed(scope);
    assertEquals(
      scope.shown.length,
      1,
      one.what + " must be told - oversuppressing is the failure the card refuses",
    );
    assertEquals(scope.shown[0].body, "the laptop · s-1 — " + SENTENCES.asked);
  }
  // AND A WORKER THAT CANNOT READ A PAGE AT ALL: `matchAll` answering nothing is the state after a browser has
  // dropped every tab, and the answer is the same - show it.
  const scope = worker({
    wake: wakeAnswer({ device: "the laptop", session: "s-1", state: "finished" }),
  });
  await pushed(scope);
  assertEquals(scope.shown.length, 1);
});

Deno.test("the report is a session id and nothing else, and the worker hears it only from a client", async () => {
  const scope = worker({
    wake: wakeAnswer({ device: "the laptop", session: "s-1", state: "finished" }),
  });
  const page = new FakePage("page-a", "top-level", () => carriedAnswer(""));
  scope.pages.push(page);
  // NEITHER OF THESE IS A REPORT. Another protocol on the same channel (`carry`) is not one, and neither is a
  // report from NOBODY - the ids the worker compares are the ids `clients.matchAll` answers with, so a message
  // without a source could never match a page and must not be allowed to silence one.
  scope.handler("message")({ data: { loom: "carry", path: "/a/x/app/y/" }, source: page });
  scope.handler("message")({ data: { loom: "showing", session: "s-1" } });
  await pushed(scope);
  assertEquals(
    scope.shown.length,
    1,
    "an unidentifiable or unrelated message silenced a notification",
  );
  // AND THE REAL REPORT, WHICH IS TWO FIELDS AND NOTHING ELSE: it is honoured, and it silences the NEXT push about
  // that session - which is the whole point of the card.
  showing(scope, page, "s-1");
  await pushed(scope);
  assertEquals(scope.shown.length, 1, "the report did not reach the decision");
  // A PAGE SHOWING NOTHING SAYS SO WITH THE EMPTY STRING, and that ends the suppression again.
  showing(scope, page, "");
  await pushed(scope);
  assertEquals(
    scope.shown.length,
    2,
    "a page that stopped showing that session keeps silencing it",
  );
});

Deno.test("the press opens THAT session in the page that is already open - and closes its banners", async () => {
  const scope = worker();
  const page = new FakePage("page-a", "top-level", () => carriedAnswer(""));
  scope.pages.push(page);
  // TWO BANNERS FOR THIS SESSION STANDING, AND ONE FOR ANOTHER: the press acts on one session's set.
  await scope.registration.showNotification(NOTIFY_TITLE, { tag: "loom:s-1" });
  await scope.registration.showNotification(NOTIFY_TITLE, { tag: "loom:s-1" });
  await scope.registration.showNotification(NOTIFY_TITLE, { tag: "loom:s-9" });
  let closed = 0;
  await pressed(scope, {
    data: { session: "s-1" },
    close() {
      closed++;
    },
  });
  assertEquals(closed, 1, "the pressed banner is closed");
  const bySession = scope.standing.filter((one) => one.tag === "loom:s-1");
  assertEquals(bySession.every((one) => one.closed), true, "this session's set is cleared");
  assertEquals(
    scope.standing.filter((one) => one.tag === "loom:s-9").every((one) => !one.closed),
    true,
    "another session's banner is not the press's business",
  );
  // THE MESSAGE, NOT AN ADDRESS: the page that is already open is the one holding the lease.
  assertEquals(page.focused, 1);
  assertEquals(page.sent, [{ loom: "open-session", session: "s-1" }]);
  assertEquals(scope.opened, [], "a page was opened when one was already there");
});

Deno.test("with no page at all the press opens the ROOT, and never a session's own address", async () => {
  const scope = worker();
  await pressed(scope, { data: { session: "s-1" }, close() {} });
  // THE MEASURED FAILURE THIS AVOIDS (2026-10-27): a new tab has no lease and no ticket on its address, so an address
  // that names a session out of nothing shows 'no-credential'. The root is the one address that gets itself one.
  assertEquals(scope.opened, ["/"]);
});
