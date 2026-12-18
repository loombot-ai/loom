// `loom --doctor`'s RUNS and SCRATCH rows (loom/doctor_runs.ts): what is reported, what is OFFERED (only
// sealed runs outside every keep rule; every scratch folder, with the unsealed ones named), that the offers
// exist only on a terminal, that a yes prunes exactly what was offered and keeps the root archives, and that
// a real `loom --doctor` with no terminal reports the rows and deletes nothing.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { existsSync } from "@std/fs";
import { fromFileUrl, join } from "@std/path";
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
} from "../loom/doctor_runs.ts";
import { compressFinal, readRunText } from "../loom/run_gzip.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const DAY = 86_400_000;

function stamp(t: number): string {
  return "run-" + new Date(t).toISOString().replace(/[-:]/g, "").replace(/\..*/, "");
}

function mkRun(folder: string, t: number, opts: { sealed?: boolean; tmp?: number } = {}): string {
  const name = stamp(t);
  const run = join(folder, name);
  const w = (p: string, s: string) => {
    Deno.mkdirSync(join(run, p, ".."), { recursive: true });
    Deno.writeTextFileSync(join(run, p), s);
  };
  w("meta.json", "{}");
  w("root/trace/trace.jsonl.gz", "z".repeat(500));
  w("root/trace/history-1.jsonl.gz", "archived");
  w(
    "run.json",
    JSON.stringify({
      pid: 1,
      startedAt: new Date(t).toISOString(),
      ...(opts.sealed === false ? {} : { sealedAt: new Date(t + 1000).toISOString() }),
    }),
  );
  if (opts.tmp) w("tmp/scratch.bin", "s".repeat(opts.tmp));
  return name;
}

/**
 * A workdir with one session: 12 sealed runs 40+ days old (the oldest two are outside the newest ten), one
 * UNSEALED run older still, scratch left in a sealed run and in the unsealed one, a never-compacted-past
 * conversation whose last compaction names the newest run, and a bare `.loom/runs/<run>` with scratch.
 */
async function fixture() {
  const workdir = await scratchDir("loom-doctor-runs-");
  const folder = join(workdir, ".loom", "sessions", "s1");
  Deno.mkdirSync(folder, { recursive: true });
  const now = Date.now();
  const sealed = Array.from({ length: 12 }, (_, i) => mkRun(folder, now - (40 + 11 - i) * DAY));
  const unsealed = mkRun(folder, now - 60 * DAY, { sealed: false, tmp: 3000 });
  // scratch a quit handed to a background rm that never finished, in a sealed run the rules keep
  Deno.mkdirSync(join(folder, sealed[5], "tmp"), { recursive: true });
  Deno.writeTextFileSync(join(folder, sealed[5], "tmp", "left.bin"), "x".repeat(2000));
  const archive = join(folder, sealed[11], "root", "trace", "history-1.jsonl");
  Deno.writeTextFileSync(
    join(folder, "conversation.jsonl"),
    JSON.stringify({
      role: "user",
      from: "loom",
      about: { kind: "compaction" },
      content: "The full text is in " + archive,
    }) + "\n",
  );
  const bare = mkRun(join(workdir, ".loom", "runs"), now, { sealed: false, tmp: 1000 });
  return { workdir, folder, sealed, unsealed, bare };
}

Deno.test("doctor runs: the report offers only SEALED runs outside the keep rules, and lists every scratch", async () => {
  const { workdir, folder, sealed, unsealed } = await fixture();
  const rep = await runsReport(workdir);
  assertEquals(rep.prunable.map((r) => r.name), [sealed[0], sealed[1]]);
  assert(rep.prunable.every((r) => r.bytes > 500), "sized: what a prune would delete");
  assertEquals(rep.unsealed.map((r) => r.name), [unsealed], "counted, never offered");
  assertEquals(
    rep.scratch.map((s) => [s.label.split("/").pop(), s.sealed, s.bytes, s.sized]),
    [[unsealed, false, 3000, true], [sealed[5], true, 2000, true], [
      rep.scratch[2].label.split("/")
        .pop(),
      false,
      1000,
      true,
    ]],
  );
  assertEquals(runsFacts(rep).prunable, 2);
  const rows = renderRuns(rep).join("\n");
  assertStringIncludes(rows, "RUNS      old runs outside every keep rule");
  assertStringIncludes(rows, "2 sealed runs");
  assertStringIncludes(rows, "not offered: 1 run");
  assertStringIncludes(rows, "SCRATCH   tmp/ a run left behind");
  assertStringIncludes(rows, "NOT SEALED — last modified ");
  assertStringIncludes(rows, "; killed, or still running");
  assertStringIncludes(
    rows,
    "written by a loom from before runs were sealed (those are never offered",
  );
  assert(rep.scratch.every((s) => s.modifiedAt > 0), "each folder carries its last-modified time");
  assertEquals(rep.own, [], "the test process's TMPDIR and cwd are in no run of this workdir");
  // The report deleted nothing.
  for (const n of [...sealed, unsealed]) assert(existsSync(join(folder, n, "meta.json")), n);
});

