// The SYSTEM task board (loom/library/task-board/tasks.ts), as a unit. tests/library_test.ts pins the
// library's prompt section; this pins the ENTRY's behaviour, because the entry travels inside the
// release artifact and is what a stranger gets.
//
// THE STATE IS THE FOLDER — <dir>/<state>/<id>-<slug>.md — and these tests pin that as a fact rather
// than a convention: a record found in done/ IS done, no front matter field can say otherwise, and a
// state change is a rename. The other half is claim(): it is ATOMIC, its lock lives at
// <dir>/.claim/<id>.lock — keyed by ID, because the winner renames the record into claimed/ and a lock
// beside the record would be left behind by that very move — and no lock survives a call, since a board
// nobody can claim from again is the same failure wearing a different hat.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  claim,
  create,
  DEFAULT_DIR,
  list,
  readBoard,
  release,
  show,
  spec,
  update,
  VERSION,
} from "../loom/library/task-board/tasks.ts";
// help's OWN renderer, so what these tests parse is the text an agent reads rather than a copy of it.
import { renderSpec, signature } from "../loom/repl/verbspecs.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/** The five states, and so the five folder names. */
const STATES = ["open", "claimed", "done", "deferred", "dropped"];

/** This repo's deno.json: the formatting a test board's own tree states, and the config the gate uses. */
const REPO_CONFIG = new URL("../deno.json", import.meta.url);

/**
 * A throwaway board; `withBoard` removes it whatever the test does.
 *
 * THE TREE STATES ITS OWN FORMATTING, rather than leaving it to whichever directory the test process
 * happens to run in: `deno fmt` resolves a config by walking up from the FILE, and deno.json — this
 * repo's, copied in — is what these tests assert the shape of (proseWrap "preserve", lineWidth 100: a
 * paragraph is not reflowed, and a written line break stays one). The WRITER walks up from the board
 * itself (configArg in tasks.ts) and assertFmtClean lets fmt do the same, so writer and judge read one
 * config out of one tree. That is the gate's own pair of steps, and a fixture that left the config to
 * the process's cwd would be testing something the gate does not do.
 *
 * `bare: true` is the OTHER case — a board in a tree with no deno.json anywhere above it. There the
 * answer is deno's DEFAULTS, and there is a test for it further down.
 */
