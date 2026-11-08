import { assertEquals, assertStringIncludes } from "@std/assert";
import { dirname } from "@std/path";
import { fixture, SWITCHED_MAX_CONTEXT } from "./fixtures/loombot_registry.ts";
import { removeScratchAtEnd } from "./fixtures/scratch.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * A MODEL CHOSEN FOR A RUNNING SESSION IS ADOPTED AT ITS NEXT TURN - the whole path, through loombot.
 *
 * The pieces are pinned separately (`tests/subagent_provider_test.ts` pins the worker own boundary), and this
 * is the join a unit test cannot see: `setModel` -> `sessionOptions({model})` -> `handModelTo` -> the root.
 * Every one of those three links has been wrong at least once today, so the assertion is on the OUTCOME:
 * the root providerSpec after a turn, and the line a card draws from `model(id)`.
 *
 * MUTANTS, each must be run by hand: (1) drop the `handModelTo` call from `setModel` - line 4 fails;
 * (2) put `if (sess.agent) return sess.agent.spec;` back - the last two assertions fail, because the card
 * would name the model the session LEFT. That second one is why `model()` reads the live root.
 */
Deno.test("loombot: the choice reaches the running tree at its next turn, and the record never enters the transcript", async () => {
  const f = await fixture([{ final: "one" }, { final: "two" }]);
  try {
    const ws = await f.open("handover");
    const agent = await f.reg.open(ws.id);
    const root = agent.rollout.root!;
    const started = f.reg.model(ws.id);
    agent.send("first");
    for (let i = 0; i < 100 && agent.busy; i++) await sleep(50);
    await sleep(250);
    assertEquals(f.reg.model(ws.id), started, "a live session reports what it is ON");

    const chosen = "openai:switched@http://127.0.0.1:9/v1";
    assertEquals(await f.reg.setModel(ws.id, chosen), { ok: true });
    assertEquals(
      f.reg.model(ws.id),
      started,
      "the choice is for the NEXT turn, so nothing changes now",
    );
    assertEquals(root.providerSpec, started, "and no worker is handed anything mid-turn");
    const notices = f.reg.notices(ws.id);
    assertEquals(notices.length, 1, "one line is recorded");
    assertStringIncludes(notices[0].text, "from its next turn");

    agent.send("second");
    for (let i = 0; i < 100 && root.providerSpec !== chosen; i++) await sleep(50);
    assertEquals(root.providerSpec, chosen, "the next turn runs on the model it was handed");
    assertEquals(
      f.reg.model(ws.id),
      chosen,
      "and the line follows what it is ON, not what it started on",
    );
    assertEquals(
      f.reg.modelLabel(ws.id),
      "openai",
      "the status row names the entry, not the whole spec",
    );

    // The window moving WITH the model is pinned one layer down, where a real number is visible:
    // `tests/subagent_provider_test.ts` asserts that a worker which adopted a model compacts at ITS window.
    //
    // AND THE SESSION NUMBER FOLLOWS THE WORKERS (Xiaohu, 2026-10-15). The state frame draws
    // `ctx <used>/<Session.contextLimit>` from the window the session was OPENED with, so before
    // `adoptContextLimit` the header and the compaction side disagreed for the rest of the session.
    // The fixture gives any model-bearing session SWITCHED_MAX_CONTEXT, a number nothing else has, so
    // this can only have come through the handover and not from the fixture default.
    assertEquals(
      agent.contextLimit,
      SWITCHED_MAX_CONTEXT,
      "the row and the workers read one window, not two",
    );

    const dir = dirname(f.reg.conversationFile(f.reg.sessions.get(ws.id)!));
    const offenders: string[] = [];
    for await (const e of Deno.readDir(dir)) {
      if (e.name.includes("notices")) continue;
      const body = await Deno.readTextFile(dir + "/" + e.name).catch(() => "");
      if (body.includes("from its next turn")) offenders.push(e.name);
    }
    assertEquals(offenders, [], "the record is in notices and in nothing the model reads");
  } finally {
    await f.cleanup();
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
