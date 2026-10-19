#!/usr/bin/env -S deno run -A
/**
 * THE INNER LOOP SELECTS BY IMPACT, NOT BY TIMING: run the tests that can REACH what you changed.
 *
 * WHY NOT TIMING. This replaces `tools/lanes.ts` (deleted 2026-10-01). A lane table carried a per-file
 * MEASURED wall time, and a measurement is a claim about a MACHINE: calibrating wants an idle machine, the
 * committed numbers are wrong somewhere on every machine that reads them, and the guard test turned each new
 * test file into a measurement somebody had to take. An import graph is the same on every machine, nothing
 * is measured, and a new test file is selected from the day it exists.
 *
 * WHAT IS SELECTED. Every path `git status --porcelain` reports — so UNCOMMITTED and UNTRACKED files count,
 * and a module you just wrote is in the set — plus the diff against `origin/main`, keeping the .ts/.tsx
 * ones. A test file is selected when it TRANSITIVELY IMPORTS one of them; a changed test file selects
 * itself, and every test file that imports it.
 *
 * WHERE THE EDGE KIND IS USED, AND WHY NOTHING IS THROWN AWAY. An import says one of two things about a
 * module: that it is LOADED (`import { PANEL_JS } from "./web_panel_js.ts"`, `export * from "..."`,
 * `import "./x.ts"`, a literal `import("...")`) or that its TYPES are only CHECKED (`import type { T }`,
 * `export type { T }`, the inline `import { type T }`, and `export type *`). A type-only statement is
 * ERASED at run time, so the module is never loaded — and a change behind one still breaks the TYPE CHECK.
 * So the edge is CLASSIFIED and DISPATCHED, never dropped:
 *   - the tests worth RUNNING are the ones that reach a change through VALUE edges — a test behind a type
 *     edge cannot fail at run time, because the types it names are erased and the module is never loaded;
 *   - the tests worth CHECKING are the ones that reach it AT ALL — the rest of that walk, plus the changed
 *     files themselves — type-checked with `deno check` whenever the selection to run does not already
 *     cover them (card `t20261010-012311-810c`).
 * Dropping type edges instead would leave "a type changed and nothing ran": the blind spot this file's
 * dispatch exists to avoid. The reason a type edge was ever a problem is a BARREL — `loomd/web.ts`
 * re-exports `WebItem` (a type) beside the page's scripts, so importing only the type joined a caller to
 * the page's whole graph, and a one-byte change to a page script selected tests that never load it.
 *
 * IT PROMISES NOTHING, AND THAT IS THE DESIGN. Impact is approximate: a test can break through a
 * subprocess, a CLI invocation, a fixture or a shared data file it never imports, and a change to
 * `deno.json` is invisible here at all. `deno task test` — the full suite — is the gate before a push; this
 * is only a faster way to see the failure you just caused. So a set that is a large fraction of the suite
 * is RUN AS IT IS, said out loud, rather than second-guessed against a budget.
 *
 * IT IS NOT A FAST LANE, AND THAT IS WHY `fast` IS GONE. The size of the selection is a property of the
 * CHANGE, not of this file: measured 2026-10-19 (card t20261019-063715-1525) a change near the middle of
 * the graph selected 123 of 186 test files - 66% - so the task that wrapped this one was `deno task check`
 * with a single token swapped, and its name promised a speed it could not deliver. `fast` was DELETED
 * rather than renamed or aliased: there is ONE gate, `deno task check`, and this task is the inner loop it
 * runs in full.
 *
 * ONE FACT FROM THE DELETED TABLE OUTLIVES IT: what makes a test SLOW is a CLOCK, not compilation —
 * sleeping, spawning, retrying. That is why a hand-written list with a REASON on each line would be
 * machine-stable where a timing is not; nothing here needs a list at all.
 *
 * THE LIMITS, named rather than discovered later, and every one of them UNDER-selects:
 *   - a specifier that is not a LITERAL (`await import(LIB + "/x.ts")`) is not an edge;
 *   - a BARE specifier (`@std/assert`, `npm:...`, `jsr:...`, `https://`) is not followed — only RELATIVE
 *     ones, which is what resolves inside this repo without an import map;
 *   - a data file (`.json`, `.jsonl`, a fixture) is imported by nothing, so a change to one selects nothing;
 *   - and a test that reads a file at RUNTIME has no edge to it.
 * That is why the full suite stays the gate. See `tracking:one-library-and-sessions-instead-of-workspaces`
 * for why the lanes went, and `tests/test_changed_test.ts` for the assertions over this repo's own graph.
 *
 * Usage: deno task test:changed [--list]
 * `--list` prints the selection and stops, without spawning `deno test`.
 */
