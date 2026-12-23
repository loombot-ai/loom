/**
 * `session/load` OVER `loom acp`: a real `loom acp` subprocess, a scripted model whose
 * `{"sent": true}` step answers with the messages it was SENT, so what the model read is asserted rather than
 * inferred from the file. What is pinned:
 *
 *   - `initialize` advertises `loadSession: true`;
 *   - `session/load` of a conversation in loom's own store (`<cwd>/.loom/sessions/<id>/`, the folder
 *     `--resume <id>` names) REPLAYS it as `session/update`s before it answers — the person's lines as
 *     `user_message_chunk`, the agent's as `agent_message_chunk`, each call as `tool_call` + `tool_call_update`;
 *   - the next prompt is answered with that history in the model's context, once, and the request once;
 *   - the request's `mcpServers` are mounted for a loaded session as for a new one;
 *   - an unknown id (and one that is not a plain folder name) is refused with a JSON-RPC error.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { childEnv } from "./spawned.ts";
import { type Msg, spawnAcp } from "../loom/acp/client.ts";
import { writeSession } from "../loom/sessions.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
import type { ChatMessage } from "../loom/providers/types.ts";
import { NO_RESULT } from "../loom/providers/rejection.ts";

const mini = fromFileUrl(import.meta.resolve("./fixtures/mini_mcp_server.ts"));

const HISTORY: ChatMessage[] = [
  { role: "user", content: "remember the word PLUM", from: "human" },
  {
    role: "assistant",
    content: "Noting it.",
    tool_calls: [{
      id: "k1",
      type: "function",
      function: { name: "repl_run", arguments: JSON.stringify({ code: "return 'PLUM'" }) },
    }],
    from: "agent",
  },
  { role: "tool", name: "repl_run", tool_call_id: "k1", content: "PLUM-RESULT", from: "tool" },
  { role: "assistant", content: "Remembered.", from: "agent" },
];

/** A `loom acp` on a scripted model; `flags` go after `loom acp`. */
async function rig(steps: unknown[], flags: string[] = []) {
  const dir = await scratchDir("acp-load-");
  const ws = join(dir, "ws");
  await Deno.mkdir(ws, { recursive: true });
  const script = join(dir, "script.json");
  await Deno.writeTextFile(script, JSON.stringify(steps));
  const acp = spawnAcp({
    cwd: ws,
    args: ["--library", join(dir, "lib"), ...flags],
    env: childEnv({
      LOOM_ACP_PROVIDER: `scripted:${script}`,
      HOME: dir,
    }),
  });
  return { dir, ws, acp };
}

/** What the `{"sent": true}` step answered: the text of every message the model was sent, in order. */
function sentTexts(answer: string): string[] {
  return (JSON.parse(answer) as { role: string; text: string }[]).map((m) => m.text);
}

const count = (texts: string[], needle: string) => texts.join("\n").split(needle).length - 1;

