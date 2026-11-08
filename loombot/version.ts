/**
 * WHAT A CLIENT MAY RELY ON — one list, named for BEHAVIOUR, never for a version number.
 *
 * THE PROBLEM THIS SOLVES (`Xiaohu, 2026-10-13`): the remote client is served from the edge and is always the
 * newest release, while a loombot on someone's machine can be months old. The client therefore has to ask what
 * it is talking to BEFORE it trusts anything — and a version number is the wrong answer to that question,
 * because numbers drift: "v3" says nothing about whether `devices.revoke` is there, and two forks can both
 * call themselves v3. A NAME is what a client can actually test for: "I need `devices.revoke`".
 *
 * THE NAMES ARE BEHAVIOURS, NOT URLS. A route can be renamed, split or served by a different handler and the
 * behaviour is the same; a name pinned to `/apis/devices/revoke` would force this list to change for a reason no
 * client cares about. Every name below is justified by calls the SHIPPED client already makes (measured
 * 2026-10-13 by grep over `client/`), so the list describes today rather than an intention.
 *
 * IT GROWS AND NEVER SHRINKS *in meaning*: a name is added when a client needs something new, and a name is
 * REMOVED only when no supported client can want it — because removal is what "too old to bind" is made of.
 * There is one other place this contract is read: the account service decides whether a loombot is allowed to
 * bind at all, and it holds the MINIMUM (what it requires) rather than this list (what this machine has).
 * That duplication is deliberate and each half has its own test — see `docs/client-split-step2.md`.
 *
 * IT IS NOT A SECRET. Someone who can reach this route can already read the client that will call it, and the
 * route must answer a browser that has no session yet (that is the whole point), so it sits ABOVE the cookie
 * guard beside `/theme.css` — for the same reason: a capability list is not a credential.
 */

/** Bumped only for a change no capability name can express — a re-wording of the wire, not a new power. */
export const PROTOCOL = 1;

/**
 * The behaviours a client may rely on. Sorted, and asserted so: a list that reorders itself would make two
 * loombots with identical powers advertise different JSON, and the diff would be noise.
 */
export const CAPABILITIES: readonly string[] = [
  // This machine can be signed in (bound to an account) and signed out (`/account/bind|unbind`, the panel).
  "account.bind",
  // An embedded app can be reached and its own assets served (`/app/*`, `client/pages/*.js`).
  "apps.embedded",
  // A turn can be sent to a session and read back as it streams (`/apis/sessions`, `/ws`, `client/conversation.js`).
  "chat.turn",
  // The devices on this machine's account can be listed and revoked (`/devices*`, the settings page).
  "devices.list",
  // A file can be uploaded and a page shown (`uploadUrl()`, `/shown/…`, `client/conversation.js`).
  "files.share",
  // The panel the browser is looking at can be closed from inside it (`/apis/close`, `client/panel.js`).
  "panel.close",
  // Provider entries can be read, saved, defaulted and deleted (`/provider*`, the settings page).
  "settings.provider",
];
