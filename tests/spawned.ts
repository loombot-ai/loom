/**
 * A process a test spawns must not outlive the test — one place, so ten tests cannot get it ten ways.
 *
 * WHY THIS FILE EXISTS. The leaks measured for `bugs/merged/orphaned-and-suspended-loom-processes-
 * accumulate.md` were almost all test-or-tool spawn: three `leakprobe_tmp.ts`, a `tests/.wsreal.ts`, a
 * `ptycheck` loom, a gym container, a CDP Chrome. loom's own runtime paths were already fixed twice and
 * `loom/proctree.ts` has owned the tree walk since; the suite simply reached for it inconsistently, and a
 * probe that leaks is invisible until somebody scans the machine a week later.
 *
 * TWO TRAPS IT EXISTS TO ABSORB, both measured while writing it:
 *
 *   - THE PID YOU HOLD IS NOT THE PROCESS THAT LEAKS. `sh -c "sleep 3671"` makes a shell and a sleep;
 *     killing the shell alone reparents the sleep to init. Hence a child of `withSpawned` leads a process
 *     GROUP and is killed by group — the same mechanism `ShellWorker` and `Proc` use — and a bare pid
 *     (`reapTree`) is walked before the kill.
 *   - A BACKGROUNDED GRANDCHILD INHERITS THE PIPE. `new Deno.Command(...).output()` on a script that
 *     backgrounds something waits for stdout EOF, so it blocks for as long as the BACKGROUND process
 *     lives — 120 seconds of it, before the test that found this was abandoned. Redirect the inner
 *     process, or do not pipe.
 */
import { join } from "@std/path";
import {
  descendantsIn,
  groupAlive,
  killAll,
  killGroup,
  OWN_GROUP,
  type ReapOutcome,
  type TreeWalk,
  walkDescendants,
} from "../loom/proctree.ts";
import { type ProviderEntry, writeConfig } from "../loom/providers/config.ts";
import { forgetSpawn, type Proc, recordSpawn, snapshotOrNull } from "../loom/doctor.ts";
import { until } from "./poll.ts";
import { AWS_WALL } from "./fixtures/fake_rejecting_providers.ts";
import { takeEnvWindow } from "./fixtures/env_window.ts";

/**
 * The ONE FILE every isolate of a run writes, and the lock that makes the write atomic across them.
 *
 * `recordSpawn` is a READ-MODIFY-WRITE of `~/.loom/state/spawns/<Deno.pid>.pids` — a file named for the
 * PROCESS, which every isolate of `deno test --parallel` shares — and `forgetSpawn` reads and rewrites that
 * same file, removing it outright when only the header is left. Both are synchronous, and that is NOT
 * enough: the isolates of a parallel run are not one event loop, so one file's read can sit between
 * another's read and its write.
 *
 * MEASURED 2026-10-17, two probe files spawning 40 children each through `withSpawned`: the file held 71
 * of the 80 records, so nine processes had no record a later sweep could ever reclaim — silently, because
 * nothing asserts on that file. `forgetSpawn` has the worse direction: reading a file a sibling has just
 * extended, then removing it, destroys records for children that are STILL RUNNING.
 *
 * The exclusion is `takeEnvWindow` — one directory, created atomically, named for the process and the
 * resource — the same lock the AWS and provider-key windows use, and in the FILE SYSTEM for the same
 * reason: module state is per-isolate, so a lock in a module excludes nothing.
 */
async function withSpawnRecordLock<T>(fn: () => T): Promise<T> {
  const release = await takeEnvWindow("spawns-pids", "withSpawned");
  try {
    return fn();
  } finally {
    release();
  }
}

/** How a teardown went: by PROCESS GROUP (no `ps`; `alive` if a member outlived the grace), or by a walk. */
export type Teardown = TreeWalk | { read: "group"; pgid: number; alive: boolean };