Deno.test("session/load replays a stored conversation, mounts the client's servers, and answers with it in context", async () => {
  const { ws, acp } = await rig([
    { tool: "repl_run", args: { code: "return await workers.mini.add({ a: 2, b: 3 });" } },
    { sent: true },
  ]);
  const file = join(ws, ".loom", "sessions", "20261220T000000-old1", "conversation.jsonl");
  writeSession(file, HISTORY);
  try {
    const init = await acp.initialize();
    assertEquals((init.agentCapabilities as Msg).loadSession, true);
    const before = acp.got.length;
    const loaded = await acp.call("session/load", {
      sessionId: "20261220T000000-old1",
      cwd: ws,
      mcpServers: [{ name: "mini", command: Deno.execPath(), args: ["run", "-A", mini], env: [] }],
    });
    assert(
      loaded.result,
      `session/load failed: ${JSON.stringify(loaded.error)}\n${acp.err().slice(-2000)}`,
    );
    // THE REPLAY, all of it before the answer (the spec: stream the history, then respond)
    const answeredAt = acp.got.indexOf(loaded);
    const replay = acp.got.slice(before, answeredAt).filter((m) => m.method === "session/update")
      .map((m) => (m.params as Msg).update as Msg);
    assertEquals(replay.map((u) => u.sessionUpdate), [
      "user_message_chunk",
      "agent_message_chunk",
      "tool_call",
      "tool_call_update",
      "agent_message_chunk",
    ]);
    assertEquals((replay[0].content as Msg).text, "remember the word PLUM");
    assertEquals(replay[2].title, "repl_run");
    assertEquals(replay[3].toolCallId, replay[2].toolCallId);
    assertEquals((replay[4].content as Msg).text, "Remembered.");
    for (const m of acp.got.slice(before, answeredAt)) {
      if (m.method === "session/update") {
        assertEquals((m.params as Msg).sessionId, "20261220T000000-old1");
      }
    }

    const from = acp.got.length;
    const done = await acp.prompt("20261220T000000-old1", "which word?");
    assertEquals((done.result as Msg)?.stopReason, "end_turn", JSON.stringify(done.error));
    const updates = acp.updates("20261220T000000-old1", from);
    // mounted on LOAD, in the opening, as `session/new` mounts: its summary first, then the model's call answered
    const results = updates.filter((u) => u.sessionUpdate === "tool_call_update").map((u) =>
      String((u.rawOutput as Msg | undefined)?.output)
    );
    assertEquals(results[0], "mini: started");
    assertStringIncludes(results.at(-1)!, "5");
    const texts = sentTexts(
      updates.filter((u) => u.sessionUpdate === "agent_message_chunk").map((u) =>
        String((u.content as Msg).text)
      ).at(-1)!,
    );
    // the stored history reached the model ONCE, and the new request once
    assertEquals(count(texts, "remember the word PLUM"), 1, JSON.stringify(texts));
    assertEquals(count(texts, "PLUM-RESULT"), 1);
    assertEquals(count(texts, "Remembered."), 1);
    assertEquals(count(texts, "which word?"), 1);
    assert(
      texts.indexOf("Remembered.") < texts.findIndex((t) => t.includes("which word?")),
      "history before the request",
    );
  } finally {
    const status = await acp.close();
    assertEquals(status.code, 0, acp.err().slice(-2000));
    assertEquals(acp.stray, []);
  }
  // the loaded conversation is the one that goes on: the same file, history then the new turn
  const stored = (await Deno.readTextFile(file)).trim().split("\n").map((l) => JSON.parse(l));
  assertEquals(stored[0].content, "remember the word PLUM");
  assert(stored.some((m) => String(JSON.stringify(m.content)).includes("which word?")));
});

Deno.test("session/load of an id session/new handed out, in a NEW process, with NO trace dir", async () => {
  // The id names the conversation's folder in loom's own store, so what one process started a later one loads.
  const dir = await scratchDir("acp-load-");
  const ws = join(dir, "ws");
  await Deno.mkdir(ws, { recursive: true });
  const script = join(dir, "script.json");
  await Deno.writeTextFile(script, JSON.stringify([{ final: "first: PEAR" }]));
  const env = childEnv({ LOOM_ACP_PROVIDER: `scripted:${script}`, HOME: dir });
  const args = ["--library", join(dir, "lib")];
  const first = spawnAcp({ cwd: ws, args, env });
  let id = "";
  try {
    id = await first.open(ws);
    assertEquals(((await first.prompt(id, "remember PEAR")).result as Msg)?.stopReason, "end_turn");
  } finally {
    assertEquals((await first.close()).code, 0, first.err().slice(-2000));
  }
  // The second process: its own script, whose one step answers with what the model was sent.
  const script2 = join(dir, "script2.json");
  await Deno.writeTextFile(script2, JSON.stringify([{ sent: true }]));
  const second = spawnAcp({
    cwd: ws,
    args,
    env: { ...env, LOOM_ACP_PROVIDER: `scripted:${script2}` },
  });
  try {
    await second.initialize();
    const loaded = await second.call("session/load", { sessionId: id, cwd: ws, mcpServers: [] });
    assertEquals(loaded.error, undefined, "loadable by its own id: " + JSON.stringify(loaded));
    const replayed = second.got.length; // `from` indexes everything received
    assertStringIncludes(second.answer(id), "first: PEAR", "the stored history was replayed");
    await second.prompt(id, "what was it?");
    assertEquals(
      count(sentTexts(second.answer(id, replayed)), "remember PEAR"),
      1,
      "the history is in context, once",
    );
  } finally {
    assertEquals((await second.close()).code, 0, second.err().slice(-2000));
  }
});

