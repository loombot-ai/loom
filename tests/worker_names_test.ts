// WORKER NAMES ARE PER PARENT — the rule an MCP server's name already followed (`mcp_owner_test.ts`).
//
// Two agents may each have a `tick`: a label is read only by the parent, and `stopWorker(name)` and
// `workers.<name>` resolve against the caller's own workers, so a second agent's `tick` is nobody's
// business but its own. Under ONE agent a second live worker of a name is still refused.
//
// What is real: a real `Session`, real `AgentWorker` children with their own repls and tokens, real shell
// workers, and a real stdio MCP server (`fixtures/who_mcp_server.ts`). Sequencing follows
// `mcp_owner_test.ts`: the root parks on `{final: idle}`, a child's final word wakes the root for one step,
// and the test waits for each line before it causes the next, so one shared `ScriptedProvider` is never
// raced.
import { assert, assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { until } from "./poll.ts";
import { LiveSession } from "../loom/acp/live.ts";
import { buildLoomTrajectory } from "../loom/acp/atif.ts";
import type { Session } from "../loom/session.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import type { AgentWorker } from "../loom/worker/agent.ts";
import type { ShellWorker } from "../loom/worker/shell.ts";
import type { Worker } from "../loom/worker/worker.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
import { readRunText } from "../loom/run_gzip.ts";

const WHO = fromFileUrl(new URL("./fixtures/who_mcp_server.ts", import.meta.url));

// deno-lint-ignore no-explicit-any
type Step = Record<string, any>;
const js = (code: string): Step => ({ tool: "repl_run", args: { code } });

interface Rig {
  session: Session;
  root: AgentWorker;
  agent(name: string, task: string): Promise<AgentWorker>;
  shell(name: string, cmd: string, parent: Worker): Promise<ShellWorker>;
  said(text: string, who?: AgentWorker): Promise<void>;
  /** Every message an agent has, as text — what it was told and what it said. */
  all(who: AgentWorker): string;
  /** `/worker/purge` by name AS this worker — the route `stopWorker(name)` reaches from its repl. */
  purge(as: Worker, name: string): Promise<Record<string, unknown>>;
}

async function withRig(steps: Step[], fn: (r: Rig) => Promise<void>): Promise<void> {
  const dir = await scratchDir("loom-worker-names-");
  await Deno.writeTextFile(join(dir, "script.json"), JSON.stringify(steps));
  // A LiveSession (what `loom acp` runs) so the MCP calls repl code makes are recorded for the trajectory.
  const live = await LiveSession.open({
    maxContext: DEFAULT_MAX_CONTEXT,
    workdir: dir,
    task: "probe",
    provider: "scripted:" + join(dir, "script.json"),
    // INTERACTIVE, so the root parks instead of ending the run while its children are still up.
    mode: "interactive",
    rolloutTtlSec: 120,
    maxProcesses: 16,
  }, { version: "test", log: () => {} });
  const session = live.session;
  const root = session.start();
  const all = (who: AgentWorker) => JSON.stringify(who.transcript.slice(1));
  const tail = (who: AgentWorker) =>
    who.transcript.slice(-4).map((m) => JSON.stringify(m).slice(0, 600)).join("\n");
  const r: Rig = {
    session,
    root,
    all,
    agent: (name, task) =>
      session.rollout.spawn(
        { kind: "agent", name, dir: ".", task, opts: { procBudget: 4 } },
        root,
      ) as Promise<AgentWorker>,
    shell: (name, cmd, parent) =>
      session.rollout.spawn({ kind: "shell", name, cmd }, parent) as Promise<ShellWorker>,
    said: (text, who = root) =>
      until(
        JSON.stringify(text),
        () =>
          who.transcript.some((m) =>
            m.role === "assistant" && JSON.stringify(m.content ?? "").includes(text)
          ),
        () => tail(who),
      ),
    purge: async (as, name) => {
      const res = await fetch(session.rollout.bridge.url + "/worker/purge", {
        method: "POST",
        headers: { "X-Loom-Token": as.token, "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      return await res.json();
    },
  };
  try {
    await fn(r);
  } finally {
    await live.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}

Deno.test("names: two agents each run a `tick` — messages, stopWorker and logs stay with their own parent", async () => {
  await withRig([
    { final: "idle" },
    { final: "A up" },
    { final: "root: A up" },
    { final: "B up" },
    { final: "root: B up" },
    // kida, woken by ITS tick's line: stops its own `tick` through the repl verb.
    js('return "A-stop:" + await stopWorker("tick");'),
    { final: "A stopped" },
    { final: "root: A stopped" },
    // kida again, woken by the "[loom] shell:tick stopped" of the reused name's worker.
    { final: "A ack" },
    { final: "root: A ack" },
    // kidb, woken by ITS tick's line: the same name, its own worker.
    js('return "B-stop:" + await stopWorker("tick");'),
    { final: "B stopped" },
    { final: "root: B stopped" },
  ], async (r) => {
    await r.said("idle");
    const a = await r.agent("kida", "wait");
    await r.said("A up", a);
    await r.said("root: A up");
    const b = await r.agent("kidb", "wait");
    await r.said("B up", b);
    await r.said("root: B up");

    // B's first, and SILENT until it is written to, so it wakes nobody yet.
    const tickB = await r.shell("tick", 'read x; echo "B-$x"; sleep 60', b);
    const tickA = await r.shell("tick", "echo A-tick; sleep 60", a);
    assertEquals([tickA.name, tickB.name], ["tick", "tick"], "the same name under two parents");
    assert(tickA.id !== tickB.id, "and two workers");

    // LOGS: each in its own parent's folder.
    assertEquals(tickA.logDir, join(a.logDir, "worker", "tick"));
    assertEquals(tickB.logDir, join(b.logDir, "worker", "tick"));

    // A second live `tick` under ONE parent is still refused, and says how to free it.
    const clash = await assertRejects(
      () => r.shell("tick", "sleep 60", a),
      Error,
      "in use by a live worker",
    );
    assertStringIncludes(clash.message, 'stopWorker("tick")');

    // MESSAGES: A's line wakes A, and A stops ITS tick.
    await r.said("A stopped", a);
    await r.said("root: A stopped");
    assertStringIncludes(r.all(a), "[loom] shell:tick", "A was told by its own tick");
    assertStringIncludes(r.all(a), "A-tick");
    assertStringIncludes(r.all(a), "A-stop:", "stopWorker reported a stop: " + r.all(a));
    assert(!r.all(a).includes("A-stop:false"), "and found the worker to stop");
    assert(tickA.terminal, "A's tick is stopped");
    assert(!tickB.terminal, "B's tick, of the same name, is untouched by A's stopWorker");
    assert(!r.all(b).includes("A-tick"), "and B was never told A's line");
    // (gzipped once the worker is released, which is why it is read the way every run reader reads it.)
    assertStringIncludes(
      await readRunText(join(tickA.logDir, "stdout")),
      "A-tick",
      "A's tick logged its own output in its own folder",
    );

    // REUSE: a name is free again once its worker ended (silent, so A is not woken).
    const again = await r.shell("tick", "sleep 60", a);
    assertEquals(again.name, "tick");
    await again.stop(); // its "stopped" notice wakes A once
    await r.said("A ack", a);
    await r.said("root: A ack");

    // B's tick speaks; B is woken and stops its own.
    tickB.write("tick\n");
    await r.said("B stopped", b);
    await r.said("root: B stopped");
    assertStringIncludes(r.all(b), "B-tick");
    assert(!r.all(b).includes("B-stop:false"), "B found its own tick: " + r.all(b));
    assert(tickB.terminal, "B's tick is stopped: " + r.all(b));
    assert(!r.all(a).includes("B-tick"), "and A was never told B's line");
    assertStringIncludes(await readRunText(join(tickB.logDir, "stdout")), "B-tick");
  });
});

Deno.test("names: stopWorker of a name other agents hold is refused, and says what the caller has", async () => {
  await withRig([
    { final: "idle" },
    { final: "A up" },
    { final: "root: A up" },
    { final: "B up" },
    { final: "root: B up" },
  ], async (r) => {
    await r.said("idle");
    const a = await r.agent("kida", "wait");
    await r.said("A up", a);
    await r.said("root: A up");
    const b = await r.agent("kidb", "wait");
    await r.said("B up", b);
    await r.said("root: B up");
    await r.shell("tick", "sleep 60", a);
    await r.shell("tick", "sleep 60", b);

    // Held by two other agents: refused, and the caller is told what it can stop.
    const foreign = await r.purge(r.root, "tick");
    assertEquals(foreign.ok, false, JSON.stringify(foreign));
    assertStringIncludes(String(foreign.error), 'worker "tick" is not yours');
    assertStringIncludes(String(foreign.error), "You have: kida, kidb");
    assert(a.children.every((c) => !c.terminal), "and nothing of A's was touched");
    assert(b.children.every((c) => !c.terminal), "nor of B's");

    // Yourself, by name — even though nothing else holds it.
    const self = await r.purge(a, "kida");
    assertStringIncludes(String(self.error), '"kida" is YOU');
    // A name nobody holds is not an error: that is what a retry does.
    assertEquals((await r.purge(a, "nobody")).ok, true);
  });
});

// Two `scraper` sub-agents under two parents: each its own folder and trace, and a LIVE trajectory (no
// meta.json yet) gives each the MCP call its own code made — matched by folder, not by the shared name.
Deno.test("names: two sub-agents named `scraper` under two parents keep their folders, traces and MCP calls", async () => {
  const mount = (letter: string) =>
    js(
      'await startWorker.mcp("who", "deno", ["run", "-A", ' + JSON.stringify(WHO) + ", " +
        JSON.stringify(letter) + ']); return "got:" + (await workers.who.who({})).text;',
    );
  await withRig([
    { final: "idle" },
    { final: "A up" },
    { final: "root: A up" },
    { final: "B up" },
    { final: "root: B up" },
    mount("SA"),
    { final: "SA done" },
    { final: "A: SA done" },
    { final: "root: SA done" },
    mount("SB"),
    { final: "SB done" },
    { final: "B: SB done" },
    { final: "root: SB done" },
  ], async (r) => {
    await r.said("idle");
    const a = await r.agent("kida", "wait");
    await r.said("A up", a);
    await r.said("root: A up");
    const b = await r.agent("kidb", "wait");
    await r.said("B up", b);
    await r.said("root: B up");
    const scraper = (parent: AgentWorker) =>
      r.session.rollout.spawn(
        { kind: "agent", name: "scraper", dir: ".", task: "scrape", opts: { procBudget: 2 } },
        parent,
      ) as Promise<AgentWorker>;
    const sa = await scraper(a);
    await r.said("SA done", sa);
    await r.said("root: SA done");
    const sb = await scraper(b);
    await r.said("SB done", sb);
    await r.said("root: SB done");

    // FOLDERS: each under its own parent, under the one name.
    assertEquals([sa.name, sb.name], ["scraper", "scraper"]);
    assertEquals(sa.logDir, join(a.logDir, "agents", "scraper"));
    assertEquals(sb.logDir, join(b.logDir, "agents", "scraper"));
    // TRACES: each folder holds its own agent's turns only.
    const trace = (w: AgentWorker) => readRunText(join(w.logDir, "trace", "trace.jsonl"));
    const [ta, tb] = [await trace(sa), await trace(sb)];
    assertStringIncludes(ta, "SA done");
    assert(!ta.includes("SB done"), "A's scraper trace holds none of B's");
    assertStringIncludes(tb, "SB done");
    assert(!tb.includes("SA done"), "B's scraper trace holds none of A's");

    // LIVE ATIF: both calls recorded, then each attributed to the scraper that made it.
    const rows = join(r.session.runDir, "acp-mcp-calls.jsonl");
    await until(
      "two MCP rows",
      async () => (await Deno.readTextFile(rows).catch(() => "")).trim().split("\n").length === 2,
      () => "",
    );
    const traj = await buildLoomTrajectory(r.session.runDir, { sessionId: "s", version: "test" });
    const node = (p: string) =>
      (traj.subagent_trajectories as Step[]).find((t: Step) => t.trajectory_id === "s/" + p);
    for (const [kid, letter] of [["kida", "SA"], ["kidb", "SB"]]) {
      const t = node(`root/agents/${kid}/agents/scraper`);
      assert(t, `a trajectory for ${kid}'s scraper`);
      assertEquals(t.agent.extra.worker, undefined, "live: no meta.json yet, so not matched by id");
      const calls = t.steps.flatMap((s: Step) => s.tool_calls ?? []).filter((c: Step) =>
        c.function_name === "workers.who.who"
      );
      assertEquals(calls.length, 1, `${kid}'s scraper has exactly its own MCP call`);
      const seen = JSON.stringify(t.steps.flatMap((s: Step) => s.observation?.results ?? []));
      assertStringIncludes(seen, letter);
      const extra = t.final_metrics.extra;
      assert(!extra.unlinked_mcp_calls, `and nothing of the other's: ${JSON.stringify(extra)}`);
    }
  });
});

removeScratchAtEnd();
