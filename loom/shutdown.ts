/**
 * WHAT A SHUTDOWN KILLED, said ONCE — the record a human needs when they hit Ctrl-C.
 *
 * Xiaohu, 2026-09-24: "when we stop loombot, can we log what is being terminated to the screen to give more
 * visibility what is going on?" Before this a quit was SILENT unless something failed — `settleAll` reports
 * rejections and nothing else — so a person who stopped a daemon with a wedged sub-agent could not tell
 * whether it was being killed or being waited on.
 *
 * **WHY NOTHING PRINTS FROM INSIDE `stop()`.** Teardown is parallel across siblings (see
 * `worker/worker.ts` and `worker/rollout.ts`), so line-at-a-time logging interleaves into noise AND the
 * interleaving is nondeterministic, which makes it untestable. So each kill site RECORDS — a cheap
 * object push, no `ps`, no await — and the tree is rendered once, in a deterministic order, when the
 * cascade has settled. One line goes out first, before any of it, because the first thing a person needs
 * is "it heard me, and this will take a moment".
 *
 * **HOW A RECORDER REACHES A KILL SITE.** It rides on the `ProcScan` that is already threaded through
 * every one of them (`proctree.ts`): one shared `ps` snapshot per cascade, created at the top of the
 * quit. Nothing gains a parameter, no call order changes, and a `stopWorker()` that makes its own scan
 * carries no recorder and so records nothing — which is right, that is not a shutdown.
 *
 * **THIS FILE MUST NOT BE ABLE TO BREAK A TEARDOWN.** loombot is often started detached, where stdout and
 * stderr are closed pipes and a write throws EPIPE (or `BadResource` on a handle someone closed). A throw
 * out of teardown is the exact bug `settleAll` exists to prevent, so every write is wrapped per SINK and
 * a failing sink is counted rather than thrown — and there is more than one sink, so the record survives
 * in the daemon log when the terminal does not.
 *
 * **TRUTHFULNESS OVER TIDINESS.** This output exists to be believed by someone hunting a leftover
 * process, so it distinguishes "killed" from "already gone" (the pid was not in the snapshot) from
 * "signalled" (we sent SIGKILL and had no snapshot to check against) from "did not settle" (the entry was
 * still open when the report was rendered). It never claims a kill it cannot support.
 */
import { dirname } from "@std/path";

/** What can be torn down. Also the ORDER kinds are listed in, which is half of the determinism. */
type ShutdownKind = "run" | "agent" | "repl" | "shell" | "mcp";

const RANK: Record<ShutdownKind, number> = { run: 0, agent: 1, repl: 2, shell: 3, mcp: 4 };

const NOUN: Record<ShutdownKind, [string, string]> = {
  run: ["run", "runs"],
  agent: ["agent", "agents"],
  repl: ["repl", "repls"],
  shell: ["shell worker", "shell workers"],
  mcp: ["MCP server", "MCP servers"],
};

/**
 * How one thing ended. `already gone` and `signalled` are the two that exist for honesty:
 * a process missing from the shared `ps` snapshot was dead before we signalled it, and a kill with no
 * snapshot to consult cannot be reported as either.
 */
type Ending = "killed" | "already gone" | "signalled" | "no process" | "closed" | "failed";

interface EntryInit {
  kind: ShutdownKind;
  /** Unique within the run: a worker id, or `<worker id>/<name>` for a repl or a server. */
  id: string;
  name: string;
  /** The id of whatever owns me. An unknown one is attached to the run, never dropped. */
  parent?: string;
  /** The pid about to be signalled, read BEFORE the kill — after it the child may be reaped. */
  pid?: number;
}

/** What the kill site knows once it is done. */
interface Done {
  ending: Ending;
  pid?: number;
  /** Descendants SIGKILLed with it — a COUNT, because 40 pids is not 40 lines of terminal. */
  procs?: number;
  /**
   * Killed by PROCESS GROUP (`loom/proctree.ts` `killGroup`): everything still in the pid's group went with
   * it. There is no count, deliberately — counting the members is the `ps` the group kill exists to skip —
   * so the line says "and its process group" and the totals count the leader alone.
   */
  group?: boolean;
  note?: string;
}

