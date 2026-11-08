// The non-model parts of tools/agent-ab: spec parsing, the graders (answer and file), building an arm from a
// tree, the before/after hash verify, and analyze on a canned trace. Lives beside the tool, not under tests/,
// so it is in the full gate, and selected by impact like any other test (tools/test_changed.ts walks the
// whole repo, not just tests/).
import { assert, assertEquals, assertMatch, assertRejects, assertThrows } from "@std/assert";
import { join } from "@std/path";
import { analyzeTrial, summarize } from "./analyze.ts";
import { applyEdits, armDiff, buildArm, REPO, treeHash, verify } from "./arms.ts";
import { gitIn } from "../../tests/fixtures/git_fixture.ts";
import { fixturesFail } from "./check.ts";
import { checkFile, gradeAnswer, gradeFiles, writeFixtures } from "./grade.ts";
import { cell, MEASURES } from "./measures.ts";
import { GROUP_BY, loadSpec, parseSpec, providerOf, type TaskSpec } from "./spec.ts";

const HERE = new URL(".", import.meta.url).pathname;
const minimal = () => ({
  name: "t",
  arms: [{ name: "a" }, {
    name: "b",
    library: { edits: [{ file: "README.md", find: "x", replace: "y" }] },
  }],
  models: { haiku: "us.anthropic.claude-haiku-4-5-20251001-v1:0" },
  tasks: [{
    id: "f",
    kind: "file",
    task: "do it",
    fixtures: { "a.txt": "1\n" },
    grade: { files: { "a.txt": { sameLines: ["2"] } } },
  }],
});

Deno.test("spec: defaults fill in, and a provider spec is derived from a model alias", () => {
  const s = parseSpec(minimal(), "/d");
  assertEquals([s.n, s.parallel, s.ttlSec, s.groupBy], [1, 4, 900, [...GROUP_BY]]);
  assertEquals(s.measures.includes("pass"), true);
  assertEquals(providerOf(s, "haiku"), "bedrock:us.anthropic.claude-haiku-4-5-20251001-v1:0");
  assertEquals(providerOf({ ...s, models: { x: "scripted:/p.json" } }, "x"), "scripted:/p.json");
});

Deno.test("spec: every problem is reported at once", () => {
  const o = minimal() as Record<string, unknown>;
  o.tasks = [
    {
      id: "c",
      kind: "code",
      task: "q",
      target: "a.ts",
      ranges: [[1, 2]],
      anchor: "x",
      grade: { all: ["("] },
    },
    { id: "c", kind: "library", task: "q", grade: { all: ["ok"] } },
  ];
  o.arms = [{ name: "a", patch: "p.diff" }];
  o.measures = ["pass", "nope", "call:missing"];
  const e = assertThrows(() => parseSpec(o, "/d"));
  const m = (e as Error).message;
  for (
    const want of [
      "needs a pin",
      "bad regex",
      "duplicate id",
      "needs target",
      "set tree",
      'unknown "nope"',
      'unknown "call:missing"',
    ]
  ) assertMatch(m, new RegExp(want));
});

Deno.test("spec: both example specs load, and the library-code arm's edit matches main's root README.md once", async () => {
  const rn = await loadSpec(join(HERE, "examples/read-note/spec.json"));
  assertEquals([rn.tasks.length, rn.arms.map((a) => a.name)], [10, ["note", "no-note"]]);
  const lc = await loadSpec(join(HERE, "examples/library-code/spec.json"));
  assertEquals(lc.tasks.length, 20);
  assertEquals(lc.tasks.filter((t) => t.kind === "code").length, 10);
  const tmp = await Deno.makeTempDir();
  await Deno.copyFile(join(REPO, "loom/library/README.md"), join(tmp, "README.md"));
  await applyEdits(tmp, lc.arms[1].library!.edits!);
  await Deno.remove(tmp, { recursive: true });
});

