import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { agentSaw, js, metaText, run } from "./rollout_fixtures.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

// `repl_sh` is sugar: the handler wraps the command in generated JavaScript and hands it to the same repl.
// So the tests that matter are the EMBEDDING ones — a command reaching `sh` intact however it is quoted —
// plus the worked example its tool description has to carry. (The five fence-GRAMMAR tests that opened this
// file went with the fenced call syntax in `84918cb`.)

// The command is embedded in generated JavaScript, so quoting is the one thing that must never break. A
// backtick or a ${...} would end a template literal — which is why the handler builds a DOUBLE-QUOTED string
// via JSON.stringify, where neither character is special. This asserts that property directly: evaluate the
// generated fragment and check the command arrives intact.
Deno.test("a command with backticks and ${} survives embedding in generated code", () => {
  const nasty = "echo " + String.fromCharCode(96) + "date" + String.fromCharCode(96) +
    " && echo ${HOME} && grep -E '^[a-z]+ f";
  // The shape the handler generates: `const r = await sh(<lit>)`. Evaluating just the literal is enough.
  const fragment = "(" + JSON.stringify(nasty) + ")";
  assertEquals(eval(fragment), nasty);
});

// A newline in a command is legitimate (a heredoc, a multi-line script) and must not break the generated
// body by ending the statement early.
Deno.test("a multi-line command survives embedding", () => {
  const multi = "cat <<EOF\nline one\nline two\nEOF";
  assertEquals(eval("(" + JSON.stringify(multi) + ")"), multi);
});

// The schema used to say `cmd: a shell command line`, and an agent that reads "line" as a prohibition
// writes five calls for one job. A multi-line script has always worked — both tools hand the string to
// `/bin/sh -c`, where a newline is a statement separator — so the description now says so, AND says what
// goes wrong quietly. Measured 2026-09-23: `false` then `true` on two lines exits 0, `set -e` first exits
// 1, `false && true` exits 1, and an explicit `exit 7` propagates. Two surfaces carry the same behaviour,
// so both are pinned here: the tool schema the provider is sent, and the spec `help(sh)` renders.
Deno.test("repl_sh and sh both say a script is allowed, and whose exit code is reported", async () => {
  const { toolSchemas } = await import("../loom/worker/agent.ts");
  const { NATIVE_SPECS } = await import("../loom/repl/verbspecs.ts");
  const shown: Record<string, string> = {
    repl_sh: String(
      toolSchemas().find((t) => t.name === "repl_sh")!.parameters.properties.cmd
        .description,
    ),
    sh: String(NATIVE_SPECS.sh.inputSchema.properties.cmd.description),
  };
  for (const [which, text] of Object.entries(shown)) {
    assertStringIncludes(text, "multi-line", which + " must permit a script outright");
    assertStringIncludes(text, "LAST", which + " must say whose exit code it reports");
    assertStringIncludes(text, "set -e", which + " must name what makes a script honest");
  }
});

