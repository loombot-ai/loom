// The JS repl program: one process, one persistent global scope. Its requests and events travel on a
// WebSocket to the harness's bridge (`js/wire.ts`), NOT on stdio: stdin carries only its init line — the
// bridge, its credentials and the attachment limits — read before any agent code runs, and stdout is plain output the harness logs
// (tracking:repl-protocol-shares-stdio). The loop runs only under `import.meta.main`.
//
// This backs an AGENT's Repl, and only an agent's. A `ShellWorker` (../worker/shell.ts) is a plain
// subprocess with nothing injected at all — no `workers`, no `tools`, no verbs, no value contract — which is
// what lets it run a program that has never heard of loom.
//
// The zod specifier is PINNED IN FULL rather than mapped through `deno.json`, because this file is
// spawned with no `--config`: its cwd is the agent's workdir, so a bare `"zod"` would resolve against
// whatever config happens to sit above that directory, or fail. `deno.json` pins the same exact version
// for the harness, and `tests/zod_test.ts` fails if the two ever disagree.
//
// The cache is always warm by the time this runs: the harness imports zod for the native tool schemas
// before it can spawn anything, so a repl denied network access never needs the registry.
// deno-lint-ignore no-import-prefix -- no config reaches this process; see above.
import { z } from "npm:zod@4.6.4";

import { OWN_GROUP, OwnedGroup } from "../proctree.ts";
import { GroupList } from "../cmdgroups.ts";
// The spawn RECORD (`../spawns.ts`) — the net for the paths that run no code at all. See the comment
// beside the `sh` spawn below for what it covers that the tree walk does not, and vice versa.
import { recordSpawn } from "../spawns.ts";
// The async scope an exec's body runs in — the ONE thing that can answer "which exec called me" when a
// body starts a command, since this loop runs several execs at once. `node:`-prefixed like any other
// builtin (`../shown.ts` imports `node:crypto` the same way) and it needs no permission.
import { AsyncLocalStorage } from "node:async_hooks";
// The verb specs are SHARED with the harness, which renders their signatures into the system prompt.
// See `verbspecs.ts` for why they cannot live in this file.
import {
  member,
  NATIVE_SPECS,
  renderLoomHelp,
  renderSpec,
  signature,
  spec,
  type ToolSpec,
} from "./verbspecs.ts";
import type { McpServerSpec } from "../mcp.ts";
import { makeSearch } from "../search.ts";
// TYPE-ONLY, so nothing from the harness is loaded into this process: the wire shape of one stdin worker,
// declared where the harness fills it in rather than copied here. A copy is how `kind` came to be
// declared on both sides and sent by neither (see `worker.ts`).
import { TERMINAL_STATUSES, type WorkerInfo } from "../worker/types.ts";

// The child-side modules of this program live in `js/` — everything in that folder runs HERE, in the
// spawned repl, and nothing in it is reachable from the harness. What stays in this file is what cannot
// leave it: the verbs that start and stop things, the mutable `catalogue` a push replaces, the globals
// they are bound into, their agent-facing specs, and the exec loop.
import { call, connect, emit } from "./js/wire.ts";
import { Attachment } from "./js/attachment.ts";
import { coercedSummary, type Coercion, encode, type Part, valueError } from "./js/value.ts";
import { attachHelp, help, specHelp } from "./js/help.ts";
import {
  buildTools,
  buildWorkers,
  kindOfWorker,
  loadedTools,
  stdinWorkers,
  whereItLogs,
  workerMeta,
} from "./js/namespaces.ts";
import { edit, onlyOptions, read } from "./js/fileverbs.ts";
import { syntaxReport } from "./js/syntax.ts";
import { compileBody } from "./js/compile.ts";

// ── tools and workers: what you LOAD, and what you START ──────────────────────
/**
 * `startWorker` — a NAMESPACE of three verbs, one per KIND of worker, beside the two globals that finish
 * the surface:
 *
 *   loadTools("pdf", "./tools/pdf.ts")              a local MODULE's exports, as tools.pdf.*
 *   startWorker.mcp("slack", "/path/to/slack-mcp")  an MCP SERVER, from a command
 *   startWorker.mcp("api", "https://host/mcp")      ...or a remote one, over HTTP
 *   startWorker.shell("tail", "tail -f build.log")  a long-lived COMMAND, which speaks in lines
 *   startWorker.agent("kid", dir, task)             a SUB-AGENT: a process with a model
 *   stopWorker("slack")                             stop one worker, whichever kind it is
 *
 * **TWO ROOTS, ON THE ONE BOUNDARY THE IMPLEMENTATION HAS.** `workers.*` holds supervised PROCESSES:
 * agent-scoped, killable, able to wake the agent, each costing a slot of the process budget. `tools.*`
 * holds code LOADED into this repl: repl-local by physics, silent, free, and dropped by name with
 * `unloadTools` — which drops the namespace and unloads no module. One namespace used to span both, and
 * every special case in it existed because of that — the measurements are in
 * `tracking:tools-and-workers-split`. The VERB now says which rules apply: you load code, you start
 * processes.
 *
 * **Two surfaces under `workers`, one address.** A server exposes TOOLS, so it arrives as
 * `workers.<name>.<tool>(…)`; a command and a sub-agent expose STDIN, so they arrive as
 * `workers.<name>.stdin(text)`. The distinction worth two shapes is not the kind, it is the TIMING: a tool
 * call returns a value in this turn, where a stdin worker answers whenever it answers — and that difference
 * is most of the cognitive load, so it does not want hiding.
 *
 * **An APP is not a fourth kind.** It is an MCP worker that renders a web UI, which is already how it works
 * (`tracking:loom-apps-as-mcp`), so a UI app lives at `workers.<name>` like any other and the word "app" is
 * reserved for the UI thing itself — which is what loombot's panel calls them.
 *
 * **The verbs are GLOBAL, which is what lets `workers` hold nothing but workers.** It is also what deleted
 * `RESERVED_TOOL_NAMES` and both of its enforcement sites. The old `tools.mount` was attached over the very
 * object that held the mounted namespaces, so every verb at that level was a name no server could take:
 * one called `mount` ran, held a child process, reported its tools and was unreachable, invisible to
 * `Object.keys` as well because the verb shadowing it did not enumerate. With no verb and no field on
 * either root, there is nothing left to shadow and a worker may be named `mount`.
 *
 * **A REPL is neither, and that is the sentence that makes the rest learnable.** `repl_run`, `repl_sh`,
 * `repl_stop`, `repl_list` and `wait` stay NATIVE, outside: a repl is the thing you start a worker FROM and
 * load tools INTO, and a verb that must work when a repl is wedged, gone, or not yet created cannot live
 * inside one.
 *
 * **Bare `startWorker(...)` STARTS NOTHING — but it does not fail with a bare TypeError either.** It is a
 * function whose only job is to refuse and NAME the three verbs, because an agent that learned an older
 * form will try it, and the error is the only teacher it gets. "startWorker is not a function" would be
 * true and useless: it says the name is wrong without saying what is right, which is the shape that once
 * made a run conclude MCP was unreachable and hand-roll its own client.
 *
 * The refusal is thrown BY THIS FUNCTION rather than appended as a `[loom] hint`, because agent code
 * routinely wraps a call in `try/catch` and returns `e.message` — a hint added by the exec wrapper is
 * lost exactly when the agent was being careful.
 *
 * `mcp` dispatches on `^https?://` instead of taking a fourth verb, because no COMMAND can begin with
 * those characters — a path starting `https://` is not a file anyone can execute — so the two cases are
 * disjoint by construction rather than by convention.
 */
function startRefused(name?: unknown, second?: unknown): never {
  // The likely intent is guessed from what was passed, so the message ends at the call the agent meant.
  // A second argument that looks like a module path means the agent wanted `loadTools` — the other
  // CATEGORY, and not a verb here at all, which is the redirection most worth getting right since nothing
  // under `startWorker` can load code.
  const n = typeof name === "string" ? JSON.stringify(name) : "name";
  const looksModule = typeof second === "string" && /[/\\]|\.(ts|js|mjs|tsx|jsx)$/.test(second);
  const guess = looksModule
    ? `loadTools(${n}, ${JSON.stringify(second)})`
    : `startWorker.mcp(${n}, "<command>")`;
  throw new Error(
    `startWorker is a NAMESPACE, not a function — say which KIND of worker you are starting: ` +
      `startWorker.mcp(name, command) for an MCP server (a command path, or an https:// url), ` +
      `startWorker.shell(name, cmd) for a long-lived command, or startWorker.agent(name, dir, task) ` +
      `for a sub-agent; stopWorker(name) ends one again. To load a local module as tools.<name>.*, ` +
      `which starts no process at all, that is loadTools(name, path). You probably want ${guess}. ` +
      `There is no declared set to start a server by name from: a library entry names the servers you ` +
      `have and what to spell.`,
  );
}

// The verbs hang off the refusal, so `startWorker.mcp` works, `startWorker(…)` explains itself, and
// `Object.keys(startWorker)` lists the three kinds of worker. `stopWorker` is deliberately NOT a fourth
// member: the caller of it holds a NAME and does not need to know which kind that name is, where a starter
// is holding the thing itself and always knows. `loadTools` is not a member either, for a stronger reason
// — it starts nothing, so a place under `startWorker` would misdescribe it.
const workerVerbs = Object.assign(startRefused, {
  mcp: startMcp,
  shell: startShell,
  agent: startAgent,
});

/**
 * Take the harness's word for which shell workers and sub-agents this AGENT has.
 *
 * **This is the whole of `tracking:agent-level-apps`.** Everything about these two kinds was already
 * agent-level — the process outlives the repl that started it, the name is unique across the agent, the
 * slot is the agent's, and the output and the exit notice reach the agent. The one repl-local thing was
 * this HANDLE, so a live worker of mine was unlistable, uncallable and unstoppable from any other repl of
 * mine: the stop verb answered `false` while the process kept running, and the name-clash refusal offered
 * advice that could not work from the repl reading it.
 *
 * The harness is AUTHORITATIVE, not merely additive — a name it no longer lists is forgotten here. That
 * is the same bug from the other direction: the no-argument sweep already crossed repls, so a sweep in
 * one repl left `workers.<name>` in another answering `Error: no such worker: w-7`. (The sweep is gone as
 * of `tracking:tools-and-workers-split`; a stop by name still crosses repls the same way.)
 *
 * A TERMINAL worker is still listed, deliberately: its record holds its name in the listing until it is
 * stopped, `status()` on the thing that just died is exactly what an agent asks, and `help(workers.<name>)`
 * still names the log folder where what it did can be read.
 *
 * LOADED TOOLS ARE ABSENT AND MUST BE. `tools.<name>` is JS objects in ONE process's memory: there is
 * nothing to send and nothing the far end could do with it. That is physics, not policy — and it is the
 * same fact that puts them in a root of their own.
 */
function syncStdinWorkers(list: WorkerInfo[]): void {
  const named = new Set(list.map((a) => a.name));
  for (const a of list) {
    workerMeta[a.name] = { kind: a.kind, id: a.id, logDir: a.logDir };
    // The OBJECT is kept if there is one: an agent may hold a reference taken before the push, and
    // `stdinWorker` looks the id up at CALL time anyway, so replacing it would gain nothing.
    stdinWorkers[a.name] ??= stdinWorker(a.name);
  }
  for (const name of Object.keys(stdinWorkers)) if (!named.has(name)) forgetStdinWorker(name);
}

// ── the two STDIN kinds of worker: a shell command, and a sub-agent ───────────
/**
 * Specs for the two members a shell or agent worker has. Named `workers.<name>.x` so the call site is
 * unambiguous.
 *
 * `stdin` said "Shell workers only" until 2026-09-22, and the implementation two files away says
 * otherwise: `bridge.ts` `/worker/stdin` dispatches ON THE WORKER — a ShellWorker gets `write`, an agent
 * gets `send`, which is a queued request. The prompt documented redirecting a sub-agent with this exact
 * verb while the SCHEMA denied it, and the schema is what gets read before a call. The cost of believing
 * it: kill the child and re-spawn, losing everything it had learned, where a message would have steered
 * it. `tests/worker_core_test.ts` now pins both halves.
 *
 * `status` is the LIVE half of what an agent knows about a worker, and the only one: `help` carries what is
 * static. It is what distinguished a sub-agent PARKED on a provider stall from one that had finished —
 * and therefore sending it a message rather than killing it and losing 41 turns.
 */
const WORKER_SPECS: ToolSpec[] = [
  spec(
    "workers.<name>.stdin",
    z.object({
      text: z.union([z.string(), z.array(z.unknown())]).describe(
        'a string, sent as-is (include the newline if it needs one) — or, to a SUB-AGENT, a list of strings and Attachments: ["fix this", await read(p)]',
      ),
    }).describe(
      "Send text to a worker's input, whichever of the two stdin kinds it is. A SHELL worker gets bytes on its REAL stdin pipe, which is what makes an interactive program (a language repl, a debugger) usable; a SUB-AGENT gets a new request in its input queue, picked up at its next turn boundary — so this is how you steer or rescue one instead of killing it and losing what it has learned. A sub-agent takes attachments too: the picture is in its next request, which saves it a round trip, NOT tokens — it enters its transcript either way. A SHELL worker refuses one, loudly. A missing file fails this call, and so does a send past --max-inline-imgs attachments.",
    ),
    { async: true, positional: ["text"] },
  ),
  spec(
    "workers.<name>.status",
    z.object({}).describe(
      "Its state right now: running, thinking, waiting, parked, idle, exited, failed or stopped. The one thing about a worker that changes every second, which is why it is a CALL and not part of help(workers).",
    ),
    { async: true },
  ),
];

/**
 * `workers.<name>` for a shell or an agent: the two things you can do to it, and no handle.
 *
 * The id is looked up through `workerMeta` at CALL time rather than closed over, so a worker whose record
 * has gone — stopped, or dropped after it finished — fails by naming the worker instead of quietly
 * addressing a stale one. A name may be reused once the worker holding it is gone, and this is what stops
 * the old object reaching the new worker.
 */
/**
 * What `stdin` and a task accept, as the wire's parts: a string, or a list of strings and Attachments.
 *
 * A string goes as ONE text part, exactly as written — `stdin("")` and a trailing newline included. A
 * list goes through `encode()`, the same contract as a repl's return, so `["look", await read(p)]` reads
 * `look\n[attachment 1]` with the file after it, whichever hop carries it. Narrower than a return on
 * purpose: a number or an object here is far likelier a mistake than a message.
 */
function sendParts(x: unknown, what: string): Part[] {
  if (typeof x === "string") return [{ type: "text", text: x }];
  if (Array.isArray(x) && x.every((e) => typeof e === "string" || e instanceof Attachment)) {
    return encode(x);
  }
  throw new TypeError(
    `${what} takes a string, or a list of strings and Attachments — e.g. ["fix this", await read(p)]`,
  );
}

