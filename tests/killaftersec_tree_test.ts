import { assert, assertEquals } from "@std/assert";
import { Repl } from "../loom/repl/repl.ts";
import { TEST_LIMITS } from "./rollout_fixtures.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
import { NEVER } from "./fixtures/never.ts";

/** Is this pid alive? `Deno.kill(pid, "SIGCONT")` throws NotFound when it is not. */
function alive(pid: number): boolean {
  try {
    Deno.kill(pid, "SIGCONT");
    return true;
  } catch {
    return false;
  }
}

/**
 * `killAfterSec` must kill the command's whole process TREE, and must still RETURN.
 *
 * MEASURED before the fix, on macOS + Deno 2, by pid identity and not by count:
 * `sh("sleep 33301 & sleep 33302 & wait", {killAfterSec: 3})` killed the `sh` and left pids 4191 and
 * 4192 alive with `ppid 1` 61s past the deadline; a `deno eval` grandchild survived the same way; and
 * `repl_stop` afterwards did not collect them, because an orphan is no longer a descendant of the repl.
 * The old code passed `signal: AbortSignal.timeout(...)` to `Deno.Command`, whose comment claimed Deno
 * reaped the tree. It does not.
 *
 * So there are TWO assertions here and the first one is the one that hangs: the orphans inherit the
 * piped stdout/stderr, so `.output()` never sees EOF, `sh()` never resolves, and the exec never
 * finishes — the kill is not even reported. A test that only checked the survivor would time out here
 * without saying why.
 *
 * (The deadline is a process-group kill now — `loom/proctree.ts`, section 2 — and the case a WALK missed, a
 * job already reparented to init before the deadline, is `tests/process_group_test.ts`'s.)
 *
 * The shell reports its own background child with `echo $!`, so the pid is read from the captured
 * stdout rather than from a `ps` scan: no pattern matching, and the sleep duration is randomised
 * because this suite runs `--parallel`.
 */
Deno.test("killAfterSec kills the whole process tree, and returns", async () => {
  const dir = await scratchDir("loom-killtree-");
  const marker = 33000 + Math.floor(Math.random() * 60000);
  const repl = new Repl({
    name: "killtree",
    workdir: dir,
    logDir: dir,
    bridgeUrl: "http://127.0.0.1:1",
    token: "t",
    workerId: "w-1",
    attachmentLimits: TEST_LIMITS,
    onOutput: () => {},
    onPromotedMs: () => {},
  });
  let pid = 0;
  try {
    const probe = [
      'const r = await sh("sleep ' + marker + ' & echo $! ; wait", { killAfterSec: 1 });',
      "return JSON.stringify({ pid: Number(r.stdout.trim()), timedOut: !!r.timedOut });",
    ].join("\n");
    const outcome = await repl.run(probe, "e1", { waitMs: 15000, wake: NEVER });
    assert(
      outcome.finished,
      "the exec must finish: sh() has to resolve after the kill, which it cannot while an orphaned " +
        "grandchild still holds the piped stdout — " + JSON.stringify(outcome),
    );
    const blocks = outcome.value as Array<{ type: string; text?: string }> | undefined;
    const text = blocks?.map((b) => b.text ?? "").join("") ?? "";
    const got = JSON.parse(text.trim()) as { pid: number; timedOut: boolean };
    pid = got.pid;
    assert(Number.isInteger(pid) && pid > 0, "the probe must report the sleep pid, got " + text);
    assertEquals(got.timedOut, true, "the command was killed, so timedOut must be set");
  } finally {
    await repl.close();
  }
  // The kill is a signal, so allow the OS a moment to reap before asserting.
  for (let i = 0; i < 40 && alive(pid); i++) await new Promise((r) => setTimeout(r, 50));
  const survived = alive(pid);
  if (survived) {
    try {
      Deno.kill(pid, "SIGKILL");
    } catch { /* best effort */ }
  }
  assertEquals(
    survived,
    false,
    "pid " + pid + " survived the killAfterSec deadline — the process tree leaked",
  );
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
