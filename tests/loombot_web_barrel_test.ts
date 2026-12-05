/**
 * ONE DOOR, TWO KINDS OF THING, AND A BILL THAT IS EASY TO PUT ON SOMEONE ELSE'S TAB.
 *
 * `loombot/web.ts` is a BARREL: it re-exports the page's VALUES - `PAGE`, `PANEL_JS`, `SHEET_TEXT.panel`,
 * `SHEET_TEXT.product`, `panelHtml`, `projectRich`/`welcomeItem` - beside the TYPES the server side needs
 * (`WebItem`, `WebBlock`). So a caller that wants only the type can write `import type { WebItem } from
 * "../loombot/web.ts"`, and that statement LOADS nothing (a type-only import is erased at run time) while
 * being, to anything that reads the import graph, an edge from the caller to the page's whole script
 * graph. `tools/test_changed.ts` is such a reader - it walks THIS repo's graph and classifies every edge -
 * and its header records the bug that produced this card: a one-byte change to a page script selected tests
 * that never load it, because a caller had joined the page's graph to name a type (card 6057 is the split).
 *
 * WHAT IS ASSERTED HERE IS THE LIST, NOT THE IMPORTS: the set of files that take ONLY TYPES from the barrel
 * must stay the set recorded below. A new type-only consumer fails this test - that is the whole guard - and
 * a red is meant to be answered by naming `loombot/web_items.ts` (where `WebItem` and `WebBlock` are
 * declared, with no page scripts behind them) rather than by adding a name. The kinds come from
 * `tools/test_changed.ts`'s own edge analysis, so this agrees with the tool instead of re-reading the
 * source with a second parser.
 *
 * WHAT IT DOES NOT DO, said here so it is not mistaken for more: it does NOT stop files taking VALUES from
 * the barrel from growing (that is the ordinary, correct use - 13 files do it today), it does NOT judge
 * whether the barrel should be split, and it cannot see a consumer written outside this repo's own files
 * (anything under `dist/`, `.loom/`, `workspaces/` or `node_modules/` is not walked, by the same exclusions
 * `tools/test_changed.ts` uses).
 *
 * IT GOES AWAY WITH THE BARREL: when the split lands (card 6057) there is nothing left to guard, and the
 * premise assertion at the end of this file fails on purpose to say so - delete this file with that commit.
 */
import { assert, assertEquals } from "@std/assert";
import { join, relative } from "@std/path";
import { buildGraph, deps, isTypeEdge, repoRoot } from "../tools/test_changed.ts";

const ROOT = repoRoot();
/** The barrel: the page's values and the server side's types out of one door. */
const WEB = "loombot/web.ts";
/** Where those two types are DECLARED, and the file a type-only caller should name instead. */
const ITEMS = "loombot/web_items.ts";
/**
 * The page's documents and sheets, whose graph a caller must not be dragged into to name a type.
 *
 * THE SCRIPTS ARE NOT IN THIS LIST ANY MORE, and their absence is the change of 2026-10-15 rather than a
 * loosening: the client's code is real modules under `client/`, so `loombot/web.ts` re-exports no page script
 * at all -- there is no `PANEL_JS` here to be dragged into, and the barrel's remaining weight is the
 * document. **THE SHEETS LEFT IT ON 2026-12-05**: a page names `SHEET_HREF` and a test reads `SHEET_TEXT`,
 * and neither goes through the barrel.
 */
const PAGE_MODULES = [
  "shared/web_page_html.ts",
];
/** The exclusions `tools/test_changed.ts` walks with: deno.json's, plus git's own and a nested checkout. */
const EXCLUDED = new Set([
  ...((JSON.parse(await Deno.readTextFile(join(ROOT, "deno.json"))) as { exclude?: string[] })
    .exclude ?? []),
  ".git",
  ".loom",
  "node_modules",
]);
const SOURCE = /\.tsx?$/;

/**
 * THE LIST, AS A SET AND NOT A COUNT - 2026-10-10: EMPTY, zero files.
 *
 * Every one of the 13 files that import the barrel takes a VALUE from it, so no caller depends on it only
 * for a type. That is the whole reason this list can be empty and still be worth asserting: the first
 * type-only consumer is the event this guard exists to make visible, and by then the fix is one word
 * (`"../loombot/web_items.ts"` instead of `"../loombot/web.ts"`).
 *
 * ADDING A NAME IS A DECISION, NOT A FIX, and the reason belongs beside it: a file belongs here only if it
 * cannot name `loombot/web_items.ts`, which is where both types are declared. The set is checked for
 * MEMBERSHIP rather than counted, so licensing a file and then moving the import to a different file is
 * still a red - a count would have called that a wash.
 */
