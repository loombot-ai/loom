/**
 * The quit path is CONCURRENT ACROSS SIBLINGS and SERIAL DOWN THE TREE, and one `ps` serves all of it.
 *
 * Both halves came from `tracking:serial-shutdown-teardown`, which measured a quit as the SUM of every
 * child: 12 shell workers and 10 repls cost 560-597 ms of teardown on this machine, essentially all of it
 * one `ps -Ao pid=,ppid=` per thing being killed (~25 ms each, 22 of them).
 *
 * WHY THESE TESTS ARE STRUCTURAL AND NOT TIMED. A `--parallel` suite shares a machine with 17 other
 * modules, so an assertion on a duration flakes. What is pinned instead is the SHAPE of the event log:
 * every sibling's dispose is entered before any of them returns (concurrency), and a child's dispose has
 * RETURNED before its parent's is entered (the depth-order invariant `loom/proctree.ts` exists for — a
 * parent killed before its children can notice a child die and restart it). The two are in tension, which
 * is the point of having both: the fast wrong version of this change flattens the tree into one wave and
 * passes the first test while failing the second.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { Worker, type WorkerInit } from "../loom/worker/worker.ts";
import { descendants, descendantsIn, ProcScan, type ProcTree } from "../loom/proctree.ts";
import { Rollout } from "../loom/worker/rollout.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import type { Provider } from "../loom/providers/types.ts";
import { TEST_LIMITS } from "./rollout_fixtures.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/** How long a recorded dispose takes. Long enough that microtask scheduling cannot reorder the log,
 * short enough to be invisible in the suite; nothing below asserts on its VALUE. */
const DISPOSE_MS = 60;

/**
 * A worker that is nothing but a dispose which says when it starts and when it stops.
 *
 * Not a `ShellWorker`: this must run under `--parallel` on a busy machine with no process to reap and no
 * `ps` to wait for, so what it holds is a timer. Every event goes into ONE shared array, so the
 * assertions are about ORDER rather than about clocks.
 */
class Recorder extends Worker {
  readonly kind = "shell" as const;
  /** The scan each dispose was handed, so the plumbing can be asserted rather than assumed. */
  scanSeen?: ProcScan;
  enteredAt = -1;
  returnedAt = -1;

  constructor(init: WorkerInit, readonly events: string[], readonly ms = DISPOSE_MS) {
    super(init, "stdout");
  }

  get pid(): number | undefined {
    return undefined;
  }

  protected async dispose(scan?: ProcScan): Promise<void> {
    this.scanSeen = scan;
    this.enteredAt = performance.now();
    this.events.push("in " + this.name);
    await new Promise((r) => setTimeout(r, this.ms));
    this.events.push("out " + this.name);
    this.returnedAt = performance.now();
    this.logs.close();
  }
}

/** A child whose `stop()` REJECTS — what `allSettled` has to survive and `all` does not. */
class Breaker extends Worker {
  readonly kind = "shell" as const;
  constructor(init: WorkerInit, readonly events: string[]) {
    super(init, "stdout");
  }
  get pid(): number | undefined {
    return undefined;
  }
  override async stop(): Promise<void> {
    this.events.push("in " + this.name);
    await new Promise((r) => setTimeout(r, 5));
    this.events.push("threw " + this.name);
    this.logs.close();
    throw new Error("stop of " + this.name + " blew up");
  }
  protected dispose(): Promise<void> {
    return Promise.resolve();
  }
}

let seq = 0;

/** A worker whose log directory exists, since `LogSink` opens its file eagerly. */
async function spawnRecorder(
  dir: string,
  events: string[],
  name: string,
  parent?: Worker,
  ms = DISPOSE_MS,
): Promise<Recorder> {
  const logDir = join(dir, name);
  await Deno.mkdir(logDir, { recursive: true });
  return new Recorder(
    {
      id: "w-" + (++seq),
      name,
      workdir: dir,
      token: "t",
      parent,
      logDir,
    },
    events,
    ms,
  );
}

