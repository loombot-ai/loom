// GZIP FOR LOOMBOT'S TEXT RESPONSES, PINNED ON THE BYTES.
//
// FOUR PROPERTIES, because each one is a way this change could be WRONG rather than merely absent:
//   - a client that asked for gzip gets an encoded answer it can read, and the decoded bytes are the bytes the
//     same URL gives unencoded - asserted against page_assets.json for a real file, so a wrapper that dropped
//     or reordered a byte fails here rather than in a browser;
//   - a client that did not ask gets NO content-encoding and not one byte of difference: the regression this
//     change is not allowed to cause;
//   - every encoded answer says "vary: accept-encoding". A page and its files are cached - the files for a
//     year, under a URL carrying a hash of their bytes, and the phone's service worker keeps answers in the
//     Cache API - so a cache that stored the encoded copy must not hand it to a client that cannot read it;
//   - and the four rules that keep it from being wrong: too small, already encoded, a stream, and a body that
//     is not text.
//
// THE LAST TEST IS THE RELAY HOP (relay/door.ts): it fetches loombot over loopback with a client that decodes
// gzip itself and keeps the header, so an answer that arrives there must not be labelled with an encoding its
// body no longer has.
//
// THE REQUESTS HERE ARE Deno's OWN fetch, which is the sharpest client available to assert with and also the
// trap this change had to be checked against: it sends "accept-encoding: gzip, br" by itself, and it hands
// back a DECODED body while keeping the "content-encoding: gzip" header (measured, Deno 2.9.7). So a body
// read through it is the document, and the header is a claim about the wire - which is what it is asserted
// for. A request that must be answered unencoded sets "accept-encoding: identity" explicitly.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { COMPRESS_MIN_BYTES, compressResponse } from "../loombot/compress.ts";
import { Registry } from "../loombot/registry.ts";
import { serveRegistry } from "../loombot/serve.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { AUTH, authedFetch } from "./authed.ts";
import { loopbackDoor } from "../relay/door.ts";
import ARTIFACT from "../loombot/page_assets.json" with { type: "json" };
import type { PageAssets } from "../loombot/page_assets.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/** The artifact as the module that serves it reads it (page_assets.ts). */
const ASSETS = ARTIFACT as PageAssets;

const DEC = new TextDecoder();

/** A request as a client makes it: only the encoding header matters to what is under test. */
function ask(headers: Record<string, string> = {}): Request {
  return new Request("http://loombot.test/session/x", { headers });
}

/** The body of an encoded answer, decoded - and the check that the answer said it was encoded. */
async function inflated(res: Response): Promise<string> {
  assertEquals(res.headers.get("content-encoding"), "gzip");
  const decoded = res.body!.pipeThrough(new DecompressionStream("gzip"));
  return DEC.decode(await new Response(decoded).arrayBuffer());
}

/** Markup long enough to be worth encoding: what every assertion about a real document is built from. */
function docBytes(size: number): string {
  return "<!doctype html><body>" + "z".repeat(size) + "</body>";
}

const HTML = { "content-type": "text/html; charset=utf-8" };
const GZIP = { "accept-encoding": "gzip" };

Deno.test("compress: a client that asked for gzip gets it, and gets the same bytes back", async () => {
  const body = docBytes(COMPRESS_MIN_BYTES * 4);
  const res = await compressResponse(
    ask({ "accept-encoding": "gzip, deflate, br" }),
    new Response(body, { headers: HTML }),
  );
  assertEquals(await inflated(res), body);
  assertEquals(res.headers.get("vary"), "accept-encoding");
  // NO CONTENT-LENGTH: the length of the encoded body is not the length of the body, and a wrong one is the
  // single promise a client cannot recover from. The response is delimited by the connection instead.
  assertEquals(res.headers.get("content-length"), null);
  assertEquals(res.headers.get("content-type"), "text/html; charset=utf-8");
});

Deno.test("compress: a client that did not ask gets no encoding and not one byte of difference", async () => {
  const body = docBytes(COMPRESS_MIN_BYTES * 4);
  const res = await compressResponse(ask(), new Response(body, { headers: HTML }));
  assertEquals(res.headers.get("content-encoding"), null);
  assertEquals(res.headers.get("vary"), null);
  assertEquals(DEC.decode(await res.arrayBuffer()), body);
});

