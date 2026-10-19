// THE THREE CRYPTO PRIMITIVES THE TUNNEL NEEDS, AS ONE ENTRY `deno bundle` CAN RESOLVE.
//
// WHY THIS FILE HAS TO EXIST. `relay/peer_crypto.ts` imports `@noble/ciphers/chacha.js` and two `@noble/hashes`
// paths, and `deno.json` declares both as JSR (`jsr:@noble/ciphers@^2`). The CLIENT's bundle is built by
// esbuild, which is a Node tool and reads no import map, so it cannot resolve a bare `@noble/...` at all
// (measured 2026-10-17: `Could not resolve "@noble/ciphers/chacha.js"`).
//
// SO DENO RESOLVES IT AND esbuild IS HANDED THE ANSWER: `tools/client_build.ts` runs `deno bundle` over this
// file into its scratch directory and points the three specifiers at the result with `alias`. The retired
// remote build did the same thing with a COMMITTED `relay/peer/noble.js`; this is the same recipe with the
// generated file kept out of the tree (`renderBuild(scratch)`, which did this for the phone's own page, went
// with that page on 2026-10-19).
//
// The exports are exactly the names `peer_crypto.ts` asks for, so the substitution is one file for three
// specifiers and the bytes are the same ones a `deno bundle` produces anywhere - not a second implementation
// of the same cipher.
export { chacha20poly1305 } from "@noble/ciphers/chacha.js";
export { hkdf } from "@noble/hashes/hkdf.js";
export { sha256 } from "@noble/hashes/sha2.js";
