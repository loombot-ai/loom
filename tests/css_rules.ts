/**
 * A SHEET'S RULES, ONE AT A TIME. A brace scan and not a regex: the viewer's sheet has @container blocks, and
 * a rule's body must not stop at a nested rule's brace. Comments are blanked first, THEIR NEWLINES KEPT, so
 * an offset into the blanked text is still the offset into the sheet as written.
 *
 * Here rather than inside one test file, because two of them read a sheet now: tests/app_icon_test.ts reads
 * the strip's gap, tests/app_input_size_test.ts reads what a text entry ends up at.
 */
export function rulesIn(
  sheet: string,
  visit: (sel: string, body: string, at: number) => void,
): void {
  const walk = (css: string, base: number) => {
    let i = 0;
    let selAt = 0;
    while (i < css.length) {
      if (css[i] !== "{") {
        i++;
        continue;
      }
      // **A SELECTOR IS ITS OWN LINE, NOT THE COMMENT ABOVE IT** (2026-12-03): the sheet is a CSS FILE, so a rule
      // may sit under a comment block and the raw slice between two rules starts with that comment. Comments are
      // blanked before this walk, but a blanked comment is still whitespace, and `trim()` alone leaves the
      // newlines that make `code.inline, .md code` compare unequal to itself. Collapsing the runs is what makes
      // a selector the same string however the file is laid out.
      const sel = css.slice(selAt, i).replace(/\s+/g, " ").trim();
      let j = i + 1;
      let depth = 1;
      while (j < css.length && depth > 0) {
        if (css[j] === "{") depth++;
        else if (css[j] === "}") depth--;
        j++;
      }
      const body = css.slice(i + 1, j - 1);
      if (sel.startsWith("@")) walk(body, base + i + 1);
      else visit(sel, body, base + i + 1);
      i = j;
      selAt = j;
    }
  };
  walk(sheet.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " ")), 0);
}

/**
 * THE DOCUMENT SIDE OF THE SAME QUESTION, and the reason it exists: A SHARED COMPONENT'S RULES ARE INLINED
 * INTO PAGES THAT DO NOT CARRY THE COMPONENT. `shared/web_shell_css.ts` interpolates `THEME_CSS`, so a rule
 * scoped to `.loom-menu-panel` sits in the session page's own bytes -- and on 2026-10-21 three page tests
 * read those bytes as if every rule in them reached that page: a panel's `z-index` counted as this page
 * setting one, a panel row's `:disabled` counted as a second answer for this page's buttons, and a panel
 * row's `display` counted as landing on the board's `#back` (a button in a different part of that page). A
 * selector reaches nothing when no element can satisfy it, and that is a question the MARKUP answers.
 *
 * RED-WARD, ALWAYS. This is a necessary condition and not a cascade. Attribute selectors and pseudo-classes
 * are dropped from a compound (a rule that reaches an element only through `:hover` cannot beat the user
 * agent's `[hidden]` either, and a red is the cheap direction). A sibling combinator is not modelled,
 * `+`/`~` being taken as satisfied. A component a page builds at RUNTIME is kept as a LOOSE element -- tags
 * inside a `<script>` or `<style>` body are not the page's tree but they are still its bytes, so a rule
 * naming one counts as reaching. And when the answer is "cannot tell", the answer is "reaches": a false red
 * makes somebody look, a false green is a switch going quiet on a phone.
 */
export interface MarkupEl {
  tag: string;
  id: string;
  classes: string[];
  /** The enclosing elements, NEAREST FIRST: [parent, grandparent, ...]. */
  inside: MarkupEl[];
}