function stdinWorker(name: string): Record<string, unknown> {
  const idOf = () => {
    const id = workerMeta[name]?.id;
    if (!id) {
      throw new Error(
        `workers.${name}: no worker of yours by that name — it was stopped, or its record was dropped. ` +
          `help(workers) lists what you have.`,
      );
    }
    return id;
  };
  const h = {
    stdin: async (text: string | (string | Attachment)[]) => {
      const parts = sendParts(text, `workers.${name}.stdin`);
      // Refused HERE, where the kind is known and the error lands at the call that made it. An image on a
      // pipe is bytes to a program that asked for text — a different feature (the design doc's §4).
      if (kindOfWorker(name) === "shell" && parts.some((p) => p.type === "attachment")) {
        throw new Error(
          `workers.${name} is a SHELL worker — its stdin is a pipe of text to a program, so it cannot ` +
            `take an attachment. Send the path as text instead.`,
        );
      }
      await call("/worker/stdin", { id: idOf(), parts });
    },
    status: () => call("/worker/status", { id: idOf() }).then((r) => r.status as string),
  };
  attachHelp(
    h,
    () =>
      `workers.${name} (${kindOfWorker(name)}): ${stdinMethods()}\n  ${whereItLogs(name)}\n  ` +
      `stopWorker(${JSON.stringify(name)}) stops it and frees its slot`,
  );
  for (const t of WORKER_SPECS) {
    // The spec's `name` is the DISPLAY form (`workers.<name>.stdin`), so the property key is its last
    // segment. Looking up the display name found nothing and silently left the method undocumented —
    // caught by the "every callable answers help" guard, which covers these too.
    const fn = (h as Record<string, unknown>)[t.name.split(".").pop()!];
    if (typeof fn === "function") attachHelp(fn as object, specHelp(() => t));
  }
  return h;
}

/**
 * What starting a STDIN worker reports: the surface it just created, in the shape the two tool kinds report
 * their signatures.
 *
 * **Every load and every start returns the surface it created, with no exceptions**, so the rule an agent
 * learns is "the call tells you what you can now do". The two tool kinds return signatures, which is the
 * fix for an agent inferring a tool's arguments from its NAME and getting them wrong; a shell worker and a
 * sub-agent have no tools to sign, so what there is to report is the stdin they answer on, that they will
 * speak again on their own, and where their output goes. Before this they returned a HANDLE — an object
 * whose id was the thing you had to keep, which is the mistake the name replaced.
 */
function stdinReport(name: string): string {
  const q = JSON.stringify(name);
  const how = kindOfWorker(name) === "agent"
    ? `workers.${name}.stdin(text) reaches it as a new request, picked up at its next turn boundary; it ` +
      `reports back on its own when it finishes or stops, so do not poll it.`
    : `every line it prints reaches you as a message, even while your turn is over; ` +
      `workers.${name}.stdin(text) reaches its real stdin pipe, and its stderr goes to its log only.`;
  return `workers.${name} (${kindOfWorker(name)}): ${stdinMethods()}\n  ${how}\n  ${
    whereItLogs(name)
  }\n  ` +
    `workers.${name}.status() is its live state; stopWorker(${q}) stops it and frees its slot. It keeps ` +
    `the run alive only while it speaks — after your answer the run waits two minutes of silence for it, ` +
    `then ends and stops it.`;
}

/** `stdin(text), status()` — the two methods WITH their shapes, rendered from WORKER_SPECS so this line and
 * the specs the model is shown cannot drift apart. A start used to report the bare names, which left
 * `stdin` as the one thing in a report whose call shape you had to go and ask `help` for. */
function stdinMethods(): string {
  return WORKER_SPECS.map((t) => signature(t).replace("workers.<name>.", "")).join(", ");
}

/** Record a spawned worker and report its surface. One place, so the two verbs cannot disagree about what
 * a start answers. */
function addStdinWorker(
  name: string,
  kind: "shell" | "agent",
  r: { id: string; logDir?: string; runsOn?: string },
): string {
  workerMeta[name] = { kind, id: r.id, logDir: r.logDir };
  stdinWorkers[name] = stdinWorker(name);
  g.workers = buildWorkers(catalogue, stdinWorkers, serverStatus);
  // A sub-agent's model and context budget, as the harness decided them at the spawn.
  return stdinReport(name) + (r.runsOn ? `\n  It ${r.runsOn}.` : "");
}
/**
 * `startWorker.shell(name, cmd)` — a long-lived COMMAND, whose every printed line becomes a message to me.
 *
 * The thing `sh` cannot do: `sh` runs inside an exec, so its output arrives once, with that exec's value,
 * and there is nothing left to address afterwards. A shell worker keeps speaking while I am parked (a
 * scheduler, a log tail, a build watcher) and can be driven — `workers.<name>.stdin(text)` reaches its
 * actual stdin pipe. Only stdout reaches me; stderr goes to its log only, so a program that natters on
 * stderr cannot flood my context. It costs one slot from the process budget and dies with
 * `stopWorker(name)`.
 *
 * No directory argument, unlike `agent(name, dir, task)`: it runs in my workdir, and a command LINE can
 * `cd` — which is how `sh` is used for the same need. A third positional would also sit where `agent`
 * puts its second, which is the kind of near-miss that costs a turn.
 */
async function startShell(name: string, cmd: string): Promise<string> {
  checkName("shell", name);
  if (typeof cmd !== "string" || !cmd) {
    throw new Error(
      `startWorker.shell(${
        JSON.stringify(name)
      }, cmd): a shell worker needs a command LINE — it runs in your ` +
        `workdir and may cd. For a sub-agent instead, startWorker.agent(name, dir, task).`,
    );
  }
  return addStdinWorker(name, "shell", await call("/worker/spawn", { kind: "shell", name, cmd }));
}

/**
 * `startWorker.agent(name, dir, task, opts?)` — a SUB-AGENT: a process with a model, which reports back on
 * its own when it finishes or stops.
 */
async function startAgent(
  name: string,
  dir: string,
  task: string | (string | Attachment)[],
  opts: {
    procBudget?: number;
    ttlSec?: number;
    loomDir?: string;
    provider?: string;
    maxContext?: number;
  } = {},
): Promise<string> {
  checkName("agent", name);
  const parts = sendParts(task, "startWorker.agent's task");
  // The declared spec IS the allow-list, and the spawn honours exactly these — every other field a child
  // gets (system, the wait timings) is INHERITED from this parent, not passed in; so are its provider and
  // context budget unless `provider` / `maxContext` name others, fixed at the spawn. A
  // silently-dropped `ttlSec` would have been the `read({start, end})` bug again: a plausible name, no
  // error, and a child running with a budget the caller thought it had set.
  onlyOptions("startWorker.agent", opts, [
    "procBudget",
    "ttlSec",
    "loomDir",
    "provider",
    "maxContext",
  ]);
  // `dir` all the way through — one word, so the snake-on-the-wire rule needs no second spelling.
  return addStdinWorker(
    name,
    "agent",
    await call("/worker/spawn", { kind: "agent", name, dir, task: parts, opts }),
  );
}

// deno-lint-ignore no-explicit-any
const g = globalThis as any;
// No stdin guard on `Deno.Command`: fd 0 of this process is a pipe at EOF once `connect()` has read the credentials off it, so a child that inherits
// it reads nothing — inheriting is harmless now, and an explicit `stdin: "inherit"` needs no mapping.

// **No alias for an old name.** Keeping one bound is tempting — models reach for a verb they half-remember.
// Deliberately not done: an alias means two names for one verb in every transcript and every doc, and a
// model that half-remembers gets a silent success rather than the one clear error that teaches it the
// name. `X is not defined` is a better outcome than a working call nobody meant to write.
g.read = read;
/** This agent's library roots as the init line gave them — `loom.libraries`, what `search(q, { in: loom.libraries })` searches. */
let libraryRootList: readonly string[] = Object.freeze([]);
g.search = makeSearch(Date.now);

/** The one `ps` invocation: the pid, its parent, and the whole command line. */
const PS_ARGS: string[] = ["-eo", "pid=,ppid=,command="];

/**
 * THE DIRECT CHILDREN of this process, live — `loom.processes`, one `ps`.
 *
 * The command line is asked for as well as the parent link because the parent link alone cannot answer
 * the question this exists for: a server or a browser started with `Deno.Command` whose pid was not kept
 * had NO way to be found again. Measured 2026-10-02 — a root agent cleaning up an orphaned headless
 * Chrome killed the pid its SUB-AGENT had started, and then had to tell the child.
 *
 * NOT `descendants()` (../proctree.ts): that walks a whole TREE, for a teardown that must kill deepest
 * first, and its reader carries pid/ppid only. The same `ps`, a different question.
 *
 * `-eo pid=,ppid=,command=` is POSIX and identical on macOS and Linux, and the `=` forms suppress the
 * header rows so nothing has to be skipped.
 *
 * SYNCHRONOUS (`outputSync`) because this is a VALUE: `loom.processes` is an array, not a promise to be
 * awaited and not a verb to be called. One `ps` — measured 2026-10-02 at 134 ms on this machine (~950
 * processes): 134 ms idle, and 296-328 ms with three agents and a test suite running. That is the whole
 * cost of the answer, which is why the help line says so.
 *
 * `[]`, never a throw: a repl with no `--allow-run` (`--no-repl-sh`) or a box with no `ps` has no answer
 * to give, and a fact that throws is worse than one that is empty.
 */
function directChildren(): { pid: number; command: string }[] {
  let text: string;
  try {
    const out = new Deno.Command("ps", { args: PS_ARGS, stdin: "null" }).outputSync();
    text = new TextDecoder().decode(out.stdout);
  } catch {
    return [];
  }
  // `ps` lists ITSELF, and while it runs it is one of OUR children — a phantom entry whose pid differs
  // on every read, which would make two reads of the same frozen object disagree. It is the one whose
  // argv is exactly this call, so it is excluded by that.
  const self = " " + PS_ARGS.join(" ");
  const found: { pid: number; command: string }[] = [];
  for (const line of text.split("\n")) {
    const cols = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!cols || Number(cols[2]) !== Deno.pid) continue;
    const command = cols[3].trimEnd();
    if (!command || command.endsWith(self)) continue;
    found.push({ pid: Number(cols[1]), command });
  }
  return found.sort((a, b) => a.pid - b.pid);
}

/**
 * `loom`: FACTS about this run, from the init line — read-only values, never verbs. Verbs stay top-level
 * (called constantly, and every skill spells them bare); a fact goes here, in one place `help(loom)` lists,
 * instead of a global of its own. Xiaohu's option (b), 2026-09-28 (tracking:open-decisions-2026-09-28, item 1),
 * which replaced a `LIBRARY` global. (An `in: "library"` keyword named the same roots until 2026-09-29; it was
 * dropped for this value — tracking:search-verb, "Can the keyword go?".)
 *
 *  - `libraries`: this agent's library roots (`libraryRoots` in ../library.ts, the ones its prompt names) —
 *    passed to `search` as `in: loom.libraries` (the root sentence's instruction), a frozen array.
 *  - `workdir`: the agent's workdir, absolute, as the harness spells it (not `Deno.cwd()`, which is its
 *    resolved spelling and moves with a `Deno.chdir`).
 *  - `tmpdir`: the RUN's scratch directory (`join(run, "tmp")` in ../session.ts), absolute — the same
 *    directory the child is handed as `TMPDIR`, and a DIFFERENT one after a session restart. Worth a field
 *    rather than a guess because it is the only place outside the workdir that `read()` reads a file
 *    back from: an agent that wrote one down was still reading that path after a restart, with nothing
 *    in `loom` to say a tmpdir is per-run. Falls back to `Deno.env.get("TMPDIR")`, which is the same
 *    directory whenever the harness set one ("" then says none was handed down).
 *  - `processes`: the DIRECT CHILDREN of this process, read LIVE — a GETTER, so `loom.processes` is a value
 *    and never a verb, and one `ps` per read. See `directChildren` above for why the walk is not reused.
 *
 * The object is frozen and the global non-writable and non-configurable, so neither can change all run.
 * The fields and their help lines are `LOOM_FACTS` in verbspecs.ts; a field is added only when it REPLACES
 * a way the fact already reaches the agent, not speculatively.
 */
export function bindLoom(
  hello: { library?: unknown; workdir?: unknown; tmpdir?: unknown; groupFile?: unknown },
): void {
  // The group file the harness will read when this repl dies (`commandGroups`).
  if (typeof hello.groupFile === "string" && hello.groupFile) {
    commandGroups = new GroupList(hello.groupFile);
  }
  const roots = hello.library;
  const list = Array.isArray(roots) ? roots.filter((r): r is string => typeof r === "string") : [];
  libraryRootList = Object.freeze([...list]);
  const facts = {
    libraries: libraryRootList,
    workdir: typeof hello.workdir === "string" && hello.workdir ? hello.workdir : Deno.cwd(),
    // The harness points the child's `TMPDIR` at this same directory (../repl/repl.ts sets both from one
    // `opts.tmpDir`), so the env is not a second opinion — it is what a repl built by hand, with no hello
    // field, has left. "" rather than the workdir: no scratch directory was handed down, and saying the
    // workdir is one would be a lie an agent could act on.
    tmpdir: typeof hello.tmpdir === "string" && hello.tmpdir
      ? hello.tmpdir
      : (Deno.env.get("TMPDIR") ?? ""),
    // A GETTER, so the answer is the children RIGHT NOW and the object can still be frozen: a plain field
    // would be the snapshot taken at bind time, which is the one answer that is useless.
    get processes(): { pid: number; command: string }[] {
      return directChildren();
    },
  };
  attachHelp(facts, renderLoomHelp);
  Object.defineProperty(g, "loom", {
    value: Object.freeze(facts),
    writable: false,
    enumerable: true,
    configurable: false,
  });
}
g.edit = edit;
g.help = help;
let catalogue: ToolSpec[] = [];
// TWO ROOTS: processes this agent owns, and code this repl has loaded. Both are built through a function
// so that `attachHelp` runs over the root and over every namespace in it, in one place.
g.workers = buildWorkers(catalogue);
g.tools = buildTools(loadedTools);
// The three worker verbs, the one that stops a worker and the one that loads code are GLOBALS, like `read`
// and `help` — which is what leaves each root holding nothing but its own contents, and
// `RESERVED_TOOL_NAMES` with nothing to guard.
g.startWorker = workerVerbs;
g.stopWorker = stopWorker;
g.loadTools = loadTools;
g.unloadTools = unloadTools;

