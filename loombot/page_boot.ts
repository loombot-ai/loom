// THE PER-REQUEST PARTS OF A PAGE SCRIPT: the two lines a document writes AHEAD of a page's file.
//
// Its own small module, apart from the client's code (`client/panel.js`), for the reason it always had:
// loombot's server needs these functions on every request, and importing the client's modules from here would
// put the authored script -- and its prose -- into the daemon, where only what the build produced
// (`loombot/page_assets.json`) is served.
//
// WHAT LEFT THIS FILE WITH THE MOVE (2026-10-15), and where each job went:
//
//   `withoutBootLines`  the boot lines used to be MARKER TEXT inside the assembled script, and this cut
//                       them out before the minifier ran -- because a file that declared
//                       `var PANEL_BOOT = null` would overwrite what the page had written. The client's
//                       code does not declare them any more: `client/boot.js` READS them, and a read cannot
//                       overwrite anything. There is nothing left to cut, so the function and its two
//                       markers are gone.
//   `stripDevOnly`      the dev-only region used to be cut out of the text per request, and the daemon had
//                       to hold both halves to do it. It is a BUILD-TIME constant now
//                       (`LOOM_DEV_ONLY`, `tools/page_build.ts` `defines`): the release's bytes never
//                       contain the region, so no server can hand it out, which is the property the cut
//                       existed for.
//
// What is left is what a REQUEST decides -- the two values -- and the escaping that keeps the value from
// ending the script element it is written into.

/**
 * THE LINE THE FIRST PAINT IS WRITTEN INTO, spelled once here and once in the client (`client/boot.js`,
 * which reads it). The two spellings are a contract, and `tests/loombot_page_assets_test.ts` serves a page
 * and reads the line back out of it.
 */
const PANEL_BOOT = "var PANEL_BOOT = null;";

/**
 * THE PANEL'S FIRST PAINT, as the line a page carries: the session rows as JSON, drawn before any fetch.
 *
 * **Why a page needs this at all.** A panel row is a real `<a href="/session/<id>">` — deliberately, so cmd-click,
 * middle-click and bookmarking work — so clicking one is a full document load. `#wslist` is empty in the
 * markup, and until 2026-09-25 the panel only appeared when `refreshPanel`'s `await fetch('/apis/sessions')`
 * came back: for that round trip you were looking at an empty sidebar with just the "new session" button,
 * which is the flash, and the lag, Xiaohu reported. The read is unchanged; it no longer owns the first paint.
 *
 * ONE PROJECTION, not two: the caller passes `registry.list()`, which is byte for byte what `GET /apis/sessions`
 * answers, so the embedded value and the read value cannot disagree. Nothing is exposed that this browser
 * was not already about to be sent one round trip later.
 *
 * **THE ESCAPING IS LOAD-BEARING** and not ours to trust: a title is whatever somebody typed, and a path is
 * whatever the filesystem allowed, so a person can put anything at all in either (`scriptSafeJson`).
 * `a</script>` is a reachable label: a directory `a<` holding a directory `script>` spells it.
 */
export function panelBootLine(rows: unknown): string {
  return "var PANEL_BOOT = " + scriptSafeJson(rows) + ";";
}

/**
 * JSON that is safe to write INSIDE a script element: the three characters that can end the script or the
 * parse from a JSON string - `<` (`</script>`, `<!--`) and the line separators U+2028 and U+2029 - are
 * written as escapes that mean the same character to a JSON reader and nothing to an HTML parser.
 */
function scriptSafeJson(value: unknown): string {
  return JSON.stringify(value)
    .replaceAll("<", "\\u003c")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}
/**
 * THE LINE THE MODEL STATE IS WRITTEN INTO, and the marker is the same trick PANEL_BOOT uses: a line the
 * document carries ahead of the page's file (`tests/web_test.ts` counts script tags, so it is a line and
 * not a second element), which `client/boot.js` reads.
 */
const PROVIDER_BOOT = "var PROVIDER_BOOT = null;";

/**
 * A page with the model's state ALREADY IN IT: the same projection `GET /apis/provider` answers with
 * (`provider_api.ts` `state()`), written in by `loombot/page_assets.ts` `servedPage` before the bytes leave.
 *
 * **Why the empty state has to be here rather than fetched.** The control's label IS the state - 'add model'
 * until something resolves, 'model: <name>' after that - and the one line beside it says a new session needs
 * one. A control that waited for a round trip would spend the page's first moment reading something else, and
 * a person has no reason to press a control whose words they have not read yet. Embedded, the judgement is
 * made at first paint, from bytes the server already had.
 *
 * ONE PROJECTION, not two, for the reason `panelBootLine` gives: the embedded value and the read value are
 * the same function's output, so they cannot disagree. Nothing is exposed that this browser was not about to
 * be sent one round trip later, and NOTHING HERE IS SECRET: the state carries SET / NOT SET and a variable
 * NAME, never a key (`provider_api.ts` publicEntry).
 *
 * THE ESCAPING IS THE SAME THREE CHARACTERS as the panel's, and for the same reason: a `baseUrl` or a
 * `keyEntry` is typed by a person, and `<` and the two line separators can end the script or the parse from
 * a JSON string.
 */
export function providerBootLine(state: unknown): string {
  return "var PROVIDER_BOOT = " + scriptSafeJson(state) + ";";
}

/**
 * THE SAME LINE, PUT IN FRONT OF SCRIPT TEXT THAT CAME FROM SOMEWHERE ELSE, and it is for the RIGS.
 *
 * A page's document writes the line before the page's file, so a fake-DOM rig that runs the page's bytes
 * without its document has to write it too -- and it has to go FIRST: `client/boot.js` reads the name when
 * the bundle's body runs, which is the top of the text it is handed.
 *
 * It used to REPLACE a marker line inside the string (`var PROVIDER_BOOT = null;`), which is what
 * `withoutBootLines` did for the served file. There is no marker in the bytes any more, so prepending is
 * the whole of it, and a rig cannot accidentally keep a stale value.
 */
export function embedProviderBoot(script: string, state: unknown): string {
  return providerBootLine(state) + "\n" + script;
}

/** The marker texts, exported for the tests that read them back out of a served document. */
export const BOOT_MARKERS = { panel: PANEL_BOOT, provider: PROVIDER_BOOT } as const;
