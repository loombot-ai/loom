/**
 * A TASK RUN WHOSE LAST TURN IS ANSWERED ENDS — even while a repl exec of its own, or a CHILD it
 * delegated to, is still going.
 *
 * THE SHAPE, measured 2026-10-19 through the real CLI (`loom/main.ts`, a scripted provider):
 *
 *   1. turn 1 runs `repl_run` with a body that never settles. It outruns its wait window and is
 *      PROMOTED — the turn is handed back and the model is told "its output will arrive as messages".
 *   2. the model gives its final answer ("done"), which reaches `conversation.jsonl`.
 *   3. `read()` then parks, because `endOnIdle` ends a task-mode root only when it is IDLE, and `idle`
 *      requires `!hasLiveWork` — which a promoted exec is, deliberately (its value must be able to wake
 *      the run for one more turn). A body that never settles sends no message, so nothing could wake it.
 *
 * The run was still alive at 200s with its answer on disk, and the only thing left was `--task-ttl`
 * (3600s) — which then reports `timed_out`, exit 1, for a run that had answered. An hour of wall clock
 * for a trial a gym pays for, scored as a failure. The fix is the QUIESCENCE GRACE (`Worker.read()`).
 *
 * EVERY TEST HERE IS BOUNDED, and that is not decoration: this defect's own failure mode is "the
 * process never returns", so an unbounded assertion here would be the bug wearing a test's clothes.
 * Each one fails on a clock it names — the run's own `rolloutTtlSec`, or `--task-ttl` — rather than
 * hanging.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { childEnv, killTree } from "./spawned.ts";
import { RoutedProvider, run, type Step, testProvider } from "./rollout_fixtures.ts";
import { until } from "./poll.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const root = fromFileUrl(import.meta.resolve("../"));

/** The grace both tests run under. Short enough to be free, long enough to be a window. */
const GRACE_MS = 400;

/** `p`, or `ms` elapsing, whichever is first — so a pipe a descendant holds open fails an assertion instead of hanging. */
async function within(p: Promise<unknown>, ms: number): Promise<void> {
  let bound: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([p, new Promise((r) => bound = setTimeout(r, ms))]);
  clearTimeout(bound);
}

Deno.test("a task run whose last turn is answered ends while its own exec is still going", async () => {
  const said: string[] = [];
  const real = console.error;
  console.error = (...a: unknown[]) => void said.push(a.map(String).join(" "));
  // THE STATE AT THE MOMENT THE LOOP ENDED, read before `close()`: after it, the repls are gone and the
  // assertion below could not tell "the run ended while the exec was going" from "the exec finished first
  // and the run ended normally" — a test that would pass for the wrong reason.
  let replsWhenTheLoopEnded: { name: string; running: boolean }[] | undefined;
  try {
    const { result, rollout } = await run([
      {
        tool: "repl_run",
        args: { code: "await new Promise(() => {}); return 'never';", name: "slow", create: true },
      },
      { final: "done" },
    ], {
      replWaitMs: 100,
      // The hang backstop SHORT, so the exec is promoted at 300ms rather than at `REPL_MAX_WAIT_MS`
      // (120s). What is pinned is the ending, not the wait window, and 120s of promotion is not a test.
      replMaxWaitMs: 300,
      afterStart: (worker) => {
        void worker.done.then(() => {
          replsWhenTheLoopEnded = worker.repls.map((r) => ({ name: r.name, running: r.running }));
        });
      },
      // THE RED BOUND, through `rollout:` rather than the named option, because the fixture FLOORS a
      // named `rolloutTtlSec` to 300s ("a backstop, not a deadline") — and this one IS a deadline: with
      // the grace not firing, this clock is what ends the run, at the run's failure rather than in it.
      rollout: { rolloutTtlSec: 20, quiesceGraceMs: GRACE_MS },
    });

    // The clock must NOT be what ended this. A run that needed its own TTL has, by definition, thrown
    // away the answer it had already produced (exit 1, `timed_out`) — which is the defect.
    assertEquals(
      result.timedOut,
      false,
      "the run ended on its own clock instead of on its answer — the park was never released",
    );
    assertEquals(result.exitCode, 0, "an answered run is exit 0, however its exec ended");
    assertEquals(result.finalText.trim(), "done", "the answer the run had already produced");
    // ...and it really was still going, or the two assertions above are about a run that had nothing left.
    assertEquals(
      replsWhenTheLoopEnded,
      [{ name: "slow", running: true }],
      "the exec must still be mid-exec when the loop ends, or nothing was pinned",
    );
    assertStringIncludes(
      said.join("\n"),
      "repl:slow",
      "what the run left running must be named on the way out: " + JSON.stringify(said),
    );
    // AND THE TREE WENT WITH IT. `run()` returns only after `close()`, which is the fixture's `finally`
    // — the same path `main.ts` takes (`session.close()` in ITS `finally`) — so the abandoned exec's
    // process is gone rather than left behind the way a killed run leaves one.
    assertEquals(rollout.root?.repls.length, 0, "close() stops what the run left");
  } finally {
    console.error = real;
  }
});

