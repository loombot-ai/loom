# `loom_harbor/` — the Claude Code baseline for Harbor

`claude_code_npm.py` is **`ClaudeCodeNpm(ClaudeCode)`**: Harbor's own Claude Code agent with an npm/Node 22
installer, because its Bun binary segfaults under x86 emulation (the measurements are in the file's docstring).
Same agent, same model, same tasks — only the installer differs.

```bash
PYTHONPATH=$PWD harbor run -a loom_harbor.claude_code_npm:ClaudeCodeNpm ...
```

Run it from the repo root with `PYTHONPATH=$PWD`, so `loom_harbor.claude_code_npm` imports. loom itself runs
under Harbor's built-in `acp` agent as `loom acp` ([`loom/acp/README.md`](../loom/acp/README.md)).
