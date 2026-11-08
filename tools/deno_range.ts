/**
 * THE DENO RANGE CHECK: does the bundle still RUN on a newer 2.x than the one we pin?
 *
 *     deno task test:range                 # the NEWEST published 2.x
 *     deno task test:range -- --version 2.9.8
 *     deno task test:range -- --pin        # also run the range against the pin itself (the baseline)
 *     deno task test:range -- --suite      # and the WHOLE test suite under that runtime (minutes)
 *     deno task test:range -- --deno /path/to/deno-2.9.8   # a runtime already on this machine
 *
 * WHY THIS EXISTS (2026-10-22, Xiaohu). `packaging/loom.sh` used to accept exactly `DENO_VERSION`; it now
 * accepts `>= <pin>, < <next major>`, because semver promises a minor does not break and telling somebody
 * on 2.10 to DOWNGRADE to 2.9.7 is not defensible. THE DUTY THAT COMES WITH ACCEPTING A VERSION IS
 * TESTING IT: a runtime we say is supported, and have never run, is a stack trace waiting for a user.
 *
 * WHY IT IS NOT IN `deno task check`. The gate runs on every push and takes minutes; this has to DOWNLOAD
 * a runtime (tens of MB) the first time a version is seen. So it is its own door, and the cheap half of
 * the same question (the launcher's contract, against stub runtimes, no network) stays in the gate -
 * `tests/package_test.ts`, milliseconds. What is here and cannot be done there is a REAL BUNDLE STARTED
 * ON A REAL NEWER DENO.
 *
 * WHAT IT DOES, in order, and each step is the failure it is named for:
 *   1. resolves the version to test: `--version`, `--deno` (already installed), or the newest published
 *      2.x from cdn.deno.land (the pin's MAJOR only - a 3.x is not a version this bundle accepts);
 *   2. downloads it ONCE into a cache (`$LOOM_RANGE_CACHE`, default `~/.cache/loom-deno/<version>`), so
 *      the second run of the same version costs no network at all;
 *   3. STAGES THE REAL BUNDLES with `stageBundles` - the same call the release makes, from the same
 *      `tools/package.ts`, so this cannot drift into testing a bundle nobody ships - and adds the two
 *      things `packBundle` adds: the launcher and DENO_VERSION;
 *   4. runs `bin/loom --version` and `bin/loombot --version` THROUGH THE LAUNCHER with that runtime on
 *      PATH: this is the shipped path, so it proves both the widened rule (the launcher accepts it) and
 *      the promise behind it (the bundle starts);
 *   5. also runs the bundle with the runtime DIRECTLY (`deno run --allow-all --no-config loom.js`), which
 *      is the documented escape hatch - if the launcher is ever wrong, this says whether the bundle
 *      would have worked;
 *   6. with `--suite`, runs `deno task test:all` with that runtime first on PATH: the whole suite on the
 *      other interpreter, which is where a minor regression in an API we use actually shows up.
 *
 * WHAT IT DOES NOT DO: no `deno upgrade`, no touching the runtime you have installed, nothing written
 * outside the cache and a temp directory. A failed run leaves your machine exactly as it was.
 */
import { fromFileUrl, join } from "@std/path";
import { DENO_PIN_FILE, ENTRIES, LAUNCHER, stageBundles } from "./package.ts";

const ROOT = fromFileUrl(new URL("../", import.meta.url)).replace(/\/$/, "");

/** One version, split into NUMBERS - see `compareVersions` for why it must never stay a string. */
export type Version = { major: number; minor: number; patch: number; text: string };

/**
 * `X.Y.Z` as numbers, or null. Anything else (a two-part `2.10`, a prerelease `2.9.7-rc.1`, a tag with a
 * `v` on it) is null on purpose: the range is decided by arithmetic, and arithmetic on a string that is
 * not a number is how this check would start lying.
 */
export function parseVersion(raw: string): Version | null {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(raw.trim());
  if (m === null) return null;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  const patch = Number(m[3]);
  return { major, minor, patch, text: major + "." + minor + "." + patch };
}

