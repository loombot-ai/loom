"""Loom as a Harbor agent.

    harbor run --agent loom_harbor.agent:LoomAgent -m bedrock/<model-id> --path tasks/email-summary

This folder is the only Python in the repo, and it has to be: Harbor *imports* the agent class. The
harness itself stays TypeScript (see AGENTS.md).

The whole job is translation. Harbor owns the task, the container and the verifier; loom owns the
agent loop. So `install` puts loom in the container and `run` gives it the shape its CLI expects:
the instruction, the workdir as the working DIRECTORY, and the task's declared MCP servers written
where a skill declares one. Then it moves the traces where the verifier can read them.

**Three flags this used to pass are gone from loom, and each is now this wrapper's job** — which is
the right split: every one of them existed for Harbor alone, and a CLI knob nothing else uses is a
knob whose only caller can do the work itself. `--workdir` became `cd`, which every caller has;
`--trace-dir` became a `mv` after the run; `--mcp` became a task-servers skill under the workdir (carrying the `startWorker.mcp` CALL),
the one place loom now looks.
"""

from __future__ import annotations

import json
import os
import shlex
import subprocess
import tempfile
from pathlib import Path
from typing import Any, ClassVar

from harbor.agents.installed.base import BaseInstalledAgent, NonZeroAgentExitCodeError
from harbor.environments.base import BaseEnvironment
from harbor.models.agent.context import AgentContext

# Where loom's source lands in the container. Deno itself comes from the task's base image
# (loom-task-base), so nothing is fetched at trial time — the seeded clock invalidates TLS, so
# trial-time downloads fail the same way apt does.
LOOM_DIR = "/installed-agent/loom"
# loom uses bare `@std/*` specifiers, so it needs the import map — and Deno discovers a config
# from the CWD upwards, never from the entry file, so every invocation names it explicitly.
LOOM_CONFIG = "/installed-agent/deno.json"
# The lockfile is what makes resolution OFFLINE. Without it Deno re-resolves `^1` against jsr.io
# on every run, and that fetch fails inside a trial: the seeded clock invalidates TLS.
LOOM_LOCK = "/installed-agent/deno.lock"
REPO_ROOT = Path(__file__).resolve().parent.parent


def _lock_argv(supported: bool) -> list[str]:
    """`--lock` when the container's Deno can read ours, `--no-lock` when it cannot.

    OMITTING the flag is not an option, and that is the trap: Deno DISCOVERS `deno.lock` beside the
    config it was given, so a v5 lockfile fails an old Deno whether or not `--lock` is passed. Only
    `--no-lock` opts out. (An earlier probe of mine "proved" omission worked — it had mounted the
    config without the lockfile, so there was nothing to discover. A control that cannot see the
    thing it is testing always passes.)

    Losing the lock costs hermeticity, not correctness: resolution falls back to the version ranges in
    `deno.json`. The cache is warmed at setup either way, so the trial itself still makes no network
    call.
    """
    return ["--lock", LOOM_LOCK] if supported else ["--no-lock"]

# The agent's workdir. Harbor's environments use /app as the working directory, and a task's
# fixtures that are NOT the agent's (a seeded mailbox) live outside it.
WORKDIR = "/app"

# Only ever passed to `deno check --lock` to see whether the lockfile FORMAT is understood. It does
# not exist, and must not: the lockfile is read first, so a missing entry cannot mask the answer.
LOCK_PROBE_ENTRY = "/installed-agent/.lock-probe.ts"

# Traces go under /logs, which the verifier phase can read and `[verifier] collect` can keep. loom
# writes them under the workdir and has no flag to redirect them, so `run` MOVES them here — which
# also leaves the workdir clean, and that matters for SWE-bench, where a stray `.loom/sessions/`
# would show up in the diff being scored.
TRACE_DIR = "/logs/agent"

# The task's servers, declared the way loom now reads them: beside a skill, inside the workdir.
# There is no `--mcp` flag any more, and no config file at all — a server lives with the skill that needs
# it. So Harbor's declarations become a one-skill tree whose whole content is "these exist".
# THE FOLDER THE TASK'S SERVERS ARE WRITTEN INTO: a directory name, not an entry-file name, so the rename
# of 2026-11-08 (card t20261108-193153-57a1) does not touch it — the file written inside it is README.md.
TASK_SKILL = ".loom/library/task-servers"


