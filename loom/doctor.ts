/**
 * `loom --doctor`: which loom-related processes are on this machine, which of them nobody owns any
 * more, and — for the ones that are merely PARKED — how to get them back.
 *
 * A FLAG OF `loom` (Xiaohu, 2026-10-05: merge it in, and keep only the report), and the merge is nearly
 * free because `loom` already imports THIS FILE for its startup sweep. A report about processes needs no
 * provider, no session and no terminal, which is exactly why it is dispatched before the parse
 * (`loom/main.ts`).
 *
 * WHY THIS EXISTS, measured 2026-09-23 on one laptop: six abandoned processes from TEST and TOOL runs,
 * 1.35 GB resident between them. The largest by far was a headless Chrome from a browser check — 13
 * processes and 1,272 MB, three days old — with a leaked `deno run -A tests/.wsreal.ts` (33 MB), three
 * `leakprobe_tmp.ts` (7 MB each), a `docker run park-dont-poll:test` (15 MB) and a `ptycheck` scripted
 * loom (2 MB) behind it. loom's own runtime leaks were fixed twice before this
 * (`bugs/merged/leaked-repl-subprocess-trees.md`, `bugs/merged/leaked-slack-mcp-trees.md`); what is left
 * is what a TEST spawned and abandoned, and a sweep is the only defence against the shapes no handler
 * can cover — SIGKILL, a disowned child, and a browser that was never anyone's descendant.
 *
 * THE THREE RULES THIS FILE IS BUILT ON, each of which a naive version gets wrong:
 *
 * 1. A PROCESS WITH A LIVE PARENT IS NOT AN ORPHAN. Two `state T` loom sessions looked like the worst
 *    leak on this machine and were nothing of the kind: each had a live `-zsh` parent on a real tty, so
 *    they are Ctrl-Z'd (or SIGTTIN'd) JOBS their owner can bring back with `fg`. One of them was indeed
 *    resumed and closed by hand while this file was being written, and it leaked nothing. A parked
 *    session is not a bug; nothing telling you it exists IS. So a parked job is reported loudly, with
 *    its tty and its shell's pid, and is NEVER swept — the report only tells you it is there.
 *
 * 2. IDENTIFY BY MARKER, NEVER BY NAME. A grep for chrome/node/deno on this machine matches crashpad
 *    handlers belonging to VS Code, Slack and ExampleClientSuite, plus two unrelated Chromes, all with
 *    `ppid 1`. Killing by name means killing a colleague's editor. Ours is proved by the run folder in
 *    argv, by one of our roots in argv, or by a pidfile a run wrote — and anything else that is merely
 *    suspect-SHAPED is reported as UNKNOWN rather than claimed. Three of the real leaks above carry only
 *    relative paths (`deno run -A leakprobe_tmp.ts`), so UNKNOWN is the honest verdict for them; that is
 *    the cost of the rule and it is worth paying.
 *
 * 3. A RUN FOLDER OUTLIVES ITS RUN, so its existence proves nothing. The intuitive liveness test — does
 *    `$TMPDIR/loom-run-<hash>` still exist — is WRONG, measured: the dead run's folder was still there
 *    three days later, holding only the `cdp-arch` profile its leaked Chrome is still writing to.
 *    (`Rollout.close()` removes it, and a run that was killed never got to.) The honest question is
 *    whether any LIVE process is using that run — count the processes whose argv names the folder and
 *    which are not themselves suspects. For a dead run, everything naming it IS the leak (14 hits, all
 *    Chrome); for a live one, loom itself and its repls are among them.
 */
import { descendants, killAll, killGroup } from "./proctree.ts";
import { dirname, isAbsolute, join, resolve } from "@std/path";
import { BUILTIN_DIR, ensureUserLibrary, globalDir } from "./library.ts";
import { type LibRoot, loadEntries } from "./doctor_library.ts";
import { gitEnv } from "./gitenv.ts";
// TYPE-ONLY: what the RUNTIME row answers, and the one sentence that says what it is (./runtime_check.ts).
// The CALL is a dynamic import, so the startup sweep - the other thing that loads this file - pulls in none
// of the repl machinery - the same reason `main.ts` reads its own flag that way.
import type { CheckResult } from "./runtime_check.ts";
// The spawn record's own module — see the re-export below for why it is not defined here any more.
import { forgetSpawn, pruneSpawnFile, readRecords, type SpawnRecord } from "./spawns.ts";
import { leftoverGroups, sweepLeftoverGroups } from "./cmdgroups.ts";
// THE PORT READING IS THE RIGS' OWN (`loom/devserver.ts`): "this port refuses a connection" has one
// meaning on this machine, and the transcript below is allowed to be silent but not to invent one.
import { portFreeWithin } from "./devserver.ts";
import {
  compressOffer,
  compressOffered,
  pruneOffer,
  pruneOffered,
  removeScratch,
  renderRuns,
  runsFacts,
  runsReport,
  sealedScratchOffer,
  unsealedScratchOffer,
} from "./doctor_runs.ts";

/** One `ps` line, parsed. `rssKb` is resident size, which is what makes the cost of a leak sayable. */
export interface Proc {
  pid: number;
  ppid: number;
  state: string;
  tty: string;
  etime: string;
  rssKb: number;
  command: string;
}

/**
 * What the doctor decided about one process.
 *
 * `ours` and `verdict` are deliberately SEPARATE: a parked job may be ours and still not be a candidate,
 * and an orphan that is not ours is the case the whole design exists to leave alone.
 */
interface Finding {
  proc: Proc;
  /** "orphan" nobody will reap · "parked" stopped with a live owner · "live" · "unknown" not claimed. */
  verdict: "orphan" | "parked" | "live" | "unknown";
  kind: string;
  /** Proved ours by a marker. Never by name — see rule 2 above. */
  ours: boolean;
  /** Why it is suspect, in the words the report prints. */
  why: string[];
  /** What makes it ours, so a reader can check the claim rather than trust it. */
  evidence: string[];
  runFolder?: string;
  /** The parent, when it is still in the snapshot — the whole basis of rule 1. */
  parent?: Proc;
  /** Its descendants inside the snapshot: a leaked Chrome is 13 processes, not one. */
  tree: Proc[];
  /** Own + tree resident KB. */
  rssKb: number;
  /** Its parent is also reported, so the report folds it into that entry rather than repeating it. */
  inTree: boolean;
  /** In this process's own tree (or this process). Listed, never killed. */
  protected: boolean;
}

/**
 * A run folder anywhere in a command line.
 *
 * `:` is excluded as well as whitespace and the separators of a Deno permission list, because the path
 * arrives inside `--provider scripted:/var/.../loom-run-x/s.json` as often as on its own.
 */
