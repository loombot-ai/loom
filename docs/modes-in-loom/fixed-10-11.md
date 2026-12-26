# modes-in-loom: fixed modes 10-11

Part of the `modes-in-loom` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

    10. `help()` on a mounted module degraded without saying WHY.          FIXED ca59d49
        And the audit entry's premise was WRONG, which the fix had to establish first: `docspec.ts:248`
        writes an entry for every function symbol regardless of JSDoc (`doc.doc` gates only the
        DESCRIPTION), the sole skip is `if (!def?.params) continue`, and `docSpecs` returns `{}` at eight
        sites rather than throwing. So "succeeded with no entry" does NOT mean the author wrote no JSDoc —
        it means the export is a shape `deno doc` cannot describe (a class, a `.bind()` result, a factory
        result), for which writing JSDoc cannot help. Three states now, not two, and the only one that
        blames unreadable source offers it rather than asserting it.

    11. ESSENTIAL: interactive vs one-shot — one mode with THREE names.                    FIXED f42861b
        The two BEHAVIOURS STAY, which is what makes this entry unlike the others: a person at a keyboard and an
        unattended trial genuinely want different lifetimes, different error recovery and different
        output channels. What was accidental was the vocabulary — `interactive: boolean` at the CLI, in
        `RolloutOptions`, `Session` and loombot; `endOnIdle: !interactive` at the worker, which is where
        the decisions actually READ it; and "one-shot" in 36 code comments and 15 doc lines. Xiaohu's
        call, 2026-09-22: keep both modes, unify the names — interactive mode and task mode.

        ONE KIND OF ROOT. A root is a conversation: it waits for its first message, parks between
        messages, and hands a provider error back for "continue". Every front end opens one through
        `Session`, and a run with nothing left to say ends when `Session.end()` sets `endOnIdle`.

        `endOnIdle` survives and is NOT a third name for it: worker-scoped, false at construction for
        every worker; only `Session.end()` sets it, on a live root, to mean "no more input is coming".

        `fatalOnProviderError` is the arm this entry itself said to look at, and it is now named. A 503
        that outlived its retries was fatal or recoverable according to `endOnIdle` — an error policy
        keyed on a lifetime flag, so two runs of one task differed on a rate limit with nothing in the
        code calling that a decision. Readonly, set only on a compaction fork (`#compactorFor`), read at
        `agent.ts`'s fatal branch.

        Pins: `rollout_surface_test.ts` (a root waits, answers and parks), `hang_backstop_test.ts` (a
        wedged provider leaves the root parked) and `compaction_fork_test.ts` (a failing fork ends at once).