interface Pending {
  /** Idempotent: the last word wins, and a second call cannot add a line. */
  done(d: Done): void;
  /**
   * Start timing a named stretch of THIS entry's own teardown; the returned function ends it.
   *
   * What it buys is the WHERE. `run loom — closed in 36.3s` says a quit was slow and leaves a person to
   * ask which part of it was; `— workers 0.1s, temp dir 36.2s` answers that on the same line, including
   * in the INTERIM tree, where the phase is still running and is the only thing on screen that says where
   * the quit is stuck while it is still stuck (`tracking:a-sync-tempdir-delete-blocks-the-quit`).
   *
   * The ender takes an optional `gaveUp` — a phase whose work was ABANDONED rather than finished, and what
   * that left behind — or `handedOff`, for work something outside this process finishes. See `PhaseEnd`.
   *
   * `opts.announce` ALSO prints one line the moment this phase OPENS, which is the only way the order of two
   * phases is a fact while the quit is still running: the interim tree can say where a quit is stuck only if
   * a stall timer happens to fire inside the phase, and a phase under `PHASE_FLOOR_MS` is not named there at
   * all — so what the tree says about the order depends on the machine. See `PhaseOpts`.
   */
  phase(name: string, opts?: PhaseOpts): (end?: PhaseEnd) => void;
}

/**
 * What a phase declares about itself as it opens. See `Pending.phase`.
 */
export interface PhaseOpts {
  /**
   * Print one line the moment this phase OPENS — before its work starts, so the line is evidence of a phase
   * that is RUNNING, and never a summary of one that ended.
   *
   * Opt-in, for the reason `PHASE_FLOOR_MS` exists: a phase that every quit has and almost every quit
   * finishes in 3ms is noise. So the declaration has to earn its line:
   *
   * - `workers` does NOT announce itself. The kill wave is already announced, by the opening line —
   *   "SIGKILL, deepest first" IS the workers phase — and a second line saying it began would be a line that
   *   says nothing on every single quit.
   * - `temp dir` DOES. It runs after every kill is already done, it is the last thing a quit does, and until
   *   now a person got no word about it at all until it was over — or until a stall printed a tree that might
   *   be naming something else entirely.
   */
  announce?: boolean;
}

/**
 * A phase that STOPPED WITHOUT FINISHING — abandoned, or handed to something outside this process.
 *
 * Optional work gets a budget (`TMP_REMOVE_MS`, `loom/tmpdir.ts`) and the quit stops waiting when it runs
 * out. A report that then said `temp dir 1.0s` and nothing else would imply a success it cannot support,
 * which is the one thing this file refuses to do. So a phase ends in one of two ways and says which:
 *
 * GAVE UP — the work is still on disk and `gaveUp` names it. A PATH, always: a leftover a person can
 * `rm -rf` is a note, and one they cannot find is a leak.
 *
 * HANDED OFF — the work left this process and something else finishes it (`handedOff`). That is what a
 * temp dir too big for any budget a quit can afford does now: a background `rm -rf`, not a leftover.
 */
interface PhaseEnd {
  /** What was left behind, in the words the report prints — a path, plus what to do with it. */
  gaveUp?: string;
  /** What took the work over, in the words the report prints. Never set together with `gaveUp`. */
  handedOff?: string;
}

/**
 * One measured stretch of a teardown. `ms` is absent while it is still running, and the renderer shows
 * the live elapsed for that case rather than nothing.
 */
export interface Phase {
  name: string;
  startedAt: number;
  ms?: number;
  /** Set when the work was abandoned at its budget: what is still there. See `PhaseEnd`. */
  gaveUp?: string;
  /** Set when the work was passed to whatever finishes it after this process: what took it over. */
  handedOff?: string;
}

