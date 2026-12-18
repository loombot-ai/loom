// The run prune (loom/prune_runs.ts), which runs only when a person asks (`loom --doctor`, loombot's DELETE):
// one test per keep rule, each rule ALONE keeping a run the others would delete — rule 4 being "unsealed",
// the run's own writer never having closed it; the root archives surviving a prune in BOTH stored forms and
// the chain still resolving through `readRunFile`; a cut-short prune caught up by the next; the dry run
// deleting nothing; and a real Session that prunes NOTHING at its close, sweeps no other run's scratch at its
// start, and SEALS its own run with its trace compressed. Everything happens under Deno.makeTempDir.
import { assert, assertEquals } from "@std/assert";
import { existsSync } from "@std/fs";
import { join } from "@std/path";
import {
  isSealed,
  KEEP_NEWEST,
  type PruneOptions,
  pruneRuns,
  sealRun,
} from "../loom/prune_runs.ts";
import { compressFinal, readRunText } from "../loom/run_gzip.ts";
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

/**
 * A run as a real one looks: meta.json, a root trace, a log, a sub-agent WITH its own archive, and a
 * run.json — SEALED unless asked otherwise, since a sealed run is the only kind the prune may take.
 * `record: false` is a run with no run.json at all (it predates the record, or its start could not write).
 */
function mkRun(
  folder: string,
  t: number,
  extra: { archives?: string[]; sealed?: boolean; record?: boolean } = {},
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
  if (extra.record !== false) {
    w(
      "run.json",
      JSON.stringify({
        pid: 1,
        startedAt: new Date(t).toISOString(),
        ...(extra.sealed === false ? {} : { sealedAt: new Date(t + 60_000).toISOString() }),
      }),
    );
  }
  return name;
}

/** The message a compaction leaves, in the shape `loom/compact.ts` writes it: summary, then pointer. */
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
        "you need a detail this summary omits (read() opens it by this name once it is kept gzipped, " +
        "as .gz beside it).",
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

/** n sealed runs, one day apart, the newest ageDays old at NOW. Oldest first. */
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

Deno.test("prune: rule 1 ALONE keeps the 10 newest runs, old and before the last compaction", async () => {
  const { folder, convo } = await folderFor("newest");
  const runs = mkRuns(folder, 12, 40); // all 40+ days old
  writeConvo(convo, [compactionLine(folder, runs[11])]); // compaction in the newest: rule 3 keeps only it
  const r = await pruneRuns(convo, { now: NOW });
  assertEquals(r.pruned, [runs[0], runs[1]], "the two runs outside the newest 10 go");
  for (const n of runs.slice(2, 11)) assertEquals(verdict(r, n).keep, ["newest"], n);
  assert(existsSync(join(folder, runs[2], "meta.json")), "a kept run is untouched");
});

Deno.test("prune: rule 2 ALONE keeps a run younger than 14 days outside the newest 10", async () => {
  const { folder, convo } = await folderFor("young");
  const runs = mkRuns(folder, 12, 1); // 1..12 days old
  writeConvo(convo, [compactionLine(folder, runs[11])]);
  const r = await pruneRuns(convo, { now: NOW, dryRun: true });
  assertEquals(r.pruned, []);
  assertEquals(verdict(r, runs[0]).keep, ["young"]);
  assertEquals(verdict(r, runs[1]).keep, ["young"]);
  // The same runs, 30 days later: nothing but age was keeping them.
  const later = await pruneRuns(convo, { now: NOW + 30 * DAY, dryRun: true });
  assertEquals(later.pruned, [runs[0], runs[1]]);
});

Deno.test("prune: a run 3 days old is kept by `young`, judged on the WALL clock", async () => {
  // Ten runs a MINUTE apart take every seat rule 1 has, so the eleventh - three days old - is outside the
  // newest ten and judged on its age alone, with no `now` option: the prune reads the wall clock.
  const { folder, convo } = await folderFor("young-three-days");
  const t0 = Date.now();
  const recent = Array.from(
    { length: KEEP_NEWEST },
    (_, i) => mkRun(folder, t0 - (10 - i) * 60_000),
  );
  const threeDays = mkRun(folder, t0 - 3 * DAY);
  // A compaction NAMING the newest is what switches rule 3 off for an older run.
  writeConvo(convo, [compactionLine(folder, recent[recent.length - 1])]);
  const r = await pruneRuns(convo, { dryRun: true });
  assertEquals(verdict(r, threeDays).keep, ["young"]);
  for (const n of recent) assert(verdict(r, n).keep.includes("newest"), "a seat of rule 1: " + n);
  assertEquals(r.pruned, []);
});