Deno.test("doctor runs: the questions exist only on a terminal, say what they cost, and name a possibly-live run", async () => {
  const { workdir } = await fixture();
  const rep = await runsReport(workdir);
  assertEquals(pruneOffer(rep, { tty: false }), null, "a piped run asks nothing");
  assertEquals(sealedScratchOffer(rep, { tty: false }), null);
  assertEquals(unsealedScratchOffer(rep, { tty: false }), null);
  const p = pruneOffer(rep, { tty: true })!;
  assert(p.startsWith("Prune 2 old sealed runs (") && p.endsWith("[y/N] "), p);
  assertStringIncludes(p, "root compaction archives are kept");
  // TWO SCRATCH QUESTIONS: the sealed runs' alone, then the unsealed runs', which says one may be live.
  assertEquals(
    sealedScratchOffer(rep, { tty: true }),
    "Remove 1 scratch folder of sealed runs (2.0 KB)? [y/N] ",
  );
  const u = unsealedScratchOffer(rep, { tty: true })!;
  assert(
    u.startsWith("Remove 2 scratch folders of runs that never sealed (4.0 KB)?") &&
      u.endsWith("[y/N] "),
    u,
  );
  assertStringIncludes(u, "STILL RUNNING");
  assertStringIncludes(u, "last-modified times are listed above");
  // Nothing to offer, nothing asked.
  const empty = await runsReport(await scratchDir("loom-doctor-runs-empty-"));
  assertEquals(pruneOffer(empty, { tty: true }), null);
  assertEquals(sealedScratchOffer(empty, { tty: true }), null);
  assertEquals(unsealedScratchOffer(empty, { tty: true }), null);
  assertEquals(compressOffer(empty, { tty: true }), null);
  assertStringIncludes(renderRuns(empty).join("\n"), "none to prune");
});

Deno.test("doctor runs: a yes prunes exactly what was offered, keeps the root archives, and removes the scratch", async () => {
  const { workdir, folder, sealed, unsealed } = await fixture();
  const rep = await runsReport(workdir);
  const said = await pruneOffered(rep);
  assertStringIncludes(said, "pruned 2 runs");
  for (const n of [sealed[0], sealed[1]]) {
    assertEquals(
      [...Deno.readDirSync(join(folder, n, "root", "trace"))].map((e) => e.name),
      ["history-1.jsonl.gz"],
      "a pruned run keeps its root archive, gzipped as it was",
    );
    assert(!existsSync(join(folder, n, "run.json")));
  }
  assert(existsSync(join(folder, unsealed, "meta.json")), "the unsealed run is whole");
  assert(existsSync(join(folder, sealed[2], "meta.json")), "a kept run is whole");
  // A yes to the SEALED question takes only the sealed run's scratch.
  assertStringIncludes(
    await removeScratch(rep, { sealed: true }),
    "removed 1 scratch folder of sealed runs",
  );
  for (const s of rep.scratch) assertEquals(existsSync(s.path), !s.sealed, s.path);
  assertStringIncludes(
    await removeScratch(rep, { sealed: false }),
    "removed 2 scratch folders of unsealed runs",
  );
  for (const s of rep.scratch) assert(!existsSync(s.path), s.path);
  assert(existsSync(join(folder, unsealed, "meta.json")), "and only its tmp/ went");
  // Asked again: nothing left to offer.
  const again = await runsReport(workdir);
  assertEquals([again.prunable.length, again.scratch.length], [0, 0]);
});

Deno.test("doctor runs: no prune or report asks anything of a process - no ps, no kill, no pid", async () => {
  // THE LIVENESS CHECK IS GONE BY CONSTRUCTION (2026-12-18), and this keeps it gone: neither module may spawn
  // a command or signal a pid. A sealed run is over by its writer's word.
  for (const f of ["loom/prune_runs.ts", "loom/doctor_runs.ts"]) {
    const src = await Deno.readTextFile(fromFileUrl(import.meta.resolve("../" + f)));
    for (const bad of ["Deno.Command", "Deno.kill", "snapshot(", "./doctor.ts"]) {
      assert(!src.includes(bad), f + " must not use " + bad);
    }
  }
});

Deno.test("loom --doctor: with no terminal the RUNS and SCRATCH rows are printed, report.json has them, and nothing is deleted", async () => {
  const { workdir, folder, sealed } = await fixture();
  const root = fromFileUrl(import.meta.resolve("../"));
  const { code, stdout, stderr } = await new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", root + "loom/main.ts", "--doctor"],
    cwd: workdir,
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  }).output();
  const out = new TextDecoder().decode(stdout);
  assertEquals(code, 0, new TextDecoder().decode(stderr));
  assertStringIncludes(out, "RUNS      old runs outside every keep rule");
  assertStringIncludes(out, "SCRATCH   tmp/ a run left behind");
  assertEquals(out.includes("[y/N]"), false, "no question without a terminal");
  const facts =
    JSON.parse(await Deno.readTextFile(join(workdir, ".loom", "doctor", "report.json"))).runs;
  assertEquals([facts.prunable, facts.unsealed, facts.scratch], [2, 1, 3]);
  assert(existsSync(join(folder, sealed[0], "meta.json")), "a report deletes nothing");
});

