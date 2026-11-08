// The stop-time run prune (loom/prune_runs.ts): one test per keep-rule, each rule ALONE keeping a run
// the other three would delete; a run failing all four pruned; the root archive chain surviving a prune
// and still resolving; a live process's run kept (real ps, real pids); a skipped or cut-short stop caught
// up by the next; the dry run deleting nothing; and a real Session writing run.json at start and pruning
// at close. Everything happens under Deno.makeTempDir.
import { assert, assertEquals } from "@std/assert";
import { existsSync } from "@std/fs";
import { join } from "@std/path";
import {
  pruneLine,
  type PruneOptions,
  pruneRuns,
  type RunStart,
  sweepRunScratch,
} from "../loom/prune_runs.ts";
import { Session } from "../loom/session.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const DAY = 86_400_000;
const NOW = Date.parse("2026-11-01T12:00:00Z");

function stamp(t: number): string {
  return "run-" + new Date(t).toISOString().replace(/[-:]/g, "").replace(/\..*/, "");
}

async function folderFor(
  prefix: string,
): Promise<{ workdir: string; folder: string; convo: string }> {
  const workdir = await scratchDir("loom-prune-" + prefix + "-");
  const folder = join(workdir, ".loom", "sessions", "c");
  Deno.mkdirSync(folder, { recursive: true });
  return { workdir, folder, convo: join(folder, "conversation.jsonl") };
}

/** A run as a real one looks: meta.json, a root trace, a log, a sub-agent WITH its own archive. */
function mkRun(
  folder: string,
  t: number,
  extra: { archives?: string[]; start?: RunStart } = {},
): string {
  const name = stamp(t);
  const run = join(folder, name);
  const w = (p: string, s: string) => {
    Deno.mkdirSync(join(run, p, ".."), { recursive: true });
    Deno.writeTextFileSync(join(run, p), s);
  };
  w("meta.json", "{}");
  w("prompt/system-aaaa.md", "system");
  w("root/trace/trace.jsonl", "x".repeat(1000) + "\n");
  w("root/log/handoff.log", "log\n");
  w("root/agents/sub/trace/history-1.jsonl", "sub-agent archive\n");
  for (const a of extra.archives ?? []) w("root/trace/" + a, "archived\n");
  if (extra.start) w("run.json", JSON.stringify(extra.start));
  return name;
}

/** The message a compaction leaves, in the shape `loom/compact.ts` writes it: summary, then pointer.
 * `name` is the archive's prefix — `compacted` is what loom wrote before 2026-11-08, and no migration
 * means a conversation on disk still names that. */
function compactionLine(folder: string, run: string, n = 1, name = "history"): string {
  const path = join(folder, run, "root", "trace", name + "-" + n + ".jsonl");
  return JSON.stringify({
    role: "user",
    from: "loom",
    about: { kind: "compaction" },
    content: [{
      type: "text",
      text: "[loom] Summary of what happened:\nthe old turns\n\nThe full text is in " + path +
        " — read any of it with code if " +
        "you need a detail this summary omits.",
    }],
  });
}

function writeConvo(convo: string, lines: string[]): void {
  Deno.writeTextFileSync(
    convo,
    [...lines, JSON.stringify({ role: "assistant", from: "agent", content: "hi" })].join("\n") +
      "\n",
  );
}

/** n runs, one day apart, the newest ageDays old at NOW. Oldest first. */
function mkRuns(folder: string, n: number, ageDays: number, base = NOW): string[] {
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    out.push(
      mkRun(folder, base - (ageDays + (n - 1 - i)) * DAY, { archives: ["history-1.jsonl"] }),
    );
  }
  return out;
}

const verdict = (r: Awaited<ReturnType<typeof pruneRuns>>, name: string) =>
  r.runs.find((v) => v.name === name)!;
const dead = () => false;

Deno.test("prune: rule 1 ALONE keeps the 10 newest runs, old and before the last compaction", async () => {
  const { folder, convo } = await folderFor("newest");
  const runs = mkRuns(folder, 12, 40); // all 40+ days old
  writeConvo(convo, [compactionLine(folder, runs[11])]); // compaction in the newest: rule 3 keeps only it
  const r = await pruneRuns(convo, { now: NOW, alive: dead });
  assertEquals(r.pruned, [runs[0], runs[1]], "the two runs outside the newest 10 go");
  for (const n of runs.slice(2, 11)) assertEquals(verdict(r, n).keep, ["newest"], n);
  assert(existsSync(join(folder, runs[2], "meta.json")), "a kept run is untouched");
});

Deno.test("prune: rule 2 ALONE keeps a run younger than 14 days outside the newest 10", async () => {
  const { folder, convo } = await folderFor("young");
  const runs = mkRuns(folder, 12, 1); // 1..12 days old
  writeConvo(convo, [compactionLine(folder, runs[11])]);
  const r = await pruneRuns(convo, { now: NOW, alive: dead, dryRun: true });
  assertEquals(r.pruned, []);
  assertEquals(verdict(r, runs[0]).keep, ["young"]);
  assertEquals(verdict(r, runs[1]).keep, ["young"]);
  // The same runs, 30 days later: nothing but age was keeping them.
  const later = await pruneRuns(convo, { now: NOW + 30 * DAY, alive: dead, dryRun: true });
  assertEquals(later.pruned, [runs[0], runs[1]]);
});

