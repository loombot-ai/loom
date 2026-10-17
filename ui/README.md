# `ui/` — the one directory neither surface owns

What both browser surfaces of loom **compile in**: the design tokens, and the three renders they actually
share. Three files and no runtime.

    tokens.ts   the palette in its two sets, as CSS text; the one type stack; the one measure
    render.ts   a session row, the session list, and the model line — and the types they take
    mod.ts      the two, re-exported: what a page imports

## Why a directory here, and not under `relay/` or `client/`

`relay/peer/`'s modules are bundled by `relay/peer/build.ts` (`deno bundle`) and `client/`'s by
`tools/page_build.ts` (esbuild). A module under either one makes the other side import across the tree — and
the other side is exactly where a copy starts to look acceptable, which is the drift this work exists to
prevent. `loom/`, `loomd/`, `relay/` and `client/` are all somebody's; `ui/` is nobody's, deliberately.

## The rule, which is checkable

**A component takes WHAT A SESSION IS and never takes WHERE IT CAME FROM.** Its input is the token's type —
roughly `{title, status}` — never a client, a fetch, a socket. So `tokens.ts` and `render.ts` import
**nothing at all**, and `tests/ui_test.ts` reads them to keep it that way. A render's element type is the
CALLER'S (`E extends UiElement`): the client's page passes its own document and gets its own element type
back, and a rig passes a fake.

The other half of the rule is not about code: the two surfaces are admitted differently — one by an
account-signed client lease at the edge, the other by Door 1's pairing code — and no shared rendering
changes that. Nothing here may reach for a door.

## Where it stands

**Adopted by the client's page** (`relay/peer/client_page.ts` + `relay/peer/client_shell.ts`), which is the
new page on the relay. **Not yet adopted by loomd's own page** (`client/panel.js`, `loomd/theme.ts`), which
is the SECOND adoption and a step of its own: a module used by one page and not the other is not a failure
state, it is the state the design describes (and the local page has to keep working with no relay at all,
which is the stronger test of the sharing).

What the second adoption has to decide, in the order it will be forced:

1. **the light set already agrees; the dark `--dim` does not.** loom's `--dim` is `#778`, which is loomd's
   `--dim2`; loomd's own `--dim` is `#667`. Every other colour of the six is identical in both sets. Either
   loomd's sheet renames what it draws `--dim` with (`--dim2`) and takes #778 for `--dim`, or the two keep
   two names and the token module grows a second value — which is the drift, so pick the first.
2. **`--warn` against `--notice`**: the same colour (`#b95` dark, `#8a5a00` light), two names. The module's
   name is `--warn`; loomd's sheet publishes `--notice` at `/theme.css` for apps to link, so the rename is a
   published-surface change and belongs in the same commit as the adoption rather than before it.
3. **what the module does NOT hold**: loomd's palette is 20-odd properties (panel, head, ok, busy, the three
   text sizes, the code-block tokens). Those stay loomd's; the six here are the ones both surfaces draw.

`docs/client-split.md` and the design document's section _"The shared UI is a DECLARATION, not a library —
and that is a correction"_ carry the argument and the measurement behind all of this.
