// Durable conversations: where a `--resume` id points, what a session is NAMED, and what survives a reload.
//
// Pure — no rollout, no processes. The one piece of real logic here is `trim`, which exists
// because a session saved by a CRASHED process can stop between an assistant's tool_calls
// and its results, and a provider rejects a call that has no result.
import { runTextSync } from "./fixtures/run_text.ts";
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { fileUnder, until } from "./poll.ts";
import { spawnAcp } from "../loom/acp/client.ts";
import { checkFlagValues, parseFlags } from "../loom/flags.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import {
  appendSession,
  archiveSession,
  endingNotice,
  isConversationTaskFile,
  listSessions,
  loadSession,
  loadTaskConversation,
  NAME_MAX_CHARS,
  NAME_MAX_WORDS,
  normalizeName,
  readName,
  renameSession,
  resumeNotice,
  runDir,
  sessionId,
  sessionName,
  sessionPath,
  storedName,
  trim,
  writeSession,
} from "../loom/sessions.ts";
import {
  hasSubstance,
  lastRequest,
  UNCONVERTED_LABEL,
  UnconvertedConversationError,
} from "../loom/provenance.ts";
import { MAX_PER_REPLY, readSnapshot, snapshotReply } from "../loom/shown.ts";
import { projectRich } from "../loombot/web_items.ts";
import { existsSync } from "@std/fs";
import { NO_RESULT } from "../loom/providers/rejection.ts";
import { UsageError } from "../loom/usage_error.ts";
import { removeScratchAtEnd, scratchDir, scratchDirSync } from "./fixtures/scratch.ts";

// The conversation file inside a session folder, spelled out so a layout change breaks a
// test rather than silently passing against the wrong path.
const CONVO = "conversation.jsonl";

const CALL = {
  role: "assistant",
  content: "",
  tool_calls: [
    { id: "a", type: "function", function: { name: "repl_run", arguments: "{}" } },
    { id: "b", type: "function", function: { name: "repl_run", arguments: "{}" } },
  ],
};
const result = (id: string) => ({ role: "tool", name: "repl_run", tool_call_id: id, content: [] });

Deno.test("trim REPAIRS a tool-call turn whose results never landed — nothing after it is lost", () => {
  // It used to CUT: the unanswered turn and every message after it. Measured through the real writer and
  // reader: a history with a user message and a reply after the orphan came back as ONE message. The
  // missing result is now supplied — the words the send-time pairing guard uses (`NO_RESULT`) — right
  // after the results that did land, so the file, the model's context and the wire all agree.
  const dir = scratchDirSync("loom-trim-");
  const file = join(dir, CONVO);
  const later = [{ role: "user", content: "then this", from: "human" }, {
    role: "assistant",
    content: "done",
    from: "agent",
  }];
  writeSession(file, [
    { role: "user", content: "go", from: "human" },
    { ...CALL, from: "agent" },
    { ...result("a"), from: "tool" },
    ...later,
  ]);
  const got = loadSession(file);
  assertEquals(got.length, 6, "nothing is cut: " + JSON.stringify(got.map((m) => m.role)));
  assertEquals(got[2].tool_call_id, "a");
  assertEquals(got[3], {
    role: "tool",
    from: "tool",
    name: "repl_run",
    tool_call_id: "b",
    content: NO_RESULT,
  });
  assertEquals(got.slice(4), later, "the messages after the orphan survive, verbatim");
  // And a turn with NO result at all, as the last line — the crash mid-dispatch shape.
  const bare = [{ role: "user", content: "go" }, CALL];
  assertEquals(trim(bare).map((m) => m.tool_call_id), [undefined, undefined, "a", "b"]);
  Deno.removeSync(dir, { recursive: true });
});

Deno.test("trim keeps the same turn once every result is present", () => {
  // The other half of the bug: over-eager trimming would throw away a complete turn, and
  // the agent would silently forget its last exec.
  const msgs = [{ role: "user", content: "go" }, CALL, result("a"), result("b")];
  assertEquals(trim(msgs), msgs);
  // Still complete with an assistant reply after it.
  const done = [...msgs, { role: "assistant", content: "done" }];
  assertEquals(trim(done), done);
});

Deno.test("trim leaves a transcript with no tool calls alone", () => {
  const msgs = [{ role: "user", content: "hi" }, { role: "assistant", content: "hello" }];
  assertEquals(trim(msgs), msgs);
  assertEquals(trim([]), []);
});

Deno.test("append then load round-trips, images and all", async () => {
  const dir = await scratchDir("loom-sessions-");
  const file = join(dir, "s.jsonl");
  // Missing file is empty, not an error — that is what makes one flag mean both "save
  // here" and "resume if it exists".
  assertEquals(loadSession(file), []);

  const first = [{ role: "user", from: "human", content: "look" }];
  const second = [{
    role: "user",
    from: "loom",
    about: { kind: "repl", name: "default" },
    content: [{ type: "text", text: "[loom] repl:default" }, {
      type: "image",
      media_type: "image/png",
      data: "iVBORw0KGgo=",
    }],
  }];
  appendSession(file, first);
  appendSession(file, second);
  appendSession(file, []); // a handoff that added nothing must not write a blank line
  assertEquals(loadSession(file), [...first, ...second]);
});

Deno.test("a conversation from before authorship was a field is REFUSED, naming the file and what it is", async () => {
  // Xiaohu, 2026-09-25: "Refuse old files". Guessing who wrote an old message from its text is the bug the
  // field removes, so the file is not opened. The converter the refusal used to name is DELETED (round-2
  // D7), so the refusal says what the file is and what can be done, and names no command.
  // Falsified by removing `assertAuthored` from `loadSession`: the load succeeds. MUTANT, measured failing:
  // the message naming `deno task convert-conversations` again.
  const ws = await scratchDir("loom-refuse-");
  const file = join(ws, ".loom", "sessions", "old", CONVO);
  await Deno.mkdir(join(file, ".."), { recursive: true });
  await Deno.writeTextFile(
    file,
    [
      JSON.stringify({ role: "user", from: "human", content: "converted already" }),
      JSON.stringify({ role: "user", content: "[loom] repl:default\n1" }),
    ].join("\n") + "\n",
  );
  let err: unknown;
  try {
    loadSession(file);
  } catch (e) {
    err = e;
  }
  assert(err instanceof UnconvertedConversationError, `refused, not loaded: ${err}`);
  assertStringIncludes(err.message, file, "names the FILE");
  assertStringIncludes(err.message, "OLD format", "says what the file is");
  assertStringIncludes(err.message, "move it aside", "and what the person can do");
  assert(!err.message.includes("deno task"), "names no command that is gone: " + err.message);
  assertStringIncludes(err.message, "line 2", "points at the first message without the field");
  // Still LISTED — a row is how a person finds it — saying what it needs instead of a label.
  const [row] = listSessions(ws);
  assertEquals(row.last, UNCONVERTED_LABEL);
});

Deno.test("a conversation an older loom wrote, with a refusal notice under its OLD kind `quarantine`, still opens and renders", async () => {
  // The kind was renamed to `refused-turn` and the old name was DELETED from `About`, not kept for
  // compatibility. What keeps an old file working is that nothing on the load path checks the kind:
  // `isAuthored` asks only that a loom message HAS an `about`, and the page's projection renders a loom
  // message whose kind it does not know as a plain notice. These are the exact bytes such a file holds.
  // Falsified by making `isAuthored` require a known kind: the load throws UnconvertedConversationError.
  const ws = await scratchDir("loom-old-kind-");
  const file = join(ws, ".loom", "sessions", "old-kind", CONVO);
  await Deno.mkdir(join(file, ".."), { recursive: true });
  const old =
    "[loom] The provider refused the last request as invalid, so your last turn and what came " +
    "after it was rewritten as plain text.";
  await Deno.writeTextFile(
    file,
    [
      '{"role":"user","from":"human","content":"look at the page"}',
      '{"role":"assistant","from":"agent","content":"I looked."}',
      '{"role":"user","from":"loom","about":{"kind":"quarantine"},"at":1765000000000,"content":' +
      JSON.stringify(old) + "}",
      '{"role":"assistant","from":"agent","content":"carrying on"}',
    ].join("\n") + "\n",
  );
  const msgs = loadSession(file);
  assertEquals(msgs.length, 4, "every message is loaded, the old-kind notice included");
  assertEquals(
    (msgs[2].about as { kind: string }).kind,
    "quarantine",
    "read back as stored, not rewritten",
  );
  assertEquals(msgs[2].content, old);
  // The page draws it: the notice's words are in the projection, after the reply before it.
  const texts = projectRich(msgs).map((it) =>
    it.blocks.map((b) => ("text" in b ? b.text : "")).join("")
  );
  assert(
    texts.some((t) => t.includes("The provider refused")),
    "rendered: " + JSON.stringify(texts),
  );
  assert(texts.some((t) => t.includes("carrying on")), "and the turn after it");
  // And the session list labels it like any other conversation, not as an unconverted file.
  const [row] = listSessions(ws);
  assert(row.last !== UNCONVERTED_LABEL, "listed as a conversation: " + row.last);
});