// ── the value of a command nobody held ────────────────────────────────────────
/**
 * A body that starts an `sh()` and does not wait for it used to run to completion with its value
 * dropped: the side effects land (the file is written) and the result reaches nobody, so an agent that
 * said "the check is running" was right about the world and wrong about ever hearing back.
 *
 * THE LANGUAGE FACT THIS RESTS ON, measured 2026-10-12 on Deno 2.9.7 / V8 15.0 and not assumed:
 * `await` on a NATIVE promise never touches `.then`. An own `then` property on a Promise instance is
 * NOT called by `await p`, by `Promise.all([p])` or by `return p` from an async function — all three
 * reach the awaiting machinery's internal PerformPromiseThen, which reads the promise's slots
 * directly. A native promise therefore cannot be watched for a claim, and `sh()` hands back a SUBCLASS
 * instead: `await` on it takes the thenable path, which does call ours. Measured on that subclass:
 * await, `Promise.all`, `return` from an async function and `.catch` all mark the claim; a bare
 * `const r = sh(...)` does not. The price is two extra microtask turns on the await path (measured
 * 1 to 3), which nothing here can observe.
 *
 * So `claimed` means what the word says — SOMETHING attached to the promise — and the decision is
 * taken when the promise SETTLES, not when the body returns. A dropped command that finishes mid-body
 * is delivered the moment it finishes; one still running when the body returns is named in the tool
 * result (`[meta] background`) and delivered later. Either way the value arrives as a
 * `[loom] repl:<name>` message, on the channel a promoted exec's value already uses.
 *
 * Nothing is invented beyond that. The language exposes no "is anybody holding me" for a promise we
 * did not create, so this covers `sh` and only `sh`; everything else still open is COUNTED and
 * REPORTED instead (`openResources`), and a hand-rolled promise is left exactly as it was.
 *
 * What this deliberately does not promise: a promise CLAIMED after its body returned — stored in a
 * global and awaited by a later exec — can already have been delivered as a message, so that one value
 * arrives twice. Rare, harmless, and the alternative is not delivering it at all.
 */

/** The exec whose async scope a call was made in — see `exec()`, which is the only thing that sets
 * it, and `sh()`, which is the only thing that reads it.
 *
 * IT CARRIES THE EXEC'S OWN ENVIRONMENT (`env`): the PII values the call named (`pii` on `repl_run`), each
 * as `LOOM_PI_<name>`, and `LOOM_PI`. Scoped HERE rather than written into the process's `Deno.env`:
 * several execs of one repl run at once, and a process-global variable would cross between them and outlive
 * the call that named it. */
const execScope = new AsyncLocalStorage<{ id: string; env: Record<string, string> }>();

/** The environment of the exec this code runs under (empty outside one). */
function scopeEnv(): Record<string, string> {
  return execScope.getStore()?.env ?? {};
}

// **`Deno.env` READS THE EXEC'S OWN ENVIRONMENT FIRST** (`execScope` above) - `get`, `has` and `toObject`,
// so the ways a body asks about an environment agree with each other, and it costs the body nothing to stay
// the way it was written. The whole object is a Proxy over the real one (its `Deno.env` property is writable
// and configurable - measured on this Deno): `set` and `delete` are the REAL environment's (a `get` of a
// name the exec's env has still answers the exec's value first), and outside any exec the store is empty, so
// it is the real one. The overlay lasts for the length of one exec's async scope.
{
  const real = Deno.env;
  const overlay = new Proxy(real, {
    get(t, p) {
      if (p === "get") {
        return (k: string) => {
          const own = scopeEnv();
          return Object.prototype.hasOwnProperty.call(own, k) ? own[k] : t.get(k);
        };
      }
      if (p === "has") {
        return (k: string) => Object.prototype.hasOwnProperty.call(scopeEnv(), k) || t.has(k);
      }
      if (p === "toObject") {
        return () => ({ ...t.toObject(), ...scopeEnv() });
      }
      const v = Reflect.get(t, p, t);
      return typeof v === "function" ? v.bind(t) : v;
    },
  });
  Object.defineProperty(Deno, "env", { value: overlay, configurable: true, writable: true });
}

/** The value `sh()` resolves with. Named because the wrapper and the entry both carry it. */
type ShResult = { code: number; stdout: string; stderr: string; timedOut?: boolean };

/**
 * One `sh` while it is still anybody's to claim. An entry leaves the set the moment it settles, so
 * the set holds live work and nothing else.
 */
interface Background {
  /**
   * The exec whose async scope started this, or undefined when the event loop called the code that
   * did — a `Deno.serve` handler, say. Unowned work is still delivered; it only cannot be named in a
   * tool result, because there is no result left to name it in.
   */
  exec?: string;
  /** The command as written, so the message carrying its value can say which command it was. */
  cmd: string;
  /** The one line `ps` would show — what a tool result and a person can both match on. */
  name: string;
  startedAt: number;
  /** The PLAIN promise. Every handler of OURS attaches here: attaching to the wrapper is a claim. */
  inner: Promise<ShResult>;
  /** Something attached to the wrapper. See the section comment. */
  claimed: boolean;
  /**
   * Resources this command holds while it runs — its two pipes and the process itself, recorded at
   * spawn. Excluded from the report at settle, which is about what NOBODY holds. Empty when this
   * runtime has no resource table.
   */
  held: number[];
}

/**
 * Every `sh` that is still anybody's to claim.
 *
 * A `Set` of records rather than a Map by name: the same command may be running twice, and each of
 * them is its own value to deliver.
 */
const background = new Set<Background>();

/**
 * The wrapper `sh()` hands back, and the whole claim mechanism.
 *
 * `Symbol.species` is `Promise` ON PURPOSE: every promise derived from this one — `then`, `catch`,
 * `finally` — is a plain native one, so a chain of them never grows a second wrapper. (Left as `this`
 * it would also have been wrong in a way that only shows at runtime: a derived promise is made with
 * `new this.constructor(executor)`, and this constructor takes two arguments.)
 */
class Held extends Promise<ShResult> {
  static override get [Symbol.species](): PromiseConstructor {
    return Promise;
  }
  #claim: () => void = () => {};
  constructor(inner: Promise<ShResult>, claim: () => void) {
    // The executor runs INSIDE `super`, before `this` exists, so the callback is captured by the
    // closure and read back into the field afterwards.
    let mark: () => void = () => {};
    super((resolve, reject) => {
      mark = claim;
      inner.then(resolve, reject);
    });
    this.#claim = () => mark();
  }
  /** The one place a claim shows: whatever a body does to the promise, it does through here. */
  override then<T = ShResult, U = never>(
    onfulfilled?: ((value: ShResult) => T | PromiseLike<T>) | null,
    onrejected?: ((reason: unknown) => U | PromiseLike<U>) | null,
  ): Promise<T | U> {
    this.#claim();
    return super.then(onfulfilled, onrejected);
  }
}

/**
 * This runtime's resource table — rid to name — or null when it has none.
 *
 * `Deno.resources()` was REMOVED in Deno 2 and nothing public replaced it (measured 2026-10-12 on
 * 2.9.7: `Deno.resources is not a function`), so it is read through `Deno.internal.core`, which the
 * same measurement found still holding it: a fresh repl shows {0:stdin, 1:stdout, 2:stderr,
 * 4:serverWebSocket}, and `Deno.serve`, `Deno.listen`, an open file and a running child add "http",
 * "tcpListener", "fsFile" and "child"/"childStdout"/"childStderr". A runtime that has moved on
 * returns null and the report simply does not happen: a count nobody can take must not be invented.
 */
function resourceTable(): Record<string, string> | null {
  try {
    // `Deno.internal` is the SYMBOL Deno hangs its private namespace off, so it is read as a value and
    // then used AS A KEY. The string key of the same name is a different property, and it is undefined
    // — silently, which is how a first version of this returned null on every call. Measured 2026-10-12.
    // deno-lint-ignore no-explicit-any
    const internal = (Deno as any).internal;
    // deno-lint-ignore no-explicit-any
    const core = (Deno as any)[internal]?.core;
    return typeof core?.resources === "function" ? core.resources() : null;
  } catch {
    return null;
  }
}

/**
 * The rids a spawn just took: the child's two pipes and the process handle itself.
 *
 * Read AROUND the spawn rather than guessed from names, so a command of the agent's own is not
 * mistaken for one of ours. Unavailable table, empty list — which excludes nothing, the safe
 * direction: it can over-report a resource, never hide one.
 *
 * An op call and two object literals, measured 2026-10-12 at 1.2µs each, against a spawn that costs
 * milliseconds: the report can afford to be exact.
 */
function newRids(before: Record<string, string> | null): number[] {
  if (!before) return [];
  const now = resourceTable();
  if (!now) return [];
  return Object.keys(now).filter((rid) => !(rid in before)).map(Number);
}

/**
 * The table as the LAST report left it, or null while this runtime has none. See `openResources`.
 */
let knownResources: Record<string, string> | null = null;

/**
 * What this repl is holding that is NOT a promise — a `Deno.serve`, an open socket, a file handle
 * somebody left open — as it stands after an exec.
 *
 * A count is all that can be said about these: no promise is waiting to resolve, so no value will
 * ever arrive from one, and the honest report is "N are still open" plus where to look.
 *
 * Relative to the last report and not to the repl's start, deliberately: a listener left open is news
 * ONCE, where a baseline that never moves makes every later exec's result carry the same sentence —
 * a per-result cost for a fact already told. Anything still there and still unreported is caught the
 * next time something IS reported, because the baseline only ever moves FORWARD to what was visible.
 *
 * Our own running commands are excluded BY RID (`held`), not by name: their pipes are open at this
 * very instant, they are already named as `background`, and the [meta] line would otherwise announce
 * that something nobody holds will never speak — about the one thing that will.
 */
function openResources(): string[] | undefined {
  const now = resourceTable();
  if (!knownResources) {
    knownResources = now;
    return undefined;
  }
  if (!now) return undefined;
  const mine = new Set<number>();
  for (const entry of background) for (const rid of entry.held) mine.add(rid);
  const visible: Record<string, string> = {};
  for (const [rid, name] of Object.entries(now)) if (!mine.has(Number(rid))) visible[rid] = name;
  // BY NAME, not by rid: Deno hands a freed rid to the next thing it opens, so a rid the last table
  // had can now be a resource nobody has seen, and a rid-keyed diff would call it old.
  const seen = new Map<string, number>();
  for (const name of Object.values(knownResources)) seen.set(name, (seen.get(name) ?? 0) + 1);
  const extras: string[] = [];
  for (const name of Object.values(visible)) {
    const n = seen.get(name) ?? 0;
    if (n > 0) seen.set(name, n - 1);
    else extras.push(name);
  }
  knownResources = visible;
  return extras.length ? extras : undefined;
}

/**
 * A value nobody claimed, as a message.
 *
 * It leaves on the SAME channel a promoted exec's value uses — `{event: background}` is written to the
 * harness's output buffer, which flushes to `onOutput` and becomes a `[loom] repl:<name>` message — so
 * nothing new has to exist for it to reach the agent, and it arrives in order with everything else
 * this repl is saying.
 *
 * The header names the command, because a bare {"code":0,...} arriving out of context is a riddle: the
 * body that started it returned something else, one or twenty minutes ago.
 */
function deliver(entry: Background, value: ShResult | undefined, error: unknown): void {
  const secs = ((Date.now() - entry.startedAt) / 1000).toFixed(1);
  const which = "sh(" + JSON.stringify(entry.cmd) + ") finished in " + secs + "s";
  const parts: Part[] = [{
    type: "text",
    text: which +
      (error === undefined
        ? ", with nobody waiting for it. Its value:\n"
        : ", and it FAILED — nobody was waiting for that either:\n"),
  }];
  if (error === undefined) {
    try {
      const coerced: Coercion[] = [];
      parts.push(...encode(value, coerced));
      // No [meta] travels with a message, so the conversions are said in it, on the value's last line.
      const said = coercedSummary(coerced);
      if (said) parts.push({ type: "text", text: "\n[loom] coerced: " + said + "\n" });
    } catch (e) {
      // The value is undeliverable — the same refusal a RETURNED value gets, and for the same reason:
      // the code already ran, so re-running it is not an answer.
      parts.push({ type: "text", text: valueError(e) + "\n" });
    }
  } else {
    parts.push({
      type: "text",
      text: (error instanceof Error ? (error.stack ?? error.message) : String(error)) + "\n",
    });
  }
  emit({ event: "background", parts });
}

/**
 * `sh()`, wrapped: registered while it runs, delivered if nobody ever claims it.
 *
 * The claim is watched on the INNER promise — a handler attached to the wrapper would be the claim
 * this exists to detect — and settling is the decision point, so a command that resolves before the
 * body returns is delivered then, not later.
 *
 * No rejection can go unhandled: the wrapper gets a rejection handler of its own below, because a
 * dropped command whose SPAWN failed would otherwise end the process, taking the value the body
 * returned with it. The failure is delivered as a message instead, which is more use than a death.
 */
function startBackground(cmd: string, opts: { killAfterSec?: number }): Promise<ShResult> {
  // AROUND the call: an async function runs to its first `await` before returning, and the spawn is
  // before it.
  const before = resourceTable();
  const inner = runSh(cmd, opts);
  // `cmd` is a string on every honest call, and these two are the only places it is TOUCHED before the
  // command runs. Stringified once, here, because `spawnMarker` and the delivery both assume text: a
  // non-string would otherwise throw out of THIS function, synchronously, leaving the rejected promise
  // nobody holds — the very shape the rest of this section exists to remove.
  const text = typeof cmd === "string" ? cmd : String(cmd);
  const entry: Background = {
    exec: execScope.getStore()?.id,
    cmd: text,
    name: spawnMarker(text) || text.trim(),
    startedAt: Date.now(),
    inner,
    claimed: false,
    held: newRids(before),
  };
  const held = new Held(inner, () => {
    entry.claimed = true;
  });
  // The handler that keeps a failed spawn from ending this process. `Promise.prototype.then` rather
  // than `.catch`, so it is not a claim.
  Promise.prototype.then.call(held, undefined, () => {});
  background.add(entry);
  inner.then(
    (value) => {
      background.delete(entry);
      if (!entry.claimed) deliver(entry, value, undefined);
    },
    (error) => {
      background.delete(entry);
      if (!entry.claimed) deliver(entry, undefined, error);
    },
  );
  return held;
}

/**
 * The exec is over: what it started and nobody claimed is now ours to deliver.
 *
 * Two things are reported, and they are not the same KIND of thing:
 *
 *   - `background` — the commands still RUNNING at this moment. Their values WILL arrive, as messages
 *     of their own, and naming them is what lets the tool result say "you can go and do something
 *     else" rather than leaving the agent to wait for a result this call will never carry.
 *   - `resources` — what the repl is holding that is not a promise at all (`Deno.serve`, a socket, a
 *     file handle). No value is coming from any of them, ever, so a count is the whole of what can be
 *     said.
 *
 * A claimed entry is dropped here rather than named: its value already has an owner, and the claim is
 * that owner's business.
 */
