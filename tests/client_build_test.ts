/**
 * THE RELAY CLIENT'S DOCUMENT NAMES THE LIBRARY THAT TYPESETS ITS MATHEMATICS, BESIDE ITSELF.
 *
 * WHY THIS TEST EXISTS. The relay client's document and the machine's own page are built from the SAME
 * `client/` modules and render markdown with the SAME renderer, and one line of that renderer reads a free
 * global: `client/katex.js` is `typeof katex === "undefined" ? null : katex`. The machine's page declares it
 * (`loombot/page_assets.ts` `BEFORE`: a file of its own, ahead of the page's script). The relay's build did
 * NOT, and nothing said so -- the document was well-formed, its bundle contained `mathInto` and
 * `renderToString`, and every formula arrived on screen as its own LaTeX source. Measured on the DEPLOYED
 * client in a real browser 2026-10-19 (card t20261019-055040-ef88): `.katex` 0, `<math>` 0, the money test
 * this file also guards was accidentally passing for the wrong reason -- the maths was never parsed at all.
 *
 * AND IT GUARDS THE SETTINGS VIEW TOO (card t20261019-055724-c662): this build makes ONE document, that
 * document carries the view the model control opens in place of a settings page this edge cannot serve, the
 * view's markup is the SAME bytes the machine's own settings page serves, and the device controls are not
 * in either the document or the bundle - which is how "the relay client cannot kick loombot's paired devices"
 * is a fact rather than a promise.
 *
 * AND SINCE 2026-10-19 IT GUARDS THE SPLIT ITSELF (card t20261019-050119-d344), which is the largest
 * change this build has had: THE PAGE'S OWN SCRIPT AND SHEET ARE FILES OF THEIR OWN NOW, named by the
 * hash of their bytes, and the document is markup that names them. The document is served `no-cache` and
 * re-fetched on EVERY navigation, so the 247 KB it used to carry was paid on every session switch; the
 * two files are served `immutable` for a year (`loom-hq` `apps/loom-relay/assets/_headers`) and are paid
 * for once. What that costs is one place the account's origin may NOT live: a hashed file is cached for a
 * year, so a byte of it that named a deployment's account could never be corrected - the origin is a LINE
 * IN THE DOCUMENT (`relay/peer/account_origin.ts`), and THIS FILE IS THE GREP that keeps it out of the
 * hashed files.
 *
 * SO THE ASSERTIONS ARE ABOUT A NAME AND A PLACE, not about a library that happens to exist somewhere:
 *
 *   the bytes     are KaTeX's own, byte for byte the ones `loombot/web_katex_js.ts` builds
 *   the name      is the hash of those bytes, so the file and the URL cannot disagree about what it is
 *   the URL       is BESIDE the document, in the directory the edge serves
 *   the place     is BEFORE the page's own script, which is a module and runs after the document is parsed
 *   the sameness  is named by TWO homes: the machine's artifact carries the same hash - and the same is
 *                 asserted for the SHEET, which this build and the machine's serve as the same bytes
 *   the origin    is in the document ONCE and in NONE of the three hashed files
 *
 * The last one of those is the cheap proof that the two clients cannot drift into two different KaTeX:
 * one hash function, one set of bytes, and a hash in the name on both sides.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { remoteClient, SHARED_ASSET_PREFIX } from "../tools/client_build.ts";
import { hashOf, withoutComments } from "../tools/page_build.ts";
import { MODEL_SECTION } from "../shared/settings_view.ts";
import { KATEX_JS, KATEX_PATH } from "../loombot/web_katex_js.ts";
// THE ADDRESS THE RELAY DOCUMENT IS BUILT FOR, read from the module that declares it, so the grep below
// and the build cannot disagree about which origin has to be absent from the hashed files.
import { DEFAULT_ACCOUNT_ORIGIN } from "../loombot/account.ts";
import ARTIFACT from "../loombot/page_assets.json" with { type: "json" };

/** How many times a needle occurs: the idiom `splitDocument` counts with, so two checks count alike. */
const countOf = (s: string, needle: string) => s.split(needle).length - 1;