Deno.test("teardown: siblings are stopped TOGETHER — the second begins before the first returns", async () => {
  const dir = await scratchDir("loom-teardown-");
  try {
    const events: string[] = [];
    const root = await spawnRecorder(dir, events, "root");
    const kids = [];
    for (const name of ["k1", "k2", "k3", "k4"]) {
      kids.push(await spawnRecorder(dir, events, name, root));
    }

    await root.stop();

    // THE SHAPE: all four children enter their dispose, and only then does any of them return. A serial
    // `for (const c of children) await c.stop()` gives "in k1, out k1, in k2, ..." and fails here.
    const kidEvents = events.filter((e) => !e.endsWith("root"));
    assertEquals(
      kidEvents.slice(0, 4).filter((e) => e.startsWith("in ")).length,
      4,
      "the first four child events must all be ENTRIES — one child's teardown waited for another's:\n  " +
        events.join("\n  "),
    );
    // Same claim as intervals, which is how the brief asked for it: they OVERLAP. Not a duration
    // assertion — no bound on how long anything took, only that nobody had finished when the last began.
    const lastEntry = Math.max(...kids.map((k) => k.enteredAt));
    const firstReturn = Math.min(...kids.map((k) => k.returnedAt));
    assert(
      lastEntry < firstReturn,
      "the last child entered dispose at " + lastEntry + " and the first had already returned at " +
        firstReturn + " — these intervals do not overlap",
    );
    // And ONE scan reached every one of them, created by `stop()` since this caller passed none.
    const scans = new Set([root, ...kids].map((w) => w.scanSeen));
    assertEquals(scans.size, 1, "every dispose in one cascade must share ONE ps snapshot");
    assert([...scans][0] instanceof ProcScan);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("teardown: a child's dispose has RETURNED before its parent's begins (depth order)", async () => {
  const dir = await scratchDir("loom-teardown-");
  try {
    const events: string[] = [];
    // root -> two mids in parallel, each with two leaves. Three depths, so "flatten it into one
    // allSettled" is visible here and nowhere else.
    const root = await spawnRecorder(dir, events, "root");
    const tree: Record<string, Recorder> = { root };
    for (const mid of ["m1", "m2"]) {
      tree[mid] = await spawnRecorder(dir, events, mid, root);
      for (const leaf of [mid + "a", mid + "b"]) {
        tree[leaf] = await spawnRecorder(dir, events, leaf, tree[mid]);
      }
    }

    await root.stop();

    const at = (e: string) => {
      const i = events.indexOf(e);
      assert(i >= 0, "missing event " + e + " in:\n  " + events.join("\n  "));
      return i;
    };
    for (
      const [parent, child] of [
        ["root", "m1"],
        ["root", "m2"],
        ["m1", "m1a"],
        ["m1", "m1b"],
        ["m2", "m2a"],
        ["m2", "m2b"],
      ]
    ) {
      assert(
        at("out " + child) < at("in " + parent),
        child + " was still being disposed when " + parent +
          " started — a parent must never be killed " +
          "before its descendants (loom/proctree.ts):\n  " + events.join("\n  "),
      );
      // The clocks agree with the log, so a reordered push cannot hide a real race.
      assert(
        tree[child].returnedAt <= tree[parent].enteredAt,
        "clock order disagrees for " + child,
      );
    }
    // Cousins at one depth still go together — the parallelism is not lost by being nested.
    assert(
      tree["m1a"].enteredAt < Math.min(tree["m1b"].returnedAt, tree["m2a"].returnedAt),
      "leaves of different parents did not overlap:\n  " + events.join("\n  "),
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("teardown: a child whose stop REJECTS does not abandon its siblings, and is reported", async () => {
  const dir = await scratchDir("loom-teardown-");
  const errs: string[] = [];
  const realError = console.error;
  console.error = (...args: unknown[]) => errs.push(args.map(String).join(" "));
  try {
    const events: string[] = [];
    const root = await spawnRecorder(dir, events, "root");
    await Deno.mkdir(join(dir, "bad"), { recursive: true });
    new Breaker({
      id: "w-bad",
      name: "bad",
      workdir: dir,
      token: "t",
      parent: root,
      logDir: join(dir, "bad"),
    }, events);
    const ok = await spawnRecorder(dir, events, "ok", root, 10);

    // Does not reject: `Promise.all` here would propagate the child's error and skip everything after it.
    await root.stop();

    assert(ok.returnedAt > 0, "the surviving sibling was never disposed: " + events.join(", "));
    assert(root.returnedAt > 0, "the parent never disposed itself: " + events.join(", "));
    assertEquals(root.status, "stopped");
    // REPORTED, not swallowed: allSettled's default is silence, which is why settleAll exists.
    assertEquals(errs.length, 1, "expected exactly one report, got: " + JSON.stringify(errs));
    assertStringIncludes(errs[0], "stopping the children of root");
    assertStringIncludes(errs[0], "stop of bad blew up");
  } finally {
    console.error = realError;
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("teardown: Rollout.close stops one DEPTH at a time, deepest first", async () => {
  // The loop that a quit actually spends its time in. `Session.close()` reaches every live worker
  // through here, not through the root's cascade — the shell workers of a session are stopped from this
  // list — so parallelising `Worker.stop()` alone would have left the wall clock exactly where it was.
  const dir = await scratchDir("loom-teardown-");
  try {
    const provider = {
      attachmentLimits: TEST_LIMITS,
      generate: () => Promise.reject(new Error("never called")),
    } as unknown as Provider;
    const rollout = new Rollout({
      task: "",
      workdir: dir,
      logDir: join(dir, "logs"),
      provider,
      maxContext: DEFAULT_MAX_CONTEXT,
      mode: "interactive",
    });
    const events: string[] = [];
    const root = await spawnRecorder(dir, events, "r");
    const kids = [];
    for (const name of ["s1", "s2", "s3"]) kids.push(await spawnRecorder(dir, events, name, root));
    // Registered in the order a run produces: parent first, then its children.
    for (const w of [root, ...kids]) rollout.workers.set(w.id, w);

    await rollout.close();

    const first = events.slice(0, 3);
    assertEquals(
      first.filter((e) => e.startsWith("in ")).length,
      3,
      "the three depth-1 workers must be entered together: " + events.join(", "),
    );
    assert(
      events.indexOf("in r") > events.lastIndexOf("out s3"),
      "the parent was stopped before its depth-1 children finished: " + events.join(", "),
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("proctree: one ProcScan is ONE ps, however many walkers share it", async () => {
  const scan = new ProcScan();
  assertEquals(
    scan.scans,
    0,
    "a scan nobody asked must not have run ps — teardowns that need none pay none",
  );
  const [mine, init] = await Promise.all([descendants(Deno.pid, scan), descendants(1, scan)]);
  assertEquals(scan.scans, 1, "two concurrent walks of one scan must share a single ps");
  await descendants(Deno.pid, scan);
  assertEquals(scan.scans, 1, "a later walk must reuse the snapshot, not take another");
  // pid 1 is the ancestor of everything on a POSIX box, so it sees this process; a nonexistent pid sees
  // nothing. Both come out of the SAME snapshot, which is the property being pinned.
  assert(init.includes(Deno.pid), "the snapshot does not contain this process");
  assertEquals(mine.includes(Deno.pid), false);
  assertEquals(await descendants(0x7fffffff, scan), []);
});

Deno.test("proctree: a shared snapshot still yields DEEPEST FIRST", () => {
  // The order is the whole reason the walk exists (loom/proctree.ts): kill a parent first and it can
  // notice a child die and restart it. Sharing one snapshot must not change what each walk returns.
  const tree: ProcTree = new Map([
    [10, [20, 30]],
    [20, [40]],
    [40, [50]],
  ]);
  const got = descendantsIn(tree, 10);
  assertEquals(got, [50, 40, 20, 30]);
  // Stated as the invariant rather than as one expected array, so a legal reordering of siblings is
  // allowed and an illegal parent-before-child is not.
  for (const [parent, kids] of tree) {
    for (const kid of kids) {
      if (parent === 10) continue; // 10 is the root being walked and is not in the list
      assert(
        got.indexOf(kid) < got.indexOf(parent),
        kid + " must be killed before its parent " + parent,
      );
    }
  }
});

Deno.test("purging the same worker TWICE at once does not drop a sibling from the tree", async () => {
  // `purge` removed its target with `kids.splice(kids.indexOf(v), 1)`. Two purges of one worker racing
  // (two repls both stopping it) both awaited the stop, then both spliced: the second found nothing,
  // `indexOf` said -1, and `splice(-1, 1)` removed the LAST child — a sibling still running, now out of
  // `children`, so out of `procSpent`, out of `help(workers)`, and out of its parent's stop cascade.
  // Measured before the fix: children [a, b] -> [], with b still `running`.
  // MUTANT: restore the unguarded splice. `b` disappears.
  const workdir = await scratchDir("loom-purge-twice-");
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "",
    workdir,
    logDir: join(workdir, "logs"),
    provider: {
      attachmentLimits: TEST_LIMITS,
      generate: () => new Promise(() => {}),
    } as unknown as Provider,
    mode: "interactive",
    maxProcesses: 10,
  });
  try {
    const root = rollout.start();
    const a = await rollout.spawn({ kind: "shell", cmd: "sleep 30", name: "a" }, root);
    const b = await rollout.spawn({ kind: "shell", cmd: "sleep 30", name: "b" }, root);
    await Promise.all([rollout.purge(a), rollout.purge(a)]);
    assertEquals(root.children.map((c) => c.name), ["b"], "only the purged worker leaves the tree");
    assertEquals(b.status, "running");
  } finally {
    await rollout.close();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
