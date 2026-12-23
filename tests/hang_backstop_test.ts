/**
 * The two hangs that made a session unquittable, and the deadline that ends them.
 *
 * Both were found in a real session, not by inspection, and both had the same signature on screen: a
 * status row that looked alive while nothing was happening.
 *
 *   1. A provider call that wedges BEFORE the wire. The SDK's `requestTimeout` (then `STALL_MS`) could
 *      only cut off an attempt that started, so a stall in credential/region resolution or
 *      signing is invisible to it. Measured: 34 minutes of `thinking`, no outbound socket (the only
 *      TCP fd was loom's own bridge listener), not one CPU tick in 5 seconds. Ctrl-C reported success
 *      eight times because `interrupt()` only pulls the handle; the awaited promise never settled, so
 *      the loop's catch never ran and nothing recovered.
 *
 *   2. Quitting with a live shell worker. `end()` waited for the root to read `idle`, and `idle`
 *      requires every child to be idle or terminal — a tailer that never exits by design made that
 *      never true. Measured at 162 s, escapable only by pressing Ctrl-D twice.
 */
import { assert, assertEquals, assertMatch, assertStringIncludes } from "@std/assert";
import { DEFAULT_MAX_CONTEXT, Rollout } from "../loom/worker/rollout.ts";
import { Session } from "../loom/session.ts";
import { fromFileUrl, join } from "@std/path";
import { ScriptedProvider } from "../loom/providers/scripted.ts";
import { ContentRefusal } from "../loom/providers/rejection.ts";
import { DRAIN_GRACE_MS } from "../loom/worker/shell.ts";
import {
  ATTEMPTS,
  FIRST_EVENT_MS,
  MAX_DELAY_MS,
  SILENCE_MS,
  withTurnDeadline,
} from "../loom/providers/retry.ts";
import { OpenAIProvider } from "../loom/providers/openai.ts";

/** `BASE_MS` is private to retry.ts, so it is mirrored here rather than exported for a test — and if
 * the two ever disagree the assertion below gets LOOSER, never wrong, since a bigger real ladder only
 * strengthens the inequality being pinned. */
const BASE_MS_FOR_TEST = 500;
import type { AssistantTurn, ChatMessage, GenerateOptions } from "../loom/providers/types.ts";
import { TEST_LIMITS, testProvider, ttlFloor } from "./rollout_fixtures.ts";
import { fileUnder, happensWithin, until } from "./poll.ts";
import { quitGraceMs } from "../loom/session.ts";
import { spawnAcp } from "../loom/acp/client.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/**
 * The checkout this file lives in — from THIS FILE's url, and never from `Deno.cwd()`.
 *
 * Three children below are modules in this checkout, and `Deno.cwd()` is a PROCESS global: `deno test
 * --parallel` runs every file of the suite in ONE process, so a neighbouring file's `Deno.chdir()`
 * moves it (`tests/search_test.ts` and `tests/loombot_loom_args_test.ts` both chdir). Measured
 * 2026-10-17 in `tests/session_save_durable_test.ts`, the same bug: the child dies `Module not found
 * file://…/loom/main.ts` against the neighbour's temporary directory.
 */
const REPO = fromFileUrl(new URL("../", import.meta.url));

/** A provider that never answers — the wedge, without needing a real endpoint. */
class WedgedProvider {
  readonly attachmentLimits = TEST_LIMITS;
  calls = 0;
  aborts = 0;
  generate(_m: ChatMessage[], _t: unknown[], opts: GenerateOptions = {}): Promise<AssistantTurn> {
    this.calls++;
    return new Promise<AssistantTurn>((_, reject) => {
      // A real SDK rejects on abort; mirroring that is what makes the cancellation assertion honest.
      opts.signal?.addEventListener("abort", () => {
        this.aborts++;
        reject(new DOMException("aborted", "AbortError"));
      });
    });
  }
}

Deno.test("withTurnDeadline: a call that never answers is abandoned, not awaited forever", async () => {
  const p = new WedgedProvider();
  const err = await withTurnDeadline(
    (signal) => p.generate([], [], { signal }),
    { ms: 60, label: "the model", retries: 0 },
  ).then(() => null, (e: Error) => e);
  assert(err, "the deadline must fire");
  assertStringIncludes(err.message, "did not respond within");
  // The wedged request is CANCELLED, not left running detached: otherwise it keeps its socket and
  // retry budget while loom has moved on, and two calls end up in flight for one turn.
  //
  // `retries: 0` so this stays a test of ONE attempt's cancellation. The retry has its own tests
  // below, which assert both attempts are cancelled — pinning that here as well would mean two tests
  // failing for one cause, and this one is about the abort, not the count.
  assertEquals(p.aborts, 1, "the underlying call must be aborted when the deadline fires");
  assertEquals(p.calls, 1);
});

/**
 * THE STALL BOUNDS, pinned to the measurements they are argued from (`retry.ts`, 2026-09-25, Opus 5 on
 * Bedrock via `ConverseStream`, with the request fields `bedrock.ts` sends). A prose justification nothing
 * checks is how this file's previous arithmetic went wrong twice, so the margins are assertions.
 */
Deno.test("FIRST_EVENT_MS and SILENCE_MS keep real headroom over what was measured", () => {
  // The slowest first event measured: an 893k-token context sent cold (no cache), 42.3 s of prefill.
  const SLOWEST_FIRST_EVENT_MS = 42_279;
  // The longest gap between events measured with loom's request fields: a summarised 5k-token think.
  const LONGEST_GAP_MS = 5_819;
  assert(
    FIRST_EVENT_MS >= 2 * SLOWEST_FIRST_EVENT_MS,
    `the first-event bound (${FIRST_EVENT_MS}ms) must sit well past the slowest measured start`,
  );
  // The first-event clock also contains the SDK's own pre-response retries: a throttled start rides the
  // ladder INSIDE this bound, so prefill plus the ladder must still fit. Computed, not quoted.
  let ladderMs = 0;
  for (let i = 0; i < ATTEMPTS - 1; i++) {
    ladderMs += Math.min(BASE_MS_FOR_TEST * 2 ** i, MAX_DELAY_MS);
  }
  assert(
    FIRST_EVENT_MS > SLOWEST_FIRST_EVENT_MS + ladderMs,
    `the slowest start (${SLOWEST_FIRST_EVENT_MS}ms) plus the ${ladderMs}ms retry ladder must fit`,
  );
  assert(
    SILENCE_MS >= 3 * LONGEST_GAP_MS,
    `the silence bound (${SILENCE_MS}ms) must sit well past the longest measured gap`,
  );
  // And it is a SILENCE bound, not a total: shorter than the first-event bound, or the watchdog's reset
  // on every event would buy nothing a single total-time clock did not.
  assert(SILENCE_MS < FIRST_EVENT_MS);
});

/**
 * THE RETRY, asserted by COUNT and not by outcome.
 *
 * The outcome of a wedged call is identical with one retry and with none — the same rejection, the same
 * message — so a test that only checks the rejection passes against code that never retried. Both
 * mutants would survive. Every test below therefore asserts `p.calls`, the number of times the
 * provider was actually entered, which is the only observable that distinguishes the two versions.
 */
Deno.test("withTurnDeadline: a fired deadline is retried EXACTLY four times, then gives up", async () => {
  const p = new WedgedProvider();
  const err = await withTurnDeadline((signal) => p.generate([], [], { signal }), {
    ms: 60,
    label: "the model",
  }).then(() => null, (e: Error) => e);
  // FIVE calls: the original and four retries — `TURN_RETRIES` became 2 on 2026-09-22 (Xiaohu: "the
  // stall, fix now, two retries is good"), because a retry now drops the provider's client and so
  // re-resolves credentials instead of re-awaiting the same wedged resolution, and 4 on 2026-12-17, when
  // the same rounds began to carry throttles too. 1 means the retry is missing; 6+ means it is a loop,
  // which would multiply an unattended run's wedge by however many attempts instead of bounding it at five.
  assertEquals(p.calls, 5, "exactly four retries — the original attempt plus four more");
  // Each attempt gets a FRESH controller and each is cancelled, so nothing is left in flight: a retry
  // that reused the aborted signal would show 5 calls and fewer aborts, and its later requests would
  // never have reached the wire.
  assertEquals(p.aborts, 5, "every attempt is cancelled, so none is left running detached");
  assert(err, "after the retry also stalls, the deadline must still be reported");
  assertStringIncludes(err.message, "did not respond within");
  assertStringIncludes(err.message, 'Say "continue" to retry it.');
});

Deno.test("withTurnDeadline: the retry gets a FRESH signal, so it can actually succeed", async () => {
  // The trap this exists for: reusing the first attempt's controller means the retry is handed an
  // ALREADY-ABORTED signal, fails instantly, and the "retry" is pure cost. Asserted by making attempt
  // 2 answer — it can only answer if its signal is live.
  let calls = 0;
  const abortedAtEntry: boolean[] = [];
  const turn = await withTurnDeadline((signal) => {
    abortedAtEntry.push(signal.aborted);
    if (++calls === 1) return new Promise<AssistantTurn>(() => {}); // wedge, no abort handler at all
    return Promise.resolve({ text: "recovered", toolCalls: [] });
  }, { ms: 60, label: "the model" });
  assertEquals(calls, 2, "the second attempt must happen");
  assertEquals(abortedAtEntry, [false, false], "neither attempt may start on an aborted signal");
  // THE POINT: the wedge is recovered from automatically. Before this, a task-mode root FAILED here.
  assertEquals(turn.text, "recovered");
});

Deno.test("withTurnDeadline: each retry is ANNOUNCED on stderr, dim, once", async () => {
  // A silent retry that doubles the wait is worse than the bug: on screen it is indistinguishable from
  // the unkillable hang all of this replaced. stderr, not the Activity stream, for `backoffMs`'s
  // reasons — a provider is built before any Rollout exists and this must be visible in gym runs.
  const lines: string[] = [];
  const real = console.error;
  console.error = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
  try {
    const p = new WedgedProvider();
    await withTurnDeadline((signal) => p.generate([], [], { signal }), {
      ms: 60,
      label: "the model",
    })
      .catch(() => {});
    assertEquals(p.calls, 5, "precondition: every retry happened, or this asserts nothing");
  } finally {
    console.error = real;
  }
  assertEquals(lines.length, 4, `one notice per retry, got: ${JSON.stringify(lines)}`);
  assertStringIncludes(lines[0], "the model");
  assertStringIncludes(lines[0], "60ms"); // the bound that fired, readable at test scale — not "0s"
  // The NUMBERING, pinned: the notice announces the attempt about to start, out of the total. The loop
  // variable is 0-based and the total is `retries + 1`, so both are adjusted at the call site — an
  // off-by-one here would print "attempt 1/1" while a second request was in flight, which is a notice
  // that actively misinforms rather than merely being terse.
  assertStringIncludes(lines[0], "attempt 2/5");
  assertStringIncludes(lines[3], "attempt 5/5");
  assertStringIncludes(lines[0], "\x1b[2m"); // grey: machinery, not an error
});

