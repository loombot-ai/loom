// THE PANEL'S HALF OF WEB PUSH: THE SWITCH IN THE SETTINGS SHEET (card t20261110-051705-967a).
//
// THE SWITCH ITSELF IS MARKUP, AND ONLY ONE DOCUMENT HAS IT (`shared/settings_view.ts` `RELAY_SETTINGS_VIEW`):
// the relay client's, served from `relay.loombot.ai`. This file therefore does nothing in the machine's page -
// there is no element to find, and it returns - and it is imported by `client/panel.js` rather than behind a
// build flag, because the sheet is one source for both homes and the markup is already the difference.
//
// TWO RULES, AND THE FIRST IS WHY THIS IS A DELIBERATE PRESS RATHER THAN SOMETHING THAT HAPPENS ON LOAD:
//
//  1. NOTHING IS ASKED FOR ON LOAD. `Notification.requestPermission()` opens a browser dialog, and a page that
//     opens one uninvited is a page a person says no to - and a no is remembered for the origin, so the question
//     cannot be asked again without a person going into their browser's settings. The ONE call is inside
//     `onEnable`, and `onEnable` is reached from exactly one place: the change handler of the switch.
//     `tests/notify_switch_test.ts` asserts both halves.
//  2. THE iPHONE SENTENCE APPEARS AFTER THE PRESS, ON iPHONE, AND NOWHERE ELSE (owner, 2026-11-10: iOS's
//     add-to-Home-Screen limit is stated only where it starts to matter). On iPhone and iPad a Safari TAB cannot
//     subscribe at all: from iOS 16.4 web push exists only for a web app added to the Home Screen, and in a tab
//     `window.PushManager` is simply absent - not a refusal, an absence. So the switch is NOT disabled there (a
//     disabled control whose only story is that it does not work), and a press says the two steps instead. A
//     desktop browser never reads that sentence, and no document ships it.
//
// THE ACCOUNT'S CALLS ARE CROSS-ORIGIN AND CREDENTIALED, AND THAT IS THE ROAD (the decision is argued in full in
// `apps/loom-account/src/push.ts` `storePushSubscription`): the panel already calls the account exactly this way
// for its own credential - `relay/peer/credential.ts` renews the lease with `credentials: "include"` - and the
// account's `crossOrigin()` names this origin and allows credentials. relay.loombot.ai and loombot.ai are ONE
// SITE, the account's cookie is host-only for loombot.ai, so the browser sends it on this page's request. NO NEW
// ROUTE AND NO NEW SECRET: the same two doors the account page used, reached from the origin that can hold the
// subscription.
//
// THE WORKER IS REGISTERED AND THEN WAITED FOR BY ITS OWN STATE, NOT BY `navigator.serviceWorker.ready`. `ready`
// resolves with the registration whose SCOPE most specifically matches THIS PAGE's URL, and this page is at
// `/d/<device>/` or `/settings` while the registration's scope is `/client/` - so `ready` would wait for a
// registration that never comes. `subscribe()` needs a worker that is ACTIVE (Chrome 156: 'Subscription failed -
// no active Service Worker' otherwise, measured on the account page, 2026-10-29), so the wait is for THIS
// registration's `activated` state.
import { ACCOUNT_ORIGIN_GLOBAL } from "../relay/peer/account_origin.ts";
import { SEAM } from "../relay/seam.generated.ts";

/** What the status line says, one line per outcome, and every failure has one: a press that ends with nothing
 * changed and no sentence is the one outcome this file refuses to produce. */
const SAID = {
  asking: "Asking this browser...",
  on: "Notifications are on for this browser.",
  off: "Notifications are off for this browser.",
  offIos: "Notifications are off on this device.",
  blocked:
    "Notifications are blocked for this browser. That is a browser setting, and this page cannot undo it.",
  denied: "No permission, so nothing was subscribed.",
  ios: "Add this page to the Home Screen first: tap Share, then Add to Home Screen.",
  cannot: "This browser cannot receive notifications.",
  signIn: "Sign in to loombot.ai in this browser, then switch this on.",
  unstored: "This browser subscribed, but the account did not store it. Try again in a moment.",
};

