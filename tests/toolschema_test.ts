// The two lists of native tool names, kept honest against each other.
import { assertEquals } from "@std/assert";
import { NATIVE_TOOL_NAMES } from "../loom/toolschema.ts";
import { NATIVE_ARGS } from "../loom/worker/agent.ts";

Deno.test("NATIVE_TOOL_NAMES matches the tools the agent actually dispatches", () => {
  // `toolschema.ts` holds the names a second time, because the sandboxed repl needs them to explain
  // `repl_list is not defined` and cannot import `agent.ts` (its top-level stdin loop would run).
  // A hand-maintained copy drifts silently, and it drifts in the worst direction: the hint goes quiet
  // for a tool that was renamed, which is exactly the moment an agent needs telling that a native tool
  // is not a JS function.
  //
  // `NATIVE_ARGS` is declared `satisfies Record<typeof NATIVE_TOOL_NAMES[number], z.ZodObject>`, so the
  // COMPILER now catches both directions and this test is a backstop rather than the only guard. Kept
  // because it names the fix in its message and because a `satisfies` clause is one edit from being
  // deleted. Sorted, because neither list's order is meaningful.
  assertEquals(
    [...NATIVE_TOOL_NAMES].sort(),
    Object.keys(NATIVE_ARGS).sort(),
    "add the tool to NATIVE_TOOL_NAMES in toolschema.ts as well as NATIVE_ARGS in agent.ts",
  );
});
