// THE BOARD EXAMPLE'S PAGE — `loom/library/building-a-loom-app/example-ttt/app.js` — against a fake DOM and
// an app that ANSWERS A REQUEST.
//
// **WHY THIS FILE EXISTS** (card t20261024-044557-4620). The example is what the next app is copied from, and
// its page opened a WebSocket whose `onopen` sent `hello`: the board was drawn by that one frame and by
// nothing else, so on the edge — where an app's socket is not carried — the chrome loaded and the board never
// appeared. An example that teaches a contract the daemon has already left is worse than no example, and only
// running it can say which contract it is on.
//
// So the fake app here is the OTHER half of the contract: one POST in, one frame out (SKILL.md, "An app is
// FETCH-FIRST and has no socket"), and the same fixture the board's page test uses — the app's state, the
// page's clicks, and what a person sees — with a socket nowhere in it. The assertions are about the SCREEN:
// the cells, the verdict, the note, the channel line. Never "a frame was posted".
//
// AND THE TWO-EVENT SEQUENCE IS ASSERTED HERE, because it is the thing the example exists to teach and a page
// can quietly break it: `app.decisions` counts the events the rules could NOT answer — `null`, which is what
// wakes the agent for a turn boundary — and every mechanical event must leave it alone. A click costs exactly
// one: the question "which square does the opponent play", and never the human's own stone.
//
// THE RIG'S ONE RULE: the page is started through `new Function`, so anything it reaches for that is not
// handed to it is a ReferenceError the test sees at once. `location` and a socket are deliberately NOT among
// the parameters: a page that goes back to a socket fails here rather than on somebody's phone.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  event,
  type Game,
  newGame,
  tools,
} from "../loom/library/building-a-loom-app/example-ttt/rules.ts";

const LIB = new URL("../loom/library/building-a-loom-app/example-ttt/", import.meta.url);

type Rec = Record<string, unknown>;
/** What a rule answers with (`rules.ts`'s own, which is not exported: a module's interface is not its API). */
interface Handled {
  state?: Game;
  actions?: { action: string; data?: Rec }[];
  close?: string;
}

/**
 * THIS BROWSER'S `localStorage`, as the page sees one: strings in, strings out, and nothing else. Two
 * `runPage`s handed the SAME object are one browser with two documents, which is exactly what a reload is;
 * a fresh one is a browser that has never loaded this app.
 */
interface FakeStorage {
  getItem: (k: string) => string | null;
  setItem: (k: string, v: string) => void;
  removeItem: (k: string) => void;
  /** Every key it holds — what "ONE key per app and session" is asserted against. */
  keys: () => string[];
  /** The raw text under one key, which is how a test reads what the page kept. */
  raw: (k: string) => string | null;
}
function fakeStorage(seed: Record<string, string> = {}): FakeStorage {
  const items = new Map<string, string>(Object.entries(seed));
  return {
    getItem: (k: string) => (items.has(k) ? items.get(k) as string : null),
    setItem: (k: string, v: string) => void items.set(k, String(v)),
    removeItem: (k: string) => void items.delete(k),
    keys: () => [...items.keys()],
    raw: (k: string) => items.get(k) ?? null,
  };
}

// ── the fake DOM: exactly what app.js touches, and nothing else ───────────────────────────────────────
/** One node. `onclick` is a property rather than a listener because that is how the page wires a cell. */
interface El {
  tag: string;
  children: El[];
  textContent: string;
  disabled: boolean;
  dataset: Record<string, string>;
  onclick: (() => void) | null;
  style: { props: Record<string, string>; setProperty(name: string, value: string): void };
  appendChild(node: El): void;
}

