/**
 * end-to-end agent behaviour: messages, workers, lifecycle.
 *
 * Split out of the single 4,000-line `rollout_test.ts` (129 tests, 71 s of a 94 s suite).
 * `deno test --parallel` splits across MODULES, so one module holding three quarters of the time
 * made parallelism worthless. Fixtures are shared — see `rollout_fixtures.ts`.
 */
import { join } from "@std/path";
import type { Provider } from "../loom/providers/types.ts";
import { DEFAULT_MAX_CONTEXT, Rollout } from "../loom/worker/rollout.ts";
import { ScriptedProvider } from "../loom/providers/scripted.ts";

import { assert, assertEquals, assertMatch, assertStringIncludes } from "@std/assert";
import { BUILTIN_DIR } from "../loom/library.ts";
import { AgentWorker } from "../loom/worker/agent.ts";
import {
  agentSaw,
  handoffText,
  js,
  metaText,
  replLog,
  replText,
  RoutedProvider,
  run,
  terminalChild,
  TEST_LIMITS,
  textOf,
  ttlFloor,
  untilTerminal,
  waitFor,
} from "./rollout_fixtures.ts";
import { removeScratchAtEnd } from "./fixtures/scratch.ts";

Deno.test("e2e: a second repl runs in parallel with a busy one", async () => {
  const { result } = await run([
    // A terminal CHILD is what lets the agent go on at all: promotion needs the queue to be ACTIONABLE,
    // so a slow exec with a silent queue is simply WAITED for (correctly — there is nothing else to do).
    // With something queued, the exec is promoted at the 1s ceiling and the agent reaches the second
    // repl_run while the first repl is still busy, which is the thing being tested.
    // `terminalChild` is a SHELL child, not a sub-agent: the scripted provider is shared by the tree and
    // a live agent child CALLS it, eating this script's next turn. See the helper.
    js(`${terminalChild()}
        await new Promise(r => setTimeout(r, 999));
        return 'slow done';`),
    js("return 'fast done'", "fast", true), // a NAMED session: not blocked
    { final: "waiting" },
    { final: "ok" },
  ], { replWaitMs: 333, rolloutTtlSec: 30, procBudget: 8 });
  const seen = agentSaw(result.transcript);
  assertStringIncludes(seen, "fast done", "the named repl was not blocked by the busy one");
  // The slow one outran the wait, so its value arrives as a message — labelled with ITS repl.
  assertStringIncludes(replText(result.transcript), "[loom] repl:default");
  assertStringIncludes(replText(result.transcript), "slow done");
});

Deno.test("e2e: repls have separate namespaces and separate log files", async () => {
  const { result, rollout } = await run([
    js("shared = 'in default'"),
    js("return typeof shared", "other", true), // must NOT see it
    js("return 'default still has: ' + shared"),
    { final: "ok" },
  ]);
  const seen = agentSaw(result.transcript);
  assertStringIncludes(seen, "undefined");
  assertStringIncludes(seen, "default still has: in default");
  // One FOLDER per repl, inside the worker's own folder — found by listing what `describe()`
  // advertises, so the assertion needs no naming convention of its own.
  const dir = rollout.root!.describe().logDir;
  const names = [...Deno.readDirSync(join(dir, "repl"))].filter((e) => e.isDirectory).map((e) =>
    e.name
  ).sort();
  assertEquals(
    names,
    ["default", "other"],
    `expected one folder per repl under repl/, got ${names.join(", ")}`,
  );
  // ...and each holds that repl's own output, which is what "separate" has to mean.
  assertStringIncludes(Deno.readTextFileSync(replLog(rollout.root!, "other")), "undefined");
});

Deno.test("e2e: repl_stop + exec is the reset — namespace gone, workdir intact", async () => {
  const { result } = await run([
    js("y = 7; Deno.writeTextFileSync('kept.txt', 'file survives')"),
    { tool: "repl_stop", args: {} },
    js("return typeof y + ' / ' + Deno.readTextFileSync('kept.txt')"),
    { final: "ok" },
  ]);
  assertStringIncludes(agentSaw(result.transcript), "undefined / file survives");
});

Deno.test("e2e: repl_stop kills a wedged repl; the next exec gets a fresh one", async () => {
  const { result } = await run([
    // A terminal CHILD is what ends the wait — without it a wedge blocks the turn until MAX_WAIT_MS,
    // since a spinning body produces nothing to wake for. That is the cost of promoting only on real
    // work. It is a SHELL child (`terminalChild`) and not a sub-agent: the scripted provider is shared
    // by the whole tree, and a live agent child CALLS it. Measured with `{ttlSec: 0.05}` here: the
    // child consumed this script's next two turns, so the root never received its `repl_stop`, spun
    // in `while (true)` and sat out the 300 s hang backstop — a 5-minute test.
    js(`${terminalChild()} while (true) {}`),
    { tool: "repl_stop", args: {} },
    js("return 'alive again'"),
    { final: "ok" },
  ], { replWaitMs: 333, rolloutTtlSec: 30 });
  assertStringIncludes(metaText(result.transcript), "still running");
  assertStringIncludes(agentSaw(result.transcript), "alive again");
});

Deno.test("e2e: repl_list shows repls, and names each log FOLDER", async () => {
  // `repl_output` used to tail a log through a tool call. Naming the place replaces it: the agent can
  // grep the file or read the last 40 lines in code, which is strictly more than the verb did.
  //
  // A folder, not a file, and the agent must be able to use what it was HANDED: the last exec reads
  // `log_dir` straight out of the previous `repl_list` result rather than rebuilding a path from a
  // convention. That is the whole point of the layout — if this needed `+ '-default.log'` the field
  // would not be self-sufficient.
  const { result } = await run([
    js("console.log('for the log')"),
    js("return 'hi'", "other", true),
    { tool: "repl_list", args: {} },
    // Reads the folder `repl_list` just named, from the result in its own context: no path is
    // rebuilt from a convention, which is what makes the field self-sufficient.
    js(`const mine = [...Deno.readDirSync('.loom/logs')][0].name;
        const names = [...Deno.readDirSync('.loom/logs/' + mine)].map((e) => e.name).sort();
        return 'names: ' + names.join(',') +
          ' / says: ' + Deno.readTextFileSync(\`.loom/logs/\${mine}/repl/default/stdout\`).trim();`),
    { final: "ok" },
  ]);
  const meta = metaText(result.transcript);
  assertStringIncludes(meta, '"name":"default"');
  assertStringIncludes(meta, '"name":"other"');
  assertStringIncludes(meta, '"running":false');
  assertStringIncludes(meta, '"log_dir"', "the log folder is how output is reached now");
  assertStringIncludes(
    meta,
    join("repl", "default"),
    "and it names the repl, not a file convention",
  );
  // The worker's folder is `log/` for what it said and `repl/` for what its repls printed — an `ls`
  // is the answer to "what is happening", with no field to pick wrong. (`trace/` and `meta.json`
  // appear at close, which is after this run reads the folder.)
  assertStringIncludes(agentSaw(result.transcript), "names: log,repl");
  assertStringIncludes(agentSaw(result.transcript), "says: for the log");
});

// ── a shell worker: the one thing `sh` cannot do ─────────────────────────────

Deno.test("e2e: a FINISHED child is still a worker; stopping it by name forgets it", async () => {
  // One exec spawns and waits for the child to be TERMINAL, rather than parking in between: the child
  // ends almost immediately, so a park would find the tree quiescent and end the run.
  //
  // A SHELL child, and that is the point of the section header: `exited` is a ShellWorker status now.
  // `finish()` produces only exited/failed and `agent.ts` calls it only with `failed`, so an agent
  // worker has no ending of its own — a child agent on a `ttlSec` clock is `stopped`, because a clock
  // is external. What this test is about is that a FINISHED child is still a record, so it keeps the
  // one kind of child that still finishes by itself.
  //
  // `workers.list()` had no successor, so each of its claims moved to the surface that carries it now,
  // and none was dropped: the record's SURVIVAL is read by ADDRESSING it (`workers.done.status()` still
  // answers after it exited), the record being GONE is read off the rollout and off the repl's own
  // namespace, and "its log was written" goes through the log folder `help(workers.done)` names —
  // which is where `describe().logDir` went when the handle died, so this is also the one test that
  // proves an agent can still reach a dead child's output with nothing but the name it chose.
  const { result, rollout } = await run([
    js(`${terminalChild("done")}
        const dir = help(workers.done).split('log folder: ')[1].split(String.fromCharCode(10))[0];
        const bytes = (d) => [...Deno.readDirSync(d)].reduce((n, e) =>
          n + (e.isFile ? Deno.statSync(d + '/' + e.name).size : bytes(d + '/' + e.name)), 0);
        return 'status=' + (await workers.done.status()) + ' logBytes=' + bytes(dir)`),
    // BY NAME, which is the only form: the no-argument sweep is gone
    // (`tracking:tools-and-workers-split`), and stopping an already-FINISHED worker is what drops its
    // record.
    js(`return 'stopped=' + (await stopWorker('done')) + ' then=' + typeof workers.done`),
    { final: "done" },
  ]);
  const seen = agentSaw(result.transcript);
  // A FINISHED child is still addressable — a record, not a process.
  assertStringIncludes(seen, "status=exited");
  // ...and its output is still on disk, reached from the folder help named: the whole point of keeping a
  // finished worker's record addressable is that its WORK is why you would look.
  assert(
    /logBytes=[1-9]/.test(seen),
    `the child's log folder must have bytes in it: ${seen}`,
  );
  // Stopping it by name took that record, and the value SAYS what came off — the same answer a LIVE
  // worker gives, so an agent tidying up needs no special case for one that has already ended.
  //
  // It pinned `stopped=true` until `773826f` made a stop report what it removed ("a stop says what it
  // removed"): the answer is now `workers.<name> (<kind>) removed — <log folder>, and the name is free.`,
  // and `false` is kept for "nothing was started under that name" so `if (await stopWorker(x))` still
  // reads correctly. That commit updated nine assertions and MISSED this tenth one, which is what made the
  // gate red; it is the same claim, pinned against the report instead of against the boolean. Matched up to
  // "removed" on purpose — the log folder is a tmpdir path that changes every run.
  assertStringIncludes(seen, "stopped=workers.done (shell) removed");
  // ...and the record is gone from the repl's own surface too, so `workers.done` is not left as an object
  // whose calls would address nothing.
  assertStringIncludes(seen, "then=undefined");
  assertEquals([...rollout.workers.values()].some((w) => w.name === "done"), false);
});
Deno.test("e2e: a sub-agent's budget is reserved from its parent's, and defaults to 3", async () => {
  const { result, rollout } = await run([
    js(`await startWorker.agent('kid', '.', 'KID: idle');
        return 'spawned'`),
    { final: "ok" },
  ], { procBudget: 8, rolloutTtlSec: 30 });
  const kid = [...rollout.workers.values()].find((w) => w.name === "kid");
  assert(kid, "the sub-agent should exist");
  // An absolute default, not a share: the same task delegated deeper gets the same budget.
  //
  // 3 since 2026-09-22, when mounting an MCP server started costing a process slot: one for a repl, one
  // for the server a brief tells a child to mount, one spare to sub-delegate. See `DEFAULT_SUB_BUDGET`.
  assertEquals(kid!.procBudget, 3);
  assertEquals(rollout.root!.procBudget, 8);
  assertStringIncludes(agentSaw(result.transcript), "spawned");
  // What the AGENT saw: the root paid 1 for its own repl + the child's whole 4, so 3
  // of 8 are left. Asserted from the tool result rather than from live objects, which are
  // torn down by the time the rollout returns.
  const metas = metaText(result.transcript).split("\n").filter((l) => l.startsWith("{"));
  // Root paid 1 for its own repl + the child's whole 3, leaving 4 of 8.
  assertEquals(JSON.parse(metas.at(-1)!).procs_free, 4);
});

