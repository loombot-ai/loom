/**
 * EVERY CLASS AND ID A BROWSER RIG ASKS THE PAGE FOR, CHECKED AGAINST WHAT THE PRODUCT DRAWS - WITH NO BROWSER.
 *
 * WHY. The rigs in `test/browser-test/` drive a real Chrome and are not in `deno task check`, so a markup move
 * (a class renamed, an id dropped) left them asking for elements nothing draws any more, and nothing said so: on
 * 2026-12-20 `role_gate.ts` judged five roles over ZERO elements and failed early on `.piirowdel`, a class the
 * page had stopped drawing on 2026-12-02. This reads each rig's selectors out of its own source and asks whether
 * the product still DRAWS each name, so the same move fails `deno task check` (through
 * `tests/browser_rigs_markup_test.ts`) on the commit that makes it.
 *
 * WHAT A RIG ASKS FOR. Comments are stripped first (a comment naming a dead class is history, not a query). Then,
 * inside string literals only: a `#name` or `.name` that starts a selector or follows a selector boundary, plus the
 * bare names handed to `getElementById(...)` and `classList.contains(...)`.
 *
 * WHAT THE PRODUCT DRAWS. A name counts only where markup MAKES it, and only as what it is - a class as a class,
 * an id as an id: `class="..."` / `class: "..."` / `className = ...` / `setAttribute("class", ...)` and
 * `classList.add|toggle|replace(...)` for a class; `id="..."` / `id: "..."` / `.id = "..."` /
 * `setAttribute("id", ...)` for an id. The text searched is the built bundle (`loombot/page_assets.json`, what the
 * rigs serve) and the comment-stripped sources of the server-rendered markup and the library apps. A CSS rule
 * does NOT make a name live (a stylesheet keeps rules for elements nothing draws: `.piishapes {` outlived its
 * element), nor does the product's own querySelector (`closest("a.ws")` outlived `a.ws`), nor a word in prose.
 *
 * WHAT IS NOT ASKED. Two conventions in the rig's own source, so no list of exceptions is kept here: the argument of
 * `gone(".old")` (test/browser-test/lib/rig.ts) is a selector the rig asserts the page does NOT draw, and a name
 * with the `rig-` prefix is an element the rig draws itself (a stand-in page, a probe). An attribute value
 * (`a[href="#settings"]`) is not a name either.
 *
 * WHAT IT CANNOT SEE: a selector assembled at run time from pieces, and a class that is still drawn
 * but now marks something else (`#settingspage .block` meant the settings SECTION before every row was a `.block`)
 * - running the rig is the only answer to that.
 *
 *   deno run -A tools/rig_selectors.ts     every rig, and the names it asks for that nothing draws
 */
import { join } from "@std/path";

const ROOT = decodeURIComponent(new URL("..", import.meta.url).pathname);

/** The server-rendered markup and the apps the viewer rigs open, as sources. The page itself is the bundle. */
const SOURCE_DIRS = [
  "shared",
  "loombot",
  "relay",
  "loom/library/file-viewer",
  "loom/library/task-board",
  "loom/library/building-a-loom-app",
];

