/**
 * WHAT THE RUN'S END STOPS, AND THE ONE WAY PAST IT. loom stops what it started by process GROUP
 * (`loom/proctree.ts`), so at the run's end a backgrounded `nohup` job and a shell worker go with their repl,
 * while a process started in a session of its own (`setsid`, or a program's own daemon mode) is left
 * running. A task checked after the agent finishes (a server, a daemon the check talks to) needs exactly that,
 * so every text that tells the agent what the run's end stops also names the way past it — the second test pins
 * those texts to the first's fact.
 */
import { assert, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { agentSaw, js, run } from "./rollout_fixtures.ts";
import { pidAlive } from "./spawned.ts";
import { scratchDir } from "./fixtures/scratch.ts";
import { until } from "./poll.ts";

/** `setsid` where the machine has the command (Linux); macOS has none, and perl makes the same call. */
const SETSID =
  new Deno.Command("sh", { args: ["-c", "command -v setsid"], stdout: "null" }).outputSync()
      .success
    ? "setsid"
    : "perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV'";

/** A self-daemonizing program, the shape of `git daemon --detach`: it writes its pid to the file it is given. */
const DAEMON =
  `perl -MPOSIX -e 'fork and exit; POSIX::setsid(); open my $f, ">", shift; print $f $$; close $f; exec "sleep", "3014"'`;

Deno.test("the run's end stops a nohup job and a shell worker; a process in its own session or daemon mode survives", async () => {
  const dir = await scratchDir("run-end-survivors");
  const pid = (f: string) => Number(Deno.readTextFileSync(join(dir, f)).trim());
  try {
    await run([
      js([
        `await sh("nohup sleep 3011 >/dev/null 2>&1 </dev/null & echo $! > ${dir}/nohup");`,
        `await sh(${
          JSON.stringify(SETSID)
        } + " nohup sleep 3012 >/dev/null 2>&1 </dev/null & echo $! > ${dir}/setsid");`,
        // A program's own daemon mode: fork, the child leaves for a session of its own, the parent returns.
        `await sh(${JSON.stringify(DAEMON)} + " ${dir}/daemon >/dev/null 2>&1 </dev/null");`,
        `await sh("mkfifo ${dir}/ready");`,
        `await startWorker.shell("svc", "echo $$ > ${dir}/worker; echo up > ${dir}/ready; exec sleep 3013");`,
        // The worker's pid is on disk once its line lands in the fifo, which this read blocks on.
        `await sh("cat ${dir}/ready", { killAfterSec: 30 });`,
        `return "up";`,
      ].join("\n")),
      { final: "done" },
    ], { allowSh: true, rollout: { quiesceGraceMs: 400 } });
    // `run()` returns after `close()`, the same path the end of a real run takes.
    // Killed, but an orphan is reaped by init on its own schedule, and until then its pid still answers.
    await until(
      "the nohup job and the shell worker to be gone",
      () => !pidAlive(pid("nohup")) && !pidAlive(pid("worker")),
      () =>
        "nohup " + pidAlive(pid("nohup")) + ", worker " + pidAlive(pid("worker")) +
        " after the run ended",
      { timeoutMs: 20_000 },
    );
    assert(pidAlive(pid("setsid")), "a process in a session of its own outlives the run");
    assert(pidAlive(pid("daemon")), "and so does a program in its own daemon mode");
  } finally {
    for (const f of ["setsid", "daemon"]) {
      try {
        Deno.kill(pid(f), "SIGKILL");
      } catch { /* never started, or already gone */ }
    }
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("every text that says what the run's end stops names the way past it", async () => {
  const { result } = await run([
    js(`return "<<" + help(startWorker.shell) + ">>";`),
    { final: "done" },
  ], { allowSh: true });
  const shellHelp = agentSaw(result.transcript).match(/<<([\s\S]*?)>>/)?.[1];
  assert(shellHelp, "help(startWorker.shell) must come back");
  const { buildSystem, toolSchemas } = await import("../loom/worker/agent.ts");
  const { NATIVE_SPECS } = await import("../loom/repl/verbspecs.ts");
  for (
    const [where, said] of [
      [
        "sh's killAfterSec",
        String(NATIVE_SPECS.sh.inputSchema.properties.killAfterSec.description),
      ],
      [
        "repl_sh's killAfterSec",
        String(
          toolSchemas().find((t) => t.name === "repl_sh")!.parameters.properties.killAfterSec
            .description,
        ),
      ],
      ["help(startWorker.shell)", shellHelp],
      ["the system prompt", buildSystem({ allowSh: true, shell: "bash" })],
    ]
  ) {
    assertStringIncludes(said, "setsid nohup", where + " must name what survives the run's end");
  }
});
