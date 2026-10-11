// THE loombot MARK: the ONE copy of it in this repository, and everything loomd makes out of it.
//
// **THE ART IS THE OWNER'S, AND IT IS COPIED RATHER THAN REDRAWN** (Xiaohu, 2026-10-10). The source is
// `loom-hq/apps/loombot-homepage/icons/loombot.svg` - the loombot.ai home page's own favicon and its
// `#mark` - 706 bytes, SHA-256 5e1fa71cf180d339ce980ce6b878974eaa7d6828d62b8224ac18dce356cb945b. It is draft 3 of five ("a thread goes in, a caret
// comes out"), the one that was chosen; the other four drafts are not in this repository at all. Nothing here
// redraws it, and nothing here may: a change to the shape is a change to loom-hq's file first.
//
// **ONE COPY, EVERYTHING ELSE DERIVED FROM IT.** loomd cannot read a file beside itself - a compiled loomd
// carries its module graph and not a checkout, which is the argument `page_assets.ts` makes for the JSON it
// reads - so the bytes are the literal at the foot of this file. The three things loomd needs out of them
// (the served file, the mark in the top row, and the two rasters) are each MADE from that one string, so
// there is never a second copy to keep in step: `tools/icon_build.ts` renders `icon_pngs.json` from
// `markSvg()`, and the test that keeps the rasters honest compares the hash of `markSvg()` with the hash
// recorded there. Change the mark and both of those tell you what to re-run.
//
// **A ROUTE AND NOT A `data:` URI IN THE HEAD** (decided here, 2026-10-10). The other way to put a mark on a
// tab is to inline it: about 950 base64 bytes, typed into FOUR document heads that can drift apart
// (`web_page_html.ts`, `home_page.ts`, `settings_page.ts`, `auth.ts`). A route costs one `<link>` line
// of about 80 bytes per head, and the bytes themselves are fetched once per day (`cache-control` below) and
// shared by every page of every session instead of repeated in each. It is also the shape loomd already has:
// `/theme.css` is the same kind of route, ABOVE the cookie guard and identical for every caller, for the
// same reason - a page has to be able to look like itself before there is a session to speak of, and a
// request that carries no credential is not the guard's business.
//
// WHAT A `data:` URI WOULD DO BETTER IS NEED NO REQUEST, and the case that matters is the FIRST visit, with
// the relay's service worker installed but not yet controlling the page. It does not decide this, because a
// `<link rel="icon">` is not fetched by the page's script at all: the browser fetches it itself, with no
// worker, no script and no cookie in the way, which is the same on the first load as on the hundredth.
//
// **WHY THIS loombot SERVES ITS OWN ICON AND NOT loombot.ai'S** (Xiaohu, 2026-10-10 - the decision, and the
// reason is the product's stance rather than the bytes). loomd runs on YOUR machine and asks for no account,
// and a page that points its icon at a public origin tells that origin something every time the page is
// opened: a request from a machine with loom on it is the one signal that its owner uses loom, and a CDN
// edge learns it one request at a time. It also means the icon is MISSING when the machine is offline or the
// page is on localhost with no way out - the state this product is built for. Same-origin costs one more
// request down the tunnel, about 700 bytes cacheable for a day, and buys the property the rest of the daemon
// already has: everything on this machine talks to this machine's own daemon.
//
// THE PUBLIC COPY IS ONE LINE AWAY, and it is deliberately not that line: pointing the tab at
// https://loombot.ai/icons/loombot.svg is a change to `ICON_LINKS` here and nothing else. WHY IT IS NOT THE
// DEFAULT, measured 2026-10-10: that host serves exactly ONE usable icon URL, `icons/loombot.svg` (what its
// own page declares) - `/favicon.ico`, `/favicon.svg`, `/icon.svg` and `/apple-touch-icon.png` all answer
// 25,280 bytes of `text/html`, which is a Pages fallback page and not an icon - and it has no
// apple-touch-icon at all, so an iOS home screen would still need the PNG rendered below. The relay SHELL
// is the other case and the opposite answer: it is always on the public internet itself, so an icon of its
// own has nothing to hide and no tunnel to spend.
import ICON_PNGS from "./icon_pngs.json" with { type: "json" };

/** Where the mark is served. `ICON_LINKS` and `iconResponse` both name these, so a URL cannot drift. */
export const ICON_SVG_PATH = "/icon.svg";
export const APPLE_TOUCH_PATH = "/apple-touch-icon.png";
export const FAVICON_PATH = "/favicon.ico";

