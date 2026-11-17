/**
 * `deno task library:publish` MOVES WHAT CHANGED AND NOTHING ELSE.
 *
 * WHAT THIS IS ABOUT. Publishing the system library to `loombot-ai/library` used to be a hand step with no
 * gate, and nothing compared the two trees - by the commit `library.pin.json` now pins they had already drifted
 * in nine files, and the public copies of the 7 KEPT folders were stale. `tools/library_publish.ts` is the
 * command that replaced the hand step, and it is judged on two properties, both asserted here against a
 * SCRATCH `git init --bare` in `$TMPDIR` - nothing in this file pushes anywhere real:
 *
 *   A. A PUBLISH OF AN UNCHANGED TREE IS A NO-OP. Run over the REAL tree, the second publish writes nothing,
 *      commits nothing, pushes nothing, says `nothing to publish: ... N file(s) compared, 0 changed`, and
 *      leaves the public repo at the same commit. It also asserts the tree the first publish wrote is the
 *      RIGHT bytes: the 7 kept folders byte-for-byte from THIS repo (never from the pin, which is where the
 *      `/a/` against `/session/` staleness lives) and the 16 entries byte-for-byte from the pin's cache.
 *
 *   B. A PUBLISH AFTER ONE ENTRY CHANGES MOVES EXACTLY THAT ENTRY. Over a synthetic rig - its own pin, its own
 *      cache, its own loom checkout - the second publish's commit touches EXACTLY `loom/alpha/README.md` and
 *      leaves `loom/beta/README.md` at the same git object it had. That is the property a `rsync --delete` or
 *      a re-copy of the whole tree would fail while looking correct.
 *
 * C. AND A TREE THAT IS NOT READY IS REFUSED, not published: a source file that is not committed, a folder
 *    under `loom/` that `library.pin.json` classifies as neither an entry nor kept, and a `--public` that is
 *    a SUBDIRECTORY of its own work tree (where `git status` with a repo-relative path reports nothing).
 *
 * WHAT NEEDS SOMETHING THE MACHINE MUST HAVE, and skips with a reason rather than passing over nothing: A
 * needs the pin fetched (`deno task library:sync`) and `git`; the synthetic tests need `git` alone.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import {
  PROVENANCE,
  provenanceLine,
  PUBLIC_LOOM,
  publish,
  PublishError,
} from "../tools/library_publish.ts";
import {
  cacheDir,
  cacheRoot,
  LIBRARY,
  readPin,
  treeDigest,
  treeFiles,
} from "../tools/library_pin.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const ROOT = fromFileUrl(new URL("../", import.meta.url)).replace(/\/+$/, "");
/** A well-formed but fictional commit: the pin checks the SHAPE of a sha, and these rigs never fetch. */
const FAKE_COMMIT = "0123456789abcdef0123456789abcdef01234567";
/** A fixed clock, so `PROVENANCE` is the same text on two runs of the same tree - the no-op's condition. */
const WHEN = () => new Date("2026-11-17T00:00:00Z");

async function git(args: string[], cwd: string): Promise<string> {
  const r = await new Deno.Command("git", { args, cwd, stdout: "piped", stderr: "piped" }).output();
  const out = new TextDecoder().decode(r.stdout).trim();
  if (r.code !== 0) {
    throw new Error(
      "git " + args.join(" ") + " in " + cwd + " exited " + r.code + ": " +
        new TextDecoder().decode(r.stderr).trim(),
    );
  }
  return out;
}

async function write(path: string, text: string): Promise<void> {
  await Deno.mkdir(join(path, ".."), { recursive: true });
  await Deno.writeTextFile(path, text);
}

/** `git init` a scratch repo with a committed tree, an identity of its own, and no signing: a rig. */
async function commitRepo(
  dir: string,
  files: Record<string, string>,
  message: string,
): Promise<void> {
  await Deno.mkdir(dir, { recursive: true });
  await git(["init", "--quiet", "-b", "main", dir], dir);
  await git(["config", "user.name", "library publish test"], dir);
  await git(["config", "user.email", "publish-test@example.invalid"], dir);
  await git(["config", "commit.gpgsign", "false"], dir);
  for (const [rel, text] of Object.entries(files)) await write(join(dir, rel), text);
  await git(["add", "-A"], dir);
  await git(["commit", "--quiet", "-m", message], dir);
}

