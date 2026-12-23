/**
 * THE APPEND EVENT (`AgentWorker.#push`, `AgentWorkerInit.onAppend` / `onReset`): every message an agent appends
 * is in its trace on disk BEFORE it is announced, for the root and a sub-agent alike; a compaction's swap is
 * announced after the trace is rewritten, and an emptied conversation is announced too; a reader that throws
 * does not fail the turn. `loom acp` writes from the event alone: a SIGKILL mid-turn — a harness's way
 * of ending a trial — leaves the call that was running in the trace and in `loom-trajectory.json`.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { walk } from "@std/fs";
import { DEFAULT_MAX_CONTEXT, Rollout } from "../loom/worker/rollout.ts";
import type { AgentWorker } from "../loom/worker/agent.ts";
import type { AssistantTurn, ChatMessage, GenerateOptions } from "../loom/providers/types.ts";
import { js, RoutedProvider, sendAndSettle, testProvider, waitFor } from "./rollout_fixtures.ts";
import { begin } from "./fixtures/one_task.ts";
import { childEnv } from "./spawned.ts";
import { spawnAcp } from "../loom/acp/client.ts";
import { until } from "./poll.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/** What `w`'s trace file holds right now, one message per line. */
const onDisk = (w: AgentWorker): ChatMessage[] =>
  Deno.readTextFileSync(w.traceFile.path).split("\n").filter(Boolean).map((l) => JSON.parse(l));

Deno.test("every message an agent appends is on disk before it is announced — the root's and a sub-agent's", async () => {
  const workdir = await scratchDir("loom-append-");
  const seen: { name: string; written: boolean }[] = [];
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    workdir,
    logDir: join(workdir, "logs"),
    provider: new RoutedProvider({
      ROOTTASK: [
        js('await startWorker.agent("kid", ".", "KIDTASK"); return "spawned"'),
        { final: "root done" },
        { final: "heard the kid" },
      ],
      KIDTASK: [{ final: "kid done" }],
    }) as never,
    onAppend: (w, m) => {
      const last = onDisk(w).at(-1);
      seen.push({ name: w.name, written: JSON.stringify(last) === JSON.stringify(m) });
    },
  });
  try {
    begin(rollout, "ROOTTASK");
    await waitFor(
      () =>
        seen.some((s) => s.name === "kid") && rollout.root!.steps >= 2 &&
        rollout.root!.status === "idle",
      20_000,
      "the kid to answer and the root to hear it",
    );
    // MUTANT: announce before `persistTrace()` in `#push` — every entry is `written: false`.
    assertEquals(seen.filter((s) => !s.written), [], "announced before it was on disk");
    assert(seen.filter((s) => s.name === "root").length >= 4, JSON.stringify(seen));
    assert(seen.filter((s) => s.name === "kid").length >= 2, JSON.stringify(seen));
  } finally {
    await rollout.close();
  }
});

Deno.test("a compaction's swap is announced as a reset, after the trace is rewritten to the new transcript", async () => {
  const workdir = await scratchDir("loom-append-reset-");
  const maxContext = 20_000;
  const provider = {
    generate(messages: ChatMessage[], _t: unknown[], opts: GenerateOptions = {}) {
      const input = JSON.stringify(messages).length / 4;
      return Promise.resolve({
        text: opts.purpose === "compaction" ? "the head, summarised" : "step done",
        toolCalls: [],
        usage: { input: Math.round(input), output: 20 },
      } as AssistantTurn);
    },
  };
  const resets: { lines: number; transcript: number; first?: string }[] = [];
  const rollout = new Rollout({
    workdir,
    logDir: join(workdir, "logs"),
    provider: testProvider(provider),
    compactionTtlMs: 10_000,
    maxContext,
    onReset: (w) =>
      resets.push({
        lines: onDisk(w).length,
        transcript: w.transcript.length,
        first: (onDisk(w)[0]?.about as { kind?: string } | undefined)?.kind,
      }),
  });
  const root = rollout.start();
  try {
    for (let i = 0; i < 30 && root.compactions === 0; i++) {
      await sendAndSettle(root, "x".repeat(6_000));
    }
    // AT LEAST ONE, AND ONE RESET PER SWAP: a compaction runs BEHIND the root, so how many turns pile onto
    // the tail it keeps depends on how fast the fork answers - enough of them and that tail alone is over
    // the HARD mark, so the swap is followed at once by a second compaction. The count is the machine's.
    assert(root.compactions >= 1, "the run compacted");
    assertEquals(resets.length, root.compactions, "one reset per swap");
    // At each reset the file holds the transcript it left, summary first (the system prompt lives in
    // prompt/). MUTANT: announce before `persistTrace()` in the swap — the file still holds the long
    // transcript.
    for (const at of resets) {
      assertEquals(at, {
        lines: at.transcript - 1,
        transcript: at.transcript,
        first: "compaction",
      });
    }
  } finally {
    await rollout.close();
  }
});

