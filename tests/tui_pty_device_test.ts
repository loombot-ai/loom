// A PTY NAMES ITS OWN DEVICE. The launcher writes `tty` into the caller's folder, and a caller that opens a
// second pty in the same folder (`atTerminal` run four times in one workdir, `tests/sessions_test.ts`) must
// get the second pty's device, not the first one's file: `waitRaw` reads the line discipline off that device
// and `close()` waits on the processes holding it.
import { assert } from "@std/assert";
import { Pty, ptySupport } from "./fixtures/tui_pty.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const missing = await ptySupport();
if (missing) console.log("pty device test SKIPPED: " + missing);

Deno.test({
  name: "Pty: a second pty opened in the same folder reports its own device, not the first one's",
  ignore: missing !== null,
  fn: async () => {
    const dir = await scratchDir("loom-pty-device-");
    const hold = { cwd: dir, cols: 80, rows: 24, argv: ["/bin/sh", "-c", "exec cat >/dev/null"] };
    const first = await Pty.open(hold);
    try {
      const second = await Pty.open(hold);
      try {
        assert(
          second.device !== first.device,
          "both ptys say " + first.device + " — the second read the first one's file",
        );
      } finally {
        await second.close();
      }
    } finally {
      await first.close();
    }
  },
});

removeScratchAtEnd();
