/**
 * A DEV SERVER THAT DOES WHAT `wrangler dev` DOES TO A TEARDOWN: a supervisor that RESPAWNS the process
 * holding the port.
 *
 *     deno run -A --config <repo>/deno.json tests/fixtures/respawn_dev.ts <port> [tag]
 *
 * `node`-wrangler spawns `esbuild` and `workerd`, and `workerd` is the one that binds. Kill the `workerd`
 * and the supervisor starts another one on the same port within a second — MEASURED 2026-11-08: 8787 was
 * still bound after killing the workerd twice, and only the whole tree freed it. That is what this file
 * reproduces, at no cost and with no `wrangler`: the parent prints `CHILD <pid>` on every spawn so a test
 * can kill exactly the port-holder and watch the port come back.
 *
 * TWO ARGUMENTS, TWO DIFFERENT TESTS, on purpose:
 *
 *   - The port-holder's argv is `deno eval <code>` and NOTHING else — no path of this file, no config.
 *     That is deliberate and it is the point: a real `workerd` does not carry the rig's own words in its
 *     argv either, so a teardown that looks for the rig's marker instead of walking the tree finds the
 *     supervisor and MISSES the process that holds the port.
 *   - `tag`, when given, goes into the child's own argv, which is how a test asks the marker path to
 *     find a member that has been reparented and is no longer anybody's descendant.
 *
 * Two processes are the minimum that can show the difference between "kill the pid" and "stop the tree".
 * The bound keeps a leaked run from living forever.
 */
const port = Number(Deno.args[0]);
const tag = Deno.args[1] ?? "";
const BOUND_MS = 120_000;
setTimeout(() => Deno.exit(0), BOUND_MS);

if (Deno.args[2] === "child") {
  // THE PORT-HOLDER, and it is a real listener: `portFree` has to answer about a real socket.
  Deno.serve({ hostname: "127.0.0.1", port, onListen: () => {} }, () => new Response("ok\n"));
} else {
  const spawnChild = () => {
    const code = "Deno.serve({hostname:'127.0.0.1',port:" + port +
      ",onListen(){}},()=>new Response('ok'));" +
      (tag === "" ? "" : " globalThis.t='" + tag + "';");
    const child = new Deno.Command(Deno.execPath(), {
      // NOT A PATH TO THIS FILE: the child's argv is the bare `eval` of the listener, so nothing in it
      // names the rig — exactly like a `workerd` under a `node` supervisor.
      args: ["eval", code],
      stdin: "null",
      stdout: "null",
      stderr: "null",
    }).spawn();
    console.log("CHILD " + child.pid);
    // THE RESPAWN IS THE POINT: the child's death is not the end of the service.
    void child.status.then(() => {
      setTimeout(spawnChild, 50);
    });
  };
  spawnChild();
}
