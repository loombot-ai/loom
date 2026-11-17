import { assertEquals, assertThrows } from "@std/assert";
import { inspect } from "../tools/brew_check.ts";

/** THE 0.3.6 FORMULA, AS IT SHIPPED AND BROKE `brew install` (2026-11-11): two literals held the version and the
 * release updated one, so the tap named a directory that never held the artifact. */
const BROKEN = `  BASE_URL = "https://downloads.loombot.dev/v0.3.4".freeze
  url "#{BASE_URL}/loom-bundle-0.3.6.tar.gz"
  sha256 "2ae20ad701b0a56cac135278afe75c910fa17c0d54ae0ba762aa5b322689515e"`;

/** AND THE SAME FORMULA TODAY: one literal, everything else derived. */
const FIXED = `  version "0.3.7"
  url "https://downloads.loombot.dev/v#{version}/loom-bundle-#{version}.tar.gz"
  sha256 "44ec45ecb5649877c6661acd4de6fe7d287e2142860e2341e4d8b139daa5b1d4"`;

Deno.test("brew formula: the 0.3.6 shape names no version this script can derive", () => {
  // It has no `version` line at all - brew read the version OUT OF THE URL - so the check cannot even start, which is
  // the loudest possible answer and the reason the fix is a `version` line rather than a smarter parser.
  assertThrows(() => inspect(BROKEN), Error, "no longer reads as version/url/sha256");
});

Deno.test("brew formula: the 0.3.7 shape derives its url from its own version", () => {
  const p = inspect(FIXED);
  assertEquals(p.version, "0.3.7");
  assertEquals(p.url.includes("v#{version}"), true);
  assertEquals(p.url.includes("bundle-#{version}"), true);
});