/**
 * A phase this short is NOT named on the line.
 *
 * Every teardown has phases and almost all of them are instant; a line that lists `temp dir 3ms` every
 * time is noise, and noise is what teaches a reader to skim the one line that matters.
 */
export const PHASE_FLOOR_MS = 50;

/**
 * `run loom — temp dir started`: a phase's BOUNDARY, in the same voice and with the same prefix as the line
 * the phase will end up on (`run loom — closed in 0.8s — temp dir 0.8s`), so a reader can put the two
 * together and a `grep` for the run's name finds both. No indent: a boundary is an EVENT, not a tree node.
 */
function phaseStartLine(e: Entry, p: Phase): string {
  return NOUN[e.kind][0] + " " + e.name + " — " + p.name + " started";
}

/** What a kill site is handed. Tiny on purpose: a site should not be able to print, only to record. */
export interface ShutdownRecorder {
  begin(e: EntryInit): Pending;
  /**
   * Time a stretch of the OWNER's own teardown — it lands on the RUN line, not on a child's.
   *
   * Optional, so a kill site does not have to care which kind of recorder it was handed: a `loose()`
   * recorder is not a run and has no line of its own to put a phase on, and the call is then a no-op.
   */
  phase?(name: string, opts?: PhaseOpts): (end?: PhaseEnd) => void;
}

/** What is ABOUT to be torn down, counted before the cascade starts. */
export interface Inventory {
  runs: number;
  agents: number;
  repls: number;
  shells: number;
  mcp: number;
}

export function emptyInventory(): Inventory {
  return { runs: 0, agents: 0, repls: 0, shells: 0, mcp: 0 };
}

export function plusInventory(a: Inventory, b: Inventory): Inventory {
  return {
    runs: a.runs + b.runs,
    agents: a.agents + b.agents,
    repls: a.repls + b.repls,
    shells: a.shells + b.shells,
    mcp: a.mcp + b.mcp,
  };
}

function count(n: number, kind: ShutdownKind): string {
  return n + " " + NOUN[kind][n === 1 ? 0 : 1];
}

function procCount(n: number): string {
  return n + (n === 1 ? " process" : " processes");
}

/** Every kind, zeros included: a count that is missing reads as a count nobody took. */
function phrase(inv: Inventory): string {
  return [
    count(inv.runs, "run"),
    count(inv.agents, "agent"),
    count(inv.repls, "repl"),
    count(inv.shells, "shell"),
    count(inv.mcp, "mcp"),
  ].join(", ");
}

/**
 * The line that goes out BEFORE anything is killed.
 *
 * An idle daemon gets a different sentence, because the ordinary one would promise a SIGKILL that is not
 * coming: five zeros and a threat is exactly the output that teaches a reader to stop believing this line.
 */
export function openingLine(inv: Inventory): string {
  const total = inv.runs + inv.agents + inv.repls + inv.shells + inv.mcp;
  if (total === 0) return "stopping — nothing open, no processes to kill";
  return "stopping " + phrase(inv) + " — SIGKILL, deepest first";
}

/** ms under a second, seconds above it: a teardown is 30ms and a wedged one is 6.0s. */
function took(ms: number): string {
  const v = Math.max(0, Math.round(ms));
  return v < 1000 ? v + "ms" : (v / 1000).toFixed(1) + "s";
}

/**
 * How something ended, from the two facts a kill site has: did it have a pid, and was it alive just before
 * we signalled it — a signal 0 to its process group, at the kill sites that kill by group (a repl, a shell
 * worker, an MCP server), or the shared `ps` snapshot where something still walks.
 *
 * `sawAlive === undefined` is "there is no snapshot", which happens when nothing in the teardown needed a
 * descendant walk. It reports `signalled` — we sent SIGKILL, and cannot claim it was alive to receive it.
 */
export function endingFor(pid: number | undefined, sawAlive: boolean | undefined): Ending {
  if (pid === undefined) return "no process";
  if (sawAlive === false) return "already gone";
  if (sawAlive === true) return "killed";
  return "signalled";
}

