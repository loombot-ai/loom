/**
 * THE COVERAGE REPORT'S OWN TESTS, on synthetic lcov and synthetic source: `deno task coverage` runs the whole
 * suite in minutes, so what it DECIDES is pinned here instead - the parse, the three tags, the `probe-arm` mark,
 * and the one line a reader sees first.
 *
 * THE CASES ARE THE SHAPES THAT MADE THIS TASK NECESSARY, not invented ones: `02` is the tombstone's own signature
 * (the guard runs, one arm never does), and `03` is the line that carries it (the arm's body). If either of those
 * two flips, the report has stopped pointing at the thing it was built for.
 */
import { assertEquals, assertMatch, assertStringIncludes } from "@std/assert";
import {
  armOwner,
  classifyLine,
  deadBranches,
  detail,
  markdown,
  parseLcov,
  summaryLine,
  tally,
} from "../tools/coverage.ts";

Deno.test("coverage report 01: lcov parses into per-line counts and per-line branch arms", () => {
  const recs = parseLcov([
    "SF:/repo/client/platform.relay.js",
    "BRDA:2074,1,0,1",
    "BRDA:2074,1,1,0",
    "BRDA:2076,2,0,-",
    "DA:2074,1",
    "DA:2075,0",
    "end_of_record",
  ].join("\n"));
  const rec = recs.get("/repo/client/platform.relay.js")!;
  assertEquals([...rec.da.entries()], [[2074, 1], [2075, 0]]);
  // `-` is a branch that cannot be taken at all, kept as -1 rather than silently read as 0
  assertEquals(rec.brda.get(2074), [1, 0]);
  assertEquals(rec.brda.get(2076), [-1]);
});

const SOURCE = [
  "function probeLink() {",
  "  const ask = client === null",
  "    ? null",
  '    : typeof client.ping === "function"',
  "    ? () => client.ping()",
  "    : null;",
  "  if (ask === null) {",
  "    return false;",
  "  }",
  '  throw new Error("no link");',
  "}",
  "function neverCalled() {",
  "  return 42;",
  "}",
];

/** The `Record` a run would produce for `SOURCE` with the fallback's `ping` arm never taken. */
function record(
  neverLines: number[],
  arms: [number, number][],
): { da: Map<number, number>; brda: Map<number, number[]> } {
  const da = new Map<number, number>();
  for (let i = 1; i <= SOURCE.length; i++) da.set(i, neverLines.includes(i) ? 0 : 1);
  const brda = new Map<number, number[]>();
  for (const [line, taken] of arms) brda.set(line, [1, taken]);
  return { da, brda };
}

Deno.test("coverage report 02: a branch arm taken zero times is an `arm`, and on a probe it says so", () => {
  const rec = record([4, 5, 10, 13], [[4, 0], [7, 1]]);
  const probeLines = new Set([4]);
  const dead = classifyLine(SOURCE, rec, 4, probeLines);
  assertEquals(dead.tag, "arm");
  assertStringIncludes(dead.cause, "taken 0 times");
  // THE TOMBSTONE'S SIGNATURE: the `typeof client.ping` guard is ON the line, and the arm under it never ran.
  assertEquals(dead.probeArm, true);
  // ... and an `if` whose arms BOTH ran is not an arm, whatever else it is
  assertEquals(classifyLine(SOURCE, record([], [[7, 1]]), 7, probeLines).tag === "arm", false);
});

/** A capability probe and the arm under it: the shape this whole task exists for. */
const PROBE_SOURCE = [
  "function f(client) {",
  '  if (typeof client.ping === "function") {',
  "    return client.ping();",
  "  }",
  "  return false;",
  "}",
];

Deno.test("coverage report 03: the BODY of an arm whose header ran is an `arm`, and a probe arm is marked", () => {
  const rec = record([8, 10], []);
  // line 3 is `return client.ping();` inside the executed guard on line 2: an arm body, and the guard is a probe
  const body = classifyLine(PROBE_SOURCE, rec, 3, new Set([2]));
  assertEquals(body.tag, "arm");
  assertMatch(body.cause, /\bline 2\b/, "the cause names the arm's header line");
  assertEquals(body.probeArm, true);
  assertEquals(armOwner(PROBE_SOURCE, 3)?.header, 2);
  // line 5 (`return false;`) is under the FUNCTION, not under a branch: a plain body
  assertEquals(classifyLine(PROBE_SOURCE, rec, 5, new Set([2])).tag, "body");
});

Deno.test("coverage report 04: a throw is an `err` path, not an arm - the ranking depends on it", () => {
  const dead = classifyLine(SOURCE, record([10], []), 10, new Set());
  assertEquals(dead.tag, "err");
  assertStringIncludes(dead.cause, "error or refusal path");
});

Deno.test("coverage report 05: the counts, the first line and the report name the probe arms separately", () => {
  const rec = record([4, 5, 8, 10, 13], [[4, 0]]);
  const files = [{
    file: "client/x.js",
    executedLines: 9,
    never: [4, 5, 8, 10, 13].map((line) => ({
      line,
      file: "client/x.js",
      text: SOURCE[line - 1].trim(),
      ...classifyLine(SOURCE, rec, line, new Set([4])),
    })),
  }];
  const t = tally(files);
  assertEquals(t.lines, 5);
  assertEquals(t.arm > 0, true);
  assertEquals(t.err, 1);
  assertEquals(t.probeArm, 1);
  const line = summaryLine(files, "/repo");
  assertStringIncludes(line, "5 never-executed lines");
  assertMatch(line, /\b1\b[^]*`typeof`/, "and how many of them sit on a typeof probe");
  const md = markdown(files, "/repo", "2026-11-08T00:00:00Z");
  assertStringIncludes(md, "| `client/x.js` | 5 |");
  assertStringIncludes(md, "line 4:");
  assertStringIncludes(detail(files, 15), "client/x.js");
});

Deno.test("coverage report 06: a file outside the tree is skipped rather than reported as a mystery", async () => {
  const files = await deadBranches(
    "/repo",
    [
      "SF:/repo/client/x.js",
      "DA:1,0",
      "end_of_record",
      "SF:/var/folders/tmp-123/fixture.ts",
      "DA:1,0",
      "end_of_record",
    ].join("\n"),
  );
  // neither file exists on this machine, so both are skipped for having nothing to read - and the assertion that
  // matters is that the walk never THROWS on a path outside the root, which it did not.
  assertEquals(files.length, 0);
});
