// loom's run folder -> an ATIF trajectory (Harbor's Agent Trajectory Interchange Format, v1.7), written by
// loom itself so a client that only speaks ACP still gets the FULL tree: every agent's steps, every tool
// call with its result, per-call token usage, and sub-agents as `subagent_trajectories`.
//
// A PORT of the converter a Harbor-side adapter ran (its `atif.py`), reduced to what loom itself can see: it reads `<run>/root/trace/*.jsonl`,
// `usage.jsonl`, `meta.json` and `<run>/prompt/`, and recurses into `agents/<name>/` and `compact/<n>/`.
// NOT ported (they need what loom does not record): the static recovery of verb calls inside a code block
// (`js_actions.py`) and the MCP tap. Sub-agents are linked to the step whose code named them in
// `startWorker.agent("<name>"...)`, else to the step that read their report.
import { basename, join } from "@std/path";
// `layout.ts`'s names; its `traceDirOf` is not used because it CREATES the folder, and this only reads.
import { AGENT_META, PROMPT_DIR, TRACE_FILE, USAGE_FILE } from "../layout.ts";
import { readRunText, storedFormOf } from "../run_gzip.ts";
import { isHarness } from "../provenance.ts";

export const SCHEMA_VERSION = "ATIF-v1.7";
/** The MCP calls repl code made, one JSON line each, written by `loom acp` (`backend.ts`) in the run folder. */
export const MCP_CALLS_FILE = "acp-mcp-calls.jsonl";
const IMAGE_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

// deno-lint-ignore no-explicit-any
type J = Record<string, any>;

function iso(ms: unknown): string | undefined {
  const n = Number(ms);
  return Number.isFinite(n) && n > 0 ? new Date(n).toISOString() : undefined;
}

async function jsonl(path: string): Promise<J[]> {
  let text: string;
  try {
    // EITHER FORM (`../run_gzip.ts`): a finished agent's trace and usage are kept as `<name>.gz`.
    text = await readRunText(path);
  } catch {
    return [];
  }
  return parseJsonl(text);
}

/** One object per JSON line; a blank line, a non-object and a torn last line are skipped. */
export function parseJsonl(text: string): J[] {
  const out: J[] = [];
  for (const ln of text.split("\n")) {
    if (!ln.trim()) continue;
    try {
      const v = JSON.parse(ln);
      if (v && typeof v === "object") out.push(v);
    } catch { /* a torn last line of a live trace */ }
  }
  return out;
}

async function json(path: string): Promise<J> {
  try {
    return JSON.parse(await Deno.readTextFile(path));
  } catch {
    return {};
  }
}

async function isDir(p: string): Promise<boolean> {
  try {
    return (await Deno.stat(p)).isDirectory;
  } catch {
    return false;
  }
}

async function exists(p: string): Promise<boolean> {
  return (await storedFormOf(p)) !== null;
}

function modelOf(provider: unknown): string | undefined {
  if (typeof provider !== "string" || !provider) return undefined;
  let s = provider.split("@")[0];
  if (s.includes(":")) s = s.slice(s.indexOf(":") + 1);
  return s || undefined;
}

class Images {
  count = 0;
  constructor(readonly outDir: string | undefined, readonly rel = "images") {}
  async save(mediaType: string, b64: string): Promise<string | undefined> {
    if (!this.outDir) return undefined;
    let raw: Uint8Array<ArrayBuffer>;
    try {
      raw = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    } catch {
      return undefined;
    }
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", raw));
    const hex = [...digest].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 20);
    const name = `${hex}.${IMAGE_EXT[mediaType] ?? "bin"}`;
    const dir = join(this.outDir, this.rel);
    await Deno.mkdir(dir, { recursive: true });
    const p = join(dir, name);
    if (!(await exists(p))) await Deno.writeFile(p, raw);
    this.count++;
    return `${this.rel}/${name}`;
  }
}

