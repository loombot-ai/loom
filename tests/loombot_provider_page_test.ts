// THE MODEL, IN THE PAGE AND ON THE WIRE (milestones 2 and 3 of `tracking:provider-management`).
//
// What this file is for, in one line: a person who has never configured anything can open loombot, set a model
// in the page, save, and use it — and the four routes that make that possible hold the rules the spec
// DECIDED, which are rules about the KEY rather than conveniences:
//
//   - loombot BOOTS with nothing configured. The page, the panel and the state all work; what refuses is a
//     SESSION, with a message that says how to fix it. The empty state is not a startup failure.
//   - the provider is resolved WHEN A SESSION IS CREATED, so a save takes effect for the next session with
//     no restart, and a session that is already running keeps what it started with.
//   - the key is a PII ENTRY NAME and never a VALUE: the config holds `keyEntry`, the secret itself
//     lives in `~/.loom/pii.json` (0600), and a
//     config that still spells a key VALUE is REFUSED by name rather than ignored. The page's key row writes
//     the value to that list through the save route (addPii/editPii FIRST, the config after), and nothing in
//     the config, the state or a log line carries it.
//   - a save ends in a MINIMAL LIVE CALL, and the word it reports is 'verified'.
//   - a MALFORMED config keeps loombot serving, with a warning.
//
// EVERY TEST IS HANDED ITS OWN HOME (`HomeArg`), never moving this process's: `deno test --parallel` runs
// every file in ONE process, and `tests/env_isolation_test.ts` scans for a moved HOME. The two process-wide
// things the provider code owns — the registry and the configured key NAMES — are cleared in a `finally`
// for the same reason.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { SHEET_TEXT } from "../shared/sheet_text.ts";
import { join } from "@std/path";
import {
  CHATGPT_URL,
  clearProviderRegistry,
  configPath,
  PROTOCOL_SERVICES,
  PROVIDER_OFFERED_PROTOCOLS,
  PROVIDER_PROTOCOLS,
  readConfig,
  writeConfig,
} from "../loom/providers/config.ts";
import type { AgentFlags } from "../loom/flags.ts";
import { Registry } from "../loombot/registry.ts";
import {
  parseLoombotArgv,
  serveRegistry,
  sessionOptionsFor,
  sessionProvider,
} from "../loombot/serve.ts";
import { NO_MODEL_YET } from "../loombot/provider_api.ts";
import { addPii, piiPath, piiRead } from "../loom/pii.ts";

import { PANEL_JS } from "./page_script.ts";
// THE LOCAL OPENAI-COMPATIBLE ENDPOINT this file verifies an UNSAVED entry against, and the suite's own way of
// saying 'no request of ours may reach the real service' (tests/bedrock_no_real_aws_test.ts).
import { fakeOpenAI } from "./fixtures/fake_rejecting_providers.ts";
import { embedProviderBoot } from "../loombot/page_boot.ts";
import { AUTH, sessionCookie } from "./authed.ts";
import { until } from "./poll.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/** The token every server here runs with, and the one the cookie is minted from. */

/** A secret that would be recognisable anywhere it appeared. Nothing in this file is real. */
const SECRET = "sk-not-a-real-key-0123456789";

/** The loom half of loombot's argv, with NO `--provider`: the state every test here starts from. */
function loombotAgent(): AgentFlags {
  const parsed = parseLoombotArgv([]);
  if (parsed.kind !== "ok") {
    throw new Error(
      "this argv must parse: " + (parsed.kind === "error" ? parsed.message : parsed.kind),
    );
  }
  return parsed.args.agent;
}

interface Ctx {
  base: string;
  home: string;
  reg: Registry;
  /** GET/POST with the session cookie, as a browser would send it. */
  req: (path: string, body?: unknown) => Promise<{ status: number; body: string; json: unknown }>;
}

/**
 * A real loombot over a private HOME, wired EXACTLY as `main` wires it: `sessionOptionsFor` with the agent
 * flags and this home, which is the function that resolves a session's provider when the session is created.
 * Spawning the binary would add nothing a test can assert about the page.
 */
async function withServer(
  body: (c: Ctx) => Promise<void>,
): Promise<void> {
  const home = await scratchDir("loombot-provider-");
  const agent = loombotAgent();
  const reg = new Registry({
    home,
    workdir: home,
    // THE SAME WIRING main USES, and this is the point: the provider is resolved per session, at creation.
    // NO `flag` AND NO `provider`: loombot's own command line has no --provider any more (2026-10-05), so the
    // file is the whole of where a session's model comes from and there is nothing that could beat it.
    sessionOptions: sessionOptionsFor(agent, { home }),
  });
  const server = serveRegistry(reg, 0, { ...AUTH, scope: home, home });
  const base = "127.0.0.1:" + (server.addr as Deno.NetAddr).port;
  const cookie = await sessionCookie(home);
  const req = async (path: string, payload?: unknown) => {
    const init: RequestInit = { headers: { cookie, accept: "application/json" } };
    if (payload !== undefined) {
      init.method = "POST";
      init.headers = { ...init.headers, "content-type": "application/json" };
      init.body = JSON.stringify(payload);
    }
    const res = await fetch("http://" + base + path, init);
    const text = await res.text();
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(text);
    } catch { /* a page, or a plain-text refusal */ }
    return { status: res.status, body: text, json: parsed };
  };
  try {
    await body({ base, home, reg, req });
  } finally {
    await server.shutdown();
    await reg.closeAll();
    clearProviderRegistry();
    await Deno.remove(home, { recursive: true }).catch(() => {});
  }
}

/** A scripted provider's script, as JSON on disk: the one protocol that answers with no network at all. */
async function script(name: string, steps: unknown[]): Promise<string> {
  const home = await scratchDir("loombot-provider-script-");
  const file = join(home, name);
  await Deno.writeTextFile(file, JSON.stringify(steps));
  return file;
}

/** Every reply in a session's transcript, as one string: what this file reads to see WHICH provider ran. */
function replies(c: Ctx, id: string): string {
  return JSON.stringify(c.reg.items(id));
}

Deno.test("provider api: the state offers the protocols the factory dispatches on, and the empty state", async () => {
  await withServer(async (c) => {
    const state = (await c.req("/apis/provider")).json as Record<string, unknown>;
    assertEquals(state.ok, true);
    // THE PROTOCOLS COME FROM THE SERVER, not from a list the page carries, and they are the OFFERED ones -
    // not every protocol an entry may hold (2026-10-05: `PROVIDER_OFFERED_PROTOCOLS`). `scripted` is deliberately
    // absent, and `tests/provider_config_test.ts` fails the build if the menu's list and the file's list
    // part company.
    assertEquals(state.protocols, [...PROVIDER_OFFERED_PROTOCOLS]);
    // NOTHING IS CONFIGURED: this is the state, not an error, and the sentence the sheet shows says what to
    // do about it.
    assertEquals(state.configured, false);
    assertEquals(state.running, null);
    assertEquals(state.entry, null);
    assertEquals(state.empty, NO_MODEL_YET);
    assertEquals((state.key as { set: boolean }).set, false);
    assertEquals(state.file, configPath(c.home));
    assertEquals(state.warning, undefined);
  });
});

Deno.test("provider api: with nothing configured the PAGE works, the empty state is IN it, and the form is in the sheet", async () => {
  await withServer(async (c) => {
    // THE FORM IS IN THE SAME DOCUMENT NOW (card t20261022-t20261023-024629-d583), inside the sheet, and the
    // sheet arrives OPEN on a machine with no model - which is why the empty state is the FIRST PICTURE and
    // not something a script has to reveal. Before the unification it was a page of its own at /settings, and
    // a session page carried the state and the way to fix it but not the fix itself.
    const page = await c.req("/");
    assertEquals(page.status, 200);
    assertStringIncludes(page.body, NO_MODEL_YET);
    assertStringIncludes(
      page.body,
      '<a id="provbtn" class="open" href="#settings"',
      "the control is the drawer's link to the sheet's fragment",
    );
    // **AND IT READS `Settings`, NOT THE MODEL'S NAME** (the owner, 2026-11-24): the chip's label was the
    // state, which made the sidebar's first control say what it happened to hold rather than where it goes.
    // What the model IS moved one level in, to the settings page's own `model` block.
    assertStringIncludes(
      page.body,
      ">Settings</span></a>",
      "and it reads where pressing it goes, and carries no chevron and no reserved cell",
    );
    // **AND THE PAGE ITSELF IS ONE PRESS IN, AND FULL SCREEN** (2026-11-24): it ships SHUT, by the owner's rule
    // that a machine with nothing configured must not be handed a page nobody asked for - and what makes that
    // legible is that the page's own model block says what is missing, one press in. There is no scrim, no card
    // and no close.
    assertStringIncludes(
      page.body,
      '<div id="settingspage" class="settingspage" hidden>',
      "the settings page is in the served bytes, shut",
    );
    assert(
      !page.body.includes("viewscrim") && !page.body.includes("viewclose"),
      "the silent sheet is back: a scrim or a close control in the served bytes",
    );
    assertStringIncludes(
      page.body,
      'id="provform"',
      "and the form is inside it: the fix is in this document, not on a page of its own",
    );
    // **AND NO LOOSE SENTENCE BESIDE THE ROW** (the owner, 2026-11-25): `#provhint` used to sit between
    // `Settings` and `SESSIONS` with no label over it. What says a model is missing is the page's own block,
    // under its own label, beside the form that fixes it - so the line is gone from the served bytes too.
    assert(
      !page.body.includes("provhint") && !page.body.includes("a new session needs one"),
      "a bare sentence under the Settings row is back: it has no label, and the page says it instead",
    );
    assertStringIncludes(page.body, "var PROVIDER_BOOT = ");
    assertStringIncludes(page.body, '"configured":false');

    // **AND THE FORM IS AT AN ADDRESS** - which is why it survives a paste, a reload and Back. It is the SAME
    // bytes as `/` (asserted byte for byte in tests/loombot_routes_test.ts); what the address adds is the
    // client's own rule that a settings address opens the sheet. The fields are the config file's own, in its
    // own order, and the KEY is ONE BOX - the variable's name - with one line under it (Xiaohu, 2026-10-05: a
    // key VALUE is not stored in the config, so there is nothing for a paste box or a radio to choose
    // between).
    const settings = await c.req("/settings");
    assertEquals(settings.status, 200);
    assertEquals(settings.body, page.body, "and it is the document `/` is served, byte for byte");
    assertStringIncludes(settings.body, 'id="provform"');
    assertStringIncludes(settings.body, 'id="provname"');
    assertStringIncludes(settings.body, 'id="provprotocols"');
    assertStringIncludes(settings.body, 'id="provenv"', "the one key box is the variable's name");
    assertStringIncludes(
      settings.body,
      '<p id="provkeystate" class="provnote"></p>',
      "and the line under it is the state's own, filled by the script",
    );
    // **AND NOTHING ON THIS PAGE CAN HOLD A KEY VALUE**: the paste radio, its password box and the line about
    // a key not being saved are all gone with the value they used to write into this file at 0600.
    assert(
      !settings.body.includes("provpastemode") && !settings.body.includes('id="provkey"'),
      "the settings page has a field for a key VALUE in it again",
    );
    // **ONE MASKED FIELD IN THE DOCUMENT, AND IT IS THE MODEL FORM'S KEY VALUE BOX**: `split` answers one more
    // than the occurrences, so the assertion is 1. A key is pasted once and worth hiding from a shoulder; the
    // sensitive block's own value box stays plain, because a typo there is silent and permanent and has to be
    // readable back.
    assertEquals(
      settings.body.split('type="password"').length - 1,
      1,
      "the document draws more than one password field",
    );
    assert(
      provFormOf(settings.body).includes('id="provkeyvalue" class="provfield" type="password"'),
      "the document's password field is not the model form's key box",
    );
    // AND THE VALUE'S BOX IS INSIDE THE VALUE FORM, which is inside the card - not loose in the block.
    const piiFormAt = settings.body.indexOf('id="piiadd"');
    assert(
      piiFormAt >= 0 && settings.body.indexOf('id="piivalue"') > piiFormAt &&
        settings.body.includes('id="piivalue" class="provfield" type="text"'),
      "the value box is not the value form's own plain field",
    );
    // **AND THE FORM IS A COLUMN OF FIELD ROWS, WHICH IS THE SCREENSHOT'S BUG** (Xiaohu, 2026-10-05: maxTokens
    // sat flush against the save/verify strip). #provform was a plain block inside a flex column, so the
    // section's gap never reached the fields in it and every label and control stacked with no space at all.
    // The markup now says the structure the sheets style: the form is the column (SHEET_TEXT.product .fieldcol, --sp-4
    // between rows), every label+control pair is one row (.fieldrow, --sp-1 inside), and the verbs are the shared
    // action row (.actrow), whose space ABOVE is part of the primitive. The CSS side of the same rule is pinned
    // in web_test.ts; this is the half a served page can show.
    // **AND IT SHIPS CLOSED**: the editor is opened by a verb - 'add model', or a row's
    // 'edit' - so the served bytes carry the attribute as well as the script setting it, and the one state
    // that opens it on arrival (nothing configured at all) is the script's own decision (provApplyView).
    assertStringIncludes(settings.body, '<div id="provform" class="fieldcol" hidden>');
    // **AND THE SUGGESTION MENU IS MARKUP, NOT A DATALIST** (Xiaohu, 2026-10-05: the native popup sat over
    // the keyEntry field, and no CSS reaches an OS-drawn popup in any browser). The box says what it is to a
    // screen reader, the list is the page's own element, and the datalist is GONE rather than left behind.
    assertStringIncludes(
      settings.body,
      '<input id="provurl" class="provfield" type="text" autocomplete="off" spellcheck="false" role="combobox" aria-expanded="false"',
    );
    assertStringIncludes(
      settings.body,
      '<div id="provservicemenu" class="provservicemenu" role="listbox" aria-label="services" hidden></div>',
    );
    // THE ELEMENT IS GONE AND NOT MERELY UNUSED: no <datalist>, no container id, and no dangling list="..."
    // on the box. (The WORD survives in the sheet's own comment, which is where the reason it went lives.)
    assert(
      !settings.body.includes("<datalist") && !settings.body.includes('id="provservices"') &&
        !settings.body.includes('list="provservices"'),
      "the native datalist is back in the bytes: its popup is the one thing no CSS can place",
    );
    // EIGHT ROWS SINCE 2026-11-06: the seventh is the CHATGPT SIGN-IN BLOCK, which stands where baseUrl and
    // keyEntry do and is hidden for every other protocol (provProtocolBits). It counts as a row because it is
    // one: a field row is how this form spaces a thing, and the block is a thing with a line and a press in it.
    assertEquals(
      // **AND THE COUNT IS THE MODEL FORM'S OWN** (2026-11-27: the form is a dialog over the page now, so this is
      // read from #provform's own slice of the card - the value form's two rows are the card's too and are not
      // this form's).
      provFormOf(settings.body).split('class="fieldrow"').length - 1,
      8,
      "every field pair is a row: name, protocol, model, baseUrl, keyEntry, chatgpt's sign-in, maxContext, maxTokens",
    );
    // **THE CHATGPT SIGN-IN BLOCK IS IN THE SERVED BYTES**, hidden for every protocol that is not chatgpt:
    // one line, and the one press, whose label is the whole of what it does.
    assertStringIncludes(settings.body, '<div id="provcodex" class="fieldrow" hidden>');
    assertStringIncludes(
      settings.body,
      '<p id="provcodexstate" class="provnote" role="status"></p>',
    );
    // AND THE LINE OF HOW IS IN THE SERVED BYTES TOO, empty and hidden: which state fills it is the server's
    // rule (`hintFor`), and a page with no script that never fills it must show nothing rather than a gap.
    assertStringIncludes(settings.body, '<p id="provcodexhint" class="provnote" hidden></p>');
    assertStringIncludes(settings.body, ">sign in with Codex</button>");
    assertStringIncludes(settings.body, '<div id="provurlrow" class="fieldrow">');
    // **AND THE FORM DRAWS NO CONTROLS AT ALL** (2026-11-28): every dialog's two controls are the card's, built by
    // client/panel.js, so a submit strip in a form would be the second way out this change deletes.
    assertStringIncludes(settings.body, '<div id="dialogfields" hidden>');
    for (const gone of ['class="actrow"', 'class="provacts"', 'id="provsave"', 'id="provcancel"']) {
      assert(!settings.body.includes(gone), "the page ships a control of its own: " + gone);
    }
    assert(
      !settings.body.includes('class="actrow"') && !settings.body.includes('class="provacts"'),
      "a form still draws a submit strip of its own: the card's row is the only place those two controls live",
    );
    // **AND THE DOOR IS ONE ANCHOR ON EVERY ADDRESS** (card t20261022-t20261023-024629-d583). `/settings` used
    // to be a document of its own and drew the door greyed as `#provhere`, because a link to the page you are
    // standing on is a control that does nothing. There is one document now and the door opens a SHEET over
    // it, so the same anchor is right everywhere: the script points it at `#settings`, and a page with no
    // script still has a working link.
    assert(
      !settings.body.includes('id="provhere"'),
      "the greyed row is gone with the second document",
    );
    // **AND THE PHONE'S HALF IS GONE ENTIRELY, WORDS AND ALL**: the deletion took POST
    // /pair, the QR and 'show a code' with it, and then took the section itself - which had come down to one
    // paragraph saying the code is printed in the terminal. THE PAIRING PAGE SAYS THAT ITSELF NOW, and
    // re-prints the live code on request, so the paragraph is stale here and the section (like every other
    // half of this feature) may not creep back: neither the control, nor the words, nor the name.
    assert(
      !settings.body.includes('id="pairbtn"') &&
        !settings.body.includes('id="pairbox"') &&
        !settings.body.includes('id="pairmsg"'),
      "the settings page offers a control for a route that is gone",
    );
    assert(
      !settings.body.includes("printed in the terminal that runs loombot") &&
        !settings.body.includes('id="settingsphone"'),
      "and the phone section's own words are still on the page it was deleted from",
    );
    assert(!page.body.includes('id="pairbox"'), "and a session page carries none of it");

    // THE PANEL WORKS: the session list is answered, empty.
    assertEquals(await c.req("/apis/sessions"), { status: 200, body: "[]", json: [] });

    // AND A SESSION REFUSES, with the way out in its words - this is the whole of milestone 2's second half.
    const started = await c.req("/apis/sessions", { text: "hello?" });
    assertEquals(started.status, 400, started.body);
    const reason = String((started.json as { reason?: string }).reason ?? "");
    assertStringIncludes(reason, "no model is configured");
    assertStringIncludes(reason, configPath(c.home)!, "the message names the file");
    // **AND NO FLAG THAT IS GONE**: a required --provider is true for loom and false
    // here - loombot's command line refuses --provider BY NAME - and this refusal is the first thing a fresh
    // loombot shows. What it teaches instead is the page, the file, and "no restart".
    assertEquals(reason.includes("--provider"), false, "the loombot refusal names no flag");
    assertStringIncludes(reason, "open /settings, press 'add model'");
    assertStringIncludes(reason, "with no restart");
    // THE ROW IS NOT LEFT BEHIND: a creation that could not start an agent is a row with nothing in it.
    assertEquals(await c.req("/apis/sessions"), { status: 200, body: "[]", json: [] });
    // AND A BOOKMARK STILL RENDERS: a page for a session that cannot run is still a page.
    assertEquals((await c.req("/session/whatever")).status, 200);
  });
});

Deno.test("provider api: a save reaches the NEXT session with no restart, and a running one keeps what it started with", async () => {
  const a = await script("a.json", [{ final: "A-ONE" }]);
  const b = await script("b.json", [{ final: "B-ONE" }]);
  await withServer(async (c) => {
    // A SAVE, THROUGH THE PAGE'S OWN DOOR. The word is `verified`, not `saved` - the last step of a write is
    // a minimal live call, and the scripted first step is what it answers with.
    const saved = await c.req("/apis/provider", { protocol: "scripted", model: a });
    assertEquals(saved.status, 200, saved.body);
    const answer = saved.json as { status?: string; saved?: boolean; said?: string; spec?: string };
    assertEquals(answer.saved, true);
    assertEquals(answer.status, "verified");
    assertEquals(answer.said, "A-ONE", "the live call ran the script it was just pointed at");
    assertEquals(answer.spec, "scripted:" + a, "the answer names the spec a new session would get");
    // AND THE FILE HOLDS THE BARE NAME (2026-10-05): the model lives on the ENTRY, and a colon in the FILE
    // means the one-off `NAME:MODEL@URL` spelling - which this no longer writes.
    assertEquals(readConfig({ home: c.home }).default, "scripted", "and the file says so");

    // A SESSION CREATED NOW runs on it: the greeting names the spec, because this conversation is empty.
    const one = c.reg.create();
    if (!one.ok) throw new Error(one.reason);
    await c.reg.open(one.sess.id);
    assertStringIncludes(replies(c, one.sess.id), "scripted:" + a);

    // **AND A SAVE NOW CHANGES NOTHING ABOUT SESSION ONE.** Its options were resolved when it was created;
    // `sessionOptionsFor` answers every later question - including the greeting's - from the same string.
    const second = await c.req("/apis/provider", { protocol: "scripted", model: b });
    assertEquals(second.status, 200, second.body);
    assertEquals((second.json as { spec?: string }).spec, "scripted:" + b);
    assertStringIncludes(replies(c, one.sess.id), "scripted:" + a);
    assert(
      !replies(c, one.sess.id).includes(b),
      "the running session was relabelled by a save it never saw",
    );

    // AND THE *NEXT* ONE runs on the new provider, with NOTHING restarted: that is the requirement this
    // milestone exists for (a first-run user cannot be asked to restart the daemon they just started).
    const two = c.reg.create();
    if (!two.ok) throw new Error(two.reason);
    await c.reg.open(two.sess.id);
    assertStringIncludes(replies(c, two.sess.id), "scripted:" + b);

    // THE TURNS THEMSELVES, because a spec string is a label and a reply is BEHAVIOUR: each session answers
    // from its own script, one A's and one B's.
    c.reg.sessions.get(one.sess.id)?.agent?.send("again", []);
    c.reg.sessions.get(two.sess.id)?.agent?.send("go", []);
    await until(
      "both turns to answer",
      () => replies(c, one.sess.id).includes("A-ONE") && replies(c, two.sess.id).includes("B-ONE"),
      () => JSON.stringify([replies(c, one.sess.id), replies(c, two.sess.id)]),
      { timeoutMs: 30_000 },
    );
  });
});

Deno.test("provider api: a STOPPED session resolves the model afresh; a running one is not relabelled", async () => {
  const a = await script("a.json", [{ final: "A-ONE" }]);
  const b = await script("b.json", [{ final: "B-ONE" }]);
  await withServer(async (c) => {
    await c.req("/apis/provider", { protocol: "scripted", model: a });
    const one = c.reg.create();
    if (!one.ok) throw new Error(one.reason);
    await c.reg.open(one.sess.id);
    assertStringIncludes(replies(c, one.sess.id), "scripted:" + a);

    const second = await c.req("/apis/provider", { protocol: "scripted", model: b });
    assertEquals(second.status, 200, second.body);
    // RUNNING: nothing about it moves (the rule the test above measures on the greeting, re-stated here so
    // that the pair of rules is in one place).
    assertStringIncludes(replies(c, one.sess.id), "scripted:" + a);

    // STOPPED AND STARTED AGAIN: a NEW run, so it resolves the model instead of remembering the one that run
    // was on - which is what "change the model in the settings, then restart that session" means (Xiaohu,
    // 2026-10-03). Without `sessionOptions.forget` on teardown this session would come back on A forever.
    await c.reg.close(one.sess.id);
    await c.reg.open(one.sess.id);
    assertStringIncludes(
      replies(c, one.sess.id),
      "scripted:" + b,
      "a restarted session ran on the model the page now says",
    );

    // AND IT IS BEHAVIOUR, not a label: the turn answers from B's script (the same distinction the test above
    // draws, because a spec string on its own proves nothing about which model answered).
    c.reg.sessions.get(one.sess.id)?.agent?.send("again", []);
    await until(
      "the restarted session to answer from the new model",
      () => replies(c, one.sess.id).includes("B-ONE"),
      () => replies(c, one.sess.id),
      { timeoutMs: 30_000 },
    );
  });
});

Deno.test("provider api: the key is a NAME — in no response, in no page, in no log line, and not in the file", async () => {
  // **THIS IS THE TEST XIAOHU'S RULING CHANGED (2026-10-05)**: a key VALUE is not stored in the config, so
  // there is nothing to be write-only ABOUT. What it pins now is the invariant that replaced it - the file
  // holds a variable NAME, the value lives in the environment of this process, and no response, no page and
  // no log line carries it either way.
  const a = await script("a.json", [{ final: "ACK" }]);
  const VAR = "LOOM_PROVIDER_PAGE_TEST_KEY";
  // THE PROCESS'S OWN OUTPUT, captured for exactly this test: a key must not reach a log line either, and
  // in-process this is where loombot's console.error goes.
  const said: string[] = [];
  const realLog = console.log;
  const realErr = console.error;
  const capture = (...args: unknown[]) => {
    said.push(args.map((x) => String(x)).join(" "));
  };
  console.log = capture;
  console.error = capture;
  try {
    await withServer(async (c) => {
      // THE VALUE IS IN THIS HOME'S PII LIST (0600), which is where a provider key lives - the config file
      // names it and nothing more.
      assertEquals(addPii(VAR, SECRET, piiPath(c.home)!).code, 0);
      const saved = await c.req("/apis/provider", {
        protocol: "scripted",
        model: a,
        keyEntry: VAR,
      });
      assertEquals(saved.status, 200, saved.body);
      assert(
        !saved.body.includes(SECRET),
        "the save's own answer carries the key back: " + saved.body.slice(0, 400),
      );

      // THE STATE SAYS SET, AND WHERE, AND WHICH VARIABLE - and never the value.
      const state = await c.req("/apis/provider");
      assert(!state.body.includes(SECRET), "the state response carries the key");
      const key = (state.json as {
        key: { set: boolean; source: string; entry?: string; where: string };
      }).key;
      assertEquals(key.set, true);
      assertEquals(key.source, "pii");
      assertEquals(key.entry, VAR, "the NAME is the fact a person needs, and the only one");
      assertEquals(key.where, "pii");
      assert(
        !("key" in ((state.json as { entry: Record<string, unknown> }).entry)),
        "the entry sent to the page has a key field at all: " + JSON.stringify(state.json),
      );

      // THE PAGE, boot value and all - AND THE FIELD THAT COULD HOLD ONE IS GONE. The panel had a password
      // box for a pasted key and a radio beside it; neither is on this page any more, because there is
      // nowhere for such a value to go: it used to be written into this very file at 0600, which is exactly
      // what his ruling removed.
      const page = await c.req("/");
      assert(!page.body.includes(SECRET), "the served page carries the key");
      assertStringIncludes(page.body, '"set":true', "and it does say the key is set");
      assert(!page.body.includes('id="provkey"'), "the page has a key-VALUE box again");
      // **THE MODEL BLOCK'S ONE PASSWORD FIELD IS THE KEY VALUE BOX** - the key itself is never in the state
      // or the page, and the box that takes a new one is masked.
      assertEquals(
        page.body.split('type="password"').length - 1,
        1,
        "the document has one password field and it is the key value box",
      );
      assert(
        provFormOf(page.body).includes('id="provkeyvalue" class="provfield" type="password"'),
        "the password field is not the model form's key value box",
      );

      // AND THE FILE KEEPS A NAME AND NOTHING ELSE, at 0600: the mode is a rule about this FILE rather than
      // about what happens to be in it today, and a config people attach to bug reports is the reason.
      const path = configPath(c.home)!;
      const written = readConfig({ home: c.home }).providers.scripted;
      assertEquals(written.keyEntry, VAR);
      assert(!("key" in written), "a key VALUE is in the file: " + JSON.stringify(written));
      assert(!JSON.stringify(written).includes(SECRET), "the value reached the file");
      assertEquals(((await Deno.stat(path)).mode ?? 0) & 0o777, 0o600);
      assertEquals(((await Deno.stat(join(c.home, ".loom"))).mode ?? 0) & 0o777, 0o700);
    });
  } finally {
    console.log = realLog;
    console.error = realErr;
  }
  assert(!said.join("\n").includes(SECRET), "a log line carries the key:\n" + said.join("\n"));
});

