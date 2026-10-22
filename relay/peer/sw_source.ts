// THE PAGE'S OWN SERVICE WORKER, AS BYTES: WHAT MAKES AN APP PAGE A DOCUMENT AT A REAL ADDRESS.
//
// THE FAULT THIS EXISTS FOR, MEASURED 2026-10-21 AND AGAIN TONIGHT (card t20261022-032133-ed06): through the
// relay an app page reached the panel's frame as `URL.createObjectURL(blob)` - `client/platform.relay.js`
// `assetUrl` fetched the machine's path down the tunnel and handed the frame those bytes. A `blob:` document's
// BASE URL IS OPAQUE, so nothing inside it resolves: `<link rel="stylesheet" href="/theme.css">` and
// `<script src="app.js">` are never requested AT ALL (no network entry; two `performance` entries with an
// empty name), the app's script never runs, and the page's 33 declarations that take a theme variable come
// out UNSET - which looks like a bare page rather than a broken one.
//
// WHY A SERVICE WORKER AND NOT A FORWARDING PATH ON THE EDGE, which is where this started: A DOCUMENT
// NAVIGATION CARRIES NO CREDENTIAL. The lease lives in `sessionStorage` (`platform.relay.js` `leaseHeld`) and
// reaches nothing but a WebSocket handshake this page opens itself; an `<iframe src>` is a browser navigation
// with no header to attach one to, and the design carries no cookie at all. So an edge admitting
// `/d/<id>/a/<session>/app/<name>/` could decide on the PATH ALONE - and the bytes it would then hand a
// stranger carry the page token loomd splices into them (`loomd/routes.ts` `appPageSnippet`), which is what
// admits the app's own socket. A worker inside the page is the one place a credential can be attached to
// EVERY request a frame makes, INCLUDING the root-absolute `/theme.css` that no path prefix can cover, and
// the page already holds the credentialed transport. What is measurable about the alternative is in the
// card's own report: the edge serves `/theme.css` from its asset layer because a relay-origin app page asks
// for it there, and the edge's 426/403 are JSON, which is what a frame shows when nothing carries it.
//
// WHAT IT CARRIES, AND NOTHING ELSE: a GET whose path is `/d/<device>/a/<session>/app/<name>/...`. THE DEVICE
// IS IN THE ADDRESS because the app derives its own socket from `location` (`loom/library/task-board/page/
// app.js`: `location.protocol + location.host + location.pathname + "/ws"`), so the address the frame loads
// from has to be one the EDGE can route - and `/d/<id>/...` is the only shape it routes by
// (`apps/loom-relay/routing.ts`). Everything else - the relay's own document, `/theme.css`, `/s/<session>`,
// any other path - is left to the network by RETURNING instead of answering.
//
// THE PAGE IS ASKED, NOT IMPERSONATED. This worker holds no key and opens no socket: it asks the top-level
// page it controls for the bytes, down the tunnel that page already has (`relay/peer_http.ts`, admitted by
// the lease at the edge and by the machine's door mark at the far end). That is why a request with no lease
// is REFUSED IN JSON rather than answered with a stand-in blob.

/** WHERE THE EDGE SERVES THIS FILE FROM: the asset layer, at the origin root, so its scope is `/`. */
export const SERVICE_WORKER_PATH = "/sw.js";

/**
 * THE ADDRESS THIS WORKER ANSWERS FOR, and the capture is the MACHINE'S OWN PATH: `/d/<device>` is the
 * relay's routing prefix and everything after it is loomd's spelling, which is what the page then asks the
 * tunnel for. One regex, here, so the address the client builds (`client/platform.relay.js`
 * `appFrameAddress`) and the shape the worker accepts cannot drift apart: `tests/relay_sw_source_test.ts`
 * holds both.
 */
export const CARRIED_FRAME = /^\/d\/[^/]+(\/a\/[^/]+\/app\/[^/]+\/.*)$/;

/** How long the worker waits for a page to answer before it says so. A person is looking at the frame. */
export const PATIENCE_MS = 20_000;

