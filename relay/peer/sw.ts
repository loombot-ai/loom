// THE SERVICE WORKER: what makes a page that arrived through the tunnel able to LOAD things.
//
// The phone shell writes loomd's page into its own document, and from then on every URL that document names
// (a script, a module and the modules it imports, a stylesheet, an image, a font, a worker, an iframe) is
// fetched by the BROWSER, from the relay's origin - which knows nothing about loomd and answers any unknown path
// with the shell. This worker is what intercepts those requests and hands them to a window that holds the
// end-to-end tunnel, so the browser's own loaders get loomd's bytes and nothing in the page has to be rewritten.
//
// IT HOLDS NOTHING. The tunnel (keys, link, cookie jar, timers) lives in a window, because a worker is killed
// when it is idle - measured: a worker with an open WebSocket and a one second interval was gone within 90
// seconds of its last window closing - and the tunnel's heartbeat cannot live in a thing that is killed. So
// every request starts by asking which window can answer it, and a worker that was just restarted behaves
// exactly like one that was not.
//
// THE WIRE, per request, over MessageChannels (Safari has no transferable streams, so a body is a sequence of
// transferred ArrayBuffers):
//
//   page -> worker          {t:"build?"}  with a port: the worker answers {t:"build", id} - which build it is
//   worker -> every window  {t:"hold?", build}  with one port each; a window of the SAME build that holds a
//                           tunnel answers {t:"yes"}, and every other window says nothing
//   worker -> that window   {t:"req", method, target, headers, body, dest}   on the port of the first "yes"
//   window -> worker        {t:"head", status, headers}, then {t:"data", buf}..., then {t:"end"} or {t:"error", why}
//   worker -> window        {t:"cancel"}   the reader gave up (EventSource.close, a navigation away)
//
// ALL WINDOWS ARE ASKED AT ONCE, because the worker cannot know which one is the shell: Safari gives a frame's
// navigation no parent (`clientId` is empty, measured), and a window that is not a shell never answers. Asking
// one at a time would cost a timeout per request for every non-shell window that happens to come first.

import { WORKER_BUILD } from "./build_id.ts";

/** The parts of the worker's global scope this file uses; the DOM and worker typings cannot be loaded together. */
interface WindowClient {
  postMessage(message: unknown, transfer: Transferable[]): void;
}
interface MessageEventLike {
  readonly data: { t?: string } | null;
  readonly ports: readonly MessagePort[];
}
interface FetchEventLike {
  readonly request: Request;
  readonly clientId: string;
  respondWith(response: Promise<Response>): void;
}
interface WorkerScope {
  readonly location: Location;
  readonly clients: {
    matchAll(options: { type: string; includeUncontrolled: boolean }): Promise<WindowClient[]>;
    claim(): Promise<void>;
  };
  skipWaiting(): Promise<void>;
  addEventListener(type: "install" | "activate", handler: (event: ExtendableLike) => void): void;
  addEventListener(type: "fetch", handler: (event: FetchEventLike) => void): void;
  addEventListener(type: "message", handler: (event: MessageEventLike) => void): void;
}
interface ExtendableLike {
  waitUntil(work: Promise<unknown>): void;
}

// `self`, NOT `globalThis`, AND THE DIFFERENCE IS MEASURED: `edge_check.ts` runs these bytes through
// `new Function("self", "fetch", swBody)` and supplies ITS OWN scope object under the name `self` --
// exactly as `main.ts` does for the page's own shims ('the tests run these very bytes through
// `new Function`'). Binding to `globalThis` reached the REAL global instead, so this file registered
// `install`, `activate` and `fetch` where nothing was listening and reached none of the injected ones:
// `EDGE: the served script installs the listeners a worker needs - install=false activate=false fetch=false`.
// Rebuilt as `d/sw.js` it failed the same check while the hand-written file, which said `const scope =
// self`, passed it. In a real worker the two names are the same object, so this is the faithful one.
const scope = self as unknown as WorkerScope;

// WHICH BUILD, in both directions. A page and a worker from different builds speak different dialects of the
// wire below, and the worker outlives the page that registered it, so each side checks the other: the worker
// stamps every `hold?` and a shell answers only its own build's, and the shell asks `build?` before it trusts a
// worker with its page (`main.ts`). An old worker therefore finds no holder and answers 503 rather than
// handing a new shell a frame it cannot read.
scope.addEventListener("message", (event) => {
  const port = event.ports[0];
  if (event.data?.t === "build?" && port !== undefined) {
    port.postMessage({ t: "build", id: WORKER_BUILD });
  }
});

