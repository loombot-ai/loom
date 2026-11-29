// THE GATE ON A PAGE'S CLIENT CODE, AND THE THREE FAILURES OF 2026-10-06 IT EXISTS FOR.
//
// A page's script used to be CODE NOBODY READ: it was assembled at import time out of template literals
// -- PANEL_JS, PAGE_JS, PARSER_JS and whatever a page builder added of its own -- and the browser was the
// first and only thing that ever parsed the result. `deno check` and `deno lint` saw the LITERAL, never
// its contents, and three of these shipped on 2026-10-06:
//
//   1. after a merge, devPost/devRefresh still called authOk(), which the merge had deleted -- two
//      ReferenceErrors on main, with both static gates green.
//   2. the second of those two sites was reported by a test as "the list was not drawn", which is what an
//      undefined name looks like from the outside: a symptom, never the fault.
//   3. the composer's growth and draft lived in PAGE_JS while `/` inlines only PANEL_JS, so one
//      `<textarea id="in">` behaved differently on two pages -- found only by typing in a real browser.
//
// **WHAT CHANGED ON 2026-10-15 IS WHERE THE CODE IS, NOT WHAT THIS CHECKS.** The client is real modules
// under `client/` now, bundled by `tools/page_build.ts`, and `deno fmt`, `deno lint` and `deno check` all
// read the files themselves. Two things still need a gate, and the second is the one no compiler has:
//
//   * A BUNDLER RESOLVES IMPORTS AND SAYS NOTHING ABOUT A FREE NAME. `esbuild` leaves an identifier no
//     module declares as a global reference, so a call to a function that no longer exists still builds
//     green and still throws in a browser. That is failure 1.
//   * A PAGE CAN LOAD A MODULE ANOTHER PAGE DOES NOT, and a behaviour that belongs to an element BOTH
//     pages ship has to be on both. That is failure 3, stated as a contract in SHARED_WITH_THE_ELEMENT.
//
// WHAT IT CHECKS, in the words the codebase already uses:
//
//   every name a module USES is declared in that module, imported (and so declared by another module the
//   same page loads), declared by a file the DOCUMENT loads ahead of it, or a name the DOM itself provides.
//
// HOW THE PAGE-TO-MODULE MAPPING IS OBTAINED: from the imports. Each page's ENTRY POINT (`page_assets.ts`
// `ENTRIES`, the same list the bundler builds from) is walked depth first, dependencies first, and the
// modules it reaches -- plus the files the document loads before it -- are that page's script. There is no
// hand-kept list of which module goes on which page: add an import and this moves with it, and take a
// module out and every use of a name it declared is reported BY NAME.
//
// THE MACHINERY IS TYPESCRIPT'S OWN, not a parser written here. Each module is written to a temp file with
// `// @ts-check`, `/// <reference lib="dom" />` and ITS IMPORT STATEMENTS REMOVED -- a specifier would not
// resolve from a temp directory, and a name an import brings in is a cross-module reference this gate
// counts rather than a fault. The exports STAY, which is what makes the temp file a MODULE to TypeScript.
// One `deno check` over all of them then reports:
//
//   TS2304/TS2552  an identifier nothing IN THAT MODULE declares. That is the candidate set: each one is
//                  resolved against the modules before it on the page (legal, and counted) and reported
//                  only if no earlier module on that page declares it either.
//   TS2451/TS2300  one name declared twice in one module, which is a SyntaxError in the browser -- and
//                  reported by THIS check since the move, with no second parser: a temp file carrying an
//                  `export` is a module to TypeScript, where a duplicate is an error. It used to need a
//                  `deno lint` run, because a .js file with no export is a SCRIPT, where two function
//                  declarations of one name are legal (and on a classic page the browser agrees).
//   TS1xxx         the module does not parse at all -- the class the stray-escaping bug belonged to.
//
NaN;

import { PAGE } from "../shared/web_page_html.ts";
import { pairingRoute } from "./auth.ts";
// THE FILES A PAGE LOADS BEFORE ITS OWN SCRIPT, from the runtime module that writes them into the
// document: the list is one list (`page_assets.ts` `BEFORE`), so the gate checks the declaration of
// `katex` exactly where the browser gets it and a name taken off that list is reported by name. `ENTRIES`
// is the same idea for the script itself, and `INLINE` is the bytes the door's page carries inline.
import { ENTRIES, INLINE, type PageKind, scriptsBefore } from "./page_assets.ts";
// THE TWO LINES a document writes AHEAD of a page's script: names this gate has to be able to resolve, and
// the one place their spelling is declared.
import { BOOT_MARKERS } from "./page_boot.ts";
import { rootUrl } from "../loom/root.ts";

/**
 * ONE PIECE OF A PAGE'S SCRIPT: a module of the client, or a file/line the document supplies ahead of it.
 *
 * A module's `text` is its SOURCE with the import statements taken out (`pageModules`), and its `key` is the
 * module's own path -- so a failure names the file a person opens rather than a literal inside another one.
 */