Deno.test("e2e: an over-budget spawn is refused locally, naming what to free", async () => {
  // Budget 2 = one session for the root plus one process. A budget-2 child would not fit.
  const { result } = await run([
    js(
      `try { await startWorker.agent('kid', '.', 'x', { procBudget: 4 }) }
       catch (e) { return 'NO: ' + e.message }`,
    ),
    { final: "ok" },
  ], { procBudget: 2 });
  const seen = agentSaw(result.transcript);
  assertStringIncludes(seen, "process budget exhausted");
  assertStringIncludes(seen, "smaller procBudget");
});

Deno.test("e2e: a budget-1 agent is a leaf — its repl uses the whole quota", async () => {
  const { result, rollout } = await run([
    js(`await startWorker.agent('leaf', '.', 'LEAF: try to spawn', { procBudget: 1 })`),
    { final: "waiting" },
    { final: "ok" },
  ], { procBudget: 4, rolloutTtlSec: 30 });
  const leaf = [...rollout.workers.values()].find((w) => w.name === "leaf");
  assertEquals(leaf!.procBudget, 1);
  // One repl fills it, so there is nothing left to spawn with — a leaf by
  // construction rather than by a depth rule.
  assertEquals(leaf!.procFree, 1 - leaf!.replCount);
  assert(result.exitCode === 0);
});

Deno.test("e2e: the budget counts REPLS, not just children", async () => {
  // Cap 2 = the root plus one more subprocess. A second repl is that one, so the spawn after it has
  // no room and nothing evictable (the root is never a victim).
  const { result } = await run([
    js("return 'one'", "a", true),
    js(`try { await startWorker.agent('w', '.', 'nothing', {}) }
        catch (e) { return 'FULL: ' + e.message }`),
    { final: "ok" },
  ], { maxProcesses: 2 });
  const seen = agentSaw(result.transcript);
  assertStringIncludes(seen, "FULL: process budget exhausted");
  assertStringIncludes(seen, "repl_stop a repl");
});
Deno.test("e2e: with --no-repl-sh, sh does not exist — REPL or prompt", async () => {
  // A verb the agent was not granted must not be DEFINED, so introspection stays honest and the
  // prompt never advertises it. This used to be checked on `spawn_exec`, which is gone; `sh` is now
  // the only thing `allowSh` gates.
  const { result } = await run([
    js(`return ['typeof=' + typeof sh, help(workers)]`),
    { final: "ok" },
  ], { allowSh: false });
  const seen = agentSaw(result.transcript);
  assertStringIncludes(seen, "typeof=undefined");
  assert(!seen.includes("spawn_exec"), `the app surface should not advertise it: ${seen}`);
  const system = String((result.transcript[0] as { content: string }).content);
  assert(!system.includes("spawn_exec"), "the prompt must not mention it either");
  assert(!system.includes("`sh`"), "nor sh, when it is denied");
});
Deno.test("e2e: a resumed root replays the conversation under a REBUILT system prompt", async () => {
  // The whole point of resuming is to pick up edited loom code, so the stored prompt is
  // never replayed — it is built from the caps the new process was given. Here that shows
  // as a `--no-repl-sh` prompt over a transcript saved under a different one.
  const { rollout } = await run([{ final: "seven" }], {
    task: "what did I ask you to remember?",
    allowSh: false,
    resume: [
      { role: "system", content: "STALE PROMPT" },
      { role: "user", content: "remember the number 7" },
      { role: "assistant", content: "noted" },
    ].slice(1), // a session file holds non-system messages only
  });
  const t = rollout.root!.transcript;
  assertEquals(t[0].role, "system");
  assertStringIncludes(t[0].content as string, "cannot run commands");
  assert(!(t[0].content as string).includes("STALE PROMPT"));
  assertEquals(t[1], { role: "user", content: "remember the number 7" });
  assertEquals(t[2], { role: "assistant", content: "noted" });
  // The new task lands after the resumed pair, not before it.
  assertEquals(t[3].role, "user");
  assertStringIncludes(t[3].content as string, "what did I ask you to remember?");
});

Deno.test("e2e: a sub-agent is opaque — the parent sees its response, not its work", async () => {
  const workdir = await Deno.makeTempDir({ prefix: "loom-sub-" });
  const rollout = new Rollout({
    // Required, and INVISIBLE to the compiler here: this literal is cast `as any` (the fixture
    // provider does not implement `Provider`), so nothing checked it and the missing window only
    // surfaced as `Rollout`'s runtime refusal. Four of these existed; that is why the guard exists
    // as well as the type.
    maxContext: DEFAULT_MAX_CONTEXT,
    workdir,
    task: "ROOT: delegate the count",
    provider: new RoutedProvider({
      "ROOT: delegate the count": [
        {
          tool: "repl_run",
          args: { code: "await startWorker.agent('kid', '.', 'KID: count to three')" },
        },
        { final: "delegated" },
        { final: "root done" },
      ],
      "KID: count to three": [
        { tool: "repl_run", args: { code: "console.log('scratch work')" } },
        { final: "the count is three" },
      ],
    }),
    // deno-lint-ignore no-explicit-any
  } as any);
  try {
    const result = await rollout.run();
    const injected = handoffText(result.transcript);
    assertStringIncludes(injected, "the count is three"); // its response crosses over
    assert(
      !injected.includes("scratch work"),
      "a sub-agent's repl output must NOT reach its parent — that is the opacity boundary",
    );
    const kid = [...rollout.workers.values()].find((w) => w.name === "kid");
    assert(kid, "the sub-agent should exist");
    // Its own repl log has it: a file the parent can read with ordinary code — and reached from the
    // PARENT's advertised folder by `ls`, since the child's folder nests inside it. That is the
    // whole design: where a log lives says who owns it.
    const root = rollout.root!.describe().logDir;
    const kidDir = [...Deno.readDirSync(join(root, "agents"))]
      .filter((e) => e.isDirectory)
      .map((e) => e.name);
    assertEquals(kidDir, ["kid"], "the child's folder is inside its parent's agents/, by NAME");
    assertStringIncludes(
      Deno.readTextFileSync(join(root, "agents", kidDir[0], "repl", "default", "stdout")),
      "scratch work",
    );
    // ...and it is the folder the child itself advertises, so the two ways of finding it agree.
    assertEquals(kid!.describe().logDir, join(root, "agents", kidDir[0]));
  } finally {
    await rollout.close();
  }
});

