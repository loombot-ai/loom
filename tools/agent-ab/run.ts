#!/usr/bin/env -S deno run -A
// agent-ab: A/B an agent's BEHAVIOUR between two (or more) arms — a library-text change or a loom tree —
// over a task set, with every trial isolated. One experiment = one spec file; see ./README.md.
//
//   deno run -A tools/agent-ab/run.ts setup     SPEC OUT          arms, global snapshot, before-hashes
//   deno run -A tools/agent-ab/run.ts check     SPEC OUT [K]      grade self-check + closed book (after setup)
//   deno run -A tools/agent-ab/run.ts batch     SPEC OUT [--models a,b] [--arms x,y] [--tasks t1,t2]
//                                                        [--n N] [--parallel P] [--budget USD]
//   deno run -A tools/agent-ab/run.ts trial     SPEC OUT TASK ARM N MODEL
//   deno run -A tools/agent-ab/run.ts analyze   SPEC OUT          OUT/analysis.jsonl
//   deno run -A tools/agent-ab/run.ts summarize SPEC OUT          OUT/summary.md, printed
//   deno run -A tools/agent-ab/run.ts verify    OUT               after-hashes == before-hashes, no worktrees left
//
// Credentials: AGENT_AB_AWS_PROFILE (default: the ambient AWS_PROFILE); region AGENT_AB_AWS_REGION.
import { parseArgs } from "@std/cli/parse-args";
import { join } from "@std/path";
import { analyzeAll, summarize } from "./analyze.ts";
import { verify } from "./arms.ts";
import { gradeCheck } from "./check.ts";
import { loadSpec } from "./spec.ts";
import { awsEnv, batch, setup, trial } from "./trial.ts";

const USAGE = "usage: run.ts setup|check|batch|trial|analyze|summarize SPEC OUT ... | verify OUT";

if (import.meta.main) {
  const a = parseArgs(Deno.args, {
    string: ["models", "arms", "tasks", "n", "parallel", "budget"],
  });
  const [verb, ...pos] = a._.map(String);
  const list = (s?: string) => (s ? s.split(",") : undefined);
  const num = (s?: string) => (s === undefined ? undefined : Number(s));
  // The REAL spelling of OUT: on macOS $TMPDIR is under /var, a symlink to /private/var, and loom's read()
  // refuses a library root reached through a symlinked spelling. With OUT resolved, HOME and every root are
  // symlink-free — as they are for a real user — so no arm pays for the artifact.
  const outOf = async (p: string) => {
    if (!p) throw new Error(USAGE);
    await Deno.mkdir(p, { recursive: true });
    return await Deno.realPath(p);
  };
  let r: unknown;
  if (verb === "verify") r = await verify(await outOf(pos[0]));
  else {
    if (!pos[0]) throw new Error(USAGE);
    const spec = await loadSpec(pos[0]);
    const out = await outOf(pos[1]);
    if (verb === "setup") r = await setup(spec, out);
    else if (verb === "check") r = await gradeCheck(spec, out, Number(pos[2] ?? 2), list(a.tasks));
    else if (verb === "trial") {
      r = await trial(spec, out, pos[2], pos[3], Number(pos[4]), pos[5], await awsEnv());
    } else if (verb === "batch") {
      r = await batch(spec, out, {
        models: list(a.models),
        arms: list(a.arms),
        tasks: list(a.tasks),
        n: num(a.n),
        parallel: num(a.parallel),
        budgetUSD: num(a.budget),
      });
    } else if (verb === "analyze" || verb === "summarize") {
      const rows = await analyzeAll(spec, out);
      await Deno.writeTextFile(
        join(out, "analysis.jsonl"),
        rows.map((x) => JSON.stringify(x)).join("\n") + "\n",
      );
      if (verb === "analyze") {
        r = {
          trials: rows.length,
          errors: rows.filter((x) => x.error).length,
        };
      } else {
        const md = summarize(spec, rows);
        await Deno.writeTextFile(join(out, "summary.md"), md + "\n");
        console.log(md);
        Deno.exit(0);
      }
    } else throw new Error(USAGE);
  }
  console.log(JSON.stringify(r, null, 2));
}