Deno.test("prune: a run older than KEEP_DAYS that the conversation's compaction NAMES is kept", async () => {
  const { folder, convo } = await folderFor("compaction-named");
  const t0 = Date.now();
  const named = mkRun(folder, t0 - 20 * DAY, { archives: ["history-1.jsonl"] });
  const newer = Array.from(
    { length: KEEP_NEWEST },
    (_, i) => mkRun(folder, t0 - (10 - i) * 60_000),
  );
  writeConvo(convo, [compactionLine(folder, named)]);
  const r = await pruneRuns(convo, { dryRun: true });
  assertEquals(
    r.lastCompaction,
    named,
    "the conversation names it, and that is where rule 3 reads it",
  );
  assertEquals(verdict(r, named).keep, ["since-compaction"]);
  for (const n of newer) assert(verdict(r, n).keep.includes("newest"), n);
  assertEquals(r.pruned, []);
});

Deno.test("prune: rule 3 ALONE keeps the root's last compaction run and newer; never-compacted keeps all", async () => {
  const { folder, convo } = await folderFor("compaction");
  const runs = mkRuns(folder, 12, 40);
  writeConvo(convo, [compactionLine(folder, runs[1], 3)]);
  const r = await pruneRuns(convo, { now: NOW });
  assertEquals(r.lastCompaction, runs[1]);
  assertEquals(verdict(r, runs[1]).keep, ["since-compaction"]);
  assertEquals(r.pruned, [runs[0]]);

  const { folder: f2, convo: c2 } = await folderFor("never");
  const r2 = mkRuns(f2, 12, 40);
  writeConvo(c2, []); // no compaction marker at all
  const never = await pruneRuns(c2, { now: NOW });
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
  assertEquals((await pruneRuns(c2, { now: NOW, dryRun: true })).pruned, []);
});

Deno.test("prune: rule 4 ALONE keeps a run its writer never SEALED - no pid, no ps", async () => {
  // THE RULE THAT REPLACED THE LIVENESS CHECK. Three runs of the same age, outside every other rule: one
  // sealed (it goes), one whose run.json has no `sealedAt` (a live run, a killed one, or one written before
  // sealing - kept), and one with no run.json at all (kept). None of them names a pid that matters: the
  // sealed one names pid 1, which is alive, and the unsealed one names THIS process, and neither is read.
  const { folder, convo } = await folderFor("unsealed");
  const runs = mkRuns(folder, 10, 1, Date.now()); // the newest ten, young
  const at = Date.now() - 40 * DAY;
  const sealed = mkRun(folder, at, { archives: ["history-1.jsonl"] });
  const unsealed = mkRun(folder, at - 60_000, { sealed: false });
  const noRecord = mkRun(folder, at - 120_000, { record: false });
  writeConvo(convo, [compactionLine(folder, runs[9])]);
  const dry = await pruneRuns(convo, { dryRun: true });
  assertEquals(verdict(dry, unsealed).keep, ["unsealed"]);
  assertEquals(verdict(dry, noRecord).keep, ["unsealed"]);
  assertEquals(verdict(dry, sealed).keep, []);
  const r = await pruneRuns(convo);
  assertEquals(r.pruned, [sealed]);
  assertEquals(tree(join(folder, unsealed)).length, 6, "the unsealed run is not moved a byte");
  assertEquals(tree(join(folder, sealed)), ["root/trace/history-1.jsonl"]);
  // AND SEALING IT is what makes it a candidate - the run's own close does that (`Session.close`).
  assert(sealRun(join(folder, unsealed)));
  assertEquals((await pruneRuns(convo, { dryRun: true })).pruned, [unsealed]);
  // A run with no record cannot be sealed: a seal is a claim about a record that is there.
  assertEquals(sealRun(join(folder, noRecord)), false);
  assertEquals(isSealed(join(folder, noRecord)), false);
});

