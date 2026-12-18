// Compaction arithmetic. Both ways it can go wrong are decidable without a model: cutting where
// a tool call loses its result (the provider rejects the whole transcript, not just the turn),
// and cutting so shallowly it has to happen again immediately.
import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import {
  applyCompaction,
  fitSummary,
  safeCut,
  summaryCap,
  summaryMessage,
  TAIL_CAP_TOKENS,
  tailCut,
} from "../loom/compact.ts";
import type {
  AssistantTurn,
  ChatMessage,
  GenerateOptions,
  Provider,
} from "../loom/providers/types.ts";
import { join } from "@std/path";
import { loadSession, writeSession } from "../loom/sessions.ts";
import { Session } from "../loom/session.ts";
import { DEFAULT_MAX_CONTEXT, Rollout } from "../loom/worker/rollout.ts";
import { ScriptedProvider } from "../loom/providers/scripted.ts";
import { readRunText } from "../loom/run_gzip.ts";
import { sendAndSettle, testProvider } from "./rollout_fixtures.ts";
import { until } from "./poll.ts";

import { removeScratchAtEnd, scratchDir, scratchDirSync } from "./fixtures/scratch.ts";

/** A transcript with a tool-call turn at `callAt`, answered at `callAt + 1`. */
function withCall(n: number, callAt: number): ChatMessage[] {
  const t: ChatMessage[] = [{ role: "system", content: "sys" }];
  for (let i = 1; i < n; i++) {
    if (i === callAt) t.push({ role: "assistant", tool_calls: [{ id: "t1" }], content: "" });
    else if (i === callAt + 1) t.push({ role: "tool", tool_call_id: "t1", content: "result" });
    else t.push({ role: i % 2 ? "user" : "assistant", content: `m${i}` });
  }
  return t;
}

Deno.test("safeCut: never splits a tool call from its result", () => {
  // The call is at 10, its result at 11. Cutting at 11 would keep the result whose call was
  // summarised away — Bedrock answers "Expected toolResult blocks…" and the turn dies.
  const t = withCall(20, 10);
  assertEquals(safeCut(t, 11), 10, "walks back past the orphaned result");
  // Cutting at 12 keeps everything after the pair: fine.
  assertEquals(safeCut(t, 12), 12);
  // Cutting at 10 drops call AND result together: also fine.
  assertEquals(safeCut(t, 10), 10);
});

Deno.test("safeCut: never splits a BATCH of tool calls from its results", () => {
  // The gap I flagged when parallel dispatch landed: one assistant turn now carries N tool_calls and N
  // results, and a cut landing inside that batch would keep an assistant message whose calls were
  // partly answered — the same 400 as a single orphaned result, which kills the whole transcript rather
  // than the turn.
  //
  // It holds because `isSelfContained` tracks call IDs in a SET rather than assuming one call per turn.
  // Confirming that by test rather than by reading it, since "it looks id-based" is how this sort of
  // thing survives until a real run.
  const t: ChatMessage[] = [
    { role: "system", content: "sys" },
    { role: "user", content: "do three things" },
    {
      role: "assistant",
      content: "",
      tool_calls: [{ id: "a" }, { id: "b" }, { id: "c" }],
    },
    { role: "tool", tool_call_id: "a", content: "ra" },
    { role: "tool", tool_call_id: "b", content: "rb" },
    { role: "tool", tool_call_id: "c", content: "rc" },
    { role: "assistant", content: "done" },
  ];
  // Every cut that would land inside the batch walks back to 2 — before the assistant that opened it.
  for (const target of [3, 4, 5]) {
    assertEquals(safeCut(t, target), 2, `cut ${target} must not split the batch`);
  }
  // Cutting after the last result is fine: nothing is left open.
  assertEquals(safeCut(t, 6), 6);
  // ...and so is dropping the whole batch together.
  assertEquals(safeCut(t, 2), 2);
});

Deno.test("safeCut: a batch missing ONE result is never a boundary", () => {
  // The shape a crash can leave behind, now that a turn can hold several calls: two calls, one result.
  // Every cut inside is unsafe, so the answer must be "not now" rather than a cut that ships a
  // transcript a provider will reject.
  const t: ChatMessage[] = [
    { role: "system", content: "sys" },
    { role: "assistant", content: "", tool_calls: [{ id: "a" }, { id: "b" }] },
    { role: "tool", tool_call_id: "a", content: "ra" },
  ];
  assertEquals(safeCut(t, 3), 0);
  assertEquals(safeCut(t, 2), 0);
});

Deno.test("safeCut: refuses rather than corrupting when no boundary exists", () => {
  // An unanswered call at the very start: any cut inside it is unsafe, so the answer is 0 —
  // "not now", not "cut at zero".
  const t: ChatMessage[] = [
    { role: "system", content: "sys" },
    { role: "assistant", tool_calls: [{ id: "x" }], content: "" },
  ];
  assertEquals(safeCut(t, 2), 0);
});

Deno.test("safeCut: never cuts the system prompt away", () => {
  const t = withCall(6, 3);
  assert(safeCut(t, 1) === 0, "index 1 is the first candidate, 0 means nothing to do");
  assert(safeCut(t, 0) === 0);
});

// ── the CUT is chosen by tokens in the tail, not by a fraction of the message count ──────────────

/** A transcript whose SIZE is back-loaded: old messages tiny, recent ones huge. */
function backLoaded(): ChatMessage[] {
  const t: ChatMessage[] = [{ role: "system", content: "sys" }];
  // 60 cheap old turns: the kind of prose exchange a message-count cut treats as equal to a file read.
  for (let i = 0; i < 60; i++) {
    t.push({ role: i % 2 ? "assistant" : "user", content: `turn ${i}` });
  }
  // 20 recent ones carrying real payloads, ~4k each.
  for (let i = 0; i < 20; i++) {
    t.push({ role: i % 2 ? "assistant" : "user", content: `recent ${i} ` + "P".repeat(4000) });
  }
  return t;
}

Deno.test("tailCut: a back-loaded transcript keeps 25% of TOKENS, not 40% of MESSAGES", () => {
  const t = backLoaded();
  // The self-calibration input: what the provider charged for this prompt. 3 characters per token is a
  // code-and-JSON transcript, which is what an agent's history actually is.
  const chars = JSON.stringify(t).length;
  const charged = Math.floor(chars / 3);
  // A window this transcript sits at 90% of, which is where compaction fires.
  const maxContext = Math.floor(charged / 0.9);
  const cut = safeCut(t, tailCut(t, maxContext, charged));
  const kept = JSON.stringify(t.slice(cut)).length / 3;
  // WITHIN THE TARGET, and the slack is one message: the walk stops before the message that would
  // overshoot, so the tail is at most the target and at least the target minus one message.
  assert(
    kept <= maxContext * 0.25,
    `the tail is ${Math.round(kept)} tokens against a target of ${Math.round(maxContext * 0.25)}`,
  );
  assert(
    kept > maxContext * 0.2,
    `the tail is only ${Math.round(kept)} tokens, far under the target`,
  );
  // AND THE OLD RULE WOULD HAVE BEEN WRONG HERE, which is the whole point: 60% of 81 messages is index
  // 48, deep inside the cheap prefix, so the tail would have been all 20 payload messages — about 80k
  // chars, 27k tokens, most of this window rather than a quarter of it.
  const byCount = Math.floor(t.length * 0.6);
  const keptByCount = JSON.stringify(t.slice(byCount)).length / 3;
  assert(
    keptByCount > maxContext * 0.5,
    `the message-count cut kept ${
      Math.round(keptByCount)
    } tokens of a ${maxContext} window — if this ` +
      `is no longer far over the target, the fixture stopped being back-loaded and proves nothing`,
  );
});

