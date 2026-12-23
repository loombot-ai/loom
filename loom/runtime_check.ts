// THE RUNTIME CHECK — PROOF THAT THIS BUILD CAN RUN A REPL: one exec, no model, no network.
//
// ONE DOOR, ONE IMPLEMENTATION: `loom --doctor` reports it as the RUNTIME row, and that row's answer IS the
// report's exit code. It has no flag of its own, and the line beside `loom --help`'s flag list says where
// the question is answered.
//
// WHERE THE EVIDENCE GOES, and why it is not a temp dir (Xiaohu, 2026-10-05). The exec writes
// `.loom/doctor/repl-ran.txt` INSIDE THE WORKDIR it is handed: `.loom/` is loom's own dotfolder there
// (sessions, runs and logs live in it), so the project root stays clean — and the path is STABLE, which is
// the whole point, because the release gate STATS that file from OUTSIDE the artifact, so the artifact never
// grades itself. The exec also creates the folder itself, with the child's grants, which proves one more
// real thing: a session needs `.loom/` made in its workdir too.
//
// WHY IT EXISTS. `tools/package.ts` runs every artifact before it exits 0, and `--version` exiting 0 was
// never the question: the 2026-09-30 artifact answered `--version` perfectly while its repl child was
// `<artifact> run --quiet ... js_repl.ts`, which the artifact refused with `[loom] unknown option
// --quiet` AND EXITED 0. A turn in that binary looked alive and did nothing. So the packaging step needs
// a check that fails when the repl does not RUN, and this is it: it drives the SAME `Repl` the agent
// drives (`worker/agent.ts` `repl_run` is a call to it), asserts the file the exec wrote is on disk, and
// checks the value that came back — then the caller exits 0, or prints the reason and exits 1.
//
// WHY A FLAG AND NOT A SCRIPT: it must be runnable on the ARTIFACT itself, where nothing but the
// artifact exists. It needs no provider, no session, no run directory, no bridge and no model: the repl
// builds its own private channel when the bridge URL it is handed has nothing behind it (`channel.ts`
// `privateChannels`), exactly as a test does. The only thing it writes into the workdir is the file the
// exec was told to write.
import { join } from "@std/path";
import { Repl, replChild } from "./repl/repl.ts";

export type CheckResult = { ok: true; note: string } | { ok: false; why: string };

/**
 * The evidence the exec writes, RELATIVE to the workdir it runs in, and the value it returns. Both are
 * checked, and in that order of strength: the file from HERE (where the gate looks), the value here too.
 *
 * FORWARD SLASHES IN THE LITERAL, deliberately: this string is a PATH inside the child's own source, and a
 * `join` would put a backslash in it on Windows, where `\d` in a JS string is just `d`.
 */
const EVIDENCE = ".loom/doctor/repl-ran.txt";
const CODE = [
  "await Deno.mkdir('.loom/doctor', { recursive: true });",
  "await Deno.writeTextFile('" + EVIDENCE + "', 'yes');",
  "const back = await Deno.readTextFile('" + EVIDENCE + "');",
  "if (back !== 'yes') throw new Error('the file read back as ' + JSON.stringify(back));",
  "return 'repl-ran: ' + back;",
].join("\n");

/**
 * Run one repl exec in `workdir` and say whether the repl works.
 *
 * NEVER THROWS: the answer is the return value, because this is a command whose whole job is to say why
 * it could not. A catch-all is right here and wrong almost everywhere else — a check that throws reports
 * the stack of the check instead of the state of the build.
 */