/**
 * THE COMPARISON, AND IT IS NUMERIC. `"2.10.1" < "2.9.7"` is TRUE as text - the same trap the launcher's
 * shell has, in the other language - so a string compare here would pick 2.9.7 as "the newest 2.x" and
 * would call 2.10.1 older than the pin. Major, then minor, then patch, each subtracted as a number.
 */
export function compareVersions(a: Version, b: Version): number {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  return a.patch - b.patch;
}

/** The range, spelled the way the refusal spells it: `>= 2.9.7, < 3.0`. */
export function rangeOf(pin: Version): string {
  return ">= " + pin.text + ", < " + (pin.major + 1) + ".0";
}

/** Is `have` inside the range the pin buys? Same major, and not older - exactly what the launcher tests. */
export function inRange(have: Version, pin: Version): boolean {
  return have.major === pin.major && compareVersions(have, pin) >= 0;
}

/** The pin, read from the one file that declares it, with the same rule `parseDenoPin` applies. */
export async function pinnedVersion(): Promise<Version> {
  const text = (await Deno.readTextFile(join(ROOT, DENO_PIN_FILE))).split("\n")[0].trim();
  const pin = parseVersion(text);
  if (pin === null) {
    throw new Error(
      DENO_PIN_FILE + " does not hold a plain X.Y.Z version: " + JSON.stringify(text),
    );
  }
  return pin;
}

/** `v2.9.8` and `2.9.8` are the same version: the two endpoints this tool reads disagree about the `v`. */
export function stripV(raw: string): string {
  return raw.trim().replace(/^v/, "");
}

/**
 * The newest published version with the pin's MAJOR. TWO SOURCES, cheapest first, because neither alone
 * is enough and both were checked on 2026-10-22:
 *
 *   - `dl.deno.land/release-latest.txt` is one line and is the newest STABLE (`v2.9.8` that day). It
 *     answers the question whenever the newest stable is already the pin's major, which is every day
 *     until the first 3.x ships.
 *   - after that it cannot: "newest overall" is then a 3.x, and the tool wants the newest 2.x. The
 *     GitHub releases list does answer it (100 per page, filtered to the pin's major, highest wins) and
 *     costs one anonymous request - 60 an hour per IP, which this tool's once-a-run use never approaches.
 *   - NOT `cdn.deno.land/deno/meta/versions.json`: it is a CRON-updated mirror and it is STALE. Checked
 *     the same day, it topped out at `v2.4.5` while 2.9.8 was published - a resolver built on it would
 *     quietly test a version nobody runs. (It is also where the `v` prefix came from; both sources use
 *     one, so it is stripped before parsing.)
 *
 * If both fail the message names `--version`, which is the escape hatch that always works.
 */
export async function latestPublished(pin: Version): Promise<Version> {
  const fail = (why: string): never => {
    throw new Error(
      "could not work out the newest published " + pin.major + ".x (" + why +
        "). Name it yourself: deno task test:range -- --version 2.9.8",
    );
  };
  const newest = await fetch("https://dl.deno.land/release-latest.txt")
    .then((r) => (r.ok ? r.text() : fail("release-latest.txt -> HTTP " + r.status)))
    .catch((e) => fail(String(e)));
  const latest = parseVersion(stripV(newest));
  if (latest === null) {
    return fail("release-latest.txt does not hold a version: " + JSON.stringify(newest));
  }
  if (latest.major === pin.major) return latest;

  type Release = { tag_name?: string; draft?: boolean; prerelease?: boolean };
  const headers = { Accept: "application/vnd.github+json" };
  const releases = await fetch(
    "https://api.github.com/repos/denoland/deno/releases?per_page=100",
    { headers },
  )
    .then((r) => (r.ok ? r.json() : fail("the GitHub releases list -> HTTP " + r.status)))
    .catch((e) => fail(String(e)));
  const same = (releases as Release[])
    .filter((rel) => rel.draft !== true && rel.prerelease !== true)
    .map((rel) => parseVersion(stripV(rel.tag_name ?? "")))
    .filter((v): v is Version => v !== null && v.major === pin.major);
  if (same.length === 0) return fail("no " + pin.major + ".x release in the newest 100 on GitHub");
  return same.reduce((best, v) => (compareVersions(v, best) > 0 ? v : best));
}
/**
 * THE TRIPLE `dl.deno.land` FILES A BINARY UNDER, from the machine this script runs on.
 *
 * `tools/package.ts` used to export `hostTarget()` and no longer does: the release stopped naming a target
 * (one tarball, built and verified on the machine that builds it), so there is nothing there to borrow.
 * A RUNTIME DOWNLOAD still has a target though, and these four are the platforms this project ships for.
 * Anything else is a refusal rather than a guessed URL that 404s.
 */
