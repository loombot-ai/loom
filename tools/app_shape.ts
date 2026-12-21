/**
 * ONE SHAPE FOR A LOOM APP — `deno task app-shape`. A GATE, cheap, offline, and it exits 1.
 *
 *     deno task app-shape            every app folder in the tree, against the shape below
 *
 * THE SHAPE (card t20261109-233649-9f35, the owner's `我觉得都应该重构，你觉得呢？这是统一的loombot app的shape`):
 *
 *     <app>/src/          HAND-WRITTEN: index.html, the page's app.js, its own <name>.css. Change it here.
 *     <app>/assets/       ONLY what `deno task build` writes. This is what the MCP registers (`--dir assets`)
 *                         and therefore exactly what a browser gets — so a byte here that no step makes is a
 *                         byte nobody can reproduce.
 *     <app>/deno.json     `deno task build`: esbuild, minified, a size table, and a second run that writes
 *                         nothing (the proof that assets/ IS the build's output).
 *     <app>/rules.ts      the app's mechanical half, at the top: `.ts` is never handed to a browser, so it
 *                         is not page bytes and does not belong in src/.
 *
 * WHY A GATE AND NOT A HABIT. Three of the tree's four apps were written before the shape existed, and the
 * fourth (the file viewer) is the one an agent does NOT copy — the example an agent copies when someone says
 * "make me an app" is `building-a-loom-app/example-ttt/`, so an example on the old shape teaches the old
 * shape. A convention with no gate is a preference; this is what makes the next app's author find out in
 * one second instead of in a review.
 *
 * THE SECOND RULE, WHICH IS ABOUT STYLES BEING ONE THING: /theme.css (shared/theme.ts) is the sheet every
 * app page links, and this gate refuses an app that REDEFINES a class it already answers — the same element
 * (the same tag, id and classes), for the same property, given a second value. That is how `.card`, `.btn`
 * and `.row` stay one shape across apps without anyone remembering to check: a page may define its own
 * LAYOUT (its grid, its lane, its ids, its `.pill`), and it may not re-answer what the shared sheet already
 * said.
 *
 * WHAT TO DO WITH A REAL CLASH, in order of preference:
 *   1. DELETE the app's copy and spend the theme's rule. Almost always right: the theme's value was
 *      measured once for every surface.
 *   2. If the app's value is genuinely a different thing (NOT the same component under the same name), the
 *      name is wrong — rename the app's class.
 *   3. Only if neither holds: add a named entry to ALLOWED below, with the reason and the date. That list is
 *      the one place a copy may live, and it is short by construction: every entry says what the theme got
 *      wrong for this page.
 * AND A GENUINELY NEW SHARED COMPONENT — an icon button, a menu panel, a table wrapper that a SECOND app now
 * wants — belongs in shared/theme.ts, not copied into the second app. Copying it is what the icon button did
 * on 2026-10-09 and tests/app_icon_test.ts exists because of it (see its header).
 *
 * WHAT THIS DOES NOT DECIDE, said here because it is the next question a reader has: which apps use a
 * component layer or Preact. `docs/ui.md`'s countable rule governs that (the board had 29 assembly sites,
 * the viewer 12 — 'either'), and the shape of the FOLDERS says nothing about it.
 *
 * WHAT IT CANNOT SEE, stated rather than implied: a declaration inside `@media`/`@container` is compared like
 * any other (the walk descends), but the CONDITIONS are not compared, so an app's `@media` override of a
 * theme property reads as a redefinition — which is the red-ward direction and the one this gate wants. A
 * rule reached only through a pseudo-class (`:hover`) is still a redefinition if the element and property
 * match. It does not run the build: `deno task build` twice, in the app, is what says assets/ is the build's
 * output (`tools/app_shape.ts` is offline and answers in milliseconds).
 */
import { fromFileUrl, join } from "@std/path";
import { THEME_CSS } from "../shared/theme.ts";

/** The tree this tool gates, wherever the checkout is. */
const ROOT = fromFileUrl(new URL("../", import.meta.url)).replace(/\/$/, "");

/**
 * Directories that are never walked. `dist/` is build output, `test/` holds the browser rigs' OWN pages
 * (served by a fake server from a scratch map, registered with nothing), `_removed/` is the library's
 * retirement folder, and the rest are not the repository's source.
 */
