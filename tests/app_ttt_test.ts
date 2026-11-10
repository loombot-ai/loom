import { assert, assertEquals, assertNotEquals, assertStringIncludes } from "@std/assert";
import {
  event,
  type Game,
  initial,
  newGame,
  tools,
} from "../loom/library/building-a-loom-app/example-ttt/rules.ts";

/**
 * The BOARD example's rules: `loom/library/building-a-loom-app/example-ttt/rules.ts`.
 *
 * **This file is where loombot's referee went.** Until 2026-09-22 a board lived in `loombot/game.ts` and the
 * daemon applied `move` frames itself; `tests/app_route_test.ts` asserted that, and those assertions are
 * here now — a move that round-trips, an illegal move refused, a win found, a bigger board with a longer
 * line. What is NOT here is the routing: a frame reaching a peer is still that file’s subject, and it
 * tests it against a generic app, because loombot no longer knows what a board is.
 *
 * **Unit-level on purpose.** The mechanics are pure functions of a position, so a socket would add a
 * process and two timeouts to every assertion and prove nothing more; what needs a live channel is the
 * CHANNEL semantics — that a mechanical event wakes nobody, that `null` becomes exactly one notification —
 * and `tests/app_mcp_test.ts` already asserts those against the other shipped example. So the split is:
 * this file says the rules are right, that file says the rules are reached.
 *
 * The pattern to copy when writing an app: every rule that is MECHANICAL is asserted to answer with
 * `{state?, actions?}` and never with `null`, and the ONE decision is asserted to answer with `null`
 * exactly when it is genuinely undecidable. Those two facts are the whole design, and they are cheap to
 * pin.
 */

type Rec = Record<string, unknown>;
interface Handled {
  state?: Game;
  actions?: { action: string; data?: Rec }[];
  close?: string;
}

/** The one action a `Handled` carries, or a failure that names what came back instead. */
function one(out: Handled | null | void, what: string): { action: string; data: Rec } {
  assertNotEquals(out, null, what + ": the rules asked the AGENT for something mechanical");
  const actions = (out as Handled).actions ?? [];
  assert(actions.length >= 1, what + ": no action came back — the page would be left waiting");
  return { action: actions[0].action, data: actions[0].data ?? {} };
}

/** Send one event and take the new position, refusing to continue if the rules refused the move. */
function mechanical(
  g: Game,
  name: string,
  data: Rec = {},
): { state: Game; first: string; data: Rec } {
  const out = event(name, data, g);
  const first = one(out, name);
  return { state: (out as Handled).state ?? g, first: first.action, data: first.data };
}

/** A human click that must SUCCEED — the common case, so the assertion lives in one place. */
function play(g: Game, square: string): Game {
  const r = mechanical(g, "play", { square });
  assertEquals(r.first, "state", "a legal click redraws: " + JSON.stringify(r.data));
  return r.state;
}

/**
 * The agent's move, through the door the app DECLARES: the `move` tool, which is what
 * `workers.<app>.move` calls. A legal move returns its `handled`; anything else fails the test, so a
 * helper named `answer` never quietly carries a refusal.
 */
function answer(g: Game, square: unknown): Handled {
  const out = move(square, g);
  assert(
    out.ok,
    "a legal move was expected and the tool refused: " + (out.ok ? "" : out.error),
  );
  return (out as { ok: true; handled?: Handled }).handled ?? {};
}

/** The call exactly as the MCP surface makes it: `tools/call {name: "move", arguments: {square}}`. */
function move(square: unknown, g: Game) {
  const tool = tools.find((t) => t.name === "move");
  assert(tool, "the rules must declare a move tool");
  return tool.run({ square }, g);
}

Deno.test("ttt rules: a click is MECHANICAL — the stone is placed, the grid redrawn, nothing is asked", () => {
  const before = structuredClone(initial);
  const out = event("play", { square: "B2" }, initial) as Handled;
  assertNotEquals(out, null, "placing a stone is arithmetic and must never wake a model");
  assertEquals(out.state!.cells[4], "X", "B2 is index 4 on a 3x3 board");
  const first = one(out, "play");
  assertEquals(first.action, "state");
  assertEquals(first.data.turn, "O", "and the turn advances, derived from the cells");
  assert(String(first.data.text).includes("X"), "the grid a model reads is redrawn with it");
  // PURE: the position handed in is untouched, so a refused move cannot half-apply and the server can
  // keep the old state if it chooses to. MUTANT: mutating `cells` in place passes every other assertion
  // here and fails this one.
  assertEquals(initial, before, "the rules returned a NEW position and mutated nothing");
});

