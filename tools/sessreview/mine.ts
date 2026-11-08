// Session review: mine every session on this machine and print the numbers the tracking entry cites.
//
//   deno run -A tools/sessreview/mine.ts [--json OUT.json]
//
// tracking:session-review-2026-09. Prices are Opus 5.5 ($/M tokens): 6.25 in and 5m cache write, 10 1h
// write, 0.50 cache read, 25 out. Per-turn costs use the BLENDED input rate measured from every run
// meta.json that recorded usage, because per-turn cache splits are only in the newest logs.
import { inventory, loadMessages, pairCalls, sessionRoots } from "./load.ts";
import type { FileRec, Pair } from "./load.ts";

/** Where main changed the behaviour a class measures — the run folder names are UTC, so these are too
 * (commit time on main, PDT + 7h). A run is in an era when its folder was made after the boundary. */
export const ERAS: [string, string][] = [
  ["1: before ed56699 (pre-wire deadline)", "0"],
  ["2: ed56699 .. d5a2f5a", "20260922T0609"],
  ["3: after d5a2f5a (streaming, silence clock)", "20260925T1921"],
];
const eraOf = (p: string) => {
  const ts = p.match(/run-(\d{8}T\d{4})/)?.[1] ?? "0";
  return ERAS.filter(([, lo]) => ts > lo).at(-1)?.[0] ?? ERAS[0][0];
};

export const PRICE = { input: 6.25, write5m: 6.25, write1h: 10, read: 0.5, output: 25 };

/** [loom] handoff-log lines, first match wins. */
export const EVENT_CLASSES: [string, RegExp][] = [
  // First: a failed compaction quotes the compactor's own provider error inside it.
  ["compaction-failed", /compaction \d+ failed/],
  ["provider-timeout", /provider error: the model did not respond within/],
  ["provider-aborted", /provider error: Request aborted/],
  ["provider-rate-limit", /provider error: Too many requests/],
  ["provider-too-many-documents", /more than \d+ documents in a request/],
  ["provider-document-filename", /document file name can only contain/],
  ["provider-image-unprocessable", /Could not process image/],
  // Both spellings: the empty-turn error before refusals had their own outcome, and `refusalNotice` after.
  ["provider-content-filtered", /empty turn \(stopReason: content_filtered\)|refused this content/],
  ["provider-other", /provider error:/],
  ["compaction", /compaction \d+: \d+ messages/],
  ["truncated", /turns truncated ->/],
  ["handoff-dropped", /handoff dropped/],
  ["step-budget", /step budget exhausted/],
  ["interrupted", /interrupted by you/],
];

/** Failed tool calls, by what went wrong. Matched against the result (or the [loom] repl: message). */
export const ERROR_CLASSES: [string, RegExp][] = [
  ["sandbox-refusal", /NotCapable|PermissionDenied|Requires (read|write|run|net) access/],
  ["edit-anchor-miss", /edit: (no match|\d+ matches)/],
  ["tool-called-inside-repl", /(repl_list|repl_run|repl_sh|wait|repl_stop) is not defined/],
  ["undefined-variable", /is not defined/],
  ["syntax-error", /SyntaxError/],
  ["stale-api", /is GONE|has no `\w+` option|is not a function/],
  ["shell-nonzero", /\[exit \d+\]/],
  ["not-found", /No such file|NotFound|ENOENT/],
];

const classify = (s: string, table: [string, RegExp][], dflt: string) =>
  table.find(([, re]) => re.test(s))?.[0] ?? dflt;
const dateOf = (p: string) => p.match(/run-(\d{8})T/)?.[1] ?? "unknown";

interface AgentLog {
  agent: string;
  kind: "root" | "sub-agent" | "compactor";
  turns: number;
  sumCtx: number;
  /** Context tokens beyond DEFAULT_MAX_CONTEXT (200k), summed over turns. */
  above200k: number;
  maxCtx: number;
  slowTurns: number;
  midWork: boolean;
}
interface Event {
  cls: string;
  agent: string;
  kind: string;
  ctx: number;
  date: string;
  lastLines: boolean;
  line: string;
}