function settleWork(exec: string): { background: string[]; resources?: string[] } {
  const running: string[] = [];
  for (const entry of background) {
    if (entry.exec !== exec) continue;
    if (entry.claimed) background.delete(entry);
    else running.push(entry.name);
  }
  const resources = openResources();
  return { background: running, ...(resources ? { resources } : {}) };
}

// A shell command line, decoded. `await sh("cd /testbed && pytest -x")`.
//
// Measured need: 67% of execs in a SWE-bench run shelled out, every one of them spelling
// `new Deno.Command("sh", {args: ["-c", cmd]})` and then `new TextDecoder().decode(p.stdout)`.
// Both parse errors in the whole benchmark live in that shape — one was a missing `]` inside
// `sh('sh',['-c','…')`, which is the nested array-inside-quotes this removes. The agent had already
// written its own `sh` helper in an earlier session, and then hit `sh is not defined` because it had
// defined it in a different repl; a global cannot have that problem.
//
// `killAfterSec` was called `timeout` until 2026-09-21, and the rename has a measured reason: the agent that
// BUILT the option then passed `{timeout: 1800000}` to an 8-minute gate believing it controlled how long it
// would WAIT for a result. It does not — it is a kill timer, and delivery is decided by promotion
// (`REPL_WAIT_MS`, `REPL_MAX_WAIT_MS`), a different mechanism with different constants. A value NOBODY
// waits for is decided by neither: it is delivered the moment it settles, as a message (see the section above). A name that misleads
// someone who has just read the implementation is a bad name. `killAfterSec` cannot be read as "hand me the
// result after N seconds". SECONDS, not ms, because every duration the agent CHOOSES is already seconds —
// `wait(seconds)` bounds a wait and `ttlSec` bounds a child, so `killAfterSec` bounds a command with the
// same word for the same idea. A `killAfterMs` would have been the only millisecond value an agent passes.
// Fractions work, and are used: `ttlSec: 0.05` is established precedent for a sub-second bound in tests.
//
// `killAfterSec` is milliseconds, and **opt-in with no default**: the failure it prevents is real (a run
// hung for twenty minutes on a command waiting for stdin nobody was going to close), but a default
// would have to be either short enough to kill a legitimate `pytest` run or long enough not to help.
// The agent reached for the `timeout` BINARY, which does not exist on macOS, and the guard silently
// did nothing — so the portable spelling belongs here, where it is spelled once and correctly.
//
// **`await` IS OPTIONAL IN EXACTLY ONE PLACE — the `return` — and nowhere else.** The exec awaits a returned
// promise, so `return sh("x")` works and looks like a licence to drop `await` generally. It is not:
//
//     return sh("echo hi")                  -> {"code":0,"stdout":"hi\n",...}   works
//     const r = sh("echo hi"); return r.stdout   -> NOTHING from this call. `r` is a Promise, and its
//                                                  value arrives later as a message of its own
//     const r = sh("echo hi"); return typeof r   -> "object", not the result
//
// The second form is still the common one and still answers its own call with nothing — `undefined` is not an
// error, so the turn returns no value and the agent is not told why. What changed on 2026-10-12 is only that
// the value is no longer THROWN AWAY: it arrives as a message when it does (the section above). Which is why
// the system prompt's examples all keep the `await`: a wrong general rule that costs a whole turn is worse
// than six characters of ceremony, and a value that arrives out of position still costs a round trip.
//// A timeout **returns** rather than throws, with `timedOut: true` and whatever was printed before
// the kill. A throw would discard exactly the output that says where the command got stuck, and the
// agent would have to wrap every call in a try/catch to read it.
//
// Not a sandbox hole: it can do nothing `Deno.Command` could not, which is why it is defined ONLY
// when run permission was actually granted — a verb the agent was not given must not exist.
//
// **NO `cwd` OPTION, deliberately.** `main.ts` makes the same argument for the workdir itself: a caller that
// wants a different directory chdirs, and every caller can — `cd X && cmd` inside the command, or
// `Deno.chdir()` in the repl, which PERSISTS across calls and which a spawned child then inherits. A `cwd`
// argument would be a third notion of "where" that can disagree with the other two, with no precedence
// anyone could state. Xiaohu's call, after we checked the alternatives actually work:
//
//     sh("cd /usr && pwd")            -> /usr
//     Deno.chdir("sub"); sh("pwd")    -> .../sub, and still .../sub next turn
//
// `killAfterSec` stays and `env` is GONE, and the old comment here claimed both had "no other spelling", which
// was false for `env`. `FOO=bar cmd` is the other spelling, and it is the one agents actually reach for:
// measured over 118 eval traces, 1 used `{env}` — for `{PYTHONPATH: "/testbed"}`, which needs no escaping at
// all — while 3 wrote it inline. The escaping argument that justifies `repl_sh` does not transfer to a value
// nobody had trouble quoting. A timeout genuinely cannot be expressed in the command: the `timeout` BINARY
// does not exist on macOS, which is the bug that put this parameter here.
function sh(cmd: string, opts: { killAfterSec?: number } = {}): Promise<ShResult> {
  return startBackground(cmd, opts);
}

/**
 * THE BOUNDED `sh()` CALLS STILL IN FLIGHT — `sh(cmd, { killAfterSec })` — kept in the repl's GROUP FILE
 * (`../cmdgroups.ts`), the one holder of the list.
 *
 * A bounded call runs in a process group of its OWN for as long as it is in flight (`runSh` below), so it
 * does not die with this repl's group, and something must remember it. The harness reads the file once the
 * repl is dead, whichever way it died (`../repl/proc.ts` `#watch`), and a harness that was SIGKILLed instead
 * closes the socket, on which this repl kills the list itself before it exits (`connect` below). The append
 * is synchronous for that reason — a body that never yields, or a
 * `Deno.exit` in the same tick, cannot come between a spawn and its entry. A plain `sh(cmd)` is never
 * listed: it stays in the repl's group and dies with it. `bindLoom` replaces this with the file the
 * harness named; a repl built by hand keeps it in memory.
 */
let commandGroups = new GroupList(undefined);

/**
 * `sh`, for real. Separate from the verb above because an `async` function hands back a promise the
 * ENGINE made, and that is precisely the promise nothing can be told about (see the section above).
 * The split is invisible from a call site: same parameters, same rejection for a bad option, same
 * `{code, stdout, stderr, timedOut}`.
 */
async function runSh(
  cmd: string,
  opts: { killAfterSec?: number } = {},
): Promise<ShResult> {
  // A REMOVED option must not be silently ignored. `cwd` used to exist, so code written against the old
  // signature would otherwise keep "working" while running in the wrong directory — the exact failure in
  // `verifying-a-fix`, where an ignored `cwd` made both sides of an A/B run the same build and the identical
  // output read as reassurance. Naming the replacement costs one line and turns a silent wrong answer into a
  // message that says what to write instead.
  if ("cwd" in opts) {
    throw new TypeError(
      "sh() has no `cwd` option. Put the directory in the command — sh(`cd DIR && ...`) — or " +
        "Deno.chdir(DIR) once, which persists across calls and which the command then inherits.",
    );
  }
  onlyOptions("sh", opts, ["killAfterSec"]);
  // TWO KINDS OF CALL, and which one this is decides the process group.
  //
  // A PLAIN `sh(cmd)` stays in the REPL's process group, exactly as it always has: the repl's teardown
  // (`Proc.kill()`) is one `kill(-<repl pid>)`, and that is what reaps it and anything it backgrounded, so a
  // `sh("server &")` keeps running after the call and until the repl stops. No bookkeeping.
  //
  // A BOUNDED call — `killAfterSec` — OWNS EVERYTHING IT STARTS, AND WHEN THE CALL ENDS, SO DOES ITS TREE.
  // It leads a group of its own while it is in flight (`../proctree.ts`, section 2), so the deadline is one
  // `kill(-pgid)` that takes the whole tree and not the repl — a job ALREADY reparented to init included,
  // which the `ps` walk this replaced could not find: `(sleep 999 &); sleep 30` escaped it and held the pipe.
  // When the shell exits, on time or not, whatever is left in the group is SIGKILLed at once (`OwnedGroup`
  // sweeps at the leader's exit, while the stragglers still reserve the id), and the entry goes after that.
  // `signal: AbortSignal.timeout(...)` used to be here with a comment claiming Deno reaped the whole tree;
  // that claim is FALSE, measured 2026-09-23 on macOS + Deno 2: `sh("sleep 33301 & sleep 33302 & wait",
  // {killAfterSec: 3})` killed the shell and left pids 4191 and 4192 alive with `ppid 1` a minute past the
  // deadline, and since they inherited the PIPED stdout/stderr, `.output()` never resolved — the 900s
  // `deno task check` report.
  //
  // stdin is NULL. fd 0 of this process is at EOF anyway (its only line was the credentials), so this is
  // belt and braces rather than the guard it was when fd 0 was the request pipe (tracking:repl-sh-inherits-request-pipe).
  const bounded = !!opts.killAfterSec;
  const child = new Deno.Command("sh", {
    args: ["-c", cmd],
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
    // THE EXEC'S OWN ENVIRONMENT (`scopeEnv`): what `Deno.env.get` reads in the body, `sh` reads here.
    env: scopeEnv(),
    ...(bounded ? OWN_GROUP : {}),
  }).spawn();
  // LISTED IN THE SAME SYNCHRONOUS STEP AS THE SPAWN (`commandGroups`). The pid exists only once `spawn()`
  // returns, so the command may already be running; the one way to lose the entry is an outside SIGKILL
  // landing between these two statements.
  const list = commandGroups;
  const group = bounded ? new OwnedGroup(child) : undefined;
  if (group) list.add(group.pgid);
  // THE RECORD — a DIFFERENT net from the group file, and neither replaces the other. A plain call dies with
  // the repl's group on every path that runs code (`Proc.kill()`); a bounded one is killed from the group
  // file. What runs NO code at all — a SIGKILL from outside, a crash of the harness — leaves this record:
  // the shell's PID with its command line, which `sweepDeadRuns` at the next loom start and `loom --doctor`
  // prove by marker while that shell is still running — taking a bounded shell's group with it.
  //
  // The workdir is `loom.workdir`, NOT `Deno.cwd()`: `Deno.chdir()` persists across execs (the `cwd` note
  // above), so cwd drifts out of the workdir the sweep matches against — `resolve(record.workdir) ===
  // resolve(workdir)` — and a record naming the wrong directory is one nobody ever sweeps.
  const marker = spawnMarker(cmd);
  // An EMPTY marker matches EVERY process (`includes("")`), so it would make a REUSED pid look like the
  // recorded one — worse than no record at all. A command with no line to name cannot be proved anyway.
  if (marker !== "") recordSpawn(child.pid, { workdir: g.loom?.workdir ?? Deno.cwd(), marker });
  let timedOut = false;
  const timer = group
    ? setTimeout(() => {
      timedOut = true;
      if (!group.kill("SIGKILL")) {
        // No group to signal (Windows, or it is already over): the shell alone, a no-op if it is gone.
        try {
          child.kill("SIGKILL");
        } catch { /* already gone */ }
      }
    }, (opts.killAfterSec ?? 0) * 1000)
    : undefined;
  let p: Deno.CommandOutput;
  try {
    p = await child.output();
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (group) {
      // The leftover kill has run by now (at the shell's exit); only then is the entry dropped.
      await group.settled;
      list.remove(group.pgid);
    }
  }
  const dec = new TextDecoder();
  return {
    code: p.code,
    stdout: dec.decode(p.stdout),
    stderr: dec.decode(p.stderr) +
      (timedOut ? `\n[loom] killed: exceeded killAfterSec of ${opts.killAfterSec}s\n` : ""),
    ...(timedOut ? { timedOut: true } : {}),
  };
}

/**
 * The marker for a RECORDED spawn: enough of the command line to tell a REUSED pid from the recorded one.
 *
 * **THE FIRST NON-EMPTY LINE, and neither choice is arbitrary.** The sweep compares it with `ps`, which
 * prints the argv of a process separated by spaces and keeps everything inside one argument — so any
 * contiguous run of the command that holds NO NEWLINE is a substring of what `ps` shows, and one that
 * crosses a newline is not: a marker flattened across one would name nothing at all. It is taken from the
 * first line because that is the part which survives the other way a `sh -c` disappears — a shell given
 * ONE simple command EXECs it, so the recorded pid becomes the command itself and `ps` shows the argv
 * of that command, of which the first line is still a substring. (Unless the line opens with an
 * assignment the shell applies before the exec: `FOO=1 sleep 9` shows as `sleep 9`, so the record proves
 * nothing about that pid. A miss costs a record that reclaims nothing, never a wrong kill.)
 * Trimming either end cannot break the match, since what is left is still contiguous inside the command.
 *
 * Clipped to 80 characters so the pidfile stays a readable line, and never returned EMPTY for a command
 * that has one: an empty marker is `includes("")`, which matches every process there is.
 */
function spawnMarker(cmd: string): string {
  const line = cmd.split("\n").find((l) => l.trim() !== "") ?? "";
  return line.trim().slice(0, 80);
}

/**
 * A function's parameter list as written, read out of its own source.
 *
 * The one thing JS does still expose. Balanced to the matching paren rather than regexed to the first
 * `)`, because a default value can contain one — `f(a, b = g(1))` truncates to `a, b = g(1` otherwise.
 * Returns `...` when the shape is not recoverable (a bound or native function), which is honest.
 */
function paramSource(fn: (...a: unknown[]) => unknown): string {
  try {
    const src = String(fn);
    const open = src.indexOf("(");
    if (open < 0) return "..."; // `x => x` has no parens
    let depth = 0;
    for (let i = open; i < src.length; i++) {
      if (src[i] === "(") depth++;
      else if (src[i] === ")" && --depth === 0) {
        return src.slice(open + 1, i).replace(/\s+/g, " ").trim();
      }
    }
    return "...";
  } catch {
    return "...";
  }
}

