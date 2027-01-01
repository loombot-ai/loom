#!/usr/bin/env -S deno run -A
/**
 * release:r2 -- put a release on the public bucket, then PROVE the bytes are there.
 *
 * WHY THIS EXISTS. install.sh fetches its artifacts from an R2 bucket. A step that is typed by hand is a step that
 * does not happen, and its failure is SILENT -- wrangler r2 object put WITHOUT --remote prints
 * "Upload complete" against its own local simulated bucket, so a release looks published and is not.
 *
 * THE ORDER IS THE POINT. The version-independent pointer, "current", is written LAST: it is what an
 * install.sh of any age reads, and moving it before the artifacts are up would point readers at a directory
 * that is still empty. Every artifact, then SHA256SUMS, then the bucket's root `install.sh` (this checkout's,
 * because it names the launchers and the tarball this release has - see INSTALL_SH below), then the pointer.
 *
 * WHAT MAKES IT FAIL LOUDLY: its last act re-fetches every object from the PUBLIC host, anonymously, and
 * compares sha256 with the file on disk. Anything missing, or present as different bytes, exits non-zero.
 * The set it checks is EVERY FILE IT UPLOADED, SHA256SUMS included -- a check over a narrower set than the
 * reader fetches is a check that can go green over a broken release: on 2026-10-11 this script uploaded ten
 * objects, verified those ten, and left SHA256SUMS out of the bucket entirely, which is the one file
 * install.sh fetches first.
 *
 *   deno task release:r2 --version v0.2.0             publish that tag GitHub release's artifacts
 *   deno task release:r2 --version v0.2.0 --check     verify only: upload nothing
 *   deno task release:r2 --version v0.2.0 --from dist publish a local directory instead
 *
 * `--from <dir>` replaces the ARTIFACTS; the bucket's root `install.sh` always comes from this checkout,
 * and only when the checkout names the version being published (`deno.json`).
 */

const BUCKET_DEFAULT = "loom-downloads";
const BASE_DEFAULT = "https://downloads.loombot.dev";

// **THE BUCKET'S ROOT `install.sh` IS THE CHECKOUT'S OWN** (2026-12-27). It was a hand step that was
// FORGOTTEN: v0.4.1 shipped with the bucket still serving the script from before the `loomd` -> `loombot`
// rename, which wrote a `loomd` launcher pointing at a file the bundle no longer has and no `loombot`
// launcher at all. It names the release's own shape, so it is published here, from the tree this release
// was tagged from, before the pointer moves - and verified with the rest.
// POSIX only, like the artifact itself (a `sh` script): the path is a URL pathname, not a file URL.
const INSTALL_SH_PATH = decodeURIComponent(new URL("../install.sh", import.meta.url).pathname);
// THE BUCKET'S TEXT OBJECTS (`current`, the root `install.sh`) are served as UTF-8 text, not a download.
const TEXT_PLAIN_HEADERS = ["--content-type", "text/plain; charset=utf-8"];

function usage(): never {
  console.error(
    "usage: release_r2 --version <vX.Y.Z> [--check] [--from <dir>] [--bucket <name>] [--base <url>]",
  );
  Deno.exit(2);
}

function parse(argv: string[]) {
  const a = { version: "", check: false, from: "", bucket: BUCKET_DEFAULT, base: BASE_DEFAULT };
  for (let i = 0; i < argv.length; i++) {
    const f = argv[i];
    if (f === "--version") a.version = argv[++i] ?? "";
    else if (f === "--from") a.from = argv[++i] ?? "";
    else if (f === "--bucket") a.bucket = argv[++i] ?? BUCKET_DEFAULT;
    else if (f === "--base") a.base = argv[++i] ?? BASE_DEFAULT;
    else if (f === "--check") a.check = true;
    else if (f === "-h" || f === "--help") usage();
    else {
      console.error("unknown argument: " + f);
      usage();
    }
  }
  if (a.version === "") usage();
  if (!a.version.startsWith("v")) a.version = "v" + a.version;
  return a;
}

