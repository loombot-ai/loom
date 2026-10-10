// The stop-time run prune (loom/prune_runs.ts): one test per keep-rule, each rule ALONE keeping a run
// the other three would delete; a run failing all four pruned; the root archive chain surviving a prune
// and still resolving; a live process's run kept (real ps, real pids); a skipped or cut-short stop caught
// up by the next; the dry run deleting nothing; and a real Session writing run.json at start and pruning
// at close. Everything happens under Deno.makeTempDir.
import { assert, assertEquals } from "@std/assert";
import { existsSync } from "@std/fs";
import { join } from "@std/path";
import { type PruneOptions, pruneRuns, type RunStart } from "../loom/prune_runs.ts";
import { Session } from "../loom/session.ts";

const DAY = 86_400_000;
const NOW = Date.parse("2026-11-01T12:00:00Z");

function stamp(t: number): string {
  return "run-" + new Date(t).toISOString().replace(/[-:]/g, "").replace(/\..*/, "");
}

async function folderFor(
  prefix: string,
): Promise<{ workdir: string; folder: string; convo: string }> {
  const workdir = await Deno.makeTempDir({ prefix: "loom-prune-" + prefix + "-" });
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
  w("root/agents/sub/trace/compacted-1.jsonl", "sub-agent archive\n");
  for (const a of extra.archives ?? []) w("root/trace/" + a, "archived\n");
  if (extra.start) w("run.json", JSON.stringify(extra.start));
  return name;
}

function compactionLine(folder: string, run: string, n = 1): string {
  const path = join(folder, run, "root", "trace", "compacted-" + n + ".jsonl");
  return JSON.stringify({
    role: "user",
    from: "loom",
    about: { kind: "compaction" },
    content: [{
      type: "text",
      text:
        "[loom] The first 9 messages of this conversation were compacted to keep it inside the " +
        "context limit. Nothing was lost: the full text is in " + path + " — read any of it.",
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
      mkRun(folder, base - (ageDays + (n - 1 - i)) * DAY, { archives: ["compacted-1.jsonl"] }),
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
  const sub = join(f2, r2[11], "root", "agents", "x", "trace", "compacted-1.jsonl");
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
    archives: ["compacted-1.jsonl"],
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
  Deno.removeSync(join(folder, runs[1], "root", "trace", "compacted-1.jsonl"));
  // The chain: runs[12]'s archive begins with the summary naming runs[2]'s, which names runs[0]'s.
  const arch = (run: string) => join(folder, run, "root", "trace", "compacted-1.jsonl");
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
    "root/trace/compacted-1.jsonl",
    "root/trace/quarantined-1.jsonl",
  ]);
  assertEquals(tree(join(folder, runs[2])), ["root/trace/compacted-1.jsonl"]);
  assert(!existsSync(join(folder, runs[1])), "a run with no root archive is removed entirely");
  // Follow the chain from the conversation, the way the model would.
  let path: string | undefined = arch(runs[12]);
  const seen: string[] = [];
  while (path) {
    seen.push(path);
    const first: string = Deno.readTextFileSync(path).split("\n")[0];
    path = first.match(/(\/\S+compacted-\d+\.jsonl)/)?.[1];
    if (path === arch(oldest)) {
      assertEquals(Deno.readTextFileSync(path), "archived\n");
      seen.push(path);
      break;
    }
  }
  assertEquals(seen, [arch(runs[12]), arch(runs[2]), arch(oldest)]);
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
  assertEquals(tree(join(folder, old[0])), ["root/trace/compacted-1.jsonl"]);
  assertEquals(tree(join(folder, old[1])), ["root/trace/compacted-1.jsonl"]);
  assert(existsSync(join(folder, old[2], "meta.json")));
  assert(existsSync(join(session.runDir, "run.json")), "this run is kept");
  const log = Deno.readTextFileSync(join(session.runDir, "root", "log", "handoff.log"));
  assert(log.includes("pruned 2 old run(s)"), log);
});

Deno.test("prune: a run's TMPDIR is INSIDE its run folder and is swept with it", async () => {
  // THE RUN'S SCRATCH IS `TMPDIR`, AND `TMPDIR` IS `<runDir>/tmp` (2026-10-01). A per-run state directory
  // needs no variable of its own (`LOOM_APP_STATE_DIR` is gone) — but only if `TMPDIR` is somewhere that dies
  // with the run. That is the whole reason it moved off the OS temp root: a run killed with a suite's worth of
  // files in it left them there, and the sweep for them had to guess staleness from a pid and an age. Here the
  // guess is gone, because deleting the run folder takes its scratch with it — which is what this pins, from
  // both ends: the live session's, and a dead run's leftovers going with the prune.
  const { workdir, folder, convo } = await folderFor("tmp-inside");
  // 11 old runs one day apart; the newest 10 + this session's own are kept, so old[0] is doomed and old[2] is not.
  const old = mkRuns(folder, 11, 40, Date.now());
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
    existsSync(join(folder, old[0], "root", "trace", "compacted-1.jsonl")),
    true,
    "and only the root archives stay, as for every other pruned run",
  );
  assertEquals(
    existsSync(join(folder, old[2], "tmp", "kept.bin")),
    true,
    "a run the prune keeps keeps its scratch",
  );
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
