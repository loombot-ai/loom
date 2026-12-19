// `docSpecs` — specs read out of a module's SOURCE, and the refusals that bound it.
//
// Unit-level rather than through a mount, because the interesting cases are ones a mount cannot even
// reach: a path outside the workdir fails the repl's own read grant first, and a module with a remote
// import cannot be `import()`ed at all. The contract that matters is that every failure yields `{}` so
// the caller can fall back, never a throw.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { docSpecs } from "../loom/worker/docspec.ts";
import { removeScratchAtEnd, scratchDirSync } from "./fixtures/scratch.ts";

function ws(files: Record<string, string>): string {
  const dir = scratchDirSync("loom-doc-");
  for (const [rel, body] of Object.entries(files)) {
    Deno.mkdirSync(join(dir, rel, ".."), { recursive: true });
    Deno.writeTextFileSync(join(dir, rel), body);
  }
  return dir;
}

Deno.test("docSpecs: JSDoc and types become a spec, options members included", async () => {
  // What runtime cannot give: a function object carries only `length`, `name` and `prototype` — JSDoc is
  // stripped from `toString()`, TS types are erased, and `length` stops at the first default. So the
  // members of an options object have no runtime source at all, which is why deriving them from the
  // TYPE removes the drift rather than checking for it.
  const dir = ws({
    "t.ts": `/**
 * Search the changelog.
 * @param version the release to look for
 * @param limit lines of context
 */
export async function findNote(
  version: string,
  opts: { limit?: number; caseSensitive?: boolean } = {},
): Promise<string> { return version + opts.limit + opts.caseSensitive; }
`,
  });
  const spec = (await docSpecs("t.ts", dir)).findNote;
  assertEquals(spec.positional, ["version"], "the options bag is not a positional parameter");
  assertEquals(spec.inputSchema.required, ["version"]);
  assertEquals(spec.description, "Search the changelog.");
  assertEquals(spec.inputSchema.properties.version, {
    type: "string",
    description: "the release to look for",
  });
  assertEquals(spec.inputSchema.properties.limit, {
    type: "number",
    description: "lines of context",
  });
  // No `@param` of its own, so a type and nothing invented.
  assertEquals(spec.inputSchema.properties.caseSensitive, { type: "boolean" });
});

Deno.test("docSpecs: an unrecognised type is left UNTYPED rather than guessed", async () => {
  // A wrong `type` is worse for the agent than none: it will trust it and pass the wrong shape.
  const dir = ws({
    "t.ts": `export function f(cb: (x: number) => void, xs: string[]) { return [cb, xs]; }\n`,
  });
  const spec = (await docSpecs("t.ts", dir)).f;
  assertEquals(spec.inputSchema.properties.cb, {}, "a function type has no JSON Schema equivalent");
  assertEquals(spec.inputSchema.properties.xs, { type: "array", items: { type: "string" } });
});

Deno.test("docSpecs: a defaulted parameter is not required", async () => {
  const dir = ws({ "t.ts": `export function f(a: string, b = 2) { return a + b; }\n` });
  const spec = (await docSpecs("t.ts", dir)).f;
  assertEquals(spec.positional, ["a", "b"]);
  assertEquals(spec.inputSchema.required, ["a"], "b has a default, so it is optional");
});

Deno.test("docSpecs: every failure yields {} so the caller can fall back", async () => {
  // The harness runs with `-A`, so this is the only thing standing between an agent-supplied path and
  // an arbitrary file read. Both sides are `realPath`d, which closes the symlink hole that AGENTS.md §8
  // documents for the repl's own read checks — there, a read is checked on the path as WRITTEN.
  const outside = ws({
    "secret.ts": `/** Never read. */\nexport function s(a: string) { return a; }\n`,
  });
  const dir = ws({
    "remote.ts":
      `import { x } from "https://example.invalid/n.ts";\nexport function f(a: string) { return a + x; }\n`,
    "notcode.txt": `hello\n`,
  });
  Deno.symlinkSync(join(outside, "secret.ts"), join(dir, "link.ts"));

  assertEquals(await docSpecs("link.ts", dir), {}, "a symlink out of the workdir is refused");
  assertEquals(
    await docSpecs(join(outside, "secret.ts"), dir),
    {},
    "an absolute path outside is refused",
  );
  assertEquals(await docSpecs("../escape.ts", dir), {}, "`..` is refused");
  assertEquals(await docSpecs("missing.ts", dir), {}, "a missing file is not an error");
  // Measured: `--no-remote` does NOT rescue this — deno doc exits 1 with no JSON either way, which is
  // exactly why the fallback is mandatory rather than decorative.
  assertEquals(await docSpecs("remote.ts", dir), {}, "an unresolvable graph yields nothing");
});

