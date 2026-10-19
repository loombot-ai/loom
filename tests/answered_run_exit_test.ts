/**
 * A TASK RUN WHOSE LAST TURN IS ANSWERED ENDS — even while one of its own repl execs is still going.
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
 * BOTH TESTS ARE BOUNDED, and that is not decoration: this defect's own failure mode is "the process
 * never returns", so an unbounded assertion here would be the bug wearing a test's clothes. Each one
 * fails on a clock it names — the run's own `rolloutTtlSec`, or `--task-ttl` — rather than hanging.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { childEnv, killTree } from "./spawned.ts";
import { run } from "./rollout_fixtures.ts";

const root = fromFileUrl(import.meta.resolve("../"));

/** The grace both tests run under. Short enough to be free, long enough to be a window. */
const GRACE_MS = 400;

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
  const workdir = await Deno.makeTempDir({ prefix: "loom-answered-cli-" });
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
  void drain(child.stdout, (t) => out += t);
  void drain(child.stderr, (t) => err += t);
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
