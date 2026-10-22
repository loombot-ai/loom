import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { compileBody } from "../loom/repl/js/compile.ts";
import { agentSaw, run } from "./rollout_fixtures.ts";
import { removeScratchAtEnd } from "./fixtures/scratch.ts";

// `repl_run`'s `literal` (card t20261019-151158-4da5, named by Xiaohu 2026-10-19).
//
// ONE STRING PARAMETER, whose payload is a TOOL ARGUMENT: it never passes through a JavaScript string
// literal, and it is never spliced into the source the child compiles — it is one more FORMAL PARAMETER
// of the body's `AsyncFunction`. That invariant is what these tests exist for, and it is asserted twice:
// here on the compiled source, and in the run, where the value has to arrive byte-identical.
//
// WHY IT IS WORTH 20 LINES, with the number rather than the impression. `tools/repl_payload_census.ts`
// over today's corpus (4 sessions trees, 714 trace files, 726 MB, 20 days): 35489 `repl_run` calls and
// 390 of them that never PARSED, 366 of those carrying a quote — 1.10%, about 20 a day. The library
// entry's own rule (`SyntaxError` AND `js_repl.ts` in the stack) counts 109 here, and it CANNOT be
// counting parse failures at all: `syntaxReport` formats a message and prints the body, it never emits
// the stack, so a parse failure contains no `js_repl.ts` to find.

// A payload that no hand-built literal survives, and every element of it is from this machine's own
// failures: a backtick, `${...}`, both quote kinds, a lone backslash, a heredoc terminator, the full-width
// punctuation the Chinese briefs are full of, `</script>`, an emoji, and a line ending in a lone quote
// (the fault behind 333 of the corpus's failures).
const PAYLOAD = [
  "# a brief",
  "",
  "a backtick ` and ${not a hole} and \"double\" and 'single' and （全角）",
  "a lone backslash: \\",
  "</script> and an emoji 🐍",
  "cat > f <<'LOOM_EOF'",
  "LOOM_EOF",
  "...and a line that ends in a lone quote: '",
  "",
].join("\n");

const bytes = (s: string) => new TextEncoder().encode(s).length;

Deno.test("THE INVARIANT: the payload is never interpolated into the compiled source", () => {
  const code = "return literal;";
  const seen: Array<{ params: string; body: string }> = [];
  const compiled = compileBody(code, (params, body) => {
    seen.push({ params, body });
    return () => Promise.resolve(undefined);
  });
  assertEquals(seen.length, 1, "the body must be compiled exactly once");
  // THE ASSERTION THE WHOLE CHANGE RESTS ON. A refactor that "helpfully" splices the payload in — a
  // `const literal = "..."` prologue, a line per parameter — goes red HERE: the string handed to the
  // constructor stops being the code. `compile.ts`'s `source` is that same string, and is checked too, so
  // the invariant is readable where the compile happens rather than only in this test.
  assertEquals(
    seen[0].body,
    code,
    "the compiled body must be the code VERBATIM",
  );
  assertEquals(compiled.source, code);
  assertEquals(seen[0].params, "literal", "one formal parameter, named for the tool argument");
  assertEquals(compiled.params, ["literal"]);
});

Deno.test("a payload that is hostile SOURCE still arrives as a value", async () => {
  // If the payload were ever spliced in, this is the shape that would run the spliced part instead of
  // carrying it: it closes a quote, calls out, and opens another.
  const payload = '"); await Deno.writeTextFile("pwned.txt", "x"); ("';
  const compiled = compileBody("return literal;");
  assertEquals(await compiled.run(payload), payload, "the payload is the value, verbatim");
  assert(
    !compiled.source.includes("pwned.txt"),
    "the payload is nowhere in the source",
  );
});

Deno.test("the repl child compiles nothing itself, so the constructor has one caller", async () => {
  // A second `new AsyncFunction(...)` in the child would be a second place the payload could be written
  // into source, where the invariant test above could not see it. `js_repl.ts` is a PROGRAM (importing it
  // installs the repl's globals), which is why this reads it as text instead of importing it.
  const child = await Deno.readTextFile(new URL("../loom/repl/js_repl.ts", import.meta.url));
  assert(
    !child.includes("new AsyncFunction("),
    "the body must be compiled by `js/compile.ts`, whose source is asserted to be the code verbatim",
  );
});

// ── the run: the wire, the binding, and what a body SEES ────────────────────────────────────────────
//
// Everything above is a unit; a parameter to the repl is exactly the kind of change that passes a unit
// test and breaks every agent, so these go through the real path — provider, tool call, `AgentWorker`,
// the exec request, a spawned child and its `AsyncFunction`.

Deno.test("the payload crosses the wire and arrives byte-identical", async () => {
  const { result, workdir } = await run([
    {
      tool: "repl_run",
      args: {
        code:
          'await Deno.writeTextFile("payload.txt", literal);\nreturn "wrote " + literal.length;',
        literal: PAYLOAD,
      },
    },
    { final: "done" },
  ]);
  assertEquals(
    await Deno.readTextFile(join(workdir, "payload.txt")),
    PAYLOAD,
    "the payload must land byte-identical — never escaped, never re-parsed",
  );
  const saw = agentSaw(result.transcript);
  assertStringIncludes(saw, `wrote ${PAYLOAD.length}`, "the body saw the payload as a string");
  assertStringIncludes(saw, `elapsed_ms`);
});

