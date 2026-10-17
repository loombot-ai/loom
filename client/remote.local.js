// THE CLIENT'S OWN REMOTE HALF, AND ON THIS BUILD IT IS NOTHING.
//
// WHAT CHANGED. This file used to be the file a LOCAL build SUBSTITUTED for `client/remote.js`, which was
// the remote client's whole reason for existing: the worker it answered and the tunnel it held, every line
// of it a static import of `relay/` (`PeerClient`, `PeerHttp`, the browser crypto). A build-time define
// cannot cut an import -- MEASURED 2026-10-14: building the local client with the branch defined away put
// `@noble` and the transport into `loomd/page_assets.json` anyway, 81,503 to 143,800 bytes of session
// page, because a module whose top level calls a function is not one a bundler may drop -- so the build
// CHOSE A FILE (`tools/page_build.ts`), and there were two builds.
//
// THE REMOTE ONE WAS RETIRED (2026-10-17): the relay no longer serves the artifact's documents or the
// service worker they went through, so `client/remote.js` -- the tunnel, the worker's wire, the slotted
// page's fill -- is gone with them, and there is ONE build. What was a substitution is now the file
// `client/panel.js` imports by name, and there is no second implementation of this half to drift from.
//
// WHY THE NAME STILL SAYS LOCAL: it says which half this is, and there is only the local one left. A
// rename to `remote.js` would be a name that promises a remote client this tree no longer has.
/**
 * Nothing, on a client served by loomd: there is no edge here, no worker to answer and no tunnel to hold
 * -- every request this page makes is its own origin's, and loomd answers it directly (`loomd/serve.ts`).
 */
export function startRemote() {}

/**
 * NOTHING IS DELAYED HERE: the holes `whenCarried` used to wait for were the EDGE's, and this page's
 * document was served by loomd, which filled them (`loomd/page_assets.ts` `servedPage`). A hook that ran
 * here would ask the machine for an answer it has already given.
 */
export function whenCarried() {}
