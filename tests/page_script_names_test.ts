// THE GATE ON THE INLINE PAGE SCRIPTS, and the two failures of 2026-10-06 it exists for.
//
// The page's script is a template literal, so `deno check` and `deno lint` read the LITERAL and never the
// code the browser gets: an authOk() call left behind by a merge, and a composer behaviour filed into a
// string that `/` does not inline, both shipped with every static gate green. What is asserted here is the
// rule the codebase states in prose -- a name a string USES must be declared in that string, declared by an
// EARLIER string on the same page, or be a DOM global -- over the pages built by their own builders
// (loomd/page_script_names.ts, where the mapping and the rule are explained).
//
// The numbers are printed, not inferred: a green run says how many strings, how many declared names and how
// many cross-string references it measured, because a check that measured nothing also passes.
import { assert, assertEquals } from "@std/assert";
import { checkPageScripts, formatFindings, formatReport } from "../loomd/page_script_names.ts";

Deno.test("the inline page scripts: every name they use is one their page has", async () => {
  const report = await checkPageScripts();
  console.log(formatReport(report));
  assert(report.findings.length === 0, "\n" + formatFindings(report.findings));
});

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