const ALLOWED = new Set<string>([]);

/** Every `.ts` file of ours, repo-relative: the walk `tools/test_changed.ts` does for test files only. */
async function sourceFiles(): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    for await (const entry of Deno.readDir(dir)) {
      const path = join(dir, entry.name);
      const rel = relative(ROOT, path);
      if (entry.isDirectory) {
        if (EXCLUDED.has(entry.name) || EXCLUDED.has(rel)) continue;
        await walk(path);
      } else if (SOURCE.test(entry.name)) out.push(rel);
    }
  };
  await walk(ROOT);
  return out.sort();
}

Deno.test("loombot/web.ts: the files that take ONLY TYPES from the barrel do not grow", async () => {
  const sources = await sourceFiles();
  const graph = await buildGraph(ROOT, sources);
  const typeOnly: string[] = [];
  const byValue: string[] = [];
  for (const file of sources) {
    if (file === WEB) continue;
    if (!deps(graph, file).includes(WEB)) continue;
    if (isTypeEdge(graph, file, WEB)) typeOnly.push(file);
    else byValue.push(file);
  }
  // THE SCAN ITSELF FIRST: a list nobody can compute is a list that passes for the wrong reason, and the
  // files that import the barrel by value are what makes the empty set below meaningful rather than
  // empty-handed. THE FLOOR IS A LIE DETECTOR, NOT A COUNT OF THE REPO - so it moves when a legitimate
  // importer is DELETED, and only then: it was 10 while the repo had 13, 9 since the phone-page layer was
  // deleted (e253e28, 2026-10-19) took a test with it, and 8 since `loombot/home_page.ts` was deleted
  // (2026-10-22, card t20261022-043219-09eb) - that page was the last importer of `panelHtml` and
  // `SHEET_TEXT.product` beside the settings page, and `/` is the session document now.
  // AND 7 SINCE `loombot/settings_page.ts` WAS DELETED (2026-10-23, card t20261022-t20261023-024629-d583): that
  // page was the other importer of `panelHtml` and `SHEET_TEXT.product`, and the settings sheet is markup inside the one
  // document now. A count that is lower than this floor for any OTHER reason is the scan going quiet, which is
  // what the message says.
  // AND 6 SINCE `tests/app_viewer_test.ts` STOPPED IMPORTING IT (2026-11-11): it took `PAGE` only to assert the
  // PDF caveat's markup, and the caveat is deleted - today's Chrome renders a PDF inside the panel, so the page
  // no longer warns about one.
  // AND 4 SINCE THE SHEETS LEFT THE BARREL (2026-12-05): `SHEET_TEXT.product`, `PANEL_CSS` and `SHELL_CSS`
  // were re-exported from here, and three tests imported them by value for that reason alone. They read
  // `shared/sheet_text.ts` now, which is the file the bytes are in. The floor moves because a legitimate
  // importer was deleted, which is the only reason it may move.
  assert(
    byValue.length >= 4,
    "only " + byValue.length + " files import " + WEB +
      " by value: the scan is broken, not the repo",
  );
  const unblessed = typeOnly.filter((f) => !ALLOWED.has(f));
  assertEquals(
    unblessed,
    [],
    "files that take ONLY TYPES from " + WEB + " and are not on the list:\n  " +
      unblessed.join("\n  ") +
      "\n\nA type-only import is ERASED at run time, so nothing is loaded - but it is still an EDGE, and " +
      "anything that reads the import graph (`tools/test_changed.ts` today, a bundler or a cache tomorrow) " +
      "sees this file joined to the page's whole script graph. That is the bill this guard exists to stop " +
      "growing (card 6057).\n" +
      "TAKE THE TYPE FROM `" + ITEMS +
      "` INSTEAD - that is where `WebItem` and `WebBlock` are declared, " +
      "and no page script is behind it. If a type-only import is genuinely right here, add this file to " +
      "ALLOWED in tests/loombot_web_barrel_test.ts WITH THE REASON it cannot name `" + ITEMS + "`.",
  );
  // THE PREMISE, so this file cannot go on passing about a barrel that is no longer one: the trap is that
  // the SAME module carries the page's script graph and the types. When 6057 lands this fails on purpose.
  const carried = deps(graph, WEB);
  assert(
    PAGE_MODULES.every((m) => carried.includes(m)),
    WEB + " no longer re-exports " + PAGE_MODULES.filter((m) => !carried.includes(m)).join(", ") +
      ": the reason this guard exists has been split away (card 6057) - delete this file with it.",
  );
});
