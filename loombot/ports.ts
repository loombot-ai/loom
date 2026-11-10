// THE DEFAULT PORT, NAMED ONCE (2026-11-10, card t20261110-214539-c416).
//
// 7777 used to be written twice: `loombot/serve.ts` parsed `--port` with it as the fallback, and the usage
// text spelled it out. With a server's identity now derived from `(deviceKey, port)`, the number is not merely
// a default any more - it is the port the DEFAULT SERVER's id is made from, and two spellings of it are two
// identities for one server. So it lives here, and the identity derivation still treats it as an ordinary
// port: there is no carve-out, no persisted id, and nothing special about 7777 beyond being the number a
// person gets when they name none.
//
// WHY NOT IN `relay/`: that directory is bundled into the relay's Worker (`apps/loom-relay/deno.json` maps
// `loom/` at the checkout), and a Worker has no listening port of its own to default.

export const DEFAULT_PORT = 7777;
