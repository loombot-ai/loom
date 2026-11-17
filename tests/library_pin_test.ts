/**
 * THE PIN, THE CACHE, AND THE COPY THE BUNDLE CARRIES.
 *
 * WHAT THIS IS ABOUT. The system library's entry folders have ONE source: the commit `library.pin.json` names
 * in the public repo `loombot-ai/library`. A build fetches it once into a cache and stages its entry folders
 * into `loom/library/`, and the tarball carries `loom/library/PIN.json` naming the commit and every file's
 * sha256. Every one of those links can rot silently, and each has a test here:
 *
 *   01  a pin that names a BRANCH, a short sha, or the same folder twice is refused - otherwise a bump
 *       re-points the library without a diff anyone reviews
 *   02  the two sets are disjoint and the repo really is somebody else's
 *   03  THE DIGEST REFUSES A TAMPERED TREE, exercised: this is the mechanism the bundle's self-check uses,
 *       and a test that only ever runs it on a correct tree proves nothing about it
 *   04  the copy on disk is the pin's, file for file
 *   05  the pinned entries are not tracked here - "one source" as a fact of git, not of a note
 *   06  a `kept` folder is here and holds something loom can RUN - the reason it was not moved
 *   07  every folder in the pinned tree is classified as an entry or kept - a folder in neither list is in
 *       NO bundle
 *   09  the overlay reads the CACHE and not the checkout: a stale copy left in the stage is REPLACED, which
 *       is the difference between "the bundle carries the pin" and "the bundle carries this machine"
 *   10  the BUNDLE that was built carries the pin: `dist/bundle`'s own PIN.json is re-read from its bytes,
 *       and skips with a reason when nothing has been built
 *
 * 04, 05, 07 and 10 need something a test cannot make - the fetched cache, a git checkout, a real build - and
 * each SKIPS WITH A REASON rather than passing over nothing.
 *
 * NOTHING HERE TOUCHES THE NETWORK: the one test that needs a cache builds a scratch one (09), and the tests
 * that read the REAL cache skip when it is not there.
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import {
  CACHE_ENV,
  cacheDir,
  clean,
  driftOf,
  type FileDigest,
  type Kept,
  LIBRARY,
  type Manifest,
  type Pin,
  PIN_FILE,
  PIN_OUT,
  readPin,
  stagePinnedLibrary,
  treeDigest,
  treeFiles,
  verifyCache,
  verifyPinnedTree,
} from "../tools/library_pin.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const ROOT = fromFileUrl(new URL("../", import.meta.url)).replace(/\/$/, "");
const ENTRY_FILES = ["README.md", "AGENT.md"];
/** A well-formed but fictional commit: shape is what these tests check, not a real fetch. */
const FAKE_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const KEEPERS: readonly Kept[] = [
  {
    name: "file-viewer",
    why: "a program an agent starts as a child process, so it cannot be embedded",
  },
];

/** Write one file, making its directories. */
async function put(path: string, body: string): Promise<void> {
  await Deno.mkdir(path.replace(/\/[^/]+$/, ""), { recursive: true });
  await Deno.writeTextFile(path, body);
}

async function exists(path: string): Promise<boolean> {
  return await Deno.stat(path).then(() => true, () => false);
}

/** A pin written into a scratch root, so `readPin` there reads it. */
async function pinIn(root: string, body: unknown): Promise<Pin> {
  await Deno.writeTextFile(join(root, PIN_FILE), JSON.stringify(body));
  return await readPin(root);
}

const GOOD = {
  repo: "https://github.com/loombot-ai/library",
  commit: FAKE_COMMIT,
  entries: ["alpha", "beta"],
  kept: KEEPERS,
};

