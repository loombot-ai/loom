/**
 * ONE CSS SHEET, ONE ELEMENT, ONE ANSWER: THE EFFECTIVE SIZE OF THAT ELEMENT'S TEXT.
 *
 * Here rather than inside one test file, because two of them read a size now: tests/app_input_size_test.ts
 * holds a TEXT ENTRY (a form control, or the container CodeMirror's contenteditable is mounted into) to
 * 16px on both app pages, and tests/app_reading_size_test.ts holds the viewer's READING BODY to the same
 * tier -- the same reason tests/css_rules.ts sits beside this file.
 *
 * WHY IT IS A MODEL AND NOT A GREP: a rule may be silent (`font: inherit`), an ancestor may be the only
 * place a size is named, a form control nothing sizes keeps the browser's own ~13.33px, and a page can
 * SPEND a name it does not carry (`var(--type-body)`, defined in shared/theme.ts, which is what the pages
 * link). The value is resolved out of THEME_CSS, and what an entry ends up at is computed from the
 * page's own <style> and the cascade this file models -- never by matching a string in the source.
 *
 * WHAT THE MODEL GIVES UP, said out loud: a size reached by a selector this file cannot read (a
 * descendant, a pseudo-class, an attribute) is not seen; a size in em/% is resolved against the page's
 * base only, and against nothing at all it FAILS rather than guesses.
 */
import { THEME_CSS } from "../shared/theme.ts";
import { rulesIn } from "./css_rules.ts";

/** The root font size an `em`/`rem` is resolved against: neither page sets html or :root, which is asserted. */
export const ROOT = 16;
/** The browser's own size for a form control that no rule sizes — BELOW sixteen, which is the trap. */
export const UA_CONTROL = 13.33;

export interface El {
  tag: string;
  id: string;
  classes: string[];
  type?: string;
}

/** Every form control the MARKUP carries: found here, so a page that adds one cannot slip past unnoticed. */
export function controlsIn(page: string): El[] {
  const out: El[] = [];
  for (const m of page.matchAll(/<(input|textarea)\b[^>]*>/g)) {
    const t = m[0];
    const attr = (k: string) => new RegExp("\\s" + k + '="([^"]*)"').exec(t)?.[1] ?? "";
    out.push({
      tag: m[1].toLowerCase(),
      id: attr("id"),
      type: attr("type"),
      classes: attr("class").split(/\s+/).filter((c) => c !== ""),
    });
  }
  return out;
}

