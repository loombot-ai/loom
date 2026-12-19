// THE REGISTRY IS PER AGENT — the three defects of `tracking:mcp-registry-is-global`,
// plus the two properties whose OPPOSITE is just as plausible to implement.
//
// Every test here failed before the per-agent registry landed, and the survey (§4.1, §4.5b, §4.5c) is why
// this file exists at all: NOTHING in the suite asserted the broadcast catalogue, a server outliving its
// owner, or the unchecked unmount, so all three could be `fixed` with the suite green the whole way.
//
// What is real here: a real `Session`, real `AgentWorker` children with their own tokens and repls, and a
// real stdio MCP server per mount (`fixtures/who_mcp_server.ts`, whose identity is an argument — two
// servers called `tally` are indistinguishable otherwise). The children mount through the REPL VERB, which
// is the only path production has, and the assertions are split on purpose: what the AGENT saw (its own
// `tools` object) and what the HARNESS holds (the connection, the pid, the folder).
//
// Sequencing: the root parks on `{final: idle}` and every step after it belongs to a CHILD, taken in the
// order the children ask. So a test spawns one child, waits for its last word, and only then spawns the
// next — one shared `ScriptedProvider` cannot be raced.
import { assert, assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { pidAlive } from "./spawned.ts";
import { until } from "./poll.ts";
import { metas } from "./rollout_fixtures.ts";
import { fromFileUrl, join } from "@std/path";
import { Session } from "../loom/session.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import type { AgentWorker } from "../loom/worker/agent.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const WHO = fromFileUrl(new URL("./fixtures/who_mcp_server.ts", import.meta.url));

// deno-lint-ignore no-explicit-any
type Step = Record<string, any>;
/** One scripted turn that runs repl code — the agent's own verb surface, reached the only way it is. */
const js = (code: string): Step => ({ tool: "repl_run", args: { code } });

/**
 * Repl code that mounts the WHO server under `name` and reports what this agent can SEE.
 *
 * `ledger` and the key list are the no-broadcast half: the root mounts `ledger` before either child
 * exists, and a child that can name it has been handed a server whose pushes it will never receive.
 */
function mountCode(name: string, letter: string, pidFile?: string): string {
  const argv = [WHO, letter].concat(pidFile ? [pidFile] : [])
    .map((s) => JSON.stringify(s)).join(", ");
  return 'const specs = await startWorker.mcp("' + name + '", "deno", ["run", "-A", ' + argv +
    "]);\n" +
    "return { mine: (await workers." + name + ".who({})).text, n: specs.length, " +
    'ledger: typeof workers.ledger, names: Object.keys(workers).sort().join(",") };';
}

/**
 * Poll to a deadline. BOUNDED, always: a child that never says its line looks exactly like a slow one,
 * and an unbounded wait here would hang the suite rather than fail a test.
 */
// `until` is shared — tests/poll.ts. Five files carried a copy of this loop; the differences between
// them were the timeout, the interval, and whether `detail()` could be async.

/** Is this pid still a process? Signal 0 — the kernel's answer about one pid, not a `ps` table's. */
function alive(pid: number): Promise<boolean> {
  return Promise.resolve(pidAlive(pid)); // a promise, so the call sites keep their shape
}

interface Rig {
  session: Session;
  root: AgentWorker;
  /** The workdir, which is also where a fixture server writes its pid file. */
  dir: string;
  spawn(name: string, task: string, opts?: Record<string, unknown>): Promise<AgentWorker>;
  /** Wait for a turn to END with this text — an ASSISTANT message, never the prompt. */
  said(text: string, who?: AgentWorker): Promise<void>;
  /** What an agent's own code told it: tool results and promoted `[loom] repl:` values. */
  saw(who?: AgentWorker): string;
  tail(who?: AgentWorker): string;
}

async function withRig(steps: Step[], fn: (r: Rig) => Promise<void>): Promise<void> {
  const dir = await scratchDir("loom-mcp-owner-");
  await Deno.writeTextFile(join(dir, "script.json"), JSON.stringify(steps));
  const session = await Session.open({
    maxContext: DEFAULT_MAX_CONTEXT,
    workdir: dir,
    task: "probe",
    provider: "scripted:" + join(dir, "script.json"),
    // INTERACTIVE, so the root parks instead of ending the run while its children still hold servers.
    mode: "interactive",
    rolloutTtlSec: 120,
  });
  const root = session.start();
  const saw = (who: AgentWorker = root) =>
    who.transcript.filter((m) =>
      m.role === "tool" ||
      (m.role === "user" && Array.isArray(m.content) &&
        (m.content[0] as { text?: string })?.text?.startsWith("[loom] repl:"))
    )
      .flatMap((m) => [
        ...(Array.isArray(m.content) ? m.content : [{ type: "text", text: String(m.content) }]),
        // An exec's metadata is a field beside the value (`loom/providers/tool_meta.ts`).
        ...(m.meta ? [{ type: "text", text: JSON.stringify(m.meta) }] : []),
      ])
      .filter((b) => (b as { type: string }).type === "text")
      .map((b) => (b as { text: string }).text).join("\n");
  const r: Rig = {
    session,
    root,
    dir,
    saw,
    tail: (who = root) =>
      who.transcript.slice(-4).map((m) => JSON.stringify(m).slice(0, 700)).join("\n"),
    spawn: (name, task, opts) =>
      session.rollout.spawn(
        { kind: "agent", name, dir: ".", task, ...(opts ? { opts } : {}) },
        root,
      ) as Promise<AgentWorker>,
    said: (text, who = root) =>
      until(
        JSON.stringify(text),
        // ASSISTANT messages only: the system prompt names half these words, so searching the whole
        // transcript would pass before the turn it is waiting for had happened.
        () =>
          who.transcript.some((m) =>
            m.role === "assistant" && JSON.stringify(m.content ?? "").includes(text)
          ),
        () => (who === root ? "" : "root: " + r.tail()) + "\n" + r.tail(who),
      ),
  };
  try {
    await fn(r);
  } finally {
    await session.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}
/**
 * DEFECT 1 — identical briefs collide, and the error never mentions a sibling.
 *
 * `#mountServer` began `if (this.#clients.has(name)) throw` against a RUN-global map, so the second of
 * three children briefed the same way was refused a name it could not see was taken. It has not bitten
 * only because the one run with three concurrent sub-agents mounted nothing.
 *
 * AND the deeper half in the same test (§4.1): the ROOT's `ledger` must be invisible to both children.
 * A broadcast catalogue tells a child it may call a server whose pushes it will never receive.
 */
Deno.test("mcp: two children each mount `tally`, and neither sees the other's — nor the root's", async () => {
  await withRig([
    { final: "idle" }, // the root's first park
    js(mountCode("tally", "A")),
    { final: "A: mounted" },
    // The ROOT's slot: a child's handoff WAKES its parent, so the root takes a turn between the two
    // children whether or not the test wants one, and a step it consumes is a step the next child does
    // not get. Measured while writing this file: the root ate the second child's mount and that child
    // was handed a bare `{final}` instead, which looks exactly like a mount that returned nothing.
    { final: "root: A is up" },
    js(mountCode("tally", "B")),
    { final: "B: mounted" },
    { final: "root: B is up" },
  ], async (r) => {
    await r.said("idle");
    // The root's own server, mounted before either child exists, so a child that can see it saw it
    // through the broadcast rather than through anything it did.
    const ledger = await r.session.rollout.bridge.mcp!.mount(
      "ledger",
      { command: "deno", args: ["run", "-A", WHO, "ROOT"] },
      r.root,
    );
    assertEquals(ledger.map((t) => t.name), ["who"], "the root's own mount must work");

    const a = await r.spawn("kida", "mount the tally channel and report what you can see");
    await r.said("A: mounted", a);
    // The root's turn FIRST, so the second child cannot race it for the next step.
    await r.said("root: A is up");
    const b = await r.spawn("kidb", "mount the tally channel and report what you can see");
    await r.said("B: mounted", b);

    // 1. BOTH mounted, and each got its OWN server under the one name.
    assertStringIncludes(
      r.saw(a),
      '"mine":"A"',
      "the first child must hold its own tally: " + r.tail(a),
    );
    assertStringIncludes(
      r.saw(b),
      '"mine":"B"',
      "and so must the second, under the SAME name: " + r.tail(b),
    );
    // 2. Neither was handed anything it did not mount.
    for (const [who, kid] of [["A", a], ["B", b]] as const) {
      assertStringIncludes(
        r.saw(kid),
        '"ledger":"undefined"',
        who + " must not be able to name the root's server: " + r.tail(kid),
      );
      assertStringIncludes(
        r.saw(kid),
        '"names":"tally"',
        who + "'s tools must hold its own server and nothing else: " + r.tail(kid),
      );
    }
    // 3. Two live servers of one name, in the two folders the run layout already gives them.
    for (const kid of [a, b]) {
      const folder = join(kid.logDir, "mcp", "tally");
      assert((await Deno.stat(folder)).isDirectory, "each owner logs its own: " + folder);
    }
    assert(r.session.mountedServers.includes("tally"));
    assert(r.session.mountedServers.includes("ledger"));
  });
});

/**
 * DEFECT 3 (§4.5b) — A SERVER DIES WITH ITS OWNER.
 *
 * `Session.close()` closed every client at the end of the RUN and `Worker.stop()` said nothing about
 * servers, so a child that mounted one and finished left it running, in the registry, callable, until the
 * run ended — its owner gone and its notifications with nowhere to go. The record could even be PURGED
 * while the pid lived on, which is the invisible half.
 *
 * The pid is the assertion that cannot be faked by bookkeeping. The FOLDER surviving is the property a
 * fix could break in passing (`rollout_surface_test.ts:1822` is the same claim for a purged child).
 */
Deno.test("mcp: a server DIES with the agent that mounted it, and its folder survives", async () => {
  await withRig([
    { final: "idle" },
    js(mountCode("tally", "K", "tally.pid")),
    { final: "KID: mounted" },
    { final: "root: the child has it" }, // the root's slot — see the first test
  ], async (r) => {
    await r.said("idle");
    const kid = await r.spawn("appkid", "mount the tally channel and hold it");
    await r.said("KID: mounted", kid);
    await r.said("root: the child has it");

    const pid = Number(await Deno.readTextFile(join(r.dir, "tally.pid")));
    assert(pid > 0, "the fixture must have written its pid");
    assert(await alive(pid), "the server must be up before the owner goes");
    assert(r.session.mountedServers.includes("tally"));
    const folder = join(kid.logDir, "mcp", "tally");
    assert((await Deno.stat(folder)).isDirectory);

    // The ordinary ending for a child a parent has read: killed and forgotten.
    assertEquals(await r.session.rollout.purge(kid), 1);
    await kid.releasing;
    assertEquals(
      r.session.mountedServers.includes("tally"),
      false,
      "a server whose owner is gone must be closed, not left in the registry",
    );
    await until(
      "the server process to be reaped",
      async () => !(await alive(pid)),
      () => "pid " + pid + " is still alive",
    );
    assert(
      (await Deno.stat(folder)).isDirectory,
      "...and its FOLDER must survive: that is where you read why it complained: " + folder,
    );
  });
});

/**
 * DEFECT 2 (§4.5c) — a child could unmount its parent's (or its sibling's) server.
 *
 * Scoped by CONSTRUCTION now: `#unmountServer` looks only in the caller's own registry, so a foreign
 * name is simply not there. What this test is really about is the MESSAGE — `no such server` is a lie
 * when another agent has it, and an agent told that lie concludes the name is free.
 */
Deno.test("mcp: unmounting another agent's server is refused, and the message does not claim the name is unknown", async () => {
  await withRig([
    { final: "idle" },
    js(mountCode("tally", "A", "tally.pid")),
    { final: "A: mounted" },
    { final: "root: A is up" }, // the root's slot — see the first test
    js(
      "let out;\n" +
        'try { out = "RETURNED: " + await stopWorker("tally"); }\n' +
        'catch (e) { out = "REFUSED: " + e.message; }\n' +
        "return { out, tally: typeof workers.tally };",
    ),
    { final: "B: tried" },
    { final: "root: B tried" },
  ], async (r) => {
    await r.said("idle");
    const a = await r.spawn("kida", "mount the tally channel and hold it");
    await r.said("A: mounted", a);
    const pid = Number(await Deno.readTextFile(join(r.dir, "tally.pid")));
    await r.said("root: A is up");
    const b = await r.spawn("kidb", "try to drop the tally server your sibling mounted");
    await r.said("B: tried", b);

    const saw = r.saw(b);
    assertStringIncludes(saw, "REFUSED:", "the drop must not succeed: " + r.tail(b));
    assertStringIncludes(saw, "tally", "and the refusal must name the server asked for");
    assertStringIncludes(saw, "not yours", "...and say whose it is not");
    assertEquals(
      /no such server|not connected|never mounted/.test(saw),
      false,
      "the message must not imply nothing anywhere has the name: " + saw,
    );
    assertStringIncludes(saw, '"tally":"undefined"', "B never had the namespace either");
    // ...and A still has its server, which is the damage the old code did silently.
    assert(
      r.session.mountedServers.includes("tally"),
      "the owner's server must still be mounted",
    );
    assert(await alive(pid), "and still running");
  });
});

/**
 * THE PROPERTY WHOSE OPPOSITE IS JUST AS PLAUSIBLE — a server SURVIVES `repl_stop`.
 *
 * The owner is the AGENT, not the repl: mounting happens FROM a repl, but a repl is where an agent runs
 * code, not the thing holding the connection. So stopping one leaves the server up and its tools
 * reappear in the next repl from the catalogue. Tying the connection to the repl is the easy thing to
 * implement by accident while making a server die with its owner, and nothing else would notice.
 *
 * This test PASSED before the per-agent registry as well — deliberately. It is a pin, not a defect.
 */
Deno.test("mcp: a server SURVIVES repl_stop — the owner is the agent, not the repl", async () => {
  await withRig([
    { final: "idle" },
    js(mountCode("tally", "T", "tally.pid")),
    { tool: "repl_stop", args: {} },
    js(
      "return { after: (await workers.tally.who({})).text, " +
        'names: Object.keys(workers).sort().join(",") };',
    ),
    { final: "KID: survived" },
    { final: "root: noted" }, // the root's slot — see the first test
  ], async (r) => {
    await r.said("idle");
    const kid = await r.spawn(
      "appkid",
      "mount the tally channel, then stop your repl and carry on",
    );
    await r.said("KID: survived", kid);
    const pid = Number(await Deno.readTextFile(join(r.dir, "tally.pid")));
    assertStringIncludes(
      r.saw(kid),
      '"after":"T"',
      "a FRESH repl must be able to call the server the last one mounted: " + r.tail(kid),
    );
    assertStringIncludes(r.saw(kid), '"names":"tally"', "from the catalogue, without a re-mount");
    assert(await alive(pid), "the SAME process, never restarted");
    assert(r.session.mountedServers.includes("tally"));
  });
});

/**
 * CHANGE 3 — an MCP server is a process, and nothing counted it.
 *
 * Global name-uniqueness was the only thing bounding duplication: one `slack` per run, by accident. Per
 * agent that bound is gone, so three children with `procBudget: 2` could have held twelve servers
 * between them with nothing refusing.
 *
 * `procBudget: 2` is the INSTRUMENT here, not the default: one repl plus one server IS two processes, so
 * the second mount is the first thing over the line. Both halves are asserted — the refusal, and
 * `procs_free` in the exec meta, which is the number a mutant that refuses without charging gets wrong.
 */
Deno.test("mcp: mounting spends the mounting agent's process budget", async () => {
  await withRig([
    { final: "idle" },
    // THE BASELINE FOR THE CHARGE, taken before anything is mounted: an exec that starts this agent's
    // own repl and nothing else, so the budget claim below is a DELTA rather than an absolute.
    js('return "baseline";'),
    js(
      'const first = await startWorker.mcp("first", "deno", ["run", "-A", ' +
        JSON.stringify(WHO) + ', "1"]);\n' +
        "const mine = (await workers.first.who({})).text;\n" +
        'let second = "MOUNTED";\n' +
        'try { await startWorker.mcp("second", "deno", ["run", "-A", ' + JSON.stringify(WHO) +
        ', "2"]); }\n' +
        'catch (e) { second = "REFUSED: " + e.message; }\n' +
        // Back to one free slot, then TWO mounts at once: the reservation has to be taken
        // before the connect, or both see the same slot free and both take it.
        'await stopWorker("first");\n' +
        'const both = await Promise.all(["x", "y"].map((n) =>\n' +
        '  startWorker.mcp(n, "deno", ["run", "-A", ' + JSON.stringify(WHO) +
        ', n]).then(() => "ok", (e) => "no: " + e.message)));\n' +
        'return { n: first.length, second, mine, both: both.join(" | ") };',
    ),
    { final: "KID: at cap" },
    { final: "root: noted" }, // the root's slot — see the first test
  ], async (r) => {
    await r.said("idle");
    const kid = await r.spawn("capkid", "mount what you need", { procBudget: 2 });
    await r.said("KID: at cap", kid);
    // THE EXEC'S VALUE CAN ARRIVE AFTER THE TURN THAT STARTED IT, and that is the documented contract:
    // `repl_run` promotes an exec that outruns its wait window (5s by default), and a promoted exec's
    // value is delivered as a `[loom] repl:` message of its own (`js_repl.ts` `deliver`; `agent.ts`'s
    // promotion branch). MEASURED 2026-10-15 with this rig's window forced to 800ms: the failure was
    // exactly here — "the first mount must work" against a transcript that held only the promoted tool
    // result, while the meta beside it already said `procs_free: 0`. Mounting two real MCP servers is
    // the kind of exec that outruns 5s on a loaded box, so the read is EARLY rather than the property
    // being broken. Wait for the delivery — bounded, and `tests/poll.ts` is the suite's one waiting
    // primitive — instead of reading a transcript at a moment nothing promises.
    await until(
      "the child's mount exec to deliver its value",
      () => r.saw(kid).includes('"both":'),
      () => r.tail(kid),
    );
    const saw = r.saw(kid);
    assertStringIncludes(saw, '"mine":"1"', "the first mount must work: " + r.tail(kid));
    assertStringIncludes(
      saw,
      '"second":"REFUSED: process budget exhausted',
      "the second is one process past the cap: " + r.tail(kid),
    );
    assertStringIncludes(
      saw,
      "repl_stop",
      "and the refusal must name something the agent can actually free",
    );
    // THE CHARGE ITSELF — as a DELTA, not an absolute. `procs_free` is this agent's OWN number
    // (`worker.ts` `procSpent`: its live repls + its servers + its live children's reservations), so
    // what a mount has to be shown to do is move it DOWN BY ONE — not to reach the exact `0`, which
    // also asserts what the fixture started the child with. The baseline is the child's own first exec
    // (`{ final: "idle" }` then `return "baseline"` above): this agent's repl, and nothing else.
    const seq = metas(kid.transcript);
    const before = seq[0]?.procs_free;
    assertEquals(
      typeof before,
      "number",
      "the baseline exec must report this agent's budget: " + JSON.stringify(seq),
    );
    // ...and the number AFTER the mount is read LIVE, from the same agent, rather than from the mount
    // exec's own meta: a PROMOTED tool result carries a MID-EXEC snapshot (`agent.ts` builds the meta
    // when the wait window closes, and with `replMaxWaitMs: 2` the mount had not yet taken its slot when
    // that snapshot was taken - measured 2026-10-15). The value above has arrived, so the exec is over,
    // and what is left on the agent is exactly what the mount spent.
    assertEquals(
      kid.procFree,
      before - 1,
      "mounting spends exactly ONE slot of this agent's budget: baseline " + before + " -> " +
        kid.procFree + ", and the metas in order are " + JSON.stringify(seq),
    );
    assertEquals(
      r.session.mountedServers.includes("second"),
      false,
      "a refused mount must leave nothing connected",
    );
    // The reservation, which is the half a sequential test cannot see.
    assertStringIncludes(saw, '"both":', "the two concurrent mounts must both have answered");
    assertStringIncludes(saw, "ok", "one of them gets the slot");
    assertStringIncludes(
      saw,
      "no: process budget exhausted",
      "and the other is refused rather than taking the same one: " + r.tail(kid),
    );
    assertEquals(
      r.session.mountedServers.filter((n) => n === "x" || n === "y").length,
      1,
      "exactly one of two simultaneous mounts may end up connected",
    );
  });
});

Deno.test("mcp: two concurrent mounts of ONE name — one is refused, and no server outlives the close", async () => {
  // The "already connected" check read #clients, which is only written AFTER the connect resolves, so two
  // mounts issued together (a Promise.all, the shape the prompt teaches) both passed it; the second set()
  // replaced the first connection, which nothing could then close — its process outlived the run.
  const pids: number[] = [];
  await withRig([{ final: "idle" }], async (r) => {
    await r.said("idle");
    const files = ["one.pid", "two.pid"].map((f) => join(r.dir, f));
    const tries = await Promise.allSettled(
      files.map((f) =>
        r.session.rollout.bridge.mcp!.mount(
          "dup",
          { command: "deno", args: ["run", "-A", WHO, "X", f] },
          r.root,
        )
      ),
    );
    assertEquals(
      tries.map((t) => t.status).sort(),
      ["fulfilled", "rejected"],
      JSON.stringify(tries),
    );
    await new Promise((res) => setTimeout(res, 300));
    for (const f of files) {
      try {
        pids.push(Number(await Deno.readTextFile(f)));
      } catch { /* never started: refused before the spawn */ }
    }
  });
  for (const pid of pids) {
    assertEquals(await alive(pid), false, "pid " + pid + " outlived the close");
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
/**
 * A server still CONNECTING when its owner stops. `closeAll` reads `#clients` only, and a mount is not in
 * it until its handshake ends, so the late server used to be filed under an agent that no longer existed:
 * alive, unstoppable, holding a slot nobody had.
 */
Deno.test("mcp: a server still CONNECTING when its owner stops is closed, not filed under a dead owner", async () => {
  await withRig([{ final: "idle" }, { final: "KID: idle" }], async (r) => {
    await r.said("idle");
    const kid = await r.spawn("kid", "hold on");
    await r.said("KID: idle", kid);
    const pidFile = join(r.dir, "slow.pid");
    const mounting = r.session.rollout.bridge.mcp!.mount("slow", {
      command: "sh",
      args: ["-c", `sleep 1; exec deno run -A ${WHO} S ${pidFile}`],
    }, kid);
    await kid.stop(); // closeAll runs while "slow" is still in its handshake
    const err = await assertRejects(() => mounting, Error);
    assertStringIncludes(err.message, "stopped while it was connecting");
    const pid = Number(await Deno.readTextFile(pidFile));
    await until(
      "the late server to be reaped",
      async () => !(await alive(pid)),
      () => `pid ${pid} lives`,
    );
    assertEquals(r.session.mountedServers.includes("slow"), false, "and nothing holds its tools");
  });
});

removeScratchAtEnd();
