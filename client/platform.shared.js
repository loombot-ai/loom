// THE PLATFORM'S SHARED RULES - the spelling BOTH platform files must answer the same way.
//
// WHY THIS FILE EXISTS, AND WHY NEITHER PLATFORM FILE IMPORTS THE OTHER. There is one page and two homes:
// `client/platform.js` is the LOCAL CLIENT's platform, `client/platform.relay.js` is the RELAY CLIENT's, and a
// BUILD decides which of them `./platform.js` means (`tools/client_build.ts` `PLATFORM_SEAM`, an `onResolve`
// plugin, because esbuild's `alias` matches package names rather than relative paths). So the relay file
// cannot import `./platform.js`: the substitution is applied before a byte is emitted, so that import would
// resolve to the relay file ITSELF. And it would be wrong even if it resolved - the stub's no-ops are pieces
// this build must not carry, which is the measurement the seam exists for (2026-10-14: with the branch cut by
// a `define`, the relay transport still landed in the local build, 81,503 -> 143,800 bytes).
//
// WHAT IS NOT HERE IS THE POINT OF THE SPLIT, and it is most of both files. Where a request goes, what renews
// a session, whether a link can be dead under a socket that says OPEN, whether there is an account to name:
// those are the two homes' DIFFERENCES, and each file answers its own. A no-op in the stub standing where the
// relay does work is not duplication - it is the local home's honest answer.
//
// WHAT IS HERE IS A RULE, and a rule is the thing that cannot be answered per home. Its wrong answer is not a
// missing feature but a page that navigates to nothing, or a socket the browser refuses to open - and a rule
// written once in each file is a rule that gets fixed in ONE of them. Both of the functions below were
// spelled, verbatim, twice until 2026-11-08 (card t20261107-235135-2747), and
// `tests/client_platform_shared_test.ts` now holds the two homes together on each of them.
//
// NOTHING HERE MAY REACH `relay/` (or any `.ts`): this module is in the LOCAL CLIENT's graph too, and that
// graph carries no relay transport - `client/AGENT.md`, and `tools/page_build.ts` asserts the rule.

/**
 * A SESSION ID AS A PATH SEGMENT, or `""` when the id is not one (card t20261024-034422-d92f).
 *
 * THE EMPTY STRING IS THE REFUSAL, AND IT IS NOT AN ADDRESS: every caller checks it before the value becomes
 * an `href` or a `history.pushState`, and it is what a caller that forgets gets - where `null` would
 * concatenate into `"null/upload"`. It is not a throw, because one caller is a click handler
 * (`client/conversation.js` `switchTo`) where an exception is a press that does nothing and says nothing.
 *
 * WHAT IT WAS BEFORE: `encodeURIComponent(id)` alone, and `encodeURIComponent(undefined)` is the STRING
 * "undefined" - so `/a/undefined` and `/s/undefined` were minted for a page that named no session, 17 times in
 * one day of the relay's traffic. Both homes spelled the guard, and this is the guard.
 */
export function sessionSegment(id) {
  if (typeof id !== "string" || id === "") return "";
  return encodeURIComponent(id);
}

/**
 * THE SEGMENT A CONVERSATION IS ADDRESSED UNDER, ON BOTH HOMES, AND THE ONE SPELLING AN ID HAS.
 *
 * ONE SESSION HAS ONE SPELLING AND TWO PREFIXES:
 *   the MACHINE   `/session/<id>`  - loombot's own route, and what the machine answers.
 *   the RELAY     `/session/<id>`  - below a server's mount, so the whole address is
 *                                    `/server/<id>/session/<id>` (`relay/seam.ts` `SERVER_MOUNT`).
 *
 * THE MACHINE'S SEGMENT WAS `/a/` (AGENT) AND IS `session` NOW (2026-11-16; owner, 2026-11-11: one word).
 * So the machine's vocabulary and the relay's meet in exactly ONE place, and that place is `machinePath`
 * (`client/platform.relay.js`) - which now drops the mount and swaps NO word. That is the whole point of the
 * rename: one translation in one place became no translation at all. NO ALIAS AND NO REDIRECT: `/a/...` is
 * loombot's own 404 now, so a bookmark on one is a page that is gone.
 *
 * THE RELAY'S SPELLING WAS `/s/<id>` UNTIL 2026-11-16 (owner, 2026-11-11: words, not abbreviations) and the
 * BARE `/s/<session>` - no server in the address - IS DELETED WITH IT rather than deprecated. That spelling
 * named no machine at all: a page opened on it could not tell which machine it was for, because the id was in
 * no store (`relay/peer/credential.ts` `deviceFromPanelPath` is the only way a page learns it). Nothing
 * mints it any more, and the relay no longer answers it (it is the origin's own 404).
 *
 * WHY ONE FUNCTION AND NOT TWO PATH TESTS. `client/panel.js` (`HERE`) and `client/conversation.js`
 * (`sessionAt`) each asked this question with a `slice(3)`, because `/a/` and `/s/` were both three characters
 * and then the id. There is ONE spelling now and it is nine, so the offset cannot be a reader's to remember -
 * and a rule answered differently on two homes is a page that thinks it is showing a session it is not.
 */
export const SESSION_SEGMENT = "session";
/** THE ONE SESSION PREFIX, on both homes: one segment and a slash. */
export const SESSION_PREFIX = "/" + SESSION_SEGMENT + "/";

/**
 * THE SESSION A PATH NAMES, on either home, or `""` when it names none.
 *
 * `path` IS ALREADY THE PAGE'S OWN PATH (`panel.js` `pagePath` takes the relay's server pair off), so this
 * reads the ONE spelling there is. It used to read two, and the machine's was `/a/` (AGENT) until 2026-11-16.
 * The empty string is the refusal, exactly as in `sessionSegment` above: every caller checks it before the
 * value becomes an address.
 */
export function sessionInPath(path) {
  if (path.indexOf(SESSION_PREFIX) !== 0) return "";
  return decodeURIComponent(path.slice(SESSION_PREFIX.length));
}

/**
 * THE URL A CONVERSATION SOCKET IS OPENED AT, FOR THE ADDRESS THE DOCUMENT CAME FROM.
 *
 * `path` IS THE CALLER'S, and the two homes pass different ones on purpose: the local page asks for its own
 * mount (`contentBase() + "/ws"`, which loombot serves), the relay page asks for the MACHINE path of the same
 * request (`machinePath(path)`, because the relay is not the machine). What must NOT differ is the address the
 * browser is handed, and its one trap is the scheme: a `ws://` socket opened from an `https://` page is
 * blocked as mixed content, so a loombot behind TLS (a reverse proxy, tailscale serve, a Cloudflare tunnel -
 * how a phone reaches one) would load the page and then never connect. The scheme follows the PAGE, in both
 * homes, from this one line.
 */
export function socketUrl(path) {
  const scheme = location.protocol === "https:" ? "wss://" : "ws://";
  return scheme + location.host + path;
}
