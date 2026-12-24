/**
 * THE ENTRY-PATH MATRIX: every way into a conversation, through every front end that has it.
 *
 * States: `fresh` (no file), `resumed` (a complete history), `trimmed-mid-opening` (a crash inside the opening:
 * its call has no result), `trimmed-mid-turn` (a crash inside a turn: the model's call has no result) and
 * `compacted` (a history that opens with a compaction summary). Front ends: the TUI (`loom --resume <id> "x"`
 * at a terminal), ACP `session/new` and ACP `session/load`, each driven as a client drives it
 * (`loom/acp/client.ts`, a pty for the TUI). A cell exists where the front end can enter that state: `session/new`
 * is only ever fresh, `session/load` never is.
 *
 * Each cell asserts, where the front end has it:
 *   - the OPENING: the client's mounts and nothing else (ACP), none at all (TUI);
 *   - the REPLAYED updates (`session/load`): the person's lines, the replies and every call, a supplied result as a
 *     failed call, and never the harness's own words;
 *   - the trajectory's USAGE ROWS (ACP): exactly the one model call this run made (the history's turns were made
 *     by an earlier process, so no usage row of this run matches them);
 *   - the REWRITTEN FILE: what was on disk, each open call answered by the harness right after it (`callResult`
 *     no-result), then this run's opening, the message and the answer, with no call id twice.
 *
 * The TUI draws a resumed history rather than replaying it as updates, so its cells assert the file only.
 */
import { assertEquals } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { childEnv } from "./spawned.ts";
import { type Msg, spawnAcp } from "../loom/acp/client.ts";
import { fromAcp, mountCalls } from "../loom/acp/protocol.ts";
import { readSession, writeSession } from "../loom/sessions.ts";
import { callResult, harnessMessage, isHarness } from "../loom/provenance.ts";
import { summaryMessage } from "../loom/compact.ts";
import type { ChatMessage } from "../loom/providers/types.ts";
import { atTerminal, ptySupport } from "./fixtures/tui_pty.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const MAIN = fromFileUrl(import.meta.resolve("../loom/main.ts"));
const CONFIG = fromFileUrl(import.meta.resolve("../deno.json"));
const mini = fromFileUrl(import.meta.resolve("./fixtures/mini_mcp_server.ts"));
const SERVERS = [{ name: "mini", command: Deno.execPath(), args: ["run", "-A", mini], env: [] }];
/** The one model call every cell makes: the answer to the message it sends. */
const SCRIPT = [{ final: "ANSWERED", usage: { input: 10, output: 2 } }];
const MESSAGE = "go on";

const call = (id: string, from: "agent" | "loom") => ({
  ...(from === "loom"
    ? harnessMessage({ kind: "opening" }, "assistant", "")
    : { role: "assistant", from: "agent", content: "" }),
  tool_calls: [{
    id,
    type: "function",
    function: { name: "repl_run", arguments: JSON.stringify({ code: "return 1" }) },
  }],
});

type State =
  | "fresh"
  | "resumed"
  | "resumed-after-opening"
  | "trimmed-mid-opening"
  | "trimmed-mid-turn"
  | "compacted"
  | "compacted-after-opening";

/** What each state has on disk, the call a crash left open in it, and what `session/load` replays of it. */
const STATES: Record<
  Exclude<State, "fresh">,
  { file: ChatMessage[]; open?: string; replay: string[] }
> = {
  resumed: {
    file: [
      { role: "user", from: "human", content: "remember PLUM" },
      call("k1", "agent"),
      { role: "tool", from: "tool", name: "repl_run", tool_call_id: "k1", content: "PLUM" },
      { role: "assistant", from: "agent", content: "Remembered." },
    ],
    replay: [
      "user_message_chunk:remember PLUM",
      "tool_call:k1",
      "tool_call_update:k1:completed",
      "agent_message_chunk:Remembered.",
    ],
  },
  "resumed-after-opening": {
    // What every ACP session holds after its first process: the opening an earlier process ran, answered.
    file: [
      harnessMessage({ kind: "opening" }, "user", "[loom] the opening"),
      call("loom_opening_1", "loom"),
      {
        role: "tool",
        from: "tool",
        name: "repl_run",
        tool_call_id: "loom_opening_1",
        content: "mini: started",
      },
      { role: "user", from: "human", content: "remember PLUM" },
      { role: "assistant", from: "agent", content: "Remembered." },
    ],
    replay: [
      "tool_call:loom_opening_1",
      "tool_call_update:loom_opening_1:completed",
      "user_message_chunk:remember PLUM",
      "agent_message_chunk:Remembered.",
    ],
  },
  "trimmed-mid-opening": {
    file: [
      harnessMessage({ kind: "opening" }, "user", "[loom] the opening"),
      call("loom_opening_1", "loom"),
    ],
    open: "loom_opening_1",
    replay: ["tool_call:loom_opening_1", "tool_call_update:loom_opening_1:failed"],
  },
  "trimmed-mid-turn": {
    file: [{ role: "user", from: "human", content: "remember PLUM" }, call("k1", "agent")],
    open: "k1",
    replay: ["user_message_chunk:remember PLUM", "tool_call:k1", "tool_call_update:k1:failed"],
  },
  compacted: {
    file: [
      summaryMessage("they talked about PLUM", "/elsewhere/history-1.jsonl"),
      { role: "user", from: "human", content: "and then?" },
      { role: "assistant", from: "agent", content: "Then nothing." },
    ],
    replay: ["user_message_chunk:and then?", "agent_message_chunk:Then nothing."],
  },
  "compacted-after-opening": {
    // A compaction that cut an earlier process's opening and kept a later one, numbered 2.
    file: [
      summaryMessage("they talked about PLUM", "/elsewhere/history-1.jsonl"),
      harnessMessage({ kind: "opening" }, "user", "[loom] the opening"),
      call("loom_opening_2", "loom"),
      {
        role: "tool",
        from: "tool",
        name: "repl_run",
        tool_call_id: "loom_opening_2",
        content: "mini: started",
      },
      { role: "user", from: "human", content: "and then?" },
      { role: "assistant", from: "agent", content: "Then nothing." },
    ],
    replay: [
      "tool_call:loom_opening_2",
      "tool_call_update:loom_opening_2:completed",
      "user_message_chunk:and then?",
      "agent_message_chunk:Then nothing.",
    ],
  },
};