function fakeEl(tag: string): El {
  let text = "";
  const el = {
    tag,
    children: [] as El[],
    disabled: false,
    dataset: {} as Record<string, string>,
    onclick: null as (() => void) | null,
    style: {
      props: {} as Record<string, string>,
      setProperty(name: string, value: string) {
        this.props[name] = value;
      },
    },
    appendChild(node: El) {
      el.children.push(node);
    },
  } as unknown as El;
  // SETTING IT CLEARS THE CHILDREN, as a browser does — the page relies on that to empty the grid.
  Object.defineProperty(el, "textContent", {
    get: () => text,
    set: (v: string) => {
      text = v;
      (el.children as El[]).length = 0;
    },
  });
  return el;
}

/**
 * A CLOCK THE TEST OWNS. The page's retry is a `setTimeout`, and a test that waited for real ones would be
 * slower than the ladder and flakier than the thing it checks — so the page is handed these, and a test says
 * when time passes.
 */
function fakeClock() {
  let now = 0;
  let seq = 0;
  const due = new Map<number, { at: number; fn: () => void }>();
  return {
    setTimeout: (fn: () => void, ms?: number): number => {
      const id = ++seq;
      due.set(id, { at: now + (ms ?? 0), fn });
      return id;
    },
    clearTimeout: (id?: number): void => void due.delete(Number(id)),
    /** How long the pending retry waits, in ms, or null when nothing is pending. */
    nextIn: (): number | null => {
      const all = [...due.values()];
      if (all.length === 0) return null;
      return Math.min(...all.map((t) => t.at)) - now;
    },
    /** TIME PASSES: every timer due within `ms` runs, in the order it was due. */
    tick(ms: number): void {
      now += ms;
      const ready = [...due.entries()]
        .filter(([, t]) => t.at <= now)
        .sort((a, b) => a[1].at - b[1].at);
      for (const [id, t] of ready) {
        due.delete(id);
        t.fn();
      }
    },
  };
}

// ── the app, as the page meets it: the REAL rules, one request in and one frame out ───────────────────
type Up = "held" | true | false;
const app = {
  /** The position the app's server holds. Replaced whole by a rule, exactly as `app_mcp` adopts one. */
  state: newGame() as Game,
  /** EVERY request the page made, in the order it made them. */
  asked: [] as { url: string; event: string; data: Rec }[],
  /** How many events the rules could NOT answer — each one is a turn boundary, and a mechanical click must
   * not be one. */
  decisions: 0,
  /** `"held"` is a request that has not been answered yet, `true` an app that answers, `false` one that does
   * not — the only way a failure can reach a page that has no socket to close. */
  up: "held" as Up,
  /** The sentence a failing request carries: the network's own words, or loomd's 503 reason. */
  why: "the app did not answer",
  /** A STATUS FAILURE instead of an answer: `503` for an app nobody answered, `404` for one that is GONE.
   * `say` is the sentence loomd sent — a `reason` on a 503, and PLAIN TEXT on a 404, as it really arrives. */
  status: 0,
  say: "",
  /** One event held back while the rest answer: the opponent's question, so a click can be seen to draw
   * WITHOUT waiting for the agent. */
  holdEvent: "",
  /** Requests waiting on `up === "held"` (or on `holdEvent`), released by `release()`/`connect()`. */
  held: [] as (() => void)[],
};
/** Every request the page is still waiting on: a request with no answer is what "connecting" is. */
function release(): void {
  const waiting = app.held;
  app.held = [];
  for (const go of waiting) go();
}

/**
 * THE APP'S SERVER, in the one shape that matters: the rules answer, and the frame the rule's first action
 * made is what the request gets back.
 *
 * `null` is a DECISION (`app_mcp.ts` writes a notification and no frame), and `channel.ts` answers a request
 * that produced no frame with `{action:"ack"}` at once — so that is what this answers, and it is why a page
 * is not left holding a request for ten seconds while a model thinks.
 */
