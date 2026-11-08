/**
 * THE SUPERVISOR A PTY TEST LEAVES BEHIND, so a `script(1)` wrapper does not outlive the test that made it.
 *
 *     deno run -A --no-config tests/fixtures/pty_watch.ts <pid of script> <marker: the typescript path>
 *
 * WHY A SECOND PROCESS AND NOT A `finally`. `Pty.close()` is a `finally` in every caller, and a
 * `finally` runs nothing when the kernel ends the process: `deno test` timing out, a lane that is
 * killed, a Ctrl-C at the wrong moment, a `kill -9` on the runner. MEASURED 2026-11-08 on this
 * machine: SIGKILL the process that opened a pty on the real TUI, and `/usr/bin/script -q <dir>/typescript`
 * is still there three seconds later with `ppid 1`, holding the pty and the loom session inside it -
 * the five ORPHANED entries `loom --doctor` reported had been accumulating for fourteen days.
 *
 * WHY NOT A PROCESS GROUP, which is the neat fix and the one this repo wanted. `kill(-pgid)` reaps a
 * group in one call, but Deno cannot `setsid` a child (`Deno.Command` has no such option) and `deno
 * kill(-pid)` throws `NotFound` because the child shares OUR group - killing it would kill the test
 * runner. macOS ships no `setsid(1)` either (MEASURED: `/bin/sh: setsid: command not found`), so the
 * group would have to be made by a helper anyway. A group also still needs somebody ALIVE to send the
 * signal, so it answers the crash case only in combination with something like this file.
 *
 * WHY IT CANNOT MISS THE CRASH, which is the property that made it worth a process. Its stdin is a
 * pipe whose ONLY writer is the test process (`Pty.open` spawns this with `stdin: "piped"` and never
 * writes a byte). End of that pipe is not a signal a handler can miss and not a shutdown path the
 * dying process has to reach: it is the kernel closing the file descriptors of a process that no
 * longer exists, and this process is a SEPARATE one, so it is there to notice. EOF here therefore
 * means exactly one thing - the test process is gone, by any route including SIGKILL - and it is the
 * route a `finally` cannot cover.
 *
 * AND IT NEVER KILLS BY NAME OR BY A STALE PID. Pid reuse is real and `pid 1`'s children are the whole
 * population of this machine, so the pid is re-read through `ps` first and the kill happens only if
 * its argv still carries the marker the caller passed (the pty's own `typescript` path, unique to that
 * scratch dir) - the same rule `loom --doctor` classifies on (`loom/doctor.ts`, rule 2: identify by
 * marker, never by name). A recycled pid, or a pty that was closed normally, has no marker and this
 * exits having killed nothing.
 *
 * The walk is `loom/proctree.ts`'s, deepest first, for its reason: a parent that is still alive can
 * notice a child dying and react (a supervisor restarting it) before it is killed itself.
 */
import { descendants, killAll } from "../../loom/proctree.ts";

const pid = Number(Deno.args[0]);
const marker = Deno.args[1] ?? "";
if (!Number.isInteger(pid) || pid <= 0 || marker === "") Deno.exit(2);

// BLOCK ON THE PIPE. Nothing is ever written to this end: the loop ends when the writer is gone, and
// the bytes never matter. A read that THROWS is the same news as a read that ends.
const scratch = new Uint8Array(256);
try {
  while ((await Deno.stdin.read(scratch)) !== null) {
    /* the caller said nothing, and never will */
  }
} catch { /* the pipe broke: the caller is gone */ }

/** What `ps` says this pid is running now, or "" when it is not there any more. */
async function argvOf(target: number): Promise<string> {
  try {
    const out = await new Deno.Command("ps", {
      args: ["-o", "command=", "-p", String(target)],
      stdin: "null",
      stdout: "piped",
      stderr: "null",
    }).output();
    return new TextDecoder().decode(out.stdout);
  } catch {
    return ""; // no `ps`: nothing can be proved, so nothing is killed
  }
}

// THE MARKER IS THE CLAIM, and it is re-read rather than trusted: a pid can be recycled between the
// caller's death and this line, and a name proves nothing about who owns it.
if (!(await argvOf(pid)).includes(marker)) Deno.exit(0);

const doomed = await descendants(pid);
killAll(doomed);
try {
  Deno.kill(pid, "SIGKILL");
} catch { /* already gone */ }
