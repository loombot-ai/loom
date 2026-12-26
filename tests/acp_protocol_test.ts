/**
 * THE ACP WIRE (`loom/acp/protocol.ts`), against a FAKE backend: what `loom acp` answers, in what order,
 * and how a loom transcript becomes `session/update`s. No harness is started here — the end-to-end run
 * through a real `Session` is `acp_e2e_test.ts`.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  AcpServer,
  type Backend,
  fromAcp,
  modelValueOfSpec,
  mountCalls,
  project,
  promptText,
  replay,
  RPC,
  specOfModelValue,
  type Update,
} from "../loom/acp/protocol.ts";
import { harnessMessage, noResult } from "../loom/provenance.ts";

type Msg = Record<string, unknown>;

function rig(over: Partial<Backend> = {}) {
  const sent: Msg[] = [];
  const calls: string[] = [];
  let release: (() => void) | undefined;
  const backend: Backend = {
    newSession: () => Promise.resolve({ sessionId: "s1", model: "bedrock/m1" }),
    setModel: (_id, v) => {
      calls.push(`setModel ${v}`);
      return Promise.resolve();
    },
    prompt: async (_id, text, emit) => {
      calls.push(`prompt ${text}`);
      emit({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hi" } });
      if (text === "wait") await new Promise<void>((r) => (release = r));
      return {
        stopReason: text === "wait" ? "cancelled" : "end_turn",
        usage: { inputTokens: 10, outputTokens: 2, cachedReadTokens: 4, cachedWriteTokens: 1 },
      };
    },
    cancel: () => {
      calls.push("cancel");
      release?.();
    },
    close: () => Promise.resolve(),
    ...over,
  };
  const server = new AcpServer((m) => sent.push(m), backend, { name: "loom", version: "9.9.9" });
  const req = (id: number, method: string, params: unknown = {}) =>
    server.line(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
  return { sent, calls, server, req };
}

Deno.test("initialize advertises protocol 1, http MCP but not SSE, and no auth methods", async () => {
  const { sent, req } = rig();
  await req(1, "initialize", { protocolVersion: 1, clientCapabilities: {} });
  const r = sent[0].result as Msg;
  assertEquals(sent[0].id, 1);
  assertEquals(r.protocolVersion, 1);
  assertEquals((r.agentCapabilities as Msg).mcpCapabilities, { http: true, sse: false });
  assertEquals(r.authMethods, []);
  assertEquals((r.agentInfo as Msg).version, "9.9.9");
});

Deno.test("errors: parse, unknown method, unknown session; a notification is never answered", async () => {
  const { sent, server, req } = rig();
  await server.line("{not json");
  await req(2, "nope/nothing");
  await req(3, "session/prompt", { sessionId: "missing", prompt: [] });
  await server.line(JSON.stringify({ jsonrpc: "2.0", method: "nope/notify" }));
  assertEquals(sent.map((m) => (m.error as Msg)?.code), [
    RPC.PARSE,
    RPC.METHOD_NOT_FOUND,
    RPC.INVALID_PARAMS,
  ]);
  assertEquals(sent.length, 3, "the notification got no answer");
});

Deno.test("session/new offers the model as a config option; setting bedrock/X reaches loom as bedrock:X", async () => {
  const { sent, calls, req } = rig();
  await req(1, "session/new", { cwd: "/w", mcpServers: [] });
  const opt = ((sent[0].result as Msg).configOptions as Msg[])[0];
  assertEquals(opt.category, "model");
  assertEquals(opt.currentValue, "bedrock/m1");
  assertEquals((opt.options as Msg[]).map((o) => o.value), ["bedrock/m1"]);
  await req(2, "session/set_config_option", {
    sessionId: "s1",
    configId: "model",
    value: "bedrock/m2",
  });
  assertEquals(calls, ["setModel bedrock:m2"]);
  assertEquals(((sent[1].result as Msg).configOptions as Msg[])[0].currentValue, "bedrock/m2");
  // Any value is taken, and the START-UP model stays selectable beside it.
  await req(3, "session/set_config_option", {
    sessionId: "s1",
    configId: "model",
    value: "bedrock/m3",
  });
  const after = ((sent[2].result as Msg).configOptions as Msg[])[0];
  assertEquals(after.currentValue, "bedrock/m3");
  assertEquals((after.options as Msg[]).map((o) => o.value), [
    "bedrock/m3",
    "bedrock/m1",
  ]);
});

Deno.test("session/new refuses a relative cwd", async () => {
  const { sent, req } = rig();
  await req(1, "session/new", { cwd: "rel", mcpServers: [] });
  assertEquals((sent[0].error as Msg).code, RPC.INVALID_PARAMS);
});

Deno.test("a prompt streams its updates BEFORE its answer, and the answer carries usage with a total", async () => {
  const { sent, req } = rig();
  await req(1, "session/new", { cwd: "/w" });
  await req(2, "session/prompt", { sessionId: "s1", prompt: [{ type: "text", text: "go" }] });
  const after = sent.slice(1);
  assertEquals(after[0].method, "session/update");
  assertEquals((after[0].params as Msg).sessionId, "s1");
  assertEquals(after[1].id, 2);
  const r = after[1].result as Msg;
  assertEquals(r.stopReason, "end_turn");
  assertEquals(r.usage, {
    totalTokens: 12,
    inputTokens: 10,
    outputTokens: 2,
    cachedReadTokens: 4,
    cachedWriteTokens: 1,
  });
});

Deno.test("session/cancel overtakes the prompt it cancels, which answers cancelled", async () => {
  const { sent, calls, server, req } = rig();
  await req(1, "session/new", { cwd: "/w" });
  const p = req(2, "session/prompt", { sessionId: "s1", prompt: [{ type: "text", text: "wait" }] });
  // a second prompt in the same session while one runs is refused, not queued
  await req(3, "session/prompt", { sessionId: "s1", prompt: [{ type: "text", text: "again" }] });
  assertEquals((sent.find((m) => m.id === 3)!.error as Msg).code, RPC.INVALID_REQUEST);
  await server.line(
    JSON.stringify({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId: "s1" } }),
  );
  await p;
  assertEquals(calls, ["prompt wait", "cancel"]);
  assertEquals((sent.find((m) => m.id === 2)!.result as Msg).stopReason, "cancelled");
});

Deno.test("project: root prose, a call, and its result", () => {
  const u = project([
    { role: "user", content: "task", from: "human" },
    {
      role: "assistant",
      content: "Looking.",
      tool_calls: [{
        id: "c1_0",
        type: "function",
        function: { name: "repl_run", arguments: '{"code":"1"}' },
      }],
    },
    {
      role: "tool",
      tool_call_id: "c1_0",
      content: [{ type: "text", text: "1" }],
      meta: { elapsed_ms: 3 },
    },
    { role: "assistant", content: "done" },
  ]);
  assertEquals(u.map((x) => x.sessionUpdate), [
    "agent_message_chunk",
    "tool_call",
    "tool_call_update",
    "agent_message_chunk",
  ]);
  const call = u[1] as Update;
  assertEquals([call.toolCallId, call.title, call.kind, call.status], [
    "c1_0",
    "repl_run",
    "other",
    "in_progress",
  ]);
  assertEquals(call.rawInput, { code: "1" });
  const res = u[2] as Update;
  assertEquals(res.status, "completed");
  assertEquals(res.content, [{ type: "content", content: { type: "text", text: "1" } }]);
  assert(!("_meta" in call), "a root call carries no agent label");
});

Deno.test("project: a 32 KiB result is sent ONCE, in one JSON-RPC line a 64 KiB line reader takes", () => {
  // A page snapshot: quotes and newlines, each escaped on the wire. 32 KiB of it, sent twice, is a line over 64 KiB
  // (asyncio's default `StreamReader` limit, which a common ACP client reads each message with).
  const row = '- link "Home" [ref=e12]:\n';
  const text = row.repeat(Math.ceil(32 * 1024 / row.length)).slice(0, 32 * 1024);
  const [, res] = project([
    {
      role: "assistant",
      content: "",
      tool_calls: [{
        id: "c1_0",
        type: "function",
        function: { name: "repl_run", arguments: "{}" },
      }],
    },
    { role: "tool", tool_call_id: "c1_0", content: text, meta: { elapsed_ms: 3 } },
  ]);
  const line = JSON.stringify({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: "s1", update: res },
  });
  assert(new TextEncoder().encode(line).length < 64 * 1024, `${line.length} chars`);
  assertEquals(res.content, [{ type: "content", content: { type: "text", text } }]);
  assert(!("rawOutput" in res), "no second copy");
});

Deno.test("project: a repl call that THREW shows its error, not an empty result", () => {
  const u = project([
    {
      role: "assistant",
      content: "",
      tool_calls: [{
        id: "c1_0",
        type: "function",
        function: { name: "repl_run", arguments: "{}" },
      }],
    },
    {
      role: "tool",
      tool_call_id: "c1_0",
      content: [],
      meta: { error: "Error: boom", message: "error (see the message with it)" },
    },
  ]);
  const res = u[1] as Update;
  assertEquals(res.status, "failed");
  assertEquals(res.content, [{ type: "content", content: { type: "text", text: "Error: boom" } }]);
});

Deno.test("project: a result the harness supplied for a call that never got one is a FAILED call", () => {
  const call = (id: string) => ({
    role: "assistant",
    from: "agent",
    content: "",
    tool_calls: [{ id, type: "function", function: { name: "repl_run", arguments: "{}" } }],
  });
  const u = replay([
    call("lost"),
    noResult("lost", "repl_run"),
    call("kept"),
    // A tool message the harness did not write is a real result, whatever its words.
    { role: "tool", from: "tool", tool_call_id: "kept", content: noResult("").content },
  ]);
  const statuses = u.filter((x) => x.sessionUpdate === "tool_call_update").map((
    x,
  ) => [x.toolCallId, x.status]);
  // MUTANT: drop the `callResult` test from `project`'s `failed` — the first is "completed".
  assertEquals(statuses, [["lost", "failed"], ["kept", "completed"]]);
});

Deno.test("replay: the harness's own words are not replayed as the person's, nor its turn as the reply", () => {
  const u = replay([
    { role: "user", from: "human", content: "hello" },
    { ...harnessMessage({ kind: "front-end" }, "user", "[loom] resumed in the terminal"), at: 1 },
    { ...harnessMessage({ kind: "opening" }, "assistant", "set up"), at: 1 },
    { role: "assistant", from: "agent", content: "hi" },
  ]);
  assertEquals(u, [
    { sessionUpdate: "user_message_chunk", content: { type: "text", text: "hello" } },
    { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hi" } },
  ]);
});

Deno.test("project: a sub-agent's calls are labelled with _meta.loom, prefixed ids, and no prose", () => {
  const u = project([
    {
      role: "assistant",
      content: "thinking aloud",
      tool_calls: [{ id: "c1_0", function: { name: "repl_sh", arguments: '{"cmd":"ls"}' } }],
    },
    { role: "tool", tool_call_id: "c1_0", content: "a\nb" },
  ], { id: "w-2", name: "helper", parentId: "w-1", parentToolCallId: "c3_0" });
  assertEquals(u.map((x) => x.sessionUpdate), ["tool_call", "tool_call_update"]);
  assertEquals(u[0].toolCallId, "w-2/c1_0");
  assertEquals(u[1].toolCallId, "w-2/c1_0");
  assertEquals(u[0].title, "helper: repl_sh");
  assertEquals((u[0]._meta as Msg).loom, {
    agent: "helper",
    agentId: "w-2",
    parentAgentId: "w-1",
    parentToolCallId: "c3_0",
  });
});

Deno.test("fromAcp: the startWorker.mcp call an agent would write, the spec with the env and headers it cannot, or why not", () => {
  assertEquals(
    fromAcp({ name: " a ", command: "srv", args: ["-x"], env: [{ name: "K", value: "v" }] }),
    {
      name: "a",
      spec: { command: "srv", args: ["-x"], env: { K: "v" } },
      call: 'startWorker.mcp("a", "srv", ["-x"])',
    },
  );
  assertEquals(
    fromAcp({
      type: "http",
      name: "b",
      url: "http://h/mcp",
      headers: [{ name: "Authorization", value: "x" }],
    }),
    {
      name: "b",
      spec: { url: "http://h/mcp", headers: { Authorization: "x" } },
      call: 'startWorker.mcp("b", "http://h/mcp")',
    },
  );
  // WHAT toLoomSpec REFUSED, refused again, with a sentence: never sent as startWorker.mcp("", "").
  const sse = fromAcp({ type: "sse", name: "c", url: "http://h/sse" });
  assertEquals(
    Object.keys(sse).sort(),
    ["name", "refused"],
    "a refusal, never a call: " + JSON.stringify(sse),
  );
  assertEquals(sse.name, "c");
  assertStringIncludes(
    (sse as { refused: string }).refused,
    "SSE",
    "and it names the transport it refused",
  );
  assertEquals(fromAcp({ name: "  ", command: "srv" }), {
    name: "(unnamed)",
    refused: "an MCP server needs a name",
  });
  assertEquals(fromAcp({ type: "http", name: "d" }), {
    name: "d",
    refused: "an http server needs a url",
  });
  assertEquals(fromAcp({ name: "e" }), { name: "e", refused: "a stdio server needs a command" });
});

Deno.test("mountCalls: one call starts every server at once and answers a short list; then one call per report", () => {
  const calls = mountCalls([
    fromAcp({ name: "a", command: "srv" }),
    fromAcp({ type: "sse", name: "s", url: "http://h/sse" }),
  ]);
  assertEquals(calls.length, 2, "the start, then one report for the one started");
  assert(
    calls[0].includes('startWorker.mcp("a", "srv")') && calls[0].includes("Promise.allSettled"),
  );
  assert(
    calls[0].includes(
      '"s: not started — the SSE transport is not spoken by loom (Streamable HTTP is)"',
    ),
  );
  assert(!calls[0].includes('startWorker.mcp("s"'));
  // In the CLIENT's order: "a" before "s".
  assert(calls[0].indexOf('"a: "') < calls[0].indexOf('"s: not started'));
  // A server that failed to start answers its report call with its reason as a VALUE: a throw would add a
  // `[loom] repl:` message with this run's paths in its stack, after the first message.
  assertEquals(
    calls[1],
    "const o = __loomOpening[0];\ndelete globalThis.__loomOpening;\nreturn o.report ?? o.said;",
    "the LAST report call deletes the opening's one global",
  );
  // "not started — " is written ONCE in the code, whichever way a server did not start.
  assertEquals(
    calls[0].split("not started — ").length - 1,
    2,
    "the SSE refusal, and the one template",
  );
  assertEquals(mountCalls([]), []);
  // Nothing started: no state at all, just the list.
  const none = mountCalls([fromAcp({ type: "sse", name: "s", url: "http://h/sse" })]);
  assertEquals(none.length, 1);
  assert(!none[0].includes("__loomOpening"), none[0]);
});

Deno.test("model values: provider/model <-> provider:model, an entry name unchanged", () => {
  assertEquals(
    specOfModelValue("bedrock/us.anthropic.claude-sonnet-5-5"),
    "bedrock:us.anthropic.claude-sonnet-5-5",
  );
  assertEquals(specOfModelValue("work"), "work");
  assertEquals(specOfModelValue("bedrock:x"), "bedrock:x");
  assertEquals(specOfModelValue("someone/else"), "someone/else");
  assertEquals(
    modelValueOfSpec("bedrock:us.anthropic.claude-sonnet-5-5"),
    "bedrock/us.anthropic.claude-sonnet-5-5",
  );
});

Deno.test("promptText: text blocks verbatim, a resource link by its uri", () => {
  assertEquals(
    promptText([
      { type: "text", text: "a" },
      { type: "resource_link", name: "f", uri: "file:///f" },
      {
        type: "image",
      },
    ]),
    "a\n\n[f](file:///f)",
  );
});

Deno.test("session/load: advertised only when the backend can, its replay streamed BEFORE its answer", async () => {
  const none = rig();
  await none.req(1, "initialize", { protocolVersion: 1, clientCapabilities: {} });
  assertEquals(((none.sent[0].result as Msg).agentCapabilities as Msg).loadSession, false);
  await none.req(2, "session/load", { sessionId: "x", cwd: "/w", mcpServers: [] });
  assertEquals((none.sent[1].error as Msg).code, RPC.METHOD_NOT_FOUND);

  const { sent, req } = rig({
    loadSession: (p) =>
      Promise.resolve({
        model: "bedrock/m1",
        history: replay([
          { role: "user", content: "hi", from: "human" },
          { role: "user", content: "[loom] a notice", from: "loom", about: { kind: "save" } },
          { role: "assistant", content: "hello " + p.sessionId, from: "agent" },
        ]),
      }),
  });
  await req(1, "initialize", { protocolVersion: 1, clientCapabilities: {} });
  assertEquals(((sent[0].result as Msg).agentCapabilities as Msg).loadSession, true);
  await req(2, "session/load", { sessionId: "old", cwd: "/w", mcpServers: [] });
  // two updates (the notice is not replayed), then the answer
  assertEquals(sent.slice(1).map((m) => m.method ?? m.id), ["session/update", "session/update", 2]);
  assertEquals((sent[1].params as Msg).update, {
    sessionUpdate: "user_message_chunk",
    content: { type: "text", text: "hi" },
  });
  assertEquals(((sent[2].params as Msg).update as Msg).sessionUpdate, "agent_message_chunk");
  assertEquals((sent[2].params as Msg).sessionId, "old");
  assert(((sent[3].result as Msg).configOptions as unknown[]).length === 1);
  // the loaded id is a session now; loading it twice is refused
  await req(3, "session/load", { sessionId: "old", cwd: "/w", mcpServers: [] });
  assertEquals((sent[4].error as Msg).code, RPC.INVALID_REQUEST);
  await req(4, "session/load", { sessionId: "rel", cwd: "w", mcpServers: [] });
  assertEquals((sent[5].error as Msg).code, RPC.INVALID_PARAMS);
});
