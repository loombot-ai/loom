/**
 * THE RETIRED NAME'S OWN TESTS - and the third one is the point: the word is PUT BACK and the gate reds.
 *
 * A gate that is only ever green on the tree has proved nothing about the tree. So `03` writes a page holding
 * the retired name into a scratch tree and asserts the scanner names the file and the line, which is the
 * evidence that the green in `01` means "nothing here" rather than "nothing examined". `04` pins the
 * exclusions: `deno.lock` IS read (a lock file holds specifiers, so a rename that missed it leaves the tree
 * unresolvable) and `.git` is not (history is the record of what was, and rewriting it is a lie about the
 * past). `05` pins the shape the rename leaves behind - the launcher, the installer and `deno.json` know
 * exactly two command names - because a gate on the OLD word cannot notice the new ones going wrong.
 */
import { assert, assertEquals } from "@std/assert";
import { join } from "@std/path";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
import {
  findHqRoot,
  HQ_SKIP,
  LOOM_SKIP,
  RETIRED,
  scanTree,
  type Tree,
} from "../tools/retired_name_gate.ts";

/** The repository root, from this file's own place. */
const ROOT = join(import.meta.dirname!, "..");

/** The two command names the product has, and the only two the launcher and the installer may know. */
const COMMANDS = ["loom", "loombot"];

/** Every hit, as one readable block: what a red says has to name the file and the line to edit. */
function report(
  where: string,
  hits: readonly { file: string; line: number; text: string }[],
): string {
  const shown = hits.slice(0, 20).map((hit) => `  ${where}/${hit.file}:${hit.line}  ${hit.text}`);
  const more = hits.length > shown.length ? [`  … and ${hits.length - shown.length} more`] : [];
  return [
    `the retired binary name is back in ${hits.length} place(s):`,
    ...shown,
    ...more,
    "",
    "Fix the spelling, not this test: the two commands are `loom` and `loombot`.",
  ]
    .join("\n");
}

Deno.test("01 the loom tree names exactly two commands", async () => {
  const result = await scanTree({ root: ROOT, skip: LOOM_SKIP });
  assertEquals(result.hits, [], report("loom", result.hits));
  // The scan has to have READ something, or a green here is a green on an empty list.
  assert(
    result.scanned.length > 500,
    `only ${result.scanned.length} files were read - the walk is not finding the tree`,
  );
});

/** Where loom-hq is on this machine, resolved once so `ignore` can be decided at module load. */
const HQ_ROOT = await findHqRoot(ROOT);

Deno.test({
  name:
    "02 loombot.ai's own tree names exactly two commands (IGNORED when loom-hq is not on this machine)",
  ignore: HQ_ROOT === null,
  fn: async () => {
    const result = await scanTree({ root: HQ_ROOT!, skip: HQ_SKIP });
    assertEquals(result.hits, [], report("loom-hq", result.hits));
    assert(result.scanned.length > 100, `only ${result.scanned.length} files were read in loom-hq`);
    // Its built pages are TRACKED and SERVED, so they are scanned here rather than skipped like loom's dist/.
    assert(
      result.scanned.some((file) => file.includes("landing/dist/") && file.endsWith(".html")),
      "loom-hq's served pages were not among the files read, so the hq half of the gate covers nothing",
    );
  },
});

Deno.test("03 a planted copy in a page is caught, with its file and line", async () => {
  const dir = await scratchDir("retired-name-");
  const tree: Tree = { root: dir, skip: [] };
  // A page, a script and a doc: the three kinds of place the word leaked into.
  await Deno.writeTextFile(join(dir, "index.html"), "<p>open the page at loombot</p>\n");
  await Deno.writeTextFile(
    join(dir, "page.js"),
    ["const one = 1;", "// started by the " + RETIRED + " process", "export { one };"].join("\n"),
  );
  await Deno.writeTextFile(join(dir, "README.md"), "run " + RETIRED.toUpperCase() + " --help\n");
  const result = await scanTree(tree);
  assertEquals(result.hits.map((hit) => [hit.file, hit.line]), [["README.md", 1], ["page.js", 2]]);
});