Deno.test("sessionPath: one rule — a name resumes if it exists and starts if it does not", async () => {
  const ws = await scratchDir("loom-sessions-");
  const dir = join(ws, ".loom", "sessions");

  // No flag: a FRESH id, in every mode — see the test below for why that is the default now.
  const fresh = sessionPath(undefined, ws);
  assert(fresh.startsWith(dir), fresh);
  assert(fresh.endsWith(".jsonl"), fresh);

  // A NAME that does not exist yet is STARTED, at the same path resuming it would use. This is the
  // behaviour that replaced a throw: `--session notes` used to be refused while `--session
  // ./notes.jsonl` silently created one, so punctuation decided whether you got a conversation or an
  // error. The typo it was guarding against is answered by main.ts announcing which happened.
  assertEquals(sessionPath("notes", ws), join(dir, "notes", "conversation.jsonl"));
  appendSession(join(dir, "notes", "conversation.jsonl"), [{ role: "user", content: "hi" }]);
  assertEquals(sessionPath("notes", ws), join(dir, "notes", "conversation.jsonl"));

  // A path is honoured as given, existing or not, so a driver embedding loom can choose where a
  // conversation lives instead of being handed an assigned id.
  assertEquals(
    sessionPath(join(dir, "mine", "conversation.jsonl"), ws),
    join(dir, "mine", "conversation.jsonl"),
  );
  assertEquals(sessionPath("/tmp/elsewhere.jsonl", ws), "/tmp/elsewhere.jsonl");

  // ...and a FLAT file is not a session any more (Xiaohu, 2026-09-23: "we don't need to support legacy
  // layout"). A name means the folder layout even when a same-named `.jsonl` sits beside it, and the
  // flat file is not offered in the list either — the resolver and the picker have to agree, or you get
  // a row that silently starts a new empty conversation when you open it.
  appendSession(join(dir, "flat.jsonl"), [{ role: "user", content: "before folders" }]);
  assertEquals(sessionPath("flat", ws), join(dir, "flat", "conversation.jsonl"));
  // On the PATH, not on the id: a listed flat file would have the id `flat.jsonl`, so filtering on
  // `flat` let a mutant that re-listed flat files pass — measured, 2026-09-23.
  assertEquals(
    listSessions(ws).filter((s) => s.path.endsWith("flat.jsonl")),
    [],
    "a flat file is not offered in the list either",
  );
});

Deno.test("sessionPath: NO flag is a NEW conversation, and a BARE --resume is the newest", async () => {
  // CHANGED 2026-10-01 (Xiaohu). The rule it replaces — an absent flag resumed the newest — meant a script,
  // a one-shot run or a gym silently CONTINUED whatever this directory was last used for: it inherited
  // that conversation and went on polluting it, with nothing on the screen saying so. A fresh start is the
  // conventional default, and the empty string (how a flag with no value arrives from `parseArgs`) is now
  // the only way to ask for the last one.
  const ws = await scratchDir("loom-default-");
  const dir = join(ws, ".loom", "sessions");

  // Nothing saved yet: a new one either way, and nothing throws.
  assert(sessionPath(undefined, ws).startsWith(dir));
  assert(sessionPath("", ws).startsWith(dir));

  const older = join(dir, "20260101T000000-aaaa", CONVO);
  const newer = join(dir, "20260102T000000-bbbb", CONVO);
  appendSession(older, [{ role: "user", content: "older" }]);
  appendSession(newer, [{ role: "user", content: "newer" }]);
  const touch = (f: string, iso: string) => Deno.utimeSync(f, new Date(iso), new Date(iso));
  touch(older, "2026-03-01T10:00:00Z");
  touch(newer, "2026-03-01T11:00:00Z");

  // NO FLAG: neither of them, and not a path anything else has used.
  const fresh = sessionPath(undefined, ws);
  assert(fresh !== newer && fresh !== older, `a fresh conversation: ${fresh}`);

  // BARE --resume: the one you were last IN (see the test below for the ordering rule).
  assertEquals(sessionPath("", ws), newer);
});

Deno.test("sessionPath: the bare --resume is the one you were last IN, not the one started last", () => {
  // This is the restart path — Ctrl-D, then `loom --resume` — so it has to return you to the conversation
  // you just left. Ordering by creation would send you to one you happened to start later in the day and
  // had already finished with. (It used to be the DEFAULT, and `--resume last` was the spelling that was
  // deleted: the value is gone because the bare flag says it.)
  const ws = scratchDirSync("loom-last-");
  const dir = join(ws, ".loom", "sessions");
  const a = join(dir, "20260101T000000-aaaa", CONVO);
  const b = join(dir, "20260102T000000-bbbb", CONVO);
  appendSession(a, [{ role: "user", from: "human", content: "older" }]);
  appendSession(b, [{ role: "user", from: "human", content: "newer" }]);
  // Set the times rather than sleeping between writes: two appends land in the same millisecond, and a tie
  // makes the order arbitrary — which is a flaky test, not a feature.
  const touch = (f: string, iso: string) => Deno.utimeSync(f, new Date(iso), new Date(iso));
  touch(a, "2026-03-01T10:00:00Z");
  touch(b, "2026-03-01T11:00:00Z");
  assertEquals(sessionPath("", ws), b);

  // Writing to the OLDER one promotes it, which is the whole point: that is the conversation you were in.
  touch(a, "2026-03-01T12:00:00Z");
  assertEquals(sessionPath("", ws), a);

  // The picker's order is the same order, so /resume and the bare flag cannot disagree.
  assertEquals(listSessions(ws).map((x) => x.id)[0], "20260101T000000-aaaa");
  // ...and `created` is still reported, since the two answer different questions.
  const info = listSessions(ws).find((x) => x.id === "20260101T000000-aaaa")!;
  assertEquals(new Date(info.created).toISOString().slice(0, 10), "2026-01-01");
  // AND THE NAME IS ON THE SAME LISTING: the first request, normalized and clamped — what a picker shows
  // instead of an id nobody can read.
  assertEquals(info.name, "older");
});

Deno.test("sessionPath: nothing to resume is not an error — it starts one", async () => {
  // INVERTED on 2026-09-22, and still true under the new default: a first run in a workdir has nothing to
  // resume, and asking for the last one must not turn that into bad usage. The refusals are gone from this
  // function entirely — it cannot throw — and `main.ts` dropped the try/catch that existed for them.
  const ws = await scratchDir("loom-nolast-");
  const first = sessionPath("", ws);
  assert(first.startsWith(join(ws, ".loom", "sessions")), first);
  assertEquals(loadSession(first).length, 0, "nothing is written just by resolving a path");
});
Deno.test("runDir: per run, and beside the conversation when there is one", async () => {
  const ws = await scratchDir("loom-rundir-");
  const convo = sessionPath(join(ws, ".loom", "sessions", "work", CONVO), ws);

  const a = runDir(convo, ws);
  assertEquals(join(a, ".."), join(ws, ".loom", "sessions", "work"), "beside the conversation");
  assert(/run-\d{8}T\d{6}(-[0-9a-f]{4})?$/.test(a), a);
  assert(Deno.statSync(a).isDirectory, "and it is made, as it is named");

  // No session: still needs somewhere to put traces and logs.
  const none = runDir(undefined, ws);
  assertEquals(join(none, ".."), join(ws, ".loom", "runs"));

  // A conversation file directly in .loom/sessions has no folder of its own, so its runs go to .loom/runs.
  assertEquals(join(runDir(join(ws, ".loom/sessions/old.jsonl"), ws), ".."), join(none, ".."));
});

Deno.test("runDir: the run folder is CREATED exclusively - a name another run holds gets a suffix, never shared", async () => {
  // Two processes on one session, or a /restart inside one second, used to get the same `run-<stamp>` and
  // share it: one's release compressed the other's live trace, and one's seal marked the other prunable.
  const ws = await scratchDir("loom-rundir-excl-");
  const convo = sessionPath(join(ws, ".loom", "sessions", "work", CONVO), ws);
  const folder = join(ws, ".loom", "sessions", "work");
  // ANOTHER RUN ALREADY HOLDS THIS SECOND'S NAME, and the next second's (so a tick in between cannot make
  // this pass without the claim being tested).
  const now = Date.now();
  const held = [now, now + 1000].map((t) =>
    "run-" + new Date(t).toISOString().replace(/[-:]/g, "").replace(/\..*/, "")
  );
  for (const h of held) Deno.mkdirSync(join(folder, h), { recursive: true });
  const a = runDir(convo, ws);
  const b = runDir(convo, ws);
  assert(a !== b, "two runs in one second got one folder: " + a);
  for (const r of [a, b]) {
    assert(Deno.statSync(r).isDirectory, "made by runDir: " + r);
    assert(!held.includes(r.split("/").pop()!), "a held name was handed out again: " + r);
    assert(/\/run-\d{8}T\d{6}(-[0-9a-f]{4})?$/.test(r), r);
  }
  assert(
    held.some((h) => a.split("/").pop()!.startsWith(h + "-")),
    "the suffix is on the held name: " + a,
  );
});

// ---- THE NAME: a label both front ends share (loom-hq/docs/session-naming.md) --------------------------------

Deno.test("notice: which session a run is in, said at both ends of it", () => {
  // THE CLI HALF OF THE SHARED MECHANISM, and the only way to test it without a terminal: each of the two
  // lines is built by one function, so the name a resume announces and the name the way out announces
  // cannot come out in two formats.
  const named = { name: "fix the flaky test", from: "derived" as const };
  assertEquals(
    resumeNotice(named, "20261001T035309", 12),
    '[loom] resuming "fix the flaky test" (20261001T035309) — 12 message(s)',
  );
  assertEquals(
    endingNotice(named, "20261001T035309"),
    '[loom] was in "fix the flaky test" (20261001T035309) — resume it with: loom --resume 20261001T035309',
  );
  // A session with no name YET still says which one it is: the id is the addressable half, and a line
  // with empty brackets in it would read as a bug.
  assertEquals(resumeNotice(undefined, "loom", 1), "[loom] resuming (loom) — 1 message(s)");
});

