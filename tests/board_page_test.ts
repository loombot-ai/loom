// THE TASK BOARD PAGE (loom/library/task-board/), in two halves, each with one claim that matters.
//
//   * `rules.ts` READS, and every event it answers is MECHANICAL. The assertion worth copying is the one
//     tests/app_ttt_test.ts makes about its own app: across every event a page can send, NOT ONE comes
//     back as a decision. That is what stops a click, a page turn or a search costing a turn boundary —
//     and with no rules module at all every event is REFUSED rather than handed to the agent, so a read
//     that lived in the page's JavaScript would leave the page dead instead.
//   * `src/app.js` DRAWS, and "open and claimed are expanded, the rest are one click away" is a claim
//     the page makes about itself, so it is asserted by running app.js against a fake DOM — the same rig
//     tests/app_viewer_edit_test.ts uses for the viewer, and for the same reason: the alternative is
//     believing a screenshot.
//     page, and the page's own click folding it back — and the third place it appears is `state()`.
//   * AND THAT ONE FACT HAS AN ADDRESS, which is a VIEW of it and not a second copy: `?id=<card>` (or
//     `#<card>`) names the card a page should open, every change of the selection is written back, and
//     Back/Forward are followed. The tests below pin both directions, and — measured in a real frame —
//     the one thing this page may NOT do about an address: assign to `location`, which navigates and takes
//     the board with it.
//   * AND IT SAYS WHAT HAPPENED TO ITS OWN CHANNEL. A request may fail; a page may not be SILENT about it —
//     measured on a phone (2026-10-21), the chrome drew and NOTHING under it did, which is exactly what a
//     board with nothing on it looks like. `#channel` and the list's placeholder carry the states between
//     them (connecting, open, not answering, over), a failed read is retried by itself on a ladder, and an
//     EMPTY BOARD and a page that never reached the app never sound alike.
//
// **THE PAGE HAS NO SOCKET ANY MORE** (card t20261024-022904-fb60): its data is one `fetch` to `__event`,
// and the fixture below ANSWERS that request instead of pushing a frame down a socket. Two consequences for
// this file, both said rather than hidden:
//
//   * A TEST THAT DROVE THE PAGE BY PUSHING A FRAME now drives it the way something arriving really does:
//     the app's answer carries the new state (`p.connect({showing})`), or the page is told to re-read
//     (`p.changed({…})`), which is the one `postMessage` the panel sends for a push. THE ASSERTIONS ARE
//     UNCHANGED — what the card, the filter, the detail and the note say.
//   * ONE TEST'S SUBJECT CEASED TO EXIST: "a page served WITHOUT a token says so, and dials nothing at all".
//     There is no token in this contract. What it guarded — a page that cannot reach its app says so where a
//     person is looking, and does not look like an empty board — is kept by "connecting, open, then NOT
//     ANSWERING" (both places, the words, the ladder) and by "an EMPTY board and a page that never
//     connected", and the half of it that was about a refused CREDENTIAL is now the "a verb pressed while
//     the app is not answering is SAID" test below. Nothing else in it was replaced, and nothing is claimed
//     to be.
//
// READ THE BOARD, not the page, is the design (the record's own words): one parser, no second
// implementation. `rules.ts` imports `tasks.ts`, and the page has no path, no fetch and no parser at all.
//
// **AND THE BODY IS NOT ON THE WIRE ANY MORE** (card t20261024-052218-0bb3). The list's frame carries what
// a ROW draws; a card's brief is read when somebody opens that card (`card`), and a filter is a query the
// APP answers with ids (`search`), because the body is on its side of the wire. So the old claim that
// "searching is arithmetic over the frame the rules sent, so a keystroke SENDS NOTHING" is gone with the
// arithmetic: a keystroke sends the query. What must still hold is the visible result — and the two
// failures this change could hide have a test each: a filter that no longer reaches the BODY (the search
// tests, and the rules-side one that reads `why`/`acceptance` off disk), and an open card that stops
// following its record (the re-read test).
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { claim, create, readBoard } from "../loom/library/task-board/tasks.ts";
// FIRST, FOR ITS SIDE EFFECT, and that is the whole reason it is a separate module: it puts the fixture
// board on THIS process's argv before `rules.ts` is evaluated, which is the one moment the rules read
// `--board` (see the module's own header). The rule the tests below lean on is unchanged — `event()` folds
// against the process's board — the board is just finally one a test owns.
import { CARD } from "./fixtures/board_page_board.ts";
import {
  action,
  boardFrame,
  type BoardState,
  cardFrame,
  event,
  type Frame,
  idsOf,
  initial,
  matches,
  remember,
  rendered,
  rowsOf,
  searchFrame,
} from "../loom/library/task-board/rules.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
import { ownCss } from "./page_css.ts";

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

