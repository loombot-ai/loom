// THE TASK BOARD PAGE (loom/library/task-board/), in two halves, each with one claim that matters.
//
//   * `rules.ts` READS, and every event it answers is MECHANICAL. The assertion worth copying is the one
//     tests/app_ttt_test.ts makes about its own app: across every event a page can send, NOT ONE comes
//     back as a decision. That is what stops a click, a page turn or a search costing a turn boundary —
//     and with no rules module at all every event is REFUSED rather than handed to the agent, so a read
//     that lived in the page's JavaScript would leave the page dead instead.
//   * `page/app.js` DRAWS, and "open and claimed are expanded, the rest are one click away" is a claim
//     the page makes about itself, so it is asserted by running app.js against a fake DOM — the same rig
//     tests/app_viewer_edit_test.ts uses for the viewer, and for the same reason: the alternative is
//     believing a screenshot.
//     page, and the page's own click folding it back — and the third place it appears is `state()`.
//   * AND THAT ONE FACT HAS AN ADDRESS, which is a VIEW of it and not a second copy: `?id=<card>` (or
//     `#<card>`) names the card a page should open, every change of the selection is written back, and
//     Back/Forward are followed. The tests below pin both directions, and — measured in a real frame —
//     the one thing this page may NOT do about an address: assign to `location`, which navigates and takes
//     the board with it.
//
// READ THE BOARD, not the page, is the design (the record's own words): one parser, no second
// implementation. `rules.ts` imports `tasks.ts`, and the page has no path, no fetch and no parser at all
// — which is why the search below is only ever arithmetic over what it was handed, and why this file
// asserts that a keystroke SENDS NOTHING.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { claim, create } from "../loom/library/task-board/tasks.ts";
// FIRST, FOR ITS SIDE EFFECT, and that is the whole reason it is a separate module: it puts the fixture
// board on THIS process's argv before `rules.ts` is evaluated, which is the one moment the rules read
// `--board` (see the module's own header). The rule the tests below lean on is unchanged — `event()` folds
// against the process's board — the board is just finally one a test owns.
import { CARD } from "./fixtures/board_page_board.ts";
import {
  action,
  boardFrame,
  type BoardState,
  event,
  type Frame,
  initial,
  remember,
} from "../loom/library/task-board/rules.ts";

const WHY = "two agents started the same task because nothing owned it.";

// ── the rules: reading is mechanical, always ─────────────────────────────────────────────────────────

Deno.test("board rules: EVERY event a page can send is answered here — not one of them is a decision", () => {
  // `null` (or nothing) is how a rule asks the AGENT — app_mcp.ts writes a notification and wakes a
  // model for it. This app must never do that, whatever arrives on the socket, including a name this
  // app does not implement: an unknown event is answered to the PAGE, not put to the agent.
  for (
    const name of [
      "ready",
      "reload",
      "refresh",
      "showing",
      "close",
      "hello",
      "claim",
      "update",
      "",
      "move",
    ]
  ) {
    const out = event(name);
    assert(
      out !== null && out !== undefined,
      "event " + JSON.stringify(name) + " would wake the agent",
    );
    assert(!(out instanceof Promise), "event " + JSON.stringify(name) + " answered with a promise");
  }
});