// The trap itself, end to end through the tool: a script whose middle line fails reports SUCCESS, because
// the code belongs to the LAST command. Pinned because it is behaviour an agent will rely on the moment
// the description invites a script — and because the tempting "fix", prepending `set -e` in the handler,
// would silently make every deliberately tolerant command (`cmd || true`, a grep that may find nothing)
// fatal. Mutation-checked with exactly that mutant: it fails on A2 and on the marker count.
Deno.test("a multi-line script runs, and the exit code is the last command — set -e is not implied", async () => {
  const { result } = await run([
    { tool: "repl_sh", args: { cmd: "echo A1\nfalse\necho A2" } },
    { tool: "repl_sh", args: { cmd: "set -e\necho B1\nfalse\necho B2" } },
    { tool: "repl_sh", args: { cmd: "echo C1\nexit 7" } },
    { final: "done" },
  ]);
  const saw = agentSaw(result.transcript);
  // Every line of a plain script runs, including one after a failure.
  assertStringIncludes(saw, "A1", "the first line of a script must run");
  assertStringIncludes(saw, "A2", "and a failing middle line must not stop it");
  // `set -e` is what makes the same script stop AND report.
  assertStringIncludes(saw, "B1");
  assertEquals(saw.includes("B2"), false, "set -e must stop the script at the failure");
  assertStringIncludes(saw, "[exit 1]", "and the failure must then reach the agent");
  // An explicit exit propagates whether or not anything else failed.
  assertStringIncludes(saw, "C1");
  assertStringIncludes(saw, "[exit 7]");
  // TWO markers, not three: the tolerant script reported success and said nothing about the failure. A
  // COUNT, because the absence is the whole point and `!saw.includes("[exit")` would be contradicted by
  // the two markers that must be there.
  assertEquals(
    saw.split("[exit ").length - 1,
    2,
    "the plain script must report no exit code at all — that is the trap the description warns about",
  );
});
Deno.test("repl_sh declares create, so a new named repl is reachable", async () => {
  const { toolSchemas } = await import("../loom/worker/agent.ts");
  const sh = toolSchemas().find((t) => t.name === "repl_sh")!;
  // SORTED, so `killAfterSec` lands between `create` and `name` — it is `repl_sh`-only, and the parity test
  // below explains why it cannot be on `repl_run`.
  assertEquals(Object.keys(sh.parameters.properties).sort(), [
    "cmd",
    "create",
    "killAfterSec",
    "name",
    "pii",
  ]);
});

// `sh` had a `cwd` option and it was REMOVED (Xiaohu's call): a directory belongs in the command
// (`cd X && ...`) or in `Deno.chdir()`, which persists across calls and which a spawned command inherits.
// A third spelling could disagree with those two and no precedence could be stated.
//
// The test is that it THROWS rather than being ignored. A removed option that is silently dropped lets code
// written against the old signature keep running — in the wrong directory — which is the exact failure
// recorded in `verifying-a-fix`: an ignored `cwd` made both sides of an A/B run the same build, and the
// identical output read as reassurance.
Deno.test("sh has no cwd option, and says so instead of ignoring it", async () => {
  const { result } = await run([
    js(
      "try { await sh('pwd', { cwd: '/tmp' }); return 'SILENT'; } catch (e) { return String(e.message); }",
    ),
    { final: "done" },
  ]);
  const seen = metaText(result.transcript);
  assertStringIncludes(
    seen,
    "no " + String.fromCharCode(96) + "cwd" + String.fromCharCode(96) + " option",
  );
  assertStringIncludes(seen, "cd DIR", "the message must name the replacement");
  assertStringIncludes(seen, "Deno.chdir", "and the persistent one");
});

// The options that REMAIN must still work — neither has another spelling, and a timeout cannot be
// expressed inside the command at all.
// `env` went the way of `cwd` and `lines`, and for the same reason, on 2026-09-21. Measured over 118 eval
// traces it was used ONCE — for `{PYTHONPATH: "/testbed"}`, a value needing no escaping — while 3 traces wrote
// the same thing inline as `FOO=bar cmd`. The comment that justified it claimed neither `env` nor `timeout` had
// another spelling, which was simply false for `env`. `timeout` is the one that survives, because the `timeout`
// BINARY does not exist on macOS so it genuinely cannot be written into the command.
Deno.test("the inline spelling of an env var works, since the option is gone", async () => {
  const { result } = await run([
    js("const r = await sh('MARK=kept printenv MARK'); return r.stdout.trim();"),
    { final: "done" },
  ]);
  assertStringIncludes(metaText(result.transcript), "kept");
});

Deno.test("sh rejects an env option rather than ignoring it", async () => {
  // `onlyOptions` is what makes a removal honest: a silently-dropped option would leave an agent believing a
  // variable was set. This is the same guard that catches a typo like `timeOut`.
  const { result } = await run([
    js(
      "try { await sh('true', { env: { A: 'b' } }); return 'accepted'; } catch (e) { return String(e.message).slice(0, 60); }",
    ),
    { final: "done" },
  ]);
  const t = metaText(result.transcript);
  assertStringIncludes(t, "env");
  assertEquals(t.includes("accepted"), false, "a removed option must be refused, not ignored");
});

