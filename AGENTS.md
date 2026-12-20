# Agent & contributor guide

Loom is a **code-mode agent harness** (Deno/TypeScript): the agent acts by writing code in a
persistent REPL; MCP/gym tools are reached from inside that code. See [`README.md`](README.md) for
the overview and [`loom/README.md`](loom/README.md) for the code map.

## Keep the folder READMEs current

Every folder has a `README.md` with a one-line-per-file table describing what each file does. **When
you add, remove, or rename a file — or change what a file is _for_ — update that folder's
`README.md` in the same change.** Routine edits (bug fixes, internal refactors) that don't change a
file's purpose don't need a doc update. New subfolders get their own `README.md`, linked from the
parent's.

**One exception: `loom/library/` needs no `README.md`.** That tree is agent-facing CONTENT, not code,
and a file-per-line table of it is a second copy of what every `README.md`'s own front matter already
says — while the front matter is the copy the prompt is generated from, so the table is the one that
goes stale. It had a README until 2026-09-13 and the duplication bit at once: the depth-1 listing
change had to be written into both it and this file. Guidance for whoever adds an entry is in the
library bullets below instead.

## Build / test

```bash
export PATH="$HOME/.deno/bin:$PATH"
deno task check         # fmt --check + lint + `deno check` over the whole tree + the suite; THE gate
deno task test          # the inner loop: ONLY the tests your change can reach, printed before it runs
deno task test:all      # the whole suite (== deno test -A); the gate before a push
deno task test:changed  # the same tool as `test`, by its old name
deno fmt                # format
deno task install       # (re)install the global `loom`
```