Deno.test("e2e: stdin to a SUB-AGENT is a new REQUEST, and the schema says so", async () => {
  // A schema string rots because nothing asserts it, and this one had rotted into a falsehood:
  // `workers.<name>.stdin` was described as "Shell workers only" while `bridge.ts` `/worker/stdin`
  // dispatched on the WORKER — bytes on a pipe for a ShellWorker, `send` (a queued request) for an
  // agent — and the system prompt told the agent to steer a sub-agent with exactly this verb. An agent
  // reads the SCHEMA before it calls, so the cost of the lie is the worst outcome available: kill the
  // child and re-spawn, losing everything it had learned, when a message would have done.
  //
  // Both halves in one test, because either alone rots. The text must name both kinds; the delivery must
  // really happen — and the child must end on the STEER rather than on its own next step, which is what
  // `KID FINISHED ON ITS OWN` is here to detect.
  const workdir = await Deno.makeTempDir({ prefix: "loom-steer-" });
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    workdir,
    task: "ROOT: steer the child",
    provider: new RoutedProvider({
      // FIRST deliberately: once the steer lands, the child's transcript holds both keys and the router
      // takes the first match — so this is the route that answers the new request.
      "STEER: summarise what you have and stop": [{ final: "CHILD STEERED: summary" }],
      "ROOT: steer the child": [
        {
          tool: "repl_run",
          args: {
            code: `await startWorker.agent('kid', '.', 'KID: count slowly');
                   out = help(workers.kid.stdin) + ' | ' + help(startWorker.agent);
                   // SPLIT on purpose: RoutedProvider routes on the whole serialised transcript, and
                   // this exec's own source is in the PARENT's — so an unbroken key here would make the
                   // parent answer the child's route and the child would never be asked at all.
                   await workers.kid.stdin('STE' + 'ER: summarise what you have and stop');
                   return out;`,
          },
        },
        { final: "steered" },
        { final: "root done" },
      ],
      "KID: count slowly": [
        { tool: "repl_run", args: { code: "await new Promise((r) => setTimeout(r, 300));" } },
        { final: "KID FINISHED ON ITS OWN" },
      ],
    }),
    // deno-lint-ignore no-explicit-any
  } as any);
  try {
    const result = await rollout.run();
    const seen = agentSaw(result.transcript);
    // THE SCHEMA, as the agent reads it before calling. Both kinds named, and what a sub-agent does with
    // it — a request at a turn boundary, which is why it steers instead of interrupting.
    assertStringIncludes(seen, "SHELL worker gets bytes on its REAL stdin pipe");
    assertStringIncludes(seen, "SUB-AGENT gets a new request in its input queue");
    assertStringIncludes(seen, "next turn boundary");
    assertStringIncludes(
      seen,
      "instead of killing it",
      "the reason this verb exists is the alternative to killing a child",
    );
    // A task and a stdin message take attachments as well as text, and both specs have to say so — with
    // the honest cost: a round trip saved, not tokens.
    assertStringIncludes(
      seen,
      "saves it a round trip, NOT tokens",
      "stdin says how a picture gets there, and what it costs",
    );
    assertStringIncludes(
      seen,
      "await read(p)]: the picture is in its first request",
      "and so does the task that spawns it",
    );
    assert(
      !seen.includes("Shell workers only"),
      "the false clause must not come back: an agent takes this verb as unavailable to it",
    );
    // ...and it is TRUE. The child answered the steer, which only a queued request can produce.
    assertStringIncludes(
      handoffText(result.transcript),
      "CHILD STEERED: summary",
      "a sub-agent receives stdin as a request and answers it",
    );
    assert(
      !handoffText(result.transcript).includes("KID FINISHED ON ITS OWN"),
      "it ended on the steer, not on its own next step — otherwise this proves nothing",
    );
  } finally {
    await rollout.close();
  }
});
Deno.test("e2e: attachments ride into a child — in the task and on stdin — without it spending a turn", async () => {
  // The design doc's §3 entry 2 (was show-into-a-child). The child's FIRST model request already holds the
  // picture in the same message as the words, so it never has to ask for it; a steer carries one the same
  // way. And the refusals land at the SENDER's call: a shell worker naming its kind, a send past the cap
  // naming the number, a missing file at read() itself — and none of them reaches the child.
  const png =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AAAwAB/AF+8wUGAAAAAElFTkSuQmCC";
  const workdir = await Deno.makeTempDir({ prefix: "loom-attach-kid-" });
  for (const n of ["a", "b", "c", "d", "e"]) {
    await Deno.writeFile(
      join(workdir, n + ".png"),
      Uint8Array.from(atob(png), (c) => c.charCodeAt(0)),
    );
  }
  // deno-lint-ignore no-explicit-any
  const requests: any[][] = [];
  class Recording extends RoutedProvider {
    // deno-lint-ignore no-explicit-any
    override generate(messages: any[]) {
      requests.push(structuredClone(messages));
      return super.generate(messages);
    }
  }
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    workdir,
    task: "ROOT: send the kid pictures",
    provider: new Recording({
      // FIRST: once the steer lands the kid's transcript holds both keys, and the first match answers.
      "LOOK2: this one too": [{ final: "KID SAW TWO" }],
      "ROOT: send the kid pictures": [
        {
          tool: "repl_run",
          args: {
            // Keys SPLIT, since the router reads this exec's source in the root's own transcript.
            code: `const said = [];
                   const tryIt = async (f) => { try { await f(); said.push('SENT'); } catch (e) { said.push('REFUSED: ' + e.message); } };
                   const a = await read('a.png');
                   await startWorker.agent('kid', '.', ['KI' + 'D: describe', a]);
                   await startWorker.shell('pipe', 'cat');
                   await tryIt(() => workers.pipe.stdin(['x', a]));
                   const five = await Promise.all(['a', 'b', 'c', 'd', 'e'].map((n) => read(n + '.png')));
                   await tryIt(() => workers.kid.stdin(['five', ...five]));
                   await tryIt(async () => workers.kid.stdin(['missing', await read('missing.png')]));
                   await tryIt(async () => workers.kid.stdin(['LOO' + 'K2: this one too', await read('b.png')]));
                   await stopWorker('pipe');
                   return said.join(' | ');`,
          },
        },
        { final: "root done" },
      ],
      "KID: describe": [{ final: "KID SAW ONE" }],
    }),
    // deno-lint-ignore no-explicit-any
  } as any);
  try {
    const result = await rollout.run();
    const seen = agentSaw(result.transcript);
    assertStringIncludes(
      seen,
      "REFUSED: workers.pipe is a SHELL worker",
      "a shell refuses, naming its kind",
    );
    assertStringIncludes(
      seen,
      "at most 4 (--max-inline-imgs 4)",
      "a fifth is refused, naming the cap",
    );
    assertStringIncludes(
      seen,
      'REFUSED: read("missing.png"): cannot read that file',
      "at the sender",
    );
    assertStringIncludes(seen, "| SENT", "and the good steer went");
    // deno-lint-ignore no-explicit-any
    const withImage = (key: string) => (msgs: any[]) =>
      msgs.some((m) =>
        Array.isArray(m.content) &&
        // deno-lint-ignore no-explicit-any
        m.content.some((b: any) => b.type === "text" && b.text.includes(key)) &&
        // deno-lint-ignore no-explicit-any
        m.content.some((b: any) => b.type === "image" && b.media_type === "image/png")
      );
    const kidFirst = requests.find((msgs) => JSON.stringify(msgs).includes("KID: describe"));
    assert(kidFirst, "the kid was asked at all");
    assert(
      withImage("KID: describe")(kidFirst),
      "its FIRST request holds the task's picture beside the words",
    );
    const steered = requests.find((msgs) => JSON.stringify(msgs).includes("LOOK2: this one too"));
    assert(
      steered && withImage("LOOK2: this one too")(steered),
      "the steer's picture is in the request it causes",
    );
    // Nothing refused reached the child: not the five, not the missing file. THE SYSTEM PROMPT IS NOT THE
    // CONVERSATION: it is in every request, and since ce4e03a it prints each verb's help, which says an
    // unread path is reported "in `missing`" (verbspecs.ts) -- so a raw-JSON scan answered "yes, it arrived"
    // about a steer the sender had REFUSED, and this test went red on 2026-10-21 with the send path correct
    // (the two assertions above prove the refusal happened at the sender). What "reached the child" means is
    // the messages the two parties exchanged, so the system message is filtered out of the text scanned.
    const kidAll = JSON.stringify(
      requests
        .filter((msgs) => JSON.stringify(msgs).includes("KID: describe"))
        .map((msgs) => msgs.filter((m) => m.role !== "system")),
    );
    assert(!kidAll.includes('"five'), "the over-cap send never arrived");
    assert(!kidAll.includes("missing"), "nor the one naming a missing file");
  } finally {
    await rollout.close();
  }
});

Deno.test("e2e: sending to a finished AGENT errors instead of vanishing", async () => {
  // ONE exec: spawn, wait until the child is really terminal, then send. It used to spawn, park so the
  // child ran out of its step budget, and send on the next turn — but an agent has no ending of its own
  // any more, so a park here finds the tree quiescent and ends the run before the send. A `ttlSec` clock
  // plus `untilTerminal` is the only way left to reach a terminal AGENT deliberately, and the poll is
  // what makes it deliberate: the send has to happen AFTER the ending, not 50 ms after the spawn.
  const workdir = await Deno.makeTempDir({ prefix: "loom-dead-" });
  const rollout = new Rollout({
    // Required, and INVISIBLE to the compiler here: this literal is cast `as any` (the fixture
    // provider does not implement `Provider`), so nothing checked it and the missing window only
    // surfaced as `Rollout`'s runtime refusal. Four of these existed; that is why the guard exists
    // as well as the type.
    maxContext: DEFAULT_MAX_CONTEXT,
    workdir,
    task: "ROOT: spawn a short-lived agent",
    provider: new RoutedProvider({
      "ROOT: spawn a short-lived agent": [
        {
          tool: "repl_run",
          args: {
            code: `await startWorker.agent('kid', '.', 'KID: hi', {ttlSec: 0.05});
                   ${untilTerminal("kid")}
                   try { await workers.kid.stdin('too late'); return 'NO ERROR' } catch (e) { return 'REFUSED: ' + e.message }`,
          },
        },
        { final: "done" },
      ],
      "KID: hi": [{ tool: "repl_run", args: { code: "console.log('busy')" } }],
    }),
    // deno-lint-ignore no-explicit-any
  } as any);
  try {
    const result = await rollout.run();
    const seen = agentSaw(result.transcript);
    assertStringIncludes(seen, "REFUSED:");
    // The error NAMES the status, which is what makes it actionable. A TTL kill is `stopped` — a clock is
    // external, so the worker did not choose to end — and an agent can no longer reach `exited` at all.
    assertStringIncludes(seen, "stopped");
    assert(!seen.includes("NO ERROR"), "a send to a dead worker must not silently succeed");
  } finally {
    await rollout.close();
  }
});

// ── lifecycle backstops ──────────────────────────────────────────────────────

Deno.test("e2e: an unexpected throw in the loop fails the worker instead of hanging", async () => {
  const broken = {
    attachmentLimits: TEST_LIMITS,
    // deno-lint-ignore no-explicit-any
    generate: () => Promise.resolve({ text: "", toolCalls: null } as any),
  };
  const workdir = await Deno.makeTempDir({ prefix: "loom-crash-" });
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    workdir,
    provider: broken,
    task: "go",
  });
  try {
    const result = await rollout.run(); // must RESOLVE, not hang
    assertEquals(rollout.root!.status, "failed");
    assertStringIncludes(result.finalText, "worker crashed");
  } finally {
    await rollout.close();
  }
});

