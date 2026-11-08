/**
 * Trajectory scoring for agent-behaviour gaps.
 *
 * These four gaps are about JUDGEMENT, not capability, so a `scripted:` provider cannot test them —
 * it replays fixed responses, which measures the harness rather than the agent. A task here is
 * therefore: a fixture, a prompt, and a real provider; the score comes from the TRACE the run writes.
 *
 * Every metric below was derived by hand-auditing 44 real traces (2,508 calls) and is calibrated
 * against that audit — see `score_test.ts`, which asserts these functions reproduce the numbers the
 * audit found. A scorer that cannot re-find a known gap is worthless.
 */

export type Call = {
  name: string;
  args: Record<string, unknown>;
  /** The result's VALUE text — or, in a trace written before `meta` was a field, value and metadata glued. */
  result: string;
  /** The exec's metadata, from the tool message's `meta` field (`loom/providers/tool_meta.ts`). Absent in old traces. */
  meta?: Record<string, unknown>;
  turn: number;
};

/**
 * One line of a trace, as far as this reader needs it.
 *
 * Declared rather than `any`, which is what it was: a parser reading a file written by another process
 * is exactly where switching type checking off costs the most, and every field named here is one the
 * code below already assumes. The optionality IS the subject — a line is one of two provider shapes
 * (Anthropic `content` blocks with `tool_use`, or OpenAI `tool_calls`), and this reader handles both,
 * so a union of optional fields describes the file more honestly than two separate types would.
 */
type TraceLine = {
  role?: string;
  content?: string | {
    type?: string;
    name?: string;
    id?: string;
    input?: Record<string, unknown>;
  }[];
  tool_call_id?: string;
  meta?: Record<string, unknown>;
  tool_calls?: {
    id?: string;
    function?: { name?: string; arguments?: string | Record<string, unknown> };
  }[];
};

/** Flatten a trace JSONL into calls paired with their results, across BOTH provider message shapes. */
export function readTrace(text: string): Call[] {
  const objs: TraceLine[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      objs.push(JSON.parse(line));
    } catch { /* a partial last line is normal for a live run */ }
  }
  // Results are addressed by id, and the id lives in a different field per provider shape.
  const results = new Map<string, string>();
  const metas = new Map<string, Record<string, unknown>>();
  for (const o of objs) {
    if (o.tool_call_id && o.meta) metas.set(o.tool_call_id, o.meta);
    if (!o.tool_call_id) continue;
    let r = typeof o.content === "string" ? o.content : JSON.stringify(o.content);
    try {
      const p = JSON.parse(r);
      if (Array.isArray(p) && p[0]?.text) r = p[0].text;
    } catch { /* already text */ }
    results.set(o.tool_call_id, r);
  }
  const calls: Call[] = [];
  let turn = 0;
  for (const o of objs) {
    if (o.role !== "assistant") continue;
    turn++;
    const blocks = Array.isArray(o.content) ? o.content : [];
    for (const b of blocks) {
      if (b.type === "tool_use" || b.input) {
        calls.push({
          name: b.name ?? "?",
          args: b.input ?? {},
          result: results.get(b.id ?? "") ?? "",
          ...(metas.has(b.id ?? "") ? { meta: metas.get(b.id ?? "") } : {}),
          turn,
        });
      }
    }
    for (const tc of o.tool_calls ?? []) {
      let a: Record<string, unknown> = {};
      try {
        a = typeof tc.function?.arguments === "string"
          ? JSON.parse(tc.function.arguments)
          : (tc.function?.arguments ?? {});
      } catch { /* unparseable arguments are themselves a finding, but not this metric's */ }
      calls.push({
        name: tc.function?.name ?? "?",
        args: a,
        result: results.get(tc.id ?? "") ?? "",
        ...(metas.has(tc.id ?? "") ? { meta: metas.get(tc.id ?? "") } : {}),
        turn,
      });
    }
  }
  return calls;
}

/**
 * A REAL failure is a result the harness authored, not a result that quotes an error.
 *
 * This distinction is the whole reason the first audit was wrong by 7x: a probe that deliberately
 * triggers a SyntaxError to study it contains the same words as a rejected submission. Matching on
 * "does this text mention an error" counted my own investigation as evidence and inflated one failure
 * mode from 0.1% to an apparent epidemic. Anchor at position 0, where only the harness writes.
 */
export function isHarnessFailure(result: string): boolean {
  const t = result.trim();
  return t.startsWith("[loom]") || /^[A-Za-z]*Error(:|\b)/.test(t) || /^NotCapable/.test(t);
}