function answerFor(name: string, data: Rec): Rec {
  const out = event(name, data, app.state) as Handled | null;
  if (out === null) {
    app.decisions++;
    return { action: "ack", data: {} };
  }
  if (out.state) app.state = out.state;
  // THE APP'S OWN CLOSE (`rules.ts` `quit`) — the farewell frame goes out and the process exits, so the
  // request that caused it is answered with `player_left`, which is what `channel.ts` `unmount` writes.
  if (out.close) return { action: "player_left", data: { reason: out.close } };
  // The FIRST action is the answer; any second one (`state` after `played`) is a PUSH, and a push reaches a
  // page with no socket as "re-read". No rule in this app produces two actions for a browser event, and the
  // assertion below is what keeps that true.
  assert(
    (out.actions ?? []).length <= 1,
    "a browser event answered with " + (out.actions ?? []).length +
      " frames: the page would see one",
  );
  return (out.actions ?? [])[0] ?? { action: "ack", data: {} };
}

/** The `fetch` the page is handed: it records the request and answers it the way the app would. */
function fakeFetch(url: string, init?: { body?: string }): Promise<Response> {
  let sent = {} as { event?: unknown; data?: unknown };
  try {
    sent = JSON.parse(String(init && init.body));
  } catch { /* the page builds the body; a malformed one shows up as a rejected call */ }
  const name = String(sent.event);
  const data = (sent.data ?? {}) as Rec;
  app.asked.push({ url: String(url), event: name, data });
  return new Promise((resolve, reject) => {
    const go = () => {
      if (app.status !== 0) {
        // LOOMD'S TWO FAILURES ARE NOT THE SAME SHAPE, and the page must not depend on them being so: a 404
        // is `no such app: <name>` as PLAIN TEXT (`loomd/routes.ts`) and a 503 is JSON with a `reason`. A rig
        // that gave both a JSON body would let a page that reads one pass here and fail on a real 404.
        const gone = app.status === 404;
        resolve({
          ok: false,
          status: app.status,
          json: () =>
            gone
              ? Promise.reject(new SyntaxError("Unexpected token 'n'"))
              : Promise.resolve({ ok: false, reason: app.say }),
          text: () => Promise.resolve(gone ? "no such app: ttt" : app.say),
        } as unknown as Response);
        return;
      }
      if (app.up === false) {
        reject(new Error(app.why));
        return;
      }
      resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve(answerFor(name, data)),
      } as unknown as Response);
    };
    if (app.up === "held" || (app.holdEvent !== "" && name === app.holdEvent)) {
      app.held.push(go);
      return;
    }
    go();
  });
}

