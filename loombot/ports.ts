// THE DEFAULT PORT, NAMED ONCE. A server's identity is derived from `(deviceKey, port)`, so the number is not
// merely a default - it is the port the DEFAULT SERVER's id is made from, and two spellings of it are two
// identities for one server. So it lives here, and the identity derivation treats it as an ordinary
// port: there is no carve-out, no persisted id, and nothing special about 7777 beyond being the number a
// person gets when they name none.
//
// WHY NOT IN `relay/`: that directory is bundled into the relay's Worker (`apps/loom-relay/deno.json` maps
// `loom/` at the checkout), and a Worker has no listening port of its own to default.

export const DEFAULT_PORT = 7777;
