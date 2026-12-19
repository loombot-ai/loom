/**
 * EVERY CLASS AND ID A BROWSER RIG ASKS THE PAGE FOR, CHECKED AGAINST THE PAGE - WITH NO BROWSER.
 *
 * WHY. The rigs in `test/browser-test/` drive a real Chrome and are not in `deno task check`, so a markup move
 * (a class renamed, an id dropped) left them asking for elements nothing draws any more, and nothing said so: on
 * 2026-12-20 `role_gate.ts` judged five roles over ZERO elements and failed early on `.piirowdel`, a class the
 * page had stopped drawing on 2026-12-02. This reads each rig's selectors out of its own source and asks whether
 * the product still carries each name, so the same move fails `deno task check` (through
 * `tests/browser_rigs_markup_test.ts`) on the commit that makes it.
 *
 * WHAT COUNTS AS A SELECTOR. Comments are stripped first (a comment naming a dead class is history, not a
 * query). Then, inside string literals only: a `#name` or `.name` that starts a selector or follows a selector
 * boundary (space, a quote, `>`, `+`, `~`, `,`, `(`, `[`, `:`), plus the bare names handed to `getElementById(...)` and
 * `classList.contains(...)`. A name is LIVE when it occurs in what the product ships: the built bundle
 * (`loombot/page_assets.json`, which carries no comments) and the comment-stripped sources of the page, the
 * daemon, the shared markup, the relay client and the library apps the viewer rigs open.
 *
 * WHAT IT CANNOT SEE: a selector assembled at run time from pieces, a class the RIG itself writes into a page it
 * serves (those are listed per rig in `NOT_THE_PRODUCTS` below, with the reason), and whether the element is where the rig
 * thinks it is - which is what the rig itself is for.
 *
 *   deno run -A tools/rig_selectors.ts --report     every rig, and the names it asks for that nothing draws
 */
import { join } from "@std/path";

const ROOT = decodeURIComponent(new URL("..", import.meta.url).pathname);

/** The product, as text: the trees whose bytes a browser rig's page is made of. */
const PRODUCT_DIRS = [
  "client",
  "shared",
  "loombot",
  "relay",
  "loom/library/file-viewer",
  "loom/library/task-board",
  "loom/library/building-a-loom-app",
];

/**
 * NAMES A RIG ASKS FOR THAT THE PRODUCT IS NOT MEANT TO DRAW, per rig file, each with its reason: an ABSENCE claim
 * (the rig asserts the page draws no such thing, so the name is gone on purpose), or something the rig draws itself
 * (the app page it serves into a frame, a probe element). Everything else a rig names has to be live.
 */
export const NOT_THE_PRODUCTS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "role_gate.ts": { ".blockrule": "absence: no rule under a block label (role 9)" },
  "app_frames_keep_their_docs.ts": { "#vis": "the rig's own app page" },
  "folder_check.ts": {
    "#listdir": "absence: the folder's path line went in 56940b00 (2026-11-08)",
  },
  "viewer_back_check.ts": {
    "#listdir": "absence: the folder's path line went in 56940b00 (2026-11-08)",
  },
  "codex_signin_local.ts": { ".c2lnbmF0dXJl": "not a selector: a JWT fixture's signature segment" },
  "frame_visit.ts": {
    "#appframe": "absence: the app's own document carries no frame of the panel's",
  },
  "relay_drawer_shots.ts": {
    "#accountpage": "the rig's own stand-in account page",
    "#acctdot": "absence: the phone's row carries no dot (2026-11-24)",
    ".chev": "absence: no chevron on a drawer row",
    ".rowglyph": "absence: the phone's row leads with no glyph span",
  },
  "remote_row_shots.ts": { ".chev": "absence: no chevron on the account row or the Settings row" },
  "settings_page_shots.ts": {
    ".chev": "absence: no chevron on any drawer row (the owner, 2026-11-26)",
    ".blockrule": "absence: no rule under a block label",
    ".settingshead": "absence: the settings page draws no bar of its own",
    ".settingsback": "absence: the settings page draws no back control of its own",
  },
};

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

