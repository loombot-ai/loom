// THE LOCAL BUILD'S `remote.js`, and the only reason it exists: THE REMOTE HALF'S IMPORTS CANNOT BE CUT BY A
// DEFINE.
//
// `client/remote.js` is the remote client's whole reason for existing (the worker it answers and the tunnel
// it holds), and every line of it is a static import of `relay/` -- `PeerClient`, `PeerHttp`, the browser
// crypto. A build-time define can only remove a BRANCH, and an import is not a branch: MEASURED 2026-10-14,
// building the local client with the branch defined away -- the define `LOOM_REMOTE`, which this replaced
// and which is gone -- put `@noble` and the transport into `loomd/page_assets.json` anyway, 81,503 to
// 143,800 bytes of session page, because a module whose top level calls a function is not one a bundler may
// drop.
//
// So the build does not cut a branch, it CHOOSES A FILE (`tools/page_build.ts` `localRemote`, and the
// argument is there in full): the remote pass bundles `client/remote.js`, and this one is what the local
// pass gets. It is the whole difference between the two clients on this side, and it is one function in the
// build rather than a rule every later edit to the remote half has to remember.
/**
 * Nothing, on a client served by loomd: there is no edge here, no worker to answer and no tunnel to hold --
 * every request this page makes is its own origin's, and loomd answers it directly (`loomd/serve.ts`).
 */
export function startRemote() {}

/**
 * THE SAME NAME AS THE REMOTE CLIENT'S, and it has to exist: the build CHOOSES this file in `remote.js`'s
 * place (`tools/page_build.ts` `localRemote`), so a name one build exports and the other does not is a
 * bundle that fails at load -- and `client/panel.js` calls this one on every build (`provLoad`).
 *
 * NOTHING IS DELAYED HERE: the holes `whenCarried` waits for are the EDGE's, and this page's document was
 * served by loomd, which filled them (`loomd/page_assets.ts` `servedPage`). A hook that ran here would ask
 * the machine for an answer it has already given.
 */
export function whenCarried() {}
