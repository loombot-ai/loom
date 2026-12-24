/**
 * `deno task coverage` - THE FULL SUITE, WITH COVERAGE, AND THE LINES IT NEVER EXECUTED, RANKED BY THE SHAPE THAT
 * HIDES A TOMBSTONE.
 *
 * WHY (card t20261108-045557-799a). A branch nobody can reach is invisible in source: it looks exactly like the
 * live ones, and the only thing that can tell you it was never taken is a run that counted. `client/platform.relay.js`
 * had `typeof client.ping === "function"` as a fallback "for a client built before `alive` existed", and it cost an
 * evening chasing a reconnect loop the fallback itself produced. The probe gate (`tools/probe_gate.ts`) refuses the
 * probes it can recognise by shape; THIS task is the other, wider net: every line the suite never ran, in every
 * file, with the ones that are BRANCH ARMS first - because an arm that never ran on this branch may be an arm that
 * cannot run at all.
 *
 * IT RUNS THE FULL SUITE, AND IT IS NOT THE RUN THAT JUDGES - that is the one measurement this file exists to
 * respect. `deno task test:all` (the pre-push hook's suite) stays UNINSTRUMENTED and byte for byte what it ran
 * before, because `deno test --coverage` multiplies the cost of a synchronous loop by 5-6x (MEASURED 2026-11-08:
 * a 64 KiB seal+open reads 4.6-10.2 ms plain against 21-29 ms instrumented, a 1 MiB frame 41-74 against
 * 321-455, three runs each) and three assertions in this suite are wall-clock bounds - under the full parallel
 * suite the instrumented run failed them at 53-121 ms against a 50 ms bound while the plain run passed. So this
 * task runs BY HAND only, never on a push and never as the judge, and
 * `deno task test` (changed-only) does not get it at all: most of the tree is not in that run, so every line it
 * never executed would be honest and useless.
 *
 * HOW A NEVER-EXECUTED LINE IS CLASSIFIED, and the two sources are lcov plus the text:
 *
 *   arm      The line is a BRANCH ARM: either the branch construct itself sits on that line and lcov's `BRDA`
 *            record reports one of its arms as taken ZERO times (`deno coverage --lcov` emits this from V8's block
 *            coverage, so it is the measurement, not a guess), or the line is the BODY of an arm whose header line
 *            DID execute - found by walking up to the nearest line at lower indentation that is a branch header
 *            (`if (`, `} else`, `else`, `case X:`, `default:`, `switch (`) and stopping at one that is not. The
 *            indentation is safe here because `deno fmt --check` runs in the same gate. A ternary arm the
 *            formatter put at the start of a line (`? ...` / `: ...`) counts as an arm.
 *   err      An ERROR OR REFUSAL PATH: the statement is `throw`, `console.*`, `reportError`, `Deno.exit` or a
 *            `.warn/.error/.fatal` log. Those are SUPPOSED to be unexecuted - the suite does not provoke them all,
 *            and a refusal nobody provoked is the code working. Counted separately so the ranking is not diluted.
 *   body     Anything else never reached: an uncalled function, a dead export, the tail of a branch that ends in
 *            a return. Worth less than an arm and more than an error path.
 *
 * AND ONE MORE MARK, which is why this file imports the gate: `probe-arm` on an arm whose HEADER LINE contains a
 * capability probe (`typeof X.y`). That is the tombstone's own signature - the guard runs, one arm never does - and
 * the report says so on the line, so a reader does not have to join two tools in their head.
 *
 * WHAT IT DOES NOT DO: it does not fail the build. Coverage of a tree this size is never complete, and a gate that
 * refused on "some line never ran" would be green only by deleting code. The failing gate is `tools/probe_gate.ts`;
 * this one is the map that tells you where to look.
 *
 * USAGE
 *   deno task coverage                      the suite, then the summary and the 15 worst files
 *   deno run -A tools/coverage.ts --explain  every file with its never-executed lines
 *   deno run -A tools/coverage.ts tests/foo_test.ts   a narrowed run, same report
 *
 * The full report is written to `<root>/.loom/coverage/dead-branches.md` (gitignored) and the path is printed, so a
 * lane can hand it on. The raw coverage directory is under TMPDIR and is REMOVED at the end unless `--keep-raw`.
 */
