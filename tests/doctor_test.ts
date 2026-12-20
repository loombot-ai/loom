import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import {
  ageShort,
  classify,
  orphanOffer,
  parsePs,
  type Proc,
  pruneSpawnFile,
  recordSpawn,
  render,
  snapshot,
  snapshotOrNull,
  sweepDeadRuns,
} from "../loom/doctor.ts";
import { descendants } from "../loom/proctree.ts";
import {
  assertTreeWalked,
  pidAlive,
  reapTree,
  unusedSleepSeconds,
  withSpawned,
} from "./spawned.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
import { happensWithin, until } from "./poll.ts";
import { scriptArgs } from "./fixtures/tui_pty.ts";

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
  // THE REPARENTING IS THE OS'S TO DO, and it is ASSERTED rather than waited out. This loop used to give
  // up after 2s and hand the pid back anyway, so a process that was NOT yet an orphan — or a machine that
  // could not be read at all — became a verdict about the code under test fifty lines later (card
  // t20261109-193121-73a8). The fact being waited for is "the parent is gone", and `until` fails with
  // that sentence instead of leaving a later assertion to explain it.
  await until(
    "pid " + pid + " to be parentless (ppid <= 1)",
    async () => {
      const p = (await snapshot()).find((x) => x.pid === pid);
      return !!p && p.ppid <= 1;
    },
    async () =>
      "ps shows pid " + pid + " as " +
      JSON.stringify((await snapshot()).find((x) => x.pid === pid) ?? "(absent)") +
      " — an orphan is a process nothing will reap, so its parent must be gone before any verdict means anything",
    { timeoutMs: 20_000, everyMs: 25 },
  );
  return pid;
}

/**
 * IS THE PID IN THE PROCESS TABLE — the table the doctor itself reads, which is what these assertions are about.
 *
 * AN UNREADABLE TABLE IS NOT AN ANSWER. A `ps` that fails under the suite's load prints nothing, `snapshot()`
 * turns that into `[]`, and "not in the table" then read as "killed": the doctor tests failed "a piped report
 * killed pid N" / "an answer that is not `y` must kill nothing" with the pid alive. So the table is read with
 * `snapshotOrNull`, which says `undefined` for "could not ask", and asked again until it answers; a pid absent
 * from a table that DID answer is gone.
 */
async function alive(pid: number): Promise<boolean> {
  let procs: Proc[] | undefined;
  await until(
    "a readable process table",
    async () => (procs = await snapshotOrNull()) !== undefined,
    () => "ps never answered with a table",
    { timeoutMs: 20_000, everyMs: 50 },
  );
  return procs!.some((p) => p.pid === pid);
}

const find = (fs: ReturnType<typeof classify>, pid: number) => fs.find((f) => f.proc.pid === pid);

/**
 * A THREE-DEEP TREE, HELD BY ITS ROOT — the shape `orphan()` leaves and the old `reap()` halved.
 *
 * `sh -c` twice over, so the pid we hold is the MIDDLE shell: the outer one backgrounds it and exits
 * (reparenting it to init, the state the ownership argument is about), the middle one has `; :` after its
 * `sh -c` so it FORKS rather than execs, and the inner one has `; :` after `sleep` for the same reason.
 * Without either `: ` the tree is one level shallower and a one-level walk would pass this test.
 *
 * The duration is `unusedSleepSeconds`, not a fixed one: the suite already owns `sleep 3671`, the number
 * this machine's leaks are, and a test that matched somebody else's process would prove nothing about its
 * own tree.
 */
async function orphanTree(secs: number, marker: string): Promise<number> {
  const script = "sh -c 'sh -c \"sleep " + secs + "; : # " + marker +
    "\" ; :' >/dev/null 2>&1 & echo $!";
  const out = await new Deno.Command("sh", {
    args: ["-c", script],
    stdout: "piped",
    stderr: "null",
  })
    .output();
  const pid = Number(new TextDecoder().decode(out.stdout).trim());
  assert(Number.isInteger(pid) && pid > 0, "the spawner must report a pid");
  return pid;
}

