// The compactor driver, unit-tested against a FAKE worker.
//
// These are the tests a real `Rollout` cannot make cheap: a summary that comes back over the cap and
// is asked again with the numbers, a compactor that never replies, and the one silent-failure shape
// this design could have — handing the PARENT's last assistant turn back as the summary.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  askFor,
  compactionInstruction,
  type CompactorSpawn,
  type CompactorWorker,
  handoffSink,
  MAX_INFORMED_RETRIES,
  report,
  runCompaction,
  type SpawnCompactor,
  tooLongNotice,
} from "../loom/worker/compactor.ts";
import type { ChatMessage } from "../loom/providers/types.ts";

Deno.test("the instruction is a FILE, and it carries the cut and the cap", async () => {
  const text = await compactionInstruction({
    cut: 39,
    tail: 6,
    cap: 6000,
    archive: "/w/compacted-w-1-1.jsonl",
  });
  // Both numbers substituted, and NO placeholder left behind — a compactor told to keep its summary
  // under "{{cap}}" characters has been given a cap it cannot act on.
  assertStringIncludes(text, "39 messages");
  assertStringIncludes(text, "6000 characters");
  assertEquals(text.includes("{{"), false, "an unsubstituted placeholder reached the compactor");
  // The three things the prose cannot lose. Compliance first: the fork shares the parent's system
  // prompt, so without this it may simply resume the parent's task — a plausible continuation of the
  // wrong work, which is worse than no summary.
  assertStringIncludes(text, "do not carry on with the task");
  assertStringIncludes(text, "WHAT YOU WERE ASKED TO DO");
  assertStringIncludes(text, "IS the compacted message");
});

Deno.test("report: the compactor's own prose, never the PARENT's last assistant turn", () => {
  // The fork's history IS the parent's, assistant turns included. A compactor that dies before
  // replying must yield NOTHING — walking back over the whole transcript would hand the parent's last
  // turn to `applyCompaction` as the summary: right shape, plausible prose, no error anywhere.
  const t: ChatMessage[] = [
    { role: "system", content: "sys" },
    { role: "user", content: "the task" },
    { role: "assistant", content: "I was in the middle of refactoring the parser" },
    { role: "user", content: "[loom] COMPACTION REQUEST" },
  ];
  assertEquals(report(t, 3), undefined);
  t.push({ role: "assistant", content: "  the summary  " });
  assertEquals(report(t, 3), { text: "the summary", at: 4 });
});

Deno.test("report: a turn that CALLED a tool is the compactor checking a fact, not reporting", () => {
  const t: ChatMessage[] = [
    { role: "system", content: "sys" },
    { role: "user", content: "[loom] COMPACTION REQUEST" },
    {
      role: "assistant",
      content: "let me check",
      tool_calls: [{ id: "c1", function: { name: "repl_run" } }],
    },
    { role: "tool", tool_call_id: "c1", content: "ok" },
  ];
  assertEquals(report(t, 2), undefined);
});

Deno.test("handoffSink: a handoff that arrives BEFORE anyone waits is not lost", async () => {
  // The fork is started by the spawn, so it can answer and park before the driver reaches its first
  // wait. Counting is what makes that window safe.
  const sink = handoffSink();
  sink.onHandoff();
  assertEquals(await sink.next(new Promise(() => {})), true);
});

Deno.test("handoffSink: the end of the worker ends the wait, and a pending report wins the tie", async () => {
  const over = Promise.resolve();
  assertEquals(await handoffSink().next(over), false);
  const sink = handoffSink();
  sink.onHandoff();
  assertEquals(await sink.next(over), true);
});

/**
 * A CompactorWorker that replies on cue, so the driver can be tested with no provider and no process.
 *
 * `replies` are sent one per handoff; `expire` settles `done` afterwards, which is what a fired
 * `ttlSec` looks like from here.
 */
function fakeCompactor(replies: string[], opts: { expire?: boolean } = {}) {
  let settle = () => {};
  const done = new Promise<void>((r) => settle = r);
  const w = {
    id: "w-9",
    transcript: [] as ChatMessage[],
    done,
    status: "parked",
    sent: [] as string[],
    stops: 0,
    send(text: string) {
      this.sent.push(text);
    },
    stop() {
      this.stops++;
      settle();
      return Promise.resolve();
    },
  };
  const spawn: SpawnCompactor = (req) => {
    // The seeding a real spawn does: system prompt, the history it is resumed with, then the instruction.
    w.transcript.push(
      { role: "system", content: "sys" },
      ...req.resume,
      { role: "user", content: req.task },
    );
    (async () => {
      for (const text of replies) {
        w.transcript.push({ role: "assistant", content: text });
        req.onHandoff();
        await new Promise((r) => setTimeout(r, 1));
      }
      if (opts.expire) {
        w.status = "stopped";
        settle();
      }
    })();
    return Promise.resolve(w as unknown as CompactorWorker);
  };
  return { w, spawn };
}

