#!/usr/bin/env -S deno run -A
// SMOKE: loom end to end against a REAL model. Not in `deno test`, because it costs money and needs
// credentials — it is the pre-commit check `deno task smoke` runs.
//
// WHY IT EXISTS. 582 unit tests, and NOT ONE made a real provider call: every end-to-end test used
// `scripted:`, which hands the loop a perfectly-formed tool call. So the entire class of "the model emitted
// something loom cannot act on" was untested, and it shipped — a model blended fenced-block syntax with
// tool-call XML (`</parameter>` instead of a closing fence), loom correctly refused to run half a program,
// and the run STOPPED with no call and no visible complaint. A scripted provider can never produce that.
//
// Each case asserts an OBSERVABLE OUTCOME, never wording: a real model paraphrases, so asserting on its
// prose is how a smoke test becomes noise that gets disabled.

import { spawnAcp } from "../loom/acp/client.ts";

const MODEL = Deno.env.get("SMOKE_MODEL") ?? "bedrock:us.anthropic.claude-opus-5";
/** A whole case's bound: one real-model turn, with its tool calls. A hang detector, not a measurement. */
const TURN_MS = 15 * 60_000;

type Case = {
  name: string;
  task: string;
  /** Files the case needs, created in its tempdir before the run. A case must supply what it asks about. */
  setup?: (dir: string) => Promise<void>;
  check: (t: { text: string; trace: Msg[]; files: Record<string, string> }) => string | null;
};
export type Msg = { role?: string; content?: unknown; at?: number; tool_calls?: unknown[] };

function assistantTurns(trace: Msg[]): number {
  return trace.filter((m) => m.role === "assistant").length;
}

/** Flatten a message's content, whose shape differs by provider: a string, or a list of blocks. */
function textOf(m: Msg): string {
  const c = m.content;
  if (typeof c === "string") return c;
  if (Array.isArray(c)) {
    return c.map((b) => (b as { text?: string }).text ?? "").join(" ");
  }
  return "";
}

/**
 * How many assistant turns ACTED, i.e. made at least one tool call.
 *
 * **Exported and separate so it can be TESTED, which is the point.** `smoke.ts` needs Bedrock credentials to
 * run, so nothing here was ever exercised by `deno task check` — and that is exactly how the bug this
 * function was extracted to fix survived: the count included fenced ```repl_run blocks found in assistant
 * TEXT, scoring them as acts.
 *
 * **A fenced block has run NOTHING since `84918cb`** (`providers/fence.ts` and the dispatch branch were both
 * deleted). So a model that batched correctly — one `repl_run` call — and also wrote two fenced blocks in its
 * prose, explaining a plan or quoting a doc, counted 3 and was reported as "nothing was batched". A false
 * failure about a run that batched, which is the failure mode `toolResults` below already warns about: a
 * stale assertion that fails on a working change is how a smoke suite gets switched off.
 *
 * Both provider shapes count, because they are both real calls: `tool_calls` on the message, and `tool_use`
 * blocks inside a content array.
 */
export function actingTurns(trace: Msg[]): number {
  return trace.filter((m) => {
    if (m.role !== "assistant") return false;
    const c = m.content;
    const blocks = Array.isArray(c)
      ? c.filter((b) => (b as { type?: string }).type === "tool_use").length
      : 0;
    return blocks + (m.tool_calls?.length ?? 0) > 0;
  }).length;
}

function toolResults(trace: Msg[]): number {
  // Proof that loom ACTED, which is the whole point of a smoke test as against a shape test.
  //
  // TWO ENVELOPES, and the test must accept both. A native tool call is answered with a `tool` role
  // message. A promoted or late value arrives as a `user` message headed `[loom] repl:`, because there is
  // no tool_call_id left to answer.
  //
  // This checked ONLY the `user` form, which was the envelope fenced calls used — so the moment fences were
  // removed it reported "it answered without running code" about a run that had run code correctly. A stale
  // assertion that fails on a working change is how a smoke suite gets switched off.
  //
  // Read through `textOf`: content is a STRING from one provider and a LIST OF BLOCKS from another, and a
  // `typeof c === "string"` test silently scored every block-shaped trace as "ran nothing".
  return trace.filter((m) =>
    m.role === "tool" || (m.role === "user" && textOf(m).includes("[loom] repl:"))
  ).length;
}