/** LET THE PAGE FINISH: one request/answer is a few microtasks, and a test may not assert before they run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 16; i++) await Promise.resolve();
}

// ── the page, started against that app ────────────────────────────────────────────────────────────────
async function runPage(storage: FakeStorage = fakeStorage(), path = "/a/w/app/ttt/") {
  app.state = newGame();
  app.asked = [];
  app.decisions = 0;
  app.up = "held";
  app.why = "the app did not answer";
  app.status = 0;
  app.say = "";
  app.holdEvent = "";
  app.held = [];

  const els = new Map<string, El>();
  const byId = (id: string): El => {
    if (!els.has(id)) els.set(id, fakeEl("#" + id));
    return els.get(id) as El;
  };
  const docListeners: Record<string, () => void> = {};
  const document = {
    getElementById: byId,
    createElement: (tag: string) => fakeEl("<" + tag + ">"),
    addEventListener: (name: string, fn: () => void) => void (docListeners[name] = fn),
    hidden: false,
  };
  const listeners: Record<string, () => void> = {};
  const clock = fakeClock();
  const src = await Deno.readTextFile(new URL("app.js", LIB));
  // WHAT THE PAGE IS HANDED, and no more: `document`, `location` (THE PAGE CONTRACT gives it the pathname,
  // and since rule 8 the kept read is keyed on it — handed as that one fact and nothing else), `globalThis`
  // (its `online` listener), `fetch` (the fixture above), the two timers (the clock above), and the page's
  // own storage. A page that reaches for `history` or `WebSocket` still throws here instead of on a phone.
  new Function(
    "document",
    "location",
    "globalThis",
    "fetch",
    "setTimeout",
    "clearTimeout",
    "localStorage",
    src,
  )(
    document,
    { pathname: path },
    { addEventListener: (name: string, fn: () => void) => void (listeners[name] = fn) },
    fakeFetch,
    clock.setTimeout,
    clock.clearTimeout,
    storage,
  );
  // THE FIRST READ IS ALREADY IN FLIGHT, unanswered — which is the page's "connecting" state.
  await settle();

  return {
    els: byId,
    clock,
    /** THE STORAGE THIS DOCUMENT GOT: hand it to the next `runPage` and the storage survives a reload. */
    store: storage,
    /** The grid, as text: one entry per cell, "" for an empty square. */
    cells: () => byId("board").children.map((b) => b.textContent),
    /** The width the page told the grid it has, in columns — the state's `size`, and nothing else. */
    columns: () => byId("board").style.props["--n"],
    /** One square's cell, by the name the rules and the agent both speak. */
    square: (name: string): El | undefined =>
      byId("board").children.find((b) => b.dataset.square === name),
    /** A person pressing a square. A disabled cell is NOT clickable, as in a browser. */
    click(name: string): void {
      const cell = byId("board").children.find((b) => b.dataset.square === name);
      assert(cell !== undefined, "there is no square " + name + " on this page");
      assert(!cell.disabled, "a person cannot press " + name + ": it is disabled");
      cell.onclick?.();
    },
    /** A press the browser would refuse, for the one race a person really can produce. */
    press(name: string): void {
      const cell = byId("board").children.find((b) => b.dataset.square === name);
      assert(cell !== undefined, "there is no square " + name + " on this page");
      cell.onclick?.();
    },
    /** One of the page's own buttons. */
    button(id: string): void {
      byId(id).onclick?.();
    },
    verdict: () => byId("verdict").textContent,
    note: () => byId("note").textContent,
    /** THE CHANNEL LINE: "" while the app answers, which is the healthy case's signature. */
    channel: () => byId("channel").textContent,
    asked: () => byId("asked").textContent,
    /** The app comes up: whatever was in flight is answered. */
    async connect(): Promise<void> {
      app.up = true;
      release();
      await settle();
    },
    /** SOMETHING CHANGED IN THE APP, told the way the panel tells it: ONE document event, no data, no id. */
    async changed(): Promise<void> {
      docListeners["loom/app-changed"]?.();
      await settle();
    },
    /**
     * THE AGENT'S MOVE, through the door the app DECLARES: the `move` tool, which is what
     * `workers.<app>.move` calls. A legal answer commits like the page's own click and the server PUSHES
     * the frames it produced. A push is not a request's answer, so the page is not handed it — the panel
     * says "changed" and the page re-reads, which is what `changed()` above does. A refusal is the TOOL'S
     * error: `run` answers it and this fake changes nothing, exactly as the dispatcher would.
     */
    agentMove(square: unknown): void {
      const tool = tools.find((t) => t.name === "move");
      assert(tool, "the rules must declare a move tool");
      const out = tool.run({ square }, app.state);
      if (out.ok && out.handled?.state) app.state = out.handled.state;
    },
    /** Everything the page asked for, by event name — the order is part of what is asserted. */
    askedFor: () => app.asked.map((r) => r.event),
  };
}

// ── what a person sees ────────────────────────────────────────────────────────────────────────────────

