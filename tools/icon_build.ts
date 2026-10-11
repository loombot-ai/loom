// HOW THE TWO RASTERS OF THE loombot MARK ARE MADE: a real Chrome, headless, over CDP.
//
//     deno run -A tools/icon_build.ts
//
// ONE SOURCE, TWO RASTERS. `loomd/brand_icon.ts` carries the one copy of the mark in this repository; this
// renders it at 180x180 for `apple-touch-icon` and into an `.ico` holding 16 and 32, and writes both as
// base64 into `loomd/icon_pngs.json` - the artifact the daemon reads, carrying the hash of `markSvg()` they
// were rendered from. `tests/brand_icon_test.ts` compares that hash, so a mark edited without re-running this
// is a failing test rather than a stale icon. That is `tools/page_build.ts`'s half of the same arrangement:
// the source is a TypeScript module, the bytes a daemon serves are a committed artifact built from it, and a
// test is what keeps the two in step.
//
// WHY A BROWSER RENDERS THEM AND NO LIBRARY DOES: the mark is two stroked paths with round caps and joins at
// a 128-unit scale, and every rasteriser rounds those differently. Chrome is what draws this on a tab, so
// Chrome is whose rounding the artifact should hold - and it is one command on a developer machine rather
// than a dependency in the shipped tree.
//
// WHY THE RESULT IS COMMITTED: a release build carries its module graph and no browser, so the daemon cannot
// render anything at start-up, and an `apple-touch-icon` is a file a PHONE fetches - it has to be the same
// bytes for every loomd that serves it.
//
// WHY CDP AND NOT `--screenshot`: measured on this machine, 2026-10-10 (Chrome 154) - `--headless
// --screenshot=<file>` WRITES THE FILE AND THEN NEVER EXITS, so a script that waits for the process hangs
// for ever (it had to be killed by hand), and `--headless=new --dump-dom` prints nothing at all. The client
// below is the recipe in ~/.loom/library/chrome-cdp-measurement/MEMORY.md: `--remote-debugging-port=0`, read
// the port out of the profile's `DevToolsActivePort`, drive one page target, kill the child at the end.
import { markSvg } from "../loomd/brand_icon.ts";
import { join } from "@std/path";

/** Where the rendered bytes are written: beside the module that reads them. */
export const ARTIFACT_PATH = new URL("../loomd/icon_pngs.json", import.meta.url);

/** Apple's own size for a home-screen icon, and the size iOS asks for by name. */
export const APPLE_SIZE = 180;

/** The two sizes in the `.ico`: the tab bar's, and the larger one browsers use for bookmarks and taskbars. */
export const ICO_SIZES = [16, 32];

/**
 * THE INK AND THE PLATE, both taken from the art rather than chosen here. #141414 is the fallback colour the
 * mark's own file carries (`--loombot-icon-fg,#141414`); white is the plate because iOS composites a
 * transparent home-screen icon on BLACK, where a near-black drawing is nothing. The `.ico` gets NO plate: a
 * tab strip's own colour has to show through it, so that raster is transparent wherever the mark is not.
 */
const INK = "#141414";
const APPLE_PLATE = "#ffffff";

/** The width and height out of a PNG's IHDR, refusing anything that is not a PNG at all. */
export function pngSize(png: Uint8Array): { width: number; height: number } {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < signature.length; i++) {
    if (png[i] !== signature[i]) {
      throw new Error("not a PNG (byte " + i + "): was the render empty?");
    }
  }
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

/**
 * ONE `.ico` HOLDING PNGs. The container is a 6-byte header and then a 16-byte directory entry per image,
 * each naming the offset its own bytes start at. The payloads may be PNGs rather than the BMP this format
 * was born with: every browser since IE11 reads them, and it saves writing an encoder for a drawing that is
 * already a raster. Width 0 in an entry MEANS 256, hence the `>= 256` arm.
 */
export function ico(images: Array<{ size: number; png: Uint8Array }>): Uint8Array {
  const header = new Uint8Array(6 + 16 * images.length);
  const view = new DataView(header.buffer);
  view.setUint16(0, 0, true);
  view.setUint16(2, 1, true);
  view.setUint16(4, images.length, true);
  let offset = header.length;
  images.forEach((image, i) => {
    const at = 6 + 16 * i;
    header[at] = image.size >= 256 ? 0 : image.size;
    header[at + 1] = image.size >= 256 ? 0 : image.size;
    view.setUint16(at + 4, 1, true);
    view.setUint16(at + 6, 32, true);
    view.setUint32(at + 8, image.png.length, true);
    view.setUint32(at + 12, offset, true);
    offset += image.png.length;
  });
  const out = new Uint8Array(offset);
  out.set(header, 0);
  let at = header.length;
  for (const image of images) {
    out.set(image.png, at);
    at += image.png.length;
  }
  return out;
}