/** The two constants every `runCompaction` call needs and no test here varies. */
const where = { cut: 2, archive: "/w/a.jsonl" };

/**
 * What the fork is resumed with: the parent's WHOLE history, of which `where.cut` leading messages are
 * the part being replaced. The third message is the tail — present in every one of these calls because
 * `from` is counted off this array, and a fake worker whose transcript is measured from the wrong end is
 * exactly how the parent's own last turn could come back as the "summary".
 */
const history: ChatMessage[] = [
  { role: "user", content: "do the thing" },
  { role: "assistant", content: "done" },
  { role: "user", content: "now do the next thing, which is staying in the conversation" },
];

Deno.test("runCompaction: an over-cap summary is refused, and the retry is told BOTH numbers", async () => {
  const long = "x".repeat(200);
  const { w, spawn } = fakeCompactor([long, "short enough"]);
  const lines: string[] = [];
  const text = await runCompaction({
    spawn,
    name: "compact-w-1-1",
    history,
    ...where,
    cap: 100,
    ttlSec: 5,
    log: (l) => lines.push(l),
  });
  assertEquals(text, "short enough");
  assertEquals(w.sent.length, 1, "exactly one informed retry, not a blind loop");
  // THE INFORMATION, not just a nudge: a retry that is not told the numbers is the same prompt again.
  assertStringIncludes(w.sent[0], "200 characters");
  assertStringIncludes(w.sent[0], "cap is 100");
  assertStringIncludes(lines.join("\n"), "over the 100 cap");
  // ACCEPTED -> the parent stops the child. Nothing else would: it is not in anyone's `children`.
  assertEquals(w.stops, 1);
});

Deno.test("runCompaction: a compactor that never replies fails LOUDLY, naming the clock", async () => {
  const { w, spawn } = fakeCompactor([], { expire: true });
  const err = await runCompaction({ spawn, name: "c", history, ...where, cap: 100, ttlSec: 0.25 })
    .then(() => undefined, (e: Error) => e);
  assert(err, "a compactor that produced nothing must not resolve");
  assertStringIncludes(err.message, "0.25s");
  assertStringIncludes(err.message, "never replied");
  assertEquals(w.stops, 1, "a failed compactor is stopped too, or it outlives its compaction");
});

Deno.test("runCompaction: a clock that fires mid-retry says what the compactor did instead", async () => {
  const { spawn } = fakeCompactor(["y".repeat(300)], { expire: true });
  const lines: string[] = [];
  const err = await runCompaction({
    spawn,
    name: "c",
    history,
    ...where,
    cap: 100,
    ttlSec: 1,
    log: (l) => lines.push(l),
  }).then(() => undefined, (e: Error) => e);
  assert(err);
  // Not "compaction failed": WHAT IT DID INSTEAD. It replied, and every reply was over the cap — which
  // is a different diagnosis from "it never replied", and the log carries the lengths.
  assertStringIncludes(err.message, "1 reply(s)");
  assertStringIncludes(err.message, "over the 100 cap");
  assertStringIncludes(lines.join("\n"), "300 chars");
});

Deno.test("runCompaction: an unpersuadable compactor is given up on, not retried forever", async () => {
  // The clock alone does not bound this. Against a fast provider a compactor that keeps sending the
  // same over-cap text loops as fast as it can answer: measured at 4 GB of heap and a dead runtime in
  // under four seconds, with every iteration appending another copy to a transcript nobody reads.
  const { w, spawn } = fakeCompactor(Array(9).fill("z".repeat(300)));
  const err = await runCompaction({ spawn, name: "c", history, ...where, cap: 100, ttlSec: 30 })
    .then(() => undefined, (e: Error) => e);
  assert(err, "an over-cap compactor must fail rather than spin");
  assertStringIncludes(err.message, "replies over the 100 char cap");
  // Told MAX_INFORMED_RETRIES times and then no more: the information was delivered on the first one.
  assertEquals(w.sent.length, MAX_INFORMED_RETRIES);
  assertEquals(w.stops, 1);
});