import { join, relative } from "@std/path";
import { probesIn } from "./probe_gate.ts";
import { deathSentence, newTempRoot, sweepTemp, TEST_ARGS } from "./run_tests.ts";

/** The env flag `run_tests.ts` has carried since 2026-10-16; the coverage run is the same suite, so it gets it. */
const V8_FLAGS = "--no-concurrent-recompilation";

export type Tag = "arm" | "err" | "body";

export interface DeadLine {
  file: string;
  line: number;
  /** The source line, `trim`med. */
  text: string;
  tag: Tag;
  /** One sentence: which arm, which header, or which error statement. */
  cause: string;
  /** The arm belongs to a capability probe (`typeof X.y`) on its header line. */
  probeArm: boolean;
}

export interface FileCoverage {
  file: string;
  executedLines: number;
  never: DeadLine[];
}

/** One file's lcov record, as the two facts a report needs: line counts and branch arms. */
export interface Record {
  /** line -> times executed */
  da: Map<number, number>;
  /** line -> the branch arms on that line, and how many times each was taken */
  brda: Map<number, number[]>;
}

/** Parse `deno coverage --lcov` output. Unrecognised lines are ignored; a record without `SF:` is skipped. */
export function parseLcov(text: string): Map<string, Record> {
  const out = new Map<string, Record>();
  let current: Record | null = null;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("SF:")) {
      current = { da: new Map(), brda: new Map() };
      out.set(line.slice(3), current);
      continue;
    }
    if (current === null) continue;
    if (line.startsWith("DA:")) {
      const [n, count] = line.slice(3).split(",");
      current.da.set(Number(n), Number(count));
    } else if (line.startsWith("BRDA:")) {
      // BRDA:<line>,<block>,<branch>,<taken> - `taken` is "-" for a branch that cannot be taken at all
      const [n, , , taken] = line.slice(5).split(",");
      const at = current.brda.get(Number(n)) ?? [];
      at.push(taken === "-" ? -1 : Number(taken));
      current.brda.set(Number(n), at);
    }
  }
  return out;
}

/** A leading character that continues the line above: `? : . ) ] } && ||`. */
const CONTINUED = /^[?:.)\]}]|^&&|^\|\|/;

