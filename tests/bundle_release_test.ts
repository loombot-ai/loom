// THE RELEASE'S BUNDLES, RUN WITHOUT BEING COMPILED.
//
// `tools/package.ts` bundles each program, stages the bundles beside the files they read at run time
// and compiles the stage. A compile is ~80 MB and a minute, so it is one gated test in package_test.ts;
// the questions that are not about the binary are asked here against the STAGE with plain `deno run`:
// does one root resolve the same files from source and from a bundle (loom/root.ts), does the bundle
// find its library, and does a repl run from the bundled child. A bundle run this way and the compiled
// binary read the same paths, so a file left out of RUNTIME_FILES fails here first.
import { assert, assertEquals } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { BUNDLED, rootPath } from "../loom/root.ts";
import { BUILTIN_DIR } from "../loom/library.ts";
import { RUNTIME_FILES, stageBundles } from "../tools/package.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const ROOT = fromFileUrl(new URL("../", import.meta.url)).replace(/\/$/, "");

async function deno(
  args: string[],
  cwd: string,
): Promise<{ code: number; out: string; err: string }> {
  const r = await new Deno.Command(Deno.execPath(), { args, cwd, stdout: "piped", stderr: "piped" })
    .output();
  const dec = new TextDecoder();
  return { code: r.code, out: dec.decode(r.stdout).trim(), err: dec.decode(r.stderr).trim() };
}

Deno.test("root: from source it is the checkout, and every runtime file is there", async () => {
  assertEquals(BUNDLED, false);
  assertEquals(rootPath(""), ROOT + "/");
  assertEquals(rootPath("loom/library/"), BUILTIN_DIR);
  for (const path of RUNTIME_FILES) {
    // The child is a build product; its source is what the checkout holds.
    const there = path === "loom/repl/js_repl.js" ? "loom/repl/js_repl.ts" : path;
    await Deno.stat(rootPath(there));
  }
});

Deno.test("root: from a bundle it is the directory the bundle is in", async () => {
  const dir = await scratchDir("loom-root-bundle-");
  try {
    const entry = join(dir, "entry.ts");
    // The entry lives in the temp dir, so it is the checkout's config that resolves @std/path for it.
    await Deno.writeTextFile(
      entry,
      `import { BUNDLED, rootPath } from "${new URL("loom/root.ts", `file://${ROOT}/`).href}";\n` +
        "console.log(JSON.stringify([BUNDLED, rootPath('')]));\n",
    );
    const out = join(dir, "out.js");
    const b = await deno(["bundle", "--config", join(ROOT, "deno.json"), "-o", out, entry], ROOT);
    assertEquals(b.code, 0, b.err);
    const r = await deno(["run", "-A", out], dir);
    assertEquals(r.code, 0, r.err);
    // **BOTH SIDES CANONICALIZED, and the one that is not obvious is the CHILD'S.** `rootPath("")` comes
    // back spelled the way `import.meta.url` spells the bundle's directory — the directory THIS test made,
    // and `Deno.makeTempDir` returns `TMPDIR`'s spelling verbatim. On macOS that spelling is usually
    // `/var/folders/...`, a symlink to `/private/var/folders/...`, so comparing it with `realPath(dir)`
    // failed on every machine whose `TMPDIR` is the symlinked spelling — deterministically, with nothing
    // else in the process (measured 2026-10-13, `TMPDIR=/var/folders/... deno test -A
    // tests/bundle_release_test.ts`: 3 runs, 3 failures). The claim under test is WHICH DIRECTORY, not how
    // it is spelled, so both sides are canonicalized and no spelling of `TMPDIR` can decide the answer.
    // `realPath` drops a trailing separator, so the comparison is of the DIRECTORIES and not of their
    // spelling: the child answers with the bundle's own directory, spelled exactly as the test made it.
    const answered = JSON.parse(r.out) as [boolean, string];
    assertEquals([answered[0], await Deno.realPath(answered[1])], [true, await Deno.realPath(dir)]);
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

Deno.test("bundles: the staged loom finds its library and runs a repl; loomd boots its pages", async () => {
  const out = await scratchDir("loom-bundle-stage-");
  try {
    const staged = await stageBundles(out);
    for (const path of RUNTIME_FILES) await Deno.stat(join(staged.dir, path));

    const work = join(out, "work");
    await Deno.mkdir(work);
    const doctor = await deno(["run", "-A", join(staged.dir, "loom.js"), "--doctor"], work);
    assertEquals(doctor.code, 0, doctor.err || doctor.out);
    assert(doctor.out.includes("RUNTIME") && doctor.out.includes("YES"), doctor.out.slice(0, 600));
    const report = JSON.parse(
      await Deno.readTextFile(join(work, ".loom", "doctor", "report.json")),
    ) as { roots: { kind: string; dir: string; entries: number }[] };
    const system = report.roots.find((r) => r.kind === "system");
    assert(system, "no system root in the report");
    assertEquals(
      (await Deno.realPath(system.dir)) + "/",
      (await Deno.realPath(join(staged.dir, "loom/library"))) + "/",
      "the bundle reads a library that is not the one staged beside it",
    );
    assert(system.entries > 0, "the staged library has no entries as the bundle sees it");

    // A whole agent turn through the bundled child: the child file is the one under the root, copied out.
    const script = join(work, "script.json");
    await Deno.writeTextFile(
      script,
      JSON.stringify([
        {
          tool: "repl_run",
          args: { code: "await Deno.writeTextFile('ran.txt', 'yes'); return 42" },
        },
        { final: "done" },
      ]),
    );
    const turn = await deno(
      ["run", "-A", join(staged.dir, "loom.js"), "--provider", "scripted:" + script, "go"],
      work,
    );
    assertEquals(turn.code, 0, turn.err);
    assertEquals(await Deno.readTextFile(join(work, "ran.txt")), "yes");

    // loomd carries its pages as a module (page_assets.json): the version answer proves the graph loaded.
    const d = await deno(["run", "-A", join(staged.dir, "loomd.js"), "--version"], work);
    assertEquals(d.code, 0, d.err);
  } finally {
    await Deno.remove(out, { recursive: true }).catch(() => {});
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
