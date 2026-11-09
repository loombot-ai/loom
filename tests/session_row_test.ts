// A SESSION'S ROW IS STORED, NOT DERIVED (card t20261109-144538-1c13).
//
// A list row used to be a PARSE of the conversation: `listSessions` read every line of every session to
// get a name, a turn count and the latest request, on every listing. `row.json` beside
// `conversation.jsonl` holds those facts, written by the code that writes the conversation, and read
// instead of redone — because a CLOSED session does not change.
//
// So this file is three things, and each one is a rule the change is only as good as:
//
//   - THE MIGRATION PATH IS THE OLD PATH. A session with no row (an older loom, another tool, a hand edit)
//     is still listed by parsing, and the parse writes the row down; the next listing reads no conversation.
//     That fallback is the reason this can ship without a migration command.
//   - THE ROW IS A CACHE, AND IS ONLY BELIEVED WHILE IT IS ABOUT THE FILE ON DISK. Size and mtime are the
//     stamp; a conversation somebody else appended to is re-parsed and the row repaired.
//   - PARITY IS ASSERTED, NOT HOPED FOR: the list drawn from rows and the list drawn by parsing the same
//     sessions are the SAME list — the repo's habit when one fact lives in two places (a generator and a
//     test, never two hand-written formats).
//
// The spy is on `Deno.readTextFileSync`, so the claim "zero conversation reads" is measured at the syscall
// boundary the parser actually uses, not at a seam added for the test.
import { assert, assertEquals } from "@std/assert";
import { join } from "@std/path";
import { existsSync } from "@std/fs";
import {
  appendSession,
  archiveSession,
  listSessions,
  readRow,
  renameSession,
  ROW_VERSION,
  writeSession,
} from "../loom/sessions.ts";
import { UNCONVERTED_LABEL } from "../loom/provenance.ts";
import { removeScratchAtEnd, scratchDirSync } from "./fixtures/scratch.ts";

const CONVO = "conversation.jsonl";
const ROW = "row.json";

const human = (text: string) => ({ role: "user", content: text, from: "human" });
const agent = (text: string) => ({ role: "assistant", content: text, from: "agent" });
const toolResult = (id: string) => ({
  role: "tool",
  name: "repl_run",
  tool_call_id: id,
  content: [],
  from: "tool",
});

/** The conversation file of a session folder in `ws`, named by its id — spelled out, so a layout change
 * breaks a test rather than silently passing against the wrong path. */
const sessPath = (ws: string, id: string) => join(ws, ".loom", "sessions", id, CONVO);
const rowPath = (file: string) => join(file, "..", ROW);

/**
 * Run `body` with `Deno.readTextFileSync` WATCHED, and answer every conversation file it read.
 *
 * The parser reaches the disk through that function and nothing else (`readSession`), so this is the
 * boundary where "this listing parsed no conversation" is a fact rather than a promise. Restored in a
 * `finally`, so a failing assertion cannot leave the process spying.
 */
function conversationReads<T>(body: () => T): { value: T; reads: string[] } {
  type Reader = typeof Deno.readTextFileSync;
  const real: Reader = Deno.readTextFileSync;
  const reads: string[] = [];
  const spy: Reader = (p) => {
    const path = String(p);
    if (path.endsWith("/" + CONVO)) reads.push(path);
    return real(p);
  };
  Object.assign(Deno, { readTextFileSync: spy });
  try {
    return { value: body(), reads };
  } finally {
    Object.assign(Deno, { readTextFileSync: real });
  }
}

/**
 * Write a conversation file BY HAND — no `writeSession`, so no row — which is how an older loom, another
 * tool, and a test that means to exercise the migration path all leave one on disk.
 */
const handWritten = (file: string, msgs: readonly unknown[]) => {
  Deno.mkdirSync(join(file, ".."), { recursive: true });
  Deno.writeTextFileSync(file, msgs.map((m) => JSON.stringify(m)).join("\n") + "\n");
};

