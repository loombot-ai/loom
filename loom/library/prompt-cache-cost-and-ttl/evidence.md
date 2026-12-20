# prompt-cache-cost-and-ttl: probes, re-pricing, live check, options not taken

Part of the `prompt-cache-cost-and-ttl` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

## Probes (Opus 5.5, fresh prefixes, a 6.5-minute wait so every 5-minute entry expires)

    X1 fresh: 1h on old history + 5m on the tail   write 6780 = 1h 4916 (old) + 5m 1864 (recent)
    Y1 fresh: 5m on the tail only                  write 6781, all 5m
    Y2 same + a 1h point on old history            read 6781, write 4 (1h)
    X2 after 6.5 min                               READ 4916 (the old part survived), rewrite 1864
    Y3 after 6.5 min                               READ 4917 (the old part survived), rewrite 1864

X is the documented behaviour: a prefix WRITTEN under a 1-hour point lives an hour. Y follows from the documented rules too: the 1-hour marker of Y2 is a breakpoint, so it writes its own entry, and it sat below the highest hit A, so (B - A) = 0 bills nothing; Y3 is that entry being read. Observed identically on Bedrock.

## Re-priced (`ttl_sim.mjs`, 2026-09-27)

Every `handoff.log` under `.loom/sessions` (**18,268 requests, 51 roots, 194 sub-agents**); timed: 3,185 root turns (21 roots) and 513 sub-agent turns (8 sub-agents - most sub-agent traces are gone). Untimed turns count as 20 s apart, so their savings are a floor. $ at Xiaohu's prices ($6.25 in and 5m write, $10 1h write, $0.50 read):

    agents                             today   built (1h marker)  first design (1h write)  all 1h
    roots, all (lookback: none)        $928    $853 (-$74)        $897                     $861
    roots, all (lookback >= 8 messages)$928    $787 (-$140)       $842                     $861
    roots, timed only (lookback >= 8)  $701    $560 (-$141)       $593                     $608
    sub-agents, all (no idle known)    $966    $970 (+$4.85)      $1,022 (+$56)            $1,094
    sub-agents, timed only             $67.9   $67.9 (-$0.03)     $70.4                    $74.2
    sub-agents, untimed given gaps*    -       -$5 to -$30        -                        -

Timed sub-agents idled past 5 min on 2 of 513 turns; roots on 109 of 3,185 (4 past an hour). **Scope, decided by this table: every agent** - with the free marker the only premium left is the system prompt's 1h write, ~2.5 cents per agent (+$4.85 over 194 sub-agents, a ceiling that assumes they never idle), against -$0.03 on the timed ones. So no root/sub plumbing: the cache code does not know which it is.

## Live check (Opus 5.5, `ttl_live_check.mjs`, 2026-09-27)

Two synthetic sessions side by side, each request built by loom's own `toConverse`; ~3.6k tokens a message, ~14k system prompt.

    R0 (1 msg)        NEW: write 17,932 = 1h 14,312 (system) + 5m 3,620     OLD: write 17,932 (5m)
    R8 (tail ON 16)   NEW: sys 1h, 14 5m, 16 5m; read 68,349, write 7,133 (5m)
    R9 (marker on 16) NEW: sys 1h, 16 1h, 18 5m; read 75,482, write 7,133, all 5m: 1h 0
    _pause 6.5 min_
    R10 (21 msgs)     NEW: read 75,482, write 14,266 (5m)   OLD: read 0, write 89,748

So the stride prefix (to message 16) was first written at 5m as a tail (R8), marked 1h for nothing (R9: no 1h write in `cacheDetails`), and READ after the pause (R10); only messages 17-20 were rewritten. R10 at Xiaohu's prices: **$0.127 against $0.561**. The whole check (22 requests) cost about $2.

## Options not taken (and why)

- **The first design** (approved, then changed by Xiaohu): a tail on a stride message makes that request all 1h, so the new stride prefix is WRITTEN at 1h and billed (B - A); +$56 on sub-agents, $33-55 worse than the built rule on roots.
- **1 hour on every point**: premium on every write; worse than the built rule for everyone.
- **Naming the old stride point instead of the previous tail** (`crossing-anchor`): removes the lookback dependence of the one gap, but keeps the first design's 1h writes ($842 on roots against the built rule's $787).
- **1 hour on the system prompt only**: ~4k tokens of a ~250-340k context, so ~3 cents per pause.
- **Keep-warm pings** (a read every 4.5 min): ~$254 net, but requests while nobody is working, and each ping reads the whole context.

Note: this doc cites a workdir library entry `loom-prompt-cache` (with `ttl_sim.mjs` and `ttl_live_check.mjs`) that no longer exists under either live root - the ONE-user-library model retired the workdir root on 2026-10-05 (`loom-one-library-model`).

The cache HIT percentage on loombot's agent table is a DIFFERENT number from every cost figure above - its
formula, and why images make it fall without anything being lost, is the entry `cache-hit-percent-and-images`
(2026-10-11).