/** ONE COMPOUND SELECTOR against one element: tag, #id, .class. Anything else is not this file's business. */
export function matches(sel: string, el: El): boolean {
  const s = sel.trim();
  if (s === "" || /[\s>+~,]/.test(s) || s.includes(":")) return false;
  const ids = [...s.matchAll(/#([\w-]+)/g)].map((m) => m[1]);
  const classes = [...s.matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
  const tag = (/^[a-z][\w-]*/i.exec(s) ?? [""])[0].toLowerCase();
  if (tag !== "" && tag !== el.tag) return false;
  if (!ids.every((i) => i === el.id)) return false;
  if (!classes.every((c) => el.classes.includes(c))) return false;
  return ids.length + classes.length + (tag === "" ? 0 : 1) > 0;
}

/** The cascade this file models, in two numbers: an id beats a class beats a tag, then source order. */
export function specificity(sel: string): number {
  const ids = (sel.match(/#[\w-]+/g) ?? []).length;
  const classes = (sel.match(/\.[\w-]+/g) ?? []).length;
  const tag = /^[a-z][\w-]*/i.test(sel.trim()) ? 1 : 0;
  return ids * 100 + classes * 10 + tag;
}

/**
 * EVERY DECLARATION ABOUT SIZE that matches one element, weakest first: `font-size`, and the `font` shorthand
 * (whose size is what a `font: inherit` or a `font: 15px/1.5 ...` really says). A shorthand and a longhand in
 * ONE rule are two entries here, in the order they are written — which is how the cascade reads them too.
 */
export function sizeDeclarations(
  sheet: string,
  el: El,
): Array<{ sel: string; prop: string; value: string; spec: number; at: number }> {
  const out: Array<{ sel: string; prop: string; value: string; spec: number; at: number }> = [];
  rulesIn(sheet, (sel, body, at) => {
    for (const one of sel.split(",")) {
      const compound = one.trim();
      if (!matches(compound, el)) continue;
      for (const d of body.matchAll(/(?:^|;)\s*(font-size|font)\s*:\s*([^;]+)/g)) {
        out.push({
          sel: compound,
          prop: d[1],
          value: d[2].trim(),
          spec: specificity(compound),
          at: at + (d.index ?? 0),
        });
      }
    }
  });
  return out.sort((a, b) => a.spec - b.spec || a.at - b.at);
}

/** A LENGTH as pixels, or NULL where this file cannot honestly resolve it (an `em` with no base). */
export function px(
  value: string,
  base: number | null,
  vars: Record<string, number>,
): number | null {
  const v = value.trim();
  const ref = /^var\(\s*--([\w-]+)\s*\)$/.exec(v);
  if (ref !== null) return vars[ref[1]] ?? null;
  const m = /^([\d.]+)(px|rem|em|%)?$/.exec(v);
  if (m === null) return null;
  const n = Number(m[1]);
  const unit = m[2] ?? "px";
  if (unit === "px") return n;
  if (unit === "rem") return n * ROOT;
  if (base === null) return null;
  return unit === "em" ? n * base : (n * base) / 100;
}

/** The size a `font` shorthand names: `inherit`, or the length before the ` / ` line-height. */
export function fontShorthandPx(
  value: string,
  base: number | null,
  vars: Record<string, number>,
): number | null {
  const v = value.trim();
  if (v === "inherit") return base;
  return px(v.split("/")[0].trim(), base, vars);
}

/**
 * THE THEME'S OWN SIZE NAMES, read out of the sheet both pages link — so a page can spend a value it does
 * not carry. They are the type scale's `--type-*` namespace minus ONE thing: the two `--type-face-*`
 * stacks, which are faces and not sizes, and a face read as a length would be a clash about nothing.
 * `--lh-*` needs no exclusion - it is in another namespace. A name defined twice with two different
 * values is a failure of its own: that IS a copy that drifted.
 */
export function themeSizes(): { vars: Record<string, number>; clashes: string[] } {
  const vars: Record<string, number> = {};
  const clashes: string[] = [];
  // THE OLD NAME SET CANNOT COME BACK: the same three values used to be declared a second time as
  // `--fs-body`/`--fs-ui`/`--fs-meta`, which is the copy this function's clash list exists to catch.
  if (/--fs-(?:body|ui|meta)\s*:/.test(THEME_CSS)) {
    clashes.push(
      "--fs-(body|ui|meta) is declared again: the three sizes have ONE name set, --type-*",
    );
  }
  for (
    const d of THEME_CSS.matchAll(/--(type-(?!face-)[\w-]+)\s*:\s*([^;]+);/g)
  ) {
    const n = px(d[2].trim(), null, {});
    if (n === null) {
      clashes.push("--" + d[1] + " is not a length this file can read (" + d[2].trim() + ")");
      continue;
    }
    if (vars[d[1]] !== undefined && vars[d[1]] !== n) {
      clashes.push("--" + d[1] + " is defined twice: " + vars[d[1]] + "px and " + n + "px");
    }
    vars[d[1]] = n;
  }
  return { vars, clashes };
}

export interface Reading {
  px: number | null;
  at: number;
  sel: string;
  said: string;
  why: string;
}

/**
 * WHAT ONE ENTRY ACTUALLY ENDS UP AT. The element's own most specific declaration wins; `inherit` or nothing
 * at all goes to the page's own base; a form control that nothing anywhere sizes keeps the browser's ~13.33px,
 * which is BELOW sixteen and is the trap this file exists for. NULL means unresolvable, said rather than
 * guessed — a red, never a pass.
 */
export function effectiveSize(
  sheet: string,
  el: El,
  base: number | null,
  vars: Record<string, number>,
): Reading {
  const mine = sizeDeclarations(sheet, el);
  const last = mine[mine.length - 1];
  const said = last === undefined ? "no rule of its own" : last.prop + ": " + last.value;
  if (last !== undefined && last.value !== "inherit") {
    const n = last.prop === "font-size"
      ? px(last.value, base, vars)
      : fontShorthandPx(last.value, base, vars);
    return {
      px: n,
      at: last.at,
      sel: last.sel,
      said,
      why: n === null ? "a value this file cannot resolve" : "the entry's own rule",
    };
  }
  if (base !== null) {
    return {
      px: base,
      at: last?.at ?? 0,
      sel: last?.sel ?? "-",
      said,
      why: "inherited from the page's own base",
    };
  }
  if (el.tag === "input" || el.tag === "textarea") {
    return {
      px: UA_CONTROL,
      at: 0,
      sel: last?.sel ?? "-",
      said,
      why: "no rule anywhere: a form control keeps the browser's own ~13.33px",
    };
  }
  return {
    px: null,
    at: last?.at ?? 0,
    sel: last?.sel ?? "-",
    said,
    why: "nothing sizes it and nothing is inherited",
  };
}