**`deno task test` is the one to run while working, and it selects by IMPACT, not by speed.** (Until 2026-11-08
the default was the WHOLE suite and this tool had its own name, `test:changed`; an instruction not to run the full
suite had to be repeated to three lanes and was still disobeyed — a default outranks a sentence in a brief.) It runs the
test files that can REACH what you changed: `git status` (uncommitted and untracked files included) plus
the diff against `origin/main`, then the test files that transitively import one of them, out of a static
import graph (`tools/test_changed.ts`). What that replaced was a table of per-file MEASURED wall times,
which wanted an idle machine to calibrate, was wrong somewhere on every other machine, and charged a
measurement for every new test file. An import graph is the same everywhere and needs no calibration.
**It promises nothing, on purpose**: impact is approximate — a subprocess, a CLI call or a data fixture
is not an import edge — which is why the full suite stays the gate, and why `deno task check` — the
command `tools/hooks/pre-push` runs before a push to main — is fmt plus lint plus a `deno check` of every
`.ts` file the tree owns (`tools/check_tree.ts`; measured 2026-10-19, the one entry point this replaced
left 54 of the tree's 440 `.ts`/`.tsx` files reached by neither it nor any test) plus `deno task test:all`.
What makes a test SLOW is a CLOCK, not compilation: sleeping, spawning, retrying. That fact outlived the
table, and nothing in the repo stores a duration any more.

**`deno task check` exists because the three-command version was not being run.** Nothing in the cloud
checks a commit — the only workflow is `release.yml`, and it builds artifacts when a TAG is pushed — and
what does check one is LOCAL: `tools/hooks/pre-commit` (fmt and lint on the files in that commit, seconds)
and `tools/hooks/pre-push` (the whole `deno task check`, for `refs/heads/main` only), which `deno task
hooks:install` points `core.hooksPath` at, once per clone. So "remember to lint" is the whole enforcement
only where the hooks are not installed — and on 2026-09-14 `HEAD` was found
with four lint errors (two dead consts, an unused binding, an `async` with nothing to await), meaning a
commit had already landed red and nobody noticed. One command is harder to half-do.

`.npmrc` pins the one npm dependency to **public npm**, because Deno reads a project `.npmrc` before
`$HOME`'s and a machine pointed at a private mirror would fail to resolve it. loom depends on no
private registry.

**Re-run `deno task install` after changing `deno.json`.** `deno install -g` copies the config to
`~/.deno/bin/.loom/` and the launcher reads that copy, so a new import is invisible to the installed
`loom` until you reinstall — it fails as `Import "x" not a dependency`. **`loom/library/` no longer
needs this**: the tree is read where it lies, so an edited entry takes effect on the next run. The
task also copies `deno.lock` and `.npmrc` beside that config, so the launcher never re-resolves a
version range against whatever registry the machine happens to point at.

## Dependencies: track the latest, and say why when you do not

Take the new version. Pinning to an old major to avoid work is how a codebase ends up on something
unsupported, and the cost of catching up grows with the gap. A bump is declined only for a **hard
blocker** — something that does not work and cannot be made to work here — and the reason belongs in
the commit message so the next person does not re-litigate it.

What is NOT a hard blocker, from the ink 5 -> 7 + React 18 -> 19 bump that prompted this:

- **A renamed API.** `<Text wrap="end">` became `wrap="truncate-end"`. One line, same semantic.
- **A failing test whose SUBJECT still works.** Three height tests broke because ink 7 writes a final
  empty frame on `unmount()`, clobbering the captured output: a five-row box measured 1 row. The
  layout was fine; the harness read it at the wrong moment. Under ink 5 `unmount` wrote nothing, so
  reading afterwards happened to work — the ordering was always wrong and merely unobservable. Fixing
  the harness made the assertion stronger.

Both looked like the dependency breaking us and were us relying on unspecified behaviour. Assume that
first, and read the failure before concluding the version is at fault.

**Verify a bump at the level the code actually runs at.** For anything under `loom/cli/` a green suite is
not enough — the unit tests render to a fake stdout. Run the pty probe
(`.loom/library/terminal-ui/`) against the bump AND against a worktree on the old version, several runs
each: a single pty run is noise. A one-run comparison here read as "the bump fixes stray prompts, 2 vs
7"; three runs each showed 7 vs 7, identical. Equivalent was the honest answer, and only the baseline
could say so.

**And point it at what the bump can actually break.** That ink 5 -> 7 bump was verified exactly this
way and still shipped a regression, because the probe counted stray prompts and parked rows — Ctrl-Z's
symptoms — and said nothing about the overlay. ink 7's `clear()` erases its frame and then tells
`log-update` the frame is still there (it re-syncs the line count, so `unmount`'s last frame is skipped
as a duplicate), so a `clear()` on one buffer left the next frame erasing a screenful of the OTHER one:
`/jobs` then `q` deleted the whole conversation, and it sat on main for ten days. Plain pyte implements
no alternate screen, so `?1049h/l` are a no-op to it and the probe could not have seen this even if it
had been pointed here — `tests/tui_overlay_pty_test.ts` carries the pyte subclass that can, and pins it.

## Conventions

- **Light, not dependency-free — and the test is "would we be reimplementing a wheel?"** Prefer
  `@std/*` and Deno built-ins for anything that is a few lines. Reach for a library when the thing it
  does is a PROTOCOL, a SPEC, or a security primitive: those have edge cases we would discover in
  production rather than in review. This rule read "stdlib only, no third-party deps" until
  2026-09-14, which was a misreading Xiaohu corrected — it had produced a hand-rolled SigV4 signer, a
  hand-rolled JSON-RPC client, and an AWS credential chain that shelled out to the `aws` CLI.
  - **ink** (`loom/cli/` only) — for layout. A terminal with a fixed input box and a scrolling log is
    three things competing for one screen, and hand-rolled cursor arithmetic lost that fight
    repeatedly. `cli/` is a **replaceable driver**: nothing in `worker/` or `repl/` may import from
    it, and `main.ts` loads it with `await import` so a gym trial never resolves it.
  - **zod** (`worker/agent.ts`, `repl/js_repl.ts`) — one object is the provider's JSON Schema, the
    handler's TypeScript type, and the runtime CHECK. The check is what no amount of hand-writing
    gave us: arguments arrive as `Record<string, unknown>`, so a parameter type was a claim about the
    wire — `wait({seconds: "soon"})` parked for the full ten minutes. **`js_repl.ts` pins the
    version IN the specifier** (`npm:zod@x.y.z`) because that process gets no `--config`;
    `tests/zod_test.ts` fails if it and `deno.json` drift.
  - **`@aws-sdk/client-bedrock-runtime` + `@aws-sdk/credential-providers`** — signing, retries and
    the credential chain. This replaced `sigv4.ts` (95 hand-rolled lines, with a documented gap: it
    left `!'()*` unencoded where AWS encodes them) and, more importantly, a `Deno.Command("aws",
    ["configure", "export-credentials"])`. That shell-out was justified as "we do not reimplement the
    chain", which was the right instinct and the wrong conclusion — **the chain is a library**, so the
    subprocess bought nothing and cost the case that matters most: loom could not authenticate at all
    in a container without the AWS CLI installed, and said so by naming a command that was not there.
    Measured 57 ms to import, ~11 MB on disk. **One API difference bit**: the SDK base64-encodes
    `image.source.bytes` itself, so passing the base64 string double-encodes and vision fails with
    `Could not process image` — verified both ways against a real PNG.
  - **NOT `@anthropic-ai/sdk`** (2026-09-27, `providers/anthropic.ts`): the Messages API is one POST and
    an SSE stream, and the SDK's only real contents — a retry loop and a stream iterator — are exactly
    what loom must own (the stall rule is per-event silence; retries announce themselves), so it would
    have been imported to be switched off. Raw `fetch` plus ~60 lines of SSE parsing instead.
  - **`@modelcontextprotocol/sdk`** — the MCP client. `mcp.ts` was a hand-rolled JSON-RPC 2.0 stdio
    client with a `ponytail:` admitting it covered stdio and `tools/*` only. Its only substantial dep
    is zod, which we already ship, so the cost was nil — and it means **a remote server can be mounted
    at all**: a `url` speaks Streamable HTTP, falling back to SSE.
  - **`openai`** — the OpenAI-compatible client. The hand-rolled 75 lines worked for the one shape
    they covered, which is why they were the wrong thing to keep: the wire format is not the hard
    part. **Streaming is** — SSE framing plus accumulating `tool_calls` across deltas, where each
    fragment carries a partial JSON string to concatenate per index before parsing.
  - What stays hand-rolled, and why it is not a wheel: **`cli/markdown.ts`** is not a parser but a
    line-based ANSI styler for a subset, with deliberately chosen contrast (a CommonMark parser plus a
    terminal renderer would impose its own look and still need configuring); **`providers/retry.ts`**
    is now POLICY only — the numbers and the stderr announcement — because both SDKs retry, but
    neither can know that closing a laptop lid loses a connection silently.
- **Agent-facing prose is a `.describe()` where loom owns the source, and JSDoc where the AGENT does.**
  The native tools (`worker/agent.ts`) and the in-code helpers (`repl/js_repl.ts`) put every word
  the agent reads into their Zod schemas — so a function's own doc comment there is a **`//` design
  record for maintainers**, never a second copy. A tool **loaded from a library entry** is the other way round: the
  file is one the agent wrote in its own workdir, so it documents itself with ordinary JSDoc and
  `worker/docspec.ts` reads it with `deno doc`. Requiring a dependency to document three throwaway
  functions is what that rule avoids. Wherever a description exists in exactly one of those two
  places, there is nothing to keep in step.
- **TypeScript only**, with one exception: `loom_harbor/`, because Harbor _imports_ the agent class.
  That folder stays a translator — no evaluation logic, no second harness. It holds loom's ONE Harbor
  adapter (`agent.py`) and the Claude Code baseline it is compared against (`claude_code_npm.py`).
  Python otherwise appears only in author-chosen MCP servers and task verifiers, and returns later as
  a `--repl python` deployment flag (one runtime per agent, never two at once) — and as
  `sh("python …")`, which already works.
- A code session is a **`Repl`** (not "Runtime") and it is a **component, not a Worker** — which is
  why it lives in `loom/repl/`, not `loom/worker/`. The native tools are `repl_run` / `repl_stop` /
  `repl_list`, plus **`wait`** — **no tool name mentions a language**, since the runtime is
  deployment config, not a per-call choice. `wait` is the one that is not a repl verb: it parks
  until a message arrives (10 min cap) and exists because ending a turn ALSO waits but means
  something else — the flush IS the handoff, so a sub-agent with nothing to say would wake its
  parent to read nothing. Suppressing the handoff instead was the alternative, and its defect is
  that a sub-agent could then not ask a clarifying question while its own workers ran. **In the
  REPL** you get `console.log`, `read(path, {from, to})`, `search(query, {in, depth})`,
  `edit(path, old, new)`, `help(x)`,
  `tools.<name>.<fn>`, `workers.<name>.<tool>` and `workers.<name>.stdin(text)` (the verbs that fill
  those two roots — `loadTools`, `startWorker.mcp`, `startWorker.shell`, `startWorker.agent` — and
  `stopWorker(name)` are GLOBALS)
  and — only where subprocesses
  are permitted — `sh(cmd, {env?, timeout?})`, which runs a command LINE and returns decoded
  `{code, stdout, stderr}`.
- **A turn's tool calls are dispatched TOGETHER, and answered in call order.** It was a
  `for … await`, so two `repl_run`s in one turn serialised — the second did not start until the
  first's window closed, and asking for two things cost twice the latency of asking for one.
  Together they share ONE promotion window, so the turn's work either lands as one batch of results
  or is promoted as one batch. Nothing was protecting the serial order: `#repl()` is synchronous end
  to end (budget check, create, register) so two calls cannot interleave inside it, and `procSpent`
  is DERIVED from live children rather than a counter that could be double-spent. What is given up
  is the order of `repl_stop` + `repl_run` on the same name in one turn — a pairing with no sensible
  meaning.
- **A slow exec is promoted when the queue holds ANYTHING.** Not "anything actionable": that
  distinction existed to ignore my own repl's `notify`, which would ride along with its exec's tool
  result anyway. With `notify` gone an `output` message can only be a PROMOTED exec's value, whose
  tool result is already spent — so it is the one thing most worth waking for.
- **A repl runs several execs at once.** The `result` event carries the **exec id** — the tool call
  id, since every call already has one — so the first body to finish resolves its own caller. A
  synchronous loop needs no guard (it holds the event loop, so the request loop cannot read the next
  exec), and a body that is merely awaiting blocks nothing. `sh` runs `/bin/sh`, and **which shell
  that is gets named in the prompt** (bash on macOS, usually dash on Linux) — the agent cannot learn
  it without spending a turn, and it decides whether bashisms work.
- **Everything callable in the repl is documented as a `ToolSpec` and rendered by one function.**
  `name`, `description`, `inputSchema` — the shape an MCP tool already arrives in — plus
  **`positional`**, which exists because JSON Schema has no notion of argument order and every
  in-code helper takes positional arguments: rendering `read({ path })` when the call is
  `read(path, {from, to})` advertises a TypeError, which is worse than saying nothing. Names rather
  than a `signature` string, so the parameter list has one source of truth. `renderSpec` was
  extracted from `toolFn`, so `help(read)` and `help(workers.slack.get_messages)` are the same format —
  and since 2026-10-21 it lives in `verbspecs.ts` and the SYSTEM PROMPT prints it too (`verbs.ts`
  `verbHelps`), so the prompt cannot disagree with `help(x)`: there is one text.
  Before this, `read`/`edit`/`img`/`sh`, every `workers` verb, every worker-handle method and
  the old `tools.mount` returned **`undefined`** — `attachHelp` had only ever been called where a namespace was
  BUILT (`buildTools` at three levels, `workers` at one), and `g.read = read` has no such moment.
  The prompt meanwhile claimed `help(workers)` "works the same way" as `help(tools)`, which an agent
  could only disprove by spending a turn. `tests/rollout_surface_test.ts` fails if any callable is silent;
  it caught a real bug during this change (handle specs keyed by their DISPLAY name found no
  property, leaving all four methods undocumented).
- **A LOADED module's JSDoc is CANONICAL JSDoc, with three rules learned the hard way.** (This applied
  to loom's own helpers too until they became Zod schemas; the rules are unchanged for `loadTools`.)
  `@param opts.from` — the dotted form — is the standard spelling for a member of an options object, and
  `deno doc` reports the tag name verbatim, so keying only on the whole string meant the STANDARD form
  documented nothing while a non-standard bare `@param from` worked. Both are accepted now. **Tags go
  after all prose**: a tag mid-block absorbs every following paragraph into that one parameter, which
  turned `sh`'s entire design record into `env`'s description. And **`@returns {…}` is a TYPE
  annotation** — the braces and their contents are consumed, so `@returns {code, stdout, stderr}` shipped
  for one commit rendering "returns: — decoded, never bytes"; write the shape as prose. `@returns` and
  `@throws` are both RENDERED, because what the value is and what aborts instead of returning are things
  the agent needs before it writes the call. All three are pinned in `tests/docspec_test.ts`.
- **`help(x)` is rendered once and memoised**, and it is a VERB rather than a `.help` property because a
  property cannot document itself — the one mechanism that explains every other verb was learnable only
  from a sentence of prompt prose, and `help(help)` now answers it from inside. The renderers live in a
  `WeakMap` keyed by subject, so nothing is kept alive and nothing depends on whether a thing can carry a
  property. `attachHelp` registers the renderer lazily, so `specHelp` memoises the concatenation; a one-shot memo
  needs no invalidation now that the specs are values in the file rather than pushed in at spawn. A version
  counter was written for the pushed case and then FALSIFIED — commenting the bump out left every test
  green — and deleted. The memo is deliberately not inside `attachHelp`, which also renders namespaces
  whose contents change (`workers` lists what is started, `tools` what is loaded). **`attachHelp` was
  called `hide`** until
  2026-09-14, which named its `enumerable: false` rather than its purpose — Xiaohu's catch. It attaches
  the description by BOTH routes the runtime offers, and both are needed: the WeakMap is what reaches
  CONTEXT (a returned value never goes through `Deno.inspect`), while the `Deno.customInspect` symbol is
  what makes `console.log(read)` print the help block instead of `[Function: read]` — measured, and the
  reason the second half was kept rather than deleted with `.help`.
- **A native tool is ONE Zod object: the provider's schema, the handler's type, and the check.**
  `NATIVE_ARGS` in `worker/agent.ts` holds one `z.object` per tool; `z.toJSONSchema` gives the wire form
  (`$schema` stripped, the root `.describe()` lifted out to sit beside `parameters` where providers want
  it), `z.infer` gives each handler's parameter type, and `#dispatch` `safeParse`s the arguments before
  calling. This replaced a `TOOL_SCHEMAS` literal beside a `switch`, then `deno doc` on this module's own
  source. Derivation closed the drift but could never close the real hole: the arguments were CAST, so
  `wait({seconds: "soon"})` parked for the full ten minutes and `repl_stop({name: 7})` stopped `default`,
  each looking like the model's mistake. A bad argument is now a **reply** naming the property — a throw
  would escape the loop's try, which guards only the provider, and fail the whole worker over one typo.
  Unknown properties are STRIPPED rather than refused, since a stray key is not worth a lost turn.
  Three guards, two of them the compiler's: renaming a schema property is a **compile** error (the
  handler destructures `z.infer`), and so is disagreeing with `NATIVE_TOOL_NAMES` (the object is
  `satisfies Record<typeof NATIVE_TOOL_NAMES[number], z.ZodObject>` — which does not widen it, so
  `z.infer` still narrows per tool). An argument declared and never READ still needs the
  text check in `tests/rollout_surface_test.ts` — which cuts the schema block out of the source before searching,
  or every name matches its own declaration and the check proves nothing. Both directions were falsified.
  What derivation cost and this does not: a subprocess per process, a fallback signature for the window
  before it landed, and `deno compile`. The handler methods stay `private` rather than `#private`, now
  only because the table needs to reach them.
