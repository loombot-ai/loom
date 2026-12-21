/**
 * THE SELECTION, asserted against THIS repository's own graph — which is the point of the tool: a fixture
 * would pass with any implementation, while these assertions fail the moment the scan stops reading a file.
 *
 * WHAT IS ASSERTED: that a change to a module a test imports selects that test, that an import TWO HOPS away
 * still selects it, that a changed test file selects itself, that a shared fixture selects everyone who uses
 * it, that a change nothing imports selects NOTHING — a typo is not a wildcard — that the specifier scan
 * reads code rather than comments, and that the tasks still point where their names say they do.
 *
 * WHAT IS DELIBERATELY NOT: the runner. Whether `deno test` is spawned with the right argv is not something
 * a test INSIDE that run can observe, and a test that asserted it would be asserting a string, not a
 * selection.
 *
 * The graph is built ONCE, at module scope: it is the same graph for every assertion here, and it costs a
 * read of ~250 small files.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
import {
  buildGraph,
  changedPaths,
  deps,
  fallbackReason,
  graphSeed,
  impact,
  importEdges,
  importSpecifiers,
  isTypeEdge,
  parseNameList,
  parsePorcelain,
  plan,
  reachable,
  repoRoot,
  scannedTrees,
  selectTests,
  SUPPORT_MAP,
  SUPPORT_TREES,
  supportStarts,
  testFiles,
  unreached,
} from "../tools/test_changed.ts";
import type { Graph } from "../tools/test_changed.ts";

const NL = String.fromCharCode(10);
const ROOT = repoRoot();
const TESTS = await testFiles(ROOT);
const GRAPH = await buildGraph(ROOT, TESTS);

/** The brief's own example, and the file the whole suite is busiest about: it imports loom/sessions.ts. */
const SESSIONS_TEST = "tests/sessions_test.ts";

Deno.test("the graph is THIS repo: every test file is a node, and the edges are real", () => {
  assert(TESTS.length > 50, "expected to find the suite, found " + TESTS.length + " test files");
  assertEquals(
    TESTS.filter((t) => !GRAPH.has(t)),
    [],
    "a test file is missing from the graph, so the walk never started from it",
  );
  const edges = [...GRAPH.values()].reduce((n, ds) => n + ds.length, 0);
  assert(
    edges > 100,
    "only " + edges + " import edges: the specifier scan is broken, not the repo",
  );
  // AND THE KINDS REACH THE GRAPH, not just the edges: a walk with every edge marked value would pass
  // every assertion above.
  const typed = [...GRAPH.values()].reduce(
    (n, ds) => n + ds.filter((d) => d.kind === "type").length,
    0,
  );
  assert(typed > 10, "only " + typed + " type edge(s): the kind is not being read");
  // A graph that never left tests/ would still have edges from test to test helper, so this is what says
  // the walk FOLLOWS an import rather than stopping at the file that names it.
  assert(GRAPH.size > TESTS.length, "the graph never left tests/");
});

Deno.test("a change to loom/sessions.ts selects tests/sessions_test.ts", () => {
  const selected = selectTests(["loom/sessions.ts"], GRAPH, TESTS);
  assert(
    selected.includes(SESSIONS_TEST),
    "loom/sessions.ts selected " + selected.length + " files, without " + SESSIONS_TEST,
  );
  assertEquals(
    selected.filter((f) => !TESTS.includes(f)),
    [],
    "the selection named something that is not a test file",
  );
});

Deno.test("an import TWO HOPS away still selects the test — the walk is transitive", () => {
  // tests/sessions_test.ts imports ../loom/sessions.ts, which imports a module that reaches this one. So it
  // is NOT a direct import of the test, and a one-level scan would miss every break in it.
  const deep = "loom/cli/transcript.ts";
  const direct = deps(GRAPH, SESSIONS_TEST);
  assert(
    !direct.includes(deep),
    deep + " is a direct import of " + SESSIONS_TEST +
      " now, so this case proves nothing: pick another",
  );
  assert(
    direct.some((d) => reachable(GRAPH, [d]).has(deep)),
    "no single import of " + SESSIONS_TEST + " reaches " + deep +
      ", so the case is not two hops long",
  );
  assert(
    selectTests([deep], GRAPH, TESTS).includes(SESSIONS_TEST),
    deep + " is two hops from the test and selected nothing for it",
  );
});

Deno.test("a changed test file selects ITSELF — that is the selection's floor", () => {
  for (const t of TESTS) {
    assert(selectTests([t], GRAPH, TESTS).includes(t), t + " does not select itself");
  }
  // And the REASON the report prints says so, rather than naming a module on the other side of the edge.
  assertEquals(impact([SESSIONS_TEST], GRAPH, TESTS).get(SESSIONS_TEST), SESSIONS_TEST);
});

Deno.test("a changed test FIXTURE selects everyone who uses it, and is not itself a test", () => {
  const users = selectTests(["tests/poll.ts"], GRAPH, TESTS);
  assert(users.includes(SESSIONS_TEST), "tests/poll.ts must select " + SESSIONS_TEST);
  assert(
    users.length > 5,
    "tests/poll.ts is shared, but selected only " + users.length + " file(s)",
  );
  assert(!users.includes("tests/poll.ts"), "a helper is not a test file");
});

Deno.test("a change NOTHING imports selects nothing: a typo is not a wildcard", () => {
  const unimported = "tools/turn_latency.ts";
  assert(
    !GRAPH.has(unimported),
    unimported + " is in the graph now — a real unimported file is the case here, so pick another",
  );
  assertEquals(selectTests([unimported], GRAPH, TESTS), []);
  assertEquals(selectTests(["loom/no_such_module_at_all.ts"], GRAPH, TESTS), []);
});

