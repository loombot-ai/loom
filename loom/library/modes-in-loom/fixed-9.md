# modes-in-loom: fixed mode 9

Part of the `modes-in-loom` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

    9.  Compaction was OFF unless somebody remembered to pass a window.             FIXED 1d64ba4
        `#maybeCompact` opened with `const max = this.init.maxContext ?? 0; if (!max) return;`, so
        whether a run compacted AT ALL was decided by an option three layers up at whatever door built
        the rollout — and the default was the dangerous answer. This entry called that an accidental EDGE
        on an essential mode. It was live: `loombot`'s `sessionOptions` named `workdir`, `provider`, `task`
        and `mode`, so every workspace session the daemon opened ran with no compaction at all, growing
        until the provider refused the request — and a context-length error is not transient, so retry
        cannot help and the session is what is lost.

        Xiaohu went further than the recommendation above, which was to default the option once: "I
        actually don't understand why do we need a never compact mode. Let's remove the never compact
        mode, --max-context has to be positive." So the fix is a DELETION, not a default. `maxContext` is
        required and positive on `RolloutOptions`, on `SessionOptions` — where it was restated as
        optional, which is exactly what let a Session be opened without one — and on `AgentWorkerInit`;
        `Session.contextLimit`'s `?? 0` went with it, since it reported 0 for a session that can no
        longer exist. 0, a negative and NaN are refused by the constructor and by the CLI (exit 2, on the
        `--task-ttl 0` precedent: somebody who types 0 means something, and substituting a window would
        be a different run than they asked for). NaN mattered as much as 0 — `Number("abc")` is not
        nullish, so it sailed through `?? 0` and then made every threshold comparison false.

        THE FORK'S RECURSION GUARD WAS THE SAME LINE AS THE MODE, which is why this could not be a
        rename. A compactor is spawned with the slice it must summarise as its history, so it is over the
        SOFT mark on its first turn by construction, and what stopped it summarising itself was
        `maxContext: 0` at the spawn — the config switch doing duty as a guard. The fork now inherits the
        rollout's window like every other worker, and `#maybeCompact` returns on
        `purpose === "compaction"`, the marker it already carried for the provider. A compactor that does
        not compact is a property of BEING a compactor.

        Soft/hard and the `#hardTried` override are untouched: measured trades, and this entry's own
        judgement of them stands. Only (a) went.

        WHAT THE TYPE CHANGE TOUCHED, which is the most interesting thing the fix produced: 86 sites the
        compiler found — 84 in tests, plus `loombot/serve.ts` (the live defect) and
        `tools/shutdown_profile.ts` — and FOUR it could not, all `new Rollout({...} as any)` in tests
        whose fixture provider does not implement `Provider`. The cast hid a missing REQUIRED field, and
        only the constructor's runtime refusal caught them: four failures in a suite that had just
        type-checked clean. That is the argument for keeping the guard as well as the type, and it is
        written at those four sites.

        Pins: the default window compacts; 0 is refused at both doors (0, -1, NaN, and `Session.open`);
        `--max-context 0`, `=-5` and `abc` are exit 2 while a SMALL window and an omitted flag still run
        — small, because a small positive window is how the gym and the docs trigger compaction in a
        second. Two tests that pinned the old mode are INVERTED rather than deleted: `status_tree`'s
        "compaction disabled means no denominator" now asserts the row always has its mark, and
        `rollout_e2e`'s "no compaction when it is not asked for" becomes "while the run still fits its
        window" (900k of usage against 2M). `status_test`'s hand-built `contextLimit: 0` is removed with
        the reason in its place, because nothing can produce that value now — and `formatStatus`'s two
        branches for it are gone. Six mutants, all caught: the constructor guard deleted, the CLI refusal
        disabled (still exit 2 from the constructor, with the wrong message — which is why that test
        reads the message), the CLI over-tightened to refuse OMISSION, the `purpose` guard deleted
        (caught by the fork test's archive ownership: the fork had compacted itself),
        `DEFAULT_MAX_CONTEXT = 0`, and the status row dropping its denominator. Gate: 654 -> 656 passed,
        0 failed, 4 ignored; fmt, lint and check clean.