/** Strip `//` line comments and block comments. Crude by design: a lost token can only make the check stricter. */
export function stripComments(src: string): string {
  let out = "";
  let i = 0;
  let quote: string | null = null;
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (quote) {
      out += c;
      if (c === "\\") {
        out += n ?? "";
        i += 2;
        continue;
      }
      if (c === quote) quote = null;
      i++;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      quote = c;
      out += c;
      i++;
      continue;
    }
    if (c === "/" && n === "/") {
      while (i < src.length && src[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && n === "*") {
      const end = src.indexOf("*/", i + 2);
      i = end < 0 ? src.length : end + 2;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

/** The string literals of `src` (one that continues a `+` concatenation marked so), a template whole (its `${...}` parts inside it, nested templates and all). */
export function stringLiterals(src: string): string[] {
  const out: string[] = [];
  // The end of the literal opened at `i` (its quote), for a quote or a backtick.
  const end = (i: number): number => {
    const q = src[i];
    let j = i + 1;
    while (j < src.length && src[j] !== q) {
      if (src[j] === "\\") j += 2;
      else if (q === "`" && src[j] === "$" && src[j + 1] === "{") {
        let depth = 1;
        j += 2;
        while (j < src.length && depth > 0) {
          const c = src[j];
          if (c === '"' || c === "'" || c === "`") j = end(j) + 1;
          else {
            if (c === "{") depth++;
            else if (c === "}") depth--;
            j++;
          }
        }
      } else if (q !== "`" && src[j] === "\n") return j;
      else j++;
    }
    return j;
  };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '"' || c === "'" || c === "`") {
      const j = end(i);
      // A LITERAL THAT CONTINUES A CONCATENATION (`" + D + ".defaultView..."`) does not start a selector: it is
      // marked with a leading NUL, which is not a selector boundary.
      out.push(
        (/\+\s*$/.test(src.slice(Math.max(0, i - 40), i)) ? "\u0000" : "") + src.slice(i + 1, j),
      );
      i = j;
    }
  }
  return out;
}

const TAGS =
  "a|button|div|span|input|textarea|form|label|li|ul|ol|p|section|nav|header|footer|main|img|svg|select|option|iframe|h[1-6]|table|tr|td|pre|code|details|summary|dialog|body";
const SELECTOR = new RegExp(
  "(?:^|[\\s>+~,(\\[:\"'`])((?:" + TAGS + ")(?=[#.]))?([#.])([a-zA-Z_][\\w-]*)(?![\\w-]*\\()",
  "g",
);

/** Every `#id` and `.class` a rig's source asks the page for. */
export function selectorNames(src: string): { ids: Set<string>; classes: Set<string> } {
  // AN ABSENCE CLAIM IS NOT A QUERY FOR A LIVE NAME: `gone(".old")`'s argument is dropped, and so is an attribute
  // selector's value (`[href="#settings"]` names an address, not an id).
  const code = stripComments(src)
    .replace(/\bgone\(\s*(["'`])(?:\\.|(?!\1)[^\\])*\1\s*\)/g, "gone()")
    .replace(/\[\s*[\w-]+\s*[~|^$*]?=\s*(\\?["'])(?:(?!\1).)*?\1\s*\]/g, "[]");
  const ids = new Set<string>();
  const classes = new Set<string>();
  const take = (s: string, qualified: boolean) => {
    for (const m of s.matchAll(SELECTOR)) {
      // An element-qualified name (`a.ws`, `textarea#in`) counts only in a query's own argument: elsewhere in
      // page code `a.textContent` is a variable's property.
      if (m[1] && !qualified) continue;
      // A FILE NAME IS NOT A CLASS: `.ts`, `.json` and friends after a boundary are paths in a sentence.
      if (
        m[2] === "." &&
        /^(ts|js|json|md|png|html|css|log|txt|sh|svg|pdf|jpg|jpeg|webp|gif|loom|loombot|mjs|webmanifest)$/
          .test(m[3])
      ) {
        continue;
      }
      // A HEX COLOUR IS NOT AN ID (and `.map(` is a method call, not a class: SELECTOR's lookahead).
      if (m[2] === "#" && /^(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(m[3])) {
        continue;
      }
      // A NAME THE RIG DRAWS ITSELF says so with its prefix.
      if (m[3].startsWith("rig-")) continue;
      (m[2] === "#" ? ids : classes).add(m[3]);
    }
  };
  // A TEMPLATE LITERAL IS USUALLY PAGE CODE, and page code has comments of its own: strip those too.
  for (const s of stringLiterals(code).map(stripComments)) take(s, false);
  // THE QUERIES' OWN ARGUMENTS, wherever they are - in the rig, or in page code inside one of its templates.
  const query = /(?:querySelector(?:All)?|closest|matches)\(\s*(["'`])((?:\\.|(?!\1)[^\\])*)\1/g;
  for (const m of code.matchAll(query)) take(m[2], true);
  const own = (n: string) => n.startsWith("rig-");
  for (const m of code.matchAll(/getElementById\(\s*["'`]([\w-]+)["'`]/g)) {
    if (!own(m[1])) ids.add(m[1]);
  }
  for (const m of code.matchAll(/classList\.contains\(\s*["'`]([\w-]+)["'`]/g)) {
    if (!own(m[1])) classes.add(m[1]);
  }
  return { ids, classes };
}

/**
 * The string literals of ONE expression starting at `at`: up to the first `,` `;` `)` `}` `]` or newline at depth
 * 0 - so `className = "block" + (cur ? " current" : "")` yields both words, and a call's argument list all of its.
 */
function expressionStrings(text: string, at: number): string[] {
  const out: string[] = [];
  let depth = 0;
  for (let i = at; i < text.length && i < at + 2000; i++) {
    const c = text[i];
    if (c === '"' || c === "'" || c === "`") {
      let j = i + 1;
      while (j < text.length && text[j] !== c) j += text[j] === "\\" ? 2 : 1;
      out.push(text.slice(i + 1, j));
      i = j;
      continue;
    }
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") {
      if (depth === 0) break;
      depth--;
    } else if (depth === 0 && (c === "," || c === ";" || c === "\n")) break;
  }
  return out;
}

const WORD = /^[a-zA-Z_][\w-]*$/;
function words(strings: string[], into: Set<string>): void {
  for (const s of strings) {
    // A CLASS VALUE IS A FEW WORDS: a string with prose or markup in it (a template that draws a whole row) is not one.
    if (!/^[\w\s${}?:+()"'`.-]*$/.test(s) || s.length > 120) continue;
    // `${...}` is the run-time part of a template: its own literals are words too, the rest is not a name.
    for (const w of s.replace(/\$\{|\}/g, " ").split(/[\s"'`?:+()]+/)) {
      if (WORD.test(w)) into.add(w);
    }
  }
}

/** The ids and classes markup makes, in `text` (code or HTML, comments already gone). */
export function drawnIn(text: string): { ids: Set<string>; classes: Set<string> } {
  const ids = new Set<string>();
  const classes = new Set<string>();
  // An attribute in markup: class="a b" / id="x", quoted either way (a JSON-escaped quote is unescaped by now).
  for (const m of text.matchAll(/(?:^|[\s<"'`\\])class\s*=\s*\\?(["'])([^"'\n]*)/g)) {
    words([m[2]], classes);
  }
  for (const m of text.matchAll(/(?:^|[\s<"'`\\])id\s*=\s*\\?["']?([\w-]+)/g)) ids.add(m[1]);
  for (const m of text.matchAll(/(?:^|[\s<])class\s*=\s*([\w-]+)/g)) classes.add(m[1]);
  // Code that sets one: `class: ...`, `className = ...`, `.id = ...`, `id: "x"`, `setAttribute("class" | "id", ...)`.
  for (const m of text.matchAll(/(?:\bclass\s*:|\bclassName\s*(?::|=(?!=)))\s*/g)) {
    words(expressionStrings(text, m.index! + m[0].length), classes);
  }
  for (const m of text.matchAll(/(?:\.id\s*=(?!=)|\bid\s*:)\s*(["'`])([\w-]+)\1/g)) ids.add(m[2]);
  for (const m of text.matchAll(/setAttribute\(\s*["'](class|id)["']\s*,/g)) {
    words(expressionStrings(text, m.index! + m[0].length), m[1] === "id" ? ids : classes);
  }
  for (const m of text.matchAll(/classList\.(?:add|toggle|replace)\(/g)) {
    // toggle's second argument is a boolean expression; only its literals that are words count, which is harmless.
    words(expressionStrings(text, m.index! + m[0].length), classes);
  }
  // A HELPER THAT TAKES THE CLASS: `function provBit(cls, text) { ... s.className = cls; ... }` draws the literal
  // each call hands it, so `provBit("piiplace", ...)` draws .piiplace.
  // A minified one-letter name is reused across scopes, so a helper has a name of three letters or more.
  for (const m of text.matchAll(/function\s+([\w$]{3,})\s*\(\s*([\w$]+)[^)]*\)\s*\{/g)) {
    const body = text.slice(m.index! + m[0].length, m.index! + m[0].length + 400);
    const p = m[2].replace(/\$/g, "\\$");
    if (!new RegExp("(className\\s*=|class\\s*:)\\s*" + p + "\\s*[;,\\n}]").test(body)) continue;
    const call = new RegExp(
      "\\b" + m[1].replace(/\$/g, "\\$") + "\\(\\s*([\"'`])([\\w-]+)\\1",
      "g",
    );
    for (const c of text.matchAll(call)) classes.add(c[2]);
  }
  return { ids, classes };
}

async function walk(dir: string, out: string[]): Promise<void> {
  for await (const e of Deno.readDir(dir)) {
    const p = join(dir, e.name);
    if (e.isDirectory) {
      if (e.name === "node_modules" || e.name.startsWith(".")) continue;
      await walk(p, out);
    } else if (/\.(js|ts|html)$/.test(e.name) && !/_test\.ts$/.test(e.name)) out.push(p);
  }
}

function strings(v: unknown, out: string[]): void {
  if (typeof v === "string") out.push(v);
  else if (v && typeof v === "object") { for (const x of Object.values(v)) strings(x, out); }
}

/** Every id and class the product draws: the built bundle, and the server-rendered and app sources. */
export async function drawnNames(root = ROOT): Promise<{ ids: Set<string>; classes: Set<string> }> {
  const texts: string[] = [];
  strings(JSON.parse(await Deno.readTextFile(join(root, "loombot/page_assets.json"))), texts);
  const files: string[] = [];
  for (const d of SOURCE_DIRS) {
    try {
      await walk(join(root, d), files);
    } catch { /* a tree this checkout does not have */ }
  }
  for (const f of files) {
    if (f.endsWith("page_assets.json")) continue;
    const t = await Deno.readTextFile(f);
    texts.push(f.endsWith(".html") ? t : stripComments(t));
  }
  const ids = new Set<string>();
  const classes = new Set<string>();
  for (const t of texts) {
    const d = drawnIn(t);
    for (const n of d.ids) ids.add(n);
    for (const n of d.classes) classes.add(n);
  }
  return { ids, classes };
}

/** The names a rig's source asks for that the product does not draw. */
export function deadNames(
  src: string,
  drawn: { ids: Set<string>; classes: Set<string> },
): string[] {
  const asked = selectorNames(src);
  return [
    ...[...asked.ids].filter((n) => !drawn.ids.has(n)).map((n) => "#" + n),
    ...[...asked.classes].filter((n) => !drawn.classes.has(n)).map((n) => "." + n),
  ].sort();
}

/** Every rig and helper file, relative to `test/browser-test/`: the rigs at the top, the helpers in `lib/`. */
export function rigSources(dir = join(ROOT, "test/browser-test")): string[] {
  const ts = (d: string, pre: string) =>
    [...Deno.readDirSync(d)].filter((e) => e.isFile && e.name.endsWith(".ts")).map((e) =>
      pre + e.name
    );
  return [...ts(dir, ""), ...ts(join(dir, "lib"), "lib/")].sort();
}

if (import.meta.main) {
  const drawn = await drawnNames();
  const dir = join(ROOT, "test/browser-test");
  let n = 0;
  for (const f of rigSources(dir)) {
    const dead = deadNames(await Deno.readTextFile(join(dir, f)), drawn);
    if (dead.length) {
      n++;
      console.log(f + ": " + dead.join(" "));
    }
  }
  console.log(n + " rig(s) ask for names nothing draws");
}
