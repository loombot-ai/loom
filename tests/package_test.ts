/**
 * THE PACKAGING TASK, checked cheaply - and the one invariant that is worth more than all the rest.
 *
 * **The entry points cannot drift.** `deno task install` (two `deno install -g` lines in deno.json) and
 * `tools/package.ts` (ENTRIES) ship the SAME two programs by two different routes: one leaves a launcher
 * that needs Deno plus the checkout, the other bundles them into the one .tar.gz a release is. If one gains
 * a third program and the other does not, whichever path was forgotten becomes the path nobody can use -
 * silently, because both keep working for the two they know. (`loom-doctor` was the third until 2026-10-05:
 * the doctor is `loom --doctor` now, so the artifact AND the launcher went together.) `tools/package.ts`
 * refuses to build when they disagree, and this file asserts the same thing from the outside, so the check
 * itself cannot be deleted unnoticed.
 *
 * EVERYTHING ELSE HERE IS PURE OR A FILE READ: naming, the checksum line format, the version rules, and the
 * one list that is data (RUNTIME_FILES, every file a bundle reads at run time). A REAL BUILD IS TWO MINUTES,
 * so it is one `ignore`d test gated on an environment variable, the way tests/gym_samples_test.ts gates on a
 * probe:
 *
 *     LOOM_PACKAGE_FULL=1 deno test -A tests/package_test.ts
 *
 * It runs the release command itself into a temp dir, asserts `SHA256SUMS` against the bytes on disk, and
 * requires the tool to have RUN the tarball (its own verification), which is the claim a release rests on.
 *
 * THE PIN AND THE BUNDLE ARE CHECKED HERE TOO. Two more things ship the same two programs, and neither can
 * be left to a reader: the .tar.gz a user installs (a bundle, a launcher and the pinned runtime, in one
 * file), and the pin itself, which the build refuses and the shipped launcher uses as the floor of its
 * range. What can be asked cheaply is asked here - the pin is declared once and read by every consumer, and
 * the launcher's refusal is RUN against stub runtimes. Unpacking the REAL tarball and running loom through
 * its own launcher is `tools/package.ts`'s job.
 */
import { assert, assertEquals, assertStringIncludes, assertThrows } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import {
  ANY_DENO_ENV,
  BIN_DIR,
  CHILD_BUNDLE,
  DENO_PIN_FILE,
  denoPin,
  denoVersionRefusal,
  dropDevtools,
  ENTRIES,
  installedEntryPoints,
  LAUNCHER,
  LAUNCHER_NAMES,
  PACK_DIR,
  packBundle,
  parseDenoPin,
  RUNTIME_FILES,
  sha256Hex,
  sha256Line,
  tarballName,
  tarballRoot,
  versionFrom,
} from "../tools/package.ts";
import { VERSION } from "../loom/version.ts";
import { compareVersions, inRange, parseVersion, rangeOf, stripV } from "../tools/deno_range.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const ROOT = fromFileUrl(new URL("../", import.meta.url)).replace(/\/$/, "");
const denoJson = JSON.parse(await Deno.readTextFile(join(ROOT, "deno.json"))) as {
  version?: unknown;
  exclude?: string[];
  tasks: Record<string, string>;
};

Deno.test("package: the task exists, and it is the tool that documents itself", async () => {
  assertEquals(
    denoJson.tasks.package,
    "deno run -A tools/package.ts",
    "deno.json no longer runs tools/package.ts",
  );
  const src = await Deno.readTextFile(join(ROOT, "tools/package.ts"));
  // The tool has to explain itself somewhere a person will look, because a release build is run rarely and
  // by someone who did not write it. A header that says what lands in dist/ and where the version comes
  // from is the difference between running it and guessing at it.
  assertStringIncludes(src, "SHA256SUMS");
  assertStringIncludes(src, "deno.json");
  assertStringIncludes(src, "RUNTIME_FILES");
  assertEquals(
    src.startsWith("#!/usr/bin/env -S deno run -A"),
    true,
    "no shebang: it is not runnable",
  );
});