import { dirname, fromFileUrl, join, relative, resolve } from "@std/path";

/** Paths never walked, whatever `deno.json` says: git's own, a session directory, a nested checkout. */
const NEVER = [".git", ".loom", "node_modules"];

/** A path that is not ours to select for, for the same reason. */
const NOT_OURS = /(^|\/)(\.git|\.loom|node_modules)\//;

/** Deno's own rule for a test file — `{*_,*.,}test.ts` — for the two extensions this repo uses. */
const TEST_FILE = /^(?:.*[._])?test\.tsx?$/;

/** What an import graph can say anything about. */
const SOURCE = /\.tsx?$/;

/** The only kind of specifier this graph follows. */
const RELATIVE = /^\.\.?\//;

/** A selection this big is worth SAYING OUT LOUD: it is most of the suite, so it is most of the wait. */
const LARGE_FRACTION = 1 / 3;

const NL = String.fromCharCode(10);

const USAGE = "usage: deno task test:changed [--list]";

/** The repo root, from this file's location, so the task works from any cwd. */
export function repoRoot(): string {
  // `fromFileUrl`, not `.pathname`: a pathname is PERCENT-ENCODED, so a checkout under "my repo" resolved
  // to a directory named "my%20repo", which does not exist.
  return fromFileUrl(new URL("..", import.meta.url)).replace(/\/$/, "");
}

/** Runs git in `root` and returns stdout — or throws with git's own stderr, which names the reason. */
async function git(root: string, args: string[]): Promise<string> {
  const out = await new Deno.Command("git", {
    args,
    cwd: root,
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  }).output();
  if (!out.success) {
    const why = new TextDecoder().decode(out.stderr).trim();
    throw new Error("git " + args.join(" ") + " failed in " + root + ": " + why);
  }
  return new TextDecoder().decode(out.stdout);
}

/**
 * The paths in `git status --porcelain -z`.
 *
 * `-z` because the plain form QUOTES a path holding a space, and escapes it with C backslashes, so a test
 * file named "a b_test.ts" would arrive quoted and resolve to nothing. The two status columns are dropped,
 * and a RENAME contributes BOTH names: the new one, and the original — a test that still imports the OLD
 * name is a file the rename breaks, and that deleted path is the only evidence for it.
 */
export function parsePorcelain(text: string): string[] {
  const fields = text.split("\0").filter((f) => f !== "");
  const out: string[] = [];
  for (let i = 0; i < fields.length; i++) {
    const entry = fields[i];
    out.push(entry.slice(3));
    if (entry[0] === "R" || entry[0] === "C") {
      // git writes the original path as its own NUL-terminated field. The shape test is for a git that does
      // NOT, where reading the next ENTRY as a path would invent one.
      const original = fields[i + 1];
      if (original !== undefined && !/^[ MADRCU?!]{2} /.test(original)) {
        out.push(original);
        i += 1;
      }
    }
  }
  return out;
}

/** The paths in `git diff --name-only -z` output. */
export function parseNameList(text: string): string[] {
  return text.split("\0").filter((p) => p !== "");
}

/**
 * The ref the diff is taken against: `origin/main` when it resolves, else `main`, else nothing.
 *
 * A repo with neither gets the `git status` half only, which still covers everything uncommitted — and the
 * caller says so rather than quietly diffing against a ref that is not there.
 */
async function baseRef(root = repoRoot()): Promise<string | undefined> {
  for (const ref of ["origin/main", "main"]) {
    const probe = await new Deno.Command("git", {
      args: ["rev-parse", "--verify", "--quiet", ref],
      cwd: root,
      stdin: "null",
      stdout: "null",
      stderr: "null",
    }).output();
    if (probe.success) return ref;
  }
  return undefined;
}

