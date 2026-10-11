// THE loombot MARK: the one copy of the art, the three files loomd serves out of it, the two rasters a
// build makes from it, and the FOUR page heads that name it.
//
// THE ART IS NOT THIS FILE TO CHANGE. `loomd/brand_icon.ts` carries the owner file byte for byte and takes
// exactly one attribute off it; the first test below is what stops a re-copy from quietly redrawing the
// drawing, and the second is what stops a raster from going stale behind an edit to the source. Both are the
// same arrangement `tests/loomd_page_assets_test.ts` makes for the built pages: the source is a module, the
// bytes served are a committed artifact, and a test is the thing that keeps the two in step.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  APPLE_TOUCH_PATH,
  FAVICON_PATH,
  ICON_LINKS,
  ICON_SVG_PATH,
  type IconPngs,
  iconResponse,
  LOOMBOT_SVG,
  markSvg,
} from "../loomd/brand_icon.ts";
import { pairingRoute } from "../loomd/auth.ts";
import { homePage } from "../loomd/home_page.ts";
import { settingsPage } from "../loomd/settings_page.ts";
import { PAGE } from "../loomd/web_page_html.ts";
import { APPLE_SIZE, ICO_SIZES, pngSize } from "../tools/icon_build.ts";

const ARTIFACT_PATH = new URL("../loomd/icon_pngs.json", import.meta.url);

/**
 * The one attribute loomd CHANGES, spelled out here rather than asked of the module: what the art wears, and
 * what loomd puts in its place. Two strings, so a module that quietly stopped doing it fails here.
 */
const AUTHORED = 'style="color:var(--loombot-icon-fg,#141414)"';
const SERVED = 'style="color-scheme: light dark"';

function bytes(base64: string): Uint8Array {
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
}

/** The width and height in an ICO directory entry, and the offset its payload starts at. */
function icoEntries(ico: Uint8Array): Array<{ size: number; offset: number; length: number }> {
  const view = new DataView(ico.buffer, ico.byteOffset, ico.byteLength);
  const count = view.getUint16(4, true);
  const out: Array<{ size: number; offset: number; length: number }> = [];
  for (let i = 0; i < count; i++) {
    const at = 6 + 16 * i;
    const width = ico[at] === 0 ? 256 : ico[at];
    const height = ico[at + 1] === 0 ? 256 : ico[at + 1];
    assertEquals(width, height, "an ICO entry is square");
    out.push({
      size: width,
      offset: view.getUint32(at + 12, true),
      length: view.getUint32(at + 8, true),
    });
  }
  return out;
}

Deno.test("brand icon: what loomd serves is the owner drawing, and only the colour fallback comes off", async () => {
  // WOULD BREAK, and each is the failure worth catching: a re-copy of loom-hq file that redrew it (the two
  // path data strings, the two stroke widths and the viewBox are the whole drawing), a mark whose strokes
  // stopped being `currentColor` (which is what makes it follow the theme in the top row), and an edit that
  // took off MORE than the one attribute - a title, an id, a role - without saying so here.
  for (
    const shape of [
      'viewBox="0 0 128 128"',
      'stroke="currentColor"',
      'd="M18 64C28 44 40 84 52 64"',
      'stroke-width="10"',
      'd="M62 34L106 64L62 94"',
      'stroke-width="14"',
    ]
  ) {
    assertStringIncludes(LOOMBOT_SVG, shape, "the authored copy still carries " + shape);
    assertStringIncludes(markSvg(), shape, "and so does the served one: " + shape);
  }
  assertEquals(
    markSvg(),
    LOOMBOT_SVG.replace(AUTHORED, SERVED),
    "the served mark is the authored one with that ONE attribute changed, and nothing else",
  );
  // THE FALLBACK IS WHAT WOULD FREEZE THE INK, which is why it is the one thing changed: it names a colour,
  // so it beats `currentColor`. What replaces it is `color-scheme`, and the reason is MEASURED rather than
  // argued (brand_icon.ts carries the numbers): a favicon is an image DOCUMENT, `currentColor` there is
  // `canvastext`, and an image document is light unless it says otherwise - so without this line the tab icon
  // is black in the dark scheme too, on Chrome's own dark strip.
  assertStringIncludes(
    LOOMBOT_SVG,
    AUTHORED,
    "the authored file still carries the fallback (it is not ours)",
  );
  assert(!markSvg().includes("--loombot-icon-fg"), "and what loomd serves does not");
  assertStringIncludes(markSvg(), SERVED, "it carries the colour-scheme declaration instead");
  // ONE COPY: no second literal of the drawing exists to drift from this one. The scan reads the files a
  // second served copy would be pasted into, and only the source module may hold the path data.
  const SECOND: string[] = [];
  for (const dir of ["loomd", "tools", "relay"]) {
    for await (const entry of Deno.readDir(new URL("../" + dir, import.meta.url))) {
      if (!entry.isFile || !/\.(ts|js|tsx)$/.test(entry.name)) continue;
      const text = await Deno.readTextFile(
        new URL("../" + dir + "/" + entry.name, import.meta.url),
      );
      if (text.includes("M18 64C28 44 40 84 52 64")) SECOND.push(dir + "/" + entry.name);
    }
  }
  assertEquals(
    SECOND,
    ["loomd/brand_icon.ts"],
    "the art lives in ONE place: a copy pasted anywhere else would drift from it silently",
  );
});