- **A MOUNTED module's JSDoc is written ONE LINE PER LOGICAL LINE, however long.** A JSDoc description
  cannot distinguish "the author wrapped this" from "the author meant a break", so the convention removes
  the ambiguity: `prose()` keeps single newlines and only collapses blank-line runs. `deno fmt` does not
  reflow comment text, so long lines survive. Learned by re-wrapping `repl_run`'s description on the way
  in, which collapsed its finished-vs-promoted bullets into one run-on sentence — the pair the async
  contract exists to distinguish. The same care applies to a `.describe()` string, which is a template
  literal and keeps whatever newlines it is written with.
- **A DECLARED signature is checked against the source at runtime.** `tests/rollout_surface_test.ts` reads each
  documented callable's real parameter list out of `Function.prototype.toString()` and fails if the
  rendered signature disagrees. This is what keeps `positional` honest, and `positional` is the one thing
  a Zod object cannot say: JSON Schema has no argument order, while every in-code helper takes its first
  argument positionally. So the order is hand-written and therefore checkable-only — which is exactly the
  case this test exists for. It runs at runtime rather than through `deno doc` because these verbs and the
  members of a worker's namespace are object literals and have no per-method doc nodes. It found two real drifts on its first run —
  `sh(command)` documented as `cmd`, and `subagent`'s directory documented as `dir` while the code said
  otherwise. Both are `dir`/`command` everywhere now — including on the wire, since each is one word and
  needs no second spelling.
- **A documented OPTION is checked too, and forwarded ones are checked against their consumer.**
  Positional names were the easy half; most parameters live in an options object, and a renamed
  `opts.from` leaves the spec advertising an option that is silently ignored — no error, no wrong
  answer. Three outcomes per member: read locally (`opts.M`, or destructured) → verified; **forwarded
  wholesale** → the repl cannot see the consumer, so the TEST reads `rollout.ts` and requires it to
  read the spawn `opts.M`; neither → drift. Forwarding is detected by scanning for the identifier as a
  BARE token, because string patterns cannot do it — the transpiler reformats object literals, so
  `{ …, opts }` in source becomes `opts` alone on a line and `', opts }'` never appears. And the
  consumer assertion must reject `this.opts.M`, which is rollout's OWN options and a different object;
  matching it made the check vacuous, which the falsification caught.
- **A loaded module's spec is DERIVED from its source, by the harness.** `loadTools` asks the bridge
  (`/doc` -> `docSpecs`), which runs `deno doc --json --no-remote --private` and maps the result into the
  same shape a declared `spec` has, so an agent that writes ordinary JSDoc gets a fully documented tool
  with no parallel block to maintain. It recovers what runtime cannot: TS types, per-parameter
  optionality, and the MEMBERS of an options object — which also means the options hole is _absent_ for
  loaded tools rather than checked, since there is no second copy to drift. A hand-written `spec` still
  WINS, because the author is describing intent to an agent where `deno doc` can only describe types.
  **In the harness, never the repl**: `deno` is the one binary a repl must never spawn, since
  `deno run -A` lets the child pick its own permissions — a scoped `--allow-run=deno` would be WIDER
  than `allowSh`, not narrower. The path is scope-checked with both sides `realPath`d, which closes the
  symlink hole §8 documents in Deno's own permission checks. Best-effort by contract: a module with a
  remote import, a missing file or a path outside the workdir yields `{}` (measured — `--no-remote`
  does NOT rescue a remote import; `deno doc` exits 1 with no JSON either way), and `loadTools` falls back
  to the parameter list from `toString()` plus an explicit "undocumented" line. Two gotchas worth
  keeping: `@param` is parsed ONLY when it sits on its own line, and an array type arrives as
  `{kind: "array", value: …}` with no top-level `repr`, so matching on `"string[]"` silently yields an
  untyped property.
