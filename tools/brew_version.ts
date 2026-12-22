#!/usr/bin/env -S deno run -A
/**
 * brew:version -- write a release into the Homebrew tap's formula, from the BYTES.
 *
 * WHY THIS EXISTS (2026-12-16): the tap sat six releases behind -- 0.3.12 while GitHub was at 0.3.18 -- because
 * the formula's two lines were edited BY HAND and nothing gated them. The formula says so itself: "PER RELEASE,
 * TWO LINES CHANGE: this URL (which also carries the version - it is where brew reads the formula's version
 * from) and the sha256 under it." A step that is typed by hand is a step that does not happen.
 *
 * THE FORMULA'S SHAPE (2026-12-21, homebrew-tap audit): there is NO `version` line - `brew audit --strict`
 * rejects `version X.Y.Z` as redundant with the version scanned from the URL, and wants `url` before it. The
 * url therefore carries the version twice, `.../vX.Y.Z/loom-bundle-X.Y.Z.tar.gz`; this script reads the current
 * version from that url (refusing a `version` line, a duplicated url or sha256 line, or two occurrences that
 * disagree) and writes the whole literal url line back, derived from the version it was given, with the sha256
 * line under it. The parser and the writer's guard live in tools/brew_check.ts, so the tested copy is the one
 * the release runs.
 *
 * WHAT IT DOES, in the order that makes a wrong answer impossible:
 *   1. derives the artifact url from the version, exactly as the formula does
 *      (HOST + /v<v>/loom-bundle-<v>.tar.gz)
 *   2. DOWNLOADS it. A non-200 stops here, naming the url and the status, and writes NOTHING - there is no
 *      path in this script that invents a hash for an artifact that is not there.
 *   3. hashes the bytes it downloaded, and writes that url line and the sha256 into the formula
 *   4. re-reads the formula and checks the version and the sha it just wrote
 *
 *   deno run -A tools/brew_version.ts 0.3.18 ../homebrew-tap
 *   deno run -A tools/brew_version.ts 0.3.18 ../homebrew-tap --check   verify only: write nothing
 *
 * IT REFUSES RATHER THAN GUESSES: a formula whose url line is not the host's `vX.Y.Z/loom-bundle-X.Y.Z.tar.gz`
 * with both occurrences agreeing, that still interpolates `#{version}`, that carries a `version` line, or that
 * has more than one url or sha256 line is an error, not something to overwrite (a second literal holding the
 * version is the bug tools/brew_check.ts was written for).
 *
 * THE FORMULA IS THE ONLY FILE IT TOUCHES. Committing and pushing the tap is a separate, deliberate act -
 * this script does not run git.
 */

import { HOST, inspect, rewriteFormula } from "./brew_check.ts";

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
  return HOST + "/v" + version + "/loom-bundle-" + version + ".tar.gz";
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

// READ THE FORMULA THROUGH THE SAME GUARD AS --check: exactly one url line, one sha256 line, no `version` line,
// and a url that is the host's with both occurrences of the version agreeing. A formula that has drifted fails
// loudly instead of being half-edited.
function readFields(text: string): { version: string; url: string; sha: string } {
  try {
    return inspect(text);
  } catch (e) {
    console.error((e as Error).message);
    Deno.exit(1);
  }
}
const fields = readFields(formula);
console.log("formula  v" + fields.version);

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
  if (fields.sha !== sha || fields.version !== args.version) {
    console.error(
      "\nTHE FORMULA IS BEHIND - it says " + fields.version + " / " + fields.sha +
        ", the bytes are " + args.version + " / " + sha + "\n  (--check wrote nothing)",
    );
    Deno.exit(1);
  }
  console.log("check    ok - the formula already names these bytes");
  Deno.exit(0);
}

// 3. WRITE THE TWO LINES, AND ONLY THOSE TWO (rewriteFormula re-runs the guard).
let next: string;
try {
  next = rewriteFormula(formula, args.version, sha);
} catch (e) {
  console.error((e as Error).message);
  Deno.exit(1);
}
await Deno.writeTextFile(formulaPath, next);

// 4. RE-READ WHAT IS ON DISK. A write that is not read back is a write you are guessing about.
const written = await Deno.readTextFile(formulaPath);
const got = readFields(written);
if (got.version !== args.version || got.url !== url || got.sha !== sha) {
  console.error(
    "the formula on disk does not read back as written: " + got.url + " / " + got.sha,
  );
  Deno.exit(1);
}
console.log(
  "wrote    " + formulaPath + "\n         version " + got.version + ", sha256 " + got.sha,
);
console.log(
  "\nnext: brew install --formula " + formulaPath +
    "   (the tap's CI does this on push), then commit the tap.",
);