/**
 * Kill a child with everything under it, reap it, drop it from the pidfile — and RETURN how it was done.
 *
 * **`group: true` — A CHILD SPAWNED WITH `OWN_GROUP`** (`withSpawned` spawns every child that way): one
 * `kill(-pgid)`, then "gone" is the group being EMPTY (`kill(-pgid, 0)` is ESRCH) plus the child's own
 * status. No `ps`, so nothing to fail to read, and a job already reparented to init is still in the group.
 * Only for a child the caller KNOWS leads its group: the id is our own unreaped child's pid until `status`
 * is awaited below, so it cannot be anybody else's group.
 *
 * WITHOUT IT — a child spawned any other way — the walk, before the kill, for the reason it always was: a
 * dead parent's children are already reparented and no walk finds them afterwards. The walk's own failure
 * is a VALUE rather than an empty list — `walkDescendants` answers `unreadable` instead of `[]` when the
 * machine could not be asked (card t20261109-232317-f26b).
 */
export async function killTree(
  child: Deno.ChildProcess,
  opts: { group?: boolean; graceMs?: number } = {},
): Promise<Teardown> {
  if (opts.group) {
    const pgid = child.pid;
    if (!killGroup(pgid, "SIGKILL")) {
      try {
        child.kill("SIGKILL"); // no group to signal (Windows, or already empty): the child alone
      } catch { /* already gone */ }
    }
    try {
      await child.status;
    } catch { /* already reaped */ }
    const until = Date.now() + (opts.graceMs ?? 2000);
    while (groupAlive(pgid) && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
    await withSpawnRecordLock(() => forgetSpawn(child.pid));
    return { read: "group", pgid, alive: groupAlive(pgid) };
  }
  const walk = await walkDescendants(child.pid);
  if (walk.read === "walked") killAll(walk.pids); // deepest first, which is the order the walk returns
  try {
    child.kill("SIGKILL");
  } catch { /* already gone */ }
  try {
    await child.status; // reaped, or Deno fails the test for a child still running
  } catch { /* already reaped */ }
  await withSpawnRecordLock(() => forgetSpawn(child.pid));
  return walk;
}

/**
 * THE SENTENCE A HALF KILL FAILS WITH — and the reason `ReapOutcome` is a value instead of a number.
 *
 * A teardown that could not read the tree kills the root and leaves whatever was beneath it, which is
 * EXACTLY the shape the 40 reparented `sleep`s had: the test that should have noticed had nothing to look
 * at, so it passed. Written once so a test writer, `withSpawned` and `tools/orphans.ts` cannot each phrase
 * "this cleanup was blind" differently. `why` comes from `walkDescendants` and names which read failed.
 */
export function halfKillSentence(root: number, why: string): string {
  return "could not read the process tree under pid " + root + " (" + why +
    ") — so ONLY THE ROOT WAS " +
    "KILLED, and any grandchild it had is now an orphan nobody enumerated. Nothing here is evidence " +
    "about the tree. This is a `ps` on PATH that fails, not a machine with no children.";
}

/**
 * THE ASSERTION EVERY TEST THAT REAPS MUST MAKE. `await reapTree(pid)` on its own looks like a check and
 * is not one: with an unreadable tree it kills the root and reports `alive: []`, which reads as success.
 */
export function assertTreeWalked(out: ReapOutcome): void {
  if (out.walk.read === "unreadable") throw new Error(halfKillSentence(out.root, out.walk.why));
}

/**
 * Is this pid alive? `Deno.kill(pid, 0)` answers with the OS, not with `ps`: ESRCH when the pid is gone,
 * PermissionDenied when it exists and is somebody else's. **This is the identity a teardown assertion has
 * to use** — a count of processes matching a pattern passes by accident on a busy machine, and `ps` output
 * is a rendering of a moment rather than a fact about a pid (`tests/spawned.ts``processesMatching` says
 * the same about the scans built on it).
 */
export function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    Deno.kill(pid, 0);
    return true;
  } catch (e) {
    return e instanceof Deno.errors.PermissionDenied;
  }
}

