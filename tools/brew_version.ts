#!/usr/bin/env -S deno run -A
/**
 * brew:version -- write a release into the Homebrew tap's formula, from the BYTES.
 *
 * WHY THIS EXISTS (2026-12-16): the tap sat six releases behind -- 0.3.12 while GitHub was at 0.3.18 -- because
 * the formula's two lines were edited BY HAND and nothing gated them. The formula says so itself: "PER RELEASE,
 * TWO LINES CHANGE: this URL (which also carries the version - it is where brew reads the formula's version
 * from) and the sha256 under it." A step that is typed by hand is a step that does not happen.
 *
 * WHAT IT DOES, in the order that makes a wrong answer impossible:
 *   1. derives the artifact url from the version, exactly as the formula does (BASE_URL + loom-bundle-<v>.tar.gz)
 *   2. DOWNLOADS it. A non-200 stops here, naming the url and the status, and writes NOTHING - there is no
 *      path in this script that invents a hash for an artifact that is not there.
 *   3. hashes the bytes it downloaded, and writes that sha256 into the formula
 *   4. re-reads the formula and checks the version and the sha it just wrote
 *
 *   deno run -A tools/brew_version.ts 0.3.18 ../homebrew-tap
 *   deno run -A tools/brew_version.ts 0.3.18 ../homebrew-tap --check   verify only: write nothing
 *
 * IT REFUSES RATHER THAN GUESSES: a formula whose url line no longer interpolates #{version} is an error, not
 * something to overwrite (a second literal holding the version is the bug tools/brew_check.ts was written for).
 *
 * THE FORMULA IS THE ONLY FILE IT TOUCHES. Committing and pushing the tap is a separate, deliberate act -
 * this script does not run git.
 */

/** The one host the tap names. Same constant as tools/brew_check.ts; if the artifacts move, both move. */
const BASE_URL = "https://downloads.loombot.dev";

function usage(): never {
  console.error("usage: brew_version <X.Y.Z> <path-to-tap-checkout> [--check]");
  Deno.exit(2);
}

function parse(argv: string[]): { version: string; tap: string; check: boolean } {
  let version = "";
  let tap = "";
  let check = false;
  for (const a of argv) {
    if (a === "--check") check = true;
    else if (a.startsWith("-")) usage();
    else if (version === "") version = a;
    else if (tap === "") tap = a;
    else usage();
  }
  if (version === "" || tap === "") usage();
  if (!/^\d+\.\d+\.\d+$/.test(version)) {
    console.error("the version is a bare X.Y.Z, no leading v: " + JSON.stringify(version));
    Deno.exit(2);
  }
  return { version, tap, check };
}

/** The url the formula's own words derive. */
function urlFor(version: string): string {
  return BASE_URL + "/v" + version + "/loom-bundle-" + version + ".tar.gz";
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as BufferSource));
  return Array.from(digest).map((b) => b.toString(16).padStart(2, "0")).join("");
}

const args = parse(Deno.args);
const formulaPath = args.tap.replace(/\/+$/, "") + "/Formula/loom.rb";

let formula: string;
try {
  formula = await Deno.readTextFile(formulaPath);
} catch (e) {
  console.error("cannot read " + formulaPath + ": " + (e as Error).message);
  Deno.exit(1);
}

// THE URL LINE MUST STILL DERIVE FROM version. Overwriting a formula whose url is a frozen literal would
// paper over exactly the bug that made brew install answer 404 in 0.3.6.
const urlLine = /^\s*url "([^"]+)"/m.exec(formula)?.[1];
if (urlLine === undefined) {
  console.error(
    "no url line in " + formulaPath + " - re-read the formula before trusting this script",
  );
  Deno.exit(1);
}
if (!urlLine.includes("v#{version}") || !urlLine.includes("bundle-#{version}")) {
  console.error(
    "THE URL DOES NOT DERIVE FROM THE VERSION - a second literal is in the formula:\n  url " +
      urlLine,
  );
  Deno.exit(1);
}

const url = urlFor(args.version);
console.log("version  " + args.version);
console.log("url      " + url);

// 2. THE BYTES, OR NOTHING. No fallback, no hash from a release note, no writing on a non-200.
const answer = await fetch(url);
if (!answer.ok) {
  console.error(
    "\nSTOPPING: the artifact is not there.\n  " + url + "\n  HTTP " + answer.status +
      "\n\nThe formula was NOT changed. Publish the artifact first:\n" +
      "  deno task release:r2 --version v" + args.version,
  );
  Deno.exit(1);
}
const bytes = new Uint8Array(await answer.arrayBuffer());
const sha = await sha256(bytes);
console.log("bytes    " + (bytes.length / 1024 / 1024).toFixed(2) + " MiB, sha256 " + sha);

if (args.check) {
  const haveSha = /^\s*sha256 "([0-9a-f]{64})"/m.exec(formula)?.[1];
  const haveVersion = /^\s*version "([^"]+)"/m.exec(formula)?.[1];
  if (haveSha !== sha || haveVersion !== args.version) {
    console.error(
      "\nTHE FORMULA IS BEHIND - it says " + haveVersion + " / " + haveSha + ", the bytes are " +
        args.version + " / " + sha + "\n  (--check wrote nothing)",
    );
    Deno.exit(1);
  }
  console.log("check    ok - the formula already names these bytes");
  Deno.exit(0);
}

// 3. THE TWO LINES, AND ONLY THE TWO LINES. Each must match exactly once, so a formula that has drifted
// fails loudly instead of being half-edited.
// A LINE IS A FIELD, NOT A MENTION: the formula's prose says "version" and "sha256" in comments, so the
// anchor is the start of the line plus at most one indent - which is how a Homebrew formula writes them.
const versionLine = /^[ \t]{0,2}version "[^"]+"$/m;
const shaLine = /^[ \t]{0,2}sha256 "[0-9a-f]{64}"$/m;
for (const [name, re] of [["version", versionLine], ["sha256", shaLine]] as const) {
  const n = formula.split(re).length - 1;
  if (n !== 1) {
    console.error("expected exactly one " + name + " line in " + formulaPath + ", found " + n);
    Deno.exit(1);
  }
}
const next = formula
  .replace(versionLine, () => '  version "' + args.version + '"')
  .replace(shaLine, () => '  sha256 "' + sha + '"');

await Deno.writeTextFile(formulaPath, next);

// 4. RE-READ WHAT IS ON DISK. A write that is not read back is a write you are guessing about.
const written = await Deno.readTextFile(formulaPath);
const gotVersion = /^\s*version "([^"]+)"/m.exec(written)?.[1];
const gotSha = /^\s*sha256 "([0-9a-f]{64})"/m.exec(written)?.[1];
if (gotVersion !== args.version || gotSha !== sha) {
  console.error(
    "the formula on disk does not read back as written: " + gotVersion + " / " + gotSha,
  );
  Deno.exit(1);
}
console.log("wrote    " + formulaPath + "\n         version " + gotVersion + ", sha256 " + gotSha);
console.log(
  "\nnext: brew install --formula " + formulaPath +
    "   (the tap's CI does this on push), then commit the tap.",
);
