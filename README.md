# Loom

A **code-mode agent harness**: the agent acts by writing code in a session-based runtime — MCP/gym
tools, multimodal I/O, and (later) sub-agents are reached _from inside_ the code, instead of via
direct tool calls. Loom is both a **research artifact** (does code-mode beat direct tool calling?)
and an **RL training harness** (the runtime is the action space).

The harness is a **Deno/TypeScript** project. It runs the agent's code in a persistent **JS REPL**
and mounts **any stdio MCP server** (any language) behind a nested `workers.<name>.<tool>`
namespace. Design + rationale: `loom-design.md`; implementation notes:
`object-design.md`; runner/gym contract:
`runner.md`.

## What's implemented

The native tool surface is **five entries** — `repl_run`, `repl_sh`, `repl_stop`, `repl_list`, `wait` —
and it does not grow when you start a worker or load a module's tools.

- **Named REPL sessions** — persistent, workdir-scoped Deno subprocesses.
  `repl_run(code,
  name?)` creates one lazily, so `repl_stop` + a fresh call **is** reset. Errors
  return as text, and a `repl_run` that outruns its wait is **not killed**: it keeps running, the
  agent is told, and its output arrives later as a message. A second session is how the agent works
  while one is busy.
- **Output is explicit: what a body RETURNS is what the agent sees**, and it sees nothing else.
  `console.log` goes to the repl's log file, never to context, so whether a line is seen never
  depends on timing. One value per `repl_run` — a string, number, plain object/array, or a list of
  those; a picture or a document is `await read(path)`, which returns numbered lines for text and an Attachment for an image or a document; anything else throws and names what it choked on. The
  value comes back with the call that asked for it, or as a message if it outran its window.
- **Two namespaces, discovered with plain JS** — `help(workers)` is the inventory of the processes
  the agent started and `help(tools)` of the code it loaded, `Object.keys(workers.weather)` one
  server's tools, `help(workers.weather.forecast)` one tool's signature. No `list_tools()`, no
  `describe()`. The catalogue lives in the bridge, never in the system prompt, so starting a server
  keeps the request prefix byte-identical and the provider's cache warm.
- **Sub-agents** — `startWorker.agent(name, dir, task)` delegates, and a **sub-agent is opaque**:
  only its response crosses over, never its tool calls or its own repl's output. `help(workers)`
  lists every worker started; `workers.<name>.status()` is what a child is doing now;
  `stopWorker(name)` kills and forgets. For a long command, `sh` in a repl is the answer
  — it keeps running if it outruns the wait, and its result arrives as a message.
- **Skills in two roots** — the system library that lives in `loom/library/` (read-only, overridable with `--library`) and
  `~/.loom/library`, read in every workdir and the ONE an entry is kept in. The per-workdir
  `<workdir>/.loom/library` is not read: a folder left in a checkout is reported at start,
  with the one-line copy that saves it. A caller can still NAME a root — a mount, a
  candidate tree, a sub-agent's loom folder — and **the layout inside the tree is the agent's call**,
  a folder per project when that helps and the top level when an entry holds wherever you work.
  The agent writes that root, and it is **the run's user library**: `~/.loom/library` by default, or
  whatever `--library DIR` names — naming one REPLACES the default rather than stacking beside it, and
  a run requires it to be WRITABLE. A MEASURED run passes `--library` with a directory of its own,
  because the default path is machine-wide and an entry one trial leaves behind is read by the next.
- **One capability flag** — `--no-repl-sh` denies subprocesses to every repl in the tree (on by
  default). There is none for the network: a run that must not reach it is denied it by its
  container, which is airtight where a flag was a guardrail, and subprocesses cannot be outsourced
  the same way because loom spawns its own. `allowSh` is an escalation primitive,
  so with it on the workdir scoping is a guardrail; with it off, a boundary — except through a
  symlink the workdir already contained, since a read is checked on the path as written rather
  than on where it resolves to.
- **Handoffs instead of polling** — a worker flushes and notifies exactly when it stops producing
  (blocks on input, or ends), so N prints cost **one** message, not N. Nobody awaits a child: a
  parent takes another turn, parks, or is woken. `parked` means work continues below me; `idle`
  means the whole subtree stopped, and only `idle` is reaped, evicted, or ends a rollout.