/** An update as one comparable line: its kind, then its text or its call id and status. */
function line(u: Msg): string {
  const kind = String(u.sessionUpdate);
  if (kind.endsWith("_chunk")) return `${kind}:${(u.content as Msg).text}`;
  return kind === "tool_call_update"
    ? `${kind}:${u.toolCallId}:${u.status}`
    : `${kind}:${u.toolCallId}`;
}

const text = (m: ChatMessage) =>
  typeof m.content === "string"
    ? m.content
    : (m.content as { text?: string }[]).map((b) => b.text ?? "").join("");

/**
 * THE FILE, after the run: what was there (each open call followed by the harness's result for it), then this
 * run's opening when `mounted`, then the message and the answer.
 */
function assertRewritten(
  after: ChatMessage[],
  before: ChatMessage[],
  open: string | undefined,
  mounted: boolean,
) {
  const kept = after.slice(0, before.length + (open ? 1 : 0));
  assertEquals(
    kept.filter((m) => m.tool_call_id !== open || !open),
    before,
    "what was on disk, verbatim",
  );
  if (open) {
    // Answered by the harness, RIGHT AFTER the call that a crash left open.
    const at = kept.findIndex((m) =>
      (m.tool_calls as { id: string }[] | undefined)?.some((c) => c.id === open)
    );
    assertEquals(
      callResult([kept[at + 1]], open),
      "no-result",
      "the open call, answered by the harness",
    );
  }
  // NO CALL ID TWICE in one conversation: a provider refuses a request that repeats one.
  const ids = after.flatMap((m) =>
    (m.tool_calls as { id: string }[] | undefined)?.map((c) => c.id) ?? []
  );
  assertEquals(ids.length, new Set(ids).size, "call ids repeat: " + ids.join(", "));
  const added = after.slice(kept.length);
  const opening = added.filter((m) =>
    isHarness(m) && (m.about as Msg | undefined)?.kind === "opening"
  );
  if (mounted) {
    // THE OPENING IS THE CLIENT'S MOUNTS AND NOTHING ELSE: one note, one turn of exactly `mountCalls`, its results.
    assertEquals(
      opening.map((m) => m.role).join(" then "),
      "user then assistant",
      "one note, one turn of calls",
    );
    const turn = opening[1];
    const results = added.filter((m) =>
      m.role === "tool" &&
      (turn.tool_calls as { id: string }[]).some((c) => c.id === m.tool_call_id)
    );
    assertEquals(
      results.length,
      mountCalls(SERVERS.map(fromAcp)).length,
      "a result for every mount call",
    );
    assertEquals(
      (turn.tool_calls as { function: { arguments: string } }[]).map((c) =>
        JSON.parse(c.function.arguments).code
      ),
      mountCalls(SERVERS.map(fromAcp)),
    );
  } else assertEquals(opening, [], "no opening without a client's servers");
  const said = added.filter((m) => !isHarness(m) && m.role !== "tool");
  assertEquals(said.map((m) => [m.role, text(m)]), [["user", MESSAGE], ["assistant", "ANSWERED"]]);
}

// ── ACP ──────────────────────────────────────────────────────────────────────────────────────────────────