Deno.test("the old way, for comparison: inside `code` the same payload has to be escaped by hand", async () => {
  // This is what the parameter REPLACES, and it is the reason the feature exists: written as a JS literal
  // the SAME bytes need `JSON.stringify` to survive, and every measured failure in the corpus is that
  // escaping (or a missing closing quote) going wrong. Here the escaping is done by the test, correctly;
  // an agent writes it by hand.
  const code = `const p = ${JSON.stringify(PAYLOAD)};\nreturn p.length;`;
  const { result } = await run([
    { tool: "repl_run", args: { code } },
    { final: "done" },
  ]);
  assertStringIncludes(agentSaw(result.transcript), String(PAYLOAD.length));
});

Deno.test("a body that does not ask for it is unaffected", async () => {
  const { result } = await run([
    { tool: "repl_run", args: { code: 'return typeof literal + ":" + (literal === undefined);' } },
    { final: "done" },
  ]);
  assertStringIncludes(agentSaw(result.transcript), "undefined:true");
});

Deno.test("`literal` is PER CALL: it is not remembered by the next body", async () => {
  const { result } = await run([
    {
      tool: "repl_run",
      args: { code: "globalThis.kept = literal; return 'first:' + literal;", literal: "ONE" },
    },
    {
      tool: "repl_run",
      args: { code: "return 'second:' + typeof literal + ':' + globalThis.kept;" },
    },
    { final: "done" },
  ]);
  const saw = agentSaw(result.transcript);
  assertStringIncludes(saw, "first:ONE");
  assertStringIncludes(
    saw,
    "second:undefined:ONE",
    "persistence is `globalThis`, not the parameter",
  );
});

Deno.test("a body that DECLARES `literal` fails to PARSE, in one call, before anything runs", async () => {
  // THE TRAP THE NAME CARRIES, pinned rather than papered over: a parameter cannot be redeclared. It is
  // loud and it costs one call, which is why a rare name was worth more than a familiar one.
  const { result, workdir } = await run([
    {
      tool: "repl_run",
      args: {
        code: "const literal = 1;\nawait Deno.writeTextFile('ran.txt', 'x');\nreturn literal;",
        literal: PAYLOAD,
      },
    },
    { final: "done" },
  ]);
  const saw = agentSaw(result.transcript);
  assertStringIncludes(saw, "Identifier 'literal' has already been declared");
  assertStringIncludes(
    saw,
    "This is a parse error in the code YOU submitted",
    "it is reported as a PARSE error, so the body never ran",
  );
  // The card says the stack names `js_repl.ts`. Measured: it does NOT — `syntaxReport` (`js/repl/js/
  // syntax.ts`) formats `name: message` and prints the submitted code, and never the stack. What names
  // the fault as ours is the harness's own sentence, which is what is asserted above and what the census
  // counts by (see this file's header).
  let ran = true;
  try {
    await Deno.stat(join(workdir, "ran.txt"));
  } catch {
    ran = false;
  }
  assertEquals(ran, false, "a parse failure runs nothing");
});

Deno.test("repl_run's surface: `literal` is an optional string — what it is FOR, and what a MISSING one does", async () => {
  const { toolSchemas } = await import("../loom/worker/agent.ts");
  const t = toolSchemas().find((x) => x.name === "repl_run")!;
  const lit = t.parameters.properties.literal;
  assertEquals(lit.type, "string");
  assertEquals(t.parameters.required, ["code"], "a payload is optional, always");
  // WHAT THE ARGUMENT IS FOR: the bytes that are awkward INSIDE the code — so that they never pass through a
  // JavaScript string literal, which is where the measured payload failures are (card t20261020-041001-f536).
  for (
    const what of ["a quote", "a backtick", "${...}", "a newline", "JavaScript string literal"]
  ) {
    assertStringIncludes(lit.description, what, "the schema says what the payload is for: " + what);
  }
  assertStringIncludes(
    lit.description,
    "PARSE",
    "the trap the name carries has to be in the argument's own description",
  );
  // AND WHAT HAPPENS WHEN IT IS MISSING — the one measured instance that really WAS "forgot to pass it": the
  // body is handed `undefined`, so the error names whatever the caller called on it, not the argument they
  // forgot. MUTANT: drop that sentence and this is red.
  assertStringIncludes(lit.description, "MISSING");
  assertStringIncludes(lit.description, "undefined");
  assertStringIncludes(
    lit.description,
    "Cannot read properties",
    "the error a forgotten payload produces, so the reader is not sent looking in their own line",
  );
  // THE POINTER MOVED, and this assertion follows it to where the fact now prints. Yes: 9b46293
  // shortened `literal`'s description to say this ONCE, in the argument, and the sentence "…goes in
  // `literal`" left the tool's description there — so this line demanded a phrase no description carried,
  // and it was RED on `main` when this branch was cut (found 2026-10-21, card t20261021-002200-79a8). What
  // makes the route discoverable is that `literal` is a PROPERTY of this tool, so it travels with every
  // request — which is what the two assertions at the top of this test pin. What must not come back is a
  // SECOND copy in the tool description, which is the drift the shortening removed.
  // THE TOOL MAY POINT AT THE ARGUMENT; IT MAY NOT DESCRIBE IT A SECOND TIME. The pointer is what tells a
  // reader who only sees the tool that the argument exists; the four carriers belong to the argument's own
  // text, where they are written once (the defect this card started from was that list in two places).
  assertStringIncludes(t.description, "goes in `literal`", "and the tool points at it");
  for (const carrier of ["a backtick", "${...}", "a newline"]) {
    assertEquals(
      t.description.includes(carrier),
      false,
      "the payload is described once, in the argument - the tool only points at it",
    );
  }
  assertStringIncludes(t.description, "\n\n", "paragraph breaks survive");
  assert(bytes(PAYLOAD) > 100, "the payload is not trivially small");
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