Deno.test("the relay client: the document names its script, its sheet and KaTeX, and holds the account slot", async () => {
  const built = await remoteClient();
  const doc = built.documents.session;
  // THE DOCUMENT ENDS ONCE IN THIS BUILD TOO (2026-10-19, card t20261019-091518-e8a3): `PAGE` is the one
  // source both builds read, so the doubled tail that reached `loombot/page_assets.json` reached
  // `apps/loom-relay/assets/client/index.html` with it, and `loom-hq` COMMITS that file. There is no copy
  // of it in this repo and `loom-hq` is a second repository, so the document THIS build produces is the
  // only thing on this side that can pin it -- which is exactly what the assertion below is for.
  assertEquals(countOf(doc, "</body>"), 1, "the relay document closes its body more than once");
  assertEquals(countOf(doc, "</html>"), 1, "the relay document closes the document more than once");
  assert(
    doc.endsWith("</body></html>"),
    "the relay document does not end on its tail: " + doc.slice(-60),
  );
  const lib = built.libs.katex;
  assert(lib !== undefined, "the relay client's build carries no library at all");

  // THE BYTES ARE THE VENDORED FILE, through the one builder both homes read.
  assertEquals(lib.source, KATEX_PATH, "the library must come from the vendored file");
  assertEquals(
    lib.text,
    KATEX_JS,
    "the relay client's library is not the bytes loombot/web_katex_js.ts builds",
  );
  assertStringIncludes(lib.text, "__domTree", "the library's own bytes are in that file");

  // **THE NAME IS STABLE; THE HASH IS THE VALIDATOR** (2026-12-12, card d2a8). This asserted that the file's
  // name carried the hash of its own bytes, which is what made `immutable` honest. Both facts moved: the name is
  // `katex.js`, and the bytes are the ETag the edge sends with it - one mechanism for every asset on every
  // surface, and the reason a document loom did not build can name this file at all.
  // THE LIBRARY IS UNDER `/assets/` NOW (2026-12-18): the daemon serves the same `katex.js` at the same URL.
  assertEquals(lib.url, SHARED_ASSET_PREFIX + lib.asset, "the URL is the file, under the prefix");
  assertEquals(lib.asset, "katex.js", "the relay client's library name is not the stable one");
  assertEquals(
    await hashOf(lib.text),
    await hashOf(KATEX_JS),
    "the relay client's library is not the bytes the build produces, so its validator would lie",
  );
  assertEquals(
    lib.asset,
    "katex.js",
    "the two homes name the same stable file -- a hashed name here would be a second answer to what the file is",
  );

  // THE PLACE: after the document's own markup, before the page's script, which is a module -- so a classic
  // script written first has always run first (`loombot/page_assets.ts` `BEFORE` argues it at length).
  assertStringIncludes(
    doc,
    '<script src="' + lib.url + '"></script>',
    "the relay client's document does not name the library",
  );
  const at = doc.indexOf(lib.url);
  assert(
    at > doc.indexOf("</head>"),
    "the library is named inside the document's own markup",
  );
  // THE PAGE'S OWN SCRIPT, WHICH IS A FILE TOO NOW (2026-10-19, card t20261019-050119-d344): the document
  // carries the build's own `<script type="module">` tag with a `src` on it, so it is still a MODULE -
  // which is what makes the page's code run AFTER the document is parsed, and what every element the page
  // reaches for depends on. A classic script with a `src` would run at parse time, where half the page
  // does not exist yet.
  const script = built.files.script;
  const pageScript = doc.indexOf('<script src="' + script.url + '"');
  assert(pageScript > 0, "the relay client's document does not name its own script");
  assertStringIncludes(
    doc.slice(pageScript, doc.indexOf(">", pageScript)),
    'type="module"',
    "the page's own script tag is not a module any more",
  );
  assert(
    at < pageScript,
    "the library is named AFTER the page's own script, which is a module: it would declare nothing",
  );

  // THE STYLESHEET, WHICH IS THE OTHER HALF OF WHAT THE DOCUMENT USED TO CARRY (card
  // t20261019-050119-d344). It is a LINK and not a `<style>` element: the sheet is a hashed file now, and
  // the link stands where the element used to.
  const style = built.files.style.product;
  assertStringIncludes(
    doc,
    '<link rel="stylesheet" href="' + style.url + '">',
    "the relay client's document does not name its own stylesheet",
  );
  assertEquals(doc.includes("<style>"), false, "the document still carries a style element");

  // AND THE NAME OF EACH FILE IS THE HASH OF ITS OWN BYTES, which is what lets a year-long `immutable`
  // cache be honest rather than a promise about tomorrow's deploy (`loom-hq` `apps/loom-relay`
  // `assets/_headers` is the rule that serves them that way). THE TWO HOMES AGREE ABOUT THE SHEET, byte for
  // byte and hash for hash, exactly as they do about KaTeX: one source (`shared/web_page_html.ts`), one
  // minifier (`page_build.ts` `minifyStyle`), one hash function.
  // THE PANEL SCRIPT IS `/assets/panel.js` NOW (2026-12-18): the same URL the daemon serves its own build at.
  assertEquals(
    script.url,
    SHARED_ASSET_PREFIX + script.asset,
    "the URL is the file, under the prefix",
  );
  // `/assets/panel.js` IS THE STABLE NAME NOW (2026-12-18): the daemon serves its own build of the same source at
  // the same URL, so the two origins name one thing one way.
  assertEquals(
    script.asset,
    "panel.js",
    "the script's name is not the stable one every surface uses",
  );
  assertEquals(
    style.url,
    SHARED_ASSET_PREFIX + style.asset,
    "the URL is the file, under the prefix",
  );
  for (const [name, sheet] of Object.entries(built.files.style)) {
    assertEquals(
      sheet.asset,
      name + ".css",
      name + ": the sheet's name is not the stable one every surface uses",
    );
  }
  assertEquals(script.text, built.scripts.app, "the file is not the bundle this build made");
  // **THE EDGE SERVES THE TWO SHEETS THE DAEMON DOES** (2026-12-05): `product.css` and `panel.css`, each its
  // own file with its own hash. The edge's copy and the daemon's are the same bytes or this page and the
  // daemon's page would be drawn differently under one address.
  for (const name of ["product", "panel"] as const) {
    const sheet = built.files.style[name];
    assertEquals(
      sheet.text,
      ARTIFACT.css[name].text,
      name + ": the two homes serve two different sheets for the same page -- they have drifted",
    );
    assertEquals(
      sheet.asset,
      name + ".css",
      name + ": the two homes name the same sheet two different ways -- they have drifted",
    );
  }

  // *** THE ACCOUNT ORIGIN IS OUT OF THE HASHED FILES AND IN THE DOCUMENT (card t20261019-050119-d344). ***
  //
  // THIS IS THE ASSERTION THE WHOLE SPLIT RESTS ON. The address of the account service is a fact of a
  // DEPLOYMENT, and a hashed file is the one place it may not live: the bundle is served `immutable` for a
  // year, so a byte of it that named a local rig's account would be a byte every browser kept - and a
  // bundle that named PRODUCTION is what sent a locally-built client's ticket to an account that had not
  // signed it (measured 2026-10-18). So it is a LINE, and this test is the grep: none of the three hashed
  // files contains it, and the document contains it exactly once.
  const origin = JSON.stringify(DEFAULT_ACCOUNT_ORIGIN);
  for (
    const [what, text] of [["script", script.text], ["sheet", style.text], ["katex", lib.text]]
  ) {
    assertEquals(
      text.includes(origin),
      false,
      "the account origin is inside the hashed " + what +
        ": it can never be cached, and it can never move",
    );
  }
  assertStringIncludes(
    doc,
    "globalThis.LOOM_ACCOUNT_ORIGIN=" + origin,
    "the document does not carry the account slot the hashed files depend on",
  );
  assertEquals(
    doc.split("LOOM_ACCOUNT_ORIGIN").length - 1,
    1,
    "the document carries the account-origin line more than once, so there is no one slot to fill",
  );

  // AND THERE IS EXACTLY ONE DOCUMENT, WHICH IS THE PAGE THIS BUILD MAKES (2026-10-19, card
  // t20261019-055724-c662). It used to build three - session, `home` and `settings` - and the edge serves
  // ONE: `loom-hq` `apps/loom-relay/build.ts` writes `documents.session` to the only document in its asset
  // directory, and its own test refuses a second `.html` beside it. The two nothing served are GONE, and
  // what replaced the one that mattered is the settings view below.
  assertEquals(
    Object.keys(built.documents),
    ["session"],
    "the relay build is making a page nothing on this edge serves",
  );

  // **THE SETTINGS PAGE IS IN THIS DOCUMENT, INSIDE THE DRAWER** (2026-11-24): the RELAY CLIENT's `Settings ›` row
  // opens it in place, because this origin has no settings page to walk to (its `/settings` is the URL rule's 404 -
  // see `apps/loom-relay/tests/relay_migration_test.ts`). It used to be a sheet appended after the scrim
  // (`#settingsview`, `viewscrim`); it is a full-screen view now, top-level in the body, so it is a SIBLING of the panel
  // and there is no scrim, no card and no close control anywhere in this build either.
  assertStringIncludes(
    doc,
    '<div id="settingspage" class="settingspage" hidden>',
    "the relay client's document carries no settings page",
  );
  assertStringIncludes(
    doc,
    '<div id="panelroot">',
    "the drawer has no page of its own for the settings page to swap back to",
  );
  assert(
    !doc.includes("viewscrim") && !doc.includes("viewclose") && !doc.includes("settingsnav"),
    "the relay client's document still carries the sheet's scrim, close button or nav rows",
  );
  // AND THE SENSITIVE BLOCK IS HERE TOO, drawn from `/apis/pii` over the tunnel like the model's list: the file it
  // edits is the machine's, and the phone is reading that machine.
  assertStringIncludes(
    doc,
    'id="settingssensitive"',
    "the sensitive block is not in the edge's page",
  );
  // **AND THE BOX THE VALUE IS TYPED INTO IS A PLAIN ONE** (the owner, 2026-11-29, reversing the 2026-11-24 rule
  // above it): masking defends against a shoulder, and it costs a typo in the one field where a typo is SILENT and
  // PERMANENT - a value entered with one wrong digit never masks anything, and nothing tells the person. He types his
  // own number on his own machine. What still never appears is a SAVED value: the list draws shapes, and that rule is
  // untouched.
  assert(
    doc.includes('id="piivalue" class="provfield" type="text"') &&
      doc.split('type="password"').length - 1 === 1 &&
      doc.includes('id="provkeyvalue" class="provfield" type="password"'),
    "the sensitive value box has to be a field a person can read back; the document's ONE password field is " +
      "the model form's key box",
  );

  // **AND THE ROW IS NOT IN THE DOCUMENT A HOME-SCREEN APP RUNS AT ALL** (owner's decision, 2026-11-24). It
  // used to be the door to the account page, then the state word and the dot with it - and all three are gone,
  // because the row IS one press and a phone holds neither credential that could authorise one
  // (`shared/account_line.ts` `accountBlock`'s `onRelay`). This build draws the row for a PHONE, so what it
  // writes into the slot is nothing - and the account origin it is handed is not drawn anywhere either.
  assert(
    !doc.includes("acctlink") && !doc.includes("acctstate") && !doc.includes("accthost"),
    "the relay client's document still carries the deleted row: " + doc.slice(0, 400),
  );
  assert(
    !doc.includes("acctrow") && !doc.includes('id="acctline"'),
    "and it carries no press either: a phone cannot make one",
  );
  // **AND THE SLOT HOLDS THE PHONE'S OWN ROW** (the owner, 2026-11-26): the account's address and the way back to the
  // servers page - `/`, on the origin this document is served from (2026-11-27: `relay.loombot.ai/` answers
  // `<title>Your servers - loom</title>`), which is why a phone can no longer be trapped in one machine's panel. It is
  // the same `.open` as every other row of the drawer and it RESERVES NO LEADING CELL (the owner, 2026-11-27, from his
  // own screenshot: the address began further right than the `Settings` under it), so the drawer's three words line up
  // at the row's own padding. WHAT MUST NOT BE IN IT is the local client's row (asserted above): that one is a press on
  // the MACHINE, and a phone holds neither credential that could authorise one. AND NO MARK LEADS IT (the dot broke the
  // column AND read grey mid-conversation, when the page arriving is itself the proof that the machine can be reached).
  assert(
    doc.includes('<a id="acctgo" class="open acctgo" href="/"><span id="acctmail"'),
    "the phone's row does not go to the servers page on its own origin, with no cell in front of it: " +
      doc.slice(0, 400),
  );
  assert(
    !doc.includes('<a id="acctgo" class="open acctgo" href="/"><span class="rowglyph"'),
    "the phone's row still reserves the leading cell its dot sat in",
  );
  assert(!doc.includes("acctdot"), "the phone's row still carries a reachability dot");
  // **AND IT LEADS WITH THE PHONE, THEN THE WORD** (the owner, 2026-12-02): every boxed row of the drawer leads with
  // a mark, so this row's is the drawing the machine's row carries, and the word a phone reads before an address
  // arrives follows it.
  assert(
    doc.includes('id="acctmail" class="rowtext acctmail"><svg class="rowicon"') &&
      doc.includes(">account</span>"),
    "the phone's row has no mark and no word to say before an address arrives",
  );
  // AND NO SLOT SHIPS AS A TOKEN, which is the state this row was in for a day: the address used to be a hole the
  // EDGE filled per request, and the edge cannot - it holds no session - so the hole always shipped empty.
  assert(!doc.includes("{{"), "a build-time slot shipped unfilled in the relay client's document");
  // AND THE ADDRESS IS STILL ASKABLE FROM THE BYTES THIS BUILD SHIPS: the one place an email exists is the account
  // service's `GET /apis/servers` (`account_email`), which is what `client/panel.js` asks for with the phone's own
  // cookie. A minified bundle keeps a string literal, so this is a check on the shipped file and not on a source.
  assertStringIncludes(
    script.text,
    "account_email",
    "the relay client's bundle cannot read an address off the account service",
  );
  // AND IT SHIPS CLOSED, by the `hidden` attribute, which the stylesheet restates for this id because
  // `.settingspage` sets a display (shared/web_panel_css.ts; the same trap `.modelscrim` names) - that restatement
  // is what tests/web_test.ts's [hidden] table pins.
  // THE MODEL SECTION IN IT IS THE ONE THE MACHINE'S OWN SETTINGS PAGE CARRIES, byte for byte: one
  // definition, in `shared/settings_view.ts`, interpolated by `tools/page_build.ts` on the local side
  // and by this build here. A second copy of that markup is how the two homes would come to disagree about
  // what a provider form is. (The comments are stripped on both paths - `withoutComments` - so the bytes
  // compared here are the ones a browser gets.)
  assertStringIncludes(
    doc,
    withoutComments(MODEL_SECTION),
    "the relay client's settings view is not the markup the local settings page serves",
  );
  // AND THE DEVICES ARE NOT IN IT, which is the answer to the one caveat in that decision: revoking a
  // paired device is the MACHINE's act, and this build has no device UI at all - `LOOM_CAPS_DEVICES` folds
  // the whole section out of the bundle, so what `settingsdevices` names here is a CSS rule and not a
  // control. The route is unreachable from this page's bytes rather than merely undrawn.
  // **AND THE WAY OUT OF THAT SHEET IS THIS EDGE'S OWN ADDRESS** (`platform.relay.js` `appAddress`): closing a
  // settings ADDRESS is a navigation, because the address is a place, and `/client/` is this host's one
  // document - `/\` is the MACHINE's answer and the machine is not this client (`platform.js`). The string is
  // in the served bytes, which is where a person's click would land.
  assertStringIncludes(
    script.text,
    "/client/",
    "the relay client's bundle does not know where its own app is",
  );
  // **AND THE STRING CHECK IS PROVED LIVE BEFORE IT IS BELIEVED** (2026-11-08, and the word fixed 2026-11-11):
  // the bundle DOES name one account route - the Connect press's `POST /apis/servers/<id>/use`, which mints a
  // phone for THIS server and is not a device control - so "no `/apis/servers`" is not the right question and
  // never was: every machine verb moved under `/apis/` on 2026-11-08 (card t20261108-195036-075d), and the
  // owner ruled the product's noun is SERVER on 2026-11-11, so the route it names moved with it. What must not
  // be reachable is the LIST and the KICK, and the two identifiers the section would need.
  assert(
    script.text.includes("/apis/servers/"),
    "the client lost the Connect press's route, so the check below would pass over nothing",
  );
  assert(
    !script.text.includes("/revoke"),
    "the relay client's bundle carries a revoke: " +
      script.text.slice(script.text.indexOf("/revoke") - 80, script.text.indexOf("/revoke") + 40),
  );
  for (const gone of ['id="settingsdevices"', 'id="devlist"', "/apis/devices/revoke"]) {
    assertEquals(
      doc.includes(gone) || script.text.includes(gone),
      false,
      "the relay client can reach a device control: " + gone,
    );
  }

  // AND THE DOCUMENT CARRIES NEITHER OF THEM, which is the whole of what this card changed: a document
  // with the bundle inside it is the 267,700-byte re-download a session switch used to pay (measured on
  // the deployed client), and the two files together are 247 KB of what it was. The document is now a
  // document: markup, the account's line, two file names.
  assertEquals(
    doc.includes(script.text),
    false,
    "the document carries its own bundle as well as naming it",
  );
  assert(
    doc.length < script.text.length,
    "the document is not smaller than the script it names, which was the point",
  );
  assertStringIncludes(script.text, "mathInto", "the session script is not the built bundle");
});