async function content(c: unknown, images: Images): Promise<string | J[]> {
  if (c === null || c === undefined) return "";
  if (typeof c === "string") return c;
  if (!Array.isArray(c)) return JSON.stringify(c);
  const parts: J[] = [];
  for (const p of c) {
    if (!p || typeof p !== "object") {
      parts.push({ type: "text", text: String(p) });
      continue;
    }
    if (p.type === "text") parts.push({ type: "text", text: p.text ?? "" });
    else if (p.type === "image") {
      const mt = p.media_type ?? p.source?.media_type ?? "image/png";
      const data = p.data ?? p.source?.data;
      const path = data ? await images.save(mt, data) : undefined;
      parts.push(
        path
          ? { type: "image", source: { media_type: mt, path } }
          : { type: "text", text: `[image ${mt}: not exported]` },
      );
    } else {
      const keep = Object.fromEntries(
        Object.entries(p).filter(([k, v]) =>
          k !== "data" && k !== "source" && ["string", "number"].includes(typeof v)
        ),
      );
      parts.push({ type: "text", text: "[loom content part] " + JSON.stringify(keep) });
    }
  }
  return parts.every((x) => x.type === "text") ? parts.map((x) => x.text).join("") : parts;
}

/** Per-call usage rows, matched to assistant messages by time, each used once. */
class UsagePool {
  rows: [number, J, boolean][] = [];
  errors = 0;
  constructor(rows: J[]) {
    for (const r of rows) {
      if ((r.status ?? "ok") !== "ok") {
        this.errors++;
        continue;
      }
      if (r.at) this.rows.push([Number(r.at), r, false]);
    }
    this.rows.sort((a, b) => a[0] - b[0]);
  }
  take(at: number, tolMs: number): J | undefined {
    let best: [number, J, boolean] | undefined;
    let bd = tolMs + 1;
    for (const r of this.rows) {
      if (r[2]) continue;
      const d = Math.abs(r[0] - at);
      if (d < bd) {
        best = r;
        bd = d;
      } else if (r[0] > at + tolMs) break;
    }
    if (!best) return undefined;
    best[2] = true;
    return best[1];
  }
  unused(): number {
    return this.rows.filter((r) => !r[2]).length;
  }
}

function metrics(u: J): J {
  const i = Number(u.input ?? 0), cr = Number(u.cacheRead ?? 0), cw = Number(u.cacheWrite ?? 0);
  return {
    prompt_tokens: i + cr + cw,
    completion_tokens: Number(u.output ?? 0),
    cached_tokens: cr,
    // `cache_write_1h_tokens` is the 1-hour part of `cache_write_tokens`; the rest is 5-minute.
    extra: {
      uncached_input_tokens: i,
      cache_write_tokens: cw,
      cache_write_1h_tokens: Number(u.cacheWrite1h ?? 0),
      usage_source: "loom_usage",
    },
  };
}

/**
 * A loom message trace -> ATIF steps: each message as `[message, archived]`, in order (archived = what a
 * compaction cut). Appended to `steps` (a run's system prompt may already be there), and returned with
 * where each call and marker landed, which is what links sub-agents, compactors and MCP calls to a step.
 * The ONE conversion: a run folder's trajectory and `reading-a-trace`'s reader of a single trace file both
 * come through here.
 */