Deno.test("compress: q=0 is a refusal, and a client willing to take anything is served", async () => {
  const body = docBytes(COMPRESS_MIN_BYTES * 4);
  const refused = await compressResponse(
    ask({ "accept-encoding": "gzip;q=0" }),
    new Response(body, { headers: HTML }),
  );
  assertEquals(refused.headers.get("content-encoding"), null);
  assertEquals(DEC.decode(await refused.arrayBuffer()), body);
  const any = await compressResponse(
    ask({ "accept-encoding": "*" }),
    new Response(body, { headers: HTML }),
  );
  assertEquals(any.headers.get("content-encoding"), "gzip");
});

Deno.test("compress: too small, already encoded, a stream, a partial, a picture", async () => {
  const small = docBytes(64);
  assert(small.length < COMPRESS_MIN_BYTES, "the body under test is under the threshold");
  const kept = await compressResponse(ask(GZIP), new Response(small, { headers: HTML }));
  assertEquals(kept.headers.get("content-encoding"), null);
  assertEquals(DEC.decode(await kept.arrayBuffer()), small);

  // ALREADY ENCODED: encoding it again is worse than leaving it, and the answer already says what the bytes
  // are - the two reasons a compressed body is never compressed twice.
  const encoded = new Response("anything", { headers: { ...HTML, "content-encoding": "br" } });
  const same = await compressResponse(ask(GZIP), encoded);
  assertEquals(same.headers.get("content-encoding"), "br");
  assertEquals(await same.text(), "anything");

  // A STREAM, WHICH MUST NEVER BE COLLECTED: text/event-stream is excluded by name, and it is the reason the
  // exclusion lives in the wrapper rather than in each call site that remembers it.
  const events = new Response(docBytes(COMPRESS_MIN_BYTES * 4), {
    headers: { "content-type": "text/event-stream" },
  });
  assertEquals((await compressResponse(ask(GZIP), events)).headers.get("content-encoding"), null);

  // A PARTIAL (206): those bytes are one range of a representation, and a client that asked for a range is
  // entitled to exactly it.
  const range = new Response(docBytes(COMPRESS_MIN_BYTES * 4), { status: 206, headers: HTML });
  assertEquals((await compressResponse(ask(GZIP), range)).headers.get("content-encoding"), null);

  // A BODY THAT IS NOT TEXT, at any size: gzip would make a picture bigger and no easier to read.
  const png = new Response(new Uint8Array(COMPRESS_MIN_BYTES * 4), {
    headers: { "content-type": "image/png" },
  });
  assertEquals((await compressResponse(ask(GZIP), png)).headers.get("content-encoding"), null);

  // AND THE JSON THE PANEL POLLS IS TEXT, so it is encoded - this is the other half of the rule above.
  const state = new Response(JSON.stringify({ rows: "r".repeat(COMPRESS_MIN_BYTES * 2) }), {
    headers: { "content-type": "application/json" },
  });
  assertEquals((await compressResponse(ask(GZIP), state)).headers.get("content-encoding"), "gzip");
});