/** The string literals of a (comment-stripped) source, template literals included whole. */
export function stringLiterals(src: string): string[] {
  const out: string[] = [];
  const re = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g;
  for (const m of src.matchAll(re)) out.push(m[0].slice(1, -1));
  return out;
}

/** Every `#id` and `.class` a rig's source asks the page for. */
export function selectorNames(src: string): { ids: Set<string>; classes: Set<string> } {
  const code = stripComments(src);
  const ids = new Set<string>();
  const classes = new Set<string>();
  // A TEMPLATE LITERAL IS USUALLY PAGE CODE, and page code has comments of its own: strip those too.
  for (const s of stringLiterals(code).map(stripComments)) {
    for (const m of s.matchAll(/(?:^|[\s>+~,(\[:"'`])([#.])([a-zA-Z_][\w-]*)/g)) {
      // A FILE NAME IS NOT A CLASS: `.ts`, `.json` and friends after a boundary are paths in a sentence.
      if (
        m[1] === "." &&
        /^(ts|js|json|md|png|html|css|log|txt|sh|svg|pdf|jpg|jpeg|webp|gif|loom|mjs)$/.test(m[2])
      ) {
        continue;
      }
      (m[1] === "#" ? ids : classes).add(m[2]);
    }
  }
  for (const m of code.matchAll(/getElementById\(\s*["'`]([\w-]+)["'`]/g)) ids.add(m[1]);
  for (const m of code.matchAll(/classList\.contains\(\s*["'`]([\w-]+)["'`]/g)) classes.add(m[1]);
  return { ids, classes };
}

async function walk(dir: string, out: string[]): Promise<void> {
  for await (const e of Deno.readDir(dir)) {
    const p = join(dir, e.name);
    if (e.isDirectory) {
      if (e.name === "node_modules" || e.name.startsWith(".")) continue;
      await walk(p, out);
    } else if (/\.(js|ts|css|html|json)$/.test(e.name) && !/_test\.ts$/.test(e.name)) out.push(p);
  }
}

/** The product's text, comments stripped, as one string to search. */
export async function productText(root = ROOT): Promise<string> {
  const files: string[] = [];
  for (const d of PRODUCT_DIRS) {
    try {
      await walk(join(root, d), files);
    } catch { /* a tree this checkout does not have */ }
  }
  const parts: string[] = [];
  for (const f of files) {
    const t = await Deno.readTextFile(f);
    parts.push(/\.(json|html)$/.test(f) ? t : stripComments(t));
  }
  return parts.join("\n");
}

/** Whether `name` occurs as a whole class/id token in the product text. */
export function live(product: string, name: string): boolean {
  const esc = name.replace(/[-]/g, "\\-");
  return new RegExp("(^|[^\\w-])" + esc + "($|[^\\w-])").test(product);
}

/** The names a rig asks for that the product does not carry, minus what the rig draws itself. */
export function deadNames(file: string, src: string, product: string): string[] {
  const own = new Set(Object.keys(NOT_THE_PRODUCTS[file] ?? {}));
  const { ids, classes } = selectorNames(src);
  const dead: string[] = [];
  for (const id of ids) if (!own.has("#" + id) && !live(product, id)) dead.push("#" + id);
  for (const c of classes) if (!own.has("." + c) && !live(product, c)) dead.push("." + c);
  return dead.sort();
}

if (import.meta.main) {
  const product = await productText();
  const dir = join(ROOT, "test/browser-test");
  const files = [...Deno.readDirSync(dir)].filter((e) => e.isFile && e.name.endsWith(".ts")).map((
    e,
  ) => e.name)
    .sort();
  let n = 0;
  for (const f of files) {
    const dead = deadNames(f, await Deno.readTextFile(join(dir, f)), product);
    if (dead.length) {
      n++;
      console.log(f + ": " + dead.join(" "));
    }
  }
  console.log(n + " rig(s) ask for names nothing draws");
}