const RUN_FOLDER = /[^\s,="':]*loom-run-[0-9A-Za-z]+/g;

const PS_ARGS = ["-Ao", "pid=,ppid=,state=,tty=,etime=,rss=,command="];

/** `ps` output to rows. Anything unparseable is skipped: a report is worth more than an exception. */
export function parsePs(text: string): Proc[] {
  const out: Proc[] = [];
  for (const line of text.split("\n")) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\d+)\s+(.*)$/);
    if (!m) continue;
    out.push({
      pid: Number(m[1]),
      ppid: Number(m[2]),
      state: m[3],
      tty: m[4],
      etime: m[5],
      rssKb: Number(m[6]),
      command: m[7],
    });
  }
  return out;
}

/**
 * Every process on the machine — or `undefined` when the machine could not be ASKED.
 *
 * THE TWO ANSWERS ARE NOT THE SAME FACT, and this is the difference between a sweep that deletes on
 * evidence and one that deletes on silence (card t20261109-193121-73a8; measured by fault injection, a
 * `ps` on PATH that exits 1). `snapshot()` used to answer `[]` for "no ps", and every rule downstream
 * read an empty list as a FACT about the machine: the startup sweep found nothing to sweep (and said
 * nothing), and then PRUNED every spawn record whose owner it could not find — a live run's bookkeeping,
 * deleted by a sweep nobody had told anything.
 *
 * `undefined` is the honest answer for "cannot know". There is always at least one process (pid 1), so
 * an EMPTY listing is never the truth about a machine; it is the truth about the READING. `tmpdir.ts`
 * already runs on this rule ("with no ps snapshot at all the sweep removes NOTHING"); the doctor's
 * sweep does now too.
 *
 * POSIX flags only, so macOS and Linux answer the same.
 */
export async function snapshotOrNull(): Promise<Proc[] | undefined> {
  try {
    const out = await new Deno.Command("ps", {
      args: PS_ARGS,
      stdin: "null",
      stdout: "piped",
      stderr: "null",
    })
      .output();
    const procs = parsePs(new TextDecoder().decode(out.stdout));
    return procs.length === 0 ? undefined : procs;
  } catch {
    return undefined; // no ps: the doctor reports nothing rather than guessing
  }
}

/** The snapshot, or `[]` when it could not be read — for callers that only ENUMERATE and report. */
export async function snapshot(): Promise<Proc[]> {
  return await snapshotOrNull() ?? [];
}

/** `[[dd-]hh:]mm:ss` to seconds. */
export function ageSeconds(etime: string): number {
  const [days, rest] = etime.includes("-") ? etime.split("-") : ["0", etime];
  const parts = rest.split(":").map(Number);
  while (parts.length < 3) parts.unshift(0);
  return Number(days) * 86400 + parts[0] * 3600 + parts[1] * 60 + parts[2];
}

/** An age a person reads at a glance: `6d02h`, `23h57m`, `12m`. */
export function ageShort(etime: string): string {
  const s = ageSeconds(etime);
  const d = Math.floor(s / 86400),
    h = Math.floor((s % 86400) / 3600),
    m = Math.floor((s % 3600) / 60);
  if (d > 0) return d + "d" + String(h).padStart(2, "0") + "h";
  if (h > 0) return h + "h" + String(m).padStart(2, "0") + "m";
  return m + "m";
}

/** Stopped: SIGSTOP, SIGTSTP or SIGTTIN. `T` on macOS, `T`/`t` on Linux, always the FIRST character. */
const stopped = (p: Proc) => /^[Tt]/.test(p.state);

/** What it is, for a reader. Cosmetic — nothing is claimed or killed on the strength of this. */
function kindOf(cmd: string): string {
  if (/loom\/main\.ts/.test(cmd)) return "loom session";
  if (/loombot\/main\.ts/.test(cmd)) return "loombot";
  if (/loom\/repl\/js_repl\.ts/.test(cmd)) return "repl";
  if (/--remote-debugging-port/.test(cmd)) return "Chrome (CDP browser check)";
  if (/Google Chrome|Chromium/.test(cmd)) return "Chrome helper";
  if (/^\S*docker\b/.test(cmd)) return "container";
  if (/mcp/i.test(cmd)) return "MCP server";
  if (/(^|\/)deno\b/.test(cmd)) return "deno";
  return "process";
}

/**
 * Could this be loom-related AT ALL? A cheap pre-filter, not a claim of ownership.
 *
 * Everything that passes is examined for markers; everything that passes WITHOUT a marker and is
 * suspect-shaped is reported as UNKNOWN. A healthy stranger never reaches the report at all.
 */
function looksRelated(cmd: string): boolean {
  return /(^|\/)deno\b/.test(cmd) || /loom/i.test(cmd) ||
    /--remote-debugging-port/.test(cmd) || /^\S*docker\b/.test(cmd);
}

// ---------------------------------------------------------------------------------------------------
// The pidfile, which is the only mechanism that survives the dying process
// ---------------------------------------------------------------------------------------------------

/**
 * RE-EXPORTED from `./spawns.ts`, where this code moved on 2026-09-30, and the reason is a measurement:
 * the WRITER is now a repl CHILD (`repl/js_repl.ts` records every `sh` it spawns), so it is loaded and
 * copied into every session's child snapshot — importing THIS file there measured +5 modules and +137 KB
 * of source in the child's graph, importing `spawns.ts` one file. Nothing else moved: this file's own
 * sweep and `tests/spawned.ts` keep naming these names from here.
 */
export { forgetSpawn, pruneSpawnFile, recordSpawn, spawnsDir } from "./spawns.ts";

// ---------------------------------------------------------------------------------------------------
// Classification
// ---------------------------------------------------------------------------------------------------

interface ScanOpts {
  /** Absolute paths that are OURS: the workdir, and the repo it is a worktree of. */
  roots: string[];
  /**
   * Pids that must never be claimed however they look: this process, its ancestors, its children. A test
   * passes `[]` so that the ONLY thing keeping a process out of the kill set is the rule under test.
   */
  protect?: number[];
  /** An injected snapshot — a fixture of real `ps` lines, or one already taken. */
  procs?: Proc[];
  /** Recorded spawns whose owner is gone. A live owner's records are not leaks and never appear here. */
  records?: SpawnRecord[];
}

/**
 * Every loom-related process worth reporting, with a verdict and the evidence behind it.
 *
 * PURE, given a snapshot: the rules are the interesting part and they are testable against a fixture of
 * real `ps` lines, including the crashpad handlers and unrelated Chromes that a name-matching sweep
 * would have killed.
 */
