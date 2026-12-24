# file-viewer: what it refuses, for the page and for you

Part of the `file-viewer` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

## What it refuses — for the page and for you alike

| the case                                                                 | what happens                                                                                    |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| `show` of a path outside `--root`                                        | refused (realpath on both sides, so `..` and a symlink out are the same answer)                 |
| binary, or past the 2 MiB cap, or a PDF/image too big for a registration | **NOT refused**: the DOWNLOAD frame, which states the reason and serves the bytes               |
| a directory named to `show`                                              | shown, as its LISTING — a folder is a showable object                                           |
| an `edit` to any path `show` did not serve EDITABLE                      | refused — another path, one shown `readonly`, one not editable. The app never picks a path      |
| an `edit` at a version that is not the one on show                       | NOT written: that page is sent the current `text` and re-syncs to it (its keystroke is dropped) |
| a `#fragment` naming no heading in the file                              | refused — the ids of its markdown headings are the anchors, and nothing else is                 |

**AND NOTHING ABOUT A PAGE'S OWN STATE IS IN THAT TABLE** (2026-10-20). Your `show` is never refused on a
page's behalf, and a Close is never refused on another page's behalf: what is open in one page is a fact about
THAT page, and it gates nothing — not another page's action, not yours (`building-a-loom-app/README.md`, the
page contract, rule 6). What a page typed is in the file already. **The show LANDS**: every page draws it.

**A REFUSAL IS WRITTEN TWICE, because it has two readers** (t20261009-201706-c56d). You read the tool
result and can run `ls`, call show again, copy a file into the workspace or restart the app with another
`--root`; the HUMAN reads the page's status line verbatim, and a click on a broken markdown link lands
there — so "Check the path with `ls` and call show again" would be shown to somebody who cannot. Each
refusal therefore carries a human sentence as well (`Refused.human` in `files.ts`), and the boundary that
hands it over picks the voice: the tool result gets yours, and every `error` frame gets
theirs. What the human is told is shorter and never names a verb they do not have.

Edits are written atomically: a temp file in the same directory, the original's mode, then `rename`.
