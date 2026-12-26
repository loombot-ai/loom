/**
 * ONE READER FOR A TRACE, whatever wrote it: `steps` lists it a row per step, `flags` names the calls whose
 * results say something went wrong or was cut, and `step` pages one step whole. The format is read from the
 * data itself — an ATIF trajectory (a JSON object with a `steps` array: Harbor's, or loom's own
 * `loom-trajectory.json`), a loom run folder, or any JSON holding `{role, content}` messages: JSON lines
 * (`trace.jsonl`, `history-<n>.jsonl`), an array of messages, or such arrays one level down (`{messages}`, a
 * dataset's list of sessions); any of the files may be `.gz`.
 *
 * SELF-CONTAINED: it imports nothing, because a module `loadTools` loads from a packaged loom gets no import
 * map and finds none of loom's source beside the library. So it reads loom's message lines itself — a
 * message's calls, and each result under the call it answers — rather than through `acp/atif.ts`, which
 * stays the exporter. `INLINE_CAP` is the repl's `DEFAULT_MAX_INLINE_BYTES` (a test holds the two together).
 *
 *     await loadTools("trace", "<this entry's folder>/trace.ts");
 *     await tools.trace.steps(path);
 */
// deno-lint-ignore no-explicit-any
type J = Record<string, any>;

/** The repl's inline output cap, `DEFAULT_MAX_INLINE_BYTES` in loom's `worker/output.ts`. */
const INLINE_CAP = 16 * 1024;

/** A file's text, gunzipped when its bytes are gzip (whatever its name). */
async function readText(path: string): Promise<string> {
  const bytes = await Deno.readFile(path);
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return new TextDecoder().decode(bytes);
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return await new Response(stream).text();
}

/** One object per JSON line; a blank line, a non-object and a torn last line are skipped. */
function jsonLines(text: string): J[] {
  return text.split("\n").flatMap((l) => {
    try {
      const v = JSON.parse(l);
      return v && typeof v === "object" ? [v] : [];
    } catch {
      return [];
    }
  });
}

/**
 * Messages as ATIF-shaped steps: each user or assistant message a step, its `tool_calls` as the step's
 * calls, and each `tool` message's content as a result under the step whose call it answers (a call that
 * threw has its error, `meta.error`, as the result). A message from loom itself (`from: "loom"`) is a
 * `system` step.
 */
function messageSteps(msgs: J[]): J[] {
  const steps: J[] = [];
  const byCall = new Map<string, J>();
  for (const m of msgs) {
    if (m.role === "tool") {
      const res = {
        source_call_id: m.tool_call_id,
        content: (m.content?.length ? m.content : m.meta?.error) ?? "",
      };
      const st = byCall.get(m.tool_call_id);
      if (st) (st.observation ??= { results: [] }).results.push(res);
      else steps.push({ source: "system", message: "", observation: { results: [res] } });
      continue;
    }
    const st: J = {
      source: m.role === "assistant" ? "agent" : m.from === "loom" ? "system" : "user",
      message: m.content ?? "",
    };
    const reasoning = typeof m.reasoning === "string" ? m.reasoning : m.reasoning?.text;
    if (reasoning) st.reasoning_content = reasoning;
    const calls = (m.tool_calls ?? []).map((tc: J) => {
      let args: J;
      try {
        const v = JSON.parse(tc.function?.arguments ?? "{}");
        args = v && typeof v === "object" && !Array.isArray(v) ? v : { _value: v };
      } catch {
        args = { _raw: tc.function?.arguments };
      }
      if (tc.id) byCall.set(tc.id, st);
      return { tool_call_id: tc.id, function_name: tc.function?.name, arguments: args };
    });
    if (calls.length) st.tool_calls = calls;
    steps.push(st);
  }
  return steps;
}

/** A run folder's root agent: what each compaction cut (`history-<n>.jsonl`, in order), then its live
 * `trace.jsonl` — each file plain or `.gz`. */
