/**
 * THE RELAY CLIENT'S THREE ANSWERS, DRIVEN BY HAND (card t20261022-032215-74eb).
 *
 * WHAT IS BEING PINNED, and it is Xiaohu's requirement stated twice: "when there is no permission, or when the
 * credential has expired, must not sit at `connecting...`. It should redirect to the account page immediately" -
 * and then, correcting the design, "the third case, a credential accepted and the machine genuinely absent,
 * should ALSO redirect, so the person can see which machines are online and which are not."
 *
 * SO THE PAGE HAS THREE ANSWERS AND ONE NON-ANSWER, AND THE NON-ANSWER IS THE ONE EASY TO BREAK:
 *
 *   no credential (no lease, no ticket)          -> the account
 *   the account refused the credential (401/403) -> the account
 *   the relay says there is no device            -> the account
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

interface Platform {
  openingMove(ticket: string | null): string;
  leavingFor(status: Status | null): string | null;
  refusedByCredential(status: number | undefined): boolean;
  accountAddress(reason: string, device: string, accountOrigin: string): string;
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
  // 401 and 403 are the account saying it will not take this credential - expired, revoked, or a browser it
  // does not know - and no renewal from this page can fix any of them.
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
