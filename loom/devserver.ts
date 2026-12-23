/**
 * STOP A DEV SERVER AS A TREE, AND PROVE THE PORT IS FREE — the one rule both hand-run rigs in this repo
 * (`tools/account_e2e.ts`, `relay/peer/dev_check.ts`) need and neither had.
 *
 * WHY A TREE AND NOT ONE PID, MEASURED 2026-11-08. `wrangler dev` is not one process: it is a `node`
 * supervisor, an `esbuild`, and the `workerd` that actually binds the port. Killing the `workerd` frees
 * nothing for more than a moment — its `node` parent immediately starts ANOTHER one on the same port, so
 * the rig's teardown looked successful while 8787 was still bound, twice. Only ending all three together
 * freed it, and the port that nobody could free is the documented trap that turns `deno task check` red
 * on the next run of a DIFFERENT suite (the workerd answering from a stale `--persist-to` is the other
 * half of that trap; `tools/account_e2e.ts`'s header has it).
 *
 * WHY THE ORDER IS PARENTS FIRST, which is the OPPOSITE of `loom/proctree.ts` and is deliberate. There,
 * deepest-first is right for the reason that file gives: a parent that is still alive can notice a child
 * dying and react — reopening a window, restarting a shell. Here that reaction IS the bug: the reacting
 * parent is a `node` supervisor that respawns the workerd on the port. So the supervisor is signalled
 * FIRST, in the same round as its children (one `ps`, one pass, no window in which it is the only one
 * left), and the SIGKILL escalation repeats the walk because a respawned child is a NEW pid with a NEW
 * parent — the tree has to be re-read, never remembered.
 *
 * AND IT ENDS WITH THE PORT, NOT WITH THE SIGNALS. A kill is only done when nothing of the tree is left
 * AND — when a port was given — something can be connected to nothing on it. "I sent SIGTERM" is how the
 * 8787 trap was reported as fixed while it was still bound.
 *
 * THE MARKET IS ARGV, NEVER A NAME, for the reason `loom/doctor.ts` gives (rule 2): on a shared machine a
 * process named `node` is everybody's. `marker` is what a caller passes — the rig's own `--persist-to`
 * directory, which is under a per-run temp dir — and it is only used to CATCH tree members that have been
 * reparented (a workerd whose supervisor already died is nobody's descendant), never on its own.
 */

/** A row of `ps`: what `stopDevServer` reads the tree out of. */
type Row = { pid: number; ppid: number; command: string };

/** Every process on the machine, or `null` when there is no `ps` to ask. */
async function rows(): Promise<Row[] | null> {
  try {
    const out = await new Deno.Command("ps", {
      args: ["-Ao", "pid=,ppid=,command="],
      stdin: "null",
      stdout: "piped",
      stderr: "null",
    }).output();
    const parsed: Row[] = [];
    for (const line of new TextDecoder().decode(out.stdout).split("\n")) {
      const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
      if (m) parsed.push({ pid: Number(m[1]), ppid: Number(m[2]), command: m[3] });
    }
    return parsed;
  } catch {
    return null; // no `ps`: the caller's direct kill is all there is, and the port check says so
  }
}

/** `root`'s descendants inside one snapshot, PARENTS FIRST (breadth-first), `root` included. */
function treeOf(all: readonly Row[], root: number): number[] {
  const kids = new Map<number, number[]>();
  for (const row of all) {
    const sibs = kids.get(row.ppid);
    if (sibs) sibs.push(row.pid);
    else kids.set(row.ppid, [row.pid]);
  }
  const order: number[] = [root];
  for (let at = 0; at < order.length; at++) {
    for (const kid of kids.get(order[at]) ?? []) order.push(kid);
  }
  return order;
}

/** Nothing answers on this port. A port that ANSWERS is the trap, so this is a reading and not a promise. */
export async function portFree(port: number): Promise<boolean> {
  try {
    const conn = await Deno.connect({ hostname: "127.0.0.1", port });
    conn.close();
    return false;
  } catch {
    return true; // refused, or nothing listening: either way this port is not answering
  }
}

/** The same reading, repeated: a freed port can take a moment to stop answering. */
export async function portFreeWithin(port: number, seconds: number): Promise<boolean> {
  const deadline = Date.now() + seconds * 1000;
  // A POLL, AND WHY NO EVENT REPLACES IT: the OS sends no notification when a listener closes, so a refused connect
  // is the only reading there is.
  do {
    if (await portFree(port)) return true;
    await new Promise((r) => setTimeout(r, 250));
  } while (Date.now() < deadline);
  return false;
}

