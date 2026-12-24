/**
 * `loom acp` UNDER A CLIENT'S DEADLINE, AND WITH A LIBRARY FROM THE ENVIRONMENT.
 *
 * loom has no time limit of its own: the client's deadline applies, and whatever ends the process must still
 * find the trace on disk. Pinned here, each against the real CLI and a scripted provider whose second step is
 * a `repl_sh sleep 30`:
 *
 *   - SIGTERM mid-call: the process exits and leaves the same three;
 *   - SIGKILL mid-call: nothing can run, and the trace and the trajectory are on disk anyway (live writes);
 *   - LOOM_SYSTEM_LIBRARY replaces the system library;
 *   - a provider error that outlived its retries ends the prompt as a JSON-RPC ERROR (ACP has no "error" stop
 *     reason), its notice in the error's `_meta.loom.notices` — never a quiet `end_turn`; the next prompt works;
 *   - a CONTENT REFUSAL (a provider's safety filter) is ACP's own `refusal` stop reason, sent once and not retried.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { childEnv, processesMatching, unusedSleepSeconds } from "./spawned.ts";
import { until } from "./poll.ts";
import { type Msg, spawnAcp } from "../loom/acp/client.ts";
import { readRunText } from "../loom/run_gzip.ts";
import { scratchDir } from "./fixtures/scratch.ts";
import { completionSseResponse } from "./fixtures/fake_streams.ts";
// What the test spawns, imported so `tools/test_changed.ts`'s graph connects this file to the code it drives.
import "../loom/acp/mod.ts";

async function rig(env: Record<string, string>, script: unknown[]) {
  const dir = await scratchDir("acp-hard-");
  const ws = join(dir, "ws");
  const traces = join(dir, "logs");
  await Deno.mkdir(ws, { recursive: true });
  const scriptPath = join(dir, "script.json");
  await Deno.writeTextFile(scriptPath, JSON.stringify(script));
  const acp = spawnAcp({
    cwd: ws,
    args: ["--library", join(dir, "lib")],
    env: childEnv({
      LOOM_ACP_PROVIDER: `scripted:${scriptPath}`,
      LOOM_ACP_TRACE_DIR: traces,
      HOME: dir,
      ...env,
    }),
  });
  return { ...acp, dir, ws, traces };
}

const SLEEPY = [
  { tool: "repl_run", args: { code: "return 'first';" } },
  { tool: "repl_sh", args: { cmd: "sleep 30" } },
  { final: "done" },
];

const isCall = (title: string) => (m: Msg) =>
  m.method === "session/update" &&
  ((m.params as Msg).update as Msg).sessionUpdate === "tool_call" &&
  ((m.params as Msg).update as Msg).title === title;

const isSleepCall = (m: Msg) =>
  m.method === "session/update" &&
  ((m.params as Msg).update as Msg).sessionUpdate === "tool_call" &&
  ((m.params as Msg).update as Msg).title === "repl_sh";

async function traceOf(traces: string, sid: string): Promise<string> {
  const base = join(traces, sid);
  for await (const e of Deno.readDir(base)) {
    if (e.isDirectory && e.name.startsWith("run-")) {
      // Either stored form: a finished run keeps its trace gzipped (`loom/run_gzip.ts`).
      return await readRunText(join(base, e.name, "root", "trace", "trace.jsonl"));
    }
  }
  return "";
}

async function trajectoryCalls(traces: string): Promise<string[]> {
  const t = JSON.parse(await Deno.readTextFile(join(traces, "loom-trajectory.json")));
  return t.steps.flatMap((s: Msg) =>
    ((s.tool_calls as Msg[] | undefined) ?? []).map((c) => String(c.function_name))
  );
}

Deno.test("SIGTERM mid-call: loom acp exits and leaves the trace, the in-flight call and loom-trajectory.json", async () => {
  const r = await rig({}, SLEEPY);
  try {
    const sid = await r.open();
    void r.call("session/prompt", { sessionId: sid, prompt: [{ type: "text", text: "go" }] })
      .catch(() => {});
    await r.until(isSleepCall, "the repl_sh tool_call");
    r.child.kill("SIGTERM");
    const status = await Promise.race([
      r.child.status,
      new Promise<Deno.CommandStatus>((_, rej) =>
        setTimeout(() => rej(new Error("no exit 20s after SIGTERM")), 20_000)
      ),
    ]);
    assert(!status.success, "a signalled run is not a success");
    assertStringIncludes(await traceOf(r.traces, sid), "sleep 30");
    assertEquals((await trajectoryCalls(r.traces)).includes("repl_sh"), true);
    // close ran: the run folder has its meta.json
    const runs = [...Deno.readDirSync(join(r.traces, sid))].filter((e) =>
      e.name.startsWith("run-")
    );
    Deno.statSync(join(r.traces, sid, runs[0].name, "meta.json"));
  } finally {
    await r.close();
  }
});

Deno.test("SIGKILL mid-call: nothing runs, and the trace and the trajectory already hold the in-flight call", async () => {
  const r = await rig({}, SLEEPY);
  try {
    const sid = await r.open();
    void r.call("session/prompt", { sessionId: sid, prompt: [{ type: "text", text: "go" }] })
      .catch(() => {});
    await r.until(isSleepCall, "the repl_sh tool_call");
    // THE CALL IS IN FLIGHT AND ON DISK before anything ends the process: the trace has it before the
    // notification is sent, and a trajectory written only at close would never get here.
    await until("the trajectory to hold the in-flight call", async () => {
      try {
        return (await trajectoryCalls(r.traces)).includes("repl_sh");
      } catch (e) {
        if (e instanceof Deno.errors.NotFound) return false;
        throw e;
      }
    });
    r.child.kill("SIGKILL");
    await r.child.status;
    assertStringIncludes(await traceOf(r.traces, sid), "sleep 30");
    assertEquals((await trajectoryCalls(r.traces)).includes("repl_sh"), true);
  } finally {
    await r.close();
  }
});

Deno.test("LOOM_SYSTEM_LIBRARY replaces the system library root", async () => {
  const lib = await scratchDir("acp-lib-");
  await Deno.mkdir(join(lib, "candidate", "only-entry"), { recursive: true });
  await Deno.writeTextFile(
    join(lib, "candidate", "README.md"),
    "# CANDIDATE-ROOT-MARKER\nThe candidate library.\n",
  );
  await Deno.writeTextFile(
    join(lib, "candidate", "only-entry", "README.md"),
    "---\nname: only-entry\ndescription: Read when testing a candidate library root\nas_of: 2026-12-17\n---\nx\n",
  );
  const promptOf = async (env: Record<string, string>) => {
    const r = await rig(env, [{ final: "ok" }]);
    let sid = "";
    try {
      sid = await r.open();
      await r.call("session/prompt", { sessionId: sid, prompt: [{ type: "text", text: "hi" }] });
    } finally {
      await r.close(); // the prompt files are written when the session closes
    }
    const run =
      [...Deno.readDirSync(join(r.traces, sid))].find((e) => e.name.startsWith("run-"))!.name;
    const pdir = join(r.traces, sid, run, "prompt");
    const f = [...Deno.readDirSync(pdir)].find((e) => e.name.startsWith("system-"))!.name;
    return await Deno.readTextFile(join(pdir, f));
  };
  const candidate = await promptOf({ LOOM_SYSTEM_LIBRARY: join(lib, "candidate") });
  assertStringIncludes(candidate, "CANDIDATE-ROOT-MARKER");
  assertStringIncludes(candidate, "only-entry");
  assert(
    !candidate.includes("reading-a-pdf"),
    "a replaced system root lists only the candidate's entries",
  );
});

Deno.test("a provider error that outlives its retries is the prompt's JSON-RPC error, not end_turn; the session goes on", async () => {
  const r = await rig({}, [
    { tool: "repl_run", args: { code: "return 'first';" } },
    { throws: "upstream 503: the model is overloaded" },
    { final: "recovered" },
  ]);
  try {
    const sid = await r.open();
    const res = await r.call("session/prompt", {
      sessionId: sid,
      prompt: [{ type: "text", text: "go" }],
    });
    assertEquals(res.result, undefined, JSON.stringify(res));
    const error = res.error as Msg;
    assertEquals(error.code, -32001);
    assertStringIncludes(String(error.message), "[loom] provider error: upstream 503");
    const loom = ((error.data as Msg)._meta as Msg).loom as Msg;
    assertEquals(loom.outcome, "provider_error");
    assert(
      (loom.notices as string[]).some((n) => n.includes("upstream 503")),
      JSON.stringify(loom),
    );
    // An interactive session is not lost to it: the next prompt retries and answers.
    const again = await r.call("session/prompt", {
      sessionId: sid,
      prompt: [{ type: "text", text: "continue" }],
    });
    assertEquals((again.result as Msg).stopReason, "end_turn", JSON.stringify(again));
  } finally {
    r.child.kill("SIGTERM");
    await r.close();
  }
});

Deno.test("session/cancel during a running repl call stops that turn: the next prompt gets its own reply", async () => {
  // No step for the cancelled turn after the sleep: the interrupt is LATCHED, so that turn sends no further
  // model call. If it sent one (a cancel that re-interrupted on a timer would race that call), it would
  // spend "second-final" and prompt two would answer "third-final".
  const secs = await unusedSleepSeconds(40_000, 900);
  const r = await rig({}, [
    { tool: "repl_sh", args: { cmd: `sleep ${secs}` } },
    { final: "second-final" },
    { final: "third-final" },
  ]);
  try {
    const sid = await r.open();
    const one = r.call("session/prompt", {
      sessionId: sid,
      prompt: [{ type: "text", text: "one" }],
    });
    await r.until(isCall("repl_sh"), "the sleep call");
    const sleeping = async () => (await processesMatching(`sleep ${secs}`)).length;
    await until("the sleep to be running", async () => await sleeping() > 0);
    r.notify("session/cancel", { sessionId: sid });
    const res1 = await one;
    assertEquals((res1.result as Msg).stopReason, "cancelled", JSON.stringify(res1));
    // The prompt answers within CANCEL_SETTLE_MS either way; only the sleep being gone says the cancel stopped it.
    await until(
      "the cancelled sleep to be gone",
      async () => await sleeping() === 0,
    );
    const from = r.got.length;
    const two = await r.call("session/prompt", {
      sessionId: sid,
      prompt: [{ type: "text", text: "two" }],
    });
    assertEquals((two.result as Msg).stopReason, "end_turn", JSON.stringify(two));
    const window = r.got.slice(from);
    const said = window.filter((m) => m.method === "session/update")
      .map((m) => (m.params as Msg).update as Msg)
      .filter((u) => u.sessionUpdate === "agent_message_chunk")
      .map((u) => String((u.content as Msg).text));
    assertEquals(said, ["second-final"], JSON.stringify(window));
    const stale = window.filter((m) =>
      m.method === "session/update" &&
      ((m.params as Msg).update as Msg).sessionUpdate === "tool_call_update"
    );
    assertEquals(stale, [], "the cancelled turn's call result must not land in prompt two");
  } finally {
    r.child.kill("SIGTERM");
    await r.close();
  }
});

Deno.test("two sessions write two trajectories: the first at the top (where Harbor reads it), the next in its own folder", async () => {
  const r = await rig({}, [{ tool: "repl_run", args: { code: "return 'x';" } }, { final: "ok" }]);
  try {
    const a = await r.open();
    const sb = await r.call("session/new", { cwd: r.ws, mcpServers: [] });
    const b = (sb.result as Msg).sessionId as string;
    const ra = await r.call("session/prompt", {
      sessionId: a,
      prompt: [{ type: "text", text: "from A" }],
    });
    const rb = await r.call("session/prompt", {
      sessionId: b,
      prompt: [{ type: "text", text: "from B" }],
    });
    const pathOf = (res: Msg) =>
      (((res.result as Msg)._meta as Msg).loom as Msg).trajectory as string;
    assertEquals(pathOf(ra), join(r.traces, "loom-trajectory.json"));
    assertEquals(pathOf(rb), join(r.traces, b, "loom-trajectory.json"));
    await r.close();
    const ta = JSON.parse(await Deno.readTextFile(pathOf(ra)));
    const tb = JSON.parse(await Deno.readTextFile(pathOf(rb)));
    assertEquals([ta.session_id, tb.session_id], [a, b]);
    assertStringIncludes(JSON.stringify(ta), "from A");
    assert(!JSON.stringify(ta).includes("from B"), "A's trajectory holds only A");
    assertStringIncludes(JSON.stringify(tb), "from B");
  } finally {
    try {
      r.child.kill("SIGTERM");
    } catch { /* already ended at end of input */ }
    await r.close().catch(() => {});
  }
});