Deno.test("e2e: a worker reaching a terminal status releases its process and log handle", async () => {
  // RENAMED, because the old name ("a worker that ends on its own") describes a lifecycle an agent no
  // longer has. It used to pass `maxSteps: 2` and rely on budget exhaustion: a budget was a SELF-limit,
  // so the root `exited`. `finish()` produces only exited/failed, `stopped` is reachable only via
  // `stop()`, and with `maxSteps` deleted `agent.ts` never calls `finish("exited")` at all — so an agent
  // that runs out of script goes idle and is stopped by the quiescent tree. `exited` for a worker that
  // really does end by itself is a ShellWorker status now, asserted by the `list()` test above.
  //
  // What survives, and is the reason this test exists, is the RELEASE: reaching a terminal status must
  // hand back the process and the log handle then and there. That was true of `finish()` and it has to
  // be equally true of `stop()`, which is now the path every agent takes.
  const { rollout } = await run([
    js("console.log('one')"),
    js("console.log('two')"),
    { final: "done" },
  ]);
  const root = rollout.root!;
  // Exact, not merely `terminal`: if an agent ever reaches `exited` again that is a lifecycle change,
  // and this test should say so rather than pass quietly.
  assertEquals(root.status, "stopped");
  assertEquals(
    root.released,
    true,
    "a terminal worker must release, not leak until something reaps it",
  );

  const pid = root.pid!;
  await root.releasing;
  let alive = true;
  try {
    Deno.kill(pid, "SIGCONT");
  } catch {
    alive = false;
  }
  assertEquals(alive, false, "the repl subprocess should be reaped");
});

Deno.test("e2e: rolloutTtlSec is the root's backstop and defaults to an hour", async () => {
  const forever = {
    attachmentLimits: TEST_LIMITS,
    generate: () => Promise.resolve({ text: "", toolCalls: [] }),
  };
  const workdir = await Deno.makeTempDir({ prefix: "loom-ttl-" });
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    workdir,
    provider: forever,
    task: "loop",
    rolloutTtlSec: 1,
    mode: "interactive", // parks instead of ending, so only the clock stops it
  });
  try {
    const started = Date.now();
    const result = await rollout.run();
    assertEquals(result.timedOut, true);
    assertEquals(result.exitCode, 1, "a wall-clock kill is a HARNESS fault, not an agent outcome");
    assert(Date.now() - started < 15_000);
  } finally {
    await rollout.close();
  }
});

/**
 * A HANG DETECTOR for this test's two setup waits. NOT a deadline, and not part of the criterion.
 *
 * What this test waits for, twice, is a THREE-PROCESS BOOT: root, then mid, then slow, each a full
 * deno process. Nothing in the assertion is a duration -- the criterion is that slow is terminal AND
 * released after mid.stop(), which has no ceiling of its own. The 5s it waited with was a guess
 * BELOW that distribution, and it is also the exact value this suite reserves for a wait where the
 * clock IS the point (ttlFloor's TTL_IS_THE_POINT = 5, rollout_fixtures.ts).
 *
 * MEASURED 2026-10-18 (8-core box, DENO_V8_FLAGS=--no-concurrent-recompilation):
 *   - the 5s waitFor timed out 24/24 with 8 copies of this file at once, and 6/6 at 6 copies:
 *       timed out after 5002ms (248 polls) waiting for ()=>named("slow") !== undefined
 *       && !named("slow").terminal      -- this file, line 737
 *   - the latency of the thing waited for, as the load rose: idle ~1s | the gate itself 1s/3s/5s/3s
 *     (four real deno test -A --parallel runs) | gate + 4 probes 6.1-7.0s | 6 copies of this file +
 *     4 probes 11.1-11.5s. The cascade itself was correct in every one of those runs (slow terminal
 *     AND released), so the flake was never the product.
 *   - the root's own untilTerminal("mid") window, also 5s, left 0.5s of margin in that last run:
 *     window [7.0s, 12.0s], with mid stopped at 11.46s. Same disease, one second from firing.
 *
 * 60s is the tests/poll.ts default -- the suite's single waiting primitive: 12x the worst seen in the
 * gate and 5.2x the worst seen under a load deliberately heavier than it. No ceiling is PROVABLY safe
 * for a process boot, so this is the suite's hang-detector scale rather than a proof: a red at 60s
 * means a real hang, and the wall clock is still caught by the run's own backstop,
 * rolloutTtlSec: ttlFloor(30) = 300s, asserted by result.timedOut.
 */
const SETUP_HANG_MS = 60_000;

Deno.test("e2e: a worker's children cannot outlive it", async () => {
  // `mid` used to be ended by exhausting its step budget. Nothing ends an agent by itself now, so the
  // ending is produced here, with `stop()` — not a test shortcut but the real path: `#armTtl` calls
  // exactly this, and `stop()` is the ONLY way an agent worker becomes terminal short of failing.
  // Stopping from the test rather than arming a `ttlSec` removes the race a clock would add, since the
  // grandchild has to EXIST before its parent ends for there to be an orphan at all.
  //
  // The root POLLS instead of parking, and that is a finding rather than a style choice: `finish()`
  // calls `emitHandoff()` and `stop()` does not, so a stopped child tells its parent NOTHING. With the
  // `{ final: "waiting" }` park this test used to have, the root was never woken by `mid` ending and sat
  // out the whole hang backstop (measured: 5m0s). `#armTtl` says a TTL-stopped child "can be read by its
  // parent ... the same shape as any other ending"; it cannot. Polling is what an agent must do today.
  const workdir = await Deno.makeTempDir({ prefix: "loom-orphan-" });
  const rollout = new Rollout({
    // Required, and INVISIBLE to the compiler here: this literal is cast `as any` (the fixture
    // provider does not implement `Provider`), so nothing checked it and the missing window only
    // surfaced as `Rollout`'s runtime refusal. Four of these existed; that is why the guard exists
    // as well as the type.
    maxContext: DEFAULT_MAX_CONTEXT,
    workdir,
    task: "ROOT: delegate",
    rolloutTtlSec: ttlFloor(30),
    provider: new RoutedProvider({
      "ROOT: delegate": [
        {
          tool: "repl_run",
          // procBudget 4, not the default: a sub-agent child needs 3 of its own (DEFAULT_SUB_BUDGET
          // since mounting a server costs a slot) plus this one's own repl, where the code worker this
          // used to spawn needed 1. That is a real consequence of dropping them.
          args: {
            code: `await startWorker.agent('mid', '.', 'KID: go', { procBudget: 4})`,
          },
        },
        {
          tool: "repl_run",
          args: {
            code: `${
              untilTerminal("mid", SETUP_HANG_MS)
            } return 'mid is ' + (await workers.mid.status())`,
          },
        },
        { final: "root done" },
      ],
      "KID: go": [
        {
          tool: "repl_run",
          args: {
            // Parks with no input coming, so it stays alive until its parent is stopped — which is
            // what this test needs a grandchild FOR. It used to be a long-sleeping code worker.
            // Unkeyed in the RoutedProvider, so it gets `[end]` — hands off once and PARKS, which
            // keeps it alive until its parent is stopped. That is what this test needs it for.
            code: `await startWorker.agent('slow', '.', 'wait for something', {})`,
          },
        },
        { tool: "repl_run", args: { code: "console.log('spent my budget next turn')" } },
      ],
    }),
    // deno-lint-ignore no-explicit-any
  } as any);
  try {
    const running = rollout.run();
    // The grandchild must be live before its parent ends — otherwise there is no orphan and the test
    // would pass by asserting nothing.
    const named = (n: string) => [...rollout.workers.values()].find((w) => w.name === n);
    await waitFor(() => named("slow") !== undefined && !named("slow")!.terminal, SETUP_HANG_MS);
    await named("mid")!.stop();
    const result = await running;
    assertEquals(result.timedOut, false, "must not need the wall clock to finish");
    // The root SAW the ending, by looking: the status a killed agent reaches is `stopped`, because a
    // kill is external. This is the assertion that would catch `stop()` leaving a worker non-terminal.
    assertStringIncludes(agentSaw(result.transcript), "mid is stopped");
    const mid = named("mid");
    const slow = named("slow");
    assert(mid?.terminal, `the sub-agent should be terminal, was ${mid?.status}`);
    assert(slow, "the parked grandchild should exist");
    assert(slow!.terminal, `an orphan must be stopped, was ${slow!.status}`);
    assertEquals(slow!.released, true, "and its process released");
  } finally {
    await rollout.close();
  }
});

Deno.test("e2e: a provider error parks a conversation instead of killing it", async () => {
  // The failure this reproduces: a 429 that outlived the retry budget marked the root
  // terminal, so the next thing typed came back "w-1 (root) is failed — it cannot be sent
  // to" and the whole session was lost to a transient rate limit.
  let calls = 0;
  const flaky: Provider = {
    attachmentLimits: TEST_LIMITS,
    generate: (_t, _s) => {
      calls++;
      if (calls === 1) throw new Error("bedrock 429: Too many requests");
      return Promise.resolve({ text: "recovered", toolCalls: [] });
    },
  };
  const workdir = await Deno.makeTempDir({ prefix: "loom-flaky-" });
  const handoffs: string[] = [];
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    workdir,
    task: "do a thing",
    provider: flaky,
    mode: "interactive", // a conversation: someone is there to retry
    onHandoff: (h) =>
      handoffs.push(h.blocks.map((b) => (b.type === "text" ? b.text : "")).join("")),
  });
  try {
    const root = rollout.start();
    // The error is handed off, and the worker survives it.
    await waitFor(() => handoffs.some((h) => h.includes("provider error")));
    assert(!root.terminal, "the root must NOT be terminal");
    assertEquals(root.status, "idle", "it should be parked/idle, awaiting input");

    // ...and "continue" actually works, with the transcript intact for a real retry.
    root.send("continue");
    await waitFor(() => handoffs.some((h) => h.includes("recovered")));
    assertEquals(calls, 2);
  } finally {
    await rollout.close();
  }
});

