# writing-a-tool-module: the worked example, writing the file from repl code, and what was verified

Part of the `writing-a-tool-module` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

## Writing the file from repl code is its own trap

The payload is code, so a backtick or a `${` inside a template literal ends the literal early or
interpolates text you meant to be literal. Do not re-derive the rules here: read
`writing-payloads-in-repl-code` first. Both files in this entry were written through a quoted heredoc,
which has no JavaScript layer at all.

## The worked example

`example.ts` beside this file is the whole thing — two tools, a `spec` documenting both, a `shutdown` you
call yourself (named that rather than `dispose` on purpose: it is the case where the cleanup stays the
author's to call), and a value export to show a non-callable:

    let ticks = 0;
    let timer: number | undefined;

    export function watch(everyMs: number): string { ... }   // restarts the interval
    export function ticksSoFar(): number { return ticks; }
    export function shutdown(): void { ... }                 // clearInterval
    export const VERSION = "1";

    export const spec = {
      watch: {
        description: "Start the tick counter. Call again to restart it.",
        positional: ["everyMs"],
        returns: "a confirmation string",
        inputSchema: {
          type: "object",
          properties: { everyMs: { type: "number", description: "tick interval" } },
          required: ["everyMs"],
        },
      },
      ticksSoFar: { description: "Ticks since the last watch().", returns: "a number" },
      shutdown: { description: "..." },
    };

`await loadTools("tally", "loom/library/writing-a-tool-module/example.ts")` returned, verbatim:

    tools.tally: 3 tools, plus 1 non-callable: VERSION

    tally.shutdown()
      Clear the interval so a reload leaves nothing behind.

    tally.ticksSoFar()
      Ticks since the last watch().
      returns: a number

    tally.watch(everyMs)
      Start the tick counter. Call again to restart it.
      everyMs: number — tick interval
      returns: a confirmation string

Every description, the `everyMs: number — tick interval` line and the `returns:` lines come from the
`spec` export; the sorted order and the `plus 1 non-callable` clause come from loom.

## Verified versus read from code

**Run, in a live repl:** the namespace and the two roots; the report above; `spec`-derived help for
each tool (`help(tools.tally.watch)` matches its block); a value export reachable with no signature;
`spec` excluded from the tool count while still listed by `help(tools.tally)`; the reload replacing the
handle while the old instance's interval kept ticking.

**Read from the source, not exercised:** the 4000-character cap's arithmetic, and the failure modes of
`deno doc` derivation in `loom/worker/docspec.ts`.

**Removed from this page on 2026-09-24**, and worth knowing if you find an older copy: it described a
`dispose` hook that loom called on RELOAD, declared by a `dispose: true` flag in the module's `spec`. It
was built and then ruled out the same day. What replaced it, later the same day, is `unloadTools(name)` —
one verb, run only when you ask, and it finds the cleanup by the plain name `dispose` rather than by a
flag. A reload still runs nothing.