function denoTriple(): string {
  const os = Deno.build.os;
  const arm = Deno.build.arch === "aarch64";
  if (os === "darwin") return arm ? "aarch64-apple-darwin" : "x86_64-apple-darwin";
  if (os === "linux") return arm ? "aarch64-unknown-linux-gnu" : "x86_64-unknown-linux-gnu";
  throw new Error(
    "no Deno binary is published for " + os + "/" + Deno.build.arch + " here; use --deno",
  );
}

type Ran = { code: number; out: string; err: string };

async function run(
  cmd: string,
  args: string[],
  opts: { cwd?: string; env?: Record<string, string> } = {},
): Promise<Ran> {
  const r = await new Deno.Command(cmd, {
    args,
    cwd: opts.cwd,
    env: { ...Deno.env.toObject(), ...(opts.env ?? {}) },
    stdout: "piped",
    stderr: "piped",
  }).output();
  const dec = new TextDecoder();
  return { code: r.code, out: dec.decode(r.stdout).trim(), err: dec.decode(r.stderr).trim() };
}

/** Where a downloaded runtime is kept: one directory per version, so a second run of it costs nothing. */
function cacheRoot(): string {
  const set = Deno.env.get("LOOM_RANGE_CACHE");
  if (set) return set;
  const home = Deno.env.get("HOME") ?? Deno.env.get("USERPROFILE") ?? "";
  return join(home, ".cache", "loom-deno");
}

type Runtime = { bin: string; dir: string; note: string };

/**
 * The runtime to test with: one named with `--deno`, one already unpacked in the cache, or a download.
 * The download is the only network in this tool apart from the version list, it happens once per version,
 * and it never replaces the Deno this machine installed - `deno upgrade` is not run, ever.
 */
async function runtimeFor(version: Version, named: string | null): Promise<Runtime> {
  if (named !== null) {
    // A DIRECTORY OF ITS OWN with a `deno` link in it, because the launcher finds the interpreter with
    // `command -v deno` on PATH: passing a binary called `deno-2.9.8` would make the launcher report no
    // runtime at all, and this tool would be testing a message instead of a bundle.
    const dir = await Deno.makeTempDir({ prefix: "loom-range-deno-" });
    await Deno.symlink(named, join(dir, "deno"));
    return { bin: join(dir, "deno"), dir, note: "named on the command line: " + named };
  }
  const dir = join(cacheRoot(), version.text);
  const bin = join(dir, "deno");
  try {
    await Deno.stat(bin);
    return { bin, dir, note: "already in " + dir };
  } catch {
    // Not there yet: download it, below.
  }
  const target = denoTriple();
  const url = "https://dl.deno.land/release/v" + version.text + "/deno-" + target + ".zip";
  const zip = join(dir, "deno.zip");
  await Deno.mkdir(dir, { recursive: true });
  const res = await fetch(url);
  if (!res.ok) throw new Error(url + " -> HTTP " + res.status);
  const bytes = new Uint8Array(await res.arrayBuffer());
  await Deno.writeFile(zip, bytes);
  const unzipped = await run("unzip", ["-o", "-q", "-d", dir, zip]);
  if (unzipped.code !== 0) {
    throw new Error(
      "unzip failed on " + zip + " (is `unzip` installed?): " + (unzipped.err || unzipped.out),
    );
  }
  await Deno.remove(zip);
  await Deno.chmod(bin, 0o755);
  return {
    bin,
    dir,
    note: "downloaded " + (bytes.length / 1048576).toFixed(0) + " MB from " + url,
  };
}