/** The .ts/.tsx paths a change touches, repo-relative and sorted: uncommitted, untracked, and committed. */
async function changedFiles(root = repoRoot()): Promise<string[]> {
  const out = new Set<string>();
  for (const p of parsePorcelain(await git(root, ["status", "--porcelain", "-z"]))) out.add(p);
  const base = await baseRef(root);
  if (base !== undefined) {
    for (const p of parseNameList(await git(root, ["diff", "--name-only", "-z", base]))) out.add(p);
  }
  // A CHANGE UNDER `client/` IS A CHANGE TO THE RIG, and this is the ONE edge the import graph cannot see.
  // (Those files are `.js` on purpose -- browser JavaScript, not typed modules -- so they are not in the
  // `.ts`/`.tsx` set this bucket type-checks either; `client/README.md` has the measurement.)
  // the page tests reach the client through `clientBundle({ entry: "client/pages/session.js" })` -- a STRING
  // argument to esbuild -- so no import statement joins a test to the code it drives, and a broken
  // `client/panel.js` would select NOTHING to run. `tests/page_script.ts` is the module every page test
  // imports for its bundle, so naming it here puts the whole page suite back in the selection.
  if ([...out].some((p) => p.startsWith("client/"))) out.add("tests/page_script.ts");
  return [...out].filter((p) => SOURCE.test(p) && !NOT_OURS.test(p)).sort();
}

/** After one of these a `/` DIVIDES; a regex cannot follow a value. */
const VALUE_BEFORE_SLASH = /[\w$)\]"'\x60]/;

/** ...and after these KEYWORDS it OPENS one, even though the keyword's last letter is a value character. */
const KEYWORD_BEFORE_SLASH = new Set([
  "return",
  "typeof",
  "instanceof",
  "in",
  "of",
  "case",
  "do",
  "else",
  "void",
  "delete",
  "new",
  "yield",
  "await",
  "throw",
]);

/**
 * `src` with every COMMENT blanked out — newlines kept, so a line number still means something — and every
 * string left alone.
 *
 * THE IMPORT SCAN BELOW IS A PATTERN OVER TEXT, so a comment that NAMES an import — `// see import
 * "./x.ts"` — is otherwise an EDGE in the graph, selecting a test for a module it never loads: a false
 * selection costs the inner loop the minutes this file exists to save. Strings are kept, because a specifier
 * IS a string.
 *
 * REGEX LITERALS ARE TRACKED because one can hold an UNBALANCED quote (`/don't/`), which would desync string
 * tracking for the rest of the file — and a desynced scanner can read a comment as code or code as a
 * comment. Whether a `/` opens a regex or divides is the classic heuristic: a VALUE cannot precede a regex.
 */
export function stripComments(src: string): string {
  const out = src.split("");
  const n = src.length;
  const blank = (from: number, to: number) => {
    for (let i = from; i < to && i < out.length; i++) if (out[i] !== NL) out[i] = " ";
  };
  let i = 0;
  let last = "";
  let word = "";
  const skipTo = (to: number, after: string) => {
    i = to;
    last = after;
    word = "";
  };
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === "/" && d === "/") {
      let j = i;
      while (j < n && src[j] !== NL) j += 1;
      blank(i, j);
      skipTo(j, " ");
      continue;
    }
    if (c === "/" && d === "*") {
      let j = i + 2;
      while (j < n && !(src[j] === "*" && src[j + 1] === "/")) j += 1;
      const end = Math.min(n, j + 2);
      blank(i, end);
      skipTo(end, " ");
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && src[j] !== c) j += src[j] === "\\" ? 2 : 1;
      skipTo(Math.min(n, j + 1), c);
      continue;
    }
    if (c === "`") {
      // A template, including its `${...}` HOLES — which are code, but a comment inside one is rare enough
      // that tracking depth is not worth the (much larger) risk of losing the closing backtick.
      let j = i + 1;
      let depth = 0;
      while (j < n) {
        const ch = src[j];
        if (ch === "\\") {
          j += 2;
          continue;
        }
        if (ch === "$" && src[j + 1] === "{") {
          depth += 1;
          j += 2;
          continue;
        }
        if (ch === "}" && depth > 0) {
          depth -= 1;
          j += 1;
          continue;
        }
        if (ch === "`" && depth === 0) {
          j += 1;
          break;
        }
        j += 1;
      }
      skipTo(j, "`");
      continue;
    }
    if (c === "/" && (!VALUE_BEFORE_SLASH.test(last) || KEYWORD_BEFORE_SLASH.has(word))) {
      let j = i + 1;
      let inClass = false;
      while (j < n) {
        const ch = src[j];
        if (ch === "\\") {
          j += 2;
          continue;
        }
        if (ch === "[") inClass = true;
        else if (ch === "]") inClass = false;
        else if (ch === "/" && !inClass) {
          j += 1;
          break;
        } else if (ch === NL) break;
        j += 1;
      }
      skipTo(j, "/");
      continue;
    }
    if (/[A-Za-z0-9_$]/.test(c)) {
      word += c;
      last = c;
    } else if (!/\s/.test(c)) {
      word = "";
      last = c;
    }
    i += 1;
  }
  return out.join("");
}

