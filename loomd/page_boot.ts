// THE PER-REQUEST PARTS OF A PAGE SCRIPT, and the one cut that depends on how loomd was started.
//
// Its own small module, apart from `web_panel_js.ts` where the script text is: loomd's server needs these
// functions on every request, and importing them from the module that holds `PANEL_JS` would put the whole
// authored script (and its comments) into the daemon, where only the minified file built from it
// (`page_assets.ts`) is served.

/**
 * THE LINE THE FIRST PAINT IS WRITTEN INTO, spelled once here and once in the script (`web_panel_js.ts`).
 *
 * The script carries a default of `null` so that it is still valid JavaScript when nothing wrote the line:
 * the fake-DOM tests run it straight out of its module. A SERVED file does not carry it
 * (`withoutBootLines`): the page writes the real value ahead of the file (`panelBootLine`).
 */
const PANEL_BOOT = "var PANEL_BOOT = null;";

/**
 * THE PANEL'S FIRST PAINT, as the line a page carries: the session rows as JSON, drawn before any fetch.
 *
 * **Why a page needs this at all.** A panel row is a real `<a href="/a/<id>">` — deliberately, so cmd-click,
 * middle-click and bookmarking work — so clicking one is a full document load. `#wslist` is empty in the
 * markup, and until 2026-09-25 the panel only appeared when `refreshPanel`'s `await fetch('/sessions')`
 * came back: for that round trip you were looking at an empty sidebar with just the "new session" button,
 * which is the flash, and the lag, Xiaohu reported. The poll is unchanged; it no longer owns the first paint.
 *
 * ONE PROJECTION, not two: the caller passes `registry.list()`, which is byte for byte what `GET /sessions`
 * answers, so the embedded value and the polled value cannot disagree. Nothing is exposed that this browser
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
 * THE LINE THE MODEL STATE IS WRITTEN INTO, and the marker is the same trick PANEL_BOOT uses: a line inside
 * the script (not a second script tag, which `tests/web_test.ts` counts) whose default of `null` means the
 * page is still valid JavaScript when nothing replaced it.
 */
const PROVIDER_BOOT = "var PROVIDER_BOOT = null;";

/**
 * A page with the model's state ALREADY IN IT: the same projection `GET /provider` answers with
 * (`provider_api.ts` `state()`), written in by `loomd/page_assets.ts` `servedPage` before the bytes leave.
 *
 * **Why the empty state has to be here rather than fetched.** The control's label IS the state - 'add model'
 * until something resolves, 'model: <name>' after that - and the one line beside it says a new session needs
 * one. A control that waited for a round trip would spend the page's first moment reading something else, and
 * a person has no reason to press a control whose words they have not read yet. Embedded, the judgement is
 * made at first paint, from bytes the server already had.
 *
 * ONE PROJECTION, not two, for the reason `panelBootLine` gives: the embedded value and the polled value are
 * the same function's output, so they cannot disagree. Nothing is exposed that this browser was not about to
 * be sent one round trip later, and NOTHING HERE IS SECRET: the state carries SET / NOT SET and a variable
 * NAME, never a key (`provider_api.ts` publicEntry).
 *
 * THE ESCAPING IS THE SAME THREE CHARACTERS as the panel's, and for the same reason: a `baseUrl` or a
 * `keyEnv` is typed by a person, and `<` and the two line separators can end the script or the parse from
 * inside a JSON string. Throws when the marker is absent, rather than returning the page unchanged: a silent
 * no-op here is a page whose sheet never opens itself, with nothing on screen to say so.
 */
export function embedProviderBoot(page: string, state: unknown): string {
  if (!page.includes(PROVIDER_BOOT)) {
    throw new Error(
      "embedProviderBoot: this page has no provider boot line, so the empty state could not open itself",
    );
  }
  return page.replace(PROVIDER_BOOT, () => providerBootLine(state));
}

/** The text of the model's boot line with its state in it, escaped the way the panel's is. */
export function providerBootLine(state: unknown): string {
  return "var PROVIDER_BOOT = " + scriptSafeJson(state) + ";";
}

/**
 * A page script WITHOUT its two boot lines, for the build that minifies it into a served file.
 *
 * A served file is the same bytes for every request, so the per-request rows and model state cannot be in
 * it: they arrive in a small script of their own ahead of it (`loomd/page_assets.ts`), as global `var`s the
 * file reads. The `null` defaults stay in the source for the one case where nothing writes them - the
 * script run straight out of its module, as the fake-DOM tests do - and are dropped here, because a
 * `var X = null` in the file would overwrite what the page wrote before it. Throws when a marker is
 * absent: a file that kept one would paint an empty panel with nothing to say why.
 */
export function withoutBootLines(script: string): string {
  for (const marker of [PANEL_BOOT, PROVIDER_BOOT]) {
    const at = script.indexOf(marker);
    if (at < 0) throw new Error("withoutBootLines: the script has no " + marker);
    script = script.slice(0, at) + script.slice(at + marker.length);
  }
  return script;
}
/**
 * THE DEV-ONLY REGION, and the one thing that keeps a dev control out of a RELEASE.
 *
 * `PANEL_JS` is ONE string that both pages interpolate, so a control written in it is in the bytes every
 * release serves unless something takes it out. What takes it out is `stripDevOnly` below, called by
 * `loomd/routes.ts` on the page it is about to serve whenever this server has no `/close` route — so the
 * control exists exactly when the route does, and in prod neither exists at all (the route is a 404, not a
 * 403: a release's lifecycle belongs to whatever supervises it).
 *
 * MARKERS IN THE TEXT rather than a boolean carried from the server: the control below is a FUNCTION and
 * the line that adds it to the sheet, in two places, and a flag would have to reach both through something
 * this string does not have. A marker sits in each place and the cut is a property of the text.
 *
 * A HALF-CUT REGION IS A LOUD FAILURE, not a leak: an opened marker with no close throws here, so an edit
 * that loses half of one serves nothing rather than serving the control into a release.
 */
const DEV_ONLY_OPEN = "/* loomd-dev-only */";
const DEV_ONLY_CLOSE = "/* /loomd-dev-only */";

/**
 * THE PAGE A SERVER WITH NO DEV ROUTES SERVES: `page` without every `DEV_ONLY_OPEN ... DEV_ONLY_CLOSE`
 * region. Idempotent — a page with no region in it is already the page a release serves.
 *
 * SURGERY ON THE SERVED BYTES, and that is the point: "not registered" has to be true of what the
 * browser RECEIVES, not only of what the server would answer. A control the page draws and the server
 * 404s is a button that cannot work, and the words are still in the bytes a release hands out.
 */
export function stripDevOnly(page: string): string {
  let kept = "";
  let rest = page;
  for (;;) {
    const open = rest.indexOf(DEV_ONLY_OPEN);
    if (open === -1) return kept + rest;
    const close = rest.indexOf(DEV_ONLY_CLOSE, open);
    if (close === -1) {
      throw new Error(
        "stripDevOnly: a dev-only region is opened and never closed, so this page cannot be cut at it",
      );
    }
    kept += rest.slice(0, open);
    rest = rest.slice(close + DEV_ONLY_CLOSE.length);
  }
}
