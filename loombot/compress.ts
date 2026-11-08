// GZIP, AT THE ONE PLACE A TEXT RESPONSE LEAVES THE PROCESS.
//
// WHY. Every text response loombot sends is written into a Response by hand, and until this file existed not one
// of them was encoded on the way out: a session page's script is 81,625 characters of minified JavaScript
// today, plus 273,596 more for the maths renderer, which is a file of its own since 2026-10-14; the shell
// sheet is 24,627, and a phone on a tunnel pays for every byte of it.
//
// (Those three are `.length` in `loombot/page_assets.json` -- `scripts.session.release.text`,
// `libs.katex.asset.text`, `css.text` -- re-measured 2026-10-15. The dated table below is the 2026-10-13
// measurement, and its plain column is what those files were then.)
//
// MEASURED (2026-10-13: a real loombot on loopback, curl's own '%{size_download}' for the BODY bytes on the
// wire, a request with 'Accept-Encoding: gzip' against the same URL asked for plainly):
//
//     /                          4,960 ->  2,387   the panel's own document
//     /pairing                  24,593 -> 10,405   the door's page, with the theme sheet and script inlined
//     /theme.css                 7,492 ->  3,384   the sheet an app links
//     /assets/home.<hash>.js    51,350 -> 14,682   a page's script, cached for a year
//     /assets/session.<hash>.js 80,629 -> 24,896   the session script - 340,967 bytes with the maths
//                                                  renderer built in, which is ~105 KB at this ratio
//     /sessions, /apis/devices            2 ->      2   under the threshold, and left exactly as they were
//
// AND NOTHING ELSE MOVED: every one of those plain numbers is byte for byte what the same server sent before
// this file existed, because a response the wrapper has nothing to say about is returned UNCHANGED rather
// than re-encoded. That equality is asserted, not asserted-to-be-likely, in tests/loombot_compress_test.ts.
//
// ONE WRAPPER, AND ONE PLACE THAT DECIDES. A caller hands over the Request and the Response it was about to
// return, and gets back either that same Response or an encoded one; nothing here knows which route it is
// answering, so compressing is a property of the ANSWER rather than of a route. The call sites are only the
// places where a body is handed to the wire: the page documents (routes.ts, its one 'html' funnel), a page's
// own script and style (page_assets.ts 'assetResponse'), the theme sheet, an app's files, and the two JSON
// APIs.
//
// WHAT IS NEVER ENCODED, and each line is a failure worth not having:
//   * a body that is ALREADY encoded (a content-encoding header is set) - encoding it twice is worse than
//     not encoding it at all;
//   * TEXT/EVENT-STREAM, by name and here rather than at a call site that would have to remember: a stream
//     exists so that a token arrives NOW, and CompressionStream buffers its own output, so an answer would
//     arrive in bursts late enough to look like a hang;
//   * anything under COMPRESS_MIN_BYTES, where the gzip header and the CPU cost more than the bytes saved;
//   * a partial (206), a status with no body, and a response a cache was told not to transform
//     (no-transform): each is a promise about bytes that this file would be breaking.
//
// NO CONTENT-LENGTH IS SENT WITH AN ENCODED BODY. The length of an encoded body is not the length of the body,
// so a carried one would be a promise the client cannot recover from - it would either truncate the answer or
// hang waiting for bytes that are not coming. The response is delimited by the connection instead (chunked
// framing), which is how the relay's own door already frames every answer it forwards: relay/door.ts drops a
// hop-by-hop content-length for exactly that reason.
//
// VARY: accept-encoding IS NOT OPTIONAL. Two clients asking for the same URL can be given different bytes, and
// both a page and its files are cached - the files for a year, under a URL that carries a hash of their bytes,
// and the phone's service worker keeps answers in the Cache API, which honours Vary when it matches a request.
// Without the line, a cache that stored the encoded answer hands it to a client that never asked for one, and
// the browser cannot read it: a failure that shows up long after this process is gone, and looks like
// corruption rather than like a missing header.

/**
 * The smallest body worth encoding: below this the gzip header and the CPU cost more than the bytes saved.
 *
 * 1 KB, which is where JSON answers of any interest start (a device list, the model's state) and where a
 * page's markup begins. Nothing that is a sentence - a 404, a refusal, a redirect - is anywhere near it.
 */
export const COMPRESS_MIN_BYTES = 1024;

/**
 * Whether THIS request asked for gzip.
 *
 * 'q=0' IS A REFUSAL and is the one parameter that changes the answer: a client that names gzip and then
 * rules it out asked for nothing to be encoded. '*' counts (a client willing to take anything is willing to
 * take gzip), and a request with no header at all does not: encoding what nobody asked for is how a client
 * that cannot decode it is handed a body it cannot read.
 */
