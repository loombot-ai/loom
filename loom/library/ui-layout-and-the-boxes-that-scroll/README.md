---
name: ui-layout-and-the-boxes-that-scroll
description: "Read BEFORE changing a page's layout or making something scroll - the three measured traps that cost this project five deploys in one night: `overflow` does nothing on a non-replaced inline element (a `<span>` with `overflow-x: auto` never scrolls, and its clientWidth/scrollWidth are 0), `max-height: 100%` does not make a column flex box shrink its children (a definite `height` or a grid row does), and the card's direct child is `.blockmain`, not the `.blockbody` inside it."
keywords: css, layout, overflow, scroll, flex, grid, dialog, 布局
as_of: 2026-12-18
---

# Three layout traps, each measured on the deployed edge

**When a box will not scroll or spills out of its card, check these before changing anything else: is it a box at all (`display`, trap 1), does its flex column have a definite height (trap 2), and are you styling the card's real direct child, `.blockmain` (trap 3)? Then a name that throws (4), what the person sees (6), and the sibling that already does it (7).**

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

## 6. Measure what the person SEES, not what the property says

**Six deploys on one status row, and every measurement was "correct".** The `title` attribute held three lines of
text - iOS shows no `title`. `clientWidth` was `0` - that is CSSOM's answer for an element with no box, not a
report that nothing overflowed. `actsInside: true` - the buttons were inside the card, compressed to 9 px. A
`display: block` on the card - it was displayed 78 px above the top of the window.

**The question to ask is the one the screenshot asks:**

| instead of                   | ask                                                                                     |
| ---------------------------- | --------------------------------------------------------------------------------------- |
| `el.title` is non-empty      | is there an ELEMENT on screen, and does focusing the word make it visible?              |
| `el.clientWidth` is 0        | `getComputedStyle(el).display` - an inline element has no box and cannot scroll         |
| `acts.bottom <= card.bottom` | `acts.height >= 44` - inside, but squashed, is still wrong                              |
| `display: block`             | `getBoundingClientRect()` against `innerHeight` - displayed off-screen is not displayed |

**And the cheapest move, every time: print the structure before writing a rule.** `card.children` said the card has
two children, not three, and that one line explained a grid row that had been `0px` for an hour.

## 7. Read the sibling that already does it

**`#agentcard` was in the same stylesheet, doing exactly what `#status` needed**: a focusable element, a tooltip
child, `border-bottom: 1px dotted` as the hint, `:hover`/`:focus-within` to open. Three of the six deploys were
re-deriving what that file already said - and one of them guessed `text-decoration: underline` where the product
uses a border.

**A product with a component vocabulary has the answer in it.** Before writing a new rule for a row, a card, a
hint or a fold, find the one that already behaves that way and copy its shape.
