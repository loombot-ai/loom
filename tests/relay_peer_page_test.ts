/**
 * THE PHONE'S PAGE, RUN AS THE BROWSER WOULD RUN IT: the shipped bundle bytes, a fake document, and a real
 * device session on the far end of a fake socket.
 *
 * Why this shape. `relay/peer/main.ts` is the one file that touches the browser, and the thing worth testing
 * is not "does boot() call start()" but WHAT A BROWSER SEES: which sentence is on the screen, whether a
 * key-less phone gets a form instead of an exception, whether the panel's own `fetch` comes back down the
 * tunnel and whether a request to another origin is left alone. So the page's REAL bytes are handed to
 * `new Function` with the five globals injected as parameters - the same trick
 * `tests/pairing_page_script_test.ts` plays on loomd's own page script - and the WebSocket is a fake that
 * carries bytes into a REAL `deviceSessions()` + `RelayStreams` far end (`tests/fixtures/relay_peer_fakes.ts`
 * is the same rig the protocol tests use). The handshake, the frames, the counters and the nonce discipline
 * are therefore the protocol's own; only the socket and the document are made up.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { StreamDoor } from "../relay/door.ts";
import { PAGE_BUNDLE, phonePage } from "../relay/peer_page.ts";
import { renderBuild } from "../relay/peer/build.ts";
import { clientLeaseProtocols } from "../relay/admission.ts";
import { ACCOUNT_ORIGIN, CREDENTIAL_KEY } from "../relay/peer/credential.ts";
import { ADMISSION, type DeviceEnd, Pipe } from "./fixtures/relay_peer_fakes.ts";
import { countingBytes } from "./fixtures/relay_fakes.ts";
import type { LoomElement, LoomEvent } from "../relay/peer/dom.ts";

"BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc" + '"}';

// --- a document, in fifty lines -------------------------------------------------------------------

class FakeElement implements LoomElement {
  id = "";
  className = "";
  textContent = "";
  hidden = false;
  value = "";
  target = "";
  /** What `dataset` is on a real element: plain, and the shell writes relayWrites/relayRelabels here. */
  readonly dataset: Record<string, string> = {};
  readonly tag: string;
  readonly attrs: Record<string, string> = {};
  readonly children: FakeElement[] = [];
  readonly clicks: ((event: LoomEvent) => void)[] = [];
  readonly submits: ((event: LoomEvent) => void)[] = [];
  /** The frame's own load, which is what the shell hears when a navigation lands (`Rig.land`). */
  readonly loads: ((event: LoomEvent) => void)[] = [];
  /** EVERY ADDRESS THIS FRAME WAS SENT TO, in order: the shell shows a page by setting this, so it is the
   * whole record of what it showed. A switch is one more entry, and a tick that does nothing adds none. */
  readonly navigations: string[] = [];
  /** The window inside the frame. A browser has one as soon as the navigation starts, at the address it is
   * going to; where it LANDS is what `land` says, which is the value the shell reads. */
  contentWindow:
    | { location: { href: string; origin: string; pathname: string; search: string } }
    | null = null;

  constructor(tag: string) {
    this.tag = tag;
  }

  get src(): string {
    return this.navigations[this.navigations.length - 1] ?? "";
  }

  /** SETTING A FRAME'S ADDRESS IS A NAVIGATION: the frame is at the new address at once, document or not. */
  set src(value: string) {
    this.navigations.push(value);
    this.landed(value);
  }

  /** Where the frame ended up: the address it was sent to, unless a test says it landed somewhere else. */
  landed(url: string): void {
    const at = new URL(url, "https://phone.example/");
    this.contentWindow = {
      location: {
        href: at.href,
        origin: at.origin,
        pathname: at.pathname,
        search: at.search,
      },
    };
  }

  addEventListener(type: string, handler: (event: LoomEvent) => void): void {
    if (type === "click") this.clicks.push(handler);
    if (type === "submit") this.submits.push(handler);
    if (type === "load") this.loads.push(handler);
  }

  focus(): void {}
  appendChild(child: LoomElement): void {
    this.children.push(child as FakeElement);
  }
  getAttribute(name: string): string | null {
    return this.attrs[name] ?? null;
  }
  closest(selector: string): LoomElement | null {
    return selector === "a" && this.tag === "a" ? this : null;
  }
}

interface FakePage {
  readonly document: Record<string, unknown>;
  readonly nodes: Map<string, FakeElement>;
  readonly written: string[];
  readonly clicks: ((event: LoomEvent) => void)[];
  readonly pushes: string[];
  readonly pushed: string[];
  /** The document's body, which is where the shell says which write of the page this is. */
  readonly body: FakeElement;
  readonly storage: Map<string, string>;
  /** The address bar. `pushState` and `replaceState` move it, as a browser's do. */
  readonly location: { href: string; origin: string; pathname: string; search: string };
}

function fakePage(): FakePage {
  const nodes = new Map<string, FakeElement>();
  const created: FakeElement[] = [];
  // THE SHELL'S OWN MARKUP, which is where every one of these comes from (relay/peer_page.ts). The banner is
  // in it and not made by the script any more: it is drawn on the SHELL's document, over the frame, because
  // the page it warns about is a document this shell no longer writes.
  for (
    const id of [
      "loom-status",
      "loom-limits",
      "loom-unpaired",
      "loom-banner",
    ]
  ) {
    const el = new FakeElement("div");
    el.id = id;
    nodes.set(id, el);
  }
  const written: string[] = [];
  const clicks: ((event: LoomEvent) => void)[] = [];
  const pushes: string[] = [];
  const body = new FakeElement("body");
  const document = {
    body,
    getElementById: (id: string) => nodes.get(id) ?? created.find((el) => el.id === id) ?? null,
    createElement: (tag: string) => {
      const el = new FakeElement(tag);
      created.push(el);
      return el;
    },
    addEventListener: (type: string, handler: (event: LoomEvent) => void) => {
      if (type === "click") clicks.push(handler);
    },
    // The hand-off, as the browser does it: the document is replaced and the realm is not.
    open: () => {
      written.length = 0;
    },
    write: (html: string) => {
      written.push(html);
    },
    close: () => {},
  };
  return {
    document,
    nodes,
    written,
    clicks,
    pushes,
    pushed: pushes,
    location: {
      href: "https://phone.example/",
      origin: "https://phone.example",
      pathname: "/",
      search: "",
    },
    body,
    storage: new Map<string, string>(),
  };
}

// --- the browser's store, a socket, timers, and the run --------------------------------------------------------

interface Rig {
  readonly page: FakePage;
  readonly pipe: Pipe;
  readonly sockets: FakeSocket[];
  readonly everySecond: () => Promise<void>;
  readonly worker: ReturnType<typeof fakeWorkerContainer> | undefined;
  readonly restore: () => void;
  device(handler: StreamDoor): DeviceEnd;
  /** THE FRAME the shell shows its pages in, or null while it has shown none. */
  readonly frame: () => FakeElement | null;
  /** THE PAGE ARRIVES: the frame's own load, which is the moment the shell reads where it landed. */
  readonly land: (url?: string) => void;
  /**
   * ONE REQUEST AS THE SERVICE WORKER MAKES IT, answered down the tunnel by the shell (`answerWorker`).
   * This is the only way anything the frame loads reaches this shell: the browser makes the request, the
   * worker carries it, and the shell holds the tunnel. It is how a test says "the device answered this".
   */
  readonly ask: (target: string, dest: string) => Promise<number>;
}

