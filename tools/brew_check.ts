/**
 * THE TAP, THE ARTIFACT AND THE BYTES, CHECKED TOGETHER.
 *
 * WHY THIS EXISTS (2026-11-11): the 0.3.6 formula shipped `BASE_URL = .../v0.3.4` beside `loom-bundle-0.3.6.tar.gz`,
 * so `brew install` answered 404. Two literals held the same fact - the version - and the release updated one.
 * THE FORMULA'S SHAPE NOW (2026-12-21, homebrew-tap audit): there is NO `version` line - `brew audit --strict`
 * calls it redundant with the version scanned from the URL - so the version lives in the url's two places,
 * `.../vX.Y.Z/loom-bundle-X.Y.Z.tar.gz`, and this script requires both to agree and the url to be exactly the
 * host's. A `version` line is refused as the second literal it is; that kills the 0.3.6 spelling. It does not
 * stop a release whose artifact was never uploaded, or whose sha256 went stale, from pointing the tap at
 * nothing.
 *
 * THREE QUESTIONS, EACH PRINTED, because a red has to say WHICH one is wrong:
 *   1. does the formula's url name one version in both places (no second literal or interpolation crept back in)?
 *   2. does that url answer?
 *   3. does the sha256 in the formula equal the sha256 of those bytes?
 *
 * `deno run -A tools/brew_check.ts` - reads the live tap through `gh`.
 */

const TAP = "repos/loombot-ai/homebrew-tap/contents/Formula/loom.rb";

/** The one host the tap names. Same constant tools/brew_version.ts uses; if the artifacts move, both move. */
export const HOST = "https://downloads.loombot.dev";

/** A FIELD LINE, NOT A MENTION: the start of the line plus at most one indent, how a Homebrew formula writes them. */
export const URL_LINE = /^[ \t]{0,2}url "([^"]+)"$/m;
export const SHA_LINE = /^[ \t]{0,2}sha256 "([0-9a-f]{64})"$/m;
export const VERSION_LINE = /^[ \t]{0,2}version "[^"]+"$/m;

/** How many lines match a field pattern. */
export function countFieldLines(formula: string, re: RegExp): number {
  return Array.from(formula.matchAll(new RegExp(re.source, "gm"))).length;
}

/** THE VERSION IS THE URL'S: `.../vX.Y.Z/loom-bundle-X.Y.Z.tar.gz`, both occurrences the same, or a thrown Error. */
export function versionFromUrl(url: string): string {
  const esc = HOST.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp(
    "^" + esc + "/v(\\d+\\.\\d+\\.\\d+)/loom-bundle-(\\d+\\.\\d+\\.\\d+)\\.tar\\.gz$",
  ).exec(url);
  if (m === null) {
    throw new Error(
      `THE URL IS NOT ${HOST}/vX.Y.Z/loom-bundle-X.Y.Z.tar.gz - re-read the formula:\n  url ` +
        url,
    );
  }
  if (m[1] !== m[2]) {
    throw new Error(
      `THE URL'S TWO VERSIONS DISAGREE - v${m[1]} and loom-bundle-${m[2]}.tar.gz in\n  url ` +
        url,
    );
  }
  return m[1];
}

/** The url and sha this check is about, or a thrown Error naming what is missing. The version is the url's. */
export function inspect(formula: string): { version: string; url: string; sha: string } {
  const urlLines = countFieldLines(formula, URL_LINE);
  const shaLines = countFieldLines(formula, SHA_LINE);
  if (urlLines !== 1 || shaLines !== 1) {
    throw new Error(
      `the formula no longer reads as one url line and one sha256 line (found ${urlLines} url, ${shaLines} sha256) - re-read it before trusting this script`,
    );
  }
  if (countFieldLines(formula, VERSION_LINE) !== 0) {
    throw new Error(
      "the formula carries a `version` line - a SECOND LITERAL (brew audit rejects it as redundant with the url); the version is the url's, written out twice",
    );
  }
  const url = URL_LINE.exec(formula)![1];
  const sha = SHA_LINE.exec(formula)![1];
  const version = versionFromUrl(url);
  return { version, url, sha };
}

/** The address the formula's url must be: exactly the host's, written out, with no `#{version}` interpolation. */
export function derivedUrl(fields: { version: string; url: string }): string {
  if (fields.url.includes("#{version}")) {
    throw new Error(
      "THE URL STILL INTERPOLATES #{version} - brew audit reads the literal url, so the version is written out:\n" +
        `  version ${fields.version}\n  url     ${fields.url}`,
    );
  }
  const expected = `${HOST}/v${fields.version}/loom-bundle-${fields.version}.tar.gz`;
  if (fields.url !== expected) {
    throw new Error(`the formula's url is ${fields.url}, which is not ${expected}`);
  }
  return fields.url;
}

/** THE TWO LINES A RELEASE WRITES, AND ONLY THOSE TWO: the whole literal url and the sha256. Throws on drift. */
export function rewriteFormula(formula: string, version: string, sha: string): string {
  inspect(formula);
  const url = `${HOST}/v${version}/loom-bundle-${version}.tar.gz`;
  return formula
    .replace(URL_LINE, () => `  url "${url}"`)
    .replace(SHA_LINE, () => `  sha256 "${sha}"`);
}

async function main(): Promise<void> {
  const encoded =
    (await new Deno.Command("gh", { args: ["api", TAP, "--jq", ".content"], stdout: "piped" })
      .output()).stdout;
  if (encoded.length === 0) throw new Error("gh api " + TAP + " answered nothing");
  const formula = atob(new TextDecoder().decode(encoded).replace(/\s+/g, ""));

  const fields = inspect(formula);
  const url = derivedUrl(fields);
  console.log(`1. one version      ok   version ${fields.version} -> ${url}`);

  const answer = await fetch(url);
  if (!answer.ok) {
    throw new Error(
      `THE TAP NAMES AN ARTIFACT THAT IS NOT THERE: ${url} answered ${answer.status}`,
    );
  }
  const bytes = new Uint8Array(await answer.arrayBuffer());
  console.log(
    `2. the artifact     ok   answered 200, ${(bytes.length / 1024 / 1024).toFixed(2)} MiB`,
  );

  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))
    .reduce((hex, b) => hex + b.toString(16).padStart(2, "0"), "");
  if (digest !== fields.sha) {
    throw new Error(`THE SHA256 IS STALE - formula ${fields.sha}, the bytes are ${digest}`);
  }
  console.log(`3. the sha256       ok   ${digest}`);
  console.log("brew-check: the tap, the artifact and the bytes agree.");
}

if (import.meta.main) {
  try {
    await main();
  } catch (err) {
    console.error("brew-check: " + (err instanceof Error ? err.message : String(err)));
    Deno.exit(1);
  }
}