Deno.test("withTurnDeadline: retries:0 opts out, and still reports the deadline", async () => {
  // The seam `mcp.ts` and the summariser use. Asserted by count, because the message is the same
  // either way — which is exactly why the count is the only honest assertion here.
  const p = new WedgedProvider();
  const err = await withTurnDeadline((signal) => p.generate([], [], { signal }), {
    ms: 60,
    label: 'mcp server "x"',
    retries: 0,
  }).then(() => null, (e: Error) => e);
  assertEquals(p.calls, 1, "retries:0 means ONE attempt");
  assertStringIncludes(err!.message, 'mcp server "x" did not respond within 60ms');
});

/**
 * AN INTERRUPT IS NEVER RETRIED — the property most easily lost by widening the catch.
 *
 * Ctrl-C is a DECISION, not a failure. Retrying it would mean pressing Ctrl-C starts a NEW provider
 * call, i.e. the interrupt makes the thing you are trying to stop happen again — and it would be
 * invisible in the outcome, since the second attempt is aborted by the same signal and rejects with
 * the same error. Only the call count can see it, in both orderings.
 */
Deno.test("withTurnDeadline: a user interrupt is NOT retried, and lands AT ONCE", async () => {
  const p = new WedgedProvider();
  const outer = new AbortController();
  const t0 = Date.now();
  const pending = withTurnDeadline((signal) => p.generate([], [], { signal }), {
    ms: 10_000, // far away: only the abort can end this, so a retry could only come from the abort
    signal: outer.signal,
    label: "the model",
  }).then(() => null, (e: Error) => e);
  await new Promise((r) => setTimeout(r, 10));
  outer.abort(new DOMException("interrupted by the user", "AbortError"));
  const err = await pending;
  const ms = Date.now() - t0;
  assertEquals(p.calls, 1, "an interrupt must not start a second provider call");
  assert(err instanceof DOMException, `the abort must propagate unwrapped, got ${err}`);
  assertEquals(err.name, "AbortError");
  // PROMPTLY — the assertion that makes this a test of the RELAY and not just of the error type.
  //
  // Added because a mutant survived without it: sharing one controller across attempts instead of
  // relaying `opts.signal` leaves the caller's abort unable to reach the request, so the call sat until
  // the 10s deadline fired and only THEN noticed the signal was aborted. Every other assertion here
  // passed — same DOMException, same call count — and the only symptom was the test taking 10s.
  //
  // That is Ctrl-C not working: the user presses it and the turn keeps running for the rest of the
  // deadline. On the real default (`FIRST_EVENT_MS`, 120s) that is three minutes of an interrupt being ignored.
  assert(
    ms < 1_000,
    `the interrupt took ${ms}ms to land — the caller's signal is not reaching the call`,
  );
});

Deno.test("withTurnDeadline: an already-aborted caller signal starts nothing more", async () => {
  const p = new WedgedProvider();
  const outer = new AbortController();
  outer.abort(new DOMException("interrupted by the user", "AbortError"));
  const err = await withTurnDeadline((signal) => p.generate([], [], { signal }), {
    ms: 60,
    signal: outer.signal,
    label: "the model",
  }).then(() => null, (e: Error) => e);
  assertEquals(p.calls, 1, "already interrupted: no retry");
  assert(err instanceof DOMException, `expected the abort, got ${err}`);
});

Deno.test("withTurnDeadline: a non-deadline provider error is not retried either", async () => {
  // Only OUR fired deadline is retryable. A 4xx or a bad credential fails identically next time, and
  // the SDK has already spent its own ten attempts on anything transient before we ever see it.
  let calls = 0;
  const err = await withTurnDeadline(() => {
    calls++;
    return Promise.reject(new Error("ValidationException: bad request"));
  }, { ms: 10_000, label: "the model" }).then(() => null, (e: Error) => e);
  assertEquals(calls, 1, "a real provider error must reach the caller on the first failure");
  assertStringIncludes(err!.message, "ValidationException");
});

Deno.test("withTurnDeadline: a healthy call is untouched and its timer does not outlive it", async () => {
  const turn = await withTurnDeadline(() => Promise.resolve({ text: "ok", toolCalls: [] }), {
    ms: 50,
  });
  assertEquals(turn.text, "ok");
  // A pending timer keeps the process alive; Deno's op sanitiser fails this test if one leaks.
  await new Promise((r) => setTimeout(r, 80));
});

Deno.test("withTurnDeadline: the caller's own interrupt still reaches the request", async () => {
  const p = new WedgedProvider();
  const outer = new AbortController();
  const pending = withTurnDeadline((signal) => p.generate([], [], { signal }), {
    ms: 10_000,
    signal: outer.signal,
  }).then(() => null, (e: Error) => e);
  outer.abort(new DOMException("interrupted by the user", "AbortError"));
  const err = await pending;
  assert(err instanceof DOMException, `expected the abort to propagate, got ${err}`);
  assertEquals(p.aborts, 1);
});

/**
 * The deadline reaches the AGENT LOOP, and each mode does what it documents.
 *
 * A TASK root fails (a gym scores the non-zero exit); an interactive root parks, because failing
 * there would make a hiccup unrecoverable — the next thing typed would be refused with "w-1 (root) is
 * failed". Both are asserted, because the hang this replaces produced NEITHER: the promise never
 * settled, so the catch never ran and no mode did anything at all.
 */
for (const mode of ["task", "interactive"] as const) {
  Deno.test(`a wedged provider is abandoned and reported (${mode} mode)`, async () => {
    const p = new WedgedProvider();
    const rollout = new Rollout({
      maxContext: DEFAULT_MAX_CONTEXT,
      task: "probe",
      workdir: await scratchDir("loom-hang-"),
      provider: p as unknown as ScriptedProvider,
      rolloutTtlSec: ttlFloor(30),
      firstEventMs: 150,
      mode,
    });
    const root = rollout.start();
    if (mode === "interactive") root.send("go");
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline && !root.lastHandoff) await new Promise((r) => setTimeout(r, 20));
    const text = JSON.stringify(root.lastHandoff ?? {});
    // The message names the deadline, so the user learns what happened rather than seeing "aborted".
    assertStringIncludes(text, "did not respond within");
    // This is also the pin on `fatalOnProviderError`: it is the field `agent.ts` reads here, derived
    // from the mode beside `endOnIdle` rather than borrowed from it.
    assertEquals(
      root.terminal,
      mode === "task",
      mode === "interactive"
        ? "an interactive root must park: saying 'continue' retries the same transcript"
        : "a TASK root must fail, so a harness sees a non-zero exit",
    );
    // THE RETRY REACHES THE REAL LOOP, and only once PER TURN — asserted here and not only at the unit
    // level, because `AgentWorker` builds its own `AbortController` per turn and passes it as `signal`.
    // If that interacted badly with the retry (a stale signal, or the loop's own abort counting as a
    // caller interrupt) the retry would silently vanish or double, and the handoff text above would be
    // identical either way.
    //
    // TURNS x 5, and the turn count differs by mode — measured, not assumed. Task mode attempts the task
    // turn and then FAILS, so 1 x 5 = 5. Interactive attempts the task turn, parks, and attempts the
    // "go" send too, so 2 x 5 = 10. The factor of five is the claim (`TURN_RETRIES` = 4, so five
    // attempts per turn); the multiplicand is just how many turns each mode gets to, and writing 3 for
    // both is how this assertion would have passed vacuously in one mode while hiding a doubled retry
    // in the other.
    const turnsAttempted = mode === "interactive" ? 2 : 1;
    assertEquals(
      p.calls,
      turnsAttempted * 5,
      "each wedged turn is retried exactly four times through withTurnDeadline",
    );
    await rollout.close();
  });
}

