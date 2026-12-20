// THE CREDENTIAL'S CLOCK, AND THE TIMER THAT READS IT: a page that stays connected renews before its lease dies.
//
// Card t20261029-044226-1af0, twice measured by the owner: leave the panel open a long time, come back, `#status`
// sits at `connecting…` and a message cannot be sent; A REFRESH FIXES IT. The cause, in this tree:
//
//   1. `renewalGuard.due` required `seen.phase !== "ready"`, so a page that stayed CONNECTED never asked for a new
//      lease - and after `CLIENT_LEASE_MS` (15 min) it held an expired credential with nothing in it noticing. A
//      refresh starts the page not-ready, which is why reloading was the only cure.
//   2. `due()` is only READ on a status, and a page whose link is up gets no status that says anything new, so
//      even without the clause above the ask needed a clock of its own: ONE timer per connection, armed from the
//      credential's own `exp` minus `RENEW_BEFORE_MS`.
//   3. A dial refused because the credential is stale was treated as a link failure, so the retry budget,
//      `failed to connect` and its Retry button all re-dialled the same dead credential for ever.
//
// WHY THIS IS A TEST OF FUNCTIONS AND NOT OF THE PAGE. `client/platform.relay.js` only ever runs in a browser, so
// nothing in it is reachable from `deno test` unless the decision is a function of its own - the reason
// `renewalGuard`, `openingMove` and `renewalAnswer` are functions, and the same reason `renewalDelay`,
// `dialDecision`, `armRenewal` and `disarmRenewal` are exported for this file. The module is imported
// DYNAMICALLY, after the names a build replaces are put on `globalThis`: a static import is hoisted above them
// and the page reads them as it loads (the note in `client_renewal_gate_test.ts`).

import { assert, assertEquals } from "@std/assert";
import {
  type Credential,
  needsRenewal,
  RENEW_BEFORE_MS,
  writeCredential,
} from "../relay/peer/credential.ts";

const NOW = 1_800_000_000_000;
/** The platform's own timer, kept before any test wraps it (`pageWith`). */
const REAL_SET = { r: globalThis.setTimeout };
/**
 * THIS FILE'S OWN MACHINE. `deno test --parallel` runs every test FILE in ONE process over Deno's one
 * `localStorage`, and the key is `loom.client.lease:<device>` (`client/platform.relay.js` `leaseKeyFor`),
 * so a device id shared with another file is a key the two of them write over each other.
 */
const DEVICE = "7b2e5c9a1d4f8e3b6c0a2f5d8e1b4c70";
const LEASE_KEY = "loom.client.lease";
/** Fifteen minutes, the lease the account issues (`CLIENT_LEASE_MS`), and two minutes, the window it renews in. */
const LEASE_MS = 15 * 60 * 1000;

interface Guard {
  due(seen: { phase: string; lease: string; held: Credential | null; now: number }): boolean;
  asked(lease: string): void;
  renewed(): void;
  askedFor(): string;
}

interface Page {
  renewalGuard: (read: () => string) => Guard;
  renewalDelay: (held: Credential | null, now: number) => number | null;
  dialDecision: (held: Credential | null, lease: string, asking: boolean, now: number) => string;
  armRenewal: () => void;
  disarmRenewal: () => void;
  relinkNow: () => boolean;
}

/**
 * THE PAGE, LOADED THE WAY A BUILD DELIVERS IT, over a store this test owns.
 *
 * IT IS THE PLATFORM'S OWN `localStorage`, NOT A SHIM (measured 2026-10-29: `deno test` runs with Deno's real
 * `sessionStorage`, so an object installed on `globalThis` is ignored by the page - which reads the global, and
 * got Deno's empty one: `armRenewal` returned at its first guard and the timer test asserted nothing at all).
 * The store moved from `sessionStorage` to `localStorage` on 2026-10-31 (card t20261031-194335-9947) and the
 * measurement is the reason it is Deno's real one rather than a shim. Every key this test writes is its own
 * machine's and is removed again, so one test cannot lend its credential to the next - AND NO OTHER FILE'S:
 * a sweep of every `loom*` key would be a delete of another test file's lease, which under `--parallel` is
 * writing to the same store at the same time (2026-12-19, `tests/client_panel_address_test.ts`).
 * The timer globals are WRAPPED rather than replaced, so a test can count what the page armed and what it
 * let go.
 */