class FakeSocket {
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

/** The build the shipped shell was made with: the one number a worker of the same build has to say. */
const BUILD: string = /build=([0-9a-f]{16})/.exec(PAGE_BUNDLE)?.[1] ?? "no build id in page.js";

/** A worker that answers `build?` with the build it is, over the port the page sent. */
function fakeWorker(build: string) {
  return {
    postMessage: (message: { t?: string }, ports: MessagePort[]) => {
      if (message.t === "build?") {
        ports[0].postMessage({ t: "build", id: build });
        ports[0].close();
      }
    },
  };
}

interface WorkerSetup {
  /** The build of the worker in control when the page loads, or null for none yet. */
  controller: string | null;
  /** What `update()` brings in: the build that takes control, or null for "nothing newer". */
  afterUpdate?: string | null;
}

/**
 * A SERVICE WORKER CONTAINER: the shell waits for the right worker to control it before it fetches anything,
 * and a real one is what the browser tests (`docs/relay-subresources.md`) measure. What the worker does with a
 * request was `relay/peer/sw.ts`, tested on its own until that worker was retired (2026-10-17).
 */
function fakeWorkerContainer(setup: WorkerSetup) {
  const changes = new Set<() => void>();
  const messages: ((event: { data: unknown; ports: readonly MessagePort[] }) => void)[] = [];
  const container = {
    controller: setup.controller === null ? null : fakeWorker(setup.controller),
    updates: 0,
    messages,
    /** What the browser does when a newer worker takes control. */
    replace: (build: string) => {
      container.controller = fakeWorker(build);
      for (const change of [...changes]) change();
    },
    ready: Promise.resolve({}),
    register: () =>
      Promise.resolve({
        update: () => {
          container.updates++;
          if (setup.afterUpdate !== undefined && setup.afterUpdate !== null) {
            container.replace(setup.afterUpdate);
          }
          return Promise.resolve({});
        },
      }),
    addEventListener: (type: string, handler: () => void) => {
      if (type === "controllerchange") changes.add(handler);
      else messages.push(handler as never);
    },
    removeEventListener: (_type: string, handler: () => void) => changes.delete(handler),
  };
  return container;
}

/**
 * RUN THE PAGE. `bundle` is the shipped file's bytes; the five globals the page reads are parameters, so
 * nothing on this process's own globalThis is touched except `fetch` (which a shim must own, and which is
 * put back).
 */
async function runPage(
  opts: {
    credential?: unknown;
    /** The page's own address, when a test cares: `?ticket=` is read out of it. */
    search?: string;
    /** The page's own path, which is `/` unless a test is standing in for `/<device>`. */
    path?: string;
    realFetch?: typeof fetch;
    noWorker?: boolean;
    worker?: WorkerSetup;
  } = {},
): Promise<Rig> {
  const page = fakePage();
  if (opts.path !== undefined) page.location.pathname = opts.path;
  if (opts.search !== undefined) page.location.search = opts.search;
  const pipe = new Pipe();
  const sockets: FakeSocket[] = [];
  // THE BROWSER'S OWN STORE, WHICH THIS PROCESS ALREADY HAS ONE OF. `localStorage` is read through
  // `globalThis` by the page (`phoneStore`), and Deno 2.9 has a real one - so a rig that did not replace it
  // would read and write the MACHINE's, and a credential one test wrote would be found by the next. It is
  // replaced and put back like `fetch` and `WebSocket` below, and the map is this rig's own.
  const held = new Map<string, string>();
  if (opts.credential !== undefined && opts.credential !== null) {
    held.set(CREDENTIAL_KEY, JSON.stringify(opts.credential));
  }
  const savedStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    value: {
      getItem: (key: string) => held.get(key) ?? null,
      setItem: (key: string, value: string) => void held.set(key, value),
      removeItem: (key: string) => void held.delete(key),
    },
    configurable: true,
  });
  const timers: (() => void)[] = [];
  const worker = opts.noWorker === true
    ? undefined
    : fakeWorkerContainer(opts.worker ?? { controller: BUILD });
  const savedWorker = Object.getOwnPropertyDescriptor(globalThis.navigator, "serviceWorker");
  Object.defineProperty(globalThis.navigator, "serviceWorker", {
    value: worker,
    configurable: true,
  });
  const savedFetch = globalThis.fetch;
  const savedSocket = globalThis.WebSocket;
  if (opts.realFetch !== undefined) globalThis.fetch = opts.realFetch;
  const restore = () => {
    if (savedWorker === undefined) Reflect.deleteProperty(globalThis.navigator, "serviceWorker");
    else Object.defineProperty(globalThis.navigator, "serviceWorker", savedWorker);
    globalThis.fetch = savedFetch;
    globalThis.WebSocket = savedSocket;
    if (savedStorage === undefined) Reflect.deleteProperty(globalThis, "localStorage");
    else Object.defineProperty(globalThis, "localStorage", savedStorage);
  };
  // A BROWSER MOVES THE WHOLE ADDRESS, query string and all: `history.replaceState(null, "", "/x")` takes
  // a `?ticket=` off the bar, which is the whole reason boot does it. A fake that wrote only the pathname
  // would leave the spent ticket in `location.search`, and the shell's own `entryPath` - pathname PLUS
  // search - would then name an address the browser is not at.
  const move = (url: string): void => {
    const at = url.indexOf("?");
    page.location.pathname = at === -1 ? url : url.slice(0, at);
    page.location.search = at === -1 ? "" : url.slice(at);
  };
  const body = new Function(
    "document",
    "location",
    "sessionStorage",
    "history",
    "setTimeout",
    "clearTimeout",
    "WebSocket",
    PAGE_BUNDLE,
  );
  body(
    page.document,
    page.location,
    {
      getItem: (key: string) => page.storage.get(key) ?? null,
      setItem: (key: string, value: string) => page.storage.set(key, value),
    },
    {
      pushState: (_data: unknown, _title: string, url: string) => {
        page.pushes.push(url);
        move(url);
      },
      replaceState: (_data: unknown, _title: string, url: string) => move(url),
    },
    (fn: () => void) => {
      timers.push(fn);
      return timers.length;
    },
    () => {},
    class extends FakeSocket {
      constructor(url: string, protocols: string | string[] = []) {
        super(url, [protocols].flat(), pipe);
        sockets.push(this);
      }
    },
  );
  // A worker answers over a MessagePort, whose messages arrive as events and not as microtasks, so settling
  // is microtasks AND a few turns of the real event loop.
  const settle = async (rounds = 24) => {
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < rounds; j++) await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
  };
  // The first start works out the admission token with WebCrypto, which finishes on a later turn of the
  // event loop and not in a microtask.
  await settle();
  await new Promise((resolve) => setTimeout(resolve, 25));
  const frame = (): FakeElement | null =>
    (page.document.getElementById as (id: string) => FakeElement | null)("loom-frame");
  return {
    page,
    pipe,
    sockets,
    // The ticker re-arms itself with a timeout, so one second is: take what is armed, clear it, run it.
    everySecond: async () => {
      for (const fn of timers.splice(0)) fn();
      await settle();
    },
    frame,
    // THE BROWSER'S HALF OF A NAVIGATION, which no code under test does: the frame's document arrives, and
    // the frame's own load is what the shell hears it by (relay/peer/main.ts, `arrived`). `url` is where it
    // landed when that is not where it was sent (a redirect, a link inside the page, Back).
    land: (url?: string) => {
      const el = frame();
      if (el === null) throw new Error("no frame: the shell has not shown a page");
      if (url !== undefined) el.landed(url);
      for (const fn of [...el.loads]) fn({} as LoomEvent);
    },
    // THE WORKER'S HALF OF A REQUEST, which is what `sw.ts` does in a browser: ask every window which one
    // holds the tunnel ("hold?", over a fresh port), then send the request to the one that says yes.
    ask: async (target: string, dest: string): Promise<number> => {
      const channel = new MessageChannel();
      let status = 0;
      const head = new Promise<void>((resolve) => {
        channel.port1.onmessage = (event: MessageEvent) => {
          const m = event.data as { t?: string; status?: number };
          if (m.t === "yes") return; // the shell taking the request; the answer follows
          if (m.t === "head") {
            status = m.status ?? 0;
            resolve();
          }
        };
      });
      for (const handler of worker?.messages ?? []) {
        handler({ data: { t: "hold?", build: BUILD }, ports: [channel.port2] });
      }
      channel.port1.postMessage({
        t: "req",
        method: "GET",
        target,
        headers: {},
        body: null,
        dest,
      });
      await head;
      return status;
    },
    worker,
    restore,
    // The far end is built per call so a reconnect gets a device with a fresh nonce, exactly as
    // `peerRig` does: one RNG stream for the machine.
    device: (handler) => newDevice(pipe, handler),
  };
}