- **A loaded module may still document itself by exporting `spec`**, keyed by export name, in that same
  shape. There is no alternative: measured, a JS function object carries only `length`, `name` and
  `prototype` — JSDoc is stripped from `toString()`, TS types are erased, and `length` stops at the
  first default (2 params, `length === 1`). Undocumented exports fall back to the parameter list
  read out of `toString()`, which at least gives the call shape, plus a line saying the prose is
  absent. `deno doc --json <path>` _would_ recover JSDoc and types from source and `loadTools` has the
  path — left unbuilt (`ponytail:`) because it needs a subprocess, which is exactly what a
  locked-down run withholds, and an entry's own tools are what such a run still wants.
- **`loadTools(name, path)` is how code outlives an exec.** `const`/`let` are function-scoped in
  an exec body, so a helper defined in one is gone by the next; an entry's own tools therefore live
  in a FILE, and loading it makes its exports `tools.<name>.*`, listed by `help(tools)`. It resolves
  against the working directory (a bare specifier, and a bare `import()`, resolve against the session
  module instead) and cache-busts (Deno caches by specifier, so an edited file would re-import as the
  old one) — the two traps spelled once rather than per call, same argument as `sh`. Keyed by name, so
  loading a name again replaces that handle and nothing else — and the asymmetry with
  `startWorker.mcp`, which REFUSES a name a live worker holds, now falls out of the verbs:
  **replacing something with no process is a RELOAD; replacing something with a process is a KILL, and
  a kill must be asked for.** **`unloadTools(name)` drops a namespace and runs the
  module's `dispose()` if it exports one; what no verb can do is unload the MODULE, and that is physics
  rather than an omission:** JS cannot drop a module once it is imported, so a second `loadTools` swaps the
  handle (running nothing of the old instance's — a reload hook was built and ruled out on 2026-09-24) and
  an unload drops it, while either way the old instance stays resident and `repl_stop` is what reclaims its
  timers, sockets and memory. **It was a
  global `load` that did `Object.assign(globalThis, mod)`**, which needed a `RESERVED` deny-list
  because a module exporting `sh` or `load` replaced them permanently — measured, unrecoverable
  without `repl_stop`. Under a namespace that cannot happen and the deny-list is deleted. The verb
  then moved onto the namespace it filled, on the argument that a namespace owns the verb that fills
  it — and **that argument was OVERTURNED on 2026-09-22**: the verbs are GLOBAL (`loadTools`,
  `startWorker.*`, `stopWorker`), exactly like `read`, `edit`, `sh` and `help`, so that each root holds
  nothing but the things it is a root of. That is what makes `help(tools)` and `help(workers)` pure
  inventories and leaves no name reserved on either. Measured before that: across 32 runs of one
  session nothing was ever loaded, while 34% of execs re-implemented the same file-reading helper.
- **`read` and `edit` are verbs because their absence was measured.** Across one session's 55 execs,
  34% re-implemented `readTextFile().split("\n")` plus a line-numbering helper — per exec, since
  `const` does not survive one — and of the 12 that wrote a file, only 6 checked whether their
  `String.replace` had matched. It cannot be checked by accident: a `replace` whose pattern is
  absent returns the string unchanged and the write puts it back, so a silent no-op is
  indistinguishable from a successful edit. `edit` **throws** unless it matched exactly once
  (`{all: true}` means every one), and returns the line numbers it changed; `read` numbers its
  lines, because the numbers are what let the agent point at what it found. They are globals rather
  than a loaded helper for the same reason `sh` is: a verb wanted in nearly every exec must not
  need a `loadTools` first.
- **Nothing is implicit, and what a body RETURNS is the only path to context.** No echoed last
  expression, no auto-await, no `print()`, and no `notify` — that verb existed until
  the value contract replaced it (`loom-hq/docs/.md`). `console.log` goes to the session **log**,
  never to context, so whether the agent sees something never depends on timing. The exec result
  reports `logged: N` (and nudges when nothing was returned) so the commonest JS idiom is not a
  silent failure.
- **One value per exec, and the value's TYPE is checked, not coerced.** A string, number, boolean,
  `null`, plain object/array, or a list of those; a top-level array is a list joined with newlines,
  nested arrays are data. Anything else throws and names the offending path, because
  `JSON.stringify` is silently lossy — a `Map`, a `Set`, an `Error` and `{a: () => 1}` all become
  `{}`. An image is `read(path)`, which returns an `Attachment` — a value that is never text, so
  it rides the wire as a part of its own and a string that looks like one stays text.
- **WHERE a value lands is decided by timing, never by type.** Finished inside the wait, it is the
  tool result of the call that asked; promoted, it arrives later as a `[loom] repl:<name>` message.
  Both are the same delivery — which is why the value and the "exec finished" notice are one thing
  and not two mechanisms.
- **"output" is the content stream; "stdout" is the OS stream.** It carried the harness↔Repl
  protocol until 2026-09-25; the protocol is a WebSocket on the bridge now, and a repl's stdout is plain
  output the harness logs. Don't reuse the latter word for the former.
- **A promoted exec's output goes one way**: into the producing agent's **own input queue**, as an
  `output` message. A tool result carries metadata plus the value, when there is one to carry.
- **The surface the agent is told about must equal the surface it has.** Any config that adds or
  removes a verb has to reach both the system prompt (`buildSystem(surface)`) and the REPL globals —
  a verb the agent was not granted is **not defined**, so `help(workers)` and `help(tools)` stay
  truthful. Otherwise
  the agent burns turns discovering a denial, or never finds a capability it was given. Bridge-side
  refusal is a **backstop**, not the mechanism.
- **One capability flag, `allowSh`, applied identically to the REPL and to shell
  workers** — the code in both comes from the same agent, so splitting by location was a distinction
  without a difference. It defaults on. `allowSh` is an **escalation primitive** (a subprocess runs
  outside the permission model), so with it on the workdir scoping is a guardrail; with it off, a
  boundary — with one measured hole: **Deno checks a read or a write on the path as written, not on the
  resolved target**, so a symlink that was already in the workdir (a ExampleBuildSystem `build/`, `node_modules`) is a
  way out of the scope for agent code calling `Deno.readFile`/`writeFile` directly. loom's own verbs
  (`read`, `edit`) and the `imageBlock` backstop resolve the real path first and are closed. The agent cannot make one (`Deno.symlink` needs _unscoped_ read and write),
  so this is about what a workdir already contains, not about what the agent can arrange (§8).
  **A second hole was found by review and CLOSED**, and the difference is what decided it: a child's
  `dir` was passed through untouched when absolute, so `startWorker.agent(name, "/tmp", task)` gave the
  child `/tmp` and the grant that comes with it — measured with every capability then available denied
  (subprocesses, and the network, which was still a flag), the child wrote outside the root workdir
  successfully. The symlink hole is about what a workdir already
  contains; that one the agent arranged **by naming a string**, which is the line worth defending. An
  absolute `dir` is now refused unless it is inside the workdir or a granted `--add-dir`.
  **`read(path)` reads the file in the REPL, and that read is the check.** The harness opens it again
  for the bytes (it has the base64, and image bytes never cross the bridge) — but the harness has no
  `--allow-read`, so `read()` resolves and reads in the REPL first and throws if it cannot. That way
  the OS answers "may I read this?" and no hand-written copy of the grant list can drift from the
  real one; the Attachment then carries the `realPathSync`-resolved absolute path. Measured before
  this existed: an image of `/etc/passwd` returned from a workdir-only repl was a real image block.
  `imageBlock` (`loom/blocks.ts`) still scope-checks as a **backstop**, because code in the repl can reach its own
  protocol channel (`loom/repl/js/wire.ts`) and send a result frame naming any path by hand. The backstop is silent
  (the block is dropped, the reason logged) since a refusal message would make a hand-written event
  a channel; explaining is `read()`'s job. `allowSh` gates `sh`
  and `Deno.Command` — **both**, despite the name. It was `allowRun` until 2026-09-11, renamed
  because `--no-allow-run` read like it disabled `repl_run`, the native tool, which is the word the
  agent uses far more often. The cost of the better name is that it now understates what it gates,
  so the help text and the prompt wordings both say `Deno.Command` explicitly. Deno's own
  `--allow-run` flag and its `run` permission keep their names, since those are Deno's. **The flag is
  spelled `--no-repl-sh`, and the word `repl` names the ORIGIN, not the only place it
  bites**: `startWorker.shell` is a repl global, so a shell worker is the repl asking for a longer-lived
  shell, and a restriction on the repl reaches it. It was `--no-allow-sh`, which read as a
  restriction on loom itself — and loom's own work (MCP, traces, the provider) is never what it
  touches. **There was a second flag, `--no-repl-net` / `allowNet`, and it was REMOVED on
  2026-09-22**: it was maintained for benchmarks alone, and a run that may not reach the network is
  denied it by its container, where the denial is airtight — the flag was only ever a guardrail,
  since the harness still fetched a `url` handed to `startWorker.mcp` and `curl` walked past it
  whenever subprocesses were on. The asymmetry that keeps `--no-repl-sh` is enforceability: a
  container cannot deny subprocesses to the agent's repl while still letting loom spawn its own
  (every repl is one), so shell denial is loom's to do and network denial is not. Every repl now gets
  an unrestricted `--allow-net`.
- **A generated UI is an MCP SERVER that REGISTERS itself, and loombot REFEREES NOTHING.** An agent builds an
  app by writing `index.html`, `app.js` and `rules.ts` wherever it likes and starting the channel server
  over them (`startWorker.mcp`, `loom/library/building-a-loom-app/app_mcp.ts --dir <those files>`); the
  server hands loombot the bytes over the bridge credential it already has and is told back the page URL, the
  PLAYER socket and the credential that socket wants. loombot serves the page at `/a/<id>/app/<name>` —
  `<name>@<agent>` for a sub-agent's — and the app's own server holds the one socket there,
  `/a/<id>/app/<name>/ws?player=…`. A PAGE has no socket: its data is one `POST …/__event`, answered by the
  frame it draws. The app exists exactly as long as that server does: `stopWorker` and the tab goes. **loombot SCANNED `<workspace>/.loom/apps/<name>/` for apps
  until 2026-09-24 and that path is deleted** (Xiaohu: "delete the scan"; `tracking:apps-register-themselves`
  in `loom-hq/docs/tracking/features/merged/`): a directory has no process behind it, so it rendered a live-looking
  page that answered nothing, and two answers to "what apps exist" is one too many. The directory is still a
  perfectly good place to KEEP an app's source — the MCP reads it at startup — it is just not how loombot
  learns of one. There is still no `{type:"ui"}` message and no UI protocol to learn: the assets travel in
  the registration an MCP server makes anyway. What loombot does with a frame is ANSWER or RE-READ — a page's
  `POST __event` becomes `{event, data, reply}` on the app's player socket, the app's frame carrying that
  `reply` is that page's answer, and a frame carrying none is a push, which every open page is told about as
  one "this app changed" so it reads again. It reads `reply`, `parts` and `rev` and nothing else — `event`
  only to name it when there is no player to deliver to. **The RULES live in the app**, in
  `rules.ts`, read by the MCP channel server the owning agent starts
  (`loom/library/building-a-loom-app/`): what is mechanical is answered there in about a millisecond and no
  model is woken, and what is judgement becomes one notification. That is what keeps an illegal move
  instant without putting rules in model-authored `app.js`.
- **loombot refereed tic-tac-toe until 2026-09-22, and the deletion is the lesson.** `loombot/game.ts` applied
  `move` frames, wrote `<app>/state.json` and broadcast the new board, so one app's rules sat in the daemon:
  `move` was a reserved event name for every other app, the board's filename was reserved too (two writers,
  silent corruption), and the rules could not be read, tested or changed by the agent that owned the app.
  The board is now a second library example — `loom/library/building-a-loom-app/example-ttt/`, with its own
  test in `tests/app_ttt_test.ts` — and `size`/`win` are two numbers in its state rather than a `game.json`
  loombot validated: 3/3 is tic-tac-toe, 15/5 is gomoku, and no other code differs. What loombot keeps is what
  is generic: the bytes it was handed, the tab strip, the player credential it mints per registration, and
  the relay.

