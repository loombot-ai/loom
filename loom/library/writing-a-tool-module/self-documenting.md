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

The load returns `help(tools.<name>)`, the same string a later `help` gives: a head line counting the
tools and naming the non-callables, then every tool's typed signature (`ns.f({ a: string, b?: number })`,
`?` on an optional argument) with its description's first clause and, when its arguments carry prose, the
`help(tools.<ns>.<tool>)` call that shows it; then a last line pointing to
`help(tools.<ns>.<tool>)` for one tool's full docs. Read it instead of guessing argument names; that is
the whole reason it returns anything. There is no cap of its own.

**Say what the module is for in an `@module` comment** at the top of the file: the first clause of it is
the module's line in `help(tools)`. `deno doc` reads a top comment as the module's only when it carries
`@module`; without one, the line names the export count and nothing more.

Order is **sorted, not declaration order** — a module namespace object's keys are sorted by the
language, whatever order the file lists them in.
