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
        The MODE STAYS, which is what makes this entry unlike the others: a person at a keyboard and an
        unattended trial genuinely want different lifetimes, different error recovery and different
        output channels. What was accidental was the vocabulary — `interactive: boolean` at the CLI, in
        `RolloutOptions`, `Session` and loombot; `endOnIdle: !interactive` at the worker, which is where
        the decisions actually READ it; and "one-shot" in 36 code comments and 15 doc lines. Xiaohu's
        call, 2026-09-22: keep both modes, unify the names — interactive mode and task mode.

        `RunMode = "interactive" | "task"` is the one word at every door now, and `DEFAULT_RUN_MODE =
        "task"` the single default, normalised once into `Rollout.#mode` exactly as `#globalUpdate` was
        for mode 4 — three sites read the old boolean for themselves, so an absent option was a decision
        in three places. The CLI never reads that default: it DERIVES the mode (a task argument, or no
        task plus a TTY), the one door where the hidden state is deliberate and has no override by
        design.

        `endOnIdle` survives and is NOT a third name for it: worker-scoped, false for every child
        whatever the run's mode, and `Session.end()` sets it on a live interactive root to mean "no more
        input is coming". Calling that field `mode` would tell a reader children carry the run's mode.
        Its doc now says what it is derived from, and where.

        `fatalOnProviderError` is the arm this entry itself said to look at, and it is now named. A 503
        that outlived its retries was fatal or recoverable according to `endOnIdle` — an error policy
        keyed on a lifetime flag, so two runs of one task differed on a rate limit with nothing in the
        code calling that a decision. Derived beside `endOnIdle`, readonly, read at `agent.ts`'s fatal
        branch.

        Pins: 35 `interactive: true` call sites converted; `hang_backstop`'s mode loop now loops over
        `["task", "interactive"]` and is the pin on `fatalOnProviderError`; plus a DIRECT pin on
        `DEFAULT_RUN_MODE`, because the mutant that flips it makes task-mode tests wait out the run's TTL
        (since removed) instead of failing — the suite reported a 300s hang rather than a wrong default. Measured that
        way once; the new test fails in 13ms. Both mutants caught. Gate: 637 -> 641 passed, 0 failed.
