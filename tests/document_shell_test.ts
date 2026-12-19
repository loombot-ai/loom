/**
 * THE HEAD EXISTS ONCE. `loombot` serves three pages - the session page (`shared/web_page_html.ts` PAGE, which
 * is also `/` and a client's picker), the settings page and the door's pairing page (`auth.ts`) - and until 2026-10-16
 * three of them built the head as a byte-identical copy and the fourth (`auth.ts`) had drifted: no `lang`,
 * and no `interactive-widget=resizes-content`, so the pairing page was the one page whose input bar the
 * phone keyboard could push off the screen.
 *
 * WHY A TEST RATHER THAN THE CONSTRUCTOR ALONE. `brand_icon.ts` puts it exactly: "a page that forgot them
 * would still WORK ... so the miss would be INVISIBLE rather than loud". A constructor makes the head one
 * edit; only an assertion makes a page that grows its OWN head fail loudly. The check below is deliberately
 * a search of the whole repository rather than a comparison of the four outputs: a fifth page that typed
 * its own `<meta name="viewport"` would pass an output-only test and fail this one.
 */
import { assert, assertEquals, assertThrows } from "@std/assert";
import { documentShell, head } from "../shared/document_shell.ts";
import { PAGE } from "../shared/web_page_html.ts";

const HEAD_OF = (t: string) => head(t);

Deno.test("document_shell: the head is one string, and it carries the language and the viewport", () => {
  const h = HEAD_OF("some page");
  assert(
    h.startsWith('<!doctype html>\n<html lang="en"><head>'),
    "the head must open the document and name the language: " + h.slice(0, 60),
  );
  assert(h.includes('<meta charset="utf-8">'), "no charset");
  assert(h.includes("<title>some page</title>"), "the title did not reach the head");
  assertEquals((h.match(/rel="icon"/g) ?? []).length, 1, "exactly one rel=icon");
  assert(
    h.includes(
      '<meta name="viewport" content="width=device-width, initial-scale=1, interactive-widget=resizes-content">',
    ),
    "the viewport tag, exactly as the pages rely on it: " +
      h.slice(h.indexOf("viewport"), h.indexOf("viewport") + 120),
  );
  assert(
    !h.includes('rel="apple-touch-icon"'),
    "loombot must NOT declare an apple-touch-icon: Safari draws that raster in the TAB as well, which is the " +
      "white square measured on 2026-10-16. iOS reads /apple-touch-icon.png by convention without a declaration.",
  );
});

Deno.test("document_shell: a REAL page carries that head, not a copy of it", () => {
  // THE POINT OF THE WHOLE FILE: a page builds a whole document, and its head must BE `head()`'s output -
  // not a string that looks like it. The title is the only thing that may differ. (`/` used to be the page
  // this test read; since 2026-10-22 it is the SAME document as a session, so the session's is the real one.)
  const page = PAGE;
  assert(
    page.startsWith('<!doctype html>\n<html lang="en"><head>'),
    "the real page does not open with the shared head: " + page.slice(0, 80),
  );
  assert(
    page.includes(
      '<meta name="viewport" content="width=device-width, initial-scale=1, interactive-widget=resizes-content">',
    ),
    "the real page lost the viewport tag",
  );
  assertEquals((page.match(/<meta charset=/g) ?? []).length, 1, "exactly one head on a real page");
  assertEquals((page.match(/rel="icon"/g) ?? []).length, 1, "exactly one rel=icon on a real page");
});

Deno.test("document_shell: the title is the ONLY thing that varies between two heads", () => {
  const a = HEAD_OF("one");
  const b = HEAD_OF("two");
  assertEquals(
    a.replace("<title>one</title>", "<title>X</title>"),
    b.replace("<title>two</title>", "<title>X</title>"),
  );
});