# Installing Deno without `unzip`, for a benchmark image that has neither.
#
# `deno.land/install.sh` shells out to unzip, which SWE-bench's images do not have; apt-getting it
# would be a network round trip and a package manager in the setup path for something the image's
# own Python can do in one line. The arch is read from the container, not assumed: these images are
# x86_64, but a native arm64 benchmark image would otherwise silently get the wrong binary.
_DENO_INSTALL_SH = r"""
set -e
case "$(uname -m)" in
  x86_64) t=x86_64-unknown-linux-gnu ;;
  aarch64|arm64) t=aarch64-unknown-linux-gnu ;;
  *) echo "unsupported arch $(uname -m)" >&2; exit 1 ;;
esac
curl -fsSL -o /tmp/deno.zip "https://github.com/denoland/deno/releases/latest/download/deno-$t.zip"
python3 -c 'import zipfile, os, stat; z = zipfile.ZipFile("/tmp/deno.zip"); z.extract("deno", "/usr/local/bin"); p = "/usr/local/bin/deno"; os.chmod(p, os.stat(p).st_mode | stat.S_IEXEC | stat.S_IXGRP | stat.S_IXOTH)'
/usr/local/bin/deno --version
"""


# Credentials the provider needs. A container has no ~/.aws, so these must arrive as env.
_PASSTHROUGH = (
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "AWS_SESSION_TOKEN",
    "AWS_REGION",
    "AWS_DEFAULT_REGION",
    # The KEY only. An OpenAI-compatible ENDPOINT travels in the provider spec (`openai:MODEL@URL`),
    # so there is no variable to pass through — a secret stays out of argv, a URL need not.
    # IT IS READ BY THIS WRAPPER, NOT BY LOOM: the value seeds the container's ~/.loom/pii.json through
    # the stdin of `loom pii add OPENAI_API_KEY -` (see `run`) — loom reads no provider key from the
    # environment.
    "LOOM_OPENAI_API_KEY",
)


def _as_bool(value: Any) -> bool:
    """Harbor passes `--agent-kwarg k=v` through as a STRING, so `allow_sh=false` is truthy."""
    if isinstance(value, str):
        return value.strip().lower() in ("1", "true", "yes", "on")
    return bool(value)


def _provider_env() -> dict[str, str]:
    """Host credentials, resolved.

    `AWS_PROFILE` is useless inside a container — there is no `~/.aws` to read it from — so a
    profile is resolved to static keys here rather than making the caller remember
    `eval $(aws configure export-credentials --format env)` before every run. Forgetting that
    surfaces as a provider error deep in a trial, which is a poor way to learn it.
    """
    env = {k: os.environ[k] for k in _PASSTHROUGH if os.environ.get(k)}
    if env.get("AWS_ACCESS_KEY_ID") or not os.environ.get("AWS_PROFILE"):
        return env
    try:
        out = subprocess.run(
            ["aws", "configure", "export-credentials", "--format", "env-no-export"],
            capture_output=True,
            text=True,
            timeout=30,
            check=True,
        ).stdout
    except (OSError, subprocess.SubprocessError):
        return env  # let loom report the missing credentials itself, with its own message
    for line in out.splitlines():
        key, _, value = line.partition("=")
        if key.strip() in _PASSTHROUGH:
            env[key.strip()] = value.strip()
    return env


#: loom's exit code for a content refusal (`RolloutResult.outcome` `refused`, docs/runner.md §Exit code).
REFUSED_RC = 3


class ContentRefusedError(NonZeroAgentExitCodeError):
    """The provider refused the trial's content — its own exception TYPE, so a job summary counts it as a
    refusal rather than as a harness fault or a 0-scored answer, and so a retry policy can exclude it by
    name (`exclude_exceptions`): the same content is refused again (12/12 trials of one eval, measured).
    A subclass of Harbor's own, so the trial loop records it exactly as it records any agent exit."""


