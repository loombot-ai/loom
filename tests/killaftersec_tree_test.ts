import { assert, assertEquals } from "@std/assert";
import { Repl } from "../loom/repl/repl.ts";
import { TEST_LIMITS } from "./rollout_fixtures.ts";
import { scratchDir } from "./fixtures/scratch.ts";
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
 * A kill of the `sh` alone leaves its background jobs alive: `sh("sleep 33301 & sleep 33302 & wait",
 * {killAfterSec: 3})` would leave both sleeps running with `ppid 1`, as would a `deno eval` grandchild, and
 * `repl_stop` afterwards cannot collect them, because an orphan is not a descendant of the repl.
 * `signal: AbortSignal.timeout(...)` on `Deno.Command` does not reap the tree.
 *
 * So there are TWO assertions here and the first one is the one that hangs: the orphans inherit the
 * piped stdout/stderr, so `.output()` never sees EOF, `sh()` never resolves, and the exec never
 * finishes — the kill is not even reported. A test that only checked the survivor would time out here
 * without saying why.
 *
 * (The deadline is a process-group kill — `loom/proctree.ts`, section 2 — and the case a WALK misses, a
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