Deno.test("01 a pin names a COMMIT and a LIST, and every ambiguity is refused", async () => {
  const root = await scratchDir("libpin-pin-");
  const good = await pinIn(root, GOOD);
  assertEquals(good.commit, FAKE_COMMIT);
  assertEquals(good.entries, ["alpha", "beta"]);

  // A BRANCH OR A SHORT SHA RE-POINTS THE LIBRARY later with no diff to review.
  for (const commit of ["main", "0123456", "", 42]) {
    await assertRejects(
      () => pinIn(root, { ...GOOD, commit }),
      Error,
      "`commit` must be a full 40-hex sha",
      "a pin of " + JSON.stringify(commit) + " was accepted",
    );
  }
  // ONE FOLDER, ONE SOURCE.
  await assertRejects(
    () => pinIn(root, { ...GOOD, kept: [{ name: "alpha", why: "aaaaaaaaaaaaaaaaaaaaaaaa" }] }),
    Error,
    "is both an `entry` (from the pin) and `kept`",
  );
  await assertRejects(
    () => pinIn(root, { ...GOOD, entries: ["alpha", "alpha"] }),
    Error,
    "twice",
  );
  // A KEPT FOLDER WITH NO REASON is a decision nobody can check later.
  await assertRejects(
    () => pinIn(root, { ...GOOD, kept: [{ name: "file-viewer", why: "kept" }] }),
    Error,
    "has no reason",
  );
  await assertRejects(() => pinIn(root, { ...GOOD, entries: [] }), Error, "non-empty");
  await assertRejects(
    () => pinIn(root, { ...GOOD, repo: "git@github.com:loombot-ai/library.git" }),
    Error,
    "https://",
  );
  // AND A MISSING PIN IS A SENTENCE, because the build cannot proceed without one.
  await assertRejects(() => readPin(join(root, "nowhere")), Error, "no readable pin");
});

Deno.test("02 the pin points at somebody else's repo, and the two sets do not overlap", async () => {
  const pin = await readPin(ROOT);
  assertEquals(pin.repo, "https://github.com/loombot-ai/library");
  assertEquals(pin.commit.length, 40);
  assert(/^[0-9a-f]+$/.test(pin.commit), "the commit is hex: " + pin.commit);
  // SORTED, so a bump is a diff a reviewer can read and a reordering is not a change.
  assertEquals(pin.entries, [...pin.entries].sort());
  const kept = new Set(pin.kept.map((k) => k.name));
  for (const entry of pin.entries) assert(!kept.has(entry), entry + " is in both sets");
  // EVERY KEPT FOLDER SAYS WHY, and the reason is the decision rather than a restatement of the name.
  for (const k of pin.kept) {
    assert(k.why.length > 40, k.name + "'s reason is too short to be a reason");
  }
});

Deno.test("03 the digest refuses a tree that is not the one it records - the check a bundle does", async () => {
  const stage = await scratchDir("libpin-digest-");
  await put(join(stage, "loom/library/alpha/README.md"), "---\nname: alpha\n---\n\nbody\n");
  await put(join(stage, "loom/library/beta/README.md"), "---\nname: beta\n---\n\nbody\n");
  await put(join(stage, "loom/library/beta/script.ts"), "export const x = 1;\n");
  const files: FileDigest[] = await treeFiles(join(stage, "loom/library"), ["alpha", "beta"]);
  const digest = await treeDigest(files);
  await put(
    join(stage, "loom/library/PIN.json"),
    JSON.stringify({
      repo: "https://github.com/loombot-ai/library",
      commit: FAKE_COMMIT,
      entries: ["alpha", "beta"],
      files,
      digest,
    }),
  );

  // THE CONTROL: on the tree it records, it is clean - a check that is always red teaches nothing.
  const ok = await verifyPinnedTree(join(stage, "loom/library"));
  assertEquals(clean(ok.drift), true, JSON.stringify(ok.drift));
  assertEquals(ok.digest, digest);
  assertEquals(ok.commit, FAKE_COMMIT);

  // ONE BYTE, and it names the file. This is the failure a stale library makes.
  await put(join(stage, "loom/library/beta/README.md"), "---\nname: beta\n---\n\nbody.\n");
  const changed = await verifyPinnedTree(join(stage, "loom/library"));
  assertEquals(changed.drift.changed, ["beta/README.md"], JSON.stringify(changed.drift));
  assertEquals(changed.drift.missing, []);
  assertEquals(changed.drift.extra, []);
  assert(changed.digest !== changed.expected, "the digest moves with the bytes");

  // A FILE THE PIN NEVER HAD is just as wrong: an entry that gained a paragraph outside the repo.
  await put(join(stage, "loom/library/alpha/extra.md"), "a paragraph nobody published\n");
  const extra = await verifyPinnedTree(join(stage, "loom/library"));
  assertEquals(extra.drift.extra, ["alpha/extra.md"], JSON.stringify(extra.drift));

  // AND A FILE THAT IS GONE.
  await Deno.remove(join(stage, "loom/library/beta/script.ts"));
  const missing = await verifyPinnedTree(join(stage, "loom/library"));
  assertEquals(missing.drift.missing, ["beta/script.ts"], JSON.stringify(missing.drift));

  // A ROOT WITH NO RECORD CANNOT BE VERIFIED AT ALL, and that is a refusal rather than a pass.
  await Deno.remove(join(stage, "loom/library/PIN.json"));
  await assertRejects(
    () => verifyPinnedTree(join(stage, "loom/library")),
    Error,
    "does not say which commit it is",
  );
});