export interface ScriptChunk {
  /** Stable across pages and across runs: the temp file and the failure message are named after it. */
  key: string;
  /** Where the bytes come from, for a reader: a repo path, or a file and what serves it. */
  from: string;
  text: string;
  /**
   * A THIRD-PARTY FILE, INLINED VERBATIM: checked for what a page can be wrong ABOUT here, and not
   * type-checked at all (see PRELUDE_VENDORED, which says exactly what is still asserted and why the
   * other vendored bundle in this tree is already outside fmt and lint).
   */
  vendored?: boolean;
}

/** A page as loombot builds it: the whole document, its script blocks, and the pieces of its script. */
export interface Page {
  /** The address this document is served at. */
  at: string;
  html: string;
  /** The attributes of each script block, in document order ("" for a plain `<script>`). */
  tags: string[];
  /** Every script block's body, in document order. Empty for a page whose script is a bundled file. */
  body: string;
  /** The source this page adds of its own, e.g. "loombot/home_page.ts own script". */
  from: string;
  /**
   * WHAT THIS PAGE'S SCRIPT IS, in the order the browser runs it: the files the document loads ahead of it
   * (`katex`, the boot lines), then the modules of its entry point, dependencies first.
   */
  chunks: ScriptChunk[];
}

export interface Finding {
  /** Where it is: `page "/" -> loombot/home_page.ts own script`, or a string shared by pages. */
  where: string;
  /** The line INSIDE that string, so the number means something in the file it names. */
  line: number;
  code: string;
  /** The identifier, when the fault is about one. */
  name: string;
  /** How many sites in that string use it, when the fault is an undefined name. */
  sites: number;
  /** The source file the string comes from, for the line below. */
  file: string;
  /** The offending line itself, trimmed: a bare number needs arithmetic, this does not. */
  site: string;
  message: string;
}

/** A name a later string uses and an earlier string on the same page declares. Legal, and counted. */
export interface Crossref {
  page: string;
  from: string;
  name: string;
  declaredBy: string;
  /** How many sites in that string use the name. */
  sites: number;
}

export interface Report {
  /** Every distinct string, with the top-level names TypeScript says it declares. */
  strings: { key: string; from: string; pages: string[]; declared: string[] }[];
  /** The mapping itself, in the order the browser sees it, for a reader of the numbers. */
  order: { page: string; chunks: { from: string; declared: number }[] }[];
  cross: Crossref[];
  findings: Finding[];
  checkMs: number;
  docMs: number;
  lintMs: number;
}

/** A module of a page's script, as a chunk: its imports are removed, so the names they carried become the
 * gate's cross-module references -- `from` says which module, and the rule below resolves them against the
 * modules before it on the page. The EXPORTS stay: they are what makes the temp file a module, and what
 * `deno doc` reads the declared names out of. */
function moduleChunk(path: string): ScriptChunk {
  return { key: path, from: path, text: withoutImports(Deno.readTextFileSync(rootUrl(path))) };
}

/**
 * THE MODULES A PAGE'S SCRIPT IS, dependency first: the entry point's imports, walked transitively.
 *
 * DEPENDENCIES FIRST IS LOAD-BEARING, and it is why this is a walk and not a set: the rule below resolves a
 * free name against the modules EARLIER in this list, so a module has to come after everything it imports.
 * A cycle would have no such order, which is a fact about this client rather than about the gate: it has
 * none, and one would be a build error the day esbuild met it.
 */
export function pageModules(entry: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const visit = (path: string): void => {
    if (seen.has(path)) return;
    seen.add(path);
    const text = Deno.readTextFileSync(rootUrl(path));
    for (const spec of specifiers(text)) {
      // A BARE SPECIFIER IS NOT A MODULE OF OURS: everything the client imports is a relative path.
      if (!spec.startsWith(".")) continue;
      // A `.ts` SPECIFIER IS WALKED TOO, AND ITS TEMP FILE IS WRITTEN AS A `.ts` (2026-10-31). The rule used
      // to be that no module under `client/` imports one (measured 2026-10-17: not one specifier in `client/`
      // ended in `.ts`), and `client/panel.js` broke it: the client reads `relay/seam.generated.ts` (and read
      // `shared/account_line.ts` for the row's machine name until 2026-11-09). The WALK never
      // needed the proviso - it reads source text, and esbuild compiles a `.ts` into the bundle exactly as it
      // compiles a `.js`. What did need it is the temp file the two readers below are pointed at: see
      // `chunkPath`, where a `.js` name and TypeScript text was a syntax error for both of them.
      visit(join(path, spec));
    }
    out.push(path);
  };
  visit(entry);
  return out;
}

/** The import statements of a module, in the order they are written. */
function importStatements(text: string): string[] {
  return [...text.matchAll(/^import\b[\s\S]*?["'][^"']+["'];?[ \t]*$/gm)].map((m) => m[0]);
}

