/**
 * landing/build.ts -- freeze the loombot home page into a deployable static site.
 *
 * WHAT THIS IS FOR. The home page is a loom app: loom-hq/apps/loombot-homepage/, with its own agent
 * ("homepage") that owns its CONTENT, and loomd serving those bytes at
 * /a/<ws>/app/loombot-homepage@homepage/. A deployed static site is a SECOND copy of those bytes, so
 * the two drift the moment the agent edits a word -- running this script is the only supported way to
 * bring the deployed site back in step. Do not hand-copy files into dist/.
 *
 * WHAT IT DOES NOT DO. It does not touch the app, and it does not rewrite a word of the page. Every
 * byte in dist/ is either copied VERBATIM from the app's own directory, is loomd's own stylesheet
 * (see below), or is one of the few things this script GENERATES (the two icons, and at most one
 * added link) -- and the audit asserts all of it by hash, so a snapshot that changed anything else
 * FAILS instead of shipping. Page content is the homepage agent's business.
 *
 * WHY theme.css IS PART OF THE SNAPSHOT. The page's head carries
 *     <link rel="stylesheet" href="/theme.css">
 * which is loomd's palette: a route on the DAEMON (loomd/theme.ts, one source of truth), not a file in
 * the app. On Cloudflare Pages there is no daemon, so that link would 404 and the page would fall back
 * to its own bare colours. Freezing the stylesheet to the ROOT of the deploy is what keeps the site
 * looking like the app -- and it is why that link needs no edit at all: the page already asks for
 * for /theme.css by exactly that path.
 *
 * THEME PROVENANCE. Preferred source is the RUNNING daemon's own /theme.css, because that is what the
 * app is being rendered against right now. If the daemon is not up (or --offline), it falls back to
 * loomd/theme.ts in THIS repo. When both are available and disagree, it says so loudly, keeps the live
 * bytes, and records both hashes in PROVENANCE.json rather than silently picking one.
 *
 * THE TWO ICONS, AND WHY THEY ARE AT THE ROOT OF THE DEPLOY. /favicon.ico and
 * /apple-touch-icon.png are asked for by paths nobody wrote down in the page: a crawler building a
 * link preview guesses /favicon.ico, and iOS reads /apple-touch-icon.png when a page is added to
 * the home screen. On Pages an unknown path is not a 404 -- the project's own index.html is served
 * for it (25280 bytes of text/html, measured 2026-10-10), so both guesses used to come back as a
 * WEB PAGE and the icon quietly did not exist. The mark is the app's OWN icons/loombot.svg -- the
 * file the page names in <link rel=icon> -- rasterized here by real headless Chrome; this script
 * never draws a second copy of it. The one thing it chooses (the INK) is written into
 * PROVENANCE.json so a reader can disagree with it on the facts; the TILE is nothing, and that is not
 * a preference somebody could argue with -- a raster with a background is a white square in a tab.
 *
 * A PAGE THAT NAMES NO APPLE-TOUCH-ICON GETS ONE LINE ADDED. That page in dist is then the app's
 * own bytes with the link inserted and nothing else: every other byte in dist is still a verbatim
 * copy, and the audit proves the insertion by taking exactly that line back out and getting the
 * app's bytes again. A page that names one of its own -- both of the app's pages do today -- is
 * copied untouched.
 *
 * USAGE (from the repo root, or anywhere -- paths are resolved against this file)
 *   deno run -A landing/build.ts                    regenerate landing/dist + landing/PROVENANCE.json
 *   deno run -A landing/build.ts --check            exit 1 if landing/dist is not what this would write
 *   deno run -A landing/build.ts --app DIR          a different app directory
 *   deno run -A landing/build.ts --offline          never call the daemon; take the theme from the repo
 *   CHROME=/path/to/chrome                          the browser that rasterizes the two icons
 *
 * EXIT CODES  0 = dist is exactly what the app renders; 1 = audit failed or drift found (--check)
 */

import {
  icoFrames,
  opaqueRing,
  pixelAt,
  pixelsBelowAlpha,
  pngHeader,
  pngPixels,
  ringPixels,
} from "./png.ts";

const HERE = new URL(".", import.meta.url);

// The app whose rendered bytes this site is a snapshot of. Overridable, because a different machine
// keeps it somewhere else -- but never auto-discovered: a snapshot must name its source out loud.
// Read out of THIS machine's HOME, not the author's: this file is published, and a literal
// /Users/<someone> in it names one person's machine (`LOOMBOT_HOMEPAGE_APP` and `--app` override).
const HOME = Deno.env.get("HOME") ?? "";
const DEFAULT_APP = HOME + "/Workspace/loombot-ai/loom-hq/apps/loombot-homepage";

/** A path under the READER's home, written as ~/...: PROVENANCE.json is committed, and published. */
function shortHome(p: string): string {
  if (HOME === "" || (p !== HOME && !p.startsWith(HOME + "/"))) return p;
  return "~" + p.slice(HOME.length);
}
const THEME_URL_DEFAULT = "http://127.0.0.1:7777/theme.css"; // loomd answers this above its cookie gate

// ---- the two root icons -------------------------------------------------------------------------
// WHAT THEY ARE. The mark is the app's own icons/loombot.svg, rasterized. The one thing chosen here
// is the INK, and it is recorded in PROVENANCE.json. THERE IS NO TILE.
//
// THE INK. The SVG strokes `currentColor`, which means nothing in a PNG, so the raster has to name
// a colour. #141414 is the value the icon's own style attribute falls back to
// (`color:var(--loombot-icon-fg,#141414)`) -- the colour it is drawn in on the page -- so the icon
// is baked as drawn rather than restyled. A raster that finds no `currentColor` FAILS instead of
// recording an ink it did not use.
//
// THERE IS NO TILE, AND THAT IS THE CHANGE OF 2026-10-15. These two files used to be painted
// #ffffff, on the argument that iOS composites a TRANSPARENT apple-touch-icon onto black and a dark
// mark on black is unreadable. What the argument missed is that the tile is not private to iOS: the
// same bytes are what a browser falls back to when a page names NO icon, so the tab showed THE MARK
// ON A WHITE SQUARE beside a tab that showed it on nothing (Xiaohu's screenshot, 2026-10-15; and
// apps/loom-account/src/views.ts had already written the same diagnosis into its own head). ONE ICON,
// EVERYWHERE, WITH NO BACKGROUND is the rule; a mark is drawn on whatever is behind it. The cost is
// accepted with eyes open and named in PROVENANCE.json: iOS composites a transparent
// apple-touch-icon onto black. tests/loombot_icon_surfaces_test.ts is what holds this.
const ICON_INK = "#141414";

