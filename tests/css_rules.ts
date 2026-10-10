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
      const sel = css.slice(selAt, i).trim();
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
