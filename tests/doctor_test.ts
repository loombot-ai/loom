import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import {
  ageShort,
  classify,
  parsePs,
  type Proc,
  pruneSpawnFile,
  recordSpawn,
  render,
  snapshot,
  sweepDeadRuns,
} from "../loom/doctor.ts";
import { withSpawned } from "./spawned.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/**
 * `loom-doctor` must find what nobody will reap, and must NOT touch two things that look like it: a
 * job somebody parked, and a process no marker proves is ours.
 *
 * The last tests are about the COMMAND — `loom --doctor`, which was the `loom-doctor` binary from
 * 2026-09-23 to 2026-10-05 — and they are SUBPROCESSES, because an entry point is a process. Nothing
 * above them would notice the CLI failing to parse the flag, or a report that acted on what it found.
 *
 * EVERY TEST HERE SPAWNS A REAL PROCESS AND ASSERTS ON PID IDENTITY, because the two cheap alternatives
 * both lie. A count of orphans passes by accident on a busy machine (this suite runs in parallel with
 * tests that spawn things), and a synthetic `ps` fixture cannot prove the detector reads real output —
 * so the fixture is used ONLY for the case that cannot be spawned safely: other people's processes.
 *
 * THE SPAWN FORM IS LOAD-BEARING, and both halves were measured:
 *
 *   sh -c 'sh -c "sleep 3671 # marker" >/dev/null 2>&1 & echo $!'
 *
 *   - `sleep 3671; :` and not `sleep 3671`: a shell with ONE simple command EXECs it, and the marker
 *     disappears from argv — `ps` showed a bare `sleep 3671` and the detector rightly ignored it.
 *   - `>/dev/null` on the inner process: a backgrounded grandchild inherits the pipe, so `output()`
 *     waits for the SLEEP rather than the shell. That cost 120 seconds before it was understood.
 *   - the outer shell exits at once, so the inner is reparented to init: a REAL orphan, `ppid 1`, which
 *     is the state the detector's whole ownership argument is about.
 */

/**
 * WHAT A SWEEP WOULD TAKE: the claimed orphans nothing protects — the rule `sweepDeadRuns` applies at
 * loom's own startup, and the rule the report's ORPHANED row is about. It lives in the TEST now because
 * the doctor itself has no kill any more (2026-10-05): `killable` went with `--kill`, and the property
 * these tests were written for — a parked job and an unmarked stranger are never candidates — is still
 * worth measuring, so it is measured here, against the same three fields the sweep filters on.
 */
const sweepCandidates = (findings: ReturnType<typeof classify>) =>
  findings.filter((f) => f.verdict === "orphan" && f.ours && !f.protected && !f.inTree);

/**
 * Paths that do not exist and never will.
 *
 * On purpose, twice over. Rule 3 says a run folder's EXISTENCE means nothing, so the tests must not rely
 * on one being there — and they must not sit under `TMPDIR` either, because under a loom agent `TMPDIR`
 * is itself a `loom-run-…` folder, so a temp directory made inside it is a NESTED run folder and every
 * fake run looked like the live one enclosing it. Measured: it made the dead-run tests pass or fail
 * depending on whether the suite was run from a terminal or from inside loom.
 */
const fake = (kind: string) =>
  "/tmp/loom-doctor-" + kind + "-" + Math.random().toString(16).slice(2, 10);
const fakeRun = () => fake("box") + "/loom-run-" + Math.random().toString(16).slice(2, 18);
/** A marker-carrying process with no parent left — the shape of every leak on the machine tonight. */
async function orphan(marker: string): Promise<number> {
  const script = "sh -c 'sleep 3671; : # " + marker + "' >/dev/null 2>&1 & echo $!";
  const out = await new Deno.Command("sh", {
    args: ["-c", script],
    stdout: "piped",
    stderr: "null",
  })
    .output();
  const pid = Number(new TextDecoder().decode(out.stdout).trim());
  assert(Number.isInteger(pid) && pid > 0, "the spawner must report a pid");
  // The reparenting is the OS's to do, and `ps` has to see it before any verdict means anything.
  for (let i = 0; i < 40; i++) {
    const p = (await snapshot()).find((x) => x.pid === pid);
    if (p && p.ppid <= 1) return pid;
    await new Promise((r) => setTimeout(r, 50));
  }
  return pid;
}