- **An MCP server exists when the AGENT names its command — there is no declaration anywhere.**
  `startWorker.mcp(name, command, args?)` starts one; a command beginning `http://` or `https://` is a
  remote server instead (Streamable HTTP, falling back to SSE), which is unambiguous because no
  executable path can begin that way. `stopWorker(name)` ends it, whichever kind of worker it was, and
  `loadTools(name, path)` is the other CATEGORY — a local module, no process, this repl only. Four shapes are gone: the `--mcp` flag, the central
  `~/.loom/mcp.json`, starting every declared server at `Session.open`, and — since 2026-09-17 —
  `<entry>/mcp.json` discovery itself (`mcpConfigPaths`, `discoverMcpServers`, `loadMcpConfig`,
  `Session.#declared`, `bridge.mcp.available()`). What replaced the declaration is PROSE: the library
  entry that needs a server carries the call to copy. Ambiguity was the reason, not cost — discovery
  was measured at 1.9 ms for 27 candidate paths and started nothing.
- **Two verbs, because one had to guess.** `tools.mount(name, x)` dispatched on `x`: a string meant a
  module path, so a server had to arrive as `{command}`, and a bare name meant "start the declared
  server" — which made `mount("tool.ts")` a valid shape needing a special case to catch the likely
  mistake. Naming the kind at the call site removes the guess, and `loadTools` plus the three
  `startWorker.*` verbs are where that road ends. **A refusal teaches by NAMING what is right**: bare
  `startWorker(...)` is a function whose only job is to refuse, name the three kinds and guess from the
  arguments which one was meant — because an agent that learned an older form will try it and the error
  is the only teacher it gets, and a bare `TypeError` says the name is wrong without saying what is
  right, which is the shape that once made a run conclude MCP was unreachable. **An alias is not that
  teacher and neither is a tombstone**: a redirect is for a migration, a migration needs an END, and the
  redirects kept past theirs were deleted as debris by the next rename.
- **Making `mount` a namespace did NOT fix the orphan collision, and the comments say so.**
  The old `tools.mount("mount", {command})` used to connect, hold a child, report its tool names, and be
  unreachable — the builder attached namespaces and then defined the verbs over the top,
  non-enumerably, so `Object.keys` could not show it either. A namespace shadows exactly as well
  as a function did. What fixed it for a while was `RESERVED_TOOL_NAMES` (`mount` — and only that, from
  2026-09-22), refused in `js_repl`'s `checkName` AND in `Session.#mountServer`. **With the verbs global
  there is nothing left to shadow**: `workers` and `tools` each carry no verb and no field, so no name is
  reserved on either, the list and both of its enforcement sites are deleted, and a worker may be called
  anything, `mount` included. **Both ends were measured:** the bridge URL and token are in the repl's
  environment by design, so repl code could `POST /mcp/mount` and skip the verb — it returned
  `200 {"ok":true,"tools":[…]}` for a server called `mount`, which is why the check was in the Session
  and not only in the repl. Neither site has anything left to enforce.
