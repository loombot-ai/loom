# writing-a-tool-module: how a module documents itself, and what the load hands back

Part of the `writing-a-tool-module` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

## How a module documents itself

JavaScript keeps **no documentation at runtime** — a function object carries `length`, `name` and
`prototype`, JSDoc is stripped from `toString()`, TS types are erased, and `length` stops at the first
default. So a description either is declared or does not exist. Two sources, in this order:

1. **A `spec` export, keyed by export name.** Each entry has the shape an MCP tool's spec arrives in —
   `Omit<ToolSpec, "name" | "server">` in `loom/repl/verbspecs.ts`: `description`, `positional` (which
   arguments are passed by position, in order), `returns`, `throws`, `async`, `inputSchema`. `spec`
   itself is not reported as a tool.
2. **JSDoc, derived.** With no entry in `spec`, the harness runs `deno doc --json --no-remote --private`
   on the file and maps prose, `@param` (including `opts.from` members of an options bag), `@returns`
   and `@throws` into the same shape — `loom/worker/docspec.ts`. The subprocess is the HARNESS's, never
   the repl's: `--allow-run=deno` would be total escape, since `deno run -A` lets a child pick its own
   permissions.

**Derivation is best-effort, and quietly so.** `docSpecs` returns `{}` for a path it cannot `realPath`,
for a path that resolves outside the caller's workdir, and for any non-zero exit of `deno doc` (a remote
import or a type error is enough); and a run that withholds subprocesses has no derived specs at all. A
tool with neither source still renders its **call shape** from the source text, plus a line saying why
the prose is missing — enough to avoid a `TypeError`, and nothing more.

**So: export `spec` when you want to guarantee docs.** It is part of the module, so it is there in every
run.

**A hand-written `spec` beats the derived one** for the same export. The author is describing intent to
an agent; `deno doc` can only describe types. Derived docs exist for the commoner case of a module that
documents itself the ordinary way and was never given a `spec`.

## What the load hands back

The report is the surface: a head line counting the tools and naming the non-callables, then one help
block per callable — the same text `help(tools.<name>.<fn>)` renders. Read it instead of guessing
argument names; that is the whole reason it returns anything.

It is **capped at 4000 characters**. A report that would overflow fills in levels: every tool's typed
signature (`ns.f({ a: string, b?: number })`) first, then each description's first clause, then full
help blocks, each level in order while it fits. A tool past even its signature is NAMED, then counted, and
the last line points to `help(tools.<ns>.<tool>)` for one tool's full docs and `help(tools.<ns>)` for
every name. So a large module's report is an index of signatures, not the whole surface.

Order is **sorted, not declaration order** — a module namespace object's keys are sorted by the
language, whatever order the file lists them in. With the cap in play that decides what gets shown.