interface Entry extends EntryInit {
  run: string;
  seq: number;
  startedAt: number;
  ending?: Ending;
  ms?: number;
  phases?: Phase[];
  procs: number;
  group?: boolean;
  note?: string;
}

/** More siblings of ONE kind than this, and they are summarised as a group instead of a line each. */
const COLLAPSE_OVER = 6;

/**
 * The record, and the only thing that renders it.
 *
 * `now` is injectable so a test can pin a duration; nothing else in here reads a clock.
 */
export class ShutdownReport {
  readonly startedAt: number;
  #entries = new Map<string, Entry>();
  #seq = 0;

  constructor(private now: () => number = () => performance.now()) {
    this.startedAt = this.now();
  }

  /**
   * Called with a RENDERED LINE the moment an announceable phase opens — see `PhaseOpts.announce`.
   *
   * Set by `announceShutdown`, because a phase site records and never prints (that is the whole point of
   * `ShutdownRecorder`). Read it as the COUNTERPART of the stall timer rather than a second timer: a boundary
   * fires by construction, so the order of the phases is a fact at any speed, while the interim tree is a
   * snapshot the clock decided to take and can name the wrong phase — or, under `PHASE_FLOOR_MS`, no phase.
   */
  onPhase?: (line: string) => void;

  /**
   * A recorder for one run, plus the run node the tree hangs off.
   *
   * Run-scoped rather than one ambient recorder, because ids (`w-1`, `default`) are only unique inside a
   * run and loombot closes several: two runs sharing one namespace would graft one run's repls onto
   * another's agent.
   */
  run(id: string, name: string): RunRecord {
    const pending = this.#add({ kind: "run", id, name }, id);
    return new RunRecord(this, id, pending);
  }

