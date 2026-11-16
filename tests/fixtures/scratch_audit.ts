/**
 * THE SCAN BEHIND `tests/scratch_registration_test.ts` — which files under `tests/` make a temp dir, and
 * whether the file that makes it is the one that removes it.
 *
 * WHY THIS IS A MODULE AND NOT THE TEST ITSELF. The test is four assertions and the failure text is the
 * point; the walking, the code/string masking and the import graph are the part that needs to be read and
 * changed on its own. It is also the part that would otherwise be one more `.ts` file with a regex in it.
 *
 * WHAT IT READS. Every `.ts` under the tests root (the helpers in `fixtures/scratch.ts` and this file
 * excepted) as TEXT — it runs nothing, imports nothing the test tree owns, and needs no fixture to be
 * built: a scan that needs the suite to run first is not a guard.
 *
 * THE ONE HARD PART IS TELLING CODE FROM PAYLOAD. `tests/repl_child_snapshot_test.ts` carries a driver
 * script as an array of strings, and that script really does call `Deno.makeTempDirSync` — in a CHILD
 * process, in a different isolate, with its own registry. A regex over the bytes cannot see the quotes, so
 * it would either miss the child's call or demand a registration the file cannot make. Hence `codeMask`:
 * a small scanner that blanks comments and string bodies and leaves everything else. It is not a parser
 * and it does not need to be — the thing it protects is a handful of function names, and its mistakes are
 * the conservative kind (a match it cannot place is reported, not silently accepted).
 *
 * WHAT IT DOES NOT COVER, named rather than found later: anything outside `tests/`. Measured 2026-10-23,
 * one suite run still leaves one `loom-rollout-*` directory because `gym/trajectory/tasks/harness_test.ts`
 * imports `tests/rollout_fixtures.ts` — the dir registers in the GYM file's isolate, which has no
 * `removeScratchAtEnd()`, and the fix is those two lines in a tree this card was not allowed to edit.
 * `tools/` and `test/browser-test/` call `makeTempDir` in 23 more places for their own reasons (a rig, a
 * bundle, a smoke run); a check that demanded all of them would be red the day it was written, which is
 * how a guard teaches its readers to skip it.
 */
import { dirname, join, normalize } from "@std/path";

/** One call site, named the way a person can go and look at it. */
export type TempSite = { file: string; line: number; call: string };

export type Audit = {
  /** Every file scanned, for the "this ran" number rather than a green that could be an empty walk. */
  scanned: number;
  /** `Deno.makeTempDir*`/`mkdtemp*` called from CODE: the file is not routing the dir through the helper. */
  direct: TempSite[];
  /**
   * A test file that reaches a `scratchDir` call and does not end with `removeScratchAtEnd()`. `via` is the
   * module the call is in, and is EMPTY when it is the file's own body.
   */
  unregistered: { file: string; via: string }[];
};

/**
 * The two files whose own text is allowed to contain the call names: the helper that makes the dirs and
 * this auditor. Exempting them by NAME (rather than by a path-shaped guess) is deliberate — an exemption
 * that is invisible from the outside is what makes a guard rot.
 */
const HELPERS = ["fixtures/scratch.ts", "fixtures/scratch_audit.ts"];

/** Which byte offsets are CODE rather than comment or string. Not a parser: a scanner, and a conservative one. */
export function codeMask(src: string): Uint8Array {
  const mask = new Uint8Array(src.length).fill(1);
  const hide = (from: number, to: number) => {
    for (let k = from; k < to; k++) mask[k] = 0;
  };
  let i = 0;
  while (i < src.length) {
    const c = src[i], d = src[i + 1];
    if (c === "/" && d === "/") {
      const e = src.indexOf("\n", i);
      const to = e < 0 ? src.length : e;
      hide(i, to);
      i = to;
      continue;
    }
    if (c === "/" && d === "*") {
      const e = src.indexOf("*/", i + 2);
      const to = e < 0 ? src.length : e + 2;
      hide(i, to);
      i = to;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      const q = c;
      let j = i + 1;
      while (j < src.length) {
        if (src[j] === "\\") {
          j += 2;
          continue;
        }
        if (src[j] === q) {
          j++;
          break;
        }
        if (q !== "`" && src[j] === "\n") break; // an unterminated quote: hide the line, not the file
        j++;
      }
      hide(i, j);
      i = j;
      continue;
    }
    i++;
  }
  return mask;
}

/**
 * The second opinion, for the one case `codeMask` cannot see: a REGEX literal holding a quote (`/"/`)
 * desynchronises a scanner that does not parse regexes. An odd number of quotes before the match on its
 * own line means the match starts inside a string, whichever way the scanner read it.
 */