const ACCOUNT = (function () {
  const named = globalThis[ACCOUNT_ORIGIN_GLOBAL];
  return typeof named === "string" ? named.replace(/\/+$/, "") : "";
})();

(function () {
  // TRUTHINESS AND NOT `!== null`, WHICH IS A CORRECTION THE PAGE RIG FOUND (2026-11-10): a rig's `getElementById`
  // answers `undefined` for an id it does not know, so `if (status !== null)` passed and the next line threw
  // "Cannot set properties of undefined" - seven of `tests/web_test.ts`'s page tests went red for a guard that reads
  // correctly in a browser and is wrong everywhere a DOM is faked. And a page with NO sheet has to return here
  // anyway: the machine's document draws no switch, and it is the same document that imports this file.
  const box = document.getElementById("notifybox");
  if (!box) return;
  const status = document.getElementById("notifysay");

  function say(text) {
    if (status) status.textContent = text;
  }

  /** iPhone or iPad, including iPadOS 13 and later, which reports a Mac's user agent and a touch screen. */
  function isIos() {
    const agent = navigator.userAgent || "";
    if (/iPad|iPhone|iPod/.test(agent)) return true;
    return navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
  }

  /** Added to the Home Screen: the only place iOS has web push at all. */
  function isInstalled() {
    if (navigator.standalone === true) return true;
    // `globalThis` rather than `window`: the same object in a browser, and the name every module here uses for a
    // platform global a parser can see (`deno lint` `no-window`).
    return !!(globalThis.matchMedia && globalThis.matchMedia("(display-mode: standalone)").matches);
  }

  /** A tab on iOS, where the switch can be pressed and cannot work - the one case a sentence is owed for. */
  const tabOnIos = isIos() && !isInstalled();

  if (typeof navigator.serviceWorker !== "object" || (!("PushManager" in window) && !tabOnIos)) {
    say(tabOnIos ? SAID.offIos : SAID.cannot);
    return;
  }
  box.disabled = false;

  /** The bytes of the VAPID public key, which is base64url without padding and unbends to a Uint8Array. */
  function fromBase64Url(text) {
    const normal = text.replace(/-/g, "+").replace(/_/g, "/");
    let padded = normal;
    while (padded.length % 4 !== 0) padded += "=";
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let at = 0; at < binary.length; at++) bytes[at] = binary.charCodeAt(at);
    return bytes;
  }

  /** THE KEY, FROM THE ONE PARTY THAT OWNS IT. It is public config, and the account publishes it so that this
   * origin does not have to hold a copy that could drift from the one that signs. */
  function publicKey() {
    return fetch(ACCOUNT + SEAM.PUSH_KEY_PATH, { headers: { accept: "application/json" } })
      .then(function (answer) {
        if (!answer.ok) throw new Error("the account answered " + answer.status);
        return answer.json();
      })
      .then(function (body) {
        const key = body && typeof body.key === "string" ? body.key : "";
        if (key === "") throw new Error("the account named no key");
        return key;
      });
  }

  /** THE REGISTRATION, AND THE STATE THIS FILE ACTUALLY NEEDS: an ACTIVE worker for this scope.
   *
   * THE SCOPE IS `/client/`, WHICH IS THE SEAM'S `CLIENT_PAGE_PATH`: a worker's scope is its own URL's directory
   * unless the answer carries `Service-Worker-Allowed`, and the asset layer answers this file with its defaults -
   * so the directory it sits in IS the scope it may claim, and there is nothing to add a header for. A narrow
   * scope is what keeps this worker from becoming the network for `/d/<device>/` (`relay/peer/sw_source.ts` is
   * that worker), and `includeUncontrolled` in both of its listeners is what still lets it SEE those tabs. */
  function activeRegistration() {
    return navigator.serviceWorker.register(SEAM.NOTIFY_WORKER_PATH, {
      scope: SEAM.CLIENT_PAGE_PATH,
    })
      .then(function (registration) {
        if (registration.active) return registration;
        const worker = registration.installing || registration.waiting;
        if (!worker) return registration;
        return new Promise(function (resolve) {
          worker.addEventListener("statechange", function () {
            if (worker.state === "activated") resolve(registration);
          });
        });
      });
  }

  /** WHERE THE ACCOUNT KEEPS THE ROW: the same door the account's own page used, credentialed from here. */
  function store(subscription) {
    return fetch(ACCOUNT + SEAM.PUSH_SUBSCRIPTION_PATH, {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ subscription: subscription }),
    });
  }

  /** THE SWITCH GOING OFF IS TWO ACTS: this browser stops its subscription and the account forgets the row, so
   * nothing is sent to an endpoint nobody is reading. The DELETE is idempotent. */
  function forget(endpoint) {
    return fetch(ACCOUNT + SEAM.PUSH_SUBSCRIPTION_PATH, {
      method: "DELETE",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ endpoint: endpoint }),
    });
  }

  /** THE SWITCH GOING ON. Permission, then a subscription, then the account's row - in that order, and each step
   * is what makes the next one possible. */
  function onEnable() {
    box.disabled = true;
    if (tabOnIos) {
      box.checked = false;
      box.disabled = false;
      say(SAID.ios);
      return;
    }
    say(SAID.asking);
    Notification.requestPermission().then(function (permission) {
      if (permission !== "granted") {
        box.disabled = false;
        box.checked = false;
        say(permission === "denied" ? SAID.blocked : SAID.denied);
        return;
      }
      return publicKey().then(function (key) {
        return activeRegistration().then(function (registration) {
          return registration.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: fromBase64Url(key),
          });
        });
      }).then(function (subscription) {
        return store(subscription).then(function (answer) {
          box.disabled = false;
          // THE ACCOUNT'S TWO REFUSALS, EACH SAID IN ITS OWN WORDS: no session (a browser that never signed in
          // at loombot.ai has nothing to file the row under) and everything else - which is the honest one,
          // because the browser DID subscribe and only the row is missing.
          if (answer.status === 401) {
            box.checked = false;
            say(SAID.signIn);
            return;
          }
          if (!answer.ok) {
            box.checked = false;
            say(SAID.unstored);
            return;
          }
          box.checked = true;
          say(SAID.on);
        });
      }).catch(function (error) {
        box.disabled = false;
        box.checked = false;
        say(
          "This browser did not subscribe: " +
            (error && error.message ? error.message : "no reason given"),
        );
      });
    });
  }

  function onDisable() {
    box.disabled = true;
    say(SAID.asking);
    navigator.serviceWorker.getRegistration(SEAM.CLIENT_PAGE_PATH).then(function (registration) {
      if (!registration) return null;
      return registration.pushManager.getSubscription().then(function (subscription) {
        if (!subscription) return null;
        const endpoint = subscription.endpoint;
        return subscription.unsubscribe().then(function () {
          return endpoint;
        });
      });
    }).then(function (endpoint) {
      return endpoint === null || endpoint === undefined ? null : forget(endpoint);
    }).catch(function () {
      return null;
    }).then(function () {
      box.disabled = false;
      box.checked = false;
      say(tabOnIos ? SAID.offIos : SAID.off);
    });
  }

  // WHAT IS ALREADY TRUE, READ AND NOT ASKED FOR: a browser that is subscribed is shown as on, on the next visit,
  // so the switch never claims a state the platform is not in.
  say(tabOnIos ? SAID.offIos : SAID.off);
  navigator.serviceWorker.getRegistration(SEAM.CLIENT_PAGE_PATH).then(function (registration) {
    if (!registration) return null;
    return registration.pushManager.getSubscription();
  }).then(function (subscription) {
    if (!subscription) return;
    box.checked = true;
    say(SAID.on);
  }).catch(function () {});

  box.addEventListener("change", function () {
    if (box.checked) onEnable();
    else onDisable();
  });
})();
