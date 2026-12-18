// A SAVE THAT FAILS MUST NOT END THE RUN, AND MUST NOT LEAVE A TORN LINE.
//
// Measured 2026-10-09, on a full disk: `appendSession` threw ENOSPC and the throw went
// `saveConversation` -> `onHandoff` -> `emitHandoff` -> `AgentWorker.finish` -> the top of loom, which
// exited. Six sub-agents died with it and five worktrees were left holding uncommitted work, over a
// cause (a full disk) that a person fixes in seconds. It is a RECORD failure, not a work failure: every
// message was still in memory and in `<agent>/trace/trace.jsonl`.
//
// EVERY TEST HERE WALKS THE FAILURE PATH. The disk is made to fail at the write itself — half the buffer
// lands and then ENOSPC — so a torn last line is really produced, and the assertions are about BYTES on
// disk, exit codes, and what a resume reads. Nothing here greps the source for a string.
import { runTextSync } from "./fixtures/run_text.ts";
import { assert, assertEquals, assertStringIncludes, assertThrows } from "@std/assert";
import { walk } from "@std/fs";
import { fromFileUrl, join } from "@std/path";
import { until } from "./poll.ts";
import { contentText } from "../loom/content.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { appendSession, loadSession, writeSession } from "../loom/sessions.ts";
import type { ChatMessage } from "../loom/providers/types.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const CONVO = "conversation.jsonl";

/**
 * The checkout this file lives in — from THIS FILE's url, and never from `Deno.cwd()`.
 *
 * `Deno.cwd()` is a PROCESS global, and `deno test --parallel` runs every file of the suite in ONE
 * process (one isolate per file), so a neighbouring file's `Deno.chdir()` moves what this one reads —
 * and two files really do chdir (`tests/search_test.ts`, `tests/loombot_loom_args_test.ts`). Measured
 * 2026-10-17: a neighbour holding a foreign cwd for 8 seconds made the child below exit 1 with `Module
 * not found file://…/loom/main.ts`, because the path had been joined onto the NEIGHBOUR's temp
 * directory. A path spelled from `import.meta.url` cannot be moved by anything.
 */
const REPO = fromFileUrl(new URL("../", import.meta.url));

/**
 * A `Deno.writeTextFileSync` THAT IS A FULL DISK, for the paths a caller names.
 *
 * It LANDS PART of the buffer and then fails, and that is the point: `{append: true}` is one call but
 * not one atomic write, so what a full disk leaves is a TORN LAST LINE, not a clean refusal. Deno 2 has
 * no `Deno.errors.NotEnoughSpace` (checked on 2.9.7), so a real ENOSPC arrives as a plain `Error` — as
 * does this. Nothing under test may care which class it is, and nothing does.
 */