export async function messageSteps(
  msgs: [J, boolean][],
  opts: { steps?: J[]; model?: string; images?: Images; pool?: UsagePool } = {},
) {
  const { steps = [], model, images = new Images(undefined), pool } = opts;
  const callStep = new Map<string, number>();
  const compactionSteps: number[] = [];
  const reportSteps = new Map<string, number>();
  const startedBy = new Map<string, { step: number; call: string }>();
  let llm = 0, unmatched = 0;
  for (const [m, archived] of msgs) {
    const ts = iso(m.at);
    const lx: J = { from: m.from };
    if (archived) lx.compacted_away = true;
    if (m.role === "user") {
      const st: J = {
        source: isHarness(m) ? "system" : "user",
        message: await content(m.content, images),
      };
      if (m.about) {
        lx.about = m.about;
        if (m.about.kind === "compaction") compactionSteps.push(steps.length);
        else if (m.about.kind === "agent" && m.about.name && !reportSteps.has(m.about.name)) {
          reportSteps.set(m.about.name, steps.length);
        }
      }
      if (ts) st.timestamp = ts;
      st.extra = { loom: lx };
      steps.push(st);
    } else if (m.role === "assistant") {
      const st: J = {
        source: "agent",
        message: await content(m.content, images),
        model_name: model,
      };
      if (ts) st.timestamp = ts;
      const rs = m.reasoning;
      const rtext = typeof rs === "string" ? rs : rs?.text;
      if (rtext) st.reasoning_content = rtext;
      else if (rs?.signature) lx.reasoning_redacted = true;
      const calls: J[] = [];
      for (const tc of m.tool_calls ?? []) {
        const fn = tc.function ?? {};
        const name = fn.name ?? "unknown";
        let args: J;
        try {
          const v = JSON.parse(fn.arguments ?? "{}");
          args = v && typeof v === "object" && !Array.isArray(v) ? v : { _value: v };
        } catch {
          args = { _raw: fn.arguments };
        }
        const cid = tc.id ?? `call-${steps.length}-${calls.length}`;
        calls.push({ tool_call_id: cid, function_name: name, arguments: args });
        callStep.set(cid, steps.length);
        if (name === "repl_run" && typeof args.code === "string") {
          for (const mm of args.code.matchAll(/startWorker\.agent\(\s*["'`]([^"'`]+)["'`]/g)) {
            if (!startedBy.has(mm[1])) startedBy.set(mm[1], { step: steps.length, call: cid });
          }
        }
      }
      if (calls.length) st.tool_calls = calls;
      // A message the HARNESS wrote (`isHarness`: the opening, or any other) made no model call: it is matched to
      // no usage row. `about` says which.
      if (m.about) lx.about = m.about;
      if (!archived && m.at && !isHarness(m)) {
        const u = pool?.take(Number(m.at), 5_000);
        if (u) {
          st.metrics = metrics(u);
          st.llm_call_count = 1;
          llm++;
        } else unmatched++;
      }
      st.extra = { loom: lx };
      steps.push(st);
    } else if (m.role === "tool") {
      const cid = m.tool_call_id;
      // A call that THREW has no value: its error (`meta.error`) is the observation, as `project` shows it.
      const got = await content(m.content, images);
      const res: J = {
        source_call_id: cid,
        content: got.length || !m.meta?.error ? got : String(m.meta.error),
      };
      const rx: J = {};
      if (m.meta) rx.loom_meta = m.meta;
      if (ts) rx.at = ts;
      if (Object.keys(rx).length) res.extra = rx;
      const i = cid ? callStep.get(cid) : undefined;
      if (i === undefined) {
        delete res.source_call_id;
        steps.push({
          source: "system",
          message: "",
          observation: { results: [res] },
          extra: { loom: { ...lx, orphan_tool_result: cid } },
        });
        continue;
      }
      (steps[i].observation ??= { results: [] }).results.push(res);
    }
  }
  return { steps, callStep, compactionSteps, reportSteps, startedBy, llm, unmatched };
}

interface Ctx {
  runDir: string;
  sessionId: string;
  version: string;
  model?: string;
  provider?: string;
  images: Images;
  unlinked: string[];
  /** MCP calls from repl code (`MCP_CALLS_FILE`), by agent id. */
  mcp: Map<string, J[]>;
  mcpLinked: number;
}

async function buildNode(
  ctx: Ctx,
  dir: string,
  path: string,
  kind: "agent" | "compactor",
): Promise<J> {
  const meta = await json(join(dir, AGENT_META));
  const provider = meta.provider ?? ctx.provider;
  const model = modelOf(provider) ?? ctx.model;
  const usageRows = await jsonl(join(join(dir, "trace"), USAGE_FILE));
  const pool = usageRows.length ? new UsagePool(usageRows) : undefined;
  const steps: J[] = [];

  const promptId = meta.prompt;
  if (promptId) {
    const sp = join(ctx.runDir, PROMPT_DIR, `system-${promptId}.md`);
    try {
      steps.push({
        source: "system",
        message: await Deno.readTextFile(sp),
        extra: { loom: { kind: "system_prompt", prompt: promptId } },
      });
    } catch { /* no prompt file */ }
  }

  // Archived history first (what compaction N replaced), then the live trace.
  const tdir = join(dir, "trace");
  const hist: string[] = [];
  try {
    for await (const e of Deno.readDir(tdir)) {
      // A compressed archive is listed under its plain name; `jsonl` opens either form.
      const m = /^(history-\d+\.jsonl)(\.gz)?$/.exec(e.name);
      if (m && !hist.includes(m[1])) hist.push(m[1]);
    }
  } catch { /* no trace dir */ }
  hist.sort((a, b) => Number(a.replace(/\D/g, "")) - Number(b.replace(/\D/g, "")));
  const msgs: [J, boolean][] = [];
  for (const h of hist) {
    for (const m of await jsonl(join(tdir, h))) if (m.role) msgs.push([m, true]);
  }
  for (const m of await jsonl(join(tdir, TRACE_FILE))) if (m.role) msgs.push([m, false]);

  const { callStep, compactionSteps, reportSteps, startedBy, llm, unmatched } = await messageSteps(
    msgs,
    { steps, model, images: ctx.images, pool },
  );

  // Sub-agents and compactors, each its own trajectory, referenced from the step that started (or read) it.
  const subs: J[] = [];
  // Each kind of child run and the run-folder directory its runs live in (`agents/<name>/`, `compact/<n>/`).
  const children = [{ kind: "agent", dir: "agents" }, {
    kind: "compactor",
    dir: "compact",
  }] as const;
  for (const { kind: childKind, dir: sub } of children) {
    const base = join(dir, sub);
    if (!(await isDir(base))) continue;
    const names: string[] = [];
    for await (const e of Deno.readDir(base)) if (e.isDirectory) names.push(e.name);
    names.sort();
    for (const name of names) {
      const cdir = join(base, name);
      if (!(await exists(join(join(cdir, "trace"), TRACE_FILE)))) continue;
      const cpath = `${path}/${sub}/${name}`;
      const ct = await buildNode(ctx, cdir, cpath, childKind);
      subs.push(ct, ...(ct._flat_subs ?? []));
      delete ct._flat_subs;
      const ref = { trajectory_id: `${ctx.sessionId}/${cpath}`, session_id: ctx.sessionId };
      let target: number | undefined;
      let src: string | undefined;
      if (childKind === "agent") {
        const s = startedBy.get(name);
        if (s) {
          target = s.step;
          src = s.call;
        } else target = reportSteps.get(name);
      } else {
        const n = Number(name);
        target = n > 0 && n <= compactionSteps.length ? compactionSteps[n - 1] : undefined;
      }
      if (target === undefined) {
        ctx.unlinked.push(ref.trajectory_id);
        continue;
      }
      const res: J = {
        subagent_trajectory_ref: [ref],
        extra: { loom_node: cpath, kind: childKind },
      };
      if (src) res.source_call_id = src;
      (steps[target].observation ??= { results: [] }).results.push(res);
    }
  }

  // MCP calls the agent's repl code made: each under the step whose call it was made inside, flagged as an
  // inner action (`extra.loom_parent_call_id`), so a consumer counting MODEL tool calls can skip them.
  const unlinkedMcp: J[] = [];
  // By worker id from meta.json, which loom writes at CLOSE; a live trajectory matches the row's folder,
  // since a name is unique only per parent (two agents may each have a `scraper`).
  const mine = meta.worker
    ? ctx.mcp.get(String(meta.worker)) ?? []
    : [...ctx.mcp.values()].flat().filter((r) => r.dir === path);
  for (const row of mine) {
    const i = row.parentToolCallId ? callStep.get(row.parentToolCallId) : undefined;
    if (i === undefined) {
      unlinkedMcp.push(row);
      continue;
    }
    (steps[i].tool_calls ??= []).push({
      tool_call_id: row.id,
      function_name: `workers.${row.server}.${row.tool}`,
      arguments: row.arguments ?? {},
      extra: {
        loom_parent_call_id: row.parentToolCallId,
        derived: "bridge",
        ms: row.ms,
        started_at: iso(row.at),
      },
    });
    (steps[i].observation ??= { results: [] }).results.push({
      source_call_id: row.id,
      content: row.ok ? (row.text ?? "") : `error: ${row.error ?? ""}`,
    });
    ctx.mcpLinked++;
  }

  steps.forEach((s, i) => (s.step_id = i + 1));
  if (!steps.length) steps.push({ step_id: 1, source: "system", message: "(empty loom trace)" });
  const tot = { total_prompt_tokens: 0, total_completion_tokens: 0, total_cached_tokens: 0 };
  for (const s of steps) {
    if (!s.metrics) continue;
    tot.total_prompt_tokens += s.metrics.prompt_tokens;
    tot.total_completion_tokens += s.metrics.completion_tokens;
    tot.total_cached_tokens += s.metrics.cached_tokens;
  }
  const traj: J = {
    schema_version: SCHEMA_VERSION,
    session_id: ctx.sessionId,
    trajectory_id: `${ctx.sessionId}/${path}`,
    agent: {
      name: kind === "compactor" ? "loom-compactor" : "loom",
      version: ctx.version,
      model_name: model,
      extra: {
        provider,
        loom_node: path,
        kind,
        worker: meta.worker,
        name: meta.name,
        max_context: meta.maxContext,
      },
    },
    steps,
    final_metrics: {
      ...tot,
      total_steps: steps.length,
      extra: {
        llm_calls_matched: llm,
        agent_turns_without_usage: unmatched,
        loom_usage_errors: pool?.errors ?? null,
        loom_usage_unmatched: pool?.unused() ?? null,
        ...(unlinkedMcp.length ? { unlinked_mcp_calls: unlinkedMcp } : {}),
      },
    },
  };
  if (meta.tools) {
    const td = await json(join(ctx.runDir, PROMPT_DIR, `tools-${meta.tools}.json`));
    if (Array.isArray(td)) traj.agent.tool_definitions = td;
  }
  traj._flat_subs = subs;
  return traj;
}

/** Build the trajectory for one loom run folder. `out`, when given, is where it is written (with
 * `images/` beside it); returns the path written, or the trajectory itself when there is no `out`. */
export async function buildLoomTrajectory(
  runDir: string,
  opts: { sessionId?: string; version: string; model?: string; outDir?: string },
): Promise<J> {
  const rj = await json(join(runDir, "run.json"));
  const ctx: Ctx = {
    runDir,
    sessionId: opts.sessionId || basename(join(runDir, "..")),
    version: opts.version,
    model: opts.model,
    provider: rj.provider,
    images: new Images(opts.outDir),
    unlinked: [],
    mcp: new Map(),
    mcpLinked: 0,
  };
  for (const row of await jsonl(join(runDir, MCP_CALLS_FILE))) {
    const k = String(row.agentId ?? "");
    ctx.mcp.set(k, [...(ctx.mcp.get(k) ?? []), row]);
  }
  const root = await buildNode(ctx, join(runDir, "root"), "root", "agent");
  const subs = root._flat_subs ?? [];
  delete root._flat_subs;
  if (subs.length) {
    root.subagent_trajectories = subs;
    // The tree's tokens, not only the root's: final_metrics.extra keeps the root's own.
    const all = [root, ...subs];
    root.final_metrics.extra.root_only = {
      total_prompt_tokens: root.final_metrics.total_prompt_tokens,
      total_completion_tokens: root.final_metrics.total_completion_tokens,
      total_cached_tokens: root.final_metrics.total_cached_tokens,
    };
    root.final_metrics.total_prompt_tokens = all.reduce(
      (a, t) => a + t.final_metrics.total_prompt_tokens,
      0,
    );
    root.final_metrics.total_completion_tokens = all.reduce(
      (a, t) => a + t.final_metrics.total_completion_tokens,
      0,
    );
    root.final_metrics.total_cached_tokens = all.reduce(
      (a, t) => a + t.final_metrics.total_cached_tokens,
      0,
    );
  }
  root.extra = {
    loom_run: basename(runDir),
    // How the conversation was entered (`openConversation`, recorded in run.json): fresh, resumed or trimmed.
    ...(rj.entry
      ? { loom_entry: { state: rj.entry.state, trimmed_calls: rj.entry.trimmedCalls } }
      : {}),
    ...(ctx.mcpLinked ? { mcp_calls_from_repl: ctx.mcpLinked } : {}),
    ...(ctx.unlinked.length ? { unlinked_subagents: ctx.unlinked } : {}),
  };
  root.notes =
    "Written by loom (`loom acp`) from its own run folder. Tool calls are the model's repl_run / " +
    "repl_sh calls with their results, plus the MCP calls their code made (extra.loom_parent_call_id names " +
    "the enclosing call; derived=bridge: real calls with arguments and results). Other verb calls inside a " +
    "code block are not recorded. Sub-agents are subagent_trajectories; final_metrics totals are the tree.";
  return root;
}

export async function writeLoomTrajectory(
  runDir: string,
  opts: { sessionId: string; version: string; model?: string; out?: string },
): Promise<string | undefined> {
  if (!opts.out) return undefined;
  const outDir = join(opts.out, "..");
  const traj = await buildLoomTrajectory(runDir, { ...opts, outDir });
  // REPLACED, never rewritten in place: this file is rewritten on every append while a session runs, and
  // a kill mid-write would otherwise leave truncated JSON. A temp file beside it (same filesystem), then rename.
  const tmp = `${opts.out}.${Deno.pid}.${crypto.randomUUID().slice(0, 8)}.tmp`;
  try {
    await Deno.writeTextFile(tmp, JSON.stringify(traj, null, 2));
    await Deno.rename(tmp, opts.out);
  } catch (err) {
    await Deno.remove(tmp).catch(() => {});
    throw err;
  }
  return opts.out;
}