Deno.test("a text-imported asset is an EDGE: a change to shared/panel.css selects its tests", () => {
  // `shared/sheet_text.ts` names it with `import PANEL from "./panel.css" with { type: "text" }`.
  // A non-TS file an import resolves to is a node with an edge from its importer, so a change to it
  // selects every test that transitively imports that importer — the stale `loombot/page_assets.json`
  // that got pushed twice did so because `loombot_page_assets_test.ts` only ran in CI.
  const css = "shared/panel.css";
  assert(
    deps(GRAPH, "shared/sheet_text.ts").includes(css),
    "shared/sheet_text.ts has no edge to " + css,
  );
  const selected = selectTests([css], GRAPH, TESTS);
  assert(
    selected.includes("tests/loombot_page_assets_test.ts"),
    css + " selected " + selected.length + " test file(s), without loombot_page_assets_test.ts",
  );
  assert(
    selected.includes("tests/css_one_definition_test.ts"),
    css + " did not select tests/css_one_definition_test.ts, which imports it directly",
  );
  // THE NEW HALF IS THE FILTER: `selectTests` already reached the asset through the graph, and the bug
  // was that `graphSeed` dropped the changed non-TS path before `plan` ever walked it. So the assertion
  // that pins it is the whole plan, not the walk.
  assertEquals(graphSeed([css], GRAPH), [css]);
  assert(
    plan(graphSeed([css], GRAPH), GRAPH, TESTS).run.has("tests/loombot_page_assets_test.ts"),
    css + " was seeded but did not put loombot_page_assets_test.ts in the plan's run bucket",
  );
});

Deno.test("EVERY resolved relative import target is a node and an edge, scanned like any other", async () => {
  const dir = await scratchDir("test_changed_text_imports_");
  await Deno.writeTextFile(
    join(dir, "src.ts"),
    [
      'import CSS from "./sheet.css" with { type: "text" };',
      'import DATA from "./data.json";',
      'import type T from "./types.css";',
      'import MISSING from "./missing.css";',
      'import PAGE from "./y.ts?page=2";',
      'import HASH from "./z.ts#frag";',
      'import MOD from "./mod.js";',
      "export const all = [CSS, DATA, PAGE, HASH, MOD];",
    ].join(NL),
  );
  await Deno.writeTextFile(join(dir, "sheet.css"), ".a { color: red; }\n");
  await Deno.writeTextFile(join(dir, "data.json"), "{}\n");
  await Deno.writeTextFile(join(dir, "types.css"), ".b { color: blue; }\n");
  await Deno.writeTextFile(join(dir, "y.ts"), "export const y = 2;\n");
  await Deno.writeTextFile(join(dir, "z.ts"), "export const z = 3;\n");
  // A .js module is SCANNED: its own import is an edge, not lost to a leaf special case.
  await Deno.writeTextFile(
    join(dir, "mod.js"),
    'import { t } from "./target.ts";\nexport const m = t;\n',
  );
  await Deno.writeTextFile(join(dir, "target.ts"), "export const t = 1;\n");
  const graph = await buildGraph(dir, ["src.ts"]);
  assertEquals(
    deps(graph, "src.ts").sort(),
    [
      "data.json",
      "missing.css",
      "mod.js",
      "sheet.css",
      "types.css",
      "y.ts",
      "z.ts",
    ],
    "every resolved specifier is an edge: non-TS, missing, type-only, and query/hash stripped",
  );
  assertEquals(graph.has("y.ts?page=2"), false, "the ?query was not stripped");
  assertEquals(graph.has("z.ts#frag"), false, "the #hash was not stripped");
  assertEquals(deps(graph, "mod.js"), ["target.ts"], "a .js module was treated as a leaf");
  assertEquals(deps(graph, "missing.css"), [], "a missing node has no edges of its own");
});

Deno.test("a .js module is SCANNED: relay/peer/client.ts selects every test that reaches it", () => {
  // THE LEAF-NODE REGRESSION: client/platform.relay.js imports relay/peer/client.ts. Treating non-TS
  // nodes as leaves dropped that edge and cut this selection from 11 tests to 1, silently.
  assert(
    deps(GRAPH, "client/platform.relay.js").includes("relay/peer/client.ts"),
    "client/platform.relay.js has no edge to relay/peer/client.ts",
  );
  const selected = selectTests(["relay/peer/client.ts"], GRAPH, TESTS);
  assert(
    selected.includes("tests/relay_peer_client_test.ts"),
    "relay/peer/client.ts did not select tests/relay_peer_client_test.ts",
  );
  assert(
    selected.length >= 11,
    "relay/peer/client.ts selected only " + selected.length + " test file(s)",
  );
});

Deno.test("plan never hands a non-checkable changed asset to `deno check`", () => {
  const css = "shared/panel.css";
  const p = plan([css], GRAPH, TESTS);
  assertEquals(p.check.includes(css), false, css + " was handed to deno check");
  assertEquals(p.skipped.includes(css), false, css + " was reported as a skipped type check");
  // The filter drops only non-checkable paths: a checkable changed file is still checked.
  const lonely = "tools/this_file_is_reached_by_nothing_at_all.ts";
  assert(
    plan([lonely], GRAPH, TESTS).check.includes(lonely),
    "a checkable changed file no test reaches was dropped from check",
  );
});

