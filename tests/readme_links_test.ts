// A LINK IN A DOCUMENT IS A PROMISE THAT THE FILE IS THERE, AND THE README MAKES THAT PROMISE IN WRITING:
// its own "Where the design docs are" paragraph says "Everything this README links to is in this tree".
//
// The README has exactly ONE relative link - it cites everything else by name, which is a pointer a reader
// can carry to wherever the record is. A RELATIVE LINK is the narrower claim: THIS tree holds the file.
import { assertEquals } from "@std/assert";
import { dirname, resolve } from "@std/path";

Deno.test("README: every link in it points at something in this tree", async () => {
  const readme = new URL("../README.md", import.meta.url).pathname;
  const text = await Deno.readTextFile(readme);
  // A FENCE IS AN EXAMPLE, NOT A LINK: the README shows commands and file listings, and a path inside one
  // is text to read. Only a link in prose is a claim.
  const prose: string[] = [];
  let fenced = false;
  for (const line of text.split("\n")) {
    if (/^\s*```/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (!fenced) prose.push(line);
  }
  const broken: string[] = [];
  for (const line of prose) {
    for (const m of line.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
      const url = m[1];
      // An absolute URL, a mail address and an anchor in this same file promise nothing about this tree.
      if (/^(https?:|mailto:|#)/.test(url)) continue;
      try {
        await Deno.stat(resolve(dirname(readme), url.split("#")[0]));
      } catch {
        broken.push(url);
      }
    }
  }
  assertEquals(broken, [], "README links this tree does not hold: " + broken.join(", "));
});
