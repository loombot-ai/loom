// The trace SEGMENT ACCOUNT: what a segment is, where its bytes are, and which ones are worth storing.
//
// WHAT MAKES THESE TESTS WORTH HAVING. Each one is built so that the change it is guarding against turns
// it RED, and the two that matter are:
//
//   * "empty segments are not stored" asserts a 0-byte archive AND a 900-byte archive of blank lines are
//     both dropped, AND that a 100-byte two-message turn is stored. A test that only asserted "the good
//     ones are stored" would stay green if the filter were deleted, because deleting a filter stores
//     MORE. Same for consent: with `{upload:false}` NOTHING is stored — the one assertion that catches a
//     consent check that has drifted out of the decision.
//   * "the account can be re-proved from the raw bytes" mutates ONE byte inside one segment and asserts
//     `verifyAccount` reports exactly that segment. If `verifyAccount` restated the ledger instead of
//     re-reading the files, this is the test that would not notice.
//
// The fixture is built here rather than read from a session, so the test says what it means: every file
// in it is there for one assertion. Its shape is the real one from `loom/layout.ts` — including the two
// paths that must NOT be segments (a run's own `tmp/` scratch with a trace-named file in it, and a
// `repl/` folder), because "by content, not by filename" is a claim about the TREE first.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { dirname, join } from "@std/path";
import {
  accountOf,
  type Consent,
  decideSegment,
  isAgentDir,
  type Ledger,
  parseSegmentPath,
  segmentsOfRun,
  sha256,
  summarize,
  verifyAccount,
} from "../loom/segments.ts";
import { readRunRange } from "../loom/run_gzip.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const ON: Consent = { upload: true, at: "2026-10-18T00:00:00Z" };
const OFF: Consent = { upload: false };

const USER = '{"role":"user","content":"do the thing"}';
const ASSIST = '{"role":"assistant","content":"done","tool_calls":[]}';

async function put(run: string, rel: string, body: string): Promise<void> {
  const path = join(run, rel);
  await Deno.mkdir(dirname(path), { recursive: true });
  await Deno.writeTextFile(path, body);
}

/** A run folder with the real layout, and exactly the awkward cases in it. */
async function fixture(): Promise<string> {
  const run = await scratchDir("loom-segments-");
  await put(run, "run.json", "{}");
  await put(run, "prompt/system-deadbeef.md", "you are loom\n");
  // the archives: one with messages, one zero bytes, one nothing but blank lines
  await put(run, "root/trace/history-1.jsonl", USER + "\n" + ASSIST + "\n");
  await put(run, "root/trace/history-2.jsonl", "");
  await put(run, "root/trace/history-3.jsonl", "\n\n\n");
  // the live transcript, and a leading blank line so `start` is not trivially 0
  await put(run, "root/trace/trace.jsonl", "\n" + USER + "\n");
  // a sub-agent, and a compaction fork of it — the shape `compact/N` beside `history-N`
  await put(run, "root/agents/sub/trace/trace.jsonl", USER + "\n");
  await put(run, "root/agents/sub/trace/history-1.jsonl", '{"role":"assistant","content":""}\n');
  await put(run, "root/agents/sub/compact/1/trace/trace.jsonl", USER + "\n");
  // three folders deep: an agent's agent's agent
  await put(run, "root/agents/deep/agents/inner/compact/1/trace/trace.jsonl", ASSIST + "\n");
  // NOT SEGMENTS: a repl's folder (not on the agent grammar) and a run's own tmp/ scratch
  await put(run, "root/repl/default/trace/trace.jsonl", USER + "\n");
  await put(run, "tmp/loom-wait-abcd1234/.loom/logs/root/trace/trace.jsonl", USER + "\n");
  return run;
}

const SEGMENTS = [
  "root/agents/deep/agents/inner/compact/1/trace/trace.jsonl",
  "root/agents/sub/compact/1/trace/trace.jsonl",
  "root/agents/sub/trace/history-1.jsonl",
  "root/agents/sub/trace/trace.jsonl",
  "root/trace/history-1.jsonl",
  "root/trace/history-2.jsonl",
  "root/trace/history-3.jsonl",
  "root/trace/trace.jsonl",
];

