// THE PRIVATE-INFO PAGE, AT `/pii`: the values this machine replaces with `[[masked <name>]]` before anything
// leaves it, and the two presses that change the list.
//
// **IT OWNS NO RULE, AND THAT IS THE ONE THING IT MUST NOT DO** (the owner, 2026-11-24). The skeleton is at
// least eight characters, a name may not be registered twice, the groups are split on separators and the
// length table decides the joins — all of that is `loom/pii.ts`, which `loom pii add` already validates with,
// and the page CALLS it (`loombot/routes.ts` `POST /pii`). A second copy here is the one thing that would
// drift, so this module holds MARKUP and nothing else: no length, no separator, no name grammar.
//
// **A VALUE IS NEVER IN THIS DOCUMENT, IN ANY STATE.** The list is drawn from `piiRows` (`loom/pii.ts`), which
// carries a name, the marker and the SHAPE of each form — every character but a separator as `#` — and has no
// field a literal could arrive in. The form's own field is `type="password"`, so what is typed is not on the
// screen either, and a refusal re-renders the list without it. What is served after a save is the shapes; the
// value is in `~/.loom/pii.json` at 0600 and nowhere else.
//
// **THE TWO FORMS POST TO THIS PAGE'S OWN ADDRESS** and not to an `/apis/…` route, because a form post is a
// NAVIGATION: the answer is a 303 back to `/pii`, so the address bar never says `/apis/pii/add`, a reload is
// never a re-post, and nothing here needs a script. That is the same argument `shared/account_line.ts` makes
// for Bind and Unbind.
//
// WHERE IT GOES IN THE DOCUMENT. `tools/page_build.ts` inserts this at the END of `between` beside the settings
// sheet — after the panel and the scrim, before the script — so document order paints it over both (this page
// sets no z-index anywhere and `tests/web_test.ts` pins that zero). THE MACHINE'S DOCUMENT ONLY: the file is
// this machine's, the route is loombot's, and the edge's client carries neither.
import { navMark } from "./brand_icon.ts";
import type { PiiRow } from "../loom/pii.ts";

/**
 * WHERE THE LIST GOES IN THE SKETCH. `servedPage` replaces it per request (`loombot/page_assets.ts`), for the
 * same reason `ACCOUNT_SLOT` exists: the list is a fact about this moment, and the artifact is built once.
 */
export const PII_SLOT = "\u0000pii\u0000";

/** The class suffix `servedPage` writes: nothing on `/pii` itself, ` shut` on every other address. */
export const PII_STATE_SLOT = "{{pii-view-state}}";

/**
 * THE PAGE. `aria-label` is the row's own word for it (`settings_view.ts` `settingsNav`), so the sheet and this
 * page cannot disagree about what the thing in them is called.
 */
export const PII_VIEW = `<div id="piiview" class="viewscrim${PII_STATE_SLOT}">
<div class="viewcard" role="dialog" aria-modal="true" aria-label="私人信息">
<header id="piihead" class="viewhead">
<span class="viewmark" aria-hidden="true">${navMark()}</span>
<span class="viewname">私人信息</span>
<!-- THE WAY OUT IS A LINK AND NOT A BUTTON: the page is an ADDRESS, so leaving it is a navigation the browser
     makes — the same reason the sheet's own close does not need a handler, and what a script-less page keeps. -->
<a id="piiclose" class="btn" href="/">close</a>
</header>
<div id="piibody">${PII_SLOT}</div>
<!-- ONE FORM, TWO FIELDS, AND THE VALUE'S IS A PASSWORD FIELD: what is typed is not read over a shoulder and
     not in a screenshot, which is the whole of what this page is for. autocomplete is off because a browser's
     saved password has nothing to do with a registered literal. -->
<form id="piiadd" class="fieldcol" method="post" action="/pii">
<input type="hidden" name="what" value="add">
<div class="fieldrow">
<label class="provlab" for="piiname">name</label>
<input id="piiname" class="provfield" type="text" name="name" autocomplete="off" spellcheck="false" placeholder="what to call this value">
</div>
<div class="fieldrow">
<label class="provlab" for="piivalue">value</label>
<input id="piivalue" class="provfield" type="password" name="value" autocomplete="off" spellcheck="false" placeholder="the value itself">
</div>
<div class="actrow">
<button id="piisave" class="btn" type="submit">add</button>
</div>
</form>
</div>
</div>`;

/**
 * THE LIST, as the page draws it: one row per entry — the name, the marker that replaces it, and the SHAPES —
 * and a delete beside each.
 *
 * IT TAKES `PiiRow` AND CANNOT BE HANDED AN ENTRY. That is not a type for its own sake: `PiiRow` has no
 * `literal` field (`loom/pii.ts`), so there is no expression in this function that could reach a value, and a
 * later edit that wanted to print one would have to change the type first. A page that is "careful" about a
 * value is a page one commit away from printing it.
 *
 * NOTHING HERE IS A RULE. The shapes arrive computed (`shapeOf` over `formsOf`), the name has already been
 * validated against the one alphabet a name may have, and this function only decides where they go on the
 * screen. A name that somehow held markup still could not: it is inserted as text, and no markup is built from
 * it.
 *
 * THE DELETE IS A FORM AND NOT A LINK, because deleting is an act and a link is a navigation a crawler or a
 * prefetch may make. Its hidden `name` rides with the press, and the confirm is the browser's own — a person
 * who pressed delete by accident has one more press to change their mind, and nothing here pretends to know
 * better than the platform about that.
 */
export function piiList(rows: readonly PiiRow[], note = ""): string {
  const head = note === "" ? "" : '<p class="provnote bad" role="status">' + note + "</p>\n";
  if (!rows.length) {
    return head + '<p class="provnote">No values registered on this machine yet.</p>';
  }
  return head + rows.map((row) =>
    '<div class="piientry">\n' +
    '<p class="piihead"><span class="piiname">' + row.name + "</span> " +
    '<span class="piiplace">' + row.placeholder + "</span></p>\n" +
    '<p class="piishapes">' +
    row.shapes.map((shape) => '<span class="piishape">' + shape + "</span>").join(" ") +
    "</p>\n" +
    '<form method="post" action="/pii"><input type="hidden" name="what" value="delete">' +
    '<input type="hidden" name="name" value="' + row.name + '">' +
    '<button class="btn" type="submit">delete</button></form>\n' +
    "</div>"
  ).join("\n");
}