const SKIP_DIR = new Set([
  ".git",
  ".loom",
  "dist",
  "node_modules",
  "workspaces",
  "test",
  "_removed",
]);
/** The three folder names an app's page may sit in, and the reason each is read as the app's own child. */
const INNER = new Set(["page", "src", "assets"]);

/**
 * A class the theme answers and an app answers too, ON PURPOSE, with the reason and the date.
 *
 * EMPTY TODAY, and that is a fact rather than an unfinished list (measured 2026-11-09: the four apps'
 * selector subjects and the theme's share no element/property pair). It stays because the alternative to a
 * named exception is a comment nobody reads, and because the next real one has to be visible.
 */
const ALLOWED: readonly { app: string; cls: string; prop: string; why: string }[] = [];

// ── finding the apps ────────────────────────────────────────────────────────────────────────────────────

/** Every `.html` page in the tree, as a path relative to ROOT. */
async function pagesIn(dir: string, out: string[]): Promise<void> {
  for await (const e of Deno.readDir(dir)) {
    if (e.name.startsWith(".") || (e.isDirectory && SKIP_DIR.has(e.name))) continue;
    const p = dir + "/" + e.name;
    if (e.isDirectory) await pagesIn(p, out);
    else if (e.name === "index.html") out.push(p.slice(ROOT.length + 1));
  }
}

/**
 * ONE ENTRY PER APP, not one per page: an app's `src/`, `assets/` and a leftover `page/` all hold an
 * `index.html`, and they are three facts about one app. The app's root is the folder that HOLDS `src/`,
 * `page/` or `assets/` — or, on the old shape, the folder the page sits in.
 */
function appRootOf(page: string): string {
  const parts = page.split("/");
  const dir = parts.slice(0, -1).join("/");
  const name = parts[parts.length - 2] ?? "";
  return INNER.has(name) ? dir.split("/").slice(0, -1).join("/") : dir;
}

// ── the page's own CSS, and the theme's answers ─────────────────────────────────────────────────────────

/** One rule of a sheet: its selector text and its declaration block. Comments are gone. */
interface Rule {
  selector: string;
  body: string;
}

/**
 * A SHEET'S RULES, ONE AT A TIME — a brace scan, not a regex (a nested `@media` body must not end its
 * parent's rule), copied in shape from `tests/css_rules.ts` because a tool may not import a test helper.
 * Comments are stripped WHOLE: unlike the tests, nothing here reports a line number.
 */
function rulesIn(sheet: string): Rule[] {
  const clean = sheet.replace(/\/\*[\s\S]*?\*\//g, "");
  const out: Rule[] = [];
  const walk = (css: string) => {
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
      if (sel.startsWith("@")) walk(body);
      else out.push({ selector: sel, body });
      i = j;
      selAt = j;
    }
  };
  walk(clean);
  return out;
}

/** The ELEMENT a selector's last compound names: `#view.md a` is an `a`, and `.md code` is a `code`. */
function subjectOf(one: string): { key: string; classes: string[]; show: string } | null {
  const compounds = one
    .replace(/\[[^\]]*\]/g, "")
    .replace(/:{1,2}[a-zA-Z-]+(\([^)]*\))?/g, "")
    .split(/[>+~]|\s+/)
    .filter((c) => c !== "");
  const last = compounds[compounds.length - 1] ?? "";
  if (last === "") return null;
  const tag = (last.match(/^[a-zA-Z][a-zA-Z0-9-]*/) ?? [""])[0].toLowerCase();
  const id = (last.match(/#([A-Za-z0-9_-]+)/) ?? [])[1] ?? "";
  const classes = [...last.matchAll(/\.([A-Za-z0-9_-]+)/g)].map((m) => m[1]).sort();
  // THE KEY IS THE WHOLE SUBJECT: same tag, same id, same class set. Two rules with the same key paint the
  // same elements; two rules that merely share a class (`.md` and `.md code`) do not.
  // THE KEY is identity (same tag, id and class set); SHOW is how it is written in a message.
  const dotted = classes.map((c) => "." + c).join("");
  const show = tag + (id === "" ? "" : "#" + id) + dotted;
  return { key: tag + "#" + id + dotted, classes, show };
}

/** The properties a declaration block sets, with the value it sets them to. */
function declarationsOf(body: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const d of body.split(";")) {
    const at = d.indexOf(":");
    if (at < 0) continue;
    const prop = d.slice(0, at).trim();
    const value = d.slice(at + 1).trim();
    if (prop === "" || value === "") continue;
    out.set(prop, value);
  }
  return out;
}

