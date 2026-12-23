/**
 * A HARNESS THAT CLOSES A REPL AND THEN SIMPLY ENDS — no `Deno.exit`. Run by
 * `tests/hang_backstop_test.ts`, which times how long this process takes to exit after it says `closed`.
 *
 * Measured 2026-09-25 before the fix: `close()` itself took 25 ms, and the process then lingered 15.2 s
 * before exiting on its own. `Proc.kill` SIGKILLed the child BEFORE closing the WebSocket, and a socket
 * whose peer is already dead leaves Deno with work pending for ~15 s. Argument: a temp dir to work in.
 */
import { Repl } from "../../loom/repl/repl.ts";
import { BEDROCK_LIMITS } from "../../loom/providers/attachment_limits.ts";
import { NEVER } from "./never.ts";

const [dir] = Deno.args;
const repl = new Repl({
  name: "linger",
  workdir: dir,
  logDir: dir,
  bridgeUrl: "http://127.0.0.1:1",
  token: "t",
  workerId: "w-1",
  attachmentLimits: BEDROCK_LIMITS,
  onOutput: () => {},
  onPromotedMs: () => {},
});
const r = await repl.run("return 1 + 1;", "e1", {
  waitMs: 250,
  maxWaitMs: 10_000,
  wake: NEVER,
});
console.log("ran " + r.finished);
await repl.close();
console.log("closed");
