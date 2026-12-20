// THE TASK BOARD APP'S OWN TOOLS (`loom/library/task-board/rules.ts` `tools`), against the references the
// card names: example-ttt's `move` (1aeb) and example's `verdict`. The claim is the app-is-mcp principle,
// pinned as assertions: select and refresh are DECLARED tools with schemas; an illegal call is the tool's
// error — ok:false with the reason, and NOTHING moves (no fold, no frame, no parts, no push); a legal
// call folds through the SAME `remember` a page's `showing` takes and answers what it did. Each guard
// below was broken on purpose and seen to fail: a select answering ok on an unknown id, a refresh
// answering ok while the read threw, a SKILL paragraph still teaching the send door, and a refusal that
// carries a fold.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { agentText, entryText } from "./fixtures/entry_text.ts";
import { create, spec } from "../loom/library/task-board/tasks.ts";
import {
  boardFrame,
  type BoardState,
  initial,
  remember,
  type ToolOutcome,
  tools,
} from "../loom/library/task-board/rules.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/** What a tool's `handled` carries, as this test reads it (rules.ts owns the real `Handled`). */
interface Fold {
  state?: { showing: string | null };
  parts?: string[];
  actions?: { action: string; data?: unknown }[];
}

/** This repo's deno.json, copied into every test board: the writer resolves fmt's config UP from the file. */
const REPO_CONFIG = new URL("../deno.json", import.meta.url);