Deno.test("e2e: opening a conversation and quitting without typing is not an error", async () => {
  // Reported: `loom`, then Ctrl-D at the prompt →
  //   TypeError: Cannot read properties of undefined (reading 'steps')
  // `send()` starts the root lazily, so this only broke when nothing was ever sent. A rollout
  // that never started is a legitimate one with nothing in it.
  const workdir = await Deno.makeTempDir({ prefix: "loom-empty-" });
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    workdir,
    task: "",
    provider: new ScriptedProvider([{ final: "never asked" }]),
    mode: "interactive",
  });
  try {
    const result = rollout.result();
    assertEquals(result.steps, 0);
    assertEquals(result.transcript, []);
    assertEquals(result.finalText, "");
    assertEquals(result.exitCode, 0, "quitting without asking anything is not a failure");
  } finally {
    await rollout.close();
  }
});

Deno.test("e2e: Deno.makeTempFile() works in a repl, and lands outside the workdir", async () => {
  // It failed with `NotCapable: Requires write access to <TMP>` — the most ordinary scratch
  // idiom in Deno. Fixed with a per-run temp dir rather than by granting all of /tmp, so the
  // grant stays narrow and the OS still reclaims the space.
  const workdir = await Deno.makeTempDir({ prefix: "loom-tmp-e2e-" });
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    workdir,
    task: "make a temp file",
    provider: new ScriptedProvider([
      {
        tool: "repl_run",
        args: {
          code:
            `const f = await Deno.makeTempFile(); await Deno.writeTextFile(f, "x"); return "made " + f;`,
        },
      },
      { final: "done" },
    ]),
  });
  try {
    const seen = agentSaw((await rollout.run()).transcript);
    assertStringIncludes(seen, "made ");
    assert(!seen.includes("NotCapable"), `temp files must work now:\n${seen}`);
    // Not inside the workdir: scratch should not litter the repo.
    assert(!seen.includes(workdir), "a temp file must not land in the workdir");
  } finally {
    await rollout.close();
  }
});

Deno.test("e2e: the agent can open a SYSTEM skill, which lives outside the workdir", async () => {
  // A named root is a lie if the body cannot be read. The system tree is read WHERE IT LIES — under
  // the installation, not in the workdir — so the repl needs that directory granted, or the agent
  // sees the path in its prompt and gets NotCapable when it opens it. This is the test that fails if
  // `readAlso` forgets `libraryDir`.
  const workdir = await Deno.makeTempDir({ prefix: "loom-system-e2e-" });
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    workdir,
    task: "read the system skill",
    provider: new ScriptedProvider([
      {
        tool: "repl_run",
        args: {
          code:
            `const p = "${BUILTIN_DIR}reading-code/SKILL.md"; return (await Deno.readTextFile(p)).slice(0, 60);`,
        },
      },
      { final: "read it" },
    ]),
  });
  try {
    const res = await rollout.run();
    const system = String((res.transcript[0] as { content: string }).content);
    assertStringIncludes(system, "SKILL.md", "the root is named");
    // Individual skills ARE named now, which reverses what this line asserted until 2026-09-13. The
    // roots-only prompt was constant-length and never acted on: a mounted lister went uncalled in four
    // GAIA trials and a local repro. Length proportional to skill count is the price of being read.
    assertStringIncludes(system, "reading-code", "and every skill is listed, by name");
    const seen = agentSaw(res.transcript);
    assert(!seen.includes("NotCapable"), `a global skill must be readable:\n${seen}`);
    // The first 60 chars are the front matter, which is proof enough that the body opened.
    assertStringIncludes(seen, "name: reading-code");
  } finally {
    await rollout.close();
  }
});

Deno.test("e2e: the loop compacts when context passes the threshold", async () => {
  // Loop-triggered, not agent-triggered: the agent is never told compaction exists (no fifth
  // native verb yet), so the harness must do it or a long run dies at the context limit.
  const workdir = await Deno.makeTempDir({ prefix: "loom-compact-" });
  // `usage` in a scripted step drives the trigger with no real model.
  const big = { input: 200_000, output: 10 };
  const script = [];
  for (let i = 0; i < 6; i++) {
    script.push({
      tool: "repl_run",
      args: { code: `return "step ${i}"` },
      usage: big,
    });
  }
  script.push({ final: "done", usage: big });
  const rollout = new Rollout({
    workdir,
    // Padded, because a summary is only APPLIED when it is smaller than what it replaces
    // (`compact_test.ts` owns that rule). `usage` puts this run past the hard mark on its second
    // turn, when the head is one short message — so without the padding the first attempt is
    // correctly discarded and the assertion below reads as "compaction never ran".
    task: `do six things ${"x".repeat(4000)}`,
    provider: new ScriptedProvider(script),
    maxContext: 100_000,
  });
  try {
    const res = await rollout.run();
    const root = rollout.root!;
    const system = String((root.transcript[0] as { content: string }).content);
    assertStringIncludes(system, "code-mode agent", "the system prompt survived compaction");

    // The summary is in place, [loom]-prefixed, and names the archive.
    const second = root.transcript[1] as { content: { text: string }[] };
    const text = second.content.map((b) => b.text).join("");
    assertStringIncludes(text, "[loom]");
    assertStringIncludes(text, "Summary of what happened:");

    // The archive exists and holds real messages — nothing was discarded.
    const file = text.match(/(\S+compacted-[^\s]+\.jsonl)/)![1];
    const archived = (await Deno.readTextFile(file)).trim().split("\n").map((l) => JSON.parse(l));
    assert(archived.length >= 1, "the compacted messages are on disk");
    assert(archived.every((m) => m.role), "and they are whole messages");

    // No orphaned tool call survived the cut: every tool result still answers a call above it.
    const open = new Set<string>();
    for (const m of root.transcript as { tool_calls?: { id: string }[]; tool_call_id?: string }[]) {
      for (const c of m.tool_calls ?? []) open.add(c.id);
      if (m.tool_call_id) {
        assert(open.has(m.tool_call_id), `orphaned tool result ${m.tool_call_id}`);
      }
    }
    // And the run still finished normally.
    assertStringIncludes(res.finalText, "done");
  } finally {
    await rollout.close();
  }
});

Deno.test("e2e: no compaction while the run still fits its window", async () => {
  // What this test used to assert was the DEFECT: `maxContext` omitted meant "never compact", so a
  // rollout built by anything but the CLI died at the provider's context limit instead (audit item 9).
  // Omission is now a type error and 0 is refused by the constructor, so the run this test described
  // cannot be built at all.
  //
  // What survives is worth keeping, and it is the other half of the threshold: compaction fires on a
  // FRACTION of the window, so a run reporting a lot of tokens against a big enough window must leave
  // the transcript alone. 900k against 2M is 45%, well under SOFT (0.7) — and this is the assertion a
  // mutant that compacted unconditionally would fail.
  const workdir = await Deno.makeTempDir({ prefix: "loom-nocompact-" });
  const rollout = new Rollout({
    maxContext: 2_000_000,
    workdir,
    task: "one thing",
    provider: new ScriptedProvider([
      { tool: "repl_run", args: { code: `return "x"` }, usage: { input: 900_000, output: 1 } },
      { final: "done", usage: { input: 900_000, output: 1 } },
    ]),
  });
  try {
    await rollout.run();
    const text = JSON.stringify(rollout.root!.transcript);
    assert(!text.includes("Summary of what happened:"), "nothing should have been compacted");
  } finally {
    await rollout.close();
  }
});

Deno.test("e2e: a SUB-AGENT compacts too, with its own archive", async () => {
  // "Recursive, just like the main agent." Compaction lives in AgentWorker and every agent is one,
  // so this should already hold — but a shared setting that silently reaches only the root is an
  // easy mistake, and the archive path must not collide between workers.
  const workdir = await Deno.makeTempDir({ prefix: "loom-subcompact-" });
  const big = { input: 200_000, output: 10 };
  // One provider serves every worker, so it branches on what it is being asked, not on a counter.
  const provider: Provider = {
    attachmentLimits: TEST_LIMITS,
    generate: (messages) => {
      const all = JSON.stringify(messages);
      // The summariser's own call: return something SHORT, or the "smaller than what it replaces"
      // guard correctly refuses to apply it.
      if (all.includes("about to be replaced by your summary")) {
        return Promise.resolve({ text: "did some steps", toolCalls: [] });
      }
      const child = all.includes("SUBTASK");
      const turns = messages.filter((m) => m.role === "assistant").length;
      if (child) {
        // Enough turns to pass MIN_GROWTH, then stop.
        if (turns < 8) {
          return Promise.resolve({
            text: "",
            usage: big,
            toolCalls: [{
              id: `c${turns}`,
              name: "repl_run",
              arguments: { code: `return ${turns}` },
            }],
          });
        }
        return Promise.resolve({ text: "child done", toolCalls: [], usage: big });
      }
      if (turns === 0) {
        return Promise.resolve({
          text: "",
          usage: big,
          toolCalls: [{
            id: "spawn1",
            name: "repl_run",
            arguments: {
              code: `return await startWorker.agent("kid", ".", "SUBTASK: count things")`,
            },
          }],
        });
      }
      return Promise.resolve({ text: "root done", toolCalls: [], usage: big });
    },
  };
  const rollout = new Rollout({ workdir, task: "delegate", provider, maxContext: 100_000 });
  try {
    await rollout.run();
    const kid = [...rollout.workers.values()].find((w) => w.name === "kid") as AgentWorker;
    assert(kid, "the sub-agent was created");

    // Its transcript carries the summary, and the summary names ITS archive, not the root's.
    const text = JSON.stringify(kid.transcript);
    assertStringIncludes(text, "Summary of what happened:");
    assertStringIncludes(text, join("agents", "kid", "trace", "compacted-1.jsonl"));
    // The system prompt is still first — compaction never touches the cache anchor.
    assertEquals((kid.transcript[0] as { role: string }).role, "system");
    // And the archive is a real file, separate from any the root wrote.
    const file = text.match(/(\S+compacted-\d+\.jsonl)/)![1];
    assert((await Deno.readTextFile(file)).trim().length > 0);
  } finally {
    await rollout.close();
  }
});

