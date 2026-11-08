// THE README DESCRIBED A CREDENTIAL THAT HAD BEEN DELETED, AND NOTHING NOTICED - for six days.
//
// 2026-10-04: the master key and the typed token left loombot. `23da2e8e` made the door accept only a
// device, and `f30c0e47` deleted `loombot/master_key.ts` and `--token` with it - the commit that writes
// "THE CREDENTIAL IS A DEVICE, NOT A TOKEN" in `loombot/auth.ts`. The README went on telling a reader that
// loombot "asks for the token on a login page", that the token becomes a "thirty-day" cookie, and that the
// key is a file at `~/.loom/loombot/master.key`. None of that was true any more, and no test said so.
//
// WHY NOTHING NOTICED: nothing reads README.md. The guards that spanned the repository split were retired
// (`13a4653`), and the docs that would have carried the change live in the other repository, so the prose
// drifted with no red anywhere. This file ends that - not by pinning the README's WORDING, which would make
// every edit a test change, but by pinning the FACTS a reader acts on: the names of the things that are
// gone, and the door that is there.
import { assertEquals, assertStringIncludes } from "@std/assert";
import { PAIRING_PREFIX } from "../loombot/auth.ts";

Deno.test("README: the credential the loombot section describes is the one the code has", async () => {
  const readme = await Deno.readTextFile(new URL("../README.md", import.meta.url));
  // GONE FOR GOOD, so naming one of these in the README is a claim about code that does not exist.
  for (const gone of ["master.key", "thirty-day"]) {
    assertEquals(
      readme.includes(gone),
      false,
      "README.md still describes " + gone + ", which loombot no longer has",
    );
  }
  // THE DOOR, TAKEN FROM THE CONSTANT THE ROUTES USE rather than from a string typed here: the README has
  // to name the path a reader will type, and it must be the one `auth.ts` and `routes.ts` both read.
  assertStringIncludes(readme, "`" + PAIRING_PREFIX + "`", "the README names the way in");
  // And the cookie a session is actually carried in - naming it is what lets a reader check it in a
  // browser, which is step 6 of the deployment guide.
  assertStringIncludes(readme, "loom_session_", "and the cookie a session is carried in");
});

// THE OTHER DOCUMENT THAT NAMES THE FLAG, AND THE OTHER READER: the licence paragraph at the end of the
// README tells whoever is about to install a release what loom's permissions mean, and it said "a closed
// harness asking for `--allow-all`" - true, but it never said WHOSE flag that is (Deno's, and `deno compile`
// bakes it in at build time). Same omission as the help text, same reader, one paragraph apart from the
// kind of sentence this file was written for (Xiaohu, 2026-10-10: "what is --allow-all?").
//
// ONE THING IS ASKED HERE, AND NOT A COUNT: a mention that IS there must name Deno in its own sentence.
// A rewrite that drops the mention altogether stays GREEN - this is prose, and a paragraph that stops
// naming the flag has not claimed anything false. Demanding a minimum would punish exactly the edit this
// guard should welcome, which is the shape `tests/loombot_loom_args_test.ts` argues for in the help text.
Deno.test("README: a mention of --allow-all names whose flag it is", async () => {
  const readme = await Deno.readTextFile(new URL("../README.md", import.meta.url));
  const said = readme.replace(/\s+/g, " ");
  for (const mention of said.matchAll(/--allow-all/g)) {
    const at = mention.index ?? 0;
    const from = said.lastIndexOf(". ", Math.max(0, at - 1)) + 1;
    const to = said.indexOf(". ", at);
    const sentence = said.slice(from, to < 0 ? said.length : to + 1);
    assertStringIncludes(
      sentence,
      "Deno",
      "whose flag it is, in the sentence that names it: " + sentence,
    );
  }
  // AND IT IS NEVER SPELLED AS ONE OF OURS - not `loom --allow-all`, not `loombot --allow-all`, on either
  // side of the mention.
  assertEquals(
    /\b(loom|loombot)\b[^.]{0,80}--allow-all/.test(said),
    false,
    "the README must not spell --allow-all as a flag of ours: " + said,
  );
});
