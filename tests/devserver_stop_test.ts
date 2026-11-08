/**
 * A DEV SERVER A LANE STARTED IS STOPPED AS A TREE — and the port is free afterwards, which is the only
 * reading that counts.
 *
 * THE FAILURE THIS MEASURES, MEASURED 2026-11-08 on this machine: `wrangler dev` is a `node` supervisor,
 * an `esbuild` and the `workerd` that binds, and killing the `workerd` freed nothing for more than a
 * moment — its parent started another one on the same port, twice, while the rig's own teardown reported
 * success. 8787 stayed bound, and a port that answers from a stale `--persist-to` is what turns the NEXT
 * suite red for a reason that has nothing to do with it.
 *
 * `tests/fixtures/respawn_dev.ts` is that behaviour with no `wrangler` and no cost. Each test below ARMS
 * THE TRAP FIRST — kills the port-holder alone and watches the port answer again — because a test whose
 * claim is that something is gone passes against every implementation that never had to find it
 * (`a-test-that-asserts-an-absence-must-arm-the-thing`).
 */
import { fromFileUrl } from "@std/path";
import { childEnv } from "./spawned.ts";
import { portFree, stopDevServer } from "../loom/devserver.ts";

const root = fromFileUrl(import.meta.resolve("../"));

/** A port nothing is listening on, so the fixture's listener is this run's and no other's. */
async function freePort(): Promise<number> {
  for (let attempt = 0; attempt < 40; attempt++) {
    const port = 8900 + Math.floor(Math.random() * 400);
    if (await portFree(port)) return port;
  }
  throw new Error("no free port on this machine in 8900-9300");
}

/**
 * Cleanup for a RED run only, and precise even when there is no tree left to walk: whoever is LISTENING on
 * the port this test just made. It is not the claim above it — a green run has already taken the tree and
 * this finds nothing.
 */
async function killListenerOn(port: number): Promise<void> {
  try {
    const out = await new Deno.Command("lsof", {
      args: ["-nP", "-t", "-iTCP:" + port, "-sTCP:LISTEN"],
      stdin: "null",
      stdout: "piped",
      stderr: "null",
    }).output();
    for (const line of new TextDecoder().decode(out.stdout).split("\n")) {
      const pid = Number(line.trim());
      if (pid > 0) {
        try {
          Deno.kill(pid, "SIGKILL");
        } catch { /* already gone */ }
      }
    }
  } catch { /* no lsof: nothing to do */ }
}

/**
 * THE PROCESS THAT HOLDS THE PORT *AND* IS A DESCENDANT OF THE SUPERVISOR — the precondition every
 * teardown claim here rests on, waited for rather than assumed.
 *
 * A FORK CAN BE IN FLIGHT, and that is not a hypothetical: after the port-holder is killed this rig
 * respawns 50 ms later, and a test that read "the port answers" as "a child exists" could arm itself on
 * the DYING socket and then call the teardown while no child had been forked yet — measured, and it made
 * this test fail for the wrong reason. So the wait is on both facts at once, from `ps`, and the answer is
 * the pid that is actually a child of the supervisor.
 */
async function childOf(parentPid: number, port: number): Promise<number> {
  const deadline = Date.now() + 30 * 1000;
  while (Date.now() < deadline) {
    const out = await new Deno.Command("ps", {
      args: ["-Ao", "pid=,ppid=,command="],
      stdin: "null",
      stdout: "piped",
      stderr: "null",
    }).output();
    const kids: number[] = [];
    for (const line of new TextDecoder().decode(out.stdout).split("\n")) {
      const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
      if (m && Number(m[2]) === parentPid) kids.push(Number(m[1]));
    }
    if (kids.length > 0 && !(await portFree(port))) return kids[kids.length - 1];
    await new Promise((r) => setTimeout(r, 50));
  }
  return 0;
}

/** The port answers again: a listener is on it. */
async function answersWithin(port: number, seconds: number): Promise<boolean> {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    if (!(await portFree(port))) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
}

/** The fixture, with its pid and a live list of the children it has said it spawned. */
function startRig(port: number, tag = "") {
  const parent = new Deno.Command(Deno.execPath(), {
    args: [
      "run",
      "-A",
      "--config",
      root + "deno.json",
      root + "tests/fixtures/respawn_dev.ts",
      String(port),
      tag,
    ],
    stdin: "null",
    stdout: "piped",
    stderr: "null",
    env: childEnv({}),
  }).spawn();
  const children: number[] = [];
  const decoder = new TextDecoder();
  void (async () => {
    let said = "";
    for await (const chunk of parent.stdout) {
      said += decoder.decode(chunk);
      for (const line of said.split("\n")) {
        const m = /^CHILD (\d+)$/.exec(line.trim());
        if (m && !children.includes(Number(m[1]))) children.push(Number(m[1]));
      }
    }
  })().catch(() => {});
  return { parent, children };
}

