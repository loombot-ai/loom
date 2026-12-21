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
 * and a module you just wrote is in the set — plus the diff against where this branch left `origin/main`
 * (its merge base, so another worktree's fetch cannot add main's new files), keeping the .ts/.tsx
 * modules and every non-TS file an import resolves to (a text import such as a `.css`/`.json` asset, or
 * a `.js` module with imports of its own). A test file is selected when it TRANSITIVELY IMPORTS one of
 * them; a changed test file selects itself, and every test file that imports it.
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
 * dispatch exists to avoid. The reason a type edge was ever a problem is a BARREL — `loombot/web.ts`
 * re-exports `WebItem` (a type) beside the page's scripts, so importing only the type joined a caller to
 * the page's whole graph, and a one-byte change to a page script selected tests that never load it.
 *
 * IT IS THE DEFAULT NOW (2026-11-08, card `t20261108-042014-c746`), and THAT is what makes it work. An
 * instruction not to run the full suite had to be repeated to three lanes and was still disobeyed — because
 * the DEFAULT was the full suite, and a default outranks a sentence in a brief. So:
 *   - `deno task test` is THIS tool: the tests a change can affect, printed before anything runs;
 *   - `deno task test:all` is the whole suite, byte-identical to what `deno task test` was before it, and
 *     that is what CI (`suite.yml`) runs. The push hook's `deno task check` ENDS WITH `test:changed`, this
 *     tool (since 2026-12-16: the full suite in parallel died of SIGSEGV about half the time on a dev machine,
 *     so the local gate refused pushes for a reason that had nothing to do with the code), and
 *     `tests/test_changed_test.ts` asserts both halves;
 *   - `deno task test <file>...` runs the files named, which is what `tools/run_tests.ts` tells a reader to
 *     do for a change they are reading, and `--all` is the escape hatch for wanting the whole run on purpose.
 *
 * IT PROMISES NOTHING, AND THAT IS THE DESIGN. Impact is approximate: a test can break through a subprocess, a
 * CLI invocation, a fixture or a shared data file it never imports. So a set that is a large fraction of the
 * suite is RUN AS IT IS, said out loud, rather than second-guessed against a budget — and every changed
 * source NO test reaches is PRINTED, because that list is the whole of what makes the selection trustworthy.
 *
 * WHEN IT CANNOT COMPUTE THE SELECTION IT SAYS SO AND RUNS EVERYTHING (`fallbackReason`, `changedPaths`): no
 * git, no baseline (`origin/main` and `main` both missing), a changed path outside the roots it knows, or a
 * change to `deno.json` / `tools/run_tests.ts` / this file — the selection's own machinery. A guess in any
 * of those would be a verdict the tool cannot have.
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
 *   - every resolved RELATIVE import specifier is an EDGE, whatever the target's extension and whether or
 *     not the file exists: a `.css`/`.json` asset read as text, a `.js` module with imports of its own,
 *     and a specifier whose `?query`/`#hash` is stripped before resolving (`./y.ts?page=...`). A data
 *     file nothing imports (`.json`, `.jsonl`, a fixture, a `.md` read at run time) still selects nothing
 *     UNLESS it is one of the `SUPPORT_MAP` entries — the two files whose readers are named by hand — or
 *     under a `SUPPORT_TREES` pattern (the shipped library's markdown, its readers measured), and
 *     deliberately nothing more;
 *   - and a test that reads a file at RUNTIME has no edge to it.
 * That is why the full suite stays CI's gate (`deno task test:all`), behind the selection `check` runs. See
 * `tests/test_changed_test.ts` for the assertions over this repo's own graph, and for the summary line that
 * counts what no test reaches.
 *
 * Usage: deno task test [--list] [--all] [<test file>...]
 * `--list` prints the selection and stops, without spawning anything.
 * `--all` runs the whole suite — the same thing `deno task test:all` does.
 */
import { dirname, fromFileUrl, join, relative, resolve } from "@std/path";

/** Paths never walked, whatever `deno.json` says: git's own, a session directory, a nested checkout. */
const NEVER = [".git", ".loom", "node_modules"];

/** A path that is not ours to select for, for the same reason. */
const NOT_OURS = /(^|\/)(\.git|\.loom|node_modules)\//;

/** Deno's own rule for a test file — `{*_,*.,}test.ts` — for the two extensions this repo uses. */
const TEST_FILE = /^(?:.*[._])?test\.tsx?$/;

/**
 * CODE-LIKE files: the changed paths `graphSeed` admits directly. A non-code asset a changed selection
 * names (a `.css`/`.json` read as text) is admitted only when the graph holds it as a node. Every
 * resolved RELATIVE import target is a graph node and is scanned for imports, `.js` modules included —
 * a `.js` module is never a leaf, because its own imports are edges like anyone else's.
 */
const SOURCE = /\.(?:tsx?|jsx?|mjs)$/;

/** The files `deno check` can read: a changed path outside these is never a type-check target. */
const CHECKABLE = /\.(ts|tsx|js|jsx|json)$/;

/** The only kind of specifier this graph follows. */
const RELATIVE = /^\.\.?\//;

/** A selection this big is worth SAYING OUT LOUD: it is most of the suite, so it is most of the wait. */
const LARGE_FRACTION = 1 / 3;

const NL = String.fromCharCode(10);

const USAGE = "usage: deno task test [--list] [--all] [<test file>...]";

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
 * A module can name the same specifier TWICE with different kinds, and `loombot/web.ts` does exactly that
 * (`export { projectRich } ... from "./web_items.ts"` beside `export type { WebItem } ... from it`). A
 * VALUE naming WINS: that module IS loaded, whatever else is said about it.
 *
 * Patterns rather than a real parser, and the third one is deliberate: a DYNAMIC import with a literal
 * specifier is a real edge — `await import("../loombot/serve.ts")` in a test reaches that module — while a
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
 * over a `.ts` file). A `?query` or `#hash` is stripped first: Deno allows `./y.ts?page=...` as a module
 * specifier, and the repo uses it.
 */