/**
/**
 * `loadTools(name, path)` — load a module's exports as TOOLS, with no process at all:
 * `await loadTools("pdf", ".loom/library/pdf/tools.ts")` makes `tools.pdf.extract(...)` callable, and
 * returns the SIGNATURE of each one it added.
 *
 * **One shape for every callable the agent acquires**, which is the whole point. An MCP server arrives
 * as `workers.<server>.<tool>`; before this, a loaded module arrived as BARE GLOBALS, so "what can I
 * call?" had an answer for one and no answer at all for the other — the listing showed servers while a
 * loaded `scoreCsv` was discoverable only by remembering you had loaded it. Now each has a root of its
 * own and `help(tools)` and `help(workers)` are the two inventories.
 *
 * **The CATEGORY with no process, which is why it is not a kind of worker**: no pid, no folder in the run
 * tree, no slot in the process budget, and nothing to stop — a module read into this repl, cache-busted on
 * every load. A worker is a thing running beside the agent, killable and able to wake it; this is code in
 * the agent's own process. The verb says which set of rules applies, which is the reason the namespace was
 * split in two (`tracking:tools-and-workers-split`).
 *
 * Three things fall out of the namespace:
 *
 *  - **Nothing can shadow the harness's globals any more.** `load` used to `Object.assign(globalThis,
 *    mod)`, so a module exporting `load` or `sh` replaced them permanently — measured, unrecoverable
 *    without `repl_stop`.
 *  - **Loading again is idempotent as an ADDRESS**, because the namespace is keyed by name rather than
 *    merged into one flat scope: an edited file replaces its own namespace and nothing else. What it does
 *    NOT do is unload the old instance, which stays resident with its timers and anything it spawned.
 *  - **It returns the SIGNATURES.** What was believed here was "the names are enough, so the surface is
 *    learned from the call that created it rather than from a second look". The second half is right —
 *    the creating call IS where a surface belongs — and the first was wrong: a name says a tool exists,
 *    where the argument, its spelling and whether it is required are what writing the call needs. It
 *    cost a real failure; `startReport` carries the measurement and the bound.
 *
 * Two traps still spelled once rather than per call: the path resolves against the working directory (a
 * bare specifier would resolve against this module) and it is cache-busted, since Deno caches by
 * specifier and an edited file would otherwise re-import as the old one.
 *
 * Scope: a namespace this created lives in THIS repl, where a worker belongs to the AGENT and is reachable
 * from every repl of it. That difference is the boundary the two roots draw, and `help(tools)` answers
 * "what can I call HERE" — which is the question being asked. The prompt already says repls do not share
 * variables.
 */
async function loadTools(name: string, path: string): Promise<string> {
  // No collision check and no harness round trip: `tools.*` is this repl's own root, so the only thing a
  // name can be held by is an earlier load of it, and that is a reload rather than a clash.
  if (!name || typeof name !== "string") {
    throw new Error(
      `loadTools(name, path): loaded tools need a name to live under — got ${JSON.stringify(name)}`,
    );
  }
  if (typeof path !== "string" || !path) {
    throw new Error(
      `loadTools(${JSON.stringify(name)}, path): a module needs a path. To start an MCP ` +
        `server instead, startWorker.mcp(name, command).`,
    );
  }
  const url = new URL(path, `file://${Deno.cwd()}/`);
  url.searchParams.set("v", String(Date.now()));
  const mod = await import(url.href);
  const ns: Record<string, unknown> = {};
  // A module may document itself by exporting `spec`, keyed by export name, in the SAME shape an MCP
  // tool arrives in — so an entry's own tools read like every other tool rather than like a special
  // case. Measured limits of the alternative: JS keeps NO documentation at runtime. A function object
  // carries only `length`, `name` and `prototype`; JSDoc is stripped from `toString()`; TS types are
  // erased; and `length` stops at the first default (2 params, `length === 1`). So the description has
  // to be declared, or it does not exist.
  //
  // ponytail: no JSDoc fallback. `deno doc --json <path>` DOES recover the prose and the TS types from
  // source, and `loadTools` has the path — but it needs a subprocess, which is exactly what a locked-down
  // run withholds, and an entry's tools are what such a run still wants. Add it only if undocumented
  // loads turn out to matter.
  const declared = (mod as { spec?: Record<string, Omit<ToolSpec, "name" | "server">> }).spec ?? {};
  // Specs read from the module's SOURCE by the harness (`deno doc --json`, behind `/doc`). It is the
  // harness that spawns it, never this process: `deno run -A` means a repl allowed to spawn `deno` has
  // escaped every other flag, so a scoped grant would be wider than `allowSh` rather than narrower.
  //
  // Best-effort by design. A module with a remote import, a type error, or a path outside the workdir
  // yields nothing, and the `toString()` fallback below still gives the call shape. A mount must not
  // fail because a documentation tool was unhappy.
  let derived: Record<string, Omit<ToolSpec, "name" | "server">> = {};
  // WHETHER the call answered is kept, not just its answer: the fallback below has to assert
  // something different in the two cases, and this `catch` used to discard the one fact that
  // separates them. See `undocumentedWhy`.
  let answered = true;
  try {
    derived = (await call("/doc", { path })).specs ?? {};
  } catch {
    answered = false; // the fallback still covers it, and now says WHICH case it is covering
  }
  // Declaration order, not alphabetical: with a cap in play the ORDER decides what gets shown, and a
  // module lists its exports in the order its author thought about them.
  const order: string[] = [];
  const values: string[] = [];
  for (const [k, v] of Object.entries(mod)) {
    ns[k] = v;
    if (typeof v !== "function" || k === "spec") {
      if (k !== "spec") values.push(k);
      continue;
    }
    order.push(k);
    // A hand-written `spec` WINS over the derived one: the author is describing intent to an agent,
    // where `deno doc` can only describe types. Derived fills the far commoner case of a module that
    // documents itself the ordinary way, with JSDoc.
    const d = declared[k] ?? derived[k];
    attachHelp(
      v,
      d
        ? () => renderSpec({ server: name, name: k, ...d })
        // Nothing declared: give the CALL SHAPE, which is what stops a TypeError, and say plainly that
        // the prose is absent rather than implying the function takes nothing — plus WHY it is absent,
        // since "write the JSDoc" and "expect no derived docs in this run" are opposite responses.
        : () =>
          `${name}.${k}(${paramSource(v as (...a: unknown[]) => unknown)})\n` +
          `  ${undocumentedWhy(answered, Object.keys(derived).length > 0)}`,
    );
  }
  loadedTools[name] = ns;
  g.tools = buildTools(loadedTools);
  // AFTER the rebuild, and off the function objects themselves: the report is the help text, not a
  // second rendering of the same spec. `order` is the callables only — a non-function export is
  // reachable as `tools.<ns>.<key>` but has no signature to report.
  return startReport("tools", name, order, values);
}

/**
 * `unloadTools(name)` — drop ONE loaded namespace, running the module's own `dispose()` first if it has
 * one. Xiaohu, 2026-09-24: "For tool unload, Let's build unloadTools(name). It runs dispose() if the
 * module has one."
 *
 * The SHAPE is `stopWorker`'s, for the same reason: a REPORT on success and `false` when there was nothing
 * of that name, so `if (await unloadTools(x))` reads correctly — a non-empty string is truthy — and
 * unloading twice is harmless rather than a lost turn.
 *
 * **WHAT THE REPORT SAYS is the part that is not obvious**, exactly as for a stop: not an inventory of what
 * came off ("once the namespace is gone, all is gone", Xiaohu, 2026-09-24) but what OUTLIVES the call — and
 * for loaded code that is the RESIDENT MODULE. This verb does not unload a module and cannot: the ES module
 * instance stays in this process, so whatever `dispose` did not stop keeps running, now with no handle to
 * reach it. Measured on a module holding a 300ms interval, a bound TCP port and a spawned `sleep 300`: after
 * its name was dropped the ticks went 3 -> 8 -> 50, the port stayed bound and the child stayed alive,
 * because the event loop holds the closure so GC cannot reach the module. `repl_stop` is the only guaranteed
 * reclaim, because it kills the process.
 *
 * **WHICH function is the cleanup is the plain CONVENTION — a function export named `dispose`** — and
 * nothing else. Not a `spec` flag and not a description match: loom would then be picking an author's API
 * out of prose, and `stop()` is an ordinary domain verb. A cleanup called something else is the author's to
 * call, and `help(tools.<name>)` lists the export names, which is where it is found. And a RELOAD stays
 * dumb: `loadTools` over a live name replaces the handle and runs nothing (Xiaohu, 2026-09-24: "I mean
 * don't build the dispose hook").
 *
 * **THE ORDER, and what a broken cleanup costs.** `dispose` is awaited BEFORE anything is removed, so it
 * runs while its own namespace is still built and `tools.<name>` still addresses it. One that THROWS does
 * not strand the namespace: the unload happens and the report says it threw, with the author's message —
 * the same reasoning as `loadTools`' other failure paths, since an author's cleanup bug is not a reason to
 * leave a name addressing something that was meant to be gone.
 *
 * **BOTH the registry and the root, or the unload is silently UNDONE.** Measured on the running harness,
 * 2026-09-24, with a hand-rolled drop: `tools.a.dispose(); delete tools.a` left `tools.a` undefined, and
 * the next `loadTools("b", ...)` brought it BACK — an object, callable, and the very instance whose
 * `dispose` had already run. `buildTools` rebuilds the root from `loadedTools`, so deleting the surface key
 * alone is a lie the next unrelated load reverses. That is the trap this verb exists to close, and the test
 * for it loads a SECOND module after the unload rather than only reading `tools.a` back.
 */
async function unloadTools(name: string): Promise<string | false> {
  if (typeof name !== "string" || !name) {
    throw new Error(
      `unloadTools(name): dropping loaded tools needs the NAME they live under — got ${
        JSON.stringify(name)
      }. help(tools) lists what this repl has loaded.`,
    );
  }
  // Nothing of that name: `false`, never a throw. A name that was never loaded and one already unloaded
  // are the same answer, and it is the answer a retry needs.
  if (!Object.hasOwn(loadedTools, name)) return false;
  const ns = loadedTools[name];
  const cleanup = ns.dispose;
  let cleaned: string;
  if (typeof cleanup === "function") {
    try {
      await (cleanup as () => unknown)();
      cleaned = "its dispose() ran";
    } catch (e) {
      cleaned = `its dispose() THREW: ${
        e instanceof Error ? e.message : String(e)
      } — dropped anyway`;
    }
  } else {
    // The case where something may still be RUNNING, said plainly. Silence here would read as "cleaned
    // up", which is the one thing this report must not imply.
    cleaned = "it exports no dispose() function, so NOTHING was cleaned up";
  }
  delete loadedTools[name];
  g.tools = buildTools(loadedTools);
  return `tools.${name} removed — ${cleaned}. The MODULE ITSELF stays resident in this process: anything ` +
    `dispose() did not stop is still running, now with no handle to reach it, and repl_stop is the only ` +
    `guaranteed reclaim, because it kills the process.`;
}
/**
 * WHY a mounted function arrived with no spec — the fallback's parenthetical, which must not assert
 * more than the harness actually said.
 *
 * One sentence used to cover every case: "no `spec` export, and its source could not be read for
 * JSDoc". That is a claim about the SOURCE, and it is wrong in the commonest case, because the two
 * situations call for opposite responses — write the docs, or stop expecting derived docs in this run.
 *
 * `docSpecs` (`../worker/docspec.ts`) returns `{}` for every failure it meets — an unreadable path, a
 * scope refusal, a `deno doc` that exited non-zero — so a THROWN `/doc` call is not an unreadable
 * source at all: it is the harness never answering. And an answer that names other exports of this
 * module is proof the source WAS read. Measured against `deno doc --json`: a spec is emitted for every
 * function symbol whether or not it carries JSDoc (`docspec.ts:248`, no `jsDoc` test), so the exports
 * missing from an answer are the shapes it does not map — a class, `export const f = make()`,
 * `helper.bind(null)`. Those stay undocumented however much JSDoc is written above them, which is why
 * the second message points at `spec` and not at JSDoc.
 *
 * @param answered the `/doc` call returned rather than throwing
 * @param anyDerived that answer named at least one export of this module
 */
function undocumentedWhy(answered: boolean, anyDerived: boolean): string {
  if (!answered) {
    return "(undocumented — no `spec` export, and the `/doc` call failed in this run, so no source " +
      "was read for JSDoc: no mount here will have derived docs, whatever the source says)";
  }
  if (!anyDerived) {
    return "(undocumented — no `spec` export, and `/doc` derived nothing for any export of this " +
      "module — either it documents nothing or its source could not be read)";
  }
  return "(undocumented — no `spec` export, and `/doc` read this module but derived nothing for this " +
    "export — JSDoc on it will not help; a `spec` export is what documents it)";
}

/**
 * What a load or a start REPORTS: the SIGNATURE of every tool it added, capped in CHARACTERS.
 *
 * Both verbs used to return bare NAMES, and their doc comments argued that this was enough — "the
 * surface is learned from the call that created it ... why neither needs a follow-up `help`". That is
 * half right, and the wrong half cost real work. WHERE is correct: the call that creates a surface is
 * exactly where the surface should arrive. What is wrong is that a NAME IS NOT A SURFACE.
 *
 * Measured, 2026-09-22. An agent started a Slack channel server, read `help(workers.channel)`, saw one
 * tool called `post` and inferred from the name that it took text. `post` also takes `paths` — file
 * attachments. So it reimplemented uploading by calling the underlying MCP server by hand, passed
 * `channel_id` where the parameter is spelled `channelId`, and the ignored key meant the file was
 * created and never shared: the human said twice that he could not see the screenshots that had
 * supposedly been sent. Every one of those steps follows from having been given names and no arguments.
 *
 * ONE RENDERING, taken off the FUNCTION OBJECTS the call just installed. `help(fn)` reads the same
 * WeakMap entry `help(<root>.<ns>.<tool>)` reads, so this is not a second formatter that agrees today
 * and drifts later — it is the same string, by construction, for both verbs.
 *
 * THE CAP IS MEASURED, not guessed. slack-mcp on this machine renders 108 tools in 66,515 characters:
 * mean 616, and one tool (`edit_canvas`) alone at 7,890 — which is why the bound is in CHARACTERS and
 * not in tool count, because one verbose tool is the same problem as thirty terse ones. 66 KB is ~17k
 * tokens, paid on every turn for the rest of the session, for a surface one question was asked about.
 * 4,000 is ~1k tokens and half the repl's own ~8 KB output preview, so one call cannot dominate the
 * exec it happened in; it bounds the WHOLE report, truncation line included. The case that produced the
 * defect is never truncated at all — the app channel's two tools render in ~900 characters, the mini
 * test server's five in ~400 — which is the point: the cap exists for the servers whose surface an
 * agent cannot read anyway, and the small one keeps its full signatures.
 *
 * FIRST-FIT, not stop-at-the-first-overflow: a tool at twice the cap would otherwise hide every terse
 * tool after it. What did not fit is NAMED, with the verb that gets its signature — a truncation nobody
 * is told about is the same class of bug as a name passed off as a signature.
 */
const START_REPORT_MAX = 4000;
/**
 * Room held back for the truncation line, so naming what was dropped can never be the thing that puts
 * the report over `START_REPORT_MAX`. It also bounds the NAME LIST: 108 names is ~1.9 KB on its own,
 * which is a flood of its own kind, so the names run out into a count and `help(<root>.<ns>)`.
 */
const START_REPORT_TAIL = 700;

