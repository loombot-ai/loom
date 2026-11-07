# The keyboard closes and the composer stays up — the rig, and what it can and cannot say

Xiaohu, 2026-11-07, with a screenshot: **when the on-screen keyboard closes the composer does not come
back down** — the page keeps the keyboard's geometry and there is a large empty area below the input. It
comes right on a RELOAD and on nothing else (`我要刷新才会回落`).

A reload is the oracle in this report: it re-runs layout and every measurement, so **anything that
differs between `closed` and `reload` is a value that was computed while the keys were up and that nothing
recomputes when they close.** That comparison is why this rig exists, and it is the one column to read.

Run it:

    deno run -A --config deno.json test/browser-test/keyboard_close_rig.ts <worktree> <out.json>

It serves the REAL page bytes (`shared/web_page_html.ts` PAGE with the real session bundle inlined into the
one module-script seam), fills `#log` with 40 messages through the page's own `readerScrollTo`, types a
five-line draft through the NATIVE value setter (so the shipped `edited → autoGrow → syncBarSpace` path
runs), and reads five moments at 390x844 and at 1280x800: **down**, **typed**, **up**, **closed**, and
**reload** — the last one after `Page.reload` with the same content typed again.

Two keyboard shapes, because `interactive-widget=resizes-content` is in the viewport meta and this browser
IGNORES it (the owner reads `Viewport argument key "interactive-widget" not recognized and ignored` in
DevTools), so which shape the browser performs cannot be read off the meta tag:

- **V — `resizes-visual`** (the spec default, and what an ignored key means): the layout viewport does not
  move at all, `innerHeight` and `visualViewport.height` shrink together, and **no `resize` event arrives
  on `window`** — only `visualViewport.resize`. This is the shape the phone's own probe read (layout 679
  constant, `innerHeight` 343/251).
- **L — `resizes-content`**: the layout viewport shrinks too, driven with
  `Emulation.setDeviceMetricsOverride`.

## WHAT THIS RIG CANNOT SAY, and it must be said first

**It cannot reproduce the owner's bug.** Its `closed` row and its `reload` row are identical at both
viewport sizes in both shapes, BEFORE the fix and after it — the numbers below are equal in the two runs.
That is not a rig that failed: headless Chrome **recomputes** a dynamic viewport unit the moment the window
changes, and the phone's browser did not. The library entry `composer-shrink-walk-rig` records the same
limit in the same words: a mocked visual viewport changes what the page READS, not where the browser PAINTS.
A rig over a fake keyboard cannot prove anything about the real one, which is why the answer to "which
change" was read out of the diffs and the code, not out of a bisect.

What the rig DOES prove, and what the fix rests on:

- with the keyboard closed the composer's bottom edge is the viewport's bottom edge and the empty area
  below it is **0px**, at 390 and at 1280, in both shapes, with nothing touched;
- **the page writes no height of its own that could go stale**: `#in`'s inline height is `136px` at every
  one of the five moments, before and after the keyboard, and `136px` after the reload too (the JS cap
  `innerHeight * 0.4` never binds at five lines, and the CSS `max-height:40vh` is the one that would);
- **the walk correction does not stand**: `#bar`'s inline `margin-bottom` is cleared (`""`, i.e. no px
  value) at `closed` — the only difference from `reload` is an empty `style` attribute, which is
  `setWalk(0)` having written the empty string over a previous raise;
- the transcript re-follows: `scrollY` 0 and `#log`'s `scrollTop` at its own end at `closed`.

So the stale value is NOT in the composer's own boxes and NOT in a scroll offset. It is the one value the
page never reads: the shell's height.

## The audit: the four causes, and which one it is