export function acceptsGzip(req: Request): boolean {
  const header = req.headers.get("accept-encoding");
  if (header === null) return false;
  for (const item of header.split(",")) {
    const [name, ...params] = item.split(";");
    const coding = name.trim().toLowerCase();
    if (coding !== "gzip" && coding !== "x-gzip" && coding !== "*") continue;
    const q = params.find((p) => p.trim().toLowerCase().startsWith("q="));
    if (q !== undefined && Number(q.trim().slice(2)) === 0) continue;
    return true;
  }
  return false;
}

/**
 * The bytes a person reads, by content type. A type this does not recognise is left alone: a body whose kind
 * cannot be named is a body whose being text cannot be promised, and an image or a video run through gzip
 * would come out both bigger and unreadable to whatever already understands it.
 */
function isTextual(contentType: string | null): boolean {
  const type = (contentType ?? "").toLowerCase();
  if (type.startsWith("text/")) return !type.startsWith("text/event-stream");
  return type === "application/json" || type.endsWith("+json") ||
    type === "application/javascript" || type === "application/xml" || type.endsWith("+xml") ||
    type === "image/svg+xml";
}

/** Why a response is left exactly as it is. Every line here is a case documented at the top of this file. */
function untouched(res: Response): boolean {
  if (res.body === null) return true;
  if (res.status < 200 || res.status === 204 || res.status === 205 || res.status === 206) {
    return true;
  }
  if (res.status === 304) return true;
  if (res.headers.has("content-encoding")) return true;
  if ((res.headers.get("cache-control") ?? "").toLowerCase().includes("no-transform")) return true;
  return !isTextual(res.headers.get("content-type"));
}

/**
 * The wrapper: the Response a caller was about to return, encoded when this request can read it and the body
 * is worth the trouble - and otherwise THAT SAME Response, so a route that does not benefit pays nothing.
 *
 * THE BODY IS READ TO MEASURE IT, which is the one cost here, and it is why the gates above come first: Deno
 * sets no content-length on a Response built from a string (measured, Deno 2.9.7), so the only way to tell a
 * 300-byte sentence from a 340 KB script is to encode the bytes. Every call site hands a body that is already
 * whole - a document, a file, a JSON answer in memory - so this is a copy of bytes that are in memory, against
 * the gzip pass that follows when they are big enough to deserve one. A CALLER MUST NOT HAND THIS A STREAM IT
 * MEANS TO DRIBBLE OUT: reading it here would collect the whole thing first.
 */
export async function compressResponse(req: Request, res: Response): Promise<Response> {
  if (untouched(res) || !acceptsGzip(req)) return res;
  const bytes = new Uint8Array(await res.arrayBuffer());
  const headers = new Headers(res.headers);
  if (bytes.byteLength < COMPRESS_MIN_BYTES) {
    // BELOW THE LINE THE BYTES ARE THE ORIGINAL ONES, and they are wrapped again only because reading them
    // is what consumed the first Response. Nothing else about the answer changes.
    return new Response(bytes, { status: res.status, statusText: res.statusText, headers });
  }
  headers.set("content-encoding", "gzip");
  headers.delete("content-length");
  varyAcceptEncoding(headers);
  return new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream("gzip")), {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}

/**
/**
 * ONE STRING, GZIPPED, AS BYTES — for the one caller that is not a Response: a state frame on a page's own
 * socket (`routes.ts` `startCompress`, card `f41b`).
 *
 * IT IS HERE RATHER THAN THERE because this file is where gzip is decided, and the numbers above are the
 * reason a socket frame is worth the same treatment: a real 294-item conversation's state frame was 112,223 bytes
 * and became 39,829 gzipped — 35.5% kept, measured 2026-10-24 by a rig that also took the 154,711 -> 51,722 the
 * card quotes — and a streamed reply pushes up to forty of those frames in ten seconds. Below
 * `COMPRESS_MIN_BYTES` a caller has no reason to ask, and none does: a frame is a whole conversation's state.
 *
 * NOTHING HERE DECIDES WHETHER THE PEER CAN READ IT. That decision is the announcement ('routes.ts' `inflate`):
 * a page that never said it can inflate is never sent one of these, because the edge's page and this machine
 * skew by design.
 */
export async function gzipText(text: string): Promise<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * 'vary: accept-encoding', added to whatever the answer already varies by.
 *
 * '*' already says everything, so nothing is added to it; a list is APPENDED to rather than replaced,
 * because an answer that varies by something else as well would otherwise lose the fact.
 */
function varyAcceptEncoding(headers: Headers): void {
  const vary = headers.get("vary");
  if (vary === null) {
    headers.set("vary", "accept-encoding");
    return;
  }
  if (vary.trim() === "*") return;
  const named = vary.split(",").map((v) => v.trim().toLowerCase());
  if (!named.includes("accept-encoding")) headers.set("vary", vary + ", accept-encoding");
}
