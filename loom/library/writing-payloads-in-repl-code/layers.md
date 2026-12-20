# writing-payloads-in-repl-code: every escaping layer, honestly

Part of the `writing-payloads-in-repl-code` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

## `${...}` is the other one: the LITERAL, not the JSON

A template literal containing `${m.source}` throws `ReferenceError: m is not defined`, because
**JavaScript** interpolates it at execution time.

**The JSON layer is NOT where this comes from, and it is not a hazard worth removing.** Measured across
1847 native tool calls — 719 carrying a backtick, 376 carrying `${...}` — **ZERO had unparseable
arguments**: providers escape JSON string payloads correctly (`loom/providers/factory.ts`). Fenced
`repl_run` blocks used to sit in front of that layer and were REMOVED on 2026-09-20, because they cost
something instead: 5 malformed fences and 4 SILENT STALLS per 100 trials, turns that ended having done
nothing, exit 0. The layer that breaks is the PAYLOAD's own literal.

Measured 2026-09-17: an unescaped backtick around the word `tool` inside a
template literal (`SyntaxError: Unexpected identifier 'tool'`, code never ran), and a literal `${...}`
that closed a markdown code span and swallowed a document TITLE into the middle of a sentence — in the
paragraph explaining the `${...}` trap. A payload about the trap, broken by the trap.

For a shell string, do not use a template literal at all; for prose, escape the dollar or break the
sequence.

## A THIRD layer: `$` in a `String.replace` REPLACEMENT

Measured 2026-09-24, while inserting the section above into this very file. The replacement string
contained the prose `` a regex or a `$` belongs in `repl_sh` `` — and in a replacement string, `` $` ``
means **everything before the match**, so `String.replace` spliced the file's first 75 lines into the
middle of a sentence. `deno fmt` then reflowed the wreckage, and the giveaway was a heading count: two
`#` titles and five duplicated headings.

    s.replace(anchor, ins + anchor)     // `$` + a backtick, &, ' or a digit in `ins` is EXPANDED
    s.replace(anchor, () => ins + anchor)  // a FUNCTION replacement: no expansion, ever

**So use a function replacement whenever the new text is prose about code**, which is precisely when it
carries a `$` next to a backtick. And check the STRUCTURE after the write, per the section below: the write reported success, and nothing else would have caught it.

**`edit` IS a refuge from this one, since 2026-09-24.** Its replacement is spliced as bytes — `slice +
new + slice`, and `split`/`join` for `{all: true}` — so no `$` sequence in the new text is ever expanded.
It ended in `before.replace(old, new_)` until then, which corrupted exactly the edits it exists for: a
probe file's first two lines were spliced into the payload while `edit` returned the line numbers
`[3, 4, 5]` as though it had worked. The trap above is a HAND-ROLLED `String.replace`, and a function
replacement is what makes that one safe.

## Levels of escaping, honestly

| approach                                  | levels | note                           |
| ----------------------------------------- | ------ | ------------------------------ |
| `edit` with anchors read from the file    | **0**  | but see the `$` section above  |
| array of lines + `Deno.writeTextFile`     | **1**  | the default                    |
| `Deno.Command` (argv, never shell-parsed) | **1**  | for commands                   |
| `sh` with `shq` around the DATA           | **1**  | `shq` does level 2 for you     |
| `sh` with hand-quoting                    | **2**  | avoid                          |
| `repl_sh`, pattern single-quoted          | **1**  | no JS layer; the shell's stays |

`shq(s)` wraps `s` in single quotes, closing and reopening around the one character single quotes cannot
hold. Inside single quotes `/bin/sh` treats every byte literally, so it is total rather than
best-effort. `JSON.stringify` merely resembles it — double quotes still expand, so it works until the
moment it matters. Measured with a payload containing a subshell, a backquoted command and a star:
passing it through double quotes RAN the subshell.

## Do not reach for base64

It is the obvious escape hatch and it has its own trap: `btoa` is Latin1-only, so an **em-dash in a
comment** throws `InvalidCharacterError`. Prose about code is exactly where em-dashes appear. The
array-of-lines pattern has no such edge.

## The shell spelling: `git commit -m "..."` is the same trap

Everything above is about backticks and `${...}` inside JavaScript. **The identical hazard exists one level out,
in a shell double-quoted string**, and it is easier to miss because no JavaScript is involved:

    git commit -m "the agent reached for the `timeout` BINARY"

Inside `"..."` the shell runs `` `timeout` `` as command substitution. Measured, 2026-09-21: this produced
`/bin/sh: timeout: command not found` on stderr and committed **"reached for the BINARY"** — the word deleted,
a double space left, and the commit created successfully. **A corrupted message is not a failure the exit code
reports**, so nothing draws attention to it.

The same call had already used a quoted heredoc for the FILE it was writing and then reached for `-m "..."` for
the commit message, which is how the guard was applied to one payload and not the other in a single command.

**Rule: any prose containing backticks goes through a quoted heredoc, whatever is consuming it.**

    git commit -q -F - <<'ENDOFMSG'
    ... prose with `backticks` and ${braces}, verbatim ...
    ENDOFMSG

`-F -` reads the message from stdin, `<<'ENDOFMSG'` (quoted delimiter) disables every expansion. Verify with
`git log -1 --format=%B | grep` for a word you expect, because the corruption is silent.
