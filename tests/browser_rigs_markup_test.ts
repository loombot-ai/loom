/**
 * THE BROWSER RIGS CANNOT GO STALE SILENTLY: two checks, no browser, in the normal gate.
 *
 * WHY. The rigs in `test/browser-test/` drive a real Chrome and are NOT in `deno task check` (a gate that needs a
 * browser is red on a machine without one). So when the page's markup moved - every row became the product's
 * Block between 2026-12-02 and 2026-12-05 (`client/block.js`, 99d25ce7 renamed the classes) - a third of the rigs
 * went on asking for classes nothing drew, and nothing said so until someone ran them on 2026-12-20: `role_gate.ts`
 * failed early on `.piirowdel` and judged five roles over ZERO elements, `settings_page_shots.ts` timed out on
 * `.modelact`, `model_dialog_rig.ts` read `.dialogtitle`.
 *
 * EVERY NAME A RIG ASKS THE PAGE FOR IS ONE THE PAGE STILL DRAWS. `tools/rig_selectors.ts` reads each rig's
 * `#id`s and `.class`es out of its own source (comments stripped) and looks for each where the product's markup
 * MAKES it - a class in a class attribute or classList, an id in an id - so a CSS rule that outlived its element,
 * or a class of the same word as an id, does not count. What a rig asks for ON PURPOSE that the product does not
 * draw says so where it is written: an absence claim goes through `gone(".old")` (`test/browser-test/lib/rig.ts`),
 * and an element the rig draws itself has a `rig-` name. The rigs that cannot be run without a test account and
 * are known stale are in `KNOWN_STALE` below, so that list can only shrink.
 *
 * WHAT IT CANNOT SEE, said so a green here is not over-read: a class that is still drawn but no longer marks the
 * element the rig means (`#settingspage .block` meant a settings SECTION before every row was a `.block`, and is
 * live by name), a selector assembled at run time, and anything about layout - which is what the rigs themselves,
 * run by `deno task browser-rigs`, are for.
 *
 * THE IMPORTS ARE THE POINT as much as the assertions: `tools/test_changed.ts` selects a test by what it imports,
 * so this file imports the modules that DRAW the markup the rigs read, and a change to one of them runs this in
 * the local gate as well as in CI's whole suite.
 */
import { assert, assertEquals } from "@std/assert";
import { join } from "@std/path";
import {
  deadNames,
  drawnIn,
  drawnNames,
  rigSources,
  selectorNames,
  stripComments,
} from "../tools/rig_selectors.ts";
import { settingsPage } from "../shared/settings_view.ts";
import { accountLine, ROW_LABEL } from "../shared/account_line.ts";

/**
 * RIGS THIS MACHINE CANNOT RUN AND WHOSE NAMES ARE KNOWN STALE, each with why. Shrink it; never grow it without
 * a reason a reviewer can check.
 */
const KNOWN_STALE: Readonly<Record<string, { names: readonly string[]; why: string }>> = {
  "account_link.ts": {
    names: ["#accountpage", ".acctlink", ".acctstate"],
    why:
      "an ACCOUNT rig (the deployed account service and a test account this repository does not hold): the " +
      "door and the state words it reads were removed from the row on 2026-11-24, so it needs a rewrite " +
      "against the current row AND a run against the deployed service to verify it",
  },
};

const RIG_DIR = new URL("../test/browser-test/", import.meta.url).pathname;
const read = (f: string) => Deno.readTextFileSync(join(RIG_DIR, f));

Deno.test("every #id and .class a browser rig asks for is one the product still draws", async () => {
  const drawn = await drawnNames();
  const stale: Record<string, string[]> = {};
  for (const f of rigSources()) {
    const dead = deadNames(read(f), drawn).filter((n) =>
      !(KNOWN_STALE[f]?.names ?? []).includes(n)
    );
    if (dead.length) stale[f] = dead;
  }
  assertEquals(
    stale,
    {},
    "a rig asks the page for names nothing draws any more - rename them in the rig; a name it asserts is " +
      "ABSENT goes through gone() (test/browser-test/lib/rig.ts), and an element it draws itself takes a rig- name",
  );
});