// `lines` went the same way as `cwd`, and for the same reason. Measured over 155 real `repl_sh` calls it was
// used ZERO times, while 72 of them piped to `head` or `tail` inside the command — which composes
// (`| grep -v WARN | tail -5`) where an argument cannot. It also kept the wrong half: the agent asked for the
// END of output 1.5x more often than the start, and `lines` kept the first N.
Deno.test("repl_sh has no lines option; the pipe does it", async () => {
  const { toolSchemas } = await import("../loom/worker/agent.ts");
  const sh = toolSchemas().find((t) => t.name === "repl_sh")!;
  assert(
    !("lines" in sh.parameters.properties),
    "lines was removed: use `| tail -N` in the command",
  );
  assertStringIncludes(
    sh.description,
    "tail",
    "the description should name the pipe as the way to trim",
  );
});

// The two tools differ only in the payload argument, PLUS one argument each way: `killAfterSec`
// (`repl_sh`-only) and `literal` (`repl_run`-only, added 2026-10-19 with card t20261019-151158-4da5).
// That parity is what makes `repl_sh` free to learn — an agent that knows `repl_run` knows this one —
// and `lines` was removed to establish it (Xiaohu's call). Locked down because any OTHER new argument
// on either side would quietly break it.
//
// WHY `literal` IS NOT MIRRORED: it binds a payload as a formal parameter of the body the agent WRITES,
// and `repl_sh` has no body — it generates one and JSON.stringify's the command into it, which is the
// same relief by a different route. A `literal` on `repl_sh` would be a second way to do nothing new.
//
// **Why `timeout` is a real exception and not the start of drift.** There is no per-exec abort:
// `repl.ts:592` — "Only the agent kills, via `close()`". So a `timeout` on `repl_run` could only kill the
// WHOLE repl, destroying every `x = 1` global, where `repl_sh`'s kills one command and leaves the repl
// intact. Putting the same word on both would give it two blast radii differing by everything, which is
// worse for a learner than one asymmetric argument. Granting per-exec abort would remove the exception —
// `features/merged/repl-sh-has-no-kill-timeout.md` records that as the way to close it properly.
const SH_ONLY = ["killAfterSec"];
const RUN_ONLY = ["literal"];
Deno.test("repl_sh mirrors repl_run: same arguments after the payload", async () => {
  const { toolSchemas } = await import("../loom/worker/agent.ts");
  const by: Record<
    string,
    { parameters: { properties: Record<string, { type?: string }>; required?: string[] } }
  > = {};
  for (const t of toolSchemas()) by[t.name] = t;
  const run = Object.keys(by.repl_run.parameters.properties);
  const sh = Object.keys(by.repl_sh.parameters.properties);
  assertEquals(run[0], "code");
  assertEquals(sh[0], "cmd", "the payload is the only argument that differs");
  assertEquals(
    sh.slice(1).filter((k) => !SH_ONLY.includes(k)),
    run.slice(1).filter((k) => !RUN_ONLY.includes(k)),
    `every argument after the payload must match repl_run, except ${SH_ONLY.join(", ")}`,
  );
  // The same rule the other way: a name in RUN_ONLY that `repl_run` does not have is a stale exception.
  assertEquals(
    RUN_ONLY.filter((k) => !run.includes(k)),
    [],
    "RUN_ONLY names an argument repl_run does not have — remove it from the list",
  );
  // The exception is a LIST, not a hole: an argument added to repl_sh and not declared here still fails.
  assertEquals(
    SH_ONLY.filter((k) => !sh.includes(k)),
    [],
    "SH_ONLY names an argument repl_sh does not have — remove it from the list",
  );
  assertEquals(by.repl_run.parameters.required, ["code"]);
  assertEquals(by.repl_sh.parameters.required, ["cmd"]);
  // `natural` payload args only: the RUN_ONLY exception above is exactly the one that is not here.
  for (const k of run.slice(1).filter((k) => !RUN_ONLY.includes(k))) {
    assertEquals(
      by.repl_sh.parameters.properties[k].type,
      by.repl_run.parameters.properties[k].type,
      `${k} must have the same type in both`,
    );
  }
});