/**
 * Kill a BARE PID with everything under it, wait until they are all gone, and say HOW THE TREE WAS READ.
 *
 * THE DEFECT THIS EXISTS TO END, measured 2026-11-09. `reap(pid)` — the local helper in
 * `tests/doctor_test.ts` (and its copy in `tests/repl_subprocess_leak_test.ts` and
 * `tests/runtime_check_test.ts`'s inline `Deno.kill`) — was SIGCONT+SIGKILL on the pid it was handed, and
 * the pid it is handed is a SHELL: `sh -c 'sleep 3671; :'` is a shell that FORKS `sleep` (a shell given one
 * simple command execs it, which is why the `; :` is there at all). So every `orphan()` those files cleaned
 * up left its `sleep` standing, reparented to init: the suite had accumulated 40 of them, ~20 of them older
 * than the lane that counted them, and `deno task orphans` could not see a single one — a bare `sleep`
 * carries no loom marker, and the tool matched workerd/esbuild/wrangler/`while :`.
 *
 * THE WALK COMES BEFORE THE KILL. A dead parent's children are already reparented, and no walk finds them
 * afterwards — the same order and the same reason `killTree` above and `loom/doctor.ts`'s sweep have.
 * Deepest first, so a parent cannot notice a child dying and react before it is killed itself
 * (`loom/proctree.ts`).
 *
 * **AND THE WALK CAN FAIL, WHICH IS NOT THE SAME AS FINDING NOTHING** (card t20261109-232317-f26b). This
 * used to read `descendants()`, which answers `[]` for a `ps` that exited 1 or printed nothing; the root
 * was then killed alone and the caller was told `alive: []` — a passing test on a half kill. It now reads
 * `walkDescendants` and RETURNS the reading, so the answer is a value a caller must look at: `ReapOutcome`.
 * The root is still killed when the tree could not be read, deliberately — a live process is worse than an
 * unattributed grandchild — and `assertTreeWalked` is what turns the half kill into a failing sentence.
 *
 * IT ALSO WAITS, which `killTree` does not (see `tests/fixtures/AGENT.md`): a caller removing a directory
 * straight afterwards races an in-flight write, and a test asserting "the grandchild is gone" is asserting
 * something that becomes true a few milliseconds after the signal. `alive` is the pids STILL ALIVE after
 * `graceMs` — normally `[]`, and a caller that has to know asserts on it.
 *
 * A pid of 0 or a non-integer is not a process: a test whose spawn failed never got one, and killing
 * `undefined` here would throw inside a `finally` and hide the real failure. There is no tree under it to
 * have failed to read, so that answer is `walked` with nothing in it.
 */
export async function reapTree(pid: number, { graceMs = 2000 } = {}): Promise<ReapOutcome> {
  if (!Number.isInteger(pid) || pid <= 0) {
    return { root: pid, alive: [], walk: { read: "walked", pids: [] } };
  }
  // BEFORE the kill: a dead parent's children are already reparented and no walk can find them.
  const walk = await walkDescendants(pid);
  const doomed = walk.read === "walked" ? walk.pids : [];
  const all = [...doomed, pid];
  // SIGCONT first: a process stopped on purpose cannot die of a signal it never handles, and a stopped
  // shell still holds its children (the reason the old `reap()` sent this).
  for (const p of all) {
    try {
      Deno.kill(p, "SIGCONT");
    } catch { /* gone already, or not ours */ }
  }
  killAll(doomed); // deepest first, which is the order `walkDescendants` returns
  try {
    Deno.kill(pid, "SIGKILL");
  } catch { /* gone already */ }
  const until = Date.now() + graceMs;
  let living = all.filter(pidAlive);
  while (living.length > 0 && Date.now() < until) {
    await new Promise((r) => setTimeout(r, 20));
    living = all.filter(pidAlive);
  }
  return { root: pid, alive: living, walk };
}