/** The two files `packBundle` adds beside the bundles, which are what make a stage a LAUNCHABLE root. */
async function addLauncherAndPin(root: string, pin: Version): Promise<void> {
  await Deno.mkdir(join(root, "bin"), { recursive: true });
  const launcher = await Deno.readTextFile(join(ROOT, LAUNCHER));
  for (const entry of ENTRIES) {
    const to = join(root, "bin", entry.name);
    await Deno.writeTextFile(to, launcher);
    await Deno.chmod(to, 0o755);
  }
  await Deno.writeTextFile(join(root, DENO_PIN_FILE), pin.text + "\n");
}

const USAGE = [
  "deno task test:range [-- --version X.Y.Z] [--pin] [--suite] [--deno /path/to/deno] [--keep]",
  "",
  "Runs the bundle this tree ships on a Deno the launcher now ACCEPTS but does not pin",
  "(>= DENO_VERSION, < the next major): the newest published 2.x by default.",
  "",
  "  --version X.Y.Z   the version to test (default: the newest published 2.x)",
  "  --deno PATH       use a runtime already on this machine instead of downloading one",
  "  --pin             test the pinned version too, so a red run says which axis is red",
  "  --suite           also run `deno task test:all` under that runtime (minutes)",
  "  --keep            keep the staged bundle, and say where it is",
].join("\n");

/** One version, end to end: the launcher, the direct run, and optionally the whole suite. */
async function checkVersion(
  version: Version,
  root: string,
  pkg: { version: string },
  named: string | null,
  suite: boolean,
): Promise<number> {
  let failures = 0;
  const t0 = performance.now();
  const runtime = await runtimeFor(version, named);
  const claimed = await run(runtime.bin, ["--version"]);
  console.log(
    "\ntest:range: " + version.text + " -> " + runtime.bin + " (" + runtime.note + ", " +
      ((performance.now() - t0) / 1000).toFixed(1) + "s) says " +
      JSON.stringify(claimed.out.split("\n")[0] || claimed.err),
  );

  const env = { PATH: runtime.dir + ":" + (Deno.env.get("PATH") ?? "") };

  // THE SHIPPED PATH: the launcher, with that runtime on PATH. This is both halves of the claim - the
  // widened rule accepts the version, and the bundle it launches actually starts on it.
  for (const entry of ENTRIES) {
    const t = performance.now();
    const got = await run(join(root, "bin", entry.name), ["--version"], { env });
    const ok = got.code === 0 && got.out === pkg.version;
    if (!ok) failures++;
    console.log(
      (ok ? "  ok   " : "  FAIL ") + "bin/" + entry.name + " --version  ->  " +
        (got.out || got.err || "(nothing)") + "  [" + ((performance.now() - t) / 1000).toFixed(1) +
        "s]" +
        (ok ? "" : "  expected " + pkg.version),
    );
  }
  // THE ESCAPE HATCH, checked from inside: the same bundle run directly by that runtime, which is what
  // `deno run --allow-all --no-config <root>/loom.js` promises a user who wants to ignore the launcher.
  const direct = await run(runtime.bin, [
    "run",
    "--allow-all",
    "--no-config",
    join(root, "loom.js"),
    "--version",
  ]);
  const directOk = direct.code === 0 && direct.out === pkg.version;
  if (!directOk) failures++;
  console.log(
    (directOk ? "  ok   " : "  FAIL ") +
      "deno run --allow-all --no-config loom.js --version  ->  " +
      (direct.out || direct.err || "(nothing)"),
  );

  // THE WHOLE SUITE ON THE OTHER INTERPRETER, opt-in because it is minutes. PATH is the mechanism:
  // `deno task test:all` spawns `deno`, so putting this one first is what switches the interpreter. IT MUST BE
  // `test:all` SINCE 2026-11-08 (card t20261108-042014-c746): `deno task test` is the SELECTION now, and asking
  // the range question of a subset would answer a different one.
  if (suite) {
    const t = performance.now();
    console.log("test:range: deno task test:all under " + version.text + " (minutes)...");
    const all = await run("deno", ["task", "test:all"], { cwd: ROOT, env });
    const ok = all.code === 0;
    if (!ok) failures++;
    console.log(
      (ok ? "  ok   " : "  FAIL ") + "deno task test:all on " + version.text + "  [" +
        ((performance.now() - t) / 1000).toFixed(0) + "s]",
    );
    if (!ok) console.log((all.out + "\n" + all.err).split("\n").slice(-30).join("\n"));
  }
  return failures;
}

