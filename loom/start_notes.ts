/**
 * WHERE A START-TIME CLEANUP FAILURE IS SAID — one line, once, and never raw across a drawn screen.
 *
 * The start sweeps (`tmpdir.ts` `sweepStaleRunDirsAtStart`, `doctor.ts` `sweepDeadRuns`) run before the
 * session exists, and the temp sweep may finish AFTER its 300 ms budget, by which time an interactive `loom`
 * is a full-screen ink app. A raw `console.error` then lands in the middle of a frame. So a note goes:
 *
 * - to the SCREEN once one is attached (`toScreen`, given the TUI store's `notice`, so ink draws it the way
 *   it draws the driver's own lines), and to stderr only while there is none: task mode and loombot never
 *   attach one, and in interactive mode everything before the UI loads is before anything is drawn;
 * - to the RUN'S LOG (`root/log/handoff.log`) as well, once there is a run (`toRunLog`); a line that lands
 *   earlier is held and written when it is attached.
 */
import { dirname } from "@std/path";

/** One line onto a log file, making its folder; never throws (a log that cannot be written loses a line). */
function appendLine(path: string, line: string): void {
  try {
    Deno.mkdirSync(dirname(path), { recursive: true });
    Deno.writeTextFileSync(path, line + "\n", { append: true });
  } catch { /* the line has already been said on the screen or stderr */ }
}

interface StartNotes {
  /** Say one line: the screen if attached, else stderr; and the run's log, now or once it exists. */
  note(line: string): void;
  /** The UI is up: from now on a note is drawn by it, never written raw to stderr. */
  toScreen(notice: (line: string) => void): void;
  /** The run folder exists: write the held lines to its log, and every later one as it comes. */
  toRunLog(path: string): void;
}

export function startNotes(stderr: (line: string) => void = (l) => console.error(l)): StartNotes {
  let screen: ((line: string) => void) | undefined;
  let runLog: string | undefined;
  const held: string[] = [];
  return {
    note(line) {
      try {
        if (screen) screen(line);
        else stderr(line);
      } catch { /* saying it must never be what fails a start */ }
      if (runLog === undefined) held.push(line);
      else appendLine(runLog, line);
    },
    toScreen(notice) {
      screen = notice;
    },
    toRunLog(path) {
      if (runLog !== undefined) return; // the FIRST run of this process: a /resume opens another
      runLog = path;
      for (const line of held.splice(0)) appendLine(path, line);
    },
  };
}

/**
 * THE START SWEEPS, ONE FUNCTION FOR EVERY DOOR THAT STARTS A RUN (the CLI's `main.ts`, once per process, and
 * `loom acp`'s backend, once per distinct session cwd): the leftovers of DEAD runs in this workdir (`doctor.ts`
 * `sweepDeadRuns`), then the temp dirs of runs that are over (`tmpdir.ts` `sweepStaleRunDirsAtStart`).
 *
 * At a start because SIGKILL runs no handler, so the next start is the only place a leak can be reclaimed
 * (`bugs/merged/leaked-slack-mcp-trees.md`). Each acts only on what is PROVABLY a dead run's: a process
 * recorded by an owner pid that is gone, or an orphan naming this workdir and a run folder no live process
 * uses; a temp dir whose marked owner pid is gone (or, unmarked, a week old) and that no live process names.
 * A live concurrent session — its own pid alive, its children parented — is left alone by both.
 *
 * Every line it says goes to `say`, the door's own sink: the CLI's start note (`startNotes`), `loom acp`'s
 * stderr (its stdout is the protocol). That is the process sweep's REMOVAL lines and a FAILURE of either; the
 * temp sweep's removal lines stay quiet (`loom` is a full-screen ink app a moment from now). A failure is
 * never fatal and never silent —
 * a sweep that cannot run fails the same way at every start. The temp sweep is awaited up to
 * `START_SWEEP_BUDGET_MS` (300 ms) and then left running: fired and forgotten, it never finished in a task
 * run (`tracking:on-disk-layout`, P5).
 */
export async function sweepAtStart(workdir: string, say: (line: string) => void): Promise<void> {
  try {
    const { sweepDeadRuns } = await import("./doctor.ts");
    const swept = await sweepDeadRuns(workdir);
    for (const line of swept.lines) say(line);
  } catch (e) {
    say("[loom] start-time cleanup of dead runs failed: " + (e as Error).message);
  }
  try {
    const { sweepStaleRunDirsAtStart } = await import("./tmpdir.ts");
    await sweepStaleRunDirsAtStart({ warn: say });
  } catch (e) {
    say("[loom] start-time cleanup of stale temp dirs failed: " + (e as Error).message);
  }
}