export type StopResult = {
  /** Every pid that was signalled, parents first, in the order they were sent to. */
  killed: number[];
  /** The port answers nothing now. `undefined` when the caller gave no port to prove. */
  portFree?: boolean;
  /** Rounds it took: 1 when SIGTERM was enough, more when the SIGKILL escalation was needed. */
  rounds: number;
};

/**
 * Stop `pid` and everything below it, then prove `port` is free.
 *
 * `marker` is optional and only widens the set to a tree member that has been REPARENTED — the workerd of
 * a supervisor that died first. Every candidate is re-read from `ps` in each round, so a respawn can never
 * be a pid this function merely remembers.
 */
export async function stopDevServer(
  opts: {
    pid: number;
    port?: number;
    marker?: string;
    /** How long SIGTERM is given before SIGKILL. Measured teardowns here answer in well under this. */
    graceMs?: number;
    /** How long the whole stop may take before the caller is told it did not finish. */
    withinMs?: number;
  },
): Promise<StopResult> {
  const graceMs = opts.graceMs ?? 3000;
  const withinMs = opts.withinMs ?? 20000;
  const killed: number[] = [];
  const deadline = Date.now() + withinMs;
  const marker = opts.marker !== undefined && opts.marker !== "" ? opts.marker : undefined;
  let rounds = 0;
  let phase: "term" | "kill" = "term";
  let silent = 0;
  let portIsFree: boolean | undefined = opts.port === undefined ? undefined : false;

  // A POLL, AND WHY NO EVENT REPLACES IT: the tree is known here only as pids (the root arrives as a number; its
  // descendants and reparented members are no child of this process), and Deno reports an exit only through the
  // `ChildProcess` that spawned it, so an exit and a respawn are seen only in a fresh `ps`, the port only by a connect.
  while (Date.now() < deadline) {
    rounds++;
    const all = await rows() ?? [];
    const targets = new Set<number>();
    for (const pid of treeOf(all, opts.pid)) targets.add(pid);
    // A REPARENTED MEMBER is nobody's descendant any more — a workerd whose supervisor died first, or a
    // child forked in the instant before the supervisor was signalled — and it may still hold the port.
    if (marker !== undefined) {
      for (const row of all) if (row.command.includes(marker)) targets.add(row.pid);
    }
    targets.delete(Deno.pid); // never this process, whatever the walk says
    // AND ONLY WHAT IS STILL THERE. `treeOf` hands back the root whether or not it exists — it is a
    // walk over a snapshot, not a liveness test — so an un-filtered set would keep a dead pid alive
    // forever and this loop would spin to its bound while the port was already free.
    for (const pid of [...targets]) {
      if (!all.some((row) => row.pid === pid)) targets.delete(pid);
    }

    if (targets.size === 0) {
      if (opts.port === undefined) {
        portIsFree = undefined;
        break;
      }
      // THE PORT IS THE VERDICT, AND ONE READING IS NOT ENOUGH. A child forked just before its supervisor
      // was signalled spends the next ~250 ms loading before it binds — measured, and the reading that
      // said "free" landed inside that window while the port came back behind it. So this asks twice, a
      // beat apart, and re-walks in between.
      if (!await portFree(opts.port)) {
        silent = 0;
        await new Promise((r) => setTimeout(r, 200));
        continue;
      }
      if (++silent >= 2) {
        portIsFree = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 300));
      continue;
    }
    silent = 0;

    // PARENTS FIRST: the supervisor must not be left alive for even one round beside a child it can
    // respawn. The set is the whole tree from ONE `ps`, so there is no window in which it is alone.
    for (const pid of targets) {
      try {
        Deno.kill(pid, phase === "term" ? "SIGTERM" : "SIGKILL");
        killed.push(pid);
      } catch { /* already gone */ }
    }
    if (phase === "term") {
      // SIGTERM gets its grace, then the walk is repeated — a respawn is a NEW pid and must be re-read. The grace
      // ends early on a `ps` that no longer lists them, for the same reason as the loop: no exit event reaches here.
      const graceEnd = Date.now() + graceMs;
      while (Date.now() < graceEnd) {
        const now = await rows() ?? [];
        if (![...targets].some((pid) => now.some((r) => r.pid === pid))) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      phase = "kill";
    } else {
      await new Promise((r) => setTimeout(r, 150));
    }
  }

  if (opts.port !== undefined) portIsFree = await portFreeWithin(opts.port, 3);
  return { killed, portFree: portIsFree, rounds };
}
