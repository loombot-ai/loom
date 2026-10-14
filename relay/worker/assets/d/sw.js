// THE SERVICE WORKER: what makes the remote client's requests reach the machine they are about.
//
// THE CLIENT IS SERVED BY THE EDGE (`relay/worker/remote.ts`) AT `/d/<device>/...`, and the machine
// holding the data is not that origin. Its paths are of two kinds and BOTH must be carried:
//
//   - derived from the page's own address (`base = location.pathname`) -- `/d/<device>/upload/...`,
//     `/d/<device>/shown/...`, an app frame under `/d/<device>/a/<id>/app/<app>/` -- so the device is IN
//     the URL; and
//   - ROOT-ABSOLUTE -- `/sessions`, `/provider`, `/close`, `/devices`, `/a/<id>/rename` -- so the device
//     is NOT in the URL, and the browser's own service worker had to have scope `/` to see them at all
//     (`client/remote.js` registers it there; the edge sends `Service-Worker-Allowed: /` with this file).
//
// FOR THE SECOND KIND THE DEVICE COMES FROM THE WINDOW THAT ASKED: `event.clientId` ->
// `clients.get(...)` -> that client's own URL, which is `/d/<device>/...`. A request from a page that is
// NOT the remote client's (the account page, the marketing page) resolves to no device and is handed to
// the network untouched, exactly as it was before this worker existed.
//
// IT HOLDS NOTHING. The tunnel -- keys, link, cookie jar, timers -- lives in a WINDOW, because a worker is
// killed when it is idle (measured for the phone's worker: gone within 90 seconds of its last window
// closing) and a tunnel's heartbeat cannot live in a thing that is killed. So every request starts by
// asking which window holds the tunnel to THIS device, and a worker that was just restarted behaves
// exactly like one that was not. `relay/peer/sw.ts` is the precedent and this is the same wire; the field
// it did not need is `device` (one origin, one device, then; one origin, every device, now).
//
// THE WIRE, per request, over MessageChannels (Safari has no transferable streams, so a body is a
// sequence of transferred ArrayBuffers):
//
//   page   -> worker   {t:"wire?"}      with a port: the worker answers {t:"wire", wire} - which wire it speaks
//   worker -> every window {t:"hold?", device, wire} with one port each; a window holding a tunnel to that
//                      device AND speaking that wire answers {t:"yes"}, and every other window says nothing
//   worker -> that window {t:"req", method, target, headers, body, dest} on the port of the first "yes"
//   window -> worker   {t:"head", status, headers}, then {t:"data", buf}..., then {t:"end"} or {t:"error", why}
//   worker -> window   {t:"cancel"}     the reader gave up (a navigation away, an aborted fetch)
//
// `target` IS THE MACHINE'S OWN PATH: `/d/<device>` is stripped here, because loomd has NO handling of
// that prefix (measured: not one mention of it in `loomd/`), so a path that arrives there must be loomd's
// own. A root-absolute path is already loomd's own and is passed through as it is.
//
// ALL WINDOWS ARE ASKED AT ONCE, because the worker cannot know which one is the client: asking one at a
// time would cost a hold timeout per request for every window that answers nothing.
//
// WHAT THIS CANNOT DO, said here rather than discovered later: a WebSocket handshake is not a fetch and
// never reaches a service worker, so a page's own socket (the panel's `/ws`, an app frame's socket) does
// not go down the tunnel -- the panel falls back to its poll, which does.
(() => {
  "use strict";

  /** The remote client's prefix, and the two paths around it: the worker's own and the client's files. */
  const PREFIX = "/d/";
  const FILE_PREFIX = "/assets/";

  /** The wire this file speaks, stamped on every `hold?` so a stale worker finds no holder (see below). */
  const WIRE = 1;

  /** How long the windows have to answer before a request is told none of them holds a tunnel. */
  const HOLD_MS = 1500;

  /**
   * How long a request the holder took may go without an answer's head. A holder whose link is down says
   * "yes" at once and then waits for the link, so this is the longest a page's load can hang on a tunnel
   * that never returns before it is told so.
   */
  const HEAD_MS = 45000;

  /** WHAT A REQUEST ASKS FOR, and nothing else: the narrow set the phone's worker settled on. */
  const FORWARDED = ["accept", "content-type", "range", "if-none-match", "if-modified-since"];

  const scope = self;

  // A FRESH WORKER TAKES OVER AT ONCE: the page is already loaded and its requests must not wait for a
  // reload (`skipWaiting` + `clients.claim()`, the phone's worker's decision and for the same reason).
  scope.addEventListener("install", (event) => event.waitUntil(scope.skipWaiting()));
  scope.addEventListener("activate", (event) => event.waitUntil(scope.clients.claim()));

  // WHICH WIRE THIS WORKER SPEAKS, for a page that wants to check before it trusts it: a worker is kept
  // by the browser for weeks, so the one in control may be older than the page. Nothing asks this today
  // (`client/remote.js` registers and moves on); the field on `hold?` below is what makes the mismatch
  // VISIBLE rather than subtle -- an old worker's `hold?` finds no holder and answers 503 with a sentence.
  scope.addEventListener("message", (event) => {
    const port = event.ports && event.ports[0];
    if (event.data && event.data.t === "wire?" && port) port.postMessage({ t: "wire", wire: WIRE });
  });

  /**
   * THE DEVICE AND THE PATH BELOW IT, or null. The same rule the Worker reads before it answers
   * (`relay/worker/remote.ts`): a segment that could not name a device is not one, so THIS file's own
   * script and a URL with no id in it are never read as a device here.
   */
  function routeOf(pathname) {
    if (pathname.indexOf(PREFIX) !== 0) return null;
    const below = pathname.slice(PREFIX.length);
    const cut = below.indexOf("/");
    const id = (cut === -1 ? below : below.slice(0, cut)).toLowerCase();
    if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(id)) return null;
    return { id: id, rest: cut === -1 ? "/" : below.slice(cut) };
  }

  /** A file of the client's own, which the EDGE serves: never carried, whoever asks for it. */
  function isClientFile(rest) {
    return rest.indexOf(FILE_PREFIX) === 0 && rest.length > FILE_PREFIX.length;
  }

  /** A page the browser is NAVIGATING to: the edge serves the client's own documents (see the listener). */
  function isDocument(request) {
    return request.mode === "navigate" && request.destination === "document";
  }

  /**
   * THE ACCOUNT'S OWN PATHS, WHICH ARE NOT THE MACHINE'S AND ARE NEVER CARRIED.
   *
   * THIS ORIGIN IS SPLIT BY PATH: on the deployment, loombot.ai/d/* is this worker and the rest of that
   * origin is the ACCOUNT's (docs/client-split-step2.md 3). A service worker registered at scope / sees BOTH
   * halves, and the remote client's own credential comes from the account -- so a worker that carried these
   * paths to the machine would answer the client's /client/ticket and /devices/<id>/use out of LOOMD, WHICH
   * HAS NO SUCH ROUTE (measured: not one mention of /client or /phone in loomd/). A credential that cannot be fetched
   * is a client that can never become the holder, which is why this belongs here and not later.
   *
   * IT IS TWO EXACT SHAPES AND NOT A PREFIX RULE, because /devices/revoke IS the machine's (loomd's own
   * devices panel, reached over this tunnel) and only /devices/<id>/use is the account's.
   */
  const ACCOUNT_USE = /^\/devices\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\/use$/;
  function isAccountPath(pathname) {
    return pathname.indexOf("/client/") === 0 || ACCOUNT_USE.test(pathname);
  }

  scope.addEventListener("fetch", (event) => {
    const request = event.request;
    const url = new URL(request.url);
    if (url.origin !== scope.location.origin) return;
    const route = routeOf(url.pathname);
    if (route !== null) {
      // THE EDGE'S OWN, and it answers them itself: this worker's script, the client's hashed files, and
      // the client's own documents -- a top-level navigation under `/d/<id>/` is the EDGE's page (the
      // session page, the picker, the settings page), never loomd's. Everything else below a device -- a
      // frame's navigation, a fetch, an image, a stylesheet -- is the machine's.
      if (route.rest === "/" || isClientFile(route.rest) || isDocument(request)) return;
      event.respondWith(carried(event, route.id, route.rest + url.search));
      return;
    }
    if (isDocument(request)) return;
    // THE ACCOUNT'S OWN, to the NETWORK and nobody else's business (see isAccountPath above).
    if (isAccountPath(url.pathname)) return;
    event.respondWith(carriedForClient(event, url));
  });

  /**
   * THE DEVICE FROM THE WINDOW THAT ASKED. A page of the remote client is at `/d/<device>/...`, so the
   * client that made this request names the machine -- and a request from any other page of this origin
   * (the account page, a bookmark, a worker with no client) is handed to the network untouched.
   */
  async function carriedForClient(event, url) {
    const client = await clientOf(event.clientId);
    const own = client === null ? null : routeOf(new URL(client.url).pathname);
    if (own === null) return fetch(event.request);
    return await carried(event, own.id, url.pathname + url.search);
  }

  /** The window a request came from, or null: `clients.get` is not everywhere, and neither is `clientId`. */
  async function clientOf(id) {
    if (!id || typeof scope.clients.get !== "function") return null;
    try {
      return (await scope.clients.get(id)) || null;
    } catch {
      return null;
    }
  }

  /**
   * ONE REQUEST DOWN THE TUNNEL: the port of the window that holds this device, and the exchange on it.
   * A device whose holder does not answer is a 503 WITH A SENTENCE -- the one failure a person can act on.
   */
  async function carried(event, device, target) {
    const request = event.request;
    const headers = {};
    for (const name of FORWARDED) {
      const value = request.headers.get(name);
      if (value !== null) headers[name] = value;
    }
    const body = request.method === "GET" || request.method === "HEAD"
      ? null
      : await request.arrayBuffer();
    const port = await findHolder(device);
    if (port === null) {
      return new Response(
        "No open tab of this site holds the tunnel to this machine, so " + target +
          " cannot be asked.",
        { status: 503, headers: { "content-type": "text/plain; charset=utf-8" } },
      );
    }
    return answered(port, {
      t: "req",
      method: request.method,
      target: target,
      headers: headers,
      body: body,
      dest: request.destination,
    });
  }

  /** The port of the first window that holds THIS DEVICE on THIS WIRE, or null when none says so in time. */
  async function findHolder(device) {
    const windows = await scope.clients.matchAll({ type: "window", includeUncontrolled: true });
    return await new Promise((resolve) => {
      const ports = [];
      let done = false;
      const finish = (winner) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        for (const port of ports) if (port !== winner) port.close();
        resolve(winner);
      };
      const timer = setTimeout(() => finish(null), HOLD_MS);
      if (windows.length === 0) {
        finish(null);
        return;
      }
      for (const window of windows) {
        const channel = new MessageChannel();
        ports.push(channel.port1);
        channel.port1.onmessage = (message) => {
          if (message.data && message.data.t === "yes") finish(channel.port1);
        };
        window.postMessage({ t: "hold?", device: device, wire: WIRE }, [channel.port2]);
      }
    });
  }

  /** One request on the holder's port, as the Response the browser waits for; the body streams as it arrives. */
  function answered(port, ask) {
    return new Promise((resolve) => {
      let controller = null;
      let settled = false;
      const stream = new ReadableStream({
        start: (c) => {
          controller = c;
        },
        cancel: () => {
          port.postMessage({ t: "cancel" });
          port.close();
        },
      });
      const fail = (status, why) => {
        settled = true;
        resolve(
          new Response(why, {
            status: status,
            headers: { "content-type": "text/plain; charset=utf-8" },
          }),
        );
      };
      const headTimer = setTimeout(() => {
        if (settled) return;
        port.postMessage({ t: "cancel" });
        fail(504, "The tunnel did not answer in time.");
      }, HEAD_MS);
      port.onmessage = (message) => {
        const m = message.data || {};
        if (m.t === "head") {
          clearTimeout(headTimer);
          settled = true;
          const status = m.status || 502;
          // 204/205/304 CARRY NO BODY, and a Response with a stream for one is an error in a browser.
          const empty = status === 204 || status === 205 || status === 304;
          resolve(
            new Response(empty ? null : stream, {
              status: status,
              headers: new Headers(m.headers),
            }),
          );
          if (empty && controller) controller.close();
        } else if (m.t === "data" && m.buf) {
          if (controller) controller.enqueue(new Uint8Array(m.buf));
        } else if (m.t === "end") {
          if (controller) {
            try {
              controller.close();
            } catch {
              // already closed by a reader that gave up
            }
          }
        } else if (m.t === "error") {
          clearTimeout(headTimer);
          const why = m.why || "the tunnel failed";
          if (!settled) {
            fail(502, why + ".");
          } else if (controller) {
            try {
              controller.error(new Error(why));
            } catch {
              // already cancelled by the reader
            }
          }
        }
      };
      port.postMessage(ask);
    });
  }
})();
