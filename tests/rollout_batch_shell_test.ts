/**
 * batched tool calls and shell workers — the two slowest families.
 *
 * Split out of the single 4,000-line `rollout_test.ts` (129 tests, 71 s of a 94 s suite).
 * `deno test --parallel` splits across MODULES, so one module holding three quarters of the time
 * made parallelism worthless. Fixtures are shared — see `rollout_fixtures.ts`.
 */
import { DEFAULT_MAX_CONTEXT, Rollout } from "../loom/worker/rollout.ts";
import { ScriptedProvider } from "../loom/providers/scripted.ts";

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { AgentWorker } from "../loom/worker/agent.ts";
import { until } from "./poll.ts";
import {
  agentSaw,
  js,
  metas,
  metaText,
  run,
  terminalChild,
  textOf,
  ttlFloor,
} from "./rollout_fixtures.ts";
import { describeProcs, processesMatching, unusedSleepSeconds } from "./spawned.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
import { UNOWNED } from "../loom/worker/bridge.ts";

/**
 * The idle-flush interval the three withheld-prompt cases INJECT, in place of the shipped
 * `IDLE_FLUSH_MS` (5s, `loom/worker/shell.ts`).
 *
 * Each of those tests is a RATIO — flush before the stream closes, or flush while the process still
 * lives — and the shipped interval made every ratio cost seconds of wall clock: 12s of this file
 * between two tests. 400ms keeps every ordering with the same multiples and is still two orders of
 * magnitude above the pipe read it is racing (a `printf` fragment arrives in under a millisecond).
 *
 * What is NOT delegated: the shipped 5s itself. That number is a judgement about a wrongly split line
 * being silent corruption where a late prompt is merely late, it is argued where it is defined, and
 * `shell.ts` keeps it as the only default — the seam is `undefined` unless a test names it.
 */
const FLUSH_MS = 400;

/** Ticks in the burst that must outlive its parent — see the test that uses it. */
const TICKS = 60;

Deno.test("batch: FAST + FAST — both answer, nothing is promoted", async () => {
  // The WAIT IS THE DEFAULT here, deliberately, and shrinking it is what made this flake.
  //
  // Promotion is not driven by the clock: `look()` fires every `replWaitMs` and promotes an exec only
  // if a SIBLING has already answered (`#answeredThisTurn`). Measured: two batched execs finish 2 ms
  // apart at the median, 20 ms apart at the worst — so a `look` boundary landing inside that gap
  // promotes the second one, and the assertion below fails while the product is behaving correctly.
  // With `replWaitMs: 200` against a body costing ~90 ms cold (a fresh repl subprocess; 309 ms measured
  // under load) that boundary was reachable, and it fired 1 run in 30 loaded.
  //
  // The test's own precondition is "nothing outran its wait" — so the wait MUST exceed the body time
  // or the test is asserting something the product never promised. The default (`REPL_WAIT_MS`, 5 s)
  // guarantees it with 50x margin AND is the shipped configuration. It costs nothing: the wait is a
  // ceiling, not a delay, so the turn still ends when the bodies do — measured 176 ms median either
  // way, 0 promotions in 30 loaded runs (vs 1 at 200 ms).
  const { result } = await run([
    {
      tools: [
        { name: "repl_run", args: { code: "return 'A'" } },
        { name: "repl_run", args: { code: "return 'B'", name: "two", create: true } },
      ],
    },
    { final: "ok" },
  ], { rolloutTtlSec: 30 });
  const seen = agentSaw(result.transcript);
  assertStringIncludes(seen, "A");
  assertStringIncludes(seen, "B");
  assert(
    !metaText(result.transcript).includes("still running"),
    "nothing outran its wait, so nothing may be promoted",
  );
});

Deno.test("batch: SLOW + SLOW — one shared wait, and still no promotion", async () => {
  // The property the batching advice in the prompt actually promises: "two slow builds in different
  // repls cost one wait rather than two". Neither answers early, the queue is empty, so there is no
  // reason to hand the turn back and both are waited for. This is the case the sibling rule must NOT
  // break — it would turn one turn into two for no gain.
  //
  // Same reason as FAST + FAST above for taking the DEFAULT wait: this asserts that nothing is
  // promoted, and a `look` boundary inside the ~2 ms gap between the two siblings finishing is enough
  // to promote one. At `replWaitMs: 200` that fired 2 runs in 20; at the default, 0 in 30, with the
  // wall clock unchanged (741 ms median, 1027 ms worst — both far inside the 6 s bound below).
  const t0 = Date.now();
  const { result } = await run([
    {
      tools: [
        {
          name: "repl_run",
          args: { code: "await new Promise(r=>setTimeout(r,600)); return 'A'" },
        },
        {
          name: "repl_run",
          args: {
            code: "await new Promise(r=>setTimeout(r,600)); return 'B'",
            name: "two",
            create: true,
          },
        },
      ],
    },
    { final: "ok" },
  ], { rolloutTtlSec: 30 });
  const ms = Date.now() - t0;
  const seen = agentSaw(result.transcript);
  assertStringIncludes(seen, "A");
  assertStringIncludes(seen, "B");
  assert(
    !metaText(result.transcript).includes("still running"),
    "an empty queue and no sibling answer means WAIT, not promote",
  );
  assert(ms < 6000, `two 1.8s bodies must overlap in one wait, took ${ms}ms`);
});

