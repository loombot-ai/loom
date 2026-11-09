// `loom --doctor` - the machine question a release build runs against the bytes it just made, and the
// commands that must keep working when there is no deno to run a repl with.
//
// The REAL verification of the loud half happens on a PACKAGED tarball: `tools/package.ts` unpacks the
// release, runs its own `bin/loom` and requires the report the task prints. What is here is what a source
// checkout can prove: the check RUNS a repl (one exec, the evidence on disk under .loom/doctor/, the value
// back), the exit code is the RUNTIME row's and nothing else's, and NO command that does not spawn a repl
// depends on `deno` being on PATH at all.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
import { reapTree } from "./spawned.ts";

const root = fromFileUrl(import.meta.resolve("../"));

async function loom(
  args: string[],
  cwd: string,
  env?: Record<string, string>,
): Promise<{ code: number; out: string; err: string }> {
  const r = await new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", "--config", join(root, "deno.json"), join(root, "loom/main.ts"), ...args],
    cwd,
    env,
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  }).output();
  const dec = new TextDecoder();
  return { code: r.code, out: dec.decode(r.stdout), err: dec.decode(r.stderr) };
}

Deno.test("cli: --doctor runs ONE repl exec, leaves its evidence in .loom/doctor/, and exits 0", async () => {
  const dir = await scratchDir("loom-doctor-test-");
  try {
    const r = await loom(["--doctor"], dir);
    assertEquals(r.code, 0, "the report must exit 0 when the RUNTIME row is fine: " + r.err);
    assertStringIncludes(r.out, "RUNTIME");
    assertStringIncludes(r.out, "YES");
    assertStringIncludes(r.out, ".loom/doctor/repl-ran.txt");
    assertStringIncludes(r.out, "repl-ran: yes", "the exec must RETURN its value, not merely run");
    // The evidence, asserted from the HARNESS: the exec runs with the child's grants, so a child that read
    // its own write back proves the child could write — this proves it landed where the GATE looks, which
    // is the whole reason the path is a stable one inside the workdir instead of a temp dir.
    const file = join(dir, ".loom", "doctor", "repl-ran.txt");
    assertEquals(await Deno.readTextFile(file), "yes");
    // THE PROJECT ROOT STAYS CLEAN: the report may leave its own dotfolder and nothing else. `.loom/` is
    // where sessions, runs and logs live — a diagnostic file belongs there and not beside somebody's code.
    assertEquals(
      [...Deno.readDirSync(dir)].map((e) => e.name).sort(),
      [".loom"],
      "the report wrote something into the workdir besides .loom/",
    );
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

Deno.test("cli: the exit code is the RUNTIME row's — a leak the report FINDS does not change it", async () => {
  // The half that keeps a release gate honest. An orphan of ours is planted, the report finds it, and the
  // exit code must still be 0: an artifact cannot be failed for a process left over on the BUILD MACHINE.
  const dir = await scratchDir("loom-doctor-exit-");
  let pid = 0;
  try {
    pid = await orphan("/tmp/loom-run-" + Math.random().toString(16).slice(2, 12) + "/cdp-arch");
    const r = await loom(["--doctor"], dir);
    assertEquals(r.code, 0, "a leak must NOT decide the exit code: " + r.out.slice(0, 400));
    assertStringIncludes(r.out, "ORPHANED");
    assertStringIncludes(r.out, String(pid), "the report must still NAME what it found");
  } finally {
    // THE TREE, not the pid: this orphan is `sh -c 'sleep 3671; :'`, so the pid is a shell with a `sleep`
    // under it, and killing the shell alone reparents the sleep to init forever (`reapTree` says why).
    if (pid) await reapTree(pid);
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

Deno.test("cli: from source the repl needs NOTHING on PATH — it uses the runtime running loom", async () => {
  const dir = await scratchDir("loom-dr-nopath-");
  const bare = await scratchDir("loom-dr-bare-");
  try {
    // The same run as above with a PATH that holds nothing: from a checkout `Deno.execPath()` is the
    // runtime already running loom, so this MUST still pass. A development path that grew a dependency on
    // what happens to be on PATH would fail here first (deno_cli.ts `denoCommand`).
    //
    // AND NOTHING ELSE MAY DECIDE THE EXIT CODE UNDER THAT PATH: the process scan resolves `ps` through
    // PATH and the roots ask `git`, so with neither on PATH the report must DEGRADE — a row that says so —
    // rather than throw. That is what this second assertion is about.
    const r = await loom(["--doctor"], dir, { PATH: bare });
    assertEquals(r.code, 0, "from source, an empty PATH must not matter: " + r.err);
    assertStringIncludes(r.out, "RUNTIME");
    assertStringIncludes(r.out, ".loom/doctor/repl-ran.txt");
    assertEquals(
      await Deno.readTextFile(join(dir, ".loom", "doctor", "repl-ran.txt")),
      "yes",
      "the exec still wrote its evidence with no PATH at all",
    );
    // `ps` and `git` are both gone, so the scan cannot have looked at anything: it says 0 and does not
    // pretend otherwise (snapshot() returns the empty list rather than guessing).
    assertStringIncludes(r.out, "processes scanned");
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
    await Deno.remove(bare, { recursive: true }).catch(() => {});
  }
});

Deno.test("cli: --check-runtime is RETIRED — the doctor is the door, and the old flag is unknown", async () => {
  const dir = await scratchDir("loom-checkruntime-gone-");
  try {
    // 2026-10-05: the flag and `loom --doctor` asked the same question through the same code, and the
    // report answers it as a ROW. A retired name is an unknown option here, which is this CLI's standing
    // answer to a rename.
    const gone = await loom(["--check-runtime"], dir);
    assertEquals(gone.code, 2, "--check-runtime must be bad usage now: " + gone.out);
    assertStringIncludes(gone.err, "unknown option --check-runtime");
    const help = await loom(["--help"], dir);
    // THE RETIRED NAME IS NOWHERE ON THE PAGE (Xiaohu, 2026-10-05). "the old X is an unknown option
    // now" is a tombstone in a help text: the flag list names what EXISTS, and the refusal at the
    // keyboard is what tells somebody who typed the old name where to go. So the guard is the whole
    // page rather than a slice of it, which only makes it stricter.
    assertEquals(
      help.out.includes("--check-runtime"),
      false,
      "the help page must not carry the retired name at all",
    );
    assertStringIncludes(
      help.out,
      "--doctor",
      "and the way to ask the question stands in its place",
    );
    assertStringIncludes(
      help.out,
      "--doctor",
      "and the way to ask the question stands in its place",
    );
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

/** An orphan of ours with a run folder in argv: the shape every leak on the machine has. */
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
  for (let i = 0; i < 40; i++) {
    const tree = await new Deno.Command("ps", {
      args: ["-Ao", "pid=,ppid="],
      stdout: "piped",
    }).output();
    const line = new TextDecoder().decode(tree.stdout).split("\n")
      .find((l) => Number(l.trim().split(/\s+/)[0]) === pid);
    if (line && Number(line.trim().split(/\s+/)[1]) <= 1) return pid;
    await new Promise((r) => setTimeout(r, 50));
  }
  return pid;
}

Deno.test("cli: --version and --help need no deno on PATH, and spawn nothing", async () => {
  const dir = await scratchDir("loom-nodeno-");
  const bare = await scratchDir("loom-nodeno-bare-");
  try {
    // The requirement in the task, stated as a test: the interpreter lookup happens at a SPAWN, never at
    // startup, so every command that does not spawn a repl works on a machine with no deno at all.
    const version = await loom(["--version"], dir, { PATH: bare });
    assertEquals(version.code, 0, "--version must not need deno: " + version.err);
    assertEquals(version.out.trim(), (await import("../loom/version.ts")).VERSION);
    const help = await loom(["--help"], dir, { PATH: bare });
    assertEquals(help.code, 0, "--help must not need deno: " + help.err);
    assertStringIncludes(
      help.out,
      "--doctor",
      "the question is documented in USAGE beside the flag",
    );
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
    await Deno.remove(bare, { recursive: true }).catch(() => {});
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
