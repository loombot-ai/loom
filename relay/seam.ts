// THE PATHS THAT CROSS THE SEAM, WRITTEN ONCE.
//
// MEASURED 2026-11-09 (card t20261109-044153-2eba): one path was written three times, once per runtime - the
// relay Worker (`apps/loom-relay/routing.ts`, `remote.ts`), the account Worker
// (`apps/loom-account/src/*.ts`), and the browser (`client/panel.js`, `client/platform.relay.js`) - and each
// side pinned its own copy with its own test. `/apis/presence`, `/apis/sockets`, `DELIVER_PATH` and
// `CLIENT_PAGE_PATH` each cost THREE edits and THREE tests to move. The three runtimes are real: a Worker
// cannot import another Worker's module (a service binding is `fetch`), a browser cannot import a Worker, and
// one repository cannot import the other's private file. THE THREE SPELLINGS WERE NOT.
//
// WHAT A SEAM PATH IS. Both ends of ONE request spell the string for themselves, and neither can read it off
// the wire: the path IS the wire. So it is written here, once, and the three runtimes read a copy of THAT.
// Everything below is such a string; nothing below is a URL only one side ever writes.
//
// IT IS IMPORTED BY NOTHING THAT RUNS. The generator (`tools/seam_paths.ts`) reads it, and the tests read it,
// and no other module does - because `crosses` below is prose, it is DATA, and a module that runs at load
// time cannot be tree-shaken away: MEASURED 2026-11-09, the panel's served bundle went 51,800 -> 66,299 bytes
// when the browser's copy of this table was imported alongside it. So the three copies are what code reads
// (`SEAM.<NAME>`), and this file is the one place a VALUE and the argument for it are written.
//
// WHERE THIS FILE LIVES, AND WHY. In `loom`, because the client and the relay library are here and `loom-hq`
// already maps `loom/` (its two apps import `loom/relay/protocol.ts` and `loom/tools/client_build.ts` today) -
// so a source here is reachable from all three runtimes and no fourth place has to be invented. `loom-hq`
// imports it directly wherever a Worker's code is TypeScript; the COPIES exist for the places that cannot
// take it live: the browser bundle, which must not reach outside `client/`, and the two Worker bundles,
// which are built against a PINNED `loom` tag (`deno.json` `"loom/"`) and would otherwise ship whatever
// source the checkout happened to hold.
//
// THE THREE COPIES, AND THE RULE THAT KEEPS THEM HONEST. `loom/tools/seam_paths.ts` renders them from the
// table below; `loom-hq/apps/loom-relay/seam_sync.ts` writes the two that live in that repository. Each copy
// says in its FIRST LINE that it is generated and from what. Each repository's suite asserts its own copies
// byte for byte against `renderCopy()` - so a divergence is a red test, not a promise - and each repository's
// push gate runs the same comparison with the fix command in its message. A PATH THEREFORE COSTS ONE EDIT
// (an entry here) AND NO TEST EDIT: the tests compare bytes, so they cannot hold a second copy of the value.
//
// NOT HERE, AND WHY, because a list this narrow is only honest about what it left out:
//
//   - `/client/ws` IS ONE STRING AND ALREADY ONE FILE. It lives in `relay/protocol.ts`
//     (`CLIENT_SOCKET_PATH`), and the edge re-exports it through `apps/loom-relay/wire_source.ts` - generated,
//     checked, in the push gate since 2026-10-17. A fourth copy here would be the disease it names.
//   - `/theme.css`, `/ws`, `/s/<id>` and `/a/<session>/ws` ARE THE MACHINE'S OWN ROUTES, and both ends of
//     them are in this repository (`loombot/routes.ts` and `client/*.js`): one edit, one test, no seam.
//   - THE ACCOUNT'S `/device` PAGE IS NOT THE TUNNEL'S `/device`. A person types six digits at
//     `apps/loom-account/src/http.ts` `DEVICE_PATH`; a machine dials `/d/<id>/device`. Same spelling, two
//     facts, and merging them here would make a rename of one move the other - see `DEVICE_PATH` below, which
//     is the tunnel's and says so.
//
// HOW TO ADD ONE: add an entry to `SEAM_PATHS`, run `deno run -A tools/seam_paths.ts` here and
// `deno run -A apps/loom-relay/seam_sync.ts` in `loom-hq`, then use `SEAM.<NAME>` at both ends. Never write
// the value again anywhere else - not in a comment that says "spelled as", not in a test that pins it.

/** THE THREE PLACES A COPY LIVES, and the only values `ends` may take. */
export type SeamEnd = "loom" | "relay" | "account";

