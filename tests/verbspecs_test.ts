import { assertStringIncludes } from "@std/assert";
import { renderSpec } from "../loom/repl/verbspecs.ts";

Deno.test("renderSpec: an argument's format sits beside its type, and an enum's values replace it", () => {
  // What `help(workers.<name>.<tool>)` prints, and so what `startWorker.mcp`'s report carries (`startReport`).
  const out = renderSpec({
    server: "mini",
    name: "since",
    inputSchema: {
      type: "object",
      properties: {
        after: { type: "string", format: "date-time", description: "the moment" },
        order: { type: "string", enum: ["asc", "desc"], description: "which end first" },
        hour: { type: "integer", enum: Array.from({ length: 24 }, (_, i) => i) },
      },
    },
  });
  assertStringIncludes(
    out,
    "after: string (date-time) — the moment",
    "the format, beside the type",
  );
  assertStringIncludes(
    out,
    'order: "asc" | "desc" — which end first',
    "the enum's values, as the type",
  );
  assertStringIncludes(
    out,
    "hour: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | … 14 more",
    "a long enum, cut",
  );
});
