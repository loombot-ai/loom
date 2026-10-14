// THE INLINE PAGE SCRIPTS ARE STRINGS, SO NOTHING ELSE IN THIS REPO READS THEM AS CODE.
//
// A page's script is assembled at import time out of template literals -- PANEL_JS, PAGE_JS, PARSER_JS and
// whatever a page builder adds of its own -- and the browser is the first and only thing that ever parses
// the result. `deno check` and `deno lint` see the LITERAL, never its contents: a call to a function that no
// longer exists is invisible to both, and so is a behaviour that lives in a string the page does not load.
// Three of those shipped on 2026-10-06:
//
//   1. after a merge, devPost/devRefresh still called authOk(), which the merge had deleted -- two
//      ReferenceErrors on main, with both static gates green.
//   2. the second of those two sites was reported by a test as "the list was not drawn", which is what an
//      undefined name looks like from the outside: a symptom, never the fault.
//   3. the composer's growth and draft lived in PAGE_JS while `/` inlines only PANEL_JS, so one
//      `<textarea id="in">` behaved differently on two pages -- found only by typing in a real browser.
//
// WHAT THIS CHECKS, in the words of the rule the codebase already states in prose ("PANEL_JS may not read a
// name PAGE_JS declares: it runs first, and a page that loads only PANEL_JS has no such name at all"):
//
//   every name a string USES is declared in that string, declared by an EARLIER string on the same page,
//   or is a name the DOM itself provides.
//
// HOW THE PAGE-TO-STRINGS MAPPING IS OBTAINED: from the code that inlines them. The page builders are
// CALLED, the script blocks are read out of the documents they return, and each block is cut back into the
// source literals that compose it. There is no hand-kept list of which string goes on which page -- move an
// interpolation in a page builder and this moves with it. The page's own literal (the part a page builder
// adds after PANEL_JS) is the one piece that cannot be named from the text, so a NEW string interpolated
// into a page is checked as part of that literal, in that literal's position: still checked, just named less
// precisely than the four shared ones.
//
// THE MACHINERY IS TYPESCRIPT'S OWN, not a parser written here. Each string is written to a temp file with
// `// @ts-check` and `/// <reference lib="dom" />`, so the DOM globals are lib.dom's rather than a list this
// file maintains, and one `deno check` over all of them reports:
//
//   TS2304/TS2552  an identifier nothing IN THAT STRING declares. That is the candidate set: each one is
//                  resolved against the strings before it on the page (legal, and counted) and reported
//                  only if no earlier string on that page declares it either.
//   TS2451/TS2300  one name declared twice in one page's script, which the browser sees as one name.
//   TS1xxx         the string does not parse at all -- the class the stray-escaping bug belongs to.
//
// AND ONE MORE PARSE FOR THE PAGES THAT ARE MODULES, because TypeScript does not report a FUNCTION declared
// twice (a .js file is a SCRIPT to it, where that is legal -- and on a classic page the browser agrees).
// deno lint's no-redeclare has the module reading, so the pages whose script tag says type="module" get one
// deno lint over the same bytes, and a name declared twice there is a SyntaxError in the browser.
//
NaN;

import { PAGE } from "./web_page_html.ts";
import { homePage } from "./home_page.ts";
import { settingsPage } from "./settings_page.ts";
import { PAIRING_PREFIX, pairingRoute } from "./auth.ts";
import { deviceSessionScript } from "./device_session_js.ts";
import { PANEL_JS } from "./web_panel_js.ts";
import { PAGE_JS } from "./web_page_js.ts";
import { PARSER_JS } from "./web_parser_js.ts";
// THE FILES A PAGE LOADS BEFORE ITS OWN SCRIPT, from the runtime module that writes them into the
// document: the list is one list (`page_assets.ts` `BEFORE`), so the gate checks the declaration of
// `katex` exactly where the browser gets it and a name taken off that list is reported by name.
import { type PageKind, scriptsBefore } from "./page_assets.ts";
import { rootUrl } from "../loom/root.ts";