Deno.test("cli: the answered run exits while an exec is still going, and says what it left", async () => {
  // THE SAME CLAIM, THROUGH THE REAL ENTRY POINT, because "the process returns" is the whole of the
  // card and no in-process test can observe it: `main.ts` awaits `session.close()` and then
  // `Deno.exit()`, so one promise nobody settles anywhere in that chain is a process that lives for an
  // hour. `LOOM_QUIESCE_GRACE_MS` is the only door a SPAWNED loom has to a shorter grace — the same
  // reason and the same shape as `LOOM_QUIT_GRACE_MS` (`session.ts`).
  const workdir = await scratchDir("loom-answered-cli-");
  const home = join(workdir, "home");
  await Deno.mkdir(home, { recursive: true });
  const script = join(workdir, "script.json");
  // TWO CALLS IN ONE TURN, and the fast one is what promotes the slow one (`#answeredThisTurn`): with a
  // single exec nothing hands the turn back, so it would sit out the full 120s wait window. This is
  // `rollout_e2e_repl_test.ts`'s proven fixture, at the CLI's own 5s look.
  await Deno.writeTextFile(
    script,
    JSON.stringify([
      {
        tools: [
          { name: "repl_run", args: { code: "return 'FAST'" } },
          {
            name: "repl_run",
            args: {
              code: "await new Promise(() => {}); return 'never'",
              name: "slow",
              create: true,
            },
          },
        ],
      },
      { final: "DONE" },
    ]),
  );
  const child = new Deno.Command(Deno.execPath(), {
    args: [
      "run",
      "-A",
      join(root, "loom", "main.ts"),
      "do the thing",
      "--provider",
      "scripted:" + script,
      // THE RED BOUND. Post-fix the run is over in seconds; pre-fix the TTL is the only thing that ends
      // it, and it ends it as a TIMEOUT (exit 1) with the answer already on stdout. 30s leaves the
      // healthy path — a cold start, a 5s look, the grace, close — several times its cost even loaded.
      "--task-ttl",
      "30",
    ],
    cwd: workdir,
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
    // `childEnv` pins the knobs a sibling file moves and gives the child its own HOME, so nothing here
    // can reach the real `~/.loom`. The caller's keys win, so the grace below is the one used.
    env: childEnv({ HOME: home, LOOM_QUIESCE_GRACE_MS: String(GRACE_MS) }),
  }).spawn();
  // BOTH PIPES ARE READ, and as they arrive: an unread pipe is one way to wedge a child, and awaiting EOF
  // would make an assertion message wait for the process this test has not finished with.
  let out = "";
  let err = "";
  const drain = (s: ReadableStream<Uint8Array>, keep: (t: string) => void) =>
    s.pipeTo(new WritableStream({ write: (b) => keep(new TextDecoder().decode(b)) })).catch(
      () => {},
    );
  const drained = Promise.all([
    drain(child.stdout, (t) => out += t),
    drain(child.stderr, (t) => err += t),
  ]);
  const said = () => `stdout: ${JSON.stringify(out.slice(0, 300))}\nstderr: ${err.slice(-600)}`;
  try {
    // THE OUTER BOUND, so a run that never returns is a FAILED TEST and not a hung suite: it is above
    // the TTL by enough that the TTL, not this, is what ends a red — and the message says which.
    const code = await Promise.race([
      child.status.then((s) => s.code),
      new Promise<null>((r) => setTimeout(() => r(null), 45_000)),
    ]);
    if (code === null) {
      await killTree(child);
      throw new Error("the run did not exit within 45s of --task-ttl 30 — it is wedged: " + said());
    }
    // THE PIPES TO EOF before reading them: `status` can settle before the last chunk is drained, and
    // under the suite's load this read `stdout: ""` from a run that had printed DONE and exited 0
    // (2026-12-18, once the quit got fast enough to exit right after the write). Bounded, so a
    // descendant that kept the pipe open fails the assertion below rather than hanging the test.
    await within(drained, 10_000);
    assertEquals(
      code,
      0,
      "the answered run must exit 0: an exec that never speaks is not a failed trial. " + said(),
    );
    assertStringIncludes(out, "DONE", "the answer the run had already produced: " + said());
    // THE REPORT: past the grace the work is abandoned, and the line names it, so "answered" and a
    // silently discarded exec do not look identical on the way out.
    assertStringIncludes(err, "repl:slow", "what it left running must be named: " + said());
    assertStringIncludes(err, "mid-exec", "and how long it had been going: " + said());
    assert(
      err.includes("--task-ttl exceeded") === false,
      "it must not have needed the clock — that is exit 1 in the shipped product: " + said(),
    );
  } finally {
    // The child is gone by here (or was killed above), so this cannot race a writer still inside it
    // (`teardown-must-wait-for-the-child`).
    await waitGone(child);
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

/** The child is over — reaped by `status`, which is also what makes the pipes above report EOF. */
async function waitGone(child: Deno.ChildProcess): Promise<void> {
  try {
    await child.status;
  } catch { /* already gone */ }
}
/**
 * THE SAME PARK, ONE OBJECT OVER: a live CHILD the run never waited for.
 *
 * THE SHAPE, measured 2026-10-19 through the real CLI (`loom/main.ts`, a scripted provider, the same
 * argv the test below uses) with `startWorker.shell('bg', 'sleep 100000')` instead of a repl exec:
 *
 *   1. turn 1 starts a shell worker whose program is alive and silent, and which never hands off —
 *      a shell worker has no loom surface, so it reports `running` until its program exits.
 *   2. the model answers ("done") at 1.8 s.
 *   3. `read()` parks, and the quiescence grace was armed only for work of the ROOT's own
 *      (`hasLiveWork && #childrenIdle()`), so a live child left it unbounded. A child spawned from a
 *      repl has no clock of its own either (`Rollout.spawn` arms one only when the spawner passed
 *      `ttlSec`), so nothing but the run's own `--task-ttl` remained: MEASURED exit 1 at 21.4 s =
 *      `--task-ttl 20`, `[loom] --task-ttl exceeded`, the answer thrown away — the harness fault the
 *      grace exists to avoid, one object over.
 *
 * A LIVE CHILD IS NOW INSIDE THE GRACE, and what is NOT lost with it is the WAKER: `#parkUntilReady`
 * still settles on a message, so a child that speaks inside the window wakes the run for one more turn
 * exactly as it did before. Both halves are pinned below, and every test fails on a clock it names
 * rather than hanging — a wedged run is this defect's own failure mode.
 */
Deno.test("a task run whose last turn is answered ends while a CHILD is still alive", async () => {
  const said: string[] = [];
  const real = console.error;
  console.error = (...a: unknown[]) => void said.push(a.map(String).join(" "));
  // THE STATE AT THE MOMENT THE LOOP ENDED, read before `close()`: after it the workers are gone, and
  // the assertion below could not tell "the run ended with the child still going" from "the child had
  // finished and the park was idle" — a test that would pass for the wrong reason.
  let childrenWhenTheLoopEnded: { name: string; kind: string; status: string }[] | undefined;
  try {
    const { result } = await run([
      {
        tool: "repl_run",
        args: { code: "await startWorker.shell('bg', 'sleep 100000'); return 'bg started';" },
      },
      { final: "done" },
    ], {
      afterStart: (worker) => {
        void worker.done.then(() => {
          childrenWhenTheLoopEnded = worker.children.map((c) => ({
            name: c.name,
            kind: c.kind,
            status: c.status,
          }));
        });
      },
      // THE RED BOUND, through `rollout:` rather than the named option, because the fixture FLOORS a
      // named `rolloutTtlSec` to 300s ("a backstop, not a deadline") and this one IS a deadline: with
      // the child outside the grace, this clock is what ends the run — at the run's failure, exit 1,
      // rather than in it.
      rollout: { rolloutTtlSec: 5, quiesceGraceMs: GRACE_MS },
    });

    assertEquals(
      result.timedOut,
      false,
      "the run ended on its own clock instead of on its answer — the park was never released",
    );
    assertEquals(result.exitCode, 0, "an answered run is exit 0, whatever it left alive");
    assertEquals(result.finalText.trim(), "done", "the answer the run had already produced");
    // ...and the child really was alive and non-idle, or the assertions above are about a run that had
    // nothing left under it.
    assertEquals(
      childrenWhenTheLoopEnded,
      [{ name: "bg", kind: "shell", status: "running" }],
      "the child must still be going when the loop ends, or nothing was pinned",
    );
    assertStringIncludes(
      said.join("\n"),
      "worker:bg",
      "what the run left must be named on the way out: " + JSON.stringify(said),
    );
    assertStringIncludes(
      said.join("\n"),
      "alive",
      "and how long it had been going: " + JSON.stringify(said),
    );
  } finally {
    console.error = real;
  }
});

Deno.test("a child that speaks inside the grace still wakes the run for one more turn", async () => {
  const { result } = await run([
    {
      // ALIVE, SPEAKS once at ~0.5s, then stays alive and SILENT — so the one message this run can be
      // woken by is the child's line. It deliberately does not exit: a shell worker hands off again when
      // its program ends, so a child that exited would buy a second turn and the answer below would no
      // longer say which wake it came from.
      tool: "repl_run",
      args: {
        code:
          "await startWorker.shell('bg', 'sleep 0.5; echo HELLO; sleep 100000'); return 'bg started';",
      },
    },
    { final: "first answer" },
    { final: "after the child spoke" },
  ], {
    // The grace OUTLASTS the child's silence, so the third turn can only come from its message: with
    // the wake broken the run still ends, at ~3 s, on the first answer — the assertion on `finalText`
    // is what fails, and 20 s is the outer red bound that says the run returned at all.
    rollout: { rolloutTtlSec: 20, quiesceGraceMs: 3_000 },
  });

  assertEquals(result.timedOut, false, "a child's handoff is not a timeout");
  assertEquals(result.exitCode, 0, "the child spoke, the run answered again, and it ended on that");
  assertEquals(
    result.finalText.trim(),
    "after the child spoke",
    "the child's handoff must buy one more turn, not be swallowed by the grace",
  );
});

/**
 * THE SAME ENDING, IN THE PROCESS THAT SHIPS — through `loom/main.ts`, with the CLI's own flags.
 *
 * In-process tests prove the loop; this proves the RUN, which is what a gym scores: exit code, the
 * answer on stdout, and the line on stderr. `--task-ttl 30` is the RED BOUND and not a workaround —
 * before the fix it is the only thing that ends this run, and it ends it as a TIMEOUT (exit 1) with
 * the answer already printed.
 */
Deno.test("CLI: a task run whose last turn is answered ends while a live child is under it", async () => {
  const workdir = await scratchDir("loom-live-child-cli-");
  const home = join(workdir, "home");
  await Deno.mkdir(home, { recursive: true });
  const script = join(workdir, "script.json");
  await Deno.writeTextFile(
    script,
    JSON.stringify([
      {
        tool: "repl_run",
        args: { code: "await startWorker.shell('bg', 'sleep 100000'); return 'bg started';" },
      },
      { final: "DONE" },
    ]),
  );
  const child = new Deno.Command(Deno.execPath(), {
    args: [
      "run",
      "-A",
      join(root, "loom", "main.ts"),
      "do the thing",
      "--provider",
      "scripted:" + script,
      "--task-ttl",
      "30",
    ],
    cwd: workdir,
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
    // `childEnv` pins the knobs a sibling file moves and gives the child its own HOME, so nothing here
    // can reach the real `~/.loom`. The caller's keys win, so the grace below is the one used.
    env: childEnv({ HOME: home, LOOM_QUIESCE_GRACE_MS: String(GRACE_MS) }),
  }).spawn();
  // BOTH PIPES ARE READ, and as they arrive: an unread pipe is one way to wedge a child, and awaiting
  // EOF would make an assertion message wait for the process this test has not finished with.
  let out = "";
  let err = "";
  const drain = (s: ReadableStream<Uint8Array>, keep: (t: string) => void) =>
    s.pipeTo(new WritableStream({ write: (b) => keep(new TextDecoder().decode(b)) })).catch(
      () => {},
    );
  const drained = Promise.all([
    drain(child.stdout, (t) => out += t),
    drain(child.stderr, (t) => err += t),
  ]);
  const said = () => `stdout: ${JSON.stringify(out.slice(0, 300))}\nstderr: ${err.slice(-600)}`;
  try {
    const code = await Promise.race([
      child.status.then((s) => s.code),
      new Promise<null>((r) => setTimeout(() => r(null), 45_000)),
    ]);
    if (code === null) {
      await killTree(child);
      throw new Error("the run did not exit within 45s of --task-ttl 30 — it is wedged: " + said());
    }
    // THE PIPES TO EOF before reading them, as the test above does (f7f96b4f): `status` can settle before
    // the last chunk is drained, and under the suite's load this read `stdout: ""` from a run that had
    // printed DONE and exited 0. Bounded, so a descendant that kept the pipe open fails the assertion
    // below rather than hanging the test.
    await within(drained, 10_000);
    assertEquals(
      code,
      0,
      "an answered run is exit 0: a live worker is not a failed trial. " + said(),
    );
    assertStringIncludes(out, "DONE", "the answer the run had already produced: " + said());
    assertStringIncludes(err, "worker:bg", "what it left must be named: " + said());
    assertStringIncludes(err, "alive", "and how long it had been going: " + said());
    assert(
      err.includes("--task-ttl exceeded") === false,
      "it must not have needed the clock — that is exit 1 in the shipped product: " + said(),
    );
  } finally {
    await waitGone(child);
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});
/**
 * THE GRACE THE SUB-AGENT TEST BELOW RUNS UNDER — LOWER than `GRACE_MS`, and the drop is the reading.
 *
 * It used to need the 400 ms for a reason nobody chose: the SPAWN of the child that test delegates to.
 * Measured 2026-10-19 under the 8-file batch that reproduces the pre-push gate's red — the run ended
 * 730 ms in with the root's repl still inside `startWorker.agent` and the child NEVER CREATED (`children`
 * polled every 5 ms, empty throughout), so the run's report named `repl:default` alone and the test's
 * assertion about the child had nothing to look at. Alone on the same machine the same spawn lands at
 * 347 ms of a 1059 ms run. A margin against a subprocess start is a margin that load moves.
 *
 * With the gate in that test the answer which ends the run cannot be produced before the child exists,
 * so this grace covers NOTHING but the ending itself — the number is free, and 50 ms says so. (The
 * shipped number is `QUIESCE_GRACE_DEFAULT_MS`, 120 s; this is a test seam, and the point is that the
 * test no longer cares what it is.)
 */
const SUB_AGENT_GRACE_MS = 50;

/**
 * How long the gate waits for that child before it gives up and lets the run end anyway.
 *
 * A HANG DETECTOR, not the measurement: the wait returns the moment the child exists (347 ms alone,
 * ~1 s under the batch). 20 s is ~30x the slowest spawn measured here and well inside the fixture's own
 * 300 s backstop, so a spawn that really never completes is a named red instead of a hung suite.
 */
const SUB_AGENT_SPAWN_CEILING_MS = 20_000;

/**
 * THE OTHER KIND OF CHILD, because the rule is about the STATE and not about the class.
 *
 * `AgentWorker` and `ShellWorker` differ in everything except the one thing the grace reads: a child
 * that is still working is not `idle` — a sub-agent parked on its own promoted exec is `running`, and
 * one awaiting the model is `thinking` — so a task run that has answered must not wait for either of
 * them for ever. This one is delegated, answers nothing, and its own turn leaves an exec of its own
 * mid-flight, so nothing under the root can progress without new input that is never coming.
 *
 * THE CHILD HAS TO BE THERE BEFORE THE ENDING IS MEASURED, and that is the whole of what used to make
 * this test load-dependent. The ending is driven by CLOCKS — the exec's promotion backstop, the grace —
 * and the child's arrival is an EVENT, a subprocess start with nothing bounding it, so under load the
 * ending won the race and the report named the repl instead of the child. The gate below holds the
 * answer that ends the run until the child exists and is going, so the ending synchronises on the
 * event; `SUB_AGENT_GRACE_MS` is then free to be small.
 */
Deno.test("a SUB-AGENT that never reports is inside the same grace", async () => {
  const said: string[] = [];
  const real = console.error;
  console.error = (...a: unknown[]) => void said.push(a.map(String).join(" "));
  // WHAT THE RUN ENDED WITH, read at that moment and not after `close()`, for the reason the test
  // above gives: after it the tree is gone, and the assertion could not tell "the run ended with the
  // child still going" from "the grace was left covering nothing".
  let childrenWhenTheLoopEnded: { name: string; kind: string; status: string }[] | undefined;
  // THE ROOT, for the gate: the provider is handed to `run()` before the root exists, so the one thing
  // it needs from the run is filled in at the seam the fixture offers for exactly this.
  let root: { children: { name: string; terminal: boolean; status: string }[] } | undefined;
  // WHAT THE WAIT SAW — how long the child took to appear, or the wait's own message when it never did.
  // Only ever read on a red, and it is the first thing a reader of one needs.
  let waited = "the gate never ran";
  try {
    // THE TWO SCRIPTS, keyed by the task whose messages they answer. `routes` builds this same
    // `RoutedProvider` inside the fixture; it is built here because the PROVIDER is the seam this test
    // needs — an answer with no tool call is the only thing that ends a turn, and that is where an
    // ending can be held back.
    const rootScript: Step[] = [
      {
        tool: "repl_run",
        args: { code: "await startWorker.agent('sub', '.', 'hold this'); return 'delegated';" },
      },
      { final: "done" },
    ];
    const routed = new RoutedProvider({
      // The same array is handed to `run()` below, which is the fixture's signature; the provider here
      // is the one this run answers from.
      "do the thing": rootScript,
      // THE CHILD'S OWN TURNS, keyed by a string in its task, so the two agents do not race for one
      // script: one repl exec that never settles, in a repl of its own.
      "hold this": [
        {
          tool: "repl_run",
          args: {
            code: "await new Promise(() => {}); return 'never'",
            name: "stuck",
            create: true,
          },
        },
      ],
    });
    // THE GATE. An answer with no tool call ends the root's turn, and a run that has answered is what
    // the grace is about — so it is not produced until the child the root delegated to EXISTS AND IS
    // GOING, read with the same predicate the report itself reads (`!terminal && !== "idle"`).
    //
    // The exec's promotion backstop (`replMaxWaitMs` below, 300 ms) is what makes this necessary: it
    // hands the turn back while `startWorker.agent` is still inside the parent's repl, so without the
    // gate the run can be parked, grace-expired and over before the child exists — which is the red
    // this test was found on, not a slow machine. The ceiling is the only clock left in the
    // synchronisation, and it is a hang detector whose message is KEPT for the assertion below rather
    // than thrown, so a red names what was waited for and what the tree looked like instead.
    const gated = testProvider({
      async generate(messages: unknown[]) {
        const answer = await routed.generate(messages);
        if (answer.toolCalls?.length) return answer;
        const w = root;
        if (!w) return answer;
        const t0 = Date.now();
        try {
          await until(
            "the sub-agent the root delegated to to EXIST and be going",
            () => w.children.some((c) => c.name === "sub" && !c.terminal && c.status !== "idle"),
            () => "children: " + JSON.stringify(w.children.map((c) => c.name + ":" + c.status)),
            SUB_AGENT_SPAWN_CEILING_MS,
          );
          waited = "the child was going after " + (Date.now() - t0) + "ms";
        } catch (e) {
          waited = e instanceof Error ? e.message : String(e);
        }
        return answer;
      },
    });
    const { result } = await run(rootScript, {
      // The root's park is what is being measured, so the child is allowed to park too — it only has
      // to be non-idle, which live work of its own makes true within its first turn. BOTH WAITS STAY
      // SHORT, and deliberately: with the gate the ending no longer races them, and short ones exercise
      // the PROMOTED path — the one this test went red on under load — every time it runs.
      replWaitMs: 100,
      replMaxWaitMs: 300,
      afterStart: (worker) => {
        root = worker;
        void worker.done.then(() => {
          childrenWhenTheLoopEnded = worker.children.map((c) => ({
            name: c.name,
            kind: c.kind,
            status: c.status,
          }));
        });
      },
      // THE RED BOUND, and a REAL one: going through `rollout:` (`...opts.rollout` spreads LAST in the
      // fixture) bypasses the 300 s floor a NAMED `rolloutTtlSec` gets, so 8 s is honoured — the clock
      // that would end this run if the grace never fired. It was NOT what failed this test: measured,
      // the run was over in 730-860 ms of the 8 s, which is how the red was known to be about the
      // report rather than about the wall clock.
      rollout: { rolloutTtlSec: 8, quiesceGraceMs: SUB_AGENT_GRACE_MS, provider: gated },
    });

    assertEquals(
      result.timedOut,
      false,
      "the run ended on its own clock instead of on its answer — the park was never released",
    );
    assertEquals(result.exitCode, 0, "an answered run is exit 0, whatever child it left");
    // ...and the child really was there and still going when the loop ended, which is the state the
    // grace exists for. Without this, the assertion below could pass on a run that had nothing left.
    assertEquals(
      childrenWhenTheLoopEnded,
      [{ name: "sub", kind: "agent", status: "running" }],
      "the delegated child must still be going when the run ends — " + waited,
    );
    // WHAT THE RUN SAID LAST IS NOT ASSERTED HERE, deliberately: a sub-agent HANDS OFF as it parks, and
    // every one of those handoffs is a message that buys the root another turn — the waker, working. So
    // the root's script can run out before the run ends, and the ending is what this test is about.
    assertStringIncludes(
      said.join("\n"),
      "worker:sub",
      "a sub-agent still going must be named on the way out too (" + waited + "): " +
        JSON.stringify(said),
    );
  } finally {
    console.error = real;
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