/** What ONE import statement names, or null: its specifier. */
function specifierOf(statement: string): string | null {
  const m = /["']([^"']+)["'];?[ \t]*$/.exec(statement);
  return m === null ? null : m[1];
}

/** What an import statement names, in the order it is written. */
function specifiers(text: string): string[] {
  return importStatements(text).map(specifierOf).filter((s) => s !== null);
}

/**
 * A module WITHOUT its import statements, which is what a temp file can be parsed as.
 *
 * The statement can span lines (a page's own import list is one name per line), so this is not a
 * line-based cut: it runs from an `import` at the start of a line to the end of the line the SPECIFIER
 * closes on. Nothing else is touched -- not a byte of the code, and not an export.
 */
function withoutImports(text: string): string {
  // A NAMESPACE IMPORT BINDS A NAME OF ITS OWN, AND IT IS LOCAL, so removing the statement leaves a free name
  // that is nobody's export (2026-10-17: `import * as platform from "./platform.js"` in `client/panel.js`, and
  // five uses of `platform` reported as undefined). Its members come from the module and this gate cannot see
  // through the object - what it checks is that a name HAS a declaration, not that a member is right - so the
  // binding is declared here and the statement goes. The WALK is unaffected: `pageModules` reads the raw
  // text, so the module it names is still in the page's list.
  const namespaced = text.replace(
    /^import\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s+from\s+["'][^"']+["'];?[ \t]*$/gm,
    "var $1 = {};",
  );
  // **AND AN ALIASED IMPORT BINDS THE NAME IT IS USED BY** (2026-11-29): `import { row as rowOf }` declares
  // `rowOf`, and a file that says `rowOf(...)` was reported as an undefined name because the export it names is
  // `row`. The statement is replaced by ONE declaration per name it binds, which is what the import made.
  return namespaced.replace(/^import\b[\s\S]*?["'][^"']*["'];?[ \t]*$/gm, (statement) => {
    const braces = /\{([\s\S]*?)\}/.exec(statement);
    if (braces === null) return "";
    const bound: string[] = [];
    for (const part of braces[1].split(",")) {
      const name = part.trim().replace(/^type\s+/, "").split(/\s+as\s+/).pop() ?? "";
      if (/^[A-Za-z_$][\w$]*$/.test(name)) bound.push("var " + name + ";");
    }
    return bound.join(" ");
  });
}

