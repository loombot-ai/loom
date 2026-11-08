# `tasks/` — Harbor tasks

Evaluation tasks in [Harbor](https://github.com/harbor-framework/harbor)'s format, scaffolded by
`harbor init --task <org>/<name>`. Harbor owns the format, the container, and the verifier phase;
loom is an _agent_ it invokes.

| Task            | What it checks                                                                                                                                                                                                                      |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `system-time`   | Writes an ISO 8601 timestamp to `note/system_time.txt`. No MCP servers — the smallest end-to-end trial.                                                                                                                             |
| `email-summary` | Summarize unread mail, save a note, send it to yourself with the note attached. Uses the `email` MCP server with seeded state.                                                                                                      |
| `image-codes`   | Reads a code printed inside each of two PNGs. The answer is only in the pixels — no OCR, no PIL — so a returned `attach(path)` is the sole route, which makes it the one thing code cannot substitute for.                          |
| `skill-hop`     | The answer lives one hop down the workdir library: the root names a child, the child holds a lookup table that cannot be derived. Tests that a root gets read and followed at all.                                                  |
| `skill-nested`  | Two hops — root → `ops/` → `ops/rotation/`. The middle skill is an index with no answer in it, so this fails for an agent that reads one level and gives up.                                                                        |
| `skill-tool`    | A skill that ships CODE: `score.ts` beside its `README.md`, reachable only via `loadTools(name, path)` → `tools.batch.scoreCsv`. The weighting is deliberately not guessable from the data, so a plausible-looking sum scores zero. |
| `skill-pick`    | Three sibling skills whose NAMES are nearly identical (`retries-egress`/`-ingest`/`-internal`) and whose one-line descriptions are the only way to choose. Tests whether a curated index is enough.                                 |

## The `skill-*` tasks, and what they are actually measuring

Four tasks whose answer exists **nowhere in the image except a skill file**. So a correct answer is
evidence the agent found the tree and followed it — there is nothing to guess, derive, or recall.

They are deliberately binary. A partial-credit verifier would let an agent that never opened a skill
score for effort, and the question here has a yes/no answer.

**The reward says WHETHER it found the answer; the trace says HOW.** An agent may reach a skill by
reading the root the prompt names, or by grepping the workdir and stumbling on it — both are
discovery, and only the transcript distinguishes them.

**"Is naming the roots enough?" — answered on 2026-09-13, and the answer is no.** These four tasks
all scored 1.0 with roots-only, which turns out to be because their instructions _say_ the answer is
in a skill. On a task that does not say so (a GAIA question whose obstacle a system skill
described), the agent never opened the tree at all: zero reads across four trials and a local repro,
and it failed the task with the relevant skill unread in its own prompt. So these four measure "can
it follow a pointer", not "will it look". The prompt now **lists** every skill with its description
and path, and the root **tells** the agent to consult them — rationale alone was ignored 0/3,
rationale plus a directive worked 3/3.

`skill-pick` keeps its value under that design: three siblings whose names are nearly identical,
where only the description lines separate them — which is the case for putting descriptions in the
listing rather than names alone.

## Running one

```bash
harbor run --agent nop    --path tasks/system-time -o ~/hb-jobs   # negative control -> 0.0
harbor run --agent oracle --path tasks/system-time -o ~/hb-jobs   # gold solution    -> 1.0
harbor view ~/hb-jobs                                             # browse trajectories
```

## Local setup, and two gotchas that cost an hour

```bash
uv tool install harbor                  # harbor, hb, hr -> ~/.local/bin
brew install colima docker docker-compose
ln -sfn /opt/homebrew/opt/docker-compose/bin/docker-compose ~/.docker/cli-plugins/docker-compose
colima start --cpu 4 --memory 8 --disk 60
```

- **Homebrew's `docker` is the CLI only.** Without the Compose plugin symlinked above, Harbor fails
  with `unknown flag: --project-name` — it shells out to `docker compose`.
- **Colima mounts only `$HOME`.** Put the jobs dir under your home (`-o ~/hb-jobs`), never `/tmp`:
  Harbor bind-mounts the trial's `verifier/` dir into the container, and if the host path is
  invisible to the VM the reward file is written inside the VM and reported missing. The error
  (`RewardFileNotFoundError`) is accurate but points at the symptom, not the mount.

## Seeding the clock

A task **seeds** "now" for the whole environment — the agent, anything it spawns, any MCP server,
and the verifier all read the same clock:

```toml
[environment.env]
FAKETIME = "@2024-03-01 10:00:00"
```

That is the only line a task needs; `LD_PRELOAD` lives in the base image. Omit `FAKETIME` and you
get the real clock — verified: preloading libfaketime on its own is inert.

**Seeded, not pinned.** Time _flows_ on from the seed rather than freezing:

```
start      2024-03-01T10:00:00.006Z
after 1.5s 2024-03-01T10:00:01.513Z    elapsed 1507ms
```

That is what you want. A frozen clock breaks `setTimeout`, exec timeouts, and anything measuring
elapsed time — a task that waits would deadlock.

Verified to reach `date(1)`, Python **and** Deno's `Date.now()`, so this needs nothing from loom
itself. The variable keeps libfaketime's own name (`FAKETIME`) because that is the library's
interface, not our vocabulary — "seed" is ours, and it is what these docs and the tests say.

Its value is that a verifier can assert the **instant** rather than the shape. A shape check passes
on any timestamp, including one the model invented.

**Do not hard-code the seeded instant in the verifier.** `task.toml` is the single source of truth;
a copy in `test_outputs.py` goes stale the moment the task's clock changes. Instead assert two
separate claims, as `system-time` does:

- **the agent reported the environment's clock** — compare the written value to the verifier's own
  `now`, which the same `LD_PRELOAD` fakes, so no constant is needed;
- **the clock is seeded where the task asked** — parse `FAKETIME` from the verifier's env and
  compare it to `now`. This is the one that catches `LD_PRELOAD` silently failing to apply, in which
  case the first check would happily pass on real time.

They fail for unrelated reasons — the first is the agent's mistake, the second the environment's —
which is why they are separate tests.

Four limits, each of which has already bitten:

- **A seeded clock and a real model are currently exclusive.** `[environment.env]` is
  container-wide, so it also reaches the loom harness — the process that calls the provider — and a
  deep-past clock breaks that call twice: the endpoint's certificate is "not valid yet", and SigV4
  signs with `x-amz-date`, which AWS rejects outside a few minutes of skew. So a task that seeds the
  clock can be scored by `oracle` but not by an agent. **Prefer the real clock** for any task meant
  to exercise the agent, and reach for a seed only when "now" is genuinely part of the fixture — at
  which point [the recipe below](#seeding-the-children-only-designed-not-built) makes the two
  compatible.
- **Install at BUILD time, never at trial time.** With the clock seeded in the past,
  `apt-get
  update` rejects its own repo metadata (`Release file is not valid yet`) and nothing
  installs. The scaffold's `test.sh` fetches `curl` and `uv`, which fails silently into reward 0.
  That is why the base image exists. The same applies to TLS: a seeded past invalidates live
  certificates — the same root cause as the limit above.
- **File mtimes are not seeded** — `touch` writes the real kernel time. A task that compares file
  ages needs the timestamp _inside_ the file.
- **The agent can read `FAKETIME` too**, since `[environment.env]` is container-wide (verified). For
  "report the time" that is arguably legitimate, but a task wanting a genuine clock query should
  know the shortcut exists. It cannot be hidden: libfaketime re-reads the variable on every call.

## Seeding the children only (designed, not built)

**Nothing below exists yet.** `--child-env` is not a flag; do not write a task that expects it. This
is recorded so the next person who needs a seeded clock _and_ a real model does not re-derive it.

The problem is not the clock, it is that the harness has to leave the container: it makes the
provider call. So seed everything the harness **spawns** and leave the harness itself on real time.

Two facts already in place make this a flag rather than a refactor:

- **Every spawn site already inherits the harness's environment** — `repl/proc.ts` and `mcp.ts` both
  spawn with `{...Deno.env.toObject(), ...env}`, and `worker/code.ts` passes no `env` at all, so
  Deno inherits. There is no plumbing to add: the pipe exists.
- **`LD_PRELOAD` is read by the dynamic linker at `exec` time.** Setting it _after_ the harness has
  started cannot retroactively link libfaketime into the harness, but every child spawned afterwards
  gets it. "Seed my children, not myself" is therefore one variable, set late.

Verified in `loom-task-base:1` with `FAKETIME` set, `LD_PRELOAD` cleared for the parent, and the
parent doing `Deno.env.set("LD_PRELOAD", …)` before spawning:

```
harness before: 2026-09-05T21:47:01.582Z   ← real
child `date`   : 2024-03-01T10:00:00Z      ← seeded
child deno     : 2024-03-01T10:00:00.004Z  ← seeded
harness after : 2026-09-05T21:47:01.597Z   ← still real
```

What it would take, and this is the whole change:

| Where                  | What                                                                                           |
| ---------------------- | ---------------------------------------------------------------------------------------------- |
| `loom/main.ts`         | `--child-env KEY=VAL` (repeatable) → `Deno.env.set` for each, before `Session.open`            |
| `loom_harbor/agent.py` | run the harness with `LD_PRELOAD=""`, and pass `--child-env LD_PRELOAD=<libfaketime>` for kids |
| the task's `task.toml` | put `FAKETIME` back                                                                            |

`FAKETIME` can stay container-wide: it is inert without the preload, so the verifier keeps its seed
while the harness ignores it. And `--child-env` is **deployment config, not a verb** — it grants the
agent nothing, so the prompt surface does not change and the truthfulness rule in `AGENTS.md` does
not fire.

Three things that would still be true afterwards:

- **The agent can tell.** `Deno.env.get("LD_PRELOAD")` in the repl reveals the fake, exactly as
  `FAKETIME` already does.
- **Traces carry real timestamps while the agent's own content says 2024** — honest, but a trace
  that needs explaining.
- **Container-only.** `LD_PRELOAD` is Linux; macOS wants `DYLD_INSERT_LIBRARIES` and SIP blocks it.
  So `deno task test` could only prove `--child-env` _arrives_; that faking works is a Harbor
  trial's job.

Durations are safe either way, which is the part worth checking before building it: both clocks flow
at 1×, so a harness-side exec timeout and an elapsed-time measurement inside the repl still agree.
Only the absolute instant differs.

## The base image

Every task starts `FROM loom-task-base:1`, so a task's `environment/Dockerfile` is usually one line.
The base carries Deno (for loom), python3 + pytest + pytest-json-ctrf (for verifiers), faketime, and
`ENV LD_PRELOAD`.

It exists for two reasons and the second is not an optimisation: a per-trial `apt-get` costs ~30s
**and cannot work at all** once the clock is seeded into the past, because apt rejects its own
future-signed metadata. Build time is the only time the clock is real.

### Refreshing the base image

```bash
docker build -f tasks/base/Dockerfile -t loom-task-base:1 -t loom-task-base:latest .
harbor run --agent oracle --path tasks/system-time -o ~/hb-jobs   # must be 1.0
harbor run --agent nop    --path tasks/system-time -o ~/hb-jobs   # must be 0.0
```

**The context is the REPO ROOT, with `-f`** — not `tasks/base`. That folder holds only the
Dockerfile, while the Dockerfile `COPY`s `servers/`, `loom/` and `deno.json`, which live at the root.
This said `… tasks/base` until 2026-09-14 and could never have worked: it fails at
`COPY servers/ /opt/servers/` with `file not found in build context`. Found by running it.

Refresh when a task needs a dependency the base lacks, or to pick up a newer Deno. **Bump the tag**
(`:2`, and the `FROM` line in each task) when a change could alter results — a task pinned to `:1`
then keeps scoring what it scored before. `:latest` is a convenience for local work, never what a
task should reference.

The image is **local to your Docker daemon**. Harbor builds task images against it locally, so this
works on one machine; running elsewhere (CI, a remote sandbox, `--env e2b`) needs it pushed to a
registry and the `FROM` line pointed at that.

## State outside the workdir

A domain server's `--state` points at `/state/<domain>`, never into `/app`. The workdir belongs to
the agent; the mailbox is ground truth. loom's repl is sandboxed to the workdir, so the only way
to change a mailbox is to call a tool — an agent that could edit the JSON would be marking its own
homework.

The fixture is baked in by the task (`COPY state/ /state/`), the server persists on every write, and
the verifier reads the same file afterwards. No dump verb, so an agent that crashes still leaves
scoreable state.

That split is what makes `email-summary` checkable at all. The note in the workdir shows _a_
summary; only the mailbox shows whether the mail was ever opened (`read` flips a flag) and whether
the message was really sent, to whom, with what attached.

## Writing a task

`harbor init` scaffolds `instruction.md`, `environment/Dockerfile`,
`tests/{test.sh,test_outputs.py}`, `solution/solve.sh` and `task.toml`. The verifier's contract is a
reward in `/logs/verifier/reward.txt`; the scaffold's `test.sh` gets there via pytest + CTRF. Keep
assertions about **shape rather than value** where a value would be nondeterministic — `system-time`
checks that the file parses as ISO 8601, not that it equals a particular instant.

A gold solution may reach the environment directly — `email-summary`'s edits the mailbox JSON rather
than speaking MCP — because the verifier scores the **end state, not the route**, and a bash oracle
cannot practically speak JSON-RPC. What it must reproduce faithfully is every observable the
verifier checks.

Always run both controls on a new task: `nop` must score 0 and `oracle` must score 1. A task where
`nop` scores 1 is not testing anything, and one where `oracle` scores 0 is not solvable.