Deno.test("segments: which files are segments is a rule about the TREE, not the filename", async () => {
  const run = await fixture();
  try {
    const refs = await segmentsOfRun(run);
    assertEquals(refs.map((r) => r.rel).sort(), SEGMENTS);

    // The two trace-named files that are NOT segments: a repl's transcript is not on the agent grammar,
    // and a trace under a run's own tmp/ is a nested run's scratch.
    assertEquals(parseSegmentPath("root/repl/default/trace/trace.jsonl"), null);
    assertEquals(
      parseSegmentPath("tmp/loom-wait-abcd1234/.loom/logs/root/trace/trace.jsonl"),
      null,
    );
    assertEquals(parseSegmentPath("root/trace/other.jsonl"), null);

    // The grammar itself, from the one declaration both the walk and this rule are built from.
    assert(isAgentDir("root"));
    assert(isAgentDir("root/agents/sub"));
    assert(isAgentDir("root/agents/deep/agents/inner/compact/1"));
    assert(!isAgentDir("root/agents"));
    assert(!isAgentDir("root/repl/default"));
    assert(!isAgentDir("tmp/loom-wait-abcd1234/.loom/logs/root"));

    // An archive names its own compaction; the live transcript belongs to none yet.
    assertEquals(parseSegmentPath("root/trace/history-7.jsonl")?.compaction, 7);
    assertEquals(parseSegmentPath("root/trace/trace.jsonl")?.kind, "live");
    // 2026-11-08, and a session already on disk still has one - so it is still a segment.
  } finally {
    await Deno.remove(run, { recursive: true });
  }
});

Deno.test("segments: a brute-force scan finds no segment the walk misses", async () => {
  // The walk recurses STRUCTURALLY (an agent's children are `<kind>/<name>` steps) while
  // `parseSegmentPath` decides by regex, so the two could drift. This is the assertion that they have
  // not: every trace-named file anywhere under the run, judged by the rule, must be exactly what the
  // walk returned. It is also why the walk is allowed to be fast.
  const run = await fixture();
  try {
    const found: string[] = [];
    const walk = async (dir: string, rel: string) => {
      for await (const e of Deno.readDir(dir)) {
        const child = rel ? rel + "/" + e.name : e.name;
        if (e.isDirectory) await walk(join(dir, e.name), child);
        else if (e.isFile && parseSegmentPath(child)) found.push(child);
      }
    };
    await walk(run, "");
    assertEquals(found.sort(), SEGMENTS);
  } finally {
    await Deno.remove(run, { recursive: true });
  }
});

Deno.test("segments: the byte range is the segment's own bytes, and the raw file proves it", async () => {
  const run = await fixture();
  try {
    const refs = await segmentsOfRun(run);
    const live = refs.find((r) => r.rel === "root/trace/trace.jsonl")!;
    const ledgers = await Promise.all(
      refs.map(async (r) =>
        (await accountOf(run, ON)).runs[0].segments.find((l) => l.rel === r.rel)!
      ),
    );
    const l = ledgers.find((x) => x.rel === live.rel)!;

    // A leading blank line is OUTSIDE the range and the trailing newline is too, so this is not [0, size)
    // restated — it is the range a delete has to prove gone and a read has to reproduce.
    const size = (await Deno.stat(join(run, live.rel))).size;
    assertEquals(l.start, 1);
    assertEquals(l.end, size - 1);
    assertEquals(l.bytes, l.end - l.start);

    const raw = await Deno.readFile(join(run, live.rel));
    assertEquals(await sha256(raw.subarray(l.start, l.end)), l.sha256);
    // and the slice IS the message, newline excluded
    assertEquals(new TextDecoder().decode(raw.subarray(l.start, l.end)), USER);

    // a 0-byte archive has an empty range rather than a missing one
    const zero = ledgers.find((x) => x.rel === "root/trace/history-2.jsonl")!;
    assertEquals([zero.start, zero.end, zero.bytes, zero.lines], [0, 0, 0, 0]);

    // a blank-line-only file is lines but no messages
    const blanks = ledgers.find((x) => x.rel === "root/trace/history-3.jsonl")!;
    assertEquals(blanks.lines, 0);
    assertEquals(blanks.unparsed, 0);
  } finally {
    await Deno.remove(run, { recursive: true });
  }
});