const deviceRandom = countingBytes();
function newDevice(pipe: Pipe, handler: StreamDoor): DeviceEnd {
  // Imported lazily so the fixture's class stays the single definition of a device end.
  const { DeviceEnd } = deviceEndModule();
  return new DeviceEnd(pipe, handler, deviceRandom);
}

import * as fixtures from "./fixtures/relay_peer_fakes.ts";
function deviceEndModule(): typeof fixtures {
  return fixtures;
}

/** A door that answers every exchange with one small HTML page, and records the origin it was asked for. */
function answeringPage(origins: string[]): StreamDoor {
  return new StreamDoor({
    door: (request) => {
      origins.push(String(request.head.headers?.origin ?? ""));
      const html = '<!doctype html><title>fake loomd</title><p id="panel">hello</p>';
      return Promise.resolve({
        head: { status: 200, headers: { "content-type": "text/html; charset=utf-8" } },
        body: (async function* () {
          yield new TextEncoder().encode(html);
        })(),
      } as never);
    },
  });
}

// --- the tests --------------------------------------------------------------------------------------

Deno.test("page: with no credential at all, a phone is told so and sent to its account", async () => {
  const rig = await runPage({ credential: null });
  try {
    assertEquals(rig.sockets.length, 0, "nothing may be dialled without a credential");
    assertEquals(
      rig.page.nodes.get("loom-unpaired")?.hidden,
      false,
      "the block that points at the account is on the screen",
    );
    const status = rig.page.nodes.get("loom-status")?.textContent ?? "";
    assertStringIncludes(status, "no credential");
    assertNoSecret(status);
    assertEquals(rig.page.written.length, 0, "nothing was written into the document");
  } finally {
    rig.restore();
  }
});

/**
 * AND NOTHING TO TYPE INTO, which is the whole of the change this file's page went through. A device key
 * reaches a phone only through the page's own MARKUP, so the markup is where the absence has to be asserted;
 * the one thing left to tap is the account.
 */
Deno.test("page: the phone's markup carries no field at all, and the account link is there instead", () => {
  const html = phonePage();
  // THE MARKUP AND NOT THE INLINE BUNDLE: the bundle is code, and the code is held by the relay's own
  // contract (rule `phone-page-never-holds-the-device-key`, tests/relay_worker_contract_test.ts). What a
  // person types into is this.
  const markup = html.slice(0, html.indexOf("<script"));
  assertEquals(
    /<(input|textarea|select|form)\b/i.test(markup),
    false,
    "the phone's page must carry no field and no form",
  );
  assertStringIncludes(markup, 'href="' + ACCOUNT_ORIGIN + '/account"');
  assertStringIncludes(markup, "authorization is done in your account");
});

Deno.test("page: a browser that cannot run a service worker says so and fetches nothing", async () => {
  const origins: string[] = [];
  const rig = await runPage({
    credential: CREDENTIAL,
    noWorker: true,
  });
  try {
    rig.pipe.open();
    rig.device(answeringPage(origins)).attach();
    await rig.everySecond();
    await rig.everySecond();
    // THE SHELL'S OWN LINE: with the banner in the markup (it is, relay/peer_page.ts) `draw` writes the
    // sentence there, which is what a real browser shows too - it is the line that sits over the frame.
    assertStringIncludes(
      bannerOf(rig)?.textContent ?? "",
      "cannot run the service worker",
    );
    assertStringIncludes(
      rig.page.nodes.get("loom-limits")?.textContent ?? "",
      "cannot run the service worker",
    );
    assertEquals(
      rig.page.written.length,
      0,
      "no document is written that could not load its scripts",
    );
    assertEquals(origins.length, 0, "and the device is never asked for one");
  } finally {
    rig.restore();
  }
});

Deno.test("page: the account block of a browser without a service worker already says so", async () => {
  const rig = await runPage({ noWorker: true });
  try {
    await rig.everySecond();
    await rig.everySecond();
    assertEquals(
      rig.page.nodes.get("loom-unpaired")?.hidden,
      false,
      "the way to the account is on the screen",
    );
    const limits = rig.page.nodes.get("loom-limits")?.textContent ?? "";
    assertStringIncludes(limits, "cannot run the service worker");
    assertStringIncludes(limits, "private window");
    assertStringIncludes(limits, "Lockdown Mode");
    assertStringIncludes(limits, "not https");
    assertEquals(rig.sockets.length, 0, "and nothing is dialled");
  } finally {
    rig.restore();
  }
});

/**
 * WHAT A PHONE THAT HAS BEEN LET IN HOLDS: a client lease the account minted, naming THIS device and this
 * phone. The id is the device's, which is a HASH of the machine's key - so the device end of the rig (a real
 * `DeviceEnd` holding that key) is what checks it, and the page holds no key at all.
 */
const CREDENTIAL = {
  deviceId: ADMISSION.id,
  clientId: "cl_page_test",
  lease: "loom-client.v1.payload.signature",
  exp: Date.now() + 60 * 60 * 1000,
};

/** A credential's own door: THIS page's own origin, the peer path, and the device id out of the lease. */
const CREDENTIAL_URL = "wss://phone.example/d/" + ADMISSION.id + "/panel";

Deno.test("page: a worker of another build is replaced, and the page waits for the new one", async () => {
  const origins: string[] = [];
  const rig = await runPage({
    credential: CREDENTIAL,
    worker: { controller: "0123456789abcdef", afterUpdate: BUILD },
  });
  try {
    rig.pipe.open();
    rig.device(answeringPage(origins)).attach();
    await rig.everySecond();
    assertEquals(rig.worker?.updates, 1, "update() was asked for, once");
    assertEquals(rig.frame()?.src, "/", "the frame is sent to the page");
    assertEquals(
      rig.frame()?.navigations.length,
      1,
      "and it was sent there only after the right worker took over",
    );
  } finally {
    rig.restore();
  }
});

Deno.test("page: a first visit with no worker in control yet waits for it to claim the page", async () => {
  const origins: string[] = [];
  const rig = await runPage({ credential: CREDENTIAL, worker: { controller: null } });
  try {
    rig.pipe.open();
    rig.device(answeringPage(origins)).attach();
    // Real time, not `everySecond()`: that runs EVERY armed timer, and the one that gives up on the worker
    // is armed.
    await new Promise((resolve) => setTimeout(resolve, 30));
    assertEquals(rig.frame(), null, "no frame, so no page, while no worker controls the page");
    assertEquals(origins.length, 0, "and nothing was asked of the device");
    rig.worker?.replace(BUILD);
    await new Promise((resolve) => setTimeout(resolve, 30));
    await rig.everySecond();
    assertEquals(rig.frame()?.src, "/", "and then the page's address goes to a frame");
  } finally {
    rig.restore();
  }
});

Deno.test("page: a worker that stays of another build ends in a sentence that says to reload", async () => {
  const origins: string[] = [];
  const rig = await runPage({ credential: CREDENTIAL, worker: { controller: "0123456789abcdef" } });
  try {
    rig.pipe.open();
    rig.device(answeringPage(origins)).attach();
    await rig.everySecond();
    await rig.everySecond();
    assertStringIncludes(bannerOf(rig)?.textContent ?? "", "Reload the page");
    assertEquals(
      rig.page.written.length,
      0,
      "no document is written that its worker would answer with a 503",
    );
    assertEquals(origins.length, 0);
  } finally {
    rig.restore();
  }
});

