# Card t20261024-110104-aa28 — the settings close, measured in real browsers (third report)

## The cause

The close he presses was never the branch that was fixed. The settings door is an anchor to `#settings`,
so pressing it opens the sheet with a FRAGMENT, and closing dropped that fragment with `location.hash = ""`.
Writing the empty fragment is a navigation to it, and the browser answers an empty fragment by scrolling the
document to its beginning — no load, no rebuild, just the scroll. Both earlier fixes (31b4f78, 951df19) only
rewrote the settings-ADDRESS branch, which a person who presses the button never walks.

The grey button is the same close. `closesDrawer` marks every sidebar link a reader presses `.current`
(`#panel .open.current` — `--dim`, opacity .55, the grey), and its own contract says the arriving document
takes the mark back. An in-page close arrives nowhere, so the door stayed grey until the next real load.

The picker question is the third face of the same close: on a settings PLACE (`/settings`, which both homes
serve now) the close pushed `platform.appAddress()` — on the machine `/`, the PICKER (4a428cc), not the
conversation the person was reading.

## The numbers (headless Chrome over CDP, card rig)

Machine home — loomd of this tree, own workdir/HOME, canned model, a real session:

| step                        | before (main, e45e30c)                                                         | after (this tree)                                               |
| --------------------------- | ------------------------------------------------------------------------------ | --------------------------------------------------------------- |
| scrolled conversation r0    | scrollY 1209 of 2109, door rgb(221,221,238) cls `open`                         | same                                                            |
| open (r1)                   | scrollY 1209 kept; sheet `viewscrim`; door marked `.current`, rgb(102,102,119) | same mark (the place IS open)                                   |
| close (r2)                  | **scrollY 0**; href `/a/<id>#`; door still `.current` rgb(102,102,119) — grey  | **scrollY 1209**; href `/a/<id>`; door `open`, rgb(221,221,238) |
| frameNavigated (open+close) | 0 document loads                                                               | 0                                                               |
| transcript top node         | same node (tagged, survived)                                                   | same node                                                       |
| sockets                     | 1 (no rebuild)                                                                 | 1                                                               |

Machine home — the settings PLACE (`/settings`, arrived as an address, sheet open):

|             | before                                                          | after                                                                       |
| ----------- | --------------------------------------------------------------- | --------------------------------------------------------------------------- |
| close (r4c) | with 951df19 live the close pushed `/` (the picker), welcome up | **href `/a/<id>`, welcome hidden, transcript on screen — the conversation** |

Relay home — the deployed edge (`relay.loombot.ai/s/<id>`, run.sh rig, real tunnel):

- The edge was REDEPLOYED while this card was open: it now serves `session.9daf921fb340c2ed.js` (the card's
  `3f4594620ad7abeb` is gone), whose fragment branch is already `pushState(pathname+search)` — a parallel
  lane landed 8e32d20 + loom-hq b15ea09 this morning, and the deployed close measures green: scrollY 2071 →
  2071, door unmarked, 0 document loads. Xiaohu's third report predates that redeploy.
- This tree's script substituted into the same document (`--settings-tree`): green as well — scrollY 399 →
  399, door `open`/rgb(221,221,238)/opacity 1/pointer-events auto, top node the same, 0 loads.

## The fix (this tree, on top of main's 8e32d20)

1. The fragment close (`client/panel.js` `settingsViewClose`) is `history.pushState(null, "",
   location.pathname + location.search)` + `settingsShut()` — the address changes, nobody scrolls, the
   history shape is what the fragment navigation left, so Back still reopens the sheet. SAME AS MAIN.
2. The door's `.current` mark is the address's mirror: `settingsOpenNow` adds it, `settingsShut` removes it.
   SAME AS MAIN (8e32d20).
3. **The settings PLACE closes onto the conversation (new here).** The close looks at the page's rows, takes
   the TOP row (the most recent session — `panelPlace` puts the newest first), and makes the exact move
   pressing that row makes: `sessionGo(id)` — a new seam, `setSessionGo(switchTo)` registered by
   `client/conversation.js` beside `setPanelTurn`, because `switchTo` lives on the other side of the import.
   Fallback, when there is no row or no switch: the app's own address, pushed. This answers acceptance #5:
   closing a settings place on the machine returns to the conversation, not to the picker.
4. `tests/settings_sheet_test.ts` — the PLACE-close arm now states the new property (fallback pinned in the
   rig; the conversation-return is browser-measured, because a rig that modelled a conversation would be
   asserting the model). The fragment/grey arms came with main's 8e32d20.
5. `loomd/page_assets.json` rebuilt (`deno task pages:build`).

## Gates

- `deno fmt --check`, `deno lint`, `deno task typecheck`: clean (619/497 files).
- `deno test -A` on the touched files' suites: settings_sheet_test.ts, loomd_page_assets_test.ts,
  web_test.ts, client_build_test.ts — 65 passed, 0 failed.

## The press-list

    # machine home, before/after numbers (the card rig; takes ~70s each)
    deno run -A <tmp>/settings_scroll_local.ts --checkout <tree> --rig /tmp/rig-set-X --evidence /tmp/rig-set-X/evidence
      (the script: session with 6+ long turns, scroll to bottom, press #provbtn, press #viewclose, then
       navigate /settings, press #provbtn, press #viewclose; readings at each step + screenshots)

    # relay home, deployed bytes, and this tree's bytes in the deployed document's place
    test/browser-test/run.sh --port 7799 --settings-probe --rig /tmp/rig-ss-a --evidence /tmp/rig-ss-a/evidence --keep
    test/browser-test/run.sh --port 7799 --settings-probe --settings-tree --rig /tmp/rig-ss-b --evidence /tmp/rig-ss-b/evidence --keep

    # the unit rig
    deno test -A tests/settings_sheet_test.ts

Evidence kept: /tmp/rig-set-before, /tmp/rig-set-after2, /tmp/rig-set-final (machine home reports +
screenshots), /tmp/rig-ss-before, /tmp/rig-ss-after (relay home reports, real tunnel, machine unbound again).

## What the deployed edge still owes

The deployed edge bundle has the fragment fix (b15ea09) but NOT the PLACE fix: its close on `/settings` still
pushes `appAddress` = `/client/`, the picker. This tree's client/ is what carries the fix; rebuilding the
edge bundle from it closes the gap. No deploy was made from here, per the brief.