Deno.test("a changed .md or .json that nothing imports is STILL unreached", async () => {
  const changed = ["loom/README.md", "tools/bedrock_cache_probe.json"];
  for (const p of changed) {
    assert((await Deno.stat(join(ROOT, p))).isFile, p + " is gone — pick another file");
    assert(!GRAPH.has(p), p + " is in the graph now — pick a file nothing imports");
  }
  // Neither is a graph node, so the changed-file filter does not seed it, and no test reaches it.
  assertEquals(graphSeed(changed, GRAPH), []);
  const p = plan(graphSeed(changed, GRAPH), GRAPH, TESTS);
  assertEquals(unreached(changed, p.all), [...changed].sort());
});

Deno.test("a change to the tool selects the files that test it", () => {
  assert(
    selectTests(["tools/test_changed.ts"], GRAPH, TESTS).includes("tests/test_changed_test.ts"),
  );
  assert(
    selectTests(["tests/env_isolation_test.ts"], GRAPH, TESTS).includes(
      "tests/env_isolation_test.ts",
    ),
  );
});

Deno.test("the specifier scan reads CODE: a comment is not an edge, a multi-line import is", () => {
  const src = [
    '// see import "./hidden.ts" for the shape this replaced',
    '/* export { x } from "../also-hidden.ts" */',
    'import { a } from "./one.ts";',
    'import type { T } from "../two.ts";',
    "import {",
    "  b,",
    "  c,",
    '} from "./three.ts";',
    'export { d } from "./four.ts";',
    'export * from "./five.ts";',
    'const lazy = await import("./six.ts");',
    'const computed = await import(LIB + "/seven.ts");',
    'import { z } from "@std/assert";',
    'import { n } from "https://example.invalid/remote.ts";',
    "const re = /don't/;",
    'import { after } from "./eight.ts";',
  ].join(NL);
  assertEquals(importSpecifiers(src).sort(), [
    "../two.ts",
    "./eight.ts",
    "./five.ts",
    "./four.ts",
    "./one.ts",
    "./six.ts",
    "./three.ts",
  ]);
});

Deno.test("git output parsing: an untracked file, a modified one, and BOTH names of a rename", () => {
  // `git status --porcelain -z`: "<XY> <path>NUL", and for a rename the ORIGINAL path in its own field.
  const porcelain = " M loom/sessions.ts" + String.fromCharCode(0) + "?? loom/brandnew.ts" +
    String.fromCharCode(0) + "R  tests/new_test.ts" + String.fromCharCode(0) + "tests/old_test.ts" +
    String.fromCharCode(0);
  assertEquals(parsePorcelain(porcelain), [
    "loom/sessions.ts",
    "loom/brandnew.ts",
    "tests/new_test.ts",
    "tests/old_test.ts",
  ]);
  assertEquals(parseNameList("loom/a.ts" + String.fromCharCode(0) + "loom/b.ts"), [
    "loom/a.ts",
    "loom/b.ts",
  ]);
});

Deno.test("the tasks: `test` is the selection, `test:all` is the whole suite, `check` is the ONE gate", async () => {
  const cfg = JSON.parse(await Deno.readTextFile(join(ROOT, "deno.json"))) as {
    tasks: Record<string, string>;
  };
  const tasks = cfg.tasks;
  assertEquals(tasks["test:changed"], "deno run -A tools/test_changed.ts");
  // THE DEFAULT IS THE SELECTION, and this is the point of the card (t20261108-042014-c746): the DEFAULT
  // outranks a sentence in a brief, so what a lane gets by typing the task with no arguments must be the
  // cheap thing. Both names run this file — one entry point, two spellings, so they cannot drift apart.
  assertEquals(tasks.test, "deno run -A tools/test_changed.ts");
  // AND THE WHOLE SUITE KEEPS ITS OWN NAME, byte-identical to what `test` was before 2026-11-08: the disk
  // gate first, then the runner's door, with no file list. This is what the push hook's gate runs.
  assertEquals(tasks["test:all"], "deno task disk && deno run -A tools/run_tests.ts");
  // ONE GATE, NAMED `check`: fmt first, then lint, then the type checks of the entries no TEST imports (so
  // nothing else checks them), then the whole suite. Asserted as PROPERTIES rather than as the exact string:
  // this test is here to catch the gate being swapped for something SMALLER - `fast` was `check` with ONE
  // TOKEN swapped (`test:changed` for `test`) and still selected 123 of 186 test files, so it was deleted
  // rather than renamed - and a literal that must be edited whenever the thing it guards grows teaches
  // people to edit it.
  assert(
    tasks.check.startsWith("deno fmt --check && deno lint && "),
    "`check` no longer formats and lints first: " + tasks.check,
  );
  // THE ONE ENTRY POINT IS GONE, and this property is what replaces it (2026-10-19, card
  // t20261019-101809-592b). The step used to name a file no test imports - `relay/peer/main.ts` first
  // (deleted once nothing reached it, card t20261019-072258-74fb), then `relay/peer/dev_check.ts` - and
  // the reading that night was that naming entries one at a time had missed 54 of the tree's 440
  // `.ts`/`.tsx` files: reached by NEITHER the check nor any test's import graph, `loombot/main.ts` (the
  // daemon's own binary) among them. So the step is no longer a list of entries and there is nothing to name
  // here: `tools/check_tree.ts` hands EVERY file to `deno check` as a root, and the only files left out
  // are the ones it excludes BY NAME WITH A REASON. Those are asserted in `tests/check_tree_test.ts` - each
  // must still exist and must still FAIL `deno check` - so this test asserts the wiring, and that file
  // holds the names.
  assert(
    tasks.check.includes("tools/check_tree.ts"),
    "`check` no longer type-checks the tree, so the files no test imports are unchecked again: " +
      tasks.check,
  );
  for (const gone of ["fast", "test:fast", "test:slow", "lane:time", "lane:list"]) {
    assert(
      !(gone in tasks),
      "deno.json still has `" + gone +
        "`: `fast` and `test:fast` were the two-token gate and the lanes table behind the rest is gone -" +
        " there is ONE gate, `deno task check`, and `test:changed` is the inner loop it runs in full",
    );
  }
  // The whole-suite property moved BEHIND the wrapper (2026-10-24): the task line delegates, and
  // `tools/run_tests.ts` carries the flags and the args - `tests/run_tests_test.ts` pins that those
  // args are the whole suite with NO file list, which is the property this used to pin on the line itself.
  assert(
    tasks["test:all"].endsWith("deno run -A tools/run_tests.ts"),
    "`test:all` no longer runs the suite through the runner's door: " + tasks["test:all"],
  );
  // **THE LOCAL GATE RUNS THE SELECTION, AND CI RUNS THE SUITE** (2026-12-16). This asserted the opposite -
  // `check` ends with `test:all` - for a reason that was sound until it was measured: a gate is a full run,
  // and a push judged by a selection is a push nothing checked. What changed is the MEASUREMENT, not the
  // principle: the full suite run in parallel dies of SIGSEGV about half the time on this machine (4 of the 8
  // pre-push logs kept on 2026-12-16; the same suite run SEQUENTIALLY passed 3131 tests in 16m24s, and a
  // two-file parallel run passed 116), so the local gate was refusing pushes for a reason that had nothing to
  // do with the code. The selection is now what the push gate runs, and the whole suite is the CI job's - which
  // is the arrangement the two properties below spell out.
  assert(
    /deno task test:changed(\s|$)/.test(tasks.check),
    "`check` no longer runs the selection, so the local gate is neither fast nor the thing that was measured " +
      "to be stable here: " + tasks.check,
  );
  // AND THE WHOLE SUITE MUST STILL BE REACHABLE BY ITS OWN NAME, because that is what CI runs: a gate that
  // stopped naming it would leave the suite with no caller at all.
  assert(
    tasks["test:all"].includes("tools/run_tests.ts"),
    "`test:all` no longer runs the suite: " + tasks["test:all"],
  );
});

