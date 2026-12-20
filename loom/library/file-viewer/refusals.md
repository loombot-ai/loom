# file-viewer: what it refuses, for the page and for you

Part of the `file-viewer` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

## What it refuses — for the page and for you alike

| the case                                                                 | what happens                                                                                        |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| `show` of a path outside `--root`                                        | refused (realpath on both sides, so `..` and a symlink out are the same answer)                     |
| binary, or past the 2 MiB cap, or a PDF/image too big for a registration | **NOT refused**: the DOWNLOAD frame, which states the reason and serves the bytes                   |
| a directory named to `show`                                              | shown, as its LISTING — a folder is a showable object                                               |
| a save to any path `show` did not serve EDITABLE                         | refused — another path, one shown `readonly`, one not editable. The app never picks a path          |
| the file changed on disk since it was shown                              | the SAVE is refused; the page offers **Reload from disk** or **Overwrite**, inline, and never picks |
| a save claiming a base this server never served                          | refused                                                                                             |
| a `#fragment` naming no heading in the file                              | refused — the ids of its markdown headings are the anchors, and nothing else is                     |

**AND NOTHING ABOUT A PAGE'S OWN STATE IS IN THAT TABLE** (2026-10-20). Your `show` is never refused because
a page holds unsaved edits, and a Close is never refused on another page's behalf: what is open or typed in
one page is a fact about THAT page, and it gates nothing — not another page's action, not yours
(`building-a-loom-app/README.md`, the page contract, rule 6). Two rows used to be here, and they were one
disease: with several pages open, one tab's buffer turned your `show` away for ALL of them, and a page that
had crashed without saying `gone` turned it away for ever, in a sentence that told you to ask somebody who
was not there. Nothing was being protected either — that text is also a localStorage DRAFT, offered back on
the next show.

What happens instead: **the show LANDS**. Every page draws it, and a page holding a buffer keeps that text,
says in its status line that the agent showed another file, and opens it when the person is done (the Save
button, or Cancel) — see "Unsaved changes are visible" in [README.md](README.md). Your tool result names who is holding
something, so you know why the page in front of you still shows the old file:

    showing b.md (…) — version 3. The human can Edit it; you are told when they save. A page holds UNSAVED
    changes to a.md (for 12s): it keeps them, and shows this when the human is done.

The ONE case with nothing to push is a `show` of the file already on the page, unsaved and not `readonly`:
there the frame would carry the DISK text, so the view moves (an optional `line` included) and the human's
edits stay, which is what that result says.

**A REFUSAL IS WRITTEN TWICE, because it has two readers** (t20261009-201706-c56d). You read the tool
result and can run `ls`, call show again, copy a file into the workspace or restart the app with another
`--root`; the HUMAN reads the page's status line verbatim, and a click on a broken markdown link lands
there — so "Check the path with `ls` and call show again" would be shown to somebody who cannot. Each
refusal therefore carries a human sentence as well (`Refused.human` in `files.ts`), and the boundary that
hands it over picks the voice: the tool result gets yours, and every `error`/`save_refused` frame gets
theirs. What the human is told is shorter and never names a verb they do not have.

Saves are atomic: a temp file in the same directory, the original's mode, then `rename`.