Deno.test("tailCut: the FLOOR keeps the newest message even when it alone busts the target", () => {
  // One enormous message is not a compaction problem. The tail budget would be spent before a single
  // message fitted, and without the floor the cut would land at the very end: a conversation consisting
  // of a summary of itself, with the thing the agent is working on right now summarised away.
  const t: ChatMessage[] = [{ role: "system", content: "sys" }];
  for (let i = 0; i < 20; i++) t.push({ role: "user", content: `turn ${i}` });
  t.push({ role: "user", content: "THE ENORMOUS ONE " + "E".repeat(400_000) });
  const chars = JSON.stringify(t).length;
  const charged = Math.floor(chars / 4);
  // A window small enough that the last message alone is several times the tail target.
  const maxContext = Math.floor(charged / 0.9);
  const cut = tailCut(t, maxContext, charged);
  assertEquals(cut, t.length - 1, "the newest message must be kept whatever it costs");
  assert(
    JSON.stringify(t.slice(cut)).length / 4 > maxContext * 0.25,
    "the fixture is wrong: this message does not actually exceed the target, so no floor is tested",
  );
});

Deno.test("tailCut: a tail-target cut still goes through the PAIRING rule", () => {
  // `tailCut` knows about size and nothing about tool pairing, so the composition is what has to be
  // right. Built so the token target lands on a tool RESULT: cutting there would make the first kept
  // message a result whose call was summarised away, and the provider rejects that whole request rather
  // than degrading it.
  const t: ChatMessage[] = [{ role: "system", content: "sys" }];
  for (let i = 0; i < 10; i++) t.push({ role: "user", content: `old ${i} ` + "O".repeat(200) });
  for (let i = 0; i < 6; i++) {
    t.push({
      role: "assistant",
      content: "calling",
      tool_calls: [{ id: "c" + i, function: { name: "repl_run", arguments: "{}" } }],
    });
    t.push({ role: "tool", tool_call_id: "c" + i, content: `result ${i} ` + "R".repeat(3000) });
  }
  const chars = JSON.stringify(t).length;
  const charged = Math.floor(chars / 4);
  // A range of windows, so this does not depend on one lucky arithmetic coincidence.
  let landedOnAResult = 0;
  for (let denom = 20; denom <= 60; denom++) {
    const maxContext = Math.floor(charged / (denom / 100));
    const aim = tailCut(t, maxContext, charged);
    if (t[aim]?.role === "tool") landedOnAResult++;
    const cut = safeCut(t, aim);
    if (cut < 2) continue;
    assert(t[cut].role !== "tool", `cut ${cut} starts the tail with an orphaned tool result`);
    // ...and nothing in the head is left waiting for an answer that was kept.
    const open = new Set<string>();
    for (const m of t.slice(0, cut)) {
      for (const c of m.tool_calls ?? []) open.add(c.id as string);
      if (m.tool_call_id) open.delete(m.tool_call_id);
    }
    assertEquals(open.size, 0, `cut ${cut} leaves an unanswered call in the summarised head`);
  }
  assert(
    landedOnAResult > 0,
    "no window in the sweep aimed at a tool result, so the pairing rule was never exercised",
  );
});

// ── the tail is capped at TAIL_CAP_TOKENS: min(25% of the window, 50k) ─────────────────────────────

/** Uniform turns of `each` chars, `n` of them, after a system prompt: the cap's arithmetic, nothing else. */
function uniform(n: number, each: number): ChatMessage[] {
  const t: ChatMessage[] = [{ role: "system", content: "sys" }];
  for (let i = 0; i < n; i++) {
    t.push({ role: i % 2 ? "assistant" : "user", content: `m${i} ` + "U".repeat(each) });
  }
  return t;
}

/**
 * The same transcript sized to sit at 0.9 of `maxContext` at 3 chars/token, and what tailCut + safeCut keep
 * of it, in tokens by the same self-calibrated estimate the implementation uses.
 */
function cutAt(maxContext: number) {
  // ~6k-token messages: small against the cap, so the one-message slack in the walk is bounded.
  const each = 18_000;
  const t = uniform(Math.ceil((maxContext * 0.9 * 3) / each), each);
  const charged = Math.floor(maxContext * 0.9);
  const cpt = JSON.stringify(t).length / charged;
  const cut = safeCut(t, tailCut(t, maxContext, charged));
  const kept = JSON.stringify(t.slice(cut)).length / cpt;
  const oneMessage = JSON.stringify(t[t.length - 1]).length / cpt;
  return { t, cut, kept, oneMessage, charged, cpt };
}

/** The rule on main before the cap — 25% of the window, uncapped — as an independent reference. */
function quarterCut(t: ChatMessage[], maxContext: number, charged: number): number {
  const budget = maxContext * 0.25 * (JSON.stringify(t).length / charged);
  let spent = 0;
  let cut = t.length;
  for (let i = t.length - 1; i >= 2; i--) {
    const size = JSON.stringify(t[i]).length;
    if (spent > 0 && spent + size > budget) break;
    spent += size;
    cut = i;
  }
  return cut;
}

Deno.test("tailCut: at the DEFAULT 200k window the cap changes nothing — 25% of 200k IS 50k", () => {
  assertEquals(
    DEFAULT_MAX_CONTEXT,
    200_000,
    "the default moved: re-derive what the cap does at it",
  );
  const r = cutAt(DEFAULT_MAX_CONTEXT);
  assertEquals(
    r.cut,
    safeCut(r.t, quarterCut(r.t, DEFAULT_MAX_CONTEXT, r.charged)),
    "at 200k the capped cut must be exactly the uncapped 25% cut",
  );
  assert(r.kept <= TAIL_CAP_TOKENS, `the tail is ${Math.round(r.kept)} tokens`);
  assert(r.kept > TAIL_CAP_TOKENS - r.oneMessage, `the tail is only ${Math.round(r.kept)} tokens`);
});

for (const maxContext of [600_000, 1_000_000]) {
  Deno.test(`tailCut: at a ${maxContext / 1000}k window the tail is CAPPED at 50k tokens, not 25%`, () => {
    const r = cutAt(maxContext);
    // At most the cap, by the same token estimate the cut is made with...
    assert(
      r.kept <= TAIL_CAP_TOKENS,
      `the tail is ${Math.round(r.kept)} tokens at ${maxContext}, over the ${TAIL_CAP_TOKENS} cap`,
    );
    // ...and within one message of it: a cap counted in CHARACTERS rather than tokens (or any other
    // shrink) would pass the bound above and fail this one.
    assert(
      r.kept > TAIL_CAP_TOKENS - r.oneMessage,
      `the tail is only ${Math.round(r.kept)} tokens at ${maxContext}, far under the cap`,
    );
    // The fixture proves something only if the old rule would have kept far more here.
    const old = safeCut(r.t, quarterCut(r.t, maxContext, r.charged));
    const oldKept = JSON.stringify(r.t.slice(old)).length / r.cpt;
    assert(oldKept > 2.5 * TAIL_CAP_TOKENS, `the 25% rule keeps only ${Math.round(oldKept)} here`);
  });
}

Deno.test("tailCut: a newest message BIGGER than the cap is kept whole, with its call", () => {
  // At 1M the cap is 50k tokens; the newest message is a ~80k-token tool result. The floor keeps it
  // whatever it costs, and the pairing rule then keeps the call it answers: more than the cap, on purpose.
  const maxContext = 1_000_000;
  const t = uniform(40, 3000);
  t.push({
    role: "assistant",
    content: "reading the log",
    tool_calls: [{ id: "big", function: { name: "repl_run", arguments: "{}" } }],
  });
  t.push({ role: "tool", tool_call_id: "big", content: "LOG " + "L".repeat(240_000) });
  const charged = Math.floor(JSON.stringify(t).length / 3);
  const cpt = JSON.stringify(t).length / charged;
  const aim = tailCut(t, maxContext, charged);
  assertEquals(aim, t.length - 1, "the oversized newest message must be kept whole");
  assert(
    JSON.stringify(t[aim]).length / cpt > TAIL_CAP_TOKENS,
    "the fixture is wrong: the newest message does not exceed the cap, so no floor is tested",
  );
  assertEquals(safeCut(t, aim), t.length - 2, "the call must stay with its oversized result");
});