// Found by comparing a FAILED trajectory against a passing one on SWE-bench `sympy-20916` (Xiaohu's idea —
// a fourth eval run would not have found it). The agent called `read(path, {start: 480, end: 600})`, got the
// WHOLE 8.3 KB file back silently, fell back to `sed -n` on the next turn for the range it had just asked
// for, and ran out of budget on a task the same model resolved in 23 turns with a correct call.
//
// A JS object drops unknown keys without a word, so a plausible wrong guess — `{start, end}` is what half
// the ecosystem calls it — cost a turn AND the context, and reported success.
Deno.test("read rejects an option it does not take, and names the right one", async () => {
  const { result } = await run([
    js(
      "await Deno.writeTextFile('f.txt', 'a\\nb\\nc');" +
        "try { await read('f.txt', { start: 1, end: 2 }); return 'SILENT'; }" +
        "catch (e) { return String(e.message); }",
    ),
    { final: "done" },
  ]);
  const seen = metaText(result.transcript);
  assertStringIncludes(seen, "has no", "an unknown option must throw, not be dropped");
  assertStringIncludes(seen, "start", "the message names what was wrong");
  assertStringIncludes(seen, "from", "and what to write instead");
});

// The options it DOES take keep working, and no options at all still means the whole file.
Deno.test("read still honours {from, to} and a bare call", async () => {
  const { result } = await run([
    js(
      "await Deno.writeTextFile('g.txt', Array.from({length: 9}, (_, i) => 'L' + (i + 1)).join('\\n'));" +
        "const part = await read('g.txt', { from: 4, to: 5 });" +
        "const all = await read('g.txt');" +
        "return part.split('\\n').length + '/' + all.split('\\n').length",
    ),
    { final: "done" },
  ]);
  assertStringIncludes(metaText(result.transcript), "2/9");
});

// `{numbers: false}` — the text ALONE. Added because the advice it replaces was worse: a brief handed to a
// sub-agent must not carry `1: ` down its left margin, and the idiom for that was `Deno.readTextFile`, which has
// NO binary guard (`textOf` refuses a NUL byte in the first 8000; `Deno.readTextFile` decodes lossily and
// re-encodes 10 bytes of PNG header as 16). So the unnumbered read belongs on the verb that still refuses.
Deno.test("read({numbers: false}) returns the text alone, and a range still works", async () => {
  const { result } = await run([
    js(
      "await Deno.writeTextFile('n.txt', ['alpha', 'beta', 'gamma'].join('\\n'));" +
        "const plain = await read('n.txt', { numbers: false });" +
        "const ranged = await read('n.txt', { from: 2, to: 3, numbers: false });" +
        "const numbered = await read('n.txt');" +
        "return [plain.startsWith('alpha'), ranged, numbered.includes('1: alpha')].join('|')",
    ),
    { final: "done" },
  ]);
  const seen = metaText(result.transcript);
  assertStringIncludes(
    seen,
    "true|beta\ngamma|true",
    "plain text, a plain RANGE, and the default still numbered",
  );
});

// A non-boolean is refused rather than coerced, and this is not pedantry: `{numbers: "false"}` is TRUTHY, so
// guessing would silently number a payload about to be written to a file — the same silent-wrong class as the
// `{start, end}` incident above, which cost a solved task.
Deno.test("read refuses a non-boolean numbers rather than coercing it", async () => {
  const { result } = await run([
    js(
      "await Deno.writeTextFile('b.txt', 'x\\ny');" +
        "try { await read('b.txt', { numbers: 'false' }); return 'COERCED'; }" +
        "catch (e) { return String(e.message); }",
    ),
    { final: "done" },
  ]);
  const seen = metaText(result.transcript);
  assert(!seen.includes("COERCED"), "a string must not be read as a boolean");
  assertStringIncludes(seen, "numbers must be true or false", "and the message says what to pass");
});
Deno.test("the tool descriptions carry a worked example", async () => {
  // The examples used to live in the system prompt, inside the FENCES block that taught the fenced-call
  // syntax. Removing fences would have deleted them with it, so they moved into the tool descriptions first
  // — which is where an example about a tool belongs, and is just as visible to the model since the
  // description IS the tool description on the wire.
  //
  // Pinned because the loss would be silent: a model with no example still calls the tool, just worse.
  const { toolSchemas } = await import("../loom/worker/agent.ts");
  const byName = Object.fromEntries(toolSchemas().map((t) => [t.name, String(t.description)]));

  assertStringIncludes(
    byName.repl_run,
    'return await read("src/dates.py");',
    "repl_run must show what a call looks like",
  );
  assertStringIncludes(
    byName.repl_sh,
    'grep -rn "parse_dates" src/',
    "repl_sh must show a command, not a JS wrapper — the whole point of the tool",
  );
});

