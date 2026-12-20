# writing-payloads-in-repl-code: the class is bigger than backticks

Part of the `writing-payloads-in-repl-code` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

## The class is bigger than backticks, and the worst case is PROSE, not code

Measured 2026-10-18, one session, one agent: **8 parse failures in one night.** (This entry's own rate
for that period read 4 in 11723 calls — a figure produced by the stale counting rule above, against a
class that is 1.10% of calls corpus-wide: the lesson is that it CLUSTERS, not that it is uniformly
rare.)

Every one of the eight was a **long message written to a sub-agent or a worker** (`workers.x.stdin`),
and none of them held a backtick or a `${}`. They held:

    - Chinese text with 「」 and full-width parentheses, MIXED WITH double and single quotes
    - an apostrophe inside an English quotation      ("the author's business to point at")
    - a line that simply MISSED ITS CLOSING QUOTE    (7 of the 8)

**The last one is the real mechanism and it is not about escaping at all**: a long array of lines is
written by hand, and the closing quote is lost on a line whose last visible character is a multi-byte
one — `**`, `）`, `」`. There is nothing to escape; there is a terminating character that stopped being
where the eye expects it.

**The fix is not care. Care is what failed eight times.** Use a transport that never enters a JS
literal — and since 2026-10-19 the direct one is `literal`:

    repl_run({ code: "await workers.x.stdin(literal); return 'sent ' + literal.length;",
               literal: <the prose> })

The message is a tool argument, so the missing closing quote has nowhere to happen. The same call used
for a file is `Deno.writeTextFile(path, literal)`.

Where a verb has no such parameter, the heredoc is the other zero-escaping transport:

    cat > "$TMPDIR/msg.txt" <<'LOOMEOF'          <- via repl_sh, which passes NO JS quoting
    ... the prose, with any quotes and backticks it likes ...
    LOOMEOF

    then, in repl_run:  const msg = await Deno.readTextFile(TMPDIR + "/msg.txt");
                        await workers.x.stdin(msg);

**A quoted heredoc (`<<'LOOMEOF'`) expands NOTHING**, so the text needs no escapes at all — not for
quotes, not for `$`, not for backticks.

**Why this is not just about shell**: the same failure lands in `edit` (the anchor's bytes have quotes),
in `board.create` (an acceptance list in prose), and anywhere else a TEXT parameter is written inside a
JS literal. The classification that predicts it is one question — **is this tool's argument text?** —
and it is yes for more tools than the backtick heading suggests.

**And it is why writing the payload into a FILE first and passing the path was worth the extra call:**
the file is written by something with no quoting rules, and the JS literal then holds only a path.
`literal` folds the two calls into one, for the verbs that have it.