/** How long the windows have to say one of them holds a tunnel before the page is told none does. */
const HOLD_MS = 1500;

/**
 * How long a request the holder took may go without an answer's head. A holder whose link is down says "yes" at
 * once and then waits for the link, so this is the longest a page's load can hang on a tunnel that does not
 * return before it is told so.
 */
const HEAD_MS = 45_000;

/** The request headers a page's loader sets that mean something to loomd. Everything else is the browser's own. */
const FORWARDED = ["accept", "content-type", "range", "if-none-match", "if-modified-since"];

/**
 * THE PATHS THAT ARE THE RELAY'S, not loomd's: the shell itself, this worker and the files beside it, and the
 * tunnel endpoints (a WebSocket upgrade never reaches a worker, but a plain GET to one would). Every other path
 * on this origin is loomd's, which is why the relay's own names all live under one prefix.
 *
 * "/" IS THE EXCEPTION `goesToTunnel` MAKES, and it is why this function is not the whole answer: "/" is a page
 * loomd serves AND the address the shell itself is written at, and only the request's destination can say which
 * one is being asked for.
 */
export function isRelayPath(pathname: string): boolean {
  return pathname === "/" || pathname === "/index.html" || pathname.startsWith("/__loom/") ||
    pathname.startsWith("/d/");
}

/**
 * Does this request go down the tunnel? A TOP-LEVEL navigation does not: the relay answers it with the shell,
 * and the shell fetches the page itself, because a navigation is the one request no window is alive to
 * answer. A navigation of a frame does - the window that embeds it is alive and holds the tunnel.
 */
export function goesToTunnel(
  request: { url: string; mode: string; destination: string },
  own: string,
): boolean {
  const url = new URL(request.url);
  if (url.origin !== own) return false;
  // THE ONE RELAY NAME THAT IS ALSO A PAGE LOOMD SERVES, and the destination is what tells them apart. A
  // phone's bookmark is "/", the shell is written at "/", and loomd's own HOME PAGE is addressed "/" too - so
  // the same URL means two different documents. A TOP-LEVEL document navigation is the shell's (nothing else
  // may ever answer it; there is no window alive to do it). A FRAME's navigation to "/" is loomd's, exactly as
  // the app panel's frame names "/apps/<id>/" - and so is any subresource fetch of "/", which is what the
  // shell's own wrote-into-the-document days did by hand. Before the shell kept the page in a frame, a frame
  // asking for "/" got the SHELL, and the page it was supposed to show was inside the shell's own page.
  if (url.pathname === "/" || url.pathname === "/index.html") {
    return !(request.mode === "navigate" && request.destination === "document");
  }
  if (isRelayPath(url.pathname)) return false;
  return !(request.mode === "navigate" && request.destination === "document");
}

scope.addEventListener("install", (event) => event.waitUntil(scope.skipWaiting()));
scope.addEventListener("activate", (event) => event.waitUntil(scope.clients.claim()));
scope.addEventListener("fetch", (event) => {
  const request = event.request;
  if (!goesToTunnel(request, scope.location.origin)) return;
  event.respondWith(viaTunnel(event));
});

/** The port of the first window that holds a tunnel, or null when none says so in time. */
async function findHolder(): Promise<MessagePort | null> {
  const windows = await scope.clients.matchAll({ type: "window", includeUncontrolled: true });
  return await new Promise((resolve) => {
    const ports: MessagePort[] = [];
    const timer = setTimeout(() => finish(null), HOLD_MS);
    const finish = (winner: MessagePort | null): void => {
      clearTimeout(timer);
      for (const port of ports) if (port !== winner) port.close();
      resolve(winner);
    };
    if (windows.length === 0) finish(null);
    for (const window of windows) {
      const channel = new MessageChannel();
      ports.push(channel.port1);
      channel.port1.onmessage = (message: MessageEvent) => {
        if ((message.data as { t?: string }).t === "yes") finish(channel.port1);
      };
      window.postMessage({ t: "hold?", build: WORKER_BUILD }, [channel.port2]);
    }
  });
}