Deno.test("repl_sh killAfterSec kills the command, keeps the partial output, and says so", async () => {
  // The gap this closes: `sh(cmd, {timeout})` existed inside a `repl_run` body but `repl_sh` had no way to
  // bound a hung command at all — so the only way to bound one was to stop using `repl_sh`, which is a
  // structural nudge toward the more expensive call for 21% of them.
  const { result } = await run([
    {
      tool: "repl_sh",
      args: { cmd: "echo BEFORE_KILL; sleep 5; echo NOT_REACHED", killAfterSec: 0.3 },
    },
    { final: "done" },
  ]);
  const saw = agentSaw(result.transcript);
  assertStringIncludes(saw, "BEFORE_KILL", "output printed before the kill must survive it");
  assertStringIncludes(saw, "killed after 0.3s");
  // A DISTINCTIVE marker, not an English word: the first version asserted `!saw.includes("after")`
  // while the success message it must also contain is "killed after 0.3s", so the assertion matched
  // its own expected output and failed for a reason unrelated to the command.
  assertEquals(
    saw.includes("NOT_REACHED"),
    false,
    "the command really was killed, not merely reported",
  );
});

Deno.test("repl_sh with no killAfterSec does not bound the command, and the repl survives one that is bounded", async () => {
  // Two halves of the same decision. No default, because a default would have to be either short enough to
  // kill a legitimate pytest run or long enough not to help (js_repl.ts:740). And the kill is the COMMAND's,
  // not the repl's — a global set before a timed-out command is still there after it, which is the whole
  // reason `timeout` is on repl_sh and NOT on repl_run.
  const { result } = await run([
    js("marker = 'survived'; return 'set'"),
    { tool: "repl_sh", args: { cmd: "sleep 5", killAfterSec: 0.2 } },
    js("return marker"),
    { final: "done" },
  ]);
  const saw = agentSaw(result.transcript);
  assertStringIncludes(saw, "killed after 0.2s");
  assertStringIncludes(saw, "survived", "the repl and its globals outlive a killed command");
});

Deno.test("edit refuses a file that is not UTF-8, and keeps a BOM, rather than rewriting bytes it never touched", async () => {
  // `edit` decodes the whole file and writes the whole file back. A lossy decode turned a Latin-1 0xE9 on a
  // line nobody edited into EF BF BD (measured), and the default decoder silently dropped a UTF-8 BOM.
  const { edit } = await import("../loom/repl/js/fileverbs.ts");
  const dir = await scratchDir("loom-edit-bytes-");
  try {
    const enc = new TextEncoder();
    const latin1 = join(dir, "latin1.txt");
    const bytes = Uint8Array.from([
      ...enc.encode("name = caf"),
      0xe9,
      ...enc.encode("\nversion = 1\n"),
    ]);
    await Deno.writeFile(latin1, bytes);
    const err = await edit(latin1, "version = 1", "version = 2").then(() => "", (e) => String(e));
    assertStringIncludes(err, "UTF-8", "a non-UTF-8 file is refused, naming why");
    assertEquals(await Deno.readFile(latin1), bytes, "and left byte-identical");
    const bom = join(dir, "bom.txt");
    await Deno.writeFile(bom, Uint8Array.from([0xef, 0xbb, 0xbf, ...enc.encode("a = 1\n")]));
    await edit(bom, "a = 1", "a = 2");
    assertEquals(
      [...(await Deno.readFile(bom)).subarray(0, 3)],
      [0xef, 0xbb, 0xbf],
      "the BOM survives an edit",
    );
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
