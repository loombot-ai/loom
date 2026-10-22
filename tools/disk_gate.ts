/**
 * THE DISK GATE — one line about the DISK, before the suite says `os error 28` 154 times.
 *
 * 2026-10-06: a full disk turned a whole run red — 154 tests, every one of them
 * `No space left on device (os error 28)` — and the run was then spent looking for a bug that was not
 * there. That is the most expensive shape a red suite has: it costs the ten minutes AND the person who
 * reads the stack traces. This checks the room FIRST and, when there is not enough, says so in the first
 * line of the output, in terms of the disk.
 *
 * WHAT A RUN ACTUALLY TAKES (measured 2026-10-09 on this machine, `du`): a run's own `tmp/` reached
 * **1.3 GB** in one run (919 MB, 516 MB, 168 MB and 129 MB in others), against 10 MB for the same run's
 * `root/` traces. `$TMPDIR` inside a loom run IS that folder, so anything that writes temp files — the
 * test suite included — grows it.
 *
 * AND NOTHING SWEEPS IT PROMPTLY: `loom/prune_runs.ts` prunes a conversation's `run-*` folders only when
 * a session over that conversation STOPS cleanly (a crash is caught up by the next clean stop), it
 * spends at most 250 ms, and its rules KEEP a run that is among the 10 newest or younger than 14 days,
 * plus the run holding the root's last compaction archive. So 44 run folders and 3.2 GB were live here
 * the day this was written. The number below is a floor, not a budget: it is the point at which the
 * suite is more likely to fail on the disk than on the code.
 *
 * THE THRESHOLD is `LOOM_TEST_MIN_FREE_MB`, default 4096 — the same order as the 4.8 GB that had to be
 * freed before the suite would run at all.
 *
 * **AND IT IS A FLOOR FOR RUNNING AT ALL, NOT A BUDGET THE SUITE SPENDS.** Measured 2026-10-22: one
 * `deno test -A tests/` takes **114.8 MB** and `df` moved 5.08 -> 4.41 -> 5.41 GiB while it ran, because
 * what is on the volume is not what it makes. The refusal sentence below used to say "the suite asks for
 * 4.0 GiB", and that was quoted as a requirement while an agent hunted for a leak that did not exist: the
 * volume was nearly full, which is the only thing this gate can see.
 */

/** What a suite run is asked to have free, in MiB, unless the environment says otherwise. */
export const DEFAULT_MIN_FREE_MB = 4096;

export function minFreeMb(): number {
  const raw = Deno.env.get("LOOM_TEST_MIN_FREE_MB");
  const n = raw === undefined ? NaN : Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_MIN_FREE_MB;
}

/**
 * Free MiB at `path`'s filesystem, from `df -kP` (POSIX output: one line per filesystem, 1024-byte
 * blocks, so `Available` is field 4 on every unix this runs on).
 */
export async function freeMb(path: string): Promise<number> {
  const out = await new Deno.Command("df", {
    args: ["-kP", path],
    stdout: "piped",
    stderr: "piped",
  })
    .output();
  const text = new TextDecoder().decode(out.stdout).trim();
  if (!out.success) {
    throw new Error(
      "df -kP " + path + " failed: " + new TextDecoder().decode(out.stderr).trim(),
    );
  }
  const rows = text.split("\n");
  const cols = rows[rows.length - 1].split(/\s+/);
  const availKb = Number(cols[3]);
  if (!Number.isFinite(availKb)) throw new Error("could not read `df -kP " + path + "`: " + text);
  return Math.floor(availKb / 1024);
}

export interface DiskVerdict {
  ok: boolean;
  /** ONE line, meant to be the first thing a run prints. */
  line: string;
}

const gib = (mb: number) => (mb / 1024).toFixed(1) + " GiB";

/** The verdict for the WORST of `paths`, so one full volume is enough to refuse. */
export async function checkDisk(paths: string[], needMb = minFreeMb()): Promise<DiskVerdict> {
  const checked = await Promise.all(paths.map(async (path) => ({ path, mb: await freeMb(path) })));
  const worst = checked.reduce((a, b) => (b.mb < a.mb ? b : a));
  // WHAT THE NUMBER IS NOT, and this line said it wrong for a night (2026-10-22): the second figure is a
  // FLOOR FOR RUNNING AT ALL, not what a run needs. "the suite asks for 4.0 GiB" reads as a requirement, and
  // it was quoted as one while `df` moved 5.08 -> 4.41 -> 5.41 GiB during a single 15-minute run of a suite
  // that had taken 114.8 MB. So it names the VOLUME, which is the thing that was nearly full.
  const head = "disk: " + gib(worst.mb) + " free at " + worst.path +
    " — the VOLUME is nearly full; this gate refuses below " + gib(needMb) +
    ", a floor for running at all (a run itself takes ~115 MB)";
  if (worst.mb >= needMb) return { ok: true, line: head + " — ok" };
  return {
    ok: false,
    line: head +
      " — REFUSING TO RUN: this is the DISK, not the code. A full disk makes ~154 tests " +
      'fail as "No space left on device (os error 28)", and the run is then spent on a bug that is' +
      " not there. Free space (or set LOOM_TEST_MIN_FREE_MB, or point TMPDIR at another volume), " +
      "then re-run.",
  };
}

if (import.meta.main) {
  const args = Deno.args.filter((a) => a !== "--");
  const paths = args.length > 0 ? args : [Deno.cwd(), Deno.env.get("TMPDIR") ?? Deno.cwd()];
  const verdict = await checkDisk(paths);
  console.log(verdict.line);
  Deno.exit(verdict.ok ? 0 : 1);
}
