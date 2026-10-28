# The composer, measured: before and after the grid shell (card t20261028-043441-1e6c)

`before` is `adc814d` — the base this branch was rebased onto — and `after` is the grid shell. Both runs are
`test/browser-test/composer_jump_rig.ts`: the real page bytes (PAGE + the real session bundle) in headless
Chrome over CDP at 390x844, a synthetic stream growing the transcript, and the toolbar emulated with
`Emulation.setDeviceMetricsOverride` (with a drivable `visualViewport` for a keyboard a layout viewport does
not report). The rig calls the page's OWN reader functions — exposed inside the module seam — so one rig asks
both trees the same question.

    deno run -A --config <tree>/deno.json test/browser-test/composer_jump_rig.ts <tree> <out.json>

## What the columns mean

    scrollY      the DOCUMENT's scroll offset — the thing iOS Safari watches to collapse or expand its
                 toolbars. Nothing in this page should ever make it non-zero.
    docOverflow  scrollingElement.scrollHeight - clientHeight: how much document there is to scroll.
    #log ...     the transcript's own scrollTop / scrollHeight / clientHeight.
    overlap      the transcript's box bottom MINUS the composer's box top: positive means the composer's box
                 is painted OVER the transcript's, which is what a fixed bar above a scrolling document always
                 is, and what a grid row cannot be.
    gap          the composer's top minus the last message's bottom: positive means air between them.

## The answers

| question                                        | before (fixed bar, document scrolls)            | after (grid shell)                    |
| ----------------------------------------------- | ----------------------------------------------- | ------------------------------------- |
| document scroll while 22 chunks stream          | scrollY 0 -> **1040**, 27 page scrolls          | **0 at all 38 steps**, 0 page scrolls |
| the document's scrollable overflow              | 0 -> **1288**                                   | **0 at all 38 steps**                 |
| document scroll events / the transcript's own   | 8 / **0**                                       | 0 / **7**                             |
| the transcript's own scrollTop                  | 0 at every step                                 | 0 -> **1032**                         |
| the composer's box overlapping the transcript's | **+90** at rest, up to **+498** at the keyboard | **0 at every step**                   |
| gap at the edge                                 | +24 (the band's leftover)                       | +16 (the log's own padding)           |
| room reserved under the transcript              | 114px (`writeBand`)                             | none                                  |
| the composer's own position                     | fixed                                           | static (the shell's 3rd row)          |

**AND THE CAUSE OF THE JUMP, in the page's own terms.** `keysAreUp()` reads any drop over 100px as a
keyboard, and a toolbar expanding is 144px on this viewport — so in BOTH trees the bottom-follow stands down
while the viewport is short and the last lines sit out of view until the next chunk arrives. That is the
a7de/fac6 gate and it is unchanged here; it shows in both tables as the negative `gap` rows around a viewport
change. What the shell changes is that the toolbar no longer TRANSITIONS, because there is no document to
scroll, and that when a viewport change does happen the transcript is CLIPPED by its own box instead of being
painted over by an opaque one.

## before — main @ adc814d

