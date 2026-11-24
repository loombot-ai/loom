/**
 * THE RELAY CLIENT'S THREE ANSWERS, DRIVEN BY HAND (card t20261022-032215-74eb).
 *
 * WHAT IS BEING PINNED, and it is Xiaohu's requirement stated twice: "when there is no permission, or when the
 * credential has expired, must not sit at `connecting...`. It should redirect to the account page immediately" -
 * and then, correcting the design, "the third case, a credential accepted and the machine genuinely absent,
 * should ALSO redirect, so the person can see which machines are online and which are not."
 *
 * AND SINCE 2026-10-25 NO ANSWER NAVIGATES AT ALL (card t20261025-022128-934f). Every row below is a SENTENCE on
 * the page the person is already looking at and at most ONE PRESS: a status that arrives on a socket is a moment,
 * and Xiaohu's own page turned a machine's two-second reconnection into a machine that was gone.
 *
 * SO THE PAGE HAS FOUR ANSWERS AND ONE NON-ANSWER, AND THE NON-ANSWER IS THE ONE EASY TO BREAK:
 *
 *   no credential (no lease, no ticket)          -> NOT the account any more (2026-10-25). The page says what it
 *                                                  is missing, offers the account page as one press, and stays.
 *                                                  It left on the spot until then: 74eb's decision, and the same
 *                                                  flaw `99439e3` found on the 403s.
 *   the relay says there is no device            -> NOT the account any more (2026-10-25), and NOT on the first
 *                                                  answer. The answer is read again across a bounded window -
 *                                                  three reads, ~5 seconds - and a machine that comes back
 *                                                  produces NOTHING AT ALL: no sentence, no control, no
 *                                                  navigation. Only a machine that STAYS absent earns the
 *                                                  relay's own sentence, its reason word, and ONE PRESS.
 *   the account CUT THIS PHONE OFF (403)         -> NOT the account any more (2026-10-24, card
 *                                                  t20261024-050844-59c9). The page STAYS and says WHICH of the
 *                                                  account's four it was, in the account's own words, with the
 *                                                  account page as ONE PRESS under the sentence. It used to
 *                                                  redirect - `03ed`'s decision, and the flaw in it is
 *                                                  Xiaohu's question: "if I am redirected, where does that
 *                                                  sentence show?" Nowhere. A page that navigates cannot say
 *                                                  why, which is exactly what he hit on production.
 *   THE RENEWAL'S SESSION WAS NOT ON THE REQUEST -> NOT the account: the page stays, says the account's own
 *   (401)                                          sentence, and offers the sign-in. This row is card
 *                                                  t20261024-002409-03ed, and it is why `unrenewable` and
 *                                                  `refusedByCredential` are two questions: one is the four the
 *                                                  account page fixes, the other is a sign-in that is missing.
 *   THE HANDSHAKE OF A WORKING PAIR IN FLIGHT    -> nothing at all, and the page waits (it is a second, not a
 *                                                   state - `upNow` exists for that window)
 *
 * WHY THIS IS A TEST OF FUNCTIONS AND NOT OF THE PAGE. `client/platform.relay.js` is only ever run by a
 * browser, so nothing in it is reachable from `deno test` unless a decision is a function of its own - the
 * conclusion the two-bug hunt of 2026-10-18 reached about this file, and the reason `renewalGuard` and
 * `upNow` are spelled the way they are. The module is imported DYNAMICALLY, after the names a build replaces
 * are put on `globalThis`, because a static import is hoisted above them and the page reads them as it loads.
 */
import { assert, assertEquals } from "@std/assert";
import { DEVICE_UNANSWERED_CLOSE, NO_DEVICE_CLOSE } from "../relay/protocol.ts";

type Status = { phase: string; why: string | null };

/** What the account answered a renewal with, as `relay/peer/credential.ts` `renewCredential` reports it. */
type Refusal = { why?: string; status?: number };

/** A door the page may draw: an address, the words on it, and - for the two that stay - the press that leaves. */
type Door = { href: string; label: string; press?: () => void };

/**
 * The window an absent machine is given, as `client/platform.relay.js` `absentStep` reads and writes it.
 * `asks` is the budget's count (dials made at the slow cadence since the sentence) and `stopped` is whether the
 * page has given up - both optional, because a caller with no budget to spend hands the other three fields and
 * must read as a page that has spent nothing.
 */
type Grace = {
  rereads: number;
  since: number | null;
  said: boolean;
  asks?: number;
  stopped?: boolean;
};

/**
 * The sentence, at most one door, and at most one press, that the page is owed for a refusal
 * (`client/platform.relay.js`). `retry` is the press that is not a door: it has nowhere to go, and it asks the
 * relay again - the only way out of `failed to connect` (Xiaohu, 2026-10-29).
 */
type RefusalPlan = {
  say: {
    ok: boolean;
    why: string;
    repair: Door | null;
    retry?: Door | { label: string; press: () => void } | null;
  };
};

/**
 * THE PAGE'S OWN ACTS, HANDED TO `carryOutRefusal` SO THAT THE ORDER CAN BE RECORDED RATHER THAN ASSUMED.
 * `go` IS IN THE TYPE AND IS NEVER CALLED by the page any more: a test passes one to prove that nothing
 * navigates, and it is optional so that a caller cannot be obliged to write a leave it must not have.
 */
type RefusalActs = {
  say(what: RefusalPlan["say"]): void;
  stop(): void;
  go?(reason: string): void;
};

const WHERE = { device: "a".repeat(32), accountOrigin: "https://loombot.test" };

/**
 * THE RELAY'S OWN ORIGIN - AND IT IS READ OFF `location`, NOT SPELLED, because that is the property being pinned
 * (2026-11-12): the relay serves THIS document, so the page's own origin IS the relay's, in production
 * (`https://relay.loombot.ai`) and on a local stack alike. A literal in the source would send a stack's person to
 * production; a literal in a test would stop anyone noticing that it does.
 */
const RELAY_ORIGIN = "https://relay.test";

interface Platform {
  openingMove(ticket: string | null): string;
  leavingFor(status: Status | null): string | null;
  refusedByCredential(status: number | undefined): boolean;
  unrenewable(status: number | undefined): boolean;
  repairDoor(): { href: string; label: string };
  refusalDoor(device: string, accountOrigin: string): { href: string; label: string };
  doorAddress(relayOrigin: string): string;
  refusalSentence(failure: Refusal | null): string;
  refusalAct(failure: Refusal, where: { device: string; accountOrigin: string }): RefusalPlan;
  carryOutRefusal(plan: RefusalPlan, acts: RefusalActs): RefusalPlan;
  accountAddress(reason: string, device: string, accountOrigin: string): string;
  announce(what: { ok: boolean; why?: string }): void;
  whenCarried(fn: (what: { ok: boolean; why?: string }) => void): void;
  onSaid(fn: (what: { ok: boolean; why?: string }) => void): void;
  absentGrace(): Grace;
  linkUpStep(wasUp: boolean, status: Status | null): { up: boolean; changed: boolean };
  heldStatus(phase: string, why: string | null): Status;
  absentStep(
    grace: Grace,
    status: Status | null,
    now: number,
  ): { grace: Grace; act: string; gap?: number };
  absentAct(
    status: Status | null,
    where: { device: string; accountOrigin: string; failed?: boolean },
  ): RefusalPlan;
  /** May this sentence say the page has stopped asking? Only the one that carries its way out (`saidStop`). */
  saidStop(what: RefusalPlan["say"] | null): boolean;
  absentSentence(status: Status | null): string;
  /** The words a person reads after the window's one retry was answered the same way (card t20261123-212727-7052). */
  UNREACHABLE_SENTENCE: string;
  noCredentialAct(): RefusalPlan;
  pressDoor(): Door;
  ABSENT_REREADS: number;
  ABSENT_GAP_MS: number;
  ABSENT_RETRY_MS: number;
  ABSENT_DEADLINE_MS: number;
  ABSENT_GIVE_UP_ASKS: number;
}

