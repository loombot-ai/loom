/**
 * **THE CONSENT DOOR, FROM THE EDGE** (card t20261022-t20261023-042640-be0c, requirement 7).
 *
 * WHAT THIS FILE ASKS, and why it is a ROUTE test rather than a unit one: the settings sheet is served at the
 * RELAY's name, but the record it writes is the MACHINE's - so the question is not "does the route work"
 * (that is `consent_door_test.ts`) but "does a request that came down the tunnel, holding no cookie, reach
 * this route, and does the document it gets back state the truth".
 *
 * THE TWO HALVES OF A PHONE'S REQUEST ARE SEPARATE FACTS and this file asserts both:
 *   1. ADMISSION. `relay/door.ts` stamps a request that arrived over this machine's link with the mark the
 *      process minted at boot (`loombot/auth.ts` `viaRelay`), and `routes.ts` admits a marked request without a
 *      session - the edge already checked the client's lease. So `GET`/`POST /apis/consent` with the MARK and
 *      NO COOKIE must be answered, and the same request with neither must be a 401.
 *   2. THE DOCUMENT. A page served to that phone is rendered PER REQUEST by this loombot, so the sheet's
 *      traces section states this workdir's record in the bytes - the workdir, the switch, the time and the
 *      account's own address. (The EDGE's own document cannot: it is built once for every phone. That is the
 *      `CONSENT_DEFAULT` "unread" state, and `client/panel.js` replaces it with this answer down the tunnel.)
 *
 * NOTHING HERE DIALS ANYTHING: the mark is a string this test hands the server, which is exactly what
 * `serve.ts` mints and gives both the link and the routes.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { VIA_RELAY_HEADER } from "../loombot/auth.ts";
import { Registry } from "../loombot/registry.ts";
import { serveRegistry } from "../loombot/serve.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { type Door, loopbackDoor } from "../relay/door.ts";
import { consentPathOf, readConsentSection } from "../loom/providers/config.ts";
import { AUTH, sessionCookie } from "./authed.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/** The mark `serve.ts` mints at boot; `auth.ts` `viaRelay` is its only reader. */
const MARK = "consent-boot-secret";
/** The stack this machine is on: the account the consent section's link must point at. */
const ORIGIN = "https://account.test";

async function doorBody(body: AsyncIterable<Uint8Array> | Uint8Array): Promise<string> {
  const decoder = new TextDecoder();
  if (body instanceof Uint8Array) return decoder.decode(body);
  let out = "";
  for await (const chunk of body) out += decoder.decode(chunk);
  return out;
}

Deno.test("consent from the edge: a phone reaches the route with the door's mark, and no cookie", async () => {
  const root = await scratchDir("loombot_consent_relay_");
  const home = join(root, "home");
  await Deno.mkdir(home, { recursive: true });
  const reg = new Registry({
    home,
    sessionOptions: () => ({
      maxContext: DEFAULT_MAX_CONTEXT,
      workdir: home,
      provider: "scripted:[]",
      task: "",
      mode: "interactive",
    }),
  });
  const server = serveRegistry(reg, 0, {
    ...AUTH,
    scope: home,
    hostname: "127.0.0.1",
    home,
    accountAt: ORIGIN,
    relay: { isOn: () => true, start: () => Promise.resolve(), stop: () => {}, tunnelMark: MARK },
  });
  const port = (server.addr as Deno.NetAddr).port;
  const cookie = await sessionCookie(home);
  const ask = async (
    method: string,
    path: string,
    through: Door,
    body?: string,
    cookie?: string,
  ): Promise<{ status: number; body: string }> => {
    const headers: Record<string, string> = { host: "127.0.0.1:" + port };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (cookie !== undefined) headers.cookie = cookie;
    const answer = await through({
      head: { method, target: path, headers },
      body: body === undefined ? new Uint8Array(0) : new TextEncoder().encode(body),
    });
    return { status: answer.head.status, body: await doorBody(answer.body) };
  };
  // THE PHONE'S DOOR: this process's own, stamping every request with the mark and carrying NO cookie.
  const phone = loopbackDoor(port, { stamp: { name: VIA_RELAY_HEADER, value: MARK } });
  // AND A STRANGER'S: a direct request with neither mark nor cookie.
  const stranger = loopbackDoor(port);
  try {
    // **1. ADMISSION, BOTH VERBS.** Down the tunnel, no cookie, and the answer is the record.
    const read = await ask("GET", "/apis/consent", phone);
    assertEquals(read.status, 200, "the edge's request for the consent record was refused");
    const fresh = JSON.parse(read.body);
    assertEquals(fresh.state, "off");
    assertEquals(fresh.workdir, home, "the answer names the workdir the switch is about");

    const wrote = await ask("POST", "/apis/consent", phone, JSON.stringify({ upload: true }));
    assertEquals(
      wrote.status,
      200,
      "a phone could not turn uploading on: " + wrote.body.slice(0, 200),
    );
    assertEquals(JSON.parse(wrote.body).state, "on");
    // AND IT LANDED WHERE THE FEATURE READS IT: the workdir's own record, written by `setConsent`.
    assertEquals(readConsentSection(consentPathOf(home))?.upload, true);

    // **2. THE DOCUMENT THE PHONE GETS STATES IT**, because this document is rendered per request.
    const page = await ask("GET", "/", phone);
    assertEquals(page.status, 200);
    assertStringIncludes(page.body, 'id="settingsconsent"');
    assertStringIncludes(page.body, 'data-consent="on"');
    // THE BLOCK'S PROSE, and it starts with a capital because the page has ONE case rule for prose (2026-11-28;
    // `test/browser-test/role_gate.ts`, role 4 - the per-role gate's census reads it on the rendered page too).
    assertStringIncludes(page.body, "This workdir: " + home);
    assertStringIncludes(
      page.body,
      'href="' + ORIGIN + '/account/traces"',
      "the other half of the decision is not linked on the phone's copy",
    );
    assert(
      !page.body.includes("loombot.ai"),
      "the link names an account service this machine is not on",
    );

    // **3. AND NONE OF IT IS A STRANGER'S.** The same requests without the mark and without a cookie are the
    // guard's: no record read, no switch flipped, and the file is untouched by the refusal.
    const noRead = await ask("GET", "/apis/consent", stranger);
    assertEquals(
      noRead.status,
      401,
      "an unauthenticated caller read this workdir's consent record",
    );
    const noWrite = await ask(
      "POST",
      "/apis/consent",
      stranger,
      JSON.stringify({ upload: false }),
    );
    assertEquals(noWrite.status, 401, "an unauthenticated caller flipped the consent switch");
    assertEquals(
      readConsentSection(consentPathOf(home))?.upload,
      true,
      "a 401 still wrote the file",
    );

    // 4. AND AT THE MACHINE ITSELF it is the same route and the same record: a paired browser's cookie, no
    // mark, no second door. Which is what makes the sheet's one fetch work on both homes.
    const atMachine = await ask("GET", "/apis/consent", loopbackDoor(port), undefined, cookie);
    assertEquals(atMachine.status, 200, "a browser at the machine could not read the record");
    assertEquals(JSON.parse(atMachine.body).state, "on");
  } finally {
    await server.shutdown();
    await reg.closeAll();
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file. This file already removes its root in a `finally`; the registration is
// what makes it come back at all if a run is killed before that `finally` is reached.
removeScratchAtEnd();