async function pageWith(credential: Credential, exp: number) {
  const g = globalThis as unknown as Record<string, unknown>;
  g.LOOM_ACCOUNT_ORIGIN = "https://account.test";
  g.LOOM_CAPS_DEVICES = false;
  const store = g.localStorage as Storage;
  clearLooms(store);
  writeCredential(store as unknown as CredentialStore, { ...credential, exp });
  store.setItem(LEASE_KEY + ":" + credential.deviceId, credential.lease);
  // AND THE MACHINE IS IN THE ADDRESS, which is the only place it is (card t20261031-194335-9947): a page at
  // `/server/<device>/` finds its device in `location.pathname`, and a test that stubbed a store instead would
  // be
  // testing a page that no longer exists.
  Object.defineProperty(globalThis, "location", {
    value: {
      pathname: "/server/" + credential.deviceId + "/",
      search: "",
      origin: "https://relay.test",
      host: "relay.test",
    },
    configurable: true,
  });

  const armed: Array<{ handle: number; ms: number; fire: () => void }> = [];
  const cleared: number[] = [];
  const realSet = globalThis.setTimeout;
  const realClear = globalThis.clearTimeout;
  let next = 1;
  g.setTimeout = ((fire: () => void, ms: number) => {
    const handle = next++;
    armed.push({ handle, ms, fire });
    return handle as unknown as number;
  }) as unknown as typeof globalThis.setTimeout;
  g.clearTimeout = ((handle: number) => {
    cleared.push(handle);
  }) as unknown as typeof globalThis.clearTimeout;

  const page = await import("../client/platform.relay.js") as unknown as Page;
  const restore = () => {
    g.setTimeout = realSet;
    g.clearTimeout = realClear;
    clearLooms(store);
  };
  return { page, armed, cleared, restore };
}

/**
 * THIS FILE'S OWN KEYS, taken back out - `loom.client.lease:<device>` and the credential beside it
 * (`loom-relay-credential:<device>`), and NOT every `loom*` key: the store is Deno's one process-wide
 * `localStorage` and `--parallel` runs other test files against it at the same moment.
 */
function clearLooms(store: Storage) {
  for (let i = store.length - 1; i >= 0; i--) {
    const key = store.key(i);
    if (key !== null && key.endsWith(":" + DEVICE)) store.removeItem(key);
  }
}

type CredentialStore = {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
};
const DEAD_AT = NOW - 60_000;
const CREDENTIAL: Credential = {
  deviceId: DEVICE,
  clientId: "cl_0123456789abcdef",
  lease: "loom-client.v1.dead.sig",
  exp: DEAD_AT,
};

// ── 1. THE CLAUSE THAT BLOCKED IT. `due` must ask on a page whose link is UP. ─────────────────────────────

Deno.test("client: a CONNECTED page asks for a new lease before its credential dies", async () => {
  const { page } = await pageWith(CREDENTIAL, NOW + LEASE_MS);
  const held: Credential = { ...CREDENTIAL, exp: NOW + 60_000 };
  assert(
    needsRenewal(held, NOW),
    "the fixture is the state this test is about: the credential is inside RENEW_BEFORE_MS",
  );
  const guard = page.renewalGuard(() => CREDENTIAL.lease);

  // THE STATUS OF A PAGE THAT IS WORKING - `ready`, the phase the old clause excluded - AND ONE ASK IS DUE.
  // With `seen.phase !== "ready"` put back, this assertion is what goes red, and it is the whole bug: the page
  // that most needs a renewal was the only one that never asked.
  assertEquals(
    guard.due({ phase: "ready", lease: held.lease, held, now: NOW }),
    true,
    "a ready page with an expiring credential asks",
  );

  // AND THE REST OF THE GUARD IS UNTOUCHED: one ask per credential, and a success closes the gate it opened.
  guard.asked(held.lease);
  assertEquals(
    guard.due({ phase: "ready", lease: held.lease, held, now: NOW }),
    false,
    "the same credential is not asked for twice",
  );

  // A CREDENTIAL WITH TIME LEFT ASKS FOR NOTHING, whatever the link is doing - so the clause was not exchanged
  // for a page that asks always.
  const far: Credential = { ...CREDENTIAL, exp: NOW + LEASE_MS };
  assertEquals(
    page.renewalGuard(() => far.lease).due({
      phase: "ready",
      lease: far.lease,
      held: far,
      now: NOW,
    }),
    false,
    "a credential with more than RENEW_BEFORE_MS left does not ask",
  );
});

