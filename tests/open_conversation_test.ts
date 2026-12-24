/**
 * `openConversation` (`loom/sessions.ts`): the one way into a conversation, and the state it says once —
 * `fresh`, `resumed` or `trimmed` with the calls the harness answered. `Session.open` records that state in
 * `run.json`, and the trajectory reports it.
 */
import { assertEquals, assertStrictEquals } from "@std/assert";
import { join } from "@std/path";
import { openConversation, writeSession } from "../loom/sessions.ts";
import { Session } from "../loom/session.ts";
import { buildLoomTrajectory } from "../loom/acp/atif.ts";
import { callResult } from "../loom/provenance.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import type { ChatMessage } from "../loom/providers/types.ts";
import { oneTask } from "./fixtures/one_task.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const call = (id: string): ChatMessage => ({
  role: "assistant",
  from: "agent",
  content: "",
  tool_calls: [{ id, type: "function", function: { name: "repl_run", arguments: "{}" } }],
});
const COMPLETE: ChatMessage[] = [
  { role: "user", from: "human", content: "go" },
  call("k1"),
  { role: "tool", from: "tool", name: "repl_run", tool_call_id: "k1", content: "1" },
  { role: "assistant", from: "agent", content: "done" },
];

Deno.test("openConversation: fresh without a file, a missing file or an empty one", async () => {
  const dir = await scratchDir("loom-open-fresh-");
  const empty = join(dir, "empty.jsonl");
  await Deno.writeTextFile(empty, "");
  for (const file of [undefined, join(dir, "missing.jsonl"), empty]) {
    assertEquals(
      openConversation(file),
      { history: [], state: "fresh", trimmedCalls: [] },
      String(file),
    );
  }
});

Deno.test("openConversation: a complete file is resumed as it is; open calls are trimmed and named", async () => {
  const dir = await scratchDir("loom-open-states-");
  const whole = join(dir, "whole.jsonl");
  writeSession(whole, COMPLETE);
  const resumed = openConversation(whole);
  assertEquals([resumed.state, resumed.trimmedCalls], ["resumed", []]);
  assertEquals(resumed.history, COMPLETE);
  const cut = join(dir, "cut.jsonl");
  writeSession(cut, [...COMPLETE, call("k2"), call("k3")]);
  const trimmed = openConversation(cut);
  assertEquals([trimmed.state, trimmed.trimmedCalls], ["trimmed", ["k2", "k3"]]);
  assertEquals(
    trimmed.history.length,
    COMPLETE.length + 4,
    "each open call is answered, nothing is cut",
  );
  assertStrictEquals(callResult(trimmed.history, "k3"), "no-result");
});

Deno.test("openConversation: a stored notice whose about.kind loom does not know opens, and reaches the trajectory", async () => {
  // `about.kind` is not a closed set on disk (`provenance.ts` `About`): `isAuthored` asks only that `about` is there.
  const dir = await scratchDir("loom-open-unknown-kind-");
  const script = join(dir, "script.json");
  await Deno.writeTextFile(script, JSON.stringify([{ final: "ok" }]));
  const notice = {
    role: "user",
    from: "loom",
    about: { kind: "not-a-kind" },
    content: "[loom] a notice from some other loom",
  } as unknown as ChatMessage;
  const file = join(dir, ".loom", "sessions", "one", "conversation.jsonl");
  writeSession(file, [...COMPLETE, notice]);
  const opened = openConversation(file);
  assertEquals([opened.state, opened.history], ["resumed", [...COMPLETE, notice]]);
  const session = await Session.open({
    maxContext: DEFAULT_MAX_CONTEXT,
    workdir: dir,
    provider: "scripted:" + script,
    sessionFile: file,
  });
  await session.close(await oneTask(session, "next"));
  const traj = await buildLoomTrajectory(session.runDir, { version: "test" });
  const step = traj.steps.find((s: { extra?: { loom?: { about?: unknown } } }) =>
    (s.extra?.loom?.about as { kind?: string } | undefined)?.kind === "not-a-kind"
  );
  assertEquals(step?.source, "system", "projected as a plain harness notice");
});

Deno.test("the entry state reaches run.json and the trajectory", async () => {
  const dir = await scratchDir("loom-open-trajectory-");
  const script = join(dir, "script.json");
  await Deno.writeTextFile(
    script,
    JSON.stringify([{ final: "ok" }, { final: "ok" }, { final: "ok" }]),
  );
  const file = join(dir, ".loom", "sessions", "one", "conversation.jsonl");
  const entered = async () => {
    const session = await Session.open({
      maxContext: DEFAULT_MAX_CONTEXT,
      workdir: dir,
      provider: "scripted:" + script,
      sessionFile: file,
    });
    await session.close(await oneTask(session, "next"));
    const traj = await buildLoomTrajectory(session.runDir, { version: "test" });
    return traj.extra.loom_entry;
  };
  assertEquals(await entered(), { state: "fresh", trimmed_calls: [] });
  writeSession(file, [...COMPLETE, call("lost")]);
  assertEquals(await entered(), { state: "trimmed", trimmed_calls: ["lost"] });
  // The same file, now holding the harness's answer: an ordinary resume.
  assertEquals(await entered(), { state: "resumed", trimmed_calls: [] });
});

removeScratchAtEnd();