Deno.test("page: a worker replaced under an open tab is said, not silently wrong", async () => {
  const origins: string[] = [];
  const rig = await runPage({ credential: CREDENTIAL });
  try {
    rig.pipe.open();
    rig.device(answeringPage(origins)).attach();
    await rig.everySecond();
    assertEquals(rig.frame()?.src, "/", "the page's address is in the frame");
    rig.worker?.replace("fedcba9876543210");
    await rig.everySecond();
    // The page on screen is loomd's, and the banner over it is the shell's own line.
    const banner = rig.page.document.getElementById as (id: string) => LoomElement | null;
    assertEquals(banner("loom-banner")?.hidden, false);
    assertStringIncludes(banner("loom-banner")?.textContent ?? "", "Reload the page");
  } finally {
    rig.restore();
  }
});

Deno.test("page: only a worker of the page's own build is told it holds the tunnel", async () => {
  const rig = await runPage({ credential: CREDENTIAL });
  try {
    const ask = async (build: string): Promise<string> => {
      const channel = new MessageChannel();
      const answer = new Promise<string>((resolve) => {
        channel.port1.onmessage = (event: MessageEvent) => resolve((event.data as { t: string }).t);
        setTimeout(() => resolve("silence"), 50);
      });
      for (const handler of rig.worker?.messages ?? []) {
        handler({ data: { t: "hold?", build }, ports: [channel.port2] });
      }
      const said = await answer;
      channel.port1.close();
      return said;
    };
    assertEquals(await ask(BUILD), "yes");
    assertEquals(await ask("0123456789abcdef"), "silence");
  } finally {
    rig.restore();
  }
});

Deno.test("page: a credential the phone already holds dials, handshakes with a real device, and shows its page", async () => {
  const origins: string[] = [];
  const rig = await runPage({ credential: CREDENTIAL });
  try {
    assertEquals(rig.sockets.map((s) => s.url), [CREDENTIAL_URL]);
    // THE PHONE'S OWN DOOR: the relay's wire and the CLIENT lease, and no token derived from any device key.
    assertEquals(rig.sockets[0].protocols, clientLeaseProtocols(CREDENTIAL.lease));
    assertNoSecret(rig.sockets[0].protocols.join(" "));
    assertStringIncludes(bannerOf(rig)?.textContent ?? "", "Reaching ");
    assertStringIncludes(bannerOf(rig)?.textContent ?? "", "phone.example");
    // The device's hello is the first thing on the wire, and it is a REAL device session that sends it.
    rig.pipe.open();
    rig.device(answeringPage(origins)).attach();
    await rig.everySecond();
    // AND NOTHING IS SAID ONCE IT IS UP: a link the shell's own banner describes is a link that is NOT
    // working (ready says nothing - see `draw`), and the status line underneath is the shell's, which the
    // frame covers as soon as a page is up.
    assertEquals(bannerOf(rig)?.hidden, true, "a working link says nothing on the banner");
    // THE SHELL DOES NOT FETCH THE PAGE; it names its address and the FRAME is what loads it, through the
    // worker (relay/peer/sw.ts). So what the device is asked for is the page's own document, carried as a
    // worker's request - which is the whole of "it connected AND got loomd's page".
    assertEquals(rig.frame()?.src, "/", "the page's address is in the frame");
    assertEquals(
      await rig.ask("/", "iframe"),
      200,
      "and loomd's own page comes back over the tunnel",
    );
    assertEquals(
      origins,
      ["https://phone.example"],
      "over a stream the relay carried for this device",
    );
  } finally {
    rig.restore();
  }
});

/**
 * What a phone must never hold and never offer: the token a device key makes. There is no key on this page to
 * make one from, and offering it would be knocking on the MACHINE's door rather than the phone's.
 */
function assertNoSecret(text: string): void {
  assertEquals(
    text.includes(ADMISSION.token),
    false,
    "a token derived from the machine's key is on a phone: " + text,
  );
}

/**
 * THE TICKET, WHICH IS THE WAY A PHONE IS LET IN - and it had no PAGE-level test before this one. The exchange
 * itself is `tests/relay_peer_credential_test.ts`'s; what THAT file cannot hold is the page: that boot spends
 * the ticket once, keeps the credential and not the ticket, and connects with what comes back.
 */
