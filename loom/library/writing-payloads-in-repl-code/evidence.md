# writing-payloads-in-repl-code: how often it fails, and the traps found after an edit

Part of the `writing-payloads-in-repl-code` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

## Not rare: 390 parse failures in 35,489 calls (1.10%)

Counted 2026-10-19 over the whole corpus with `deno task census:repl-payloads --json` — 4 sessions trees,
714 trace files, 726 MB, 2026-09-29 to 2026-10-19:

    35489 repl_run calls        390 that never PARSED — 1.10%, about 20 a day
    366 of those 390 carried a quote in the body that died

Three readings of the same corpus, and only the first measures this class:

| counting rule                                                     | count | what it really counts       |
| ----------------------------------------------------------------- | ----- | --------------------------- |
| the harness's parse sentence, with a `SyntaxError:` line above it | 390   | a body that did not parse   |
| `SyntaxError` AND `js_repl.ts` (this entry's old rule)            | 109   | NOT this class at all       |
| the bare word `SyntaxError`                                       | 1514  | every result that quotes it |

**The old rule cannot see a parse failure, which is why the rate read so low.** `syntaxReport`
(`loom/repl/js/syntax.ts`) formats `"SyntaxError: " + message` and then prints the submitted body with
line numbers — it never emits the STACK — so the text a parse failure arrives in holds no `js_repl.ts`
to find. That rule counted runtime `SyntaxError`s (a `JSON.parse`, a `new RegExp`) plus results that
merely quote both words; the census's own note measures 58 of those as THIS entry being read, and the
bare word is worse still — reading `syntax.ts` matches it.

So count by the pair the harness actually writes: `SyntaxError: <message>` with `[loom] This is a parse
error in the code YOU submitted` immediately below it. The old 0.03% figure (4 in 11723, one session's
trace files) was an artifact of the wrong rule on a small sample, not a smaller problem.

The same pass found `edit: no match` in 7 results, 6 of them real: an anchor whose bytes are not in the
file is a RUNTIME refusal (that call writes nothing), at the same order of frequency. Cheap insurance is an
anchor READ FROM THE FILE rather than retyped — see "The rule" in [README.md](README.md).

**Of the 6 hand-sourced incidents of 2026-09-16, 4 were one typo** — a doubled backslash where a single one was meant:

```js
// In a template literal, ONE backslash before a backtick escapes it — the payload gets a backtick.
// TWO escape the BACKSLASH, so the backtick stays live and ENDS the literal: everything after it is
// reparsed as JavaScript, which is why the reported error appears far below the real fault.
//
// Not shown as runnable lines on purpose: the broken form is a SyntaxError, so any file holding it
// does not parse — and a formatter can rewrite the quoting of an example and INVERT what it teaches.
```

The doubled backslash consumes itself, so the backtick stays live and **ends the literal**. Everything
after it is reparsed as JavaScript.

**So the reported error location lies.** It is `missing ) after argument list` or `Invalid or unexpected
token`, pointing far below the real fault, because the parser has been reading prose as code for twenty
lines by then. Do not study the line it names — look ABOVE it for an unbalanced backtick.

## `deno fmt` can INVERT an escaping example

Measured while promoting this entry. The two lines here were originally single-quoted string literals
passed to `eval`. `deno fmt` rewrote them to double quotes and the escape semantics FLIPPED, so the file
taught the exact opposite of the truth — caught by extracting both lines and RUNNING them, not by
reading them.

So: **an escaping example inside a string literal is not stable under a formatter.** Describe the rule,
or run the example and compare its output to what the prose claims. A skill about escaping is the worst
possible place for an unverified example.

**And the trap is live, not historical.** Writing this very section, the edit that added it hit the
doubled-backslash fault on its own line 15 and never ran. The harness diagnosed it correctly — "lines
15, 28 contain a DOUBLED backslash before a backtick" — and the fix was the rule below: build the
payload as an array of lines and use `String.fromCharCode(96)` for every backtick, so no
backslash-backtick sequence exists in the source at all.

## After an anchored edit on prose, verify the STRUCTURE

A `String.replace` that matches nothing **reports success**. Same for text `deno fmt` has already
reflowed. Two consequences, both measured:

- `if (mut === original) throw` before writing, whenever the edit is a mutation you intend to check.
- After editing a document, assert the structure — **one title, one of each heading** — not merely that
  the replace ran. An anchor appearing twice duplicated 65 lines of a design doc, and it was committed
  that way because "the replace succeeded" was treated as evidence.