/** A repo path, from the file an import is written in and the specifier it names. */
function join(from: string, spec: string): string {
  const parts = from.split("/").slice(0, -1);
  for (const seg of spec.split("/")) {
    if (seg === "." || seg === "") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return parts.join("/");
}

/**
 * WHAT THE BUNDLER REPLACES BEFORE ANYTHING RUNS: the three names `tools/page_build.ts` `defines`.
 *
 * They are the flags the client's code is built with -- the dev-only region, and the two constants the
 * door's module used to take as arguments -- and esbuild substitutes them as CONSTANTS, so no file declares
 * them and TypeScript would report every use as an undefined name. This is where a page gets them, and it is
 * a chunk like any other: the list above is read out of the code that defines them, and a use survives the
 * build either way (a define with no name to replace is a no-op).
 */
const BUILT_WITH = [
  "var LOOM_DEV_ONLY = null;",
  // A FOURTH NAME, `LOOM_REMOTE`, LIVED HERE FOR ONE DAY: the RELAY CLIENT was a branch of `remote.js`
  // (`if (!LOOM_REMOTE) return;`) and the local build was supposed to drop it. MEASURED 2026-10-14: a
  // define cuts a BRANCH and not an IMPORT, so the branch went and `@noble` and the relay's transport came
  // with it into `loombot/page_assets.json` (session page 81,503 -> 143,800 bytes, none of it reachable).
  // The two builds now disagree about a FILE (`tools/page_build.ts` `localRemote`), the define is gone,
  // and the same safety applies to the three below: a name that is NOT one of the bundler's defines is
  // still reported, which `tests/page_script_names_test.ts` proves with a mutation.
  // THE CAPABILITY FLAGS THE TRIM USES (2026-10-17): `client/panel.js` gates the device UI on these, and
  // `tools/client_build.ts` `REMOTE_CAPS` sets them to false for the RELAY CLIENT, so the LOCAL CLIENT has to
  // declare them too or every use here is an undefined name.
  "var LOOM_CAPS_DEVICES = true;",
  "var LOOM_DEVICE_PREFIX = null;",
  "var LOOM_DOOR = null;",
].join("\n");

/** The regex a served document's script blocks are found with. */
const SCRIPT_RE = /<script([^>]*)>([\s\S]*?)<\/script>/g;

function scriptBlocks(html: string): { tags: string[]; body: string } {
  const tags: string[] = [];
  const bodies: string[] = [];
  for (const m of html.matchAll(SCRIPT_RE)) {
    tags.push(m[1].trim());
    bodies.push(m[2]);
  }
  return { tags, body: bodies.join("\n") };
}

/**
 * WHAT A DOCUMENT PUTS IN FRONT OF A PAGE'S SCRIPT, as chunks: the files it loads (`page_assets.ts`
 * `scriptsBefore`) and the two boot lines (`page_boot.ts`).
 *
 * The list is READ FROM THE CODE THAT WRITES THEM, which is what makes taking one away a fault this gate
 * NAMES rather than a rule it stops applying: remove `katex` from `BEFORE` and the tag leaves the document,
 * the declaration leaves this list, and the use of the name in `client/katex.js` is reported.
 */
function providedChunks(kind: PageKind | null): ScriptChunk[] {
  const out: ScriptChunk[] = [{
    key: "defines",
    from: "tools/page_build.ts, replaced by the bundler (defines)",
    text: BUILT_WITH,
  }];
  if (kind !== null) {
    for (const p of scriptsBefore()) {
      out.push({
        key: p.name,
        from: p.source + ", served as its own script ahead of this page's (" + p.url + ")",
        text: p.text,
        vendored: true,
      });
    }
  }
  // THE BOOT LINES ARE NOT IN EVERY DOCUMENT: `servedPage` writes them for the three pages it serves,
  // and /pairing is built by `auth.ts` and carries neither. A name resolved against a line the page does
  // not have would be a false pass.
  if (kind !== null) {
    out.push({
      key: "boot",
      from: "loombot/page_boot.ts, written into the document ahead of this page's script",
      text: BOOT_MARKERS.panel + "\n" + BOOT_MARKERS.provider + "\n",
    });
  }
  return out;
}

/**
 * THE DOOR'S PAGE, CUT AT THE BYTES IT INLINES: `auth.ts` writes `INLINE.device` into its one module
 * script, and this says which part of that script is around them -- because a failure has to name the
 * piece a person edits, and because the page's own code comes AFTER those bytes in the same module.
 */
function deviceParts(at: string, body: string, from: string): ScriptChunk[] {
  const dev = INLINE.device;
  const i = body.indexOf(dev);
  if (i < 0) throw new Error(at + " does not carry the door's own bytes");
  const out: ScriptChunk[] = [];
  const before = body.slice(0, i);
  if (before.trim() !== "") {
    out.push({ key: "pairing:prologue", from: from + " (part 1)", text: before });
  }
  const after = body.slice(i + dev.length);
  if (after.trim() !== "") {
    out.push({ key: "pairing:script", from: from + " (part 2)", text: after });
  }
  return out;
}

/**
 * Every page loombot serves, built by the code that serves it. `/` is not a third one: it is the SESSION
 * document with no session in it (2026-10-22, card t20261022-043219-09eb), so the page this gate walks for
 * `/session/<id>` is the page it walks for `/`.
 *
 * The list of PAGES is written here, and it has to be: nothing enumerates the route table for a reader.
 * What is NOT written here is what a page's script is MADE OF -- that comes from each page's entry point,
 * by its imports (`pageModules`), so a page that stops loading a module, or gains one, changes this check's
 * input by itself.
 */
export async function pages(): Promise<Page[]> {
  const sources = [
    {
      // **ONE ENTRY FOR ONE DOCUMENT** (cards t20261022-043219-09eb and t20261022-t20261023-024629-d583).
      // This list had three: `/session/<id>`, `/` and `/settings`, each walking a document of its own. There is
      // one document now - `/session/<id>`, `/`, `/settings`, `/settings/models` and `/settings/devices` are the
      // same bytes (`routes.ts` `page()`, and `tests/loombot_routes_test.ts` asserts the identity) - so three
      // walks of it would be one check reported three times. THE ADDRESS IS NAMED, not assumed:
      // `tests/loombot_routes_test.ts` is where "every address answers with this document" is a fact.
      // THE NAME IS `/` AND THE OTHER FOUR ADDRESSES ARE THE SAME DOCUMENT: `/session/<id>`, `/settings`,
      // `/settings/models`, `/settings/devices`. A gate entry per address would walk one document five times.
      at: "/",
      kind: "session" as PageKind,
      html: PAGE,
      from: "shared/web_page_html.ts own script",
    },
    {
      at: "/pairing",
      // NO KIND: the door's page is nobody's files, it is built by the route that answers for it.
      kind: null,
      // THE DOOR'S PAGE IS ASKED FOR PLAINLY, and that is also why this reader still reads markup: a request
      // with no accept-encoding is the one answer loombot does not encode (compress.ts), and a page's own
      // script is what this list is about.
      // `true` IS A PERSON AT THE DOOR: this reader is about which NAMES the script resolves, and the one
      // thing `codeShown` changes in it is a boolean constant. The arrival where the box goes up without an
      // ask is the one worth reading, because it is the branch a person's own request takes.
      html: await (await pairingRoute(new Request("http://127.0.0.1/pairing"), true)).text(),
      from: "loombot/auth.ts own script",
    },
  ];
  return sources.map((s) => {
    const { tags, body } = scriptBlocks(s.html);
    // A PAGE WHOSE SCRIPT IS A BUNDLED FILE: the document loads the files, and the modules are the script.
    // A PAGE THAT BUILDS ITS OWN SCRIPT (/pairing): the modules it carries are the door's, and the rest of
    // the script is read out of the document itself.
    const own = s.kind === null
      ? [...pageModules("client/device.js").map(moduleChunk), ...deviceParts(s.at, body, s.from)]
      : pageModules(ENTRIES[s.kind]).map(moduleChunk);
    // THE FILES THE DOCUMENT LOADS COME BEFORE THE MODULES THAT USE THEM, which is what the rule below
    // needs: a name is resolved against the chunks EARLIER on the page.
    const chunks = [
      ...providedChunks(s.kind),
      ...own,
    ];
    // A page can have TWO parts of its own script (the pairing page keeps a prologue before the door's
    // bytes and its real script after them), and a failure has to say which one.
    const total = new Map<string, number>();
    for (const c of chunks) total.set(c.from, (total.get(c.from) ?? 0) + 1);
    const seen = new Map<string, number>();
    for (const c of chunks) {
      if ((total.get(c.from) ?? 0) < 2) continue;
      const n = (seen.get(c.from) ?? 0) + 1;
      seen.set(c.from, n);
      c.from = c.from + " (part " + n + ")";
    }
    return { at: s.at, html: s.html, tags, body, from: s.from, chunks };
  });
}

/** What every file this gate writes begins with: the two lines that make a browser script checkable. */
const PRELUDE = '// @ts-check\n/// <reference lib="dom" />\n';
const PRELUDE_LINES = PRELUDE.split("\n").length - 1;

/**
 * WHAT A VENDORED STRING BEGINS WITH INSTEAD, and the two lines are the same length on purpose so every
 * line number this file computes keeps its meaning.
 *
 * WHY NOT CHECKED: this code is not ours and nothing useful can be said to us about it. A minified browser
 * bundle reports hundreds of implicit-anys and a diagnostic from the 1xxx range (an idiom of its own: a
 * void expression tested for truthiness) -- and 1xxx is the class this gate reads as "the string does not
 * parse at all", which is the one thing that would be worth knowing here and is not what it means. The
 * precedent is the tree's other vendored bundle: deno.json keeps loom/library/file-viewer/vendor/
 * codemirror.js out of BOTH fmt and lint for the same reason (and the same app's built `assets/`, which is
 * minified output rather than anybody's code).
 *
 * WHAT IS STILL CHECKED, and it is not nothing: the string is IN the page the split found it in (so
 * removing the inlining is a visible change), its DECLARATIONS count, so a name it provides resolves
 * rather than being reported as missing (katex, from the wrapper in web_katex_js.ts), and what would END
 * the script element is refused where the file is read (web_katex_js.ts `inlinable`).
 */
const PRELUDE_VENDORED = '// @ts-nocheck\n/// <reference lib="dom" />\n';

/** The codes that mean "this name is not declared" -- TS2304, and the three spellings around it. */
const UNDEFINED = new Set(["TS2304", "TS2552", "TS2591", "TS2584"]);
/** The codes that mean "this name is declared twice in one page's script". */
const REDECLARED = new Set(["TS2451", "TS2300", "TS2393", "TS2448"]);

const SYNTAX = /^TS1\d\d\d$/;

/**
 * WHAT A NAME CHECK CANNOT REACH: an element that two pages ship, whose BEHAVIOUR lives in one page's
 * string. Case 3 of 2026-10-06 was exactly this, and it was invisible to every checker INCLUDING the one
 * above: no name was undefined -- `/` had simply never been given the code that grows the composer and
 * remembers the draft, because that code lived in PAGE_JS, which `/` does not inline. Nothing in the text
 * says so; only the person who knows what a composer is.
 *
 * What can be checked is a contract, in the terms the fix itself used: these behaviours belong to the
 * composer, the composer is ONE element on every page that ships it, so every such page must carry them.
 *
 * The names are written here on purpose, and this is the one list in this file that has to be. A parser can
 * tell you whether a name exists; it can never tell you that a handler should have been attached. The cost
 * of the list is a loud failure the day one of these is renamed, which is what a contract is for -- rename
 * it and this must be renamed with it, in one place, deliberately.
 */
const SHARED_WITH_THE_ELEMENT: { marker: string; names: string[]; what: string }[] = [
  {
    marker: 'id="in"',
    names: ["autoGrow", "imeEnter", "saveDraft", "syncBarSpace"],
    what: "the composer's growth, draft and IME guard",
  },
];

interface Diag {
  code: string;
  message: string;
  file: string;
  line: number;
}

const DIAG_RE = /^(TS\d+) \[ERROR\]: (.*)$/;
const AT_RE = /^\s+at (file:\/\/\S+):(\d+):(\d+)$/;

function diagnostics(text: string): Diag[] {
  const out: Diag[] = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const m = DIAG_RE.exec(lines[i]);
    if (!m) continue;
    for (let j = i + 1; j < Math.min(i + 8, lines.length); j++) {
      const at = AT_RE.exec(lines[j]);
      if (at) {
        out.push({ code: m[1], message: m[2], file: at[1], line: Number(at[2]) });
        break;
      }
    }
  }
  return out;
}