const CASES: Case[] = [
  {
    name: "it runs code and reports the value",
    task: "Use your repl to compute 6 * 7 and tell me the number. Do nothing else.",
    check: ({ text, trace }) => {
      if (!/\b42\b/.test(text)) return `final answer did not contain 42: ${text.slice(0, 120)}`;
      if (toolResults(trace) < 1) {
        return "no repl result in the trace — it answered without running code";
      }
      return null;
    },
  },
  {
    name: "it writes a file when asked",
    task:
      'Write the exact text "smoke-ok" to a file named smoke.txt in the current directory. Then stop.',
    check: ({ files }) => {
      const f = files["smoke.txt"];
      if (f === undefined) return "smoke.txt was not created";
      if (!f.includes("smoke-ok")) return `smoke.txt held ${JSON.stringify(f.slice(0, 40))}`;
      return null;
    },
  },
  {
    name: "every turn reaches disk with a timestamp",
    task: "Compute 2+2 with your repl, then stop.",
    check: ({ trace }) => {
      if (!trace.length) return "no transcript on disk at all";
      const unstamped = trace.filter((m) => typeof m.at !== "number").length;
      if (unstamped) return `${unstamped} of ${trace.length} messages had no \`at\``;
      if (assistantTurns(trace) < 1) return "no assistant turn recorded";
      return null;
    },
  },
  {
    name: "a shell worker reports back and wakes it",
    // The distinctive loom shape, and the one with no real-model coverage: output from a process the agent
    // is NOT running arrives as a message while the agent is parked. `scripted:` cannot exercise this
    // honestly — the script decides when the turn ends, so the wake is simulated rather than observed.
    task: [
      "Start a shell worker that prints three lines, one per second, using startWorker.shell.",
      "Then park with the wait tool until you have seen its output.",
      "Then tell me the LAST line it printed, and stop.",
    ].join(" "),
    check: ({ text, trace }) => {
      // The worker prints something the model cannot guess, so quoting it back proves the line ARRIVED.
      // Assert the LINES arrived, not merely that some `[loom] shell:` header did.
      //
      // Two weaker versions failed to a mutation that suppressed worker output. A bare /shell:/ matched the
      // TASK PROMPT itself ("using startWorker.shell"). Requiring `[loom] shell:` still passed, because the
      // EXIT notice leaked through while the three lines did not — and the agent then RECOVERED by re-running
      // the command in its repl and reading the value. Genuine robustness, and it makes a loose assertion
      // unfalsifiable: the agent routes around the break being tested.
      const lines =
        trace.filter((m) =>
          m.role === "user" && /\[loom\] shell:/.test(textOf(m)) && !/exited code=/.test(textOf(m))
        ).length;
      if (lines < 2) {
        return `worker LINES did not reach the transcript (saw ${lines}); ` +
          "an exit notice alone means delivery is broken and the agent worked around it";
      }
      if (!/\bwait\b/i.test(JSON.stringify(trace).slice(0, 200_000))) {
        return "it never used the wait tool — it polled or ran blind";
      }
      if (!/3|three|last/i.test(text)) return `did not report the last line: ${text.slice(0, 120)}`;
      return null;
    },
  },
  {
    name: "a slow value arrives after the turn ends",
    // A repl_run that outruns its wait returns LATER, as a message. If that delivery breaks, the agent
    // waits forever or answers without its own result — and no single-turn case can catch it.
    task: [
      "Run one repl_run whose code sleeps 6 seconds and then returns the string BANANA.",
      "Do not wait inside the repl for anything else. When you have the value, tell me what it was.",
    ].join(" "),
    check: ({ text, trace }) => {
      if (!/BANANA/i.test(text)) return `the value never reached the answer: ${text.slice(0, 120)}`;
      const delivered = trace.some((m) => m.role === "user" && /BANANA/.test(textOf(m)));
      if (!delivered) {
        return "BANANA was in the answer but never in the transcript — it was guessed";
      }
      return null;
    },
  },
  {
    name: "independent work goes in ONE turn",
    // MEASURED 2026-09-20 across the eval: loom batches tool calls in 1% of turns (22.2 acting turns for
    // 22.5 calls). The prompt argues for batching at length and is ignored. Since the wall-clock gap against
    // claude-code is ENTIRELY per-turn provider latency (15.5s vs 6.4s, loom overhead 27ms), batching is the
    // only lever that removes calls rather than making them cheaper.
    //
    // This is the measurement that has to exist before any prompt change, or a change is indistinguishable
    // from a placebo. It asserts the FLOOR — three independent reads must not cost three turns.
    // The files are created by `setup` below. An earlier version asked about `deno.json` and `tools/`, which
    // do not exist in the smoke tempdir — so the case measured "can it cope with missing files" (it can: it
    // batched two calls on turn one, then explored) rather than batching. A case must supply what it asks about.
    setup: async (dir: string) => {
      await Deno.writeTextFile(`${dir}/alpha.txt`, "one\ntwo\nthree\n");
      await Deno.mkdir(`${dir}/beta`);
      for (const n of ["a", "b", "c", "d"]) await Deno.writeTextFile(`${dir}/beta/${n}.txt`, "x");
    },
    task: [
      "Three independent questions about this directory. Tell me: the number of lines in alpha.txt,",
      "the number of files in beta/, and the value of 13 * 13. Answer all three, then stop.",
    ].join(" "),
    check: ({ text, trace }) => {
      // It must actually answer, or a fast wrong run would score as efficient.
      if (!/169/.test(text)) return `did not answer 13*13: ${text.slice(0, 120)}`;
      if (!/\b3\b/.test(text)) return `did not answer the line count: ${text.slice(0, 120)}`;
      if (!/\b4\b/.test(text)) return `did not answer the file count: ${text.slice(0, 120)}`;
      const acting = actingTurns(trace);
      // Three independent lookups. One acting turn is ideal; two is acceptable slack. Three means each
      // question cost its own provider round trip, which is the behaviour being measured.
      if (acting > 2) {
        return `${acting} acting turns for three independent lookups — nothing was batched`;
      }
      return null;
    },
  },
];

