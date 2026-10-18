/**
 * THE AUDIT'S OWN TEETH, and the gate that makes it a rule rather than a report somebody once ran.
 *
 * `tools/list_audit.ts` reports every duplicated string-list literal and every hand-written union whose
 * members a list already names. Reporting is not a rule: a report is read by the person who ran it, and
 * the next duplicate is written by somebody else. So the two tests here are the two ways this audit has
 * to be able to FAIL -
 *
 *   1. the scanner must still SEE the shapes it was written for, including from a fixture that has them
 *      on purpose and a comment, a template body and a regex that must NOT be mistaken for code. A
 *      scanner that has gone quiet passes every other check in this file.
 *   2. every duplicate in 2+ PRODUCTION places must be a question this repo has answered in the ledger
 *      (`LEDGER` in `tools/list_audit.ts`), and every row must still be true: a row that says "derived"
 *      and has been re-copied fails, and so does a row that says "distinct" about a duplicate that is
 *      gone. A ledger nobody re-checks is a ledger that rots in both directions.
 */
import { assert, assertEquals } from "@std/assert";
import { fromFileUrl } from "@std/path";
import {
  audit,
  candidates,
  isJudged,
  LEDGER,
  orderOf,
  report,
  scanText,
} from "../tools/list_audit.ts";

const ROOT = fromFileUrl(new URL("..", import.meta.url)).replace(/\/$/, "");

Deno.test("the scanner finds the two shapes it exists for, and only where they are CODE", () => {
  const fixture = [
    'const A = ["alpha", "beta"];',
    'const B = ["alpha", "beta"];',
    'type T = "alpha" | "beta";',
    'if (!["gamma", "delta"].includes(x)) throw new Error("no");',
    '// a comment that says ["alpha", "beta"] once more',
    'const DOC = `["alpha", "beta"] in a template body`;',
    'const RE = /["alpha", "beta"]/;',
  ].join("\n");
  const { arrs, unions } = scanText("fixture.ts", fixture);
  // THREE lists: the two copies and the membership test. Not four, and not six - the comment, the
  // template body and the regex character class are not code.
  assertEquals(arrs.map((a) => orderOf(a.items)), ["alpha, beta", "alpha, beta", "gamma, delta"]);
  assertEquals(arrs.map((a) => a.shape), ["const", "const", "membership"]);
  assertEquals(arrs.map((a) => a.at), ["fixture.ts:1", "fixture.ts:2", "fixture.ts:4"]);
  assertEquals(unions.map((u) => orderOf(u.items)), ["alpha, beta"]);
  assertEquals(candidates({ files: 1, arrs, unions }).map((g) => g.key), [
    "duplicate: alpha, beta",
    "shadow-union: alpha | beta",
  ]);
});

Deno.test("what the gate judges, and what it deliberately does not", () => {
  const g = (kind: "duplicate" | "shadow-union" | "duplicate-union", production: number) => ({
    key: "k",
    kind,
    items: [],
    places: [],
    production: new Array(production).fill("loom/x.ts:1"),
  });
  assert(isJudged(g("duplicate", 2)), "a list written twice in production is a question");
  assert(isJudged(g("shadow-union", 2)), "so is a union that spells a list's members by hand");
  assertEquals(
    isJudged(g("duplicate", 1)),
    false,
    "one production place cannot drift against itself",
  );
  assertEquals(
    isJudged(g("duplicate-union", 3)),
    false,
    "a union TYPE repeated in three modules is three modules' own contract, not one fact with two homes",
  );
});

Deno.test("every production duplicate is a JUDGED question, and no ledger row is stale", async () => {
  const a = await audit(ROOT);
  assert(a.files > 300, "the scan must walk the tree, and it read " + a.files + " files");
  assert(a.judged.length > 0, "the scan must find the duplicates this gate is about");
  assertEquals(
    a.unjudged,
    [],
    report(a) +
      "\n\nA duplicate list in production is not an error: it is a question, and the answer is one row " +
      "in LEDGER (tools/list_audit.ts) saying either that the copies now read one declaration, or which " +
      "two questions the two places answer.",
  );
  assertEquals(a.stale, [], report(a));
  assert(Object.keys(LEDGER).length > 0, "a ledger with no rows would judge nothing");
});
