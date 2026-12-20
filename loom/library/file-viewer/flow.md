# file-viewer: the flow, as the owner described it

Part of the `file-viewer` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

## The flow, in Xiaohu's words (2026-09-25)

"User clicks Edit to go to edit mode, clicks Save to go back to viewer mode, and the agent is notified
automatically."

| the human does | what happens                                                                                          |
| -------------- | ----------------------------------------------------------------------------------------------------- |
| (nothing)      | VIEW mode, the default: markdown rendered, source in CodeMirror read-only, a PDF, an image            |
| **Edit**       | the SAME file becomes an editor in place: same CodeMirror, now editable; for markdown, the source     |
| **Save**       | writes the file, returns to VIEW mode (markdown shows its new rendering), and you get the save notice |
| Cmd/Ctrl-S     | writes and STAYS in edit mode — the mid-edit habit; a run of them is one notice per burst             |
| **Cancel**     | back to view; with unsaved changes it ASKS inline (Discard / Keep editing) — never a silent discard   |

In edit mode the header holds ONLY **Save** and **Cancel** — no hint line, no Close, and no menu. Save's
tooltip carries the Cmd/Ctrl-S fact; empty header spans take no room.

**THE HEADER IS THE TITLE + THE PATH + ONE MENU BUTTON, AND THE FACTS ARE THE ROW UNDER IT** (card
t20261020-181818-5573; Xiaohu's reason is visual: FOUR BUTTONS IS TOO MANY, and one menu is simpler to look
at). `#head1` is the first row and takes the whole line (`flex: 1 0 100%`); it holds `#title` (the file's
NAME, bold), `#path` (the dim path under it, one line cut at the LEFT — `direction: rtl`, the full path in
its tooltip) and `#actions`, which in view mode holds exactly one thing: a native `<details>` whose
`<summary>` is the menu button. `#path` is the span that GIVES WAY (`flex: 1 1 0`), so a long path can never
push the button off the row. The menu holds **Refresh**, **Edit** and **Close** — every one of them ALWAYS
there, DISABLED when it cannot act (`paint` in `src/app.js`) — and the look of the panel is
`shared/theme.ts`'s `.loom-menu`, not a page's own: ONE border on the panel, plain rows inside it, hover and
focus as the affordance. `tests/app_icon_test.ts` pins it, exactly as it pins `.loom-icons`.

Measured in real headless Chrome on 2026-10-21 (`loom.tmpdir/tree_rig.ts`, the loombot stand-in this file's
own recipe describes: the real `viewer_mcp.ts`, the real page bytes, the real `sandbox` attribute, a real
mouse click per step): the header is **85.1px — two rows — at the 420px panel, at 1000px and top-level at
390x844**, where the same header took THREE rows at 390 before the menu (144px of buttons is what left
`#meta` too narrow). **IT IS TWO ROWS FOR A SECOND REASON SINCE 2026-10-29**: the type/size/lines row went
— it answered nothing a reader asked — and the CRUMB moved up out of its own band into that slot, so the
header is the title row and the crumb's row and the page is 34px taller of content at 390x844 (measured in
real Chrome, both colour schemes, old page and new side by side: `test/browser-test/viewer_crumb_row.ts`,
which also pins that the title and the path did not move by a pixel). ONE EXCEPTION, and it is the trade this card chose: a READ-ONLY file in the 420px panel
is **123.9px, three rows**, because the reason sentence ("read-only: the agent showed this file with
readonly, so it is not for editing here.") is now ON the page and wraps inside `#meta`.

PDFs and images have no edit mode. Text that cannot be edited safely is still SHOWN, with the reason in the
meta group's `#noedit` line — not valid UTF-8 (saving would rewrite every byte that did not decode), or
**A FILE THAT CANNOT BE RENDERED AT ALL**, which is not shown: binary data, or anything past the 2 MiB cap,
answers the DOWNLOAD view instead — see "Back, and the download" in [back.md](back.md). (It used to be shown TRUNCATED, with
a banner saying how much was missing; that whole branch is gone.) **AND A FILE SHOWN `readonly` SAYS SO
TOO**, which reverses the 2026-10-01 rule ("no Edit button is enough"): the Edit item is inside a CLOSED
menu now, so its absence cannot be read off the header, and the `#noedit` line is what carries the reason in
every case that has one.
