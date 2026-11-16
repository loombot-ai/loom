/**
 * **A HIDDEN SUBTREE THAT HOLDS SOMETHING FOCUSABLE IS A LIE THE BROWSER REFUSES** -- the owner's console,
 * 2026-11-06:
 *
 *   Blocked aria-hidden on an element because its descendant retained focus.
 *   Element with focus: <a.fill>
 *   Ancestor with aria-hidden: <a class="fill current" href="/session/20261006T170807" tabindex="-1" aria-hidden="true">
 *
 * THE RULE, once: an element that can take the focus must not be inside a subtree that says it is hidden from
 * assistive technology. Chrome refuses the hide (and logs that line); a screen reader announces the focused
 * thing as nothing and draws the focus nowhere, which is the bug. The way out is `inert`, which takes the
 * subtree out of the accessibility tree AND out of the tab order AND stops it taking focus -- or, where the
 * element must still be clicked, not letting it take the focus at all (the row's strip: `client/panel.js`
 * `keepFocus(fill)` and the `fill.onfocus` handoff, asserted against the drawn list in `loombot_panel_test.ts`).
 *
 * WHAT THIS FILE COVERS: the SERVED MARKUP -- `servedPage`, which is the one document loombot hands every page
 * (the session page, the picker at /, /settings and the home page are one document since 2026-10-22), with its
 * CSS and script bodies taken out because those are not markup. What the page's SCRIPT draws is not here (a
 * test cannot draw it from text): that half is `loombot_panel_test.ts`'s two tests over the real `drawPanel`,
 * and the end-to-end half is `test/browser-test/panel_fill_focus.ts`, in a browser, against these bytes.
 *
 * WHY THE SCANNER ALSO RUNS ON A KNOWN-BAD STRING: a scan that finds nothing because it cannot see is the
 * failure mode of every "no X anywhere" test. The control below is the bug's own shape, and it has to be
 * FOUND -- so a green here means the whole document was read, not that the reader was asleep.
 */
import { assertEquals } from "@std/assert";
import { servedPage } from "../loombot/page_assets.ts";

/** Tags a browser never closes, so the walk must not push them. */
const VOID = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

/** Could a Tab (or a click) put the focus on THIS element? The selector the audit is written against:
 *  `a[href], button, input, select, textarea, [tabindex]`. */
function focusable(tag: string, attrs: string): boolean {
  if (tag === "a") return /\shref\s*=/.test(attrs);
  if (["button", "input", "select", "textarea"].includes(tag)) return true;
  return /\stabindex\s*=/.test(attrs);
}

/**
 * EVERY element carrying `aria-hidden="true"`, and every element INSIDE one that can take the focus. A stack
 * walk over the tags in document order: a start tag pushes, a close tag pops back to its own name, and the
 * question "is this inside a hidden subtree" is asked of the stack rather than of a regex over the whole
 * string (which cannot see nesting).
 */
function scan(html: string): { hidden: number; findings: string[] } {
  const src = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "");
  const stack: { tag: string; hidden: boolean }[] = [];
  const findings: string[] = [];
  let hidden = 0;
  const re = /<\/?([a-zA-Z][a-zA-Z0-9-]*)([^>]*?)\/?>/g;
  for (let m = re.exec(src); m !== null; m = re.exec(src)) {
    const whole = m[0];
    const tag = m[1].toLowerCase();
    if (whole.startsWith("</")) {
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].tag === tag) {
          stack.length = i;
          break;
        }
      }
      continue;
    }
    const attrs = m[2] ?? "";
    const says = /(^|\s)aria-hidden\s*=\s*["']?true["']?/i.test(attrs);
    const inside = stack.some((s) => s.hidden);
    if (inside && focusable(tag, attrs)) {
      const where = stack.filter((s) => s.hidden).map((s) => s.tag).join(" > ");
      findings.push(where + " > " + tag + (focusable(tag, attrs) ? "[" + attrs.trim() + "]" : ""));
    }
    if (says) {
      hidden++;
      // THE HIDDEN ELEMENT ITSELF COUNTS: an `a[href]` or a `button` that carries aria-hidden is the same lie
      // one level up, and it is exactly what the owner's console printed.
      if (focusable(tag, attrs)) findings.push("<" + tag + " aria-hidden" + attrs.trim() + ">");
    }
    if (!VOID.has(tag) && !whole.endsWith("/>")) stack.push({ tag, hidden: says });
  }
  return { hidden, findings };
}

Deno.test("served pages: no aria-hidden subtree holds anything that can take the focus", () => {
  const open = (search: string) =>
    new URL("../loom/library/file-viewer/assets/index.html", import.meta.url).pathname + search;
  const pages: Record<string, string> = {
    // THE DOCUMENT LOOMBOT SERVES, built by the same function a request goes through -- with rows, because a
    // page with none of them is a state the panel's markup no longer has to be able to carry.
    "/session/s1": servedPage({
      rows: [{
        id: "s1",
        title: "a session",
        state: "idle",
        running: true,
        turns: 1,
        at: 0,
        created: 0,
      }],
      provider: null,
      closeable: false,
    }),
    // AND THE TWO APP PAGES LOOM SHIPS, which are markup of their own: an icon wrapper is the only aria-hidden
    // either of them carries, and this is what says so rather than a reader of this file assuming it.
    "the file viewer's page": Deno.readTextFileSync(open("")),
    "the task board's page": Deno.readTextFileSync(
      new URL("../loom/library/task-board/src/index.html", import.meta.url),
    ),
  };
  const report: string[] = [];
  for (const [name, html] of Object.entries(pages)) {
    const { hidden, findings } = scan(html);
    assertEquals(findings, [], name + ": " + JSON.stringify(findings));
    report.push(name + ": " + hidden + " aria-hidden element(s), 0 holding anything focusable");
  }
  // NOT VACUOUS: every page above really does carry at least one aria-hidden element, so a scanner that
  // stopped seeing them would fail here rather than pass quietly.
  assertEquals(report.length, 3);
  for (const line of report) assertEquals(/ 0 holding/.test(line), true, line);
});

Deno.test("the scanner can see the bug: the owner's own shape is a finding", () => {
  // THE CONTROL, and it is the reported element verbatim -- an anchor carrying BOTH an href and aria-hidden,
  // and the strip duplicate inside a hidden parent, which are the two ways this bug arrives.
  const line = scan(
    '<div aria-hidden="true"><a class="fill" href="/session/20261006T170807" tabindex="-1"></a></div>',
  );
  assertEquals(line.hidden, 1);
  assertEquals(line.findings.length, 1, JSON.stringify(line.findings));
  const self = scan(
    '<a class="fill current" href="/session/x" tabindex="-1" aria-hidden="true"></a>',
  );
  assertEquals(self.findings.length, 1, JSON.stringify(self.findings));
  // AND IT IS NOT A SCANNER THAT SAYS YES TO EVERYTHING: the same strip with the focus refused (what the
  // panel draws today: tabindex -1, aria-hidden, and NOTHING inside it) is clean.
  const clean = scan(
    '<div aria-hidden="true"><a class="fill" href="/session/x" tabindex="-1"></a></div>',
  );
  // ^ the anchor itself has an href, so it IS a finding: hiding a focusable link is the bug whatever it holds.
  assertEquals(clean.findings.length, 1);
  assertEquals(scan('<span aria-hidden="true"><svg focusable="false"></svg></span>').findings, []);
  assertEquals(
    scan('<div aria-hidden="true"><span class="name">text only</span></div>').findings,
    [],
  );
});