| step                                        | scrollY | docOverflow | #log top/height/view | bar      | logBottom | overlap | gap  |
| ------------------------------------------- | ------- | ----------- | -------------------- | -------- | --------- | ------- | ---- |
| base · as loaded                            | 0       | 0           | 0/130/130            | 754..844 | 172       | -582    | null |
| A-stream · chunk 1 (followed)               | 0       | 0           | 0/218/218            | 754..844 | 260       | -494    | 608  |
| A-stream · chunk 2 (followed)               | 0       | 0           | 0/290/290            | 754..844 | 332       | -422    | 536  |
| A-stream · chunk 3 (followed)               | 0       | 0           | 0/362/362            | 754..844 | 404       | -350    | 464  |
| A-stream · chunk 4 (followed)               | 0       | 0           | 0/450/450            | 754..844 | 492       | -262    | 376  |
| A-stream · chunk 5 (followed)               | 0       | 0           | 0/522/522            | 754..844 | 564       | -190    | 304  |
| A-stream · chunk 6 (followed)               | 0       | 0           | 0/594/594            | 754..844 | 636       | -118    | 232  |
| A-stream · chunk 7 (followed)               | 0       | 0           | 0/682/682            | 754..844 | 724       | -30     | 144  |
| A-stream · chunk 8 (followed)               | 0       | 0           | 0/754/754            | 754..844 | 796       | 42      | 72   |
| A-stream · chunk 9 (followed)               | 24      | 24          | 0/826/826            | 754..844 | 844       | 90      | 24   |
| A-stream · chunk 10 (followed)              | 112     | 112         | 0/914/914            | 754..844 | 844       | 90      | 24   |
| A-stream · chunk 11 (followed)              | 184     | 184         | 0/986/986            | 754..844 | 844       | 90      | 24   |
| A-stream · chunk 12 (followed)              | 256     | 256         | 0/1058/1058          | 754..844 | 844       | 90      | 24   |
| B-toolbar · viewport -> 700 (immediate)     | 256     | 400         | 0/1058/1058          | 610..700 | 844       | 234     | -120 |
| B-toolbar · viewport -> 700 (settled)       | 256     | 400         | 0/1058/1058          | 610..700 | 844       | 234     | -120 |
| B-toolbar · chunk 13 at 700                 | 256     | 488         | 0/1146/1146          | 610..700 | 932       | 322     | -208 |
| B-toolbar · chunk 14 at 700                 | 256     | 560         | 0/1218/1218          | 610..700 | 1004      | 394     | -280 |
| B-toolbar · viewport -> 844 (immediate)     | 256     | 416         | 0/1218/1218          | 754..844 | 1004      | 250     | -136 |
| B-toolbar · viewport -> 844 (settled)       | 416     | 416         | 0/1218/1218          | 754..844 | 844       | 90      | 24   |
| B-toolbar · chunk 15 at 844                 | 488     | 488         | 0/1290/1290          | 754..844 | 844       | 90      | 24   |
| B-toolbar · chunk 16 at 844                 | 576     | 576         | 0/1378/1378          | 754..844 | 844       | 90      | 24   |
| B-toolbar · viewport -> 700 (immediate)     | 576     | 720         | 0/1378/1378          | 610..700 | 844       | 234     | -120 |
| B-toolbar · viewport -> 700 (settled)       | 576     | 720         | 0/1378/1378          | 610..700 | 844       | 234     | -120 |
| B-toolbar · chunk 17 at 700                 | 576     | 792         | 0/1450/1450          | 610..700 | 916       | 306     | -192 |
| B-toolbar · chunk 18 at 700                 | 576     | 864         | 0/1522/1522          | 610..700 | 988       | 378     | -264 |
| B-toolbar · viewport -> 844 (immediate)     | 576     | 720         | 0/1522/1522          | 754..844 | 988       | 234     | -120 |
| B-toolbar · viewport -> 844 (settled)       | 720     | 720         | 0/1522/1522          | 754..844 | 844       | 90      | 24   |
| B-toolbar · chunk 19 at 844                 | 808     | 808         | 0/1610/1610          | 754..844 | 844       | 90      | 24   |
| B-toolbar · chunk 20 at 844                 | 880     | 880         | 0/1682/1682          | 754..844 | 844       | 90      | 24   |
| C-keys-layout · viewport -> 508 (keys up)   | 880     | 1216        | 0/1682/1682          | 418..508 | 844       | 426     | -312 |
| C-keys-layout · viewport -> 508 (settled)   | 880     | 1216        | 0/1682/1682          | 418..508 | 844       | 426     | -312 |
| C-keys-layout · chunk 21 with keys up       | 880     | 1288        | 0/1754/1754          | 418..508 | 916       | 498     | -384 |
| C-keys-layout · viewport -> 844 (keys down) | 952     | 952         | 0/1754/1754          | 754..844 | 844       | 90      | 24   |
| C-keys-layout · viewport -> 844 (settled)   | 952     | 952         | 0/1754/1754          | 754..844 | 844       | 90      | 24   |
| D-keys-vv · vv 508/336 (resize)             | 952     | 952         | 0/1754/1754          | 754..844 | 844       | 90      | 24   |
| D-keys-vv · vv 508/336 (scroll)             | 952     | 952         | 0/1754/1754          | 754..844 | 844       | 90      | 24   |
| D-keys-vv · chunk 22 with vv up             | 1040    | 1040        | 0/1842/1842          | 754..844 | 844       | 90      | 24   |
| D-keys-vv · vv 844/0 (keys down)            | 1040    | 1040        | 0/1842/1842          | 754..844 | 844       | 90      | 24   |

## after — the grid shell