Deno.test("a sub-agent's and a compactor's appends reach the Rollout's listener, each written to its own trace first", async () => {
  // THE ROLLOUT-LEVEL WIRING: `onAppend` is handed to every agent the run builds (`Rollout.#common`), so the
  // listener hears a sub-agent and a compaction fork as well as the root.
  const workdir = await scratchDir("loom-append-every-");
  const said = (ms: ChatMessage[]) => {
    const c = [...ms].reverse().find((m) => m.role === "user")?.content;
    return typeof c === "string" ? c : JSON.stringify(c ?? "");
  };
  const provider = {
    generate(messages: ChatMessage[], _t: unknown[], opts: GenerateOptions = {}) {
      const input = Math.round(JSON.stringify(messages).length / 4);
      const usage = { input, output: 20 };
      if (opts.purpose === "compaction") {
        return Promise.resolve(
          { text: "the head, summarised", toolCalls: [], usage } as AssistantTurn,
        );
      }
      if (said(messages).includes("KIDTASK")) {
        return Promise.resolve({ text: "kid done", toolCalls: [], usage } as AssistantTurn);
      }
      const last = messages.at(-1);
      if (last?.role === "user" && said(messages) === "spawn") {
        return Promise.resolve({
          text: "",
          toolCalls: [{
            id: "spawn-1",
            name: "repl_run",
            arguments: { code: 'await startWorker.agent("kid", ".", "KIDTASK"); return "spawned"' },
          }],
          usage,
        } as AssistantTurn);
      }
      return Promise.resolve({ text: "step done", toolCalls: [], usage } as AssistantTurn);
    },
  };
  const heard: { worker: AgentWorker; written: boolean }[] = [];
  const rollout = new Rollout({
    workdir,
    logDir: join(workdir, "logs"),
    provider: testProvider(provider),
    compactionTtlMs: 10_000,
    maxContext: 20_000,
    onAppend: (w, m) =>
      heard.push({ worker: w, written: JSON.stringify(onDisk(w).at(-1)) === JSON.stringify(m) }),
  });
  const root = rollout.start();
  try {
    await sendAndSettle(root, "spawn");
    await waitFor(
      () => heard.some((h) => h.worker.name === "kid"),
      20_000,
      "the sub-agent to append",
    );
    for (let i = 0; i < 30 && root.compactions === 0; i++) {
      await sendAndSettle(root, "x".repeat(6_000));
    }
    // At least one: how many depends on how fast the fork answers (the test above says why).
    assert(root.compactions >= 1, "the run compacted");
    const by = (pred: (w: AgentWorker) => boolean) => heard.filter((h) => pred(h.worker));
    const kid = by((w) => w.name === "kid");
    // A compaction fork's folder is `compact/<n>/` under its parent's (`layout.ts`).
    const fork = by((w) => /[\\/]compact[\\/]/.test(w.logDir));
    // MUTANT: drop `onAppend` from `Rollout.#common` — neither the kid nor the fork is ever heard.
    assert(kid.length > 0, "the sub-agent's appends reach the listener");
    assert(
      fork.length > 0,
      "the compactor's appends reach the listener: " + heard.map((h) => h.worker.logDir).join(", "),
    );
    assertEquals(
      [...kid, ...fork].filter((h) => !h.written),
      [],
      "each on its own trace before it was heard",
    );
  } finally {
    await rollout.close();
  }
});

Deno.test("an emptied conversation is announced as a reset", async () => {
  const workdir = await scratchDir("loom-append-clear-");
  const resets: number[] = [];
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    workdir,
    logDir: join(workdir, "logs"),
    provider: new RoutedProvider({ "": [{ final: "ok" }] }) as never,
    onReset: (w) => resets.push(w.transcript.length),
  });
  const root = rollout.start();
  try {
    await sendAndSettle(root, "hello");
    assert(root.resetConversation(), "the conversation can be emptied at rest");
    assertEquals(resets, [1], "announced once, with the system prompt left");
  } finally {
    await rollout.close();
  }
});

Deno.test("a reader that throws on an append is logged, and the turn goes on", async () => {
  const workdir = await scratchDir("loom-append-throws-");
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    workdir,
    logDir: join(workdir, "logs"),
    provider: new RoutedProvider({ "": [{ final: "still answered" }] }) as never,
    onAppend: () => {
      throw new Error("a broken reader");
    },
  });
  const root = rollout.start();
  try {
    // MUTANT: call `onAppend` in `#push` without `#tell` — the turn fails and the root never answers.
    await sendAndSettle(root, "hello");
    assertEquals(rollout.result().finalText, "still answered");
    assert(!root.terminal, "the agent is not failed by its reader");
  } finally {
    await rollout.close();
  }
});

Deno.test("loom acp: a SIGKILL mid-call leaves the running call in the trace and in loom-trajectory.json", async () => {
  const dir = await scratchDir("loom-append-kill-");
  const ws = join(dir, "ws");
  const traces = join(dir, "traces");
  await Deno.mkdir(ws, { recursive: true });
  const script = join(dir, "script.json");
  await Deno.writeTextFile(
    script,
    JSON.stringify([{
      tool: "repl_run",
      args: { code: "await new Promise(() => {}); return 'never'" },
    }]),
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
  const id = await acp.open(ws);
  const prompted = acp.prompt(id, "wait forever").catch(() => undefined);
  await acp.until(
    (m) =>
      ((m.params as { update?: { sessionUpdate?: string } } | undefined)?.update)?.sessionUpdate ===
        "tool_call",
    "the call to start",
  );
  // ANOTHER PROCESS'S FILE, so there is no event here to wait on: read it until it names the call (bounded).
  const trajectory = join(traces, "loom-trajectory.json");
  await until(
    "the trajectory to hold the call",
    async () => {
      try {
        return /"function_name":\s*"repl_run"/.test(await Deno.readTextFile(trajectory));
      } catch {
        return false;
      }
    },
    () => acp.err().slice(-500),
    20_000,
  );
  acp.signal("SIGKILL");
  await acp.close().catch(() => {});
  await prompted;
  let trace = "";
  for await (const e of walk(traces, { match: [/root\/trace\/trace\.jsonl$/] })) {
    trace = await Deno.readTextFile(e.path);
  }
  assertStringIncludes(trace, '"repl_run"', "the running call is in the trace a SIGKILL left");
  assertStringIncludes(await Deno.readTextFile(trajectory), "repl_run");
});

removeScratchAtEnd();