Deno.test("provider api: the key is ASKED FOR WHERE IT LIVES — the state says which source answered", async () => {
  const a = await script("a.json", [{ final: "ACK" }]);
  const VAR = "LOOM_PROVIDER_PAGE_TEST_KEY";
  try {
    await withServer(async (c) => {
      const saved = await c.req("/apis/provider", {
        protocol: "scripted",
        model: a,
        keyEntry: VAR,
      });
      assertEquals(saved.status, 200, saved.body);

      // THE PII ENTRY HAS NO VALUE YET, and the state says exactly that much: not set, AND THE NAME it would
      // read - which is the sentence the page puts under the row. There is no second source to fall back on
      // any more, so this is not 'the environment beats the file': it is the only
      // source, unset, said out loud.
      let state = (await c.req("/apis/provider")).json as Record<string, unknown>;
      let key = state.key as { set: boolean; source: string; entry?: string };
      assertEquals(key.set, false);
      assertEquals(key.source, "none");
      assertEquals(key.entry, VAR);

      // NOW THE NAME THE ENTRY NAMES HAS A VALUE IN THE PII LIST: it resolves, and the page is TOLD which
      // source answered rather than left to guess why a key does or does not work.
      assertEquals(addPii(VAR, "from-the-pii-list", piiPath(c.home)!).code, 0);
      state = (await c.req("/apis/provider")).json as Record<string, unknown>;
      key = state.key as { set: boolean; source: string; entry?: string };
      assertEquals(key.source, "pii");
      assertEquals(key.set, true);
      assertEquals(key.entry, VAR);
      assert(
        !JSON.stringify(state).includes("from-the-pii-list"),
        "the pii value travelled into the state",
      );
      // AND THE PII LIST IS PROJECTED AS NAMES AND SHAPES, which is what the key row's select draws.
      const pii = state.pii as { name: string; shapes: string[] }[];
      assertEquals(pii.map((p) => p.name), [VAR]);
      assert(pii[0].shapes.length > 0, "a registered key has a shape the page can show");
      assert(
        !JSON.stringify(pii).includes("from-the-pii-list"),
        "the pii projection carries the value",
      );
      // AND THE ADAPTER IS TOLD, not just the page: the entry resolves to the pii list's key.
      const { resolveKey } = await import("../loom/providers/config.ts");
      const { loadConfig } = await import("../loom/providers/config.ts");
      const config = loadConfig({ home: c.home });
      assertEquals(
        resolveKey(config.providers.scripted, "scripted").value,
        "from-the-pii-list",
      );
    });
  } finally {
    clearProviderRegistry();
  }
});

Deno.test("provider api: an entry that names NO key reads the ADAPTER default NAME, and the state says so", async () => {
  const VAR = "ANTHROPIC_API_KEY";
  // **THE STATE THIS ASSERTS IS THIS HOME'S PII LIST**, not the process's environment: a provider key is a
  // pii entry, so this test no longer has to guard against a sibling file
  // exporting a variable - the home is its own.
  await withServer(async (c) => {
    // THE FILE IS WRITTEN DIRECTLY: the API's own save ends in a live call to a real provider, which is not
    // what this test is about (and would make it depend on the network).
    writeConfig({
      default: "anthropic:claude-sonnet-4-5",
      providers: { anthropic: { protocol: "anthropic" } },
    }, { home: c.home });
    // NOTHING IN THIS HOME'S PII LIST YET: the entry names no name, so the ADAPTER'S default is what would
    // be read - AND IT IS NAMED, before it has a value, because that name is what a person has to add.
    let state = (await c.req("/apis/provider")).json as Record<string, unknown>;
    let key = state.key as { source: string; set: boolean; entry?: string };
    assertEquals(key.source, "none");
    assertEquals(key.set, false);
    assertEquals(
      key.entry,
      VAR,
      "the pii name the adapter would read is named before it has a value",
    );
    // THE NOTICE SAYS THE SAME THING IN THE PAGE'S WORDS, and the key box on the page is the fix it names.
    const notices = state.notices as string[];
    assertEquals(notices.length, 1, "the notices lane names it once: " + JSON.stringify(notices));
    assertStringIncludes(notices[0], VAR);
    assertStringIncludes(notices[0], "~/.loom/pii.json");

    assertEquals(addPii(VAR, "sk-in-the-pii-list", piiPath(c.home)!).code, 0);
    try {
      state = (await c.req("/apis/provider")).json as Record<string, unknown>;
      key = state.key as { source: string; set: boolean; entry?: string };
      assertEquals(key.source, "pii", "with no name in the entry, the adapter's default answers");
      assertEquals(key.set, true);
      assertEquals(key.entry, VAR);
      assertEquals((state.notices as string[]).length, 0, "a machine that has it says nothing");
      const flat = JSON.stringify(state);
      assert(
        !flat.includes("sk-in-the-pii-list"),
        "the pii value travelled into the state",
      );
      // AND THE FILE HOLDS NO KEY: `keyEntry` is the only thing an entry may say about a key at all, so a
      // round trip through this route cannot put a value there.
      const written = readConfig({ home: c.home }).providers.anthropic;
      assert(!("key" in written), "a key VALUE reached the file: " + JSON.stringify(written));
    } finally {
      // THE REGISTRY IS MODULE STATE IN THIS ISOLATE: cleared so a later test in THIS file reads its own
      // config rather than this one's.
      clearProviderRegistry();
    }
  });
});

Deno.test("provider api: a MALFORMED config keeps loombot serving, with a warning rather than a refusal", async () => {
  await withServer(async (c) => {
    const path = configPath(c.home)!;
    await Deno.mkdir(join(c.home, ".loom"), { recursive: true });
    const broken = '{\n  "providers": { "local": { "protocol": "nope" } }\n}\n';
    await Deno.writeTextFile(path, broken);

    // THE STATE ANSWERS ANYWAY, and says what is wrong with which file.
    const state = await c.req("/apis/provider");
    assertEquals(state.status, 200);
    assertStringIncludes(String((state.json as { warning?: string }).warning), path);
    assertStringIncludes(String((state.json as { warning?: string }).warning), "nope");
    // THE PAGE, and the panel: still served, still working.
    assertEquals((await c.req("/")).status, 200);
    assertEquals(await c.req("/apis/sessions"), { status: 200, body: "[]", json: [] });
    // A SESSION SAYS WHY IT CANNOT START, and names the file.
    const started = await c.req("/apis/sessions", { text: "hello?" });
    assertEquals(started.status, 400);
    assertStringIncludes(String((started.json as { reason?: string }).reason), path);
    // AND A SAVE IS REFUSED with the same words: a read-modify-write over a file nobody can parse is how a
    // hand edit gets silently deleted.
    const save = await c.req("/apis/provider", { protocol: "scripted", model: "/tmp/x.json" });
    assertEquals(save.status, 400);
    assertStringIncludes(String((save.json as { reason?: string }).reason), path);
    assertEquals(await Deno.readTextFile(path), broken, "the refused save touched the file");
  });
});

// =====================================================================================================
// THE MODEL SECTION, driven the way a browser drives it: PANEL_JS is a string in a template literal, so
// deno check never sees it and these are the tests that run it. It is the SIDEBAR plus the model section of
// /settings - the sheet this file used to be about is GONE, and a comment that still says 'sheet' means the
// model section of that page.
// =====================================================================================================
// =====================================================================================================

interface El {
  tag: string;
  className: string;
  textContent: string;
  title: string;
  value: string;
  /** An option's own label, which a datalist suggestion sets (`provDrawServices`). */
  label?: string;
  hidden?: boolean;
  checked?: boolean;
  placeholder?: string;
  children: El[];
  parentNode: El | null;
  dataset: Record<string, string>;
  appendChild: (c: El) => void;
  /**
   * THE TWO THAT REORDER AND REMOVE, which the panel's patch needs and a browser always had: a redraw that
   * only ever appended could not show a row leaving, and one that only ever emptied and rebuilt is the cost
   * this patch exists to remove (client/panel.js panelReconcile).
   */
  insertBefore: (c: El, ref: El | null) => El;
  removeChild: (c: El) => El;
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  /** A real element always has one, and the sheet's shut reads it (it takes the press mark off the door). */
  classList: {
    contains: (c: string) => boolean;
    add: (...cs: string[]) => void;
    remove: (...cs: string[]) => void;
  };
  onmousedown?: (e: { preventDefault: () => void }) => void;
  /** The panel watches this one: a field typed in is a field a protocol change must NOT move. */
  oninput?: () => void;
  /** The endpoint box's own keyboard (the service menu): Down/Up, Enter and Escape - and the value form's Enter
   *  (client/panel.js piiForm.onkeydown). `keyCode` and `isComposing` are what every Enter handler in this page
   *  guards an IME's own press with, so a fake that cannot say 229 could not measure that guard. */
  onkeydown?: (e: {
    key: string;
    keyCode?: number;
    isComposing?: boolean;
    preventDefault: () => void;
    stopPropagation: () => void;
  }) => void;
  /** The value form's OTHER route, and it is not a key: `piiForm.onsubmit` is what a Go key on a one-field form,
   *  an assistive technology or `requestSubmit()` sends. */
  onsubmit?: (e?: { preventDefault?: () => void }) => boolean | void;
  /** ...and its own focus, which opens the same menu. */
  onfocus?: () => void;
  /** A control the panel disables while it works (a button during a save) or hides outright. */
  disabled?: boolean;
  onclick?: (e?: unknown) => void;
  onchange?: (e?: unknown) => void;
  focus?: () => void;
  select?: () => void;
  /** WHAT KIND OF ELEMENT IT IS, in the DOM's own spelling (INPUT, DIV): the card looks for the first field a
   *  person could type in by tag (client/panel.js, dlgFirstField), which is how the caret lands where the typing
   *  happens without any caller naming its own field. */
  tagName: string;
  /** Every real element has one, and the card's placement writes to it (client/panel.js, dialogFit): a fake missing a
   *  property the DOM always has is a fake that fails for the wrong reason. */
  style: Record<string, string>;
  getBoundingClientRect: () => {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  };
}

/** THE IDS A PERSON CAN TYPE IN, so the rig can make them inputs rather than divs. */
const INPUT_IDS = new Set([
  "provname",
  "provmodel",
  "provurl",
  "provenv",
  "provkeyname",
  "provkeyvalue",
  "provmaxctx",
  "provmaxtok",
  "piiname",
  "piivalue",
]);

/** Enough DOM for the panel and this sheet: elements, their text, and the handful of properties they set. */
function fakeDom() {
  const make = (tag: string): El => {
    const attrs = new Map<string, string>();
    let own = "";
    const el: El = {
      tag,
      tagName: tag.toUpperCase(),
      className: "",
      parentNode: null,
      get textContent() {
        return own;
      },
      set textContent(t: string) {
        own = t;
        el.children.length = 0;
      },
      title: "",
      value: "",
      children: [],
      dataset: {},
      appendChild(c: El) {
        el.children.push(c);
        c.parentNode = el;
      },
      insertBefore(c: El, ref: El | null) {
        const at = ref === null ? -1 : el.children.indexOf(ref);
        el.children.splice(at < 0 ? el.children.length : at, 0, c);
        return c;
      },
      removeChild(c: El) {
        el.children.splice(el.children.indexOf(c), 1);
        return c;
      },
      setAttribute(k: string, v: string) {
        attrs.set(k, v);
      },
      getAttribute: (k: string) => attrs.get(k) ?? null,
      // Backed by `className` so the two cannot disagree, as in a DOM.
      classList: {
        contains: (c: string) => el.className.split(/\s+/).includes(c),
        add: (...cs: string[]) => {
          const cur = el.className.split(/\s+/).filter((c) => c !== "");
          for (const c of cs) if (!cur.includes(c)) cur.push(c);
          el.className = cur.join(" ");
        },
        remove: (...cs: string[]) => {
          el.className = el.className.split(/\s+/).filter((c) => c !== "" && !cs.includes(c)).join(
            " ",
          );
        },
      },
      focus: () => {},
      select: () => {},
      style: {},
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }),
    };
    return el;
  };
  const byId = new Map<string, El>();
  // DOCUMENT-LEVEL LISTENERS, because that is where the ONE escape stack lives (client/panel.js). The fake
  // has no bubbling of its own, so `fire` runs them the way the browser's bubble phase would - the phase
  // that matters here, since an element's own onkeydown has already run by then.
  const listeners = new Map<string, ((e: unknown) => void)[]>();
  const document = {
    createElement: make,
    // **A FRAGMENT IS A NODE THAT HOLDS CHILDREN AND IS NOT ONE** (2026-12-03): `Row` takes its action line as
    // whatever the caller hands it, and a caller with several presses hands a fragment. A fake document that
    // cannot make one is a rig that cannot run the page.
    createDocumentFragment: () => make("#fragment"),
    createTextNode: (t: string) => {
      const n = make("#text");
      n.textContent = t;
      return n;
    },
    getElementById: (id: string) => byId.get(id) ?? null,
    body: make("body"),
    addEventListener: (type: string, fn: (e: unknown) => void) => {
      listeners.set(type, [...(listeners.get(type) ?? []), fn]);
    },
  };
  const fire = (type: string, e: unknown) => {
    for (const fn of listeners.get(type) ?? []) fn(e);
  };
  return { document, byId, make, fire };
}

/**
 * WHERE A RIG THINKS IT IS, and how it can move. PANEL_JS reads location.pathname for the ONE thing a first
 * run has to know - a page that is already /settings must not be sent to /settings - and navigates with
 * location.replace when the browser has one, falling back to assigning location.href. A plain object is the
 * whole of the address it needs, and the navigation it asked for is what a test reads.
 */
interface RigAt {
  href: string;
  pathname: string;
  /** Every navigation the script asked for, in order. replace: undefined is a browser without one. */
  hops: string[];
  replace?: (url: string) => void;
}

/**
 * A RIG'S ADDRESS: pathname '' is a session page (or the home page), '/settings' is the settings page, and
 * withReplace false is a browser whose location has no replace() - the fallback branch of the first run.
 */
function rigAt(pathname = "", withReplace = true): RigAt {
  const where: RigAt = {
    href: "",
    pathname,
    hops: [],
    replace: withReplace
      ? (url: string) => {
        where.hops.push(url);
        where.href = url;
      }
      : undefined,
  };
  return where;
}

/** The panel's own script, with the globals it uses handed in, as tests/loombot_close_test.ts does. */
function runPanel(
  d: ReturnType<typeof fakeDom>,
  fetchFake: (url: string, init?: { method?: string; body?: string }) => Promise<unknown>,
  opts: { boot?: unknown; confirm?: (message?: string) => boolean; at?: RigAt } = {},
): {
  drawProvider(state: unknown): void;
  provState(): unknown;
  /** The protocol the form would POST and the name it would address: what a press and a pick change. */
  provProtocol(): string | null;
  provName(): string | null;
  provSave(): Promise<void>;
  /** The verify press on its own: what the button in the form calls. */
  provVerify(): Promise<void>;
  /** The sign-in block's re-read and its press, or null on a script that has neither (the `typeof` above). */
  provCodexRefresh: (() => Promise<void>) | null;
  provCodexStart: (() => Promise<void>) | null;
  /** The last answer the block was drawn from, as the block holds it. */
  provCodex(): unknown;
} {
  // A PAGE WITH ITS STATE ALREADY IN IT, when the caller hands one in: that is byte for byte what the server
  // serves (embedProviderBoot), and it is the only way to test what runs AT LOAD - which is where a machine
  // with nothing configured SENDS the person to /settings, and where /settings itself confirms the answer it
  // was served with one GET.
  const js = opts.boot === undefined ? PANEL_JS : embedProviderBoot(PANEL_JS, opts.boot);
  const make = new Function(
    "document",
    "innerWidth",
    "fetch",
    "location",
    "confirm",
    "setInterval",
    js +
      // **THE THREE THE FORM'S DRAFT LIVES IN ARE THE SETTINGS PAGE'S OWN OBJECT NOW** (2026-12-05, card 4cd0):
      // they were module-level `var`s in `client/panel.js` and they are `settingsState`'s fields, imported by
      // that file from `client/settings_state.js`. The rig reads them the same way a reader does - a property.
      "; return { drawProvider: drawProvider, provState: function () { return settingsState.provState; }, " +
      "provProtocol: function () { return settingsState.provProtocol; }, " +
      "provName: function () { return settingsState.provName; }, " +
      "provSave: provSave, provVerify: provVerify, " +
      // **THE SIGN-IN BLOCK, RESOLVED WITH `typeof`** (2026-11-06): a bare reference to a name the script
      // does not define is a ReferenceError while `new Function` BUILDS this - which would take every test
      // in this file down and turn a red about behaviour into a red about load order.
      "provCodexRefresh: (typeof provCodexRefresh === 'function' ? provCodexRefresh : null), " +
      "provCodexStart: (typeof provCodexStart === 'function' ? provCodexStart : null), " +
      "provCodex: function () { return settingsState.provCodex; } };",
  ) as (
    doc: unknown,
    w: number,
    f: unknown,
    l: unknown,
    c: unknown,
    i: unknown,
  ) => {
    drawProvider(state: unknown): void;
    provState(): unknown;
    provProtocol(): string | null;
    provName(): string | null;
    provSave(): Promise<void>;
    provVerify(): Promise<void>;
    provCodexRefresh: (() => Promise<void>) | null;
    provCodexStart: (() => Promise<void>) | null;
    provCodex(): unknown;
  };
  // THE CONFIRMATION CAN BE ANSWERED BY THE TEST, because two of this page's controls ask before they act
  // and 'a refused dialog does nothing' is a fact worth asserting rather than assuming. Anything that does not
  // pass one is answered YES, which is what a person who presses a button expects.
  return make(
    d.document,
    1280,
    fetchFake,
    opts.at ?? rigAt(),
    opts.confirm ?? (() => true),
    () => 0,
  );
}

/** THE MODEL FORM'S OWN HALF of the card, up to the value form that follows it in the same body. */
function provFormOf(html: string): string {
  const at = html.indexOf('id="provform"');
  const end = html.indexOf('id="piiadd"');
  return at < 0 ? "" : html.slice(at, end < 0 ? undefined : end);
}

function providerDom() {
  const rig = fakeDom();
  // **THE SETTINGS PAGE, WHICH IS IN THE SERVED DOCUMENT ON BOTH HOMES** (2026-11-24; it was a sheet until then):
  // `settingsShow` reads the two page elements by id and swaps one for the other, so a rig without them would be a
  // page whose `Settings` row opens nothing - and leaving them out would make every assertion about opening pass for
  // the wrong reason. It ships with the page HIDDEN and the drawer's own page showing, which is what the served
  // bytes say.
  // **AND IT IS THE SCREEN, because this rig drives the page's own verbs** (2026-11-27): the card is a body-level
  // element that only comes up over `#settingspage` - a dialog is not thrown over a session nobody asked it about -
  // so a rig whose page was hidden would be a rig where no form ever opens, and every assertion about a form would
  // pass for the wrong reason. The served bytes' own `hidden` is a claim about a SESSION page, and that is what
  // the browser rig (`test/browser-test/settings_page_shots.ts`) reads.
  rig.byId.set("settingspage", rig.make("div"));
  rig.byId.get("settingspage")!.hidden = false;
  rig.byId.set("panelroot", rig.make("div"));

  for (
    const id of [
      "provbtn",
      "provempty",
      "provwarn",
      "provnotices",
      "provlist",
      "provadd",
      "provform",
      "provname",
      "provprotocols",
      "provmodel",
      "provmaxctx",
      "provmaxtok",
      "provurl",
      "provservicemenu",
      "provkeys",
      "provenv",
      "provkeyname",
      "provkeyvalue",
      "provkeystate",
      "provurlrow",
      "provcodex",
      "provcodexstate",
      // THE LINE OF HOW, under the state and under nothing else on the form (2026-11-06).
      "provcodexhint",
      "provcodexgo",
      "provbedrock",
      "provmsg",
      "provcheck",
      "provverify",
      // **THE PAGE'S OWN FIELDS, IN ONE CONTAINER THE CARD BORROWS** (2026-11-28): the card itself is built by
      // client/panel.js, so there is no dialog in the served page and nothing here to register -- but the two field
      // groups and the one sentence a confirm carries ARE the page's, and the script reaches them by id.
      "dialogfields",
      "dialogloss",
      "piiadd",
      "piiformsaid",
      "piiname",
      "piivalue",
      "piiaddgo",
      "piilist",
      "piimsg",
      "settingsinner",
    ]
  ) {
    // THE FIELD IDS ARE ELEMENTS A PERSON TYPES IN, and the rest are containers: the card looks for the first
    // typeable one to put the caret in it (client/panel.js, dlgFirstField), and a rig that made every one of them
    // a <div> would leave that behaviour unmeasured rather than working.
    rig.byId.set(id, rig.make(INPUT_IDS.has(id) ? "input" : "div"));
  }
  // AND THE PAGE'S FIELD GROUPS ARE NESTED INSIDE THE CONTAINER THE CARD BORROWS, as the served markup has them:
  // the registry above is a flat convenience for a test, while the card walks the body it was handed.
  rig.byId.get("dialogfields")!.children.push(rig.byId.get("provform")!, rig.byId.get("piiadd")!);
  rig.byId.get("provform")!.children.push(rig.byId.get("provname")!);
  rig.byId.get("piiadd")!.children.push(rig.byId.get("piiname")!);
  return rig;
}

/**
 * THE PAGE'S ONE CARD, found from <body>: its elements are created by the script, so the rig's own id map (which
 * a test fills by hand) does not have them. ONE helper for every dialog, because there is one card
 * (client/panel.js dialogBuild).
 */
function card(rig: { document: { body: El } }) {
  const walk = (n: El): El[] => [n, ...n.children.flatMap(walk)];
  const cover = walk(rig.document.body as unknown as El).find((n) =>
    n.className.split(" ")[0] === "dialogcover"
  );
  const inside = cover ? walk(cover) : [];
  const byId = (id: string) => inside.find((n) => n.getAttribute("id") === id);
  return {
    cover,
    // **THE CARD IS A BLOCK** (2026-12-05): `block dialogcard`, so the match is on the class it was given.
    card: inside.find((n) => n.className.split(" ").includes("dialogcard")),
    /** Shown or shut: hidden on the cover, which is what the script toggles (#dialog[hidden], SHEET_TEXT.panel). */
    shown: !!cover && cover.hidden !== true,
    /** THE TITLE IS THE ACTION PLUS ITS SUBJECT: add a model, edit sin, revoke this browser. */
    title: byId("dialogtitle"),
    /** The two controls, in their one order: cancel, then the action. */
    no: byId("dialogcancel"),
    go: byId("dialogaction"),
  };
}

/**
 * THE ENDPOINT A TEST NAMES WHEN IT WANTS A FAILED LIVE CALL, and it is a port that REFUSES - loombot's own,
 * which answers the adapter's POST with 401 in about 300ms. An ENDPOINT NOTHING IS LISTENING ON IS THE WRONG
 * CHOICE, which cost three runs on 2026-10-05: a save (and a 'use this', which takes the same path) ends in
 * that live call, and an unanswerable address spends the ADAPTER'S TIMEOUT - measured at 20.5s against
 * 127.0.0.1:9, 127.0.0.1:1 and a random high port alike - so a test polling for the answer for 5s times out
 * while the file it was waiting on has already been written. Always build it from the server under test:
 * "http://" + c.base + "/v1".
 */

/**
 * **WHAT THE SERVER STATES FOR EACH PROTOCOL** (the api test below pins every number): the endpoint the protocol's
 * adapter calls when the entry names none, and the variable it reads a key from when the entry names none.
 * Those two ARE the whole of what a protocol contributes - there is no table of named services anywhere any more,
 * and no 'about' text: that is a one-line menu label for the terminal and does not travel.
 *
 * A panel test needs it as data, because the form is driven by the state it was served: a protocol press writes
 * NO value, and these are the numbers its PLACEHOLDERS name.
 */
/** The suggestions the server sends, as the page receives them: the ONE table, keyed by protocol. */
const SERVICES = PROTOCOL_SERVICES as Record<
  string,
  { label: string; baseUrl: string; keyEntry: string }[]
>;

const PROTOCOL_DEFAULTS = {
  anthropic: { baseUrl: "https://api.anthropic.com", keyEntry: "ANTHROPIC_API_KEY" },
  openai: { keyEntry: "OPENAI_API_KEY" },
  bedrock: {},
  // NO keyEntry, and that is the protocol: a ChatGPT plan arrives as Codex CLI's sign-in, so there is no
  // variable to name and no box to name it in (the form swaps both fields for the sign-in block).
  chatgpt: { baseUrl: CHATGPT_URL },
  scripted: {},
};

const EMPTY_STATE = {
  ok: true,
  protocols: [...PROVIDER_OFFERED_PROTOCOLS],
  protocolDefaults: PROTOCOL_DEFAULTS,
  services: SERVICES,
  defaults: { maxContext: 200000 },
  saved: [],
  configured: false,
  running: null,
  entry: null,
  label: null,
  key: { set: false, source: "none", where: "not set" },
  pii: [],
  notices: [],
  bedrock: null,
  empty: NO_MODEL_YET,
};

const CONFIGURED_STATE = {
  ok: true,
  protocols: [...PROVIDER_OFFERED_PROTOCOLS],
  protocolDefaults: PROTOCOL_DEFAULTS,
  services: SERVICES,
  defaults: { maxContext: 200000 },
  // AN ENTRY OF THE DOCUMENTED SHAPE FOR A NAMED SERVICE (2026-10-05): protocol `openai`, its endpoint, and the
  // variable a person chose for its key. There is no PROTOCOL for a service - a service is not a protocol - so
  // this is what the entry the fixture stands for really is.
  saved: [
    {
      name: "local",
      protocol: "openai",
      model: "deepseek-ai/DeepSeek-V3",
      baseUrl: "https://api.siliconflow.com/v1",
      keyEntry: "SILICONFLOW_API_KEY",
    },
  ],
  configured: true,
  running: { spec: "local:tiny" },
  entry: {
    name: "local",
    protocol: "openai",
    model: "deepseek-ai/DeepSeek-V3",
    baseUrl: "https://api.siliconflow.com/v1",
    keyEntry: "SILICONFLOW_API_KEY",
  },
  label: "deepseek-ai/DeepSeek-V3",
  key: { set: true, source: "pii", entry: "SILICONFLOW_API_KEY", where: "pii" },
  // THE PII LIST, AS THE SERVER PROJECTS IT: names and shapes, never a value. The key row's select is this.
  pii: [{ name: "SILICONFLOW_API_KEY", shapes: ["sk-####…####"] }],
  // EMPTY, AND IT IS WHAT THE SERVER SENDS: the two notices that used to be pushed here were states of a key
  // VALUE in the file, which cannot exist any more.
  notices: [],
  bedrock: null,
};

