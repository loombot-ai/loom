// THE PAGE'S OWN SOCKET, REDIALLED FOR IT.
//
// The half this file is about (board card t20261010-030308-caf2). The PROCESS half of an app channel has a
// retry ladder of its own (\`loom/library/building-a-loom-app/channel.ts\`, MAX_RETRIES); the PAGE half had
// none, so a dropped socket stayed dropped until a HUMAN reloaded the tab — every app saying "the channel
// closed. Reload when loom is back." over a channel that was often one dial away from being back, which is
// why a phone showed it most (iOS silently kills a backgrounded page's socket) and why switching to another
// app and back made it disappear (that reloads the frame, and a reload dials once).
//
// The fix is in the ONE line loomd splices into every app page it serves (\`loomd/routes.ts\`,
// \`appPageSnippet\`, job 3). It cannot be in an app's own \`app.js\`: the policy is the same everywhere and
// an app published before the fix has to get it too, which is exactly what "loomd writes into the page"
// buys. So what is asserted here is the INJECTED SCRIPT — run with \`new Function\` against a fake document,
// a fake page and fake timers, as \`fixtures/loomd_page.ts\` runs the panel's.

import { assert, assertEquals } from "@std/assert";
import { appPageSnippet } from "../loomd/routes.ts";

/** The app's own channel socket, on a host that answers nothing: a dial is a request, nothing more. */
const URL = "ws://127.0.0.1:1/a/w1/app/board/ws?cred=" + "a".repeat(32);

/** THE SENTENCE, and it is the page's own: this is the string every app's \`onclose\` writes. */
const RELOAD = "the channel closed. Reload when loom is back.";

/** The injected script's body, tags off: exactly what a browser runs before the app's own scripts. */
function scriptBody(token = "0".repeat(32)): string {
  const m = /<script[^>]*>([\s\S]*)<\/script>/.exec(appPageSnippet(token));
  assert(m, "the snippet is one script element");
  return m[1];
}

/**
 * ONE SOCKET, as the app's own code sees it. \`open\` and \`drop\` are the BROWSER's half of the lifecycle, so
 * the test says when the channel comes up and when loomd, the relay or iOS takes it away — a dropped
 * WebSocket is an \`error\` and then a \`close\` with 1006, which is the whole of what a page can observe.
 */
class FakeSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;

  url: string;
  protocols: unknown;
  readyState = FakeSocket.CONNECTING;
  sent: string[] = [];
  listeners: { type: string; fn: (ev: unknown) => void }[] = [];
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: unknown) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;

  constructor(url: string, protocols?: unknown) {
    this.url = String(url);
    this.protocols = protocols;
  }
  send(data: string): void {
    this.sent.push(String(data));
  }
  close(code?: number, reason?: string): void {
    this.readyState = FakeSocket.CLOSED;
    this.onclose?.({ type: "close", code: code ?? 1000, reason });
  }
  addEventListener(type: string, fn: (ev: unknown) => void): void {
    this.listeners.push({ type, fn });
  }
  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    this.listeners = this.listeners.filter((l) => l.type !== type || l.fn !== fn);
  }

  /** THE SOCKET OPENS — the browser's own event, in order: \`open\`. */
  open(): void {
    this.readyState = FakeSocket.OPEN;
    this.onopen?.({ type: "open" });
  }
  /** AND IT GOES AWAY ABNORMALLY, which is every case but a deliberate close. */
  drop(code = 1006): void {
    this.readyState = FakeSocket.CLOSED;
    this.onerror?.({ type: "error" });
    this.onclose?.({ type: "close", code });
  }
}

/** What the app's own code may do with what it was handed — the surface the wrapper has to answer. */
interface Sock {
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: unknown) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: string, fn: (ev: unknown) => void, opts?: unknown): void;
  removeEventListener(type: string, fn: (ev: unknown) => void, opts?: unknown): void;
}
type Ctor = new (url: string, protocols?: unknown) => Sock;

/**
 * A PAGE: the fake environment the injected script runs in, and the ways a test drives it. \`hidden\` is a
 * getter rather than a field because \`document.hidden\` is READ, live, at the moment a dial would happen —
 * which is the whole of the backgrounded-page rule.
 *
 * The timers are the snippet's own \`setTimeout\`/\`clearTimeout\`: a ladder a test cannot wait out has to be
 * steppable, and this is what makes "six dials and then it gives up" an assertion instead of a minute.
 */
