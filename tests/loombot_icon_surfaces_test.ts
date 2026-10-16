// ONE MARK, THREE SURFACES, THE SAME BYTES - and the gate that keeps it that way.
//
// WHY THIS EXISTS AT ALL. On 2026-10-15 Xiaohu sent a screenshot of ONE tab bar with the loombot mark
// on a WHITE SQUARE in one tab and on nothing in the next. The SVG was never at fault: it is a pure
// stroke drawing (`fill="none"`), so a box cannot come from it. The box came from the RASTERS, and
// the raster in this repository is `landing/build.ts`'s: it painted `ICON_TILE = "#ffffff"` behind the
// mark at 16, 32 and 180px, and its own audit REQUIRED the result to have no alpha channel - so the
// deployed `/favicon.ico`, which is what a browser falls back to when a page names no icon, was a
// white square, and `views.ts` on the account side had already written that diagnosis into its head.
//
// WHY IT IS A TEST AND NOT A PARAGRAPH. The same change had been raised before and not done, in
// Xiaohu's words. A test is the only form of "done" that survives the next run: `landing/build.ts` is
// edited by anybody, its output is what Cloudflare Pages serves, and nothing else in this repository
// looks at the pixels. `tests/brand_icon_test.ts` holds the DRAWING (viewBox, paths, stroke widths)
// and this file holds everything else: the alpha channel, the ring, the ink, the shape at each size,
// and the fact that the app's copies and the deploy's copies are the same bytes.
//
// THE APP'S DIRECTORY IS FOUND THE WAY build.ts FINDS IT - under HOME, overridable - because this
// repository is published and a clone of it has no `loom-hq` beside it. The one test that needs the
// app is IGNORED, loudly, when that directory is not there; the tests over `landing/dist` always run.
import { assert, assertEquals } from "@std/assert";
import { icoFrames, opaqueInk, opaqueRing, pngHeader, pngPixels } from "../landing/png.ts";
import { faviconSvg } from "../loomd/brand_icon.ts";

const HOME = Deno.env.get("HOME") ?? "";
const APP = Deno.env.get("LOOMBOT_HOMEPAGE_APP") ??
  HOME + "/Workspace/loombot-ai/loom-hq/apps/loombot-homepage";
const DIST = new URL("../landing/dist/", import.meta.url);
/** The ink every raster is drawn in: the value the mark's own style falls back to. The rasters this
 * gate replaced were drawn in #11131a on white, which is how a second, hand-made copy of the art
 * announces itself. */
const INK = "#141414";
const MARK = "icons/loombot.svg";
const APPLE_TOUCH_SIZE = 180;

const appPresent = (() => {
  try {
    return Deno.statSync(APP).isDirectory;
  } catch {
    return false;
  }
})();
const WHY_NO_APP = "this clone has no " + APP +
  " beside it: the cross-repo half of the icon gate " +
  "needs loom-hq (LOOMBOT_HOMEPAGE_APP overrides the path)";

interface Raster {
  readonly name: string;
  readonly size: number;
  readonly png: Uint8Array;
  readonly px: Awaited<ReturnType<typeof pngPixels>>;
}

/** Every raster a browser can be shown for this mark out of one directory: the two ICO frames and the
 * apple-touch-icon, read from the bytes on disk. */
async function rastersIn(dir: URL): Promise<Raster[]> {
  const out: Raster[] = [];
  for (const frame of icoFrames(await Deno.readFile(new URL("favicon.ico", dir)))) {
    out.push({
      name: "favicon.ico frame " + frame.size + "x" + frame.size,
      size: frame.size,
      png: frame.png,
      px: await pngPixels(frame.png),
    });
  }
  const touch = await Deno.readFile(new URL("apple-touch-icon.png", dir));
  out.push({
    name: "apple-touch-icon.png",
    size: APPLE_TOUCH_SIZE,
    png: touch,
    px: await pngPixels(touch),
  });
  return out;
}

/** The claims this file makes about one directory's worth of rasters, so the app's and the deploy's
 * are held to the SAME ones rather than to two descriptions that could drift apart. */
async function holdToOneMark(where: string, dir: URL): Promise<void> {
  const rasters = await rastersIn(dir);
  assertEquals(
    rasters.map((r) => [r.name, r.size]),
    [["favicon.ico frame 16x16", 16], ["favicon.ico frame 32x32", 32], [
      "apple-touch-icon.png",
      180,
    ]],
    where + " does not ship the three rasters a tab, a crawler and iOS each ask for",
  );
  for (const raster of rasters) {
    const head = pngHeader(raster.png);
    assertEquals(head.size, raster.size + "x" + raster.size, where + " " + raster.name);
    assertEquals(
      head.colorType,
      6,
      where + " " + raster.name + " is PNG colour type " + head.colorType +
        " (not 6, RGBA): a raster with no alpha channel cannot be transparent, and the white square " +
        "is what that looks like in a tab",
    );
    const ring = opaqueRing(raster.px);
    assertEquals(
      ring,
      0,
      where + " " + raster.name + " has " + ring + " opaque pixels on its outer ring, so it is " +
        "sitting on a background: the mark is drawn on whatever is behind it, and a tile is what the " +
        "2026-10-15 screenshot caught",
    );
    const ink = opaqueInk(raster.px);
    assertEquals(ink.colour, INK, where + " " + raster.name + " is drawn in " + ink.colour);
    const opaque = raster.px.rgba.filter((_, i) => i % 4 === 3).filter((a) => a !== 0).length;
    const coverage = opaque / (raster.size * raster.size);
    assert(
      coverage > 0.05 && coverage < 0.45,
      where + " " + raster.name + " covers " + coverage.toFixed(3) +
        " of its box: a mark is not a filled square",
    );
  }
}