/** The row as it is on disk, parsed — what a reader other than `readRow` would find (a JSON object). */
const rowOnDisk = (file: string) => JSON.parse(Deno.readTextFileSync(rowPath(file)));

Deno.test("row.json: a saved conversation leaves the facts a row is made of, beside it", () => {
  // THE FIELDS, EXACTLY. A row is what a list draws, so the set of fields is the contract: `name` and its
  // SOURCE (`nameFrom`, because a summarizer may replace a derived name and never a user's), `turns`,
  // `last`, the `unconverted` marker, `at`, and the `conversation` stamp it is only valid against.
  const ws = scratchDirSync("loom-row-fields-");
  const file = sessPath(ws, "20260101T000000-acde");
  writeSession(file, [human("name the row"), agent("done")]);

  const row = readRow(file);
  assert(row, "a written conversation has a row");
  assertEquals(Object.keys(row).sort(), [
    "at",
    "conversation",
    "last",
    "name",
    "nameFrom",
    "turns",
    "unconverted",
    "version",
  ]);
  assertEquals(row.version, ROW_VERSION);
  assertEquals(row.name, "name the row");
  assertEquals(row.nameFrom, "derived");
  assertEquals(row.turns, 1);
  assertEquals(row.last, "name the row");
  assertEquals(row.unconverted, false);
  const st = Deno.statSync(file);
  assertEquals(row.at, st.mtime?.getTime() ?? 0, "`at` IS the conversation's mtime");
  assertEquals(row.conversation, { bytes: st.size, mtimeMs: st.mtime?.getTime() ?? 0 });
  // ONE LINE OF JSON, and it is the same object `readRow` hands back — no second spelling to drift.
  assertEquals(Deno.readTextFileSync(rowPath(file)).trim(), JSON.stringify(row));
});

Deno.test("row.json: an appended turn keeps the row true WITHOUT reading the conversation again", () => {
  // An append is O(new) by design, and a row update that re-read the file would undo exactly that. So it
  // is arithmetic on what the row already says — and the arithmetic only counts when the row is provably
  // about the file being appended to (the stamp, taken before the write).
  const ws = scratchDirSync("loom-row-append-");
  const file = sessPath(ws, "20260101T000001-beef");
  writeSession(file, [human("first"), agent("a")]);
  const { reads } = conversationReads(() => {
    appendSession(file, [human("second")]);
    appendSession(file, [agent("b")]);
    appendSession(file, [toolResult("t1")]);
  });
  const row = readRow(file);
  assert(row);
  assertEquals(row.turns, 2, "two human requests, the tool result counted as nothing");
  assertEquals(row.last, "second", "a chunk with no request in it leaves the label alone");
  const st = Deno.statSync(file);
  assertEquals(row.conversation, { bytes: st.size, mtimeMs: st.mtime?.getTime() ?? 0 });
  // AND THE ROW IT WRITES AGREES WITH A PARSE OF THE SAME FILE — asserted below for every case in this
  // file; here the point is only that nothing had to be read to know it.
  assertEquals(reads, [], "an append reads no conversation: got " + reads.join(", "));
});

Deno.test("row.json: NO ROW is the migration path — listed by parsing, then written down", () => {
  // THE OLDER SESSION, and the whole reason this ships without a migration command: a conversation written
  // before `row.json` existed, or by a tool that maintains its own, is listed by parsing it — exactly as
  // every session was listed yesterday. What that parse derives is then written, so the next listing does
  // no work at all.
  const ws = scratchDirSync("loom-row-migrate-");
  const file = sessPath(ws, "20260101T000002-cafe");
  // NOT through `writeSession`: no row, on purpose.
  handWritten(file, [human("written by another tool"), agent("ok")]);
  assertEquals(existsSync(rowPath(file)), false, "the fixture has no row");
  assertEquals(readRow(file), undefined);

  const [before] = listSessions(ws);
  assertEquals(before.name, "written by another tool");
  assertEquals(before.turns, 1);
  assertEquals(before.last, "written by another tool");

  const row = readRow(file);
  assert(row, "the listing that parsed the session wrote the row it derived");
  assertEquals(row.name, "written by another tool");
  assertEquals(row.turns, 1);

  const { value: after, reads } = conversationReads(() => listSessions(ws));
  assertEquals(after, [before], "and the row answers the same row the parse did");
  assertEquals(reads, [], "a listing with the row present reads no conversation");
});

