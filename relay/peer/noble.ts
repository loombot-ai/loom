// THE THREE PIECES OF `@noble` THE TUNNEL NEEDS, IN ONE MODULE A BROWSER BUILD CAN REACH.
//
// WHY THIS EXISTS. `relay/peer_crypto.ts` imports three bare specifiers, and a bare specifier is not
// something every bundler can resolve: `deno bundle` reads the project's import map (so the phone's page
// gets them from the same `deno.lock` as everything else), while the CLIENT's build is esbuild over
// `client/`, which resolves relative paths and nothing else. This module is the seam between the two: it
// names the three specifiers ONCE, `deno bundle` flattens it (`relay/peer/noble.js`, committed), and
// `tools/page_build.ts` aliases those three specifiers at that file -- so the client's bundle gets THE SAME
// BYTES the phone's does, from the same lock file, rather than a second implementation of the same cipher.
//
// IT IS NOT A SECOND COPY OF ANYTHING: it has no code of its own, the file beside it is the bundler's output
// for exactly these three names, and `tests/remote_holder_test.ts` re-runs that bundler and byte-compares.
export { chacha20poly1305 } from "@noble/ciphers/chacha.js";
export { hkdf } from "@noble/hashes/hkdf.js";
export { sha256 } from "@noble/hashes/sha2.js";
