/**
 * A PTY TEST MUST LEAVE NO `script` CHILD BEHIND, ON EVERY EXIT PATH — normal end, an assertion that
 * fails with no cleanup, and a SIGNAL.
 *
 * WHY THE THIRD ONE IS THE ONLY INTERESTING ONE. `Pty.close()` sits in every caller's `finally`, and a
 * `finally` runs nothing when the kernel ends the process: `deno test` timing out, a lane killed mid-run,
 * a Ctrl-C, a `kill -9` on the runner. That is not a hypothesis — `loom --doctor` was reporting five
 * ORPHANED entries (twelve processes) accumulated over fourteen days, each one `/usr/bin/script -q
 * <run>/tmp/loom_tui_…/typescript` with `ppid 1`, and MEASURED 2026-11-08 with this exact fixture: kill the
 * process that opened the pty and the wrapper is still there three seconds later, holding the pty and the
 * loom session inside it.
 *
 * THE ASSERTION IS ON PID AND ARGV, never on a name. `processesMatching` scans every `ps` row for this
 * test's own scratch directory — which only `script`'s `-q <dir>/typescript`, its pty's `tty` write and
 * loom's `--provider scripted:<dir>/script.json` can carry — so the check is "no process of THIS run
 * survives", and it holds for a row that was reparented to init as well as one still in the tree. A `pkill
 * script` would be the trap this card is about: it matches a name, and the name belongs to every pty on
 * the machine.
 *
 * EACH TEST KILLS WHAT A RED RUN LEFT, in its own `finally`, and says so in the message: a test for a leak
 * that leaks when it fails is not allowed to add to the pile it is measuring. That kill is cleanup and not
 * the claim — the claim is the assertion above it, which has already run.
 */
import { fromFileUrl } from "@std/path";
import { childEnv, describeProcs, processesMatching } from "./spawned.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
import { killAll } from "../loom/proctree.ts";

const root = fromFileUrl(import.meta.resolve("../"));
const SUBJECT = root + "tests/fixtures/pty_subject.ts";

/** The pty's own `script` wrapper, and everything else of that run: nothing may name the scratch dir. */
async function survivors(dir: string) {
  return await processesMatching(dir);
}

/** Poll until nothing of this run is left, and return whatever is still there when the bound runs out. */
async function goneWithin(dir: string, seconds: number) {
  const deadline = Date.now() + seconds * 1000;
  let left = await survivors(dir);
  while (left.length && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 100));
    left = await survivors(dir);
  }
  return left;
}

/**
 * Run the subject, wait for its pty to be up, and hand back its pid and the wrapper's.
 *
 * A whole `deno` process, because the question is what a pty test leaves behind when the TEST's process is
 * gone — `tests/fixtures/pty_subject.ts` is where the three exits live.
 */
async function runSubject(mode: string): Promise<{
  dir: string;
  child: Deno.ChildProcess;
  wrapper: number;
  stop: () => Promise<void>;
}> {
  const dir = await scratchDir("loom_pty_reap_");
  const child = new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", "--config", root + "deno.json", SUBJECT, dir, mode],
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
    env: childEnv({}),
  }).spawn();
  const decoder = new TextDecoder();
  let said = "";
  let noise = "";
  const reading = (async () => {
    for await (const chunk of child.stdout) {
      said += decoder.decode(chunk);
      if (said.includes("\n")) break;
    }
  })().catch(() => {});
  void (async () => {
    for await (const chunk of child.stderr) noise += decoder.decode(chunk);
  })().catch(() => {});
  // THE PTY HAS TO BE UP BEFORE THE KILL MEANS ANYTHING: it is the wrapper existing that is under test.
  const deadline = Date.now() + 90 * 1000;
  while (!said.includes("\n") && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 100));
  }
  await reading;
  const line = said.split("\n")[0].trim();
  const wrapper = Number(line.split(/\s+/)[0]);
  if (!(wrapper > 0)) {
    // A SUBJECT THAT ALREADY EXITED CANNOT BE KILLED, and under load it does: `child.kill` raises "Child process has
    // already terminated" rather than telling us anything about the test (measured 2026-11-09, red in the parallel
    // suite while the same file passed alone). The sentence below is the failure this branch exists to report.
    try {
      child.kill("SIGKILL");
    } catch { /* already gone */ }
    await child.status.catch(() => {});
    throw new Error(
      "the subject never said which wrapper it owns: " + JSON.stringify(said) + " / " +
        JSON.stringify(noise.slice(-800)),
    );
  }
  return {
    dir,
    child,
    wrapper,
    stop: async () => {
      try {
        child.kill("SIGKILL");
      } catch { /* already gone */ }
      await child.status.catch(() => {});
    },
  };
}

