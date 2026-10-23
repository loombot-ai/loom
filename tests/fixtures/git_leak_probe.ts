/**
 * A PROBE, not a test — the name carries no `_test`, so `deno test` does not collect it. It builds a git
 * fixture the way the suite does, inside a process whose environment has been poisoned the way a `pre-push`
 * hook poisons it (`GIT_DIR`, and `GIT_INDEX_FILE`, naming a REAL repository), and prints what happened.
 * It also asks the PRODUCT to resolve the fixture's repository, because the same leak broke that too: with
 * `GIT_DIR` inherited, `repoTop()` answered for the real repo and `stale memories` then read the wrong
 * history. `tests/git_fixture_test.ts` runs this and asserts on the output.
 */
import { join } from "@std/path";
import { repoTop } from "../../loom/doctor_library.ts";
import { gitIn } from "./git_fixture.ts";
import { scratchDirSync } from "./scratch.ts";

const dir = Deno.realPathSync(scratchDirSync("gitprobe-"));
Deno.mkdirSync(join(dir, "src"), { recursive: true });
Deno.writeTextFileSync(join(dir, "src", "a.ts"), "one\n");
await gitIn(dir, ["init", "-q"]);
await gitIn(dir, ["add", "-A"]);
await gitIn(dir, ["commit", "-qm", "probe"]);
const log = await gitIn(dir, ["log", "--format=%s"]);
console.log(JSON.stringify({
  dir,
  log: log.trim().split("\n"),
  top: await repoTop(join(dir, "src")),
}));
