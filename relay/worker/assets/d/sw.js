/* loom-relay-page-bundle build=a485993a129c774c - built by `deno run -A relay/peer/build.ts`; do not edit by hand */
(() => {
  // relay/peer/build_id.ts
  var WORKER_BUILD = "a485993a129c774c";

  // relay/protocol.ts
  var MAX_PAYLOAD_BYTES = 1 << 20;
  var EMPTY = new Uint8Array(0);

  // relay/admission.ts
  var ADMISSION_INFO = new TextEncoder().encode("loom relay admission v1");

  // relay/device_url.ts
  function deviceInPath(pathname) {
    if (!pathname.startsWith("/d/")) return null;
    const rest = pathname.slice(3);
    const cut = rest.indexOf("/");
    const id = cut === -1 ? rest : rest.slice(0, cut);
    return id === "" ? null : id;
  }
  function pathBelowDevice(pathname) {
    const device = deviceInPath(pathname);
    if (device === null) return pathname;
    const rest = pathname.slice(3 + device.length);
    return rest === "" ? "/" : rest;
  }

  // relay/peer/sw.ts
  var scope = self;
  scope.addEventListener("message", (event) => {
    const port = event.ports[0];
    if (port === void 0) return;
    if (event.data?.t === "build?") port.postMessage({
      t: "build",
      id: WORKER_BUILD
    });
    if (event.data?.t === "wire?") port.postMessage({
      t: "wire",
      wire: WIRE
    });
  });
  var WIRE = 1;
  var HOLD_MS = 1500;
  var HEAD_MS = 45e3;
  var FORWARDED = [
    "accept",
    "content-type",
    "range",
    "if-none-match",
    "if-modified-since"
  ];
  function isRelayPath(pathname) {
    return pathname === "/" || pathname === "/index.html" || pathname.startsWith("/__loom/") || pathname.startsWith("/d/");
  }
  function goesToTunnel(request, own) {
    const url = new URL(request.url);
    if (url.origin !== own) return false;
    if (url.pathname === "/" || url.pathname === "/index.html") {
      return !(request.mode === "navigate" && request.destination === "document");
    }
    if (deviceInPath(url.pathname) !== null) return true;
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
  async function findHolder(device) {
    const windows = await scope.clients.matchAll({
      type: "window",
      includeUncontrolled: true
    });
    return await new Promise((resolve) => {
      const ports = [];
      const timer = setTimeout(() => finish(null), HOLD_MS);
      const finish = (winner) => {
        clearTimeout(timer);
        for (const port of ports) if (port !== winner) port.close();
        resolve(winner);
      };
      if (windows.length === 0) finish(null);
      for (const window of windows) {
        const channel = new MessageChannel();
        ports.push(channel.port1);
        channel.port1.onmessage = (message) => {
          if (message.data.t === "yes") finish(channel.port1);
        };
        window.postMessage({
          t: "hold?",
          build: WORKER_BUILD,
          wire: WIRE,
          device
        }, [
          channel.port2
        ]);
      }
    });
  }
  async function viaTunnel(event) {
    const request = event.request;
    const url = new URL(request.url);
    const headers = {};
    for (const name of FORWARDED) {
      const value = request.headers.get(name);
      if (value !== null) headers[name] = value;
    }
    const body = request.method === "GET" || request.method === "HEAD" ? null : await request.arrayBuffer();
    const destination = request.destination;
    const framed = destination === "iframe" || destination === "frame";
    const device = deviceInPath(url.pathname);
    const port = await findHolder(device);
    if (port === null) {
      return new Response("No open tab of this site holds the tunnel to your computer, so " + url.pathname + " cannot be loaded.", {
        status: 503,
        headers: {
          "content-type": "text/plain; charset=utf-8"
        }
      });
    }
    return answered(port, {
      t: "req",
      method: request.method,
      target: pathBelowDevice(url.pathname) + url.search,
      headers,
      body,
      dest: destination
    }, framed);
  }
  function answered(port, ask, framed) {
    return new Promise((resolve) => {
      let controller = null;
      let settled = false;
      let first = framed;
      const stream = new ReadableStream({
        start: (c) => {
          controller = c;
        },
        cancel: () => {
          port.postMessage({
            t: "cancel"
          });
          port.close();
        }
      });
      const fail = (status, why) => {
        settled = true;
        resolve(new Response(why, {
          status,
          headers: {
            "content-type": "text/plain; charset=utf-8"
          }
        }));
      };
      const headTimer = setTimeout(() => {
        if (settled) return;
        port.postMessage({
          t: "cancel"
        });
        fail(504, "The tunnel did not answer in time.");
      }, HEAD_MS);
      port.onmessage = (message) => {
        const m = message.data;
        if (m.t === "head") {
          clearTimeout(headTimer);
          settled = true;
          const headers = new Headers(m.headers);
          const status = m.status ?? 502;
          first = framed && (headers.get("content-type") ?? "").includes("text/html");
          if (first) headers.delete("content-length");
          const empty = status === 204 || status === 205 || status === 304;
          resolve(new Response(empty ? null : stream, {
            status,
            headers
          }));
          if (empty) controller?.close();
        } else if (m.t === "data" && m.buf !== void 0) {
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
            }
          }
        }
      };
      port.postMessage(ask);
    });
  }
  var FRAME_SHIM_BODY = [
    "(() => {",
    "  const tunnel = globalThis.parent?.loomTunnelWebSocket;",
    "  if (typeof tunnel !== 'function') return;",
    "  const framed = function (url, protocols) {",
    "    return new tunnel(new URL(String(url), location.href).href, protocols);",
    "  };",
    "  for (const name of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED']) framed[name] = tunnel[name];",
    "  globalThis.WebSocket = framed;",
    "  globalThis.loomTunnelWebSocket = framed;",
    "})();"
  ].join("\n");
  var FRAME_SHIM = "<script>" + FRAME_SHIM_BODY + "<\/script>";
  function withFrameShim(first) {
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
})();