/** One source literal of a page's script: the text the browser receives, and where it came from. */
export interface ScriptChunk {
  /** Stable across pages and across runs: the temp file and the failure message are named after it. */
  key: string;
  /** The file and the binding this text is the value of, for a human reading a failure. */
  from: string;
  text: string;
  /**
   * A THIRD-PARTY FILE, INLINED VERBATIM: checked for what a page can be wrong ABOUT here, and not
   * type-checked at all (see PRELUDE_VENDORED, which says exactly what is still asserted and why the
   * other vendored bundle in this tree is already outside fmt and lint).
   */
  vendored?: boolean;
  /**
   * A SCRIPT OF ITS OWN, AHEAD OF THIS PAGE'S SCRIPT RATHER THAN A PIECE OF IT (`page_assets.ts`
   * `scriptsBefore`). Its bytes are in the document and run first; they are not in `body`, which is the
   * page's own script, and this is what tells the two apart when a line has to be mapped back to a string.
   */
  separate?: boolean;
}

/** A page as loomd builds it: the whole document, its script blocks, and the strings inside them. */
export interface Page {
  /** The address this document is served at. */
  at: string;
  html: string;
  /** The attributes of each script block, in document order ("" for a plain `<script>`). */
  tags: string[];
  /** Every script block's body, in document order: what the browser parses. */
  body: string;
  /** The source literal this page adds of its own, e.g. "loomd/home_page.ts own script". */
  from: string;
  /** The same bytes cut back into the literals that compose them, in order. */
  chunks: ScriptChunk[];
}

