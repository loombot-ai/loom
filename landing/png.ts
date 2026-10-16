// READING A PNG'S PIXELS, far enough to answer the one question the icons are asked: WHICH PIXELS ARE
// OPAQUE, and what colour is the ink. Both callers live outside this file - `landing/build.ts` audits
// what it just wrote, and `tests/loombot_icon_surfaces_test.ts` audits what is on disk - which is why
// this is a module and not a helper inside the build script.
//
// WHY THE PIXELS AND NOT A CHEAPER FACT ABOUT THE FILE: every cheaper check lies about a background.
// The IHDR's colour type says the file HAS an alpha channel, not that any pixel uses it, so a fully
// OPAQUE RGBA white square passes it - and an opaque white square is exactly the defect this reader
// exists to catch (measured 2026-10-15: the deployed /favicon.ico was PNG colour type 2, and the
// /apple-touch-icon.png behind it was 180x180 colour type 2, both painted #ffffff). So the scanlines
// are decoded and the ALPHA CHANNEL is read.
//
// WHAT IT ACCEPTS, and why that is the whole of what it needs to: an 8-bit non-interlaced PNG whose
// colour type is 2 (RGB), 4 (grey+alpha) or 6 (RGBA) - Chrome's own output, which is the only thing
// either caller reads, and the deno std library has no PNG decoder at all. Anything else throws by
// name rather than returning pixels it guessed at.

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

interface Ihdr {
  readonly width: number;
  readonly height: number;
  readonly bitDepth: number;
  readonly colorType: number;
  readonly interlace: number;
}

function ihdr(bytes: Uint8Array): Ihdr {
  if (bytes.length < 33) {
    throw new Error("not a PNG: " + bytes.length + " bytes is shorter than a header");
  }
  for (let i = 0; i < SIGNATURE.length; i++) {
    if (bytes[i] !== SIGNATURE[i]) {
      throw new Error("not a PNG: the signature is wrong at byte " + i);
    }
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // The first chunk of a PNG is ALWAYS IHDR, and it is always 13 bytes.
  const length = view.getUint32(8);
  const type = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
  if (type !== "IHDR" || length !== 13) {
    throw new Error(
      "not a PNG: the first chunk is " + type + " (" + length + " bytes), not a 13-byte IHDR",
    );
  }
  return {
    width: view.getUint32(16),
    height: view.getUint32(20),
    bitDepth: bytes[24],
    colorType: bytes[25],
    interlace: bytes[28],
  };
}

/** The two facts a reader of an icon file wants without decoding it: the pixel size as `WxH`, and the
 * colour type (6 is RGBA, i.e. the file HAS an alpha channel; 2 is RGB, i.e. it cannot have one). */
export function pngHeader(bytes: Uint8Array): { size: string; colorType: number } {
  const h = ihdr(bytes);
  return { size: h.width + "x" + h.height, colorType: h.colorType };
}

/** Decoded pixels: straight (non-premultiplied) RGBA, 4 bytes per pixel, row-major. */
export interface PngPixels {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
}

/** The bytes of every chunk named `want`, concatenated: pixel data arrives as a chain of IDAT chunks
 * and a writer may split it into as many as it likes. */
function chunkBytes(bytes: Uint8Array, want: string): Uint8Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const parts: Uint8Array[] = [];
  let at = 8;
  while (at + 8 <= bytes.length) {
    const length = view.getUint32(at);
    const type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);
    if (type === want) parts.push(bytes.subarray(at + 8, at + 8 + length));
    if (type === "IEND") break;
    at += 12 + length;
  }
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  let written = 0;
  for (const part of parts) {
    out.set(part, written);
    written += part.length;
  }
  return out;
}

/** zlib, which is what a PNG's IDAT is wrapped in. `DecompressionStream("deflate")` is zlib and NOT
 * a raw deflate stream, which is the trap: the same call with "raw" would need the two zlib bytes
 * stripped first. */
