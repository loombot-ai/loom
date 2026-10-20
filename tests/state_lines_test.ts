// The DEFINITION of a state line, pinned - because the count is the whole deliverable of card
// t20261020-033331-46a8, and a classifier that quietly stops classifying looks exactly like a tree
// with nothing wrong in it.
//
// EVERY CASE BELOW IS A REAL LINE OUT OF loom-hq's `docs/tracking/` on 2026-10-20, not an invented
// spelling: the tool's numbers for that tree are quoted in `tools/AGENT.md`, so the four spellings it
// has to survive are the four that tree writes, and the two it must NOT count are the two that would
// make the number meaningless (a heading about mutable state, and a merged/ doc's own history).

import { assert, assertEquals } from "@std/assert";
import { classify, otherStatusLines, primaryWord, sections } from "../tools/state_lines.ts";

/** One file's worth of text, through the real classifier. */
function verdict(rel: string, body: string): string {
  return classify(rel, "# T\n\n## State\n\n" + body + "\n")[0].verdict;
}

Deno.test("state_lines: the spellings of a state line, and the ones that are not one", () => {
  // 1. The dominant form: a `## State` heading with the word in the first paragraph of the section.
  const a = sections(
    "# T\n\n## State\n\n**MERGED 2026-09-22 - `0d9a5bf`.** All five changes ...\n",
  );
  assertEquals(a.length, 1);
  assertEquals(primaryWord(a[0].value), "MERGED");

  // 2. The word ON the heading itself -
  // `features/merged/mcp-notifications-and-shell-workers.md:3` writes exactly this.
  const b = sections(
    "# T\n\n## State: MERGED (2026-09-20), with one operational step outstanding\n\nBoth halves ...\n",
  );
  assertEquals(b.length, 1);
  assertEquals(b[0].value, "MERGED (2026-09-20), with one operational step outstanding");
  assertEquals(primaryWord(b[0].value), "MERGED");

  // 3. NOT a state line: the heading's remainder is prose, so the heading is about something else.
  // `findings/design-review-2026-09-25.md:99` is `## State and identity`, and its first bullet is
  // `FIXED - workspace ids were reused`; counting that as a status would be a pure false positive.
  assertEquals(
    sections("# T\n\n## State and identity\n\n- **FIXED - ids were reused**\n").length,
    0,
  );
  assertEquals(sections("# T\n\n## State outside the workdir\n\nx\n").length, 0);
  assertEquals(
    sections("# T\n\n# Status while it was held back: built, NOT merged\n\nx\n").length,
    0,
  );

  // 4. A heading whose VALUE is not a status is found and reports no word, which is the bucket - not
  // the contradiction list: `features/open/one-library-and-sessions-...md:323`.
  const c = sections("# T\n\n### STATE: WHAT THE APP DECIDES\n\nSPLIT IT - and the split is ...\n");
  assertEquals(c.length, 1);
  assertEquals(primaryWord(c[0].value), null);

  // 5. The fifth spelling, which is NOT a heading and IS excluded by the definition: the five
  // `findings/` files that write `STATE: DONE 2026-09-27` on a plain line. They are COUNTED, in
  // `otherStatusLines`, wherever the definition is being argued with - never silently dropped.
  assertEquals(
    otherStatusLines("# T\n\nSTATE: DONE 2026-09-27, an EXPERIMENT on branch `x`\n"),
    ["STATE: DONE 2026-09-27, an EXPERIMENT on branch `x`"],
  );
  assertEquals(sections("# T\n\nSTATE: DONE 2026-09-27\n").length, 0);

  // 6. A status word followed by a lower-case word is PROSE, not an assertion:
  // `features/open/closing-an-app.md` says it is "Built on `feat/app-close-buttons`, awaiting Xiaohu's
  // gate" and it is RIGHT about being open. The BUILT still comes back through `words`.
  assertEquals(
    primaryWord("Built on `feat/app-close-buttons` (2026-09-29), awaiting the gate."),
    null,
  );
  const e = classify(
    "features/open/closing-an-app.md",
    "## State\n\nBuilt on `x`, awaiting the gate.\n",
  );
  assert(
    e[0].words.includes("BUILT"),
    "the word must still be visible, as a review row: " + e[0].words,
  );
  assertEquals(e[0].verdict, "review");
});

Deno.test("state_lines: the folder decides the verdict, and findings/ decides nothing", () => {
  // A folder named after a status, and the line naming a different one: the census, and nothing more.
  assertEquals(
    verdict("features/open/dev-only-remote-restart.md", "**BUILT - shipped 2026-10-03.**"),
    "CONTRADICTION",
  );
  assertEquals(
    verdict("bugs/merged/compaction-durable-half-eats-the-ttl.md", "**OPEN, and a REGRESSION**"),
    "CONTRADICTION",
  );
  assertEquals(
    verdict("features/open/packaging-and-release.md", "**RELEASED - v0.1.0 is public.**"),
    "CONTRADICTION",
  );

  // ... and the same words where they agree.
  assertEquals(
    verdict("features/merged/search-verb.md", "**MERGED 2026-09-27 - `1a2b3c`.**"),
    "agree",
  );
  assertEquals(verdict("features/open/launch-checklist.md", "**OPEN, 2026-10-01.**"), "agree");

  // "Open, deferred, small." asserts BOTH and the folder picks one of them.
  assertEquals(
    verdict("features/deferred/loom-records-no-cost.md", "Open, deferred, small. 2026-09-21"),
    "agree",
  );

  // A merged/ doc's own history is not a claim. `bugs/merged/library-roots-collide-...md` says
  // "MERGED 2026-09-21 - `724d5b7`. Was: open, small" and the guard in loom-hq pins this exact shape
  // with a fixture, because bare "open" was REJECTED from its vocabulary on this evidence.
  const hist = verdict(
    "bugs/merged/library-roots-collide-when-workdir-is-home.md",
    "**MERGED 2026-09-21 - `724d5b7`.** Was: open, small",
  );
  assert(hist !== "CONTRADICTION", "a pre-merge record must never be a contradiction: " + hist);

  // `findings/` is named by NO rule in `docs/tracking/README.md` - measured 2026-10-20, `git log
  // -S findings -- docs/tracking/README.md` is EMPTY - so a status word there contradicts a folder
  // that makes no claim. A separate verdict, never folded into the contradictions.
  assertEquals(
    verdict("findings/community-before-product.md", "**OPEN, 2026-10-02.**"),
    "no-folder-status",
  );
  assertEquals(
    verdict(
      "findings/local-first-or-hosted-dev-boxes.md",
      "**WHAT WE SELL, answered 2026-10-01:**",
    ),
    "no-status-word",
  );
  // and a file with no state heading at all produces no row rather than a guess
  assertEquals(classify("findings/prompt-cache.md", "# T\n\nSTATE: BUILT 2026-09-27.\n").length, 0);
});