Deno.test("package: the tool builds exactly the entry points `deno task install` installs", async () => {
  const installed = installedEntryPoints(denoJson.tasks.install);
  assertEquals(
    installed.length,
    2,
    "the install task no longer parses as two `-n NAME SRC` pairs: " + denoJson.tasks.install,
  );
  const key = (e: { name: string; source: string }) => e.name + " " + e.source;
  assertEquals(
    ENTRIES.map(key).sort(),
    installed.map(key).sort(),
    "tools/package.ts and `deno task install` install DIFFERENT programs. The two release paths must ship" +
      " the same entry points, or one of them is an artifact nobody can use.",
  );
  // And each source is really there: a renamed entry point that both lists still name identically would
  // otherwise pass the check above while bundling nothing.
  for (const e of ENTRIES) {
    const stat = await Deno.stat(join(ROOT, e.source));
    assertEquals(stat.isFile, true, e.source + " does not exist");
  }
  // The tarball's own launchers come from ENTRIES, so their names are the same fact as the two above.
  assertEquals(LAUNCHER_NAMES, ENTRIES.map((e) => e.name));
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
  // the shipped tarball is checked by the packaging task at build time.
  for (const file of ["loom/main.ts", "loombot/serve.ts"]) {
    const src = await Deno.readTextFile(join(ROOT, file));
    assertStringIncludes(
      src,
      "version.ts",
      file + " does not read the version from loom/version.ts",
    );
    assertStringIncludes(src, "console.log(VERSION)", file + " does not print VERSION");
  }
});

Deno.test("package: the one shipped file is named for the version and for nothing else", () => {
  assertEquals(tarballName("0.3.1"), "loom-bundle-0.3.1.tar.gz");
  assertEquals(tarballRoot("0.3.1"), "loom-bundle-0.3.1");
  assertEquals(
    tarballName("1.0.0-rc.1+build.7"),
    "loom-bundle-1.0.0-rc.1+build.7.tar.gz",
    "a pre-release version is still the name",
  );
  // NO PLATFORM IN IT, which is the whole 2026-10-22 deletion: the payload is two JavaScript files and one
  // sh script, measured byte for byte identical across stagings and across target names. A name that
  // carried a triple again would be a second platform decision beside the one install.sh makes.
  for (
    const t of ["aarch64-apple-darwin", "x86_64-unknown-linux-gnu", "windows", "darwin", "linux"]
  ) {
    assertEquals(
      tarballName("0.3.1").includes(t),
      false,
      "the tarball name carries " + t + " again",
    );
  }
  // Three DNS-label-safe parts and no path separator: a release asset name, and nothing a filesystem or a
  // browser will rewrite on the way to whoever downloads it.
  const name = tarballName(versionFrom(denoJson));
  assertEquals(/^[A-Za-z0-9._-]+$/.test(name), true, name + " is not asset-name safe");
  assertEquals(name.includes("/"), false);
});