async function mineHandoffs(files: FileRec[]) {
  const events: Event[] = [];
  const agents: AgentLog[] = [];
  for (const f of files.filter((f) => f.kind === "handoff")) {
    const lines = (await Deno.readTextFile(f.path)).split("\n").filter((l) => l.trim());
    const agent = f.path.replace(/\/(log|logs\/[^/]+)\/handoff\.log$/, "");
    // Two layouts: today's <run>/root/agents/<name>/log/, and the pre-09-22 <run>/logs/agent-root-w-1/
    // agent-<name>-w-N/ — where a sub-agent is a SECOND agent- segment under the root's.
    const last = agent.split("/").at(-1) ?? "";
    const kind: AgentLog["kind"] = /\/compact\/\d+$/.test(agent) || /^agent-compact/.test(last)
      ? "compactor"
      : /\/agents\//.test(agent) || (agent.match(/\/agent-[^/]+/g) ?? []).length >= 2
      ? "sub-agent"
      : "root";
    const a: AgentLog = {
      agent,
      kind,
      turns: 0,
      sumCtx: 0,
      above200k: 0,
      maxCtx: 0,
      slowTurns: 0,
      midWork: false,
    };
    let ctx = 0;
    lines.forEach((line, i) => {
      const t = line.match(/^\[loom\] turn (\d+): model (\d+)ms, context (\d+) tokens/);
      if (t) {
        a.turns++;
        ctx = +t[3];
        a.sumCtx += ctx;
        a.above200k += Math.max(0, ctx - 200_000);
        a.maxCtx = Math.max(a.maxCtx, ctx);
        if (+t[2] > 120_000) a.slowTurns++;
        return;
      }
      if (!line.startsWith("[loom] ")) return;
      const cls = classify(line, EVENT_CLASSES, "other");
      if (cls === "other") return;
      events.push({
        cls,
        agent,
        kind,
        ctx,
        date: dateOf(f.path),
        lastLines: i >= lines.length - 3,
        line: line.slice(0, 300),
      });
    });
    a.midWork = kind === "sub-agent" && /^\[loom\] turn \d+/.test(lines.at(-1) ?? "");
    agents.push(a);
  }
  return { events, agents };
}

async function usage(files: FileRec[]) {
  const t = {
    runs: 0,
    turns: 0,
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    cacheWrite1h: 0,
  };
  for (const f of files.filter((f) => f.kind === "meta")) {
    let m;
    try {
      m = JSON.parse(await Deno.readTextFile(f.path));
    } catch {
      continue;
    }
    if (!m.totals?.turns) continue;
    t.runs++;
    for (
      const k of ["turns", "input", "output", "cacheRead", "cacheWrite", "cacheWrite1h"] as const
    ) {
      t[k] += m.totals[k] ?? 0;
    }
  }
  const inTok = t.input + t.cacheWrite + t.cacheRead;
  const usd = (t.input * PRICE.input + (t.cacheWrite - t.cacheWrite1h) * PRICE.write5m +
    t.cacheWrite1h * PRICE.write1h + t.cacheRead * PRICE.read + t.output * PRICE.output) / 1e6;
  const inUsd = usd - t.output * PRICE.output / 1e6;
  return {
    ...t,
    usd: Math.round(usd),
    inRatePerM: +(inUsd / inTok * 1e6).toFixed(3),
    outPerTurn: Math.round(t.output / t.turns),
    readShareOfUsd: +(t.cacheRead * PRICE.read / 1e6 / usd).toFixed(2),
  };
}

