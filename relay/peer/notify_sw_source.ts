// THE PANEL'S PUSH RECEIVER - THE ONE FILE A NOTIFICATION REGISTRATION NAMES (card t20261110-051705-967a).
//
// IT MOVED HERE FROM THE ACCOUNT'S ORIGIN, AND THE MOVE IS THE WHOLE POINT. The owner's decision, 2026-11-10:
// "订阅搬到 relay 源" / "推送通知只在relay上" / "要不要也在 :7777 开一份订阅：不要" - one origin owns push, and
// it is `relay.loombot.ai`. The reason is the suppression rule in the push handler below: it asks `self.clients`
// WHO IS LOOKING, and a service worker can only see tabs of its OWN origin. The panel is never on the account's
// origin, so the account's worker answered "nobody is looking" for every person sitting in front of the panel -
// and a banner over a page a person is already reading is the noise that gets notifications switched off.
//
// WHAT MOVED AND WHAT DID NOT: the rule moved, it was not rewritten. `focused === true && visibilityState ===
// 'visible'` still needs BOTH, "when in doubt, show" is still the tie-break, and the three cases that must show
// are still named in the code. What is GONE is that file's `ALLOWED_ORIGINS` list: it existed because the
// payload's URL belongs to a different origin than the worker, and here the worker IS on the panel's origin.
// One origin, refused to anything else.
//
// WHY A SECOND REGISTRATION ON THIS ORIGIN RATHER THAN A THIRD LISTENER IN `/sw.js`. `/sw.js` is the worker
// that carries an app frame's assets down the tunnel (`relay/peer/sw_source.ts`), its scope is the whole origin
// and its contract is heavy; its subject is a frame, this file's is one event. ONE ORIGIN MAY HOLD SEVERAL
// REGISTRATIONS: a push event goes to the registration that OWNS the subscription, and `matchAll` with
// `includeUncontrolled` still sees every tab of the origin whatever this worker's own scope is. So this file is
// registered with scope `/client/` - its own directory, which needs no `Service-Worker-Allowed` header - and
// that is also what keeps it from ever becoming the network for `/d/<device>/`.
//
// AND THERE IS STILL NO `fetch` HANDLER, for the reason the account's worker gave and this one keeps: a worker
// that answers `fetch` becomes the network for every request in its scope, and neither push nor a press needs
// the network. A worker with no predecessor installs and activates by itself, so there is no `install` and no
// `activate` either - two listeners, and `tests/notify_switch_test.ts` counts them.
//
// WHAT THIS FILE DOES NOT DO: it does not decide what a notification says. The payload is the account's
// `{title, body, url, tag?}` (`apps/loom-account/src/webpush.ts` `PushPayload`), sealed by the only party
// that holds the key, and nothing else is read from it. An empty push is answered with a fixed sentence rather
// than with nothing at all: a push with no body is legal (RFC 8030) and is what a server that cannot seal one
// sends, and a worker that ignored it would leave a device woken for no visible reason.
//
// THE SOURCE IS A STRING IN THIS MODULE rather than a `.js` file imported as text, which is how this repository
// serves a worker script (`relay/peer/sw_source.ts` is the other one) and why the file a browser gets is the
// string a test can read. `apps/loom-relay/build.ts` minifies it and writes it to the asset layer.
import { SEAM } from "../seam.generated.ts";

/** THE PATH A BROWSER REGISTERS, and the one the panel's script names (`client/notify_switch.js`). Its value is
 * the seam's, because the asset layer that serves it and the registration that names it are two runtimes. */
export const NOTIFY_WORKER_PATH = SEAM.NOTIFY_WORKER_PATH;

/**
 * THE FILE, BYTE FOR BYTE. Written as lines and joined so that this module reads like the file it serves.
 *
 * THE ICON AND THE BADGE ARE THIS ORIGIN'S OWN FILES (`assets/icons/`): the account's worker named
 * `/icons/loombot.svg`, which does not exist here, and an icon that 404s is a banner with no mark on it.
 */