Deno.test("a pty test killed with SIGKILL leaves no `script` wrapper and no session behind", async () => {
  const { dir, child, wrapper, stop } = await runSubject("hang");
  let left: Awaited<ReturnType<typeof survivors>> = [];
  try {
    // THE WRAPPER IS THERE NOW, so a green below means it was REAPED rather than never spawned - and
    // "now" is a fact, not a promise: the subject prints its wrapper's pid once the pty is up, and the
    // process table can lag that by a moment on a loaded machine (measured 2026-11-09: this PRECONDITION
    // failed inside the parallel suite while the same file passed alone in seconds). So it is waited for,
    // bounded - and a wrapper that never appears still fails the test with the same sentence.
    const before = await survivorsWithin(dir, wrapper, 30);
    if (!before.some((p) => p.pid === wrapper)) {
      throw new Error(
        "the subject's `script` wrapper (pid " + wrapper +
          ") is not on the machine, so nothing is " +
          "under test: " + describeProcs(before),
      );
    }
    // NO SHUTDOWN PATH: the kernel ends this process, which is the case a `finally` cannot reach.
    Deno.kill(child.pid, "SIGKILL");
    await child.status.catch(() => {});
    // SIXTY SECONDS IS A FACT-WAIT, NOT A HABIT: the effect is the kernel or the exit ending the wrapper,
    // and on a loaded machine that takes longer than it does alone (measured 2026-11-09: this red inside the
    // parallel suite, green alone in seconds). The bound is named in the failure below, so a wrapper still
    // standing after it is reported rather than hidden.
    left = await goneWithin(dir, 60);
    if (left.length) {
      throw new Error(
        "the pty's wrapper outlived the test process that owns it — the fourteen-day leak: " +
          describeProcs(left),
      );
    }
  } finally {
    await stop();
    // A RED RUN MUST NOT ADD TO THE PILE IT IS MEASURING: this is cleanup, not the claim above.
    killAll((await survivors(dir)).map((p) => p.pid));
  }
});

Deno.test("a pty test that ends with no cleanup at all still leaves nothing behind", async () => {
  // THE ASSERTION-FAILURE SHAPE, which is the one every caller's `finally` is supposed to cover and the
  // one a throw OUTSIDE the try does not: the process ends at `Deno.exit(3)` with the pty still open.
  const { dir, child, stop } = await runSubject("exit");
  let left: Awaited<ReturnType<typeof survivors>> = [];
  try {
    await child.status;
    // SIXTY SECONDS IS A FACT-WAIT, NOT A HABIT: the effect is the kernel or the exit ending the wrapper,
    // and on a loaded machine that takes longer than it does alone (measured 2026-11-09: this red inside the
    // parallel suite, green alone in seconds). The bound is named in the failure below, so a wrapper still
    // standing after it is reported rather than hidden.
    left = await goneWithin(dir, 60);
    if (left.length) {
      throw new Error(
        "the pty outlived a test process that exited without closing it: " + describeProcs(left),
      );
    }
  } finally {
    await stop();
    killAll((await survivors(dir)).map((p) => p.pid));
  }
});

Deno.test("a pty test that closes its pty leaves nothing behind, and takes its supervisor with it", async () => {
  // THE ORDINARY END, and the half `Pty.close()` owns: the wrapper AND the supervisor this fixture adds
  // must both be gone, or every pty test doubles the process count of the suite for good.
  const { dir, child, wrapper, stop } = await runSubject("close");
  let left: Awaited<ReturnType<typeof survivors>> = [];
  try {
    await child.status;
    // SIXTY SECONDS IS A FACT-WAIT, NOT A HABIT: the effect is the kernel or the exit ending the wrapper,
    // and on a loaded machine that takes longer than it does alone (measured 2026-11-09: this red inside the
    // parallel suite, green alone in seconds). The bound is named in the failure below, so a wrapper still
    // standing after it is reported rather than hidden.
    left = await goneWithin(dir, 60);
    if (left.length) {
      throw new Error("a closed pty left something behind: " + describeProcs(left));
    }
    const watchers = await processesMatching("fixtures/pty_watch.ts");
    if (watchers.some((p) => p.command.includes(String(wrapper)))) {
      throw new Error(
        "the supervisor was left waiting on a pty that closed cleanly: " + describeProcs(watchers),
      );
    }
  } finally {
    await stop();
    killAll((await survivors(dir)).map((p) => p.pid));
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file — `tests/scratch_registration_test.ts` reds the file that forgets it.

/** Poll until this machine lists `pid` under `dir` - the wrapper being up is a fact that arrives late. */
async function survivorsWithin(dir: string, pid: number, seconds: number) {
  const deadline = Date.now() + seconds * 1000;
  let seen = await survivors(dir);
  while (!seen.some((p) => p.pid === pid) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 100));
    seen = await survivors(dir);
  }
  return seen;
}

removeScratchAtEnd();