Deno.test("batch: OVER THE BACKSTOP + slow — the hang guard promotes both", async () => {
  // `REPL_MAX_WAIT_MS` is the only thing that ends a wait when nothing is queued and nothing answers.
  // Exercised through the `replMaxWaitMs` seam because the real value is two minutes.
  const { result } = await run([
    {
      tools: [
        {
          name: "repl_run",
          args: { code: "await new Promise(r=>setTimeout(r,1000)); return 'A'" },
        },
        {
          name: "repl_run",
          args: {
            code: "await new Promise(r=>setTimeout(r,1000)); return 'B'",
            name: "two",
            create: true,
          },
        },
      ],
    },
    { final: "parking" },
    { final: "ok" },
  ], { replWaitMs: 200, replMaxWaitMs: 600, rolloutTtlSec: 40 });
  const meta = metaText(result.transcript);
  assertStringIncludes(
    meta,
    "still running",
    "the backstop must promote a body that never answers",
  );
  // Promotion is not cancellation: neither body was killed, so neither value is here yet.
  const seen = agentSaw(result.transcript);
  assert(!seen.includes("'A'"), "a promoted body keeps running; its value comes later");
});

Deno.test("batch: SLOW + SLOW with something QUEUED — the message promotes both", async () => {
  // The other wake reason, in a batch. Neither body answers, but a child reports, so the turn has
  // something to attend to and both are handed back. Single-call coverage of this exists above; the
  // batch case is what shares one window.
  const { result } = await run([
    {
      tools: [
        {
          name: "repl_run",
          args: {
            code: `${terminalChild()}
                   await new Promise(r=>setTimeout(r,1333)); return 'A'`,
          },
        },
        {
          name: "repl_run",
          args: {
            code: "await new Promise(r=>setTimeout(r,1333)); return 'B'",
            name: "two",
            create: true,
          },
        },
      ],
    },
    { final: "parking" },
    { final: "ok" },
  ], { replWaitMs: 200, rolloutTtlSec: 40 });
  assertStringIncludes(
    metaText(result.transcript),
    "still running",
    "a queued message is a reason to hand the whole batch back",
  );
});

Deno.test("batch: repl_run + wait — the fast value releases the parked wait", async () => {
  // A REGRESSION, and it was total: `wait` parks on the input queue, but a fast `repl_run`'s value
  // goes to its own tool result and never enters the queue. So nothing woke the wait, `Promise.all`
  // could not return the turn, and this exact case burned the whole 60s `rolloutTtlSec` while the
  // agent saw NOTHING — the value was in a finished reply that never got handed over.
  //
  // Asserted on wall clock as well as content, because content alone passes if the turn merely
  // arrives eventually: the defect was latency, so the bound is the assertion.
  const t0 = Date.now();
  const { result } = await run([
    {
      tools: [
        { name: "repl_run", args: { code: "return 'FAST'" } },
        { name: "wait", args: {} },
      ],
    },
    { final: "ok" },
  ], { replWaitMs: 200, rolloutTtlSec: 60 });
  const ms = Date.now() - t0;
  assertStringIncludes(agentSaw(result.transcript), "FAST", "the value must reach the agent");
  assert(ms < 20_000, `the wait must not hold the turn open (took ${ms}ms)`);
  assertStringIncludes(
    metaText(result.transcript),
    "same turn answered",
    "and the wait should say why it stopped waiting",
  );
});

Deno.test("shell: every line it prints WAKES the agent, while the agent is parked", async () => {
  // The whole reason this worker kind exists. `sh` runs inside an exec, so its output arrives once
  // with that exec's value; a scheduler ticking every N seconds has nothing to ride back on. Here the
  // agent starts a ticker, parks in `wait`, and is woken by a line from a process it is not running.
  const { result } = await run([
    js(`await startWorker.shell("ticker", "for i in 1 2 3; do echo tick-$i; sleep 0.3; done");
        return "started";`),
    { tool: "wait", args: { seconds: 10 } },
    { final: "heard it" },
  ], { rolloutTtlSec: 30, procBudget: 8 });

  const meta = metas(result.transcript);
  const waited = meta.find((m) => m.woke_for !== undefined)!;
  assertEquals(waited.woke_for, "a message", "a shell line ended the wait, not the timeout");
  assert(waited.waited_ms < 9000, `woken early, not at the cap: ${waited.waited_ms}ms`);

  // Labelled by the SPEAKER: `shell:ticker`, not `repl:`. A header naming the wrong source is worse
  // than a verbose one, which is why `Output` carries `source` at all.
  const seen = textOf(result.transcript, "user");
  assertStringIncludes(seen, "[loom] shell:ticker");
  assertStringIncludes(seen, "tick-1");
});

Deno.test("shell: stdin reaches the PIPE, and a live one must be purged", async () => {
  // Why a process beats `sh` for anything interactive: `sh` has no handle. `cat` echoes whatever is
  // written to it, so a round trip proves the pipe is real — and note this is a different mechanism
  // from `stdin` on a sub-agent, which pushes an input MESSAGE.
  //
  // The `stopWorker` at the end is not tidiness, it is the CONTRACT, and this test measured it: a process
  // that never exits keeps the rollout alive exactly as a live sub-agent does, so without the purge
  // this test sat out the full 30s TTL. Right for a scheduler you want to keep running; a trap for a
  // `cat` you forgot. Purging drops it to under a second.
  const t0 = Date.now();
  const { result } = await run([
    js(`await startWorker.shell("echoer", "cat");
        await workers.echoer.stdin("hello pipe");
        return "wrote";`),
    { tool: "wait", args: { seconds: 5 } },
    js(`await stopWorker("echoer"); return "purged";`),
    { final: "done" },
  ], { rolloutTtlSec: 30, procBudget: 8 });

  assertStringIncludes(textOf(result.transcript, "user"), "hello pipe");
  assert(Date.now() - t0 < 15_000, `a purged process must not hold the run: ${Date.now() - t0}ms`);
});

