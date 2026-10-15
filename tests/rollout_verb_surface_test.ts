/**
 * the LOADING/TYPING verbs: read, edit, loadTools, mount, tools, native arguments, skills.
 *
 * PART 2 of 3 split out of `rollout_surface_test.ts` (4,211 lines, 90 tests, 60.7 s).
 * `deno test --parallel` parallelises FILES, so one module holding a minute of tests is a serial
 * wall however many jobs are free. The cut is at a test boundary and every test below is
 * byte-identical to the one it came from - nothing was deleted, skipped or reworded.
 */
import { BUILTIN_DIR } from "../loom/library.ts";
import { join } from "@std/path";
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { agentSaw, js, metaText, run } from "./rollout_fixtures.ts";

Deno.test("read/edit: a binary file is REFUSED, not silently corrupted", async () => {
  // `Deno.readTextFile` does not throw on binary, it decodes lossily — measured on 10 bytes of PNG
  // header: three U+FFFD, and re-encoding gives 16 bytes. `read` would show mojibake; `edit` would write
  // the lossy text BACK, which destroys the file. Both refuse instead, and the message points at the two
  // verbs that do handle images.
  const { result, workdir } = await run([
    js(`await Deno.writeFile("logo.png", new Uint8Array([0x89,0x50,0x4e,0x47,0,1,2,255,254,65]));
        const before = await Deno.readFile("logo.png");
        let read_err = "none", edit_err = "none";
        try { await read("logo.png") } catch (e) { read_err = e.message }
        try { await edit("logo.png", "A", "B") } catch (e) { edit_err = e.message }
        const after = await Deno.readFile("logo.png");
        return { read_err, edit_err, intact: before.length === after.length && before.every((b,i) => b === after[i]) };`),
    { final: "done" },
  ]);
  const seen = agentSaw(result.transcript);
  assertStringIncludes(seen, "read: logo.png is a binary file");
  assertStringIncludes(seen, "edit: logo.png is a binary file");
  assertStringIncludes(seen, "attach(", "and it says which verb DOES look at an image");
  assertStringIncludes(seen, '"intact":true', "the bytes are untouched — that is the whole point");
  await Deno.remove(workdir, { recursive: true });
});

Deno.test("read/edit: numbered lines, and an edit that does not match REFUSES", async () => {
  // Both verbs exist because of what their absence cost, measured across one session's 55 execs: 34%
  // re-implemented `readTextFile().split("\n")` plus a line-numbering helper, per exec, because `const`
  // does not survive one. And of the 12 execs that wrote a file, only 6 checked whether their
  // `String.replace` had matched — the other 6 could not have known. A `replace` with an absent pattern
  // returns the string unchanged and the write puts it back, so a silent no-op looks exactly like a
  // successful edit. `edit` throws instead, which is the entire point of it being a verb.
  const { result, workdir } = await run([
    js(`await Deno.writeTextFile("f.ts", "one\\ntwo\\nthree\\nfour\\ntwo\\n");
        return await read("f.ts", {from: 2, to: 3});`),
    // Out-of-range bounds clamp: asking for more than exists is how you say "the rest of it".
    js(`return await read("f.ts", {from: 4, to: 999})`),
    // The unique case: it edits, and says which lines moved.
    js(
      `const at = await edit("f.ts", "three", "THREE"); return { at, now: await read("f.ts", {from: 3, to: 3}) };`,
    ),
    // Absent: refused, and told what to do about it.
    js(`try { await edit("f.ts", "nowhere", "x") } catch (e) { return "REFUSED " + e.message }`),
    // A NEAR MISS is the one that costs the detour, so the refusal does the comparing (2026-10-09):
    // "TWO" is not in the file, line 2 says "two", and the message names that line and says the two
    // differ only in case. Measured: two refusals of this shape in one session, one of them re-run as a
    // whole body — which wrote its insert a second time, because "no match" was read as "nothing happened".
    js(`try { await edit("f.ts", "TWO", "x") } catch (e) { return "NEAR " + e.message }`),
    // ... and an ARRAY is not a string, which the note once read as it might be: both measured failures of
    // 2026-10-09 came from that, and neither message named the argument or the fix. This one does, and it
    // runs before the read — the file is untouched, which the cases after it depend on.
    js(`try { await edit("f.ts", ["one", "two"], "x") } catch (e) { return "ARRAY " + e.message }`),
    // Ambiguous: refused, counted, and NOT silently applied to the first one.
    js(`try { await edit("f.ts", "two", "TWO") } catch (e) { return "REFUSED " + e.message }`),
    js(
      `const at = await edit("f.ts", "two", "TWO", {all: true}); return { at, text: await Deno.readTextFile("f.ts") };`,
    ),
    // A REPLACEMENT IS BYTES, not a pattern. `String.replace` reads $& as the match, $1 as a capture and
    // $$ as one dollar — and a payload is code, so it contains dollars. Measured 2026-09-24: a sub-agent
    // writing a dollar-bearing section INTO the payload-traps entry had a file's own lines spliced into it,
    // 75 lines lost, `edit` reporting a plausible range; then it bit me applying the fix, because the fix's
    // own comment names the patterns.
    js(
      `const at = await edit("f.ts", "four", "4 $& $1 $$ done"); return { at, text: await Deno.readTextFile("f.ts") };`,
    ),
    { final: "done" },
  ]);
  const seen = agentSaw(result.transcript);
  assertStringIncludes(seen, "2: two", "numbered, 1-based");
  assertStringIncludes(seen, "3: three");
  assert(!seen.includes("1: one"), "and only the range asked for");
  assertStringIncludes(seen, "4: four", "a `to` past the end clamps rather than throwing");
  assertStringIncludes(seen, '"at":[3]', "it returns the lines it changed");
  assertStringIncludes(seen, "3: THREE");
  assertStringIncludes(seen, "REFUSED edit: no match in f.ts");
  assertStringIncludes(seen, "copy the exact bytes");
  assertStringIncludes(seen, "NEAR edit: no match in f.ts");
  assertStringIncludes(
    seen,
    "The nearest line in the file is 2",
    "the refusal names the line it resented",
  );
  assertStringIncludes(seen, "yours differs only in CASE");
  // What the agent SEES carries no error class — the repl reports the verb's message — so this is the whole
  // of it, and the line after it is the part that had to be rewritten.
  assertStringIncludes(seen, "ARRAY edit: `old` must be ONE string");
  assertStringIncludes(
    seen,
    "lines.join('\\n')",
    "the refusal hands the caller the construction rather than a `.split` TypeError",
  );
  assertStringIncludes(
    seen,
    "carry no backtick and no ${...} interpolation",
    "and the template literal is stated as a CONDITION, not a prohibition",
  );
  assert(
    !seen.includes("split is not a function"),
    "the internal TypeError must never reach the agent",
  );
  assertStringIncludes(
    seen,
    "REFUSED edit: 2 matches in f.ts",
    "ambiguity is counted, not guessed at",
  );
  assertStringIncludes(seen, "{all: true}");
  assertStringIncludes(seen, "TWO\\nTHREE\\nfour\\nTWO", "and {all: true} means every one");
  assertStringIncludes(
    seen,
    "4 $& $1 $$ done",
    "a replacement is written literally: no $& expansion, no $$ collapse",
  );
  assert(
    !seen.includes("4 four"),
    "if $& expanded, the match came back inside its own replacement: " + seen,
  );
  await Deno.remove(workdir, { recursive: true });
});

