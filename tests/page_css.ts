/**
 * THE CSS A PAGE ITSELF BRINGS, RESOLVED FROM THE PAGE — one helper, because five tests used to slice
 * `<style>` out of an app page by hand and that block is a source FILE now (card t20261109-233649-9f35).
 *
 * `task-board/src/index.html` carries `<link href="board.css">` and the rules are in `src/board.css`; the
 * viewer's are in `src/viewer.css`, the examples' in `src/ttt.css` / `src/tally.css`. So "the page's own
 * CSS" is no longer a substring of the page: it is whatever the page LINKS (minus /theme.css, which is the
 * daemon's) plus any `<style>` block that is still there. This function reads exactly that, in DOCUMENT
 * ORDER — which is the order a browser applies them — so a caller's brace scan sees the sheet in the order
 * the page would.
 *
 * AND IT NAMES WHERE A RULE CAME FROM, because the tests that use it print a failure as a path and a line
 * (`where(offset)`), and an offset into a joined sheet is meaningless without one. That was the whole of
 * `page.index + lineAt(at)` when the rules were inline; it is the same sentence with a different file name.
 *
 * WHAT IT REFUSES: a page that links a sheet which is not there. A `<link>` and no file is not an empty
 * page's CSS, it is a broken build — the failure a test should show, not swallow.
 */
import { fromFileUrl, join } from "@std/path";

/** One chunk of a page's own CSS: its text, and the file it came from. */
interface Part {
  text: string;
  file: string;
}

export interface OwnCss {
  /** The page's bytes, as read — a caller that also wants the markup does not read it twice. */
  html: string;
  /** The CSS, in the order the page brings it. */
  sheet: string;
  /** "src/board.css:212" for an offset into `sheet`, for a test's failure message. */
  where(offset: number): string;
}

/** The CSS a page brings, from the page: `<link>`ed sheets other than /theme.css, and inline `<style>`. */
export async function ownCss(url: URL | string): Promise<OwnCss> {
  const page = url instanceof URL ? fromFileUrl(url) : url;
  const html = await Deno.readTextFile(page);
  const dir = page.slice(0, page.lastIndexOf("/"));
  const parts: Part[] = [];

  // DOCUMENT ORDER, both kinds of reference in one scan: a page that put its `<style>` before its `<link>`
  // would still be read the way the browser reads it.
  const REF = /<style\b[^>]*>([\s\S]*?)<\/style>|<link\b[^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = REF.exec(html)) !== null) {
    if (m[1] !== undefined) {
      parts.push({ text: m[1], file: page });
      continue;
    }
    const tag = m[0];
    const href = /\shref\s*=\s*"([^"]*)"/.exec(tag)?.[1];
    const rel = /\srel\s*=\s*"([^"]*)"/.exec(tag)?.[1] ?? "";
    if (href === undefined || !rel.includes("stylesheet")) continue;
    // THE DAEMON'S PALETTE IS NOT THIS PAGE'S CSS: /theme.css is served by loombot out of shared/theme.ts,
    // it is not a file beside the page, and it is the sheet this page is being compared AGAINST.
    if (href === "/assets/theme.css" || /^[a-z]+:\/\//i.test(href)) continue;
    const path = join(dir, href);
    parts.push({
      text: await Deno.readTextFile(path).catch(() => {
        throw new Error(
          page + " links " + href +
            ", which is not there. A page whose sheet is missing is a broken build, " +
            "not a page with no rules of its own",
        );
      }),
      file: path,
    });
  }

  const spans: { start: number; end: number; part: Part }[] = [];
  let sheet = "";
  for (const part of parts) {
    if (sheet !== "") sheet += "\n";
    spans.push({ start: sheet.length, end: sheet.length + part.text.length, part });
    sheet += part.text;
  }

  const where = (offset: number): string => {
    const span = spans.find((s) => offset >= s.start && offset < s.end) ?? spans[spans.length - 1];
    if (span === undefined) return page;
    const line = span.part.text.slice(0, Math.max(0, offset - span.start)).split("\n").length;
    return span.part.file + ":" + line;
  };

  return { html, sheet, where };
}