Deno.test("page: a ticket in the link is exchanged with the account, and the phone connects with it", async () => {
  const asked: { url: string; body: unknown }[] = [];
  const rig = await runPage({
    credential: null,
    path: "/" + ADMISSION.id,
    search: "?ticket=tkt_abc",
    realFetch: ((url: string | URL, init?: RequestInit) => {
      asked.push({
        url: String(url),
        body: init?.body === undefined ? null : JSON.parse(String(init.body)),
      });
      return Promise.resolve(
        new Response(
          JSON.stringify({
            lease: CREDENTIAL.lease,
            deviceId: ADMISSION.id,
            clientId: CREDENTIAL.clientId,
            exp: Date.now() + 600_000,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    }) as typeof fetch,
  });
  try {
    // ONE EXCHANGE, TO THE ACCOUNT and not to this page's own origin - and it is the ticket that is sent.
    assertEquals(asked.length, 1, "the ticket is exchanged exactly once");
    assertEquals(asked[0].url, ACCOUNT_ORIGIN + "/client/ticket");
    assertEquals(asked[0].body, { ticket: "tkt_abc" });
    // AND THE PAGE DIALS WITH WHAT CAME BACK: the credential's own door, offering no token at all.
    assertEquals(rig.sockets.map((s) => s.url), [CREDENTIAL_URL]);
    assertEquals(rig.sockets[0].protocols, clientLeaseProtocols(CREDENTIAL.lease));
    assertNoSecret(rig.sockets[0].protocols.join(" "));
    // THE TICKET LEFT THE ADDRESS BAR: it is spent, and a spent secret on screen is still a secret on screen.
    assertEquals(rig.page.location.pathname, "/" + ADMISSION.id);
    // AND THE LINK COMES UP, AND LOOMD'S OWN PAGE ARRIVES OVER IT.
    const origins: string[] = [];
    rig.pipe.open();
    rig.device(answeringPage(origins)).attach();
    await rig.everySecond();
    // THE FRAME IS SENT TO LOOMD'S OWN HOME, AND NOT TO THE ADDRESS THE PHONE WAS OPENED AT. `/<deviceId>`
    // is the RELAY's address: it says which machine the link is about (and the ticket was claimed for it),
    // and loomd has no route there - framing it asks loomd for a page that does not exist, which is the
    // 404 an unpaired phone used to land on instead of a panel. loomd's own home is `/`, which is the
    // address a FRAME's navigation reaches loomd at (`goesToTunnel`: a top-level `/` is the shell's, and a
    // frame's `/` is loomd's). The address follows the frame when it lands (`arrived`).
    assertEquals(
      rig.frame()?.src,
      "/",
      "the frame is sent to loomd's own home, not to the relay address that named the device",
    );
    assertEquals(
      await rig.ask("/", "iframe"),
      200,
      "and loomd's own page comes back over the tunnel",
    );
    assertEquals(bannerOf(rig)?.hidden, true, "on a link that says nothing because it is working");
  } finally {
    rig.restore();
  }
});

Deno.test("page: the shim carries same-origin requests down the tunnel and leaves other origins alone", async () => {
  const origins: string[] = [];
  const passthrough: string[] = [];
  const rig = await runPage({
    credential: CREDENTIAL,
    realFetch: ((input: unknown) => {
      passthrough.push(String(input));
      return Promise.resolve(new Response("elsewhere"));
    }) as typeof fetch,
  });
  try {
    rig.pipe.open();
    rig.device(answeringPage(origins)).attach();
    await rig.everySecond();
    // The shell's own window asking for a same-origin URL: it goes down the tunnel. (The page in the FRAME
    // does not come through this shim at all - its requests are the worker's, see `answerWorker`.)
    const answer = await fetch("/api/whatever");
    assertEquals(answer.status, 200);
    assertStringIncludes(await answer.text(), "fake loomd");
    // THE MARKER IS THIS PAGE'S OWN ORIGIN (`location.origin`), because the page IS served by the relay:
    // in the rig that is the fake host, and on the phone it is `relay.loombot.ai`, which is the name loomd
    // was told about out of its own `relay.url` (`loomd/serve.ts`, `publicHosts`).
    assertEquals(origins[0], "https://phone.example");
    // ANOTHER ORIGIN IS NOT OURS: it goes to the real fetch and nowhere near the tunnel.
    await fetch("https://example.com/thing");
    assertEquals(passthrough, ["https://example.com/thing"]);
    assertEquals(origins.length, 1, "the tunnel carried the same-origin request, and nothing else");
  } finally {
    rig.restore();
  }
});

Deno.test("page: a drop mid-page is said on the banner, and the honest sentence is the client's own", async () => {
  const origins: string[] = [];
  const rig = await runPage({
    credential: CREDENTIAL,
  });
  try {
    rig.pipe.open();
    rig.device(answeringPage(origins)).attach();
    await rig.everySecond();
    const banner = rig.page.document.getElementById as (id: string) => LoomElement | null;
    assertEquals(
      banner("loom-banner")?.hidden,
      true,
      "while the link works the banner is not drawn",
    );
    rig.pipe.drop();
    await rig.everySecond();
    assertEquals(banner("loom-banner")?.hidden, false);
    assertStringIncludes(banner("loom-banner")?.textContent ?? "", "Trying again in");
  } finally {
    rig.restore();
  }
});

/** A door that answers the panel at once and the script only after `silent` requests for it have gone unanswered. */
function doorLosingScript(seen: string[], silent: number): StreamDoor {
  return new StreamDoor({
    door: (request) => {
      const target = request.head.target;
      if (target !== "/app.js") {
        return Promise.resolve({
          head: { status: 200, headers: { "content-type": "text/html; charset=utf-8" } },
          body: (async function* () {
            yield new TextEncoder().encode("<!doctype html><title>fake loomd</title>");
          })(),
        } as never);
      }
      seen.push(target);
      // NEVER ANSWERS: the link goes first, which is what a drop in the middle of a page load looks like.
      if (seen.length <= silent) return new Promise(() => {});
      return Promise.resolve({
        head: { status: 200, headers: { "content-type": "text/javascript" } },
        body: (async function* () {
          yield new TextEncoder().encode("export const ok = true;");
        })(),
      } as never);
    },
  });
}

/** Lose the link, let the page redial, and give it a device that is the same loomd with a fresh session. */
async function dropAndRedial(rig: Rig, door: StreamDoor): Promise<void> {
  const wait = () => new Promise((resolve) => setTimeout(resolve, 5));
  await wait();
  const dialled = rig.pipe.dials.length;
  rig.pipe.drop();
  // The client's backoff runs on the real clock (it is short after a link that had been good), so the redial
  // is waited for rather than faked.
  for (let i = 0; i < 200 && rig.pipe.dials.length === dialled; i++) {
    await rig.everySecond();
    await wait();
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assertEquals(rig.pipe.dials.length, dialled + 1, "the page redialled");
  rig.pipe.open();
  rig.device(door).attach();
  await wait();
}

Deno.test("page: a request whose link drops before any answer is asked again, up to three times", async () => {
  const seen: string[] = [];
  const rig = await runPage({ credential: CREDENTIAL });
  try {
    rig.pipe.open();
    rig.device(doorLosingScript(seen, 3)).attach();
    await rig.everySecond();
    const pending = fetch("/app.js");
    for (let drop = 0; drop < 3; drop++) {
      await dropAndRedial(rig, doorLosingScript(seen, 3));
    }
    const answer = await pending;
    assertEquals(await answer.text(), "export const ok = true;");
    assertEquals(seen.length, 4, "asked once, then once after each of the three drops");
  } finally {
    rig.restore();
  }
});

Deno.test("page: a request whose link keeps dropping fails after its retries instead of waiting forever", async () => {
  const seen: string[] = [];
  const rig = await runPage({ credential: CREDENTIAL });
  try {
    rig.pipe.open();
    rig.device(doorLosingScript(seen, 99)).attach();
    await rig.everySecond();
    const pending = fetch("/app.js").then(() => "answered", (err: Error) => err.message);
    for (let drop = 0; drop < 4; drop++) await dropAndRedial(rig, doorLosingScript(seen, 99));
    const outcome = await pending;
    assertEquals(outcome === "answered", false, "a request that never gets an answer says so");
    assertEquals(seen.length, 4, "and it asked four times, not forever");
  } finally {
    rig.restore();
  }
});

Deno.test("page: a script cut off by a dropped link is said on the banner once the link is back", async () => {
  const cutOff = (): StreamDoor =>
    new StreamDoor({
      door: (request) => {
        const target = request.head.target;
        const html = target === "/";
        return Promise.resolve({
          head: {
            status: 200,
            headers: { "content-type": html ? "text/html; charset=utf-8" : "text/javascript" },
          },
          body: (async function* () {
            yield new TextEncoder().encode(
              html ? "<!doctype html><title>fake loomd</title>" : "export const a",
            );
            if (!html) await new Promise(() => {});
          })(),
        } as never);
      },
    });
  const rig = await runPage({ credential: CREDENTIAL });
  try {
    rig.pipe.open();
    rig.device(cutOff()).attach();
    await rig.everySecond();
    const banner = rig.page.document.getElementById as (id: string) => LoomElement | null;
    // The worker's side of one request: it asks who holds the tunnel, and sends the request to the one that says yes.
    const channel = new MessageChannel();
    const heard: string[] = [];
    channel.port1.onmessage = (event: MessageEvent) => {
      heard.push((event.data as { t: string }).t);
    };
    for (const handler of rig.worker?.messages ?? []) {
      handler({ data: { t: "hold?", build: BUILD }, ports: [channel.port2] });
    }
    channel.port1.postMessage({
      t: "req",
      method: "GET",
      target: "/app.js",
      headers: {},
      body: null,
      dest: "script",
    });
    for (let i = 0; i < 40 && !heard.includes("data"); i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assertEquals(heard.includes("data"), true, "part of the script reached the worker");
    await dropAndRedial(rig, cutOff());
    await rig.everySecond();
    assertEquals(heard.includes("error"), true, "the worker was told the script failed");
    assertEquals(banner("loom-banner")?.hidden, false);
    assertStringIncludes(banner("loom-banner")?.textContent ?? "", "Reload the page");
    channel.port1.close();
  } finally {
    rig.restore();
  }
});

Deno.test("page: a navigation the shell did not ask for is the frame's own, and the shell follows it", async () => {
  // THE SHELL INTERCEPTS NOTHING ANY MORE. A same-origin link inside the page is an ordinary navigation of
  // the frame: the browser makes the history entry and asks for the document, the worker carries it, and the
  // frame's own `load` is what tells this shell where it landed (and moves the address bar to match). The
  // click handler the shell used to install on its own document went with the document that held the page.
  const rig = await runPage({ credential: CREDENTIAL });
  try {
    rig.pipe.open();
    rig.device(answeringPage([])).attach();
    await rig.everySecond();
    rig.land();
    assertEquals(rig.page.clicks.length, 0, "the shell has no click handler to run");
    // THE BROWSER NAVIGATES THE FRAME, as a click on a link would, and the new document arrives.
    rig.frame()!.src = "/a/7";
    rig.land();
    assertEquals(rig.frame()!.navigations, ["/", "/a/7"], "the frame was navigated");
    assertEquals(
      rig.page.body.dataset.relayWrites,
      "2",
      "and the shell counted a second page shown",
    );
    assertEquals(rig.page.location.pathname, "/a/7", "and the address bar names it");
  } finally {
    rig.restore();
  }
});

Deno.test("page: the frame is sent to the page ONCE and the ticker does not send it again every second", async () => {
  // THE BUG THIS CATCHES, found by reading the ticker rather than by watching a phone: the ticker drives the
  // link and is the only thing that can notice it come back, so a guard that only stops CONCURRENT loads
  // navigates the frame at the same address on every tick. On a phone that is a page that reloads itself once
  // a second, forever, with the panel's scroll position and open menu thrown away each time.
  const rig = await runPage({ credential: CREDENTIAL });
  try {
    rig.pipe.open();
    rig.device(answeringPage([])).attach();
    await rig.everySecond();
    rig.land();
    assertEquals(rig.frame()!.navigations, ["/"], "the page's address, handed to the frame once");
    await rig.everySecond();
    await rig.everySecond();
    assertEquals(rig.frame()!.navigations, ["/"], "and still once after three ticks");
  } finally {
    rig.restore();
  }
});

/**
 * AN ADDRESS THE SHELL DID NOT MOVE IS A LABEL, NOT A LOAD (Xiaohu, 2026-10-09, on a phone through the
 * relay: "every few seconds the history jumps back to the end").
 *
 * The ticker compared the address bar with the page on screen and LOADED whenever the two differed. A page
 * moves its OWN address -- loomd's takes a `?panelmsg=` back out of it once it has shown the line
 * (client/panel.js, panelNoticeFromAddress) -- so the shell fetched the address the page had just stripped
 * and showed the page again, and a document that arrives fresh starts at the top and then goes to the live
 * edge: the history jumped to the end every few seconds, for as long as the two disagreed.
 *
 * MUTANTS, each confirmed to fail here: loading the page whenever `showing` differs from the address (the
 * old guard -- a second navigation per tick), and never showing anything at all, which the tick's own load
 * above is here to catch.
 */
Deno.test("page: an address the shell did not move is a label, not a load", async () => {
  const rig = await runPage({ credential: CREDENTIAL });
  try {
    // THE ADDRESS THE READER LANDED WITH carries the notice, so that is the address the frame is sent to.
    rig.page.location.search = "?panelmsg=deleted%20x";
    rig.pipe.open();
    rig.device(answeringPage([])).attach();
    await rig.everySecond();
    assertEquals(rig.frame()?.navigations, ["/?panelmsg=deleted%20x"], "the page is shown once");
    rig.land();
    assertEquals(
      rig.page.body.dataset.relayWrites,
      "1",
      "and the shell says so on its own document",
    );
    // AND THE PAGE TAKES IT BACK OUT OF THE ADDRESS, which is what panelNoticeFromAddress does.
    rig.page.location.search = "";
    await rig.everySecond();
    await rig.everySecond();
    assertEquals(
      rig.frame()?.navigations,
      ["/?panelmsg=deleted%20x"],
      "an address that moved by itself sends the frame nowhere",
    );
    assertEquals(rig.page.body.dataset.relayWrites, "1", "and no second page is shown");
    // AND THE SAME FOR A LABEL OF ANY SHAPE: the address is the page's own, and the shell follows it.
    // TWO RELABELS AND NOT ONE, since 2026-10-13: the fake address bar used to keep the query string when
    // `replaceState` had written a whole URL into `pathname`, so stripping `?panelmsg=` left `entryPath`
    // unchanged and no relabel happened. It now moves the address the way a browser does, and BOTH moves
    // below - the page taking the notice out, and the page's own path - are the address moving by itself.
    rig.page.location.pathname = "/a/9";
    await rig.everySecond();
    await rig.everySecond();
    assertEquals(
      rig.page.body.dataset.relayRelabels,
      "2",
      "the shell said on its own document that the address moved by itself, twice",
    );
    assertEquals(rig.frame()?.navigations, ["/?panelmsg=deleted%20x"], "and it was not loaded");
  } finally {
    rig.restore();
  }
});

/** A door that has not signed this browser in: loomd answers `/pairing` with a page and everything else 401. */
function lockedDoor(asked: string[]): StreamDoor {
  return new StreamDoor({
    door: (request) => {
      const target = String(request.head.target);
      asked.push(target);
      const door = target === "/pairing";
      const text = door
        ? "<!doctype html><title>pairing</title><p>type the code</p>"
        : "not paired";
      return Promise.resolve({
        head: {
          status: door ? 200 : 401,
          headers: { "content-type": door ? "text/html; charset=utf-8" : "text/plain" },
        },
        body: (async function* () {
          yield new TextEncoder().encode(text);
        })(),
      } as never);
    },
  });
}

Deno.test("page: an unpaired browser is taken to the door ONCE, and no tick sends the frame back", async () => {
  // THE BUG THIS CATCHES: a 401 hopped to `/pairing` but left the address bar at `/`, so the ticker saw a page
  // on screen that was not the page the URL named, sent the frame to `/` again, got the 401 again and showed
  // the door once a second - on a phone and in two desktop browsers.
  //
  // THE 401 ARRIVES AS A WORKER REQUEST now, because the browser is what asks for the frame's document: the
  // shell reads its status where every request for the frame arrives (`answerWorker`), which is where the hop
  // is decided.
  const asked: string[] = [];
  const rig = await runPage({
    credential: CREDENTIAL,
  });
  try {
    rig.pipe.open();
    rig.device(lockedDoor(asked)).attach();
    await rig.everySecond();
    assertEquals(rig.frame()?.navigations, ["/"], "the panel is where the frame goes first");
    assertEquals(await rig.ask("/", "iframe"), 401, "and the device answers it unpaired");
    assertEquals(rig.frame()?.navigations, ["/", "/pairing"], "so the door is where it goes next");
    assertEquals(
      asked,
      ["/"],
      "and the shell fetched nothing itself: the frame's request was the panel's",
    );
    assertEquals(
      await rig.ask("/pairing", "iframe"),
      200,
      "the frame asks for the door, and it is a page",
    );
    assertEquals(asked, ["/", "/pairing"], "the panel once, the door once, and then nothing");
    rig.land();
    for (let i = 0; i < 5; i++) await rig.everySecond();
    assertEquals(
      rig.frame()?.navigations,
      ["/", "/pairing"],
      "and no tick sends it anywhere again",
    );
    assertEquals(asked, ["/", "/pairing"], "the door was asked for once, and then nothing");
    assertEquals(
      rig.page.location.pathname,
      "/pairing",
      "and the address bar names the page on screen",
    );
  } finally {
    rig.restore();
  }
});

/** A door that records the method, the content type and the BYTES of every request it is sent. */
function recordingDoor(seen: { method: string; type: string; bytes: Uint8Array }[]): StreamDoor {
  return new StreamDoor({
    door: (request) => {
      seen.push({
        method: String(request.head.method),
        type: String(request.head.headers?.["content-type"] ?? ""),
        bytes: request.body.slice(),
      });
      return Promise.resolve({
        head: { status: 200, headers: { "content-type": "text/html; charset=utf-8" } },
        body: (async function* () {
          yield new TextEncoder().encode("<!doctype html><p>ok</p>");
        })(),
      } as never);
    },
  });
}

Deno.test("page: a File, a FormData, a typed array and a Request all cross the tunnel as the browser would send them", async () => {
  // THE BUG THIS CATCHES: pasting an image on the phone said "this tunnel carries text and byte bodies, and
  // that is neither" - the panel uploads with `fetch(url, { method: "POST", body: file })` and the shim only
  // knew strings and byte arrays. Every kind of body is checked for its bytes AND its content type.
  const seen: { method: string; type: string; bytes: Uint8Array }[] = [];
  const rig = await runPage({
    credential: CREDENTIAL,
  });
  try {
    rig.pipe.open();
    rig.device(recordingDoor(seen)).attach();
    await rig.everySecond();
    seen.length = 0;
    const png = new Uint8Array(200_000).map((_, i) => i % 251);

    await fetch("/upload", {
      method: "POST",
      body: new File([png], "shot.png", { type: "image/png" }),
      headers: { "x-loom-name": "shot.png" },
    });
    await fetch("/form", { method: "POST", body: new URLSearchParams({ a: "1", b: "two" }) });
    const form = new FormData();
    form.append("note", "hello");
    await fetch("/multipart", { method: "POST", body: form });
    await fetch("/typed", { method: "PUT", body: png.subarray(10, 20) });
    await fetch(new Request("https://phone.example/req", { method: "PATCH", body: "text" }));

    assertEquals(seen.map((one) => one.method), ["POST", "POST", "POST", "PUT", "PATCH"]);
    assertEquals(seen[0].type, "image/png", "a File's own type is the content type");
    assertEquals(seen[0].bytes.length, 200_000);
    assertEquals(seen[0].bytes[12345], png[12345], "and its bytes arrive intact");
    assertEquals(seen[1].type.startsWith("application/x-www-form-urlencoded"), true);
    assertEquals(new TextDecoder().decode(seen[1].bytes), "a=1&b=two");
    assertEquals(seen[2].type.startsWith("multipart/form-data; boundary="), true);
    assertStringIncludes(new TextDecoder().decode(seen[2].bytes), "hello");
    assertEquals(seen[3].bytes.length, 10);
    assertEquals(new TextDecoder().decode(seen[4].bytes), "text");
  } finally {
    rig.restore();
  }
});

/** A door that records what it is asked and refuses everything, so a socket that reaches it fails by itself. */
function refusingDoor(asked: { target: string; upgrade: string; origin: string }[]): StreamDoor {
  return new StreamDoor({
    door: (request) => {
      asked.push({
        target: String(request.head.target),
        upgrade: String(request.head.headers?.upgrade ?? ""),
        origin: String(request.head.headers?.origin ?? ""),
      });
      return Promise.resolve({
        head: { status: 400, headers: { "content-type": "text/plain" } },
        body: (async function* () {
          yield new TextEncoder().encode("no");
        })(),
      } as never);
    },
  });
}

Deno.test("page: the panel's own same-origin WebSocket rides the tunnel and any other one is the browser's", async () => {
  // THE GAP THIS CLOSES: the panel opens `new WebSocket(<its own origin>/ws)`, and on the phone that is the
  // RELAY's origin, where nothing listens - so the socket failed forever and the panel sat on "disconnected
  // - retrying" with a poll for a heartbeat. The page now replaces the global, and the two things that must
  // stay true are tested here: a same-origin socket is an upgrade EXCHANGE on the tunnel, and the tunnel's
  // own dial (and a foreign socket) still reach the class the page had before.
  const asked: { target: string; upgrade: string; origin: string }[] = [];
  const rig = await runPage({
    credential: CREDENTIAL,
  });
  try {
    rig.pipe.open();
    rig.device(refusingDoor(asked)).attach();
    await rig.everySecond();
    const dialled = rig.sockets.length;
    const Shim = globalThis.WebSocket;
    assertEquals(Shim.OPEN, 1, "the replacement carries the readyState constants");
    const closes: number[] = [];
    const own = new Shim("wss://phone.example/ws?x=1");
    own.onclose = (event) => closes.push(event.code);
    await rig.everySecond();
    await rig.everySecond();
    const upgrades = asked.filter((one) => one.upgrade !== "");
    assertEquals(upgrades.length, 1, "a same-origin socket reached the door, once, as an upgrade");
    const last = upgrades[0];
    assertEquals(last.target, "/ws?x=1");
    assertEquals(last.upgrade.toLowerCase(), "websocket");
    // same rule as the fetch shim above: the upgraded request carries THIS page's own origin.
    assertEquals(last.origin, "https://phone.example");
    assertEquals(closes, [1006], "a refused upgrade is a failed socket, not a hang");
    assertEquals(rig.sockets.length, dialled, "and the tunnel's own socket was not touched");
    new Shim("wss://elsewhere.example/feed");
    assertEquals(rig.sockets.length, dialled + 1, "a foreign socket is the browser's own class");
    assertEquals(rig.sockets[rig.sockets.length - 1].url, "wss://elsewhere.example/feed");
  } finally {
    rig.restore();
  }
});

Deno.test("page: the committed bundle is the bytes the sources make, or this test fails", async () => {
  const scratch = await Deno.makeTempDir();
  const rebuilt = await renderBuild(scratch);
  await Deno.remove(scratch, { recursive: true });
  assertEquals(
    rebuilt.page === PAGE_BUNDLE,
    true,
    "relay/peer/page.js is stale: run `deno run -A relay/peer/build.ts`",
  );
  const html = phonePage();
  assertStringIncludes(html, "loom-relay-page-bundle");
  assertEquals(
    (html.match(/<script/g) ?? []).length,
    1,
    "the page has exactly one script, and it is inline",
  );
  assertEquals(html.trimEnd().endsWith("</html>"), true);
  assertEquals(html.indexOf("</" + "script>") > html.indexOf("loom-relay-page-bundle"), true);
});

// --- a page whose script is a FILE, as loomd's conversation page is (page_assets.ts) -----------------

// A page whose script is a FILE, as loomd's conversation page is (loomd/page_assets.ts). It is not renamed,
// added to or rewritten by anything here any more - a page is the frame's document, whole, as loomd served it.
const END_TAG = "<" + "/scr" + "ipt>";
const PAGE_WITH_SCRIPTS = "<!doctype html><title>fake loomd</title>" +
  '<div id="panel">hello</div>' +
  '<script type="module" src="/assets/session.abc.js">' + END_TAG +
  '<script src="/assets/session.app.js?v=2">' + END_TAG;

/** A door that serves that page, whatever is asked of it. */
function scriptedPage(): StreamDoor {
  return new StreamDoor({
    door: () =>
      Promise.resolve({
        head: { status: 200, headers: { "content-type": "text/html; charset=utf-8" } },
        body: (async function* () {
          yield new TextEncoder().encode(PAGE_WITH_SCRIPTS);
        })(),
      } as never),
  });
}

/**
 * A PAGE WHOSE OWN SCRIPT IS MISSING: the document arrives and what it is built from does not. This is the
 * failure the inert guard exists for, and the only one it may act on - a page that reaches for its own code
 * and never gets it is a page whose script has not started, whether the 404 came from loomd or from a link
 * that was cut (`relay/peer/main.ts`, `Tunnel.lostScript`).
 */
function pageWithAMissingScript(): StreamDoor {
  return new StreamDoor({
    door: (request) => {
      const html = request.head.target === "/";
      return Promise.resolve({
        head: {
          status: html ? 200 : 404,
          headers: { "content-type": html ? "text/html; charset=utf-8" : "text/plain" },
        },
        body: (async function* () {
          yield new TextEncoder().encode(html ? PAGE_WITH_SCRIPTS : "not here");
        })(),
      } as never);
    },
  });
}

/** The shell's own banner, over the frame: the one line of the shell a reader can still see behind it. */
function bannerOf(rig: Rig): LoomElement | null {
  return (rig.page.document.getElementById as (id: string) => LoomElement | null)("loom-banner");
}
/**
 * THE SHELL WRITES NO DOCUMENT OF ITS OWN, AND THAT IS THE CHANGE (2026-10-10).
 *
 * `document.open()/write()/close()` over the shell's own window was the hand-off this replaced, and what it
 * could not give is a NEW DOCUMENT: it kept the realm, and with it the document's MODULE MAP, so a
 * `<script type="module" src="X">` the document had already evaluated was neither fetched nor run again.
 * That is why every page the shell wrote had its script URLs renamed (`freshScripts`, with a `loomwrite=`
 * ordinal counting the writes) - and why a visit back to a session could hang on the server's `loading…`
 * forever (Xiaohu, 2026-10-09, "from the session to settings and back it hangs on loading").
 *
 * A page is now a NAVIGATION of the frame, so a switch is a new document with an empty module map and
 * nothing has to be renamed: `freshScripts` and the `loomwrite=` parameter it added are gone, and with them
 * the second request per switch that the renamed URL implied. Two pages are two navigations, and the shell
 * writes nothing at all.
 */
Deno.test("page: the shell writes no document of its own; a page is a navigation of the frame", async () => {
  const rig = await runPage({ credential: CREDENTIAL });
  try {
    rig.pipe.open();
    rig.device(scriptedPage()).attach();
    await rig.everySecond();
    rig.land();
    assertEquals(rig.page.written, [], "nothing was written over the shell's own document");
    assertEquals(rig.frame()?.navigations, ["/"], "the page is a navigation of the frame");
    // A SECOND PAGE IS A SECOND NAVIGATION of the same frame, and the document it lands on is a new one:
    // the module map it runs its scripts with is empty because the document is new, not because a URL moved.
    rig.frame()!.src = "/a/7";
    rig.land();
    assertEquals(rig.frame()?.navigations, ["/", "/a/7"], "and a switch is one more navigation");
    assertEquals(rig.page.written, [], "still nothing written");
  } finally {
    rig.restore();
  }
});

/**
 * A PAGE WHOSE OWN SCRIPT NEVER CAME BACK is said, written again, and kept on a leash.
 *
 * WHAT SAYS SO IS THE FAILED SCRIPT AND NOT THE SILENCE (2026-10-11). The markup of every loomd page ships
 * the word `loading…` where its status line goes and the page's own script replaces it, so a page whose
 * script never started LOOKS loaded and says nothing else, forever - but a page with nothing to say looks
 * the same way, and that is not a guess: the door page asks for NOTHING after it lands and is perfectly
 * healthy (measured on a real browser, `.loom/evidence/relay_idle.ts`: two document requests in 60s, both
 * `dest: iframe`, and the shell wrote that page again twice and then gave up on it). The shell carries every
 * request the frame makes, so it is the only thing in the system that sees the ANSWER a page's own script
 * came back with - and a script that came back 404 (or not at all) is the one fact that means "this page's
 * script has not started" (`Tunnel.lostScript`). The page is then shown again, which is a real second chance:
 * the frame navigates, and the document it lands on is a NEW one with an empty module map, not the same
 * document written over. A page that cannot come alive is not reloaded forever.
 *
 * MUTANTS, each confirmed to fail here: the sweep deleted (nothing said, nothing shown again), the SENTENCE
 * without the reload (`held.showing = null` removed), the leash removed (reloaded every QUIET_TICKS ticks
 * forever instead of twice) - and, on the other side, the guard acting on SILENCE alone, which the two tests
 * below hold down: a page that asks for nothing, and a page that asked and then went quiet, are left alone.
 */
Deno.test("page: a page whose own script never came back is said and shown again, and the leash holds", async () => {
  const rig = await runPage({ credential: CREDENTIAL });
  try {
    rig.pipe.open();
    rig.device(pageWithAMissingScript()).attach();
    await rig.everySecond();
    rig.land();
    assertEquals(
      bannerOf(rig)?.hidden,
      true,
      "a page that has just arrived has nothing said about it",
    );
    // THE EVIDENCE: the page asked for its own script and did not get it. The frame is landed each time the
    // shell sends it there again, which is what a browser does - and a browser asks for the script again in
    // the new document, which is why the ask is repeated here.
    assertEquals(await rig.ask("/assets/session.abc.js", "script"), 404, "the script is missing");
    let landed = rig.frame()!.navigations.length;
    for (let i = 0; i < 10; i++) {
      await rig.everySecond();
      if (rig.frame()!.navigations.length > landed) {
        landed = rig.frame()!.navigations.length;
        rig.land();
        assertEquals(await rig.ask("/assets/session.abc.js", "script"), 404, "and again");
      }
    }
    assertEquals(bannerOf(rig)?.hidden, false, "the banner says it");
    assertStringIncludes(bannerOf(rig)?.textContent ?? "", "has not started");
    assertStringIncludes(bannerOf(rig)?.textContent ?? "", "Writing it again");
    const shown = rig.frame()!.navigations.length;
    assert(shown >= 2, "and the page was shown again, not only described: " + shown);
    // THE LEASH: a page this shell cannot bring alive is not reloaded forever.
    let shownAgain = rig.frame()!.navigations.length;
    for (let i = 0; i < 60; i++) {
      await rig.everySecond();
      if (rig.frame()!.navigations.length > shownAgain) {
        shownAgain = rig.frame()!.navigations.length;
        rig.land();
        await rig.ask("/assets/session.abc.js", "script");
      }
    }
    assertEquals(
      rig.frame()!.navigations.length <= 3,
      true,
      "it stops loading a page that will not come alive",
    );
    assertStringIncludes(bannerOf(rig)?.textContent ?? "", "Reload the page");
  } finally {
    rig.restore();
  }
});

/**
 * AND THE OTHER SIDE OF THE SAME GUARD, which is the bug these two tests were written for (2026-10-11): a
 * page that asks for NOTHING is not a page whose script never started.
 *
 * It is not a hypothetical page. The door signs nothing in when no key is stored, so it makes no request at
 * all after it lands - and with silence read as death the shell wrote it again, twice, and then said on the
 * banner that its script had not started, while its script was running and its code box was on screen
 * (measured on a real browser with a real loomd: `.loom/evidence/relay_idle.ts`, two document requests in 60
 * seconds and nothing else). A phone meets that page first.
 */
Deno.test("page: a page that asks for nothing at all is left alone - silence is not a missing script", async () => {
  const rig = await runPage({ credential: CREDENTIAL });
  try {
    rig.pipe.open();
    rig.device(answeringPage([])).attach();
    await rig.everySecond();
    rig.land();
    for (let i = 0; i < 20; i++) await rig.everySecond();
    assertEquals(rig.frame()!.navigations, ["/"], "the page is never written again");
    assertEquals(bannerOf(rig)?.hidden, true, "and nothing is said about it");
    assertEquals(rig.page.body.dataset.relayWrites, "1", "one page shown, and only one");
  } finally {
    rig.restore();
  }
});

/**
 * THE SAME SILENCE ON A PAGE THAT WAS WORKING: it asked, and then its timer stopped. That is what a hidden
 * WebKit tab does to an interval (relay/peer/main.ts, the tick comment: seven fires and then nothing, while
 * a chained timeout goes on) - the shell's tick against the panel's poll - and the page is perfectly alive.
 */
Deno.test("page: a page that asked and then went quiet is left alone - a hidden tab is not a dead page", async () => {
  const rig = await runPage({ credential: CREDENTIAL });
  try {
    rig.pipe.open();
    rig.device(answeringPage([])).attach();
    await rig.everySecond();
    rig.land();
    assertEquals(
      await rig.ask("/apis/sessions", ""),
      200,
      "the page's script is running: it asks for something",
    );
    for (let i = 0; i < 20; i++) await rig.everySecond();
    assertEquals(rig.frame()!.navigations, ["/"], "and it is not written again for going quiet");
    assertEquals(bannerOf(rig)?.hidden, true, "nothing is said about it");
    assertEquals(rig.page.body.dataset.relayWrites, "1", "one page shown, and only one");
  } finally {
    rig.restore();
  }
});
