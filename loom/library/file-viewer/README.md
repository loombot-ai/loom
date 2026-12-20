---
name: file-viewer
description: "Read when someone asks to SEE or EDIT a file — or a FOLDER — on screen in the loom web UI (\"show me <file>\", \"let me edit <file>\") rather than in the transcript: markdown rendered, code highlighted, a PDF, an image, and a folder as its listing, click-through built in; text is editable and you hear when they save. A picture in your reply needs none of this: `![alt](path)`."
as_of: "2026-11-18"
---

# `viewer`: one tool, the file is on the page, and the human can edit it

**Start `viewer_mcp.ts` and call `show({ path })` (commands below) — it puts the file or folder on the human's panel and they can edit it; you are told when they save. After you change a file the page is showing, `show` it again. For an image in your reply, skip the viewer.** What the person asked for is [flow.md](flow.md). Before changing the viewer, read the file for the part you touch: file vs folder views, highlighting and long lines — [views-and-rendering.md](views-and-rendering.md); Back, history and reload — [back.md](back.md) and [history-audit.md](history-audit.md); opening anything, the download and saving — [opens-and-download.md](opens-and-download.md); the crumb — [crumb.md](crumb.md); what it refuses — [refusals.md](refusals.md); the last read across a reload, the byte budget and colours — [reload-bytes-and-colours.md](reload-bytes-and-colours.md); the files here and the PDF panel — [files-and-pdf.md](files-and-pdf.md); the build — [build.md](build.md); the page/server protocol — [protocol.md](protocol.md); markdown links — [links.md](links.md); pictures in a document and the deleted 'nobody is looking' notice — [pictures-and-notice.md](pictures-and-notice.md); the proof — [proof.md](proof.md).

    await startWorker.mcp("viewer", "deno", ["run", "-A", "<this dir>/viewer_mcp.ts", "--root", Deno.cwd()])
    await workers.viewer.show({ path: "loom/session.ts" })              // editable: the human sees Edit
    await workers.viewer.show({ path: "docs/plan.md", readonly: true }) // no Edit, saves refused
    await workers.viewer.show({ path: "main.tex", line: 40 })           // scrolled to line 40
    await workers.viewer.show({ path: "docs" })                         // the FOLDER: its listing, click-through

The tab is already there (loombot registered the page when the server started); `show` puts the file — or the
folder, as its listing — on it and REVEALS the panel, and the result line carries the URL. `show` again and
the page swaps; `stopWorker("viewer")` and the app is gone from the tab strip, because an app lives exactly
as long as its MCP server (`tracking:apps-register-themselves`).

**For an IMAGE in your reply, skip the viewer**: `![alt](path)` is drawn full size in your lane of loombot's
page, snapshotted as the reply lands. The viewer shows an image too, but it is for a file the human should
READ or EDIT. (`read(path)` is the other direction: a file in front of YOU, never the human.)

## What you are told, and what to do about it

    notifications/app/saved   the human SAVED a file: its path, +/- lines, the line count now
    notifications/app/closed  the human pressed CLOSE: {by: "user", reason, file, unsaved} — the tab is
                              gone and the server exits; `unsaved` names a file ANOTHER page held unsaved
                              edits to at that moment (its browser keeps them as a draft), else null

Pressing **Save** sends it at once; Cmd/Ctrl-S saves within 3s of each other are one notice
(`--save-notice-ms` changes the window, `--no-save-notice` turns it off). **It costs a turn**: an idle
interactive root is woken by it. That is the point — **anything you read of that file before the notice is
stale; re-read it before you write it**, or your write undoes theirs.

## Unsaved changes are visible, and survive the panel going away

A `●` beside the path and `(unsaved)` on the fact line, while the buffer differs from the file — the page's
own state, drawn by the page (the title and loombot's tab strip say the file's name and nothing else since
2026-10-27, card 1325: nothing is reported to the server).

A standalone tab asks before leaving (`beforeunload`). **The panel frame cannot ask** — loombot's iframe
sandbox has no `allow-modals` — so the page keeps a DRAFT in localStorage while dirty, and showing the file
again offers **Restore** (in edit mode, on the base it was made against, so a file that moved since is a
conflict you are shown) or **Discard**. The key is `app:<workspace>:viewer:draft:<path>` — the per-app
prefix, never `loom.`, which is loombot's own (`loom-hq/docs/tracking/features/open/apps-for-non-trivial-uis.md`, G).
A failed draft write is SAID on the page.

## After you change a file the page is showing, SHOW IT AGAIN

**The page is not watching anything.** It holds the `text` from the last `show` frame it was sent, and the
only other refresh is the human pressing "Reload from disk" after a refused save. So when you edit a file
the viewer is showing (a write, an edit, a script), **the page still has the OLD bytes** — and if you then
say "the viewer is up to date", you have made a claim about a page you cannot see, and it is false.

**Call `show` again in the SAME call as the edit.** For a file you can read back, prove it in this order:
read it from disk and list the headings (or the line) you expect ⇒ then `show` ⇒ then say it is updated.
Both, in that order — that is the one sequence that makes the sentence true.

Measured 2026-10-13: an agent edited a design doc it had shown, told the human it was updated, and the
human answered "app 上的内容没有更新". `show` is idempotent and cheap; a false claim is neither.

## Two things that are awkward, and a reader should know before editing

1. **The channel comes from the OTHER library entry.** `../building-a-loom-app/channel.ts` is the app
   channel protocol — registration and its `reveal` flag, the player socket, the clean-close redial, the
   retry ladder, the log, the unmount — shared with `app_mcp.ts`, so a protocol change is one edit
   (2026-09-25, `tracking:one-channel-two-apps`). This file copied ~120 lines of it until then, which is
   what made the same fix land twice three times in one evening. What it costs, and it is the awkward part:
   **this folder is no longer copyable on its own** — mount the viewer from the library where it stands, or
   take `channel.ts` with it.
2. **A PDF does not render in the panel in Chrome, and no change to this app can make it.** See the
   section below; it is the one thing the app promises that it cannot always deliver.
