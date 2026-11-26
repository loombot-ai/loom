/**
 * THE TRACES CONSENT'S DOOR (card t20261022-t20261023-042640-be0c).
 *
 * WHAT WAS MISSING, because every assertion below is an answer to it: `loom/trace_sink.ts` carried a segment
 * to the account service, gated on `<workdir>/.loom/consent.json`, and NOTHING in the product wrote that
 * record. This file holds the three pieces that changed that: the route (`loombot/consent_api.ts`), the
 * settings sheet's section and its first picture (`shared/settings_view.ts`), and the one projection both
 * read a record through - so a document and a route cannot disagree about what a workdir's file says.
 *
 * THE STATES ARE THE POINT, and each has its own case because they mean different things:
 *   absent      OFF, with no time. Not "unknown": `../loom/segments.ts` reads an absent record as "send
 *               nothing", so a page that drew uncertainty would be saying less than the truth.
 *   {upload:true, at}   ON, and the time it was turned on.
 *   {upload:false, at}  OFF, AND THE TIME STILL THERE - the whole reason a revoke is not a delete.
 *   malformed   OFF in effect (`readConsentSection` throws and the one caller sends nothing) and the reader's
 *               own sentence on the screen, which names the file and the field.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { consentApi, consentView } from "../loombot/consent_api.ts";
import { consentPathOf, readConsentSection } from "../loom/providers/config.ts";
import { CONSENT_ACCOUNT_SLOT, CONSENT_DEFAULT, consentState } from "../shared/settings_view.ts";
import { servedPage } from "../loombot/page_assets.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/** A workdir of its own per test: consent is per workdir, and a test that shared one would be proving
 * something else. */
async function scope(): Promise<string> {
  return await scratchDir("loom-consent-");
}