function fullDisk(isWatched: (path: string) => boolean, half = 40) {
  const real = Deno.writeTextFileSync;
  /** The bytes the file held when each ATTEMPT started — the rollback assertion, taken where it happens. */
  const saw: Uint8Array[] = [];
  // ARMED LAST, on purpose: the turns BEFORE the failure have to run on a working disk, or there is no
  // baseline to compare the failed save against.
  let live = false;
  Deno.writeTextFileSync = (path, data, opts) => {
    if (!live || !isWatched(String(path))) return real(path, data, opts);
    try {
      saw.push(Deno.readFileSync(String(path)));
    } catch {
      saw.push(new Uint8Array()); // no file yet, so nothing is the baseline
    }
    real(path, String(data).slice(0, half), opts);
    throw new Error("No space left on device (os error 28)");
  };
  return {
    saw,
    arm: () => {
      live = true;
    },
    heal: () => {
      live = false;
    },
    restore: () => {
      Deno.writeTextFileSync = real;
    },
  };
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** What a PERSON would have seen on stderr, collected for the length of a test. */
function captureStderr() {
  const said: string[] = [];
  const real = console.error;
  console.error = (...a: unknown[]) => void said.push(a.map(String).join(" "));
  return {
    said,
    restore: () => {
      console.error = real;
    },
  };
}

function lineCount(path: string): number {
  try {
    return Deno.readTextFileSync(path).trim().split("\n").filter((l) => l.trim()).length;
  } catch {
    return 0;
  }
}

const isSaveNotice = (m: ChatMessage) =>
  m.from === "loom" && (m.about as { kind?: string } | undefined)?.kind === "save";

// ── the append itself ─────────────────────────────────────────────────────────────────────────────

Deno.test("sessions: an append that dies halfway is rolled back, byte for byte", async () => {
  const dir = await scratchDir("loom-append-rollback-");
  const file = join(dir, CONVO);
  writeSession(file, [
    { role: "user", from: "human", content: "one" },
    { role: "assistant", from: "agent", content: "two" },
  ]);
  const before = Deno.readFileSync(file);
  const disk = fullDisk((p) => p === file);
  try {
    disk.arm();
    assertThrows(
      () => appendSession(file, [{ role: "user", from: "human", content: "three" }]),
      Error,
      undefined,
      "the write failed, so the CALLER must hear that it did — a save that did not happen cannot look like one",
    );
  } finally {
    disk.restore();
  }
  assertEquals(
    disk.saw.length,
    1,
    "one attempt: `appendSession` does not retry, the saver above it does",
  );
  assertEquals(
    sameBytes(Deno.readFileSync(file), before),
    true,
    "the file must be EXACTLY what it was: " + Deno.readFileSync(file).length + " bytes, was " +
      before.length,
  );
  assertEquals(
    loadSession(file).length,
    2,
    "and a resume reads it — two messages, no torn line to trip over",
  );
  await Deno.remove(dir, { recursive: true });
});

// ── the save point ───────────────────────────────────────────────────────────────────────────────

Deno.test("session: a save that fails does not end the run — retried once, latched, marked, readable", async () => {
  const workdir = await scratchDir("loom-savefail-");
  const file = join(workdir, ".loom", "sessions", "s", CONVO);
  const script = join(workdir, "script.json");
  await Deno.writeTextFile(
    script,
    JSON.stringify([{ final: "A" }, { final: "B" }, { final: "C" }]),
  );
  const { Session } = await import("../loom/session.ts");
  const opened = () =>
    Session.open({
      maxContext: DEFAULT_MAX_CONTEXT,
      workdir,
      provider: "scripted:" + script,
      task: "",
      mode: "interactive",
      sessionFile: file,
    });
  const session = await opened();
  const root = session.start();
  const replied = (text: string) =>
    root.transcript.some((m) => m.role === "assistant" && m.content === text);
  const disk = fullDisk((p) => p === file);
  const err = captureStderr();
  try {
    // ── TURN ONE, on a healthy disk: the baseline everything after this is measured against.
    session.send("one");
    await until("the first turn to reach the file", () => lineCount(file) >= 2);
    const before = Deno.readFileSync(file);

    // ── TURN TWO, on a full disk.
    disk.arm();
    session.send("two");
    await until(
      "the second turn to be answered with its save having failed",
      () => replied("B") && disk.saw.length >= 2,
      () => "attempts=" + disk.saw.length + " answered=" + replied("B"),
    );
    assertEquals(
      disk.saw.length,
      2,
      "the save is tried once and retried ONCE — the second failure is what latches it",
    );
    disk.saw.forEach((seen, i) =>
      assertEquals(
        sameBytes(seen, before),
        true,
        "attempt " + (i + 1) + " must find the file exactly as the attempt before it left it",
      )
    );
    assertEquals(
      sameBytes(Deno.readFileSync(file), before),
      true,
      "and the file is still exactly what it was: no half line, nothing lost",
    );
    assert(lineCount(file) >= 2, "a resume of that file still reads");
    assertEquals(root.terminal, false, "the run is alive — nothing threw out of the handoff");

    // The notice: in the CONVERSATION, at the gap, and on STDERR where a person sees it.
    const notice = root.transcript.find(isSaveNotice);
    assert(
      notice,
      "the harness notice is in the conversation: " +
        JSON.stringify(root.transcript.map((m) => m.from)),
    );
    const gap = root.transcript.indexOf(notice);
    const unwritten = root.transcript.findIndex((m) => m.role === "user" && m.content === "two");
    assert(gap > unwritten, "the mark sits directly behind the messages the file did not have");
    const text = contentText(notice.content, { join: " " });
    assertStringIncludes(text, "could not save");
    assertStringIncludes(text, "would not have had the");
    assertStringIncludes(text, "resume");
    assertStringIncludes(text, "conversation.jsonl");
    assert(
      err.said.some((l) => l.includes("could not save")),
      "and it reaches stderr, where a person watching the run reads it: " +
        JSON.stringify(err.said),
    );

    // ── TURN THREE, the disk still full: the latch skips it rather than hitting the same wall again.
    session.send("three");
    await until("the third turn to be answered", () => replied("C"));
    assertEquals(
      disk.saw.length,
      2,
      "a later turn does not hit the same full disk again while the saver is latched",
    );

    // ── THE DISK COMES BACK and the run ENDS: `close` forces the save the latch was skipping.
    disk.heal();
    await session.close();
    const saved = loadSession(file); // throws on a torn line, which is one thing this is watching for
    assert(
      saved.some((m) => m.role === "assistant" && m.content === "B"),
      "the turn that could not be saved is in the file once a save lands: " +
        JSON.stringify(saved.map((m) => m.content)),
    );
    const mark = saved.findIndex(isSaveNotice);
    assert(mark >= 0, "and the gap is MARKED in the file itself");
    assert(
      mark < saved.findIndex((m) => m.role === "assistant" && m.content === "B"),
      "the mark stands where it HAPPENED, before the turns that came after it — not tacked on at the end",
    );

    // ── AND A RESUME READS IT, through the same door a --resume comes in by.
    const resumed = await opened();
    assert(
      resumed.resumed.some(isSaveNotice),
      "--resume sees the mark, so the file is not read as though the gap were continuous",
    );
    await resumed.close();
  } finally {
    err.restore();
    disk.restore();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

// ── the handoff seam the save is called from ─────────────────────────────────────────────────────

Deno.test("worker: a handoff callback that throws does not end the run", async () => {
  // THE SEAM, TESTED ON ITS OWN. The save is called FROM a handoff callback, and `finish()` runs its
  // teardown AFTER that callback returns — so a callback that throws skipped the teardown as well as
  // ending the process, which is what made one failed write take six sub-agents with it. A callback that
  // throws on purpose is the honest way to test a seam, since the saver above it no longer throws.
  const workdir = await scratchDir("loom-handoff-boom-");
  const file = join(workdir, ".loom", "sessions", "s", CONVO);
  const script = join(workdir, "script.json");
  await Deno.writeTextFile(script, JSON.stringify([{ final: "A" }, { final: "B" }]));
  const { Session } = await import("../loom/session.ts");
  let threw = 0;
  const session = await Session.open({
    maxContext: DEFAULT_MAX_CONTEXT,
    workdir,
    provider: "scripted:" + script,
    task: "",
    mode: "interactive",
    sessionFile: file,
    onHandoff: () => {
      threw++;
      throw new Error("HANDOFF-BOOM");
    },
  });
  const root = session.start();
  const replied = (text: string) =>
    root.transcript.some((m) => m.role === "assistant" && m.content === text);
  const err = captureStderr();
  try {
    session.send("one");
    await until("the reply to land although the handoff callback threw", () => replied("A"));
    session.send("two");
    await until("a SECOND turn after that throw", () => replied("B"));
    assert(threw >= 2, "the callback really ran, and threw, at each handoff: " + threw);
    assertEquals(root.terminal, false, "and the run is still going");
    await session.close();
    assert(loadSession(file).length >= 4, "the conversation was still saved: " + lineCount(file));
    assert(
      err.said.some((l) => l.includes("handoff callback failed")),
      "and the loss is reported rather than swallowed: " + JSON.stringify(err.said),
    );
  } finally {
    err.restore();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

// ── a REAL loom process, on a full disk ──────────────────────────────────────────────────────────

/** The preloaded module: the write `Deno` performs, replaced by a full disk — for the conversation file only. */
const FULL_DISK = [
  "// A FULL DISK, in a preload module, so that loom itself is still the main module of the process.",
  "const real = Deno.writeTextFileSync;",
  "Deno.writeTextFileSync = (path, data, opts) => {",
  '  if (!String(path).endsWith("conversation.jsonl")) return real(path, data, opts);',
  "  real(path, String(data).slice(0, 40), opts); // part of the buffer lands, as it does on a full disk",
  '  throw new Error("No space left on device (os error 28)");',
  "};",
].join("\n");

/** The first file called `name` anywhere under `dir`, or undefined. */
async function findUnder(dir: string, name: string): Promise<string | undefined> {
  for await (const e of walk(dir, { includeDirs: false })) if (e.name === name) return e.path;
  return undefined;
}

Deno.test("loom: a full disk during a run does not exit the process", async () => {
  // THE END-TO-END CLAIM, with a real process and a real exit code. On 2026-10-09 this chain threw out
  // of `AgentWorker.finish` and out of loom, and the exit took six sub-agents with it — so what this
  // test is about is the exit code, and the write it makes fail is the conversation file and nothing
  // else (a real full disk fails the traces and the logs too, and those failures are caught further
  // down — but then the exit code would be about the whole disk rather than about this save).
  const workdir = await scratchDir("loom-fulldisk-");
  const script = join(workdir, "script.json");
  // A REAL TURN WITH REAL WORK IN IT, not two prose replies: the claim is that the WORK goes on while
  // the RECORD cannot, and a repl exec that runs and returns its value is the smallest honest form of
  // that. (A prose-only reply ends a task-mode episode, so it would prove nothing about a second turn.)
  await Deno.writeTextFile(
    script,
    JSON.stringify([{ tool: "repl_run", args: { code: "return 1 + 1" } }, { final: "done" }]),
  );
  const preload = join(workdir, "full_disk.ts");
  await Deno.writeTextFile(preload, FULL_DISK);
  const { code, stderr } = await new Deno.Command(Deno.execPath(), {
    args: [
      "run",
      "-A",
      "--preload",
      preload,
      join(REPO, "loom", "main.ts"),
      "do the thing",
      "--provider",
      "scripted:" + script,
    ],
    cwd: workdir,
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
    env: Deno.env.toObject(),
  }).output();
  const text = new TextDecoder().decode(stderr);
  try {
    assertEquals(code, 0, "loom must survive a save it cannot make, and exit 0: " + text);
    assertStringIncludes(text, "could not save");
    assertStringIncludes(text, "conversation.jsonl");
    // NOT TORN, AND NOT LOST. The failed appends are rolled back, and the recovery write — `writeSession`,
    // a temp file plus `rename` — puts the whole conversation in place WITH the gap marked; the preload
    // refuses the append and not the rename, and a real full disk would refuse both (which is why what is
    // asserted here is that the file PARSES and holds the run, not that it is absent). The next resume is
    // the reader that would trip on a half line, so it is the reader this parses with.
    const convo = await findUnder(join(workdir, ".loom"), CONVO);
    assert(convo, "the recovery save lands the conversation file");
    const disk = (await Deno.readTextFile(convo)).trim().split("\n").map((l) => JSON.parse(l));
    assert(
      disk.some((m) => m.from === "loom" && m.about?.kind === "save"),
      "and the gap is marked in it: " + JSON.stringify(disk),
    );
    assert(disk.some((m) => m.content === "done"), "and the work of the run is in it");
    // AND THE RUN IS STILL RECORDED — the fact that makes this a RECORD failure and not a work failure.
    // Either stored form: the run keeps its root trace gzipped once it ends (`loom/run_gzip.ts`).
    const trace = await findUnder(join(workdir, ".loom"), "trace.jsonl") ??
      (await findUnder(join(workdir, ".loom"), "trace.jsonl.gz"))?.replace(/\.gz$/, "");
    assert(
      trace,
      "the run own trace is where the record lives when the conversation cannot be written",
    );
    assertStringIncludes(runTextSync(trace), '"2"');
  } finally {
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

// ── the trace file, which is where the evidence lives when the conversation cannot be written ────

Deno.test("traces: an append that dies halfway is rolled back there too", async () => {
  // THE TWIN OF THE CONVERSATION FILE, and the reason it is here: the whole argument for going on
  // after a failed save is that the work is still recorded — in `<agent>/trace/trace.jsonl`. MEASURED
  // on a real full disk (2026-10-09, an 8 MB image): the trace append took part of its buffer and left
  // an UNTERMINATED LINE, so the file that was supposed to be the evidence did not parse either.
  const dir = await scratchDir("loom-trace-rollback-");
  Deno.mkdirSync(join(dir, "trace"), { recursive: true });
  const { TraceFile } = await import("../loom/traces.ts");
  let reported = 0;
  const trace = new TraceFile(dir, () => {
    reported++;
  });
  const one: ChatMessage[] = [{ role: "user", from: "human", content: "one" }];
  const two: ChatMessage[] = [...one, { role: "assistant", from: "agent", content: "two" }];
  assert(trace.save(one), "the first save writes the file whole");
  const before = Deno.readFileSync(trace.path);
  const disk = fullDisk((p) => p === trace.path);
  try {
    disk.arm();
    assertEquals(trace.save(two), false, "a save that failed says so");
  } finally {
    disk.restore();
  }
  assertEquals(reported, 1, "and it is reported once, not once per attempt");
  assertEquals(
    sameBytes(Deno.readFileSync(trace.path), before),
    true,
    "the file is byte for byte what it was: no torn line for the next reader",
  );
  assert(trace.save(two), "the next save repairs it, whole");
  const body = Deno.readTextFileSync(trace.path).trim().split("\n").map((l) => JSON.parse(l));
  assertEquals(body.length, 2, "and both messages are in it");
  await Deno.remove(dir, { recursive: true });
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
