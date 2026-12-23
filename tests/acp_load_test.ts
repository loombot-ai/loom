/**
 * `session/load` OVER `loom acp` (and seeding through it): a real `loom acp` subprocess, a scripted model whose
 * `{"sent": true}` step answers with the messages it was SENT, so what the model read is asserted rather than
 * inferred from the file. What is pinned:
 *
 *   - `initialize` advertises `loadSession: true`;
 *   - `session/load` of a conversation in loom's own store (`<cwd>/.loom/sessions/<id>/`, the folder
 *     `--resume <id>` names) REPLAYS it as `session/update`s before it answers — the person's lines as
 *     `user_message_chunk`, the agent's as `agent_message_chunk`, each call as `tool_call` + `tool_call_update`;
 *   - the next prompt is answered with that history in the model's context, once, and the request once;
 *   - the request's `mcpServers` are mounted for a loaded session as for a new one;
 *   - an unknown id (and one that is not a plain folder name) is refused with a JSON-RPC error;
 *   - seeding (`promptSeeded` in `loom/acp/client.ts`): a `.jsonl` written as a NEW session under
 *     LOOM_ACP_TRACE_DIR, loaded, and its last line sent as the prompt — seed and request reach the model once.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { childEnv } from "./spawned.ts";
import { type Msg, spawnAcp } from "../loom/acp/client.ts";
import { writeSession } from "../loom/sessions.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
import type { ChatMessage } from "../loom/providers/types.ts";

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

/** A `loom acp` on a scripted model; `traces` sets LOOM_ACP_TRACE_DIR. */
async function rig(steps: unknown[], traces = false) {
  const dir = await scratchDir("acp-load-");
  const ws = join(dir, "ws");
  await Deno.mkdir(ws, { recursive: true });
  const script = join(dir, "script.json");
  await Deno.writeTextFile(script, JSON.stringify(steps));
  const acp = spawnAcp({
    cwd: ws,
    args: ["--library", join(dir, "lib")],
    env: childEnv({
      LOOM_ACP_PROVIDER: `scripted:${script}`,
      HOME: dir,
      ...(traces ? { LOOM_ACP_TRACE_DIR: join(dir, "logs") } : {}),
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
    // the mounted server answered the repl call: mounted on LOAD, as `session/new` mounts
    const call = updates.find((u) => u.sessionUpdate === "tool_call_update");
    assertStringIncludes(String((call?.rawOutput as Msg | undefined)?.output), "5");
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

Deno.test("promptSeeded: a .jsonl seed becomes a NEW stored session, is loaded, and seed + request reach the model once", async () => {
  const { dir, acp } = await rig([{ sent: true }], true);
  const seedFile = join(dir, "seed.jsonl");
  await Deno.writeTextFile(
    seedFile,
    [...HISTORY, { role: "user", content: "now say the word", from: "human" }]
      .map((m) => JSON.stringify(m)).join("\n") + "\n",
  );
  try {
    await acp.initialize();
    const { sessionId, done } = await acp.promptSeeded(seedFile);
    assertEquals((done.result as Msg)?.stopReason, "end_turn", JSON.stringify(done.error));
    const all = acp.updates(sessionId);
    // the seed was replayed to the client (once), the request was not part of it
    assertEquals(
      all.filter((u) => u.sessionUpdate === "user_message_chunk").length,
      1,
      JSON.stringify(all),
    );
    const texts = sentTexts(String((all.at(-1)!.content as Msg).text));
    assertEquals(count(texts, "remember the word PLUM"), 1, JSON.stringify(texts));
    assertEquals(count(texts, "PLUM-RESULT"), 1);
    assertEquals(count(texts, "now say the word"), 1);
    // written as a NEW session where this process keeps them (LOOM_ACP_TRACE_DIR/<id>/)
    const stored = (await Deno.readTextFile(join(dir, "logs", sessionId, "conversation.jsonl")))
      .trim()
      .split("\n").map((l) => JSON.parse(l) as ChatMessage);
    assertEquals(stored[0].content, "remember the word PLUM");
    // the request once in what the PERSON said (the scripted reply quotes it back, so it is not counted)
    const said = stored.filter((m) => m.role === "user").map((m) => JSON.stringify(m.content));
    assertEquals(count(said, "now say the word"), 1, JSON.stringify(said));
  } finally {
    const status = await acp.close();
    assertEquals(status.code, 0, acp.err().slice(-2000));
    assertEquals(acp.stray, []);
  }
});

removeScratchAtEnd();