Deno.test("askFor: the tail is DERIVED, so the prompt cannot claim the wrong survivors", () => {
  // Two numbers that must agree, computed from one array. A caller allowed to pass `tail` could tell the
  // fork that 40 messages survive when 4 do, and the fork would believe it: it has no other way to know
  // where the boundary is than the number it is given and the history it can see.
  const ask = askFor({ history, cut: 2, cap: 500, archive: "/w/a.jsonl" });
  assertEquals(ask, { cut: 2, tail: 1, cap: 500, archive: "/w/a.jsonl" });
  // The whole history being replaced is legal — a cut that keeps nothing is what a tiny transcript gets —
  // and it is the boundary case where `tail` is 0, not where it is negative.
  assertEquals(askFor({ history, cut: 3, cap: 500, archive: "/w/a.jsonl" }).tail, 0);
});

Deno.test("askFor: a boundary outside the history THROWS rather than lying to the fork", () => {
  // `#compact` catches everything on this path and degrades to the archive pointer, so a throw here costs
  // one summary. The alternative is a prompt that says "the first 40 messages are being replaced" to a
  // fork holding 12 — and a summary written against a boundary that does not exist is unusable prose
  // nothing would flag.
  for (const cut of [0, -1, history.length + 1]) {
    const err = (() => {
      try {
        askFor({ history, cut, cap: 500, archive: "/w/a.jsonl" });
      } catch (e) {
        return e as Error;
      }
    })();
    assert(err, `cut ${cut} was accepted against ${history.length} messages`);
    assertStringIncludes(err.message, "outside the " + history.length + " messages");
  }
});

Deno.test("runCompaction resumes the WHOLE history, and the instruction names the boundary", async () => {
  // THE CACHE FIX, at the one seam where it is cheap to assert. The fork used to be resumed from the
  // slice alone, so the prefix boundary it asked the provider for was one the parent had last written
  // when the parent was that short — measured 54 to 347 minutes earlier, against a five-minute TTL, so
  // every compaction missed by construction. Resumed from the whole history it asks for a prefix the
  // parent wrote seconds ago.
  let seen: CompactorSpawn | undefined;
  const { spawn } = fakeCompactor(["short enough"]);
  const text = await runCompaction({
    spawn: (req) => {
      seen = req;
      return spawn(req);
    },
    name: "c",
    history,
    ...where,
    cap: 100,
    ttlSec: 5,
  });
  assertEquals(text, "short enough");
  const req = seen as CompactorSpawn;
  // Not the first `where.cut` messages: ALL of them, in order, tail included.
  assertEquals(req.resume, history);
  assertStringIncludes(
    JSON.stringify(req.resume),
    "staying in the conversation",
    "the tail was not sent, so the fork is back to asking for an expired boundary",
  );
  // ...and the fork is TOLD where the boundary is, in both directions. Without this the prompt describes
  // a conversation the fork no longer has: it would summarise everything it can see, including the part
  // that is staying, and the duplicate prose would spend the cap it is measured against.
  assertStringIncludes(req.task, "first\n2 messages are being REPLACED");
  assertStringIncludes(req.task, "The 1 messages after them are NOT");
  assertStringIncludes(req.task, "Do not summarise the tail");
});

Deno.test("the fork's own history is searched from the END of it, never from the cut", async () => {
  // THE SILENT FAILURE THIS CHANGE CREATED THE ROOM FOR. The fork now sees the parent's tail, and that
  // tail ends in the parent's own assistant turns. `from` is counted off the resumed history for exactly
  // that reason: counted off the cut instead, a compactor that died without replying would hand the
  // PARENT's last assistant message back as the summary — right shape, plausible prose, no error
  // anywhere, and the parent would splice it over the messages it was supposed to summarise.
  const tailHistory: ChatMessage[] = [
    { role: "user", content: "do the thing" },
    { role: "assistant", content: "done" },
    { role: "user", content: "and now the next thing" },
    { role: "assistant", content: "MY OWN LAST TURN, which is not a summary of anything" },
  ];
  const { spawn } = fakeCompactor([], { expire: true });
  const err = await runCompaction({
    spawn,
    name: "c",
    history: tailHistory,
    cut: 2,
    archive: "/w/a.jsonl",
    cap: 1000,
    ttlSec: 0.25,
  }).then((t) => t, (e: Error) => e);
  assert(err instanceof Error, "the parent's own turn came back as a summary: " + err);
  assertStringIncludes(err.message, "never replied");
});