function runPage(token = "0".repeat(32)) {
  const dialled: FakeSocket[] = [];
  const timers: { id: number; fn: () => void; ms: number }[] = [];
  const classes = new Set<string>();
  const winListeners: Record<string, (e: unknown) => void> = {};
  const docListeners: Record<string, (e: unknown) => void> = {};
  const posted: unknown[] = [];
  let hidden = false;
  let timerId = 0;

  class PageWebSocket extends FakeSocket {
    constructor(url: string, protocols?: unknown) {
      super(url, protocols);
      dialled.push(this);
    }
  }

  const body = {
    classList: {
      add: (c: string) => void classes.add(c),
      remove: (c: string) => void classes.delete(c),
      contains: (c: string) => classes.has(c),
    },
  };
  const document = {
    get hidden() {
      return hidden;
    },
    body,
    addEventListener: (t: string, fn: (e: unknown) => void) => void (docListeners[t] = fn),
  };
  const window: { WebSocket: unknown; loomApp?: { token: string } } = { WebSocket: PageWebSocket };
  const parent = { postMessage: (m: unknown) => void posted.push(m) };
  const onWindow = (t: string, fn: (e: unknown) => void) => void (winListeners[t] = fn);
  const setTimeoutFake = (fn: () => void, ms = 0) => {
    timers.push({ id: ++timerId, fn, ms });
    return timerId;
  };
  const clearTimeoutFake = (id: number) => {
    const at = timers.findIndex((t) => t.id === id);
    if (at >= 0) timers.splice(at, 1);
  };

  new Function(
    "window",
    "document",
    "setTimeout",
    "clearTimeout",
    "addEventListener",
    "parent",
    scriptBody(token),
  )(window, document, setTimeoutFake, clearTimeoutFake, onWindow, parent);

  return {
    window,
    dialled,
    classes,
    posted,
    /** The constructor the app's own code calls \`WebSocket\` — the patched one. */
    ctor: window.WebSocket as Ctor,
    /** The socket the page is on NOW. */
    now: () => dialled[dialled.length - 1],
    setHidden: (h: boolean) => void (hidden = h),
    /** THE PERSON COMES BACK TO THE TAB (and the page is visible). */
    visibility: () => docListeners["visibilitychange"]?.({ type: "visibilitychange" }),
    /** THE NETWORK COMES BACK. */
    online: () => winListeners["online"]?.({ type: "online" }),
    /** A PRESS INSIDE THE PAGE, which the panel has to hear about (job 2 of the same script). */
    press: () => winListeners["pointerdown"]?.({ type: "pointerdown" }),
    /** How many dials the snippet is waiting to make, and how long the next one waits. */
    waiting: () => timers.map((t) => t.ms),
    /** RUN THE LADDER OUT: every queued dial happens now. */
    runTimers: () => {
      let n = 0;
      while (timers.length && n++ < 20) timers.shift()!.fn();
      return n;
    },
  };
}

/**
 * THE APP'S HALF, as every page in the library writes it: \`open\` is mechanical (the real pages send
 * \`ready\` there), and \`close\` is where "the channel closed" is written and the page greys itself out.
 * This is the part that must NOT change when the policy moves into the host — so it is the same three lines
 * for every test below.
 */
function app(page: ReturnType<typeof runPage>) {
  const el = { note: "", opens: 0, closes: 0 };
  const ws = new page.ctor(URL);
  ws.onopen = () => void el.opens++;
  ws.onclose = () => {
    el.closes++;
    el.note = RELOAD;
    page.classes.add("dead");
  };
  return { ws, el };
}

/** RUN THE LADDER OUT: dial, fail, dial, ... until the host has given up. Bounded, so a bug in the
 * ladder fails a test instead of hanging one. */
function spendLadder(page: ReturnType<typeof runPage>) {
  let n = 0;
  while (page.waiting().length && n++ < 10) {
    page.runTimers();
    page.now().drop();
  }
  return n;
}

Deno.test("app page: a dropped channel is redialled by the page, and nothing is said while it tries", () => {
  const page = runPage("f".repeat(32));
  const { el } = app(page);
  assertEquals(
    page.window.loomApp?.token,
    "f".repeat(32),
    "the token is still the script's first job",
  );
  assertEquals(page.dialled.length, 1, "the app's own dial, and it is not delayed");
  page.now().open();
  assertEquals(el.opens, 1, "the app is told the channel is live");

  page.now().drop();
  assertEquals(el.note, "", "a drop is not announced while the page is still trying");
  assertEquals(el.closes, 0, "so the app's own close handler has not run");
  assertEquals(page.classes.has("dead"), false, "and the page is not greyed out");
  assertEquals(page.waiting(), [1000], "a redial is waiting, on the ladder's first step");

  page.runTimers();
  assertEquals(page.dialled.length, 2, "the PAGE dialled again — nobody pressed anything");
  page.now().open();
  assertEquals(el.opens, 2, "and the app is told the channel is live again");
  assertEquals(el.note, "", "the sentence was never shown, because it was never true");

  // JOB 2, in the same script, still works: a press in the app's document tells the panel.
  page.press();
  assertEquals(
    page.posted,
    [{ type: "loom/panel-dismiss" }],
    "the panel is still told about a press",
  );
});