/** A checkout of a scratch bare remote, seeded the way a reader finds the public repo: README + LICENSE. */
async function publicCheckout(dir: string): Promise<string> {
  const bare = join(dir, "remote.git");
  await Deno.mkdir(bare, { recursive: true });
  await git(["init", "--bare", "--quiet", bare], dir);
  const co = join(dir, "public");
  await commitRepo(co, {
    "README.md": "# loom entries\n\nWhat we learned the hard way, one folder per entry.\n",
    "LICENSE.md": "# Licensing\n\nText is CC BY 4.0; code beside an entry is MIT.\n",
  }, "the public repo, as a reader finds it");
  await git(["remote", "add", "origin", bare], co);
  await git(["push", "--quiet", "-u", "origin", "main"], co);
  return co;
}

/**
 * A CACHE A PUBLISH WILL TRUST: the entry folders plus a `manifest.json` this rig recomputed, so a second
 * write is a NEW fetch rather than the tampered cache `verifyCache` exists to refuse.
 */
async function writeCache(
  cacheRoot: string,
  entries: Record<string, Record<string, string>>,
): Promise<void> {
  const dir = join(cacheRoot, FAKE_COMMIT);
  const names = Object.keys(entries).sort();
  for (const name of names) {
    for (const [rel, text] of Object.entries(entries[name])) {
      await write(join(dir, "entries", name, rel), text);
    }
  }
  const files = await treeFiles(join(dir, "entries"), names);
  const manifest = {
    repo: "https://example.invalid/library",
    commit: FAKE_COMMIT,
    folders: names,
    files,
    digest: await treeDigest(files),
  };
  await write(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
}

/** The synthetic rig: a loom checkout with its own pin and one kept folder, a cache, and a public repo. */
interface Rig {
  readonly root: string;
  readonly cache: string;
  readonly publicDir: string;
}

async function rig(dirName: string): Promise<Rig> {
  const dir = await scratchDir("loom-publish-" + dirName + "-");
  const root = join(dir, "loom");
  const cache = join(dir, "cache");
  await commitRepo(root, {
    "library.pin.json": JSON.stringify(
      {
        repo: "https://example.invalid/library",
        commit: FAKE_COMMIT,
        why: "a rig's pin: the shape is what is under test, not a real fetch",
        entries: ["alpha", "beta"],
        kept: [{ name: "prog", why: "carries a program the rig starts" }],
      },
      null,
      2,
    ) + "\n",
    // The library ROOT's own file: it sits at `loom/README.md` in the public repo, beside the folders.
    [LIBRARY + "/README.md"]: "# the library root\n",
    [LIBRARY + "/prog/run.ts"]: "export const prog = 1;\n",
    [LIBRARY + "/prog/README.md"]: "# prog\n\nSomething the rig runs.\n",
  }, "the loom checkout a rig publishes from");
  await writeCache(cache, {
    alpha: { "README.md": "# alpha\n\nA lesson, version one.\n" },
    beta: { "README.md": "# beta\n\nAnother lesson.\n" },
  });
  const publicDir = await publicCheckout(dir);
  return { root, cache, publicDir };
}

/** What a publish is pointed at in a rig: no gates (they read the REAL checkout), a fixed clock. */
function optsFor(r: Rig, over: Record<string, unknown> = {}) {
  const lines: string[] = [];
  return {
    lines,
    opts: {
      publicDir: r.publicDir,
      root: r.root,
      cacheRoot: r.cache,
      gates: false,
      allowAnyRemote: true,
      now: WHEN,
      log: (line: string) => lines.push(line),
      ...over,
    },
  };
}

/** The paths one commit changed, from git's own name-only list. */
async function changedPaths(co: string, rev = "HEAD~1..HEAD"): Promise<string[]> {
  const out = await git(["diff", "--name-only", rev], co);
  return out.split("\n").filter(Boolean).sort();
}

Deno.test("publish: the REAL tree, once - then the same tree is a no-op, and the kept folders came from here", async () => {
  const pin = await readPin(ROOT);
  const cached = await Deno.stat(join(cacheDir(pin), "manifest.json")).then(
    () => true,
    () => false,
  );
  if (!cached) {
    console.log("SKIPPED: the pin has not been fetched - `deno task library:sync`");
    return;
  }
  const dir = await scratchDir("loom-publish-real-");
  const co = await publicCheckout(dir);

  const log: string[] = [];
  // The REAL checkout with the gates ON: this is the run a lead makes, so step 1 runs exactly as it ships.
  // --any-remote, because this rig's origin is a scratch bare and not the pin's repo: the refusal that guards
  // a real publish is exactly the one that fired when this line was missing.
  const real = () => ({
    publicDir: co,
    root: ROOT,
    cacheRoot: cacheRoot(),
    gates: true,
    allowAnyRemote: true,
    log: (line: string) => log.push(line),
  });

  const first = await publish(real());
  assert(
    first.published,
    "the first publish over a freshly seeded public repo must commit something",
  );
  assert(
    first.plan.writes.length > 0,
    "a tree that had nothing to write is not the tree this test is about",
  );
  assertEquals(first.verification?.ref, "origin/main");
  assert(
    first.verification!.checks.length >= 3,
    "PROVENANCE plus one entry and one kept folder were compared",
  );

  // THE BYTES: kept folders from THIS repo, entries from the pin's cache - never the other way round.
  const keptNames = pin.kept.map((k) => k.name);
  const coLoom = join(co, PUBLIC_LOOM);
  assertEquals(
    await treeDigest(await treeFiles(coLoom, keptNames)),
    await treeDigest(await treeFiles(join(ROOT, LIBRARY), keptNames)),
    "the 7 kept folders in the public tree must be THIS repo's bytes, byte for byte - the pin's copies are stale",
  );
  assertEquals(
    await treeDigest(await treeFiles(coLoom, pin.entries)),
    await treeDigest(await treeFiles(join(cacheDir(pin), "entries"), pin.entries)),
    "the 16 entries must be the pinned commit's bytes",
  );

  // PROVENANCE, and the commit message that repeats its first line.
  const provenance = await Deno.readTextFile(join(co, PROVENANCE));
  const lines = provenance.split("\n");
  const head = await git(["rev-parse", "HEAD"], ROOT);
  assertEquals(lines[0], "# PROVENANCE");
  // The shape the sentence function writes, pinned so a reworded line is a failure rather than a drift.
  assertEquals(
    provenanceLine(head, "2026-11-17"),
    "from loom " + head + ", library as of 2026-11-17",
  );
  // And the file itself: the commit it names is THIS checkout's HEAD. The date is not asserted here - the
  // publish takes the real clock, so a run that straddles midnight would be a false red.
  assert(lines[2].startsWith("from loom " + head + ", library as of "), lines[2]);
  assert(/^from loom [0-9a-f]{40}, library as of \d{4}-\d{2}-\d{2}$/.test(lines[2]), lines[2]);
  assertEquals(log[0].includes("library.pin.json"), true, "step 1 names the file the pin lives in");
  const message = await git(["log", "-1", "--format=%B"], co);
  assertEquals(
    message.split("\n")[0],
    lines[2],
    "the commit message opens with the provenance line",
  );
  assertStringIncludes(
    provenance,
    pin.commit,
    "PROVENANCE names the pinned commit the entries came from",
  );

  const commitsAfterFirst = Number(await git(["rev-list", "--count", "HEAD"], co));
  assertEquals(commitsAfterFirst, 2, "the seed commit and the publish - nothing else");

  // PROPERTY A: the same tree again is a no-op, and it is a no-op that SAYS what it compared.
  const second = await publish(real());
  assert(!second.published, "a publish of an unchanged tree must not commit");
  assertStringIncludes(second.sentence, "nothing to publish");
  assertEquals(
    second.verification,
    null,
    "nothing was pushed, so nothing is claimed to be verified",
  );
  assertEquals(second.plan.writes.length, 0);
  assertEquals(second.plan.deletes.length, 0);
  assertEquals(second.plan.provenanceWrite, false);
  assertEquals(
    await git(["status", "--porcelain"], co),
    "",
    "a no-op leaves the checkout untouched",
  );
  assertEquals(Number(await git(["rev-list", "--count", "HEAD"], co)), commitsAfterFirst);
  assertEquals(await git(["rev-parse", "HEAD"], co), await git(["rev-parse", "origin/main"], co));
});

Deno.test("publish: ONE entry changes and EXACTLY that entry moves", async () => {
  const r = await rig("one-entry");
  const { lines, opts } = optsFor(r);

  const first = await publish(opts);
  assert(first.published, "the first publish of a rig must commit");
  assert(
    first.plan.writes.some((w) => w.path === PUBLIC_LOOM + "/alpha/README.md"),
    "the rig's entries are written on the first publish",
  );
  assertEquals(first.plan.deletes, []);
  assertEquals(lines.length > 0, true);

  // ONE ENTRY'S BYTES CHANGE, which in the real system is a new pin commit and a new fetch; here it is the
  // same rig's cache written again, with the manifest recomputed so the cache stays one a publish trusts.
  await writeCache(r.cache, {
    alpha: { "README.md": "# alpha\n\nA lesson, version TWO.\n" },
    beta: { "README.md": "# beta\n\nAnother lesson.\n" },
  });

  const second = await publish(optsFor(r).opts);
  assert(second.published, "a changed entry must be published");
  assertEquals(
    await changedPaths(r.publicDir),
    [PUBLIC_LOOM + "/alpha/README.md"],
    "the second publish's commit moves exactly the one entry that changed - no beta, no prog, no root file",
  );
  assertEquals(
    await git(["status", "--porcelain"], r.publicDir),
    "",
    "and it leaves the checkout clean",
  );

  // The untouched entry did not merely look untouched: it is the SAME git object, which is the claim a
  // re-copy of the whole tree cannot make.
  assertEquals(
    await git(["rev-parse", "HEAD~1:" + PUBLIC_LOOM + "/beta/README.md"], r.publicDir),
    await git(["rev-parse", "HEAD:" + PUBLIC_LOOM + "/beta/README.md"], r.publicDir),
  );
  assertEquals(
    await Deno.readTextFile(join(r.publicDir, PUBLIC_LOOM, "alpha", "README.md")),
    "# alpha\n\nA lesson, version TWO.\n",
  );

  // PROPERTY A again, on the rig: the tree just published is the tree, so publishing it is nothing.
  const third = await publish(optsFor(r).opts);
  assert(!third.published);
  assertStringIncludes(third.sentence, "nothing to publish");
});

Deno.test("publish: an uncommitted source, an unclassified folder and a subdirectory are REFUSED", async () => {
  const r = await rig("refusals");
  const first = await publish(optsFor(r).opts);
  assert(first.published);

  // 1. A SOURCE FILE THAT IS NOT COMMITTED. The published bytes would come from a tree no commit holds, and
  //    `PROVENANCE` names a commit - so this is refused before anything is written.
  await write(join(r.root, LIBRARY, "prog", "run.ts"), "export const prog = 2;\n");
  const dirty = await publish(optsFor(r).opts).catch((e) => e);
  assert(
    dirty instanceof PublishError,
    "an uncommitted source file must be refused, not published",
  );
  assertEquals(dirty.step, "gate the source: a committed tree");
  assertStringIncludes(dirty.message, LIBRARY + "/prog/run.ts");
  await git(["checkout", "--", LIBRARY + "/prog/run.ts"], r.root);

  // 2. A FOLDER UNDER `loom/` THE PIN CLASSIFIES AS NEITHER. A publish writes the tree its sources describe,
  //    so it would DELETE this: a human classifies it in `library.pin.json` instead.
  await write(join(r.publicDir, PUBLIC_LOOM, "ghost", "README.md"), "# ghost\n");
  const stray = await publish(optsFor(r).opts).catch((e) => e);
  assert(stray instanceof PublishError);
  assertEquals(stray.step, "stage the whole public tree");
  assertStringIncludes(stray.message, PUBLIC_LOOM + "/ghost/");
  await Deno.remove(join(r.publicDir, PUBLIC_LOOM, "ghost"), { recursive: true });

  // 3. A `--public` THAT IS A SUBDIRECTORY OF ITS OWN WORK TREE: `git status` with a repo-relative path run
  //    from inside a subdirectory silently reports nothing, so the publish refuses to be pointed at one.
  const sub = await publish({ ...optsFor(r).opts, publicDir: join(r.publicDir, PUBLIC_LOOM) })
    .catch((e) => e);
  assert(sub instanceof PublishError);
  assertEquals(sub.step, "locate the public checkout");
  assertStringIncludes(sub.message, "ROOT of the checkout");
});

removeScratchAtEnd();
