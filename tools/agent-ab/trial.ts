// Setup, one trial, and a parallel batch. ISOLATION, per trial: its own HOME holding a COPY of the snapshot
// of ~/.loom/library, its own workdir (fixtures for a file task; a DETACHED worktree at the pinned commit for
// a code task, removed after), its own copy of the arm's library as the run's USER library (`--library`),
// which REPLACES `~/.loom/library` - that replacement is the isolation `--no-global-update` used to buy,
// and the flag retired on 2026-10-05), and AWS keys
// passed in the environment so nothing reads ~/.aws. DENO_DIR is pinned to the real cache so a trial does
// not re-download loom's dependencies.
import { join } from "@std/path";
import { armDiff, buildArm, hashRoots, loadArm, realRoots, REPO, run, treeHash } from "./arms.ts";
import { costOf, findRun } from "./analyze.ts";
import { writeFixtures } from "./grade.ts";
import { providerOf, type Spec } from "./spec.ts";
import { spawnAcp } from "../../loom/acp/client.ts";

const REAL_HOME = Deno.env.get("HOME")!;

/**
 * The AWS profile trials run under: AGENT_AB_AWS_PROFILE, else the ambient AWS_PROFILE, else the default
 * chain. Never hard-coded — a named profile's static key goes stale (the old `bedrock` one did).
 */
export const awsProfile = () =>
  Deno.env.get("AGENT_AB_AWS_PROFILE") || Deno.env.get("AWS_PROFILE") || undefined;
export const awsRegion = () =>
  Deno.env.get("AGENT_AB_AWS_REGION") || Deno.env.get("AWS_REGION") || "us-west-2";

/** Credentials as env vars for a trial. The values are never printed or written to a result. */
export async function awsEnv(): Promise<Record<string, string>> {
  const p = awsProfile();
  const r = await run([
    "aws",
    "configure",
    "export-credentials",
    ...(p ? ["--profile", p] : []),
    "--format",
    "process",
  ]);
  if (r.code) {
    throw new Error(
      "aws configure export-credentials (profile " + (p ?? "default") + ") failed: " +
        r.stderr.trim().slice(0, 300),
    );
  }
  const j = JSON.parse(r.stdout);
  const e: Record<string, string> = {
    AWS_ACCESS_KEY_ID: j.AccessKeyId,
    AWS_SECRET_ACCESS_KEY: j.SecretAccessKey,
    AWS_REGION: awsRegion(),
  };
  if (j.SessionToken) e.AWS_SESSION_TOKEN = j.SessionToken;
  return e;
}