/** A real server on a real port with its own HOME, exactly as the route tests start one. */
async function withServer(fn: (base: string, scope: string) => Promise<void>): Promise<void> {
  const root = await scratchDir("loombot_compress_");
  const home = join(root, "home");
  await Deno.mkdir(home, { recursive: true });
  const reg = new Registry({
    home,
    sessionOptions: () => ({
      workdir: home,
      provider: "scripted:[]",
      task: "",
      mode: "interactive",
      maxContext: DEFAULT_MAX_CONTEXT,
    }),
  });
  const server = serveRegistry(reg, 0, { ...AUTH, scope: home, hostname: "127.0.0.1", home });
  const port = (server.addr as Deno.NetAddr).port;
  try {
    await fn("127.0.0.1:" + port, home);
  } finally {
    await server.shutdown();
    await reg.closeAll();
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
}

Deno.test("compress: a real loombot encodes its documents, its files and its own door", async () => {
  await withServer(async (base, scope) => {
    const gz = await authedFetch("http://" + base + "/", scope, { headers: GZIP });
    assertEquals(gz.status, 200);
    assertEquals(gz.headers.get("content-encoding"), "gzip");
    assertStringIncludes(gz.headers.get("vary") ?? "", "accept-encoding");
    const document = await gz.text();
    assertStringIncludes(document, "<!doctype html>");

    // THE SAME URL ASKED FOR PLAINLY: the bytes are the ones loombot sent before this change, header for
    // header, because nothing about an unencoded answer is touched.
    const plain = await authedFetch("http://" + base + "/", scope, {
      headers: { "accept-encoding": "identity" },
    });
    assertEquals(plain.headers.get("content-encoding"), null);
    assertEquals(plain.headers.get("vary"), null);

    // THE FILE THE DOCUMENT NAMES, which is 81,625 characters today: the hash in the URL
    // is a hash of the bytes (page_assets.ts), so the artifact says what the answer must be - the only
    // witness here that does not come from the server under test.
    // The document names THREE files under /assets/ since 2026-10-22 (the sheet, the library the page loads
    // AHEAD of its script, and the script itself), and it is the LAST of them this test follows: that is the
    // page's own script, and the one the artifact has the bytes of.
    const url = document.split("/assets/").slice(1)
      .map((rest) => "/assets/" + rest.slice(0, rest.indexOf('"')))
      .filter((u) => u.endsWith(".js"))
      .pop();
    assert(url !== undefined, "the document names its script");
    // **THE URL NO LONGER CONTAINS THE HASH** (2026-12-12, card d2a8): this found the file by asking which
    // variant's hash appeared inside the URL. The name is stable now - `/assets/session.js` - so what identifies
    // the file is the NAME, and the hash moved into the ETag the answer carries. What the test needs from the
    // artifact is the BYTES of the file the document names, which is what this lookup now returns.
    // **THE VARIANT IS THE ONE THIS SERVER SERVES** (2026-12-12): the previous line was
    // `variants.find(() => url === "/assets/session.js")`, whose predicate ignored its argument - so it answered
    // the DEV variant every time while the page this server renders names the RELEASE one, and the byte
    // comparison below failed on exactly the difference between them (dev carries the close control). A lookup
    // whose predicate cannot see what it is choosing is not a lookup.
    assertEquals(url, "/assets/session.js", "the document names a file this build does not serve");
    const named = ASSETS.scripts.session.release;

    const fileGz = await authedFetch("http://" + base + url, scope, { headers: GZIP });
    assertEquals(fileGz.headers.get("content-encoding"), "gzip");
    assertStringIncludes(fileGz.headers.get("vary") ?? "", "accept-encoding");
    const filePlain = await authedFetch("http://" + base + url, scope, {
      headers: { "accept-encoding": "identity" },
    });
    assertEquals(filePlain.headers.get("content-encoding"), null);
    assertEquals(await fileGz.text(), named.text);
    assertEquals(await filePlain.text(), named.text);

    // THE THEME SHEET an app links, and THE DOOR'S OWN PAGE - the one document served before anything is
    // authenticated, and the one a phone waits on with nothing else on the screen.
    const theme = await authedFetch("http://" + base + "/assets/theme.css", scope, {
      headers: GZIP,
    });
    assertEquals(theme.headers.get("content-encoding"), "gzip");
    const door = await fetch("http://" + base + "/pairing", {
      headers: { accept: "text/html", ...GZIP },
    });
    assertEquals(door.status, 200);
    assertEquals(door.headers.get("content-encoding"), "gzip");
    assertStringIncludes(await door.text(), "<!doctype html>");
  });
});

/** The bytes a door answer carries, in either shape the frame layer uses (relay/door.ts). */
async function doorBody(body: Uint8Array | AsyncIterable<Uint8Array>): Promise<string> {
  const chunks: Uint8Array[] = [];
  if (body instanceof Uint8Array) chunks.push(body);
  else for await (const chunk of body) chunks.push(chunk);
  const joined = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    joined.set(chunk, at);
    at += chunk.length;
  }
  return DEC.decode(joined);
}

Deno.test("compress: the relay hop is never handed an encoding its body no longer has", async () => {
  const document = docBytes(COMPRESS_MIN_BYTES * 4);
  const server = Deno.serve(
    { port: 0, hostname: "127.0.0.1", onListen: () => {} },
    (req) => compressResponse(req, new Response(document, { headers: HTML })),
  );
  try {
    const port = (server.addr as Deno.NetAddr).port;
    // THE REAL DOOR AND THE REAL fetch, which is the hop every relayed request takes (loombot/relay.ts): its
    // own client decodes what it asked for and KEEPS the header, so without the identity ask that answer
    // carries plain bytes labelled gzip and this assertion fails.
    const answer = await loopbackDoor(port)({
      head: { method: "GET", target: "/", headers: {} },
      body: new Uint8Array(0),
    });
    assertEquals(answer.head.headers["content-encoding"], undefined);
    assertEquals(await doorBody(answer.body), document);
  } finally {
    await server.shutdown();
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
