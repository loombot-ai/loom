---
name: markdown
description: "Read before changing loom/markdown/parse.js or any of the three outputs that walk it — where indentation becomes depth (once), why no renderer may compare two items' indents, the wrapped-paragraph case that must NOT become a sub-item, and the non-renderer walker in loom/shown.ts that nesting silently broke."
as_of: 2026-10-22
---

# The one markdown parser

Three outputs walk this tree and **none of them parses**: the TUI (`loom/cli/markdown.ts`, ANSI), the file
viewer (`loom/library/file-viewer/render.ts`, escaped HTML) and loombot's page (`client/markdown.js`, DOM
nodes). Change the tree here, or change what one output does with it — never give an output its own reading
of the source.

## Indentation is depth, and it is read HERE, once

`nestItems` (beside `parse`) turns one list's items into a tree: an item is a child of the last item it is
more indented than, and a stack does that in one pass. An item's sub-list is `item.items`.

**No output may compare two items' indents.** On 2026-10-22 a three-level outline written with `1.` on every
sub-item arrived as SEVENTEEN SIBLINGS: the item loop recorded each item's indent, nothing compared them, and
each output drew a flat list. The file viewer numbered them 1..17 across three authored groups (measured in
Chrome: every item at `left: 52px`, no list inside any `li`), and the TUI, which _did_ keep the source's
indent, still numbered 1..17. The fix was this one function plus a four-line recursion per output; a renderer
with its own indent comparison is the bug coming back.

Two traps that came with it:

- **A wrapped paragraph is NOT a sub-item.** An indented line with no marker never reaches `nestItems`: the
  item loop's continuation rule takes it as the item's inline text, because `startsBlock` counts only an ITEM
  marker as a block start. Anything else written under an item (a fence, a heading, a quote, a table, a list
  of the OTHER kind) ends the list and becomes a block at the left margin.
- **EVERY WALKER OF THE TREE, not just the renderers.** `loom/shown.ts` collects the images a reply shows; a
  walk that read only a block's own `items` silently stopped attaching an image pasted in a sub-item — the
  page draws the literal markdown and the log says nothing. That one has its own test in
  `tests/sessions_test.ts` (`shown: an image in a NESTED list item is still snapshotted`).

## What indents a nested list in the browser

Nothing in this repo. `loom/library/file-viewer/page/index.html` has **no `ul`/`ol` rule at all** (the page's
CSS is inline there — there is no `.css` file to grep, which is why `grep 'ul ul|list-style' page/*.css`
returns nothing and proves nothing). The step is the UA stylesheet's `ol { padding-left: 40px }`, applied
once per level because each nested list is INSIDE its parent's `<li>`: measured 52 / 92 / 132px.

## The numbers

CommonMark numbers a list from its FIRST item and ignores every number after it, so a list written all `1.`
draws 1..n. That is what the author of a closed `1.` list means, and it is a settled decision (Xiaohu,
2026-10-12, written out in `client/markdown.js`). It now applies **per level**: each nested list restarts at 1,
where reading the list flat continued the outer count to 17.

## Proof

`tests/markdown_parse_test.ts` (the tree: nesting, and the wrapped paragraph that must not become one),
`tests/file_viewer_render_test.ts` and `tests/web_markdown_test.ts` (HTML and DOM: a list inside the parent
`li`, numbering per level), `tests/markdown_test.ts` (the terminal: restarts at 1, keeps the source indent),
and a real-Chrome measurement of the page: `test/browser-test/evidence-nested-list/` — `nested_list_rig.js`
with `before-`/`after-nested-view-top900.png` and `measure-{before,after}.json`.