Deno.test("no document tells a reader to run the deleted `fast` task", async () => {
  // THE GREP THE CARD ASKED FOR, as a test rather than as a habit: `fast` was one token away from `check`
  // and selected two thirds of the suite, so its NAME was the whole problem - and a name survives in prose
  // long after the task is gone (card t20261019-063715-1525, "so nothing still teaches it"). Historical
  // measurements that NAME the old command are left where they are: `docs/library-inventory.md` is a
  // generated snapshot of the personal library, and the board records in loom-hq are records of what was
  // done on a date. This list is the documents a reader is told to read.
  for (const doc of ["README.md", "AGENTS.md", "tests/README.md"]) {
    const text = await Deno.readTextFile(join(ROOT, doc));
    assert(
      !text.includes("deno task fast"),
      doc + " still tells a reader to run `deno task fast`, which was deleted 2026-10-19 -" +
        " the inner loop is `deno task test:changed` and the gate is `deno task check`",
    );
  }
});

Deno.test("the timing calibration is gone: no table, no guard, nothing that measures a file", async () => {
  for (const gone of ["tools/lanes.ts", "tests/lanes_guard_test.ts"]) {
    const there = await Deno.stat(join(ROOT, gone)).then(() => true, () => false);
    assert(
      !there,
      gone + " is back: the selection is static, and a wall time is a claim about a MACHINE",
    );
  }
});

Deno.test("an edge has a KIND: import type, export type, the inline form, and a value naming wins", () => {
  // EVERY SPELLING the case that added this named, plus the one that must NOT read as a type edge: a
  // statement with one binding that is loaded.
  const src = [
    'import type { T } from "./a.ts";',
    'import type D from "./b.ts";',
    'import type * as ns from "./c.ts";',
    'export type { U } from "./d.ts";',
    'export type * from "./e.ts";',
    'import { type V } from "./f.ts";',
    'import { type W, type X } from "./g.ts";',
    'import { type Y, z } from "./h.ts";',
    'import { A } from "./i.ts";',
    'export { B } from "./j.ts";',
    'export * from "./k.ts";',
    'import "./l.ts";',
    'const lazy = await import("./m.ts");',
    'import type { T2 } from "./n.ts";',
    'import { T2 as loaded } from "./n.ts";',
  ].join(NL);
  const kind = new Map(importEdges(src).map((e) => [e.spec, e.kind] as const));
  for (const t of ["./a.ts", "./b.ts", "./c.ts", "./d.ts", "./e.ts", "./f.ts", "./g.ts"]) {
    assertEquals(kind.get(t), "type", t + " names TYPES only, and must be a type edge");
  }
  for (const v of ["./h.ts", "./i.ts", "./j.ts", "./k.ts", "./l.ts", "./m.ts"]) {
    assertEquals(kind.get(v), "value", v + " LOADS something, and must be a value edge");
  }
  // ONE specifier, named twice with different kinds: the VALUE naming wins, because that module IS
  // loaded. This is `loombot/web.ts` exactly, which re-exports a function and a type from one file.
  assertEquals(kind.get("./n.ts"), "value", "./n.ts is loaded by its second import");
  // and the older reader of this scan still sees every edge, either kind.
  assertEquals(importSpecifiers(src).length, 14);
});

