# `loom_harbor/` — loom as a Harbor agent

The adapter that lets [Harbor](https://github.com/harbor-framework/harbor) drive loom, so a task in
[`../tasks/`](../tasks/) is scored against the real harness instead of a hand-rolled runner.

```bash
harbor run --agent loom_harbor.agent:LoomAgent \
  -m bedrock/us.anthropic.claude-opus-4-5-20251101-v1:0 \
  --path tasks/system-time -o ~/hb-jobs
```

Run it from the repo root with `PYTHONPATH=$PWD`, so `loom_harbor.agent` imports.

## Files

| File                 | What it does                                                                                                                                                                                                                                                                        |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agent.py`           | **`LoomAgent(BaseInstalledAgent)`** — `install()` uploads `loom/` + `deno.json` + `deno.lock` and type-checks it in place; `run()` runs ONE `loom acp` session through `loom/acp/client.ts`, the instruction its one prompt, with a translated `mcpServers` config and a trace dir. |
| `claude_code_npm.py` | **`ClaudeCodeNpm(ClaudeCode)`** — the Claude Code BASELINE, not loom: Harbor's own adapter with an npm/Node 22 installer, because its Bun binary segfaults under x86 emulation. `harbor run -a loom_harbor.claude_code_npm:ClaudeCodeNpm`.                                          |

## Why this is the only Python in the repo

Harbor **imports** the agent class, so the entry point has to be Python. Nothing else here is —
`agent.py` is a translator, not a second harness, and the rule that keeps it that way is: **no
evaluation logic lives in this folder.** Harbor owns the task, the container and the verifier; loom
owns the agent loop. What the adapter actually translates:

| Harbor                              | loom                                                        |
| ----------------------------------- | ----------------------------------------------------------- |
| `-m bedrock/<id>` (LiteLLM-shaped)  | `--provider bedrock:<id>`                                   |
| `[[environment.mcp_servers]]`       | a `task-servers` skill in `<workdir>/.loom/library`         |
| the trial's working directory       | `cd <workdir>` before loom                                  |
| `/logs`, which the verifier can see | `mv <workdir>/.loom/sessions` there afterwards              |
| host `AWS_PROFILE`                  | static keys in the container's env                          |
| loom exit 1 (fault) / 2 (bad usage) | `NonZeroAgentExitCodeError`; the verifier still runs        |
| loom exit 3 (content refused)       | `ContentRefusedError` (a subclass), `loom_outcome: refused` |

The last three used to be loom flags (`--mcp`, `--workdir`, `--trace-dir`) and all three were passed
by Harbor and nobody else. A flag with one caller is a flag that caller can do without: `cd` and `mv`
are shell verbs every caller has, and a per-skill `mcp.json` is where loom looks anyway.

## Testing the adapter

**There was no runbook for this until 2026-09-14, and its absence is exactly why `_provider_spec`
shipped broken**: nothing but a real trial calls these methods, so nothing but a real trial could
catch them. Measured: 7 tasks x {oracle, nop} controls all correct, and the adapter itself `rc=0` on
all 7 with `system-time` solved 1.000.

```bash
docker build -f tasks/base/Dockerfile -t loom-task-base:1 -t loom-task-base:latest .

# controls first: a task that oracle cannot solve is a broken TASK, not a broken agent
harbor run --agent oracle --path tasks/system-time -o ~/hb-jobs   # must be 1.0
harbor run --agent nop    --path tasks/system-time -o ~/hb-jobs   # must be 0.0

# then the adapter. `scripted:` keeps it hermetic, so a failure is unambiguously ours
printf '[{"tool":"repl_run","args":{"code":"await Deno.mkdir(\'note\',{recursive:true}); await Deno.writeTextFile(\'note/system_time.txt\', new Date().toISOString()); return \'ok\'"}},{"final":"done"}]' > loom/_probe.json
PYTHONPATH=$PWD harbor run --agent loom_harbor.agent:LoomAgent \
  -m scripted:/installed-agent/loom/_probe.json --path tasks/system-time -o ~/hb-jobs
rm loom/_probe.json
```

Three traps, each of which cost a debugging round:

- **`PYTHONPATH=$PWD`.** Harbor is a `uv` tool in its own venv, so the repo is not on its path and
  `--agent loom_harbor.agent:LoomAgent` fails as `No module named 'loom_harbor'`.
- **The jobs dir must be somewhere the DOCKER DAEMON can see** — `~/hb-jobs`, not `/tmp/...`. Harbor
  bind-mounts the trial dirs into the task container and the daemon resolves those paths on its own
  filesystem: colima mounts `$HOME` into its VM but not `/tmp`, so a `/tmp` jobs dir silently mounts
  empty and every trial dies `RewardFileNotFoundError` with the verifier's `reward.txt` written
  nowhere anyone looks. The same trap makes Docker-in-Docker unusable unless the jobs dir is mounted
  at an IDENTICAL path in both containers.
- **The scripted file must live under `loom/`**, because `install()` uploads that tree — hence the
  `/installed-agent/loom/...` path. And it must be a spec loom already understands: `-m` values with
  a colon before any slash are passed through untouched (see `_provider_spec`).

**Harbor cannot run in an unprivileged container.** `--env` offers only container and cloud backends —
there is no `local`. Measured in an unprivileged k8s pod: no Docker socket, then podman failing in
sequence on `netavark: setns` (no NET_ADMIN), a read-only `/sys/fs/cgroup`, and
`crun: mount proc to proc`. A privileged dind sidecar or a real daemon is the requirement.

## Three things that bite

**Nothing is fetched at trial time.** Deno, pytest and faketime come from `loom-task-base`, and
`--cached-only --config --lock` makes loom's own `@std/*` imports resolve from the warmed
`DENO_DIR`. A trial that seeds the clock into the past cannot reach the network at all — TLS
certificates are "not valid yet" — so a fetch here fails in a way that looks like a broken agent.
This is also why a seeded task cannot currently be scored by a real model: the harness's own
provider call is the thing that breaks. `tasks/README.md` records the fix (seed only what the
harness spawns) under "Seeding the children only"; this file is one of the two that would change.

**`--no-repl-sh`, and not merely for tidiness.** A task's ground truth (a seeded mailbox under
`/state`) is out of reach _only_ because loom scopes the repl to the workdir. Give the agent
subprocesses and it can `cat /state/...`, and "the only way in is a tool call" stops being true.

**The network is denied by the ENVIRONMENT, not by a loom flag.** `--no-repl-net` was removed on
2026-09-22 — it was maintained for benchmarks alone, and it was a guardrail rather than a boundary
(the harness still fetched a `url` handed to `startWorker.mcp` on the repl's behalf, and with
`--no-repl-sh` lifted, `curl` reached any host). A task whose validity depends on the agent not
looking the answer up — SWE-bench, where the fix is a real upstream commit — must run in an
environment with no network, which is a property of the container and not of the argv here.
`--no-repl-sh` stays, because a container cannot deny subprocesses to the agent's repl while
still letting loom spawn its own.

**A profile is resolved on the host.** There is no `~/.aws` in the container, so `AWS_PROFILE` is
expanded to static keys via `aws configure export-credentials` rather than making every caller
remember to `eval` that first.

## Interpreting a failure

`loom` exits non-zero only on a **harness** fault — a provider error, a dead bridge, a wall-clock
timeout. A wrong answer exits 0 and is the verifier's business. The adapter records
`loom_return_code`, `loom_final_text` and (on failure) `loom_stderr` in the trial's metadata, so the
two cases are told apart without reading logs. Full traces land in `<trial>/agent/`.