Deno.test("panel: nothing configured STAYS on the page the server served, and so does a configured machine", async () => {
  // **THE FIRST RUN NO LONGER NAVIGATES** (card t20261022-t20261023-024629-d583). Xiaohu, 2026-10-05: "空状态自己
  // 弹出是对的" - a first run has to be told how to fix itself. It used to be told by a NAVIGATION to /settings,
  // which was a document of its own; the sheet is in this document now and THE SERVER SENDS IT OPEN
  // (`provider_api.ts` `NO_MODEL_YET` -> `page_assets.ts` `servedPage`), so a script that also navigated would
  // be a second answer to a question the bytes have already settled. What this test pins is that neither the
  // empty machine nor the configured one moves - and that the empty state is still legible where it stands.
  const atEmpty = rigAt();
  const nothing = providerDom();
  const asked: string[] = [];
  runPanel(
    nothing,
    (url) => {
      asked.push(url);
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(EMPTY_STATE) });
    },
    { boot: EMPTY_STATE, at: atEmpty },
  );
  assertEquals(atEmpty.hops, [], "nothing configured does not navigate: the sheet is already open");
  assertEquals(atEmpty.href, "", "and nothing is written to the address");
  // `asked` IS EMPTY HERE AND THAT IS THE RIG, NOT THE PAGE: this fake DOM has no consent section, so the one
  // read a real page makes at load - the traces record, which cannot be embedded because it is per workdir -
  // never fires. The pin on the reads a real page makes is `loombot_devices_panel_test.ts`, whose DOM has that
  // section and holds the count at three. What is pinned HERE is that the MODEL's answer was embedded: nothing
  // about the model is asked for, which is what this document exists to say.
  assertEquals(
    asked,
    [],
    "and it asks the server nothing about the model: that answer was embedded",
  );
  // **NOTHING TO LIST, AND THE FORM IS WHAT IS UP** (2026-11-24): the list is a plain list of rows now - there is no
  // wrapper to hide - so with nothing configured there are no rows at all, and the block's own sentence says so.
  assertEquals(
    nothing.byId.get("provlist")!.children.length,
    0,
    "there is nothing to list yet",
  );
  assertEquals(
    nothing.byId.get("provempty")!.hidden,
    false,
    "the block's own sentence says what is missing, under its label",
  );
  // **AND NO DIALOG OVER THE SESSION VIEW** (2026-11-27): the card is a body-level element, so an empty machine
  // must not open it from here - that is a dialog over a page nobody asked for, and it is what the owner struck
  // out when the first sheet was deleted. It comes up with the settings page (asserted below), which is where a
  // person who wants to add a model already is.
  assertEquals(card(nothing).shown, false, "a session page shows no card");
  assertEquals(nothing.byId.get("provform")!.hidden, true, "so its form is down with it");

  // **AND A SETTINGS ADDRESS CONFIRMS THE STATE ONCE**: arriving at /settings means the sheet is open, and an
  // open sheet re-reads the model - the tab may have been open across a save in another one. ONE GET, and it
  // is the same answer the bytes were served with.
  const atHere = rigAt("/settings");
  const here = providerDom();
  const confirms: string[] = [];
  runPanel(
    here,
    (url) => {
      confirms.push(url);
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(EMPTY_STATE) });
    },
    { boot: EMPTY_STATE, at: atHere },
  );
  assertEquals(atHere.hops, [], "a settings address does not send itself to itself");
  // FOUR READS NOW, and the fourth is the sensitive list's (2026-11-24): the page is one press in and its second
  // block is that list, read when the page is shown - the same rule as the model's, the devices' and the consent
  // record's. This rig has no device section and no traces block (its DOM is the model's), so the two the real
  // page makes are `loombot_devices_panel_test.ts`'s count; what is pinned HERE is that the page asks twice and
  // polls nothing.
  await until(
    "the two reads to land",
    () => confirms.length === 2,
    () => JSON.stringify(confirms),
    {
      timeoutMs: 5000,
    },
  );
  assertEquals(
    [...confirms].sort(),
    ["/apis/pii", "/apis/provider"],
    "TWO READS AND NO MORE: the model, confirmed against the machine, and the sensitive list. Each is read once, " +
      "when the page is shown, and nothing polls.",
  );

  // **A MACHINE WITH NOTHING CONFIGURED LANDS ON ITS CARD**, and that is now literally true: the page is the
  // screen, and the card is the page's own form - no press needed, because with no list there is nothing to press
  // but 'add a model', and the card IS that.
  assertEquals(card(here).shown, true, "the card is up with the page");
  assertEquals(card(here).card!.getAttribute("data-kind"), "model");
  assertEquals(card(here).title!.textContent, "add a model");
  assertEquals(here.byId.get("provform")!.hidden, false, "and the form is the card's body");
  assertEquals(card(here).go!.textContent, "save", "with the action in the card's own row");
  assertEquals(card(here).no!.textContent, "cancel", "and cancel beside it, in every mode");
  // A MACHINE THAT IS ALREADY SET UP IS NOT SENT ANYWHERE EITHER: no navigation, no confirm, and the list
  // is what the sidebar is holding.
  const atSet = rigAt();
  const set = providerDom();
  const setAsked: string[] = [];
  runPanel(
    set,
    (url) => {
      setAsked.push(url);
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve(CONFIGURED_STATE),
      });
    },
    { boot: CONFIGURED_STATE, at: atSet },
  );
  assertEquals(atSet.hops, [], "nothing navigates on load");
  assertEquals(atSet.href, "", "and nothing is even written to the address");
  assertEquals(setAsked, [], "a session page asks for nothing: the answer was embedded");

  assertEquals(
    set.byId.get("provlist")!.children.length,
    1,
    "and the list is what it is holding",
  );

  assertEquals(set.byId.get("provform")!.hidden, true, "with the form behind 'add model'");
  assertEquals(card(set).shown, false, "and no card is up: Save belongs to the form it opens");
});

Deno.test("panel: a DRAW never navigates, and the empty state is legible without going anywhere", () => {
  const rig = providerDom();
  const calls: string[] = [];
  const atHere = rigAt();
  const panel = runPanel(rig, (url) => {
    calls.push(url);
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(EMPTY_STATE) });
  }, { at: atHere });

  // **A DRAW IS NOT A LOAD**. The empty state's own answer arrives here and NOTHING
  // MOVES: going to /settings is provLoad's job, from the state the server embedded, and this is a redraw.
  panel.drawProvider(EMPTY_STATE);
  assertEquals(atHere.hops, [], "a draw does not navigate");
  assertEquals(atHere.href, "", "and it writes nothing to the address either");
  assertEquals(calls, [], "and it asks the server nothing");
  assertEquals(
    rig.byId.get("provempty")!.hidden,
    false,
    "the empty state is legible without leaving the page - in the block, under its label",
  );

  assertEquals(
    rig.byId.get("provlist")!.children.length,
    0,
    "there is nothing to list, so nothing does",
  );

  assertEquals(
    rig.byId.get("provbtn")!.onclick,
    undefined,
    "the control carries NO handler: it is an anchor to /settings, so the browser navigates",
  );
  // THE MODEL SECTION'S OWN LONGER SENTENCE IS STILL THERE, for the page that holds it.
  assertEquals(rig.byId.get("provempty")!.hidden, false);
  // THE BUTTONS THE PAGE DRAWS ARE THE PROTOCOLS THE SERVER OFFERS, in its order, and exactly one is marked -
  // and the offered list is NOT `PROVIDER_PROTOCOLS`: `scripted` is a protocol a FILE may hold and a person must
  // not be handed (2026-10-05).
  const protocols = rig.byId.get("provprotocols")!.children;
  assertEquals(protocols.map((k) => k.textContent), [...PROVIDER_OFFERED_PROTOCOLS]);
  assertEquals(protocols.filter((k) => k.className.includes("on")).length, 1);

  // CONFIGURED: labelled with the model, the empty line gone, and the list is what the page is holding.
  panel.drawProvider(CONFIGURED_STATE);

  // **AND THE ROW SAYS THE MODEL, WITH THE MARK ON IT AND ITS OWN TWO VERBS** (2026-11-24): the drawer no longer
  // names the model - the settings page's first block does, one press in - and this is that block's whole answer.
  assertStringIncludes(
    rowText(rig.byId.get("provlist")!.children[0].children[0]),
    "deepseek-ai/DeepSeek-V3",
  );
  assertEquals(
    rig.byId.get("provlist")!.children[0].children[0].className,
    "block current modelrow current",
    "the entry a new session would run on wears the mark",
  );

  assertEquals(rig.byId.get("provempty")!.hidden, true, "and the empty state's sentence goes away");
  assertEquals(atHere.hops, [], "a redraw still does not navigate");
  assertEquals(
    rig.byId.get("provlist")!.children.length,
    1,
    "and the list holds the saved entry",
  );

  assertEquals(
    rig.byId.get("provlist")!.children.length,
    1,
    "and the list is what is up",
  );
  assertEquals(rig.byId.get("provform")!.hidden, true, "with the form behind 'add model'");
  assertEquals(card(rig).shown, false, "and no card is up");
  void panel;

  // AND WHAT THE SECTION SAYS ABOUT THE KEY: it lives in the pii list, under the name the entry names -
  // the name only, never the value or the shape of it.
  assertStringIncludes(rig.byId.get("provkeystate")!.textContent, "pii");
  assertStringIncludes(rig.byId.get("provkeystate")!.textContent, "SILICONFLOW_API_KEY");
  assert(!rig.byId.get("provkeystate")!.textContent.includes("sk-"));
  // THE NOTICES LANE IS DRAWN AND EMPTY: the two sentences that used to arrive here were states of a key VALUE
  // in the file beside a variable name, so nothing can push one now - and a draw still CLEARS the lane rather
  // than leaving an earlier state's sentence on the page.
  assertEquals(
    rig.byId.get("provnotices")!.children.length,
    0,
    "the notices lane has something in it: " +
      JSON.stringify(rig.byId.get("provnotices")!.children),
  );

  // AND THE FORM IS FILLED FROM THE ANSWER EVEN WHEN NOTHING IS OPEN: a fresh rig, so the form the person is
  // about to fill in is the entry's own - name included, which is what makes a save address THAT entry.
  const fresh = providerDom();
  const other = runPanel(
    fresh,
    () => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) }),
  );
  other.drawProvider(CONFIGURED_STATE);
  assertEquals(fresh.byId.get("provmodel")!.value, "deepseek-ai/DeepSeek-V3");
  assertEquals(fresh.byId.get("provenv")!.value, "SILICONFLOW_API_KEY");
  assertEquals(fresh.byId.get("provname")!.value, "local");
  assertEquals(other.provName(), "local");
});

Deno.test("panel: bedrock shows DIAGNOSTICS instead of the key box, and a save is ONE request with the name in it", async () => {
  const rig = providerDom();
  const calls: { url: string; method?: string; body?: string }[] = [];
  const answers: Record<string, unknown> = {};
  const panel = runPanel(rig, (url, init) => {
    calls.push({ url, method: init?.method, body: init?.body });
    return Promise.resolve({
      ok: true,
      status: 200,
      json: () => Promise.resolve(answers[url] ?? CONFIGURED_STATE),
    });
  });
  panel.drawProvider({
    ...CONFIGURED_STATE,
    entry: { name: "local", protocol: "bedrock", model: "us.anthropic.claude" },
  });
  // BEDROCK HAS NOTHING TO TYPE (DECIDED 5): the key fields are HIDDEN and the diagnostics stand in their
  // place, and the region and profile are the server's answer.
  panel.drawProvider({
    ...CONFIGURED_STATE,
    entry: {
      name: "aws",
      protocol: "bedrock",
      model: "us.anthropic.claude",
      region: "us-east-1",
      profile: "work",
    },
    bedrock: { region: "us-east-1", profile: "work", endpoint: null },
  });
  const protocolButtons = rig.byId.get("provprotocols")!.children;
  const bedrock = protocolButtons.find((k) => k.textContent === "bedrock")!;
  bedrock.onclick!();
  assertEquals(rig.byId.get("provkeys")!.hidden, true, "nothing to type on bedrock");
  assertEquals(rig.byId.get("provbedrock")!.hidden, false);
  assertStringIncludes(rig.byId.get("provbedrock")!.textContent, "profile work");
  assertStringIncludes(rig.byId.get("provbedrock")!.textContent, "region us-east-1");

  // A SAVE IS ONE REQUEST (2026-10-05). It used to be two - the config, then a write of the pasted value on
  // its own, so that a secret stayed out of the config body. There is no value to keep out any more: the
  // variable's NAME travels with the endpoint beside it, in the same body.
  panel.drawProvider(CONFIGURED_STATE);
  // **THE CARD IS OPENED BY THE ROW'S OWN `edit`** (2026-11-27): the form is a dialog over the page now, so a
  // save is the press in the card and the card is opened by a verb - `edit` here, which also fills the boxes from
  // the entry, exactly as a person's press does. (`#provadd` would clear them: that verb is for a NEW entry.)
  findButton(rig.byId.get("provlist")!.children[0], "edit")!.onclick!();
  rig.byId.get("provmodel")!.value = "deepseek-ai/DeepSeek-V3";
  pickNewKey(rig, "MY_OWN_KEY_VAR");
  answers["/apis/provider"] = { ok: true, saved: true, status: "verified", said: "ACK" };
  card(rig).go!.onclick!();
  await until("the one write to land", () => calls.length >= 1, () => JSON.stringify(calls), {
    timeoutMs: 5000,
  });
  assertEquals(
    calls.map((x) => x.url),
    ["/apis/provider"],
    "one request, and no key write of its own",
  );
  assertEquals(
    (JSON.parse(calls[0].body!) as { keyEntry?: string }).keyEntry,
    "MY_OWN_KEY_VAR",
    "the pii NAME is what a save configures the key with",
  );
  assert(
    !calls[0].body!.includes(SECRET),
    "a secret travelled in the config body: " + calls[0].body,
  );
  assertEquals(
    (JSON.parse(calls[0].body!) as { keyValue?: string }).keyValue,
    undefined,
    "and no VALUE was sent, because none was typed",
  );
  await until(
    "the answer to be drawn",
    () => rig.byId.get("provmsg")!.textContent.includes("verified"),
    () => rig.byId.get("provmsg")!.textContent,
    { timeoutMs: 5000 },
  );
  assertStringIncludes(rig.byId.get("provmsg")!.textContent, "ACK");
});

Deno.test("provider api: the state LISTS what the file already saves, and the list carries no key", async () => {
  const a = await script("a.json", [{ final: "ACK" }]);
  await withServer(async (c) => {
    // NOTHING SAVED: an EMPTY LIST, not a missing field, because the sheet draws a dropdown from it either
    // way and a missing field would be a page that cannot tell empty from absent.
    const none = (await c.req("/apis/provider")).json as Record<string, unknown>;
    assertEquals(none.saved, []);

    // TWO ENTRIES, one of them naming the variable its key lives in, written straight to the file: the API's
    // own save ends in a live call, which is not what this is about.
    // AN OLD FILE: its `default` still spells the wide `NAME:MODEL@URL` an earlier loombot wrote, and the
    // model it names there is NOT a stale one - it is deliberately the WRONG model for that entry.
    writeConfig({
      default: "local:legacy-model",
      providers: {
        local: { protocol: "scripted", model: a },
        work: {
          protocol: "openai",
          baseUrl: "https://box.lan/v1",
          keyEntry: "LOOM_PROVIDER_PAGE_TEST_KEY",
        },
      },
    }, { home: c.home });

    // THE VALUE EXISTS IN THIS HOME'S PII LIST while the answer is read, which is what makes the assertion
    // below a real one rather than a search for a string nobody ever wrote.
    assertEquals(addPii("LOOM_PROVIDER_PAGE_TEST_KEY", SECRET, piiPath(c.home)!).code, 0);
    const state = (await c.req("/apis/provider")).json as Record<string, unknown>;
    const saved = state.saved as Record<string, unknown>[];
    // NAME ORDER, and **THE MODEL IS THE ENTRY'S OWN** (2026-10-05): `local`'s row shows the model stored on
    // the entry and NOT the `legacy-model` the file's spec still names, and `work` holds no model at all, so
    // its row is empty rather than guessed. That is the half a pick fills the form with, and it must be what
    // a save would write back.
    assertEquals(saved.map((s) => s.name), ["local", "work"]);
    assertEquals(saved[0], { name: "local", protocol: "scripted", model: a });
    // THE FIELDS A PICK HAS TO FILL THE FORM WITH - protocol, model, endpoint, and the variable NAME - and
    // nothing else: not the key, and not a field nobody named. `keyEntry` IS one of them, because naming the
    // variable is how a key is configured at all.
    assertEquals(saved[1], {
      name: "work",
      protocol: "openai",
      model: "",
      baseUrl: "https://box.lan/v1",
      keyEntry: "LOOM_PROVIDER_PAGE_TEST_KEY",
    });
    // THE WHOLE ANSWER, not just the list, AND WITH A REAL VALUE IN THE PROCESS to be leaked: `SET` is this
    // process's environment, the value is the test's own secret, and no part of the answer may carry it.
    assert(!JSON.stringify(state).includes(SECRET), "the picker's list carries key material");
    for (const row of saved) {
      assert(!("key" in row), "a row carries a key field at all: " + JSON.stringify(row));
    }
  });
});

Deno.test("panel: only the OFFERED protocols are buttons — and a saved entry's own excluded protocol is still shown and marked", () => {
  const rig = providerDom();
  const panel = runPanel(
    rig,
    () => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) }),
  );
  const drawn = () => rig.byId.get("provprotocols")!.children.map((k) => k.textContent);
  const on = () =>
    rig.byId.get("provprotocols")!.children.filter((k) => k.className.includes("on")).map((k) =>
      k.textContent
    );

  // **THE BUTTONS ARE THE SERVER'S OFFERED LIST** (2026-10-05): the page filters nothing out and adds no
  // NAME of its own, so what is offered is exactly `PROVIDER_OFFERED_PROTOCOLS` - and `scripted`, which this
  // suite runs on, is no longer one of them.
  panel.drawProvider(EMPTY_STATE);
  assertEquals(drawn(), [...PROVIDER_OFFERED_PROTOCOLS]);
  assertEquals(
    on(),
    ["anthropic"],
    "and a new form starts on the first protocol the server offers",
  );

  // AN ENTRY ALREADY SAVED AS scripted STAYS VISIBLE AND SELECTED: a config that holds one has to be editable
  // from the page at all, and the entry's own protocol is the one that has to be marked - it is what a save writes.
  // AN EXCLUDED PROTOCOL IS APPENDED to the offered list rather than filtered away (`provProtocolNames`), which is
  // the rule that keeps such an entry editable at all.
  panel.drawProvider({
    ...CONFIGURED_STATE,
    running: { spec: "scripted:/tmp/script.json" },
    entry: { name: "scripted", protocol: "scripted", model: "/tmp/script.json" },
  });
  assertEquals(drawn(), [...PROVIDER_OFFERED_PROTOCOLS, "scripted"]);
  assertEquals(on(), ["scripted"], "the protocol the saved entry holds is the one shown as chosen");
  assertEquals(panel.provProtocol(), "scripted", "and it is what a save would write");
});

Deno.test("panel: the openai protocol is 'a server you name', and its endpoint field is the one it is about", () => {
  const rig = providerDom();
  const panel = runPanel(
    rig,
    () => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) }),
  );
  panel.drawProvider(EMPTY_STATE);
  const on = () =>
    rig.byId.get("provprotocols")!.children.filter((k) => k.className.includes("on")).map((k) =>
      k.textContent
    );
  const placeholder = (id: string): string => rig.byId.get(id)!.placeholder ?? "";

  // PICKED: the protocol that would be POSTed is openai - what is pressed and what is written are one word - the
  // mark stays on the button that was pressed, and the endpoint, which is available for EVERY protocol, is the
  // field this choice is about. The two things openai has NOT got of its own are NAMED, not written.
  pressProtocol(rig, "openai");
  assertEquals(panel.provProtocol(), "openai", "the protocol IS openai");
  assertEquals(on(), ["openai"]);
  assertEquals(
    rig.byId.get("provurl")!.className,
    "provfield point",
    "the endpoint field is the point",
  );
  assertEquals(rig.byId.get("provurl")!.value, "", "and nothing is written into it");
  assertEquals(
    placeholder("provurl"),
    "https://api.openai.com/v1",
    "THE PLACEHOLDER IS THE OPENAI ENDPOINT: the protocol owns none, but a SERVICE does - and a\n      placeholder is a suggestion, not a value",
  );
  assertEquals(
    rig.byId.get("provkeyname")!.value,
    "OPENAI_API_KEY",
    "and its default pii name is FILLED IN, not hinted",
  );
  assertStringIncludes(placeholder("provkeyname"), "OPENAI_API_KEY");

  // AND ANOTHER PROTOCOL TAKES IT BACK: the mark moves, the endpoint stops being the point, and the placeholder
  // names the endpoint that protocol does have.
  pressProtocol(rig, "anthropic");
  assertEquals(panel.provProtocol(), "anthropic");
  assertEquals(on(), ["anthropic"]);
  assertEquals(rig.byId.get("provurl")!.className, "provfield");
  assertEquals(placeholder("provurl"), "https://api.anthropic.com");
});

// ===================================================================================================
// THE ChatGPT PROTOCOL: A CHIP, AND ONE BLOCK OF SIGN-IN STATE WHERE THE CREDENTIALS WOULD BE.
//
// The owner opened `add model` on his phone and found three chips and four key-shaped fields, and `chatgpt`
// was neither: its entry has no API key and no variable name - it reads the token Codex CLI wrote - so the
// two boxes it does not have were the reason it could not be offered at all. What replaced them is the ONE
// fact a person can act on: is this machine signed in, and if not, press and finish in the browser.
// ===================================================================================================

Deno.test("panel: the chatgpt chip is OFFERED, and choosing it swaps the credential fields for the sign-in block", () => {
  const rig = providerDom();
  const panel = runPanel(
    rig,
    () => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) }),
  );
  panel.drawProvider(EMPTY_STATE);
  const drawn = () => rig.byId.get("provprotocols")!.children.map((k) => k.textContent);

  // **THE CHIP IS THE SERVER'S OFFERED LIST AND THE PAGE ADDS NOTHING** - so this is `chatgpt` being
  // offered at all, which is the first half of the change (loom/providers/config.ts).
  assert(
    drawn().includes("chatgpt"),
    "the protocol the owner asked for is not on the form: " + drawn().join(", "),
  );
  const hidden = (id: string) => rig.byId.get(id)!.hidden ?? false;
  assertEquals(
    hidden("provurlrow"),
    false,
    "the endpoint box is what a service-speaking protocol shows",
  );
  assertEquals(hidden("provkeys"), false, "and the key variable beside it");
  assertEquals(hidden("provcodex"), true, "and nothing of the sign-in block");

  pressProtocol(rig, "chatgpt");
  assertEquals(
    panel.provProtocol(),
    "chatgpt",
    "the protocol IS chatgpt: there is no second vocabulary",
  );
  assertEquals(drawn().filter((t) => t === "chatgpt").length, 1, "and it is still one chip");
  assertEquals(hidden("provurlrow"), true, "baseUrl is not a field of a ChatGPT plan");
  assertEquals(
    hidden("provkeys"),
    true,
    "and neither is a key variable - and the key-set line goes with them",
  );
  assertEquals(hidden("provcodex"), false, "ONE block stands where they were");
  // THE MODEL STAYS A TEXT FIELD, because it is a model id and not a credential: `chatgpt:MODEL` is what the
  // factory is handed, and the hint says which model that is.
  assertEquals(
    rig.byId.get("provmodel")!.placeholder,
    "the model id Codex CLI runs, e.g. gpt-5.1-codex",
  );

  // AND ANOTHER PROTOCOL TAKES IT ALL BACK: the block is a fact about ONE protocol and does not outlive it.
  pressProtocol(rig, "anthropic");
  assertEquals(hidden("provurlrow"), false);
  assertEquals(hidden("provkeys"), false);
  assertEquals(hidden("provcodex"), true);
  assertEquals(rig.byId.get("provmodel")!.placeholder, "the model id this provider is called with");
});

/** The two lines of how, word for word as `loombot/codex_signin.ts` composes them (`hintFor`): what the page has
 *  to print when the answer carries one, and what it has to print when it does not. */
const HINT_BROWSER =
  "Signing in opens a browser; when it finishes, this line says you are signed in.";
const HINT_INSTALL = "Install it first, in a terminal: npm install -g @openai/codex";

Deno.test("panel: the sign-in block prints the state's own sentence, and the press exactly when there is something to press", async () => {
  // **ONE SENTENCE, THE SERVER'S** (the rule every other line on this form already follows): the page composes
  // nothing about a credential file it has never seen, and the five states are drawn from what the route
  // answered. The press is drawn for `absent`, `expired` and `refused` - the three states a sign-in fixes -
  // and for nothing else: `ready` has nothing to fix and `signing-in` is what a press has just started.
  const rig = providerDom();
  let answer: Record<string, unknown> = {
    ok: true,
    state: "absent",
    said: "",
    codex: true,
    press: true,
  };
  const asked: string[] = [];
  const panel = runPanel(rig, (url) => {
    asked.push(url);
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(answer) });
  });
  panel.drawProvider(EMPTY_STATE);
  pressProtocol(rig, "chatgpt");
  const line = () => rig.byId.get("provcodexstate")!.textContent;
  const press = () => rig.byId.get("provcodexgo")!.hidden !== true;
  // THE LINE OF HOW, and whether it is on screen at all: an empty one is hidden, so "no hint" is a hidden
  // element rather than an empty paragraph holding a gap (that is `provNote`, the same rule as every note).
  const hint = () => rig.byId.get("provcodexhint")!.textContent;
  const hintShown = () => rig.byId.get("provcodexhint")!.hidden !== true;
  const show = async (next: Record<string, unknown>) => {
    answer = { ok: true, codex: true, ...next };
    await panel.provCodexRefresh!();
  };
  assert(
    asked.includes("/apis/provider/codex"),
    "choosing the protocol asked the machine for its state",
  );

  // ABSENT: the machine this was written on.
  await show({
    state: "absent",
    said: "not signed in",
    hint: HINT_BROWSER,
    press: true,
  });
  assertEquals(line(), "not signed in", "the block prints the server's sentence, verbatim");
  // **AND ONE LINE OF HOW UNDER IT** (Xiaohu, 2026-11-06): "not signed in" is true and does not say what the
  // press does, so the answer carries the sentence and this prints it - verbatim, like the state's line, and
  // under it, because that is where a reader who just read the state looks next.
  assertEquals(hint(), HINT_BROWSER, "the line of how, printed as the server wrote it");
  assertEquals(hintShown(), true, "absent leaves a question, so the line is on screen");
  // THE PRESS'S LABEL IS NOT HERE TO READ: a rig builds empty elements, and this button's one word lives in
  // the served markup (`shared/settings_view.ts`, pinned by the bytes test above: "sign in with Codex").
  assertEquals(press(), true, "not signed in: there is something to press");

  // SIGNING-IN: the press is what got here, and a second one would race the first.
  await show({
    state: "signing-in",
    said: "signing in — finish in the browser, then come back",
    press: false,
  });
  assertEquals(line(), "signing in — finish in the browser, then come back");
  assertEquals(press(), false, "a press under somebody's finger must not start a second login");
  assertEquals(hint(), "", "the line already says to finish in the browser: nothing to add");
  assertEquals(hintShown(), false, "and an empty line is hidden, not a gap");

  // READY: the plan and when the token dies - and the file's claims are all the page ever sees.
  const said = "signed in — the plus plan; the token expires 2026-11-06 09:00Z";
  await show({
    state: "ready",
    said,
    plan: "plus",
    expiresAt: "2026-11-06T09:00:00.000Z",
    press: false,
  });
  assertEquals(line(), said);
  assertEquals(press(), false, "signed in: nothing to press");
  assertEquals(
    hintShown(),
    false,
    "signed in is an answer: the block does not explain itself underneath",
  );

  // EXPIRED: the same press as absent, with the sentence that says why.
  await show({
    state: "expired",
    said: "Codex's sign-in has expired — sign in again",
    press: true,
  });
  assertStringIncludes(line(), "Codex's sign-in has expired");
  assertEquals(press(), true);
  assertEquals(hintShown(), false, "`sign in again` already names the press that fixes it");

  // REFUSED: what the file says, when the file is a credential and not a sign-in.
  await show({
    state: "refused",
    said:
      "Codex's credential file cannot be used: /x/.codex/auth.json holds an API key, not a ChatGPT sign-in",
    press: true,
  });
  assertStringIncludes(line(), "holds an API key, not a ChatGPT sign-in");
  assertEquals(press(), true);
  assertEquals(hintShown(), false, "a refusal names its own press; the line of how stays off");

  // NO `codex` ON THE PATH: one sentence saying so, and NO PRESS - a control that cannot start anything lies.
  await show({
    state: "absent",
    said: "not signed in. codex is not on this machine's PATH",
    hint: HINT_INSTALL,
    codex: false,
    press: false,
  });
  assertStringIncludes(line(), "not on this machine's PATH");
  assertEquals(press(), false, "there is no process to start, so there is nothing to press");
  // AND THE COMMAND IS WHAT ARRIVES UNDER IT: the one thing to do first, in the one form that does not have to
  // guess what machine the reader is on.
  assertEquals(hint(), HINT_INSTALL);
  assertEquals(
    hintShown(),
    true,
    "a person with no codex needs the command, so the line is on screen",
  );
});