Deno.test("a TYPE edge is real HERE: loom/providers/types.ts is named as a type and LOADED by nobody", () => {
  assert(
    isTypeEdge(GRAPH, "loombot/web_items.ts", "loombot/notices.ts"),
    "loombot/web_items.ts no longer names ./notices.ts as a type: pick another pair",
  );
  const all = selectTests(["loom/providers/types.ts"], GRAPH, TESTS);
  assert(
    all.length > 50,
    "only " + all.length + " test file(s) reach it, so this case has gone stale",
  );
  assertEquals(
    selectTests(["loom/providers/types.ts"], GRAPH, TESTS, "value"),
    [],
    "something LOADS loom/providers/types.ts now: pick another types-only module",
  );
  // THE VALUE WALK IS A SUBSET of the walk over every edge — nothing is IN the set to run that the whole
  // graph did not reach, which is what says a type edge was CLASSIFIED rather than dropped. Measured on
  // loombot/notices.ts, which both walks reach, so the check is not vacuous.
  const both = selectTests(["loombot/notices.ts"], GRAPH, TESTS);
  const loaded = selectTests(["loombot/notices.ts"], GRAPH, TESTS, "value");
  assert(
    loaded.length > 0 && loaded.length < both.length,
    "loombot/notices.ts is reached " + loaded.length + " way(s) by value and " + both.length +
      " in all: pick another",
  );
  assertEquals(
    loaded.filter((t) => !both.includes(t)),
    [],
    "the value walk reached a test the whole graph did not",
  );
});

Deno.test("a change behind a TYPE edge still selects something: the check bucket is never empty", () => {
  const p = plan(["loom/providers/types.ts"], GRAPH, TESTS);
  assertEquals([...p.run.keys()], [], "nothing LOADS it, so nothing is run — that is the split");
  assert(p.check.includes("loom/providers/types.ts"), "the changed file ITSELF must be checked");
  assert(p.check.length > 50, "and the tests whose TYPES move with it: " + p.check.length);
  // THE VETO, as a property over this repo: a changed file is never in NEITHER bucket — not even one no
  // test imports at all, which is the shape a dropped type edge would have.
  const cases = [
    "loom/sessions.ts",
    "loom/providers/types.ts",
    "relay/peer/noble_entry.ts",
    "tools/turn_latency.ts",
  ];
  for (const f of cases) {
    const q = plan([f], GRAPH, TESTS);
    assert(
      q.run.size + q.check.length > 0,
      f + " selected NOTHING to run and NOTHING to check: a change nobody is told about",
    );
  }
});

Deno.test("the LIVE tests are in NO graph, and run only when NAMED: a key is not consent to spend", () => {
  // THE LIVENESS IS IN THE NAME (`tests/live/*.ts`, which Deno's discovery pattern does not match), so
  // they are not nodes here — and a test file that is not a node cannot be selected by anything.
  const live = (f: string) => f.startsWith("tests/live/");
  assertEquals(TESTS.filter(live), [], "the scan returned a live test file as a node");
  // AND THE PROVIDER THEY ARE ABOUT DOES NOT DRAG THEM IN: that file is exactly the one a person edits,
  // so this is the shape the accident would have.
  for (const changed of ["loom/providers/anthropic.ts", "loom/providers/openai.ts"]) {
    const p = plan([changed], GRAPH, TESTS);
    assertEquals([...p.run.keys()].filter(live), [], changed + " selected a LIVE test to run");
    assertEquals(p.check.filter(live), [], changed + " selected a LIVE test to type-check");
  }
});

Deno.test("deno.json reaches the live tests only from `test:live`, BY NAME", async () => {
  const cfg = JSON.parse(await Deno.readTextFile(new URL("../deno.json", import.meta.url))) as {
    tasks: Record<string, string>;
  };
  // `test` is untouched — no flag, because `--ignore` REPLACES the config's `exclude` (measured
  // 2026-10-13: it put `gym/harbor` back into the suite and two container-only fixtures started
  // failing type-check). The live files carry the exclusion themselves, in their names.
  // THE COUNT IS A LITERAL BECAUSE THE OTHER FORM NEVER WORKED. Deno's task shell does not expand the
  // `${VAR:-default}` spelling: `DENO_JOBS=${DENO_JOBS:-6}` set the variable to that literal STRING, Deno
  // could not read it as a number, and the whole suite ran ONE FILE AT A TIME - measured 2026-10-15,
  // `deno task check` 691 s against 226 s for the same test step invoked directly (six files: 103 s at the
  // literal, 43 s at 6). This pins the literal, so the idiom cannot come back.
  // **THE JOB COUNT IS GONE (2026-10-18), and that was a READING, not a preference.** `DENO_JOBS=2` was
  // taken as a hedge after the known SIGSEGV (6e6760b: "the same wall clock, one third the parallelism"),
  // and this pin kept it. Measured again on the same tree: the gate at 2 failed 12 tests in 12m23s, and
  // the same tree at the DEFAULT parallelism failed THE SAME 12 in 4m21s - three times faster, identical
  // verdict, and no segfault. A hedge that buys nothing and hides the failures is worse than no hedge: it
  // made a count of 12 look like a concurrency artefact for an hour. What it was hiding is below.
  //
  // `DENO_V8_FLAGS` is NOT the idiom this pins against: it is a plain assignment of a flag Deno already
  // understands, not a `${VAR:-default}` the task shell leaves unexpanded.  The literal is pinned for the
  // same reason as the job count -- a pin catches the next person who reaches for the spelling that
  // silently runs one file at a time. Since 2026-10-24 the step runs through `tools/run_tests.ts`, whose
  // own file carries the flag and the sentence a SIGSEGV death is answered with; the pin is the one thing
  // that says the step has a WRAPPER at all, because a task line that grew a tool looks like a rename.
  // SINCE 2026-11-08 THIS IS `test:all`: `test` is the SELECTION (card t20261108-042014-c746), and the
  // whole-suite line kept its bytes under the new name, which is what this pin is about.
  assertEquals(cfg.tasks["test:all"], "deno task disk && deno run -A tools/run_tests.ts");
  assertStringIncludes(cfg.tasks["test:live"], "tests/live/anthropic.ts");
  assertStringIncludes(cfg.tasks["test:live"], "tests/live/openai.ts");
  for (const f of ["tests/live/anthropic.ts", "tests/live/openai.ts"]) {
    assert(
      !/(^|\/)[^/]*_test\.tsx?$/.test(f),
      f + " matches Deno\u2019s discovery pattern, so the default suite would find and spend",
    );
  }
});

