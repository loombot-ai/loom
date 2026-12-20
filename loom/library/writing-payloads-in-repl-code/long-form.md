# writing-payloads-in-repl-code: incidents, `tools.payload`, and traps

Part of the `writing-payloads-in-repl-code` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

## The long form: incidents, `tools.payload`, and traps (absorbed from the global copy, as_of 2026-09-16)

Until 2026-09-27 a longer copy of this entry lived in the global root under the same name, as the pre-shipping
long form (this entry SHIPPED on 2026-09-17, shortened). It was folded in here and removed; these are the facts only it held.

**The incidents, sorted.** The 6th of the six backtick incidents is the same fact from the other side: an
**unescaped** backtick in payload prose, ending the literal early.

| context                                    | incidents |
| ------------------------------------------ | --------- |
| inserting code into a file                 | 3         |
| building a commit message or shell payload | 2         |

**Never put a backtick inside a template literal. Build the payload as an ARRAY of short single-quoted
lines, with `String.fromCharCode(96)` for each backtick, and splice by line INDEX:**

```js
const BT = String.fromCharCode(96);
const add = [
  "  // ink 7 clears on unmount, so read " + BT + "out" + BT + " first",
  "  const drawn = out;",
];
const src = (await Deno.readTextFile(p)).split("\n");
const i = src.findIndex((l) => l.includes("app.unmount();"));
src.splice(i, 2, ...add);
await Deno.writeTextFile(p, src.join("\n"));
```

A single-quoted (or double-quoted) string cannot be terminated by a backtick, so the failure mode is
structurally unavailable rather than merely avoided. This recovered both incidents it was tried on, **first
try both times**, after two failures doing it the other way. Two further reasons the array wins, both
measured:

- **Per-line quote choice.** Only the template literal spans lines, and it is also the only one that
  interpolates, so multi-line text is forced into the single hostile regime. An array lets each line pick
  its own quotes: a line needing backticks and a line needing an apostrophe then need **zero** escapes
  between them, where the two joined into one template literal need three.
- **Error locality.** A bad array element is a one-line problem the parser points at.

**The other failure: MIXED quotes on one line.** Incident 7 happened while writing the long form, and it
was not a backtick: a long assembled line opened with a double quote and closed with a single one.
Switching quote style mid-line to dodge an escape is how it happens — the choice is made for the start of
the line and forgotten by the end. **Pick one quote style per line and let the char-code constants handle
the contents.** If a line needs so much concatenation that its own quoting is hard to see, it is too long —
split it.

**Do not reach for these:**

- `String.raw` — removes backslash escaping but **still interpolates**, and still cannot hold a backtick.
- Triple-quoted strings — do not exist in JS.
- `sh` heredocs built inside a JS literal — level 2 stacked on level 1, the worst of both. (A quoted
  heredoc typed into `repl_sh`, as in the commit-message section above, has no JS layer and is fine.)
- An ARRAY handed to `sh` — it coerces with a COMMA and silently half-works. Measured:
  `sh(['echo one', 'echo two'])` printed `one,echo two`. Array-ness does not turn shell source into data.

**`tools.payload` — where `shq` comes from.** `shq` is not a repl built-in. It lives in `payload.ts` beside
this file, with `run` (a command with an argv ARRAY via `Deno.Command`, optional `stdin` text — no shell
parses anything, one level of escaping) and `writeLines`:

    await loadTools("payload", "<loom checkout>/loom/library/writing-payloads-in-repl-code/payload.ts")
    const { shq, run } = tools.payload

The file is built from char codes and contains no literal quote characters, so the quoting it implements
cannot break its own source. **Correction recorded by the long form:** an earlier version sold
`tools.payload.writeLines` as an escaping helper. It is not — measured byte-identical to
`Deno.writeTextFile` with the lines joined, no escaping advantage at all; the win belongs to the
array-of-lines pattern, not the wrapper. That version also aimed the whole entry at level 2, shell quoting,
which caused **zero** of the real failures.

**`shq` goes around the DATA, never the command** — which is also why it cannot be built into `sh`:
quoting the whole line would turn a command line with `cd` and `&&` in it into a search for a program of
that name. Only the caller knows which parts are data. It is the **third** choice: if no shell is needed,
an array of lines or argv (`tools.payload.run`, `Deno.Command`) avoids the layer entirely.

**Traps that cost real time:**

- `btoa` throws on non-ASCII (see base64 above); if you must base64, encode with `TextEncoder` first.

- `deno fmt` **reflows signatures**, invalidating an anchor placed above one, and a `deno-lint-ignore`
  comment must sit on the exact line it applies to. Locate by line INDEX after formatting, not by matching
  a multi-line literal.
- macOS `sleep` rejects a second argument, so a marker passed as one exits 1 and leaves nothing running: a
  probe asserting that nothing survived then passes while measuring nothing. Misdiagnosed as a quoting bug
  three times.
- An inline `sh -c` payload given to `startWorker.shell` is parsed TWICE and the quotes collapse. Write a
  script file and pass its path: one level, and the script can be inspected and re-run by hand.

Not carried over, on purpose: the long form's two runnable `eval(...)` lines illustrating the doubled
backslash. They are the example the "`deno fmt` can INVERT an escaping example" section above is about —
in single quotes the backslash before a backtick is dropped, so the "correct" line is itself a
SyntaxError.