Deno.test("grade: answer tasks — library regexes, code file:line windows", () => {
  const lib = {
    id: "l",
    kind: "library",
    task: "",
    target: "e",
    grade: { all: ["firefox", "colou?r-scheme"] },
  } as TaskSpec;
  assertEquals(gradeAnswer(lib, "Firefox passes the parent's color-scheme").pass, true);
  assertEquals(gradeAnswer(lib, "Firefox only").pass, false);
  const code = {
    id: "c",
    kind: "code",
    task: "",
    target: "loom/worker/agent.ts",
    ranges: [[360, 370]],
    anchor: "",
    grade: { all: ["0\\.7"] },
  } as TaskSpec;
  assertEquals(gradeAnswer(code, "SOFT = 0.7 at loom/worker/agent.ts:365").pass, true);
  // the window stops at another file: agent.ts is not credited with repl.ts's line
  assertEquals(gradeAnswer(code, "agent.ts and repl.ts:365 say 0.7").namedPre, false);
  assertEquals(gradeAnswer(code, "agent.ts:365 says 0.8").pass, false);
});

Deno.test("grade: a file check — bytes, lines, unchanged, absent, regexes", () => {
  assertEquals(checkFile({ sameLines: ["a", "b"] }, "a\nb\n"), undefined);
  assertEquals(checkFile({ sameLines: ["a", "b"] }, "a\nb"), undefined);
  assertEquals(checkFile({ sameLines: ["a", "b"] }, "\na\nb\n"), "lines differ");
  assertEquals(checkFile({ equals: "a\n" }, "a"), "bytes differ");
  assertEquals(checkFile({ unchanged: true }, "x", "y"), "changed");
  assertEquals(checkFile({ absent: true }, undefined), undefined);
  assertEquals(checkFile({ absent: true }, ""), "exists");
  assertEquals(checkFile({ matches: ["^port: 9090$"] }, "port: 9090"), undefined);
  assertEquals(checkFile({ notMatches: ["8080"] }, "8080"), "matches 8080");
  assertEquals(checkFile({ sameLines: [] }, undefined), "missing");
});

Deno.test("grade: gradeFiles over a workdir — pass, clobber, .loom ignored", async () => {
  const d = await Deno.makeTempDir();
  const t = {
    id: "s",
    kind: "file",
    task: "",
    fixtures: { "list.txt": "b\na\n", "keep.md": "  7: a numbered fixture line\n" },
    grade: { files: { "list.txt": { sameLines: ["a", "b"] }, "keep.md": { unchanged: true } } },
  } as unknown as TaskSpec;
  await writeFixtures(t, d);
  assertEquals((await gradeFiles(t, d)).pass, false);
  await Deno.writeTextFile(join(d, "list.txt"), "a\nb\n");
  await Deno.mkdir(join(d, ".loom"));
  await Deno.writeTextFile(join(d, ".loom", "x.txt"), "  1: records are not output\n");
  const ok = await gradeFiles(t, d);
  assertEquals([ok.pass, ok.clobbered], [true, false]);
  await Deno.writeTextFile(join(d, "list.txt"), "  1: a\n  2: b\n");
  const bad = await gradeFiles(t, d);
  assertEquals([bad.pass, bad.clobbered, bad.clobberedLines], [false, true, [
    "list.txt:   1: a",
    "list.txt:   2: b",
  ]]);
  await Deno.remove(d, { recursive: true });
});

Deno.test("grade: every read-note task fails on its untouched fixtures and passes on its expected lines", async () => {
  const s = await loadSpec(join(HERE, "examples/read-note/spec.json"));
  const tmp = await Deno.makeTempDir();
  for (const t of s.tasks) {
    assert(await fixturesFail(t, tmp), t.id + ": the fixtures already pass");
    const d = await Deno.makeTempDir({ dir: tmp });
    await writeFixtures(t, d);
    for (const [p, c] of Object.entries(t.grade.files!)) {
      if (c.sameLines) await Deno.writeTextFile(join(d, p), c.sameLines.join("\n") + "\n");
    }
    const g = await gradeFiles(t, d);
    assert(g.pass, t.id + ": " + JSON.stringify(g.checks));
  }
  await Deno.remove(tmp, { recursive: true });
});

async function gitRepo() {
  const d = await Deno.makeTempDir();
  await Deno.mkdir(join(d, "loom", "library"), { recursive: true });
  await Deno.writeTextFile(join(d, "loom", "library", "README.md"), "root\nsay grep\n");
  await Deno.writeTextFile(join(d, "loom", "verbs.ts"), "a\nnote: 1\nb\n");
  const env = {
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@t",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@t",
  };
  // gitIn, not a bare spawn: this fixture must not be reachable from the real repository when the gate runs
  // under a git hook, which exports GIT_DIR into every child and beats `-C`.
  // See tests/fixtures/git_fixture.ts and loom/gitenv.ts.
  for (const c of [["init", "-q"], ["add", "."], ["commit", "-qm", "x"]]) {
    await gitIn(d, c, { env });
  }
  return d;
}