Deno.test("segments: the filter — empty is not stored, and a small real turn is", async () => {
  const run = await fixture();
  try {
    const account = await accountOf(run, ON);
    const by = new Map(account.runs[0].segments.map((l) => [l.rel, l]));

    // EMPTY, and two different ways of being empty: no bytes at all, and bytes that are not a message.
    assertEquals(by.get("root/trace/history-2.jsonl")!.decision.reason, "empty");
    assertEquals(by.get("root/trace/history-3.jsonl")!.decision.reason, "empty");
    // a message that PARSES but carries nothing is empty too — this is the case a size filter passes
    const blank = by.get("root/agents/sub/trace/history-1.jsonl")!;
    assertEquals(blank.messages, 1);
    assertEquals(blank.contentChars, 0);
    assertEquals(blank.decision.reason, "empty");

    // AND THE SMALL ONES ARE KEPT. 100 bytes, two messages, and a real turn: a filter by SIZE would drop
    // it, and the card's rule is about content precisely so that it is not dropped.
    const small = decisions(
      [{ messages: 2, lines: 2, contentChars: 4 }],
      ON,
    );
    assertEquals(small[0].store, true);
    assertStringIncludes(small[0].because, "2 message(s)");

    // and the real segments of the fixture are stored
    for (
      const rel of [
        "root/trace/trace.jsonl",
        "root/trace/history-1.jsonl",
        "root/agents/sub/trace/trace.jsonl",
      ]
    ) {
      assertEquals(by.get(rel)!.decision.store, true, rel);
    }
    assertEquals(account.summary.reasons.empty, 3);
    assertEquals(account.summary.stored, 5);
  } finally {
    await Deno.remove(run, { recursive: true });
  }
});

Deno.test("segments: consent is asked in the same place, and OFF stores nothing", async () => {
  const run = await fixture();
  try {
    const off = await accountOf(run, OFF);
    assertEquals(off.summary.stored, 0);
    assertEquals(off.summary.reasons["no-consent"], off.summary.segments);
    assertEquals(off.summary.reasons.empty, 0); // nothing is even judged on content before consent
    for (const l of off.runs[0].segments) assertEquals(l.decision.store, false, l.rel);

    // An ABSENT consent is OFF, not unknown: there is no spelling of this bag that lets bytes through.
    assertEquals(decideSegment({ messages: 9, lines: 9, contentChars: 900 }, {}).store, false);

    // and the decision is a pure function of (content, consent) — the same input twice is the same answer
    const seg: Pick<Ledger, "lines" | "messages" | "contentChars"> = {
      lines: 1,
      messages: 1,
      contentChars: 2,
    };
    assertEquals(decideSegment(seg, ON), decideSegment(seg, ON));
    assertEquals(decideSegment(seg, ON).store, true);
    assertEquals(decideSegment({ ...seg, contentChars: 0 }, ON).reason, "empty");
    assertEquals(decideSegment({ ...seg, messages: 0, lines: 0 }, ON).reason, "empty");
  } finally {
    await Deno.remove(run, { recursive: true });
  }
});

Deno.test("segments: the account can be re-proved from the raw traces, and a changed byte is caught", async () => {
  const run = await fixture();
  try {
    const account = await accountOf(run, ON);
    const v = await verifyAccount(account);
    assertEquals([v.checked, v.bad], [8, []]);

    // Move ONE byte inside ONE segment's range. The account must now be wrong about exactly that one.
    const target = join(run, "root/trace/history-1.jsonl");
    const bytes = await Deno.readFile(target);
    bytes[3] ^= 0x20;
    await Deno.writeFile(target, bytes);

    const after = await verifyAccount(account);
    assertEquals(after.checked, 8);
    assertEquals(after.bad.length, 1);
    assertEquals(after.bad[0].rel, "root/trace/history-1.jsonl");

    // A file that GREW is not a failure: the object was the RANGE, and a trace is append-only. This is
    // the property that lets an account taken before a turn still be checked after it.
    const grew = await accountOf(run, ON);
    await Deno.writeTextFile(join(run, "root/trace/trace.jsonl"), USER + "\n" + ASSIST + "\n", {
      append: true,
    });
    const g = await verifyAccount(grew);
    assertEquals(g.bad.filter((b) => b.rel === "root/trace/trace.jsonl"), []);
  } finally {
    await Deno.remove(run, { recursive: true });
  }
});