/**
 * Run `body` with a spawned process, and kill its whole tree afterwards however `body` ends.
 *
 * **THE CHILD LEADS A PROCESS GROUP OF ITS OWN** (`OWN_GROUP`), so the teardown is `kill(-pgid)` and "gone"
 * is the group being empty — no `ps`, and stronger than the walk it replaced for a job already reparented
 * to init, which the walk could not find. WEAKER only for a descendant that LEAVES the group (`setsid`, a
 * nested loom's own detached children, a pty runner's session): the walk caught one of those only while its
 * parent was still alive. `reapTree` keeps the walk for a pid a test did not spawn as a group leader.
 * The group kill (`killTree({ group: true })`) relies on the BODY NOT HAVING REAPED THE CHILD: a body that
 * awaits `child.status` frees the pid, and once the group is empty its id can be reused.
 *
 * The pid is also RECORDED in `~/.loom/state/spawns`, which is the half a `finally` cannot do: SIGKILL —
 * `deno test` timing out, a Ctrl-C at the wrong moment, a `kill -9` on the runner — runs no finally at
 * all, and then the only thing that can reclaim the process is a later `loom --doctor` reading the file.
 *
 * **A TEARDOWN THAT DID NOT EMPTY THE GROUP FAILS THE TEST.** The kill runs after the body in both paths —
 * there is no `finally` to be skipped. (It used to be a walk, and the walk's own failure — a `ps` that could
 * not answer, card t20261109-232317-f26b — was the sentence; with no walk there is no such failure.) **It
 * never replaces the body's own error**: where the body threw, the sentence goes to stderr and the body's
 * error is rethrown, because that error is the evidence somebody needs.
 */
export async function withSpawned<T>(
  command: string,
  options: Deno.CommandOptions,
  body: (child: Deno.ChildProcess) => Promise<T>,
): Promise<T> {
  // THE ENV IS ALWAYS EXPLICIT, for the reason `childEnv` gives: an inherited AWS endpoint is a window
  // that has since closed, and a child outliving it would keep pointing there. A caller's own keys win.
  // A GROUP OF ITS OWN, so the teardown is one `kill(-pgid)` and needs no `ps` (`killTree`).
  const child = new Deno.Command(command, {
    ...options,
    env: childEnv(options.env ?? {}),
    ...OWN_GROUP,
  })
    .spawn();
  // The marker is what `ps` will show, so a REUSED pid cannot be mistaken for this one.
  await withSpawnRecordLock(() =>
    recordSpawn(child.pid, {
      workdir: String(options.cwd ?? Deno.cwd()),
      marker: [command, ...(options.args ?? [])].join(" ").slice(0, 80),
    })
  );
  let result: T | undefined;
  let failure: unknown;
  let bodyFailed = false;
  try {
    result = await body(child);
  } catch (e) {
    bodyFailed = true;
    failure = e;
  }
  const down = await killTree(child, { group: true });
  if (down.read === "group" && down.alive) {
    const sentence = "withSpawned: process group " + child.pid + " still has a member " +
      "2 s after its SIGKILL";
    if (!bodyFailed) throw new Error(sentence);
    console.error(sentence + " (the body's own failure is rethrown instead of this)");
  }
  if (bodyFailed) throw failure;
  return result as T;
}

/**
 * EVERY PROCESS ON THIS MACHINE WHOSE COMMAND LINE CARRIES `marker`, with pid, ppid, and whether it is one of
 * OURS — a descendant of `root`, which defaults to this test process.
 *
 * **THE DEFECT THIS EXISTS TO END, measured 2026-09-24.** Three tests proved "nothing outlived the teardown"
 * with a machine-global pattern:
 *
 *     ps -Ao command= | grep 'seq 1 60' | grep -v grep | wc -l     # must be "0"
 *     ps -Ao command= | grep 'sleep 200'  | grep -v grep | wc -l
 *     pgrep -f "sleep 44[78]"
 *
 * `for i in $(seq 1 60)` is the obvious way to write a bounded polling loop and `sleep 200` is the obvious way
 * to wait, so all three match OTHER AGENTS' processes on a shared machine. One of them went red on a gate for
 * exactly that reason — a neighbouring worktree's wait-for-the-machine loop, pid 43711, matched `seq 1 60` — and
 * the same pattern class cost the author of this comment two gate runs, about twelve minutes, and a wrong
 * conclusion ("contention") that only looked right because the neighbour had exited by the time he re-ran it.
 * It is the same mistake as `grep -c "deno test"` counting the command line of a shell that is WAITING to run a
 * suite, one level out: the process that matches is not the process the matcher had in mind.
 *
 * **SO IDENTITY GOES IN THE COMMAND LINE, and the caller makes it unique per run** — a token in a trailing
 * comment, or a randomised `sleep` duration where an argument is all there is. That is a SUPERSET of scoping
 * the scan to `root`'s descendants, and deliberately so: a process that outlives its parent is REPARENTED to
 * init, so a tree walk is blind to exactly the leak these tests exist to catch (`loom/proctree.ts`: pid 16708,
 * `ppid 1`, alive after the session was gone). The tree is still walked, for the `ours` field — "your own
 * grandchild" and "an orphan nobody owns" are different bugs and the failure message should say which.
 *
 * `tests/mcp_test.ts` has the one scan that was always right (`pgrep -P <us> -f half_mcp_server`, children of
 * this process only); this is that idea generalised, with orphans kept in view.
 *
 * ONE `ps`, three columns, and the tree walk is `loom/proctree.ts`'s — there is no second implementation of
 * the walk here for the same reason that file gives for having none.
 */