/**
 * THE PAGE A SIZE IS PHOTOGRAPHED FROM: the mark alone, in a box exactly `size` by `size`, so the screenshot
 * needs no cropping and no guess about where the page ended. Two things in the art are substituted and
 * nothing else: the size, and `currentColor` - a PNG has no document to inherit a colour from, so the ink is
 * named here.
 */
export function page(size: number, plate: string): string {
  const mark = markSvg()
    .replace('width="128" height="128"', 'width="' + size + '" height="' + size + '"')
    .replace('stroke="currentColor"', 'stroke="' + INK + '"');
  return '<!doctype html><html><head><meta charset="utf-8"><style>' + "\n" +
    "html, body { margin:0; padding:0; width:" + size + "px; height:" + size + "px }" + "\n" +
    "body { background:" + plate + "; display:flex; align-items:center; justify-content:center }" +
    "\n" +
    "svg { display:block }" + "\n" +
    "</style></head><body>" + "\n" + mark + "\n" + "</body></html>" + "\n";
}

/** base64, in chunks so a larger raster cannot overflow the argument list of `fromCharCode`. */
export function base64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** Where the browser is. `CHROME` overrides it; the default is where it is on this machine. */
function chromePath(): string {
  return Deno.env.get("CHROME") ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
}

/**
 * ONE MESSAGE FROM THE PROTOCOL, read as little as this build needs: a REPLY carries the `id` of the call it
 * answers plus `result` or `error`, and an EVENT carries a `method` and no id. Two of the reply payloads are
 * named because they are the two this build reads - a browser version, and a PNG as base64.
 */
interface CdpMessage {
  id?: number;
  method?: string;
  result?: { product?: string; data?: string };
  error?: unknown;
}

/** The two calls of the protocol this build needs, over one page target's socket. */
interface Cdp {
  call: (method: string, params?: Record<string, unknown>) => Promise<CdpMessage>;
  on: (listener: (message: CdpMessage) => void) => void;
}