Deno.test("the page: an app that has not answered says so, and an empty board can never pass for it", async () => {
  const p = await runPage();
  // THE READ IS OUT AND NOTHING HAS COME BACK. The grid is the chrome's, EMPTY — which is exactly what a
  // board with nothing on it looks like, and why the words have to be there.
  assertEquals(p.cells(), [], "no state has been answered, so no cell has been drawn");
  assertEquals(p.channel(), "connecting to the app\u2026", "the page must say it is waiting");

  // AND WHEN THE REQUEST FAILS IT SAYS THAT, in the failure's own words, with a retry it owns.
  app.up = false;
  app.why = "the app did not answer";
  release();
  await settle();
  // AND IT DOES NOT DRESS THE EMPTY GRID UP AS A BOARD: nothing has been read, and the sentence says so —
  // "the last position it read" is a claim this page cannot make yet, and making it is the defect.
  assertEquals(
    p.channel(),
    "the app is not answering (the app did not answer) \u2014 retrying in 1s. " +
      "Nothing has been read yet, so the board below is empty because this page never reached the app.",
  );
  assertEquals(p.clock.nextIn(), 1000, "and a retry is waiting, without anybody pressing anything");
  // THE LADDER IS THE PAGE'S OWN and it backs off: a page that hammered loomd would be somebody else's
  // outage. The words count the pending delay, so what a person reads is when it will try again.
  p.clock.tick(1000);
  await settle();
  assertStringIncludes(p.channel(), "retrying in 2s");
  assertEquals(p.clock.nextIn(), 2000);
});

Deno.test("the page: a 503 is NOT ANSWERING — loomd's own sentence, and a retry of this page's own", async () => {
  const p = await runPage();
  app.status = 503;
  app.say = "no player is connected to this app";
  release();
  await settle();
  // THE 503'S REASON IS PASSED THROUGH, not replaced by this page's guess — that sentence names the actual
  // cause, and "the app did not answer" does not.
  assertStringIncludes(p.channel(), "(no player is connected to this app)");
  assertStringIncludes(p.channel(), "the app is not answering", "a 503 is the RETRYABLE half");
  // AND THE RETRY IS THE PROOF IT IS NOT TERMINAL: something is scheduled, and something was asked for.
  assertEquals(p.clock.nextIn(), 1000, "a 503 is a channel to retry, so a retry is waiting");
});

Deno.test("the page: a 404 is the app being OVER — said once, and no retry that cannot land", async () => {
  const p = await runPage();
  await p.connect();
  p.click("B2");
  await settle();
  const drawn = p.cells();

  // THE APP IS STOPPED (`stopWorker`, a crash, the session ending): loomd holds no registration, so the next
  // request is answered `404 no such app` — and that failing request is the ONLY way a page with no socket
  // can ever hear of it. The panel's `changed` is what makes the page ask, exactly as it does for a live app.
  app.status = 404;
  await p.changed();
  assertEquals(
    p.channel(),
    "the app is over (its server is gone). Nothing is listening; start it again and reload this page.",
    "a 404 says the app is OVER, and names the one move that helps",
  );
  assertEquals(p.clock.nextIn(), null, "an app that is over is not a channel to retry");
  assertEquals(p.cells(), drawn, "and the last position read stays readable under it");

  // AND IT STOPS ASKING: a terminal state that kept re-asking would hammer a route that answers 404 for ever,
  // which is exactly what the page did before the status was read at all.
  const askedFor = p.askedFor().length;
  await p.changed();
  p.clock.tick(15000);
  await settle();
  assertEquals(p.askedFor().length, askedFor, "nothing is asked of an app that is over");
});

Deno.test("the page: the board draws from the state, and the whole grid comes from that one answer", async () => {
  const p = await runPage();
  await p.connect();
  assertEquals(p.channel(), "", "an app that answers is silent: the board speaks for itself");
  assertEquals(p.cells(), ["", "", "", "", "", "", "", "", ""], "nine squares, all empty");
  assertEquals(p.columns(), "3", "the grid is the state's size, and the CSS owns the geometry");
  assertEquals(p.verdict(), "your move");
  assertEquals(p.note(), "");
  assertEquals(p.square("A1")?.disabled, false, "an empty square is one a person can press");
  // AND RELOADING IS FREE: `hello` is answered from memory, so the first read never wakes anyone.
  assertEquals(app.decisions, 0, "the page's first read must not cost a turn boundary");
});

