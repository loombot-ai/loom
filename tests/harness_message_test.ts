/**
 * THE HARNESS'S OWN MESSAGES (`loom/provenance.ts`): one constructor, one predicate, and `callResult` as the one
 * reader of a supplied result.
 */
import { assertEquals } from "@std/assert";
import { callResult, harnessMessage, isHarness, noResult } from "../loom/provenance.ts";
import type { ChatMessage } from "../loom/providers/types.ts";

Deno.test("harnessMessage: from loom, about what, in the role and content given — nothing else", () => {
  assertEquals(harnessMessage({ kind: "save" }, "user", "x"), {
    role: "user",
    from: "loom",
    about: { kind: "save" },
    content: "x",
  });
  assertEquals(isHarness(harnessMessage({ kind: "compaction" }, "user", "y")), true);
  assertEquals(isHarness({ role: "user", from: "human", content: "z" }), false);
});

Deno.test("callResult: answered, no-result or absent — read off the fields, never the words", () => {
  const history: ChatMessage[] = [
    { role: "assistant", from: "agent", content: "", tool_calls: [] },
    { role: "tool", from: "tool", tool_call_id: "real", content: "42" },
    noResult("lost", "repl_run"),
    // The same words in a message the harness did not mark are a result like any other.
    { role: "tool", from: "tool", tool_call_id: "worded", content: noResult("").content },
  ];
  assertEquals(callResult(history, "real"), "answered");
  assertEquals(callResult(history, "lost"), "no-result");
  assertEquals(callResult(history, "worded"), "answered");
  assertEquals(callResult(history, "never"), "absent");
});
