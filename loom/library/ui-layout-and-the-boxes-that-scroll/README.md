---
name: ui-layout-and-the-boxes-that-scroll
description: "Read BEFORE changing a page's layout or making something scroll - the three measured traps that cost this project five deploys in one night: `overflow` does nothing on a non-replaced inline element (a `<span>` with `overflow-x: auto` never scrolls, and its clientWidth/scrollWidth are 0), `max-height: 100%` does not make a column flex box shrink its children (a definite `height` or a grid row does), and the card's direct child is `.blockmain`, not the `.blockbody` inside it."
keywords: css, layout, overflow, scroll, flex, grid, dialog, 布局
as_of: 2026-12-18
---

# Three layout traps, each measured on the deployed edge

## 1. `clientWidth`/`scrollWidth` of 0 means "not a box", not "no overflow"

**`.piiscroll` was a `<span>` with `display: inline; overflow-x: auto; max-width: 100%`.** Measured on
`relay.loombot.ai`: `display: inline`, `overflowX: auto`, **`clientWidth: 0`, `scrollWidth: 0`**.

**`overflow` does not apply to a non-replaced inline element** (CSS 2.1 §11.1.1). The rule was inert, and the
zero was CSSOM's answer for an element that has no box - **not** a report that nothing overflowed. I read it as
"it isn't scrolling" three times and changed three unrelated things.

**The fix is `display: block`** (or flex/grid) on the scroller. Measured after: `clientWidth 335`,
`scrollWidth 780` on the longest shape - it scrolls.

**So: when `clientWidth` is 0, print `getComputedStyle(el).display` first.** A `<span>` that is meant to scroll
is a `<span>` that cannot.

## 2. `max-height: 100%` does not make a column flex box shrink its children

**`.dialogcard` was `display: flex; flex-direction: column; max-height: 100%`, and `.blockbody` inside it had
`flex: 1 1 auto; min-height: 0; overflow-y: auto`** - the textbook shape, which did nothing. Measured at 375x560:
card 536 tall against a `scrollHeight` of 718, body laid out 617 tall with `clientHeight === scrollHeight` (it
never scrolled), `.blockacts` at 676-729 - **183 px below the card's bottom edge**.

**A flex item's `flex-basis: auto` is its content, and a `max-height` on the container does not enter the
distribution.** A **definite `height`** does (set inline by `dialogFit` from `visualViewport.height`), and so does
a **grid row of `minmax(0, 1fr)`**.

## 3. The card's direct child is `.blockmain`, not `.blockbody`

**`.blockbody` is nested inside `.blockmain`** - read off the live DOM: `card.children` is
`[.blockmain (653 tall), .blockacts (9)]`. So a `grid-template-rows: auto minmax(0, 1fr) auto` on the card puts
its flexible row on `.blockmain`, and `.blockmain` needs `min-height: 0; overflow: hidden` for the body inside it
to be bounded.

**A layout fix that does not change the measured number is a fix aimed at the wrong element.** The number to watch
is the one that should move: `body.clientHeight < body.scrollHeight` (it scrolls), and
`acts.bottom <= card.bottom` (the actions are inside).

## What this cost, so it is not paid again

Five deploys in one night on the same dialog, and four on the same PII strip, because each fix was aimed at a
plausible cause rather than at the element the measurement named. **The cheap move is always: print the DOM
structure (`children`, `display`, `clientHeight`, `scrollHeight`) before writing a rule.**

## 4. A name that throws makes every later fix look like it did nothing

**`dialogFit` read `getComputedStyle(cover)`** - a `var` that exists in `dialogBuild`, not in `dialogFit`, where the
element is `els.cover` on every other line. In any browser with `visualViewport` that line **threw before
`card.style.height = …`**, so the definite card height was never applied.

**Measured cost:** three CSS fixes in a row changed nothing, because the JS that was supposed to size the card
died on the line above it. The gate that caught it (`tests/page_script_names_test.ts`) names the file, the line and
the undefined name - it is a `deno check` over the page's inline script, and it is the cheapest way to find this
class of fault.

**So: before blaming the CSS, ask whether the JS that writes the inline style ran.** A `getComputedStyle` on a
name that does not exist is a `ReferenceError`, not a warning, and it takes the rest of the function with it.

**And the gate should exist for the markup too** (added 2026-12-18): `#statuscard` was in
`loombot/page_assets.json` and absent from the document the edge served, and nothing failed. A page whose markup
and artifact disagree is a page that renders one of them, and the assertion that they agree is one regex.