/**
 * THE PAGE'S MODULE, LOADED - and `fresh` IS A SECOND INSTANCE OF IT, not a convenience.
 *
 * `left` IS MODULE STATE (`client/platform.relay.js` `leave`: a page leaves ONCE), so two tests that both press a
 * door are two pages - exactly as two tabs would be - and Deno caches a module by URL, so the query is what asks
 * for another one. Without it the second test's press is correctly refused by the first test's guard, and the test
 * would be measuring the order it happened to run in.
 */
async function platform(fresh = ""): Promise<Platform> {
  const g = globalThis as unknown as Record<string, unknown>;
  // THE DOCUMENT'S OWN LINE: set before the import, read as the module loads.
  g.LOOM_ACCOUNT_ORIGIN = "https://loombot.test";
  g.LOOM_CAPS_DEVICES = false;
  const spec = "../client/platform.relay.js" + (fresh === "" ? "" : "?page=" + fresh);
  return await import(spec) as unknown as Platform;
}

const DEVICE = "0ff668d0c0946256c4282fc6ca7af3cd";

Deno.test("client: NO CREDENTIAL is not a state to wait in - a page with no lease and no ticket goes", async () => {
  const page = await platform();
  // No ticket: nothing is in flight, nothing will mint a session, and the account is the only page that can
  // say why. This is the FIRST of the four runs, and the answer is a constant rather than a wait.
  assertEquals(page.openingMove(null), "no-credential");
  // A ticket is the one thing that still goes out first: the claim is what turns a visit into a credential.
  assertEquals(page.openingMove("a-ticket"), "claim");
});

Deno.test("client: the relay's 'there is no machine' is acted on, and the handshake of a working pair is NOT", async () => {
  const page = await platform();
  // THE THIRD STATE, and it is the relay's own sentence rather than anything this page worked out.
  assertEquals(
    page.leavingFor({ phase: "stopped", why: NO_DEVICE_CLOSE.reason }),
    "no-machine",
    "the relay said there is no device and the page stayed",
  );
  // AND THE ONE WAIT THAT STAYS. A dial in flight, a handshake half done, a link waiting out its backoff: all
  // three are states a working link passes through, and leaving on any of them would be a page that redirects
  // away from a machine that is answering.
  for (const phase of ["dialing", "handshaking", "joined", "waiting", "offline"]) {
    assertEquals(
      page.leavingFor({ phase: phase, why: null }),
      null,
      "the page left during " + phase + ", which is not an answer",
    );
  }
  // A READY LINK IS THE HEALTHY ONE (the fourth run): nothing happens.
  assertEquals(page.leavingFor({ phase: "ready", why: null }), null);
  // AND A STOPPED LINK IS NOT AUTOMATICALLY THIS STATE: `client.stop()` reaches `stopped` too, and a page
  // cleaning up after itself must not read its own cleanup as the relay telling it something.
  assertEquals(
    page.leavingFor({ phase: "stopped", why: "the link to that machine dropped" }),
    null,
  );
  assertEquals(page.leavingFor({ phase: "stopped", why: "stopped" }), null);
});

Deno.test("client: a refused credential leaves, a network that did not answer does not", async () => {
  const page = await platform();
  // 401 and 403 are both the account ANSWERING, which is what makes it worth saying anything at all about the
  // credential - which of the two sends a person away is `unrenewable`'s question, asked below.
  assert(page.refusedByCredential(401), "401 is a refusal");
  assert(page.refusedByCredential(403), "403 is a refusal");
  // EVERYTHING ELSE IS A FAILURE TO ASK, and reporting it as a taken-away credential would be the page making
  // up the one fact it must not: a network that dropped is not an account that said no.
  for (const status of [undefined, 0, 429, 500, 503, 200]) {
    assertEquals(
      page.refusedByCredential(status),
      false,
      "status " + String(status) + " was read as a refusal",
    );
  }
});

Deno.test("client: 403 leaves for the account and 401 keeps the page where it is", async () => {
  const page = await platform();
  // THE SPLIT IS THE BUG (card t20261024-002409-03ed). The account answers a renewal in two ways that used to
  // be one `leave`: 403 is the account refusing THIS PHONE - kicked, the machine gone, no subscription, no free
  // slot - and every one of those is fixed on the account page and by nothing here. 401 is "the account's
  // session was not on this request", which a press of Connect repairs, and leaving on it took Xiaohu off his
  // machine on a phone and asked him to start again over a login that was never broken.
  assert(page.unrenewable(403), "403 is the account refusing this phone, so it earns the redirect");
  for (const status of [401, 404, 400, 409, 429, 500, 503, 200, 0, undefined]) {
    assertEquals(
      page.unrenewable(status),
      false,
      "status " + String(status) + " must not send a person away from his machine",
    );
  }
  // AND A 404 IS THE ONE STATUTORY HOLE (the clientId is not this account's): it is not a refusal at all, so it
  // keeps the page too - with the same door, which is `repairDoor` below.
  assertEquals(
    page.refusedByCredential(404),
    false,
    "a 404 is not the account refusing a credential",
  );
});

Deno.test("client: a 401's press is the DOOR, at this page's own origin and with no page named by hand", async () => {
  const page = await platform();
  const g = globalThis as unknown as Record<string, unknown>;
  // THE BROWSER THIS TEST NEEDS: the origin the door is derived from, and nothing else on this path.
  g.location = { origin: RELAY_ORIGIN, replace: () => true, search: "" };
  const door = page.repairDoor();
  // IT IS THE RELAY'S FRONT PAGE (2026-11-12, the owner: a failure used to send him to the account page, which no
  // longer lists machines) - and it RESOLVES TO THE ORIGIN THIS DOCUMENT WAS SERVED FROM, which is what makes a
  // local stack send its own person to its own door.
  assertEquals(door.href, RELAY_ORIGIN + "/");
  assertEquals(new URL(door.href).origin, RELAY_ORIGIN);
  // THE WORDS SAY WHERE IT GOES, and the page it used to name is not in them.
  assertEquals(door.label, "your servers");
  assert(!/account page/i.test(door.label), door.label);
  // THE DOOR IS THE ROOT: no route of the account's to keep in step, and no reason word - the servers list reads
  // neither, and the word is on the sentence that carries it.
  assertEquals(door.href.indexOf("/account"), -1, door.href);
  assertEquals(door.href.indexOf("?"), -1, door.href);
  // A DEPLOYMENT WHOSE ORIGIN CARRIES A TRAILING SLASH still gets ONE slash, and an origin nobody supplied leaves
  // the address root-relative rather than "undefined/".
  assertEquals(page.doorAddress("https://relay.test/"), "https://relay.test/");
  assertEquals(page.doorAddress(""), "/");
});