/** What a specifier says a module is: LOADED at run time, or TYPES the file is only CHECKED against. */
export type EdgeKind = "value" | "type";

/** One specifier a module names, and which of the two it is. */
export interface ImportEdge {
  spec: string;
  kind: EdgeKind;
}

/**
 * The statement shapes that carry a specifier: `import ... from "..."`, `export ... from "..."`, a bare
 * `import "..."`, and a literal `import("...")`.
 *
 * The bindings are captured WHOLE so `typeOnly` can read them, because the kind is not in the keyword
 * alone: `import { type T } from "..."` is a type edge with no `type` after `import`, and `import { type T,
 * a } from "..."` is a VALUE edge — one binding without it is loaded.
 *
 * IT IS A CHARACTER CLASS, NOT `[^;]*?`, AND IT HAS TO STAY ONE. Text that merely NAMES an import is not
 * an edge, and a lazy `[^;]*?` bridges from a line as ordinary as a test name holding the words `import
 * type,` to the next `from "..."` anywhere below it — measured 2026-10-10, one such line gave
 * `tests/test_changed_test.ts` an edge to `tests/a.ts`, a file that does not exist. A valid binding list
 * is entirely inside this class, so nothing real is lost.
 */
const STATEMENT = /(?:^|[\s;{}()=,:])(?:import|export)\s+([\w*{},\s$]*?)\bfrom\s*["']([^"']+)["']/g;

/** The two shapes with no `from`: a side-effect import, and a dynamic import with a literal specifier. */
const SIDE_EFFECT = /(?:^|[\s;{}()=,:])import\s*["']([^"']+)["']/g;
const DYNAMIC = /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g;

/**
 * Whether the text between `import`/`export` and `from` names TYPES only: `type { T }` (with or without a
 * space before the brace), `type * as ns`, `type Default`, and the INLINE `{ type T, type U }`.
 *
 * ONE binding without the `type` keyword makes it false, and that is the point: that binding is loaded.
 */
