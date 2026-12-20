# modes-in-loom: fixed modes 1-3

Part of the `modes-in-loom` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

    1.  Eviction on spawn killed an idle child and discarded the notice.   FIXED 5c2866b
        The message existed and was dropped on the floor: `#makeRoom` RETURNED it and the one caller
        ignored the value. Now pushed to `parent.harnessNotices` and drained into `meta.harness`, so the
        parent is told exactly once. Two tests, both mutation-verified. A second defect fell out of the
        same reading: the budget-exhaustion message advised "purge a finished child", which can never
        help, because `procSpent` counts only `!c.terminal` children — a finished child has already
        released its budget. That advice is gone and a test forbids its return.

    2.  `Repl.run()` promoted on the clock or on a reason, by argument count.          FIXED 71a49a2
        `wake?` was not an option, it was the whole promotion policy: omitting it made the FIRST look
        promote, abandoning the value to arrive later as a message — the pre-measurement behaviour the
        function's own comment says was removed, still reachable, and only from two tests. It is now
        REQUIRED and NAMED: `run(code, id, {wake, waitMs?, maxWaitMs?})`, with the `!wake ||` arm
        deleted, so the second policy no longer exists rather than merely having no caller. Named and
        not just required because the position was half the problem — at the one production call site
        ~30 lines of comment sit BETWEEN the 3rd and 4th argument, so nothing about the call was
        readable in place; the two direct-`Repl` tests came out SHORTER than before the fix.

        Two things the entry had not asked for. `timeoutMs` is renamed `waitMs`: it has not been a
        timeout since promotion became reason-driven, nothing is killed at it, and it is the interval
        between LOOKS — the name now matches `REPL_WAIT_MS` and `replWaitMs`, which always fed it. And
        the two NUMBERS keep their defaults but are defaulted ONCE. Neither was ever agent-facing
        (`repl_run`'s generated schema is `{code, name, create}`), and the premise that loom sets them
        only in tests is the reverse of the truth: production ALWAYS passed both, because
        `AgentWorker`'s constructor resolved `init.replWaitMs ?? REPL_WAIT_MS` at construction — so
        `run()`'s default was unreachable in production and what is test-only is the OVERRIDE. The `??`
        pair is gone, the agent passes `init.*` straight through as `number | undefined` (no opinion),
        and both defaults live on `run()` beside the constants and the measurements that justify them.
        One number defaulted at two layers is exactly how mode 4 came to behave oppositely at its two
        doors.

        Left out of that commit and DONE in `04529f4`: the `Number.isFinite(waitMs)` guard, which
        armed no timer at all for a non-finite wait, so such an exec could never be promoted and
        `run()` waited for ever — a hang held in defence of a call nobody makes. Xiaohu's call,
        2026-09-22: loom never passes a non-finite wait (every value is a constant or a test seam, no
        CLI flag feeds it, and the only `Infinity` nearby is the interactive rollout TTL, a different
        knob with its own guard), so the branch goes rather than being turned into a throw. The comment
        in its place says why it is absent, so it is not reinstated as an obvious omission. One
        behaviour now; `Math.max(0, waitMs)` stays, since a NEGATIVE wait is a different question. Evidence for what DID land: `deno fmt --check` and `deno lint` clean (0 problems, 114
        files), `deno task test` 624 passed / 0 failed / 4 ignored — equal to main measured in the same
        worktree before the change — and the two seam tests that would catch a lost ceiling pass
        (`hang_backstop_test` at `replMaxWaitMs: 400`, `rollout_batch_shell_test` at `600`, the only
        test that exercises the backstop AS a behaviour and the reason the parameter was kept rather
        than hard-wired to the constant).
    3.  `Worker.read(after?)` — the argument's presence disabled draining.            FIXED a78f477
        Gone from main the day after this audit, and the fix went FURTHER than the entry proposed:
        there is no seq watermark left to split into a second method. `after?: number` and
        `InputQueue.whenNewerThan` are deleted, replaced by `read(awaitUser = false)` parking on
        `whenMatching((m) => this.#fromPrincipal(m))` — WHO has to speak, not what ordering. That
        kills the defect the entry was really about: parking for anything newer than everything
        queued also skipped what the user typed BEFORE pressing Ctrl-C, stranding it until something
        newer arrived. `whenMatching` tests the queue as it stands (`while (!this.#q.some(match))`),
        so already-typed input resolves the park at once, and the drain on wake takes everything.
        What REMAINS is a boolean flag on one method: `worker.ts:344`, decided at `360` and `423`,
        with 4 call sites and exactly one passing it (`agent.ts:1029`, `1151`, `1173`, `1252`) — the
        same count as when this was filed. Re-judged ESSENTIAL rather than accidental. One
        requirement (Ctrl-C must reach the prompt) needs two waits; the parameter now NAMES the
        behaviour it selects instead of hiding it behind an ordering filter; and BOTH paths return
        everything queued once woken, so neither leaves work behind — which was the half of the old
        mode that could actually cost you a turn. The two-method spelling (`read()` /
        `readAfterInterrupt()`) is now cosmetic, not a mode.
