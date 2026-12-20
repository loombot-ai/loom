# loom/library/AGENT.md: where an edit belongs, the root README, and writing an entry

Part of the `library (loom/library/AGENT.md)` entry: [AGENT.md](AGENT.md) says what to do and which file holds what. Moved here verbatim from it.

## Which folders live here, and where an edit belongs (2026-12-11)

**THE TREE IS THE LIBRARY, AND THERE IS NO SECOND COPY.** Until 2026-12-11 a committed pin
(`library.pin.json`) made the public repo `loombot-ai/library` the one source of the ENTRY folders, fetched a
commit of it into a cache, and wrote its folders into this tree - which held only the folders that carry code
loom RUNS. The two copies had already drifted in nine files before the pin was written, and no gate could see
it, because neither copy was checked against the other.

Now: **edit an entry HERE**, in `loom/library/<entry>/`, and commit it. The public repo `loombot-ai/library`
is a PUBLICATION MIRROR of this tree - written by `deno task library:mirror` (run by `deno task push` after a
successful push), never read back - so a drift between the two cannot happen. Its README says so, and an edit
made there is overwritten.

- **Every entry folder is tracked.** `.gitignore` named them until this change; a fresh clone has the whole
  library, and needs no network, no cache and no first `sync`.
- **The bundle stages THIS TREE** (`tools/library_embed.ts` `stageLibrary`) and carries its own record,
  `loom/library/TREE.json` inside the tarball - every file's sha256 and one digest over them - which
  `verifyLibraryTree` recomputes from the unpacked bytes. It names no commit: the bytes are the record.
- **The public tree** is `loom/library/**` published as the mirror's `loom/**`, plus a generated `README.md`
  notice and a `PROVENANCE` naming the loom commit, the file list and the digest. `deno task library:mirror
  --dry` prints what would move; a publish of an unchanged tree writes nothing and exits 0; one commit per
  run; history is never rewritten; and it REFUSES when the mirror's record names a loom commit that is not an
  ancestor of HEAD, or when the mirror's bytes are not the ones its own record names.
- **A local experiment needs no publish at all**: put the entry in the personal root `~/.loom/library`, which
  every run reads and which is never published.

## Editing the root `README.md`

- **Its search sentence is pinned VERBATIM.** `tests/library_test.ts:417` holds it as the `ARM_LS` constant and
  the test at `:419` asserts the prompt line EQUALS it, with no `{{ROOTS}}`-style placeholder, no `grep -rils`
  and no `readLib`. **Rewording it is a new measurement, not an edit.** To add a trigger, change the sentence
  ABOVE it (the `Consult it before …` line), which is not measured — that is how the 2026-10-11 trigger was
  added (+41 bytes, `tests/library_test.ts` green). It was reworded once, deliberately, on 2026-10-19,
  because the sentence has to name what `search` can be pointed at AND its boundary.
- **The measurement behind it is `library-grep-measurement`** (personal library, 2026-09-27): a four-arm study,
  read-target 25/30 (arm a, no instruction) against 30/30 (b2, the grep sentence, and c, a `readLib({search})`
  prototype), pass 27/27 against 24/27, $0.254 against $0.173 a trial. Its DECISION — ship the grep sentence and
  build no search verb — is superseded: the tree ships `await search([...], { in: loom.libraries })` now, and
  the test above asserts the grep command is gone. Every address its evidence names is dead in this checkout:
  no branch matches `exp/libmeasure`, `git ls-tree eb3c560` answers `Not a valid object name`, and neither
  `tools/libmeasure/` nor `docs/tracking/findings/library-grep-measurement.md` exists. **The numbers stand as the
  record; the rig cannot be re-run from here.**

## Writing an entry, and where it goes

- The name is usually the folder's; **the description is the line that gets listed** and has to read as _when to
  read this_, not as a title; `as_of: YYYY-MM-DD` belongs on a fact about the world.
- **`keywords:` is the field for the word a READER would type**, and what it buys is RANK: `search` matches
  file TEXT literally, so RECALL was never the gap — the reader's word is not
  the prose's word (presence / heartbeat / liveness / 心跳 are one subject, and an entry about presence says
  only the first). The entry ranking weighs `name` (6) > `keywords` (4) > `description` and headings (3) >
  body (1), so the field is how the entry a word is ABOUT outranks an entry that mentions it in passing.
  `frontMatterList` (`loom/front_matter.ts`) reads a YAML block list, a flow list AND a comma-separated
  string; the comma form is ONE line that `deno fmt` leaves exactly as written, which is why this tree uses
  it.
- **ONLY INTERNAL REPETITION IS REFUSED** (owner's correction, 2026-11-07). A subject word MAY repeat the
  body's prose — that repetition is the whole point, and the stricter "a keyword must not appear in the body"
  never shipped and must not come back. Two guards, both in `keywordProblems` (`loom/library.ts`) through
  `frontMatterProblems`, so the suite (`tests/library_keywords_test.ts`) and the pre-commit tool
  (`tools/entry_front_matter.ts`) refuse the same thing: the same word twice inside the field, and a copy of
  the entry's own `name` — the name already ranks above every keyword, so a copy adds nothing, and an EXACT
  repeat never reaches the guard because `frontMatterList` folds it into one word. It is NOT in
  `FRONT_MATTER_FIELDS` — that list is the one-line fields, and a list reads back as `""` there. **Most
  entries get none**: a keyword every entry carries stops distinguishing anything.
- **A CJK keyword is ONE TOKEN on both sides**: `tokens()` (`loom/search.ts`)
  split on `[^a-z0-9]+`, so `心跳` tokenized to `[]` — `search(["心跳"])` found its rows and ranked none of
  them, while `search("心跳")` ranked them 5, 1, 1. The split is `[^\p{L}\p{N}]+` now, and a CJK word is
  never split into characters.
- **A run writes into the PERSONAL root (`~/.loom/library`), not into this tree.** This one is edited with the
  code, and a change here ships to every agent. The full statement of the two kinds and the layout rule is
  `loom/library/README.md` itself — read it before re-writing it.
- **When the thing a lesson was about has been fixed, the entry is DELETED**; a refutation belongs in the
  `AGENT.md` for the code it was about, with the dated evidence left where it is. That is what
  [AGENT-refuted.md](AGENT-refuted.md) is for.
