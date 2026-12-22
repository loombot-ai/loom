import { assertEquals, assertThrows } from "@std/assert";
import { derivedUrl, inspect, rewriteFormula } from "../tools/brew_check.ts";

/** THE 0.3.6 FORMULA, AS IT SHIPPED AND BROKE `brew install` (2026-11-11): two literals held the version and the
 * release updated one, so the tap named a directory that never held the artifact. */
const BROKEN = `  BASE_URL = "https://downloads.loombot.dev/v0.3.4".freeze
  url "#{BASE_URL}/loom-bundle-0.3.6.tar.gz"
  sha256 "2ae20ad701b0a56cac135278afe75c910fa17c0d54ae0ba762aa5b322689515e"`;

/** THE INTERPOLATED SHAPE (0.3.7): one `version` line and `#{version}` in the url. `brew audit --strict` rejects
 * the `version` line as redundant with the url's, so the formula writes the version out instead. */
const INTERPOLATED = `  version "0.3.7"
  url "https://downloads.loombot.dev/v#{version}/loom-bundle-#{version}.tar.gz"
  sha256 "44ec45ecb5649877c6661acd4de6fe7d287e2142860e2341e4d8b139daa5b1d4"`;

/** AND THE FORMULA'S SHAPE TODAY (homebrew-tap audit): NO `version` line; the version is the url's, twice. */
const FIXED = `  url "https://downloads.loombot.dev/v0.3.22/loom-bundle-0.3.22.tar.gz"
  sha256 "48570b694d14b7843f9e5e02e2a1d6b3b5e9a0c4d4f5e6a7b8c9d0e1f2a3b4c5"`;

/** THE OLD SHAPE LEAKING BACK IN: the audit-clean url beside a leftover `version` line - a second literal. */
const WITH_VERSION = `  version "0.3.21"
  url "https://downloads.loombot.dev/v0.3.22/loom-bundle-0.3.22.tar.gz"
  sha256 "48570b694d14b7843f9e5e02e2a1d6b3b5e9a0c4d4f5e6a7b8c9d0e1f2a3b4c5"`;

/** The same url with the two occurrences disagreeing - the 0.3.6 bug's shape, written out. */
const DISAGREEING = `  url "https://downloads.loombot.dev/v0.3.22/loom-bundle-0.3.23.tar.gz"
  sha256 "48570b694d14b7843f9e5e02e2a1d6b3b5e9a0c4d4f5e6a7b8c9d0e1f2a3b4c5"`;

const NEW_SHA = "1111111111111111111111111111111111111111111111111111111111111111";

Deno.test("brew formula: the 0.3.6 shape names no version this script can derive", () => {
  assertThrows(() => inspect(BROKEN), Error, "THE URL IS NOT");
});

Deno.test("brew formula: the interpolated shape is refused, version line and all", () => {
  assertThrows(() => inspect(INTERPOLATED), Error, "SECOND LITERAL");
  assertThrows(() => rewriteFormula(INTERPOLATED, "0.3.22", NEW_SHA), Error, "SECOND LITERAL");
});

Deno.test("brew formula: a leftover version line is refused by inspect and rewriteFormula", () => {
  assertThrows(() => inspect(WITH_VERSION), Error, "SECOND LITERAL");
  assertThrows(() => rewriteFormula(WITH_VERSION, "0.3.23", NEW_SHA), Error, "SECOND LITERAL");
});

Deno.test("brew formula: exactly one url line and one sha256 line are required", () => {
  const twoUrls = FIXED +
    `\n  url "https://downloads.loombot.dev/v0.3.21/loom-bundle-0.3.21.tar.gz"`;
  assertThrows(() => inspect(twoUrls), Error, "found 2 url");
  const noSha = `  url "https://downloads.loombot.dev/v0.3.22/loom-bundle-0.3.22.tar.gz"`;
  assertThrows(() => inspect(noSha), Error, "found 1 url, 0 sha256");
});

Deno.test("brew formula: the version is the url's, and its two occurrences must agree", () => {
  const p = inspect(FIXED);
  assertEquals(p.version, "0.3.22");
  assertEquals(p.url, "https://downloads.loombot.dev/v0.3.22/loom-bundle-0.3.22.tar.gz");
  assertThrows(() => inspect(DISAGREEING), Error, "TWO VERSIONS DISAGREE");
});

Deno.test("brew formula: derivedUrl requires exactly the host's literal address, no #{version}", () => {
  const p = inspect(FIXED);
  assertEquals(derivedUrl(p), p.url);
  assertThrows(
    () =>
      derivedUrl({
        version: "0.3.22",
        url: "https://downloads.loombot.dev/v#{version}/loom-bundle-#{version}.tar.gz",
      }),
    Error,
    "STILL INTERPOLATES",
  );
  assertThrows(
    () => derivedUrl({ version: "0.3.22", url: "https://downloads.loombot.dev/v0.3.21/x.tar.gz" }),
    Error,
    "which is not",
  );
});

Deno.test("brew formula: rewriteFormula writes only the url and sha256 lines", () => {
  const next = rewriteFormula(FIXED, "0.3.23", NEW_SHA);
  const p = inspect(next);
  assertEquals(p.version, "0.3.23");
  assertEquals(p.url, "https://downloads.loombot.dev/v0.3.23/loom-bundle-0.3.23.tar.gz");
  assertEquals(p.sha, NEW_SHA);
  assertEquals(next.split("\n").length, FIXED.split("\n").length);
});
