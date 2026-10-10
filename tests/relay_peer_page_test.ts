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
import { ADMISSION, type DeviceEnd, PEER_URL, Pipe } from "./fixtures/relay_peer_fakes.ts";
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

  constructor(tag: string) {
    this.tag = tag;
  }

  addEventListener(type: string, handler: (event: LoomEvent) => void): void {
    if (type === "click") this.clicks.push(handler);
    if (type === "submit") this.submits.push(handler);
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
  for (
    const id of ["loom-status", "loom-limits", "loom-form", "loom-key", "loom-save", "loom-note"]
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

// --- a store, a socket, timers, and the run --------------------------------------------------------

function fakeStore(record: unknown): { factory: unknown; saved: unknown[] } {
  const saved: unknown[] = [];
  let held = record;
  const request = (result: () => unknown) => {
    const req: Record<string, unknown> = { onsuccess: null, onerror: null };
    queueMicrotask(() => {
      (req.result as unknown) = result();
      (req.onsuccess as (() => void) | null)?.();
    });
    return req;
  };
  const store = {
    get: () => request(() => held),
    put: (value: unknown) => {
      held = value;
      saved.push(value);
      return request(() => undefined);
    },
    delete: () => {
      held = undefined;
      return request(() => undefined);
    },
  };
  const factory = {
    open: () => {
      const req: Record<string, unknown> = {
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
      };
      const db = {
        objectStoreNames: { contains: () => true },
        createObjectStore: () => undefined,
        transaction: () => ({ objectStore: () => store }),
        close: () => {},
      };
      queueMicrotask(() => {
        req.result = db;
        (req.onsuccess as (() => void) | null)?.();
      });
      return req;
    },
  };
  return { factory, saved };
}

interface Rig {
  readonly page: FakePage;
  readonly pipe: Pipe;
  readonly saved: unknown[];
  readonly sockets: FakeSocket[];
  readonly everySecond: () => Promise<void>;
  readonly worker: ReturnType<typeof fakeWorkerContainer> | undefined;
  readonly restore: () => void;
  device(handler: StreamDoor): DeviceEnd;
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
 * request is `relay/peer/sw.ts`, tested on its own.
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
    record?: unknown;
    realFetch?: typeof fetch;
    noWorker?: boolean;
    worker?: WorkerSetup;
  } = {},
): Promise<Rig> {
  const page = fakePage();
  const pipe = new Pipe();
  const sockets: FakeSocket[] = [];
  const store = fakeStore(opts.record ?? null);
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
  };
  const body = new Function(
    "document",
    "indexedDB",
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
    store.factory,
    page.location,
    {
      getItem: (key: string) => page.storage.get(key) ?? null,
      setItem: (key: string, value: string) => page.storage.set(key, value),
    },
    {
      pushState: (_data: unknown, _title: string, url: string) => {
        page.pushes.push(url);
        page.location.pathname = url;
      },
      replaceState: (_data: unknown, _title: string, url: string) => {
        page.location.pathname = url;
      },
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
  return {
    page,
    pipe,
    saved: store.saved,
    sockets,
    // The ticker re-arms itself with a timeout, so one second is: take what is armed, clear it, run it.
    everySecond: async () => {
      for (const fn of timers.splice(0)) fn();
      await settle();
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

Deno.test("page: with no key at all, a phone gets a form and a sentence - never an exception", async () => {
  const rig = await runPage({ record: null });
  try {
    assertEquals(rig.sockets.length, 0, "nothing may be dialled without a key");
    assertEquals(rig.page.nodes.get("loom-form")?.hidden, false, "the form is shown");
    const status = rig.page.nodes.get("loom-status")?.textContent ?? "";
    assertStringIncludes(status, "no tunnel key");
    assertEquals(rig.page.written.length, 0, "nothing was written into the document");
  } finally {
    rig.restore();
  }
});

Deno.test("page: a browser that cannot run a service worker says so and fetches nothing", async () => {
  const origins: string[] = [];
  const rig = await runPage({
    record: { url: PEER_URL, deviceKey: "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc" },
    noWorker: true,
  });
  try {
    rig.pipe.open();
    rig.device(answeringPage(origins)).attach();
    await rig.everySecond();
    await rig.everySecond();
    const status = rig.page.nodes.get("loom-status")?.textContent ?? "";
    assertStringIncludes(status, "cannot run the service worker");
    assertStringIncludes(
      rig.page.nodes.get("loom-limits")?.textContent ?? "",
      "cannot run the service worker",
    );
    assertEquals(rig.page.written.length, 0, "no page is written that could not load its scripts");
    assertEquals(origins.length, 0, "and the device is never asked for one");
  } finally {
    rig.restore();
  }
});

Deno.test("page: the key form of a browser without a service worker already says so", async () => {
  const rig = await runPage({ noWorker: true });
  try {
    await rig.everySecond();
    await rig.everySecond();
    assertEquals(rig.page.nodes.get("loom-form")?.hidden, false, "the form is on the screen");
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

const RECORD = { url: PEER_URL, deviceKey: "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc" };

Deno.test("page: a worker of another build is replaced, and the page waits for the new one", async () => {
  const origins: string[] = [];
  const rig = await runPage({
    record: RECORD,
    worker: { controller: "0123456789abcdef", afterUpdate: BUILD },
  });
  try {
    rig.pipe.open();
    rig.device(answeringPage(origins)).attach();
    await rig.everySecond();
    assertEquals(rig.worker?.updates, 1, "update() was asked for, once");
    assertStringIncludes(rig.page.written.join(""), "<title>fake loomd</title>");
    assertEquals(
      origins.length,
      1,
      "and the page was fetched only after the right worker took over",
    );
  } finally {
    rig.restore();
  }
});

Deno.test("page: a first visit with no worker in control yet waits for it to claim the page", async () => {
  const origins: string[] = [];
  const rig = await runPage({ record: RECORD, worker: { controller: null } });
  try {
    rig.pipe.open();
    rig.device(answeringPage(origins)).attach();
    // Real time, not `everySecond()`: that runs EVERY armed timer, and the one that gives up on the worker
    // is armed.
    await new Promise((resolve) => setTimeout(resolve, 30));
    assertEquals(origins.length, 0, "nothing is fetched while no worker controls the page");
    assertEquals(rig.page.written.length, 0);
    rig.worker?.replace(BUILD);
    await new Promise((resolve) => setTimeout(resolve, 30));
    await rig.everySecond();
    assertStringIncludes(rig.page.written.join(""), "<title>fake loomd</title>");
  } finally {
    rig.restore();
  }
});

Deno.test("page: a worker that stays of another build ends in a sentence that says to reload", async () => {
  const origins: string[] = [];
  const rig = await runPage({ record: RECORD, worker: { controller: "0123456789abcdef" } });
  try {
    rig.pipe.open();
    rig.device(answeringPage(origins)).attach();
    await rig.everySecond();
    await rig.everySecond();
    assertStringIncludes(rig.page.nodes.get("loom-status")?.textContent ?? "", "Reload the page");
    assertEquals(
      rig.page.written.length,
      0,
      "nothing is written that its worker would answer with a 503",
    );
    assertEquals(origins.length, 0);
  } finally {
    rig.restore();
  }
});

Deno.test("page: a worker replaced under an open tab is said, not silently wrong", async () => {
  const origins: string[] = [];
  const rig = await runPage({ record: RECORD });
  try {
    rig.pipe.open();
    rig.device(answeringPage(origins)).attach();
    await rig.everySecond();
    assertStringIncludes(rig.page.written.join(""), "<title>fake loomd</title>");
    rig.worker?.replace("fedcba9876543210");
    await rig.everySecond();
    // The page on screen is loomd's, and its banner is the only line of the shell that is still there.
    const banner = rig.page.document.getElementById as (id: string) => LoomElement | null;
    assertEquals(banner("loom-banner")?.hidden, false);
    assertStringIncludes(banner("loom-banner")?.textContent ?? "", "Reload the page");
  } finally {
    rig.restore();
  }
});

Deno.test("page: only a worker of the page's own build is told it holds the tunnel", async () => {
  const rig = await runPage({ record: RECORD });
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

Deno.test("page: a stored key dials, handshakes with a real device, and writes its page in", async () => {
  const origins: string[] = [];
  const rig = await runPage({
    record: { url: PEER_URL, deviceKey: "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc" },
  });
  try {
    assertEquals(rig.sockets.map((s) => s.url), [PEER_URL]);
    // The browser's own socket offers the relay's wire and the token the pinned key makes.
    assertEquals(rig.sockets[0].protocols, ADMISSION.protocols);
    assertStringIncludes(rig.page.nodes.get("loom-status")?.textContent ?? "", "Reaching ");
    assertStringIncludes(
      rig.page.nodes.get("loom-status")?.textContent ?? "",
      "relay.loombot.dev",
    );
    // The device's hello is the first thing on the wire, and it is a REAL device session that sends it.
    rig.pipe.open();
    rig.device(answeringPage(origins)).attach();
    await rig.everySecond();
    assertStringIncludes(rig.page.nodes.get("loom-status")?.textContent ?? "", "Connected to");
    assertStringIncludes(rig.page.written.join(""), "<title>fake loomd</title>");
    // The door saw the relay's own name as Origin, which is what makes it a proxy and not a browser.
    assertEquals(origins[0], "https://relay.loombot.dev");
  } finally {
    rig.restore();
  }
});

const DEVICE_KEY_TEXT = "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc";
const WRONG_URL = "wss://relay.loombot.dev/d/0123456789abcdef/panel";

/** What must never be on a screen: the key in either spelling and the token made from it. */
function assertNoSecret(text: string): void {
  for (const secret of [DEVICE_KEY_TEXT, ADMISSION.token]) {
    assertEquals(text.includes(secret), false, "a secret is on the screen: " + text);
  }
}

Deno.test("page: a stored line whose id is not its key's dials nothing, and says what the id should be", async () => {
  const rig = await runPage({ record: { url: WRONG_URL, deviceKey: DEVICE_KEY_TEXT } });
  try {
    assertEquals(rig.sockets.length, 0, "nothing may be dialled with the wrong id");
    assertEquals(
      rig.page.nodes.get("loom-form")?.hidden,
      false,
      "the form is shown to take a new line",
    );
    const status = rig.page.nodes.get("loom-status")?.textContent ?? "";
    assertStringIncludes(status, "0123456789abcdef");
    assertStringIncludes(status, "does not belong to its deviceKey");
    assertStringIncludes(status, ADMISSION.id);
    assertStringIncludes(status, ADMISSION.url("panel"));
    assertEquals(rig.page.nodes.get("loom-status")?.className, "bad");
    assertNoSecret(status);
  } finally {
    rig.restore();
  }
});

/** Paste `line` into the form and press the button, as a person would. */
async function paste(rig: Rig, line: string): Promise<void> {
  rig.page.nodes.get("loom-key")!.value = line;
  const submit = rig.page.nodes.get("loom-form")!.submits;
  assertEquals(submit.length, 1, "the form is wired");
  submit[0]({ preventDefault() {} } as never);
  for (let i = 0; i < 24; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 25));
}

Deno.test("page: a pasted line with the wrong id is refused on the form, not kept, and not dialled", async () => {
  const rig = await runPage({ record: null });
  try {
    await paste(rig, JSON.stringify({ url: WRONG_URL, deviceKey: DEVICE_KEY_TEXT }));
    const note = rig.page.nodes.get("loom-note");
    assertStringIncludes(note?.textContent ?? "", "0123456789abcdef");
    assertStringIncludes(note?.textContent ?? "", "does not belong to its deviceKey");
    assertStringIncludes(note?.textContent ?? "", ADMISSION.id);
    assertEquals(note?.className, "bad");
    assertNoSecret(note?.textContent ?? "");
    assertEquals(rig.sockets.length, 0, "nothing may be dialled with the wrong id");
    assertEquals(rig.saved, [], "a line that cannot connect is not kept");
  } finally {
    rig.restore();
  }
});

Deno.test("page: a pasted line with the right id is kept and dialled, offering the admission protocols", async () => {
  const rig = await runPage({ record: null });
  try {
    await paste(rig, JSON.stringify({ url: PEER_URL, deviceKey: DEVICE_KEY_TEXT }));
    assertEquals(rig.saved.length, 1);
    assertEquals(rig.sockets.map((s) => s.url), [PEER_URL]);
    assertEquals(rig.sockets[0].protocols, ADMISSION.protocols);
    assertEquals(rig.page.nodes.get("loom-form")?.hidden, true);
  } finally {
    rig.restore();
  }
});

Deno.test("page: the shim carries same-origin requests down the tunnel and leaves other origins alone", async () => {
  const origins: string[] = [];
  const passthrough: string[] = [];
  const rig = await runPage({
    record: { url: PEER_URL, deviceKey: "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc" },
    realFetch: ((input: unknown) => {
      passthrough.push(String(input));
      return Promise.resolve(new Response("elsewhere"));
    }) as typeof fetch,
  });
  try {
    rig.pipe.open();
    rig.device(answeringPage(origins)).attach();
    await rig.everySecond();
    // The panel is on screen; now the page its script would run asks for something.
    const answer = await fetch("/api/whatever");
    assertEquals(answer.status, 200);
    assertStringIncludes(await answer.text(), "fake loomd");
    assertStringIncludes(origins[1], "relay.loombot.dev");
    // ANOTHER ORIGIN IS NOT OURS: it goes to the real fetch and nowhere near the tunnel.
    await fetch("https://example.com/thing");
    assertEquals(passthrough, ["https://example.com/thing"]);
    assertEquals(
      origins.length,
      2,
      "the tunnel carried the first request and the panel, and nothing else",
    );
  } finally {
    rig.restore();
  }
});

Deno.test("page: a drop mid-page is said on the banner, and the honest sentence is the client's own", async () => {
  const origins: string[] = [];
  const rig = await runPage({
    record: { url: PEER_URL, deviceKey: "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc" },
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
  const rig = await runPage({ record: RECORD });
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
  const rig = await runPage({ record: RECORD });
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
  const rig = await runPage({ record: RECORD });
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

Deno.test("page: a same-origin link click loads down the tunnel instead of navigating to the shell", async () => {
  const origins: string[] = [];
  const rig = await runPage({
    record: { url: PEER_URL, deviceKey: "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc" },
  });
  try {
    rig.pipe.open();
    rig.device(answeringPage(origins)).attach();
    await rig.everySecond();
    const anchor = new FakeElement("a");
    anchor.attrs.href = "/a/7";
    let prevented = false;
    rig.page.clicks[rig.page.clicks.length - 1]({
      target: anchor,
      preventDefault: () => {
        prevented = true;
      },
    });
    await rig.everySecond();
    assertEquals(prevented, true, "the browser's own navigation is stopped");
    assertEquals(rig.page.pushes, ["/a/7"]);
    assertEquals(origins[origins.length - 1], "https://relay.loombot.dev");
  } finally {
    rig.restore();
  }
});

Deno.test("page: the panel is written ONCE and the ticker does not reload it every second", async () => {
  // THE BUG THIS CATCHES, found by reading the ticker rather than by watching a phone: the ticker drives the
  // link and is the only thing that can notice it come back, so a guard that only stops CONCURRENT loads
  // re-fetches and re-writes loomd's page on every tick. On a phone that is a page that reloads itself once a
  // second, forever, with the panel's scroll position and open menu thrown away each time.
  const origins: string[] = [];
  const rig = await runPage({
    record: { url: PEER_URL, deviceKey: "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc" },
  });
  try {
    rig.pipe.open();
    rig.device(answeringPage(origins)).attach();
    await rig.everySecond();
    assertEquals(rig.page.written.length, 1, "one page, written once");
    await rig.everySecond();
    await rig.everySecond();
    assertEquals(rig.page.written.length, 1, "and still one page after three ticks");
    assertEquals(origins.length, 1, "the door was asked for it once");
  } finally {
    rig.restore();
  }
});

/**
 * AN ADDRESS THE SHELL DID NOT MOVE IS A LABEL, NOT A LOAD (Xiaohu, 2026-10-09, on a phone through the
 * relay: "every few seconds the history jumps back to the end").
 *
 * The ticker compared the address bar with the page it had written and FETCHED whenever the two differed.
 * A written page moves its OWN address -- loomd's page takes a `?panelmsg=` back out of it once it has shown
 * the line (web_panel_js.ts, panelNoticeFromAddress) -- so the shell fetched the address the page had just
 * stripped and WROTE THE DOCUMENT AGAIN, and a freshly written document starts at the top and then goes to
 * the live edge. Over and over, for as long as the two disagreed.
 *
 * MUTANTS, each confirmed to fail here: fetching whenever `showing` differs from the address (the old
 * guard -- the document is written again); and never loading anything at all, which the click at the end
 * is here to catch.
 */
Deno.test("page: an address the shell did not move is a label, not a load", async () => {
  // THE DOOR IS ASKED BY PATH, not just by origin: "was the same address fetched twice" is the whole
  // question, and a document that was replaced is that fetch plus a write.
  const asked: string[] = [];
  const door = new StreamDoor({
    door: (request) => {
      asked.push(String(request.head.target));
      return Promise.resolve({
        head: { status: 200, headers: { "content-type": "text/html; charset=utf-8" } },
        body: (async function* () {
          yield new TextEncoder().encode("<!doctype html><title>fake loomd</title><p>hello</p>");
        })(),
      } as never);
    },
  });
  const rig = await runPage({
    record: { url: PEER_URL, deviceKey: "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc" },
  });
  try {
    // THE ADDRESS THE READER LANDED WITH carries the notice, so the page the shell writes is the one for
    // the address WITH the parameter.
    rig.page.location.search = "?panelmsg=deleted%20x";
    rig.pipe.open();
    rig.device(door).attach();
    await rig.everySecond();
    assertEquals(rig.page.written.length, 1, "the page is written once");
    assertEquals(rig.page.body.dataset.relayWrites, "1", "and the document says which write it is");
    // AND THE PAGE TAKES IT BACK OUT OF THE ADDRESS, which is what panelNoticeFromAddress does.
    rig.page.location.search = "";
    await rig.everySecond();
    await rig.everySecond();
    // A SECOND WRITE IS TWO THINGS AT ONCE: the tunnel is asked for the address, and the document on
    // screen is replaced (document.open clears `written`, so a write is the shell's own counter).
    assertEquals(
      asked,
      ["/?panelmsg=deleted%20x"],
      "the address it had just stripped was never fetched",
    );
    assertEquals(rig.page.body.dataset.relayWrites, "1", "and no second document was written");
    assertEquals(
      rig.page.body.dataset.relayRelabels,
      "1",
      "the shell said on the page itself that the address moved by itself",
    );
    // A CLICK IS STILL A LOAD: the guard above must not be a ticker that has stopped loading anything.
    const anchor = new FakeElement("a");
    anchor.attrs.href = "/a/7";
    rig.page.clicks[rig.page.clicks.length - 1]({ target: anchor, preventDefault: () => {} });
    await rig.everySecond();
    // AT LEAST ONE, not exactly one: the click loads the address itself, and a tick that lands while
    // that load is still arriving loads it as well (a pre-existing race, in the click path only). What
    // this is here for is the guarantee that a click is STILL a load after the guard above.
    assert(
      Number(rig.page.body.dataset.relayWrites) >= 2,
      "a same-origin link still writes a new page",
    );
    assertEquals(
      asked[asked.length - 1],
      "/a/7",
      "and the tunnel was asked for the address it named",
    );
    assertEquals(rig.page.pushes, ["/a/7"]);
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

Deno.test("page: an unpaired browser is taken to the door ONCE and the door is not rewritten every tick", async () => {
  // THE BUG THIS CATCHES: a 401 hopped to `/pairing` but left the address bar at `/`, so the ticker saw a page
  // on screen that was not the page the URL named, fetched `/` again, got the 401 again and rewrote the
  // door once a second - on a phone and in two desktop browsers. The first fix set `showing` and passed a
  // test that never moved the address bar, which is the one thing the ticker reads.
  const asked: string[] = [];
  const rig = await runPage({
    record: { url: PEER_URL, deviceKey: "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc" },
  });
  try {
    rig.pipe.open();
    rig.device(lockedDoor(asked)).attach();
    await rig.everySecond();
    for (let i = 0; i < 5; i++) await rig.everySecond();
    assertEquals(
      asked,
      ["/", "/pairing"],
      "the panel was asked for once, the door once, and then nothing",
    );
    assertEquals(rig.page.written.length, 1, "the door was written once");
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
    record: { url: PEER_URL, deviceKey: "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc" },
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
    record: { url: PEER_URL, deviceKey: "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc" },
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
    assertEquals(last.origin, "https://relay.loombot.dev");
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

/** Every script URL in a document the shell wrote, in the order they appear. */
function scriptUrls(html: string): string[] {
  return [...html.matchAll(/<\s*script\b[^>]*?\bsrc\s*=\s*"([^"]*)"/g)].map((one) => one[1]);
}

/** The document as this shell last wrote it: the fake `open()` clears what came before. */
function lastWritten(rig: Rig): string {
  return rig.page.written[rig.page.written.length - 1] ?? "";
}

/** One click on a same-origin link, delivered the way the browser delivers it. */
function clickLink(rig: Rig, href: string): void {
  const anchor = new FakeElement("a");
  anchor.attrs.href = href;
  rig.page.clicks[rig.page.clicks.length - 1]({ target: anchor, preventDefault: () => {} });
}

/** The shell's own banner on the page it wrote. */
function bannerOf(rig: Rig): LoomElement | null {
  return (rig.page.document.getElementById as (id: string) => LoomElement | null)("loom-banner");
}
/**
 * A PAGE WRITTEN AGAIN NAMES ITS OWN SCRIPT DIFFERENTLY, OR THE DOCUMENT NEVER RUNS IT
 * (Xiaohu, 2026-10-09, on a phone: "from the session to settings and back it hangs on loading; a full
 * refresh gets in").
 *
 * `document.open()` replaces a document's CONTENT and not the document, which is what this shell needs for
 * the realm and the shims - and it is why the page written into it shares the document's MODULE MAP: a
 * `<script type="module" src="X">` whose URL this document has already fetched and evaluated is neither
 * fetched nor run again. loomd serves the conversation page's script as such a file, so the second visit to
 * a session wrote the server's `loading…` into the page and nothing else ever happened. A real navigation
 * makes a new document, and a new module map, which is why a refresh gets in where the click back does not.
 *
 * MUTANTS, each confirmed to fail here: `freshScripts(text, ...)` replaced by the served bytes (both writes
 * name the same script), and a marker that does not move (the same name twice, with more code).
 */
Deno.test("page: a page written again names its own script differently, so the document runs it again", async () => {
  const rig = await runPage({ record: RECORD });
  try {
    rig.pipe.open();
    rig.device(scriptedPage()).attach();
    await rig.everySecond();
    const first = scriptUrls(lastWritten(rig));
    assertEquals(
      first,
      ["/assets/session.abc.js?loomwrite=1", "/assets/session.app.js?v=2&loomwrite=1"],
      "the first write names each script of the page, and a query already there is extended, not replaced",
    );
    // THE REPORTED PATH, in the shell's terms: the address moves and the SAME page kind is written into the
    // same document again. Every write is `open()`+`write()`+`close()` on one document object.
    clickLink(rig, "/a/7");
    await rig.everySecond();
    const second = scriptUrls(lastWritten(rig));
    const ordinal = rig.page.body.dataset.relayWrites;
    assert(Number(ordinal) > 1, "the click wrote the page again: " + ordinal);
    assertEquals(
      second,
      [
        "/assets/session.abc.js?loomwrite=" + ordinal,
        "/assets/session.app.js?v=2&loomwrite=" + ordinal,
      ],
      "the second write names every script differently, which is what makes the document fetch them",
    );
    for (const url of second) {
      assertEquals(
        first.includes(url),
        false,
        "a URL this document has already run is never written again: " + url,
      );
    }
  } finally {
    rig.restore();
  }
});

/**
 * AND THE OTHER HALF OF THE SAME SILENCE: a page that ARRIVED AND NEVER ASKED FOR ANYTHING is said, written
 * again, and kept on a leash.
 *
 * The markup of every loomd page ships the word `loading…` where its status line goes, and the page's own
 * script replaces it. A page whose script never started therefore LOOKS loaded and says nothing else, forever
 * - the one failure a reader cannot tell from a slow connection, and the shell is the only thing in the
 * system that can (it holds the tunnel the page would have had to ask through). Every page loomd serves polls
 * its panel through `fetch` (its own script, on a 3s timer), so "not one fetch since this write" is evidence
 * - and a page written again gets a new script name, a real second chance rather than a repeat of the first
 * attempt. A page that cannot come alive is not rewritten forever.
 *
 * MUTANTS, each confirmed to fail here: the sweep deleted (nothing said, nothing rewritten), the SENTENCE
 * without the rewrite (`held.showing = null` removed), and the leash removed (rewritten every QUIET_TICKS
 * ticks forever instead of twice).
 */
Deno.test("page: a page that never asks for anything is said and written again, and the leash holds", async () => {
  const rig = await runPage({ record: RECORD });
  try {
    rig.pipe.open();
    rig.device(scriptedPage()).attach();
    await rig.everySecond();
    assertEquals(
      bannerOf(rig)?.hidden,
      true,
      "a page that has just been written has nothing said about it",
    );
    // NOT ONE FETCH FROM THE PAGE: in this rig the written page's script never runs, exactly as on the phone.
    for (let i = 0; i < 10; i++) await rig.everySecond();
    assertEquals(bannerOf(rig)?.hidden, false, "the banner says it");
    assertStringIncludes(bannerOf(rig)?.textContent ?? "", "has not started");
    assertStringIncludes(bannerOf(rig)?.textContent ?? "", "Writing it again");
    const rewritten = Number(rig.page.body.dataset.relayWrites);
    assert(rewritten >= 2, "and the page was written again, not only described: " + rewritten);
    // THE LEASH: a page this shell cannot bring alive is not rewritten forever.
    for (let i = 0; i < 60; i++) await rig.everySecond();
    assertEquals(
      Number(rig.page.body.dataset.relayWrites) <= 3,
      true,
      "it stops writing a page that will not come alive",
    );
    assertStringIncludes(bannerOf(rig)?.textContent ?? "", "Reload the page");
  } finally {
    rig.restore();
  }
});
