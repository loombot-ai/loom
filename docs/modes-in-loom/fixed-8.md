# modes-in-loom: fixed mode 8

Part of the `modes-in-loom` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

    8.  `--resume X` — resume, mint, take-as-path-and-create, or refuse.        FIXED a4515c1
        Four behaviours from one string, with PUNCTUATION deciding which: `--resume notes` was refused
        while `--resume ./notes.jsonl` silently started an empty conversation, and `runDir` keyed on the
        same string's shape so the second form put its traces in `.loom/runs` while a named session kept
        them beside the conversation — the two answers to "where are the logs" that having a session at
        all was supposed to remove.

        One rule now, and `sessionPath` CANNOT THROW: a name resumes if it exists and starts if it does
        not, a path does the same wherever it points, and no flag means the newest conversation here. The
        try/catch in `main.ts` went with the two throws it existed for. `runDir` derives from the
        session's own folder, so every spelling lands in one place; the legacy flat `<id>.jsonl` keeps the
        `.loom/runs` fallback because its parent is shared by every conversation.

        The PRODUCT decision that shaped it, Xiaohu 2026-09-22: one agent per workspace. Interactive loom
        continues where you left off, a second conversation costs a name, and there is deliberately no
        `--new` — parallel work belongs to sub-agents inside one agent, not to two agents sharing a
        directory. A TASK run does not inherit, which is the one asymmetry and is load-bearing: a trial's
        transcript must be a function of its prompt, and with no `--new` a gym would otherwise have no way
        to ask for a clean slate. `--resume` and `last` are gone; an old spelling fails as an unknown
        flag, this CLI's standing answer to a rename.

        Two additions the rule needed. `/clear` empties THIS conversation and carries on in it, archiving
        to `cleared-<stamp>.jsonl` the way compaction archives the head it replaces — starting a second
        session instead would leave the old one as the newest thing in the workdir for everything else to
        resume. And the reply SAYS which happened: a resumed name prints its message count, a started one
        names itself and its neighbours, so `--session notse` reads as a correction rather than as lost
        history. That is mode 7's lesson reused — do not refuse the ambiguous case, say which one it was.

        Pins: the two tests that asserted the removed throws are inverted and quote the old assertions as
        the reason they exist; `runDir` has one answer for every spelling; and an end-to-end test spawns
        the real CLI for started-then-resumed, a task run not inheriting, and `--resume` exiting 2. Three
        mutants caught: the task default inheriting, the announcement removed, `runDir` back to keying on
        the filename. Gate: 642 -> 646 passed, 0 failed, fmt and lint clean.
