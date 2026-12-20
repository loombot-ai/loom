---
name: modes-in-loom
description: Read before deleting or unifying a loom flag that makes one entry point behave two ways - eleven of round 1's twelve modes are FIXED (commits and replacements in the body) and only `allowSh` is still live, the one capability no container can outsource.
as_of: 2026-09-25
---

_Copied from `loom-hq/docs/tracking/findings/modes-in-loom.md` in the loom repo; the document's own headings, mode numbers, commits and measurements are unchanged._

# The modes in loom

**Before deleting or unifying a loom flag that makes one entry point behave two ways, check whether it was already settled: eleven of round 1's twelve modes are FIXED — [fixed.md](fixed.md) re-verifies every fix and its replacement, and the fixes themselves are in [fixed-1-3.md](fixed-1-3.md), [fixed-4-7.md](fixed-4-7.md), [fixed-8.md](fixed-8.md), [fixed-9.md](fixed-9.md) and [fixed-10-11.md](fixed-10-11.md). The one still live is mode 12, `allowSh`, the capability no container can outsource: [allowsh.md](allowsh.md).** What is left to unify, in order, is [ranked.md](ranked.md); the candidates that are not modes, each with its reason, are [excluded.md](excluded.md); how the sweep was done is [method.md](method.md). The audit's summary follows as it was written.

A MODE, per the standard set for this audit: one entry point that behaves qualitatively differently depending on a flag, an argument's presence, a config value, or hidden state — where a reader at the call site cannot predict which behaviour they get. The worked example is `wait()` before `ba56a26`.

**What I started from and what survived.** Mechanical sweep over `loom/` (excluding `tests/`, `gym/`, `tools/`, `docs/`): 60 boolean fields or parameters, 20 signatures with an optional parameter, 24 `x === undefined` / `!== undefined` presence checks, 8 `Deno.env.get` reads, 33 comments saying fall back / legacy / kept because. **12 survive the filter, 9 of them accidental and 3 essential.** The providers are the cleanest part of the tree: `openai.ts` and `factory.ts` have deliberately no env fallbacks and no defaults that change behaviour, and say so in prose. `wait()`, the thing that started this, is now genuinely single-mode — I checked the post-`ba56a26` body (`agent.ts:1567-1601` at `dbc76aa`), and the clamp is unconditional.

The 12 are in [fixed.md](fixed.md) and its parts and in [ranked.md](ranked.md), in report order = ranked order, most worth unifying first. Numbers 10-12 are ESSENTIAL and are ranked last deliberately rather than omitted. Mode 3 has since been re-judged ESSENTIAL on the evidence of its own fix (see "Fixed and removed from this list", [fixed.md](fixed.md)), so the standing split is 7 accidental and 5 essential: mode 9 was MOSTLY ESSENTIAL with one accidental edge, that edge is deleted (`1d64ba4`), and soft vs hard — what remains of it — was essential all along. Being ESSENTIAL is not a reason to leave an item alone: 11 was fixed WITHOUT removing its two behaviours — the three names became one pair — and 10 was fixed outright.

**Re-audit on `next`, 2026-09-25 (HEAD `b53625a`).** The Method section ([method.md](method.md)) was re-run over `loom/` and, this time, `loombot/` as well — the daemon has grown to 6,602 lines and several of the new candidates live there. Every item in the linked files was re-read in its current file and is cited by FILE AND SYMBOL rather than by line, because every line number this audit was filed with has moved at least once. What changed:

- **All eleven fixes still hold.** Each removed identifier is still gone from `loom/` and `loombot/` (table in "Fixed and removed"), and each replacement is where its entry says it is.
- **Mode 12 (`allowSh`) is still ESSENTIAL**, with more readers than it was filed with: seven read sites, not five. The first count missed `startWorker.shell` and the repl's `sh` binding. The binding reads the GRANT (`Deno.permissions.querySync`), not the flag, which strengthens the one property the entry praised.
- **The rest of the candidates the stack added are NOT modes**, and each has its reason under "Deliberately excluded" ([excluded.md](excluded.md)): MCP `data` from structuredContent or parsed text, image-only sends, the snapshot caps, the `from` field, the one-line stdin init, and `LOOM_PROD`. Two of them turned up defects that are not modes. They are filed in [simplification-opportunities.md](simplification-opportunities.md), whose ranking covers duplication in general: the session label ignores a request that carries an image (repro there), and `ChatMessage` is `Record<string, any>`, which is why nothing caught it.

---