Deno.test("panel: ONE press is ONE request, and while it says signing-in the press is gone", async () => {
  // THE PRESS IS A PROCESS ON THE MACHINE, so a page that let it be pressed twice would start two logins that
  // race for one file. The route is single-flight (tests/codex_login_test.ts); THIS is the page's half of it:
  // the press is drawn only where there is something to press, and it disappears the moment the answer says
  // `signing-in`.
  const posts: string[] = [];
  const rig = providerDom();
  let answer: Record<string, unknown> = {
    ok: true,
    state: "absent",
    said: "not signed in",
    codex: true,
    press: true,
  };
  const panel = runPanel(rig, (url, init) => {
    if (init?.method === "POST") {
      posts.push(url);
      answer = {
        ok: true,
        state: "signing-in",
        said: "signing in — finish in the browser, then come back",
        codex: true,
        press: false,
      };
    }
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(answer) });
  });
  panel.drawProvider(EMPTY_STATE);
  pressProtocol(rig, "chatgpt");
  await panel.provCodexRefresh!();
  assertEquals(
    rig.byId.get("provcodexgo")!.hidden !== true,
    true,
    "the press is drawn: this machine is not signed in",
  );

  // THE ONE PRESS, through the handler the button carries.
  rig.byId.get("provcodexgo")!.onclick!();
  for (let i = 0; i < 20; i++) await Promise.resolve();
  assertEquals(posts, ["/apis/provider/codex"], "one press, one POST");
  assertEquals(
    rig.byId.get("provcodexstate")!.textContent,
    "signing in — finish in the browser, then come back",
  );
  assertEquals(
    rig.byId.get("provcodexgo")!.hidden,
    true,
    "and the press is gone: a second one would be a race",
  );
});

Deno.test("panel: baseUrl SUGGESTS services, and choosing one fills BOTH baseUrl and keyEntry", () => {
  // Xiaohu, 2026-10-05: "can baseUrl be an input box with a dropdown, carrying some presets, siliconflow for
  // instance - would that not be clearer?" YES, and it is still a PLAIN INPUT, so typing any endpoint works,
  // and every suggestion is a SERVICE - a label, an endpoint and the KEY VARIABLE NAME. Choosing one fills
  // BOTH boxes, which is what makes the endpoint and the key variable one answer rather than two fields a
  // person has to keep in step by hand.
  //
  // **AND THE DROPDOWN IS THE PAGE'S OWN NOW** (the second half of the same ask: "看到下拉菜单了，不过没对齐"):
  // the native popup is drawn by the OS and no CSS reaches it, so the rows are this document's markup - read
  // here the way a browser reads them, role=option, the endpoint in data-endpoint, and the row's own text the
  // LABEL plus the KEY VARIABLE it brings.
  const rig = providerDom();
  const panel = runPanel(
    rig,
    () => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) }),
  );
  panel.drawProvider(CONFIGURED_STATE);
  const rows = () => rig.byId.get("provservicemenu")!.children;
  const values = () => rows().map((o) => o.getAttribute("data-endpoint"));

  // THE PROTOCOL IN FORCE IS THE ENTRY'S OWN - the served state holds an openai entry - so the suggestions
  // are the openai ones, the protocol's own first so the placeholder has an endpoint to name.
  assertEquals(panel.provProtocol(), "openai", "the form landed on the entry's own protocol");
  assertEquals(values(), [
    "https://api.openai.com/v1",
    "https://api.siliconflow.com/v1",
    "https://api.deepseek.com/v1",
    "https://api.groq.com/openai/v1",
    "https://openrouter.ai/api/v1",
  ]);
  assert(
    rows()[1].textContent.includes("SiliconFlow") &&
      rows()[1].textContent.includes("SILICONFLOW_API_KEY"),
    "a suggestion states the LABEL and the KEY VARIABLE NAME: " + rows()[1].textContent,
  );
  assertEquals(
    rows()[1].getAttribute("role"),
    "option",
    "and every row the script draws is an option",
  );
  assertEquals(
    rows()[0].getAttribute("aria-selected"),
    "false",
    "with nothing highlighted until an arrow key says so",
  );

  // A PROTOCOL WITH ONE SERVICE OF ITS OWN shows exactly it: anthropic's is the Messages API itself.
  pressProtocol(rig, "anthropic");
  assertEquals(values(), ["https://api.anthropic.com"]);
  pressProtocol(rig, "openai");

  // CHOOSING ONE, THE WAY A PERSON DOES IT: press the row. The endpoint goes into the box and the key
  // variable that goes with it follows in the SAME act.
  rows()[1].onclick!();
  assertEquals(
    rig.byId.get("provurl")!.value,
    "https://api.siliconflow.com/v1",
    "the row writes its own endpoint into the box",
  );
  assertEquals(rig.byId.get("provenv")!.value, "SILICONFLOW_API_KEY", "one choice, two fields");

  // AND IT IS THE PERSON'S OWN CHOICE, so a protocol press cannot clear it - the touched flags mark both.
  pressProtocol(rig, "bedrock");
  pressProtocol(rig, "openai");
  assertEquals(rig.byId.get("provurl")!.value, "https://api.siliconflow.com/v1");
  assertEquals(rig.byId.get("provenv")!.value, "SILICONFLOW_API_KEY");

  // A TYPED ENDPOINT THAT MATCHES NO SUGGESTION IS STILL ACCEPTED, and leaves the variable as it was: the box
  // is an input, and SUGGESTS. (The menu has nothing to offer and stays shut - see its own test.)
  rig.byId.get("provurl")!.value = "https://my.own.box/v1";
  rig.byId.get("provurl")!.oninput!();
  assertEquals(rig.byId.get("provenv")!.value, "SILICONFLOW_API_KEY");
  assertEquals(rig.byId.get("provurl")!.value, "https://my.own.box/v1");

  // bedrock and scripted suggest nothing, which is the honest answer for a protocol with no endpoint.
  pressProtocol(rig, "bedrock");
  assertEquals(values(), []);
});

Deno.test("panel: the LIST says what is configured, marks what runs, and 'use this' moves it", async () => {
  // Xiaohu, 2026-10-05: a dropdown that shows ONE name at a time cannot express the thing he was asking for -
  // "choose which one runs". A LIST replaced it: every configured entry, with its protocol, its model and its
  // endpoint, the RUNNING one marked, and a 'use this' on each row that writes the file's default.
  const rig = providerDom();
  const calls: { url: string; method?: string; body?: string }[] = [];
  const three: {
    name: string;
    protocol: string;
    model: string;
    baseUrl?: string;
    keyEntry?: string;
  }[] = [
    {
      name: "local",
      protocol: "openai",
      model: "deepseek-ai/DeepSeek-V3",
      baseUrl: "https://api.siliconflow.com/v1",
      keyEntry: "SILICONFLOW_API_KEY",
    },
    { name: "aws", protocol: "bedrock", model: "us.anthropic.claude" },
    {
      name: "mine",
      protocol: "openai",
      model: "qwen3",
      baseUrl: "https://box.lan/v1",
      keyEntry: "MINE_KEY",
    },
  ];
  const listed = {
    ...CONFIGURED_STATE,
    saved: three,
    running: { spec: "local:deepseek-ai/DeepSeek-V3" },
    entry: three[0],
    label: "deepseek-ai/DeepSeek-V3",
  };
  const picked = {
    ...listed,
    running: { spec: "mine:qwen3" },
    entry: three[2],
    label: "qwen3",
  };
  // THE ANSWER THE ROUTE GIVES, not the state itself: a write is answered with ok/status/spec AND the new
  // state, and it is the state that moves the mark.
  const answer = { ok: true, status: "verified", spec: "mine:qwen3", state: picked };
  const panel = runPanel(rig, (url, init) => {
    calls.push({ url, method: init?.method, body: init?.body });
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(answer) });
  });
  panel.drawProvider(listed);

  const rows = rig.byId.get("provlist")!.children;
  assertEquals(rows.length, 3, "one row per configured entry");
  assertEquals(rows.map((r) => r.children[0].getAttribute("data-name")), ["local", "aws", "mine"]);
  // **WHAT A ROW SAYS IS ONE FACT** (the owner, 2026-11-24): the model's name, a mark on the one new sessions run
  // on, and the row's own small edit and delete. The protocol, the endpoint and the window are gone from the row -
  // they were a meta line under every name, which is what "cards repeating the model's name in a second style"
  // meant - and they are still in the form, one press away on the row's own `edit`.
  // **THE ROW IS TWO LINES NOW: THE NAME IS THE TITLE, THE MODEL ID IS THE CONTENT** (the owner, 2026-11-27,
  // reversing his own 2026-11-26 "one line, `配置名 · 上游模型路径`"). A name and an id are a title and a fact, not one
  // sentence - so .modeltext carries the saved name and .modelid carries the model id under it. The row's text is
  // therefore both halves with NO separator: the separator was what the one line needed, and two lines do not.
  assertStringIncludes(rowText(rows[0]), "local");
  assertStringIncludes(rowText(rows[0]), "deepseek-ai/DeepSeek-V3");
  assertEquals(rowText(rows[0]).includes("·"), false, "no separator between two lines");
  // Found by walking, because this file's fake DOM has no querySelector.
  const byClass = (el: El, cls: string): El | undefined => {
    for (const c of el.children) {
      if (c.className.split(/\s+/).includes(cls)) return c;
      const deeper = byClass(c, cls);
      if (deeper) return deeper;
    }
    return undefined;
  };
  // **THE ROW IS THE PRODUCT ROW NOW** (owner, 2026-12-01: row要兼容模型列表这样方便第二步), so its two lines are the row's
  // own slots: the title is `.name`, inside the link, and the content line is `.blockbody` - the model id.
  const name = byClass(rows[0], "name");
  assert(name !== undefined, "the row has no name");
  // THE TITLE IS THE NAME ALONE, and it is a TEXT NODE inside the span rather than the span's own `textContent`: this
  // file's fake DOM keeps `textContent` to what was assigned to the element itself, and `row()` appends a text node.
  // THE TEXT NODE IS THE SPAN OWN FIRST CHILD (row() appends one), so the words are read from it.
  const nameWords = name.children.map((c: { textContent: string }) => c.textContent).join("");
  assertEquals(nameWords, "local", "the title line is the profile name and nothing else");
  const id = byClass(rows[0], "blockbody");
  assert(id !== undefined, "the row has no content line");
  assertEquals(id.textContent, "deepseek-ai/DeepSeek-V3", "the content line is the model id");
  // **AND THE PRESS IS THE LINK THE ROW DRAWS**, which is what makes the whole content a target: the title and the id
  // are inside one `.ws` anchor, so a press anywhere on either picks the entry.
  const pick = rowPick(rows[0]);
  assertEquals(pick.className, "blockmain", "the row draws one press, and it is the row own link");
  assert(
    byClass(pick, "blockbody") === id,
    "the model id is inside the press, so the whole content is one target",
  );
  // **AND THE ACCESSIBLE NAME IS STILL THE WHOLE THING** (the owner, 2026-11-27): a screen reader hears both halves
  // as one name for one press. On the BUTTON, because the button is the press; the title keeps saying what a press
  // does.
  assertEquals(
    pick.getAttribute("aria-label"),
    "local · deepseek-ai/DeepSeek-V3",
    "the press is read out as name · model",
  );
  assertEquals(
    pick.title,
    "local is the model new sessions run on",
    "and its title still says what pressing it does",
  );
  // **THE SECOND LINE IS THE MODEL ID WHENEVER THERE IS ONE** (the owner, 2026-11-28, correcting the day before): an
  // entry whose model IS its own name still draws both lines, because the row is a title and a fact and the two being
  // the same string is a coincidence of that entry. Only an entry with NO model id draws one line - an empty line is a
  // gap with nothing in it.
  const sameName = { name: "same", protocol: "openai", model: "same" };
  const noModel = { name: "typeless2", protocol: "openai" };
  panel.drawProvider({ ...listed, saved: [...three, sameName, noModel] });
  const drawn = rig.byId.get("provlist")!.children;
  // THE ENTRY WHOSE MODEL IS ITS NAME DRAWS BOTH LINES (2026-11-28).
  assertEquals(
    byClass(drawn[3], "blockbody")!.textContent,
    "same",
    "the id is drawn even when it repeats the name",
  );
  // AND THE ONE WITH NO MODEL ID DRAWS ONE LINE: the row's content slot is absent, not empty.
  assertEquals(
    byClass(drawn[4], "blockbody"),
    undefined,
    "no model id, no second line: " + rowText(drawn[4]),
  );
  assertEquals(drawn[4].children[0].getAttribute("data-name"), "typeless2");
  // AND THE LABEL IS THE NAME ALONE IN THAT CASE - no dangling separator.
  assertEquals(rowPick(drawn[3]).getAttribute("aria-label"), "same · same");
  assertEquals(rowPick(drawn[4]).getAttribute("aria-label"), "typeless2");
  // BACK TO THE THREE THE REST OF THIS TEST PRESSES.
  panel.drawProvider(listed);
  assertEquals(
    rig.byId.get("provlist")!.children.length,
    3,
    "the list is the three again",
  );
  assertEquals(
    rowText(rows[1]).includes("https://"),
    false,
    "an entry with no endpoint says nothing about one: " + rowText(rows[1]),
  );
  for (const gone of ["window", "openai", "https://api.siliconflow.com/v1"]) {
    assertEquals(
      rowText(rows[0]).includes(gone),
      false,
      "the row still carries " + gone + ": " + rowText(rows[0]),
    );
  }
  // WHICH ONE RUNS, marked in two ways: a class on the row and a GLYPH in the name's own line.
  assertEquals(rows.map((r) => r.children[0].className), [
    "block current modelrow current",
    "block modelrow",
    "block modelrow",
  ]);
  // THE ROW IS A STACK NOW (item 21, 2026-11-26): .rowcontent holds the pick, and .blockacts holds the verbs, so the
  // glyph is one level deeper than it was. Found by walking rather than by index, which is what broke here.
  // **THE MARK IS THE ROW'S STATE WORD** (owner, 2026-12-01: 不缩进的话，选中的check可以放右边？): it is drawn in the head's
  // right-hand slot, which is where a state word goes, so no row reserves a column for a check that only one row has.
  const mark = (() => {
    const find = (el: El): El | undefined => {
      for (const c of el.children) {
        // THE MARK IS THE STRONG STATE WORD (2026-12-01: 勾用正文颜色和标题一样大), so the class is two words long.
        // THE MARK IS THE BLOCK RIGHT-HAND SLOT (2026-12-04): the check moved from a reserved state cell to
        // the right-hand slot the row pattern has.
        if (c.className.split(" ").includes("blockright")) return c;
        const deeper = find(c);
        if (deeper) return deeper;
      }
      return undefined;
    };
    return find(rows[0]);
  })();
  assertEquals(
    mark?.textContent,
    "✓",
    "the row says which one runs, in a glyph a screen reader can read",
  );
  // AND THE CLASS IS WHAT COUNTS THEM: exactly one row carries it.
  assertEquals(
    rig.byId.get("provlist")!.children.filter((li) =>
      li.children[0].className.split(" ").includes("current")
    ).length,
    1,
    "exactly one row is the current one",
  );

  // **'USE THIS' ON ANOTHER ROW: ITS OWN ROUTE, AND NOTHING BUT THE NAME**. It used to
  // travel through POST /provider, which ends in a live call, so picking a row whose endpoint was unreachable
  // left the sheet on 'making ...' for the adapter's timeout; a default is a POINTER, and the entry it points at
  // is not touched - so the request carries the name and nothing else.
  rowPick(rows[2]).onclick!();
  // **WAIT FOR THE DRAW, NOT FOR THE REQUEST** - the press is asynchronous (it posts, and the ANSWER is what
  // moves the mark), while the fake records the fetch the moment it is called. The line that names the SPEC is
  // the one written AFTER the redraw, and it is spelled with the spec on purpose: the line written BEFORE the
  // request says "making mine ... run on", which is why a looser match here would return a tick too early.
  await until(
    "the pick to land and be drawn",
    () => rig.byId.get("provmsg")!.textContent.includes("new sessions run on mine"),
    () => rig.byId.get("provmsg")!.textContent,
    { timeoutMs: 5000 },
  );
  assertEquals(calls[0].url, "/apis/provider/default");
  assertEquals(JSON.parse(calls[0].body!), { name: "mine" });
  // AND THE ANSWER MOVED THE MARK AND THE CONTROL, with no reload: the state comes back in that response.
  assertEquals(
    rig.byId.get("provlist")!.children.map((li) => li.children[0].className),
    [
      "block modelrow",
      "block modelrow",
      "block current modelrow current",
    ],
  );
  assertStringIncludes(rowText(rig.byId.get("provlist")!.children[2]), "✓");

  // 'EDIT' IS THE OTHER VERB: it opens the form on that entry, addressed to ITS name - so a save corrects that
  // entry rather than making a new one. This is what the dropdown did when it filled the form.
  // ONE LEVEL DOWN, because the row is a stack now (item 21): the verbs live in .blockacts under the content.
  findButton(rig.byId.get("provlist")!.children[2], "edit")!.onclick!();
  assertEquals(rig.byId.get("provform")!.hidden, false, "the form is up");
  assertEquals(rig.byId.get("provname")!.value, "mine", "addressed to the entry's own name");
  assertEquals(rig.byId.get("provmodel")!.value, "qwen3");
  assertEquals(rig.byId.get("provurl")!.value, "https://box.lan/v1");

  // AND AN ENTRY WITH NO MODEL SAVED CANNOT BE PICKED, said in the sheet's own words: 'name:' is not a model,
  // and the route would refuse it. The guard is synchronous, so nothing may reach the wire here.
  calls.length = 0;
  panel.drawProvider({ ...listed, saved: [...three, { name: "typeless", protocol: "openai" }] });
  rowPick(rig.byId.get("provlist")!.children[3]).onclick!();
  assertEquals(calls, [], "nothing is sent for an entry with no model");
  assertStringIncludes(rig.byId.get("provmsg")!.textContent, "no model is saved");
});

/** The protocol button for one presentation name, as a person presses it. */
function pressProtocol(rig: ReturnType<typeof providerDom>, choice: string): void {
  const btn = rig.byId.get("provprotocols")!.children.find((k) =>
    k.getAttribute("data-protocol") === choice
  );
  assert(btn !== undefined && btn.onclick !== undefined, "no button for " + choice);
  btn.onclick();
}

/** Type into a field the way a browser does: the value, then the event the panel listens for. */
function typeInto(rig: ReturnType<typeof providerDom>, id: string, value: string): void {
  const el = rig.byId.get(id)!;
  el.value = value;
  el.oninput?.();
}

/** THE KEY ROW'S `add new…`: the picker on that last option, the name typed into its box
 *  and - when one is given - the key itself into the value box, which is the one thing a page may now send. */
function pickNewKey(rig: ReturnType<typeof providerDom>, name: string, value?: string): void {
  const sel = rig.byId.get("provenv")!;
  sel.value = "__new__";
  sel.onchange?.();
  const box = rig.byId.get("provkeyname")!;
  box.value = name;
  box.oninput?.();
  if (value !== undefined) rig.byId.get("provkeyvalue")!.value = value;
}

/** PICK ONE OF THE NAMES THE PII LIST HOLDS, as the select does: the option, then its change event. */
function pickExistingKey(
  rig: ReturnType<typeof providerDom>,
  name: string,
  value?: string,
): void {
  const sel = rig.byId.get("provenv")!;
  sel.value = name;
  sel.onchange?.();
  if (value !== undefined) rig.byId.get("provkeyvalue")!.value = value;
}

/** A row's whole text, walked by hand: this rig's elements hold their OWN text and not their children's. */
function rowText(el: El): string {
  return el.children.map(rowText).join(" ") + " " + el.textContent;
}

/** A row's PICK - the button that makes it the running one. One level down since item 21 (2026-11-26): the row is
 * a stack of .rowcontent and .blockacts, so the pick is inside the first one rather than the row's own first child. */
function rowPick(el: El): El {
  for (const c of el.children) {
    // THE ROW'S ONE PRESS IS ITS LINK (2026-12-01): the model row is the product row now, so the entry is picked by
    // pressing the `.ws` anchor the title and the id both live in.
    if (c.className.split(" ").includes("blockmain")) return c;
    const deeper = rowPick(c);
    if (deeper) return deeper;
  }
  return el;
}

/** The button carrying one label, anywhere under an element - a row's own verbs are nested two deep. */
function findButton(el: El, label: string): El | undefined {
  for (const c of el.children) {
    if (c.tag === "button" && c.textContent === label) return c;
    const deeper = findButton(c, label);
    if (deeper) return deeper;
  }
  return undefined;
}

Deno.test("provider api: the state carries the five PROTOCOLS, and each protocol's own endpoint and variable", async () => {
  // **THE PROTOCOL IS THE WHOLE VOCABULARY** (Xiaohu, 2026-10-05: "preset can be removed entirely, preset is only
  // the base url"). There is no table of named services any more: every button the form draws is a protocol
  // factory.ts dispatches on, and the only thing that travels beside them is what a protocol OWNS - the endpoint
  // its adapter calls and the variable it reads a key from. Both are the adapter's own numbers, and this test
  // pins them so the form cannot drift from the code that runs the session.
  await withServer(async (c) => {
    const state = (await c.req("/apis/provider")).json as {
      protocols: string[];
      protocolDefaults: Record<string, { baseUrl?: string; keyEntry?: string }>;
      services: Record<string, { label: string; baseUrl: string; keyEntry: string }[]>;
    };
    assertEquals(
      state.protocols,
      [...PROVIDER_OFFERED_PROTOCOLS],
      "the protocols a MENU may offer, in the order the form draws them",
    );
    // ONE ENTRY PER PROTOCOL the file ACCEPTS, and NOT only the offered ones: the form reads this for the protocol a
    // saved entry carries, so an entry in an excluded protocol still gets its endpoint and variable as
    // placeholders while it is edited. A protocol with nothing to say is an EMPTY OBJECT rather than a missing
    // key, so 'this protocol has no endpoint' is stated rather than left to be inferred.
    assertEquals(Object.keys(state.protocolDefaults), [...PROVIDER_PROTOCOLS]);
    assertEquals(
      "siliconflow" in state.protocolDefaults,
      false,
      "the PROTOCOL is GONE, not merely unoffered: a service is not a protocol (2026-10-05)",
    );
    assertEquals(state.protocolDefaults.anthropic, {
      baseUrl: "https://api.anthropic.com",
      keyEntry: "ANTHROPIC_API_KEY",
    });
    // **THE STANDARD NAME, and NO endpoint**: the adapter reads 'OPENAI_API_KEY' -
    // the same variable the zero-config path reads - because the person now names the endpoint in the same
    // form the key goes with. The protocol still owns no default URL, so factory.ts refuses a spec without
    // one; what the form shows for it is a SERVICE's endpoint (below), which is a suggestion and not a value.
    assertEquals(state.protocolDefaults.openai, { keyEntry: "OPENAI_API_KEY" });
    assertEquals(state.protocolDefaults.bedrock, {}, "the region and the credential chain decide");
    assertEquals(
      state.protocolDefaults.scripted,
      {},
      "a script you write: the model field is its path",
    );
    // **AND THE SERVICES TRAVEL WITH THE STATE**: the suggestions under the baseUrl
    // box, projected from the ONE table ('config.ts' 'PROTOCOL_SERVICES'). A row is a label, an endpoint and
    // the NAME of the key variable that goes with it - and the table is KEYED BY PROTOCOL, which is what
    // makes a vendor unable to become one.
    assertEquals(
      state.services.openai.map((s) => s.label),
      ["OpenAI", "SiliconFlow", "DeepSeek", "Groq", "OpenRouter"],
      "the openai protocol's services, its own first so a placeholder has something to say",
    );
    assertEquals(state.services.openai[1], {
      label: "SiliconFlow",
      baseUrl: "https://api.siliconflow.com/v1",
      keyEntry: "SILICONFLOW_API_KEY",
    });
    assertEquals(state.services.anthropic.length, 1, "the Messages API is rehosted by nobody here");
    assertEquals(
      state.services.bedrock,
      [],
      "a protocol with no endpoint of its own suggests nothing",
    );
    assertEquals(state.services.scripted, []);
    // AND THE PRESET VOCABULARY IS GONE, not merely unused: nothing answers to 'customized' any more, and the
    // field the page reads is protocolDefaults.
    assertEquals("presets" in state, false);
    assertEquals("customized" in state.protocolDefaults, false);
  });
});

Deno.test("panel: a PROTOCOL press CLEARS the untouched fields and WRITES NOTHING — and the key value is never moved", () => {
  // Xiaohu, 2026-10-04: '在该页面选anthropic，下面的选项默认值还是siliconflow'. Pressing a protocol used to carry
  // another provider's endpoint and variable into the boxes, and Save wrote an anthropic entry carrying a
  // SiliconFlow URL. A protocol now writes NO value at all: it CLEARS what nobody typed and NAMES its own endpoint
  // and variable as placeholders, so a default is never mistaken for something the person chose.
  const rig = providerDom();
  const panel = runPanel(
    rig,
    () => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) }),
  );
  panel.drawProvider({
    ...CONFIGURED_STATE,
    entry: {
      name: "local",
      protocol: "openai",
      model: "deepseek-ai/DeepSeek-V3",
      baseUrl: "https://api.siliconflow.com/v1",
      keyEntry: "SILICONFLOW_API_KEY",
    },
  });
  const value = (id: string): string => rig.byId.get(id)!.value;
  const placeholder = (id: string): string => rig.byId.get(id)!.placeholder ?? "";

  // THE FORM AS IT WAS FILLED FROM: the entry's own endpoint and variable, and the protocol's own ALSO stated as a
  // placeholder, which is where a default belongs - never as a value the person did not type.
  assertEquals(value("provmodel"), "deepseek-ai/DeepSeek-V3");
  assertEquals(value("provurl"), "https://api.siliconflow.com/v1");
  assertEquals(
    placeholder("provurl"),
    "https://api.openai.com/v1",
    "the hint is the FIRST service of the protocol, which for openai is OpenAI itself",
  );
  assertEquals(
    placeholder("provkeyname"),
    "the name ~/.loom/pii.json stores this key under, e.g. OPENAI_API_KEY",
    "the named pii entry is the PROTOCOL's own hint, while the row holds the entry's - two different things",
  );
  assertEquals(
    value("provenv"),
    "SILICONFLOW_API_KEY",
    "the row points at the pii name the ENTRY names, which this machine's list holds",
  );

  // ANTHROPIC: every field nobody has typed in is CLEARED, and the protocol's own numbers are the hints.
  pressProtocol(rig, "anthropic");
  assertEquals(
    value("provmodel"),
    "",
    "a SiliconFlow model id means nothing to anthropic: cleared",
  );
  assertEquals(
    value("provurl"),
    "",
    "empty means 'this protocol's default', and the placeholder NAMES it",
  );
  assertEquals(placeholder("provurl"), "https://api.anthropic.com");
  // **THE KEY ROW POINTS AT THE PROTOCOL'S DEFAULT NAME**: a name this machine has is
  // selected in the picker, and one it does NOT have is 'add new…' with the name box filled in - a default is
  // NAMED, which is the rule the whole form follows.
  assertEquals(value("provenv"), "__new__", "a name the list does not hold is the add-new option");
  assertEquals(
    value("provkeyname"),
    "ANTHROPIC_API_KEY",
    "and the name box is filled with the protocol's own - the name anthropic actually reads",
  );
  assertEquals(
    placeholder("provkeyname"),
    "the name ~/.loom/pii.json stores this key under, e.g. ANTHROPIC_API_KEY",
    "the protocol's own is also the hint",
  );

  // OPENAI AND BEDROCK, whose adapters have no default endpoint and (for bedrock) no variable at all.
  pressProtocol(rig, "openai");
  assertEquals(value("provkeyname"), "OPENAI_API_KEY", "still the protocol default, now openai's");
  assertEquals(placeholder("provurl"), "https://api.openai.com/v1");
  pressProtocol(rig, "bedrock");
  assertEquals(value("provkeyname"), "", "bedrock reads no key, so the name box is emptied for it");
  assert(placeholder("provkeyname").includes("bedrock"), placeholder("provkeyname"));
  assert(placeholder("provurl").includes("region"), placeholder("provurl"));

  // AND THE PROTOCOL THAT RUNS A SCRIPT SAYS SO, in place of the endpoint and variable it has none of. It is
  // drawn from an ENTRY that HOLDS it: `scripted` is deliberately not a protocol the server offers, so the page
  // appends it for the entry being edited - which is the only way a person meets that button at all.
  panel.drawProvider({
    ...CONFIGURED_STATE,
    entry: { name: "local", protocol: "scripted", model: "/tmp/replay.json" },
  });
  pressProtocol(rig, "scripted");
  assertEquals(
    placeholder("provurl"),
    "not used: this protocol runs a script",
    "the script protocol says what it does not use",
  );
  assertEquals(placeholder("provkeyname"), "not used: this protocol reads no key");

  // WHAT THE PERSON TYPED IS THEIRS, in both directions.
  typeInto(rig, "provurl", "https://my-box.lan/v1");
  typeInto(rig, "provmodel", "qwen3");
  pressProtocol(rig, "anthropic");
  assertEquals(
    value("provurl"),
    "https://my-box.lan/v1",
    "a typed endpoint survives the protocol change",
  );
  assertEquals(value("provmodel"), "qwen3", "and so does a typed model id");
  // THE UNTOUCHED ONE STILL FOLLOWS, so this is a rule about TOUCH and not about freezing the form - and what
  // 'follows' means now is the HINT: the box is emptied and the protocol's own variable is what it names.
  assertEquals(
    value("provkeyname"),
    "ANTHROPIC_API_KEY",
    "the name nobody typed follows the protocol: it is the protocol's own",
  );
  // **AND THE NAME IS THE HALF A PRESS MUST NOT WIPE** (2026-10-05): this is where the rule "a secret
  // somebody pasted is not the protocol button's to wipe" used to live, in the box that held the pasted VALUE.
  // There is no value on this form any more, and the rule now protects the pii NAME somebody chose - which is
  // the only thing a save writes about a key, so wiping it would silently point the entry at another name.
  typeInto(rig, "provkeyname", "MY_OWN_KEY_VAR");
  pressProtocol(rig, "openai");
  assertEquals(
    value("provkeyname"),
    "MY_OWN_KEY_VAR",
    "a pii NAME somebody typed survives a protocol press",
  );
  assertEquals(placeholder("provkeyname").includes("OPENAI_API_KEY"), true);

  // AND PRESSING THE PROTOCOL THAT IS ALREADY ON CHANGES NOTHING, not even an untouched field: its defaults are in
  // force already, and a press under somebody's finger must not wipe the box they were filling in.
  pressProtocol(rig, "anthropic");
  assertEquals(value("provmodel"), "qwen3", "the protocol that is already on is a no-op");
});

