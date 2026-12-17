# `loom/acp/` — `loom acp`, the Agent Client Protocol on stdio

`loom acp` makes loom an [ACP](https://agentclientprotocol.com) agent: a client (an editor, Harbor's
`acp` agent) spawns it and drives sessions over newline-delimited JSON-RPC on stdin/stdout. It is a MODE
of the one harness, not a second agent: every ACP session is a `Session` opened exactly as the CLI's
interactive mode opens one, so the agent loop, system prompt, repl and verbs, library, sub-agents,
compaction and MCP workers are unchanged. Only the front end differs.

| File             | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `protocol.ts`    | **The wire, pure**: `AcpServer` (initialize, authenticate, session/new, session/set_config_option + session/set_model, session/prompt, session/cancel) over a `Backend` interface; `project`, a transcript slice -> `session/update`s (root prose as `agent_message_chunk`, every tool call as `tool_call` + `tool_call_update`, a sub-agent's calls labelled with `_meta.loom`); the MCP-server and model-name mappings. No harness import, so `tests/acp_protocol_test.ts` drives it with a fake backend.                                                                                                                      |
| `backend.ts`     | **`LoomBackend`**: one `Session` per ACP session, opened lazily at the first prompt (so the model can be chosen first). The client's `mcpServers` are mounted before the root starts (ownerless: visible to every agent, no budget) and announced in the first prompt. A prompt is `Session.send`; it ends at the root's handoff, waiting out a PARKED handoff (live children) within the quiescence grace. Usage is what every agent billed in between (`usage.jsonl`). Cancel is loom's own interrupt. A refusal ends the prompt `refusal`; a provider error that outlived its retries is the prompt's JSON-RPC error (below). |
| `live.ts`        | **`LiveSession`, the Session WATCHED — shared with task mode**: `Session.open` plus live trace persistence, the MCP-call record, `loom-trajectory.json` and the projection into updates. `loom acp` sends the updates on the wire; task mode (`loom "<task>"`, `main.ts`) runs `Session.run()` under it with no transport, so the two differ only in transport and in how an ending is mapped.                                                                                                                                                                                                                                   |
| `atif.ts`        | **loom's own ATIF export**: the run folder -> `loom-trajectory.json` (ATIF-v1.7), every agent's steps with tool calls, observations, per-call metrics from `usage.jsonl`, sub-agents as `subagent_trajectories`. Ported from a Harbor-side adapter's `atif.py` without the static verb recovery and the MCP tap.                                                                                                                                                                                                                                                                                                                 |
| `mod.ts`         | **`acpCommand`**: flags, environment (`LOOM_ACP_PROVIDER`, `LOOM_ACP_MODELS`, `LOOM_ACP_TRACE_DIR`, `LOOM_ACP_SUBAGENTS`, `LOOM_ACP_QUIESCE_MS`), stdout reserved for the protocol, signals close every session so the trace survives a kill.                                                                                                                                                                                                                                                                                                                                                                                    |
| `library_env.ts` | **The library from the environment**: `LOOM_SYSTEM_LIBRARY` replaces the system root (a candidate library), `LOOM_EXTRA_LIBRARY` (`:`-separated) adds entry folders to it — a folder holding only another ecosystem's skill file gets that file as README.md — composed into a fresh directory, `LOOM_LIBRARY` names the user root.                                                                                                                                                                                                                                                                                              |

## Under a client's deadline

Harbor sends no `session/cancel` and no signal on its agent timeout (measured: the container is torn down). So:
`LOOM_ACP_TTL_SEC` (alias `LOOM_TASK_TTL`, flag `--task-ttl`) counts from process start and, when it runs out,
ends the turn (`_meta.loom.timedOut`) and closes the session; every agent's trace is saved as soon as its
transcript grows, and `loom-trajectory.json` is rewritten at once on a new call and every 2 s otherwise, so a
SIGKILL still leaves both; SIGTERM/SIGINT/SIGHUP and end of input close every session in full.

## Where `loom-trajectory.json` goes

One file per session, never shared. The first session opened writes `<LOOM_ACP_TRACE_DIR>/loom-trajectory.json`, the
path a single-session client (Harbor: one session per trial) finds without knowing the id. Every later session
writes `<LOOM_ACP_TRACE_DIR>/<sessionId>/loom-trajectory.json`, beside its conversation. Each prompt's
`_meta.loom.trajectory` names its session's file. The file is replaced atomically (a temp file beside it, then a
rename), so a kill mid-write leaves the previous version, never truncated JSON.

## MCP calls from repl code

`ToolBridge.onToolCall` (`../worker/bridge.ts`) reports every MCP tool call routed through the bridge. They are
streamed as `tool_call` / `tool_call_update` titled `workers.<server>.<tool>` with `_meta.loom.via = "mcp"` and
`parentToolCallId` = the repl call they ran inside, appended to `<run>/acp-mcp-calls.jsonl`, and listed in
`loom-trajectory.json` under that call's step (`extra.loom_parent_call_id`, `derived: "bridge"`).

## How a turn ends

Task mode maps the ending to an exit code (`RolloutResult.exitCode`, unchanged): completed 0, refused 3, a
provider error that outlived its retries or the TTL 1. `loom acp` maps the same endings onto ACP:

| Ending                                                           | `loom acp` answers                                                                                                                                                                            |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| the root handed off                                              | `stopReason: "end_turn"`                                                                                                                                                                      |
| the provider refused the content (`[loom] the provider refused`) | `stopReason: "refusal"`                                                                                                                                                                       |
| a provider error outlived its retries (`[loom] provider error:`) | a JSON-RPC ERROR on `session/prompt`, code `-32001`, message = the notice, `data: {_meta: {loom: {notices, outcome: "provider_error", runDir, ...}}, usage}` — ACP has no "error" stop reason |
| `session/cancel`                                                 | `stopReason: "cancelled"`                                                                                                                                                                     |
| `LOOM_ACP_TTL_SEC`                                               | `stopReason: "end_turn"` with `_meta.loom.timedOut`, and the session is closed                                                                                                                |

An ACP session is interactive, so a provider error does not end it: the error is the prompt's, and the next
prompt retries from the same transcript.

## Task mode's trajectory

`LOOM_TRAJECTORY=<path>` makes a task run write the same `loom-trajectory.json` `loom acp` writes (live, so a
kill leaves it). Unset, a task run's output and run folder are what they were.
