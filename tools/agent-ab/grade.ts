// The grade of one trial. ANSWER tasks (library, code) are graded on the final answer text; FILE tasks on
// the final bytes of the workdir's files. Shared by analyze.ts and check.ts, so the closed-book screen and
// the trials are graded by the same code.
//
// LIBRARY task: every regex in `grade.all` (or `gradeRevised.all` where the task has one) matches.
// CODE task: the answer NAMES THE TARGET FILE WITH A LINE inside one of its ranges (`fileLine`), AND every
// regex in `grade.all` matches. A line counts when a number sits within 80 characters after, or 40 before,
// a mention of the file (its basename, e.g. `agent.ts`), so `agent.ts:368`, `agent.ts line 368`,
// `agent.ts (lines 360-370)` and `line 368 of agent.ts` all count; a range "360-370" counts if either end is in.
// FILE task: every check in `grade.files` holds (and `grade.all`, if any, matches the answer). Separately,
// CLOBBERED = some file holds a read()-numbered line (`  12: text`) that no fixture held.
import { join, relative } from "@std/path";
import type { FileCheck, TaskSpec } from "./spec.ts";

export function fileLine(task: TaskSpec, answer: string): boolean {
  const base = task.target!.split("/").pop()!;
  const re = new RegExp(base.replace(/[.*+?^$\{}()|[\]\\]/g, "\\$&"), "g");
  for (const m of answer.matchAll(re)) {
    // The window stops at another file's name, so "agent.ts:1200 and repl.ts:368" does not credit agent.ts.
    const FILE = /[\w-]+\.(?:ts|tsx|js|md|json)\b/g;
    let before = answer.slice(Math.max(0, m.index! - 40), m.index!);
    const lastFile = [...before.matchAll(FILE)].pop();
    if (lastFile) before = before.slice(lastFile.index! + lastFile[0].length);
    let after = answer.slice(m.index! + base.length, m.index! + base.length + 80);
    const nextFile = after.search(FILE);
    if (nextFile >= 0) after = after.slice(0, nextFile);
    for (const n of (before + " " + after).matchAll(/(?<![\w.])(\d{1,5})(?![\w])/g)) {
      const k = Number(n[1]);
      if (task.ranges!.some(([a, b]) => k >= a && k <= b)) return true;
    }
  }
  return false;
}

/**
 * REVISED (post hoc, Phase 3; applied to every arm alike): the file is named ANYWHERE in the answer and a
 * line in range is CITED anywhere (`line 187`, `lines 360-370`, `:187`, `L187`).
 */
export function fileLineLoose(task: TaskSpec, answer: string): boolean {
  const base = task.target!.split("/").pop()!;
  if (!answer.includes(base)) return false;
  const cites = answer.matchAll(/(?:\blines?\s*|:|\bL)(\d{1,5})(?:\s*[-–]\s*(\d{1,5}))?/gi);
  for (const c of cites) {
    for (const x of [c[1], c[2]]) {
      if (x && task.ranges!.some(([a, b]) => Number(x) >= a && Number(x) <= b)) return true;
    }
  }
  return false;
}

const all = (res: string[] | undefined, s: string) =>
  (res ?? []).every((r) => new RegExp(r, "is").test(s));

export interface AnswerGrade {
  named?: boolean;
  namedPre?: boolean;
  content: boolean;
  pass: boolean;
  passPre: boolean;
}

export function gradeAnswer(task: TaskSpec, answer: string): AnswerGrade {
  if (task.kind === "code") {
    const pre = fileLine(task, answer);
    const named = pre || fileLineLoose(task, answer);
    const content = all(task.grade.all, answer);
    return { named, namedPre: pre, content, pass: named && content, passPre: pre && content };
  }
  const pre = all(task.grade.all, answer);
  const pass = task.gradeRevised ? all(task.gradeRevised.all, answer) : pre;
  return { content: pass, pass, passPre: pre };
}

/** One file against its check: undefined when it holds, else why not. */
export function checkFile(
  c: FileCheck,
  text: string | undefined,
  fixture?: string,
): string | undefined {
  if (c.absent) return text === undefined ? undefined : "exists";
  if (text === undefined) return "missing";
  if (c.unchanged && text !== fixture) return "changed";
  if (c.equals !== undefined && text !== c.equals) return "bytes differ";
  if (c.sameLines) {
    const got = (text.endsWith("\n") ? text.slice(0, -1) : text).split("\n");
    if (JSON.stringify(got) !== JSON.stringify(c.sameLines)) return "lines differ";
  }
  for (const re of c.matches ?? []) if (!new RegExp(re, "is").test(text)) return "no match " + re;
  for (const re of c.notMatches ?? []) if (new RegExp(re, "is").test(text)) return "matches " + re;
}

/** Every file under dir, relative paths -> text; the run's own `.loom/` records are not the agent's output. */
export async function readTree(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (d: string) => {
    for await (const e of Deno.readDir(d)) {
      const p = join(d, e.name);
      if (e.isDirectory) {
        if (d === dir && e.name === ".loom") continue;
        await walk(p);
      } else if (e.isFile) {
        out[relative(dir, p)] = await Deno.readTextFile(p).catch(() => "");
      }
    }
  };
  await walk(dir);
  return out;
}

/** A line as read() numbers it: optional padding, digits, a colon, a space. */
export const NUMBERED = /^\s*\d+: /;

export interface FileGrade {
  pass: boolean;
  checks: Record<string, string | null>;
  clobbered: boolean;
  clobberedLines: string[];
}

/** The final workdir against a file task's checks, plus the clobber measure. */
export async function gradeFiles(task: TaskSpec, workdir: string, answer = ""): Promise<FileGrade> {
  const files = await readTree(workdir);
  const checks: Record<string, string | null> = {};
  for (const [p, c] of Object.entries(task.grade.files ?? {})) {
    checks[p] = checkFile(c, files[p], task.fixtures?.[p]) ?? null;
  }
  const seen = new Set(
    Object.values(task.fixtures ?? {}).flatMap((t) => t.split("\n")).filter((l) =>
      NUMBERED.test(l)
    ),
  );
  const clobberedLines = Object.entries(files).flatMap(([p, t]) =>
    t.split("\n").filter((l) => NUMBERED.test(l) && !seen.has(l)).map((l) => p + ": " + l)
  );
  const pass = Object.values(checks).every((v) => v === null) && all(task.grade.all, answer);
  return { pass, checks, clobbered: clobberedLines.length > 0, clobberedLines };
}

/** Lay a file task's fixtures into a workdir. */
export async function writeFixtures(task: TaskSpec, workdir: string) {
  for (const [p, text] of Object.entries(task.fixtures ?? {})) {
    const f = join(workdir, p);
    await Deno.mkdir(join(f, ".."), { recursive: true });
    await Deno.writeTextFile(f, text);
  }
}
