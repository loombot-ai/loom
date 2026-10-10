// A run built to be SIGKILLed: tests/run_layout_test.ts "a SIGKILLed run ..." spawns this, waits for
// READY and kills it with no chance to close. Three agents are mid-work at that moment — the ROOT (after a
// compaction was applied to it), a SUB-AGENT, and the compaction FORK that summarised the root — and each
// has a completed turn behind it and a provider call in front of it that never returns.
//
// READY carries what each agent holds in memory, so the test can compare the disk against it. Usage is
// scripted the way tests/compaction_fork_test.ts does it: small for twenty filler turns (MIN_GROWTH), then
// big, so the root crosses its mark with a slice worth summarising.
//
//     deno run -A tests/fixtures/trace_crash_run.ts <workdir> <logDir>
import { Rollout } from "../../loom/worker/rollout.ts";
import type { AgentWorker } from "../../loom/worker/agent.ts";
import type { ChatMessage, GenerateOptions } from "../../loom/providers/types.ts";
import { js, type Step, testProvider } from "../rollout_fixtures.ts";

const [workdir, logDir] = Deno.args;
const small = { input: 10, output: 1 };
const big = { input: 200_000, output: 10 };
const calls = new Map<string, number>();
const hung = new Set<string>();

const turn = (step: Step, who: string, i: number, usage = small) =>
  Promise.resolve({
    text: "",
    toolCalls: [{ id: who + "-" + i, name: step.tool, arguments: step.args ?? {} }],
    usage,
  });

function held(w: AgentWorker) {
  const t = w.transcript;
  return { name: w.name, dir: w.logDir, n: t.length - 1, last: JSON.stringify(t.at(-1)) };
}

function ready(): void {
  const root = rollout.root!;
  if (!hung.has("root") || !hung.has("kid") || root.compactions < 1) return;
  const agents = [...rollout.workers.values()].filter((w) => w.kind === "agent") as AgentWorker[];
  console.log("READY " + JSON.stringify(agents.map(held)));
}

const provider = testProvider({
  generate(messages: ChatMessage[], _tools: unknown[], opts: GenerateOptions = {}) {
    if (opts.purpose === "compaction") {
      return Promise.resolve({ text: "SUMMARY OF THE HEAD", toolCalls: [], usage: big });
    }
    // Message 1 is the TASK — except the root's, once compaction has replaced its head with the summary.
    // The kid never compacts, so its task is always there, and the root is everything else.
    const who = JSON.stringify(messages[1] ?? "").includes("KID: crash") ? "kid" : "root";
    const i = calls.get(who) ?? 0;
    calls.set(who, i + 1);
    const hang = () => {
      hung.add(who);
      queueMicrotask(ready);
      return new Promise<never>(() => {});
    };
    if (who === "kid") return i === 0 ? turn(js("return 'KID TURN 1 DONE'"), who, i) : hang();
    if (i === 0) {
      return turn(
        js("await startWorker.agent('kid', '.', 'KID: crash'); return 'SPAWNED'"),
        who,
        i,
      );
    }
    if (rollout.root!.compactions >= 1) return hang();
    return turn(js("return 'filler " + i + " ' + 'A'.repeat(4000)"), who, i, i >= 20 ? big : small);
  },
});

const rollout: Rollout = new Rollout({
  task: "ROOT: crash",
  workdir,
  logDir,
  provider,
  maxContext: 210_000,
  compactionTtlMs: 10_000,
  // The hung calls must still be hung when the kill lands, not timed out by the first-event clock.
  firstEventMs: 600_000,
  rolloutTtlSec: 600,
  allowSh: true,
});
rollout.start();
