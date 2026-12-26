# modes-in-loom: ranked, most worth unifying first

Part of the `modes-in-loom` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

# Ranked, most worth unifying first

Order is (how confusing it is) x (how cheap the fix is). Items 1, 2, 3, 4, 5, 6, 7, 8, 9, 10 and 11 are FIXED — see [fixed.md](fixed.md). They stay numbered here so nothing is renumbered under a reader who remembers a number.

1. **Eviction on spawn kills an idle child and the notice is discarded** (`rollout.ts:338-353` + `:406`) — a worker disappears with no message; the message exists and is dropped. 1 call site, 0 tests.
2. **`Repl.run()` promotion policy depends on whether `wake` was passed** (`repl.ts:633`) — 5s-and-abandon vs 120s-and-deliver; the second policy is reachable only from 2 tests. FIXED in `71a49a2`; `wake` is required and named, and the wait numbers are defaulted in one place.
3. **`Worker.read(after?)` — the argument's presence disables draining** (`worker.ts:338`) — returns queued work vs ignores it and parks. 4 call sites, 1 passes it. FIXED in `a78f477`; the method is now `read(awaitUser = false)` and what is left is judged essential.
4. **`allowGlobalUpdate` defaults opposite ways at the CLI and programmatic doors** (`main.ts:287` vs `rollout.ts:222`) — the agent can or cannot write `~/.loom/library`, and the prompt changes with it. FIXED in `cc310c8` + `724d5b7`; the flag, the constant and `Rollout.#globalUpdate` retired on 2026-10-05 (`flags.ts`).
5. **Streamable HTTP with an untested SSE fallback keyed on an error-message regex** (`mcp.ts:230-238`) — exactly the two-paths-and-the-second-rots shape. FIXED in `773919a`; one transport, and the refusal is reported.
6. **`mountMcpServer` accepts a legacy positional array** (`mcp.ts:172-175`) — no production caller; 9 test call sites, mechanical to delete. FIXED in `773919a`, with a `@ts-expect-error` pin.
7. **`repl_run({name})` silently starts a fresh process for a stopped or dead name** (`agent.ts:827-850`) — reuse and reset are indistinguishable in the reply. FIXED in `67ee368` + `dd9f532`; a dead repl is released, and a named one needs `create` unless it is listed.
8. **`--resume X`: a slash makes it create, a bare id makes it refuse; and `runDir` moves the run's artifacts with it** (`sessions.ts:41-47`, `60-65`). FIXED in `a4515c1`: one flag `--session NAME`, one rule, no throws, and `/clear` for a fresh context.
9. **Compaction disabled entirely when `maxContext` is omitted** (`agent.ts:1211-1212`) — same door-dependent default as 4. Soft vs hard, in the same function, is ESSENTIAL. FIXED in `1d64ba4`: the never-compact mode is DELETED — `maxContext` is required and positive at every door, 0 is refused rather than honoured, and the fork's recursion guard is `purpose: "compaction"` instead of a window of zero.
10. **`help()` on a mounted module degrades silently when `/doc` fails** (`js_repl.ts:943-963`) — cheap, small.
11. **ESSENTIAL — interactive vs one-shot**, renamed to `endOnIdle` downstream and mutated at `session.ts:426`. Keep; the arm worth naming separately is fatal-vs-recoverable provider errors at `agent.ts:1051`. FIXED in `f42861b`: one vocabulary, and that arm is now `fatalOnProviderError`; a root is always a conversation, and only a compaction fork is fatal on a provider error.
12. **ESSENTIAL — `allowSh`**, seven read sites (five when filed). Keep; it is the one capability whose prompt and grant are derived from the same value. Its `allowNet` twin was REMOVED on 2026-09-22 — a flag maintained for benchmarks only, and one a container can enforce from outside — see the item above, which is kept for the record.

---