Deno.test("the type check a run already covers is SKIPPED AND NAMED, not silently dropped", () => {
  // CARD `t20261013-204500-c31a`, in one assertion. `loom/sessions.ts` is reached by the test the walk
  // selects, so `plan` leaves it out of `check` -- that is the deliberate speed choice, and it stays.
  // What the card is about is that nothing SAID so: the report looked the same whether the file had been
  // checked or not. `skipped` is what lets it say so, and this pins that the set is real and disjoint.
  const p = plan(["loom/sessions.ts"], GRAPH, TESTS);
  assert(p.run.size > 0, "the case needs a file the walk reaches: this one selected nothing");
  assertEquals(
    p.check.includes("loom/sessions.ts"),
    false,
    "a covered file was type-checked anyway, so this case proves nothing about the skip",
  );
  assert(
    p.skipped.includes("loom/sessions.ts"),
    "loom/sessions.ts was skipped and NOT named, so the report cannot print it: " +
      JSON.stringify(p.skipped),
  );
  // AND THE OTHER HALF, because a `skipped` that swallowed everything would pass the first two: a file
  // no test reaches is still CHECKED, and is not reported as skipped.
  const lonely = "tools/this_file_is_reached_by_nothing_at_all.ts";
  const q = plan([lonely], GRAPH, TESTS);
  assert(
    q.check.includes(lonely),
    "a file no test reaches was not type-checked: " + JSON.stringify(q.check),
  );
  assertEquals(q.skipped.includes(lonely), false, "a file no test reaches was reported as skipped");
});

// ---------------------------------------------------------------------------------------------------
// THE DEFAULT IS THE SELECTION (card t20261108-042014-c746). `deno task test` runs only what a change
// can affect; the WHOLE suite keeps its own name, `test:all`, and is what the push hook's gate runs.
//
// THE ASSERTIONS BELOW ARE THE ONES THE CARD NAMES AS THE GATE: a known module selects its known test
// and NOT an unrelated one, a changed test file is picked, a changed source no test reaches is
// REPORTED rather than dropped, and the fallback fires on a path outside the known roots and on no-git.
// ---------------------------------------------------------------------------------------------------

/** A test file on ANOTHER module's graph entirely — the negative half of the known-module assertion. */
const UNRELATED = "tests/board_page_test.ts";

Deno.test("a known module selects its known test and NOT an unrelated one", () => {
  // THE PRECONDITION FIRST. If the repo ever joins these two, the assertion below would pass for the wrong
  // reason and this case would stop proving anything — so say so, and make the next reader pick another.
  assert(
    !reachable(GRAPH, [UNRELATED]).has("loom/sessions.ts"),
    UNRELATED + " reaches loom/sessions.ts now, so it is not an unrelated test: pick another",
  );
  const selected = selectTests(["loom/sessions.ts"], GRAPH, TESTS);
  assert(selected.includes(SESSIONS_TEST), "loom/sessions.ts did not select " + SESSIONS_TEST);
  assert(
    !selected.includes(UNRELATED),
    "loom/sessions.ts selected " + UNRELATED + ", a test that cannot load it",
  );
});

Deno.test("an unreachable changed source is REPORTED, not silently dropped", () => {
  const changed = ["loom/sessions.ts", "tools/turn_latency.ts"];
  const { all } = plan(changed, GRAPH, TESTS);
  // A source nothing imports and no test loads is the silent gap: it must come back NAMED.
  assertEquals(unreached(changed, all), ["tools/turn_latency.ts"]);
  // A CHANGED TEST FILE IS NEVER A GAP: it selects itself, so naming it would be a lie about the run.
  assertEquals(unreached([SESSIONS_TEST], plan([SESSIONS_TEST], GRAPH, TESTS).all), []);
  // ...and neither is a support file the map expands to real suites.
  const support = "tests/fixtures/notices-stale-20260926.jsonl";
  assertEquals(unreached([support], all, new Set([support])), []);
  // Same file, no map hit: then it IS a gap, and it is reported as one.
  assertEquals(unreached([support], all), [support]);
});

Deno.test("a changed module only a CHANGED test loads is exercised, not UNREACHED", () => {
  // The shape of a new feature: its module and its test arrive together, and nothing else imports the module.
  // The changed test selects itself first, so the module is nobody's `via` — and was reported as a gap
  // although the run loads it (`loom/acp/*` under `tests/acp_*`, 2026-12-18).
  const graph: Graph = new Map([
    ["tests/new_test.ts", [{ to: "loom/new/mod.ts", kind: "value" }]],
    ["loom/new/mod.ts", [{ to: "loom/new/types.ts", kind: "type" }]],
    ["loom/new/types.ts", []],
  ]);
  const changed = ["loom/new/mod.ts", "loom/new/types.ts", "tests/new_test.ts"];
  const p = plan(changed, graph, ["tests/new_test.ts"]);
  assertEquals([...p.run.keys()], ["tests/new_test.ts"]);
  // loaded by the run: not a gap. Reached only through a TYPE edge: never loaded, so still named.
  assertEquals(unreached(changed, p.all, new Set(), p.loaded), ["loom/new/types.ts"]);
});