Deno.test("04 the exclusions are the stated ones: deno.lock is read, .git and binaries are not", async () => {
  const loom = await scanTree({ root: ROOT, skip: LOOM_SKIP });
  assert(
    loom.scanned.includes("deno.lock"),
    "deno.lock was not read - a rename that misses the lock file leaves the tree unresolvable",
  );
  // Every directory the walk refused is one the rules name, and the two that matter here were refused.
  const declared = LOOM_SKIP.map((rule) => rule.path);
  assertEquals(loom.skippedDirs.filter((dir) => !declared.includes(dir)), []);
  for (const dir of [".git", "dist"]) {
    // **IN A GIT WORKTREE `.git` IS A FILE** (2026-11-27, measured in `/Users/xxie/trees/loom-modal`): `git worktree add`
    // writes a pointer file where the checkout's repository would be, so the walk never enters it and has no refused
    // DIR to report - the same rule, answered by the tree it is standing in. What is asserted either way is the rule
    // (the name is one the skip list states) and, when the directory DOES exist, that the walk refused it.
    assert(declared.includes(dir), `${dir} is not one of the rules LOOM_SKIP states`);
    let isDir = false;
    try {
      isDir = Deno.statSync(new URL(`../${dir}`, import.meta.url)).isDirectory;
    } catch {
      isDir = false;
    }
    assert(!isDir || loom.skippedDirs.includes(dir), `${dir} was not skipped`);
  }
  assert(
    !loom.scanned.some((file) => file.startsWith(".git/")),
    "git history must not be read as the tree",
  );

  // The same rules, on a fixture: a binary is passed over by its BYTES, and a skipped directory by its path.
  const dir = await scratchDir("retired-name-skips-");
  const tree: Tree = { root: dir, skip: [{ path: "vendor", why: "vendored asset" }] };
  await Deno.writeTextFile(join(dir, "clean.txt"), "two commands, no third\n");
  await Deno.mkdir(join(dir, "vendor"), { recursive: true });
  await Deno.writeTextFile(join(dir, "vendor", "asset.js"), "// " + RETIRED + "\n");
  await Deno.writeFile(
    join(dir, "image.png"),
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0x0d]),
  );
  const result = await scanTree(tree);
  assertEquals(result.hits, []);
  assertEquals(result.scanned, ["clean.txt"]);
  assertEquals(result.skippedDirs, ["vendor"]);
  assertEquals(result.binaries, 1);
});

Deno.test("05 the launcher, the installer and deno.json know exactly the two command names", async () => {
  const launcher = await Deno.readTextFile(join(ROOT, "packaging/loom.sh"));
  const dispatched = launcher.match(/^\s{2}([a-z|]+)\)\s*;;$/m);
  assert(dispatched !== null, "packaging/loom.sh has no dispatch line for the launcher's own name");
  assertEquals(dispatched![1].split("|").sort(), COMMANDS.slice().sort());

  const installer = await Deno.readTextFile(join(ROOT, "install.sh"));
  const loop = installer.match(/for name in ([a-z ]+); do/);
  assert(loop !== null, "install.sh has no launcher loop");
  assertEquals(loop![1].trim().split(/\s+/).sort(), COMMANDS.slice().sort());

  const config = JSON.parse(await Deno.readTextFile(join(ROOT, "deno.json"))) as {
    tasks: Record<string, string>;
  };
  for (const command of COMMANDS) {
    assertEquals(config.tasks[command], `deno run -A ${command}/main.ts`);
  }
  const fromTheOldName = Object.keys(config.tasks).filter((task) => task.includes(RETIRED));
  assertEquals(fromTheOldName, [], "deno.json still carries a task named after the retired binary");

  // And the source directories the two tasks point at are the two that exist.
  for (const command of COMMANDS) {
    const stat = await Deno.stat(join(ROOT, command, "main.ts"));
    assert(stat.isFile, `${command}/main.ts is what the task runs, and it is not there`);
  }
});

removeScratchAtEnd();