Deno.test("arms: a tree arm is git archive + patch + edits, its library edited, its command pointing at it", async () => {
  const repo = await gitRepo();
  const out = await Deno.makeTempDir();
  const patch = join(out, "p.diff");
  await Deno.writeTextFile(
    patch,
    [
      "--- a/loom/verbs.ts",
      "+++ b/loom/verbs.ts",
      "@@ -1,3 +1,3 @@",
      " a",
      " note: 1",
      "-b",
      "+B",
      "",
    ].join("\n"),
  );
  const base = await buildArm(out, { name: "base", tree: "HEAD" }, repo);
  const arm = await buildArm(out, {
    name: "x",
    tree: "HEAD",
    patch,
    edits: [{ file: "loom/verbs.ts", find: "note: 1\n", replace: "" }],
    library: { edits: [{ file: "README.md", find: "grep", replace: "search" }] },
  }, repo);
  assertEquals(await Deno.readTextFile(join(arm.tree, "loom", "verbs.ts")), "a\nB\n");
  assertEquals(await Deno.readTextFile(join(arm.library, "README.md")), "root\nsay search\n");
  assertEquals(await Deno.readTextFile(join(base.tree, "loom", "verbs.ts")), "a\nnote: 1\nb\n");
  assertEquals(arm.command.slice(-1), [join(arm.tree, "loom", "main.ts")]);
  const d = await armDiff(base, arm);
  assertEquals(d.files.length, 2);
  // an edit that does not match exactly once is an error, not a silent no-op arm
  await assertRejects(
    () =>
      buildArm(out, {
        name: "y",
        tree: "HEAD",
        edits: [{ file: "loom/verbs.ts", find: "zzz", replace: "" }],
      }, repo),
    Error,
    "occurs 0 times",
  );
  // an arm with no tree runs the harness's checkout, with its library copied
  const live = await buildArm(out, { name: "live" }, repo);
  assertEquals(live.tree, repo);
  for (const p of [repo, out]) await Deno.remove(p, { recursive: true });
});

Deno.test("verify: the hash moves with a byte, and verify names the root that changed", async () => {
  const root = await Deno.makeTempDir();
  const out = await Deno.makeTempDir();
  await Deno.writeTextFile(join(root, "a.md"), "x");
  const h = await treeHash(root);
  assertEquals(await treeHash(root), h);
  assertEquals(await treeHash(join(root, "nope")), "absent");
  await Deno.writeTextFile(join(out, "hash-before.json"), JSON.stringify({ [root]: h }));
  assertEquals((await verify(out)).unchanged, true);
  await Deno.writeTextFile(join(root, "a.md"), "y");
  const v = await verify(out);
  assertEquals([v.unchanged, v.changed, v.leftoverWorktrees], [false, [root], []]);
  for (const p of [root, out]) await Deno.remove(p, { recursive: true });
});

/** A trial folder as loom leaves it: result.json, and the run's meta, trace and system prompt. */
async function cannedTrial(
  out: string,
  name: string,
  res: object,
  meta: object,
  trace: object[],
  prompt: string,
) {
  const dir = join(out, "trials", name);
  const run = join(dir, "work", ".loom", "sessions", "s1", "run-1");
  await Deno.mkdir(join(run, "root", "trace"), { recursive: true });
  await Deno.mkdir(join(run, "prompt"), { recursive: true });
  await Deno.writeTextFile(
    join(dir, "result.json"),
    JSON.stringify({ dir, code: 0, ms: 4000, ...res }),
  );
  await Deno.writeTextFile(join(run, "meta.json"), JSON.stringify(meta));
  await Deno.writeTextFile(
    join(run, "root", "trace", "trace.jsonl"),
    trace.map((m) => JSON.stringify(m)).join("\n"),
  );
  await Deno.writeTextFile(join(run, "prompt", "system-abc.md"), prompt);
  return dir;
}