Deno.test("prune: rule 3 ALONE keeps the root's last compaction run and newer; never-compacted keeps all", async () => {
  const { folder, convo } = await folderFor("compaction");
  const runs = mkRuns(folder, 12, 40);
  // The newest archive is in runs[1] - the conversation is rewritten at compaction, so it names only that.
  writeConvo(convo, [compactionLine(folder, runs[1], 3)]);
  const r = await pruneRuns(convo, { now: NOW, alive: dead });
  assertEquals(r.lastCompaction, runs[1]);
  assertEquals(verdict(r, runs[1]).keep, ["since-compaction"]);
  assertEquals(r.pruned, [runs[0]]);

  const { folder: f2, convo: c2 } = await folderFor("never");
  const r2 = mkRuns(f2, 12, 40);
  writeConvo(c2, []); // no compaction marker at all
  const never = await pruneRuns(c2, { now: NOW, alive: dead });
  assertEquals(never.pruned, [], "a conversation that never compacted keeps everything");
  // A SUB-AGENT's archive named in the conversation is not the root's: it must not set the line.
  const sub = join(f2, r2[11], "root", "agents", "x", "trace", "history-1.jsonl");
  writeConvo(c2, [
    JSON.stringify({
      role: "user",
      from: "loom",
      about: { kind: "compaction" },
      content: "see " + sub,
    }),
  ]);
  assertEquals((await pruneRuns(c2, { now: NOW, alive: dead, dryRun: true })).pruned, []);
});

Deno.test("prune: rule 4 ALONE keeps a run whose process is alive - real ps, real pids", async () => {
  const { folder, convo } = await folderFor("live");
  const runs = mkRuns(folder, 12, 40);
  writeConvo(convo, [compactionLine(folder, runs[11])]);
  // runs[0]: THIS process, started before its run.json says. Alive.
  Deno.writeTextFileSync(
    join(folder, runs[0], "run.json"),
    JSON.stringify({ pid: Deno.pid, startedAt: new Date().toISOString() }),
  );
  // runs[1]: a pid that has exited.
  const child = new Deno.Command("true").spawn();
  await child.status;
  Deno.writeTextFileSync(
    join(folder, runs[1], "run.json"),
    JSON.stringify({ pid: child.pid, startedAt: new Date().toISOString() }),
  );
  // runs[2] is not outside the newest 10 - add two more old ones so a REUSED pid can be tested alone.
  const reused = mkRun(folder, NOW - 90 * DAY, {
    archives: ["history-1.jsonl"],
    // This process is alive, but it started long after this run did: the pid is not the run's.
    start: { pid: Deno.pid, startedAt: new Date(Date.now() - 60 * DAY).toISOString() },
  });
  // default liveness: one real ps. NOT under the 250 ms stop budget: that ps alone is ~150 ms on a quiet
  // machine (831 processes) and 1.2 s with 8 test files running, so the loop was cut short after judging
  // `reused` and runs[0] got no verdict at all (tracking:prune-live-test-cut-short-by-stop-budget).
  // The budget has its own test below; this one pins the liveness rule, so it gets the CLI's 60 s.
  const r = await pruneRuns(convo, { now: NOW, dryRun: true, budgetMs: 60_000 });
  assert(!r.cutShort, "judged every run: " + r.runs.length + " verdicts in " + r.elapsedMs + " ms");
  assertEquals(verdict(r, runs[0]).keep, ["live"]);
  assertEquals(verdict(r, runs[1]).keep, [], "an exited pid keeps nothing");
  assertEquals(verdict(r, reused).keep, [], "a reused pid keeps nothing");
  assert(r.pruned.includes(runs[1]) && r.pruned.includes(reused) && !r.pruned.includes(runs[0]));
});

