// An experiment is ONE spec file: its tasks, its arms, its models, N, parallelism and what to report.
// A new question is a new spec, never an edit to the harness. See ./README.md for the format.
import { dirname, isAbsolute, resolve, toFileUrl } from "@std/path";
import { MEASURES } from "./measures.ts";

/** A text replacement that must match EXACTLY ONCE, so an arm cannot silently be the other arm. */
export interface Edit {
  file: string;
  find: string;
  replace: string;
}

/** An arm: a loom tree (a git rev, plus an optional patch/edits) and/or a change to its shipped library. */
export interface ArmSpec {
  name: string;
  /** A git rev of the repo the harness lives in; archived to a private tree. Absent = the harness's own checkout. */
  tree?: string;
  /** A unified diff applied to the tree (-p1), resolved against the spec file's folder. Needs `tree`. */
  patch?: string;
  /** Replacements applied to the tree. Needs `tree`. */
  edits?: Edit[];
  /** The shipped library the arm runs with: `from` (default: `<tree>/loom/library`), then a patch/edits. */
  library?: { from?: string; patch?: string; edits?: Edit[] };
  /** The loom command; {tree} is the arm's tree. Default: deno run -A --config {tree}/deno.json {tree}/loom/main.ts */
  command?: string[];
  /** Extra environment for the trial (never credentials — those come from AGENT_AB_AWS_PROFILE). */
  env?: Record<string, string>;
}

/** What a file task's grader demands of one file in the final workdir. */
export interface FileCheck {
  /** The exact bytes. */
  equals?: string;
  /** The lines, compared after ONE trailing newline is dropped (so a missing final newline passes, a blank line does not). */
  sameLines?: string[];
  /** Every regex matches the file's text (case-insensitive, dot matches newline). */
  matches?: string[];
  /** No regex matches. */
  notMatches?: string[];
  /** The file must not exist. */
  absent?: boolean;
  /** The file must still hold its fixture bytes. */
  unchanged?: boolean;
}

export interface TaskSpec {
  id: string;
  kind: "library" | "code" | "file";
  task: string;
  /** library: the entry folder; code: the file path. */
  target?: string;
  /** library: "shipped" (the arm's library) or "global" (the snapshot of ~/.loom/library). */
  root?: "shipped" | "global";
  /** code: line ranges an answer must cite. */
  ranges?: [number, number][];
  /** code: a line of the target whose text in a call's result means the agent REACHED it. */
  anchor?: string;
  /** code: the commit the detached worktree is checked out at (default: the spec's `pin`). */
  pin?: string;
  /** file: the workdir's starting files, path -> text. */
  fixtures?: Record<string, string>;
  grade: { all?: string[]; files?: Record<string, FileCheck> };
  gradeRevised?: { all: string[] };
  [k: string]: unknown;
}

export interface Spec {
  name: string;
  description?: string;
  /** The folder the spec file sits in; relative paths in it resolve here. */
  dir: string;
  pin?: string;
  tasks: TaskSpec[];
  arms: ArmSpec[];
  /** alias -> a Bedrock model id, or a full provider spec ("scripted:/path", "bedrock:..."). */
  models: Record<string, string>;
  n: number;
  parallel: number;
  measures: string[];
  groupBy: ("model" | "arm" | "kind")[];
  /** name -> regex over a call's arguments; reported as the share of trials with a matching call. */
  callCounts: Record<string, string>;
  /** name -> regex over the trial's recorded system prompt (e.g. "the arm's note is in it"). */
  promptMatches: Record<string, string>;
  /** Stop launching trials once the finished ones cost this much. */
  budgetUSD?: number;
  ttlSec: number;
  /** model id -> USD per million tokens, added to (or overriding) the built-in table. */
  prices: Record<string, { input: number; output: number; cacheWrite: number; cacheRead: number }>;
  /** The model alias the closed-book check asks (default: the first). */
  checkModel?: string;
  /** Library roots to hash before/after, besides ~/.loom/library. A per-workdir root is no longer a default,
   * so nothing here is implicit: a caller that wants one names it. */
  realRoots: string[];
}

