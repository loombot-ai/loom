// THE ONE LITERAL THE PHONE'S SHELL CARRIES: which build it is.
//
// ONE READER, AND IT USED TO BE TWO. `relay/peer/main.ts` (the phone's shell) reads this and refuses a
// service worker of another build: a worker outlives the page that registered it - a phone keeps a worker
// for weeks and a tab for minutes - and a page and a worker from different builds spoke different dialects
// of the wire in `sw.ts`. THE WORKER WENT WITH THE REMOTE CLIENT (2026-10-17): nothing answers `build?` any
// more, and what is left is the shell's own name for the build it was made in.
//
// The value here is a PLACEHOLDER. `build.ts` bundles the shell with it, hashes the bundles it made TOGETHER
// (so a change to either is a new build), and writes the hash over the placeholder in the outputs; the
// shipped files are therefore the only place the real id exists, and `tests/relay_subresources_test.ts`
// checks that every artifact of the family carries the same one and none still holds the placeholder.
export const WORKER_BUILD = "__LOOM_WORKER_BUILD__";
