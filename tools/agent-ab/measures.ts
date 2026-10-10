// The measures a summary can report, one row per trial in, one table cell out. A spec names the ones it
// wants (`measures`); `call:<name>` and `prompt:<name>` come from its `callCounts` / `promptMatches`.
// deno-lint-ignore-file no-explicit-any

/**
 * - frac: trials where the value is true, of the trials where it is DEFINED ("3/4"); undefined = not
 *   applicable (e.g. `hit` on a file task) and leaves the denominator.
 * - mean / sum: over defined values; `callsToTarget` is defined only when the target was reached.
 */
export interface Measure {
  label: string;
  agg: "frac" | "mean" | "sum";
  fmt?: "k" | "usd" | "usd3";
  get: (r: any) => number | boolean | undefined | null;
}

const tokIn = (r: any) => r.tokens.input + r.tokens.cacheWrite + r.tokens.cacheRead;

export const MEASURES: Record<string, Measure> = {
  trials: { label: "trials", agg: "sum", get: () => 1 },
  pass: { label: "pass", agg: "frac", get: (r) => r.pass },
  passPre: { label: "pass (pre-registered)", agg: "frac", get: (r) => r.passPre },
  hit: { label: "hit", agg: "frac", get: (r) => r.hit },
  reached: { label: "reached", agg: "frac", get: (r) => r.reached },
  callsToTarget: {
    label: "calls to target",
    agg: "mean",
    get: (r) => (r.reached ? r.callsToTarget : undefined),
  },
  toolCalls: { label: "tool calls", agg: "mean", get: (r) => r.toolCalls },
  otherEntries: { label: "other entries", agg: "mean", get: (r) => r.otherEntries },
  usedSearch: { label: "used search", agg: "frac", get: (r) => r.searchCalls > 0 },
  searchErrors: { label: "search errors", agg: "sum", get: (r) => r.searchErrors },
  usedGrep: { label: "used grep/rg/find", agg: "frac", get: (r) => r.grepCalls > 0 },
  targetBodySeen: { label: "target body seen", agg: "frac", get: (r) => r.targetBodySeen },
  clobbered: { label: "clobbered", agg: "frac", get: (r) => r.clobbered },
  exitNonZero: { label: "exit != 0", agg: "frac", get: (r) => r.exit !== 0 },
  tokensIn: { label: "tokens in", agg: "mean", fmt: "k", get: tokIn },
  tokensOut: { label: "tokens out", agg: "mean", fmt: "k", get: (r) => r.tokens.output },
  wallS: { label: "wall s", agg: "mean", get: (r) => r.ms / 1000 },
  costPerTrial: { label: "$/trial", agg: "mean", fmt: "usd3", get: (r) => r.costUSD },
  cost: { label: "$", agg: "sum", fmt: "usd", get: (r) => r.costUSD },
};

/** The measure a spec names, including its call:/prompt: ones. */
export function measureOf(name: string): Measure {
  const [kind, key] = name.split(":");
  if (key !== undefined && kind === "call") {
    return { label: key, agg: "frac", get: (r) => r.calls?.[key] };
  }
  if (key !== undefined && kind === "prompt") {
    return { label: "prompt " + key, agg: "frac", get: (r) => r.prompt?.[key] };
  }
  const m = MEASURES[name];
  if (!m) throw new Error("unknown measure " + name);
  return m;
}

/** One table cell: the measure over a group of trial rows. */
export function cell(m: Measure, rows: any[]): string {
  const vs = rows.map(m.get).filter((v) => v !== undefined && v !== null);
  if (m.agg === "frac") return vs.filter(Boolean).length + "/" + vs.length;
  if (!vs.length) return "-";
  const s = vs.reduce((a: number, b) => a + Number(b), 0);
  const x = m.agg === "sum" ? s : s / vs.length;
  if (m.fmt === "k") return (x / 1000).toFixed(1) + "k";
  if (m.fmt === "usd") return "$" + x.toFixed(2);
  if (m.fmt === "usd3") return "$" + x.toFixed(3);
  return Number.isInteger(x) ? String(x) : x.toFixed(1);
}
