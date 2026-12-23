/**
 * `tests/process_group_test.ts`'s HARNESS THAT GETS SIGKILLED: a process of its own holding a repl, so the
 * test can `kill -9` it while a bounded `sh()` is in flight — the death that runs no `Proc#watch`.
 *
 *     deno run -A tests/fixtures/harness_sigkill.ts <dir> <secs>
 *
 * Starts a repl (log folder `<dir>`), runs a BOUNDED `sh()` that backgrounds `sleep <secs>` (its pid in
 * `<dir>/job.pid`, the shell's in `<dir>/job.pid.lead`) and stays in flight, prints ONE line of JSON,
 * `{ repl }`, and then waits to be killed.
 */
import { join } from "@std/path";
import { Repl } from "../../loom/repl/repl.ts";
import { TEST_LIMITS } from "../rollout_fixtures.ts";
import { NEVER } from "./never.ts";

const [dir, secs] = Deno.args;
const job = join(dir, "job.pid");
const repl = new Repl({
  name: "default",
  workdir: dir,
  logDir: dir,
  bridgeUrl: "http://127.0.0.1:1",
  token: "t",
  workerId: "w-1",
  attachmentLimits: TEST_LIMITS,
  onOutput: () => {},
  onPromotedMs: () => {},
});
const cmd = "echo $$ > '" + job + ".lead'; sleep " + secs + " >/dev/null 2>&1 & echo $! > '" + job +
  "'; sleep 60";
const out = await repl.run(
  "sh(" + JSON.stringify(cmd) + ", { killAfterSec: 600 }); return 'up';",
  "e1",
  { waitMs: 15_000, wake: NEVER },
);
if (!out.finished) throw new Error("the repl exec did not finish: " + JSON.stringify(out));
console.log(JSON.stringify({ repl: repl.pid }));
setInterval(() => {}, 1_000);