function missingName(message: string): string {
  const m = /name '([^']+)'/.exec(message) ?? /name "([^"]+)"/.exec(message);
  return m ? m[1] : "";
}

/** The line a 1-based number names in a text, as it is written (indentation included). */
function lineText(text: string, line: number): string {
  return text.split("\n")[line - 1] ?? "";
}

const sourceCache = new Map<string, string[]>();

/**
 * The line of a repo file a snippet sits on -- and ONLY when it sits on exactly one, because a number that
 * is short by the height of the template literal above it is worse than no number at all. The page scripts
 * are literals, so a snippet's line inside the string is not its line in the file; this is what makes a
 * failure openable in an editor.
 */
function sourceLine(file: string, site: string): number | undefined {
  const trimmed = site.trim();
  if (trimmed === "" || file === "") return undefined;
  let lines = sourceCache.get(file);
  if (!lines) {
    try {
      lines = Deno.readTextFileSync(rootUrl(file)).split("\n");
    } catch {
      lines = [];
    }
    sourceCache.set(file, lines);
  }
  // The line WITH its indentation first: two call sites of one function differ by nothing else, and the
  // whole point of a line number is that it opens the file at the right place.
  const exact: number[] = [];
  const loose: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i] === site) exact.push(i + 1);
    else if (lines[i].trim() === trimmed) loose.push(i + 1);
  }
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) return undefined;
  return loose.length === 1 ? loose[0] : undefined;
}