def _exit_fault(rc: int | None) -> str | None:
    """What loom's exit code says about the TRIAL — None when the verifier's score is the whole story.

    The codes are `loom/acp/client.ts` `exitCodeOf`'s, the same CLI task mode used to give: **0** the
    prompt ended its turn, whatever the answer — a wrong answer is the verifier's business; **1** a
    harness fault — a provider error that outlived its retries, no answer, a `loom acp` that did not exit
    0; **2** bad usage of the client itself, which from this adapter means the ADAPTER built a wrong
    command line; **3** the provider REFUSED the content (a safety filter —
    `ContentRefusal` in loom/providers/rejection.ts), which is neither an answer nor a fault and is
    raised as its own class, `ContentRefusedError`. Anything else (137, 143) is the process being killed.
    """
    if rc in (0, None):
        return None
    if rc == REFUSED_RC:
        return "loom exited 3: the provider refused this content (a safety filter), not an answer"
    if rc == 1:
        return "loom exited 1: a harness fault (provider error or crashed loop), not an answer"
    if rc == 2:
        return "loom exited 2: bad usage — the adapter passed loom a command line it refuses"
    return f"loom exited {rc}: killed or crashed outside loom's own exit codes"


def _outcome(rc: int | None) -> str:
    """loom's exit code as the run's outcome category — the names `meta.json` `outcome` uses."""
    if rc in (0, None):
        return "completed"
    if rc == REFUSED_RC:
        return "refused"
    return "failed"


