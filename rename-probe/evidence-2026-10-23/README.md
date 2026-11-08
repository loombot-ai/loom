# The rename field cannot be clicked into, or drag-selected — measured 2026-10-23

**Diagnosis first, then the fix — the two commits under this branch.** Everything above §7 was measured
before anything was changed; §7 describes what the fix is, and the last section is the same measurements
taken after it. The only product files touched are `client/panel.js`, `tests/loombot_panel_test.ts` and the
regenerated `loombot/page_assets.json`; `shared/` was not edited. This directory is inside the worktree
`loom-rename-mouse` (branch `rename-field-mouse`, from `f6e66f2`), so it is committed with the card.

## Verdict

It is not paint order, not a stacking context, and not `user-select`. It is **one line of JavaScript**:

    client/panel.js:3388   export function keepFocus(el) { el.onmousedown = function (e) { e.preventDefault(); } }
    client/panel.js:449    keepFocus(scrim);            // in buildRenameModal, right before the body append

`keepFocus` is written for a leaf control whose press must not take the caret out of the composer. The rename
dialog hands it the **scrim**, and `#renamebox` is a _descendant_ of the scrim — so every `mousedown` in the
field bubbles to a handler that cancels the event's default action, which is the only thing that places a caret
or starts a selection drag. The dialog's own comment says the intent — "the press must not take the caret out
of the field either, which is what cancelling the MOUSEDOWN buys" — and the model dialog next to it names the
trap exactly ("that one holds a FIELD …, while this one holds BUTTONS, and cancelling mousedown on the scrim
would cancel it for them too", panel.js:681). Nobody applied that sentence to the field the scrim contains.

Everything below is measured with **real mouse input** (`Input.dispatchMouseEvent`, `mousePressed` +
`mouseReleased` / a 8-step `mouseMoved` drag), against the tree's own document and the tree's own client
modules served as native ES modules — `probe.ts` beside this directory, run in a fresh process.

## 1. The three points, and `document.elementFromPoint`

Viewport 1400x813 (Chrome `--window-size=1400,900`), dialog open, `f6e66f2`:

| point                    | px         | `elementFromPoint` returned                   | position | z-index | pointer-events |
| ------------------------ | ---------- | --------------------------------------------- | -------- | ------- | -------------- |
| rename field's centre    | 700, 400   | `INPUT#renamebox.rename` (569, 384.5, 262x31) | static   | auto    | auto           |
| the first row's dots     | 212.3, 244 | `DIV.renamescrim` (0, 0, 1400x813)            | fixed    | auto    | auto           |
| empty part of the dialog | 560, 349.5 | `DIV.renamecard` (556, 345.5, 288x122)        | static   | auto    | auto           |
| the `save name` button   | 695.5, 439 | `BUTTON.act`                                  | static   | auto    | auto           |

A 5x4 grid over the whole card returned **only the dialog's own children** (`#renamelabel`, `#renamebox`,
`.renamecard`, `.renameacts`, the buttons) — there is no overlay anywhere on the card, and no element over the
field. The dots point returns the scrim because a full-screen modal _should_ cover the row underneath it.

Document order at the moment of measurement (`document.body.children`), which is the paint-order argument the
dialog relies on, and it still holds:

    #top(fixed) #welcome(static) #log #bar(fixed) #app(fixed,display:none) #scrim(display:none)
    #appmenu(fixed,display:none) #panel(fixed) script script  .renamescrim(fixed)   ← genuinely LAST

So `#welcome` (added by `f6e66f2`) is the _second_ child and is `position:static`: it cannot paint over a
`position:fixed` last child, and it does not.

## 2. The field and every ancestor — `user-select` excludes candidate 2

    INPUT#renamebox.rename   pos=static z=auto pe=auto us=auto wus=auto
    DIV.renamecard           pos=static z=auto pe=auto us=auto wus=auto
    DIV.renamescrim          pos=fixed  z=auto pe=auto us=auto wus=auto
    BODY                     pos=static z=auto pe=auto us=auto wus=auto
    HTML                     pos=static z=auto pe=auto us=auto wus=auto

No `user-select:none` and no `-webkit-user-select:none` anywhere on the chain (`#brand` is the only
`user-select` in the shell CSS and it is not an ancestor). **Candidate 2 is measured out.**

## 3. A real press, and a real drag

- A real press at the field's centre left `document.activeElement` on **`BODY#`** — the field was blurred
  first, and the press did not put it back. With the scrim's handler removed, the same press focuses
  **`INPUT#renamebox`**.