Deno.test("panel + api: a PROTOCOL SWITCH then Save writes no endpoint or variable from the previous protocol", async () => {
  // THE MISMATCH THAT SAVES SOMETHING NOBODY MEANT: an anthropic entry carrying a SiliconFlow endpoint and
  // a SiliconFlow variable name. The page's own POST is built here and then handed to a REAL loombot, so what
  // is asserted is the FILE - the thing that outlives the tab.
  //
  // AND THIS SAVE IS AN EDIT - the page is drawn from a machine whose entry 'local' already exists, so the form
  // is ADDRESSED to it - which is why it must NOT move the default. The entry changes protocol
  // here; what a new session runs on does not change with it.
  await withServer(async (c) => {
    // A service-speaking entry, written the way the page writes one: protocol `openai` at its own endpoint.
    const first = await c.req("/apis/provider", {
      name: "local",
      protocol: "openai",
      model: "deepseek-ai/DeepSeek-V3",
      baseUrl: "https://api.siliconflow.com/v1",
      keyEntry: "SILICONFLOW_API_KEY",
      setDefault: true,
    });
    assertEquals(first.status, 200, first.body);
    const state = (await c.req("/apis/provider")).json as unknown;

    // THE FORM, drawn from that state: the person presses 'anthropic' and types a model for it.
    const rig = providerDom();
    const calls: { url: string; method?: string; body?: string }[] = [];
    const panel = runPanel(rig, (url, init) => {
      calls.push({ url, method: init?.method, body: init?.body });
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            ok: true,
            status: "verified",
            said: "ACK",
            spec: "local:claude-sonnet-4-5",
          }),
      });
    });
    panel.drawProvider(state);
    // THE VARIABLE NAME IS THE ONE KEY CONTROL THERE IS: there is no radio to disable it from, and the box is
    // filled from the entry the state carries.
    assertEquals(
      rig.byId.get("provenv")!.disabled === true,
      false,
      "the keyEntry box is never disabled: it is the only way to name a variable",
    );
    pressProtocol(rig, "anthropic");
    // THE KEY ROW FOLLOWS THE PROTOCOL THAT WAS PRESSED: the picker is on 'add new…' (no name of the old
    // protocol is left standing) and the name box carries the NEW protocol's default name - a default NAMED,
    // and a row nobody has touched, so the save sends no keyEntry at all (asserted below).
    assertEquals(
      rig.byId.get("provenv")!.value,
      "__new__",
      "the old protocol's name is not carried over",
    );
    assertEquals(
      rig.byId.get("provkeyname")!.value,
      "ANTHROPIC_API_KEY",
      "and the new protocol's own default is what the name box names",
    );
    assertEquals(rig.byId.get("provurl")!.value, "", "and the endpoint with it");
    typeInto(rig, "provmodel", "claude-sonnet-4-5");
    await panel.provSave();
    await until("the save to land", () => calls.length >= 1, () => JSON.stringify(calls), {
      timeoutMs: 5000,
    });

    // WHAT THE PAGE SENT: the new protocol, and NOT one field of the old one - nor an endpoint and a variable of
    // the new one, because the protocol button writes no value and an empty box is not written.
    const body = JSON.parse(calls[0].body!) as Record<string, unknown>;
    assertEquals(body.protocol, "anthropic");
    assertEquals(body.model, "claude-sonnet-4-5");
    assertEquals(body.baseUrl, "", "no SiliconFlow endpoint on an anthropic entry");
    assertEquals(
      body.keyEntry,
      "",
      "and no variable: anthropic's own is a placeholder, not a value",
    );
    assertEquals(body.setDefault, false, "an EDIT says the running model must not move");

    // AND THE FILE, read back: no leftover endpoint, no leftover variable name, no leftover model.
    const sent = await c.req("/apis/provider", body);
    assertEquals(sent.status, 200, sent.body);
    const file = readConfig({ home: c.home });
    assertEquals(
      file.providers.local,
      {
        protocol: "anthropic",
        model: "claude-sonnet-4-5",
      },
      "an empty field CLEARS: neither one is on the entry, and the protocol's own two are used instead",
    );
    assertEquals(
      file.default,
      "local",
      "so the running entry is still the one it was: an EDIT leaves the file's default alone, and it is the bare name",
    );
    assert(
      !JSON.stringify(file).includes("SILICONFLOW"),
      "nothing of the previous protocol survives: " + JSON.stringify(file),
    );
  });
});

Deno.test("provider api: choosing a SAVED provider and saving MOVES the default, and the next session runs on it", async () => {
  // THE REPORT THIS EXISTS FOR (Xiaohu, 2026-10-04: '还是不能选择已经配置的模型'). A pick used to fill the form
  // and nothing else, so the default - the model a session actually ran on - never moved. What makes the
  // pick possible at all is that each entry REMEMBERS its own model: a file has one default, so without
  // that the second provider could only ever come back as 'no model saved'.
  const a = await script("a.json", [{ final: "A-ONE" }]);
  const b = await script("b.json", [{ final: "B-ONE" }]);
  await withServer(async (c) => {
    writeConfig({
      default: "one:" + a,
      providers: {
        one: { protocol: "scripted", model: a },
        two: { protocol: "scripted", model: b },
      },
    }, { home: c.home });
    const before = (await c.req("/apis/provider")).json as {
      saved: { name: string; model: string }[];
      running: { spec: string; source: string };
    };
    assertEquals(before.running.spec, "one:" + a, "one is what runs now");
    // THE LIST IS WHERE THE CHOICE COMES FROM, so BOTH models have to be known - this is the half that was
    // missing, and without it the form's model box comes back empty and the save refuses for a field nobody
    // can fill in.
    assertEquals(before.saved.map((s) => [s.name, s.model]), [["one", a], ["two", b]]);

    // WHAT THE PAGE SENDS after picking `two` and pressing Save.
    const picked = await c.req("/apis/provider", {
      name: "two",
      protocol: "scripted",
      model: b,
      baseUrl: "",
      keyEntry: "",
      setDefault: true,
    });
    assertEquals(picked.status, 200, picked.body);
    const after = (await c.req("/apis/provider")).json as {
      running: { spec: string };
    };
    // AND NO source: where the spec came from is not a question a loombot can be in two minds about any more
    // (there is no --provider to beat the file), so the state does not carry one.
    assertEquals(after.running, { spec: "two:" + b });
    assertEquals(
      readConfig({ home: c.home }).default,
      "two",
      "and the file names it - the BARE NAME, with the model living on the entry",
    );

    // AND A SESSION CREATED NOW RUNS ON IT - asserted in BEHAVIOUR rather than in a label: its greeting
    // names the spec that was picked.
    const sess = c.reg.create();
    if (!sess.ok) throw new Error(sess.reason);
    await c.reg.open(sess.sess.id);
    assertStringIncludes(replies(c, sess.sess.id), "two:" + b);
  });
});

Deno.test("panel: the key row is a PICKER OVER THE PII LIST, one line under it, and a save sends what it picked", async () => {
  // **THE ROW IS A SELECT OF PII NAMES NOW** (a value is
  // not in the config stands): the config holds the NAME a key is stored under in ~/.loom/pii.json, the
  // options are the pii NAMES (bare - no value, no shape), and the last option is 'add new…' - the name
  // box (prefilled with the protocol's default) and the value box. There is still no box for a pasted key
  // outside that one path, and still nothing on this page that can hold a secret in the config.
  const rig = providerDom();
  const calls: { url: string; body?: string }[] = [];
  const panel = runPanel(rig, (url, init) => {
    calls.push({ url, body: init?.body });
    return Promise.resolve({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ ok: true, status: "verified", said: "ACK" }),
    });
  });
  const line = () => rig.byId.get("provkeystate")!.textContent;
  const select = rig.byId.get("provenv")!;
  const nameBox = rig.byId.get("provkeyname")!;
  assert(
    rig.byId.get("provkey") === undefined && rig.byId.get("provpastemode") === undefined,
    "a field for a key VALUE is still in the rig: the page must have none",
  );

  // THE STATE AS THE SERVER SENDS IT: the entry names SILICONFLOW_API_KEY, this machine's list holds it, and
  // the eager has a shape.
  panel.drawProvider(CONFIGURED_STATE);
  // THE OPTIONS: the pii NAMES, bare, and the last one is 'add new…'.
  const options = select.children.map((o) => ({ value: o.value, label: o.textContent }));
  assertEquals(options, [
    { value: "SILICONFLOW_API_KEY", label: "SILICONFLOW_API_KEY" },
    { value: "__new__", label: "add new…" },
  ]);
  assertEquals(select.value, "SILICONFLOW_API_KEY", "the entry's own pii name is selected");
  assertEquals(nameBox.hidden, true, "the name box belongs to 'add new…' and nothing else");
  assertStringIncludes(line(), "pii");
  assertStringIncludes(line(), "SILICONFLOW_API_KEY");
  assert(!line().includes("sk-"), "the line lists the value's shape: " + line());
  assert(
    !/secret|start loombot with|environment/i.test(line()),
    "the line still talks about a shell or a value: " + line(),
  );

  // A NAME THE LIST HAS NO VALUE FOR: the old sentence named a variable to start loombot with; the new one
  // says the name has no value in ~/.loom/pii.json yet and that the box below is where one goes.
  panel.drawProvider({
    ...CONFIGURED_STATE,
    key: { set: false, source: "none", entry: "SILICONFLOW_API_KEY", where: "not set" },
    pii: [],
  });
  assertEquals(select.value, "__new__", "a name the list does not hold is 'add new…'");
  assertEquals(nameBox.value, "SILICONFLOW_API_KEY", "with the entry's name filled in");
  assertEquals(nameBox.hidden, false, "and its box shown");
  assertStringIncludes(line(), "has no value in ~/.loom/pii.json yet");

  // **'add new…' IS THE ONE WAY A KEY VALUE IS TYPED**: the name box is prefilled with the protocol's own
  // default, the value box is where the key itself goes, and a save sends BOTH - the route writes the pii
  // list first and the config after.
  panel.drawProvider({
    ...CONFIGURED_STATE,
    entry: { name: "local", protocol: "openai", model: "m", baseUrl: "https://api.openai.com/v1" },
    key: { set: false, source: "none", entry: "OPENAI_API_KEY", where: "not set" },
    pii: [],
  });
  assertEquals(select.value, "__new__");
  assertEquals(nameBox.value, "OPENAI_API_KEY", "the protocol's default name, filled in");
  pickNewKey(rig, "OPENAI_API_KEY", "sk-typed-once-0123456789");
  assertStringIncludes(line(), "has no value in ~/.loom/pii.json yet");
  await panel.provSave();
  await until("the save to land", () => calls.length >= 1, () => JSON.stringify(calls), {
    timeoutMs: 5000,
  });
  assertEquals(
    calls.map((x) => x.url),
    ["/apis/provider"],
    "one save, and no key write of its own",
  );
  const body = JSON.parse(calls[0].body!) as { keyEntry?: string; keyValue?: string };
  assertEquals(body.keyEntry, "OPENAI_API_KEY", "the pii NAME the key is stored under");
  assertEquals(body.keyValue, "sk-typed-once-0123456789", "and the value, when one was typed");

  // AN EXISTING NAME WITH AN EMPTY VALUE BOX TYPED IN: the save sends the NAME and NO value - the route reads
  // an absent value as 'keep the stored one', which is what an empty box has to mean.
  calls.length = 0;
  panel.drawProvider(CONFIGURED_STATE);
  pickExistingKey(rig, "SILICONFLOW_API_KEY");
  rig.byId.get("provmodel")!.value = "m";
  await panel.provSave();
  await until("the second save to land", () => calls.length >= 1, () => JSON.stringify(calls), {
    timeoutMs: 5000,
  });
  const second = JSON.parse(calls[0].body!) as { keyEntry?: string; keyValue?: string };
  assertEquals(second.keyEntry, "SILICONFLOW_API_KEY");
  assertEquals("keyValue" in second, false, "an empty value box sends no value at all");
});

Deno.test("panel + api: TWO configurations COEXIST — the file holds two entries and the list shows both", async () => {
  // **THE REPORT, AND THE REAL BUG BEHIND IT** (Xiaohu, 2026-10-05: "现在我添加了两个配置，我没办法选择。是不是没有保存
  // 多个配置？"). He was right: only one was saved. The name a save addresses used to be DERIVED - the entry the
  // file's default already names - so his SECOND save was addressed to the FIRST entry and overwrote it, which
  // is why his screenshot shows ONE entry called siliconflow holding an anthropic model. The form now carries a
  // NAME, filled from the model ID, so two model ids are two entries and the others are left alone.
  //
  // THE PAGE'S OWN POSTS ARE HANDED TO A REAL loombot and the FILE is read back: what is asserted is what
  // outlives the tab. The protocol pressed is 'openai' - "a server you name" - pointed at loombot's own port:
  // it builds a spec with no key whose live call is refused - the subject here is the NAME, not an adapter.
  await withServer(async (c) => {
    // THE ENDPOINT THE TEST NAMES, and it is loombot's OWN port rather than a dead one: the adapter's POST comes
    // back refused in about 300ms (see the note on the constant below), where an unanswerable address costs its
    // 20s timeout. The save still succeeds - 'saved, not verified' is the honest answer.
    const endpoint = "http://" + c.base + "/v1";
    const wire = (url: string, init?: { method?: string; body?: string }) => {
      const payload = init?.body === undefined ? undefined : JSON.parse(init.body);
      return c.req(url, payload).then((r) => ({
        ok: r.status >= 200 && r.status < 300,
        status: r.status,
        json: () => Promise.resolve(r.json),
      }));
    };
    const rig = providerDom();
    // THE PAGE'S OWN ADDRESS, because the card is the page's (2026-11-27): a form only comes up over
    // #settingspage, and every press here is a press on that page.
    const panel = runPanel(rig, wire, { at: rigAt("/settings") });
    // THE SHEET AS THE SERVER SERVES IT WITH NOTHING CONFIGURED: the form, and nothing to list.
    panel.drawProvider((await c.req("/apis/provider")).json);
    assertEquals(
      rig.byId.get("provlist")!.children.length,
      0,
      "there is nothing to list yet",
    );
    assertEquals(rig.byId.get("provform")!.hidden, false, "so the form is what is up");

    // ONE: the model id, and the name that follows it.
    pressProtocol(rig, "openai");
    typeInto(rig, "provmodel", "model-one");
    assertEquals(rig.byId.get("provname")!.value, "model-one", "the name follows the model id");
    // THE ENDPOINT IS TYPED because the openai protocol is 'a server you name': it has no default URL of
    // its own, and the form refuses a save without one (its own test is above).
    typeInto(rig, "provurl", endpoint);
    await panel.provSave();
    // THE FILE'S `default` IS THE BARE NAME (2026-10-05) - and `specOne` is what a session still RESOLVES to,
    // which the greeting below asserts, so the two spellings are the same run.
    const specOne = "model-one";
    assertEquals(readConfig({ home: c.home }).default, specOne, "one entry, and it runs");
    assertEquals(
      readConfig({ home: c.home }).providers["model-one"],
      { protocol: "openai", model: "model-one", baseUrl: endpoint },
      "the openai protocol, with the endpoint in the entry",
    );

    // AND A SAVE CLOSES THE FORM AND RETURNS TO THE LIST, with the saved entry in it.
    assertEquals(rig.byId.get("provform")!.hidden, true, "the form is closed");
    assertEquals(
      rig.byId.get("provlist")!.children.length,
      1,
      "and the list has the saved entry",
    );

    // TWO: 'add model' opens a NEW form, empty, and its name follows the NEW model id.
    rig.byId.get("provadd")!.onclick!();
    assertEquals(rig.byId.get("provform")!.hidden, false, "the form is back");
    assertEquals(rig.byId.get("provmodel")!.value, "", "empty, because this is a new entry");
    assertEquals(
      rig.byId.get("provname")!.value,
      "",
      "addressed to a name that does not exist yet",
    );
    pressProtocol(rig, "openai");
    typeInto(rig, "provmodel", "model-two");
    assertEquals(rig.byId.get("provname")!.value, "model-two");
    typeInto(rig, "provurl", endpoint);
    await panel.provSave();

    // **THE FILE HOLDS TWO ENTRIES** - the thing he asked whether we had actually done.
    const file = readConfig({ home: c.home });
    assertEquals(Object.keys(file.providers).sort(), ["model-one", "model-two"]);
    assertEquals(file.providers["model-one"].model, "model-one", "the first one is untouched");
    assertEquals(file.providers["model-two"].model, "model-two");
    assertEquals(
      file.default,
      "model-two",
      "and the second save is what runs now",
    );

    // **AND THE LIST SHOWS BOTH**, with the default one marked - which is what makes choosing possible at all.
    const rows = rig.byId.get("provlist")!.children;
    assertEquals(rows.length, 2, "two rows, one per saved configuration");
    assertEquals(rows.map((r) => r.children[0].getAttribute("data-name")), [
      "model-one",
      "model-two",
    ]);
    assertEquals(
      rows[1].children[0].className,
      "block current modelrow current",
      "the save moved what runs, and the list says so",
    );
    assertEquals(rows[0].children[0].className, "block modelrow");
    // AND THE MARK MOVED WITHOUT A RELOAD: the save's own answer drew the list.
    assertStringIncludes(rowText(rig.byId.get("provlist")!.children[1]), "model-two");

    // AND THE OTHER ONE IS ONE PRESS AWAY: pressing a row's NAME writes the default, and a new session runs on it.
    rowPick(rows[0]).onclick!();
    await until(
      "the pick to land and be drawn",
      () =>
        readConfig({ home: c.home }).default === specOne &&
        rig.byId.get("provmsg")!.textContent.includes("new sessions run on model-one"),
      () =>
        rig.byId.get("provmsg")!.textContent + " | default " +
        (readConfig({ home: c.home }).default ?? "no default"),
      { timeoutMs: 5000 },
    );
    assertEquals(
      rig.byId.get("provlist")!.children[1].children[0].className,
      "block modelrow",
      "the mark left model-two",
    );
    assertEquals(
      rig.byId.get("provlist")!.children[0].children[0].className,
      "block current modelrow current",
    );
    assertStringIncludes(rowText(rig.byId.get("provlist")!.children[0]), "model-one");
  });
});

Deno.test("panel + api: a PROTOCOL that OWNS an endpoint and a variable names both — and writes neither", async () => {
  // **WHAT A PROTOCOL CONTRIBUTES, DRIVEN THROUGH THE PAGE** (2026-10-05). `anthropic` is the one protocol left that
  // OWNS an endpoint: its adapter always calls ANTHROPIC_URL and reads ANTHROPIC_API_KEY. Pressing the button
  // NAMES those two as the HINTS — the endpoint an empty box means, and the variable its adapter reads — and
  // writes NEITHER into the entry, so the file holds the protocol and the model and nothing that belongs to the
  // protocol. (The paragraph here used to sit on a `siliconflow` PROTOCOL; that protocol was deleted the same day, because
  // a service with a URL of its own is this same story told with the URL IN THE ENTRY.)
  await withServer(async (c) => {
    const rig = providerDom();
    const calls: { url: string; method?: string; body?: string }[] = [];
    const panel = runPanel(rig, (url, init) => {
      calls.push({ url, method: init?.method, body: init?.body });
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ ok: true, status: "verified", said: "ACK" }),
      });
    });
    panel.drawProvider((await c.req("/apis/provider")).json);

    // PRESSING IT NAMES THE TWO THINGS THE PROTOCOL OWNS, and writes neither: the endpoint an empty box means, and
    // the variable its adapter reads a key from.
    pressProtocol(rig, "anthropic");
    assertEquals(panel.provProtocol(), "anthropic", "the button is the PROTOCOL itself");
    assertEquals(rig.byId.get("provurl")!.value, "", "nothing is written for the endpoint");
    assertEquals(rig.byId.get("provurl")!.placeholder, "https://api.anthropic.com");
    // THE KEY ROW: the picker is on 'add new…', the NAME BOX holds the protocol's own default name (a default
    // named, and the row is untouched - so the save below sends no keyEntry), and the protocol's name is the hint.
    assertEquals(rig.byId.get("provenv")!.value, "__new__", "and no name is SELECTED for the key");
    assertEquals(rig.byId.get("provkeyname")!.value, "ANTHROPIC_API_KEY");
    assertStringIncludes(rig.byId.get("provkeyname")!.placeholder ?? "", "ANTHROPIC_API_KEY");
    typeInto(rig, "provmodel", "claude-sonnet-4-5");
    await panel.provSave();
    await until("the save to land", () => calls.length >= 1, () => JSON.stringify(calls), {
      timeoutMs: 5000,
    });
    const body = JSON.parse(calls[0].body!) as Record<string, unknown>;
    assertEquals(body.protocol, "anthropic", "what is pressed is what is written: one vocabulary");
    assertEquals(body.baseUrl, "", "the endpoint is the PROTOCOL's, so the request carries none");
    assertEquals(body.keyEntry, "", "and the variable is the protocol's too");
    assertEquals(
      body.name,
      "claude-sonnet-4-5",
      "and the name is the model id it was filled from",
    );

    // AND THE FILE: ONE entry, carrying neither the endpoint nor the variable - the protocol already means both.
    const sent = await c.req("/apis/provider", body);
    assertEquals(sent.status, 200, sent.body);
    const file = readConfig({ home: c.home });
    assertEquals(file.providers["claude-sonnet-4-5"], {
      protocol: "anthropic",
      model: "claude-sonnet-4-5",
    }, "nothing of the protocol's own two is copied into the entry");
    assertEquals(
      file.default,
      "claude-sonnet-4-5",
      "the bare NAME: the model lives on the entry and the endpoint in the protocol",
    );

    // **AND THE BUTTON THAT WROTE IT IS THE ONE MARKED WHEN IT COMES BACK**: the entry's own protocol is a fact the
    // form reads out of the file, so a round trip through a save cannot change what is chosen.
    panel.drawProvider((await c.req("/apis/provider")).json);
    const on = () =>
      rig.byId.get("provprotocols")!.children.filter((k) => k.className.includes("on")).map((k) =>
        k.textContent
      );
    assertEquals(on(), ["anthropic"]);
    assertEquals(panel.provProtocol(), "anthropic");
  });
});

Deno.test("panel: an entry's OWN protocol is the one marked and the one a save writes back", async () => {
  // **THE ENTRY'S OWN PROTOCOL IS A FACT** (2026-10-05): what is in the file is what the form shows and what a
  // save writes, so an entry is never quietly converted on the way through - it LOADS (the entry's own values
  // are in the boxes), it SHOWS (its own protocol's button is the one marked) and it SAVES (that same protocol).
  //
  // THE PROTOCOL HERE IS 'scripted', on purpose: it is the ONE protocol a file may hold that no button is drawn for,
  // so the page has to ADD it to the menu to show what the entry is - which is the whole of what this pins. Any
  // offered protocol would be marked whether the page read the entry or not.
  const rig = providerDom();
  const calls: { url: string; body?: string }[] = [];
  const panel = runPanel(rig, (url, init) => {
    calls.push({ url, body: init?.body });
    return Promise.resolve({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ ok: true, status: "verified", said: "ACK" }),
    });
  });
  panel.drawProvider({
    ...CONFIGURED_STATE,
    saved: [{ name: "local", protocol: "scripted", model: "/tmp/replay.json" }],
    entry: { name: "local", protocol: "scripted", model: "/tmp/replay.json" },
    label: "/tmp/replay.json",
  });
  const on = () =>
    rig.byId.get("provprotocols")!.children.filter((k) => k.className.includes("on")).map((k) =>
      k.textContent
    );
  assertEquals(
    on(),
    ["scripted"],
    "the PROTOCOL the entry holds is the one marked, offered or not",
  );
  assertEquals(
    panel.provProtocol(),
    "scripted",
    "and the PROTOCOL is the entry's own, which is what the file holds",
  );
  assertEquals(rig.byId.get("provname")!.value, "local");
  assertEquals(rig.byId.get("provmodel")!.value, "/tmp/replay.json");

  await panel.provSave();
  await until("the save to land", () => calls.length >= 1, () => JSON.stringify(calls), {
    timeoutMs: 5000,
  });
  const body = JSON.parse(calls[0].body!) as Record<string, unknown>;
  assertEquals(body.protocol, "scripted", "a save writes back what it read");
  // AND NOTHING ELSE MOVED: the endpoint this entry never had stays absent, rather than being filled in with
  // the protocol's own URL on the way through.
  assertEquals(body.baseUrl, "");
});