// ── 2. THE ARMING RULE, which is arithmetic and nothing else. ──────────────────────────────────────────────

Deno.test("client: the renewal timer is armed from the credential's OWN exp, not from a fixed interval", async () => {
  const { page } = await pageWith(CREDENTIAL, NOW + LEASE_MS);

  // THE MOMENT IS `exp - RENEW_BEFORE_MS`, and it moves with the credential: two arbitrary expiries, two waits.
  assertEquals(
    page.renewalDelay({ ...CREDENTIAL, exp: NOW + LEASE_MS }, NOW),
    LEASE_MS - RENEW_BEFORE_MS,
  );
  assertEquals(
    page.renewalDelay({ ...CREDENTIAL, exp: NOW + 7 * 60_000 }, NOW),
    7 * 60_000 - RENEW_BEFORE_MS,
  );

  // A CREDENTIAL ALREADY INSIDE THE WINDOW IS ASKED FOR NOW, not scheduled for a wait that is over: this is the
  // tab whose timers the browser throttled while it was hidden, and the number must not be negative.
  assertEquals(page.renewalDelay({ ...CREDENTIAL, exp: NOW + 30_000 }, NOW), 0);
  assertEquals(page.renewalDelay({ ...CREDENTIAL, exp: NOW - 60_000 }, NOW), 0);
  // AND NOTHING CAN BE ARMED FROM A CREDENTIAL THAT IS NOT THERE.
  assertEquals(page.renewalDelay(null, NOW), null);
});

Deno.test("client: one timer per connection - armed from exp, cancelled, and never two at once", async () => {
  // THE REAL CLOCK, because `armRenewal` reads `Date.now()` itself: a fixture written against `NOW` would be a
  // credential 67 days in the future and the delay would be 67 days.
  const exp = Date.now() + LEASE_MS;
  const { page, armed, cleared, restore } = await pageWith(CREDENTIAL, exp);
  try {
    // THE PAGE'S OWN `Date.now()` READS SOMEWHERE BETWEEN THESE TWO, so the delay it arms is bounded by
    // them EXACTLY - `exp - RENEW_BEFORE_MS - now` lies in [target - after, target - before]. This was a
    // 50 ms tolerance against one clock read AFTER the call, and under the full suite (which inflates
    // wall-clock by 2-5x) the gap between the page's read and the test's exceeded 50 ms and failed
    // (2026-12-19, `client_renewal_timer_test.ts`, off by 1 ms over).
    const target = exp - RENEW_BEFORE_MS;
    const before = Date.now();
    page.armRenewal();
    const after = Date.now();
    assertEquals(armed.length, 1, "a connection arms exactly one renewal timer");
    const armedMs = armed[0].ms;
    // THE DELAY IS THE RULE: `exp - RENEW_BEFORE_MS - now`, not a poll and not a fixed interval.
    assert(
      armedMs >= target - after && armedMs <= target - before,
      `the timer waits for exp - RENEW_BEFORE_MS (got ${armedMs} ms, expected ${target - after}..${
        target - before
      })`,
    );

    // A SECOND ARMING REPLACES THE FIRST, so a reconnect cannot leave the old wait behind: one connection, one
    // timer. This assertion is what goes red when the disarm before arming is removed.
    page.armRenewal();
    assertEquals(armed.length, 2, "a second arming arms another timer");
    assertEquals(cleared, [armed[0].handle], "and it lets the first one go");

    // AND THE CONNECTION GOING TAKES IT AWAY. Without this line a stopped page keeps a timer that would ask the
    // account for a lease and then insist on dialling a machine the page has told a person is gone.
    page.disarmRenewal();
    assertEquals(cleared, [armed[0].handle, armed[1].handle], "disarming clears the live timer");
  } finally {
    restore();
    page.disarmRenewal();
  }
});

// ── 3. THE BRANCH A REFUSED DIAL NEVER HAD. ──────────────────────────────────────────────────────────────