Deno.test("edit: a non-string anchor or replacement is REFUSED with the join, before any write", async () => {
  // The note invited this (pinned above): "multi-line text is an ARRAY of lines joined". Both halves were
  // measured on 2026-10-09 — `edit(p, ["a", "b"], "c")`, and an array on both sides — and each threw
  // `anchor.split is not a function` out of `anchorHint`, an error naming neither the argument nor the fix.
  // The third case is the worst one because it threw NOTHING: an ARRAY replacement is coerced into the write
  // by `+`, joined with commas, and `edit` returns the lines it changed as though it had been asked for.
  //
  // The refusal must also land BEFORE any write, so the file is compared byte for byte.
  const { edit } = await import("../loom/repl/js/fileverbs.ts");
  // `edit` is declared for strings, which is the contract — these are the calls it has to survive at
  // RUNTIME, from repl code, where the declaration has been stripped.
  const asWritten = edit as unknown as (
    p: string,
    old: unknown,
    nw: unknown,
    opts?: { all?: boolean },
  ) => Promise<number[]>;
  const dir = await Deno.makeTempDir({ prefix: "loom-edit-array-" });
  try {
    const path = join(dir, "f.ts");
    const bytes = new TextEncoder().encode("one\ntwo\nthree\n");
    await Deno.writeFile(path, bytes);
    const cases: [string, unknown, unknown][] = [
      ["an array anchor", ["one", "two"], "THREE"],
      ["an array on both sides", ["one"], ["TWO"]],
      ["an array replacement", "two", ["2", "TWO"]],
      ["a number replacement", "two", 2],
      // The silent one, and the reason this guard is not merely a nicer error. `["two"]` coerces to "two",
      // so the anchor MATCHED — and `old.length` is the ARRAY's length, 1, so the old code spliced one
      // character out and wrote the file, reporting the lines it changed. Measured on the guard's own
      // function before it existed: `edit(p, ["OLD"], X)` turned "OLD" into "XLD".
      ["an array anchor that MATCHES", ["two"], "TWO"],
    ];
    for (const [what, old, nw] of cases) {
      const err = await asWritten(path, old, nw).then(() => "", (e) => String(e));
      assert(
        err.startsWith("TypeError: edit:"),
        `${what} is refused by the verb itself: ${err}`,
      );
      assertStringIncludes(err, "must be ONE string", `${what}: it says what it wanted`);
      assertStringIncludes(
        err,
        "lines.join('\\n')",
        `${what}: and it hands over the construction, so the fix is copyable`,
      );
      assertStringIncludes(
        err,
        "carry no backtick and no ${...} interpolation",
        `${what}: and the template literal is a CONDITION, not a prohibition`,
      );
      assert(
        !err.includes("split is not a function"),
        `${what}: the internal TypeError must never leak: ${err}`,
      );
      assertEquals(await Deno.readFile(path), bytes, `${what}: refused before the WRITE`);
    }
    // The string form still does exactly what it always did: the guard cannot be what refuses a real edit.
    assertEquals(await edit(path, "two", "TWO"), [2], "a string anchor still edits");
    assertEquals(new TextDecoder().decode(await Deno.readFile(path)), "one\nTWO\nthree\n");
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

Deno.test("loadTools: a module becomes tools.<name>.*, and can shadow NOTHING", async () => {
  // One shape for every callable the agent acquires. An MCP server arrives as `workers.<server>.<tool>`;
  // a loaded module used to arrive as BARE GLOBALS, so "what can I call?" had an answer for one and
  // none at all for the other.
  //
  // The shadowing half is the reason this is a simplification rather than a rename. It used to
  // `Object.assign(globalThis, mod)`, so a module exporting `load` or `sh` replaced them permanently —
  // measured, and unrecoverable without `repl_stop`, since the verb needed to load anything else was
  // gone. That needed a `RESERVED` deny-list; under a namespace it cannot happen, and the deny-list is
  // deleted. This test is what that one became.
  //
  // The fixture exports the two names most worth stealing: `mount` (which would take the verb
  // namespace) and `sh` (which would take the global). Neither is reachable — the module's own `mount`
  // lands at `tools.pdf.mount`, several keys away from the one that mounts things.
  const { result, workdir } = await run([
    js(`await Deno.writeTextFile("tool.ts",
          "export const greet = () => 'hi'; export const mount = 1; export const sh = 2;");
        const added = await loadTools("pdf", "tool.ts");
        return { added, called: tools.pdf.greet() };`),
    // A LATER exec: the namespace persists, and the globals a module tried to take are untouched.
    js(`return 'next exec: ' + tools.pdf.greet() + ' sh=' + typeof sh +
        ' verb=' + typeof loadTools + ' stolen=' + tools.pdf.mount`),
    // Discovery is the same route as for a mounted server.
    js("return help(tools.pdf)"),
    // ...and the ROOT namespace is where the verbs are named, which is what the assertion below
    // checks. Without this exec that assertion matches the error text instead and proves nothing.
    js("return help(workers)"),
    // Bare `startWorker(...)` mounts nothing — and the refusal has to TEACH, because an agent that
    // learned the old one-verb form will try it and the error is all it gets. A bare TypeError would
    // say the name is wrong without saying what is right.
    js(`try { await startWorker("pdf", "tool.ts"); return 'CALLABLE' }
        catch (e) { return 'REFUSED BARE: ' + e.message }`),
    // The other old form: `mount(name)` alone once meant "start the declared server". There is no
    // declared set now, so this is the call most in need of redirecting.
    js(`try { await startWorker("slack"); return 'CALLABLE' }
        catch (e) { return 'REFUSED NAME: ' + e.message }`),
    // A path handed to the MCP verb is the likeliest cross-verb mistake, and it says which verb to use
    // instead of spending 15s on a handshake against a file that is not a server.
    js(
      `try { await startWorker.mcp("x", "tool.ts") } catch (e) { return 'REFUSED: ' + e.message }`,
    ),
    { final: "done" },
  ]);
  const seen = agentSaw(result.transcript);
  // It reports a SURFACE, not an array of names — `startReport` in js_repl.ts carries why. The head
  // clause is where the non-callable exports go, which is the one thing the old name array said that a
  // list of signatures cannot: `mount = 1` and `sh = 2` are reachable as values and have no signature.
  assertStringIncludes(
    seen,
    "tools.pdf: 1 tool, plus 2 non-callable: mount, sh",
    "one callable, and the values named rather than dropped",
  );
  assertStringIncludes(seen, "pdf.greet()", "the callable, by its call shape");
  assertStringIncludes(seen, '"called":"hi"');
  assertStringIncludes(
    seen,
    "next exec: hi sh=function verb=function stolen=1",
    "the namespace survives; the global and the mounting verb are both untouched",
  );
  // No KIND on this line, and that is the split doing its work: everything under `tools` is loaded code,
  // so what the help says instead is the pair of facts that distinguish it from a worker — no process, and
  // this repl only. A reader who knows which root they are in already knows the kind.
  assertStringIncludes(seen, "tools.pdf: greet, mount, sh", "listed by help(), with its exports");
  assertStringIncludes(
    seen,
    "no process, no log folder, and another repl of yours cannot see it",
    "and the two facts that are not derivable from the name",
  );
  // The ROOT namespace's help names both verbs that fill it, which is how mounting is discovered.
  assertStringIncludes(seen, "loadTools(name, path)");
  assertStringIncludes(seen, "startWorker.mcp(name, command");
  // The DESCRIPTION, not just the name: the bare name also appears in the `startWorker(...)` refusal,
  // which lands in this same transcript — so asserting the name alone passed with the help line deleted.
  // Measured by mutation.
  assertStringIncludes(
    seen,
    "stopWorker(name): stop one worker",
    "and how it is undone",
  );
  // A bare call mounts nothing, and the message names BOTH sub-verbs — the only teacher an agent on
  // the old form gets. Asserted as text, not as an exception type: "TypeError" would pass for a message
  // that says nothing useful, which is the failure this replaces.
  assert(!seen.includes("CALLABLE'"), "bare startWorker must not mount anything");
  assertStringIncludes(seen, "REFUSED BARE:");
  assertStringIncludes(seen, "startWorker is a NAMESPACE, not a function");
  assertStringIncludes(seen, "loadTools(name, path)", "the module verb is named");
  assertStringIncludes(seen, "startWorker.mcp(name, command)", "and the server verb is named");
  // And the one-argument form is redirected at the server verb, since that is what it used to mean.
  assertStringIncludes(seen, "REFUSED NAME:");
  assertStringIncludes(seen, 'startWorker.mcp("slack", "<command>")');
  assertStringIncludes(seen, "REFUSED:");
  assertStringIncludes(seen, "that is a MODULE, not");
  assertStringIncludes(seen, 'loadTools("x"');
  await Deno.remove(workdir, { recursive: true });
});

Deno.test("loadTools: the RESULT is each tool's signature, arguments and descriptions", async () => {
  // The defect, and it was a documented intention: both mount verbs returned bare NAMES, arguing that
  // "the surface is learned from the call that created it — ... why neither needs a follow-up `help`".
  // Right about WHERE, wrong about WHAT. Measured cost, 2026-09-22: an agent mounted a Slack channel
  // server, saw a tool called `post`, inferred from the name that it took text, and never learned about
  // `paths` — so it hand-rolled the upload against the MCP server, spelled `channel_id` where the
  // parameter is `channelId`, and the ignored key meant the file was created and never shared.
  //
  // The fixture is that tool, deliberately: the argument a name cannot tell you about, and a spelling
  // that is wrong in the obvious guess. The assertion that matters is the one on `paths` WITH its prose —
  // a mutant that returns names, or renders the shape and drops the descriptions, fails on it.
  const CHANNEL = [
    "export const post = (a: unknown) => a;",
    "export const spec = {",
    "  post: {",
    '    description: "Post to the channel: text, and FILES when you name them.",',
    "    inputSchema: {",
    '      type: "object",',
    "      properties: {",
    '        channelId: { type: "string", description: "the channel — spelled channelId, never channel_id" },',
    '        text: { type: "string", description: "the message body" },',
    '        paths: { type: "array", description: "file attachments; a NAME cannot tell you this exists" },',
    "      },",
    '      required: ["channelId", "text"],',
    "    },",
    "  },",
    "};",
  ].join("\n");
  const { result, workdir } = await run([
    js(
      "await Deno.writeTextFile('chan.ts', " + JSON.stringify(CHANNEL) + ");" +
        "const r = await loadTools('channel', 'chan.ts');" +
        "return { sameAsHelp: r.includes(help(tools.channel.post)), report: r };",
    ),
    { final: "done" },
  ]);
  const seen = agentSaw(result.transcript);
  assertStringIncludes(seen, "tools.channel: 1 tool", "the head says what was mounted");
  assertStringIncludes(
    seen,
    "channel.post({ channelId, text, paths? })",
    "the call shape, and which arguments are optional",
  );
  assertStringIncludes(seen, "Post to the channel", "the tool's one-line description");
  // THE assertion: the argument names AND their own prose. Names come back under any mutant; this does
  // not, and neither does a render that keeps the shape and drops the descriptions.
  assertStringIncludes(
    seen,
    "paths: array — file attachments; a NAME cannot tell you this exists",
    "the argument a name could never have told the agent about",
  );
  assertStringIncludes(
    seen,
    "channelId: string — the channel — spelled channelId, never channel_id",
    "including the SPELLING, which is what the failure actually turned on",
  );
  // One renderer, pinned by construction rather than by two assertions agreeing: the report is built
  // from the help text of the function objects the mount installed.
  assertStringIncludes(
    seen,
    '"sameAsHelp":true',
    "the report IS help(tools.channel.post) — a second formatter fails this the moment it differs",
  );
  await Deno.remove(workdir, { recursive: true });
});

Deno.test("help: a LOADED verb prints only arguments a caller can pass, and the printed call works", async () => {
  // t20261009-185511-aee4. The board's specs listed the options BAG as a positional, so help printed
  // `board.show(id, opts?, { dir? })` — a token between the id and the object it named, which reads as an
  // argument of its own and which no caller can supply a value for. This is the reading a caller actually
  // does: parse the line help prints, check every positional name is one the verb's own schema declares,
  // and then CALL all five verbs that way — with `{ dir }`, the field every verb takes, because a `dir` that
  // did not reach the call leaves the record in the default ./tasks and every verb that reads it back
  // fails. The calls are what make the line real; the names alone would pass on a renderer that prints an
  // argument nothing accepts.
  const board = join(BUILTIN_DIR, "task-board/tasks.ts");
  const { result } = await run([
    js(`await loadTools('board', ${JSON.stringify(board)});
        const cut = (t) => t.endsWith('?') ? t.slice(0, -1) : t;
        // The printed line, split the two ways it can be read: every part before the braces is passed
        // positionally, in that order, and the braces are the ONE object holding the fields they name.
        const parse = (sig) => {
          const inner = sig.slice(sig.lastIndexOf('(') + 1, sig.lastIndexOf(')'));
          const parts = [];
          let depth = 0, start = 0;
          for (let i = 0; i < inner.length; i++) {
            const c = inner[i];
            if (c === '{') depth++;
            else if (c === '}') depth--;
            else if (c === ',' && depth === 0) { parts.push(inner.slice(start, i)); start = i + 1; }
          }
          parts.push(inner.slice(start));
          const positional = [], fields = [];
          for (const part of parts) {
            const text = part.trim();
            if (!text) continue;
            if (text.startsWith('{')) {
              for (const f of text.slice(1, -1).split(',')) {
                const name = f.trim();
                if (name) fields.push(cut(name));
              }
            } else positional.push(cut(text));
          }
          return { positional, fields };
        };
        const BOARD = './board-under-test';
        const values = {
          dir: BOARD,
          title: 'Called as printed',
          why: 'help printed an argument nobody can pass',
          acceptance: ['the printed signature is the signature you call'],
          links: ['loom/library/task-board/tasks.ts'],
          tags: ['help'],
          source: { who: 'the card', words: 'a bare opts token between the id and its object' },
          owner: 'agent-printed',
          worktree: 'wt-printed',
          state: 'open',
          note: { who: 'agent-printed', text: 'the call the printed line describes' },
        };
        const wrong = [], calls = {}, sigs = {};
        let id = '';
        for (const verb of ['create', 'list', 'show', 'claim', 'update']) {
          const sig = help(tools.board[verb]).split(String.fromCharCode(10))[0];
          sigs[verb] = sig;
          const { positional, fields } = parse(sig);
          const props = Object.keys(tools.board.spec[verb].inputSchema.properties);
          for (const p of positional) {
            if (!props.includes(p)) {
              wrong.push(verb + ' prints ' + JSON.stringify(p) + ', which its schema does not declare');
            }
          }
          const opts = {};
          for (const f of fields) opts[f] = values[f];
          const args = positional.map((p) => values[p]);
          if (fields.length || args.length === 0) args.push(opts);
          try {
            const got = await tools.board[verb](...args);
            const one = Array.isArray(got) ? got.find((r) => r.id === id) : got;
            if (!one) throw new Error('nothing carrying the id came back: ' + JSON.stringify(got));
            if (verb === 'create') { id = String(one.id); values.id = id; }
            calls[verb] = 'ok';
          } catch (e) { calls[verb] = 'FAILED: ' + e.message; }
        }
        const open = [...Deno.readDirSync(BOARD + '/open')].map((e) => e.name);
        let stray = 'none';
        try { Deno.statSync('./tasks'); stray = 'a call fell back to the default ./tasks'; } catch {}
        return { wrong, sigs, calls, open, stray };`),
    { final: "done" },
  ], { rolloutTtlSec: 60 });
  const seen = agentSaw(result.transcript);
  assert(
    !metaText(result.transcript).includes("error"),
    "the probe must RUN: " + seen.slice(0, 400),
  );
  // The card's own line, pinned: the bare token is gone, and the id is the only thing before the object.
  assertStringIncludes(
    seen,
    '"show":"await board.show(id, { dir? })"',
    "the printed line names the id and the ONE object: " + seen.slice(0, 1600),
  );
  assertStringIncludes(
    seen,
    '"wrong":[]',
    "a positional name must be one the verb's schema declares — a bare opts token is not: " +
      seen.slice(0, 1600),
  );
  for (const verb of ["create", "list", "show", "claim", "update"]) {
    assertStringIncludes(seen, '"' + verb + '":"ok"', verb + ", called exactly as help printed it");
  }
  assertStringIncludes(
    seen,
    '"stray":"none"',
    "all five took the { dir } the printed line names: " + seen.slice(0, 600),
  );
  assertStringIncludes(
    seen,
    '"open":["',
    "the record is in the directory the printed call named",
  );
});

/** N documented tools, each verbose enough that rendering them all would be several times the cap. */
function manyTools(n: number): string {
  const long = "a description long enough to spend characters, ".repeat(6);
  const lines: string[] = [];
  const spec: Record<string, unknown> = {};
  for (let i = 0; i < n; i++) {
    lines.push("export const tool" + i + " = (a: unknown) => a;");
    spec["tool" + i] = {
      description: "tool " + i + ": " + long,
      inputSchema: {
        type: "object",
        properties: { channelId: { type: "string", description: "the channel for tool " + i } },
        required: ["channelId"],
      },
    };
  }
  lines.push("export const spec = " + JSON.stringify(spec) + ";");
  return lines.join("\n");
}

Deno.test("loadTools: a big surface is CAPPED, and says what it dropped and how to get it", async () => {
  // The one judgement call in reporting signatures, and it is measured rather than guessed: slack-mcp on
  // this machine renders 108 tools in 66,515 characters (mean 616, one tool alone at 7,890). That is ~17k
  // tokens carried on every turn for the rest of the session. The bound is in CHARACTERS, not tool count,
  // because one verbose tool is the same problem as thirty terse ones — 30 here, and no count of tools
  // would place the cap for both cases.
  //
  // A silent truncation would be the same class of bug as the one the report exists to fix, so what is
  // dropped is counted, named while the names fit, and paired with the verb that gets the rest.
  const { result, workdir } = await run([
    js(
      "await Deno.writeTextFile('many.ts', " + JSON.stringify(manyTools(30)) + ");" +
        "const r = await loadTools('many', 'many.ts');" +
        "return { chars: r.length, shown: (r.match(/many\\.tool\\d+\\(/g) || []).length, report: r };",
    ),
    { final: "done" },
  ]);
  const seen = agentSaw(result.transcript);
  const chars = Number(seen.match(/"chars":(\d+)/)?.[1]);
  assert(chars > 0, "the exec must report the size: " + seen);
  assert(chars <= 4000, "the whole report stays under the 4,000-char cap, got " + chars);
  // ...and it is really signatures, not a stub that fits by saying nothing.
  assert(chars > 1200, "what fits must still be full signatures, got " + chars);
  assertStringIncludes(
    seen,
    "tools.many: 30 tools",
    "the head counts the WHOLE surface, not the shown part",
  );
  assertStringIncludes(seen, "many.tool0({ channelId })", "the first tools are reported in full");
  assertStringIncludes(seen, "channelId: string — the channel for tool 0", "with their arguments");
  // What was dropped: counted, named, and routed to the verb that answers for it.
  const dropped = seen.match(/\+(\d+) not shown \(4000-char cap\): (tool\d+)/);
  assert(dropped, "truncation must NAME what it dropped and why: " + seen);
  assertStringIncludes(
    seen,
    "help(tools.many.<tool>) for one signature",
    "and the verb that gets a dropped signature",
  );
  assertStringIncludes(seen, "help(tools.many) for every name", "and the one that lists them all");
  // Every tool is accounted for: shown + dropped = the surface. A mutant that drops tools without
  // counting them, or counts them wrong, fails here rather than merely looking tidy.
  const shown = Number(seen.match(/"shown":(\d+)/)?.[1]);
  assertEquals(shown + Number(dropped[1]), 30, "shown plus dropped is the whole surface");
  assert(shown > 0, "something is shown in full, or the cap is reporting nothing");
  await Deno.remove(workdir, { recursive: true });
});
Deno.test("tools: NO name is RESERVED — a module called `mount` loads and is reachable", async () => {
  // **This test INVERTED with the apps rename, and the inversion IS the change.** It used to assert that
  // `mount` was refused: `tools.mount` was attached NON-ENUMERABLY over the very object that held the
  // mounted namespaces, so a module or server by that name was shadowed and unreachable, with
  // `Object.keys(tools)` unable to show the collision either. `RESERVED_TOOL_NAMES` was the guard, at
  // this end and in `Session.#mountServer`.
  //
  // The verbs are GLOBALS now, so neither root holds one: no verb, no field, nothing to shadow — and the
  // list and BOTH of its enforcement sites are deleted. So every name an agent might pick has to work,
  // which is what this pins from the agent's side. A mutant that keeps a reserved list fails here.
  //
  // The three names are the history of that list: `mount` was the last entry, `unmount` was retired when
  // the verb moved down a level (2026-09-22), and `help` had been dead since the WeakMap replaced the
  // `.help` property — all three are ordinary names now, and the globals are why.
  const { result, workdir } = await run([
    js(`await Deno.writeTextFile("tool.ts", "export const greet = () => 'hi';");
        const out = {};
        for (const name of ['mount', 'unmount', 'help']) {
          out[name] = (await loadTools(name, 'tool.ts')).includes(name + '.greet') +
            ':' + tools[name].greet();
        }
        // ...and the GLOBALS are untouched by a namespace of the same name, because they never lived on
        // this object: the verbs are where they always were, and help(help) still answers — which is the
        // half a reader would fear this breaks.
        out.verbsIntact = typeof loadTools + ',' + typeof startWorker.mcp + ',' + typeof stopWorker;
        out.helpVerbIntact = typeof help + ',' + help(help).slice(0, 4);
        out.inventory = help(tools);
        return out;`),
    { final: "done" },
  ]);
  const seen = agentSaw(result.transcript);
  for (const name of ["mount", "unmount", "help"]) {
    assertStringIncludes(
      seen,
      `"${name}":"true:hi"`,
      `"${name}" must load AND be callable at tools.${name}: nothing on \`tools\` can shadow it now`,
    );
  }
  assertStringIncludes(
    seen,
    '"verbsIntact":"function,function,function"',
    "the verbs are globals, so a namespace named after one cannot displace them",
  );
  assertStringIncludes(
    seen,
    '"helpVerbIntact":"function,help',
    "and the help VERB still works with a loaded namespace sitting at tools.help",
  );
  // The inventory lists all three by name, which is the proof they are ordinary namespaces rather than
  // something hidden behind a verb.
  for (const name of ["mount", "unmount", "help"]) {
    assertStringIncludes(
      seen,
      `tools.${name}: 1 export`,
      `the inventory must list ${name} like any loaded module`,
    );
  }
  await Deno.remove(workdir, { recursive: true });
});
Deno.test("the OLD spellings are gone with NO tombstone — undefined, not a namespace that explains itself", async () => {
  // **The rename deleted the redirect as well as the names** (`tracking:tools-and-workers-split`).
  // `apps`, `mountApp` and `unmountApp` are gone, and so is the `deadNamespace` proxy that had been bound
  // at `tools` and `workers` to explain the two renames before this one — ten dead spellings, each naming
  // its replacement.
  //
  // Why it went rather than being updated: a redirect is for a MIGRATION and a migration needs an end.
  // That one outlived its own, and this rename made it actively WRONG rather than merely stale, because
  // `tools` and `workers` mean something again. Xiaohu, 2026-09-23, on the same question for the `img`
  // hint: "delete too, no need to keep" — one rule beats a defensible exception.
  //
  // The property is therefore NEGATIVE and has to be asserted from the agent's side: the old identifiers
  // do not exist at all, and reaching one is an ordinary ReferenceError with no mapping attached. A mutant
  // that helpfully re-binds any of them fails here.
  const { result, workdir } = await run([
    js(`const out = {};
        out.gone = [typeof apps, typeof mountApp, typeof unmountApp].join(",");
        out.roots = [typeof tools, typeof workers].join(",");
        out.verbs = [typeof loadTools, typeof startWorker, typeof stopWorker].join(",");
        try { apps.pdf; out.reach = "WORKED" } catch (e) { out.reach = e.message }
        out.helpTools = help(tools);
        out.helpWorkers = help(workers);
        return out;`),
    { final: "done" },
  ]);
  const seen = agentSaw(result.transcript);
  assertStringIncludes(
    seen,
    '"gone":"undefined,undefined,undefined"',
    "the old names must not be bound to anything — not even to something that refuses",
  );
  assertStringIncludes(
    seen,
    '"roots":"object,object"',
    "and the two that replaced them are ordinary namespaces",
  );
  assertStringIncludes(seen, '"verbs":"function,function,function"');
  assertStringIncludes(
    seen,
    "apps is not defined",
    "reaching a dead root is a plain ReferenceError: no hint, no mapping, no tombstone",
  );
  // The tombstone's own words, anywhere the agent saw: "is GONE" was what it said, and this is the
  // assertion that fails if a later commit brings the redirect back in any form.
  assert(!seen.includes("is GONE"), `no surface may explain a retired name any more: ${seen}`);
  assert(!seen.includes("mountApp"), `and no help text may still spell the old verb: ${seen}`);
  await Deno.remove(workdir, { recursive: true });
});
Deno.test("stopWorker is DISCOVERABLE: help(workers) and the bare-start refusal both name it", async () => {
  // The defect being fixed is not the spelling, it is discovery: a verb nobody can find is a verb nobody
  // uses, and before this the only places that named it were the help text and the refusal — so those
  // two are exactly what must carry the new name. `help(workers)` is what an agent calls to answer "what
  // can I call here"; the refusal from a bare `startWorker(...)` is the only teacher an agent on an old
  // form gets. (The system prompt is the third place, asserted separately, since it is read once and
  // these are read on demand.)
  const { result, workdir } = await run([
    js("return help(workers)"),
    js(`try { await startWorker("slack"); return 'CALLABLE' }
        catch (e) { return 'REFUSED: ' + e.message }`),
    { final: "done" },
  ]);
  const seen = agentSaw(result.transcript);
  // Each assertion matches text that ONLY its own source carries: `help(workers)` describes the verb after
  // a colon, the refusal says "drops one again". Asserting the bare name is what a mutation showed to be
  // worthless here — both execs land in one transcript, so either surface alone satisfied it.
  // The inventory line gained "from whichever repl of yours mounted it" with `tracking:agent-level-apps`:
  // a worker is the AGENT's, so the verb had to stop reading as a thing this repl can do to its own
  // mounts only. The clause after the colon is still what only `help(workers)` carries.
  assertStringIncludes(
    seen,
    "stopWorker(name): stop one worker, whichever kind, from whichever repl of yours started it",
    "help(workers) must name the verb that ends a worker, and say what it does",
  );
  assertStringIncludes(
    seen,
    "stopWorker(name) ends one again",
    "and the refusal must name it beside the three that start, not only them",
  );
  // The old spellings do not survive AT ALL (see the no-tombstone test), so no SURFACE may print one: a
  // help text or a refusal that still says `unmountApp` would be teaching a verb that no longer exists.
  assert(
    !seen.includes("unmountApp") && !seen.includes("mountApp"),
    `no surface may still spell it the old way: ${seen}`,
  );
  await Deno.remove(workdir, { recursive: true });
});

Deno.test("prompt: stopping is NAMED in the prompt, in every capability form", async () => {
  // The half of this change that is easy to lose, and the reason it is a test and not a careful commit:
  // the prompt documented the two mount verbs and STOPPED there. An agent that
  // mounted something was never told it could be closed — and an MCP server it started held a CHILD
  // PROCESS for the rest of the run. `help(workers)` has said so all along, but only to an agent that
  // already suspects there is something to look for, and the prompt is what it reads before any of that.
  //
  // Both capability forms, because both can START something: a REMOTE server even under `--no-repl-sh`,
  // where what is denied is spawning. A form that can start must be able to undo it.
  const { buildSystem } = await import("../loom/worker/agent.ts");
  for (const allowSh of [true, false]) {
    const p = buildSystem({ allowSh });
    assertStringIncludes(
      p,
      "`await stopWorker(name)`",
      `allowSh=${allowSh}: the verb must be named`,
    );
    assertStringIncludes(
      p,
      "taking its process with it",
      `allowSh=${allowSh}: and what goes on running if it is never called`,
    );
    // THERE IS NO SWEEP, and the prompt says so where an agent would otherwise try one: the verb this
    // replaced had a no-argument form, and a model that half-remembers it would read `undefined` as
    // "nothing to stop". Dropping it cost nothing — a finished worker holds neither a slot nor its name —
    // and the sentence is what stops the old habit.
    assertStringIncludes(
      p,
      "there is no sweep",
      `allowSh=${allowSh}: an agent that learned the sweep must be told it is gone`,
    );
    for (const dead of ["mountApp", "unmountApp", "apps.<name>", "tools.mount"]) {
      assert(!p.includes(dead), `allowSh=${allowSh}: never the old spelling (${dead})`);
    }
  }
});

Deno.test("mount: a module's own JSDoc becomes its spec, options members included", async () => {
  // The point of `/doc`: an agent writing a helper module writes ordinary JSDoc, not a parallel `spec`
  // export, so deriving from source is the only thing that stays true. It also closes the options hole
  // for mounted tools outright rather than by checking — the members come FROM the type, so there is no
  // second copy that can drift.
  //
  // Runs in the harness because it spawns `deno doc`, and a repl allowed to spawn `deno` has escaped
  // every other flag (`deno run -A`); the repl needs no `run` grant for this.
  const { result, workdir } = await run([
    js(`await loadTools('rel', 'tools.ts'); return help(tools.rel.findNote)`),
    { final: "done" },
  ], {
    files: {
      "tools.ts": `/**
 * Search the changelog for a release note.
 * @param version the release to look for
 * @param limit how many lines of context to keep
 */
export async function findNote(
  version: string,
  opts: { limit?: number; caseSensitive?: boolean } = {},
): Promise<string> {
  return version + opts.limit + opts.caseSensitive;
}
`,
    },
    rolloutTtlSec: 30,
  });
  const saw = agentSaw(result.transcript);
  assertStringIncludes(
    saw,
    "rel.findNote(version, { limit?, caseSensitive? })",
    "signature from source",
  );
  assertStringIncludes(saw, "Search the changelog", "JSDoc prose becomes the description");
  assertStringIncludes(saw, "version: string — the release to look for", "@param on its own line");
  assertStringIncludes(
    saw,
    "limit: number",
    "an OPTIONS member, with its type — the hole this closes",
  );
  assertStringIncludes(saw, "caseSensitive: boolean", "including one with no @param of its own");
  assert(!saw.includes("undocumented"), `derived, so the fallback must not fire: ${saw}`);
  await Deno.remove(workdir, { recursive: true }).catch(() => {});
});

Deno.test("mount: the undocumented fallback says WHICH of its causes applies", async () => {
  // The fallback used to end every case with "its source could not be read for JSDoc", including the
  // case where `/doc` answered perfectly well. The two ask opposite things of the agent reading it —
  // write the documentation, or stop expecting derived docs in this run — so asserting the wrong one is
  // worse than saying nothing. See `undocumentedWhy` in `js_repl.ts`.
  //
  // Both branches are driven for real, with nothing stubbed inside the harness:
  //   answered    `deno doc` runs and maps `note` but NOT `Widget`: a class has no `def.params`, so
  //               `mapDoc` skips it (`docspec.ts:188`) however much JSDoc sits above it.
  //   not answered `globalThis.fetch` is replaced for the duration of ONE mount. It is the only thing
  //               `call("/doc")` uses, so the mount site takes its `catch` exactly as it would in a run
  //               whose harness never answered — no need for a real `deno doc` failure, which every
  //               layer of `docSpecs` swallows into an empty answer anyway. Restored in a `finally`,
  //               because every other verb in the repl posts to the bridge too.
  const { result, workdir } = await run([
    js(`await loadTools("lib", "lib.ts");
        return { widget: help(tools.lib.Widget), note: help(tools.lib.note) };`),
    js(`const real = globalThis.fetch;
        globalThis.fetch = () => { throw new Error("no bridge (test)") };
        try {
          await loadTools("dead", "lib.ts");
          return help(tools.dead.note);
        } finally { globalThis.fetch = real }`),
    js(`await loadTools("cls", "onlyclass.ts"); return help(tools.cls.Widget);`),
    { final: "done" },
  ], {
    files: {
      "lib.ts":
        "/** Reads a release note. */\nexport function note(v: string): string { return v }\n" +
        "/** Renders one, and deno doc maps no part of it. */\nexport class Widget { render() {} }\n",
      "onlyclass.ts": "/** The only export, and not a shape deno doc maps. */\n" +
        "export class Widget { render() {} }\n",
    },
    rolloutTtlSec: 30,
  });
  const saw = agentSaw(result.transcript);
  // 1. `/doc` answered and named `note`, so the source WAS read and the message must not blame it.
  assertStringIncludes(saw, "`/doc` read this module but derived nothing for this export");
  assert(!saw.includes("could not be read for JSDoc"), `the false claim must be gone: ${saw}`);
  // The documented sibling still derives — so the fallback fired for the class alone, not because
  // derivation was broken for the whole mount.
  assertStringIncludes(saw, "Reads a release note.");
  // 2. `/doc` threw: nothing was read at all, and it says that instead of blaming the source.
  assertStringIncludes(saw, "the `/doc` call failed in this run, so no source was read for JSDoc");
  // 3. Answered, but nothing derived for ANY export: the one case where "could not be read" is still
  //    possible, and it is offered as one of two possibilities rather than asserted.
  assertStringIncludes(saw, "derived nothing for any export of this module");
  // The call shape survives in every case — it is what stops a TypeError, and the reason to keep it.
  assertStringIncludes(saw, "dead.note(v");
  await Deno.remove(workdir, { recursive: true }).catch(() => {});
});

Deno.test("native: a wrongly-typed argument is REFUSED, not silently coerced", async () => {
  // The one thing derivation could never do, and the reason the schemas are Zod values now. The arguments
  // arrive as `Record<string, unknown>`; every handler's parameter type was a claim about them rather than
  // a check, so a wrong type took whichever default the code happened to reach for:
  //
  //   wait({seconds: "soon"})   parked for the full TEN MINUTES (`typeof seconds === "number"` was false,
  //                             so it fell through to MAX_WAIT_SEC) — a whole run budget, silently.
  //   repl_run({code: 123})     ran `String(123)` as a program.
  //   repl_stop({name: 7})      stopped `default`, not the repl the model meant.
  //
  // Each of those looks like the model's mistake in the transcript. A refusal that NAMES the property is
  // the difference between a lost run and a corrected call — and it is a reply rather than a throw,
  // because a throw escapes the loop's try (which guards only the provider) and fails the whole worker.
  const t0 = Date.now();
  const { result } = await run([
    { tool: "wait", args: { seconds: "soon" } },
    { tool: "repl_run", args: { code: 123 } },
    { tool: "repl_stop", args: { name: 7 } },
    { final: "done" },
  ], { rolloutTtlSec: 30 });
  const meta = metaText(result.transcript);
  assertStringIncludes(meta, "[loom] wait: seconds");
  assertStringIncludes(meta, "expected number");
  assertStringIncludes(meta, "[loom] repl_run: code");
  assertStringIncludes(meta, "[loom] repl_stop: name");
  // The refusal is what makes this cheap: parking for ten minutes is the failure being prevented, so the
  // wall clock is the assertion. `wait()` with nothing running returns at once anyway, which is why the
  // bad value has to be the thing that stops it.
  assert(Date.now() - t0 < 20_000, `refused calls must not park: ${Date.now() - t0}ms`);
  // And nothing ran: `123` never became a program.
  assert(!meta.includes("elapsed_ms"), `no exec should have happened: ${meta.slice(0, 300)}`);
});

Deno.test("repl: every callable the repl installs answers `help(x)`", async () => {
  // The guard for the gap that produced this test. `attachHelp()` registers the renderer, and it was called
  // where a namespace was BUILT — `buildWorkers` at two levels — so anything installed by a plain
  // `g.read = read` had none. Measured: `read`, `edit`, `img`, `sh` and the mount verb were all
  // undocumented, while the prompt told the agent `help` is how you find out what something takes. An
  // agent could only discover otherwise by spending a turn.
  //
  // JS has no runtime signature metadata to fall back on — `fn.length` stops at the first default,
  // `fn.toString()` is source text, and TS types are erased — so the description has to be ATTACHED,
  // and something has to check it was. That is this test: it does not judge the wording, only that no
  // callable is silent.
  //
  // `help` ITSELF is checked, because it is the one verb whose absence hides every other: the mechanism
  // that documents the surface cannot be the one thing outside it.
  const { result } = await run([
    js(`const missing = [];
        const undoc = (x) => help(x).startsWith('no help');
        for (const n of ['read', 'edit', 'attach', 'sh', 'help']) {
          const v = globalThis[n];
          if (typeof v === 'function' && undoc(v)) missing.push(n);
        }
        // BOTH roots, and the verbs that fill them. A root whose help is silent is a root an agent cannot
        // inventory at all, and tools is the one a careless split would forget, since nothing pushes to it
        // and its renderer is only ever attached by a load.
        for (const [ns, obj] of [['tools', tools], ['workers', workers]]) {
          if (undoc(obj)) missing.push(ns);
        }
        if (undoc(loadTools)) missing.push('loadTools');
        if (undoc(startWorker)) missing.push('startWorker');
        if (undoc(stopWorker)) missing.push('stopWorker');
        if (undoc(unloadTools)) missing.push('unloadTools');
        for (const k of Object.keys(startWorker)) {
          if (undoc(startWorker[k])) missing.push('startWorker.' + k);
        }
        // A stdin worker's own surface, from a REAL worker: there is no handle to construct any more, so
        // this starts one — which is also what makes it honest, since workers.<name> is built by the start.
        await startWorker.shell('probe', 'sleep 30');
        if (undoc(workers.probe)) missing.push('workers.probe');
        for (const k of Object.keys(workers.probe)) {
          if (typeof workers.probe[k] === 'function' && undoc(workers.probe[k])) {
            missing.push('workers.probe.' + k);
          }
        }
        await stopWorker('probe');
        return missing.length ? 'MISSING: ' + missing.join(', ') : 'ALL DOCUMENTED';`),
    { final: "done" },
  ], { rolloutTtlSec: 30 });
  assertStringIncludes(agentSaw(result.transcript), "ALL DOCUMENTED");
});

Deno.test("repl: a documented signature matches the function's REAL parameters", async () => {
  // The invariant: a spec cannot silently disagree with the code it describes. Rename a parameter and
  // forget the spec, and the agent reads a signature that no longer exists — the help text is still present
  // and still looks right, so nothing else catches it.
  //
  // A CHECK rather than generation, deliberately. `deno doc --json` can derive all of this from source
  // (measured: it exposes param names, TS types, options-object members, JSDoc and @param tags), so
  // generating the specs is possible. But the two docs have different AUDIENCES — JSDoc serves whoever
  // reads the code, a spec description serves the agent ("copy the bytes out of `read`" is advice, not
  // a type doc) — so generating moves that prose rather than removing it, and adds a checked-in artifact
  // plus a task to refresh it: the staleness shape `installGlobal()` was deleted for. A check buys the
  // invariant without any of it.
  //
  // Runtime, not `deno doc`, because these verbs and a worker's own members are properties of object
  // literals and have no per-method doc nodes. `Function.prototype.toString()` works for every form.
  //
  // NO REGEXES in the body: it travels through a template literal, where `\?` collapses to `?` and
  // turns /\?$/ into the invalid /?$/. First version of this test did exactly that and PASSED anyway —
  // the parse-error report echoes the submitted source, which contained the success sentinel, so the
  // assertion matched an error dump. Hence the metadata assertion below, which an echo cannot satisfy.
  const { result } = await run([
    js(`const cut = (t, end) => t.endsWith(end) ? t.slice(0, -end.length) : t;
        const params = (fn) => {
          const src = String(fn);
          const open = src.indexOf('(');
          if (open < 0) return [];
          let depth = 0;
          for (let i = open; i < src.length; i++) {
            if (src[i] === '(') depth++;
            else if (src[i] === ')' && --depth === 0) {
              return src.slice(open + 1, i).split(',')
                .map((t) => t.trim().split('=')[0].split(':')[0].trim())
                // A trailing underscore escapes a reserved word (new_); the caller passes positionally,
                // so documenting it as 'new' is the honest thing.
                .map((t) => cut(t.startsWith('...') ? t.slice(3) : t, '_'))
                .filter(Boolean);
            }
          }
          return [];
        };
        const documented = (fn) => {
          const sig = help(fn).split(String.fromCharCode(10))[0];
          // lastIndexOf, because a display name can contain parens: 'workers.<name>.stdin(text)'.
          const inner = sig.slice(sig.lastIndexOf('(') + 1, sig.lastIndexOf(')'));
          const brace = inner.indexOf('{');
          return (brace >= 0 ? inner.slice(0, brace) : inner).split(',')
            .map((t) => cut(t.trim(), '?'))
            .map((t) => t.startsWith('...') ? t.slice(3) : t)
            .filter(Boolean);
        };
        const bad = [];
        const check = (label, fn) => {
          const real = params(fn), doc = documented(fn);
          doc.forEach((d, i) => {
            if (real[i] !== d) {
              bad.push(label + ': documented "' + d + '" at ' + i + ', source has "' + real[i] + '"');
            }
          });
          // The OTHER direction, which walking the documented names cannot see: a real parameter that
          // nothing documents. An agent then has no way to learn the argument exists. Expected arity is
          // the documented positionals plus ONE if the signature shows an options brace, since the bag
          // itself is deliberately not a positional name.
          const sig = help(fn).split(String.fromCharCode(10))[0];
          const want = doc.length + (sig.indexOf('{') >= 0 ? 1 : 0);
          if (real.length > want) {
            bad.push(
              label + ': takes ' + real.length + ' parameters but documents ' + want +
                ' — undocumented: ' + real.slice(want).join(', '),
            );
          }
        };
        for (const n of ['read', 'edit', 'attach', 'sh']) check(n, globalThis[n]);
        for (const k of Object.keys(startWorker)) check('startWorker.' + k, startWorker[k]);
        check('stopWorker', stopWorker);
        check('unloadTools', unloadTools);
        // A real app, because there is no handle to construct: workers.<name> is built by the mount, so the
        // only way to check its two members against their specs is to have one.
        await startWorker.shell('probe', 'sleep 30');
        for (const k of Object.keys(workers.probe)) {
          if (typeof workers.probe[k] === 'function') check('workers.probe.' + k, workers.probe[k]);
        }
        await stopWorker('probe');
        return bad.length ? 'DRIFT: ' + bad.join(' | ') : 'SIGNATURES AGREE';`),
    { final: "done" },
  ], { rolloutTtlSec: 30 });
  // FIRST: the body must have RUN. A parse error echoes the source back, so any sentinel the code
  // contains would also appear in the failure — this is the assertion that cannot be faked.
  assert(
    !metaText(result.transcript).includes("error"),
    `the check itself must run: ${agentSaw(result.transcript).slice(0, 400)}`,
  );
  assertStringIncludes(agentSaw(result.transcript), "SIGNATURES AGREE");
});

Deno.test("repl: a documented OPTION is one the body actually reads", async () => {
  // The bigger half of the drift problem: most parameters live in an options object, and the signature
  // check only covers POSITIONAL names. Rename `opts.from` to `opts.start` and the spec still advertises
  // `from`, the agent still passes `from`, and it is silently ignored — no error, no wrong answer, just
  // an option that does nothing.
  //
  // Three outcomes per documented member, and the middle one is what keeps this free of false
  // positives: read locally -> verified; FORWARDED wholesale (`...opts`, or `opts` passed on) ->
  // skipped, because the consumer is out of reach from here — the harness, or a HELPER in the same file.
  // `sh` is the second kind since 2026-10-12: the verb is a wrapper around `runSh`, and the option is read
  // there; neither -> drift.
  const { result } = await run([
    js(`const params = (fn) => {
          const src = String(fn);
          const open = src.indexOf('(');
          if (open < 0) return [];
          let depth = 0;
          for (let i = open; i < src.length; i++) {
            if (src[i] === '(') depth++;
            else if (src[i] === ')' && --depth === 0) {
              return src.slice(open + 1, i).split(',')
                .map((t) => t.trim().split('=')[0].split(':')[0].trim())
                .filter(Boolean);
            }
          }
          return [];
        };
        // The options members are whatever the signature lists inside the braces.
        const optionNames = (fn) => {
          const sig = help(fn).split(String.fromCharCode(10))[0];
          const open = sig.indexOf('{');
          if (open < 0) return [];
          return sig.slice(open + 1, sig.indexOf('}')).split(',')
            .map((t) => t.trim())
            .map((t) => t.endsWith('?') ? t.slice(0, -1) : t)
            .filter(Boolean);
        };
        const positionalCount = (fn) => {
          const sig = help(fn).split(String.fromCharCode(10))[0];
          const inner = sig.slice(sig.lastIndexOf('(') + 1, sig.lastIndexOf(')'));
          const brace = inner.indexOf('{');
          return (brace >= 0 ? inner.slice(0, brace) : inner).split(',').filter((t) => t.trim()).length;
        };
        // Is 'name' used as a BARE identifier (forwarded), rather than as 'name.member'? String
        // patterns cannot answer this: the transpiler reformats object literals, so '{ ..., opts }' in
        // source becomes 'opts' alone on a line and the ', opts }' pattern never appears. This scans for the
        // identifier with non-identifier characters either side, and no a dot after it.
        const ident = (c) =>
          (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') ||
          c === '_' || c === '$';
        const usesBare = (src, name) => {
          for (let i = src.indexOf(name); i >= 0; i = src.indexOf(name, i + 1)) {
            const before = i === 0 ? ' ' : src[i - 1];
            const after = src[i + name.length] === undefined ? ' ' : src[i + name.length];
            if (!ident(before) && !ident(after) && after !== '.') return true;
          }
          return false;
        };
        const bad = [], skipped = [];
        const check = (label, fn) => {
          const members = optionNames(fn);
          if (!members.length) return;
          const real = params(fn);
          const bag = real[positionalCount(fn)];
          const src = String(fn);
          if (!bag) {
            bad.push(label + ': documents options but takes no options parameter');
            return;
          }
          // The whole object handed on — its members are read by the harness, not here.
          const bodyOnly = src.slice(src.indexOf(')') + 1);
          const forwarded = usesBare(bodyOnly, bag);
          const destructured = src.includes('} = ' + bag);
          for (const m of members) {
            if (src.includes(bag + '.' + m)) continue;
            if (destructured && src.includes(m)) continue;
            if (forwarded) {
              skipped.push(label + '.' + m);
              continue;
            }
            bad.push(label + ': documents "' + m + '" but the body never reads ' + bag + '.' + m);
          }
        };
        for (const n of ['read', 'edit', 'attach', 'sh']) check(n, globalThis[n]);
        for (const k of Object.keys(startWorker)) check('startWorker.' + k, startWorker[k]);
        check('stopWorker', stopWorker);
        return (bad.length ? 'DRIFT: ' + bad.join(' | ') : 'OPTIONS AGREE') +
          (skipped.length ? ' [forwarded, unverifiable here: ' + skipped.join(', ') + ']' : '');`),
    { final: "done" },
  ], { rolloutTtlSec: 30 });
  assert(
    !metaText(result.transcript).includes("error"),
    `the check itself must run: ${agentSaw(result.transcript).slice(0, 400)}`,
  );
  assertStringIncludes(agentSaw(result.transcript), "OPTIONS AGREE");

  // Close the loop on the FORWARDED ones. The repl cannot see the harness that consumes them, so each is
  // verified by a BEHAVIOUR test that passes the option from a real repl and watches it take effect. This
  // used to grep rollout.ts for `opts.<member>`, which says the file mentions it, not that it works; the
  // list below says which test proves each one, and a newly forwarded option fails here until it has one.
  //   sh.killAfterSec               repl_sh_test "repl_sh killAfterSec kills the command, keeps the partial output, and says so"
  //   startWorker.agent.procBudget  rollout_e2e_agent_test "e2e: a budget-1 agent is a leaf"
  //   startWorker.agent.ttlSec      rollout_e2e_agent_test "e2e: a ttlSec expiry HANDS OFF"
  //   startWorker.agent.loomDir     workdir_library_test "a SUB-AGENT given an explicit loomDir ..."
  //   startWorker.agent.provider    subagent_provider_test "an explicit provider serves the child's requests ..."
  //   startWorker.agent.maxContext  subagent_provider_test "an explicit provider ... maxContext sets its threshold"
  const saw = agentSaw(result.transcript);
  const mark = "[forwarded, unverifiable here: ";
  const listed = saw.includes(mark)
    ? saw.slice(saw.indexOf(mark) + mark.length, saw.indexOf("]", saw.indexOf(mark)))
      .split(",").map((e) => e.trim()).filter(Boolean).sort()
    : [];
  assertEquals(
    listed,
    [
      "sh.killAfterSec",
      "startWorker.agent.loomDir",
      "startWorker.agent.maxContext",
      "startWorker.agent.procBudget",
      "startWorker.agent.provider",
      "startWorker.agent.ttlSec",
    ],
    "a forwarded option needs a behaviour test that passes it from a repl; name it in the list above",
  );
});

Deno.test("skills: THE USER LIBRARY reaches the OS GRANT, not just the prompt", async () => {
  // The 2x2 this repo has been bitten by: a capability stated in the prompt but not granted (or
  // granted but not stated) costs the agent a turn discovering the truth, and the guard test for `sh`
  // once checked only one of the two flags and passed while the prompt promised `fetch` to a repl with
  // no network. So this asserts the GRANT — an actual write from inside the repl — and the wording test
  // in library_test.ts asserts the prompt. Both halves or neither.
  //
  // The run is HANDED a temp home (`home`), so nothing here can touch the real `~/.loom/library` — and
  // the process-wide HOME, which every sibling file in a --parallel lane shares, is never moved.
  //
  // WHAT MOVED (2026-10-05): the switch is gone. `--library` (RolloutOptions.libraryDir) IS the user
  // library now, so "granted" and "denied" are expressed by pointing it at the home's own tree and at
  // somewhere else - which is the same 2x2, one flag fewer.
  const home = await Deno.makeTempDir({ prefix: "loom-home-" });
  try {
    const target = `${home}/.loom/library/probe/SKILL.md`;
    const body = `try {
      await Deno.mkdir(${JSON.stringify(`${home}/.loom/library/probe`)}, {recursive: true});
      await Deno.writeTextFile(${JSON.stringify(target)}, "---\\nname: probe\\n---\\n");
      return "WROTE";
    } catch (e) { return "DENIED " + e.constructor.name; }`;

    const granted = await run([js(body), { final: "done" }], {
      // THE USER LIBRARY, named: with a `home` and no flag this is where it lands anyway, and naming it
      // is what says so out loud.
      rollout: { home, libraryDir: `${home}/.loom/library` },
    });
    assertStringIncludes(
      agentSaw(granted.result.transcript),
      "WROTE",
      "granted: the write must land",
    );
    assertEquals(
      await Deno.stat(target).then(() => true, () => false),
      true,
      "and the file exists",
    );

    await Deno.remove(target);
    // A DIFFERENT user library, so `<home>/.loom/library` is nobody's to write: the grant is a real
    // boundary rather than a wording, which is the half this test exists for.
    const elsewhere = await Deno.makeTempDir({ prefix: "loom-lib-elsewhere-" });
    const denied = await run([js(body), { final: "done" }], {
      rollout: { home, libraryDir: elsewhere },
    });
    const saw = agentSaw(denied.result.transcript);
    assertStringIncludes(saw, "DENIED", `denied: the write must be refused, got: ${saw}`);
    await Deno.remove(elsewhere, { recursive: true }).catch(() => {});
    assertEquals(
      await Deno.stat(target).then(() => true, () => false),
      false,
      "and nothing may reach the personal tree",
    );
  } finally {
    await Deno.remove(home, { recursive: true }).catch(() => {});
  }
});

Deno.test("logs: a child's folder nests inside its parent's, reachable by ls alone", async () => {
  // The bug this layout removes. `describe()` advertised `logPath` = `<logdir>/w-2.log` while that
  // worker's repl wrote `<logdir>/w-2-default.log` — a different file, named by a convention the
  // reader had to already know. Measured: an EMPTY `w-2.log` was read as "the subagent has hung"
  // while 227 KB of its progress sat in a file nothing advertised.
  //
  // So this test is deliberately written the way the confused reader was: start from the ONE field
  // loom publishes for the parent, and walk down by SHAPE (`agents/`, then `repl/`) with no id or
  // filename spelled out. If that cannot reach the child's output, the class of bug is back.
  const { rollout } = await run([
    js(`k = await startWorker.agent('scraper', '.', 'KID: work'); return 'spawned';`),
    { tool: "wait", args: { seconds: 15 } },
    { final: "done" },
  ], {
    procBudget: 8,
    rolloutTtlSec: 60,
    routes: {
      "KID: work": [
        js("console.log('CHILD PROGRESS LINE'); return 'kid value';"),
        { final: "kid done" },
      ],
    },
  });

  const parent = rollout.root!.describe().logDir;
  const kids = [...Deno.readDirSync(join(parent, "agents"))].filter((e) => e.isDirectory);
  assertEquals(
    kids.length,
    1,
    "the child's folder is INSIDE the parent's `agents/`, not a sibling",
  );
  // The NAME and nothing else: you navigate by name, and no reader decodes a worker id to find
  // something. The id is in `meta.json`, which is where decision 4 of the design puts it.
  const kid = [...rollout.workers.values()].find((w) => w.name === "scraper")!;
  assertEquals(kids[0].name, "scraper");
  assert(!kids[0].name.includes(kid.id), "the id must not be in the path any more");
  // ...and the child's own advertised folder is that same path — the two ways of finding it agree.
  assertEquals(kid.describe().logDir, join(parent, "agents", kids[0].name));
  // The child's repl output, reached without knowing any filename in advance.
  const body = Deno.readTextFileSync(
    join(parent, "agents", kids[0].name, "repl", "default", "stdout"),
  );
  assertStringIncludes(body, "CHILD PROGRESS LINE");
  assertStringIncludes(body, "kid value", "a returned value is in the log too");
  // ONE field, so there is nothing to pick wrong. `logPath` naming a single file is what created
  // the class of bug, and its absence is the fix — not an extra field beside it.
  assert(
    !("logPath" in rollout.root!.describe()),
    "logPath must be gone, not merely joined by logDir",
  );
});