Deno.test("prune: a pruned run keeps ONLY its root archives, and the chain still resolves", async () => {
  const { folder, convo } = await folderFor("chain");
  const runs = mkRuns(folder, 13, 40);
  const oldest = runs[0];
  Deno.writeTextFileSync(join(folder, oldest, "root", "trace", "quarantined-1.jsonl"), "poison\n");
  // runs[1] holds no archive at all: pruning it leaves nothing, so the folder goes.
  Deno.removeSync(join(folder, runs[1], "root", "trace", "history-1.jsonl"));
  // The chain: runs[12]'s archive begins with the summary naming runs[2]'s, which names runs[0]'s.
  const arch = (run: string) => join(folder, run, "root", "trace", "history-1.jsonl");
  Deno.writeTextFileSync(arch(runs[2]), compactionLine(folder, oldest) + "\n");
  Deno.writeTextFileSync(arch(runs[12]), compactionLine(folder, runs[2]) + "\n");
  writeConvo(convo, [compactionLine(folder, runs[12])]);
  const before = await du(join(folder, runs[0])) - 9 - 7; // minus the two archives kept (9 + 7 bytes)
  // The DRY RUN's bytes are exactly what the real prune then deletes; the real one does not size.
  const dry = await pruneRuns(convo, { now: NOW, alive: dead, dryRun: true });
  assertEquals(
    verdict(dry, oldest).bytes,
    before,
    "a dry run's bytes are the bytes a prune deletes",
  );
  const r = await pruneRuns(convo, { now: NOW, alive: dead });
  assertEquals(r.pruned, [runs[0], runs[1], runs[2]]);
  assertEquals(r.bytes, 0, "a real prune does not size what it deletes");
  assertEquals(await du(join(folder, oldest)), 9 + 7, "...and deleted all of it but the archives");
  assertEquals(tree(join(folder, oldest)), [
    "root/trace/history-1.jsonl",
    "root/trace/quarantined-1.jsonl",
  ]);
  assertEquals(tree(join(folder, runs[2])), ["root/trace/history-1.jsonl"]);
  assert(!existsSync(join(folder, runs[1])), "a run with no root archive is removed entirely");
  // Follow the chain from the conversation, the way the model would.
  let path: string | undefined = arch(runs[12]);
  const seen: string[] = [];
  while (path) {
    seen.push(path);
    const first: string = Deno.readTextFileSync(path).split("\n")[0];
    path = first.match(/(\/\S+history-\d+\.jsonl)/)?.[1];
    if (path === arch(oldest)) {
      assertEquals(Deno.readTextFileSync(path), "archived\n");
      seen.push(path);
      break;
    }
  }
  assertEquals(seen, [arch(runs[12]), arch(runs[2]), arch(oldest)]);
});
/**
 * NO MIGRATION: a session that already has `compacted-1.jsonl` keeps that name (card
 * t20261108-011917-9397). Two things must still read it, and this is the gate that deletes, so a miss
 * costs the only copy of that history:
 *   - the keep gate, so a PRUNED run keeps an archive under the old name;
 *   - rule 3, so a run the conversation names that way is kept at all.
 */
Deno.test("prune: the pre-2026-11-08 archive name is kept, and rule 3 finds it", async () => {
  const { folder, convo } = await folderFor("legacy");
  const runs = mkRuns(folder, 13, 40); // the newest 10 are runs[3..12]; all are 40+ days old
  const old = (run: string) => join(folder, run, "root", "trace", "compacted-1.jsonl");
  // runs[1]: an OLD-name archive and nothing else in its root trace — so it is prunable, and the archive
  // is all that has to survive it.
  Deno.writeTextFileSync(old(runs[1]), "old archive\n");
  Deno.removeSync(join(folder, runs[1], "root", "trace", "history-1.jsonl"));
  // runs[2]: the archive the conversation names, under the OLD name — prunable on every other rule, so
  // rule 3 is the only thing that keeps it.
  Deno.writeTextFileSync(old(runs[2]), compactionLine(folder, runs[1], 1, "compacted") + "\n");
  Deno.removeSync(join(folder, runs[2], "root", "trace", "history-1.jsonl"));
  writeConvo(convo, [compactionLine(folder, runs[2], 1, "compacted")]);

  const r = await pruneRuns(convo, { now: NOW, alive: dead });
  assertEquals(r.pruned, [runs[0], runs[1]], "the run the OLD pointer names is kept by rule 3");
  assertEquals(
    tree(join(folder, runs[1])),
    ["root/trace/compacted-1.jsonl"],
    "the old name is an archive",
  );
  assert(existsSync(old(runs[2])), "and the archive rule 3 found is still there");
});

/** The other half of the same rule: the keep gate alone, on a run nothing else keeps. */
Deno.test("prune: a run whose only archive is the OLD name survives; one with no archive goes", async () => {
  const { folder, convo } = await folderFor("legacy2");
  const runs = mkRuns(folder, 12, 40);
  writeConvo(convo, [compactionLine(folder, runs[11])]); // rule 3 keeps runs[11] and newer
  Deno.removeSync(join(folder, runs[0], "root", "trace", "history-1.jsonl"));
  Deno.writeTextFileSync(join(folder, runs[0], "root", "trace", "compacted-1.jsonl"), "x\n");
  Deno.removeSync(join(folder, runs[1], "root", "trace", "history-1.jsonl")); // nothing left at all
  const r = await pruneRuns(convo, { now: NOW, alive: dead });
  assert(r.pruned.includes(runs[0]) && r.pruned.includes(runs[1]), "both go");
  assert(
    existsSync(join(folder, runs[0], "root", "trace", "compacted-1.jsonl")),
    "the old-named archive stays",
  );
  assert(
    !existsSync(join(folder, runs[1])),
    "a run with no root archive at all is removed entirely",
  );
});

