// CLOSING A PTY IS A HANGUP, and nothing else: `Pty.close()` is what every pty test calls "the terminal
// closed", so the child must get the kernel's SIGHUP — never a SIGTERM `script` decided to forward, which a
// loom answers differently (a second SIGTERM during the flush ends it at once, `loom/flush_on_signal.ts`).
// It tells the two apart only under util-linux `script`, which forwards a SIGTERM; BSD `script` just dies.
import { assertEquals } from "@std/assert";
import { join } from "@std/path";
import { Pty, ptySupport } from "./fixtures/tui_pty.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const missing = await ptySupport();
if (missing) console.log("pty close test SKIPPED: " + missing);

Deno.test({
  name: "Pty: close() hangs the child up — it gets SIGHUP, and no SIGTERM",
  ignore: missing !== null,
  fn: async () => {
    const dir = await scratchDir("loom-pty-close-");
    const got = join(dir, "got");
    const ready = join(dir, "ready");
    // Each trap writes what arrived and exits; `ready` says the traps are set before the pty is closed.
    const pty = await Pty.open({
      cwd: dir,
      cols: 80,
      rows: 24,
      argv: [
        "/bin/sh",
        "-c",
        "trap 'echo HUP >> " + got + "; exit 0' HUP; trap 'echo TERM >> " + got +
        "; exit 0' TERM; " +
        ": > " + ready + "; while :; do sleep 1; done",
      ],
    });
    try {
      await pty.waitFor(
        () => Deno.stat(ready).then(() => true, () => false),
        30,
        "the traps to be set",
      );
    } finally {
      await pty.close();
    }
    assertEquals(Deno.readTextFileSync(got).trim().split("\n"), ["HUP"]);
  },
});

removeScratchAtEnd();