async function withBoard(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await scratchDir("board-tools-");
  await Deno.writeTextFile(dir + "/deno.json", await Deno.readTextFile(REPO_CONFIG));
  try {
    await fn(dir);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

/** The call exactly as the MCP surface makes it — `tools/call {name, arguments}` — plus the board dir a test owns. */
function call(
  name: string,
  args: Record<string, unknown>,
  s: BoardState,
  dir: string,
): ToolOutcome {
  const tool = tools.find((t) => t.name === name);
  assert(tool, "the rules must declare a " + name + " tool");
  return tool.run(args, s, dir);
}

/** A REFUSAL, with its shape asserted: ok:false, a reason, and NO fold riding on it. */
function refused(out: ToolOutcome, what: string): string {
  if (out.ok !== false) {
    throw new Error(what + ": expected a refusal, got " + JSON.stringify(out));
  }
  assert(
    !("handled" in out),
    what + ": a refusal carries no fold — app_mcp would ignore it, but the shape is the old lie",
  );
  return out.error;
}

/** An ADOPTION, with its shape asserted: ok:true and a `handled` the server would apply. */
function adopted(out: ToolOutcome, what: string): { text: string; fold: Fold } {
  if (out.ok !== true) {
    throw new Error(
      what + ": expected adoption, got refusal: " + (out.ok === false ? out.error : "?"),
    );
  }
  const fold = (out as unknown as { handled?: Fold }).handled;
  if (fold === undefined) {
    throw new Error(
      what + ": a legal call folds — handled is what app_mcp adopts, persists and broadcasts",
    );
  }
  return { text: out.text ?? "", fold };
}

Deno.test("board tools: the declaration is the shape the start validates, and shadows none of the fixed three", () => {
  assert(
    Array.isArray(tools),
    "rules.ts must export tools as an array — with none, the surface is the generic three only",
  );
  assertEquals(
    tools.map((t) => t.name).sort(),
    ["refresh", "select"],
    "the board's own verbs, declared: the two the agent actually has against the page",
  );
  for (const t of tools) {
    assert(typeof t.name === "string" && t.name !== "", "a tool has a name");
    assert(
      typeof t.description === "string" && t.description.length > 0,
      t.name + ": a tool says what it is for — the description is where the agent reads the rules",
    );
    assert(
      typeof t.inputSchema === "object" && t.inputSchema !== null,
      t.name + ": a tool declares its arguments — the schema is how the agent learns them",
    );
    assertEquals(t.inputSchema.type, "object", t.name + ": the schema is an object schema");
    assert(typeof t.run === "function", t.name + ": a tool has run(args, state)");
  }
  assertEquals(
    tools.find((t) => t.name === "select")?.inputSchema.required,
    ["id"],
    "select takes a required id",
  );
  for (const fixed of ["send", "state", "publish"]) {
    assert(
      !tools.some((t) => t.name === fixed),
      "a tool named " + fixed +
        " would be refused at the start (app_mcp refuses a shadow of the fixed three)",
    );
  }
});

Deno.test("board tools: a select of an id the board does not hold is the tool's ERROR, and nothing moves", async () => {
  await withBoard(async (dir) => {
    const first = await create({ dir, title: "First task", why: "w", acceptance: ["a"] });
    const second = await create({ dir, title: "Second task", why: "w", acceptance: ["a"] });
    const s: BoardState = { showing: first.id };
    const before = structuredClone(s);
    const frameBefore = boardFrame(dir, s.showing);

    const error = refused(call("select", { id: "t99999999-000000-ffff" }, s, dir), "an unknown id");
    assertStringIncludes(error, "no task", "the reason names the miss");
    assertStringIncludes(
      error,
      first.id,
      "the ids the last read held are IN the error, so the agent can pick again",
    );
    assertStringIncludes(error, second.id, "both of them");

    // NOTHING MOVES: not the state the server holds, not the frame a page would draw.
    assertEquals(s, before, "the state object is untouched — a refusal folds nothing");
    const frameAfter = boardFrame(dir, s.showing);
    assertEquals(frameAfter.showing, frameBefore.showing, "the selection did not move");
    assertEquals(
      frameAfter.records,
      frameBefore.records,
      "no frame was rebuilt or pushed by a refusal",
    );

    // A SHAPE error is refused too, without reading the board as an empty one.
    assertStringIncludes(refused(call("select", {}, s, dir), "no id at all"), "id");
    assertStringIncludes(
      refused(call("select", { id: 42 }, s, dir), "a number where the id goes"),
      "id",
    );
  });
});

Deno.test("board tools: a legal select folds through the page's own remember, answers the task, mutates nothing", async () => {
  await withBoard(async (dir) => {
    const rec = await create({ dir, title: "The pointed task", why: "w", acceptance: ["a"] });
    const s: BoardState = structuredClone(initial);
    const before = structuredClone(s);

    const { text, fold } = adopted(call("select", { id: rec.id }, s, dir), "a legal select");
    assertEquals(fold.state?.showing, rec.id, "the selection is adopted");
    assertEquals(
      fold.state,
      remember(rec.id, s, dir),
      "THE FOLD IS remember ITSELF — the page's own, not a second copy of it",
    );
    assertEquals(
      fold.parts,
      ["shown", "card"],
      "the pointer and the card are the parts that moved",
    );
    assertStringIncludes(text, rec.id, "the answer names what is showing");
    assertStringIncludes(text, "The pointed task", "and the task it opened");
    assertEquals(
      s,
      before,
      "the state handed in is not mutated — the server keeps the old object if it chooses",
    );

    // The same id again: a click on the card already open — nothing is named as moved.
    const next: BoardState = fold.state ?? initial;
    const again = adopted(
      call("select", { id: rec.id }, next, dir),
      "a select of the task already showing",
    );
    assertEquals(again.fold.parts, [], "nothing moved, and no page is sent looking");
    assertEquals(again.fold.state?.showing, rec.id);
  });
});

Deno.test("board tools: refresh hands every page a fresh read, answers the row count, and is not publish", async () => {
  await withBoard(async (dir) => {
    await create({ dir, title: "One", why: "w", acceptance: ["a"] });
    await create({ dir, title: "Two", why: "w", acceptance: ["a"] });
    const s: BoardState = { showing: null };

    const { text, fold } = adopted(call("refresh", {}, s, dir), "a refresh");
    assertEquals(fold.actions?.length, 1, "one action: the fresh board frame");
    assertEquals(fold.actions?.[0].action, "board");
    const frame = fold.actions?.[0].data as { records: unknown[]; showing: string | null };
    assertEquals(frame.records.length, 2, "the frame carries a ROW per record");
    assertEquals(frame.showing, null, "the fresh read carries what is showing beside it");
    assertEquals(fold.parts, ["list"], "refresh moves the list and nothing else — not `shown`");
    assertEquals(
      fold.state,
      undefined,
      "refresh changes no state: the records were already on disk, only the pages' read moves",
    );
    assertStringIncludes(text, "2", "the answer says the row count");

    // THE LESSON LIVES WHERE THE AGENT READS IT: the description carries refresh-is-not-publish.
    const desc = tools.find((t) => t.name === "refresh")?.description ?? "";
    assertStringIncludes(desc, "publish", "the tool description warns that refresh is not publish");
  });
});

// ONE BAD FILE IS NOT AN UNREADABLE BOARD (card t20260710-000000-0720): a refresh over a board holding a
// file the parser cannot read PUSHES the frame — the rows that read, and the file named in `broken` —
// because refusing would keep every page on a stale read over one stray file, and the page has to be
// told what is wrong. `error` stays for a board nothing can read at all, which is the second test.
Deno.test("board tools: a refresh over a board with one bad FILE pushes the frame and names it", async () => {
  await withBoard(async (dir) => {
    await create({ dir, title: "Fine", why: "w", acceptance: ["a"] });
    await Deno.writeTextFile(dir + "/open/broken.md", "---\nno colon on this line\n---\n\nbody\n");
    const s: BoardState = { showing: null };
    const before = structuredClone(s);

    const { text, fold } = adopted(
      call("refresh", {}, s, dir),
      "a refresh over a board with one bad file",
    );
    assertEquals(fold.actions?.length, 1, "one action: the fresh board frame");
    const frame = fold.actions?.[0].data as {
      records: unknown[];
      broken: { path: string; reason: string }[];
    };
    assertEquals(frame.records.length, 1, "the record that reads is still a row");
    assertEquals(
      frame.broken.length,
      1,
      "and the bad file travels in `broken`, not as a failed read",
    );
    assertStringIncludes(frame.broken[0].path, "broken.md");
    assertStringIncludes(frame.broken[0].reason, "not key: value", "the reason is the read's own");
    assertEquals(s, before, "a refresh still changes no state");
    assertStringIncludes(text, "1", "the answer says the row count");
  });
});

Deno.test("board tools: a board NOTHING can read is still the tool's ERROR, not a successful push", async () => {
  await withBoard(async (dir) => {
    await create({ dir, title: "Fine", why: "w", acceptance: ["a"] });
    // The other failure, and it is NOT a record: a folder this process may not open. There is no frame to
    // push — a page handed one would be told a board it cannot have — so the tool refuses and moves
    // nothing. Measured as a chmod rather than as a fixture record, because a record cannot cause it.
    await Deno.chmod(dir + "/open", 0o000);
    try {
      const s: BoardState = { showing: null };
      const before = structuredClone(s);
      const error = refused(call("refresh", {}, s, dir), "a refresh over an unreadable board");
      assertStringIncludes(error, "could not be re-read", "the refusal says the read failed");
      assertEquals(s, before, "nothing moved");
    } finally {
      await Deno.chmod(dir + "/open", 0o755).catch(() => {});
    }
  });
});

Deno.test("board tools: README.md teaches the declared door, not the send door", async () => {
  // The ENTRY, not just its README: a README links its detail files, and a claim may sit in one of them.
  const skill = await entryText(new URL("../loom/library/task-board/", import.meta.url));
  // THE DECLARED DOOR, TAUGHT:
  assertStringIncludes(skill, "workers.board.select({ id", "the select call is taught");
  assertStringIncludes(skill, "workers.board.refresh()", "the refresh call is taught");
  // THE SEND DOOR, GONE — both spellings the old lines were written in:
  for (
    const door of [
      'send({ action: "select"',
      'send({action: "select"',
      'send({ action: "refresh"',
      'send({action: "refresh"',
    ]
  ) {
    assertEquals(
      skill.includes(door),
      false,
      "the task-board entry (README.md or a file beside it) still teaches a board verb through generic send: " +
        door,
    );
  }
  // THE OLD LIE, GONE: an unknown id is the tool's error, not a sentence said on the page.
  assertEquals(
    skill.includes("said on the page and leaves the view where it was"),
    false,
    "the sentence routing an unknown id to the page is still in the task-board entry",
  );
  // AND THE FLIP THE ENTRY USED TO OFFER IS GONE, because it never worked: a rule's frames are ANSWERS to
  // the request that produced them, so returning an action from `showing` reaches only the page that
  // asked — the one that has already moved. What keeps a click local is that the rule writes no frame at
  // all, and the two kinds of frame are stated once, in rules.ts above `event()` (t20261024-055349-aa03).
  assertEquals(
    skill.includes("To flip it"),
    false,
    "README.md still offers the flip: an event's actions are its ANSWER, and reach only the page that asked",
  );
  // AND THE GENERIC THREE ARE NAMED AS WHAT THEY ARE: the surface an app with NO declared tools has.
  assertStringIncludes(
    skill,
    "declares NO",
    "send/state/publish are named as the declared-no-tools shape",
  );
});

Deno.test("board tools: README.md's verb list is the module's verbs, count and all", async () => {
  const skill = await Deno.readTextFile(
    new URL("../loom/library/task-board/README.md", import.meta.url),
  );
  // THE SETS MUST BE ONE SET, and the drift this closes is the entry's own: it said "five verbs — and
  // there is no sixth" while `tasks.ts` exported six, so `release` — the only exit a claim has — was
  // taught nowhere, and a reader who needed it would have written it a second time
  // (t20261024-055348-61ae). The list here is read off the ENTRY'S OWN BYTES — its bullets and its
  // heading — and never kept in this file, so a seventh verb is held to the same standard as the sixth:
  // add it to `spec` alone and this goes red.
  const bullets = [...skill.matchAll(/^- `([a-z]+)\(/gm)].map((m) => m[1]).sort();
  assertEquals(
    bullets,
    Object.keys(spec).sort(),
    "the entry's bullets are exactly the verbs `spec` documents",
  );
  // The heading's two words, for the counts a board plausibly has. A row is added here rather than the
  // check being relaxed: a count it cannot read is the drift, not an inconvenience.
  const COUNT: Record<number, string[]> = {
    5: ["five", "sixth"],
    6: ["six", "seventh"],
    7: ["seven", "eighth"],
  };
  const heading = /^## The ([a-z]+) verbs — and there is no ([a-z]+)$/m.exec(skill);
  assert(heading, "the verb section is still where the count is taught");
  assertEquals(
    [heading[1], heading[2]],
    COUNT[bullets.length],
    "the heading counts the verbs the module has, and names the one after it as absent",
  );
});

Deno.test("board tools: the library's AGENT.md points at the declared door too", async () => {
  const agent = await agentText(new URL("../loom/library/", import.meta.url));
  assertEquals(
    agent.includes('send({action: "select"'),
    false,
    "AGENT.md still teaches select through generic send",
  );
  assertStringIncludes(agent, "workers.board.select(", "AGENT.md teaches the declared tool");
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file.
removeScratchAtEnd();