Deno.test("shell: a PROMPT with no newline arrives before the process exits", async () => {
  // The case the feature exists for, and the one it could not do. `#pipe` emits on `\n`, so a prompt —
  // `Password: `, `Continue? [y/N] `, `(gdb) `, `>>> ` — sat in `carry` for the process's whole life and
  // the agent saw nothing until exit. Verified before the fix: `printf "Password: "; sleep 3` reported
  // `logBytes: 0` at t+1.5s, then arrived fused with the rest at exit.
  //
  // Newline is the only boundary that works, which is why the fallback is a TIMER. Measured: a flush is
  // invisible (5 flushes arrived as 3 chunks — boundaries are not preserved by a pipe), and a chunk is
  // unrelated to lines (one 200 KB line arrived as 189 chunks of exactly 1024 B, none containing a
  // newline; 500 short lines arrived as 68 chunks, the first holding 7 lines). So idle time is the only
  // remaining evidence that a fragment was meant to be seen.
  const t0 = Date.now();
  const { result } = await run([
    // Prompts, then holds the line open well past the flush window without printing a newline.
    //
    // THE ORDERING IS THE TEST, and it is a ratio: flush < stream close < the agent's read window.
    // The idle flush fires first, the stream closes while the agent is still reading, and only that
    // order makes a DUPLICATE visible at all — an earlier version purged at 9s of a 12s sleep, so
    // the rollout ended before the stream closed and a second delivery had nowhere to land. Two
    // mutants survived because of it. At the shipped 5s flush the ratio cost 7s of wall clock
    // (5 < 7 < 12); injected at 400ms it is the same ratio for 1.4s (0.4 < 1 < 3).
    js(`await startWorker.shell("prompter", 'printf "Password: "; sleep 1');
        return "spawned";`),
    // 15s, not 3s: the ratio this test turns on is flush < stream close < the agent's read window,
    // and only the window is the test's to choose — a 3s window is 7x the flush interval and the
    // loaded machine delivered the flush later than that (measured 2026-10-09).
    { tool: "wait", args: { seconds: 15 } },
    { final: "done" },
  ], { rolloutTtlSec: 40, procBudget: 8, shellIdleFlushMs: FLUSH_MS });

  // The whole point: it arrived while the process was still running, not at exit.
  assertStringIncludes(
    textOf(result.transcript, "user"),
    "Password:",
    "an unterminated prompt must reach the agent while the process still lives",
  );
  assert(
    Date.now() - t0 < 20_000,
    `it must arrive on the idle flush, not by waiting out the process: ${Date.now() - t0}ms`,
  );
  // AND IT ARRIVED ON THE TIMER, not at the close: the run cannot have sat out the 3s read window,
  // which is what a flush that never fired would force. Measured at 1.4s, so the margin is 2x.
  // A CEILING THAT MOVED WITH THE WINDOW, not a stopwatch on this machine. It separates the two paths
  // — the live one ends the rollout at ~1.4s idle, a flush that never fired sits out the whole read
  // window — and at 2_800ms it was tripped by load: 3047ms in the 6-job AND the 8-job full runs of
  // 2026-10-09, the one test red in both, green when its file was re-run alone. The ratio is now
  // flush(400ms) < stream close(1s) < window(15s), and 10s still says the run did not sit it out.
  assert(
    Date.now() - t0 < 10_000,
    `the flush fires at ${FLUSH_MS}ms; sitting out the read window means it did not: ${
      Date.now() - t0
    }ms`,
  );
  // EXACTLY once. The idle flush has to CLEAR the buffer it emitted from, or the fragment is
  // delivered again when the stream closes — and for a channel carrying real messages a duplicate is
  // as bad as a drop. A presence assertion cannot see this: it passes either way, which is how the
  // mutation that leaves `carry` in place survived a first version of this test.
  const delivered = textOf(result.transcript, "user").split("Password:").length - 1;
  assertEquals(delivered, 1, "the flushed fragment must be delivered once, not re-sent at exit");
});

Deno.test("shell: the idle flush does not wait for the process to end", async () => {
  // The companion to the test above, and the pair is deliberate: the two mutants each needs are
  // different. Here the process OUTLIVES the agent's read window, so the only way the prompt can
  // arrive is the timer — removing `rearm()` or raising the interval fails this. The ratio is
  // flush < read window < process life: 5 < 9 < 12 at the shipped interval, 0.4 < 2 < 4 injected.
  // In the duplicate test the process ends INSIDE the window, which is the only ordering where a
  // second delivery at stream close has anywhere to land. Neither timing catches both.
  const { result } = await run([
    js(`await startWorker.shell("slowprompter", 'printf "Continue? [y/N] "; sleep 4');
        return "spawned";`),
    { tool: "wait", args: { seconds: 2 } },
    js(`await stopWorker("slowprompter"); return "purged";`),
    { final: "done" },
  ], { rolloutTtlSec: 40, procBudget: 8, shellIdleFlushMs: FLUSH_MS });

  assertStringIncludes(
    textOf(result.transcript, "user"),
    "Continue? [y/N]",
    "the flush must fire on idleness alone, with the process still running",
  );
  // IT ARRIVED ON THE TIMER, AND THE TRANSCRIPT ORDER IS THE ONLY WITNESS. Presence alone cannot tell
  // the two paths apart: `#pipe` ALSO delivers a leftover fragment when the stream closes, and the
  // purge below closes it — so a flush that never fires still puts "Continue?" in the transcript, and
  // this test passed with the interval raised to 24 hours (measured, on the version before this one, on
  // the version after it, and on `main`). What differs is WHEN: on the timer the prompt is a message the
  // agent receives during its wait, BEFORE the exec that purges the worker; on the close path it cannot
  // exist until the purge has killed the process, so it lands after that exec's result.
  const at = (pred: (m: { role?: string; content?: unknown }) => boolean) =>
    result.transcript.findIndex((m) => pred(m as { role?: string; content?: unknown }));
  const prompt = at((m) =>
    m.role === "user" && JSON.stringify(m.content).includes("Continue? [y/N]")
  );
  const purged = at((m) => m.role === "tool" && JSON.stringify(m.content).includes("purged"));
  assert(prompt >= 0, "the prompt must be in the transcript");
  assert(purged >= 0, "the purge must be in the transcript");
  assert(
    prompt < purged,
    `the prompt must arrive while the process is alive, not when the purge closes its stream: ` +
      `prompt at ${prompt}, purge at ${purged}`,
  );
});