| # | candidate                                                                                             | verdict                                              | evidence                                                                                                                                                                                                                                                                                                                                                                         |
| - | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | a `vh`/`dvh`/`min-height` sized while the keys were up, never re-evaluated                            | **THIS ONE**                                         | `shared/web_shell_css.ts` `html { height:100dvh }` (line 147; `ff556fb`, 2026-10-27). Every other height in the composer's world is a percentage, a variable or the browser's own box; see the inventory below.                                                                                                                                                                  |
| 2 | a scroll offset left behind (the follow's job)                                                        | no                                                   | rig: `scrollY` 0 and `#log.scrollTop` at its end at every moment; the follow stands down with the keys and re-follows when they are down (`syncBarSpace`, `client/panel.js`)                                                                                                                                                                                                     |
| 3 | the keyboard's resize is not seen at all — a listener on `window` while only `visualViewport` changes | **half of it, and it is why the fix has two halves** | TWO listeners exist and both read the visual viewport (`client/panel.js`, the block after `correctWalk`: `visualViewport` `scroll` + `resize`) — but in shape V the whole sequence delivers **0–1 `resize` events on `window`**, so anything riding `window` alone never hears the keyboard at all. A browser is also free to deliver no `visualViewport` event on the way DOWN. |
| 4 | a CSS change this week that introduced 100vh-style sizing                                             | **no — ruled out with the diff**                     | `git diff 81418e8..HEAD -- shared/web_shell_css.ts shared/web_panel_css.ts` is EMPTY: the sheets are byte-identical to yesterday's release. The `100dvh` is from 2026-10-27 (`ff556fb`), not this week. Today's `#statusrow min-height:calc(1.4em + 1px)` (`3c959ca`) was DELETED by `a9c3034`, and the sheet went back byte-identical to `81418e8`.                             |

### The diff audit the owner asked for, mechanically

    git log -p --since='1 day ago' -- client/conversation.js client/panel.js shared/web_shell_css.ts

read for the five shapes (a number written once; a `vh`/`dvh`/`100%` on the composer or its container; a
scroll write in a changed handler; a once-only listener; a style with no branch that clears it) gives
**exactly one line of `px`/`calc`/`vh` in the whole day**: the `min-height:calc(1.4em + 1px)` that
`3c959ca` added and `a9c3034` deleted. Nothing else of any of the five shapes. Widened to
`--since='12 days ago'` on the composer and the sheet, the only rule of that shape is:

    shared/web_shell_css.ts:147   html { height:100dvh; overflow:hidden; overscroll-behavior:none }

introduced by `ff556fb` (2026-10-27, card t20261028-043441-1e6c, "the shell is a grid"), whose own comment
names the unit as "the one viewport unit that follows the browser's own toolbar".

**Why that is the bug, in one sentence:** `dvh` is a value the BROWSER computes and re-evaluates when its
own chrome moves; `interactive-widget` being ignored means the keyboard resizes only the visual viewport,
and nothing in the page ever reads the shell's height — so a `dvh` left standing at the keyboard's height
puts the composer at the bottom of a shell exactly the keyboard's height too short, and the empty area
below it is that height. A reload lays the document out again and the unit is right again.

### The inventory of every height in the composer's world, and why each one cannot go stale

| where          | value                                                    | can it be left behind?                                                        |
| -------------- | -------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `html`         | **was** `100dvh`                                         | **yes — this is the one**                                                     |
| `body`         | `height:100%`                                            | no: it is re-resolved against `html` on every layout                          |
| `#log`         | grid row, `min-height:0`                                 | no: a grid track, laid out by the browser                                     |
| `#bar`         | grid row 3 (`auto`) + `margin-bottom` from `setWalk`     | no: cleared on the vv event AND now on the box's `focusout`                   |
| `#in`          | inline `px` from `autoGrow`, capped by `innerHeight*0.4` | measured 136px at all five moments; the CSS `max-height:40vh` is the real cap |
| `#statusrow`   | `:has()` collapse, no `min-height` (since `a9c3034`)     | no: a line of text                                                            |
| `#composermsg` | `[hidden]`                                               | no                                                                            |

## The fix, and what it deleted

1. **`shared/web_shell_css.ts:147` — `height:100dvh` → `height:100%`.** A percentage of the initial
   containing block IS the layout viewport: the same number `dvh` gives at rest, and the toolbar case the
   unit was chosen for is the ICB's own height anyway (iOS's toolbars resize the layout viewport). What is
   gone is the second value: there is no separate unit for the browser to compute and leave standing.
2. **`client/panel.js` — the composer's `focusout` re-measures.** The correction rides `visualViewport`,
   and this browser may deliver none of it (measured above: 0–1 `resize` events on `window` for a whole
   keyboard sequence). A soft keyboard cannot go away while the element it was opened for still holds the
   caret, so the box's own `focusout` is the signal that is always delivered; it calls `syncBarSpace()`,
   which re-runs the correction from the live viewport and re-follows the end when the keys are down.

Nothing was added to the layout; no `vh` unit, `min-height` or `calc` was introduced. The two `px` values
the page writes (`#bar`'s margin, `#in`'s height) both keep a branch that clears them.

## The numbers, BEFORE the fix (81418e8)

### V-390 — the keyboard as the spec's default (`resizes-visual`): the layout viewport does not move, `innerHeight` and `visualViewport` shrink, **no** `resize` on `window` (measured: 1 window resizes in the whole sequence)

