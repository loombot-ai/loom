// What saving a trace EVERY TURN costs (tracking:session-review-2026-09 item 3), replayed on a real transcript:
// each message is pushed as the agent would push it and `TraceFile.save` runs at every turn boundary (after an
// assistant message, and after the tool results / inputs that follow it). Beside it, the cost the per-turn file
// avoids: rewriting the whole transcript at every boundary, which is what a naive "dump each turn" would be.
//
//     deno run -A tools/sessreview/trace_turn_cost.ts [conversation.jsonl]
import { TraceFile } from "../../loom/traces.ts";

const src = Deno.args[0] ??
  Deno.env.get("HOME") + "/workspace/loom/.loom/sessions/20260915T165403-6f76/conversation.jsonl";
const msgs = (await Deno.readTextFile(src)).split("\n").filter(Boolean).map((l) => JSON.parse(l));
const dir = await Deno.makeTempDir();

function replay(save: (t: unknown[]) => void): number[] {
  const t: unknown[] = [{ role: "system", content: "PROMPT" }];
  const ms: number[] = [];
  for (let i = 0; i < msgs.length; i++) {
    t.push(msgs[i]);
    // A boundary: the next message starts a new group (an assistant turn after inputs, or inputs after one).
    const next = msgs[i + 1];
    if (next && (next.role === "assistant") === (msgs[i].role === "assistant")) continue;
    const t0 = performance.now();
    save(t);
    ms.push(performance.now() - t0);
  }
  return ms;
}

const f = new TraceFile(dir + "/append");
const append = replay((t) => f.save(t));
Deno.mkdirSync(dir + "/whole/trace", { recursive: true });
const whole = replay((t) =>
  Deno.writeTextFileSync(
    dir + "/whole/trace/trace.jsonl",
    t.slice(1).map((m) => JSON.stringify(m) + "\n").join(""),
  )
);
const stat = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const r = (x: number) => Math.round(x * 1000) / 1000;
  return {
    saves: xs.length,
    meanMs: r(xs.reduce((a, b) => a + b, 0) / xs.length),
    p50Ms: r(s[Math.floor(s.length / 2)]),
    p99Ms: r(s[Math.floor(s.length * 0.99)]),
    maxMs: r(s.at(-1)!),
    totalMs: Math.round(xs.reduce((a, b) => a + b, 0)),
  };
};
const lastQuarter = (xs: number[]) => stat(xs.slice(Math.floor(xs.length * 0.75)));
console.log(JSON.stringify(
  {
    src,
    messages: msgs.length,
    bytes: Deno.statSync(f.path).size,
    sameBytes:
      Deno.readTextFileSync(f.path) === Deno.readTextFileSync(dir + "/whole/trace/trace.jsonl"),
    append: stat(append),
    appendLastQuarter: lastQuarter(append),
    wholeEveryTurn: stat(whole),
    wholeLastQuarter: lastQuarter(whole),
  },
  null,
  2,
));
await Deno.remove(dir, { recursive: true });