/** One string that two ends of one request have to spell the same way. */
export interface SeamPath {
  /** The name both ends read it by (`SEAM.<name>`), and the name a copy exports it under. */
  readonly name: string;
  /** The bytes. A path, a path segment, or a query key - see `crosses` for which. */
  readonly value: string;
  /**
   * THE RUNTIMES THAT READ IT: never fewer than two, or it is not a seam path but one runtime's own address.
   * A copy carries exactly the entries whose `ends` name it, which is why the browser's copy does not ship
   * the relay's push door: measured, a shared table put `/apis/push/deliver` into a page that never asks.
   */
  readonly ends: readonly SeamEnd[];
  /** WHAT CROSSES IT: who spells it at each end, and what breaks if they disagree. */
  readonly crosses: string;
}

/**
 * THE LIST. One entry per string, and the `crosses` line is the whole documentation of it - the reader who
 * needs the argument is a person about to change a path, and what they need to know is who else is holding
 * the old one.
 */
export const SEAM_PATHS = [
  {
    name: "DEVICE_SEGMENT",
    ends: ["loom", "relay"],
    value: "d",
    crosses:
      "the first whole segment of every device-scoped address. The edge reads it out of a request (`routeOf` and `belowDevice` in `apps/loom-relay/routing.ts` and `index.ts`); loom builds and parses addresses with it (`relay/device_url.ts` `deviceInPath`, `deviceIdInUrl`, `urlNaming`); the browser compares it (`client/panel.js` `deviceMount`, `pagePath`) so a page knows it is being served through the relay. A whole segment and never a prefix - a device id may start with `d`, and `%2e%2e` may not be one.",
  },
  {
    name: "DEVICE_MOUNT",
    ends: ["loom", "relay", "account"],
    value: "/d/",
    crosses:
      "the mount every device-scoped address wears: `/d/<device>/<the machine's own path>`. The browser puts it in front of a path (`deviceMount`, `appFrameAddress`, and the deep link `+ \"/s/\" + id`); the account writes it into the addresses a person follows from a notification (`src/deliver.ts`) and into the ticket door (`src/clients.ts`); `relay/peer/sw_source.ts` puts it back on a redirect the machine answered, and its `CARRIED_FRAME` matches it. The edge's routing prefix and the client's own address are the same bytes or the page is served at an address the edge 404s.",
  },
  {
    name: "DEVICE_PATH",
    ends: ["loom", "relay"],
    value: "/device",
    crosses:
      "the dial-out at the bottom of a device's mount - `/d/<device>/device`, a socket the machine opens for itself. The edge tells it from a peer's socket by these bytes (`isDevicePath` in `apps/loom-relay/routing.ts`), loom builds the same address in `urlNaming`, and the machine answers it. IT IS NOT THE ACCOUNT'S `/device` PAGE: where a person types six digits is `DEVICE_PATH` in `apps/loom-account/src/http.ts`, a different fact with the same spelling, kept apart on purpose.",
  },
  {
    name: "SETTINGS_PATH",
    ends: ["loom", "relay"],
    value: "/settings",
    crosses:
      "the settings page. One document, three addresses (`/settings`, `/settings/models`, `/settings/devices`), and every end has to agree on the first of them: the machine registers it (`loombot/routes.ts`); the edge answers it on its own host so the sidebar's anchor is not a 404 (`SETTINGS_PATH` in `apps/loom-relay/routing.ts`); the browser decides by it that the page is THE PANEL and not a conversation (`pagePath` in `client/panel.js` and `client/conversation.js`), which is what keeps a fresh install from printing 'this session was deleted'; and the markup draws the anchor at those bytes (`shared/web_page_html.ts`, both builds).",
  },
  {
    name: "CLIENT_PAGE_PATH",
    ends: ["loom", "relay"],
    value: "/client/",
    crosses:
      "the directory the relay's client document and the files beside it live under, in BOTH the build and the Worker that serves them: `tools/client_build.ts` `CLIENT_ASSET_PREFIX` says where the build writes and names them, and `apps/loom-relay/remote.ts` names the same directory for the document it reads through the `ASSETS` binding and for the shape of the files it will not serve (`CLIENT_FILE_PATH`). An asset layer canonicalises an index file to its directory, so these two had better be the same bytes - and neither end serves a PAGE here: the panel is `/d/<device>/`.",
  },
  {
    name: "CLIENT_PAGE_ASSET",
    ends: ["loom", "relay"],
    value: "/client/index.html",
    crosses:
      "the one file the build writes and the edge READS: the document a navigation is served. The build writes it under `CLIENT_PAGE_PATH` (`tools/client_build.ts`), `build.ts` in `apps/loom-relay` puts it on disk at this path, and the Worker fetches exactly this key from `env.ASSETS` (`remote.ts`) - a Worker cannot be handed the file. Named in `run_worker_first` beside its directory, because both are addresses this edge answers 404 at.",
  },
  {
    name: "PRESENCE_PATH",
    ends: ["relay", "account"],
    value: "/apis/presence",
    crosses:
      "the account's question about one machine: is this device's socket live? It is not a public endpoint - the account holds the Durable Object binding and asks the object DIRECTLY (`object.ts` `presence`), which is why it is a path at all (a stub has one verb, `fetch`). Both sides spell it: `apps/loom-relay/routing.ts` `PRESENCE_PATH` and `apps/loom-account/src/presence.ts` `PRESENCE_PATH`. Wrong bytes are not a 404 anybody sees - the object's own routing answers the same refusal a credential failure gets, so the page sits at 'connecting'.",
  },
  {
    name: "SOCKETS_PATH",
    ends: ["relay", "account"],
    value: "/apis/sockets",
    crosses:
      "the account's list of one machine's live client sockets - which tabs are connected right now - asked on that device's object for the reason presence is (`object.ts` reads it for a request that is not an upgrade). Both sides spell it: `apps/loom-relay/routing.ts` `SOCKETS_PATH` and `apps/loom-account/src/sockets.ts` `SOCKETS_PATH`. Not in the edge's `isClientPath`: that class is what a CLIENT LEASE buys, and this is bought by holding the binding.",
  },
  {
    name: "SOCKET_CLOSE",
    ends: ["relay", "account"],
    value: "/close",
    crosses:
      "what hangs off ONE socket's id: the account builds `<SOCKETS_PATH>/<peer id>/<SOCKET_CLOSE>` (`src/sockets.ts` `closeUrl`) and the edge parses exactly that shape into an id (`socketIdOf` in `apps/loom-relay/routing.ts`). A suffix and not a path of its own, so the two ends cannot agree on the list and disagree on the press.",
  },
  {
    name: "DELIVER_PATH",
    ends: ["relay", "account"],
    value: "/apis/push/deliver",
    crosses:
      "one machine's push intent, carried from the device's object in the relay to the account, through the `[[services]]` binding - never across the public edge, which is why the host is a placeholder and only the path has to be right. THE TWO SPELLINGS WERE TWO HAND-WRITTEN COPIES ON PURPOSE (the relay cannot import the account service): `object.ts` `ACCOUNT_DELIVER_URL` in `apps/loom-relay` and `DELIVER_PATH` in `apps/loom-account/src/deliver.ts`. This is now the one place the door is written.",
  },
  {
    name: "CLIENT_TICKET_PATH",
    ends: ["loom", "account"],
    value: "/apis/client/ticket",
    crosses:
      "the client's FIRST credential: a one-time ticket in the address bar traded for a lease. Minted by the account (`src/clients.ts`), walked by the client's page through the tunnel transport (`relay/peer/credential.ts`), which is a different repository and cannot import it. A wrong path here is a page that sits at 'loading' with an empty account log - measured 2026-10-18.",
  },
  {
    name: "CLIENT_LEASE_PATH",
    ends: ["loom", "account"],
    value: "/apis/client/lease",
    crosses:
      "the renewal of that lease, before it expires, from the same two ends: `relay/peer/credential.ts` asks, `src/clients.ts` answers. It shares `CLIENT_TICKET_PATH`'s reason for being here and its failure mode.",
  },
  {
    name: "DEVICE_USE_PATH",
    ends: ["loom", "account"],
    value: "/apis/devices/:id/use",
    crosses:
      "the JSON half of the Connect press, on the MACHINE. The account registers it as a ROUTE PATTERN (`src/clients.ts` `USE_PATH`, which is what a route table takes) and loom's client transport calls it with the id spliced in (`relay/peer/credential.ts`). Spelled as the pattern because one end routes by it and the other substitutes into it - `deviceUsePath` below is the substitution, so the two ends differ in one place and not four.",
  },
  {
    name: "SERVICE_WORKER_PATH",
    ends: ["loom", "relay"],
    value: "/sw.js",
    crosses:
      "the edge's origin root, so a registration's scope is `/`: the relay serves its asset-carrying worker here from loom's source (`relay/peer/sw_source.ts` `SERVICE_WORKER_PATH`, written to the asset layer by `apps/loom-relay/build.ts`), and the client's page registers exactly this worker so the frames and `/theme.css` an app page asks for are answered down the tunnel (`client/platform.relay.js`). IT LOST THE ACCOUNT ON 2026-11-10 (card t20261110-051705-967a): `apps/loom-account/src/sw.ts` was DELETED with the push receiver that owned it, because a worker there cannot see the panel's tabs - see `NOTIFY_WORKER_PATH` below, which is where that file went.",
  },
  {
    name: "MANIFEST_PATH",
    ends: ["loom", "relay"],
    value: "/manifest.webmanifest",
    crosses:
      "the one file that makes an added-to-Home-Screen page an APP, which is what iOS needs before it will deliver a web push to this origin (16.4+; card t20261110-051705-967a, the owner's `B，加`). The relay's build writes it into the asset layer beside `404.html`, and the panel's own document links it - `tools/client_build.ts` `MANIFEST_LINK` - so the address exists on exactly the origin whose worker receives a push and nowhere else: the machine's document is served at whatever address that machine has, where nothing would arrive.",
  },
  {
    name: "NOTIFY_WORKER_PATH",
    ends: ["loom", "relay"],
    value: "/client/notify-sw.js",
    crosses:
      "the panel's push receiver, and therefore the one URL a registration for notifications names: the browser registers it with scope `/client/` (`client/notify_switch.js`), the relay's build writes it under this path from loom's source (`relay/peer/notify_sw_source.ts`, `apps/loom-relay/build.ts`), and the asset layer serves it because `run_worker_first` names `/client/` EXACTLY and not as a prefix. A registration whose URL moved is a browser keeping the old worker, and a push goes to whatever registration owns the subscription - so the address has to be one both ends write.",
  },
  {
    name: "PUSH_SUBSCRIPTION_PATH",
    ends: ["loom", "account"],
    value: "/apis/push/subscription",
    crosses:
      "where a browser asks to be told and asks to stop, and it is now the PANEL that asks: `client/notify_switch.js` posts and deletes here from `relay.loombot.ai` with the account's cookie (`credentials: 'include'`, the same shape `relay/peer/credential.ts` already uses for the lease renewal), and `apps/loom-account/src/push.ts` answers it. The CORS half is the account's `crossOrigin()`, which names the relay's origin and allows credentials. Wrong bytes here are a browser that subscribed and a row nobody stored - the state the switch reports as 'the account did not store it'.",
  },
  {
    name: "PUSH_KEY_PATH",
    ends: ["loom", "account"],
    value: "/apis/push/key",
    crosses:
      "the VAPID public key, which the browser must hand `pushManager.subscribe` and can only get from the side that owns it: `apps/loom-account/src/push.ts` publishes `env.VAPID_PUBLIC` here (it is public config - the account's own pages already shipped it as a `data-key` attribute) and `client/notify_switch.js` reads it on the press, cross-origin, from the panel. ONE OWNER: the relay holds no copy of the key, so a deployment cannot come to have two.",
  },
  {
    name: "ACCOUNT_PAGE_PATH",
    ends: ["loom", "account"],
    value: "/account",
    crosses:
      "where a person is sent about their account, and therefore where a client that cannot go on is sent (`client/platform.relay.js` `accountAddress` - the refusal, the repair and the press doors all land here). The account's Worker serves it as its home and puts it in the manifest as `start_url` (`src/views.ts` `ACCOUNT_PATH`, `src/manifest.ts`), and a notification's tap opens `ACCOUNT_PATH`. A client sent to a page the account does not serve is a 404 that arrives INSTEAD of the explanation.",
  },
  {
    name: "SESSION_PARAM",
    ends: ["loom", "account"],
    value: "session",
    crosses:
      "the deep link's one query key. The account knows a device and a session id and nothing else, so a notification's address is `<DEVICE_MOUNT><device>/?session=<id>` (`src/deliver.ts`), and the browser reads it out and opens `<deviceMount()>/s/<id>` (`openFromNotification` in `client/panel.js`). Neither end can check the other: a key the page does not read is a notification that opens the panel at the top instead of the conversation it named.",
  },
  {
    name: "TICKET_PARAM",
    ends: ["loom", "account"],
    value: "t",
    crosses:
      "the one-time secret in the address bar: the account mints the client's door as `<DEVICE_MOUNT><device>/?t=<ticket>` (`src/clients.ts`), and the browser takes it out of the URL before anything else reads it and keeps it in memory (`client/platform.relay.js`). A key that disagreed is a ticket left in the bar for a round trip of history - the thing that line exists to prevent.",
  },
] satisfies readonly SeamPath[];

/** Every seam path, by name, for the tests that compare a copy against this list. */
export type SeamName = (typeof SEAM_PATHS)[number]["name"];

/**
 * THE LOOKUP THE CODE READS. Derived from the list above so there is exactly ONE place a value is written:
 * the list's `value` field. A name that is not in the list is a type error at the call site, which is the
 * half of this that a hand-written object could not promise.
 */
export const SEAM = Object.fromEntries(
  SEAM_PATHS.map((one) => [one.name, one.value]),
) as Readonly<Record<SeamName, string>>;

// AND THE ONE PATTERN IS SUBSTITUTED AT ITS ONE CALL SITE (`relay/peer/credential.ts`): `:id` is the only
// parameter any seam path has, and a helper here would have been code in a generated copy instead.