Deno.test("shell: a fragment already delivered at close is not re-sent by a pending timer", async () => {
  // The third timing, and the one the other two cannot reach. Here the stream closes BEFORE the 5 s
  // timer fires: `#pipe`'s final `if (carry) onLine(carry)` delivers the fragment at close, and the
  // timer armed when that fragment arrived is still pending. Without the `finally { disarm() }` it
  // fires afterwards, finds `carry` untouched by the close path, and delivers the same text a second
  // time. Found by mutation testing — it survived both other tests, because in each of those the
  // timer had already fired and cleared `carry` before the stream ended.
  const { result } = await run([
    js(`await startWorker.shell("brief", 'printf "bye"; sleep 1');
        return "spawned";`),
    // Long enough to outlast the 5 s timer, so a stray second delivery has somewhere to land.
    { tool: "wait", args: { seconds: 9 } },
    { final: "done" },
  ], { rolloutTtlSec: 40, procBudget: 8 });

  const seen = textOf(result.transcript, "user");
  assertStringIncludes(seen, "bye");
  assertEquals(
    seen.split("bye").length - 1,
    1,
    "the close path delivered it; a pending timer must not deliver it again",
  );
});

Deno.test("shell: a shell worker costs ONE process, not a sub-agent's budget", async () => {
  // Reported from the status line: one repl and one shell worker read `procs 3/24`. The shell worker
  // was charged `DEFAULT_SUB_BUDGET` like a sub-agent, but that budget exists to leave a sub-agent room
  // to run code, mount what it needs AND delegate, and a shell worker can do none of those —
  // `replCount` is 0 for it and it has no spawn verb, so every slot past the first was reserved for a
  // process that could not exist.
  //
  // A COST is a HARNESS fact, and it is read from both ends because there is no listing verb to read a
  // record through: the record's own `procBudget`, and what the parent was CHARGED while the worker was
  // live — `procs_free` in the meta of the exec that spawned it. `sleep 2` and no purge, where this used
  // to sleep 30 and purge: the worker has to be gone for the run to end, and one that ends BY ITSELF
  // leaves its record behind for the harness to read, where a purge would have dropped it.
  const { result, rollout } = await run([
    js(`await startWorker.shell("counter", "sleep 2");
        return "spawned";`),
    { tool: "wait", args: { seconds: 8 } },
    { final: "done" },
  ], { rolloutTtlSec: 30, procBudget: 8 });

  const counter = [...rollout.workers.values()].find((w) => w.name === "counter");
  assert(counter, "a finished shell worker is still a record");
  assertEquals(
    counter.describe().procBudget,
    1,
    "a shell worker reserves one process — the one it owns",
  );
  // 8, less the agent's own repl, less the ONE slot the worker holds. Charged like a sub-agent
  // (DEFAULT_SUB_BUDGET) this reads 4, which is the defect.
  const spawned = metas(result.transcript).find((m) => m.procs_free !== undefined);
  assertEquals(spawned?.procs_free, 6, "the parent was charged exactly one slot for it");
});