Deno.test("every provider turn's latency is logged, which is what makes a stall bound derivable", async () => {
  // The gap this closes: NOTHING recorded per-turn model latency. `handoff.log` lines have no
  // timestamps, `conversation.jsonl` carries no timing field (its `elapsed_ms` values are repl
  // execution times), `thinkingSec` is never persisted, and `meta.json`'s `usage.llmMs` is a per-worker
  // TOTAL — a mean, which cannot show the tail a deadline is a statement about.
  const workdir = await scratchDir("loom-latency-");
  const logDir = join(workdir, "logs");
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "probe",
    workdir,
    logDir,
    // Two tool turns and a final: three provider calls, so the count is a real assertion and not
    // satisfied by a single line.
    provider: new ScriptedProvider([
      { tool: "repl_run", args: { code: "return 1", name: "a", create: true } },
      {
        tool: "repl_run",
        args: { code: "return 2", name: "a" },
        usage: { input: 7, output: 11, cacheRead: 900, cacheWrite: 93 },
      },
      {
        final: "done",
        usage: { input: 5, output: 2, cacheRead: 1000, cacheWrite: 40, cacheWrite1h: 30 },
      },
    ]),
    rolloutTtlSec: 30,
  });
  try {
    await rollout.run();
    const log = await Deno.readTextFile(join(logDir, "root", "log", "handoff.log"));
    // The 1-hour part of a write, when there was one (cache_points.ts cacheTtls): how a stride write
    // under 1h shows in the log. MUTANT: drop the "of which 1h" clause in agent.ts — this fails.
    assertMatch(
      log,
      /turn 3: model \d+ms, context 1045 tokens \(cache read 1000, write 40 of which 1h 30, uncached 5; out 2\)/,
    );
    // The SPLIT, on the turn that reported usage: the sum alone cannot say whether a turn read its prefix
    // or re-wrote it, which is the whole of a prompt-cache question. Nothing when the provider reported
    // nothing (the scripted turns without usage), so an unreported turn is not logged as a cold one.
    assertMatch(
      log,
      /turn 2: model \d+ms, context 1000 tokens \(cache read 900, write 93, uncached 7; out 11\)/,
    );
    // No split on a turn that reported nothing — the line goes straight from "tokens" to the provider suffix
    // (" on <spec>", added when a sub-agent could run on its own provider) or to the end of the line.
    assertMatch(
      log,
      /turn 1: model \d+ms, context \d+ tokens( on [^\n(][^\n]*| on \(the root's provider\))?\n/,
    );
    const turns = [...log.matchAll(/\[loom\] turn (\d+): model (\d+)ms, context (\d+) tokens/g)];
    // ONE LINE PER TURN, numbered from 1 — the count and the numbering are what a later analysis reads,
    // so a log that dropped or duplicated lines would silently skew any distribution derived from it.
    assertEquals(turns.length, 3, `expected one line per provider turn, got ${turns.length}`);
    assertEquals(turns.map((m) => m[1]), ["1", "2", "3"]);
    // Parseable as a NUMBER, which is the entire point: `grep -o` then arithmetic. A scripted provider
    // answers in ~0ms, so the honest assertion is >= 0 — that this is milliseconds of provider time and
    // not a formatted duration or a placeholder.
    for (const m of turns) assert(Number(m[2]) >= 0, `unparseable latency: ${m[0]}`);
    assertEquals(
      rollout.root!.usage!.turns,
      3,
      "and it agrees with the counter meta.json persists",
    );
  } finally {
    await rollout.close();
  }
});

/**
 * Ctrl-D, driven through the REAL quit path — `Session.end()` then `Session.close()`.
 *
 * An earlier version of this test hand-rolled the quit (`root.endOnIdle = true` and the predicate
 * inline). It passed, and it was worthless: mutation testing reverted `session.busy` and `end()` to
 * the versions that hung and the test did not notice, because it had RE-IMPLEMENTED the thing it was
 * meant to be checking. Anything that asserts on quitting has to call `end()`.
 */
Deno.test("Ctrl-D with a live shell worker quits promptly and leaves nothing behind", async () => {
  const workdir = await scratchDir("loom-quit-");
  const script = join(workdir, "script.json");
  await Deno.writeTextFile(
    script,
    JSON.stringify([
      {
        tool: "repl_run",
        args: {
          name: "w",
          create: true,
          code: "await startWorker.shell('tailer', 'while true; do sleep 5; done'); return 'up';",
        },
      },
      { final: "worker up" },
    ]),
  );
  const session = await Session.open({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "probe",
    workdir,
    provider: `scripted:${script}`,
    mode: "interactive",
    rolloutTtlSec: 60,
    replWaitMs: 300,
  });
  const root = session.start();
  root.send("go");

  // Wait for the tailer — a worker that never exits on its own, which is the whole point.
  const upBy = Date.now() + 20_000;
  let worker;
  while (Date.now() < upBy) {
    worker = [...session.rollout.workers.values()].find((w) => w.kind === "shell" && !w.terminal);
    if (worker?.pid) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert(worker?.pid, "the shell worker must be up, or the assertions below prove nothing");
  const pid = worker.pid;

  // WAIT FOR THE TURN, then assert — the worker is spawned from inside a `repl_run`, so at the instant
  // it appears the exec that created it is still running and `busy` is legitimately true. Measured:
  // `{ms: 0, busy: true, status: "running"}` at first sight of the worker, settling false 26 ms later.
  //
  // The original version asserted immediately and passed only by winning that race, which is exactly
  // how it failed once in a loaded parallel suite and then "could not be reproduced" — a flake that is
  // really a missing precondition. The claim under test is that a live worker does not make a FINISHED
  // turn look busy, so the test has to establish that the turn finished instead of hoping it did.
  const idleBy = Date.now() + 10_000;
  while (Date.now() < idleBy && session.busy) await new Promise((r) => setTimeout(r, 10));
  assertEquals(session.busy, false, "a live worker is not a turn in flight");

  const t0 = Date.now();
  await session.end();
  await session.close();
  const quitMs = Date.now() - t0;
  assert(quitMs < 5_000, `quitting waited ${quitMs}ms on a worker that never exits`);

  // Graceful release: the process is GONE, not merely forgotten. Measured before this fix as three
  // survivors (a `sh -c` and both its children) outliving the run. POLLED, because a SIGKILLed child is
  // reaped asynchronously — the old fixed 300ms was both slower than the reap and no guarantee of it.
  const gone = () => {
    try {
      Deno.kill(pid, "SIGCONT" as Deno.Signal);
      return false;
    } catch {
      return true;
    }
  };
  await until(
    `shell worker pid ${pid} to be gone after the quit`,
    gone,
    () => `pid ${pid} is still signallable, so the quit left it running`,
    5_000,
  );
});

Deno.test("a wedged compactor is bounded by its clock, and the session survives it", async () => {
  // Compaction is a FORKED SUB-AGENT now, so the wedge moved: it is no longer one unbounded
  // `generate` in the parent but a whole child that may never report. The bound moved with it — the
  // child's `ttlSec` is half the turn stall, the same budget the direct call had, so there is still
  // ONE number and the parent still cannot stall longer than it used to.
  //
  // What makes bounding it SAFE is unchanged and is the load-bearing half of this test: the archive is
  // written to disk BEFORE the compactor is spawned, so an expired clock costs the summary prose and
  // nothing else. Not just "it was bounded", but "it was bounded and the conversation is still usable".
  const workdir = await scratchDir("loom-wedged-compactor-");
  const big = { input: 200_000, output: 10 };
  const script: unknown[] = [{ final: "first answer", usage: { input: 10, output: 1 } }];
  // Twenty steps, not six: MIN_GROWTH is 12 messages past the last compaction, and with six the
  // compactor never ran at all — an earlier version of this test passed its "it was bounded"
  // assertion while never exercising the thing it names.
  for (let i = 0; i < 20; i++) {
    script.push({ tool: "repl_run", args: { code: `return "step ${i}"` }, usage: big });
  }
  script.push({ final: "second answer", usage: big });

  // Ordinary turns are answered by the script; only the COMPACTOR hangs. They are told apart by
  // `purpose`, which is how `ScriptedProvider` itself now does it: a fork sends the parent's exact tool
  // schemas (the prefix cache matches only if it does), so "the call with no tools" no longer names it.
  const inner = new ScriptedProvider(script as never);
  let compactorCalls = 0;
  const wedging = {
    generate(messages: ChatMessage[], tools: unknown[], opts: GenerateOptions = {}) {
      if (opts.purpose === "compaction") {
        compactorCalls++;
        // Never settles on its own — exactly the shape that hung. Only a clock can end this.
        return new Promise<AssistantTurn>((_res, rej) => {
          opts.signal?.addEventListener("abort", () => rej(new Error("aborted")), { once: true });
        });
      }
      return inner.generate(messages, tools as never, opts);
    },
  };

  const logDir = join(workdir, "logs");
  const rollout = new Rollout({
    task: "",
    workdir,
    logDir,
    provider: testProvider(wedging),
    rolloutTtlSec: ttlFloor(30),
    // The compactor's clock, shortened: a real bound, no wall-clock cost to the suite.
    compactionTtlMs: 400,
    // HARD (0.9), not SOFT (0.7), and the distinction is the whole test: at the soft mark the
    // compaction runs in the BACKGROUND (`if (hard) await run`), so a hung one blocks
    // nothing and the session would have survived anyway. At the hard mark the loop AWAITS it, which is
    // where a missing bound wedges the run.
    maxContext: 210_000,
    mode: "interactive",
  });
  try {
    const root = rollout.start();
    for (const msg of ["remember this first request", "now do twenty things"]) {
      root.send(msg);
      for (let i = 0; i < 600; i++) {
        await new Promise((r) => setTimeout(r, 25));
        if (root.status === "parked" || root.status === "idle") break;
      }
    }
    assert(compactorCalls > 0, "the compactor never ran, so this test proves nothing");
    // THE POINT: still alive and answering after the compactor was abandoned.
    assert(
      root.status === "parked" || root.status === "idle",
      `the wedged compactor took the session with it: ${root.status}`,
    );
    // The compactor was abandoned and compaction degraded rather than failing the run. Asserted from
    // the agent's own log, because that is where the degradation is recorded — the transcript is not
    // rewritten at all here, and asserting on it would be asserting the wrong thing: with a slice this
    // small the summary is DISCARDED for being larger than what it replaces, which is correct and
    // independent of the clock.
    const log = await Deno.readTextFile(join(logDir, "root", "log", "handoff.log"));
    assertStringIncludes(log, "compaction 1 failed");
    assertStringIncludes(log, "truncating instead");
    // NAMING WHAT IT DID INSTEAD, which is the loud failure the design asks for: a silent truncation
    // would be the hidden second mode this whole feature exists to remove.
    assertStringIncludes(log, "without an accepted summary");
    // ONE COMPACTOR PER ATTEMPTED COMPACTION. The old assertion was a call COUNT, pinning
    // `retries: 0` on the direct call; the fork's equivalent is that a failed attempt is not silently
    // re-spawned — the informed retry happens INSIDE one compactor, under one clock, so the parent
    // stalls once. Counted from the log rather than hard-coded: how many times compaction fires depends
    // on MIN_GROWTH and the thresholds, and a fixture re-tuned for an unrelated reason must not turn
    // this into a false failure. What is being asserted is the RATIO.
    const attempted = [...log.matchAll(/\[loom\] compaction \d+ failed/g)].length;
    const forks = [...rollout.workers.values()].filter((w) => w.name.startsWith("compact-")).length;
    assertEquals(forks, attempted, `${forks} compactors for ${attempted} attempt(s)`);
    // And the ARCHIVE IS ON DISK — written before the compactor was spawned, which is what makes the
    // degradation lossless. The summary says "the messages are in the file above"; this is the file.
    const archive = join(logDir, "root", "trace", "history-1.jsonl");
    assert((await Deno.stat(archive)).size > 0, `the archive is empty or missing: ${archive}`);
    // THE CLOCK is what ended it, and the wake-up does NOT come from the `stop()` handoff — measured
    // while building this. `stop()` emits a handoff only when the worker has a PARENT (worker.ts), which
    // is the case that fix was written for; a compactor is harness-owned and parentless, so the
    // compaction waits on `done`, which `#settle` resolves on every ending including an expiry.
    const fork = [...rollout.workers.values()].find((w) => w.name.startsWith("compact-"))!;
    assert(fork.terminal, `the expired compactor is still live: ${fork.status}`);
    // And whatever the fork DID say went to the harness, not into the conversation: a parentless worker
    // has no queue to push to, so the agent never sees a handoff message from its own compactor. If it
    // did, compaction would cost the context it exists to reclaim.
    assertEquals(
      JSON.stringify(root.transcript).includes("[agent:"),
      false,
      "a compactor handoff reached the agent transcript",
    );
  } finally {
    await rollout.close();
  }
});

Deno.test("stop(): a wedged provider call is ABORTED, so teardown does not wait out the deadline", async () => {
  // This is the mechanism behind a TWELVE MINUTE quit, measured from a real session's own files:
  // `handoff.log` last written 17:49:19, traces at 18:01:20. Two defects compounded, and this pins the
  // one that made teardown unable to help itself: `stop()` never cancelled the in-flight provider call.
  // `#wake` releases a blocked `read()` — a PARKED worker — and a thinking one is not parked, so
  // measured before the fix, `stop()` on a `thinking` root returned in 0ms and left the call running.
  // The process then lived until `TURN_STALL_MS` fired on a turn nobody was reading — 600s when this was
  // measured, 180s since 2026-09-17.
  //
  // The provider never settles and never rejects, so ONLY an abort can end it. `firstEventMs` is left at
  // its default deliberately: if `cancelInFlight` were removed, the abort would never arrive and this test
  // would hang for the real `FIRST_EVENT_MS` (120s) rather than failing fast — which is what makes the
  // mutant impossible to miss.
  const workdir = await scratchDir("loom-stop-wedged-");
  let calls = 0;
  let aborted: string | undefined;
  const wedged = {
    generate(_m: ChatMessage[], _t: unknown[], opts: GenerateOptions = {}) {
      calls++;
      return new Promise<never>((_res, rej) => {
        // The abort is observed HERE, through the signal the provider is handed — which is the contract
        // `cancelInFlight` relies on. Asserting only "stop() was fast" would pass against a version that
        // abandoned the call while leaving it running, which is the leak, not the fix.
        opts.signal?.addEventListener("abort", () => {
          aborted = (opts.signal?.reason as Error | undefined)?.message ?? "aborted";
          rej(opts.signal?.reason);
        });
      });
    },
  };
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "",
    workdir,
    logDir: join(workdir, "logs"),
    provider: testProvider(wedged),
    rolloutTtlSec: 60,
    mode: "interactive",
  });
  try {
    const root = rollout.start();
    root.send("go");
    // WAIT for the call to be in flight, or this proves nothing: `stop()` on an idle root was never the
    // slow path. The same missing-precondition trap the shell-worker test above documents.
    const by = Date.now() + 10_000;
    while (Date.now() < by && !(calls > 0 && root.thinking)) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert(calls > 0, "the provider was never called, so nothing was wedged");
    assertEquals(root.thinking, true, "the call must be in flight for this test to mean anything");

    const t0 = Date.now();
    await root.stop();
    const ms = Date.now() - t0;
    // The ABORT REACHED THE PROVIDER — the property, not just the timing.
    assertEquals(aborted, "worker stopped", "stop() must abort the in-flight call, not orphan it");
    // Generous against the real `FIRST_EVENT_MS` (120s) it replaces, so tuning does not break this.
    assert(ms < 30_000, `stop() took ${ms}ms on a wedged call`);
    assertEquals(root.status, "stopped");
  } finally {
    await rollout.close();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

Deno.test("end(): a turn stuck in a repl exec is bounded too, where aborting a call cannot help", async () => {
  // The companion to the test above, and the reason `end()` needs its OWN bound rather than relying on
  // `stop()`'s abort. `session.busy` is `running || thinking`: `thinking` is a provider call, which
  // `cancelInFlight` ends — but `running` is a REPL EXEC, where there is no call to abort and
  // `root.done` never resolves on its own. Removing the grace bound and keeping the abort leaves this
  // case hanging, which is exactly the mutant that survived until this test existed.
  //
  // `replWaitMs` is short so the exec is PROMOTED (the turn continues while it runs) rather than
  // awaited, which is what makes the root `running` at the moment `end()` is called.
  const workdir = await scratchDir("loom-quit-exec-");
  const script = join(workdir, "script.json");
  await Deno.writeTextFile(
    script,
    JSON.stringify([
      { tool: "repl_run", args: { code: "await new Promise(() => {}); return 'never';" } },
      { final: "done" },
    ]),
  );
  const session = await Session.open({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "probe",
    workdir,
    provider: `scripted:${script}`,
    mode: "interactive",
    rolloutTtlSec: 60,
    replWaitMs: 200,
  });
  try {
    const root = session.start();
    root.send("go");
    // WAIT for the exec to be live, or this proves nothing.
    const by = Date.now() + 15_000;
    while (Date.now() < by && root.status !== "running") {
      await new Promise((r) => setTimeout(r, 20));
    }
    // `running` IS `hasLiveWork` made public (worker.ts:162) — a promoted exec is the only thing that
    // produces it here, so this is the precondition without reaching into protected state.
    assertEquals(root.status, "running", "the repl exec never started, so nothing was stuck");

    // THE GRACE, SHORTENED FOR THE TEST AND ONLY HERE. This is the one test that must wait the whole
    // grace out — the exec is wedged on purpose, so nothing can land inside the window — and at the
    // shipped 5s that is 5s of suite time spent watching a constant. The claim is unchanged and in fact
    // sharper: `end()` returns AFTER the grace and long before anything else could have released it.
    // Restored in a `finally` because `deno test --parallel` runs every file in ONE process.
    const grace = 400;
    const before = Deno.env.get("LOOM_QUIT_GRACE_MS");
    Deno.env.set("LOOM_QUIT_GRACE_MS", String(grace));
    let ms: number;
    try {
      const t0 = Date.now();
      await session.end();
      ms = Date.now() - t0;
    } finally {
      if (before === undefined) Deno.env.delete("LOOM_QUIT_GRACE_MS");
      else Deno.env.set("LOOM_QUIT_GRACE_MS", before);
    }
    assert(ms < 30_000, `end() waited ${ms}ms on a stuck exec; the grace bound did not fire`);
    // ...and it really was the GRACE that ended it, not an exec that quietly finished: a bound that
    // returns before its own window has not been shown to be a bound at all.
    assert(
      ms >= grace,
      `end() returned in ${ms}ms, inside the ${grace}ms grace — the wedged exec must have been ` +
        "abandoned BY the bound, so a faster return means this test no longer reaches it",
    );
  } finally {
    await session.close();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

Deno.test("the quit grace is 5s by default, and only an env override moves it", () => {
  // THE DEFAULT IS THE PRODUCT. The test above shortens the grace to keep 5s out of the suite, which is
  // only honest if the shipped number is pinned somewhere — otherwise a knob added for the tests is a
  // silent way to change what a user waits at a quit.
  const before = Deno.env.get("LOOM_QUIT_GRACE_MS");
  try {
    Deno.env.delete("LOOM_QUIT_GRACE_MS");
    assertEquals(quitGraceMs(), 5_000, "the shipped grace is five seconds, unset");
    Deno.env.set("LOOM_QUIT_GRACE_MS", "250");
    assertEquals(quitGraceMs(), 250, "an override is read at CALL time, not at import");
    // A TYPO MUST NOT DISABLE THE BOUND. Both directions of wrong: unparseable, and a number that would
    // mean "never wait" — each falls back to the default rather than becoming the new behaviour.
    for (const junk of ["", "soon", "0", "-1", "NaN"]) {
      Deno.env.set("LOOM_QUIT_GRACE_MS", junk);
      assertEquals(quitGraceMs(), 5_000, `${JSON.stringify(junk)} must fall back to the default`);
    }
  } finally {
    if (before === undefined) Deno.env.delete("LOOM_QUIT_GRACE_MS");
    else Deno.env.set("LOOM_QUIT_GRACE_MS", before);
  }
});

Deno.test("SIGINT flushes the transcript and then actually kills loom", async () => {
  // A Deno signal listener SUPPRESSES the default action completely — measured: two SIGINTs delivered
  // to a process with a listener, both caught, still alive after 4s. `flushOnSignal` installs one for
  // SIGINT, so in every window where the tty is NOT raw (after the TUI unmounts, and deliberately while
  // suspended with Ctrl-Z) the one key everyone presses to escape did nothing at all. The handler that
  // exists to SAVE a transcript was the reason the process could not be killed.
  //
  // Both halves are asserted, because either alone is a regression: flushing without dying is the bug,
  // and dying without flushing is what the handler was written to prevent.
  const workdir = await scratchDir("loom-sigint-");
  const script = join(workdir, "script.json");
  // A turn that never finishes, so the process is alive and mid-turn when the signal lands.
  await Deno.writeTextFile(
    script,
    JSON.stringify([
      { tool: "repl_run", args: { code: "await new Promise(() => {}); return 'never';" } },
      { final: "done" },
    ]),
  );
  // Driven through `loom acp` (task mode until 2026-12-20): the turn starts at `session/prompt`, so the old
  // trap — a task-mode run that read a held stdin to EOF and never started — has no counterpart here.
  // No `LOOM_ACP_TRACE_DIR`: the session writes under `<cwd>/.loom/sessions/<id>/`, the tree the poll watches.
  const acp = spawnAcp({
    cwd: workdir,
    args: ["--add-dir", workdir],
    env: { ...Deno.env.toObject(), LOOM_ACP_PROVIDER: `scripted:${script}` },
  });
  const child = acp.child;
  const sid = await acp.open();
  void acp.prompt(sid, "do the thing").catch(() => {});
  try {
    // WAIT FOR THE TURN TO BE IN FLIGHT, rather than for 4s and hope. The repl log appearing under the
    // run's own folder is the exec starting, which is exactly the state this test needs the process to
    // be in when the signal lands — and on a loaded machine a fixed 4s is the thing that would miss it.
    await until(
      "loom to reach its repl exec, so there is a turn in flight when the signal lands",
      () => fileUnder(join(workdir, ".loom"), /repl[/\\]default[/\\]stdout$/),
      () => "nothing under " + join(workdir, ".loom") + " yet",
      20_000,
    );
    const t0 = Date.now();
    child.kill("SIGINT");
    const status = await Promise.race([
      child.status,
      new Promise<never>((_r, rej) =>
        setTimeout(() => rej(new Error("still alive 30s after SIGINT")), 30_000)
      ),
    ]);
    const elapsed = Date.now() - t0;
    // Non-zero and prompt, and that is ALL this test can honestly prove — recorded precisely, because
    // two stronger assertions were tried and BOTH failed to discriminate. Measured with the fix and with
    // the old `Deno.exit(130)`: Deno reports `{success: false, code: 130, signal: "SIGINT"}` identically
    // (so `status.signal` proves nothing), and both die in 54ms with a second signal arriving 50ms later
    // finding the process already gone (so "the second Ctrl-C lands" proves nothing either, because the
    // first one is fast enough here).
    //
    // The fix's value shows only when `close()` is SLOW — the twelve-minute case — where the old code
    // sat inside a handler that was still installed, swallowing every further Ctrl-C, while the fixed one
    // has already removed the listener before re-raising. That needs a wedged `close()` to observe, which
    // the other two tests in this pair make impossible by fixing the wedge. So this test pins the two
    // properties that are cheap and real — it dies, and it dies promptly — and the listener-removal is
    // covered by inspection and by the `unflush()` call in `main.ts`, not by this assertion.
    // AND SINCE THE FIX THIS IS BY CONSTRUCTION RATHER THAN BY WINNING A RACE: the top level never calls
    // `Deno.exit` once a signal has landed (`signalled()` in `flush_on_signal.ts`), so the only ending left
    // to a signalled loom is the handler's re-raise. A flush made 1s long — which is what the old code
    // needed to lose the race every time, and what CI hit at ~298ms — now leaves this assertion green.
    assert(!status.success, "a signalled loom must not report success");
    assert(elapsed < 30_000, `loom took ${elapsed}ms to die on SIGINT`);
  } finally {
    acp.signal("SIGKILL");
    await acp.close().catch(() => {});
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

/**
 * **THE FLAG IS UP BEFORE THE FLUSH FINISHES, WHICH IS THE WHOLE POINT OF IT.** `main()` returns its exit
 * code in the same breath as `flushOnSignal`'s handler is still in `await close()`, so the top level asks
 * `signalled()` before it exits — and an answer that only became true when the flush ENDED would arrive too
 * late to stop a `Deno.exit(0)`. A child process is used because a signal is a fact about a process: it
 * registers a flush that takes 400ms, signals itself, and prints the answer at 100ms while that flush is
 * still running. Deterministic in the direction that matters — a flag set after the `await` turns it red.
 */
Deno.test("a signal sets the signalled flag the moment it lands, not when the flush ends", async () => {
  const workdir = await scratchDir("loom-signalled-");
  const probe = join(workdir, "probe.ts");
  const flush = JSON.stringify(join(REPO, "loom", "flush_on_signal.ts"));
  await Deno.writeTextFile(
    probe,
    [
      `import { flushOnSignal, signalled } from ${flush};`,
      `flushOnSignal(() => new Promise<void>((r) => setTimeout(r, 400)));`,
      `Deno.kill(Deno.pid, "SIGINT");`,
      `await new Promise((r) => setTimeout(r, 100));`,
      `console.log(signalled() ? "SIGNALLED" : "NOT-SIGNALLED");`,
      // The flush's own re-raise ends this child at ~400ms, so there is nothing left to wait for.
    ].join("\n") + "\n",
  );
  try {
    const out = await new Deno.Command(Deno.execPath(), {
      args: ["run", "-A", probe],
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
    }).output();
    assertEquals(
      new TextDecoder().decode(out.stdout).trim(),
      "SIGNALLED",
      "the flag must be up while the flush is still running; the child said: " +
        new TextDecoder().decode(out.stderr).slice(-400),
    );
  } finally {
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

/**
 * A shell worker whose command BACKGROUNDS something — the third hang, and the same signature as the
 * other two: a status row that looks alive while nothing is happening.
 *
 * The mechanism is fd inheritance, not process lifetime. `drained` resolves on EOF, and EOF is the
 * last WRITER closing the pipe; `/bin/sh -c "cmd &"` gives the backgrounded grandchild an inherited
 * copy of stdout, so the shell exits while the fd stays open. Isolated before the fix: for
 * `sleep 20 & echo started`, `#child.status` resolved at 27ms while stdout was STILL OPEN at 8s.
 *
 * What that cost, measured through the harness with a 25s TTL: `ELAPSED 25063ms timedOut=true`, root
 * `parked`, worker `running` — a command that finished in 27ms scored as a harness fault, because
 * a worker that never hands off is never `idle`, so `endOnIdle` never fires.
 *
 * Asserted on the WORKER reaching terminal, not on wall clock alone. A timing-only assertion passes
 * for the wrong reason the moment anything else ends the run (the TTL firing is precisely what used to
 * end it), so it would have gone green against the broken version.
 */
Deno.test("a shell worker whose command backgrounds a process still hands off", async () => {
  const workdir = await scratchDir("loom-drain-");
  const logDir = join(workdir, "logs");
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    // Without a task the root never takes a turn, so nothing is spawned and the assertions below
    // pass or fail for reasons unrelated to what they name.
    task: "probe",
    workdir,
    logDir,
    provider: new ScriptedProvider([
      {
        tool: "repl_run",
        args: {
          // The grandchild outlives the shell by far more than DRAIN_GRACE_MS, and far more than this
          // test is willing to wait — so if the drain is not bounded, nothing here can finish.
          code: "await startWorker.shell('bg', 'sleep 45 & echo started'); return 'up';",
        },
      },
      { final: "done" },
    ]),
    // Well under the grandchild's 45s: if this rollout only ends by TTL, the assertions below fail
    // rather than passing slowly, which is what makes the bound the thing under test.
    rolloutTtlSec: 20,
    replWaitMs: 300,
    maxProcesses: 8,
  });
  try {
    const t0 = Date.now();
    const result = await rollout.run();
    const ms = Date.now() - t0;
    const worker = [...rollout.workers.values()].find((w) => w.kind === "shell");
    assert(worker, "the shell worker must have been created");

    // THE PROPERTY: it reached a terminal state on its own. Before the fix this stayed "running"
    // for as long as the grandchild lived, whatever the clock said.
    assertEquals(
      worker.status,
      "exited",
      `the worker must hand off once its COMMAND exits, not when an inherited fd closes (was ${worker.status})`,
    );
    // And the run was not rescued by the wall clock — the failure mode this replaces ended exactly
    // this way, so a test that tolerated it would not discriminate.
    assertEquals(result.timedOut, false, "the TTL must not be what ended this run");
    assert(ms < 15_000, `the run took ${ms}ms; the drain was not bounded by the command's exit`);

    // The line written BEFORE the shell exited is still delivered: bounding the drain must not cost
    // output that was already there. This is the half of `await drained` that has to survive.
    const log = await Deno.readTextFile(join(worker.logDir, "stdout"));
    assertStringIncludes(log, "started");
  } finally {
    await rollout.close();
    // The straggler is ours to clean up: nothing in the harness waits for it, by design.
    await new Deno.Command("sh", { args: ["-c", "pkill -f 'sleep 45' || true"] }).output();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

/**
 * A command still running must NOT be cut off, and its last line must reach the agent BEFORE the
 * handoff — the two halves of `await drained` the bound has to preserve.
 *
 * Asserted on ORDER inside the parent's transcript, because that is the only observable that
 * discriminates. A log assertion cannot: `#pipe` writes every line to the log as it arrives, whether
 * or not anyone awaits the drain, so a log-based version of this test PASSED against a mutant that
 * replaced `drained` with `Promise.resolve()` — measured. What awaiting the drain actually buys is
 * that the lines are DELIVERED UPWARD first, so a burst still in flight when the command exits must
 * appear before the `exited` handoff rather than after it or not at all.
 */
Deno.test("the drain bound keeps output ordered before the handoff", async () => {
  const workdir = await scratchDir("loom-drain-live-");
  const logDir = join(workdir, "logs");
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    // Without a task the root never takes a turn, so nothing is spawned and the assertions below
    // pass or fail for reasons unrelated to what they name.
    task: "probe",
    workdir,
    logDir,
    provider: new ScriptedProvider([
      {
        tool: "repl_run",
        args: {
          // 300 lines at once: enough that the pipe is still handing bytes over when `/bin/sh` exits,
          // which is exactly the case where awaiting the drain is what puts them before the handoff.
          code:
            "await startWorker.shell('burst', 'for i in $(seq 1 300); do echo line-$i; done'); return 'up';",
        },
      },
      { tool: "wait", args: { seconds: 8 } },
      { final: "done" },
    ]),
    rolloutTtlSec: 40,
    replWaitMs: 300,
    maxProcesses: 8,
  });
  try {
    const result = await rollout.run();
    const worker = [...rollout.workers.values()].find((w) => w.kind === "shell");
    assert(worker, "the shell worker must have been created");
    assertEquals(worker.status, "exited", "it must reach a terminal state");

    // What the ROOT actually received, in order.
    const seen = result.transcript
      .filter((m) => (m as { role?: string }).role === "user")
      .flatMap((m) => {
        const c = (m as { content?: unknown }).content;
        return Array.isArray(c) ? c : [{ type: "text", text: String(c) }];
      })
      .filter((b) => (b as { type?: string }).type === "text")
      .map((b) => (b as { text: string }).text)
      .join("\n");

    const lastLine = seen.indexOf("line-300");
    const handoff = seen.indexOf("exited");
    assert(lastLine >= 0, "the command's LAST line must reach the agent, not be truncated");
    assert(handoff >= 0, "the worker's terminal handoff must reach the agent");
    assert(
      lastLine < handoff,
      `the last line must arrive BEFORE the handoff (line at ${lastLine}, handoff at ${handoff})`,
    );
  } finally {
    await rollout.close();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

/**
 * The shipped DRAIN_GRACE_MS, asserted as a RANGE — the same gap, and the same fix, as
 * `HANDSHAKE_MS` in `mcp_test.ts`.
 *
 * Behaviour cannot pin this number, and it is worth recording why rather than leaving a survivor
 * unexplained. Measured: with the grace at 0 a 200,000-line burst still delivered every line
 * (`logLines: 200001, hasLastLine: true`), identical to 1000ms — because by the time
 * `#child.status` resolves the pipes have usually ALREADY hit EOF, so `drained` is a settled
 * promise and wins the race in microtask order before any timer can fire. The value therefore only
 * decides a race window that no deterministic test can open, and a `DRAIN_GRACE_MS = 0` mutant
 * survived all three behavioural tests above.
 *
 * So the constant is pinned directly: firm below, because 0 turns the race into "whatever the
 * scheduler does first" and gives a legitimately-slow handover no room at all; firm above, because
 * the whole point is that a worker holding an inherited fd must not stall a run, and a generous
 * grace paid on every shell worker's exit is a per-worker tax on quitting.
 */
Deno.test("the drain grace is generous enough to be invisible and short enough to bound", () => {
  assert(DRAIN_GRACE_MS >= 250, `too tight to let a slow handover finish: ${DRAIN_GRACE_MS}ms`);
  assert(
    DRAIN_GRACE_MS <= 5_000,
    `long enough to read as a stall on every exit: ${DRAIN_GRACE_MS}ms`,
  );
});

/**
 * The TTL must STOP the tree, not merely stop waiting for it.
 *
 * `run()` races `root.done` against the clock, which decides when the call RETURNS. Measured before
 * the fix: the TTL expired, `run()` resolved `timedOut: true`, and the root was still `parked`
 * with a shell worker still `running` — the backstop bounded the wait and nothing else.
 *
 * The CLI hides this: `main.ts` calls `session.close()` in a `finally`, which cascades. So the
 * assertion is deliberately on the state at the moment `run()` RETURNS, before any `close()` — that
 * is what a programmatic caller sees, and treating a resolved `run()` as "the run is over" is the
 * reasonable belief that would leak a process tree per trial.
 */
Deno.test("the TTL stops the tree, not just the wait", async () => {
  const workdir = await scratchDir("loom-ttl-stop-");
  const logDir = join(workdir, "logs");
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    // Without a task the root never takes a turn, so nothing is spawned and the assertions below
    // pass or fail for reasons unrelated to what they name.
    task: "probe",
    workdir,
    logDir,
    provider: new ScriptedProvider([
      {
        tool: "repl_run",
        // Never settles, so the root cannot go quiescent and the TTL is the only way out. A live repl
        // exec also keeps a subprocess up, which is what makes "was anything stopped" observable.
        args: { code: "await new Promise(() => {}); return 'never';" },
      },
      { final: "done" },
    ]),
    rolloutTtlSec: 2,
    replWaitMs: 200,
    replMaxWaitMs: 400,
    maxProcesses: 8,
  });
  try {
    const result = await rollout.run();
    assertEquals(result.timedOut, true, "the TTL must be what ended this run");
    // THE PROPERTY, read BEFORE close(): every worker is terminal by the time run() returns.
    const live = [...rollout.workers.values()].filter((w) => !w.terminal);
    assertEquals(
      live.map((w) => `${w.name}:${w.status}`),
      [],
      "run() returned on the TTL with workers still live — the backstop stopped nothing",
    );
    // And the root's own repl subprocess is released, not merely marked. `released` is the flag
    // `stop()` sets; without the stop it is false with the repl still up.
    assert(rollout.root, "the root must exist");
    assertEquals(rollout.root.released, true, "the root's processes must be released by the TTL");
    // AWAITED, not merely started. `released` is set synchronously by `stop()`, so it cannot tell an
    // awaited stop from a fire-and-forget one — measured: `void root.stop()` survived a
    // `released`-only assertion. `replCount` can: a repl is removed as it closes, so zero here means
    // the teardown had actually finished by the time `run()` returned rather than merely being under
    // way with subprocesses still up.
    assertEquals(
      rollout.root.replCount,
      0,
      "run() returned while the root still held repls — stop() was not awaited",
    );
  } finally {
    await rollout.close();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

Deno.test({
  name: "a SIGKILLed run leaves its transcript on disk",
  // SIGINT has a handler that flushes; SIGKILL cannot be caught, which is the whole point. A wedged agent
  // in a container is killed exactly this way — by an operator or a harness — and the transcript is the one
  // artifact needed to diagnose WHY it wedged. Measured 2026-09-20 in a real eval: two wedged trials left an
  // empty root trace, so the phase the hang happened in could not be established at all.
  //
  // WHAT IT WAITS FOR IS AN EVENT, NOT A DEADLINE (2026-10-19). The precondition used to be a POLL:
  // until(..., () => fileUnder(join(workdir, ".loom"), /\.jsonl$/, "second turn done"), ..., 20_000) —
  // a clock over a filesystem state that a chain of three process cold starts has to produce (this test's
  // `deno test` -> the child's `deno run loom/main.ts` -> that child's own repl child). Measured on this
  // laptop: 5.4-6.3s alone, and 22.0s and 24.1s (1579 and 1717 polls) with the gate's own suite running
  // beside it — so the 20s ceiling was exceeded and this test went red 3 runs out of 3 while the run was
  // NOT hung: it was slow, and it finished. Nothing in loom promises an upper bound on that chain, which is
  // what makes a ceiling over it a guess about the machine — the class `tests/poll.ts` records, where
  // raising 20s to 60s postponed the same failure by nine days.
  //
  // So the waiter is ARMED BEFORE THE EVENT CAN HAPPEN — the order the loombot socket test was fixed in — and
  // what it waits for is a promise the RUN itself makes: that its third turn runs. A loopback listener is
  // opened first and the fixture's third turn CONNECTS to it and then never ends, so `accept()` IS that turn
  // arriving: nothing is sampled, and nothing can be missed. What the test is about is unchanged — a harness
  // SIGKILLs the run from OUTSIDE, mid-turn, and the finished work must still be on disk.
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    // REAL path: `/var` is a symlink to `/private/var` on macOS, and loom writes under the cwd it
    // resolves — so walking the unresolved `makeTempDir` path finds nothing at all. (Cost an hour once.)
    const workdir = await Deno.realPath(await scratchDir("loom-sigkill-"));
    // ARMED FIRST: the third turn cannot connect before there is anyone listening for it.
    const listener = Deno.listen({ hostname: "127.0.0.1", port: 0 });
    const port = (listener.addr as Deno.NetAddr).port;
    const script = join(workdir, "script.json");
    // Two completed turns, THEN a turn that never ends: so there is real, finished work to lose, and the
    // process is mid-turn when the kill lands. The third turn announces itself on the way in.
    await Deno.writeTextFile(
      script,
      JSON.stringify([
        { tool: "repl_run", args: { code: "return 1 + 1;" } },
        { tool: "repl_run", args: { code: "return 'second turn done';" } },
        {
          tool: "repl_run",
          args: {
            code: `await Deno.connect({ hostname: "127.0.0.1", port: ${port} });` +
              ` await new Promise(() => {}); return 'never';`,
          },
        },
        { final: "done" },
      ]),
    );
    // Through `loom acp` (task mode until 2026-12-20): one session, one prompt. No `LOOM_ACP_TRACE_DIR`, so the
    // session writes under `<cwd>/.loom/sessions/<id>/`, which is why `cwd` is the temp dir. The client keeps
    // stderr as it ARRIVES (`acp.err()`), never by awaiting EOF — an assertion message is evaluated eagerly.
    const acp = spawnAcp({
      cwd: workdir,
      args: ["--add-dir", workdir],
      env: { ...Deno.env.toObject(), LOOM_ACP_PROVIDER: `scripted:${script}` },
    });
    const child = acp.child;
    const said = () => acp.err().slice(-600).trim() || "(silent)";
    const sid = await acp.open();
    void acp.prompt(sid, "do the thing").catch(() => {});
    try {
      // BOTH WAYS OUT ARE ANSWERED, so a run that dies before its third turn is a NAMED failure instead of
      // a wait that cannot return: the connection arriving, or the process ending. Neither arm is a
      // deadline, and neither covers the child's cold start — that is the point of the change.
      const who = await Promise.race([
        listener.accept()
          .then((conn) => {
            conn.close();
            return "third turn";
          })
          .catch(() => "listener closed"),
        child.status.then((s) => `ended (exit ${s.code})`),
      ]);
      assertEquals(
        who,
        "third turn",
        "the run never reached its third turn: " + who + "; it said: " + said(),
      );
      child.kill("SIGKILL");
      const status = await child.status;
      // The kill is ASSERTED rather than assumed: a run that exited normally — its third turn having
      // failed before it could connect, say — leaves a complete transcript and would read as a pass.
      assertEquals(
        status.signal,
        "SIGKILL",
        "the run was not killed by the signal this test is about: " + JSON.stringify(status),
      );

      // Find whatever the run left behind, anywhere under the sessions tree.
      const found: string[] = [];
      const walk = async (dir: string) => {
        for await (const e of Deno.readDir(dir)) {
          const p = join(dir, e.name);
          if (e.isDirectory) await walk(p);
          else if (e.name.endsWith(".jsonl")) found.push(p);
        }
      };
      // `.loom/sessions/<id>/conversation.jsonl` is the LIVE file — the one a resume reads.
      await walk(join(workdir, ".loom")).catch(() => {});

      let best = 0;
      let bestPath = "(none)";
      for (const f of found) {
        const n = (await Deno.readTextFile(f)).split("\n").filter((l) => l.trim()).length;
        if (n > best) {
          best = n;
          bestPath = f;
        }
      }
      // The system prompt plus two completed turns is at least four messages. Asserting ">= 2" rather
      // than an exact count because the turn in flight may or may not have been recorded, and THAT is
      // allowed to vary — what must not vary is losing the finished work.
      assert(
        best >= 2,
        `a killed run must leave its finished turns on disk; best file ${bestPath} had ${best} messages ` +
          `across ${found.length} jsonl files; it said: ${said()}`,
      );
    } finally {
      listener.close();
      try {
        child.kill("SIGKILL");
      } catch { /* already dead */ }
      await child.status.catch(() => {});
      await acp.close().catch(() => {});
      await Deno.remove(workdir, { recursive: true }).catch(() => {});
    }
  },
});

/**
 * The FACTUAL BASIS of the quit notice, which is the half that can rot silently.
 *
 * `Session.end()` names in-flight model calls on a parked quit by filtering
 * `!c.terminal && c.kind === "agent" && c.status === "thinking"`. If any of those three stopped being
 * true of a child mid-provider-call, the filter would select nothing, the message would simply never
 * appear, and the quit would go back to being an unexplained wait — a silent regression with no failing
 * assertion anywhere. So this pins the state itself.
 *
 * **What this does NOT cover, stated rather than implied:** the message TEXT is not asserted end to end.
 * `Session`'s constructor is private so a test cannot wrap an existing `Rollout`, and `Session.open` takes
 * a provider SPEC STRING, while `ScriptedProvider` answers an exhausted script with
 * `"[scripted] end of script"` rather than hanging — so there is no way from here to reach `end()` with a
 * genuinely thinking agent child. Closing that would need a test-only Session factory, which is a bigger
 * change than the one line it would verify.
 */
Deno.test("a sub-agent mid-provider-call is exactly {kind: agent, status: thinking}", async () => {
  const workdir = await scratchDir("loom-thinking-child-");
  // The root's turns are scripted; the CHILD's provider never settles, which is the state that costs the
  // seconds at quit. Told apart by task, the way the wedged-summariser test tells a summary call apart.
  const rootScript = [
    {
      tool: "repl_run",
      args: { code: `await startWorker.agent("stuck", ".", "hangforever"); return "spawned"` },
    },
    { final: "parked" },
  ];
  const inner = new ScriptedProvider(rootScript as never);
  const hangingChild = {
    generate(messages: ChatMessage[], tools: unknown[], opts: GenerateOptions = {}) {
      const seen = JSON.stringify(messages ?? []);
      if (seen.includes("hangforever")) {
        return new Promise<AssistantTurn>((_res, rej) => {
          opts.signal?.addEventListener("abort", () => rej(new Error("aborted")), { once: true });
        });
      }
      return inner.generate(messages, tools as never, opts);
    },
  };
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "probe",
    workdir,
    provider: testProvider(hangingChild),
    rolloutTtlSec: ttlFloor(30),
  });
  try {
    const root = rollout.start();
    root.send("go");
    // WAIT for the child to be thinking rather than asserting into a race — the worker exists before its
    // first provider call is in flight, and that gap is how a version of the shell-worker test above
    // passed only by winning a race.
    const by = Date.now() + 15_000;
    let child;
    while (Date.now() < by) {
      child = root.children.find((c) => !c.terminal && c.kind === "agent");
      if (child?.status === "thinking") break;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert(child, "the sub-agent must exist, or this proves nothing");
    assertEquals(child.kind, "agent", "the filter selects on kind");
    assertEquals(
      child.status,
      "thinking",
      "a child awaiting the model is `thinking`, not `running`",
    );
    // The other half of the filter's precision: a SHELL worker must NOT match, because it has no model
    // call and naming it would blame the wait on the one thing measured at 35ms to tear down.
    assertEquals(
      root.children.filter((c) => !c.terminal && c.kind === "agent" && c.status === "thinking")
        .length,
      1,
      "exactly the one in-flight model call is selected",
    );
  } finally {
    await rollout.close();
  }
});

/**
 * Ctrl-C must abort the request AND RESUME THE LOOP — including with what you already typed.
 *
 * Reported by Xiaohu 2026-09-21 and reproduced exactly. A provider call stalled (a network or credential
 * hang is the usual cause); because a promoted exec held a repl busy, `thinking` was forced false so the row
 * said `running` with no "Ctrl-C to abandon" hint; he typed twice while waiting; Ctrl-C landed the first
 * message and the second was NEVER consumed — `queue=1`, status `running`, until the session was killed.
 *
 * The cause was `read(this.inputQueue.lastSeq)` in the interrupt path: park for something strictly NEWER
 * than everything queued. That line is there for a real reason — with a live child the queue is never empty,
 * so a plain `read()` restarted the turn instantly and Ctrl-C could not reach the prompt however many times
 * it was pressed — but it could not tell a child handoff from a message the user typed, so it ignored both.
 *
 * BOTH HALVES ARE ASSERTED, because fixing one by breaking the other is the obvious wrong fix.
 *
 * The long `repl_run` is load-bearing in these fixtures, not scenery: it keeps a repl busy so the loop stays
 * alive. Without it the script runs out, `endOnIdle` ends the rollout, and `send()` reaches a terminal
 * worker — which is how the first version of these tests failed while the hand-run probe passed.
 */
function stallingRollout(opts: { stallOn: string; seen?: string[]; onCall?: () => void }) {
  const script = [
    {
      tool: "repl_run",
      args: { code: 'await new Promise(r => setTimeout(r, 600000)); return "never"' },
    },
    { final: "parked with a promoted exec" },
  ];
  const inner = new ScriptedProvider(script as never);
  let calls = 0;
  const provider = {
    generate(messages: ChatMessage[], tools: unknown[], o: GenerateOptions = {}) {
      calls++;
      opts.onCall?.();
      // THE CONVERSATION, NOT THE WHOLE REQUEST. The system prompt is in EVERY call, and since ce4e03a it
      // prints each verb's own help -- which carries words like FIRST ("a row the ENTRY ranking scored ...
      // comes FIRST", verbspecs.ts). Scanning the raw JSON therefore stalled on the very FIRST call, before
      // any repl existed: this test timed out at 15 s with "repls=0 running=false calls=1" on 2026-10-21,
      // and no timing would have fixed it. A marker is something a PARTY said, so the system message is
      // dropped from the text scanned here and from what `seen` records -- and from nothing else: the
      // scripted provider still answers the full messages below.
      const j = JSON.stringify((messages ?? []).filter((m) => m.role !== "system"));
      opts.seen?.push(j);
      if (j.includes(opts.stallOn) && !j.includes("SECOND")) {
        return new Promise<AssistantTurn>((_res, rej) => {
          o.signal?.addEventListener("abort", () => rej(new DOMException("x", "AbortError")), {
            once: true,
          });
        });
      }
      return inner.generate(messages, tools as never, o);
    },
  };
  return { provider: testProvider(provider), calls: () => calls };
}

// `happensWithin` is the BOOLEAN form of the suite's poll loop, for the one call below that asserts an
// ABSENCE — where a timeout is the expected outcome and not a failure. The shared `until` throws with what
// it was waiting for, which is the wrong answer there.

Deno.test("interrupt: a message typed BEFORE Ctrl-C is consumed when the loop resumes", async () => {
  const seen: string[] = [];
  const { provider, calls } = stallingRollout({ stallOn: "FIRST", seen });
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "probe",
    workdir: await scratchDir("loom-interrupt-input-"),
    provider,
    rolloutTtlSec: ttlFloor(40),
    replWaitMs: 300,
  });
  try {
    const root = rollout.start();
    root.send("go");
    await until(
      "the promoted exec to be running with a second call already out",
      () => root.repls.some((x) => x.running) && calls() >= 2,
      () =>
        `repls=${root.repls.length} running=${root.repls.some((x) => x.running)} calls=${calls()}`,
      15_000,
    );
    root.send("FIRST");
    await until(
      "the first message to start a turn",
      () => seen.some((x) => x.includes("FIRST")),
      () => `${seen.length} calls seen, none carrying FIRST`,
      15_000,
    );
    // Typed WHILE the call is stalled. It cannot join a turn already in flight, which is correct.
    root.send("SECOND");
    await until(
      "the second message to be queued, since it cannot join a turn already in flight",
      () => root.inputQueue.length > 0,
      () => `queue is empty; status=${root.status}`,
      15_000,
    );
    root.interrupt();
    await until(
      "the message typed before Ctrl-C to be consumed once the loop resumes — it sat unread forever",
      () => seen.some((x) => x.includes("SECOND")),
      () => `${seen.length} calls seen, none carrying SECOND`,
      10_000,
    );
  } finally {
    await rollout.close();
  }
});

Deno.test("interrupt: a queue of only HANDOFFS still parks, so Ctrl-C can reach the prompt", async () => {
  const { provider, calls } = stallingRollout({ stallOn: "STALL" });
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "probe",
    workdir: await scratchDir("loom-interrupt-handoff-"),
    provider,
    rolloutTtlSec: ttlFloor(40),
    replWaitMs: 300,
  });
  try {
    const root = rollout.start();
    root.send("go");
    await until(
      "the promoted exec to be running with a second call already out",
      () => root.repls.some((x) => x.running) && calls() >= 2,
      () => `running=${root.repls.some((x) => x.running)} calls=${calls()}`,
      15_000,
    );
    root.send("STALL");
    await until(
      "the stalling third call to go out",
      () => calls() >= 3,
      () => `calls=${calls()}`,
      15_000,
    );
    // MACHINE traffic and nothing from the user. Both shapes, because the one that actually broke is the
    // second: a promoted repl result and a child parking arrive as `kind: "input"`, so an earlier fix keyed
    // on `kind` treated a subprocess as a person and this test passed anyway while the real regression
    // showed up only in `rollout_surface_test.ts`. `from` is the discriminator that holds.
    root.inputQueue.push({
      from: "w-9",
      name: "kid",
      at: Date.now(),
      kind: "handoff",
      worker: "agent",
      status: "exited",
      blocks: [],
    } as never);
    root.inputQueue.push({
      from: "w-9",
      name: "kid",
      at: Date.now(),
      kind: "input",
      text: "[loom] repl:default output",
    } as never);
    const before = calls();
    root.interrupt();
    // AN ABSENCE, so the window IS the assertion and this 2.5s is not convertible to a poll: it must
    // pass BY TIMING OUT. `happensWithin` is the boolean form that says so at the call site.
    assertEquals(
      await happensWithin(() => calls() > before, 2_500),
      false,
      "a handoff alone must NOT restart the turn, or Ctrl-C cannot reach the prompt with a live child",
    );
    // Nor BUSY (`Session.busy`) once its own exec is gone, or Ctrl-D would wait out a quit grace for no turn.
    await root.stopRepl();
    assert(
      root.status !== "running" && root.status !== "thinking",
      `busy on handoffs alone: ${root.status}`,
    );
    // And the user still gets through immediately afterwards.
    root.send("NOW THE USER SPEAKS");
    await until(
      "a user message to wake the turn, which it must always do",
      () => calls() > before,
      () => `calls=${calls()} before=${before}`,
      8_000,
    );
  } finally {
    await rollout.close();
  }
});

/**
 * A child agent whose provider call never answers until aborted, under an interactive root whose own calls
 * are recorded. Shared by the two teardown tests below: both are about what a `stop()` sets moving AFTER it.
 */
async function thinkingChild() {
  const workdir = await scratchDir("loom-stop-order-");
  const rootCalls: string[] = [];
  const provider = {
    generate(m: ChatMessage[], _t: unknown[], opts: GenerateOptions = {}) {
      if (JSON.stringify(m).includes("CHILD-TASK")) {
        return new Promise<never>((_res, rej) =>
          opts.signal?.addEventListener("abort", () => rej(opts.signal?.reason))
        );
      }
      rootCalls.push(JSON.stringify(m.at(-1)));
      return new Promise<AssistantTurn>((r) =>
        setTimeout(() => r({ text: "ok", toolCalls: [] }), 50)
      );
    },
  };
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "",
    workdir,
    logDir: join(workdir, "logs"),
    provider: testProvider(provider),
    rolloutTtlSec: 60,
    mode: "interactive",
  });
  const root = rollout.start();
  const handoffs: { status: string; text: string }[] = [];
  const push = root.inputQueue.push.bind(root.inputQueue);
  root.inputQueue.push = ((m: Parameters<typeof push>[0]) => {
    if (m.kind === "handoff") handoffs.push({ status: m.status, text: JSON.stringify(m.blocks) });
    return push(m);
  }) as typeof push;
  const child = await rollout.spawn({ task: "CHILD-TASK", name: "kid" }, root);
  await until("the child to start its provider call", () => child.thinking, null, 5_000);
  const close = async () => {
    await rollout.close();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  };
  return { root, child, handoffs, rootCalls, close };
}

Deno.test("stop() on a THINKING child hands off ONCE, not again from the aborted call", async () => {
  // Measured before the fix: `stop()` emitted the child's handoff (status `stopped`, empty), and then the
  // aborted provider call landed in the loop's catch, which printed "[loom] provider error: worker
  // stopped" and called `read()` — and `read()` hands off again. So the parent received TWO `stopped`
  // handoffs from one ending, the second reporting a provider error that never happened, and the dead
  // child's loop then parked for ever on a queue nobody writes to. A `ttlSec` expiry is exactly this path.
  // MUTANT: delete the `if (this.terminal) return;` at the top of the loop's catch. Two handoffs.
  const h = await thinkingChild();
  try {
    await h.child.stop();
    // Long enough for the rejected call to reach the catch and a second handoff to be pushed.
    await new Promise((r) => setTimeout(r, 200));
    assertEquals(h.handoffs.length, 1, "one ending, one handoff: " + JSON.stringify(h.handoffs));
    assertEquals(h.handoffs[0].status, "stopped");
    assert(!h.handoffs[0].text.includes("provider error"), "a stop is not a provider error");
  } finally {
    await h.close();
  }
});

Deno.test("stop() on a parent does not start a TURN on its children's teardown handoffs", async () => {
  // `stop()` stops the children FIRST, so their handoffs land in my queue — and I was still parked in
  // `read()` and not yet terminal, so the first handoff woke me and the loop sent a real provider
  // request, which the abort a moment later threw away. Measured before the fix: one root call per
  // teardown whose last message was "[loom] agent:kid stopped". A billed request nobody reads.
  // MUTANT: let a STOPPING worker through BOTH checks of `phase` — `read()`'s after the park and the loop's
  // guard (each alone still passes: the parked path meets both). The root makes one call.
  const h = await thinkingChild();
  try {
    await h.root.stop();
    await new Promise((r) => setTimeout(r, 200));
    assertEquals(h.rootCalls, [], "a parent being torn down must not start a turn");
  } finally {
    await h.close();
  }
});

Deno.test("stop() ends a `wait` in flight, so its timer does not hold the process open", async () => {
  // `wait` raced the queue, a sibling's answer and its own timer — nothing that a STOP resolves. So a
  // worker torn down mid-wait was `stopped` and `waiting` at once, its loop stuck in the dispatch, and the
  // timer (up to 600s) kept the Deno process alive after the rollout had closed. Measured before the fix:
  // `close()` returned in 1ms and the process exited 20s later, at the end of a `wait(20)`.
  // MUTANT: drop `this.done` from the race in `wait`. The sanitizer reports the leaked timer, and
  // `waiting` is still true after close().
  const workdir = await scratchDir("loom-stop-wait-");
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "",
    workdir,
    logDir: join(workdir, "logs"),
    provider: new ScriptedProvider([{ tool: "wait", args: { seconds: 20 } }, { final: "done" }]),
    mode: "interactive",
  });
  try {
    const root = rollout.start();
    root.send("go");
    await until("the root to be inside its wait", () => root.waiting, null, 5_000);
    await rollout.close();
    await until("the wait to end with the worker", () => !root.waiting, () => root.status, 2_000);
    assertEquals(root.status, "stopped");
  } finally {
    await rollout.close();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

Deno.test("an interrupt that lands after the call ANSWERED stops the turn: its next call is never sent", async () => {
  // THE LATCH. `interrupt()` aborts the call in flight, and if none is open to abort — the call already
  // answered, or the turn is inside an exec — it still holds until the turn ends: the next call the turn
  // starts is refused before it is sent. Before the latch, an interrupt with no open call stopped nothing,
  // so `loom acp`'s cancel re-sent it every 100 ms until the turn handed off.
  // MUTANT: drop the latch check before the provider call. The second call is sent and fails (n === 2).
  const workdir = await scratchDir("loom-interrupt-late-");
  const said: string[] = [];
  let n = 0;
  let root: ReturnType<Rollout["start"]> | undefined;
  const provider = {
    generate() {
      n++;
      if (n === 1) {
        // After this call has resolved, before the loop has taken the answer.
        queueMicrotask(() => root!.interrupt());
        return Promise.resolve({
          text: "",
          toolCalls: [{ id: "c1", name: "repl_list", arguments: {} }],
        } as AssistantTurn);
      }
      return Promise.reject(new Error("HTTP 400: a real, permanent provider error"));
    },
  };
  const rollout = new Rollout({
    task: "go",
    workdir,
    logDir: join(workdir, "logs"),
    provider: testProvider(provider),
    maxContext: DEFAULT_MAX_CONTEXT,
    firstEventMs: 10_000,
    onHandoff: (h) => said.push(h.blocks.map((b) => (b.type === "text" ? b.text : "")).join("")),
  });
  try {
    root = rollout.start();
    await rollout.run();
    assertEquals(
      n,
      1,
      "the interrupt held past the answered call, so the turn's next call was never sent",
    );
    // Says so, rather than parking silently: the turn the latch stopped hands off with the interrupt notice.
    assert(
      said.some((t) => t.includes("interrupted by you before that turn finished")),
      `the handoff names the interrupt; got ${JSON.stringify(said)}`,
    );
    assert(root.status !== "failed", `an interrupted turn is not a failure; got ${root.status}`);
  } finally {
    await rollout.close();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

Deno.test("an interrupt that lands while the turn's provider is being BUILT does not swallow the build's error", async () => {
  // The latch stays set until the turn ends, so it cannot be what tells an interrupt from a failure: a throw
  // that is NOT the gate's refusal or the call's abort is a failure even while it is set, and must reach the
  // provider-error branch rather than be reported as "interrupted by you" and dropped. Here the interrupt
  // lands inside `#adoptPending` (after the gate passed), which then throws a plain Error.
  // MUTANT: key the catch's interrupt branch on `#interrupted` alone. The error is reported as an interrupt.
  const workdir = await scratchDir("loom-interrupt-build-");
  const said: string[] = [];
  let calls = 0;
  let root: ReturnType<Rollout["start"]> | undefined;
  const rollout = new Rollout({
    task: "go",
    workdir,
    logDir: join(workdir, "logs"),
    provider: testProvider({
      generate() {
        calls++;
        return Promise.resolve({ text: "unused", toolCalls: [] } as AssistantTurn);
      },
    }),
    providerFor: () => {
      root!.interrupt();
      return Promise.reject(new Error("could not build the adopted provider"));
    },
    maxContext: DEFAULT_MAX_CONTEXT,
    firstEventMs: 10_000,
    onHandoff: (h) => said.push(h.blocks.map((b) => (b.type === "text" ? b.text : "")).join("")),
  });
  try {
    root = rollout.start();
    root.adoptModelAtNextTurn("test:adopted", DEFAULT_MAX_CONTEXT);
    await rollout.run();
    assertEquals(calls, 0, "the turn failed before any call was sent");
    const all = said.join("\n");
    assertStringIncludes(all, "provider error: could not build the adopted provider");
    assert(!all.includes("interrupted by you"), `a build failure is not an interrupt; got ${all}`);
  } finally {
    await rollout.close();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

Deno.test("a harness that closes a repl exits promptly WITHOUT Deno.exit", async () => {
  // `Proc.kill` used to SIGKILL the repl child BEFORE closing its WebSocket, and that order left Deno busy
  // ~15 s after `close()` returned (measured: close 25 ms, process exit 15.2 s later). loom itself hides it
  // by calling `Deno.exit`; any other harness — a test, a script, an embedding — sat there. Closing the
  // socket first: exit 0.37 s after spawn. The bound is loose against the startup of two deno processes
  // and tight against the 15 s it replaces.
  const dir = await scratchDir("loom-linger-");
  const child = new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", join(REPO, "tests", "fixtures", "repl_close_linger.ts"), dir],
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const dec = new TextDecoder();
  let out = "";
  let closedAt = 0;
  for await (const chunk of child.stdout) {
    out += dec.decode(chunk, { stream: true });
    if (!closedAt && out.includes("closed")) closedAt = Date.now();
  }
  const status = await child.status;
  const lingered = Date.now() - closedAt;
  const err = dec.decode(await new Response(child.stderr).arrayBuffer());
  assert(closedAt > 0, "the fixture never closed its repl: " + out + err);
  assertStringIncludes(out, "ran true");
  assertEquals(status.code, 0, err);
  assert(lingered < 5_000, "the process lingered " + lingered + " ms after close()");
});

// ── what a fired deadline says ──────────────────────────────────────────────────

/** A `/chat/completions` that answers after `delayMs`, counting requests. `delayMs < 0` never answers. */
function lateOpenAI(delayMs: number) {
  let requests = 0;
  // A server that never answers still has to let `shutdown()` finish, which waits for every response.
  const held: Array<() => void> = [];
  const server = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen: () => {} }, async (req) => {
    requests++;
    await req.text();
    if (delayMs < 0) {
      await new Promise<void>((r) => held.push(r));
      return new Response("gone", { status: 503 });
    }
    await new Promise((r) => setTimeout(r, delayMs));
    return Response.json({
      choices: [{ message: { role: "assistant", content: "late but fine" } }],
    });
  });
  return {
    url: "http://127.0.0.1:" + server.addr.port + "/v1",
    requests: () => requests,
    stop: () => {
      for (const r of held) r();
      return server.shutdown();
    },
  };
}

Deno.test("a fired turn deadline says the request WAS sent when it was, and never claims nothing was", async () => {
  // It used to say "nothing was sent or received" unconditionally — false for every slow model.
  const fire = (report: boolean) =>
    withTurnDeadline((signal, onWire) => {
      if (report) onWire();
      return new WedgedProvider().generate([], [], { signal });
    }, { ms: 60, label: "the model", retries: 0 }).then(() => null, (e: Error) => e);
  const sent = await fire(true);
  const silent = await fire(false);
  assertStringIncludes(sent!.message, "did not respond within");
  assertStringIncludes(sent!.message, "the request was sent and no answer came back");
  assertStringIncludes(silent!.message, "no answer came back");
  for (const e of [sent!, silent!]) assert(!e.message.includes("nothing was sent"), e.message);
  assert(
    !silent!.message.includes("was sent"),
    "a call that reported nothing is not claimed to have sent",
  );
});

Deno.test("openai wire: the provider REPORTS reaching the wire, so its deadline message is true", async () => {
  const srv = lateOpenAI(-1);
  try {
    const p = new OpenAIProvider("m", srv.url, "k");
    const err = await withTurnDeadline(
      (signal, onWire) => p.generate([{ role: "user", content: "hi" }], [], { signal, onWire }),
      { ms: 300, label: "the model", retries: 0 },
    ).then(() => null, (e: Error) => e);
    assertStringIncludes(err!.message, "the request was sent", err!.message);
    assertEquals(srv.requests(), 1);
  } finally {
    await srv.stop();
  }
});

// A REFUSED compactor (session review item 7: one was content-filtered): the same fallback as the
// wedged one above, but the log and the pointer say it was the provider refusing the content.

Deno.test("compaction: a refused compactor falls back to truncating like any failure, once, and SAYS it was a refusal", async () => {
  const workdir = await scratchDir("loom-refusal-compact-");
  const big = { input: 200_000, output: 10 };
  const script: unknown[] = [{ final: "first answer", usage: { input: 10, output: 1 } }];
  for (let i = 0; i < 20; i++) {
    script.push({ tool: "repl_run", args: { code: "return " + i }, usage: big });
  }
  script.push({ final: "second answer", usage: big });
  const inner = new ScriptedProvider(script as never);
  let compactorCalls = 0;
  const p = testProvider({
    generate(messages: ChatMessage[], tools: unknown[], opts: GenerateOptions = {}) {
      if (opts.purpose === "compaction") {
        compactorCalls++;
        return Promise.reject(new ContentRefusal("bedrock", "stopReason: content_filtered"));
      }
      return inner.generate(messages, tools as never, opts);
    },
  });
  const logDir = join(workdir, "logs");
  const rollout = new Rollout({
    task: "",
    workdir,
    logDir,
    provider: p,
    rolloutTtlSec: ttlFloor(30),
    maxContext: 210_000,
    mode: "interactive",
  });
  try {
    const root = rollout.start();
    for (const msg of ["remember this first request", "now do twenty things"]) {
      root.send(msg);
      for (let i = 0; i < 600; i++) {
        await new Promise((r) => setTimeout(r, 25));
        if (root.status === "parked" || root.status === "idle") break;
      }
    }
    assert(compactorCalls > 0, "the compactor never ran, so this test proves nothing");
    const log = await Deno.readTextFile(join(logDir, "root", "log", "handoff.log"));
    // MUTANT: runCompaction without `if (w.refusal) throw w.refusal` — the generic "without an accepted
    // summary" failure, which does not say what happened.
    assertStringIncludes(
      log,
      "compaction 1 failed (bedrock refused this content (stopReason: content_filtered) — a content refusal, " +
        "not retried: the same history is refused again); truncating instead",
    );
    // One model call per compaction attempted: nothing retried the refused one.
    const attempted = [...log.matchAll(/\[loom\] compaction \d+ failed/g)].length;
    assertEquals(compactorCalls, attempted);
    assert(
      root.status === "parked" || root.status === "idle",
      "the refusal took the session with it",
    );
  } finally {
    await rollout.close();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
