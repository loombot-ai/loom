# loom/library/AGENT.md: the 2026-10-21 audit of the entries the prompt carries

Part of the `library (loom/library/AGENT.md)` entry: [AGENT.md](AGENT.md) says what to do and which file holds what. Moved here verbatim from it.

## The 2026-10-21 audit of the entries the prompt carries

**The measurement the card was built on is wrong, so it is the first thing to correct.** `libraryContext()`
on this checkout is **18,408 B and 22 entry lines** (reproduced exactly, 2026-10-21). It splits:

    10,622 B  58%  the root `README.md` pasted whole, plus the two root paths and the section headings
     6,125 B  33%  the 22 DESCRIPTION lines  — 278 B each, NOT the card's "about 830 bytes each"
     1,659 B   9%  the 22 absolute PATHS, one line each

So **one entry costs about 350 B of block** (its description plus its path), and **58% of the block is one
file that is not an entry**. A deletion buys ~350 B; nothing about 22 × 830. If the block's SIZE is what
matters, the two levers are that pasted `README.md` (its measured sentences are pinned by
`tests/library_test.ts`, so it is a measurement, not an edit) and printing the system root once instead of
22 absolute FOLDER paths (~1.6 kB, a change to `subEntries`), neither of which is an entry.

**Measure it in the checkout the number was taken in**: the same tree read from a worktree is 391 B larger,
because the 22 absolute paths and the two root lines each carry 11 more characters — 18,761 B there against
18,370 B here after this audit, 18,799 against 18,408 before it, with identical descriptions.

**Method, and what it does not cover.** All 22 entry files were read and each one's checkable claims were
verified against this checkout — the file a body cites, the symbol, the flag, the test, the program beside
it, and (for the browser and web entries) this machine and a live fetch. Prose sentences that assert a
practice were judged, not measured. **The PERSONAL root was not audited entry by entry**: 404 folders /
**417 entry files**, and **none of them appear in the prompt block** — only the system tree is listed
(`loom/library.ts`, `subEntries`) — so none of the block's bytes are theirs. A mechanical pass over them
(cited loom paths that no longer exist) flagged 200 of 417, which is too noisy to be a verdict: many cite
sibling-repo and `relay` paths that were never in this repo. The personal entries this file already records as
refuted have a `CORRECTED <date>` header in their OWN body, which is where a reader meets it; one of them
still carried the refuted cure in its imperative lines, and that is fixed below.

The verdicts, entry by entry: [AGENT-audit-verdicts.md](AGENT-audit-verdicts.md).

**The one change outside this tree (personal root, rewritten and not deleted).**
`long-lived-processes-run-old-code` was told in a `CORRECTED 2026-10-20` header that its query-string cure is
refuted, and then still prescribed it in the body ("换一个进程 … 或换一个带查询串的 URL"). The imperative now
points at the refutation. Nothing was deleted there.

**The honest check on the deletes this audit did not make.** Nothing was deleted, so the check is that the
topics still land, run 2026-10-21 over both roots (`in: loom.libraries`) — an array of WORDS, not a phrase,
because an item with spaces in it is matched as a literal:
`["module","cached","url"]` → `a-module-imported-by-url-is-cached` first, `["compaction","deterministic"]`
→ `forcing-compaction` first, `["allowSh","mode","flag"]` → `modes-in-loom` first. A REWRITE is the one
verdict that can lose a topic silently, and that is why the live half (`allowSh`) leads the new description
rather than sitting in the commit.
