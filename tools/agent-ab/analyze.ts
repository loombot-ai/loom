// Per-trial measures from the trial's OWN trace and records, the grade, and the cost from token counts; then
// the markdown summary. Phase 1-3 definitions (tracking:search-verb-measurement, "Measures"):
// - library HIT: any tool call whose arguments name the target's FOLDER (word-bounded).
// - code HIT: the answer names the target file with a line in range (grade.ts); REACHED: the first call whose
//   arguments or result name the target file AND whose result shows the anchor line's text.
// - calls to target: tool calls up to and including the first that reached it.
// - OTHER entries: distinct entry folders (arm's system root + global snapshot) named by any call, target excluded.
// - file tasks: pass = the file checks (grade.ts); clobbered = a read()-numbered line no fixture held.
// deno-lint-ignore-file no-explicit-any
import { join } from "@std/path";
import { readRunText } from "../../loom/run_gzip.ts";
import { ENTRY_FILES } from "../../loom/entry_files.ts";
import { gradeAnswer, gradeFiles } from "./grade.ts";
import { cell, measureOf } from "./measures.ts";
import { type Spec, TASK_KINDS } from "./spec.ts";

/** USD per million tokens (tracking:search-verb-measurement says where each comes from). */
export const PRICES: Record<
  string,
  { input: number; output: number; cacheWrite: number; cacheRead: number }
> = {
  // Anthropic list price for Haiku 4.5.
  "us.anthropic.claude-haiku-4-5-20251001-v1:0": {
    input: 1.0,
    output: 5.0,
    cacheWrite: 1.25,
    cacheRead: 0.1,
  },
  // Solved from real bills (tracking:loom-records-no-cost); $6.25 is used for BOTH
  // input and cache write, the dearer reading.
  "us.anthropic.claude-opus-5-5": { input: 6.25, output: 25.0, cacheWrite: 6.25, cacheRead: 0.5 },
};

export function priceOf(spec: Pick<Spec, "prices">, model: string) {
  const id = model.replace(/^bedrock:/, "");
  const p = spec.prices[id] ?? PRICES[id];
  if (!p) {
    if (/^scripted:/.test(model)) return { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 };
    throw new Error("no price for " + model + " — add it to the spec's prices");
  }
  return p;
}

export function costOf(spec: Pick<Spec, "prices">, meta: any): number {
  const u = meta.totals ?? {};
  const p = priceOf(spec, meta.provider ?? "");
  return ((u.input ?? 0) * p.input + (u.output ?? 0) * p.output +
    (u.cacheWrite ?? 0) * p.cacheWrite +
    (u.cacheRead ?? 0) * p.cacheRead) / 1e6;
}

async function entries(dir: string): Promise<string[]> {
  const names: string[] = [];
  try {
    for await (const e of Deno.readDir(dir)) {
      if (!e.isDirectory) continue;
      for (const f of ENTRY_FILES) {
        if (await Deno.stat(join(dir, e.name, f)).then(() => true, () => false)) {
          names.push(e.name);
          break;
        }
      }
    }
  } catch { /* no such root */ }
  return names;
}

/** The run folder: a code trial's records were copied to work-loom/ before its checkout was removed. */
export async function findRun(dir: string): Promise<string | undefined> {
  for (
    const sessions of [join(dir, "work-loom", "sessions"), join(dir, "work", ".loom", "sessions")]
  ) {
    try {
      for await (const s of Deno.readDir(sessions)) {
        for await (const r of Deno.readDir(join(sessions, s.name))) {
          if (r.isDirectory && r.name.startsWith("run-")) return join(sessions, s.name, r.name);
        }
      }
    } catch { /* not this layout */ }
  }
}

const named = (text: string, name: string) =>
  new RegExp("(^|[^a-z0-9-])" + name.replace(/[-]/g, "\\-") + "($|[^a-z0-9-])", "i").test(text);

const textOf = (content: any): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
    ? content.map((b) => (typeof b === "string" ? b : b?.text ?? "")).join("\n")
    : JSON.stringify(content ?? "");

export type Call = { name: string; args: string; id?: string; result: string };