Deno.test("prune: a skipped or cut-short stop is caught up by the next; a third changes nothing", async () => {
  const { folder, convo } = await folderFor("catchup");
  const runs = mkRuns(folder, 14, 40);
  writeConvo(convo, [compactionLine(folder, runs[13])]);
  const cut = await pruneRuns(convo, { now: NOW, alive: dead, budgetMs: -1 });
  assert(cut.cutShort);
  assertEquals(cut.pruned, []);
  // (A SIGKILLed stop is the same as this one: nothing ran.) Days later, the next clean stop:
  const next = await pruneRuns(convo, { now: NOW + 3 * DAY, alive: dead });
  assertEquals(next.pruned, runs.slice(0, 4), "every run that became prunable while no stop ran");
  const again = await pruneRuns(convo, { now: NOW + 3 * DAY, alive: dead });
  assertEquals(again.pruned, []);
  assertEquals(again.bytes, 0);
  assert(again.runs.filter((v) => v.alreadyPruned).length === 4);
});

Deno.test("prune: the dry run deletes nothing; a path-named or missing conversation is not judged", async () => {
  const { folder, convo, workdir } = await folderFor("dry");
  const runs = mkRuns(folder, 12, 40);
  writeConvo(convo, [compactionLine(folder, runs[11])]);
  const before = tree(folder);
  const r = await pruneRuns(convo, { now: NOW, alive: dead, dryRun: true });
  assertEquals(r.pruned.length, 2);
  assert(r.bytes > 0);
  assertEquals(tree(folder), before);
  const notes = join(workdir, "notes.jsonl");
  Deno.writeTextFileSync(notes, "");
  assertEquals((await pruneRuns(notes, { now: NOW })).skipped, "not a folder-layout conversation");
  Deno.removeSync(convo);
  assert((await pruneRuns(convo, { now: NOW })).skipped?.startsWith("no conversation file"));
  assertEquals(tree(folder), before.filter((p) => p !== "conversation.jsonl"));
});

Deno.test("prune: a Session writes run.json at START and prunes its conversation's old runs at close", async () => {
  const { workdir, folder, convo } = await folderFor("session");
  // Against the REAL clock: a Session's stop prunes with today's date.
  const old = mkRuns(folder, 11, 40, Date.now());
  writeConvo(convo, [compactionLine(folder, old[10])]);
  const script = join(workdir, "script.json");
  Deno.writeTextFileSync(script, JSON.stringify([{ final: "ok" }]));
  const session = await Session.open({
    workdir,
    provider: "scripted:" + script,
    task: "",
    mode: "interactive",
    sessionFile: convo,
    maxContext: 200_000,
    maxProcesses: 8,
  });
  const rec = JSON.parse(Deno.readTextFileSync(join(session.runDir, "run.json")));
  assertEquals(rec.pid, Deno.pid, "run.json is on disk before the run does anything");
  assert(Math.abs(Date.parse(rec.startedAt) - Date.now()) < 60_000);
  await session.close();
  // 12 runs now (11 old + this one): the oldest two old ones are outside the newest 10 and 40 days old.
  assertEquals(tree(join(folder, old[0])), ["root/trace/history-1.jsonl"]);
  assertEquals(tree(join(folder, old[1])), ["root/trace/history-1.jsonl"]);
  assert(existsSync(join(folder, old[2], "meta.json")));
  assert(existsSync(join(session.runDir, "run.json")), "this run is kept");
  const log = Deno.readTextFileSync(join(session.runDir, "root", "log", "handoff.log"));
  assert(log.includes("pruned 2 old run(s)"), log);
});