Deno.test("row.json: a listing over rows reads ZERO conversations, twice", () => {
  // THE OWNER'S POINT, as a measurement (card t20261109-144538-1c13): a closed session does not change, so
  // nothing should read it again. Five sessions, written through the writers, listed twice.
  const ws = scratchDirSync("loom-row-spy-");
  for (let i = 0; i < 5; i++) {
    const file = sessPath(ws, `20260101T00001${i}-0000`);
    writeSession(file, [human(`session ${i} first`), agent("one")]);
    appendSession(file, [human(`session ${i} second`), agent("two")]);
  }
  const first = conversationReads(() => listSessions(ws));
  assertEquals(
    first.reads,
    [],
    "the first listing already has rows: got " + first.reads.join(", "),
  );
  assertEquals(first.value.length, 5);
  const second = conversationReads(() => listSessions(ws));
  assertEquals(second.reads, [], "the second listing reads no conversation either");
  assertEquals(second.value, first.value, "and it draws the same rows");
});

Deno.test("row.json: the list drawn from rows IS the list drawn by parsing", () => {
  // PARITY, the repo's habit when one fact lives in two places: one generator, and a test that says the two
  // readings agree. Four shapes a row has to get right — a plain session, a renamed one, one whose
  // conversation was written by hand, and one this loom refuses to read — plus a torn file.
  const ws = scratchDirSync("loom-row-parity-");
  const plain = sessPath(ws, "20260102T000000-aaaa");
  writeSession(plain, [human("plain one"), agent("x")]);
  appendSession(plain, [human("plain two"), agent("y")]);

  const named = sessPath(ws, "20260102T000001-bbbb");
  writeSession(named, [human("before the rename"), agent("x")]);
  renameSession(named, "a name a person typed");

  handWritten(sessPath(ws, "20260102T000002-cccc"), [human("from another tool"), agent("x")]);
  handWritten(sessPath(ws, "20260102T000003-dddd"), [
    { role: "user", content: "before `from` existed" },
    { role: "assistant", content: "answer" },
  ]);

  const torn = sessPath(ws, "20260102T000004-eeee");
  handWritten(torn, [human("a turn that landed")]);
  Deno.writeTextFileSync(torn, '{"role":"user"', { append: true }); // as a kill mid-append leaves it

  const fromRows = listSessions(ws);
  assertEquals(fromRows.length, 5);
  // The refused one still LISTS — a row is how a person finds it — and says what it is.
  assertEquals(
    fromRows.find((r) => r.id === "20260102T000003-dddd")?.last,
    UNCONVERTED_LABEL,
  );
  assertEquals(fromRows.find((r) => r.id === "20260102T000003-dddd")?.name, "");

  // Now the same directory with every row gone: the PARSE is the only reader.
  for (const dir of Deno.readDirSync(join(ws, ".loom", "sessions"))) {
    const row = join(ws, ".loom", "sessions", dir.name, ROW);
    if (existsSync(row)) Deno.removeSync(row);
  }
  const byParsing = listSessions(ws);
  assertEquals(byParsing, fromRows, "the row and the parse answer the same list, field for field");
});