Deno.test("client: the address it sends a person to names the machine, and cannot name another origin", async () => {
  const page = await platform();
  const to = page.accountAddress("no-machine", DEVICE, "https://loombot.test");
  // THE MACHINE IS IN IT: that is what makes it "back where they were" rather than the account's front page -
  // the account marks that row and says why, one press from the Connect that starts a new session. The relay's
  // own ticket is single-use and spent, so this is the only way back.
  assertEquals(to, "https://loombot.test/account?why=no-machine&device=" + DEVICE);
  // A DEPLOYMENT WHOSE ORIGIN CARRIES A TRAILING SLASH still gets one path, not two slashes.
  assertEquals(
    page.accountAddress("refused", DEVICE, "https://loombot.test/"),
    "https://loombot.test/account?why=refused&device=" + DEVICE,
  );
  // NO MACHINE KNOWN: no `device` at all, rather than an empty one the account would have to guess about.
  assertEquals(
    page.accountAddress("no-credential", "", "https://loombot.test"),
    "https://loombot.test/account?why=no-credential",
  );
  // AND A `device` IS ENCODED, so nothing in it can become a second parameter or a second origin. The account
  // re-validates it as 32 hex characters either way - this is the half that keeps the URL honest.
  const odd = page.accountAddress("no-machine", "a&b=c d/e?f#g", "https://loombot.test");
  assert(
    odd.indexOf("&b=") === -1 && odd.indexOf(" ") === -1 && odd.indexOf("#") === -1,
    "a device id was not encoded: " + odd,
  );
  assertEquals(odd.split("&").length, 2, "a device id added a parameter: " + odd);
});

// ============ THE FOUR REFUSALS ARE FOUR SENTENCES, AND NONE OF THEM NAVIGATES ============
//
// Card t20261024-050844-59c9. Measured on production: `POST /apis/client/lease` answered 403 five times in four
// hours against eighteen successes, the page went back to the account, and nothing on it - before, during or
// after - said WHICH of the account's four refusals it was. The reason was in the body the whole time.

/**
 * THE ACCOUNT'S FOUR, VERBATIM - `loom-hq/apps/loom-account/src/clients.ts` `renewClient` and `flow.ts`
 * `notEntitled`/`tooManyClients`, read on 2026-10-24.
 *
 * QUOTED AND NOT PARAPHRASED, and that is the test rather than a convenience: the defect was ONE sentence
 * standing for four, so a test that accepted "a sentence appeared" would let it ship again. If the account
 * reworks its wording this fails, and that is the point at which someone has to decide whether the page is
 * still saying the account's words.
 */
const FOUR: readonly (readonly [string, string])[] = [
  [
    "phone_revoked",
    "this client was kicked from the account: its lease runs out and is not renewed",
  ],
  ["device_revoked", "the machine this client was given is not here any more"],
  [
    "not_entitled",
    "this account has no subscription, so it renews no lease: the machine stops relaying when its lease runs out",
  ],
  [
    "too_many_clients",
    "this account already holds 8 live clients. Kick one on the account page, then pair again.",
  ],
];

/**
 * A REFUSAL READ BY THE CODE THAT READS IT. `renewCredential` posts to `/apis/client/lease` and hands the answer to
 * `failureFrom`, which is where the account's `message` becomes the `why` this page draws - so this drives the
 * whole way from the body the account sends, rather than filling in a `why` the page's own test made up.
 */
async function refusalFromAccount(answer: { status: number; body: unknown }) {
  const { renewCredential } = await import("../relay/peer/credential.ts");
  const response = new Response(
    typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body),
    { status: answer.status, headers: { "content-type": "application/json" } },
  );
  const claimed = await renewCredential({
    credential: {
      deviceId: WHERE.device,
      clientId: "c".repeat(32),
      lease: "loom-client.test",
      exp: Date.now() + 60_000,
    },
    accountOrigin: WHERE.accountOrigin,
    fetch: (() => Promise.resolve(response)) as unknown as typeof fetch,
  });
  assert(!claimed.ok, "the account refused, so this must not have been read as a credential");
  return claimed.failure;
}

Deno.test("client: each of the four refusals says its own sentence, in the account's own words", async () => {
  const page = await platform();
  const said: string[] = [];
  for (const [code, message] of FOUR) {
    const failure = await refusalFromAccount({ status: 403, body: { error: code, message } });
    assertEquals(failure.status, 403);
    const plan = page.refusalAct(failure, WHERE);
    // THE ACCOUNT'S OWN WORDS, BYTE FOR BYTE - not "contains a word from the refusal", not "is not empty".
    assertEquals(
      plan.say.why,
      message,
      code + " was answered with a different sentence: " + plan.say.why,
    );
    // AND THE PRESS IS THERE, at the account page for THIS machine: it is where each of the four is fixed, and
    // it is the same address a redirect used to carry, so a press is never a worse destination than that was.
    assert(plan.say.repair !== null, code + " offered no way to the account page");
    assertEquals(
      plan.say.repair!.href,
      page.accountAddress("refused", WHERE.device, WHERE.accountOrigin),
      code + " points somewhere other than the account page for this machine",
    );
    assert(plan.say.ok === false, code + " was reported to the page as fine");
    said.push(plan.say.why);
  }
  // FOUR REFUSALS, FOUR SENTENCES: a collapsed pair is the defect, and it is invisible to any test that only
  // asks whether something was said.
  assertEquals(
    new Set(said).size,
    FOUR.length,
    "two of the four reasons were collapsed into one sentence: " + JSON.stringify(said),
  );
  // AND NONE OF THEM IS THE 401's: a kicked client and a missing session are different things to do next.
  const session = page.refusalAct(await refusalFromAccount({ status: 401, body: {} }), WHERE);
  assertEquals(
    said.indexOf(session.say.why),
    -1,
    "a 403 was given the 401's sentence: " + session.say.why,
  );
});

Deno.test("client: a refusal is SAID before anything else happens, and nothing navigates", async () => {
  const page = await platform();
  const failure = await refusalFromAccount({
    status: 403,
    body: { error: "phone_revoked", message: FOUR[0][1] },
  });
  const calls: string[] = [];
  let announced = "";
  page.carryOutRefusal(page.refusalAct(failure, WHERE), {
    say(what) {
      calls.push("say");
      announced = what.why;
    },
    stop() {
      calls.push("stop");
    },
    go() {
      calls.push("go");
    },
  });
  // SAY, THEN STOP, AND NOTHING ELSE. `client.stop()` drives the peer to `stopped`, and that branch announces
  // its own general sentence ("the link to that machine dropped") - so a stop first is a page saying the vague
  // sentence about a refusal it could name, which is what 2026-10-18 was.
  assertEquals(
    calls,
    ["say", "stop"],
    "the refusal was carried out in the wrong order: " + calls.join(", "),
  );
  assertEquals(announced, FOUR[0][1], "the sentence that reached the page was not the account's");
});