Deno.test("shell: a burst's lines all arrive, whole, in at most one message per line", async () => {
  // WHAT THIS CAN AND CANNOT PIN (owner's ruling, 2026-11-11: 红的门要么修好要么删).
  //
  // The property this case used to assert — `printf 'a\nb\nc\n'` arrives as ONE message — is an
  // accident of the OS, not a promise `#say` makes: a message is one per READ, and a read boundary is
  // not ours. MEASURED on this Mac 2026-11-11: 400 spawns of `sh -c "printf 'a\nb\nc\n'"`, 200 idle and
  // 200 with ten CPU burners running, EVERY one arrived in a single chunk — the premise usually holds,
  // which is exactly why it looked safe. "Usually" is not a gate: a machine loaded enough to split that
  // 6-byte write reds this case for a condition the product never claimed, and it did (2026-11-11, in
  // the full `--parallel` suite). `#say` batches what ONE read handed over and cannot wait for more
  // (the reason is argued at `#pipe`), so the message count is 1..3 here and the honest assertion is
  // the invariant around it:
  //
  //   every line arrives, in order, exactly once, and no message ever splits a line
  //
  // which is what `#pipe`'s newline boundary really guarantees. Asserted as the JOIN of the messages'
  // payloads being exactly "a\nb\nc": a split at a line boundary re-joins to the same text, while a
  // fragment, a lost line, a duplicated line or a reordering does not.
  //
  // WHAT THIS NO LONGER TESTS, said plainly: that a burst IS one message. Nothing outside the reader
  // can drive a read boundary, so a per-line `#say` and a per-read `#say` are indistinguishable here —
  // this case now catches a LOST, DUPLICATED, REORDERED or SPLIT line, not a chatty header.
  //
  // WHAT IS DELIBERATELY NOT CHANGED HERE: `#say` itself. A ~10ms coalescing window would turn "a burst
  // is one message" from a read accident into a product decision and make it assertable again —
  // proposed to the lead, not taken, because it changes every shell worker's delivery (a burst's lines
  // up to 10ms later, and a parked `wait` wakes up to 10ms later) and the owner has not asked for it.
  const { result } = await run([
    js(`await startWorker.shell("burst", "printf 'a\\nb\\nc\\n'"); return "started";`),
    // The agent must be PARKED for the lines to arrive as their own messages rather than being
    // collected by the next exec’s return value.
    { tool: "wait", args: { seconds: 10 } },
    { final: "done" },
  ], { rolloutTtlSec: 30, procBudget: 8 });

  // An output message is a header block (`[loom] shell:<name>\n`) followed by the lines it carried —
  // one message per READ — so the payloads are the blocks after the header. Matched on the exact header
  // text: a bare `shell:burst` also begins the EXIT HANDOFF (`shell:burst exited code=0`), which is a
  // different message and must not be counted as output.
  // deno-lint-ignore no-explicit-any
  const transcript = result.transcript as any[];
  const payloads: string[] = transcript
    .filter((m) => m.role === "user" && Array.isArray(m.content))
    .filter((m) => m.content[0]?.type === "text" && m.content[0].text === "[loom] shell:burst\n")
    .map((m) =>
      m.content.slice(1).filter((b: { type: string }) => b.type === "text").map((
        b: { text?: string },
      ) => b.text ?? "").join("")
    );
  assertEquals(
    payloads.join("\n"),
    "a\nb\nc",
    "every line of the burst must arrive once, whole and in order; got " + JSON.stringify(payloads),
  );
  // THE BOUND ON SPLITTING: one message per read, and one read cannot produce more messages than there
  // are lines in it — so three lines are 1..3 messages, never "one each" plus a fragment.
  assert(
    payloads.length <= 3,
    `a three-line burst must never need more than three messages, got ${payloads.length}: ` +
      JSON.stringify(payloads),
  );
  // The handoff is a separate message and still expected.
  assertStringIncludes(textOf(result.transcript, "user"), "shell:burst exited code=0");
});
Deno.test("shell: purging it kills what the command started, not just the shell", async () => {
  // The command runs under `/bin/sh -c`, so the program is a grandchild and anything it backgrounds is
  // deeper again. SIGKILL cannot be caught, so the shell cannot forward it: before this was fixed the
  // grandchildren were reparented to init (`ppid` 1, measured) and ran on. A real session accumulated
  // nine orphaned MCP servers that way.
  //
  // The payload is a SCRIPT FILE, not an inline command line. Two traps, both hit while writing this:
  // an inline `sh -c '…'` is parsed by /bin/sh twice (loom's, then its own) and the quotes collapse,
  // and macOS `sleep` rejects a second argument, so the marker-as-argument trick exits 1 immediately —
  // leaving nothing running and a green assertion that measured nothing.
  const marker = `loomorph${crypto.randomUUID().slice(0, 8)}`;
  const script = await Deno.makeTempFile({ prefix: marker, suffix: ".sh" });
  /**
   * THE DURATIONS ARE RANDOM PER RUN, and that is this test's identity rather than a flourish.
   *
   * `sleep 447` / `sleep 448` were "distinctive durations: `pgrep` must match these and nothing else on a busy
   * machine" — a claim about OTHER PROCESSES that nothing enforces. Two agents running this same file at once
   * match each other, and the early return below then reports GREEN having measured nothing. macOS `sleep`
   * takes no second argument (the comment above is that trap), so the seconds are the only place an identity
   * can go: two adjacent numbers nobody else will be sleeping for.
   */
  // Ending in 0, so the pair is `<prefix>0` and `<prefix>1` and ONE bracket expression matches both — the same
  // shape as the `44[78]` it replaces, which is what keeps the in-repl `pgrep` below a one-liner. CHECKED to be
  // unused, because a stray from an earlier run collides otherwise: two such orphans, four hours old, were on
  // this machine when this was written.
  const secs = await unusedSleepSeconds(40_000, 900, 10, 1);
  await Deno.writeTextFile(script, `#!/bin/sh\nsleep ${secs} &\nsleep ${secs + 1}\n`);
  await Deno.chmod(script, 0o755);
  /** Both sleeps in one pattern: `sleep 4123[01]` matches 41230 and 41231 and nothing anybody else is running. */
  const pattern = `sleep ${secs / 10}[01]`;
  // OURS BY IDENTITY, not by tree: a grandchild that survives its shell is REPARENTED, which is the whole bug
  // this test is about, so the scan must still see it after it leaves our tree (`tests/spawned.ts`).
  const alive = async () => (await processesMatching(new RegExp(pattern))).length;

  try {
    // NOT AN EARLY RETURN ANY MORE. This used to be `if (await alive() > 0) return`, a silent GREEN whenever
    // anything else on the machine was sleeping for 447 seconds — and with two agents running this file at
    // once, that was each other. The duration is unique to this run now, so a match before it starts would be a
    // leak from a previous run of this very test, which is worth failing on rather than skipping.
    assertEquals(
      await alive(),
      0,
      "nothing should be sleeping for " + secs + "s before this test starts it",
    );
    const { result } = await run([
      js(`await startWorker.shell("orphans", "${script}");
          return "spawned";`),
      // POLL FOR THE GRANDCHILDREN, inside the repl, instead of assuming 1300ms was enough to start
      // them. This is the test's real precondition — a purge with nothing running below the shell
      // proves nothing — and it used to be a number rather than a check.
      //
      // `String.fromCharCode(10)` FOR THE NEWLINE, which is the convention in tests/README.md and not
      // decoration. Both wrong versions of this poll are worth knowing: `split("\n")` inside a TS
      // template literal is a REAL newline, so the repl body was a syntax error; and `pgrep -c` does not
      // exist on macOS, which exits 2 with a usage message and counts nothing. Each one left the exec
      // returning no value, nothing purged, and the run sitting out the 300s hang backstop — and the
      // FIRST of them still PASSED, because `agentSaw` carries the assistant's own tool-call arguments
      // and the source it submitted contains `return "purged"`. Hence both fixes: no newline in the
      // payload, and an assertion below that reads the exec's RESULT rather than what it was asked to do.
      js(`const running = async () => {
            const o = await new Deno.Command("pgrep", { args: ["-f", "${pattern}"] }).output();
            const s = new TextDecoder().decode(o.stdout).trim();
            return s ? s.split(String.fromCharCode(10)).length : 0;
          };
          const by = Date.now() + 10000;
          while (await running() < 2 && Date.now() < by) {
            await new Promise((r) => setTimeout(r, 25));
          }
          if (await running() < 2) return "NOT STARTED: nothing ran under the shell worker";
          await stopWorker("orphans");
          return "purged";`),
      { final: "done" },
    ], { rolloutTtlSec: 40, procBudget: 8 });
    // The exec's own VALUE, not `agentSaw`: it arrives as this call's tool result, or as a
    // `[loom] repl:` message if it was promoted, so both sides are read. And the check RAN — an exec
    // that dies on a SyntaxError reports through the meta, which is where that is visible.
    const said = textOf(result.transcript, "tool") + textOf(result.transcript, "user");
    assert(
      !metaText(result.transcript).includes("error"),
      "the purge exec must not have failed: " + said,
    );
    assertStringIncludes(said, "purged", "the purge ran and said so: " + said);

    // POLLED, not slept: a SIGKILLed grandchild is reaped asynchronously, so the old fixed 2.5s was a
    // guess at the reap on an idle machine AND the slowest part of this test. The claim is identical —
    // every descendant is gone — and it now fails saying how many were left.
    await until(
      "every descendant of the purged shell worker to be gone",
      async () => await alive() === 0,
      async () => (await alive()) + " process(es) matching '" + pattern + "' are still running",
      5_000,
    );
  } finally {
    // PKILL ONLY THIS RUN'S SLEEPS. `-f "sleep 44[78]"` would have reaped a neighbouring agent's processes
    // from this test's `finally` — the same machine-global pattern as the scan, with a kill on the end of it.
    await new Deno.Command("pkill", { args: ["-f", pattern] }).output().catch(() => {});
    await Deno.remove(script).catch(() => {});
  }
});

