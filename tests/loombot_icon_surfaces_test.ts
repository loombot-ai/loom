// ONE MARK, THREE SURFACES, THE SAME BYTES - AND TWO OUTPUT RULES THAT ARE NOT THE SAME RULE.
//
// WHY THIS EXISTS AT ALL. On 2026-10-15 Xiaohu sent a screenshot of ONE tab bar with the loombot mark
// on a WHITE SQUARE in one tab and on nothing in the next. The SVG was never at fault (a pure stroke
// drawing, fill=none); the RASTERS were, and the raster in this repository is landing/build.ts's: it
// painted ICON_TILE = "#ffffff" behind the mark at 16, 32 and 180px, and its own audit REQUIRED the
// result to have no alpha channel. So /favicon.ico - the path a browser falls back to when a page names
// no icon - was a white square.
//
// AND THEN HE SETTLED THE OTHER HALF (2026-10-16): an apple-touch-icon is NOT a favicon. iOS does not
// honour its transparency, so THE TILE BELONGS BACK ON THAT ONE FILE and on nothing else. Two outputs,
// two rules, and this file holds each to its own:
//
//  RULE 1 - /favicon.ico: NO BACKGROUND. Outer ring == 0 opaque pixels, and it has an alpha channel.
//  RULE 2 - /apple-touch-icon.png: NOTHING ELSE. Every pixel opaque, the ring IS the tile, the tile is
//           UNIFORM, and it is LIGHT - because the mark is dark ink and iOS neither tints an app icon
//           nor answers prefers-color-scheme with one.
//
// WHY IT IS A TEST AND NOT A PARAGRAPH. The same change had been raised before and not done, in
// Xiaohu's words. landing/build.ts is edited by anybody and its output is what Cloudflare Pages serves,
// and nothing else in this repository looks at the pixels. tests/brand_icon_test.ts holds the DRAWING
// (viewBox, paths, stroke widths); this holds everything else: the two grounds, the ink, the shape at
// each size, and the fact that the app's copies and the deploy's copies are the same bytes.
//
// THE APP'S DIRECTORY IS FOUND THE WAY build.ts FINDS IT - under HOME, overridable - because this
// repository is published and a clone of it has no loom-hq beside it. The one test that needs the app is
// IGNORED, loudly, when that directory is not there; the tests over landing/dist always run.
import { assert, assertEquals } from "@std/assert";
import { faviconSvg } from "../loomd/brand_icon.ts";
import {
  icoFrames,
  markMask,
  opaqueRing,
  pixelAt,
  pixelsBelowAlpha,
  pngHeader,
  pngPixels,
  ringPixels,
} from "../landing/png.ts";

const HOME = Deno.env.get("HOME") ?? "";
const APP = Deno.env.get("LOOMBOT_HOMEPAGE_APP") ??
  HOME + "/Workspace/loombot-ai/loom-hq/apps/loombot-homepage";
const DIST = new URL("../landing/dist/", import.meta.url);
/** The ink every raster is drawn in: the value the mark's own style falls back to. The rasters this
 * gate replaced were drawn in #11131a on white, which is how a second, hand-made copy of the art
 * announces itself. */
const INK = "#141414";
const MARK = "icons/loombot.svg";
const FAVICON_SIZES = [16, 32];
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
  /** RULE 1's ground is nothing at all; RULE 2's is its tile. */
  readonly ground: string | null;
}

/** Every raster a browser can be shown for this mark out of one directory: the two ICO frames, which
 * must have NO background, and the apple-touch-icon, which must have nothing else. */
async function rastersIn(dir: URL): Promise<Raster[]> {
  const out: Raster[] = [];
  for (const frame of icoFrames(await Deno.readFile(new URL("favicon.ico", dir)))) {
    out.push({
      name: "favicon.ico frame " + frame.size + "x" + frame.size,
      size: frame.size,
      png: frame.png,
      px: await pngPixels(frame.png),
      ground: null,
    });
  }
  const touch = await Deno.readFile(new URL("apple-touch-icon.png", dir));
  const px = await pngPixels(touch);
  out.push({
    name: "apple-touch-icon.png",
    size: APPLE_TOUCH_SIZE,
    png: touch,
    px,
    // READ OUT OF THE FILE rather than written down here: what the tile IS is build.ts's decision, and
    // what this checks is that it is uniform, opaque, light, and covers the square.
    ground: pixelAt(px, 0, 0),
  });
  return out;
}

/** The mark at `size` x `size`, from a mask at the raster's own resolution: a boolean mask, so the two
 * GROUNDS do not have to agree for the shapes to be comparable. */