function typeOnly(bindings: string): boolean {
  const b = bindings.trim();
  if (/^type[\s{]/.test(b)) return true;
  if (!b.startsWith("{")) return false;
  const inner = b.slice(1, b.lastIndexOf("}"));
  const names = inner.split(",").map((n) => n.trim()).filter((n) => n !== "");
  return names.length > 0 && names.every((n) => /^type[\s{]/.test(n));
}

/**
 * The RELATIVE specifiers a module names — static imports, re-exports (`export ... from`), and a literal
 * `import("...")` — each with its KIND.
 *
 * A module can name the same specifier TWICE with different kinds, and `loomd/web.ts` does exactly that
 * (`export { projectRich } ... from "./web_items.ts"` beside `export type { WebItem } ... from it`). A
 * VALUE naming WINS: that module IS loaded, whatever else is said about it.
 *
 * Patterns rather than a real parser, and the third one is deliberate: a DYNAMIC import with a literal
 * specifier is a real edge — `await import("../loomd/serve.ts")` in a test reaches that module — while a
 * COMPUTED one (`await import(LIB + "/page/code.js")`) is an edge in no static graph, and is named in the
 * header's limits. Bare specifiers are dropped: `@std/assert` and `npm:...` are resolved by the import map,
 * so they say nothing about which FILE changed.
 */
export function importEdges(src: string): ImportEdge[] {
  const code = stripComments(src);
  const kind = new Map<string, EdgeKind>();
  const named = (spec: string, k: EdgeKind) => {
    if (k === "value" || !kind.has(spec)) kind.set(spec, k);
  };
  for (const m of code.matchAll(STATEMENT)) named(m[2], typeOnly(m[1]) ? "type" : "value");
  for (const re of [SIDE_EFFECT, DYNAMIC]) {
    for (const m of code.matchAll(re)) named(m[1], "value");
  }
  return [...kind].filter(([spec]) => RELATIVE.test(spec)).map(([spec, k]) => ({ spec, kind: k }));
}

/** The specifiers alone: every edge, either kind. `importEdges` is the one that knows which. */
export function importSpecifiers(src: string): string[] {
  return importEdges(src).map((e) => e.spec);
}

/** Whether a path is a readable file, without throwing the answer away. */
async function isFile(path: string): Promise<boolean> {
  try {
    return (await Deno.stat(path)).isFile;
  } catch {
    return false;
  }
}

/**
 * `from`'s specifier as a repo-relative path, or undefined when it leads outside the repo.
 *
 * A specifier whose file is NOT THERE still resolves: a module you DELETED or renamed must select the tests
 * that still import it, and that edge has to survive on the specifier's own text, so the fallbacks here are
 * only for the shapes Deno allows and the text does not spell (`./poll` for `poll.ts`, a `.js` specifier
 * over a `.ts` file).
 */
async function resolveSpecifier(
  root: string,
  from: string,
  spec: string,
): Promise<string | undefined> {
  if (!RELATIVE.test(spec)) return undefined;
  let abs = resolve(root, dirname(from), spec);
  if (!(await isFile(abs))) {
    const candidates = [abs + ".ts", abs + ".tsx", join(abs, "index.ts")];
    if (/\.js$/.test(spec)) candidates.unshift(abs.replace(/\.js$/, ".ts"));
    for (const c of candidates) {
      if (await isFile(c)) {
        abs = c;
        break;
      }
    }
  }
  const rel = relative(root, abs);
  return rel.startsWith("..") ? undefined : rel;
}

/** One resolved dependency, and how the file names it. */
export interface Dep {
  to: string;
  kind: EdgeKind;
}

/** file -> the repo-relative paths its RELATIVE specifiers name, each with its KIND. */
export type Graph = Map<string, Dep[]>;

/** The targets of `file`'s edges, in graph order: every one, or only the ones of `kind`. */
export function deps(graph: Graph, file: string, kind?: EdgeKind): string[] {
  const edges = graph.get(file) ?? [];
  return edges.filter((d) => kind === undefined || d.kind === kind).map((d) => d.to);
}

/** Whether the edge `from` -> `to` is a TYPE edge: the module is CHECKED and never LOADED. */
export function isTypeEdge(graph: Graph, from: string, to: string): boolean {
  return (graph.get(from) ?? []).some((d) => d.to === to && d.kind === "type");
}

/**
 * The import graph under `entries` (the test files), following RELATIVE specifiers.
 *
 * Iterative, with a `graph.has` guard, rather than recursive: this repo HAS import cycles
 * (`loom/providers/types.ts` and its neighbours, `loom/sessions.ts` and `loom/usage_error.ts`'s owner), and
 * a recursive walk that assumes a DAG does not terminate on one.
 *
 * A target named twice is ONE dep, and a VALUE naming wins over a type one, for the reason in
 * `importEdges`.
 */
export async function buildGraph(root: string, entries: string[]): Promise<Graph> {
  const graph: Graph = new Map();
  const queue = [...entries];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (graph.has(file)) continue;
    let src: string;
    try {
      src = await Deno.readTextFile(join(root, file));
    } catch {
      // Named by a specifier but not on disk: a deleted or generated file. It keeps its place in the graph
      // (a test still importing it is selected), and it has no edges of its own to follow.
      graph.set(file, []);
      continue;
    }
    const byTarget = new Map<string, EdgeKind>();
    for (const edge of importEdges(src)) {
      const to = await resolveSpecifier(root, file, edge.spec);
      if (to === undefined || to === file) continue;
      const known = byTarget.get(to);
      if (known === "value" || (known === "type" && edge.kind === "type")) continue;
      byTarget.set(to, edge.kind);
    }
    const deps: Dep[] = [...byTarget].map(([to, kind]) => ({ to, kind }));
    graph.set(file, deps);
    for (const d of deps) if (!graph.has(d.to)) queue.push(d.to);
  }
  return graph;
}

/**
 * Every file `deno test` would treat as a TEST, repo-relative: the same naming rule, and the SAME `exclude`
 * list read out of `deno.json` — so the two agree by construction instead of by a copy that goes stale.
 * (It was a copy that kept `gym/harbor`'s fixture tests out of the deleted lane table.)
 */
export async function testFiles(root = repoRoot()): Promise<string[]> {
  const skip = await excluded(root);
  const out: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    for await (const e of Deno.readDir(join(root, dir))) {
      const rel = dir === "" ? e.name : dir + "/" + e.name;
      if (e.isDirectory) {
        if (!skip.some((p) => rel === p || rel.startsWith(p + "/"))) await walk(rel);
        // THE LIVE TESTS ARE NOT NODES, AND THE MECHANISM IS THE NAME (2026-10-13): they are
        // `tests/live/*.ts`, which Deno's discovery pattern does not match, so the suite never finds
        // them — and `deno task test:live` runs them by name, which discovery has no say in. Measured
        // that afternoon: `deno test -A <path>` ran a file a directory scan had skipped, and the scan
        // never saw it. A key in the environment is not consent to spend, so no rule here needs to
        // keep them out: a rule that can never fire is worse than none.
      } else if (e.isFile && TEST_FILE.test(e.name)) out.push(rel);
    }
  };
  await walk("");
  return out.sort();
}