/**
 * The report both verbs return, addressed under the ROOT the surface actually landed in — `tools` for a
 * loaded module, `workers` for a server. The root is passed rather than derived because it is the one
 * thing the two callers know and this function cannot: a name says nothing about which category it is.
 */
function startReport(
  root: "tools" | "workers",
  ns: string,
  names: string[],
  values: string[] = [],
): string {
  // Both verbs reach here AFTER `g.tools`/`g.workers` is rebuilt, which is what makes the lookup below
  // the real surface rather than a description of it.
  const surface = (g[root] as Record<string, Record<string, unknown>>)[ns] ?? {};
  // A module may export data as well as functions, and a value has no signature to report — but it IS
  // reachable as `tools.<ns>.<key>`, and the old return listed it, so dropping it silently would be a
  // regression of exactly the kind this change is about. One clause, names only.
  const also = values.length ? `, plus ${values.length} non-callable: ${values.join(", ")}` : "";
  if (!names.length) {
    return `${root}.${ns}: ready, and it exposes NO tools — nothing to call under this namespace${
      values.length ? ` (${values.length} non-callable export: ${values.join(", ")})` : ""
    }.`;
  }
  const head = `${root}.${ns}: ${names.length} tool${names.length === 1 ? "" : "s"}${also}`;
  const blocks: string[] = [];
  const dropped: string[] = [];
  let used = head.length;
  for (const n of names) {
    const fn = surface[n];
    // The help of the actual callable. A tool with no entry cannot happen from either verb; it renders
    // as its bare call site rather than throwing, because a start that WORKED must not fail here.
    const text = typeof fn === "function" ? help(fn) : `${ns}.${n}(…)`;
    if (used + text.length + 2 <= START_REPORT_MAX - START_REPORT_TAIL) {
      blocks.push(text);
      used += text.length + 2;
    } else dropped.push(n);
  }
  if (!dropped.length) return [head, ...blocks].join("\n\n");
  // Names are cheap and they are the index `help` needs, so as many as fit go in — then a count, so the
  // report says how much of the surface it is not showing and what to call for the rest.
  const prefix = `+${dropped.length} not shown (${START_REPORT_MAX}-char cap): `;
  const suffix =
    ` — help(${root}.${ns}.<tool>) for one signature, help(${root}.${ns}) for every name.`;
  const shown: string[] = [];
  let room = START_REPORT_TAIL - prefix.length - suffix.length - 24; // 24: ", +NNN more"
  for (const d of dropped) {
    const n = member(d).replace(/^\./, ""); // ["files.read"], the form that calls it
    if (room - n.length - 2 < 0) break;
    shown.push(n);
    room -= n.length + 2;
  }
  const rest = dropped.length - shown.length;
  const tail = prefix + shown.join(", ") + (rest ? `, +${rest} more` : "") + suffix;
  return [head, ...blocks, tail].join("\n\n");
}
/**
 * The one name check every WORKER verb runs, before anything is spawned.
 *
 * **There is no RESERVED name, and that is the point of the globals.** `tools.mount` used to be attached
 * over the very object that held the mounted namespaces, so a server called `mount` ran, held a child
 * process, reported its tools and was unreachable — with `Object.keys` unable to show the collision
 * either, the shadowing member being non-enumerable. `RESERVED_TOOL_NAMES` was the guard, checked here and
 * again in `Session.#mountServer`. With the verbs GLOBAL, `workers` carries no verb and no field, so there
 * is nothing left to shadow: the list and both of its enforcement sites are deleted, and a worker may be
 * named `mount`.
 *
 * **Cross-CATEGORY collisions are gone by construction**, which is what splitting the namespace bought: a
 * loaded module lands in `tools.*` and a worker in `workers.*`, so the refusal for "already a local
 * module" has nothing left to refuse. What remains is one worker over another, below.
 */
function checkName(verb: string, name: unknown): asserts name is string {
  if (!name || typeof name !== "string") {
    throw new Error(
      `startWorker.${verb}(name, …): a worker needs a name — got ${JSON.stringify(name)}`,
    );
  }
  // ONE NAME, ONE OWNER — `workers.x` is a single object and `buildWorkers` MERGES into it (the stdin
  // handles first, then one property per catalogue spec), so a name held by a SERVER and by a shell
  // worker at once would put `stdin` beside somebody's tools, with no way to tell which half is which.
  //
  // Reproduced in the one-namespace version, where the other half was a module: `mcp("x", …)` then
  // `module("x", …)` gave `Object.keys(apps.x)` = `add,chart,chart_file,greet,rows,shout`, and
  // `unmountApp("x")` then answered `true` having dropped only the module — the server still connected,
  // its child still running, its five tools back before the call returned, and nothing said so. That half
  // cannot happen now, because loaded code has its own root; the worker-over-worker half is what this
  // check still covers.
  //
  // REFUSED rather than made to work: starting over something that holds a PROCESS would kill a process
  // nobody asked to kill, and a kill must be asked for. Same-kind starts are untouched — `mcp` over a live
  // server is refused by the harness with "already connected".
  //
  // The catalogue holds tool SPECS, so a server with no tools is invisible here — and that is exactly
  // the case where nothing can collide, because no tools means no `workers.<name>` namespace to share.
  //
  // A stdin worker's name is NOT checked against the harness here, and that is deliberate: a name belongs
  // to at most one LIVING worker of an agent, and only the harness knows whether a shell or a sub-agent
  // has finished, so it refuses that case itself. The record of a finished worker is not a claim on its
  // name; `freeStaleWorker` is the other half of that, for `mcp` — the one kind whose start never reaches
  // the harness's own worker-name check at all.
  if (verb !== "mcp" && catalogue.some((c) => c.server === name)) {
    throw new Error(
      `startWorker.${verb}(${
        JSON.stringify(name)
      }, …): workers.${name} is already an MCP server — ` +
        `one name has one owner, and starting over it would merge two surfaces into one namespace. ` +
        `Stop it first with stopWorker(${JSON.stringify(name)}), or pick another name.`,
    );
  }
}

/**
 * A name a stdin worker's RECORD still holds, settled before another worker takes it.
 *
 * One address, three kinds: `workers.<name>` is a single object, so a server started over a shell
 * worker's name would be shadowed by it — the same silent-shadowing class as the old reserved names,
 * arriving from the other direction now that all three kinds share one namespace. Loaded tools are NOT in
 * it and cannot collide: `tools.*` is a separate root.
 *
 * A FINISHED worker is not a claim on its name, which is the rule that predates every rename of this
 * surface (a name was unique among LIVING workers and came free when one died). So the status decides: a
 * terminal record is forgotten and the name is free, and a LIVE worker is refused with the verb that
 * frees it. Only ever one round trip, and only when the name is one this repl spawned.
 */
async function freeStaleWorker(verb: string, name: string): Promise<void> {
  const id = workerMeta[name]?.id;
  if (!id) return;
  // A status the harness cannot answer means the worker is gone, which is the free case.
  const status = await call("/worker/status", { id }).then(
    (r) => String(r.status),
    () => "exited",
  );
  if (!(TERMINAL_STATUSES as readonly string[]).includes(status)) {
    throw new Error(
      `startWorker.${verb}(${JSON.stringify(name)}, …): workers.${name} is a LIVE ${
        kindOfWorker(name)
      } worker (${status}) — one name has one living owner, and starting over it would hide one surface ` +
        `behind the other. stopWorker(${JSON.stringify(name)}) first, or pick another name.`,
    );
  }
  // The RECORD goes, not just this repl's note of it — and that is not tidiness. The worker list is
  // PUSHED from the harness now, so a terminal record left in place would arrive back as
  // `workers.<name>` seconds later, on top of whatever has taken the name. Dropping a terminal record is
  // what `stopWorker` on a finished worker does, and it deletes nothing on disk.
  await dropStdinWorker(name);
}

/**
 * `startWorker.mcp(name, command, args?, opts?)` — start an MCP server and mount its tools as
 * `workers.<name>.<tool>`, returning the signature of each one.
 *
 * `command` is a bare command: a path (`/Users/me/.aim/mcp-servers/slack-mcp`) or something on PATH
 * (`slack-mcp`), with `args` if it needs any. **A `command` beginning `http://` or `https://` is a
 * REMOTE server instead** — Streamable HTTP only; the SSE transport is not spoken — which is unambiguous because no
 * executable path can start that way. Nothing is declared anywhere and there is no config to look in:
 * the command IS the declaration, and a library entry is where a machine's servers are written down.
 *
 * **A url is CONNECTED to rather than started, and `startWorker` is still the honest verb.** A worker is
 * the agent's LOCAL end — the client, its supervision and its budget slot — and that end really is
 * started here and stopped by `stopWorker`. The remote server's life was never ours to start.
 *
 * A `command` needs `allowSh`: the child is spawned by the HARNESS, which runs `-A`, so under
 * `--no-repl-sh` — where this repl has no `--allow-run` and `sh` is not even defined — starting one
 * would be a way around the flag. A `url` is NOT gated: there is no network capability to gate — the
 * network is the container's to deny, not loom's. See `session.ts` `#mountServer` for why the line
 * falls where it does.
 *
 * A command that is not an MCP server fails in ~15s (`HANDSHAKE_MS`) rather than hanging, and its child
 * is reaped.
 *
 * **`opts.data` DECLARES THAT THE APP KEEPS DURABLE DATA** (2026-10-01) — a leaderboard, a settings file,
 * anything that must survive the run. Only then does the harness make `~/.loom/app-data/<name>` and pass it
 * as `LOOM_APP_DATA_DIR`; OMITTING IT IS THE ANSWER, not a gap, because the absence of the variable is how
 * an app is told it keeps nothing across runs. Per-run state declares nothing: `TMPDIR` is already this
 * run's own scratch directory. A remote server is refused the option — the directory is on THIS machine.
 *
 * Returns the SIGNATURES — the same contract `loadTools` has. The claim that used to stand here was
 * "the tool names, so the surface is learned from the call that created it ... why neither needs a
 * follow-up `help`": right about the call, wrong about the name, and `startReport` carries what the
 * difference cost.
 *
 * The specs come back from `/mcp/mount` ITSELF rather than from the catalogue push, which fixes a second
 * defect of the same kind on the way. This seeded the local catalogue with `{server, name}` STUBS so the
 * namespace was callable on the NEXT LINE of the same exec — and a stub has no `inputSchema`, so
 * `help(workers.<ns>.<tool>)` called immediately after a start rendered `ns.tool()` with every parameter
 * missing, silently, until the asynchronous push replaced it. The one moment an agent is most likely to
 * ask was the one moment the answer was empty.
 */
async function startMcp(
  name: string,
  command: string,
  args?: string[],
  opts: { data?: boolean; env?: Record<string, string>; headers?: Record<string, string> } = {},
): Promise<string> {
  checkName("mcp", name);
  await freeStaleWorker("mcp", name);
  // The declared spec IS the allow-list, as it is for `startWorker.agent`: an option that is dropped
  // silently is the `read({start})` bug — a plausible name, no error, and a caller believing something
  // was set. `env` reaches a command's process and `headers` a url's requests — each refused on the other.
  onlyOptions("startWorker.mcp", opts, ["data", "env", "headers"]);
  if (typeof command !== "string" || !command) {
    throw new Error(
      `startWorker.mcp(${
        JSON.stringify(name)
      }, command): needs a command to run — a path, a name ` +
        `on PATH, or an https:// url for a remote server. A library entry names the servers you have.`,
    );
  }
  // A module path is the likely mistake, since that is `loadTools`' argument and both take a string.
  // Caught here so it reads as "wrong verb" rather than as a handshake that timed out in 15s.
  if (/\.(ts|js|mjs|tsx|jsx)$/.test(command)) {
    throw new Error(
      `startWorker.mcp(${JSON.stringify(name)}, ${
        JSON.stringify(command)
      }): that is a MODULE, not ` +
        `an MCP server command — loadTools(${JSON.stringify(name)}, ${
          JSON.stringify(command)
        }) loads it into this repl.`,
    );
  }
  // `^https?://` and nothing else: a command cannot begin with those characters, so the dispatch has no
  // overlap to resolve. Anything else is a command even if it looks unusual.
  // TYPED, because the two branches are one shape with alternatives in it: spelled as bare literals the
  // union is closed over whichever keys each branch happens to set, and `spec.url` stops being a property.
  const spec: McpServerSpec = /^https?:\/\//.test(command)
    ? {
      url: command,
      ...(opts.data === true ? { data: true } : {}),
      ...(opts.headers ? { headers: opts.headers } : {}),
    }
    : {
      command,
      ...(args && args.length ? { args } : {}),
      ...(opts.data === true ? { data: true } : {}),
      ...(opts.env ? { env: opts.env } : {}),
    };
  if (spec.url ? opts.env : opts.headers) {
    throw new Error(
      `startWorker.mcp(${JSON.stringify(name)}, …): ${
        spec.url
          ? "env is for a command's process; a url takes headers"
          : "headers are for a url; a command takes env"
      }.`,
    );
  }
  if (spec.url && args && args.length) {
    throw new Error(
      `startWorker.mcp(${JSON.stringify(name)}, url): a remote server takes no args.`,
    );
  }
  // REFUSED rather than silently ignored, for the reason `args` above is: a remote server has no environment
  // of ours to put a directory in, so `{ data: true }` here would read as a promise nothing keeps.
  if (spec.url && opts.data === true) {
    throw new Error(
      `startWorker.mcp(${JSON.stringify(name)}, url, …, { data: true }): a remote server gets no ` +
        `LOOM_APP_DATA_DIR — that directory is on THIS machine and the server is not. Omit it and the app ` +
        `keeps its own data wherever it runs.`,
    );
  }
  const r = await call("/mcp/mount", { name, spec });
  // Full specs, in the order the SERVER listed them — `inputSchema` and all, which is what makes both
  // the report below and an immediate `help` real. Server order because the cap makes order matter and a
  // server lists its important tools first; `help(workers.<ns>)` still sorts, being an index.
  const added = ((r.tools ?? []) as ToolSpec[]).map((t) => ({ ...t, server: name }));
  // The harness pushes a fresh catalogue as part of connecting, but that push is a separate message and
  // may not have been drained yet. Applying it here means the namespace is usable on the NEXT LINE of
  // the same exec rather than only in a later one. Replaced wholesale for this server, never merged: a
  // restart of the same name must not leave a stale tool behind, and the harness end replaces too.
  catalogue = [...catalogue.filter((c) => c.server !== name), ...added];
  // WHERE ITS STDERR GOES, as the harness named it — the one fact `help(workers.<name>)` cannot derive
  // and must not guess. `logDir` is absent for a connection the harness made on nobody's behalf.
  workerMeta[name] = { kind: "mcp", ...(r.logDir ? { logDir: String(r.logDir) } : {}) };
  g.workers = buildWorkers(catalogue, stdinWorkers, serverStatus);
  return startReport("workers", name, added.map((t) => t.name));
}