function resample(mask: Uint8Array, width: number, height: number, size: number): Uint8Array {
  const out = new Uint8Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const x0 = Math.floor((x * width) / size);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * width) / size));
      const y0 = Math.floor((y * height) / size);
      const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * height) / size));
      let on = 0;
      let n = 0;
      for (let sy = y0; sy < y1 && sy < height; sy++) {
        for (let sx = x0; sx < x1 && sx < width; sx++) {
          on += mask[sy * width + sx];
          n += 1;
        }
      }
      out[y * size + x] = n > 0 && on * 2 >= n ? 1 : 0;
    }
  }
  return out;
}

function iou(a: Uint8Array, b: Uint8Array): number {
  let both = 0;
  let either = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === 1 || b[i] === 1) either += 1;
    if (a[i] === 1 && b[i] === 1) both += 1;
  }
  return either === 0 ? 0 : both / either;
}

/** How light a `#rrggbb` is, 0 to 1. The TILE has to be light: the mark is dark ink, and on a dark
 * ground it would be invisible - which is the failure a tile exists to prevent. */
function luminance(hex: string): number {
  const n = Number.parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 0xff;
  const g = (n >> 8) & 0xff;
  const b = n & 0xff;
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

/** The colour most of the MARK is drawn in: the mode among the pixels that are not the ground. The
 * rasters this gate replaced measured #11131a, which is how a second, hand-made copy of the art
 * announces itself - the ink is the tell. */
function dominant(px: Raster["px"], ground: string | null): string {
  const mask = markMask(px, ground);
  const tally = new Map<string, number>();
  for (let p = 0; p < mask.length; p += 1) {
    if (mask[p] !== 1) continue;
    const key = pixelAt(px, p % px.width, Math.floor(p / px.width));
    tally.set(key, (tally.get(key) ?? 0) + 1);
  }
  let best = "none";
  let count = 0;
  for (const [key, n] of tally) {
    if (n > count) {
      best = key;
      count = n;
    }
  }
  return best;
}

/** The claims this file makes about one directory's worth of rasters, so the app's and the deploy's are
 * held to the SAME ones rather than to two descriptions that could drift apart. */
async function holdToOneMark(where: string, dir: URL): Promise<void> {
  const rasters = await rastersIn(dir);
  assertEquals(
    rasters.map((r) => [r.name, r.size]),
    [
      ...FAVICON_SIZES.map((s) => ["favicon.ico frame " + s + "x" + s, s]),
      ["apple-touch-icon.png", APPLE_TOUCH_SIZE],
    ],
    where + " does not ship the three rasters a tab, a crawler and iOS each ask for",
  );
  for (const raster of rasters) {
    const head = pngHeader(raster.png);
    assertEquals(head.size, raster.size + "x" + raster.size, where + " " + raster.name);
    const mask = markMask(raster.px, raster.ground);
    const drawn = mask.reduce((n, v) => n + v, 0);
    const share = drawn / (raster.size * raster.size);
    assert(
      share > 0.05 && share < 0.45,
      where + " " + raster.name + " draws " + share.toFixed(3) +
        " of its box: a mark is not a filled square",
    );
    if (raster.ground === null) {
      // RULE 1 - THE FAVICON. This is the fallback every icon-less page gets, under both schemes and
      // in every browser that will not take an SVG favicon, so a ground here is the white square.
      assertEquals(
        head.colorType,
        6,
        where + " " + raster.name + " is PNG colour type " + head.colorType + " (not 6, RGBA)",
      );
      const ring = opaqueRing(raster.px);
      assertEquals(
        ring,
        0,
        where + " " + raster.name + " has " + ring + " opaque pixels on its outer ring, so it is " +
          "sitting on a background - RULE 1: /favicon.ico MUST HAVE NO BACKGROUND",
      );
      assertEquals(
        dominant(raster.px, null),
        INK,
        where + " " + raster.name + " is drawn in " + dominant(raster.px, null) +
          ", not the mark's own " + INK,
      );
    } else {
      // RULE 2 - THE APPLE-TOUCH-ICON, and the tile is the point of it.
      const seeThrough = pixelsBelowAlpha(raster.px, 255);
      assertEquals(
        seeThrough,
        0,
        where + " " + raster.name + " has " + seeThrough +
          " pixels that are not fully opaque: iOS " +
          "does not honour this file's transparency, so nothing may show through it",
      );
      const painted = opaqueRing(raster.px);
      const ring = ringPixels(raster.size, raster.size);
      assertEquals(
        painted,
        ring,
        where + " " + raster.name + " paints " + painted + " of " + ring +
          " ring pixels, so the tile (" +
          raster.ground + ") does not cover the whole square",
      );
      const corners = [[0, 0], [raster.size - 1, 0], [0, raster.size - 1], [
        raster.size - 1,
        raster.size - 1,
      ]];
      for (const [x, y] of corners) {
        assertEquals(
          pixelAt(raster.px, x, y),
          raster.ground,
          where + " " + raster.name + " is " + pixelAt(raster.px, x, y) + " at " + x + "," + y +
            " and not the tile: the tile has to be ONE colour",
        );
      }
      // THE TILE AND THE MARK MUST CONTRAST - that is the rule, and until 2026-10-16 this line spelled it
      // as "the tile must be LIGHT", because the mark was always dark ink. That stopped being true the same
      // day: the macOS tab was the white square (Safari prefers a declared apple-touch-icon for the TAB as
      // well as the home screen), so the tile went dark and the mark on it went light. A rule that says "the
      // tile is light" would then fail the very file that fixed the tab. What the owner needs from the home
      // screen is that the mark is VISIBLE: iOS does not tint an app icon, so the ink is not composited against
      // the wallpaper - it is the tile that sits on it. Contrast between the two is the whole property.
      const ink = dominant(raster.px, raster.ground);
      assert(
        Math.abs(luminance(ink) - luminance(raster.ground)) > 0.5,
        where + " " + raster.name + " draws " + ink + " on a tile of " + raster.ground +
          ": luminance " + luminance(ink).toFixed(2) + " against " +
          luminance(raster.ground).toFixed(2) +
          ", so the mark does not stand out on its own tile",
      );
    }
  }
  // AND IT IS ONE DRAWING. The three rasters are the same mark at three sizes on two grounds, compared
  // through a mask that does not care which ground it is - the defect this catches scores the mark's own
  // coverage, about 0.19, because a filled square agrees with a mark on almost nothing.
  const at32 = resample(
    markMask(rasters[1].px, rasters[1].ground),
    rasters[1].size,
    rasters[1].size,
    32,
  );
  for (const raster of rasters) {
    const scaled = resample(markMask(raster.px, raster.ground), raster.size, raster.size, 32);
    const agreement = iou(at32, scaled);
    assert(
      agreement > 0.7,
      where + " " + raster.name + " agrees with the 32px favicon frame on only " +
        agreement.toFixed(3) + " of its pixels: two surfaces are drawing two different marks",
    );
  }
}

Deno.test("the deploy's rasters follow BOTH rules, and draw the one mark", async () => {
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
    // and the way they drift is that one of them is regenerated and the other is not. That is not
    // hypothetical - on 2026-10-16 the tile moved to the apple-touch-icon alone and this check is what
    // refused to freeze the deploy until the app's own copy was regenerated too.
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

Deno.test("every page in the deploy tells the browser the same thing, plain icon first", async () => {
  const pages: string[] = [];
  for await (const entry of Deno.readDir(DIST)) {
    if (entry.name.endsWith(".html")) pages.push(entry.name);
  }
  assert(pages.length > 0, "no page in landing/dist: this test would pass on nothing");
  for (const page of pages) {
    const html = await Deno.readTextFile(new URL(page, DIST));
    const links = [...html.matchAll(/<link[^>]*rel="icon"[^>]*>/g)].map((m) => ({
      href: (m[0].match(/href="([^"]+)"/) ?? ["", ""])[1],
      media: (m[0].match(/media="([^"]*)"/) ?? ["", ""])[1],
    }));
    const plain = links.filter((l) => l.media === "");
    assertEquals(
      plain.length,
      1,
      page + " declares " + plain.length + " plain <link rel=icon>, not one",
    );
    assertEquals(
      plain[0].href,
      MARK,
      page + " names " + plain[0].href + " as its plain icon, not " + MARK,
    );
    // MEASURED IN SAFARI, 2026-10-16, dark strip: ONE plain rel=icon draws the SVG; the `media` pair
    // makes Safari discard the whole set and draw the APPLE-TOUCH RASTER, the white square; a DECLARED
    // apple-touch-icon is preferred for the TAB too. So: exactly one plain link, no `media`, and no
    // apple-touch declaration. Chrome is not the evidence - it honours `media` and never showed it.
    assertEquals(
      links.length,
      1,
      page + " declares " + links.length + " <link rel=icon> links, and the measurement wants one",
    );
    assertEquals(
      links[0].media,
      "",
      page +
        " scopes its icon with media=: Safari discards the set and falls back to the apple-touch " +
        "raster, which is the white square",
    );
    assert(
      !/<link[^>]*apple-touch-icon/.test(html),
      page +
        " DECLARES an apple-touch-icon, which Safari then draws in the TAB as well as on the home screen",
    );
  }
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
  assertEquals(icons.sort(), [MARK].map((p) => p.slice("icons/".length)).sort());
});
