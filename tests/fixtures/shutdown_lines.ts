// Line asserts shared by the shutdown report tests: a report line is checked for its DEPTH and the FACTS it
// carries (names, pids, counts), never for the sentence around them.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";

/** `line` sits at `depth` (two spaces a level) and carries every fact. */
export function assertLine(line: string, depth: number, ...facts: (string | RegExp)[]) {
  assertEquals(line.length - line.trimStart().length, depth * 2, "the depth of: " + line);
  assertHas(line, ...facts);
}

/** `line` carries every fact: a string as a substring, a RegExp as a match. */
export function assertHas(line: string, ...facts: (string | RegExp)[]) {
  for (const f of facts) {
    if (typeof f === "string") assertStringIncludes(line, f);
    else assert(f.test(line), f + " is not in: " + line);
  }
}

/** Each count with its kind, as a whole word: "1 agent" does not pass for "1 agents". */
export function assertCounts(line: string, counts: string[]) {
  for (const c of counts) {
    assert(new RegExp("\\b" + c + "\\b").test(line), c + " is not in: " + line);
  }
}