Deno.test("session/load, then a model chosen for the loaded session, then a prompt: it answers on THAT model", async () => {
  const { dir, ws, acp } = await rig([{ final: "from the default model" }]);
  const other = join(dir, "other.json");
  await Deno.writeTextFile(other, JSON.stringify([{ final: "from the chosen model" }]));
  writeSession(join(ws, ".loom", "sessions", "old2", "conversation.jsonl"), HISTORY);
  try {
    await acp.initialize();
    const loaded = await acp.call("session/load", { sessionId: "old2", cwd: ws, mcpServers: [] });
    assertEquals(loaded.error, undefined, JSON.stringify(loaded));
    const set = await acp.call("session/set_config_option", {
      sessionId: "old2",
      configId: "model",
      value: `scripted:${other}`,
    });
    assertEquals(set.error, undefined, JSON.stringify(set));
    const from = acp.got.length;
    const done = await acp.prompt("old2", "go on");
    assertEquals((done.result as Msg)?.stopReason, "end_turn", JSON.stringify(done.error));
    assertStringIncludes(acp.answer("old2", from), "from the chosen model");
  } finally {
    assertEquals((await acp.close()).code, 0, acp.err().slice(-2000));
  }
});

const MINI = [{ name: "mini", command: Deno.execPath(), args: ["run", "-A", mini], env: [] }];
const READ = "name: unattended-task";

Deno.test("load + opening: a TASK session whose history has no opening gets one - the mounts, then the entry's read", async () => {
  const { ws, acp } = await rig([{ sent: true }], ["--task-ttl", "600"]);
  writeSession(join(ws, ".loom", "sessions", "old3", "conversation.jsonl"), HISTORY);
  try {
    await acp.initialize();
    const loaded = await acp.call("session/load", { sessionId: "old3", cwd: ws, mcpServers: MINI });
    assertEquals(loaded.error, undefined, JSON.stringify(loaded));
    const replayed = acp.updates("old3").filter((u) => u.sessionUpdate === "tool_call").length;
    assertEquals(replayed, 1, "the replay holds the history's one call, not the opening's");
    const from = acp.got.length;
    await acp.prompt("old3", "go on");
    // THE OPENING streams in the PROMPT's turn, after the replay: the mount start, its report, the read.
    const opened = acp.updates("old3", from).filter((u) => u.sessionUpdate === "tool_call").length;
    assertEquals(opened, 3, "the opening's three calls, streamed in the prompt");
    const texts = sentTexts(acp.answer("old3", from));
    assertEquals(count(texts, "mini: started"), 1, "the mounts, reported");
    assertEquals(count(texts, READ), 1, "the entry read once");
    assert(
      texts.indexOf("Remembered.") < texts.findIndex((x) => x.includes(READ)),
      "after the history",
    );
  } finally {
    assertEquals((await acp.close()).code, 0, acp.err().slice(-2000));
  }
});

