// A RUN FILE KEPT GZIPPED (loom/run_gzip.ts): what compressing a final file does, which files of an agent
// folder are final at release, and EVERY READER opening `<name>` when what is on disk is `<name>.gz` -
// `read()`, `search`, the file viewer, `segments.ts`, the ATIF export and the ACP usage count. Each reader
// test reads the same content once plain and once compressed and requires the same answer, so a reader that
// silently read the `.gz` as missing (an empty trajectory, zero tokens) fails here rather than passing.
import { assert, assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { existsSync } from "@std/fs";
import { join } from "@std/path";
import {
  compressAgentFolder,
  compressFinal,
  finalStreamsOf,
  gunzipBytes,
  readRunFile,
  readRunText,
  storedFormOf,
} from "../loom/run_gzip.ts";
import { isMergedLeftover } from "../loom/run_gzip.ts";
import { AGENT_FILES, AGENT_LOG } from "../loom/layout.ts";
import { isGzipBytes } from "../loom/trace_gzip.ts";
import { read } from "../loom/repl/js/fileverbs.ts";
import { setChildLimits } from "../loom/repl/sendable.ts";
import { BEDROCK_LIMITS } from "../loom/providers/attachment_limits.ts";
import { search } from "../loom/search.ts";
import { readForShow, resolveInWorkspace } from "../loom/library/file-viewer/files.ts";
import { readSegment, segmentsOfRun } from "../loom/segments.ts";
import { buildLoomTrajectory } from "../loom/acp/atif.ts";
import { usageBetween } from "../loom/acp/backend.ts";
import { Rollout } from "../loom/worker/rollout.ts";
import { ScriptedProvider } from "../loom/providers/scripted.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
import { fromFileUrl } from "@std/path";
import { mountMcpServer } from "../loom/mcp.ts";
import { type ToolBridge, UNOWNED } from "../loom/worker/bridge.ts";
import { gzipBytes } from "../loom/run_gzip.ts";
import { runToPark } from "./fixtures/one_task.ts";

const enc = new TextEncoder();
const line = (o: unknown) => JSON.stringify(o) + "\n";
const msgs = [
  { role: "user", content: "find the needle-4711 please", at: 1_700_000_000_000 },
  { role: "assistant", content: "found it", at: 1_700_000_001_000 },
].map(line).join("");

/** A run folder as a session leaves one: run.json, a root trace, an archive, usage, repl and mcp streams,
 * a log, a sub-agent. */
async function mkRun(prefix: string): Promise<string> {
  const run = join(await scratchDir("loom-rungz-" + prefix + "-"), "run-20261218T000000");
  const w = (p: string, s: string) => {
    Deno.mkdirSync(join(run, p, ".."), { recursive: true });
    Deno.writeTextFileSync(join(run, p), s);
  };
  w(
    "run.json",
    JSON.stringify({ pid: 1, startedAt: "2026-12-18T00:00:00Z", provider: "scripted" }),
  );
  w("root/meta.json", "{}");
  w("root/trace/trace.jsonl", msgs);
  w("root/trace/history-1.jsonl", msgs);
  w(
    "root/trace/usage.jsonl",
    line({
      at: 1_700_000_000_500,
      input: 10,
      output: 5,
      cacheRead: 2,
      cacheWrite: 1,
      status: "ok",
    }),
  );
  w("root/repl/default/stdout", "hello from the repl\n");
  w("root/repl/default/stderr", "");
  w("root/mcp/slack/stderr", "server log\n");
  w("root/log/handoff.log", "said upward\n");
  w("root/agents/sub/trace/trace.jsonl", msgs);
  w("root/agents/sub/meta.json", "{}");
  return run;
}

Deno.test("run_gzip: a final file becomes <name>.gz, whole, and the plain name is gone", async () => {
  const run = await mkRun("basic");
  const p = join(run, "root", "trace", "trace.jsonl");
  const c = await compressFinal(p);
  assert(c, "compressed");
  assertEquals(c.to, p + ".gz");
  assertEquals(c.bytes, enc.encode(msgs).length);
  assert(!existsSync(p) && existsSync(p + ".gz"));
  const gz = await Deno.readFile(p + ".gz");
  assert(isGzipBytes(gz), "the .gz name holds gzip: trace_gzip.ts's rule");
  assertEquals(new TextDecoder().decode(await gunzipBytes(gz)), msgs);
  // Nothing to do: a .gz name, a missing file, an empty file.
  assertEquals(await compressFinal(p + ".gz"), null);
  assertEquals(await compressFinal(p), null);
  assertEquals(await compressFinal(join(run, "root", "repl", "default", "stderr")), null);
  assert(
    existsSync(join(run, "root", "repl", "default", "stderr")),
    "an empty file stays as it was",
  );
  // No temp file is left beside it.
  assertEquals(
    [...Deno.readDirSync(join(run, "root", "trace"))].filter((e) => e.name.endsWith(".tmp")),
    [],
  );
});

Deno.test("run_gzip: a writer that came back to a finished name - an APPEND stream keeps both, a WHOLE file is replaced", async () => {
  const run = await mkRun("again");
  const out = join(run, "root", "repl", "default", "stdout");
  await compressFinal(out, { append: true });
  Deno.writeTextFileSync(out, "the second worker's line\n");
  await compressFinal(out, { append: true });
  assertEquals(await readRunText(out), "hello from the repl\nthe second worker's line\n");
  const trace = join(run, "root", "trace", "trace.jsonl");
  await compressFinal(trace);
  Deno.writeTextFileSync(trace, "the new transcript\n");
  assertEquals(
    await readRunText(trace),
    "the new transcript\n",
    "the PLAIN file wins while both are there",
  );
  await compressFinal(trace);
  assertEquals(
    await readRunText(trace),
    "the new transcript\n",
    "and a whole file replaces the old .gz",
  );
});

Deno.test("run_gzip: readRunFile opens either form, a .gz by name, and names the path when neither is there", async () => {
  const run = await mkRun("read");
  const p = join(run, "root", "trace", "history-1.jsonl");
  assertEquals(await readRunText(p), msgs, "plain");
  await compressFinal(p);
  assertEquals(await readRunText(p), msgs, "by the plain name, from the .gz");
  assertEquals(await readRunText(p + ".gz"), msgs, "by the .gz name");
  assertEquals((await storedFormOf(p))?.gz, true);
  const missing = join(run, "root", "trace", "history-9.jsonl");
  const e = await assertRejects(() => readRunFile(missing), Deno.errors.NotFound);
  assertStringIncludes((e as Error).message, missing);
});

Deno.test("run_gzip: an agent folder's FINAL streams are its own - log/, meta and child agents are not touched", async () => {
  const run = await mkRun("folder");
  const root = join(run, "root");
  assertEquals(
    finalStreamsOf(root).map((s) => s.path.slice(root.length + 1) + (s.append ? " +" : "")),
    [
      "trace/history-1.jsonl",
      "trace/trace.jsonl",
      "trace/usage.jsonl +",
      "repl/default/stdout +",
      "repl/default/stderr +",
      "mcp/slack/stderr +",
    ],
  );
  const done = await compressAgentFolder(root);
  assertEquals(done.length, 5, "the empty stderr stays plain");
  for (
    const p of ["trace/trace.jsonl", "trace/usage.jsonl", "repl/default/stdout", "mcp/slack/stderr"]
  ) {
    assert(existsSync(join(root, p + ".gz")) && !existsSync(join(root, p)), p);
  }
  assert(
    existsSync(join(root, "log", "handoff.log")),
    "the log takes late lines: never compressed",
  );
  assert(existsSync(join(root, "meta.json")));
  assert(
    existsSync(join(root, "agents", "sub", "trace", "trace.jsonl")),
    "a sub-agent compresses its own",
  );
  // OUTSIDE A RUN FOLDER nothing is compressed: there is no run.json above a tool's own log folder.
  const bare = join(await scratchDir("loom-rungz-bare-"), "root");
  Deno.mkdirSync(join(bare, "trace"), { recursive: true });
  Deno.writeTextFileSync(join(bare, "trace", "trace.jsonl"), msgs);
  // (This test may itself run inside a loom run, whose run.json is an ancestor of every temp dir; a
  // fixture's own run.json is the nearest, so only an explicit check of the rule is honest here.)
  const { inRunFolder } = await import("../loom/run_gzip.ts");
  if (!inRunFolder(bare)) {
    assertEquals(await compressAgentFolder(bare), []);
    assert(existsSync(join(bare, "trace", "trace.jsonl")));
  }
});

/** The same run twice: one as written, one with every final stream compressed. */
async function twin(prefix: string): Promise<{ plain: string; gz: string }> {
  const plain = await mkRun(prefix + "-plain");
  const gz = await mkRun(prefix + "-gz");
  await compressAgentFolder(join(gz, "root"));
  await compressAgentFolder(join(gz, "root", "agents", "sub"));
  assert(existsSync(join(gz, "root", "trace", "history-1.jsonl.gz")));
  return { plain, gz };
}

Deno.test("reader: read() opens the name a compaction summary quotes, and a .gz by its own name", async () => {
  setChildLimits(BEDROCK_LIMITS); // what the repl child's init line does before any verb runs
  const { gz } = await twin("readverb");
  const p = join(gz, "root", "trace", "history-1.jsonl");
  const viaPlain = await read(p, { numbers: false });
  assertEquals(viaPlain, msgs.split("\n").join("\n"));
  assertEquals(await read(p + ".gz", { numbers: false }), viaPlain);
  assertStringIncludes(String(await read(p, { from: 1, to: 1 })), "1: ");
  const e = await assertRejects(() => read(join(gz, "root", "trace", "history-9.jsonl")));
  assertEquals((e as Error).name, "NotFound", "a name that is in neither form is still NotFound");
});

Deno.test("reader: search finds a line inside a .gz, by a folder and by the plain name of one file", async () => {
  const { plain, gz } = await twin("search");
  const inPlain = await search("needle-4711", { in: join(plain, "root", "trace") });
  const inGz = await search("needle-4711", { in: join(gz, "root", "trace") });
  assertEquals(inGz.files.length, inPlain.files.length, "the same files match");
  assert(inGz.files.every((f) => f.path.endsWith(".gz")), "under their stored names");
  assertEquals(
    inGz.files.map((f) => f.hits.map((h) => h.text)),
    inPlain.files.map((f) => f.hits.map((h) => h.text)),
  );
  const one = await search("needle-4711", { in: join(gz, "root", "trace", "history-1.jsonl") });
  assertEquals(one.files.length, 1, "ONE FILE named plainly, found as its .gz");
  assertEquals(one.missing, undefined);
});

Deno.test("reader: the file viewer shows a .gz under the plain name, read-only", async () => {
  const { gz } = await twin("viewer");
  const root = await Deno.realPath(gz);
  const { abs } = await resolveInWorkspace("root/trace/history-1.jsonl", root);
  assert(abs.endsWith("history-1.jsonl.gz"));
  const doc = await readForShow(abs);
  assertEquals(doc.text, msgs);
  assertStringIncludes(doc.noEdit, "gzipped");
});

Deno.test("reader: segments - a compressed run has the same segments, rels and hashes as the plain one", async () => {
  const { plain, gz } = await twin("segments");
  const a = await segmentsOfRun(plain);
  const b = await segmentsOfRun(gz);
  assertEquals(
    b.map((s) => s.rel),
    a.map((s) => s.rel),
    "named by the PLAIN rel, so the key is the same",
  );
  for (let i = 0; i < a.length; i++) {
    const [la, lb] = [await readSegment(a[i], {}), await readSegment(b[i], {})];
    assertEquals([lb.sha256, lb.bytes, lb.messages], [la.sha256, la.bytes, la.messages], a[i].rel);
  }
});

Deno.test("reader: the ATIF export of a compressed run is the plain run's", async () => {
  const { plain, gz } = await twin("atif");
  const opts = { sessionId: "s", version: "test" };
  const strip = (j: unknown) => JSON.stringify(j).replaceAll(plain, "RUN").replaceAll(gz, "RUN");
  const a = await buildLoomTrajectory(plain, opts);
  const b = await buildLoomTrajectory(gz, opts);
  assertStringIncludes(strip(a), "needle-4711", "the fixture is read at all");
  assertEquals(strip(b), strip(a));
});

Deno.test("reader: ACP usage counts a sub-agent's usage.jsonl.gz", async () => {
  const { plain, gz } = await twin("usage");
  const a = await usageBetween(plain, 0, Number.MAX_SAFE_INTEGER);
  assertEquals(a.outputTokens, 5, "the fixture is counted at all");
  assertEquals(await usageBetween(gz, 0, Number.MAX_SAFE_INTEGER), a);
});

/** A run whose root compacts once (the HARD mark: two turns reporting 0.95 of the window, `compact_test.ts`). */
async function compactingRun(compress: boolean): Promise<{ run: string; summary: string }> {
  const workdir = await scratchDir("loom-rungz-trigger-");
  const run = join(workdir, ".loom", "sessions", "s", "run-20261218T000000");
  Deno.mkdirSync(run, { recursive: true });
  Deno.writeTextFileSync(join(run, "run.json"), JSON.stringify({ pid: 1, startedAt: "x" }));
  const huge = { input: 95_000, output: 10 };
  const rollout = new Rollout({
    workdir,
    logDir: run,
    compressFinal: compress,
    provider: new ScriptedProvider([
      { tool: "repl_run", args: { code: 'return "one"' }, usage: huge },
      { final: "done", usage: huge },
    ]),
    maxContext: 100_000,
  });
  let summary = "";
  try {
    await runToPark(rollout, `fill the context fast ${"x".repeat(4000)}`);
    const second = rollout.root!.transcript[1] as { content?: { text?: string }[] | string };
    summary = typeof second.content === "string"
      ? second.content
      : (second.content ?? []).map((b) => b.text ?? "").join("");
    const archive = join(run, "root", "trace", "history-1.jsonl");
    // THE FIRST TRIGGER, while the run is still going: the archive is final once its compaction is over.
    assertEquals(existsSync(archive + ".gz"), compress, "the archive's .gz, before the run ends");
    assertEquals(existsSync(archive), !compress);
  } finally {
    await rollout.close();
  }
  return { run, summary };
}

Deno.test("trigger: an archive is gzipped when its compaction is over, the agent's streams when it is released", async () => {
  const { run, summary } = await compactingRun(true);
  assertStringIncludes(summary, "Summary of what happened:");
  const archive = summary.match(/(\S+history-1\.jsonl)/)![1];
  assertEquals(
    archive,
    join(run, "root", "trace", "history-1.jsonl"),
    "the summary quotes the PLAIN name",
  );
  assertStringIncludes(
    await readRunText(archive),
    "fill the context fast",
    "and that name still reads",
  );
  // THE SECOND TRIGGER: the rollout's close released the root, so its trace and usage are final.
  for (const p of ["trace/trace.jsonl", "trace/usage.jsonl"]) {
    const f = join(run, "root", p);
    assert(existsSync(f + ".gz") && !existsSync(f), p + " is kept gzipped after the release");
  }
  assertStringIncludes(await readRunText(join(run, "root", "trace", "trace.jsonl")), "done");
  // A BARE Rollout - every test, a tool - leaves its files exactly as they were.
  const bare = await compactingRun(false);
  assert(existsSync(join(bare.run, "root", "trace", "trace.jsonl")));
  assert(!existsSync(join(bare.run, "root", "trace", "trace.jsonl.gz")));
});

Deno.test("run_gzip: DURABLE before the delete - the gzip is fsynced, renamed, the directory fsynced, THEN the plain file goes", async () => {
  const run = await mkRun("fsync");
  const p = join(run, "root", "trace", "trace.jsonl");
  const events: string[] = [];
  const proto = Deno.FsFile.prototype;
  const realSync = proto.syncSync;
  const realRename = Deno.rename;
  const realRemove = Deno.remove;
  proto.syncSync = function (this: Deno.FsFile) {
    events.push(this.statSync().isDirectory ? "sync dir" : "sync file");
    return realSync.call(this);
  };
  // deno-lint-ignore no-explicit-any
  const D = Deno as any;
  D.rename = (a: string, b: string) => {
    events.push("rename " + (b === p + ".gz" ? "into place" : b));
    return realRename(a, b);
  };
  D.remove = (a: string, o?: Deno.RemoveOptions) => {
    events.push("remove " + (a === p ? "plain" : a));
    return realRemove(a, o);
  };
  try {
    assert(await compressFinal(p));
  } finally {
    proto.syncSync = realSync;
    D.rename = realRename;
    D.remove = realRemove;
  }
  assertEquals(events, ["sync file", "rename into place", "sync dir", "remove plain"]);
  assertEquals(await readRunText(p), msgs);
});

Deno.test("run_gzip: an append stream's older .gz that will NOT gunzip is kept as <name>.corrupt-<stamp>.gz, never dropped", async () => {
  const run = await mkRun("corrupt");
  const out = join(run, "root", "repl", "default", "stdout");
  const whole = (await gzipBytes(enc.encode("OLD-1\nOLD-2\n")))!;
  const truncated = whole.slice(0, Math.floor(whole.length / 2));
  Deno.writeFileSync(out + ".gz", truncated);
  Deno.writeTextFileSync(out, "NEW\n");
  const c = await compressFinal(out, { append: true });
  assert(c?.corrupt, "the result names where the unreadable one went");
  assert(/\/stdout\.corrupt-\d{8}T\d{6}\.gz$/.test(c.corrupt), c.corrupt);
  assertEquals(Deno.readFileSync(c.corrupt), truncated, "byte for byte what was there");
  assertEquals(await readRunText(out), "NEW\n", "the new .gz holds the new bytes");
  assert(!existsSync(out));
});

Deno.test("run_gzip: BOTH forms of an APPEND stream read as the .gz THEN the plain file; a WHOLE file reads as the plain one", async () => {
  setChildLimits(BEDROCK_LIMITS);
  const run = await mkRun("both");
  // A late line, or a worker restarted under the same name, recreated the plain file beside the .gz.
  const out = join(run, "root", "repl", "default", "stdout");
  await compressFinal(out, { append: true });
  Deno.writeTextFileSync(out, "LATE\n");
  assertEquals(await readRunText(out), "hello from the repl\nLATE\n", "readRunFile: older first");
  assertEquals(
    await read(out, { numbers: false }),
    "hello from the repl\nLATE\n",
    "and read() agrees",
  );
  const usage = join(run, "root", "trace", "usage.jsonl");
  const before = await readRunText(usage);
  await compressFinal(usage, { append: true });
  Deno.writeTextFileSync(usage, '{"late":1}\n');
  assertEquals(await readRunText(usage), before + '{"late":1}\n');
  // A whole file is not an append stream: the plain one is the newer whole.
  const trace = join(run, "root", "trace", "trace.jsonl");
  await compressFinal(trace);
  Deno.writeTextFileSync(trace, "the new transcript\n");
  assertEquals(await readRunText(trace), "the new transcript\n");
  assertEquals(await read(trace, { numbers: false }), "the new transcript\n");
});

Deno.test("run_gzip: STREAMED within a budget - a deadline already past leaves the file plain and no temp file", async () => {
  const run = await mkRun("budget");
  const big = join(run, "root", "trace", "trace.jsonl");
  // 24 MB, so a whole-file read would show; the streamed pass round-trips it exactly.
  const chunk = msgs.repeat(Math.ceil(24e6 / msgs.length / 64));
  Deno.writeTextFileSync(big, chunk.repeat(64));
  const n = Deno.statSync(big).size;
  assertEquals(
    await compressFinal(big, { deadline: Date.now() - 1 }),
    null,
    "out of budget: nothing done",
  );
  assert(existsSync(big) && !existsSync(big + ".gz"), "the plain file is as it was");
  const tmps = () =>
    [...Deno.readDirSync(join(run, "root", "trace"))].filter((e) => e.name.endsWith(".tmp"));
  assertEquals(tmps(), []);
  // A folder whose budget is spent compresses nothing: every final stream stays plain and readable.
  assertEquals(await compressAgentFolder(join(run, "root"), { budgetMs: -1 }), []);
  assert(existsSync(join(run, "root", "repl", "default", "stdout")));
  // And within budget the same file streams through whole.
  const c = await compressFinal(big);
  assertEquals(c?.bytes, n);
  assertEquals((await readRunFile(big)).length, n);
  assertEquals(tmps(), []);
});

Deno.test("run_gzip: an MCP server's stderr sink is CLOSED by its close, so a late line after compression is counted, not lost", async () => {
  const logDir = join(await scratchDir("loom-rungz-mcp-"), "mcp", "progress");
  const bridge = { mount() {} } as unknown as ToolBridge;
  const conn = await mountMcpServer(bridge, "progress", {
    command: "deno",
    args: ["run", "-A", fromFileUrl(new URL("./fixtures/progress_mcp_server.ts", import.meta.url))],
  }, { owner: UNOWNED, logDir });
  const sink = conn.stderrLog!;
  assert(sink, "the connection holds the sink its stderr drains into");
  sink.writeLine("before");
  await conn.close();
  // What `Worker.release` does after `closeAll`.
  const stderr = join(logDir, "stderr");
  assert(await compressFinal(stderr, { append: true }));
  // A dying server's last words, arriving after the release compressed the file.
  sink.writeLine("late");
  assertEquals(sink.droppedLines, 1, "dropped AND counted");
  assert(!existsSync(stderr), "a closed sink does not recreate the plain file");
  assertEquals(await readRunText(stderr), "before\n");
});

/**
 * A CRASH BETWEEN THE RENAME AND THE DELETE: `compressFinal` has put the merged `.gz` in place and the
 * process died before removing the plain file — so both forms are on disk and the plain file's bytes are
 * the END of the gunzipped `.gz`. Made by hand: the merge, then the plain file written back as it was.
 */
async function crashAfterRename(path: string, late?: string): Promise<string> {
  if (late !== undefined) {
    await compressFinal(path, { append: true });
    Deno.writeTextFileSync(path, late);
  }
  const plain = Deno.readFileSync(path);
  await compressFinal(path, { append: true });
  Deno.writeFileSync(path, plain);
  return new TextDecoder().decode(await gunzipBytes(Deno.readFileSync(path + ".gz")));
}

Deno.test("run_gzip: a crash after an append stream's rename leaves both forms, and it is read ONCE (usage not double-counted)", async () => {
  setChildLimits(BEDROCK_LIMITS);
  const run = await mkRun("crash");
  const usage = join(run, "root", "trace", "usage.jsonl");
  const once = await usageBetween(run, 0, Number.MAX_SAFE_INTEGER);
  assertEquals(once.outputTokens, 5);
  // The first merge of a stream, and a SECOND merge (an older .gz, a late line, and the crash in that merge).
  const merged = await crashAfterRename(usage);
  assert(existsSync(usage) && existsSync(usage + ".gz"), "both forms, as the crash left them");
  assertEquals(await readRunText(usage), merged, "readRunFile: the .gz alone");
  assertEquals(await read(usage, { numbers: false }), merged, "read() agrees");
  assertEquals(
    await usageBetween(run, 0, Number.MAX_SAFE_INTEGER),
    once,
    "ACP usage counts it once",
  );
  const out = join(run, "root", "repl", "default", "stdout");
  const twice = await crashAfterRename(out, "LATE\n");
  assertEquals(twice, "hello from the repl\nLATE\n");
  assertEquals(await readRunText(out), twice);
  assertEquals(await read(out, { numbers: false }), twice);
  // A WHOLE file after the same crash holds the same bytes in both forms; the plain one reads as that.
  const trace = join(run, "root", "trace", "trace.jsonl");
  const whole = Deno.readTextFileSync(trace);
  await compressFinal(trace);
  Deno.writeTextFileSync(trace, whole);
  assertEquals(await readRunText(trace), whole);
});

Deno.test("run_gzip: a GENUINE late tail beside the .gz still reads after it - the rule is the bytes, not 'prefer the .gz'", async () => {
  setChildLimits(BEDROCK_LIMITS);
  const run = await mkRun("tail");
  const usage = join(run, "root", "trace", "usage.jsonl");
  const before = await readRunText(usage);
  await compressFinal(usage, { append: true });
  const late = JSON.stringify({ at: 1_700_000_000_600, input: 1, output: 7, status: "ok" }) + "\n";
  Deno.writeTextFileSync(usage, late);
  assertEquals(await readRunText(usage), before + late);
  assertEquals(await read(usage, { numbers: false }), before + late);
  assertEquals((await usageBetween(run, 0, Number.MAX_SAFE_INTEGER)).outputTokens, 5 + 7);
  // The next release merges it, as before: one .gz holding both, no plain file.
  const c = await compressFinal(usage, { append: true });
  assertEquals(c?.leftover, undefined);
  assert(!existsSync(usage));
  assertEquals(await readRunText(usage), before + late);
  // The byte rule itself: a tail is a leftover only when it is the .gz's END, exactly.
  const enc2 = (s: string) => new TextEncoder().encode(s);
  assert(isMergedLeftover(enc2("abcdef"), enc2("def")));
  assert(isMergedLeftover(enc2("abc"), enc2("abc")));
  assert(!isMergedLeftover(enc2("abcdef"), enc2("abc")), "a prefix is not the end");
  assert(!isMergedLeftover(enc2("abc"), enc2("zabc")), "longer than the .gz");
  assert(!isMergedLeftover(enc2("abc"), enc2("")), "an empty plain file is nothing to drop");
});

Deno.test("run_gzip: the NEXT RELEASE deletes a finished merge's leftover, and leaves the .gz as it was", async () => {
  const run = await mkRun("leftover");
  const out = join(run, "root", "repl", "default", "stdout");
  const merged = await crashAfterRename(out, "LATE\n");
  const gzBefore = Deno.readFileSync(out + ".gz");
  const c = await compressFinal(out, { append: true });
  assertEquals(c?.leftover, true);
  assertEquals(c?.bytes, 0);
  assert(!existsSync(out), "the leftover is gone");
  assertEquals(Deno.readFileSync(out + ".gz"), gzBefore, "the .gz is not rewritten");
  assertEquals(await readRunText(out), merged);
  // A budget already past touches nothing: the leftover stays, and still reads once.
  await crashAfterRename(join(run, "root", "mcp", "slack", "stderr"));
  const err = join(run, "root", "mcp", "slack", "stderr");
  assertEquals(await compressFinal(err, { append: true, deadline: Date.now() - 1 }), null);
  assert(existsSync(err));
  assertEquals(await readRunText(err), "server log\n");
});

Deno.test("layout: every file AGENT_FILES declares is either compressed when final or KEPT plain with a reason - and finalStreamsOf walks exactly that list", async () => {
  const run = join(await scratchDir("loom-rungz-declared-"), "run-20261218T000000");
  Deno.mkdirSync(run, { recursive: true });
  Deno.writeTextFileSync(join(run, "run.json"), JSON.stringify({ pid: 1, startedAt: "x" }));
  const root = join(run, "root");
  // The whole declared tree, built from the declarations: "*" is one child folder, a pattern its example.
  const expected: string[] = [];
  for (const f of AGENT_FILES) {
    const name = typeof f.name === "string" ? f.name : f.example;
    assert(name !== undefined && (typeof f.name === "string" || f.name.test(name)), String(f.name));
    const rel = join(".", ...f.dir.map((s) => (s === "*" ? "x" : s)), name);
    Deno.mkdirSync(join(root, rel, ".."), { recursive: true });
    Deno.writeTextFileSync(join(root, rel), "bytes of " + rel + "\n");
    if (typeof f.final === "string") {
      assert(f.final === "whole" || f.final === "append", rel);
      expected.push(rel + (f.final === "append" ? " +" : ""));
    } else {
      assert(f.final.kept.length > 20, rel + " is kept plain, and says why");
    }
  }
  const got = finalStreamsOf(root).map((s) =>
    s.path.slice(root.length + 1) + (s.append ? " +" : "")
  );
  assertEquals(
    got.toSorted(),
    expected.toSorted(),
    "compressed exactly what is declared, not kept",
  );
  const done = await compressAgentFolder(root);
  assertEquals(done.length, expected.length);
  for (const f of AGENT_FILES) {
    if (typeof f.final === "string") continue;
    const rel = join(".", ...f.dir, f.name as string);
    assert(
      existsSync(join(root, rel)) && !existsSync(join(root, rel + ".gz")),
      rel + " stays plain",
    );
  }
  assert(
    AGENT_FILES.some((f) =>
      typeof f.name === "string" && join(".", ...f.dir, f.name) === AGENT_LOG &&
      typeof f.final !== "string"
    ),
    "handoff.log is declared, and kept",
  );
});

removeScratchAtEnd();