async function inflate(zlib: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([zlib as unknown as BlobPart]).stream().pipeThrough(
    new DecompressionStream("deflate"),
  );
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 4: 2, 6: 4 };

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** The RGBA pixels of an 8-bit non-interlaced PNG, with every row's filter undone. */
export async function pngPixels(bytes: Uint8Array): Promise<PngPixels> {
  const h = ihdr(bytes);
  const channels = CHANNELS[h.colorType];
  if (h.bitDepth !== 8) {
    throw new Error("this reader reads 8-bit PNGs; this one is " + h.bitDepth + "-bit");
  }
  if (h.interlace !== 0) throw new Error("this reader reads non-interlaced PNGs");
  if (channels === undefined) {
    throw new Error("this reader reads colour types 0, 2, 4 and 6; this one is " + h.colorType);
  }
  const raw = await inflate(chunkBytes(bytes, "IDAT"));
  const stride = h.width * channels;
  const expected = h.height * (stride + 1);
  if (raw.length !== expected) {
    throw new Error(
      "the IDAT chain inflated to " + raw.length + " bytes, not the " + expected +
        " the header implies",
    );
  }
  const rgba = new Uint8Array(h.width * h.height * 4);
  let prev = new Uint8Array(stride);
  for (let y = 0; y < h.height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, y * (stride + 1) + 1 + stride);
    const cur = new Uint8Array(stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? cur[i - channels] : 0;
      const b = prev[i];
      const c = i >= channels ? prev[i - channels] : 0;
      const x = line[i];
      let v: number;
      switch (filter) {
        case 0:
          v = x;
          break;
        case 1:
          v = x + a;
          break;
        case 2:
          v = x + b;
          break;
        case 3:
          v = x + ((a + b) >> 1);
          break;
        case 4:
          v = x + paeth(a, b, c);
          break;
        default:
          throw new Error("row " + y + " uses PNG filter " + filter + ", and there are five");
      }
      cur[i] = v & 0xff;
    }
    prev = cur;
    for (let x = 0; x < h.width; x++) {
      const s = x * channels, d = (y * h.width + x) * 4;
      if (channels === 4) {
        rgba[d] = cur[s];
        rgba[d + 1] = cur[s + 1];
        rgba[d + 2] = cur[s + 2];
        rgba[d + 3] = cur[s + 3];
      } else if (channels === 3) {
        rgba[d] = cur[s];
        rgba[d + 1] = cur[s + 1];
        rgba[d + 2] = cur[s + 2];
        rgba[d + 3] = 255;
      } else if (channels === 2) {
        rgba[d] = cur[s];
        rgba[d + 1] = cur[s];
        rgba[d + 2] = cur[s];
        rgba[d + 3] = cur[s + 1];
      } else {
        rgba[d] = cur[s];
        rgba[d + 1] = cur[s];
        rgba[d + 2] = cur[s];
        rgba[d + 3] = 255;
      }
    }
  }
  return { width: h.width, height: h.height, rgba };
}

/** HOW MANY PIXELS OF THE OUTER RING ARE NOT TRANSPARENT - the count that IS the white square.
 *
 * This is the measurement the whole icon change turns on, so it is one function both the build's audit
 * and the test call: a raster of a MARK has none (the drawing does not reach the edge), and a raster
 * with a background has one per ring pixel. A fully opaque square of any colour scores 2*(w+h)-4.
 *
 * The ring is the outermost row, column, and their two corners - the pixels a tab shows as its border
 * when it composites the icon onto whatever is behind it. */
export function opaqueRing(pixels: PngPixels): number {
  const { width: w, height: h, rgba } = pixels;
  let count = 0;
  const opaque = (x: number, y: number) => rgba[(y * w + x) * 4 + 3] !== 0;
  for (let x = 0; x < w; x++) {
    if (opaque(x, 0)) count++;
    if (h > 1 && opaque(x, h - 1)) count++;
  }
  for (let y = 1; y < h - 1; y++) {
    if (opaque(0, y)) count++;
    if (w > 1 && opaque(w - 1, y)) count++;
  }
  return count;
}

/** The most common colour among the OPAQUE pixels, as `#rrggbb`, and how many pixels carry it. An
 * anti-aliased mark's edge pixels are every shade between the ink and nothing, so the mode is the ink
 * itself; a raster that had been drawn in some other colour answers with that colour instead. */
