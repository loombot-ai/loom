/**
 * ONE READER FOR A TRACE, whatever wrote it: `steps` lists it a row per step, `flags` names the calls whose
 * results say something went wrong or was cut, and `step` pages one step whole. The format is read from the
 * file itself — an ATIF trajectory (a JSON object with a `steps` array: Harbor's, or loom's own
 * `loom-trajectory.json`), a loom message trace (`trace.jsonl`, `history-<n>.jsonl`, either one `.gz`), or a
 * loom run folder. Loom's own formats go through `messageSteps`, the conversion loom's trajectory writer uses.
 *
 *     await loadTools("trace", "<this entry's folder>/trace.ts");
 *     await tools.trace.steps(path);
 */
import { buildLoomTrajectory, messageSteps, parseJsonl } from "../../acp/atif.ts";
import { join } from "@std/path";
import { readRunText } from "../../run_gzip.ts";
import { DEFAULT_MAX_INLINE_BYTES } from "../../worker/output.ts";

// deno-lint-ignore no-explicit-any
type J = Record<string, any>;

const FLAGS: [string, RegExp][] = [
  [
    "TRUNC",
    /output truncated|\[truncated|truncated:|head\+tail preview|bytes dropped|read the rest from/i,
  ],
  [
    "ERROR",
    /Traceback \(most recent call last\)|\bError\b:|\berror:|Exception\b|exit code [1-9]|\[exit [1-9]/i,
  ],
  ["REFUSED", /refused|permission denied|NotCapable|not allowed|forbidden|denied/i],
  ["TIMEOUT", /timed? ?out|timeout|killed after|deadline exceeded/i],
  ["NOTICE", /\[loom\]/],
];
const HEAD = 120;
const notATrace = (path: string) =>
  new Error(`${path}: neither an ATIF trajectory, a loom message trace nor a loom run folder`);

/** The root trajectory's steps, each numbered: its own `step_id`, else its position from 1. */
async function load(path: string): Promise<J[]> {
  let steps: J[];
  if ((await Deno.stat(path)).isDirectory) {
    if (!(await Deno.stat(join(path, "root")).catch(() => null))?.isDirectory) {
      throw notATrace(path);
    }
    steps = (await buildLoomTrajectory(path, { version: "" })).steps;
  } else {
    const text = await readRunText(path);
    let doc: J | undefined;
    try {
      doc = JSON.parse(text);
    } catch { /* not one JSON document: a JSON-lines trace */ }
    if (doc && Array.isArray(doc.steps)) steps = doc.steps;
    else {
      const msgs = parseJsonl(text).filter((m) => m.role).map((m): [J, boolean] => [m, false]);
      if (!msgs.length) throw notATrace(path);
      steps = (await messageSteps(msgs)).steps;
    }
  }
  return steps.map((s, k) => ({ ...s, step_id: s.step_id ?? k + 1 }));
}

function text(c: unknown): string {
  if (typeof c === "string") return c;
  if (!Array.isArray(c)) return c == null ? "" : JSON.stringify(c);
  return c.map((p) =>
    p?.type === "text" ? p.text ?? "" : `[${p?.type ?? "part"} ${p?.source?.path ?? ""}]`
  ).join("");
}

const results = (s: J): J[] => s.observation?.results ?? [];
const flagsOf = (t: string) => FLAGS.filter(([, re]) => re.test(t)).map(([n]) => n);
const bytes = (t: string) => new TextEncoder().encode(t).length;
const oneLine = (t: string) => t.replace(/\s+/g, " ").trim().slice(0, HEAD);
const argText = (a: J) =>
  Object.entries(a ?? {}).map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`)
    .join("\n");

/**
 * One row per step: `i` (the number `step` takes), `source` (system / user / agent), `tools` (the names it
 * called), `resultBytes` (its results' text, UTF-8), `head` (its message, else its first call's arguments,
 * else its first result, on one line) and `flags` (the union of its results' flags).
 */
export async function steps(path: string) {
  return (await load(path)).map((s) => {
    const calls: J[] = s.tool_calls ?? [];
    const res = results(s).map((r) => text(r.content));
    return {
      i: s.step_id,
      source: s.source,
      tools: calls.map((c) => c.function_name),
      resultBytes: res.reduce((n, t) => n + bytes(t), 0),
      head: oneLine(text(s.message) || argText(calls[0]?.arguments) || (res[0] ?? "")),
      flags: [...new Set(res.flatMap(flagsOf))],
    };
  });
}

/**
 * Only the results that carry a flag — TRUNC, ERROR, REFUSED, TIMEOUT or NOTICE (a `[loom]` line) — one row
 * per result: `i` (its step), `tool` (the call's name), `flags`, `bytes`, and `line`, the first line that
 * raised a flag.
 */
export async function flags(path: string) {
  const out: J[] = [];
  for (const s of await load(path)) {
    const names = new Map((s.tool_calls ?? []).map((c: J) => [c.tool_call_id, c.function_name]));
    for (const r of results(s)) {
      const t = text(r.content);
      const f = flagsOf(t);
      if (!f.length) continue;
      const line = t.split("\n").find((l) => flagsOf(l).length) ?? t;
      out.push({
        i: s.step_id,
        tool: names.get(r.source_call_id),
        flags: f,
        bytes: bytes(t),
        line: oneLine(line),
      });
    }
  }
  return out;
}

/** The whole of one step as text: its message, reasoning, every call's arguments and every result. */
function render(s: J): string {
  const parts = [`step ${s.step_id} · ${s.source}`];
  if (text(s.message)) parts.push(text(s.message));
  if (s.reasoning_content) parts.push("--- reasoning", s.reasoning_content);
  for (const c of s.tool_calls ?? []) {
    parts.push(`--- call ${c.function_name} ${c.tool_call_id ?? ""}`, argText(c.arguments));
  }
  for (const r of results(s)) parts.push(`--- result ${r.source_call_id ?? ""}`, text(r.content));
  return parts.join("\n");
}

/**
 * Step `i` whole, one page at a time: `text` from `offset` (a character position in the rendered step),
 * `next` the offset of the following page or null at the end, `total` the rendered step's length. A page is
 * at most half the repl's inline cap (`DEFAULT_MAX_INLINE_BYTES`) once the returned object is JSON — half,
 * because a value comes back whole only below the cap less the room its truncation marker keeps — so JSON
 * escaping (a newline is two bytes) and multi-byte text never get a page cut. Concatenating the pages gives
 * the step back exactly.
 */
export async function step(path: string, i: number, opts: { offset?: number } = {}) {
  const s = (await load(path)).find((x) => x.step_id === i);
  if (!s) throw new RangeError(`no step ${i} in ${path}`);
  const all = render(s);
  const total = all.length;
  const offset = opts.offset ?? 0;
  let room = DEFAULT_MAX_INLINE_BYTES / 2 - bytes(JSON.stringify({ text: "", next: total, total }));
  let end = offset;
  for (const ch of all.slice(offset)) {
    room -= bytes(JSON.stringify(ch)) - 2;
    if (room < 0) break;
    end += ch.length;
  }
  return { text: all.slice(offset, end), next: end < total ? end : null, total };
}
