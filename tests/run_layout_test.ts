// The RUN FOLDER, asserted as a SHAPE: one folder per agent, the same at every depth.
//
// The design is tracking:run-folder-layout and the paths all come from
// loom/layout.ts. PATHS ARE STRINGS, so nothing here is checked by the compiler and a missed site
// stays wrong until a human reads a trace — which is why these tests assert the whole listing of each
// folder rather than the presence of the files they care about. An extra artefact at the run root is
// exactly the confusion this layout removes, so a test that only looked for what it expected would
// pass with `main.jsonl` sitting right beside it.
import { runTextSync } from "./fixtures/run_text.ts";
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { existsSync } from "@std/fs";
import { fromFileUrl, isAbsolute, join } from "@std/path";
import { Session } from "../loom/session.ts";
import { DEFAULT_MAX_CONTEXT, Rollout } from "../loom/worker/rollout.ts";
import { TraceFile, writeTraces } from "../loom/traces.ts";
import { sha8 } from "../loom/layout.ts";
import { ScriptedProvider } from "../loom/providers/scripted.ts";
import { ProviderRejection } from "../loom/providers/rejection.ts";
import { js, RoutedProvider, ttlFloor } from "./rollout_fixtures.ts";
import { removeScratchAtEnd, scratchDir, scratchDirSync } from "./fixtures/scratch.ts";

const ls = (dir: string) => [...Deno.readDirSync(dir)].map((e) => e.name).sort();

/**
 * Wait until the root is not RUNNING and has handed off — a conversation parks on a provider error rather
 * than ending, so "has it stopped" is the wrong question and "has it answered" is the right one. Polled,
 * never slept for: a fixed sleep is a race with a boot.
 */
async function settled(root: { status: string; lastHandoff?: unknown }) {
  for (let i = 0; i < 600 && !(root.lastHandoff && root.status !== "running"); i++) {
    await new Promise((r) => setTimeout(r, 20));
  }
}
// Either stored form: a session's run keeps a finished file gzipped (`loom/run_gzip.ts`).
const lines = (path: string) =>
  runTextSync(path).trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));

/**
 * A run with a ROOT, two sub-agents SHARING A NAME, and a shell worker — then its traces, written the
 * way a Session writes them.
 *
 * Through `writeTraces` + `rollout.agentTraces()` rather than a whole `Session` because a Session takes a
 * provider SPEC STRING, and `scripted:` is one flat list of turns shared by every agent — a sub-agent
 * would race the root for the next step. Those two calls are the entirety of what `Session.#close` does
 * with traces, and the compaction test below drives a real Session.
 */
async function layoutRun() {
  const workdir = await scratchDir("loom-layout-");
  const runDir = join(workdir, "run-20260922T012838");
  const rollout = new Rollout({
    workdir,
    // What a Session passes: the RUN directory itself. There is no logs/ level any more.
    logDir: runDir,
    maxContext: DEFAULT_MAX_CONTEXT,
    maxProcesses: 8,
    replWaitMs: 30_000,
    rolloutTtlSec: ttlFloor(60),
    allowSh: true,
    task: "ROOT: work",
    provider: new RoutedProvider({
      "ROOT: work": [
        // A does its work and is then STOPPED BY THE ROOT, which is what the second spawn NEEDS: a
        // live worker's name is already unique (`startWorker.agent` refuses a name in use), so the
        // collision a folder can actually see is a name REUSED after its worker is gone. The folder
        // survives the worker deliberately — the evidence is why you would look — so the two must not
        // land on top of each other. The id used to keep them apart; -2 is the decided answer now.
        //
        // BY A POLL, NOT BY A CLOCK, and the difference is the whole of this fix. It used to be
        // `{ttlSec: 1}` plus `untilTerminal(..., 8000)`: a race between a one-second deadline and a
        // child's repl BOOT, which a loaded machine loses — A was killed before its first exec ever
        // ran, so `A PROGRESS` was missing from its own log and the tree below was read as wrong.
        // Nothing in this test is about TTLs; the claim is about FOLDERS. So the ending is ASKED for,
        // and the poll says which status A held when it was asked — `idle` is the evidence that A's
        // work landed, and it is asserted below rather than assumed.
        js(
          "await startWorker.agent('scraper', '.', 'KID A: work');" + untilIdle("scraper", 20_000) +
            " const a = await workers.scraper.status(); await stopWorker('scraper');" +
            " return 'one ' + a;",
        ),
        js(
          "await startWorker.agent('scraper', '.', 'KID B: work');" + untilIdle("scraper", 20_000) +
            " return 'two ' + await workers.scraper.status();",
        ),
        js("await startWorker.shell('ticker', 'echo tick'); return 'three';"),
        { final: "root done" },
      ],
      "KID A: work": [js("console.log('A PROGRESS'); return 'a';"), { final: "a done" }],
      "KID B: work": [js("console.log('B PROGRESS'); return 'b';"), { final: "b done" }],
    }),
  });
  const result = await rollout.run();
  await writeTraces(runDir, {
    finalText: result.finalText,
    steps: result.steps,
    agents: rollout.agentTraces(),
  }, { provider: "scripted", workdir });
  return { rollout, runDir, workdir, result };
}