Deno.test("prune: at a clean stop the SESSION takes the scratch of every run that is over", async () => {
  // THE RUN'S SCRATCH IS `TMPDIR`, AND `TMPDIR` IS `<runDir>/tmp` (2026-10-01). A per-run state directory
  // needs no variable of its own (`LOOM_APP_STATE_DIR` is gone) — but only if `TMPDIR` is somewhere that dies
  // with the run. Moving it off the OS temp root made the sweep's GUESS unnecessary; it did not make the
  // guess right. A run FOLDER is kept by rules written for the RECORD, so a kept run used to keep its
  // GB-scale scratch with it for the full 14 days (board t20261011-040559-8c3c). This is that whole story
  // through a real Session: the clean stop.
  const { workdir, folder, convo } = await folderFor("tmp-inside");
  // 11 old runs one day apart; the newest 10 + this session's own are kept, so old[0] is doomed and old[2]
  // is not. BOTH are runs that are over - old[2] carries the run.json a killed run leaves behind - so both
  // lose their scratch, and only old[0]'s record goes with its folder.
  const old = mkRuns(folder, 11, 40, Date.now());
  const deadPid = await exitedPid();
  Deno.writeTextFileSync(
    join(folder, old[2], "run.json"),
    JSON.stringify({
      pid: deadPid,
      startedAt: new Date(Date.now() - 40 * 86_400_000).toISOString(),
    }),
  );
  writeConvo(convo, [compactionLine(folder, old[10])]);
  // What a dead run leaves behind, in a run the prune takes AND one it keeps.
  for (const [i, file] of [[0, "doomed.bin"], [2, "kept.bin"]] as const) {
    Deno.mkdirSync(join(folder, old[i], "tmp"), { recursive: true });
    Deno.writeTextFileSync(join(folder, old[i], "tmp", file), "left by a run that is over\n");
  }
  const script = join(workdir, "script.json");
  Deno.writeTextFileSync(script, JSON.stringify([{ final: "ok" }]));
  const session = await Session.open({
    workdir,
    provider: "scripted:" + script,
    task: "",
    mode: "interactive",
    sessionFile: convo,
    maxContext: 200_000,
    maxProcesses: 8,
  });
  try {
    assertEquals(
      session.rollout.tmpDir,
      join(session.runDir, "tmp"),
      "the run's TMPDIR is inside the run directory",
    );
    assertEquals(
      (await Deno.stat(session.rollout.tmpDir)).isDirectory,
      true,
      "and exists for as long as the run does",
    );
  } finally {
    await session.close();
  }
  assertEquals(
    existsSync(join(folder, old[0], "tmp")),
    false,
    "a pruned run's scratch goes with it",
  );
  assertEquals(
    existsSync(join(folder, old[0], "tmp", "doomed.bin")),
    false,
    "...including what was in it",
  );
  assertEquals(
    existsSync(join(folder, old[0], "root", "trace", "history-1.jsonl")),
    true,
    "and only the root archives stay, as for every other pruned run",
  );
  // THE KEPT RUN. Rules 1 and 3 hold its record, and its scratch goes anyway...
  assertEquals(
    existsSync(join(folder, old[2], "tmp", "kept.bin")),
    false,
    "a run the keep rules hold still loses its scratch",
  );
  assertEquals(existsSync(join(folder, old[2], "tmp")), false, "and the directory with it");
  // ...while every record the card names is untouched.
  assert(existsSync(join(folder, old[2], "meta.json")), "meta.json");
  assert(existsSync(join(folder, old[2], "prompt", "system-aaaa.md")), "prompt/");
  assert(existsSync(join(folder, old[2], "root", "log", "handoff.log")), "root/log/");
  assert(existsSync(join(folder, old[2], "root", "trace", "trace.jsonl")), "the agent trace");
  assert(existsSync(join(folder, old[2], "root", "trace", "history-1.jsonl")), "the archive");
  assert(
    existsSync(join(folder, old[2], "root", "agents", "sub", "trace", "history-1.jsonl")),
    "a sub-agent archive",
  );
  // AND THE RUN'S OWN LOG SAYS SO, which is where a person looks after a quit: the START sweep's line
  // first (it took old[2]'s scratch on the way in), then the stop's own prune line.
  const log = Deno.readTextFileSync(join(session.runDir, "root", "log", "handoff.log"));
  assert(log.includes("removed the scratch (tmp/) of 1 run(s) that are over"), log);
  assert(log.includes("pruned 2 old run(s)"), log);
});

function tree(dir: string, pre = ""): string[] {
  const out: string[] = [];
  for (const e of Deno.readDirSync(dir)) {
    const rel = pre + e.name;
    if (e.isDirectory) out.push(...tree(join(dir, e.name), rel + "/"));
    else out.push(rel);
  }
  return out.sort();
}

async function du(dir: string): Promise<number> {
  let n = 0;
  for await (const e of Deno.readDir(dir)) {
    const p = join(dir, e.name);
    n += e.isDirectory ? await du(p) : (await Deno.stat(p)).size;
  }
  return n;
}

Deno.test("prune: the keep rules are the constants — no option can move them (modes round 2)", () => {
  // `keepNewest` and `keepDays` were options that nothing — production, test or tool — ever passed:
  // a second way to spell rules 1 and 2 that no caller used. Deleted; this pins that they stay gone.
  // @ts-expect-error keepNewest is not an option
  const a: PruneOptions = { keepNewest: 1 };
  // @ts-expect-error keepDays is not an option
  const b: PruneOptions = { keepDays: 1 };
  assertEquals([a, b].length, 2);
});

// ==================================================================================================
// THE SCRATCH OF A RUN THAT IS OVER (board t20261011-040559-8c3c)
//
// The keep rules above are for the RECORD, and the two are three orders of magnitude apart: one
// measured run's scratch was 1.02 GB / 13,016 files while its whole record was 9.5 MB / 26 files.
// Kept runs therefore used to keep their `tmp/` for the full 14 days, which is what Xiaohu reported
// twice: 'loom 在退出的时候应该清理自己的 tmp folder，不要等 14 天'.
//
// So a clean stop takes the scratch of EVERY run whose process is gone, whatever keeps its record; a
// live run is not touched at all; and the records the card names (root/trace archives, meta.json,
// prompt/, root/log/) stay exactly where they were.
// ==================================================================================================

/** The pid of a process that has already exited: proof of death that needs no stubbed `alive`. */
async function exitedPid(): Promise<number> {
  const child = new Deno.Command("true").spawn();
  await child.status;
  return child.pid;
}

/** A run's scratch (its `$TMPDIR`), with real bytes in it: 'gone' and 'untouched' are both measurable. */
function mkScratch(run: string, file = "scratch.bin", bytes = 4096): string {
  Deno.mkdirSync(join(run, "tmp"), { recursive: true });
  Deno.writeTextFileSync(join(run, "tmp", file), "s".repeat(bytes));
  return join(run, "tmp");
}