Deno.test("panel + api: delete removes ONE entry and leaves the others, and takes the default with it", async () => {
  // **THE FOUR THINGS A DELETE HAS TO GET RIGHT**: it ASKS FIRST, it removes the entry,
  // it does NOT touch the others, and when what went was the model `config.default` names it clears that too -
  // so the panel falls back to 'no model' instead of naming something that is not there. Driven through the
  // ROW's own button against a real loombot, so the FILE is what is asserted.
  const a = await script("delete-a.json", [{ final: "A-ONE" }]);
  const b = await script("delete-b.json", [{ final: "B-ONE" }]);
  await withServer(async (c) => {
    writeConfig({
      default: "one:" + a,
      providers: {
        one: { protocol: "scripted", model: a },
        two: { protocol: "scripted", model: b },
      },
    }, { home: c.home });
    const paths: string[] = [];
    const wire = (url: string, init?: { method?: string; body?: string }) => {
      paths.push(url);
      const payload = init?.body === undefined ? undefined : JSON.parse(init.body);
      return c.req(url, payload).then((r) => ({
        ok: r.status >= 200 && r.status < 300,
        status: r.status,
        json: () => Promise.resolve(r.json),
      }));
    };
    const rig = providerDom();
    // **IT ASKS FIRST, AND THE ASKING IS THE CARD** (2026-11-27): `confirm()` is gone, so the question is read
    // where a person reads it - the title and the sentence in the sheet - and the press that answers it is
    // `#sheetact`. 'It asks first, and a refusal does nothing' is still half of what this test is for.
    const panel = runPanel(rig, wire, { at: rigAt("/settings") });
    const loss = () => rig.byId.get("dialogloss")!.textContent;
    const answer = () => {
      card(rig).go!.onclick!();
    };
    panel.drawProvider((await c.req("/apis/provider")).json);
    assertEquals(rig.byId.get("provlist")!.children.length, 2);
    // THE ADDRESS'S OWN READS ARE NOT WHAT THIS TEST IS ABOUT: a settings address reads the model and the sensitive
    // list once when it arrives (asserted above), so they are let land and then forgotten - what is counted from here
    // is what a PRESS sends.
    await new Promise((r) => setTimeout(r, 50));
    paths.length = 0;

    // **A REFUSED CONFIRMATION DOES NOTHING AT ALL** (Xiaohu, 2026-10-05: 'DELETE ASKS FIRST' - destructive, and
    // there is no undo). No request leaves this page, the file is untouched, and nothing is said about deleting.
    findButton(rig.byId.get("provlist")!.children[1], "delete")!.onclick!();
    await new Promise((r) => setTimeout(r, 25));
    assertEquals(card(rig).title!.textContent, "delete two", "one card, naming the row");
    assertStringIncludes(loss(), "two disappears from the list", "and it says what goes");
    assertEquals(paths, [], "asking sends NOTHING");
    // AND THE WAY OUT OF THE QUESTION SENDS NOTHING EITHER: cancel puts the card away and the file is as it was.
    card(rig).no!.onclick!();
    assertEquals(card(rig).shown, false, "cancel takes the question away");
    assertEquals(paths, [], "and still nothing has been sent");
    assertEquals(
      Object.keys(readConfig({ home: c.home }).providers).length,
      2,
      "the file is untouched",
    );
    assert(
      !rig.byId.get("provmsg")!.textContent.includes("deleting"),
      "and the sheet does not claim to have deleted anything",
    );

    // **NOT THE RUNNING ONE**: the entry goes, and the other entry AND the default are left exactly as they
    // were - a delete is not a reason to move somebody else's configuration.
    findButton(rig.byId.get("provlist")!.children[1], "delete")!.onclick!();
    answer();
    await until(
      "the first delete to land and be drawn",
      () => rig.byId.get("provmsg")!.textContent.includes("deleted two"),
      () => rig.byId.get("provmsg")!.textContent,
      { timeoutMs: 5000 },
    );
    const afterOne = readConfig({ home: c.home });
    assertEquals(
      Object.keys(afterOne.providers),
      ["one"],
      "one entry removed, the other untouched",
    );
    assertEquals(afterOne.providers.one.model, a, "and its model is the model it always had");
    assertEquals(
      afterOne.default,
      "one:" + a,
      "the default did not move: it never named what went",
    );
    assertEquals(rig.byId.get("provlist")!.children.length, 1);
    assertEquals(
      rig.byId.get("provlist")!.children[0].children[0].className,
      "block current modelrow current",
      "still the running one",
    );
    assertStringIncludes(
      rowText(rig.byId.get("provlist")!.children[0]),
      a,
      "the row that is left is the other entry's model",
    );

    // **AND THE RUNNING ONE**: the dialog says what that costs before it happens, and the default goes with the
    // entry, so the machine is honestly back to having no model.
    findButton(rig.byId.get("provlist")!.children[0], "delete")!.onclick!();
    assertStringIncludes(
      loss(),
      "no model until you add one",
      "the running one says what is lost",
    );
    answer();
    await until(
      "the second delete to land and be drawn",
      () => rig.byId.get("provmsg")!.textContent.includes("new sessions have no model now"),
      () => rig.byId.get("provmsg")!.textContent,
      { timeoutMs: 5000 },
    );
    // THE NOTICE IS THE CHANGE AND NOTHING ELSE (Xiaohu, 2026-10-06: the side panel is not the log). The
    // instruction belongs to the warning above, which is asserted in the same test, and the two halves must
    // not both say it: this fails if the after-the-fact line grows the warning back.
    assert(
      !rig.byId.get("provmsg")!.textContent.includes("add one"),
      "the notice does not repeat the warning instruction",
    );
    assertStringIncludes(rig.byId.get("provmsg")!.textContent, "deleted ");
    assertStringIncludes(
      rig.byId.get("provmsg")!.textContent,
      "new sessions have no model now",
      "and says the one consequence a person cannot see from the list",
    );
    const afterTwo = readConfig({ home: c.home });
    assertEquals(Object.keys(afterTwo.providers), [], "nothing is left");
    assertEquals(afterTwo.default, undefined, "and no default names an entry that is gone");
    assertEquals(rig.byId.get("provlist")!.children.length, 0);
    assertEquals(
      rig.byId.get("provlist")!.children.length,
      0,
      "the list goes back to holding nothing",
    );
    assertEquals(rig.byId.get("provempty")!.hidden, false, "and the empty state is legible again");
    assertEquals(
      rig.byId.get("provform")!.hidden,
      false,
      "with nothing to list, the form is what is up",
    );
  });
});

Deno.test("panel: the sensitive ROW edits and deletes IN THE CARD, and the page sends the op the server reads", async () => {
  // **A VALUE HAS AN `edit` NOW** (the owner, 2026-11-27): its name, or the value itself, in the same card every
  // other form on this page uses - and an EMPTY value box is a rename, which is why the page sends `value: ""`
  // rather than leaving the field out. This is the page's half; `loom/pii.ts`'s rules are the API test's.
  const rig = providerDom();
  const calls: { url: string; body?: string }[] = [];
  const rows = [{ name: "sin", placeholder: "[[masked sin]]", shapes: ["###-###-###"] }];
  const panel = runPanel(rig, (url, init) => {
    calls.push({ url, body: init?.body });
    const answer = url === "/apis/pii" ? { ok: true, rows } : CONFIGURED_STATE;
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(answer) });
  });
  panel.drawProvider(CONFIGURED_STATE);
  // THE LIST IS DRAWN BY A READ, and the read is the page's own (`piiRefresh`, on every open of the page).
  await rig.byId.get("piiaddgo")!.onclick!();
  await new Promise((resolve) => setTimeout(resolve, 25));
  // (A) ADD A VALUE THROUGH THE CARD.
  rig.byId.get("piiname")!.value = "sin";
  rig.byId.get("piivalue")!.value = "123456789";
  await card(rig).go!.onclick!();
  await new Promise((resolve) => setTimeout(resolve, 25));
  const add = calls.find((c) => c.url === "/apis/pii" && c.body?.includes('"add"'));
  assertEquals(
    add ? JSON.parse(add.body!).what : null,
    "add",
    "the save did not send an add: " + JSON.stringify(calls),
  );
  // THE ROW IS THE CONFIRMATION, and it carries its own edit and delete.
  const row = rig.byId.get("piilist")!.children[0].children[0];
  const edit = findButton(row, "edit");
  const del = findButton(row, "delete");
  assert(!!edit && !!del, "the value row has no edit and delete");
  // (B) EDIT: the name is filled from the row and the VALUE BOX IS EMPTY, because a saved value is never drawn
  // again - and an empty box is the rename.
  edit!.onclick!();
  assertEquals(
    rig.byId.get("piiname")!.value,
    "sin",
    "the editor is addressed to the row's own name",
  );
  assertEquals(rig.byId.get("piivalue")!.value, "", "the value box is empty: it has to be");
  assertEquals(
    rig.byId.get("piivalue")!.placeholder,
    "leave empty to keep the value",
    "an empty box in an EDIT means keep the saved value, so the box says so",
  );
  assertEquals(card(rig).title!.textContent, "edit sin");
  calls.length = 0;
  rig.byId.get("piiname")!.value = "sin_bc";
  await card(rig).go!.onclick!();
  await new Promise((resolve) => setTimeout(resolve, 25));
  const edited = calls.find((c) => c.url === "/apis/pii" && c.body?.includes('"edit"'));
  assertEquals(
    edited ? JSON.parse(edited.body!) : null,
    { what: "edit", name: "sin", to: "sin_bc", value: "", agent: false },
    "the rename is one request, and the empty box travels as an empty string",
  );
  // (C) DELETE: the card asks first, says what is lost, and only the press in it sends anything. THE ROW IS THE
  // ONE THE ANSWER DREW (the stub answers every POST with its own list), which is the page's rule: the answer is
  // the list, and the page never guesses what is left.
  const again = findButton(rig.byId.get("piilist")!.children[0].children[0], "delete");
  calls.length = 0;
  again!.onclick!();
  assertEquals(calls.filter((c) => c.url === "/apis/pii").length, 0, "asking sends NOTHING");
  assertEquals(card(rig).title!.textContent, "delete sin");
  assertStringIncludes(
    rig.byId.get("dialogloss")!.textContent,
    "not kept anywhere to restore from",
    "and the one sentence says what cannot be got back",
  );
  await card(rig).go!.onclick!();
  await new Promise((resolve) => setTimeout(resolve, 25));
  const removed = calls.find((c) => c.url === "/apis/pii" && c.body?.includes('"delete"'));
  assertEquals(
    removed ? JSON.parse(removed.body!) : null,
    { what: "delete", name: "sin" },
    "the press in the card is the delete",
  );
});

/**
 * **THE ROUTE THE KEYBOARD HAS INTO THE VALUE FORM, WHICH WAS LEFT CALLING A DELETED FUNCTION.**
 *
 * `68fc187` (the dialog unification) deleted the sheet's `sheetPress` and left the value form's `onsubmit` calling
 * it; `tests/page_script_names_test.ts` named the fault (`undefined name 'sheetPress'`) and nothing ever RAN the
 * path, which is why it shipped. Measured in Chrome against the served page (2026-11-25), the fault was not what a
 * person saw: a form with two fields that block implicit submission and no submit button of its own is never
 * submitted implicitly, so a real Enter fired NO submit event at all - silence, no save, no sentence, no console
 * line. The submit that DID reach the handler threw `ReferenceError: sheetPress is not defined` and sent nothing.
 *
 * WHAT IS PINNED HERE: the Enter and the submit are the CARD's one press (`dialogPress`, which is what the card's
 * own action control calls), that press sends what the server reads, a save closes the card, a refusal keeps it up
 * with the server's own sentence, a second press inside one flight sends nothing, an IME's Enter saves nothing, and
 * NEITHER route throws. On main the first of those assertions fails with `sheetPress is not defined`.
 */
Deno.test(
  "panel: the value form's Enter and its submit are the card's ONE press — a save, a refusal, and no throw",
  async () => {
    const rig = providerDom();
    const calls: { url: string; body?: string }[] = [];
    const saved = [{ name: "sin", placeholder: "[[masked sin]]", shapes: ["###-###-###"] }];
    let answer: Record<string, unknown> = { ok: true, rows: saved };
    const panel = runPanel(rig, (url, init) => {
      calls.push({ url, body: init?.body });
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve(url === "/apis/pii" ? answer : CONFIGURED_STATE),
      });
    });
    panel.drawProvider(CONFIGURED_STATE);
    const form = () => rig.byId.get("piiadd")!;
    /** The WRITES the page sent: a read is a GET with no body, and `calls` holds both. */
    const sent = () =>
      calls.filter((c) => c.url === "/apis/pii" && c.body !== undefined).map((c) =>
        JSON.parse(c.body!)
      );
    /** A press, CAUGHT: an exception out of either handler is exactly the regression this test exists for, so it
     *  has to be a failed assertion naming it rather than a stack trace with no subject. */
    const attempt = (fn: () => void): string | null => {
      try {
        fn();
        return null;
      } catch (e) {
        return e instanceof Error ? e.message : String(e);
      }
    };
    const enter = () =>
      attempt(() =>
        form().onkeydown!({
          key: "Enter",
          preventDefault: () => {},
          stopPropagation: () => {},
        })
      );
    const submit = () =>
      attempt(() => {
        form().onsubmit!({ preventDefault: () => {} });
      });
    const settle = () => new Promise((resolve) => setTimeout(resolve, 25));
    const open = async () => {
      await rig.byId.get("piiaddgo")!.onclick!();
      await settle();
    };

    // (A) A SUBMIT FIRST, AND IT IS THE ROUTE THE GATE NAMED: the form's own submit handler is what called the
    // deleted `sheetPress`, so this is the assertion that has to fail on main - and fail naming the exception
    // rather than dying four lines down on a key handler that is part of the fix.
    await open();
    assertEquals(card(rig).shown, true, "the value card is up before the press");
    typeInto(rig, "piiname", "sin");
    typeInto(rig, "piivalue", "123456789");
    const submitThrew = submit();
    assertEquals(submitThrew, null, "the submit threw out of the form's handler: " + submitThrew);
    await settle();
    assertEquals(
      sent(),
      [{ what: "add", name: "sin", value: "123456789", agent: false }],
      "the submit is ONE save, addressed the way the server reads it: " + JSON.stringify(calls),
    );
    assertEquals(card(rig).shown, false, "and the new row is the confirmation, so the card closes");

    // (B) THE ENTER KEY: the same press, from the key a person actually presses. It saves once and closes.
    calls.length = 0;
    await open();
    typeInto(rig, "piiname", "pin");
    typeInto(rig, "piivalue", "987654321");
    const keyThrew = enter();
    assertEquals(keyThrew, null, "Enter threw out of the form's handler: " + keyThrew);
    await settle();
    assertEquals(
      sent(),
      [{ what: "add", name: "pin", value: "987654321", agent: false }],
      "the Enter is one save too: " + JSON.stringify(calls),
    );
    assertEquals(
      card(rig).shown,
      false,
      "and the card closes on a save, whichever route it came from",
    );

    // (C) A REFUSAL KEEPS THE CARD UP, with the server's own sentence above the fields: an answer that is not a
    // save closes nothing, and the typed value does not have to be typed again.
    calls.length = 0;
    await open();
    answer = { ok: false, said: "that name is already saved" };
    typeInto(rig, "piiname", "sin");
    typeInto(rig, "piivalue", "1");
    assertEquals(enter(), null, "a refused press threw");
    await settle();
    assertEquals(card(rig).shown, true, "the card stays up: the name to correct is in it");
    assertEquals(
      rig.byId.get("piiformsaid")!.textContent,
      "that name is already saved",
      "and the sentence in it is the server's",
    );

    // (D) ONE PRESS, ONE REQUEST: a second press before the first has answered sends nothing, because the card's
    // own lock is the lock - whichever route the press came from.
    calls.length = 0;
    answer = { ok: true, rows: saved };
    typeInto(rig, "piivalue", "2");
    assertEquals(submit(), null, "the first of two presses threw");
    assertEquals(enter(), null, "the second of two presses threw");
    await settle();
    assertEquals(
      sent().length,
      1,
      "two presses inside one flight send ONE request: " + JSON.stringify(calls),
    );

    // (E) AN IME'S OWN ENTER IS NOT A SAVE: the 229 guard both composers and the rename field carry, which a phone
    // keyboard needs - the key arrives as Enter with keyCode 229 while a candidate is being chosen.
    calls.length = 0;
    await open();
    typeInto(rig, "piiname", "sin");
    typeInto(rig, "piivalue", "3");
    assertEquals(
      attempt(() =>
        form().onkeydown!({
          key: "Enter",
          keyCode: 229,
          isComposing: true,
          preventDefault: () => {},
          stopPropagation: () => {},
        })
      ),
      null,
      "an IME's Enter threw",
    );
    await settle();
    assertEquals(sent(), [], "an IME's Enter saves nothing");
    assertEquals(card(rig).shown, true, "and leaves the card exactly where it was");
  },
);

Deno.test("panel + api: edit changes an entry IN PLACE and LEAVES WHAT RUNS ALONE; a rename of the running one moves it", async () => {
  // (A) 'edit' opens the same form PREFILLED from that entry and saves back to the SAME name, so correcting a
  // model does not leave a second entry behind - **AND IT DOES NOT MOVE WHAT NEW SESSIONS RUN ON** (Xiaohu,
  // 2026-10-05): fixing a model in an entry that is not running must not silently switch the machine over to
  // it, and the list still marks whichever entry IS running. (B) A RENAME is a new entry PLUS a removal of the
  // old one, IN THAT ORDER. Renaming an entry that is NOT running leaves the default exactly where it was;
  // renaming THE RUNNING ONE moves it, because the removal would otherwise leave the default naming a name
  // that is gone.
  const a = await script("edit-a.json", [{ final: "A-ONE" }]);
  const b = await script("edit-b.json", [{ final: "B-ONE" }]);
  const cScript = await script("edit-c.json", [{ final: "C-ONE" }]);
  await withServer(async (c) => {
    writeConfig({
      default: "one:" + a,
      providers: {
        one: { protocol: "scripted", model: a },
        two: { protocol: "scripted", model: b },
      },
    }, { home: c.home });
    const wire = (url: string, init?: { method?: string; body?: string }) => {
      const payload = init?.body === undefined ? undefined : JSON.parse(init.body);
      return c.req(url, payload).then((r) => ({
        ok: r.status >= 200 && r.status < 300,
        status: r.status,
        json: () => Promise.resolve(r.json),
      }));
    };
    const rig = providerDom();
    const panel = runPanel(rig, wire, { at: rigAt("/settings") });
    const rows = () =>
      rig.byId.get("provlist")!.children.map((
        li,
      ) => [li.children[0].getAttribute("data-name"), li.children[0].className]);
    panel.drawProvider((await c.req("/apis/provider")).json);
    assertEquals(rows(), [["one", "block current modelrow current"], ["two", "block modelrow"]]);

    // (A) IN PLACE, AND THE DEFAULT STAYS PUT.
    findButton(rig.byId.get("provlist")!.children[1], "edit")!.onclick!();
    assertEquals(rig.byId.get("provform")!.hidden, false, "edit opens the form");
    assertEquals(rig.byId.get("provname")!.value, "two", "addressed to the entry's own name");
    assertEquals(rig.byId.get("provmodel")!.value, b, "and filled from the entry");
    typeInto(rig, "provmodel", cScript);
    // AND THE WINDOW, which is an edit like any other: it changes THIS entry and nothing about what runs.
    typeInto(rig, "provmaxctx", "128000");
    typeInto(rig, "provmaxtok", "4096");
    await panel.provSave();
    const edited = readConfig({ home: c.home });
    assertEquals(Object.keys(edited.providers).sort(), ["one", "two"], "no third entry appeared");
    assertEquals(edited.providers.two.model, cScript, "the entry itself changed");
    assertEquals(edited.providers.two.maxContext, 128000, "and so did its window");
    assertEquals(edited.providers.two.maxTokens, 4096);
    assertEquals(edited.default, "one:" + a, "and what new sessions run on did NOT move");
    assertEquals(
      rows(),
      [["one", "block current modelrow current"], ["two", "block modelrow"]],
      "the list still marks one",
    );
    assertStringIncludes(
      rig.byId.get("provmsg")!.textContent,
      "still run on one:",
      "and the sheet says so",
    );

    // (B) RENAMING AN ENTRY THAT IS NOT RUNNING: two entries afterwards, and the default untouched.
    panel.drawProvider((await c.req("/apis/provider")).json);
    findButton(rig.byId.get("provlist")!.children[1], "edit")!.onclick!();
    typeInto(rig, "provname", "two-renamed");
    await panel.provSave();
    const renamed = readConfig({ home: c.home });
    assertEquals(
      Object.keys(renamed.providers).sort(),
      ["one", "two-renamed"],
      "the old name is gone",
    );
    assertEquals(
      renamed.providers["two-renamed"].model,
      cScript,
      "and the new entry carries what it held",
    );
    assertEquals(
      renamed.default,
      "one:" + a,
      "a rename of a row that was NOT running leaves the default alone",
    );
    assertEquals(rows(), [["one", "block current modelrow current"], [
      "two-renamed",
      "block modelrow",
    ]]);

    // (C) RENAMING THE RUNNING ONE: the default follows, or it would name what is about to be removed.
    panel.drawProvider((await c.req("/apis/provider")).json);
    findButton(rig.byId.get("provlist")!.children[0], "edit")!.onclick!();
    assertEquals(rig.byId.get("provname")!.value, "one");
    typeInto(rig, "provname", "one-renamed");
    await panel.provSave();
    const moved = readConfig({ home: c.home });
    assertEquals(
      Object.keys(moved.providers).sort(),
      ["one-renamed", "two-renamed"],
      "the old name is gone",
    );
    assertEquals(moved.providers["one-renamed"].model, a, "and it still holds its model");
    assertEquals(
      moved.default,
      "one-renamed",
      "the default followed the running entry's rename, as the bare name",
    );
    assertEquals(
      rows(),
      [["one-renamed", "block current modelrow current"], ["two-renamed", "block modelrow"]],
      "and the list still marks the entry that runs",
    );
    assertStringIncludes(
      rig.byId.get("provmsg")!.textContent,
      "removed one",
      "the sheet says what it did",
    );
  });
});

Deno.test("panel: the form is CLOSED until a verb opens it — and CANCEL abandons a draft without touching the file", async () => {
  // **THE PAGE LEADS WITH THE LIST, AND THE EDITOR IS SOMETHING YOU ASK FOR**: every
  // field of the form used to be on screen the moment /settings loaded - an editor nobody had asked for -
  // while the verbs ON THE ROWS read 'use this / edit / remove', so the form contradicted its own list. It is
  // the file viewer's pattern: view first, a verb turns the same place into an editor, and Save returns it.
  //
  // WOULD BREAK: the form being up on arrival with something configured (a); 'edit' opening an empty form, or
  // one addressed to a name the row does not have (b); cancel sending anything, or leaving a draft behind to
  // be opened again (d). THE EMPTY CASE - a closed form over an empty list, which is a dead end - is asserted
  // by the test above ('with nothing to list, the form is what is up').
  //
  // **AND THE SHEET IS PART OF THIS, which the fake DOM cannot see**: .fieldcol is display:flex, and an AUTHOR
  // rule outranks the user agent's own [hidden] { display:none } - the rig was right and the real page showed
  // the form anyway. The last block asserts the line that lets the attribute win, so deleting it fails here.
  const a = await script("form-closed-a.json", [{ final: "A-ONE" }]);
  await withServer(async (c) => {
    writeConfig({
      default: "one:" + a,
      providers: { one: { protocol: "scripted", model: a } },
    }, { home: c.home });
    const sent: string[] = [];
    const wire = (url: string, init?: { method?: string; body?: string }) => {
      const payload = init?.body === undefined ? undefined : JSON.parse(init.body);
      sent.push((init?.method ?? "GET") + " " + url);
      return c.req(url, payload).then((r) => ({
        ok: r.status >= 200 && r.status < 300,
        status: r.status,
        json: () => Promise.resolve(r.json),
      }));
    };
    const rig = providerDom();
    // THE CARET IS PART OF THE BEHAVIOUR - a press that opens a form owes a keyboard user the form - so the
    // rig records where focus() landed instead of throwing it away.
    const focused: string[] = [];
    rig.byId.get("provname")!.focus = () => {
      focused.push("provname");
    };
    const panel = runPanel(rig, wire);
    panel.drawProvider((await c.req("/apis/provider")).json);

    // (a) ON ARRIVAL: the list and 'add model'. No editor, and none of its verbs.
    assertEquals(
      rig.byId.get("provform")!.hidden,
      true,
      "the editor is not what the page opens on",
    );
    assertEquals(
      card(rig).shown,
      false,
      "so there is no card, and no controls of its: no Save, no cancel",
    );
    assertEquals(
      rig.byId.get("provlist")!.children.length,
      1,
      "and the list of configured models is what is up",
    );

    const before = await Deno.readTextFile(configPath(c.home)!);

    // (b) 'edit' ON A ROW opens it PREFILLED, addressed to that entry, with the caret in it.
    findButton(rig.byId.get("provlist")!.children[0], "edit")!.onclick!();
    assertEquals(rig.byId.get("provform")!.hidden, false, "edit opens the editor");
    assertEquals(rig.byId.get("provname")!.value, "one", "addressed to the row's own name");
    assertEquals(rig.byId.get("provmodel")!.value, a, "and filled from the entry");
    assertEquals(card(rig).shown, true, "with the card, and its two controls, drawn");
    assertEquals(focused, ["provname"], "and the caret is in the form's first box");

    // (d) A DRAFT THAT IS ABANDONED: nothing is sent, and the stored entry is untouched BYTE FOR BYTE.
    typeInto(rig, "provmodel", "something-else.json");
    typeInto(rig, "provname", "renamed-by-hand");
    card(rig).no!.onclick!();
    assertEquals(rig.byId.get("provform")!.hidden, true, "cancel puts the list back");
    assertEquals(sent, [], "and it sent nothing at all: an abandoned draft is not a write");
    assertEquals(
      await Deno.readTextFile(configPath(c.home)!),
      before,
      "the stored entry is exactly what it was",
    );

    // AND THE NEXT 'edit' OF THAT ROW OPENS THE STORED ENTRY, not the draft that was abandoned.
    findButton(rig.byId.get("provlist")!.children[0], "edit")!.onclick!();
    assertEquals(rig.byId.get("provname")!.value, "one", "the abandoned rename is gone");
    assertEquals(rig.byId.get("provmodel")!.value, a, "and so is the abandoned model");

    // **THE LINE THAT MAKES 'hidden' MEAN SOMETHING** (see the note at the top): every element the script
    // closes has to be named in it, because an author display rule outranks the user agent's [hidden] one.
    //
    // provkeys WAS MISSING UNTIL 2026-10-09, and it was the one dead switch left: it is a .fieldrow
    // (SHEET_TEXT.product, display:flex) and it is hidden by provShow(id, shown) rather than by a literal assignment,
    // so a scan for `el.hidden =` never saw it. Measured in Chrome on the served page: hidden -> display flex
    // at 1400px and at 390px, and none after this line was added. tests/web_test.ts holds the whole table.
    // THE PAGE'S OWN ELEMENTS WHOSE DISPLAY A RULE SETS. #dialogfields is NOT one of them: it sets no display, so the
    // user agent's own [hidden] rule is the whole of its closed state. The card's is `#dialog[hidden]`, and it is
    // held by tests/web_test.ts's table with every other element a script hides.
    for (const id of ["provform", "provkeys", "piiadd", "settingspage"]) {
      assertStringIncludes(
        SHEET_TEXT.panel,
        "#" + id + "[hidden]",
        "the sheet must let " + id + "'s hidden attribute win over its own display rule",
      );
    }
  });
});

Deno.test("provider api: POST /apis/provider/default POINTS the default and answers AT ONCE, with no live call", async () => {
  // **WHY THIS ROUTE EXISTS**: 'use this' used to travel through POST /provider, which
  // ends in a live call - so picking a row whose endpoint was unreachable left the sheet on 'making X the model'
  // for the ADAPTER'S TIMEOUT, measured at 20.5s against an address nothing answers. A default is a POINTER: the
  // entry is untouched, and it was verified when it was saved. THE BOUND BELOW IS THE ASSERTION - if this route
  // ever grew a live call, the test would fail 20 seconds later rather than pass quietly.
  await withServer(async (c) => {
    const dead = "http://127.0.0.1:9/v1";
    writeConfig({
      default: "one:m@" + dead,
      providers: {
        one: { protocol: "openai", model: "m", baseUrl: dead },
        two: { protocol: "openai", model: "n", baseUrl: dead },
      },
    }, { home: c.home });
    const t0 = Date.now();
    const out = await c.req("/apis/provider/default", { name: "two" });
    const ms = Date.now() - t0;
    assertEquals(out.status, 200, out.body);
    const body = out.json as { ok?: boolean; defaulted?: string; spec?: string };
    assertEquals(body.ok, true);
    assertEquals(body.defaulted, "two");
    assertEquals(body.spec, "two:n@" + dead, "the answer names what a new session would get");
    assert(ms < 5000, "it must answer with NO live call: took " + ms + "ms");
    assertEquals(
      readConfig({ home: c.home }).default,
      "two",
      "and the file says the same: the bare name of the entry it points at",
    );

    // **AND IT REFUSES THE TWO THINGS A POINTER CANNOT MEAN**: a name that is not in the file, and an entry that
    // remembers no model - 'name:' is not a model, and a session pointed at it would fail at its first turn.
    const missing = await c.req("/apis/provider/default", { name: "nope" });
    assertEquals(missing.status, 400);
    assertStringIncludes(missing.body, "no provider named");
    writeConfig({
      default: "one:m@" + dead,
      providers: {
        one: { protocol: "openai", model: "m", baseUrl: dead },
        bare: { protocol: "openai", baseUrl: dead },
      },
    }, { home: c.home });
    const bare = await c.req("/apis/provider/default", { name: "bare" });
    assertEquals(bare.status, 400);
    assertStringIncludes(bare.body, "no model is saved");
    assertEquals(
      readConfig({ home: c.home }).default,
      "one:m@" + dead,
      "a refused request changes NOTHING",
    );
  });
});

