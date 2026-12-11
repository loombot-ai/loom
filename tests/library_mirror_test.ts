/**
 * THE LIBRARY MIRROR, JUDGED ON THE THREE WAYS IT COULD SILENTLY DAMAGE A PUBLIC REPO.
 *
 * Every case runs against a scratch `git init --bare` in `$TMPDIR` and a synthetic loom checkout - nothing
 * here touches `loombot-ai/library`, and `publish()`'s `root` is a rig, not this repository.
 *
 *   (a) A SECOND RUN OF AN UNCHANGED TREE MAKES NO COMMIT. The comparison is by sha256 per file and the
 *       record is rewritten only when the file list moved, so the mirror's commit count is the assertion -
 *       not the printed sentence.
 *   (b) A DIRTY TREE REFUSES BEFORE ANYTHING IS WRITTEN. `PROVENANCE` names the loom commit the published
 *       bytes came from, so an uncommitted change would publish bytes no commit holds. The mirror's commit
 *       count and HEAD are asserted UNCHANGED, which is what "before anything" means.
 *   (c) A RECORD FROM A COMMIT THAT IS NOT AN ANCESTOR OF HEAD REFUSES. That is the case where somebody
 *       published from a newer loom, or this checkout is behind: publishing here would move the public tree
 *       BACKWARDS, and overwriting newer bytes with older ones is the one damage a mirror can do that no
 *       later run can see.
 *
 * And one cheap extra, because it is the mirror's own answer to "where does an edit go": the published
 * README's first paragraph is the notice.
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import { join } from "@std/path";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
import {
  MirrorError,
  NOTICE,
  type Plan,
  PROVENANCE,
  publish,
  README,
  resolvePublicDir,
} from "../tools/library_mirror.ts";

async function git(args: string[], cwd: string): Promise<string> {
  const r = await new Deno.Command("git", { args, cwd, stdout: "piped", stderr: "piped" })
    .output();
  if (r.code !== 0) {
    throw new Error(
      "git " + args.join(" ") + " in " + cwd + " exited " + r.code + ": " +
        new TextDecoder().decode(r.stderr).trim(),
    );
  }
  return new TextDecoder().decode(r.stdout).trim();
}

async function put(path: string, text: string): Promise<void> {
  await Deno.mkdir(join(path, ".."), { recursive: true });
  await Deno.writeTextFile(path, text);
}

/** A repo with an identity of its own and no signing: a rig, never a checkout of anybody's. */
async function init(dir: string, files: Record<string, string>, message: string): Promise<void> {
  await Deno.mkdir(dir, { recursive: true });
  await git(["init", "--quiet", "-b", "main", dir], dir);
  await git(["config", "user.name", "library mirror test"], dir);
  await git(["config", "user.email", "mirror-test@example.invalid"], dir);
  await git(["config", "commit.gpgsign", "false"], dir);
  for (const [rel, text] of Object.entries(files)) await put(join(dir, rel), text);
  await git(["add", "-A"], dir);
  await git(["commit", "--quiet", "-m", message], dir);
}

const WHEN = () => new Date("2026-12-11T00:00:00Z");

/** One rig: a synthetic loom with a system library, and a clone of an empty mirror repo. */
async function rig() {
  const scratch = await scratchDir("mirror-test-");
  const loom = join(scratch, "loom");
  const bare = join(scratch, "mirror.git");
  const mirror = join(scratch, "mirror");
  await init(loom, {
    "loom/library/alpha/README.md": "# alpha\n\nAn entry.\n",
    "loom/library/README.md": "# the system library\n",
  }, "alpha");
  await git(["init", "--quiet", "--bare", "-b", "main", bare], scratch);
  await git(["clone", "--quiet", bare, mirror], scratch);
  await git(["config", "user.name", "library mirror test"], mirror);
  await git(["config", "user.email", "mirror-test@example.invalid"], mirror);
  await git(["config", "commit.gpgsign", "false"], mirror);
  // THE MIRROR CARRIES A README OF ITS OWN, so the notice has a body to sit above (the real one does).
  await put(join(mirror, README), "# loom entries\n\nWhat we learned the hard way.\n");
  await git(["add", README], mirror);
  await git(["commit", "--quiet", "-m", "seed: the carried README"], mirror);
  const log: string[] = [];
  const run = (): Promise<Plan> =>
    publish({
      root: loom,
      publicDir: mirror,
      dry: false,
      anyRemote: true,
      branch: "main",
      now: WHEN,
      log: (line) => log.push(line),
    });
  return { scratch, loom, mirror, log, run };
}

const commits = (dir: string) => git(["rev-list", "--count", "HEAD"], dir).then(Number);
const head = (dir: string) => git(["rev-parse", "HEAD"], dir);