Deno.test("the page: a click draws the stone at once, and costs exactly ONE turn boundary", async () => {
  const p = await runPage();
  await p.connect();
  // THE AGENT'S QUESTION IS HELD, so what is on the screen is the human's own stone and nothing else: this is
  // the claim that a model's speed cannot be in the path of a person's click.
  app.holdEvent = "opponent";
  p.click("B2");
  await settle();

  assertEquals(p.cells()[4], "X", "B2 is index 4, drawn from the rules' own state");
  assertEquals(p.verdict(), "thinking\u2026", "and NOW the page says what it is waiting for");
  assertEquals(p.note(), "", "nothing went wrong: a note here would be a bug");
  assertEquals(p.square("A1")?.disabled, true, "it is the agent's turn, so no square is pressable");

  // THE SEQUENCE IS THE TWO-EVENT ONE, and the answer to `play` came back BEFORE the question was asked:
  // `play` is mechanical and `opponent` is the decision.
  assertEquals(p.askedFor(), ["hello", "play", "opponent"]);

  // THE DECISION'S ANSWER IS `ack` — taken, nothing to add — and it draws nothing: the state already says
  // "thinking…" and the move arrives as a re-read.
  app.holdEvent = "";
  release();
  await settle();
  assertEquals(p.cells()[4], "X", "the ack changed nothing on the board");
  assertEquals(p.note(), "", "and said nothing: there is nothing wrong to report");
  assertEquals(app.decisions, 1, "one click is one turn boundary, and it is the opponent's move");
});

Deno.test("the page: the opponent's move appears, and it arrives as a re-read", async () => {
  const p = await runPage();
  await p.connect();
  p.click("B2");
  await settle();
  // THE AGENT ANSWERS, the app pushes, and the panel says one thing: a change. Nothing is handed to the page.
  p.agentMove("C1");
  await p.changed();

  assertEquals(
    p.cells()[2],
    "O",
    "the agent's stone is on the board, from a state and nothing else",
  );
  assertEquals(p.cells()[4], "X", "and the human's is still there");
  assertEquals(p.verdict(), "your move");
  assertEquals(
    p.asked(),
    "the agent has been asked 1\u00d7",
    "the rules' own count, from the state",
  );
  assertEquals(p.askedFor().at(-1), "hello", "the change was a RE-READ, not a frame");
  assertEquals(app.decisions, 1, "the agent's own move wakes nobody: it was already asked");
});