Deno.test("package: a SHA256SUMS line is what `shasum -a 256 -c` reads", async () => {
  // The one digest with a published answer: sha256("abc"). If this is wrong the file is decorative.
  const abc = await sha256Hex(new TextEncoder().encode("abc"));
  assertEquals(abc, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  const line = sha256Line(abc, tarballName("0.3.1"));
  assertEquals(line, abc + "  loom-bundle-0.3.1.tar.gz");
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
  // The trap this exists for: a bundle finds its system library, compactor instruction and
  // repl child through loom/root.ts, beside the bundle. A file that is not staged is not an error at
  // build time and not at `--version` - the release runs with an empty library.
  for (const wanted of ["loom/library", "loom/worker/compactor.md"]) {
    assert(RUNTIME_FILES.includes(wanted), "RUNTIME_FILES lost " + wanted);
    await Deno.stat(join(ROOT, wanted)); // throws when the checkout no longer has it
  }
  assert(RUNTIME_FILES.includes(CHILD_BUNDLE), "RUNTIME_FILES lost the repl child's bundle");
  // The child is built, not copied: its SOURCE is what has to be in the checkout.
  await Deno.stat(join(ROOT, "loom/repl/js_repl.ts"));
  const page = await Deno.stat(join(ROOT, "loom/library/file-viewer/assets/index.html"));
  assertEquals(
    page.isFile,
    true,
    "the file viewer page is gone, so a shipped bundle has no page",
  );
  // THE LIST IS THE WHOLE LIST, and every memo of it starts from the checkout: a path that does not exist
  // is caught here rather than by a user's first request. deno.json and deno.lock are NOT in it - a bundle
  // has no specifier left for a config to resolve, so a config can only do harm (the launcher passes
  // --no-config for the same reason).
  for (const path of RUNTIME_FILES) {
    if (path === CHILD_BUNDLE) continue;
    const found = await Deno.stat(join(ROOT, path)).catch(() => null);
    assert(found !== null, "RUNTIME_FILES names " + path + ", which the checkout does not have");
  }
  for (const config of ["deno.json", "deno.lock"]) {
    assertEquals(RUNTIME_FILES.includes(config), false, config + " is shipped beside a bundle");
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
  name: "package: (LOOM_PACKAGE_FULL=1) a real build, hashed and RUN",
  // A minute and ~170MB of artifacts, which is why it is not in the suite: the cheap tests above hold the
  // invariants, and this one is the full pipeline when someone wants it. It runs the release command
  // ITSELF rather than re-implementing it, so what it proves is that `deno task package` works -
  // including the verification the tool does (--version, loombot booted and asked for /, the library read).
  ignore: !FULL,
  async fn() {
    const out = await scratchDir("loom-package-test-");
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
      // ONE LINE, for ONE FILE: the tarball IS the release, and it is the bytes a user verifies.
      assertEquals(
        lines.length,
        1,
        "SHA256SUMS names more than the one file a release ships: " + lines.join(" | "),
      );
      assert(
        lines.some((l) => l.endsWith(tarballName(version))),
        "SHA256SUMS has no line for " + tarballName(version),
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
          version,
          "the release is not named for the version it claims: " + file,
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
 *
 * WHAT IS TESTED IS A RANGE, not a pin: `>= <pin>, < <next major>`. It was a pin until 2026-10-22, when
 * Xiaohu asked why a newer minor is refused - it is not defensible, and a newer major is. The versions
 * below are derived FROM THE PIN rather than written as literals, so bumping the pin cannot quietly turn
 * these cases into a test of nothing. The two that carry the weight are numeric: `2.10.x` against a
 * `2.9.7` pin is ACCEPTED even though it sorts BELOW `2.9.7` as a string, and `3.0.0` is REFUSED
 * because `Deno.*` APIs are removed across majors.
 */
Deno.test("package: the bundle launcher runs every Deno in its range and refuses the rest", async () => {
  const pin = denoPin();
  const [pinMajor, pinMinor, pinPatch] = pin.split(".").map(Number);
  // `< 3.0` for a 2.x pin: the next major, which is exactly what the launcher computes from DENO_VERSION.
  const range = ">= " + pin + ", < " + (pinMajor + 1) + ".0";
  // The cases below subtract, so the pin has to be far enough from zero for every one of them to exist.
  assert(
    pinPatch > 0 && pinMinor > 0 && pinMajor > 1,
    "the pin is too small to derive cases from: " + pin,
  );
  const dir = await scratchDir("loom-launcher-");
  const shellPath = "/usr/bin:/bin"; // head, tr, dirname, readlink, pwd, command - nothing else is used.
  try {
    // A bundle root shaped exactly like the tarball's: DENO_VERSION, <name>.js and bin/<name>.
    const bundle = join(dir, "bundle");
    const LOOM = join(bundle, BIN_DIR, "loom");
    const LOOMBOT = join(bundle, BIN_DIR, "loombot");
    await Deno.mkdir(join(bundle, BIN_DIR), { recursive: true });
    await Deno.writeTextFile(join(bundle, DENO_PIN_FILE), pin + "\n");
    const launcher = await Deno.readTextFile(join(ROOT, LAUNCHER));
    for (const name of LAUNCHER_NAMES) {
      // The program prints its own name and its argv, so a run that should not happen is visible.
      await Deno.writeTextFile(join(bundle, name + ".js"), "console.log('RAN " + name + "');\n");
      await Deno.writeTextFile(join(bundle, BIN_DIR, name), launcher);
      await Deno.chmod(join(bundle, BIN_DIR, name), 0o755);
    }
    // A stub runtime per version: `--version` gets the first line Deno really prints, anything else gets
    // the argv back, so a launch that SHOULD have been refused shows up as output instead of silence.
    const stub = (version: string) =>
      "#!/bin/sh\n" +
      'if [ "$1" = "--version" ]; then\n  echo "deno ' + version + " (stable, release, " +
      Deno.build.target + ')"\n  exit 0\nfi\n' +
      'echo "STUB-DENO $*"\n';
    const runtime = async (name: string, version: string) => {
      const at = join(dir, "deno-" + name);
      await Deno.mkdir(at, { recursive: true });
      await Deno.writeTextFile(join(at, "deno"), stub(version));
      await Deno.chmod(join(at, "deno"), 0o755);
      return { path: at + ":" + shellPath, version };
    };

    // ACCEPTED, and built from the pin: a newer PATCH (the newest Deno on most days), a newer MINOR with
    // a newer patch, and a newer MINOR whose patch is LOWER than the pin's - `2.10.0` against `2.9.7`
    // can only be decided by comparing the components, because as strings `2.10.0` is the smaller one.
    const accepted: [string, string][] = [
      ["the-pin", pin],
      ["newer-patch", pinMajor + "." + pinMinor + "." + (pinPatch + 1)],
      ["newer-minor", pinMajor + "." + (pinMinor + 1) + "." + (pinPatch + 1)],
      ["newer-minor-lower-patch", pinMajor + "." + (pinMinor + 1) + ".0"],
    ];
    // REFUSED: everything below the floor (an older patch; an older minor carrying a huge patch, which a
    // number-blind compare might accept) and everything from the next major up.
    const refused: [string, string][] = [
      ["older-patch", pinMajor + "." + pinMinor + "." + (pinPatch - 1)],
      ["older-minor", pinMajor + "." + (pinMinor - 1) + ".99"],
      ["next-major", (pinMajor + 1) + ".0.0"],
      ["older-major", (pinMajor - 1) + ".99.99"],
    ];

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

    // 1. EVERY VERSION IN THE RANGE RUNS, on the exact command line. `--allow-all` is the same grant the
    // checkout launcher passes; `--no-config` is what stops a
    // deno.json discovered in the user's current directory (and a lockfile in it) from deciding anything
    // about a bundle that imports nothing; the root is the bundle's own directory, from the launcher's path.
    for (const [name, version] of accepted) {
      const rt = await runtime(name, version);
      const ran = await launch(LOOM, ["one", "two"], rt.path);
      assertEquals(
        ran.code,
        0,
        "Deno " + version + " is inside " + range + " and was refused: " + ran.err,
      );
      assertEquals(
        ran.out,
        "STUB-DENO run --allow-all --no-config " + join(bundle, "loom.js") + " one two",
      );
    }
    // The same file, invoked as loombot, runs loombot: the program comes from the NAME.
    const pinRuntime = join(dir, "deno-the-pin") + ":" + shellPath;
    const asLoombot = await launch(LOOMBOT, [], pinRuntime);
    assertEquals(
      asLoombot.out,
      "STUB-DENO run --allow-all --no-config " + join(bundle, "loombot.js"),
    );

    // 2. EVERY OTHER VERSION IS REFUSED, and the sentence says which RANGE this bundle needs, which
    // version was found (so a person knows whether to move their Deno or complain to us), and both ways
    // to get a supported one. Nothing runs: no program output at all.
    for (const [name, version] of refused) {
      const rt = await runtime(name, version);
      const bad = await launch(LOOM, ["--version"], rt.path);
      assert(bad.code !== 0, "a " + version + " Deno ran the bundle");
      assertStringIncludes(bad.err, range);
      assertStringIncludes(bad.err, version);
      assertStringIncludes(bad.err, "deno upgrade --version " + pin);
      assertStringIncludes(bad.err, "sh -s v" + pin);
      assertStringIncludes(bad.err, "LOOM_DENO=");
      assertEquals(bad.out, "", "the program ran anyway: " + bad.out);
      // A 3.x is refused for a DIFFERENT reason than an old 2.x, and says so: this is the failure the
      // check exists to prevent (removed `Deno.*` APIs), not a preference for the pin.
      if (name === "next-major") {
        assertStringIncludes(bad.err, "NEWER MAJOR");
      } else {
        assertStringIncludes(bad.err, "older");
      }
    }

    // 3. A VERSION THAT CANNOT BE READ AT ALL is a refusal too, not a comparison against an empty string:
    // `2.10` (two parts) and `2.9.7-rc.1` are not `X.Y.Z`, and arithmetic on them is an ERROR under
    // `set -eu` in some shells - so the rule has to answer before the arithmetic starts.
    for (
      const [name, version] of [["two-parts", pinMajor + "." + pinMinor], [
        "prerelease",
        pin + "-rc.1",
      ]] as const
    ) {
      const rt = await runtime(name, version);
      const bad = await launch(LOOM, [], rt.path);
      assert(bad.code !== 0, "an unreadable version (" + version + ") ran the bundle");
      assertStringIncludes(bad.err, range);
      assertStringIncludes(bad.err, "no version could be read");
      assertEquals(bad.out, "");
    }

    // 4. NO RUNTIME AT ALL: the refusal is on stderr, names the range, and is the first thing a user with
    // no Deno ever sees of a bundle.
    const bare = join(dir, "bare");
    await Deno.mkdir(bare, { recursive: true });
    const none = await launch(LOOM, [], bare + ":" + shellPath);
    assert(none.code !== 0, "a bundle ran with no deno on PATH");
    assertStringIncludes(none.err, range);
    assertStringIncludes(none.err, "https://deno.land/install.sh");
    assertEquals(none.out, "");

    // 5. LOOM_DENO NAMES THE INTERPRETER, and the range still applies to what it names: it is a way to
    // say WHICH deno, not a way to skip the check. Both directions, so the escape hatch cannot rot into
    // an unexamined interpreter.
    const named = await launch(LOOM, [], bare + ":" + shellPath, {
      LOOM_DENO: join(dir, "deno-newer-minor", "deno"),
    });
    assertEquals(named.code, 0, named.err);
    assertStringIncludes(named.out, "STUB-DENO run --allow-all --no-config");
    const namedBad = await launch(LOOM, [], bare + ":" + shellPath, {
      LOOM_DENO: join(dir, "deno-older-patch", "deno"),
    });
    assert(namedBad.code !== 0);
    assertStringIncludes(namedBad.err, range);
    const namedMajor = await launch(LOOM, [], bare + ":" + shellPath, {
      LOOM_DENO: join(dir, "deno-next-major", "deno"),
    });
    assert(namedMajor.code !== 0, "a 3.x named by LOOM_DENO ran the bundle");
    assertStringIncludes(namedMajor.err, "NEWER MAJOR");

    // 6. A SYMLINK INTO A PATH DIRECTORY: the link is not where the bundle is, so the launcher resolves
    // the chain before it decides the root.
    const elsewhere = join(dir, "elsewhere", "bin");
    await Deno.mkdir(elsewhere, { recursive: true });
    await Deno.symlink(join(bundle, BIN_DIR, "loom"), join(elsewhere, "loom"));
    const linked = await launch(join(elsewhere, "loom"), [], pinRuntime);
    assertEquals(linked.code, 0, linked.err);
    assertEquals(linked.out, "STUB-DENO run --allow-all --no-config " + join(bundle, "loom.js"));

    // 7. AN INCOMPLETE BUNDLE SAYS SO, and says which file is missing: a directory that lost its
    // DENO_VERSION cannot be checked, so it must not be run either.
    await Deno.remove(join(bundle, DENO_PIN_FILE));
    const incomplete = await launch(LOOM, [], pinRuntime);
    assert(incomplete.code !== 0);
    assertStringIncludes(incomplete.err, DENO_PIN_FILE);
    assertEquals(incomplete.out, "");
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

/**
 * THE RANGE'S ARITHMETIC IN TYPESCRIPT, because the tool that TESTING the range needs (`tools/deno_range.ts`,
 * `deno task test:range`) has to pick "the newest published 2.x" and decide "is this inside the range" by
 * the same rule the launcher applies in shell. Two languages, one rule - and the bug they both invite is
 * the same one, so it is asserted in both: `"2.10.1" < "2.9.7"` is TRUE as text.
 */
Deno.test("package: the Deno range is compared as numbers, and a 3.x is outside it", () => {
  const pin = parseVersion(denoPin());
  assert(pin !== null, "the pin is not a version: " + denoPin());
  const v = (text: string) => {
    const parsed = parseVersion(text);
    assert(parsed !== null, "not a version: " + text);
    return parsed;
  };
  // THE CASE THIS CHANGE EXISTS FOR, and the one a string compare gets backwards.
  assertEquals("2.10.1" < "2.9.7", true, "the lexical trap has changed shape: rewrite these cases");
  assertEquals(compareVersions(v("2.10.1"), v("2.9.7")) > 0, true, "2.10.1 is NEWER than 2.9.7");
  assertEquals(inRange(v("2.10.1"), v("2.9.7")), true, "a newer minor is inside the range");
  assertEquals(inRange(v("2.9.7"), v("2.9.7")), true, "the pin is inside its own range");
  assertEquals(inRange(v("2.9.8"), v("2.9.7")), true, "a newer patch is inside the range");
  assertEquals(
    inRange(pin, pin),
    true,
    "the pin this tree actually declares is inside its own range",
  );
  // BELOW THE FLOOR: an older patch, and an older minor carrying a huge patch (which a number-blind
  // compare, or a compare of the components glued together, might accept).
  assertEquals(inRange(v("2.9.6"), v("2.9.7")), false);
  assertEquals(
    inRange(v("2.8.99"), v("2.9.7")),
    false,
    "an older minor with a huge patch is still older",
  );
  // THE NEXT MAJOR, which is the line that must never be crossed: `Deno.*` APIs are removed across majors
  // and that is the failure the launcher exists to prevent.
  assertEquals(inRange(v("3.0.0"), v("2.9.7")), false, "a 3.x is outside the range");
  assertEquals(inRange(v("3.0.1"), v("2.9.7")), false);
  assertEquals(inRange(v("1.99.99"), v("2.9.7")), false);
  // THE RANGE ITSELF, spelled the way the refusal prints it, and derived from the pin's major rather than
  // a literal - so a 3.x pin would say `< 4.0`, not a sentence this file froze in place.
  assertEquals(rangeOf(v("2.9.7")), ">= 2.9.7, < 3.0");
  assertEquals(rangeOf(v("3.4.5")), ">= 3.4.5, < 4.0");
  // A VERSION THAT IS NOT X.Y.Z IS null, never a guess: the launcher refuses the same shapes, because
  // arithmetic on them is an error in shell and a wrong answer here.
  for (const bad of ["2.10", "2.9.7-rc.1", "v2.9.7", "", "2.9.7.1", "2..7", "2.9."]) {
    assertEquals(parseVersion(bad), null, JSON.stringify(bad) + " was read as a version");
  }
  // The two endpoints this tool reads prefix their versions with a `v`; stripping it is the only
  // difference between them (checked 2026-10-22: dl.deno.land/release-latest.txt says `v2.9.8`).
  assertEquals(stripV("v2.9.8"), "2.9.8");
  assertEquals(stripV("2.9.8"), "2.9.8");
});

/**
 * THE TARBALL'S SHAPE, which is what "system" means for a bundle: ONE file, named for the version and for
 * no platform, holding the whole stage under ONE top directory, with the launchers still executable and the
 * pinned Deno version inside.
 *
 * It is built from a SYNTHETIC stage - six small files - rather than from `stageBundles`: bundling the
 * real programs takes a minute and is not the question here (tests/bundle_release_test.ts runs the real
 * stage; `deno task package` unpacks and RUNS the real tarball). What is checked here is the file itself.
 */
Deno.test("package: packBundle ships the stage inside one tar.gz, and leaves nothing behind", async () => {
  const pin = denoPin();
  const version = "1.2.3";
  const top = tarballRoot(version);
  const out = await scratchDir("loom-pack-");
  const tar = async (args: string[]) => {
    const r = await new Deno.Command("tar", { args, stdout: "piped", stderr: "piped" }).output();
    const dec = new TextDecoder();
    return { code: r.code, out: dec.decode(r.stdout), err: dec.decode(r.stderr) };
  };
  try {
    const staged = join(out, "stage");
    const members = [
      "loom.js",
      "loombot.js",
      DENO_PIN_FILE,
      "loom/library/entry/README.md",
      BIN_DIR + "/loom",
      BIN_DIR + "/loombot",
    ];
    await Deno.mkdir(join(staged, "loom", "library", "entry"), { recursive: true });
    await Deno.mkdir(join(staged, BIN_DIR), { recursive: true });
    await Deno.writeTextFile(join(staged, "loom.js"), "// loom\n");
    await Deno.writeTextFile(join(staged, "loombot.js"), "// loombot\n");
    await Deno.writeTextFile(join(staged, DENO_PIN_FILE), pin + "\n");
    await Deno.writeTextFile(join(staged, "loom", "library", "entry", "README.md"), "# skill\n");
    const launcher = await Deno.readTextFile(join(ROOT, LAUNCHER));
    for (const name of LAUNCHER_NAMES) {
      await Deno.writeTextFile(join(staged, BIN_DIR, name), launcher);
      await Deno.chmod(join(staged, BIN_DIR, name), 0o755);
    }

    const packed = await packBundle({
      staged: { dir: staged, bundles: {}, ms: 0 },
      out,
      version,
    });
    assertEquals(packed.file, tarballName(version));
    assertEquals(packed.file, "loom-bundle-1.2.3.tar.gz");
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

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
