/**
 * A stall is SILENCE, not total time — OpenAI-compatible SSE through the real SDK, plus the agent-loop wiring cases (they drive this provider).
 *
 * The cases and the three protocols are `fixtures/stream_stall_cases.ts`; see its header for what each case must
 * show. One file per provider so `deno test --parallel` runs them side by side.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { DEFAULT_MAX_CONTEXT, Rollout } from "../loom/worker/rollout.ts";
import { ttlFloor } from "./rollout_fixtures.ts";
import type { Provider } from "../loom/providers/types.ts";
import { type StreamServer } from "./fixtures/fake_streams.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
import {
  FIRST_R,
  loose,
  midStreamCases,
  openai,
  steady,
  streamCases,
} from "./fixtures/stream_stall_cases.ts";

// Registered HERE, so the suite's per-file timing files these cases under this file (`Register`).
streamCases(openai, (t) => Deno.test(t));
midStreamCases(openai, (t) => Deno.test(t));

/**
 * THE WIRING, through the real agent loop. `agent.ts` is where `onEvent` is handed from the watchdog to
 * `generate`; without that one line a streamed answer is bounded by the first-event clock AS A WHOLE and
 * every long healthy answer dies at 120 s in production — while every provider-level test above still
 * passes. So: a steady answer that outlasts the loop's first-event bound, through `Rollout`.
 */
Deno.test({
  ...loose,
  name: "agent loop: a steady stream longer than the first-event bound completes the turn",
  fn: async () => {
    const words = steady(10);
    const srv = openai.serve(() => openai.answer(words, 150, "done")) as StreamServer;
    const workdir = await scratchDir("loom-stream-agent-");
    const rollout = new Rollout({
      maxContext: DEFAULT_MAX_CONTEXT,
      task: "probe",
      workdir,
      provider: openai.provider(srv.url),
      rolloutTtlSec: ttlFloor(30),
      firstEventMs: 500,
      silenceMs: 400,
      mode: "task",
    });
    try {
      const root = rollout.start();
      const by = Date.now() + 15_000;
      while (Date.now() < by && !root.lastHandoff) await new Promise((r) => setTimeout(r, 20));
      // A HANG IS A HANG. Falling out of that loop used to be read by the next line as a wrong answer —
      // "the handoff does not say late start" — about a turn that never handed anything off, which is a
      // claim the test cannot make and a reviewer cannot check. 15 s is a hang detector with ~15x the
      // room this turn needs, not a bound the product is being held to.
      assert(root.lastHandoff, "the turn never finished within 15s — the worker is " + root.status);
      assertStringIncludes(JSON.stringify(root.lastHandoff ?? {}), words.join("").trim());
      assertEquals(
        srv.bodies.length,
        1,
        "the 1.5 s answer was not cut off at the 500 ms bound and retried",
      );
    } finally {
      await rollout.close();
      await srv.close();
      await Deno.remove(workdir, { recursive: true }).catch(() => {});
    }
  },
});

/**
 * THE onRestart WIRING, through the real agent loop — `agent.ts` hands the watchdog's restart to
 * `generate`, and without it a mid-stream retry's backoff is timed by the SILENCE bound: the watchdog
 * fires, and the turn survives only because the OUTER deadline retry happens to start it again. So the
 * witness is the number of fired deadlines (the provider's `discardClient`, which the loop calls on every
 * one), not the outcome — the outcome is the same either way.
 */
Deno.test({
  ...loose,
  name: "agent loop: a mid-stream retry is timed by the first-event bound, so no deadline fires",
  fn: async () => {
    const srv = openai.serve((n) =>
      n === 0
        ? [...openai.answer(["a "], 0, "open"), ...Object.values(openai.transient)[0]]
        : [{ wait: 400 }, ...openai.answer(["late start"], 0, "done")]
    ) as StreamServer;
    const inner = openai.provider(srv.url, 10);
    let deadlines = 0;
    const provider: Provider = {
      attachmentLimits: inner.attachmentLimits,
      generate: (m, t, o) => inner.generate(m, t, o),
      discardClient: () => void deadlines++,
    };
    const workdir = await scratchDir("loom-stream-restart-");
    const rollout = new Rollout({
      maxContext: DEFAULT_MAX_CONTEXT,
      task: "probe",
      workdir,
      provider,
      rolloutTtlSec: ttlFloor(30),
      firstEventMs: FIRST_R,
      silenceMs: 300,
      mode: "task",
    });
    try {
      const root = rollout.start();
      const by = Date.now() + 15_000;
      while (Date.now() < by && !root.lastHandoff) await new Promise((r) => setTimeout(r, 20));
      // A HANG IS A HANG. Falling out of that loop used to be read by the next line as a wrong answer —
      // "the handoff does not say late start" — about a turn that never handed anything off, which is a
      // claim the test cannot make and a reviewer cannot check. 15 s is a hang detector with ~15x the
      // room this turn needs, not a bound the product is being held to.
      assert(root.lastHandoff, "the turn never finished within 15s — the worker is " + root.status);
      assertStringIncludes(JSON.stringify(root.lastHandoff ?? {}), "late start");
      assertEquals(
        deadlines,
        0,
        "the retry's backoff and slow start were not mistaken for a stall",
      );
      assertEquals(srv.bodies.length, 2);
    } finally {
      await rollout.close();
      await srv.close();
      await Deno.remove(workdir, { recursive: true }).catch(() => {});
    }
  },
});

/**
 * THE onRefused WIRING, through the real agent loop: `agent.ts` hands the watchdog's refusal counter to
 * `generate`. Without it the provider has nowhere to report a 503 and the turn fails with the old
 * "no answer came back (a slow model or a lost connection)" — the apex symptom.
 */
Deno.test({
  ...loose,
  name: "agent loop: a refusal the provider reports reaches the deadline message",
  fn: async () => {
    const provider: Provider = {
      attachmentLimits: openai.provider("http://127.0.0.1:1", 1).attachmentLimits,
      generate: (_m, _t, o) => {
        o?.onWire?.();
        o?.onRefused?.("ServiceUnavailableException, HTTP 503");
        return new Promise((_, reject) =>
          o?.signal?.addEventListener("abort", () => reject(o.signal!.reason), { once: true })
        );
      },
    };
    const workdir = await scratchDir("loom-stream-refused-");
    const rollout = new Rollout({
      maxContext: DEFAULT_MAX_CONTEXT,
      task: "probe",
      workdir,
      provider,
      rolloutTtlSec: ttlFloor(30),
      firstEventMs: 200,
      silenceMs: 200,
      mode: "task",
    });
    try {
      const root = rollout.start();
      const by = Date.now() + 15_000;
      while (Date.now() < by && !root.lastHandoff) await new Promise((r) => setTimeout(r, 20));
      // A HANG IS A HANG. Falling out of that loop used to be read by the next line as a wrong answer —
      // "the handoff does not say late start" — about a turn that never handed anything off, which is a
      // claim the test cannot make and a reviewer cannot check. 15 s is a hang detector with ~15x the
      // room this turn needs, not a bound the product is being held to.
      assert(root.lastHandoff, "the turn never finished within 15s — the worker is " + root.status);
      const said = JSON.stringify(root.lastHandoff ?? {});
      assertStringIncludes(said, "refused the one attempt");
      assertStringIncludes(said, "ServiceUnavailableException, HTTP 503");
    } finally {
      await rollout.close();
      await Deno.remove(workdir, { recursive: true }).catch(() => {});
    }
  },
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
