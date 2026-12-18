/**
 * loom's own children are killed by PROCESS GROUP, and a teardown takes NO `ps` (`loom/proctree.ts`).
 *
 * WHAT IS CLAIMED, path by path — `repl_stop`, `stopWorker`, closing an MCP server, and a quit's whole
 * cascade (an agent, its repl, a shell worker under it):
 *
 *   - a backgrounded `sleep` and a LISTENING SERVER started under the thing torn down are alive just before
 *     the teardown and gone just after, by pid identity (`Deno.kill(pid, 0)`), and
 *   - the teardown ran `ps` ZERO times. Proved with a `ps` on `PATH` that records every call, in a child
 *     process (`fixtures/group_teardown.ts`), and a positive control that a walk DOES reach it.
 *
 * THE CASE THE WALK ITSELF MISSED, measured 2026-12-18 by running this file's fixture against the walk it
 * replaces: repl code that runs `await sh("sleep N >/dev/null 2>&1 & ...")` returns as soon as `sh -c` exits,
 * so the background job is REPARENTED to init before any teardown starts. The walk found nothing under the
 * repl and `repl_stop` and a quit both left the sleep and the server running (`after: true` for both). It is
 * still in the repl's group, so the group kill takes it.
 *
 * AND THE CASE THE GROUP MISSES, pinned so nobody believes otherwise: a descendant that leaves the group
 * (`setsid`, here a `detached` spawn — the shape of a nested loom) survives the teardown, and is then an
 * orphan carrying its marker, which `loom --doctor`'s `classify` names as OURS. The teardown deliberately
 * does not walk for it (`loom/proctree.ts` says why).
 */
import { assert, assertEquals } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { classify, snapshot } from "../loom/doctor.ts";
import { ShellWorker } from "../loom/worker/shell.ts";
import { pidAlive, reapTree, unusedSleepSeconds } from "./spawned.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
import { until } from "./poll.ts";

const FIXTURE = fromFileUrl(new URL("./fixtures/group_teardown.ts", import.meta.url));

/** A `ps` that appends its argv to `$PS_LOG`, then is the real one. */
async function recordingPs(dir: string): Promise<{ bin: string; log: string }> {
  const bin = join(dir, "bin");
  await Deno.mkdir(bin, { recursive: true });
  const real = ["/bin/ps", "/usr/bin/ps"].find((p) => {
    try {
      return Deno.statSync(p).isFile;
    } catch {
      return false;
    }
  }) ?? "ps";
  await Deno.writeTextFile(
    join(bin, "ps"),
    '#!/bin/sh\necho "$@" >> "$PS_LOG"\nexec ' + real + ' "$@"\n',
  );
  await Deno.chmod(join(bin, "ps"), 0o755);
  return { bin, log: join(dir, "ps.log") };
}

interface Outcome {
  pids: Record<string, number>;
  before: Record<string, boolean>;
  after: Record<string, boolean>;
  ms: number;
}

async function runPath(mode: string): Promise<{ out: Outcome; psCalls: string[] }> {
  const dir = await scratchDir("loom-pgroup-" + mode + "-");
  const work = join(dir, "work");
  await Deno.mkdir(work, { recursive: true });
  const ps = await recordingPs(dir);
  const secs = await unusedSleepSeconds(37_000, 9_000);
  const r = await new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", FIXTURE, mode, work, String(secs)],
    env: { PATH: ps.bin + ":" + (Deno.env.get("PATH") ?? ""), PS_LOG: ps.log },
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  }).output();
  const text = new TextDecoder().decode(r.stdout).trim();
  const line = text.split("\n").pop() ?? "";
  let out: Outcome;
  try {
    out = JSON.parse(line);
  } catch {
    throw new Error(
      mode + ": the fixture printed no outcome (exit " + r.code + "):\n" + text + "\n" +
        new TextDecoder().decode(r.stderr).slice(-2000),
    );
  }
  const psCalls = (await Deno.readTextFile(ps.log).catch(() => "")).split("\n").filter(Boolean);
  return { out, psCalls };
}

/** Never leave a survivor, even when the assertion that found it is about to fail. */
async function reapAll(pids: Record<string, number>): Promise<void> {
  for (const pid of Object.values(pids)) if (pidAlive(pid)) await reapTree(pid);
}

Deno.test("process group: the recording ps is the one a walk reaches (positive control)", async () => {
  const { psCalls } = await runPath("control");
  assert(
    psCalls.length > 0,
    "a descendants() walk ran no recorded ps: the PATH shim is not in effect",
  );
});