async function acpCell(state: State, via: "new" | "load") {
  const dir = await scratchDir("entry-matrix-acp-");
  const ws = join(dir, "ws");
  const traces = join(dir, "traces");
  await Deno.mkdir(ws, { recursive: true });
  const script = join(dir, "script.json");
  await Deno.writeTextFile(script, JSON.stringify(SCRIPT));
  const id = "entry-" + state;
  const before = state === "fresh" ? [] : STATES[state].file;
  // `session/load` looks where a trace dir keeps a session's conversation (`LoomBackend.storedFile`).
  if (state !== "fresh") writeSession(join(traces, id, "conversation.jsonl"), before);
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
    await acp.initialize();
    let sessionId = id;
    if (via === "new") sessionId = await acp.newSession(ws, SERVERS);
    else {
      const loaded = await acp.call("session/load", {
        sessionId: id,
        cwd: ws,
        mcpServers: SERVERS,
      });
      assertEquals(loaded.error, undefined, JSON.stringify(loaded.error) + acp.err().slice(-2000));
      assertEquals(
        acp.updates(id).map(line),
        STATES[state as Exclude<State, "fresh">].replay,
        "the replay",
      );
    }
    const from = acp.got.length;
    const done = await acp.prompt(sessionId, MESSAGE);
    assertEquals((done.result as Msg | undefined)?.stopReason, "end_turn", JSON.stringify(done));
    // The prompt's turn: the opening's calls first (the mounts, one turn of calls), then the answer.
    const turn = acp.updates(sessionId, from);
    assertEquals(turn.at(-1) && line(turn.at(-1)!), "agent_message_chunk:ANSWERED");
    assertEquals(
      turn.filter((u) => u.sessionUpdate === "tool_call").length,
      mountCalls(SERVERS.map(fromAcp)).length,
      "the only calls this turn are the mounts",
    );
    // USAGE ROWS: the trajectory matches exactly the one model call this run made to a step, and it is the answer.
    const traj = JSON.parse(await Deno.readTextFile(join(traces, "loom-trajectory.json")));
    const metered = (traj.steps as Msg[]).filter((s) => s.metrics);
    assertEquals(
      metered.length,
      1,
      "one usage row: " + JSON.stringify(traj.steps.map((s: Msg) => s.source)),
    );
    assertEquals(metered[0].message, "ANSWERED");
    assertEquals(traj.final_metrics.total_completion_tokens, 2);
  } finally {
    assertEquals((await acp.close()).code, 0, acp.err().slice(-2000));
  }
  const file = via === "new"
    ? join(traces, sessionIdOf(traces), "conversation.jsonl")
    : join(traces, id, "conversation.jsonl");
  assertRewritten(
    readSession(file),
    before,
    state === "fresh" ? undefined : STATES[state].open,
    true,
  );
}

/** The one session folder `session/new` made under the trace dir. */
function sessionIdOf(traces: string): string {
  const names = [...Deno.readDirSync(traces)].filter((e) => e.isDirectory).map((e) => e.name);
  assertEquals(names.length, 1, "one session: " + names.join(", "));
  return names[0];
}

Deno.test("entry matrix: fresh, through ACP session/new", () => acpCell("fresh", "new"));
for (
  const state of [
    "resumed",
    "resumed-after-opening",
    "trimmed-mid-opening",
    "trimmed-mid-turn",
    "compacted",
    "compacted-after-opening",
  ] as const
) {
  Deno.test(`entry matrix: ${state}, through ACP session/load`, () => acpCell(state, "load"));
}

// ── the TUI ──────────────────────────────────────────────────────────────────────────────────────────────

const noPty = await ptySupport();
if (noPty) console.log("entry matrix TUI cells SKIPPED: " + noPty);

async function tuiCell(state: State) {
  const dir = await scratchDir("entry-matrix-tui-");
  const script = join(dir, "script.json");
  await Deno.writeTextFile(script, JSON.stringify(SCRIPT));
  const id = "20261223T000000-" + state;
  const before = state === "fresh" ? [] : STATES[state].file;
  if (state !== "fresh") {
    writeSession(join(dir, ".loom", "sessions", id, "conversation.jsonl"), before);
  }
  const run = await atTerminal(dir, [
    "deno",
    "run",
    "-A",
    "--config",
    CONFIG,
    MAIN,
    "--provider",
    "scripted:" + script,
    ...(state === "fresh" ? [] : ["--resume", id]),
  ], { env: { HOME: dir }, type: MESSAGE, converse: "ANSWERED" });
  assertEquals(run.code, 0, run.err);
  const folders = [...Deno.readDirSync(join(dir, ".loom", "sessions"))].map((e) => e.name);
  assertEquals(folders.length, 1, "one conversation: " + folders.join(", "));
  const file = join(dir, ".loom", "sessions", folders[0], "conversation.jsonl");
  assertRewritten(
    readSession(file),
    before,
    state === "fresh" ? undefined : STATES[state].open,
    false,
  );
}

for (
  const state of [
    "fresh",
    "resumed",
    "resumed-after-opening",
    "trimmed-mid-opening",
    "trimmed-mid-turn",
    "compacted",
    "compacted-after-opening",
  ] as const
) {
  Deno.test({
    name: `entry matrix: ${state}, through the TUI`,
    ignore: noPty !== null,
    fn: () => tuiCell(state),
  });
}

removeScratchAtEnd();
