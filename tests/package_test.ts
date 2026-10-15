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
 *
 * THE PIN AND THE BUNDLE ARE CHECKED HERE TOO. Two more things ship the same two programs, and neither
 * can be left to a reader: the .tar.gz a user with Deno installs (a bundle, a launcher and the pinned
 * runtime, in one file), and the pin itself, which the build and the shipped launcher refuse anything but.
 * What can be asked cheaply is asked here - the pin is declared once and read by every consumer, the
 * launcher's refusal is RUN against stub runtimes, and the tarball's shape is built from a synthetic stage.
 * Unpacking the REAL tarball and running loom through its own launcher is `tools/package.ts`'s job.
 */
import { assert, assertEquals, assertStringIncludes, assertThrows } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import {
  ANY_DENO_ENV,
  artifactName,
  BIN_DIR,
  CHILD_BUNDLE,
  DENO_PIN_FILE,
  denoPin,
  denoVersionRefusal,
  dropDevtools,
  ENTRIES,
  hostTarget,
  installedEntryPoints,
  LAUNCHER,
  LAUNCHER_NAMES,
  PACK_DIR,
  packBundle,
  parseDenoPin,
  REJECTED,
  RELEASE_FLAGS,
  RELEASE_TARGETS,
  RUNTIME_FILES,
  sha256Hex,
  sha256Line,
  tarballName,
  tarballRoot,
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
      // ONE LINE PER COMPILED ARTIFACT AND ONE PER BUNDLE TARBALL: everything a reader can download,
      // the tarball included, because the tarball is what a bundle user verifies.
      assertEquals(
        lines.length,
        ENTRIES.length + 1,
        "SHA256SUMS does not name every artifact and the bundle tarball",
      );
      assert(
        lines.some((l) => l.endsWith(tarballName(version, hostTarget()))),
        "SHA256SUMS has no line for " + tarballName(version, hostTarget()),
      );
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
/**
 * THE PINNED DENO VERSION, which is what a bundle is: JavaScript plus a runtime WE choose.
 *
 * It is declared ONCE, in DENO_VERSION at the repo root, because four consumers in three languages read
 * it - this task, the launcher inside every bundle (POSIX sh), install.sh (POSIX sh) and the release
 * workflow (YAML) - and none of them may restate it. A second copy is a release built by one runtime and
 * refused by another, which is the failure this whole path is exposed to.
 */
Deno.test("package: the pinned Deno version is declared once, and the refusal names it", async () => {
  const text = await Deno.readTextFile(join(ROOT, DENO_PIN_FILE));
  const pin = denoPin();
  assert(/^\d+\.\d+\.\d+$/.test(pin), DENO_PIN_FILE + " is not a plain X.Y.Z version: " + pin);
  // ONE line, plus the newline: the launcher, install.sh and `head -n 1` all read the first line.
  assertEquals(text.split("\n").length, 2, DENO_PIN_FILE + " is not one line:\n" + text);
  assertEquals(text.trim(), pin);
  // A file that is not a version is a refusal with a sentence, not a string compared against nothing.
  assertThrows(() => parseDenoPin("", "nowhere"), Error, "does not hold a Deno version");
  assertThrows(
    () => parseDenoPin("deno 2.9.7\n", "nowhere"),
    Error,
    "does not hold a Deno version",
  );
  assertThrows(
    () => parseDenoPin("v" + pin + "\n", "nowhere"),
    Error,
    "does not hold a Deno version",
  );
  assertEquals(
    parseDenoPin("  " + pin + "  \n\n", "nowhere"),
    pin,
    "a padded line is still the pin",
  );
  // THE REFUSAL: the version, and the two ways to get it, both of which were run before being written
  // down (deno upgrade --version 2.9.6 was accepted by this machine's deno; deno.land/install.sh takes
  // the version as its positional argument).
  const refusal = denoVersionRefusal("9.9.9", pin);
  assert(refusal !== null, "a different runtime is not refused");
  assertStringIncludes(refusal as string, pin);
  assertStringIncludes(refusal as string, "deno upgrade --version " + pin);
  assertStringIncludes(refusal as string, ANY_DENO_ENV);
  assertEquals(denoVersionRefusal(pin, pin), null, "the pin itself is refused");
});

/**
 * NOBODY RESTATES THE PIN. The workflow used to carry `deno-version: v2.9.7` - a second declaration, in
 * the one file that decides what the released binaries EMBED - and install.sh cannot read deno.json at
 * all, so it reads the version out of the verified tarball instead. What is checked here is the shape of
 * that: they READ it, and neither carries the number.
 */
Deno.test("package: the workflow and install.sh read the pin instead of naming a version", async () => {
  const pin = denoPin();
  const workflow = await Deno.readTextFile(join(ROOT, ".github/workflows/release.yml"));
  assertStringIncludes(
    workflow,
    DENO_PIN_FILE,
    "the release workflow does not read " + DENO_PIN_FILE,
  );
  assertEquals(
    /deno-version:\s*v?\d/.test(workflow),
    false,
    "the release workflow hardcodes a Deno version again. The artifacts embed the runtime that built" +
      " them, so that number belongs in " + DENO_PIN_FILE + " only.",
  );
  const installer = await Deno.readTextFile(join(ROOT, "install.sh"));
  assertStringIncludes(
    installer,
    DENO_PIN_FILE,
    "install.sh does not read DENO_VERSION out of the tarball",
  );
  assertEquals(
    installer.includes(pin),
    false,
    "install.sh carries " + pin +
      " as a literal: it has to read it out of the file it verified, or the" +
      " next pin bump is a hunt through the tree.",
  );
  // The launcher is the third reader, and it reads the file BESIDE ITSELF (there is nothing to import in
  // a bundle). Its behaviour is the test below; this only says the file it reads is DENO_VERSION.
  assertStringIncludes(await Deno.readTextFile(join(ROOT, LAUNCHER)), DENO_PIN_FILE);
});

/**
 * THE LAUNCHER: the only place a bundle's runtime is decided, tested by RUNNING it against stub runtimes.
 *
 * A stub `deno` is not a compromise here, it is the only way to ask the question: what this code does is
 * read a version out of a file and compare it, and the answers have to be the same on a machine whose
 * Deno IS the pin and on one whose Deno is anything else. The stub prints the version it claims and then
 * the argv it was handed, so the exec line is asserted exactly - and the stub is a shell script, so this
 * needs no bundling, no compile and no network (a few milliseconds).
 */
Deno.test("package: the bundle launcher runs the pinned Deno and refuses every other one", async () => {
  const pin = denoPin();
  const dir = await Deno.makeTempDir({ prefix: "loom-launcher-" });
  const shellPath = "/usr/bin:/bin"; // head, tr, dirname, readlink, pwd, command - nothing else is used.
  try {
    // A bundle root shaped exactly like the tarball's: DENO_VERSION, <name>.js and bin/<name>.
    const bundle = join(dir, "bundle");
    const LOOM = join(bundle, BIN_DIR, "loom");
    const LOOMD = join(bundle, BIN_DIR, "loomd");
    await Deno.mkdir(join(bundle, BIN_DIR), { recursive: true });
    await Deno.writeTextFile(join(bundle, DENO_PIN_FILE), pin + "\n");
    const launcher = await Deno.readTextFile(join(ROOT, LAUNCHER));
    for (const name of LAUNCHER_NAMES) {
      // The program prints its own name and its argv, so a run that should not happen is visible.
      await Deno.writeTextFile(join(bundle, name + ".js"), "console.log('RAN " + name + "');\n");
      await Deno.writeTextFile(join(bundle, BIN_DIR, name), launcher);
      await Deno.chmod(join(bundle, BIN_DIR, name), 0o755);
    }
    // Three stub runtimes: the pin, something older, something newer.
    const stub = (version: string) =>
      "#!/bin/sh\n" +
      'if [ "$1" = "--version" ]; then\n  echo "deno ' + version + " (stable, release, " +
      hostTarget() + ')"\n  exit 0\nfi\n' +
      'echo "STUB-DENO $*"\n';
    for (const [runtime, version] of [["ok", pin], ["old", "0.0.1"], ["new", "99.0.0"]] as const) {
      await Deno.mkdir(join(dir, runtime), { recursive: true });
      await Deno.writeTextFile(join(dir, runtime, "deno"), stub(version));
      await Deno.chmod(join(dir, runtime, "deno"), 0o755);
    }
    const bare = join(dir, "bare");
    await Deno.mkdir(bare, { recursive: true });

    const launch = async (
      bin: string,
      args: string[],
      path: string,
      env: Record<string, string> = {},
    ) => {
      const r = await new Deno.Command(bin, {
        args,
        env: { PATH: path, ...env },
        stdout: "piped",
        stderr: "piped",
      }).output();
      const dec = new TextDecoder();
      return {
        code: r.code,
        out: dec.decode(r.stdout).trim(),
        err: dec.decode(r.stderr).trim(),
      };
    };

    // 1. THE PIN, AND THE EXACT COMMAND LINE. `--allow-all` is the same grant the checkout launcher
    // passes and the compiled artifact bakes in; `--no-config` is what stops a deno.json discovered in
    // the user's current directory (and a lockfile in it) from deciding anything about a bundle that
    // imports nothing; the root is the bundle's own directory, found from the launcher's path.
    const ok = await launch(LOOM, ["one", "two"], join(dir, "ok") + ":" + shellPath);
    assertEquals(ok.code, 0, ok.err);
    assertEquals(
      ok.out,
      "STUB-DENO run --allow-all --no-config " + join(bundle, "loom.js") + " one two",
    );
    // The same file, invoked as loomd, runs loomd: the program comes from the NAME.
    const asLoomd = await launch(LOOMD, [], join(dir, "ok") + ":" + shellPath);
    assertEquals(asLoomd.out, "STUB-DENO run --allow-all --no-config " + join(bundle, "loomd.js"));

    // 2. ANY OTHER VERSION IS REFUSED, and the sentence names the version, the one that was found, and
    // both ways to get the right one. Nothing runs: no program output at all.
    for (const [runtime, version] of [["old", "0.0.1"], ["new", "99.0.0"]] as const) {
      const bad = await launch(LOOM, ["--version"], join(dir, runtime) + ":" + shellPath);
      assert(bad.code !== 0, "a " + version + " Deno ran the bundle");
      assertStringIncludes(bad.err, pin);
      assertStringIncludes(bad.err, version);
      assertStringIncludes(bad.err, "deno upgrade --version " + pin);
      assertStringIncludes(bad.err, "sh -s v" + pin);
      assertStringIncludes(bad.err, "LOOM_DENO=");
      assertEquals(bad.out, "", "the program ran anyway: " + bad.out);
    }

    // 3. NO RUNTIME AT ALL: the refusal is on stderr, names the pin, and is the first thing a user with
    // no Deno ever sees of a bundle.
    const none = await launch(LOOM, [], bare + ":" + shellPath);
    assert(none.code !== 0, "a bundle ran with no deno on PATH");
    assertStringIncludes(none.err, pin);
    assertStringIncludes(none.err, "https://deno.land/install.sh");
    assertEquals(none.out, "");

    // 4. LOOM_DENO NAMES THE INTERPRETER, and the version check still applies to what it names: it is a
    // way to say WHICH deno, not a way to skip the check.
    const named = await launch(LOOM, [], bare + ":" + shellPath, {
      LOOM_DENO: join(dir, "ok", "deno"),
    });
    assertEquals(named.code, 0, named.err);
    assertStringIncludes(named.out, "STUB-DENO run --allow-all --no-config");
    const namedBad = await launch(LOOM, [], bare + ":" + shellPath, {
      LOOM_DENO: join(dir, "old", "deno"),
    });
    assert(namedBad.code !== 0);
    assertStringIncludes(namedBad.err, pin);

    // 5. A SYMLINK INTO A PATH DIRECTORY: the link is not where the bundle is, so the launcher resolves
    // the chain before it decides the root.
    const elsewhere = join(dir, "elsewhere", "bin");
    await Deno.mkdir(elsewhere, { recursive: true });
    await Deno.symlink(join(bundle, BIN_DIR, "loom"), join(elsewhere, "loom"));
    const linked = await launch(join(elsewhere, "loom"), [], join(dir, "ok") + ":" + shellPath);
    assertEquals(linked.code, 0, linked.err);
    assertEquals(linked.out, "STUB-DENO run --allow-all --no-config " + join(bundle, "loom.js"));

    // 6. AN INCOMPLETE BUNDLE SAYS SO, and says which file is missing: a directory that lost its
    // DENO_VERSION cannot be checked, so it must not be run either.
    await Deno.remove(join(bundle, DENO_PIN_FILE));
    const incomplete = await launch(LOOM, [], join(dir, "ok") + ":" + shellPath);
    assert(incomplete.code !== 0);
    assertStringIncludes(incomplete.err, DENO_PIN_FILE);
    assertEquals(incomplete.out, "");
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

/**
 * THE TARBALL'S SHAPE, which is what "shipped" means for a bundle: ONE file, named for the version and
 * the target it is filed under, holding the whole stage under ONE top directory, with the launchers still
 * executable and the pinned Deno version inside.
 *
 * It is built from a SYNTHETIC stage - six small files - rather than from `stageBundles`: bundling the
 * real programs takes a minute and is not the question here (tests/bundle_release_test.ts runs the real
 * stage; `deno task package` unpacks and RUNS the real tarball). What is checked here is the file itself.
 */
Deno.test("package: packBundle ships the stage inside one tar.gz, and leaves nothing behind", async () => {
  const pin = denoPin();
  const version = "1.2.3";
  const target = "aarch64-apple-darwin";
  const top = tarballRoot(version, target);
  const out = await Deno.makeTempDir({ prefix: "loom-pack-" });
  const tar = async (args: string[]) => {
    const r = await new Deno.Command("tar", { args, stdout: "piped", stderr: "piped" }).output();
    const dec = new TextDecoder();
    return { code: r.code, out: dec.decode(r.stdout), err: dec.decode(r.stderr) };
  };
  try {
    const staged = join(out, "stage");
    const members = [
      "loom.js",
      "loomd.js",
      DENO_PIN_FILE,
      "loom/library/entry/SKILL.md",
      BIN_DIR + "/loom",
      BIN_DIR + "/loomd",
    ];
    await Deno.mkdir(join(staged, "loom", "library", "entry"), { recursive: true });
    await Deno.mkdir(join(staged, BIN_DIR), { recursive: true });
    await Deno.writeTextFile(join(staged, "loom.js"), "// loom\n");
    await Deno.writeTextFile(join(staged, "loomd.js"), "// loomd\n");
    await Deno.writeTextFile(join(staged, DENO_PIN_FILE), pin + "\n");
    await Deno.writeTextFile(join(staged, "loom", "library", "entry", "SKILL.md"), "# skill\n");
    const launcher = await Deno.readTextFile(join(ROOT, LAUNCHER));
    for (const name of LAUNCHER_NAMES) {
      await Deno.writeTextFile(join(staged, BIN_DIR, name), launcher);
      await Deno.chmod(join(staged, BIN_DIR, name), 0o755);
    }

    const packed = await packBundle({
      staged: { dir: staged, bundles: {}, ms: 0 },
      out,
      version,
      target,
    });
    assertEquals(packed.file, tarballName(version, target));
    assertEquals(packed.file, "loom-bundle-1.2.3-aarch64-apple-darwin.tar.gz");
    assertEquals(packed.target, target);
    assertEquals(packed.path, join(out, packed.file));
    assert(packed.bytes > 0, "the tarball is empty");
    // The "unpacked" size the log prints beside the compressed one, checked against the fixture.
    let want = 0;
    for (const m of members) want += (await Deno.stat(join(staged, m))).size;
    assertEquals(packed.unpacked, want);

    // MEMBERS: the six files, and every one of them UNDER THE TOP DIRECTORY, so unpacking a release
    // cannot spill into the directory somebody happens to be standing in.
    const listed = await tar(["-tzf", packed.path]);
    assertEquals(listed.code, 0, listed.err);
    const got = listed.out.trim().split("\n");
    assertEquals(
      got.filter((m) => !m.endsWith("/")).map((m) => m.slice(top.length + 1)).sort(),
      [...members].sort(),
      "the tarball's files are not the stage's",
    );
    for (const member of got) {
      assertEquals(member.startsWith(top + "/"), true, member + " is outside " + top);
      assertEquals(
        member.includes("/._"),
        false,
        member + ": resource-fork junk is in a release file",
      );
    }

    // THE MODE SURVIVES THE TRIP: a launcher that is not executable is a bundle nobody can run.
    const unpacked = join(out, "unpacked");
    await Deno.mkdir(unpacked);
    const x = await tar(["-xzf", packed.path, "-C", unpacked]);
    assertEquals(x.code, 0, x.err);
    for (const name of LAUNCHER_NAMES) {
      const file = join(unpacked, top, BIN_DIR, name);
      assertEquals(((await Deno.stat(file)).mode ?? 0) & 0o111, 0o111, file + " is not executable");
      assertEquals(
        await Deno.readTextFile(file),
        launcher,
        file + " is not the launcher from the tree",
      );
    }
    assertEquals(await Deno.readTextFile(join(unpacked, top, DENO_PIN_FILE)), pin + "\n");

    // AND THE COPY IS GONE: the stage is copied under the tarball's top name before tarring, and a build
    // that left that copy behind would put a second full stage in dist/ on every run.
    assertEquals(
      await Deno.stat(join(out, PACK_DIR)).then(() => true).catch(() => false),
      false,
      PACK_DIR + " was left in " + out,
    );
    assertEquals(
      await Deno.stat(staged).then(() => true).catch(() => false),
      true,
      "packBundle moved the stage instead of copying it",
    );
  } finally {
    await Deno.remove(out, { recursive: true }).catch(() => {});
  }
});