/**
 * True once `path` is gone, or when the deadline passes and it is still there.
 *
 * A DEADLINE, not a sleep: a background `rm` starts in milliseconds and finishes when it finishes, and this
 * machine has four other agents on it. The point of the wait is to give the child a fair chance, not to
 * measure it.
 */
async function goneBy(path: string, ms = 10_000): Promise<boolean> {
  const until = Date.now() + ms;
  for (;;) {
    try {
      await Deno.stat(path);
    } catch {
      return true;
    }
    if (Date.now() >= until) return false;
    await new Promise((r) => setTimeout(r, 25));
  }
}
interface ScratchFixture {
  folder: string;
  convo: string;
  /** Kept by NO rule: pruned whole, so its scratch goes with its folder. */
  doomed: string[];
  /** Outside the newest ten and younger than 14 days, so rule 2 ALONE holds its record. */
  rn0: string;
  /** Inside the newest ten: rule 1. */
  middle: string;
  /** The run the compaction marker names: rules 1 and 3, and the archive that must survive. */
  newest: string;
  /** This process's own run: rule 4, alive, and not one byte of it may move. */
  live: string;
  /** Kept by rule 2 and holding NO run.json: nothing proves its process is gone. */
  noRecord: string;
}

/**
 * A session folder with one run per keep rule, plus a doomed one, a live one and a recordless one.
 *
 * One clock, laid out so each rule is represented and no two of the claims below can be confused:
 * three runs 40-42 days old (no rule keeps them), eleven minutes apart 5-10 minutes ago (the newest
 * ten), a compaction marker in the newest of those, and this process's own run stamped now - which is
 * what pushes `rn0` out of the newest ten and makes rule 2 the only one holding its record.
 */
async function scratchFixture(): Promise<ScratchFixture> {
  const { folder, convo } = await folderFor("scratch");
  const deadPid = await exitedPid();
  const dead = (t: number): RunStart => ({ pid: deadPid, startedAt: new Date(t).toISOString() });
  const doomed = [0, 1, 2].map((i) => mkRun(folder, NOW - (40 + i) * DAY));
  const at = (i: number) => NOW - (600 - i * 30) * 1000;
  const cluster = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((i) =>
    mkRun(folder, at(i), { archives: ["history-1.jsonl"], start: dead(at(i)) })
  );
  const noRecord = mkRun(folder, NOW - 3_600_000, { archives: ["history-1.jsonl"] });
  const live = mkRun(folder, NOW, {
    archives: ["history-1.jsonl"],
    start: { pid: Deno.pid, startedAt: new Date().toISOString() },
  });
  writeConvo(convo, [compactionLine(folder, cluster[10])]);
  return {
    folder,
    convo,
    doomed,
    rn0: cluster[0],
    middle: cluster[5],
    newest: cluster[10],
    live,
    noRecord,
  };
}

Deno.test("prune: the scratch of a run that is OVER goes at a clean stop, whatever keeps its record", async () => {
  const f = await scratchFixture();
  for (const n of [f.rn0, f.middle, f.newest, f.noRecord, f.live]) mkScratch(join(f.folder, n));
  // What each rule says, so the assertions below cannot pass for the wrong reason.
  const r = await pruneRuns(f.convo, { now: NOW, budgetMs: 60_000 });
  assertEquals(
    verdict(r, f.doomed[0]).keep,
    [],
    "no rule keeps a 40-day-old run outside the newest ten",
  );
  assertEquals(verdict(r, f.rn0).keep, ["young"], "rule 2 alone");
  assert(verdict(r, f.middle).keep.includes("newest"), "rule 1");
  assertEquals(verdict(r, f.newest).keep, ["newest", "young", "since-compaction"], "rules 1 and 3");
  // NOTE: the live run's keep is rule 1, not rule 4 - the liveness rule is only consulted for a run
  // the keep rules do NOT hold. The scratch pass must ask liveness SEPARATELY, for every run.
  assert(verdict(r, f.live).keep.includes("newest"), "kept by rule 1");
  // 1. THE SCRATCH OF EVERY RUN THAT IS OVER IS GONE, kept record or not.
  for (const n of [f.rn0, f.middle, f.newest]) {
    assertEquals(existsSync(join(f.folder, n, "tmp")), false, "scratch of a KEPT run: " + n);
  }
  assertEquals(r.scratchSwept.sort(), [f.middle, f.newest, f.rn0].sort());
  // ...and a pruned run's went with its folder, archive or no archive.
  assertEquals(existsSync(join(f.folder, f.doomed[0], "tmp")), false);
  // 2. THE RECORDS STAY, every one the card names.
  for (const n of [f.rn0, f.middle, f.newest]) {
    const run = join(f.folder, n);
    assert(existsSync(join(run, "meta.json")), "meta.json: " + n);
    assert(existsSync(join(run, "prompt", "system-aaaa.md")), "prompt/: " + n);
    assert(existsSync(join(run, "root", "log", "handoff.log")), "root/log/: " + n);
    assert(existsSync(join(run, "root", "trace", "history-1.jsonl")), "the archive: " + n);
    assert(existsSync(join(run, "root", "trace", "trace.jsonl")), "the live trace: " + n);
    assert(
      existsSync(join(run, "root", "agents", "sub", "trace", "history-1.jsonl")),
      "a sub-agent archive: " + n,
    );
  }
  // 3. A RECORDLESS RUN IS NOT A CANDIDATE: nothing proves its process is gone (see `scratchKept`).
  assert(existsSync(join(f.folder, f.noRecord, "tmp")), "a run with no run.json keeps its scratch");
  assert(
    r.scratchKept.some((k) => k.name === f.noRecord),
    "and says so: " + JSON.stringify(r.scratchKept),
  );
  // 4. AND THE LINE A PERSON READS NAMES WHAT WENT, so the log of a stop answers the question without
  // anyone re-deriving it from the tree.
  const line = pruneLine(r)!;
  assert(line.includes("removed the scratch (tmp/) of 3 run(s) that are over"), line);
  assertEquals(r.scratchRemovals.length, 3, "the removals are handed out for a test to await");
});