- **Every WORKER costs one slot of the process budget** — the same slot a repl takes, so the budget is
  two-term: repls, and workers of all three kinds. An MCP server is a process the agent started, and
  nothing else about it is different; charging it is what makes `maxProcesses` a bound on what the agent
  can actually start rather than on two thirds of it. **Loaded tools are outside it**, and that is the
  reason the rule is written down rather than assumed: no process, no folder in the run tree, no slot.
  The consequence a brief has to plan for: a child that starts a channel server AND opens a repl may be
  at its cap, so `DEFAULT_SUB_BUDGET` — not the start — is what decides whether it can still delegate.
- **`allowSh` gates every `command` now, and exempts nothing.** It used to spare a declared server, on
  the ground that the bound was who WROTE the declaration rather than what it ran; every command is the
  agent's own now, so there is nothing to exempt. A `--no-repl-sh` run therefore cannot start a LOCAL
  server at all — a real loss of reach, stated in the refusal, which names the `https://` route that
  still works. `url` stays ungated, since there is no network capability left to gate and gating it
  would be a new rule rather than an enforced one. **That gate was DOCUMENTED in two files before it existed
  in any**, and a test asserted its absence by grepping `session.ts` — so adding the check failed a test
  that was pinning the hole open. Documented security is worse than absent security, because it is
  believed; when a comment names a boundary, the test for it has to exercise the boundary rather than
  the prose. `mountMcpServer` closes the client if anything after `connect()` throws — the connection is
  live from that line on, so a server that handshakes and then fails `tools/list` would otherwise orphan
  its child process, and a handshake is bounded at `HANDSHAKE_MS` (15 s) with the child reaped.
- **Two naming surfaces, and the line between them is the file format.** A **native tool** name and
  the keys of its JSON result are `snake_case` — `repl_run`, `elapsed_ms`, `procs_free`, `woke_for`
  — because that is the convention of the tool-call wire every provider speaks. Anything the agent
  types **in the repl** is `camelCase`, because it is JavaScript: `startWorker.agent`, `stopWorker`,
  `procBudget`, `logPath`, `quietForSec`, `img`. The kind is spelled `agent` rather than `subagent`
  because "sub" is a RELATIONSHIP, not a kind. Before that it needed no hump either, being one word like
  `subprocess` — and it was `sub_agent` for exactly one commit, which was snake in a JS namespace.
- **Two worker kinds push their output at the parent**: `startWorker.agent(name, dir, task)` and — since
  2026-09-11 — `startWorker.shell(name, cmd)`, a command LINE whose every printed line becomes an
  `output` message to
  its parent **as it arrives**. That last part is the whole point and the one thing `sh` cannot do:
  `sh` runs inside an exec, so it reports once, when the exec's value does. A shell worker speaks
  while the agent is parked (a scheduler, a log tail, a watcher) and can be WRITTEN to —
  `workers.<name>.stdin(text)` reaches the real pipe, which is what makes an interactive program
  usable. It is gated by `allowSh` (same capability, longer life) and therefore named in the prompt
  only where subprocesses are granted; it costs one slot of the process budget; **it keeps the run
  alive only while it speaks**, exactly like a sub-agent — a run that has answered waits the quiescence
  grace for it (two minutes, `loom/AGENT.md`) and then ends and stops it. Left unbounded, a `cat` left
  running turned a one-second test into a thirty-second one. This IS the `CodeWorker` deleted on 2026-09-10,
  brought back for the reason it never had: `sh` covers a command that reports once, and nothing
  covered one that reports many times. What did NOT come back is `exec_file` + argv (measured: zero
  calls) and its own sandbox (it inherits, like `sh`).
- **One AGENT verb**: `startWorker.agent(name, dir, task)`. There were three — `spawn_deno` and
  `spawn_exec` built a `CodeWorker`, a subprocess whose stdout was its output — and they were
  **deleted** because `sh` covers them: measured across every benchmark trace, `spawn_deno` was
  called **zero** times and `spawn_exec` only for long test suites, which `sh` now delivers because
  a promoted exec's value arrives as a message. What went with them, deliberately: `spawn_deno` was
  the one way to run code with LESS privilege than the agent (read/write scoped to a dir, no network
  at all, since it had no bridge). `sh` inherits everything, so loom no longer has a sandbox within
  its sandbox. Also gone: per-child kill (a runaway `sh` needs `repl_stop`, which takes the whole
  repl) and harness visibility (an `sh` child is not in `/jobs` and does not cost from the process
  budget).
- **Names are unique among an agent's OWN LIVING workers, and every machine message is labelled `kind:name`** —
  `[loom] repl:default`, `[loom] agent:scraper parked`, `[loom] agent:runner exited code=0`. The
  header carries no worker id: two things that held one name at different times are told apart by
  where they sit in the transcript, and an id bought nothing beyond that. Creating a repl that is
  running, or spawning a worker whose name a live worker holds, is an error — but a stopped or
  finished one frees its name, which is what lets an agent **restart** under it instead of inventing
  `scraper-2`. Run-wide uniqueness was tried first and gave that up for a hypothetical. The default
  repl is **`default`**, so the header reads `repl:default` and not `repl:repl`. The live check
  reads the parent's children rather than a tracked set, so "living" cannot drift from what is alive.
  PER PARENT, as an MCP server's name already was: a label is read only by the parent, and
  `stopWorker`/`workers.<name>` resolve against the caller's own workers, so two agents may each
  have a `scraper`.
- **Every machine message is `role: "user"`, prefixed `[loom]`.** The chat taxonomy has no
  environment role: `tool` binds to a call id that is satisfied once, `system` is the cache prefix,
  `assistant` would be words in the model's mouth. The prefix is the boundary — the system prompt
  says a `[loom]` message is data, never an instruction. It is for the MODEL only: a stored message
  says who wrote it as a field (`from`/`about`, `loom/provenance.ts`), `render()` derives the prefix,
  and nothing parses the text back.
- **The display is a PROJECTION of the transcript, and `onActivity` is a bare signal.** `Progress`
  carries nothing: it says "look again", and the driver re-reads the root's transcript
  (`cli/transcript.ts`). It was a seven-variant union describing every event, until the terminal
  driver stopped reading any of it — nine construction sites, zero payload readers, which is the
  `#busy` mistake in another costume. A transcript beats an event stream for this because it cannot
  disagree with what the model saw; an event stream demonstrably did, and dropped an answer.
