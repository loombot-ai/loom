/**
 * THE RELAY CLIENT'S THREE ANSWERS, DRIVEN BY HAND (card t20261022-032215-74eb).
 *
 * WHAT IS BEING PINNED, and it is Xiaohu's requirement stated twice: "when there is no permission, or when the
 * credential has expired, must not sit at `connecting...`. It should redirect to the account page immediately" -
 * and then, correcting the design, "the third case, a credential accepted and the machine genuinely absent,
 * should ALSO redirect, so the person can see which machines are online and which are not."
 *
 * SO THE PAGE HAS TWO ANSWERS AND TWO NON-ANSWERS, AND THE NON-ANSWERS ARE THE ONES EASY TO BREAK:
 *
 *   no credential (no lease, no ticket)          -> the account
 *   the relay says there is no device            -> the account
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
 *                                                   state - `tunnelUp` exists for that window)
 *
 * WHY THIS IS A TEST OF FUNCTIONS AND NOT OF THE PAGE. `client/platform.relay.js` is only ever run by a
 * browser, so nothing in it is reachable from `deno test` unless a decision is a function of its own - the
 * conclusion the two-bug hunt of 2026-10-18 reached about this file, and the reason `renewalGuard` and
 * `tunnelUp` are spelled the way they are. The module is imported DYNAMICALLY, after the names a build replaces
 * are put on `globalThis`, because a static import is hoisted above them and the page reads them as it loads.
 */
import { assert, assertEquals } from "@std/assert";
import { NO_DEVICE_CLOSE } from "../relay/protocol.ts";

type Status = { phase: string; why: string | null };

/** What the account answered a renewal with, as `relay/peer/credential.ts` `renewCredential` reports it. */
type Refusal = { why?: string; status?: number };

/** The sentence, and at most one press, that the page is owed for a refusal (`client/platform.relay.js`). */
type RefusalPlan = {
  say: { ok: boolean; why: string; repair: { href: string; label: string } | null };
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

interface Platform {
  openingMove(ticket: string | null): string;
  leavingFor(status: Status | null): string | null;
  refusedByCredential(status: number | undefined): boolean;
  unrenewable(status: number | undefined): boolean;
  repairDoor(device: string, accountOrigin: string): { href: string; label: string };
  refusalDoor(device: string, accountOrigin: string): { href: string; label: string };
  refusalSentence(failure: Refusal | null): string;
  refusalAct(failure: Refusal, where: { device: string; accountOrigin: string }): RefusalPlan;
  carryOutRefusal(plan: RefusalPlan, acts: RefusalActs): RefusalPlan;
  accountAddress(reason: string, device: string, accountOrigin: string): string;
  announce(what: { ok: boolean; why?: string }): void;
  whenCarried(fn: (what: { ok: boolean; why?: string }) => void): void;
  onSaid(fn: (what: { ok: boolean; why?: string }) => void): void;
}

async function platform(): Promise<Platform> {
  const g = globalThis as unknown as Record<string, unknown>;
  // THE DOCUMENT'S OWN LINE, and the caps a build folds out: set before the import, read as the module loads.
  g.LOOM_ACCOUNT_ORIGIN = "https://loombot.test";
  g.LOOM_CAPS_ACCOUNT = true;
  g.LOOM_CAPS_DEVICES = false;
  g.LOOM_CAPS_PAIRING = false;
  return await import("../client/platform.relay.js") as unknown as Platform;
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
  for (const phase of ["dialing", "handshaking", "waiting", "offline"]) {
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

Deno.test("client: the door a repairable refusal is owed names the machine and a page it may not leave", async () => {
  const page = await platform();
  const door = page.repairDoor(DEVICE, "https://loombot.test");
  // THE SAME ADDRESS A REDIRECT WOULD USE, for the same reason: the account's own origin out of the document,
  // one fixed path, and the machine out of a credential. A press cannot be aimed anywhere a redirect could not.
  assertEquals(door.href, page.accountAddress("refused", DEVICE, "https://loombot.test"));
  assert(door.href.indexOf("device=" + DEVICE) > 0, door.href);
  // THE REASON WORD IS NOT A NEW ONE: the account page draws three arrivals, and a fourth would be a fourth
  // thing its document has to learn (`apps/loom-account/src/page.ts` `ARRIVAL_REASONS`) for an arrival that is
  // not a new case.
  assert(door.href.indexOf("why=refused") > 0, door.href);
  // AND THE WORDS SAY WHAT THE PRESS DOES rather than naming a page.
  assert(/sign in/i.test(door.label), door.label);
  // A TAB THAT DOES NOT KNOW ITS MACHINE STILL GETS A DOOR: the account page without a `device` is the same
  // page minus the marked row, and a missing device must not be a missing repair.
  assertEquals(
    page.repairDoor("", "https://loombot.test").href,
    "https://loombot.test/account?why=refused",
  );
  // A DEPLOYMENT WHOSE ORIGIN CARRIES A TRAILING SLASH still gets one path, not two slashes.
  assertEquals(
    page.repairDoor(DEVICE, "https://loombot.test/").href,
    "https://loombot.test/account?why=refused&device=" + DEVICE,
  );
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
// Card t20261024-050844-59c9. Measured on production: `POST /client/lease` answered 403 five times in four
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
 * A REFUSAL READ BY THE CODE THAT READS IT. `renewCredential` posts to `/client/lease` and hands the answer to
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

Deno.test("client: a 403 LEAVES NOTHING, and the two states that do leave still do", async () => {
  // THE DECISION IS THE ABSENCE OF A LINE, so the line is what this reads. A page that navigates cannot show a
  // sentence, so the redirect was not made slower or better-worded - it was REMOVED (2026-10-24, Xiaohu: "if I
  // am redirected, where does that sentence show?"). Put it back and this fails.
  const source = await Deno.readTextFile(new URL("../client/platform.relay.js", import.meta.url));
  assertEquals(
    /leave\(\s*REFUSED\s*\)/.test(source),
    false,
    "a refusal navigates again: `leave(REFUSED)` is back in client/platform.relay.js",
  );
  // AND THE ONE THAT MUST STILL LEAVE IS STILL THERE, because removing that would be a different bug: a page
  // whose machine is absent has nothing to say and nowhere to say it, and waiting is the state 74eb ended.
  assert(
    /leave\(\s*NO_MACHINE\s*\)/.test(source),
    "a page whose machine is absent now waits forever",
  );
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