Deno.test("prune: a LIVE run's scratch is untouched, byte for byte", async () => {
  const f = await scratchFixture();
  mkScratch(join(f.folder, f.live), "live.bin", 8192);
  const scratch = join(f.folder, f.live, "tmp");
  const before = tree(scratch).map((p) => p + ":" + Deno.statSync(join(scratch, p)).size);
  const r = await pruneRuns(f.convo, { now: NOW, budgetMs: 60_000 });
  assertEquals(existsSync(scratch), true, "the live run's scratch is still there");
  assertEquals(tree(scratch).map((p) => p + ":" + Deno.statSync(join(scratch, p)).size), before);
  assertEquals(
    Deno.readTextFileSync(join(scratch, "live.bin")),
    "s".repeat(8192),
    "and its bytes are the same ones",
  );
  assert(!r.scratchSwept.includes(f.live), "a live run is never swept");
  assert(
    r.scratchKept.some((k) => k.name === f.live && /alive/.test(k.why)),
    "and is reported as alive: " + JSON.stringify(r.scratchKept),
  );
});

Deno.test("prune: scratch the budget cannot reach is LEFT on disk, named, and taken next time", async () => {
  const f = await scratchFixture();
  for (const n of [f.rn0, f.middle, f.newest]) mkScratch(join(f.folder, n));
  // `scratchHandOff: false` HERE ON PURPOSE: this is the claim for a host that cannot hand a tree to a
  // background `rm` (no `rm`, a Windows host). With the handoff on - the default, and the fix for the
  // 1.8 GB left on disk on 2026-10-21 - a spent budget STARTS one instead, which is the test below.
  const cut = await pruneRuns(f.convo, {
    now: NOW,
    budgetMs: 60_000,
    scratchBudgetMs: -1,
    scratchHandOff: false,
  });
  assertEquals(cut.scratchSwept, [], "a spent budget removes NOTHING");
  assertEquals(
    cut.scratchLeft.length,
    3,
    "and names every path it left: " + JSON.stringify(cut.scratchLeft),
  );
  for (const p of cut.scratchLeft) assert(p.startsWith(f.folder) && p.endsWith("/tmp"), p);
  assert(cut.scratchLeft.includes(join(f.folder, f.middle, "tmp")));
  for (const n of [f.rn0, f.middle, f.newest]) {
    assert(existsSync(join(f.folder, n, "tmp")), "still on disk: " + n);
  }
  const next = await pruneRuns(f.convo, { now: NOW, budgetMs: 60_000 });
  assertEquals(
    next.scratchSwept.sort(),
    [f.middle, f.newest, f.rn0].sort(),
    "the next stop catches up",
  );
  assertEquals(next.scratchLeft, []);
});

Deno.test("prune: a spent budget HANDS the scratch to a background rm -rf instead of naming it", async () => {
  // THE FIX FOR A REAL LEAK (t20261021-003316). Three trees were measured on this machine on 2026-10-21:
  // 668 MB / 93,778 entries, 110 MB / 33,509 entries, and 107 MB of a live run's own scratch. At the
  // measured ~2,500 entries/s the two big ones need ~38 s and ~13 s, against a budget that is one second
  // because it may not outlast `STALL_MS`. Naming such a path for the next stop retired the same doomed
  // attempt one process later, and the process that gave up was gone before it finished.
  //
  // So: not named, HANDED. `scratchBudgetMs: -1` is a budget already spent, which is the branch that used
  // to leave every path on disk, and the tree must still go - removed by a child that outlives this call.
  const f = await scratchFixture();
  const trees = [f.rn0, f.middle, f.newest].map((n) => mkScratch(join(f.folder, n)));
  const cut = await pruneRuns(f.convo, { now: NOW, budgetMs: 60_000, scratchBudgetMs: -1 });
  assertEquals(cut.scratchLeft, [], "nothing is named as a leftover: the work was given away");
  assertEquals(
    cut.scratchHandedOff.length,
    3,
    "and every path is named as handed off: " + JSON.stringify(cut.scratchHandedOff),
  );
  assert(cut.scratchHandedOff.includes(join(f.folder, f.middle, "tmp")));
  for (const t of trees) {
    assert(await goneBy(t), "the handed-off tree is removed by the child: " + t);
  }
  const line = pruneLine(cut)!;
  assert(
    line.includes("handed the scratch of 3 run(s) to a background rm -rf"),
    line,
  );
});
Deno.test("prune: a DRY RUN takes no scratch and says what it would give back", async () => {
  const f = await scratchFixture();
  for (const n of [f.rn0, f.middle, f.newest]) mkScratch(join(f.folder, n), "blob.bin", 2048);
  const before = tree(f.folder);
  const r = await pruneRuns(f.convo, { now: NOW, budgetMs: 60_000, dryRun: true });
  assertEquals(tree(f.folder), before, "a dry run deletes nothing at all");
  assertEquals(
    r.scratchSwept.sort(),
    [f.middle, f.newest, f.rn0].sort(),
    "but says whose scratch would go",
  );
  assertEquals(r.scratchBytes, 3 * 2048, "and how many bytes that is");
});