// ── the four fixes from the efficiency review (loom-hq/docs/efficiency-2026-09-07.md) ─

Deno.test("e2e: a parse error names the agent's own code, with line numbers", async () => {
  // Measured failure: `sh('sh',['-c','…')` — one missing `]` — produced
  // `SyntaxError: Unexpected token ')'` with a stack pointing into js_repl.ts. The agent
  // re-sent the same broken line three times, because nothing said where to look or whose fault
  // it was. Three turns and their reasoning, for a bracket.
  const bad = "const a = 1;\nawait sh('sh',['-c','echo hi');\nreturn 'never';";
  const { rollout } = await run([js(bad), { final: "done" }]);
  const t = agentSaw(rollout.root!.transcript);
  assertStringIncludes(t, "SyntaxError");
  assertStringIncludes(t, "code YOU submitted", "it must say whose code is at fault");
  assertStringIncludes(t, "it never ran", "and that the repl is unchanged");
  // The source, numbered, so the missing bracket is locatable.
  assertStringIncludes(t, "2 | await sh('sh',['-c','echo hi');");
  assert(
    !t.includes("js_repl.ts"),
    "the harness stack is noise here — it made a parse error look like a loom bug",
  );
});

Deno.test("e2e: an unknown repl name is refused, not silently created", async () => {
  // Measured: eight repls in one session, seven used once or twice, and three execs that died on
  // `F is not defined` because a helper lived in another one. The prompt already warned that repls
  // share nothing; the fix is that a casual name cannot quietly produce an empty namespace.
  const { rollout } = await run([
    js("globalThis.F = () => 42;"),
    js("return String(F());", "scratch"), // a name never used before
    js("return 'main still works: ' + F();"),
    { final: "done" },
  ]);
  const meta = metaText(rollout.root!.transcript);
  assertStringIncludes(meta, "no repl named 'scratch'");
  assertStringIncludes(meta, "create: true", "the refusal must name the way through");
  assertStringIncludes(meta, "Variables are NOT shared", "and say why it is refusing");
  // The refusal must not disturb the repl that does exist.
  assertStringIncludes(agentSaw(rollout.root!.transcript), "main still works: 42");
});

Deno.test("e2e: create: true starts the second repl, and it shares nothing", async () => {
  const { rollout } = await run([
    js("globalThis.F = () => 42;"),
    js("globalThis.G = 1; return 'made it';", "scratch", true),
    // No `create` the second time — the name exists now, and asking to create it again is an error
    // (names are unique for the run). Reusing it is the plain call.
    js("return 'F here: ' + typeof F + ', G here: ' + typeof G;", "scratch"),
    { final: "done" },
  ]);
  const t = agentSaw(rollout.root!.transcript);
  assertStringIncludes(t, "made it", "an explicit create is honoured");
  // Same name again needs no create, and the isolation is the point of the warning.
  assertStringIncludes(t, "F here: undefined, G here: number");
});

Deno.test("e2e: a STOPPED named repl is refused without create, and says its variables are gone", async () => {
  // INVERTED on 2026-09-22 (Xiaohu's call), and the old assertion is the reason this one exists: a
  // stopped name used to be re-created silently, so `repl_run({name: 'work'})` meant either "continue
  // where I was" or "start over with nothing" depending on history the caller could not see. Now a
  // named repl is usable without `create` exactly while `repl_list` lists it.
  //
  // The refusal has to say WHICH, too: "gone" and "never existed" have different fixes, and only the
  // first one tells the agent that a helper it defined is unrecoverable.
  const { rollout } = await run([
    js("globalThis.X = 1; return 'set';", "work", true),
    { tool: "repl_stop", args: { name: "work" } },
    js("return 'after reset X is ' + typeof X;", "work"), // no create: true — refused now
    js("return 'restarted, X is ' + typeof X;", "work", true), // create: true — the way back
    { final: "done" },
  ]);
  const meta = metaText(rollout.root!.transcript);
  const t = agentSaw(rollout.root!.transcript);
  assertStringIncludes(meta, "repl:work is GONE");
  assertStringIncludes(meta, "create: true");
  assert(
    !meta.includes("no repl named 'work'"),
    "a name that HAD a process must not be reported as one that never existed",
  );
  // The exec never ran, so the namespace is untouched and nothing was spawned behind the refusal.
  assert(!t.includes("after reset X is"), `the refused exec must not have run: ${t}`);
  // And `create: true` is the documented way back, with the fresh namespace it implies.
  assertStringIncludes(t, "restarted, X is undefined");
});

Deno.test("e2e: wall clock is recorded, split into model and exec", async () => {
  // Without this, "why did that take 22 minutes" needs a token count and a separate latency probe.
  const { rollout } = await run([
    js("await new Promise((r) => setTimeout(r, 250));"),
    { final: "done" },
  ]);
  const u = rollout.root!.usage!;
  assert(u.execMs >= 200, `exec time should be counted, got ${u.execMs}ms`);
  assert(u.llmMs >= 0, "model time is a number even for the scripted provider");
  // And it must reach the summary a gym or a human reads.
  const d = rollout.root!.describe();
  assertEquals(typeof d.usage?.execMs, "number");
});

Deno.test("e2e: ending a turn with a child still running PARKS and is woken", async () => {
  // Measured on SWE-bench Verified: 13 of 89 turns polled the worker listing, 23 tailed a log, and it
  // created repls named `mon`, `poll` and `wait2` — roughly a third of the run hand-rolling a wait.
  // The harness already parks and wakes; the prompt just never said so. This pins the behaviour.
  const workdir = await Deno.makeTempDir({ prefix: "loom-park-" });
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    workdir,
    task: "ROOT: delegate",
    rolloutTtlSec: ttlFloor(30),
    provider: new RoutedProvider({
      "ROOT: delegate": [
        { tool: "repl_run", args: { code: `await startWorker.agent('t', '.', 'KID: work')` } },
        // No tool call, with a child still running: this must NOT end the episode.
        { final: "waiting for the child" },
        // Woken with its output, the agent answers for real.
        { final: "done: tests passed" },
      ],
      "KID: work": [{ final: "TESTS PASSED" }],
    }),
  });
  try {
    await rollout.run();
    const t = handoffText(rollout.root!.transcript);
    assertStringIncludes(t, "TESTS PASSED", "the child's report arrived after the empty turn");
    assertStringIncludes(t, "agent:t", "labelled with who spoke");
  } finally {
    await rollout.close();
  }
});
Deno.test("e2e: a purged worker's cost survives in totals()", async () => {
  // `purge` exists to free budget, so a long run drops children on purpose — and every token and
  // millisecond they spent used to vanish with the record. Measured on a SWE-bench trial: the log
  // directory held `w-4.log` while `meta.json` listed only w-1..w-3, so the reported cost of the
  // run was missing an entire worker. An agent tidying up must not be able to hide what it spent.
  const { rollout } = await run([
    js(
      `await startWorker.agent('helper', '.', 'say hi');
       return 'spawned';`,
    ),
    // The sub-agent's own script: one turn, then it finishes.
    { final: "hi from the helper" },
    js(`await stopWorker('helper'); return 'purged';`),
    { final: "done" },
  ], { procBudget: 6 });

  const t = rollout.totals();
  // The root plus the purged sub-agent: two workers with usage, even though one record is gone.
  assertEquals(rollout.workers.size, 1, "the sub-agent's record really was dropped");
  assert(t.workers >= 2, `totals should still count the purged worker, got ${t.workers}`);
  assert(t.turns >= 3, `its turns should still be counted, got ${t.turns}`);
});

Deno.test("e2e: sh() runs a command LINE and returns decoded text", async () => {
  // 67% of execs in a SWE-bench run shelled out, each spelling `new Deno.Command("sh", {args:
  // ["-c", cmd]})` and then decoding bytes by hand. Both parse errors in the whole benchmark were
  // in that shape — one a missing `]` inside `sh('sh',['-c','…')`. This removes the nesting.
  const { rollout } = await run([
    js(`const r = await sh("echo hello && echo oops >&2 && exit 3");
        return JSON.stringify({ code: r.code, out: r.stdout.trim(), err: r.stderr.trim() });`),
    { final: "done" },
  ]);
  const t = agentSaw(rollout.root!.transcript);
  assertStringIncludes(t, '"out":"hello"', "stdout arrives decoded, not as bytes");
  assertStringIncludes(t, '"err":"oops"', "stderr too");
  assertStringIncludes(t, '"code":3', "and the exit code is visible");
});

Deno.test("e2e: sh() is NOT DEFINED without run permission", async () => {
  // A verb the agent was not granted must not exist (AGENTS.md). The repl decides by querying the
  // permission itself, so the surface cannot drift from what the process can actually do.
  const { rollout } = await run([
    js(`return "sh is " + typeof sh;`),
    { final: "done" },
  ], { allowSh: false });
  assertStringIncludes(agentSaw(rollout.root!.transcript), "sh is undefined");
});

Deno.test("e2e: a live repl name cannot be re-created, a stopped one can", async () => {
  // Unique among the LIVING, not for the whole run. Run-wide was tried and forbade something real:
  // restarting under a name that had stopped. Two repls that held one name at different times are
  // told apart by where they sit in the transcript.
  const { result } = await run([
    js("x = 1; return 'first'", "build", true),
    js("return 'second'", "build", true), // still live — refused
    { tool: "repl_stop", args: { name: "build" } },
    js("return 'restarted: ' + typeof x", "build", true), // gone now — allowed, and empty
    { final: "done" },
  ]);
  const meta = metaText(result.transcript);
  assertStringIncludes(meta, "is already running");
  const seen = agentSaw(result.transcript);
  assertStringIncludes(
    seen,
    "restarted: undefined",
    "the name is free again, with a fresh namespace",
  );
});