Deno.test("docSpecs: a non-function export is skipped, not half-described", async () => {
  const dir = ws({
    "t.ts": `export const version = "1.2.3";\nexport function f(a: string) { return a; }\n`,
  });
  const specs = await docSpecs("t.ts", dir);
  assertEquals(Object.keys(specs), ["f"]);
});

Deno.test("docSpecs: the two parameter forms a hand-written module actually uses", async () => {
  // Both of these were found by pointing this at loom's own repl helpers, which is what it was built for
  // before those became Zod schemas — a rest parameter hides under `arg` rather than `left`, and a
  // reserved word is escaped in the source. A mounted skill module hits the same two, so they are pinned
  // here on a fixture instead.
  const dir = ws({
    "t.ts": `/**
 * Join them.
 *
 * @param paths one or more files
 */
export function glue(...paths: string[]) { return paths.join(","); }

/**
 * Replace it.
 *
 * @param path the file
 * @param new_ replacement
 * @param opts.all every match
 */
export function edit(path: string, new_: string, opts: { all?: boolean } = {}) {
  return path + new_ + opts.all;
}
`,
  });
  const specs = await docSpecs("t.ts", dir);
  // Derived as a bare `...` when only `left` was unwrapped, which cost the parameter its name.
  assertEquals(specs.glue.positional, ["...paths"]);
  assertEquals(specs.glue.inputSchema.properties["...paths"].type, "array");
  // The caller passes positionally, so the agent must be shown `new`; deriving `new_` verbatim would be
  // WORSE than no signature, because it is a signature that cannot be typed.
  assertEquals(specs.edit.positional, ["path", "new"]);
  assertEquals(Object.keys(specs.edit.inputSchema.properties), ["path", "new", "all"]);
  assertEquals(specs.edit.inputSchema.properties.all.description, "every match");

  // NOT derivable, and worth pinning so nobody assumes otherwise: a method of an OBJECT LITERAL has no
  // per-method doc node, so a module exporting `export const api = { f() {} }` documents nothing this way.
  assertEquals("api" in specs, false);
});

Deno.test("docSpecs: canonical JSDoc — dotted @param, @returns, @throws", async () => {
  // The CANONICAL spelling for a member of an options object is `@param opts.from`, not a bare
  // `@param from`. `deno doc` reports the tag name verbatim as "opts.from", so keying only on the whole
  // string meant the standard form documented nothing while the non-standard bare form worked — exactly
  // backwards. Both are accepted now, by also keying on the last dot segment.
  //
  // `@returns` and `@throws` earn their place in the rendered help: what the value IS, and the condition
  // that aborts instead of returning, are both things the agent needs before it writes the call.
  const dir = ws({
    "t.ts": `/**
 * Do the thing.
 *
 * @param path the file
 * @param opts.from first line
 * @param opts.to last line
 * @returns the numbered text
 * @throws if the file is binary
 */
export function f(path: string, opts: { from?: number; to?: number } = {}) { return path + opts.from; }
`,
  });
  const spec = (await docSpecs("t.ts", dir)).f;
  assertEquals(spec.description, "Do the thing.");
  assertEquals(
    spec.inputSchema.properties.from.description,
    "first line",
    "dotted @param must match",
  );
  assertEquals(spec.inputSchema.properties.to.description, "last line");
  assertEquals(spec.returns, "the numbered text");
  assertEquals(spec.throws, "if the file is binary");
});

Deno.test("docSpecs: @returns {braces} is a TYPE annotation and gets stripped", async () => {
  // A JSDoc gotcha that cost a real description: `@returns {code, stdout, stderr}` looks like it names the
  // shape and is parsed as a TYPE, so the braces and everything in them vanish and only the trailing prose
  // survives. `sh` shipped for one commit rendering "returns: — decoded, never bytes".
  //
  // Pinned as the BEHAVIOUR rather than fixed, because it is JSDoc's rule, not ours: the fix is to write
  // the shape as prose, and this test is what tells the next person why.
  const dir = ws({
    "t.ts": `/**
 * Run it.
 * @returns {code, stdout} — decoded
 */
export function f(a: string) { return a; }
`,
  });
  const spec = (await docSpecs("t.ts", dir)).f;
  assertEquals(spec.returns, "— decoded", "the braced part is consumed as a type");
});