Deno.test("sweep: the START sweep takes a dead run's scratch with no conversation to judge", async () => {
  // A run that is SIGKILLed runs no handler, so its own stop never came - and a conversation nobody
  // reopens never gets a later clean stop either. This is the other door, and it had to cost the
  // refusal in `pruneRuns` that used to stop everything when `conversation.jsonl` was missing: a fresh
  // session folder has no conversation file at all, and NOTHING about a run's scratch depends on one.
  const { folder, convo } = await folderFor("start-sweep");
  const deadPid = await exitedPid();
  const dead = (t: number) => ({ pid: deadPid, startedAt: new Date(t).toISOString() });
  const killed = mkRun(folder, Date.now() - 3 * DAY, { start: dead(Date.now() - 3 * DAY) });
  const live = mkRun(folder, Date.now() - 2 * DAY, {
    start: { pid: Deno.pid, startedAt: new Date().toISOString() },
  });
  mkScratch(join(folder, killed), "killed.bin");
  mkScratch(join(folder, live), "live.bin", 8192);
  assert(!existsSync(convo), "no conversation file: rule 3 cannot be judged at all");
  const r = await sweepRunScratch(convo);
  // NOTHING IS REFUSED, because nothing is judged: the refusal the stop makes here (`every run is kept`)
  // is about the RECORD, and this call never looks at one.
  assertEquals(r.skipped, undefined);
  assertEquals(r.runs, [], "no run is judged against keep rules that cannot be read");
  assertEquals(r.pruned, [], "and the start sweep prunes no RUN: only scratch");
  assertEquals(r.scratchSwept, [killed]);
  assertEquals(existsSync(join(folder, killed, "tmp")), false, "the killed run's scratch is gone");
  assert(existsSync(join(folder, killed, "meta.json")), "its record is not");
  assert(existsSync(join(folder, killed, "prompt", "system-aaaa.md")), "nor its prompt");
  assert(existsSync(join(folder, killed, "root", "trace", "trace.jsonl")), "nor its trace");
  assert(existsSync(join(folder, killed, "root", "log", "handoff.log")), "nor its log");
  assertEquals(
    Deno.readTextFileSync(join(folder, live, "tmp", "live.bin")),
    "s".repeat(8192),
    "a live run's scratch is not read, let alone removed",
  );
  await Promise.all(r.scratchRemovals);
});

Deno.test("sweep: Session.open runs it, before the run it is starting exists", async () => {
  const { workdir, folder, convo } = await folderFor("start-sweep-session");
  const deadPid = await exitedPid();
  const killed = mkRun(folder, Date.now() - 3 * DAY, {
    start: { pid: deadPid, startedAt: new Date(Date.now() - 3 * DAY).toISOString() },
  });
  mkScratch(join(folder, killed), "killed.bin");
  const script = join(workdir, "script.json");
  Deno.writeTextFileSync(script, JSON.stringify([{ final: "ok" }]));
  const session = await Session.open({
    workdir,
    provider: "scripted:" + script,
    task: "",
    mode: "interactive",
    sessionFile: convo,
    maxContext: 200_000,
    maxProcesses: 8,
  });
  // Read the log BEFORE the close: nothing was said with a scripted provider nothing drove, so the stop
  // removes this run's folder entirely (`#pruneIfNothingWasSaid`).
  const log = Deno.readTextFileSync(join(session.runDir, "root", "log", "handoff.log"));
  assert(log.includes("removed the scratch (tmp/) of 1 run(s) that are over"), log);
  // The scratch is ALREADY gone at this point, which is the claim: the log line above was written by the
  // sweep at OPEN, and the close has not run yet.
  assertEquals(existsSync(join(folder, killed, "tmp")), false, "taken at OPEN, before the close");
  await session.close();
  assertEquals(existsSync(join(folder, killed, "tmp")), false, "gone by the time the run started");
  assert(existsSync(join(folder, killed, "meta.json")), "and its record is still there");
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