Deno.test("ttt rules: an illegal move is refused instantly, with a reason, and the board is untouched", () => {
  // X has played B2 and O has answered A1, so it IS the human’s move — which matters: with the human out of
  // turn the turn check MASKS every case below, and a deleted taken-square check then passes this test. It
  // did, when that line was mutated — which is why the position is built this way and why the REASONS are
  // asserted rather than the bare refusal.
  const g = answer(play(initial, "B2"), "A1").state!;
  const cases: [unknown, string, string][] = [
    ["A1", "taken", "the square the agent just played"],
    ["B2", "taken", "the square the human played"],
    ["b2", "taken", "the same square in lower case — case cannot launder a taken square"],
    ["Z9", "not a square", "off the board"],
    ["hello", "not a square", "not a square at all"],
    [42, "not a square", "not even a string"],
    [null, "not a square", "nothing at all"],
  ];
  for (const [square, expect, why] of cases) {
    const out = event("play", { square }, g);
    assertNotEquals(out, null, why + ": an illegal move is NOT a decision");
    const r = one(out, "play " + JSON.stringify(square));
    assertEquals(r.action, "refused", why);
    assert(String(r.data.reason ?? "").includes(expect), why + ": " + r.data.reason);
    assertEquals((out as Handled).state, undefined, why + ": nothing was written");
    assertEquals(r.data.cells, g.cells, why + ": and the page is handed the position it still has");
  }
  // OUT OF TURN is its own refusal, on a position where the square itself is free: X has just moved, so a
  // second click of its own belongs to nobody.
  const turnless = one(event("play", { square: "C3" }, play(initial, "B2")), "out of turn");
  assertEquals(turnless.action, "refused");
  assert(String(turnless.data.reason).includes("O moves next"), String(turnless.data.reason));
  // AND A FINISHED GAME, which is the refusal that stops a page playing on past the end of a won one.
  const done = one(event("play", { square: "C3" }, { ...initial, over: "X" }), "after the end");
  assertEquals(done.action, "refused");
  assert(String(done.data.reason).includes("over"), String(done.data.reason));
});

// THE FOUR AXES, each one a direction `runLength` walks: a win check that forgot one would pass a row-only
// test and lose real games. Ported from the deleted `tests/game_test.ts`, which asserted it against loombot.
Deno.test("ttt rules: a win is found on every axis", () => {
  const wins: [string[], string][] = [
    [["A1", "A2", "B1", "B2", "C1"], "row"],
    [["A1", "B1", "A2", "B2", "A3"], "column"],
    [["A1", "B1", "B2", "C1", "C3"], "diagonal"],
    [["C1", "A1", "B2", "B1", "A3"], "anti-diagonal"],
  ];
  for (const [moves, what] of wins) {
    let g = initial;
    for (let i = 0; i < moves.length; i++) {
      // The human and the agent alternate through the two different doors, exactly as the channel does it.
      g = i % 2 === 0 ? play(g, moves[i]) : answer(g, moves[i]).state!;
      assertEquals(
        g.over,
        i === moves.length - 1 ? "X" : null,
        what + " after " + moves[i] + ":\n" + g.text,
      );
    }
  }
});

// A square is named the way a PERSON writes it, because that is what a model produces without being taught
// — and the same string is what comes back in `played`, so the two ends cannot drift.
Deno.test("ttt rules: a square is named the way a person writes it, and the naming round-trips", () => {
  assertEquals(initial.human, "X");
  assertEquals(one(event("hello", {}, initial), "hello").data.turn, "X", "X moves first, always");
  // Lower case is the same square: a model will use either, and refusing one would look like a bug in the
  // model rather than in the parser.
  const g = play(initial, "b2");
  assertEquals(g.cells[4], "X", "b2 and B2 are one square");
  assertEquals(answer(g, "c3").actions![0].data!.square, "C3", "named back in canonical form");
  // The far corner of a 15x15 board, which is the case a 3x3 test can never reach.
  const big = play(newGame(15, 5), "O15");
  assertEquals(big.cells[224], "X", "O15 is the last index of a 15x15 board");
});