Deno.test("a signal ends loom acp with the shell's status for it: SIGHUP 129, SIGTERM 143", async () => {
  for (const [sig, code] of [["SIGHUP", 129], ["SIGTERM", 143]] as const) {
    const r = await rig({}, [{ final: "ok" }]);
    try {
      await r.open();
      r.child.kill(sig);
      const status = await r.child.status;
      assertEquals(status.code, code, sig);
    } finally {
      await r.close();
    }
  }
});

Deno.test("a content refusal is the prompt's `refusal` stop reason - neither end_turn nor an error - and is not retried", async () => {
  let calls = 0;
  const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen() {} }, async (req) => {
    await req.body?.cancel();
    calls++;
    return completionSseResponse({
      choices: [{ message: { role: "assistant", content: "" }, finish_reason: "content_filter" }],
    });
  });
  const r = await rig({
    LOOM_ACP_PROVIDER: "openai:m@http://127.0.0.1:" + server.addr.port + "/v1",
  }, []);
  try {
    const sid = await r.open();
    const res = await r.call("session/prompt", {
      sessionId: sid,
      prompt: [{ type: "text", text: "go" }],
    });
    assertEquals((res.result as Msg)?.stopReason, "refusal", JSON.stringify(res));
    assertEquals(calls, 1, "one request: nothing retried it");
  } finally {
    r.child.kill("SIGTERM");
    await r.close();
    await server.shutdown();
  }
});