Deno.test("prune: an ARCHIVED session keeps only its unsealed runs, however new", async () => {
  const { folder } = await folderFor("archived");
  const t0 = Date.now();
  const sealed = mkRun(folder, t0 - 60_000, { archives: ["history-1.jsonl"] });
  const open = mkRun(folder, t0, { sealed: false });
  const archive = join(folder, "deleted-20261218T000000.jsonl");
  writeConvo(archive, []);
  const r = await pruneRuns(archive);
  assert(r.archived);
  assertEquals(r.pruned, [sealed], "a minute old and still pruned: nothing will read it again");
  assertEquals(
    verdict(r, open).keep,
    ["unsealed"],
    "a run another process still holds stays whole",
  );
});

Deno.test("prune: a pruned run keeps ONLY its root archives, in either stored form, and the chain resolves", async () => {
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
  // THE ARCHIVES A RUN KEEPS GZIPPED: oldest's and runs[2]'s are `.gz` on disk, as their compactions left them.
  await compressFinal(arch(oldest));
  await compressFinal(arch(runs[2]));
  assert(existsSync(arch(oldest) + ".gz") && !existsSync(arch(oldest)));
  writeConvo(convo, [compactionLine(folder, runs[12])]);
  const kept = (await Deno.stat(arch(oldest) + ".gz")).size + 7; // the .gz and the 7-byte quarantine
  const before = await du(join(folder, oldest)) - kept;
  const dry = await pruneRuns(convo, { now: NOW, dryRun: true });
  assertEquals(
    verdict(dry, oldest).bytes,
    before,
    "a dry run's bytes are the bytes a prune deletes",
  );
  const r = await pruneRuns(convo, { now: NOW });
  assertEquals(r.pruned, [runs[0], runs[1], runs[2]]);
  assertEquals(await du(join(folder, oldest)), kept, "...and deleted all of it but the archives");
  assertEquals(tree(join(folder, oldest)), [
    "root/trace/history-1.jsonl.gz",
    "root/trace/quarantined-1.jsonl",
  ]);
  assertEquals(tree(join(folder, runs[2])), ["root/trace/history-1.jsonl.gz"]);
  assert(!existsSync(join(folder, runs[1])), "a run with no root archive is removed entirely");
  // Follow the chain from the conversation, the way the model would: by the PLAIN name each summary quotes.
  let path: string | undefined = arch(runs[12]);
  const seen: string[] = [];
  while (path) {
    seen.push(path);
    const text: string = await readRunText(path);
    if (path === arch(oldest)) {
      assertEquals(text, "archived\n");
      break;
    }
    path = text.split("\n")[0].match(/(\/\S+history-\d+\.jsonl)/)?.[1];
  }
  assertEquals(seen, [arch(runs[12]), arch(runs[2]), arch(oldest)]);
});

Deno.test("prune: a cut-short prune is caught up by the next; a third changes nothing", async () => {
  const { folder, convo } = await folderFor("catchup");
  const runs = mkRuns(folder, 14, 40);
  writeConvo(convo, [compactionLine(folder, runs[13])]);
  const cut = await pruneRuns(convo, { now: NOW, budgetMs: -1 });
  assert(cut.cutShort);
  assertEquals(cut.pruned, []);
  const next = await pruneRuns(convo, { now: NOW + 3 * DAY });
  assertEquals(next.pruned, runs.slice(0, 4), "every run that became prunable meanwhile");
  const again = await pruneRuns(convo, { now: NOW + 3 * DAY });
  assertEquals(again.pruned, []);
  assertEquals(again.bytes, 0);
  assertEquals(
    again.runs.filter((v) => v.alreadyPruned).length,
    4,
    "already pruned, not 'unsealed'",
  );
});

