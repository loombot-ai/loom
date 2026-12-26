---
name: writing-a-tool-module
description: "Read before writing the .ts file that `loadTools(name, path)` loads — how exports become `tools.<name>.*`, how a module documents itself so the load report is useful, and what a RELOAD leaves running (a timer, a port or a child survives it, and loom will NOT clean up for you). Also before loading the same name twice."
as_of: "2026-10-19"
---

# Writing a tool module

**Write the module as plain exports ("The shape"), load it with `loadTools(name, path)`, and remember that a reload replaces the HANDLE but leaves the old instance running — so export `dispose()` for any timer, port or child it holds ("Cleanup").** How a module documents itself and what the load report hands back are in [self-documenting.md](self-documenting.md); the worked example (`example.ts`, beside this file), writing the file from repl code, and what was verified versus read from code are in [example-and-evidence.md](example-and-evidence.md).

`loadTools` is the category with no process: a module read into THIS repl, its exports callable as
`tools.<name>.*`. This entry is about the file — what shape it has to be, how it documents itself, and
the one thing that surprises everyone, which is what a second load does to the first instance.

To start an MCP server instead, that is `startWorker.mcp` and a different entry
(`adding-an-mcp-server`). To decide which of the two you want at all, `worker-and-tool-scope`.

## The shape

Any `.ts`/`.js` module. **Every export becomes a member of the namespace**; the functions are listed
by name and first clause, `help(tools.<name>.<fn>)` gives each one's arguments, and a non-function export
is reachable as `tools.<name>.<key>` too.

    await loadTools("tally", "<this folder>/example.ts")
    tools.tally.watch(300)      // a function export
    tools.tally.VERSION         // a value export, reachable, no signature

The **name is explicit and required** — there is no basename default (Xiaohu, 2026-09-24: "just to keep
it simple"). The path resolves against the working directory, not against loom's module, and the import
is cache-busted on every load so an edited file is actually re-read.

No global is ever shadowed: the namespace is keyed by name, so a module exporting `sh` or `read`
replaces nothing. The old flat `Object.assign(globalThis, mod)` behaviour could, unrecoverably.

## Scope: `tools.*` is this REPL's

A namespace `loadTools` created lives in the repl that called it. Another repl of the same agent cannot
see it, it costs **nothing** from the process budget, there is no pid and no log folder, and the one verb
that drops it — `unloadTools(name)` — cannot unload the module itself: `repl_stop` is what reclaims its
timers, sockets and memory.

Contrast in one line: `workers.*` is **agent-level**, so a worker started in one repl answers from every
repl of yours, including ones created later — and it is `stopWorker(name)` that ends it. The split of
the two roots, and why the verb tells you which set of rules applies, is recorded in
`loom-hq/docs/tracking/features/merged/tools-and-workers-split.md`.

## Reloading: the handle is replaced, the INSTANCE is not

Loading the same name again re-reads the file and builds a **new instance**. What it does not do is
unload the old one. JavaScript has no unload, and the old instance is not even garbage: **the event loop
holds the closure of every live timer and socket**, so nothing can collect it.

Measured, with a module holding a 300 ms interval, a TCP listener and a spawned child: after its handle
was dropped by a reload, all three were still alive — ticks went 3 -> 8 -> 50, the child was still
running, the port was still bound, and a reference taken before the reload still worked normally.

Reproduced here on a plainer case (interval only): old instance 3 ticks, reload, new instance sitting at
0 while the old one went on to 6, `ref === tools.tally` false, `ref.shutdown()` still callable.

**A module with nothing to clean up needs none of this.** Pure functions reload for free.

## Cleanup: name it `dispose`, or call it yourself

**ONE unload verb, and NO reload hook.** `unloadTools(name)` awaits an export named `dispose` — the plain
convention, not a `spec` flag and not a description match, because loom picking an author's API out of
prose is how `stop()` gets called behind their back — and then drops the namespace from `tools.<name>` and
from `help(tools)`. A RELOAD runs nothing: I built a reload hook on 2026-09-24 and Xiaohu removed it the
same day — _"I mean don't build the dispose hook"_ — then asked for the verb instead, _"For tool unload,
Let's build unloadTools(name). It runs dispose() if the module has one."_ **Neither one unloads the
MODULE**, so the list below is still the real set of options.

What that leaves you, in order of how much it costs:

1. **Name it `dispose`, and the verb does it.** This is the whole recipe for reloading a stateful module —
   unload, then load — and nothing of yours has to remember to clean up:

       await unloadTools("tally");              // runs your dispose(), then drops the namespace
       await loadTools("tally", "./tally.ts");   // a fresh instance, nothing of the old one running

   **The exception, and it is the only reason to call cleanup by hand:** a cleanup named something else.
   `unloadTools` runs an export named `dispose` and nothing else — deliberately, because loom picking an
   author's API out of prose is how `stop()` gets called behind their back. `help(tools.tally)` lists the
   export names, so a differently-named one is visible, and it is yours to call before unloading:

       await tools.tally.shutdown();   // only because it is not called dispose
       await unloadTools("tally");

   Verified: `ref.shutdown()` on the old instance is still callable after a reload, so even a handle you
   kept by accident can still be used to stop what it started.

2. **`repl_stop` is the backstop, and the only thing that always works**, because it kills the process the
   module lives in. Nothing inside the repl can free a module's interval once the handle is gone.

3. **Design the module so there is nothing to clean up.** A tool that opens a socket per call and closes it
   holds nothing between calls, and then a reload costs nothing. This is the one that scales: pure
   functions reload for free, and a module that owns a lifecycle is a WORKER's job — `startWorker.shell` or
   an MCP server — which is killable by name precisely because it is a process.

**If you reload a stateful module without cleaning up**, expect what the measurement above shows: two
instances, both live, the older one unreachable except through a reference you kept, still ticking and
still holding its port. Nothing warns you. That is the strongest argument for (3).
