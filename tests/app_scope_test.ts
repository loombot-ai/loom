// WORKERS ARE AGENT-LEVEL — `tracking:agent-level-apps`, the three pathologies of a repl-local HANDLE.
//
// Everything about a shell worker and a sub-agent was already the AGENT's: the process outlives the repl
// that mounted it, the name is unique across the agent, the slot comes from the agent's budget, and the
// output and the exit notice reach the agent. Only the HANDLE was repl-local, and that one gap made a
// LIVE app of mine unlistable, uncallable and unstoppable from any other repl of mine — including after
// the mounting repl was stopped, when nothing inside loom could reach it at all.
//
// Modelled on `tests/mcp_owner_test.ts`, which pinned the same decision for MCP: one test per property,
// a real `Session`, real repls, real processes, and every claim asserted at BOTH ends — what the agent
// saw in its own code, and what the harness holds (the record, the pid).
//
// Sequencing: the root is scripted, so a step is consumed per turn. Where the harness has to LOOK while
// the run is mid-flight, the script parks on `{final}` and `session.send()` wakes it — the same shape
// `app_e2e_test.ts` uses. A shell worker that PRINTS wakes a parked root on its own, so every fixture
// command here is silent (`sleep`) unless the test is about what it said.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { until } from "./poll.ts";
import { join } from "@std/path";
import { Session } from "../loom/session.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import type { AgentWorker } from "../loom/worker/agent.ts";
import type { Worker } from "../loom/worker/worker.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

// deno-lint-ignore no-explicit-any
type Step = Record<string, any>;

/** NL inside repl code without a template literal, which this file has none of on purpose. */
const NL = String.fromCharCode(10);

/**
 * One scripted turn that runs repl code, in a NAMED repl.
 *
 * `create` is the first use of a name and only the first: asking to create a live one is refused
 * (`agent.ts`, "a NAMED repl is usable without create exactly while repl_list lists it"), and that rule
 * is what makes "another repl of the same agent" expressible here at all.
 */
const js = (code: string, name?: string, create = false): Step => ({
  tool: "repl_run",
  args: { code, ...(name ? { name } : {}), ...(create ? { create: true } : {}) },
});

/** Poll to a deadline. BOUNDED always: a thing that never happens must fail, not hang the suite. */
// `until` is shared — tests/poll.ts. Five files carried a copy of this loop; the differences between
// them were the timeout, the interval, and whether `detail()` could be async.

/** Is this pid still a process? The one assertion no bookkeeping can fake. */
async function alive(pid: number): Promise<boolean> {
  const out = await new Deno.Command("ps", {
    args: ["-p", String(pid)],
    stdout: "piped",
    stderr: "null",
  }).output();
  return out.success && new TextDecoder().decode(out.stdout).includes(String(pid));
}

interface Rig {
  session: Session;
  root: AgentWorker;
  dir: string;
  /** The live worker of that NAME, anywhere in the run — how the harness half of a claim is checked. */
  named(name: string): Worker | undefined;
  spawn(name: string, task: string): Promise<AgentWorker>;
  /** Wait for a turn to END with this text — an ASSISTANT message, never the prompt. */
  said(text: string, who?: AgentWorker): Promise<void>;
  /** What an agent's own code told it: tool results and promoted `[loom] repl:` values. */
  saw(who?: AgentWorker): string;
  /** What ARRIVED at an agent: every input message, which is where a worker's output lands. */
  heard(who?: AgentWorker): string;
  tail(who?: AgentWorker): string;
}