class LoomAgent(BaseInstalledAgent):
    """Runs the `loom` CLI as a Harbor installed agent."""

    # No apt packages: everything is baked into loom-task-base at image-build time. A benchmark
    # image without Deno gets it in `install` instead — see `_provide_deno`.
    SYSTEM_DEPENDENCIES: ClassVar[tuple[str, ...]] = ()

    #: Resolved during `install`: "deno" when the image ships it, an absolute path when we did.
    _deno: str = "deno"
    #: Whether `@std/*` resolves from a warmed cache, so the run can be `--cached-only`.
    _cached: bool = True
    #: Set by `_probe_flags` from the CONTAINER's Deno, which is often older than the dev box's.
    _supports_cached_only: bool = True
    _supports_lock: bool = True

    def __init__(
        self,
        *args: Any,
        workdir: str | None = None,
        allow_sh: bool = False,
        **kwargs: Any,
    ) -> None:
        """Two kwargs, because a benchmark's shape is not loom's to assume.

        `workdir`: loom's own tasks use `/app`, Harbor's convention. SWE-bench checks each repo out
        at `/testbed` — its `test.sh` starts with `cd /testbed` — so a trial pointed at `/app` would
        hand the agent an empty directory and score zero for reasons that are not about the agent.

        `allow_sh`: **off** by default, and that default is load-bearing for loom's own tasks, where
        a task's ground truth (a seeded mailbox under `/state`) is unreachable only because the repl
        is scoped to the workdir — with a subprocess the agent could `cat` it and "the only way in
        is a tool call" would stop being true. SWE-bench is the opposite case: the work IS running
        the test suite, so a trial without it cannot succeed. Hence a per-job choice.

        There was a third, `allow_net`, until loom removed `--no-repl-net` on 2026-09-22. The
        concern it served is real and unchanged — the fix for a SWE-bench instance is a real upstream
        commit, so an agent that can reach the network can look it up instead of solving anything —
        but the flag was never the thing that enforced it: the harness still fetched a `url` handed
        to `tools.mount.mcp` (now `startWorker.mcp`) on the repl's behalf, and with `allow_sh` on,
        `curl` reached any host.
        **A benchmark that may not reach the network denies it on the ENVIRONMENT**, where the
        denial is airtight and covers the whole container rather than one `fetch`.

            --agent-kwarg workdir=/testbed --agent-kwarg allow_sh=true
        """
        super().__init__(*args, **kwargs)
        self._workdir = workdir or WORKDIR
        self._allow_sh = _as_bool(allow_sh)

    @staticmethod
    def name() -> str:
        return "loom"

    async def install(self, environment: BaseEnvironment) -> None:
        """Upload the harness, and provide Deno if the image does not already have it."""
        await environment.upload_dir(REPO_ROOT / "loom", LOOM_DIR)
        await environment.upload_file(REPO_ROOT / "deno.json", LOOM_CONFIG)
        await environment.upload_file(REPO_ROOT / "deno.lock", LOOM_LOCK)
        # No skill-tree copy. This used to `cp -r` the uploaded tree to $HOME/.loom/library, mirroring
        # what `deno task install` did on a dev machine. loom now READS the system tree where it lies,
        # so uploading `loom/` above IS the whole installation — `run()` passes `--library` and the
        # harness grants itself read access to that path. One less step, and one less way for the trial
        # to score a tree other than the one uploaded.
        self._cached = await self._provide_deno(environment)
        # Fail here rather than mid-trial: a missing entrypoint or a Deno that cannot parse it
        # would otherwise look like an agent that produced nothing.
        check = await environment.exec(
            command=shlex.join(
                [
                    self._deno,
                    "check",
                    *(
                        ["--cached-only"]
                        if self._cached and self._supports_cached_only
                        else []
                    ),
                    "--config",
                    LOOM_CONFIG,
                    *(_lock_argv(self._supports_lock)),
                    f"{LOOM_DIR}/main.ts",
                ]
            ),
        )
        # A SMOKE TEST is the gate that actually matters, and it must come before the verdict below:
        # `deno run` does not type-check, so "loom starts and parses its own argv" is the real
        # precondition for a trial, and a type error in a file the run never imports is not.
        smoke = await environment.exec(
            command=shlex.join(
                [self._deno, "run", "-A", *_lock_argv(self._supports_lock),
                 "--config", LOOM_CONFIG, f"{LOOM_DIR}/main.ts", "--help"],
            ),
        )
        if check.return_code != 0 and smoke.return_code == 0:
            # Type-checking failed but loom RUNS. On `denoland/deno:2.1.4` — which the gym samples pin
            # deliberately, because they measure elapsed time — this is not loom's bug and no version of
            # loom can fix it: the resolver asks for `dist/esm/client/index.js.d.ts` inside the MCP SDK,
            # while the package ships `index.d.ts` (measured: 172 .d.ts files present, that name absent).
            # Later Deno resolves it correctly. Failing setup here would make every sample on a pinned
            # older image unrunnable to protect against a class of error `--help` already rules out.
            first = (((check.stdout or "") + (check.stderr or "")).strip().splitlines() or [""])[0]
            print(
                "[loom_harbor] deno check failed but loom runs, so setup continues. "
                "Usually an old Deno in the task image; see _probe_flags. "
                f"First line of the failure: {first}"
            )
        elif check.return_code != 0:
            # BOTH streams, and never bare `stderr`: Harbor's docker exec returned `stderr=None` here
            # and the message read "failed to type-check in the environment:\nNone" — a failure that
            # named nothing, on the one path whose entire job is to fail loudly at setup instead of
            # looking like an agent that produced nothing. Reproducing it by hand took a container
            # build; `_provide_deno` below already merges the two for exactly this reason.
            detail = ((check.stdout or "") + (check.stderr or "")).strip() or (
                f"no output; exit code {check.return_code}"
            )
            raise RuntimeError(f"loom failed to type-check in the environment:\n{detail}")

    async def _probe_flags(self, environment: BaseEnvironment) -> None:
        """Ask the container's Deno what it supports, rather than assuming the dev box's version.

        Both of these were hardcoded and both broke on `denoland/deno:2.1.4`, which the gym samples
        pin ON PURPOSE — they measure elapsed time, so a drifting image changes the numbers their
        thresholds were calibrated against. The adapter was written against a 2.9.6 host and a
        `loom-task-base` built `FROM denoland/deno:latest`, so neither mismatch could show up here:

        - `deno check --cached-only` is 2.9-era. Measured absent in 2.1.4 AND in 2.5.2, and an
          unknown flag is a hard `error: unexpected argument`, not a warning.
        - `deno.lock` is version 5, which 2.1.4 refuses outright: "Unsupported lockfile version '5'".

        Probing beats pinning a minimum version: the adapter's whole point is to run against images it
        does not own, and SWE-bench's are older still.
        """
        probe = await environment.exec(command=f"{self._deno} check --help")
        text = (probe.stdout or "") + (probe.stderr or "")
        self._supports_cached_only = "--cached-only" in text
        # The lockfile is parsed BEFORE the entry file is resolved, so this answers the question even
        # though the path does not exist — and it costs no type-checking of loom to ask. Naming a real
        # file here would tie the probe to whatever that file happens to be called.
        lock = await environment.exec(
            command=shlex.join(
                [self._deno, "check", "--lock", LOOM_LOCK, LOCK_PROBE_ENTRY],
            ),
        )
        lock_out = (lock.stdout or "") + (lock.stderr or "")
        self._supports_lock = "Unsupported lockfile version" not in lock_out

    async def _provide_deno(self, environment: BaseEnvironment) -> bool:
        """True when `@std/*` resolves from a warmed cache, so the run can be `--cached-only`.

        Two kinds of image reach this. `loom-task-base` has Deno and a warmed `DENO_DIR`, and there
        `--cached-only` is not a nicety: a task that seeds the clock into the past cannot fetch at
        all, because TLS certificates are "not valid yet". A benchmark image (SWE-bench's
        `swebench/sweb.eval.*`, which is conda and python and nothing else) has neither, so Deno is
        installed here and the imports are warmed once during setup rather than inside the trial.

        Doing it in `install` and not `run` is the point: setup has its own timeout, so a slow
        download does not eat the agent's clock, and a network failure fails the trial loudly at
        setup instead of looking like an agent that sat there doing nothing.
        """
        present = await environment.exec(command="deno --version")
        if present.return_code == 0:
            self._deno = "deno"
            # BEFORE anything that passes a flag or reads the lockfile: the caller's type-check uses
            # these, and the warm step below does too. Probing after Deno is known to exist is the only
            # order that works for both kinds of image — one that ships it, one where we install it.
            await self._probe_flags(environment)
            # WARM HERE TOO. This used to `return True` — asserting a warm cache on the strength of
            # Deno being present, which is true for `loom-task-base` (built with a warmed DENO_DIR) and
            # false for any other image that happens to ship Deno. The gym samples are exactly that:
            # `FROM denoland/deno:2.1.4` with only the fixture's own files cached, so the very next
            # `deno check` died on a half-populated npm dir ("Unable to load .../sdk/1.30.0/...d.ts")
            # and the trial never reached loom at all. Warming is idempotent and costs seconds on an
            # image that is already warm.
            warm = await environment.exec(
                command=shlex.join(
                    [self._deno, "cache", "--config", LOOM_CONFIG,
                     *_lock_argv(self._supports_lock), f"{LOOM_DIR}/main.ts"],
                ),
            )
            return warm.return_code == 0
        # No Deno. Fetch the release archive directly rather than running `install.sh`, which needs
        # `unzip` — absent from SWE-bench's images (measured), and installing it would mean an apt
        # round trip for a file Python can already open. Python IS present: these images are conda.
        install = await environment.exec(command=f'sh -lc {shlex.quote(_DENO_INSTALL_SH)}')
        if install.return_code != 0:
            # Say what FAILED, not what we guessed. This used to assert "needs network access at
            # setup" for every non-zero exit, and the first real failure it met was
            # `Segmentation fault (core dumped)` — which sent the reader to check DNS and proxies for
            # an hour while the actual cause was elsewhere. The script has three distinguishable
            # steps and the output says which one died, so pass that through rather than a theory.
            out = (install.stdout or "") + (install.stderr or "")
            if "Segmentation fault" in out:
                why = (
                    "the deno binary segfaulted — a truncated download, or an x86_64 image whose "
                    "emulation cannot run it. Re-pull the image and retry before suspecting the host"
                )
            elif "curl" in out and "not found" in out:
                why = "the image has no `curl`, so the archive could not be fetched"
            elif "unsupported arch" in out:
                why = "the image reports an architecture with no deno release"
            else:
                why = (
                    "most likely no network at setup — but read the output below rather than "
                    "trusting that guess"
                )
            raise RuntimeError(
                f"no deno in the image and installing it failed: {why}.\n"
                f"exit={install.return_code}\nstdout: {install.stdout}\nstderr: {install.stderr}"
            )
        self._deno = "/usr/local/bin/deno"
        # Now that Deno exists, ask it what it takes — the warm step below reads the answer.
        await self._probe_flags(environment)
        # Warm the cache now, so the trial itself makes no jsr.io round trip. Failure here is not
        # fatal: the run can still resolve on demand, it is only slower and less hermetic.
        warm = await environment.exec(
            command=shlex.join(
                [self._deno, "cache", "--config", LOOM_CONFIG,
                 *(_lock_argv(self._supports_lock)),
                 f"{LOOM_DIR}/main.ts"]
            ),
        )
        return warm.return_code == 0

    async def run(
        self,
        instruction: str,
        environment: BaseEnvironment,
        context: AgentContext,
    ) -> None:
        # THE ONE PREFIX BOTH COMMANDS SHARE: the wrapper runs loom twice — once to register the model's
        # key in `~/.loom/pii.json`, once for the trial — so the interpreter, the flags and the config
        # cannot drift apart between them.
        loom = [
            self._deno,
            "run",
            "-A",
            # Offline and pinned where the cache was warmed; see `_provide_deno`. Both flags are
            # conditional on what the CONTAINER's Deno accepts — see `_probe_flags`.
            *(["--cached-only"] if self._cached and self._supports_cached_only else []),
            "--config",
            LOOM_CONFIG,
            *(_lock_argv(self._supports_lock)),
            f"{LOOM_DIR}/main.ts",
        ]
        # THE TRIAL IS ONE `loom acp` SESSION, its instruction the one prompt: loom's own one-prompt client
        # (`loom/acp/client.ts`, uploaded with the tree) spawns `<loom> acp`, prints the reply and exits with
        # the codes `_exit_fault` reads.
        client = [*loom[:-1], f"{LOOM_DIR}/acp/client.ts"]
        argv = [
            *client,
            *loom,
            "acp",
            # No `--workdir`: loom works where it was STARTED, so the wrapper `cd`s. See below.
            # The tree `install` uploaded, read in place. Passing it explicitly rather than relying on
            # the default keeps the trial honest: the prompt names, and the sandbox grants, the very
            # directory that was uploaded — not a copy that could have gone stale.
            "--library",
            f"{LOOM_DIR}/library",
            "--provider",
            self._provider_spec(),
            # Defaults OFF — see `__init__` for why, and for where a network denial belongs now that
            # loom has no flag for it.
            *([] if self._allow_sh else ["--no-repl-sh"]),
            "--",
            instruction,
            # NO `--no-global-update` ANY MORE (2026-10-05): the flag retired with the decision that
            # "隔离" is `--library`'s job. The `--library` above is LOAD-BEARING for exactly the reason
            # that flag existed: it names the USER library, which REPLACES ~/.loom/library rather than
            # being read beside it, so the operator's library is not read and cannot be written. That
            # holds on a `--mode local` run sharing the operator's HOME, which is the case the old
            # grant/deny switch was for; the container case never needed either.
        ]

        await self._declare_mcp_servers(environment)

        # A SHELL line, not just argv, because two of the three things loom stopped doing are one
        # shell verb each. `cd` is how the workdir is chosen now, and the trailing `mv` is how the
        # traces reach the verifier. `rc` is captured and re-raised so Harbor still sees loom's own
        # exit code and not the mv's — the return code is what tells a harness fault from a trial.
        sessions = f"{self._workdir}/.loom/sessions"
        # **THE KEY IS REGISTERED IN THE PII LIST, NOT EXPORTED** — loom reads a
        # provider key from ~/.loom/pii.json and IGNORES one exported in the environment. The value travels as
        # the env var of THIS command only and reaches `loom pii add ... -` through stdin, so it is never
        # on an argv a same-user `ps` would read.
        seed = (
            'if [ -n "$LOOM_OPENAI_API_KEY" ]; then '
            'printf %s "$LOOM_OPENAI_API_KEY" | '
            f"{shlex.join([*loom, 'pii', 'add', 'OPENAI_API_KEY', '-'])} >/dev/null 2>&1; fi; "
        )
        line = (
            f"cd {shlex.quote(self._workdir)} && {seed}{shlex.join(argv)}; rc=$?; "
            f"mkdir -p {shlex.quote(TRACE_DIR)}; "
            # Moved rather than copied, so the workdir is left as the agent left it. Errors are
            # dropped: a run that died before writing anything is not a reason to fail the trial.
            f"mv {shlex.quote(sessions)}/* {shlex.quote(TRACE_DIR)}/ 2>/dev/null; "
            f"rmdir {shlex.quote(sessions)} 2>/dev/null; exit $rc"
        )
        result = await environment.exec(command=f"sh -c {shlex.quote(line)}", env=_provider_env())

        # Populate the context even on failure: a timeout or a crash is still a trial, and this
        # is the only evidence of what happened. `metadata` starts as None, so assign a dict
        # rather than indexing into it.
        meta = dict(context.metadata or {})
        meta["loom_return_code"] = result.return_code
        # The CATEGORY, beside the raw code: what a results table groups by (`meta.json` `outcome`).
        meta["loom_outcome"] = _outcome(result.return_code)
        meta["loom_final_text"] = (result.stdout or "").strip()[-2000:]
        if result.return_code != 0:
            meta["loom_stderr"] = (result.stderr or "")[-2000:]
        context.metadata = meta
        fault = _exit_fault(result.return_code)
        if fault:
            # RAISED, not just recorded. Harbor runs the verifier either way (single_step.py catches
            # this and records it), so the score is kept — but the trial now carries exception_info, so
            # a provider error reads as a harness fault in the job summary instead of as an agent that
            # scored 0. Recording it only in metadata is what this did before: invisible in every table.
            tail = ((result.stderr or "") + (result.stdout or "")).strip()[-1000:]
            if result.return_code == REFUSED_RC:
                raise ContentRefusedError(f"{fault}\n{tail}")
            raise NonZeroAgentExitCodeError(f"{fault}\n{tail}")

    def _provider_spec(self) -> str:
        """Harbor model names are LiteLLM-shaped (`bedrock/<id>`); loom's are `bedrock:<id>`.

        **A spec that is ALREADY loom-shaped is passed through untouched**, and telling the two apart
        is the whole subtlety: loom's own separator is a COLON and it comes before any slash, so
        `scripted:/path.json` and `openai:m@http://host/v1` are already right while `bedrock/<id>`
        needs translating. Splitting unconditionally on the first `/` corrupted the loom-shaped ones —
        measured in a real trial, where `scripted:/installed-agent/loom/probe.json` reached the CLI as
        `scripted::installed-agent/loom/probe.json` and loom failed with
        `No such file or directory: readfile ':installed-agent/...'`. The old docstring claimed this
        case worked, which is what kept the bug invisible: nothing exercised it until Harbor ran.
        """
        model = (self.model_name or "").strip()
        if not model:
            raise ValueError("loom needs a model: pass -m, e.g. -m bedrock/us.anthropic...")
        if ":" in model.split("/", 1)[0]:
            return model  # loom-shaped already: the colon precedes any slash
        if "/" in model:
            vendor, rest = model.split("/", 1)
            return f"{vendor}:{rest}"
        return model

    async def _declare_mcp_servers(self, environment: BaseEnvironment) -> None:
        """Write the task's servers into the workdir as an entry, which is where loom reads them.

        Nothing is started by writing this, and nothing is DECLARED either: loom deleted
        `<entry>/mcp.json` discovery on 2026-09-17, so a config file in the workdir does nothing at
        all. The server exists for the run exactly when the agent names its command, which means the
        ENTRY TEXT is now the only channel — it has to carry the full `startWorker.mcp(name, command,
        args)` call, not a name to look up. An entry the agent never reads is a capability it never
        gets, and that was true before; now the command is in there too, so the text is load-bearing
        rather than merely helpful.

        `mcp.json` is still written beside it, for a human debugging what the task declared. It is
        inert: loom does not read it.
        """
        config = self._mcp_config()
        if config is None:
            return
        servers = config["mcpServers"]
        names = sorted(servers)

        def start_call(n: str) -> str:
            spec = servers[n]
            if "url" in spec:
                return f"await startWorker.mcp({json.dumps(n)}, {json.dumps(spec['url'])});\n"
            args = spec.get("args") or []
            # The args list is passed as JSON, which is valid JS for a string array.
            tail = f", {json.dumps(args)}" if args else ""
            return f'await startWorker.mcp({json.dumps(n)}, {json.dumps(spec["command"])}{tail});\n'

        skill = (
            "---\n"
            "name: task-servers\n"
            "description: The MCP servers this task provides. Read before deciding how to act — "
            "these are the tools the task expects you to use.\n"
            "---\n\n"
            "# This task's MCP servers\n\n"
            "NOT started. Start the one you need — the command is the whole declaration, so copy "
            "the line:\n\n"
            "```js\n"
            + "".join(start_call(n) for n in names)
            + "```\n\n"
            "A started server's tools are `workers.<name>.<tool>({...})`, `help(workers.<name>)` "
            "lists them, and `stopWorker(name)` stops one. Servers here: "
            + ", ".join(f"`{n}`" for n in names)
            + ".\n"
        )
        # No write_file on BaseEnvironment — upload_file from a host temp file is the API.
        for name, body in (("mcp.json", json.dumps(config, indent=2)), ("README.md", skill)):
            with tempfile.NamedTemporaryFile("w", suffix=name, delete=False) as fh:
                fh.write(body)
                local = fh.name
            try:
                await environment.upload_file(local, f"{self._workdir}/{TASK_SKILL}/{name}")
            finally:
                Path(local).unlink(missing_ok=True)

    def _mcp_config(self) -> dict[str, Any] | None:
        """The task's `[[environment.mcp_servers]]` in loom's `mcpServers` shape.

        Harbor declares which servers a task has and leaves registering them to the agent, so
        this is the translation step. A stdio server becomes its command and args; a
        streamable-http one becomes its `url`, which `startWorker.mcp` connects to. SSE is
        refused: loom's client does not speak it.
        """
        servers = {}
        for server in self.mcp_servers or []:
            transport = getattr(server, "transport", "stdio")
            if transport == "streamable-http":
                servers[server.name] = {"url": server.url}
                continue
            if transport != "stdio":
                raise ValueError(
                    f"mcp server {server.name!r} uses {transport!r}; loom speaks stdio and "
                    "streamable-http"
                )
            if getattr(server, "env", None):
                raise ValueError(
                    f"mcp server {server.name!r} sets env; startWorker.mcp takes no environment, "
                    "so loom cannot pass it on"
                )
            servers[server.name] = {
                "command": server.command,
                "args": list(server.args or []),
            }
        return {"mcpServers": servers} if servers else None


