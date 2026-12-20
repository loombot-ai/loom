# modes-in-loom: fixed modes 4-7

Part of the `modes-in-loom` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

    4.  `allowGlobalUpdate` defaulted OPPOSITE ways at the two doors.        FIXED cc310c8 + 724d5b7
        Fixed 96 minutes after this audit was committed, and merged in `53348d7` — this entry's
        claim that the fix was unmerged and its default under review was true for one evening and
        stale by morning. The capability itself is gone: `--global-update`, `--no-global-update`,
        `DEFAULT_GLOBAL_UPDATE` and `Rollout.#globalUpdate` all retired on 2026-10-05 (`flags.ts`),
        because the isolation a measured run needs is `--library`, which REPLACES the personal library
        rather than sitting beside it — so there is nothing left for a grant/deny switch to decide.
        `tests/global_update_test.ts` now pins `--library` isolation at both doors.

    5.  A remote server connected over Streamable HTTP, or SSE if the first handshake threw. FIXED 773919a
    6.  `mountMcpServer(spec)` also took a legacy positional array.                          FIXED 773919a
        One commit, because both were the same function's front door. The SSE fallback is DELETED
        rather than tested: Streamable HTTP is what the spec has specified since its 2025-03-26
        revision, nothing in this repo has ever mounted an SSE-only server (loom's own servers are
        stdio; no config, gym task or fixture names one), and the second path was selected by a REGEX
        over `retry.ts`'s deadline text — a coupling that file carried a comment to protect. It also
        charged a refused endpoint a SECOND 15s handshake before the caller heard anything.

        What replaced it is a REPORT, which is the part that made deleting safe: a refused handshake
        now names the two causes the reader is choosing between (not an MCP endpoint, or a server
        offering only the deprecated HTTP+SSE transport, which needs a proxy), while a fired deadline
        keeps its own wording — decided by `instanceof TurnDeadlineError`, the distinction that class
        exists to make, instead of a substring. `retry.ts`'s must-not-change note is correspondingly
        gone. If an SSE-only server ever turns up it returns as an explicit field on the spec, spelled
        at the call site, with a fixture behind it. Xiaohu's call, 2026-09-22.

        The array form went with it. Its `env` and `cwd` came from `opts` INSTEAD of the spec, so the
        two shapes took their environment from different places; no production caller passed one, and
        the 8 test call sites now pass `{command, args}` — behaviour-identical, because `opts.env` is
        layered under the spec's own for object specs too.

        Two pins, both mutation-checked. A 405 endpoint must fail with loom's refusal wording and NOT
        the deadline's: with the wrapping removed the new test fails, restored it passes. And a
        `@ts-expect-error` line fails `deno check` if the union comes back, so the shape cannot be
        readmitted silently. Gate: baseline at main 633 passed / 0 failed / 4 ignored, branch 634 —
        the one added test — with `deno fmt --check` and `deno lint` clean.

    7.  `repl_run({name})` reused a repl or silently started a new one, by hidden history. FIXED 67ee368 + dd9f532
        Two commits, because the finding's own recommendation (do not change the spawn rule, make it
        visible) turned out to be the smaller half of the answer. Xiaohu's reading, 2026-09-22: if a
        dead repl is released, then a stopped-or-crashed name is in exactly the position of a name
        never used — so it should be treated as one, and `create` should mean what it says.

        `67ee368` — RELEASE. Nothing removed a dead repl: `#dead` was a flag and the entry sat in
        `#repls` until the name was used again, so a crashed repl kept holding a `procBudget` slot
        (`replCount` is `#repls.size`), was listed by `repl_list` as an ordinary idle repl (`running`
        is `busy`, which a corpse also is not), and leaked its two `LogSink` fds — the death path
        never called `close()` and the lazy replacement deleted the entry without closing it. `Repl`
        now fires `onDied` once, after every exec is settled and every line flushed, and the owner
        drops and closes it, guarded by identity so a replacement is never deleted by an older
        incarnation's death. `repl_list`'s empty answer stopped saying "no repls YET", which a death
        had made false.

        `dd9f532` — THE RULE. A named repl is usable without `create` exactly while `repl_list` lists
        it; never started, stopped and crashed are one case, because all three hand back an empty
        namespace and the caller cannot see which it is getting. The `#known` set — every name ever
        used — is deleted, so `#repls` is the only thing granting an exec. Two refusal messages, since
        the fixes differ: a name never used is a typo or the wrong repl, while a name that HAD a
        process tells the agent its variables are unrecoverable.

        `default` is the one exception, and it is FORCED. Nothing is listed at the start of a session,
        so requiring `create` for it would make every run's first exec a refusal — 48 bare call sites
        in the suite and 142 doc mentions write it unconditionally — and spawning it eagerly to satisfy
        the rule literally would cost a subprocess for every agent that never runs code, including each
        compactor fork, whose whole `procBudget` is 1 and which typically runs none. It is also the one
        name that cannot be typed wrong, which is what the rule protects against. So `meta.namespace`
        from the first commit stays: `default` is the only name that can still respawn silently.

        Agent-facing text is the interface and all of it agrees now: `create`'s schema, `repl_stop`'s
        schema, and `repl_stop`'s reply — name-aware, because telling a named repl's owner to "exec
        again" would have walked it into the refusal one call later. loom-design §4 and §5 updated.

        Tests: the one pinning the old silent re-create is INVERTED and quotes the old assertion as the
        reason it exists; the `default` reset tests are untouched, which is what proves the exception.
        Six mutants across the two commits, all caught — release disabled, `fresh` hard-wired either
        way, a spawned name let through without `create`, the two messages collapsed into one, and the
        `default` exception dropped. Gate: 633 -> 637 passed, 0 failed, fmt and lint clean.