Deno.test("the fallback is NAMED: a path outside the known roots, and the selection's own machinery", () => {
  assertEquals(fallbackReason([]), null);
  assertEquals(
    fallbackReason(["loom/sessions.ts", "tests/fixtures/notices-stale-20260926.jsonl"]),
    null,
  );
  for (
    const path of [
      "gym/harbor/thing_test.ts",
      "docs/whatever.md",
      "README.md",
      "deno.json",
      "tools/run_tests.ts",
      "tools/test_changed.ts",
    ]
  ) {
    const reason = fallbackReason([path]);
    assert(reason !== null, path + " must fall back to the whole suite, and it did not");
    assertStringIncludes(reason, path);
  }
});

Deno.test("no git, or no baseline, falls back to the whole suite rather than selecting nothing", async () => {
  // INJECTED, because a test cannot remove git from the machine: the probe is the seam.
  const noGit = await changedPaths(ROOT, {
    git: () => Promise.reject(new Error("git: command not found")),
    base: () => Promise.resolve("origin/main"),
  });
  assertEquals(noGit.changed, []);
  assert(noGit.reason !== null && /git/.test(noGit.reason), "no-git reason: " + noGit.reason);

  const noBaseline = await changedPaths(ROOT, {
    git: () => Promise.resolve(""),
    base: () => Promise.resolve(undefined),
  });
  assertEquals(noBaseline.changed, []);
  assert(
    noBaseline.reason !== null && /baseline/.test(noBaseline.reason),
    "no-baseline reason: " + noBaseline.reason,
  );
});

Deno.test("the changed set is this worktree's own: a baseline moved by ANOTHER worktree's fetch adds nothing", async () => {
  // THE SHAPE THAT WENT RED (2026-12-20): worktrees share one `.git`, so `refs/remotes/origin/main` is SHARED,
  // and a fetch in any of them moves it under all the others. The diff was taken against that tip, so every file
  // main gained since this branch forked arrived as "changed" — as a DELETION, because it is not in this tree —
  // and `deno check` was handed paths that do not exist (TS2307). Two worktrees in a scratch repo, no network.
  const dir = await scratchDir("test_changed_worktrees_");
  const sh = async (cwd: string, ...args: string[]) => {
    const out = await new Deno.Command("git", {
      args,
      cwd,
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
      env: {
        GIT_AUTHOR_NAME: "t",
        GIT_AUTHOR_EMAIL: "t@example.com",
        GIT_COMMITTER_NAME: "t",
        GIT_COMMITTER_EMAIL: "t@example.com",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
      },
    }).output();
    assert(out.success, "git " + args.join(" ") + ": " + new TextDecoder().decode(out.stderr));
  };
  const origin = join(dir, "origin.git");
  const repo = join(dir, "repo");
  const mine = join(dir, "mine");
  const other = join(dir, "other");
  await sh(dir, "init", "--bare", "-b", "main", origin);
  await sh(dir, "clone", origin, repo);
  await sh(repo, "checkout", "-b", "main");
  await Deno.writeTextFile(join(repo, "shared.ts"), "export const a = 1;\n");
  await sh(repo, "add", "shared.ts");
  await sh(repo, "commit", "-m", "base");
  await sh(repo, "push", "origin", "main");

  // THIS worktree's branch: one committed change, one uncommitted, one untracked.
  await sh(repo, "worktree", "add", "-b", "mine", mine, "origin/main");
  await Deno.writeTextFile(join(mine, "mine_committed.ts"), "export const m = 1;\n");
  await sh(mine, "add", "mine_committed.ts");
  await sh(mine, "commit", "-m", "mine");
  await Deno.writeTextFile(join(mine, "shared.ts"), "export const a = 2;\n");
  await Deno.writeTextFile(join(mine, "mine_untracked.ts"), "export const u = 1;\n");

  // ANOTHER worktree lands work on main and fetches: the shared origin/main moves.
  await sh(repo, "worktree", "add", "-b", "other", other, "origin/main");
  await Deno.writeTextFile(join(other, "theirs.ts"), "export const t = 1;\n");
  await sh(other, "add", "theirs.ts");
  await sh(other, "commit", "-m", "theirs");
  await sh(other, "push", "origin", "other:main");
  await sh(other, "fetch", "origin");

  const set = await changedPaths(mine);
  assertEquals(set.reason, null);
  assertEquals(
    set.changed,
    ["mine_committed.ts", "mine_untracked.ts", "shared.ts"],
    "only this worktree's own changes since its merge base, and every one of them",
  );
});

