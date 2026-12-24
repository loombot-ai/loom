// Step-1 core: InputQueue + OutputBuffer. Pure — no processes, no bridge.
// These are the invariants loom-hq/docs/object-design.md §7 names as must-test.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { InputQueue } from "../loom/worker/input_queue.ts";
import { LogSink, OutputBuffer } from "../loom/worker/output.ts";
import type { ContentBlock, Message, Unstamped, WorkerStatus } from "../loom/worker/types.ts";
import { removeScratchAtEnd, scratchDir, scratchDirSync } from "./fixtures/scratch.ts";

const input = (text: string): Unstamped => ({
  from: "user",
  name: "user",
  at: Date.now(),
  kind: "input",
  text,
});

Deno.test("LogSink: the advertised path exists before anything is written", async () => {
  // `help(workers.<name>)` and `repl_list()` advertise `logDir` as "read this to see what is happening".
  // The fd used to be opened on the first `writeLine`, so a worker that had not written a line yet
  // named a path that did not exist. Measured: a subagent 40 turns into real work reported
  // `logBytes: 0` and `readTextFile` threw `No such file or directory` — the one call meant to
  // replace guessing with facts was the one that failed.
  //
  // Still true per FILE after the move to one folder per worker: the folder is created eagerly and so
  // is each sink inside it, so `ls` on a freshly spawned worker shows its files rather than an empty
  // directory. This test drives `LogSink` directly, which is why it names a bare path.
  const dir = await scratchDir("worker-core-test-");
  try {
    const path = `${dir}/w-7.log`;
    const sink = new LogSink(path);
    // Before ANY writeLine: the file exists and is empty. Empty is the honest answer to
    // "what has it printed"; missing looks like a broken worker.
    const st = await Deno.stat(path);
    assert(st.isFile, "advertised log path is not a file");
    assertEquals(st.size, 0);
    assertEquals(await Deno.readTextFile(path), "");
    // And it still appends normally afterwards — creating it early must not truncate or double up.
    sink.writeLine("first");
    sink.writeLine("second");
    sink.close();
    assertEquals(await Deno.readTextFile(path), "first\nsecond\n");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("InputQueue: no lost wake — a push before the await still resolves", async () => {
  const q = new InputQueue();
  q.push(input("early")); // arrives BEFORE anyone waits
  await q.whenReady(); // must not hang: whenReady checks the queue first
  assertEquals(q.length, 1);
});

Deno.test("InputQueue: a push after the await wakes the waiter", async () => {
  const q = new InputQueue();
  const waiting = q.whenReady();
  setTimeout(() => q.push(input("late")), 5);
  await waiting;
  assertEquals(q.length, 1);
});

Deno.test("InputQueue: whenReady does not consume; drain does", async () => {
  const q = new InputQueue();
  q.push(input("keep me"));
  await q.whenReady();
  assertEquals(q.length, 1, "the waking message must survive the wake");
  const got = q.drain();
  assertEquals(got.length, 1);
  assertEquals(q.length, 0);
  assertEquals(got[0].kind === "input" && got[0].text, "keep me");
});

Deno.test("InputQueue: the reader drains — there is no consume-one variant", async () => {
  const q = new InputQueue();
  const waiting = q.whenReady();
  q.push(input("a"));
  q.push(input("b"));
  await waiting;
  // read() drains: one turn sees BOTH messages. Nothing consumes a single message.
  assertEquals(q.drain().length, 2);
  assertEquals(q.length, 0);
});

Deno.test("InputQueue: seq is assigned by the receiver, in order", () => {
  const q = new InputQueue();
  assertEquals(q.push(input("a")).seq, 1);
  assertEquals(q.push(input("b")).seq, 2);
  assertEquals(q.drain().map((m) => m.seq), [1, 2]);
});

Deno.test("OutputBuffer: a handoff carries output AND status in ONE message", () => {
  const q = new InputQueue();
  const buf = new OutputBuffer();
  buf.write({ type: "text", text: "line one\n" });

  // What Worker.#emitHandoff does: flush, then push a single message.
  const status: WorkerStatus = "idle"; // the sender's status at flush, snapshotted
  const msg = q.push({
    from: "w-1",
    name: "fetch",
    at: Date.now(),
    kind: "handoff",
    worker: "agent",
    status,
    ...buf.flush(),
  });

  assertEquals(q.length, 1, "one message, not one per write plus one for the reason");
  assert(msg.kind === "handoff");
  assertEquals(msg.status, "idle");
  assertEquals(msg.blocks, [{ type: "text", text: "line one" }] as ContentBlock[]);
});

Deno.test("OutputBuffer: an empty buffer yields empty blocks", () => {
  assertEquals(new OutputBuffer().flush().blocks, []);
});

Deno.test("OutputBuffer: every write is a complete payload — nothing is held back", () => {
  // ONE PUSH, NOT A BUFFER: every writer hands over whole text, so there is no caller feeding a buffer a
  // subprocess's stdout byte by byte, and holding a fragment could only lose the last line of something
  // already finished.
  const buf = new OutputBuffer();
  buf.write({ type: "text", text: "no trailing newline" });
  assertEquals(buf.flush().blocks, [{ type: "text", text: "no trailing newline" }]);

  buf.write({ type: "text", text: "two\nlines\n" });
  assertEquals(
    buf.flush().blocks,
    [{ type: "text", text: "two\nlines" }],
    "and no empty last line",
  );
});

Deno.test("OutputBuffer: incremental spill keeps memory bounded", () => {
  const dir = scratchDirSync("loom-out-");
  const logs = new LogSink(`${dir}/output.log`);
  const cap = 256;
  const buf = new OutputBuffer(logs, cap);

  const line = "x".repeat(99); // 100 B per line
  for (let i = 0; i < 10_000; i++) buf.write({ type: "text", text: `${line}\n` }); // ~1 MB

  const f = buf.flush();

  // The preview is head + marker + tail — bounded by ~2*cap regardless of total.
  const text = f.blocks[0].type === "text" ? f.blocks[0].text : "";
  assert(text.length < 3 * cap, `preview grew unbounded: ${text.length} B`);
  assertStringIncludes(text, "1000000 B total");
  assertStringIncludes(text, "output.log");

  // Nothing was lost: every line went to disk as it arrived.
  logs.close();
  assertEquals(Deno.readTextFileSync(`${dir}/output.log`).trimEnd().split("\n").length, 10_000);
  Deno.removeSync(dir, { recursive: true });
});

Deno.test("OutputBuffer: ONE long line is capped too, not just many short ones", () => {
  // The bug this pins: the rolling tail keeps `#tail.length > 1`, so a single line longer than the cap
  // was never trimmed — it sat in the tail alone and the "preview" was the whole line, with a
  // truncation marker printed above it. Measured before the fix: cap 200, a 20,000-char value, and a
  // 20,244-byte tool result.
  //
  // It hid because `notify` rendered with `Deno.inspect`, which breaks long output across lines. A
  // returned value is JSON — one line by construction — so the value contract made this the DEFAULT
  // shape rather than a rare one.
  const cap = 200;
  const buf = new OutputBuffer(undefined, cap);
  buf.write({ type: "text", text: JSON.stringify({ data: "y".repeat(20_000) }) });

  const blocks = buf.flush().blocks;
  const text = blocks[0].type === "text" ? blocks[0].text : "";
  assert(text.length < 3 * cap, `one long line must be capped: ${text.length} B for cap ${cap}`);
  assertStringIncludes(text, "output truncated");
  // Head AND tail, so the shape of a big JSON blob is still legible from both ends.
  assertStringIncludes(text, '{"data":"yyy');
  assertStringIncludes(text, 'yyy"}');
});

Deno.test("OutputBuffer: a long line is chunked for the PREVIEW but logged whole", () => {
  // Chunking is a preview concern. A log with a 20 KB JSON split across six lines is a log you cannot
  // grep, so `#line` writes the line whole and only the buffer sees pieces.
  const dir = scratchDirSync("loom-chunk-");
  const logs = new LogSink(`${dir}/output.log`);
  const line = "z".repeat(5000);
  const buf = new OutputBuffer(logs, 200);
  buf.write({ type: "text", text: line + "\n" });
  buf.flush();
  logs.close();

  const written = Deno.readTextFileSync(`${dir}/output.log`);
  assertEquals(written, line + "\n", "the log keeps the line intact");
  Deno.removeSync(dir, { recursive: true });
});

Deno.test("OutputBuffer: chunking never splits a character in half", () => {
  // `for…of` walks code POINTS. Slicing by `.length` would cut a surrogate pair and produce a lone
  // surrogate — a mojibake preview from a budget that is measured in bytes anyway.
  const buf = new OutputBuffer(undefined, 8);
  buf.write({ type: "text", text: "😀".repeat(20) }); // 4 bytes each, cap fits 2 per chunk
  const blocks = buf.flush().blocks;
  const text = blocks[0].type === "text" ? blocks[0].text : "";
  assert(!text.includes("\uFFFD"), `no replacement chars: ${JSON.stringify(text)}`);
  // Every emoji that survived is intact: an odd count of surrogates would show up as a lone one.
  for (const ch of text.replaceAll(/[^\p{Surrogate}\u{1F600}]/gu, "")) {
    assertEquals(ch.codePointAt(0), 0x1F600);
  }
});

Deno.test("OutputBuffer: images inline up to the cap; extras are named by path", () => {
  const buf = new OutputBuffer(undefined, 4096, 2);
  const img = (path: string): ContentBlock => ({
    type: "image",
    media_type: "image/png",
    data: "AA",
    path,
  });
  for (const p of ["a.png", "b.png", "c.png"]) buf.write(img(p));

  const blocks = buf.flush().blocks;
  assertEquals(blocks.filter((b) => b.type === "image").length, 2);
  const note = blocks.at(-1);
  assert(note?.type === "text");
  assertStringIncludes(note.text, "c.png");
});

Deno.test("OutputBuffer: flush resets, so the next handoff carries only new output", () => {
  const buf = new OutputBuffer();
  buf.write({ type: "text", text: "first\n" });
  buf.flush();
  buf.write({ type: "text", text: "second\n" });
  assertEquals(buf.flush().blocks, [{ type: "text", text: "second" }]);
});

Deno.test("Message: a handoff is upward, an input is downward", () => {
  const q = new InputQueue();
  q.push(input("do the thing"));
  q.push({
    from: "w-1",
    name: "child",
    at: Date.now(),
    kind: "handoff",
    worker: "agent",
    status: "exited",
    blocks: [],
    code: 0,
  });
  const kinds = q.drain().map((m: Message) => m.kind);
  assertEquals(kinds, ["input", "handoff"]);
});

Deno.test("InputQueue: ANY queued message is a reason to stop waiting", async () => {
  // The predicate behind "promote a slow exec only when there is work to handle" — and it is now
  // simply `length > 0`.
  //
  // It used to exclude an `output` (my own repl's `notify`), on the grounds that it would be drained
  // with the tool result of the exec that produced it either way. That stopped being true when
  // `notify` went: an `output` message can only be a PROMOTED exec's value, whose tool result is
  // already spent, so excluding it hid the one thing worth waking for. It also makes a batch
  // coherent — a turn's execs share one window, and the first arrival releases the rest.
  const { InputQueue } = await import("../loom/worker/input_queue.ts");
  const q = new InputQueue();
  const common = { from: "w-1", name: "default", at: 0 };

  assertEquals(q.length, 0, "an empty queue is not a reason to stop waiting");

  q.push({
    ...common,
    kind: "output",
    source: "repl",
    blocks: [{ type: "text", text: "the value\n" }],
  });
  assert(q.length > 0, "a promoted exec's value IS something to wake for");

  q.drain();
  q.push({ ...common, kind: "input", text: "actually, do this instead" });
  assert(q.length > 0, "so is a person");

  q.drain();
  q.push({
    ...common,
    kind: "handoff",
    blocks: [{ type: "text", text: "done\n" }],
    status: "idle",
    worker: "agent",
  });
  assert(q.length > 0, "and so is a child that finished");
});

Deno.test("OutputBuffer: a payload under the cap comes back byte for byte, lines longer than the head included", () => {
  // A value is ONE line of JSON, and the head holds only part of the cap: a line longer than the head is
  // split into pieces for the preview, and those pieces must join back into the line they came from.
  const fits = [
    JSON.stringify({ v: "x".repeat(6000) }),
    "y".repeat(8000),
    // The head has one byte left when the empty line arrives: it must still follow the tail, not jump it.
    "y".repeat(6000) + "\n\nq",
    "a\n" + "b".repeat(7000),
    "a" + "😀".repeat(1500),
    "ab" + "中".repeat(2500),
  ];
  for (const text of fits) {
    const [block] = OutputBuffer.one(text);
    assertEquals(block.type === "text" ? block.text : "", text);
  }
  // And when it arrives in several writes, into a head that is already partly full.
  const buf = new OutputBuffer();
  for (const w of ["x".repeat(3000), "y".repeat(3000), "z"]) buf.write({ type: "text", text: w });
  const [streamed] = buf.flush().blocks;
  assertEquals(
    streamed.type === "text" ? streamed.text : "",
    "x".repeat(3000) + "\n" + "y".repeat(3000) + "\nz",
  );
  // Past the cap, the marker is a line of its own even when the head ends inside the value.
  const [cut] = OutputBuffer.one("y".repeat(20_000));
  const lines = (cut.type === "text" ? cut.text : "").split("\n");
  assertEquals(lines.length, 3, "head, marker, tail");
  assert(lines[1].startsWith("… [output truncated"), lines[1]);
});

Deno.test("OutputBuffer: the truncation notice appears ONLY when bytes were really lost", () => {
  // `truncated` was `#tail.length > 0`, which is a different question: the tail is where a chunk goes
  // once the head is full, so a payload between cap and 2*cap sat there COMPLETE and still carried the
  // notice. That sends the reader to a log file to recover text already in front of them, and teaches
  // them to distrust a marker that is usually right.
  const cap = 4096;
  // Anything that FITS arrives whole and unannounced. "Fits" means inside the cap, which is the whole
  // point of the flag — head and tail are shares OF it, not two budgets each worth it.
  for (const n of [1000, 2000, 3000]) {
    const buf = new OutputBuffer(undefined, cap);
    buf.write({ type: "text", text: "A".repeat(n) });
    const blocks = buf.flush().blocks;
    const text = blocks[0].type === "text" ? blocks[0].text : "";
    assertEquals(
      (text.match(/A/g) ?? []).length,
      n,
      `${n} B is under the cap, so it arrives whole`,
    );
    assert(
      !text.includes("output truncated"),
      `${n} B lost nothing, so it must not claim truncation`,
    );
  }
  // And past the real limit the notice IS present, because now something is genuinely lost — the
  // assertion above would otherwise pass with the marker deleted entirely.
  const big = new OutputBuffer(undefined, cap);
  big.write({ type: "text", text: "A".repeat(40_000) });
  const blocks = big.flush().blocks;
  const text = blocks[0].type === "text" ? blocks[0].text : "";
  assertStringIncludes(text, "output truncated");
  assert((text.match(/A/g) ?? []).length < 40_000, "40 KB cannot fit in a 2*cap preview");
});

Deno.test("OutputBuffer: delivery never shrinks as the payload grows", () => {
  // Non-monotonic delivery, measured: cap 4096 gave 8,190 B in -> 8,190 out but 8,300 in -> 4,205 out.
  // One byte more input, half the preview gone, because the rolling tail dropped its oldest CHUNK
  // WHOLE (4,095 B) rather than shaving what it needed. The reader cannot tell "small enough to arrive
  // complete" from "big enough to lose half", and the bigger payload looked emptier.
  // Not exact monotonicity: crossing the boundary loses a couple of bytes to the newline each entry is
  // charged. That is inherent and harmless. What must never happen again is a CLIFF, so the bound is a
  // few bytes rather than zero, and the floor pins the other half — past the boundary delivery stays
  // NEAR the budget instead of collapsing to a fraction of it.
  const cap = 4096;
  const floor = Math.floor(cap * 0.9); // a full head+tail, less the marker's reserve
  let prev = 0;
  for (const n of [4000, 8000, 8189, 8190, 8191, 8300, 12_000, 40_000, 200_000]) {
    const buf = new OutputBuffer(undefined, cap);
    buf.write({ type: "text", text: "A".repeat(n) });
    const blocks = buf.flush().blocks;
    const text = blocks[0].type === "text" ? blocks[0].text : "";
    const delivered = (text.match(/A/g) ?? []).length;
    assert(
      delivered >= prev - 8,
      `delivery fell off a cliff: ${n} B in gave ${delivered} B, after ${prev} B`,
    );
    if (n >= 2 * cap) {
      assert(
        delivered >= floor,
        `${n} B delivered only ${delivered} B, under the ${floor} B floor`,
      );
    }
    assert(delivered <= 2 * cap + 200, `preview unbounded at ${n} B: ${delivered}`);
    prev = delivered;
  }
});

Deno.test("OutputBuffer: shaving the tail never splits a character", () => {
  // The trim walks code POINTS. Slicing by .length would leave a lone surrogate and a mojibake
  // preview — the same reason `chunked` iterates with for...of.
  const cap = 4096;
  for (
    const payload of ["😀".repeat(5000), "漢".repeat(6000), "A".repeat(4000) + "😀".repeat(2000)]
  ) {
    const buf = new OutputBuffer(undefined, cap);
    buf.write({ type: "text", text: payload });
    const blocks = buf.flush().blocks;
    const text = blocks[0].type === "text" ? blocks[0].text : "";
    assert(!text.includes("\uFFFD"), "a replacement character means a split code point");
    assert(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(text), "lone high surrogate");
    assert(!/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text), "lone low surrogate");
    // The surrogate checks alone are toothless: mutating the trim to slice by UTF-16 units instead of
    // walking code points OVER-cuts rather than splitting, so it produces valid text and passes them.
    // What it cannot fake is the budget — over-cutting delivers visibly less than the cap allows.
    // Measured: the mutant returned 3,795 B of an emoji payload where the correct trim returns 4,045.
    const delivered = new TextEncoder().encode(text).length;
    assert(
      delivered >= Math.floor(cap * 0.9),
      `multi-byte payload delivered only ${delivered} B of a ${cap} B budget`,
    );
  }
});

Deno.test("LogSink: a write into a REMOVED directory drops the line instead of killing the run", () => {
  // A real failure, three times over on 2026-09-22 before I stopped reading the count and read the log: an
  // UNCAUGHT NotFound from LogSink.writeLine took out compact_test.ts and cancelled the four tests after it.
  // A compaction fork's log write landed after the test had removed its temp directory, from a dangling
  // promise, so nothing could catch it. In production the same shape is reachable without any harness —
  // `git worktree remove` on a tree an agent is still writing into, which is exactly how I work.
  //
  // A log write is DIAGNOSTICS. Losing a line is a cost; taking the run down is a defect.
  const dir = scratchDirSync("logsink_gone_");
  const sink = new LogSink(join(dir, "deep", "nested", "handoff.log"));

  // The directory did not exist when the sink was constructed, which is the fork case: `create: true`
  // creates a FILE, never a DIRECTORY, so this used to throw on the first line.
  sink.writeLine("first");
  assertEquals(sink.droppedLines, 0, "a missing directory is created, not a reason to drop");
  assertStringIncludes(Deno.readTextFileSync(join(dir, "deep", "nested", "handoff.log")), "first");

  // Removing the tree underneath an OPEN fd does not fail on macOS — the inode outlives the unlink and the
  // write lands in a file nobody can find. Measured while writing this test, and worth stating: the crash was
  // never the write, it was the OPEN, which is why the fix is mkdir-then-open rather than a retry.
  Deno.removeSync(dir, { recursive: true });
  sink.writeLine("into the void");
  assertEquals(
    sink.droppedLines,
    0,
    "an already-open fd survives its directory, so nothing is dropped",
  );
  sink.close();

  // An IMPOSSIBLE path is the drop case, and it has to be impossible for a reason mkdir cannot fix: a
  // regular FILE where a parent directory belongs. Now mkdir fails, open fails, and the only two acceptable
  // outcomes are "line dropped" and "counted" — never a throw out of a log write.
  const dir2 = scratchDirSync("logsink_impossible_");
  Deno.writeTextFileSync(join(dir2, "blocker"), "I am a file, not a directory");
  const blocked = new LogSink(join(dir2, "blocker", "handoff.log"));
  blocked.writeLine("nowhere to go");
  blocked.writeLine("nowhere either");
  assertEquals(blocked.droppedLines, 2, "dropped and COUNTED, so a short log is explainable");
  blocked.close();
  Deno.removeSync(dir2, { recursive: true });
});

Deno.test("LogSink: a line written after close() neither leaks an fd nor resurrects a removed folder", () => {
  // `close()` is the end of a sink's life (a worker's `dispose()`), but lines still arrive after it: a
  // shell worker's pipes outliving its drain grace ("later lines go to this log only"), a compaction
  // failure logged after `stop()`. `writeLine` treated a closed sink as one not yet opened, so each late
  // line OPENED A NEW FD that nothing would ever close — measured with lsof: one open fd on the log after
  // close() — and, when the folder had been removed meanwhile (a torn-down temp dir, a removed worktree),
  // `mkdir -p`'d the whole tree back into existence to hold one line.
  // MUTANT: drop the `#closed` branch in `writeLine`. Both assertions fail.
  const dir = scratchDirSync("logsink_closed_");
  const path = join(dir, "w", "log", "handoff.log");
  const sink = new LogSink(path);
  sink.writeLine("first");
  sink.close();
  sink.writeLine("late, folder still there");
  assertStringIncludes(
    Deno.readTextFileSync(path),
    "late, folder still there",
    "a late line is still kept",
  );
  const lsof = new Deno.Command("lsof", { args: ["-p", String(Deno.pid)] }).outputSync();
  const open = new TextDecoder().decode(lsof.stdout).split("\n").filter((l) => l.includes(path));
  assertEquals(open, [], "a closed sink holds no fd");
  Deno.removeSync(dir, { recursive: true });
  sink.writeLine("late, folder gone");
  let back = false;
  try {
    Deno.statSync(dir);
    back = true;
  } catch { /* gone, as it should be */ }
  if (back) Deno.removeSync(dir, { recursive: true });
  assert(!back, "a late line must not recreate a folder that was removed");
  assertEquals(sink.droppedLines, 1, "...it is dropped and counted instead");
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
