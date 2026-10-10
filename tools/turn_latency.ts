#!/usr/bin/env -S deno run -A
// Where did a run's wall clock go? Reads a stamped loom transcript and splits it three ways.
//
// Every transcript message carries `at` (when it landed), so the gap between consecutive messages is
// attributable: user -> assistant is a PROVIDER call, assistant -> tool is TOOL work, and a gap with no
// message in between on a parked agent is WAITING. Before `at` existed this question could not be answered
// from a trace at all — measured against claude-code, loom was 2.4x slower per turn with no way to say why.
//
//   deno run -A tools/turn_latency.ts <conversation.jsonl|<agent>/trace/trace.jsonl> [--json]

type Msg = { role?: string; at?: number; content?: unknown; tool_calls?: unknown[] };

function load(path: string): Msg[] {
  const out: Msg[] = [];
  for (const line of Deno.readTextFileSync(path).split("\n")) {
    const t = line.trim();
    if (!t) continue;
    try {
      out.push(JSON.parse(t));
    } catch { /* a truncated last line is normal on a killed run */ }
  }
  return out;
}

function analyse(msgs: Msg[]) {
  const stamped = msgs.filter((m) => typeof m.at === "number");
  const buckets = { provider: 0, tools: 0, other: 0 };
  const calls: number[] = [];
  for (let i = 1; i < stamped.length; i++) {
    const prev = stamped[i - 1], cur = stamped[i];
    const gap = (cur.at as number) - (prev.at as number);
    if (gap < 0) continue; // a compaction rewrite can reorder; skip rather than report a negative
    if (cur.role === "assistant") {
      buckets.provider += gap;
      calls.push(gap);
    } else if (cur.role === "tool" || cur.role === "user") {
      // A `user` message is either a person or loom's own repl output arriving — both are "not the model".
      buckets.tools += gap;
    } else {
      buckets.other += gap;
    }
  }
  const span = stamped.length > 1
    ? (stamped[stamped.length - 1].at as number) - (stamped[0].at as number)
    : 0;
  calls.sort((a, b) => a - b);
  return {
    messages: msgs.length,
    stamped: stamped.length,
    turns: stamped.filter((m) => m.role === "assistant").length,
    span_s: +(span / 1000).toFixed(1),
    provider_s: +(buckets.provider / 1000).toFixed(1),
    tools_s: +(buckets.tools / 1000).toFixed(1),
    other_s: +(buckets.other / 1000).toFixed(1),
    provider_pct: span ? Math.round(100 * buckets.provider / span) : 0,
    median_call_s: calls.length ? +(calls[calls.length >> 1] / 1000).toFixed(1) : 0,
    slowest_call_s: calls.length ? +(calls[calls.length - 1] / 1000).toFixed(1) : 0,
  };
}

if (import.meta.main) {
  const args = Deno.args.filter((a) => !a.startsWith("--"));
  if (!args.length) {
    console.error("usage: turn_latency.ts <trace.jsonl> [--json]");
    Deno.exit(2);
  }
  const r = analyse(load(args[0]));
  if (Deno.args.includes("--json")) {
    console.log(JSON.stringify(r));
  } else {
    if (!r.stamped) {
      console.log(
        "no `at` on any message — this trace predates turn timestamps, so the split is unknowable",
      );
      Deno.exit(1);
    }
    console.log(`messages ${r.messages} (stamped ${r.stamped}), assistant turns ${r.turns}`);
    console.log(`span        ${r.span_s}s`);
    console.log(`  provider  ${r.provider_s}s  (${r.provider_pct}%)`);
    console.log(`  tools     ${r.tools_s}s`);
    console.log(`  other     ${r.other_s}s`);
    console.log(`median provider call ${r.median_call_s}s, slowest ${r.slowest_call_s}s`);
  }
}

export { analyse, load };