function post(body: unknown): Request {
  return new Request("http://loombot.test/apis/consent", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const get = () => new Request("http://loombot.test/apis/consent");

Deno.test("consent: a workdir with NO record reads as OFF, and says it has never been on", async () => {
  const dir = await scope();
  try {
    assertEquals(consentView(dir), { state: "off", at: null, workdir: dir });
    const res = await consentApi(get(), dir);
    assertEquals(res?.status, 200);
    const answer = await res!.json();
    assertEquals(answer.state, "off");
    assertEquals(answer.at, null, "there is no time to invent for a consent that was never given");
    assertEquals(answer.workdir, dir, "the answer names the workdir, like the section does");
    // AND ABSENT IS UNCHANGED BY A READ: nothing was written to make the answer possible.
    assertEquals(readConsentSection(consentPathOf(dir)), null);
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

Deno.test("consent: turning it ON stamps a time, and the answer is the record", async () => {
  const dir = await scope();
  try {
    const res = await consentApi(post({ upload: true }), dir);
    assertEquals(res?.status, 200);
    const answer = await res!.json();
    assertEquals(answer.ok, true);
    assertEquals(answer.state, "on");
    assert(
      typeof answer.at === "string" && !Number.isNaN(Date.parse(answer.at)),
      "the record's time is an ISO-8601 one: " + answer.at,
    );
    // THE FILE IS THE RECORD: two fields, both of them, and nothing else (`parseConsent` refuses others).
    const onDisk = JSON.parse(await Deno.readTextFile(consentPathOf(dir)));
    assertEquals(Object.keys(onDisk).sort(), ["at", "upload"]);
    assertEquals(onDisk.upload, true);
    assertEquals(onDisk.at, answer.at);
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

Deno.test("consent: a REVOKE keeps `at`, which is what the record outlives the consent for", async () => {
  const dir = await scope();
  try {
    const on = await (await consentApi(post({ upload: true }), dir))!.json();
    const res = await consentApi(post({ upload: false }), dir);
    assertEquals(res?.status, 200);
    const off = await res!.json();
    assertEquals(off.ok, true);
    assertEquals(off.state, "off");
    assertEquals(
      off.at,
      on.at,
      "the revoke RESTAMPED the time - the record answers 'was this ever on, and since when'",
    );
    // AND THE FILE SAYS THE SAME THING THE ANSWER DOES, which is the property a hand-edited JSON has to hold.
    assertEquals(readConsentSection(consentPathOf(dir)), { upload: false, at: on.at });
    // The section's own words for this state carry the time rather than hiding it.
    const markup = consentState({ state: "off", at: on.at, workdir: dir });
    assertStringIncludes(markup, on.at);
    assertStringIncludes(markup, "kept after a revoke");
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

Deno.test("consent: revoking a workdir that never consented writes nothing at all", async () => {
  const dir = await scope();
  try {
    const res = await consentApi(post({ upload: false }), dir);
    assertEquals(res?.status, 200);
    const answer = await res!.json();
    assertEquals(answer.ok, true, "there was nothing to revoke, and that is not a refusal");
    assertEquals(answer.state, "off");
    assertEquals(answer.at, null, "no time may be invented for a consent that was never given");
    let exists = true;
    try {
      await Deno.stat(consentPathOf(dir));
    } catch {
      exists = false;
    }
    assertEquals(exists, false, "a revoke of nothing created a record");
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

Deno.test("consent: a MALFORMED record is 'unreadable', uploads are off, and a revoke refuses", async () => {
  const dir = await scope();
  try {
    const path = consentPathOf(dir);
    await Deno.mkdir(path.slice(0, path.lastIndexOf("/")), { recursive: true });
    // `on` rather than `upload`, which is exactly the hand edit this door exists to make unnecessary.
    const broken = '{ "on": true, "at": "2026-10-23T00:00:00.000Z" }\n';
    await Deno.writeTextFile(path, broken);
    const view = consentView(dir);
    assertEquals(view.state, "unreadable");
    assertStringIncludes(view.error ?? "", "consent.on");
    // THE REVOKE IS REFUSED RATHER THAN WRITTEN: it would have to read the time it is keeping, and this file
    // has none to keep. 409, with the state and the reader's own sentence.
    const refused = await consentApi(post({ upload: false }), dir);
    assertEquals(refused?.status, 409);
    const why = await refused!.json();
    assertEquals(why.ok, false);
    assertStringIncludes(why.reason, "consent.on");
    assertEquals(await Deno.readTextFile(path), broken, "a refused revoke rewrote the file");
    // AND TURNING IT ON IS THE REPAIR: switching it on never reads the old record, so an unreadable one can
    // be replaced by a door rather than by an editor.
    const fixed = await consentApi(post({ upload: true }), dir);
    assertEquals(fixed?.status, 200);
    assertEquals(((await fixed!.json()) as { state: string }).state, "on");
    assertEquals(readConsentSection(path)?.upload, true);
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

Deno.test("consent: a body that is not one switch is a 400, and anything but GET/POST is not this route", async () => {
  const dir = await scope();
  try {
    for (const body of [{}, { upload: "yes" }, { upload: 1 }, null, [] as unknown[]]) {
      const res = await consentApi(post(body), dir);
      assertEquals(res?.status, 400, JSON.stringify(body) + " was accepted");
      assertEquals((await res!.json()).ok, false);
    }
    const notOurs = await consentApi(
      new Request("http://loombot.test/apis/consent", { method: "DELETE" }),
      dir,
    );
    assertEquals(notOurs, null, "a method this route does not answer must fall through to the 404");
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

Deno.test("consent: the sheet's FIRST PICTURE states the record, with no script at all", async () => {
  const dir = await scope();
  try {
    const page = (consent: Parameters<typeof servedPage>[0]["consent"]) =>
      servedPage({
        rows: [],
        provider: null,
        closeable: false,
        consent,
        accountOrigin: "https://account.test",
      });
    // NEVER ON: off, and it says so rather than showing a state it does not know.
    const fresh = page({ state: "off", at: null, workdir: dir });
    assertStringIncludes(fresh, 'data-consent="off"');
    assertStringIncludes(fresh, "This workdir: " + dir);
    assertStringIncludes(fresh, "it has never been on");
    assert(
      !fresh.includes('id="consentbox" checked'),
      "the switch is drawn ON for a workdir that never was",
    );
    // ON: the box is checked in the BYTES, and the time is on the screen.
    const on = page({ state: "on", at: "2026-10-23T04:26:40.255Z", workdir: dir });
    assertStringIncludes(on, 'id="consentbox" checked');
    assertStringIncludes(on, "2026-10-23T04:26:40.255Z");
    // THE FOUR THINGS THE SECTION MUST SAY, on every one of them.
    for (const html of [fresh, on]) {
      // **THE SWITCH'S MARK IS THE PAGE'S** (2026-11-28): the checkbox paints nothing (`shared/web_panel_css.ts`,
      // .consentbox) and a glyph in a reserved cell is the state - the page's own mark, as on a model row. A
      // browser-drawn checkbox was one blue square of user-agent ink on a page whose every other mark is the
      // theme's, and it is the one thing the per-role gate's census cannot see (the box is not words).
      assertStringIncludes(html, '<span id="consentpick" class="consentpick" aria-hidden="true">');
      // AND THE STATE BLOCK'S LINES ARE THE BLOCK'S PROSE, not the toggled state line's: `.provnote` keeps the
      // meta size for what a server says about a state, and these three say what this workdir IS.
      for (const id of ["consentdir", "consentsay", "consentat"]) {
        assertStringIncludes(
          html,
          'id="' + id + '" class="blocksaid"',
          "#" + id + " is not the traces block's prose",
        );
      }
      assertStringIncludes(html, "Consent is per workdir");
      assertStringIncludes(html, "deletes nothing already stored");
      assertStringIncludes(html, 'href="https://account.test/account/traces"');
      assert(!html.includes(CONSENT_ACCOUNT_SLOT), "the account link shipped as a slot");
      assert(!html.includes(CONSENT_DEFAULT), "the state block shipped as the unread default");
    }
    // AND THE ACCOUNT IS NEVER HARD-CODED: the link follows the origin the caller named.
    const other = servedPage({
      rows: [],
      provider: null,
      closeable: false,
      consent: { state: "off", at: null, workdir: dir },
      accountOrigin: "https://staging.example/",
    });
    assertStringIncludes(other, 'href="https://staging.example/account/traces"');
    assert(
      !other.includes("loombot.ai"),
      "the consent section names an account service of its own",
    );
    // THE SWITCH IS NOT PRESSABLE IN THE BYTES: the script is what listens (`client/panel.js`).
    assertStringIncludes(fresh, 'id="consentbox" disabled');
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

Deno.test("consent: a workdir or a time out of a file cannot become markup", () => {
  const markup = consentState({
    state: "on",
    at: "<script>alert(1)</script>",
    workdir: '/tmp/x"<b>',
  });
  assert(!markup.includes("<script>"), "a time out of a file was written as markup");
  assert(!markup.includes("<b>"), "a workdir was written as markup");
  assertStringIncludes(markup, "&lt;script&gt;");
  // AND THE PAGE THE EDGE BUILDS says the honest thing rather than guessing (it cannot read a workdir's
  // record at build time), which is what CONSENT_DEFAULT is.
  assertStringIncludes(CONSENT_DEFAULT, 'data-consent="unread"');
  assertStringIncludes(CONSENT_DEFAULT, "reads it over the link when it opens");
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must
// be the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
