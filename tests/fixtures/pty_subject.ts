/**
 * THE TEST PROCESS `tests/pty_reap_test.ts` KILLS. It is a whole `deno` process on purpose: the claim is
 * about what a pty test leaves behind when the TEST's own process is gone, and a body that ends in a
 * `finally` (which every caller of `Pty` has) cannot demonstrate that.
 *
 *     deno run -A --config <repo>/deno.json tests/fixtures/pty_subject.ts <dir> <mode>
 *
 * It opens a pty on the REAL TUI — the same path `driveOverlay` drives, which is the one that leaked —
 * waits for the welcome banner, prints `<script pid> <dir>` on ONE line, and then behaves as `mode` says:
 *
 *   hang   sleep, so the harness can SIGKILL it: no `finally`, no shutdown path, the crash case.
 *   exit   `Deno.exit(3)`, which is the shape of an assertion that fails OUTSIDE a try/finally — the
 *          process ends with the pty still open and the pipe still its own.
 *   close  the ordinary end: `pty.close()`, exactly as the real pty tests do.
 *
 * It prints nothing else, so the line the harness reads is unambiguous.
 */
import { join } from "@std/path";
import { fromFileUrl } from "@std/path";
import { Pty } from "./tui_pty.ts";

const root = fromFileUrl(new URL("../../", import.meta.url));
const dir = Deno.args[0];
const mode = Deno.args[1] ?? "hang";
if (!dir) {
  console.error("usage: pty_subject.ts <dir> <hang|exit|close>");
  Deno.exit(2);
}
Deno.mkdirSync(dir, { recursive: true });
const scriptFile = join(dir, "script.json");
await Deno.writeTextFile(scriptFile, JSON.stringify([{ text: "first answer" }]));

const pty = await Pty.open({
  cwd: dir,
  cols: 100,
  rows: 30,
  argv: [
    "deno",
    "run",
    "-A",
    "--config",
    join(root, "deno.json"),
    join(root, "loom", "main.ts"),
    "--provider",
    "scripted:" + scriptFile,
  ],
  env: { TERM: "xterm-256color", NO_COLOR: "1" },
});
await pty.waitFor(
  () => pty.someRow((row) => row.includes("Welcome to loom")),
  30,
  "the welcome banner",
);
console.log(pty.pid + " " + dir);

if (mode === "exit") Deno.exit(3);
if (mode === "close") {
  await pty.close();
  Deno.exit(0);
}
await new Promise((ok) => setTimeout(ok, 120000));