export interface Finding {
  /** Where it is: `page "/" -> loomd/home_page.ts own script`, or a string shared by pages. */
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

const DEVICE = deviceSessionScript(PAIRING_PREFIX);
const PANEL_BODY = PANEL_JS.slice(DEVICE.length);
const DEVICE_FROM = "loomd/device_session_js.ts deviceSessionScript";
const PANEL_FROM = "loomd/web_panel_js.ts PANEL_JS";

/** The strings that are shared by pages, longest first at any one offset (PANEL_JS starts with DEVICE). */
const KNOWN: ScriptChunk[] = [
  // ONE HUGE LINE FIRST: the split below looks for these literals in the served bytes, so a string that
  // contains another must come before it wherever the order could matter.
  { key: "parser", from: "loomd/web_parser_js.ts PARSER_JS", text: PARSER_JS },
  { key: "panel", from: PANEL_FROM, text: PANEL_JS },
  { key: "pagejs", from: "loomd/web_page_js.ts PAGE_JS", text: PAGE_JS },
  { key: "device", from: DEVICE_FROM, text: DEVICE },
];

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
 * A page's script cut back into the literals that compose it, in order.
 *
 * The split is done by LOOKING FOR the known literals in the served bytes rather than by reading the page
 * builder's template by hand, which is what makes the mapping follow the code: PANEL_JS is on a page
 * because its bytes are in that page's script, not because this file says so.
 */
function splitScript(at: string, body: string, tailFrom: string): ScriptChunk[] {
  const out: ScriptChunk[] = [];
  let tails = 0;
  let rebuilt = "";
  let i = 0;
  while (i < body.length) {
    const hit = KNOWN.find((c) => body.startsWith(c.text, i));
    if (hit) {
      if (hit.key === "panel") {
        // PANEL_JS IS TWO STRINGS: deviceSessionScript(...) and the panel's own literal. The seam is real,
        // not bookkeeping -- the pairing page ships the first and never the second.
        out.push({ key: "device", from: DEVICE_FROM, text: DEVICE });
        if (PANEL_BODY.trim().length > 0) {
          out.push({ key: "panel", from: PANEL_FROM, text: PANEL_BODY });
        }
      } else {
        // THE WHOLE ENTRY, not three fields of it: what a chunk IS (vendored, in particular) has to survive
        // the cut, and a field-by-field copy is how a flag gets lost between the list and the checker.
        out.push({ ...hit });
      }
      rebuilt += hit.text;
      i += hit.text.length;
      continue;
    }
    let next = -1;
    for (const c of KNOWN) {
      const found = body.indexOf(c.text, i);
      if (found >= 0 && (next < 0 || found < next)) next = found;
    }
    const end = next < 0 ? body.length : next;
    const gap = body.slice(i, end);
    if (gap.trim().length > 0) {
      out.push({ key: "tail:" + at + ":" + tails, from: tailFrom, text: gap });
    }
    rebuilt += gap;
    tails++;
    i = end;
  }
  if (rebuilt !== body) {
    throw new Error("the split of " + at + " lost bytes: this gate is wrong, not the page");
  }
  return out;
}

/**
 * Every page loomd serves, built by the code that serves it.
 *
 * The list of PAGES is written here, and it has to be: nothing enumerates the route table for a reader.
 * What is NOT written here is which strings a page carries -- that comes out of the document each builder
 * returns, so a page that stops inlining PANEL_JS, or gains a string, changes this check's input by itself.
 */
export async function pages(): Promise<Page[]> {
  const sources = [
    {
      at: "/a/<id>",
      kind: "session" as PageKind,
      html: PAGE,
      from: "loomd/web_page_html.ts own script",
    },
    {
      at: "/",
      kind: "home" as PageKind,
      html: homePage("/tmp/loom-page-script-gate"),
      from: "loomd/home_page.ts own script",
    },
    {
      at: "/settings",
      kind: "settings" as PageKind,
      html: settingsPage(),
      from: "loomd/settings_page.ts own script",
    },
    {
      at: "/pairing",
      // NO KIND: the door's page is nobody's files, it is built by the route that answers for it.
      kind: null,
      // THE DOOR'S PAGE IS ASKED FOR PLAINLY, and that is also why this reader still reads markup: a request
      // with no accept-encoding is the one answer loomd does not encode (compress.ts), and a page's own
      // script is what this list is about.
      html: await (await pairingRoute(new Request("http://127.0.0.1/pairing"))).text(),
      from: "loomd/auth.ts own script",
    },
  ];
  return sources.map((s) => {
    const { tags, body } = scriptBlocks(s.html);
    // WHAT THE DOCUMENT LOADS BEFORE THE SCRIPT THIS SPLITS. A file of its own is not a piece of `body`,
    // and a name it declares is as visible to the script after it as one an earlier STRING declares: the
    // page is one document and the browser runs all of it. This gate is about names, not about how they
    // crossed the wire -- and because the list comes from the code that writes the tags, a page that stops
    // loading the file has its use of the name reported, which is the shape the test below pins.
    const before: ScriptChunk[] = (s.kind === null ? [] : scriptsBefore(s.kind)).map((p) => ({
      key: p.name,
      from: p.source + ", served as its own script ahead of this page's (" + p.url + ")",
      text: p.text,
      vendored: true,
      separate: true,
    }));
    const chunks = [...before, ...splitScript(s.at, body, s.from)];
    // A page can have TWO parts of its own literal (the pairing page keeps a prologue before
    // DEVICE_SCRIPT and its real script after it), and a failure has to say which one.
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
 * precedent is the tree's other vendored bundle: deno.json keeps loom/library/file-viewer/page/
 * codemirror.js out of BOTH fmt and lint for the same reason.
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

/**
 * The `error[no-redeclare]` blocks of a `deno lint` run: the MODULE reading of a name declared twice.
 *
 * The line the caret points at is the declaration's own source line, which is where the name is: deno lint's
 * message does not carry it (TypeScript's does).
 */
function lintRedeclarations(
  text: string,
): { file: string; line: number; col: number; source: string }[] {
  const out: { file: string; line: number; col: number; source: string }[] = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (!/^error\[no-redeclare\]:/.test(lines[i])) continue;
    const at = /^\s+-->\s+(\S+):(\d+):(\d+)\s*$/.exec(lines[i + 1] ?? "");
    if (!at) continue;
    let source = "";
    for (let j = i + 2; j < Math.min(i + 6, lines.length); j++) {
      const shown = /^\s*\d+ \| ?(.*)$/.exec(lines[j]);
      if (shown) {
        source = shown[1];
        break;
      }
    }
    out.push({ file: at[1], line: Number(at[2]), col: Number(at[3]), source });
  }
  return out;
}

function missingName(message: string): string {
  const m = /name '([^']+)'/.exec(message) ?? /name "([^"]+)"/.exec(message);
  return m ? m[1] : "";
}

/**
 * The STRING a line of an assembled page script falls in, and the line within that string.
 *
 * A page-level parse sees the whole script, but a failure has to point at the literal a person edits: the
 * same line number in the assembled body is a different number in PANEL_JS, and neither is the file's.
 */
function chunkAt(page: Page, line: number): { chunk: ScriptChunk; line: number } | undefined {
  let at = 0;
  for (const c of page.chunks) {
    // A SCRIPT OF ITS OWN IS NOT IN `body` and has no lines to map: skipping it is not the "this gate is
    // wrong" case below, which is why it is skipped by name rather than by a missing string.
    if (c.separate) continue;
    const start = page.body.indexOf(c.text, at);
    if (start < 0) return undefined;
    const before = page.body.slice(0, start).split("\n").length;
    const count = c.text.split("\n").length;
    if (line >= before && line < before + count) return { chunk: c, line: line - before + 1 };
    at = start + c.text.length;
  }
  return undefined;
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
    const chunkPath = new Map<string, string>();
    for (const [key, c] of chunkOf) {
      const path = dir + "/" + stem(key) + ".js";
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

    // A NAME DECLARED TWICE, which TypeScript will NOT report for a FUNCTION: in a .js file it parses the
    // page as a SCRIPT, where two function declarations of one name are legal (and on a classic page the
    // browser agrees -- the last one wins). deno lint has the module reading, so the pages whose script tag
    // says type="module" get one more parse, over the same bytes.
    const modulePath = new Map<string, string>();
    for (const p of list) {
      if (!p.tags.some((t) => t.includes('type="module"'))) continue;
      const path = dir + "/module-" + stem(p.at) + ".mjs";
      await Deno.writeTextFile(path, p.body);
      modulePath.set(path, p.at);
    }
    const t2 = Date.now();
    if (modulePath.size > 0) {
      const lintText = await denoRun([
        "lint",
        "--no-config",
        "--rules-include=no-redeclare",
        ...modulePath.keys(),
      ]);
      for (const d of lintRedeclarations(lintText)) {
        const page = [...modulePath].find(([path]) => d.file.endsWith(path))?.[1];
        if (!page) continue;
        const who = list.find((x) => x.at === page)!;
        const hit = chunkAt(who, d.line);
        const from = hit ? hit.chunk.from : who.from;
        findings.push({
          where: "page " + page + " -> " + from,
          file: from.split(" ")[0],
          line: hit ? hit.line : d.line,
          code: "no-redeclare",
          name: (d.source.slice(d.col - 1).match(/^[A-Za-z_$][\w$]*/) ?? [""])[0],
          sites: 1,
          site: d.source,
          message: "declared twice in one module script, which is a SyntaxError in the browser",
        });
      }
    }
    const lintMs = Date.now() - t2;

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
    // not load PAGE_JS, so a name PAGE_JS declares is undefined on `/` however healthy `/a/<id>` looks.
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
    "page scripts: " + r.strings.length + " strings, " + declaredTotal +
      " top-level names declared, " + r.cross.length + " cross-string references (" +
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