Deno.test("ttt rules: a win is found the move it happens, and a full board is a draw", () => {
  // X takes the top row, O answers underneath. Threaded through the rules exactly as the channel does it:
  // the human's clicks and the agent's answers alternate through the two different doors.
  let g = play(initial, "A1");
  g = (answer(g, "A2").state)!;
  g = play(g, "B1");
  assertEquals(g.over, null, "two in a row is not three");
  g = (answer(g, "B2").state)!;
  const won = event("play", { square: "C1" }, g) as Handled;
  assertEquals(won.state!.over, "X", "three across the top is a win, and it is found at once");
  assertEquals(one(won, "the winning move").data.over, "X", "the page is told in the same frame");
  // MUTANT: a win check that scans for `>= win + 1`, or that forgets the row direction, leaves `over`
  // null here — and the game then runs on past a finished position, which is the bug this pins.

  // A DRAW is the other ending, and it is the one a board with no winner must reach rather than hang on.
  // A1 B1 C2 / A2 B2 C1 / A3 B3 C3 fills the board with no line.
  let d = initial;
  const order = ["B2", "A1", "A2", "C2", "C1", "B1", "B3", "A3", "C3"];
  for (let i = 0; i < order.length; i++) {
    d = i % 2 === 0 ? play(d, order[i]) : (answer(d, order[i]).state)!;
  }
  assertEquals(
    d.over,
    "draw",
    "a filled board with no line is a draw, not a stuck game: " + d.text,
  );
});

Deno.test("ttt rules: THE DECISION is the opponent’s move, and only when it is genuinely its move", () => {
  // The whole design in three assertions.
  //
  // 1. Asked when it IS the agent’s move in a live game: `null`, which is one notification and a turn
  //    boundary. MUTANT: answering this mechanically (any non-null) makes the app play itself, and this
  //    is the assertion that catches it.
  const g = play(initial, "B2");
  assertEquals(event("opponent", {}, g), null, "choosing a move is judgement: the agent is asked");

  // 2. NOT asked when it is the human’s move. A question the rules can answer must never cost a turn
  //    boundary, and a page that asks twice is a page, not a reason to wake a model.
  const mine = one(event("opponent", {}, initial), "opponent out of turn");
  assertEquals(mine.action, "refused");
  assert(String(mine.data.reason).includes("X moves next"), String(mine.data.reason));

  // 3. NOT asked once the game is over, however the page got there.
  const done = one(event("opponent", {}, { ...g, over: "X" }), "opponent after the end");
  assertEquals(done.action, "refused");

  // And the census: across a whole game, `opponent` is the ONLY event that ever returns null. This is the
  // claim the SKILL makes about every app, asserted here as a fact rather than a hope.
  let p = initial;
  const asked: string[] = [];
  for (
    const [name, data] of [
      ["hello", {}],
      ["play", { square: "A1" }],
      ["opponent", {}],
      ["new", {}],
      ["play", { square: "Z9" }],
      ["wat", {}],
    ] as [string, Rec][]
  ) {
    const out = event(name, data, p);
    if (out === null) asked.push(name);
    else p = out.state ?? p;
  }
  assertEquals(asked, ["opponent"], "exactly one event in this app is worth a model call");
});

Deno.test("ttt rules: a reload is free, and an unknown event is an error rather than a decision", () => {
  const g = play(initial, "A1");
  const hello = one(event("hello", {}, g), "hello");
  assertEquals(hello.action, "state", "a reconnecting page is answered from memory");
  assertEquals(hello.data.cells, g.cells);
  assertEquals(hello.data.turn, "O");

  const oops = one(event("wat", {}, g), "an unknown event");
  assertEquals(oops.action, "error", "a typo in your own page is not a judgement call");
  assert(String(oops.data.reason).includes("wat"));

  // A new game keeps the SIZE, so a gomoku app stays a gomoku app across a reset.
  const big = newGame(15, 5);
  const reset = mechanical(play(big, "H8"), "new");
  assertEquals(reset.state.size, 15);
  assertEquals(reset.state.win, 5);
  assertEquals(reset.state.cells.filter((c) => c !== null).length, 0);
});