Deno.test("panel + api: the settings page SHOWS and EDITS the model window, and an entry that pins none gets NO field", async () => {
  // **THE ENTRY CARRIES THE WINDOW AND THE CAP**: the resolution is flag first, then the
  // ENTRY, then DEFAULT_MAX_CONTEXT (200000) for the window and the adapter's own default for the cap - and
  // until now the page could neither show nor set either, so a machine's window was a hand edit of the file.
  // The form states both defaults, a row shows the window it will run with, and an EMPTY box saves NO FIELD -
  // which is what keeps 'this entry chooses' apart from 'this entry does not'.
  await withServer(async (c) => {
    const endpoint = "http://" + c.base + "/v1";
    const wire = (url: string, init?: { method?: string; body?: string }) => {
      const payload = init?.body === undefined ? undefined : JSON.parse(init.body);
      return c.req(url, payload).then((r) => ({
        ok: r.status >= 200 && r.status < 300,
        status: r.status,
        json: () => Promise.resolve(r.json),
      }));
    };
    const rig = providerDom();
    const panel = runPanel(rig, wire);
    panel.drawProvider((await c.req("/apis/provider")).json);
    // THE DEFAULTS ARE STATED, and the window's number is the SERVER's - the page has no copy of 200000 to
    // drift from the constant a session actually applies.
    // (the empty string is the assertion's own trap: a placeholder the page never wrote reads as absent, and
    // this fails with that rather than passing on undefined.)
    assertStringIncludes(
      rig.byId.get("provmaxctx")!.placeholder ?? "",
      "200000",
      "the window's default is stated",
    );
    assertStringIncludes(rig.byId.get("provmaxtok")!.placeholder ?? "", "provider's own default");
    const rowFor = (name: string) =>
      rig.byId.get("provlist")!.children.map((li) => li.children[0]).find((r) =>
        r.getAttribute("data-name") === name
      )!;

    // ONE: a NEW entry WITH a window.
    rig.byId.get("provadd")!.onclick!();
    pressProtocol(rig, "openai");
    typeInto(rig, "provmodel", "win-one");
    typeInto(rig, "provurl", endpoint);
    typeInto(rig, "provmaxctx", "128000");
    typeInto(rig, "provmaxtok", "4096");
    await panel.provSave();
    const file = readConfig({ home: c.home });
    assertEquals(file.providers["win-one"], {
      protocol: "openai",
      model: "win-one",
      baseUrl: endpoint,
      maxContext: 128000,
      maxTokens: 4096,
    }, "the two numbers are on the entry, as NUMBERS");
    // **AND THE ROW NO LONGER SHOWS THE WINDOW** (2026-11-24): a row says one fact, the model, and the window is in
    // the FORM the row's own `edit` opens - which the next press is about. What the row says is the model, and it is
    // the model of THIS entry rather than its name written twice.
    assertStringIncludes(rowText(rowFor("win-one")), "win-one");

    // TWO: a NEW entry with NO window. The file gets no field at all, and the row says WHICH window applies
    // rather than going quiet.
    rig.byId.get("provadd")!.onclick!();
    assertEquals(
      rig.byId.get("provmaxctx")!.value,
      "",
      "a new entry starts with no window of its own",
    );
    pressProtocol(rig, "openai");
    typeInto(rig, "provmodel", "win-two");
    typeInto(rig, "provurl", endpoint);
    await panel.provSave();
    const two = readConfig({ home: c.home }).providers["win-two"];
    assertEquals("maxContext" in two, false, "an entry that pins none gets NO field");
    assertEquals("maxTokens" in two, false, "and neither does the cap");
    assertStringIncludes(
      rowText(rowFor("win-two")),
      "win-two",
      "and the row is the model it holds",
    );

    // THREE: what is not a whole positive count is REFUSED by the route, in its own words, and the entry keeps
    // the window it had - the refusal is the half that stops a file holding a number nothing can interpret.
    findButton(rowFor("win-one"), "edit")!.onclick!();
    assertEquals(
      rig.byId.get("provmaxctx")!.value,
      "128000",
      "edit fills the window box from the entry",
    );
    typeInto(rig, "provmaxctx", "ten");
    await panel.provSave();
    await until(
      "the refusal to land",
      () => rig.byId.get("provcheck")!.textContent.includes("maxContext must be a whole number"),
      () => rig.byId.get("provcheck")!.textContent,
      { timeoutMs: 5000 },
    );
    assertEquals(
      readConfig({ home: c.home }).providers["win-one"].maxContext,
      128000,
      "and the file is untouched",
    );
  });
});

Deno.test("provider api: a request spelling the endpoint `url` is REFUSED, and baseUrl is the one key written", async () => {
  // THE REPORT THIS ONCE ANSWERED: his ~/.loom/config.json carried
  // `url: https://api.siliconflow.com/v1` while `factory.ts` reads `entry.baseUrl` - so with protocol openai,
  // which REQUIRES an endpoint, that provider had never run. The route then TRANSLATED the old spelling, and
  // the config reader did too. Neither does any more (2026-11-04): a request naming `url` is refused BY NAME,
  // because IGNORING it would write an entry with no endpoint - the same silent never-runs, arrived at the
  // other way - and because one field must not keep two spellings.
  await withServer(async (c) => {
    const refused = await c.req("/apis/provider", {
      name: "legacy",
      protocol: "openai",
      model: "qwen3",
      url: "https://api.siliconflow.com/v1",
      setDefault: true,
    });
    assertEquals(refused.status, 400, refused.body);
    assertStringIncludes(String((refused.json as { reason?: string }).reason), "baseUrl");
    assertEquals(
      "legacy" in readConfig({ home: c.home }).providers,
      false,
      "and nothing was written over the refusal",
    );

    // THE HOUSE SPELLING IS THE ONE THAT LANDS, and it lands under the name the file reads.
    const asked = await c.req("/apis/provider", {
      name: "legacy",
      protocol: "openai",
      model: "qwen3",
      baseUrl: "https://api.siliconflow.com/v1",
      setDefault: true,
    });
    assertEquals(asked.status, 200, asked.body);
    const file = readConfig({ home: c.home });
    assertEquals(file.providers.legacy.baseUrl, "https://api.siliconflow.com/v1");
    assertEquals("url" in file.providers.legacy, false, "and the old spelling is not written");
    // AND THE BYTES ON DISK hold one spelling, which is what the file's reader accepts.
    const onDisk = await Deno.readTextFile((asked.json as { file: string }).file);
    assertEquals(onDisk.includes('"url"'), false, onDisk);
  });
});

// =====================================================================================================
// THE SESSION'S OWN MODEL (Xiaohu, 2026-10-11: the middle path - a session may name its own model, and it
// takes effect at that session NEXT START, never on anything already running).
//
// THREE FACTS, AND THE MUTANT EACH ONE KILLS:
//
//   RESOLVER  the spec a session stored WINS over the config default, and one that no longer resolves
//             FALLS BACK to it rather than throwing. A conversation must not become unopenable because an
//             entry was renamed or a tap removed: the refusal belongs where the choice is MADE.
//             MUTANT: sessionProvider ignoring opts.model (it resolved resolveSpec unconditionally until
//             8db7dd2) - the first assertion fails. Turning the fallback into a refusal (if the stored
//             choice does not resolve, throw) - the stale-choice assertion fails.
//   START     the choice is what the session NEXT start is built with, and nothing running moves.
//             MUTANT: registry.ts start() asking sessionOptions({id, path}) WITHOUT model: sess.model -
//             which is what the base commit does - so the restarted session comes back on the file
//             DEFAULT, and the assertion after the restart fails.
//   ROUTE     POST /session/<id>/model stores the choice through the resolver own door, and a refusal is the
//             resolver OWN words.
//             MUTANT: a route answering {ok:true} without calling setModel - the file assertion fails.
//             A route composing its own refusal - the words assertion fails.
// =====================================================================================================

Deno.test("session model: a stored choice beats the config default, and one that no longer resolves falls back to it", async () => {
  const home = await scratchDir("loombot-session-model-");
  const big = await script("big.json", [{ final: "BIG" }]);
  const small = await script("small.json", [{ final: "SMALL" }]);
  try {
    writeConfig(
      {
        default: "big",
        providers: {
          big: { protocol: "scripted", model: big },
          small: { protocol: "scripted", model: small },
        },
      },
      { home },
    );
    // (1) THE STORED SPEC WINS, and the file default is untouched for every session that names none.
    const mine = sessionProvider({ home, model: "small" });
    assertEquals(mine.spec, "small:" + small, "this conversation runs on the model it chose");
    assertEquals(mine.source, "flag", "and it came from the choice, not from the file");
    assertEquals(
      sessionProvider({ home }).spec,
      "big:" + big,
      "a session that names no model still runs on the default",
    );
    // (2) A CHOICE THAT NO LONGER RESOLVES FALLS BACK AND DOES NOT THROW: an entry renamed, a tap removed, a
    // file hand-edited. The refusal belongs where the choice is MADE (registry.setModel refuses at the
    // moment of the pick), not here.
    const stale = sessionProvider({ home, model: "gone" });
    assertEquals(stale.spec, "big:" + big, "the stale choice falls back to the file default");
    assertEquals(stale.source, "config", "reported as what it is: the file, not the choice");
  } finally {
    clearProviderRegistry();
    await Deno.remove(home, { recursive: true }).catch(() => {});
  }
});

Deno.test("session model: the choice is stored beside the conversation, moves nothing running, and is what the NEXT start is built with", async () => {
  const big = await script("route-big.json", [{ final: "BIG" }]);
  const small = await script("route-small.json", [{ final: "SMALL" }]);
  await withServer(async (c) => {
    writeConfig(
      {
        default: "big",
        providers: {
          big: { protocol: "scripted", model: big },
          small: { protocol: "scripted", model: small },
        },
      },
      { home: c.home },
    );
    const made = await c.req("/apis/sessions", { text: "which model am I on" });
    assertEquals(made.status, 200, made.body);
    const id = String((made.json as { id?: string }).id);
    const started = c.reg.model(id);
    assertStringIncludes(started, "big:", "it started on the file default, as its agent was built");
    // A SESSION THAT IS NOT THERE IS A 404, not a silent success.
    const nobody = await c.req("/session/nope/model", { spec: "small" });
    assertEquals(nobody.status, 404, nobody.body);
    // THE CHOICE, through one POST keyed by the session ID.
    const chosen = await c.req("/session/" + id + "/model", { spec: "small" });
    assertEquals(chosen.status, 200, chosen.body);
    assertEquals(chosen.json, { ok: true });
    const sess = c.reg.sessions.get(id)!;
    assertEquals(
      (await Deno.readTextFile(c.reg.modelFile(sess))).trim(),
      "small",
      "the choice is one line, beside the conversation it belongs to, not in the machine index",
    );
    // NOTHING RUNNING MOVES - the promise the dialog makes in words, here as a fact about the open agent: it
    // is still on the provider it was BUILT with, because an agent provider is fixed for its life.
    assertEquals(
      c.reg.model(id),
      started,
      "the running session still reports what its agent was built with",
    );
    // AND THE NEXT START IS BUILT WITH THE CHOICE: stop this session, open the same conversation again.
    assertEquals((await c.req("/session/" + id + "/stop", {})).status, 200, "the session stopped");
    await c.reg.open(id);
    assertStringIncludes(
      c.reg.model(id),
      "small:",
      "the next start runs on the model this session chose",
    );
    await c.req("/session/" + id + "/stop", {});
    // AND THE WAY BACK: the empty spec IS the machine default, which is what makes a pick undoable rather
    // than permanent (it is the first candidate in the page own list). It CLEARS the choice instead of
    // storing a model called nothing, and the session then resolves the file default again - the same call
    // a start makes, asked for a session that is not running.
    const cleared = await c.req("/session/" + id + "/model", { spec: "" });
    assertEquals(cleared.status, 200, cleared.body);
    assertEquals(c.reg.sessions.get(id)!.model, undefined, "the choice is gone rather than empty");
    assertEquals(
      (await Deno.readTextFile(c.reg.modelFile(sess))).trim(),
      "",
      "and the file holds nothing",
    );
    assertStringIncludes(c.reg.model(id), "big:", "so the session is back on the file default");
  });
});

Deno.test("session model: a spec that cannot resolve comes back as the resolver OWN words, and writes nothing", async () => {
  const big = await script("refuse-big.json", [{ final: "BIG" }]);
  await withServer(async (c) => {
    writeConfig(
      { default: "big", providers: { big: { protocol: "scripted", model: big } } },
      { home: c.home },
    );
    const made = await c.req("/apis/sessions", { text: "no model for you" });
    const id = String((made.json as { id?: string }).id);
    const bad = await c.req("/session/" + id + "/model", { spec: "gone" });
    assertEquals(bad.status, 400, bad.body);
    const r = bad.json as { ok?: boolean; reason?: string };
    assertEquals(r.ok, false, "a spec that cannot resolve is never a silent ok");
    const reason = String(r.reason);
    assertStringIncludes(reason, "gone", "the resolver own message, naming what was asked for");
    assertStringIncludes(reason, configPath(c.home)!, "and the file it looked in");
    assertStringIncludes(reason, "Entries: big", "and what the file does have");
    // NOTHING WAS WRITTEN, and the session keeps what it had.
    const file = c.reg.modelFile(c.reg.sessions.get(id)!);
    let wrote = true;
    try {
      await Deno.readTextFile(file);
    } catch {
      wrote = false;
    }
    assertEquals(wrote, false, "a refused choice writes no file at all");
    assertEquals(c.reg.model(id), "big:" + big, "and the session is still on what it was on");
  });
});

// =====================================================================================================
// VERIFY IS ABOUT THE FORM, NOT ABOUT THE DEFAULT MODEL (Xiaohu, 2026-10-16).
//
// "verify 按钮是有问题的，它 verified 不是当前 edit 的模型，是默认模型。可是它放在那里让人以为是 verify 当前
// edit 的 config" - the button sits inside the model form, and it reported on whatever the machine ran on. The
// three cases the form can be in are the three below, and every one of them is a call that named the WRONG
// entry before this changed: a SAVED entry being edited, a SAVED entry whose edit nobody has saved, and an
// entry no save has ever written.
// =====================================================================================================

Deno.test("provider api: VERIFY checks the entry the FORM is showing, not the model that happens to run", async () => {
  const a = await script("verify-form-a.json", [{ final: "A-ONE" }]);
  const b = await script("verify-form-b.json", [{ final: "B-ONE" }]);
  const cScript = await script("verify-form-c.json", [{ final: "C-ONE" }]);
  await withServer(async (c) => {
    writeConfig({
      default: "one",
      providers: {
        one: { protocol: "scripted", model: a },
        two: { protocol: "scripted", model: b },
      },
    }, { home: c.home });
    const file = configPath(c.home)!;
    const before = await Deno.readTextFile(file);

    // (1) A SAVED ENTRY. The machine runs 'one'; the form is open on 'two'.
    const saved = await c.req("/apis/provider/verify", {
      name: "two",
      protocol: "scripted",
      model: b,
    });
    assertEquals(
      (saved.json as { spec?: string }).spec,
      "two:" + b,
      "the spec names the entry the form shows",
    );
    assertEquals(
      (saved.json as { said?: string }).said,
      "B-ONE",
      "and THAT entry's model answered",
    );
    assertEquals((saved.json as { status?: string }).status, "verified");

    // (2) A SAVED ENTRY WITH AN UNSAVED EDIT. The file holds b, the form shows c, and the FORM WINS: verifying
    // the stored copy under a form that says something else would be the same lie in a new place.
    const edited = await c.req("/apis/provider/verify", {
      name: "two",
      protocol: "scripted",
      model: cScript,
    });
    assertEquals(
      (edited.json as { said?: string }).said,
      "C-ONE",
      "what the form shows is what was called",
    );
    assertEquals((edited.json as { spec?: string }).spec, "two:" + cScript);
    assertEquals(
      readConfig({ home: c.home }).providers.two.model,
      b,
      "and the stored entry did not move",
    );

    // (3) AN ENTRY THAT IS NOT SAVED AT ALL: its fields exist nowhere but in the form.
    const fresh = await c.req("/apis/provider/verify", {
      name: "three",
      protocol: "scripted",
      model: cScript,
    });
    assertEquals((fresh.json as { said?: string }).said, "C-ONE");
    assertEquals(
      (fresh.json as { spec?: string }).spec,
      "three:" + cScript,
      "the name box names the spec",
    );

    // (4) AN EMPTY NAME BOX IS NOT A REFUSAL - 'check these fields before I name it' is a real thing to do -
    // and the protocol is then what a spec can begin with.
    const anon = await c.req("/apis/provider/verify", { protocol: "scripted", model: cScript });
    assertEquals((anon.json as { spec?: string }).spec, "scripted:" + cScript);
    assertEquals((anon.json as { said?: string }).said, "C-ONE");

    // NOT ONE OF THOSE PRESSES WROTE ANYTHING: a check is not a save, and a draft is not a config.
    assertEquals(await Deno.readTextFile(file), before, "verify wrote to the config file");
    assertEquals(Object.keys(readConfig({ home: c.home }).providers).sort(), ["one", "two"]);
    assertEquals(readConfig({ home: c.home }).default, "one", "and the default is where it was");

    // (5) THE DOOR THAT WAS ALREADY OPEN: no form means 'what would a new session run on'. An EMPTY OBJECT is
    // not a form either, so a caller that sends one is answered the way it was before this changed.
    const nothing = await c.req("/apis/provider/verify", {});
    assertEquals((nothing.json as { said?: string }).said, "A-ONE");
    assertEquals((nothing.json as { spec?: string }).spec, "one:" + a);

    // (6) A FORM THAT SHOWS NO MODEL IS REFUSED RATHER THAN GUESSED AT, in the save's own words: verifying an
    // entry with no model as something else would be exactly the mistake this round is about.
    const noModel = await c.req("/apis/provider/verify", {
      name: "two",
      protocol: "scripted",
      model: "",
    });
    assertEquals(noModel.status, 400);
    assertEquals((noModel.json as { status?: string }).status, "unverified");
    assertStringIncludes(String((noModel.json as { reason?: string }).reason), "model is required");
  });
});

Deno.test("provider api: a bedrock entry in the form is answered by the CHAIN CHECK, with no model call", async () => {
  // BEDROCK HAS NOTHING TO TYPE (DECIDED 5): what 'does this work' means for it is whether the AWS chain
  // resolves, and that is not a model call. The default here is a SCRIPTED entry, so a verify that reached a
  // provider would come back with that script's words and no chain lines at all - which is what it did when
  // the route ignored the form.
  const a = await script("verify-bedrock-a.json", [{ final: "A-ONE" }]);
  await withServer(async (c) => {
    writeConfig({
      default: "one",
      providers: { one: { protocol: "scripted", model: a } },
    }, { home: c.home });
    const got = await c.req("/apis/provider/verify", {
      name: "aws",
      protocol: "bedrock",
      model: "us.anthropic.claude-haiku-4-5",
    });
    const body = got.json as { spec?: string; said?: string; lines?: string[] };
    assertEquals(
      body.spec,
      "aws:us.anthropic.claude-haiku-4-5",
      "the form's entry is what was checked",
    );
    assertEquals(body.said, undefined, "a bedrock verify never carries a model's words");
    assert(
      Array.isArray(body.lines) && body.lines.length > 0 && body.lines[0].includes("region"),
      "the chain check is what answers: " + JSON.stringify(body.lines),
    );
    // WHETHER it resolves is this machine's business; that it is the CHAIN that answered is the route's, and
    // the answer carries the diagnostics either way (the line is 'chain resolves' or 'chain does NOT
    // resolve: ...').
    assert(
      body.lines!.join(" ").includes("chain"),
      "the chain check says what it found: " + JSON.stringify(body.lines),
    );
  });
});

Deno.test("provider api: verify on an entry that is NOT SAVED calls the FORM's endpoint and writes nothing", async () => {
  // THE SECOND DECISION OF THE FIX: an entry no save has written has no endpoint and no key variable anywhere
  // but the form, so the form's are what the call is built from. TWO SERVERS, so 'which one was called' is a
  // fact and not an inference: the endpoint the MACHINE runs on must stay silent while the form's answers.
  const runningOn = fakeOpenAI(() => undefined);
  const inTheForm = fakeOpenAI(() => undefined);
  try {
    await withServer(async (c) => {
      writeConfig({
        default: "one",
        providers: { one: { protocol: "openai", model: "model-one", baseUrl: runningOn.url } },
      }, { home: c.home });
      const before = await Deno.readTextFile(configPath(c.home)!);
      // THE FORM'S KEY HAS A VALUE: a key with none is refused at the first call, before anything is sent
      // (`providers/factory.ts` `KeylessProvider`), and what this pins is WHICH endpoint a sent call reaches.
      assertEquals(
        addPii("VERIFY_FORM_KEY", "sk-verify-form-0123456789", piiPath(c.home)!).code,
        0,
      );

      const got = await c.req("/apis/provider/verify", {
        name: "two",
        protocol: "openai",
        model: "model-two",
        baseUrl: inTheForm.url,
        keyEntry: "VERIFY_FORM_KEY",
      });
      assertEquals(inTheForm.bodies.length, 1, "the form's own endpoint is what answered");
      assertEquals(
        runningOn.bodies.length,
        0,
        "and the endpoint the machine runs on was never called",
      );
      assertEquals(inTheForm.bodies[0].model, "model-two", "with the model the form shows");
      assertEquals((got.json as { status?: string }).status, "verified");
      assertEquals(
        (got.json as { spec?: string }).spec,
        "two:model-two@" + inTheForm.url,
        "and the answer says which model and endpoint were used",
      );
      // NOTHING WAS WRITTEN: no entry, and not one byte of the file.
      assertEquals(await Deno.readTextFile(configPath(c.home)!), before, "verify wrote the config");
      assertEquals(readConfig({ home: c.home }).providers.two, undefined, "and saved no entry");
      assertEquals(readConfig({ home: c.home }).default, "one", "and moved no default");
    });
  } finally {
    await runningOn.close();
    await inTheForm.close();
  }
});

Deno.test("provider api: verify keeps the KEY rules — a missing key refuses, and a failure is scrubbed", async () => {
  // THE TWO THINGS THE VERIFY OWED BEFORE THIS CHANGE AND STILL OWES. (a) An entry that cannot authenticate
  // is refused BEFORE a turn, in the adapter's own words - the person is told what is missing rather than
  // being handed a provider's 401. (b) A failure message that repeats the key is SCRUBBED, because it goes
  // onto a web page; a body echoing the Authorization header is a real thing a provider does, so the server
  // below IS that provider.
  const keyVar = "VERIFY_ECHO_KEY";
  const echo = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, (req) => {
    const authorization = req.headers.get("authorization") ?? "";
    return Promise.resolve(
      new Response(
        JSON.stringify({
          error: {
            message: "that key is not valid: " + authorization,
            type: "invalid_request_error",
            param: null,
            code: null,
          },
        }),
        { status: 401, headers: { "content-type": "application/json" } },
      ),
    );
  });
  try {
    const echoUrl = "http://127.0.0.1:" + (echo.addr as Deno.NetAddr).port + "/v1";
    await withServer(async (c) => {
      // THE KEY IS IN THIS HOME'S PII LIST, so the echo endpoint has a value to bounce
      // back and the sentence it answers must not carry it.
      assertEquals(addPii(keyVar, SECRET, piiPath(c.home)!).code, 0);
      // (a) NO KEY IN THIS HOME'S PII LIST AND NO PROXY ENDPOINT: the refusal names the pii entry, in the
      // provider's own words. This home's list has none, so the branch is not conditional any more - a machine
      // whose own pii list holds ANTHROPIC_API_KEY cannot decide this test any more.
      const missing = await c.req("/apis/provider/verify", {
        name: "two",
        protocol: "anthropic",
        model: "claude-x",
      });
      assertEquals(
        (missing.json as { status?: string }).status,
        "unverified",
        "a form with no key in reach is never 'verified'",
      );
      const why = String((missing.json as { reason?: string }).reason);
      assert(why.length > 0, "and the refusal says why: " + missing.body);
      assertStringIncludes(why, "ANTHROPIC_API_KEY has no value in ~/.loom/pii.json");
      assert(!why.includes(SECRET), "and nothing in it is a key: " + why);

      // (b) THE PROVIDER THAT ECHOES THE KEY BACK. The entry's keyEntry names the variable holding the secret,
      // so the value really does travel - and the sentence that comes back may not carry it.
      const scrubbed = await c.req("/apis/provider/verify", {
        name: "two",
        protocol: "openai",
        model: "m",
        baseUrl: echoUrl,
        keyEntry: keyVar,
      });
      assertEquals((scrubbed.json as { status?: string }).status, "unverified");
      const echoed = String((scrubbed.json as { reason?: string }).reason);
      assertStringIncludes(echoed, "[redacted]", "the key was not taken out of the answer");
      assert(!echoed.includes(SECRET), "the key travelled into the answer: " + echoed);
    });
  } finally {
    await echo.shutdown();
  }
});

