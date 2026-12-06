# `loom/repl/` — the repl an agent acts through

A **`Repl` is a component, not a Worker**: no input queue, no children, no status, and no place in
`help(workers)` — a repl is the thing you start a worker FROM and load tools INTO, listed by the native `repl_list` instead. Its owner drives it with `run()` — a function call, not a message, and named for the `repl_run` tool it backs. That is the
whole distinction, and it is why these files live outside [`../worker/`](../worker/).

| File                | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `repl.ts`           | **`Repl`** — harness side. Owns the sandbox grants (`--allow-read/write=<workdir>`, `--allow-net`), the timeout policy, and the catalogue push. Writes into whatever `OutputBuffer` its owner hands it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `proc.ts`           | **`Proc`** — one child process and its protocol channel (`channel.ts`: a WebSocket on the run's bridge, NOT stdio — stdin carries one init line, `hello`: the bridge, the credentials and the attachment limits; stdout is plain output). A DUMB transport: spawn, send, push every event to a handler, kill. It streams `output` and `result` events and owns no request/response pairing — an exec that outruns the harness's wait keeps producing, so somebody must still be listening after nobody is awaiting. Streaming is what keeps harness memory bounded.                                                                                                                                        |
| `child_snapshot.ts` | **`snapshotChild`** — the child as it was when THIS process started. `deno info --json` lists `js_repl.ts`'s local module graph; it is copied, with the config, `deno.lock` and `.npmrc` beside it, into a run temp dir (marked with the pid, so the sweep reclaims it; a clean exit removes it). `repl.ts` `replChild()` takes it once — eagerly at `loom`/`loombot` start — and every repl is spawned from the copy, so a merge while a harness runs cannot put a newer child under it. ~45ms per process.                                                                                                                                                                                               |
| `channel.ts`        | **`ReplChannels`** — harness side of the protocol channel: the `/repl/connect` WebSocket each repl child dials on the run's bridge, with a ONE-SHOT credential that is forgotten the moment its socket is accepted.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `sendable.ts`       | **What a file IS**, decided by the file's BYTES: `classify` is the ONE place text / a block a model reads (with the format the provider needs) / unsendable is answered, over `sniffImage` and `sniffDocument`. Plus the provider's `AttachmentLimits` (`pastLimits`, `tooMany`). Imported by BOTH sides — `read()` throws on it at the call site, `imageBlock` refuses on it as a backstop — so the two answers cannot drift.                                                                                                                                                                                                                                                                             |
| `js_repl.ts`        | The **program that runs inside** the session process, and the entire agent-facing language surface: `read` (text or an Attachment, from the bytes)/`edit`, `console.log`, the two nested namespaces (`workers` for started processes, `tools` for loaded code), the global verbs that fill them (`loadTools(name, path)` / `startWorker.mcp(name, command)` / `startWorker.shell(name, cmd)` / `startWorker.agent(name, dir, task)`), `unloadTools(name)` and `stopWorker(name)`, `help(x)`, `sh` where run is granted, the value encoder (`encode`/`check`), and the exec compiler. Spawned as a file, so it imports nothing from us except a fully-pinned `npm:zod`, which declares every helper's spec. |

## Why `js_repl.ts` is a separate file, not merged into `repl.ts`

They are two sides of a process boundary. `repl.ts` runs in the harness with full permissions;
`js_repl.ts` runs in a child under `--allow-read=<workdir>` and is reached only by path
(`deno run js_repl.ts`). Merging them would put the child's globals in a module the harness
imports, and put harness imports in a program that must stay dependency-free inside a sandbox.

The name says **repl** deliberately: not _worker_ (it is neither a worker kind nor a family of them)
and not _session_, which means a conversation here (`sessions.ts`) and a run (`Session`).

## Things worth knowing before editing `js_repl.ts`

- **A repl runs several execs at once, keyed by exec id.** An exec that outran the harness's wait
  keeps running, and a second `repl_run` on the same repl is accepted. The refusal this replaces
  conflated two states: a **synchronous** loop holds the event loop, so the request loop cannot read
  the next exec anyway and the runtime enforces exclusion for free, while a body merely **awaiting**
  blocks nothing. Refusing only restricted the harmless case, and a body that never settled locked
  the repl's name for the whole run. The `result` event therefore carries the exec id — the tool
  call id — so the first body to finish resolves its own caller. `#outstanding` is a count, not a
  flag.
- **What the body RETURNS is the only path to context**, and `encode` decides what a value may be: a
  string, a number, a boolean, `null`, a plain object or array, or a list of those. A top-level
  array is a LIST joined with newlines; nested arrays are data. Two leaves whose meaning is not in
  doubt are CONVERTED and reported in `[meta] coerced` with their paths: an `undefined` property is
  omitted (`null` in an array) and a `Date` becomes its ISO string. Anything else — a Map, a Set, a
  class instance, a function, a Promise — **throws**, and `plain()` walks the value first so the error
  names the offending PATH (`value.rows[0].meta is a Map`). The error's first sentence is that the body
  RAN TO COMPLETION, because without it the obvious move is to re-run an exec that already installed
  a package. Attachments past `--max-inline-imgs` do not refuse the value either: the first N are sent
  and each one after is a line naming it (`Repl` `#capAttachments`).
- **`read(path)` returns an `Attachment` for a file a model reads, a VALUE that is never text**
  (`js/attachment.ts`) — and LINES when the bytes are text, decided by `classify` in ONE place. `encode()`
  finds it by identity anywhere in the returned value and the wire carries PARTS — text, and the files
  that ride with it — so the harness never parses text looking for an image, and a string that merely
  LOOKS like one is text. Turning one into a string throws at the call site, naming the list form
  (`["chart:", await read(p)]`). The harness builds each block through `imageBlock` (`../blocks.ts`),
  which re-checks scope as a silent backstop.
- **`console.log` never reaches context.** It is captured and travels as `output` events, which go
  to the repl's **log** — never conditionally on timing. An error does reach context (the agent
  needs the stack). `console.error` is left alone: real stderr, drained to a log file.
- **The protocol is not on stdio** (tracking:repl-protocol-shares-stdio). Requests and events travel a
  WebSocket to `/repl/connect` on the bridge, with a one-shot credential the child reads off the one
  init line of its stdin (`hello`, which also carries the bridge URL and the attachment limits), which is
  then at EOF. stdout is plain output the harness logs, so a grandchild's
  inherited stdout simply appears, and nothing it prints can be a frame. No `LOOM_` variable at all is in
  the repl's environment (`proc.ts` scrubs every one), so none is in any child's.
- **`let`/`const` do not persist** across execs (they are function-scoped in the compiled body);
  bare `x = 1` and `globalThis.x` do. Real persistence needs a source transform (swc/acorn) — marked
  `ponytail:` in the file, and the tool description tells the model instead.