Deno.test("board rules: `ready` answers with EVERY record, full, read through tasks.ts", async () => {
  const dir = await Deno.makeTempDir({ prefix: "board-page-" });
  try {
    const first = await create({
      dir,
      title: "The claim test fails one run in eight",
      why: WHY,
      acceptance: ["it fails before the fix and passes after it"],
      tags: "release:one",
    });
    await create({
      dir,
      title: "Second",
      why: WHY,
      acceptance: ["b"],
      links: ["loom/library/task-board/tasks.ts"],
      tags: ["page", "release:one"],
    });
    const taken = await claim(first.id, { dir, owner: "agent-a", worktree: "w1" });

    const frame = boardFrame(dir);
    assertEquals(frame.error, undefined, "a board that reads is not an error");
    assertEquals(frame.board, dir, "the frame says WHICH board it read");
    assert(frame.at.endsWith("Z"), "and when: " + frame.at);
    const records = frame.records as Array<Record<string, unknown>>;
    assertEquals(records.length, 2);
    const one = records.find((r) => r.id === first.id) as Record<string, unknown>;
    // FULL records, which is the point of the frame: the page searches the BODY and draws its detail
    // from this one read, so a click is arithmetic and never a second round trip.
    assertEquals(one.state, "claimed", "the state is the FOLDER the record was read from");
    assertEquals(one.owner, "agent-a");
    assertEquals(one.worktree, "w1");
    assertEquals(one.why, WHY);
    assertEquals(one.acceptance, ["it fails before the fix and passes after it"]);
    assertEquals(one.tags, ["release:one"]);
    assertEquals(one.path, taken.path);
    assertEquals((records.find((r) => r.id === taken.id) as Record<string, unknown>).tags, [
      "release:one",
    ]);
    // AND NOTHING WAS WRITTEN: a read is a read, so the record on disk is still the record, with the
    // tag written the way a tag is written.
    assertStringIncludes(await Deno.readTextFile(taken.path), '  - "release:one"');
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("board rules: a board nobody wrote to is EMPTY; an unreadable one is REPORTED, not thrown", async () => {
  const dir = await Deno.makeTempDir({ prefix: "board-page-" });
  try {
    const empty = boardFrame(dir);
    assertEquals(empty.records, [], "a board nobody wrote to is empty, not an error");
    assertEquals(empty.error, undefined);

    await Deno.mkdir(dir + "/open", { recursive: true });
    await Deno.writeTextFile(
      dir + "/open/not-a-record.md",
      "this file has no front matter at all\n",
    );
    const bad = boardFrame(dir);
    assertEquals(bad.records, []);
    assertStringIncludes(String(bad.error), "not-a-record.md", "the frame names the file");
    // A THROW IS NOT THE ANSWER EITHER: the server would turn it into "the app rules threw", which tells
    // a reader nothing about which record is wrong. And whatever is on disk, the event still ANSWERS the
    // page — it folds against the board THIS PROCESS was pointed at, which is the fixture board
    // `board_page_board.ts` put on argv before `rules.ts` was evaluated.
    const answer = event("ready") as {
      actions: Array<{ action: string; data: { records: unknown[]; error?: string } }>;
    };
    assertEquals(answer.actions.length, 1);
    assertEquals(answer.actions[0].action, "board");
    assertEquals(answer.actions[0].data.error, undefined);
    // ONE RECORD, the fixture's own, read through the rules: the board this process was pointed at is not
    // this repository's any more, and a frame is still a frame.
    assertEquals(
      answer.actions[0].data.records.length,
      1,
      "the fixture board's one record, read through the rules",
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("board rules: Close ends the app, and a name this app does not implement is refused to the PAGE", () => {
  assertEquals(event("close"), { close: "the Close button" });
  const out = event("make-a-sandwich") as {
    actions: Array<{ action: string; data: Record<string, unknown> }>;
  };
  assertEquals(out.actions.length, 1);
  assertEquals(out.actions[0].action, "error");
  assertStringIncludes(String(out.actions[0].data.reason), "make-a-sandwich");
  assertStringIncludes(String(out.actions[0].data.reason), "writes no record");
});

Deno.test("board rules: a SELECTION is state — `ready` hands it back, and that is how a LATE page syncs", async () => {
  const dir = await Deno.makeTempDir({ prefix: "board-page-" });
  try {
    const first = await create({ dir, title: "One", why: WHY, acceptance: ["a"] });
    const second = await create({ dir, title: "Two", why: WHY, acceptance: ["b"] });
    // ONE: THE AGENT POINTS THE PAGE AT A TASK. `send({action: "select"})` reaches whoever is connected at
    // that instant — and THIS half is what makes it stick, because an action is never replayed.
    const pointed = remember(second.id, initial, dir);
    assertEquals(pointed.showing, second.id);
    // TWO: A PAGE THAT CONNECTS LATE (or reloads, or comes back to the panel) asks, and the selection is
    // IN THE SAME FRAME as the records. That one field is the whole of the sync. (`event()` folds against
    // the PROCESS's `--board`, which a test is not handed as a flag — it owns it by putting the FIXTURE on
    // argv first, so the id below is a card this test created. What is under test is that the frame carries
    // what the app remembers.)
    const own = CARD.id;
    const frame = event("ready", {}, { showing: own }) as {
      actions: Array<{ action: string; data: Frame }>;
    };
    assertEquals(frame.actions.length, 1);
    assertEquals(frame.actions[0].action, "board");
    assertEquals(frame.actions[0].data.showing, own);
    assertEquals(
      (frame.actions[0].data.records as unknown[]).length,
      1,
      "the fixture board's one record, read through the rules",
    );
    // ...AND THE AGENT'S OWN DIRECTION ARRIVES AT THE SAME PLACE. `send({action: "select"})` folds through
    // `action()`, which is the real wiring `remember` above stands in for — and it is what an app has
    // INSTEAD of a tool of its own for this, so the tool surface stays send/state/publish.
    const viaSend = action("select", { id: own }, initial) as { state: BoardState };
    assertEquals(viaSend.state.showing, own);
    // THREE: THE HUMAN'S OWN CLICK, the other direction — the page says what it is looking at, a rule
    // folds it, and no turn is spent anywhere in that path.
    assertEquals(remember(first.id, pointed, dir).showing, first.id);
    assertEquals(remember(null, pointed, dir).showing, null, "back to the list is a choice too");
    // ...AND THE RULE THAT FOLDS IT SENDS NOTHING, which is a DECISION and not an omission
    // (t20261009-193432-d5f1): `app_mcp.ts` delivers a rule's actions to EVERY browser, so an action
    // here would move a second tab — or another device — to the task a reader in THIS page clicked. A
    // click is that reader's; `state` is what every page syncs to. Adding `actions` to this answer is the
    // flip, and this assertion is what would go red; the argument is in rules.ts and SKILL.md.
    assertEquals(event("showing", { id: own }, pointed), { state: { showing: own } });
    // FOUR: AN ID THAT IS NOT ON THE BOARD IS NOT REMEMBERED. The page would say "no task", and the next
    // page to connect would be pointed at that nothing all over again.
    assertEquals(
      remember("t-not-a-card", pointed, dir).showing,
      null,
      "the agent's word is checked",
    );
    assertEquals(
      event("showing", { id: "t-not-a-card" }, pointed),
      { state: { showing: null } },
      "and so is the page's",
    );
    // AND NOTHING HERE IS A DECISION: both events answer the page from a rule, and neither is a promise.
    for (const out of [event("showing", { id: own }, pointed), event("ready", {}, pointed)]) {
      assert(out !== null && out !== undefined && !(out instanceof Promise));
    }
    // The board was never written to: the selection lives in the app's OWN state, which app_mcp keeps
    // under TMPDIR — `board/` still holds exactly the two records created above, and the frame this
    // module hands a page still says nothing is showing until something is told to it.
    assertEquals(boardFrame(dir).records.length, 2);
    assertEquals(boardFrame(dir).showing, null);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

// ── the page, against a fake DOM ─────────────────────────────────────────────────────────────────────

/** One node of the fake DOM: exactly what page/app.js touches, and nothing else. */
interface El {
  tag: string;
  children: El[];
  className: string;
  hidden: boolean;
  open: boolean;
  tabIndex: number;
  value: string;
  href: string;
  title: string;
  attrs: Record<string, string>;
  listeners: Record<string, Array<(e: { target?: El }) => void>>;
  classList: {
    add(c: string): void;
    remove(c: string): void;
    toggle(c: string, on?: boolean): void;
    contains(c: string): boolean;
  };
  textContent: string;
  innerHTML: string;
  append(...nodes: El[]): void;
  setAttribute(k: string, v: string): void;
  addEventListener(name: string, fn: (e: { target?: El }) => void): void;
  fire(name: string, e?: { target?: El }): void;
  /** This node and everything under it, which is how a test looks for a row or a group. */
  all(): El[];
  /** The text a reader would see: this node's own, then its children's, in order. */
  text(): string;
}

/**
 * WHAT A BROWSER WOULD SHOW OF THE HTML A FIELD WAS INJECTED AS, for a rig with no parser in it: tags
 * dropped, and the entities `render.ts` writes turned back into the characters they stand for. It is
 * good enough for `text()`, and it never has to be more: the HTML ITSELF is what the tests ABOUT the
 * rendering read.
 */
function deTagged(markup: string): string {
  return markup
    .replace(/<[^>]*>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, String.fromCharCode(34))
    .replace(/&amp;/g, "&");
}

function fakeEl(tag: string): El {
  const classes = new Set<string>();
  let text = "";
  let html = "";
  const el = {
    tag,
    children: [] as El[],
    className: "",
    hidden: false,
    open: false,
    tabIndex: -1,
    value: "",
    href: "",
    title: "",
    attrs: {} as Record<string, string>,
    listeners: {} as Record<string, Array<(e: { target?: El }) => void>>,
    classList: {
      add: (c: string) => void classes.add(c),
      remove: (c: string) => void classes.delete(c),
      toggle: (c: string, on?: boolean) =>
        void ((on ?? !classes.has(c)) ? classes.add(c) : classes.delete(c)),
      contains: (c: string) => classes.has(c),
    },
    append: (...nodes: El[]) => void el.children.push(...nodes),
    setAttribute: (k: string, v: string) => void (el.attrs[k] = v),
    addEventListener: (name: string, fn: (e: { target?: El }) => void) =>
      void ((el.listeners[name] ??= []).push(fn)),
    fire: (name: string, e?: { target?: El }) => {
      for (const fn of el.listeners[name] ?? []) fn(e ?? {});
    },
    all: (): El[] => [el as unknown as El, ...el.children.flatMap((c) => c.all())],
    text: (): string => text + el.children.map((c) => c.text()).join(""),
  };
  Object.defineProperty(el, "textContent", {
    get: () => text,
    // SETTING IT CLEARS THE CHILDREN, as a browser does — the page relies on that to empty a container.
    set: (v: string) => {
      text = v;
      el.children = [];
    },
  });
  // `innerHTML`: THE PAGE INJECTS THE HTML `rules.ts` RENDERED, and a rig that dropped it on the floor
  // would make a rendered card look EMPTY — a test would assert nothing about it and pass. So the setter
  // keeps the markup (that is what a test reads to see a `**bold**` arrive as a `<strong>`), and it puts
  // the DE-TAGGED text where a browser puts a descendant's text, so `text()` still means what a reader
  // sees on screen.
  Object.defineProperty(el, "innerHTML", {
    get: () => html,
    set: (v: string) => {
      html = v;
      text = deTagged(v);
      el.children = [];
    },
  });
  return el as unknown as El;
}

class FakeSocket {
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  sent: Array<{ event: string; data: Record<string, unknown> }> = [];
  constructor(public url: string) {
    socket = this;
  }
  send(s: string): void {
    this.sent.push(JSON.parse(s));
  }
}
let socket: FakeSocket | null = null;

/** One record as `rules.ts` sends it — the synthetic board the page below is drawn from. */
function rec(over: Record<string, unknown>): Record<string, unknown> {
  return Object.assign({
    id: "t20261005-010000-aaaa",
    title: "A task",
    state: "open",
    owner: "",
    worktree: "",
    created: "2026-10-05T01:00:00.000Z",
    updated: "2026-10-05T02:00:00.000Z",
    tags: [],
    links: [],
    notes: [],
    why: "why it exists",
    acceptance: ["it works"],
    source: { who: "the person who asked", words: "put it on the board" },
    path: "/w/board/open/t20261005-010000-aaaa-a-task.md",
  }, over);
}

const BOARD = [
  rec({}),
  rec({
    id: "t20261005-010000-bbbb",
    title: "Searchable by its BODY alone",
    tags: ["release:one", "page"],
    why: "the word zanzibar appears only in this paragraph",
    acceptance: ["and here: zanzibar twice"],
  }),
  rec({
    id: "t20261005-010000-cccc",
    title: "Taken",
    state: "claimed",
    owner: "agent-a",
    worktree: "board-page",
    // THREE KINDS OF VALUE IN ONE LIST, which is what the page has to tell apart: a URL, a scheme nobody
    // should run, a path into the repo, a task id THIS board holds, and a task id it does not.
    links: [
      "https://example.com/spec",
      "javascript:alert(1)",
      "loom/library/task-board/tasks.ts",
      "t20261005-010000-aaaa",
      "t20261009-000000-dead",
    ],
  }),
  rec({ id: "t20261005-010000-dddd", title: "Finished", state: "done" }),
  rec({ id: "t20261005-010000-eeee", title: "Set down", state: "deferred" }),
  rec({ id: "t20261005-010000-ffff", title: "Dropped", state: "dropped" }),
];

/**
 * THE ADDRESS A PAGE IS AT, and the writes it may make to it — RECORDED AND APPLIED, because the page reads
 * its own address back (`location.search`), so a rig that only counted the calls would let a page that
 * writes the WRONG url pass.
 *
 * `?id=<card>` or `#<card>` is where a page starts. `location.href = …` and `location.search = …` are the
 * ASSIGNMENTS that NAVIGATE rather than write an address, so they are recorded as navigations and change
 * nothing — measured in a real frame, they reload the document and take the board with it. `location.hash =
 * "#<card>"` is the one assignment that is still a write: measured, it is a same-document navigation.
 */
function fakeAddress(at: string, onNavigate: () => void) {
  let search = "";
  let hash = "";
  const navigations: string[] = [];
  const calls: { how: string; url: string }[] = [];
  /** A same-document write, resolved against this page's own path exactly as a browser resolves one. */
  const apply = (url: string) => {
    const u = new URL(url, "http://127.0.0.1:9/a/w1/app/board/");
    search = u.search;
    hash = u.hash;
  };
  const set = (to: string) => {
    if (to.startsWith("?")) {
      apply(to);
      hash = "";
    } else if (to.startsWith("#")) {
      search = "";
      hash = to;
    } else {
      search = "";
      hash = "";
    }
  };
  const location = {
    protocol: "http:",
    host: "127.0.0.1:9",
    pathname: "/a/w1/app/board/",
    get search() {
      return search;
    },
    get hash() {
      return hash;
    },
    get href() {
      return "http://127.0.0.1:9/a/w1/app/board/" + search + hash;
    },
    set href(url: string) {
      navigations.push("location.href = " + url);
    },
    set search(url: string) {
      navigations.push("location.search = " + url);
    },
    set hash(h: string) {
      set(h);
    },
    reload: () => {
      navigations.push("location.reload()");
      onNavigate();
    },
  };
  set(at);
  const history = {
    pushState: (_state: unknown, _title: string, url: string) => {
      calls.push({ how: "pushState", url });
      apply(url);
    },
    replaceState: (_state: unknown, _title: string, url: string) => {
      calls.push({ how: "replaceState", url });
      apply(url);
    },
  };
  return {
    location,
    history,
    calls,
    navigations,
    set,
    /** Where the address is now, in the one form the page and a test both mean. */
    at: () => location.pathname + search + hash,
  };
}

/** RUN `page/app.js` against the fake DOM and hand back the one socket it opened, plus its elements. */
async function runPage(address = "") {
  const els = new Map<string, El>();
  const byId = (id: string): El => {
    if (!els.has(id)) els.set(id, fakeEl("#" + id));
    return els.get(id) as El;
  };
  // THE BODY GOES IN THE SAME MAP as everything else, or a test that asks for it by name gets a second,
  // empty node and asserts nothing about the page.
  const body = fakeEl("body");
  els.set("body", body);
  const document = {
    getElementById: byId,
    body,
    createElement: (tag: string) => fakeEl("<" + tag + ">"),
    createTextNode: (t: string) => {
      const n = fakeEl("#text");
      n.textContent = t;
      return n;
    },
  };
  let reloads = 0;
  const addr = fakeAddress(address, () => void reloads++);
  // THE PAGE'S OWN LISTENERS: `popstate` is how it learns that the human moved, and nothing in a fake DOM
  // would ever fire one, so the rig has to be able to.
  const listeners: Record<string, () => void> = {};
  socket = null;
  const src = await Deno.readTextFile(LIB + "page/app.js");
  new Function("document", "location", "history", "WebSocket", "globalThis", src)(
    document,
    addr.location,
    addr.history,
    FakeSocket,
    {
      loomApp: { token: "page-token" },
      addEventListener: (name: string, fn: () => void) => void (listeners[name] = fn),
    },
  );
  const ws = socket as unknown as FakeSocket;
  const head = () => els.get("head");
  return {
    els: byId,
    ws,
    reloads: () => reloads,
    /** Where the address is, and every write the page has made to it. */
    address: addr,
    at: addr.at,
    /** EVERYTHING the page did that would NAVIGATE this frame instead of writing its address. */
    navigations: () => addr.navigations,
    /** The human pressed Back or Forward: the address moves, and the frame's own `popstate` says so. */
    go(to: string) {
      addr.set(to);
      listeners.popstate?.();
    },
    /**
     * The socket a browser would have opened, with `ready` already sent as a real page does.
     *
     * `showing` is in EVERY frame rules.ts sends, and `over` is how a test says the app remembers a task:
     * that field is the whole of how a page which connects LATE — or reloads, or comes back to the panel —
     * opens what the app remembers, because the action that selected it was never replayed to this page.
     */
    connect(over: Record<string, unknown> = {}) {
      ws.onopen?.();
      ws.onmessage?.({
        data: JSON.stringify({
          action: "board",
          data: {
            board: "board",
            at: "2026-10-05T03:00:00.000Z",
            records: BOARD,
            showing: null,
            ...over,
          },
        }),
      });
    },
    /** A board the rules could not read at all. */
    fail(reason: string) {
      ws.onopen?.();
      ws.onmessage?.({
        data: JSON.stringify({
          action: "board",
          data: {
            board: "board",
            at: "2026-10-05T03:00:00.000Z",
            records: [],
            showing: null,
            error: reason,
          },
        }),
      });
    },
    groups: () => (els.get("list") as El).all().filter((n) => n.tag === "<details>"),
    rows: () => (els.get("list") as El).all().filter((n) => n.className === "row"),
    /** The state name a group's summary prints first, e.g. "done" out of "done (3)". */
    groupState: (g: El) => g.children[0].text().trim().split(" ")[0],
    type: (text: string) => {
      const q = byId("q");
      q.value = text;
      q.fire("input", { target: q });
    },
    head,
  };
}

const LIB = new URL("../loom/library/task-board/", import.meta.url).pathname;

Deno.test("board page: `ready` is the FIRST thing it sends, and a click reports ONE fact — the selection", async () => {
  const p = await runPage();
  assertEquals(p.ws.url, "ws://127.0.0.1:9/a/w1/app/board/ws?cred=page-token");
  assertEquals(
    p.ws.sent.length,
    0,
    "nothing is sent before the socket is open — loomd holds no app state to hand it",
  );
  p.connect();
  assertEquals(p.ws.sent, [{ event: "ready", data: {} }]);
  // The board itself is drawn from the frame the rules sent...
  assertEquals(p.rows().length, BOARD.length);
  // ...and READING a record is arithmetic: the click below opens a detail, and the ONE thing it sends is
  // which task the human is looking at. That fact belongs to the APP — it is what a page that connects
  // later is handed — so it is an event like `refresh` is: one rule, about a millisecond, no turn.
  p.rows()[0].fire("click");
  assertEquals(p.els("detail").hidden, false);
  assertEquals(p.ws.sent[1], { event: "showing", data: { id: BOARD[0].id } });
  assertEquals(p.ws.sent.length, 2, "one event, and it is the selection — not a turn");
});

Deno.test("board page: grouped by state, ONLY open and claimed expanded, and the rest one click away", async () => {
  const p = await runPage();
  p.connect();
  const groups = p.groups();
  assertEquals(groups.map(p.groupState), ["open", "claimed", "done", "deferred", "dropped"]);
  assertEquals(
    groups.filter((g) => g.open).map(p.groupState),
    ["open", "claimed"],
    "the states a reader is here for are the ones already open",
  );
  // The heading carries the count, and the closed groups are clickable — a `<details>`, so the browser
  // does the opening and this page has no code of its own in that path.
  assertEquals(groups[2].children[0].text(), "done (1)");
  assertEquals(groups[0].children[0].text(), "open (2)");

  // OPEN ONE BY HAND, and it SURVIVES a re-render: the page remembers the groups the human touched
  // rather than re-deciding every time somebody types.
  const done = groups[2];
  done.open = true;
  done.fire("toggle");
  p.type("zanzibar");
  p.type("");
  const again = p.groups().find((g) => p.groupState(g) === "done") as El;
  assertEquals(again.open, true, "the group the human opened stayed open");
  assertEquals(
    p.groups().filter((g) => g.open).map(p.groupState),
    ["open", "claimed", "done"],
    "and the groups nobody touched still follow the default",
  );
});

Deno.test("board page: search narrows the LIST and the headings, over title AND body", async () => {
  const p = await runPage();
  p.connect();
  const before = p.ws.sent.length;

  // A word that appears ONLY in the body (why and an acceptance criterion) finds the record: the search
  // is over title and body, which is what a board of 75 records needs.
  p.type("zanzibar");
  assertEquals(p.rows().length, 1);
  assertStringIncludes(p.rows()[0].text(), "Searchable by its BODY alone");
  // A GROUP WITH NO MATCH IS NOT DRAWN AT ALL, and the one that matches is forced open — a heading over
  // an empty list is noise while somebody is narrowing 75 records down.
  assertEquals(p.groups().map(p.groupState), ["open"]);
  assertEquals(p.groups()[0].open, true);
  assertStringIncludes(p.groups()[0].children[0].text(), "(1 of 2)");

  // EVERY WORD HAS TO APPEAR, so two words narrow rather than widen.
  p.type("zanzibar body");
  assertEquals(p.rows().length, 1);
  p.type("zanzibar nothinglikethis");
  assertEquals(p.rows().length, 0);
  assertStringIncludes(p.els("list").text(), "no record matches");

  p.type("");
  assertEquals(p.rows().length, BOARD.length);
  assertEquals(
    p.ws.sent.length,
    before,
    "searching sent NOTHING: it is arithmetic over the frame the rules sent, so a keystroke is not a turn",
  );
});

Deno.test("board page: the search finds a record by its ID — the short suffix and the whole id", async () => {
  const p = await runPage();
  p.connect();

  // A RECORD IS QUOTED BY ITS SHORT ID — "97d6", "589e" — which is the one thing a person or an agent
  // says to point at a card, and a filter over the title and the body alone cannot answer it. A
  // SUBSTRING of the id is enough: `bbbb` is the tail of t20261005-010000-bbbb and of nothing else here.
  p.type("bbbb");
  assertEquals(p.rows().length, 1);
  assertStringIncludes(p.rows()[0].text(), "Searchable by its BODY alone");
  // The id is folded with the rest, so case does not matter here either.
  p.type("BBBB");
  assertEquals(p.rows().length, 1, "a short id is found whatever case it is typed in");

  // AND THE WHOLE ID WORKS THE SAME WAY, which is the other half of the same substring claim.
  p.type("t20261005-010000-cccc");
  assertEquals(p.rows().length, 1);
  assertStringIncludes(p.rows()[0].text(), "Taken");

  // AN ID NOBODY HAS IS AN EMPTY RESULT, and the sentence left in the list names what was searched:
  // a hint that said only "its title or body" is what sent somebody looking for a card that was there.
  p.type("0000-dead");
  assertEquals(p.rows().length, 0);
  const said = p.els("list").text();
  assertStringIncludes(said, "no record matches");
  assertStringIncludes(said, "in any id, title or body", "the hint says the id is searched too");
});

Deno.test("board page: tags are visible on the ROW, and the detail is the whole brief", async () => {
  const p = await runPage();
  p.connect();
  const tagged = p.rows().find((r) => r.text().includes("Searchable by its BODY alone")) as El;
  for (const tag of ["release:one", "page"]) {
    assertStringIncludes(tagged.text(), tag, "a tag is on the row, without opening anything");
  }

  const taken = p.rows().find((r) => r.text().includes("Taken")) as El;
  taken.fire("click");
  const detail = p.els("detail");
  assertEquals(
    p.els("list").hidden,
    true,
    "the detail takes the place of the list, at every width",
  );
  const shown = detail.text();
  for (
    const want of [
      "Taken", // the title
      "claimed", // the state, as a pill
      "why it exists", // ## Why
      "it works", // the acceptance criterion
      "agent-a", // the owner
      "board-page", // their worktree
      "the person who asked", // source.who: where it came from
      "2026-10-05 02:00", // updated
      "/w/board/open/", // the file it lives in
    ]
  ) {
    assertStringIncludes(shown, want);
  }

  // NOT ONE LINK VALUE IS AN ANCHOR — not the URL, not the path, not the scheme. This page is served into
  // a SANDBOXED frame, and a click on an href navigates the FRAME ITSELF: measured in headless Chrome
  // 2026-10-09, relative and absolute http(s) alike, with target="_blank" opening nothing at all. Text
  // is also what keeps a scheme nobody should run from ever being one.
  const anchors = detail.all().filter((n) => n.tag === "<a>");
  assertEquals(anchors.length, 0, "an anchor here is a one-way trip out of the app");
  assertEquals(detail.all().some((n) => n.href !== ""), false, "nothing carries an href");
  const codes = detail.all().filter((n) => n.tag === "<code>");
  assertEquals(codes.map((c) => c.text()), [
    "https://example.com/spec",
    "javascript:alert(1)",
    "loom/library/task-board/tasks.ts",
  ]);

  // AND BACK TO THE LIST, which is the same arithmetic in reverse.
  p.els("back").fire("click");
  assertEquals(p.els("list").hidden, false);
  assertEquals(p.rows().length, BOARD.length);
  assertEquals(p.els("q").hidden, false, "back on the list, the search box is back");
  assertEquals(p.els("back").hidden, true, "and the way back is not");
});

Deno.test("board page: a task id in `links` opens that task here, and one the board does not hold is said", async () => {
  const p = await runPage();
  p.connect();
  const open = (title: string) =>
    (p.rows().find((r) => r.text().includes(title)) as El).fire("click");
  open("Taken");

  // A TASK ID IS A BUTTON AND NOT AN ANCHOR: there is no href in it for the sandbox to follow.
  const known = p.els("detail").all().find((n) =>
    n.tag === "<button>" && n.text() === "t20261005-010000-aaaa"
  ) as El;
  assertEquals(known.href, "", "a task id is not something to navigate to");
  const sent = p.ws.sent.length;
  known.fire("click");

  // AND IT OPENS THAT TASK: the same detail a click on its own row gives, the list behind it, nothing sent,
  // nothing navigated. This is the whole point of the exercise — the fix for a card id that used to load a
  // 404 into this frame and take the app with it.
  assertEquals(p.els("list").hidden, true);
  assertStringIncludes(p.els("detail").text(), "A task");
  assertEquals(p.ws.sent.length, sent, "opening a task reaches nobody");
  assertEquals(p.reloads(), 0, "and nothing navigated");

  // AN ID THE LAST READ DOES NOT HOLD IS SAID IN THE NOTE, and the view stays where it was — the same
  // answer `action: "select"` gives, because it is the same call.
  p.els("back").fire("click");
  open("Taken");
  const absent = p.els("detail").all().find((n) =>
    n.tag === "<button>" && n.text() === "t20261009-000000-dead"
  ) as El;
  assertEquals(p.els("note").classList.contains("bad"), false, "nothing is wrong before the click");
  absent.fire("click");
  assertStringIncludes(p.els("note").text(), "t20261009-000000-dead");
  assertEquals(p.els("note").classList.contains("bad"), true);
  assertStringIncludes(p.els("detail").text(), "Taken", "the detail is left where it was");
  assertEquals(p.reloads(), 0, "a click on an id that is not there navigates nothing either");
});

Deno.test("board page: the agent can point it at ONE task, and a task that is not there is said, not drawn", async () => {
  const p = await runPage();
  p.connect();
  const sentBefore = p.ws.sent.length;
  const want = BOARD[1];
  p.ws.onmessage?.({ data: JSON.stringify({ action: "select", data: { id: want.id } }) });
  assertEquals(p.els("detail").hidden, false, "the detail opens, as a click on the row would");
  assertEquals(p.els("list").hidden, true);
  assertStringIncludes(p.els("detail").text(), String(want.title));
  assertEquals(p.ws.sent.length, sentBefore, "being pointed at a task reaches nobody");

  // An id the board does not hold changes nothing on screen and says so.
  p.ws.onmessage?.({ data: JSON.stringify({ action: "select", data: { id: "t-nope" } }) });
  assertStringIncludes(p.els("detail").text(), String(want.title));
  assertStringIncludes(p.els("note").textContent, "t-nope");
});

Deno.test("board page: a page that connects LATE opens the task the app REMEMBERS, not the list", async () => {
  const p = await runPage();
  const want = BOARD[1];
  // The frame carries `showing`, and that is the whole of the sync: whatever selected this task was sent
  // BEFORE this page existed, and an action is never replayed to a page that was not there for it.
  p.connect({ showing: want.id });
  assertEquals(p.els("detail").hidden, false, "the detail is open from the frame, not by a click");
  assertEquals(p.els("list").hidden, true);
  assertStringIncludes(p.els("detail").text(), String(want.title));
  assertEquals(p.ws.sent.length, 1, "and nothing was asked of anybody: the frame already said it");
  // A remembered task the board no longer holds draws the LIST rather than an empty detail. Nothing is
  // said about it, because this page knows only what is in the frame — and the app's own remembering is
  // checked against the board at the moment it is told (rules.ts, `onTheBoard`).
  p.connect({ showing: "t-not-a-card" });
  assertEquals(p.els("detail").hidden, true);
  assertEquals(p.els("list").hidden, false);
});

Deno.test("board page: the human's own choice is REPORTED — a row, and the way back to the list", async () => {
  const p = await runPage();
  p.connect();
  const before = p.ws.sent.length;
  const want = BOARD[1];
  p.rows().find((row) => row.text().includes(String(want.title)))?.fire("click");
  assertStringIncludes(p.els("detail").text(), String(want.title));
  assertEquals(p.ws.sent[before], { event: "showing", data: { id: want.id } });
  // BACK TO THE LIST IS A CHOICE TOO: the app stops remembering the task, so the next page to connect is
  // handed the list the human is looking at rather than the task they left.
  p.els("back").fire("click");
  assertEquals(p.ws.sent[before + 1], { event: "showing", data: { id: null } });
  assertEquals(p.els("list").hidden, false);
});

Deno.test("board page: Refresh and Close are its two BUTTONS, and an unreadable board is said, not drawn empty", async () => {
  const p = await runPage();
  p.connect();
  p.els("refresh").fire("click");
  p.els("close").fire("click");
  assertEquals(p.ws.sent.map((s) => s.event), ["ready", "refresh", "close"]);
  assertEquals(p.reloads(), 0, "nothing navigated");

  // AN UNREADABLE BOARD IS SAID OUT LOUD rather than drawn as an empty one, which is the difference
  // between "there is nothing to do" and "nobody knows what there is to do".
  p.fail("record /w/board/open/not-a-record.md has no complete front matter");
  assertStringIncludes(p.els("note").text(), "not-a-record.md");
  assertEquals(p.els("note").classList.contains("bad"), true);
  assertEquals(p.rows().length, 0);

  // THE APP IS OVER: `player_left` (the Close button, or stopWorker) leaves a page that says so rather
  // than one still pretending to be interactive.
  p.ws.onmessage?.({
    data: JSON.stringify({ action: "player_left", data: { reason: "the Close button" } }),
  });
  assertEquals(p.els("body").classList.contains("dead"), true);
  assertStringIncludes(p.els("note").text(), "the Close button");
});

Deno.test("board page: Refresh and Close are the two ROWS of the one header menu, and the two grey lines carry their full text in title", async () => {
  // THE SHAPE MOVED; THE PROPERTY DID NOT (card t20261020-181818-5573, the viewer tree). These were two icon
  // buttons in the header. The header is now title + ONE <details>/<summary> menu whose look is the theme's
  // (.loom-menu/.loom-menu-panel, shared/theme.ts), with the verbs as plain rows inside it. So "a button with
  // id refresh" is a shape this page no longer has and must not be asserted -- but Refresh and Close still
  // have to be REACHABLE AND IDENTIFIABLE, and that is what is pinned here: each is a row the ONE menu holds,
  // with an id, a role that says it is a menu row, its own name as visible text, and the same words in title.
  // An icon-only button needed aria-label to have a name; a row of words IS its name, so that assertion is
  // replaced rather than loosened, and the icon is now the TRIGGER's job (asserted below).
  // The fake DOM does not parse HTML, so the markup the browser gets is what is read here.
  const html = await Deno.readTextFile(LIB + "page/index.html");
  assertStringIncludes(html, '<details id="menu" class="loom-menu">', "the header has ONE menu");
  assertStringIncludes(
    html,
    '<summary class="loom-icon"',
    "and the page's icon button is its trigger",
  );
  const panel = html.slice(
    html.indexOf('<div class="loom-menu-panel"'),
    html.indexOf("</details>"),
  );
  assertStringIncludes(panel, 'role="menu"', "the panel is the menu a screen reader is told about");
  assertEquals(
    [...panel.matchAll(/<button\b/g)].length,
    2,
    "the menu holds exactly the board's two verbs -- a third row is a decision, not a detail",
  );
  for (const [id, label] of [["refresh", "Refresh"], ["close", "Close"]]) {
    const m = panel.match(new RegExp('<button[^>]*id="' + id + '"[^>]*>([\\s\\S]*?)</button>'));
    assert(m, "a menu row with id " + id);
    assertStringIncludes(
      m[0],
      'role="menuitem"',
      id + " is a ROW of the menu, not a second header button",
    );
    assertStringIncludes(m[0], 'title="' + label + '"', id + " answers the pointer with its name");
    assertEquals(
      m[1].trim(),
      label,
      id + " names itself: the row's own text is its accessible name",
    );
    // AND NOTHING AN ICON-ONLY BUTTON WOULD NEED: no aria-label standing in for missing words, no icon.
    assert(!m[0].includes("aria-label"), id + " needs no aria-label: it has words");
    assert(!m[1].includes("<svg"), id + " draws no icon of its own");
  }
  // CLICKING THEM STILL SENDS THE VERB, which is the other half of "reachable": pinned above, in "Refresh and
  // Close are its two BUTTONS", where the page is run against the fake DOM and both rows are clicked.
  const css = html.slice(html.indexOf("<style>"), html.indexOf("</style>"));
  assertStringIncludes(css, "text-overflow: ellipsis");
  assertStringIncludes(css, "white-space: nowrap");

  const p = await runPage();
  p.connect();
  const count = p.els("count");
  assertStringIncludes(count.text(), BOARD.length + " tasks");
  assertEquals(count.title, count.text(), "the counts line has its full text in title");
  const note = p.els("note");
  assertStringIncludes(note.text(), "read ");
  assertEquals(note.title, note.text(), "the note line has its full text in title");
  p.fail("record /w/board/open/not-a-record.md has no complete front matter");
  assertEquals(p.els("note").title, p.els("note").text());

  // EVERY ROW's facts line is one line too, and keeps its full text in title.
  p.connect();
  const metas = p.rows().map((r) => r.children[1]);
  assertEquals(metas.length, BOARD.length);
  for (const m of metas) {
    assertEquals(m.className, "meta");
    assert(m.text().length > 0);
    assertEquals(m.title, m.text(), "the row meta has its full text in title");
  }
  assertStringIncludes(
    metas[0].title,
    "t20261005-010000-aaaa · unowned · updated 2026-10-05 02:00",
  );
  assert(css.includes(".row .meta {"), "the row meta is styled as one truncating line");
});

// ── the address: the selection, as a URL ─────────────────────────────────────────────────────────────
// WHAT THE ADDRESS IS ALLOWED TO BE IS MEASURED, not assumed: in a frame carrying this page's own sandbox,
// `history.replaceState`/`pushState`, `location.hash = …`, `back()`, `forward()` and `popstate` all work as
// same-document navigations, while an ASSIGNMENT to `location.href`/`location.search` reloads the document.
// That measurement is in `page/app.js`; what is asserted here is the arithmetic between the address and
// `selectedId` — which is the app's fact, and the address is only ever a view of it.

Deno.test("board page: an address names ONE card, and it opens on the frame that brings the board", async () => {
  const want = BOARD[1];
  for (
    const [form, address] of [["?id=", "?id=" + want.id], ["#", "#" + want.id]] as const
  ) {
    const p = await runPage(address);
    // THE ADDRESS IS A FACT OF THE PAGE, so it is on the page before anything is read.
    assertStringIncludes(p.els("addr").text(), "address http://127.0.0.1:9/a/w1/app/board/");
    assertStringIncludes(
      p.els("addr").text(),
      address,
      form + ": the line is the address handed to it",
    );
    // AND NOTHING IS OPENED BEFORE THE BOARD ARRIVES: an id is opened AGAINST records, so the first frame
    // is the first moment it can be — which is why the claim is still unspent here.
    assertEquals(p.ws.sent.length, 0, form + ": nothing is sent before the socket is open");
    p.connect();
    assertEquals(p.els("detail").hidden, false, form + ": the card the address names is open");
    assertEquals(p.els("list").hidden, true);
    assertStringIncludes(p.els("detail").text(), String(want.title));
    assertEquals(
      p.els("note").text().includes("no task"),
      false,
      form +
        ": the claim was spent on the FRAME, not at load — nothing was looked for before the board was read",
    );
    // AND THE APP IS TOLD, so the next page to connect opens the same card: the address is an instruction,
    // and the state has to catch up with it.
    assertEquals(p.ws.sent, [
      { event: "ready", data: {} },
      { event: "showing", data: { id: want.id } },
    ]);
    // ONE form is WRITTEN whichever way it arrived, and a claim already written that way writes nothing.
    assertEquals(p.at(), "/a/w1/app/board/?id=" + want.id);
    assertEquals(
      p.address.calls.map((c) => c.how),
      form === "?id=" ? [] : ["replaceState"],
      form + ": `?id=` needs no write; `#<card>` is replaced by the form this page writes",
    );
    assertEquals(p.navigations(), [], "an address write is not a navigation");
  }
});

Deno.test("board page: an id the address names that the board does not hold is SAID, and the address lets it go", async () => {
  const p = await runPage("?id=t20261009-000000-dead");
  p.connect();
  assertStringIncludes(p.els("note").text(), "t20261009-000000-dead");
  assertEquals(p.els("list").hidden, false, "the view stays on the list");
  assertEquals(p.els("detail").hidden, true);
  assertEquals(
    p.ws.sent.map((s) => s.event),
    ["ready"],
    "and nobody is told about a card nobody can see",
  );
  assertEquals(
    p.at(),
    "/a/w1/app/board/",
    "the address is a view: it stops naming a card that is not showing",
  );
  assertEquals(p.address.calls.map((c) => c.how), ["replaceState"]);

  // A READ THAT FAILED IS NOT A FRAME THE ADDRESS CAN BE OPENED AGAINST: nothing is known about the board,
  // so the claim WAITS rather than saying a card is not there, and the failed read keeps its own note.
  const broken = await runPage("?id=" + BOARD[1].id);
  broken.fail("record /w/board/open/not-a-record.md has no complete front matter");
  assertStringIncludes(broken.els("note").text(), "not-a-record.md");
  assertEquals(broken.els("note").text().includes("no task"), false);
  assertEquals(broken.at(), "/a/w1/app/board/?id=" + BOARD[1].id, "the address still holds");
  assertEquals(broken.ws.sent.map((s) => s.event), ["ready"], "and nobody is told anything yet");
  // AND THE NEXT FRAME THAT CAN ANSWER SPENDS IT.
  broken.connect();
  assertEquals(broken.els("detail").hidden, false);
  assertStringIncludes(broken.els("detail").text(), String(BOARD[1].title));

  // AND A LATER FRAME CAN TAKE THE SELECTION AWAY — the card moved off the board, or the app was told to
  // remember one the board does not hold: the page draws the LIST, and the address goes with it.
  const later = await runPage("?id=" + BOARD[1].id);
  later.connect();
  assertEquals(later.at(), "/a/w1/app/board/?id=" + BOARD[1].id);
  later.connect({ showing: "t-not-a-card" });
  assertEquals(later.els("list").hidden, false);
  assertEquals(later.els("detail").hidden, true);
  assertEquals(later.at(), "/a/w1/app/board/");
});

Deno.test("board page: the selection is WRITTEN BACK — a pick pushes, what the page is TOLD replaces", async () => {
  const p = await runPage();
  p.connect();
  const first = BOARD[1];
  (p.rows().find((r) => r.text().includes(String(first.title))) as El).fire("click");
  assertEquals(p.address.calls, [{ how: "pushState", url: "/a/w1/app/board/?id=" + first.id }]);
  assertEquals(p.at(), "/a/w1/app/board/?id=" + first.id);

  // A CARD THE AGENT OPENS ARRIVES rather than being picked: the address is corrected IN PLACE, so a Back
  // after it returns to the card the human was looking at rather than to the agent's card.
  const second = BOARD[2];
  p.ws.onmessage?.({ data: JSON.stringify({ action: "select", data: { id: second.id } }) });
  assertEquals(p.address.calls.map((c) => c.how), ["pushState", "replaceState"]);
  assertEquals(p.address.calls[1].url, "/a/w1/app/board/?id=" + second.id);

  // BACK TO THE LIST IS A CHOICE TOO, so it pushes the list's own address — no query at all.
  p.els("back").fire("click");
  assertEquals(p.address.calls.map((c) => c.how), ["pushState", "replaceState", "pushState"]);
  assertEquals(p.at(), "/a/w1/app/board/");

  // AND A RENDER THAT CHANGED NOTHING WRITES NOTHING: three lines of typing and a Refresh must not leave
  // three entries in anybody's history.
  p.type("zanzibar");
  p.type("");
  p.els("refresh").fire("click");
  assertEquals(p.address.calls.length, 3, "the address is written when it changes, and only then");
});

Deno.test("board page: Back and Forward are FOLLOWED — the address opens what it names, and the app is told", async () => {
  const p = await runPage();
  p.connect();
  const card = BOARD[1];
  (p.rows().find((r) => r.text().includes(String(card.title))) as El).fire("click");
  p.els("back").fire("click");
  assertEquals(p.els("list").hidden, false);

  // BACK, on an address that names the card the human was looking at: it opens, and the app is told where
  // they went — exactly what a click on the row would have sent.
  p.go("?id=" + card.id);
  assertEquals(p.els("detail").hidden, false);
  assertStringIncludes(p.els("detail").text(), String(card.title));
  assertEquals(p.ws.sent[p.ws.sent.length - 1], { event: "showing", data: { id: card.id } });

  // BACK PAST EVERY CARD, or an address that names none: the list, and the app is told that too.
  p.go("");
  assertEquals(p.els("list").hidden, false);
  assertEquals(p.ws.sent[p.ws.sent.length - 1], { event: "showing", data: { id: null } });

  // AN ID THE BOARD DOES NOT HOLD cannot stay in the address of a page that is not showing it.
  p.go("?id=t-nope");
  assertStringIncludes(p.els("note").text(), "t-nope");
  assertEquals(p.at(), "/a/w1/app/board/");
  assertEquals(p.navigations(), [], "following the address is not navigating either");
});

Deno.test("board page: the address is on the page, and the page NEVER navigates its own frame", async () => {
  const p = await runPage();
  const card = BOARD[1];
  // The line is TEXT and nothing else: the whole page's half of "a click here would take the frame away".
  assertEquals(p.els("addr").all().filter((n) => n.tag === "<a>").length, 0);
  assertEquals(p.els("addr").href, "");
  assert(p.els("addr").title.length > 0, "the line says what it is for");
  // A SESSION'S WORTH OF EVERYTHING THE PAGE DOES, and not one assignment to `location` in it: that is the
  // half a link cannot have, and the reason a card can have an address at all.
  p.connect();
  (p.rows().find((r) => r.text().includes(String(card.title))) as El).fire("click");
  p.go("?id=" + BOARD[2].id);
  p.go("");
  p.type("zanzibar");
  p.els("refresh").fire("click");
  assertStringIncludes(p.els("addr").text(), "address http://127.0.0.1:9/a/w1/app/board/");
  assertEquals(p.navigations(), []);
  assertEquals(p.reloads(), 0);
});

// ── the card's markdown, RENDERED, with the record's own text kept beside it ─────────────────────────
//
// A reader reported (Xiaohu, 2026-10-10, twice, with screenshots) that a card's detail shows `**bold**`,
// a `- item` and a `code` run EXACTLY as they are typed. The fix is not a renderer: `why` and each
// `acceptance` item ARE markdown strings, and the SHARED renderer — `loom/library/file-viewer/render.ts`,
// the one the file viewer's view mode already uses — runs over them in `rules.ts`, so a frame carries the
// HTML BESIDE the record's text. The text stays because the page SEARCHES it (app.js matches on id, title
// and body), and the page only ever INJECTS what the server rendered.
//
// The three tests below are the ones that BITE: the first that the rendering happened at all, the second
// that injecting it cannot carry markup a record wrote, the third that the page DRAWS it. Each is red on
// a page that still puts the record's own text on screen with `textContent`.

const MD_WHY = [
  "**Bold** in the why, and `code` beside it.",
  "",
  "- one item",
  "- another",
].join("\n");
const MD_ACCEPT = "a criterion with **emphasis** and `inline()` in it";

Deno.test("board rules: a frame carries a card's markdown RENDERED, and its own text unchanged", async () => {
  const dir = await Deno.makeTempDir({ prefix: "board-md-" });
  try {
    await create({ dir, title: "Rendered", why: MD_WHY, acceptance: [MD_ACCEPT, "plain"] });
    const rec = (boardFrame(dir).records as Array<Record<string, unknown>>)[0];

    // THE SHARED RENDERER'S OUTPUT, for the three shapes a reader complained about: an emphasis run is a
    // `<strong>`, a `-` line is a list item, and a backtick run is a `<code>`. A page handed the raw
    // markdown fails every one of these.
    assertStringIncludes(String(rec.whyHtml), "<strong>Bold</strong>");
    assertStringIncludes(String(rec.whyHtml), "<code>code</code>");
    assertStringIncludes(String(rec.whyHtml), "<li>one item</li>");
    assertEquals((rec.acceptanceHtml as string[]).length, 2);
    assertStringIncludes((rec.acceptanceHtml as string[])[0], "<strong>emphasis</strong>");
    assertStringIncludes((rec.acceptanceHtml as string[])[1], "plain");

    // AND THE TEXT IS STILL THERE, character for character: the rendering is ADDED beside the record's
    // own words, never instead of them — the page searches those, and an agent reading this frame wants
    // what the file has.
    assertEquals(rec.why, MD_WHY);
    assertEquals(rec.acceptance, [MD_ACCEPT, "plain"]);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("board rules: the rendered HTML is safe to INJECT, and that is the renderer's doing", async () => {
  const dir = await Deno.makeTempDir({ prefix: "board-md-safe-" });
  try {
    await create({
      dir,
      title: "Hostile",
      why:
        "a <script>alert(1)</script>, an <img src=x onerror=alert(2)>, and a [link](javascript:alert(3))",
      acceptance: ["<b>not markup</b>"],
    });
    const rec = (boardFrame(dir).records as Array<Record<string, unknown>>)[0];
    const rendered = String(rec.whyHtml) + (rec.acceptanceHtml as string[]).join("");

    // NOTHING A RECORD WROTE SURVIVES AS MARKUP: every tag in it arrives as the characters it is.
    assertEquals(rendered.includes("<script"), false);
    assertEquals(rendered.includes("<img"), false);
    assertStringIncludes(rendered, "&lt;script&gt;");
    assertStringIncludes(rendered, "&lt;b&gt;not markup&lt;/b&gt;");

    // AND A LINK IS AN ANCHOR WITH NO href — the one thing this page's sandboxed frame may not be handed,
    // because a click on an href replaces the app (measured in a real frame, 2026-10-09). `data-href` is
    // the renderer saying what the link WOULD be; nothing follows it, and nothing needs to.
    const anchors = rendered.match(/<a[^>]*>/g) ?? [];
    assert(anchors.length > 0, "the link the record wrote was drawn, as the text it is");
    for (const a of anchors) {
      assertEquals(/\shref=/.test(a), false, "an anchor with an href is a one-way trip: " + a);
    }
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("board page: a card's markdown is DRAWN, and the record's own text is still what search reads", async () => {
  const dir = await Deno.makeTempDir({ prefix: "board-md-page-" });
  try {
    await create({ dir, title: "A markdown card", why: MD_WHY, acceptance: [MD_ACCEPT] });
    await create({
      dir,
      title: "Something else entirely",
      why: "there is no emphasis or code in this one",
      acceptance: ["b"],
    });
    const frame = boardFrame(dir);
    const p = await runPage();
    p.connect({ records: frame.records });
    (p.rows().find((r) => r.text().includes("A markdown card")) as El).fire("click");
    const detail = p.els("detail");

    // WHAT THE PAGE WAS HANDED IS WHAT IT DREW: the injected markup has the `<strong>`, the list item and
    // the `<code>` in it. This is the assertion the reader's report turns into.
    const injected = detail.all().map((n) => n.innerHTML).join("\n");
    assertStringIncludes(injected, "<strong>Bold</strong>");
    assertStringIncludes(injected, "<code>code</code>");
    assertStringIncludes(injected, "<li>one item</li>");
    assertStringIncludes(injected, "<strong>emphasis</strong>");

    // AND WHAT A READER SEES IS THE RENDERED TEXT, not the asterisks.
    const shown = detail.text();
    assertStringIncludes(shown, "Bold in the why, and code beside it.");
    assertEquals(
      shown.includes("**Bold**"),
      false,
      "the asterisks are the thing that was reported",
    );

    // SEARCH STILL READS THE RECORD'S OWN WORDS, and this is why the frame keeps them: a query with the
    // SYNTAX in it — a string the rendered HTML does not contain — still finds the card, and the other
    // card is not a match.
    p.els("back").fire("click");
    p.type("**Bold**");
    assertEquals(p.rows().length, 1);
    assertStringIncludes(p.rows()[0].text(), "A markdown card");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

// ── A DATA CHANGE IS NOT A CODE CHANGE ────────────────────────────────────────────────────────────────

// THE AGENT MOVED A RECORD, AND THE PAGES MUST HEAR ABOUT IT WITHOUT THE VERSION MOVING (Xiaohu's
// screenshot, 2026-10-20: the board went empty after an update until the refresh button was pressed).
//
// The documented call was `workers.board.publish({})`, and `publish` RE-REGISTERS the app: the version
// bumps, every open panel reloads its page, and a reload MINTS A FRESH PLAYER CREDENTIAL - so there is a
// window where the page is up and the app's socket is not connected yet. The page asks for the board the
// moment it connects, nobody can answer, and the board stays EMPTY.
//
// `refresh` is the other half: it hands every page a FRESH READ as an action, which is what the page
// already draws for any other board frame.
Deno.test("task board: `refresh` re-reads the board for every page, as an ACTION and never as a decision", () => {
  const out = action("refresh", {}, { showing: null }) as {
    state?: unknown;
    actions?: { action: string; data?: Record<string, unknown> }[];
  };
  assert(out, "refresh answers something rather than nothing");
  const acts = out.actions ?? [];
  assertEquals(acts.length, 1, "exactly one action, and it goes to the BROWSER");
  assertEquals(acts[0].action, "board", "the action the page's app.js already draws for");
  const data = acts[0].data ?? {};
  assertEquals(typeof data.board, "string", "the read names the directory it read");
  assertEquals(typeof data.at, "string", "and when it was read");
  // NOT A DECISION. Nothing here is handed to the agent, which is what keeps an update from costing a
  // turn - the same claim this file makes about every event a page can send.
  assertEquals(out.state, undefined, "refresh does not touch the selection");
  // AND THE TWO DO DIFFERENT JOBS, neither having replaced the other: `select` still folds.
  const sel = action("select", { id: CARD }, { showing: null }) as { state?: unknown };
  assert(sel && sel.state, "select still folds the selection into the state");
  // AND AN ACTION NOBODY KNOWS IS STILL IGNORED, which is what keeps this function's silence meaningful.
  assertEquals(action("nonsense", {}, { showing: null }), undefined);
});