Deno.test("load + opening: a history that HAS an opening gets the mounts again (a new process) and no second read", async () => {
  const dir = await scratchDir("acp-load-");
  const ws = join(dir, "ws");
  await Deno.mkdir(ws, { recursive: true });
  const env = (steps: unknown[]) => {
    const script = join(dir, `script-${crypto.randomUUID()}.json`);
    Deno.writeTextFileSync(script, JSON.stringify(steps));
    return childEnv({ LOOM_ACP_PROVIDER: `scripted:${script}`, HOME: dir });
  };
  const args = ["--library", join(dir, "lib"), "--task-ttl", "600"];
  const first = spawnAcp({ cwd: ws, args, env: env([{ final: "first answer" }]) });
  let id = "";
  try {
    id = await first.open(ws, MINI);
    assertEquals(((await first.prompt(id, "start")).result as Msg)?.stopReason, "end_turn");
  } finally {
    assertEquals((await first.close()).code, 0, first.err().slice(-2000));
  }
  const second = spawnAcp({ cwd: ws, args, env: env([{ sent: true }]) });
  try {
    await second.initialize();
    const loaded = await second.call("session/load", { sessionId: id, cwd: ws, mcpServers: MINI });
    assertEquals(loaded.error, undefined, JSON.stringify(loaded));
    const from = second.got.length;
    await second.prompt(id, "go on");
    const texts = sentTexts(second.answer(id, from));
    assertEquals(count(texts, "mini: started"), 2, "mounted, and reported, in each process");
    assertEquals(count(texts, READ), 1, "the entry read in the first process only");
  } finally {
    assertEquals((await second.close()).code, 0, second.err().slice(-2000));
  }
});

Deno.test("load + opening: a session opened WITHOUT a time limit, loaded as a TASK, reads the entry then", async () => {
  // Its history has an opening (the mounts), but not the read: once per conversation is about the READ.
  const dir = await scratchDir("acp-load-");
  const ws = join(dir, "ws");
  await Deno.mkdir(ws, { recursive: true });
  const env = (steps: unknown[]) => {
    const script = join(dir, `script-${crypto.randomUUID()}.json`);
    Deno.writeTextFileSync(script, JSON.stringify(steps));
    return childEnv({ LOOM_ACP_PROVIDER: `scripted:${script}`, HOME: dir });
  };
  const lib = ["--library", join(dir, "lib")];
  const first = spawnAcp({ cwd: ws, args: lib, env: env([{ final: "first answer" }]) });
  let id = "";
  try {
    id = await first.open(ws, MINI);
    assertEquals(((await first.prompt(id, "start")).result as Msg)?.stopReason, "end_turn");
  } finally {
    assertEquals((await first.close()).code, 0, first.err().slice(-2000));
  }
  const second = spawnAcp({
    cwd: ws,
    args: [...lib, "--task-ttl", "600"],
    env: env([{ sent: true }]),
  });
  try {
    await second.initialize();
    const loaded = await second.call("session/load", { sessionId: id, cwd: ws, mcpServers: MINI });
    assertEquals(loaded.error, undefined, JSON.stringify(loaded));
    const from = second.got.length;
    await second.prompt(id, "go on");
    assertEquals(
      count(sentTexts(second.answer(id, from)), READ),
      1,
      "read now, as the task it has become",
    );
  } finally {
    assertEquals((await second.close()).code, 0, second.err().slice(-2000));
  }
});

/** A stored conversation whose task-entry read was made, answered by `reply` (none: the crash came first). */
function withRead(reply?: string): ChatMessage[] {
  // The opening's own bytes, written out (not imported) so this file runs against a tree that predates the export.
  const code = 'return await read(loom.libraries[0] + "/unattended-task/README.md");';
  return [
    ...HISTORY,
    {
      role: "assistant",
      content: "",
      tool_calls: [{
        id: "loom_opening_1",
        type: "function",
        function: { name: "repl_run", arguments: JSON.stringify({ code }) },
      }],
      from: "loom",
      about: { kind: "opening" },
    },
    ...(reply === undefined ? [] : [{
      role: "tool",
      name: "repl_run",
      tool_call_id: "loom_opening_1",
      content: reply,
      from: "tool",
    }]),
  ];
}