Deno.test("shell: it exits with a handoff, and its finished RECORD still says what it ran", async () => {
  const { result, rollout } = await run([
    js(`await startWorker.shell("quick", "echo one; echo two");
        return "spawned";`),
    // THE STATUS IS ASKED UNTIL IT IS `exited`, not read once after a fixed wait (2026-12-19: under the
    // full suite the 5 s wait returned while the worker was still `running`). The cap is the hang
    // detector - the loop itself is driven by the answer.
    js(`for (let i = 0; i < 200; i++) {
      const s = await workers.quick.status();
      if (s === 'exited') return 'status=' + s;
      await new Promise((r) => setTimeout(r, 50));
    }
    return 'status=' + (await workers.quick.status());`),
    { final: "done" },
  ], { rolloutTtlSec: 30, procBudget: 8 });

  // The LINES, asserted where they actually arrive: a shell worker's stdout is a MESSAGE, not a tool
  // result. These read `agentSaw` before, and passed for the wrong reason — the listing echoed the
  // COMMAND back ("echo one; echo two"), so "one" and "two" were in the tool result whether or not a
  // single line had been delivered.
  const user = textOf(result.transcript, "user");
  assertStringIncludes(user, "one", "its stdout reaches the agent as a message");
  assertStringIncludes(user, "two", "both lines, not just the first");
  // A handoff when it ends — the same event a sub-agent's finish produces, so `wait` and the
  // quiescence rules need no special case for a process.
  assertStringIncludes(user, "[loom] shell:quick exited");
  const seen = agentSaw(result.transcript);
  // What the AGENT can still see of a finished app, and all it can: its status, addressed by NAME.
  assertStringIncludes(seen, "status=exited", "a finished app still answers status() by name");
  // The RECORD is the harness's view now that there is no listing verb, and it outlives the process:
  // still there after the exit, and it says WHAT it was running. (There is no exit `code` on either
  // side — `Describe` has no such field, and the old listing read `p.code ?? null` and never asserted
  // it; the code is carried by the handoff above.)
  const quick = [...rollout.workers.values()].find((w) => w.name === "quick");
  assert(quick, "a finished shell worker is still a record");
  const d = quick.describe();
  assertEquals(d.status, "exited");
  assertEquals(d.cmd, "echo one; echo two", "the record says WHAT it was running");
});

Deno.test("shell: refused when subprocesses are denied", async () => {
  // Same capability as `sh`, so the same flag. Granting subprocesses only through an exec while a
  // worker could spawn them freely would be a hole in one flag rather than two features.
  const { result } = await run([
    js(`try { await startWorker.shell("x", "echo hi") } catch (e) { return "NO: " + e.message }`),
    { final: "ok" },
  ], { allowSh: false, procBudget: 8 });
  const seen = agentSaw(result.transcript);
  assertStringIncludes(seen, "NO:");
  assertStringIncludes(seen, "--no-repl-sh");
});

// ── workers ──────────────────────────────────────────────────────────────────

