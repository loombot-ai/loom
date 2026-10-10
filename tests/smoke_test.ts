// `tools/smoke.ts` needs Bedrock credentials to RUN, so until this file nothing in it was exercised by
// `deno task check` — which is how a wrong acting-turn count survived the fence removal unnoticed. The
// counting is now a separate function precisely so it can be tested without a model.
import { assertEquals } from "@std/assert";
import { actingTurns, type Msg } from "../tools/smoke.ts";

const fenced = (n: number) =>
  Array.from({ length: n }, () => "```repl_run\nconst x = 1;\nreturn x;\n```").join("\n\n");

Deno.test("actingTurns counts a tool_calls turn", () => {
  const trace: Msg[] = [
    { role: "assistant", content: "I will look.", tool_calls: [{}] },
    { role: "tool", content: "3" },
    { role: "assistant", content: "Three." },
  ];
  assertEquals(actingTurns(trace), 1);
});

Deno.test("actingTurns counts tool_use content blocks, the other provider shape", () => {
  const trace: Msg[] = [
    {
      role: "assistant",
      content: [{ type: "text", text: "looking" }, { type: "tool_use", name: "repl_run" }],
    },
  ];
  assertEquals(actingTurns(trace), 1);
});

Deno.test("a FENCED block in prose is not an act — it has run nothing since 84918cb", () => {
  // The bug this file exists for. A fenced ```repl_run block used to be a call mechanism; `84918cb`
  // deleted `providers/fence.ts` and the dispatch branch, so such a block is now inert text. Counting it
  // made a correctly-batched run look unbatched.
  const trace: Msg[] = [{ role: "assistant", content: `Here is my plan.\n\n${fenced(2)}` }];
  assertEquals(actingTurns(trace), 0, "inert prose must not count as acting");
});

Deno.test("one batched call plus fenced blocks in the same prose counts ONE", () => {
  // The exact false failure: acting was 3 for a turn that made a single call, so the batching case
  // reported "nothing was batched" about a run that batched perfectly.
  const trace: Msg[] = [{
    role: "assistant",
    content: `Doing all three at once.\n\n${fenced(2)}`,
    tool_calls: [{}],
  }];
  assertEquals(actingTurns(trace), 1);
});

Deno.test("actingTurns ignores non-assistant roles and silent turns", () => {
  const trace: Msg[] = [
    { role: "user", content: `do it\n\n${fenced(1)}` },
    { role: "tool", content: "output", tool_calls: [{}] },
    { role: "assistant", content: "no call here" },
    { role: "assistant", content: [{ type: "text", text: "nor here" }] },
  ];
  assertEquals(actingTurns(trace), 0);
});
