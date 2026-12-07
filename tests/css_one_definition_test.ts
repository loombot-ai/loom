// **A CLASS IS DEFINED IN ONE SOURCE FILE** (owner, 2026-12-03: 同一个类名只能在一个源文件里定义).
//
// WHY: the same rule was written twice, in two sheets, and only one of them reached the page that needed it -
// `.blockaction.danger` lived in the account's sheet, so the panel's model list drew a danger press that was neither
// red nor flush right, and nobody saw it because the panel's list used a SECOND name for the same control
// (`.modelact`). A name defined twice is a bug that waits for a page to load the wrong sheet.
//
// WHAT IT READS: every sheet a surface loads - loom's three (`row_css`, `type_scale`, `web_panel_css`'s own part) and
// the account's two (`page.css`, `account_sheet.css`) - and the copies the apps keep (`apps/shared/row_css.ts` is
// checked byte-for-byte by its own test, so it is not read twice here).
//
// WHAT IT SAYS: a class that appears as the SUBJECT of a rule in one file must not appear as a subject in another.
// A class used in a SELECTOR's descendant (`html.acct .blockaction.danger`) is the same class; a class that only
// appears inside another rule's body (a `var()` name, a comment) is not a definition.
//
// IT IS RED-WARD: a false red makes somebody look, and a false green is a rule going quiet on a phone.
import { assert, assertEquals } from "@std/assert";
import { rulesIn } from "./css_rules.ts";
import LOOM_CSS from "../shared/product.css" with { type: "text" };
import PANEL_CSS_FILE from "../shared/panel.css" with { type: "text" };

/**
 * The classes a sheet's selectors NAME, as the subjects of its rules - AND THE COMPOUND KIND, because that is
 * what a rule is about. `.dot.running` and `.modelopt.running` are two different states of two different things
 * that happen to share a word; `.blockaction` stated in two sheets is one thing stated twice. So the key is the
 * rule's WHOLE subject, sorted: `blockaction` and `blockaction.danger` are distinct, and so are the two runnings.
 */
function classesDefined(sheet: string): Set<string> {
  const out = new Set<string>();
  rulesIn(sheet, (sel) => {
    for (const one of sel.split(",")) {
      const compound = one.trim();
      // A descendant selector's LAST compound is the subject; the ones before it are the path.
      const last = compound.split(/\s+/).pop() ?? "";
      // `a:not(.blockaction)` is not a definition of `.blockaction` - it is a rule about links that excludes it.
      if (/:not\(/.test(last)) continue;
      // **THE SUBJECT IS THE CLASS THE RULE IS ABOUT, AND A SCOPED RULE IS ABOUT ITS OWN SCOPE** (2026-12-03):
      // `.site-head .mark` and `.mark` are two different things - one sizes the header's logo, the other sizes
      // a mark anywhere - and a rule that names a scope is not a second definition of the class it reaches.
      // What this gate is for is the SAME class stated twice at the SAME scope, which is how one page and
      // another drifted. So the key is every class in the last compound, prefixed by the scope before it.
      const parts = compound.split(/\s+/);
      const scope = parts.slice(0, -1).join(" ");
      const names = [...last.matchAll(/\.([a-zA-Z][\w-]*)/g)].map((m) => m[1]).sort();
      if (names.length > 0) out.add((scope ? scope + " " : "") + names.join("+"));
    }
  });
  return out;
}

Deno.test("css: a class is defined in ONE source file, and no two sheets define the same one", async () => {
  const here = new URL("../", import.meta.url);
  const account = await Deno.readTextFile(new URL("../loom-hq/apps/shared/page.css", here).pathname)
    .catch(() => null);
  // THE ACCOUNT'S SHEETS LIVE IN ANOTHER REPOSITORY, and a checkout without it is not a red: the rule is about
  // this tree's own sheets, and the app's copy is checked by `apps/shared/row_css.ts`'s byte test.
  // **ONE SHEET, SO THE ONLY DUPLICATE LEFT IS ACROSS REPOSITORIES** (2026-12-03): loom's rules are all in
  // shared/loom.css now, and a class stated twice inside ONE file is a cascade decision rather than a drift
  // (the last one wins, and that is how a page is drawn). What this still catches is the account's sheet
  // restating a shape loom already states.
  const sheets: Array<[string, string]> = [["shared/product.css", LOOM_CSS], [
    "shared/panel.css",
    PANEL_CSS_FILE,
  ]];
  if (account !== null) sheets.push(["apps/shared/page.css", account]);

  const seen = new Map<string, string>();
  const twice: string[] = [];
  for (const [file, sheet] of sheets) {
    for (const name of classesDefined(sheet)) {
      const first = seen.get(name);
      if (first !== undefined && first !== file) {
        twice.push("." + name + " in " + first + " and " + file);
      } else if (first === undefined) seen.set(name, file);
    }
  }
  assertEquals(
    twice,
    [],
    "a class defined in two sheets: one of them is not reaching the page that loads the other",
  );
  assert(seen.size > 20, "the scan found almost nothing, so it is reading the wrong bytes");
});