// The two paths, at the ROOT of the deploy. Their NAMES are not ours to pick: they are what the
// browser and the crawler ask for, which is why they are literals here and root-absolute in the
// page's link.
const APPLE_TOUCH_ICON = "apple-touch-icon.png";
const APPLE_TOUCH_SIZE = 180;
const APPLE_TOUCH_LINK = '<link rel="apple-touch-icon" href="/' + APPLE_TOUCH_ICON + '" />';
const FAVICON = "favicon.ico";
const FAVICON_SIZES = [16, 32]; // the two a tab or a crawler asks for; both are PNG frames in the ICO

// ---- THE TILE, AND WHICH OUTPUT IT IS ALLOWED TO REACH (owner, 2026-10-16) ----------------------
//
// WHY IT EXISTS AT ALL. An apple-touch-icon is NOT a favicon. iOS does not honour its transparency: it
// composites the icon onto a ground of its own, so a transparent one does not read as a choice, it reads
// as a mistake - and the home screen is the one surface where the mark is alone, with nothing to sit on.
//
// WHY IT MUST NOT REACH THE OTHER TWO. /favicon.ico is what a browser falls back to when a page names no
// icon, and it is served to every icon-less page on the origin. A tile on THOSE bytes is the white square
// in a tab bar that this change exists to end (Xiaohu, 2026-10-15) - so the tile is not "the same choice,"
// "for consistency": on the favicon it is the bug itself. Two outputs, two rules, and the audit holds each
// one to its own: `ring == 0` for the favicon frames, `ring == ringPixels(...)` and nothing see-through for
// the apple-touch-icon. A raster that satisfies the WRONG rule fails by name.
//
// WHAT COLOUR, AND WHY WHITE. iOS does not tint an app icon and does not answer `prefers-color-scheme`
// with one: the tile is the ground the mark is DRAWN ON, on a home screen that may be light or dark and
// that the icon cannot see. The mark is dark ink (#141414), so a dark ground would make it disappear on a
// dark wallpaper - which is the failure a tile exists to prevent. White is also the ground the page itself
// paints when nothing supplies one (`background: var(--bg, Canvas)`), and it is what the withdrawn
// apple-touch-icon used. The DELETED tile was wrong for where it was, not for what it was.
const ICON_TILE = "#ffffff";

// The browser that draws the rasters. Overridable: the default below is one platform's path.
const CHROME = Deno.env.get("CHROME") ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

type Args = { app: string; out: string; themeUrl: string; offline: boolean; check: boolean };

function parseArgs(argv: string[]): Args {
  const a: Args = {
    app: Deno.env.get("LOOMBOT_HOMEPAGE_APP") ?? DEFAULT_APP,
    out: new URL("dist", HERE).pathname,
    themeUrl: THEME_URL_DEFAULT,
    offline: false,
    check: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const f = argv[i];
    if (f === "--app") a.app = argv[++i];
    else if (f === "--out") a.out = argv[++i];
    else if (f === "--theme-url") a.themeUrl = argv[++i];
    else if (f === "--offline") a.offline = true;
    else if (f === "--check") a.check = true;
    else if (f === "-h" || f === "--help") {
      console.log(Deno.readTextFileSync(new URL("build.ts", HERE)).split("*/")[0]);
      Deno.exit(0);
    } else throw new Error("unknown argument: " + f);
  }
  a.app = a.app.replace(/\/$/, "");
  a.out = a.out.replace(/\/$/, "");
  return a;
}

const enc = new TextEncoder();
async function sha256(bytes: Uint8Array): Promise<string> {
  // `new Uint8Array(bytes)` IS FOR THE TYPE, NOT THE VALUE: `digest` wants BufferSource, and what
  // `Deno.readFile` hands back is a `Uint8Array<ArrayBufferLike>`, which is not one. Same line
  // tools/package.ts and tools/viewer_page_probe.ts take.
  const d = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
const short = (h: string) => h.slice(0, 16);

/** Every asset the page NAMES in its own HTML, as a path relative to the page. Anchors (#x) and full
 * URLs are not files and are listed separately: a snapshot is only as good as this list, so the script
 * derives it from the page's bytes rather than from a hand-written manifest that can fall behind. */
function assetRefs(html: string): { files: string[]; root: string[]; skipped: string[] } {
  const files = new Set<string>();
  const skipped = new Set<string>();
  const root = new Set<string>();
  for (const m of html.matchAll(/(?:href|src)="([^"]*)"/g)) {
    const v = m[1];
    if (v === "" || v.startsWith("#") || v.startsWith("//") || /^[a-z][a-z0-9+.-]*:/i.test(v)) {
      skipped.add(v);
    } // ROOT-ABSOLUTE is a route on the HOST, never a file in the app directory. Today there are
    // two: /theme.css, loomd's palette, which this script freezes to the ROOT of the deploy (step 2)
    // rather than copying it out of the app -- and /apple-touch-icon.png, which this script puts in
    // the page itself (step 1) and writes beside it (step 2b). Note that /favicon.ico is NOT here:
    // the page never names it, which is exactly why a crawler that guesses it must still find it.
    else if (v.startsWith("/")) root.add(v.slice(1));
    else files.add(v);
  }
  return { files: [...files].sort(), root: [...root].sort(), skipped: [...skipped].sort() };
}

/** The SVG the page names as its own icon: the mark the two root icons are rasterized from. Read
 * out of the page rather than written down here, so a page that changes its mark is followed -- and
 * a page that names none fails the build instead of shipping icons of something else. */
function iconRef(html: string): string {
  // THE PLAIN ONE, AND IT SKIPS THE SCHEME-SCOPED PAIR (owner, 2026-10-16). Those two are DERIVED from
  // this mark and carry a FIXED ink; rasterizing one of them would bake that ink into /favicon.ico,
  // which is what a browser falls back to under BOTH schemes - so the one output that has to stay
  // ink-neutral would be the one that lost its choice. A page that declares only the pair has no plain
  // icon, and this refuses by name rather than rasterizing a variant nobody asked for.
  const m = html.match(/<link[^>]*rel="icon"(?![^>]*media=)[^>]*href="([^"]+)"/);
  if (!m) {
    throw new Error(
      'the page names no PLAIN <link rel="icon"> (a scheme-scoped one is not enough - a page that ' +
        "declares only a dark icon has NO icon on a light strip), so there is no mark to rasterize " +
        "into /" + FAVICON + " and /" + APPLE_TOUCH_ICON,
    );
  }
  return m[1];
}