interface MatchedProc {
  pid: number;
  ppid: number;
  command: string;
  /** A descendant of `root`. False means it has been REPARENTED — orphaned — which is still ours to kill. */
  ours: boolean;
}

export async function processesMatching(
  marker: string | RegExp,
  root = Deno.pid,
): Promise<MatchedProc[]> {
  // An empty marker matches every process on the machine, which is the one way this helper could be worse
  // than what it replaces. A caller that built its marker from a variable gets told rather than a green run.
  if (typeof marker === "string" && !marker.trim()) {
    throw new Error("processesMatching: an empty marker matches everything");
  }
  const hit = (command: string) =>
    typeof marker === "string" ? command.includes(marker) : marker.test(command);
  let text: string;
  try {
    const out = await new Deno.Command("ps", { args: ["-Ao", "pid=,ppid=,command="] }).output();
    text = new TextDecoder().decode(out.stdout);
  } catch {
    return []; // no `ps`: a caller that cannot look cannot assert, and says so by finding nothing
  }
  const rows: MatchedProc[] = [];
  const byParent = new Map<number, number[]>();
  for (const line of text.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const pid = Number(m[1]), ppid = Number(m[2]), command = m[3];
    const sibs = byParent.get(ppid);
    if (sibs) sibs.push(pid);
    else byParent.set(ppid, [pid]);
    // `ps` shows this scan's own `ps` and the shell that ran it; a caller's marker cannot be in them, but
    // excluding self is what the old `| grep -v grep` was for and it costs one comparison.
    if (pid !== Deno.pid && hit(command)) {
      rows.push({ pid, ppid, command, ours: false });
    }
  }
  const mine = new Set(descendantsIn(byParent, root));
  for (const r of rows) r.ours = mine.has(r.pid);
  return rows;
}

/** The same scan, rendered for an assertion message: one line per survivor, or "" when there are none. */
export function describeProcs(procs: MatchedProc[]): string {
  return procs.map((p) =>
    `pid ${p.pid} (ppid ${p.ppid}, ${p.ours ? "our descendant" : "ORPHANED"}): ${
      p.command.slice(0, 120)
    }`
  ).join("\n");
}

/**
 * A `sleep` DURATION NOTHING ON THIS MACHINE IS CURRENTLY USING, so that `sleep <n>` identifies this run.
 *
 * Where a test needs a process it can find again, the seconds are often the only place an identity can go:
 * macOS `sleep` rejects a second argument, so the marker-as-argument trick exits 1 immediately and leaves a
 * green assertion that measured nothing (`tests/rollout_batch_shell_test.ts` records that trap).
 *
 * **WHY IT CHECKS RATHER THAN JUST RANDOMISING.** Measured while writing this: two `sleep 4xxxx` processes,
 * `ppid 1`, FOUR AND A HALF HOURS OLD, were sitting on this machine — somebody's orphans from an earlier run.
 * A fixed duration collides with those by design and a random one collides ~1 in `span/step` of the time, which
 * is a flake rather than a signal. So: roll, look, roll again. The caller gets a number that is unused NOW,
 * which is the strongest claim available — a process appearing in the window between this and the test's own
 * precondition is a real problem and should fail loudly.
 *
 * @param extra also require `sleep <n+1>` .. `sleep <n+extra>` to be unused, for a script that starts several.
 */