/** Trace coverage: which agent folders have a trace, and which loombot runs a meta.json. */
function coverage(files: FileRec[]) {
  const dirs = new Set<string>();
  const traced = new Set<string>();
  const loombotRuns = new Set<string>();
  const loombotMeta = new Set<string>();
  for (const f of files) {
    const sub = f.path.match(/^(.*\/agents\/[^/]+)\/(log|repl|trace)\//);
    if (sub) dirs.add(sub[1]);
    const tr = f.path.match(/^(.*\/agents\/[^/]+)\/trace\/trace\.jsonl$/);
    if (tr) traced.add(tr[1]);
    const run = f.path.match(/^(.*\/sessions\/loombot\/run-[^/]+)\//);
    if (run) loombotRuns.add(run[1]);
    const meta = f.path.match(/^(.*\/sessions\/loombot\/run-[^/]+)\/meta\.json$/);
    if (meta) loombotMeta.add(meta[1]);
  }
  const loombotSub = [...dirs].filter((d) => d.includes("/apis/sessions/loombot/"));
  return {
    subAgentFolders: dirs.size,
    subAgentTraced: traced.size,
    loombotSubAgentFolders: loombotSub.length,
    loombotSubAgentTraced: loombotSub.filter((d) => traced.has(d)).length,
    loombotRuns: loombotRuns.size,
    loombotRunsWithMeta: loombotMeta.size,
  };
}

function toolErrors(pairs: Pair[], msgs: Awaited<ReturnType<typeof loadMessages>>) {
  const errHead = /^(?:Uncaught )?[A-Za-z]*(?:Error|Capable|Denied|NotFound)\b/m;
  const texts: { text: string; code: string; session: string }[] = [];
  for (const p of pairs) {
    if (
      errHead.test(p.text.split("\n").slice(0, 3).join("\n")) ||
      /\[exit \d+\]/.test(p.text.slice(-300))
    ) {
      texts.push({ text: p.text, code: p.code, session: p.session });
    }
  }
  for (const m of msgs) {
    if (m.role !== "user" || !/^\[loom\] repl:/.test(m.text)) continue;
    const body = m.text.split("\n").slice(1).join("\n");
    if (errHead.test(body.split("\n").slice(0, 3).join("\n"))) {
      texts.push({ text: body, code: "", session: m.session });
    }
  }
  const by: Record<string, { n: number; sessions: Set<string> }> = {};
  for (const t of texts) {
    const k = classify(t.text, ERROR_CLASSES, "other");
    (by[k] ??= { n: 0, sessions: new Set() }).n++;
    by[k].sessions.add(t.session);
  }
  return Object.fromEntries(
    Object.entries(by).map(([k, v]) => [k, { n: v.n, sessions: v.sessions.size }]),
  );
}

export async function mine() {
  const roots = await sessionRoots();
  const files = await inventory(roots);
  const msgs = await loadMessages(files);
  const pairs = pairCalls(msgs);
  const { events, agents } = await mineHandoffs(files);
  const u = await usage(files);
  const turnUsd = (ctx: number) => (ctx * u.inRatePerM + u.outPerTurn * PRICE.output) / 1e6;

  const kinds: Record<
    string,
    {
      agents: number;
      turns: number;
      avgCtx: number;
      maxCtx: number;
      slowTurns: number;
      usd: number;
      usdAbove200k: number;
    }
  > = {};
  for (const a of agents) {
    const k = kinds[a.kind] ??= {
      agents: 0,
      turns: 0,
      avgCtx: 0,
      maxCtx: 0,
      slowTurns: 0,
      usd: 0,
      usdAbove200k: 0,
    };
    k.agents++;
    k.turns += a.turns;
    k.avgCtx += a.sumCtx;
    k.maxCtx = Math.max(k.maxCtx, a.maxCtx);
    k.slowTurns += a.slowTurns;
    k.usd += a.sumCtx * u.inRatePerM / 1e6 + a.turns * u.outPerTurn * PRICE.output / 1e6;
    k.usdAbove200k += a.above200k * u.inRatePerM / 1e6;
  }
  for (const k of Object.values(kinds)) {
    k.avgCtx = Math.round(k.avgCtx / Math.max(1, k.turns));
    k.usd = Math.round(k.usd);
    k.usdAbove200k = Math.round(k.usdAbove200k);
  }

  const evBy: Record<
    string,
    {
      n: number;
      usd: number;
      byDate: Record<string, number>;
      byEra: Record<string, number>;
      atLogEnd: number;
      byKind: Record<string, number>;
    }
  > = {};
  for (const e of events) {
    const k = evBy[e.cls] ??= { n: 0, usd: 0, byDate: {}, byEra: {}, atLogEnd: 0, byKind: {} };
    k.n++;
    k.usd += turnUsd(e.ctx);
    k.byDate[e.date] = (k.byDate[e.date] ?? 0) + 1;
    k.byEra[eraOf(e.agent)] = (k.byEra[eraOf(e.agent)] ?? 0) + 1;
    k.byKind[e.kind] = (k.byKind[e.kind] ?? 0) + 1;
    if (e.lastLines) k.atLogEnd++;
  }
  for (const k of Object.values(evBy)) k.usd = +k.usd.toFixed(2);
  const turnsByEra: Record<string, number> = {};
  for (const a of agents) turnsByEra[eraOf(a.agent)] = (turnsByEra[eraOf(a.agent)] ?? 0) + a.turns;

  const codes = pairs.map((p) => p.code);
  const rootAvg = kinds.root?.avgCtx ?? 0;
  const errors = toolErrors(pairs, msgs);
  const errTotal = Object.values(errors).reduce((s, v) => s + v.n, 0);
  return {
    roots: roots.length,
    files: files.length,
    messages: msgs.length,
    toolResults: pairs.length,
    usage: u,
    agentsByKind: kinds,
    events: evBy,
    turnsByEra,
    coverage: coverage(files),
    toolErrors: errors,
    toolErrorTotal: errTotal,
    toolErrorUsd: +(errTotal * turnUsd(rootAvg)).toFixed(2),
    stopWorkerCalls: codes.filter((c) => /stopWorker\(/.test(c)).length,
    agentStarts:
      codes.filter((c) => /startWorker\.agent\(|mountApp\.agent\(|workers\.subagent\(/.test(c))
        .length,
    truncatedResults: pairs.filter((p) => /output truncated/.test(p.text)).length,
    subAgentsKilledMidWork: agents.filter((a) => a.midWork).length,
    callArgChars: msgs.reduce(
      (s, m) => s + m.calls.reduce((t, c) => t + (c.function?.arguments?.length ?? 0), 0),
      0,
    ),
    toolResultChars: pairs.reduce((s, p) => s + p.text.length, 0),
  };
}

if (import.meta.main) {
  const r = await mine();
  const i = Deno.args.indexOf("--json");
  if (i >= 0) await Deno.writeTextFile(Deno.args[i + 1], JSON.stringify(r, null, 1));
  console.log(JSON.stringify(r, null, 1));
}