/**
 * THE FILE ITSELF, and it is text rather than a bundle on purpose: it imports nothing, it speaks no
 * protocol, and every byte of it is about which requests it does NOT touch. `apps/loom-relay/build.ts`
 * writes it to `assets/sw.js` - the same way `theme.css` and `404.html` are written - so a deploy and the
 * local dev stack serve one set of bytes.
 */
export const SERVICE_WORKER_SOURCE =
  `// THE PAGE'S OWN SERVICE WORKER. Written by loom (relay/peer/sw_source.ts), shipped by the edge's build
// (apps/loom-relay/build.ts) and served at /sw.js. Do not edit this copy: edit the source.
//
// IT ANSWERS ONE SHAPE - /d/<device>/a/<session>/app/<name>/... - and it answers it by ASKING THE PAGE THAT
// CONTROLS IT for the bytes, down the tunnel that page already holds. Nothing is cached, nothing is decided,
// and no credential is stored here: a worker with no page, or a page with no lease, gets a JSON refusal,
// which is what the frame then shows.
const CARRIED = /^\\/d\\/[^/]+(\\/a\\/[^/]+\\/app\\/[^/]+\\/.*)$/;
const PATIENCE_MS = 20000;
let asked = 0;

self.addEventListener("install", function () {
  // A worker that waits for every tab to close is a worker that cannot answer the frame in front of you.
  self.skipWaiting();
});

self.addEventListener("activate", function (event) {
  // AND THE PAGE THAT REGISTERED IT IS CONTROLLED WITHOUT A RELOAD, which is what lets the frame it draws
  // be a real address on the first load rather than on the second.
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", function (event) {
  const request = event.request;
  // A GET AND NOTHING ELSE. An app page is read; the app's own socket is not this worker's business (an
  // engine does not offer a WebSocket to a fetch handler), and neither is a POST.
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  const found = CARRIED.exec(url.pathname);
  // NOT THIS WORKER'S: the relay's own document, /theme.css, /s/<session>, every other path on this origin.
  // Returning rather than answering is what leaves them to the network, which is where they are answered.
  if (found === null) return;
  event.respondWith(carried(found[1] + url.search));
});

/** One machine path, over the tunnel of whichever page controls this worker. */
async function carried(path) {
  const pages = (await self.clients.matchAll({ type: "window", includeUncontrolled: false }))
    .filter((page) => page.frameType === "top-level");
  if (pages.length === 0) {
    return refused(503, "no page on this origin is open to carry the machine's bytes");
  }
  const id = ++asked;
  const answer = await first(pages.map((page) => ask(page, id, path)));
  if (answer === null) return refused(504, "the page carrying this frame answered nothing");
  // THE MACHINE'S OWN REFUSAL IS CARRIED AS IT IS: a 404, a 401 and a 500 are answers, and a frame that
  // shows them is telling the truth. Only "there was no answer at all" becomes this worker's own words.
  if (answer.loom !== "carried") {
    return refused(answer.status || 503, answer.reason || "the tunnel refused it");
  }
  const headers = new Headers();
  for (const pair of answer.headers || []) headers.set(pair[0], pair[1]);
  return new Response(answer.body, { status: answer.status, headers: headers });
}

/** Ask ONE page, over a channel of its own, and answer whatever it says - or nothing. */
function ask(page, id, path) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      resolve(value);
    };
    const channel = new MessageChannel();
    channel.port1.onmessage = (event) => finish(event.data);
    setTimeout(() => finish(null), PATIENCE_MS);
    page.postMessage({ loom: "carry", id: id, path: path }, [channel.port2]);
  });
}

/** The FIRST answer, and a wait that ends: two pages may hold a lease and one of them may be reloading. */
function first(answers) {
  return new Promise((resolve) => {
    let done = false;
    let left = answers.length;
    const settle = (value) => {
      if (done) return;
      done = true;
      resolve(value);
    };
    for (const one of answers) {
      one.then((value) => {
        if (value !== null) settle(value);
        else if (--left === 0) settle(null);
      });
    }
  });
}

/** WHAT A FRAME SHOWS WHEN NOTHING COULD CARRY IT: JSON, in a sentence - never a stand-in document. */
function refused(status, reason) {
  return new Response(JSON.stringify({ ok: false, reason: reason }), {
    status: status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}
`;