Deno.test("e2e: every machine message is labelled kind:name", async () => {
  // One shape for all of them, and the kind is stated rather than left to be inferred from
  // punctuation. The worker id is gone: names are unique for the run, so it carried no information.
  // The exec must be PROMOTED to carry a header at all: a value that beats the wait is a tool
  // result, and a tool result has no `[loom]` line. The spawn inside it makes the queue actionable,
  // which is what promotes it at the 1s ceiling.
  const { result } = await run([
    js(`await startWorker.agent("scraper", ".", "say hi");
        await new Promise(r => setTimeout(r, 999));
        return 'mine';`),
    { final: "waiting" },
    { final: "done" },
  ], { procBudget: 8, replWaitMs: 333, rolloutTtlSec: 30 });
  const all = textOf(result.transcript, "user");
  assertStringIncludes(all, "[loom] repl:default", "own output, by repl name");
  assert(!/\[loom\] repl '/.test(all), "the quoted form is gone");
  assert(!/\(w\d+\)/.test(all), `no worker ids in a header: ${all.slice(0, 400)}`);
});

Deno.test("e2e: a skill listed in the prompt can be READ straight from its path", async () => {
  // The whole discovery path, end to end, through the interface the prompt actually offers.
  //
  // Two designs preceded this. A hand-written `## Here` list in the root duplicated every child's
  // description with nothing keeping the copies in step. A mounted lister fixed the duplication and
  // was then never called — measured zero times across four GAIA trials and a local repro.
  //
  // What is left has no verb of its own: the prompt carries the path, and the agent uses the `read`
  // it already has. This proves the path in the prompt is one a repl can actually open — the tree
  // lives outside the workdir, so it is also the read-grant check.
  const workdir = await Deno.makeTempDir({ prefix: "loom-read-e2e-" });
  const code = [
    `const body = await read(${JSON.stringify(BUILTIN_DIR + "web-research/SKILL.md")});`,
    'return "chars:" + body.length + " mentions-captcha:" + body.includes("CAPTCHA");',
  ].join("\n");
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    workdir,
    task: "find out what skills exist",
    provider: new ScriptedProvider([{ tool: "repl_run", args: { code } }, { final: "found them" }]),
  });
  try {
    const res = await rollout.run();
    const seen = agentSaw(res.transcript);
    assert(!seen.includes("NotCapable"), `the tree must be readable from the repl:\n${seen}`);
    // A real body, and the content is the skill's own rather than an empty file.
    assertMatch(seen, /chars:\d{3,} mentions-captcha:true/);
    // The listing in the prompt must name the very path the exec just opened.
    const system = String((res.transcript[0] as { content: string }).content);
    assertStringIncludes(system, `${BUILTIN_DIR}web-research/SKILL.md`);
  } finally {
    await rollout.close();
  }
});

Deno.test("e2e: loadTools() namespaces a file's exports, and re-reads it after an edit", async () => {
  // Why this is a global rather than left to `await import`. Two traps it spells once: a bare
  // specifier resolves against the SESSION module rather than the working directory, and Deno caches
  // by specifier — so an edited file re-imports as the old one, which is the "my fix did not take"
  // confusion. Both matter more now that a skill's own tools are code the agent wrote and will edit.
  const workdir = await Deno.makeTempDir({ prefix: "loom-load-" });
  await Deno.writeTextFile(`${workdir}/tool.ts`, "export const greet = () => 'first';");
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    workdir,
    task: "use the tool",
    provider: new ScriptedProvider([
      // Cwd-relative, and the exports land under the name given.
      {
        tool: "repl_run",
        args: { code: `await loadTools("t", "tool.ts"); return tools.t.greet();` },
      },
      {
        tool: "repl_run",
        args: {
          code: `await Deno.writeTextFile("tool.ts", "export const greet = () => 'second';");
                 await loadTools("t", "tool.ts"); return tools.t.greet();`,
        },
      },
      { final: "used it" },
    ]),
  });
  try {
    const seen = agentSaw((await rollout.run()).transcript);
    assertStringIncludes(seen, "first", "the exports are callable under their namespace");
    assertStringIncludes(seen, "second", "and an edited file loads again rather than being cached");
  } finally {
    await rollout.close();
  }
});

Deno.test("e2e: wait() returns as soon as a child reports, and does NOT hand off", async () => {
  // What `wait` is for. Ending the turn also waits, but the flush IS the handoff — so a sub-agent
  // with nothing to say would wake its parent to read nothing. `wait` keeps the turn open instead.
  const workdir = await Deno.makeTempDir({ prefix: "loom-wait-" });
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    workdir,
    task: "ROOT: delegate",
    rolloutTtlSec: ttlFloor(30),
    provider: new RoutedProvider({
      "ROOT: delegate": [
        { tool: "repl_run", args: { code: `await startWorker.agent('slow', '.', 'KID: work')` } },
        { tool: "wait", args: {} },
        { final: "the child finished" },
      ],
      // Takes a moment, so the wait is genuinely waiting when the report lands.
      "KID: work": [
        { tool: "repl_run", args: { code: `await new Promise((r) => setTimeout(r, 400))` } },
        { final: "child done" },
      ],
    }),
  });
  try {
    const res = await rollout.run();
    const meta = metaText(res.transcript);
    assertStringIncludes(meta, '"woke_for":"a message"', "it woke for the child, not the cap");
    const waited = Number(meta.match(/"waited_ms":(\d+)/)![1]);
    assert(waited < 20_000, `should not sit out the ten-minute cap: ${waited}ms`);
    assertStringIncludes(textOf(res.transcript, "user"), "agent:slow");
  } finally {
    await rollout.close();
  }
});
/**
 * The two orders a child's report and a parent's `wait` can come in, when the report is NOT waited for
 * live (tracking:wait-after-an-early-report). What decides it is where the report IS when `wait` starts:
 *
 *   still in the QUEUE (it landed during the provider call that produced the `wait`) -> it ends the wait
 *   at once, because `whenReady` looks at the queue before it parks;
 *   already DRAINED into the transcript (it landed during the previous tool-call turn) -> the model read
 *   it in the request that produced this `wait`, so `wait` is waiting for something ELSE and must not
 *   return for it, nor deliver it a second time.
 *
 * The scripted models here are blind, so the timing is forced by delaying their answers.
 */
function reportRace(rootWaitDelayMs: number, rootSteps: Record<string, unknown>[]): Provider {
  const routed = new RoutedProvider({
    "ROOT: delegate": [
      {
        tool: "repl_run",
        args: { code: "return await startWorker.agent('quick', '.', 'KID: work')" },
      },
      ...rootSteps,
      { final: "the child finished" },
    ],
    "KID: work": [{ final: "child done" }],
  });
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  return {
    attachmentLimits: TEST_LIMITS,
    // deno-lint-ignore no-explicit-any
    async generate(messages: any[]) {
      const kid = !JSON.stringify(messages).includes("ROOT: delegate");
      if (kid) await sleep(500); // reports ~500ms after the spawn: after the root's drain of that turn
      const turn = await routed.generate(messages);
      if (!kid && turn.toolCalls[0]?.name === "wait") await sleep(rootWaitDelayMs);
      return turn;
    },
  } as unknown as Provider;
}

/** Index of the root's `wait` call, and the indexes of the user messages carrying the kid's report. */
// deno-lint-ignore no-explicit-any
function positions(transcript: any[]) {
  const call = transcript.findIndex((m) =>
    m.role === "assistant" &&
    (m.tool_calls ?? []).some((c: { function: { name: string } }) => c.function.name === "wait")
  );
  const reports = transcript.flatMap((m, i) =>
    m.role === "user" && JSON.stringify(m.content).includes("[loom] agent:quick") ? [i] : []
  );
  return { call, reports };
}

Deno.test("e2e: a report QUEUED before wait() is called ends it at once, and is delivered once", async () => {
  // The root's `wait` is answered 1500ms after the spawn, the kid reports at ~500ms: queued, not yet drained.
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    workdir: await Deno.makeTempDir({ prefix: "loom-wait-queued-" }),
    task: "ROOT: delegate",
    rolloutTtlSec: ttlFloor(30),
    provider: reportRace(1500, [{ tool: "wait", args: { seconds: 10 } }]),
  });
  try {
    const { transcript } = await rollout.run();
    const { call, reports } = positions(transcript);
    assertEquals(reports.length, 1, "the report reaches the root exactly once");
    assert(reports[0] > call, "and it was still QUEUED when wait started, or this tested nothing");
    const meta = metaText(transcript);
    assertStringIncludes(meta, '"woke_for":"a message"');
    const waited = Number(meta.match(/"waited_ms":(\d+)/)![1]);
    assert(waited < 1000, "a message already queued must end the wait at once: " + waited + "ms");
  } finally {
    await rollout.close();
  }
});

Deno.test("e2e: a report already DELIVERED before wait() is called does not end it, and is not re-delivered", async () => {
  // The kid reports at ~500ms, during the root's 1s repl_run, so the drain after that turn puts it in the
  // transcript and the root's next request carries it. A model that then calls `wait` has read the report.
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    workdir: await Deno.makeTempDir({ prefix: "loom-wait-delivered-" }),
    task: "ROOT: delegate",
    rolloutTtlSec: ttlFloor(30),
    provider: reportRace(0, [
      {
        tool: "repl_run",
        args: { code: "await new Promise((r) => setTimeout(r, 1000)); return 1" },
      },
      { tool: "wait", args: { seconds: 1 } },
    ]),
  });
  try {
    const { transcript } = await rollout.run();
    const { call, reports } = positions(transcript);
    assertEquals(reports.length, 1, "the report reaches the root exactly once");
    assert(reports[0] < call, "and it was in the request that produced the wait");
    // Not a watermark: "something arrived since you last looked" would end this at once, for a report the
    // model has already read, and a parent waiting on a SECOND child would get nothing but spent turns.
    const meta = metaText(transcript);
    assertStringIncludes(meta, '"woke_for":"the timeout"', "wait is not a watermark");
    const waited = Number(meta.match(/"waited_ms":(\d+)/)![1]);
    assert(waited >= 900, "it ran to its 1s ceiling: " + waited + "ms");
  } finally {
    await rollout.close();
  }
});
Deno.test("e2e: a promoted exec's VALUE ends a wait — it is what the agent is waiting for", async () => {
  // The bug Xiaohu caught. I had `wait` ignore repl `output` on the same grounds as the exec-promotion
  // predicate ("it arrives with that exec's tool result anyway") — but an agent in `wait()` is
  // typically waiting on an exec that was already PROMOTED. Its tool result is spent, so its value has
  // nothing left to ride along with, and ignoring it left the very thing being waited for sitting in
  // the queue until the ten-minute cap.
  const { result } = await run([
    // The terminal child makes the queue actionable so the exec is promoted at 1s; the value then lands
    // at 2.5s, while the agent is inside wait(). A SHELL child — see `terminalChild` for why not an agent.
    js(`${terminalChild()}
        await new Promise(r => setTimeout(r, 999));
        return "the answer";`),
    { tool: "wait", args: { seconds: 30 } },
    { final: "got it" },
  ], { replWaitMs: 333, rolloutTtlSec: 30 });

  const meta = metaText(result.transcript);
  assertStringIncludes(meta, '"woke_for":"a message"');
  const waited = Number(meta.match(/"waited_ms":(\d+)/)![1]);
  assert(waited < 25_000, `it must not sit out the cap: ${waited}ms`);
  assertStringIncludes(agentSaw(result.transcript), "the answer");
});