export const NOTIFY_WORKER_SOURCE: string = [
  "// relay.loombot.ai/client/notify-sw.js - THE PANEL'S PUSH RECEIVER. TWO LISTENERS, AND NO fetch HANDLER.",
  "//",
  "// THE SUPPRESSION RULE BELOW IS THE REASON THIS FILE LIVES ON THIS ORIGIN (card t20261110-051705-967a: one",
  "// origin owns push, and it is this one). It asks self.clients WHO IS LOOKING, and a service worker sees",
  "// only tabs of its own origin. The panel is always a tab of THIS origin, so this is the only file that can",
  "// answer 'is somebody already looking at the page this press would focus'.",
  "//",
  "// NO fetch HANDLER, DELIBERATELY: push needs two events and neither touches the network, and a worker that",
  "// answers fetch becomes the network for every request in its scope. The scope here is /client/ - this file's",
  "// own directory - so a second registration on this origin never becomes a second router.",
  "",
  "// A payload with no URL is one this file cannot place, and the settings address is the one page on this",
  "// origin that names nothing a person did not already ask for.",
  "var FALLBACK_URL = '/settings';",
  "var FALLBACK_TITLE = 'loom';",
  "var FALLBACK_BODY = 'Something needs your attention.';",
  "",
  "/** A string field of the payload, or the fallback when the field is missing or the wrong kind. */",
  "function text(value, fallback) {",
  "  return typeof value === 'string' && value !== '' ? value : fallback;",
  "}",
  "",
  "/** THE PUSH ITSELF. event.data is the sealed record the account made, once the browser has opened it. */",
  "self.addEventListener('push', function (event) {",
  "  var payload = {};",
  "  if (event.data) {",
  "    try {",
  "      payload = event.data.json();",
  "    } catch (error) {",
  "      payload = {};",
  "    }",
  "  }",
  "  var options = {",
  "    body: text(payload.body, FALLBACK_BODY),",
  "    icon: '/icons/loom-192.png',",
  "    badge: '/icons/loom-192.png',",
  "    tag: text(payload.tag, 'loom'),",
  "    data: { url: text(payload.url, FALLBACK_URL) }",
  "  };",
  "  // BEFORE SHOWING IT, ASK WHO IS LOOKING. THE ONLY PLACE IN THE WHOLE CHAIN THAT CAN KNOW: the machine that",
  "  // asked knows nothing about the person's screen, the account sealed a payload and stopped, and the push",
  "  // service only moved bytes. The machine asks nobody; it cannot.",
  "  //",
  "  // AND WHEN IN DOUBT, SHOW. One client that is both FOCUSED and VISIBLE means a person is on the page the",
  "  // press would focus, and a banner would be a second delivery of something they can already see. EVERY other",
  "  // case shows: no clients at all (a push into a closed browser), a tab that is visible but not focused",
  "  // (another window is in front - a person looking at something else, which is exactly when a banner is",
  "  // wanted), and a focused tab that is hidden (behind another tab, or an occluded window). Over-suppressing is",
  "  // the failure this must not have: the notification is the only way a parked agent reaches the person at all.",
  "  //",
  "  // includeUncontrolled IS WHAT MAKES A NARROW SCOPE WORK: the panel's tabs are at /d/<device>/ and /settings,",
  "  // which are outside /client/, and without it this worker would see no tab at all and show every banner.",
  "  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (tabs) {",
  "    var at;",
  "    for (at = 0; at < tabs.length; at++) {",
  "      if (tabs[at].focused === true && tabs[at].visibilityState === 'visible') return;",
  "    }",
  "    return self.registration.showNotification(text(payload.title, FALLBACK_TITLE), options);",
  "  }));",
  "});",
  "",
  "/**",
  " * THE PRESS: a tab already showing the URL is FOCUSED; a tab on this origin showing something else is",
  " * NAVIGATED to it (a product notification's URL is a session's, and a person pressing the banner means that",
  " * session); and with no tab at all the window is OPENED.",
  " *",
  " * ONE ORIGIN PASSES THE CHECK. A payload is sealed by the service, and a worker that opened whatever URL it",
  " * was handed would be a redirect a page could ask for. The account's worker needed a list of two origins",
  " * because the panel was not its own; this one needs none - anything that is not this origin lands on",
  " * FALLBACK_URL.",
  " */",
  "self.addEventListener('notificationclick', function (event) {",
  "  event.notification.close();",
  "  var asked = event.notification.data && typeof event.notification.data.url === 'string'",
  "    ? event.notification.data.url",
  "    : FALLBACK_URL;",
  "  var target = new URL(asked, self.location.origin);",
  "  if (target.origin !== self.location.origin) target = new URL(FALLBACK_URL, self.location.origin);",
  "  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (tabs) {",
  "    var at;",
  "    for (at = 0; at < tabs.length; at++) {",
  "      if (tabs[at].url === target.href && typeof tabs[at].focus === 'function') return tabs[at].focus();",
  "    }",
  "    for (at = 0; at < tabs.length; at++) {",
  "      if (typeof tabs[at].navigate === 'function') {",
  "        return tabs[at].navigate(target.href).then(function (page) {",
  "          return page && typeof page.focus === 'function' ? page.focus() : undefined;",
  "        });",
  "      }",
  "      if (typeof tabs[at].focus === 'function') return tabs[at].focus();",
  "    }",
  "    return self.clients.openWindow(target.href);",
  "  }));",
  "});",
  "",
].join("\n");