Deno.test("load + opening: a read with no REAL result (a crash cut it off, or trim's NO_RESULT) is made again; one with a result is not", async () => {
  const { ws, acp } = await rig([{ sent: true }, { sent: true }, { sent: true }], [
    "--task-ttl",
    "600",
  ]);
  const store = (id: string, h: ChatMessage[]) =>
    writeSession(join(ws, ".loom", "sessions", id, "conversation.jsonl"), h);
  store("cut", withRead());
  store("nores", withRead(NO_RESULT));
  store("real", withRead("THE-ENTRY-TEXT"));
  try {
    await acp.initialize();
    const reads: Record<string, number> = {};
    for (const id of ["cut", "nores", "real"]) {
      const loaded = await acp.call("session/load", { sessionId: id, cwd: ws, mcpServers: [] });
      assertEquals(loaded.error, undefined, JSON.stringify(loaded));
      // THE REPLAY'S RULE: the opening's call is history, so it is replayed beside the conversation's own (k1).
      const replayed = acp.updates(id).filter((u) => u.sessionUpdate === "tool_call").length;
      assertEquals(replayed, 2, `${id}: k1 and the opening's read, replayed`);
      const from = acp.got.length;
      await acp.prompt(id, "go on");
      reads[id] = count(sentTexts(acp.answer(id, from)), READ);
    }
    assertEquals(reads, { cut: 1, nores: 1, real: 0 });
  } finally {
    assertEquals((await acp.close()).code, 0, acp.err().slice(-2000));
  }
});

Deno.test("session/load refuses an unknown id, and an id that is not a folder name", async () => {
  const { ws, acp } = await rig([]);
  try {
    await acp.initialize();
    const none = await acp.call("session/load", {
      sessionId: "no-such-session",
      cwd: ws,
      mcpServers: [],
    });
    assertEquals((none.error as Msg)?.code, -32002, JSON.stringify(none));
    assertStringIncludes(String((none.error as Msg).message), "no-such-session");
    const escape = await acp.call("session/load", { sessionId: "../ws", cwd: ws, mcpServers: [] });
    assertEquals((escape.error as Msg)?.code, -32602, JSON.stringify(escape));
    // nothing was opened: the id is still unknown to session/prompt
    const p = await acp.prompt("no-such-session", "hi");
    assertEquals((p.error as Msg)?.code, -32602);
  } finally {
    const status = await acp.close();
    assertEquals(status.code, 0, acp.err().slice(-2000));
    assertEquals(acp.stray, []);
  }
});

Deno.test("session/load refuses an open session (-32600) and a relative cwd (-32602); a file that will not load is -32603", async () => {
  const { ws, acp } = await rig([]);
  const corrupt = join(ws, ".loom", "sessions", "corrupt", "conversation.jsonl");
  await Deno.mkdir(join(corrupt, ".."), { recursive: true });
  await Deno.writeTextFile(corrupt, JSON.stringify(HISTORY[0]) + "\n{not json\n");
  try {
    const open = await acp.open(ws);
    const again = await acp.call("session/load", { sessionId: open, cwd: ws, mcpServers: [] });
    assertEquals((again.error as Msg)?.code, -32600, JSON.stringify(again));
    const rel = await acp.call("session/load", { sessionId: "corrupt", cwd: "ws", mcpServers: [] });
    assertEquals((rel.error as Msg)?.code, -32602, JSON.stringify(rel));
    // The id and cwd are good and the file is there; that it does not parse is not the client's params.
    const bad = await acp.call("session/load", { sessionId: "corrupt", cwd: ws, mcpServers: [] });
    assertEquals((bad.error as Msg)?.code, -32603, JSON.stringify(bad));
    assertStringIncludes(String((bad.error as Msg).message), "session/load: ");
  } finally {
    assertEquals((await acp.close()).code, 0, acp.err().slice(-2000));
    assertEquals(acp.stray, []);
  }
});

removeScratchAtEnd();
