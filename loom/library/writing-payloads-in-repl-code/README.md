---
name: writing-payloads-in-repl-code
description: Read BEFORE writing a file, a commit message, a brief or a sub-agent message whose text holds backticks, `${...}`, quotes or a backslash — `repl_run`'s `literal` argument carries it as a TOOL ARGUMENT, so it never enters the JS literal at all. The array-of-lines rule and the read-the-anchor rule below are the FALLBACK for the verbs that take text and are NOT `repl_run` (`repl_sh`, `edit`, `board.create`, `workers.x.stdin`). Also where `shq` (tools.payload) comes from.
as_of: "2026-10-19"
---

# Payloads inside `repl_run`

**To put a payload with backticks, `${...}`, quotes or backslashes into `repl_run`, pass it as the `literal` argument — it never enters the JS literal. For a verb with no `literal` (`repl_sh`, `edit`, `board.create`, `workers.x.stdin`), build the text as an array of lines and read the anchor back, as "The rule" below says.** The other escaping layers (`${...}` in a literal, `$` in a `String.replace` replacement, the shell's `git commit -m`, base64) are in [layers.md](layers.md). The measured failure rate and the traps found after an edit (`deno fmt` inverting an example, structure after an anchored edit) are in [evidence.md](evidence.md); the incidents and `tools.payload` / `shq` in [long-form.md](long-form.md); why prose is the worst case in [prose-is-the-worst-case.md](prose-is-the-worst-case.md).

Text you generate that itself contains code passes through the JS literal you write it in, and then
through whatever consumes it. Each is a chance to escape wrongly — and the measured failures cluster
almost entirely in the first.

## The answer, when it applies: `literal`

**`repl_run({ code, literal })` carries the payload as a TOOL ARGUMENT**, and the body reads it as the
variable `literal`:

    repl_run({ code: "await Deno.writeTextFile('notes/plan.md', literal); return 'wrote ' + literal.length;",
               literal: <the text, exactly as it should land> })

Nothing is escaped, quoted or re-parsed on the way. The value is one string field of the exec request
(`{op:'exec', id, code, literal}` in `loom/repl/repl.ts`) and one FORMAL PARAMETER of the body's compiled
`AsyncFunction` (`loom/repl/js/compile.ts`), so it never enters the source the repl compiles. The failure
class this entry is about — a JS literal that ended early, a closing quote lost on a line whose last
character is 「」 — is structurally unavailable rather than carefully avoided.

Three things to know:

- **Do not declare `literal` in the body.** A parameter cannot be redeclared, so `const literal = ...`
  fails to PARSE: one loud failed call, nothing runs, and the harness prints the body back with line
  numbers. It is the price of a name that is rare as a local, and the reason `env`, `text` and `payload`
  were not chosen.
- **It is PER CALL**, like every argument: `globalThis.saved = literal` is how to keep it, and the next
  body that passes no `literal` sees `undefined`.
- **A value is a string, and nothing re-parses it.** Pass JSON as its text if you want structure.

**WHEN IT DOES NOT APPLY.** `repl_sh`, `edit`, `board.create`, `workers.x.stdin` and every other verb
whose TEXT argument is written inside a JS literal still need the rules below. The parameter removes the
PAYLOAD class — text that must survive as bytes — and NOT the CODE-SHAPE class: an unbalanced paren in a
body you are writing still costs you the call.

## The predictor: payloads that EXPLAIN something

3 of the 5 sourced incidents had the backtick inside a **comment in the payload** — prose naming `out`,
`status`, `shell:burst`. The payload was not data, it was prose about code, and naming code means
backticks.

**The risk signal is not that a payload holds shell metacharacters. It is that the payload explains
something.** A well-commented insert is the dangerous case, and the pull toward writing one is strongest
exactly when the change deserves it.

## The rule, for every verb that has no `literal`

`edit`, `board.create`, a `repl_sh` command line, a text argument anything else owns. **Build a payload
as an ARRAY OF LINES, joined.** One level of escaping instead of two, and a stray
backtick breaks one array element instead of the whole call:

```js
const lines = [
  "// a comment naming `out` and `status`",
  "const x = 1;",
];
await Deno.writeTextFile(path, lines.join("\n"));
```

**The trigger for choosing, in one line: if the text you are about to write CONTAINS A BACKTICK (prose
naming code, a markdown code span), do not write it as a template literal.** A backtick is an ordinary
character inside `"..."` or `'...'`, so the array form above costs nothing to switch to, while the
template-literal form needs two escape rules at once and its failure mode is the one that hides.

Better still where it applies: **`edit` with anchors read from the file** — the payload never enters a
literal at all, which is zero levels of escaping rather than one.

## The TOOL matters: `repl_sh` has no JS layer

**Since 2026-10-19 `literal` gives a `repl_run` call the same relief, so `repl_sh`'s founding reason —
a command line that must miss the JS layer — is gone** (`repl_sh` is a delete-candidate in its own
card). What survives is about the SHELL and not about JavaScript, and it applies to `sh()` inside a
body just as much.

Measured 2026-09-24, and it settles the case this entry opens with. The command that died as
`ReferenceError: dir is not defined` inside `repl_run` runs **verbatim** through `repl_sh`, `${dir}` and
all:

    grep -nE 'sessions.*[.]jsonl|[$]{dir}/|join[(]dir, "' tests/sessions_test.ts

Reproduced: 21 matching lines, no error. `repl_sh` takes a command LINE and hands it to the shell, so
there is no template literal to interpolate `${dir}` — the layer that ate the pattern is not there.

**But the SHELL's layer stays, and it fails silently.** With a file whose text contains the literal
`${dir}/x` plus one other line:

    grep -c '${dir}' q.txt    ->  1    single quotes: the pattern stays literal
    grep -c "${dir}" q.txt    ->  2    double quotes: the shell expands it to NOTHING, so the pattern is
                                       EMPTY and matches every line

Both measured, both reproduced. The second is worse than an error: `grep` exits 0 and prints a count, so
the call looks like it worked and the number is a lie.

**The rule.** A command line carrying a regex or a `$` belongs in `repl_sh`, with the pattern
SINGLE-quoted. Use `sh()` inside `repl_run` when you need the structured result (`code`, `stdout`,
`timedOut`) or want to combine the command with JavaScript — and then every rule above is back in force,
`shq()` included.