| moment | composer bottom | empty area below it | scrollY | vv height @ top | innerHeight | shell height (css) | bar inline style | keys  | atBottom |
| ------ | --------------- | ------------------- | ------- | --------------- | ----------- | ------------------ | ---------------- | ----- | -------- |
| down   | 844             | **0**               | 0       | 844 @ 0         | 844         | 844px              | `—`              | false | true     |
| typed  | 844             | **0**               | 0       | 844 @ 0         | 844         | 844px              | `—`              | false | true     |
| up     | 844             | **-336**            | 0       | 508 @ 336       | 508         | 844px              | `""`             | true  | true     |
| closed | 844             | **0**               | 0       | 844 @ 0         | 844         | 844px              | `""`             | false | true     |
| reload | 844             | **0**               | 0       | 844 @ 0         | 844         | 844px              | `—`              | false | true     |

**closed vs reload** (the stale value, if there is one): composer bottom 844 vs 844; empty area 0 vs 0; bar inline "" vs null; `#in` 136px vs 136px.

### V-1280 — the keyboard as the spec's default (`resizes-visual`): the layout viewport does not move, `innerHeight` and `visualViewport` shrink, **no** `resize` on `window` (measured: 0 window resizes in the whole sequence)

| moment | composer bottom | empty area below it | scrollY | vv height @ top | innerHeight | shell height (css) | bar inline style | keys  | atBottom |
| ------ | --------------- | ------------------- | ------- | --------------- | ----------- | ------------------ | ---------------- | ----- | -------- |
| down   | 800             | **0**               | 0       | 800 @ 0         | 800         | 800px              | `—`              | false | true     |
| typed  | 800             | **0**               | 0       | 800 @ 0         | 800         | 800px              | `—`              | false | true     |
| up     | 800             | **-300**            | 0       | 500 @ 300       | 500         | 800px              | `""`             | true  | true     |
| closed | 800             | **0**               | 0       | 800 @ 0         | 800         | 800px              | `""`             | false | true     |
| reload | 800             | **0**               | 0       | 800 @ 0         | 800         | 800px              | `—`              | false | true     |

**closed vs reload** (the stale value, if there is one): composer bottom 800 vs 800; empty area 0 vs 0; bar inline "" vs null; `#in` 136px vs 136px.

### L-390 — the keyboard as a layout shrink (`resizes-content`), driven with `setDeviceMetricsOverride`

| moment | composer bottom | empty area below it | scrollY | vv height @ top | innerHeight | shell height (css) | bar inline style | keys  | atBottom |
| ------ | --------------- | ------------------- | ------- | --------------- | ----------- | ------------------ | ---------------- | ----- | -------- |
| down   | 844             | **0**               | 0       | 844 @ 0         | 844         | 844px              | `—`              | false | true     |
| typed  | 844             | **0**               | 0       | 844 @ 0         | 844         | 844px              | `—`              | false | true     |
| up     | 508             | **0**               | 0       | 508 @ 0         | 508         | 508px              | `—`              | true  | true     |
| closed | 844             | **0**               | 0       | 844 @ 0         | 844         | 844px              | `""`             | false | true     |
| reload | 844             | **0**               | 0       | 844 @ 0         | 844         | 844px              | `—`              | false | true     |

**closed vs reload** (the stale value, if there is one): composer bottom 844 vs 844; empty area 0 vs 0; bar inline "" vs null; `#in` 136px vs 136px.

### L-1280 — the keyboard as a layout shrink (`resizes-content`), driven with `setDeviceMetricsOverride`

| moment | composer bottom | empty area below it | scrollY | vv height @ top | innerHeight | shell height (css) | bar inline style | keys  | atBottom |
| ------ | --------------- | ------------------- | ------- | --------------- | ----------- | ------------------ | ---------------- | ----- | -------- |
| down   | 800             | **0**               | 0       | 800 @ 0         | 800         | 800px              | `—`              | false | true     |
| typed  | 800             | **0**               | 0       | 800 @ 0         | 800         | 800px              | `—`              | false | true     |
| up     | 500             | **0**               | 0       | 500 @ 0         | 500         | 500px              | `—`              | true  | true     |
| closed | 800             | **0**               | 0       | 800 @ 0         | 800         | 800px              | `""`             | false | true     |
| reload | 800             | **0**               | 0       | 800 @ 0         | 800         | 800px              | `—`              | false | true     |

**closed vs reload** (the stale value, if there is one): composer bottom 800 vs 800; empty area 0 vs 0; bar inline "" vs null; `#in` 136px vs 136px.

## The numbers, AFTER the fix

### V-390 — the keyboard as the spec's default (`resizes-visual`): the layout viewport does not move, `innerHeight` and `visualViewport` shrink, **no** `resize` on `window` (measured: 1 window resizes in the whole sequence)