Deno.test("load: a namespace SURVIVES a catalogue push", async () => {
  // Found by reading `case "catalogue"`, when one namespace held both kinds: the push REPLACED the object,
  // so starting a server after a load wiped the loaded namespace and the agent watched its own tool vanish
  // for no reason. `tracking:tools-and-workers-split` makes it structural — a push rebuilds `g.workers`
  // and cannot reach `g.tools` at all — and this test is what says so from the agent's side.
  const workdir = await scratchDir("loom-loadcat-");
  await Deno.writeTextFile(`${workdir}/t.ts`, "export const mine = () => 'still mine';");
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    workdir,
    task: "go",
    rolloutTtlSec: ttlFloor(20),
    provider: new ScriptedProvider([
      // Held open, so the mount below lands BETWEEN this exec and the next rather than racing it.
      {
        tool: "repl_run",
        args: {
          code: `const added = await loadTools("local", "t.ts");
                 await new Promise((r) => setTimeout(r, 1500));
                 return added;`,
        },
      },
      {
        tool: "repl_run",
        args: { code: "return [tools.local.mine(), help(workers)].join(' | ')" },
      },
      { final: "ok" },
    ]),
  });
  try {
    // Mount AFTER the repl exists, which is what re-pushes the catalogue to it.
    const run1 = rollout.run();
    await new Promise((r) => setTimeout(r, 400));
    rollout.bridge.mount("weather", [{
      server: "weather",
      name: "forecast",
      fn: () => "sunny",
      inputSchema: { type: "object" },
      // deno-lint-ignore no-explicit-any
    }] as any, UNOWNED);
    for (const w of rollout.workers.values()) {
      if (w.kind === "agent") (w as AgentWorker).setCatalogue(rollout.bridge.catalogue(UNOWNED));
    }
    const res = await run1;
    const seen = textOf(res.transcript, "tool") + textOf(res.transcript, "user");
    assertStringIncludes(seen, "still mine", "the loaded namespace survived the push");
    assertStringIncludes(seen, "workers.weather: mcp", "and the mounted server arrived");
  } finally {
    await rollout.close();
  }
});

/**
 * The two lifecycle guards in `ShellWorker`, each pinned by REACHING the state it guards.
 *
 * Both were mutation-test survivors: deleting either kept the whole suite green, so they read as
 * protection nothing could show firing. Neither is dead code — instrumenting them proved each fires,
 * and these are the two situations that do it.
 */
Deno.test("shell: a burst is not pushed into a parent that has already gone terminal", async () => {
  // The reachable shape, found by instrumenting the guard: a SUB-AGENT spawns a chatty shell worker
  // and then spends its last step. The sub-agent goes `exited` while its child is mid-burst, so
  // `#say` is called with a terminal parent — measured as `say-guard fired: parent=exited`.
  //
  // Without the guard the lines are pushed into the queue of a worker whose loop will never read
  // again: silent growth, and the log is where the output actually survives. Asserted on the LOG,
  // which is the guard's own promise ("nobody will read it; the log has it").
  const { rollout } = await run([
    js(`await startWorker.agent("mid", ".", "CHILDTASK", { procBudget: 4});
        return "spawned";`),
    { tool: "wait", args: { seconds: 2 } },
    { final: "done" },
  ], {
    rolloutTtlSec: 30,
    procBudget: 12,
    replWaitMs: 300,
    routes: {
      CHILDTASK: [
        // A BURST THAT OUTLIVES ITS PARENT, which is the state the guard exists for: `TICKS` ticks at
        // 50ms is ~3s of chatter against a sub-agent that spends its two scripted turns in well under
        // a second, and the ordering is ASSERTED below rather than assumed. It used to be 80 ticks at
        // 100ms — the same ordering with a 10x margin nobody needed, and 9s of suite time.
        //
        // NOT shorter than the parent, and not bounded by the root's read window either: a live shell
        // worker keeps the RUN alive, so the burst always runs to completion and "how many ticks
        // reached the log" cannot witness anything. The timestamps can.
        js(
          `await startWorker.shell("chatty", 'for i in $(seq 1 ${TICKS}); do echo tick-$i; sleep 0.05; done');
            return "up";`,
        ),
        js(`return "second turn, budget now spent";`),
      ],
    },
  });
  const mid = [...rollout.workers.values()].find((w) => w.name === "mid");
  const chatty = [...rollout.workers.values()].find((w) => w.name === "chatty");
  assert(mid, "the sub-agent must exist");
  assert(chatty, "the shell worker must exist");
  // THE PRECONDITION: the parent really did go terminal. Without this the test proves nothing,
  // because a live parent takes the other branch and the guard is never consulted.
  assert(mid.terminal, `the parent must be terminal, was ${mid.status}`);
  // Its output survived where the guard says it does, and the parent's queue was not grown after
  // it stopped reading: every message it holds was pushed while it was still live.
  const log = await Deno.readTextFile(join(chatty.logDir, "stdout"));
  assertStringIncludes(log, "tick-1");
  const queued = mid.inputQueue.drain();
  for (const m of queued) {
    assert(
      m.at <= (mid.lastHandoff?.at ?? Infinity),
      "nothing may be queued into a parent after its final handoff",
    );
  }
  // WHAT THIS FILE CANNOT WITNESS, measured rather than assumed, 2026-09-24: deleting the terminal
  // check from `#say` — the guard this test is named for — keeps the whole file green, on `main` and
  // here alike. Two structural reasons, both found while shortening the burst:
  //
  //   - `mid.inputQueue` is EMPTY by the time a test can look (measured: 0 messages, 60 ticks in the
  //     log), so the loop above iterates zero times whatever the product does;
  //   - a parent cannot hand off while a worker of its own is alive, so `mid.lastHandoff.at` is 31ms
  //     AFTER the burst ended (measured) — "queued past the final handoff" is unreachable in this
  //     scenario even if something were queued.
  //
  // It is left in place and left honest rather than deleted: the assertions it DOES carry (the parent
  // really went terminal, the output really survived in the log) are the guard's other promise, and a
  // reader should not believe the queue loop is protecting anything. Making the guard's own firing
  // observable needs a counter on `#say` — a seam, not a longer sleep, and out of scope for a
  // perf change. The burst is 60 ticks at 50ms instead of 80 at 100ms because nothing here depends on
  // it being long: 9s -> 3s.
  const said = (log.match(/tick-/g) ?? []).length;
  assertEquals(
    said,
    TICKS,
    "the whole burst survived in the log, which is what the guard promises",
  );
});

