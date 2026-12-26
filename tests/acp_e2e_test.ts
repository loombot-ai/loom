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
import { type Msg, spawnAcp } from "../loom/acp/client.ts";
import { scratchDir } from "./fixtures/scratch.ts";
// What the test spawns, imported so `tools/test_changed.ts`'s graph connects this file to the code it drives.
import "../loom/acp/mod.ts";

/** A `tool_call_update`'s result, where an ACP client reads it: its one text content block. */
const resultOf = (u: Msg) => String(((u.content as Msg[])[0].content as Msg).text);

const mini = fromFileUrl(import.meta.resolve("./fixtures/mini_mcp_server.ts"));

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
  const acp = spawnAcp({
    cwd: ws,
    args: ["--library", join(dir, "lib")],
    env: childEnv({
      LOOM_ACP_PROVIDER: `scripted:${script}`,
      LOOM_ACP_TRACE_DIR: traces,
      HOME: dir,
    }),
  });
  try {
    const init = await acp.initialize();
    assertEquals(init.protocolVersion, 1);
    const sessionId = await acp.newSession(ws, [
      { name: "mini", command: Deno.execPath(), args: ["run", "-A", mini], env: [] },
    ]);
    assert(sessionId);
    const done = await acp.prompt(sessionId, "add 2 and 3");
    const r = done.result as Msg;
    assertEquals(r.stopReason, "end_turn");
    assertEquals(r.usage, {
      totalTokens: 191,
      inputTokens: 175,
      outputTokens: 16,
      cachedReadTokens: 40,
      cachedWriteTokens: 5,
    });

    const updates = acp.updates();
    // THE OPENING streams first, as the calls it is: every client server started at once, then each one's load
    // report.
    assertEquals(updates.slice(0, 4).map((u) => u.sessionUpdate), [
      "tool_call",
      "tool_call",
      "tool_call_update",
      "tool_call_update",
    ]);
    assertEquals(updates[0].title, "repl_run");
    assertEquals(resultOf(updates[2]), "mini: started");
    assertStringIncludes(resultOf(updates[3]), "workers.mini (mcp): 6 tools");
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
    assertStringIncludes(resultOf(turn[3]), "5");
    assert(!("rawOutput" in turn[3]), "the MCP result is sent once, in content");
    assertEquals(turn[4].toolCallId, turn[1].toolCallId);
    assertStringIncludes(resultOf(turn[4]), "5");
    assertEquals(turn[5].title, "repl_sh");
    assertStringIncludes(resultOf(turn[6]), "hi");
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
    const status = await acp.close();
    assertEquals(status.code, 0, `loom acp exited ${status.code}: ${acp.err().slice(-2000)}`);
    assertEquals(acp.stray, [], "stdout carried a line that is not JSON-RPC");
  }
});
