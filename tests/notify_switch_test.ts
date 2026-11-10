/**
 * PUSH BELONGS TO ONE ORIGIN, AND THIS FILE IS WHAT HOLDS THE TWO HALVES OF IT TOGETHER (card t20261110-051705-967a).
 *
 * THE OWNER'S DECISION, 2026-11-10: "订阅搬到 relay 源" / "推送通知只在relay上" / "要不要也在 :7777 开一份订阅：不要".
 * Two files carry it, and neither is the account's any more:
 *
 *   relay/peer/notify_sw_source.ts   the push receiver, served at `/client/notify-sw.js`, registered by the panel
 *   client/notify_switch.js          the switch in the settings sheet, and everything a press does
 *
 * AND THE ONE CLAIM UNDER BOTH is the rule the account's worker was built around and could not apply: a service
 * worker sees only tabs of its OWN origin. The panel is never on the account's origin, so `clients.matchAll` there
 * answered "nobody is looking" for every person sitting in front of the panel. THIS IS WHY THE RULE MOVED RATHER THAN
 * BEING REWRITTEN, and the assertions below say "moved" precisely: `focused === true && visibilityState ===
 * 'visible'`, both halves, with "when in doubt, show" as the tie-break.
 *
 * WHAT A TEST CANNOT SAY, SAID HERE SO IT IS NOT MISTAKEN FOR COVERAGE: whether a browser really dispatches a push to
 * a registration at a narrow scope with `includeUncontrolled` seeing the panel's tabs. That is a real Chrome's
 * answer, and it was measured there (the numbers are in the card's report), not in this file.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { readFileSync } from "node:fs";
import { NOTIFY_WORKER_PATH, NOTIFY_WORKER_SOURCE } from "../relay/peer/notify_sw_source.ts";
import { SEAM } from "../relay/seam.generated.ts";
import { MACHINE_SETTINGS_VIEW, RELAY_SETTINGS_VIEW } from "../shared/settings_view.ts";

const SWITCH = readFileSync(new URL("../client/notify_switch.js", import.meta.url)).toString();

/** THE CODE WITHOUT ITS COMMENT LINES, because half of what this file asserts is a COUNT and a banner that names
 * what it forbids would answer its own question (`client/notify_switch.js` quotes the two rules it obeys). */
