// THE ONE LITERAL THE SHELL AND THE SERVICE WORKER SHARE: which build they are.
//
// The worker outlives the page that registered it - a phone keeps a worker for weeks and a tab for minutes - so
// "the worker I am talking to is the worker this page was built with" is not a given, and a page and a worker
// from different builds speak different dialects of the wire in `sw.ts`. Both files import this and compare it:
// the worker says it in `hold?` and answers `build?` with it, the shell refuses a worker that differs.
//
// The value here is a PLACEHOLDER. `build.ts` bundles the worker and the shell with it, hashes the two bundles
// together (so a change to EITHER is a new build), and writes the hash over the placeholder in both outputs; the
// shipped files are therefore the only place the real id exists, and `tests/relay_subresources_test.ts` checks
// that both carry the same one and neither still holds the placeholder.
export const WORKER_BUILD = "__LOOM_WORKER_BUILD__";