Deno.test("row.json: a row about a DIFFERENT file is not believed, and is repaired", () => {
  // THE CACHE'S OWN RULE. A conversation appended to by something that does not maintain the row (an older
  // build, another tool) leaves a row that describes fewer messages than the file holds. Size and mtime are
  // the stamp, so the reader detects it, parses, and rewrites the row — and the answer is right in the same
  // listing, not the one after.
  const ws = scratchDirSync("loom-row-stale-");
  const file = sessPath(ws, "20260103T000000-ffff");
  writeSession(file, [human("one"), agent("x")]);
  const before = readRow(file);
  assert(before);
  assertEquals(before.turns, 1);

  // Somebody else's append: the bytes move, the row does not.
  Deno.writeTextFileSync(file, JSON.stringify(human("two")) + "\n", { append: true });
  assertEquals(readRow(file), before, "the row on disk is the old one");

  const [row] = listSessions(ws);
  assertEquals(row.turns, 2, "the stale row did not answer for the file");
  assertEquals(row.last, "two");
  const repaired = readRow(file);
  assert(repaired);
  assertEquals(repaired.turns, 2, "and the listing repaired the row");
  assertEquals(repaired.conversation.bytes, Deno.statSync(file).size);
});

Deno.test("row.json: a RENAME moves the name in the row and touches nothing else", () => {
  // A rename writes `session.json`, and a list used to re-derive the name from the conversation on every
  // tick, so nothing else had to know. With the row preferred, a rename that stopped at `session.json`
  // would leave the panel showing the old name — so the row is part of the name now.
  const ws = scratchDirSync("loom-row-rename-");
  const file = sessPath(ws, "20260104T000000-aaaa");
  writeSession(file, [human("derived from this"), agent("x")]);
  const before = readRow(file);
  assert(before);

  const set = renameSession(file, "what I called it");
  assertEquals(set, { name: "what I called it", from: "user" });
  const after = readRow(file);
  assert(after);
  assertEquals(after.name, "what I called it");
  assertEquals(
    after.nameFrom,
    "user",
    "the SOURCE moves too — it is what protects the name from a summarizer",
  );
  assertEquals(after.turns, before.turns, "a rename counts nothing");
  assertEquals(after.last, before.last, "and says nothing new about the conversation");
  assertEquals(
    after.conversation,
    before.conversation,
    "the conversation is untouched, so the stamp is",
  );
  assertEquals(listSessions(ws)[0].name, "what I called it");

  // CLEARING puts the row back to the name its own first request gives it.
  const cleared = renameSession(file, "");
  assertEquals(cleared, { name: "derived from this", from: "derived" });
  const back = readRow(file);
  assert(back);
  assertEquals(back.name, "derived from this");
  assertEquals(back.nameFrom, "derived");
  assertEquals(listSessions(ws)[0].name, "derived from this");
});

Deno.test("row.json: COMPACTION's rewrite leaves the row describing the transcript it replaced", () => {
  // Compaction REPLACES the head of the transcript with a `[loom]` summary and the tail verbatim — the one
  // write that is not an append (`writeSession`). A row that survived it unchanged would describe a
  // conversation that no longer exists: turns and the label must be the compacted ones, and the stamp the
  // new file's.
  const ws = scratchDirSync("loom-row-compact-");
  const file = sessPath(ws, "20260105T000000-bbbb");
  writeSession(file, [
    human("the first request, which names this session"),
    agent("a"),
    human("a second request"),
    agent("b"),
    human("a third request"),
    agent("c"),
  ]);
  assertEquals(readRow(file)?.turns, 3);

  // The shape `compact.ts` leaves: a `[loom]` summary of the head, then the tail verbatim.
  const summary = {
    role: "user",
    content: "[loom] summary of the older part",
    from: "loom",
    about: "compaction",
  };
  writeSession(file, [summary, human("a third request"), agent("c")]);
  const row = readRow(file);
  assert(row);
  assertEquals(row.turns, 1, "the compacted transcript holds one request");
  assertEquals(row.last, "a third request");
  // THE NAME IS THE ONE A PARSE GIVES, and it is asserted rather than assumed: `sessionName` re-derives a
  // DERIVED name from whatever survived, so a compaction that drops the first request names the session
  // after the tail's first request instead. That is unchanged behaviour — measured against the code before
  // this card — and the point here is that the row now records it instead of it being re-derived on every
  // listing. (A name a PERSON typed is untouched: `from: "user"` outranks the derivation.)
  assertEquals(
    row.name,
    "a third request",
    "a loom message names nothing, so the tail's request does",
  );
  assertEquals(row.conversation.bytes, Deno.statSync(file).size, "the stamp is the new file's");
  const [listed] = listSessions(ws);
  assertEquals(listed.turns, 1);
  assertEquals(listed.name, "a third request");
});