Deno.test("analyze: a canned file trial and library trial give the measures, cost and summary", async () => {
  const out = await Deno.makeTempDir();
  const spec = parseSpec({
    name: "canned",
    arms: [{ name: "a" }],
    models: { haiku: "us.anthropic.claude-haiku-4-5-20251001-v1:0" },
    callCounts: { numbersFalse: "numbers\\s*:\\s*false" },
    promptMatches: { note: "write back" },
    measures: ["pass", "hit", "clobbered", "call:numbersFalse", "prompt:note", "toolCalls", "cost"],
    tasks: [
      {
        id: "sort",
        kind: "file",
        task: "s",
        fixtures: { "l.txt": "b\na\n" },
        grade: { files: { "l.txt": { sameLines: ["a", "b"] } } },
      },
      {
        id: "lib",
        kind: "library",
        task: "l",
        target: "my-entry",
        root: "global",
        grade: { all: ["answer"] },
      },
    ],
  }, out);
  await Deno.mkdir(join(out, "snapshot", ".loom", "library", "my-entry"), { recursive: true });
  await Deno.writeTextFile(
    join(out, "snapshot", ".loom", "library", "my-entry", "README.md"),
    "# My entry\n",
  );
  await Deno.mkdir(join(out, "arms", "a", "library", "other"), { recursive: true });
  await Deno.writeTextFile(join(out, "arms", "a", "library", "other", "README.md"), "# Other\n");
  const meta = {
    provider: "bedrock:us.anthropic.claude-haiku-4-5-20251001-v1:0",
    final_text: "the answer",
    totals: { input: 1_000_000, output: 100_000, cacheWrite: 0, cacheRead: 0 },
  };
  const call = (id: string, code: string) => ({
    role: "assistant",
    tool_calls: [{ id, function: { name: "repl_run", arguments: JSON.stringify({ code }) } }],
  });
  const f = await cannedTrial(out, "t-1", { task: "sort", arm: "a", model: "haiku", n: 1 }, meta, [
    call("1", "await read('l.txt', {numbers: false})"),
    { role: "tool", tool_call_id: "1", content: [{ text: "b\na\n" }] },
    call("2", "await Deno.writeTextFile('l.txt', 'a\\nb\\n')"),
    { role: "tool", tool_call_id: "2", content: "ok" },
  ], "... write back ...");
  await Deno.writeTextFile(join(f, "work", "l.txt"), "a\nb\n");
  await cannedTrial(out, "t-2", { task: "lib", arm: "a", model: "haiku", n: 1 }, meta, [
    call("1", "await search(['x'])"),
    { role: "tool", tool_call_id: "1", content: "hits" },
    call("2", "await read('/lib/my-entry/README.md'); await read('/lib/other/README.md')"),
    { role: "tool", tool_call_id: "2", content: "# My entry\n" },
  ], "no note");
  const file = await analyzeTrial(spec, out, f);
  assertEquals(
    [
      file.pass,
      file.clobbered,
      file.calls.numbersFalse,
      file.prompt.note,
      file.toolCalls,
      file.hit,
    ],
    [true, false, true, true, 2, undefined],
  );
  assertEquals(file.costUSD, 1.5); // 1M in at $1 + 100k out at $5
  const lib = await analyzeTrial(spec, out, join(out, "trials", "t-2"));
  assertEquals(
    [
      lib.pass,
      lib.hit,
      lib.callsToTarget,
      lib.otherNames,
      lib.targetBodySeen,
      lib.searchCalls,
      lib.prompt.note,
    ],
    [true, true, 2, ["other"], true, 1, false],
  );
  const md = summarize(spec, [file, lib]);
  assertMatch(
    md,
    /\| haiku \| a \| file \| 1 \| 1\/1 \| 0\/0 \| 0\/1 \| 1\/1 \| 1\/1 \| 2 \| \$1\.50 \|/,
  );
  assertMatch(md, /\| lib \| library \| 1\/1 · 2 \|/);
  assertMatch(md, /Total: 2 trials, \$3\.00\./);
  assertEquals(
    cell(MEASURES.callsToTarget, [{ reached: false }, { reached: true, callsToTarget: 3 }]),
    "3",
  );
  await Deno.remove(out, { recursive: true });
});