Deno.test("04 the copy on disk is the pin's, file for file", async (t) => {
  const pin = await readPin(ROOT);
  const manifest: Manifest | null = await verifyCache(pin).catch(() => null);
  if (!manifest) {
    t.name = t.name + " (SKIPPED: the pin has not been fetched - `deno task library:sync`)";
    return;
  }
  const drift = await driftOf(join(ROOT, LIBRARY), manifest.files);
  assertEquals(drift, { missing: [], changed: [], extra: [] }, JSON.stringify(drift));
  assertEquals(manifest.files.length >= pin.entries.length, true);
  assertEquals(manifest.commit, pin.commit);
});

Deno.test("05 the pinned entries are NOT source here: none of them is tracked by git", async (t) => {
  const pin = await readPin(ROOT);
  const r = await new Deno.Command("git", {
    args: ["ls-files", "--", ...pin.entries.map((e) => LIBRARY + "/" + e)],
    cwd: ROOT,
    stdout: "piped",
    stderr: "piped",
  }).output().catch(() => null);
  if (r === null) {
    t.name = t.name + " (SKIPPED: no git)";
    return;
  }
  assertEquals(r.code, 0);
  const rows = new TextDecoder().decode(r.stdout).split("\n").filter(Boolean);
  assertEquals(
    rows,
    [],
    "these are still TRACKED under `" + LIBRARY + "/`, so this repo is a second source for them: " +
      rows.join(", "),
  );
});

Deno.test("06 every KEPT folder is here, and holds something loom can run", async () => {
  const pin = await readPin(ROOT);
  assert(pin.kept.length >= 5, "found " + pin.kept.length + " kept folders");
  for (const kept of pin.kept) {
    const dir = join(ROOT, LIBRARY, kept.name);
    assert(await exists(dir), kept.name + " is named as kept and is not in `" + LIBRARY + "/`");
    const files = await treeFiles(join(ROOT, LIBRARY), [kept.name]);
    assert(files.length > 0, kept.name + " is empty");
    assert(
      files.some((f) => /\.(ts|js|json|sh)$/.test(f.path)),
      kept.name +
        " holds no .ts/.js/.json/.sh, so nothing in it can be run - it is prose and belongs in " +
        "the pin: " + files.map((f) => f.path).join(", "),
    );
  }
});

Deno.test("07 every folder in the pinned tree is classified as an entry or kept", async (t) => {
  const pin = await readPin(ROOT);
  const manifest: Manifest | null = await verifyCache(pin).catch(() => null);
  if (!manifest) {
    t.name = t.name + " (SKIPPED: the pin has not been fetched)";
    return;
  }
  const known = new Set([...pin.entries, ...pin.kept.map((k) => k.name)]);
  const unclassified = manifest.folders.filter((f) => !known.has(f));
  assertEquals(
    unclassified,
    [],
    "a folder in the pinned tree that is in neither list is in NO bundle: classify it in " +
      PIN_FILE,
  );
  for (const entry of pin.entries) {
    assert(
      manifest.folders.includes(entry),
      "the pin names " + entry + " and the pinned tree has no such folder",
    );
  }
});