Deno.test("app page: the sentence appears once, and only once, the ladder has run out", () => {
  const page = runPage();
  const { el } = app(page);
  page.now().open();

  page.now().drop();
  // SIX redials: each one waits, dials, and fails — and the app hears NOTHING until the ladder is spent.
  for (let i = 0; i < 6; i++) {
    assertEquals(el.note, "", "nothing said after " + i + " failed dial(s)");
    page.runTimers();
    assertEquals(page.dialled.length, 2 + i, "redial " + (i + 1) + " happened");
    page.now().drop();
  }

  assertEquals(el.note, RELOAD, "now it is the truth: the host has stopped trying");
  assertEquals(el.closes, 1, "the app is told exactly once");
  assertEquals(page.classes.has("dead"), true, "and it greys itself out, as every page does");
  assertEquals(page.waiting(), [], "and nothing is queued behind it");
  assertEquals(page.dialled.length, 7, "7 dials: the app's own, and the ladder's six");
});

Deno.test("app page: a backgrounded page dials NOTHING, and coming back dials at once", () => {
  const page = runPage();
  const { el } = app(page);
  page.now().open();

  // THE PHONE CASE, and the one the card is about: iOS takes the socket away while the page is away.
  page.setHidden(true);
  page.now().drop();
  assertEquals(page.dialled.length, 1, "no dial in a tab nobody is looking at");
  assertEquals(page.waiting(), [], "and nothing queued to become one");
  assertEquals(el.note, "", "and nothing said about it");

  page.setHidden(false);
  page.visibility();
  assertEquals(page.dialled.length, 2, "the moment the person is back, one dial");
  assertEquals(page.waiting(), [], "immediately, not on a timer");
  page.now().open();
  assertEquals(el.opens, 2, "and the app is live on the new one");
  assertEquals(el.note, "", "with no reload, and nothing to say");
});

Deno.test("app page: after it HAS given up, a return or the network dials again and un-greys the page", () => {
  const page = runPage();
  const { el } = app(page);
  page.now().open();
  page.now().drop();
  spendLadder(page);
  assertEquals(el.note, RELOAD, "the ladder is spent");

  // THE NETWORK COMES BACK — a new reason to try, so a fresh ladder, and the page is not left grey over a
  // channel that is working.
  page.online();
  assertEquals(page.dialled.length, 8, "online dials at once");
  page.now().open();
  assertEquals(el.opens, 2, "the app is told the channel is live again");
  assertEquals(page.classes.has("dead"), false, "and the host clears the verdict it made");
});

Deno.test("app page: the app's own close is passed through, and no other socket is touched", () => {
  const page = runPage();
  const { ws, el } = app(page);
  page.now().open();
  // A CLOSE THE APP ASKED FOR is not a drop: it is passed through and nothing is redialled.
  ws.close(1000, "board page going away");
  assertEquals(el.closes, 1, "the app's own close handler runs");
  assertEquals(page.waiting(), [], "and there is nothing to retry");

  // AND A SOCKET THAT IS NOT THIS PAGE'S CHANNEL IS THE REAL ONE: an app may open whatever else it wants,
  // and a socket with no page token in it is not loomd's to redial.
  // The wrapper hands anything that is not the page's channel straight back, so this is the fake itself.
  const other = new page.ctor("wss://example.com/socket/ws") as unknown as FakeSocket;
  let otherClosed = 0;
  other.onclose = () => void otherClosed++;
  other.drop();
  assertEquals(otherClosed, 1, "the other socket's close reached the app, unwrapped");
  assertEquals(page.waiting(), [], "and nothing was queued for it");
});

Deno.test("app page: an app that redials on its own is not joined by a second socket", () => {
  const page = runPage();
  const { el } = app(page);
  page.now().open();
  el.note = "still here"; // whatever the app said; this test is about sockets, not words

  // THE FILE VIEWER'S OWN LADDER IS OLDER THAN THIS ONE and it still runs: once the host has given up, its
  // \`onclose\` calls that ladder, which opens ANOTHER socket to the same channel. That one is wrapped too,
  // and a human coming back must not add a THIRD: two sockets would see every frame twice and would look
  // like two browsers to the app's server.
  const again = new page.ctor(URL);
  again.onopen = () => {};
  page.now().open();
  assertEquals(page.dialled.length, 2, "the app's own second socket");
  page.visibility();
  page.online();
  assertEquals(
    page.dialled.length,
    2,
    "and nothing joined it: one socket to this channel at a time",
  );
});

Deno.test("app page: a listener added with addEventListener is on the socket that is open now", () => {
  const page = runPage();
  const { ws, el } = app(page);
  page.now().open();
  let heard = 0;
  ws.addEventListener("message", () => void heard++);
  assertEquals(page.dialled.length, 1, "one socket so far");
  page.now().drop();
  page.runTimers();
  assertEquals(page.dialled.length, 2, "redialled");
  assertEquals(
    page.now().listeners.length,
    1,
    "the listener was re-attached to the new socket, not left on the dead one",
  );
  page.now().listeners[0].fn({ type: "message" });
  assertEquals(heard, 1, "and it is the app's listener the socket is holding");
  assertEquals(el.opens, 1, "the first socket's open was the only one");
});
