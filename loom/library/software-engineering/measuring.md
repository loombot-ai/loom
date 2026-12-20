# software-engineering: measure, do not argue, and do not trust a handed baseline

Part of the `software-engineering` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

## Two people disagreeing about a number is a signal to measure, not to explain

When someone contradicts a number you reported, the disagreement itself is the finding — and the
temptation is to explain it. Explanations are cheap and usually wrong: in one exchange the reviewer's
count differed from mine, I proposed a mechanism (files a tool walks that a fresh checkout lacks) and
they proposed another (a tool version difference). **Both were wrong**, and the measurement that settled
it took one command: append deliberately malformed text to a file the tool supposedly checks and see
whether the count moves. It did not, which killed my theory instantly.

A number two people disagree about is nearly always cheaper to measure than to argue about. Measure
first; the explanation you were about to offer is a hypothesis, not an answer.

## Do NOT measure a baseline you were handed

**A full suite run to learn the number your brief already states is five minutes for nothing.** Xiaohu,
2026-09-24: "Do we still run a baseline test before every implementation? I think it's not needed. If a test
failed, then when we debug, we can run the failed test on the baseline. Not everything on the baseline which may
be slow."

So:

1. **No baseline suite.** Take the stated number. If nobody stated one, run the suite ONCE and say so.
2. **When a test goes red, A/B the FILE, not the tree** — that file alone on your branch, that file alone on the
   base. Two commands, under a minute, and it separates "my change" from "the machine" definitively. Measured
   twice in one night: two red gates, two different files, both green alone on both bases, both caused by another
   agent's suite running concurrently.
3. **One gate per BRANCH, at the end.** Not one per commit. Stack the commits, gate the stack. One agent spent ten
   minutes running the suite twice for two commits that landed together.
4. **Mutants run the targeted file.** A mutant whose own file's test cannot catch it is a mutant in the wrong
   place, and proving it with a whole suite hides that.

The one thing worth spending the suite on is the END: the tree you are about to hand over, clean, once.
A gate proves something about the tree it ran against. If that tree is not the commit, it proves nothing about
what you shipped. Two ways this went wrong in one day, both while following every other rule here:

- A green suite reported while **four files were still uncommitted** — a number describing a tree that would
  never exist again.
- Worse: a mutation run was mid-flight in one process while another **committed**, and the commit captured the
  MUTANT. A helper with its cookie deliberately removed went in as if it were the fix. The gate then hung for
  four minutes instead of failing, so the mistake announced itself as a timeout rather than as a wrong test.

So: `git status --porcelain` must be EMPTY when you gate, and the last thing you read before reporting is
`git log --oneline -1` — not your memory of what you committed.