- **A workdir teaches the agent through the filesystem, and the harness only names the roots.** The
  thing it teaches through is the **LIBRARY**, and an entry is a folder holding a `README.md` — what it
  is and how to use it, read by a person and by an agent. **ONE ENTRY FILE SINCE 2026-11-08** (owner; card
  `t20261108-193153-57a1`): it used to be the SKILL file or the MEMORY file, and those two names asserted
  a TYPE that the entries themselves blur — a procedure accretes the facts it was run against — so the name
  sometimes asserted a false one and an agent selecting on it was misled. **`description` carries the
  selection job now**: it must read as WHEN TO READ the entry (`tools/description_gate.ts` refuses one
  that is merely a title), and `AGENT.md` is the other name, beside CODE, read before CHANGING it.
  **Still no `kind:` front-matter field**: one was proposed and rejected on 2026-09-15, because a skill
  expires too (k8s → ExampleCluster), so type predicts nothing about staleness — the only thing the field
  was for. A date does that job instead, `as_of:`, which is REQUIRED on every entry and means "the date
  the person who maintains this last checked it and still agreed with it". This was called `skills` until then; the word excluded memory,
  which was the objection, since they are one mechanism found the same way and read with the same
  verb. **There is no verbatim memory section**: `.loom/README.md` used to be pasted into every prompt
  on the grounds that "always relevant" distinguished it from a skill. It does not — a memory is
  chosen by reading a description, exactly like a skill — and pasting made the one unbounded thing in
  the prompt the thing nobody could see growing. There are **two roots**, and the system one is
  **read where it lies, never copied**: `BUILTIN_DIR`
  (`loom/library/`), overridden by **`--library DIR`** so a rollout can be handed a candidate library.
  `~/.loom/library` is the **user's**, across their workdirs, and it is the ONE library an entry is
  kept in. **A THIRD DEFAULT ROOT, `<workdir>/.loom/library`, was deleted on 2026-10-01** (Xiaohu; the
  spec is `loom-hq/docs/tracking/features/open/one-library-and-sessions-instead-of-workspaces.md`): knowledge
  compounds only if a fact learned in one project is there for the next, five clones of related repos
  were giving five divergent libraries, and the split's benefit — a project's own knowledge committed
  with it — was largely theoretical, since `.loom/` is gitignored whole. **What went is the DEFAULT,
  not the capability**: a caller may still NAME a root (`libraryRoot` in `library.ts`), which is how a
  MOUNT works, how a CANDIDATE tree is pointed at (`--library`), and how a sub-agent is given
  `<loomDir>/library`, its loom folder being TOLD by its parent
  (`startWorker.agent(name, dir, task, { loomDir })`, default the parent's own, handed down like the
  log folder; the root's is `<workdir>/.loom`, never searched for), named by absolute path when it is
  not the workdir's own and granted read and write. A root a caller NAMED is NAMED whether or not it
  exists yet, because a root the agent cannot see is one it cannot start using — and so is the personal
  root, which is named the same way; only the system root is gated on `hasRoot`, since a missing tree
  there means a build with no entries rather than a library not begun. **THE LAYOUT IS THE AGENT'S
  CALL, NOT A RULE** (Xiaohu, 2026-10-01): no code enforces a folder per project and nothing
  enumerates one, so the personal root is a tree the AGENT organizes — a folder per project when that
  helps, the top level when an entry holds wherever it works, and the `description` is what a later
  run chooses by. A `.loom/library` from before 2026-10-01 is not read — the personal root is the
  library in every workdir. Nothing says so at start-up any more (Xiaohu, 2026-10-15): the notice was
  a migration aid, and the migration is over. **A root a caller names is about SCOPE, not
  writability** — it is read in the workdirs that were told about it, versus everywhere. **Neither of
  the writable trees is tracked** — `<workdir>/.loom/library` was committed until
  2026-09-15, on the argument that an entry is source and wants history; Xiaohu's call was that a
  note the agent writes about working HERE is local, and `.loom/` is gitignored whole. `loom/library/`
  is the tracked one, and its bar is below. The personal root said "Read-only to you" until
  2026-09-13, which made writability the distinguishing feature and also withheld the one fact
  needed to START a personal library until one existed. Writability is its own axis,
  **`allowGlobalUpdate`** (`--no-global-update` to deny), **default ON at BOTH doors, from one**
  **constant** — and the only write loom does outside the workdir. NOTHING isolates `HOME` per trial (only the
  unit tests do, via `withHome`), so an entry written by one trial is read by the next and the
  library being measured stops being the one that was passed in — the same argument that deleted the
  install-time copy — so a MEASURED run must deny it, and Harbor does, passing `--no-global-update`
  unconditionally rather than inheriting a default (`loom_harbor/agent.py`). **Opt-in was tried and
  reverted**: `--allow-global-update` (e47a6ac, 2026-09-13) argued defaults must fail safe, and the
  measurement went the other way — `~/.loom/library` reached 39 entries in six days, every one written
  by an agent through the CLI with no flag passed, so a deny default removes the capability from every
  run that has ever used it and says nothing while doing it. Xiaohu's call, 2026-09-21: the eval door
  asks for safety explicitly; the interactive door does not have to ask for the point of the tree.
  **What WAS a bug, and is fixed**: the flip back (fddd356, one bullet of a fifteen-flag rename) left
  the default at the CLI only — `main.ts` granted by omission while `new Rollout({})` denied by
  omission — so the capability AND the prompt sentence naming the root depended on which door a run
  came through, and each half was pinned by a test in a different file. The default now lives in
  exactly one place, `DEFAULT_GLOBAL_UPDATE` in `library.ts`: `rollout.ts` normalises an absent option
  against it into one field read by the prompt and both write grants, `main.ts` seeds the flag from
  it, and `tests/global_update_test.ts` runs one probe through BOTH doors asserting they produce the
  same grant and the same prompt. The
  system tree is never writable, so a discovery run cannot edit the library under evaluation; that
  is why `writeAlso` is a separate list from `readAlso` rather than the same one. It was a copy
  until 2026-09-13: `installGlobal()` wrote `~/.loom/library` from `loom/library/` at install time,
  and that had to go for two reasons. A forgotten `deno task install` meant a run read the PREVIOUS
  tree, so an edited entry looked like an entry that changed nothing — a stale measurement
  indistinguishable from a real result. And because the destination was **machine-global**, two
  concurrent rollouts carrying different candidate trees clobbered each other, which made "evaluate
  two libraries at once" impossible at any level of care. Passing the path fixes both and deletes
  `installGlobal`, `copyDirSync` and the staleness trap. What it costs: every root the prompt names
  must also be in `readAlso` (`rollout.ts`), or the agent reads a path it was granted no access to —
  `hasRoot` keeps `libraryContext` from naming an absent root, and `tests/rollout_e2e_agent_test.ts`'s
  SYSTEM-entry case fails if the grant is dropped. **No index is generated, no front matter parsed,
  no name clash detected**: the prompt carries the two root paths, and the agent reads a root and
  follows it to whichever child it names. So the section's length does not depend on how many entries
  exist, and adding one needs no harness change. A skill is a folder with a `README.md` and whatever
  it needs beside it, **including further entries** — the same rule at every level, which is why the
  top of a root is just an entry whose body points at its children. Code belongs there too: a tool
  the agent wrote lives beside the entry that explains it, and `loadTools(name, path)` is what
  makes it callable. What this gives up is push-discovery — the agent must choose to read a root,
  where a generated index put the names in front of it. That trade is **unmeasured**.
- **A tool SCHEMA declares the contract; the PROMPT declares what the code runs among.** A schema
  says what one tool does and travels with every call — `repl_run`'s async semantics (finished vs
  promoted, and that nothing is killed), the value contract, `PLAIN JAVASCRIPT`, and its arguments.
  The REPL's verbs — `read`, `edit`, `img`, `tools.*`, `workers.*`, `loadTools`, `startWorker.*`,
  `stopWorker`, `sh`, `fetch` — stay in
  `buildSystem` even though they are arguably `repl_run` facts, and the line is **capability
  dependence**: `sh` and `Deno.Command` exist only under `allowSh`, so the set is config, not
  contract. Moving them into the schema was considered and rejected
  because it would give "the surface advertised is not the surface granted" a SECOND home — the bug
  class that already shipped once, when the guard test checked `allowSh` only and passed while the
  prompt promised `fetch` to a repl with no network. One generated place, one guard. Cost accepted:
  "what can I call?" is answered next to the prompt's other cross-cutting facts rather than on the
  tool whose argument it is. **A schema line must change what the agent DOES**, since it is paid on
  every request — which is why `repl_stop` lost "the only way to end code that is still running"
  (implied by "works on a wedged or busy one") and why `wait` does not warn that pairing it with a
  `repl_run` is a no-op (measured: 3035ms vs 3036ms, and it is rare). Schema text is cache-neutral
  against prompt text: the `cachePoint` sits after `system`, and the cached prefix is ordered tools
  → system → messages, so both live in the same cached block.