/**
 * `stopWorker(name)` — stop ONE worker, whichever of the three kinds it is. It ALWAYS takes a name.
 *
 * Answers with a REPORT of what it removed, or `false` when there was none, so stopping the same name
 * twice is harmless rather than a lost turn.
 *
 * ONE verb for three kinds even though starting has three, because the caller of this holds a NAME and
 * does not need to remember which kind it is — where a starter is holding the thing itself and always
 * knows. A server is CLOSED, and a shell worker or a sub-agent is KILLED with its subtree.
 *
 * **THERE IS NO SWEEP, and dropping the no-argument form cost nothing — measured from the code, not
 * assumed.** `Worker.procSpent` counts `!c.terminal` children only, so a finished worker's slot is
 * released when it ends, and its NAME frees itself too (the refusal is worded "in use by a LIVE worker").
 * So all the sweep ever freed was the RECORD, and keeping a finished worker listed is a feature:
 * `help(workers.<name>)` names the log folder where what it did can still be read. This verb therefore
 * works on an already-finished worker — that call is what drops the record — and the no-target mode of
 * `/worker/purge` is harness-internal now, reachable from no agent surface (see `bridge.ts`).
 *
 * **LOADED TOOLS ARE NOT STOPPED HERE — `unloadTools(name)` is their verb, and it stops no process.**
 * `tools.<name>` is objects in this repl's memory, so what that verb can honestly do is drop the namespace
 * and await the module's own `dispose()`; the module stays resident either way. Measured 2026-09-23 on a
 * module holding a 300ms interval, a bound TCP port and a spawned `sleep 300`: dropping its name answered
 * `true`, and the ticks went 3 -> 8 -> 50, the port stayed bound, the child stayed alive and a reference
 * taken beforehand still worked. `repl_stop` is the only reset.
 *
 * **Stopping ends a process; it never deletes an artefact.** The server's binary stays, and a worker's
 * FOLDER in the run tree outlives it — which is why the log path belongs in `help(workers.<name>)` while
 * the worker is listed rather than in the return of the call that forgets it. A UI app's directory
 * outlives it too; its TAB does not, because the registration goes with the server.
 *
 * **A NAME HAS ONE OWNER, so each kind is asked in turn and the first to claim it answers.** Cross-kind
 * collisions were possible at all only because one namespace held four kinds: `mcp("x", …)` then
 * `module("x", …)` then dropping `x` answered `true`, dropped the module and left the SERVER connected
 * with its child running and its tools still callable — reproduced, not read. Loaded code lives in
 * `tools.*` now and cannot compete for a worker's name; what remains is two workers, which `checkName`
 * refuses.
 *
 * **The harness is asked LAST, by NAME, and that is what makes this verb agent-level.** A name that is
 * none of mine may still be a shell worker or a sub-agent of MINE that this repl has not heard about yet,
 * or one belonging to another AGENT — and only the harness can tell either from a name nothing anywhere
 * holds. It answered `false` for all three before (`tracking:agent-level-apps`), which reads as "already
 * gone" and is a lie twice over: the process was running, and the name was not free.
 *
 * The HARNESS end keeps its own words deliberately: the bridge routes are `/mcp/unmount` and
 * `/worker/purge`, and `ToolBridge.unmount` mirrors `ToolBridge.mount`. Neither is a name agent code can
 * say, so neither is part of this rename.
 */
/**
 * What a stop took away, and what it left. The mirror of `startReport`, and it exists for the same
 * reason: a verb that CHANGES the surface should say what the surface now is, or the agent has to go and
 * ask. Xiaohu, 2026-09-23: "let's make sure loadTools/startWorker/stopWorker informs loom the schema of
 * the tools and workers loaded".
 *
 * Read BEFORE the stop, because afterwards there is nothing left to describe.
 */
function stopPreview(name: string): { kind: string; tools: string[]; logs: string } {
  const ns = (g.workers as Record<string, Record<string, unknown>>)?.[name] ?? {};
  const tools = Object.keys(ns).filter((k) =>
    typeof ns[k] === "function" && k !== "stdin" && k !== "status"
  );
  return { kind: kindOfWorker(name), tools, logs: whereItLogs(name) };
}

/** The sentence a stop answers with. Names what is GONE from `workers.<name>` and what survives it — the
 * log folder, which is where what it did can still be read, and the name, which is free again. */
function stopReport(name: string, pre: { kind: string; logs: string }): string {
  // NO inventory of what came off. "Once the namespace is gone, all is gone" (Xiaohu, 2026-09-24) — the
  // tools were listed when it started, and naming them again at the end is a list nobody can act on. What
  // a stop has to say is the part that is NOT obvious: two things outlive it.
  return `workers.${name} (${pre.kind}) removed — ${pre.logs}, and the name is free.`;
}

async function stopWorker(name: string): Promise<string | false> {
  // The NAME is required, and the refusal says why there is nothing else to pass: the verb this replaced
  // had a no-argument sweep, so an agent that learned that form would otherwise read a bare TypeError as
  // "nothing to stop".
  if (typeof name !== "string" || !name) {
    throw new Error(
      `stopWorker(name): stopping a worker needs its NAME — got ${
        JSON.stringify(name)
      }. There is no ` +
        `sweep and no no-argument form: a finished worker already holds no process slot and no name, so ` +
        `nothing accumulates. help(workers) lists what you have.`,
    );
  }
  // Described BEFORE anything is stopped: afterwards the namespace is gone and there is nothing to read.
  const pre = stopPreview(name);
  // A REPORT on success and `false` when nothing was stopped, so `if (await stopWorker(x))` still reads
  // correctly — a non-empty string is truthy — while the value now says what came off.
  // A stdin worker I have been told about: its id is the exact address, and `dropStdinWorker` sends the
  // name with it in case that id is stale.
  if (Object.hasOwn(stdinWorkers, name)) {
    return (await dropStdinWorker(name)) ? stopReport(name, pre) : false;
  }
  // A server, which also carries the "that is a REPL, not a worker" diagnostic (`session.ts`).
  if (await unmountServer(name)) return stopReport(name, pre);
  // Then the harness, by name — see the doc comment. A name nothing holds costs one round trip here and
  // answers `false`, which is what a retry needs.
  return (await dropStdinWorker(name)) ? stopReport(name, pre) : false;
}

/**
 * Kill one shell or agent worker and forget its record. Its FOLDER stays on disk, which is why
 * `help(workers.<name>)` names it while the worker is still listed.
 *
 * **The NAME is what is sent, and the id only as a hint.** `if (!id) return false` stood here, and it is
 * the third pathology of `tracking:agent-level-apps` in one line: a repl that had not started the worker
 * held no id, so it refused to stop a live process of its own agent and said `false` — which reads as
 * "already gone". The harness resolves the name against this agent's own children, so it answers for a
 * worker whichever repl started it, and REFUSES one belonging to another agent instead of pretending the
 * name is unknown.
 *
 * The id still goes along because a name can be held by a terminal RECORD and a live worker at once (a
 * name comes free when a worker finishes; its record stays until it is stopped by name), and it can be
 * STALE, which is why it cannot be the only thing sent.
 *
 * The COUNT comes back from the harness rather than being asserted here: `true` from a repl's own copy of
 * the list is exactly how a worker dropped in another repl answered `true` here and `no such worker: w-7`
 * on the next call.
 */
async function dropStdinWorker(name: string): Promise<boolean> {
  const id = workerMeta[name]?.id;
  const r = await call("/worker/purge", id ? { name, id } : { name });
  forgetStdinWorker(name);
  for (const n of (r.names ?? []) as string[]) forgetStdinWorker(n);
  g.workers = buildWorkers(catalogue, stdinWorkers, serverStatus);
  return Number(r.purged ?? 0) > 0;
}

function forgetStdinWorker(name: string): void {
  delete stdinWorkers[name];
  delete workerMeta[name];
}

/** `workers.<server>.status()`: the harness holds the connection, so it is the one that knows. */
function serverStatus(name: string): Promise<string> {
  return call("/mcp/status", { name }).then((r) => String(r.status));
}

/** Stop a connected server and drop its tools. */
async function unmountServer(name: string): Promise<boolean> {
  const r = await call("/mcp/unmount", { name });
  catalogue = catalogue.filter((c) => c.server !== name);
  delete workerMeta[name];
  g.workers = buildWorkers(catalogue, stdinWorkers, serverStatus);
  return Boolean(r.was);
}

// Queried, not passed in: the permission IS the source of truth, so the surface cannot drift from
// what the process can actually do.
if (Deno.permissions.querySync({ name: "run" }).state === "granted") g.sh = sh;

// Every in-code callable is documented as a ToolSpec and rendered by `renderSpec`, so it reads exactly
// like an MCP tool instead of like prose. One shape, one renderer, one format for "what does this take?".
//
// They were undocumented at all until now, because `attachHelp` was called wherever a namespace was BUILT
// — `buildWorkers` at two levels — and a plain `g.read = read` has no such moment. The measured version:
// `help(workers.subagent)` — the OLD namespace, whose verbs are long gone — was undocumented while the
// prompt claimed it "works the same way" as the tool listing, which an agent could only disprove by
// spending a turn.
//
// `positional` is what makes it honest. All of these take positional arguments, so rendering them
// MCP-style as `read({ path })` would advertise a call that throws — worse than saying nothing.
//
// The prose here is the ONLY agent-facing prose for these verbs. Each function's own comment is a design
// record — measured rationale for why the verb exists — and it stays a `//` comment, because one comment
// cannot serve both a maintainer and the agent.

for (const [name, t] of Object.entries(NATIVE_SPECS)) {
  const fn = g[name];
  // `sh` is absent unless run permission was granted, so this skips it rather than documenting a verb
  // the agent does not have — the surface it is told about must equal the surface it has.
  if (typeof fn === "function") attachHelp(fn, specHelp(() => t));
}

// THE THREE WORKER VERBS, one per kind of supervised process, each with its own spec — plus `loadTools`,
// which is the other CATEGORY and not a fourth kind, and the global that stops a worker. Starting was one
// overloaded `tools.mount` with one description that had to cover both sources, and the description is
// what an agent reads to decide what is possible: a previous run read the module-only wording, concluded
// MCP was out of reach, and hand-rolled a JSON-RPC stdio client to work around a feature it already had.
// One verb per kind makes that wording impossible to get wrong, because each one has exactly one thing to
// describe.
for (
  const [verb, fn, schema, desc, positional] of [
    [
      "mcp",
      workerVerbs.mcp,
      z.object({
        name: z.string().describe(
          "the worker its tools land under; unique among your own LIVING workers — a second start is REFUSED rather than replacing a running server, so stopWorker(name) first",
        ),
        command: z.string().describe(
          "the server's command — a path, or a name on PATH; or an https:// url for a remote server",
        ),
        args: z.array(z.string()).optional().describe("arguments to the command, if it needs any"),
        env: z.record(z.string(), z.string()).optional().describe(
          "environment variables for a command's process, over the harness's own",
        ),
        headers: z.record(z.string(), z.string()).optional().describe(
          "HTTP headers sent with every request to a remote server",
        ),
        data: z.boolean().optional().describe(
          "true if this app keeps DURABLE data — something that must survive the run (a leaderboard, a settings file). The harness then creates ~/.loom/app-data/<name> and passes it as LOOM_APP_DATA_DIR; omit it and that variable is ABSENT, which is how the app is told it keeps nothing durable. Per-run state needs nothing declared: TMPDIR is already the run's own scratch, swept with the run",
        ),
      }),
      "Start an MCP server and mount its tools as workers.<name>.<tool>. The command is spawned by the harness and needs subprocesses to be permitted; a command beginning http:// or https:// is a REMOTE server instead (Streamable HTTP only; the older SSE transport is not spoken) and is not gated — what you start and stop there is your LOCAL end of it, since the remote server was never yours. Nothing is declared in config anywhere — a library entry is what names the servers this machine has. A command that is not an MCP server fails in ~15s rather than hanging. Costs one slot of your process budget. If a local server's process ends on its own you get ONE message, [loom] mcp:<name> exited code=N (or failed), its slot comes back, and workers.<name>.status() says how it ended until stopWorker(name) drops the record. Returns the SIGNATURE of every tool it added — the same text help(workers.<name>.<tool>) renders — truncated with a note naming what was dropped if the server is a big one. Every tool it adds returns { text, files, data? }: files are local paths (images and embedded resources saved to scratch) that read() takes, data is the result as structure, if it has any (the server's structuredContent, else its text when that is JSON) — so parenthesise, (await workers.<name>.<tool>(args)).files[0].",
      ["name", "command", "args"],
    ],
    [
      "shell",
      workerVerbs.shell,
      z.object({
        name: z.string().describe("unique among your own LIVING workers; it labels its messages"),
        cmd: z.string().describe("a command line; it runs in your workdir"),
      }),
      "Run a long-lived command LINE whose every printed line arrives as a message, even while you are parked — a scheduler, a log tail, a build watcher. Its stderr goes to its log only. Drive it with workers.<name>.stdin(text), which reaches its real pipe. Costs one slot of your process budget and keeps the run alive only while it speaks — after your answer the run waits two minutes of silence for it, then ends and stops it with everything it started, nohup or not, so stopWorker(name) it when done. Returns the surface it created: stdin, status, and where its output goes.",
      ["name", "cmd"],
    ],
    [
      "agent",
      workerVerbs.agent,
      z.object({
        name: z.string().describe("unique among your own LIVING workers; it labels its messages"),
        dir: z.string().describe("its workdir"),
        task: z.union([z.string(), z.array(z.unknown())]).describe(
          'what it should do, in full — it sees none of your context. A string, or a list of strings and Attachments — ["match this mockup", await read(p)]: the picture is in its first request (a round trip saved, not tokens). A missing file fails this call and starts nothing.',
        ),
        procBudget: z.number().optional().describe(
          "processes it may use; default 3 — a repl, a worker it may start, and one spare to delegate",
        ),
        ttlSec: z.number().optional().describe(
          "seconds this child may run before it is stopped; default unbounded",
        ),
        loomDir: z.string().optional().describe(
          "its LOOM FOLDER, an ABSOLUTE path: its workdir library is <loomDir>/library, named in its prompt and readable and writable by it. Default: YOUR loom folder, inherited as its log folder is, so a child in a worktree still reads and writes your project's library. A relative path is refused; so is one outside your workdir, every --add-dir and your own loom folder. A missing folder is fine — created on first write",
        ),
        provider: z.string().optional().describe(
          "the model it runs on, as a --provider spec: bedrock:MODEL, anthropic:MODEL[@URL] or openai:MODEL@URL. Default: YOUR provider, inherited (a grandchild inherits its parent's). Fixed for its life, and its compactor runs on it too. A malformed spec fails this call and starts nothing",
        ),
        maxContext: z.number().optional().describe(
          'its context budget in tokens, a positive integer: it compacts at 0.7 x this. Default: YOUR max-context, inherited. A model with a smaller context window than that needs maxContext passed, because loom compacts at 0.7 x max-context and cannot recover from a "prompt too long" refusal',
        ),
      }),
      "Delegate to a sub-agent. It reports back on its own when it finishes or stops, so do not poll it. Costs one slot of your process budget and keeps the run alive only while it speaks — after your answer the run waits two minutes of silence for it, then ends and stops it. Send it a new request with workers.<name>.stdin(text) — the way to steer one rather than killing it. Returns the surface it created: stdin, status, and where its output goes.",
      ["name", "dir", "task"],
    ],
  ] as const
) {
  const t = spec(`startWorker.${verb}`, schema.describe(desc), {
    async: true,
    positional: [...positional],
  });
  attachHelp(fn, specHelp(() => t));
}

