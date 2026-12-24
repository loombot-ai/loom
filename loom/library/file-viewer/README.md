---
name: file-viewer
description: "Read when someone asks to SEE or EDIT a file — or a FOLDER — on screen in the loom web UI (\"show me <file>\", \"let me edit <file>\") rather than in the transcript: markdown rendered, code highlighted, a PDF, an image, and a folder as its listing, click-through built in; text is editable, written through to the file as they type, and kept up to date when the file changes on disk. A picture in your reply needs none of this: `![alt](path)`."
as_of: "2026-12-24"
---

# `viewer`: the file is on the page, and the human edits the file itself

**Start `viewer_mcp.ts` and call `show({ path })` (commands below) — it puts the file or folder on the human's panel and they can edit it; what they type is written to the file as they type, so the file is always current — `read` it again before you `edit` it. A change on disk (yours, git, a build) reaches the page by itself. `getView()` says what is on show. For an image in your reply, skip the viewer.** What the person asked for is [flow.md](flow.md). Before changing the viewer, read the file for the part you touch: file vs folder views, highlighting and long lines — [views-and-rendering.md](views-and-rendering.md); Back, history and reload — [back.md](back.md) and [history-audit.md](history-audit.md); opening anything and the download — [opens-and-download.md](opens-and-download.md); the crumb — [crumb.md](crumb.md); what it refuses — [refusals.md](refusals.md); the last read across a reload, the byte budget and colours — [reload-bytes-and-colours.md](reload-bytes-and-colours.md); the files here and the PDF panel — [files-and-pdf.md](files-and-pdf.md); the build — [build.md](build.md); the page/server protocol — [protocol.md](protocol.md); markdown links — [links.md](links.md); pictures in a document and the deleted 'nobody is looking' notice — [pictures-and-notice.md](pictures-and-notice.md); the proof — [proof.md](proof.md).

    await startWorker.mcp("viewer", "deno", ["run", "-A", "<this dir>/viewer_mcp.ts", "--root", Deno.cwd()])
    await workers.viewer.show({ path: "loom/session.ts" })              // editable: the human sees Edit
    await workers.viewer.show({ path: "docs/plan.md", readonly: true }) // no Edit, edits refused
    await workers.viewer.show({ path: "main.tex", line: 40 })           // scrolled to line 40
    await workers.viewer.show({ path: "docs" })                         // the FOLDER: its listing, click-through
    await workers.viewer.getView()                                      // what is on show now, and its version

The tab is already there (loombot registered the page when the server started); `show` puts the file — or the
folder, as its listing — on it and REVEALS the panel, and the result line carries the URL. `show` again and
the page swaps; `stopWorker("viewer")` and the app is gone from the tab strip, because an app lives exactly
as long as its MCP server (`tracking:apps-register-themselves`).

**For an IMAGE in your reply, skip the viewer**: `![alt](path)` is drawn full size in your lane of loombot's
page, snapshotted as the reply lands. The viewer shows an image too, but it is for a file the human should
READ or EDIT. (`read(path)` is the other direction: a file in front of YOU, never the human.)

## The file is the one copy

Nothing has to be saved. While the human edits, what they type is written to the file (debounced ~250 ms, atomic:
temp + rename), so the disk is always what they see — and anything you read of that file a minute ago may be
stale: **read it again before you edit it**. Your own `edit(path, old, new)` refuses an `old` that is not in
the file any more instead of overwriting their text. Half-typed content is on disk while they type, so a
build or a test watching that file sees it.

Whatever is on show is KEPT UP TO DATE: when you (or git, or a build) change the shown file, the shown folder,
a read-only file, a PDF or an image, the page follows by itself — no second `show` needed. A write of yours
and a keystroke of theirs landing in the same moment can overwrite each other; the last write wins.

`getView()` answers what is on show now — path, kind, lines, editable or read-only, and its version (1 at
show, one more per edit, change on disk or show of it again) — or `nothing is shown`. It is the answer when a long conversation
or a resume has lost what you showed.

## What you are told, and what to do about it

    notifications/app/closed  the human pressed CLOSE: {by: "user", reason} — the tab is gone and the server
                              exits; the next `show` needs the viewer started again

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