export const DEFAULT_MEASURES = [
  "pass",
  "hit",
  "callsToTarget",
  "toolCalls",
  "tokensIn",
  "tokensOut",
  "wallS",
  "costPerTrial",
  "cost",
];

const compiles = (re: string) => {
  try {
    new RegExp(re, "is");
    return true;
  } catch {
    return false;
  }
};

/** Validate a spec object and fill its defaults. Throws ONE error listing every problem. */
export function parseSpec(raw: unknown, dir: string, tasksFromFile?: unknown): Spec {
  // deno-lint-ignore no-explicit-any
  const o = (raw ?? {}) as any;
  const bad: string[] = [];
  const tasks: TaskSpec[] = Array.isArray(tasksFromFile) ? tasksFromFile : o.tasks;
  if (typeof o.name !== "string" || !o.name) bad.push("name: required");
  if (!Array.isArray(tasks) || !tasks.length) {
    bad.push("tasks: a non-empty list (or a path to one)");
  }
  if (!Array.isArray(o.arms) || !o.arms.length) bad.push("arms: a non-empty list");
  if (!o.models || typeof o.models !== "object" || !Object.keys(o.models).length) {
    bad.push("models: an object, alias -> model id");
  }
  const ids = new Set<string>();
  for (const t of Array.isArray(tasks) ? tasks : []) {
    const at = "task " + (t?.id ?? "?") + ": ";
    if (typeof t?.id !== "string") bad.push(at + "id required");
    else if (ids.has(t.id)) bad.push(at + "duplicate id");
    else ids.add(t.id);
    t.kind ??= "library";
    if (!["library", "code", "file"].includes(t.kind)) bad.push(at + "kind is library|code|file");
    if (typeof t.task !== "string" || !t.task) bad.push(at + "task text required");
    if (!t.grade || typeof t.grade !== "object") {
      bad.push(at + "grade required");
      continue;
    }
    for (const re of [...(t.grade.all ?? []), ...(t.gradeRevised?.all ?? [])]) {
      if (!compiles(re)) bad.push(at + "bad regex " + JSON.stringify(re));
    }
    if (t.kind === "library") {
      if (!t.target) bad.push(at + "library task needs target (an entry folder)");
      t.root ??= "global";
      if (!["shipped", "global"].includes(t.root!)) bad.push(at + "root is shipped|global");
      if (!t.grade.all?.length) bad.push(at + "library task needs grade.all");
    }
    if (t.kind === "code") {
      if (!t.target || !t.ranges?.length || !t.anchor) {
        bad.push(at + "code task needs target, ranges and anchor");
      }
      if (!t.pin && !o.pin) bad.push(at + "code task needs a pin (the task's or the spec's)");
    }
    if (t.kind === "file") {
      const files = t.grade.files ?? {};
      if (!Object.keys(files).length) bad.push(at + "file task needs grade.files");
      if (!t.fixtures || typeof t.fixtures !== "object") bad.push(at + "file task needs fixtures");
      for (const [p, c] of Object.entries(files) as [string, FileCheck][]) {
        if (isAbsolute(p) || p.split("/").includes("..")) {
          bad.push(at + "file path must be relative: " + p);
        }
        for (const re of [...(c.matches ?? []), ...(c.notMatches ?? [])]) {
          if (!compiles(re)) bad.push(at + p + ": bad regex " + JSON.stringify(re));
        }
        if (c.unchanged && t.fixtures?.[p] === undefined) {
          bad.push(at + p + ": unchanged, but it is not a fixture");
        }
      }
    }
  }
  const names = new Set<string>();
  for (const a of Array.isArray(o.arms) ? o.arms : []) {
    const at = "arm " + (a?.name ?? "?") + ": ";
    if (typeof a?.name !== "string" || !/^[\w.-]+$/.test(a.name)) bad.push(at + "name: [\\w.-]+");
    else if (names.has(a.name)) bad.push(at + "duplicate name");
    else names.add(a.name);
    if ((a.patch || a.edits) && !a.tree) bad.push(at + "patch/edits change a tree: set tree");
    for (const e of [...(a.edits ?? []), ...(a.library?.edits ?? [])]) {
      if (
        typeof e?.file !== "string" || typeof e?.find !== "string" || typeof e?.replace !== "string"
      ) {
        bad.push(at + "an edit is {file, find, replace}");
      }
    }
    if (a.patch) a.patch = resolve(dir, a.patch);
    if (a.library?.patch) a.library.patch = resolve(dir, a.library.patch);
    if (a.library?.from) a.library.from = resolve(dir, a.library.from);
    if (a.command && (!Array.isArray(a.command) || !a.command.length)) {
      bad.push(at + "command: argv list");
    }
  }
  const callCounts = o.callCounts ?? {};
  const promptMatches = o.promptMatches ?? {};
  for (const [k, re] of Object.entries({ ...callCounts, ...promptMatches })) {
    if (!compiles(re as string)) bad.push("measure " + k + ": bad regex");
  }
  const measures: string[] = o.measures ?? DEFAULT_MEASURES;
  for (const m of measures) {
    const [kind, name] = m.split(":");
    const ok = name === undefined
      ? m in MEASURES
      : (kind === "call" && name in callCounts) || (kind === "prompt" && name in promptMatches);
    if (!ok) {
      bad.push(
        "measures: unknown " + JSON.stringify(m) + " (built in: " +
          Object.keys(MEASURES).join(", ") +
          "; or call:<callCounts name>, prompt:<promptMatches name>)",
      );
    }
  }
  const groupBy = o.groupBy ?? ["model", "arm", "kind"];
  for (const g of groupBy) {
    if (!["model", "arm", "kind"].includes(g)) bad.push("groupBy: model|arm|kind");
  }
  if (o.checkModel && !o.models?.[o.checkModel]) bad.push("checkModel: not one of models");
  const n = o.n ?? 1, parallel = o.parallel ?? 4;
  if (!(Number.isInteger(n) && n > 0)) bad.push("n: a positive integer");
  if (!(Number.isInteger(parallel) && parallel > 0)) bad.push("parallel: a positive integer");
  if (bad.length) throw new Error("spec " + (o.name ?? "?") + ":\n  " + bad.join("\n  "));
  return {
    name: o.name,
    description: o.description,
    dir,
    pin: o.pin,
    tasks,
    arms: o.arms,
    models: o.models,
    n,
    parallel,
    measures,
    groupBy,
    callCounts,
    promptMatches,
    budgetUSD: o.budgetUSD,
    ttlSec: o.ttlSec ?? 900,
    prices: o.prices ?? {},
    checkModel: o.checkModel,
    realRoots: (o.realRoots ?? []).map((r: string) => resolve(dir, r)),
  };
}

/** A spec from a .json file or a .ts module whose default export is the spec object. */
export async function loadSpec(path: string): Promise<Spec> {
  const abs = resolve(path);
  const dir = dirname(abs);
  const raw = abs.endsWith(".ts")
    ? (await import(toFileUrl(abs).href)).default
    : JSON.parse(await Deno.readTextFile(abs));
  const tasks = typeof raw?.tasks === "string"
    ? JSON.parse(await Deno.readTextFile(resolve(dir, raw.tasks)))
    : undefined;
  return parseSpec(raw, dir, tasks);
}

/** The provider spec loom is given for a model alias (or a model id used directly). */
export function providerOf(spec: Spec, model: string): string {
  const id = spec.models[model] ?? model;
  return /^[a-z][a-z0-9-]*:/.test(id) ? id : "bedrock:" + id;
}
