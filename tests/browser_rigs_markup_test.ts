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
 * 1. THE INVENTORY IS WHOLE. Every `.ts` file in `test/browser-test/` is listed in `tools/browser_rigs.ts` `RIGS`
 *    with its kind (local / long / account / edge / helper), and every listed file exists - so a new rig cannot
 *    be added without saying how `deno task browser-rigs` runs it, and a deleted one cannot linger in the list.
 * 2. EVERY NAME A RIG ASKS THE PAGE FOR IS ONE THE PAGE STILL DRAWS. `tools/rig_selectors.ts` reads each rig's
 *    `#id`s and `.class`es out of its own source (comments stripped) and looks for each in what the product ships
 *    (the built bundle and the comment-stripped page/daemon/shared/relay/app sources). A rename in the product
 *    with no rename in the rig fails HERE, on the commit that makes it. Names a rig asks for ON PURPOSE that the
 *    product does not draw - an absence claim, the rig's own app page - are listed in `NOT_THE_PRODUCTS` with
 *    their reason; the rigs that cannot be run without a test account are listed in `KNOWN_STALE` below with
 *    theirs, so the list can only shrink.
 *
 * WHAT IT CANNOT SEE, said so a green here is not over-read: a class that still exists but no longer marks the
 * element the rig means (`.block` was the settings SECTION before it was every row), a selector assembled at run
 * time, and anything about layout - which is what the rigs themselves, run by `deno task browser-rigs`, are for.
 *
 * THE IMPORTS ARE THE POINT as much as the assertions: `tools/test_changed.ts` selects a test by what it imports,
 * so this file imports the modules that DRAW the markup the rigs read, and a change to one of them runs this in
 * the local gate as well as in CI's whole suite.
 */
import { assert, assertEquals } from "@std/assert";
import { join } from "@std/path";
import { RIGS } from "../tools/browser_rigs.ts";
import {
  deadNames,
  NOT_THE_PRODUCTS,
  productText,
  selectorNames,
  stripComments,
} from "../tools/rig_selectors.ts";
import { settingsPage } from "../shared/settings_view.ts";
import { accountLine, ROW_LABEL } from "../shared/account_line.ts";

const ROOT = new URL("..", import.meta.url).pathname;
const DIR = join(ROOT, "test/browser-test");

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

function rigFiles(): string[] {
  return [...Deno.readDirSync(DIR)].filter((e) => e.isFile && e.name.endsWith(".ts")).map((e) =>
    e.name
  ).sort();
}

Deno.test("every file in test/browser-test/ is in the rig inventory, and the inventory names no ghost", () => {
  const listed = RIGS.map((r) => r.file).sort();
  const files = rigFiles();
  assertEquals(
    files.filter((f) => !listed.includes(f)),
    [],
    "rigs with no RIGS row in tools/browser_rigs.ts",
  );
  assertEquals(listed.filter((f) => !files.includes(f)), [], "RIGS rows whose file is gone");
  assertEquals(new Set(listed).size, listed.length, "a rig listed twice");
});

Deno.test("every rig the runner skips says what it needs", () => {
  for (const r of RIGS) {
    if (r.kind === "account" || r.kind === "edge" || r.kind === "helper") {
      assert(
        r.needs && r.needs.length > 0,
        r.file + " is " + r.kind + " and does not say what it needs",
      );
    }
  }
});

Deno.test("every #id and .class a browser rig asks for is one the product still draws", async () => {
  const product = await productText(ROOT);
  const stale: Record<string, string[]> = {};
  for (const f of rigFiles()) {
    const dead = deadNames(f, await Deno.readTextFile(join(DIR, f)), product)
      .filter((n) => !(KNOWN_STALE[f]?.names ?? []).includes(n));
    if (dead.length) stale[f] = dead;
  }
  assertEquals(
    stale,
    {},
    "a rig asks the page for names nothing draws any more - rename them in the rig, or (if the rig asserts " +
      "their ABSENCE, or draws them itself) list them in tools/rig_selectors.ts NOT_THE_PRODUCTS with the reason",
  );
});

Deno.test("the allowances are still needed: every KNOWN_STALE and NOT_THE_PRODUCTS name is still dead and still asked for", async () => {
  const product = await productText(ROOT);
  for (const [f, { names }] of Object.entries(KNOWN_STALE)) {
    const dead = deadNames(f, await Deno.readTextFile(join(DIR, f)), product);
    for (const n of names) {
      assert(dead.includes(n), f + ": " + n + " is no longer stale - drop it from KNOWN_STALE");
    }
  }
  for (const [f, names] of Object.entries(NOT_THE_PRODUCTS)) {
    const { ids, classes } = selectorNames(await Deno.readTextFile(join(DIR, f)));
    for (const n of Object.keys(names)) {
      const asked = n.startsWith("#") ? ids.has(n.slice(1)) : classes.has(n.slice(1));
      assert(asked, f + " no longer asks for " + n + " - drop it from NOT_THE_PRODUCTS");
    }
  }
});

Deno.test("the reader finds selectors in strings and not in comments, and the product text proves a live name", async () => {
  const src = [
    "// .gone-in-a-comment",
    "/* #gone-in-a-block */",
    'const a = document.querySelector("#settingspage .settingsblock > .blocklab");',
    "const b = `(() => { // .gone-in-page-code",
    '  return document.getElementById("dialogtitle"); })()`;',
    'if (el.classList.contains("modelrow")) {}',
    'const path = "loombot/page_assets.json";',
  ].join("\n");
  const { ids, classes } = selectorNames(src);
  assertEquals([...ids].sort(), ["dialogtitle", "settingspage"]);
  assertEquals([...classes].sort(), ["blocklab", "modelrow", "settingsblock"]);
  assert(!stripComments(src).includes("gone-in-a-comment"));
  // AND THE MARKUP THE RIGS READ IS IN THE PRODUCT TEXT, from the very modules this file imports.
  const product = await productText(ROOT);
  assert(settingsPage({ machine: true }).includes('class="settingsblock"'));
  assert(accountLine({ signedIn: false, relayOn: false }).includes(ROW_LABEL));
  assertEquals(deadNames("x.ts", 'q("#settingspage .settingsblock")', product), []);
  assertEquals(deadNames("x.ts", 'q("#provlist .modelact")', product), [".modelact"]);
});