def _self_check() -> None:
    """`python3 loom_harbor/agent.py` — the spec translation, which a real trial caught wrong.

    Not a test suite: this folder is a translator and the repo runs `deno test`. But the translation
    is a branch with a measured failure behind it, so it leaves one runnable assertion rather than
    none.
    """
    cases = {
        # LiteLLM-shaped: translate.
        "bedrock/us.anthropic.claude-haiku-4-5-20251001-v1:0":
            "bedrock:us.anthropic.claude-haiku-4-5-20251001-v1:0",
        "openai/qwen38@http://localhost:8000/v1": "openai:qwen38@http://localhost:8000/v1",
        # Already loom-shaped: pass through. Both of these were corrupted before.
        "scripted:/installed-agent/loom/probe.json": "scripted:/installed-agent/loom/probe.json",
        "openai:qwen38@http://localhost:8000/v1": "openai:qwen38@http://localhost:8000/v1",
    }
    for given, want in cases.items():
        agent = LoomAgent.__new__(LoomAgent)
        agent.model_name = given
        got = LoomAgent._provider_spec(agent)
        assert got == want, f"{given!r} -> {got!r}, wanted {want!r}"
    print(f"_provider_spec: {len(cases)} cases OK")
    # The exit-code reading. 0 is the only code that leaves the trial clean; 1 and 2 are distinct.
    assert _exit_fault(0) is None
    assert _exit_fault(1) and "harness fault" in _exit_fault(1)
    assert _exit_fault(2) and "bad usage" in _exit_fault(2)
    assert _exit_fault(137) and "137" in _exit_fault(137)
    print("_exit_fault: 4 cases OK")
    # The task-servers entry: a stdio server is started from its command, a remote one by its url.
    import asyncio
    from types import SimpleNamespace as NS

    uploaded = {}

    class Env:
        async def upload_file(self, source_path, target_path):
            uploaded[target_path] = Path(source_path).read_text()

    agent = LoomAgent.__new__(LoomAgent)
    agent._workdir = "/w"
    agent.mcp_servers = [
        NS(name="local", transport="stdio", command="deno", args=["run", "s.ts"]),
        NS(name="remote", transport="streamable-http", url="https://host/mcp"),
    ]
    asyncio.run(agent._declare_mcp_servers(Env()))
    entry = uploaded[f"/w/{TASK_SKILL}/README.md"]
    assert 'startWorker.mcp("remote", "https://host/mcp");' in entry, entry
    assert '"deno", ["run", "s.ts"]);' in entry, entry
    agent.mcp_servers = [NS(name="old", transport="sse", url="https://host/sse")]
    try:
        agent._mcp_config()
        raise AssertionError("an sse server was accepted")
    except ValueError:
        pass
    print("_declare_mcp_servers: 3 cases OK")


if __name__ == "__main__":
    _self_check()