export function classify(procs: Proc[], opts: ScanOpts): Finding[] {
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const protect = new Set(opts.protect ?? []);
  const recorded = new Map<number, SpawnRecord>();
  for (const r of opts.records ?? []) {
    // A recorded pid may have been REUSED since; the marker is what tells the difference.
    const p = byPid.get(r.pid);
    if (p && p.command.includes(r.marker)) recorded.set(r.pid, r);
  }
  const roots = opts.roots.map((r) => resolve(r)).filter((r) => r.length > 1);

  /** Ours, and why. Empty means no marker — which is the UNKNOWN verdict, never a claim. */
  const evidenceFor = (p: Proc): { evidence: string[]; runFolder?: string } => {
    const evidence: string[] = [];
    const folder = p.command.match(RUN_FOLDER)?.[0];
    if (folder) evidence.push("run folder in argv: " + folder);
    for (const root of roots) {
      if (p.command.includes(root)) {
        evidence.push("our path in argv: " + root);
        break;
      }
    }
    const rec = recorded.get(p.pid);
    if (rec) {
      evidence.push("recorded by run " + rec.owner + " (now gone) in " + rec.file);
    }
    return { evidence, runFolder: folder };
  };

  // A process is a SUSPECT SHAPE if nobody can reap it (ppid 1, or a parent that has left the snapshot)
  // or if it is stopped. Shape alone claims nothing — rule 2.
  const parentless = (p: Proc) => p.pid !== 1 && (p.ppid <= 1 || !byPid.has(p.ppid));
  const suspectShape = (p: Proc) => parentless(p) || stopped(p);

  const kids = new Map<number, Proc[]>();
  for (const p of procs) {
    const sibs = kids.get(p.ppid);
    if (sibs) sibs.push(p);
    else kids.set(p.ppid, [p]);
  }

  // Rule 3: a run is alive when a process OUTSIDE ITS LEAKED TREE is using its folder.
  //
  // TWO SIMPLER VERSIONS OF THIS WERE WRONG, both measured, and the second is the instructive one:
  //
  //   - "does the folder still exist" — no. The dead run's folder was still there three days later,
  //     holding the profile its leaked Chrome is still writing to.
  //   - "is any NON-SUSPECT process using it" — no: the leaked Chrome's twelve helpers each carry the
  //     folder and each have a live parent (the Chrome), so they vouched for their own dead run.
  //   - "…or a descendant of a suspect" — this looked like the fix and it is WORSE. `ppid 1` is utterly
  //     normal on macOS (every launchd service, the terminal itself), so treating every parentless
  //     process as a suspect root and swallowing its descendants marked 13 live repls of a running
  //     session as leaked, and reported that session's own live run as over.
  //
  // What is actually being asked is whether the voucher belongs to the LEAK: walk up from it, and if an
  // ancestor is parentless AND names the same folder, the voucher is part of that orphaned tree and
  // cannot speak for the run. A Chrome helper hits Chrome; a live repl walks up through loom to a login
  // shell that names no run folder at all, and vouches.
  const inLeakedTree = (p: Proc, folder: string): boolean => {
    let cur: Proc | undefined = byPid.get(p.ppid);
    for (let hops = 0; cur && hops < 64; hops++) {
      if (parentless(cur) && cur.command.includes(folder)) return true;
      cur = byPid.get(cur.ppid);
    }
    return false;
  };
  const liveRuns = new Set<string>();
  for (const p of procs) {
    if (stopped(p) || parentless(p)) continue;
    for (const folder of p.command.match(RUN_FOLDER) ?? []) {
      if (!inLeakedTree(p, folder)) liveRuns.add(folder);
    }
  }
  const findings: Finding[] = [];
  for (const p of procs) {
    const { evidence, runFolder } = evidenceFor(p);
    const ours = evidence.length > 0;
    if (!ours && !looksRelated(p.command)) continue;
    if (!ours && !suspectShape(p)) continue; // a healthy stranger is not the doctor's business
    const parent = byPid.get(p.ppid);
    const why: string[] = [];
    let verdict: Finding["verdict"];
    if (stopped(p) && !parentless(p)) {
      // Rule 1. The loudest line in the report, and never a kill candidate.
      verdict = "parked";
      why.push(
        "SUSPENDED (state " + p.state + ") with a LIVE parent " + p.ppid +
          ": a parked job, not a leak",
      );
    } else if (parentless(p)) {
      verdict = ours ? "orphan" : "unknown";
      why.push(
        p.ppid <= 1
          ? "orphaned: ppid 1, the parent is gone — nothing will ever reap it"
          : "orphaned: parent " + p.ppid + " is gone — nothing will ever reap it",
      );
      if (stopped(p)) {
        why.push("and SUSPENDED (state " + p.state + "): it cannot even exit on its own");
      }
    } else {
      verdict = ours ? "live" : "unknown";
    }
    if (runFolder && !liveRuns.has(runFolder)) {
      why.push("its run is over: no live process is using " + runFolder);
    }
    if (!ours) {
      why.push("no loom marker in argv — NOT claimed, so it is not ours to act on");
    }
    findings.push({
      proc: p,
      verdict,
      kind: kindOf(p.command),
      ours,
      why,
      evidence,
      runFolder,
      parent,
      tree: [],
      rssKb: p.rssKb,
      inTree: false,
      protected: protect.has(p.pid),
    });
  }

  // Trees, so a leaked browser is reported as one entry costing 1,272 MB rather than 13 lines of noise.
  const reported = new Map(findings.map((f) => [f.proc.pid, f]));
  for (const f of findings) {
    const walk = (pid: number) => {
      for (const kid of kids.get(pid) ?? []) {
        f.tree.push(kid);
        f.rssKb += kid.rssKb;
        walk(kid.pid);
      }
    };
    walk(f.proc.pid);
    // Folded only when the parent says the same thing: a Chrome helper under its orphaned Chrome is
    // noise, but a PARKED job under a live parent is the entry somebody needs to see — and its parent is
    // by definition reported and alive, so a plain "parent is reported" rule hid it completely.
    const parentFinding = reported.get(f.proc.ppid);
    f.inTree = !!parentFinding && (f.verdict === "live" || f.verdict === parentFinding.verdict);
  }
  return findings;
}

// ---------------------------------------------------------------------------------------------------
// Scanning, reporting, sweeping
// ---------------------------------------------------------------------------------------------------

/**
 * The paths that make a process OURS: the workdir, plus the repository it is a worktree of.
 *
 * The second matters here because loom's own work happens in `.loom/worktrees/<branch>`, and a leak from
 * a run in one worktree names that worktree while the checkout it belongs to is the parent repo.
 */
async function ownRoots(workdir: string): Promise<string[]> {
  const roots = [resolve(workdir)];
  try {
    const out = await new Deno.Command("git", {
      args: ["-C", workdir, "rev-parse", "--git-common-dir"],
      // `-C workdir` must win over an inherited GIT_DIR, which a git hook exports and which would answer
      // for the hook's repository instead of the workdir's. See loom/gitenv.ts.
      clearEnv: true,
      env: gitEnv(),
      stdin: "null",
      stdout: "piped",
      stderr: "null",
    }).output();
    const gitDir = new TextDecoder().decode(out.stdout).trim();
    if (gitDir) {
      const abs = isAbsolute(gitDir) ? gitDir : resolve(workdir, gitDir);
      const root = dirname(abs);
      if (!roots.includes(root)) roots.push(root);
    }
  } catch { /* not a repo, or no git: the workdir alone is the root */ }
  return roots;
}