Deno.test("prune: the dry run deletes nothing; a path-named or missing conversation is not judged", async () => {
  const { folder, convo, workdir } = await folderFor("dry");
  const runs = mkRuns(folder, 12, 40);
  writeConvo(convo, [compactionLine(folder, runs[11])]);
  const before = tree(folder);
  const r = await pruneRuns(convo, { now: NOW, dryRun: true });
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

Deno.test("prune: a Session prunes NOTHING at its close and sweeps no other run's scratch - it SEALS its own run", async () => {
  // THE AUTOMATIC PRUNE IS GONE (2026-12-18). Eleven sealed runs 40 days old, two outside the newest ten:
  // the old stop pruned those two, and the old start took every older run's `tmp/`. Now both stay exactly
  // as they were, and what the close does to its OWN run is seal it, with its root trace kept gzipped.
  const { workdir, folder, convo } = await folderFor("session");
  const old = mkRuns(folder, 11, 40, Date.now());
  writeConvo(convo, [compactionLine(folder, old[10])]);
  Deno.mkdirSync(join(folder, old[0], "tmp"), { recursive: true });
  Deno.writeTextFileSync(join(folder, old[0], "tmp", "left.bin"), "a killed run's scratch\n");
  const before = tree(folder);
  const script = join(workdir, "script.json");
  Deno.writeTextFileSync(script, JSON.stringify([{ final: "ok-from-the-script" }]));
  const session = await Session.open({
    workdir,
    provider: "scripted:" + script,
    task: "say ok",
    sessionFile: convo,
    maxContext: 200_000,
    maxProcesses: 8,
  });
  const rec = JSON.parse(Deno.readTextFileSync(join(session.runDir, "run.json")));
  assertEquals(rec.pid, Deno.pid, "run.json is on disk before the run does anything");
  assertEquals(rec.sealedAt, undefined, "and a running run is not sealed");
  await session.run();
  await session.close();
  const mine = session.runDir.slice(folder.length + 1) + "/";
  assertEquals(
    tree(folder).filter((p) => !p.startsWith(mine) && p !== "conversation.jsonl"),
    before.filter((p) => p !== "conversation.jsonl"),
    "every older run - and the killed one's scratch - is byte for byte where it was",
  );
  assert(isSealed(session.runDir), "the close sealed this run");
  const trace = join(session.runDir, "root", "trace", "trace.jsonl");
  assert(existsSync(trace + ".gz") && !existsSync(trace), "its root trace is kept gzipped");
  assert(
    (await readRunText(trace)).includes("ok-from-the-script"),
    "and reads back by its plain name",
  );
  assert(!existsSync(join(session.runDir, "tmp")), "its OWN scratch went at its clean exit");
});

Deno.test("prune: the keep rules are the constants — no option can move them (modes round 2)", () => {
  // @ts-expect-error keepNewest is not an option
  const a: PruneOptions = { keepNewest: 1 };
  // @ts-expect-error keepDays is not an option
  const b: PruneOptions = { keepDays: 1 };
  // @ts-expect-error alive is gone: no prune asks whether a process is alive
  const c: PruneOptions = { alive: () => true };
  assertEquals([a, b, c].length, 3);
});

Deno.test("prune: a close takes its own run's folder and NEVER a sibling run's record", async () => {
  // `#pruneIfNothingWasSaid` removes this run's folder and then the SESSION folder - the second one only
  // when this run was its only tenant. That tenant rule is what protects every older run's record.
  const { workdir, folder, convo } = await folderFor("silent-close");
  const keeper = mkRun(folder, Date.now() - 3 * DAY);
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
  assert(existsSync(session.runDir), "the run's folder, before the close");
  await session.close();
  assertEquals(existsSync(session.runDir), false, "the silent close takes this run's folder");
  assert(existsSync(join(folder, keeper, "meta.json")), "and stops at another run's record");
  assert(existsSync(join(folder, keeper, "root", "log", "handoff.log")), "the whole record");
  assert(existsSync(folder), "the session folder itself stays, because it has a tenant");
  const solo = await folderFor("silent-close-solo");
  const soloScript = join(solo.workdir, "script.json");
  Deno.writeTextFileSync(soloScript, JSON.stringify([{ final: "ok" }]));
  const alone = await Session.open({
    workdir: solo.workdir,
    provider: "scripted:" + soloScript,
    task: "",
    mode: "interactive",
    sessionFile: solo.convo,
    maxContext: 200_000,
    maxProcesses: 8,
  });
  await alone.close();
  assertEquals(existsSync(solo.folder), false, "a folder that held nothing but this run goes");
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file.
removeScratchAtEnd();