/** The tool calls of a trace, each with its result. */
export function callsOf(trace: any[]): Call[] {
  const calls: Call[] = [];
  for (const m of trace) {
    for (const tc of m.tool_calls ?? []) {
      calls.push({
        name: tc.function?.name,
        args: tc.function?.arguments ?? "",
        id: tc.id,
        result: "",
      });
    }
    if (m.role === "tool") {
      const c = calls.find((x) => x.id !== undefined && x.id === m.tool_call_id) ??
        calls.find((x) => x.result === "");
      if (c) c.result = textOf(m.content);
    }
  }
  return calls;
}

async function systemPrompts(run: string): Promise<string> {
  let s = "";
  try {
    for await (const e of Deno.readDir(join(run, "prompt"))) {
      if (e.name.startsWith("system-")) s += await Deno.readTextFile(join(run, "prompt", e.name));
    }
  } catch { /* none recorded */ }
  return s;
}

export async function analyzeTrial(spec: Spec, out: string, dir: string) {
  const res = JSON.parse(await Deno.readTextFile(join(dir, "result.json")));
  const task = spec.tasks.find((t) => t.id === res.task);
  if (!task) return { ...res, error: "task not in spec" };
  const run = await findRun(dir);
  if (!run) return { ...res, error: "no run folder" };
  const meta = JSON.parse(await Deno.readTextFile(join(run, "meta.json")));
  const trace = (await readRunText(join(run, "root", "trace", "trace.jsonl"))).split("\n")
    .filter(Boolean).map((l) => JSON.parse(l));
  const calls = callsOf(trace);
  const answer: string = meta.final_text ?? "";
  let first = -1, others: string[] = [], bodySeen: boolean | undefined;
  let hit: boolean | undefined, hitPre: boolean | undefined, pass: boolean, passPre: boolean;
  let clobbered: boolean | undefined, fileChecks: Record<string, string | null> | undefined;
  let clobberedLines: string[] | undefined;
  if (task.kind === "file") {
    const g = await gradeFiles(task, join(dir, "work"), answer);
    pass = passPre = g.pass;
    clobbered = g.clobbered;
    clobberedLines = g.clobberedLines;
    fileChecks = g.checks;
  } else if (task.kind === "code") {
    const base = task.target!.split("/").pop()!;
    const esc = JSON.stringify(task.anchor).slice(1, -1);
    first = calls.findIndex((c) =>
      (c.args.includes(base) || c.result.includes(base)) &&
      (c.result.includes(task.anchor!) || c.result.includes(esc))
    );
    bodySeen = first >= 0;
    const g = gradeAnswer(task, answer);
    [hit, hitPre, pass, passPre] = [g.named, g.namedPre, g.pass, g.passPre];
  } else {
    const snap = join(out, "snapshot", ".loom", "library");
    const system = join(out, "arms", res.arm, "library");
    const all = [...new Set([...await entries(system), ...await entries(snap)])];
    first = calls.findIndex((c) => named(c.args, task.target!));
    others = all.filter((n) => n !== task.target && calls.some((c) => named(c.args, n)));
    const targetDir = join(task.root === "system" ? system : snap, task.target!);
    let h1 = "";
    for (const f of ENTRY_FILES) {
      const txt = await Deno.readTextFile(join(targetDir, f)).catch(() => "");
      h1 ||= txt.split("\n").find((l) => l.startsWith("# ")) ?? "";
    }
    bodySeen = h1 !== "" && calls.some((c) => c.result.includes(h1));
    const g = gradeAnswer(task, answer);
    hit = hitPre = first >= 0;
    [pass, passPre] = [g.pass, g.passPre];
  }
  const searchCalls = calls.filter((c) => /\bsearch\(/.test(c.args));
  const prompt = await systemPrompts(run);
  const u = meta.totals ?? {};
  return {
    task: res.task,
    kind: task.kind,
    model: res.model,
    arm: res.arm,
    n: res.n,
    exit: res.code,
    hit,
    hitPre,
    pass,
    passPre,
    reached: task.kind === "file" ? undefined : first >= 0,
    callsToTarget: first >= 0 ? first + 1 : null,
    toolCalls: calls.length,
    otherEntries: task.kind === "library" ? others.length : undefined,
    otherNames: others,
    searchCalls: searchCalls.length,
    searchErrors:
      searchCalls.filter((c) =>
        /search: |is not defined|TypeError|Error:/.test(c.result.slice(0, 400))
      ).length,
    grepCalls: calls.filter((c) => /\b(grep|rg|egrep|find)\b/.test(c.args)).length,
    targetBodySeen: bodySeen,
    clobbered,
    clobberedLines,
    fileChecks,
    calls: Object.fromEntries(
      Object.entries(spec.callCounts).map((
        [k, re],
      ) => [k, calls.some((c) => new RegExp(re).test(c.args))]),
    ),
    prompt: Object.fromEntries(
      Object.entries(spec.promptMatches).map(([k, re]) => [k, new RegExp(re).test(prompt)]),
    ),
    tokens: {
      input: u.input ?? 0,
      output: u.output ?? 0,
      cacheWrite: u.cacheWrite ?? 0,
      cacheRead: u.cacheRead ?? 0,
    },
    costUSD: Number(costOf(spec, meta).toFixed(4)),
    ms: res.ms,
  };
}

/** Every trial under out/trials, sorted; a trial that cannot be analysed is a row with `error`. */
export async function analyzeAll(spec: Spec, out: string) {
  const rows: any[] = [];
  for await (const e of Deno.readDir(join(out, "trials"))) {
    const dir = join(out, "trials", e.name);
    try {
      rows.push(await analyzeTrial(spec, out, dir));
    } catch (err) {
      rows.push({ dir, error: String(err) });
    }
  }
  const key = (r: any) => JSON.stringify([r.task, r.model, r.arm, r.n]);
  return rows.sort((a, b) => key(a).localeCompare(key(b)));
}

const uniq = (xs: any[]) => [...new Set(xs)];

/** Markdown: the measures by the spec's groupBy, a per-task pass table, errors, and the total. */
export function summarize(spec: Spec, all: any[]): string {
  const rows = all.filter((r) => !r.error);
  const ms = spec.measures.map(measureOf);
  const dims = spec.groupBy;
  const out: string[] = ["# " + spec.name, ""];
  if (spec.description) out.push(spec.description, "");
  out.push("## By " + dims.join(" x "), "");
  out.push("| " + [...dims, "n", ...ms.map((m) => m.label)].join(" | ") + " |");
  out.push("|" + " --- |".repeat(dims.length + 1 + ms.length));
  // THE KINDS COME FROM THE SPEC MODULE, which is also what validates them: a kind added there and
  // forgotten here is a kind whose rows get no line in the report at all, silently.
  const order: Record<string, readonly string[]> = {
    model: uniq([...Object.keys(spec.models), ...rows.map((r) => r.model)]),
    arm: uniq([...spec.arms.map((a) => a.name), ...rows.map((r) => r.arm)]),
    kind: TASK_KINDS,
  };
  const combos = dims.reduce<string[][]>(
    (acc, d) => acc.flatMap((c) => order[d].map((v) => [...c, v])),
    [[]],
  );
  for (const c of combos) {
    const rs = rows.filter((r) => dims.every((d, i) => r[d] === c[i]));
    if (rs.length) {
      out.push("| " + [...c, rs.length, ...ms.map((m) => cell(m, rs))].join(" | ") + " |");
    }
  }
  const cols = order.model.flatMap((m) => order.arm.map((a) => [m, a]))
    .filter(([m, a]) => rows.some((r) => r.model === m && r.arm === a));
  out.push("", "## Per task: pass/n · mean tool calls", "");
  out.push("| task | kind | " + cols.map(([m, a]) => m + " " + a).join(" | ") + " |");
  out.push("|" + " --- |".repeat(cols.length + 2));
  for (const t of uniq(rows.map((r) => r.task))) {
    const cs = cols.map(([m, a]) => {
      const rs = rows.filter((r) => r.task === t && r.model === m && r.arm === a);
      if (!rs.length) return "-";
      return rs.filter((r) => r.pass).length + "/" + rs.length + " · " +
        cell(measureOf("toolCalls"), rs);
    });
    out.push(
      "| " + t + " | " + rows.find((r) => r.task === t).kind + " | " + cs.join(" | ") + " |",
    );
  }
  const errs = all.filter((r) => r.error);
  if (errs.length) {
    out.push("", "## Not analysed", "");
    for (const e of errs) out.push("- " + (e.task ?? e.dir) + ": " + e.error);
  }
  out.push(
    "",
    "Total: " + rows.length + " trials, $" + rows.reduce((s, r) => s + r.costUSD, 0).toFixed(2) +
      ".",
  );
  return out.join("\n");
}