async function main(argv: string[]): Promise<number> {
  let wanted: string | null = null;
  let named: string | null = null;
  let alsoPin = false;
  let suite = false;
  let keep = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      console.log(USAGE);
      return 0;
    } else if (arg === "--version") {
      wanted = argv[++i] ?? "";
    } else if (arg === "--deno") {
      named = argv[++i] ?? "";
    } else if (arg === "--pin") {
      alsoPin = true;
    } else if (arg === "--suite") {
      suite = true;
    } else if (arg === "--keep") {
      keep = true;
    } else if (arg === "--") {
      // `deno task test:range -- --version 2.9.8` hands the separator through as an argument, and the
      // usage line tells people to write it: not accepting it would make the documented form an error.
    } else {
      console.error("test:range: unknown argument " + JSON.stringify(arg) + "\n\n" + USAGE);
      return 2;
    }
  }

  const pin = await pinnedVersion();
  console.log("test:range: this tree pins Deno " + pin.text + " and accepts " + rangeOf(pin) + ".");
  const target = wanted === null ? await latestPublished(pin) : parseVersion(wanted);
  if (target === null) {
    console.error("test:range: " + JSON.stringify(wanted) + " is not a plain X.Y.Z version.");
    return 2;
  }
  if (!inRange(target, pin)) {
    // Refusing here rather than running it anyway: a version outside the range is not the question this
    // tool asks. That the launcher REFUSES one is tested with stub runtimes, in the gate, in milliseconds.
    console.error(
      "test:range: " + target.text + " is outside " + rangeOf(pin) +
        ", so the launcher would refuse it; nothing was run.",
    );
    return 2;
  }
  // `--pin` first, so the cheap baseline is on screen before anything slow runs.
  const versions: Version[] = alsoPin && target.text !== pin.text ? [pin, target] : [target];

  // THE STAGE, ONCE, before any runtime is fetched: the release's own bundling call plus the launcher and
  // the pin. `stageBundles` writes `<out>/bundle`, which is exactly the root a tarball unpacks to - so what
  // is tested below is the bundle this tree would ship, not a fixture built to pass.
  const tmp = await Deno.makeTempDir({ prefix: "loom-range-" });
  let failures = 0;
  try {
    const tStage = performance.now();
    const staged = await stageBundles(tmp);
    const root = staged.dir;
    await addLauncherAndPin(root, pin);
    console.log(
      "test:range: staged " + Object.keys(staged.bundles).length +
        " bundle(s) with the launcher, the " +
        "pin and every runtime file in " + ((performance.now() - tStage) / 1000).toFixed(1) + "s.",
    );

    const pkg = JSON.parse(await Deno.readTextFile(join(ROOT, "deno.json"))) as { version: string };
    for (const version of versions) {
      failures += await checkVersion(version, root, pkg, named, suite);
    }

    if (failures > 0) {
      console.error(
        "\ntest:range: " + failures +
          " check(s) FAILED. The launcher accepts these versions, so this is " +
          "what a user on one would get: either fix it, or narrow the range back.",
      );
      return 1;
    }
    console.log(
      "\ntest:range: " + versions.map((v) => v.text).join(" and ") +
        " run this tree's bundle, through the launcher and directly (" +
        (suite ? "suite included" : "launcher contract only; --suite adds the whole test suite") +
        ").",
    );
    return 0;
  } finally {
    if (keep) console.log("test:range: stage kept in " + tmp);
    else await Deno.remove(tmp, { recursive: true }).catch(() => {});
  }
}

if (import.meta.main) Deno.exit(await main(Deno.args));