| moment | composer bottom | empty area below it | scrollY | vv height @ top | innerHeight | shell height (css) | bar inline style | keys  | atBottom |
| ------ | --------------- | ------------------- | ------- | --------------- | ----------- | ------------------ | ---------------- | ----- | -------- |
| down   | 844             | **0**               | 0       | 844 @ 0         | 844         | 844px              | `—`              | false | true     |
| typed  | 844             | **0**               | 0       | 844 @ 0         | 844         | 844px              | `—`              | false | true     |
| up     | 844             | **-336**            | 0       | 508 @ 336       | 508         | 844px              | `""`             | true  | true     |
| closed | 844             | **0**               | 0       | 844 @ 0         | 844         | 844px              | `""`             | false | true     |
| reload | 844             | **0**               | 0       | 844 @ 0         | 844         | 844px              | `—`              | false | true     |

**closed vs reload** (the stale value, if there is one): composer bottom 844 vs 844; empty area 0 vs 0; bar inline "" vs null; `#in` 136px vs 136px.

### V-1280 — the keyboard as the spec's default (`resizes-visual`): the layout viewport does not move, `innerHeight` and `visualViewport` shrink, **no** `resize` on `window` (measured: 0 window resizes in the whole sequence)

| moment | composer bottom | empty area below it | scrollY | vv height @ top | innerHeight | shell height (css) | bar inline style | keys  | atBottom |
| ------ | --------------- | ------------------- | ------- | --------------- | ----------- | ------------------ | ---------------- | ----- | -------- |
| down   | 800             | **0**               | 0       | 800 @ 0         | 800         | 800px              | `—`              | false | true     |
| typed  | 800             | **0**               | 0       | 800 @ 0         | 800         | 800px              | `—`              | false | true     |
| up     | 800             | **-300**            | 0       | 500 @ 300       | 500         | 800px              | `""`             | true  | true     |
| closed | 800             | **0**               | 0       | 800 @ 0         | 800         | 800px              | `""`             | false | true     |
| reload | 800             | **0**               | 0       | 800 @ 0         | 800         | 800px              | `—`              | false | true     |

**closed vs reload** (the stale value, if there is one): composer bottom 800 vs 800; empty area 0 vs 0; bar inline "" vs null; `#in` 136px vs 136px.

### L-390 — the keyboard as a layout shrink (`resizes-content`), driven with `setDeviceMetricsOverride`

| moment | composer bottom | empty area below it | scrollY | vv height @ top | innerHeight | shell height (css) | bar inline style | keys  | atBottom |
| ------ | --------------- | ------------------- | ------- | --------------- | ----------- | ------------------ | ---------------- | ----- | -------- |
| down   | 844             | **0**               | 0       | 844 @ 0         | 844         | 844px              | `—`              | false | true     |
| typed  | 844             | **0**               | 0       | 844 @ 0         | 844         | 844px              | `—`              | false | true     |
| up     | 508             | **0**               | 0       | 508 @ 0         | 508         | 508px              | `—`              | true  | true     |
| closed | 844             | **0**               | 0       | 844 @ 0         | 844         | 844px              | `""`             | false | true     |
| reload | 844             | **0**               | 0       | 844 @ 0         | 844         | 844px              | `—`              | false | true     |

**closed vs reload** (the stale value, if there is one): composer bottom 844 vs 844; empty area 0 vs 0; bar inline "" vs null; `#in` 136px vs 136px.

### L-1280 — the keyboard as a layout shrink (`resizes-content`), driven with `setDeviceMetricsOverride`

| moment | composer bottom | empty area below it | scrollY | vv height @ top | innerHeight | shell height (css) | bar inline style | keys  | atBottom |
| ------ | --------------- | ------------------- | ------- | --------------- | ----------- | ------------------ | ---------------- | ----- | -------- |
| down   | 800             | **0**               | 0       | 800 @ 0         | 800         | 800px              | `—`              | false | true     |
| typed  | 800             | **0**               | 0       | 800 @ 0         | 800         | 800px              | `—`              | false | true     |
| up     | 500             | **0**               | 0       | 500 @ 0         | 500         | 500px              | `—`              | true  | true     |
| closed | 800             | **0**               | 0       | 800 @ 0         | 800         | 800px              | `""`             | false | true     |
| reload | 800             | **0**               | 0       | 800 @ 0         | 800         | 800px              | `—`              | false | true     |

**closed vs reload** (the stale value, if there is one): composer bottom 800 vs 800; empty area 0 vs 0; bar inline "" vs null; `#in` 136px vs 136px.
