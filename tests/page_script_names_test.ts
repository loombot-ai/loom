// THE GATE ON THE INLINE PAGE SCRIPTS, and the two failures of 2026-10-06 it exists for.
//
// The page's script is a template literal, so `deno check` and `deno lint` read the LITERAL and never the
// code the browser gets: an authOk() call left behind by a merge, and a composer behaviour filed into a
// string that `/` does not inline, both shipped with every static gate green. What is asserted here is the
// rule the codebase states in prose -- a name a string USES must be declared in that string, declared by an
// EARLIER string on the same page, or be a DOM global -- over the pages built by their own builders
// (loombot/page_script_names.ts, where the mapping and the rule are explained).
//
// The numbers are printed, not inferred: a green run says how many strings, how many declared names and how
// many cross-string references it measured, because a check that measured nothing also passes.
import { assert, assertEquals } from "@std/assert";
import { checkPageScripts, formatFindings, formatReport } from "../loombot/page_script_names.ts";

/**
 * THE UNMUTATED REPORT, COMPUTED ONCE. `checkPageScripts()` hands every module of every page to the
 * TypeScript compiler and takes ~23s on this box (measured 2026-11-24, three runs: 23.7s / 23.4s / 22.4s).
 * Two tests here read the same unmuted report and used to compute it twice, and a third re-read it for its
 * first half; the file was paying ~70s of CPU for two facts. The MUTATED runs stay their own calls - each is
 * a proof the gate can report a fault, so they cannot share a cache.
 */
const REPORT = await checkPageScripts();

// A CHECK NOTHING CAN VIOLATE IS NOT TESTED -- break it and see. One run, both directions:
//
//   loomPageScriptGateMissing()   a name NO string declares           -> must be reported, by name
//   saveDraft()                   a name PANEL_JS (earlier on `/`) declares -> must NOT be
//
// The mutation is handed to the same code the run above uses rather than written into a page builder: the
// tree stays clean, and what is being tested is the rule, not a copy of it.
Deno.test("the inline page scripts: the gate names a name the page does not have, and allows one it does", async () => {
  const report = await checkPageScripts({
    also: {
      page: "/",
      chunk: {
        key: "gate-mutation",
        from: "tests/page_script_names_test.ts the mutation",
        text: "loomPageScriptGateMissing();\nsaveDraft();\n",
      },
    },
  });
  const named = report.findings.filter((f) => f.name === "loomPageScriptGateMissing");
  assertEquals(named.length, 1, "\n" + formatFindings(report.findings));
  assert(
    named[0].where.includes("page /"),
    "the name is a fault of the page that loads the string: " + named[0].where,
  );
  assertEquals(report.findings.length, 1, "\n" + formatFindings(report.findings));
  assert(
    report.cross.some((c) => c.page === "/" && c.name === "saveDraft"),
    "saveDraft is declared by an earlier string on `/`, so it is a cross-string reference, not a fault:\n" +
      formatReport(report),
  );
});

// THE OTHER HALF OF THE SAME PROOF, and the one this tree depends on since KaTeX became a file of its own
// (2026-10-14): the session page's script USES `katex` and declares it nowhere -- it is declared by a file
// the document loads AHEAD of it. That fact is only in the gate's input because `page_assets.ts` says so
// (`BEFORE`), so the gate has to be told, and taking the file away has to be a fault it names.
//
// Both halves in one run, because one of them alone proves nothing: a gate that reported `katex` always
// would fail the first test in this file, and a gate that never reported it would let the library be deleted
// from the document without a word.
// ONE TEST, BOTH DIRECTIONS. This used to be two: the unmuted report above (every name is one its page has)
// and this one, which read THE SAME unmuted report again for its first half and then took the library away.
// The first half was a RESTATEMENT of the test above - the same `report.findings.length === 0`, on the same
// report - so the two are one test now, and the proof that the gate can find a fault is the half that was
// only here. Measured 2026-11-24: `checkPageScripts()` is ~23s, and the file was paying it three times for
// two facts (the unmuted report, the mutation that must be reported, the library that must be a reference).
Deno.test("the inline page scripts: every name is one its page has, a name from another file is a reference, and taking the file away is a fault", async () => {
  const report = REPORT;
  console.log(formatReport(report));
  assert(report.findings.length === 0, "\n" + formatFindings(report.findings));
  const cross = report.cross.filter((c) => c.name === "katex");
  // ONE ENTRY SINCE 2026-10-23, and the report says why: the gate walks the document, and `/`, `/session/<id>` and
  // the three settings addresses are the SAME document (`routes.ts` `page()`). It was two entries from
  // 2026-10-22 - the picker was the session document with no session in it, so the library ahead of its
  // script was ahead of the picker's too - and three for a day, when `/settings` was a page of its own.
  assertEquals(
    cross.map((c) => c.page),
    ["/"],
    "\n" + formatReport(report),
  );
  assert(
    cross[0].declaredBy.includes("katex.min.js") && cross[0].declaredBy.includes("its own script"),
    "the report says it comes from another script, and which file: " + cross[0].declaredBy,
  );

  // THE LIBRARY, TAKEN AWAY: the same run, with the one file the session page is served ahead of its script.
  const gone = await checkPageScripts({ without: { page: "/", key: "katex" } });
  const named = gone.findings.filter((f) => f.name === "katex");
  assertEquals(named.length, 1, "\n" + formatFindings(gone.findings));
  assert(
    named[0].where.includes("page / "),
    "the fault belongs to the page that loads the string using it: " + named[0].where,
  );
  assertEquals(
    gone.cross.filter((c) => c.name === "katex").map((c) => c.page),
    [],
    "and it is no longer a reference where it was taken away: the fault belongs to the document that lost " +
      "the file, and there is one document",
  );
});