/**
 * **A CANDIDATE THAT IS NOT THERE IS SKIPPED, NOT FATAL** (2026-12-11). `resolvePublicDir` probes `../library` and
 * then `../loombot-ai/library`, and it probes by SPAWNING git with the candidate as its cwd - so a path that does
 * not exist makes `Deno.Command` THROW instead of answering a status, and the search died on its first miss:
 * `deno task library:mirror --dry` refused with `Failed to spawn '/usr/local/bin/git': No such cwd
 * '/Users/xxie/Workspace/library'` on the machine where the SECOND candidate is the checkout.
 *
 * The fixture is the same shape: a root whose sibling `library` is a plain directory and whose sibling
 * `loombot-ai/library` is a repository.
 */
Deno.test("library mirror: a candidate that is not a checkout is skipped, not fatal", async () => {
  const tmp = await scratchDir("mirror-resolve");
  const root = join(tmp, "loom");
  const plain = join(tmp, "library");
  const real = join(tmp, "loombot-ai", "library");
  for (const dir of [root, plain, real]) await Deno.mkdir(dir, { recursive: true });
  await init(real, { "README.md": "seed\n" }, "seed");
  assertEquals(
    await resolvePublicDir(root),
    Deno.realPathSync(real),
    "the search must skip a sibling that is a directory and not a repository",
  );
});

Deno.test("library mirror: a second run of an unchanged tree makes NO commit", async () => {
  const r = await rig();
  const first = await r.run();
  assert(first.changes > 0, "the first publish wrote nothing, so there is nothing to re-run");
  const after = await commits(r.mirror);
  assertEquals(after, 2, "the first publish did not make exactly one commit over the seed");
  const second = await r.run();
  assertEquals(second.changes, 0, "the second run planned changes for an unchanged tree");
  assertEquals(
    await commits(r.mirror),
    after,
    "the second run of an unchanged tree made a commit",
  );
  assert(
    r.log.some((line) => line.includes("nothing to publish:") && line.includes("0 changed")),
    "the second run did not say it published nothing: " + r.log.join(" | "),
  );
  // AND THE MIRROR'S README CARRIES THE NOTICE, which is the answer to "where does an edit go".
  const published = await Deno.readTextFile(join(r.mirror, README));
  assert(
    published.startsWith(NOTICE),
    "the published README does not open with the notice: " + published.slice(0, 120),
  );
});

Deno.test("library mirror: a dirty tree refuses BEFORE anything is written", async () => {
  const r = await rig();
  await r.run();
  const at = await head(r.mirror);
  const n = await commits(r.mirror);
  await put(join(r.loom, "loom/library/beta/README.md"), "# beta\n\nAn uncommitted entry.\n");
  await assertRejects(
    () => r.run(),
    MirrorError,
    "the tree is dirty",
  );
  assertEquals(await head(r.mirror), at, "a refused run moved the mirror's HEAD");
  assertEquals(await commits(r.mirror), n, "a refused run committed to the mirror");
  // AND THE UNCOMMITTED ENTRY NEVER REACHED THE MIRROR.
  assertEquals(
    await Deno.stat(join(r.mirror, "loom/library/beta/README.md")).then(() => true, () => false),
    false,
    "the refused run wrote the uncommitted entry into the mirror",
  );
});

Deno.test("library mirror: a record from a commit that is not an ancestor of HEAD refuses", async () => {
  const r = await rig();
  // A SECOND COMMIT, published - so the mirror's PROVENANCE names a commit that HEAD will not be.
  await put(join(r.loom, "loom/library/beta/README.md"), "# beta\n\nA second entry.\n");
  await git(["add", "-A"], r.loom);
  await git(["commit", "--quiet", "-m", "beta"], r.loom);
  const published = await head(r.loom);
  await r.run();
  const at = await head(r.mirror);
  const n = await commits(r.mirror);
  // BACK TO THE FIRST COMMIT: the published record now names a DESCENDANT of HEAD, which is the shape of
  // "somebody published from a newer loom, or this checkout is behind it".
  await git(["reset", "--quiet", "--hard", "HEAD~1"], r.loom);
  assert((await head(r.loom)) !== published, "the rig's HEAD did not move back");
  await assertRejects(
    () => r.run(),
    MirrorError,
    "NOT an ancestor",
  );
  assertEquals(await head(r.mirror), at, "a backwards refusal moved the mirror's HEAD");
  assertEquals(await commits(r.mirror), n, "a backwards refusal committed to the mirror");
  // THE MIRROR STILL HOLDS WHAT THE NEWER LOOM PUBLISHED, which is the whole point of refusing.
  const record = JSON.parse(await Deno.readTextFile(join(r.mirror, PROVENANCE))) as {
    from_loom: string;
  };
  assertEquals(record.from_loom, published, "the refusal rewrote the mirror's record");
});

// THE TEMP DIRS THIS FILE MADE, REMOVED AT ITS END: `tests/fixtures/scratch.ts`, one line per file.
removeScratchAtEnd();