  /** A recorder that is not inside a run — a bare `Rollout` teardown, which the suite is full of. */
  loose(runId = "-"): ShutdownRecorder {
    return { begin: (e) => this.#add(e, runId) };
  }

  #add(init: EntryInit, run: string): Pending {
    const key = run + "|" + init.id;
    let e = this.#entries.get(key);
    if (!e) {
      e = { ...init, run, seq: this.#seq++, startedAt: this.now(), procs: 0 };
      this.#entries.set(key, e);
    } else if (e.pid === undefined && init.pid !== undefined) {
      e.pid = init.pid;
    }
    const entry = e;
    return {
      phase: (name: string, opts?: PhaseOpts) => {
        const p: Phase = { name, startedAt: this.now() };
        (entry.phases ??= []).push(p);
        // AT THE BOUNDARY, and before the work: a line emitted after the phase returned would be evidence of
        // nothing, and this one is the evidence that the phase has BEGUN.
        if (opts?.announce) this.onPhase?.(phaseStartLine(entry, p));
        // `??=`, so a phase ended twice keeps its FIRST duration — the same idempotence `done` has, for
        // the same reason: a teardown that retries must not be able to inflate its own report.
        return (end?: PhaseEnd) => {
          p.ms ??= this.now() - p.startedAt;
          if (end?.gaveUp !== undefined) p.gaveUp ??= end.gaveUp;
          if (end?.handedOff !== undefined) p.handedOff ??= end.handedOff;
        };
      },
      done: (d: Done) => {
        entry.ending = d.ending;
        entry.ms = this.now() - entry.startedAt;
        if (d.pid !== undefined) entry.pid = d.pid;
        if (d.procs !== undefined) entry.procs = d.procs;
        if (d.group) entry.group = true;
        if (d.note !== undefined) entry.note = d.note;
      },
    };
  }

  /** Everything recorded, in the order it was recorded. For tests and for a caller that wants JSON. */
  get entries(): readonly Readonly<Entry>[] {
    return [...this.#entries.values()];
  }

  /** One line per thing, deepest structure indented. Safe to call while entries are still open. */
  render(): string[] {
    const lines: string[] = [];
    const byRun = new Map<string, Entry[]>();
    for (const e of this.#entries.values()) {
      const at = byRun.get(e.run);
      if (at) at.push(e);
      else byRun.set(e.run, [e]);
    }
    for (const runId of [...byRun.keys()].sort()) {
      const all = byRun.get(runId)!;
      const ids = new Set(all.map((e) => e.id));
      const kids = new Map<string, Entry[]>();
      const roots: Entry[] = [];
      const runNode = all.find((e) => e.kind === "run");
      for (const e of all) {
        if (e === runNode) continue;
        // An unknown parent is attached to the run rather than dropped: an entry that vanished from the
        // tree would be exactly the leftover process this output exists to expose.
        const parent = e.parent && e.parent !== e.id && ids.has(e.parent) ? e.parent : undefined;
        if (parent === undefined && !runNode) roots.push(e);
        else {
          const key = parent ?? runNode!.id;
          const at = kids.get(key);
          if (at) at.push(e);
          else kids.set(key, [e]);
        }
      }
      if (runNode) {
        lines.push(this.#line(runNode, 0));
        this.#emit(lines, kids, runNode.id, 1);
      } else {
        this.#group(lines, kids, roots, 0);
      }
    }
    return lines;
  }

  #emit(lines: string[], kids: Map<string, Entry[]>, id: string, depth: number): void {
    this.#group(lines, kids, kids.get(id) ?? [], depth);
  }

  /** Siblings, in one deterministic order: kind, then name, then id. */
  #group(lines: string[], kids: Map<string, Entry[]>, group: Entry[], depth: number): void {
    const sorted = [...group].sort((a, b) =>
      RANK[a.kind] - RANK[b.kind] || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    );
    let i = 0;
    while (i < sorted.length) {
      const kind = sorted[i].kind;
      let j = i;
      while (j < sorted.length && sorted[j].kind === kind) j++;
      const same = sorted.slice(i, j);
      const childless = same.every((e) => (kids.get(e.id) ?? []).length === 0);
      // A 40-process run must not be 40 lines. Only ever collapsed when none of them has children, so
      // collapsing can shorten the report but never hide structure.
      if (same.length > COLLAPSE_OVER && childless) {
        lines.push(this.#summaryLine(same, depth));
      } else {
        for (const e of same) {
          lines.push(this.#line(e, depth));
          this.#emit(lines, kids, e.id, depth + 1);
        }
      }
      i = j;
    }
  }

  /** One thing, one line: what it was and how it ended, then where its time went. */
  #line(e: Entry, depth: number): string {
    return this.#body(e, depth) + this.#phases(e);
  }

  /**
   * ` — workers 0.1s, temp dir 36.2s`, or "" when nothing in there cost enough to name.
   *
   * Appended to the line the phases belong to rather than given lines of its own: a shutdown report that
   * grows a sub-tree per entry stops fitting on a screen, which is the constraint `COLLAPSE_OVER` exists
   * for. A phase still running is named with `so far`, because the interim tree is exactly when a person
   * wants to know what is taking the time.
   */
  #phases(e: Entry): string {
    const named = (e.phases ?? [])
      .map((p) => ({ p, ms: p.ms ?? this.now() - p.startedAt }))
      // A phase that did not finish cleanly is named however short it was: the floor exists to hide phases
      // nobody needs to know about, and one that gave the work away is the opposite of that.
      .filter(({ p, ms }) =>
        ms >= PHASE_FLOOR_MS || p.gaveUp !== undefined || p.handedOff !== undefined
      )
      .map(({ p, ms }) =>
        p.name + " " + took(ms) +
        (p.ms === undefined
          ? " so far"
          : p.handedOff !== undefined
          ? " handed off — " + p.handedOff
          : p.gaveUp === undefined
          ? ""
          : " GAVE UP — left behind " + p.gaveUp)
      );
    return named.length === 0 ? "" : " — " + named.join(", ");
  }

  /**
   * The ENDING decides the wording, because "already gone in 0ms" reads as a duration for something that
   * never happened. Each ending says only what it can support.
   */
  #body(e: Entry, depth: number): string {
    const head = "  ".repeat(depth) + NOUN[e.kind][0] + " " + e.name;
    const pid = e.pid === undefined ? "" : " pid " + e.pid +
      (e.procs > 0 ? " (+" + e.procs + (e.procs === 1 ? " proc" : " procs") + ")" : "");
    if (e.ending === undefined) {
      return head + " —" + pid + " DID NOT SETTLE (still stopping after " +
        took(this.now() - e.startedAt) + ")";
    }
    switch (e.ending) {
      case "killed":
        return head + " —" + pid + (e.group ? " and its process group" : "") + " killed in " +
          took(e.ms ?? 0);
      case "already gone":
        return head + " —" + pid + " already gone before the kill — nothing to do";
      case "no process":
        return head + " — no process to kill";
      case "signalled":
        return head + " —" + pid + " signalled in " + took(e.ms ?? 0) +
          " (no ps snapshot: cannot confirm it was alive)";
      case "failed":
        return head + " —" + pid + " FAILED to stop: " + (e.note ?? "unknown") + ", after " +
          took(e.ms ?? 0);
      default:
        return head + " — closed in " + took(e.ms ?? 0);
    }
  }