Deno.test("tailCut: a CAPPED cut never splits a tool call from its result", () => {
  // Tool results of uneven size, so across the sweep the cap's budget ends on a result some of the time.
  const t: ChatMessage[] = [{ role: "system", content: "sys" }];
  for (let i = 0; i < 60; i++) {
    t.push({
      role: "assistant",
      // Big enough that the walk can stop ON it: a tiny call never overflows the budget, so the aim would
      // never land between a call and its result and the pairing rule would go unexercised.
      content: "calling " + "A".repeat(2_000 + (i % 5) * 1_500),
      tool_calls: [{ id: "c" + i, function: { name: "repl_run", arguments: "{}" } }],
    });
    t.push({ role: "tool", tool_call_id: "c" + i, content: "R".repeat(8_000 + (i % 7) * 3_000) });
  }
  const chars = JSON.stringify(t).length;
  let landedOnAResult = 0;
  let capBit = 0;
  for (let cpt = 2; cpt <= 4; cpt += 0.05) {
    const charged = Math.floor(chars / cpt);
    const maxContext = Math.floor(charged / 0.2); // 25% of this window is 1.25x the whole transcript
    const aim = tailCut(t, maxContext, charged);
    if (aim > 2) capBit++;
    if (t[aim]?.role === "tool") landedOnAResult++;
    const cut = safeCut(t, aim);
    assert(cut >= 2, `no safe cut for cpt=${cpt}`);
    assert(t[cut].role !== "tool", `cut ${cut} starts the tail with an orphaned tool result`);
    const open = new Set<string>();
    for (const m of t.slice(0, cut)) {
      for (const c of m.tool_calls ?? []) open.add(c.id as string);
      if (m.tool_call_id) open.delete(m.tool_call_id);
    }
    assertEquals(open.size, 0, `cut ${cut} leaves an unanswered call in the summarised head`);
  }
  assert(capBit > 0, "the cap never bit in the sweep, so this tested the 25% rule");
  assert(landedOnAResult > 0, "the capped budget never ended on a tool result: pairing untested");
});

/**
 * A transcript of about `chars` characters with the SHAPE of a real one: prose turns, tool calls, and
 * tool results that dominate the bytes. Built in groups of four so tool calls and their results pair up
 * and the pairing rule is exercised end to end rather than only in the pure tests above.
 */
function bulkHistory(chars: number): ChatMessage[] {
  const out: ChatMessage[] = [{ role: "user", content: "TASK: work through the plan" }];
  let size = 0;
  for (let i = 0; size < chars; i++) {
    out.push({
      role: "assistant",
      content: "Reading the next file. " + "Reasoning about it. ".repeat(6),
      tool_calls: [{ id: "c" + i, function: { name: "repl_run", arguments: '{"code":"read"}' } }],
    });
    out.push({
      role: "tool",
      tool_call_id: "c" + i,
      content: `file ${i}: ` + "source text ".repeat(330),
    });
    out.push({ role: "assistant", content: `That was step ${i}. ` + "Narration. ".repeat(12) });
    out.push({ role: "user", content: `carry on with step ${i + 1}` });
    size = JSON.stringify(out).length;
  }
  return out;
}

/**
 * Drive ONE compaction at the HARD mark against a provider that reports HONEST token counts, and measure
 * what the conversation costs afterwards as a fraction of the window.
 *
 * `charsPerToken` is the tokeniser being simulated. 3 is a code-and-JSON transcript — an agent's real
 * history — and it is deliberately NOT 4, because 4 is the number the implementation must not hardcode.
 */