Deno.test("e2e: a promoted exec FINISHING is an event, so a wait on a silent one ends", async () => {
  // Found while verifying the above, and it is the bigger half. A promoted exec stays in
  // `#outstanding` and its `resolve(true)` is a no-op — the caller was already answered with `false`.
  // So completion was silent: the tool result's "still running" was never retracted, and an agent
  // waiting on an exec that produced no output sat out the whole cap (measured: 15s of 15). Polling
  // `repl_list` was the only way to find out, which is the polling `wait` exists to remove.
  const { result } = await run([
    // Promoted at 1s, finishes at 3s, and never notifies.
    js(`${terminalChild()}
        await new Promise(r => setTimeout(r, 1000));`),
    { tool: "wait", args: { seconds: 30 } },
    { final: "done" },
  ], { replWaitMs: 333, rolloutTtlSec: 30 });

  const meta = metaText(result.transcript);
  assertStringIncludes(meta, '"woke_for":"a message"', "completion must wake the wait");
  const waited = Number(meta.match(/"waited_ms":(\d+)/)![1]);
  assert(waited < 20_000, `it must end when the exec ends, not at the cap: ${waited}ms`);
  assertStringIncludes(agentSaw(result.transcript), "exec finished");
});

// ── the value contract (loom-hq/docs/repl-value.md) ──────────────────────────────────

/**
 * A TTL expiry has to WAKE the parent, and bring the child's last words with it.
 *
 * Found by a sub-agent finishing the `ttlSec` work, and it is the reason this could not be left: `finish()`
 * calls `emitHandoff()` and `stop()` did not. That was invisible while `stop()` only meant teardown or an
 * explicit `purge()` — nobody is parked in either case. `ttlSec` makes `stop()` a ROUTINE ending, and then
 * the gap means a parent parked on a bounded child waits out `rolloutTtlSec` (an hour by default) for an
 * ending that already happened.
 *
 * `#armTtl`'s comment claimed the opposite: "the parent sees a terminal worker and can read its handoff,
 * which is the same shape as any other ending." This test is what makes that sentence true.
 *
 * **It is also the blocker for compaction-by-subagent**, which spawns a compactor under a clock and parks
 * on it. A silent expiry there is a parent parked forever with nothing to read.
 */
Deno.test("e2e: a ttlSec expiry HANDS OFF, so the parent learns of it without polling", async () => {
  const { result } = await run([
    // `untilTerminal` rather than a sleep, and rather than parking: the run otherwise ENDS before a 400ms
    // clock fires (measured: the whole rollout finished in 138ms), and a sleep long enough to cover it is
    // the flake these helpers exist to avoid. Polling inside the exec is deliberate instead of lucky.
    js(`await startWorker.agent("bounded", ".", "sit there", {ttlSec: 0.05});
        ${untilTerminal("bounded")}
        return "child ended"`),
    { final: "done" },
  ], { rolloutTtlSec: 40 });

  // A HANDOFF is the claim, not the status. `status()` would have reported `stopped` before this fix too —
  // by POLLING, which is exactly what `wait()` exists to remove. What was missing is the message.
  assertStringIncludes(
    handoffText(result.transcript),
    "bounded",
    "a stopped child must hand off; otherwise the parent can only discover the ending by polling",
  );
  assertStringIncludes(
    handoffText(result.transcript),
    "stopped",
    "and it carries the status that says a clock ended it, not that it chose to finish",
  );
});

Deno.test("e2e: a worker that ended on its own hands off ONCE, even when stopped afterwards", async () => {
  // The other half of the `stop()` handoff, and the half a mutation run found unguarded. `finish()` already
  // refuses a second handoff (`if (this.#terminal) return; // already gone; don't emit a second handoff`),
  // and `stop()` now has to refuse it for the same reason: teardown stops every worker, including ones that
  // already ended, and a parent must not be told the same ending twice.
  //
  // A SHELL child is the case that actually occurs — it is the one worker that still ends by itself, so it
  // reaches `exited` and is then stopped by `close()` at teardown.
  //
  // **WHAT THIS DOES NOT CATCH, measured rather than assumed.** Removing the `!wasTerminal` guard from
  // `stop()` leaves this test PASSING: teardown stops the worker after the rollout result has been
  // captured, so a second handoff never reaches this transcript. The guard is kept because it mirrors
  // `finish()`'s own ("already gone; don't emit a second handoff") and because an observable path may
  // exist later — not because this test proves it. What this DOES pin is "one ending, one report", which
  // is the property a future double-emit would violate somewhere visible.
  const { result } = await run([
    js(`await startWorker.shell("once", "echo done");
        ${untilTerminal("once")}
        return "ended"`),
    { final: "done" },
  ], { rolloutTtlSec: 30 });

  const handoffs = handoffText(result.transcript);
  // The TERMINAL handoff, not the name: a shell worker legitimately hands off TWICE — once carrying
  // output while it runs (`[loom] shell:once` plus its stdout) and once announcing the exit. Counting the
  // NAME conflates them, which is how the first version of this assertion failed with "saw 2".
  const count = handoffs.split("once exited").length - 1;
  assertEquals(
    count,
    1,
    `the ENDING must be reported exactly once, saw ${count} in: ${handoffs.slice(0, 300)}`,
  );
});

Deno.test("e2e: a repl that DIES is released — gone from repl_list, and its process slot comes back", async () => {
  // `procBudget: 1` IS the instrument: the root may hold exactly one repl, so a corpse left in the map
  // is indistinguishable from a live one to the budget and the next mount is refused with "process
  // budget exhausted". Before the release a crashed repl cost a slot for the rest of the session, and
  // `procs_free` — a number the agent makes decisions with — understated the truth from then on.
  const { result } = await run([
    js("gone = 'set in the first process'; return 'set'"),
    // The honest way into the death path: the harness never kills a repl except through `repl_stop`,
    // so a test that called `close()` would be testing the STOP path under another name.
    js("Deno.exit(7)"),
    { tool: "repl_list", args: {} },
    js("return 'second lives'", "second", true),
    { final: "ok" },
  ], { procBudget: 1, rolloutTtlSec: 30 });
  const saw = agentSaw(result.transcript);
  // The death itself was never the silent part.
  assertStringIncludes(saw, "repl died");
  // Released, so nothing is listed. A corpse used to appear here as `running: false` with an
  // `idle_for_sec` — exactly what a healthy quiet repl looks like.
  assertStringIncludes(saw, "no repls running");
  assert(!saw.includes('"name":"default"'), `a dead repl must not be listed: ${saw}`);
  // And the slot came back, which is the half that costs something.
  assertStringIncludes(saw, "second lives");
  assert(
    !saw.includes("process budget exhausted"),
    "the dead repl was still holding its process slot",
  );
});

Deno.test("e2e: a FRESH namespace under an old name says so in the reply; reuse does not", async () => {
  const { result } = await run([
    js("helper = () => 'first'; return 'defined'"),
    // Reuse, as the control: without it a mutant that always sets the field passes.
    js("return helper()"),
    { tool: "repl_stop", args: {} },
    js("return typeof helper"),
    { final: "ok" },
  ], { rolloutTtlSec: 30 });
  const saw = agentSaw(result.transcript);
  const meta = metaText(result.transcript);
  assertStringIncludes(saw, "first", "the second exec must REUSE the namespace");
  assertStringIncludes(saw, "undefined", "after a stop the namespace is fresh");
  assertStringIncludes(meta, "FRESH process");
  assertStringIncludes(meta, "variables set in it are gone");
  // EXACTLY once. The reuse exec must not claim a reset, and neither must the session's first exec —
  // `default` is a known name before anything has run, which is what makes this a question about
  // processes rather than about names.
  assertEquals(
    (meta.match(/FRESH process/g) ?? []).length,
    1,
    `only the post-stop exec may report a fresh namespace: ${meta}`,
  );
});

Deno.test("e2e: a named repl whose process DIED is refused on the same terms as a stopped one", async () => {
  // The rule does not care HOW a name stopped being live, which is the point of adopting it. A crash is
  // the case an agent cannot have noticed — it can happen between turns — so this refusal is also the
  // only place it can learn that the variables it is about to use are gone.
  const { result } = await run([
    js("keeper = 'in the first process'; return 'set'", "build", true),
    // No `create` needed here: 'build' is live, which is the other half of the rule.
    js("Deno.exit(9)", "build"),
    js("return 'RAN: ' + typeof keeper", "build"),
    { final: "done" },
  ], { rolloutTtlSec: 30 });
  const meta = metaText(result.transcript);
  const saw = agentSaw(result.transcript);
  assertStringIncludes(meta, "repl:build is GONE");
  assertStringIncludes(meta, "create: true");
  assert(!saw.includes("RAN:"), `the exec after the death must be refused, not run: ${saw}`);
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