Deno.test("board rules: `ready` answers with a ROW per record, and a card's BODY is its own request", async () => {
  const dir = await scratchDir("board-page-");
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
    const rows = frame.records as Array<Record<string, unknown>>;
    assertEquals(rows.length, 2);
    const one = rows.find((r) => r.id === first.id) as Record<string, unknown>;
    // **A ROW IS WHAT A ROW DRAWS.** The state is the FOLDER the record was read from, the owner and their
    // worktree are on its meta line, and its tags are chips beside the title.
    assertEquals(one.state, "claimed", "the state is the FOLDER the record was read from");
    assertEquals(one.owner, "agent-a");
    assertEquals(one.worktree, "w1");
    assertEquals(one.tags, ["release:one"]);
    assertEquals(one.title, "The claim test fails one run in eight");
    assert(typeof one.updated === "string", "the third fact on the row's line");
    assertEquals(
      (rows.find((r) => r.id === taken.id) as Record<string, unknown>).tags,
      ["release:one"],
    );
    // **AND THE BODY IS NOT ON THE WIRE** — not the text, not the rendered HTML, not the path it lives at.
    // This is the measurement the card exists for: a re-read carries no card nobody opened.
    for (
      const field of ["why", "acceptance", "whyHtml", "acceptanceHtml", "path", "links", "source"]
    ) {
      assertEquals(one[field], undefined, "the list's frame must not carry " + field);
    }
    // THE CARD IS THE OTHER REQUEST, and it is the whole record — its own words BESIDE the HTML the shared
    // renderer made, which is what the detail draws.
    const card = cardFrame(dir, first.id);
    assertEquals(card.id, first.id);
    assertEquals(card.error, undefined);
    const rec = card.record as Record<string, unknown>;
    assertEquals(rec.why, WHY);
    assertEquals(rec.acceptance, ["it fails before the fix and passes after it"]);
    assertEquals(rec.whyHtml, "<p>" + WHY + "</p>");
    assertEquals(rec.path, taken.path);
    assertEquals(
      rec.state,
      "claimed",
      "and it is still read through tasks.ts, not a second parser",
    );
    // AN ID THE BOARD DOES NOT HOLD IS AN ANSWER AND NOT AN ERROR.
    assertEquals(cardFrame(dir, "t20261009-000000-dead").record, null);
    // AND THE FRAME A RE-READ SENDS IS THE SAME SHAPE: the fixture board's one record arrives as a row,
    // with no body on it.
    const again = event("ready") as { actions: Array<{ action: string; data: Frame }> };
    const wire = again.actions[0].data.records as Array<Record<string, unknown>>;
    assertEquals(wire.length, 1, "the fixture board's one record, read through the rules");
    assertEquals(wire[0].why, undefined, "a re-read carries no card's body either");
    // AND NOTHING WAS WRITTEN: a read is a read, so the record on disk is still the record, with the
    // tag written the way a tag is written.
    assertStringIncludes(await Deno.readTextFile(taken.path), '  - "release:one"');
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

/**
 * **THE MEASUREMENT THIS CHANGE EXISTS FOR, PINNED IN THE SUITE**, and the half that is not free beside it.
 *
 * Xiaohu's own board on 2026-10-24: 259 cards, and the list's frame was 1,977,123 bytes of which 93.8% was
 * card text nobody had opened. A re-read sent all of it, on every page turn. The assertion below is the
 * shape of the saving: what a re-read carries is a ROW, and the card it stands for is one request away.
 *
 * AND THE BODY IS STILL SEARCHED — off the record on disk, by `matches`, which is the definition the page
 * used to hold and could only hold by keeping every card. **A version that quietly lost body search would
 * pass every other test in this file** (the page would filter titles and the rig would agree), so the
 * assertion that the search reaches `why` and `acceptance` is made HERE, against the app, where the search
 * now lives.
 */
Deno.test("board rules: the LIST is a row per card, and the BODY is still what a search reads", async () => {
  const dir = await scratchDir("board-wire-");
  try {
    const body = "the word zanzibar appears only in this body. ".repeat(40);
    const made = await create({ dir, title: "A card with a body", why: body, acceptance: ["b"] });

    const list = boardFrame(dir);
    const rows = list.records as Array<Record<string, unknown>>;
    assertEquals(rows.length, 1);
    assertEquals(rows[0].why, undefined, "no card's body on the wire, however big it is");
    const wire = new TextEncoder().encode(JSON.stringify(list)).length;
    const whole = new TextEncoder().encode(JSON.stringify(cardFrame(dir, made.id))).length;
    assert(
      whole > wire * 10,
      "the card is " + whole + " bytes and the list's frame is " + wire +
        " for one record: a re-read must not carry a body it does not draw",
    );

    // THE BODY IS FOUND, by a word that is in `why` and in no title: the app reads the record off disk.
    assertEquals(searchFrame(dir, "zanzibar").ids, [made.id]);
    // EVERY WORD HAS TO APPEAR (so a query can narrow, not only widen), and with no words nothing is
    // filtered out at all.
    assertEquals(searchFrame(dir, "zanzibar nowhere").ids, []);
    assertEquals(searchFrame(dir, "").ids, [made.id], "an empty query is every id on the board");
    assertEquals(searchFrame(dir, "fresh").q, "fresh", "and the answer says which query it is for");
    // THE MEANING IS THE PAGE'S OLD ONE, character for character: an acceptance criterion is body, a
    // SUBSTRING of the id finds a card, and every word is required.
    assert(
      matches(
        { id: "t20261005-010000-bbbb", title: "a", why: "z", acceptance: ["zanzibar"] },
        "zanzibar",
      ),
      "an acceptance criterion is part of the body",
    );
    assert(
      matches({ id: "t20261005-010000-bbbb", title: "a" }, "bbbb"),
      "a short id is a substring",
    );
    assertEquals(
      matches({ id: "t20261005-010000-bbbb", title: "a", why: "zanzibar" }, "zanzibar nope"),
      false,
    );
    assertEquals(
      idsOf([{ id: "t1", title: "x", why: "zanzibar" }, { id: "t2", title: "y" }], "zanzibar"),
      [
        "t1",
      ],
    );

    // ONE UNREADABLE FILE DOES NOT FAIL THE READ (card t20260710-000000-0720): the file beside the good
    // record comes back in `broken`, named, while the search and the card still answer off the record that
    // DOES read. Before this, one stray file anywhere on the board made every frame an error — and the page
    // then drew either nothing or the last read it had.
    await Deno.writeTextFile(
      dir + "/open/not-a-record.md",
      "this file has no front matter at all\n",
    );
    assertEquals(searchFrame(dir, "zanzibar").ids, [made.id], "the body is still searched");
    assertEquals(cardFrame(dir, made.id).error, undefined, "a card that reads still reads");
    const frame = boardFrame(dir);
    assertEquals(frame.broken.length, 1, "one entry for the file that is not a record");
    assertStringIncludes(frame.broken[0].path, "not-a-record.md");
    assertStringIncludes(frame.broken[0].reason, "front matter");
    assertEquals(frame.records.length, 1, "and the row that reads is still on the wire");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("board rules: a board nobody wrote to is EMPTY; an unreadable one is REPORTED, not thrown", async () => {
  const dir = await scratchDir("board-page-");
  try {
    const empty = boardFrame(dir);
    assertEquals(empty.records, [], "a board nobody wrote to is empty, not an error");
    assertEquals(empty.broken, [], "and nothing is broken on it");
    assertEquals(empty.error, undefined);

    await create({
      dir,
      title: "A card that reads",
      why: "so one bad file has something to sit beside",
      acceptance: ["it is still a row"],
    });
    await Deno.writeTextFile(
      dir + "/open/not-a-record.md",
      "this file has no front matter at all\n",
    );
    const bad = boardFrame(dir);
    assertEquals(bad.error, undefined, "one bad file is not an unreadable board");
    assertEquals(bad.records.length, 1, "the card that reads is on the wire");
    assertEquals(bad.broken.length, 1);
    assertStringIncludes(bad.broken[0].path, "not-a-record.md", "the frame names the file");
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
  const dir = await scratchDir("board-page-");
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
    // (t20261009-193432-d5f1). THIS COMMENT USED TO GIVE THE WRONG REASON — "`app_mcp.ts` delivers a
    // rule's actions to EVERY browser, so an action here would move a second tab", with the flip offered
    // as the alternative. Since the reply/push split a rule's frame is an ANSWER: written inside
    // `onFrame`, it carries the asking request's `reply` id and reaches ONLY the page that asked. So
    // `actions` here would reach this page, which has already moved, and nobody else — the flip is not
    // available, rather than merely unwanted. What keeps a click local is that the rule writes NO FRAME
    // AT ALL, which is what this assertion pins; the two kinds of frame are stated once, in rules.ts
    // above `event()`.
    // (IT NAMES THE TWO PARTS THAT MOVED, which is the other half of the same answer: `shown` and the card
    // that travels with it — card t20261024-061052-2740.)
    assertEquals(event("showing", { id: own }, pointed), {
      state: { showing: own },
      parts: ["shown", "card"],
    });
    // FOUR: AN ID THAT IS NOT ON THE BOARD IS NOT REMEMBERED. The page would say "no task", and the next
    // page to connect would be pointed at that nothing all over again.
    assertEquals(
      remember("t-not-a-card", pointed, dir).showing,
      null,
      "the agent's word is checked",
    );
    assertEquals(
      event("showing", { id: "t-not-a-card" }, pointed),
      { state: { showing: null }, parts: ["shown", "card"] },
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

/**
 * The fields of a document event this page reads: `target` and `key` for the menu logic, and `detail` for
 * `loom/app-changed`, whose one field is the app's revision (`e.detail.rev`, card t20261024-061042-9b1e).
 */
interface DocEvent {
  target?: El;
  key?: string;
  /** `loom/app-changed`'s one field: the NAMES of the parts the app changed (`rules.ts` `parts`). */
  detail?: { parts?: string[] };
}

/** One node of the fake DOM: exactly what src/app.js touches, and nothing else. */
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

/**
 * THE APP, AS THE PAGE MEETS IT: one request in, one frame out.
 *
 * This is the whole of what the old `FakeSocket` was for, and it is deliberately the SAME FIXTURE BEHIND A
 * DIFFERENT TRANSPORT — a request is recorded, and what comes back is the frame the rules would have sent.
 * `up` has three values because all three happen to a page: `"pending"` is a read that has not been answered
 * yet (the "connecting" line), `true` is an app that answers, and `false` is an app that does not — which is
 * the only way a failure can reach a page that has no socket to close.
 */
type Up = "pending" | true | false;
const app = {
  up: "pending" as Up,
  why: "the connection dropped",
  /** A STATUS FAILURE instead of an answer: `503` for an app nobody answered, `404` for one that is GONE.
   * A 404 arrives from loombot as PLAIN TEXT (`no such app: <name>`) and a 503 as JSON, so the rig sends it
   * the same way and a page that read the wrong one fails here. */
  status: 0,
  /** What the next read answers, on top of the board frame: `showing`, `records`, anything a test varies. */
  over: {} as Record<string, unknown>,
  /** An answer for the NEXT request that is not the board — an unreadable board, a `player_left`. */
  next: null as Record<string, unknown> | null,
  /**
   * THE APP'S STATE VERSION, or null for "this app keeps none" — the default, so every test written
   * before the revision existed reads exactly the frames it was written against. `answerFor` puts it on
   * every frame when it is set, which is what `channel.ts` does in the real thing (card
   * t20261024-061052-2740).
   */
  rev: null as number | null,
};
/** EVERY request the page has made, in the order it made them. */
let asked: { url: string; event: string; data: Record<string, unknown> }[] = [];
/** Requests a page is still waiting on: `connect()` answers them, which is what "the app came up" means. */
let held: (() => void)[] = [];

/**
 * The frame this app answers `event` with — the SAME frames `rules.ts` and `app_mcp.ts` produce, and that
 * sameness is the point of the two helpers it reaches for: a `board` frame carries `rowsOf(records)` and a
 * `card` carries `rendered(record)`, so the page is never handed more than the real app sends. **A RIG MORE
 * GENEROUS THAN THE APP IS A TEST THAT PASSES WHILE THE PAGE ASKS THE WIRE FOR SOMETHING IT DOES NOT HAVE**
 * — which is exactly what "the page draws a row out of the list's frame" has to be held to
 * (t20261024-052218-0bb3).
 */
function answerFor(event: string, data: Record<string, unknown> = {}): Record<string, unknown> {
  if (app.next !== null) {
    const next = app.next;
    app.next = null;
    return next;
  }
  const frame = answerBody(event, data);
  return app.rev === null ? frame : { ...frame, rev: app.rev };
}

function answerBody(event: string, data: Record<string, unknown>): Record<string, unknown> {
  /** The records this app is reading — the harness's own board, unless a test handed it another. */
  const records = (app.over.records ?? BOARD) as Array<Record<string, unknown>>;
  // THE READ'S OWN STAMP, which a test may move: `at` is the whole of how a kept read decides which of two
  // is newer, so a rig with one fixed clock could not test that rule at all.
  const AT = String(app.over.at ?? "2026-10-05T03:00:00.000Z");
  // THE CLOSE BUTTON. The REAL board now ENDS on a page's Close (card t20261027-025619-fb7e — it takes
  // the graceful path: the agent told, the tab unregistered, exit 0), and the page hears the farewell in
  // the test below. This harness answers `detached` instead, because that frame still exists for what it
  // honestly describes — an app that only detaches, an older server — and the page must close LOCALLY
  // and say what it cannot do when it gets one.
  if (event === "close") {
    return { action: "detached", data: { reason: "the Close button" } };
  }
  if (event === "ready" || event === "reload" || event === "refresh") {
    return {
      action: "board",
      data: {
        board: "board",
        at: AT,
        // A ROW PER RECORD, as `rules.ts` `rowOf` sends them: no `why`, no `acceptance`, no HTML.
        records: rowsOf(records),
        showing: app.over.showing ?? null,
        // A BOARD THAT COULD NOT BE READ ARRIVES AS `records: []` AND THIS — `rules.ts` `boardFrame`.
        ...(app.over.error ? { error: String(app.over.error) } : {}),
      },
    };
  }
  // THE TWO READS THAT REPLACED THE CORPUS (card t20261024-052218-0bb3): one CARD, and the ids a query
  // matches. Both answer from the same records the board frame was built from, through the rules' own
  // functions — so the page cannot be tested against a richer app than the one it ships against.
  if (event === "card") {
    const id = String(data.id ?? "");
    const found = records.find((r) => r.id === id);
    return {
      action: "card",
      data: { board: "board", at: AT, id, record: found === undefined ? null : rendered(found) },
    };
  }
  if (event === "search") {
    const q = String(data.q ?? "");
    return { action: "search", data: { board: "board", at: AT, q, ids: idsOf(records, q) } };
  }
  // EVERY OTHER EVENT IS TAKEN AND NOTHING IS SAID: `showing` folds state and produces no frame at all, and
  // `channel.ts` answers that silence itself with `ack` — which is why no click leaves a request hanging.
  return { action: "ack", data: {} };
}

/** The `fetch` the page is handed: it records the request and answers it the way the app would. */
function fakeFetch(url: string, init?: { body?: string }): Promise<Response> {
  let sent: { event?: unknown; data?: unknown } = {};
  try {
    sent = JSON.parse(String(init && init.body));
  } catch {
    /* the page builds the body; a malformed one is the page's bug and shows up as a rejected call */
  }
  const data = (sent.data ?? {}) as Record<string, unknown>;
  asked.push({ url: String(url), event: String(sent.event), data });
  return new Promise((resolve, reject) => {
    const go = () => {
      if (app.status !== 0) {
        const gone = app.status === 404;
        resolve({
          ok: false,
          status: app.status,
          json: () =>
            gone
              ? Promise.reject(new SyntaxError("Unexpected token 'n'"))
              : Promise.resolve({ ok: false, reason: app.why }),
          text: () => Promise.resolve(gone ? "no such app: board" : app.why),
        } as unknown as Response);
        return;
      }
      if (app.up === false) {
        reject(new Error(app.why));
        return;
      }
      if (app.up === "pending") {
        held.push(go);
        return;
      }
      const frame = answerFor(String(sent.event), data);
      resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve(frame),
      } as unknown as Response);
    };
    go();
  });
}

/** LET THE PAGE FINISH: one request/answer is a few microtasks, and a test may not assert before they run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 12; i++) await Promise.resolve();
}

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
/**
 * THIS BROWSER'S `localStorage`, as the page sees one: strings in, strings out, and nothing else. A rig that
 * handed the page a REAL one would leak a read from one test into the next — and the whole subject here is a
 * read surviving a DOCUMENT, so a test says which storage a document gets: two `runPage`s handed the SAME
 * object are one browser with two documents, which is exactly what a reload is.
 */
interface FakeStorage {
  getItem: (k: string) => string | null;
  setItem: (k: string, v: string) => void;
  removeItem: (k: string) => void;
  clear: () => void;
  /** Every key it holds — what a test asserts ONE key per app and session against. */
  keys: () => string[];
  /** The raw text under one key, which is how a test reads what the page kept. */
  raw: (k: string) => string | null;
  /** The whole thing, for handing to the next document. */
  all: () => Record<string, string>;
}
function fakeStorage(seed: Record<string, string> = {}): FakeStorage {
  const items = new Map<string, string>(Object.entries(seed));
  return {
    getItem: (k: string) => (items.has(k) ? items.get(k) as string : null),
    setItem: (k: string, v: string) => void items.set(k, String(v)),
    removeItem: (k: string) => void items.delete(k),
    clear: () => items.clear(),
    keys: () => [...items.keys()],
    raw: (k: string) => items.get(k) ?? null,
    all: () => Object.fromEntries(items),
  };
}

function fakeAddress(at: string, onNavigate: () => void, path = "/session/w1/app/board/") {
  let search = "";
  let hash = "";
  const navigations: string[] = [];
  const calls: { how: string; url: string }[] = [];
  /** A same-document write, resolved against this page's own path exactly as a browser resolves one. */
  const apply = (url: string) => {
    const u = new URL(url, "http://127.0.0.1:9" + path);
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
    pathname: path,
    get search() {
      return search;
    },
    get hash() {
      return hash;
    },
    get href() {
      return "http://127.0.0.1:9" + path + search + hash;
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

/**
 * A CLOCK THE TEST OWNS. The page's retry is a `setTimeout`, and a test that waited for real ones would be
 * slower than the ladder and flakier than the thing it checks — so the page is HANDED these instead, and a
 * test says when time passes. `nextIn()` is what the delay IS, which is how the ladder is asserted rather
 * than slept through.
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
    /** How long the pending dial waits, in ms, or null when nothing is pending. */
    nextIn: (): number | null => {
      const all = [...due.values()];
      if (all.length === 0) return null;
      return Math.min(...all.map((t) => t.at)) - now;
    },
    /** How many dials are waiting: a background tab should have none. */
    pending: (): number => due.size,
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

async function runPage(
  address = "",
  storage: FakeStorage = fakeStorage(),
  path = "/session/w1/app/board/",
) {
  const els = new Map<string, El>();
  const byId = (id: string): El => {
    if (!els.has(id)) els.set(id, fakeEl("#" + id));
    return els.get(id) as El;
  };
  // THE BODY GOES IN THE SAME MAP as everything else, or a test that asks for it by name gets a second,
  // empty node and asserts nothing about the page.
  const body = fakeEl("body");
  els.set("body", body);
  // THE TWO FACTS A REAL DOCUMENT GIVES THE PAGE and a fake DOM has to give it too: whether this tab is
  // HIDDEN (a background tab gets no dial), and the event that says it stopped being one.
  // THE DOCUMENT'S OWN LISTENERS, typed with the event they are handed: the page listens for `pointerdown`
  // and `keydown` at the document to close its menu, so the rig has to be able to fire one WITH a target
  // (card t20261021-063446-f637).
  const docListeners: Record<string, (e?: DocEvent) => void> = {};
  const document = {
    getElementById: byId,
    body,
    hidden: false,
    addEventListener: (name: string, fn: (e?: DocEvent) => void) => void (docListeners[name] = fn),
    createElement: (tag: string) => fakeEl("<" + tag + ">"),
    createTextNode: (t: string) => {
      const n = fakeEl("#text");
      n.textContent = t;
      return n;
    },
  };
  let reloads = 0;
  const addr = fakeAddress(address, () => void reloads++, path);
  // THE PAGE'S OWN LISTENERS: `popstate` is how it learns that the human moved, and `online` is the
  // network coming back — nothing in a fake DOM would ever fire one, so the rig has to be able to.
  const listeners: Record<string, () => void> = {};
  /** Every `scrollTo` the page made, in order — what a restored scroll offset is asserted from. */
  const scrolled: number[] = [];
  const clock = fakeClock();
  asked = [];
  held = [];
  app.up = "pending";
  app.over = {};
  app.next = null;
  app.status = 0;
  const src = await Deno.readTextFile(LIB + "src/app.js");
  // `setTimeout`/`clearTimeout` ARE PARAMETERS, so the page's retry ladder runs on `clock` and no real timer
  // is ever left pending behind a test (which is also what the op sanitiser would catch). `fetch` is one too:
  // the app the page talks to is the fixture above, and a real request has nowhere to go.
  const globalThis_ = {
    addEventListener: (name: string, fn: () => void) => void (listeners[name] = fn),
    // WHERE THE PAGE IS SCROLLED TO, and where it scrolls back to: rule 8 keeps the offset, so the rig
    // owns both halves and a test can set one and read the other.
    scrollY: 0,
    scrollTo: (_x: number, y: number) => void scrolled.push(y),
  };
  new Function(
    "document",
    "location",
    "history",
    "fetch",
    "globalThis",
    "setTimeout",
    "clearTimeout",
    "localStorage",
    src,
  )(
    document,
    addr.location,
    addr.history,
    fakeFetch,
    globalThis_,
    clock.setTimeout,
    clock.clearTimeout,
    storage,
  );
  // THE FIRST READ IS ALREADY IN FLIGHT, unanswered — which is the "connecting" state, and it is what the
  // page is in when it loads against an app that has not answered yet.
  await settle();
  const head = () => els.get("head");
  return {
    els: byId,
    /** THE STORAGE THIS DOCUMENT GOT: hand it to the next `runPage` and the storage survives a reload. */
    store: storage,
    /** The window the page was handed: a test sets `scrollY` on it and reads what the page kept. */
    win: globalThis_ as { scrollY: number },
    /** Every `scrollTo` the page made, in order. */
    scrolled: () => scrolled,
    /** The clock the page's retry runs on. */
    clock,
    /** The network comes back, as a browser says it: `online` on the window. */
    online: () => void listeners.online?.(),
    /** The person comes back to the tab: `visibilitychange` at the document, `hidden` false again. */
    visible() {
      document.hidden = false;
      docListeners.visibilitychange?.();
    },
    /** The tab goes to the background — iOS suspends one there, so the page dials nothing. */
    hide: () => void (document.hidden = true),
    /** FIRE A DOCUMENT EVENT — `pointerdown`, `keydown` — the way the browser would. */
    doc: (name: string, e?: DocEvent) => void docListeners[name]?.(e),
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
    /** WHAT THE PAGE HAS ASKED, in order: an event and its data, and nothing about how it travelled. */
    asked: () => asked.map((a) => ({ event: a.event, data: a.data })),
    /** The ADDRESS each request went to: `__event`, relative to this document. */
    urls: () => asked.map((a) => a.url),
    /** Let the page finish what it started. */
    settle,
    /** How many requests it has made — what a retry ladder is counted in. */
    attempts: () => asked.length,
    /**
     * THE APP ANSWERS, and `over` is the state it answers WITH.
     *
     * `showing` is in EVERY frame rules.ts sends, and it is how a test says the app remembers a task: that
     * field is the whole of how a page which connects LATE — or reloads, or comes back to the panel — opens
     * what the app remembers, because the action that selected it was never replayed to this page.
     *
     * A read already in flight is the one answered (that is the load); a page that has finished reading is
     * TOLD something changed, which is the only way an app moves a page now (`p.changed`).
     */
    async connect(over: Record<string, unknown> = {}) {
      app.up = true;
      app.over = { ...over };
      const waiting = held;
      held = [];
      if (waiting.length > 0) { for (const go of waiting) go(); }
      else docListeners["loom/app-changed"]?.();
      await settle();
    },
    /** AN UNREADABLE BOARD, on the next read — the app's read failed, and the page must not draw it as empty. */
    async fail(reason: string) {
      app.up = true;
      app.over = {};
      app.next = {
        action: "board",
        data: {
          board: "board",
          at: "2026-10-05T03:00:00.000Z",
          records: [],
          showing: null,
          error: reason,
        },
      };
      const waiting = held;
      held = [];
      if (waiting.length > 0) { for (const go of waiting) go(); }
      else docListeners["loom/app-changed"]?.();
      await settle();
    },
    /**
     * SOMETHING CHANGED IN THE APP, and the page is told the way the panel tells it: ONE document event, no
     * data, no id. That is what `workers.board.send({action:"select", …})` reaches a page as now — the app's
     * `rules.action` folds it into state, and the next read carries it.
     */
    /**
     * SOMETHING CHANGED IN THE APP, and the page is told the way the panel tells it: ONE document event
     * with the NAMES of the parts the app changed as its `detail` (`rules.ts` `parts`), no id and no
     * payload (card t20261024-061052-2740).
     *
     * `parts` is that list: pass an array to name parts, `[]` for "named, and nothing moved", and NO
     * ARGUMENT AT ALL for a push that names none — which a page must read for, exactly as before names
     * existed.
     */
    async changed(over: Record<string, unknown> = {}, parts?: string[], rev?: number | null) {
      if (app.up !== false && app.up !== "pending") app.up = true;
      app.over = { ...over };
      const detail: { parts?: string[]; rev?: number | null } = {};
      if (parts !== undefined) detail.parts = parts;
      if (rev !== undefined) detail.rev = rev;
      docListeners["loom/app-changed"]?.({ detail });
      await settle();
    },
    /** THE APP IS GONE: every request from here on fails, in these words. */
    drop(why = "the connection dropped") {
      app.up = false;
      app.why = why;
    },
    /** THE APP HAS NOT ANSWERED YET: a request stays in flight, which is the page's "reading" state. */
    hold() {
      app.up = "pending";
    },
    /** An answer for the NEXT request that is not the board — a `player_left` a test wants to place itself. */
    async answers(frame: Record<string, unknown>) {
      app.next = frame;
      await settle();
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
  // THE ADDRESS IS RELATIVE TO THIS DOCUMENT: one path, the same on the machine and at the edge, so no host,
  // no port, no session id and no app name is spelled in it anywhere.
  assertEquals(p.urls(), ["__event"], "the app is asked at its own data path");
  assertEquals(
    p.asked().map((a) => a.event),
    ["ready"],
    "one read, in flight, and not asked again until it is answered",
  );
  await p.connect();
  assertEquals(p.asked(), [{ event: "ready", data: {} }], "answered, and nothing was asked twice");
  // The board itself is drawn from the frame the rules sent...
  assertEquals(p.rows().length, BOARD.length);
  // ...and READING a record is arithmetic: the click below opens a detail, and the ONE thing it sends is
  // which task the human is looking at. That fact belongs to the APP — it is what a page that connects
  // later is handed — so it is an event like `refresh` is: one rule, about a millisecond, no turn.
  p.rows()[0].fire("click");
  // THE DETAIL IS OPEN AT ONCE, drawn from the ROW — its title, its state and its tags are in the frame the
  // list was drawn from, so the thing a person pressed is answered by the next paint.
  assertEquals(p.els("detail").hidden, false);
  assertEquals(p.asked()[1], { event: "showing", data: { id: BOARD[0].id } });
  // **AND THE BRIEF IS ITS OWN REQUEST** (t20261024-052218-0bb3): the row is a summary, so a click costs
  // exactly two mechanical events — the selection, which is the app's fact, and the card, which is the
  // brief. Neither is a turn, and neither is the list's frame being asked for more than a row.
  assertEquals(p.asked()[2], { event: "card", data: { id: BOARD[0].id } });
  assertEquals(p.asked().length, 3, "two events, both mechanical, and no turn");
});

Deno.test("board page: grouped by state, ONLY open and claimed expanded, and the rest one click away", async () => {
  const p = await runPage();
  await p.connect();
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

Deno.test(
  "board page: search narrows the LIST and the headings, over title AND body — ANSWERED BY THE APP",
  async () => {
    const p = await runPage();
    await p.connect();
    const before = p.attempts();

    // **A WORD THAT APPEARS ONLY IN THE BODY STILL FINDS THE RECORD, AND THE PAGE DOES NOT HAVE THE BODY.**
    // That is the whole risk of this change (t20261024-052218-0bb3): the query goes to the app, which reads
    // the record off disk (`rules.ts` `matches`), and what comes back is the ids that match. The fixture's
    // second record says "zanzibar" in its `why` and in an acceptance criterion — in its title, never.
    p.type("zanzibar");
    await p.settle();
    assertEquals(p.rows().length, 1);
    assertStringIncludes(p.rows()[0].text(), "Searchable by its BODY alone");
    // A GROUP WITH NO MATCH IS NOT DRAWN AT ALL, and the one that matches is forced open — a heading over
    // an empty list is noise while somebody is narrowing 75 records down.
    assertEquals(p.groups().map(p.groupState), ["open"]);
    assertEquals(p.groups()[0].open, true);
    assertStringIncludes(p.groups()[0].children[0].text(), "(1 of 2)");

    // EVERY WORD HAS TO APPEAR, so two words narrow rather than widen.
    p.type("zanzibar body");
    await p.settle();
    assertEquals(p.rows().length, 1);
    p.type("zanzibar nothinglikethis");
    await p.settle();
    assertEquals(p.rows().length, 0);
    assertStringIncludes(p.els("list").text(), "no record matches");

    p.type("");
    await p.settle();
    assertEquals(p.rows().length, BOARD.length);

    // **THE MECHANISM THIS TEST USED TO PIN IS GONE, SO ITS ASSERTION IS REPLACED AND NOT DELETED.** It read
    // `assertEquals(p.attempts(), before, "searching asked the app NOTHING: it is arithmetic over the frame
    // the rules sent")` — and that arithmetic is exactly what needed every card's TEXT in the frame. What is
    // asserted instead is the same property from the side that now holds it: a keystroke costs one
    // MECHANICAL request (never a turn), the query is what travels, and the answer is IDS, not a corpus.
    const searched = p.asked().slice(before);
    assertEquals(
      searched.map((a) => a.event),
      ["search", "search", "search"],
      "one request per narrowing keystroke, and nothing else",
    );
    assertEquals(searched[0].data, { q: "zanzibar" }, "the query is the whole request");
    assertEquals(searched[1].data, { q: "zanzibar body" });
    assertEquals(searched[2].data, { q: "zanzibar nothinglikethis" });
    assertEquals(
      p.attempts(),
      before + 3,
      "clearing the box asks nothing at all: with no filter there is nothing to answer",
    );

    // **AND A RE-READ WHILE THE BOX HAS A QUERY RE-ASKS IT**: the ids this page holds are an ANSWER, and new
    // rows are not what they were computed from — a filter left alone would keep showing a card that no
    // longer matches, or hide one that now does.
    p.type("zanzibar");
    await p.settle();
    const beforeRe = p.attempts();
    await p.changed();
    assertEquals(p.asked().slice(beforeRe).map((a) => a.event), ["ready", "search"]);
    assertEquals(
      p.rows().length,
      1,
      "the filter survives the re-read, and it is still the query's",
    );
  },
);

Deno.test("board page: the search finds a record by its ID — the short suffix and the whole id", async () => {
  const p = await runPage();
  await p.connect();

  // A RECORD IS QUOTED BY ITS SHORT ID — "97d6", "589e" — which is the one thing a person or an agent
  // says to point at a card, and a filter over the title and the body alone cannot answer it. A
  // SUBSTRING of the id is enough: `bbbb` is the tail of t20261005-010000-bbbb and of nothing else here.
  p.type("bbbb");
  await p.settle();
  assertEquals(p.rows().length, 1);
  assertStringIncludes(p.rows()[0].text(), "Searchable by its BODY alone");
  // The id is folded with the rest, so case does not matter here either.
  p.type("BBBB");
  await p.settle();
  assertEquals(p.rows().length, 1, "a short id is found whatever case it is typed in");

  // AND THE WHOLE ID WORKS THE SAME WAY, which is the other half of the same substring claim.
  p.type("t20261005-010000-cccc");
  await p.settle();
  assertEquals(p.rows().length, 1);
  assertStringIncludes(p.rows()[0].text(), "Taken");

  // AN ID NOBODY HAS IS AN EMPTY RESULT, and the sentence left in the list names what was searched:
  // a hint that said only "its title or body" is what sent somebody looking for a card that was there.
  p.type("0000-dead");
  await p.settle();
  assertEquals(p.rows().length, 0);
  const said = p.els("list").text();
  // AN EMPTY RESULT IS EXPLAINED WHERE THE ROWS WOULD BE -- a hint, not a blank list. Which words it
  // uses (and that it names what was searched) is copy; that there is one is the behaviour.
  assert(said.trim() !== "", "the empty result leaves a hint in the list");
});

Deno.test("board page: tags are visible on the ROW, and the detail is the whole brief", async () => {
  const p = await runPage();
  await p.connect();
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
  // THE ROW'S FACTS ARE ON SCREEN BEFORE THE CARD ARRIVES, and the card is one request away: what a person
  // pressed is answered immediately, and the brief fills in when the app answers (t20261024-052218-0bb3).
  assertStringIncludes(detail.text(), "Taken", "the title comes from the row, at once");
  assertStringIncludes(detail.text(), "reading this card");
  await p.settle();
  const shown = detail.text();
  assertEquals(shown.includes("reading this card"), false, "and it is not said for ever");
  assertStringIncludes(shown, "why it exists", "the brief arrived, in the card's own request");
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
  await p.connect();
  const open = async (title: string) => {
    (p.rows().find((r) => r.text().includes(title)) as El).fire("click");
    await p.settle();
  };
  await open("Taken");

  // A TASK ID IS A BUTTON AND NOT AN ANCHOR: there is no href in it for the sandbox to follow.
  const known = p.els("detail").all().find((n) =>
    n.tag === "<button>" && n.text() === "t20261005-010000-aaaa"
  ) as El;
  assertEquals(known.href, "", "a task id is not something to navigate to");
  const sent = p.attempts();
  known.fire("click");
  await p.settle();

  // AND IT OPENS THAT TASK: the same detail a click on its own row gives, the list behind it, nobody
  // reached, nothing navigated. This is the whole point of the exercise — the fix for a card id that used
  // to load a 404 into this frame and take the app with it.
  assertEquals(p.els("list").hidden, true);
  assertStringIncludes(p.els("detail").text(), "A task");
  // **"NOTHING SENT" IS NOW "ONE REQUEST, AND IT IS THE CARD"** (t20261024-052218-0bb3): the detail's brief
  // is read when somebody opens a card, so a link that opens one asks for it. What the old assertion
  // proved — that a link value reaches NOBODY, and no turn is spent — is what the two below prove: the only
  // thing that travelled is the card of the task just opened.
  assertEquals(p.attempts(), sent + 1, "opening a task reaches nobody");
  assertEquals(p.asked()[sent], { event: "card", data: { id: "t20261005-010000-aaaa" } });
  assertEquals(p.reloads(), 0, "and nothing navigated");

  // AN ID THE LAST READ DOES NOT HOLD IS SAID IN THE NOTE, and the view stays where it was — the same
  // answer `action: "select"` gives, because it is the same call.
  p.els("back").fire("click");
  await p.settle();
  await open("Taken");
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

Deno.test("board page: the agent can point it at ONE task, and it arrives as a RE-READ", async () => {
  const p = await runPage();
  await p.connect();
  const before = p.attempts();
  const want = BOARD[1];
  // **THE POINTING IS A STATE CHANGE, SO IT ARRIVES AS A RE-READ.** `workers.board.send({action:"select",
  // data:{id}})` folds into the app's state (`rules.action` -> `remember`), the app pushes, the panel says
  // "changed", and the frame this page reads back carries `showing`. The page never hears the word `select`.
  await p.changed({ showing: want.id });
  assertEquals(p.els("detail").hidden, false, "the detail opens, as a click on the row would");
  assertEquals(p.els("list").hidden, true);
  assertStringIncludes(p.els("detail").text(), String(want.title));
  // **TWO REQUESTS, AND BOTH ARE READS**: the list (whose frame no longer carries a body) and then the card
  // the frame says to show. The old number here was one, because the frame carried the brief itself.
  assertEquals(p.attempts(), before + 2, "the list, then the card the frame said to show");
  assertEquals(p.asked()[p.attempts() - 1], { event: "card", data: { id: want.id } });

  // **AND AN ID THE BOARD DOES NOT HOLD NOW MOVES NOTHING AND SAYS NOTHING — SAY IT PLAINLY.** The app's own
  // `remember` refuses an id that is not on the board (`rules.ts` `onTheBoard`), so `showing` never becomes
  // it. Before this, a pushed `select` reached the page and the page printed "no task … on the board"; with
  // no socket there is no frame to carry that sentence, and the app is the one that decides. What a person
  // sees is unchanged in the way that matters: the card they were reading stays open.
  await p.changed({ showing: want.id });
  assertStringIncludes(p.els("detail").text(), String(want.title));
});

Deno.test("board page: a page that connects LATE opens the task the app REMEMBERS, not the list", async () => {
  const p = await runPage();
  const want = BOARD[1];
  // The frame carries `showing`, and that is the whole of the sync: whatever selected this task was sent
  // BEFORE this page existed, and an action is never replayed to a page that was not there for it.
  await p.connect({ showing: want.id });
  assertEquals(p.els("detail").hidden, false, "the detail is open from the frame, not by a click");
  assertEquals(p.els("list").hidden, true);
  assertStringIncludes(p.els("detail").text(), String(want.title));
  assertEquals(
    p.attempts(),
    2,
    "the load's read, and the card it said to show — the frame already said WHICH card, not what is in it",
  );
  // A remembered task the board no longer holds draws the LIST rather than an empty detail. Nothing is
  // said about it, because this page knows only what is in the frame — and the app's own remembering is
  // checked against the board at the moment it is told (rules.ts, `onTheBoard`).
  await p.connect({ showing: "t-not-a-card" });
  assertEquals(p.els("detail").hidden, true);
  assertEquals(p.els("list").hidden, false);
});

Deno.test("board page: the human's own choice is REPORTED — a row, and the way back to the list", async () => {
  const p = await runPage();
  await p.connect();
  const before = p.attempts();
  const want = BOARD[1];
  p.rows().find((row) => row.text().includes(String(want.title)))?.fire("click");
  assertStringIncludes(p.els("detail").text(), String(want.title));
  assertEquals(p.asked()[before], { event: "showing", data: { id: want.id } });
  // AND THE CARD IS ASKED FOR BESIDE THE SELECTION — the click is two mechanical events and no turn.
  assertEquals(p.asked()[before + 1], { event: "card", data: { id: want.id } });
  // BACK TO THE LIST IS A CHOICE TOO: the app stops remembering the task, so the next page to connect is
  // handed the list the human is looking at rather than the task they left.
  p.els("back").fire("click");
  assertEquals(p.asked()[before + 2], { event: "showing", data: { id: null } });
  assertEquals(p.els("list").hidden, false);
});

Deno.test("board page: Refresh and Close are its two BUTTONS, and an unreadable board is said, not drawn empty", async () => {
  const p = await runPage();
  await p.connect();
  p.els("refresh").fire("click");
  await p.settle();
  assertEquals(p.asked().map((a) => a.event), ["ready", "refresh"]);
  assertEquals(p.reloads(), 0, "nothing navigated");

  // AN UNREADABLE BOARD IS SAID OUT LOUD rather than drawn as an empty one, which is the difference
  // between "there is nothing to do" and "nobody knows what there is to do".
  await p.fail("record /w/board/open/not-a-record.md has no complete front matter");
  assertStringIncludes(p.els("note").text(), "not-a-record.md");
  assertEquals(p.els("note").classList.contains("bad"), true);
  // **AND THE ROWS STAY** (card t20261025-051703-9964). This assertion used to read `0`: the frame that
  // could not be read was assigned like any other, and a board somebody was reading became one sentence
  // over nothing. The last read is what the board said, so it is still on the screen and the failure is
  // drawn beside it — the same rule the block below asserts from the other side.
  assertEquals(p.rows().length, BOARD.length, "the last read is still on the screen");

  // THE PAGE'S CLOSE, ANSWERED `detached` (an app that only detaches — an older server; the REAL board
  // now ends, and the farewell test below is that end): the page says what it CANNOT do — edit or save —
  // and never what it can, and it stays INTERACTIVE, because that app is alive and answers the next read.
  p.els("close").fire("click");
  await p.settle();
  assertEquals(p.asked().map((a) => a.event), ["ready", "refresh", "ready", "close"]);
  assertEquals(
    p.els("body").classList.contains("dead"),
    false,
    "the app did not end; the page is not dead",
  );
  assert(
    p.els("note").text().trim() !== "",
    "the page says what it can no longer do, where a person is looking",
  );
  // AND THE PAGE STILL WORKS: a refresh after the detach is answered, not a 404.
  p.els("refresh").fire("click");
  await p.settle();
  assertEquals(p.rows().length, BOARD.length, "the board is still being served");
});

/**
 * THE FAREWELL IS WHAT A CLOSE ENDS WITH NOW (card t20261027-025619-fb7e): `player_left` rides on the
 * request the page asked while the app ended (`channel.ts` `unmount`), so the page that pressed Close is
 * TOLD — the terminal sentence, with the reason — instead of inferring it from a 404. The test above is
 * the other frame: an app that only detaches (`detached`), which the page still handles by closing
 * locally and saying what it cannot do.
 */
Deno.test("board page: a farewell riding on a request draws the terminal state, with the reason", async () => {
  const p = await runPage();
  await p.connect();
  // THE FAREWELL IS PLACED FOR THE NEXT REQUEST, which the refresh press makes: a page receives this frame
  // only as the answer to something it asked while the app was ending.
  await p.answers({
    action: "player_left",
    data: { app: "board", reason: "the agent unmounted this app" },
  });
  p.els("refresh").fire("click");
  await p.settle();
  assertEquals(p.els("body").classList.contains("dead"), true, "the app is over");
  assertStringIncludes(p.els("note").text(), "the agent unmounted this app");
});

/**
 * **THE MENU CLOSES ON THE PRESS THAT LANDS ELSEWHERE, AND ON ESCAPE — which a native `<details>` does not
 * do** (card t20261021-063446-f637: "the menu inside an app does not collapse when he clicks elsewhere"). The
 * disclosure is still the browser's, and the look is still shared/theme.ts's; these two lines of menu logic
 * are the page's, because a stylesheet cannot listen. The VIEWER's page has had the outside press since it was
 * written and this one had neither -- so a press on the card, the search box or the page background left the
 * menu hanging over the board.
 *
 * WHAT A RIG CANNOT ASK, said rather than implied: the fake document has no tree, so `contains` answers
 * nothing here and a press INSIDE the menu is indistinguishable from one outside it. That half is pinned by
 * reading the source (`menu.contains`, below) and by eye in a real browser.
 *
 * MUTANTS, each confirmed to fail here: the pointerdown listener dropped (the board keeps its menu open over
 * whatever the person clicks); the Escape listener dropped; the containment test dropped, so a press on a
 * menu ROW closes the menu before the row's own handler runs.
 */
Deno.test("board page: a press anywhere but the menu shuts it, and so does Escape", async () => {
  const p = await runPage();
  const menu = p.els("menu");
  // NOTHING IS OPEN TO BEGIN WITH, and a press must not invent one.
  p.doc("pointerdown", { target: p.els("q") });
  assertEquals(menu.open, false, "a press with the menu shut changes nothing");

  // OPENED THE WAY THE BROWSER OPENS IT — the page has no code that opens this menu, on purpose.
  menu.open = true;
  p.doc("pointerdown", { target: p.els("q") });
  assertEquals(menu.open, false, "a press on the search box shuts the menu");

  menu.open = true;
  p.doc("pointerdown", { target: p.els("body") });
  assertEquals(menu.open, false, "and one on the page itself");

  // ESCAPE, which the element does not answer either.
  menu.open = true;
  p.doc("keydown", { key: "Escape" });
  assertEquals(menu.open, false, "Escape shuts the menu");
  p.doc("keydown", { key: "a" });
  assertEquals(menu.open, false, "and it is not a key-eater: nothing is open, nothing changes");

  // THE HALF THE RIG CANNOT RUN, read out of the source: a press the menu CONTAINS is left to the menu.
  const src = await Deno.readTextFile(LIB + "src/app.js");
  assert(src.includes("menu.contains"), "the press that lands INSIDE the menu must not close it");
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
  const html = await Deno.readTextFile(LIB + "src/index.html");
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
  // THE TWO LINES ARE STILL CLIPPED RATHER THAN WRAPPED, which is what makes an ellipsis a shape and not a
  // decoration: the rules are the sheet the page links (src/board.css), so they are read from there.
  const css = (await ownCss(LIB + "src/index.html")).sheet;
  assertStringIncludes(css, "text-overflow: ellipsis");
  assertStringIncludes(css, "white-space: nowrap");

  const p = await runPage();
  await p.connect();
  const count = p.els("count");
  assertStringIncludes(count.text(), BOARD.length + " tasks");
  assertEquals(count.title, count.text(), "the counts line has its full text in title");
  const note = p.els("note");
  assertStringIncludes(note.text(), "read ");
  assertEquals(note.title, note.text(), "the note line has its full text in title");
  p.fail("record /w/board/open/not-a-record.md has no complete front matter");
  assertEquals(p.els("note").title, p.els("note").text());

  // EVERY ROW's facts line is one line too, and keeps its full text in title.
  await p.connect();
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
// That measurement is in `src/app.js`; what is asserted here is the arithmetic between the address and
// `selectedId` — which is the app's fact, and the address is only ever a view of it.

Deno.test("board page: an address names ONE card, and it opens on the frame that brings the board", async () => {
  const want = BOARD[1];
  for (
    const [form, address] of [["?id=", "?id=" + want.id], ["#", "#" + want.id]] as const
  ) {
    const p = await runPage(address);
    // THE ADDRESS IS A FACT OF THE PAGE, so it is on the page before anything is read.
    assertStringIncludes(p.els("addr").text(), "address http://127.0.0.1:9/session/w1/app/board/");
    assertStringIncludes(
      p.els("addr").text(),
      address,
      form + ": the line is the address handed to it",
    );
    // AND NOTHING IS OPENED BEFORE THE BOARD ARRIVES: an id is opened AGAINST records, so the first frame
    // is the first moment it can be — which is why the claim is still unspent here.
    assertEquals(
      p.attempts(),
      1,
      form + ": only the load's read, and it has not been answered yet",
    );
    await p.connect();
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
    // and the state has to catch up with it. THREE REQUESTS, and the middle one is the change: the frame
    // said which card to show and not what is in it, so the card is read — before the selection is
    // reported, because the page opens what the address named and then says where it went.
    assertEquals(p.asked(), [
      { event: "ready", data: {} },
      { event: "card", data: { id: want.id } },
      { event: "showing", data: { id: want.id } },
    ]);
    // ONE form is WRITTEN whichever way it arrived, and a claim already written that way writes nothing.
    assertEquals(p.at(), "/session/w1/app/board/?id=" + want.id);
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
  await p.connect();
  assertStringIncludes(p.els("note").text(), "t20261009-000000-dead");
  assertEquals(p.els("list").hidden, false, "the view stays on the list");
  assertEquals(p.els("detail").hidden, true);
  assertEquals(
    p.asked().map((a) => a.event),
    ["ready"],
    "and nobody is told about a card nobody can see",
  );
  assertEquals(
    p.at(),
    "/session/w1/app/board/",
    "the address is a view: it stops naming a card that is not showing",
  );
  assertEquals(p.address.calls.map((c) => c.how), ["replaceState"]);

  // A READ THAT FAILED IS NOT A FRAME THE ADDRESS CAN BE OPENED AGAINST: nothing is known about the board,
  // so the claim WAITS rather than saying a card is not there, and the failed read keeps its own note.
  const broken = await runPage("?id=" + BOARD[1].id);
  await broken.fail("record /w/board/open/not-a-record.md has no complete front matter");
  assertStringIncludes(broken.els("note").text(), "not-a-record.md");
  assertEquals(broken.els("note").text().includes("no task"), false);
  assertEquals(broken.at(), "/session/w1/app/board/?id=" + BOARD[1].id, "the address still holds");
  assertEquals(broken.asked().map((a) => a.event), ["ready"], "and nobody is told anything yet");
  // AND THE NEXT FRAME THAT CAN ANSWER SPENDS IT.
  await broken.connect();
  assertEquals(broken.els("detail").hidden, false);
  assertStringIncludes(broken.els("detail").text(), String(BOARD[1].title));

  // AND A LATER FRAME CAN TAKE THE SELECTION AWAY — the card moved off the board, or the app was told to
  // remember one the board does not hold: the page draws the LIST, and the address goes with it.
  const later = await runPage("?id=" + BOARD[1].id);
  later.connect();
  assertEquals(later.at(), "/session/w1/app/board/?id=" + BOARD[1].id);
  await later.connect({ showing: "t-not-a-card" });
  assertEquals(later.els("list").hidden, false);
  assertEquals(later.els("detail").hidden, true);
  assertEquals(later.at(), "/session/w1/app/board/");
});

Deno.test("board page: the selection is WRITTEN BACK — a pick pushes, what the page is TOLD replaces", async () => {
  const p = await runPage();
  await p.connect();
  const first = BOARD[1];
  (p.rows().find((r) => r.text().includes(String(first.title))) as El).fire("click");
  assertEquals(p.address.calls, [{
    how: "pushState",
    url: "/session/w1/app/board/?id=" + first.id,
  }]);
  assertEquals(p.at(), "/session/w1/app/board/?id=" + first.id);

  // A CARD THE AGENT OPENS ARRIVES rather than being picked: the address is corrected IN PLACE, so a Back
  // after it returns to the card the human was looking at rather than to the agent's card.
  const second = BOARD[2];
  await p.changed({ showing: second.id });
  assertEquals(p.address.calls.map((c) => c.how), ["pushState", "replaceState"]);
  assertEquals(p.address.calls[1].url, "/session/w1/app/board/?id=" + second.id);

  // BACK TO THE LIST IS A CHOICE TOO, so it pushes the list's own address — no query at all.
  p.els("back").fire("click");
  assertEquals(p.address.calls.map((c) => c.how), ["pushState", "replaceState", "pushState"]);
  assertEquals(p.at(), "/session/w1/app/board/");

  // AND A RENDER THAT CHANGED NOTHING WRITES NOTHING: three lines of typing and a Refresh must not leave
  // three entries in anybody's history.
  p.type("zanzibar");
  p.type("");
  p.els("refresh").fire("click");
  assertEquals(p.address.calls.length, 3, "the address is written when it changes, and only then");
});

Deno.test("board page: Back and Forward are FOLLOWED — the address opens what it names, and the app is told", async () => {
  const p = await runPage();
  await p.connect();
  const card = BOARD[1];
  (p.rows().find((r) => r.text().includes(String(card.title))) as El).fire("click");
  p.els("back").fire("click");
  assertEquals(p.els("list").hidden, false);

  // BACK, on an address that names the card the human was looking at: it opens, and the app is told where
  // they went — exactly what a click on the row would have sent.
  p.go("?id=" + card.id);
  assertEquals(p.els("detail").hidden, false);
  assertStringIncludes(p.els("detail").text(), String(card.title));
  assertEquals(p.asked()[p.asked().length - 1], { event: "showing", data: { id: card.id } });

  // BACK PAST EVERY CARD, or an address that names none: the list, and the app is told that too.
  p.go("");
  assertEquals(p.els("list").hidden, false);
  assertEquals(p.asked()[p.asked().length - 1], { event: "showing", data: { id: null } });

  // AN ID THE BOARD DOES NOT HOLD cannot stay in the address of a page that is not showing it.
  p.go("?id=t-nope");
  assertStringIncludes(p.els("note").text(), "t-nope");
  assertEquals(p.at(), "/session/w1/app/board/");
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
  await p.connect();
  (p.rows().find((r) => r.text().includes(String(card.title))) as El).fire("click");
  p.go("?id=" + BOARD[2].id);
  p.go("");
  p.type("zanzibar");
  p.els("refresh").fire("click");
  assertStringIncludes(p.els("addr").text(), "address http://127.0.0.1:9/session/w1/app/board/");
  assertEquals(p.navigations(), []);
  assertEquals(p.reloads(), 0);
});

// ── the card's markdown, RENDERED, with the record's own text kept beside it ─────────────────────────
//
// A reader reported (Xiaohu, 2026-10-10, twice, with screenshots) that a card's detail shows `**bold**`,
// a `- item` and a `code` run EXACTLY as they are typed. The fix is not a renderer: `why` and each
// `acceptance` item ARE markdown strings, and the SHARED renderer — `loom/library/file-viewer/render.ts`,
// the one the file viewer's view mode already uses — runs over them in `rules.ts`, so a frame carries the
// HTML BESIDE the record's text. The text stays because the SEARCH reads it — `rules.ts` `matches` runs
// over `why` and `acceptance` off the record on disk (`t20261024-052218-0bb3` moved it there from app.js) —
// and the page only ever INJECTS what the server rendered.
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

Deno.test("board rules: a card's frame carries its markdown RENDERED, and its own text unchanged", async () => {
  const dir = await scratchDir("board-md-");
  try {
    const made = await create({
      dir,
      title: "Rendered",
      why: MD_WHY,
      acceptance: [MD_ACCEPT, "plain"],
    });
    // THE CARD, not the list: the frame that carries a body is the one somebody asked for by opening it
    // (t20261024-052218-0bb3), and this is the frame whose HTML the page injects.
    const rec = cardFrame(dir, made.id).record as Record<string, unknown>;
    assertEquals(
      (boardFrame(dir).records as Array<Record<string, unknown>>)[0].whyHtml,
      undefined,
      "and the LIST's frame carries none of it",
    );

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
  const dir = await scratchDir("board-md-safe-");
  try {
    const made = await create({
      dir,
      title: "Hostile",
      why:
        "a <script>alert(1)</script>, an <img src=x onerror=alert(2)>, and a [link](javascript:alert(3))",
      acceptance: ["<b>not markup</b>"],
    });
    const rec = cardFrame(dir, made.id).record as Record<string, unknown>;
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
  const dir = await scratchDir("board-md-page-");
  try {
    await create({ dir, title: "A markdown card", why: MD_WHY, acceptance: [MD_ACCEPT] });
    await create({
      dir,
      title: "Something else entirely",
      why: "there is no emphasis or code in this one",
      acceptance: ["b"],
    });
    // THE RECORDS AS THE APP READS THEM — the FULL ones, because the page asks the app for a card and the
    // app answers with what is on disk. The list's frame carries rows of these; the BODY only ever arrives
    // in the `card` answer (t20261024-052218-0bb3).
    const records = readBoard(dir).records;
    const p = await runPage();
    await p.connect({ records });
    (p.rows().find((r) => r.text().includes("A markdown card")) as El).fire("click");
    await p.settle();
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

    // SEARCH STILL READS THE RECORD'S OWN WORDS, and this is the half that makes the body's move to the app
    // safe to spot: a query with the SYNTAX in it — a string the RENDERED HTML does not contain — still
    // finds the card, because the app matches the record's own text, off disk, and not the HTML it renders.
    // The other card is not a match.
    p.els("back").fire("click");
    p.type("**Bold**");
    await p.settle();
    assertEquals(p.rows().length, 1);
    assertStringIncludes(p.rows()[0].text(), "A markdown card");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

/**
 * **THE TWO FAILURES THIS CHANGE COULD HIDE, PINNED BY A TEST EACH.**
 *
 * The first is a detail that stops following its card: the list's frame no longer carries a body, so a
 * re-read of the LIST says nothing about what the open CARD now says — and a page that only re-read the
 * list would show a brief that is frozen at the moment somebody clicked it. The second is a search the app
 * could not answer, drawn as a search that found nothing: an empty list is exactly what a failed read looks
 * like, which is the one confusion this page is written against.
 */
Deno.test("board page: an open card follows its record, and a card the page moved on from is dropped", async () => {
  const p = await runPage();
  await p.connect();
  const want = BOARD[0];
  (p.rows().find((r) => r.text().includes(String(want.title))) as El).fire("click");
  await p.settle();
  assertStringIncludes(p.els("detail").text(), "why it exists", "the card as it is on disk now");

  // A CARD THAT CHANGES WHILE IT IS OPEN: the record is rewritten on disk, and the app pushes — the panel
  // says "changed", this page re-reads, and the re-read brings the ROW's facts and then the CARD.
  const rewritten = { ...want, why: "the NEW why, written while the card was open" };
  await p.changed({
    showing: want.id,
    records: BOARD.map((r) => (r.id === want.id ? rewritten : r)),
  });
  assertStringIncludes(p.els("detail").text(), "the NEW why");
  assertEquals(
    p.els("detail").text().includes("why it exists"),
    false,
    "the detail is the card that was just read, not the one it was given when it opened",
  );
  assertEquals(p.els("detail").hidden, false, "and it is still open");

  // **A CARD ANSWER FOR A CARD THE PAGE HAS MOVED ON FROM IS DROPPED**, which is what an asynchronous
  // detail needs: the answer carries the id it was asked FOR, so an answer about another card cannot draw
  // over the one being read. Here the page opens "Taken", whose links name another card, and the answer to
  // the click on that id is about a THIRD card.
  (p.rows().find((r) => r.text().includes("Taken")) as El).fire("click");
  await p.settle();
  const stranger = BOARD[3];
  await p.answers({
    action: "card",
    data: {
      board: "board",
      at: "2026-10-05T03:00:00.000Z",
      id: stranger.id,
      record: rendered(stranger),
    },
  });
  const known = p.els("detail").all().find((n) =>
    n.tag === "<button>" && n.text() === "t20261005-010000-aaaa"
  ) as El;
  known.fire("click");
  await p.settle();
  assertStringIncludes(p.els("detail").text(), "A task", "the card the click asked for");
  assertEquals(
    p.els("detail").text().includes("Finished"),
    false,
    "the answer was about another card, and it must not be drawn",
  );
  assertEquals(
    p.els("detail").text().includes("reading this card"),
    true,
    "so the card the page asked for is still being read",
  );

  // AND A CARD THE APP ANSWERS WITH NOTHING IS SAID, not drawn as a card with no fields: the id was on the
  // board when the row was drawn and is gone by the time the card is read (it moved between the two reads),
  // which is the one moment the two halves of this split can disagree.
  (p.rows().find((r) => r.text().includes("Taken")) as El).fire("click");
  await p.settle();
  await p.answers({
    action: "card",
    data: {
      board: "board",
      at: "2026-10-05T03:00:00.000Z",
      id: "t20261005-010000-aaaa",
      record: null,
    },
  });
  const gone = p.els("detail").all().find((n) =>
    n.tag === "<button>" && n.text() === "t20261005-010000-aaaa"
  ) as El;
  gone.fire("click");
  await p.settle();
  assertStringIncludes(p.els("detail").text(), "no longer on the board");
  assertStringIncludes(p.els("note").text(), "no task");
});

Deno.test("board page: a search the app could not answer is SAID, never drawn as 'no record matches'", async () => {
  const p = await runPage();
  await p.connect();
  await p.answers({
    action: "search",
    data: {
      board: "board",
      at: "2026-10-05T03:00:00.000Z",
      q: "zanzibar",
      ids: [],
      error: "record /w/board/open/not-a-record.md has no complete front matter",
    },
  });
  p.type("zanzibar");
  await p.settle();
  assertStringIncludes(p.els("note").text(), "not-a-record.md");
  assertStringIncludes(p.els("note").text(), "could not be read");
  assertEquals(p.els("note").classList.contains("bad"), true);
  // AND THE LIST IS NOT A RESULT: nothing was filtered out, because nothing was answered.
  assertEquals(p.els("list").text().includes("no record matches"), false);
  assertEquals(p.rows().length, BOARD.length, "the rows the page already had are still there");
});

// ── THE CHANNEL SAYS WHAT HAPPENED ────────────────────────────────────────────────────────────────────
//
// THE DEFECT THESE FOUR TESTS EXIST FOR, measured on a phone against a live loombot (2026-10-21): the page
// drew its chrome — "Tasks", Refresh, Close, the search box — and under them NOTHING. No cards, no error,
// no "connecting". A wrong or missing `window.loomApp.token`, a loombot that never spliced one in and a
// worker that is not registered all arrive at that one picture, which is indistinguishable from a board
// with nothing on it. A socket may fail; the page may not be SILENT about it. So what is pinned here is
// that each state is SAID, in words, where a person is looking — and that a closed socket is redialled by
// the page itself without costing the human the cards they can already read.

// **ONE TEST WAS DELETED HERE, AND THIS IS THE NOTE THAT SAYS SO.** "A page served WITHOUT a token says so,
// and dials nothing at all" pinned a page that presented no credential: it dialled no socket, said the token
// was missing, and pressed Refresh into that. THERE IS NO TOKEN IN THIS CONTRACT ANY MORE (`README.md`, "An
// app is FETCH-FIRST and has no socket"): the page presents nothing, posts to its own address, and is
// admitted by the session cookie on the machine and by the door's mark down the tunnel at the edge. So the
// refusal it described cannot happen, and no assertion of it would be about anything.
//
// WHAT REPLACED IT, stated rather than implied: the part that was about a CREDENTIAL has no replacement and
// needs none — the other part, "a page that cannot reach its app says so where a person is looking, and a
// board nobody could read must not look like a board that was read and found empty", is the test below.
// The rest of the family — the states, the words in two places, the ladder, an empty board never sounding
// like a page that failed — is the two tests after it, with every assertion they had.
Deno.test("board page: a verb pressed while the app is not answering is SAID, not swallowed", async () => {
  const p = await runPage();
  p.drop();
  p.els("refresh").fire("click");
  await p.settle();
  // THE LINE IS ON THE PAGE, not in a console nobody reads — which is the whole of the defect this family
  // of tests exists for (a phone, 2026-10-21: chrome drawn, nothing under it, no word about why).
  assertEquals(p.els("channel").hidden, false);
  assertEquals(p.els("channel").classList.contains("bad"), true, "and it is drawn as a fault");
  // The fault class asserted above IS the claim; the words in the line are copy.
  // AND WHERE THE CARDS WOULD BE, because that is where the person looked and found nothing.
  assertEquals(p.rows().length, 0);
  assert(p.els("list").text().trim() !== "", "the list says why there is nothing under the chrome");
  assertEquals(
    p.els("list").text().includes("this board is empty"),
    false,
    "an empty board is a DIFFERENT claim, and this page has not read one",
  );
});

Deno.test("board page: connecting, open, then NOT ANSWERING — said in both places, retried, cards kept", async () => {
  const p = await runPage();
  // BEFORE IT IS ANSWERED the page knows it is waiting and says so — the state the phone never showed.
  assertEquals(p.els("channel").hidden, false);
  // WAITING IS A STATE, not a sentence: one read in flight, and a placeholder where the cards will go.
  assertEquals(p.attempts(), 1, "the first read is in flight and unanswered");
  assert(p.els("list").text().trim() !== "", "the list is not blank while it waits");
  assertEquals(
    p.els("list").text().includes("this board is empty"),
    false,
    "nothing has been read yet, so nothing may be claimed about the board",
  );

  await p.connect();
  // OPEN: the channel line has NOTHING to say and `#note` says what was read. That silence is the healthy
  // case's signature, and it is what the empty board below is told apart BY.
  assertEquals(p.els("channel").hidden, true, "an open channel says nothing about itself");
  assertEquals(p.els("channel").text(), "");
  assertEquals(p.rows().length, BOARD.length);

  // **THE APP GOES AWAY, AND THE PAGE FINDS OUT BY ASKING.** A page with no socket cannot be TOLD — the
  // press below is the read that discovers it, and that is the design's stated cost rather than a gap. The
  // words are the network's own ("the connection dropped" is what a browser says for this), passed through
  // rather than replaced by a guess.
  p.drop();
  p.els("refresh").fire("click");
  await p.settle();
  assertEquals(p.els("channel").hidden, false);
  // The app's own words, passed through rather than replaced by a guess -- and a retry, as a number.
  assertStringIncludes(p.els("channel").text(), "the connection dropped");
  // AND A 503'S CHANNEL LINE CARRIES LOOMBOT'S OWN REASON, not only this page's sentence: the reason names
  // the actual cause and "the app is not answering" does not. ABSORBED from the test that used to pin this
  // state on its own (`board page: a 503 is NOT ANSWERING — said in both places, and retried`), which
  // re-asserted the retry and the kept cards this test already drives end to end.
  app.status = 503;
  app.why = "no player is connected to this app";
  p.els("refresh").fire("click");
  await p.settle();
  assertStringIncludes(p.els("channel").text(), "the app is not answering");
  assertStringIncludes(p.els("channel").text(), "no player is connected to this app");
  assertEquals(p.rows().length, BOARD.length, "and the board it read is still on screen");
  // BACK TO THE APP THAT IS THERE, and the ladder starts over - which is the assertion this block used to
  // end on, and it is still the test's own: one read that succeeds puts the ladder back at a second.
  app.status = 0;
  app.why = "";
  await p.connect();
  p.drop();
  p.els("refresh").fire("click");
  await p.settle();
  assertStringIncludes(p.els("channel").text(), "the connection dropped");
  assertEquals(p.clock.nextIn(), 1000, "the next attempt is a second away");
  assertEquals(p.els("body").classList.contains("dead"), true);
  // THE CARDS ARE NOT BLANKED: a failed read may not cost the human the board they were reading.
  assertEquals(p.rows().length, BOARD.length, "the last read stays on screen");
  assertEquals(
    p.els("list").text().includes("could not be read"),
    false,
    "and the list is not a failure's, because there is a board on it",
  );

  // AND IT ASKS AGAIN BY ITSELF, ON A LADDER THAT DOUBLES UP TO A CEILING — never hammering loombot.
  for (const wait of [1000, 2000, 4000, 8000, 15000, 15000]) {
    assertEquals(p.clock.nextIn(), wait, "the next read waits " + wait + "ms");
    const before = p.attempts();
    p.clock.tick(wait);
    await p.settle();
    assertEquals(p.attempts(), before + 1, "the timer asked");
    assertEquals(p.urls()[p.attempts() - 1], "__event", "at the same address, from the same page");
    assertEquals(p.els("channel").hidden, false, "and it says so rather than going quiet");
    assertStringIncludes(p.els("channel").text(), "the connection dropped");
  }

  // AND WHILE AN ATTEMPT IS IN FLIGHT the page says THAT, rather than leaving a failure line counting down
  // a timer that is no longer running — the state a dialling socket used to show, and the one a person sees
  // when the app is slow rather than gone.
  p.hold();
  p.clock.tick(15000);
  await p.settle();
  assertStringIncludes(p.els("channel").text(), "reading the board again");

  // A READ THAT SUCCEEDS PUTS THE LADDER BACK and re-reads at once: a page that comes back comes back with
  // the board, rather than with whatever was on screen when the app went.
  await p.connect();
  assertEquals(p.els("channel").hidden, true, "open again, and silent about it");
  assertEquals(p.rows().length, BOARD.length);
  p.drop();
  p.els("refresh").fire("click");
  await p.settle();
  assertEquals(p.clock.nextIn(), 1000, "the next failure starts the ladder at a second again");
});

// ── THE FOUR STATES, TOLD APART BY WHAT A PERSON READS ───────────────────────────────────────────────
//
// **A 404 AND A 503 ARE NOT THE SAME FACT, AND THE PAGE MUST NOT DRAW THEM ALIKE.** `loombot/routes.ts`
// answers `404 no such app: <name>` when the app is not registered — which is what `stopWorker`, a crash and
// the session ending all leave — and `503` when there is a registration but nobody answered the event. The
// first is the app being OVER; the second is a channel that is not answering, and only that one retries.
// The LADDER is what proves which one the page believes: a pending retry cannot be drawn by a page that
// thinks the app is gone.

Deno.test("board page: a 404 is the app being OVER — said once, and no retry that cannot land", async () => {
  const p = await runPage();
  await p.connect();
  const rows = p.rows().length;
  app.status = 404;
  p.els("refresh").fire("click");
  await p.settle();
  // ONE LINE, DRAWN AS THE FAULT IT IS, and the state the whole page is in.
  assertEquals(p.els("note").classList.contains("bad"), true);
  assertEquals(p.els("body").classList.contains("dead"), true, "the app is over");
  assertEquals(p.rows().length, rows, "the board that was read stays readable under it");
  assertEquals(p.clock.nextIn(), null, "an app that is over is not a channel to retry");
  assertEquals(p.els("channel").hidden, true, "and there is no second sentence about a channel");
  // AND IT STOPS ASKING, including on the panel's next "something changed": nothing is listening.
  const attempts = p.attempts();
  await p.changed();
  assertEquals(p.attempts(), attempts, "nothing is asked of an app that is over");
});

Deno.test("board page: an app that is GONE before anything was read says so where the cards would be", async () => {
  const p = await runPage();
  app.status = 404;
  await p.connect();
  // THE PLACEHOLDER IS THE ONLY THING ON A PAGE THAT NEVER READ: leaving it saying "connecting…" would be a
  // page that looks alive, which is the whole defect this family of tests exists for.
  assertEquals(p.rows().length, 0, "nothing was read");
  assert(p.els("list").text().trim() !== "", "and the list says why it is empty");
  assertEquals(p.clock.nextIn(), null, "and it is not retried either");
});

Deno.test("board page: an EMPTY board and a page that never connected do not say the same thing", async () => {
  const empty = await runPage();
  await empty.connect({ records: [] });
  assertEquals(empty.els("channel").hidden, true, "an open channel claims nothing about the board");
  assertEquals(empty.rows().length, 0, "an empty board has no rows");
  assert(empty.els("list").text().trim() !== "", "and its list says so where the cards would be");
  assertStringIncludes(empty.els("count").text(), "0 tasks");
  assertStringIncludes(empty.els("note").text(), "read 2026-10-05 03:00");

  // THE OTHER PAGE, read at the same place in its life: a socket that never opened. Its list must not say
  // what the empty board's says, and the two pages must not be able to be mistaken for each other.
  const off = await runPage();
  off.drop();
  off.els("refresh").fire("click");
  await off.settle();
  assertEquals(off.rows().length, 0);
  assert(off.els("list").text().trim() !== "");
  assertEquals(off.els("list").text().includes("this board is empty"), false);
  assertEquals(off.els("channel").hidden, false, "and the header says why, above the list");
  assert(
    empty.els("list").text() !== off.els("list").text(),
    "the two pages cannot say the same words",
  );
});

Deno.test("board page: the network back, or the person back at the tab, asks AT ONCE with a fresh ladder", async () => {
  const p = await runPage();
  await p.connect();
  // IT IS ASKING, NOT DIALING: a failed read is what starts the ladder, so the read that fails is the one a
  // person's own press makes.
  p.drop();
  p.els("refresh").fire("click");
  await p.settle();
  p.clock.tick(1000); // the first retry, a second later
  await p.settle();
  p.drop(); // and it fails again: the wait has grown
  assertEquals(p.clock.nextIn(), 2000);

  // THE NETWORK COMES BACK — a NEW reason to try, so the waiting timer is dropped and the read is NOW.
  const before = p.attempts();
  p.online();
  assertEquals(p.attempts(), before + 1, "the read happened on the event, not on the old timer");
  assertEquals(p.clock.pending(), 0, "and the timer that was waiting waited no longer");
  await p.settle();
  assertEquals(p.clock.nextIn(), 1000, "a new reason to try starts the ladder over");

  // AND A TAB NOBODY IS LOOKING AT ASKS NOTHING AT ALL: iOS suspends one mid-request, so the failure is
  // REMEMBERED rather than hammered — which is the phone case this page came from.
  await p.connect();
  p.hide();
  p.drop();
  p.els("refresh").fire("click");
  await p.settle();
  assertEquals(p.clock.pending(), 0, "a background tab asks nothing");
  assertEquals(p.els("channel").hidden, false, "but it does not go quiet about it");
  const hiddenAt = p.attempts();
  // THE APP IS SLOW RATHER THAN GONE for this half, so the state the wake produces is observable: a request
  // in flight, and the page saying it is reading.
  p.hold();
  p.visible();
  assertEquals(p.attempts(), hiddenAt + 1, "coming back to the tab asks at once");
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

/**
 * **A TASK'S STATUS CHANGE NEVER MOVES THE CARD A READER HAS OPEN** — Xiaohu's own fear, stated as a check
 * (card t20261024-061052-2740, acceptance 3, and the acceptance that matters most).
 *
 * The agent moves a task between states and tells the pages so: the app names `list` and nothing else
 * (`rules.ts` `refresh`). A page with a card open is drawing `card` and `shown`, so the notification costs
 * it NOTHING — no request, no redraw, no switching what it shows. That is not a guard somebody remembered
 * to write: `shown` is simply not among the names, so the thing that would have moved the page is not in
 * the message at all.
 */
Deno.test("board page: a status change in the list does not move the card a reader has open", async () => {
  const p = await runPage();
  const card = BOARD[1];
  await p.connect({ showing: card.id });
  assertStringIncludes(p.els("detail").text(), String(card.title), "the card never opened");
  const before = p.attempts();
  await p.changed({}, ["list"]);
  assertEquals(
    p.attempts(),
    before,
    "a list change must not make a page with a card open read: " + JSON.stringify(p.asked()),
  );
  assertStringIncludes(
    p.els("detail").text(),
    String(card.title),
    "the card the reader had open is gone",
  );
  assertEquals(p.els("detail").hidden, false, "the page went back to the list on a status change");
  // THE SAME CHANGE REACHES THE PAGE THAT IS DRAWING THE LIST, which is the half that proves the names are
  // not simply ignored: Back, then the same notification, and now it reads.
  p.els("back").fire("click");
  assertEquals(p.els("list").hidden, false);
  const onList = p.attempts();
  await p.changed({}, ["list"]);
  assertEquals(
    p.attempts(),
    onList + 1,
    "a list change must be read by a page showing the list: " + JSON.stringify(p.asked()),
  );
});

/**
 * **A NAME THIS PAGE DOES NOT KNOW MEANS READ** (card t20261024-061052-2740, acceptance 1) — the rule that
 * makes a name safe. It may be a part of an app newer than this page, and the page cannot tell that from a
 * part it does not draw, so it reads: a name can cost a request, never an update.
 */
Deno.test("board page: an unknown part name, and a push with no names, both mean read", async () => {
  const p = await runPage();
  await p.connect({ showing: BOARD[1].id });
  const before = p.attempts();
  await p.changed({}, ["q"]);
  assertEquals(
    p.attempts(),
    before + 1,
    "an unknown part name must be read, or a newer app goes unnoticed: " +
      JSON.stringify(p.asked()),
  );
  // AND A PUSH THAT NAMES NONE — an app written before parts, or a loombot that carries none — is read too,
  // which is exactly what every page did before any of this existed.
  const afterUnknown = p.attempts();
  await p.changed();
  assertEquals(
    p.attempts(),
    afterUnknown + 1,
    "a push with no names must be read: " + JSON.stringify(p.asked()),
  );
  // AN EMPTY LIST IS THE ONE ANSWER THAT COSTS NOTHING: the app named parts and says none of them moved.
  const afterNone = p.attempts();
  await p.changed({}, []);
  assertEquals(
    p.attempts(),
    afterNone,
    "an empty list says nothing a page draws moved: " + JSON.stringify(p.asked()),
  );
});

/**
 * **THE APP'S OWN RULES SAY WHICH PARTS EACH RESULT CHANGED** (card t20261024-061052-2740), asserted on the
 * shipped module rather than through a page: this is what the agent's `refresh` and `select` reach every
 * page as, and the names are the whole contract between the two halves.
 */
Deno.test("task board rules: the names a result carries, and `shown` is never in a data change", () => {
  // THE AGENT SAYS THE RECORDS CHANGED: `list`, and the pointer is NOT in it. This is the answer to "does a
  // status change force a page to switch what it shows" — the name that would do it is not in the message.
  assertEquals(action("refresh", {}, { showing: CARD.id })?.parts, ["list"]);
  // POINTING EVERY PAGE AT A TASK MOVES THE POINTER AND THE CARD WITH IT.
  assertEquals(action("select", { id: "elsewhere" }, { showing: CARD.id })?.parts, [
    "shown",
    "card",
  ]);
  // A PAGE REPORTING THE CARD ALREADY OPEN MOVES NOTHING — named, and empty, which a page can act on.
  assertEquals(event("showing", { id: CARD.id }, { showing: CARD.id })?.parts, []);
  // AND A READ NAMES NOTHING AT ALL: ten `ready`s are ten reads, and not one of them is a change.
  assertEquals(event("ready", {}, { showing: null })?.parts, undefined);
});

// ── THE LAST READ IS KEPT (card t20261025-051703-9964) ───────────────────────────────────────────────
//
// THE DEFECT, reported from a phone. The panel reloads an open frame when the app's version moves — and a
// restart of the app's MCP re-registers, so it moves — and every row this page held was a variable. What came
// back was an empty board plus a fetch, and when that fetch failed the report was "the app is not answering
// (Load failed) — retrying in 8s" over nothing at all, which is what a board with nothing on it looks like.
//
// THE THREE MUTANTS, each named where it is killed: a page that paints EMPTY first, a failure that CLEARS
// what is on screen, and a storage key SHARED between two sessions.

Deno.test("board page: a reload paints the last read BEFORE any answer, and says which read it is", async () => {
  const first = await runPage();
  await first.connect();
  assertEquals(first.rows().length, BOARD.length, "the board, read once");
  assertEquals(first.store.keys(), ["app:w1:board:read"], "kept under this app AND this session");
  // THE SAME BROWSER, A NEW DOCUMENT: the storage is the whole of what a reload keeps.
  const again = await runPage("", first.store);
  // NOTHING HAS ANSWERED — `runPage` leaves the first request in flight — and the board is already drawn.
  assertEquals(again.asked().length, 1, "the page still asks, and no answer has arrived");
  assertEquals(again.rows().length, BOARD.length, "mutant: a page that paints EMPTY first");
  assertStringIncludes(again.els("count").text(), BOARD.length + " tasks");
  // AND IT SAYS WHICH READ IT IS: a page drawing an old board in silence would be claiming a freshness it
  // has not got, which is the defect this whole section exists against.
  const note = again.els("note");
  // WHICH READ IT IS, as its timestamp; that it is the old one is the absence of the fresh note below.
  assertStringIncludes(note.text(), "2026-10-05 03:00");
  assertEquals(note.classList.contains("bad"), false, "an old read is not a fault");
  // THE ANSWER TAKES ITS PLACE, and the note goes back to naming the read that has just happened.
  await again.connect({ records: BOARD.slice(0, 2) });
  assertEquals(again.rows().length, 2);
  assertStringIncludes(again.els("note").text(), "read 2026-10-05 03:00");
  assertEquals(
    again.els("note").text().includes("the last read"),
    false,
    "a fresh read is not described as an old one",
  );
});

Deno.test("board page: a FAILED read never empties the screen — the rows stay, the failure beside them", async () => {
  const p = await runPage();
  await p.connect();
  const rows = p.rows().length;
  // (a) THE CHANNEL: the app stops answering. The next read fails, and what was read stays readable.
  p.drop("Load failed");
  p.els("refresh").fire("click");
  await p.settle();
  assertEquals(p.els("channel").hidden, false);
  assertEquals(p.els("channel").classList.contains("bad"), true, "drawn as the fault it is");
  assertEquals(p.els("body").classList.contains("dead"), true);
  assertEquals(p.rows().length, rows, "the rows are still on the screen");
  // (b) THE BOARD ITSELF: the app ANSWERS, and says the board could not be read. `rules.ts` sends
  // `records: []` WITH that error, and assigning that frame like any other is what a page that CLEARS does.
  await p.connect();
  p.answers({
    action: "board",
    data: {
      board: "board",
      at: "2026-10-05T03:00:00.000Z",
      records: [],
      showing: null,
      error: "the record /w/board/open/x.md has no complete front matter",
    },
  });
  p.els("refresh").fire("click");
  await p.settle();
  assertEquals(p.rows().length, rows, "mutant: a failure that CLEARS what is on screen");
  const note = p.els("note");
  // THE REASON THE APP GAVE, passed through (the frame's own words), and the rows kept -- asserted by
  // count above, which is what "what is below is the last read" was saying in a sentence.
  assertStringIncludes(note.text(), "no complete front matter");
  assertEquals(note.classList.contains("bad"), true, "and it is drawn as the fault it is");
  assertEquals(p.els("count").text().includes("0 tasks"), false, "not a count of nothing");
  // AND NOTHING ABOUT THAT FAILED READ IS KEPT: the next document paints the last one that WORKED.
  const again = await runPage("", p.store);
  assertEquals(again.rows().length, rows, "a failed read is not what a reload brings back");
});

Deno.test("board page: the kept read is ONE KEY PER APP AND SESSION — another session paints nothing", async () => {
  const mine = await runPage();
  await mine.connect();
  // A DIFFERENT SESSION, THE SAME BROWSER: one origin, one `localStorage`, a different ADDRESS — which is the
  // only thing that makes them different, and therefore the only thing the key may be made of.
  const theirs = await runPage("", mine.store, "/session/w2/app/board/");
  assertEquals(theirs.rows().length, 0, "mutant: a storage key shared between two sessions");
  assert(theirs.els("list").text().trim() !== "", "a page with no read says so in the list");
  await theirs.connect({ records: BOARD.slice(0, 1) });
  assertEquals(theirs.rows().length, 1);
  assertEquals(mine.store.keys().sort(), ["app:w1:board:read", "app:w2:board:read"]);
  // AND NEITHER PAINTS THE OTHER'S: each session's page comes back with its own read, whole.
  assertEquals((await runPage("", mine.store)).rows().length, BOARD.length);
  assertEquals((await runPage("", mine.store, "/session/w2/app/board/")).rows().length, 1);
  // AND TWO AGENTS' APPS OF ONE NAME ARE TWO READS: `servedId` makes the second `board@bee`, and one agent's
  // board painted into another agent's page would be the same fault with an uglier face.
  assertEquals(
    (await runPage("", mine.store, "/session/w1/app/board@bee/")).rows().length,
    0,
    "an agent's app of the same name has a read of its own",
  );
});

Deno.test("board page: a corrupt kept read is no read, and an OLDER read never replaces a newer one", async () => {
  // A VALUE THAT IS NOT ONE OF THIS PAGE'S READS IS DROPPED WITHOUT A WORD — the page a browser that has
  // never loaded this app gets, rather than a throw on the first line of a page a person is waiting for.
  const junk = fakeStorage({ "app:w1:board:read": "{not json" });
  const p = await runPage("", junk);
  assertEquals(p.rows().length, 0);
  assert(p.els("list").text().trim() !== "", "a page with no read says so in the list");
  // AND A READ WHOSE ROWS ARE NOT ROWS: a row with no title would draw `undefined` and could not be opened.
  const half = fakeStorage({
    "app:w1:board:read": JSON.stringify({
      v: 1,
      board: "b",
      at: "2026-10-05T03:00:00.000Z",
      records: [{ id: "t20261005-010000-aaaa" }],
    }),
  });
  assertEquals(
    (await runPage("", half)).rows().length,
    0,
    "a row this page cannot draw is no read",
  );
  // THE NEWER READ WINS. Two tabs of one app land their reads out of order, and the older one must not
  // overwrite the newer one already kept — while the page itself still draws the answer it was given.
  const two = await runPage();
  await two.connect({ at: "2026-10-05T04:00:00.000Z" });
  await two.changed({ at: "2026-10-05T02:00:00.000Z", records: BOARD.slice(0, 2) });
  assertEquals(
    two.rows().length,
    2,
    "the page draws the answer it was handed, however old it says it is",
  );
  const kept = JSON.parse(two.store.raw("app:w1:board:read") as string) as {
    at: string;
    records: unknown[];
  };
  assertEquals(kept.at, "2026-10-05T04:00:00.000Z", "and the kept read is still the newer one");
  assertEquals(kept.records.length, BOARD.length);
  // AND A STORE THAT REFUSES IS NOT A PAGE'S FAULT: a full one, or a privacy mode, changes nothing on screen.
  const full = fakeStorage();
  full.setItem = () => {
    throw new Error("QuotaExceededError");
  };
  const q = await runPage("", full);
  await q.connect();
  assertEquals(q.rows().length, BOARD.length, "a read that cannot be kept is still a read");
});

Deno.test("board page: a fold and a re-open comes back to the SAME CARD at the SAME place", async () => {
  const first = await runPage();
  await first.connect();
  // THE READER'S OWN ACTS, each of which the panel survives: a card opened (which is a `showing` the app
  // remembers), a group shut, and a scroll.
  (first.rows().find((r) => r.text().includes("Taken")) as El).fire("click");
  await first.settle();
  assertEquals(first.els("detail").hidden, false, "a card is open");
  assertStringIncludes(first.els("detail").text(), "Taken");
  // A SCROLL IS A VIEW CHANGE TOO, and it is throttled: the event, then the timer it scheduled.
  first.win.scrollY = 240;
  first.doc("scroll");
  first.clock.tick(300);
  await first.settle();
  const kept = JSON.parse(first.store.raw("app:w1:board:read") as string) as {
    showing: string;
    scroll: number;
  };
  assertEquals(kept.showing, "t20261005-010000-cccc", "the open card is in the record");
  assertEquals(kept.scroll, 240, "and so is where the page was scrolled to");

  // THE SAME BROWSER, A NEW DOCUMENT — a fold and a re-open, or a version bump: either way a new document
  // at the app's entry page, and the app HOLDS its answer, so everything below is the paint.
  const again = await runPage("", first.store);
  assertEquals(again.els("detail").hidden, false, "the card is open again, before any answer");
  assertStringIncludes(again.els("detail").text(), "Taken", "the SAME card");
  assertStringIncludes(again.els("note").text(), "the last read");
  // AND THE READ SETTLES IT: the app still remembers the card, so the detail stays and the body arrives —
  // and the body is what makes the page as tall as the place the reader was, which a row-only detail is not.
  await again.connect({ showing: "t20261005-010000-cccc" });
  assertEquals(again.els("detail").hidden, false);
  assertStringIncludes(
    again.els("detail").text(),
    "why it exists",
    "the card's body, from the read",
  );
  // The rig cannot scroll, so the aim is never reached and every answer aims again — the board's frame and
  // then the card's body. In a browser the paint's own call lands when the document can take it, and the
  // rule stops there (`at >= rescroll`), which is what keeps a restore from re-aiming for ever.
  assertEquals(again.scrolled(), [240, 240, 240], "at the SAME place");
});

Deno.test("board page: the ADDRESS wins over a kept card, and an id the rows do not hold is waited for", async () => {
  const seed = (showing: unknown) =>
    fakeStorage({
      "app:w1:board:read": JSON.stringify({
        v: 1,
        board: "board",
        at: "2026-10-05T03:00:00.000Z",
        records: rowsOf(BOARD),
        showing,
        expanded: [["done", true]],
        scroll: 0,
      }),
    });
  // THE ADDRESS IS AN INSTRUCTION: a page handed `?id=` opens THAT, not what its memory says.
  const addressed = await runPage("?id=t20261005-010000-aaaa", seed("t20261005-010000-cccc"));
  assertEquals(
    addressed.els("detail").text().includes("A task"),
    true,
    "the card the address names, not the one the record kept",
  );
  // AND A KEPT ID THE ROWS DO NOT HOLD IS NOT PAINTED: a detail that can never finish filling in is the
  // thing this page refuses to draw, from a frame and from storage alike.
  const gone = await runPage("", seed("t20261009-000000-dead"));
  assertEquals(gone.els("detail").hidden, true, "no card");
  assertEquals(gone.rows().length, BOARD.length, "the rows, all the same");
  // AND A KEPT GROUP STATE COMES BACK: the list a reload brings back is the one being read.
  const groups = gone.groups();
  const done = groups.find((g) => gone.groupState(g) === "done") as El;
  assertEquals(done.open, true, "the group the reader had open, open again");
  const open_ = groups.find((g) => gone.groupState(g) === "open") as El;
  assertEquals(open_.open, true, "and the default is untouched");
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