async function viaTunnel(event: FetchEventLike): Promise<Response> {
  const request = event.request;
  const url = new URL(request.url);
  const headers: Record<string, string> = {};
  for (const name of FORWARDED) {
    const value = request.headers.get(name);
    if (value !== null) headers[name] = value;
  }
  const body = request.method === "GET" || request.method === "HEAD"
    ? null
    : await request.arrayBuffer();
  const destination: string = request.destination;
  const framed = destination === "iframe" || destination === "frame";
  const port = await findHolder();
  if (port === null) {
    return new Response(
      "No open tab of this site holds the tunnel to your computer, so " + url.pathname +
        " cannot be loaded.",
      {
        status: 503,
        headers: { "content-type": "text/plain; charset=utf-8" },
      },
    );
  }
  return answered(port, {
    t: "req",
    method: request.method,
    target: url.pathname + url.search,
    headers,
    body,
    dest: destination,
  }, framed);
}

/** One request on the holder's port, as the Response the browser is waiting for; the body streams as it arrives. */
function answered(port: MessagePort, ask: unknown, framed: boolean): Promise<Response> {
  return new Promise((resolve) => {
    let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
    let settled = false;
    let first = framed;
    const stream = new ReadableStream<Uint8Array>({
      start: (c) => {
        controller = c;
      },
      cancel: () => {
        port.postMessage({ t: "cancel" });
        port.close();
      },
    });
    const fail = (status: number, why: string): void => {
      settled = true;
      resolve(
        new Response(why, { status, headers: { "content-type": "text/plain; charset=utf-8" } }),
      );
    };
    const headTimer = setTimeout(() => {
      if (settled) return;
      port.postMessage({ t: "cancel" });
      fail(504, "The tunnel did not answer in time.");
    }, HEAD_MS);
    port.onmessage = (message: MessageEvent) => {
      const m = message.data as {
        t: string;
        status?: number;
        headers?: Record<string, string>;
        buf?: ArrayBuffer;
        why?: string;
      };
      if (m.t === "head") {
        clearTimeout(headTimer);
        settled = true;
        const headers = new Headers(m.headers);
        const status = m.status ?? 502;
        // An HTML document of a frame gets the page-side socket shim in front of its first byte, so the frame's
        // WebSocket is the tunnel's: a frame's own network stack cannot dial the device.
        first = framed && (headers.get("content-type") ?? "").includes("text/html");
        if (first) headers.delete("content-length");
        const empty = status === 204 || status === 205 || status === 304;
        resolve(new Response(empty ? null : stream, { status, headers }));
        if (empty) controller?.close();
      } else if (m.t === "data" && m.buf !== undefined) {
        let bytes = new Uint8Array(m.buf);
        if (first) {
          bytes = withFrameShim(bytes);
          first = false;
        }
        controller?.enqueue(bytes);
      } else if (m.t === "end") {
        controller?.close();
      } else if (m.t === "error") {
        clearTimeout(headTimer);
        if (!settled) {
          fail(502, m.why ?? "The tunnel failed.");
        } else {
          try {
            controller?.error(new Error(m.why ?? "the tunnel failed mid-answer"));
          } catch {
            // already cancelled by the reader
          }
        }
      }
    };
    port.postMessage(ask);
  });
}

/** The tag that installs the tunnel's WebSocket in a frame, and where it goes: after <head>, never before the doctype. */
const FRAME_SHIM = '<script src="/__loom/frame.js"></script>';

/**
 * PUT THE SHIM IN THE FIRST CHUNK OF A FRAME'S DOCUMENT. After `<head>` when there is one, else after the doctype,
 * else in front: a tag before the doctype would put the document in quirks mode, which is a different page.
 *
 * The search runs on a single-byte reading of the chunk and the splice on the bytes themselves, so a multi-byte
 * character cut by the chunk's edge is carried through untouched rather than re-encoded as something else.
 */
export function withFrameShim(first: Uint8Array): Uint8Array<ArrayBuffer> {
  const text = new TextDecoder("latin1").decode(first);
  const at = /<head[^>]*>/i.exec(text) ?? /<!doctype[^>]*>/i.exec(text);
  const cut = at === null ? 0 : at.index + at[0].length;
  const tag = new TextEncoder().encode(FRAME_SHIM);
  const out = new Uint8Array(first.length + tag.length);
  out.set(first.subarray(0, cut), 0);
  out.set(tag, cut);
  out.set(first.subarray(cut), cut + tag.length);
  return out;
}
