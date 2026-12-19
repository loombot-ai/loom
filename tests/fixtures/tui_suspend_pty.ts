/**
 * Drive the real loom TUI under a pty INSIDE AN INTERACTIVE bash, press Ctrl-Z, type `fg`, and report
 * the screen at each step.
 *
 * WHY bash. Job control needs a real job-control shell: loom stops itself with SIGTSTP, and a stop
 * signal sent to an ORPHANED process group is discarded by the kernel — which is what loom would be
 * if it led the pty session itself, as it does in tui_pty.ts. So bash is the session leader here,
 * loom is its job, bash prints "Stopped" and a prompt, and `fg` is typed at bash, which sends SIGCONT.
 *
 * PORTED FROM PYTHON 2026-09-30 (it was `tui_suspend_pty.py`): the pty (`script`), the screen model
 * (xterm) and the line-discipline wait (`stty -f`) all come from tui_pty.ts, which also explains
 * them. None of the assertions moved: they are all in the caller, as they were.
 */
import { fromFileUrl, join } from "@std/path";
import { type Look, Pty, shq } from "./tui_pty.ts";
import { scratchDir } from "./scratch.ts";

const root = fromFileUrl(new URL("../../", import.meta.url));

export type SuspendReport = {
  before: Look;
  stopped: Look;
  resumed: Look;
  after_q: Look;
  modes_seen: string[];
  /** xterm's own buffer type: after `fg`, and after the `q` that closes the overlay. */
  alternate: { resumed: boolean; after_q: boolean };
};

/**
 * `draft` is typed (Ctrl-J for each `|`) before Ctrl-Z, so the live region is taller than the shell's
 * own lines; `open` is `"` or an overlay command to open before Ctrl-Z.
 */
export async function driveSuspend(
  draft: string,
  open = "",
  { cols = 100, rows = 30 }: { cols?: number; rows?: number } = {},
): Promise<SuspendReport> {
  const dir = await scratchDir("loom_tui_suspend_");
  try {
    const scriptFile = join(dir, "script.json");
    const answers = [0, 1, 2].map((i) => ({
      text: "The answer number " + i + " is here, long enough to be a row.",
    }));
    await Deno.writeTextFile(scriptFile, JSON.stringify(answers));

    // A one-word command, so `fg` echoes one short line — as it does for a real `loom`.
    const launcher = join(dir, "l");
    await Deno.writeTextFile(
      launcher,
      "#!/bin/sh\nexec deno run -A --config " + shq(join(root, "deno.json")) + " " +
        shq(join(root, "loom", "main.ts")) + " --provider scripted:" + shq(scriptFile) + "\n",
    );
    await Deno.chmod(launcher, 0o755);

    const pty = await Pty.open({
      cwd: dir,
      cols,
      rows,
      argv: ["bash", "--norc", "--noprofile", "-i"],
      env: {
        TERM: "xterm-256color",
        NO_COLOR: "1",
        PS1: "$ ",
        BASH_SILENCE_DEPRECATION_WARNING: "1",
        // CI SET, ON EVERY MACHINE: a runner exports it, and ink reads it (see `chat` in loom/cli/tui.tsx).
        // Pinned, so a laptop measures what the runner measures.
        CI: "true",
      },
    });
    try {
      await pty.pump(1.0);
      await pty.write("clear; ./l\r");
      await pty.waitFor(
        () => pty.someRow((row) => row.includes("Welcome to loom")),
        30,
        "the welcome banner",
      );
      await pty.waitRaw();
      for (let i = 0; i < 3; i++) {
        await pty.write("hello " + i + "\r");
        await pty.waitFor(
          async () =>
            (await pty.rows()).filter((row) => row.includes("answer number")).length >= i + 1,
          30,
          "answer " + i,
        );
        await pty.pump(0.4);
      }
      if (draft) {
        await pty.write(draft.replaceAll("|", "\n"));
        await pty.pump(0.5);
      }
      if (open) {
        await pty.write(open + "\r");
        await pty.waitFor(() => pty.modesSeen().includes("1049h"), 15, "the alternate screen");
        await pty.pump(0.5);
      }
      const before = await pty.look();

      await pty.write("\u001a");
      await pty.waitFor(
        () => pty.someRow((row) => row.includes("Stopped")),
        15,
        "bash to report the job stopped",
      );
      await pty.pump(0.5);
      const stopped = await pty.look();

      await pty.write("fg\r");
      // THE REPAINT, NOT A PUMP: on the Linux runner `fg` came back with the log rows and no live frame drawn
      // yet (no prompt with the draft, no overlay). Settle, then for the draft wait for ITS row - a `» hello`
      // row starts with the same glyph and is not the prompt.
      if (open) await pty.pump(1.5);
      await pty.settle();
      if (!open && draft) {
        await pty.waitFor(
          () => pty.someRow((row) => row.trimStart().startsWith("» " + draft.split("|")[0])),
          15,
          "the draft after fg",
        );
      }
      const resumed = await pty.look();
      const resumedAlt = await pty.alternate();

      if (open) {
        await pty.write("q");
        // THE SECOND `1049l`: the first one is the Ctrl-Z's, so `.includes` was already true and the wait
        // returned at once - `after_q` was read before `q` had been processed (Linux: three modes, the last
        // `1049l` never observed).
        await pty.waitFor(
          () => pty.modesSeen().filter((m) => m === "1049l").length >= 2,
          15,
          "the primary screen again",
        );
        await pty.pump(0.7);
      }
      const after_q = await pty.look();
      const afterQAlt = await pty.alternate();

      return {
        before,
        stopped,
        resumed,
        after_q,
        modes_seen: pty.modesSeen(),
        alternate: { resumed: resumedAlt, after_q: afterQAlt },
      };
    } finally {
      await pty.write("\u0015\u0004"); // clear the draft, then Ctrl-D
      await pty.pump(1.0);
      await pty.write("exit\r");
      await pty.pump(0.5);
      await pty.close();
      await Deno.remove(dir, { recursive: true });
    }
  } catch (e) {
    throw e;
  }
}