/**
 * THE CLAIM THE WHOLE CARD IS ABOUT: `reap()` killed the shell and left the grandchild — 40 reparented
 * `sleep`s had accumulated in this suite, and `deno task orphans` could not see one of them because a bare
 * `sleep` carries no loom marker.
 *
 * ASSERTED BY PID IDENTITY. `pidAlive` is `Deno.kill(pid, 0)`: ESRCH means the pid is gone. The two cheap
 * alternatives both lie — a count of `sleep <n>` passes by accident on a busy machine, and a `ps` grep
 * matches the grep — so the two pids under the shell are named and asked about one at a time.
 */
Deno.test("reap kills the TREE: a grandchild does not survive the shell above it", async () => {
  const secs = await unusedSleepSeconds(37_000, 9_000);
  const marker = "reap-" + Math.random().toString(16).slice(2, 10);
  let root = 0;
  let tree: number[] = [];
  try {
    root = await orphanTree(secs, marker);
    // THE TREE IS WAITED FOR, not assumed: the shells fork asynchronously, and a walk that ran too early
    // would assert about an empty list and pass while proving nothing.
    await until(
      "the orphan to be three deep (shell, shell, sleep)",
      async () => {
        tree = await descendants(root);
        return tree.length >= 2;
      },
      () => "the tree under pid " + root + " was " + JSON.stringify(tree),
      20_000,
    );
    const reap = await reapTree(root);
    assertTreeWalked(reap);
    assertEquals(reap.alive, [], "reap left pids alive: " + reap.alive.join(","));
    for (const pid of [root, ...tree]) {
      assertEquals(
        pidAlive(pid),
        false,
        "pid " + pid + " survived the reap of pid " + root +
          " — the root was killed and its descendants were not (" + JSON.stringify(tree) + ")",
      );
    }
  } finally {
    // A no-op when the claim held, and the whole point when it did not: an assertion above must not be the
    // thing that leaves the leak it is about.
    await reapTree(root);
  }
});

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
    if (pid) await reapTree(pid);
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
    if (child) await reapTree(child);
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
    if (pid) await reapTree(pid);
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
        // ONE OBSERVATION, VERIFIED, AND HANDED TO THE SWEEP — the defect this replaces was TWO of them,
        // neither checked (card t20261109-193121-73a8). The old loop here gave up SILENTLY after 2s, and
        // the sweep then took its OWN `ps`, which this test never inspected: so a machine that could not
        // be read for one instant became a verdict about the sweep, and the verdict read
        // `{"killed":[],"lines":[]}` — the fixture had never been described to it at all. `until` asks for
        // the same fact with a sentence when it never arrives, and passing `procs` means the sweep judges
        // exactly the snapshot just checked, so the two cannot disagree.
        let procs: Proc[] = [];
        await until(
          "the dead run's leftover, the live run's leftover and the live voucher, in ONE snapshot, " +
            "with both leftovers parentless",
          async () => {
            procs = await snapshot();
            const d = procs.find((p) => p.pid === doomed);
            const s = procs.find((p) => p.pid === spared);
            return !!d && d.ppid <= 1 && !!s && s.ppid <= 1 &&
              procs.some((p) => p.pid === user.pid);
          },
          () =>
            "ps sees " +
            JSON.stringify(
              [doomed, spared, user.pid].map((pid) => procs.find((p) => p.pid === pid) ?? null),
            ),
          { timeoutMs: 20_000, everyMs: 25 },
        );
        const out = await sweepDeadRuns(workdir, { dir, protect: [], procs });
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
        // THE OS'S OWN ANSWER, not a rendering of the process table: "is this pid alive" is a syscall,
        // and a snapshot that came back empty would otherwise be reported as the sweep having killed a
        // live run (measured, card t20261109-193121-73a8). Same identity `tests/spawned.ts` uses.
        assertEquals(
          pidAlive(spared),
          true,
          "pid " + spared + " was swept and should not have been",
        );
      },
    );
  } finally {
    if (doomed) await reapTree(doomed);
    if (spared) await reapTree(spared);
    for (const d of [dead, live, dir, workdir]) {
      await Deno.remove(d, { recursive: true }).catch(() => {});
    }
  }
});