const alive = async (pid: number) => (await snapshot()).some((p) => p.pid === pid);

function reap(pid: number): void {
  try {
    Deno.kill(pid, "SIGCONT"); // a stopped process cannot die of SIGTERM, and may hold a group
  } catch { /* gone */ }
  try {
    Deno.kill(pid, "SIGKILL");
  } catch { /* gone */ }
}

const find = (fs: ReturnType<typeof classify>, pid: number) => fs.find((f) => f.proc.pid === pid);

Deno.test("an orphan carrying a marker is found, costed, and offered for the sweep", async () => {
  const workdir = fake("wd");
  // A run folder that was never created, because rule 3 says existence is not liveness — and the leak
  // this was measured on had a folder that DID still exist.
  const run = fakeRun();
  let pid = 0;
  try {
    pid = await orphan(run + "/cdp-arch");
    const procs = await snapshot();
    // protect: [] so nothing but the RULES can keep a process out of the kill set.
    const findings = classify(procs, { roots: [workdir], protect: [] });
    const f = find(findings, pid);
    assert(f, "pid " + pid + " is orphaned and names a run folder, so it must be in the report");
    assertEquals(f.verdict, "orphan");
    assertEquals(f.ours, true);
    assert(
      f.evidence.some((e) => e.includes(run)),
      "the claim must be the run folder in argv, not a name: " + JSON.stringify(f.evidence),
    );
    assert(
      f.why.some((w) => w.startsWith("orphaned")),
      "it must say WHY it is suspect: " + JSON.stringify(f.why),
    );
    assert(
      f.why.some((w) => w.includes("its run is over")),
      "no live process uses that run folder, so the run must be reported as over: " +
        JSON.stringify(f.why),
    );
    assert(
      sweepCandidates(findings).some((k) => k.proc.pid === pid),
      "a claimed orphan is what a sweep acts on",
    );
    const report = render(findings, { scanned: procs.length, roots: [workdir] });
    assert(report.includes(String(pid)), "the report must NAME it — that is the whole verb");
    assert(report.includes("ORPHANED"), "and put it under the orphan heading");
  } finally {
    if (pid) reap(pid);
  }
});