/** One answer: which rule said it, and what it said. */
interface Answer {
  sel: string;
  value: string;
  classes: string[];
  /** The element as a reader writes it: `.card`, or `a` for the subject of `#view.md a`. */
  show: string;
}

/** WHICH ELEMENT, FOR WHICH PROPERTY, does a sheet answer — keyed to the subject compound. Classes only. */
function answersOf(sheet: string): Map<string, Map<string, Answer>> {
  const out = new Map<string, Map<string, Answer>>();
  for (const rule of rulesIn(sheet)) {
    const decls = declarationsOf(rule.body);
    if (decls.size === 0) continue;
    for (const one of rule.selector.split(",")) {
      const subject = subjectOf(one.trim());
      if (subject === null || subject.classes.length === 0) continue;
      let mine = out.get(subject.key);
      if (mine === undefined) {
        mine = new Map();
        out.set(subject.key, mine);
      }
      for (const [prop, value] of decls) {
        mine.set(prop, { sel: one.trim(), value, classes: subject.classes, show: subject.show });
      }
    }
  }
  return out;
}

const THEME = answersOf(THEME_CSS);

/** A directory's entries, or none: an absent folder is a finding of its own, not this function's throw. */
async function entriesIn(dir: string): Promise<Deno.DirEntry[]> {
  const out: Deno.DirEntry[] = [];
  try {
    for await (const e of Deno.readDir(dir)) out.push(e);
  } catch {
    // absent, and the caller says so in its own words
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Every `src/*.css` file of an app, and every `<style>` block a page still carries, as one fact. */
async function cssOf(
  app: string,
  pages: string[],
): Promise<{ file: string[]; css: string; inline: number }> {
  const files: string[] = [];
  const src = join(ROOT, app, "src");
  for (const e of await entriesIn(src)) {
    if (e.isFile && e.name.endsWith(".css")) files.push(e.name);
  }
  files.sort();
  let css = "";
  for (const name of files) css += await Deno.readTextFile(join(src, name));
  // A <style> block anywhere this app's page is HAND-WRITTEN: the root on the old shape, page/, or src/. The
  // copy inside assets/ is the build's, so counting it would report the same block twice and say a built page
  // still carries what its source no longer does.
  let inline = 0;
  let inlineCss = "";
  for (const p of pages) {
    if (p.includes("/assets/")) continue;
    const one = await inlineCssOf(join(ROOT, p));
    inline += new TextEncoder().encode(one).length;
    inlineCss += one + "\n";
  }
  // The RULES are checked wherever they are written, so an app still on the old shape is still asked the
  // theme question — its findings do not wait for its refactor to be judged.
  return { file: files, css: css + inlineCss, inline };
}

/** A page's own `<style>` blocks, in source order — empty where there is none, which is the requirement. */
async function inlineCssOf(path: string): Promise<string> {
  const page = await Deno.readTextFile(path).catch(() => "");
  const blocks: string[] = [];
  for (const m of page.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) blocks.push(m[1] ?? "");
  return blocks.join("\n");
}

// ── the checks ──────────────────────────────────────────────────────────────────────────────────────────

interface App {
  root: string;
  /** The page a browser loads, relative to ROOT. */
  page: string;
  shape: string[];
  findings: string[];
}

async function inspect(root: string, pages: string[]): Promise<App> {
  const shape: string[] = [];
  const findings: string[] = [];

  // ── (a) the folders, the build, and where the page lives ──────────────────────────────────────────────
  const srcPage = pages.find((p) => p === root + "/src/index.html");
  const anyPage = srcPage ?? pages.find((p) => p.endsWith("/index.html")) ?? "";
  if (srcPage === undefined) {
    shape.push(
      "its page is " + anyPage.slice(root.length + 1) +
        ", not src/index.html — hand-written page bytes " +
        "belong in src/, and assets/ is only what `deno task build` writes",
    );
  }
  const built = await Deno.stat(join(ROOT, root, "assets", "index.html")).then((s) => s.isFile)
    .catch(() => false);
  if (!built) shape.push("no assets/index.html — nothing proves a browser gets BUILT bytes");
  let build = "";
  const config = await Deno.readTextFile(join(ROOT, root, "deno.json")).catch(() => "");
  if (config === "") shape.push("no deno.json, so no `deno task build` of its own");
  else {
    try {
      const tasks =
        (JSON.parse(config) as { tasks?: Record<string, { command?: string } | string> })
          .tasks ?? {};
      const one = tasks["build"];
      build = typeof one === "string" ? one : one?.command ?? "";
      if (build === "") {
        shape.push("deno.json declares no `build` task — an app with no build is copied");
      }
    } catch {
      shape.push("deno.json is not JSON, so its `build` task cannot be read");
    }
  }
  const css = await cssOf(root, pages);
  if (css.file.length === 0) {
    shape.push("src/ holds no .css — the page's own rules belong there, not in a <style> block");
  }
  if (css.inline > 0) {
    shape.push(
      css.inline + " B of hand-written <style> in the page(s) — it belongs in src/<name>.css",
    );
  }

  // ── (b) the page links /assets/theme.css, and links its own sheet ──────────────────────────────────────
  // THE ADDRESS IS THE ASSET ONE (`7523e5d`: "one name per asset"), NOT `/theme.css` at the root: the palette
  // is served under /assets beside the page's own sheet, and a gate looking for the old name was RED on both
  // of the apps loom SHIPS for a link that had moved rather than for a page that had stopped linking it. The
  // two example apps under loom/library/building-a-loom-app still carry the old root link, and this gate now
  // names THAT, which is true: /theme.css answers nothing since 7523e5d.
  const page = await Deno.readTextFile(join(ROOT, anyPage)).catch(() => "");
  if (!page.includes('href="/assets/theme.css"')) {
    findings.push(
      anyPage.slice(root.length + 1) +
        " does not link /assets/theme.css — the palette is shared/theme.ts's, and " +
        "an app that does not link it will sometimes disagree with the panel around it",
    );
  }
  for (const name of css.file) {
    if (!page.includes(name)) {
      findings.push(
        anyPage.slice(root.length + 1) + " does not link " + name +
          " — built bytes nothing loads are dead " +
          "weight in assets/",
      );
    }
  }

  // ── (c) an app may define LAYOUT, and may not re-answer what /theme.css already answered ──────────────
  const mine = answersOf(css.css);
  for (const [key, answers] of mine) {
    const their = THEME.get(key);
    if (their === undefined) continue;
    for (const [prop, answer] of answers) {
      const shared = their.get(prop);
      if (shared === undefined) continue;
      const cls = answer.classes.find((c) => shared.classes.includes(c)) ?? answer.classes[0];
      if (ALLOWED.some((a) => a.app === root && a.cls === cls && a.prop === prop)) continue;
      findings.push(
        "redefines `" + cls + "` — /theme.css answers " + shared.show + " { " + prop + ": " +
          shared.value +
          " } and this app answers " + prop + ": " + answer.value +
          ". DELETE the app's copy, or rename the class if it is a different thing; a component a second " +
          "app wants belongs in shared/theme.ts, not copied into either",
      );
    }
  }

  return { root, page: anyPage, shape, findings };
}

// ── the report ──────────────────────────────────────────────────────────────────────────────────────────

const pages: string[] = [];
await pagesIn(ROOT, pages);
const roots = [...new Set(pages.map(appRootOf))].sort();
const apps: App[] = [];
for (const root of roots) {
  apps.push(await inspect(root, pages.filter((p) => appRootOf(p) === root)));
}

const pad = Math.min(Math.max(...apps.map((a) => a.root.length)), 52);
let red = 0;
console.log("\n  ONE SHAPE FOR A LOOM APP, " + apps.length + " app folder(s):\n");
for (const app of apps) {
  const ok = app.shape.length === 0 && app.findings.length === 0;
  if (!ok) red++;
  const line = "  " + (ok ? "ok   " : "RED  ") + app.root.padEnd(pad) + "  " + app.page;
  console.log(line);
  for (const s of app.shape) console.log("         shape: " + s);
  for (const f of app.findings) console.log("         rule:  " + f);
}
console.log(
  "\n  " +
    (red === 0
      ? "every app is src/ + assets/ + its own build, and none re-answers /theme.css"
      : red +
        " app(s) still on the old shape or answering a class the theme already answers"),
);
if (red > 0) {
  console.log(
    "\n  THE SHAPE: src/ is hand-written (index.html, app.js, <name>.css); assets/ is ONLY what\n" +
      "  `deno task build` writes and is what the MCP registers (`--dir assets`); `deno task build`\n" +
      "  esbuilds, minifies, prints the size table and prunes. See loom/library/file-viewer/build.ts,\n" +
      "  which is the model, and the card t20261109-233649-9f35.",
  );
}
if (red > 0) Deno.exit(1);