Deno.test("name: normalized, then clamped — 48 chars or 7 words, at a boundary, no ellipsis", () => {
  // THE CLAMP IS THE MECHANISM, not a request to the caller: a first request is often a pasted paragraph and
  // a row is one line. Both budgets are quoted FROM the module, so a change to either is one edit and this
  // test cannot come to pin a number the code no longer uses.
  assertEquals(NAME_MAX_CHARS, 48);
  assertEquals(NAME_MAX_WORDS, 7);

  // WHITESPACE first, because it is what a pasted block brings: a newline in a name is a name with a line
  // break in it, and no CSS makes that one line.
  assertEquals(normalizeName("  fix\n the\tflaky   test \n"), "fix the flaky test");
  // A NAME IS A LABEL AND NOTHING ELSE: two sessions may share one, and it is never a key.
  assertEquals(
    sessionId("/w/.loom/sessions/20261001T035309/conversation.jsonl"),
    "20261001T035309",
  );
  assertEquals(
    sessionId("./notes.jsonl"),
    "./notes.jsonl",
    "a path-named conversation is addressed by its path",
  );
});

Deno.test("name: the first request is the name, stored WITH its source, and a rename wins over it", async () => {
  const ws = await scratchDir("loom-name-");
  const file = join(ws, ".loom", "sessions", "20261001T035309", CONVO);
  const msgs = [
    { role: "user" as const, from: "human" as const, content: "  fix the flaky\n test  " },
    { role: "assistant" as const, from: "agent" as const, content: "on it" },
  ];
  appendSession(file, msgs);
  // FROM THE FIRST REQUEST, not the last: the row used to relabel itself as work moved on, which made two
  // sessions in one directory drift toward the same words.
  assertEquals(sessionName(file, msgs)?.name, "fix the flaky test");
  // MATERIALIZED, once, with WHERE IT CAME FROM — the field a summarizer added later must respect, and the
  // reason it exists from day one while every name is still derived.
  assertEquals(readName(file), { name: "fix the flaky test", from: "derived" });
  // The LATEST request does not move it.
  appendSession(file, [{
    role: "user" as const,
    from: "human" as const,
    content: "actually, never mind",
  }]);
  assertEquals(sessionName(file)?.name, "fix the flaky test");
  // A RENAME, and from then on nothing derived can touch it: not a later read, not a later request.
  assertEquals(renameSession(file, "the flaky test"), { name: "the flaky test", from: "user" });
  assertEquals(sessionName(file)?.name, "the flaky test");
  assertEquals(readName(file), { name: "the flaky test", from: "user" });
  // EMPTY CLEARS THE OVERRIDE and the derived name comes back — the second half of the verb, not an error.
  assertEquals(renameSession(file, "   ")?.from, "derived");
  assertEquals(sessionName(file)?.name, "fix the flaky test");
  // A rename is clamped like anything else: the row is one line, whoever is typing in it.
  assert(renameSession(file, "y".repeat(100))!.name.length <= NAME_MAX_CHARS);
  // AND A NAME IS NOT A HISTORY: an unreadable conversation keeps whatever was stored and never throws.
  await Deno.writeTextFile(file, "not json at all\n");
  assertEquals(readName(file), { name: "y".repeat(NAME_MAX_CHARS), from: "user" });
  await Deno.remove(ws, { recursive: true });
});

/**
 * A CONVERSATION, as a person made it: every entry is one human request, in order. An `IMAGE` is a message
 * with a picture and NO words — the shape `render` in `worker/agent.ts` sends for a paste.
 */
const IMAGE = { image: true } as const;
const said = (parts: (string | typeof IMAGE)[]) =>
  parts.map((p) =>
    typeof p === "string" ? { role: "user" as const, from: "human" as const, content: p } : {
      role: "user" as const,
      from: "human" as const,
      content: [{ type: "image", mimeType: "image/png", data: "aGk=" }],
    }
  );

/**
 * ONE CASE PER THING THE SUBSTANCE RULE REFUSES, AND THE NAME EACH MUST ANSWER — the card's cases, plus the
 * two edges the rule needs to be honest about (a mixed first line that IS substance, and a session whose only
 * substance comes later).
 *
 * The expected name is read through `sessionName`, which is the one function a panel row and the CLI's resume
 * notice both call, and through `listSessions`, which is the row on disk — so a case proves the RULE and the
 * STORED row agree rather than only the first of them.
 */
const NAME_CASES: { parts: (string | typeof IMAGE)[]; name: string; why: string }[] = [
  {
    parts: [".."],
    name: "",
    why:
      "punctuation only — the owner's screenshot, which normalization already reduced to nothing",
  },
  { parts: ["..."], name: "", why: "still no word at all" },
  { parts: ["ok"], name: "", why: "an acknowledgement, not a subject" },
  { parts: ["好的"], name: "", why: "the same word in Chinese" },
  { parts: ["继续"], name: "", why: "an instruction to keep going, which names no work" },
  { parts: [".. ok ... 好的"], name: "", why: "every word it has is a throwaway" },
  {
    parts: ["继续 fix the sidebar"],
    name: "继续 fix the sidebar",
    why: "substance: a throwaway word is only a throwaway when it stands alone",
  },
  { parts: ["refactor"], name: "refactor", why: "one content word IS a name" },
  { parts: [IMAGE], name: "", why: "a picture alone says nothing to name with" },
  {
    parts: [IMAGE, "继续 fix the sidebar"],
    name: "继续 fix the sidebar",
    why: "the search goes ON past a message with no words, which is what `firstRequest` always did",
  },
  {
    parts: ["..", "ok", "继续 fix the sidebar"],
    name: "继续 fix the sidebar",
    why:
      "THE SEARCH FORWARD: the first request with substance names the session, not the first request",
  },
  {
    parts: ["ok", "thanks", "the sidebar row names the wrong thing"],
    name: "the sidebar row names the wrong thing",
    why: "two throwaways, then the real request — forty-five turns of substance behind one of them",
  },
];

Deno.test("name: a throwaway line is not a name — the search goes on to the first request with substance", async () => {
  // THE RULE IS `provenance.ts` `hasSubstance`, and these are its cases: punctuation, a single acknowledgement
  // (English and Chinese), a continuation, a picture with no words — each of them skipped rather than stored.
  // Measured before it (2026-11-09, `a4ae36b`+): `deriveName("好的")` and `deriveName("ok")` returned
  // themselves, so a 45-turn session was called `好的` for its whole life; and a session begun with `..` read
  // `(unnamed)` — the row's name being the FIRST REQUEST whatever that request happened to be.
  //
  // THE ASSERTION IS TWO-SIDED ON PURPOSE: `sessionName` is the rule, `listSessions` is the row `row.json`
  // records beside the conversation, and the card's trap is exactly a rule that changes and leaves the row
  // describing the old one.
  // THE RULE ITSELF, ASKED OF THE TEXT — the conversation cases below prove what the SEARCH does with it, and
  // these say what the predicate is, including the two edges the search would hide: one content word is a
  // name, and a request made of two throwaway words is not.
  const text: [string, boolean][] = [
    ["..", false],
    ["...", false],
    ["?!", false],
    ["", false],
    ["ok", false],
    ["OK!", false],
    ["好的。", false],
    ["继续", false],
    ["ok 好的", false],
    ["继续 fix the sidebar", true],
    ["refactor", true],
    ["ok, and then the tests", true],
  ];
  for (const [said, has] of text) {
    assertEquals(hasSubstance(said), has, "hasSubstance(" + JSON.stringify(said) + ")");
  }

  const ws = await scratchDir("loom-name-substance-");
  const dir = join(ws, ".loom", "sessions");
  for (let i = 0; i < NAME_CASES.length; i++) {
    const kase = NAME_CASES[i];
    const file = join(dir, "case-" + String(i).padStart(2, "0"), CONVO);
    const msgs = said(kase.parts);
    appendSession(file, msgs);
    assertEquals(sessionName(file, msgs)?.name ?? "", kase.name, "case " + i + ": " + kase.why);
    assertEquals(
      sessionName(file)?.name ?? "",
      kase.name,
      "case " + i + ": and the answer is the same when the conversation is read from the file",
    );
    const row = listSessions(ws).find((s) => s.id === "case-" + String(i).padStart(2, "0"));
    assert(row, "case " + i + ": the session is on the list");
    assertEquals(row.name, kase.name, "case " + i + ": and the ROW says the same name");
    assertEquals(row.turns, kase.parts.length, "case " + i + ": every request is still counted");
  }
});