export function opaqueInk(pixels: PngPixels): { colour: string; count: number } {
  const tally = new Map<number, number>();
  for (let i = 0; i < pixels.rgba.length; i += 4) {
    if (pixels.rgba[i + 3] === 0) continue;
    const key = (pixels.rgba[i] << 16) | (pixels.rgba[i + 1] << 8) | pixels.rgba[i + 2];
    tally.set(key, (tally.get(key) ?? 0) + 1);
  }
  let best = -1, count = 0;
  for (const [key, n] of tally) {
    if (n > count) {
      best = key;
      count = n;
    }
  }
  return { colour: best < 0 ? "none" : hexOf(best), count };
}

function hexOf(rgb: number): string {
  return "#" + rgb.toString(16).padStart(6, "0");
}

/** The PNG frames inside an ICO CONTAINER, in the order they are declared. Read back rather than
 * trusted, so a writer that produced something else says so here. Throws on anything that is not an
 * icon resource. */
export function icoFrames(bytes: Uint8Array): { size: number; png: Uint8Array }[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 6 || view.getUint16(0, true) !== 0 || view.getUint16(2, true) !== 1) {
    throw new Error("not an ICO container");
  }
  const out: { size: number; png: Uint8Array }[] = [];
  const count = view.getUint16(4, true);
  for (let i = 0; i < count; i++) {
    const p = 6 + 16 * i;
    if (bytes.length < p + 16) throw new Error("ICO entry " + i + " runs past the end of the file");
    const length = view.getUint32(p + 8, true);
    const offset = view.getUint32(p + 12, true);
    if (offset + length > bytes.length) {
      throw new Error("ICO frame " + i + " runs past the end of the file");
    }
    out.push({
      size: bytes[p] === 0 ? 256 : bytes[p],
      png: bytes.subarray(offset, offset + length),
    });
  }
  return out;
}

/** How many pixels the outer ring of a `width` x `height` raster has. It is the target `opaqueRing`
 * must REACH for a tiled raster, and the count it must be ZERO below for a transparent one - the same
 * measurement read two ways, one per output rule. */
export function ringPixels(width: number, height: number): number {
  return 2 * width + 2 * height - 4;
}

/** The pixels whose alpha is below `limit`. For a TILED raster this must be 0 at 255 - the point of a
 * tile is that nothing behind the mark shows through - and it is the check a colour type cannot make:
 * a fully opaque RGBA square has an alpha channel and uses none of it. */
export function pixelsBelowAlpha(pixels: PngPixels, limit: number): number {
  let below = 0;
  for (let i = 3; i < pixels.rgba.length; i += 4) if (pixels.rgba[i] < limit) below += 1;
  return below;
}

/** The `#rrggbb` of one pixel, alpha ignored: how a TILE is read back out of a raster. */
export function pixelAt(pixels: PngPixels, x: number, y: number): string {
  const i = (y * pixels.width + x) * 4;
  return hexOf((pixels.rgba[i] << 16) | (pixels.rgba[i + 1] << 8) | pixels.rgba[i + 2]);
}

/** THE MARK IN A RASTER, as a boolean mask: every pixel that is NOT the ground it was drawn on. The
 * ground is `"#rrggbb"` for a tiled raster (the apple-touch-icon) and `null` for a transparent one
 * (the favicon frames, where the ground is nothing at all). ONE definition of "the mark" for both
 * rules, so a check about the DRAWING does not have to know which rule a file follows - which is what
 * lets the same test hold the tiled icon and the transparent frames to being the same drawing. */
export function markMask(pixels: PngPixels, ground: string | null): Uint8Array {
  const want = ground === null ? null : ground.toLowerCase();
  const mask = new Uint8Array(pixels.width * pixels.height);
  for (let i = 0, p = 0; i < pixels.rgba.length; i += 4, p += 1) {
    if (pixels.rgba[i + 3] === 0) continue;
    if (
      want !== null &&
      hexOf((pixels.rgba[i] << 16) | (pixels.rgba[i + 1] << 8) | pixels.rgba[i + 2]) === want
    ) {
      continue;
    }
    mask[p] = 1;
  }
  return mask;
}
