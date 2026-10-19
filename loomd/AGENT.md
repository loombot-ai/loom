---
name: loomd
description: Read before changing anything under loomd/ - the daemon's own pages and the 2026-10-15 client split that moved their sources to client/ and shared/, the committed page_assets.json, the status row and the panel notices, the doors and page tokens, pairing and accounts, the model/provider surface, its argv, and what to run before calling a change here done.
as_of: 2026-10-19
---

# `loomd/` - what a change here has to know

DRAFT IN PROGRESS (area 2 of the library move, 2026-10-19). The file is committed early on purpose:
the verdicts for the 42 personal-library entries filed about this area are being written into it as they
are verified, and an uncommitted draft survives nothing.

## The pages are a BUILD PRODUCT, and most of their sources are no longer in this directory

The 2026-10-15 client split moved the page sources out of `loomd/`. Verified 2026-10-19 against the tree:

| named by an entry as living here | where it is now |
| --- | --- |
| `loomd/web_page_html.ts` | `shared/web_page_html.ts` |
| `loomd/web_panel_css.ts` | `shared/web_panel_css.ts` |
| `loomd/web_shell_css.ts` | `shared/web_shell_css.ts` |
| `loomd/theme.ts` | `shared/theme.ts` (see the note below) |
| `loomd/web_page_js.ts`, `web_panel_js.ts`, `web_parser_js.ts` | `client/` - built into `loomd/page_assets.json` |

`loomd/web.ts` is the barrel the rest of the daemon imports through; it re-exports the shared sheets.

## The daemon's argv, the door, and the tests

(time TBD)

## Where the long form is

(time TBD)