/**
 * EVERY MODEL CALL'S TOKEN USAGE, ONE JSON LINE PER CALL, IN THE SESSION'S TRACE FOLDER (issue #4).
 *
 * An evaluation harness could not report loom's tokens or cost without putting a relay between loom and
 * the provider, and a step cancelled on timeout left nothing behind to reconstruct it from. So each call's
 * usage is APPENDED as it completes — not written at close, which a kill never reaches — under
 * `<agent>/trace/usage.jsonl`, beside `trace.jsonl` and `quarantined-<n>.jsonl`.
 *
 * MUTANT, measured failing here: the line written only at `writeTraces` (the file does not exist while
 * the run is going, which is exactly the timeout case the issue names).
 */
Deno.test("usage: every model call appends its tokens to <agent>/trace/usage.jsonl as it completes", async () => {
  const workdir = await scratchDir("loom-usage-");
  const runDir = join(workdir, "run-20261206T000000");
  const rollout = new Rollout({
    workdir,
    logDir: runDir,
    maxContext: DEFAULT_MAX_CONTEXT,
    maxProcesses: 8,
    replWaitMs: 30_000,
    rolloutTtlSec: ttlFloor(60),
    task: "ROOT: work",
    // `ScriptedProvider`, not `RoutedProvider`: a step's `usage` is passed straight through by the
    // former (`scripted.ts`), so these are the numbers the provider WOULD have reported and the file's
    // job is to carry them unchanged.
    provider: new ScriptedProvider([{
      final: "done",
      usage: { input: 11, output: 22, cacheRead: 333, cacheWrite: 444, cacheWrite1h: 55 },
    }]),
  });
  try {
    await rollout.run();
    const file = join(runDir, "root", "trace", "usage.jsonl");
    assert(existsSync(file), "the file exists WITHOUT the run being closed: " + file);
    const rows = lines(file);
    assertEquals(rows.length, 1, "one line per model call");
    const [row] = rows;
    for (const k of ["at", "agent", "model", "input", "cacheRead", "cacheWrite", "output"]) {
      assert(k in row, "every line carries " + k + ": " + JSON.stringify(row));
    }
    // THE PROVIDER'S OWN NUMBERS, unchanged: this is what an evaluation harness bills against.
    assertEquals(
      {
        input: row.input,
        cacheRead: row.cacheRead,
        cacheWrite: row.cacheWrite,
        output: row.output,
      },
      { input: 11, cacheRead: 333, cacheWrite: 444, output: 22 },
    );
    assertEquals(
      row.cacheWrite1h,
      55,
      "the 1-hour part of the write, when the provider reports one",
    );
    assertEquals(row.agent, "root");
    assertEquals(typeof row.model, "string");
    for (const k of ["input", "cacheRead", "cacheWrite", "output"]) {
      assertEquals(typeof row[k], "number", k + " is a number");
    }
  } finally {
    await rollout.close();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

/**
 * A FAILED ATTEMPT IS A LINE TOO, WITH `status`, THE HTTP STATUS AND `attempt` / `retryOf` (issue #6,
 * follow-up to #4).
 *
 * `usage.jsonl` matched the relay on every SUCCESSFUL call (0 mismatches over 90 calls in 3 runs), but a
 * refused or failed call wrote nothing at all — so a harness could count tokens and could not count ERRORS
 * or RETRIES, and could not reconcile what was spent against what was attempted. One attempt here is
 * REFUSED with a 400 and the next turn answers: the file must hold BOTH, in order, and the failed one must
 * carry no token fields — a refused request reported no usage, and `input: 0` would be a claim that it
 * read nothing.
 *
 * A CONVERSATION, not a task: a task run treats a provider error as FATAL (`fatalOnProviderError`) and
 * ends, so it could only ever produce one line — the failing one. A conversation hands the error back and
 * waits for the person, which is what makes a second attempt possible here at all.
 *
 * MUTANT, measured failing here: the `#usageLog.add` in the catch (the file holds one line, the answer).
 */
Deno.test("usage: a failed attempt appends a line with status, httpStatus and attempt/retryOf", async () => {
  const workdir = await scratchDir("loom-usage-error-");
  const runDir = join(workdir, "run-20261206T000001");
  const rollout = new Rollout({
    workdir,
    logDir: runDir,
    maxContext: DEFAULT_MAX_CONTEXT,
    maxProcesses: 8,
    replWaitMs: 30_000,
    rolloutTtlSec: ttlFloor(60),
    // EMPTY, and that is what makes it a CONVERSATION: a task run treats a provider error as fatal.
    task: "",
    mode: "interactive",
    provider: new ScriptedProvider([
      { throws: new ProviderRejection("the request is invalid", "bedrock", 400, undefined) },
      { final: "done", usage: { input: 7, output: 9, cacheRead: 0, cacheWrite: 0 } },
    ]),
  });
  try {
    // A CONVERSATION: the root is started, the first attempt is refused, and it PARKS (a provider error
    // in a conversation hands the turn back rather than ending the run). "continue" is the second attempt.
    const root = rollout.start();
    root.send("work");
    await settled(root);
    assertEquals(root.status, "idle", "a provider error parks a conversation, it does not end it");
    root.send("continue");
    await settled(root);
    const file = join(runDir, "root", "trace", "usage.jsonl");
    assert(existsSync(file), "the file exists WITHOUT the run being closed: " + file);
    const rows = lines(file);
    assertEquals(rows.length, 2, "one line per ATTEMPT: the refused one and the answered one");
    const [failed, answered] = rows;
    assertEquals(failed.status, "error");
    assertEquals(failed.httpStatus, 400, "the provider's own status, not a guess");
    assertEquals(failed.error, "ProviderRejection", "the class, for a failure with no status");
    assertEquals(failed.attempt, 1, "the turn's first attempt");
    assertEquals("retryOf" in failed, false, "the first attempt retries nothing");
    assertStringIncludes(failed.reason, "the request is invalid");
    for (const k of ["input", "cacheRead", "cacheWrite", "output"]) {
      assert(!(k in failed), "a refused attempt reports no usage, so it carries no " + k);
    }
    assertEquals(answered.status, "ok");
    // A NEW TURN, so attempt 1 again: a parked conversation's next call is not a retry of the refused one.
    // `attempt` counts within a turn, which is the unit a harness reconciles against — the turn is what
    // was asked for, and a retry inside it is loom's own (`withTurnDeadline`), not a second request.
    assertEquals(answered.attempt, 1, "the next turn's first attempt");
    assertEquals("retryOf" in answered, false, "nothing was retried");
    assertEquals(answered.input, 7);
    assertEquals(answered.output, 9);
    assertEquals("httpStatus" in answered, false, "an answered call names no failure");
  } finally {
    await rollout.close();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

Deno.test("layout: a root, two sub-agents and a shell worker produce EXACTLY this tree", async () => {
  const { rollout, runDir, workdir } = await layoutRun();
  try {
    // THE RUN ROOT holds three things. Asserted as the whole listing, because the failure this
    // replaces was an artefact SITTING BESIDE the ones you were looking for: traces at the run root
    // with the hierarchy in their filenames, beside a logs/ tree that nested properly.
    assertEquals(ls(runDir), ["meta.json", "prompt", "root"]);
    // Named explicitly, because it is the file everyone will look for: there is no main.jsonl.
    assert(!existsSync(join(runDir, "main.jsonl")), "there is no main.jsonl any more");
    assert(!existsSync(join(runDir, "logs")), "and no parallel logs/ tree");

    // AN AGENT FOLDER: its conversation, its logs, and a folder per KIND of child it has.
    const root = join(runDir, "root");
    assertEquals(ls(root), ["agents", "log", "meta.json", "repl", "trace", "worker"]);
    assertEquals(ls(join(root, "trace")), ["trace.jsonl"]);
    assertEquals(ls(join(root, "log")), ["handoff.log"]);
    assertEquals(ls(join(root, "repl")), ["default"]);
    assertEquals(ls(join(root, "repl", "default")), ["stderr", "stdout"]);
    const rootSaid = Deno.readTextFileSync(join(root, "repl", "default", "stdout"));
    assertStringIncludes(rootSaid, "one");
    // ...AND THE PRECONDITION, read out of the run itself. Each spawn step ends by printing the status
    // its child held — `idle` is what says the child had RUN. Without it a child that never answered
    // would be read below as a wrong TREE, which is a claim about folders being made out of a child
    // that never worked. (The clock this test used to rely on could say neither.)
    assertStringIncludes(rootSaid, "one idle", "the first scraper must have finished a turn");
    assertStringIncludes(rootSaid, "two idle", "the second scraper must have finished a turn");

    // ...and the folder the worker ADVERTISES is that same folder, so the two ways of finding it
    // agree — the whole point of one field per worker rather than a path per artefact.
    assertEquals(rollout.root!.describe().logDir, root);

    // A SHELL WORKER is not an agent: two streams, no trace/, no log/, no children.
    assertEquals(ls(join(root, "worker")), ["ticker"]);
    assertEquals(ls(join(root, "worker", "ticker")), ["stderr", "stdout"]);

    // SUB-AGENTS, by NAME, recursively the same shape. The second "scraper" is suffixed rather than
    // overwriting the first, which is the only place a collision can arise now ids are out of paths.
    assertEquals(ls(join(root, "agents")), ["scraper", "scraper-2"]);
    for (const name of ["scraper", "scraper-2"]) {
      const kid = join(root, "agents", name);
      assertEquals(ls(kid), ["log", "meta.json", "repl", "trace"], name + " has an agent shape");
      assertEquals(ls(join(kid, "trace")), ["trace.jsonl"]);
      assert(lines(join(kid, "trace", "trace.jsonl")).length > 0, name + " wrote its conversation");
    }
    // TWO DIFFERENT AGENTS, not one folder written twice: each names its own worker id, and each
    // holds its own work. This is the assertion the -2 rule exists for.
    const metas = ["scraper", "scraper-2"].map((n) =>
      JSON.parse(Deno.readTextFileSync(join(root, "agents", n, "meta.json")))
    );
    assert(metas[0].worker !== metas[1].worker, "two same-named agents must not share a folder");
    // Read off `agentTraces()` and not `rollout.workers`: the first scraper is STOPPED here — that is
    // what frees the name — and `stopWorker` drops the live record while KEEPING the trace. The folder
    // outlives its worker on purpose, so the record that has to prove these two folders were written by
    // two different agents is the one that outlives the worker with it.
    const kids = rollout.agentTraces().filter((a) => a.name === "scraper");
    assertEquals(kids.length, 2, "one record per folder, both named scraper");
    assertEquals(new Set(metas.map((m) => m.worker)), new Set(kids.map((a) => a.id)));
    const said = ["scraper", "scraper-2"].map((n) =>
      Deno.readTextFileSync(join(root, "agents", n, "repl", "default", "stdout"))
    ).join("|");
    assertStringIncludes(said, "A PROGRESS");
    assertStringIncludes(said, "B PROGRESS");

    // The run summary is unchanged in SHAPE and its trace list is relative paths that resolve.
    const meta = JSON.parse(Deno.readTextFileSync(join(runDir, "meta.json")));
    assertEquals(meta.traces.length, 3, "one trace per agent: the root and its two children");
    assertEquals(meta.traces[0], join("root", "trace", "trace.jsonl"));
    for (const rel of meta.traces) {
      assert(existsSync(join(runDir, rel)), rel + " is named in meta.json but not on disk");
      assert(!rel.includes("main.jsonl"));
    }
    assertEquals(typeof meta.num_steps, "number");
    assertEquals(typeof meta.final_text, "string");
    // The root's own answer is in the root's own trace, which is the file a human opens first.
    assertStringIncludes(
      Deno.readTextFileSync(join(root, "trace", "trace.jsonl")),
      "root done",
    );
  } finally {
    await rollout.close();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

Deno.test("layout: the system prompt is in prompt/ ONCE, and NOT in any trace", async () => {
  const { rollout, runDir, workdir } = await layoutRun();
  try {
    const root = join(runDir, "root");
    // THE FIRST RECORD IS NOT THE SYSTEM MESSAGE. It was message 0 of every trace file, 13,703
    // characters in a session with thirteen agents — the whole reason it moved up to the run level.
    const trace = lines(join(root, "trace", "trace.jsonl"));
    assert(trace.length > 0, "the root wrote no trace at all");
    assert(
      !trace.some((m) => m.role === "system"),
      "no record of the trace may be the system message, not just the first",
    );
    assertEquals(trace[0].role, "user", "the trace now starts with what the agent was asked");
    // ...and it is the CURRENT transcript minus that one message, not a rewritten history.
    assertEquals(trace.length, rollout.root!.transcript.length - 1);

    // ONE FILE, with THREE agents in the run. Hashed rather than assumed: buildSystem folds in the
    // allowSh wording and the workdir library listing, so a sub-agent in a git worktree can
    // legitimately differ — this asserts they do NOT here, which is the measured common case.
    const prompts = ls(join(runDir, "prompt"));
    assertEquals(prompts.filter((n) => n.startsWith("system-")).length, 1, prompts.join(","));
    assertEquals(prompts.filter((n) => n.startsWith("tools-")).length, 1, prompts.join(","));
    const systemFile = prompts.find((n) => n.startsWith("system-"))!;
    const body = Deno.readTextFileSync(join(runDir, "prompt", systemFile));
    // THE CONTENT IS THE PROMPT THE AGENT WAS SENT, byte for byte — not a rebuild of it.
    assertEquals(body, rollout.root!.transcript[0].content);
    assertStringIncludes(body, "You are a code-mode agent");
    // ...and the name is the hash of the content, which is what makes "shared" a fact rather than
    // a hope: two prompts in one run can only mean two files.
    assertEquals(systemFile, "system-" + (await sha8(body)) + ".md");

    // EVERY agent names the prompt it used and the worker that ran it. The ids stay — the status
    // tree and the cost accounting are keyed by them — they just stop being in paths.
    const hash = systemFile.slice("system-".length, -".md".length);
    const dirs = [root, join(root, "agents", "scraper"), join(root, "agents", "scraper-2")];
    // THIS RUN'S AGENTS, live or stopped: \`stopWorker\` drops the live record and keeps the trace, so
    // \`workers\` alone would call a folder written by a stopped agent — an agent the run really had —
    // a folder naming somebody else's worker.
    const ids = new Set(rollout.agentTraces().map((a) => a.id));
    for (const dir of dirs) {
      const meta = JSON.parse(Deno.readTextFileSync(join(dir, "meta.json")));
      assertEquals(meta.prompt, hash, dir + " must name the prompt it was sent");
      assert(existsSync(join(runDir, "prompt", "system-" + meta.prompt + ".md")));
      assert(existsSync(join(runDir, "prompt", "tools-" + meta.tools + ".json")));
      assert(ids.has(meta.worker), dir + " must name a worker of this run");
      // The prompt is at the RUN level and nowhere else: an agent folder holding its own copy is
      // the duplication this change removes, whatever it is named.
      assert(!ls(dir).includes("prompt"), dir + " must not hold a prompt of its own");
    }

    // The tool schemas are the other half of the cached prefix, and nothing on disk recorded them
    // before: the commonest question asked of a saved prompt is a cache question.
    const toolsFile = prompts.find((n) => n.startsWith("tools-"))!;
    const schemas = JSON.parse(Deno.readTextFileSync(join(runDir, "prompt", toolsFile)));
    assertEquals(schemas.map((t: { name: string }) => t.name).sort(), [
      "repl_list",
      "repl_run",
      "repl_sh",
      "repl_stop",
      "wait",
    ]);

    // WRITTEN TWICE is written once: close() runs from two places on a signal, so a prompt that was
    // appended to or re-keyed per call would show up here as a second file.
    await writeTraces(runDir, {
      finalText: "root done",
      steps: 1,
      agents: rollout.agentTraces(),
    }, {});
    assertEquals(ls(join(runDir, "prompt")), prompts);
  } finally {
    await rollout.close();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

Deno.test("layout: an MCP server's stderr lands in the mounting agent's mcp/<name>/", async () => {
  // The fourth kind of child an agent has, and the one that had NOWHERE to write: the transport was
  // spawned with `stderr: "ignore"`, so a server that complained on startup did it into the void. A
  // folder to drain into is what makes piping safe (a pipe nobody drains fills and blocks the child),
  // so the layout and the capture are the same change.
  const workdir = await scratchDir("loom-layout-mcp-");
  const server = fromFileUrl(new URL("./fixtures/mini_mcp_server.ts", import.meta.url));
  // A WRAPPER, so the fixture stays what it is: one line on stderr, then the real server. This is the
  // startup diagnostic every real server writes and loom used to drop.
  const wrapper = join(workdir, "noisy-server.sh");
  await Deno.writeTextFile(
    wrapper,
    ["#!/bin/sh", 'echo "MCP SERVER NOISE" >&2', 'exec deno run -A "$@"', ""].join("\n"),
  );
  await Deno.chmod(wrapper, 0o755);
  const script = join(workdir, "script.json");
  await Deno.writeTextFile(script, JSON.stringify([{ final: "idle" }]));
  const session = await Session.open({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "probe",
    workdir,
    provider: "scripted:" + script,
    mode: "interactive",
  });
  const runDir = session.runDir;
  try {
    // STARTED first: a mount can only happen during a turn in production, so the root — whose folder
    // the server is written into — always exists by then.
    const root = session.start();
    const tools = await session.rollout.bridge.mcp!.mount("mini", {
      command: wrapper,
      args: [server],
    });
    assert(
      tools.map((t) => t.name).includes("add"),
      "the server must have mounted: " + JSON.stringify(tools),
    );
    assertEquals(root.logDir, join(runDir, "root"));
    const errFile = join(runDir, "root", "mcp", "mini", "stderr");
    // POLLED: the child writes when it feels like it, and the drain is a stream handler nobody awaits.
    let body = "";
    for (let i = 0; i < 100 && !body.includes("MCP SERVER NOISE"); i++) {
      body = (() => {
        try {
          return Deno.readTextFileSync(errFile);
        } catch {
          return "";
        }
      })();
      if (!body.includes("MCP SERVER NOISE")) await new Promise((r) => setTimeout(r, 50));
    }
    assertStringIncludes(
      body,
      "MCP SERVER NOISE",
      "the server's stderr must reach mcp/mini/stderr",
    );
    // ...and it is a folder under the AGENT, beside its repls, not a run-level dump.
    assertEquals(ls(join(runDir, "root", "mcp")), ["mini"]);
  } finally {
    await session.close();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

Deno.test("layout: the compaction archive is the agent's own, and its POINTER resolves", async () => {
  // The single most valuable end-to-end assertion in this change. A human reading a compacted history
  // follows that pointer, and a path that is nearly right reads as "the archive was lost" — so this
  // takes the path out of the message the agent was actually handed and stats it.
  const workdir = await scratchDir("loom-layout-compact-");
  const big = { input: 200_000, output: 10 };
  // The shape `compact_test.ts` uses: one cheap turn so there is a head to replace, then turns that
  // report a context over the HARD mark, which compacts synchronously instead of racing the script.
  const script: unknown[] = [{ final: "first answer", usage: { input: 10, output: 1 } }];
  for (let i = 0; i < 6; i++) {
    script.push({ tool: "repl_run", args: { code: `return "step ${i}"` }, usage: big });
  }
  script.push({ final: "second answer", usage: big });
  const scriptFile = join(workdir, "script.json");
  await Deno.writeTextFile(scriptFile, JSON.stringify(script));
  const session = await Session.open({
    workdir,
    provider: "scripted:" + scriptFile,
    task: "",
    mode: "interactive",
    maxContext: 200_000,
    maxProcesses: 8,
  });
  const runDir = session.runDir;
  let pointer = "";
  try {
    const root = session.start();
    for (const msg of ["remember this first request", "now do six things"]) {
      session.send(msg);
      for (let i = 0; i < 200; i++) {
        await new Promise((r) => setTimeout(r, 25));
        if (root.status === "parked" || root.status === "idle") break;
      }
    }
    const second = root.transcript[1] as { content?: { text: string }[] };
    const summary = (second?.content ?? []).map((b) => b.text).join("");
    assertStringIncludes(summary, "Summary of what happened:", "the run should have compacted");
    // THE POINTER, read out of the message the way its reader would.
    pointer = summary.match(/(\S+history-\d+\.jsonl)/)![1];
    assert(isAbsolute(pointer), "the pointer must be absolute to be copy-pasteable: " + pointer);
    assertEquals(pointer, join(runDir, "root", "trace", "history-1.jsonl"));
    // ...and it RESOLVES, to the messages that left the transcript.
    const archived = lines(pointer);
    assert(archived.length > 0, "the archive is empty");
    assertStringIncludes(
      JSON.stringify(archived),
      "remember this first request",
      "the archive must hold what the summary replaced",
    );
    assert(
      !JSON.stringify(root.transcript).includes("remember this first request"),
      "...and that message must be GONE from the current transcript, or nothing was compacted",
    );
  } finally {
    // CLOSED THE WAY `main.ts` closes on a signal — `close(rollout.result())`, because the traces are
    // written only when a result is handed over. A bare `close()` writes nothing, which would make
    // every assertion below vacuous.
    await session.close(session.rollout.result());
  }
  try {
    // THE ARCHIVE IS THE PARENT'S, beside the trace it was cut from. Both in one folder, which is
    // the reason trace/ is a folder rather than a file.
    const root = join(runDir, "root");
    const traces = ls(join(root, "trace"));
    // AND THE USAGE LOG, which every model call appends to as it completes (issue #4). All three are FINAL
    // once the run has closed, so a session's run keeps them gzipped under the same names + `.gz`
    // (`loom/run_gzip.ts`) - and the pointer below still names the plain one, which `lines` opens.
    assertEquals(traces, ["history-1.jsonl.gz", "trace.jsonl.gz", "usage.jsonl.gz"]);
    assertEquals(pointer, join(root, "trace", "history-1.jsonl"));
    // THE FORK'S OWN CONVERSATION IS THE FORK'S: a full agent folder under the parent's compact/,
    // numbered, NOT a file at the run root called history-w-2-compact-w-1-1.jsonl.
    assertEquals(ls(join(root, "compact")), ["1"]);
    const fork = join(root, "compact", "1");
    assert(ls(fork).includes("trace"), "the fork gets a trace/ of its own: " + ls(fork).join(","));
    const forkTrace = lines(join(fork, "trace", "trace.jsonl"));
    assert(forkTrace.length > 0, "the fork wrote no conversation");
    assert(
      !forkTrace.some((m) => m.role === "system"),
      "a fork is an agent like any other: no system message in its trace either",
    );
    assertStringIncludes(
      JSON.stringify(forkTrace),
      "COMPACTION REQUEST",
      "the fork's own history is what it was asked to summarise",
    );
    assert(existsSync(join(fork, "log", "handoff.log")), "and its own log/");
    assert(existsSync(join(fork, "meta.json")), "and its own meta.json");
    // NOTHING ELSE AT THE RUN ROOT, and the listing stays whole: every compaction used to add one
    // more trace file up here, and that is the stray this is about.
    //
    // `run.json` IS NOT THAT STRAY. It is what makes a folder a run at all (`session.ts`
    // `writeRunStart`; `segments.ts` `runFolderOf` is asked before anything else on the upload
    // path), written for EVERY run since 2026-10-19 - so it is here before any compaction happens,
    // and before it existed the one shape with no conversation of its own was `not-a-segment` and
    // its whole trace was never uploaded, silently. Naming it keeps the guard: a third entry at
    // this root still fails.
    assertEquals(ls(runDir), ["meta.json", "prompt", "root", "run.json"]);
    const meta = JSON.parse(Deno.readTextFileSync(join(runDir, "meta.json")));
    assertEquals(
      meta.traces.sort(),
      [join("root", "compact", "1", "trace", "trace.jsonl"), join("root", "trace", "trace.jsonl")],
    );
  } finally {
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

/**
 * Poll until a child has answered and parked — a finished interactive child is `idle`, never terminal.
 *
 * The ceiling is a HANG DETECTOR, not a measurement: falling out of the loop does not make a claim
 * true, and a caller that has to know its child has WORKED (the layout tree, whose first agent is
 * stopped by name) reads the status out afterwards so the failure names what never happened. Passed
 * in because the two callers want different room, not because a longer ceiling is a fix.
 */
const untilIdle = (name: string, ms = 8000) =>
  "{ const until = Date.now() + " + ms +
  "; while (Date.now() < until) { if (await workers." + name +
  ".status() === 'idle') break; await new Promise((r) => setTimeout(r, 10)); } }";

Deno.test("layout: a sub-agent STOPPED with stopWorker still gets its trace at close", async () => {
  // tracking:session-review-2026-09 item 2. `purge` (what `stopWorker` does) deleted the record, and
  // `agentTraces()` reads the records — so the conversation of every stopped child was never written.
  // WOULD BREAK: dropping the `#retiredTraces` push in `purge` (the mutant) — no trace/ in the kid folder.
  const workdir = await scratchDir("loom-layout-");
  const runDir = join(workdir, "run-20260928T000000");
  const rollout = new Rollout({
    workdir,
    logDir: runDir,
    maxContext: DEFAULT_MAX_CONTEXT,
    maxProcesses: 8,
    replWaitMs: 30_000,
    rolloutTtlSec: ttlFloor(60),
    allowSh: true,
    task: "ROOT: work",
    provider: new RoutedProvider({
      "ROOT: work": [
        js(
          "await startWorker.agent('kid', '.', 'KID: work');" + untilIdle("kid") +
            " await stopWorker('kid'); return 'stopped';",
        ),
        { final: "root done" },
      ],
      "KID: work": [js("return 'k';"), { final: "KID-SAID-THIS" }],
    }),
  });
  try {
    const result = await rollout.run();
    assertEquals(
      [...rollout.workers.values()].some((w) => w.name === "kid"),
      false,
      "the record is gone",
    );
    await writeTraces(runDir, {
      finalText: result.finalText,
      steps: result.steps,
      agents: rollout.agentTraces(),
    }, { provider: "scripted", workdir });
    const kidTrace = join(runDir, "root", "agents", "kid", "trace", "trace.jsonl");
    assert(existsSync(kidTrace), "the stopped child's trace is written");
    assertStringIncludes(Deno.readTextFileSync(kidTrace), "KID-SAID-THIS");
    const meta = JSON.parse(Deno.readTextFileSync(join(runDir, "meta.json")));
    assertEquals(meta.traces.length, 2, "and meta.json lists it beside the root");
  } finally {
    await rollout.close();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

// ---------------------------------------------------------------------------------------------------------
// EVERY AGENT'S TRACE IS DURABLE AFTER EACH TURN (tracking:session-review-2026-09 item 3): append-only,
// O(new messages), rewritten only when compaction or a quarantine changed history, never throwing into a
// turn — and close finishes the run's files without dumping the transcripts a second time. Here rather
// than in a file of their own because they assert the same thing this file does, what a run leaves on
// disk. (The other reason was the lanes' wall budget — a new file could tip it and only an idle-machine
// calibration should move it — and both went with `tools/lanes.ts`, deleted 2026-10-01.)
const read = (p: string) => Deno.readTextFileSync(p);
const ino = (p: string) => Deno.statSync(p).ino;
const sys = { role: "system", content: "PROMPT" };
const turnMsg = (i: number) => ({ role: i % 2 ? "assistant" : "user", content: "m" + i });

Deno.test("trace file: a save APPENDS only the new messages — same inode, earlier bytes untouched", () => {
  const dir = scratchDirSync("run-layout-test-sync-");
  const f = new TraceFile(dir);
  const t: unknown[] = [sys, turnMsg(1)];
  assert(f.save(t));
  const first = read(f.path);
  const node = ino(f.path);
  for (let i = 2; i < 6; i++) {
    t.push(turnMsg(i));
    const before = read(f.path);
    assert(f.save(t));
    // Appended in place: a rename (a rewrite) would give the file a new inode.
    assertEquals(ino(f.path), node, "turn " + i + " rewrote the file instead of appending");
    assertEquals(read(f.path), before + JSON.stringify(turnMsg(i)) + "\n");
  }
  assert(read(f.path).startsWith(first));
  // No system message: it lives in prompt/, as it did when close wrote the file.
  assertEquals(lines(f.path), t.slice(1));
  // A save with nothing new writes nothing.
  const size = Deno.statSync(f.path).size;
  assert(f.save(t));
  assertEquals(Deno.statSync(f.path).size, size);
  Deno.removeSync(dir, { recursive: true });
});

Deno.test("trace file: a compaction or quarantine REWRITES it to the current transcript", () => {
  const dir = scratchDirSync("run-layout-test-sync-");
  const f = new TraceFile(dir);
  const t: unknown[] = [sys, turnMsg(1), turnMsg(2), turnMsg(3)];
  f.save(t);
  // Compaction splices in place and can leave the transcript LONGER than it was: only the counter says so.
  t.splice(1, 2, { role: "user", content: "SUMMARY" });
  t.push(turnMsg(4), turnMsg(5));
  f.save(t, 1, 0);
  assertEquals(lines(f.path), t.slice(1), "after a compaction");
  // A quarantine changes an earlier message in place — same length, different content.
  t[2] = { role: "assistant", content: "PLACEHOLDER" };
  f.save(t, 1, 1);
  assertEquals(lines(f.path), t.slice(1), "after a quarantine");
  assertEquals([...Deno.readDirSync(join(dir, "trace"))].map((e) => e.name), ["trace.jsonl"]);
  Deno.removeSync(dir, { recursive: true });
});

Deno.test("trace file: a failed write never throws, is reported ONCE, and the next save heals it", () => {
  const dir = scratchDirSync("run-layout-test-sync-");
  const errors: unknown[] = [];
  const f = new TraceFile(dir, (e) => errors.push(e));
  const t: unknown[] = [sys, turnMsg(1)];
  f.save(t);
  // A directory where the file goes: every append and every rename onto it fails.
  Deno.removeSync(f.path);
  Deno.mkdirSync(f.path);
  t.push(turnMsg(2));
  assertEquals(f.save(t), false);
  t.push(turnMsg(3));
  assertEquals(f.save(t), false);
  assertEquals(f.failures, 2);
  assertEquals(errors.length, 1, "one report per run of failures, not one per turn");
  Deno.removeSync(f.path);
  t.push(turnMsg(4));
  assert(f.save(t));
  // WHOLE, not the one message since the last failure: nothing on disk was trusted after it.
  assertEquals(lines(f.path), t.slice(1));
  Deno.removeSync(dir, { recursive: true });
});

/** A root that spawns a kid and waits; both have finished turns before anything closes. */
async function twoAgents() {
  const workdir = await scratchDir("loom-traceturn-");
  const runDir = join(workdir, "run-x");
  const rollout = new Rollout({
    workdir,
    logDir: runDir,
    maxContext: DEFAULT_MAX_CONTEXT,
    replWaitMs: 30_000,
    rolloutTtlSec: ttlFloor(60),
    allowSh: true,
    task: "ROOT: turns",
    provider: new RoutedProvider({
      "ROOT: turns": [
        js("await startWorker.agent('kid', '.', 'KID: turns'); return 'SPAWNED';"),
        { tool: "wait", args: { seconds: 15 } },
        { final: "root done" },
      ],
      "KID: turns": [js("return 'KID WORKED';"), { final: "kid done" }],
    }),
  });
  return { rollout, runDir, workdir };
}

Deno.test("every agent's trace is on disk BEFORE close, and close does not rewrite it", async () => {
  const { rollout, runDir, workdir } = await twoAgents();
  try {
    const result = await rollout.run();
    const root = join(runDir, "root", "trace", "trace.jsonl");
    const kid = join(runDir, "root", "agents", "kid", "trace", "trace.jsonl");
    // Nothing has closed and nothing called writeTraces: this is what a crash would leave.
    assertStringIncludes(read(root), "SPAWNED");
    assertStringIncludes(read(root), "root done");
    assertStringIncludes(read(kid), "KID WORKED");
    assertStringIncludes(
      read(kid),
      "kid done",
      "the reply before the park is saved at the handoff",
    );
    const agents = rollout.agentTraces();
    for (const a of agents) {
      assertEquals(
        lines(join(a.dir, "trace", "trace.jsonl")),
        JSON.parse(JSON.stringify(a.transcript.slice(1))),
        a.name + ": the per-turn file is the transcript close used to dump",
      );
    }
    const nodes = [root, kid].map(ino);
    await writeTraces(runDir, { finalText: result.finalText, steps: result.steps, agents }, {});
    assertEquals(
      [root, kid].map(ino),
      nodes,
      "close rewrote a trace the turns had already written",
    );
    // ...and still produced everything else it always did.
    const meta = JSON.parse(read(join(runDir, "meta.json")));
    assertEquals(meta.traces, [
      join("root", "trace", "trace.jsonl"),
      join("root", "agents", "kid", "trace", "trace.jsonl"),
    ]);
    for (const d of ["root", join("root", "agents", "kid")]) {
      assertEquals(typeof JSON.parse(read(join(runDir, d, "meta.json"))).prompt, "string");
    }
  } finally {
    await rollout.close();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

Deno.test("a trace with no file of its own is still written whole at close", async () => {
  const run = await scratchDir("run-layout-test-");
  const dir = join(run, "root");
  await writeTraces(run, {
    finalText: "",
    steps: 1,
    agents: [{ id: "w-1", name: "root", dir, transcript: [sys, turnMsg(1), turnMsg(2)] }],
  });
  assertEquals(lines(join(dir, "trace", "trace.jsonl")), [turnMsg(1), turnMsg(2)]);
  await Deno.remove(run, { recursive: true });
});

/**
 * THE CRASH TEST. `fixtures/trace_crash_run.ts` gets a root, a sub-agent and the root's compaction fork each
 * a completed turn and then parks every one on a provider call that never returns; READY lists what each
 * holds in memory. SIGKILL, so no close, no signal handler, no finally: whatever is on disk got there turn
 * by turn. It must be every agent's whole transcript, the root's already rewritten by its compaction.
 */
Deno.test("a SIGKILLed run leaves every agent's transcript on disk, up to its last completed turn", async () => {
  const workdir = await scratchDir("loom-crash-");
  const logDir = join(workdir, "run");
  const fixture = fromFileUrl(new URL("./fixtures/trace_crash_run.ts", import.meta.url));
  const child = new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", fixture, workdir, logDir],
    stdin: "null",
    stdout: "piped",
    stderr: "null",
  }).spawn();
  const guard = setTimeout(() => child.kill("SIGKILL"), 60_000);
  try {
    let out = "";
    let ready: string | undefined;
    const reader = child.stdout.pipeThrough(new TextDecoderStream()).getReader();
    while (!ready) {
      const { value, done } = await reader.read();
      if (done) break;
      out += value;
      ready = out.match(/READY (.*)\n/)?.[1];
    }
    assert(ready, "the fixture never got all three agents mid-work: " + out.slice(-500));
    child.kill("SIGKILL");
    assertEquals((await child.status).signal, "SIGKILL");
    await reader.cancel().catch(() => {});
    const held: { name: string; dir: string; n: number; last: string }[] = JSON.parse(ready);
    assertEquals(held.map((a) => a.dir.slice(logDir.length)).sort(), [
      "/root",
      "/root/agents/kid",
      "/root/compact/1",
    ]);
    for (const a of held) {
      const disk = read(join(a.dir, "trace", "trace.jsonl")).split("\n").filter(Boolean);
      assertEquals(disk.length, a.n, a.name + ": messages on disk vs in memory");
      assertEquals(
        disk.at(-1),
        a.last,
        a.name + ": the last completed turn is the file's last line",
      );
    }
    const root = read(join(logDir, "root", "trace", "trace.jsonl"));
    assertStringIncludes(
      root,
      "SUMMARY OF THE HEAD",
      "the root's file is its COMPACTED transcript",
    );
    assertStringIncludes(read(join(logDir, "root", "trace", "history-1.jsonl")), "SPAWNED");
    assertStringIncludes(
      read(join(logDir, "root", "agents", "kid", "trace", "trace.jsonl")),
      "KID TURN 1 DONE",
    );
    assertStringIncludes(
      read(join(logDir, "root", "compact", "1", "trace", "trace.jsonl")),
      "SUMMARY OF THE HEAD",
    );
  } finally {
    clearTimeout(guard);
    try {
      child.kill("SIGKILL");
    } catch { /* already dead */ }
    await child.status;
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
