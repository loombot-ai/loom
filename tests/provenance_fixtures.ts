// Shared by the provider-body tests: a stored transcript, and a key walker. Not a test file.
import type { ChatMessage } from "../loom/providers/types.ts";
import { stored } from "../loom/worker/agent.ts";
import { summaryMessage } from "../loom/compact.ts";

/**
 * A transcript exactly as the agent STORES one — through the real writers (`stored`, `summaryMessage`) and
 * with the `from`/`about`/`at` keys every stored message carries, and the `shown` a reply with a picture does. What the provenance tests send.
 */
export function storedTranscript(): ChatMessage[] {
  const common = { from: "user" as const, name: "user", at: 1, seq: 0 };
  return [
    { role: "system", content: "sys" },
    { ...stored({ ...common, kind: "input", text: "[loom] a person typed this" }), at: 2 },
    {
      role: "assistant",
      from: "agent",
      at: 3,
      // The pictures this reply showed the human (`loom/shown.ts`): loom-only, like `from`.
      shown: { "page.png": "0123456789abcdef0123456789abcdef.png" },
      content: "on it ![](page.png)",
      tool_calls: [{ id: "c1", type: "function", function: { name: "repl_run", arguments: "{}" } }],
    },
    { role: "tool", from: "tool", at: 4, name: "repl_run", tool_call_id: "c1", content: "ok" },
    stored({
      ...common,
      from: "w-1",
      name: "scout",
      kind: "handoff",
      worker: "agent",
      status: "idle",
      blocks: [],
    }),
    stored({
      ...common,
      from: "w-0",
      name: "default",
      kind: "output",
      source: "repl",
      blocks: [{ type: "text", text: "2" }],
    }),
    summaryMessage("what happened", "/archive.jsonl", 3),
  ];
}

/** Every KEY anywhere in a request body — so a field cannot hide one level down. */
export function keysIn(v: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(v)) { for (const x of v) keysIn(x, out); }
  else if (v && typeof v === "object") {
    for (const [k, x] of Object.entries(v)) {
      out.add(k);
      keysIn(x, out);
    }
  }
  return out;
}
