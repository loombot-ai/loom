# loom/library/AGENT.md: the 2026-10-21 audit's verdicts

Part of the `library (loom/library/AGENT.md)` entry: [AGENT.md](AGENT.md) says what to do and which file holds what. Moved here verbatim from it.

**The verdicts.** KEEP = the thing it describes still exists and the entry still tells a reader what to do.
No entry in this tree earned a DELETE, and that is the finding, not an omission: every one of the 22 has a
subject that is still in this checkout.

- `a-module-imported-by-url-is-cached` — KEEP. Deno's registry is keyed by URL; no code claim in it to rot,
  and it is now the authority that REFUTES the query-string cure in the personal entry
  `long-lived-processes-run-old-code`.
- `a-raised-timeout-is-a-postponed-failure` — KEEP. `tests/poll.ts` (5,262 B) is still the poll loop it
  measures; `app_viewer_edit_test.ts` and `rollout_e2e_agent_test.ts` are still the examples.
- `a-red-gate-is-a-question` — KEEP. Its central claim is a fact about this repo's own commands: `deno task
  check` is fmt + lint + `check_tree` + test, `deno task test` is the suite alone (`deno.json:11/24`).
- `briefing-a-subagent` — KEEP. `startWorker.agent(name, dir, task, { loomDir })` is current
  (`loom/repl/js_repl.ts:1792`, `loom/worker/rollout.ts:357`), including the absolute-only rule it states.
- `browser-for-online-tasks` (SKILL) — KEEP. Every export the recipe names is in `safari.ts`
  (`open/newSession/goto/js/text/click/type/shot/close/dispose`) and `chrome.ts`
  (`launch/attach/goto/ev/wait/shot/close/dispose`).
- `browser-for-online-tasks` (MEMORY) — KEEP. Its census still describes this machine: Safari 26 +
  `safaridriver` at `/System/Cryptexes/App/usr/bin/safaridriver`, Chrome installed, no `chromedriver` on
  PATH. Chrome is now 155.0.8059.85 (it said 154.x on 2026-10-12) and nothing in the entry turns on that.
  Its three cross-references (`headless-chrome-cdp-page-check`, `safari-rig-blocked-by-a-peer-use-chrome-cdp`,
  `loopback-is-a-secure-context`) all still exist in the personal root.
- `building-a-loom-app` — KEEP. `app_mcp.ts` and `channel.ts` are both present and the entry's launch line is
  the one that works; its `startWorker.mcp` claim is real code (`loom/repl/js_repl.ts:1513` refuses a command
  ending `.ts`/`.js`/`.mjs`/`.tsx`/`.jsx`), `{ data: true }` → `LOOM_APP_DATA_DIR` is current
  (`loom/session.ts`), and `tests/app_mcp_test.ts`, `app_e2e_test.ts`, `app_ttt_test.ts` and
  `channel_test.ts` all exist.
- `driving-a-browser-over-webdriver` — KEEP. The `execute/sync`-wraps-your-body trap is a property of the
  protocol, and its positive control is still the right cure.
- `file-viewer` — KEEP. `viewer_mcp.ts`, `render.ts`, `files.ts`, `src/` and `assets/` are all here, `NOTIFY_WHEN_IDLE`
  survives only as the history the entry tells, and the rig it cites
  (`~/.loom/library/loombot-page-in-real-chrome/viewer_header_rig.ts`) is still on disk.
- `forcing-compaction` — KEEP, still exactly true: `SOFT = 0.7` / `HARD = 0.9` / `MIN_GROWTH = 12`
  (`loom/worker/agent.ts:426-436`), `SUMMARY_MAX_FRACTION = 0.5` (`loom/compact.ts:203`), `purpose ===
  "compaction"` answered without a step (`loom/providers/scripted.ts:38`), `--provider` / `--max-context`
  (`loom/flags.ts`; `--task-ttl`, cited here at the time, has since been removed), and the archive at `<run>/root/trace/compacted-<n>.jsonl`
  (`loom/layout.ts:18`).
- `modes-in-loom` — **REWRITE, done 2026-10-21.** Eleven of its twelve modes are fixed, which is what its own
  "Fixed and removed from this list" section records; the one live fact is `allowSh`, still ESSENTIAL and read
  in more places than when it was filed (`loom/repl/verbs.ts:28` `GATED_VERBS`, `loom/session.ts:697`,
  `loom/worker/rollout.ts:1238`). The description was a museum label ("the ranked 12 modes of round 1 … and
  which 11 are FIXED on which commits") and now leads with the live rule; 290 → 252 chars, so the block moved 18,408 → 18,370 B. **Its body is
  49 kB of which most is the fixed record** — the next pass should decide whether those sections belong in
  `docs/` rather than here, which is a separate call from this card.
- `parallel-agents-one-repo` — KEEP. `.loom/` is ignored (`.gitignore:14`) and this very worktree has none, so
  its central warning and the `git worktree add --detach` recipe are both still true.
- `prompt-cache-cost-and-ttl` — KEEP, and it matches the code: `cachePositions` (last message, the message
  before the newest assistant turn, the newest stride multiple) is `loom/providers/cache_points.ts` and both
  providers put points at those places (`bedrock.ts:453`, `anthropic.ts:294-302`). Its two rigs
  (`ttl_sim.mjs`, `ttl_live_check.mjs`) are gone and the entry says so in its own last lines.
- `reading-code` — KEEP.
- `repeated-work` — KEEP. `sh` reports once when its body ends, a shell worker speaks per line, and `wait` is
  outside the repl: all three still the case.
- `software-engineering` — KEEP.
- `task-board` — KEEP. `tasks.ts` exports `create/list/show/claim/release/update/readBoard` (VERSION 4) as its
  invocation says, `board_mcp.ts` + `rules.ts` + `src/` + `assets/` are beside it, and `tests/task_board_test.ts` +
  `board_page_test.ts` exist.
- `terse-turns` — KEEP.
- `test-it-in-a-browser-you-can-see` — KEEP.
- `web-research` — KEEP, re-probed live 2026-10-21: Wikipedia's `rest_v1` summary answers 200, the YouTube
  results page (1.4 MB) still carries the `videoRenderer` JSON, and DuckDuckGo's html endpoint answers a
  challenge page with no result links — a 202, where the entry says 403, and the same outcome it teaches.
- `writing-a-tool-module` — KEEP. A module's `spec` is typed `Record<string, Omit<ToolSpec, "name" | "server">>`
  (`loom/repl/js_repl.ts:1106`) exactly as the entry says, and `example.ts` beside it is the module it quotes.
- `writing-payloads-in-repl-code` — KEEP. `literal` is a formal parameter of the compiled body and per call
  (`loom/repl/repl.ts`), and `deno task census:repl-payloads` still exists (`deno.json:14`).