Deno.test("a library README edit selects the tests that READ the library, and a library .ts keeps its edges", async () => {
  // THE CASE THAT SELECTED NOTHING (measured 2026-12-19: a sentence appended to
  // `loom/library/repeated-work/README.md` gave "0 of N test files"), while the gates that read every entry's
  // front matter and description could go red on it.
  const readme = "loom/library/repeated-work/README.md";
  assert(
    (await Deno.stat(join(ROOT, readme))).isFile,
    readme + " is gone - pick another shipped entry",
  );
  assertEquals(
    selectTests([readme], GRAPH, TESTS),
    [],
    "a README has no import edge, so the tree entry is what selects",
  );
  const tree = SUPPORT_TREES.find((s) => s.pattern.test(readme));
  assert(tree, readme + " matches no support tree");
  for (const u of tree.readers) {
    assert(
      TESTS.includes(u),
      "the library tree names " + u + ", which is not a test file in the tree",
    );
  }
  const started = supportStarts([readme]).map((h) => h.start).sort();
  assertEquals(
    started,
    [...tree.readers].sort(),
    "a README edit does not expand to the library's readers",
  );
  for (
    const gate of ["tests/library_front_matter_guard_test.ts", "tests/description_gate_test.ts"]
  ) {
    assert(
      selectTests(started, GRAPH, TESTS).includes(gate),
      gate + " is not selected by a README edit",
    );
  }
  // CODE UNDER THE LIBRARY IS NOT A SUPPORT FILE: it has import edges, and a pattern that matched it would
  // add every library reader to every app edit.
  const code = [...GRAPH.keys()].find((p) => p.startsWith("loom/library/") && p.endsWith(".ts"));
  assert(code, "no .ts under loom/library in the graph - the check below would prove nothing");
  assertEquals(
    supportStarts([code]),
    [],
    code + " is code, and must be selected by its edges only",
  );
});

Deno.test("the library's readers cannot rot: a NEW test that reads the library is found by the scan, a comment is not", async () => {
  // THE WAY THE MEASURED LIST ROTS is a reader added after the measurement. The tree's `scan` is what catches
  // it: here a test file nobody listed, which reads an entry through `BUILTIN_DIR`, becomes a reader with no
  // edit to tools/test_changed.ts - and one that only MENTIONS the library in a comment does not.
  const sources: Record<string, string> = {
    "tests/new_reader_test.ts": 'import { BUILTIN_DIR } from "../loom/library.ts";\n' +
      'Deno.test("x", () => Deno.readTextFileSync(BUILTIN_DIR + "repeated-work/README.md"));\n',
    "tests/by_path_test.ts": 'Deno.readTextFileSync("loom/library/task-board/README.md");\n',
    "tests/mentions_only_test.ts":
      "// see BUILTIN_DIR and loom/library/repeated-work/README.md\nDeno.test('y', () => {});\n",
  };
  const [tree] = await scannedTrees(
    ROOT,
    Object.keys(sources),
    SUPPORT_TREES,
    (p) => Promise.resolve(sources[p]),
  );
  assert(
    tree.readers.includes("tests/new_reader_test.ts"),
    "a BUILTIN_DIR reader is not found: " + tree.readers,
  );
  assert(
    tree.readers.includes("tests/by_path_test.ts"),
    "a library .md path is not found: " + tree.readers,
  );
  assert(!tree.readers.includes("tests/mentions_only_test.ts"), "a comment made a reader");
  // The measured readers stay: they are what the scan cannot see.
  for (const r of SUPPORT_TREES[0].readers) assert(tree.readers.includes(r), r + " was dropped");
  // AND ON THIS TREE: a README edit selects the measured list PLUS what the scan finds - every one a test file.
  const [real] = await scannedTrees(ROOT, TESTS);
  for (const r of real.readers) assert(TESTS.includes(r), r + " is not a test file in the tree");
  const started = supportStarts(["loom/library/repeated-work/README.md"], SUPPORT_MAP, [real]).map((
    h,
  ) => h.start);
  assertEquals(started.sort(), [...real.readers].sort());
  assert(
    started.includes("tests/search_test.ts"),
    "the scan found nothing beyond the measured list",
  );
});

Deno.test("measure_library_readers reads the failing FILES out of a deno test report", async () => {
  const { failingFiles } = await import("../tools/measure_library_readers.ts");
  const report = [
    "./tests/a_test.ts => one ... ok (1ms)",
    " ERRORS ",
    "one => ./tests/b_test.ts:10:6",
    "error: NotCapable: Requires read access",
    " FAILURES ",
    "one => ./tests/b_test.ts:10:6",
    "two => ./tests/b_test.ts:20:6",
    "\x1b[31mthree\x1b[0m => ./tests/c_test.ts:5:6",
    "FAILED | 1 passed | 3 failed",
  ].join("\n");
  assertEquals(failingFiles(report), ["tests/b_test.ts", "tests/c_test.ts"]);
  assertEquals(failingFiles("ok | 3 passed | 0 failed"), []);
});

Deno.test("the support map is SHORT, and every name in it is real", async () => {
  const entries = Object.entries(SUPPORT_MAP);
  assert(
    entries.length > 0 && entries.length <= 6,
    "the support map has " + entries.length +
      " entries: it is meant to be a HANDFUL of files no import edge can join to their suites",
  );
  for (const [support, users] of entries) {
    assert(
      (await Deno.stat(join(ROOT, support))).isFile,
      support + " is in the support map and is not a file",
    );
    assert(users.length > 0, support + " maps to no test file at all");
    for (const u of users) {
      assert(TESTS.includes(u), support + " names " + u + ", which is not a test file in the tree");
    }
    // And the map is what SELECTS them: a support file with no import edge selects nothing on its own.
    const alone = selectTests([support], GRAPH, TESTS);
    assertEquals(alone, [], support + " has an import edge now, so it does not need a map entry");
    const started = supportStarts([support]).map((h) => h.start);
    assertEquals(started.sort(), [...users].sort(), support + " does not expand to its own suites");
    for (const t of users) {
      assert(selectTests(started, GRAPH, TESTS).includes(t), t + " not selected");
    }
  }
});

removeScratchAtEnd();
