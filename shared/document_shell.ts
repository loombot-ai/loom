/**
 * ONE HEAD, TWO PAGES. `web_page_html.ts` and `auth.ts` each build a whole document, and until now each
 * built its own head: the copies were byte-identical and `auth.ts` was a near one that had drifted twice -
 * no `lang`, no `interactive-widget`. It was THREE until 2026-10-23, when `loomd/settings_page.ts` went:
 * the settings form is a sheet inside the one document now (card t20261022-t20261023-024629-d583).
 *
 * `brand_icon.ts` already says what this is for, at the constant that names the icon:
 *   "there are FOUR heads ... a page that forgot them would still WORK ... so the miss would be
 *    INVISIBLE rather than loud ... There is no head CONSTRUCTOR to hang it on."
 * This is that constructor. It exists so a change to the head (a `color-scheme`, a new meta, the icon)
 * is ONE edit, and so a page cannot have a viewport tag the others do not.
 *
 * WHAT IT IS NOT: it does not reach `apps/loom-account`, which is a separate service in a separate
 * repository and declares its own icons. On 2026-10-16 that page declared an `apple-touch-icon` while
 * these did too, and the two sets disagreed about WHICH file the tab should use. No constructor here can
 * cross a repository boundary; what crosses it is a test on each side.
 *
 * NOT A LEAF OF `brand_icon.ts`: it imports the icon links from there and nothing imports IT, so the
 * value-import graph stays acyclic (`tests/import_cycle_test.ts` is the check).
 */
import { ICON_LINKS } from "../shared/brand_icon.ts";

/**
 * The document every loomd page is: one doctype, one html element with a language, one head carrying the
 * charset, the title, the icon links and the viewport, then the page's own stylesheet and its body.
 *
 * `lang` IS HERE, AND IT WAS NOT ON ONE OF THEM. `auth.ts` wrote `<html lang="en">` and the other three
 * wrote `<html>`. English is what every one of these pages is written in, so the attribute is right and
 * its absence was the defect. `tests/document_shell_test.ts` asserts the four agree.
 *
 * `interactive-widget=resizes-content` IS HERE FOR THE SAME REASON: `auth.ts` was the page without it,
 * so the pairing page was the one page whose input bar the phone keyboard could push off the screen.
 * The comment that used to explain it lived in `web_page_html.ts`; it belongs on the one tag now, and it
 * is repeated below because this file is where a reader meets the tag.
 */
/**
 * THE HEAD, ON ITS OWN. A page that can hand its whole body over uses `documentShell`; a page whose
 * body is a large template that already exists (`auth.ts`, the pairing door) uses this and keeps its
 * own `<style>` where it is. Either way there is ONE head, and it is the one below.
 */
export const head = (title: string): string =>
  `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${title}</title>
${ICON_LINKS}
<!-- THE MANIFEST IS WHAT MAKES AN INSTALLED ICON OPEN A FIXED ADDRESS (card t20261028-100500-install).
     Without a start_url, iOS stores the address a person happened to be on when they pressed "Add to Home
     Screen" -- and the panel is reached with a single-use ?ticket= on it, so the icon reopened to
     "that ticket has already been used". The relay serves this file; an origin that does not (loomd itself)
     answers 404 and the browser ignores the link, which is why one head can carry it. -->
<link rel="manifest" href="/manifest.webmanifest">
<link rel="apple-touch-icon" href="/icons/loom-180.png">
<!-- Without this a phone lays the page out at ~980 CSS pixels and then zooms out: the fixed input bar and
     the panel become unreadable. interactive-widget keeps the log visible when the keyboard comes up
     instead of the bar being pushed under it. -->
<meta name="viewport" content="width=device-width, initial-scale=1, interactive-widget=resizes-content">`;

export const documentShell = (o: { title: string; css: string; body: string }): string => {
  // THE TAIL IS THIS FUNCTION'S TOO, AND A BODY THAT WRITES ONE IS REFUSED (2026-10-19).
  //
  // `web_page_html.ts` PAGE and the retired `settings_page.ts` each ended their own body with `</body></html>` as
  // well as handing the body over, so two of the four pages ended
  // `</script></body></html></body></html>` -- 14 bytes, and they reached `loomd/page_assets.json` and,
  // through the same PAGE, the relay client's committed document. A browser repairs a doubled tail, which
  // is why nothing ever failed: the defect was that the artifact a deploy uploads is not well formed, and
  // nothing in the tree said so. This refusal makes the mistake loud at BUILD time, the way
  // `splitDocument`'s second-`<script>` check one file over does, and `tests/document_shell_test.ts`
  // asserts the tail in both directions.
  if (/<\/body>\s*$|<\/html>\s*$/.test(o.body)) {
    throw new Error(
      "documentShell: the body ends with its own closing tag; the shell writes the tail - " +
        "a document ends with exactly one </body></html>",
    );
  }
  return head(o.title) + `<style>\n${o.css}</style></head><body>\n${o.body}</body></html>`;
};