Deno.test("client: NOTHING navigates on its own - `leave` has one call site, and it is the door's press", async () => {
  // THE DECISION IS THE ABSENCE OF A CALL, so the calls are what this reads. A page that navigates cannot show a
  // sentence - the sentence leaves with the document - and since 2026-10-25 that holds for EVERY path: the four
  // 403s (2026-10-24, `99439e3`), the claim refusal, the NO_MACHINE status and the visit with no credential at
  // all. Put any one of them back and this fails.
  const source = await Deno.readTextFile(new URL("../client/platform.relay.js", import.meta.url));
  // COMMENTS ARE NOT CODE, and this file argues in them: what is left once the lines that START a comment are
  // dropped is the one declaration and the ONE call inside `pressDoor`. A count of two is the whole rule; the
  // reason words are listed under it so the failure says WHICH path came back rather than only that one did.
  const code = source.split("\n").filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join("\n");
  assertEquals(
    (code.match(/\bleave\(/g) ?? []).length,
    2,
    "client/platform.relay.js calls `leave(` somewhere other than the door - a navigation nobody pressed",
  );
  for (const reason of ["NO_MACHINE", "REFUSED", "NO_CREDENTIAL", "move", "reason"]) {
    assertEquals(
      new RegExp("leave\\(\\s*" + reason + "\\s*\\)").test(code),
      false,
      "a path navigates again: `leave(" + reason + ")` is back in client/platform.relay.js",
    );
  }
});

Deno.test("client: a body the page could not read still says it was refused, and why it cannot say more", async () => {
  const page = await platform();
  // A PROXY'S HTML, a truncated answer, a body with no message: `readAnswer` keeps all three out, and SILENCE
  // is the one answer a person must not get - it is the defect this card exists to end.
  const failure = await refusalFromAccount({
    status: 403,
    body: "<html><body>403 Forbidden</body></html>",
  });
  const plan = page.refusalAct(failure, WHERE);
  assert(
    /refus/i.test(plan.say.why),
    "a refusal with an unreadable body said nothing about refusing: " + plan.say.why,
  );
  assert(
    /not readable/i.test(plan.say.why),
    "and it did not say the reason was unreadable: " + plan.say.why,
  );
  assert(plan.say.repair !== null, "an unreadable refusal is still repaired on the account page");
});

Deno.test("client: a 401 renewal says so, offers the sign-in, and goes nowhere", async () => {
  const page = await platform();
  const failure = await refusalFromAccount({ status: 401, body: {} });
  const calls: string[] = [];
  let why = "";
  page.carryOutRefusal(page.refusalAct(failure, WHERE), {
    say(what) {
      calls.push("say");
      why = what.why;
    },
    stop() {
      calls.push("stop");
    },
    go() {
      calls.push("go");
    },
  });
  // THE PATH 03ed BUILT, UNCHANGED: the sentence, the sign-in, no ejection, no redirect.
  assertEquals(calls, ["say", "stop"], "the 401 path changed: " + calls.join(", "));
  assert(/sign in/i.test(why), "the 401 keeps its sign-in sentence: " + why);
});

Deno.test("client: a failure that is not the account saying no carries no press", async () => {
  const page = await platform();
  // A NETWORK THAT DROPPED IS NOT A CREDENTIAL THAT WAS TAKEN AWAY, and the account page has nothing to press
  // about it: `refusedByCredential` is false for a 500, a 0 and a fetch that never answered.
  for (const status of [500, 503, 0, undefined]) {
    const plan = page.refusalAct(
      { why: "the account could not be reached: offline", status },
      WHERE,
    );
    assertEquals(
      plan.say.repair,
      null,
      "status " + String(status) + " was given a press to the account page",
    );
    assert(plan.say.why.length > 0, "status " + String(status) + " said nothing");
  }
});

Deno.test("client: a refusal HOURS into a working page still reaches the page's own line", async () => {
  // THE BUG THIS FIXES IS NOT IN THE SENTENCE, IT IS IN WHO IS STILL LISTENING (2026-10-24, card
  // t20261024-050844-59c9). `panel.js` subscribed the refusal's line with `whenCarried`, which is a ONE-SHOT
  // spent on the link's first `ready` - so on Xiaohu's page, up and working for four hours, a 403 on a renewal
  // reached no callback at all and drew nothing. The sentence was written and nobody was left to hear it.
  const page = await platform();
  const once: string[] = [];
  const always: string[] = [];
  page.whenCarried(function (what) {
    once.push(String(what.why));
  });
  page.onSaid(function (what) {
    always.push(String(what.ok ? "ok" : what.why));
  });
  // THE FIRST WORD IS THE LINK COMING UP, four hours before anything is refused.
  page.announce({ ok: true });
  page.announce({ ok: false, why: FOUR[0][1] });
  assertEquals(
    once.length,
    1,
    "the one-shot queue is one-shot, so it cannot be the refusal's channel",
  );
  assertEquals(
    always.length,
    2,
    "the permanent hearer missed an answer: " + JSON.stringify(always),
  );
  assertEquals(always[1], FOUR[0][1], "and the answer it heard was not the account's sentence");
});
// ============ AN ABSENT MACHINE IS A MOMENT, NOT A FACT (card t20261025-022128-934f) ============
//
// Xiaohu restarted loombot at about 2:25. The relay knows a machine by the socket it holds, so for the seconds the
// machine spent reconnecting its object answered "there is no machine here", the page's status callback called
// `leave(NO_MACHINE)`, and the account page he was sent to said the machine was OFFLINE. A refresh a moment later
// said ONLINE and connectable. THE NUMBERS IN THESE TESTS ARE THAT WINDOW, and each one kills a mutant:
//
//   a path that navigates without a press      -> `NOTHING navigates on its own` (the source scan above) and
//                                                 `and nothing navigates before the press`
//   a grace that never ends                    -> `a window that never gets another answer still ends`
//   a machine that returns, still sentenced    -> `a machine that comes back inside the window produces NOTHING`
//   a second navigation                        -> the press, pressed twice, in the same test

/** The relay's own answer, as `relay/peer.ts` reports it: a stopped phase with its sentence on `why`. */
const ABSENT: Status = { phase: "stopped", why: NO_DEVICE_CLOSE.reason };

/** Inside the window, the page's own dialling: no answer either way, and nothing to say about it. */
const DIALING: Status = { phase: "dialing", why: null };

/**
 * THE PAGE'S OWN READ (`readAgain`), as this test has to model it: THE COUNT MOVES WHERE A DIAL HAPPENS, and a
 * status callback can never make one - which is the second thing the dev stack taught this window (2026-10-25).
 */
function read(grace: Grace): Grace {
  return {
    rereads: grace.rereads + 1,
    since: grace.since,
    said: grace.said,
    asks: grace.asks || 0,
    stopped: false,
  };
}

/**
 * AND THE ASK, AS THE SAME FUNCTION MOVES IT: a dial at the slow cadence, counted where the dial happens
 * (`readAgain`'s `if (grace.said)`), which is the only place a status cannot reach.
 */
function asked(grace: Grace): Grace {
  return {
    rereads: grace.rereads,
    since: grace.since,
    said: grace.said,
    asks: (grace.asks || 0) + 1,
    stopped: false,
  };
}

Deno.test("client: an absent machine is read again before it is believed, and only then believed", async () => {
  const page = await platform();
  // THE ANSWER THAT STARTS THE WINDOW: the relay's first "no machine", a moment after the machine's socket went.
  // Nothing is said yet, and the page owes a read.
  const first = page.absentStep(page.absentGrace(), ABSENT, 1000);
  assertEquals(first.act, "again", "the first answer was believed on the spot");
  assertEquals(first.grace.rereads, 0, "the window started having already read");
  // READ ONE: a fresh dial, and its answer is the conviction - the machine did not come back, and the page owes
  // its sentence. THE COUNT IS ONE (2026-10-28): two were tried, and on this stack a read costs 2.0s on the wire
  // before the gap is even counted, so two of them was fifteen seconds of a person's patience for a fact the
  // relay had already given twice (the measurement is on the constants in client/platform.relay.js).
  const second = page.absentStep(read(first.grace), ABSENT, 3500);
  assertEquals(second.act, "say", "the second answer of an absent machine was not believed");
  const third = second;
  // AND THE WINDOW IS ABOUT FIVE SECONDS OF WALL CLOCK, WHICH IS NOT THE SAME AS ITS CONSTANTS ADDED UP: a read is
  // a dial, and a dial that meets no device takes 2.0s to come back (measured 2026-10-28, in Chrome, from the
  // browser's own close event). So the window is (reads x the relay's round trip) + its gaps, and THAT is what a
  // person waits. Read off the constants, so a change to either is a red gate rather than a new behaviour.
  const RELAY_ANSWER_MS = 2000;
  assertEquals(page.ABSENT_REREADS, 1, "the window reads " + page.ABSENT_REREADS + " times");
  assertEquals(page.ABSENT_GAP_MS, 500);
  const windowMs = page.ABSENT_REREADS * (RELAY_ANSWER_MS + page.ABSENT_GAP_MS);
  assert(
    windowMs >= 2000 && windowMs <= 5000,
    "the window is " + windowMs + "ms of wall clock, not 'about five seconds'",
  );
  // SAID ONCE - AND THE ASKING DOES NOT STOP THERE (card t20261029-022715-5649). This row used to read
  // `nothing`, and `nothing` was the terminal state a person met as "it does not connect until I refresh": the
  // window had spent its one read before the machine was back, and every later answer said nothing at all.
  // What a status says after the sentence is `wait` - the sentence is on the screen and the next ask is already
  // armed (`sayAbsent` arms `readAgain(ABSENT_RETRY_MS)`) - and it stays `wait` on every answer after it,
  // because "there is no machine now" is not a promise about a minute's time.
  const fourth = page.absentStep(third.grace, ABSENT, 6500);
  assertEquals(fourth.act, "wait", "the sentence became the end of the asking again");
  assertEquals(page.absentStep(fourth.grace, ABSENT, 60_000).act, "wait");
  // AND THE SENTENCE NAMES THE SLOWER CADENCE THE PAGE GOES ON ASKING AT, which is the number a reader of this
  // window needs: 10 000 against the 500 that precedes it.
  assertEquals(third.gap, page.ABSENT_RETRY_MS);
  assertEquals(page.ABSENT_RETRY_MS, 10_000);
});

/**
 * THE BUDGET, AND THE ONE THING IT MUST NEVER BECOME (Xiaohu, 2026-10-29).
 *
 * "不过机器不在我还是希望设一个上限，加错误显示（connecting -> failed to connect），用户不会觉得客户端应该无限
 * 重试" - the asking gets a count, and the count is a fact about the PAGE's own questions. It is not a deadline
 * over a dial, and that difference is the whole of card t20261029-022715-5649: the page concludes nothing from
 * silence, and the only thing it may stop on is an answer it has already been given ten times. So this test
 * drives the count the way `readAgain` moves it, requires a status of the page's own making never to stop the
 * page, and reads the wall clock off the constants rather than off patience.
 */
Deno.test("client: ten asks, then the page stops asking and says it failed", async () => {
  const page = await platform("budget");
  // THE NUMBER IS THE REPORT'S OWN: a budget changed without the sentence in the report changing is a red gate.
  assertEquals(page.ABSENT_GIVE_UP_ASKS, 10, "the budget is not the ten asks the report measured");
  // THE SENTENCE, WITH THE FIRST ASK ALREADY MADE - `sayAbsent` arms the slow cadence and `readAgain`'s tail dials
  // once on its way out, so a window that has just been told has spent one ask of the page's patience.
  const first = page.absentStep(page.absentGrace(), ABSENT, 1000);
  const said = page.absentStep(read(first.grace), ABSENT, 3500);
  assertEquals(said.act, "say");
  assertEquals(said.grace.asks, 0, "the row that says the sentence spent an ask of its own");
  let grace = asked(said.grace);
  // EVERY ASK BEFORE THE LAST IS AN ASK AND NOT AN END: the page says nothing more and stops nothing.
  for (let ask = 1; ask < page.ABSENT_GIVE_UP_ASKS; ask++) {
    const step = page.absentStep(grace, ABSENT, 4000 + ask * page.ABSENT_RETRY_MS);
    assertEquals(step.act, "wait", "the page stopped after " + ask + " asks, not at its budget");
    grace = asked(step.grace);
    assertEquals(grace.asks, ask + 1, "an ask was counted twice, or a dial was not counted");
  }
  // THE NEXT DECISION IS THE STOP, and it is the first one after the tenth ask. MUTANT: a `>=` on the wrong side
  // (a page that stops after nine), and a budget that is `wait` forever (the state the owner reported).
  const stop = page.absentStep(
    grace,
    ABSENT,
    4000 + page.ABSENT_GIVE_UP_ASKS * page.ABSENT_RETRY_MS,
  );
  assertEquals(stop.act, "stop", 'ten answers of "there is no machine" did not end the asking');
  assertEquals(stop.grace.stopped, true);
  assertEquals(stop.grace.asks, page.ABSENT_GIVE_UP_ASKS, "the page counted a dial it never made");
  // SAID ONCE AND THEN HELD: every answer after the stop is `nothing`, so the sentence, the word on the status line
  // and the press are drawn once and stay put. MUTANT: the row above returning `stop` again (a failure re-said at
  // every answer) or `wait` (a page that goes on asking after it has said it will not).
  for (let t = 0; t < 90_000; t += 10_000) {
    assertEquals(
      page.absentStep(stop.grace, ABSENT, 200_000 + t).act,
      "nothing",
      "the stopped page spoke again at " + t + "ms",
    );
  }
  // ============ AND NO STATUS OF THE PAGE'S OWN MAKING MAY STOP IT ============
  //
  // `dialing` is this page's dial in flight, and a page that stopped on it would be a page concluding that a dial
  // failed - the deadline card t20261029-022715-5649 deleted, arriving through the back door. At the budget it is
  // the tenth ask's own phase, so this is the row that decides whether the stop waits for the answer or guesses
  // at it: it WAITS, and the answer is what stops the page.
  assertEquals(
    page.absentStep(grace, DIALING, 300_000).act,
    "wait",
    "a dial in flight was read as an answer: the page has a handshake deadline again",
  );
  assertEquals(
    page.absentStep(stop.grace, DIALING, 300_000).act,
    "nothing",
    "a stopped window was re-opened by a dial in flight",
  );
  // A MACHINE THAT COMES BACK CLEARS BOTH HALVES - the count and the stop - because a machine that goes absent
  // again later is a new absence rather than the tail of this one.
  const back = page.absentStep(stop.grace, { phase: "ready", why: null }, 400_000);
  assertEquals(back.act, "nothing");
  assertEquals(back.grace.stopped, false, "the stop outlived the machine that came back");
  assertEquals(back.grace.asks, 0, "the budget outlived the machine that came back");
  // AND THE WALL CLOCK IS THE OWNER'S TWO MINUTES: the sentence at about six seconds, ten asks at
  // `ABSENT_RETRY_MS`, the last answer inside two. Read off the constants, so a budget raised past the window a
  // person was promised is a red gate rather than a new patience nobody chose.
  const RELAY_ANSWER_MS = 2000;
  const sentenceMs = page.ABSENT_REREADS * (RELAY_ANSWER_MS + page.ABSENT_GAP_MS);
  const wallMs = sentenceMs + page.ABSENT_GIVE_UP_ASKS * page.ABSENT_RETRY_MS + RELAY_ANSWER_MS;
  assert(
    wallMs <= 120_000,
    "the page takes " + wallMs +
      "ms to reach `failed to connect`, outside the two minutes a person was promised",
  );
});

Deno.test("client: a status that repeats is not a second read - a frozen answer costs nothing", async () => {
  const page = await platform();
  // THE DEFECT THE DEV STACK FOUND (2026-10-25), and it is the one that mattered: after `NO_DEVICE_CLOSE` the peer
  // STOPS, so the page's own ticker reports the SAME stopped answer once a second. A window that counted statuses
  // counted three reads in two seconds, said the sentence, and never made its first re-dial at all - a page
  // concluding inside the very window that exists to widen it.
  let grace = page.absentStep(page.absentGrace(), ABSENT, 0).grace;
  for (let t = 1000; t <= 6000; t += 1000) {
    const step = page.absentStep(grace, ABSENT, t);
    grace = step.grace;
    assertEquals(step.act, "again", "a frozen answer stopped asking for a read at " + t + "ms");
    assertEquals(grace.rereads, 0, "a repeated answer was counted as a read at " + t + "ms");
  }
  // AND THE DEADLINE IS STILL WHAT CLOSES A WINDOW NOBODY EVER READS AGAIN.
  const closed = page.absentStep(grace, ABSENT, page.ABSENT_DEADLINE_MS);
  assertEquals(closed.act, "say", "a window with no reads ever made never closed");
});

Deno.test("client: a machine that comes back inside the window produces NOTHING", async () => {
  const page = await platform();
  const first = page.absentStep(page.absentGrace(), ABSENT, 1000);
  assertEquals(first.act, "again");
  // THE MACHINE RECONNECTED: the relay admitted the socket, the pair handshook, and the page is READY - which is
  // exactly the refresh Xiaohu did by hand at ~2:25.
  const back = page.absentStep(first.grace, { phase: "ready", why: null }, 2000);
  assertEquals(
    back.act,
    "nothing",
    "a machine that returned was still reported as absent: " + back.act,
  );
  // AND THE WINDOW IS GIVEN BACK rather than paused: a machine that goes absent again later is a NEW absence.
  assertEquals(back.grace.rereads, 0);
  assertEquals(back.grace.since, null);
  assertEquals(back.grace.said, false);
  // AND `handshaking` IS NOT THE SAME FACT, WHICH IS WHAT THE LIVE RELAY TAUGHT ON 2026-10-28. It used to be treated
  // as one - "the relay admitted this page's socket, so a device is attached" - and that is true of a machine that
  // is on its way back. It is ALSO the phase of every dial before its answer: with no device at all the relay
  // admits, says `NO_DEVICE_CLOSE` and closes two seconds later, and the page reports `handshaking` in between.
  // Counting those as recoveries reset the window on every read, and the relay's sentence reached nobody.
  const admitted = page.absentStep(read(first.grace), { phase: "handshaking", why: null }, 2000);
  assertEquals(admitted.act, "hold", "an unanswered handshake is being treated as an answer");
  assertEquals(admitted.grace.rereads, 1, "a held handshake threw the window's count away");
  assertEquals(admitted.grace.since, first.grace.since, "a held handshake restarted the window");
  const again = page.absentStep(back.grace, ABSENT, 60_000);
  assertEquals(again.act, "again", "a second absence inherited the first one's window");
  assertEquals(again.grace.rereads, 0, "a new window started having already read");
});

/**
 * ============ THE LINK SAYS IT IS UP TWICE AND THE PAGE ANNOUNCES IT ONCE (2026-10-29) ============
 *
 * `joined` is the relay saying a machine answered this page's join (`relay/protocol.ts` `encodePeerAck`), and
 * `ready` is that machine's hello one message later. Both are the same connection, so the announcement - which
 * is what drains the queue of callers that arrived before the link did, and what a person sees as the OK -
 * fires on the TRANSITION and not on the phase. This is that decision, held still, because the failure it
 * prevents is invisible: a second OK re-runs every listener, and `announce` is not idempotent.
 */
Deno.test("client: an answered join is UP once, and the hello behind it is not a second state change", async () => {
  const page = await platform();
  // NOTHING IS UP BEFORE THE RELAY ANSWERS.
  assertEquals(page.linkUpStep(false, { phase: "handshaking", why: null }), {
    up: false,
    changed: false,
  });
  assertEquals(page.linkUpStep(false, { phase: "dialing", why: null }), {
    up: false,
    changed: false,
  });
  assertEquals(page.linkUpStep(false, null), { up: false, changed: false });
  // THE ANSWER IS A STATE CHANGE, and it is the first one - this is the message that did not exist before, so
  // `handshaking` was the phase of a live machine and of no machine at once.
  assertEquals(page.linkUpStep(false, { phase: "joined", why: null }), { up: true, changed: true });
  // AND THE HELLO BEHIND IT IS NOT A SECOND ONE.
  assertEquals(
    page.linkUpStep(true, { phase: "ready", why: null }),
    { up: true, changed: false },
    "one connection announced itself twice",
  );
  // THE OLD RELAY, WHICH SENDS NO ACK AT ALL: `handshaking` straight to `ready` is still exactly one change.
  assertEquals(page.linkUpStep(false, { phase: "ready", why: null }), { up: true, changed: true });
  // AND A LINK THAT DROPS IS DOWN, so the next one is a new change rather than a continuation.
  assertEquals(page.linkUpStep(true, { phase: "waiting", why: null }), {
    up: false,
    changed: false,
  });
  assertEquals(page.linkUpStep(false, { phase: "ready", why: null }), { up: true, changed: true });
});

Deno.test("client: an ANSWERED join is not an absent machine, so nothing is read, said or counted", async () => {
  const page = await platform();
  const open = page.absentStep(page.absentGrace(), ABSENT, 1000).grace;
  // `joined` IS THE SAME ROW AS `handshaking` AND FOR A BETTER REASON: the relay has said a machine answered,
  // so the sentence this window owes ("there is no machine") would be false at the moment the page knows it.
  const answered = page.absentStep(open, page.heldStatus("joined", null), 3500);
  assertEquals(answered.act, "hold", "an answered join was treated as an absent machine");
  assertEquals(answered.grace.rereads, open.rereads, "a held join threw the window's count away");
  assertEquals(answered.grace.since, open.since, "a held join restarted the window");
  // AND IT IS NOT A RECOVERY EITHER: nothing has crossed yet, so the window is kept rather than given back -
  // `ready` is still the one row that resets it.
  assert(answered.grace.since !== null, "an answered join gave the absence window back");
});

Deno.test("client: the window's timer asks the LINK, not the clock - a held socket is not a read", async () => {
  const page = await platform();
  // THE ABSENCE THIS WINDOW WAS LOSING (measured on the live relay, 2026-10-28, device frozen: three closes a
  // second, no sentence at 105 seconds). The timer used to ask `absentStep` with NO STATUS, so the only way it could
  // hear that a machine had come back was a status callback that had already given the window back - and every
  // read it made came back as `handshaking`, which gave it back again. It asks about NOW instead, and the two
  // answers differ by the one fact the page has: is the relay still holding my socket?
  const open = page.absentStep(page.absentGrace(), ABSENT, 1000).grace;
  // HELD: a socket the relay admitted and is still holding a gap later has a device socket on the other side of it.
  const held = page.absentStep(open, page.heldStatus("handshaking", null), 3500);
  assertEquals(held.act, "hold", "the timer would read again over a socket the relay is holding");
  assertEquals(held.grace.rereads, 0, "holding a read counted as a read");
  // AND `ready` IS STILL THE ONE RECOVERY, which is a frame having crossed.
  const back = page.absentStep(open, page.heldStatus("ready", null), 3500);
  assertEquals(back.act, "nothing");
  assertEquals(back.grace.since, null);
  // NOT HELD: the relay's answer came back as a close, so the read is owed - and the no-machine answer keeps its
  // identity across the gap, which is what makes the read count as an answer rather than as a dial.
  const owed = page.absentStep(open, page.heldStatus("stopped", NO_DEVICE_CLOSE.reason), 3500);
  assertEquals(owed.act, "again", "the window stopped reading because its own timer said nothing");
});

Deno.test("client: a window that never gets another answer still ends - the grace cannot run forever", async () => {
  const page = await platform();
  let grace = page.absentStep(page.absentGrace(), ABSENT, 0).grace;
  // THE SHAPE 2026-10-18 WAS: a page asking forever and concluding nothing. Here every status after the first
  // read is a dial in flight that never completes, so NOTHING but the deadline can close the window.
  let saidAt = -1;
  for (let t = 1000; t <= 30_000; t += 1000) {
    const step = page.absentStep(grace, DIALING, t);
    grace = step.grace;
    if (step.act === "say") {
      saidAt = t;
      break;
    }
    assertEquals(
      step.act,
      "wait",
      "a dial in flight was answered with " + step.act + " at " + t + "ms",
    );
  }
  assert(saidAt > 0, "a window with no answer never closed: the grace runs forever");
  assert(
    saidAt >= page.ABSENT_DEADLINE_MS && saidAt <= page.ABSENT_DEADLINE_MS + 1000,
    "the window closed at " + saidAt + "ms, not on the " + page.ABSENT_DEADLINE_MS + "ms deadline",
  );
  // AND IT SAYS IT ONCE: every answer after the sentence is `wait` - never a second sentence, and never the
  // terminal `nothing` that made a machine's return invisible (card t20261029-022715-5649). The asking that goes
  // with it is `sayAbsent`'s: it arms `readAgain(ABSENT_RETRY_MS)` on the way out, which is pinned by
  // `tests/client_resume_redial_test.ts` ("the relay says there is no machine ... the page keeps asking").
  for (let t = saidAt; t <= saidAt + 20_000; t += 1000) {
    const step = page.absentStep(grace, DIALING, t);
    grace = step.grace;
    assertEquals(step.act, "wait", "the page said it again at " + t + "ms");
  }
});

Deno.test("client: an absent machine earns ONE sentence, its reason word and a press - nothing before it", async () => {
  const page = await platform("absent");
  const g = globalThis as unknown as Record<string, unknown>;
  const went: string[] = [];
  // THE ONLY THING THE PAGE MAY DO ON ITS OWN IS SAY IT. This `location` is the whole of the browser the test
  // needs: `leave` reads it at the press, and nothing else on this path touches it.
  g.location = { origin: RELAY_ORIGIN, replace: (to: string) => went.push(String(to)), search: "" };
  const plan = page.absentAct(ABSENT, WHERE);
  assertEquals(plan.say.ok, false);
  // THIS PAGE'S OWN WORDS, AND NO CODE IN THEM (owner, 2026-11-24). NOT the relay's: "no machine is connected to
  // the relay for this credential" is a claim about the machine taken from one moment of its socket list, and a
  // machine whose socket vanished for 300ms is running (card t20261123-212727-7052). AND NOT `(why=no-machine)`
  // EITHER: a reason token is plumbing, the same rule that keeps a route or a status number off a customer's page.
  assertEquals(
    plan.say.why.indexOf(page.UNREACHABLE_SENTENCE),
    0,
    "the sentence a person reads is not this page's own: " + plan.say.why,
  );
  assert(
    plan.say.why.indexOf("why=") === -1,
    "an internal reason code is on the line a person reads: " + plan.say.why,
  );
  // AND THE CODE STILL REACHES WHO READS IT: the account page's address (`?why=`, below) and this page's own probe,
  // which is the console line a support call asks a person for. MUTANT: `reasonLine` putting the parenthetical
  // back, or dropping the probe write.
  assertEquals(
    (globalThis as unknown as { __said?: { code?: string } }).__said?.code,
    "no-machine",
    "the branch a failure came from is nowhere a support call can read it",
  );
  // AND NO RETRY WHILE THE PAGE IS STILL ASKING: the asking IS the retry, and a button beside a timer that is
  // already running teaches a person to press it for nothing. It arrives with `stop`, and the press itself is
  // driven in `tests/client_resume_redial_test.ts` ("the budget is spent").
  assertEquals(plan.say.retry, null, "a page that is still asking offered a person a retry");
  // AND THE STOP BELONGS TO THE SENTENCE THAT CARRIES ITS WAY OUT (Xiaohu, 2026-10-29): `failed to connect` is a
  // claim about the page's own asking, so only the plan with the press on it may make it - a refusal from the
  // ACCOUNT after a stop takes the word back, which is this file's one rule (a sentence names what the page knows
  // NOW). MUTANT: `saidStop` reading `ok === false` instead, which hands the word to every refusal there is.
  assertEquals(
    page.saidStop(page.absentAct(ABSENT, { ...WHERE, failed: true }).say),
    true,
    "the sentence that carries the press does not say the page stopped",
  );
  assertEquals(page.saidStop(plan.say), false, "a page that is still asking says it has stopped");
  assertEquals(
    page.saidStop(
      page.refusalAct({ why: "the account does not know this browser", status: 401 }, WHERE).say,
    ),
    false,
    "a refused credential was read as the page's own failure to connect",
  );
  assertEquals(page.saidStop(null), false);
  // ONE CONTROL, AT THE DOOR: the relay's front page, because that is where his servers are listed with Connect
  // and Refresh under them - the account page stopped listing machines (2026-11-12).
  const door = plan.say.repair;
  assert(door !== null, "an absent machine was given no way to its servers");
  assertEquals(door!.label, "your servers");
  assertEquals(door!.href, RELAY_ORIGIN + "/");
  assertEquals(new URL(door!.href).origin, RELAY_ORIGIN);
  assertEquals(went, [], "the page navigated before anyone pressed anything");
  // THE PRESS IS THE NAVIGATION, AND ONCE: the door is drawn in TWO slots (`client/panel.js` `panelMsgDoor`), and
  // a second press must not be a second render on the account that nobody asked for.
  assert(typeof door!.press === "function", "the control cannot navigate: it carries no press");
  door!.press!();
  assertEquals(went, [door!.href], "the press did not take the person to the address it drew");
  door!.press!();
  assertEquals(went.length, 1, "a second press navigated again");
});

Deno.test("client: a page with no credential says so and offers the press - it does not leave on its own", async () => {
  const page = await platform("credential");
  const g = globalThis as unknown as Record<string, unknown>;
  const went: string[] = [];
  g.location = { origin: RELAY_ORIGIN, replace: (to: string) => went.push(String(to)), search: "" };
  // THE FIRST OF THE FOUR, and the LAST to stop leaving (2026-10-25): 74eb decided a page with nothing in flight
  // must not sit at `connecting…`, and it was right; it also left on the spot, which is the part `99439e3` undid
  // for the 403s and this undoes here.
  assertEquals(page.openingMove(null), "no-credential");
  const plan = page.noCredentialAct();
  assertEquals(plan.say.ok, false);
  assert(
    /no session/i.test(plan.say.why),
    "the page did not say what it was missing: " + plan.say.why,
  );
  assert(
    plan.say.why.indexOf("why=") === -1,
    "an internal reason code is on the line a person reads: " + plan.say.why,
  );
  assertEquals(
    (globalThis as unknown as { __said?: { code?: string } }).__said?.code,
    "no-credential",
  );
  const door = plan.say.repair;
  assert(door !== null, "a page with no session was given no way to its servers");
  // AND IT IS THE SAME DOOR (2026-11-12): a person with no session is sent FROM the door to sign-in and back to it,
  // so the account page is not needed for this either.
  assertEquals(door!.href, RELAY_ORIGIN + "/");
  assertEquals(went, [], "a page with no lease navigated on its own");
  door!.press!();
  assertEquals(went, [door!.href]);
});

Deno.test("client: every failure sentence is sent to the DOOR, and the words that named the account page are gone", async () => {
  const page = await platform("door");
  const g = globalThis as unknown as Record<string, unknown>;
  g.location = { origin: RELAY_ORIGIN, replace: () => true, search: "" };
  // THE THREE SENTENCES A PAGE THAT CANNOT REACH ITS MACHINE OWES (2026-11-12, the owner: "连不上的时候loombot还是
  // 提示跳到账户页 … relay主页是不是更合理" - it is). The absent machine, the machine that is connected and does not
  // answer, and the visit that arrived with no session at all: each carries ONE press, and it is the same door.
  const plans = [
    page.absentAct({ phase: "stopped", why: NO_DEVICE_CLOSE.reason }, WHERE),
    page.absentAct(
      { phase: "stopped", why: DEVICE_UNANSWERED_CLOSE.reason },
      { ...WHERE, failed: true },
    ),
    page.noCredentialAct(),
  ];
  for (const plan of plans) {
    const door = plan.say.repair;
    assert(door !== null, "a failure was left with no way out: " + plan.say.why);
    assertEquals(door!.href, RELAY_ORIGIN + "/", "not the door: " + door!.href);
    assertEquals(new URL(door!.href).origin, RELAY_ORIGIN);
    assertEquals(door!.label, "your servers", "the words do not say where it goes: " + door!.label);
    // AND NOTHING ON THE RENDERED LINE NAMES A PAGE THAT CANNOT HELP: not our words, not the address. The account
    // page keeps the profile, the subscription and the sign-out and lists no machines, so a failure that sent
    // someone there sent him to a page that cannot show his server, Connect it or refresh it.
    assert(
      !/account/i.test(plan.say.why + " " + door!.label),
      "the failure line still names the account page: " + plan.say.why,
    );
    assert(door!.href.indexOf("/account") === -1, door!.href);
  }
  // AND THE OLD WORDS CANNOT COME BACK BY A CALL SITE. `accountAddress` has exactly TWO occurrences in the source:
  // its own declaration and its ONE remaining caller (`refusalDoor`, the account's four 403s). So neither
  // `pressDoor` nor `repairDoor` can reach the account page without this count moving - which is a red gate rather
  // than a matter of care.
  const source = await Deno.readTextFile(new URL("../client/platform.relay.js", import.meta.url));
  assertEquals(
    (source.match(/accountAddress\(/g) ?? []).length,
    2,
    "a press on this page reaches the account page again",
  );
});

Deno.test("client: the absent sentence is this page's own, and it says so even with no status to read", async () => {
  const page = await platform();
  // THE SENTENCE IS ABOUT THE ATTEMPT AND NOT ABOUT THE MACHINE (card t20261123-212727-7052). The relay's words are
  // what the window acted on, and they are a claim about ONE MOMENT of its socket list; quoting them at a person
  // told the owner of a running machine to go and start it. MUTANT: `absentSentence` returning
  // `relaySentence(status)` for this word again, which says "no machine is connected to the relay for this
  // credential" over a 300ms blip this page has now survived twice.
  const REACHED_NOT = "could not reach the machine just now; try again in a moment.";
  assertEquals(page.UNREACHABLE_SENTENCE, REACHED_NOT, "the sentence a person reads was reworded");
  assertEquals(
    page.absentSentence({ phase: "stopped", why: NO_DEVICE_CLOSE.reason }),
    REACHED_NOT,
  );
  // AND IT MAKES NO CLAIM ABOUT THE MACHINE AND ASKS FOR NO DAEMON: the two things AC3 of that card is about. A
  // sentence that says the machine is not connected, is not running, or tells a person to start something is the
  // sentence this card deletes.
  assert(
    !/not (running|connected)|start (it|the|your)|daemon|switched off/i.test(
      page.UNREACHABLE_SENTENCE,
    ),
    "the sentence still tells a person their machine is not running: " + page.UNREACHABLE_SENTENCE,
  );
  // AND IT SAYS WHAT TO DO NEXT, which is the other half of it.
  assert(
    /try again/i.test(page.UNREACHABLE_SENTENCE),
    "the sentence leaves a person nothing to do",
  );
  // AND THE WORD LEFT THE LINE, NOT THE BUILD (owner, 2026-11-24): `leavingFor` still decides it, and the account
  // page's address still carries it (`accountAddress`, tested above) - what changed is that a person is no longer
  // shown a token they cannot act on. MUTANT: the parenthetical put back, which reds the line before this one.
  assertEquals(page.leavingFor({ phase: "stopped", why: NO_DEVICE_CLOSE.reason }), "no-machine");
  // AND A WINDOW THAT CLOSED ON ITS DEADLINE HAS NO STATUS IN HAND: the same sentence, so the page cannot end up
  // saying nothing - or the other fact's words - in that case.
  assertEquals(page.absentSentence(null), REACHED_NOT);
  assertEquals(
    page.absentSentence({ phase: "dialing", why: null }),
    REACHED_NOT,
  );
});

Deno.test("a machine that is CONNECTED and not answering is ASKED ABOUT AGAIN, in its own words", async () => {
  const p = await platform();
  // THE SECOND FACT THE RELAY CAN SAY ABOUT A LINK IT TURNED AWAY (2026-10-29, `DEVICE_UNANSWERED_CLOSE` 4005): the
  // machine's socket is alive and its application said nothing about this page's join inside `JOIN_ANSWER_MS`.
  // It must cost the page the same WINDOW as an absent machine - read again before it is believed, ask on a
  // cadence, give up with a press - and a DIFFERENT sentence, because the machine is there and may answer the next
  // join. MUTANT: `absentStep`'s `absent` left as `leavingFor(status) === NO_MACHINE`, which starts nothing; the
  // act loop then falls through to its generic branch and the person is told "the link to that machine dropped"
  // about a socket that is right there.
  const unanswered: Status = { phase: "stopped", why: DEVICE_UNANSWERED_CLOSE.reason };
  const first = p.absentStep(p.absentGrace(), unanswered, 1000);
  assertEquals(first.act, "again", "the relay's answer did not start the window: nothing will ask");
  // ONE RE-READ, THEN THE SENTENCE - the same rule as an absent machine, and the same reason.
  const said = p.absentStep(read(first.grace), unanswered, 3500);
  assertEquals(said.act, "say", "the window never reaches its sentence");
  // AND THE ASKING GOES ON AT THE SLOW CADENCE, WHICH IS THE WHOLE POINT: connected, and may answer the next join.
  // MUTANT: a `stop` before `ABSENT_GIVE_UP_ASKS`, which would make a recoverable machine a dead end.
  assertEquals(p.absentStep(said.grace, unanswered, 4000).act, "wait");
  assertEquals(
    p.absentStep(said.grace, unanswered, 4000 + p.ABSENT_RETRY_MS).act,
    "wait",
    "the page stopped asking at the first slow beat",
  );
  // THE SENTENCE AND THE DOOR CARRY THE CONNECTED MACHINE'S FACT, and the sentence carries no stop on it.
  const plan = p.absentAct(unanswered, WHERE);
  assertEquals(plan.say.why, DEVICE_UNANSWERED_CLOSE.reason);
  assertEquals(plan.say.retry ?? null, null, "the page stopped asking at the sentence");
  // AND THE PRESS IS THE DOOR. NO REASON WORD RIDES IT ANY MORE (2026-11-12): the word travelled in the account
  // page's address, and the servers list reads no query - the SENTENCE above it is where the word lives now
  // (asserted on the line before), and the press is one destination for every fact on this path.
  const g = globalThis as unknown as Record<string, unknown>;
  g.location = { origin: RELAY_ORIGIN, replace: () => true, search: "" };
  assertEquals(plan.say.repair?.href, RELAY_ORIGIN + "/", "the press is not the door");
  // AND A CODE THIS TREE HAS NEVER HEARD OF IS NO DEAD END EITHER - the deploy window in the direction that
  // matters, an OLD page meeting a NEW relay's close. Nothing here is terminal: no window, no sentence, and the
  // own reconnect keeps dialling, which is what an old page's "the link dropped" path already does.
  const unknown: Status = {
    phase: "waiting",
    why: 'socket closed: code=4099 reason="something newer"',
  };
  assertEquals(
    p.leavingFor(unknown),
    null,
    "an unknown code is being read as one of the two known answers",
  );
  assertEquals(p.absentStep(p.absentGrace(), unknown, 1000).act, "nothing");
});