export async function unusedSleepSeconds(
  min: number,
  span: number,
  step = 1,
  extra = 0,
): Promise<number> {
  for (let attempt = 0; attempt < 6; attempt++) {
    const n = min + Math.floor(Math.random() * span) * step;
    let free = true;
    for (let k = 0; k <= extra && free; k++) {
      free = (await processesMatching(`sleep ${n + k}`)).length === 0;
    }
    if (free) return n;
  }
  throw new Error(
    `no unused sleep duration in [${min}, ${
      min + span * step
    }) after 6 tries — something on this machine is ` +
      "sleeping for a lot of durations, and a test that cannot identify its own process cannot assert about it",
  );
}

/**
 * THE ENV FOR A CHILD WITH ITS OWN HOME — the isolation every spawn here wants, plus the one variable that
 * must NOT follow HOME into the temp directory.
 *
 * WHY. On macOS Deno keeps its module cache at `$HOME/Library/Caches/deno` (Linux: `$XDG_CACHE_HOME/deno`,
 * else `$HOME/.cache/deno`). So `env: { HOME: <tempdir> }` — correct, and the reason every spawn here does
 * it — isolates the CACHE as well, and the child recompiles the whole tree from nothing. Measured on this
 * machine with `deno run -A loom/main.ts --help`:
 *
 *     HOME=<tempdir>                              1,490 ms   16,108 files   96 MB under HOME
 *     HOME=<tempdir> DENO_DIR=<runner cache>         154 ms        1 file    0 B
 *
 * ~10x per spawn, and the files are the worse half: one run left 3,862,873 of them in a temp dir
 * (3.86M / 16,108 = 240 spawns, which is the whole suite), and the Ctrl-C that deleted them took 113.9 s —
 * `tracking:a-sync-tempdir-delete-blocks-the-quit` reached from the other end.
 *
 * SO: ONE place builds a child env, and it always carries DENO_DIR. Pass everything the child needs, HOME
 * included; what comes back is that plus the runner's real cache. `tests/child_cache_test.ts` spawns a
 * child through it and asserts nothing cache-shaped appears under the temp HOME.
 *
 * AND IT CARRIES THE BEDROCK WALL. A child INHERITS the parent's environment — `clearEnv` defaults to
 * false, and Deno 2.9.7 has no way to unset ONE key (`env: { K: undefined }` throws `serde_v8 error:
 * invalid type; expected: string, got: undefined`, measured) — so a spawn that happens while an AWS
 * window is open hands the child that window's endpoint and its fake keys, and the child keeps them
 * long after the window is over. The window LOCK cannot help: the child's environment is a COPY of
 * the parent's, taken at spawn. So the endpoint is named here, for every child: a child reaches a fake
 * server when its test says so (`childEnv({ AWS_ENDPOINT_URL_BEDROCK_RUNTIME: url })`), and otherwise it
 * reaches `AWS_WALL`, a dead loopback. The real service is not reachable from a child either way, and
 * that is the point — no test in this suite wants a child to reach it.
 */
export function childEnv(env: Record<string, string>): Record<string, string> {
  // Caller last: a test ABOUT the cache may set DENO_DIR itself, and then it means it — and a test whose
  // child must see its own fake endpoint says so here rather than inheriting one from whoever ran first.
  return {
    DENO_DIR: RUNNER_DENO_DIR,
    AWS_ENDPOINT_URL_BEDROCK_RUNTIME: AWS_WALL,
    // THE TWO KNOBS A SIBLING FILE'S TEST MOVES, each pinned to the spelling that means "no override".
    // `deno test --parallel` is ONE process with one isolate per FILE, so `Deno.env.set` in one file IS
    // the environment of every other — and a child takes a COPY at spawn, so it keeps a window long
    // after it closed. That is the same argument the endpoint above is named for.
    //   - ""  is OFF for `LOOM_PROD` (`resolveProd`, loom/flags.ts: only `"1"` enables it). It is the
    //     pin `tests/loombot_close_test.ts:98` already spells for its own children.
    //   - ""  is the SHIPPED 5s grace for `LOOM_QUIT_GRACE_MS` (`quitGraceMs()` reads "" as unset), so
    //     this pins the default without spelling the number a second time.
    // MEASURED 2026-10-17, before these two lines: with a neighbour file holding `LOOM_PROD=1` and
    // `LOOM_QUIT_GRACE_MS=250`, a child spawned through THIS function printed both of them. After:
    // neither. A test that wants a real value still gets one — the caller's keys win, above.
    LOOM_PROD: "",
    LOOM_QUIT_GRACE_MS: "",
    ...env,
  };
}