function inString(src: string, at: number): boolean {
  const lineStart = src.lastIndexOf("\n", at) + 1;
  let n = 0;
  for (let k = lineStart; k < at; k++) {
    if (src[k] === "\\") {
      k++;
      continue;
    }
    if (src[k] === '"' || src[k] === "'" || src[k] === "`") n++;
  }
  return n % 2 === 1;
}

/** Is `at` a code position, by both readings? */
function isCode(src: string, mask: Uint8Array, at: number): boolean {
  return mask[at] === 1 && !inString(src, at);
}

async function sources(root: string): Promise<{ rel: string; src: string }[]> {
  const out: { rel: string; src: string }[] = [];
  const walk = async (dir: string, rel: string): Promise<void> => {
    for await (const e of Deno.readDir(dir)) {
      const p = join(dir, e.name);
      const r = rel ? rel + "/" + e.name : e.name;
      if (e.isDirectory) await walk(p, r);
      else if (e.name.endsWith(".ts") || e.name.endsWith(".tsx")) {
        out.push({ rel: r, src: await Deno.readTextFile(p) });
      }
    }
  };
  await walk(root, "");
  return out.sort((a, b) => a.rel.localeCompare(b.rel));
}

/** `./x.ts` from `tests/session/b_test.ts` is `a/x.ts`; a specifier that leaves `tests/` is null (not ours). */
function resolve(from: string, spec: string): string | null {
  if (!spec.startsWith(".")) return null;
  const base = normalize(join(dirname(from), spec)).replace(/\\/g, "/");
  const withExt = /\.(ts|tsx)$/.test(base) ? base : base + ".ts";
  if (withExt.startsWith("../")) return null;
  return withExt;
}

/** Every `./x.ts` or `../y.ts` this file imports, statically or with `import(...)`. */
function importsOf(rel: string, src: string, mask: Uint8Array): string[] {
  const out = new Set<string>();
  const re = /(?:from|import)\s*\(?\s*"(\.[^"]*)"\)?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    if (!isCode(src, mask, m.index)) continue;
    const r = resolve(rel, m[1]);
    if (r) out.add(r);
  }
  return [...out];
}

export async function auditScratch(root: string): Promise<Audit> {
  const all = await sources(root);
  const audit: Audit = { scanned: 0, direct: [], unregistered: [] };
  const users = new Set<string>();
  const edges = new Map<string, string[]>();
  const tests = new Set<string>();
  const endsRegistered = new Set<string>();

  for (const { rel, src } of all) {
    if (HELPERS.includes(rel)) continue;
    audit.scanned++;
    const mask = codeMask(src);
    const at = (re: RegExp): RegExpExecArray[] => {
      const hits: RegExpExecArray[] = [];
      let m: RegExpExecArray | null;
      while ((m = re.exec(src))) if (isCode(src, mask, m.index)) hits.push(m);
      return hits;
    };

    for (
      const m of at(
        /Deno\.(?:makeTempDirSync|makeTempDir|mkdtempSync|mkdtemp)\(/g,
      )
    ) {
      audit.direct.push({
        file: rel,
        line: src.slice(0, m.index).split("\n").length,
        call: src.slice(m.index, m.index + 60).split("\n")[0],
      });
    }
    if (at(/\bscratchDir(?:Sync)?\s*\(/g).length) users.add(rel);
    if (at(/Deno\.test\s*\(/g).length) tests.add(rel);
    if (src.trimEnd().endsWith("removeScratchAtEnd();")) {
      endsRegistered.add(rel);
    }
    edges.set(rel, importsOf(rel, src, mask));
  }

  for (const file of tests) {
    // ITS OWN BODY FIRST, then breadth-first over the import graph: the registry is per ISOLATE, so a
    // fixture's dir belongs to whichever test file called into it — including one two modules away.
    // Leaving the file itself out of the walk was a hole measured on 2026-10-23: a file that calls
    // `scratchDir` directly and forgets the last line was never asked about, and every such file had been
    // given the line by the same script that wrote this check, so nothing was red to notice.
    let via: string | null = users.has(file) ? "" : null;
    const seen = new Set<string>();
    const queue: string[] = [file];
    while (via === null && queue.length) {
      const cur = queue.shift()!;
      for (const next of edges.get(cur) ?? []) {
        if (seen.has(next)) continue;
        seen.add(next);
        if (users.has(next)) {
          via = next;
          break;
        }
        queue.push(next);
      }
    }
    if (via !== null && !endsRegistered.has(file)) {
      audit.unregistered.push({ file, via });
    }
  }
  return audit;
}