Deno.test("row.json: DELETE archives the conversation and takes the row with it", () => {
  // Delete is the verb that ENDS a session: the conversation is archived beside itself, so there is no
  // session left for a row to describe — and a row naming a file that is gone is the one thing this cache
  // must never be.
  const ws = scratchDirSync("loom-row-delete-");
  const file = sessPath(ws, "20260106T000000-cccc");
  writeSession(file, [human("doomed"), agent("x")]);
  assert(readRow(file));

  const archived = archiveSession(file, "deleted");
  assert(archived, "the conversation was archived");
  assertEquals(existsSync(file), false);
  assertEquals(existsSync(rowPath(file)), false, "no row survives a delete");
  assertEquals(readRow(file), undefined);
  assertEquals(listSessions(ws), [], "and the session is off the list");
  // The archive itself is untouched: only the row describing it went.
  assert(Deno.readTextFileSync(archived).includes("doomed"));
});

Deno.test("row.json: a REFUSED conversation is listed once and never re-parsed", () => {
  // An unconverted file (written before `from` existed) cannot be read at all, so its row carries the
  // MARKER rather than a name or a label — and because the row exists, the refusal is paid once instead of
  // on every listing, which is what the owner asked for in the only case where the price is a throw.
  const ws = scratchDirSync("loom-row-unconverted-");
  const file = sessPath(ws, "20260107T000000-dddd");
  handWritten(file, [{ role: "user", content: "old words" }]);
  const { value: first, reads } = conversationReads(() => listSessions(ws));
  assertEquals(reads.length, 1, "the first listing had to try the conversation");
  assertEquals(first[0].last, UNCONVERTED_LABEL);
  assertEquals(first[0].name, "");
  const row = readRow(file);
  assert(row);
  assertEquals(row.unconverted, true, "the marker is the row's, not a label derived from it");
  assertEquals(row.turns, 0);

  const { value: second, reads: again } = conversationReads(() => listSessions(ws));
  assertEquals(again, [], "the second listing does not re-try a file it refused once");
  assertEquals(second, first);
});

Deno.test("row.json: a hand-broken or future row reads as absent — the parse answers, and repairs it", () => {
  // `readRow` is as tolerant as `readName` and for the same reason: a row is a cache, so anything wrong
  // with it must cost a re-parse and never a conversation. A version this build does not know reads as
  // ABSENT rather than being half-understood.
  const ws = scratchDirSync("loom-row-broken-");
  const file = sessPath(ws, "20260108T000000-eeee");
  writeSession(file, [human("still readable"), agent("x")]);
  const good = rowOnDisk(file);

  Deno.writeTextFileSync(rowPath(file), "{not json");
  assertEquals(readRow(file), undefined);
  assertEquals(
    listSessions(ws)[0].name,
    "still readable",
    "a torn row costs the parse, not the session",
  );
  assertEquals(rowOnDisk(file), good, "and the parse repaired it");

  Deno.writeTextFileSync(rowPath(file), JSON.stringify({ ...good, version: 99 }));
  assertEquals(readRow(file), undefined, "an unknown version is not misread");
  assertEquals(listSessions(ws)[0].turns, 1);

  // AND A ROW WHOSE TWO ANSWERS TO "when" DISAGREE IS A ROW WITH NOTHING TO SAY: `at` must equal the
  // stamp's own mtime, so the pair cannot drift apart unnoticed.
  Deno.writeTextFileSync(rowPath(file), JSON.stringify({ ...good, at: good.at - 1 }));
  assertEquals(readRow(file), undefined);
});

removeScratchAtEnd();
