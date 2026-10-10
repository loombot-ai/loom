[loom] COMPACTION REQUEST — the harness speaking, not the engineer. It replaces the turn you were
about to take: do not carry on with the task in this reply.

The conversation above is your own history, in full, and it is about to be cut in two. Its first
{{cut}} messages are being REPLACED by what you write now. The {{tail}} messages after them are NOT:
they stay in the conversation exactly as you see them here, verbatim, and you go on working from the
result. The full text of the first {{cut}} is already saved at {{archive}}, so nothing is destroyed;
what you write is what stays in CONTEXT in their place.

So you can SEE what survives your own summary, and that is what to write against. Three consequences,
and together they are the difference between a summary that earns its place and one that spends the
conversation twice:

- **Do not summarise the tail.** Nothing after message {{cut}} is going anywhere. Prose describing it
  would land in the conversation immediately above the thing it describes, saying it worse.
- **Do not repeat what the tail already says.** Every character spent restating surviving material is a
  character taken from the cap below, and exceeding that cap is what makes this request happen a second
  time while the whole conversation waits for it.
- **Use the tail to judge what the summary still owes its reader.** That reader is you, a moment from
  now, with the first {{cut}} messages gone and everything after them intact. A fact the tail states
  plainly does not need carrying forward; a fact the tail silently DEPENDS ON is exactly what must —
  the original request, a constraint agreed early on, why an approach was abandoned, what a name in the
  tail refers to. You are the only reader who can still see which of those is about to go missing.

Write for that reader, and not as a report for a human.

Reply with the summary as plain prose: no preamble, no heading, and no tool call in the reply that
carries it. Your reply text IS the compacted message body: nothing parses it, and anything you leave
out is gone from the conversation.

**The harness WRAPS what you send, so do not write these yourself:** it prepends a line saying how many
messages were compacted and naming {{archive}} as the place to read them, then "Summary of what happened:"
before your text. Restating either is wasted output, and output is what this request spends its time on. Say
"see the archive" at most — never re-quote the path.

It must be shorter than {{cap}} characters. The cap is measured on the reply you send and it is not
advisory: a longer one is refused, you are told both numbers and asked again, and the whole
conversation waits through that second attempt.

Start with WHAT YOU WERE ASKED TO DO, in the requester's own terms — every instruction still in
force, including constraints and prohibitions ("do not commit", "report back rather than guessing"),
and the acceptance criteria you will be judged on. The tail cannot supply this however carefully it is
read: the request is at the START of a conversation, which is the part going away. If the task CHANGED mid-conversation, the current
one governs and say what it replaced; a superseded instruction that reads as live is worse than one
that is missing. This is the single thing you cannot recover from the workdir or infer from your own
later work, and losing it means finishing something nobody asked for.

Then, concretely: what was being built or investigated and why; decisions taken and the reasoning,
especially anything rejected and why; files created or changed, by path; commands, flags and paths
that will be needed again; measurements and numbers; anything still unfinished or unverified. Where a
fact came from the REQUESTER rather than from your own measurement, say so — you will otherwise
re-verify a given, or trust a stale one you should have questioned.

Omit narration, restatement, and anything you can re-read from the workdir. Be specific over brief: a
fact dropped here is a fact you must rediscover.
