// A CLOSED TERMINAL IS A SHUTDOWN, not a kill: loombot run in a real pty, the pty hung up, and every process
// loom spawned for it asserted GONE afterwards.
//
// WHY THIS IS ITS OWN TEST. loom's long-lived children (a repl, a shell worker, an MCP server) lead process
// groups of their own and have NO controlling terminal (`loom/proctree.ts`, `OWN_GROUP`), so the SIGHUP a
// closing terminal sends reaches loombot alone. Before loombot listened for SIGHUP, its default action ended
// loombot on the spot — no `closeAll`, no group kill — and the children were reparented to init and kept
// running. Measured on this file before the fix: loombot gone, the repl and both `sleep`s still alive.
//
// WHAT "CLOSE THE TERMINAL" IS HERE: `Pty.close()` kills `script`, which owns the pty master, so the pty's
// session gets the hangup — the same event as a terminal window being closed. It then waits up to 15 s for
// the session to leave before it escalates (`tests/fixtures/tui_pty.ts`), which is longer than the teardown
// needs, so a pass is loombot's own shutdown and not that escalation.
import { assert, assertEquals } from "@std/assert";
import { existsSync } from "@std/fs";
import { join } from "@std/path";
import { enrollDeviceAt, signIn } from "./authed.ts";
import { until } from "./poll.ts";
import { pidAlive, scriptedProvider } from "./spawned.ts";
import { Pty, ptySupport } from "./fixtures/tui_pty.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const missing = await ptySupport();
if (missing) console.log("loombot hangup pty test SKIPPED: " + missing);

function freePort(): number {
  const probe = Deno.listen({ port: 0 });
  const port = (probe.addr as Deno.NetAddr).port;
  probe.close();
  return port;
}

/**
 * The pid a scripted turn wrote into the workdir, once it is WRITTEN: `echo $! > f` creates the file before
 * it writes the number, so a file that exists can still be empty (measured on the ubuntu runner: "holds no pid").
 * Re-read on `until`'s timer because another process writes it, and the only event for that (`watchFs`) fires
 * on the empty create just the same.
 */
async function pidIn(file: string, said: () => Promise<string>): Promise<number> {
  const read = () => Number(existsSync(file) ? Deno.readTextFileSync(file).trim() : "");
  await until("the turn to write a pid into " + file, () => read() > 0, said, {
    timeoutMs: 30_000,
  });
  return read();
}

Deno.test({
  name:
    "loombot: a terminal hangup (SIGHUP) runs the teardown, and loom's detached children go with it",
  ignore: missing !== null,
  sanitizeResources: false,
  fn: async () => {
    const root = await scratchDir("loombot-hangup-");
    const home = join(root, "home");
    const scope = join(root, "scope");
    const script = join(root, "script.json");
    await Deno.mkdir(home, { recursive: true });
    await Deno.mkdir(scope, { recursive: true });
    // ONE TURN, THREE DETACHED GROUPS: the repl the code runs in (it writes its own pid) with a `sleep` in its
    // group, and a plain `sh()` that returned leaving a job in that same group; a shell worker whose shell
    // `exec`s into a `sleep` of its own; and a BOUNDED `sh()` still in flight, which leads a group of its own
    // that does NOT die with the repl's — the harness kills it from the repl's group file
    // (`loom/cmdgroups.ts`). The code returns at once, so all of them are still running when the terminal
    // closes.
    await Deno.writeTextFile(
      script,
      JSON.stringify([{
        tool: "repl_run",
        args: {
          code: [
            "await Deno.writeTextFile('repl.pid', String(Deno.pid));",
            "new Deno.Command('sh', { args: ['-c', 'echo $$ > sleep.pid; exec sleep 300'] }).spawn();",
            "await startWorker.shell('hup', 'echo $$ > shell.pid; exec sleep 301');",
            "sh('echo $$ > cmd.pid; exec sleep 302 >/dev/null 2>&1', { killAfterSec: 600 });",
            "await sh('sleep 303 >/dev/null 2>&1 & echo $! > cmdjob.pid');",
            "return 'spawned';",
          ].join("\n"),
        },
      }]),
    );
    const deviceId = await enrollDeviceAt(scope);
    scriptedProvider(home, script);
    const port = freePort();
    const pty = await Pty.open({
      cwd: scope,
      cols: 120,
      rows: 40,
      argv: [
        Deno.execPath(),
        "run",
        "-A",
        new URL("../loombot/main.ts", import.meta.url).pathname,
        "--port",
        String(port),
      ],
      env: { HOME: home, LOOM_PROD: "" },
    });
    let closed = false;
    const pids: Record<string, number> = {};
    try {
      const base = "http://127.0.0.1:" + port;
      const said = async () => (await pty.rows()).join("\n");
      let cookie = "";
      await until(
        "loombot to answer a signed-in request",
        async () => {
          try {
            cookie = await signIn(base, deviceId);
            return (await fetch(base + "/apis/sessions", { headers: { cookie } }).then(
              async (r) => {
                await r.body?.cancel();
                return r.status;
              },
            )) === 200;
          } catch {
            return false;
          }
        },
        said,
        { timeoutMs: 30_000 },
      );
      const made = await fetch(base + "/apis/sessions", {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({ text: "leave processes running" }),
      });
      assertEquals(made.status, 200, "the session did not start: " + await made.text());
      await made.body?.cancel().catch(() => {});
      for (const name of ["repl", "sleep", "shell", "cmd", "cmdjob"]) {
        pids[name] = await pidIn(join(scope, name + ".pid"), said);
        assert(
          pidAlive(pids[name]),
          name + " is not running, so 'gone after the hangup' would prove nothing",
        );
      }

      // THE HANGUP.
      await pty.close();
      closed = true;
      // TWO FACTS, IN ORDER: that the hangup ran the teardown (only `shutdown()` writes this file, and
      // `close()` has already waited for loombot to exit — so it is there or it never will be), and that
      // every process the teardown killed is gone (measured: ~1 ms after `close()` returns, so the ceiling
      // is a hang detector).
      const log = join(scope, ".loom", "loombot", "shutdown.log");
      assert(
        existsSync(log),
        "no shutdown log after the hangup — loombot ended WITHOUT running its teardown." + "\n" +
          await said(),
      );
      await until(
        "every process loom spawned to be gone after the hangup",
        () => Object.values(pids).every((p) => !pidAlive(p)),
        async () =>
          "still alive: " +
          JSON.stringify(Object.fromEntries(Object.entries(pids).filter(([, p]) => pidAlive(p)))) +
          "\nloombot's shutdown log:\n" + await Deno.readTextFile(log),
        { timeoutMs: 10_000 },
      );
    } finally {
      if (!closed) await pty.close().catch(() => {});
      for (const p of Object.values(pids)) {
        try {
          Deno.kill(p, "SIGKILL");
        } catch { /* gone, which is the point */ }
      }
      await Deno.remove(root, { recursive: true }).catch(() => {});
    }
  },
});

removeScratchAtEnd();
