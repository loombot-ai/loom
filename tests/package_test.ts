/**
 * THE PACKAGING TASK, checked cheaply - and the one invariant that is worth more than all the rest.
 *
 * **The entry points cannot drift.** `deno task install` (two `deno install -g` lines in deno.json) and
 * `tools/package.ts` (ENTRIES) ship the SAME two programs by two different routes: one leaves a launcher
 * that needs Deno plus the checkout, the other compiles a standalone binary. If one gains a third program
 * and the other does not, whichever path was forgotten becomes the path nobody can use - silently, because
 * both keep working for the two they know. (`loom-doctor` was the third until 2026-10-05: the doctor is
 * `loom --doctor` now, so the artifact AND the launcher went together.) `tools/package.ts` refuses to build when they disagree, and
 * this file asserts the same thing from the outside, so the check itself cannot be deleted unnoticed.
 *
 * EVERYTHING ELSE HERE IS PURE OR A FILE READ: naming, the checksum line format, the version rules, and
 * the two decisions that are data (the release flags carry every runtime file, windows is not a release
 * target). A REAL COMPILE IS ~80MB EACH, so it is one `ignore`d test gated on an environment
 * variable, the way tests/gym_samples_test.ts gates on a probe:
 *
 *     LOOM_PACKAGE_FULL=1 deno test -A tests/package_test.ts
 *
 * It builds both artifacts into a temp dir, asserts `SHA256SUMS` against the bytes on disk, and
 * requires the tool to have RUN them (its own verification), which is the claim a release rests on.
 */
import { assert, assertEquals, assertStringIncludes, assertThrows } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import {
  artifactName,
  CHILD_BUNDLE,
  dropDevtools,
  ENTRIES,
  hostTarget,
  installedEntryPoints,
  REJECTED,
  RELEASE_FLAGS,
  RELEASE_TARGETS,
  RUNTIME_FILES,
  sha256Hex,
  sha256Line,
  TARGETS,
  versionFrom,
} from "../tools/package.ts";
import { VERSION } from "../loom/version.ts";

const ROOT = fromFileUrl(new URL("../", import.meta.url)).replace(/\/$/, "");
const denoJson = JSON.parse(await Deno.readTextFile(join(ROOT, "deno.json"))) as {
  version?: unknown;
  exclude?: string[];
  tasks: Record<string, string>;
};

Deno.test("package: the task exists, and it is the tool that documents itself", async () => {
  assertStringIncludes(
    denoJson.tasks.package ?? "",
    "tools/package.ts",
    "deno.json has no `package` task pointing at tools/package.ts",
  );
  const src = await Deno.readTextFile(join(ROOT, "tools/package.ts"));
  // The tool has to explain itself somewhere a person will look, because a release build is run rarely and
  // by someone who did not write it. A header that says what lands in dist/ and where the version comes
  // from is the difference between running it and guessing at it.
  assertStringIncludes(src, "SHA256SUMS");
  assertStringIncludes(src, "deno.json");
  assertEquals(
    src.startsWith("#!/usr/bin/env -S deno run -A"),
    true,
    "no shebang: it is not runnable",
  );
});

Deno.test("package: the tool builds exactly the entry points `deno task install` installs", async () => {
  const installed = installedEntryPoints(denoJson.tasks.install ?? "");
  assertEquals(
    installed.length,
    2,
    "the install task no longer parses as two `-n NAME SRC` pairs: " +
      (denoJson.tasks.install ?? "(none)"),
  );
  const key = (e: { name: string; source: string }) => e.name + " " + e.source;
  assertEquals(
    ENTRIES.map(key).sort(),
    installed.map(key).sort(),
    "tools/package.ts and `deno task install` install DIFFERENT programs. The two release paths must ship" +
      " the same entry points, or one of them is an artifact nobody can use.",
  );
  // And each source is really there: a renamed entry point that both lists still name identically would
  // otherwise pass the check above while compiling nothing.
  for (const e of ENTRIES) {
    const stat = await Deno.stat(join(ROOT, e.source));
    assertEquals(stat.isFile, true, e.source + " does not exist");
  }
});

Deno.test("package: one version, declared in deno.json, and every CLI prints THAT one", async () => {
  assertEquals(
    VERSION,
    versionFrom(denoJson),
    "loom/version.ts and deno.json disagree about the version",
  );
  // The two CLIs, checked at the source rather than by running them: `deno run loom/main.ts --version`
  // type-checks the whole graph (~1-3s), which a file in the FAST lane cannot afford to do twice. What the
  // scan catches is the thing that would go wrong - a literal version written in next to the import - and
  // the compiled artifact itself is checked by the packaging task at build time.
  for (const file of ["loom/main.ts", "loomd/serve.ts"]) {
    const src = await Deno.readTextFile(join(ROOT, file));
    assertStringIncludes(
      src,
      "version.ts",
      file + " does not read the version from loom/version.ts",
    );
    assertStringIncludes(src, "console.log(VERSION)", file + " does not print VERSION");
  }
});