Deno.test("brand icon: the rasters were rendered from the mark as it is now", async () => {
  // THE STALENESS GUARD, and it is a hash for the reason a render cannot be repeated in a test: these bytes
  // are a BROWSER rendering, made once by `tools/icon_build.ts` and committed, so what a test can check is
  // that the source they were rendered from has not moved since.
  const artifact = JSON.parse(await Deno.readTextFile(ARTIFACT_PATH)) as IconPngs;
  const digest = Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(markSvg()))),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
  assertEquals(
    artifact.source,
    digest,
    "loomd/icon_pngs.json is stale: run `deno run -A tools/icon_build.ts`",
  );
  // AND WHAT IT HOLDS IS WHAT THE ROUTE SERVES: a 180x180 PNG (the size iOS asks for by name) and an .ico
  // whose entries are the two sizes a browser reaches for, each a real PNG of that size.
  const apple = bytes(artifact.apple_touch_180);
  assertEquals(
    pngSize(apple),
    { width: APPLE_SIZE, height: APPLE_SIZE },
    "the apple icon is 180x180",
  );
  const ico = bytes(artifact.favicon_ico);
  assertEquals([...ico.slice(0, 4)], [0, 0, 1, 0], "reserved 0 and type 1: an ICO");
  const entries = icoEntries(ico);
  assertEquals(entries.map((e) => e.size), ICO_SIZES, "one entry per size, smallest first");
  for (const entry of entries) {
    const payload = ico.subarray(entry.offset, entry.offset + entry.length);
    assertEquals(
      pngSize(payload),
      { width: entry.size, height: entry.size },
      "the " + entry.size + "px entry is a PNG of that size",
    );
  }
  // The artifact carries who rendered it, because a raster is a browser opinion and a later re-render with
  // another version is a change to the bytes rather than to the source.
  assert(artifact.generator.length > 0, "the artifact names the browser that rasterised it");
});

Deno.test("brand icon: all FOUR page heads name the icon, and none of them types the URLs out itself", async () => {
  // FOUR HEADS, and a page that forgot them would still work - the browser asks for /favicon.ico on its own
  // and loomd answers that - so the miss would be INVISIBLE rather than loud. That is why this test exists
  // and why the links are one string: a fifth page is a decision taken here.
  const documents: Array<[string, string]> = [
    ["session", PAGE],
    ["home", homePage("/w")],
    ["settings", settingsPage()],
    ["pairing", await pairingRoute(new Request("http://127.0.0.1:1/pairing")).text()],
  ];
  for (const [name, html] of documents) {
    assertStringIncludes(html, ICON_LINKS, "the " + name + " page names its icon in its head");
    assertStringIncludes(html, 'href="' + ICON_SVG_PATH + '"', name + " declares the SVG");
    assertStringIncludes(
      html,
      'href="' + APPLE_TOUCH_PATH + '"',
      name + " declares the apple icon",
    );
  }
});

Deno.test("brand icon: the three served URLs are the three the heads declare", async () => {
  // The URLs are named once, in brand_icon.ts, and this is the assertion that the route and the markup
  // cannot drift: a head naming a path the route does not answer is a 404 on every page load, and it is the
  // kind of 404 nobody looks at. FAVICON_PATH is not declared in a head on purpose - the browser asks for it
  // by itself, so it is here as the third shape rather than as a link.
  // cannot drift: a head naming a path the route does not answer is a 404 on every page load, and it is the
  // kind of 404 nobody looks at.
  const wants: Array<[string, string]> = [
    [ICON_SVG_PATH, "image/svg+xml; charset=utf-8"],
    [APPLE_TOUCH_PATH, "image/png"],
    [FAVICON_PATH, "image/x-icon"],
  ];
  for (const [path, type] of wants) {
    const res = iconResponse(path);
    assert(res !== null, path + " is answered");
    assertEquals(res.status, 200, path + " answers 200");
    assertEquals(
      res.headers.get("content-type"),
      type,
      path + " answers with a type a browser can use",
    );
    assertEquals(
      res.headers.get("cache-control"),
      "public, max-age=86400",
      path + " is cacheable, which is what keeps it off the wire on every navigation",
    );
    const body = new Uint8Array(await res.arrayBuffer());
    assert(body.length > 100, path + " is real bytes, not an empty 204: " + body.length);
  }
  // NOTHING ELSE IS AN ICON: a route that answered for a path nobody declared would be a second name for
  // the same bytes, which is the thing this file exists to not have.
  assertEquals(iconResponse("/icon.png"), null);
  assertEquals(iconResponse("/favicon.svg"), null);
  assertEquals(iconResponse("/assets/shell.css"), null);
});

Deno.test("brand icon: the brand in the top row is the mark and the name, in one string for every page", () => {
  // THE MARK IS DECORATION AND THE WORD IS THE NAME, which is why the drawing is wrapped in aria-hidden:
  // the file own <title> names the DRAFT ("draft 3"), and that is design history rather than something to
  // read out beside the word.
  for (
    const [name, html] of [["session", PAGE], ["home", homePage("/w")], [
      "settings",
      settingsPage(),
    ]]
  ) {
    assertStringIncludes(
      html,
      '<span id="brand"><span aria-hidden="true"><svg',
      name + ": the mark",
    );
    assertStringIncludes(html, "</span>loom</span>", name + ": and the name after it");
    assert(!html.includes('<span id="brand">loom</span>'), name + ": the text-only brand is gone");
  }
});