Deno.test("doctor runs: the run holding the doctor's own TMPDIR or cwd is in no question, and the row says so", async () => {
  const { workdir, folder, unsealed, bare } = await fixture();
  // As an agent running `loom --doctor` from its repl: TMPDIR is `<run>/tmp`, cwd somewhere inside the run.
  const rep = await runsReport(workdir, {
    self: [join(folder, unsealed, "tmp"), join(workdir, ".loom", "runs", bare, "root")],
  });
  assertEquals(rep.own.sort(), ["runs/" + bare, "s1/" + unsealed].sort());
  assertEquals(
    rep.scratch.map((s) => s.sealed),
    [true],
    "only the sealed run's scratch is left to offer",
  );
  assertEquals(unsealedScratchOffer(rep, { tty: true }), null, "so no unsealed question at all");
  await removeScratch(rep, { sealed: false });
  assert(
    existsSync(join(folder, unsealed, "tmp", "scratch.bin")),
    "the doctor's own scratch is untouched",
  );
  assertStringIncludes(
    renderRuns(rep).join("\n"),
    "not offered: s1/" + unsealed + " — the run this doctor is running in",
  );
});

Deno.test("doctor runs: final files a SEALED run left plain are offered for compressing, and a yes compresses them", async () => {
  const { workdir, folder, sealed, unsealed } = await fixture();
  // A release whose budget ran out: its streams are still plain. In a sealed run, and in an unsealed one.
  for (const n of [sealed[3], unsealed]) {
    Deno.mkdirSync(join(folder, n, "root", "repl", "default"), { recursive: true });
    Deno.writeTextFileSync(join(folder, n, "root", "repl", "default", "stdout"), "left plain\n");
    Deno.mkdirSync(join(folder, n, "root", "agents", "kid", "trace"), { recursive: true });
    Deno.writeTextFileSync(
      join(folder, n, "root", "agents", "kid", "trace", "trace.jsonl"),
      "{}\n",
    );
  }
  const rep = await runsReport(workdir);
  assertEquals(
    rep.plainFinal.map((p) => p.path.slice(folder.length + 1)).sort(),
    [sealed[3] + "/root/agents/kid/trace/trace.jsonl", sealed[3] + "/root/repl/default/stdout"],
    "only the sealed run's: an unsealed one may still be writing",
  );
  assertStringIncludes(
    renderRuns(rep).join("\n"),
    "PLAIN     final files a sealed run left uncompressed",
  );
  assertEquals(compressOffer(rep, { tty: false }), null);
  assertStringIncludes(
    compressOffer(rep, { tty: true })!,
    "Compress 2 final files sealed runs left plain",
  );
  assertStringIncludes(await compressOffered(rep), "compressed 2 files");
  const out = join(folder, sealed[3], "root", "repl", "default", "stdout");
  assert(!existsSync(out) && existsSync(out + ".gz"));
  assertEquals(await readRunText(out), "left plain\n");
  assert(
    existsSync(join(folder, unsealed, "root", "repl", "default", "stdout")),
    "the unsealed run's is untouched",
  );
  assertEquals((await runsReport(workdir)).plainFinal, []);
});

Deno.test("doctor runs: a FINISHED MERGE'S LEFTOVER (a crash after the .gz rename) is offered, deleted not re-merged, and reads once", async () => {
  const { workdir, folder, sealed } = await fixture();
  const dir = join(folder, sealed[2], "root", "trace");
  const usage = join(dir, "usage.jsonl");
  const rows = '{"at":1,"output":5,"status":"ok"}\n{"at":2,"output":7,"status":"ok"}\n';
  Deno.writeTextFileSync(usage, rows);
  await compressFinal(usage, { append: true });
  Deno.writeTextFileSync(usage, '{"at":2,"output":7,"status":"ok"}\n'); // the merged tail, left by the crash
  assertEquals(await readRunText(usage), rows, "read once before the doctor");
  const rep = await runsReport(workdir);
  assertEquals(rep.plainFinal.map((p) => p.path), [usage]);
  const said = await compressOffered(rep);
  assertStringIncludes(said, "compressed 0 files");
  assertStringIncludes(said, "removed 1 leftover of a finished merge");
  assert(!existsSync(usage) && existsSync(usage + ".gz"));
  assertEquals(await readRunText(usage), rows, "and once after it");
  assertEquals((await runsReport(workdir)).plainFinal, []);
});

removeScratchAtEnd();