async function withBoard<T>(
  fn: (dir: string) => Promise<T>,
  opts?: { bare?: boolean },
): Promise<T> {
  const dir = await scratchDir("task-board-");
  try {
    if (!opts?.bare) {
      await Deno.writeTextFile(dir + "/deno.json", await Deno.readTextFile(REPO_CONFIG));
    }
    return await fn(dir);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

/**
 * deno fmt ITSELF as the judge, in a SUBPROCESS rather than as a list of assertions about
 * indentation: the question is literally "does this repo take this file", and deno fmt is what the
 * pre-commit hook consults. Re-implementing its markdown rules here would be a second opinion that
 * drifts from it.
 *
 * IT JUDGES THE RECORD THE WAY THE GATE DOES: a FILE argument, and no --config, so fmt resolves the
 * config by walking up from the record's own tree — the same walk the writer makes (configArg in
 * tasks.ts), over the same tree. A board from withBoard carries its own deno.json and both find it; a
 * `bare` one has none and both fall to deno's defaults. Handing this a config instead is the second
 * path that let the writer's bytes and the gate's judgement drift apart in the first place
 * (t20261009-201733-f0aa), which is why it is now the exception rather than the rule.
 */
async function assertFmtClean(path: string, text: string, configPath?: string): Promise<void> {
  const args = configPath === undefined
    ? ["fmt", "--check", path]
    : ["fmt", "--check", "--config", configPath, path];
  const checked = await new Deno.Command(Deno.execPath(), {
    args: args,
    env: { NO_COLOR: "1" },
    stdout: "piped",
    stderr: "piped",
  }).output();
  assertEquals(
    checked.code,
    0,
    "deno fmt --check refused a freshly written record:\n" +
      new TextDecoder().decode(checked.stderr) + text,
  );
}

/** The refusal code a rejected call carried: a caller branches on this, so prose is not enough. */
function code(reason: unknown): string {
  return (reason as { code?: string } | undefined)?.code ?? "no code";
}

/** The code of the refusal a call makes, or a failure saying it did not refuse at all. */
async function refusal(fn: () => Promise<unknown>): Promise<string> {
  try {
    await fn();
  } catch (e) {
    return code(e);
  }
  throw new Error("expected a refusal, and got a result");
}
/**
 * A call's outcome EITHER WAY — its value, or the coded refusal it made. The shape cards (2327, a15a)
 * pin a DISJUNCTION rather than a decision: an argument in the wrong shape must be refused with a
 * code, or be the very same answer the right shape gives; the forbidden third outcome is an answer, of
 * a plausible shape, about something else, which is what both defects were. This is how that is
 * written once.
 */
async function settled<T>(
  fn: () => Promise<T> | T,
): Promise<{ ok: true; value: T } | { ok: false; code: string; message: string }> {
  try {
    return { ok: true as const, value: await fn() };
  } catch (e) {
    return { ok: false as const, code: code(e), message: (e as Error).message };
  }
}

/** A directory's entries, or none at all: a folder nobody wrote to is empty, not an error. */
function entriesIn(path: string): Deno.DirEntry[] {
  try {
    return [...Deno.readDirSync(path)];
  } catch {
    return [];
  }
}

/** What a reader of the board sees: every record, as <state>/<file>, sorted. */
function recordsIn(dir: string): string[] {
  const out: string[] = [];
  for (const state of STATES) {
    for (const entry of entriesIn(dir + "/" + state)) {
      if (entry.isFile && entry.name.endsWith(".md")) out.push(state + "/" + entry.name);
    }
  }
  return out.sort();
}

/** The lock a claim on this id takes: keyed by ID, and NOT beside the record it guards. */
function lockPath(dir: string, id: string): string {
  return dir + "/.claim/" + id + ".lock";
}

/**
 * No lock is HELD after a call, and no lock file sits outside .claim — a held one is a board nobody can claim
 * from. The lock FILES stay (`tasks.ts` `acquire` says why), so what is asked is the kernel lock itself, by
 * TAKING it and letting it go, so a lock a call kept HANGS the test here rather than failing it.
 * Not `tryLockSync`: a child spawned by another test file (`--parallel` is one process) holds a copy of
 * the descriptor until its exec, so a released lock can still answer held for a moment.
 */
async function locksIn(dir: string, sub = ""): Promise<string[]> {
  const out: string[] = [];
  for (const entry of entriesIn(sub === "" ? dir : dir + "/" + sub)) {
    const at = sub === "" ? entry.name : sub + "/" + entry.name;
    if (entry.isFile && entry.name.endsWith(".lock")) {
      if (!at.startsWith(".claim/")) out.push(at);
      else {
        using file = await Deno.open(dir + "/" + at, { write: true });
        await file.lock(true);
      }
    } else if (entry.isDirectory) out.push(...(await locksIn(dir, at)));
  }
  return out.sort();
}

/** Whether a kernel lock is held on this file right now - asked without waiting for it. */
function held(path: string): boolean {
  const file = Deno.openSync(path, { write: true });
  try {
    return !file.tryLockSync(true);
  } finally {
    file.close();
  }
}

/** The file name in a path the tests build, either way they build it. */
function nameOf(path: string): string {
  return path.split("/").pop() as string;
}

const WHY = "Work began as a sentence and lived nowhere, so two agents started the same task.";

Deno.test("task board: create writes ONE file into open/, and the state is the FOLDER", async () => {
  await withBoard(async (dir) => {
    const rec = await create({
      dir,
      title: "Ship the task board!",
      why: WHY,
      acceptance: ["five verbs and no sixth", "two concurrent claims have exactly one winner"],
      source: { who: "Xiaohu", words: "the board should live in the system library" },
      links: ["loom/library/task-board/README.md"],
    });
    assertEquals(rec.state, "open");
    assertEquals(rec.owner, "");
    assertEquals(
      rec.path,
      dir + "/open/" + rec.id + "-ship-the-task-board.md",
      "a new task is written into open/",
    );
    assertEquals(
      recordsIn(dir),
      ["open/" + nameOf(rec.path)],
      "one file per task, and no index beside it",
    );
    const text = Deno.readTextFileSync(rec.path);
    assert(text.startsWith("---\nid: " + JSON.stringify(rec.id) + "\n"));
    assert(
      !text.includes("\nstate:"),
      "the front matter carries no state: the folder is the state",
    );
    assertStringIncludes(text, "\n## Why\n");
    assertStringIncludes(text, "\n## Acceptance criteria\n");
    assertStringIncludes(text, "- two concurrent claims have exactly one winner\n");
    // And the same record reads back: the WHY and the criteria are what a brief is made from.
    const back = await show(rec.id, { dir });
    assertEquals(back.why, WHY);
    assertEquals(back.acceptance.length, 2);
    assertEquals(back.source.who, "Xiaohu");
    assertEquals(back.links, ["loom/library/task-board/README.md"]);
    assertEquals(back.path, rec.path);
    assertEquals(back.state, "open");
    // THE STATE IS THE FOLDER, so a record moved by any means IS in its new state: nothing in the
    // file has to be kept in step with it, which is the whole reason the field is gone.
    await Deno.mkdir(dir + "/done", { recursive: true });
    await Deno.rename(rec.path, dir + "/done/" + nameOf(rec.path));
    assertEquals((await show(rec.id, { dir })).state, "done");
    assertEquals((await list({ dir, state: "done" })).records.map((r) => r.id), [rec.id]);
    assertEquals((await list({ dir, state: "open" })).records, []);
    // And a board under a path that does not exist yet is made, one folder per state, on demand.
    const nested = dir + "/nested/board";
    const deep = await create({ dir: nested, title: "Nested", why: WHY, acceptance: ["x"] });
    assertEquals(recordsIn(nested), ["open/" + nameOf(deep.path)]);
  });
});

Deno.test("task board: claim is ATOMIC — two concurrent claims, exactly one winner", async () => {
  await withBoard(async (dir) => {
    const rec = await create({
      dir,
      title: "Only one of us",
      why: WHY,
      acceptance: ["exactly one claimer holds the task"],
    });
    const settled = await Promise.allSettled([
      claim(rec.id, { dir, owner: "agent-a", worktree: "/w/a" }),
      claim(rec.id, { dir, owner: "agent-b", worktree: "/w/b" }),
    ]);
    const won = settled.filter((r) => r.status === "fulfilled") as PromiseFulfilledResult<
      { owner: string }
    >[];
    const lost = settled.filter((r) => r.status === "rejected") as PromiseRejectedResult[];
    assertEquals(won.length, 1, "exactly one claim wins the race");
    assertEquals(lost.length, 1, "and the other is refused, not silently ignored");
    assertEquals(
      code(lost[0].reason),
      "ALREADY_CLAIMED",
      "the loser is told the task is already claimed",
    );
    // The winner is the one ON DISK, and it is on disk IN claimed/: the loser's owner and worktree
    // were never written at all, and the rename is what moved the record out of open/.
    const after = await show(rec.id, { dir });
    assertEquals(after.state, "claimed");
    assertEquals(after.owner, won[0].value.owner);
    assertEquals(after.worktree, won[0].value.owner === "agent-a" ? "/w/a" : "/w/b");
    assertEquals(recordsIn(dir), ["claimed/" + nameOf(after.path)]);
    assertEquals(
      await locksIn(dir),
      [],
      "the critical section is released, with nothing left in .claim",
    );
    // And the board is not cursed afterwards: reopen it and a later claimer still takes it.
    await update(rec.id, { dir, state: "open", owner: "", worktree: "" });
    assertEquals((await claim(rec.id, { dir, owner: "agent-c" })).owner, "agent-c");
    assertEquals(await locksIn(dir), []);
  });
});

Deno.test("task board: claim is atomic with MANY racers — still exactly one winner", async () => {
  await withBoard(async (dir) => {
    const rec = await create({ dir, title: "Six want it", why: WHY, acceptance: ["one winner"] });
    const settled = await Promise.allSettled(
      ["a", "b", "c", "d", "e", "f"].map((who) => claim(rec.id, { dir, owner: "agent-" + who })),
    );
    const won = settled.filter((r) => r.status === "fulfilled") as PromiseFulfilledResult<
      { owner: string }
    >[];
    assertEquals(won.length, 1, "six claims, one winner");
    for (const r of settled.filter((r) => r.status === "rejected") as PromiseRejectedResult[]) {
      assertEquals(code(r.reason), "ALREADY_CLAIMED");
    }
    const after = await show(rec.id, { dir });
    assertEquals(after.owner, won[0].value.owner);
    assertEquals(recordsIn(dir), ["claimed/" + nameOf(after.path)]);
    assertEquals(await locksIn(dir), []);
  });
});

Deno.test("task board: the module exports SIX verbs and no seventh", async () => {
  const mod = await import("../loom/library/task-board/tasks.ts");
  const names = Object.keys(mod).sort();
  assertEquals(names, [
    "DEFAULT_DIR",
    "VERSION",
    "claim",
    "create",
    "list",
    "readBoard",
    "release",
    "show",
    "spec",
    "update",
  ]);
  // SIX AND NOT FIVE SINCE 2026-10-21: `release` is the way OUT of a claim. `claim` refuses a second
  // claimer and `update` never took an owner, so a card claimed by an agent that failed to start, died
  // or was stopped said it was being worked on for ever, and the workaround - move it to another state
  // and back - reorders the notes. A claim with no exit is not a claim, it is a lock nobody holds the key
  // to. This assertion still earns its place: a seventh verb should be a deliberate decision, not drift.
  // `readBoard` IS NOT A VERB. The six verbs are async, and a RULES MODULE cannot await one:
  // `app_mcp.ts` calls `rules.event(...)` without an await, so an app whose rules READ a board would
  // otherwise have to reimplement the record grammar — which is the second parser this module exists
  // to prevent. It writes nothing and decides nothing, and `spec` does not document it.
  const verbs = names.filter((name) =>
    typeof (mod as Record<string, unknown>)[name] === "function" && name !== "readBoard"
  );
  assertEquals(verbs, ["claim", "create", "list", "release", "show", "update"]);
  assertEquals(
    Object.keys(mod.spec).sort(),
    verbs,
    "the spec documents exactly the verbs, and is not itself one",
  );
});

Deno.test("task board: readBoard({ dir }) is REFUSED or the SAME board, never a silent empty one", async () => {
  // Measured 2026-10-09 on this repo's board (t20261009-203105-2327): `readBoard(dir)` returned 142
  // records and `readBoard({ dir })` — the shape every VERB takes — returned 0. An empty board is a
  // LEGITIMATE answer to this function ("a board nobody wrote to is empty, not an error"), so nothing
  // downstream could tell the bag-for-a-directory mistake from a board nobody wrote to: the wrong call
  // was answered with a plausible board instead of a refusal. The card allows exactly two outcomes and
  // forbids the third — a refusal that says what to pass, or the same records — and this pins both
  // halves, keeping the choice free: whichever shape the module settles on, an empty array fails here.
  await withBoard(async (dir) => {
    const rec = await create({
      dir,
      title: "Read as printed",
      why: WHY,
      acceptance: ["readBoard(dir) is the call"],
    });
    const asString = readBoard(dir).records.map((r) => r.id);
    assertEquals(
      asString,
      [rec.id],
      "a STRING directory is the call, and it reads the whole board",
    );
    const outcome = (() => {
      try {
        return { ok: true as const, value: readBoard({ dir } as unknown as string) };
      } catch (e) {
        return { ok: false as const, code: code(e), message: (e as Error).message };
      }
    })();
    if (outcome.ok) {
      // Accepted: then it has to BE the board. A bag this reader half-honoured — { dir, state } read as
      // the whole board, filters dropped — would be the third outcome wearing a different hat.
      assertEquals(
        outcome.value.records.map((r) => r.id),
        asString,
        "an accepted bag must be the SAME board, not a filtered or empty one",
      );
    } else {
      // Refused: and the refusal has to be one a caller can act on — the shape refused, the call it
      // wants, and where the bag belongs. A message that says only "invalid" buys nothing.
      assertEquals(outcome.code, "INVALID");
      assertStringIncludes(outcome.message, "string");
      assertStringIncludes(outcome.message, "readBoard(dir)");
      assertStringIncludes(outcome.message, "list({ dir })");
    }
  });
});

Deno.test("task board: refusals carry a machine-readable code, never prose", async () => {
  await withBoard(async (dir) => {
    assertEquals(await refusal(() => show("t-nope", { dir })), "NOT_FOUND");
    assertEquals(await refusal(() => claim("t-nope", { dir, owner: "agent-a" })), "NOT_FOUND");
    assertEquals(recordsIn(dir), [], "a refused call makes no board at all");
    assertEquals(
      await refusal(() => create({ dir, title: "no criteria", why: WHY })),
      "INVALID",
      "a task with nothing to accept is not a task",
    );
    assertEquals(
      await refusal(() => create({ dir, title: "", why: WHY, acceptance: ["x"] })),
      "INVALID",
    );
    const rec = await create({ dir, title: "Codes", why: WHY, acceptance: ["x"] });
    assertEquals(await refusal(() => claim(rec.id, { dir })), "INVALID", "an owner is required");
    await claim(rec.id, { dir, owner: "agent-a" });
    assertEquals(await refusal(() => claim(rec.id, { dir, owner: "agent-b" })), "ALREADY_CLAIMED");
    assertEquals(await refusal(() => update(rec.id, { dir, state: "in-progress" })), "INVALID");
    assertEquals(await locksIn(dir), [], "a refusal never leaves the lock behind");
    // Two records carrying one id is CORRUPT rather than a guess about which one was meant, wherever
    // the two of them sit: an id that resolves to two files is a board telling two stories.
    await Deno.writeTextFile(
      dir + "/claimed/" + rec.id + "-a-second-file.md",
      "---\nid: " + rec.id + "\n---\n",
    );
    assertEquals(await refusal(() => show(rec.id, { dir })), "CORRUPT");
  });
});

// A record carrying a state field is a SECOND source for one fact, and a second source is what goes
// stale silently — a file saying done while it sits in open/. Refused, not ignored: ignoring it would
// leave the board reading correctly while the file lies to every reader that opens it. THE CALL THAT
// NAMES IT still refuses it (show is CORRUPT: the caller asked for a record and this one lies), and the
// BOARD is not failed by it: list reports the file in `broken` and lists the rest
// (t20260710-000000-0720 — the blast radius of one wrong file is that file).
Deno.test("task board: a state field is CORRUPT to the call that names it, and `broken` to the board", async () => {
  await withBoard(async (dir) => {
    const id = "t20260101-000000-beef";
    await Deno.mkdir(dir + "/open", { recursive: true });
    await Deno.writeTextFile(
      dir + "/open/" + id + "-says-done.md",
      [
        "---",
        "id: " + id,
        'title: "says done while sitting in open/"',
        "state: done",
        "---",
        "",
        "## Why",
        "",
        "Two sources for one fact is the drift this layout exists to stop.",
        "",
        "## Acceptance criteria",
        "",
        "- refused, not ignored",
        "",
      ].join("\n"),
    );
    assertEquals(await refusal(() => show(id, { dir })), "CORRUPT");
    const read = await list({ dir });
    assertEquals(read.records, [], "a record that lies about its state is not a row");
    assertEquals(read.broken.length, 1);
    assertStringIncludes(read.broken[0].reason, "state", "and the reason names the field");
  });
});

// A BOARD WITH ONE FILE THAT IS NOT A RECORD IS STILL A BOARD (card t20260710-000000-0720). Measured
// 2026-11-07 on this repo's board: two files for one card, the second hand-written with no front matter
// block at all, and `list` threw CORRUPT for the WHOLE board — one stray file made every other card
// unlistable, unclaimable and unreadable, and nothing said which file was the reason. The reader now
// answers with the records it could read BESIDE a `broken` list, one entry per unreadable file: the
// blast radius of a wrong file is that file.
Deno.test("task board: one unreadable file does not block the board — it is reported in `broken`", async () => {
  await withBoard(async (dir) => {
    const good = await create({
      dir,
      title: "A card that reads",
      why: WHY,
      acceptance: ["listed"],
    });
    // The exact shape that bit us: a stray file with no front matter block, sitting in a state folder, so
    // every reader of the board walked over it.
    await Deno.mkdir(dir + "/open", { recursive: true });
    const stray = dir + "/open/" + "t20260710-000000-0720-a-hand-written-note.md";
    await Deno.writeTextFile(stray, "# A hand-written note\n\nNo front matter block at all.\n");

    // THE LIST ANSWERS, and the unreadable file is NAMED with its reason — at the front of the answer.
    const read = await list({ dir });
    assertEquals(read.records.map((r) => r.id), [good.id], "the card that reads is listed");
    assertEquals(read.broken.length, 1, "one entry per unreadable file");
    assertEquals(read.broken[0].path, stray, "the entry names the file");
    assertEquals(read.broken[0].state, "open", "and the folder it sits in");
    assertStringIncludes(read.broken[0].reason, "front matter", "and WHY, so it can be fixed");

    // THE SAME READ THE PAGE AND THE TESTS USE, with the same two halves.
    const all = readBoard(dir);
    assertEquals(all.records.map((r) => r.id), [good.id]);
    assertEquals(all.broken.map((b) => b.path), [stray]);

    // AND NOTHING ELSE ON THE BOARD IS BLOCKED BY IT: show, claim and create all still work.
    assertEquals((await show(good.id, { dir })).title, "A card that reads");
    assertEquals((await claim(good.id, { dir, owner: "agent-a" })).owner, "agent-a");
    const second = await create({
      dir,
      title: "Created beside the unreadable file",
      why: WHY,
      acceptance: ["create still works"],
    });
    assertEquals(
      readBoard(dir).records.map((r) => r.id).sort(),
      [good.id, second.id].sort(),
      "both readable cards, and still the one broken file",
    );
    assertEquals(readBoard(dir).broken.length, 1);
  });
});

// THE OTHER HALF OF THE RULE: `broken` is for a file that CANNOT BE READ AS A RECORD, not for a card that
// is merely incomplete. A hand-written or migrated card may carry no tags, no links, no source and no
// timestamps at all and is still a card — its absent fields read as empty, which is what this tool has
// always done. The boundary is the two facts nothing downstream can invent: the id and the title.
Deno.test("task board: a card missing only optional fields is a card, not broken", async () => {
  await withBoard(async (dir) => {
    await Deno.mkdir(dir + "/open", { recursive: true });
    await Deno.writeTextFile(
      dir + "/open/t20260710-000001-0c01-sparse.md",
      [
        "---",
        "id: t20260710-000001-0c01",
        'title: "A hand-written card with no tags at all"',
        "---",
        "",
        "## Why",
        "",
        "It was written by hand, and nobody filled in the rest.",
        "",
        "## Acceptance criteria",
        "",
        "- it reads as a record",
        "",
      ].join("\n"),
    );
    const sparse = await list({ dir });
    assertEquals(sparse.broken, [], "an incomplete card is not a broken one");
    assertEquals(sparse.records.map((r) => r.id), ["t20260710-000001-0c01"]);
    assertEquals(sparse.records[0].tags, [], "the absent field reads as empty");
    assertEquals(sparse.records[0].owner, "");
    assertEquals(
      readBoard(dir).records[0].source.words,
      "",
      "the full record reads, with the absent source empty",
    );

    // THE BOUNDARY: a front matter block that carries no title cannot be a card — the row, the page and
    // the file name are all made from one — so it is broken, and the reason names the field.
    await Deno.writeTextFile(
      dir + "/open/t20260710-000002-0c02-untitled.md",
      ["---", "id: t20260710-000002-0c02", "---", "", "## Why", "", "No title.", ""].join("\n"),
    );
    const withUntitled = await list({ dir });
    assertEquals(withUntitled.records.map((r) => r.id), ["t20260710-000001-0c01"]);
    assertEquals(withUntitled.broken.length, 1);
    assertEquals(withUntitled.broken[0].path, dir + "/open/t20260710-000002-0c02-untitled.md");
    assertStringIncludes(
      withUntitled.broken[0].reason,
      "title",
      "the reason names the missing field",
    );
  });
});

Deno.test("task board: a hand-edited record reads back, and its state is the folder it lies in", async () => {
  await withBoard(async (dir) => {
    const id = "t20260101-000000-abcd";
    const title = 'A title with: a colon, a "quote" and a backslash \\';
    const text = [
      "---",
      "id: " + id,
      "title: " + JSON.stringify(title),
      "owner: hand",
      'worktree: ""',
      "created: 2026-01-01T00:00:00.000Z",
      "updated: 2026-01-01T00:00:00.000Z",
      "source:",
      "  who: hand",
      '  words: "typed by hand, not by this module"',
      "links:",
      "  - loom/library/task-board/README.md",
      "---",
      "",
      "## Why",
      "",
      "A hand edit must read back, or the format is not a format.",
      "",
      "## Acceptance criteria",
      "",
      "- the quotes and the colon round-trip",
      "- the links list is a list",
      "",
    ].join("\n");
    // Put it in claimed/ by hand: the folder is the only place a record's state is written, so a
    // hand edit chooses a state by choosing where it puts the file.
    await Deno.mkdir(dir + "/claimed", { recursive: true });
    await Deno.writeTextFile(dir + "/claimed/" + id + "-hand-edited.md", text);
    const rec = await show(id, { dir });
    assertEquals(rec.title, title);
    assertEquals(rec.state, "claimed", "the state is the folder, and this folder says claimed");
    assertEquals(rec.owner, "hand");
    assertEquals(rec.why, "A hand edit must read back, or the format is not a format.");
    assertEquals(rec.acceptance, [
      "the quotes and the colon round-trip",
      "the links list is a list",
    ]);
    assertEquals(rec.path, dir + "/claimed/" + id + "-hand-edited.md");
    // update() rewrites it through the same escaping, it is still the same title, and it stays in the
    // folder whose name is its state.
    const again = await update(id, { dir, note: { who: "hand", text: "still readable" } });
    assertEquals(again.title, title);
    assertEquals(again.state, "claimed");
    assertEquals(
      nameOf(again.path),
      id + "-a-title-with-a-colon-a-quote-and-a-backslash.md",
      "the name follows the title, and the id is still the handle",
    );
    assertStringIncludes(await Deno.readTextFile(again.path), "still readable");
    assertEquals((await show(id, { dir })).title, title);
  });
});

Deno.test("task board: update RENAMES into the new state's folder, appends a note, and follows a retitle", async () => {
  await withBoard(async (dir) => {
    const first = await create({ dir, title: "First", why: WHY, acceptance: ["a"] });
    await new Promise((resolve) => setTimeout(resolve, 20)); // distinct creation times, so order is a fact
    const second = await create({
      dir,
      title: "Second",
      why: WHY,
      acceptance: ["b"],
      owner: "someone",
    });
    assertEquals(
      (await list({ dir })).records.map((r) => r.id),
      [first.id, second.id],
      "oldest first",
    );
    const done = await update(first.id, {
      dir,
      state: "done",
      note: { who: "agent-a", text: "landed" },
    });
    assertEquals(done.state, "done");
    assertEquals(
      done.path,
      dir + "/done/" + first.id + "-first.md",
      "the state change IS the rename",
    );
    assertEquals(recordsIn(dir), [
      "done/" + nameOf(done.path),
      "open/" + nameOf(second.path),
    ]);
    assertEquals(done.notes.length, 1);
    assertEquals(done.notes[0].who, "agent-a");
    assert(done.updated >= done.created);
    assertEquals((await list({ dir, state: "open" })).records.map((r) => r.id), [second.id]);
    assertEquals((await list({ dir, owner: "someone" })).records.map((r) => r.id), [second.id]);
    assertStringIncludes(await Deno.readTextFile(done.path), "## Notes");
    // A state nobody has used yet has no folder until a record is moved into it.
    assertEquals(entriesIn(dir + "/dropped"), []);
    await update(second.id, { dir, state: "dropped" });
    assertEquals(
      recordsIn(dir).includes("dropped/" + nameOf(second.path)),
      true,
      "the state folder is created on demand",
    );
    // A retitle moves the FILE, not just the front matter: the id is the handle, the name is the
    // reader's, and a folder that says <id>-first.md for a task now called otherwise lies.
    const renamed = await update(first.id, { dir, title: "First and final" });
    assertEquals(renamed.path, dir + "/done/" + first.id + "-first-and-final.md");
    assertEquals(
      recordsIn(dir).includes("done/" + first.id + "-first.md"),
      false,
      "the old name is gone",
    );
    assertEquals((await show(first.id, { dir })).title, "First and final");
    assertEquals(await locksIn(dir), []);
  });
});

Deno.test("task board: an unused board is EMPTY, and ./tasks is the default the caller overrides", async () => {
  await withBoard(async (dir) => {
    assertEquals(DEFAULT_DIR, "./tasks", "the records default travels with the repo");
    assertEquals(VERSION, "4", "the record layout changed, and nothing older is migrated");
    assertEquals(
      (await list({ dir })).records,
      [],
      "a board nobody wrote to is empty, not an error",
    );
    assertEquals((await list({ dir })).broken, [], "and nothing on it is broken");
    assertEquals((await list({ dir, state: "open", owner: "nobody" })).records, []);
    assertEquals(
      (await list({ dir, state: "wip" })).records,
      [],
      "a word that is not a state is no board",
    );
  });
});

Deno.test("task board: the lock is a kernel lock on <dir>/.claim/<id>.lock — a leftover file blocks nothing, a dead holder's lock dies with it, and none beside the record", async () => {
  // The lock is the only thing standing between two claimers, so its PATH is pinned here as much as its
  // kind. It used to be a file created with O_EXCL, waited for on a 5 ms retry, reported BUSY after five
  // seconds and taken over as stale by mtime after a minute - so a holder that crashed blocked the task for a
  // minute. It is now `flock`: a FILE is not a lock, and a lock dies with the process that held it, so both
  // of the cases below are claimable at once. And - the bug the state-independent path fixes - a lock sitting
  // BESIDE the record is not the lock, because the record is renamed out from under it.
  await withBoard(async (dir) => {
    const rec = await create({ dir, title: "Locked", why: WHY, acceptance: ["x"] });
    const lock = lockPath(dir, rec.id);
    await Deno.mkdir(dir + "/.claim", { recursive: true });
    // WHAT A CRASH OF THE OLD KIND LEFT BEHIND: the file, and nobody holding it.
    await Deno.writeTextFile(lock, "someone else " + new Date().toISOString() + "\n");
    assertEquals((await claim(rec.id, { dir, owner: "agent-a" })).owner, "agent-a");
    await release(rec.id, { dir, owner: "agent-a" });

    // A HOLDER THAT DIES: another process takes the kernel lock, says so, and is killed holding it.
    const child = new Deno.Command(Deno.execPath(), {
      args: [
        "eval",
        "const f = await Deno.open(" + JSON.stringify(lock) + ", { write: true });" +
        "await f.lock(true); console.log('held'); await Deno.stdin.read(new Uint8Array(1));",
      ],
      stdin: "piped",
      stdout: "piped",
      stderr: "null",
    }).spawn();
    try {
      const reader = child.stdout.getReader();
      const first = await reader.read();
      assertEquals(
        new TextDecoder().decode(first.value).trim(),
        "held",
        "the other process holds it",
      );
      assert(held(lock), "and the kernel says so");
      reader.releaseLock();
    } finally {
      child.kill("SIGKILL");
      await child.status;
      await child.stdout.cancel().catch(() => {});
      await child.stdin.close().catch(() => {});
    }
    assertEquals((await claim(rec.id, { dir, owner: "agent-b" })).owner, "agent-b");
    assertEquals(await locksIn(dir), [], "the claim released the lock it took");

    // The old location is not the lock: a file beside the record blocks a claim not at all.
    const second = await create({ dir, title: "Not locked", why: WHY, acceptance: ["x"] });
    await Deno.writeTextFile(second.path + ".lock", "left behind by the folder-layout lock\n");
    assertEquals((await claim(second.id, { dir, owner: "agent-d" })).owner, "agent-d");
    assertEquals((await show(second.id, { dir })).state, "claimed");
  });
});

// A LIST-SHAPED field takes ONE PARAGRAPH or an array of them, and the STORED form is a list either
// way. This is the fix for the board's first real use: title and why are strings, so acceptance was
// passed as a string too and "(o.acceptance || []).map is not a function" came out of tasks.ts.
// A shape that cannot be a paragraph is now refused AT THE EDGE, by name, with a sentence saying what
// was expected.
Deno.test("task board: acceptance and links take one paragraph or an array, and any other shape is refused by name", async () => {
  await withBoard(async (dir) => {
    /** The refusal a call made: both its CODE and its TEXT are part of the contract. */
    const refused = async (fn: () => Promise<unknown>) => {
      try {
        await fn();
      } catch (e) {
        return e as { code?: string; message: string };
      }
      throw new Error("expected a refusal, and got a result");
    };

    // ONE paragraph, which is the obvious thing to pass when the other two fields are strings.
    const one = await create({
      dir,
      title: "One paragraph",
      why: WHY,
      acceptance: "the board takes a single sentence, as written",
      links: "loom/library/task-board/README.md",
    });
    assertEquals(one.acceptance, ["the board takes a single sentence, as written"]);
    assertEquals(one.links, ["loom/library/task-board/README.md"]);

    // SEVERAL, as an array of paragraphs, and the order is kept.
    const many = await create({
      dir,
      title: "Several paragraphs",
      why: WHY,
      acceptance: ["first the array form works", "and keeps its order"],
      links: ["a", "b"],
    });
    assertEquals(many.acceptance, ["first the array form works", "and keeps its order"]);
    assertEquals(many.links, ["a", "b"]);

    // ONE stored form: what create() wrote reads back through show() unchanged, which is what makes
    // the two ARGUMENT shapes safe.
    const stored = Deno.readTextFileSync(one.path);
    assertStringIncludes(stored, "- the board takes a single sentence, as written\n");
    assertEquals((await show(one.id, { dir })).acceptance, one.acceptance);

    // update() applies the SAME rule to the same fields.
    const patched = await update(one.id, {
      dir,
      acceptance: "rewritten as one paragraph",
      links: "c",
    });
    assertEquals(patched.acceptance, ["rewritten as one paragraph"]);
    assertEquals(patched.links, ["c"]);

    // A NUMBER and an OBJECT are the wrong shapes a caller produces by accident, and an array
    // HOLDING one is the third. Each refusal carries INVALID and SAYS WHAT WAS EXPECTED -- never the
    // .map TypeError from inside the verb, which is the failure this test exists for.
    const wrong: Array<[string, () => Promise<unknown>, string]> = [
      ["acceptance", () => create({ dir, title: "bad 1", why: WHY, acceptance: 7 }), "a number"],
      [
        "acceptance",
        () => create({ dir, title: "bad 2", why: WHY, acceptance: { text: "not a paragraph" } }),
        "an object",
      ],
      [
        "links",
        () => create({ dir, title: "bad 3", why: WHY, acceptance: ["x"], links: 7 }),
        "a number",
      ],
      [
        "tags",
        () => create({ dir, title: "bad 4", why: WHY, acceptance: ["x"], tags: 7 }),
        "a number",
      ],
      [
        "tags",
        () => update(one.id, { dir, tags: [{ label: "x" }] }),
        "an array holding an object",
      ],
      ["links", () => update(one.id, { dir, links: { url: "not a paragraph" } }), "an object"],
      [
        "acceptance",
        () => update(one.id, { dir, acceptance: ["a fine paragraph", 7] }),
        "an array holding a number",
      ],
      ["links", () => update(one.id, { dir, links: [{ url: "x" }] }), "an array holding an object"],
    ];
    for (const [field, call, what] of wrong) {
      const e = await refused(call);
      assertEquals(e.code, "INVALID", field + " vs " + what);
      assertEquals(
        e.message,
        field + " is a paragraph or an array of paragraphs, not " + what,
        field + " vs " + what,
      );
      assert(
        !e.message.includes(".map is not a function"),
        "the old failure never surfaces: " + field + " vs " + what,
      );
    }

    // And a refused call writes NOTHING: two records on the board, both in open/, no lock, no
    // half-written file.
    assertEquals(recordsIn(dir).length, 2, "only the two accepted tasks are on the board");
    assertEquals(recordsIn(dir).every((at) => at.startsWith("open/")), true);
    assertEquals(await locksIn(dir), []);
  });
});

Deno.test("task board: deferred is a state of its own — set down, which is NOT dropped", async () => {
  await withBoard(async (dir) => {
    const rec = await create({
      dir,
      title: "Parked",
      why: "not now",
      acceptance: ["pick it up later"],
    });
    assertEquals(rec.state, "open");
    const moved = await update(rec.id, { state: "deferred", dir });
    assertEquals(moved.state, "deferred");
    // THE FOLDER IS THE STATE, so the fact to pin is the path on disk, not a field:
    const inDeferred = [];
    for await (const e of Deno.readDir(dir + "/deferred")) inDeferred.push(e.name);
    assertEquals(inDeferred, [rec.id + "-parked.md"]);
    for await (const e of Deno.readDir(dir + "/open")) {
      throw new Error("the record is STILL in open/ beside a copy in deferred/: " + e.name);
    }
  });
});

// A "## " line INSIDE a criterion is content. The reader starts a section on any body line that
// begins "## " at column 0, so a writer that put a criterion's own lines there lost everything after
// it: the migrated record carrying an embedded "## SEQUENCING" line read back with 32 of its 44
// criteria GONE, and nothing was raised — the body just looked empty. The count is asserted FIRST,
// because that is the shape of the failure: reverting the writer and the reader takes it to 1.
Deno.test("task board: a criterion holding an embedded '## ' line survives the round trip", async () => {
  await withBoard(async (dir) => {
    const why = [
      "The migration wrote a document line straight into the body.",
      "## SEQUENCING was read as a SECTION",
      "and every criterion below it left the record.",
      // A line that is ALREADY escaped is not unescaped twice: the escape is the inverse of itself,
      // so what comes back is exactly what was written.
      "\\## a line that was already escaped",
    ].join("\n");
    const acceptance = [
      "the first criterion, one line",
      // The "## " line is NOT the first line of its criterion: that is the shape that was lost. The
      // bullet prefix protects a criterion's FIRST line, and nothing protected the rest.
      "a criterion whose second line is a heading:\n## SEQUENCING comes FIRST\nand the line under it",
      "a criterion with a list in it:\n- the bullet inside it\n- and another",
      "the last criterion",
    ];
    const rec = await create({ dir, title: "A heading in a criterion", why, acceptance });
    const back = await show(rec.id, { dir });
    assertEquals(back.acceptance.length, acceptance.length, "every criterion is still there");
    assertEquals(back.acceptance, acceptance, "and each one's text, line break and all");
    assertEquals(back.why, why, "a '## ' line in the why is prose, and comes back as prose");
    // The FILE is where it has to be right, and it says what it means: a criterion's further lines
    // are INDENTED under its bullet, so no reader — this module, a person, or deno fmt — sees a
    // section where there is content. The why has no bullet to sit under, so a heading-looking line
    // in it is ESCAPED, which is also what a markdown reader shows as "## SEQUENCING".
    const text = await Deno.readTextFile(rec.path);
    assertStringIncludes(
      text,
      "\n- a criterion whose second line is a heading:\n  ## SEQUENCING comes FIRST\n  and the line under it\n",
    );
    assertStringIncludes(text, "\n  - the bullet inside it\n");
    assertStringIncludes(text, "\n\\## SEQUENCING was read as a SECTION\n");
  });
});

// The pre-commit hook refuses an unformatted file, so a board whose records are not fmt-clean is a
// board nobody can commit — which is what happened to 28 of the 33 migrated records. Two of the
// things fmt rewrote: "- " in front of an entry that already began with "- ", which it read as a
// nested list ("- - **..."), and a criterion's own lines left down at column 0.
Deno.test("task board: an entry keeps its own marker, and a new record is fmt-clean", async () => {
  await withBoard(async (dir) => {
    const acceptance = [
      "- **The system root stays READ-ONLY.** An agent must never write the tree it was shipped with.",
      "## SEQUENCING comes FIRST\nand the line under it is the point",
      "1. **ONE LIBRARY**, as a document numbers it\n   with its own continuation",
      "a plain criterion",
    ];
    const rec = await create({ dir, title: "A record the hook will take", why: WHY, acceptance });
    const noted = await update(rec.id, {
      dir,
      note: { who: "agent-a", text: "the note's second line\n## X inside the note" },
    });
    const text = await Deno.readTextFile(noted.path);
    // NOT "- - **...", and not a criterion whose own text lost its marker: an entry that arrives
    // carrying a bullet marker is written with ONE marker — its own, under the entry's bullet — and
    // it comes back with the text it was given.
    assert(
      !/^- - /m.test(text),
      "an entry that already starts with a bullet marker is given no second one:\n" + text,
    );
    assertEquals(noted.acceptance, rec.acceptance, "the criteria come back whole");
    assertEquals((await show(rec.id, { dir })).notes, noted.notes, "and so does the note");
    await assertFmtClean(noted.path, text);
  });
});

// 9f46. THE SHAPE THE WRITER WAS MISSING: a field whose text is a PARAGRAPH and then a LIST.
// "Two agents started the same task.\n1. the state is the folder" is a list that INTERRUPTS the
// paragraph, and deno fmt writes the blank line between the two — so the record the writer had just
// produced was a record fmt rewrites: the inner-loop task's fmt step went red on a file nobody had
// touched, and the only way out was for the caller to know the rule and add the blank line by hand.
// The writer knows it now. A FIELD is text that has to be legal markdown wherever it is read, so the
// caller writes a paragraph and a list, and what lands on disk is what fmt would have made of them.
Deno.test("task board: a paragraph followed straight by a list is written fmt-clean", async () => {
  await withBoard(async (dir) => {
    const why = [
      "Two agents started the same task, because a sentence is not a board.",
      "1. the state is the folder",
      "2. the record is one file",
      "and the verb that moves it is a rename.",
    ].join("\n");
    const acceptance = [
      "the criterion that broke it:\nthe evidence:\n1. the first one\n2. the second one",
      "a plain criterion",
    ];
    const rec = await create({
      dir,
      title: "A paragraph interrupted by its own list",
      why,
      acceptance,
    });
    const noted = await update(rec.id, {
      dir,
      note: { who: "agent-a", text: "what the first run found:\n1. the list\n2. and the rule" },
    });
    const text = await Deno.readTextFile(noted.path);
    // THE BLANK LINE IS IN THE FILE, in the one place markdown wants it — between the paragraph and
    // the list under it — and nowhere else. The line after the list is a LAZY CONTINUATION of the
    // item above it, and deno fmt indents that to the list content column (3 after "1. "); the
    // writer puts it there too. Both rules were read off deno fmt rather than guessed at, and
    // assertFmtClean below is the judge rather than a second opinion about them.
    assertStringIncludes(
      text,
      "\nTwo agents started the same task, because a sentence is not a board.\n\n" +
        "1. the state is the folder\n2. the record is one file\n" +
        "   and the verb that moves it is a rename.\n",
    );
    // AND IT IS IN THE TEXT THAT COMES BACK. The text stored and the text returned are the same one,
    // so the why after the call is the normalized text rather than the one the caller typed — which
    // now exists nowhere. That is the price of a field that has to be markdown wherever it lands.
    assertEquals(
      noted.why,
      [
        "Two agents started the same task, because a sentence is not a board.",
        "",
        "1. the state is the folder",
        "2. the record is one file",
        "   and the verb that moves it is a rename.",
      ].join("\n"),
      "the why comes back as the file says it, blank line and indentation included",
    );
    // A CRITERION IS CONTENT OF A BULLET: its own list is already nested under the bullet, so the
    // two need no blank line between them and the text does not move at all.
    assertEquals(noted.acceptance, acceptance, "a criterion keeps its own list, unseparated");
    assertEquals((await show(rec.id, { dir })).notes, noted.notes, "and the note reads back whole");
    await assertFmtClean(noted.path, text);
  });
});

// THE WRITER NO LONGER TYPESETS: the record goes through `deno fmt --ext md -` as it is written
// (tasks.ts, formatRecord). Two things follow, and both are asserted here rather than described — the
// caller is handed the record ON DISK, content-level rewrites included, and fmt is not allowed to
// touch the front matter. Nothing below runs fmt to REPAIR a record: what is on disk came out of the
// write, and assertFmtClean is the second opinion on top of that.
Deno.test("task board: fmt's rewrites are the bytes on disk, and the record handed back is that record", async () => {
  await withBoard(async (dir) => {
    const why = [
      "the caller wrote *star emphasis* and a space inside `inline code `.",
      "and a second line, which is the same paragraph to markdown.",
    ].join("\n");
    const acceptance = ["a criterion with *star emphasis* and `code sentence ` in it"];
    const rec = await create({ dir, title: "What fmt rewrites", why, acceptance });
    const noted = await update(rec.id, {
      dir,
      note: { who: "agent", text: "a note with *star emphasis* and `code sentence `" },
    });
    const text = await Deno.readTextFile(noted.path);
    // THE REWRITE IS ON DISK, put there by the write: the asterisk emphasis fmt prefers, and the
    // trailing space it drops inside inline code.
    assert(text.includes("_star emphasis_"), "the emphasis fmt writes is on disk:\n" + text);
    assert(!text.includes("*star emphasis*"), "and the asterisk form is not:\n" + text);
    assert(text.includes("`inline code`"), "the trailing space fmt drops is gone:\n" + text);
    // AND WHAT CAME BACK IS THAT RECORD. The why is the section's own bytes; the criterion is the
    // line under its bullet; the note is the Notes section, bullet and continuation lines and all.
    // Each is compared against the FILE, not against what the caller passed in — which is the
    // difference between "the write happened" and "the write happened the way I meant it".
    const whyAt = text.indexOf("\n## Why\n\n") + "\n## Why\n\n".length;
    assertEquals(noted.why, text.slice(whyAt, text.indexOf("\n## Acceptance criteria\n")).trim());
    assertEquals(noted.acceptance, ["a criterion with _star emphasis_ and `code sentence` in it"]);
    const notesAt = text.indexOf("\n## Notes\n\n") + "\n## Notes\n\n".length;
    const onDisk = text.slice(notesAt).replace(/\n+$/, "").split("\n");
    const note = noted.notes[0];
    assertEquals(onDisk[0], "- " + note.at + " (" + note.who + "): " + note.text.split("\n")[0]);
    assertEquals(
      onDisk.slice(1).join("\n"),
      note.text.split("\n").slice(1).map((line: string) => line === "" ? "" : "  " + line).join(
        "\n",
      ),
      "every line under a note's bullet carries the reader's two-space continuation",
    );
    // A record read again is the same record: what came back is not a shape only the call that made
    // it can produce.
    const back = await show(rec.id, { dir });
    assertEquals(back.why, noted.why);
    assertEquals(back.acceptance, noted.acceptance);
    assertEquals(back.notes, noted.notes);
    await assertFmtClean(noted.path, text);
  });
});

// THE CARD ASKED WHICH WAY TO GO ON A NOTE'S CONTINUATION LINES, and expected fmt to MERGE them. It
// does not: deno.json sets proseWrap "preserve", so a line break written stays a line break, and the
// sample that was supposed to merge came back whole (measured 2026-10-09). What fmt DOES do is
// re-indent a LAZY continuation — one left at column 0 — to the bullet's own column, and what it does
// NOT do is indent a line after a BLANK line: that one is a new paragraph, it stands at column 0, and
// parseNotes reads only "- " and "  ", so the paragraph would leave the record with nothing raised.
// So the two spaces stay the writer's job — they are the READER's marker, like "## " and its escape,
// and not layout — and a blank line stays blank, which is what carries the caller's own paragraphs.
Deno.test("task board: a note keeps its line breaks and its paragraph boundary", async () => {
  await withBoard(async (dir) => {
    const rec = await create({ dir, title: "A note in paragraphs", why: WHY, acceptance: ["x"] });
    const written = [
      "first line",
      "its continuation",
      "",
      "second paragraph",
      "its own continuation",
    ]
      .join("\n");
    const noted = await update(rec.id, { dir, note: { who: "agent-b", text: written } });
    const text = await Deno.readTextFile(noted.path);
    const note = noted.notes[0];
    assertEquals(note.text, written, "the note comes back exactly as written, paragraphs and all");
    assertStringIncludes(
      text,
      "\n- " + note.at + " (agent-b): first line\n  its continuation\n\n  second paragraph" +
        "\n  its own continuation\n",
    );
    assertEquals((await show(rec.id, { dir })).notes, noted.notes);
    await assertFmtClean(noted.path, text);
  });
});
// THE CARD'S OWN COMBINATION (t20261009-201733-f0aa), in ONE record and end to end: a continuation line
// that follows a BLANK line — which fmt does not treat as a lazy continuation, so the writer's own two
// spaces are what keeps the line in the field — AND a trailing space inside `inline code`, which fmt
// drops as a content-level rewrite. Both of them, in the why, in a criterion and in a note. The card's
// evidence was bytes on disk that fmt then changed, so what is asserted here is the whole chain: the
// bytes the writer leaves, judged by deno fmt in a subprocess of its own, the record READ BACK, and
// then written a SECOND time — because a write is a read and a write, and a shape that only survives
// one of them is the bug.
Deno.test("task board: a record carrying both a blank-line continuation and a trailing space in inline code is fmt-clean", async () => {
  await withBoard(async (dir) => {
    const why = [
      "first paragraph, with a space inside `inline code ` and *star emphasis* in it",
      "",
      "second paragraph, and this line follows a BLANK line",
      "so it is nobody's lazy continuation",
    ].join("\n");
    const criterion = [
      "a criterion whose first line carries `code ` in inline code",
      "",
      "and whose second paragraph follows a blank line",
      "with its own continuation",
    ].join("\n");
    const note = [
      "a note with `code ` in it",
      "",
      "a second paragraph after a blank line",
      "and its continuation",
    ].join("\n");
    const rec = await create({
      dir,
      title: "The card's own combination",
      why,
      acceptance: [criterion],
    });
    const noted = await update(rec.id, { dir, note: { who: "agent", text: note } });
    const text = await Deno.readTextFile(noted.path);
    // THE PARAGRAPH BOUNDARY IS THE CALLER'S and fmt agrees it is one — a blank line stays a blank
    // line — and what follows it is written where the reader expects it: column 0 in the why, the
    // note's own two-space continuation in the note, the entry's own column under its bullet.
    assertStringIncludes(
      text,
      "\n## Why\n\nfirst paragraph, with a space inside `inline code` and _star emphasis_ in it\n\n" +
        "second paragraph, and this line follows a BLANK line\nso it is nobody's lazy continuation\n",
    );
    assertStringIncludes(
      text,
      "- a criterion whose first line carries `code` in inline code\n\n" +
        "  and whose second paragraph follows a blank line\n  with its own continuation\n",
    );
    // AND WHAT CAME BACK IS THAT RECORD: fmt's two rewrites are in the text the caller is handed, so
    // the boundary and the dropped space are one fact about the one write that produced them.
    assertEquals(
      noted.notes[0].text,
      "a note with `code` in it\n\na second paragraph after a blank line\nand its continuation",
    );
    await assertFmtClean(noted.path, text);
    // OVER THE BYTES THE FIRST WRITE LEFT: a continuation fmt would re-indent, or a line the reader
    // drops, shows up here and nowhere else.
    const twice = await update(noted.id, { dir, note: { who: "agent", text: "one more line" } });
    assertEquals(twice.why, noted.why);
    assertEquals(twice.acceptance, noted.acceptance);
    assertEquals(twice.notes[0].text, noted.notes[0].text);
    await assertFmtClean(twice.path, await Deno.readTextFile(twice.path));
  });
});

// A REWRITE MUST NOT EAT A PARAGRAPH (t20261005-074713-d235). A migrated record's `## Notes` is
// sometimes a PLAIN PARAGRAPH rather than the tool's bullet — the real one is
// board/done/t20261005-041822-f41e-state-claim.md, and the line below is its line — and parseNotes
// read only "- " and "  ", so the next update, which re-renders the whole record from what it read,
// wrote the paragraph out of the record and raised NOTHING. This board is long-term storage: a
// paragraph does not get to leave it in silence.
Deno.test("task board: a paragraph under ## Notes survives a write, verbatim, and an escaped '## ' in it stays escaped", async () => {
  await withBoard(async (dir) => {
    const id = "t20260101-000000-f41e";
    const legacy = "2026-10-05 落地：3c479e7（状态即文件夹＋锁挪到 .claim/），merge d738089。";
    const escaped = "\\## SEQUENCING stands here, and a reader must not take it for a section";
    const embedded = "## SEQUENCING stands here, and a reader must not take it for a section";
    await Deno.mkdir(dir + "/open", { recursive: true });
    await Deno.writeTextFile(
      dir + "/open/" + id + "-migrated.md",
      [
        "---",
        "id: " + id,
        'title: "A migrated record"',
        'owner: ""',
        'worktree: ""',
        "created: 2026-01-01T00:00:00.000Z",
        "updated: 2026-01-01T00:00:00.000Z",
        "source:",
        '  who: ""',
        '  words: ""',
        "links: []",
        "---",
        "",
        "## Why",
        "",
        WHY,
        "",
        "## Notes",
        "",
        legacy,
        "",
        escaped,
        "",
        "## Acceptance criteria",
        "",
        "- the criterion under Notes is still a criterion",
        "",
      ].join("\n"),
    );
    // THE READER SEES THE PARAGRAPH, in the shape the file has it in: no bullet, and `at`/`who` empty
    // because the file states neither. The escaped line comes back as the text it escapes, which is
    // what makes writing it back a no-op rather than a second backslash.
    const read = await show(id, { dir });
    assertEquals(read.notes.length, 1);
    assertEquals(
      [read.notes[0].at, read.notes[0].who, read.notes[0].text],
      ["", "", legacy + "\n\n" + embedded],
    );
    assertEquals(read.acceptance, ["the criterion under Notes is still a criterion"]);
    // AND A WRITE PUTS IT BACK. This is the half that was missing: one update appends a bullet to the
    // section, and the paragraph is still there — column 0, its own words, its own paragraph break,
    // and the "## " line still escaped, so it cannot read as the section that follows it.
    const once = await update(id, { dir, note: { who: "agent", text: "a note of my own" } });
    const text = await Deno.readTextFile(once.path);
    assertStringIncludes(text, "\n## Notes\n\n" + legacy + "\n\n" + escaped + "\n\n- ");
    assertEquals(once.notes[0].text, legacy + "\n\n" + embedded);
    assertEquals(
      once.acceptance,
      ["the criterion under Notes is still a criterion"],
      "the sections around Notes are not the paragraph's to take",
    );
    // TWICE, because a write is a READ and a write: a shape only the first call can produce is a
    // paragraph that has become a bullet the second time round, or one that is gone.
    const twice = await update(id, { dir, note: { who: "agent", text: "and another" } });
    const again = await Deno.readTextFile(twice.path);
    assertStringIncludes(again, "\n## Notes\n\n" + legacy + "\n\n" + escaped + "\n\n- ");
    assertEquals(
      twice.notes.map((n: { text: string }) => n.text),
      [legacy + "\n\n" + embedded, "a note of my own", "and another"],
    );
    assertEquals(twice.acceptance, ["the criterion under Notes is still a criterion"]);
    await assertFmtClean(twice.path, again);
  });
});

// FMT IS NOT ALLOWED TO TOUCH THE FRONT MATTER, and "it did not" needs the bytes rather than a
// glance: the block on disk is compared to the one the writer's own emitter produces, field for field,
// quoting and indentation included. Anything fmt rearranged — a requoted scalar, a realigned list, a
// reordered field — fails here instead of in a diff somebody reads three weeks later.
Deno.test("task board: the front matter on disk is the writer's own bytes, untouched by fmt", async () => {
  await withBoard(async (dir) => {
    const links = ["loom/library/task-board/README.md"];
    const tags = ["task-board", "has: colon"];
    const title = 'A title with "quotes", a colon: and a # hash';
    const words = 'a source with a "quote" in it';
    const rec = await create({
      dir,
      title,
      why: WHY,
      acceptance: ["x"],
      source: { who: "Xiaohu", words },
      links,
      tags,
    });
    const noted = await update(rec.id, {
      dir,
      owner: "agent-a",
      worktree: "/tmp/wt",
      note: { who: "agent", text: "n" },
    });
    const text = await Deno.readTextFile(noted.path);
    const front = text.slice(0, text.indexOf("\n---\n", 4) + 4);
    assertEquals(
      front,
      [
        "---",
        "id: " + JSON.stringify(noted.id),
        "title: " + JSON.stringify(noted.title),
        "owner: " + JSON.stringify(noted.owner),
        "worktree: " + JSON.stringify(noted.worktree),
        "created: " + JSON.stringify(noted.created),
        "updated: " + JSON.stringify(noted.updated),
        "source:",
        "  who: " + JSON.stringify(noted.source.who),
        "  words: " + JSON.stringify(noted.source.words),
        "links:",
        "  - " + JSON.stringify(links[0]),
        "tags:",
        "  - " + JSON.stringify(tags[0]),
        "  - " + JSON.stringify(tags[1]),
        "---",
      ].join("\n"),
    );
    const back = await show(rec.id, { dir });
    assertEquals(back.title, title);
    assertEquals(back.source.words, words);
    assertEquals(back.links, links);
    assertEquals(back.tags, tags);
    await assertFmtClean(noted.path, text);
  });
});

// THE CONFIG IS THE RECORD'S, NOT THE WORKING DIRECTORY'S. `deno fmt` resolves a FILE's config by
// walking up from that file, and read from stdin it has no file to walk up from — so a record would be
// formatted by whatever config the process happens to sit in, while the gate that judges it uses the
// tree it lives in. Measured 2026-10-09: under the DEFAULT config a note's continuation lines came
// back MERGED, under this repo's proseWrap "preserve" they were untouched. So the writer resolves the
// nearest deno.json above the BOARD and passes it. This test proves the resolution by giving a board a
// config of its own, with a line width no repo default uses, and watching the bytes obey THAT one.
Deno.test("task board: the record is formatted by the config above IT, not the working directory's", async () => {
  const home = await scratchDir("task-board-own-config-");
  try {
    const config = home + "/deno.json";
    await Deno.writeTextFile(
      config,
      JSON.stringify({ fmt: { lineWidth: 40, proseWrap: "always" } }),
    );
    const why =
      "one long sentence that a reflowing configuration has to break into several lines, " +
      "because it is far wider than forty columns";
    const rec = await create({
      dir: home + "/board",
      title: "A board with its own config",
      why,
      acceptance: ["a criterion"],
    });
    const text = await Deno.readTextFile(rec.path);
    const at = text.indexOf("\n## Why\n\n") + "\n## Why\n\n".length;
    const onDisk = text.slice(at, text.indexOf("\n## Acceptance criteria\n")).trim();
    assert(
      onDisk.includes("\n"),
      "the why was REFLOWED by the board's own config, not left as one line:\n" + onDisk,
    );
    for (const line of onDisk.split("\n")) {
      assert(line.length <= 40, "and no line is wider than its lineWidth: " + JSON.stringify(line));
    }
    assertEquals(
      rec.why,
      onDisk,
      "what came back is the reflowed text, since that is what is on disk",
    );
    await assertFmtClean(rec.path, text, config);
  } finally {
    await Deno.remove(home, { recursive: true });
  }
});

// AND WHEN THE RECORD'S TREE HAS NO CONFIG AT ALL, the writer must still not let the WORKING DIRECTORY
// decide. `deno fmt` read from stdin has no file to walk up from, so with no --config at all it uses
// whatever config the process's cwd resolves to — this repo's deno.json, when these tests run from the
// repo — while the gate, `deno fmt --check <record>`, resolves for a FILE from the record's own tree
// and uses deno's DEFAULTS. A board a caller keeps outside any repo (a machine-local ~/tasks) is
// exactly that case. `--no-config` is the other half of the same resolution.
//
// SO THE CALLER'S LINE BREAKS COME BACK JOINED — that is the point rather than a cost: the gate for a
// file in THIS tree is deno's defaults (proseWrap reflowing), and a writer whose bytes the gate refuses
// is worse than prose the gate reflows. The why here is one short line plus a continuation, well
// inside the default lineWidth, so what the assertion below is about is the CONFIG rather than about
// where a reflowing formatter wraps.
Deno.test("task board: a board in a tree with no deno.json is written by deno's defaults, not by the working directory's config", async () => {
  await withBoard(async (dir) => {
    const why = "one short line of a paragraph\nand its continuation";
    const rec = await create({
      dir,
      title: "No config above me",
      why,
      acceptance: ["a criterion"],
    });
    const text = await Deno.readTextFile(rec.path);
    // THE GATE'S OWN PATH: a FILE argument, no --config, so fmt resolves from the record's tree. With
    // the cwd's config formatting the record instead, THIS is the assertion that goes red.
    await assertFmtClean(rec.path, text);
    assertEquals(
      rec.why,
      "one short line of a paragraph and its continuation",
      "deno's defaults joined the two lines: the record is the default config's product",
    );
  }, { bare: true });
});
// A FORMATTER THAT DID NOT RUN IS NOT A RECORD THAT GOT WRITTEN. The module refuses to write when fmt
// cannot be run or exits non-zero, and the way to make fmt fail for real is a deno.json it cannot read
// — which means the CALL has to have that directory as its cwd, so this drives it in a subprocess of
// its own rather than changing this process's cwd under the tests running beside it.
Deno.test("task board: when deno fmt cannot run, the write is REFUSED and nothing lands", async () => {
  const dir = await scratchDir("task-board-nofmt-");
  try {
    await Deno.writeTextFile(dir + "/deno.json", "{ this is not json\n");
    const tasks = new URL("../loom/library/task-board/tasks.ts", import.meta.url).href;
    const probe = dir + "/probe.ts";
    const board = dir + "/board";
    await Deno.writeTextFile(
      probe,
      [
        "import { create } from " + JSON.stringify(tasks) + ";",
        "try {",
        "  const rec = await create({ dir: " + JSON.stringify(board) +
        ', title: "t", why: "w", acceptance: ["a"] });',
        '  console.log("WROTE " + rec.path);',
        "} catch (e) {",
        '  console.log("REFUSED " + e.code + " | " + e.message);',
        "}",
      ].join("\n"),
    );
    // --no-config for the PROBE only: its own deno.json is the broken one on purpose, and the write
    // it performs inherits this cwd — which is what makes the module's own deno fmt fail.
    const ran = await new Deno.Command(Deno.execPath(), {
      args: ["run", "-A", "--no-config", probe],
      cwd: dir,
      stdout: "piped",
      stderr: "piped",
    }).output();
    const said = new TextDecoder().decode(ran.stdout) + new TextDecoder().decode(ran.stderr);
    assertStringIncludes(said, "REFUSED FMT", "the refusal carries the code a caller branches on");
    assertStringIncludes(said, "deno fmt refused the record", "and says which formatter refused");
    assertStringIncludes(said, "deno.json", "and quotes what fmt said, so it can be acted on");
    assertStringIncludes(said, "nothing was written", "and says the write did not happen");
    assertEquals(entriesIn(board + "/open"), [], "no record was written");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("task board: tags are OPTIONAL, round-trip, and update REPLACES them", async () => {
  await withBoard(async (dir) => {
    // WRITTEN THE WAY links IS: `tags: []` when nobody tagged the record, a block list of scalars when
    // they did — which is what keeps a hand-edited file inside the grammar the parser reads.
    const plain = await create({ dir, title: "Untagged", why: WHY, acceptance: ["a"] });
    assertEquals(plain.tags, [], "a record nobody tagged has an empty list, not a missing field");
    assertStringIncludes(Deno.readTextFileSync(plain.path), "\ntags: []\n");

    const tagged = await create({
      dir,
      title: "Tagged",
      why: WHY,
      acceptance: ["a"],
      tags: ["release:one", "page"],
    });
    assertEquals(tagged.tags, ["release:one", "page"]);
    // ONE paragraph is the same list as an array of one, exactly as acceptance and links behave.
    const one = await create({
      dir,
      title: "One tag",
      why: WHY,
      acceptance: ["a"],
      tags: "release:two",
    });
    assertEquals(one.tags, ["release:two"]);
    // STORED as scalars, quoted like every other scalar, so a tag holding a colon survives a round trip
    // and a hand edit of the file stays readable.
    assertStringIncludes(Deno.readTextFileSync(tagged.path), '  - "release:one"\n');
    assertEquals((await show(tagged.id, { dir })).tags, ["release:one", "page"]);

    // LIST carries them too: a summary is what a reader picks a task from, and a tag is part of that.
    const summaries = (await list({ dir })).records;
    assertEquals(summaries.find((s) => s.id === tagged.id)?.tags, ["release:one", "page"]);
    assertEquals(summaries.find((s) => s.id === plain.id)?.tags, []);

    // UPDATE REPLACES the whole list; it does not append, because a caller's word is the whole of it.
    assertEquals((await update(tagged.id, { dir, tags: ["page"] })).tags, ["page"]);
    assertEquals((await update(tagged.id, { dir, tags: "release:two" })).tags, ["release:two"]);
    const cleared = await update(tagged.id, { dir, tags: [] });
    assertEquals(
      cleared.tags,
      [],
      "an empty list clears them, and is not the same as saying nothing",
    );
    assertStringIncludes(Deno.readTextFileSync(cleared.path), "\ntags: []\n");
    // A patch that does not NAME tags does not touch them.
    await update(tagged.id, { dir, tags: ["kept"] });
    assertEquals((await update(tagged.id, { dir, owner: "someone" })).tags, ["kept"]);
    assertEquals((await show(tagged.id, { dir })).owner, "someone");
  });
});

Deno.test("task board: a record written before the field existed reads as EMPTY, and is not migrated", async () => {
  await withBoard(async (dir) => {
    // The exact shape this module wrote at VERSION 3: no `tags` line anywhere in it.
    const id = "t20260101-000000-abcd";
    const text = [
      "---",
      "id: " + id,
      'title: "Written before tags existed"',
      'owner: ""',
      'worktree: ""',
      "created: 2026-01-01T00:00:00.000Z",
      "updated: 2026-01-01T00:00:00.000Z",
      "source:",
      '  who: ""',
      '  words: ""',
      "links:",
      "  - loom/library/task-board/README.md",
      "---",
      "",
      "## Why",
      "",
      "A field the format made optional may not become one a reader insists on.",
      "",
      "## Acceptance criteria",
      "",
      "- a record with no tags reads as an empty list",
      "",
    ].join("\n");
    await Deno.mkdir(dir + "/open", { recursive: true });
    const path = dir + "/open/" + id + "-old-record.md";
    await Deno.writeTextFile(path, text);

    assertEquals((await show(id, { dir })).tags, [], "show");
    assertEquals((await list({ dir })).records[0].tags, [], "list");
    assertEquals(
      readBoard(dir).records[0].tags,
      [],
      "readBoard, which is the reader a rules module uses",
    );
    // READING MIGRATES NOTHING: the bytes are the bytes that were there.
    assertEquals(Deno.readTextFileSync(path), text, "a read wrote to the record");
  });
});

// ── the board's own records, which are no longer in this repository ───────────────────────────────────
//
// "task board: every record already on the board still parses, and reading it changes nothing" lived here,
// and its fixture was THIS REPO'S OWN `board/` on purpose: the promise is that records already on disk stay
// valid without migration, and only REAL records can fail it. A parser change, a grammar change or a stray
// file under a state folder is what it catches.
//
// THE RECORDS MOVED, SO THE TEST MOVED WITH THEM. On 2026-10-10 the board left this repository — it lives
// with the design docs, in the private working record — so there is no `board/` here to be its fixture and
// a copy of it would guard nothing. It is now `loom-hq/tests/board_records_test.ts`, where the records are,
// reaching THIS repo's `tasks.ts` through `LOOM_SRC` (the road the guards that repository already has take
// to `loom/main.ts`), and failing loudly when it cannot find a checkout.
//
// NOTHING THE SYSTEM BOARD PROMISES IS LEFT UNGUARDED: every other test in this file builds the board it
// asserts about, so what the format accepts, refuses and writes is pinned here, on trees a test owns.

// ── what help PRINTS, and the field names it prints ─────────────────────────────────────────────────
//
// t20261009-074324-d1bb and t20261009-181636-8608 are the two cards these test: the signature help
// prints has to be one you can CALL, and the names it prints are the names a verb takes. Both are read
// off help's own renderer — "signature", which "renderSpec" (loom/repl/js/help.ts) puts on the first
// line of every help text — so neither can be satisfied by a string that merely looks right here.

/** The five verbs. */
const VERBS = ["create", "list", "show", "claim", "update"] as const;
type Verb = typeof VERBS[number];

/** The line "help(tools.board.<verb>)" prints first: the signature, its await and its name included. */
function printedSignature(verb: Verb): string {
  // "server" is the namespace a loadTools name renders under, which is how the line reads board.update.
  return signature({ ...spec[verb], server: "board", name: verb });
}

/** A parameter named in a printed signature, without the "?" that marks it optional. */
function paramName(part: string): string {
  return part.trim().replace(/\?$/, "");
}

/** Split a parameter list on the commas that are NOT inside braces: one object is one part. */
function splitTop(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "{") depth++;
    else if (ch === "}") depth--;
    else if (ch === "," && depth === 0) {
      out.push(text.slice(start, i));
      start = i + 1;
    }
  }
  out.push(text.slice(start));
  return out;
}

/**
 * What a printed line says its caller may pass, split the two ways the renderer writes it: the
 * parameters before the braces are positional, and the braces name the FIELDS of the one options
 * object. This is the whole vocabulary of the call below — nothing here knows anything the printed
 * text does not say.
 */
function printedParams(printed: string): { positional: string[]; fields: string[] } {
  const inside = printed.slice(printed.indexOf("(") + 1, printed.lastIndexOf(")"));
  const positional: string[] = [];
  const fields: string[] = [];
  for (const part of splitTop(inside)) {
    const text = part.trim();
    if (text.startsWith("{")) fields.push(...splitTop(text.slice(1, -1)).map(paramName));
    else positional.push(paramName(text));
  }
  return { positional, fields };
}

/**
 * THE CALL THE PRINTED LINE DESCRIBES, as an argument list — and only two rules, because two are all
 * an agent reading help has: every parameter before the braces is passed positionally, in that order
 * (the id of "update(id, { ... })"), and the braces are the ONE object that follows them, holding
 * exactly the fields they name — so "show(id, { dir? })" is show(id, { dir }).
 *
 * There is no third rule any more. A bare `opts` token used to sit between the two
 * ("show(id, opts?, { dir? })"), naming the object in front of it; a reader who passed both it and
 * the object handed the second one to a parameter nothing reads (t20261009-185511-aee4). A printed
 * line with NO positional at all — the single-object "update({ id, state?, ... })" that card d1bb
 * was filed about — is taken at its word as ONE object, and that is the call that must fail: the
 * record's id lands where the caller's patch belongs.
 */
function printedCall(
  verb: Verb,
  values: Record<string, unknown>,
): { printed: string; args: unknown[] } {
  const printed = printedSignature(verb);
  const { positional, fields } = printedParams(printed);
  const options: Record<string, unknown> = {};
  for (const field of fields) options[field] = values[field];
  // A printed name with no value behind it is passed as `undefined`, never quietly replaced by the
  // object: what a name means is the value the caller has for it, and that is how the test goes red for
  // a spec whose `positional` prints a token nobody can pass.
  const args: unknown[] = positional.map((param) => values[param]);
  // The braces are the LAST argument: after every positional for a verb that has one, and alone for a
  // verb whose only parameter is the bag ("create", "list").
  if (fields.length || args.length === 0) args.push(options);
  return { printed, args };
}

/**
 * A verb called the way its printed line describes it: positionally. Handing the arguments over one by
 * one is what makes the arity REAL — the second object of a three-argument rendering lands nowhere,
 * which is the difference the printed line is not allowed to hide.
 */
async function callPrinted(verb: Verb, args: unknown[]): Promise<unknown> {
  switch (verb) {
    case "create":
      return await create(args[0]);
    case "list":
      return await list(args[0]);
    case "show":
      return await show(args[0] as string, args[1]);
    case "claim":
      return await claim(args[0] as string, args[1]);
    case "update":
      return await update(args[0] as string, args[1]);
  }
}

/** The refusal a call made, its PROSE included: this test's subject is the names in the sentence. */
async function refusalText(fn: () => unknown): Promise<{ code: string; message: string }> {
  try {
    await fn();
  } catch (e) {
    return { code: code(e), message: (e as Error).message };
  }
  throw new Error("expected a refusal, and got a result");
}

const NOTE = "the call the printed line describes";

Deno.test("task board: the signature help PRINTS for a verb is one you can call", async () => {
  await withBoard(async (dir) => {
    // Every field any verb's braces name, so the parser can pass whichever ones the line it read
    // happens to mention. The id is filled in by the create below: no printed line but its own says id
    // before the record exists.
    const values: Record<string, unknown> = {
      dir,
      title: "Called as printed",
      why: WHY,
      acceptance: ["the printed signature is the signature you call"],
      links: ["loom/library/task-board/tasks.ts"],
      tags: ["help"],
      source: { who: "the card", words: "help printed a signature I could not call" },
      owner: "agent-printed",
      worktree: "wt-printed",
      state: "open",
      note: { who: "agent-printed", text: NOTE },
    };
    let id = "";
    for (const verb of VERBS) {
      const { printed, args } = printedCall(verb, { ...values, id });
      const got = await callPrinted(verb, args);
      // create answers the RECORD and the two reading verbs answer `{ broken, records }` — the shape
      // readBoard and list document. Either way the record the call was about has to be in the answer.
      const answer = got as { records?: Array<{ id: unknown }> };
      const one = answer.records === undefined ? got : answer.records.find((r) => r.id === id);
      assert(one, printed + " returned nothing that could be the record: " + JSON.stringify(got));
      if (verb === "create") id = String((one as { id: unknown }).id);
      else {assertEquals(
          (one as { id: unknown }).id,
          id,
          printed + " is not a call anyone can make",
        );}
    }
    // AND THE LAST CALL LANDED: only update can write a note, and it moved the record back into open/
    // as its patch said — so the call the printed line described did the work, rather than merely
    // not throwing.
    const after = await show(id, { dir });
    assertEquals(after.state, "open", "update's patch reached the folder");
    assertEquals(
      after.notes.length,
      1,
      "the note reached the body: " + JSON.stringify(after.notes),
    );
    assertStringIncludes(after.notes[0].text, NOTE);
  });
});

Deno.test("task board: help names the fields of a nested object, not just `object`", () => {
  // help(update) printed `note: object` and help(create) printed `source: object`, so the fields a
  // caller may pass (who?, text / who?, words?) appeared only when a call was refused.
  const updateHelp = renderSpec({ ...spec.update, server: "board", name: "update" });
  assertStringIncludes(updateHelp, "note: object (who?, text)");
  const createHelp = renderSpec({ ...spec.create, server: "board", name: "create" });
  assertStringIncludes(createHelp, "source: object (who?, words?)");
  // An object with NO declared properties renders as plain `object`, never `object ()`.
  const emptyHelp = renderSpec({
    name: "empty",
    inputSchema: { properties: { bag: { type: "object", properties: {} } } },
  });
  assertStringIncludes(emptyHelp, "  bag: object");
  assert(!emptyHelp.includes("object ()"), "an empty properties object renders bare");
});

Deno.test("task board: a field a verb does not take is REFUSED by name, and the record is untouched", async () => {
  // The measured failure: update(id, { notes: "..." }) — the field is note — was ACCEPTED. The board
  // was rewritten with a fresh "updated", the paragraph was nowhere on the record, and nothing said so,
  // which is the one kind of failure a caller cannot see. The rule is the one
  // loom/repl/js/fileverbs.ts already applies to the repl's own verbs (onlyOptions).
  await withBoard(async (dir) => {
    const rec = await create({ dir, title: "Named fields", why: WHY, acceptance: ["x"] });
    const before = Deno.readTextFileSync(rec.path);
    const board = recordsIn(dir);
    const refused: { verb: Verb; unknown: string; call: () => Promise<unknown> }[] = [
      {
        verb: "create",
        unknown: "tags2",
        call: () => create({ dir, title: "Typo", why: WHY, acceptance: ["x"], tags2: ["oops"] }),
      },
      {
        verb: "claim",
        unknown: "worktree2",
        call: () => claim(rec.id, { dir, owner: "agent-a", worktree2: "w1" }),
      },
      {
        verb: "update",
        unknown: "notes",
        call: () => update(rec.id, { dir, notes: "this paragraph would have gone nowhere" }),
      },
    ];
    for (const { verb, unknown, call } of refused) {
      const said = await refusalText(call);
      assertEquals(said.code, "INVALID", verb + " took a field it does not have");
      assertStringIncludes(
        said.message,
        unknown,
        verb + "'s refusal names the field it does not take",
      );
      // The names it offers are help's OWN list, in help's own order: one source for both, so a caller
      // who reads either one is told the same thing.
      assertStringIncludes(
        said.message,
        printedParams(printedSignature(verb)).fields.join(", "),
        verb + "'s refusal lists the fields it does take",
      );
      // AND NOTHING MOVED: not the record, not the folder, and no lock was taken on the way to saying no.
      assertEquals(recordsIn(dir), board, verb + " wrote a record while refusing");
      assertEquals(await locksIn(dir), [], verb + " took a lock while refusing");
    }
    assertEquals(
      Deno.readTextFileSync(rec.path),
      before,
      "a refused call rewrote the record: not even updated may move",
    );
  });
});
Deno.test("task board: a field INSIDE a note (or a source) it does not store is REFUSED, not dropped", async () => {
  // Measured in an eval: update(id, { note: { tag: "review-pass", text } }) — and a note whose author
  // was passed as `author` — returned ok. A note is stored as { who, text } only, so the tag and the
  // author were gone without a word and the card read `- <at> (): ...`. A nested bag is held to the
  // fields it declares, so those are refused by name rather than dropped.
  await withBoard(async (dir) => {
    const rec = await create({ dir, title: "Nested fields", why: WHY, acceptance: ["x"] });
    const before = Deno.readTextFileSync(rec.path);
    const board = recordsIn(dir);
    const cases: { unknown: string; offered: string; call: () => Promise<unknown> }[] = [
      {
        unknown: "tag",
        offered: "who, text",
        call: () => update(rec.id, { dir, note: { tag: "review-pass", text: "looked at it" } }),
      },
      {
        unknown: "author",
        offered: "who, text",
        call: () => update(rec.id, { dir, note: { author: "agent-a", text: "looked at it" } }),
      },
      {
        unknown: "by",
        offered: "who, words",
        call: () => create({ dir, title: "T", why: WHY, acceptance: ["x"], source: { by: "a" } }),
      },
    ];
    for (const { unknown, offered, call } of cases) {
      const said = await refusalText(call);
      assertEquals(said.code, "INVALID", unknown + " was accepted and dropped");
      assertStringIncludes(said.message, unknown, "the refusal names the field: " + said.message);
      assertStringIncludes(said.message, offered, "and the fields it does take: " + said.message);
      assertEquals(recordsIn(dir), board, "a refused call wrote a record");
      assertEquals(await locksIn(dir), [], "a refused call took a lock");
    }
    assertEquals(Deno.readTextFileSync(rec.path), before, "a refused call rewrote the record");
  });
});
Deno.test("task board: list(dir) is REFUSED or the SAME board — a bare string never reads another one", async () => {
  // The mirror of the readBoard test above, and the WORSE half of that mistake (t20261009-212755-a15a):
  // `list(dir)` — how anyone would spell `list({ dir })` — had its argument IGNORED and read
  // DEFAULT_DIR, so the caller was answered about a board they never named, with no error at all. The
  // card allows exactly two outcomes and forbids the third — a refusal that names the bag, or this very
  // board — and this pins the disjunction rather than the decision, so the choice stays free while
  // `array(0)` fails whichever shape the module settles on.
  await withBoard(async (dir) => {
    const rec = await create({
      dir,
      title: "Listed as printed",
      why: WHY,
      acceptance: ["the call is list({ dir })"],
    });
    const asBag = (await list({ dir })).records.map((r) => r.id);
    assertEquals(asBag, [rec.id], "the bag is the call, and it reads THIS board");
    const outcome = await settled(() => list(dir));
    if (outcome.ok) {
      assertEquals(
        outcome.value.records.map((r) => r.id),
        [rec.id],
        "an accepted positional must be THIS board, not the default ./tasks",
      );
    } else {
      assertEquals(outcome.code, "INVALID");
      assertStringIncludes(outcome.message, "list({ dir })");
      assertStringIncludes(outcome.message, "state");
    }
  });
});

Deno.test("task board: create(dir) names the BAG it wants, not the string's indices", async () => {
  // The measured answer was `create does not take 0, 1, 2, 3, ...` — `Object.keys("board")` is the
  // string's INDICES — so the caller was told about their own argument and nothing about the bag they
  // forgot. Loud is not the same as useful.
  await withBoard(async (dir) => {
    const before = recordsIn(dir);
    const said = await refusalText(() => create(dir));
    assertEquals(said.code, "INVALID");
    assertStringIncludes(said.message, "create({ dir, title, why, acceptance })");
    assertStringIncludes(said.message, "options bag");
    assert(
      !/does not take \d/.test(said.message),
      "create(dir) still blames the string's indices: " + said.message,
    );
    assertEquals(recordsIn(dir), before, "a refused create wrote a record");
  });
});

Deno.test("task board: a bag where the id goes is refused by SHAPE, never blamed on a task nobody typed", async () => {
  // show({ dir }), update({ id, title }) and claim({ dir }, { owner }) all came back as
  // `NOT_FOUND: no task [object Object] in ./tasks`: `String({ ... })` is a perfectly good SEARCH TERM,
  // so the caller was told a task they never typed is missing, in a directory they never named
  // (t20261009-212755-a15a).
  await withBoard(async (dir) => {
    const rec = await create({ dir, title: "Id first", why: WHY, acceptance: ["x"] });
    const before = recordsIn(dir);
    const mirrors: { name: string; wrong: () => unknown; wanted: string }[] = [
      {
        name: "show({ dir })",
        wrong: () => show({ dir } as unknown as string),
        wanted: "show(id, { dir })",
      },
      {
        name: "update({ id, title })",
        wrong: () => update({ id: rec.id, title: "Typed", dir } as unknown as string),
        wanted: "update(id, { title, state, note, dir })",
      },
      {
        name: "claim({ dir }, { owner })",
        wrong: () => claim({ dir } as unknown as string, { dir, owner: "agent-a" }),
        wanted: "claim(id, { owner, worktree, dir })",
      },
    ];
    for (const { name, wrong, wanted } of mirrors) {
      const said = await refusalText(wrong);
      assertEquals(said.code, "INVALID", name + " was not refused by shape");
      assertStringIncludes(said.message, wanted, name + "'s refusal names the call it wants");
      assert(
        !said.message.includes("[object Object]"),
        name + " still blames a task id the caller never typed: " + said.message,
      );
    }
    assertEquals(recordsIn(dir), before, "a refused call moved a record");
    assertEquals(await locksIn(dir), [], "a refused call took a lock");
    assertEquals(
      (await show(rec.id, { dir })).title,
      "Id first",
      "a refused call rewrote the record",
    );
  });
});

Deno.test("task board: an argument in the wrong SHAPE is refused — never answered with another answer", async () => {
  // The rule behind the card, over the whole family: the arguments of an export are the ones help
  // prints, and a shape that cannot be what the caller meant is refused WHERE IT ARRIVES — as a field a
  // verb does not take already is. `same` says what "equivalent" means for a call: a READ must give the
  // same value the right shape gives, and a WRITE can only ever be refused, because a wrong shape that
  // wrote would have written something else. Either way the third outcome — an answer, of a plausible
  // shape, about something else — fails here.
  await withBoard(async (dir) => {
    const rec = await create({ dir, title: "Shapes", why: WHY, acceptance: ["x"] });
    const board = recordsIn(dir);
    const asBag = (await list({ dir })).records;
    const mirrors: {
      name: string;
      wrong: () => unknown;
      same?: unknown;
      wanted: string;
    }[] = [
      {
        name: "readBoard({ dir })",
        wrong: () => readBoard({ dir } as unknown as string),
        same: readBoard(dir),
        wanted: "readBoard(dir)",
      },
      { name: "list(dir)", wrong: () => list(dir), same: asBag, wanted: "list({ dir })" },
      {
        name: "show({ dir })",
        wrong: () => show({ dir } as unknown as string),
        same: await show(rec.id, { dir }),
        wanted: "show(id, { dir })",
      },
      { name: "create(dir)", wrong: () => create(dir), wanted: "create({ dir" },
      {
        name: "claim({ dir }, { owner })",
        wrong: () => claim({ dir } as unknown as string, { dir, owner: "agent-a" }),
        wanted: "claim(id,",
      },
      {
        name: "update({ id, title })",
        wrong: () => update({ id: rec.id, title: "Typed", dir } as unknown as string),
        wanted: "update(id,",
      },
      {
        name: "list({ dir: {} })",
        wrong: () => list({ dir: {} }),
        wanted: 'list({ dir: "./board" })',
      },
      {
        name: "create({ dir: 123, ... })",
        wrong: () => create({ dir: 123, title: "Numbers", why: WHY, acceptance: ["x"] }),
        wanted: 'create({ dir: "./board" })',
      },
    ];
    for (const { name, wrong, same, wanted } of mirrors) {
      const outcome = await settled(wrong);
      if (outcome.ok) {
        assert(
          same !== undefined,
          name + " was ACCEPTED — a wrong shape may only be accepted if it IS the right answer",
        );
        assertEquals(outcome.value, same, name + " answered with something else");
      } else {
        assertEquals(outcome.code, "INVALID", name + " was refused with " + outcome.code);
        assertStringIncludes(outcome.message, wanted, name + "'s refusal does not name the call");
        assertStringIncludes(
          outcome.message,
          "string",
          name + "'s refusal does not name the shape",
        );
      }
    }
    assertEquals(recordsIn(dir), board, "a wrong shape wrote or moved a record");
    assertEquals(await locksIn(dir), [], "a wrong shape took a lock");
  });
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