Deno.test("document_shell: no file outside document_shell.ts writes a head of its own", async () => {
  const root = new URL("..", import.meta.url).pathname;
  const offenders: string[] = [];
  for await (const e of walk(root + "loombot")) {
    if (!e.endsWith(".ts") || e.endsWith("document_shell.ts")) continue;
    const text = await Deno.readTextFile(e);
    if (text.includes("<meta charset=")) offenders.push(e.slice(root.length));
  }
  assertEquals(
    offenders,
    [],
    "these files write their own <head>: " + offenders.join(", ") +
      " - use head() from document_shell.ts",
  );
});

Deno.test("document_shell: the tail is written ONCE, and a body that writes its own is refused", async () => {
  // THE 14 BYTES (2026-10-19, card t20261019-091518-e8a3). `PAGE` and `settingsPage()` each ended their
  // own body with a `</body></html>` on top of the one this function appends, so TWO of the four pages
  // ended `</script></body></html></body></html>`: the bytes reached `loombot/page_assets.json` and,
  // through `PAGE`, the relay client's committed document. A browser repairs a doubled tail, so nothing
  // failed and nothing in the tree said so. THIS IS THE ASSERTION THAT WOULD HAVE FAILED.
  const countOf = (s: string, needle: string) => s.split(needle).length - 1;
  const doc = documentShell({ title: "t", cssHref: ["/asset/product.css"], body: "<p>hi</p>" });
  assertEquals(countOf(doc, "</body>"), 1, "one </body>: " + doc.slice(-60));
  assertEquals(countOf(doc, "</html>"), 1, "one </html>: " + doc.slice(-60));
  assert(
    doc.endsWith("</body></html>"),
    "the document does not end on its tail: " + doc.slice(-60),
  );
  // AND NOW THE MISTAKE IS LOUD AT BUILD TIME rather than 14 bytes in an artifact: the same shape as
  // `splitDocument`'s refusal of a second `<script>` one file over.
  assertThrows(
    () => documentShell({ title: "t", cssHref: [], body: "<p>hi</p></body></html>" }),
    Error,
    "documentShell: the body ends",
  );
  assertThrows(() => documentShell({ title: "t", cssHref: [], body: "<p>hi</p></body>\n" }), Error);
  assertThrows(() => documentShell({ title: "t", cssHref: [], body: "<p>hi</p></html>" }), Error);
  // THE FOURTH DOCUMENT WRITES ITS OWN TAIL: `auth.ts` is `head()` plus a body of its own, and its page
  // function is not exported, so it is checked at its source. It is also the one page `documentShell`'s
  // refusal cannot reach, which is why this is here and not only there.
  const auth = await Deno.readTextFile(new URL("../loombot/auth.ts", import.meta.url));
  assertEquals(
    countOf(auth, "</body></html>"),
    1,
    "loombot/auth.ts closes the pairing page's document a number of times other than once",
  );
});
async function* walk(dir: string): AsyncGenerator<string> {
  for await (const e of Deno.readDir(dir)) {
    const p = dir + "/" + e.name;
    if (e.isDirectory) yield* walk(p);
    else yield p;
  }
}

/**
 * **AN EXPLANATION ON THE STATUS ROW IS AN ELEMENT, NOT A `title` ATTRIBUTE** (owner, 2026-12-18, with two
 * screenshots: the agent card appears on a phone and the status row's tooltip does not). iOS shows no `title`, so
 * the row's explanation is a child element shown on hover/focus - the shape `#agentcard` has had since 2026-09-30.
 *
 * MEASURED ON THE DEPLOYED EDGE before this gate: `#statuscard` was absent from the served document while
 * `loombot/page_assets.json` held it, so the page's markup and the artifact disagreed and nothing failed. This is
 * the assertion that makes that disagreement red.
 */
Deno.test("the status row carries its own card, because a title attribute is invisible on a phone", () => {
  const page = PAGE;
  assert(
    /id="status"[^>]*aria-describedby="statuscard"/.test(page),
    "#status does not describe #statuscard, so the row's explanation has nowhere to go",
  );
  assert(
    /id="statuscard"[^>]*role="tooltip"/.test(page),
    "#statuscard is not in the page, or is not a tooltip",
  );
  assert(
    /id="status"[^>]*tabindex="0"/.test(page),
    "#status cannot be focused, so a phone has no way to open its card",
  );
});