  #summaryLine(same: Entry[], depth: number): string {
    const killed = same.filter((e) => e.ending === "killed");
    const procs = killed.reduce((n, e) => n + 1 + e.procs, 0);
    const gone = same.filter((e) => e.ending === "already gone").length;
    const open = same.filter((e) => e.ending === undefined).length;
    const ms = Math.max(...same.map((e) => e.ms ?? (this.now() - e.startedAt)));
    const parts = [killed.length + " killed (" + procCount(procs) + ")"];
    if (gone) parts.push(gone + " already gone");
    if (open) parts.push(open + " DID NOT SETTLE");
    return "  ".repeat(depth) + count(same.length, same[0].kind) + " — " + parts.join(", ") +
      ", in " + took(ms);
  }

  /** Counts OF THE LINES ABOVE, not of the inventory: what actually happened is the truthful number. */
  tally(): Inventory & { processes: number; gone: number; open: number } {
    const inv = emptyInventory();
    let processes = 0, gone = 0, open = 0;
    for (const e of this.#entries.values()) {
      if (e.kind === "run") inv.runs++;
      else if (e.kind === "agent") inv.agents++;
      else if (e.kind === "repl") inv.repls++;
      else if (e.kind === "shell") inv.shells++;
      else inv.mcp++;
      if (e.ending === "killed") processes += 1 + e.procs;
      if (e.ending === "already gone") gone++;
      if (e.ending === undefined) open++;
    }
    return { ...inv, processes, gone, open };
  }

  summary(): string {
    const t = this.tally();
    const parts = [procCount(t.processes) + " killed"];
    if (t.gone) parts.push(t.gone + " already gone");
    if (t.open) parts.push(t.open + " still not settled");
    return "stopped " + phrase(t) + " — " + parts.join(", ") + ", in " +
      took(this.now() - this.startedAt);
  }
}

/** One run: a recorder for what is inside it, and the run node's own ending. */
class RunRecord implements ShutdownRecorder {
  constructor(private report: ShutdownReport, readonly runId: string, private pending: Pending) {}

  begin(e: EntryInit): Pending {
    return this.report.loose(this.runId).begin(e);
  }

  /** A phase of the RUN's own teardown — `Rollout.close()` names two, and the line shows the slow one. */
  phase(name: string, opts?: PhaseOpts): (end?: PhaseEnd) => void {
    return this.pending.phase(name, opts);
  }

  done(note?: string): void {
    this.pending.done(note === undefined ? { ending: "closed" } : { ending: "failed", note });
  }
}

export type Sink = (line: string) => void;

/**
 * Every line to every sink, and A SINK THAT THROWS IS NOT MY CALLER'S PROBLEM.
 *
 * This is the closed-stdout case, which happens in production (a detached loombot) and never in a test
 * nobody wrote: a write to a closed pipe throws, and a throw here would propagate out of a signal handler
 * mid-teardown. So each sink is wrapped on its own — one broken sink must not cost the others the line —
 * and the failures are COUNTED, so `dropped` can be asserted instead of inferred.
 */
