// THE ONE MODULE BOTH SURFACES COMPILE IN - the tokens and the three renders they actually share, and
// nothing else.
//
// WHAT IT IS NOT. It is not a library a page LOADS: it is a module a BUILD compiles in. The client's page is
// one document with nothing to fetch, deliberately (`relay/peer/client_shell.ts`), so a module that could
// only be used by linking a file would be unusable there - and loomd's own page is served the same way, one
// inline sheet and one script, so that its own door works with no relay at all.
//
// AND WHAT IT IS NOT A PLACE FOR, which is the boundary: NO TRANSPORT AND NO ADMISSION. It takes what a
// session IS and never where it came from; the two surfaces are admitted differently - one by an
// account-signed client lease at the edge, the other by Door 1's pairing code - and a shared module that
// dialled a socket would make loomd's own page depend on the one service it is designed to work without.
export * from "./tokens.ts";
export * from "./render.ts";