// ── the durable half: what the compactor writes, and what the parent says about it ──────────────

/**
 * The instruction does NOT invite the compactor to write library entries.
 *
 * Xiaohu's call, 2026-09-21, after the durable half cost a production summary: every invitation in this
 * prompt was being taken, expensively — a measured compaction spent 65 of its 90 seconds generating 6,094
 * characters of MEMORY.md files and then had no time left to summarise. The compactor is still an agent with
 * a repl, so nothing PREVENTS it writing a file; it is simply never asked to, and the whole budget goes to
 * the one thing that cannot be lost.
 *
 * Asserted as ABSENCE, which is unusual and deliberate: the failure mode is a well-meaning re-addition.
 */
Deno.test("the instruction never asks the compactor to write library entries", async () => {
  const text = await compactionInstruction({
    cut: 3,
    tail: 2,
    cap: 6000,
    archive: "/w/a.jsonl",
  });
  for (const word of ["MEMORY.md", "durable", "library", "kebab-case", "as_of"]) {
    assertEquals(
      text.includes(word),
      false,
      `the prompt mentions "${word}" — the durable half was removed because it cost a summary`,
    );
  }
  // What it DOES still ask for, so this test cannot pass by the prompt being empty.
  assertStringIncludes(text, "Reply with the summary as plain prose");
  assertStringIncludes(text, "IS the compacted message body");
  assertStringIncludes(text, "6000 characters");
});

Deno.test("tooLongNotice: says how much shorter, not just that it was too long", () => {
  const n = tooLongNotice(8412, 6000);
  assertStringIncludes(n, "8412");
  assertStringIncludes(n, "6000");
  assertStringIncludes(n, "2413");
});

Deno.test("every placeholder in the instruction is substituted", () => {
  // An unsubstituted {{...}} ships literal braces to the model. {{cut}}, {{tail}}, {{cap}} and
  // {{archive}} remain — {{library}} and {{max}} went with the durable half — so this guards what is left.
  return compactionInstruction({
    cut: 1,
    tail: 1,
    cap: 5_000,
    archive: "/w/archive.jsonl",
  }).then((text) => {
    const leftover = text.match(/\{\{[a-z]+\}\}/g);
    assertEquals(leftover, null, "unsubstituted placeholders: " + JSON.stringify(leftover));
    assertStringIncludes(text, "/w/archive.jsonl");
  });
});

/**
 * The instruction does not LIE about what happens to the reply.
 *
 * It used to say "nothing parses it, nothing edits it" — and the second half was false: `summaryMessage`
 * prepends a header naming the archive and a "Summary of what happened:" line. A compactor believing it had
 * to supply the pointer itself would spend output tokens duplicating what the harness adds, and output is
 * exactly what the clock is spent on. Xiaohu spotted this.
 */
Deno.test("the instruction says the harness wraps the reply, so the pointer is not restated", async () => {
  const text = await compactionInstruction({
    cut: 1,
    tail: 1,
    cap: 5_000,
    archive: "/w/archive.jsonl",
  });
  assertStringIncludes(text, "harness WRAPS what you send");
  assertStringIncludes(text, "never re-quote the path");
  // The claim that WAS false must be gone, not merely softened.
  assert(
    !text.includes("nothing edits it"),
    "the reply IS edited — it is wrapped by summaryMessage — so the prompt must not deny it",
  );
  // What remains true must survive, including the phrase an older test pins: the reply is the message
  // BODY (accurate now that the wrap is admitted), nothing parses it, omissions are lost.
  assertStringIncludes(text, "IS the compacted message body");
  assertStringIncludes(text, "nothing parses it");
  assertStringIncludes(text, "gone from the conversation");
});

Deno.test("report: a reply's text blocks, one per line — an image or document in it contributes nothing", () => {
  // Pinned before content flattening became one function (simplification 9): the compactor reads prose only.
  const t: ChatMessage[] = [
    { role: "user", content: "[loom] COMPACTION REQUEST" },
    {
      role: "assistant",
      content: [{ type: "text", text: "one" }, {
        type: "image",
        media_type: "image/png",
        path: "/x/a.png",
        data: "iVBO",
      }, {
        type: "document",
        format: "pdf",
        media_type: "application/pdf",
        path: "/x/p.pdf",
        data: "JVBE",
      }, { type: "text", text: "two" }],
    },
  ];
  assertEquals(report(t, 0), { text: "one\n\n\ntwo", at: 1 });
});