export class ShutdownOut {
  #dropped = 0;
  #written = 0;

  constructor(private prefix: string, private sinks: Sink[]) {}

  line(text: string): void {
    const out = this.prefix + text;
    for (const sink of this.sinks) {
      try {
        sink(out);
        this.#written++;
      } catch {
        this.#dropped++;
      }
    }
  }

  get dropped(): number {
    return this.#dropped;
  }

  get written(): number {
    return this.#written;
  }
}

/** The terminal. `writeSync` rather than `console.error`, so the throw is ours to catch. */
export function streamSink(to: { writeSync(p: Uint8Array): number } = Deno.stderr): Sink {
  const enc = new TextEncoder();
  return (line) => {
    to.writeSync(enc.encode(line + "\n"));
  };
}

/**
 * The BACKSTOP: a file that is there when the terminal is not.
 *
 * Opened on first write and left open — the process is exiting, and an open-per-line would turn a report
 * into 15 syscalls of bookkeeping. A failure marks the sink broken so a full disk is one throw, not one
 * per line; `ShutdownOut` counts it.
 */
export function fileSink(path: string): Sink {
  let file: Deno.FsFile | undefined;
  let broken = false;
  const enc = new TextEncoder();
  return (line) => {
    if (broken) throw new Error("sink is broken: " + path);
    try {
      if (!file) {
        Deno.mkdirSync(dirname(path), { recursive: true });
        file = Deno.openSync(path, { create: true, append: true, write: true });
      }
      file.writeSync(enc.encode(line + "\n"));
    } catch (e) {
      broken = true;
      throw e;
    }
  };
}

/** How long a quit may go without a word before the partial tree is printed. */
const STALL_MS = 2000;

/**
 * Announce, tear down, report — the whole shape, in one place so loombot and a test run the same code.
 *
 * **A WEDGED WORKER MUST NOT STALL THE REPORT.** The tree prints when the cascade settles, and if the
 * cascade takes longer than `stallMs` an interim tree prints first, marking the open entries DID NOT
 * SETTLE. What this deliberately does NOT do is give up on the teardown: exiting early would change what
 * shutdown DOES (a still-living process would be orphaned), and this commit is observability only.
 *
 * The report is printed from a `finally`, so a teardown that REJECTS still says what it managed to kill.
 *
 * AND A PHASE THAT ASKS FOR IT GETS A LINE AT ITS BOUNDARY (`PhaseOpts.announce`). A tree is only rendered
 * when the cascade settles or when the stall timer fires, and the timer knows nothing about where inside the
 * quit it landed: on a loaded machine the interim tree named `workers 99ms so far` at 103ms for a quit whose
 * removal phase had not even started, and against a phase under `PHASE_FLOOR_MS` it names no phase at all.
 * A boundary line has neither problem, because it is not a snapshot of a moment — it IS the moment.
 */
export async function announceShutdown(opts: {
  out: ShutdownOut;
  report: ShutdownReport;
  inventory: Inventory;
  close: () => Promise<void>;
  stallMs?: number;
}): Promise<void> {
  const { out, report } = opts;
  const stallMs = opts.stallMs ?? STALL_MS;
  // A PHASE BOUNDARY PRINTS AS IT HAPPENS — the one thing no timer can do. Wired before `close()` below,
  // which is what opens the phases.
  report.onPhase = (line) => out.line(line);
  out.line(openingLine(opts.inventory));
  const closing = opts.close();
  const stall = setTimeout(() => {
    out.line("still stopping after " + took(stallMs) + " — what has settled so far:");
    for (const l of report.render()) out.line(l);
  }, stallMs);
  try {
    await closing;
  } finally {
    clearTimeout(stall);
    for (const l of report.render()) out.line(l);
    out.line(report.summary());
  }
}