- **Bounded context by construction** — output over `maxInlineBytes` becomes a head+tail preview
  plus a file path, spilled to disk **as lines arrive** (so a gigabyte of prints costs a preview's worth of
  memory). One subprocess budget — `maxProcesses` — covers repls **and** workers of all three kinds;
  loaded tools start no process, so they cost nothing.
- **`loom` CLI** — runs in the **current directory** (the workdir), writes
  training-ready traces (one JSONL per agent). Exit code is non-zero for **harness faults only**; a
  spent step budget or a wrong answer exits 0, because scoring is the gym's job.
- **Providers** — `ScriptedProvider` (hermetic), `OpenAIProvider` (the official client, so also
  Qwen/GLM/vLLM behind an OpenAI-compatible endpoint), `BedrockProvider` (`BedrockRuntimeClient` +
  `ConverseCommand`). The SDK-backed two are loaded **lazily**, so a `scripted:` gym trial resolves
  neither.
- **`servers/`** — `serveStdio(tools)`, the MCP _server_ half of the protocol whose client is
  `loom/mcp.ts`. A mocked domain (email, calendar, …) is a few lines on top of it.

Python is deferred: it returns later as a **worker kind**, not a second REPL.

**Light, not dependency-free.** Deno stdlib (`@std/*`) plus five deliberate libraries, each where the
thing it does is a protocol or a security primitive rather than a few lines: the **AWS SDK** (signing +
the credential chain), the **MCP SDK** (client), **openai**, **zod** (tool schemas, and the runtime
check on a tool call's arguments), and **ink** (terminal layout, `loom/cli/` only). `AGENTS.md` names
the reason for each. `deno task check` runs fmt, lint, a `deno check` of every `.ts` file the tree owns (`tools/check_tree.ts`, whose two exclusions each carry their reason on the line) and the suite.

## Quickstart

```bash
# Deno on PATH (one-time): curl -fsSL https://deno.land/install.sh | sh
export PATH="$HOME/.deno/bin:$PATH"

# run the tests: what your change can affect by default, the whole suite when you say so
deno task check         # fmt --check + lint + type-check every .ts the tree owns + the whole suite — the push gate
deno task test          # ONLY the tests your change can affect (static import graph); prints its selection
deno task test:all      # the whole suite (== deno test -A), which is what `check` and the pre-push hook run
deno task test:changed  # the same tool as `test`, by its old name

# run the agent in the current dir with a real model. MCP servers are NOT declared anywhere:
# the agent starts one with startWorker.mcp(name, command), and the library entry that needs
# a server carries the call to copy
cd /some/workdir
deno run -A <loom>/loom/main.ts "your first message" --provider openai:<model>@<endpoint>
#   a conversation at this terminal; with nobody at the keyboard, use `loom acp` and a client
#   (loom/acp/README.md; `loom/acp/client.ts` runs one task as one prompt)
#   scripted (hermetic): --provider scripted:PATH.json
#   bedrock:            --provider bedrock:<model-id>   (AWS_* env)
#   anthropic:          --provider anthropic:<model>    (ANTHROPIC_API_KEY; @URL for a proxy)
#   a NAMED SERVICE (SiliconFlow, a vLLM box) is an ENTRY, never a TYPE: kind openai + its baseUrl
#   artifacts -> ./.loom/sessions/<id>/run-<stamp>/{meta.json,prompt/,root/}

# interactive: a conversation, with /help /prompt /jobs
deno run -A <loom>/loom/main.ts        # or just `loom` once installed

# every run saves a conversation, and plain `loom` CONTINUES the one you were last in here —
# one agent per workspace, so a second conversation costs a name
loom                                   # continue where you left off
loom --session notes                   # a second conversation here, resumed or started
#   ...or `/resume` in the CLI to pick from a list, `/clear` to empty the one you are in

# working ON loom: Ctrl-D, then pick the edited code back up where you left off
loom
```

Evaluation runs on [Harbor](https://github.com/harbor-framework/harbor) — it owns the task format,
the container, and the verifier phase, so loom is an _agent_ it invokes rather than something that
orchestrates trials itself:

```bash
uv tool install harbor          # harbor, hb, hr
brew install colima docker && colima start   # a container engine (Docker Desktop needs a licence)
harbor init --task <org>/<name> # scaffold a task: instruction.md, environment/, tests/, solution/
harbor run --agent <import.path>:<Class> --model <m> --path <task>
```

An MCP server is started by the agent, from a command it names — there is no config file and nothing
is declared:

```js
await startWorker.mcp("mini", "python3", ["path/to/server.py"]);
await startWorker.mcp("api", "https://host/mcp"); // remote: Streamable HTTP, then SSE
```

A skill that needs a server carries that line, which is what tells the agent it exists.

## loombot™ — the same agents, in a browser

`loom` is one conversation in your terminal; **`loombot` is many, served over HTTP** — and it is the only
served surface, so managing agents never needs the terminal.

**A SESSION IS STARTED FROM THE PAGE, AND ITS HISTORY LIVES WITH THE CODE.** Open loombot's page and send the
first thing you want worked on: that message names the session and starts it, working in the directory loombot
was started in. Each session gets a folder of its own, `<workdir>/.loom/sessions/<id>/conversation.jsonl`,
so the history stays with the code it is about and moves with the repo — and **THE PARITY IS THE POINT**:
`loom --resume <id>` in that directory opens the same conversation, so a session can start in the browser
and continue in a terminal (or the other way round). Two front ends, one agent. **THE LIST IS THE DISK**: the folders under `<workdir>/.loom/sessions/` are the
sessions, so there is no index to go missing - a rename of `~/.loom`, or a deleted file, cannot empty the
panel. The one fact kept in a file is the RETIRED ids (`<workdir>/.loom/sessions/retired.json`), because an
id is never reused: a tab still open on a deleted session must get a 404 rather than somebody else's agent.

```bash
deno task loombot            # or `loombot` once installed
#   --port N                 default 7777
#   --public-host NAME       a name this loombot answers to besides loopback: a tunnel's hostname
#   --add-dir DIR            READ AND WRITE for every agent, in every session; repeatable
#   --max-processes N        live subprocesses an agent tree may have at once (default 24)
#   --max-inline-imgs N      images pasted into one turn (default 4)
#   --max-tokens N           one assistant turn's cap
#   --no-repl-sh             take the shell away from every agent
```

**THAT IS THE WHOLE OF IT** (plus `--help` and `--version`), and each one is there for the same reason: it
is a GRANT or a CAPABILITY, and nothing else is in a position to give it — a browser session cannot widen
its own process budget, and a page cannot grant itself a directory. `--add-dir` is resolved at startup
against the directory loombot was started in and refused if it is not there, because it grants READ AND WRITE
in every session; what each path resolved to is printed on the way up.

**REACHING IT FROM ANOTHER MACHINE IS A DEPLOYMENT, NOT A FLAG.** loombot listens on loopback and terminates
no TLS of its own, so it is reached by putting a terminator in front of that port — a tailnet, a Cloudflare
tunnel, Caddy on a domain of yours — and telling loombot the name you will type with `--public-host`, which is
what its `Host` check needs: without it, a request that arrives through the tunnel is refused BY NAME, with
the flag to add. **The port itself is never published**, because whoever gets past the door runs an agent
with the permissions loombot was started with — `loombot --help` says that in one sentence.

**EVERYTHING ELSE HAS A HOME THAT IS NOT A COMMAND LINE**, and loombot says so, by name, when you type it:
the model and the provider are configured in the panel on this loombot's own page (it writes
`~/.loom/config.json`, and a save takes effect for the NEXT session with no restart), the context WINDOW is
a property of the MODEL and lives in its entry in that same file, the SCOPE is the directory you started
loombot in (`WorkingDirectory=` from a service manager), and the DEVICES that may enter are a file
(`~/.loom/devices.json`, mode 0600, public keys only — there is no secret on this machine to steal). There
is no `--` separator either: **loombot and loom are two launchers**, and loombot does not start loom.

**THE CREDENTIAL IS A DEVICE, NOT A TOKEN, AND THERE IS NOTHING TO TYPE.** A browser generates a keypair
locally and hands loombot only the PUBLIC half (`~/.loom/devices.json`); what it carries afterwards is an
opaque session id whose sha256 sits in a table in memory, and the device signs for a new one when it
expires. So the way in is the door at `/pairing`, opened with a **six-digit code loombot prints in its own
terminal** — five minutes, one use, three wrong tries — and the device table, not a password, is what the
settings page lists and revokes from. The session cookie is `HttpOnly; SameSite=Lax; Path=/`, with a
**fifteen-minute `Max-Age`** and `Secure` when the request arrived over https, and a restart of loombot ends
every session: the browser signs for a new one with nobody present, so what a short cookie costs is a
signature, not a login. loombot prints its address on stderr and **no code** — a code is printed when somebody
opens `/pairing`, and only where a terminal is watching, so from a service manager, a pipe or a `> file`
there is none. An unauthenticated request for a PAGE is redirected to that door; a `fetch`, a JSON client
and the WebSocket upgrade keep a plain **401**, because none of them can fill in a form and a redirect they
cannot follow reads as a broken server. There is no `?token=` in any URL: a secret in a URL is in the
address bar, the history, the `Referer` of every link on the page and any access log in front of you. There
is also no unauthenticated mode — `--no-token` was deleted, because a flag that turns off the only barrier
in front of a process that runs shell commands is not worth its risk.

**A LOOMBOT IS A DAEMON FOR THE FOLDER YOU START IT IN.** That folder is the **scope**, and it is not a flag:
`cd ~/work && loombot` serves `~/work`, and from a service manager it is that unit's `WorkingDirectory=`. Every
session works there and no session chooses another — the directory you started loombot in IS the read/write
grant of every agent it serves, resolved to a real path so a symlinked spelling cannot be smuggled past a
comparison. There is no picker and no `--open DIR`: a session does not choose a directory, so nothing asks,
and the new-session page states the grant once instead of offering a box for it. The session LIST is the
folders under that folder's `.loom/sessions/` - one per session - so nothing outside the workdir can empty
the panel, and moving the folder takes its sessions AND its retired ids with it.

**One instance per port, and per scope.** A second loombot on a taken port refuses and names the scope of the
one holding it (asked over `GET /instance`, which answers loopback only), then suggests a free `--port`:
auto-moving would print an address that is then wrong in your bookmark. And because browsers do **not**
scope cookies by port, the session cookie is NAMED for its instance — `loom_session_<hash of scope>` — so
two loombots on 127.0.0.1 neither authenticate nor log each other out.

In the page: with no workspace chosen, `/` is the **welcome AND the picker** — one line of what loom is,
and under it the directory browser, which is server-side because a browser hands a page file names rather
than a path. ONE page at ONE address: there is no `/open` (it 404s — a redirect would be a second address
that still works), and the workspace page's **open workspace…** button leads back to `/`. The word on
screen is **workspace** everywhere; `workdir` stays the
protocol field and the agent's own name for its directory. Every page has a **side panel** of the
workspaces you have opened with each one's status and an **open workspace…** button, and per row
**stop agent** (ends the processes and keeps the conversation — offered only while one is running, and not
the same as the **stop** button on a conversation, which interrupts the turn in flight), **clear** (empties
the conversation, archiving it beside itself as `cleared-<stamp>.jsonl` — it asks first, and the question
names the archive, because that is what makes it undoable) and **forget** (drops the row from the panel; the
conversation stays in the workspace, so opening that folder again brings it back). What happened last —
including the archive path — is reported in the panel itself, not in an `alert()`. Below 720px the panel
collapses behind a **workspaces** banner that names the workspace you are in, because at four workspaces it
was eating 320px of an 844px phone screen before the conversation began. There
is no rename and no create-by-name: the name is the directory. Opening and resuming are the same code path
— `Session.open` reads the session file if it is there and starts fresh if it is not — so an agent is a
revived conversation, not a resident process.

## Layout

```
deno.json                 tasks (test/install/loom/debug), import map (@std/*)
loom/                     session.ts (interface-agnostic), mcp.ts, traces.ts, sessions.ts,
                          main.ts (CLI)
  cli/                    mod.ts, tui.tsx, commands.ts, markdown.ts — the terminal driver
  worker/                 types, input_queue, output, worker, agent, shell, rollout, bridge
  repl/                   repl.ts, proc.ts, js_repl.ts — the code session
  providers/              types, scripted, openai, bedrock, anthropic, aws_creds, retry, factory
loombot/                    main.ts (binary), serve.ts (HTTP), registry.ts (workspaces),
                          web.ts (renderer), auth.ts (token + cookie),
                          notify.ts + push.ts (the machine's own push: the decision layer and
                          the config/send), push_web.ts (RFC 8291 + 8292 over WebCrypto)
servers/                  stdio.ts — the MCP *server* base for mocked domains
tests/                    worker_core_test.ts (pure), rollout_surface_test.ts (e2e), mcp_test.ts,
                          aws_creds_test.ts, bedrock_shape_test.ts, retry_h2_test.ts
```

**Where the design docs are.** `loom-design.md`, `object-design.md`, `runner.md` and the rest of the
design record are **not in this repository**: they live in a separate, private repository (the hosted
product's own working record) and are meant to be published at `docs.loombot.dev` later. **That
repository is `loom-hq`**, so a citation of one in this tree is a path THERE and is spelled
`loom-hq/docs/runner.md` - `ls` will not find it here, and that prefix is what says so. Everything this
README links to is in this tree.

## Not yet (roadmap → `loom-design.md` §13)

- **Evaluation on Harbor.** Loom's evaluations run on
  [Harbor](https://github.com/harbor-framework/harbor), which provides the task format
  (`harbor init`), the container environment, the verifier phase and rubric checks (`harbor check`),
  and — crucially — native `[[environment.mcp_servers]]` declarations. Loom does not ship an
  evaluation harness; what is left to build is the part only we can: a `BaseInstalledAgent` that
  installs Deno + loom into a task container and runs one `loom acp` session, plus mocked domain servers on
  `servers/stdio.ts`.
- **Time/clock control** — seeded `now` per domain server; `libfaketime` for the strong-isolation
  tier.
- **MCP over HTTP/SSE** + resources/prompts/sampling (stdio + `workers.*` done).
- **RL loop** — wire Loom as the verl action space over gym-as-MCP.
- **Async work** — in-REPL promises + shell and agent workers (`startWorker.shell` /
  `startWorker.agent`) (design:
  `loom-design.md` §6–§7); (+ per-agent traces), skills-as-files, container/microVM isolation,
  real-model + multimodal-iteration evals (τ-bench / BFCL / doc-VQA).

Status: **MVP / pre-research.**

## Licence

**AGPL-3.0-only** — see `LICENSE`. Read it, run it, change it, publish what you learn from it: the harness is
free for research and for your own use, including inside a company.

**The repository carried Apache-2.0 until 2026-11-27 and has been private throughout; `LICENSE-HISTORY.md` says what that means for a release tarball you may have seen.**

**Commercial use needs a licence from us.** If you want to run loom as part of a product or a service you sell,
and you would rather not publish your changes to it, that is the conversation `COMMERCIAL.md` opens. This is the
whole of the business model: the code is open so the work can be checked and built on, and the licence is copyleft
so that selling it is a decision somebody makes on purpose, with us.

What sending a change means, and what a feature costs: `CONTRIBUTING.md`.

Two things the licence does not cover, said here because this file is the only place that can say them:

- **The name and the mark.** `loombot` is the hosted product; its name and its logo are reserved (an
  unregistered mark, `loombot™`). A fork may do everything the licence allows except call itself loombot,
  or wear its mark.
- **The hosted service.** The relay, the device directory and the portal are not in this repository and are not
  licensed by it.

And the thing a licence cannot say: **the design is readable by whoever looks.** Loom runs code with your
permissions, so the prompt, the tool descriptions and the library ship in the open — a release keeps `/prompt`
and `/jobs` on purpose. `release.md` §"WHAT A RELEASE DISCLOSES" is that decision, and a closed harness
built with Deno's `--allow-all` is the thing we would not install ourselves.