Deno.test("the page: an agent's ILLEGAL move is the TOOL'S error, and this page is never told", async () => {
  const p = await runPage();
  await p.connect();
  p.click("B2");
  await settle();

  // THE AGENT PLAYS A SQUARE IT CANNOT HAVE. The refusal is the `move` TOOL'S error, returned to the agent
  // inside the call it made; nothing is pushed, no state changes, and this page — which asked once and is
  // waiting — hears nothing at all. The brief that promised a refusal frame was the lie card
  // t20261024-055432-1aeb exists to fix; a page that re-asked on it would spend a turn boundary per bad
  // move, and the agent is already correcting itself in its own turn. MUTANT: a tool error that also
  // pushed a frame shows up here as a re-read carrying a note.
  p.agentMove("B2");
  await p.changed();
  assertEquals(
    p.cells().filter((c) => c === "O"),
    [],
    "an illegal stone must never reach the board",
  );
  assertEquals(p.cells()[4], "X", "the position is exactly what it was");
  assertEquals(
    p.note(),
    "",
    "the page is not told: the refusal went back to the agent that made the call",
  );
  assertEquals(app.decisions, 1, "an error result is a return value, not a notification");
  assertEquals(p.askedFor().at(-1), "hello", "and no second question was spent on it");

  // THE GUARD THE PAGE STILL HOLDS is for an answer accepted WITHOUT the turn moving — a rules bug, never a
  // bad move, since a refused tool call changes no state. There is no door to it through the tool, so the
  // test makes the shape directly: the state's own count moves, the turn does not. Bounded: two silent
  // retries, then the page stops and says who is stuck — an unbounded loop would spend a turn boundary per
  // attempt for as long as the bug kept producing answers.
  app.state = { ...app.state, asked: app.state.asked + 1 };
  await p.changed();
  assertEquals(p.note(), "the agent's move was refused \u2014 asking again");
  assertEquals(p.askedFor().at(-1), "opponent", "and THAT is a reason to ask again");
  for (let i = 0; i < 2; i++) {
    app.state = { ...app.state, asked: app.state.asked + 1 };
    await p.changed();
  }
  assertEquals(
    p.note(),
    "the agent's moves are being refused \u2014 3 in a row. Start a new game.",
  );
  // A RE-READ IS NOT AN ASK: the state still has to be read (anything could have changed), and what must not
  // happen is another question to the agent. Both shapes are checked, because they fail differently — a
  // further bump (a fourth "refusal") and a change that is not the agent's answer at all, which is a
  // "changed" the panel sends for its own reasons.
  const asks = p.askedFor().filter((e) => e === "opponent").length;
  await p.changed();
  assertEquals(
    p.askedFor().filter((e) => e === "opponent").length,
    asks,
    "a change that is not the agent's answer must not re-ask a page that has given up",
  );
  app.state = { ...app.state, asked: app.state.asked + 1 };
  await p.changed();
  assertEquals(
    p.askedFor().filter((e) => e === "opponent").length,
    asks,
    "a page that has given up asks nothing more",
  );
  assertEquals(p.cells()[4], "X", "and the board is still the position the rules hold");

  // A NEW GAME IS THE WAY OUT, and it is arithmetic: nobody has to approve an empty board.
  p.button("new");
  await settle();
  assertEquals(p.cells(), ["", "", "", "", "", "", "", "", ""], "the board is empty again");
  assertEquals(p.note(), "", "and the page stopped complaining");
});

Deno.test("the page: a refusal is shown WITH its reason, and it never reaches the board", async () => {
  const p = await runPage();
  await p.connect();
  // TWO PRESSES IN THE SAME TICK — an impatient double tap, which is the one race a person really produces:
  // both requests are out before the first answer is drawn, so the second one is a move the rules must refuse.
  p.press("B2");
  p.press("B2");
  await settle();
  assertEquals(
    p.cells().filter((c) => c === "X").length,
    1,
    "one stone, whatever was pressed twice",
  );
  // THE REASON IS THE RULES' OWN SENTENCE, verbatim: the page has no copy of the rule to disagree with.
  assertStringIncludes(p.note(), "moves next, not X");
  assertEquals(app.decisions, 1, "a refusal wakes nobody: there is nothing to decide about it");
});

Deno.test("the page: a page that loses its app comes back on its own, and never looks like an empty board", async () => {
  const p = await runPage();
  await p.connect();
  p.click("B2");
  await settle();
  p.agentMove("C1");
  await p.changed();
  const drawn = p.cells();

  // THE APP GOES AWAY. Nothing pushes that at this page — an app has no socket — so it finds out when it
  // asks, which is what the panel's "changed" makes it do.
  app.up = false;
  app.why = "Failed to fetch";
  await p.changed();
  assertStringIncludes(p.channel(), "the app is not answering (Failed to fetch)");
  assertEquals(p.cells(), drawn, "the last position read is still there, and still readable");

  // AND IT COMES BACK BY ITSELF: the ladder fires, the app answers, and the sentence goes.
  app.up = true;
  p.clock.tick(1000);
  await settle();
  assertEquals(p.channel(), "", "an app that answers is silent again");
  assertEquals(p.cells(), drawn, "with the position it never threw away");
});

Deno.test("the page: the app's own Quit ends the page, and a page that is over does not keep asking", async () => {
  const p = await runPage();
  await p.connect();
  p.button("quit");
  await settle();
  assertEquals(
    p.channel(),
    "the app is over (the Quit button). Nothing is listening; start it again and reload this page.",
  );
  const askedFor = p.askedFor().length;
  await p.changed();
  assertEquals(p.askedFor().length, askedFor, "an app that is over is not a channel to retry");
  assertEquals(p.clock.nextIn(), null, "and nothing is left waiting to retry");
});