Deno.test("docSpecs: a tag placed BEFORE the prose swallows it", async () => {
  // The other JSDoc gotcha, measured on `sh`: an `@param` in the middle of the block absorbed every
  // following paragraph into that one parameter's description — the whole design record became `env`'s
  // doc. Tags must come after all prose.
  const dir = ws({
    "t.ts": `/**
 * First line.
 * @param a the arg
 *
 * This paragraph comes AFTER a tag and is swallowed by it.
 */
export function f(a: string) { return a; }
`,
  });
  const spec = (await docSpecs("t.ts", dir)).f;
  assertEquals(spec.description, "First line.");
  assertStringIncludes(
    spec.inputSchema.properties.a.description as string,
    "swallowed",
    "prose after a tag lands in that tag, which is why tags go last",
  );
});

Deno.test("native: the wire schemas are the Zod declarations, with nothing restated", async () => {
  // The native tools were derived from these handler methods' own argument types by `deno doc` until
  // Zod replaced it. The property being checked is the same one — nothing is restated, so the schema the
  // model sees and the object the handler destructures cannot disagree — but now it holds by
  // construction: `z.infer` IS the parameter type, so a renamed property is a type error rather than a
  // silent disagreement. What derivation could never do is CHECK the arguments, which is why it went.
  const { toolSchemas } = await import("../loom/worker/agent.ts");
  const byName = Object.fromEntries(toolSchemas().map((t) => [t.name, t]));

  assertEquals(Object.keys(byName).sort(), [
    "repl_list",
    "repl_run",
    "repl_sh",
    "repl_stop",
    "wait",
  ]);
  // Two required arguments across all the tools, and both for the same reason: a `repl_run` with no code
  // and a `repl_sh` with no command are both meaningless, so the provider should reject them rather than
  // the harness running an empty body.
  assertEquals(byName.repl_run.parameters.required, ["code"]);
  assertEquals(byName.repl_sh.parameters.required, ["cmd"]);
  // `file_write` was here, requiring both of its arguments; it is deleted (2026-10-19) and the write it
  // existed for is `repl_run` + `Deno.writeTextFile`, with the payload in `literal`. Asserted there,
  // in `tests/repl_literal_test.ts`, rather than as a schema with no handler.
  // `timeout` is repl_sh-only — the asymmetry is deliberate and `tests/repl_sh_test.ts` carries the reason
  // (there is no per-exec abort, so the same word on `repl_run` would kill the whole repl instead).
  assertEquals(Object.keys(byName.repl_sh.parameters.properties), [
    "cmd",
    "name",
    "pii",
    "create",
    "killAfterSec",
  ]);
  // `literal` is second because it belongs with `code`: it is the payload the body reads, and the
  // argument the whole feature exists for (card t20261019-151158-4da5).
  assertEquals(Object.keys(byName.repl_run.parameters.properties), [
    "code",
    "literal",
    "name",
    "pii",
    "create",
  ]);
  assertEquals(byName.repl_run.parameters.properties.create.type, "boolean");
  assertEquals(byName.repl_run.parameters.properties.code.description, "JavaScript to run.");
  // `reply` and `callId` are plumbing, not arguments — they must NOT appear.
  assert(!("reply" in byName.repl_run.parameters.properties), "plumbing is not an argument");
  assert(!("callId" in byName.repl_run.parameters.properties));
  // A tool taking nothing declares an empty object rather than nothing at all.
  assertEquals(byName.repl_list.parameters.properties, {});
  assert(!("required" in byName.repl_list.parameters), "nothing is required of a no-argument tool");
  // `$schema` is stripped: it is on every request otherwise, and no provider reads it.
  assert(!("$schema" in byName.repl_run.parameters), "no JSON Schema dialect marker on the wire");
  // The description belongs BESIDE the parameters on the wire, not inside them.
  assert(!("description" in byName.repl_run.parameters), "the tool description is lifted out");
  // MULTI-LINE STRUCTURE SURVIVES onto the wire — the property, asserted without pinning prose. The
  // description is several paragraphs and its newlines are content, not formatting: a provider that
  // collapsed them would leave the model a wall of text.
  //
  // This used to assert `"\n• finished in time"`, a literal from one sentence of the async contract. That
  // is a description of the PROSE, not of the wire behaviour this test is about, so simplifying the
  // wording broke a schema test — which told the author nothing true. If the async contract needs its
  // own assertions they belong beside the prompt, not in a test named for the wire schemas.
  assert(
    byName.repl_run.description.split("\n").length > 3,
    "the multi-line description must reach the wire intact",
  );
  assertStringIncludes(byName.repl_run.description, "\n\n", "paragraph breaks survive");
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