Deno.test("ttt rules: the agent’s answer is folded in — and validated by the rule the human goes through", () => {
  const g = play(initial, "B2");
  const ok = answer(g, "A1");
  assertEquals(
    ok.state!.cells[0],
    "O",
    "the decision reaches the position, or the page and the channel",
  );
  assertEquals(ok.state!.asked, 1, "and the state records that a decision was made");
  assertEquals(ok.actions![0].action, "played");
  assertEquals(ok.actions![0].data!.square, "A1", "named back in the language it was given in");
  assertEquals(
    ok.actions![1].action,
    "state",
    "with the redraw behind it, so the page needs no arithmetic",
  );

  // AN ILLEGAL ANSWER IS THE TOOL'S ERROR, and nothing else: the agent is trusted for the judgement and
  // never for the legality, the same `legal` the click goes through refuses this, and the refusal is a
  // RETURN VALUE of the call — no `handled`, so the server that dispatched it has nothing to adopt,
  // persist, push or notify. MUTANT: a run() that answers {ok: true} on a taken square puts a second
  // stone on B2 (or an O where an X already is) and no test above would see it; one that also returns a
  // `handled` beside the error would half-apply in the dispatcher if the dispatcher let it.
  for (const bad of ["B2", "Z9", "nope", 7, undefined]) {
    const no = move(bad, g);
    assertEquals(no.ok, false, JSON.stringify(bad) + ": an illegal move is the tool's error");
    assert(!("handled" in no), "an error carries nothing the dispatcher could apply");
    assert(
      String((no as { ok: false; error: string }).error).length > 0,
      "with a reason the agent can act on",
    );
  }
  const taken = move("B2", g) as { ok: false; error: string };
  assertStringIncludes(taken.error, "taken", "the reason names the square and who holds it");

  // OUT OF TURN for the agent too, which is what makes `legal` shared rather than duplicated.
  const notYours = move("A1", initial) as { ok: false; error: string };
  assertEquals(notYours.ok, false);
  assertStringIncludes(notYours.error, "X moves next");

  // The agent's whole vocabulary is ONE tool: anything else it might have said is something the rules
  // above already decide, and anything it needs to KNOW arrives as state.
  assertEquals(tools.map((t) => t.name), ["move"], "one tool, and it is the move");
});

Deno.test("ttt rules: gomoku is two numbers — 15x15, win 5, and no other code differs", () => {
  // The claim the deleted `loombot/game.ts` made with a `game.json` file and a loombot route: the same rules
  // serve a bigger board with a longer line. It is now two arguments, and this is its proof.
  let g = newGame(15, 5);
  assertEquals(g.cells.length, 225);
  const xs = ["A8", "B8", "C8", "D8", "E8"];
  const os = ["A1", "B1", "C1", "D1"];
  for (let i = 0; i < xs.length - 1; i++) {
    g = play(g, xs[i]);
    assertEquals(g.over, null, xs[i] + ": " + (i + 1) + " in a row is not gomoku");
    g = (answer(g, os[i]).state)!;
  }
  g = play(g, xs[4]);
  assertEquals(g.over, "X", "five in a row wins: " + g.text);
  // And the grid names 15 columns, A to O, which is what the model is asked to answer in.
  assert(g.text.split("\n")[0].trim().startsWith("A B C"), g.text.split("\n")[0]);
  assert(g.text.split("\n")[0].trim().endsWith("O"), g.text.split("\n")[0]);
});

Deno.test("ttt rules: the grid is what the MODEL reads, and it is written in exactly one place", () => {
  // A DECISION notification carries `state` and nothing else, so this string is the whole of what the
  // agent sees of the board. Asserted exactly, because a grid that drifts from the cells it describes
  // would have a model playing a position that does not exist.
  assertEquals(initial.text, ["  A B C", " 1 . . .", " 2 . . .", " 3 . . ."].join("\n"));
  const g = play(initial, "B2");
  assertEquals(g.text, ["  A B C", " 1 . . .", " 2 . X .", " 3 . . ."].join("\n"));
  const after = answer(g, "C3").state!;
  assertEquals(after.text, ["  A B C", " 1 . . .", " 2 . X .", " 3 . . O"].join("\n"));
  // MUTANT: writing `text` anywhere but `commit` (or forgetting it in one of the two doors) leaves the
  // agent reading the position BEFORE its own last move, which is the hardest kind of bug to see.
});

/**
 * QUIT IS A RULE, not server code: `quit` answers `{close}` (app_mcp.ts `Handled.close`), which ends the app
 * — `tests/app_mcp_test.ts` asserts what `close` does on a live channel; this pins that the board's Quit
 * button reaches it. No state change (the position is on disk, so a restart resumes it), never a decision
 * (quitting must not wait on a model), and the page really draws the button that sends it.
 */
Deno.test("ttt rules: Quit ends the app through the rule result, and the page draws the button", async () => {
  const g = play(initial, "B2");
  const out = event("quit", {}, g) as Handled;
  assertNotEquals(out, null, "quitting is never a decision");
  assertEquals(out, { close: "the Quit button" }, "close, with WHY, and nothing else");
  const dir = new URL("../loom/library/building-a-loom-app/example-ttt/", import.meta.url);
  const html = await Deno.readTextFile(new URL("src/index.html", dir));
  const js = await Deno.readTextFile(new URL("src/app.js", dir));
  assert(/<button id="quit"[^>]*>Quit<\/button>/.test(html), "the page draws a Quit button");
  assert(js.includes('el("quit").onclick = () => send("quit")'), "and it sends the quit event");
});
