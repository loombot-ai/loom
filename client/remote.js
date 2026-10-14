// THE HALF ONLY A CLIENT SERVED BY THE EDGE RUNS, and the reason there are two builds at all.
//
// `LOOM_REMOTE` is a build-time define (`tools/page_build.ts` `defines`): the LOCAL client is built with
// `false` and the branch below -- and everything only it reaches -- is gone from the bytes a loomd serves.
// The REMOTE client is built from THESE SAME SOURCES with `true`, so the two are one program with one
// difference, which is the whole point of the split (docs/client-split.md): a bug fixed here is fixed in
// the copy every phone is running on its next load, without touching a single loomd.
//
// WHAT IT IS FOR: the client served from the edge is at `/d/<device>/...` on a host that is NOT the
// machine holding the data, so its requests must be carried down the tunnel. They are carried by a
// SERVICE WORKER at the edge, for one reason this file cannot get around: a service worker is the only
// thing a browser lets an origin put in front of its own fetches.
//
// **SCOPE `/`, NOT `/d/` — MEASURED THE HARD WAY** (2026-10-13, by the edge work, after this comment
// claimed otherwise): the client's paths are of TWO kinds. One is derived from the page's own URL
// (`base = location.pathname`, which is why that half already reads as prefix-shaped), and those ARE
// inside `/d/`. The other is ROOT-ABSOLUTE — `authedFetch("/sessions")`, `"/provider"`, `"/close"`,
// `"/devices"`, the app URLs — and a worker registered at `/d/sw.js` can NEVER see them: a service
// worker's maximum scope is its own directory. So the edge serves this script WITH
// `Service-Worker-Allowed: /` (the trick `relay/worker/assets/_headers` already uses for `/__loom/*`)
// and registers it at scope `/`. Two more places in the client assume their paths ARE the origin's
// (`HERE`'s `/a/` test and `provOnSettings`'s `/settings` test) and are the client's own half of this
// work, not the edge's.
//
// THE WORKER ITSELF IS NOT IN THIS BUILD. It is served by the edge (`/d/sw.js`, scope `/`, one copy for
// every device) and it lives with the relay that owns that origin; it is installed in the step that puts
// this client on the edge (docs/client-split-step2.md, 2d). What is here is this side of the bargain: a
// client that asks for it, and only when it is the remote one.
export function startRemote() {
  if (!LOOM_REMOTE) return;
  if (typeof navigator === "undefined" || navigator.serviceWorker === undefined) return;
  // `/d/` and NOT `/d/<device>/`: a service worker may only take a scope at or below its own path, and one
  // copy has to cover every device the person is looking at. Which device a request is for is in the
  // request's own URL, which is what the worker reads.
  // SCOPE `/`, AND THE HEADER THAT ALLOWS IT: the client's root-absolute paths are outside `/d/` (see the
  // longer note at the top), and the worker has to see them to carry them down the tunnel. The edge must
  // send `Service-Worker-Allowed: /` with this file, or the browser refuses the registration outright.
  navigator.serviceWorker.register("/d/sw.js", { scope: "/" }).catch(function () {
    /* the tunnel is still usable without it: the page falls back to the relay's own framing */
  });
}