/**
 * THE ONE PIECE OF DRESS loomd CHANGES: the authored `style="color:var(--loombot-icon-fg,#141414)"`, which
 * becomes `style="color-scheme: light dark"`. Both halves of that are measured, not reasoned about.
 *
 * WHY THE COLOUR COMES OFF. That fallback is there for loom-hq's own page, which DEFINES
 * `--loombot-icon-fg`; nothing outside loom-hq does. Left in place it beats the stroke's own `currentColor`
 * in both places loomd uses the mark, and the mark stops being the document's colour: in the top row it
 * would stay #141414 on a dark theme (where the row's colour is a light grey, so the mark would be the one
 * thing on the page that does not follow it). WITH IT OFF, `currentColor` is the inherited colour in the row
 * - measured in Chrome 2026-10-10, the served mark's computed stroke is `rgb(107,113,128)` on the light
 * theme and `rgb(102,102,119)` on the dark one, which is #brand's own `--dim` in each.
 *
 * WHY `color-scheme` GOES ON. A favicon is a DOCUMENT OF ITS OWN with no page to inherit a colour from, so
 * `currentColor` there resolves once, to `canvastext` - and an image document is LIGHT unless it is told
 * otherwise. Measured on a canvas at 16px, 2026-10-10: the file as authored (and with the fallback merely
 * REMOVED) draws 58 opaque pixels at luminance 0 - BLACK - in the light scheme and in the dark scheme
 * alike, which on Chrome's dark tab strip (#202124-ish) is a black mark on a dark strip. The same file
 * with `color-scheme: light dark` on it measures luminance 0 in light and 255 in dark: the tab strip's own
 * theme now decides the ink, and it is the browser's `canvastext` doing it rather than a colour invented
 * here. The measurement is ~/.loom/sessions/.../iconrig4 (see the report with this change).
 *
 * NOTHING ELSE IS TOUCHED, and that is asserted rather than trusted: `tests/brand_icon_test.ts` compares the
 * viewBox, both path `d` values and both stroke widths against the authored file, so a re-copy that changed
 * the drawing fails there instead of shipping. Stroke width is the ONE thing a future 16px measurement is
 * allowed to tune, and it has to say so where it does it.
 */
const DRESS: Array<[string, string]> = [
  ['style="color:var(--loombot-icon-fg,#141414)"', 'style="color-scheme: light dark"'],
];

/**
 * The mark as loomd serves and paints it: the author's bytes with that one attribute replaced. A function
 * rather than a second literal, so the drawing exists in one form in this repository and in memory, and a
 * THROW rather than a silent skip if the authored attribute is not there any more - a re-copy that spelled
 * it differently would otherwise ship the fallback and nobody would see it until a dark tab strip did.
 */
export function markSvg(): string {
  let out = LOOMBOT_SVG;
  for (const [from, to] of DRESS) {
    if (!out.includes(from)) {
      throw new Error(
        "brand_icon: the mark does not carry " + JSON.stringify(from) +
          " any more - re-copy loom-hq's file, and say here what changed",
      );
    }
    out = out.replace(from, to);
  }
  return out;
}
/**
 * THE TWO LINES EVERY PAGE'S HEAD CARRIES, and they are one string rather than four copies for a reason that
 * has already bitten this repository once: there are FOUR heads (the session page, the home page, the settings
 * page and the door's pairing page), and a page that forgot them would still work - the browser asks for
 * /favicon.ico on its own, and loomd answers that - so the miss would be INVISIBLE rather than loud.
 * `tests/brand_icon_test.ts` asserts all four carry this, which is what makes a fifth page think about it.
 *
 * `type="image/svg+xml"`: the file is an SVG, and saying so is what stops a browser treating it as something
 * it might have to sniff. `apple-touch-icon` names a PNG because iOS does not read an SVG for a home-screen
 * icon at all - `tools/icon_build.ts` says how that PNG is made.
 */
export const ICON_LINKS = '<link rel="icon" href="' + ICON_SVG_PATH + '" type="image/svg+xml">\n' +
  '<link rel="apple-touch-icon" href="' + APPLE_TOUCH_PATH + '">';