Deno.test("client: a dial with a stale credential re-mints instead of dialling it again", async () => {
  const { page } = await pageWith(CREDENTIAL, DEAD_AT);
  const stale: Credential = { ...CREDENTIAL, exp: NOW - 60_000 };
  const fresh: Credential = { ...CREDENTIAL, exp: NOW + LEASE_MS };
  const ask = (held: Credential | null, lease: string, asking: boolean) =>
    page.dialDecision(held, lease, asking, NOW);

  // STALE AND NOTHING IN FLIGHT: the dial must NOT go out, and the account is asked. `false` here is the dead
  // end the card describes - the same expired lease on the wire, refused with the same bytes, for ever.
  assertEquals(
    ask(stale, stale.lease, false),
    "mint",
    "a stale credential is re-minted, not dialled",
  );
  // THE ASK IS ALREADY OUT: the answer dials, so this dial waits rather than spending a second ask.
  assertEquals(
    ask(stale, stale.lease, true),
    "wait",
    "an ask in flight is waited for, not repeated",
  );
  // A GOOD CREDENTIAL IS DIALLEED: what is wrong then is the LINK, which is the relay's fact and the page's dial.
  assertEquals(ask(fresh, fresh.lease, false), "dial", "a good credential may be dialled");
  // AND A PAGE WITH NO CREDENTIAL AT ALL IS NOT STALE, it is empty: `startRemote` has its own sentence for that.
  assertEquals(ask(null, "", false), "dial", "no credential is not a stale one");
  assertEquals(ask(stale, "", false), "dial", "no lease string is not a stale one");
});

// ── 4. AND THE WIRING: the seam that dials consults that decision. ────────────────────────────────────────

Deno.test("client: the repair a send's retry and the Retry press take does not put a stale lease on the wire", async () => {
  // `relinkNow` IS THE SEAM (`client/conversation.js` calls it and nothing else about the link), and it is the
  // same act a returning tab, a send's retry and the `failed to connect` Retry press take. `__started` is the
  // page's OWN count of dials (`startRemote` writes it at entry), so "a dial went out" is read off the page
  // rather than inferred - which is what makes deleting the re-mint from `redialNow` a red test and not a
  // passing one.
  // PAST ITS TIME BY THE PAGE'S OWN CLOCK (`Date.now`), which is the clock `mintBeforeDial` asks.
  const { page, restore } = await pageWith(CREDENTIAL, Date.now() - 60_000);
  const g = globalThis as unknown as Record<string, unknown>;
  const realFetch = g.fetch;
  const asked: string[] = [];
  g.fetch = ((url: string) => {
    asked.push(String(url));
    // THE ACCOUNT SAYING NO TO THE RENEWAL, which is the settled failure `answerRefusal` has words for.
    return Promise.resolve(
      new Response(JSON.stringify({ error: "phone_revoked" }), { status: 403 }),
    );
  }) as unknown as typeof globalThis.fetch;
  try {
    const before = typeof g.__started === "number" ? g.__started : 0;
    page.relinkNow();
    // THE REAL TIMER: `pageWith` has replaced `globalThis.setTimeout` with a counting stub, so a sleep written
    // against the global would push a callback that nothing ever fires (measured: "Promise resolution is still
    // pending but the event loop has already resolved", 2026-10-29).
    await new Promise((r) => REAL_SET.r(() => r(null), 50));
    assertEquals(asked.length, 1, "the stale credential is re-minted, not dialled");
    // AND IT IS THE RENEWAL, which is the better of the two ways to replace a stale credential: `renew()`
    // names the `clientId` this browser already has, so the account revokes that row as it issues the next
    // lease and one browser keeps one slot. (The press-free MINT is the other way, and it is for a browser
    // that holds no credential at all - `tests/client_panel_address_test.ts` drives that one.)
    assert(
      asked[0].endsWith("/apis/client/lease"),
      "and the ask is the account's renewal: " + asked[0],
    );
    assertEquals(
      typeof g.__started === "number" ? g.__started : 0,
      before,
      "and NO dial carried the stale lease (deleting the re-mint branch makes this a dial)",
    );
  } finally {
    g.fetch = realFetch;
    restore();
  }
});
