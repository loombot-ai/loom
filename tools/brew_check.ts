/**
 * THE TAP, THE ARTIFACT AND THE BYTES, CHECKED TOGETHER.
 *
 * WHY THIS EXISTS (2026-11-11): the 0.3.6 formula shipped `BASE_URL = .../v0.3.4` beside `loom-bundle-0.3.6.tar.gz`,
 * so `brew install` answered 404. Two literals held the same fact - the version - and the release updated one. The
 * formula derives its url from `version` now, which kills that spelling; it does not stop a release whose artifact was
 * never uploaded, or whose sha256 went stale, from pointing the tap at nothing.
 *
 * THREE QUESTIONS, EACH PRINTED, because a red has to say WHICH one is wrong:
 *   1. does the formula's url still derive from its own version (no second literal crept back in)?
 *   2. does that url answer?
 *   3. does the sha256 in the formula equal the sha256 of those bytes?
 *
 * `deno run -A tools/brew_check.ts` - reads the live tap through `gh`.
 */

const TAP = "repos/loombot-ai/homebrew-tap/contents/Formula/loom.rb";
const HOST = "https://downloads.loombot.dev";

/** The three fields this check is about, or a thrown Error naming what is missing. */
export function inspect(formula: string): { version: string; url: string; sha: string } {
  const version = /^\s*version "([^"]+)"/m.exec(formula)?.[1];
  const url = /^\s*url "([^"]+)"/m.exec(formula)?.[1];
  const sha = /^\s*sha256 "([0-9a-f]{64})"/m.exec(formula)?.[1];
  if (version === undefined || url === undefined || sha === undefined) {
    throw new Error(
      "the formula no longer reads as version/url/sha256 - re-read it before trusting this script",
    );
  }
  return { version, url, sha };
}

/** The address the formula's own words derive, or an Error when a literal has crept back in. */
export function derivedUrl(fields: { version: string; url: string }): string {
  if (!fields.url.includes("v#{version}") || !fields.url.includes("bundle-#{version}")) {
    throw new Error(
      "THE URL DOES NOT DERIVE FROM THE VERSION - a second literal is back in the formula:\n" +
        `  version ${fields.version}\n  url     ${fields.url}`,
    );
  }
  const url = fields.url.replaceAll("#{version}", fields.version);
  const expected = `${HOST}/v${fields.version}/loom-bundle-${fields.version}.tar.gz`;
  if (url !== expected) throw new Error(`the derived url is ${url}, which is not ${expected}`);
  return url;
}

async function main(): Promise<void> {
  const encoded =
    (await new Deno.Command("gh", { args: ["api", TAP, "--jq", ".content"], stdout: "piped" })
      .output()).stdout;
  if (encoded.length === 0) throw new Error("gh api " + TAP + " answered nothing");
  const formula = atob(new TextDecoder().decode(encoded).replace(/\s+/g, ""));

  const fields = inspect(formula);
  const url = derivedUrl(fields);
  console.log(`1. one literal      ok   version ${fields.version} -> ${url}`);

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
