# tools/sessreview — re-runnable session review

Mines every session on this machine (`~/workspace/*/.loom/sessions/**` and `~/.loom/sessions/**`) for
the numbers in `loom-hq/docs/tracking/features/merged/session-review-2026-09.md`.

    deno run -A tools/sessreview/mine.ts [--json OUT.json] < /dev/null     the whole report, ~1 s
    deno run -A tools/sessreview/trace_write_cost.ts [conversation.jsonl]   what a close-time trace write costs
    deno run -A tools/sessreview/escaping.ts [--list] [--roots A,B]         the payload-escaping class by day,
                                                                            per 1,000 calls, before/after 09-24

`-A` because the sessions of OTHER workspaces are outside a repl's read grant: run it with `sh`, not
from a repl's own `Deno.readTextFile`.

What it reads, and what it cannot:

- `handoff.log` of every agent (root, sub-agent, compactor): the `[loom] turn N: model Xms, context Y
  tokens` lines give per-turn context and model time; every other `[loom]` line is classified
  (`EVENT_CLASSES`). This is the ONLY per-turn record for most sub-agents — see item 1 of the entry.
- every `*.jsonl` (conversations, traces, `compacted-*`, `quarantined-*`, backups), deduplicated, with
  tool calls paired to results: failed calls by class (`ERROR_CLASSES`).
- every `meta.json` with usage: the measured cache split, which prices a turn from its context size.

Costs are ESTIMATES: turn cost = context x the blended input rate measured from `meta.json` usage + the
mean output per turn, at Opus 5.5 prices. Eras (`ERAS`) are UTC run-folder times against the commit
time on main of the change that altered the behaviour.