Deno.test("a stopped process with a LIVE parent is a parked job: reported, explained, never claimed", async () => {
  const workdir = fake("wd");
  const run = fakeRun();
  let child = 0;
  try {
    // The parent STAYS ALIVE (`wait`), which is the entire difference from the test above. This is the
    // shape of a Ctrl-Z'd loom session: pid 18237 on this laptop, state T for seven days, parent a live
    // `-zsh` on ttys016 — and killing it would have destroyed a conversation somebody meant to resume.
    const script = "sh -c 'sleep 3671; : # " + run + "' >/dev/null 2>&1 & echo $!; wait";
    await withSpawned(
      "sh",
      { args: ["-c", script], stdout: "piped", stderr: "null" },
      async (p) => {
        const reader = p.stdout.getReader();
        let text = "";
        // Until the NEWLINE. A partial chunk gives a TRUNCATED pid — which is a real pid belonging to
        // somebody else, and the next line of this test sends it SIGSTOP. Worth the four lines.
        while (!text.includes("\n")) {
          const chunk = await reader.read();
          if (chunk.done) break;
          text += new TextDecoder().decode(chunk.value);
        }
        // Cancelled, not merely dropped: `deno test` fails a test that leaves a stream open.
        await reader.cancel();
        child = Number(text.trim());
        assert(child > 0, "the parent must report its child's pid, got " + JSON.stringify(text));
        let procs: Proc[] = [];
        let state = "";
        // RE-SENT each round, not sent once. Measured: a single SIGSTOP to a shell that has just been
        // forked and exec'd does not always take — 3 of 8 runs still showed `S+` two seconds later,
        // while an immediate second signal always stopped it. SIGSTOP to a stopped process is a no-op,
        // so re-sending costs nothing and removes the race instead of sleeping and hoping.
        for (let i = 0; i < 40; i++) {
          try {
            Deno.kill(child, "SIGSTOP");
          } catch { /* it exited: the assertion below says so */ }
          procs = await snapshot();
          state = procs.find((x) => x.pid === child)?.state ?? "";
          if (/^[Tt]/.test(state)) break;
          await new Promise((r) => setTimeout(r, 50));
        }
        // Asserted here, so a SIGSTOP that did not land fails as itself rather than as a verdict below.
        assert(
          /^[Tt]/.test(state),
          "pid " + child + " must be stopped; ps says " + JSON.stringify(state),
        );
        const findings = classify(procs, { roots: [workdir], protect: [] });
        const f = find(findings, child);
        assert(f, "a stopped process must still be REPORTED — invisibility is the bug");
        assertEquals(f.verdict, "parked", "a live parent means parked, not orphaned");
        assert(
          f.parent && f.parent.pid === p.pid,
          "the report must name the owner it can be resumed from",
        );
        // THE ASSERTION THAT KEEPS SOMEBODY'S SESSION ALIVE.
        assertEquals(
          sweepCandidates(findings).some((k) => k.proc.pid === child),
          false,
          "a parked job must never be in the sweep set, even though it IS ours",
        );
        // ... and the report hands the decision to the PERSON, which is now the only way it could go:
        // it says a live parent makes this a parked job rather than a leak, and nothing in this command
        // can end one.
        assert(
          f.why.some((w) => w.includes("parked job, not a leak")),
          "the report must say so in those words: " + JSON.stringify(f.why),
        );
        const report = render(findings, { scanned: procs.length, roots: [workdir] });
        assert(report.includes("kill -CONT " + child), "say how to RESUME it: " + report);
        assert(report.includes("fg"), "and that fg in the owning terminal is the other way back");
        assert(report.includes("kill -9 " + child), "and how to end it, since plain kill will not");
        assert(
          report.includes("owner: pid " + p.pid),
          "the owner's pid is the thing a person cannot look up easily",
        );
      },
    );
  } finally {
    if (child) reap(child);
  }
});

/**
 * REAL `ps` lines from this laptop on 2026-09-23, every one `ppid 1`, every one matching a naive grep for
 * chrome or node: crashpad handlers belonging to VS Code, Slack and ExampleClientSuite, a Teams webview,
 * and two ordinary Chromes with no debugging port. A sweep that went by NAME would have killed a
 * colleague's editor and their browser. Pinned as a fixture because they cannot be spawned safely, and
 * because this is the failure the whole ownership rule exists to prevent.
 */
const STRANGERS = [
  "  2112     1 S    ??    03-06:00:00  41000 /Applications/Visual Studio Code.app/Contents/Frameworks/Electron Framework.framework/Helpers/chrome_crashpad_handler --no-rate-limit --monitor-self-annotation=ptype=crashpad-handler",
  "  2411     1 S    ??    03-06:00:00   2300 /Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Framework.framework/Versions/153.0.8010.48/Helpers/chrome_crashpad_handler --monitor-self",
  "  3736     1 S    ??    03-06:00:00  18000 /Applications/Microsoft Teams.app/Contents/Helpers/Microsoft Teams WebView.app/Contents/Frameworks/Microsoft Edge Framework.framework/Versions/149.0.4 --type=utility",
  " 19255     1 S    ??    02-00:00:00 320000 /Applications/Slack.app/Contents/MacOS/Slack",
  " 19260     1 S    ??    02-00:00:00   2400 /Applications/Slack.app/Contents/Frameworks/Electron Framework.framework/Helpers/chrome_crashpad_handler --no-upload-gzip --monitor-self-annotation=ptype=crashpad-handler",
  " 19378     1 S    ??    02-00:00:00   2400 /Applications/ExampleClientSuiteDesktop.app/Contents/Frameworks/Electron Framework.framework/Helpers/chrome_crashpad_handler --no-rate-limit --no-upload-gzip",
  " 37321     1 S    ??    01-00:00:00 400000 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  " 37323     1 S    ??    01-00:00:00   2400 /Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Framework.framework/Versions/153.0.8010.48/Helpers/chrome_crashpad_handler --monitor-self",
].join("\n");