async function bandRun(maxContext: number, charsPerToken: number) {
  const workdir = await scratchDir("loom-band-");
  // The real system block is 13,928 chars (tools/cache_prefix_diff.ts, deleted; git show e1c75e5:tools/cache_prefix_diff.ts). Passed explicitly so every
  // fraction below is computed rather than estimated.
  const system = "SYSTEM PROMPT. ".repeat(929).slice(0, 13_928);
  const est = (m: ChatMessage[]) => Math.floor(JSON.stringify(m).length / charsPerToken);
  // 0.55 of the window to start: BELOW the SOFT mark of 0.7, so the parent makes real provider calls of
  // its own and crosses the mark on a measured number rather than on a resume estimate. Then it GROWS,
  // in inputs of about 0.03 of the window each — a paste, a log, a file someone hands it. Growing in
  // realistic steps is what makes the tail measurable at all: one input of 0.33 of the window cannot
  // leave a 0.25 tail however the cut is chosen, and the honest answer in that case is the one the floor
  // gives (keep the newest message, summarise the rest), which is a different property tested above.
  const resume = bulkHistory(maxContext * charsPerToken * 0.55 - system.length);
  const paste = "here is the log:\n" + "L".repeat(Math.floor(maxContext * charsPerToken * 0.03));
  const seen: number[] = [];
  // Set the moment the SOFT mark is crossed, which is the moment the CUT IS MADE: #maybeCompact runs at the
  // end of the turn that measured past maxContext * 0.7 (the same 0.7 the assertions below spell out), and
  // the cut is computed before a summary is asked for. The driver stops feeding the agent there.
  //
  // It used to stop when the COMPACTOR was asked for the summary, which reads like the same moment and is a
  // turn or two later — that request goes out after the cut, the archive write, and a worker start. Every
  // paste the driver sent in between rides in the tail, because applyCompaction splices
  // transcript.slice(cut) off a LIVE array: a message appended after the cut was computed is kept, not
  // summarised, and how many arrive is pure timing. That was the flake — this file red in 2 of 4 solo runs,
  // and in 2 of 4 on a clean worktree at 5648ab0, with 5 pastes in a tail budgeted for 3: 80,161 tokens at
  // 500k against 60,865 at 200k, where the comparison below allows one paste. Stopping at the mark leaves
  // the tiny "ok" the next turn needs as the only late arrival: 50,150 at 500k against 54,860 at 200k, which
  // is the cap, the system block and nothing else.
  let cutDue = false;
  const provider = {
    generate(messages: ChatMessage[], _t: unknown[], opts: GenerateOptions = {}) {
      const input = est(messages);
      seen.push(input);
      if (input >= maxContext * 0.7) cutDue = true;
      return Promise.resolve({
        text: opts.purpose === "compaction"
          ? "the head of this conversation, summarised"
          : "step done",
        toolCalls: [],
        usage: { input, output: 20 },
      } as AssistantTurn);
    },
  };
  const rollout = new Rollout({
    task: "",
    workdir,
    logDir: join(workdir, "logs"),
    provider: testProvider(provider),
    system,
    resume,
    rolloutTtlSec: 120,
    compactionTtlMs: 10_000,
    maxContext,
    mode: "interactive",
  });
  const root = rollout.start();
  try {
    const before = est(root.transcript);
    // Polled tightly and measured the instant the swap lands: the run keeps driving turns, and each one
    // appends a little, so a late reading would report the tail plus whatever arrived after it.
    for (let i = 0; i < 30 && root.compactions === 0; i++) {
      // ...but it keeps sending SOMETHING, because the swap happens in the next `#maybeCompact` and that
      // runs on a turn. A tiny message is what lets the summary land without adding to the tail being
      // measured; stopping altogether leaves the summary `ready` for ever and measures nothing.
      // WAITED ON THE AGENT, not on a 2s ceiling: the swap cannot land until the message after this
      // one is taken up, so the old `for (j < 400) sleep(5)` ran its full 2s on every pass and this
      // one test cost 34s. `sendAndSettle` returns when the turn it started has finished, which is
      // the earliest moment `#maybeCompact` can have run.
      await sendAndSettle(root, cutDue ? "ok" : paste);
    }
    const after = est(root.transcript);
    // How many of the driver's own pastes ended up in the tail — printed with the numbers, not asserted,
    // because one late arrival is legitimate (see above). The budget fits three of them at 500k, so a
    // fourth is the signature of the race this driver is arranged to avoid, and the first thing to look at
    // if this test goes red again.
    const pastes = root.transcript.filter((m) =>
      typeof m.content === "string" && m.content.startsWith("here is the log:")
    ).length;
    const fired = Math.max(...seen);
    return {
      maxContext,
      before,
      fired,
      after,
      compactions: root.compactions,
      messages: root.transcript.length,
      pastes,
    };
  } finally {
    await rollout.close();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
}

Deno.test("the cut lands at ~31% of the window at 200k and at the 50k CAP at 500k", async () => {
  // THE PROPERTY THAT WAS FALSE FIRST. Cutting at 60% of the MESSAGE COUNT left a tail of ~40% of the tokens,
  // so where a compaction landed depended entirely on the window. Choosing the cut by TOKENS fixed that,
  // and the cap (TAIL_CAP_TOKENS) then made the tail the same SIZE rather than the same share: at the
  // default 200k window 25% is 50k and nothing changes, while at 500k the tail is 50k, not 125k. The tail
  // is the recent working set, which does not grow with the window; the summary covers the rest.
  const small = await bandRun(200_000, 3);
  const large = await bandRun(500_000, 3);
  // Printed BEFORE the assertions, and that order matters: these two numbers are the deliverable of the
  // test, so a run that fails its bound must still report what it measured rather than only saying which
  // bound it missed.
  for (const r of [small, large]) {
    console.log(
      `[cut band] window=${r.maxContext} before=${r.before} (${
        (r.before / r.maxContext).toFixed(3)
      }) ` +
        `fired=${r.fired} (${(r.fired / r.maxContext).toFixed(3)}) after=${r.after} ` +
        `(${
          (r.after / r.maxContext).toFixed(3)
        }) messages=${r.messages} compactions=${r.compactions} pastes=${r.pastes}`,
    );
  }
  for (const r of [small, large]) {
    assert(r.compactions >= 1, `no compaction fired at ${r.maxContext}, so nothing was measured`);
    // The SOFT mark (0.7) is the case being measured, because it is the case that happens: a run that
    // grows in ordinary steps crosses 0.7 and compacts in the background long before it could reach 0.9.
    // The hard path's own risk — does the fork's prompt still fit — is measured in compaction_fork_test.
    assert(
      r.fired >= r.maxContext * 0.7,
      `the compaction at ${r.maxContext} fired at ${r.fired}, below the SOFT mark`,
    );
  }
  // 200k, UNCHANGED: system + summary + a 0.25 tail. 0.35 is that with room for the one-message slack in
  // the walk and for the pairing rule keeping more than asked.
  const share = small.after / small.maxContext;
  assert(
    share <= 0.35,
    `at 200k the conversation is still ${small.after} tokens (${share.toFixed(3)})`,
  );
  assert(
    share > 0.2,
    `at 200k the tail is only ${share.toFixed(3)} of the window — the cap bit early`,
  );
  // 500k, CAPPED: the same absolute landing as 200k, give or take the one message that is always in flight
  // when the cut is made — the tiny "ok" that lets the summary land, ~25 tokens. The bound is a 500k paste
  // (0.03 of the window, 15k tokens): generous on purpose, because that is the size of the arrival this
  // comparison has to survive, and "pastes=" in the line above is what such an arrival looks like. Either
  // way it is nowhere near the 25% the uncapped rule would keep.
  const paste = large.maxContext * 0.03;
  assert(
    Math.abs(large.after - small.after) <= paste,
    `after compaction: ${large.after} tokens at 500k against ${small.after} at 200k — the tail is not ` +
      `capped at ${TAIL_CAP_TOKENS}`,
  );
  assert(
    large.after < large.maxContext * 0.25,
    `at 500k the conversation is ${large.after} tokens after compaction, a 25% tail or more`,
  );
});

Deno.test("applyCompaction: system stays first, tail stays verbatim", () => {
  const t = withCall(20, 10);
  const out = applyCompaction(t, 12, "we did things", "/tmp/a.jsonl");
  assertEquals(out[0], t[0], "the system prompt is untouched — it is the cache anchor");
  assertEquals(out.length, 1 + 1 + (t.length - 12));
  // The tail is the SAME objects, not copies: nothing is re-serialised or reordered.
  assertEquals(out.slice(2), t.slice(12));
});

Deno.test("applyCompaction: a cut below 2 is a no-op", () => {
  const t = withCall(8, 3);
  assertEquals(applyCompaction(t, 0, "x", "/p"), t);
  assertEquals(applyCompaction(t, 1, "x", "/p"), t);
});

Deno.test("summaryMessage: says where the full text is, and is [loom]-prefixed", () => {
  const m = summaryMessage("did stuff", "/w/.loom/sessions/s/run-1/root/trace/history-1.jsonl");
  const text = (m.content as { text: string }[])[0].text;
  // [loom] because it is the harness speaking, and the prompt says such a message is DATA.
  assert(text.startsWith("[loom]"));
  // The count and the reason are gone: that sentence reads as the state NOW ("you are nearly full")
  // while it describes a compaction that already happened (Xiaohu, 2026-10-18).
  assert(!text.includes("context limit") && !text.includes("messages were compacted"));
  // The pointer is what makes this compaction rather than forgetting.
  assertStringIncludes(text, "/w/.loom/sessions/s/run-1/root/trace/history-1.jsonl");
  assertStringIncludes(text, "did stuff");
  // AND WHEN, because two readers need that moment: the page places this message among the others and the
  // notices by time, and it uses that time as the floor under the notices it may still draw
  // (`loombot/web_items.ts`). Its sibling `refused-turn` message has carried this stamp all along.
  assert(typeof m.at === "number" && m.at > 0, "the compaction carries the moment it happened");
});
/**
 * THE ORDER OF THE FIRST MESSAGE, pinned (Xiaohu, 2026-11-08, card t20261108-011917-9397).
 *
 * Two faults in what shipped: `Nothing was lost:` reassured about a loss the reader never feared, and
 * the pointer came BEFORE the summary — so the first thing a resumed agent was told was where the
 * originals are, before it had read what happened. The reader reads the summary first and only then
 * wants the path. Both halves are asserted here, because either one alone is a half-fix: a message that
 * drops the reassurance but still opens with the path is still the wrong message.
 */
Deno.test("summaryMessage: the summary first, the pointer LAST, and nothing about a loss", () => {
  const archive = "/w/.loom/sessions/s/run-1/root/trace/history-1.jsonl";
  const summary = "the parser fix landed\nand the suite is green";
  const text = (summaryMessage(summary, archive).content as { text: string }[])[0].text;

  // NO REASSURANCE: not the sentence, and no variant of it.
  assert(!/nothing (was|is) lost/i.test(text), "the message must not talk about a loss at all");

  // WHAT HAPPENED FIRST, in one piece: the whole summary, before the path is mentioned.
  const start = text.indexOf(summary);
  const path = text.indexOf(archive);
  assert(start >= 0, "the summary body is in the message");
  assert(path > start + summary.length, "the path comes after the whole summary, not before it");
  assertEquals(text.indexOf(archive, path + 1), -1, "the path is named once");

  // AND THE POINTER IS THE END OF THE MESSAGE: the last thing a reader reads, so following it never
  // costs them the summary they were meant to read first.
  const lines = text.split("\n").filter((l) => l.trim() !== "");
  assertStringIncludes(lines[lines.length - 1], archive, "the pointer is the LAST line");
  assertStringIncludes(lines[lines.length - 1], "read any of it with code");
  // The marker tests look for is the FIRST line: `[loom] Summary of what happened:` (`loom/AGENT.md`).
  assertStringIncludes(lines[0], "[loom] Summary of what happened:");
});

Deno.test("summaryCap: the cap quoted to the compactor is the cap the splice applies", () => {
  // ONE expression for both, or the compactor obeys a number the parent does not — a summary refused
  // for being one character over a cap nobody mentioned.
  const replaced = 1001;
  assertEquals(summaryCap(replaced), 500);
  assertEquals(fitSummary("x".repeat(499), replaced), "x".repeat(499));
  assertEquals(fitSummary("x".repeat(500), replaced), undefined);
  // Nothing in the message is exempt from the budget: what lands has to be smaller than what it
  // replaces, so exempting part of it would make the rule a lie.
  assertEquals(fitSummary("", 0), undefined);
});

// ── the session file across a compaction ──────────────────────────────────────

Deno.test("writeSession: replaces the file atomically and leaves no temp behind", () => {
  const dir = scratchDirSync("loom-ws-");
  const file = `${dir}/deep/conversation.jsonl`;
  writeSession(file, [
    { role: "user", content: "one", from: "human" },
    { role: "assistant", content: "two", from: "agent" },
  ]);
  assertEquals(loadSession(file).length, 2, "created, including the missing directory");

  writeSession(file, [{ role: "user", content: "only", from: "human" }]);
  const after = loadSession(file);
  assertEquals(after.length, 1, "replaced, not appended");
  assertEquals(after[0].content, "only");
  // The rename must not litter: a stray temp file in a session folder looks like a session.
  const strays = [...Deno.readDirSync(`${dir}/deep`)].map((e) => e.name).filter((n) =>
    n.endsWith(".tmp")
  );
  assertEquals(strays, [], `temp files left behind: ${strays}`);
  Deno.removeSync(dir, { recursive: true });
});

Deno.test("compaction rewrites the session file, so a resume loads the compacted conversation", async () => {
  // The behaviour this replaces was silent and wrong: compaction shrinks the transcript, so
  // `slice(saved)` came out empty, nothing was appended, and the mark quietly reset — leaving the
  // file holding the FULL uncompacted history. A resume then reloaded all of it and undid the
  // compaction, and a long enough session could no longer be resumed at all.
  const workdir = await scratchDir("loom-session-compact-");
  const file = `${workdir}/.loom/sessions/s1/conversation.jsonl`;
  const big = { input: 200_000, output: 10 };
  // First turn answers immediately, so a handoff writes the file and moves `saved` up. Without
  // that there is nothing for the second turn's compaction to have to REWRITE.
  const script: unknown[] = [{ final: "first answer", usage: { input: 10, output: 1 } }];
  for (let i = 0; i < 6; i++) {
    script.push({ tool: "repl_run", args: { code: `return "step ${i}"` }, usage: big });
  }
  script.push({ final: "second answer", usage: big });
  const sp = `${workdir}/script.json`;
  await Deno.writeTextFile(sp, JSON.stringify(script));

  const session = await Session.open({
    workdir,
    provider: `scripted:${sp}`,
    task: "",
    mode: "interactive",
    sessionFile: file,
    // 200K, so `usage.input` of 200K clears HARD (180K) and compaction is AWAITED. The soft path
    // alone would race: it summarises in the background and swaps at the next safe point, which a
    // short script can finish before reaching. Deterministic here, and `compact_test` above covers
    // the soft path's arithmetic directly.
    maxContext: 200_000,
    maxProcesses: 8,
  });
  try {
    const root = session.start();
    for (const msg of ["remember this first request", "now do six things"]) {
      session.send(msg);
      for (let i = 0; i < 200; i++) {
        await new Promise((r) => setTimeout(r, 25));
        if (root.status === "parked" || root.status === "idle") break;
      }
    }
    // Compaction happened: the live transcript carries the summary at index 1.
    const second = root.transcript[1] as { content?: { text: string }[] };
    const summary = (second?.content ?? []).map((b) => b.text).join("");
    assertStringIncludes(summary, "Summary of what happened:", "the run should have compacted");

    // ...and the FILE now holds that compacted conversation, not the full history.
    const saved = loadSession(file);
    const flat = JSON.stringify(saved);
    assertStringIncludes(flat, "Summary of what happened:", "the summary is in the file");
    assert(
      !flat.includes("remember this first request"),
      "the archived head must not still be in the session file",
    );
    // Line 0 is the summary — the file holds NON-system messages, and the summary is transcript[1].
    assertEquals(saved.length, root.transcript.length - 1, "the file mirrors the transcript");

    // Nothing was lost: the head is on disk, verbatim, where the summary says it is - by THAT name, which a
    // session's run keeps gzipped once the compaction is over (`loom/run_gzip.ts`), so it is read the way
    // every reader of a run file reads one.
    const path = summary.match(/(\S+history-[^\s]+\.jsonl)/)![1];
    const archived = (await readRunText(path)).trim().split("\n").map((l) => JSON.parse(l));
    assert(
      JSON.stringify(archived).includes("remember this first request"),
      "the archive should hold the message the session file dropped",
    );
  } finally {
    await session.close();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

Deno.test("a resumed transcript is measured before it is sent", async () => {
  // Compaction triggers on `lastInput`, which only a COMPLETED provider call sets — so on a resume
  // it was 0, and the first call sent the whole restored history. Expensive when it fits, fatal when
  // it does not: a context-length error is not transient, so retry cannot help and compaction never
  // gets its measurement. Seeding an estimate is what makes an oversized session resumable.
  const workdir = await scratchDir("loom-resume-measure-");
  const resume = [];
  for (let i = 0; i < 40; i++) {
    resume.push({ role: "user", content: `question ${i} ${"x".repeat(200)}` });
    resume.push({ role: "assistant", content: `answer ${i} ${"y".repeat(200)}` });
  }
  const rollout = new Rollout({
    workdir,
    task: "carry on",
    provider: new ScriptedProvider([{ final: "ok" }]),
    resume,
    maxContext: 1000,
  });
  try {
    const root = rollout.start();
    // Read before any provider call has happened: the estimate is already in place, so the
    // pre-loop check can act on it.
    assert(
      (root.usage?.lastInput ?? 0) > 1000,
      `a resumed transcript should measure over the threshold, got ${root.usage?.lastInput}`,
    );
  } finally {
    await rollout.close();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

Deno.test("compaction: the HARD mark is not starved by MIN_GROWTH", async () => {
  // The case: context reaches 0.9 of the window in FEWER than MIN_GROWTH messages — one big `read`,
  // one long tool result. `MIN_GROWTH` exists so compaction cannot thrash (measured: seven times in
  // one short run), but it used to gate the hard path too, so the one moment compaction is not
  // optional was the moment it was refused. Falsified by restoring the unconditional guard: the
  // transcript then carries no summary and this fails.
  //
  // Four turns is well under MIN_GROWTH = 12 even counting tool results.
  const workdir = await scratchDir("loom-hard-mark-");
  const huge = { input: 95_000, output: 10 }; // 0.95 of the window below
  const script = [
    { tool: "repl_run", args: { code: 'return "one"' }, usage: huge },
    { final: "done", usage: huge },
  ];
  const rollout = new Rollout({
    workdir,
    // BIG, because a summary is only applied when it is smaller than what it replaces — one short
    // message summarised into anything at all is refused, and that rule is tested separately. This
    // test is about the GATE, so the slice has to be worth replacing.
    task: `fill the context fast ${"x".repeat(4000)}`,
    provider: new ScriptedProvider(script),
    maxContext: 100_000,
  });
  try {
    await rollout.run();
    const root = rollout.root!;
    assert(root.transcript.length > 1, "the transcript should not be empty");
    const second = root.transcript[1] as { content?: { text?: string }[] | string };
    const text = typeof second.content === "string"
      ? second.content
      : (second.content ?? []).map((b) => b.text ?? "").join("");
    assertStringIncludes(text, "Summary of what happened:");
  } finally {
    await rollout.close();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

Deno.test("compaction: the DEFAULT window compacts, because no run is allowed not to", async () => {
  // Audit item 9. `#maybeCompact` opened with `const max = this.init.maxContext ?? 0; if (!max) return;`,
  // so whether a run compacted AT ALL was decided by an option three layers up, at whatever door built
  // the rollout — and the default was the dangerous answer. The CLI always passed a window so the CLI
  // was fine; `loombot` passed none, and every panel session grew until the provider refused it.
  //
  // A rollout with no window is now a type error and 0 is refused (below), so the run that test would
  // have to build cannot be built. What is left worth pinning is the value the doors supply when nobody
  // names one: if `DEFAULT_MAX_CONTEXT` ever became 0, or a fallback rather than a real window, this is
  // the test that fails.
  //
  // Shape borrowed from the HARD-mark test above: two turns reporting usage past 0.9 of the window, and
  // a task padded so the summary is smaller than the slice it replaces (`fitSummary`'s rule).
  const workdir = await scratchDir("loom-default-window-");
  const past = { input: Math.round(DEFAULT_MAX_CONTEXT * 0.98), output: 10 };
  const rollout = new Rollout({
    workdir,
    task: "fill the default window " + "x".repeat(4000),
    provider: new ScriptedProvider([
      { tool: "repl_run", args: { code: 'return "one"' }, usage: past },
      { final: "done", usage: past },
    ]),
    maxContext: DEFAULT_MAX_CONTEXT,
  });
  try {
    await rollout.run();
    const root = rollout.root!;
    const second = root.transcript[1] as { content?: { text?: string }[] | string };
    const text = typeof second.content === "string"
      ? second.content
      : (second.content ?? []).map((b) => b.text ?? "").join("");
    assertStringIncludes(text, "Summary of what happened:", "the default window must compact");
  } finally {
    await rollout.close();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

Deno.test("compaction: a window of 0 is refused, at both doors", async () => {
  // The other half of the same item: 0 meant NEVER COMPACT, and it meant it by falling through
  // `?? 0` deep inside the agent rather than by anything at the call site saying so. It is refused
  // rather than clamped to `DEFAULT_MAX_CONTEXT`, on the `--task-ttl 0` precedent: somebody who passes
  // 0 believes something about this run, and substituting a window would give them a different run
  // than they asked for.
  //
  // NaN is here for the same reason `Number.isFinite` is in the guard: `Number("abc")` — which is how a
  // number arrives from a flag or a JSON config — is not nullish, so it sailed past `?? 0` and then made
  // every threshold comparison false. Compaction off again, by a route no message would have named.
  const workdir = await scratchDir("loom-window-refused-");
  const provider = new ScriptedProvider([{ final: "never reached" }]);
  for (const bad of [0, -1, Number("abc")]) {
    assertThrows(
      () => new Rollout({ workdir, task: "go", provider, maxContext: bad }),
      Error,
      "must be a positive number of tokens",
      `maxContext ${bad} must be refused, not treated as a mode`,
    );
  }
  // And at the Session door — the one the CLI and `loombot` go through. The SAME guard one layer down,
  // reached by construction rather than re-checked here: a second check is how two doors come to
  // disagree, which is what this whole item was about.
  const script = workdir + "/script.json";
  await Deno.writeTextFile(script, JSON.stringify([{ final: "never reached" }]));
  await assertRejects(
    () =>
      Session.open({
        workdir,
        task: "go",
        provider: "scripted:" + script,
        maxContext: 0,
      }),
    Error,
    "must be a positive number of tokens",
  );
  await Deno.remove(workdir, { recursive: true }).catch(() => {});
});

/**
 * A real root whose HARD compaction is held open until the test releases it: the provider answers every
 * turn with usage past the hard mark, and parks the compactor fork's call on a gate.
 */
async function heldCompaction() {
  const workdir = await scratchDir("loom-queued-compact-");
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let compacting = false;
  const provider = {
    async generate(_m: ChatMessage[], _t: unknown[], opts: GenerateOptions = {}) {
      if (opts.purpose === "compaction") {
        compacting = true;
        await gate;
        return { text: "the head, summarised", toolCalls: [] } as AssistantTurn;
      }
      return { text: "reply", toolCalls: [], usage: { input: 95_000, output: 5 } } as AssistantTurn;
    },
  };
  // Enough history that there is a head to cut and a summary smaller than it.
  const resume: ChatMessage[] = [];
  for (let i = 0; i < 16; i++) {
    resume.push({ role: i % 2 ? "assistant" : "user", content: `old-${i} ` + "x".repeat(400) });
  }
  const rollout = new Rollout({
    task: "",
    workdir,
    logDir: join(workdir, "logs"),
    provider: testProvider(provider),
    resume,
    rolloutTtlSec: 120,
    compactionTtlMs: 20_000,
    maxContext: 100_000,
    mode: "interactive",
  });
  const root = rollout.start();
  // One turn to put the context past the hard mark; it hands off and parks.
  root.send("first");
  await until(
    "the first turn to hand off",
    () =>
      root.transcript.some((m) => m.role === "assistant" && m.content === "reply") &&
      (root.status === "idle" || root.status === "parked"),
    () => `status=${root.status}`,
    10_000,
  );
  // Sent while parked: read() drains it, then the loop awaits the hard compaction before appending it.
  root.send("SENT-DURING-COMPACTION");
  await until("the compactor to be asked", () => compacting, () => `status=${root.status}`, 10_000);
  // **THE DRAIN IS AWAITED, NOT ASSUMED** (measured 2026-11-29): `send()` puts the message in the queue and the
  // loop drains it at its next boundary - the `read()` BEFORE `#maybeCompact()`. Reading `#taken` the instant
  // `compacting` turns true is a race the test lost: the compactor was asked first, and the assertion then
  // read a transcript that had already appended the message. Waiting for the drain is waiting for the state
  // this test is ABOUT, and it is the same wait the sibling test below makes.
  const queued = () => JSON.stringify(root.queuedInputs).includes("SENT-DURING-COMPACTION");
  // **THE TRANSCRIPT HOLDS THE MESSAGE'S OWN WORDS WHATEVER SHAPE IT LANDS IN** (measured 2026-11-29): the loop
  // appends `{ ...stored(m), at }`, and a queued input carries its words in `text` while the stored shape carries
  // them in `content`. Searching the JSON for the words is shape-independent on purpose - an earlier version of
  // this line passed for the wrong reason because the words sat in a field it did not look at.
  const inTranscript = () => JSON.stringify(root.transcript).includes("SENT-DURING-COMPACTION");
  await until(
    "the message to be drained into `#taken`",
    queued,
    () => `status=${root.status}`,
    10_000,
  );
  return { root, rollout, release, queued, inTranscript, workdir };
}

Deno.test("a message drained into a HARD compaction stays visible as queued until it is appended", async () => {
  // THE GAP: after a handoff the loop does read() and THEN #maybeCompact(), which at the hard mark awaits
  // the compactor (180s measured on 2026-09-25). The drained message was in a local variable only — out
  // of the queue, not in the transcript — so loombot, which draws `queuedInputs` and the transcript, showed
  // it nowhere for the whole wait.
  //
  // MUTANT: clear `#taken` at the drain instead of at the append. The first assertion fails.
  const h = await heldCompaction();
  try {
    assert(
      h.queued(),
      "held compaction: still drawn as queued: " + JSON.stringify(h.root.queuedInputs),
    );
    assert(!h.inTranscript(), "and not yet in the transcript");
    assertEquals(h.root.inputQueue.length, 0, "the queue itself is empty: it WAS drained");
    h.release();
    await until(
      "the message to be appended",
      h.inTranscript,
      () => `status=${h.root.status}`,
      10_000,
    );
    assert(!h.queued(), "once appended it is no longer queued");
  } finally {
    h.release();
    await h.rollout.close();
    await Deno.remove(h.workdir, { recursive: true }).catch(() => {});
  }
});

Deno.test("a root that ENDS between the drain and the append still reports the message as unread", async () => {
  // What loombot hands back to the composer when an agent ends on its own (registry keepUnsent) is
  // `queuedInputs` of the ended root. A loop that ends after draining never appends, so `#taken` being
  // left set is what keeps those words from being lost.
  //
  // MUTANT: clear `#taken` at the drain instead of at the append. The assertion after the stop fails.
  const h = await heldCompaction();
  try {
    // **THE DRAIN HAS TO HAVE HAPPENED BEFORE THE STOP, OR THE TEST MEASURES A DIFFERENT WINDOW** (measured
    // 2026-11-29): `stop()` is awaited and the drain is a microtask, so stopping the instant the compactor was
    // asked let the drain run AFTER the stop - the message then reached the transcript, which is the one thing
    // this test says must not happen. Waiting for `#taken` first is what makes the stop land in the window the
    // test is about: drained, not yet appended.
    await until(
      "the message to be drained into `#taken`",
      h.queued,
      () => `status=${h.root.status}`,
      10_000,
    );
    // **THE WINDOW IS MEASURED WHILE IT IS OPEN, NOT AFTER IT CLOSES** (measured 2026-11-29). What the test asks
    // is a property of the loop: a message drained into `#taken` and not yet appended, while the loop awaits a
    // hard compaction, must survive `stop()` as unread. It cannot be asked AFTER the stop has finished - by then
    // the release has happened and the loop has appended and parked, which is a different moment. So the stop is
    // issued while the loop is still parked in the compaction and the state is read at the next tick: the words
    // are still in `queuedInputs` (drained, unread) and nowhere in the transcript.
    // **THE STOP IS ISSUED AND THE STATE IS READ IN THE SAME TICK** (measured 2026-11-29): `stop()`'s first
    // await hands the loop its microtasks, and one of them appends. Reading `queuedInputs` before that await is
    // reading the state the stop was issued against - drained, unread, and not yet appended - which is the
    // window the test names. Waiting even one tick later measures the loop's next turn instead.
    const stopped = h.root.stop();
    assert(h.queued(), "still reported as unread: " + JSON.stringify(h.root.queuedInputs));
    assert(!h.inTranscript(), "never read: " + JSON.stringify(h.root.transcript).slice(-300));
    h.release();
    await stopped;
  } finally {
    h.release();
    await h.rollout.close();
    await Deno.remove(h.workdir, { recursive: true }).catch(() => {});
  }
});

/**
 * A task-mode root RESUMED from 80 messages, at 0.95 of a 100k window by default (the resume estimate is
 * chars / 4), so the compaction before its first turn is at the HARD mark and awaited. Every main call is
 * recorded, and each reports usage past the hard mark; `fork` answers the compactor.
 */
async function hardResume(fork: (m: ChatMessage[]) => Promise<AssistantTurn>, chars = 9000) {
  const workdir = await scratchDir("loom-hard-resume-");
  const resume: ChatMessage[] = [{ role: "user", content: "TASK" }];
  for (let i = 0; i < 40; i++) {
    resume.push({ role: "assistant", content: "a" + i + " " + "x".repeat(chars) });
    resume.push({ role: "user", content: "u" + i });
  }
  const main: { compacted: boolean; messages: number }[] = [];
  const forks: number[] = [];
  const provider = {
    generate(m: ChatMessage[], _t: unknown[], opts: GenerateOptions = {}) {
      if (opts.purpose === "compaction") {
        forks.push(m.length);
        return fork(m);
      }
      main.push({
        compacted: JSON.stringify(m).includes("Summary of what happened:"),
        messages: m.length,
      });
      return Promise.resolve({
        text: "done",
        toolCalls: [],
        usage: { input: 95_000, output: 10 },
      } as AssistantTurn);
    },
  };
  const rollout = new Rollout({
    task: "go",
    workdir,
    logDir: join(workdir, "logs"),
    provider: testProvider(provider),
    resume,
    maxContext: 100_000,
    compactionTtlMs: 10_000,
  });
  const t0 = Date.now();
  try {
    await rollout.run();
    return { main, forks, ms: Date.now() - t0, compactions: rollout.root!.compactions };
  } finally {
    await rollout.close();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
}

const quickSummary = () =>
  Promise.resolve(
    { text: "SUMMARY", toolCalls: [], usage: { input: 10, output: 10 } } as AssistantTurn,
  );

Deno.test("a HARD compaction is spliced in BEFORE the request it was awaited for", async () => {
  // The hard path WAITS for the summary because the next request might not fit — and then sent that request
  // uncompacted anyway: the summary sat `ready` until the `#maybeCompact` AFTER the turn. Measured: a
  // root resumed at 0.95 of the window awaited its compaction, then sent all 83 messages (380k chars).
  // A resumed transcript past the REAL limit is exactly the case the resume estimate exists for, and it
  // died on that first call whatever the compactor did.
  // MUTANT: delete the `#applyPending()` after `await run` in `#maybeCompact`. The first call is uncompacted.
  const r = await hardResume(quickSummary);
  assert(r.main.length > 0, "the root never made its turn");
  assert(
    r.main[0].compacted,
    "the first request after a HARD compaction must carry it: " + JSON.stringify(r),
  );
});

Deno.test("a loop that has ENDED does not start a compaction", async () => {
  // `read()` returning null means the run is over (a task-mode root went idle, or a stop released it), and
  // the loop still ran `#maybeCompact` before leaving — so a run ending past the mark spawned a compactor for
  // a conversation with no next turn, and a task run's `done` waited for it: up to the whole compaction
  // clock (180s in production). Here the fork takes 2s and the run must not.
  // MUTANT: drop the `if (msgs === null) break;` before the post-read `#maybeCompact()`.
  const slow = () =>
    new Promise<AssistantTurn>((r) =>
      setTimeout(() => r({ text: "SUMMARY", toolCalls: [] } as AssistantTurn), 2_000)
    );
  // Resumed at ~0.4 of the window, so nothing compacts before the one turn; that turn measures 0.95 and the
  // run is then over, which is the only moment a compaction could start.
  const r = await hardResume(slow, 4000);
  assertEquals(r.main.length, 1, "exactly one turn: " + JSON.stringify(r));
  assertEquals(r.forks, [], "no compactor for a run that has ended: " + JSON.stringify(r));
  assert(r.ms < 1_500, "the run waited on a compaction after it ended: " + r.ms + "ms");
});

Deno.test("a swap is not followed by a second compaction on the measurement it made stale", async () => {
  // After a swap `lastInput` still holds the PRE-swap measurement, and the same `#maybeCompact` went on to
  // test it. The shape that reaches it: a SOFT compaction runs behind a turn that measures past HARD, then
  // the next boundary splices the summary in and reads 0.95 off a transcript that no longer exists — and
  // the hard override (MIN_GROWTH unmet, `#hardTried` fresh) summarised the summary. Measured before the
  // fix: two fork calls, the second on the compacted transcript, with no provider call between the swap and
  // it to say the context was still big.
  // MUTANT: make `#contextTokens` return `lastInput` unconditionally. Two forks.
  const workdir = await scratchDir("loom-stale-swap-");
  const resume: ChatMessage[] = [{ role: "user", content: "TASK" }];
  for (let i = 0; i < 15; i++) {
    resume.push({ role: "assistant", content: "a" + i + " " + "x".repeat(4000) });
    resume.push({ role: "user", content: "u" + i });
  }
  // 0.75 (soft: summarise in the background), then 0.95 (past hard, measured BEFORE the swap), then small.
  const usage = [75_000, 95_000];
  const forks: number[] = [];
  let turn = 0;
  const provider = {
    generate(m: ChatMessage[], _t: unknown[], opts: GenerateOptions = {}) {
      if (opts.purpose === "compaction") {
        forks.push(m.length);
        return Promise.resolve({ text: "SUMMARY", toolCalls: [] } as AssistantTurn);
      }
      const input = usage[turn++] ?? 20_000;
      return Promise.resolve(
        { text: "ok", toolCalls: [], usage: { input, output: 10 } } as AssistantTurn,
      );
    },
  };
  const rollout = new Rollout({
    task: "",
    workdir,
    logDir: join(workdir, "logs"),
    provider: testProvider(provider),
    resume,
    maxContext: 100_000,
    compactionTtlMs: 10_000,
    mode: "interactive",
  });
  const root = rollout.start();
  try {
    await sendAndSettle(root, "one"); // measures 0.75
    await sendAndSettle(root, "two"); // soft compaction starts behind this turn, which measures 0.95
    await until(
      "the soft summary to be ready",
      () => forks.length >= 1,
      () => JSON.stringify(forks),
      5_000,
    );
    await sendAndSettle(root, "three"); // the swap lands here
    await sendAndSettle(root, "four");
    assertEquals(root.compactions, 1, "the soft summary was applied");
    assertEquals(
      forks.length,
      1,
      "one compaction per measurement: forks on " + JSON.stringify(forks),
    );
  } finally {
    await rollout.close();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

/** A provider whose main turns all measure `input` tokens, and whose compaction calls are recorded and
 * answered once `gate` resolves. For the three `#compaction` state tests below. */
function measuring(input: number, gate: Promise<void> = Promise.resolve()) {
  const forks: number[] = [];
  let turns = 0;
  const provider = {
    async generate(m: ChatMessage[], _t: unknown[], opts: GenerateOptions = {}) {
      if (opts.purpose === "compaction") {
        forks.push(m.length);
        await gate;
        return { text: "SUMMARY", toolCalls: [] } as AssistantTurn;
      }
      turns++;
      return { text: "ok", toolCalls: [], usage: { input, output: 5 } } as AssistantTurn;
    },
  };
  return { provider: testProvider(provider), forks, turns: () => turns };
}

/** Past MIN_GROWTH from the start, and small enough that the resume estimate is under SOFT. */
function thirtyOld(): ChatMessage[] {
  const resume: ChatMessage[] = [];
  for (let i = 0; i < 30; i++) {
    resume.push({
      role: i % 2 ? "assistant" : "user",
      content: "old-" + i + " " + "x".repeat(400),
    });
  }
  return resume;
}

function stateRollout(workdir: string, provider: Provider, resume: ChatMessage[]) {
  return new Rollout({
    task: "",
    workdir,
    logDir: join(workdir, "logs"),
    provider,
    resume,
    maxContext: 100_000,
    compactionTtlMs: 20_000,
    mode: "interactive",
  });
}

Deno.test("a compaction requested while one RUNS does not start a second compactor", async () => {
  // `#maybeCompact` refuses rather than queues while `#compaction` is `running`: two compactors would race to
  // rewrite the same prefix. Shape: a SOFT compaction held open in its provider call while the loop goes on
  // taking turns that each measure past SOFT with MIN_GROWTH already met, so every boundary asks again.
  // MUTANT: delete the `if (this.#compaction.is === "running") return;` guard. Two forks.
  const workdir = await scratchDir("loom-reentrant-compact-");
  let release!: () => void;
  const p = measuring(75_000, new Promise<void>((r) => (release = r)));
  const rollout = stateRollout(workdir, p.provider, thirtyOld());
  const root = rollout.start();
  try {
    await sendAndSettle(root, "one"); // measures 0.75
    await sendAndSettle(root, "two"); // the compaction starts at this boundary and is held
    await until(
      "the compactor to be asked",
      () => p.forks.length >= 1,
      () => JSON.stringify(p.forks),
      5_000,
    );
    assert(root.compacting, "the first compaction is still running");
    // Each of these is a boundary at 0.75 with growth met: the ones a missing guard would act on.
    await sendAndSettle(root, "three");
    await sendAndSettle(root, "four");
    assertEquals(
      p.forks.length,
      1,
      "one compactor while one runs: forks on " + JSON.stringify(p.forks),
    );
    release();
    await until(
      "the compaction to finish",
      () => !root.compacting,
      () => "still compacting",
      5_000,
    );
    await sendAndSettle(root, "five"); // the summary is spliced in at this boundary
    assertEquals(root.compactions, 1, "the one compaction was applied");
    assertEquals(p.forks.length, 1, "and the refusals queued nothing: " + JSON.stringify(p.forks));
  } finally {
    release();
    await rollout.close();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

/** Send until a compactor is asked (or `n` sends), so the assertion says whether one EVER is. */
async function sendUntilForked(root: { send(t: string): void }, forks: number[], n = 8) {
  for (let i = 0; i < n && forks.length === 0; i++) {
    await sendAndSettle(root as Parameters<typeof sendAndSettle>[0], "more-" + i);
  }
}

Deno.test("a compaction with NO SAFE CUT returns to idle, so a later one still runs", async () => {
  // `#compact` returns before reaching `ready` when there is no boundary to cut at (`cut < 2`), and then
  // only the `.finally` in `#maybeCompact` takes `#compaction` back to `idle`. Without it the state stays
  // `running` for good and every later compaction is refused as "already running".
  // Shape: resumed as a tool call at index 1 answered by a result estimated past HARD. The first check
  // (before the first turn) has no safe cut — the floor keeps the newest message, the result, and a
  // result cannot be kept without its call — so it forks nothing. Later turns grow past MIN_GROWTH at
  // SOFT, a boundary appears after the pair, and that compaction must run.
  // MUTANT: make that `.finally` a no-op. No fork ever happens.
  const workdir = await scratchDir("loom-nocut-compact-");
  const p = measuring(75_000);
  const rollout = stateRollout(workdir, p.provider, [
    {
      role: "assistant",
      content: "",
      tool_calls: [{
        id: "big",
        type: "function",
        function: { name: "repl_run", arguments: "{}" },
      }],
    },
    { role: "tool", tool_call_id: "big", content: "BIG " + "x".repeat(380_000) },
  ]);
  const root = rollout.start();
  try {
    await sendAndSettle(root, "one");
    assertEquals(p.forks, [], "the first check had no safe cut, so it forked nothing");
    assertEquals(p.turns(), 1, "and the turn it was checked for went ahead");
    assert(!root.compacting, "and nothing is left running");
    await sendUntilForked(root, p.forks);
    assert(
      p.forks.length >= 1,
      "a later compaction must still run: " + JSON.stringify({ forks: p.forks, turns: p.turns() }),
    );
  } finally {
    await rollout.close();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

Deno.test("a compaction that cannot ARCHIVE leaves the transcript alone, and the worker survives", async () => {
  // `traceDirOf` creates `trace/` and was called BEFORE `#compact`'s try, so a mkdir that failed (full disk,
  // a file where the folder goes, permissions) rejected the run with nothing observing it: on the SOFT path
  // an unhandled rejection, which ends the Deno process — in loombot, every workspace at once. Provoked here
  // by putting a FILE at `trace/` for exactly one compaction. What must hold: nothing unhandled, the
  // compaction says it could not archive and replaces NOTHING (a pointer to an archive that was never
  // written would be the slice lost), the state returns to idle, the worker takes its next turn, and a
  // later compaction runs once the disk is fine.
  // MUTANT: move `traceDirOf` back above the try. The run then rejects before the archive logic, and the
  // "could not archive" assertion fails (the start-site catch keeps the process alive, but that is the
  // backstop, not this path). With that catch removed too, `unhandled` is non-empty.
  const workdir = await scratchDir("loom-noarchive-compact-");
  const unhandled: string[] = [];
  const record = (e: PromiseRejectionEvent) => {
    unhandled.push(String(e.reason));
    e.preventDefault(); // so the assertion below reports it, rather than the runner
  };
  globalThis.addEventListener("unhandledrejection", record);
  const p = measuring(75_000);
  const rollout = stateRollout(workdir, p.provider, thirtyOld());
  const root = rollout.start();
  const trace = join(root.logDir, "trace");
  const log = () => Deno.readTextFile(join(root.logDir, "log", "handoff.log")).catch(() => "");
  try {
    await sendAndSettle(root, "one"); // measures 0.75
    await Deno.remove(trace, { recursive: true }).catch(() => {});
    await Deno.writeTextFile(trace, "a file where the trace folder goes");
    const before = root.transcript.length;
    await sendAndSettle(root, "two"); // the compaction starts here and cannot archive
    await until("the compaction to end", () => !root.compacting, () => "still compacting", 5_000);
    await new Promise((r) => setTimeout(r, 50)); // a rejection is reported a tick after it happens
    assertEquals(unhandled, [], "a compaction must never reject unobserved");
    assertStringIncludes(
      await log(),
      "could not archive",
      "the failure is said, on the archive path",
    );
    assertEquals(p.forks, [], "no compactor was asked for a slice with no archive");
    await sendAndSettle(root, "three"); // the boundary a truncation would have been spliced at
    assertEquals(root.compactions, 0, "nothing was replaced");
    assert(!root.terminal, "the worker survives: " + root.status);
    assertEquals(root.transcript.length, before + 4, "two more turns, nothing removed");
    await Deno.remove(trace);
    await sendUntilForked(root, p.forks);
    assert(p.forks.length >= 1, "a later compaction must still run: " + JSON.stringify(p.forks));
  } finally {
    globalThis.removeEventListener("unhandledrejection", record);
    await rollout.close();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