async function denoRun(args: string[]): Promise<string> {
  const cmd = new Deno.Command(Deno.execPath(), {
    args,
    stdout: "piped",
    stderr: "piped",
    // NO_COLOR because the output is parsed. The parent environment is spread in as well: Deno MERGES this
    // option with the parent (measured 2026-10-06), so DENO_DIR survives -- said explicitly because a child
    // without it re-downloads every type definition this check depends on.
    env: { ...Deno.env.toObject(), NO_COLOR: "1" },
  });
  const out = await cmd.output();
  return new TextDecoder().decode(out.stdout) + new TextDecoder().decode(out.stderr);
}

export interface Options {
  /**
   * A synthetic string appended to one page's script, for the test that proves this gate can FAIL.
   *
   * Appended at the END of that page's script, so a name the page already has resolves and a name nothing
   * has does not -- the two-sided assertion, in one run.
   */
  also?: { page: string; chunk: ScriptChunk };
  /**
   * A STRING TAKEN OFF A PAGE, for the other half of the same proof: a page that no longer loads a file
   * it used to load must have its use of what that file declared reported BY NAME. The name is a chunk
   * key (`katex`), and the test that uses it removes the library the session page really loads.
   */
  without?: { page: string; key: string };
}

export async function checkPageScripts(opts: Options = {}): Promise<Report> {
  const list = await pages();
  if (opts.also) {
    const target = list.find((p) => p.at === opts.also!.page);
    if (!target) throw new Error("no page at " + opts.also.page);
    target.chunks.push(opts.also.chunk);
    target.body += "\n" + opts.also.chunk.text;
  }

  if (opts.without) {
    const target = list.find((p) => p.at === opts.without!.page);
    if (!target) throw new Error("no page at " + opts.without.page);
    const had = target.chunks.some((c) => c.key === opts.without!.key);
    if (!had) throw new Error(opts.without.page + " has no string '" + opts.without.key + "'");
    target.chunks = target.chunks.filter((c) => c.key !== opts.without!.key);
  }

  const chunkOf = new Map<string, ScriptChunk>();
  for (const p of list) {
    for (const c of p.chunks) if (!chunkOf.has(c.key)) chunkOf.set(c.key, c);
  }

  const dir = await Deno.makeTempDir({ prefix: "loom-page-scripts-" });
  try {
    const stem = (s: string) => s.replace(/[^A-Za-z0-9]+/g, "_");
    // A CHUNK KEEPS ITS OWN EXTENSION (2026-10-31). Every chunk was written as `.js` until `client/panel.js`
    // began importing a `.ts` module (the row's machine name, 2026-10-29, gone 2026-11-09; the seam's own copy
    // today). A `.js` temp file holding `export interface`
    // is a SYNTAX ERROR to both readers below - `deno check` reported it as a finding on a page that is
    // fine, and `deno doc` answered with a warning instead of JSON, which threw out of this function and
    // failed all three tests in `tests/page_script_names_test.ts`. The EXTENSION of the module is what
    // decides how its text is read, so the write follows it.
    const chunkPath = new Map<string, string>();
    for (const [key, c] of chunkOf) {
      const path = dir + "/" + stem(key) + (key.endsWith(".ts") ? ".ts" : ".js");
      await Deno.writeTextFile(path, (c.vendored ? PRELUDE_VENDORED : PRELUDE) + c.text);
      chunkPath.set(key, path);
    }
    const pagePath = new Map<string, string>();
    for (const p of list) {
      const path = dir + "/page-" + stem(p.at) + ".js";
      await Deno.writeTextFile(path, PRELUDE + p.body);
      pagePath.set(p.at, path);
    }

    const t0 = Date.now();
    const checkText = await denoRun([
      "check",
      "--no-config",
      ...chunkPath.values(),
      ...pagePath.values(),
    ]);
    const checkMs = Date.now() - t0;
    const t1 = Date.now();
    const docText = await denoRun([
      "doc",
      "--private",
      "--json",
      "--no-config",
      ...chunkPath.values(),
    ]);
    const docMs = Date.now() - t1;

    const keyOf = (file: string): { key?: string; page?: string } => {
      for (const [key, path] of chunkPath) if (file.endsWith(path)) return { key };
      for (const [at, path] of pagePath) if (file.endsWith(path)) return { page: at };
      return {};
    };

    const declared = new Map<string, string[]>();
    let doc: { nodes?: Record<string, { symbols?: { name: string }[] }> };
    try {
      doc = JSON.parse(docText);
    } catch (e) {
      throw new Error(
        "deno doc answered with something other than JSON (" + (e as Error).message + "): " +
          docText.slice(0, 400),
      );
    }
    for (const [url, node] of Object.entries(doc.nodes ?? {})) {
      const { key } = keyOf(url);
      if (key) declared.set(key, (node.symbols ?? []).map((s) => s.name));
    }

    const pagesOf = (key: string) =>
      list.filter((p) => p.chunks.some((c) => c.key === key)).map((p) => p.at);
    const whereChunk = (key: string) =>
      chunkOf.get(key)!.from + " (on " + pagesOf(key).join(", ") + ")";

    const findings: Finding[] = [];
    const free = new Map<string, { name: string; line: number }[]>();
    const dupSeen = new Set<string>();
    for (const d of diagnostics(checkText)) {
      const { key, page } = keyOf(d.file);
      const line = Math.max(1, d.line - PRELUDE_LINES);
      const text = key ? chunkOf.get(key)!.text : list.find((x) => x.at === page)!.body;
      const site = lineText(text, line);
      if (key) {
        // A string's own file speaks for the string: a syntax error is reported BY the page that loads it
        // as well, and saying it once per page would be three copies of one fault.
        if (SYNTAX.test(d.code)) {
          findings.push({
            where: whereChunk(key),
            file: chunkOf.get(key)!.from.split(" ")[0],
            line,
            code: d.code,
            name: "",
            sites: 1,
            site,
            message: d.message,
          });
        } else if (UNDEFINED.has(d.code)) {
          const name = missingName(d.message);
          if (name) (free.get(key) ?? free.set(key, []).get(key)!).push({ name, line });
        }
        continue;
      }
      // WHAT ONLY A WHOLE PAGE CAN SAY: one name declared twice in the script it parses as one script.
      if (REDECLARED.has(d.code)) {
        const id = d.code + " " + d.message;
        if (dupSeen.has(id)) continue;
        dupSeen.add(id);
        findings.push({
          where: "page " + page,
          file: list.find((x) => x.at === page)!.from.split(" ")[0],
          line,
          code: d.code,
          name: missingName(d.message),
          sites: 1,
          site,
          message: d.message,
        });
      }
    }

    // NO SECOND PARSE IS NEEDED ANY MORE (2026-10-15). The chunk files carry their `export`s, so TypeScript
    // reads each module AS a module, where two declarations of one name are TS2451/TS2300 and are already
    // in `findings` above. What the run below used to catch -- a FUNCTION declared twice, which is legal in
    // a .js file that TypeScript parses as a script -- is a build error esbuild reports before anything is
    // served, and `tests/loombot_page_assets_test.ts` is what keeps a stale artifact from being served.
    const lintMs = 0;

    // THE CONTRACT, over the same mapping and the same declared sets: a page that ships an element must
    // carry the behaviour that element is known by, whichever string it was filed into.
    for (const p of list) {
      const have = new Set<string>();
      for (const c of p.chunks) for (const n of declared.get(c.key) ?? []) have.add(n);
      for (const shared of SHARED_WITH_THE_ELEMENT) {
        if (!p.html.includes(shared.marker)) continue;
        for (const name of shared.names) {
          if (have.has(name)) continue;
          findings.push({
            where: "page " + p.at,
            file: p.from.split(" ")[0],
            line: 0,
            code: "CONTRACT",
            name,
            sites: 1,
            site: "",
            message: shared.what +
              " is declared by no string this page loads, and its markup ships " +
              shared.marker,
          });
        }
      }
    }

    // THE RULE ITSELF, one page at a time: a free name is legal only if a string BEFORE this one on this
    // page declares it. Nothing here consults another page's strings, which is the whole point -- `/` does
    // not load PAGE_JS, so a name PAGE_JS declares is undefined on `/` however healthy `/session/<id>` looks.
    const cross: Crossref[] = [];
    for (const p of list) {
      const earlier = new Map<string, string>();
      const counted = new Set<string>();
      for (const c of p.chunks) {
        for (const site of free.get(c.key) ?? []) {
          const declaredBy = earlier.get(site.name);
          if (declaredBy !== undefined) {
            const edge = cross.find((x) =>
              x.page === p.at && x.from === c.from && x.name === site.name
            );
            if (edge) edge.sites++;
            else cross.push({ page: p.at, from: c.from, name: site.name, declaredBy, sites: 1 });
            continue;
          }
          const id = c.from + " " + site.name;
          if (counted.has(id)) {
            const held = findings.find((f) =>
              f.where === "page " + p.at + " -> " + c.from && f.name === site.name
            );
            if (held) held.sites++;
            continue;
          }
          counted.add(id);
          findings.push({
            where: "page " + p.at + " -> " + c.from,
            file: c.from.split(" ")[0],
            line: site.line,
            code: "TS2304",
            name: site.name,
            sites: 1,
            site: lineText(c.text, site.line),
            message:
              "the name is not declared in this script, not declared by any script before it on " +
              "this page, and is not a DOM global",
          });
        }
        for (const n of declared.get(c.key) ?? []) if (!earlier.has(n)) earlier.set(n, c.from);
      }
    }

    findings.sort((a, b) => (a.where + a.line).localeCompare(b.where + b.line));
    cross.sort((a, b) => (a.page + a.from + a.name).localeCompare(b.page + b.from + b.name));
    const strings = [...chunkOf.keys()].map((key) => ({
      key,
      from: chunkOf.get(key)!.from,
      pages: pagesOf(key),
      declared: declared.get(key) ?? [],
    }));
    const order = list.map((p) => ({
      page: p.at,
      chunks: p.chunks.map((c) => ({ from: c.from, declared: (declared.get(c.key) ?? []).length })),
    }));
    return { strings, order, cross, findings, checkMs, docMs, lintMs };
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

/** The failure message, one fault per line, with the NAME in it and the line it is written on. */
export function formatFindings(findings: Finding[]): string {
  return findings.map((f) => {
    // The string's own line number, and the file's when the snippet pins one: a page literal's line 2414
    // is not the file's line 2414, and a number that lies sends a reader to the wrong place.
    const at = sourceLine(f.file, f.site);
    const place = f.file + (at === undefined ? "" : ":" + at);
    if (f.line === 0) {
      return f.where + ": " + (f.name ? "undefined name '" + f.name + "'" : f.code) + " [" +
        f.code + "] " + f.message;
    }
    const shown = f.site.trim();
    const site = shown === ""
      ? ""
      : "\n    at: " + (shown.length > 110 ? shown.slice(0, 107) + "..." : shown);
    return f.where + ", line " + f.line + " of that string (" + place + "): " +
      (f.name ? "undefined name '" + f.name + "'" : f.code) +
      (f.sites > 1 ? " (" + f.sites + " sites)" : "") + " [" + f.code + "]" + site;
  }).join("\n");
}

/** The numbers, for the record: what was measured, not what was hoped for. */
export function formatReport(r: Report): string {
  const lines: string[] = [];
  const declaredTotal = r.strings.reduce((n, s) => n + s.declared.length, 0);
  lines.push(
    "page scripts: " + r.strings.length + " pieces of a page, " + declaredTotal +
      " top-level names declared, " + r.cross.length + " cross-references (" +
      r.cross.reduce((n, c) => n + c.sites, 0) + " sites), " +
      r.findings.length + " finding(s)  [check " + r.checkMs + "ms, doc " + r.docMs + "ms, lint " +
      r.lintMs + "ms]",
  );
  for (const o of r.order) {
    lines.push(
      "  " + o.page + ": " + o.chunks.map((c) => c.from + "(" + c.declared + ")").join(" -> "),
    );
  }
  for (const s of r.strings) {
    lines.push("  " + s.from + ": " + s.declared.length + " declared, on " + s.pages.join(", "));
  }
  for (const c of r.cross) {
    lines.push(
      "  cross: " + c.page + " -> " + c.from + " uses " + c.name +
        (c.sites > 1 ? " (" + c.sites + " sites)" : "") +
        ", declared by " + c.declaredBy,
    );
  }
  return lines.join("\n");
}

if (import.meta.main) {
  const report = await checkPageScripts();
  console.log(formatReport(report));
  if (report.findings.length > 0) {
    console.error("\nFAIL\n" + formatFindings(report.findings));
    Deno.exit(1);
  }
}