export async function sha8(s: string) {
  const b = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  return [...b.slice(0, 4)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

/**
 * OPAQUE folder names: the trial's HOME path is printed in its prompt (the global root), so a name like
 * trials/session/stream-stall would hand the agent its task id and arm as words it might search for.
 */
export const trialDir = async (out: string, model: string, arm: string, task: string, n: number) =>
  join(out, "trials", "t-" + await sha8(model + "/" + arm + "/" + task + "/" + n));

/** Serialises `git worktree add/remove` on the one real repo: concurrent ones race on its lock files. */
let gitChain: Promise<unknown> = Promise.resolve();
const gitLocked = <T>(f: () => Promise<T>): Promise<T> => {
  const p = gitChain.then(f, f);
  gitChain = p.catch(() => {});
  return p;
};

/** Arms, the global-library snapshot, the before-hashes, and the spec as run. */
export async function setup(spec: Spec, out: string) {
  await Deno.mkdir(out, { recursive: true });
  const roots = realRoots(spec);
  const before = await hashRoots(roots);
  await Deno.writeTextFile(join(out, "hash-before.json"), JSON.stringify(before, null, 2));
  const built = [];
  for (const a of spec.arms) built.push(await buildArm(out, a));
  const diffs: Record<string, string[]> = {};
  for (const b of built.slice(1)) {
    const d = await armDiff(built[0], b);
    diffs[b.name] = d.files;
    await Deno.writeTextFile(join(out, "arms", b.name + ".diff"), d.diff);
  }
  // The snapshot every trial's HOME is copied from.
  const snap = join(out, "snapshot", ".loom", "library");
  await Deno.remove(join(out, "snapshot"), { recursive: true }).catch(() => {});
  await Deno.mkdir(join(out, "snapshot", ".loom"), { recursive: true });
  if (before[roots[0]] !== "absent") {
    const s = await run(["cp", "-R", roots[0], snap]);
    if (s.code) throw new Error(s.stderr);
    if (await treeHash(snap) !== before[roots[0]]) {
      throw new Error("snapshot differs from the real global root");
    }
  } else await Deno.mkdir(snap);
  await Deno.writeTextFile(join(out, "spec.json"), JSON.stringify(spec, null, 1));
  return { before, arms: built.map((b) => b.name), differsFromFirstArm: diffs };
}

export interface TrialResult {
  task: string;
  arm: string;
  model: string;
  n: number;
  dir: string;
  /** Task mode's exit code for how the trial ended (`trialCode`): 0 completed, 1 failed or timed out, 3 refused. */
  code: number;
  /** The prompt's ACP stop reason, when it answered one. */
  stopReason?: string;
  ms: number;
}

/**
 * HOW A TRIAL ENDED, as the exit code task mode gave it (loom/acp/README.md "How a turn ends"), so `batch`'s
 * resume rule (a trial whose result says 0 is kept) and `analysis.jsonl`'s `exit` keep their meaning: a
 * prompt that answered `end_turn` is 0 unless the time limit ended it (`_meta.loom.timedOut`, 1); a refusal is
 * 3; a JSON-RPC error (a provider error past its retries), no answer, or a process that did not exit 0 is 1.
 */
export function trialCode(done: Record<string, unknown> | undefined, exit: number): number {
  const result = done?.result as
    | { stopReason?: string; _meta?: { loom?: { timedOut?: boolean } } }
    | undefined;
  if (!result) return 1;
  if (result.stopReason === "refusal") return 3;
  if (result.stopReason !== "end_turn" || result._meta?.loom?.timedOut) return 1;
  return exit === 0 ? 0 : 1;
}

/**
 * ONE TRIAL OVER `loom acp` (it was a task-mode run until 2026-12-20): one session, the task as its one prompt,
 * then end of input, which closes the session and writes its run folder (`meta.json`, the trace) under
 * `<work>/.loom/sessions/` — where `findRun` has always looked. The bound is the trial's own TTL plus a minute:
 * loom ends the turn at the TTL itself, so the bound only catches a loom that did not.
 */
async function acpTrial(
  command: string[],
  cwd: string,
  env: Record<string, string>,
  task: string,
  flags: string[],
  ttlSec: number,
) {
  const acp = spawnAcp({
    command,
    cwd,
    env,
    clearEnv: true,
    args: flags,
    waitMs: (ttlSec + 60) * 1000,
  });
  let done: Record<string, unknown> | undefined;
  let answer = "";
  try {
    const sid = await acp.open();
    done = await acp.prompt(sid, task);
    answer = acp.answer(sid);
  } catch (e) {
    console.error("trial: " + String(e).slice(0, 300));
  }
  const status = await acp.close().catch(() => ({ code: 1 }));
  return {
    code: trialCode(done, status.code),
    stopReason: (done?.result as { stopReason?: string } | undefined)?.stopReason,
    answer,
    stderr: acp.err(),
  };
}

export async function trial(
  spec: Spec,
  out: string,
  taskId: string,
  armName: string,
  n: number,
  model: string,
  aws: Record<string, string>,
): Promise<TrialResult> {
  const t = spec.tasks.find((x) => x.id === taskId);
  if (!t) throw new Error("no task " + taskId);
  const arm = await loadArm(out, armName);
  const dir = await trialDir(out, model, armName, taskId, n);
  await Deno.remove(dir, { recursive: true }).catch(() => {});
  const home = join(dir, "home"), work = join(dir, "work");
  await Deno.mkdir(join(home, ".loom"), { recursive: true });
  if (t.kind === "code") {
    const pin = t.pin ?? spec.pin!;
    const w = await gitLocked(() =>
      run(["git", "-C", REPO, "worktree", "add", "--detach", "--quiet", work, pin])
    );
    if (w.code) throw new Error("worktree add: " + w.stderr);
  } else {
    await Deno.mkdir(work, { recursive: true });
    if (t.kind === "file") await writeFixtures(t, work);
  }
  const c = await run([
    "cp",
    "-R",
    join(out, "snapshot", ".loom", "library"),
    join(home, ".loom", "library"),
  ]);
  if (c.code) throw new Error(c.stderr);
  await Deno.writeTextFile(join(dir, "task.txt"), t.task);
  const lib = join(dir, "lib");
  const cp = await run(["cp", "-R", arm.library, lib]);
  if (cp.code) throw new Error(cp.stderr);
  const env: Record<string, string> = {
    PATH: Deno.env.get("PATH")!,
    HOME: home,
    TMPDIR: join(dir, "tmp"),
    DENO_DIR: Deno.env.get("DENO_DIR") ?? join(REAL_HOME, "Library", "Caches", "deno"),
    AWS_CONFIG_FILE: join(home, ".aws", "config"),
    AWS_SHARED_CREDENTIALS_FILE: join(home, ".aws", "credentials"),
    ...arm.env,
    ...aws,
  };
  await Deno.mkdir(env.TMPDIR, { recursive: true });
  const t0 = Date.now();
  const r = await acpTrial(arm.command, work, env, t.task, [
    "--provider",
    providerOf(spec, model),
    "--library",
    lib,
    "--task-ttl",
    String(spec.ttlSec),
  ], spec.ttlSec);
  const res: TrialResult = {
    task: taskId,
    arm: armName,
    model,
    n,
    dir,
    code: r.code,
    ...(r.stopReason ? { stopReason: r.stopReason } : {}),
    ms: Date.now() - t0,
  };
  await Deno.writeTextFile(join(dir, "answer.txt"), r.answer);
  await Deno.writeTextFile(join(dir, "stderr.txt"), r.stderr);
  if (t.kind === "code") {
    // Keep the run's records and what the agent changed, then remove the checkout.
    await run(["cp", "-R", join(work, ".loom"), join(dir, "work-loom")]);
    const diff = await run(["git", "-C", work, "diff"]);
    await Deno.writeTextFile(join(dir, "work.diff"), diff.stdout);
    const rm = await gitLocked(() =>
      run(["git", "-C", REPO, "worktree", "remove", "--force", work])
    );
    if (rm.code) console.error("worktree remove " + work + ": " + rm.stderr);
  }
  await Deno.writeTextFile(join(dir, "result.json"), JSON.stringify(res));
  return res;
}

/** A finished trial's cost from its own meta.json, or 0 if it has none. */
async function trialCost(spec: Spec, dir: string): Promise<number> {
  try {
    const runDir = await findRun(dir);
    if (!runDir) return 0;
    const meta = JSON.parse(await Deno.readTextFile(join(runDir, "meta.json")));
    return costOf(spec, meta);
  } catch {
    return 0;
  }
}

export interface BatchOpts {
  models?: string[];
  arms?: string[];
  tasks?: string[];
  n?: number;
  parallel?: number;
  budgetUSD?: number;
}

/**
 * Every (trial number, task, model, arm), PAR at a time. RESUMABLE: a trial whose result.json says exit 0
 * is kept, not re-run. Stops launching once the finished trials cost `budgetUSD`.
 */
export async function batch(
  spec: Spec,
  out: string,
  o: BatchOpts = {},
  aws?: Record<string, string>,
) {
  const models = o.models ?? Object.keys(spec.models);
  const arms = o.arms ?? spec.arms.map((a) => a.name);
  const tasks = o.tasks ?? spec.tasks.map((t) => t.id);
  const n = o.n ?? spec.n, par = o.parallel ?? spec.parallel;
  const budget = o.budgetUSD ?? spec.budgetUSD ?? Infinity;
  for (const t of tasks) if (!spec.tasks.some((x) => x.id === t)) throw new Error("no task " + t);
  const jobs: [string, string, string, number][] = [];
  for (let i = 1; i <= n; i++) {
    for (const t of tasks) for (const m of models) for (const a of arms) jobs.push([m, t, a, i]);
  }
  // A scripted provider needs no model and no credentials (the free end-to-end smoke).
  const scripted = models.every((m) => providerOf(spec, m).startsWith("scripted:"));
  const creds = aws ?? (scripted ? {} : await awsEnv());
  const done: unknown[] = [];
  let next = 0, spent = 0, stopped = false;
  await Promise.all(Array.from({ length: par }, async () => {
    while (next < jobs.length) {
      if (spent >= budget) {
        stopped = true;
        return;
      }
      const [m, t, a, i] = jobs[next++];
      const dir = await trialDir(out, m, a, t, i);
      const old = await Deno.readTextFile(join(dir, "result.json")).then(
        JSON.parse,
        () => undefined,
      );
      if (old?.code === 0) {
        done.push({ ...old, kept: true });
        spent += await trialCost(spec, dir);
        continue;
      }
      const r = await trial(spec, out, t, a, i, m, creds).catch((e) => ({
        task: t,
        arm: a,
        model: m,
        n: i,
        error: String(e),
      }));
      spent += await trialCost(spec, dir);
      done.push(r);
      console.log(JSON.stringify(r));
    }
  }));
  return {
    trials: done.length,
    of: jobs.length,
    spentUSD: Number(spent.toFixed(4)),
    stoppedByBudget: stopped,
    results: done,
  };
}
