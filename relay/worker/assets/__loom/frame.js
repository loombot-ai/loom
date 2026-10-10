// Runs first in every frame the service worker serves out of the tunnel (`relay/peer/sw.ts` puts the tag in).
//
// A frame's scripts, styles and fetches reach loomd through the worker with nothing done here, but a WebSocket
// is the one thing a worker cannot answer: the browser owns the handshake, and the relay's origin has no
// device behind it. The window that holds the tunnel keeps a WebSocket class of its own (`loomTunnelWebSocket`
// in `relay/peer/main.ts`), and a same-origin frame can simply use it. The URL is resolved against THIS frame's
// address, because the class would otherwise resolve a relative one against its owner's.
//
// Plain script and not a module, and not inlined by the worker: it has to run before the page's own scripts,
// and a module is deferred.
(() => {
  const tunnel = globalThis.parent?.loomTunnelWebSocket;
  if (typeof tunnel !== "function") return;
  const framed = function (url, protocols) {
    return new tunnel(new URL(String(url), location.href).href, protocols);
  };
  for (const name of ["CONNECTING", "OPEN", "CLOSING", "CLOSED"]) framed[name] = tunnel[name];
  globalThis.WebSocket = framed;
  globalThis.loomTunnelWebSocket = framed;
})();