/** Tags a browser never nests another element inside, so an unclosed one is not an enclosing element. */
const NOT_A_PARENT = new Set([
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

/** EVERY ELEMENT IN A DOCUMENT, each carrying the chain it sits inside. Comments are not markup. */
export function elementsIn(html: string): MarkupEl[] {
  const loose: MarkupEl[] = [];
  const tree = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(
      /<(script|style)\b([^>]*)>([\s\S]*?)<\/\1>/gi,
      (_all, open: string, attrs: string, body: string) => {
        // LOOSE: a tag-shaped string in a script body is a component the page may build, and it is
        // nobody's ancestor -- so it can be NAMED by a rule without standing in an element's chain.
        for (const el of scanTags(body)) loose.push({ ...el, inside: [] });
        return "<" + open + attrs + "></" + open + ">";
      },
    );
  return scanTags(tree).concat(loose);
}

function scanTags(html: string): MarkupEl[] {
  const out: MarkupEl[] = [];
  const stack: MarkupEl[] = [];
  const tag = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/g;
  let m: RegExpExecArray | null;
  while ((m = tag.exec(html)) !== null) {
    const name = (m[2] ?? "").toLowerCase();
    const attrs = m[3] ?? "";
    if (m[1] === "/") {
      for (let k = stack.length - 1; k >= 0; k--) {
        if (stack[k]!.tag === name) {
          stack.length = k;
          break;
        }
      }
      continue;
    }
    const el: MarkupEl = {
      tag: name,
      id: attribute(attrs, "id"),
      classes: attribute(attrs, "class").split(/\s+/).filter((c) => c !== ""),
      inside: [...stack].reverse(),
    };
    out.push(el);
    if (!NOT_A_PARENT.has(name) && !/\/\s*$/.test(attrs)) stack.push(el);
  }
  return out;
}

function attribute(attrs: string, name: string): string {
  // `(?:^|\s)` and NOT `\b`: "data-id" has a word boundary before its "id", so `\b` reads that as the
  // element's own id -- inventing an element the page does not have, and naming a rule against it.
  const both = new RegExp("(?:^|\\s)" + name + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)')");
  const found = attrs.match(both);
  return found?.[1] ?? found?.[2] ?? "";
}

/**
 * CAN THIS SELECTOR REACH AN ELEMENT OF THIS DOCUMENT? The question a page test asks of a sheet that now
 * carries a shared component's rules: no element here can satisfy `.loom-menu-panel > button`, so that rule
 * decides nothing about this page -- it is bytes, not an answer.
 */
export function canReach(html: string, selector: string): boolean {
  const els = elementsIn(html);
  return selector.split(",").some((one) => els.some((el) => reaches(one.trim(), el)));
}

/**
 * ONE SELECTOR (no comma) against ONE ELEMENT: the rule's subject is the last compound, and the rest of the
 * chain has to be satisfied ABOVE the element. `#back` is a `button`, and `.loom-menu-panel > button` is a
 * button whose PARENT is the panel -- which is not the same claim, and it is the difference between a rule
 * that reaches this element and one that merely mentions its tag.
 */
export function reaches(part: string, el: MarkupEl): boolean {
  const seq: Array<{ comb: string; compound: string }> = [];
  let comb = " ";
  for (const token of part.match(/[^>+~]+|[>+~]/g) ?? []) {
    if (token === ">" || token === "+" || token === "~") {
      comb = token;
      continue;
    }
    for (const word of token.trim().split(/\s+/)) {
      if (word === "") continue;
      seq.push({ comb, compound: word });
      comb = " ";
    }
  }
  if (seq.length === 0) return true;
  const subject = seq[seq.length - 1]!;
  if (!compoundMatches(subject.compound, el)) return false;
  let at = 0;
  for (let i = seq.length - 2; i >= 0; i--) {
    const step = seq[i]!;
    // A SIBLING IS NOT MODELLED: a rule that reaches only through one is reported, not dropped.
    if (step.comb === "+" || step.comb === "~") return true;
    if (step.comb === ">") {
      if (at >= el.inside.length) return false;
      if (!compoundMatches(step.compound, el.inside[at]!)) return false;
      at++;
      continue;
    }
    let found = -1;
    for (let k = at; k < el.inside.length; k++) {
      if (compoundMatches(step.compound, el.inside[k]!)) {
        found = k;
        break;
      }
    }
    if (found < 0) return false;
    at = found + 1;
  }
  return true;
}

/** ONE COMPOUND (no combinator left in it) against one element: #id, .class and a leading tag. */
export function compoundMatches(compound: string, el: MarkupEl): boolean {
  const bare = compound
    .replace(/\[[^\]]*\]/g, "")
    .replace(/:{1,2}[a-zA-Z-]+(\([^)]*\))?/g, "")
    .trim();
  if (bare === "" || bare === "*") return true;
  const ids = [...bare.matchAll(/#[a-zA-Z0-9_-]+/g)].map((m) => m[0].slice(1));
  if (ids.some((i) => i !== el.id)) return false;
  const classes = [...bare.matchAll(/\.[a-zA-Z0-9_-]+/g)].map((m) => m[0].slice(1));
  if (!classes.every((c) => el.classes.includes(c))) return false;
  const name = bare.match(/^[a-zA-Z][a-zA-Z0-9-]*/)?.[0].toLowerCase() ?? "";
  return name === "" || name === el.tag;
}

/**
 * **A SHEET WITH ITS WHITESPACE FOLDED** (2026-12-03). The sheets are CSS FILES now, so a rule may be written
 * across lines - and an assertion that looks for a declaration in one is asking about the DECLARATION, not
 * about how the file happened to be laid out. Folding both sides is what makes that the question.
 *
 * It is here rather than in each test because the alternative was forty `.replace(/\s+/g, "")` calls, and a
 * test that forgets one is a test that goes red for a reformat.
 */
export const minified = (css: string): string => css.replace(/\s+/g, "");