/** `deno.json`'s `exclude`, plus the three directories that are never ours. */
async function excluded(root: string): Promise<string[]> {
  const cfg = JSON.parse(await Deno.readTextFile(join(root, "deno.json"))) as {
    exclude?: string[];
  };
  return [...(cfg.exclude ?? []), ...NEVER];
}

/**
 * Every node reachable FORWARD from `entries` by importing: every edge, or only the ones of `kind`. Used
 * to report what nothing reaches, and to ask what `deno test` would type-check anyway.
 */
export function reachable(graph: Graph, entries: string[], kind?: EdgeKind): Set<string> {
  const seen = new Set<string>(entries);
  const queue = [...entries];
  for (let head = 0; head < queue.length; head++) {
    for (const dep of deps(graph, queue[head], kind)) {
      if (!seen.has(dep)) {
        seen.add(dep);
        queue.push(dep);
      }
    }
  }
  return seen;
}

/**
 * THE SELECTION: selected test file -> the changed file that selected it (itself, for a changed test file).
 *
 * One breadth-first walk on the REVERSED graph, so the cost is O(graph) and not O(tests x graph): start at
 * the changed files, walk towards whoever IMPORTS them, and a test file is selected when the walk reaches
 * it. `via` is the first changed file to reach a node, and it is printed, because the reason a test is in
 * the set is the thing a person wants to check.
 *
 * `kind` IS THE DISPATCH, and both walks are worth having: `"value"` follows only the edges that LOAD a
 * module, so it is the set worth RUNNING; leaving `kind` out follows every edge, so it is the set whose
 * TYPES move with the change — the set worth CHECKING. A type edge is in one of them and never in neither.
 */
export function impact(
  changed: string[],
  graph: Graph,
  tests: string[],
  kind?: EdgeKind,
): Map<string, string> {
  const importers: Map<string, string[]> = new Map();
  for (const [file] of graph) {
    for (const dep of deps(graph, file, kind)) {
      const list = importers.get(dep);
      if (list === undefined) importers.set(dep, [file]);
      else list.push(file);
    }
  }
  const via = new Map<string, string>();
  for (const c of changed) if (!via.has(c)) via.set(c, c);
  const queue = [...via.keys()];
  for (let head = 0; head < queue.length; head++) {
    const file = queue[head];
    for (const importer of importers.get(file) ?? []) {
      if (via.has(importer)) continue;
      via.set(importer, via.get(file)!);
      queue.push(importer);
    }
  }
  const selected = new Map<string, string>();
  for (const t of tests) {
    const reason = via.get(t);
    if (reason !== undefined) selected.set(t, reason);
  }
  return selected;
}

/** The paths `impact` selects, sorted — the set that gets run, or checked, depending on `kind`. */
export function selectTests(
  changed: string[],
  graph: Graph,
  tests: string[],
  kind?: EdgeKind,
): string[] {
  return [...impact(changed, graph, tests, kind).keys()].sort();
}

/**
 * WHAT THE TOOL WILL DO with a set of changed files: the two buckets an edge kind implies, and the whole
 * dispatch, so it can be asserted as one thing.
 *
 * `run` is the walk over VALUE edges — the modules a test LOADS, so the set worth running. `check` is
 * everything else the change can break: the changed files THEMSELVES, and the test files that reach one
 * through a TYPE edge — minus whatever `deno test <run>` will type-check anyway, because a run type-checks
 * the files it runs and every module they import, type-only edges included.
 *
 * THE TWO ARE NEVER BOTH EMPTY FOR A CHANGED FILE. A file no test can reach is in `check` by itself, which
 * is what makes "a type changed and nothing ran" impossible — the one outcome a dropped type edge would
 * produce, and the reason the edge is DISPATCHED instead.
 */
