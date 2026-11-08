// What the loombot-close trace write costs: the live loombot conversation as the root, plus 16 sub-agents.
// deno run -A tools/sessreview/trace_write_cost.ts [conversation.jsonl]
import { writeTraces } from "../../loom/traces.ts";
const src = Deno.args[0] ??
  Deno.env.get("HOME") + "/workspace/loom/.loom/sessions/loombot/conversation.jsonl";
const t = (await Deno.readTextFile(src)).split("\n").filter(Boolean).map((l) => JSON.parse(l));
const dir = await Deno.makeTempDir();
const agents = Array.from(
  { length: 17 },
  (_, i) => ({
    id: "w-" + i,
    name: "a" + i,
    dir: dir + "/root/agents/a" + i,
    transcript: i ? t.slice(0, 150) : t,
  }),
);
const t0 = performance.now();
await writeTraces(dir, { finalText: "", steps: 1, agents }, {});
console.log(
  JSON.stringify({
    ms: Math.round(performance.now() - t0),
    rootMsgs: t.length,
    agents: agents.length,
  }),
);
await Deno.remove(dir, { recursive: true });