Deno.test("nothing a stranger owns is ever claimed, and an unmarked suspect is reported as UNKNOWN", async () => {
  const workdir = fake("wd");
  // Half one: the fixture. Nine processes, all parentless, none ours.
  const strangers = classify(parsePs(STRANGERS), { roots: [workdir], protect: [] });
  assertEquals(
    sweepCandidates(strangers).length,
    0,
    "a name match is not ownership: " + strangers.map((f) => f.proc.pid).join(","),
  );
  assertEquals(
    strangers.filter((f) => f.ours).length,
    0,
    "no crashpad handler and no ordinary Chrome may be claimed as loom's",
  );
  assert(parsePs(STRANGERS).length === 8, "the fixture must actually parse — 8 real lines");

  // Half two: a live spawn that LOOKS like ours and is not. An absolute `deno` path, which is what
  // somebody else's work looks like, and no marker anywhere — the case the three leaked `leakprobe_tmp.ts`
  // on this machine are in, since a relative path in argv proves nothing about whose it is.
  let pid = 0;
  try {
    pid = await orphan("/Users/nobody/.deno/bin/deno run -A their_own_work.ts");
    const procs = await snapshot();
    const findings = classify(procs, { roots: [workdir], protect: [] });
    const f = find(findings, pid);
    assert(
      f,
      "it is suspect-shaped and deno-ish, so it must be LISTED rather than silently dropped",
    );
    assertEquals(f.verdict, "unknown", "no marker means UNKNOWN, never a claim");
    assertEquals(f.ours, false);
    assert(
      f.why.some((w) => w.includes("no loom marker")),
      "and it must say so, so a reader knows why it was left: " + JSON.stringify(f.why),
    );
    assertEquals(
      sweepCandidates(findings).some((k) => k.proc.pid === pid),
      false,
      "the sweep must not take a process nobody has proved is ours",
    );
    const report = render(findings, { scanned: procs.length, roots: [workdir] });
    assert(report.includes("UNKNOWN"), "the report needs the honest section");
  } finally {
    if (pid) reap(pid);
  }
});

Deno.test("the startup sweep takes a dead run's leftover and spares a live run's", async () => {
  const workdir = fake("wd");
  const dir = await scratchDir("loom-doctor-state-");
  const dead = fakeRun();
  const live = fakeRun();
  let doomed = 0, spared = 0;
  try {
    // Both orphans name THIS workdir, so both are ours by argv and neither is distinguished by age,
    // by name, or by whether its run folder still exists — all four exist. The only difference is
    // whether a LIVE process is using the run, which is the honest liveness test.
    doomed = await orphan(workdir + " " + dead);
    spared = await orphan(workdir + " " + live);
    await withSpawned(
      "sh",
      { args: ["-c", "sleep 3671; : # " + live], stdout: "null", stderr: "null" },
      async (user) => {
        // `user` is a child of this test: a live, non-suspect process naming the live run folder.
        assert(user.pid > 0);
        for (let i = 0; i < 40; i++) {
          if ((await snapshot()).some((p) => p.pid === user.pid)) break;
          await new Promise((r) => setTimeout(r, 50));
        }
        const out = await sweepDeadRuns(workdir, { dir, protect: [] });
        assert(
          out.killed.includes(doomed),
          "the leftover of a run nothing is using must be swept: " + JSON.stringify(out),
        );
        assert(
          out.lines.some((l) => l.includes(String(doomed))),
          "and it must SAY what it killed: " + JSON.stringify(out.lines),
        );
        assertEquals(out.killed.includes(spared), false, "a live run's process must survive");
        for (let i = 0; i < 40 && await alive(doomed); i++) {
          await new Promise((r) => setTimeout(r, 50));
        }
        assertEquals(await alive(doomed), false, "pid " + doomed + " survived the sweep");
        assertEquals(
          await alive(spared),
          true,
          "pid " + spared + " was swept and should not have been",
        );
      },
    );
  } finally {
    if (doomed) reap(doomed);
    if (spared) reap(spared);
    for (const d of [dead, live, dir, workdir]) {
      await Deno.remove(d, { recursive: true }).catch(() => {});
    }
  }
});