export interface Plan {
  /** test file -> the changed file that selected it, over VALUE edges only. */
  run: Map<string, string>;
  /** test file -> the changed file that selected it, over EVERY edge. */
  all: Map<string, string>;
  /** files to type-check, sorted: the changed ones and the types-only tests, less what the run covers. */
  check: string[];
  /**
   * THE FILES `check` LEFT OUT BECAUSE THE RUN COVERS THEM, sorted — named so the exemption is a DECISION
   * THE TOOL STATES, not an absence nobody can see. A green `test:changed` here does NOT mean these
   * type-check, and that is the whole harm of the hole (card `t20261013-204500-c31a`: an agent reported
   * `fast` EXIT 0 on a tree, and the same tree on main went red in 3.6 seconds with 663 type errors).
   */
  skipped: string[];
}

export function plan(changed: string[], graph: Graph, tests: string[]): Plan {
  const run = impact(changed, graph, tests, "value");
  const all = impact(changed, graph, tests);
  const typesOnly = [...all.keys()].filter((t) => !run.has(t));
  const covered = reachable(graph, [...run.keys()]);
  const wanted = [...new Set([...changed, ...typesOnly])].sort();
  const check = wanted.filter((f) => !covered.has(f));
  const skipped = wanted.filter((f) => covered.has(f));
  return { run, all, check, skipped };
}

/**
 * Prints the report, then CHECKS the types and RUNS the selection. Returns the first nonzero exit code, or
 * 0 when there is nothing to do.
 */