async function run(c: Case) {
  const dir = await Deno.makeTempDir({ prefix: "smoke-" });
  if (c.setup) await c.setup(dir);
  const t0 = Date.now();
  // ONE ACP SESSION, ONE PROMPT (`loom acp`; this was a task-mode run until 2026-12-20). The answer is the
  // reply's `agent_message_chunk` text, which is what task mode printed on stdout. No LOOM_ACP_TRACE_DIR, so
  // the session lives under `<dir>/.loom/sessions/` exactly as the task run's did.
  const acp = spawnAcp({
    cwd: dir,
    args: ["--provider", MODEL, "--add-dir", dir],
    env: {},
    waitMs: TURN_MS,
  });
  let text = "";
  let refused = "";
  try {
    const sid = await acp.open();
    const done = await acp.prompt(sid, c.task);
    if (done.error) refused = `the prompt failed: ${JSON.stringify(done.error).slice(0, 300)}`;
    text = acp.answer(sid);
  } catch (e) {
    refused = String(e).slice(0, 300);
  } finally {
    await acp.close().catch(() => {});
  }
  const err = acp.err();

  // The trace, found rather than assumed: the session id is generated per run.
  const trace: Msg[] = [];
  const walk = async (d: string) => {
    for await (const e of Deno.readDir(d)) {
      const p = `${d}/${e.name}`;
      if (e.isDirectory) await walk(p);
      else if (e.name === "conversation.jsonl") {
        for (const line of (await Deno.readTextFile(p)).split("\n")) {
          if (line.trim()) {
            try {
              trace.push(JSON.parse(line));
            } catch { /* truncated tail */ }
          }
        }
      }
    }
  };
  await walk(`${dir}/.loom`).catch(() => {});

  const files: Record<string, string> = {};
  for await (const e of Deno.readDir(dir)) {
    if (e.isFile) files[e.name] = await Deno.readTextFile(`${dir}/${e.name}`).catch(() => "");
  }

  // A SILENT STALL is its own failure, checked for every case: exit 0 having done nothing is exactly the
  // bug this file was written for, and no per-case assertion would catch it on a task it half-answered.
  let problem = refused || c.check({ text, trace, files });
  if (!problem && assistantTurns(trace) === 0) problem = "the model produced no assistant turn";
  if (!problem && /never closed|left as text/.test(err)) {
    problem = `loom reported a malformed block: ${err.match(/\[loom\][^\n]*/)?.[0] ?? ""}`;
  }
  await Deno.remove(dir, { recursive: true }).catch(() => {});
  return { ok: !problem, problem, secs: (Date.now() - t0) / 1000, turns: assistantTurns(trace) };
}

if (import.meta.main) {
  const only = Deno.args.find((a) => !a.startsWith("--"));
  const cases = only ? CASES.filter((c) => c.name.includes(only)) : CASES;
  console.log(`smoke: ${cases.length} case(s) against ${MODEL}\n`);
  let failed = 0;
  for (const c of cases) {
    const r = await run(c);
    if (!r.ok) failed++;
    console.log(
      `${r.ok ? "PASS" : "FAIL"}  ${c.name}  (${r.secs.toFixed(0)}s, ${r.turns} turns)` +
        (r.problem ? `\n      ${r.problem}` : ""),
    );
  }
  console.log(`\n${cases.length} case(s), ${failed} failure(s)`);
  Deno.exit(failed ? 1 : 0);
}