/**
 * The cache THIS process compiles into, resolved once AT IMPORT — before any test mutates HOME. Several
 * files point `Deno.env` at a temp HOME in-process (`tests/app_e2e_test.ts` and friends), and a cache dir
 * resolved after that is the temp one: exactly what this exists to avoid.
 */
export const RUNNER_DENO_DIR = denoCacheDir();

/**
 * Deno's module cache for an environment: `DENO_DIR` when the runner has it set, else the platform default.
 *
 * Parameterised on the environment and the OS because it has to be checkable for the platforms this machine
 * is NOT — a hard-coded `Library/Caches/deno` breaks the suite the day someone runs it on Linux. The answer
 * for THIS platform is checked against `deno info --json`'s `denoDir` in `tests/child_cache_test.ts`, which
 * is Deno's own word for where its cache is.
 */
export function denoCacheDir(
  env: (key: string) => string | undefined = (key) => Deno.env.get(key),
  os: typeof Deno.build.os = Deno.build.os,
): string {
  const explicit = env("DENO_DIR");
  if (explicit) return explicit;
  const home = env("HOME") ?? "";
  if (os === "darwin") return join(home, "Library", "Caches", "deno");
  if (os === "windows") return join(env("LOCALAPPDATA") ?? "", "deno");
  const xdg = env("XDG_CACHE_HOME");
  return join(xdg && xdg.length > 0 ? xdg : join(home, ".cache"), "deno");
}

/**
 * A SCRIPTED PROVIDER, CONFIGURED — the config file it lives in, plus the argv that selects it.
 *
 * A HERMETIC RUN: `--provider` names an ENTRY, so a test that wants a scripted provider writes it into the
 * `home` the child gets and names the entry. That is also what makes the child exercise the real path: it reads
 * `~/.loom/config.json`, resolves an entry, and builds the provider from it - the same three steps a
 * person's run takes.
 *
 * `name` is the entry's name, and it is ALSO written as the file's `default`, so the caller may pass the
 * returned argv or omit it entirely. The model IS the script path for kind `scripted` (the model is what
 * goes on the wire, and for this adapter the wire is a file), which is why there is no other field.
 *
 * **WRITTEN BY `writeConfig`, SO THE FILE IS THE ONE PRODUCTION WRITES.** 0600 and atomic, through the
 * same validation the panel's save goes through, so a test cannot come to depend on a shape the page
 * would refuse. A `writeTextFile` beside it would be a second writer of one format.
 *
 * SYNCHRONOUS, because a spawn helper is: `Deno.Command(...).spawn()` wants its argv now, and an `await`
 * in the middle of assembling one is how one test file ends up with two shapes of the same helper.
 *
 * **A LOOMBOT TEST IGNORES THE RETURNED ARGV.** loombot takes no `--provider` (the model is
 * configured in the panel, and the panel writes this same file), so the loombot tests call this for the
 * FILE and spawn with their own flags; `loom` still takes the name, which is what the return is for.
 */
export function scriptedProvider(
  home: string,
  script: string,
  name = "test",
  /** Anything else the ENTRY should carry: the window a model has (`maxContext`), a turn cap. */
  entry: Partial<ProviderEntry> = {},
): string[] {
  writeConfig({
    default: name,
    providers: { [name]: { protocol: "scripted", model: script, ...entry } },
  }, { home });
  return ["--provider", name];
}

/**
 * THE PROCESS TABLE, asked again until `ps` answers. A `ps` that fails under the suite's load prints nothing,
 * and an empty table read as "not in the table" turns a live pid into a killed one; `snapshotOrNull` says
 * `undefined` for "could not ask", so only a table that DID answer is returned.
 */
export async function procTable(): Promise<Proc[]> {
  let procs: Proc[] | undefined;
  await until(
    "a readable process table",
    async () => (procs = await snapshotOrNull()) !== undefined,
    () => "ps never answered with a table",
    { timeoutMs: 20_000, everyMs: 50 },
  );
  return procs!;
}
