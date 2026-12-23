/**
 * THE HARD MARK WAITS FOR A COMPACTION ALREADY RUNNING (`AgentWorker.#maybeCompact`). A soft compaction runs
 * behind the agent; if the context reaches the HARD mark before it lands, the next turn must wait for it, as a
 * compaction started at HARD does - not send a full turn over HARD.
 */
import { assert, assertEquals } from "@std/assert";
import { join } from "@std/path";
import { Rollout } from "../loom/worker/rollout.ts";
import type { AssistantTurn, ChatMessage, GenerateOptions } from "../loom/providers/types.ts";
import { sendAndSettle, testProvider } from "./rollout_fixtures.ts";
import { until } from "./poll.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const MAX = 20_000;
/** `agent.ts`'s HARD mark, as a fraction of the window. */
const HARD = 0.9;

Deno.test("compaction: over the HARD mark, a turn waits for the compaction already running", async () => {
  const workdir = await scratchDir("loom-hard-mark-");
  // THE COMPACTION IS HELD until the test lets it go, so the soft one is still running when the context
  // reaches HARD. Every main request records whether the agent sent it already over HARD while it was held.
  let held: (() => void) | null = null;
  let release = () => {};
  const overHardWhileHeld: number[] = [];
  let lastInput = 0;
  const provider = {
    generate(messages: ChatMessage[], _t: unknown[], opts: GenerateOptions = {}) {
      const input = Math.round(JSON.stringify(messages).length / 4);
      const usage = { input, output: 20 };
      if (opts.purpose === "compaction") {
        return new Promise<AssistantTurn>((r) => {
          held = () => r({ text: "the head, summarised", toolCalls: [], usage } as AssistantTurn);
          release = () => {
            const go = held;
            held = null;
            go?.();
          };
        });
      }
      // OVER HARD AS THE AGENT KNEW IT: the input of its LAST request, which is what its HARD check reads.
      if (held && lastInput >= MAX * HARD) overHardWhileHeld.push(lastInput);
      lastInput = input;
      return Promise.resolve({ text: "step done", toolCalls: [], usage } as AssistantTurn);
    },
  };
  const rollout = new Rollout({
    workdir,
    logDir: join(workdir, "logs"),
    provider: testProvider(provider),
    compactionTtlMs: 10_000,
    maxContext: MAX,
  });
  const root = rollout.start();
  try {
    // UNDER HARD: each message is a turn, until the soft compaction has started and is being held.
    // Small messages, so the soft compaction starts (it waits for MIN_GROWTH messages) well under HARD.
    for (let i = 0; i < 60 && !held; i++) await sendAndSettle(root, "x".repeat(1_500));
    assert(held, "a soft compaction started");
    // TOWARD HARD, one message at a time. Each one either is answered (still under HARD, or the bug), or is
    // TAKEN and waits: out of the queue, no new turn, the compaction still running. That wait is the event
    // the compaction is released on.
    let waited = false;
    for (let i = 0; i < 60 && !waited && overHardWhileHeld.length === 0; i++) {
      const steps = root.steps;
      root.send("y".repeat(1_500));
      await until(
        "the message to be answered, or to wait for the compaction",
        () =>
          overHardWhileHeld.length > 0 ||
          (root.steps > steps && root.status === "idle") ||
          (waited = root.inputQueue.length === 0 && root.steps === steps && root.compacting &&
            lastInput >= MAX * HARD),
        () => `steps ${steps}->${root.steps} status=${root.status} compacting=${root.compacting}`,
        20_000,
      );
    }
    release();
    // MUTANT: in `#maybeCompact`, return on a running compaction without waiting, even over HARD. Fails here.
    assertEquals(overHardWhileHeld, [], "no turn went out over HARD while the compaction ran");
    assert(waited, "the turn over HARD waited for the compaction");
    await until("the waiting turn to be answered", () => root.status === "idle", undefined, 20_000);
    assertEquals(root.compactions, 1, "and the compaction it waited for is the one applied");
  } finally {
    release();
    await rollout.close();
  }
});

removeScratchAtEnd();
