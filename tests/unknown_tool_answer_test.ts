// A CALL TO A TOOL THAT DOES NOT EXIST — most often an in-repl verb (`read`, `search`) or a near-miss of a
// real tool (`repl_bash`) called as if it were a top-level tool, which smaller models do. The answer is the
// model's only way to find the right call, so it names the tools that DO exist and says where the verbs
// live. Both lists come from what loom actually holds (the dispatch table typed to `NATIVE_ARGS`, and
// `verbNames`), not from prose.
import { assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { OpenAIProvider } from "../loom/providers/openai.ts";
import type { ChatMessage } from "../loom/providers/types.ts";
import { NATIVE_ARGS } from "../loom/worker/agent.ts";
import { DEFAULT_MAX_CONTEXT, Rollout } from "../loom/worker/rollout.ts";
import { completionSseResponse } from "./fixtures/fake_streams.ts";
import { ttlFloor } from "./rollout_fixtures.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

Deno.test("an unknown tool is answered with the tools that exist and where read() lives", async () => {
  const workdir = await scratchDir("loom-unknown-tool-");
  const bodies: { messages: ChatMessage[] }[] = [];
  const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, async (req) => {
    bodies.push(JSON.parse(await req.text()));
    return bodies.length === 1
      ? completionSseResponse({
        choices: [{
          message: {
            role: "assistant",
            content: "",
            tool_calls: [{
              id: "call_read",
              type: "function",
              function: { name: "read", arguments: '{"path": "notes.md"}' },
            }],
          },
          finish_reason: "tool_calls",
        }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      })
      : completionSseResponse({
        choices: [{ message: { role: "assistant", content: "done" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 20, completion_tokens: 2, total_tokens: 22 },
      });
  });
  const provider = new OpenAIProvider(
    "m",
    "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port + "/v1",
    "sk-test",
  );
  const rollout = new Rollout({
    task: "read notes.md",
    workdir,
    logDir: join(workdir, "logs"),
    provider,
    rolloutTtlSec: ttlFloor(30),
    maxContext: DEFAULT_MAX_CONTEXT,
    mode: "task",
  });
  try {
    const root = rollout.start();
    for (let i = 0; i < 600 && !(root.lastHandoff && root.status !== "running"); i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    assertEquals(bodies.length, 2, "the turn after the unknown call went out");
    const answers = bodies[1].messages.filter((m) => m.role === "tool");
    assertEquals(answers.length, 1);
    const said = JSON.stringify(answers[0].content);
    assertStringIncludes(said, "unknown tool read");
    // Every tool loom sends the provider, so the model can pick the right one.
    for (const tool of Object.keys(NATIVE_ARGS)) assertStringIncludes(said, tool);
    // And where `read` really is: a function in repl_run's code.
    assertStringIncludes(said, "read()");
    assertStringIncludes(said, "inside repl_run");
  } finally {
    await rollout.close();
    await server.shutdown();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

removeScratchAtEnd();