async function main(): Promise<number> {
  const unknown = Deno.args.filter((a) => a !== "--list");
  if (unknown.length > 0) {
    console.error(USAGE + " (unknown argument: " + unknown.join(" ") + ")");
    return 2;
  }
  const root = repoRoot();
  const tests = await testFiles(root);
  const graph = await buildGraph(root, tests);
  const changed = await changedFiles(root);

  // THE DISPATCH, in one place (`plan`), because the two buckets are the thing worth asserting: TO RUN is
  // the walk over VALUE edges, TO CHECK is everything else the change can break.
  const { run, all, check: planned, skipped } = plan(changed, graph, tests);
  // A CHANGED PATH THAT IS GONE IS NOT A FILE TO TYPE-CHECK (2026-10-11, hit twice in one afternoon).
  // `git status` and the diff against origin/main both report a DELETED path, and `plan` is right to keep
  // it: the graph has to walk it to find the tests that still name it (`resolveSpecifier` resolves a
  // missing specifier from its own text on purpose). But `deno check <deleted>` fails with TS2307 BEFORE
  // anything runs, so the lane reported red for a change whose tests had not started - and the deletion of
  // a test file selects no run either, so the whole fast lane was dead for that commit. What a deleted file
  // can break is its importers, which the walk already selected; the path itself is not checkable.
  const gone: string[] = [];
  for (const f of planned) {
    if (!(await isFile(join(root, f)))) gone.push(f);
  }
  const goneSet = new Set(gone);
  const toCheck = planned.filter((f) => !goneSet.has(f));
  const toRun = [...run.keys()].sort();
  const typesOnly = [...all.keys()].filter((t) => !run.has(t));

  console.log(
    "test:changed: " + changed.length + " source file(s) changed -> " + toRun.length + " of " +
      tests.length + " test file(s) to RUN" +
      (toCheck.length === 0 ? "" : ", " + toCheck.length + " file(s) to TYPE-CHECK"),
  );
  for (const f of toRun) {
    const via = run.get(f);
    console.log("  " + f + (via === f ? "   (changed itself)" : "   <- " + via));
  }
  const checked = new Set(toCheck);
  // SAID OUT LOUD, beside the other "why this is not in the list" lines. The type check is skipped for a
  // file the run above already reaches — a deliberate speed choice (see the header, and card
  // `t20261010-012311-810c`) — but a choice the tool PRINTS is not the same thing as a silence, and the
  // silence bought an agent a green run on a tree that was red on main (card `t20261013-204500-c31a`).
  const skippedCheck = skipped.filter((f) => !goneSet.has(f));
  if (skippedCheck.length > 0) {
    console.log(
      "  type check SKIPPED for " + skippedCheck.length +
        " changed file(s) the tests above already LOAD: " + skippedCheck.join(", "),
    );
    console.log(
      "     a green run here does NOT mean these type-check" +
        " (card t20261013-204500-c31a); `deno task test` is the gate.",
    );
  }
  for (const f of changed) {
    if (checked.has(f)) console.log("  " + f + "   (changed itself: type-checked, not run)");
  }
  for (const f of typesOnly) {
    if (!checked.has(f)) continue;
    // Not in `changed`, so `all` has a reason for it: the changed file the type edge leads back to.
    console.log("  " + f + "   types only <- " + all.get(f));
  }
  if (toRun.length === 0 && toCheck.length > 0) {
    console.log(
      "  no test LOADS a changed file, so none is RUN: what the change can break is a TYPE, and the" +
        " check below is what covers it.",
    );
  }
  // A changed file NO test can reach — said per file, because "nothing selected" and "nothing was readable"
  // look identical otherwise, and the interesting case is a NEW module nothing imports yet.
  const loaded = reachable(graph, tests);
  const unreached = changed.filter((f) => !loaded.has(f));
  if (unreached.length > 0) {
    console.log("  no test imports: " + unreached.join(", ") + " (only the full suite covers it)");
  }
  // SAID OUT LOUD, next to the other "why this is not in the list" lines: a path that is gone is a reason
  // NOT to check it, and "the file is gone" and "this script could not read it" must not look the same.
  if (gone.length > 0) {
    console.log("  deleted, so not type-checked: " + gone.join(", "));
  }
  if (toRun.length === 0 && toCheck.length === 0) {
    console.log(
      "  nothing to run. Static impact only: a subprocess, a CLI call, a runtime-read fixture or" +
        " deno.json is not an import edge — `deno task test` is the gate.",
    );
    return 0;
  }
  if (toRun.length / tests.length >= LARGE_FRACTION) {
    console.log(
      "  " + Math.round((100 * toRun.length) / tests.length) +
        "% of the suite: a LARGE set, and it runs EXACTLY this set — the selection is an optimization that" +
        " promises nothing, and the full suite is the gate.",
    );
  }
  if (Deno.args.includes("--list")) return 0;
  // THE TYPE CHECK COMES FIRST, because it is the half a selection of tests cannot cover: `deno check` is
  // the gate's own type check (deno.json's `fast`), so this is not a second opinion about types.
  if (toCheck.length > 0) {
    console.log("  deno check, " + toCheck.length + " file(s)");
    const check = new Deno.Command(Deno.execPath(), {
      args: ["check", ...toCheck],
      cwd: root,
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    }).spawn();
    const { code } = await check.status;
    if (code !== 0) return code;
  }
  if (toRun.length === 0) return 0;
  // THE RUNNER IS THE GATE'S OWN, not a second copy of it. `deno task test` is the ONE place the job
  // count lives (it was `DENO_JOBS` in deno.json until 2026-10-18, when the knob was removed), so the inner
  // the same temperature. 2 rather than 6: this box has 8 LOGICAL but 4 PHYSICAL cores, and at 6 two
  // suites at once -- an agent's and a push hook's -- made the two load-sensitive tests
  // (`session_save_durable_test.ts:320`, `tui_suspend_pty_test.ts:46`) fail for reasons that had nothing
  // to do with any change. One runner at a time is still the rule; 2 is what makes an accident survivable.
  // the same temperature. Spawning `deno test -A --parallel` here left DENO_JOBS unset, and Deno's
  // default is one job per core — 8 on this box — so the FAST lane ran hotter than the gate it is
  // meant to agree with (t20261006-065731-d2c9, t20261006-180255-535c). The SELECTION is what makes
  // this lane fast; its temperature was never meant to differ.
  //
  // AND THE TEMPERATURE WAS WRONG IN THE OTHER DIRECTION UNTIL 2026-10-15: the count was written
  // `DENO_JOBS=${DENO_JOBS:-6}`, and Deno's task shell does NOT expand that spelling — it set the
  // variable to that literal STRING, which Deno cannot read as a number, so BOTH this lane and the gate
  // ran one file at a time. That is the 9m31s a 107-file selection cost the same night, and 691 s for
  // `deno task check` against 226 s for the same test step invoked directly. The literal is the fix.
  //
  // NO `--` BEFORE THE FILES: `deno task test -- <file>` runs the WHOLE suite (measured 2026-10-09,
  // 2m33s and still going). `deno task test <file>` passes it through: 3 tests in 483ms.
  //
  // The DISK gate rides along: `deno task test` runs `deno task disk` first, so both the inner loop and
  // the full gate refuse on a full disk in one line (tools/disk_gate.ts).
  const child = new Deno.Command(Deno.execPath(), {
    args: ["task", "test", ...toRun],
    cwd: root,
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  }).spawn();
  const { code } = await child.status;
  return code;
}

if (import.meta.main) Deno.exit(await main());