Deno.test("a pidfile from a dead run reclaims what argv cannot prove — and a LIVE run's file is left alone", async () => {
  const workdir = fake("wd");
  const dir = await scratchDir("loom-doctor-state-");
  let orphanOfDead = 0, orphanOfLive = 0;
  try {
    // An owner that is provably gone: spawned, awaited, reaped. Its pid cannot be in the snapshot.
    const corpse = new Deno.Command("sh", { args: ["-c", "exit 0"] }).spawn();
    await corpse.status;
    // Neither process carries ANY marker — this is the `leakprobe_tmp.ts` case, and the pidfile is the
    // only thing that can claim it. That is why the mechanism exists: the source file may be gone too.
    orphanOfDead = await orphan("/Users/nobody/.deno/bin/deno run -A recorded_probe.ts");
    orphanOfLive = await orphan("/Users/nobody/.deno/bin/deno run -A live_owner_probe.ts");
    recordSpawn(orphanOfDead, { workdir, marker: "recorded_probe.ts", owner: corpse.pid, dir });
    // Recorded by a run that is very much alive: THIS test process. The hazard the slack-mcp fix hit was
    // exactly this — the second run swept the first run's live server — so a live owner's records are
    // never acted on.
    recordSpawn(orphanOfLive, { workdir, marker: "live_owner_probe.ts", dir });
    const out = await sweepDeadRuns(workdir, { dir, protect: [] });
    assert(
      out.killed.includes(orphanOfDead),
      "a pidfile whose owner is gone is proof enough: " + JSON.stringify(out),
    );
    assertEquals(
      out.killed.includes(orphanOfLive),
      false,
      "a LIVE owner's record must be left alone",
    );
    for (let i = 0; i < 40 && await alive(orphanOfDead); i++) {
      await new Promise((r) => setTimeout(r, 50));
    }
    assertEquals(await alive(orphanOfDead), false, "pid " + orphanOfDead + " survived the sweep");
    assertEquals(await alive(orphanOfLive), true, "a live run's recorded process was killed");
  } finally {
    if (orphanOfDead) reap(orphanOfDead);
    if (orphanOfLive) reap(orphanOfLive);
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

/**
 * THE FILE IS NOT ALLOWED TO GROW. It is written once per spawn — for a repl child, once per `sh` — so a
 * record per command forever would be a leak of files, and an entry whose process is GONE can never be
 * swept: it can only be mistaken for a REUSED pid. The value of the rule is exactly that it keeps the
 * entries a later sweep can still act on, which is why the second half — an ALIVE pid survives — matters
 * as much as the first.
 */
Deno.test("the record writer prunes what is gone, and keeps what is alive", async () => {
  const dir = await scratchDir("loom-spawns-prune-");
  const file = join(dir, Deno.pid + ".pids");
  try {
    // A pid that is provably gone: spawned, awaited, reaped.
    const corpse = new Deno.Command("sh", { args: ["-c", "exit 0"] }).spawn();
    await corpse.status;
    recordSpawn(corpse.pid, { workdir: "wd", marker: "gone_probe.ts", owner: Deno.pid, dir });
    assertEquals(
      Deno.readTextFileSync(file).includes("gone_probe.ts"),
      true,
      "the first record must be written",
    );
    // A second record REWRITES the file, and the entry whose process is gone goes with it.
    recordSpawn(Deno.pid, { workdir: "wd", marker: "live_probe.ts", owner: Deno.pid, dir });
    const text = Deno.readTextFileSync(file);
    assertEquals(
      text.includes("gone_probe.ts"),
      false,
      "an entry whose pid is gone must be dropped: " + text,
    );
    assertEquals(
      text.includes("live_probe.ts"),
      true,
      "an entry whose pid is ALIVE is the one a sweep can still act on: " + text,
    );
    // The sweep side of the same rule: the file goes once only its header is left, and a record it just
    // killed counts as gone even while `ps` may still show the zombie.
    pruneSpawnFile(file, [Deno.pid]);
    let exists = true;
    try {
      Deno.statSync(file);
    } catch {
      exists = false;
    }
    assertEquals(exists, false, "a file with no entries left must be removed");
    // AND IT HAPPENS FOR A FILE RECORDED IN ANOTHER WORKDIR, which is the case a sweep would otherwise
    // never reach: a session workdir is often a temp dir nobody starts loom in again, so the entries it
    // left behind would never be read by anybody. The sweep takes what is over and leaves what is not.
    recordSpawn(corpse.pid, {
      workdir: "wd-elsewhere",
      marker: "gone_elsewhere.ts",
      owner: corpse.pid,
      dir,
    });
    recordSpawn(Deno.pid, {
      workdir: "wd-elsewhere",
      marker: "alive_elsewhere.ts",
      owner: corpse.pid,
      dir,
    });
    const swept = await sweepDeadRuns("/tmp/loom-doctor-somewhere-else", { dir, protect: [] });
    assertEquals(swept.killed, [], "a record naming another workdir is not a candidate here");
    const other = Deno.readTextFileSync(join(dir, corpse.pid + ".pids"));
    assertEquals(
      other.includes("gone_elsewhere.ts"),
      false,
      "an entry whose pid is over must go even when the file names another workdir: " + other,
    );
    assertEquals(
      other.includes("alive_elsewhere.ts"),
      true,
      "and an entry whose pid is ALIVE must stay: " + other,
    );
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

Deno.test("withSpawned kills the whole tree even when the body throws", async () => {
  let shell = 0, sleeper = 0;
  // `sh -c` with two commands, so the shell does NOT exec: there is a real tree to walk, which is the
  // difference between this and a single kill — the same reason `repl_subprocess_leak_test.ts` uses it.
  await withSpawned(
    "sh",
    { args: ["-c", "sleep 3671; :"], stdout: "null", stderr: "null" },
    async (p) => {
      shell = p.pid;
      for (let i = 0; i < 40; i++) {
        sleeper = (await snapshot()).find((x) => x.ppid === shell)?.pid ?? 0;
        if (sleeper) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      assert(sleeper > 0, "the shell must have a sleep child for the walk to matter");
      throw new Error("the body failed, which is when cleanup matters most");
    },
  ).catch((e) => assertEquals(String(e).includes("the body failed"), true));
  for (let i = 0; i < 40 && await alive(sleeper); i++) await new Promise((r) => setTimeout(r, 50));
  assertEquals(await alive(shell), false, "the shell survived: pid " + shell);
  assertEquals(
    await alive(sleeper),
    false,
    "the GRANDCHILD survived: pid " + sleeper + " — the walk is the point",
  );
  assertEquals(ageShort("06-02:01:21"), "6d02h", "an age a person reads at a glance");
});

const root = fromFileUrl(import.meta.resolve("../"));

/** The COMMAND, run for real: `loom --doctor`. `cwd` decides which roots it claims, so tests name it. */
async function doctorCmd(args: string[], cwd = root) {
  const { code, stdout, stderr } = await new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", root + "loom/main.ts", "--doctor", ...args],
    cwd,
    stdout: "piped",
    stderr: "piped",
  }).output();
  const dec = new TextDecoder();
  return { code, out: dec.decode(stdout), err: dec.decode(stderr) };
}

/** The report's first line, and the one string that proves a run SCANNED rather than merely refused. */
const SCANNED = "processes scanned";

/** Xiaohu's five rows, verbatim but for the counts: the report IS the rows and the entries under them. */
const ROWS = ["RUNTIME", "ORPHANED", "PARKED", "UNKNOWN", "LIVE"];

Deno.test("loom --doctor: --help is the CLI's own page, and it does not scan", async () => {
  // ONE USAGE TEXT AND IT IS `loom`'s (2026-10-05): a doctor with a page of its own is a second help
  // text, and two help texts drift. `--help` is the one other word `--doctor` tolerates.
  const r = await doctorCmd(["--help"]);
  assertEquals(r.code, 0, "--help is not an error: " + r.err);
  assertStringIncludes(r.out, "usage: loom");
  assertStringIncludes(r.out, "--doctor");
  // And `--help` is a page, not a run: a help text that scanned 700 processes to print itself would be
  // doing the thing it is documenting.
  assertEquals(r.out.includes(SCANNED), false, "--help must not run the report");
});

Deno.test("loom --doctor: a word it does not take is REFUSED, before anything is scanned", async () => {
  // A typo that reaches a report reads as success — the page prints, nothing is touched, and whoever
  // typed it believes it did something. So the refusal lands BEFORE the scan, which is what asserting
  // on the ABSENCE of the report proves.
  // `--json` is in the list on purpose: the doctor takes NO option at all now (2026-10-05) - the
  // machine-readable report is written to .loom/doctor/report.json on every run instead of being asked for.
  for (const word of ["--kil=2409", "--json"]) {
    const bad = await doctorCmd([word]);
    assertEquals(bad.code, 2, word + " must be bad usage: " + bad.out);
    assertEquals(bad.out.includes(SCANNED), false, word + " must not have scanned");
  }
  const typo = await doctorCmd(["--kil=2409"]);
  assertEquals(typo.code, 2, "an unknown option must be bad usage: " + typo.out);
  assertStringIncludes(typo.err, "--kil");
  assertEquals(typo.out.includes(SCANNED), false, "a refused option must not have scanned");

  // `loom --doctor 2409` is what a person types who remembers a doctor that took pids. There are no
  // positionals and no kill any more, so it is refused rather than turned into a bare report.
  const positional = await doctorCmd(["2409"]);
  assertEquals(positional.code, 2, "a bare pid must be bad usage: " + positional.out);
  assertStringIncludes(positional.err, "--doctor");
  assertEquals(positional.out.includes(SCANNED), false, "a refused argument must not have scanned");
});

Deno.test("loom --doctor: a bare run REPORTS the five rows, and kills nothing", async () => {
  let orphaned = 0;
  try {
    orphaned = await orphan(fakeRun() + "/cdp-arch");

    const report = await doctorCmd([]);
    assertEquals(report.code, 0, "a report is not an error: " + report.err);
    assertStringIncludes(report.out, SCANNED);
    assertStringIncludes(report.out, String(orphaned), "an orphan of ours must be NAMED");
    for (const row of ROWS) {
      assertStringIncludes(report.out, row, "the report is these five rows: " + row);
    }
    // THE KILL IS GONE, and the report must not promise one: the line that used to offer
    // `loom-doctor --kill` was the last place a person could learn there was a sweep at all.
    assertEquals(
      report.out.includes("--kill"),
      false,
      "the report still points at a kill that no longer exists",
    );
    assertEquals(
      await alive(orphaned),
      true,
      "a REPORT killed pid " + orphaned + " — nothing may die here",
    );
  } finally {
    if (orphaned) reap(orphaned);
  }
});

Deno.test("the doctor is NOT a second binary: install names two entry points and no doctor one", async () => {
  // A task is text, so this is a text assertion — but the thing it pins is not cosmetic. The doctor was
  // a `loom-doctor` binary from 2026-09-23 to 2026-10-05, and a leftover install line would keep putting
  // a program on PATH that nothing builds any more (`tests/package_test.ts` pins the other direction:
  // ENTRIES against this same task).
  const deno = await Deno.readTextFile(root + "deno.json");
  const task = JSON.parse(deno).tasks.install as string;
  assertStringIncludes(task, "-n loom loom/main.ts");
  assertStringIncludes(task, "-n loomd loomd/main.ts");
  assertStringIncludes(task, "installed: loom, loomd");
  assertEquals(
    task.includes("loom-doctor"),
    false,
    "the second binary is gone from the install task",
  );
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