/** Chrome, headless, with a profile of its own - and the port it chose, read out of that profile. */
async function launch(profile: string): Promise<{ child: Deno.ChildProcess; port: number }> {
  const child = new Deno.Command(chromePath(), {
    args: [
      "--headless=new",
      "--remote-debugging-port=0",
      "--user-data-dir=" + profile,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-gpu",
      "--disable-extensions",
      "--hide-scrollbars",
      "--window-size=" + APPLE_SIZE + "," + APPLE_SIZE,
    ],
    stdout: "null",
    stderr: "null",
  }).spawn();
  const portFile = join(profile, "DevToolsActivePort");
  for (let i = 0; i < 120; i++) {
    try {
      return { child, port: Number((await Deno.readTextFile(portFile)).split("\n")[0].trim()) };
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  child.kill("SIGKILL");
  throw new Error("Chrome never wrote " + portFile + " - is " + chromePath() + " the binary?");
}

/** The page target's socket, and the one message hook the load event needs. */
async function attach(port: number): Promise<Cdp> {
  const targets = await (await fetch("http://127.0.0.1:" + port + "/json/list")).json() as Array<
    { type: string; webSocketDebuggerUrl: string }
  >;
  const target = targets.find((t) => t.type === "page");
  if (target === undefined) throw new Error("Chrome has no page target");
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  const pending = new Map<number, (message: CdpMessage) => void>();
  const listeners: Array<(message: CdpMessage) => void> = [];
  let next = 1;
  ws.onmessage = (event) => {
    const message = JSON.parse(String(event.data)) as CdpMessage;
    // NO ID MEANS AN EVENT (a load, a response): there is no call of ours waiting for it.
    if (message.id !== undefined) {
      const waiting = pending.get(message.id);
      if (waiting !== undefined) {
        pending.delete(message.id);
        waiting(message);
      }
    }
    for (const listener of listeners) listener(message);
  };
  await new Promise<void>((resolve) => {
    ws.onopen = () => resolve();
  });
  return {
    call: (method, params = {}) =>
      new Promise((resolve) => {
        const id = next++;
        pending.set(id, resolve);
        ws.send(JSON.stringify({ id, method, params }));
      }),
    on: (listener) => listeners.push(listener),
  };
}

/**
 * One page, one size, one PNG. THE SIZE IS THE VIEWPORT, not a crop of a larger one, and the override says so
 * in every place the protocol wants it: a metrics override without a screen size lays the page out at 980px
 * and silently scales it (~/.loom/library/chrome-cdp-measurement/MEMORY.md), which would hand back a
 * plausible 16x16 PNG of something that was never 16px wide.
 */
async function render(
  cdp: Cdp,
  url: string,
  size: number,
  transparent: boolean,
): Promise<Uint8Array> {
  await cdp.call("Emulation.setDeviceMetricsOverride", {
    width: size,
    height: size,
    deviceScaleFactor: 1,
    mobile: false,
    screenWidth: size,
    screenHeight: size,
  });
  // THE TAB STRIP'S OWN COLOUR SHOWS THROUGH an .ico, so that one is photographed with nothing painted
  // behind the mark; the apple icon's plate is a real element, which is the whole difference between them.
  await cdp.call("Emulation.setDefaultBackgroundColorOverride", {
    color: transparent ? { r: 0, g: 0, b: 0, a: 0 } : { r: 255, g: 255, b: 255, a: 1 },
  });
  const loaded = new Promise<void>((resolve) => {
    cdp.on((message) => {
      if (message.method === "Page.loadEventFired") resolve();
    });
  });
  await cdp.call("Page.navigate", { url });
  await loaded;
  // A BEAT AFTER LOAD, and it is load-bearing: captureScreenshot AT the load event came back "Not attached
  // to an active page" (measured here, 2026-10-10, Chrome 154) - the renderer is still swapping in.
  await cdp.call("Page.bringToFront");
  await new Promise((resolve) => setTimeout(resolve, 300));
  const shot = await cdp.call("Page.captureScreenshot", { format: "png" });
  if (shot.error !== undefined) throw new Error("captureScreenshot: " + JSON.stringify(shot.error));
  const data = shot.result?.data;
  if (data === undefined) throw new Error("captureScreenshot returned no image");
  return Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
}

/** Every raster this build writes, and the artifact that carries them. */
async function main(): Promise<void> {
  const scratch = await Deno.makeTempDir({ prefix: "loomd-icon-" });
  const profile = join(scratch, "chrome");
  try {
    // ONE HARNESS FILE PER RASTER: the size lives in the page's own box rather than in the call.
    const pages: Array<{ size: number; transparent: boolean; url: string }> = [];
    const add = async (size: number, plate: string, transparent: boolean, name: string) => {
      const path = join(scratch, name + ".html");
      await Deno.writeTextFile(path, page(size, plate));
      pages.push({ size, transparent, url: "file://" + path });
    };
    await add(APPLE_SIZE, APPLE_PLATE, false, "apple" + APPLE_SIZE);
    for (const size of ICO_SIZES) await add(size, "transparent", true, "ico" + size);

    const { child, port } = await launch(profile);
    const rendered = new Map<number, Uint8Array>();
    let generator = "";
    try {
      const cdp = await attach(port);
      await cdp.call("Page.enable");
      generator = String((await cdp.call("Browser.getVersion")).result?.product ?? "unknown");
      for (const entry of pages) {
        const png = await render(cdp, entry.url, entry.size, entry.transparent);
        const pixels = pngSize(png);
        if (pixels.width !== entry.size || pixels.height !== entry.size) {
          throw new Error(
            "Chrome returned " + pixels.width + "x" + pixels.height + " for a " + entry.size +
              "px viewport",
          );
        }
        rendered.set(entry.size, png);
        console.log("rendered " + entry.size + "x" + entry.size + ", " + png.length + " bytes");
      }
    } finally {
      child.kill("SIGKILL");
    }

    const apple = rendered.get(APPLE_SIZE)!;
    const favicon = ico(ICO_SIZES.map((size) => ({ size, png: rendered.get(size)! })));
    const source = Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(markSvg()))),
      (b) => b.toString(16).padStart(2, "0"),
    ).join("");
    const artifact = {
      source,
      generator,
      apple_touch_180: base64(apple),
      favicon_ico: base64(favicon),
    };
    await Deno.writeTextFile(ARTIFACT_PATH, JSON.stringify(artifact, null, 2) + "\n");
    console.log(
      "loomd/icon_pngs.json: apple " + APPLE_SIZE + "x" + APPLE_SIZE + " " + apple.length +
        " bytes, .ico with " + ICO_SIZES.join("+") + " " + favicon.length + " bytes, from " +
        generator +
        "\nmark sha256 " + source,
    );
  } finally {
    await Deno.remove(scratch, { recursive: true }).catch(() => {});
  }
}

if (import.meta.main) {
  await main();
}
