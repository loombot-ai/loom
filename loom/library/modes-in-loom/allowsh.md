# modes-in-loom: mode 12, `allowSh` — the one mode still live

Part of the `modes-in-loom` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

## 12. ESSENTIAL: `allowSh` — the same capability switch read in seven places

**The `allowNet` half of this item was REMOVED on 2026-09-22**, and the item is rewritten rather than deleted because what the audit is worth is the record of what was decided. Xiaohu's reason: the flag was useful for benchmarks and nothing else, and loom should not maintain a feature for benchmarks only — a benchmark that must not reach the network denies it from the CONTAINER side. It was also never the boundary its name implied: the grant was narrowed to the bridge port rather than dropped (the bridge is loopback HTTP, and `tools.*`/`workers.*` die without it), the harness still fetched a `url` handed to `tools.mount.mcp` (now `startWorker.mcp`) on the repl's behalf, and with `allowSh` on, `curl` reached any host. `allowSh` cannot be outsourced to a container the same way, which is the whole asymmetry: loom spawns its own subprocesses — every repl is one — so a container that denied process creation would stop the harness together with the agent. One of the pair was externally enforceable and the other was not. Everything below is about `allowSh` alone, and the MODE is unchanged in shape: one switch, read in several places (seven, on the 2026-09-25 re-read), each with one fewer consequence.

**Where, re-read on `next` 2026-09-25.** The flag is parsed in `loom/flags.ts` (`allowSh: args["repl-sh"]`, which moved there from `main.ts`) and carried by `RolloutOptions.allowSh` (`loom/worker/rollout.ts`), which hands it to every agent's `caps` in two places (the root and each child). It is read at SEVEN sites: six consequences, plus the hand-down to children. The first count said five, and missed `startWorker.shell` and the repl's own `sh` binding:

| consequence                        | reader                                                                | spelling                                           |
| ---------------------------------- | --------------------------------------------------------------------- | -------------------------------------------------- |
| the prompt's wording               | `buildSystem`, `loom/worker/system_prompt.ts`                         | `caps.allowSh !== false`                           |
| the verb help the prompt shows     | `verbNames` / `verbHelps`, `loom/repl/verbs.ts`                       | `caps[...] !== false` (fed `run` by `buildSystem`) |
| the repl's `--allow-run`           | `Repl`'s spawn, `loom/repl/repl.ts`                                   | `caps?.allowSh === false`                          |
| `sh` bound in the repl at all      | `loom/repl/js_repl.ts`                                                | `Deno.permissions.querySync({ name: "run" })`      |
| `startWorker.mcp` with a `command` | `#mountServer`, `loom/session.ts`                                     | `this.opts.allowSh === false`                      |
| `startWorker.shell`                | the `req.kind === "shell"` arm of the spawn, `loom/worker/rollout.ts` | `this.opts.allowSh === false`                      |
| children inherit it                | `rollout.ts`, both `caps:` blocks                                     | passed through                                     |

```ts
export function verbNames(caps: { allowSh?: boolean } = {}): string[] {
  const granted = (v: string) =>
    !(v in GATED_VERBS) || caps[GATED_VERBS[v as keyof typeof GATED_VERBS]] !== false;
  return [...BASE_VERBS, ...Object.keys(GATED_VERBS)].filter(granted)
    // `help` last: it is the one that explains the others, so it reads as the pointer it is.
    .sort((a, b) => (a === "help" ? 1 : b === "help" ? -1 : 0));
}
```

```ts
"--allow-net",
...(this.opts.caps?.allowSh === false ? [] : ["--allow-run"]),
```

```ts
if (s.command && this.opts.allowSh === false) {
  throw new Error(
    `mcp server "${name}": starting a \`command\` needs subprocesses, which this run denies ` +
      `(--no-repl-sh) — the child would be spawned by the harness at -A, past the flag. A remote ` +
      `server still works: startWorker.mcp("${name}", "https://…").`,
  );
}
```

```ts
if (Deno.permissions.querySync({ name: "run" }).state === "granted") g.sh = sh;
```

**The behaviours.** Granted: `sh` is bound, the repl process gets `--allow-run`, `startWorker.mcp` may start a local server, and `startWorker.shell` may start a process. Denied: `sh` is **not in the prompt's verb help and not bound at all** (so calling it is a `ReferenceError`). The repl has no `--allow-run`, and a `command` mount and a shell worker are both refused with a message naming the flag. The network is in neither column any more: every repl gets an unrestricted `--allow-net`.

**What selects.** One tri-state with two spellings. Wherever a PROMPT is built it is written `!== false` (`verbs.ts`, `system_prompt.ts`), and wherever something is REFUSED it is written `=== false` (`repl.ts`, `session.ts`, `rollout.ts`). Undefined means granted everywhere, consistently. One reader is NOT the flag, and it is the better design: the repl child binds `sh` by asking Deno whether it holds the `run` permission, so the binding cannot disagree with the grant. `repl.ts`'s spawn comment records the `LOOM_ALLOW_SH` env var it replaced.

**Judgement: ESSENTIAL.** This is a sandbox boundary, and the repo already pays the price that makes it honest: the prompt is built from the same `caps` (`buildSystem(caps, ...)`), so the surface advertised equals the surface held. Unifying it would mean either always granting subprocesses or never, and `session.ts` records what happens when a flag is documented but not enforced — two comments claimed that route enforced an `allowSh` rule that no code implemented.

**The one thing worth noting** — it is a REPEATED mode, in the sense the brief asks about: seven readers of one switch (five when first filed), each deciding a different consequence, none of them adjacent. The mitigation already in place is that the prompt and the grant are derived from the same value, so they cannot disagree.

**Blast radius** — seven read sites in six files. `allowSh` appears in `tests/rollout_surface_test.ts`, `tests/rollout_e2e_agent_test.ts`, `tests/mcp_test.ts`, `tests/rollout_batch_shell_test.ts`, `tests/loombot_loom_args_test.ts` and `tests/run_layout_test.ts` (plus `tests/rollout_fixtures.ts` and `tests/README.md`), so the split is thoroughly pinned. Still not worth touching.

---
