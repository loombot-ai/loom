/**
 * `loom acp` END TO END: the real CLI (`loom/main.ts acp`) spawned as an ACP client would spawn it, a
 * scripted provider, and an MCP server handed over in `session/new`. What is pinned:
 *
 *   - stdout carries NOTHING but JSON-RPC lines (one stray line is a parse error in every client);
 *   - the client's MCP server is a loom worker the agent's code can call (`workers.mini.add`);
 *   - every repl call reaches the wire as `tool_call` then `tool_call_update` with its result, the
 *     reply as `agent_message_chunk`, and the prompt answers `end_turn` with the scripted usage;
 *   - loom's own records land under LOOM_ACP_TRACE_DIR: the conversation, the run folder, and
 *     `loom-trajectory.json` (ATIF) holding the same calls with their results and per-call metrics.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { childEnv } from "./spawned.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
// What the test spawns, imported so `tools/test_changed.ts`'s graph connects this file to the code it drives.
import "../loom/acp/mod.ts";

const root = fromFileUrl(import.meta.resolve("../"));
const mini = fromFileUrl(import.meta.resolve("./fixtures/mini_mcp_server.ts"));

type Msg = Record<string, unknown>;

Deno.test("loom acp: a prompt runs a full loom turn, streams its calls, and leaves loom's own trace", async () => {
  const dir = await scratchDir("acp-e2e-");
  const ws = join(dir, "ws");
  const traces = join(dir, "logs");
  await Deno.mkdir(ws, { recursive: true });
  const script = join(dir, "script.json");
  await Deno.writeTextFile(
    script,
    JSON.stringify([
      {
        text: "Adding.",
        tool: "repl_run",
        args: { code: "return await workers.mini.add({ a: 2, b: 3 });" },
        usage: { input: 100, output: 10, cacheRead: 40, cacheWrite: 5 },
      },
      {
        tool: "repl_sh",
        args: { cmd: "echo hi > hello.txt && cat hello.txt" },
        usage: { input: 20, output: 4 },
      },
      { final: "done", usage: { input: 10, output: 2 } },
    ]),
  );
  const child = new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", join(root, "loom/main.ts"), "acp", "--library", join(dir, "lib")],
    cwd: ws,
    env: childEnv({
      LOOM_ACP_PROVIDER: `scripted:${script}`,
      LOOM_ACP_TRACE_DIR: traces,
      HOME: dir,
    }),
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const errText: string[] = [];
  const errPump = (async () => {
    for await (const c of child.stderr.pipeThrough(new TextDecoderStream())) errText.push(c);
  })();
  const w = child.stdin.getWriter();
  const enc = new TextEncoder();
  const send = (m: Msg) => w.write(enc.encode(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n"));
  const lines: string[] = [];
  const got: Msg[] = [];
  const answered = new Map<number, (m: Msg) => void>();
  const reader = (async () => {
    let buf = "";
    for await (const chunk of child.stdout.pipeThrough(new TextDecoderStream())) {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        lines.push(line);
        const m = JSON.parse(line); // a non-JSON line on stdout fails the test right here
        got.push(m);
        if (typeof m.id === "number") answered.get(m.id)?.(m);
      }
    }
  })();
  const call = (id: number, method: string, params: unknown) => {
    const p = new Promise<Msg>((r) => answered.set(id, r));
    void send({ id, method, params });
    return Promise.race([
      p,
      new Promise<Msg>((_, rej) =>
        setTimeout(() => rej(new Error(`no answer to ${method} in 60s`)), 60_000)
      ),
    ]);
  };
  try {
    const init = await call(1, "initialize", { protocolVersion: 1, clientCapabilities: {} });
    assertEquals((init.result as Msg).protocolVersion, 1);
    const sess = await call(2, "session/new", {
      cwd: ws,
      mcpServers: [{ name: "mini", command: Deno.execPath(), args: ["run", "-A", mini], env: [] }],
    });
    const sessionId = (sess.result as Msg).sessionId as string;
    assert(sessionId);
    const done = await call(3, "session/prompt", {
      sessionId,
      prompt: [{ type: "text", text: "add 2 and 3" }],
    });
    const r = done.result as Msg;
    assertEquals(r.stopReason, "end_turn");
    assertEquals(r.usage, {
      totalTokens: 191,
      inputTokens: 175,
      outputTokens: 16,
      cachedReadTokens: 40,
      cachedWriteTokens: 5,
    });

    const updates = got.filter((m) => m.method === "session/update").map((m) =>
      (m.params as Msg).update as Msg
    );
    // THE OPENING streams first, as the calls it is: every client server started at once, then each one's load
    // report (no time limit here, so no task entry is read).
    assertEquals(updates.slice(0, 4).map((u) => u.sessionUpdate), [
      "tool_call",
      "tool_call",
      "tool_call_update",
      "tool_call_update",
    ]);
    assertEquals(updates[0].title, "repl_run");
    assertEquals(String((updates[2].rawOutput as Msg).output), "mini: started");
    assertStringIncludes(String((updates[3].rawOutput as Msg).output), "workers.mini: ");
    const turn = updates.slice(4);
    const kinds = turn.map((u) => u.sessionUpdate);
    // the MCP call the repl code made is streamed INSIDE its repl_run: opened after it, closed before its result
    assertEquals(kinds, [
      "agent_message_chunk",
      "tool_call",
      "tool_call",
      "tool_call_update",
      "tool_call_update",
      "tool_call",
      "tool_call_update",
      "agent_message_chunk",
    ]);
    assertEquals(turn[1].title, "repl_run");
    assertEquals(turn[2].title, "workers.mini.add");
    assertEquals(turn[2].rawInput, { a: 2, b: 3 });
    const mcpMeta = (turn[2]._meta as Msg).loom as Msg;
    assertEquals([mcpMeta.via, mcpMeta.server, mcpMeta.tool], ["mcp", "mini", "add"]);
    assertEquals(
      mcpMeta.parentToolCallId,
      turn[1].toolCallId,
      "labelled with the repl_run it ran inside",
    );
    assertEquals(turn[3].toolCallId, turn[2].toolCallId);
    assertStringIncludes(String((turn[3].rawOutput as Msg).output), "5");
    assertEquals(turn[4].toolCallId, turn[1].toolCallId);
    assertStringIncludes(String((turn[4].rawOutput as Msg).output), "5");
    assertEquals(turn[5].title, "repl_sh");
    assertStringIncludes(String((turn[6].rawOutput as Msg).output), "hi");
    assertEquals((turn[7].content as Msg).text, "done");

    // loom's own ATIF: the same two calls, each with its observation, and per-call metrics from usage.jsonl
    const traj = JSON.parse(await Deno.readTextFile(join(traces, "loom-trajectory.json")));
    assertEquals(traj.schema_version, "ATIF-v1.7");
    const calls = traj.steps.flatMap((s: Msg) => (s.tool_calls as Msg[] | undefined) ?? []);
    assertEquals(calls.map((c: Msg) => c.function_name), [
      "repl_run",
      "repl_run",
      "repl_run",
      "workers.mini.add",
      "repl_sh",
    ]);
    assertEquals(
      ((calls[3] as Msg).extra as Msg).loom_parent_call_id,
      (calls[2] as Msg).tool_call_id,
    );
    const results = traj.steps.flatMap((s: Msg) =>
      ((s.observation as Msg | undefined)?.results as Msg[]) ?? []
    );
    assertEquals(results.length, 5);
    // ...and the opening's step says the harness took it, as a field.
    const first = traj.steps.find((s: Msg) => (s.tool_calls as Msg[] | undefined)?.length) as Msg;
    assertEquals((first.extra as Msg).loom, { from: "loom", about: { kind: "opening" } });
    assertEquals(first.metrics, undefined, "it made no model call");
    assertEquals(traj.final_metrics.total_completion_tokens, 16);
  } finally {
    await w.close().catch(() => {});
    const status = await child.status;
    await reader.catch(() => {});
    await errPump.catch(() => {});
    const err = errText.join("");
    assertEquals(status.code, 0, `loom acp exited ${status.code}: ${err.slice(-2000)}`);
    for (const l of lines) JSON.parse(l);
  }
});

removeScratchAtEnd();