async function runMessages(dir: string): Promise<J[]> {
  const open = (n: string) =>
    readText(`${dir}/${n}`).catch(() => readText(`${dir}/${n}.gz`)).catch(() => "");
  const hist = [...new Set([...Deno.readDirSync(dir)].map((e) => e.name.replace(/\.gz$/, "")))]
    .filter((n) => /^history-\d+\.jsonl$/.test(n))
    .sort((x, y) => Number(x.replace(/\D/g, "")) - Number(y.replace(/\D/g, "")));
  const out: J[] = [];
  for (const n of [...hist, "trace.jsonl"]) out.push(...jsonLines(await open(n)));
  return out.filter((m) => typeof m.role === "string");
}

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
  new Error(
    `${path}: no {role, content} messages — looked for ATIF \`steps\`, JSON lines, an array of messages, ` +
      "or arrays of them one level down",
  );

/**
 * A conversation: a non-empty array whose every element is a message, an object with a string `role`. EVERY,
 * where JSON lines keep only their lines that have one: loom's own stream interleaves rows that are not
 * messages, while an array of other objects is some other data.
 */
const isMessages = (v: unknown): v is J[] =>
  Array.isArray(v) && v.length > 0 && v.every((m) => typeof m?.role === "string");

/**
 * The conversations a JSON document holds: itself, when it is one; each element, when it is a list of them
 * (sessions, where an empty one keeps its number); and the same one level down, under any key of an object
 * (`{messages: [...]}`, `{haystack_sessions: [[...], ...]}`).
 */
function sessionsIn(doc: unknown): J[][] {
  const here = (v: unknown): J[][] =>
    isMessages(v)
      ? [v]
      : Array.isArray(v) && v.some(isMessages) && v.every((x) => isMessages(x) || x?.length === 0)
      ? v
      : [];
  const top = here(doc);
  if (top.length || !doc || typeof doc !== "object" || Array.isArray(doc)) return top;
  return Object.values(doc).flatMap(here);
}

/**
 * The trace's steps, each numbered: its own `step_id`, else its position from 1. A file holding several
 * conversations gives each one's steps in turn, each step marked with its `session` (from 1).
 */
async function load(path: string): Promise<J[]> {
  let steps: J[] = [];
  if ((await Deno.stat(path)).isDirectory) {
    const trace = `${path}/root/trace`;
    if (!(await Deno.stat(trace).catch(() => null))?.isDirectory) {
      throw new Error(`${path}: a folder, but not a loom run folder (no root/trace/)`);
    }
    steps = messageSteps(await runMessages(trace));
  } else {
    const text = await readText(path);
    let doc: J | undefined;
    try {
      doc = JSON.parse(text);
    } catch { /* not one JSON document: a JSON-lines trace */ }
    if (Array.isArray(doc?.steps)) steps = doc.steps;
    else {
      let sessions = sessionsIn(doc);
      if (!sessions.length) sessions = [jsonLines(text).filter((m) => typeof m.role === "string")];
      if (!sessions.some((x) => x.length)) throw notATrace(path);
      for (const [k, msgs] of sessions.entries()) {
        const got = messageSteps(msgs);
        steps.push(...(sessions.length > 1 ? got.map((st) => ({ ...st, session: k + 1 })) : got));
      }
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
 * One row per step: `i` (the number `step` takes), `session` (only in a file of several conversations),
 * `source` (system / user / agent), `tools` (the names it called), `resultBytes` (its results' text, UTF-8), `head` (its message, else its first call's arguments,
 * else its first result, on one line) and `flags` (the union of its results' flags).
 */
export async function steps(path: string) {
  return (await load(path)).map((s) => {
    const calls: J[] = s.tool_calls ?? [];
    const res = results(s).map((r) => text(r.content));
    return {
      i: s.step_id,
      ...(s.session ? { session: s.session as number } : {}),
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
  let room = INLINE_CAP / 2 - bytes(JSON.stringify({ text: "", next: total, total }));
  let end = offset;
  for (const ch of all.slice(offset)) {
    room -= bytes(JSON.stringify(ch)) - 2;
    if (room < 0) break;
    end += ch.length;
  }
  return { text: all.slice(offset, end), next: end < total ? end : null, total };
}