for (
  const [mode, what] of [
    ["repl_stop", "repl_stop (Repl.close)"],
    ["stop_worker", "stopWorker (ShellWorker.stop)"],
    ["mcp_close", "closing an MCP server (McpConnection.close)"],
    ["quit", "a quit's cascade (Rollout.close over an agent, its repl and a shell worker)"],
  ] as const
) {
  Deno.test(
    "process group: " + what + " kills a backgrounded sleep and a server, with NO ps",
    async () => {
      const { out, psCalls } = await runPath(mode);
      try {
        const names = Object.keys(out.pids);
        assertEquals(
          names.length,
          mode === "quit" ? 4 : 2,
          "the children did not all start: " + JSON.stringify(out),
        );
        for (const n of names) {
          assert(out.before[n], n + " was not alive before the teardown: " + JSON.stringify(out));
        }
        for (const n of names) {
          assertEquals(
            out.after[n],
            false,
            n + " (pid " + out.pids[n] + ") survived " + what + ": " + JSON.stringify(out),
          );
        }
        assertEquals(
          psCalls,
          [],
          what + " ran ps — something on the teardown path still walks a tree",
        );
      } finally {
        await reapAll(out.pids);
      }
    },
  );
}

Deno.test("process group: a descendant that LEAVES the group survives the teardown, and the doctor claims it", async () => {
  const dir = await scratchDir("loom-pgroup-escape-");
  // A run folder in argv is the doctor's marker (`loom/doctor.ts`); one that never existed, for the reason
  // `tests/doctor_test.ts`'s `fakeRun` gives.
  const run = "/tmp/loom-doctor-box-" + Math.random().toString(16).slice(2, 10) + "/loom-run-" +
    Math.random().toString(16).slice(2, 18);
  const secs = await unusedSleepSeconds(37_000, 9_000);
  const pidFile = join(dir, "escapee.pid");
  // A deno that spawns its child DETACHED — a group of its own, as a nested loom does with its repls — and
  // stays alive under the shell, which is the one escape shape a walk would have seen.
  const js = 'const c = new Deno.Command("sh", { args: ["-c", "sleep ' + secs + "; : # " + run +
    '/escape"], detached: true, stdin: "null", stdout: "null", stderr: "null" }).spawn(); ' +
    "Deno.writeTextFileSync(" + JSON.stringify(pidFile) + ", String(c.pid)); await c.status;";
  await Deno.mkdir(join(dir, "log"), { recursive: true });
  const w = new ShellWorker({
    id: "w-1",
    name: "escape",
    workdir: dir,
    token: "t",
    logDir: join(dir, "log"),
    cmd: "'" + Deno.execPath() + "' eval '" + js + "' >/dev/null 2>&1 & wait",
  });
  w.start();
  let escapee = 0;
  try {
    await until(
      "the escapee to record its pid",
      async () => {
        escapee = Number((await Deno.readTextFile(pidFile).catch(() => "")).trim());
        return escapee > 0 && pidAlive(escapee);
      },
      () => "no live pid in " + pidFile,
      { timeoutMs: 20_000, everyMs: 50 },
    );
    await w.stop();
    // THE LIMIT, asserted: the group kill did not reach it.
    assert(
      pidAlive(escapee),
      "the escapee died with the group — then it never left it, and this test proves nothing",
    );
    // Its parent (the deno, in the group) is dead, so it is reparented: the shape the doctor judges.
    let found: ReturnType<typeof classify>[number] | undefined;
    await until(
      "the doctor to name the escapee as an orphan",
      async () => {
        const procs = await snapshot();
        const p = procs.find((x) => x.pid === escapee);
        if (!p || p.ppid > 1) return false;
        found = classify(procs, { roots: [dir], protect: [] }).find((f) => f.proc.pid === escapee);
        return found !== undefined;
      },
      () => "pid " + escapee + " was never parentless and classified",
      { timeoutMs: 20_000, everyMs: 100 },
    );
    assertEquals(found!.verdict, "orphan", JSON.stringify(found));
    assertEquals(
      found!.ours,
      true,
      "the run folder in argv must make it OURS: " + JSON.stringify(found),
    );
  } finally {
    if (escapee) await reapTree(escapee);
    await w.stop().catch(() => {});
  }
});

removeScratchAtEnd();