Deno.test("the page: a new game with the agent first asks it, and nobody presses anything after that", async () => {
  const p = await runPage();
  await p.connect();
  const before = app.decisions;
  p.button("new-agent");
  await settle();
  assertEquals(p.verdict(), "thinking\u2026", "the agent has X and opens, so the page says so");
  assertEquals(p.askedFor().at(-1), "opponent", "and the state it drew is what asked");
  assertEquals(app.decisions, before + 1, "one decision, for the one thing no rule can decide");

  // THE AGENT HOLDS X — X always opens — so the stone that appears is X's, drawn from a state.
  p.agentMove("A1");
  await p.changed();
  assertEquals(p.cells()[0], "X", "the agent's stone is where it played");
  assertEquals(p.verdict(), "your move");
});

// ── the last read, kept (the page contract, rule 8; card t20261025-051703-9964) ───────────────────────
//
// An empty grid is exactly what a game nobody has started looks like, so a reload used to be a page that
// could not say whether it had lost the position or never had one. Pinned here: the last position is
// painted before any answer, the paint asks for NO MOVE (a painted position is a picture, not a turn), a
// failed read leaves it standing, and another session's page paints nothing.

Deno.test("ttt page: a reload paints the last position BEFORE any answer, and asks nothing of the agent", async () => {
  const first = await runPage();
  await first.connect();
  first.click("B2");
  await settle();
  assertEquals(first.cells()[4], "X", "the human's stone, drawn from the read");
  assertEquals(
    first.store.keys(),
    ["app:w:ttt:read"],
    "ONE key, and it names this app and this session",
  );

  // THE SAME BROWSER, A NEW DOCUMENT — and the app behind it is a FRESH GAME, so an X in the middle can
  // only have come out of storage.
  const again = await runPage(first.store);
  assertEquals(again.cells()[4], "X", "mutant: a page that paints an EMPTY grid first");
  assertEquals(
    again.askedFor().at(-1),
    "hello",
    "the paint asked for no move: a painted position is a picture, and whose turn it is is the app's fact",
  );

  // THE READ SETTLES IT, and the note goes back to what a read says.
  await again.connect();
  assertEquals(again.cells()[4], "", "the fresh game's empty board, from the read");
  assertEquals(again.note(), "", "a read that answered is not described as an old one");

  // AND A FAILED READ NEVER EMPTIES THE SCREEN: the failure is said in the CHANNEL, which is where this
  // page says it, and the sentence names what is still on the board.
  app.state = newGame(3, 3, "X");
  await again.changed();
  app.up = false;
  await again.changed();
  assertStringIncludes(again.channel(), "the app is not answering");
  assertStringIncludes(again.channel(), "The board below is the last position it read.");
  assertEquals(again.note(), "", "and the note is not doing the channel's job");
});

Deno.test("ttt page: the kept position is ONE KEY PER APP AND SESSION — another session paints nothing", async () => {
  const mine = await runPage();
  await mine.connect();
  mine.click("A1");
  await settle();
  // A DIFFERENT SESSION, THE SAME BROWSER: one origin, one `localStorage`, a different ADDRESS — which is
  // the only thing that makes them different, and therefore the only thing the key may be made of.
  const theirs = await runPage(mine.store, "/a/w2/app/ttt/");
  assertEquals(
    theirs.cells().every((c) => c === ""),
    true,
    "mutant: a storage key shared between two sessions",
  );
  await theirs.connect();
  assertEquals(theirs.store.keys().sort(), ["app:w2:ttt:read", "app:w:ttt:read"]);
  assertEquals(
    mine.store.raw("app:w:ttt:read")?.includes("X"),
    true,
    "the first session's read is untouched",
  );
});