async function sha256(bytes: Uint8Array): Promise<string> {
  // new Uint8Array(bytes) is for the TYPE, not the value: digest wants BufferSource and Deno.readFile hands
  // back a Uint8Array<ArrayBufferLike>. Same line tools/package.ts takes.
  const d = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function run(argv: string[]): Promise<{ code: number; out: string; err: string }> {
  const dec = new TextDecoder();
  try {
    const r = await new Deno.Command(argv[0], {
      args: argv.slice(1),
      stdout: "piped",
      stderr: "piped",
    }).output();
    return { code: r.code, out: dec.decode(r.stdout), err: dec.decode(r.stderr) };
  } catch (e) {
    // A COMMAND THAT IS NOT INSTALLED IS A FAILED RUN, NOT A CRASH: on a CI runner there is `npx` and no
    // `wrangler` binary, and `putObject` below is a LIST that falls through to the next candidate on a
    // non-zero code - a throw here would end the step before the fallback was ever tried.
    return { code: 127, out: "", err: e instanceof Error ? e.message : String(e) };
  }
}

async function must(argv: string[]): Promise<string> {
  const r = await run(argv);
  if (r.code !== 0) {
    console.error("FAILED: " + argv.join(" "));
    console.error(r.err.trim() || r.out.trim() || "(no output)");
    Deno.exit(1);
  }
  return r.out;
}

const args = parse(Deno.args);
console.log("release:r2 " + args.version + (args.check ? "  (check only)" : ""));
// **THE ROOT `install.sh` NAMES ONE RELEASE'S SHAPE, SO ONLY THE TREE THAT NAMES THIS VERSION PUBLISHES IT.**
// `deno.json`'s version IS the version a checkout is (`release.yml` refuses a tag that disagrees with it),
// and the `--from dist` lane bumps it before it builds. Without this, a by-hand `release:r2` from main
// after the next bump would write main's `install.sh` at the version-independent root key under an older
// `current`, and the read-back would compare the bucket with the same wrong checkout and pass.
const installBytes = await Deno.readFile(INSTALL_SH_PATH);
const installDigest = await sha256(installBytes);
const checkoutVersion = "v" +
  (JSON.parse(await Deno.readTextFile(new URL("../deno.json", import.meta.url))).version ?? "");
const installIsThisRelease = checkoutVersion === args.version;

// ---- 1. the artifact set: the GITHUB RELEASE by default, because that is the one CI built and ran --------
let staging = args.from;
if (staging === "") {
  staging = await Deno.makeTempDir({ prefix: "loom-release-" });
  console.log("downloading the GitHub release " + args.version + " into " + staging);
  await must([
    "gh",
    "release",
    "download",
    args.version,
    "--dir",
    staging,
    "--pattern",
    "*",
    "--clobber",
  ]);
}

// ---- 2. what is on disk must be what SHA256SUMS says, before anything is uploaded ------------------------
const sumsPath = staging + "/SHA256SUMS";
let sumsText = "";
try {
  sumsText = await Deno.readTextFile(sumsPath);
} catch {
  if (args.from === "") {
    console.error("no SHA256SUMS in " + staging + ": a release is the artifacts AND their sums");
    Deno.exit(1);
  }
  console.log(
    "no SHA256SUMS in " + staging + ", writing one from the files there (--from was given)",
  );
  const namesNow = [...Deno.readDirSync(staging)].filter((e) => e.isFile).map((e) => e.name).sort();
  const lines: string[] = [];
  for (const n of namesNow) {
    lines.push((await sha256(await Deno.readFile(staging + "/" + n))) + "  " + n);
  }
  sumsText = lines.join("\n") + "\n";
  await Deno.writeTextFile(sumsPath, sumsText);
}
const sums = new Map<string, string>();
for (const line of sumsText.split("\n")) {
  const m = line.trim().match(/^([0-9a-f]{64})\s+\*?(.+)$/);
  if (m) sums.set(m[2].trim(), m[1]);
}
if (sums.size === 0) {
  console.error("SHA256SUMS has no usable line");
  Deno.exit(1);
}
// EVERY FILE IS UPLOADED, SHA256SUMS included -- it is the first thing install.sh fetches. Only the
// cross-check below excludes it, because a file cannot carry a line about itself.
const names = [...Deno.readDirSync(staging)].filter((e) => e.isFile).map((e) => e.name).sort();
// The digest each name must have in the bucket: its line in SHA256SUMS, or -- for SHA256SUMS itself -- the
// bytes on disk, which is exactly what has to arrive.
const digest = new Map<string, string>();
for (const name of names) {
  digest.set(name, sums.get(name) ?? await sha256(await Deno.readFile(staging + "/" + name)));
}
for (const name of names) {
  if (name === "SHA256SUMS") continue;
  const want = sums.get(name);
  if (want === undefined) {
    console.error(name + " is in " + staging + " and not in SHA256SUMS");
    Deno.exit(1);
  }
  const got = await sha256(await Deno.readFile(staging + "/" + name));
  if (got !== want) {
    console.error(name + ": on disk " + got + ", SHA256SUMS says " + want);
    Deno.exit(1);
  }
}
for (const name of sums.keys()) {
  if (!names.includes(name)) {
    console.error(name + " is in SHA256SUMS and not in " + staging + ": the release is incomplete");
    Deno.exit(1);
  }
}
console.log(
  names.length + " file(s), each verified against SHA256SUMS; " + names.length + " to publish",
);

// ONE OBJECT, RETRIED, WITH THE WRANGLER THAT IS ALREADY INSTALLED.
//
// MEASURED 2026-10-15, publishing v0.2.2: `npx wrangler r2 object put` failed on the large artifacts on
// EVERY attempt of three full runs (fetch failed, deep in the transfer), while the wrangler already on this
// machine uploaded the same bytes - sometimes on the second or third try for the 109 MB one. So: prefer the
// installed binary over npx, and retry, because one silent failure here means a release that is
// published on GitHub and NOT on the bucket install.sh reads.
async function putObject(
  bucketPath: string,
  file: string,
  extra: string[] = [],
  attempts = 5,
): Promise<void> {
  const commands = [["wrangler"], ["npx", "wrangler"]];
  let last = "";
  for (let i = 1; i <= attempts; i++) {
    for (const [command] of commands) {
      const argv = [
        command,
        "r2",
        "object",
        "put",
        bucketPath,
        "--file",
        file,
        ...extra,
        "--remote",
      ];
      // NOT `must`: it prints FAILED and calls Deno.exit, so a retry loop around it can never run
      // (measured 2026-10-15 - the first version of this function retried a call that exits).
      const r = await run(argv);
      if (r.code === 0) return;
      last = (r.err || r.out || "").trim().slice(0, 200);
    }
    console.log(
      "    retry " + i + " of " + attempts + ": " + last.replace(/\s+/g, " ").slice(0, 120),
    );
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error("could not put " + bucketPath + " after " + attempts + " attempts: " + last);
}

// ---- 3. upload: artifacts and SHA256SUMS, then the pointer LAST -----------------------------------------
if (!args.check) {
  for (const name of names) {
    console.log("  put " + args.version + "/" + name);
    await putObject(args.bucket + "/" + args.version + "/" + name, staging + "/" + name);
  }
  if (installIsThisRelease) {
    console.log("  put install.sh (this checkout's)");
    await putObject(args.bucket + "/install.sh", INSTALL_SH_PATH, TEXT_PLAIN_HEADERS);
  } else {
    console.error(
      "  REFUSED install.sh: this checkout is " + checkoutVersion + ", not " + args.version +
        " - check out that tag (the root key names the newest release, so publishing this tree's would" +
        " be wrong under " + args.version + "'s pointer)",
    );
    Deno.exit(1);
  }
  const pointer = staging + "/.current";
  await Deno.writeTextFile(pointer, args.version + "\n");
  console.log("  put current -> " + args.version + "   (LAST, on purpose)");
  // THE SAME LIST THE ARTIFACTS USE: `wrangler` when one is on the PATH and `npx wrangler` otherwise. On a CI runner
  // npx cannot pick the package's executable ("npm error could not determine executable to run").
  await putObject(args.bucket + "/current", pointer, TEXT_PLAIN_HEADERS);
}

// ---- 4. and now the half that catches a silent failure: read it back from the PUBLIC host ----------------
// Cache-busted, so this is the object and not an edge that remembers an older one -- it proves the bytes are
// THERE; a cached read of the plain URL is a different question and not the one being asked.
console.log("verifying from " + args.base);
let bad = 0;
const bust = "?release_r2=" + Date.now();
for (const name of names) {
  const url = args.base + "/" + args.version + "/" + name + bust;
  const r = await fetch(url, { headers: { "cache-control": "no-cache" } });
  if (!r.ok) {
    console.error("  HTTP " + r.status + "  " + args.version + "/" + name);
    bad++;
    continue;
  }
  const got = await sha256(new Uint8Array(await r.arrayBuffer()));
  if (got !== digest.get(name)) {
    console.error(
      "  MISMATCH " + args.version + "/" + name + "\n    published " + got + "\n    on disk   " +
        digest.get(name),
    );
    bad++;
  }
}
// THE SCRIPT A FRESH INSTALL RUNS: the bucket's root `install.sh` must be THIS checkout's bytes — only
// when this checkout is the release being checked; another version's tree cannot say what the root key
// holds under ITS pointer.
if (!installIsThisRelease) {
  console.log(
    "  --  install.sh: this checkout is " + checkoutVersion + ", not " + args.version +
      " (not compared)",
  );
} else {
  const ir = await fetch(args.base + "/install.sh" + bust, {
    headers: { "cache-control": "no-cache" },
  });
  if (!ir.ok) {
    console.error("  HTTP " + ir.status + "  install.sh");
    bad++;
  } else {
    const got = await sha256(new Uint8Array(await ir.arrayBuffer()));
    if (got !== installDigest) {
      console.error(
        "  MISMATCH install.sh\n    published " + got + "\n    on disk   " + installDigest,
      );
      bad++;
    } else {
      console.log("  ok  install.sh");
    }
  }
}
const pr = await fetch(args.base + "/current" + bust, { headers: { "cache-control": "no-cache" } });
const pointed = pr.ok ? (await pr.text()).trim() : "(HTTP " + pr.status + ")";
if (pointed !== args.version) {
  console.error("  current says " + JSON.stringify(pointed) + ", expected " + args.version);
  bad++;
} else {
  console.log("  ok  current -> " + pointed);
}
if (bad > 0) {
  console.error(bad + " of " + (names.length + 2) + " did not arrive from " + args.base);
  console.error(
    "NOTE: the pointer may already name " + args.version +
      " -- fix the bucket before readers see it.",
  );
  Deno.exit(1);
}
console.log(
  "published and verified: " + args.version + ", " + (names.length + 1) + " objects, current -> " +
    args.version,
);