Deno.test("package: an artifact is named for its entry point, its version and its target", () => {
  assertEquals(
    artifactName("loomd", "0.1.0", "aarch64-apple-darwin"),
    "loomd-0.1.0-aarch64-apple-darwin",
  );
  assertEquals(artifactName("loom", "1.2.3-rc.1", hostTarget()).endsWith(hostTarget()), true);
  // Three DNS-label-safe parts and no path separator: a release asset name, and nothing a filesystem or a
  // browser will rewrite on the way to whoever downloads it.
  for (const e of ENTRIES) {
    const name = artifactName(e.name, "0.1.0", hostTarget());
    assertEquals(/^[A-Za-z0-9._-]+$/.test(name), true, name + " is not asset-name safe");
    assertEquals(name.includes("/"), false);
  }
});

Deno.test("package: a SHA256SUMS line is what `shasum -a 256 -c` reads", async () => {
  // The one digest with a published answer: sha256("abc"). If this is wrong the file is decorative.
  const abc = await sha256Hex(new TextEncoder().encode("abc"));
  assertEquals(abc, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  const line = sha256Line(abc, "loom-0.1.0-aarch64-apple-darwin");
  assertEquals(line, abc + "  loom-0.1.0-aarch64-apple-darwin");
  // TWO spaces, and the file name bare (no directory): `shasum -c` runs from inside dist/.
  const parts = line.split("  ");
  assertEquals(parts.length, 2, "one double space, and no other: " + line);
  assertEquals(parts[1].includes("/"), false, "the line must name the artifact, not its path");
  assert(/^[0-9a-f]{64}$/.test(parts[0]));
});

Deno.test("package: a missing or malformed version stops the build", () => {
  assertThrows(
    () => versionFrom({}),
    Error,
    "",
    "no version field must not silently become a name",
  );
  assertThrows(() => versionFrom({ version: 1 }));
  assertThrows(() => versionFrom({ version: "1.0" }));
  assertThrows(() => versionFrom({ version: "v1.0.0" }));
  assertEquals(versionFrom({ version: "0.1.0" }), "0.1.0");
  assertEquals(versionFrom({ version: "1.0.0-rc.1+build.7" }), "1.0.0-rc.1+build.7");
});

Deno.test("package: the release carries every file the bundles read at run time", async () => {
  // The trap this exists for: a bundle finds its shipped library, compactor instruction and
  // repl child through loom/root.ts, beside the bundle. A file that is not embedded is not an error at
  // build time and not at `--version` - the artifact runs with an empty library.
  assertEquals(
    RELEASE_FLAGS,
    RUNTIME_FILES.flatMap((f) => ["--include", f]),
    "RELEASE_FLAGS is not one --include per runtime file",
  );
  for (const wanted of ["loom/library", "loom/worker/compactor.md"]) {
    assert(RUNTIME_FILES.includes(wanted), "RUNTIME_FILES lost " + wanted);
    await Deno.stat(join(ROOT, wanted)); // throws when the checkout no longer has it
  }
  assert(RUNTIME_FILES.includes(CHILD_BUNDLE), "RUNTIME_FILES lost the repl child's bundle");
  // The child is built, not copied: its SOURCE is what has to be in the checkout.
  await Deno.stat(join(ROOT, "loom/repl/js_repl.ts"));
  const page = await Deno.stat(join(ROOT, "loom/library/file-viewer/page/index.html"));
  assertEquals(
    page.isFile,
    true,
    "the file viewer page is gone, so an included artifact has no page",
  );
  // No config in the artifact: its lock and import map are what make `deno compile` embed the npm
  // snapshot, and a bundle has no specifier left to resolve with them.
  for (const config of ["deno.json", "deno.lock"]) {
    assertEquals(RELEASE_FLAGS.includes(config), false, config + " is embedded after all");
  }
});

Deno.test("package: react-devtools-core is dropped as a static import and nothing else", () => {
  // The shapes ink's devtools module takes in a minified bundle: a static import at the top, and the
  // import.meta.resolve guard that makes ink skip devtools when the package is absent.
  const bundle =
    'var a=1;import P$e from"react-devtools-core";var b=()=>{try{import.meta.resolve(' +
    '"react-devtools-core"),t=!0}catch{}};';
  assertEquals(
    dropDevtools(bundle),
    'var a=1;var P$e=void 0;var b=()=>{try{import.meta.resolve("react-devtools-core"),t=!0}catch{}};',
  );
  assertEquals(dropDevtools("var a=1;"), "var a=1;", "a bundle without the package is untouched");
  // A shape it does not know is a build failure, not a quiet artifact that dies at load.
  assertThrows(() => dropDevtools('await import("react-devtools-core");'), Error, "neither");
  assertThrows(() => dropDevtools('export*from"react-devtools-core";'), Error, "neither");
});

Deno.test("package: the knobs that are not used are rejected WITH a reason", () => {
  assertEquals(
    REJECTED.length >= 3,
    true,
    "the rejected list shrank: was a reason lost with a flag?",
  );
  const flags = REJECTED.map((r) => r.flag).join(" ");
  for (const wanted of ["quickjs", "compile --bundle", "self-extracting"]) {
    assertStringIncludes(flags, wanted, "nothing rejects " + wanted + " any more");
  }
  for (const r of REJECTED) {
    assert(r.why.length > 60, r.flag + " is rejected without a real reason: " + r.why);
  }
  // And none of them sneaks into the release flags, which is the whole point of listing them.
  const release = RELEASE_FLAGS.join(" ");
  for (const forbidden of ["quickjs", "--bundle", "--self-extracting", "--no-code-cache"]) {
    assertEquals(release.includes(forbidden), false, forbidden + " is in RELEASE_FLAGS after all");
  }
});

Deno.test("package: every target named for release is one deno accepts, and windows is not one", () => {
  for (const t of RELEASE_TARGETS) {
    assert(TARGETS.includes(t), t + " is not a target deno compile accepts");
  }
  assertEquals(
    RELEASE_TARGETS.some((t) => t.includes("windows")),
    false,
    "a windows artifact is back in the release list. Nothing in the source blocks it, but nobody has run" +
      " loom there, and a release asset is a claim that it works.",
  );
  // The host must be a legal target, or `--target host` would be refused by our own validation.
  assert(TARGETS.includes(hostTarget()), hostTarget() + " is not in the target list");
  assertEquals(RELEASE_TARGETS.length, 4);
});

Deno.test("package: dist/ is kept out of fmt, lint and git", async () => {
  // A 100MB binary under the repo root makes `deno fmt --check` and `deno lint` read it, and a release
  // artifact is not something git should ever diff.
  assertEquals((denoJson.exclude ?? []).includes("dist"), true, "deno.json does not exclude dist");
  const ignore = await Deno.readTextFile(join(ROOT, ".gitignore"));
  assertEquals(
    ignore.split("\n").some((l) => l.trim() === "dist/"),
    true,
    ".gitignore does not ignore dist/",
  );
});

const FULL = Deno.env.get("LOOM_PACKAGE_FULL") === "1";

Deno.test({
  name: "package: (LOOM_PACKAGE_FULL=1) a real build of both, hashed and RUN",
  // A minute and ~170MB of artifacts, which is why it is not in the suite: the cheap tests above hold the
  // invariants, and this one is the full pipeline when someone wants it. It runs the release command
  // ITSELF rather than re-implementing it, so what it proves is that `deno task package` works -
  // including the verification the tool does (--version, loomd booted and asked for /, the library read).
  ignore: !FULL,
  async fn() {
    const out = await Deno.makeTempDir({ prefix: "loom-package-test-" });
    try {
      const r = await new Deno.Command(Deno.execPath(), {
        args: ["run", "-A", "tools/package.ts", "--out", out],
        cwd: ROOT,
        stdout: "piped",
        stderr: "piped",
      }).output();
      const text = new TextDecoder().decode(r.stdout) + new TextDecoder().decode(r.stderr);
      assertEquals(r.code, 0, "the packaging task failed:\n" + text.slice(-4000));
      const version = versionFrom(denoJson);
      const lines = (await Deno.readTextFile(join(out, "SHA256SUMS"))).trim().split("\n");
      assertEquals(lines.length, ENTRIES.length, "SHA256SUMS does not name every artifact");
      for (const line of lines) {
        const [hex, file] = line.split("  ");
        assertEquals(hex.length, 64, line);
        assertEquals(
          await sha256Hex(await Deno.readFile(join(out, file))),
          hex,
          file + " does not match its own line in SHA256SUMS",
        );
        assertStringIncludes(
          file,
          "-" + version + "-",
          "an artifact is not named for the version it claims: " + file,
        );
      }
      // The tool RUNS what it built; a build whose verification was skipped is not the release path.
      assertStringIncludes(text, "packaged and verified");
      assertStringIncludes(text, "GET / -> 401");
    } finally {
      await Deno.remove(out, { recursive: true }).catch(() => {});
    }
  },
});