const SWITCH_CODE = SWITCH.split("\n").filter((line) => !/^\s*\/\//.test(line)).join("\n");

/** How many times `needle` occurs in `hay`, for the counts this file asserts rather than eyeballs. */
function count(hay: string, needle: string): number {
  return hay.split(needle).length - 1;
}

Deno.test("the receiver: two listeners, and no fetch handler - the account worker's own rule", () => {
  // THE FILE IS A STRING AND THE STRING IS WHAT A BROWSER IS SERVED, so this is the bytes rather than a description
  // of them. TWO LISTENERS AND NO THIRD: `push` and `notificationclick`, neither of which needs the network, and a
  // `fetch` handler would make this worker the network for everything in its scope - which is a second router in
  // front of the relay's own asset layer, exactly what `relay/peer/sw_source.ts` argues against for its neighbour.
  assertEquals(
    count(NOTIFY_WORKER_SOURCE, "addEventListener("),
    2,
    "the receiver has a third listener",
  );
  assert(
    !NOTIFY_WORKER_SOURCE.includes("'fetch'"),
    "the receiver answers `fetch` - it is not a router",
  );
  assert(
    !NOTIFY_WORKER_SOURCE.includes("'install'"),
    "the receiver installs by itself; no `install` handler",
  );
  assert(
    !NOTIFY_WORKER_SOURCE.includes("'activate'"),
    "the receiver activates by itself; no `activate` handler",
  );
  assertStringIncludes(NOTIFY_WORKER_SOURCE, "self.registration.showNotification(");
});

Deno.test("the receiver: the suppression rule moved, both halves of it, with 'when in doubt, show'", () => {
  // THE RULE, VERBATIM FROM `apps/loom-account/src/sw.ts` (deleted in the same change): ONE client that is both
  // FOCUSED and VISIBLE means a person is on the page the press would focus, and everything else shows. The `&&` is
  // deliberate and so is the default: a tab that is visible but not focused (another window in front) and a focused
  // tab that is hidden are both people who need the banner - over-suppressing is the failure this must not have,
  // because the notification is the only way a parked agent reaches the person at all.
  assertStringIncludes(
    NOTIFY_WORKER_SOURCE,
    "if (tabs[at].focused === true && tabs[at].visibilityState === 'visible') return;",
  );
  // AND THE LOOP IS THE ONLY WAY OUT WITHOUT SHOWING: the show is the `return` the loop falls through to, so a
  // second early exit would be a second suppression rule nobody argued for.
  const show = NOTIFY_WORKER_SOURCE.indexOf("self.registration.showNotification(");
  const loop = NOTIFY_WORKER_SOURCE.indexOf("for (at = 0; at < tabs.length; at++) {");
  assert(show > loop, "the show is no longer the loop's fall-through");
  assertEquals(
    count(NOTIFY_WORKER_SOURCE, "return self.registration.showNotification("),
    1,
    "there is more than one place the receiver shows a notification",
  );
  // THE NARROW SCOPE IS ONLY VIABLE BECAUSE OF THIS LINE, so it is pinned with its reason: the panel's tabs are at
  // `/d/<device>/` and `/settings`, outside `/client/`.
  assertEquals(
    count(NOTIFY_WORKER_SOURCE, "includeUncontrolled: true"),
    2,
    "a listener stopped seeing the tabs outside its own scope",
  );
});

Deno.test("the receiver: the payload is the account's four fields and no fifth", () => {
  // THE PRIVACY LINE IS THE SHAPE, and it is the account's shape because it is the account that SEALS what arrives:
  // `PushPayload` is `{title, body, url, tag?}` (`apps/loom-account/src/webpush.ts`). A field this file invented -
  // a transcript, a path, a prompt - would be a field the sealing side would have to grow, so the fields READ are
  // counted here rather than trusted.
  const read = new Set(
    [...NOTIFY_WORKER_SOURCE.matchAll(/payload\.([A-Za-z]+)/g)].map((m) => m[1]),
  );
  assertEquals([...read].sort(), ["body", "tag", "title", "url"]);
  // AND A PUSH WITH NO PAYLOAD IS STILL ANSWERED, with a fixed sentence: a bodyless push is legal (RFC 8030) and is
  // what a server that cannot seal one sends, and a worker that ignored it would wake a device for nothing.
  assertStringIncludes(NOTIFY_WORKER_SOURCE, "var payload = {};");
});

Deno.test("the receiver: ONE origin, and the account's two-origin list is dead and gone", () => {
  // THE LIST EXISTED BECAUSE THE PANEL WAS NOT THE ACCOUNT WORKER'S OWN ORIGIN. Here the worker IS on the panel's
  // origin, so a target that is not this origin is not "somebody else's page we happen to allow" - it is a URL the
  // payload could not have meant, and it lands on the fallback rather than being opened.
  assertStringIncludes(
    NOTIFY_WORKER_SOURCE,
    "if (target.origin !== self.location.origin) target = new URL(FALLBACK_URL, self.location.origin);",
  );
  assert(!NOTIFY_WORKER_SOURCE.includes("ALLOWED_ORIGINS"), "the two-origin list came back");
  // (THE FILE'S OWN BANNER NAMES ITS ADDRESS, which is a comment for a person reading the served bytes - what is
  // asserted absent is an ORIGIN STRING IN THE CODE, which is what a list would come back as.)
  assert(
    !/loombot\.ai['\"]/.test(NOTIFY_WORKER_SOURCE),
    "an origin string came back into the receiver's code",
  );
});

Deno.test("the switch: permission is asked ONCE, inside onEnable, and onEnable is reached only by the press", () => {
  // RULE ONE OF THIS SWITCH (the account page's, kept because it is the browser's rule and not ours): a page that
  // opens the permission dialog uninvited is a page a person says no to, and a no is remembered for the origin. So
  // the call is in ONE function, and that function is reached from ONE place - the change handler of the control.
  assertEquals(count(SWITCH_CODE, "Notification.requestPermission()"), 1);
  const ask = SWITCH_CODE.indexOf("Notification.requestPermission()");
  const enable = SWITCH_CODE.indexOf("function onEnable()");
  const disable = SWITCH_CODE.indexOf("function onDisable()");
  assert(ask > enable && ask < disable, "the permission request is outside onEnable");
  assertEquals(
    count(SWITCH_CODE, "onEnable("),
    2,
    "onEnable has a caller that is not the switch's change handler",
  );
  assertStringIncludes(SWITCH, 'box.addEventListener("change", function () {');
  // AND NOTHING ELSE RUNS ON LOAD: the load-time half reads what is already true and nothing more.
  assertStringIncludes(SWITCH, "navigator.serviceWorker.getRegistration(");
});

Deno.test("the switch: the iPhone sentence is in the SCRIPT, and in no document", () => {
  // THE OWNER'S RULING, 2026-11-10: iOS's add-to-Home-Screen limit is stated ONLY where it starts to matter - after
  // they press, on iOS. So it is a status line in the script, emitted on that branch, and it is NOT in the bytes of
  // either document: a paragraph shipped `hidden` and unhidden on load would be the warning everybody else reads.
  assertStringIncludes(SWITCH, "tap Share, then Add to Home Screen");
  assert(
    !/home screen/i.test(RELAY_SETTINGS_VIEW),
    "the relay document ships the iPhone paragraph",
  );
  assert(
    !/home screen/i.test(MACHINE_SETTINGS_VIEW),
    "the machine's document ships the iPhone paragraph",
  );
  // AND IT IS NOT A DISABLED SWITCH THERE: a disabled control whose only story is that it does not work is the shape
  // the account page already refused. The box stays pressable and the press says the two steps.
  assert(
    SWITCH_CODE.indexOf("if (tabOnIos)") < SWITCH_CODE.indexOf("Notification.requestPermission()"),
    "the iPhone branch is checked AFTER the permission dialog: that is a dialog for a thing that cannot work",
  );
});

Deno.test("the paths: one spelling each, and the scope is the directory the worker is served from", () => {
  // THE REGISTRATION AND THE FILE HAVE TO BE THE SAME BYTES OR A BROWSER KEEPS YESTERDAY'S WORKER: the path is the
  // seam's, the build writes the file at that path, and the page registers that path.
  assertEquals(NOTIFY_WORKER_PATH, SEAM.NOTIFY_WORKER_PATH);
  assertEquals(SEAM.NOTIFY_WORKER_PATH, "/client/notify-sw.js");
  assertStringIncludes(SWITCH, "navigator.serviceWorker.register(SEAM.NOTIFY_WORKER_PATH");
  // THE SCOPE IS `/client/`, WHICH IS `CLIENT_PAGE_PATH`: a worker's scope is its own URL's directory unless the
  // answer carries `Service-Worker-Allowed`, and the asset layer answers this file with its own defaults.
  assertStringIncludes(SWITCH, "scope: SEAM.CLIENT_PAGE_PATH");
  assertEquals(SEAM.CLIENT_PAGE_PATH, "/client/");
});

Deno.test("the switch: the account's road is the credentialed one the panel already uses", () => {
  // THE ROAD (argued in `apps/loom-account/src/push.ts` `storePushSubscription` and in `client/notify_switch.js`'s
  // banner): the SAME door the account page used, called from the panel with `credentials: "include"` - which is what
  // `relay/peer/credential.ts` already does for the lease renewal, and what the account's `crossOrigin()` allows.
  // The key comes from the account too, because the account is the one party that owns it.
  assertEquals(
    count(SWITCH_CODE, 'credentials: "include"'),
    2,
    "the store and the forget are not both credentialed",
  );
  assertStringIncludes(SWITCH, "SEAM.PUSH_KEY_PATH");
  assertStringIncludes(SWITCH, "SEAM.PUSH_SUBSCRIPTION_PATH");
  assertStringIncludes(SWITCH, "ACCOUNT_ORIGIN_GLOBAL");
  // AND THE 401 HAS ITS OWN SENTENCE: a browser that never signed in at the account has nothing to file the row
  // under, and that is a different fact from a network failure.
  assertStringIncludes(SWITCH, "Sign in to loombot.ai in this browser, then switch this on.");
});

Deno.test("the markup and the script agree about the ids, and the sheet has one line", () => {
  // ONE PLACE EACH: the sheet draws the control and `shared/settings_view.ts` owns its words; the script finds it by
  // the ids spelled there. A rename on one side is a switch nothing listens to.
  for (const id of ["notifybox", "notifysay"]) {
    assertStringIncludes(RELAY_SETTINGS_VIEW, 'id="' + id + '"');
    assertStringIncludes(SWITCH, 'getElementById("' + id + '")');
  }
  // AND THE LABEL IS THE WHOLE OF WHAT THE DOCUMENT SAYS (the owner, 2026-11-06, kept): no mechanism prose, no
  // sentence explaining the label underneath, and no heading over a one-line switch.
  assertStringIncludes(
    RELAY_SETTINGS_VIEW,
    "notifications - be told on this browser when a machine needs you",
  );
  assert(
    !/<section id="settingsnotify"[\s\S]*?<section/.test(RELAY_SETTINGS_VIEW),
    "the notifications section runs into the next one",
  );
});