/** dist/index.html = the app's own bytes with ONE line inserted, and that line returned so the audit
 * can prove the insertion by taking exactly it back out again.
 *
 * WHY THIS SCRIPT EDITS THE PAGE AT ALL. Everything else in dist is a verbatim copy, and the audit
 * still asserts that. This link cannot be one: it is the one thing the DEPLOYED page needs that the
 * app page does not, because the app ships no icon files of its own for that path. If the app ever
 * names an apple-touch-icon itself, this inserts nothing and the snapshot goes back to being
 * byte-identical to the app -- which is why the insertion is keyed on the app's own bytes rather
 * than on a flag. */
function withAppleTouchIcon(html: string): { html: string; inserted: string } {
  if (html.includes('rel="apple-touch-icon"')) return { html, inserted: "" };
  const anchor = html.match(/^[ \t]*<link[^>]*rel="icon"[^>]*>[ \t]*$/m);
  if (!anchor) {
    throw new Error(
      'the page\'s <link rel="icon"> is not on a line of its own, so the apple-touch-icon link ' +
        "cannot be put beside it: tell build.ts where this page wants that line",
    );
  }
  const end = html.indexOf(anchor[0]) + anchor[0].length;
  const eol = html.slice(end, end + 2) === "\r\n" ? "\r\n" : "\n";
  const indent = (anchor[0].match(/^[ \t]*/) ?? [""])[0];
  const inserted = eol + indent + APPLE_TOUCH_LINK;
  return { html: html.slice(0, end) + inserted + html.slice(end), inserted };
}

/** The page Chrome is asked to draw: the SVG inline at exactly `size` px on `tile` - a colour, or
 * NOTHING at all when it is null - and nothing else: no script, no font, no stylesheet, nothing to
 * fetch. Inline rather than an <img> so what gets drawn is exactly the app's own bytes, with no origin
 * and no second copy to keep. THE GROUND IS THE ONE PARAMETER THIS FUNCTION HAS because that is the one
 * thing the two outputs disagree about; see ICON_TILE for which gets what and why. */
function iconPage(svg: string, size: number, tile: string | null): string {
  const sized = svg.replace('width="128"', 'width="' + size + '"')
    .replace('height="128"', 'height="' + size + '"');
  return [
    '<!DOCTYPE html><html><head><meta charset="utf-8"><title>loombot icon ' + size + "</title>",
    "<style>html,body{margin:0;padding:0;width:" + size + "px;height:" + size +
    "px;overflow:hidden;background:" + (tile === null ? "transparent" : tile) + "}",
    "svg{display:block;width:" + size + "px;height:" + size + "px}</style>",
    "</head><body>" + sized + "</body></html>",
  ].join("");
}

/** The page's SVG with the ink BAKED IN: `currentColor` and the fallback variable both become
 * ICON_INK, so the raster never depends on a CSS variable reaching an SVG inside a PNG. */