async function resolveSpecifier(
  root: string,
  from: string,
  spec: string,
): Promise<string | undefined> {
  const path = spec.replace(/[?#].*$/, "");
  if (!RELATIVE.test(path)) return undefined;
  let abs = resolve(root, dirname(from), path);
  if (!(await isFile(abs))) {
    const candidates = [abs + ".ts", abs + ".tsx", join(abs, "index.ts")];
    if (/\.js$/.test(path)) candidates.unshift(abs.replace(/\.js$/, ".ts"));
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
      // ONE RULE: every resolved relative specifier is a node and an edge, whatever the target's
      // extension and whether or not it exists on disk. A deleted file keeps the edge from its importers
      // (like a deleted `.ts` module), and a non-TS asset is reached exactly like a `.ts` module is.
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
 * everything else the change can break: the CHECKABLE changed files THEMSELVES, and the test files that
 * reach one through a TYPE edge — minus whatever `deno test <run>` will type-check anyway, because a run
 * type-checks the files it runs and every module they import, type-only edges included. A changed file
 * `deno check` cannot read (a `.css`/`.md` asset) is left to the tests it selects, not checked.
 *
 * THE TWO ARE NEVER BOTH EMPTY FOR A CHECKABLE CHANGED FILE. A file no test can reach is in `check` by
 * itself, which is what makes "a type changed and nothing ran" impossible — the one outcome a dropped
 * type edge would produce, and the reason the edge is DISPATCHED instead.
 */
export interface Plan {
  /** test file -> the changed file that selected it, over VALUE edges only. */
  run: Map<string, string>;
  /** test file -> the changed file that selected it, over EVERY edge. */
  all: Map<string, string>;
  /**
   * files to type-check, sorted: the CHECKABLE changed ones and the types-only tests, less what the run
   * covers.
   */
  check: string[];
  /**
   * THE FILES `check` LEFT OUT BECAUSE THE RUN COVERS THEM, sorted — named so the exemption is a DECISION
   * THE TOOL STATES, not an absence nobody can see. A green `test:changed` here does NOT mean these
   * type-check, and that is the whole harm of the hole (card `t20261013-204500-c31a`: an agent reported
   * `fast` EXIT 0 on a tree, and the same tree on main went red in 3.6 seconds with 663 type errors).
   */
  skipped: string[];
  /**
   * Every file the tests in `run` LOAD (value edges, forward). A changed source in here IS exercised, whatever
   * `via` says: a changed TEST selects itself first, so the module only it imports never becomes anyone's `via`
   * — which reported every module under a new feature's own new tests as UNREACHED (`loom/acp/*`, 2026-12-18).
   */
  loaded: Set<string>;
}

export function plan(changed: string[], graph: Graph, tests: string[]): Plan {
  const run = impact(changed, graph, tests, "value");
  const all = impact(changed, graph, tests);
  const typesOnly = [...all.keys()].filter((t) => !run.has(t));
  const covered = reachable(graph, [...run.keys()]);
  // A file `deno check` cannot read (a `.css`/`.md` asset) is not a type-check target: a change to one is
  // answered by the tests it selects, not by handing it to the type checker.
  const wanted = [...new Set([...changed, ...typesOnly])].filter((f) => CHECKABLE.test(f)).sort();
  const check = wanted.filter((f) => !covered.has(f));
  const skipped = wanted.filter((f) => covered.has(f));
  return { run, all, check, skipped, loaded: reachable(graph, [...run.keys()], "value") };
}

/**
 * Prints the report, then CHECKS the types and RUNS the selection. Returns the first nonzero exit code, or
 * 0 when there is nothing to do.
 */
/**
 * WHERE THIS TOOL CAN REASON AT ALL (card `t20261108-042014-c746`). A changed path under one of these is a
 * module an import graph can answer for; a path anywhere else — `gym/`, `docs/`, a root-level file — is a
 * change whose test story this graph does not know, and a selection there would be a guess dressed up as a
 * verdict. `cli/` is on the list because the card names it and there is no such directory today: a promise
 * that costs nothing, rather than an inventory that rots.
 */
export const KNOWN_ROOTS = [
  "loom",
  "tests",
  "tools",
  "client",
  "shared",
  "relay",
  "loombot",
  "cli",
];

/**
 * THE FILES WHOSE CHANGE MAKES THE SELECTION ITSELF SUSPECT. `deno.json` carries the test task, the exclude
 * list and the import map; `tools/run_tests.ts` is the runner this tool spawns; and this file IS the scan.
 * A change to one of them and the tool would be judging the machine it is standing in, so the fallback takes
 * it instead of a selection nobody could trust.
 */
export const RUNNER_PATHS = ["deno.json", "tools/run_tests.ts", "tools/test_changed.ts"];

/**
 * THE FILES NO IMPORT EDGE JOINS TO THE TESTS THAT USE THEM — the one blind spot the whole-graph scan cannot
 * close, so it is written down rather than left silent (card `t20261108-042014-c746`: "a small explicit map
 * for the fixtures/support files ... keep that map SHORT and honest"). Every entry is a file a test READS AT
 * RUN TIME, with its readers NAMED from a grep, and `tests/test_changed_test.ts` asserts all four properties
 * of each one: the file exists, every reader is a test file in the tree, the file has NO import edge (or the
 * entry is dead weight), and the entry selects exactly the readers it names.
 *
 * THE SMALLNESS IS THE FEATURE. A map that grew to cover every data file would be a second, worse import
 * graph that nobody maintains; two entries are what this tree actually has, and the summary line after every
 * run counts the changed sources no test reaches, so the rest cannot pass unnoticed.
 */
export const SUPPORT_MAP: Record<string, string[]> = {
  // Read at run time by `new URL("./fixtures/notices-stale-20260926.jsonl", import.meta.url)` — the
  // interrupted-notice record two suites replay. Exported by nothing, imported by nothing, invisible here.
  "tests/fixtures/notices-stale-20260926.jsonl": [
    "tests/loombot_notices_test.ts",
    "tests/loombot_state_snapshot_test.ts",
  ],
  // esbuild's `onResolve` alias inside `tests/page_script.ts`'s `SESSION_LINK_STUB_JS` — a STRING handed to
  // the bundler, so no import statement names it. The four suites that run a page built with that stub.
  "tests/fixtures/platform_link_stub.js": [
    "tests/client_conversation_rebuild_test.ts",
    "tests/client_send_recovery_test.ts",
    "tests/client_send_retry_test.ts",
    "tests/client_two_clocks_test.ts",
  ],
};

/**
 * THE SAME BLIND SPOT, FOR A WHOLE TREE OF FILES: the shipped library's markdown. An entry's `README.md` is
 * read at run time — by the gates over the library (front matter, descriptions, entry files, keywords,
 * conservation), by the system prompt that lists the entries, and by the apps and the board whose pages
 * quote an entry — so no import edge reaches it, and a README-only edit used to select NOTHING ("0 of N
 * test files", measured 2026-12-19) while the gate that reads it could go red.
 *
 * THE READERS ARE FOUND TWO WAYS, so the list cannot quietly rot:
 *   - `scan`, DERIVED on every run: a test file whose code (comments stripped) names the library the way a
 *     reader does - `BUILTIN_DIR`, `libraryRoots(`, or a `loom/library/<path>.md` literal - is a reader. A new test
 *     that reads the library this way is selected from the day it exists, with no edit here.
 *   - `readers`, MEASURED: the whole suite run with every `.md` under `loom/library/` denied failed in exactly
 *     these files (2026-12-19). It is what the scan cannot see: a README reached through a relative URL
 *     (`app_tally_page`), or through a tool that walks the whole tree (`entry_file_gate`). The measurement is
 *     `tools/measure_library_readers.ts`, and it exits non-zero when it finds a reader that neither the scan nor
 *     this list names - run it when a test starts reading the library some new way.
 * `tests/test_changed_test.ts` asserts that every listed reader is a test file, that the scan finds a new one,
 * and that a README edit selects both.
 */
export const SUPPORT_TREES: { pattern: RegExp; scan?: RegExp; readers: string[] }[] = [
  {
    pattern: /^loom\/library\/.+\.md$/,
    scan: /BUILTIN_DIR|libraryRoots\(|loom\/library\/[\w./-]*\.md/,
    readers: [
      "tests/app_opponent_brief_test.ts",
      "tests/app_tally_page_test.ts",
      "tests/board_tools_test.ts",
      "tests/bundle_release_test.ts",
      "tests/description_gate_test.ts",
      "tests/entry_file_gate_test.ts",
      "tests/library_entry_conservation_test.ts",
      "tests/library_front_matter_guard_test.ts",
      "tests/library_keywords_test.ts",
      "tests/library_test.ts",
      "tests/rollout_e2e_agent_test.ts",
      "tests/rollout_surface_test.ts",
      "tests/system_library_gate_test.ts",
      "tests/workdir_library_test.ts",
    ],
  },
];

/**
 * `trees` with each `scan` applied: its readers plus every test file whose code matches it. Read from disk
 * once per run - the same files the import graph already read.
 */
export async function scannedTrees(
  root: string,
  tests: string[],
  trees = SUPPORT_TREES,
  read: (path: string) => Promise<string> = (p) => Deno.readTextFile(join(root, p)),
): Promise<{ pattern: RegExp; readers: string[] }[]> {
  const sources = new Map<string, string>();
  const source = async (t: string) => {
    if (!sources.has(t)) sources.set(t, stripComments(await read(t).catch(() => "")));
    return sources.get(t)!;
  };
  const out = [];
  for (const tree of trees) {
    const readers = new Set(tree.readers);
    if (tree.scan) { for (const t of tests) if (tree.scan.test(await source(t))) readers.add(t); }
    out.push({ pattern: tree.pattern, readers: [...readers].sort() });
  }
  return out;
}

/** One support file, and the path a walk should START from to find the tests that use it. */
export interface SupportHit {
  support: string;
  start: string;
}

/**
 * The support files in a changed set, expanded into the walk's starting points: a path named in `map`, or one
 * a `trees` pattern matches. An unmapped file is absent.
 */
export function supportStarts(
  changed: string[],
  map = SUPPORT_MAP,
  trees = SUPPORT_TREES,
): SupportHit[] {
  const hits: SupportHit[] = [];
  for (const support of changed) {
    const starts = new Set(map[support] ?? []);
    for (const tree of trees) {
      if (tree.pattern.test(support)) { for (const r of tree.readers) starts.add(r); }
    }
    for (const start of starts) hits.push({ support, start });
  }
  return hits;
}

/**
 * WHY THE SELECTION CANNOT BE COMPUTED — or `null` when it can. The card's four cases live in two functions
 * on purpose: this one is about the PATHS (outside the known roots, or `deno.json` and the runner itself),
 * and `changedPaths` owns the two about the MACHINE (no git, no baseline). Together they make the fallback a
 * DECISION with a sentence rather than an emergent behaviour.
 */
export function fallbackReason(changed: string[]): string | null {
  for (const path of changed) {
    if (RUNNER_PATHS.includes(path)) {
      return "`" + path +
        "` is the selection's own machinery (the task map, the runner, or this scan)," +
        " so this tool cannot judge the tree it is standing in";
    }
    if (!path.includes("/") || !KNOWN_ROOTS.includes(path.split("/")[0])) {
      return "`" + path + "` is outside the roots this selection knows (" + KNOWN_ROOTS.join(", ") +
        "), so no import graph here can say what it affects";
    }
  }
  return null;
}

/**
 * THE SILENT GAP, NAMED: every changed path that no test reaches.
 *
 * `all`'s VALUES are the changed files that selected at least one test file, and `supportReached` is the
 * support files whose map entry selected one. Everything else in `changed` is a change this run does NOT
 * exercise, and printing it is why the selection can be trusted at all: a tool that dropped these quietly
 * would report a green run on a tree nobody tested.
 */
export function unreached(
  changed: string[],
  all: Map<string, string>,
  supportReached: Set<string> = new Set(),
  loaded: Set<string> = new Set(),
): string[] {
  const reached = new Set(all.values());
  return changed.filter((p) => !reached.has(p) && !supportReached.has(p) && !loaded.has(p)).sort();
}

/** The one line a reader gets AFTER the run: what exists, what ran, and what nothing reached. */
export function summaryLine(tests: number, ran: number, gaps: number | null): string {
  return tests + " test files in the tree, " + ran + " ran, " +
    (gaps === null
      ? "changed sources unreached: NOT COMPUTED (the whole suite ran — see the reason above)"
      : gaps + " changed sources unreached");
}

/** `err`'s own sentence, whatever `err` is. */
function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** HOW THE CHANGED SET IS READ, and the seam a test needs: a test cannot uninstall git from the machine. */
export interface GitProbe {
  git(args: string[]): Promise<string>;
  base(): Promise<string | undefined>;
}

/** The changed set, and — when it could not be read — WHY, which is the one thing that must never be silent. */
export interface ChangedSet {
  /** Every path the two git reads reported, repo-relative and sorted: unfiltered, because the fallback and the
   * support map both need the paths an import graph cannot read (`.json`, `.js`, `.md`, `deno.json`). */
  changed: string[];
  /** Why the set is unknown, or null when it is known. */
  reason: string | null;
}

/**
 * THE CHANGED SET: uncommitted (staged AND unstaged) plus untracked, plus everything ahead of the baseline.
 *
 * `reason` is non-null ONLY when the set is unknowable, and then the caller runs EVERYTHING: "no git" is the
 * machine without the command, and "no baseline" is a checkout where neither `origin/main` nor `main`
 * resolves, so "commits ahead of origin/main" names nothing. Selecting from an empty set in either case
 * would be the worst outcome this tool has — a green run on a tree nothing looked at.
 */
export async function changedPaths(root = repoRoot(), probe?: GitProbe): Promise<ChangedSet> {
  const run = probe?.git ?? ((args: string[]) => git(root, args));
  let status: string;
  try {
    status = await run(["status", "--porcelain", "-z"]);
  } catch (err) {
    return { changed: [], reason: "no git: " + message(err) };
  }
  const base = probe?.base === undefined ? await baseRef(root) : await probe.base();
  if (base === undefined) {
    return {
      changed: [],
      reason:
        'no baseline: neither `origin/main` nor `main` resolves here, so "commits ahead of origin/main"' +
        " names nothing",
    };
  }
  const out = new Set(parsePorcelain(status));
  try {
    // AGAINST THE MERGE BASE, NOT THE TIP (2026-12-20): `origin/main` is one ref shared by every worktree of a
    // clone, so a fetch in ANY of them moves it, and a diff against the moved tip lists every file main gained
    // since this branch forked — as deletions, which `deno check` then fails on with TS2307. The merge base is
    // where THIS branch left main, so the diff is this worktree's own changes and nothing else.
    // A clone with no common history (a shallow one) keeps the diff against the tip.
    const fork = (await run(["merge-base", "HEAD", base]).catch(() => "")).trim() || base;
    for (const p of parseNameList(await run(["diff", "--name-only", "-z", fork]))) out.add(p);
  } catch (err) {
    return { changed: [], reason: "no git: " + message(err) };
  }
  return { changed: [...out].filter((p) => p !== "").sort(), reason: null };
}

/**
 * The changed paths the IMPORT GRAPH can answer for: code-like files (`.ts`/`.tsx`/`.js`/`.jsx`/`.mjs`)
 * outside git's own directories, any non-code path the graph holds as a node (a file some import resolves
 * to), plus the one edge the graph cannot see.
 *
 * A CHANGE UNDER `client/` IS A CHANGE TO THE RIG, and this is the ONE edge a specifier scan misses. (Those
 * files are `.js` on purpose — browser JavaScript, not typed modules — so they are not in the `.ts`/`.tsx`
 * set this bucket type-checks either; `client/README.md` has the measurement.) The page tests reach the
 * client through `clientBundle({ entry: "client/pages/session.js" })` — a STRING argument to esbuild — so no
 * import statement joins a test to the code it drives, and a broken `client/panel.js` would select NOTHING to
 * run. `tests/page_script.ts` is the module every page test imports for its bundle, so naming it here puts
 * the whole page suite back in the selection.
 *
 * `graph` IS REQUIRED. A non-code changed path is admitted only when the graph holds it as a node; a call
 * site that forgot the graph would silently drop every text-imported asset from the seed.
 */
export function graphSeed(changed: string[], graph: Graph): string[] {
  const out = new Set(
    changed.filter((p) => !NOT_OURS.test(p) && (SOURCE.test(p) || graph.has(p))),
  );
  if (changed.some((p) => p.startsWith("client/"))) out.add("tests/page_script.ts");
  return [...out].sort();
}

/**
 * THE WHOLE SUITE'S OWN DOOR, and it is not a second copy of anything: `deno task test:all` is
 * `deno task disk && deno run -A tools/run_tests.ts`, byte-identical to what `deno task test` was before
 * 2026-11-08 — the disk gate first, then the runner's door, which carries the flags, the job count and the
 * sentence a runner that died without failing a test gets. This tool only ever chooses WHAT to hand it.
 *
 * NO `--` BEFORE THE FILES: `deno task test -- <file>` runs the WHOLE suite (measured 2026-10-09, 2m33s and
 * still going). `deno task test:all <file>` passes it through, which is what a selection is.
 */
async function runSuite(root: string, files: string[]): Promise<number> {
  const child = new Deno.Command(Deno.execPath(), {
    args: ["task", "test:all", ...files],
    cwd: root,
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  }).spawn();
  const { code } = await child.status;
  return code;
}

/**
 * **A CHANGE THE GRAPH CANNOT PLACE IS TYPE-CHECKED, NOT ANSWERED WITH THE WHOLE SUITE** (2026-12-17).
 *
 * `fallback` below runs all 276 test files when the changed set cannot be selected for. That was defensible
 * while the whole suite was something this machine could run; it is not any more: the parallel suite dies of
 * SIGSEGV about one run in three here (measured: 4 of 8 pre-push logs on 2026-12-16, and the halves of the tree
 * each pass on their own), so every commit that touches `deno.json` or `CHANGELOG.md` — files no test imports —
 * turned the local gate into a coin toss. The lane then either pushed with `--no-verify` or sat red for a reason
 * that had nothing to do with the change.
 *
 * WHAT REPLACES IT IS THE MEASUREMENT THAT IS STILL POSSIBLE: `deno check` on the changed files themselves. For a
 * data or config file that is nothing, and the tool SAYS SO by name rather than claiming a verdict — the same
 * honesty `unreached` exists for. The whole suite still runs, in CI (`suite.yml`) and by name (`test:all`).
 */
async function unplaceable(
  root: string,
  changed: string[],
  why: string,
  list: boolean,
): Promise<number> {
  console.log("test: NO SELECTION — " + why + ".");
  const checkable = changed.filter((f) => CHECKABLE.test(f));
  if (checkable.length === 0) {
    console.log(
      "  nothing here is code a type check can read (" + changed.join(", ") + "), so nothing ran." +
        " The whole suite runs in CI (suite.yml) and by name (deno task test:all).",
    );
    return 0;
  }
  console.log(
    "  type-checking the changed files instead of the suite: " + checkable.join(", ") +
      ". The whole suite runs in CI (suite.yml) and by name (deno task test:all).",
  );
  if (list) return 0;
  const child = new Deno.Command(Deno.execPath(), {
    args: ["check", ...checkable],
    cwd: root,
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  }).spawn();
  const { code } = await child.status;
  return code;
}

async function main(): Promise<number> {
  const list = Deno.args.includes("--list");
  const everything = Deno.args.includes("--all");
  const unknown = Deno.args.filter((a) => a.startsWith("-") && a !== "--list" && a !== "--all");
  if (unknown.length > 0) {
    console.error(USAGE + " (unknown argument: " + unknown.join(" ") + ")");
    return 2;
  }
  // A NAMED FILE IS AN INSTRUCTION, NOT A SELECTION: `deno task test tests/<x>_test.ts` is what
  // `tools/run_tests.ts` tells a reader to do while reading a change, and it must keep meaning "these files".
  const named = Deno.args.filter((a) => !a.startsWith("-"));
  const root = repoRoot();
  const tests = await testFiles(root);

  if (everything) {
    console.log(
      "test: --all — the WHOLE suite, every one of the " + tests.length +
        " test files in the tree.",
    );
    if (list) {
      console.log(summaryLine(tests.length, tests.length, null));
      return 0;
    }
    const code = await runSuite(root, []);
    console.log(summaryLine(tests.length, tests.length, null));
    return code;
  }
  if (named.length > 0) {
    console.log(
      "test: " + named.length + " file(s) named on the command line — no selection was made.",
    );
    if (list) {
      console.log(summaryLine(tests.length, named.length, null));
      return 0;
    }
    const code = await runSuite(root, named);
    console.log(summaryLine(tests.length, named.length, null));
    return code;
  }

  const { changed, reason } = await changedPaths(root);
  const why = reason ?? fallbackReason(changed);
  if (why !== null) return await unplaceable(root, changed, why, list);

  const graph = await buildGraph(root, tests);
  const seed = graphSeed(changed, graph);

  // THE DISPATCH, in one place (`plan`), because the two buckets are the thing worth asserting: TO RUN is
  // the walk over VALUE edges, TO CHECK is everything else the change can break.
  const { run, all, check: planned, skipped, loaded } = plan(seed, graph, tests);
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

  // THE SUPPORT FILES ARE WALKED SEPARATELY, because they are the files the graph cannot see: a `.jsonl`
  // read at run time and a `.js` handed to esbuild as a STRING have no edge to follow, so their map entry
  // names the path to START from, and the tests that reach it are the ones that use them. Merged into the
  // same two buckets, so everything downstream — printing, counting, the summary — has one answer.
  const supportReached = new Set<string>();
  const testSet = new Set(tests);
  for (const hit of supportStarts(changed, SUPPORT_MAP, await scannedTrees(root, tests))) {
    const walk = impact([hit.start], graph, tests);
    let reached = false;
    for (const [file, via] of walk) {
      if (via !== hit.start || !testSet.has(file)) continue;
      reached = true;
      if (!run.has(file)) run.set(file, hit.support);
      if (!all.has(file)) all.set(file, hit.support);
    }
    if (reached) supportReached.add(hit.support);
  }

  const toRun = [...run.keys()].sort();
  const typesOnly = [...all.keys()].filter((t) => !run.has(t));
  const gaps = unreached(changed, all, supportReached, loaded);
  const gapSet = new Set(gaps);

  // THE SELECTION IS PRINTED BEFORE ANYTHING RUNS — the changed files, the tests chosen with the change that
  // chose them, the files to type-check, and every changed source NO test reaches. That last list is the
  // reason this can be trusted: it is the same sentence whether the answer is good or bad.
  console.log(
    "test: " + changed.length + " changed file(s) -> " + toRun.length + " of " + tests.length +
      " test file(s) to RUN" +
      (toCheck.length === 0 ? "" : ", " + toCheck.length + " file(s) to TYPE-CHECK"),
  );
  for (const f of changed) {
    console.log("  changed: " + f + (gapSet.has(f) ? "   (no test reaches it)" : ""));
  }
  for (const f of toRun) {
    const via = run.get(f);
    console.log("  " + f + (via === f ? "   (changed itself)" : "   <- " + via));
  }
  if (gaps.length > 0) {
    console.log(
      "  UNREACHED — changed, and NO test reaches it, so this run does not exercise it:",
    );
    for (const f of gaps) console.log("    " + f);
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
        " (card t20261013-204500-c31a); `deno task check` is the gate.",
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
  if (toRun.length === 0) {
    console.log(summaryLine(tests.length, 0, gaps.length));
    console.log(
      "  nothing to run. Static impact only: a subprocess, a CLI call, a runtime-read fixture or" +
        " deno.json is not an import edge — `deno task check` is the gate.",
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
  if (list) {
    console.log(summaryLine(tests.length, toRun.length, gaps.length));
    return 0;
  }
  // THE TYPE CHECK COMES FIRST, because it is the half a selection of tests cannot cover: `deno check` is
  // the gate's own type check (`deno task typecheck`, and `tools/check_tree.ts` in `check`), so this is not a
  // second opinion about types.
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
    if (code !== 0) {
      // NOT SILENT: the run never happened, so the summary says zero ran rather than letting a reader read the
      // selection above as a result.
      console.log(summaryLine(tests.length, 0, gaps.length));
      return code;
    }
  }
  const code = await runSuite(root, toRun);
  console.log(summaryLine(tests.length, toRun.length, gaps.length));
  return code;
}

if (import.meta.main) Deno.exit(await main());