| step                                        | scrollY | docOverflow | #log top/height/view | bar      | logBottom | overlap | gap  |
| ------------------------------------------- | ------- | ----------- | -------------------- | -------- | --------- | ------- | ---- |
| base · as loaded                            | 0       | 0           | 0/712/712            | 754..844 | 754       | 0       | null |
| A-stream · chunk 1 (followed)               | 0       | 0           | 0/712/712            | 754..844 | 754       | 0       | 608  |
| A-stream · chunk 2 (followed)               | 0       | 0           | 0/712/712            | 754..844 | 754       | 0       | 536  |
| A-stream · chunk 3 (followed)               | 0       | 0           | 0/712/712            | 754..844 | 754       | 0       | 464  |
| A-stream · chunk 4 (followed)               | 0       | 0           | 0/712/712            | 754..844 | 754       | 0       | 376  |
| A-stream · chunk 5 (followed)               | 0       | 0           | 0/712/712            | 754..844 | 754       | 0       | 304  |
| A-stream · chunk 6 (followed)               | 0       | 0           | 0/712/712            | 754..844 | 754       | 0       | 232  |
| A-stream · chunk 7 (followed)               | 0       | 0           | 0/712/712            | 754..844 | 754       | 0       | 144  |
| A-stream · chunk 8 (followed)               | 0       | 0           | 0/712/712            | 754..844 | 754       | 0       | 72   |
| A-stream · chunk 9 (followed)               | 0       | 0           | 16/728/712           | 754..844 | 754       | 0       | 16   |
| A-stream · chunk 10 (followed)              | 0       | 0           | 104/816/712          | 754..844 | 754       | 0       | 16   |
| A-stream · chunk 11 (followed)              | 0       | 0           | 176/888/712          | 754..844 | 754       | 0       | 16   |
| A-stream · chunk 12 (followed)              | 0       | 0           | 248/960/712          | 754..844 | 754       | 0       | 16   |
| B-toolbar · viewport -> 700 (immediate)     | 0       | 0           | 248/960/568          | 610..700 | 610       | 0       | -128 |
| B-toolbar · viewport -> 700 (settled)       | 0       | 0           | 248/960/568          | 610..700 | 610       | 0       | -128 |
| B-toolbar · chunk 13 at 700                 | 0       | 0           | 248/1048/568         | 610..700 | 610       | 0       | -216 |
| B-toolbar · chunk 14 at 700                 | 0       | 0           | 248/1120/568         | 610..700 | 610       | 0       | -288 |
| B-toolbar · viewport -> 844 (immediate)     | 0       | 0           | 248/1120/712         | 754..844 | 754       | 0       | -144 |
| B-toolbar · viewport -> 844 (settled)       | 0       | 0           | 408/1120/712         | 754..844 | 754       | 0       | 16   |
| B-toolbar · chunk 15 at 844                 | 0       | 0           | 480/1192/712         | 754..844 | 754       | 0       | 16   |
| B-toolbar · chunk 16 at 844                 | 0       | 0           | 568/1280/712         | 754..844 | 754       | 0       | 16   |
| B-toolbar · viewport -> 700 (immediate)     | 0       | 0           | 568/1280/568         | 610..700 | 610       | 0       | -128 |
| B-toolbar · viewport -> 700 (settled)       | 0       | 0           | 568/1280/568         | 610..700 | 610       | 0       | -128 |
| B-toolbar · chunk 17 at 700                 | 0       | 0           | 568/1352/568         | 610..700 | 610       | 0       | -200 |
| B-toolbar · chunk 18 at 700                 | 0       | 0           | 568/1424/568         | 610..700 | 610       | 0       | -272 |
| B-toolbar · viewport -> 844 (immediate)     | 0       | 0           | 568/1424/712         | 754..844 | 754       | 0       | -128 |
| B-toolbar · viewport -> 844 (settled)       | 0       | 0           | 712/1424/712         | 754..844 | 754       | 0       | 16   |
| B-toolbar · chunk 19 at 844                 | 0       | 0           | 800/1512/712         | 754..844 | 754       | 0       | 16   |
| B-toolbar · chunk 20 at 844                 | 0       | 0           | 872/1584/712         | 754..844 | 754       | 0       | 16   |
| C-keys-layout · viewport -> 508 (keys up)   | 0       | 0           | 872/1584/376         | 418..508 | 418       | 0       | -320 |
| C-keys-layout · viewport -> 508 (settled)   | 0       | 0           | 872/1584/376         | 418..508 | 418       | 0       | -320 |
| C-keys-layout · chunk 21 with keys up       | 0       | 0           | 872/1656/376         | 418..508 | 418       | 0       | -392 |
| C-keys-layout · viewport -> 844 (keys down) | 0       | 0           | 872/1656/712         | 754..844 | 754       | 0       | -56  |
| C-keys-layout · viewport -> 844 (settled)   | 0       | 0           | 944/1656/712         | 754..844 | 754       | 0       | 16   |
| D-keys-vv · vv 508/336 (resize)             | 0       | 0           | 944/1656/712         | 754..844 | 754       | 0       | 16   |
| D-keys-vv · vv 508/336 (scroll)             | 0       | 0           | 944/1656/712         | 754..844 | 754       | 0       | 16   |
| D-keys-vv · chunk 22 with vv up             | 0       | 0           | 1032/1744/712        | 754..844 | 754       | 0       | 16   |
| D-keys-vv · vv 844/0 (keys down)            | 0       | 0           | 1032/1744/712        | 754..844 | 754       | 0       | 16   |

## the picker (the same document with no session in it)

    before: {"hidden":false,"top":42,"bottom":220,"logBottom":374,"barTop":754,"y":0,"ovf":0}
    after:  {"hidden":false,"top":42,"bottom":754,"logBottom":754,"barTop":754,"y":0,"ovf":0}

#welcome and #log share the shell's second row; the greeting is at the top of it and the document still does
not scroll. `after-picker.png` is that screen, and the `*-toolbar-700.png` pair is the same moment at a 700px
viewport — where the before shot shows a line of the reply cut off UNDER the composer.