Deno.test("a dev server is stopped as a TREE: the port it held is free afterwards", async () => {
  const port = await freePort();
  const rig = startRig(port);
  const marker = "respawn_dev.ts " + port;
  try {
    if (!await answersWithin(port, 30)) {
      throw new Error("the fixture never bound port " + port + ": nothing would be under test");
    }
    const holder = await childOf(rig.parent.pid, port);
    if (!(holder > 0)) {
      throw new Error("no child of the supervisor holds port " + port + ": nothing is under test");
    }

    // ── THE TRAP, ARMED: kill the PORT-HOLDER the way a one-pid teardown does, and watch the port come
    // back — held by a NEW child of the supervisor, which is what makes the tree below non-trivial.
    Deno.kill(holder, "SIGKILL");
    const respawned = await childOf(rig.parent.pid, port);
    if (!(respawned > 0) || respawned === holder) {
      throw new Error(
        "killing the port-holder FREED the port, so this fixture is not the respawning shape the " +
          "card measured and the stop below would prove nothing",
      );
    }

    // ── THE TREE WALK, and it is what has to do the work: the rig's marker is in the SUPERVISOR's argv
    // only, because the port-holder is a bare `deno eval` — the same shape as a `workerd` whose argv
    // says nothing about the rig that started it.
    const stopped = await stopDevServer({ pid: rig.parent.pid, port });
    if (stopped.portFree !== true) {
      throw new Error(
        "the port still answers after stopDevServer: killed " + JSON.stringify(stopped.killed) +
          " in " + stopped.rounds + " round(s)",
      );
    }
    if (stopped.killed.length < 2) {
      throw new Error(
        "only " + stopped.killed.length + " process(es) were stopped — a tree is at least the " +
          "supervisor and the child that holds the port: " + JSON.stringify(stopped.killed),
      );
    }
    if (!await portFree(port)) {
      throw new Error("port " + port + " answers again: something respawned");
    }
  } finally {
    // Cleanup for a RED run only: a green one has already taken the tree, and this finds nothing.
    await stopDevServer({ pid: rig.parent.pid, port, marker, withinMs: 5000 }).catch(() => {});
    await killListenerOn(port);
  }
});

Deno.test("a member that was REPARENTED is found by its marker, not by a walk it is no longer part of", async () => {
  // THE CASE THE WALK CANNOT SEE, and the reason `stopDevServer` takes a marker at all: kill the
  // supervisor first and its child is reparented to init, still holding the port — there is no tree left
  // to walk. The rigs pass their own `--persist-to` directory, which is under a per-run temp dir.
  const port = await freePort();
  const tag = "loom-devserver-stop-" + Math.random().toString(36).slice(2, 12);
  const rig = startRig(port, tag);
  const marker = tag;
  try {
    if (!await answersWithin(port, 30)) throw new Error("the fixture never bound port " + port);
    if (!(rig.children[0] > 0)) {
      throw new Error("the fixture never said which child holds the port");
    }

    // The supervisor goes, alone: the child is now an orphan at `ppid 1` and nothing descends from us.
    Deno.kill(rig.parent.pid, "SIGKILL");
    await new Promise((r) => setTimeout(r, 400));
    if (await portFree(port)) throw new Error("the orphaned child let go of the port on its own");

    // WITHOUT THE MARKER NOTHING IS LEFT TO FIND — which is what makes the marker the load-bearing half.
    const blind = await stopDevServer({ pid: rig.parent.pid, port, withinMs: 4000 });
    if (blind.portFree === true) {
      throw new Error(
        "a stop with no tree and no marker reported the port free while it still answers",
      );
    }
    // WITH IT, THE ORPHAN IS TAKEN AND THE PORT GOES FREE.
    const found = await stopDevServer({ pid: rig.parent.pid, port, marker });
    if (found.portFree !== true) {
      throw new Error(
        "a reparented member still holds port " + port + ": killed " + JSON.stringify(found.killed),
      );
    }
    if (!found.killed.some((pid) => rig.children.includes(pid))) {
      throw new Error(
        "the marker did not reach the reparented child " + JSON.stringify(rig.children) +
          ": killed " +
          JSON.stringify(found.killed),
      );
    }
  } finally {
    await stopDevServer({ pid: rig.parent.pid, port, marker, withinMs: 5000 }).catch(() => {});
    await killListenerOn(port);
  }
});