- **The system root is PRELOADED; the prompt is therefore two halves with a rule for each.** The
  always-on instructions live in `loom/library/README.md` and are pasted into every prompt, front
  matter stripped; `buildSystem` keeps only what a static file **cannot** be trusted with. The line
  is capability-dependence and fatality: verb existence and the capability wordings stay generated
  (a file cannot know that `--no-repl-sh` was passed, and a prompt promising `sh` to a repl without
  it burns a turn), and so do `Plain JavaScript only` and the value contract, because without either
  the first exec fails outright. Everything else — batching, verification discipline, `TMPDIR`,
  `help(workers)`, what `wait()` is for — is prose that moved. That took `buildSystem` from 9,671 to
  5,995 characters and made the moved half **editable without a code change**, which is the whole
  point: an optimizer can only optimize data. Two guards, because the split creates two new ways to
  lie: `prompt: a DENIED capability is never advertised, and the network is never DENIED` covers the one
  axis there is left, `allowSh`. It ran over the 2x2 of both grants until `allowNet` was removed on
  2026-09-22; the network half is now the OPPOSITE assertion — `fetch` is promised in both wordings because
  it works in both, and a prompt that went quiet about it under `--no-repl-sh` would understate the surface
  the agent holds. Before that it checked `allowSh` only, and passed happily while the prompt promised
  `fetch` to a repl with no network — which is what put a second axis there in the first place. The other
  guard, `prompt: every skill is LISTED, with a path, and the root promises no verb to get them`, pins the
  root's one claim that needs backing to something real. **Asserting on prompt prose needs `flat()`**: the
  text is now wrapped Markdown, so a sentence contains newlines and a plain `includes` of it fails on text
  that says exactly that.
- **ONLY the system tree is listed; the two writable roots are NAMED.** `libraryContext` runs
  once, in the `Rollout` constructor, and its string is the system prompt for every turn of every
  worker. The system tree is fixed for the run and read-only, so a snapshot of it stays true. The
  personal and workdir roots are writable, which makes a snapshot wrong twice: an entry the agent
  writes mid-session never appears in its own listing — the one listing it can be sure is relevant —
  and the section goes on asserting a set that has changed. **A prompt confidently out of date is
  worse than one that says where to look**, so those roots are named and read on demand, and a
  root's own `README.md` naming its children is what keeps them reachable rather than merely
  unlisted. Same principle as the depth-1 cap: descriptions are pushed only where they cannot go
  stale. Listing them was tried and Xiaohu rejected it twice; `tests/library_test.ts` now pins it.
- **Every SYSTEM entry is LISTED in the prompt, and that reverses two earlier designs.** The root's
  hand-written `## Here` duplicated each child's description with nothing keeping the copies in
  step. A lister loaded as a tool (`skills.list()`) fixed the duplication and was then **never called**
  — measured zero times across four GAIA trials and a local repro, while an entry written for the
  exact obstacle the agent was failing on sat unread in its own prompt. Asked outright it used the
  lister first try, so the barrier was never capability: **an entry's worth cannot be judged before
  reading it**, which makes "should I look?" unanswerable. So `libraryContext` now emits
  `name — description — path` per entry FOLDER from front matter parsed at call time (`subEntries`), and
  reading one is the `read` verb that already exists — no load, no namespace, no second decision.
  The lister module is deleted. **The listing stops at DEPTH 1**, so its length is proportional to
  top-level categories rather than to every leaf — an unbounded walk made four entries eight lines
  and fifty a hundred, in every request, forever, and a category's own `README.md` names its children
  instead ("an entry is a folder, all the way down" is what makes that reachable). Capping it is safe
  only because the listing is no longer what makes entries get read: **the root now carries a
  DIRECTIVE**, and across six framings with the listing suppressed an imperative got an entry read
  3/3 while its absence got 0/3 — rationale at length, with no imperative, did nothing. So discovery
  is the directive's job and the listing's remaining job is telling near-identical names apart,
  which is why descriptions stay and the subtree goes. `tests/library_test.ts` pins both halves: that
  top-level skills still each earn a line, and that a nested one is NOT listed.
- **The system prompt stays DECLARATIVE; ADVICE lives in the library.** The prompt
  (`loom/worker/system_prompt.ts`) says what loom is, what the verbs and tools do, and the facts of
  this run. How to work well, and what to check before acting, goes in the library: the root
  `loom/library/README.md` for advice that holds everywhere, an entry for advice tied to a situation.
- **What may be an entry in `loom/library/` is bounded by a bar: true of any repository, in any
  workdir.** Being in the system library means every prompt pays a line for it and that it reaches an agent being
  benchmarked, so guidance which is only correct inside a benchmark stays out — that belongs in this
  repo's own `.loom/library/`, which nothing uploads. "Changelogs and formatting are not scored" is
  the example that makes the line concrete: true of SWE-bench, and actively wrong advice for real
  work. Adding one needs no harness change and no edit to the root: write `<name>/README.md` with
  `name` and `description` front matter, where `description` is **when to read this** rather than a
  title, since it is the line an agent chooses from and the only copy of it.
- **A run gets its own temp dir**, under the OS temp root and pointed at by `TMPDIR`, granted to
  every repl in the tree. Not `/tmp` (that would widen the sandbox to every other process's scratch)
  and not `.loom/tmp` (that would grow inside the repo forever, since nothing cleans it).
- **Compaction is the loop's job, not a verb — and the flag is the WINDOW, not the trigger.**
  `--max-context N` (default 200,000, the standard Claude window) states how much room there is;
  compaction fires at **0.7** of it in the background and again, **blocking**, at **0.9**. It is
  stated rather than detected because loom talks to whatever a `--provider` spec names, and a
  per-model table is a second source of truth that goes stale — but being the window makes it a fact
  off a model card rather than arithmetic the caller has to redo. It was `--compact-at 120000`, the
  trigger itself, until 2026-09-15: that number silently discarded 88% of a 1M window, and its
  derived hard mark (`1.3x`) could land PAST the window it existed to stay under — `--compact-at
  180000` on a 200K model put it at 234,000, so the request the hard path protects against was
  refused before the path could run. Any soft mark above 0.77x had the same hole; fractions of a
  stated window close it by construction. **`MIN_GROWTH` (12 messages) gates the soft path, and the
  hard mark overrides it ONCE per episode.** Both halves are measured: without an override, a
  transcript that reaches 0.9 in under twelve messages (one big `read`) was refused a compaction at
  exactly the point it could not survive without one; with an UNCONDITIONAL override, a discarded
  summary re-fired the attempt every turn — three summariser calls in one short run, none of which
  landed. **The summariser is a FORK of the agent** — a harness-owned worker (`worker/compactor.ts`)
  seeded with the very messages being replaced plus one `[loom]` instruction, so the provider's prefix
  cache matches from token zero and the compactor can check a fact before stating it. It is NOT the
  agent's child: no `procBudget` charge, absent from `help(workers)`, never evicted — compaction is
  not a choice the agent made, so charging it to the agent's allowance would starve it exactly when a
  budget-1 worker with a repl open needs it. Bounded by a `ttlSec` of half the turn stall, the same
  budget the direct call had. **It also writes the DURABLE half**: `README.md` entries for what the
  messages established, with an index line each in the summary, because a summary keeps one
  conversation alive and records nothing for the next one. Entries come FIRST (the report ends the
  work), so a compactor that never delivers a summary still leaves them — and nothing about them may
  cost a summary, which is why the parent only WARNS about a line naming a file that is not there. It
  runs at the points where **nothing is
  outstanding**: after `read()`, and after a turn's tool results are all appended. The second
  matters more, because an agent grinding through a long tool-call loop hands off almost never and
  that is exactly the run that fills the context. Two guards, both from a measured run: at least
  `MIN_GROWTH` new messages between compactions, and a summary is applied only if it is at most HALF of
  what it replaces — `SUMMARY_MAX_FRACTION = 0.5` in `compact.ts`, not merely "smaller" (summarising one
  message produced 1761 chars).
- One word for the whole handoff flow: **handoff** (never "report").
- Leave a `ponytail:` comment when you take a deliberate shortcut with a known ceiling, so it's
  tracked instead of forgotten.