- A real drag across the field's text (`select this text please`, 23 chars), selection collapsed to 0 first:

  |                                              | `selectionEnd - selectionStart` | `window.getSelection()`     |
  | -------------------------------------------- | ------------------------------- | --------------------------- |
  | handler in place                             | 0                               | `""`                        |
  | handler removed (`scrim.onmousedown = null`) | 23                              | `"select this text please"` |
  | handler restored                             | 0                               | `""`                        |

- Control, same viewport, dialog closed: a real drag across `#welcome h1` **does** select — `"welcome to
  loom"`. The page can select text; the field cannot.

## 4. Which surface

The dots menu and the dialog both work, measured with real presses: the dots' press opened the sheet
(`stop agent`, … , `rename`), the press on `rename` opened `.renamescrim` (`display:flex`).
**Only the field is affected** — nothing about opening the dialog, and nothing about the buttons (their
`click` still fires; only `mousedown`'s default is cancelled, which is exactly the trade `keepFocus` documents).

## 5. What cancels the press

Event trace on one real press at 700,400, `isTrusted:true`:

    pointerdown  target=INPUT#renamebox   defaultPrevented=false   (window capture, document bubble, window bubble)
    mousedown    target=INPUT#renamebox   defaultPrevented=TRUE    at document bubble and window bubble
    pointerup / mouseup / click            defaultPrevented=false

The listener inventory (`getEventListeners`, mapped over `document`, `window`, `body`) has **no `mousedown`
listener at all** — one `pointerdown` capture on `window` (the app menu) and two `click` handlers on
`document`. The cancellation comes from an **`onmousedown` property** on `.renamescrim`, which the inventory
does not report and which no `addEventListener` grep will find. Measured directly:
`document.querySelector(".renamescrim").onmousedown` is a **function**; the card's and the field's are `null`.

## 6. It predates today — no commit of today is involved

The same probe, same numbers, at **`4ddf8db`** (the commit `f6e66f2` merged over):

|                            | `f6e66f2`          | `4ddf8db`                      |
| -------------------------- | ------------------ | ------------------------------ |
| field rect                 | 569, 384.5, 262x31 | 569, 384.5, 262x31 (identical) |
| `keepFocus` on the scrim   | function           | function                       |
| press with handler         | `BODY#`            | `BODY#`                        |
| press with handler removed | `INPUT#renamebox`  | `INPUT#renamebox`              |
| drag with handler          | 0 chars            | 0 chars                        |
| drag with handler removed  | 23 chars           | 23 chars                       |

So `f6e66f2` (the `#welcome` merge) is innocent: it neither moved the dialog nor changed what takes the
press. `git log -S "keepFocus(scrim)"` names only the two history rewrites (`1263ef1` modules, `32b6a41`
`.js`) and the squash the repo starts from — `8ed51c1`, "the tree as of 2026-10-10", is the **root commit**,
so the string is already there at the oldest commit this history has. The panel CSS dates the dialog itself to
2026-10-02 ("THE RENAME MODAL, and why the field is out here rather than in the row (Xiaohu, 2026-10-02)"),
which is before the root commit: **the bug arrived with the dialog, ≥13 days ago**. He is right that it is
"today's rename" in the sense that the rename is what he tried today.

## 7. The cause, in one paragraph, and the smallest change

`buildRenameModal` ends with `keepFocus(scrim)`. `keepFocus` is `el.onmousedown = e => e.preventDefault()` —
written for a _leaf_ control (the top row's buttons, the row's own press) where cancelling `mousedown` is how
the composer keeps focus, and harmless because those subtrees contain no field. A modal scrim is not a leaf:
the input, the label and the two buttons are inside it, `mousedown` bubbles, and the cancel lands on the
field. Cancelling `mousedown`'s default is precisely what suppresses both of the things Xiaohu reports —
the caret is placed by the press's default action, and a text selection is begun by it — so the press does
nothing, the whole name stays selected exactly as `openRenameModal`'s `focus(); select()` left it, and typing
still works. Nothing about painting, stacking or inheritance is involved; `elementFromPoint` at the field's
centre returns the field.

**Smallest change, described not written:** cancel the press only when it lands on the scrim itself, not on
what the scrim holds — `keepFocus(scrim)` replaced by a handler that returns early unless
`e.target === scrim` (the scrim is the flex container; every press on the card, the label, the field or a
button has a target inside it). One line in `buildRenameModal`, no CSS, nothing shared, and it does not
touch the model dialog, which deliberately has no `keepFocus`. A second, narrower option is one line on the
field (`box.onmousedown = e => e.stopPropagation()`), but the first is where the mistake is: `keepFocus`'s
doc comment should also say that handing it a container cancels every press inside it, since `#scrim` (the
drawer's) is the other container it is handed to and a phone drawer is a different question.

## Files

    probe.ts                  the harness (fresh process: deno run -A --config <tree>/deno.json probe.ts
                              tree=<tree> out=<evidence dir> tag=<tag> [w=1400 h=900])
    f6e66f2.json              every measurement, named, on this tree
    f6e66f2-rename-field.png  the dialog with the field focused and the name selected
    4ddf8db.json              the same probe on the earlier commit
    4ddf8db-rename-field.png

What the harness does: serves `shared/web_page_html.ts`'s own `PAGE` at `/` (so the document is the product's,
`#welcome` and all), loads the tree's client as native ES modules from `/client/pages/session.js`, declares the
three build-time defines `tools/page_build.ts` substitutes (`LOOM_DEVICE_PREFIX`, `LOOM_DOOR`,
`LOOM_DEV_ONLY`) plus the cap flags, stubs `fetch` for `/apis/sessions`, then presses with real CDP mouse
input. No markup and no CSS is written by the harness.

---

# The fix, applied 2026-10-23 (same worktree, `client/panel.js` + its test)

    client/panel.js  keepFocus(scrim)  ->  scrim.onmousedown = renameScrimMousedown;   (buildRenameModal)

and the handler is a NAMED, EXPORTED function so a test can hold the rule rather than the shape:

    export function renameScrimMousedown(e) {
      var scrim = panelRenameEls && panelRenameEls.scrim;
      if (!scrim || !e || e.target !== scrim) return;
      e.preventDefault();
    }

`keepFocus`'s own doc comment now carries the rule that would have prevented this: **a control you press,
never a container something can be typed into** — every other caller in the tree is a button, or the drawer's
`#scrim`, which is an empty div (`client/panel.js:3480`, left alone).

## The test, and its two halves

`tests/loombot_panel_test.ts`, in the existing "a press on the scrim is not a way out" block. Its old assertion
sent `{ preventDefault }` with **no `target`**, which cannot tell the two presses apart; it now sends what a
browser sends:

| press               | `e.target`   | expected                    | measured            |
| ------------------- | ------------ | --------------------------- | ------------------- |
| on the scrim itself | the scrim    | `preventDefault` called     | called — caret kept |
| in the field        | `#renamebox` | `preventDefault` NOT called | not called          |

**Red without the fix**, the same test file against `keepFocus(scrim)`:

    FAILED | 26 passed | 1 failed
    error: AssertionError: and a press in the FIELD is NOT cancelled: the caret lands where it was pressed, and a drag selects

**Green with it:** `ok | 27 passed | 0 failed`, and with the artifact and bundle tests, `ok | 38 passed`.
`deno lint`, `deno fmt --check` and `tools/check_tree.ts` are clean; `loombot/page_assets.json` is regenerated
(`deno run -A tools/page_build.ts`), because `tests/loombot_page_assets_test.ts` fails on a stale one.

## The same dialog, in the real browser, after the fix — `fix.json`

|                                    | before            | after                                     |
| ---------------------------------- | ----------------- | ----------------------------------------- |
| a real press at the field's centre | `BODY#`           | **`INPUT#renamebox`**                     |
| a real drag across the value       | 0 of 23 chars     | **23 of 23, `"select this text please"`** |
| `elementFromPoint` at the field    | `INPUT#renamebox` | `INPUT#renamebox`                         |

And the half that had to survive — two presses with the fix in place (`fixedRun` in `fix.json`):

| press                            | hit            | `mousedown` default | dialog       | focus after                 |
| -------------------------------- | -------------- | ------------------- | ------------ | --------------------------- |
| backdrop, (10, 10)               | `.renamescrim` | **cancelled**       | still `flex` | **still `INPUT#renamebox`** |
| the card's blank gap, (604, 419) | `.renamecard`  | not cancelled       | still `flex` | **`BODY#`**                 |

That last row is the one thing the exact guard `e.target === scrim` changes and does not restore: a press on
the card's own padding — not the field, not the backdrop — now moves focus out of the field, which
`keepFocus(scrim)` did not allow. It is not the reported bug (the field is what he could not use), and the
alternative is one line if that gap turns out to matter: guard on `e.target === box` instead, i.e. cancel
everything EXCEPT the field, which keeps both rows of the first table and this one's caret. The two test
assertions send both targets and hold under either guard.
