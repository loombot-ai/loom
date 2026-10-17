// THE DESIGN TOKENS, DECLARED ONCE, IN THE ONE DIRECTORY NEITHER SURFACE OWNS.
//
// WHY A MODULE AND NOT A CONVENTION. The two silent drifts this repository has already paid for - an app's
// copy of the mark differing from the deploy's by thirty bytes of line wrapping, and a service worker's
// second copy being read by nothing - were both found by a byte comparison that happened to exist. A
// convention has no such comparison; a single file IS one, because there is only one file for the two sides
// to disagree about. `tests/ui_test.ts` is the comparison: it counts the declarations of each token in the
// document that ships.
//
// WHAT IS HERE: the palette in its two sets, as CSS TEXT; the one type stack; the one measure. WHAT IS NOT
// HERE AND NEVER MAY BE: a transport, a document, an element, an id. This module imports NOTHING - pinned by
// its own test - because the moment a component in here reaches for a client, a fetch or a socket, the
// sharing has failed: the two surfaces are admitted through different doors with different credentials, and
// that is the half no amount of shared rendering changes.
//
// WHY CSS AS A STRING AND NOT A PATH. The client's page is ONE document with nothing to fetch, and it is
// that shape on purpose (`relay/peer/client_shell.ts`: 'a page that fetches its own script is a page that can
// arrive broken'). A stylesheet that could only be used by linking a file would be unusable there, so the
// tokens leave here as text and EACH BUILD DECIDES WHERE THE TEXT GOES: `client_shell.ts` inlines them into
// the document it writes, and loomd's own sheet takes them into its own artifact.

/**
 * THE ONE TYPE STACK: everything loom draws in a browser is this, and a second stack is how two surfaces
 * stop looking like one product. Monospace is not decoration - a session's title, a status word and a
 * provider spec line up column-wise on both surfaces.
 */
export const TYPE_STACK = "ui-monospace, SFMono-Regular, Menlo, monospace";

/**
 * THE ONE MEASURE: the content lane, in pixels, that both surfaces put their content in. The name loomd's
 * own palette already gives this number is `--lane`; it is a NUMBER here rather than a property because the
 * client's page spends it as `max-width`, in the rule that is the page's own.
 */
export const MEASURE_PX = 900;

/**
 * THE PALETTE AS CSS: six properties, dark as the default and the light set behind the media query, exactly
 * as they were written in the client's shell before they moved here.
 *
 * The values are UNCHANGED BY THE MOVE, including the one that disagrees with loomd's own sheet: in the DARK
 * set loom's `--dim` is #778, which is loomd's `--dim2`, while loomd's `--dim` is #667 (their light sets
 * agree to the digit). That divergence is not resolved here and must not be silently resolved by whoever
 * adopts this module next: it is the first thing the second adoption has to decide, and `ui/README.md` says
 * which two ways it can go.
 */
export const TOKENS_CSS = `:root {
  color-scheme: dark light;
  --bg: #11131a;
  --fg: #dde;
  --line: #2a2f3a;
  --dim: #778;
  --you: #8bd;
  --warn: #b95;
}
@media (prefers-color-scheme: light) {
  :root {
    --bg: #fbfbfd;
    --fg: #1a1d24;
    --line: #d4d7e0;
    --dim: #6b7180;
    --you: #1c5fa8;
    --warn: #8a5a00;
  }
}`;