/**
 * The brand in the top row of every page: the mark, then the product's own name. ONE string, because the
 * three pages that carry a top row say the same thing in it.
 *
 * THE MARK IS WRAPPED `aria-hidden`: the word beside it is the name, the drawing would say the same thing
 * twice, and the file's own `<title>` names the DRAFT - design history rather than something to read out.
 */
export function brandMark(): string {
  return '<span id="brand"><span aria-hidden="true">' + markSvg() + "</span>loom</span>";
}

/** What `tools/icon_build.ts` writes and this file reads. */
export interface IconPngs {
  /** The SHA-256 of `markSvg()` when the rasters were rendered: what the staleness test compares. */
  source: string;
  /** Who rasterised them - the browser and its version. A raster is a browser's opinion, and this names it. */
  generator: string;
  /** 180x180 PNG, base64: the `apple-touch-icon`. */
  apple_touch_180: string;
  /** 16 and 32 in one `.ico`, base64: the file a browser asks for when a page names no icon. */
  favicon_ico: string;
}

const ARTIFACT = ICON_PNGS as IconPngs;

/** base64 to bytes. `atob` is in Deno and in every browser; the served files below are the only caller. */
function bytes(base64: string): Uint8Array {
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
}

/** One served file: its bytes and what they are called. */
interface ServedIcon {
  type: string;
  /** Text or bytes; the same cast `routes.ts` makes where it hands a snapshot body to a `Response`. */
  body: string | Uint8Array;
}

/**
 * The three files, decoded on the FIRST request rather than at import. A daemon that will not start because a
 * generated artifact is corrupt is a worse failure than an icon route that answers 500 - and this IS generated
 * data, checked by a test and needed by nobody until somebody asks for an icon.
 */
let served: Map<string, ServedIcon> | null = null;

function servedIcons(): Map<string, ServedIcon> {
  if (served === null) {
    const files: Array<[string, ServedIcon]> = [
      [ICON_SVG_PATH, { type: "image/svg+xml; charset=utf-8", body: markSvg() }],
      [APPLE_TOUCH_PATH, { type: "image/png", body: bytes(ARTIFACT.apple_touch_180) }],
      [FAVICON_PATH, { type: "image/x-icon", body: bytes(ARTIFACT.favicon_ico) }],
    ];
    served = new Map<string, ServedIcon>(files);
  }
  return served;
}

/**
 * THE ANSWER FOR `GET /icon.svg`, `/apple-touch-icon.png` AND `/favicon.ico`, or null when the path is
 * none of them. `routes.ts` asks this ABOVE the cookie guard, and the argument is there rather than here:
 * every browser asks for a page's icon on its own, the pairing page is a page, and an icon is not a secret.
 *
 * THE SAME BYTES FOR EVERY CALLER, cookie or none, and no `vary`: there is nothing per-request in them, which
 * is what makes `public` the honest cache directive - a phone on the far side of the relay pays for one
 * request a day rather than one per navigation.
 *
 * A DAY, NOT `immutable`: these URLs are the same across upgrades, so a longer window would leave a changed
 * mark on a tab for as long as it lasted. The pages' own script and style are hash-named files
 * (`page_assets.ts`) and can say `immutable`; a URL that cannot carry a hash has to make the other trade.
 */
export function iconResponse(path: string): Response | null {
  const file = servedIcons().get(path);
  if (file === undefined) return null;
  return new Response(file.body as BodyInit, {
    headers: {
      "content-type": file.type,
      "cache-control": "public, max-age=86400",
      "x-content-type-options": "nosniff",
    },
  });
}

// THE ART, LAST: a file like this one is a template literal away from being unparseable, and a stray backtick
// ends the string and makes everything after it dead (`home_page.ts` and `settings_page.ts` keep their big
// literal last for the same reason). Copy loom-hq's file byte for byte; `tools/icon_build.ts` and
// `tests/brand_icon_test.ts` are what tell you whether you did.
export const LOOMBOT_SVG = String
  .raw`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" style="color:var(--loombot-icon-fg,#141414)" role="img" aria-labelledby="ttl">
  <title id="ttl">loombot icon draft 3: a thread goes in, a caret comes out</title>
  <!-- CODE IS ACTION: a thread coming in from the left, and the thing that comes out the other
       side is a caret - the glyph a person reads as "this is where it happens next". The point
       of the draft is that the input is thread, not an arrow. -->
  <path d="M18 64C28 44 40 84 52 64" stroke-width="10"/>
  <path d="M62 34L106 64L62 94" stroke-width="14"/>
</svg>`;
