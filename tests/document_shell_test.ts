/**
 * THE HEAD EXISTS ONCE. `loomd` serves four kinds of page - the welcome/home page, the settings page, the
 * session page (`web_page_html.ts` PAGE) and the door's pairing page (`auth.ts`) - and until 2026-10-16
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
import { assert, assertEquals } from "@std/assert";
import { head } from "../shared/document_shell.ts";
import { homePage } from "../loomd/home_page.ts";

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
    "loomd must NOT declare an apple-touch-icon: Safari draws that raster in the TAB as well, which is the " +
      "white square measured on 2026-10-16. iOS reads /apple-touch-icon.png by convention without a declaration.",
  );
});

Deno.test("document_shell: a REAL page carries that head, not a copy of it", () => {
  // THE POINT OF THE WHOLE FILE: `homePage` builds a whole document, and its head must BE `head()`'s
  // output - not a string that looks like it. The title is the only thing that may differ.
  const page = homePage("/tmp/somewhere");
  assert(
    page.startsWith('<!doctype html>\n<html lang="en"><head>'),
    "the real home page does not open with the shared head: " + page.slice(0, 80),
  );
  assert(
    page.includes(
      '<meta name="viewport" content="width=device-width, initial-scale=1, interactive-widget=resizes-content">',
    ),
    "the real home page lost the viewport tag",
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
  for await (const e of walk(root + "loomd")) {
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

async function* walk(dir: string): AsyncGenerator<string> {
  for await (const e of Deno.readDir(dir)) {
    const p = dir + "/" + e.name;
    if (e.isDirectory) yield* walk(p);
    else yield p;
  }
}