Deno.test("panel + api: the verify button reports WHAT THE FORM SHOWS, and names the model it checked", async () => {
  // THE BUTTON ITSELF, driven the way a person drives it: 'edit' a row, press verify, read the line. The
  // label is half the fix - a result attributed to the wrong entry is what went wrong, and the answer now
  // carries the spec so the page can say whose it is.
  const a = await script("verify-btn-a.json", [{ final: "A-ONE" }]);
  const b = await script("verify-btn-b.json", [{ final: "B-ONE" }]);
  const cScript = await script("verify-btn-c.json", [{ final: "C-ONE" }]);
  const inTheForm = fakeOpenAI(() => undefined);
  try {
    await withServer(async (c) => {
      writeConfig({
        default: "one",
        providers: {
          one: { protocol: "scripted", model: a },
          two: { protocol: "scripted", model: b },
        },
      }, { home: c.home });
      // THE WIRE IS THE BROWSER'S OWN SHAPE, method included. `c.req` can only say 'a payload' or 'no
      // payload', and it answers the second with a GET - while 'did this press carry a body at all' is
      // exactly what changed here, so the rig may not quietly repair it (it did: an earlier version of this
      // test failed against the old code for the rig's reason instead of the product's).
      const cookie = await sessionCookie(c.home);
      const wire = (url: string, init?: { method?: string; body?: string }) =>
        fetch("http://" + c.base + url, {
          method: init?.method ?? "GET",
          headers: {
            cookie,
            accept: "application/json",
            ...(init?.body === undefined ? {} : { "content-type": "application/json" }),
          },
          body: init?.body,
        }).then(async (res) => {
          let json: unknown = null;
          try {
            json = await res.json();
          } catch {
            /* a page, or a refusal that is not JSON: the page reads status and reason only */
          }
          return {
            ok: res.ok,
            status: res.status,
            json: () => Promise.resolve(json),
          };
        });
      const rig = providerDom();
      const panel = runPanel(rig, wire);
      panel.drawProvider((await c.req("/apis/provider")).json);
      const verifyButton = rig.byId.get("provverify")!;
      assert(verifyButton.onclick !== undefined, "the button carries no handler at all");

      // (1) 'edit' ON THE ROW THAT IS NOT THE ONE RUNNING, and then the BUTTON ITSELF (not the function
      // behind it - this is the press, with the form open on 'two').
      findButton(rig.byId.get("provlist")!.children[1], "edit")!.onclick!();
      assertEquals(
        rig.byId.get("provname")!.value,
        "two",
        "the form is addressed to the row's own entry",
      );
      verifyButton.onclick!();
      await until(
        "the answer to be drawn",
        () => rig.byId.get("provcheck")!.textContent.indexOf("B-ONE") !== -1,
        () => rig.byId.get("provcheck")!.textContent,
        { timeoutMs: 5000 },
      );
      const saidLine = rig.byId.get("provcheck")!.textContent;
      assertStringIncludes(
        saidLine,
        "two:" + b,
        "the line names the entry and the model that answered",
      );
      assert(
        saidLine.indexOf("A-ONE") === -1,
        "the RUNNING model answered a form that was open on another entry: " + saidLine,
      );

      // (2) THE SAME FORM, EDITED AND NOT SAVED: the draft is what is checked, and the file is not what
      // answers it.
      typeInto(rig, "provmodel", cScript);
      await panel.provVerify();
      const editedLine = rig.byId.get("provcheck")!.textContent;
      assertStringIncludes(editedLine, "C-ONE", "the model the form shows is what answered");
      assertStringIncludes(editedLine, "two:" + cScript, "and it is named");
      assertEquals(
        readConfig({ home: c.home }).providers.two.model,
        b,
        "the stored entry did not move",
      );

      // (3) AN ENTRY THAT IS NOT SAVED YET, pointed at an endpoint of its own: the fields on screen ARE the
      // call, and the config on disk is untouched by the press.
      rig.byId.get("provadd")!.onclick!();
      rig.byId.get("provprotocols")!.children.find((k) => k.textContent === "openai")!.onclick!();
      typeInto(rig, "provurl", inTheForm.url);
      typeInto(rig, "provmodel", "model-from-the-form");
      const before = await Deno.readTextFile(configPath(c.home)!);
      // The protocol's own key name has a value, so the call is SENT (a keyless one is refused before it).
      assertEquals(
        addPii("OPENAI_API_KEY", "sk-verify-button-0123456789", piiPath(c.home)!).code,
        0,
      );
      await panel.provVerify();
      assertEquals(inTheForm.bodies.length, 1, "the form's own endpoint is what answered");
      assertEquals(inTheForm.bodies[0].model, "model-from-the-form", "with the model on screen");
      assertStringIncludes(
        rig.byId.get("provcheck")!.textContent,
        "model-from-the-form",
        "named in the line",
      );
      assertEquals(await Deno.readTextFile(configPath(c.home)!), before, "verify wrote the config");
      assertEquals(
        Object.keys(readConfig({ home: c.home }).providers).sort(),
        ["one", "two"],
        "and saved no entry",
      );
    });
  } finally {
    await inTheForm.close();
  }
});
Deno.test("panel + api: a CHECK DIES WITH THE EDITOR THAT ASKED FOR IT — verify A, cancel, edit B says NOTHING", async () => {
  // **THE REPORT, AS A TEST** (Xiaohu, 2026-10-21: '每次点击verify之后，点击cancel再点击另一个model的edit，
  // verify结果会带到另一个model'). One line carried every editor's answer, so the answer outlived the editor it
  // was asked from. The answer is drawn in #provcheck now - INSIDE the form, so it goes when the form goes -
  // and the editor's own number (provCheckTick, panel.js) drops an answer that lands after its editor has.
  //
  // **REOPENING AN ENTRY SHOWS NOTHING, NOT THAT ENTRY'S EARLIER RESULT**, and that is a decision rather than
  // an omission: a check is a fact about the credentials THE BOXES HOLD AT THAT MOMENT - a key can be revoked,
  // an endpoint can move, a model id in a box is not the one that answered five minutes ago - so a remembered
  // result would be a claim this page cannot support. The list is where a durable fact about an entry lives
  // (what runs, what it is saved as); the editor only says what it was just told.
  const a = await script("check-a.json", [{ final: "A-ONE" }]);
  const b = await script("check-b.json", [{ final: "B-ONE" }]);
  await withServer(async (c) => {
    writeConfig({
      default: "alpha",
      providers: {
        alpha: { protocol: "scripted", model: a },
        beta: { protocol: "scripted", model: b },
      },
    }, { home: c.home });
    const cookie = await sessionCookie(c.home);
    const wire = (url: string, init?: { method?: string; body?: string }) =>
      fetch("http://" + c.base + url, {
        method: init?.method ?? "GET",
        headers: {
          cookie,
          accept: "application/json",
          ...(init?.body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: init?.body,
      }).then(async (res) => {
        let json: unknown = null;
        try {
          json = await res.json();
        } catch {
          /* the page reads status and reason only */
        }
        return { ok: res.ok, status: res.status, json: () => Promise.resolve(json) };
      });
    const rig = providerDom();
    const panel = runPanel(rig, wire);
    panel.drawProvider((await c.req("/apis/provider")).json);
    const rowFor = (name: string) =>
      rig.byId.get("provlist")!.children.map((li) => li.children[0]).find((r) =>
        r.getAttribute("data-name") === name
      )!;
    const check = () => rig.byId.get("provcheck")!.textContent;

    // (1) ALPHA'S EDITOR, CHECKED. The answer is the FORM's line, and the LIST's line says nothing about it.
    findButton(rowFor("alpha"), "edit")!.onclick!();
    rig.byId.get("provverify")!.onclick!();
    await until("alpha's answer", () => check().indexOf("A-ONE") !== -1, check, {
      timeoutMs: 5000,
    });
    assertEquals(
      rig.byId.get("provmsg")!.textContent,
      "",
      "a check is said inside the editor, not on the list's line",
    );

    // (2) CANCEL: the editor goes, and the line it owned goes with it.
    card(rig).no!.onclick!();
    assertEquals(rig.byId.get("provform")!.hidden, true, "cancel closes the editor");
    assertEquals(check(), "", "and A's answer went with it");

    // (3) **THE REPORTED SEQUENCE**: edit B, and there is no result in it.
    findButton(rowFor("beta"), "edit")!.onclick!();
    assertEquals(rig.byId.get("provname")!.value, "beta", "the editor is B's");
    assertEquals(check(), "", "and it carries NO result from A: this is the leak, in a test");

    // (4) B's own check names B, and only B.
    rig.byId.get("provverify")!.onclick!();
    await until("beta's answer", () => check().indexOf("B-ONE") !== -1, check, { timeoutMs: 5000 });
    assert(check().indexOf("A-ONE") === -1, "and A's answer is nowhere in it: " + check());

    // (5) AND GOING BACK TO ALPHA SHOWS NOTHING EITHER - a result is not remembered per row (see the note at
    // the top). This is the half that says what was CHOSEN rather than what happens to be empty.
    card(rig).no!.onclick!();
    findButton(rowFor("alpha"), "edit")!.onclick!();
    assertEquals(check(), "", "reopening an entry does not restore its earlier result");
  });
});

Deno.test("panel: an answer that lands after its editor has CLOSED is DROPPED, not drawn into the next one", async () => {
  // THE RESET ALONE IS NOT ENOUGH. A check's answer arrives over the network, so the editor can be GONE before
  // it lands - and the failure that causes is the reported one, one moment later. This press is held open and
  // released only after cancel has bumped the editor's number, which is the case provVerify's guard exists for.
  const a = await script("late-a.json", [{ final: "A-ONE" }]);
  await withServer(async (c) => {
    writeConfig({
      default: "alpha",
      providers: {
        alpha: { protocol: "scripted", model: a },
        beta: { protocol: "scripted", model: a },
      },
    }, { home: c.home });
    const cookie = await sessionCookie(c.home);
    let release = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const wire = async (url: string, init?: { method?: string; body?: string }) => {
      if (url.indexOf("/verify") !== -1) await gate;
      const res = await fetch("http://" + c.base + url, {
        method: init?.method ?? "GET",
        headers: {
          cookie,
          accept: "application/json",
          ...(init?.body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: init?.body,
      });
      let json: unknown = null;
      try {
        json = await res.json();
      } catch {
        /* the page reads status and reason only */
      }
      return { ok: res.ok, status: res.status, json: () => Promise.resolve(json) };
    };
    const rig = providerDom();
    const panel = runPanel(rig, wire);
    panel.drawProvider((await c.req("/apis/provider")).json);
    const rowFor = (name: string) =>
      rig.byId.get("provlist")!.children.map((li) => li.children[0]).find((r) =>
        r.getAttribute("data-name") === name
      )!;
    const check = () => rig.byId.get("provcheck")!.textContent;

    findButton(rowFor("beta"), "edit")!.onclick!();
    const press = panel.provVerify();
    // THE EDITOR GOES WHILE ITS ANSWER IS STILL OUT, and only then does the answer come back.
    card(rig).no!.onclick!();
    release();
    await press;
    assertEquals(check(), "", "the late answer was dropped rather than drawn");
    assertEquals(rig.byId.get("provform")!.hidden, true, "and the editor stayed closed");
  });
});

Deno.test("panel + api: a SAVE closes the editor, says WHAT it saved, and marks that row", async () => {
  // **A SAVE THAT LANDS RETURNS TO THE VIEW** - the file viewer's own rule - and the page used to write its
  // confirmation into a line INSIDE the form it had just hidden, so a save said nothing at all.
  //
  // AND THE LINE HAS TWO HALVES THAT ANSWER TWO DIFFERENT QUESTIONS (2026-10-21). The live call a save ends
  // with checks THE ENTRY IT JUST WROTE (`provider_api.ts` `save`), so beta's confirmation carries beta's own
  // answer; 'what do new sessions run on' is the STATE's answer, and this save was an edit, so it is still
  // alpha. Reading either half off the other one's field is what made this page say 'saved beta ... and that
  // one answered: A-ONE' - alpha's words under beta's row, with beta never called.
  const a = await script("save-closes-a.json", [{ final: "A-ONE" }]);
  const b = await script("save-closes-b.json", [{ final: "B-ONE" }]);
  await withServer(async (c) => {
    writeConfig({
      default: "alpha",
      providers: {
        alpha: { protocol: "scripted", model: a },
        beta: { protocol: "scripted", model: b },
      },
    }, { home: c.home });
    const cookie = await sessionCookie(c.home);
    const wire = (url: string, init?: { method?: string; body?: string }) =>
      fetch("http://" + c.base + url, {
        method: init?.method ?? "GET",
        headers: {
          cookie,
          accept: "application/json",
          ...(init?.body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: init?.body,
      }).then(async (res) => {
        let json: unknown = null;
        try {
          json = await res.json();
        } catch {
          /* the page reads status and reason only */
        }
        return { ok: res.ok, status: res.status, json: () => Promise.resolve(json) };
      });
    const rig = providerDom();
    const panel = runPanel(rig, wire);
    panel.drawProvider((await c.req("/apis/provider")).json);
    const rowFor = (name: string) =>
      rig.byId.get("provlist")!.children.map((li) => li.children[0]).find((r) =>
        r.getAttribute("data-name") === name
      )!;
    const check = () => rig.byId.get("provcheck")!.textContent;
    const line = () => rig.byId.get("provmsg")!.textContent;

    // AN EDIT OF THE ENTRY THAT DOES NOT RUN, with something already said inside the editor.
    findButton(rowFor("beta"), "edit")!.onclick!();
    typeInto(rig, "provmaxctx", "64000");
    rig.byId.get("provverify")!.onclick!();
    await until("beta's own check", () => check().indexOf("B-ONE") !== -1, check, {
      timeoutMs: 5000,
    });

    card(rig).go!.onclick!();
    await until("the save to land", () => line().indexOf("saved beta") === 0, line, {
      timeoutMs: 5000,
    });

    assertEquals(rig.byId.get("provform")!.hidden, true, "the editor CLOSED on a save that landed");
    assertEquals(check(), "", "and the editor's own line went with it");
    assertEquals(rowFor("beta").getAttribute("data-saved"), "1", "and the row it wrote is marked");
    // **EACH HALF IS ABOUT WHAT IT SAYS**: what runs is still ALPHA - this was an edit, so setDefault was
    // false - and the call was of BETA, the entry this save wrote.
    assertStringIncludes(line(), "new sessions still run on alpha", "and what runs is still named");
    assertStringIncludes(line(), "verified", "and the entry the save wrote answered");
    assertStringIncludes(
      line(),
      "B-ONE",
      "credited to BETA - the entry this save wrote, not the default it did not touch",
    );
    assert(
      line().indexOf("A-ONE") === -1,
      "and alpha's answer is nowhere in beta's confirmation: " + line(),
    );
    assert(
      line().indexOf("and that one answered") === -1,
      "nor is the old attribution, which credited beta with ALPHA's words: " + line(),
    );
    assertEquals(
      readConfig({ home: c.home }).providers.beta.maxContext,
      64000,
      "and the write itself landed",
    );
  });
});

Deno.test("provider api: a SAVE verifies the ENTRY IT WROTE — the file's default is not its answer", async () => {
  // THE CARD'S OWN ACCEPTANCE (t20261021-015002-90a9, 2026-10-21): two configured models, the DEFAULT HEALTHY
  // and the EDITED ONE BROKEN. Saving the broken one must report a FAILURE THAT NAMES THE BROKEN ONE - not
  // 'verified', and not an answer from the healthy one.
  //
  // WHAT WENT WRONG, because this test exists to hold a half-finished fix shut: `save` ended on
  // `running(config)`, which is the file's DEFAULT, and reached for the entry it had just written only when
  // there was no default at all. So with alpha healthy and beta edited, the last step called ALPHA and the
  // page drew alpha's health under beta's row - 'verified', about a model the person was not editing.
  // `verifyRoute` was fixed to the form's own entry on 2026-10-16; a write route is the same rule.
  //
  // BETA IS BROKEN WITH NO NETWORK: a `scripted:` model is a PATH to a JSON script, and a path with no file
  // behind it cannot be read - the factory refuses before anything is called, and says which path.
  const a = await script("save-verifies-a.json", [{ final: "A-ONE" }]);
  await withServer(async (c) => {
    const broken = join(c.home, "no-such-script.json");
    writeConfig({
      default: "alpha",
      providers: {
        alpha: { protocol: "scripted", model: a },
        beta: { protocol: "scripted", model: broken },
      },
    }, { home: c.home });

    // ONE: THE WIRE. An edit of the entry that does not run, sent as the page sends it (setDefault false).
    const put = await c.req("/apis/provider", {
      name: "beta",
      protocol: "scripted",
      model: broken,
      setDefault: false,
    });
    const answer = put.json as {
      saved?: boolean;
      status?: string;
      spec?: string;
      said?: string;
      reason?: string;
    };
    assertEquals(put.status, 200, put.body);
    // A SAVE THAT LANDS IS A SAVE, and a failed check does not undo it - that rule is older than this one.
    assertEquals(answer.saved, true, "the write landed");
    assertEquals(answer.status, "unverified", "BETA is what was called, and beta does not work");
    assertEquals(answer.spec, "beta:" + broken, "and the answer NAMES the entry it is about");
    assertStringIncludes(answer.reason ?? "", "no-such-script.json", "naming beta's own fault");
    assert(
      (answer.said ?? "").indexOf("A-ONE") === -1,
      "the healthy default was not what answered: " + JSON.stringify(answer),
    );
    assertEquals(readConfig({ home: c.home }).default, "alpha", "and the default did not move");

    // TWO: THE PAGE'S SENTENCE, over the same server - 'saved beta' followed by a FAILURE about beta, while
    // what new sessions run on is still named as alpha.
    const cookie = await sessionCookie(c.home);
    const wire = (url: string, init?: { method?: string; body?: string }) =>
      fetch("http://" + c.base + url, {
        method: init?.method ?? "GET",
        headers: {
          cookie,
          accept: "application/json",
          ...(init?.body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: init?.body,
      }).then(async (res) => {
        let json: unknown = null;
        try {
          json = await res.json();
        } catch {
          /* the page reads status and reason only */
        }
        return { ok: res.ok, status: res.status, json: () => Promise.resolve(json) };
      });
    const rig = providerDom();
    const panel = runPanel(rig, wire);
    panel.drawProvider((await c.req("/apis/provider")).json);
    const line = () => rig.byId.get("provmsg")!.textContent;
    const rowFor = (name: string) =>
      rig.byId.get("provlist")!.children.map((li) => li.children[0]).find((r) =>
        r.getAttribute("data-name") === name
      )!;
    findButton(rowFor("beta"), "edit")!.onclick!();
    assertEquals(rig.byId.get("provmodel")!.value, broken, "the editor holds the broken model");
    card(rig).go!.onclick!();
    await until("the save to land", () => line().indexOf("saved beta") === 0, line, {
      timeoutMs: 5000,
    });
    assertStringIncludes(
      line(),
      "not verified",
      "a save of a broken entry says so in the list's line",
    );
    assertStringIncludes(line(), "new sessions still run on alpha", "and what runs is still named");
    assertStringIncludes(line(), "no-such-script.json", "the failure names beta's own fault");
    assertStringIncludes(
      rowText(rowFor("beta")),
      "no-such-script.json",
      "and the row the save wrote names the model that entry holds",
    );
    assert(
      line().indexOf("A-ONE") === -1,
      "and the healthy default's answer is nowhere in it: " + line(),
    );
    assert(
      line().indexOf("and that one answered") === -1,
      "nor is any answer attributed to another entry: " + line(),
    );
  });
});

Deno.test("provider api: the route that named a key variable is GONE, and its siblings are not", async () => {
  await withServer(async (c) => {
    // THE OWNER'S RULING OF 2026-10-17, kept as a test because this is the kind of deletion that creeps
    // back: `POST /apis/provider/key` named the environment variable a key lives in, and NOTHING in the tree
    // called it - its only mentions were this list's own absence, `routes.ts`'s allow-list and its handler.
    // The rule the ruling rests on: a route with no caller today is deleted and added back when a caller
    // exists, because 'a route that nothing calls is not a seam, it is a surface with nobody looking at it'.
    const posted = await c.req("/apis/provider/key", { name: "one", keyEntry: "SOME_API_KEY" });
    assertEquals(
      posted.status,
      404,
      "the route is not part of the surface any more: " + posted.body,
    );
    // AND NOT BY METHOD, which is the difference between deleting a route and changing one. A path the
    // module still knows answers a wrong method with its own 405; a deleted path has no method at all, so
    // the deletion cannot be undone by somebody sending the verb it used to take.
    assertEquals(
      (await c.req("/apis/provider/key")).status,
      404,
      "not a 405: the path left the surface",
    );
    assertEquals(
      (await c.req("/apis/provider/delete")).status,
      405,
      "a sibling that STAYED answers a wrong method, which is what makes the 404 above mean something",
    );
    // AND THE REST STILL ANSWER, because the allow-list in `routes.ts` is spelled out and a deletion in it
    // is how a route dies silently (the failure that file's own comment records happening once already).
    assertEquals((await c.req("/apis/provider")).status, 200);
    assertEquals(
      (await c.req("/apis/provider/verify", {})).status,
      400,
      "still reachable, refusing its own way",
    );
  });
});

Deno.test("provider api: an entry whose pii name has NO VALUE says so, in the panel's words — and the page can fix it", async () => {
  // **ONE NOTICE, IN THE PAGE'S WORDS** (card t20261108-160706-4711): the
  // entry names a pii entry this machine has no value for, so a session would be called with whatever
  // resolution fell through to and answer `401 Token is invalid`. It names the pii entry and the fix - the
  // key box on this page, or `loom pii add NAME KEY` - and it says no `keyEntry` mechanism and no restart.
  const VAR = "LOOM_PROVIDER_PAGE_MISSING_KEY";
  await withServer(async (c) => {
    writeConfig({
      default: "silicon:some-model",
      providers: {
        silicon: {
          protocol: "openai",
          model: "some-model",
          baseUrl: "https://api.siliconflow.com/v1",
          keyEntry: VAR,
        },
      },
    }, { home: c.home });
    let state = (await c.req("/apis/provider")).json as Record<string, unknown>;
    const notices = state.notices as string[];
    assertEquals(notices.length, 1, "the notices lane names it once: " + JSON.stringify(notices));
    assertStringIncludes(notices[0], VAR);
    assertStringIncludes(notices[0], "~/.loom/pii.json");
    assertStringIncludes(notices[0], "loom pii add " + VAR + " <your key>");
    assert(!notices[0].includes("keyEntry"), "product words only: " + notices[0]);
    assert(
      !notices[0].includes("start loombot"),
      "no restart: a pii value is read fresh per provider",
    );
    // AND WITH THE VALUE IN THE PII LIST, THE LANE IS EMPTY - AND NO RESTART WAS NEEDED: the next provider
    // built reads the list as it stands.
    assertEquals(addPii(VAR, "sk-present-0123456789", piiPath(c.home)!).code, 0);
    state = (await c.req("/apis/provider")).json as Record<string, unknown>;
    assertEquals((state.notices as string[]).length, 0, "a machine that has it says nothing");
    clearProviderRegistry();
  });
});

Deno.test("provider api: a key typed on the page is WRITTEN TO THE PII LIST FIRST, and the config names it", async () => {
  // **THE WHOLE PATH, END TO END**: the key row's 'add new…' sends the name and the value; the route
  // writes `~/.loom/pii.json` (`addPii`, 0600) and only then the config's `keyEntry` - so the config holds a
  // pii NAME and never a value, the pii entry is NOT agent-usable (`agent: false`), and the NEXT provider the
  // sessions build reads the new key with NO restart.
  const KEY = "PAGE_SAVED_KEY";
  const VALUE = "sk-page-typed-0123456789";
  await withServer(async (c) => {
    const saved = await c.req("/apis/provider", {
      protocol: "openai",
      name: "theirs",
      model: "m-1",
      baseUrl: "http://" + c.base + "/v1",
      keyEntry: KEY,
      keyValue: VALUE,
    });
    assertEquals(saved.status, 200, saved.body);
    // THE CONFIG: the name, and not the value anywhere in the file.
    const entry = readConfig({ home: c.home }).providers.theirs;
    assertEquals(entry.keyEntry, KEY);
    assert(!JSON.stringify(entry).includes(VALUE), "the value reached the config: " + saved.body);
    // THE PII LIST: the value, at 0600, and NOT `agent: true` - a model key is never handed to the agent.
    const entries = piiRead(piiPath(c.home)!);
    assertEquals(entries.map((e) => e.name), [KEY]);
    assertEquals(entries[0].literal, VALUE);
    assertEquals(entries[0].agent === true, false, "a provider key must not be agent-usable");
    assertEquals(((await Deno.stat(piiPath(c.home)!)).mode ?? 0) & 0o777, 0o600);
    // THE ANSWER: the pii projection NAMES it with a shape and no value, and the key resolves as `pii`.
    assert(!saved.body.includes(VALUE), "the save's own answer carries the key back");
    // THE ANSWER WRAPS THE NEW STATE (`saved.state`), which is what the page draws its second paint from.
    const state = (saved.json as {
      state: {
        key: { set: boolean; source: string; entry?: string };
        pii: { name: string; shapes: string[] }[];
      };
    }).state;
    assertEquals(state.key.set, true);
    assertEquals(state.key.source, "pii");
    assertEquals(state.key.entry, KEY);
    const row = state.pii.find((p) => p.name === KEY);
    assert(
      row !== undefined,
      "the saved name is in the list the page draws: " + saved.body.slice(0, 300),
    );
    assert(row!.shapes.length > 0, "and it has a shape to show, not a value");
    assert(!JSON.stringify(state.pii).includes(VALUE), "the pii projection carries the value");
    // NO RESTART: the registry this server loaded on that save resolves the key NOW.
    const { loadConfig, resolveKey } = await import("../loom/providers/config.ts");
    const config = loadConfig({ home: c.home });
    assertEquals(resolveKey(config.providers.theirs, "openai").value, VALUE);
  });
});

Deno.test("provider api: a value typed for an EXISTING pii name REPLACES it in place, and an empty one keeps it", async () => {
  const KEY = "PAGE_EXISTING_KEY";
  await withServer(async (c) => {
    assertEquals(addPii(KEY, "sk-the-old-value-0123456789", piiPath(c.home)!).code, 0);
    // EMPTY VALUE BOX (no keyValue in the body): the name is pinned on the entry and the pii value is KEPT.
    const kept = await c.req("/apis/provider", {
      protocol: "openai",
      name: "theirs",
      model: "m-1",
      baseUrl: "http://" + c.base + "/v1",
      keyEntry: KEY,
    });
    assertEquals(kept.status, 200, kept.body);
    assertEquals(readConfig({ home: c.home }).providers.theirs.keyEntry, KEY);
    assertEquals(piiRead(piiPath(c.home)!)[0].literal, "sk-the-old-value-0123456789");
    // A VALUE TYPED FOR THE NAME THAT IS ALREADY THERE: one entry, the new value, no duplicate.
    const replaced = await c.req("/apis/provider", {
      protocol: "openai",
      name: "theirs",
      model: "m-1",
      baseUrl: "http://" + c.base + "/v1",
      keyEntry: KEY,
      keyValue: "sk-the-new-value-9876543210",
    });
    assertEquals(replaced.status, 200, replaced.body);
    const entries = piiRead(piiPath(c.home)!);
    assertEquals(entries.map((e) => e.name), [KEY], "a replacement must not add a second entry");
    assertEquals(entries[0].literal, "sk-the-new-value-9876543210");
    assert(!replaced.body.includes("sk-the-new-value-9876543210"), "the answer carries the value");
    assertEquals(
      (replaced.json as { state: { key: { set: boolean; source: string } } }).state.key.source,
      "pii",
    );
  });
});

Deno.test("provider api: a key SAVED THROUGH THE FORM IS NEVER agent: true, whatever the entry had", async () => {
  // **A MODEL KEY IS NEVER HANDED TO THE AGENT'S CODE** (`loombot/pii_api.ts` refuses the flag on such a
  // name; this route writes the value with the flag OFF). A name that was marked agent: true by hand before
  // the entry pointed at it is cleared by the save, and a brand-new one is added without the flag.
  const KEY = "FORM_KEY_AGENT";
  await withServer(async (c) => {
    const at = piiPath(c.home)!;
    assertEquals(addPii(KEY, "sk-was-agent-marked-0123456789", at, true).code, 0);
    assertEquals(piiRead(at)[0].agent, true, "the fixture must start marked");
    const saved = await c.req("/apis/provider", {
      protocol: "openai",
      name: "theirs",
      model: "m-1",
      baseUrl: "http://" + c.base + "/v1",
      keyEntry: KEY,
      keyValue: "sk-saved-through-the-form-9876543210",
    });
    assertEquals(saved.status, 200, saved.body);
    assertEquals(
      piiRead(at)[0].agent,
      undefined,
      "a key saved through the form stayed agent: true",
    );
    assertEquals(piiRead(at)[0].literal, "sk-saved-through-the-form-9876543210");
    // A NAME THE LIST DID NOT HOLD IS ADDED, with no flag.
    const fresh = await c.req("/apis/provider", {
      protocol: "openai",
      name: "theirs2",
      model: "m-1",
      baseUrl: "http://" + c.base + "/v1",
      keyEntry: "FORM_KEY_NEW",
      keyValue: "sk-a-brand-new-key-0123456789",
    });
    assertEquals(fresh.status, 200, fresh.body);
    const added = piiRead(at).find((e) => e.name === "FORM_KEY_NEW");
    assert(added !== undefined, "the new key was not stored");
    assertEquals(added!.agent, undefined, "a new key through the form was added agent: true");
  });
});

Deno.test("provider api: a REFUSED key writes NO config - the refusal is the answer, and the file is untouched", async () => {
  await withServer(async (c) => {
    const path = configPath(c.home)!;
    // A NAME THE PII LIST REFUSES (a space cannot go inside `[[masked <name>]]`), so `addPii` returns its
    // refusal and the route answers with it - BEFORE `writeConfig` is ever reached. (A short VALUE is NOT a
    // refusal: it is stored and simply not masked.)
    const refused = await c.req("/apis/provider", {
      protocol: "openai",
      name: "theirs",
      model: "m-1",
      baseUrl: "http://" + c.base + "/v1",
      keyEntry: "bad name",
      keyValue: "sk-long-enough-0123456789",
    });
    assertEquals(refused.status, 400, refused.body);
    const why = (refused.json as { reason?: string }).reason ?? "";
    assert(why.length > 0, "the refusal says why: " + refused.body);
    assertStringIncludes(why, "is not a name");
    assertStringIncludes(why, "Nothing was written");
    // THE CONFIG WAS NOT WRITTEN: there is no file, and not one entry behind it.
    const exists = await Deno.stat(path).then(() => true).catch(() => false);
    assertEquals(exists, false, "a refused key wrote the config file: " + refused.body);
    // AND THE PII LIST DID NOT TAKE IT EITHER.
    assertEquals(piiRead(piiPath(c.home)!).length, 0);
    // THE CONTROL: the SAME body with a value the list accepts writes both.
    const ok = await c.req("/apis/provider", {
      protocol: "openai",
      name: "theirs",
      model: "m-1",
      baseUrl: "http://" + c.base + "/v1",
      keyEntry: "PAGE_REFUSED_KEY",
      keyValue: "sk-long-enough-0123456789",
    });
    assertEquals(ok.status, 200, ok.body);
    assertEquals(readConfig({ home: c.home }).providers.theirs.keyEntry, "PAGE_REFUSED_KEY");
  });
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