async function withRig(steps: Step[], fn: (r: Rig) => Promise<void>): Promise<void> {
  const dir = await scratchDir("loom-app-scope-");
  await Deno.writeTextFile(join(dir, "script.json"), JSON.stringify(steps));
  const session = await Session.open({
    maxContext: DEFAULT_MAX_CONTEXT,
    workdir: dir,
    task: "probe",
    provider: "scripted:" + join(dir, "script.json"),
    // INTERACTIVE, so the root PARKS on a `{final}` instead of ending the run while its workers are up.
    mode: "interactive",
    rolloutTtlSec: 120,
  });
  const root = session.start();
  const texts = (who: AgentWorker, role: string, prefix?: string) =>
    who.transcript.filter((m) =>
      m.role === role &&
      (!prefix || (Array.isArray(m.content) &&
        (m.content[0] as { text?: string })?.text?.startsWith(prefix)))
    )
      .flatMap((m) =>
        Array.isArray(m.content) ? m.content : [{ type: "text", text: String(m.content) }]
      )
      .filter((b) => (b as { type: string }).type === "text")
      .map((b) => (b as { text: string }).text).join(NL);
  const r: Rig = {
    session,
    root,
    dir,
    named: (name) =>
      [...session.rollout.workers.values()].find((w) => !w.terminal && w.name === name),
    saw: (who = root) => texts(who, "tool") + NL + texts(who, "user", "[loom] repl:"),
    heard: (who = root) => texts(who, "user"),
    tail: (who = root) =>
      who.transcript.slice(-4).map((m) => JSON.stringify(m).slice(0, 700)).join(NL),
    spawn: (name, task) =>
      session.rollout.spawn(
        { kind: "agent", name, dir: ".", task },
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
        () => (who === root ? "" : "root: " + r.tail()) + NL + r.tail(who),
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
 * PROPERTY 1 — one agent, two repls, one app: LISTED, CALLABLE, DRIVEABLE and UNMOUNTABLE from the repl
 * that did not mount it, including a repl created AFTER the mount.
 *
 * Measured before the fix, in a live agent: a brand-new repl saw `workers: (none started)`,
 * `workers.tick2.status()` threw `TypeError: Cannot read properties of undefined (reading "status")`, and
 * `stopWorker("tick2")` answered **false** while `pgrep` showed the process still running.
 *
 * Five claims in one test, because they are one mechanism (the pushed `AppInfo`) and each fails
 * differently: the INVENTORY, the HANDLE, the stdin PIPE — `cat` echoing proves the bytes reached the
 * real fd, not a stub — the LOG FOLDER, which a repl that did not mount the app could not name before,
 * and the UNMOUNT. The last two lines are the other direction: the repl that DID mount it must not be
 * left holding a handle to a record that has gone.
 */
/**
 * A stop SAYS what it took away. Xiaohu, 2026-09-23: "let's make sure loadTools/startWorker/stopWorker
 * informs loom the schema of the tools and workers loaded".
 *
 * `loadTools` and `startWorker.mcp` already answer with every signature they added, and a shell or agent
 * start names its two methods and where its output goes. `stopWorker` answered a bare `true`, which says
 * nothing about WHICH surface just went — so an agent that stopped the wrong name could not tell from the
 * value. The report is the mirror of the start: what came off, and the two things that outlive a stop (the
 * log folder, where what it did can still be read, and the name, which is free again).
 *
 * `false` is KEPT for "nothing was started under that name", so `if (await stopWorker(x))` still reads
 * correctly — a non-empty string is truthy — and a retry can still tell the two cases apart.
 */
Deno.test("stopWorker: the value says what came off, and false still means nothing was there", async () => {
  await withRig([
    js("return await startWorker.shell('sayer', 'cat')", "one", true),
    js(
      [
        "const out = {};",
        "out.stopped = await stopWorker('sayer');",
        "out.gone = typeof workers.sayer;",
        "out.nothing = await stopWorker('never-started');",
        "return out;",
      ].join(NL),
      "one",
    ),
    { final: "done" },
  ], async (r) => {
    await r.said("done");
    const saw = r.saw();
    assertStringIncludes(
      saw,
      "workers.sayer (shell) removed",
      "it names the worker and its kind: " + saw,
    );
    assertStringIncludes(
      saw,
      "(shell) removed",
      "and its KIND, so stopping the wrong thing is visible in the value",
    );
    assertStringIncludes(
      saw,
      "log folder",
      "the folder survives the stop, and the report says where",
    );
    assertStringIncludes(saw, "the name is free", "and that the name can be reused");
    assertStringIncludes(saw, JSON.stringify("undefined"), "the surface really went");
    assertStringIncludes(
      saw,
      '"nothing":false',
      "a name nothing holds still answers false: " + saw,
    );
  });
});
Deno.test("workers: a shell worker started in one repl is listed, callable and stoppable from another", async () => {
  await withRig([
    js("return await startWorker.shell('echoer', 'cat')", "one", true),
    js(
      [
        "const out = { listed: help(workers).split(String.fromCharCode(10))[0], kind: typeof workers.echoer };",
        "out.status = await workers.echoer.status();",
        "out.folder = help(workers.echoer).includes('did not mount it') ? 'UNNAMED' : 'NAMED';",
        "await workers.echoer.stdin('hello from the other repl' + String.fromCharCode(10));",
        "return out;",
      ].join(NL),
      "two",
      true,
    ),
    js("return { dropped: await stopWorker('echoer') }", "two"),
    js(
      [
        "return { inOne: typeof workers.echoer,",
        "  stillListed: help(workers).split(String.fromCharCode(10))[0] };",
      ].join(NL),
      "one",
    ),
    { final: "done" },
  ], async (r) => {
    await r.said("done");
    const saw = r.saw();
    // The mount report first: a test where the app was never up cannot fail for the right reason.
    assertStringIncludes(
      saw,
      "workers.echoer (shell): await stdin(text), await status()",
      "the mount itself: " + r.tail(),
    );
    // ...and then everything else, from the repl that did NOT mount it.
    assertStringIncludes(
      saw,
      JSON.stringify("workers.echoer: shell"),
      "help(workers) must list it: " + saw,
    );
    assertStringIncludes(saw, JSON.stringify("object"), "workers.echoer must BE something there");
    assertStringIncludes(saw, JSON.stringify("running"), "and answer status() from there");
    assertStringIncludes(
      saw,
      JSON.stringify("NAMED"),
      "help(workers.<name>) must name the log folder even in a repl that did not mount it",
    );
    await until(
      "the app to echo what the OTHER repl wrote to its stdin",
      () => r.heard().includes("hello from the other repl"),
      () => r.tail(),
    );
    // The unmount, from that same repl: `false` while the process ran is the measured bug.
    assertStringIncludes(
      saw,
      '"dropped":"workers.echoer (shell) removed',
      "stopWorker must work from there, and SAY what it took off: " + saw,
    );
    assertEquals(r.named("echoer"), undefined, "and the RECORD must be gone, not merely hidden");
    assertStringIncludes(saw, '"inOne":"undefined"', "the mounting repl must forget it too");
    assertStringIncludes(
      saw,
      JSON.stringify("workers: (none started)"),
      "and list nothing afterwards: " + saw,
    );
  });
});

/**
 * PROPERTY 2 — THE UNADDRESSABLE LIVE APP, which is the pathology that makes this a bug and not a
 * preference.
 *
 * Measured: `startWorker.shell("orphan", "sh -c 'sleep 500'")` in repl `two`, then `repl_stop` on `two`. The
 * process was still running; it still held its NAME (a remount was refused with
 * `worker name 'orphan' is in use by a live worker (w-8, running)`); it still held a budget slot; its exit
 * notice still reached the agent — and `stopWorker("orphan")` answered `false` from the only surviving
 * repl. `pkill` was the only way out, which is to say nothing inside loom could do it.
 *
 * The pid is the assertion that cannot be faked by bookkeeping, and it is checked in BOTH directions: up
 * after the repl that mounted it is gone, down after another repl stops it.
 */
Deno.test("workers: a worker outlives the repl that started it, and another repl can still address and stop it", async () => {
  await withRig([
    js("return await startWorker.shell('orphan', 'sleep 300')", "two", true),
    { tool: "repl_stop", args: { name: "two" } },
    { final: "ORPHANED" },
    js(
      [
        "const out = { listed: help(workers).split(String.fromCharCode(10))[0] };",
        "out.status = await workers.orphan.status();",
        "out.dropped = await stopWorker('orphan');",
        "out.after = typeof workers.orphan;",
        "return out;",
      ].join(NL),
      "three",
      true,
    ),
    { final: "STOPPED" },
  ], async (r) => {
    await r.said("ORPHANED");
    const w = r.named("orphan");
    assert(w, "the app must still exist after the repl that mounted it was stopped: " + r.tail());
    const pid = w.pid;
    assert(pid !== undefined && await alive(pid), "and still be a live process: pid " + pid);
    assertEquals(
      r.root.repls.some((x) => x.name === "two"),
      false,
      "the repl that mounted it must really be gone, or this test proves nothing",
    );
    r.session.send("now stop it from another repl");
    await r.said("STOPPED");
    const saw = r.saw();
    assertStringIncludes(
      saw,
      JSON.stringify("workers.orphan: shell"),
      "listed in a FRESH repl: " + saw,
    );
    assertStringIncludes(
      saw,
      JSON.stringify("running"),
      "status() from a repl that never mounted it",
    );
    assertStringIncludes(
      saw,
      '"dropped":"workers.orphan (shell) removed',
      "and the stop must not answer false: " + saw,
    );
    assertStringIncludes(saw, '"after":"undefined"', "the handle goes with the app");
    await until(
      "the orphan process to be reaped",
      async () => !(await alive(pid!)),
      () => "pid " + pid + " is still alive after stopWorker from another repl",
    );
    assertEquals(r.named("orphan"), undefined, "and the record with it");
  });
});

/**
 * PROPERTY 3 — THE HARNESS GAVE ADVICE THAT COULD NOT WORK.
 *
 * A name held by a LIVE app of mine is still refused, whichever repl asks — and the refusal now names a
 * verb the asking repl can actually run. Measured before the fix: the refusal said `pick another name, or
 * free this one: stopWorker("orphan") drops that one app`, and from any surviving repl that call returned
 * `false` and did nothing.
 *
 * So the test is the whole loop, not the message: refused, then FOLLOW THE ADVICE, then mount again under
 * the name it freed. A refusal whose instruction works is the only kind worth printing.
 */
Deno.test("workers: a live worker's name is refused from another repl, and the refusal's advice now works", async () => {
  await withRig([
    js("return await startWorker.shell('busy', 'sleep 300')", "one", true),
    js(
      [
        "let refused = 'MOUNTED';",
        "try { await startWorker.shell('busy', 'sleep 300'); }",
        "catch (e) { refused = 'REFUSED: ' + e.message; }",
        "const freed = await stopWorker('busy');",
        "const again = await startWorker.shell('busy', 'sleep 301');",
        "return { refused, freed, again: again.split(String.fromCharCode(10))[0] };",
      ].join(NL),
      "two",
      true,
    ),
    { final: "done" },
  ], async (r) => {
    await r.said("done");
    const saw = r.saw();
    assertStringIncludes(saw, "REFUSED:", "a live app's name must still be refused: " + saw);
    assertStringIncludes(saw, "busy", "and the refusal must name the app asked for");
    assertStringIncludes(
      saw,
      'stopWorker(\\"busy\\")',
      "...and the verb that frees it, which is the advice this test is really about",
    );
    assertStringIncludes(
      saw,
      '"freed":"workers.busy (shell) removed',
      "the advice must WORK from the repl reading it: " + saw,
    );
    assertStringIncludes(
      saw,
      "workers.busy (shell): await stdin(text), await status()",
      "and the name it freed must then be mountable",
    );
    // The second `busy` is the one that survived; exactly one, or the refusal let a duplicate through.
    assertEquals(
      [...r.session.rollout.workers.values()].filter((w) => !w.terminal && w.name === "busy")
        .length,
      1,
      "one name, one living app",
    );
  });
});

/**
 * PROPERTY 4 — ANOTHER AGENT's app is neither visible nor stoppable, and the refusal says WHOSE it is.
 *
 * The MCP precedent (`tests/mcp_owner_test.ts`, "unmounting another agent's server is refused") is the
 * model, including the part that matters most: the message must not imply the name is unknown. An agent
 * told `false` concludes the name is free and mounts its own under it — and here it would then be refused
 * by a name-clash check it cannot see the cause of.
 *
 * Scoped by CONSTRUCTION, like the MCP registry: the harness resolves a name against the CALLER's own
 * children, so a sibling's app is simply not there. The run-wide lookup that produces this message is a
 * DIAGNOSTIC and nothing acts on it.
 */
Deno.test("workers: another agent can neither see nor stop my worker, and the refusal names its owner", async () => {
  await withRig([
    js("return await startWorker.shell('mine', 'sleep 300')"),
    { final: "ROOT: mounted" },
    js([
      "let out;",
      "try { out = 'RETURNED: ' + await stopWorker('mine'); }",
      "catch (e) { out = 'REFUSED: ' + e.message; }",
      "return { out, seen: typeof workers.mine, names: Object.keys(workers).sort().join(',') };",
    ].join(NL)),
    { final: "KID: tried" },
    // The root's slot: a child's handoff WAKES its parent, so the root takes a turn whether or not this
    // test wants one, and a step it consumes is a step nobody else gets (`mcp_owner_test.ts`).
    { final: "root: noted" },
  ], async (r) => {
    await r.said("ROOT: mounted");
    const w = r.named("mine");
    assert(
      w && w.pid !== undefined && await alive(w.pid),
      "the root's app must be up: " + r.tail(),
    );
    const kid = await r.spawn("kid", "try to drop the app your parent mounted");
    await r.said("KID: tried", kid);
    const saw = r.saw(kid);
    assertStringIncludes(saw, "REFUSED:", "the drop must not succeed: " + r.tail(kid));
    assertStringIncludes(saw, "mine", "and the refusal must name the app asked for");
    assertStringIncludes(saw, "not yours", "...and say that it is not this agent's");
    assertStringIncludes(
      saw,
      "root",
      "...and WHOSE it is, which is the half `false` could never say",
    );
    assertEquals(
      /no such|never mounted|not mounted/.test(saw),
      false,
      "the message must not imply nothing anywhere holds the name: " + saw,
    );
    assertStringIncludes(saw, '"seen":"undefined"', "and it must not be in the child's namespace");
    // ...and the owner still has its app, running: the damage the old unchecked teardown did silently.
    assert(r.named("mine"), "the owner's app must still exist");
    assert(await alive(w.pid!), "and still be running");
  });
});

/**
 * THE NEGATIVE TEST — A MODULE STAYS IN ITS REPL, and nothing about this change may leak it.
 *
 * This is not a policy that could go either way: loaded code is JS objects in ONE process's memory, so
 * there is nothing to send and nothing the far end could do with it. The reason it needs a test is that
 * the fix it sits beside makes exactly the opposite move for the other kinds, and an overreaching version
 * — pushing module NAMES so `help(workers)` looked consistent — would list a namespace whose every call was
 * a TypeError.
 *
 * The last two assertions are the ones that would catch a fix that overreached in the other direction:
 * loaded code must SURVIVE another repl asking to stop it by that name, callable, with its state intact.
 */
Deno.test("tools: LOADED CODE stays repl-local — listed and callable only in the repl that loaded it", async () => {
  await withRig([
    js(
      [
        "await Deno.writeTextFile('m.ts', 'export const ping = () => 42;');",
        "const report = await loadTools('m', 'm.ts');",
        "return { report: report.split(String.fromCharCode(10))[0], here: tools.m.ping() };",
      ].join(NL),
      "one",
      true,
    ),
    js(
      [
        // A shell worker started from HERE, which makes the harness push a fresh worker list to every repl
        // of this agent — the one holding the loaded module included. A fix that shared loaded names would
        // land on top of it in that push, and the last two assertions are what would catch it.
        "await startWorker.shell('noise', 'sleep 300');",
        "return { kind: typeof tools.m,",
        "  listed: help(workers).split(String.fromCharCode(10))[0],",
        "  dropped: await stopWorker('m') };",
      ].join(NL),
      "two",
      true,
    ),
    js("return { stillHere: typeof tools.m, call: tools.m.ping() }", "one"),
    js("return await stopWorker('noise')", "two"),
    { final: "done" },
  ], async (r) => {
    await r.said("done");
    const saw = r.saw();
    assertStringIncludes(
      saw,
      "tools.m: 1 tool",
      "the module must load in the first repl: " + r.tail(),
    );
    assertStringIncludes(saw, '"here":42', "and be callable there");
    // THE NEGATIVE HALF: absent from the other repl, both as a handle and in the inventory.
    assertStringIncludes(saw, '"kind":"undefined"', "a module must NOT cross repls: " + saw);
    // The FIRST line of that repl's inventory, which is the discriminator: the listing is sorted, so a
    // leaked `tools.m` would sort above `workers.noise` and stand here instead. A name that is LISTED must
    // be callable, and `tools.m` in that repl would be neither.
    assertStringIncludes(
      saw,
      '"listed":"workers.noise: shell"',
      "the other repl lists the shell worker it started, and nothing else: " + saw,
    );
    assertStringIncludes(
      saw,
      '"dropped":false',
      "and stopWorker cannot touch loaded code: the harness holds none, so there is nothing to resolve",
    );
    // ...and it is untouched where it lives, which is what a fix that overreached would have broken.
    assertStringIncludes(
      saw,
      '"stillHere":"object"',
      "the module must survive that attempt: " + saw,
    );
    assertStringIncludes(saw, '"call":42', "and still work");
  });
});

/**
 * PROPERTY 5 — STALE HANDLES THE OTHER WAY, which is the third measured pathology.
 *
 * Stopping a worker ALWAYS crossed repls — the harness owns the record, and any repl of the agent may drop
 * it by name — so before this change it left the other repls holding objects for records that were gone:
 * repl `lib` still listed `workers.quick`, and calling it answered `Error: no such worker: w-7`. A handle
 * that answers with an internal accounting key is the worst of the three failures, because it looks like a
 * harness bug rather than a stale copy.
 *
 * The LIVE worker is the control: forgetting everything on a push would pass the first half and break the
 * thing a stop by name must leave alone. (This was written against the no-argument sweep, which is gone
 * with `tracking:tools-and-workers-split`; the property is the same, and stopping a FINISHED worker by
 * name is what drops its record now.)
 */
Deno.test("workers: stopping a finished worker in one repl leaves no stale handle in another", async () => {
  await withRig([
    js(
      [
        "await startWorker.shell('quick', 'echo done');",
        "await startWorker.shell('live', 'sleep 300');",
        // POLLED HERE, in the repl that mounted it, so `quick` is already TERMINAL before the other
        // repl exists: a record that has finished still holds its name and must still be addressable,
        // which is what the sweep is for. A fixed sleep would make that a race.
        "for (let i = 0; i < 400 && (await workers.quick.status()) === 'running'; i++) {",
        "  await new Promise((done) => setTimeout(done, 25));",
        "}",
        // A THIRD worker now, which makes the harness recompute and push the list while `quick` is
        // already terminal: a list of only LIVE workers would drop it here, and an agent would lose both
        // its status and the name it still holds.
        "await startWorker.shell('noise', 'sleep 300');",
        "return help(workers).split(String.fromCharCode(10)).slice(0, 3).join(' | ');",
      ].join(NL),
      "one",
      true,
    ),
    // A repl created AFTER `quick` finished: a TERMINAL record is still listed and must still answer
    // `status()` here — the half that a list of only LIVE workers would lose — and stopping it BY NAME from
    // this repl is what drops the record.
    js(
      "return { finished: await workers.quick.status(), stopped: await stopWorker('quick') }",
      "two",
      true,
    ),
    js(
      [
        "return { quick: typeof workers.quick,",
        "  live: await workers.live.status(),",
        "  listed: help(workers).split(String.fromCharCode(10))[0] };",
      ].join(NL),
      "one",
    ),
    js("return [await stopWorker('live'), await stopWorker('noise')].join(',')", "two"),
    { final: "done" },
  ], async (r) => {
    await r.said("done");
    const saw = r.saw();
    assertStringIncludes(
      saw,
      "workers.live: shell | workers.noise: shell | workers.quick: shell",
      "all three listed — the FINISHED one included, whose name is still held and whose status is " +
        "still readable: " + r.tail(),
    );
    assertStringIncludes(saw, '"finished":"exited"', "the other repl must see it finish: " + saw);
    assertStringIncludes(
      saw,
      '"stopped":"workers.quick (shell) removed',
      "the finished one is stopped from another repl, which is what drops the record",
    );
    assertStringIncludes(
      saw,
      '"quick":"undefined"',
      "and the repl that started it must not keep a handle to a record that is gone: " + saw,
    );
    assertStringIncludes(saw, '"live":"running"', "while the LIVE worker is left alone, callable");
    assertStringIncludes(
      saw,
      JSON.stringify("workers.live: shell"),
      "and still listed where it was started",
    );
    assertEquals(r.named("quick"), undefined, "the harness must have dropped the record");
  });
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