/** Gap 1 — verification strategy: full-suite runs where a targeted one would do, and repeats. */
export function verificationStrategy(
  calls: Call[],
  // A WHOLE-SUITE command: `deno task test:all` (since 2026-11-08, card t20261108-042014-c746, when
  // `deno task test` became the SELECTION), `deno task test` in a trace recorded BEFORE that (those traces
  // pre-date the split and meant the whole suite), or `deno test -A` with no file after it —
  // flags and the repo's mandatory `< /dev/null` allowed, then the end of that command (or of the
  // string literal holding it, in a repl_run's `sh(...)`). The old
  // `/deno task test|deno test -A\s*$/` needed the suite at the very END of the code, so the form this
  // repo requires, `deno test -A < /dev/null`, never counted, and neither did a line followed by more.
  suitePattern =
    /deno task test(?::all)?(?![:\w])|deno test -A(?:[ \t]+--[\w-]+)*[ \t]*(?:<[ \t]*\/dev\/null[ \t]*)?(?:$|[;&|)"'`])/m,
) {
  const idx: number[] = [];
  calls.forEach((c, i) => {
    // `code` for repl_run, `cmd` for repl_sh — the tool this repo actually runs suites with.
    if (suitePattern.test(String(c.args.code ?? c.args.cmd ?? ""))) idx.push(i);
  });
  let backToBack = 0;
  for (let i = 1; i < idx.length; i++) if (idx[i] - idx[i - 1] <= 2) backToBack++;
  // The field when the trace has one; the glued text of an older trace otherwise (the 44 calibration
  // traces are all glued). Never the text when the field exists: a VALUE can contain `"elapsed_ms":`.
  const elapsed = (c: Call) =>
    c.meta
      ? Number(c.meta.elapsed_ms ?? 0)
      : Number(c.result.match(/"elapsed_ms":(\d+)/)?.[1] ?? 0);
  const suiteMs = idx.reduce((a, i) => a + elapsed(calls[i]), 0);
  const totalMs = calls.reduce((a, c) => a + elapsed(c), 0);
  return {
    fullSuiteRuns: idx.length,
    backToBackRuns: backToBack,
    shareOfExecTime: totalMs ? +(suiteMs / totalMs).toFixed(3) : 0,
  };
}

/** Gap 2 — parallelism: calls per turn, and whether two slow things ever overlapped. */
export function parallelism(calls: Call[]) {
  const perTurn = new Map<number, number>();
  for (const c of calls) perTurn.set(c.turn, (perTurn.get(c.turn) ?? 0) + 1);
  const counts = [...perTurn.values()];
  // `meta.message` since the metadata is a field; the glued text in an older trace.
  const promoted =
    calls.filter((c) =>
      /still running; its output will arrive/.test(c.meta ? String(c.meta.message ?? "") : c.result)
    ).length;
  return {
    turns: counts.length,
    singleCallTurns: counts.filter((n) => n === 1).length,
    singleCallShare: counts.length
      ? +(counts.filter((n) => n === 1).length / counts.length).toFixed(3)
      : 0,
    maxCallsInATurn: counts.length ? Math.max(...counts) : 0,
    promotedExecs: promoted,
  };
}

/**
 * Gap 3 — repl state discipline: addressing a repl that is not alive.
 *
 * Counts the failure and, separately, whether the agent had checked liveness first. In the audited
 * traces all 14 instances lacked `create` and reported an EMPTY live set, i.e. none was a forgotten
 * flag on a new name — every one was a stale belief about what still existed. So the remedy this
 * scores for is the CHECK, not the flag.
 */
function replDiscipline(calls: Call[]) {
  const failures = calls.filter((c) => /no repl named/.test(c.result));
  const checkedFirst =
    calls.filter((c) =>
      /repl_list\(\)|workers\.list\(\)/.test(String(c.args.code ?? "")) || c.name === "repl_list"
    ).length;
  return {
    wrongReplFailures: failures.length,
    namesAskedFor: failures.map((f) =>
      String(f.result.match(/no repl named '([^']*)'/)?.[1] ?? "?")
    ),
    liveSetWasEmpty: failures.filter((f) => /you have: none/.test(f.result)).length,
    livenessChecks: checkedFirst,
  };
}

/** Gap 4 — measurement scepticism: did any mutant survive, and were mutants run at all? */
function measurementRigour(calls: Call[]) {
  const survived = calls.filter((c) => /SURVIVED \(bad\)/.test(c.result)).length;
  const caught = calls.filter((c) => /"CAUGHT"|:\s*"CAUGHT/.test(c.result)).length;
  const mutationRuns = calls.filter((c) => /SURVIVED|CAUGHT/.test(c.result)).length;
  return { mutantsSurvived: survived, mutantsCaught: caught, mutationRuns };
}

export function scoreAll(text: string) {
  const calls = readTrace(text);
  return {
    calls: calls.length,
    harnessFailures: calls.filter((c) => isHarnessFailure(c.result)).length,
    gap1: verificationStrategy(calls),
    gap2: parallelism(calls),
    gap3: replDiscipline(calls),
    gap4: measurementRigour(calls),
  };
}
