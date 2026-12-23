# `loom/acp/` — `loom acp`, the Agent Client Protocol on stdio

`loom acp` makes loom an [ACP](https://agentclientprotocol.com) agent: a client (an editor, Harbor's `acp` agent)
spawns it and drives sessions over newline-delimited JSON-RPC on stdin/stdout. It is a MODE of the one harness:
every ACP session is a `Session` opened as the CLI's interactive mode opens one, so the agent loop, prompt,
repl, library, sub-agents, compaction and MCP workers are unchanged.

- `protocol.ts` — **the wire, pure**: `AcpServer` over a `Backend` interface, and `project`, a transcript slice ->
  `session/update`s (root prose as `agent_message_chunk`, every tool call as `tool_call` + `tool_call_update`, a
  sub-agent's calls labelled with `_meta.loom`). No harness import, so its test drives it with a fake backend.
- `live.ts` — **`LiveSession`, an ACP session's lifecycle**: `Session.open` plus live trace
  persistence, the MCP-call record, `loom-trajectory.json` and the projection; one turn (`turn`), cancel, and
  close.
- `client.ts` — **the repo's own ACP client** (`spawnAcp`) for its tests and tools, and, as a command, ONE task
  as ONE prompt: `deno run -A loom/acp/client.ts <loom command...> acp [flags...] -- <task>` prints the reply and
  exits with the code in the table below. `loom_harbor` runs a trial with it.
- `backend.ts` — **`LoomBackend`**: one `LiveSession` per ACP session, opened at the first prompt (so the model
  can be chosen first), a prompt's usage from `usage.jsonl`, and how a turn ended as a stop reason. And **the
  opening**: one turn loom takes before the client's first message, whose real `repl_run` calls start the
  client's `mcpServers` with `startWorker.mcp` (`protocol.ts` `fromAcp`, `mountCalls`): one call starts them all at
  once and answers which started (a server loom cannot start, SSE or a spec with no command or url, is named
  there with its reason), then one call per started server answers its load report. That is the whole opening:
  loom has no task mode of its own, and a run that is unattended says so in its own instruction. So the servers are THE ROOT'S OWN — each costs it one slot, it can
  `stopWorker` and restart one, and **sub-agents do not see them** — and each result is the load report a
  self-mount gets; a refusal, the budget included, is that call's own error, and the session goes on. A
  server's `env` and `headers` are not in the code: the harness adds them to the root's mount of that server
  (`SessionOptions.clientServers`), so a credential never reaches the transcript. The turn is ordinary
  history (streamed, compacted, archived, cached); its messages carry `from: "loom"`,
  `about: { kind: "opening" }`, and its results no `elapsed_ms`, so it is byte-identical across runs.
- `atif.ts` — **loom's own ATIF export**: the run folder -> `loom-trajectory.json` (ATIF-v1.7), sub-agents as
  `subagent_trajectories`.
- `library_env.ts` — `LOOM_SYSTEM_LIBRARY` and `LOOM_EXTRA_LIBRARY`, composed into one system root.
- `client.ts` — **`spawnAcp`, the repo's own ACP client**: `loom acp` as a subprocess, newline JSON-RPC, the
  collected `session/update`s, stderr, a bounded wait per call, signals, and a close that drains and returns the
  exit status. Used by `tests/` and `tools/` (`smoke.ts`, `agent-ab/`) and by nothing in loom.
- `mod.ts` — **`acpCommand`**: flags and environment, stdout reserved for the protocol, signals through the CLI's
  own `flushOnSignal`. Before the protocol starts it makes the CLI's own checks through the CLI's own code: a
  refused flag value (`checkFlagValues`, e.g. `--max-context 0`) exits 2. The CLI's start sweeps
  (`start_notes.ts` `sweepAtStart`: dead runs' leftovers in a workdir, stale run temp dirs) run once per distinct
  session cwd, at that cwd's first `session/new` or `session/load`, in the background (nothing waits on them,
  not even `initialize`), and report on stderr; the process's own cwd is not swept unless a session names it.

## Environment

| Variable              | Why a flag does not do                                                  |
| --------------------- | ----------------------------------------------------------------------- |
| `LOOM_ACP_PROVIDER`   | the model and its endpoint differ per run; `--provider` wins when given |
| `LOOM_ACP_TRACE_DIR`  | where the client collects logs; also turns on `loom-trajectory.json`    |
| `LOOM_SYSTEM_LIBRARY` | a candidate system library, per job                                     |
| `LOOM_EXTRA_LIBRARY`  | `:`-separated entry folders added to it, per benchmark                  |

Everything else is a flag `loom` already takes (`--library`, `--model`, `--no-repl-sh`), or loom's own
environment (`LOOM_QUIESCE_GRACE_MS`, the provider's credentials).

## Under a client's deadline

loom has no time limit of its own: the client's deadline applies.
SIGTERM, SIGINT, SIGHUP and end of input END THE TURN first — every session is cancelled as `session/cancel`
cancels it, and each prompt in flight is answered `cancelled` (`mod.ts` `closeAll`) — then close every session in
full: `meta.json` says `outcome: "cancelled"` (and `signal` for a signal), beside `usage.jsonl` and
`loom-trajectory.json`. A SIGKILL cannot be caught: every agent's trace is saved as soon as its transcript grows,
`usage.jsonl` gets a line per model call, and `loom-trajectory.json` is rewritten at once on a new call and every
2 s otherwise, so a SIGKILL loses at most the turn in flight, about 2 s of trajectory, and the close-time summary.
Harbor's own timeout path sends the agent no cancel and no SIGTERM — it cancels its exec and then removes the
container — so under Harbor that SIGKILL is the ending to plan for.

## Where `loom-trajectory.json` goes

One file per session. The first session opened writes `<LOOM_ACP_TRACE_DIR>/loom-trajectory.json`, the path a
single-session client (Harbor: one session per trial) finds without knowing the id; every later session writes
`<LOOM_ACP_TRACE_DIR>/<sessionId>/loom-trajectory.json`. `_meta.loom.trajectory` names each prompt's file. It is
replaced atomically (temp file, then rename).

## MCP calls from repl code

`ToolBridge.onToolCall` (`../worker/bridge.ts`) reports every MCP tool call routed through the bridge. They are
streamed as `tool_call` / `tool_call_update` titled `workers.<server>.<tool>` with `_meta.loom.via = "mcp"` and
`parentToolCallId` = the repl call they ran inside, appended to `<run>/acp-mcp-calls.jsonl`, and listed in
`loom-trajectory.json` under that call's step.

## Loading a session (`session/load`)

`initialize` advertises `loadSession: true`. The `sessionId` names a conversation in loom's own store, looked
up in ONE place — where this process would have written it: `<LOOM_ACP_TRACE_DIR>/<id>/conversation.jsonl` when
the client set a trace dir, else `<cwd>/.loom/sessions/<id>/conversation.jsonl` (the folder `--resume <id>`
names). The history is replayed as `session/update`s before the answer — the person's lines as
`user_message_chunk`, the agent's as `agent_message_chunk`, each call as `tool_call` + `tool_call_update` (the
opening's calls and results too: they are history); a user-role line the person did not write (the opening's
note, a compaction notice) is not replayed — and the session then goes on in the same file. The request's `mcpServers`
are mounted exactly as `session/new`'s are (for the root, in its opening before the first prompt); a loaded
session's opening is those mounts, as a new one's is. An id with no conversation
is refused (`-32002`), and so is one that is not a plain folder name (`-32602`): unlike `--resume`, a load
never starts a conversation. An id already open is `-32600`, a relative `cwd` `-32602`, and a file there that does
not load `-32603`. A loaded session runs on this process's default model (`--provider` / `LOOM_ACP_PROVIDER`), not
on the model it was started with — as `--resume` does — until the client picks another with the `model` option.

SEEDING a run is the same verb: write the seed in loom's conversation format as a NEW session there, load it,
and send the last line as the prompt.

## How a turn ends

| Ending                                | `loom acp`                                                         | `client.ts` as a command (`exitCodeOf`) |
| ------------------------------------- | ------------------------------------------------------------------ | --------------------------------------- |
| completed                             | `stopReason: "end_turn"`                                           | exit 0                                  |
| the provider refused the content      | `stopReason: "refusal"`                                            | exit 3                                  |
| a provider error outlived its retries | JSON-RPC error `-32001` on `session/prompt`, notices in `data`     | exit 1                                  |
| `session/cancel`                      | `stopReason: "cancelled"`                                          | exit 1                                  |
| SIGTERM / SIGINT / SIGHUP             | the prompt in flight answers `cancelled`; then the signal's status | exit 1                                  |

ACP has no "error" stop reason, hence the JSON-RPC error. An ACP session is interactive, so the error does not
end it: the next prompt retries from the same transcript.

Cancel is the UI's interrupt (`Session.interrupt`, the model call) plus `repl_stop`'s `stopRepl` for the root's
busy repls (a running repl call cannot be cancelled short of ending its process, which costs its variables), and
the prompt answers `cancelled` once the turn has handed off (at most 5 s).