Deno.test("shell: a worker purged mid-run does not emit a second, contradictory handoff", async () => {
  // The other guard: `#run` awaits the command, then calls `finish()`. `purge()` already stopped the
  // worker (`stopped`), so without the `this.terminal` check `#run` would report `exited`/`failed`
  // over the top of it. Measured as `finish-guard fired: stopped`.
  //
  // `Worker.finish()` has its own terminal check, so the effect is invisible in the handoff COUNT —
  // which is why this asserts the STATUS instead: a purged worker must stay `stopped`, not be
  // relabelled by its own exit racing the purge.
  // THE MARKER IS WHAT MAKES THE SCAN BELOW OURS, and it is unique per run. A trailing `#` comment lands in
  // the shell's argv and changes nothing it does — see `processesMatching` in tests/spawned.ts for the gate
  // this went red on: `seq 1 60` is how everybody writes a bounded loop, so the old scan matched a
  // NEIGHBOURING AGENT's polling loop and failed a branch that was fine.
  const marker = `loomtick${crypto.randomUUID().slice(0, 8)}`;
  const { rollout } = await run([
    js(`await startWorker.shell("chatty",
          'for i in $(seq 1 60); do echo tick-$i; sleep 0.1; done # ${marker}');
        return "up";`),
    // Purge WHILE it is still printing: the command has ~6s to run and this fires at 700ms.
    js(`await new Promise((r) => setTimeout(r, 700));
        await stopWorker("chatty");
        return "purged";`),
    { final: "done" },
  ], { rolloutTtlSec: 30, procBudget: 8, replWaitMs: 300 });
  // The record is gone from the tree (that is what purge does), so the assertion is that the run
  // completed and nothing survived it — a second handoff from a purged worker would have gone to a
  // parent that had already read its last message.
  const shells = [...rollout.workers.values()].filter((w) => w.kind === "shell");
  assertEquals(shells.length, 0, "the purged worker's record must be gone");
  // AND NOTHING IT STARTED OUTLIVED IT. Matched on this run's own marker rather than on the machine, and
  // deliberately NOT limited to our surviving tree: a process that outlives its parent is reparented to init,
  // so a tree-only scan would be blind to the very leak this asserts about (`processesMatching` says more).
  const survivors = await processesMatching(marker);
  assertEquals(
    survivors.length,
    0,
    "no descendant may survive the purge:\n" + describeProcs(survivors),
  );
});

/**
 * The field was DECLARED on both sides and sent by neither.
 *
 * `Worker.kind` is abstract, so every subclass has always named itself, and `session.ts` branches on it
 * — but `describe()` never emitted it, while the repl's copy of the same shape declared `kind: string`.
 * So repl code reading `w.kind` got `undefined` with no error, and the only remaining clue to what a
 * record described was which optional fields it carried (`cmd` for a process, `usage` for an agent),
 * an inference the design wants deleted rather than extended to every kind.
 *
 * BOTH kinds in one run, because a test with one kind in it passes on a hardcoded string.
 *
 * The listing this used to be asserted through is gone, and the claim split in two rather than shrinking
 * to fit. What the AGENT reads is `help(workers)` — the inventory, one line per worker, naming its kind —
 * but that kind comes from the repl's own `workerMeta`, so it would pass with `describe()` silent again. The
 * EMISSION, which is the defect, is therefore asserted where it now lives: on the record.
 */
Deno.test("help(workers) names each worker's KIND, and describe() is what emits it", async () => {
  const { result, rollout } = await run([
    js(`await startWorker.shell("proc", "echo tick");
        await startWorker.agent("kid", ".", "CHILDTASK: nap");
        return help(workers);`),
    { final: "done" },
  ], {
    rolloutTtlSec: 30,
    procBudget: 8,
    routes: { CHILDTASK: [{ final: "napped" }] },
  });
  const seen = agentSaw(result.transcript);
  // The INVENTORY: worker, kind, one line each — an agent that started both can tell them apart.
  assertStringIncludes(seen, "workers.kid: agent", "a sub-agent names its kind in the inventory");
  assertStringIncludes(seen, "workers.proc: shell", "and so does a shell worker");
  // THE FIELD ITSELF, on the wire the harness serves: `kind` was declared on both sides and sent by
  // neither, and `help(workers)` cannot show that — it reads the repl's own record of what it started.
  const named = (n: string) => [...rollout.workers.values()].find((w) => w.name === n);
  const proc = named("proc"), kid = named("kid");
  assert(proc && kid, "both children must exist");
  assertEquals(
    proc.describe().kind,
    "shell",
    "undefined here is the field declared and never sent",
  );
  assertEquals(kid.describe().kind, "agent", "undefined here is the field declared and never sent");
  // ...and the one field the inventory does not carry, which is why the record still earns its place.
  assertEquals(proc.describe().cmd, "echo tick", "a process record says WHAT it is running");
  assertEquals(kid.describe().cmd, undefined, "an agent has a task, not a command");
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
