/**
 * `loom/library/reading-a-trace/trace.ts`: ONE reader, the format read from the file. The same conversation
 * as a hand-written ATIF trajectory, a `trace.jsonl`, a gzipped `history-<n>.jsonl` and a run folder gives the
 * same rows; `step` pages a result bigger than the repl's inline cap without losing a byte; `flags` names a
 * `[loom]` notice and a truncation marker; and the system library's root README names the module.
 */
import { assert, assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { gzipBytes } from "../loom/run_gzip.ts";
import { DEFAULT_MAX_INLINE_BYTES, OutputBuffer } from "../loom/worker/output.ts";
import * as trace from "../loom/library/reading-a-trace/trace.ts";
import { scratchDir } from "./fixtures/scratch.ts";
import { fromFileUrl, relative } from "@std/path";
import { moduleGraph } from "./module_graph.ts";
import { agentSaw, js, run } from "./rollout_fixtures.ts";
import { RUNTIME_FILES } from "../tools/package.ts";

const NOTICE = "[loom] repl:default stopped; exec again to start a fresh one";
const CUT =
  "a\nb\n… [output truncated: 697 lines, 39256 B total — read the rest from /x/stdout with code] …";
// Bigger than the cap, and the kind of text that grows as JSON: newlines, quotes, backslashes, CJK.
const BIG = Array.from(
  { length: 900 },
  (_, k) => `line ${k} "quoted" \\ 轨迹\t${"x".repeat(k % 7)}`,
)
  .join("\n");

const call = (id: string, name: string, args: Record<string, string>) => ({
  id,
  type: "function",
  function: { name, arguments: JSON.stringify(args) },
});
const MESSAGES = [
  { role: "user", content: "fix the bug" },
  { role: "assistant", content: "", tool_calls: [call("c1", "repl_run", { code: "return 1" })] },
  { role: "tool", tool_call_id: "c1", content: NOTICE },
  { role: "assistant", content: "", tool_calls: [call("c2", "repl_sh", { cmd: "cat log" })] },
  { role: "tool", tool_call_id: "c2", content: CUT },
  {
    role: "assistant",
    content: "reading it",
    tool_calls: [call("c3", "repl_run", { code: "return big" })],
  },
  { role: "tool", tool_call_id: "c3", content: BIG },
  { role: "assistant", content: "done" },
];

/** The same conversation as Harbor writes ATIF, by hand — not through loom's converter. */
const ATIF = {
  schema_version: "ATIF-v1.7",
  session_id: "s",
  agent: { name: "other-harness", version: "1" },
  steps: [
    { step_id: 1, source: "user", message: "fix the bug" },
    {
      step_id: 2,
      source: "agent",
      message: "",
      tool_calls: [{
        tool_call_id: "c1",
        function_name: "repl_run",
        arguments: { code: "return 1" },
      }],
      observation: { results: [{ source_call_id: "c1", content: NOTICE }] },
    },
    {
      step_id: 3,
      source: "agent",
      message: "",
      tool_calls: [{ tool_call_id: "c2", function_name: "repl_sh", arguments: { cmd: "cat log" } }],
      observation: { results: [{ source_call_id: "c2", content: [{ type: "text", text: CUT }] }] },
    },
    {
      step_id: 4,
      source: "agent",
      message: "reading it",
      tool_calls: [{
        tool_call_id: "c3",
        function_name: "repl_run",
        arguments: { code: "return big" },
      }],
      observation: { results: [{ source_call_id: "c3", content: BIG }] },
    },
    { step_id: 5, source: "agent", message: "done" },
  ],
};

/** Each format on disk, holding the same conversation. Names say nothing: the reader reads the bytes. */
async function fixtures(): Promise<Record<string, string>> {
  const dir = await scratchDir("reading-a-trace-");
  const lines = MESSAGES.map((m) => JSON.stringify(m)).join("\n") + "\n";
  const atif = join(dir, "trajectory.json");
  await Deno.writeTextFile(atif, JSON.stringify(ATIF));
  const jsonl = join(dir, "trace.jsonl");
  await Deno.writeTextFile(jsonl, lines);
  const gz = join(dir, "history-1.jsonl.gz");
  await Deno.writeFile(gz, (await gzipBytes(new TextEncoder().encode(lines)))!);
  const run = join(dir, "run");
  await Deno.mkdir(join(run, "root", "trace"), { recursive: true });
  // What a compaction cut is in a gzipped history file and the rest in the live trace: history comes first.
  const [cut, live] = [MESSAGES.slice(0, 3), MESSAGES.slice(3)].map((ms) =>
    ms.map((m) => JSON.stringify(m)).join("\n") + "\n"
  );
  await Deno.writeFile(
    join(run, "root", "trace", "history-1.jsonl.gz"),
    (await gzipBytes(new TextEncoder().encode(cut)))!,
  );
  await Deno.writeTextFile(join(run, "root", "trace", "trace.jsonl"), live);
  return { atif, jsonl, gz, run };
}

Deno.test("trace.steps: an ATIF file, a trace.jsonl, a .jsonl.gz history and a run folder give the same rows", async () => {
  const f = await fixtures();
  const want = await trace.steps(f.atif);
  assertEquals(want.map((r) => [r.i, r.source, r.tools, r.flags]), [
    [1, "user", [], []],
    [2, "agent", ["repl_run"], ["NOTICE"]],
    [3, "agent", ["repl_sh"], ["TRUNC"]],
    [4, "agent", ["repl_run"], []],
    [5, "agent", [], []],
  ]);
  assertEquals(want[1].head, "code: return 1");
  assertEquals(want[3].head, "reading it");
  assertEquals(want[3].resultBytes, new TextEncoder().encode(BIG).length);
  for (const k of ["jsonl", "gz", "run"]) assertEquals(await trace.steps(f[k]), want, k);
});

Deno.test("trace.flags: a [loom] notice and a truncation marker, each with its step, tool and line", async () => {
  const f = await fixtures();
  const want = [
    { i: 2, tool: "repl_run", flags: ["NOTICE"], bytes: NOTICE.length, line: NOTICE },
    {
      i: 3,
      tool: "repl_sh",
      flags: ["TRUNC"],
      bytes: new TextEncoder().encode(CUT).length,
      line: CUT.split("\n")[2],
    },
  ];
  for (const k of ["atif", "jsonl", "gz", "run"]) assertEquals(await trace.flags(f[k]), want, k);
});

Deno.test("trace.step: a result bigger than the cap comes back in pages that fit it, with no byte lost", async () => {
  const f = await fixtures();
  for (const k of ["atif", "jsonl"]) {
    const pages = [];
    let offset: number | null = 0;
    while (offset !== null) {
      const p: { text: string; next: number | null; total: number } = await trace.step(f[k], 4, {
        offset,
      });
      // The repl returns a value as compact JSON through OutputBuffer: a page that fits comes back uncut.
      const shown = JSON.stringify(p);
      assertEquals(
        OutputBuffer.one(shown).map((b) => b.type === "text" ? b.text : "").join(""),
        shown,
        k,
      );
      pages.push(p);
      offset = p.next;
    }
    assert(pages.length > 2, `${k}: ${pages.length} page(s)`);
    // trace.ts's own INLINE_CAP is the repl's: a full page is just under half of DEFAULT_MAX_INLINE_BYTES.
    const first = new TextEncoder().encode(JSON.stringify(pages[0])).length;
    assert(
      first > DEFAULT_MAX_INLINE_BYTES / 2 - 16 && first <= DEFAULT_MAX_INLINE_BYTES / 2,
      `${k}: ${first}`,
    );
    const whole = pages.map((p) => p.text).join("");
    assertEquals(
      whole,
      "step 4 · agent\nreading it\n--- call repl_run c3\ncode: return big\n--- result c3\n" + BIG,
      k,
    );
    assertEquals(whole.length, pages[0].total);
  }
});

Deno.test("trace: a file with no {role, content} messages, or a folder that is no run folder, is refused, naming what it looked for; so is a missing step", async () => {
  const f = await fixtures();
  const other = join(f.atif, "..", "config.json");
  await Deno.writeTextFile(other, JSON.stringify({ model: "m" }));
  await assertRejects(
    () => trace.steps(other),
    Error,
    "no {role, content} messages — looked for ATIF `steps`, JSON lines, an array of messages",
  );
  await assertRejects(
    () => trace.steps(join(f.run, "root")),
    Error,
    "a folder, but not a loom run folder",
  );
  await assertRejects(() => trace.step(f.atif, 9), RangeError, "no step 9");
});

Deno.test("the system library's root README names the reader: its entry, its load line and its three functions, by relative path", async () => {
  const root = await Deno.readTextFile(new URL("../loom/library/README.md", import.meta.url));
  const line = root.split("\n").find((l) => l.includes("reading-a-trace/trace.ts"));
  assert(line, "no line names reading-a-trace/trace.ts");
  assertStringIncludes(line, "loadTools('trace'");
  for (const fn of ["steps(path)", "flags(path)", "step(path, i, { offset })"]) {
    assertStringIncludes(line, fn);
  }
  for (const fn of ["steps", "flags", "step"]) {
    assertEquals(typeof (trace as Record<string, unknown>)[fn], "function");
  }
  assert(!/(^|[\s`'(])\/[A-Za-z]/.test(line), "an absolute path in: " + line);
});

Deno.test("trace.flags: each flag the README lists, from the texts that raise it", async () => {
  const dir = await scratchDir("reading-a-trace-flags-");
  const cases: [string, string][] = [
    ["TRUNC", "[truncated 4000 bytes]"],
    ["TRUNC", "a head+tail preview, 120 bytes dropped"],
    ["ERROR", "Traceback (most recent call last):\n  boom"],
    ["ERROR", "error: x is undefined"],
    ["ERROR", "[exit 2]"],
    ["REFUSED", 'NotCapable: read("x")'],
    ["REFUSED", "sh: permission denied"],
    ["TIMEOUT", "[killed after 30s]"],
    ["TIMEOUT", "request timed out"],
    ["NOTICE", "[loom] agent:reviewer idle"],
  ];
  const lines = cases.flatMap(([, text], k) => [
    { role: "assistant", content: "", tool_calls: [call("c" + k, "repl_sh", { cmd: "x" })] },
    { role: "tool", tool_call_id: "c" + k, content: text },
  ]).map((m) => JSON.stringify(m)).join("\n");
  const p = join(dir, "trace.jsonl");
  await Deno.writeTextFile(p, lines);
  assertEquals((await trace.flags(p)).map((r) => r.flags), cases.map(([f]) => [f]));
  // A result that says nothing of the kind raises nothing.
  await Deno.writeTextFile(
    p,
    lines + "\n" + JSON.stringify({ role: "tool", tool_call_id: "c0", content: "all good" }),
  );
  assertEquals((await trace.flags(p)).length, cases.length);
});

Deno.test("trace.steps: any JSON holding {role, content} messages — an array, an object holding one, or arrays of sessions", async () => {
  const dir = await scratchDir("reading-a-trace-json-");
  const f = await fixtures();
  const want = await trace.steps(f.jsonl);
  const put = async (name: string, v: unknown) => {
    const p = join(dir, name);
    await Deno.writeTextFile(p, JSON.stringify(v));
    return p;
  };
  // (b) one document that is an array of messages, and (c) an object holding it one level down.
  assertEquals(await trace.steps(await put("a.json", MESSAGES)), want);
  assertEquals(await trace.steps(await put("b.json", { id: "x", messages: MESSAGES })), want);
  // (c) a list of sessions: each its own consecutive steps, the boundary in the rows' `session`.
  const split = await trace.steps(await put("c.json", [MESSAGES.slice(0, 3), MESSAGES.slice(3)]));
  assertEquals(split.map((r) => r.i), [1, 2, 3, 4, 5]);
  assertEquals(split.map((r) => r.session), [1, 1, 2, 2, 2]);
  assertEquals(split.map(({ session: _, ...r }) => r), want);
  // An empty session keeps its number; a gzipped array reads like a plain one; a one-line JSON-lines file
  // (one message, so one JSON object) is still a trace.
  const gapped = await trace.steps(
    await put("d.json", [[], MESSAGES.slice(0, 3), [], MESSAGES.slice(3)]),
  );
  assertEquals(gapped.map((r) => r.session), [2, 2, 4, 4, 4]);
  const gz = join(dir, "a.json.gz");
  await Deno.writeFile(gz, (await gzipBytes(new TextEncoder().encode(JSON.stringify(MESSAGES))))!);
  assertEquals(await trace.steps(gz), want);
  const one = join(dir, "one.jsonl");
  await Deno.writeTextFile(one, JSON.stringify(MESSAGES[0]) + "\n");
  assertEquals(await trace.steps(one), want.slice(0, 1));
});

Deno.test("trace.steps: the LongMemEval shape — haystack_sessions, content as a string or as blocks", async () => {
  const dir = await scratchDir("reading-a-trace-lme-");
  const p = join(dir, "longmemeval_s.json");
  await Deno.writeTextFile(
    p,
    JSON.stringify({
      question_id: "q1",
      question: "What tea do I like?",
      answer: "oolong",
      haystack_dates: ["2023/05/20 (Sat) 02:21", "2023/05/21 (Sun) 09:00"],
      haystack_sessions: [
        [
          { role: "user", content: "I only drink oolong.", has_answer: true },
          { role: "assistant", content: "Noted." },
        ],
        [
          { role: "user", content: [{ type: "text", text: "Plan my trip." }] },
          { role: "assistant", content: "Sure." },
        ],
      ],
    }),
  );
  const rows = await trace.steps(p);
  assertEquals(rows.map((r) => [r.i, r.session, r.source, r.head]), [
    [1, 1, "user", "I only drink oolong."],
    [2, 1, "agent", "Noted."],
    [3, 2, "user", "Plan my trip."],
    [4, 2, "agent", "Sure."],
  ]);
  assertStringIncludes((await trace.step(p, 3)).text, "Plan my trip.");
});

/** The entry module, and the repo root, as the package builder names paths (from the root, forward slashes). */
const ROOT = fromFileUrl(new URL("../", import.meta.url)).replace(/\/$/, "");
const ENTRY = "loom/library/reading-a-trace/trace.ts";

Deno.test("trace.ts loads from a PACKAGED layout: it imports only what a package ships, and loadTools runs it there", async () => {
  // A package ships the library and RUNTIME_FILES, and a module `loadTools` loads gets no import map: so
  // every edge out of trace.ts must be a file the package carries, and none may be a bare specifier.
  const { loaded, dynamic } = await moduleGraph(join(ROOT, ENTRY));
  const outside = [...loaded, ...dynamic].filter((s) => {
    if (!s.startsWith("file://")) return true;
    const path = relative(ROOT, fromFileUrl(s));
    return !RUNTIME_FILES.some((f) => path === f || path.startsWith(f + "/"));
  });
  assertEquals(outside, [], "trace.ts reaches past what a package ships");
  // And through the real verb, from a copy of the shipped file set with nothing else of loom beside it.
  const files: Record<string, string> = {};
  for (const f of Deno.readDirSync(join(ROOT, "loom/library/reading-a-trace"))) {
    const rel = "loom/library/reading-a-trace/" + f.name;
    files["pkg/" + rel] = Deno.readTextFileSync(join(ROOT, rel));
  }
  files["t.jsonl"] = MESSAGES.map((m) => JSON.stringify(m)).join("\n") + "\n";
  const { result, workdir } = await run([
    js(`await loadTools("trace", "pkg/${ENTRY}");
        return "rows=" + (await tools.trace.steps("t.jsonl")).length;`),
    { final: "done" },
  ], { files });
  assertStringIncludes(agentSaw(result.transcript), "rows=5");
  await Deno.remove(workdir, { recursive: true });
});

Deno.test("trace.steps: loom's own lines — a call that threw, a message from loom, a result with no call, odd arguments", async () => {
  const dir = await scratchDir("reading-a-trace-loom-");
  const p = join(dir, "trace.jsonl");
  const lines = [
    { role: "user", from: "loom", content: "[loom] the opening" },
    {
      role: "assistant",
      content: "",
      tool_calls: [{ id: "c1", function: { name: "repl_run", arguments: '"just a string"' } }],
    },
    {
      role: "tool",
      tool_call_id: "c1",
      content: [],
      meta: { error: "Error: x is not a function" },
    },
    { role: "tool", tool_call_id: "nobody", content: "a result no call asked for" },
  ];
  await Deno.writeTextFile(p, lines.map((m) => JSON.stringify(m)).join("\n"));
  const rows = await trace.steps(p);
  assertEquals(rows.map((r) => [r.i, r.source, r.tools, r.head, r.flags]), [
    [1, "system", [], "[loom] the opening", []],
    [2, "agent", ["repl_run"], "_value: just a string", ["ERROR"]],
    [3, "system", [], "a result no call asked for", []],
  ]);
  assertStringIncludes(
    (await trace.step(p, 2)).text,
    "--- result c1\nError: x is not a function",
  );
});