function inked(svg: string): string {
  if (!svg.includes("currentColor")) {
    throw new Error(
      "the page's icon no longer draws with currentColor, so this build cannot say what ink it " +
        "baked into the PNG: give ICON_INK the icon's real colour, or draw the icon literally",
    );
  }
  return svg.replace(/currentColor/g, ICON_INK).replace(
    /var\(--loombot-icon-fg,\s*#141414\)/,
    ICON_INK,
  );
}

/** An ICO container around PNG frames: a 6-byte header, one 16-byte entry per frame, then the
 * images. Written here rather than shelled out to an image tool -- the container is 22 bytes of
 * bookkeeping over bytes that already exist, and a tool would be a second thing to install on the
 * machine that builds this. Every browser that guesses /favicon.ico today accepts a PNG frame, and
 * 32 bits per pixel is what each entry says, matching the RGBA-less PNG beside it. */
function icoContainer(frames: { size: number; png: Uint8Array }[]): Uint8Array {
  const HEAD = 6, ENTRY = 16;
  let offset = HEAD + ENTRY * frames.length;
  const out = new Uint8Array(offset + frames.reduce((n, f) => n + f.png.length, 0));
  const view = new DataView(out.buffer);
  view.setUint16(0, 0, true); // reserved
  view.setUint16(2, 1, true); // 1 = icon (2 would be a cursor)
  view.setUint16(4, frames.length, true);
  frames.forEach((f, i) => {
    const p = HEAD + ENTRY * i;
    out[p] = f.size === 256 ? 0 : f.size; // 0 means 256 in this one byte
    out[p + 1] = f.size === 256 ? 0 : f.size;
    out[p + 2] = 0; // palette colours: none
    out[p + 3] = 0; // reserved
    view.setUint16(p + 4, 1, true); // colour planes
    view.setUint16(p + 6, 32, true); // bits per pixel
    view.setUint32(p + 8, f.png.length, true);
    view.setUint32(p + 12, offset, true);
    out.set(f.png, offset);
    offset += f.png.length;
  });
  return out;
}

/* icoFrames lives in ./png.ts, and reads the FRAMES BACK rather than trusting the writer - the same
 * rule the audit applies to everything else in dist. */

/* pngHeader lives in ./png.ts, with the decoder the two ring checks below need: a header says the
 * file HAS an alpha channel, and only the pixels say whether any of them is used. */

async function exists(p: string): Promise<boolean> {
  try {
    await Deno.stat(p);
    return true;
  } catch {
    return false;
  }
}

/** The app's own bytes for one asset, read from disk (loomd serves what the app hands it, so the app's
 * directory is the source of truth; loomd never re-reads it). */
async function readAsset(appDir: string, rel: string): Promise<Uint8Array> {
  const p = appDir + "/" + rel;
  if (!(await exists(p))) {
    throw new Error(
      "the page names " + rel + " but the app has no such file (" + p + "). " +
        "Refusing to ship a page with a dead asset.",
    );
  }
  return await Deno.readFile(p);
}

/** loomd's stylesheet as this repo defines it -- the fallback when no daemon is up. */
async function repoTheme(): Promise<{ css: string; where: string }> {
  const url = new URL("../loomd/theme.ts", import.meta.url).href;
  const mod = await import(url);
  if (typeof mod.THEME_CSS !== "string") {
    throw new Error("loomd/theme.ts no longer exports THEME_CSS");
  }
  return { css: mod.THEME_CSS, where: url };
}

async function liveTheme(themeUrl: string): Promise<string | null> {
  try {
    const r = await fetch(themeUrl, { signal: AbortSignal.timeout(4000) });
    if (!r.ok) return null;
    return await r.text();
  } catch {
    return null;
  }
}

/** Rasterize the mark at every size with a REAL browser, and hand back size -> PNG bytes.
 *
 * WHY A BROWSER AT ALL. The mark is an SVG with round caps and joins; turning that into pixels
 * without a browser means an image library this repo does not have, and a hand-written rasterizer
 * would be a SECOND drawing of the logo that can silently disagree with the first. Chrome is
 * already the browser this app is screenshotted with (apps/loombot-homepage/tools/shot.ts) and the
 * recipe below is that file's: --remote-debugging-port=0, poll the DevToolsActivePort it writes,
 * then drive the page over CDP. `--headless --screenshot` is NOT used: on this machine that command
 * wedges (measured 2026-10-11: 90 seconds, no file), and CDP is why the screenshot tool works.
 *
 * DETERMINISM, MEASURED. Two consecutive builds produced byte-identical PNGs (Chrome writes no
 * timestamp chunk), which is what makes this safe to have in a build whose output is hashed into
 * PROVENANCE.json. The raster is still the ONE artifact in dist that is not a copy of something, so
 * the engine's version is recorded there: a different Chrome is the one thing that could move these
 * bytes, and `--check` is what would then say so.
 */
async function rasterize(
  svg: string,
  requests: readonly { readonly size: number; readonly tile: string | null }[],
): Promise<Map<number, Uint8Array>> {
  const mark = inked(svg);
  const widest = Math.max(...requests.map((r) => r.size));
  let stopServer: (() => Promise<void>) | undefined;
  let port = 0;
  const listening = new Promise<void>((resolve) => {
    const serving = Deno.serve(
      {
        hostname: "127.0.0.1",
        port: 0,
        onListen: (a) => {
          port = a.port;
          resolve();
        },
      },
      (req) => {
        const url = new URL(req.url);
        const size = Number(url.searchParams.get("size"));
        const want = requests.find((r) => r.size === size);
        if (url.pathname !== "/" || want === undefined) {
          return new Response("not here", { status: 404 });
        }
        return new Response(iconPage(mark, size, want.tile), {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      },
    );
    stopServer = () => serving.shutdown();
  });
  const profile = await Deno.makeTempDir({ prefix: "loombot-icons-" });
  const chrome = new Deno.Command(CHROME, {
    args: [
      "--headless=new",
      "--remote-debugging-port=0",
      "--user-data-dir=" + profile,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-gpu",
      "--disable-extensions",
      "--hide-scrollbars",
      "--window-size=" + widest + "," + widest,
      "about:blank",
    ],
    stdout: "null",
    stderr: "null",
  }).spawn();
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  try {
    await listening;
    const devPort = await devToolsPort(profile);
    const targets = await (await fetch("http://127.0.0.1:" + devPort + "/json/list")).json();
    const target = targets.find((t: { type: string }) => t.type === "page");
    if (!target) throw new Error("headless Chrome opened no page target to drive");
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((open) => (ws.onopen = open));
    let seq = 0;
    // ONE CDP CALL: the promise resolves with the reply's `result`, or rejects with its error. The
    // reply is typed rather than `any`, so every field this driver reads is named where it is read.
    type CdpReply = { id?: number; error?: unknown; result?: unknown };
    const waiting = new Map<number, (m: CdpReply) => void>();
    ws.onmessage = (e: MessageEvent) => {
      const m = JSON.parse(e.data as string) as CdpReply;
      if (m.id === undefined) return; // an event, not a reply to one of ours
      const fn = waiting.get(m.id);
      if (fn) {
        waiting.delete(m.id);
        fn(m);
      }
    };
    const cdp = <T>(method: string, params: Record<string, unknown> = {}): Promise<T> => {
      const id = ++seq;
      return new Promise<T>((resolve, reject) => {
        waiting.set(
          id,
          (m) =>
            m.error
              ? reject(new Error(method + ": " + JSON.stringify(m.error)))
              : resolve(m.result as T),
        );
        ws.send(JSON.stringify({ id, method, params }));
      });
    };
    await cdp("Page.enable");
    await cdp("Runtime.enable");
    // THE PAGE HAS NOTHING BEHIND IT, and Chrome paints white unless it is told not to. Without this
    // the capture comes back RGBA with every alpha byte at 255 - a white square that HAS an alpha
    // channel, which is the shape of failure a colour-type check on its own cannot see.
    await cdp("Emulation.setDefaultBackgroundColorOverride", { color: { r: 0, g: 0, b: 0, a: 0 } });
    const pngs = new Map<number, Uint8Array>();
    for (const { size, tile } of requests) {
      // THE VIEWPORT IS THE ICON: an emulated viewport of exactly size x size at scale 1, so the
      // PNG that comes back already has the size the file has to be. Nothing is cropped afterwards.
      await cdp("Emulation.setDeviceMetricsOverride", {
        width: size,
        height: size,
        deviceScaleFactor: 1,
        mobile: false,
        screenWidth: size,
        screenHeight: size,
      });
      await cdp("Page.navigate", { url: "http://127.0.0.1:" + port + "/?size=" + size });
      let state = "";
      for (let i = 0; i < 100 && state !== "complete"; i++) {
        await sleep(50);
        state = (await cdp<{ result: { value: string } }>("Runtime.evaluate", {
          expression: "document.readyState",
          returnByValue: true,
        })).result.value;
      }
      if (state !== "complete") {
        throw new Error("Chrome never finished drawing the " + size + "px icon");
      }
      const shot = await cdp<{ data: string }>("Page.captureScreenshot", {
        format: "png",
        captureBeyondViewport: true,
        clip: { x: 0, y: 0, width: size, height: size, scale: 1 },
      });
      const png = Uint8Array.from(atob(shot.data), (c) => c.charCodeAt(0));
      const head = pngHeader(png);
      if (head.size !== size + "x" + size) {
        throw new Error("Chrome drew a " + head.size + " PNG for a " + size + "px icon");
      }
      // TWO OUTPUTS, TWO RULES, AND EACH FAILS BY NAME. That is the whole of the owner's decision of
      // 2026-10-16: the favicon frames may NOT have a background, and the apple-touch-icon must have
      // NOTHING ELSE. The same measurement decides both - the outer ring - read in opposite directions.
      const pixels = await pngPixels(png);
      if (tile === null) {
        if (head.colorType !== 6) {
          throw new Error(
            "the " + size + "px raster is PNG colour type " + head.colorType + ", not 6 (RGBA): /" +
              FAVICON + " is the fallback every icon-less page gets, and a raster with no alpha " +
              "channel cannot be background-less",
          );
        }
        const ring = opaqueRing(pixels);
        if (ring !== 0) {
          throw new Error(
            "RULE 1 - THE FAVICON: the " + size + "px frame has " + ring +
              " opaque pixels on its " +
              "outer ring, so it is sitting on a background. A tile on /" + FAVICON +
              " is the white " +
              "square in a tab bar; the tile belongs on /" + APPLE_TOUCH_ICON +
              " and nowhere else. " +
              "A transparent page needs Emulation.setDefaultBackgroundColorOverride",
          );
        }
      } else {
        const seeThrough = pixelsBelowAlpha(pixels, 255);
        if (seeThrough !== 0) {
          throw new Error(
            "the " + size + "px apple-touch-icon has " + seeThrough +
              " pixels that are not fully " +
              "opaque: iOS does not honour this file's transparency, so nothing may show through it",
          );
        }
        const ring = opaqueRing(pixels);
        if (ring !== ringPixels(size, size)) {
          throw new Error(
            "RULE 2 - THE APPLE-TOUCH-ICON: " + ring + " of " + ringPixels(size, size) + " ring " +
              "pixels are painted, so the tile (" + tile + ") does not cover the whole square",
          );
        }
        if (pixelAt(pixels, 0, 0) !== tile.toLowerCase()) {
          throw new Error(
            "the " + size + "px apple-touch-icon's top-left pixel is " + pixelAt(pixels, 0, 0) +
              " and not the tile " + tile,
          );
        }
      }
      pngs.set(size, png);
    }
    return pngs;
  } finally {
    try {
      chrome.kill("SIGKILL");
    } catch { /* already gone */ }
    try {
      await stopServer?.();
    } catch { /* best effort */ }
    try {
      await Deno.remove(profile, { recursive: true });
    } catch { /* best effort */ }
  }
}

/** Chrome's DevTools port, out of the file it writes into its own profile directory. */
async function devToolsPort(profile: string): Promise<string> {
  const file = profile + "/DevToolsActivePort";
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    try {
      const port = Deno.readTextFileSync(file).split("\n")[0].trim();
      if (port) return port;
    } catch { /* it has not written it yet */ }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(
    "headless Chrome never wrote DevToolsActivePort in 30s: is " + CHROME +
      " the browser this machine has? (CHROME=/path/to/chrome overrides)",
  );
}

/** The browser that drew the rasters, as the version string it reports. Recorded in PROVENANCE.json
 * because the PNGs are the one artifact in dist that is not a copy of something. */
async function chromeVersion(): Promise<string> {
  try {
    const out = await new Deno.Command(CHROME, {
      args: ["--version"],
      stdout: "piped",
      stderr: "null",
    })
      .output();
    return new TextDecoder().decode(out.stdout).trim() || "unknown";
  } catch {
    return "unknown (could not run " + CHROME + " --version)";
  }
}

async function main() {
  const args = parseArgs(Deno.args);

  if (!(await exists(args.app + "/index.html"))) {
    throw new Error(
      "no index.html in the app directory " + args.app + " (--app to point elsewhere)",
    );
  }

  // ---- 1. the page's own bytes, and the assets it names -------------------------------------------
  // ONE OR TWO PAGES. `zh.html` is the same page in Chinese and is OPTIONAL: a site is single-page
  // until the app has one. Both are shipped VERBATIM (the audit asserts each by hash), and the assets
  // are the UNION of what the two name -- so an asset only one of them asks for still resolves here.
  const PAGES = ["index.html", "zh.html"];
  const appPages = new Map<string, Uint8Array>(); // the app's own bytes, per page
  const pages = new Map<string, Uint8Array>(); // what dist holds: those bytes + at most one line
  const inserts = new Map<string, string>(); // the line added to that page, "" when none was
  for (const p of PAGES) {
    if (!(await exists(args.app + "/" + p))) continue;
    const raw = await readAsset(args.app, p);
    appPages.set(p, raw);
    // THE ONE EDIT THIS SNAPSHOT MAKES TO A PAGE, and the only byte in dist that is not a copy: the
    // apple-touch-icon link the DEPLOYED page needs where the app's own page names none. The line is
    // kept, so the audit can take exactly it back out and get the app's bytes again.
    const edited = withAppleTouchIcon(new TextDecoder().decode(raw));
    pages.set(p, enc.encode(edited.html));
    inserts.set(p, edited.inserted);
  }
  const indexBytes = pages.get("index.html")!;
  // The hash of the APP's own index.html -- what main's `pageHash` was the hash of. dist may carry
  // one line more than this, and `distHash` (step 6) is the hash of what dist is actually written
  // with, so the two sit side by side in PROVENANCE.json.
  const appHash = await sha256(appPages.get("index.html")!);
  // The pages this build had to add a line to (empty while the app names its own apple-touch-icon).
  const pageEdits = [...inserts].filter(([, line]) => line !== "");
  const refs = new Set<string>();
  const rootRefs = new Set<string>();
  const skipped = new Set<string>();
  for (const bytes of pages.values()) {
    const r = assetRefs(new TextDecoder().decode(bytes));
    for (const f of r.files) refs.add(f);
    for (const f of r.root) rootRefs.add(f);
    for (const f of r.skipped) skipped.add(f);
  }

  // Whatever the page asks for by an absolute path must be answered at the ROOT of the origin, and
  // the two ways that can happen are named separately rather than pooled, because they are two
  // different promises:
  //   - PROVIDED_AT_ROOT -- THIS SCRIPT writes a file at that path. theme.css (frozen from the
  //     daemon's own stylesheet), and the two icons it generates (step 3): the inserted link asks
  //     for /apple-touch-icon.png by absolute path, and a crawler guesses /favicon.ico.
  //   - HOST_ROUTES -- a PAGE the app links on its own origin that this snapshot cannot serve,
  //     because its content belongs to another app. /account is the account half: the page rendered
  //     as an app gets it from loomd, and the deployed origin routes it (loom-hq, 2026-10-12: "one
  //     stylesheet for the two pages on loombot.ai, /account for the account's half"). Nothing here
  //     is written by this script, so the entry is the APP's claim written down where a reader can
  //     check it -- measured 2026-10-14: the deployed origin answers /account with 200 text/html
  //     (the site's own fallback page), not a 404. A root-absolute reference in NEITHER set still
  //     fails the build before anything is written, which is what keeping them apart is for.
  const PROVIDED_AT_ROOT = new Set(["theme.css", FAVICON, APPLE_TOUCH_ICON]);
  const HOST_ROUTES = new Set(["account"]);
  for (const rel of rootRefs) {
    if (!PROVIDED_AT_ROOT.has(rel) && !HOST_ROUTES.has(rel)) {
      throw new Error(
        "the page asks the host for /" + rel + ", and this snapshot does not provide it -- " +
          "on Pages that link would 404. Teach build.ts about it: a file it WRITES goes in " +
          "PROVIDED_AT_ROOT, a route of the origin goes in HOST_ROUTES -- or the page must name " +
          "it relatively.",
      );
    }
  }

  const assets = new Map<string, Uint8Array>();
  for (const rel of refs) assets.set(rel, await readAsset(args.app, rel));

  // ---- 2. the theme, from the daemon if it is up, else from this repo ----------------------------
  const live = args.offline ? null : await liveTheme(args.themeUrl);
  const repo = await repoTheme();
  const repoHash = await sha256(enc.encode(repo.css));
  let themeCss: string;
  let themeSource: string;
  let themeHash: string;
  let themeNote: string;
  if (live !== null) {
    themeCss = live;
    themeHash = await sha256(enc.encode(live));
    themeSource = args.themeUrl;
    themeNote = themeHash === repoHash
      ? "live daemon and loomd/theme.ts agree byte for byte"
      : "WARNING: the running daemon's /theme.css DIFFERS from this checkout's loomd/theme.ts";
  } else {
    themeCss = repo.css;
    themeHash = repoHash;
    themeSource = repo.where;
    themeNote = args.offline
      ? "--offline: took the theme from this repo without asking the daemon"
      : "no daemon answered " + args.themeUrl + ": took the theme from this repo";
  }

  // ---- 2b. the two root icons, rasterized from the mark every page names -------------------------
  // Both are written at the ROOT of the deploy, which is where the requests for them arrive -- see
  // the header. The mark is the app's own file, so nothing here is a second drawing of the logo.
  // Every page names the mark (iconRef refuses a page that names none), and they must name the
  // SAME one: a second mark would be a second drawing of the logo, and one pair of root icons
  // cannot be rasterized from two files.
  const marks = [...new Set([...pages.values()].map((b) => iconRef(new TextDecoder().decode(b))))];
  if (marks.length !== 1) {
    throw new Error(
      "the pages name " + marks.length + " different <link rel=icon> marks (" + marks.join(", ") +
        "), so there is no one file to rasterize the two root icons from",
    );
  }
  const markRef = marks[0];
  const mark = assets.get(markRef);
  if (!mark) {
    throw new Error(
      'the page\'s <link rel="icon" href="' + markRef + '"> is not a file this snapshot copies',
    );
  }
  const engine = await chromeVersion();
  // TWO OUTPUTS, TWO RULES: the favicon frames on NOTHING, the apple-touch-icon on the tile.
  const rasters = await rasterize(new TextDecoder().decode(mark), [
    ...FAVICON_SIZES.map((size) => ({ size, tile: null })),
    { size: APPLE_TOUCH_SIZE, tile: ICON_TILE },
  ]);
  const want = (size: number): Uint8Array => {
    const png = rasters.get(size);
    if (!png) throw new Error("no " + size + "px raster came back from " + CHROME);
    return png;
  };

  // ---- 3. what the deploy will contain -----------------------------------------------------------
  const out = new Map<string, Uint8Array>(assets);
  for (const [name, bytes] of pages) out.set(name, bytes);
  out.set("theme.css", enc.encode(themeCss));
  // THE TWO FIXED-INK VARIANTS ARE DERIVED HERE, NOT COPIED (owner, 2026-10-16). They live in the app as
  // FILES - a page can only name a file - but they are a TRANSFORMATION of the one mark, so this build
  // performs the transformation instead of shipping whatever happens to sit beside it. That is the
  // difference between "the deploy carries the mark" and "the deploy carries the mark, provided somebody
  // remembered to re-run a script": a stale variant cannot be deployed, because the bytes written here
  // were computed from the mark a moment ago. The module is the APP'S OWN, so the transformation has ONE
  // definition and there is no second drawing of the art anywhere.
  const derive = await import(new URL("icons/derive.ts", "file://" + args.app + "/").href) as {
    readonly VARIANTS: readonly { readonly path: string; readonly ink: string }[];
    readonly variant: (mark: string, ink: string) => string;
  };
  const markText = new TextDecoder().decode(mark);
  for (const { path, ink } of derive.VARIANTS) {
    out.set(path, enc.encode(derive.variant(markText, ink)));
  }
  // The two icons, AT THE ROOT of the deploy: the paths a crawler and iOS ask for by name. They are
  // GENERATED here rather than copied out of the app -- one raster of the mark the pages name, and a
  // container hand-built around the sizes a tab asks for -- so a page that names an
  // apple-touch-icon.png of its own still gets THIS build's file at that path. Both are in `out`,
  // which is why `--check` compares them like every other file in the deploy.
  out.set(APPLE_TOUCH_ICON, want(APPLE_TOUCH_SIZE));
  out.set(FAVICON, icoContainer(FAVICON_SIZES.map((size) => ({ size, png: want(size) }))));

  // ---- 4. write it, or compare it (--check) ------------------------------------------------------
  if (args.check) {
    const drift: string[] = [];
    for (const [rel, bytes] of out) {
      const p = args.out + "/" + rel;
      if (!(await exists(p))) {
        drift.push(rel + ": missing");
        continue;
      }
      if ((await sha256(await Deno.readFile(p))) !== (await sha256(bytes))) {
        drift.push(rel + ": differs");
      }
    }
    if (drift.length) {
      console.error("landing/dist is NOT what the app renders today:\n  " + drift.join("\n  "));
      console.error("run: deno run -A landing/build.ts   (and commit the result)");
      Deno.exit(1);
    }
    console.log("landing/dist matches the app: " + out.size + " files, page " + short(appHash));
    return;
  }

  if (await exists(args.out)) await Deno.remove(args.out, { recursive: true });
  for (const [rel, bytes] of out) {
    const p = args.out + "/" + rel;
    await Deno.mkdir(p.slice(0, p.lastIndexOf("/")), { recursive: true });
    await Deno.writeFile(p, bytes);
  }

  // ---- 5. AUDIT: prove the freeze changed nothing, and that nothing in it is dead ----------------
  const problems: string[] = [];
  // EVERY PAGE, not just the first: this is the assertion that the freeze edited nothing.
  for (const [name, bytes] of pages) {
    const frozen = await Deno.readFile(args.out + "/" + name);
    const inserted = inserts.get(name)!;
    // THE ONE EDIT, PROVED: the app's own bytes are inside the frozen page, with exactly the line
    // this script inserted taken back out. A snapshot that changed a character of the page while
    // inserting that line therefore FAILS here instead of shipping.
    if (inserted === "") {
      if ((await sha256(frozen)) !== (await sha256(bytes))) {
        problems.push(name + " in dist is not the app copy, byte for byte");
      }
    } else {
      const frozenHtml = new TextDecoder().decode(frozen);
      const appHtml = new TextDecoder().decode(appPages.get(name)!);
      if (frozenHtml.split(inserted).length !== 2) {
        problems.push("dist/" + name + " does not carry exactly one " + APPLE_TOUCH_LINK);
      } else if (frozenHtml.replace(inserted, "") !== appHtml) {
        problems.push("dist/" + name + " is not the app's page plus exactly the inserted line");
      }
    }
  }
  if (!(await exists(args.out + "/theme.css"))) {
    problems.push("theme.css is missing from dist (the page links /theme.css)");
  }
  // THE TWO ICONS, READ BACK AND CHECKED, rather than trusted to the writer. An ICO that is not a
  // container, or a PNG that is not the size iOS expects, is a file that LOOKS deployed and is not
  // an icon -- which is exactly the failure these two files exist to end.
  try {
    const frames = icoFrames(await Deno.readFile(args.out + "/" + FAVICON));
    const got = frames.map((f) => f.size + "x" + f.size).join(" ");
    const wanted = FAVICON_SIZES.map((s) => s + "x" + s).join(" ");
    if (got !== wanted) problems.push("dist/" + FAVICON + " holds " + got + ", not " + wanted);
    for (const frame of frames) {
      const head = pngHeader(frame.png);
      if (head.colorType !== 6) {
        problems.push(
          "dist/" + FAVICON + " frame " + frame.size + " is PNG colour type " + head.colorType +
            ", not 6 (RGBA): this is the fallback for every icon-less page and must have no background",
        );
      }
      const ring = opaqueRing(await pngPixels(frame.png));
      if (ring !== 0) {
        problems.push(
          "RULE 1 - THE FAVICON: dist/" + FAVICON + " frame " + frame.size + "x" + frame.size +
            " has " + ring +
            " opaque pixels on its outer ring, so it is sitting on a background. " +
            "The tile belongs on " + APPLE_TOUCH_ICON + " and nowhere else",
        );
      }
    }
  } catch (e) {
    problems.push(
      "dist/" + FAVICON + " is not an ICO container: " +
        (e instanceof Error ? e.message : String(e)),
    );
  }
  try {
    const head = pngHeader(await Deno.readFile(args.out + "/" + APPLE_TOUCH_ICON));
    const wanted = APPLE_TOUCH_SIZE + "x" + APPLE_TOUCH_SIZE;
    if (head.size !== wanted) {
      problems.push("dist/" + APPLE_TOUCH_ICON + " is " + head.size + ", not " + wanted);
    }
    const pixels = await pngPixels(await Deno.readFile(args.out + "/" + APPLE_TOUCH_ICON));
    const seeThrough = pixelsBelowAlpha(pixels, 255);
    if (seeThrough !== 0) {
      problems.push(
        "RULE 2 - THE APPLE-TOUCH-ICON: dist/" + APPLE_TOUCH_ICON + " has " + seeThrough +
          " pixels that are not fully opaque, and iOS does not honour this file's transparency",
      );
    }
    const painted = opaqueRing(pixels);
    const ring = ringPixels(APPLE_TOUCH_SIZE, APPLE_TOUCH_SIZE);
    if (painted !== ring) {
      problems.push(
        "RULE 2 - THE APPLE-TOUCH-ICON: dist/" + APPLE_TOUCH_ICON + " paints " + painted + " of " +
          ring + " ring pixels, so the tile (" + ICON_TILE + ") does not cover the whole square",
      );
    } else if (pixelAt(pixels, 0, 0) !== ICON_TILE) {
      problems.push(
        "RULE 2 - THE APPLE-TOUCH-ICON: its top-left pixel is " + pixelAt(pixels, 0, 0) +
          ", not the tile " + ICON_TILE,
      );
    }
  } catch (e) {
    problems.push(
      "dist/" + APPLE_TOUCH_ICON + " is not a PNG: " + (e instanceof Error ? e.message : String(e)),
    );
  }
  // THE APP'S OWN COPY OF EACH IS THE SAME BYTES, OR THIS SAYS SO. The mark is ONE file and these
  // two paths are the two places a browser asks for it without being told: a tab falling back to
  // /favicon.ico, and iOS reading /apple-touch-icon.png. When the APP is the root of what is served
  // (loomd serving the app directory) those are the app's own two files, so a pair that has drifted
  // from the raster of the page's own mark is ONE mark served as two different icons - the defect
  // (Xiaohu, 2026-10-15) this check exists to make impossible. The app owns the bytes; this only
  // refuses to freeze a deploy that disagrees with them.
  for (const name of [FAVICON, APPLE_TOUCH_ICON]) {
    const mine = out.get(name);
    if (mine === undefined) {
      problems.push("this build produced no " + name + " to compare the app's against");
      continue;
    }
    if (!(await exists(args.app + "/" + name))) {
      problems.push(
        "the app has no " + name + ", so the app's own pages and the deploy would serve one mark " +
          "as two icons: keep " + shortHome(args.app + "/" + name) +
          " beside the SVG it is the raster of",
      );
      continue;
    }
    const theirs = await Deno.readFile(args.app + "/" + name);
    if (theirs.length !== mine.length || theirs.some((b, i) => b !== mine[i])) {
      problems.push(
        "the app's own " + name +
          " is not the raster of the mark this build drew: run this script " +
          "and copy its " + name + " back into the app, so the app and the deploy serve ONE icon",
      );
    }
  }
  // AND THE VARIANT FILES THE APP SHIPS ARE THE SAME BYTES AS THIS BUILD'S DERIVATION. A copy that has
  // drifted from the mark is a tab drawing yesterday's logo on ONE scheme only, which is the hardest kind
  // of stale to notice: the other scheme looks right. `deno run -A icons/derive.ts` in the app is the fix,
  // and apps/loombot-homepage/tests/icons_test.ts holds the same rule from that side.
  for (const { path } of derive.VARIANTS) {
    const mine = out.get(path);
    const theirs = await Deno.readFile(args.app + "/" + path).catch(() => null);
    if (theirs === null) {
      problems.push(
        "the app has no " + path + ", and its pages name it: run `deno run -A icons/derive.ts`",
      );
      continue;
    }
    if (
      mine === undefined || theirs.length !== mine.length || theirs.some((b, i) => b !== mine[i])
    ) {
      problems.push(
        "the app's " + path + " is not what icons/derive.ts produces from " + markRef + ": run " +
          "`deno run -A icons/derive.ts` in the app and commit both variants",
      );
    }
  }
  // every reference a FROZEN page makes must resolve inside the deploy, or be an anchor/full URL
  for (const name of pages.keys()) {
    const html = new TextDecoder().decode(await Deno.readFile(args.out + "/" + name));
    const { files: frozenRefs, root: frozenRoot } = assetRefs(html);
    for (const rel of frozenRefs) {
      if (!(await exists(args.out + "/" + rel))) {
        problems.push("dist has no " + rel + ", which " + name + " asks for");
      }
    }
    for (const rel of frozenRoot) {
      // Only what this snapshot PROMISED to write: a host route (/account) has no file in dist, and
      // the check at step 1 already refused any root-absolute reference in neither set.
      if (PROVIDED_AT_ROOT.has(rel) && !(await exists(args.out + "/" + rel))) {
        problems.push("dist has no /" + rel + " at its root, which " + name + " asks for");
      }
    }
  }
  if (problems.length) {
    console.error("AUDIT FAILED:\n  " + problems.join("\n  "));
    Deno.exit(1);
  }

  // ---- 6. PROVENANCE.json -- what this snapshot is, and what it is NOT ---------------------------
  // The hash of the DIST page -- the app's bytes plus the one inserted line -- so a reader of
  // PROVENANCE can see exactly what the insertion did to the bytes beside the app's own hash.
  const distHash = await sha256(indexBytes);

  const rows = [];
  for (const [rel, bytes] of [...out].sort((x, y) => x[0] < y[0] ? -1 : 1)) {
    rows.push({ path: rel, bytes: bytes.length, sha256: await sha256(bytes) });
  }
  const provenance = {
    what: "a frozen snapshot of the loombot home page (a loom app) as a deployable static site",
    generated_by: "landing/build.ts  (deno run -A landing/build.ts)",
    generated_at: new Date().toISOString(),
    do_not_edit:
      "dist/ is generated. Edit the app, then re-run the script. Content belongs to the app's agent.",
    app_dir: shortHome(args.app),
    app_page_url_shape: "https://<host>/a/<ws>/app/loombot-homepage@homepage/",
    page_unchanged: pageEdits.length === 0
      ? "every page in dist (index.html, and zh.html when the app has one) and app.js are byte-identical to the app own bytes (sha256 asserted at build time)"
      : "app.js and every other asset in dist are byte-identical to the app's own; " +
        pageEdits.map(([name]) => name).join(", ") +
        " is the app's own bytes with EXACTLY ONE line inserted (see page_edit), asserted at build time",
    page_edit: {
      inserted_line: pageEdits.length === 0 ? null : APPLE_TOUCH_LINK,
      pages: pageEdits.map(([name]) => name),
      note: pageEdits.length === 0
        ? "the app names an apple-touch-icon on every page of its own, so this snapshot inserted nothing: every page in dist is byte-identical to the app's"
        : "take that one line back out and the app's own page is there again, byte for byte (asserted at build time)",
      app_index_sha256: appHash,
      dist_index_sha256: distHash,
    },
    icons: {
      mark: markRef,
      ink: ICON_INK +
        " (the SVG strokes currentColor; this is the colour its own style falls back to)",
      // TWO OUTPUTS, TWO RULES (owner, 2026-10-16), recorded one by one because the whole defect was a
      // rule that applied to both: the tile was RIGHT for the home screen and WRONG for the tab.
      tile: {
        favicon: FAVICON +
          ": NONE - a browser falls back to this path when a page names no icon, and a " +
          "tile on these bytes is the white square in a tab bar (Xiaohu, 2026-10-15). outer ring == 0, " +
          "asserted at build time",
        apple_touch: APPLE_TOUCH_ICON + ": " + ICON_TILE + " - iOS does not honour this file's " +
          "transparency; it composites the icon onto a ground of its own. The mark is dark ink, so the " +
          "ground has to be light, and white is also the ground the page paints when nothing supplies " +
          "one (`background: var(--bg, Canvas)`)",
      },
      root:
        "both files sit at the ROOT of the deploy, which is where /favicon.ico and /apple-touch-icon.png are asked for",
      engine,
      files: [
        {
          path: APPLE_TOUCH_ICON,
          pixels: APPLE_TOUCH_SIZE + "x" + APPLE_TOUCH_SIZE,
          why: "iOS reads this path when a page is added to the home screen",
        },
        {
          path: FAVICON,
          frames: FAVICON_SIZES.map((s) => s + "x" + s).join(", "),
          why: "an ICO container around the same rasters, for a crawler that guesses this path",
        },
      ],
    },
    theme: {
      source: themeSource,
      sha256: themeHash,
      bytes: themeCss.length,
      repo_theme_sha256: repoHash,
      note: themeNote,
    },
    skipped_refs: [...skipped].sort(),
    // Root-absolute references this snapshot answers by NAMING a route of the origin instead of
    // writing a file -- see HOST_ROUTES. Empty when the pages ask for nothing but what this script
    // writes, which is the case a reader should expect.
    host_routes: [...rootRefs].filter((rel) => HOST_ROUTES.has(rel)).sort(),
    root_absolute_refs: [...rootRefs].sort(),
    files: rows,
  };
  await Deno.writeTextFile(
    new URL("PROVENANCE.json", HERE),
    JSON.stringify(provenance, null, 2) + "\n",
  );

  // ---- 7. say what happened ---------------------------------------------------------------------
  console.log("frozen " + args.app + "\n    ->  " + args.out + "\n");
  for (const r of rows) {
    console.log("  " + String(r.bytes).padStart(8) + "  " + short(r.sha256) + "  " + r.path);
  }
  console.log(
    "\ntheme: " + themeSource + " (" + themeCss.length + " bytes, " + short(themeHash) + ")",
  );
  console.log("       " + themeNote);
  console.log(
    "page:  " +
      (pageEdits.length === 0
        ? "untouched -- index.html " + short(appHash) + " matches the app's own bytes"
        : pageEdits.map(([name]) => name).join(", ") + ": the app's bytes + one line -- " +
          short(appHash) + " -> " + short(distHash) + "  " + APPLE_TOUCH_LINK),
  );
  console.log(
    "icons: " + markRef + " rasterized by " + engine + " at " +
      [...FAVICON_SIZES, APPLE_TOUCH_SIZE].join("/") + "px, ink " + ICON_INK + " - /" + FAVICON +
      " with NO tile, /" + APPLE_TOUCH_ICON + " on " + ICON_TILE,
  );
  const hostedOn = [...rootRefs].filter((rel) => HOST_ROUTES.has(rel)).sort();
  if (hostedOn.length) {
    console.log(
      "host:  " + hostedOn.map((r) => "/" + r).join(", ") +
        " -- routed by the origin, not written here",
    );
  }
  console.log("wrote: landing/PROVENANCE.json");
}

try {
  await main();
} catch (e) {
  console.error("build failed: " + (e instanceof Error ? e.message : String(e)));
  Deno.exit(1);
}