/** An arm header, as `deno fmt` writes it. */
const BRANCH_HEAD =
  /^(?:}\s*)?(?:else\s+)?if\s*\(|^}\s*else\b|^else\b|^case\s|^default\s*:|^switch\s*\(|^do\s*\{/;

/** A statement whose absence is by design: a refusal, a report, an exit. */
const ERROR_PATH =
  /^(?:throw\b|console\.\w+\s*\(|reportError\s*\(|Deno\.exit\s*\(|.*\.(?:error|warn|fatal)\s*\()/;

/** How many spaces a line is indented by, tabs counted as four. */
function indentOf(line: string): number {
  let n = 0;
  for (const c of line) {
    if (c === " ") n += 1;
    else if (c === "\t") n += 4;
    else break;
  }
  return n;
}

/**
 * THE BRANCH HEADER THAT OWNS THIS LINE, or `null` when a non-branch construct does.
 *
 * Walks up while the lines above are at the same indentation or deeper, skips comments, and stops at the first
 * SHALLOWER line: if that line is a branch header it is the owner; if it is a function, a loop or a block opener,
 * the dead line is a plain body inside it. A multi-line `if (` whose condition continues on later lines is found
 * by the same walk, because the condition lines are `CONTINUED` and so the walk steps over them.
 */
export function armOwner(
  lines: string[],
  line: number,
  maxUp = 80,
): { header: number; text: string } | null {
  const ind = indentOf(lines[line - 1] ?? "");
  for (let i = line - 2; i >= Math.max(0, line - 1 - maxUp); i--) {
    const text = lines[i].trim();
    if (text === "") continue;
    if (text.startsWith("//") || text.startsWith("*") || text.startsWith("/*")) continue;
    if (indentOf(lines[i]) >= ind) continue;
    if (BRANCH_HEAD.test(text)) return { header: i + 1, text };
    if (!CONTINUED.test(text)) return null;
  }
  return null;
}

/** Classify one never-executed line, with the file's own `Record` and source text. */
export function classifyLine(
  lines: string[],
  rec: Record,
  line: number,
  probeLines: Set<number>,
): { tag: Tag; cause: string; probeArm: boolean } {
  const text = (lines[line - 1] ?? "").trim();
  const arms = rec.brda.get(line);
  if (arms !== undefined && arms.some((taken) => taken === 0)) {
    return {
      tag: "arm",
      cause: "a branch on this line has an arm taken 0 times (lcov BRDA)",
      probeArm: probeLines.has(line),
    };
  }
  if (/^[?:]/.test(text) && !text.startsWith("?.")) {
    const owner = armOwner(lines, line);
    return {
      tag: "arm",
      cause: owner === null
        ? "a ternary arm"
        : "a ternary arm under line " + owner.header + ": `" + owner.text.slice(0, 60) + "`",
      probeArm: owner !== null && probeLines.has(owner.header),
    };
  }
  const owner = armOwner(lines, line);
  if (
    owner !== null && rec.da.get(owner.header) !== undefined && (rec.da.get(owner.header) ?? 0) > 0
  ) {
    return {
      tag: "arm",
      cause: "the body of an arm under line " + owner.header + ": `" + owner.text.slice(0, 60) +
        "`",
      probeArm: probeLines.has(owner.header),
    };
  }
  if (ERROR_PATH.test(text)) {
    return {
      tag: "err",
      cause: "an error or refusal path: `" + text.slice(0, 60) + "`",
      probeArm: false,
    };
  }
  return {
    tag: "body",
    cause: owner === null
      ? "never reached"
      : "under line " + owner.header + ": `" + owner.text.slice(0, 60) + "`",
    probeArm: false,
  };
}

/**
 * Every file's never-executed lines, classified. Files outside `root` (TMPDIR fixtures, DENO_DIR) are skipped: they
 * are not this tree and nothing can be done about them.
 */
export async function deadBranches(root: string, lcov: string): Promise<FileCoverage[]> {
  const out: FileCoverage[] = [];
  for (const [path, rec] of parseLcov(lcov)) {
    const rel = relative(root, path);
    if (rel.startsWith("..") || path.startsWith("http")) continue;
    let text: string;
    try {
      text = await Deno.readTextFile(path);
    } catch {
      continue; // a file that has gone since the run (a TMPDIR fixture) has nothing to read
    }
    const lines = text.split("\n");
    const probeLines = new Set(probesIn(rel, text).map((p) => p.line));
    const never: DeadLine[] = [];
    let executed = 0;
    for (const [line, count] of rec.da) {
      if (count > 0) executed += 1;
      else if (line >= 1 && line <= lines.length) {
        never.push({
          file: rel,
          line,
          text: (lines[line - 1] ?? "").trim(),
          ...classifyLine(lines, rec, line, probeLines),
        });
      }
    }
    never.sort((a, b) => a.line - b.line);
    out.push({ file: rel, executedLines: executed, never });
  }
  return out.sort((a, b) => b.never.length - a.never.length || a.file.localeCompare(b.file));
}

/** The three counts a summary line needs. */
export function tally(
  files: readonly FileCoverage[],
): { lines: number; arm: number; err: number; body: number; probeArm: number } {
  let lines = 0, arm = 0, err = 0, body = 0, probeArm = 0;
  for (const f of files) {
    for (const d of f.never) {
      lines += 1;
      if (d.tag === "arm") arm += 1;
      else if (d.tag === "err") err += 1;
      else body += 1;
      if (d.probeArm) probeArm += 1;
    }
  }
  return { lines, arm, err, body, probeArm };
}

/** The one line a run prints first. */
export function summaryLine(files: readonly FileCoverage[], root: string): string {
  const t = tally(files);
  const withDead = files.filter((f) => f.never.length > 0).length;
  return "coverage: " + files.length + " files measured under " + (relative(root, root) || root) +
    ", " +
    withDead + " with lines never executed - " + t.lines + " never-executed lines: " + t.arm +
    " BRANCH ARMS (" + t.probeArm + " of them on a `typeof` capability probe), " + t.err +
    " error/refusal paths, " +
    t.body + " other bodies";
}

/** The ranked listing: `arm` first on every file, because that is the shape that hides a tombstone. */
export function detail(files: readonly FileCoverage[], limit: number): string {
  const out: string[] = [];
  for (const f of files.slice(0, limit)) {
    const t = tally([f]);
    if (t.lines === 0) continue;
    out.push(
      "  " + f.file + "  " + t.lines + " never executed (" + t.arm + " arms, " + t.err + " err, " +
        t.body + " body)",
    );
    const arms = f.never.filter((d) => d.tag === "arm");
    const rest = f.never.filter((d) => d.tag !== "arm");
    for (const d of [...arms, ...rest].slice(0, 12)) {
      out.push(
        "    " + d.tag.padEnd(4) + (d.probeArm ? "* " : "  ") + ":" + d.line + "  " +
          d.text.slice(0, 92),
      );
      if (d.tag === "arm") out.push("         " + d.cause);
    }
    if (f.never.length > 12) {
      out.push("    ... " + (f.never.length - 12) + " more lines, in the report");
    }
  }
  return out.join("\n");
}

/** The whole report, written to `.loom/coverage/dead-branches.md`: every file, every never-executed line. */
export function markdown(files: readonly FileCoverage[], root: string, when: string): string {
  const t = tally(files);
  const out: string[] = [
    "# Dead branches: what the full suite never executed",
    "",
    "Written by `deno task coverage` (`tools/coverage.ts`) at " + when + ".",
    "",
    summaryLine(files, root),
    "",
    "`arm` = a branch arm (lcov `BRDA` taken 0 times, or the body of an arm whose header ran). `err` = an error or",
    "refusal path, unexecuted by design. `body` = anything else never reached. `*` = the arm's header line holds a",
    "`typeof` capability probe - the tombstone's own signature. `tools/probe_gate.ts` is what FAILS a build over",
    "the ones it can recognise by shape; this report is the wider net.",
    "",
    "| file | never executed | arms | thereof on a probe | err | body |",
    "| --- | ---: | ---: | ---: | ---: | ---: |",
  ];
  for (const f of files) {
    const ft = tally([f]);
    if (ft.lines === 0) continue;
    out.push(
      "| `" + f.file + "` | " + ft.lines + " | " + ft.arm + " | " + ft.probeArm + " | " + ft.err +
        " | " + ft.body + " |",
    );
  }
  out.push("", `## Every never-executed line (${t.lines})`, "");
  for (const f of files) {
    if (f.never.length === 0) continue;
    out.push("### `" + f.file + "`", "");
    for (
      const d of [
        ...f.never.filter((x) => x.tag === "arm"),
        ...f.never.filter((x) => x.tag !== "arm"),
      ]
    ) {
      out.push(
        "- **" + d.tag + (d.probeArm ? " (on a probe)" : "") + "** line " + d.line + ": `" +
          d.text.replaceAll("`", "'").slice(0, 120) + "` - " + d.cause,
      );
    }
    out.push("");
  }
  return out.join("\n");
}

/** The directory the raw coverage JSON goes in: TMPDIR, wiped first, because `--coverage` APPENDS to it. */
function rawDir(): string {
  const tmp = Deno.env.get("TMPDIR") ?? Deno.env.get("TMP") ?? Deno.env.get("TEMP") ?? ".";
  return join(tmp, "loom-coverage-" + Deno.pid);
}

if (import.meta.main) {
  const args = Deno.args.filter((a) => a !== "--");
  const explain = args.includes("--explain");
  const keepRaw = args.includes("--keep-raw");
  const rest = args.filter((a) => !a.startsWith("--"));
  const root = join(import.meta.dirname!, "..");
  const raw = rawDir();

  await Deno.remove(raw, { recursive: true }).catch(() => {});
  await Deno.mkdir(raw, { recursive: true });

  // THE SUITE, WITH THE SAME DOOR `run_tests.ts` OPENS: a runner that dies of a signal has produced NO verdict, and
  // the sentence says so instead of leaving passing tests above a 139.
  const tempRoot = await newTempRoot();
  const child = new Deno.Command("deno", {
    args: [...TEST_ARGS, "--coverage=" + raw, ...rest],
    env: { ...Deno.env.toObject(), DENO_V8_FLAGS: V8_FLAGS, TMPDIR: tempRoot },
    cwd: root,
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  }).spawn();
  const status = await child.status;
  console.log(await sweepTemp(tempRoot));
  const sentence = deathSentence(status.code, status.signal);
  if (sentence !== null) Deno.stderr.writeSync(new TextEncoder().encode(sentence + "\n"));
  if (status.code !== 0) {
    console.error(
      "\ncoverage: the suite failed (exit " + status.code +
        "), so the report below is a partial map of a tree " +
        "that is not green. Fix the suite first; a dead-branch report over a broken run is a report about the " +
        "break.",
    );
  }

  // LCOV IS THE READING: per-line counts (`DA`) and per-branch arms (`BRDA`), both straight from V8's block
  // coverage, so nothing here has to guess what ran.
  // LCOV COMES OFF STDOUT, NOT OUT OF A FILE - MEASURED 2026-11-08, on the first real run: `deno coverage --lcov
  // <dir>` over a directory holding tens of thousands of records (this suite writes ~69,000) prints the report to
  // stdout and writes NO file, so a version that read `<dir>/lcov.info` crashed with NotFound on the run it was
  // written for. Streamed into a file here, so a report this size is never held in memory twice.
  const lcovFile = join(raw, "lcov.info");
  const gen = new Deno.Command("deno", {
    args: ["coverage", "--lcov", raw],
    cwd: root,
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const genErr = new Response(gen.stderr).text();
  const sink = await Deno.open(lcovFile, { create: true, write: true, truncate: true });
  await gen.stdout.pipeTo(sink.writable);
  const genStatus = await gen.status;
  const genErrText = await genErr;
  if (genStatus.code !== 0) {
    console.error(
      "coverage: `deno coverage --lcov` failed (exit " + genStatus.code + "):\n" + genErrText,
    );
    console.error("coverage: raw data kept at " + raw);
    Deno.exit(genStatus.code);
  }
  const lcov = await Deno.readTextFile(lcovFile);
  if (lcov.trim() === "") {
    console.error(
      "coverage: `deno coverage --lcov` produced NO records for " + raw +
        " - the suite ran but recorded no " +
        "coverage, so there is nothing to report. Do not read an empty report as a clean tree.",
    );
    Deno.exit(1);
  }
  const files = await deadBranches(root, lcov);
  console.log("\n" + summaryLine(files, root));
  const limit = explain ? files.length : 15;
  console.log(detail(files, limit));
  if (!explain) console.log("  ... every file and every line: the report (and `--explain`)");

  const reportDir = join(root, ".loom/coverage");
  await Deno.mkdir(reportDir, { recursive: true });
  const report = join(reportDir, "dead-branches.md");
  await Deno.writeTextFile(report, markdown(files, root, new Date().toISOString()) + "\n");
  console.log("coverage: full report at " + report);
  console.log(
    "coverage: the gate that REFUSES a tombstone is `deno task probes` (tools/probe_gate.ts)",
  );

  if (!keepRaw) await Deno.remove(raw, { recursive: true }).catch(() => {});
  else console.log("coverage: raw coverage data kept at " + raw);
  Deno.exit(status.code);
}