Deno.test("the allowance is still needed: every KNOWN_STALE name is still dead", async () => {
  const drawn = await drawnNames();
  for (const [f, { names }] of Object.entries(KNOWN_STALE)) {
    const dead = deadNames(read(f), drawn);
    for (const n of names) {
      assert(dead.includes(n), f + ": " + n + " is no longer stale - drop it from KNOWN_STALE");
    }
  }
});

Deno.test("the reader finds selectors in strings and not in comments", () => {
  const src = [
    "// .gone-in-a-comment",
    "/* #gone-in-a-block */",
    'const a = document.querySelector("#settingspage .settingsblock > .blocklab");',
    "const b = `(() => { // .gone-in-page-code",
    '  return document.getElementById("dialogtitle"); })()`;',
    'if (el.classList.contains("modelrow")) {}',
    'const path = "loombot/page_assets.json";',
    'const c = "(() => " + D + ".defaultView.history.length)";',
    "const d = `${D}.querySelector('a.ws').textContent`;",
    'const e = `!document.querySelector("${gone(".gonerow")}")`;',
    'const h = " const x = d.querySelector(\'" + gone("#gonebox") + "\');";',
    'const f = document.getElementById("rig-probe") || document.querySelector("#rig-box .rig-cell");',
    "const g = document.querySelector('a[href=\"#settings\"]');",
  ].join("\n");
  const { ids, classes } = selectorNames(src);
  // gone()'s argument, a rig- name and an attribute value are not asked for.
  assertEquals([...ids].sort(), ["dialogtitle", "settingspage"]);
  assertEquals([...classes].sort(), ["blocklab", "modelrow", "settingsblock", "ws"]);
  assert(!stripComments(src).includes("gone-in-a-comment"));
});

Deno.test("a name is drawn only where markup makes it: a class as a class, an id as an id, never a CSS rule", () => {
  const d = drawnIn([
    '<div class="row here" id="top"></div>',
    'n.className="block"+(t.current?" current":"");',
    'r.setAttribute("id","dialogtitle");',
    'el.classList.add("open");',
    "function provBit(cls, text) { var s = document.createElement('span'); s.className = cls; return s; }",
    'about.appendChild(provBit("piiplace", x));',
    ".piishapes { display: grid }",
    'var t=e.closest("a.ws, a.open");',
  ].join("\n"));
  assertEquals([...d.classes].sort(), ["block", "current", "here", "open", "piiplace", "row"]);
  assertEquals([...d.ids].sort(), ["dialogtitle", "top"]);
});

Deno.test("against the product: the markup the rigs read is drawn, and the names the Block replaced are dead", async () => {
  // THE MARKUP THE RIGS READ, from the very modules this file imports.
  assert(settingsPage({ machine: true }).includes('class="settingsblock"'));
  assert(accountLine({ signedIn: false, relayOn: false }).includes(ROW_LABEL));
  const drawn = await drawnNames();
  assertEquals(deadNames('q("#settingspage .settingsblock")', drawn), []);
  // EIGHT SELECTORS THE RIGS ON MAIN STILL ASKED FOR AFTER THE BLOCK, each in the form a rig wrote it. Each name is
  // still a word somewhere in the product - a CSS rule (.piishapes), a prototype nobody imports (.about), the
  // product's own stale query (a.ws), an id of the same word (#dialogtitle, #piiname) - and none is drawn.
  const old = [
    'q("#wslist .block .about")',
    'row.querySelector(".st")',
    "document.querySelector('#wslist .block a.ws')",
    'q("#piilist .piiname")',
    'card.querySelector(".dialogtitle")',
    'b.querySelector(".modelpick")',
    'q("#piilist .piishapes")',
    'q("#devlist .devrowmeta")',
  ].join("\n");
  assertEquals(deadNames(old, drawn), [
    ".about",
    ".devrowmeta",
    ".dialogtitle",
    ".modelpick",
    ".piiname",
    ".piishapes",
    ".st",
    ".ws",
  ]);
});