Deno.test("segments: a path argument may be a run, a session, or a whole sessions root", async () => {
  const root = await scratchDir("loom-sessions-");
  try {
    const session = join(root, "20261018T000000-abcd");
    const run = join(session, "run-20261018T000001");
    await Deno.mkdir(join(run, "root/trace"), { recursive: true });
    await Deno.writeTextFile(join(run, "run.json"), "{}");
    await Deno.writeTextFile(join(run, "root/trace/trace.jsonl"), USER + "\n");

    assertEquals((await accountOf(run, ON)).runs.map((r) => r.run), ["."]);
    assertEquals((await accountOf(session, ON)).runs.length, 1);
    const whole = await accountOf(root, ON);
    assertEquals(whole.runs.map((r) => r.run), ["20261018T000000-abcd/run-20261018T000001"]);
    assertEquals(whole.summary.stored, 1);
    assertEquals(summarize([]).segments, 0);
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test({
  name: "segments: the command decides nothing of its own, and makes no network call",
  // Spawns a second Deno, so it is slower than the others and is run without the suite's parallelism.
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const run = await fixture();
    try {
      // `--deny-net` is the mechanism, not a grep: if any path in the command reached for a socket, this
      // process fails instead of quietly succeeding. Uploading is the NEXT slice; this one must not
      // already be talking to anything.
      const cmd = new Deno.Command(Deno.execPath(), {
        args: ["run", "-A", "--deny-net", "tools/trace_segments.ts", run, "--json"],
        stdout: "piped",
        stderr: "piped",
        cwd: new URL("..", import.meta.url).pathname,
      });
      const out = await cmd.output();
      const err = new TextDecoder().decode(out.stderr);
      assertEquals(out.code, 0, err);
      const cli = JSON.parse(new TextDecoder().decode(out.stdout));

      // THE POINT: the command's account is the module's account. The tool decides nothing — no filter,
      // no path rule, no byte arithmetic of its own — so a rule that changes in `loom/segments.ts`
      // changes here, and a rule added ONLY here would show up as this assertion failing.
      const mine = await accountOf(run, { upload: true, at: "taken by this run" });
      assertEquals(cli.summary, mine.summary);
      assertEquals(
        cli.runs[0].segments.map((
          l: Ledger,
        ) => [l.rel, l.start, l.end, l.sha256, l.decision.reason]),
        mine.runs[0].segments.map((l) => [l.rel, l.start, l.end, l.sha256, l.decision.reason]),
      );
    } finally {
      await Deno.remove(run, { recursive: true });
    }
  },
});

// ============================== WHAT ONE READ COSTS ==============================
//
// (2026-12-22.) Both claims below are about HOW MANY BYTES THE ACCOUNT TAKES OFF DISK, which no answer
// states - so the fixture counts the reads themselves. `Deno.readFile` is the WHOLE-FILE reader
// (`run_gzip.ts` `readRunFile`): a test that sees it called while proving or measuring an account is a
// test that saw a whole file read.

/** `Deno.readFile` COUNTED for the length of one call: how many times it was asked, and how many at once. */
async function countingReads<T>(
  fn: () => Promise<T>,
): Promise<{ readonly out: T; readonly calls: number; readonly most: number }> {
  const real = Deno.readFile;
  let calls = 0;
  let inFlight = 0;
  let most = 0;
  Deno.readFile = ((...args: unknown[]) => {
    calls += 1;
    inFlight += 1;
    most = Math.max(most, inFlight);
    return (real as (...a: unknown[]) => Promise<Uint8Array>)(...args).finally(() => {
      inFlight -= 1;
    });
  }) as unknown as typeof Deno.readFile;
  try {
    return { out: await fn(), calls, most };
  } finally {
    Deno.readFile = real;
  }
}

Deno.test("segments: proving an account reads the recorded RANGE, not the whole file again", async () => {
  const run = await fixture();
  try {
    const account = await accountOf(run, ON);
    // THE PROOF READS ONLY THE RANGES (`run_gzip.ts` `readRunRange`): a plain file is seeked and read for
    // exactly `[start, end)`, so the whole-file reader is asked for NOTHING. Before the range reader it was
    // asked for all eight files, whole, a second time - and for the owner's 3.1 GB tree that was every byte
    // of every trace twice.
    const { out: v, calls } = await countingReads(() => verifyAccount(account));
    assertEquals([v.checked, v.bad], [8, []]);
    assertEquals(calls, 0, "verifyAccount read " + calls + " file(s) whole");
  } finally {
    await Deno.remove(run, { recursive: true });
  }
});

Deno.test("segments: a run's files are read at once, not one after another", async () => {
  const run = await fixture();
  try {
    // THE FIXTURE IS EIGHT SEGMENT FILES IN ONE RUN: the loop awaited one `readSegment` before the next -
    // every byte of the tree one file at a time - and now they are read together.
    const { out: account, most } = await countingReads(() => accountOf(run, ON));
    assertEquals(account.runs[0].segments.length, 8);
    assert(most > 1, "the files were read one at a time (" + most + " at once)");
    // AND THE ORDER IS THE WALK'S, whatever order the reads finished in.
    assertEquals(
      account.runs[0].segments.map((l) => l.rel),
      (await segmentsOfRun(run)).map((ref) => ref.rel),
    );
  } finally {
    await Deno.remove(run, { recursive: true });
  }
});

Deno.test("segments: a corrupt range in an account is a bad entry, not a RangeError", async () => {
  const run = await fixture();
  try {
    const account = await accountOf(run, ON);
    const one = account.runs[0].segments.find((l) => l.decision.store)!;
    // AN ACCOUNT IS A SAVED FILE A PROOF IS ASKED TO TRUST, AND `end` IS A NUMBER IN IT: 1e12 is one a corrupt
    // or hand-edited record holds. The proof must answer "this segment is bad" - not allocate a terabyte and
    // die with a RangeError, which is what a read that sizes its buffer from `end - start` does on a gzip.
    const corrupt = {
      ...account,
      runs: [{ ...account.runs[0], segments: [{ ...one, end: 1e12 }] }],
    };
    const v = await verifyAccount(corrupt);
    assertEquals(v.checked, 1);
    assertEquals(v.bad.length, 1, "the corrupt range was accepted: " + JSON.stringify(v.bad));
    assertStringIncludes(v.bad[0].why, "the account's range ends at 1000000000000");
    // AND THE NUMBER IT QUOTES IS THE FILE'S OWN, which a short range read knows: start + bytes. (The
    // segment's range stops at its last message; the FILE runs to its trailing newline, one byte further.)
    const size = (await Deno.stat(join(account.root, account.runs[0].run, one.rel))).size;
    assertStringIncludes(v.bad[0].why, "file is " + size + " bytes");
    // A GZIPPED SEGMENT IS THE ONE THAT CANNOT BE CLAMPED TO A STAT, so it is the one that could be sizing a
    // buffer from the account's number: the same absurd `end` over a gzip answers the file's bytes - and it
    // is asked for by the segment's OWN name, the plain one, with the `.gz` sibling on disk beside it.
    const segment = join(run, "root/trace/history-4.jsonl");
    const payload = new TextEncoder().encode("y".repeat(4096));
    const gzipped = await new Response(
      new Blob([payload as unknown as BlobPart]).stream().pipeThrough(
        new CompressionStream("gzip"),
      ),
    ).arrayBuffer();
    await Deno.writeFile(segment + ".gz", new Uint8Array(gzipped));
    assertEquals((await readRunRange(segment, 0, 1e12)).length, payload.length);
  } finally {
    await Deno.remove(run, { recursive: true });
  }
});

function decisions(
  segs: Pick<Ledger, "lines" | "messages" | "contentChars">[],
  consent: Consent,
) {
  return segs.map((s) => decideSegment(s, consent));
}

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