Deno.test("name: the two readers of a stored name agree — and a cached throwaway does not outlive the rule", async () => {
  // NOTHING IS DERIVED FROM AN EMPTY CONVERSATION, so whatever `session.json` holds is the whole answer — and
  // that is where a name written by an OLDER rule survives. `from` is the field that decides (it exists for
  // the summarizer that is coming): a `derived` name is a CACHE of `firstRequest`'s search and stands only
  // while it passes that search's own rule; a name a person typed, or a model wrote, stands whatever it says.
  //
  // Without this, the fix would be invisible on exactly the sessions it was written for: the row would read
  // "(no name yet)" while `registry.ts` picked "ok" back up from the file (the second half of the owner's
  // screenshot, where a session with 45 turns showed a name with no content in it).
  const ws = await scratchDir("loom-name-cached-");
  const dir = join(ws, ".loom", "sessions");
  const file = join(dir, "cached", CONVO);
  const msgs = said(["ok", ".."]);
  appendSession(file, msgs);
  const nameFile = join(dir, "cached", "session.json");
  const write = (name: string, from: string) =>
    Deno.writeTextFileSync(nameFile, JSON.stringify({ name, from }));

  // A THROWAWAY THAT AN OLDER RULE DERIVED: refused by both readers, and the row says "no name yet" is a
  // NAME THAT ISN'T ONE rather than a name that happens to be blank.
  write("ok", "derived");
  assertEquals(sessionName(file), undefined, "a derived throwaway is not a name any more");
  assertEquals(storedName(readName(file)), undefined, "and the file reader says the same");
  assertEquals(listSessions(ws)[0].name, "", "so the row holds no name for it");

  // A NAME THE PERSON SET is never questioned, not even a one-word acknowledgement: it is THEIRS.
  write("ok", "user");
  assertEquals(sessionName(file)?.name, "ok", "a user's own name stands, whatever it says");
  assertEquals(sessionName(file)?.from, "user", "and it still says where it came from");

  // A SUMMARY WINS, and it outranks the derivation including where there is nothing to derive.
  write("the sidebar row's name", "summarized");
  assertEquals(sessionName(file)?.name, "the sidebar row's name", "a summarized name still wins");
  assertEquals(
    sessionName(file)?.from,
    "summarized",
    "still a summary, so a later one may replace it",
  );

  // AND WITH NOTHING TO DERIVE FROM AND NOTHING STORED, there is no name and nothing throws.
  Deno.removeSync(nameFile);
  assertEquals(sessionName(file), undefined, "no name file and no substance is no name");
});

Deno.test("sessions: listSessions describes each conversation well enough to pick", async () => {
  const ws = await scratchDir("loom-list-");
  const dir = `${ws}/.loom/sessions`;
  await Deno.mkdir(dir, { recursive: true });

  // An older conversation and a newer one, plus two things that are not sessions: a loose file, and a
  // DIRECTORY with no conversation in it (a run folder left behind, say).
  await Deno.mkdir(`${dir}/older`, { recursive: true });
  await Deno.mkdir(`${dir}/newer`, { recursive: true });
  await Deno.mkdir(`${dir}/not-a-session`, { recursive: true });
  await Deno.writeTextFile(
    `${dir}/older/conversation.jsonl`,
    [
      JSON.stringify({ role: "user", from: "human", content: "how do I seed the clock?" }),
      JSON.stringify({ role: "assistant", from: "agent", content: "with FAKETIME" }),
      // The LATEST request is the label, and a message FROM loom is the harness talking to itself — a
      // promoted exec's value, a worker reporting — so it must never become one. By the FIELD: this one's
      // text does not even start with the prefix, and it still must not label the row.
      JSON.stringify({ role: "user", from: "human", content: "and how do I freeze it?" }),
      JSON.stringify({
        role: "user",
        from: "loom",
        about: { kind: "repl", name: "default" },
        content: "repl:default output",
      }),
    ].join("\n") + "\n",
  );
  await Deno.writeTextFile(`${dir}/notes.txt`, "ignore me");
  // Distinct mtimes, since the order is what the picker shows.
  await new Promise((r) => setTimeout(r, 20));
  await Deno.writeTextFile(
    `${dir}/newer/conversation.jsonl`,
    // A PERSON typing "[loom] …" is still a person, and can label a session (it used to be skipped as
    // the harness by its first six characters — who-wrote-this-message-is-a-field §1).
    JSON.stringify({ role: "user", from: "human", content: "[loom] fix the 429" }) + "\n",
  );

  const all = listSessions(ws);
  assertEquals(
    all.map((s) => s.id),
    ["newer", "older"],
    "newest first; .txt and empty folder ignored",
  );
  assertEquals(all[0].last, "[loom] fix the 429");
  // The last thing you asked, not the first: a thread that has moved on is unrecognisable under the
  // question that opened it, which is how a session used five minutes ago read as somebody else's.
  assertEquals(all[1].last, "and how do I freeze it?", "the latest request, not the opening one");
  // REQUESTS, not lines: two things you asked, one reply and loom's own notice are "2 turns" (it was 4, the line
  // count, which is how two requests and two refusals read "4 turns" in the panel).
  assertEquals(all[1].turns, 2, "the requests a person made, not every line");

  // A workdir with no sessions is empty, not an error — /resume says so itself.
  assertEquals(listSessions(await scratchDir("sessions-test-")).length, 0);
});

Deno.test("sessionPath: there is no bad usage left to turn into one line", () => {
  // THIS FUNCTION THROWS FOR NOTHING. "Nothing to resume" is now the default's first run and "that name
  // does not exist" is now how you start one, and main.ts has no try/catch around this call — so a new
  // throw here reaches the user as a stack trace.
  const ws = scratchDirSync("loom-usage-");
  // `""` IS IN HERE DELIBERATELY: it is the BARE flag, a value this function handles rather than an empty
  // name to be refused. Every one of them resolves to a path, and none of them throws.
  for (const spec of [undefined, "", "nope", "with space", "./rel.jsonl", "/abs/x.jsonl"]) {
    const got = sessionPath(spec, ws);
    assert(got.endsWith(".jsonl"), `${spec} gave ${got}`);
  }
});

Deno.test("cli: an unknown flag FAILS, and the renamed one says what it became", async () => {
  // A capability flag that fails open is the one typo that must never be silent. Measured the moment
  // `--no-allow-run` became `--no-repl-sh`: the old spelling was accepted, ignored, and the run
  // proceeded WITH subprocesses enabled — the opposite of what whoever typed it wanted. Same shape for
  // every other flag (`--max-stepz` would mean no step budget at all).
  const workdir = await scratchDir("loom-flag-");
  const script = join(workdir, "script.json");
  await Deno.writeTextFile(script, JSON.stringify([{ final: "unused" }]));

  // Through `loom acp` (task mode until 2026-12-20), which parses the same flag table: a refused flag is
  // exit 2 before the protocol starts, and an accepted one starts a server that exits 0 at end of input.
  const run = async (...extra: string[]) => {
    const acp = spawnAcp({
      cwd: workdir,
      args: ["--provider", `scripted:${script}`, ...extra],
      env: {},
    });
    const status = await acp.close();
    return { code: status.code, err: acp.err() };
  };

  const renamed = await run("--no-allow-run");
  assertEquals(renamed.code, 2, "exit 2 is the conventional bad-usage code");
  assertStringIncludes(renamed.err, "unknown option --no-allow-run");
  assert(!renamed.err.includes("main.ts:"), `a message, not a stack: ${renamed.err}`);

  const typo = await run("--max-stepz", "3");
  assertEquals(typo.code, 2, "any unknown flag, not just the renamed one");
  assertStringIncludes(typo.err, "unknown option --max-stepz");

  // ...and the real flag still works, or this test would pass by breaking everything.
  assertEquals((await run("--no-repl-sh")).code, 0);
  await Deno.remove(workdir, { recursive: true });
});