Deno.test("the deploy's two root icons are the mark, on nothing", async () => {
  await holdToOneMark("landing/dist", DIST);
});

Deno.test(
  // The reason travels in the NAME, because deno's test definition has nowhere else to put it and a
  // silent skip is how a cross-repo gate stops being a gate.
  "the app and the deploy serve the SAME icon bytes" +
    (appPresent ? "" : " - SKIPPED: " + WHY_NO_APP),
  { ignore: !appPresent },
  async () => {
    // BYTE FOR BYTE, and not "the same shape": these two directories are two pipelines for one mark,
    // and the way they drift is that one of them is regenerated and the other is not. The app's own
    // pages name /apple-touch-icon.png, so a pair that disagrees is one mark served as two icons.
    const appDir = new URL("file://" + APP + "/");
    await holdToOneMark("the app", appDir);
    for (const name of ["favicon.ico", "apple-touch-icon.png", MARK]) {
      const mine = await Deno.readFile(new URL(name, DIST));
      const theirs = await Deno.readFile(new URL(name, appDir));
      assertEquals(
        mine.length,
        theirs.length,
        name + ": the deploy's copy is " + mine.length + " bytes and the app's is " + theirs.length,
      );
      assert(
        mine.every((b, i) => b === theirs[i]),
        name +
          " differs between the app and the deploy, so ONE mark is being served as two icons: " +
          "run `deno run -A landing/build.ts` and copy its two root icons back into the app",
      );
    }
  },
);

Deno.test("every page in the deploy names the one mark, and only it", async () => {
  const pages: string[] = [];
  for await (const entry of Deno.readDir(DIST)) {
    if (entry.name.endsWith(".html")) pages.push(entry.name);
  }
  assert(pages.length > 0, "no page in landing/dist: this test would pass on nothing");
  for (const page of pages) {
    const html = await Deno.readTextFile(new URL(page, DIST));
    const named = [...html.matchAll(/<link[^>]*rel="icon"[^>]*>/g)].map((m) => m[0]);
    assertEquals(named.length, 1, page + " declares " + named.length + " <link rel=icon>, not one");
    assert(named[0].includes('href="' + MARK + '"'), page + " names " + named[0] + ", not " + MARK);
  }
});

Deno.test("the build cannot paint a background behind the mark", async () => {
  // THE ONE LINE THIS WHOLE FILE EXISTS FOR. `ICON_TILE = "#ffffff"` was in landing/build.ts, and the
  // only thing that could have caught it before the screenshot was a test that read the pixels. This
  // is the cheap half, kept because it fails at the SOURCE - before a raster is even drawn - with the
  // name of the constant that must not come back.
  const build = await Deno.readTextFile(new URL("../landing/build.ts", import.meta.url));
  assert(
    !build.includes("ICON_TILE"),
    "landing/build.ts has an ICON_TILE again: a tile behind the mark is the white square",
  );
  assert(
    build.includes("background:transparent"),
    "landing/build.ts no longer paints the icon page transparent",
  );
  assert(
    build.includes("Emulation.setDefaultBackgroundColorOverride"),
    "landing/build.ts lost the CDP call that makes Chrome capture a transparent page",
  );
});

Deno.test("loomd's own tab icon is the same drawing, with nothing behind it", () => {
  // THE SECOND PIPELINE's surface. loomd cannot read loom-hq at runtime, so it holds its own literal
  // and inlines it as a `data:` URI - which means a page load makes no icon request at all.
  // `brand_icon_test.ts` owns the DRAWING; what belongs here is that nothing in it paints a box.
  const svg = faviconSvg();
  assert(!/<rect/i.test(svg), "loomd's favicon SVG has a <rect> in it: that is a background");
  assertEquals(
    [...svg.matchAll(/fill="([^"]*)"/g)].map((m) => m[1]),
    ["none"],
    "loomd's favicon fills nothing, so the only fill it may declare is none",
  );
});

Deno.test("no superseded raster is left in the deploy", async () => {
  const names: string[] = [];
  for await (const entry of Deno.readDir(DIST)) names.push(entry.name);
  for (const name of names) {
    assert(
      !/^(icon-\d|favicon\.(svg|png|gif)$)/.test(name),
      "landing/dist/" + name +
        " is a superseded icon: the deploy serves the mark and its two rasters",
    );
  }
  const icons: string[] = [];
  for await (const entry of Deno.readDir(new URL("icons/", DIST))) icons.push(entry.name);
  assertEquals(icons.sort(), [MARK.slice("icons/".length)]);
});
