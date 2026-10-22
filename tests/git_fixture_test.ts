/**
 * THE RULE THAT KEEPS A GIT FIXTURE IN ITS OWN TEMP DIR, asserted rather than assumed.
 *
 * The case under test is the one that damaged this repository: `deno task check` runs under
 * `tools/hooks/pre-push`, a hook in a linked worktree is handed `GIT_DIR=<abs>/.git/worktrees/<name>`, and
 * that export beats `git -C <dir>` in every child of the gate. A fixture that spawns git without clearing
 * the environment therefore commits into the REAL worktree and replaces ITS index — the tree reads as
 * untracked, and the fixture's own assertions read the wrong repository.
 *
 * So the sentinel below stands in for the worktree the run lives in, the probe is spawned with exactly the
 * environment a push gives the gate, and the assertions are that the fixture got its own commit while the
 * sentinel's HEAD, file list and index file came out untouched.
 */
import { assert, assertEquals } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { citedFileRepo, gitIn } from "./fixtures/git_fixture.ts";
import { removeScratchAtEnd } from "./fixtures/scratch.ts";

const ROOT = fromFileUrl(new URL("..", import.meta.url)).replace(/\/$/, "");

async function sha256(path: string): Promise<string> {
  const bytes = await Deno.readFile(path);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

Deno.test("a git fixture cannot reach the repository the run lives in, even with GIT_DIR exported", async () => {
  const sentinel = await citedFileRepo();
  const gitDir = (await gitIn(sentinel, ["rev-parse", "--absolute-git-dir"])).trim();
  const before = {
    head: await gitIn(sentinel, ["rev-parse", "HEAD"]),
    files: await gitIn(sentinel, ["ls-files"]),
    index: await sha256(join(gitDir, "index")),
  };
  // The environment is INHERITED on purpose (no `clearEnv`): this spawn is the hook, and the poison is what
  // a push hands down to the suite.
  const probe = await new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", "tests/fixtures/git_leak_probe.ts"],
    cwd: ROOT,
    env: { ...Deno.env.toObject(), GIT_DIR: gitDir, GIT_INDEX_FILE: join(gitDir, "index") },
    stdout: "piped",
    stderr: "piped",
  }).output();
  const out = new TextDecoder().decode(probe.stdout);
  const err = new TextDecoder().decode(probe.stderr);
  assert(
    probe.success,
    "the probe must survive the poisoned environment it is given:\n" + out + err,
  );
  const line = out.trim().split("\n").filter((l) => l.startsWith("{")).pop() ?? "";
  const got = JSON.parse(line) as { dir: string; log: string[]; top?: string };
  assertEquals(got.log, ["probe"], "the fixture's commit must land in the FIXTURE");
  assertEquals(
    got.top,
    got.dir,
    "the product must resolve the fixture's repo, not the one GIT_DIR names",
  );
  assertEquals(
    await gitIn(sentinel, ["rev-parse", "HEAD"]),
    before.head,
    "the sentinel's HEAD moved",
  );
  assertEquals(
    await gitIn(sentinel, ["ls-files"]),
    before.files,
    "the sentinel's index was replaced",
  );
  assertEquals(
    await sha256(join(gitDir, "index")),
    before.index,
    "the sentinel's index file was rewritten",
  );
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
