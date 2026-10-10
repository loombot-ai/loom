"""
Claude Code, installed via npm on Node 22, so it can run under x86 emulation.

**Two things block harbor's own adapter on this host, both measured 2026-09-18.**

1. It installs from downloads.claude.ai/.../bootstrap.sh, a bun binary. Under QEMU (arm64 Mac, x86-only
   SWE-bench images) bun dies with "Segmentation fault (core dumped)", exit 139 — all three trials failed
   at INSTALL, before a single agent turn.
2. The npm fallback already in harbor is gated behind `command -v apk` (Alpine only), and SWE-bench images
   ship Node 12 while the package needs >=22: npm WARN EBADENGINE required node >=22.0.0, current v12.22.9.

So: install Node 22 with harbor's own nvm_node_install_snippet, then npm-install the published package.
Same agent, same model, same tasks — only the installer differs, and only because the default one cannot
execute here. Without this there is no Claude Code baseline to compare against at all.

    PYTHONPATH=$PWD harbor run -a loom_harbor.claude_code_npm:ClaudeCodeNpm ...
"""

import dataclasses
from typing import override

from harbor.agents.installed.claude_code import ClaudeCode
from harbor.agents.model_connection import ResolvedModelConnection
from harbor.agents.installed.node_install import nvm_node_install_snippet
from harbor.environments.base import BaseEnvironment

# nvm is a shell FUNCTION, and exec_as_agent starts a fresh shell per call — so every command that needs
# node must source nvm.sh first. Appending it to .bashrc is not enough: harbor does not always use a login
# shell, and a non-interactive bash skips .bashrc entirely.
NVM_LOAD = 'export NVM_DIR="$HOME/.nvm"; . "$NVM_DIR/nvm.sh";'


class ClaudeCodeNpm(ClaudeCode):
    @override
    async def install(self, environment: BaseEnvironment) -> None:
        await self.ensure_system_dependencies(environment, ("curl", "bash", "procps"))
        await self.exec_as_agent(
            environment,
            command="set -euo pipefail; " + nvm_node_install_snippet(22),
        )
        pkg = "@anthropic-ai/claude-code"
        if getattr(self, "_version", None):
            pkg = f"{pkg}@{self._version}"
        await self.exec_as_agent(
            environment,
            command=(
                "set -euo pipefail; "
                + NVM_LOAD
                + f" npm install -g {pkg} && "
                + "ln -sf \"$(command -v claude)\" /usr/local/bin/claude && "
                + "claude --version"
            ),
        )

    @property
    @override
    def model_connection(self) -> ResolvedModelConnection:
        """Force the Bedrock path by making the provider None.

        **harbor decides Bedrock with literally `access.provider is None`** (`_resolve_auth_env`), and only
        then does it set `CLAUDE_CODE_USE_BEDROCK=1` and forward AWS credentials. But ClaudeCode's
        `MODEL_CONNECTION` declares `default_provider='anthropic'`, so the provider is NEVER None however the
        model is named: `-m bedrock/us.anthropic.claude-opus-5` and `-m us.anthropic.claude-opus-5` both
        resolve to 'anthropic', and `ModelConnectionSpec(default_provider=None)` resolves to
        'amazon-bedrock' — close, but not the None the check demands.

        Measured consequence of getting this wrong: the container had ANTHROPIC_MODEL and nothing else, so
        Claude Code sat for 43 minutes with no credentials, made zero edits, and produced no result — a
        silent hang, not an error. Verified fixed by asserting the resolved env contains
        CLAUDE_CODE_USE_BEDROCK=1 plus AWS_ACCESS_KEY_ID before running any trial.
        """
        return dataclasses.replace(
            super().model_connection, provider=None, api_key=None
        )