export async function runtimeCheck(workdir: string): Promise<CheckResult> {
  // The child snapshot FIRST, so a build that cannot even produce a child says so here rather than
  // inside a spawn. In a compiled loom this is what unpacks the embedded child onto real disk
  // (`child_snapshot.ts` `snapshotBundled`), which is the half a `deno` on PATH alone cannot do.
  try {
    replChild();
  } catch (e) {
    return { ok: false, why: "[loom] the repl child could not be prepared: " + message(e) };
  }
  const logDir = await Deno.makeTempDir({ prefix: "loom-runtime-check-" });
  let repl: Repl | undefined;
  try {
    repl = new Repl({
      name: "check",
      workdir,
      logDir,
      // Nothing is published under this URL, so the repl mints its own private channel: no bridge, no
      // run, no credentials of anybody else's.
      bridgeUrl: "http://127.0.0.1:0/runtime-check",
      token: crypto.randomUUID().replaceAll("-", ""),
      workerId: "runtime-check",
      // No provider is involved, so these are loom's own attachment caps (`sendable.ts`) at their
      // provider-agnostic shape: the child refuses to start without them on its init line.
      attachmentLimits: {
        provider: "runtime-check",
        image: { bytes: 3_750_000, side: 8000, perRequest: 20 },
        document: { bytes: 4_500_000, perRequest: 5 },
      },
      onOutput: () => {},
    });
    const out = await repl.run(CODE, "runtime-check", {
      // Nothing to hand a turn back FOR: this is one exec and there is no model waiting on it.
      wake: new Promise(() => {}),
      waitMs: 250,
      maxWaitMs: 30_000,
    });
    // THE CHILD DIED BEFORE IT BECAME A REPL. Its own message quotes the child's stderr (`deno_cli.ts`
    // `childNeverCameUp`), so it is passed through untouched: the row says what the child said rather
    // than a guess about why.
    const fatal = repl.neverCameUp;
    if (fatal) return { ok: false, why: fatal };
    if (!out.finished) {
      return {
        ok: false,
        why: "[loom] the repl did not answer the check within " + Math.round(30_000 / 1000) +
          "s. Nothing was proved about this build. See the child's log in " + logDir + "\n" +
          "  child stderr: " + firstLine(await readChildStderr(logDir)),
      };
    }
    if (out.error) {
      return { ok: false, why: "[loom] the repl answered the check with an error:\n" + out.error };
    }
    // THE FILE, and it is checked from HERE rather than in the exec: the exec runs in the child, with the
    // child's grants, so a child that read its own write back proves the child could write — and this
    // proves it landed where the harness looks. Two ends of one claim.
    let onDisk = false;
    try {
      onDisk = (await Deno.stat(join(workdir, ".loom", "doctor", "repl-ran.txt"))).isFile;
    } catch { /* nothing was written: the file IS the assertion */ }
    const said = textOf(out.value);
    if (!onDisk) {
      return {
        ok: false,
        why: "[loom] the repl ran and did not write " + EVIDENCE + " in " + workdir +
          ". The child's log is in " + logDir + "\n  child stderr: " +
          firstLine(await readChildStderr(logDir)),
      };
    }
    if (!said.includes("repl-ran: yes")) {
      return {
        ok: false,
        why: "[loom] the repl wrote " + EVIDENCE + " but did not return the value: " +
          JSON.stringify(said),
      };
    }
    return {
      ok: true,
      note: "repl: ran — the child wrote " + EVIDENCE + " and returned " + JSON.stringify(said),
    };
  } catch (e) {
    // A `ReplUnavailableError` from the spawn lands here: the child never came up, so there is no repl
    // to check and nothing was proved about this build.
    return { ok: false, why: message(e) };
  } finally {
    await repl?.close().catch(() => {});
    await Deno.remove(logDir, { recursive: true }).catch(() => {});
  }
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** The first non-empty line of the child's stderr — what the check quotes when something went wrong. */
async function readChildStderr(logDir: string): Promise<string> {
  const file = join(logDir, "stderr");
  const text = await Deno.readTextFile(file).catch(() => "");
  return firstLine(text);
}

function firstLine(text: string): string {
  return text.split("\n").map((l) => l.trim()).find(Boolean) ?? "(nothing)";
}

/** The text a returned value became (`js/value.ts` encodes it, `blocks.ts` renders it). */
function textOf(blocks: { type: string; text?: string }[] | undefined): string {
  return (blocks ?? []).map((b) => b.text ?? "").join(" ").trim();
}
