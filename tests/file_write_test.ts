import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { agentSaw, run } from "./rollout_fixtures.ts";

// `file_write` exists for ONE property, and it is the OPPOSITE of `repl_sh`'s. `repl_sh` is sugar over
// `repl_run`, so its test pins the EMBEDDING — a command reaching `sh` intact through `JSON.stringify`.
// A `file_write` built that way would be no better than `repl_run` was, so what is pinned here is that
// no JavaScript is built at all: the text is a tool argument, and the harness writes the file.
//
// WHY THE TOOL EXISTS AT ALL (`tools/repl_payload_census.ts`, 2026-10-19, 22 days, nine session trees):
// 31768 `repl_run` calls, 354 of which never parsed — 333 of those bodies carrying a quote, the
// commonest single cause a line of prose whose closing quote is missing. 1319 calls carried one literal
// of 500 characters or more into a file or a worker, 280 one of 2000 or more.

// A payload that no hand-built literal survives, and every element of it is from this machine's own
// failures: both kinds of quote, a backtick, `${...}`, a heredoc terminator, the corner brackets and
// full-width punctuation the Chinese briefs are full of, an apostrophe ending a line (the exact fault
// behind 333 of those 354), and a trailing backslash.
const NASTY = [
  "# a brief",
  "",
  "他说：「做完把你的分支状态报我，我再合。」—— 不推、不打 tag。",
  "a backtick ` and ${not a hole} and \"double\" and 'single' and （全角）",
  "cat > f <<'LOOM_EOF'",
  "LOOM_EOF",
  "...and a line that ends in a lone quote: '",
  "trailing backslash \\",
  "",
].join("\n");

const bytes = (s: string) => new TextEncoder().encode(s).length;

Deno.test("file_write lands the bytes exactly, whatever the text holds, and makes the directory", async () => {
  // `briefs/` does not exist: the write has to make it, or the tool costs the model a second call.
  const { result, workdir } = await run([
    { tool: "file_write", args: { path: "briefs/plan.md", text: NASTY } },
    { final: "done" },
  ]);
  assertEquals(await Deno.readTextFile(join(workdir, "briefs/plan.md")), NASTY);
  assertStringIncludes(
    agentSaw(result.transcript),
    `wrote ${bytes(NASTY)} bytes to`,
    "the result must say what landed, in bytes",
  );
});

// THE PROPERTY, and the test that goes red when it is broken.
//
// The only way text can reach a repl is as a JavaScript literal — that is what a `repl_run` body IS —
// so "a file_write leaves no repl behind" and "the text never passed through a JS literal" are the same
// statement, and `repl_list` is the observable. An implementation that forwards to `this.repl_run`
// (which is exactly how `repl_sh` is written, and would be the tempting way to reuse its plumbing)
// starts a repl and fails here, whatever the text looks like.
Deno.test("file_write never enters a repl: repl_list still shows none afterwards", async () => {
  const { result } = await run([
    { tool: "file_write", args: { path: "a.txt", text: NASTY } },
    { tool: "repl_list", args: {} },
    { final: "done" },
  ]);
  const saw = agentSaw(result.transcript);
  assertStringIncludes(
    saw,
    "no repls running",
    "file_write must not have started, or used, a repl",
  );
});

Deno.test("file_write refuses a path outside the write scope, and writes nothing", async () => {
  const outside = "/etc/loom-repl-write-must-not-exist.txt";
  const { result } = await run([
    { tool: "file_write", args: { path: outside, text: "nope" } },
    { final: "done" },
  ]);
  assertStringIncludes(agentSaw(result.transcript), "outside the write scope");
  let written = true;
  try {
    await Deno.stat(outside);
  } catch {
    written = false;
  }
  assertEquals(written, false, "a refusal must not have written the file anyway");
});

// The surface: two arguments and no third, and a description that carries the worked example — the same
// two things `repl_sh`'s schema is pinned for.
Deno.test("file_write takes path and text, and its description says what the text is", async () => {
  const { toolSchemas } = await import("../loom/worker/agent.ts");
  const t = toolSchemas().find((x) => x.name === "file_write")!;
  assertEquals(Object.keys(t.parameters.properties).sort(), ["path", "text"]);
  assertEquals(t.parameters.required, ["path", "text"]);
  assertStringIncludes(t.description, "TOOL ARGUMENT");
  assertStringIncludes(
    t.description,
    "file_write({ path:",
    "the worked example must survive edits",
  );
  assert(
    t.parameters.properties.text.description.includes("re-parsed"),
    "the text argument has to say nothing re-parses it",
  );
});