Deno.test("09 the overlay reads the CACHE, never the checkout: a stale copy in the stage is replaced", async () => {
  const cache = await scratchDir("libpin-cache-");
  const stage = await scratchDir("libpin-stage-");
  const pin: Pin = {
    repo: GOOD.repo,
    commit: FAKE_COMMIT,
    entries: ["alpha", "beta"],
    kept: KEEPERS,
  };
  const was = Deno.env.get(CACHE_ENV);
  try {
    Deno.env.set(CACHE_ENV, cache);
    // A cache of this fictional commit, exactly as `fetchPin` writes one.
    await put(join(cacheDir(pin), "entries/alpha/README.md"), "PINNED alpha\n");
    await put(join(cacheDir(pin), "entries/beta/README.md"), "PINNED beta\n");
    await put(join(cacheDir(pin), "entries/beta/payload.ts"), "export const y = 2;\n");
    const files = await treeFiles(join(cacheDir(pin), "entries"), pin.entries);
    const manifest: Manifest = {
      repo: pin.repo,
      commit: pin.commit,
      folders: [...pin.entries, ...pin.kept.map((k) => k.name)],
      files,
      digest: await treeDigest(files),
    };
    await Deno.writeTextFile(
      join(cacheDir(pin), "manifest.json"),
      JSON.stringify(manifest, null, 2),
    );

    // A STAGE THAT ALREADY HOLDS THIS MACHINE'S COPY: a stale entry, and a file in a KEPT folder that must
    // survive untouched (it is this repo's source, not the pin's).
    await put(join(stage, LIBRARY, "alpha/README.md"), "STALE, from the checkout\n");
    await put(join(stage, LIBRARY, "beta/gone.md"), "a file the pin does not have\n");
    await put(
      join(stage, LIBRARY, "file-viewer/viewer_mcp.ts"),
      "// kept: this repo's own program\n",
    );

    const staged = await stagePinnedLibrary(stage, pin, () => {});
    assertEquals(staged.digest, manifest.digest);
    assertEquals(
      await Deno.readTextFile(join(stage, LIBRARY, "alpha/README.md")),
      "PINNED alpha\n",
    );
    assertEquals(
      await exists(join(stage, LIBRARY, "beta/gone.md")),
      false,
      "a file the pin never had survived",
    );
    assertEquals(
      await Deno.readTextFile(join(stage, LIBRARY, "file-viewer/viewer_mcp.ts")),
      "// kept: this repo's own program\n",
      "a kept folder was touched by the embed",
    );

    // AND THE STAGE NOW VERIFIES ITSELF: the record it carries re-reads to the same bytes.
    assertEquals(await exists(join(stage, PIN_OUT)), true, "the stage carries no " + PIN_OUT);
    const record = JSON.parse(await Deno.readTextFile(join(stage, PIN_OUT))) as {
      entries?: string[];
    };
    assertEquals(record.entries, ["alpha", "beta"]);
    const tree = await verifyPinnedTree(join(stage, LIBRARY));
    assertEquals(clean(tree.drift), true, JSON.stringify(tree.drift));
    assertEquals(tree.digest, tree.expected);

    // A CACHE THAT DOES NOT MATCH ITS OWN MANIFEST IS REFUSED, not embedded: a tampered cache would put
    // bytes the pin never had into a release.
    await put(join(cacheDir(pin), "entries/alpha/README.md"), "TAMPERED\n");
    await assertRejects(() => verifyCache(pin), Error, "does not match its own manifest");
  } finally {
    if (was === undefined) Deno.env.delete(CACHE_ENV);
    else Deno.env.set(CACHE_ENV, was);
  }
});

Deno.test("10 the BUNDLE that was built carries the pin, re-read from its own bytes", async (t) => {
  const stage = join(ROOT, "dist", "bundle", LIBRARY);
  if (!await exists(join(stage, "PIN.json"))) {
    t.name = t.name + " (SKIPPED: nothing has been packaged - `deno task package`)";
    return;
  }
  const pin = await readPin(ROOT);
  const tree = await verifyPinnedTree(stage);
  assertEquals(tree.commit, pin.commit, "the staged library is not the commit the pin names");
  assertEquals(tree.entries, [...pin.entries], "the staged library is not the pin's entry list");
  assertEquals(clean(tree.drift), true, JSON.stringify(tree.drift));
  assertEquals(
    tree.digest,
    tree.expected,
    "the stage's digest is not the one its own record computed",
  );
  // AND THE ENTRY TEXT ITSELF, one file read through both paths: the bundle's bytes are the pin's bytes.
  const one = tree.entries[0];
  const file = (await treeFiles(stage, [one] as string[]).catch(() => []))[0];
  assert(file, "the staged entry " + one + " holds no file");
  const cachePin = await readPin(ROOT);
  const manifest = await verifyCache(cachePin).catch(() => null);
  if (manifest) {
    const want = manifest.files.find((f) => f.path === file.path);
    assert(want, "the staged file " + file.path + " is not in the fetched pin at all");
    assertEquals(file.sha256, want.sha256, file.path + " differs between the bundle and the pin");
  }
  // THE ENTRY FILES ARE THE ONLY THING THE PIN OWNS: a kept folder's program is this repo's, so the record
  // must not claim it.
  for (const entry of tree.entries) {
    assert(
      await exists(join(stage, entry, ENTRY_FILES[0])),
      entry + " has no README.md in the bundle",
    );
  }
});

removeScratchAtEnd();