Deno.test("acp: a refused flag VALUE is exit 2 with the CLI's own message, before the protocol starts", async () => {
  // `loom acp` parses the CLI's flag table and makes its value checks too (`flags.ts` `checkFlagValues`). The
  // expected message is computed by that same function, so the two doors cannot drift apart.
  const workdir = await scratchDir("loom-acp-flagvalue-");
  const script = join(workdir, "script.json");
  await Deno.writeTextFile(script, JSON.stringify([{ final: "unused" }]));
  const spawn = (extra: string[]) =>
    spawnAcp({ cwd: workdir, args: ["--provider", `scripted:${script}`, ...extra], env: {} });
  try {
    for (
      const bad of [["--max-context", "0"], ["--max-context", "abc"], ["--max-context=-5"], [
        "--task-ttl",
        "0",
      ]]
    ) {
      const want = checkFlagValues(parseFlags(bad), "loom acp");
      assert(want, "the CLI refuses " + bad.join(" "));
      const acp = spawn(bad);
      const status = await acp.close();
      assertEquals(status.code, 2, bad.join(" ") + ": " + acp.err());
      assertEquals([acp.got, acp.stray], [[], []], "stdout must stay empty: " + bad.join(" "));
      assertStringIncludes(acp.err(), want);
      if (bad[0] === "--max-context" && bad[1] === "0") {
        // One wording pinned by hand, so a change to the message itself is seen here too.
        assertStringIncludes(acp.err(), "loom acp: --max-context");
      }
    }
    // ...and a good value still serves, or this would pass by breaking every start.
    const ok = spawn(["--max-context", "50000"]);
    assert(await ok.open(), "a session under --max-context 50000");
    assertEquals((await ok.close()).code, 0, ok.err());
  } finally {
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

Deno.test("session: a run that said nothing leaves no folder behind", async () => {
  // Opening loom and quitting without typing still created <sessions>/<id>/run-…/logs/, because a
  // worker's log dir is made when the worker is. One litter folder per launch.
  //
  // At the SESSION level, not through the CLI: the behaviour under test is `open` + `start` + `close`
  // with nothing sent, which is exactly those three calls and nothing about argv.
  const workdir = await scratchDir("loom-litter-");
  const script = join(workdir, "script.json");
  await Deno.writeTextFile(script, JSON.stringify([{ final: "unused" }]));

  const { Session } = await import("../loom/session.ts");
  const session = await Session.open({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "",
    workdir,
    provider: `scripted:${script}`,
    // A conversation: parks for input instead of ending, which is the state a human quits out of.
    mode: "interactive",
  });
  session.start(); // what the driver does before the first projection
  await session.close(); // ...and Ctrl-D with nothing typed

  // The folder may be gone entirely or present and empty; both mean nothing was kept.
  const sessions = join(workdir, ".loom", "sessions");
  let left: string[] = [];
  try {
    left = [...Deno.readDirSync(sessions)].map((e) => e.name);
  } catch { /* never created */ }
  assertEquals(left, [], `nothing should be kept for an empty conversation, found ${left}`);
});

Deno.test("session: a run killed mid-turn keeps its transcript", async () => {
  // Reported four times over: session folders holding repl logs and no transcript. Everything
  // lives in memory until a handoff (the session file) or close() (the traces), so a kill during
  // a long first turn lost the whole turn — the user's own message included.
  const workdir = await scratchDir("loom-sigterm-");
  const script = join(workdir, "script.json");
  await Deno.writeTextFile(
    script,
    JSON.stringify([
      // Outlasts the kill, so the turn is still in flight when the signal arrives.
      { tool: "repl_run", args: { code: "await new Promise((r) => setTimeout(r, 60000));" } },
      { final: "unused" },
    ]),
  );
  // Through `loom acp` (task mode until 2026-12-20): the user's message is the prompt. No
  // `LOOM_ACP_TRACE_DIR`, so the session lives under `<cwd>/.loom/sessions/`, as a task run's did.
  const acp = spawnAcp({ cwd: workdir, env: { LOOM_ACP_PROVIDER: `scripted:${script}` } });
  const child = acp.child;
  const sid = await acp.open();
  void acp.prompt(sid, "a task that will be interrupted").catch(() => {});

  // WAIT FOR THE TURN TO BE IN FLIGHT, then terminate it the way a closed terminal or `kill` would.
  // The repl log appearing under the run is the exec starting, which is the state the kill has to land
  // in — the fixed 8s this replaces was 8s of hoping, and hoping is what fails on a loaded machine.
  await until(
    "the run to reach its repl exec, so the kill lands mid-turn",
    () => fileUnder(join(workdir, ".loom", "sessions"), /repl[/\\]default[/\\]stdout$/),
    () => "nothing under " + join(workdir, ".loom", "sessions") + " yet",
    20_000,
  );
  child.kill("SIGTERM");
  await child.status;
  await acp.close().catch(() => {});

  // Read for a COMPLETE trace, not once after a fixed 500 ms.
  //
  // `child.status` resolving does not mean the trace is on disk and whole: the flush races the exit
  // (`main.ts` awaits `session.close()` before `Deno.exit(130)`, so it normally wins — measured 10 ms
  // from signal to a parseable file). A single read after a sleep asserts on a state that is only
  // EVENTUALLY true, and reading it early fails as `Unexpected end of JSON input` — which is what an
  // empty or half-written file parses to (reproduced: `writeTraces` writes "\n" for an empty
  // transcript, and `JSON.parse("")` gives exactly that message), blaming the product for a read
  // that was simply too early.
  //
  // So the condition is "one trace exists AND every line parses", polled. It returns as soon as that
  // holds, so the ceiling costs nothing when the flush is working — and if it never holds, the
  // assertions below still run against the last thing read and report the real defect.
  let traces: string[] = [];
  let msgs: unknown[] = [];
  for (let i = 0; i < 100; i++) {
    traces = [];
    try {
      for (const d of Deno.readDirSync(join(workdir, ".loom", "sessions"))) {
        for (const r of Deno.readDirSync(join(workdir, ".loom", "sessions", d.name))) {
          if (r.isDirectory) {
            const f = join(
              workdir,
              ".loom",
              "sessions",
              d.name,
              r.name,
              "root",
              "trace",
              "trace.jsonl",
            );
            try {
              traces.push(runTextSync(f)); // either stored form (loom/run_gzip.ts)
            } catch { /* not this dir */ }
          }
        }
      }
    } catch { /* the sessions dir is not there yet */ }
    if (traces.length === 1 && traces[0].trim()) {
      try {
        msgs = traces[0].trim().split("\n").map((l) => JSON.parse(l));
        break;
      } catch { /* still being written — look again */ }
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  assertEquals(traces.length, 1, "the run's trace survived the signal");
  // THE TASK. Losing the user's own message was the worst part of this bug, and it is now the FIRST
  // line of the file: the system prompt moved to `prompt/system-<sha8>.md` at the run root, so a
  // transcript of one message is a complete saved turn rather than a lost one.
  assert(msgs.length >= 1, `expected the task to survive, got ${msgs.length} messages`);
  assert(
    msgs.some((m) => JSON.stringify(m).includes("will be interrupted")),
    "the user's message is in the saved transcript",
  );
});

Deno.test("runDir: ONE answer for every spelling of the session flag", async () => {
  // The finding's second half. This used to key on the FILENAME matching `conversation.jsonl`, so a
  // `--session ./notes.jsonl` run put its traces and logs in `.loom/runs` while a normal session kept
  // them beside the conversation — two answers to "where are the logs", which is what having a session
  // at all was supposed to remove.
  const ws = await scratchDir("loom-rundir2-");
  const elsewhere = join(ws, "outside", "notes.jsonl");
  assertEquals(
    join(runDir(elsewhere, ws), ".."),
    join(ws, "outside"),
    "a path keeps its runs beside the conversation, like a named session does",
  );
  // A `.jsonl` named by PATH directly inside `.loom/sessions` is the ONE exception, and for a reason:
  // that parent is shared by every session, so runs there would land among them.
  assertEquals(
    join(runDir(join(ws, ".loom", "sessions", "old.jsonl"), ws), ".."),
    join(ws, ".loom", "runs"),
  );
});

Deno.test("archiveSession (the kind a clear used): the history is ARCHIVED, and the conversation starts again at zero", async () => {
  // THE ARCHIVE BEHIND A DELETED SESSION, and it is the same function `/clear` used before 2026-10-01 — a
  // verb that is GONE from both front ends, because a session is created rather than emptied. What survives
  // is the property, and it is the reason a delete is safe to offer: Archive rather than
  // truncate, for the reason compaction writes `history-<id>-<n>.jsonl` before it summarises — the
  // context the model carries and the record of what happened are different things, and a clear that
  // destroyed the record would be the one command in loom you could not undo.
  const ws = await scratchDir("loom-clear-");
  const file = join(ws, ".loom", "sessions", "work", CONVO);
  appendSession(file, [
    { role: "user", from: "human", content: "first" },
    { role: "assistant", from: "agent", content: "hi" },
  ]);

  // The pictures its replies showed (`loom/shown.ts`) are part of the record too: a clear KEEPS them (C2).
  const shown = join(file, "..", "shown");
  Deno.mkdirSync(shown, { recursive: true });
  Deno.writeFileSync(join(shown, "0123456789abcdef0123456789abcdef.png"), png("kept?"));

  const kept = archiveSession(file, "cleared");
  assert(kept && kept.includes("cleared-"), `archived beside the conversation: ${kept}`);
  assertEquals(
    existsSync(join(shown, "0123456789abcdef0123456789abcdef.png")),
    true,
    "shown/ is kept",
  );
  assertEquals(loadSession(file).length, 0, "the conversation is empty afterwards");
  assertEquals(loadSession(kept!).length, 2, "and every message is still on disk");

  // Clearing an empty conversation is not an error and leaves no empty archive.
  assertEquals(archiveSession(file, "cleared"), undefined);
});

Deno.test("cli: --resume resumes, a bare --resume takes the last, and NO flag starts a new one", async () => {
  // The product rule end to end, through the real CLI, because every piece of it lives at a different
  // layer: `sessionPath` decides the path, `main.ts` announces which happened and which session the run was
  // in, and the flag's PRESENCE (absent, bare, valued) is the whole difference between the three.
  const ws = await scratchDir("loom-cli-session-");
  const script = join(ws, "script.json");
  await Deno.writeTextFile(script, JSON.stringify([{ final: "ok" }]));
  const run = async (...extra: string[]) => {
    const out = await new Deno.Command(Deno.execPath(), {
      args: [
        "run",
        "-A",
        new URL("../loom/main.ts", import.meta.url).pathname,
        "say something",
        "--provider",
        `scripted:${script}`,
        ...extra,
      ],
      cwd: ws,
      stdout: "piped",
      stderr: "piped",
    }).output();
    return { code: out.code, err: new TextDecoder().decode(out.stderr) };
  };

  // AN ID THAT DOES NOT EXIST YET STARTS that session, and says so — this is the line that makes the typo
  // visible, since the alternative reading of a silent success is "my history is gone".
  const first = await run("--resume", "work");
  assertEquals(first.code, 0, first.err);
  assertStringIncludes(first.err, "started 'work'");

  // The same id again RESUMES it, and says WHICH session and BY WHAT NAME — the CLI half of the shared
  // naming mechanism, and the line that tells a person which conversation they are in.
  const again = await run("--resume", "work");
  assertEquals(again.code, 0, again.err);
  assertStringIncludes(again.err, 'resuming "say something" (work)');
  assert(!again.err.includes("started"), `a second run must resume, not start: ${again.err}`);

  // A BARE --resume: the LAST session here, which is the one just used. It is the only spelling for that
  // now, and it is what the absent flag used to mean.
  const last = await run("--resume");
  assertEquals(last.code, 0, last.err);
  assertStringIncludes(last.err, 'resuming "say something" (work)');

  // NO FLAG: a NEW conversation, in a task run as much as in an interactive one. It must not inherit — a
  // trial's transcript is its prompt, and two runs of one task must not differ because the first happened.
  const bare = await run();
  assertEquals(bare.code, 0, bare.err);
  assert(!bare.err.includes("resuming"), `no flag must not resume anything: ${bare.err}`);
  // A plain task run ALSO says nothing about a session, and that is the contract rather than an
  // oversight: its stdout is a result a gym parses, and the "this was a new conversation" line is for a
  // person at a keyboard (`args.resume !== undefined || mode === "interactive"`).
  assert(!bare.err.includes("started"), `a task run announces nothing: ${bare.err}`);

  // And the run that named nothing made a SECOND session rather than resuming the first.
  assertEquals(listSessions(ws).length, 2, listSessions(ws).map((x) => x.id).join(", "));

  // The old spelling fails as an unknown flag, which is this CLI's standing answer to a rename (`main.ts`:
  // no per-rename hint, because `--help` lists what exists).
  const old = await run("--session", "work");
  assertEquals(old.code, 2, old.err);
  assertStringIncludes(old.err, "unknown option --session");
});
// ---- ![alt](path) in a reply: the SNAPSHOT the human is shown (loom/shown.ts) -------------------------

/** A file whose BYTES sniff as a PNG — the signature, in the 12 bytes `sniffImage` needs, unique per tag. */
function png(tag: string): Uint8Array {
  return new Uint8Array([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    ...new TextEncoder().encode("IHDR " + tag),
  ]);
}
/** A workspace with a conversation file, and what `snapshotReply` logs, collected. */
async function shownFixture() {
  const ws = await Deno.realPath(await scratchDir("loom-shown-"));
  const file = join(ws, ".loom", "sessions", "loombot", CONVO);
  const log: string[] = [];
  const take = (text: string) =>
    snapshotReply(file, text, { workdir: ws, roots: [ws] }, (l) => log.push(l));
  return { ws, file, log, take };
}

Deno.test("shown: a reply's image is COPIED as it lands, and the copy survives deleting the original", async () => {
  const f = await shownFixture();
  const bytes = png("the panel");
  await Deno.writeFile(join(f.ws, "shot.png"), bytes);
  const reply =
    "Here it is:\n\n![the panel](shot.png)\n\nand `![not an image](shot.png)` in code is code.";
  const shown = f.take(reply);
  await Deno.remove(join(f.ws, "shot.png"));
  assert(shown, "the reply has a snapshot: " + JSON.stringify(f.log));
  assertEquals(
    Object.keys(shown),
    ["shot.png"],
    "keyed by the href AS WRITTEN; the code span is not a reference",
  );
  const snap = readSnapshot(f.file, shown["shot.png"]);
  assert(snap, "the snapshot is readable with the original gone");
  assertEquals(snap.bytes, bytes, "and it holds the bytes that were shown");
  assertEquals(snap.type, "image/png");
  assertEquals(
    join(f.file, "..", "shown"),
    join(f.ws, ".loom", "sessions", "loombot", "shown"),
    "beside the conversation",
  );
  assertEquals(
    [...Deno.readDirSync(join(f.file, "..", "shown"))].map((e) => e.name),
    [shown["shot.png"]],
    "and nothing but the snapshot is there: the map lives on the MESSAGE, there is no index file",
  );
  // The reader takes a NAME, never a path: not even one that climbs to a real PNG.
  await Deno.writeFile(join(f.ws, "shot.png"), bytes);
  assertEquals(readSnapshot(f.file, "../../../../shot.png"), undefined);
});
Deno.test("shown: the 17th image and an 11 MiB one stay LITERAL, each with its reason in the log", async () => {
  const f = await shownFixture();
  const refs: string[] = [];
  for (let i = 1; i <= MAX_PER_REPLY + 1; i++) {
    await Deno.writeFile(join(f.ws, "p" + i + ".png"), png("p" + i));
    refs.push("![" + i + "](p" + i + ".png)");
  }
  const big = new Uint8Array(11 * 1024 * 1024);
  big.set(png("big"));
  await Deno.writeFile(join(f.ws, "big.png"), big);
  const shown = f.take(refs.join("\n")) ?? {};
  assertEquals(MAX_PER_REPLY, 16);
  assertEquals(Object.keys(shown).length, 16, "sixteen are snapshotted: " + f.log);
  assertEquals(shown["p17.png"], undefined, "the seventeenth is not");
  assert(
    f.log.some((l) => l.includes("p17.png") && l.includes("16-image cap")),
    "and the log says why: " + f.log,
  );

  assertEquals(f.take("![big](big.png)"), undefined, "an 11 MiB image stays literal");
  assert(
    f.log.some((l) => l.includes("big.png") && l.includes("byte cap")),
    "and the log says why: " + f.log,
  );
});

Deno.test("shown: a path outside the scope and a PDF stay TEXT, with the reason in the log", async () => {
  const f = await shownFixture();
  const outside = await Deno.realPath(await scratchDir("loom-outside-"));
  await Deno.writeFile(join(outside, "secret.png"), png("secret"));
  // A symlink INSIDE the workspace pointing out of it is outside too: the real path decides.
  await Deno.symlink(join(outside, "secret.png"), join(f.ws, "link.png"));
  await Deno.writeTextFile(join(f.ws, "doc.pdf"), "%PDF-1.4 a document, not a picture");
  const reply = "![a](" + join(outside, "secret.png") +
    ") ![b](link.png) ![c](doc.pdf) ![d](missing.png)";
  assertEquals(f.take(reply), undefined, "nothing in it is drawn");
  const said = f.log.join("\n");
  assertStringIncludes(said, "secret.png: outside the read scope");
  assertStringIncludes(said, "link.png: outside the read scope");
  assertStringIncludes(said, "doc.pdf: not an image");
  assertStringIncludes(said, "missing.png: no such file");
  await Deno.remove(outside, { recursive: true });
});

Deno.test("shown: two IDENTICAL replies naming a file that changed between them each keep their OWN picture", async () => {
  // The pattern snapshots exist for: an agent screenshots page.png, replies "the page now: ![](page.png)",
  // fixes something, re-screenshots the SAME path and replies with the SAME words. Each reply must show what
  // it showed when it was written. Also the TMPDIR case: the file lives in the run's TMPDIR (where the prompt
  // says scratch goes), reached through a link in the workspace so the reply can be scripted before TMPDIR
  // exists — its REAL path is in TMPDIR, so only the TMPDIR root admits it — and the run closing removes it.
  const workdir = await Deno.realPath(await scratchDir("loom-shown-run-"));
  const script = join(workdir, "script.json");
  const same = "the page now: ![](tmp/page.png)";
  await Deno.writeTextFile(
    script,
    JSON.stringify([
      {
        tool: "repl_run",
        args: {
          code:
            "await Deno.writeFile(Deno.env.get('TMPDIR') + '/page.png', new Uint8Array([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,1,1,1,1,1])); return 'saved';",
        },
      },
      // Prose AND a call: the reply lands (and is snapshotted) BEFORE the call rewrites the file.
      {
        text: same,
        tool: "repl_run",
        args: {
          code:
            "await Deno.writeFile(Deno.env.get('TMPDIR') + '/page.png', new Uint8Array([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,2,2,2,2,2])); return 'saved';",
        },
      },
      { final: same },
    ]),
  );
  const file = join(workdir, ".loom", "sessions", "shots", CONVO);
  const { Session } = await import("../loom/session.ts");
  const session = await Session.open({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "take a screenshot, fix it, take another",
    workdir,
    provider: "scripted:" + script,
    sessionFile: file,
  });
  const tmp = session.rollout.tmpDir;
  await Deno.symlink(tmp, join(workdir, "tmp"));
  await session.close(await session.run());
  assertEquals(existsSync(tmp), false, "the run's TMPDIR is gone, as it always is at close");

  const replies = loadSession(file).filter((m) => m.role === "assistant" && m.content === same);
  assertEquals(replies.length, 2, "both replies were saved, with the same text");
  const names = replies.map((m) =>
    (m.shown as Record<string, string> | undefined)?.["tmp/page.png"]
  );
  assert(names[0] && names[1], "each stored reply carries its own map: " + JSON.stringify(replies));
  assert(names[0] !== names[1], "and they name DIFFERENT snapshots");
  assertEquals(
    readSnapshot(file, names[0])?.bytes.at(-1),
    1,
    "the first shows the first screenshot",
  );
  assertEquals(readSnapshot(file, names[1])?.bytes.at(-1), 2, "the second shows the second");
  // And the page is handed each message's own map, in the same item as its text.
  const agent = projectRich(loadSession(file)).filter((it) => it.kind === "agent");
  assertEquals(agent.map((it) => it.shown?.["tmp/page.png"]), names);
  await Deno.remove(workdir, { recursive: true });
});

Deno.test("session: a resume after a crash mid-tool-call does not strand every later turn behind the orphan", async () => {
  // A crash between an assistant's tool_calls and their results leaves that orphan as the file's last line.
  // loadSession trims it from what the model sees; the FILE must lose it too, or every turn appended after
  // it sits behind it — and the next load trims back to the crash, dropping all of them.
  const workdir = await scratchDir("loom-orphan-");
  const file = join(workdir, ".loom", "sessions", "crashed", CONVO);
  await Deno.mkdir(join(file, ".."), { recursive: true });
  const before = [{ role: "user", content: "first", from: "human" }, { ...CALL, from: "agent" }];
  await Deno.writeTextFile(file, before.map((m) => JSON.stringify(m)).join("\n") + "\n");
  const script = join(workdir, "script.json");
  await Deno.writeTextFile(script, JSON.stringify([{ final: "after the crash" }]));
  const { Session } = await import("../loom/session.ts");
  const session = await Session.open({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "second",
    workdir,
    provider: "scripted:" + script,
    sessionFile: file,
  });
  await session.close(await session.run());
  const texts = loadSession(file).map((m) => m.content);
  // The orphan is REPAIRED rather than cut (`trim`): the call stays, answered by `NO_RESULT`.
  assertEquals(
    texts,
    ["first", "", NO_RESULT, NO_RESULT, "second", "after the crash"],
    "the turns after the resume survive the next load",
  );
  await Deno.remove(workdir, { recursive: true });
});

Deno.test("listSessions: one corrupt conversation is LISTED with turns 0, not a throw that hides every other", async () => {
  // A torn last line (a kill mid-append) made listSessions throw — and with it the interactive default,
  // /resume, and loombot's workspace list, for every conversation in the workdir.
  const workdir = await scratchDir("loom-corrupt-");
  const put = async (id: string, body: string) => {
    await Deno.mkdir(join(workdir, ".loom", "sessions", id), { recursive: true });
    await Deno.writeTextFile(join(workdir, ".loom", "sessions", id, CONVO), body);
  };
  await put(
    "torn",
    JSON.stringify({ role: "user", content: "hi", from: "human" }) + '\n{"role":"assi',
  );
  await put("fine", JSON.stringify({ role: "user", content: "hello", from: "human" }) + "\n");
  const all = listSessions(workdir);
  assertEquals(all.map((s) => s.id).sort(), ["fine", "torn"]);
  assertEquals(all.find((s) => s.id === "torn")?.turns, 0);
  assertEquals(all.find((s) => s.id === "fine")?.last, "hello");
  await Deno.remove(workdir, { recursive: true });
});

Deno.test("archiveSession (the kind a clear used): two clears in one second keep BOTH archives", async () => {
  // The archive was named to the second, and renameSync replaces — so the second clear destroyed the first
  // archive: the one record /clear promises never to lose.
  const workdir = await scratchDir("loom-clear2-");
  const file = join(workdir, ".loom", "sessions", "c", CONVO);
  appendSession(file, [{ role: "user", content: "one", from: "human" }]);
  const a = archiveSession(file, "cleared")!;
  appendSession(file, [{ role: "user", content: "two", from: "human" }]);
  const b = archiveSession(file, "cleared")!;
  assert(a !== b, "two archives, not one path twice: " + a);
  assertStringIncludes(await Deno.readTextFile(a), "one");
  assertStringIncludes(await Deno.readTextFile(b), "two");
  await Deno.remove(workdir, { recursive: true });
});

Deno.test("archiveSession (the kind a clear used): a conversation named by PATH never deletes a folder loom did not make", async () => {
  // shown/ sat beside the conversation FILE, so --session ./notes.jsonl put it at <workdir>/shown — and
  // /clear removed that recursively, whoever it belonged to. Two .jsonl files in one folder also shared it.
  const workdir = await scratchDir("loom-shownpath-");
  await Deno.mkdir(join(workdir, "shown"));
  await Deno.writeTextFile(join(workdir, "shown", "mine.txt"), "the user's own file");
  const file = join(workdir, "notes.jsonl");
  appendSession(file, [{ role: "user", content: "hi", from: "human" }]);
  archiveSession(file, "cleared");
  assertEquals(await Deno.readTextFile(join(workdir, "shown", "mine.txt")), "the user's own file");
  await Deno.remove(workdir, { recursive: true });
});

Deno.test("archiveSession (the kind a clear used): two conversations named by path in one folder keep their OWN pictures", async () => {
  const workdir = await scratchDir("loom-shownpair-");
  const img = join(workdir, "p.png");
  await Deno.writeFile(img, png("pair"));
  const a = join(workdir, "a.jsonl"), b = join(workdir, "b.jsonl");
  const scope = { workdir, roots: [workdir] };
  const name = snapshotReply(b, "![x](p.png)", scope, () => {})!["p.png"];
  snapshotReply(a, "![x](p.png)", scope, () => {});
  appendSession(a, [{ role: "user", content: "hi", from: "human" }]);
  archiveSession(a, "cleared");
  assert(readSnapshot(b, name), "clearing a.jsonl left b.jsonl's snapshot alone");
  await Deno.remove(workdir, { recursive: true });
});

Deno.test("archiveSession (the kind a clear used): every picture the ARCHIVE references still resolves after the clear", async () => {
  // C2 (tracking:on-disk-layout). The archive keeps each message's `shown` map, naming files
  // in `shown/`; a clear that deleted them left an archive pointing at a picture that was gone (measured).
  // Checked the way the page reads it: every name in every map, through `readSnapshot` on the same file.
  for (const named of [false, true]) {
    const ws = await scratchDir("loom-clearshown-");
    // A session folder's conversation, and one named by path (`notes.jsonl.shown/`).
    const file = named ? join(ws, "notes.jsonl") : join(ws, ".loom", "sessions", "work", CONVO);
    await Deno.writeFile(join(ws, "a.png"), png("one"));
    await Deno.writeFile(join(ws, "b.png"), png("two"));
    const scope = { workdir: ws, roots: [ws] };
    const first = snapshotReply(file, "here: ![a](a.png)", scope, () => {});
    const second = snapshotReply(file, "and ![b](b.png) and ![a](a.png) again", scope, () => {});
    assert(first && second, "the replies were snapshotted");
    appendSession(file, [
      { role: "user", from: "human", content: "draw" },
      { role: "assistant", from: "agent", content: "here: ![a](a.png)", shown: first },
      {
        role: "assistant",
        from: "agent",
        content: "and ![b](b.png) and ![a](a.png) again",
        shown: second,
      },
    ]);
    const archive = archiveSession(file, "cleared")!;
    const refs = loadSession(archive).flatMap((m) => Object.values(m.shown ?? {}) as string[]);
    assertEquals(refs.length, 3, "the archive keeps every shown map");
    for (const name of refs) {
      assert(
        readSnapshot(file, name),
        (named ? "path-named: " : "") + "the archive names " + name + ", and it is gone",
      );
    }
    await Deno.remove(ws, { recursive: true });
  }
});

/**
 * A BARE close() WRITES THE RUN'S FILES (round-2 D1). `Session.close` wrote `meta.json` and `prompt/` only
 * when handed a result, and loombot shipped handing none: 0 of 6 web runs had a `meta.json`. Now a close
 * without one takes the rollout's own `result()`, so no caller can forget.
 *
 * MUTANT, measured failing here: `if (result)` back around `writeTraces` — no `meta.json`.
 */
Deno.test("session: a bare close() writes meta.json — no caller has to pass a result", async () => {
  const workdir = await scratchDir("loom-bareclose-");
  const script = join(workdir, "script.json");
  await Deno.writeTextFile(script, JSON.stringify([{ final: "done" }]));
  const { Session } = await import("../loom/session.ts");
  const session = await Session.open({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "go",
    workdir,
    provider: "scripted:" + script,
    sessionFile: join(workdir, ".loom", "sessions", "s", CONVO),
  });
  await session.run();
  await session.close();
  const meta = JSON.parse(await Deno.readTextFile(join(session.runDir, "meta.json")));
  assertEquals(meta.outcome, "completed", "the rollout's own result, not a blank");
  assertEquals(meta.final_text, "done");
  await Deno.remove(workdir, { recursive: true });
});

Deno.test("session: close still tears the run down when writing the traces FAILS", async () => {
  // #close wrote the traces first and awaited them unguarded, so a throw there (disk full, a read-only
  // run dir) skipped closing the MCP servers and the rollout: every process of the run outlived the quit.
  //
  // THE FAILURE IS INJECTED WITHOUT MAKING THE RUN DIR READ-ONLY, and that is deliberate since 2026-10-01:
  // the run's own scratch is `<runDir>/tmp` now, so an unwritable run dir would block the very cleanup this
  // test observes and the assertion below would be pinned by a permission rather than by the teardown having
  // run. A DIRECTORY where the run's `meta.json` must go is the same class of failure — a write into the run
  // that cannot land, which is what a full disk is — and it leaves the run dir itself writable.
  const workdir = await scratchDir("loom-closefail-");
  const script = join(workdir, "script.json");
  await Deno.writeTextFile(script, JSON.stringify([{ final: "done" }]));
  const { Session } = await import("../loom/session.ts");
  const session = await Session.open({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "go",
    workdir,
    provider: "scripted:" + script,
    sessionFile: join(workdir, ".loom", "sessions", "s", CONVO),
  });
  const result = await session.run();
  const tmp = session.rollout.tmpDir;
  // `writeTraces` ends by writing `<runDir>/meta.json`; a directory there makes that write fail (EISDIR on
  // the rename) and nothing before it does.
  await Deno.mkdir(join(session.runDir, "meta.json"), { recursive: true });
  let threw: unknown;
  try {
    await session.close(result);
  } catch (e) {
    threw = e;
  }
  assertEquals(
    existsSync(tmp),
    false,
    "the rollout was closed (its TMPDIR removed) although the traces failed",
  );
  assert(threw, "and the trace failure is still reported, not swallowed");
  await Deno.remove(workdir, { recursive: true });
});

Deno.test("sessions: a request carrying an image still labels the session — its words, not an older request's", async () => {
  // Since image sends, a human message with an attachment is stored as content BLOCKS (`render` in
  // loom/worker/agent.ts). Both label readers tested `typeof content === "string"`, skipped it, and
  // labelled the session with the request BEFORE it. Measured on next at b53625a: ["what colour is the sky"].
  const ws = await scratchDir("loom-list-image-");
  const dir = `${ws}/.loom/sessions/pic`;
  await Deno.mkdir(dir, { recursive: true });
  const img = {
    type: "image",
    source: { type: "path", path: "/x/shot.png", media_type: "image/png" },
  };
  const msgs = [
    { role: "user", from: "human", content: "what colour is the sky" },
    { role: "assistant", from: "agent", content: "blue" },
    {
      role: "user",
      from: "human",
      content: [{ type: "text", text: "why is this\n screenshot red" }, img],
    },
  ];
  await Deno.writeTextFile(
    `${dir}/conversation.jsonl`,
    msgs.map((m) => JSON.stringify(m)).join("\n") + "\n",
  );
  // The CLOSED path (a file, via listSessions) and the LIVE one (loombot reads an open transcript) are one
  // function now; both are asserted so a second copy cannot drift back in.
  assertEquals(listSessions(ws).map((s) => s.last), ["why is this screenshot red"]);
  assertEquals(lastRequest(msgs), "why is this screenshot red");
  // An image with no words says nothing to label a row with: the last request WITH words stands.
  assertEquals(
    lastRequest([...msgs, { role: "user", from: "human", content: [img] }]),
    "why is this screenshot red",
  );
});

Deno.test("shown: a TORN snapshot (a crash mid-write) is rewritten by the next reply that shows those bytes", async () => {
  // The name is a content hash, and the write was skipped whenever a file of that name existed - "a file
  // already here IS these bytes". A kill between create and the last byte breaks that: the torn file keeps
  // the name, still sniffs as a PNG, and every later reply showing the same picture drew the torn copy.
  const f = await shownFixture();
  const bytes = png("torn");
  await Deno.writeFile(join(f.ws, "t.png"), bytes);
  const name = f.take("![t](t.png)")!["t.png"];
  const snap = join(f.file, "..", "shown", name);
  await Deno.writeFile(snap, bytes.slice(0, Math.ceil(bytes.length / 2)));
  assertEquals(f.take("again ![t](t.png)")!["t.png"], name, "same bytes, same name");
  assertEquals(readSnapshot(f.file, name)?.bytes, bytes, "the snapshot holds the whole file again");
  assertEquals(
    [...Deno.readDirSync(join(f.file, "..", "shown"))].map((e) => e.name),
    [name],
    "no temp file left",
  );
});

// A `.jsonl` --task-file (`loadTaskConversation`): loom's own conversation.jsonl, read by the resume's rules, but a pairing
// the resume would HEAL is refused here — a fixture has no crash to excuse it — as a UsageError naming the
// file's LINE. `tracking:task-file-conversation-history` traps 1 and 5.
const H_USER = { role: "user", from: "human", content: "read notes.md, then write the summary" };
const H_CALL = {
  role: "assistant",
  from: "agent",
  content: "",
  tool_calls: [{ id: "t1", type: "function", function: { name: "repl_run", arguments: "{}" } }],
};
const H_RESULT = {
  role: "tool",
  from: "tool",
  name: "repl_run",
  tool_call_id: "t1",
  content: "notes",
};
const H_REPLY = { role: "assistant", from: "agent", content: "Read it; summary next." };

/** Write `lines` (objects are JSON-encoded, strings kept as they are) and load them as a history. */
function historyOf(lines: (Record<string, unknown> | string)[]): () => unknown {
  const dir = scratchDirSync("loom-history-");
  const file = join(dir, "conversation.jsonl");
  Deno.writeTextFileSync(
    file,
    lines.map((l) => typeof l === "string" ? l : JSON.stringify(l)).join("\n") + "\n",
  );
  return () => {
    try {
      return loadTaskConversation(file);
    } finally {
      Deno.removeSync(dir, { recursive: true });
    }
  };
}

/** The UsageError a history is refused with — asserting it IS one (exit 2), not a fault. */
function refusal(load: () => unknown): string {
  try {
    load();
  } catch (e) {
    assert(e instanceof UsageError, "a refused history is bad USAGE, got " + e);
    return e.message;
  }
  throw new Error("the history was accepted");
}

const H_REQUEST = { role: "user", from: "human", content: "now also add a test" };

/**
 * AN IMAGE INSIDE A SUB-ITEM IS STILL ATTACHED. This is a REGRESSION the nesting change (2026-10-22)
 * introduced, not an old gap: before it, every item of a list was a top-level item, so `walk(it.children)`
 * reached every one. Now a sub-item is a LIST under its parent's `items`, and a walk that reads only a
 * block's own items stops at the parent -- and nothing says so: the page draws the literal markdown, the
 * log stays quiet, and the picture simply is not there. Its own test, on purpose: the list-rendering tests
 * would not fail for it.
 */
Deno.test("shown: an image in a NESTED list item is still snapshotted", async () => {
  const f = await shownFixture();
  const bytes = png("nested");
  await Deno.writeFile(join(f.ws, "nested.png"), bytes);
  const shown = f.take("- a\n  - ![nested](nested.png)\n- b");
  assert(shown, "the image in the sub-item is snapshotted: " + JSON.stringify(f.log));
  assertEquals(Object.keys(shown), ["nested.png"], "keyed by its href as written");
  const snap = readSnapshot(f.file, shown["nested.png"]);
  assert(snap, "and it is readable back");
  assertEquals(snap.bytes, bytes, "holding the bytes that were shown");
  assertEquals(
    f.take("1. a\n   1. ![deep](nested.png)"),
    { "nested.png": shown["nested.png"] },
    "the same picture under an ordered list's sub-item resolves to the same snapshot",
  );
});

Deno.test("loadTaskConversation: a paired conversation loads as written; its LAST message is the request", () => {
  // MUTANT: `seed: msgs` (keep the request in the seed) — the request would be sent twice.
  assertEquals(historyOf([H_USER, H_CALL, H_RESULT, "", H_REPLY, H_REQUEST])(), {
    seed: [H_USER, H_CALL, H_RESULT, H_REPLY],
    request: "now also add a test",
  });
  // One user message is a conversation with nothing before its request; text parts are joined.
  assertEquals(historyOf([H_REQUEST])(), { seed: [], request: "now also add a test" });
  const parts = {
    ...H_REQUEST,
    content: [{ type: "text", text: "a" }, { type: "text", text: "b" }],
  };
  assertEquals(historyOf([parts])(), { seed: [], request: "a\nb" });
  // The rule is the NAME: MUTANT `return true` / sniffing — a .txt (or .json, or no extension) is text.
  assertEquals(isConversationTaskFile("seed.jsonl"), true);
  assertEquals(isConversationTaskFile("dir.jsonl/task.md"), false);
  for (const p of ["task.txt", "task.json", "task", "seed.jsonl.txt"]) {
    assertEquals(isConversationTaskFile(p), false, p);
  }
});

Deno.test("loadTaskConversation: broken pairing and bad ids are USAGE errors naming the file's line", () => {
  // MUTANT (each): delete the matching check in `loadTaskConversation` — the unanswered call then loads (the
  // resume would have healed it), and a missing/reused id pairs by accident or reaches the wire.
  const cases: [string, (Record<string, unknown> | string)[], string][] = [
    [
      "unanswered call",
      [H_USER, H_CALL, H_REPLY],
      "line 2 calls a tool (id t1) whose result is not",
    ],
    [
      "stray result",
      [H_USER, H_RESULT, H_REPLY],
      "line 2 is a tool result (tool_call_id t1) that answers no call",
    ],
    [
      "result for another id",
      [H_USER, H_CALL, { ...H_RESULT, tool_call_id: "t9" }],
      "line 2 calls a tool (id t1)",
    ],
    [
      "result with no id",
      [H_USER, H_CALL, { ...H_RESULT, tool_call_id: undefined }],
      "line 3 is a tool result with no tool_call_id",
    ],
    [
      "call with no id",
      [H_USER, { ...H_CALL, tool_calls: [{ type: "function", function: { name: "x" } }] }],
      "line 2 has a tool call with no id",
    ],
    [
      "reused id",
      [H_USER, H_CALL, H_RESULT, H_USER, H_CALL, H_RESULT],
      "line 5 reuses tool call id t1 (first used on line 2)",
    ],
    ["blank lines still count", [H_USER, "", "", H_CALL, H_REPLY], "line 4 calls a tool"],
    ["not JSON", [H_USER, "{oops"], "line 2 is not JSON"],
    ["not a message", [H_USER, "[1]"], "line 2 is not a message"],
    ["a system message", [{ role: "system", content: "p" }, H_USER], "line 1 is a system message"],
    ["empty", [""], "holds no messages"],
    // MUTANT: drop the last-is-user check — the seed's own last turn would be sent as the request.
    [
      "ends in an assistant reply",
      [H_USER, H_REPLY],
      "line 2 is the last message and its role is assistant",
    ],
    [
      "ends in a tool result",
      [H_USER, H_CALL, "", H_RESULT],
      "line 4 is the last message and its role is tool",
    ],
    [
      "request is not text",
      [{ ...H_REQUEST, content: [{ type: "image", data: "x" }] }],
      "line 1 is the request, and its content is not text",
    ],
    [
      "request is empty",
      [H_USER, H_REPLY, { ...H_REQUEST, content: " " }],
      "line 3 is the request, and it is empty",
    ],
  ];
  for (const [what, lines, says] of cases) {
    const msg = refusal(historyOf(lines));
    assertStringIncludes(msg, "--task-file ", what);
    assertStringIncludes(msg, says, what + ": " + msg);
  }
  // Unreadable is usage too, and says which flag.
  assertStringIncludes(
    refusal(() => loadTaskConversation("/nonexistent/loom-history.jsonl")),
    "cannot read --task-file",
  );
});

Deno.test("loadTaskConversation: an old-format line is the resume's own refusal, at the FILE's line", () => {
  const e = (() => {
    try {
      historyOf([H_USER, "", { role: "user", content: "no from" }])();
    } catch (e) {
      return e;
    }
  })();
  assert(e instanceof UnconvertedConversationError, String(e));
  assertEquals(e.line, 3, "the blank line counts: line 3 of the file, not message 2");
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