/**
 * A SWEEP THAT COULD NOT READ THE MACHINE SWEEPS NOTHING — and leaves a LIVE run's records alone.
 *
 * MEASURED BY FAULT INJECTION, card t20261109-193121-73a8. With a `ps` earlier on PATH that exits 1,
 * `snapshot()` answered `[]` and `sweepDeadRuns` read that as "nothing on this machine is alive": it
 * killed nothing (and `tests/doctor_test.ts:348` reported the sweep as broken), and then the
 * record-pruning loop found no owner for ANY record and rewrote those files as if every owner were gone
 * — a live run's pidfile, deleted by a sweep nobody had told anything. This function DELETES, so the
 * one answer it may not invent is "there is nothing here"; an empty `ps` is never true of a machine
 * (pid 1 is always there), so the observation is passed in as `procs: []` and the sweep must decline.
 */
Deno.test("a sweep that could not read the process table sweeps nothing, and leaves live records alone", async () => {
  const workdir = fake("wd");
  const dir = await scratchDir("loom-doctor-state-");
  // A LIVE owner that is not this process — `sweepDeadRuns` skips its OWN pid unconditionally, so
  // `Deno.pid` here would make the pruning assertion pass without the guard being asked anything.
  const owner = Deno.ppid;
  const file = join(dir, owner + ".pids");
  try {
    recordSpawn(owner, { workdir, marker: "unreadable_machine_probe.ts", owner, dir });
    const before = Deno.readTextFileSync(file);
    assertStringIncludes(
      before,
      "unreadable_machine_probe.ts",
      "the fixture must have written a record",
    );
    const out = await sweepDeadRuns(workdir, { dir, protect: [], procs: [] });
    assertEquals(out.killed, [], "nothing may be killed on an observation that did not happen");
    assertEquals(
      out.lines.length,
      1,
      "and the sweep must SAY it could not read the machine: " + JSON.stringify(out),
    );
    assertStringIncludes(
      out.lines[0],
      "could not read",
      "the line has to name the cause: " + out.lines[0],
    );
    assertEquals(
      Deno.readTextFileSync(file),
      before,
      "a live owner's record is not something an unreadable sweep may prune",
    );
  } finally {
    await Deno.remove(file).catch(() => {});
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
    if (orphanOfDead) await reapTree(orphanOfDead);
    if (orphanOfLive) await reapTree(orphanOfLive);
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
    // STDIN IS `null` ON PURPOSE: inheriting this runner's stdin would make the doctor interactive
    // whenever the suite is run from a terminal, and a test that asks a question it cannot answer hangs.
    stdin: "null",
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
    if (orphaned) await reapTree(orphaned);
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
  assertStringIncludes(task, "-n loombot loombot/main.ts");
  assertStringIncludes(task, "installed: loom, loombot");
  assertEquals(
    task.includes("loom-doctor"),
    false,
    "the second binary is gone from the install task",
  );
});

// ── ASK, THEN KILL (2026-11-08) ───────────────────────────────────────────────────────────────────────

/**
 * A REAL ORPHAN THAT IS ALSO LISTENING, which is the finding the kill transcript has to be able to name a
 * port for. Same spawn form as `orphan()` and for the same measured reasons, plus a `Deno.serve` so the
 * process holds a socket: the marker is a run folder in the `eval` code, so the doctor can PROVE it is
 * ours by argv and not by the word `deno`.
 */
async function orphanListening(marker: string, port: number): Promise<number> {
  const code = "Deno.serve({hostname:'127.0.0.1',port:" + port +
    ",onListen(){}},()=>new Response('x')); globalThis.m='" + marker + "';";
  const out = await new Deno.Command("sh", {
    args: ["-c", 'deno eval "' + code + '" >/dev/null 2>&1 & echo $!'],
    stdout: "piped",
    stderr: "null",
  }).output();
  const pid = Number(new TextDecoder().decode(out.stdout).trim());
  assert(Number.isInteger(pid) && pid > 0, "the spawner must report a pid");
  // THE REPARENTING IS AWAITED AS A FACT, as in `orphan()`: this loop gave up after 3 s and handed the pid back
  // anyway, so a process that was not an orphan YET on a loaded machine became "the question was never asked"
  // a hundred lines later.
  await until(
    "pid " + pid + " to be parentless (ppid <= 1)",
    async () => {
      const p = (await snapshot()).find((x) => x.pid === pid);
      return !!p && p.ppid <= 1;
    },
    async () =>
      "ps shows pid " + pid + " as " +
      JSON.stringify((await snapshot()).find((x) => x.pid === pid) ?? "(absent)"),
    { timeoutMs: 20_000, everyMs: 25 },
  );
  return pid;
}

/** A port nothing is listening on, so the transcript's "freed port" is this run's own. */
async function freePort(): Promise<number> {
  for (let attempt = 0; attempt < 40; attempt++) {
    const port = 9400 + Math.floor(Math.random() * 400);
    try {
      const conn = await Deno.connect({ hostname: "127.0.0.1", port });
      conn.close();
    } catch {
      return port; // refused: nothing there
    }
  }
  throw new Error("no free port in 9400-9800");
}

/**
 * `loom --doctor` ON A REAL TERMINAL, because that is the one thing a pipe cannot give it: `/usr/bin/script`
 * allocates a pty, so `Deno.stdin.isTerminal()` and `Deno.stdout.isTerminal()` are TRUE inside the child.
 * The answer is typed only once the question is ON THE SCREEN — pre-typing into a buffer would pass against
 * a version that printed the question after reading, which is not a question at all.
 *
 * **AND STDIN STAYS OPEN UNTIL THE DOCTOR HAS ACTED ON THE ANSWER (2026-11-09).** Measured, 2 of 12 runs
 * under six CPU spinners: writing `y\n` and closing the pipe in the same breath delivers an EOF to the pty,
 * which the screen echoes as `^D`, and on a loaded machine that EOF reaches the terminal AHEAD of the two
 * bytes — so the doctor's single `Deno.stdin.read` returns an EMPTY answer and it honestly prints "left 1
 * orphaned entry alone". The failing screen read `[y/N] ^D y`: the answer was typed, and it was never
 * heard, and the test then asserted a kill that had been correctly declined. Closing only after the
 * transcript the answer produces is the fix: an EOF cannot overtake bytes already consumed, and a lost
 * answer now fails at `heard` with the reason rather than as a missing `killed pid` line.
 */
async function doctorOnATerminal(
  answer: string,
): Promise<{ out: string; err: string; asked: boolean; heard: boolean }> {
  const child = new Deno.Command("/usr/bin/script", {
    // THE PLATFORM'S OWN DIALECT: BSD takes the file then the command, util-linux takes `-c` (see `scriptArgs`).
    args: scriptArgs("/dev/null", [
      Deno.execPath(),
      "run",
      "-A",
      root + "loom/main.ts",
      "--doctor",
    ]),
    cwd: root,
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const decoder = new TextDecoder();
  let out = "", err = "";
  const reading = Promise.all([
    (async () => {
      for await (const chunk of child.stdout) out += decoder.decode(chunk);
    })(),
    (async () => {
      for await (const chunk of child.stderr) err += decoder.decode(chunk);
    })(),
  ]).catch(() => {});
  const writer = child.stdin.getWriter();
  // A FACT ON THE SCREEN, not an elapsed time: the ceiling is a hang detector, and only a real hang pays
  // it — the poll returns the instant the question is there, OR THE INSTANT THE DOCTOR HAS EXITED without
  // asking (a report with nothing to ask about). That second fact used to be waited out: a run that never
  // asked held the test for the whole 120 s and then failed without the screen that said why.
  let exited = false;
  child.status.then(() => exited = true, () => exited = true);
  await happensWithin(() => out.includes("[y/N]") || exited, 120 * 1000);
  const asked = out.includes("[y/N]");
  if (asked) await writer.write(new TextEncoder().encode(answer + "\n")).catch(() => {});
  // THE TRANSCRIPT IS THE PROOF THE ANSWER WAS HEARD, and it is what stdin waits for. Both answers print
  // one of these two lines, so "the doctor said nothing at all" is the only state `heard` is false in.
  const heard = asked && await happensWithin(() => ANSWERED.test(out), 60 * 1000);
  await writer.close().catch(() => {});
  await reading;
  await child.status.catch(() => {});
  return { out, err, asked, heard };
}

/** The two lines the doctor prints about what it DID with the answer: one per outcome, and nothing else. */
const ANSWERED = /loom doctor: (killed \d+ process|left \d+ orphaned)/;

/** The question line itself, off a terminal's own screen — the only line the categories rule is about. */
const questionLine = (screen: string) =>
  screen.split("\n").find((line) => line.includes("[y/N]")) ?? "";

Deno.test("the question is ONE line about ORPHANED only: never PARKED, never UNKNOWN, never LIVE", () => {
  // A FIXTURE OF REAL `ps` LINES, and the only place one is allowed: these three verdicts cannot be
  // spawned into a single report safely — the parked one needs a live parent to be parked at all, and the
  // UNKNOWN one is somebody else's browser. Every rule the question depends on is decided by `classify`,
  // so it is decided here and the count is arithmetic over its output.
  const ps = parsePs([
    // the parked job: STOPPED with a live owner — reported loudly, and never offered
    " 400     1 S    ??    01:00:00   2000 -zsh",
    " 401   400 T  ttys002 01:00:00   3000 deno run -A /tmp/loom-run-park0/loom/main.ts",
    // the stranger: suspect-shaped, no marker — reported as UNKNOWN, and never offered
    " 402     1 S    ??    01:00:00   2000 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome --remote-debugging-port=0",
    // the orphan: ours by a run folder in argv, parentless, and it has a tree of one more
    " 403     1 S    ??    01:00:00   2048 /usr/bin/script -q /tmp/loom-run-orph0/typescript /bin/sh -c stty",
    " 404   403 S  ttys004 01:00:00   2048 deno run -A --config /x/deno.json /x/loom/main.ts --provider scripted:/tmp/loom-run-orph0/s.json",
  ].join("\n"));
  const findings = classify(ps, { roots: [fake("wd")], protect: [] });
  assertEquals(
    findings.filter((f) => f.verdict === "parked").length,
    1,
    "the fixture must contain a parked job, or its absence proves nothing",
  );
  assertEquals(findings.filter((f) => f.verdict === "unknown").length, 1, "and a stranger");
  assertEquals(findings.filter((f) => f.verdict === "orphan").length, 1, "and one orphan");

  // NOTHING IS ASKED WITHOUT A TERMINAL: a gate that ran `loom --doctor` must not wait for an answer.
  assertEquals(orphanOffer(findings, { tty: false }), null);

  // ONE QUESTION, and every number in it is the ORPHANED row's: one entry, its tree included, and the cost.
  assertEquals(
    orphanOffer(findings, { tty: true }),
    "Kill 1 orphaned entry (2 processes, 4 MB) that nobody will ever reap? [y/N] ",
    "the question must name how many entries, how many processes and how much memory",
  );
  const question = orphanOffer(findings, { tty: true }) ?? "";
  for (const word of ["PARKED", "parked", "UNKNOWN", "unknown", "LIVE", "live"]) {
    assertEquals(
      question.includes(word),
      false,
      "the question may name ORPHANED and nothing else — it offered a " + word + " finding",
    );
  }
  // AND NOTHING IS OFFERED WHEN THE ROW SAYS NONE, which is what makes a second run quiet.
  assertEquals(orphanOffer(findings.filter((f) => f.verdict !== "orphan"), { tty: true }), null);
});

Deno.test("the advice under an orphan is a command that WORKS — by pid, and never `pkill <name>`", async () => {
  // THE TRAP THE OWNER HIT: `pkill loom` matched NOTHING, because these processes are NAMED `script`,
  // `node` and `deno` — so a name either finds somebody else's pty or finds no one. The command the report
  // prints is therefore the PIDS, and this test runs it and watches them die.
  const port = await freePort();
  const pid = await orphanListening(fakeRun() + "/cdp-arch", port);
  try {
    const procs = await snapshot();
    // THE PRECONDITION IS AWAITED AS A FACT, NOT INTENDED. A `freed port` line can only be honest about a
    // process that WAS listening, and a loop that gives up silently turns a slow start into a red 40 lines
    // later that names the port instead of the cause. Same hazard as the answer above: an unasserted
    // budget deciding whether a later assertion can pass at all.
    await until(
      "the orphan to be LISTENING on port " + port,
      async () => {
        try {
          const conn = await Deno.connect({ hostname: "127.0.0.1", port });
          conn.close();
          return true;
        } catch {
          return false;
        }
      },
      () => "pid " + pid + " never answered on port " + port,
      { timeoutMs: 30_000, everyMs: 50 },
    );
    const findings = classify(procs, { roots: [fake("wd")], protect: [] });
    const report = render(findings, { scanned: procs.length, roots: [fake("wd")] });
    // ONE COMMAND UNDER THE ONE ORPHAN THIS TEST MADE — matched by pid, because a shared machine may have
    // OTHER orphans of other runs in the same report, and that is not this test's business.
    const advice = report.split("\n").filter((line) =>
      line.trim().startsWith("clear it:  kill -9 " + pid)
    );
    assertEquals(advice.length, 1, "exactly one command, under the orphan: " + advice.join("|"));
    assertEquals(
      /pkill(?!\s+-f)/.test(report),
      false,
      "the report must never print a `pkill <name>` — it matches nothing, or somebody else's process",
    );
    // AND IT RUNS: the printed line is a command, not a sentence about one.
    const line = advice[0].replace(/^\s*clear it:\s+/, "");
    const ran = await new Deno.Command("sh", { args: ["-c", line], stdout: "null", stderr: "null" })
      .output();
    assertEquals(ran.code, 0, "the advice must be a command the shell accepts: " + line);
    for (let i = 0; i < 40 && await alive(pid); i++) await new Promise((r) => setTimeout(r, 50));
    assertEquals(await alive(pid), false, "the command the report printed did not kill pid " + pid);
    // The port the finding held answers nothing now: the same reading the kill transcript reports.
    let free = false;
    for (let i = 0; i < 40 && !free; i++) {
      try {
        const conn = await Deno.connect({ hostname: "127.0.0.1", port });
        conn.close();
      } catch {
        free = true;
      }
      if (!free) await new Promise((r) => setTimeout(r, 50));
    }
    assertEquals(free, true, "port " + port + " still answers after the printed command");
  } finally {
    await reapTree(pid);
  }
});

Deno.test("loom --doctor with no terminal asks NOTHING, kills NOTHING, and ends with the report", async () => {
  const port = await freePort();
  const marker = fakeRun() + "/cdp-arch";
  const pid = await orphanListening(marker, port);
  try {
    const r = await doctorCmd([]);
    assertEquals(r.code, 0, "a report is not an error: " + r.err);
    assertStringIncludes(r.out, SCANNED);
    assertStringIncludes(r.out, String(pid), "a piped report still NAMES the orphan");
    // NOTHING IS ASKED: no question, no [y/N], and the last thing on stdout is the LIVE row — not a line
    // of transcript that only an answered question could produce.
    assertEquals(r.out.includes("[y/N]"), false, "a piped run must not ask: " + r.out.slice(-400));
    assertEquals(r.out.includes("Kill "), false, "and must not offer a kill");
    const lastRow = r.out.trimEnd().split("\n").filter((l) => l.startsWith("LIVE "));
    assertEquals(lastRow.length, 1, "the five rows are still the whole page");
    assertEquals(
      r.out.trimEnd().split("\n").at(-1)?.startsWith("LIVE ") ||
        /^\s+\d+\s+/.test(r.out.trimEnd().split("\n").at(-1) ?? ""),
      true,
      "nothing may be printed after the report when no question was asked",
    );
    // AND NOTHING DIES.
    assertEquals(await alive(pid), true, "a piped report killed pid " + pid);
  } finally {
    await reapTree(pid);
  }
});

Deno.test("loom --doctor on a terminal: `y` kills what it named, and says what each finding was", async () => {
  const port = await freePort();
  const marker = fakeRun() + "/cdp-arch";
  const pid = await orphanListening(marker, port);
  try {
    // THE PRECONDITION IS AWAITED AS A FACT, NOT INTENDED. A `freed port` line can only be honest about a
    // process that WAS listening, and a loop that gives up silently turns a slow start into a red 40 lines
    // later that names the port instead of the cause. Same hazard as the answer above: an unasserted
    // budget deciding whether a later assertion can pass at all.
    await until(
      "the orphan to be LISTENING on port " + port,
      async () => {
        try {
          const conn = await Deno.connect({ hostname: "127.0.0.1", port });
          conn.close();
          return true;
        } catch {
          return false;
        }
      },
      () => "pid " + pid + " never answered on port " + port,
      { timeoutMs: 30_000, everyMs: 50 },
    );
    const r = await doctorOnATerminal("y");
    assertEquals(r.asked, true, "a terminal must get the question: " + r.out.slice(-600));
    // AND THE ANSWER WAS HEARD, which is the fact this test used to assume: a `y` whose bytes were lost
    // behind a pty EOF makes the doctor decline truthfully, and that red would have read as a missing
    // `killed pid` line — a different bug, in a different file.
    assertEquals(
      r.heard,
      true,
      "`y` was typed and the doctor never acted on it: " + r.out.slice(-600),
    );
    const question = questionLine(r.out);
    assertStringIncludes(question, "orphaned");
    assertStringIncludes(question, "that nobody will ever reap? [y/N]");
    for (const word of ["PARKED", "UNKNOWN", "LIVE"]) {
      assertEquals(
        question.includes(word),
        false,
        "the question named a " + word + " finding: " + question,
      );
    }
    // THE TRANSCRIPT: per finding, its pid, the name its own argv gives, and the port it was holding.
    assertStringIncludes(r.out, "killed pid " + pid);
    assert(
      new RegExp("killed pid " + pid + "\\s+deno\\b").test(r.out),
      "the transcript must name the finding's own name beside its pid: " + r.out.slice(-600),
    );
    assertStringIncludes(r.out, "freed port " + port);
    for (let i = 0; i < 40 && await alive(pid); i++) await new Promise((r) => setTimeout(r, 50));
    assertEquals(await alive(pid), false, "`y` did not kill the orphan it named: pid " + pid);

    // A SECOND RUN REPORTS NONE: the finding is gone, so nothing is offered and nothing is named.
    const again = await doctorCmd([]);
    assertEquals(again.out.includes(String(pid)), false, "a killed finding must be gone: " + pid);
    assertEquals(again.out.includes("[y/N]"), false, "and a clean report must not ask anything");
  } finally {
    await reapTree(pid);
  }
});

Deno.test("loom --doctor on a terminal: any other answer leaves them alone, and says so", async () => {
  const port = await freePort();
  const pid = await orphanListening(fakeRun() + "/cdp-arch", port);
  try {
    const r = await doctorOnATerminal("n");
    assertEquals(
      r.asked,
      true,
      "the question is asked whatever the answer will be: " + r.out.slice(-1200) +
        r.err.slice(-400),
    );
    // THE SAME FACT, and here it is what stops this test passing vacuously: an answer nobody heard also
    // ends in "Nothing was killed", so without `heard` a lost `n` is indistinguishable from a heard one.
    assertEquals(
      r.heard,
      true,
      "`n` was typed and the doctor never acted on it: " + r.out.slice(-600),
    );
    assertStringIncludes(r.out, "Nothing was killed");
    assertEquals(await alive(pid), true, "an answer that is not `y` must kill nothing: pid " + pid);
    assertEquals(r.out.includes("killed pid " + pid), false, "and must not claim it did");
  } finally {
    await reapTree(pid);
  }
});

Deno.test("doctor: a model whose key variable this shell does not have is a ROW, and only then", () => {
  // THE SAME FACT `loom` REFUSES A RUN OVER, in the table (card t20261108-160706-4711) - so a doctor run on
  // the broken machine answers "why will nothing run" without starting anything. The variable's NAME is the
  // whole of what a person needs from it.
  const report = render([], {
    scanned: 0,
    roots: [fake("wd")],
    provider: { entry: "silicon", piiName: "SILICONFLOW_API_KEY" },
  });
  const rows = report.split("\n").filter((line) => line.startsWith("PROVIDER"));
  assertEquals(rows.length, 1, "one row, not a paragraph: " + report);
  assertStringIncludes(rows[0], "silicon");
  assertStringIncludes(rows[0], "SILICONFLOW_API_KEY");
  assertStringIncludes(rows[0], "loom pii add SILICONFLOW_API_KEY <your key>");
  assertStringIncludes(rows[0], "run loom again");
  // AND A MACHINE WHOSE MODEL NEEDS NO KEY (or has one) PRINTS NOTHING: the rule `LIBRARY` already follows,
  // because a table of rows that are always there is a table nobody reads.
  const quiet = render([], { scanned: 0, roots: [fake("wd")] });
  assert(!quiet.includes("PROVIDER"), "a healthy machine has no such row: " + quiet);
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
