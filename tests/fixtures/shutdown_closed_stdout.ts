/**
 * A SHUTDOWN WITH NO TERMINAL — the case that happens in production and never in a test nobody wrote.
 *
 * loombot is usually started detached, so by the time someone stops it stdout and stderr are closed pipes
 * and every write throws (EPIPE, or `BadResource` on a handle that was closed outright). A throw inside
 * teardown is the bug `loom/teardown.ts` exists to prevent, so this spawns the real thing: the parent
 * CANCELS both pipes, then tells this process to shut down, and then asserts that it exited 0 and that the
 * whole record reached the backstop file.
 *
 * Run by `tests/shutdown_cascade_test.ts`. Arguments: the backstop log path, then the temp dir to work in.
 */
import { join } from "@std/path";
import { ShellWorker } from "../../loom/worker/shell.ts";
import { DEFAULT_MAX_CONTEXT, Rollout } from "../../loom/worker/rollout.ts";
import { ProcScan } from "../../loom/proctree.ts";
import { BEDROCK_LIMITS } from "../../loom/providers/attachment_limits.ts";
import {
  announceShutdown,
  fileSink,
  ShutdownOut,
  ShutdownReport,
  streamSink,
} from "../../loom/shutdown.ts";

const [logPath, dir] = Deno.args;
const provider = {
  name: "stub",
  attachmentLimits: BEDROCK_LIMITS,
  generate: () => {
    throw new Error("no calls");
  },
} as never;
const rollout = new Rollout({
  task: "",
  workdir: dir,
  logDir: join(dir, "logs"),
  provider,
  maxContext: DEFAULT_MAX_CONTEXT,
  mode: "interactive",
});
const logDir = join(dir, "sh");
await Deno.mkdir(logDir, { recursive: true });
const shell = new ShellWorker({
  id: "w-1",
  name: "detached",
  workdir: dir,
  token: "t",
  logDir,
  cmd: "sleep 431",
});
shell.start();
rollout.workers.set(shell.id, shell);
// Long enough for the parent to cancel both pipes before anything is written to them.
await new Promise((r) => setTimeout(r, 400));
const report = new ShutdownReport();
const record = report.run("detached-run", "detached-run");
const out = new ShutdownOut("[loombot] ", [
  streamSink(Deno.stdout),
  streamSink(Deno.stderr),
  fileSink(logPath),
]);
await announceShutdown({
  out,
  report,
  inventory: { runs: 1, agents: 0, repls: 0, shells: 1, mcp: 0 },
  close: async () => {
    await rollout.close(new ProcScan(record));
    record.done();
  },
});
// The pid, so the parent can prove the kill happened while the terminal was gone — and the number of
// writes that FAILED, without which the test would pass just as well on a terminal that was never closed.
await Deno.writeTextFile(
  logPath,
  "[pid] " + shell.pid + "\n[dropped] " + out.dropped + "\n",
  { append: true },
);
Deno.exit(0);