/**
 * This process, everything above it, and everything below it.
 *
 * Listed by the report like anything else — a running loom SHOULD show up in its own doctor — but never
 * killable: the one thing worse than a leak is a sweep that kills the session running it.
 */
async function protectedPids(procs: Proc[]): Promise<number[]> {
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const out = new Set<number>([Deno.pid]);
  let up = byPid.get(Deno.pid)?.ppid;
  while (up && up > 1 && !out.has(up)) {
    out.add(up);
    up = byPid.get(up)?.ppid;
  }
  for (const kid of await descendants(Deno.pid)) out.add(kid);
  return [...out];
}

/** A snapshot, classified, with this process's own tree protected and dead runs' records loaded. */
async function scan(
  opts: { workdir: string; dir?: string; procs?: Proc[] },
): Promise<Finding[]> {
  const procs = opts.procs ?? await snapshot();
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  // A record whose owner is still alive is a LIVE run's bookkeeping, not a leak — the hazard the
  // slack-mcp fix hit when its first version swept another tailer's live server.
  const records = readRecords(opts.dir).filter((r) => r.owner > 0 && !byPid.has(r.owner));
  return classify(procs, {
    roots: await ownRoots(opts.workdir),
    protect: await protectedPids(procs),
    records,
  });
}

/** Kill each finding's whole tree, deepest first — `proctree.ts` owns the walk and the reasons. */
async function sweep(findings: Finding[]): Promise<number[]> {
  const killed: number[] = [];
  for (const f of findings) {
    // Re-walked at kill time rather than trusting the snapshot: a browser opens tabs while you read.
    const doomed = await descendants(f.proc.pid);
    killAll(doomed);
    killAll([f.proc.pid]);
    // A RECORDED pid proved by its marker may lead a group of its own — a bounded `sh()` shell
    // (`cmdgroups.ts`) — whose jobs no walk finds once they are reparented to init. Safe: a live pid
    // either leads the group of that id or no such group exists.
    if (f.evidence.some((e) => e.startsWith("recorded by run "))) killGroup(f.proc.pid, "SIGKILL");
    killed.push(f.proc.pid, ...doomed);
    forgetSpawn(f.proc.pid);
  }
  return killed;
}

const mb = (kb: number) => Math.round(kb / 1024) + " MB";
const clip = (s: string, n: number) => s.length > n ? s.slice(0, n - 1) + "…" : s;

/** What a process IS CALLED, from its own argv — for the kill transcript, never for identification. */
const nameOf = (command: string) => {
  const first = command.trim().split(/\s+/)[0] ?? "";
  return first.split("/").pop() || first || "(unknown)";
};

