// THE CLIENT'S OWN DOCUMENT: THE ONE ADDRESS THIS EDGE SERVES A PAGE AT.
//
// WHAT LIVED HERE, AND WHY IT IS GONE. This file was the edge's own half of the REMOTE CLIENT: the
// artifact's three documents at `/`, `/a/<id>` and `/settings`, their hashed files under `/__loom/`, the
// service worker served at `/__loom/sw.js`, and the file map that decided which of them a request was.
// ALL OF THAT WAS RETIRED (2026-10-17, the old-path retirement this file's git history names): the relay
// serves ONE document and one socket beside it now, and the classification behind the removal is in that
// commit -- the served page and the worker its calls went through are ONE retirement, because the page
// refuses to start without the registration.
//
// WHAT DID NOT GO. loomd's OWN page is built from the SAME `client/` sources and is served by loomd at its
// own door; no phase of this design retires it, and the routes it calls are its own (the head of
// `tests/relay_migration_test.ts` keeps that list).
//
// WHAT IS LEFT: two strings, and the argument that they are NOT one string.

/**
 * THE CLIENT'S OWN DOCUMENT, WHICH THIS EDGE SERVES AT A ROUTE OF ITS OWN (`index.ts` `clientPage`).
 * THE TWO STRINGS ARE NOT THE SAME STRING, and here the difference is the whole reason the route exists.
 *
 * `CLIENT_PAGE_PATH` IS THE URL, AND IT IS A DIRECTORY. An asset layer canonicalises an index file to its
 * directory, so the address a browser has for `assets/client/index.html` is `/client/`, and the file's own
 * path is a 307 to it where an asset layer answers at all (MEASURED: `relay/worker/new_page_check.ts`,
 * which asks both spellings of the committed artifact under `wrangler dev`). A second route for the file
 * name would be a second door to one document, answering an address no person types.
 *
 * `CLIENT_PAGE_ASSET` IS THE FILE, spelled the way the asset layer holds it under the `[assets] directory`
 * line in `wrangler.toml`, and it is the file `relay/peer/build.ts` writes on disk (`CLIENT_PAGE_OUT`).
 * The Worker cannot be handed the file itself: `run_worker_first` sends every path here first, so the bytes
 * are read through `env.ASSETS` -- and it is the ONLY asset this edge reads now that the worker script and
 * the artifact are gone.
 */
export const CLIENT_PAGE_PATH = "/client/";
export const CLIENT_PAGE_ASSET = "/client/index.html";
