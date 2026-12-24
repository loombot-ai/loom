/**
 * THE CODE UNDER TEST, RUN IN A CHILD PROCESS WHOSE `PATH` STARTS WITH A FAKE `ps` — the child half of
 * `tests/reap_unreadable_test.ts`'s `inFakePs`.
 *
 * Why a child and not a seam: the fault this file injects is "the `ps` on PATH cannot answer", and `PATH` is
 * process state. Set in the test process, `deno test --parallel` (one process, every file) let every other
 * file's `ps` find the fake. Set in a CHILD's environment, it reaches exactly the code this child runs and
 * nothing else, and the production modules carry no hook for it.
 *
 * argv: <case> <args as JSON> <result file>. The result file gets `{ ok: true, value }` or
 * `{ ok: false, error: { name, message } }`; what the code printed is the child's own stdout/stderr.
 */
import { walkDescendants } from "../../loom/proctree.ts";
import { reapTree, withSpawned } from "../spawned.ts";
import { killTree, main as orphansMain, orphanRows, sweep } from "../../tools/orphans.ts";
import { sweepStaleRunDirs } from "../../loom/tmpdir.ts";

const [which, rawArgs, resultFile] = Deno.args;
const args = JSON.parse(rawArgs ?? "{}");

const cases: Record<string, () => Promise<unknown>> = {
  walkDescendants: () => walkDescendants(args.pid),
  reapTree: () => reapTree(args.pid),
  killTree: () => killTree(args.pid),
  orphanRows: () => orphanRows(),
  sweep: () => sweep(args.rows),
  orphansMain: () => orphansMain(args.argv),
  sweepStaleRunDirs: () => sweepStaleRunDirs({ root: args.root }),
  withSpawned: () =>
    withSpawned(
      "sh",
      { args: ["-c", args.script], stdout: "null", stderr: "null" },
      () =>
        args.bodyThrows
          ? Promise.reject(new Error(args.bodyThrows))
          : Promise.resolve("the body ran"),
    ),
};

let result: unknown;
try {
  const run = cases[which];
  if (!run) throw new Error("fake_ps_child: no case named " + JSON.stringify(which));
  result = { ok: true, value: await run() };
} catch (e) {
  const err = e as Error;
  result = { ok: false, error: { name: err?.name, message: err?.message ?? String(e) } };
}
await Deno.writeTextFile(resultFile, JSON.stringify(result));