/** One entry: the numbers, then why it is suspect, then the evidence, then the command line. */
function entry(f: Finding): string[] {
  const head = "  " + String(f.proc.pid).padStart(6) + "  " + f.kind.padEnd(26) + " " +
    ageShort(f.proc.etime).padStart(6) + "  state " + f.proc.state.padEnd(4) + " " +
    mb(f.rssKb).padStart(8) + (f.tree.length ? "  +" + f.tree.length + " in its tree" : "");
  const out = [head];
  for (const w of f.why) out.push("          " + w);
  for (const e of f.evidence) out.push("          ours: " + e);
  out.push("          " + clip(f.proc.command, 108));
  // THE ONE COMMAND THAT ACTUALLY WORKS, for the row that has one to offer. `pkill <name>` is what the
  // owner tried on 2026-11-08 and it matched NOTHING: these processes are named `script`, `node` and
  // `deno`, so a name finds every other pty and editor on the machine and not this one. So the command is
  // the PIDS — the tree as this report just read it, every one of them — and it is the same set the `y`
  // below sweeps, which is why the two can never disagree.
  if (f.verdict === "orphan") {
    out.push(
      "          clear it:  kill -9 " + [f.proc.pid, ...f.tree.map((p) => p.pid)].join(" "),
    );
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------
// ASK, THEN KILL — the half the owner added the next day
// ---------------------------------------------------------------------------------------------------

/**
 * THE ONE QUESTION `loom --doctor` ASKS, or `null` when it must ask nothing at all.
 *
 * Three rules are in this signature rather than in a comment, and each is a way a naive version is wrong:
 *
 *   - `tty` decides. A piped run is a GATE or a script (`loom --doctor` is called by the release gate),
 *     and a question there is a process waiting for an answer nobody will type. With no terminal the
 *     report is what it was: same bytes, nothing asked, nothing killed.
 *   - ONLY ORPHANED IS COUNTED. PARKED is a job with a LIVE owner — the parent is still there, and killing
 *     it would end somebody's Ctrl-Z'd session — and UNKNOWN has no marker proving it is ours. Live has an
 *     owner by definition. So the count, the words and the memory are the ORPHANED row's, and a test holds
 *     the question to naming nothing else.
 *   - ONE QUESTION, and it says what it costs: how many entries, how many processes, how much memory.
 *
 * The words are exactly "Kill N orphaned entries (N processes, N MB) that nobody will ever reap? [y/N] ".
 */
export function orphanOffer(findings: Finding[], opts: { tty: boolean }): string | null {
  if (!opts.tty) return null;
  const orphans = findings.filter((f) => !f.inTree && f.verdict === "orphan");
  if (orphans.length === 0) return null;
  const procs = orphans.reduce((a, f) => a + 1 + f.tree.length, 0);
  const cost = orphans.reduce((a, f) => a + f.rssKb, 0);
  return "Kill " +
    (orphans.length === 1 ? "1 orphaned entry" : orphans.length + " orphaned entries") +
    " (" + (procs === 1 ? "1 process" : procs + " processes") + ", " + mb(cost) +
    ") that nobody will ever reap? [y/N] ";
}

/**
 * THE PORTS A FINDING'S TREE IS LISTENING ON, read BEFORE it is killed.
 *
 * `lsof` gives the listening sockets of a set of pids in one call (`-F p n` is the parseable form: a
 * `p<pid>` record then its `n<address>` records). A machine without `lsof` gets NO port claimed, rather
 * than one invented — the transcript is evidence, so it is allowed to be silent and not allowed to guess.
 */
async function listeningPorts(pids: number[]): Promise<number[]> {
  if (pids.length === 0) return [];
  try {
    const out = await new Deno.Command("lsof", {
      args: ["-nP", "-a", "-p", pids.join(","), "-iTCP", "-sTCP:LISTEN", "-Fpn"],
      stdin: "null",
      stdout: "piped",
      stderr: "null",
    }).output();
    const ports = new Set<number>();
    for (const line of new TextDecoder().decode(out.stdout).split("\n")) {
      if (!line.startsWith("n")) continue;
      const m = /:(\d+)\s*$/.exec(line);
      if (m) ports.add(Number(m[1]));
    }
    return [...ports];
  } catch {
    return [];
  }
}

/** Read ONE answer from the terminal: any keystroke line, echoed by the tty the caller is on. */
async function askOnce(question: string): Promise<string> {
  await Deno.stdout.write(new TextEncoder().encode(question));
  const buffer = new Uint8Array(64);
  try {
    const n = await Deno.stdin.read(buffer);
    return n === null ? "" : new TextDecoder().decode(buffer.subarray(0, n)).trim();
  } catch {
    return "";
  }
}

/**
 * KILL WHAT THE QUESTION OFFERED, and say per finding what that did.
 *
 * The kill is `sweep` — the same tree walk, deepest first, the same `forgetSpawn`, as the startup sweep:
 * one implementation of "stop a finding" or two that drift.
 *
 * The transcript is per FINDING (pid, the name its own argv gives, the ports it was holding that no longer
 * answer, and how many more processes went with it), because that is what a person asking "what happened"
 * wants. A port is reported only when it was LISTENING before and is refused after: "freed 8787" is a
 * reading, not a guess.
 */
async function clearOrphans(orphans: Finding[]): Promise<string> {
  const before = new Map<number, number[]>();
  for (const f of orphans) {
    before.set(
      f.proc.pid,
      await listeningPorts([f.proc.pid, ...f.tree.map((p) => p.pid)]),
    );
  }
  const killed = await sweep(orphans);
  const said: string[] = [];
  for (const f of orphans) {
    const freed: number[] = [];
    // BOUNDED, not a single reading: `sweep` sends SIGKILL and returns, and a listener answers for a few
    // milliseconds after the signal — MEASURED: the one-shot reading said "still listening" on a port that
    // was refused a moment later, which would have made the transcript omit a port it had just freed.
    for (const port of before.get(f.proc.pid) ?? []) {
      if (await portFreeWithin(port, 1)) freed.push(port);
    }
    said.push(
      "  killed pid " + f.proc.pid + "  " + nameOf(f.proc.command).padEnd(10) +
        (f.tree.length ? " and " + f.tree.length + " below it" : "") +
        (freed.length ? "  freed port " + freed.join(", ") : ""),
    );
  }
  said.unshift(
    "loom doctor: killed " + killed.length + " process" + (killed.length === 1 ? "" : "es") +
      " in " + orphans.length + " orphaned " + (orphans.length === 1 ? "entry" : "entries") + ":",
  );
  return said.join("\n");
}

/**
 * The report: FIVE ROWS and nothing else that argues (Xiaohu, 2026-10-05: "can loom --doctor not just
 * print these?"). Each row is ONE line saying what a verdict IS, followed by the entries it holds:
 * RUNTIME, ORPHANED, PARKED, UNKNOWN, LIVE.
 *
 * ORPHANS COME FIRST AND BY COST, because the one number that justifies reading any of this is that a
 * single leaked browser check was 1,272 MB and thirteen processes.
 *
 * IT TELLS YOU, AND ON A TERMINAL IT OFFERS TO CLEAR THE ORPHANS (Xiaohu, 2026-11-08: the report names
 * them, so it should be able to clear them in one press, with a question first). Three things keep that
 * offer honest and each is a rule rather than a nicety:
 *
 *   - THE ROW IS UNCHANGED, so a piped run - a gate, a script, CI - prints exactly what it printed before
 *     this existed, asks nothing and kills nothing (`orphanOffer` returns null without a terminal).
 *   - ONLY ORPHANED IS OFFERED. PARKED has a LIVE owner (the parent that Ctrl-Z'd it), UNKNOWN has no
 *     marker proving it is ours, and LIVE is somebody's session.
 *   - THE COMMAND BESIDE EACH ORPHAN WORKS: it is `kill -9` on the pids the report itself read, never
 *     `pkill <name>` - the owner tried that on these very processes and it matched NOTHING, because they
 *     are named `script`, `node` and `deno`. See `entry()`.
 *
 * Everything else stays reported-not-acted: a parked job still comes with the commands a PERSON types in
 * the terminal that owns it, and `sweepDeadRuns` is still the one sweep nobody asks for, run by loom on
 * its own dead runs at startup - its comment is where that is justified.
 */

/**
 * THE ONE FACT ABOUT THE MODEL THAT IS A CANNOT-RUN, and the only fact of its kind a person cannot see
 * anywhere else: the entry this machine's default names, and the key variable it names that is not in this
 * process's environment.
 *
 * IT IS THE SAME QUESTION `loom` REFUSES A RUN OVER (`providers/config.ts` `missingKeyVar`), asked once in
 * one place, so the report and the refusal cannot answer differently about one machine.
 */
export interface ProviderFact {
  /** The entry, as the config file names it. */
  entry: string;
  /** The variable that entry's key is read from, and that this shell does not have. */
  varName: string;
}

/**
 * THE PROVIDER FACT, OR NOTHING - and it NEVER throws: the doctor is a report about a machine, so a config
 * that cannot be read (or a machine that names no model at all) answers "no fact" rather than taking the
 * report down. What the config is wrong ABOUT is `loom providers`' answer and a session's own refusal; this
 * table has one row for one absence.
 *
 * THE IMPORT IS DYNAMIC for the reason the RUNTIME row's is: `loom` loads this file for its startup sweep,
 * and the config module must not ride into a process that only wants to sweep dead runs.
 */
async function providerFact(): Promise<ProviderFact | undefined> {
  try {
    const { configPath, loadConfig, missingKeyVar, resolveSpec } = await import(
      "./providers/config.ts"
    );
    // `resolveSpec` and not `resolveProvider`: the doctor is about the FILE's answer, which is what a new
    // session would get here - the environment fallback is a fact about a RUN somebody typed, and a report
    // claiming a model that no session of this machine would use would be worse than no row.
    const choice = resolveSpec({ config: loadConfig(), path: configPath() });
    if (!choice.ok) return undefined;
    const varName = missingKeyVar(choice.choice.entry);
    return varName ? { entry: choice.choice.name, varName } : undefined;
  } catch {
    return undefined;
  }
}

export function render(
  findings: Finding[],
  opts: {
    scanned: number;
    roots: string[];
    runtime?: CheckResult;
    /** The user library, when it CANNOT be written: the one row a healthy library never prints. */
    library?: string;
    /**
     * THE MODEL THIS MACHINE WOULD RUN, WHEN IT CANNOT RUN: an entry that names a key variable this shell
     * does not have. Absent for a machine whose model needs no key at all (`bedrock`'s credential chain, a
     * `chatgpt` sign-in, `scripted`), and absent when the variable is there - so a healthy machine never
     * prints the row, which is the rule `library` above already follows.
     */
    provider?: ProviderFact;
    /** `.loom/doctor/report.json`, when it could NOT be written - the other row a good run never prints. */
    machine?: string;
    /**
     * The RUNS and SCRATCH rows (`./doctor_runs.ts` `renderRuns`): facts about this workdir's disk, so they sit
     * with the other facts, BEFORE the process rows - the page still ends with LIVE.
     */
    runs?: string[];
  },
): string {
  const out: string[] = [];
  const shown = findings.filter((f) => !f.inTree);
  const orphans = shown.filter((f) => f.verdict === "orphan").sort((a, b) => b.rssKb - a.rssKb);
  const parked = shown.filter((f) => f.verdict === "parked");
  const unknown = shown.filter((f) => f.verdict === "unknown");
  const live = shown.filter((f) => f.verdict === "live");
  /** A count a person reads at a glance: a row with nothing under it says so in a word. */
  const n = (count: number) => count === 0 ? "none" : String(count);

  out.push("loom doctor — " + opts.scanned + " processes scanned");
  out.push("ours means a marker in argv or a pidfile, never a name: " + opts.roots.join(", "));
  const rt = opts.runtime;
  out.push(
    "RUNTIME   can this build run a repl here: " +
      (rt === undefined ? "not checked" : rt.ok ? "YES" : "NO"),
  );
  // The check's OWN words - the note, or the reason it failed - and not a paragraph about what it does
  // not cover: that belongs in `loom --help` and loom-hq/docs/runner.md, where the flag is described.
  if (rt !== undefined) {
    for (const line of (rt.ok ? rt.note : rt.why).split("\n")) out.push("  " + line.trim());
  }
  if (opts.library !== undefined) out.push("LIBRARY   NOT WRITABLE — " + opts.library);
  // THE SAME FACT `loom` REFUSES A RUN OVER, in the table rather than in a paragraph (card
  // t20261108-160706-4711): the variable's NAME is the whole of what a person needs, and the next step is
  // that same sentence's - so a doctor run on the broken machine answers the question without starting
  // anything.
  if (opts.provider !== undefined) {
    out.push(
      "PROVIDER  " + opts.provider.entry + " needs " + opts.provider.varName +
        ", and this shell does not have it — export it, then run loom again",
    );
  }
  // ONE ROW, AND ONLY WHEN IT WENT WRONG: the machine-readable file is written on every run, and a run
  // that could not leave one says so rather than printing a clean page over nothing.
  if (opts.machine !== undefined) out.push("MACHINE   " + opts.machine);
  if (opts.runs) out.push(...opts.runs);

  const cost = orphans.reduce((a, f) => a + f.rssKb, 0);
  const procs = orphans.reduce((a, f) => a + 1 + f.tree.length, 0);
  out.push(
    "ORPHANED  ours, and nobody will ever reap them — the ones to sweep: " +
      (orphans.length === 0
        ? "none"
        : orphans.length + " entries, " + procs + " processes, " + mb(cost)),
  );
  for (const f of orphans) out.push("", ...entry(f));

  out.push(
    "PARKED    suspended, but with a LIVE owner: reported, never swept — " + n(parked.length),
  );
  for (const f of parked) {
    out.push("", ...entry(f));
    const p = f.parent;
    const tty = f.proc.tty === "??" ? "no tty" : f.proc.tty;
    out.push(
      "          A stopped process never wakes by itself: it will hold its memory, its files and its",
      "          conversation until somebody acts. It is NOT a leak — its parent is alive, so this is a",
      "          job somebody Ctrl-Z'd (or a background read of the tty, which raises SIGTTIN).",
      "          owner: pid " + f.proc.ppid + " " + clip(p ? p.command : "(gone)", 60) + " on " +
        tty,
      "          bring it back:   fg        in that terminal (" + tty + ")",
      "          resume in place: kill -CONT " + f.proc.pid,
      "          end it:          kill -9 " + f.proc.pid +
        "   (plain kill is only handled once it is continued)",
    );
  }

  out.push("UNKNOWN   suspect-shaped, but no marker proves they are ours — " + n(unknown.length));
  for (const f of unknown) out.push("", ...entry(f));

  out.push("LIVE      ours and healthy, this command's own tree included — " + n(live.length));
  for (const f of live) {
    out.push(
      "  " + String(f.proc.pid).padStart(6) + "  " + f.kind.padEnd(26) + " " +
        ageShort(f.proc.etime).padStart(6) + "  " + mb(f.rssKb).padStart(8) +
        (f.protected ? "  (this loom)" : ""),
    );
  }
  return out.join("\n") + "\n";
}

/**
 * The ONE sweep that happens without being asked, at loom's own startup.
 *
 * Narrow on purpose: it acts only where a dead run of THIS workdir can be PROVED, by one of two routes —
 *
 *   a pidfile whose owner is gone and whose header names this workdir, or
 *   an orphan whose argv names this workdir AND a run folder no live process is using.
 *
 * Both are provable from data somebody else wrote down; neither uses age, a name, or the existence of a
 * directory (rule 3). Anything else — the leaked Chrome of a run in another worktree, a stray with only
 * relative paths — is left for `loom --doctor` to REPORT, because an automatic kill has to be certain and
 * a reported one only has to be useful.
 */
export async function sweepDeadRuns(
  workdir: string,
  opts?: { dir?: string; procs?: Proc[]; protect?: number[] },
): Promise<{ killed: number[]; lines: string[] }> {
  const observed = opts?.procs ?? await snapshotOrNull();
  // A SWEEP THAT COULD NOT READ THE MACHINE SWEEPS NOTHING (card t20261109-193121-73a8). This function
  // DELETES, so the one answer it may not invent is "there is nothing here": with an empty process list
  // every rule below finds no finding — and the record-pruning loop at the end then treats EVERY record
  // as its owner being gone, which deletes a live run's pidfile. An empty `ps` is never true of a
  // machine (pid 1 is always there), so an empty list here means the reading failed, and the honest
  // answer is to do nothing and say so. `tmpdir.ts` has always run on this rule for the stale run dirs.
  if (observed === undefined || observed.length === 0) {
    return {
      killed: [],
      lines: [
        "[loom] the startup sweep could not read the process table, so it swept nothing — a leftover of " +
        "a dead run is still there; `loom --doctor` names it and prints the kill",
      ],
    };
  }
  const procs = observed;
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const here = resolve(workdir);
  const records = readRecords(opts?.dir).filter((r) =>
    r.owner > 0 && r.owner !== Deno.pid && !byPid.has(r.owner) && resolve(r.workdir || ".") === here
  );
  const findings = classify(procs, {
    roots: [here],
    protect: opts?.protect ?? await protectedPids(procs),
    records,
  });
  const doomed = findings.filter((f) => {
    if (f.verdict !== "orphan" || !f.ours || f.protected || f.inTree) return false;
    const byRecord = f.evidence.some((e) => e.startsWith("recorded by run "));
    const byArgv = f.evidence.some((e) => e === "our path in argv: " + here) &&
      f.why.some((w) => w.startsWith("its run is over"));
    return byRecord || byArgv;
  });
  const lines = doomed.map((f) =>
    "[loom] swept a leftover of a dead run: pid " + f.proc.pid + " " + f.kind + ", " +
    ageShort(f.proc.etime) + " old, " + mb(f.rssKb) + " — " + f.evidence[f.evidence.length - 1]
  );
  const killed = await sweep(doomed);
  const killedNow = new Set(killed);
  // EVERY file whose owner is GONE is pruned, wherever it was recorded — not only the files naming THIS
  // workdir. A file is written once per spawn, so a session that ran a hundred commands would otherwise
  // leave entries no sweep ever reads: the workdir of a one-off run is often a temp dir nobody starts loom
  // in again. An entry whose pid is over is nobody's proof any more.
  //
  // Only the ENTRIES go, never the file as a whole: a record for a process still RUNNING is the one thing
  // that can reclaim it later, and a file left holding one is left alone. A LIVE owner's file is not
  // touched at all — it is being written, and its entries are that run's own bookkeeping.
  for (const r of readRecords(opts?.dir)) {
    if (r.owner <= 0 || r.owner === Deno.pid || byPid.has(r.owner)) continue;
    pruneSpawnFile(r.file, killedNow);
  }
  // THE COMMAND GROUPS a dead repl listed (`cmdgroups.ts`) — what is left when the HARNESS was SIGKILLed and
  // never read its repl's group file. By group id and spawn time, not by marker: a job a bounded `sh()`
  // backgrounded carries no marker of ours, and only its group says whose it is.
  const groups = sweepLeftoverGroups(here, { pointerDir: opts?.dir });
  return { killed: [...killed, ...groups.killed], lines: [...lines, ...groups.lines] };
}

/**
 * `loom --doctor`: THE REPORT on the screen, and `.loom/doctor/report.json` for a machine, every run.
 *
 * ONE COMMAND AND NO NESTING (Xiaohu, 2026-10-05: merge loom-doctor into `loom --doctor`, and cut it to
 * the report itself). It answers by PRINTING and by nothing else: the kill flag, the pid list and
 * everything that acted on a finding are GONE, so no run of this can be the thing that ended somebody's
 * session. It still lists every process it can PROVE is ours, which is the half that was ever scarce -
 * the sweep is `sweepDeadRuns` below, and it belongs to loom's own start.
 *
 * ITS EXIT CODE IS THE RUNTIME ROW AND NOTHING ELSE: 1 when this build cannot run a repl in the directory
 * it was run in, 0 otherwise, leaks included. That is what lets the release gate call it, and the evidence
 * it leaves (`.loom/doctor/repl-ran.txt`) is what lets the gate check the child's work from outside.
 *
 * IT WAS `loom --doctor` UNTIL 2026-09-23, then a binary of its own (`loom/doctor_main.ts`), and it is a
 * flag of the CLI again. The merge is cheap for a reason worth writing down: `loom` already imports this
 * file for its startup sweep, and the RUNTIME row is a machine question a person opens the doctor for.
 *
 * THE LIBRARY FACTS GO TO THE FILE AND NOT TO A FLAG. `loom-doctor --library` (and its `=DIR` spelling) is
 * gone, because that was a third meaning for a word `loom --library PATH` already meant. The facts the
 * packaging gate needs - the roots, and how many entries each holds - are an answer for a MACHINE, so they
 * ride in report.json with everything else the report says. A person meets the user library only when it is
 * BAD, as one row of the report.
 */
export async function doctorCommand(argv: string[]): Promise<number> {
  // NO OPTIONS AT ALL (Xiaohu, 2026-10-05). The report is what a person sees and the JSON is what a machine
  // reads, and BOTH happen on every run - so there is nothing left for a flag to choose, and any word at all
  // is a run that did not do what was asked.
  if (argv.length > 0) {
    console.error(
      "loom: --doctor is a report and runs no conversation, so it takes no other option; got " +
        argv.join(" ") + ". Run 'loom --doctor' on its own.",
    );
    return 2;
  }
  const cwd = Deno.cwd();
  const user = globalDir();
  const roots: LibRoot[] = [
    { kind: "system", dir: BUILTIN_DIR },
    ...(user ? [{ kind: "user" as const, dir: resolve(user) }] : []),
    { kind: "workdir", dir: resolve(join(cwd, ".loom", "library")) },
  ];
  // THE ONE LIBRARY FACT A PERSON IS SHOWN, and only when it is bad: `loom` refuses to run without a
  // writable user library, so this is a can-I-run-here answer rather than a library audit. A HEALTHY
  // library prints NOTHING - the five rows `render` prints are what a person sees.
  const writable = ensureUserLibrary(user);
  const workdir = cwd;
  // THE MACHINE QUESTION BEFORE THE WALK, not after: the check starts a repl child of its own, and a
  // snapshot taken while that child is alive would report it as a live process of ours.
  //
  // IN THE WORKDIR, NOT A TEMP DIR (Xiaohu, 2026-10-05): the evidence lands in `.loom/doctor/`, loom's own
  // dotfolder here, so the project root stays clean and the path is STABLE - which is what lets the release
  // gate stat that file from OUTSIDE the artifact, so the artifact never grades itself.
  const { runtimeCheck } = await import("./runtime_check.ts");
  const runtime = await runtimeCheck(workdir);
  const procs = await snapshot();
  const findings = await scan({ workdir, procs });
  // THE MACHINE-READABLE FORM IS WRITTEN ON EVERY RUN, and not asked for with a flag (Xiaohu, 2026-10-05):
  // `.loom/doctor/report.json`, beside the evidence the RUNTIME row leaves. A file nobody knows about is the
  // same as no file, so `loom --help` and loom-hq/docs/runner.md say where it goes.
  //
  // IF IT CANNOT BE WRITTEN, THAT IS A ROW AND NOT A FOOTNOTE: it is the same folder the runtime check
  // needed, so the two failures share one cause - and a report that left nothing behind while claiming
  // everything is fine is exactly what this line exists to prevent.
  const machine = join(workdir, ".loom", "doctor", "report.json");
  const provider = await providerFact();
  const libEntries = loadEntries(roots);
  const shown = findings.filter((f) => !f.inTree);
  const verdicts = (v: Finding["verdict"]) => shown.filter((f) => f.verdict === v).length;
  // THIS WORKDIR'S OLD RUNS AND LEFTOVER SCRATCH (`./doctor_runs.ts`): read off the disk, sized within a
  // budget, nothing deleted here. No process is asked anything: a run is a candidate because it SEALED.
  const runs = await runsReport(workdir);
  let notWritten: string | undefined;
  try {
    // THE REPORT WRITER MAKES ITS OWN FOLDER. The child makes it too, for its evidence - but this file must
    // not depend on the runtime row having succeeded: a machine with no `deno` on PATH still gets a
    // report.json, and the RUNTIME row inside it says why the repl cannot run. What the mkdir fails on is a
    // workdir that cannot be written AT ALL, which is the same reason the runtime row fails there.
    await Deno.mkdir(join(workdir, ".loom", "doctor"), { recursive: true });
    await Deno.writeTextFile(
      machine,
      JSON.stringify(
        {
          runtime,
          roots: roots.map((r) => ({
            kind: r.kind,
            dir: r.dir,
            entries: libEntries.filter((e) => e.root.dir === r.dir).length,
          })),
          entries: libEntries.length,
          provider: provider ?? null,
          userLibrary: {
            path: user ?? null,
            writable: writable.ok,
            report: writable.ok ? "writable" : writable.message,
          },
          runs: runsFacts(runs),
          processes: {
            scanned: procs.length,
            orphaned: verdicts("orphan"),
            parked: verdicts("parked"),
            unknown: verdicts("unknown"),
            live: verdicts("live"),
          },
        },
        null,
        2,
      ) + "\n",
    );
  } catch (e) {
    notWritten = "could not write " + machine + " (" +
      (e instanceof Error ? e.message : String(e)) + ")";
  }
  console.log(
    render(findings, {
      scanned: procs.length,
      roots: await ownRoots(workdir),
      runtime,
      library: writable.ok ? undefined : writable.message,
      provider,
      machine: notWritten,
      runs: renderRuns(runs),
    }),
  );

  // ASK, THEN KILL (Xiaohu, 2026-11-08: "`loom --doctor` 如果检查到孤儿进程，询问要不要杀掉？回答y的话就杀").
  // The report is printed FIRST and in full, whether or not anybody answers: the question is an offer to
  // clear what was just listed, never a gate in front of reading it.
  //
  // ON A TERMINAL ONLY, and the check is on BOTH streams: with a piped stdout the question would land in a
  // file or a gate's log, and with a piped stdin it would wait forever. `orphanOffer` owns the rest of the
  // rule — see the three things it refuses to count.
  const orphans = findings.filter((f) => !f.inTree && f.verdict === "orphan");
  const offer = orphanOffer(findings, {
    tty: Deno.stdin.isTerminal() && Deno.stdout.isTerminal(),
  });
  if (offer !== null) {
    const answer = await askOnce(offer);
    if (answer.toLowerCase() === "y") {
      console.log(await clearOrphans(orphans));
    } else {
      // ANY OTHER ANSWER LEAVES THEM, and says so: a person who typed `n` (or nothing, or `yes` by
      // mistake) has to be able to see that nothing happened.
      console.log(
        "loom doctor: left " + orphans.length + " orphaned " +
          (orphans.length === 1 ? "entry" : "entries") +
          " alone. Nothing was killed; the command beside each one clears it.",
      );
    }
  }
  // THE COMMAND GROUPS A SIGKILLED HARNESS LEFT (`cmdgroups.ts`): a dead repl's group file that nobody
  // read. Listed, then offered the same way; the kill is the startup sweep's own (`sweepLeftoverGroups`),
  // so only a TRUSTED group (spawned within `GROUP_TRUST_MS`), in this workdir, is ever signalled.
  const here = resolve(workdir);
  const groups = leftoverGroups().filter((g) => g.alive && resolve(g.workdir || ".") === here);
  if (groups.length > 0) {
    const trusted = groups.filter((g) => g.trusted);
    console.log(
      "loom doctor: " + groups.length + " command group" + (groups.length === 1 ? "" : "s") +
        " of a dead repl still running:\n" +
        groups.map((g) =>
          "  pgid " + g.pgid + ", spawned " + new Date(g.spawnedMs).toISOString() + ", listed in " +
          g.file +
          (g.trusted ? "" : " — too old to prove it is still that repl's group; left alone")
        ).join("\n"),
    );
    if (trusted.length > 0 && Deno.stdin.isTerminal() && Deno.stdout.isTerminal()) {
      const answer = await askOnce("Kill " + trusted.length + " leftover command group(s)? [y/N] ");
      if (answer.toLowerCase() === "y") {
        const swept = sweepLeftoverGroups(workdir);
        console.log(swept.lines.join("\n") || "loom doctor: nothing left to kill.");
      } else console.log("loom doctor: left them alone. The next loom start here kills them.");
    }
  }
  // THE RUNS, THE SCRATCH AND THE PLAIN FILES, ASKED THE SAME WAY (Xiaohu, 2026-12-18: report the old runs and
  // OFFER to prune them, default no): a terminal on both streams, one question each, and anything but `y`
  // leaves them.
  const tty = Deno.stdin.isTerminal() && Deno.stdout.isTerminal();
  const pruneQ = pruneOffer(runs, { tty });
  if (pruneQ !== null) {
    console.log(
      (await askOnce(pruneQ)).toLowerCase() === "y"
        ? await pruneOffered(runs)
        : "loom doctor: pruned nothing; the runs are where they were.",
    );
  }
  // SCRATCH IS TWO QUESTIONS (Xiaohu, 2026-12-18): a sealed run's is over by its writer's word, an unsealed
  // run's may be live — so one `y` can never take both, and the run this doctor runs in is in neither.
  for (const sealed of [true, false]) {
    const q = (sealed ? sealedScratchOffer : unsealedScratchOffer)(runs, { tty });
    if (q === null) continue;
    console.log(
      (await askOnce(q)).toLowerCase() === "y"
        ? await removeScratch(runs, { sealed })
        : "loom doctor: removed no scratch of " + (sealed ? "sealed" : "unsealed") + " runs.",
    );
  }
  const compressQ = compressOffer(runs, { tty });
  if (compressQ !== null) {
    console.log(
      (await askOnce(compressQ)).toLowerCase() === "y"
        ? await compressOffered(runs)
        : "loom doctor: compressed nothing; the files are plain and readable.",
    );
  }
  // THE EXIT CODE IS THE RUNTIME ROW'S ALONE (Xiaohu, 2026-10-05). A report that exited nonzero for an
  // orphan it merely FOUND would turn the release gate red on the build machine for a reason that has
  // nothing to do with the artifact, so the only failure here is "this build cannot run a repl HERE" - 1 -
  // and the same sentence the row printed also goes to STDERR, which is where the gate reads it.
  if (!runtime.ok) {
    console.error(runtime.why);
    return 1;
  }
  return 0;
}