// `loadTools` is the OTHER CATEGORY, not a fourth kind of worker, so it is a global of its own: hanging
// it off `startWorker` would say it starts something, where it loads code into this repl and starts
// nothing. Its spec is the one place that says so before the call is written.
attachHelp(
  loadTools,
  specHelp(() =>
    spec(
      "loadTools",
      z.object({
        name: z.string().describe(
          "the key its exports land under, as tools.<name>.*; loading the same name again replaces the HANDLE and runs nothing, so the old instance stays resident with its timers and anything it spawned — unloadTools(name) is what runs a module's dispose(), and repl_stop is the only reset that reclaims",
        ),
        path: z.string().describe(
          "path to a .ts/.js module, resolved against your working directory",
        ),
      }).describe(
        "Load a local module's exports as tools.<name>.*. NO PROCESS: it is code in THIS repl, so it costs nothing from your process budget and no other repl of yours can see it — where a worker is yours and answers from all of them. Re-read each time, so an edit is picked up; it documents itself with ordinary JSDoc, or by exporting `spec` keyed by export name. There is no stopWorker for it: loading the same name again replaces the handle and runs nothing, unloadTools(name) drops the namespace and runs the module's dispose() if it has one, and repl_stop is what frees its timers, sockets and memory. Returns the SIGNATURE of everything it added — the same text help(tools.<name>.<fn>) renders — so what each one takes arrives with the call that created it.",
      ),
      { async: true, positional: ["name", "path"] },
    )
  ),
);

// `unloadTools` is `loadTools`' undo, and a GLOBAL beside it for the same reason: it belongs to the other
// CATEGORY, so a place under `startWorker` or a second meaning for `stopWorker` would say it ends a process.
// The description carries the caveat that keeps the verb honest — the NAMESPACE goes, the MODULE does not —
// because an agent reading "unload" will otherwise believe its timers went with it.
attachHelp(
  unloadTools,
  specHelp(() =>
    spec(
      "unloadTools",
      z.object({
        name: z.string().describe(
          "the loaded namespace to drop — the name you gave loadTools; a name nothing is loaded under answers false rather than throwing",
        ),
      }).describe(
        "Drop one loaded namespace: it awaits the module's own dispose() if the module exports a function by that name, then removes it from tools.<name> AND from help(tools). Returns a REPORT of what was cleaned up, or false if nothing is loaded under that name — so unloading twice is harmless and `if (await unloadTools(x))` reads correctly. A dispose() that THROWS is reported, not fatal: the namespace goes anyway. It does NOT unload the MODULE — the instance stays resident in this process, so whatever dispose() did not stop keeps running, now with no handle to reach it, and repl_stop is the only guaranteed reclaim, because it kills the process. Only an export named dispose is run: a cleanup called anything else is listed by help(tools.<name>) and is yours to call before unloading.",
      ),
      { async: true, positional: ["name"] },
    )
  ),
);

// `stopWorker` is a GLOBAL rather than a fourth member of `startWorker`, so it carries its own spec — and
// it ALWAYS takes a name. The no-argument sweep is gone, and dropping it cost nothing: a finished worker
// already holds no process slot (`Worker.procSpent` counts live children only) and no name (the refusal
// says "in use by a LIVE worker"), so all a sweep freed was the RECORD — and keeping that listed is a
// feature, because `help(workers.<name>)` names the log folder where what it did can still be read.
attachHelp(
  stopWorker,
  specHelp(() =>
    spec(
      "stopWorker",
      z.object({
        name: z.string().describe(
          "the worker to stop — a server, a shell command or a sub-agent, started from ANY repl of yours",
        ),
      }).describe(
        "Stop one worker, whichever kind it is and whichever of your repls started it: a server is CLOSED, and a shell worker or a sub-agent is KILLED with its subtree — so a long session does not accumulate processes. It works on one that has already FINISHED too, which drops the record still listing it. It answers by NAMING what it removed and the two things that outlive it — the log folder, and the name — or false if nothing was started under that name, so stopping the same name twice is harmless. It ALWAYS takes a name: there is no sweep, because a finished worker holds neither a slot nor its name. Loaded code is the other category and has its own verb: unloadTools(name) drops a namespace and runs the module's dispose(), while repl_stop is what actually reclaims what a module holds. It never deletes anything on disk: the log folder named in help(workers.<name>) outlives the worker.",
      ),
      { async: true, positional: ["name"] },
    )
  ),
);

// And the namespace itself answers `help(startWorker)`, which is the name an agent reaches for first — it
// is a function with a description as well, so leaving it silent would be a regression in the one place
// this change is most likely to be looked up.
attachHelp(
  workerVerbs,
  () =>
    "startWorker: agent, mcp, shell\n" +
    "  await startWorker.mcp(name, command, args?): an MCP server — a command, or an https:// url\n" +
    "  await startWorker.shell(name, cmd): a long-lived command; every line it prints is a message\n" +
    "  await startWorker.agent(name, dir, task, opts?): a sub-agent, which reports back on its own\n" +
    "  stopWorker(name) ends one again, taking its process with it — always by NAME, and it works on one\n" +
    "  that has already finished.\n" +
    "  Code is the other category and starts nothing: loadTools(name, path) loads a module as\n" +
    "  tools.<name>.* — no process; unloadTools(name) drops it again, and stops nothing.\n" +
    "  `startWorker` is a NAMESPACE, not a function: call one of the three. help(startWorker.mcp) for one.",
);
// ── exec ──────────────────────────────────────────────────────────────────────
// One form: the code is an AsyncFunction body, so `await` in user code works (inside
// a direct `eval` it would not — eval'd code does not inherit the async context).
//
// There is NO echo of the last expression, which is not the same rule as "the body's value is
// the output": an echo would have to guess at an expression statement's worth, and it cost an
// expression/body double-compile that made `await` behaviour depend on syntax. A `return` is
// explicit — the agent says which value is the answer, and says it once.
//
// ponytail: `let`/`const` are function-scoped here, so they do NOT persist across
// execs — bare `x = 1` and `globalThis.x` do (the body is sloppy mode), because each exec is a fresh
// `AsyncFunction` body sharing one `globalThis`. Real per-declaration persistence needs a source
// transform (swc/acorn) to rewrite `const x` as an assignment.
//
// WHERE THE RULE IS WRITTEN DOWN: `library/README.md`, under "Keeping things between repl_runs". NOT the
// `repl_run` tool description, which this comment used to claim — it says "a persistent repl" and stops
// there, so an agent reading only the description learns that state persists without learning which
// state. Verified in this repl: `globalThis.x` and bare `x =` both survive a later exec, a `const` from
// the previous exec is gone. Keep the two in step if either moves.
//
// THE BODY'S ONE PARAMETER, and the only one there will ever be: `literal`, the text payload the caller
// could not write INSIDE the code. It is a formal ARGUMENT of the compiled function, so it is never
// spliced into the source - `js/compile.ts` holds that invariant and its test does the asserting - and it
// is per EXEC: a later call with no `literal` sees `undefined`, not the previous one's value. A body that
// DECLARES `literal` itself (`const literal = ...`) is a PARSE error, reported before anything runs: that
// is the one ergonomic cost of the name, and it is deliberate (a collision you can see beats one you
// cannot), and it is what the tool description warns about.
// Deliberately NO exports: this is a program, spawned by `repl.ts`. Importing it no longer RUNS it — the
// loop below is under `import.meta.main` — but it still installs the repl's globals, so an importer
// gets a polluted `globalThis` for nothing. (Before, the loop took `Deno.stdin` at module scope, and a
// test that imported this file read and EXECUTED a repl's requests under `sh("deno task test")`.)

async function exec(
  id: string,
  code: string,
  literal?: string,
  env: Record<string, string> = {},
): Promise<void> {
  // Construction is separated from the call so a PARSE failure is distinguishable from a
  // SyntaxError thrown at runtime (a JSON.parse of bad input is not the same bug at all).
  let fn: (literal?: string) => Promise<unknown>;
  try {
    // The ONLY constructor call in this file, on purpose: `compile.ts` is where the payload is kept
    // OUT of the source, and its test reads back what was compiled. `tests/repl_literal_test.ts`
    // asserts this file constructs nothing itself.
    fn = compileBody(code).run;
  } catch (e) {
    emit({ event: "result", id, error: syntaxReport(code, e) });
    return;
  }
  let error: string | null = null;
  let parts: Part[] | undefined;
  // What `encode` converted rather than refused (`js/value.ts`), for the call's `[meta] coerced`.
  let coerced: string | undefined;
  try {
    // THE EXEC'S ASYNC SCOPE, and the only thing it is for: `sh` asks it which exec a call was made
    // under, so the work a body abandons is reported in the result of the call that started it and in
    // no other. A module-level "current exec" cannot do this — several execs run at once (see
    // `onRequest`), so it would name whichever started last. Measured 2026-10-12: the store survives
    // awaits, timers and a call into a helper an EARLIER exec defined, and costs nothing measurable
    // (200k awaits: 8.4ms with a store against 12.8ms without — the noise is larger than the effect).
    //
    // The body's return value IS the output. An async function auto-awaits a returned promise, so
    // `return workers.x.y()` resolves before this line completes — no promise detection anywhere.
    // THE PAYLOAD GOES IN AS AN ARGUMENT, here and nowhere else: one value, no escaping, byte-identical.
    const returned = await execScope.run({ id, env }, () => fn(literal));
    try {
      const made: Coercion[] = [];
      parts = encode(returned, made);
      coerced = coercedSummary(made);
    } catch (e) {
      // The code SUCCEEDED and only its value is undeliverable, which the message has to say or the
      // agent will re-run work whose side effects already landed.
      error = valueError(e);
    }
  } catch (e) {
    error = e instanceof Error ? (e.stack ?? e.message) : String(e);
    if (/is not a function/.test(error) && /\bworkers\./.test(code)) {
      error += "\n[loom] hint: a worker's tool calls are async — did you forget `await`?";
    }
    // A dynamic import resolves against THIS file, not the workdir — so `import('./x.ts')`
    // looks for `loom/repl/x.ts` and the "not found" path is a puzzle unless we say why.
    if (/Module not found/.test(error) && /import\(\s*['"`]\.{1,2}\//.test(code)) {
      error += "\n[loom] hint: a relative import resolves against the harness, not your workdir. " +
        `Use an absolute file URL: import(new URL("file://" + await Deno.realPath("./x.ts")).href).`;
    }
  }
  // The body is over, so whatever it started is now either somebody's or nobody's. Decided HERE, once,
  // whether the body returned, threw, or both. See `settleWork`.
  const left = settleWork(id);
  // PARTS on the wire, not one string: the harness builds blocks from them (loom/blocks.ts) and never
  // parses text looking for an image. Absent when there is nothing, as an empty value always was.
  emit({
    event: "result",
    id,
    error,
    ...(parts?.length ? { parts } : {}),
    ...(coerced ? { coerced } : {}),
    ...(left.background.length ? { background: left.background } : {}),
    ...(left.resources ? { resources: left.resources } : {}),
  });
}

// ── request loop ──────────────────────────────────────────────────────────────
// Only as a PROGRAM. Importing this file reads no stdin and opens no channel.
function onRequest(req: Record<string, unknown>): void {
  switch (req.op) {
    // Starting anything re-pushes, and so does a spawn or a purge; the prompt never changes. It
    // carries BOTH halves of `workers`: the tool specs, and this agent's stdin workers
    // (`syncStdinWorkers`).
    case "catalogue":
      catalogue = req.tools as ToolSpec[];
      syncStdinWorkers((req.workers ?? []) as WorkerInfo[]);
      g.workers = buildWorkers(catalogue, stdinWorkers, serverStatus);
      break;
    case "exec": {
      // `literal` is the payload the harness carried beside the code. Anything that is not a string is
      // treated as absent rather than stringified: a coerced payload would be a silent corruption, and
      // the only sender is the harness's own `Repl.run`, which passes the tool argument through.
      // Deliberately NOT awaited: the loop must stay responsive while an exec runs, so `repl_stop`
      // and the next exec are never queued behind a slow body. Several may now be in flight at
      // once, which is why the `result` carries the id back — it says WHICH exec finished, and the
      // harness has more than one caller waiting.
      //
      // Note what this does NOT need protecting from: a body spinning in a synchronous loop cannot
      // be interleaved with anything, because it holds the event loop and no request is handled.
      // THE ENVIRONMENT THIS EXEC CARRIES (`req.env`: the PII values the call named, each as
      // `LOOM_PI_<name>`, and `LOOM_PI`) rides the exec scope (`execScope`) - `Deno.env.get` and
      // `sh` read it there, so two execs of one repl do not see each other's and nothing outlives the call.
      // Every name this carries is `LOOM_PI_*`, and the child's boot environment has no `LOOM_` variable
      // (`mustScrub` removed them at spawn) - so nothing delivered can shadow anything booted.
      const wanted: Record<string, string> = {};
      if (req.env && typeof req.env === "object") {
        const incoming = req.env as Record<string, unknown>;
        for (const [k, v] of Object.entries(incoming)) wanted[k] = String(v);
      }
      exec(
        String(req.id ?? ""),
        String(req.code ?? ""),
        typeof req.literal === "string" ? req.literal : undefined,
        wanted,
      );
      break;
    }
    case "exit":
      Deno.exit(0);
      break;
    default:
      emit({ event: "result", id: String(req.id ?? ""), error: `unknown op ${req.op}` });
  }
}

if (import.meta.main) {
  // The socket closing is a harness that may have been SIGKILLed and will never read the group file, so the
  // repl kills what it lists itself before it exits (`../cmdgroups.ts`).
  await connect(onRequest, bindLoom, () => commandGroups.killAll());
  // THE BASELINE for the resource report, taken HERE and not one line earlier: `connect` opens the
  // channel, whose socket is a resource like any other, so a baseline taken in `bindLoom` would report
  // it as something the first body opened. This is the repl's own steady state; everything after it
  // belongs to the agent.
  knownResources = resourceTable();
}
