// The two roots the agent sees — `workers` and `tools` — and the records they render from.
//
// This is the READ side of both namespaces: what one worker IS (`workerMeta`), and the builders that turn
// a catalogue into an object with help on it. It holds no globals and calls no verb, which is exactly the
// boundary: the WRITE side stays in `../js_repl.ts`, because every writer of these records also assigns
// `globalThis.workers` and reads the mutable `catalogue` that a push replaces. `buildWorkers` takes the
// catalogue as an ARGUMENT — it always did, and that is what let this half move at all.

import { attachHelp, help, specOf, toolFn } from "./help.ts";
import { member, signature, type ToolSpec } from "../verbspecs.ts";

/**
 * What one worker IS, beside the surface it exposes: its KIND, and where its output goes.
 *
 * **The log path is here because losing it was measured to cost more than carrying it.**
 * `describe().logDir` was how an agent found where a worker's output went, and the handle it hung off is
 * gone with the rename — leaving an agent to construct a run-folder path by hand, which it gets wrong.
 * The path is decided when the worker starts and never changes, so it is legitimately DOCUMENTATION
 * rather than state: `help(workers.<name>)` names it for a shell worker or a sub-agent, and `stopWorker`'s
 * answer for every kind. It is reported by the HARNESS with the start (`/worker/spawn`, `/mcp/mount`) rather
 * than derived here, because a second place that computes
 * the run layout is a second place that can be wrong about it. For a shell worker or a sub-agent it also
 * arrives in the catalogue push (`WorkerInfo`), so a repl that did not start one can still say where it
 * writes.
 */
interface WorkerMeta {
  kind: "mcp" | "shell" | "agent";
  /** The worker's folder in the run tree. Absent for an MCP namespace this repl did not start itself (the
   * harness's own, or one another repl of this agent started — a tool spec carries no folder). A shell
   * worker or a sub-agent always has one, whichever repl started it, because `WorkerInfo` carries it. */
  logDir?: string;
  /** The harness's accounting key (`w-3`), for the two stdin routes. The agent never sees it: the NAME
   * it chose is the address, and it is what that worker's messages are labelled with. */
  id?: string;
  /** One line saying what it is for, from what already says so: an MCP server's `initialize` instructions, a
   * shell worker's command, a sub-agent's task. Absent when there is none — nothing is invented. A shell
   * worker's or sub-agent's arrives with every push; a server's, like its `logDir`, only in the repl that
   * started it, since a tool spec carries neither. */
  description?: string;
}

/** What this repl knows about its agent's workers, by name: what it started itself, plus every shell
 * worker and sub-agent the harness has told it about (`syncStdinWorkers`). */
export const workerMeta: Record<string, WorkerMeta> = {};

/** The stdin workers — a shell command and a sub-agent — as `workers.<name>` objects. Rebuilt from the
 * HARNESS's own list on every catalogue push, which is what makes them agent-level: see
 * `syncStdinWorkers`. */
export const stdinWorkers: Record<string, Record<string, unknown>> = {};

/**
 * The `workers` namespace: every supervised process this agent owns, addressed by the NAME the agent chose.
 *
 * A catalogue push REPLACES `g.workers`, so the stdin handles are carried across every rebuild — without
 * that, starting a server after `startWorker.shell("tail", …)` would silently wipe `workers.tail` and the
 * agent would watch its own worker vanish for no reason. Loaded tools are NOT carried here and never were
 * part of this root: they have one of their own, which is the split this namespace exists on the far side
 * of.
 */
export function buildWorkers(
  specs: ToolSpec[],
  stdin: Record<string, Record<string, unknown>> = {},
  /** `workers.<server>.status()`, asked of the harness — passed in because this half calls no verb. */
  serverStatus?: (name: string) => Promise<string>,
): Record<string, unknown> {
  const root: Record<string, Record<string, unknown>> = { ...stdin };
  /** Servers whose process has ended, and how — from the push (`ToolSpec.ended`). */
  const ended: Record<string, string> = {};
  for (const t of specs) {
    // A catalogue spec always names its server; `server` is optional only so a bare global like
    // `read` can share the type without inventing one.
    if (!t.server) continue;
    const ns = root[t.server] ??= {};
    ns[t.name] = toolFn(t);
    if (t.ended) ended[t.server] = t.ended;
  }
  for (const [name, ns] of Object.entries(root)) {
    // A stdin worker carries its own renderer, attached where it was built: its two members are a surface
    // to describe rather than a list of tools to index.
    if (Object.hasOwn(stdin, name)) continue;
    // `status()` on a SERVER too, as the other two kinds have it — the live answer to "did it die?".
    // A server's OWN tool called `status` wins: that is the surface it advertised, and shadowing it with
    // ours would make one of its tools uncallable.
    if (serverStatus && !Object.hasOwn(ns, "status")) {
      const status = () => serverStatus(name);
      attachHelp(
        status,
        () =>
          `workers.${name}.status() -> string\n  Its state right now: running while its process lives; ` +
          `exited or failed once it has ended on its own; stopped once stopWorker has dropped it.`,
      );
      // NOT ENUMERABLE: `Object.keys(workers.<server>)` is its TOOL list — what the server advertised —
      // and agent code and tests both read it that way. `serverHelp` names `status()` separately.
      Object.defineProperty(ns, "status", { value: status, enumerable: false, configurable: true });
    }
    attachHelp(ns, () => serverHelp(name, ns, ended[name]));
  }
  attachHelp(root, () => inventory(root, ended));
  return root;
}

/**
 * A namespace's TOOLS as its help shows them — which is also what starting or loading it returns: each tool's
 * typed one-line signature (`?` on an optional argument) with its description's first clause under it, then
 * the call that gives one tool's full docs. A NAME IS NOT A SURFACE: an agent shown only `post` guessed its
 * arguments, and a guessed call can change state. Sorted, because a loaded module's exports arrive sorted (a
 * module namespace object orders its keys), so sorted is the one order a server and a module can share. A
 * tool with no spec shows its help's first line, its call shape.
 *
 * A tool whose arguments carry prose gets a line naming the call that shows it. A typed signature looks
 * complete, and the prose is where a unit or a meaning lives: on a structured-answer task, 46 of 60 rollouts
 * shown only signatures never read the answer tool's help and scored 0.68 on the graded figures, against 0.86
 * for the 14 that read it; one task's three all answered in `incidents` where the argument doc said `USD`.
 */
function toolLines(root: string, name: string, ns: Record<string, unknown>): string {
  const tools = Object.keys(ns).filter((k) => typeof ns[k] === "function").sort();
  const lines = tools.map((k) => {
    const t = specOf(ns[k]);
    if (!t) return help(ns[k]).split("\n")[0];
    const documented = Object.values<{ description?: string }>(t.inputSchema?.properties ?? {})
      .filter((v) => v.description).length;
    return [
      signature(t, true),
      firstClause(t.description),
      documented &&
      `help(${root}.${name}${member(k)}) documents its ${documented} argument${
        documented === 1 ? "" : "s"
      }.`,
    ].filter(Boolean).join("\n  ");
  });
  return [...lines, `help(${root}.${name}.<tool>) for one tool's full docs.`].join("\n\n");
}

/** Text up to its first line break or sentence end: what a one-line listing shows of a description. */
export function firstClause(text?: string): string | undefined {
  return text?.trim().split(/\n|(?<=[.;])\s/)[0] || undefined;
}

/** A description as an inventory line shows it: at most `LINE` characters, a longer one cut with `…`. */
const LINE = 120;
const short = (s: string) => s.length > LINE ? s.slice(0, LINE - 1) + "…" : s;

/** How many tools a namespace has: its functions, the same filter `toolLines` lists. */
const count = (ns: Record<string, unknown>) => {
  const n = Object.keys(ns).filter((k) => typeof ns[k] === "function").length;
  return `${n} tool${n === 1 ? "" : "s"}`;
};

/**
 * One SERVER worker's surface: what you can call under it. No log folder: a failed call names the server's
 * stderr log (`McpConnection.callTool`), and so do a crash notice and `stopWorker`'s answer — so this text,
 * which is also what a start returns, is the same in every run.
 */
function serverHelp(name: string, ns: Record<string, unknown>, ended?: string): string {
  return `workers.${name} (${kindOfWorker(name)}${endedNote(ended)}): ${count(ns)}${
    Object.hasOwn(ns, "status") && !Object.keys(ns).includes("status")
      ? `\n  workers.${name}.status() is its live state: running, exited, failed or stopped`
      : ""
  }\n\n${toolLines("workers", name, ns)}`;
}

/** A worker's kind. A namespace that arrived in the catalogue without this repl starting it is a server:
 * the harness's own, or one of this agent's started from another of its repls. */
export function kindOfWorker(name: string): string {
  return workerMeta[name]?.kind ?? "mcp";
}

/** Where a worker's output goes — see `WorkerMeta`, which is where the reasoning is. */
export function whereItLogs(name: string): string {
  const d = workerMeta[name]?.logDir;
  if (d) return `log folder: ${d}`;
  return "log folder: not named here — this repl did not start it";
}

/**
 * `help(workers)` — THE INVENTORY: every worker, its kind, and nothing else.
 *
 * There is no listing verb, deliberately: `help` answers "what can I call", which is static, and a CALL
 * answers "what is going on" — `workers.<name>.status()`, on every kind (a server's is `buildWorkers`'s). A help string that
 * differed on every call would not be documentation, and this is the rule that also kept `repl_list`
 * native: a state view that lives inside the thing it reports on cannot report that thing being broken.
 *
 * Repls are absent for the same reason, and it is not an omission: `repl_list` lists them, from outside. A
 * repl is not a worker — `repl_run` and `repl_stop` address repls, and a repl is what a worker is started
 * FROM.
 *
 * The verbs that FILL this namespace are named here too, because "what can I call" and "how do I add to
 * it" are one question, and so is `loadTools`, which is the OTHER root — an agent that reads one inventory
 * should not have to guess that the other exists. Nothing is listed as available-to-start, because nothing
 * is declared anywhere: a worker exists when agent code names its command, and the LIBRARY is what says
 * which servers this machine has and what to spell.
 */
/** `, exited code=0 — stopWorker(name) drops it` for an ended server; nothing for a live one. */
function endedNote(ended?: string): string {
  return ended ? `, ${ended} — its process is gone; stopWorker drops the record` : "";
}

function inventory(
  root: Record<string, Record<string, unknown>>,
  ended: Record<string, string> = {},
): string {
  const names = Object.keys(root).sort();
  const started = names.length
    ? names.map((n) => {
      const about = workerMeta[n]?.description;
      return `workers.${n}: ${kindOfWorker(n)}${ended[n] ? ` (${ended[n]})` : ""}${
        about ? ` — ${short(about)}` : ""
      }`;
    }).join("\n")
    : "workers: (none started)";
  return `${started}` +
    `\nstartWorker.mcp(name, command, args?, opts?): start an MCP server — a command path, or an` +
    ` https:// url for a remote one. A library entry names the servers you have.` +
    `\nstartWorker.shell(name, cmd): a long-lived command; every line it prints reaches you as a message` +
    `\nstartWorker.agent(name, dir, task, opts?): a sub-agent, which reports back on its own` +
    `\nstopWorker(name): stop one worker, whichever kind, from whichever repl of yours started it — its` +
    ` process goes with it. Always by NAME, and it works on one that has already finished, which drops` +
    ` the record still listing it.` +
    `\nloadTools(name, path) is the other category: a local module as tools.<name>.* — no process, this` +
    ` repl only, and help(tools) lists what is loaded.` +
    `\nhelp(workers.<name>): one worker's surface, and where its output goes`;
}

/** Namespaces `loadTools` created, in THIS repl. Keyed by name, so loading the same name again replaces
 * the HANDLE and nothing more — a reload runs NOTHING of the old instance's. `unloadTools` is what drops a
 * name from here, and it is THIS OBJECT that has to forget rather than `g.tools`: the root is REBUILT from
 * it on every load, so a hand-rolled `delete tools.x` is undone by the next unrelated load. */
export const loadedTools: Record<string, Record<string, unknown>> = {};

/** Each loaded module's own one line — the first clause of its `@module` doc comment — by name. Set (or
 * cleared) on every load, so a reload of a module that lost its comment shows none. */
export const moduleDocs: Record<string, string> = {};

/**
 * The `tools` root: what this repl has LOADED, and nothing else.
 *
 * Rebuilt on every load rather than mutated in place, for the same reason `buildWorkers` is: `attachHelp`
 * has to run over the root and over each namespace, and one function doing it in one place is what stops a
 * namespace arriving without its help. The namespace OBJECTS are carried across, so a reference an agent
 * took before a later load still works.
 *
 * No catalogue and no harness in sight, which is the point: this root is repl-local by PHYSICS — JS
 * objects in one process's memory — where every worker is the agent's and answers from all of its repls.
 */
export function buildTools(
  loaded: Record<string, Record<string, unknown>>,
): Record<string, unknown> {
  const root: Record<string, Record<string, unknown>> = { ...loaded };
  for (const [name, ns] of Object.entries(root)) attachHelp(ns, () => toolsHelp(name, ns));
  attachHelp(root, () => toolsInventory(root));
  return root;
}

/** One loaded module's surface: what you can call under it, and the two facts that make it not a worker —
 * it is THIS repl's, and there is nothing to stop. */
function toolsHelp(name: string, ns: Record<string, unknown>): string {
  // A non-function export is reachable as `tools.<ns>.<key>` but has no signature: named, in one clause.
  const values = Object.keys(ns).filter((k) => typeof ns[k] !== "function" && k !== "spec").sort();
  return `tools.${name}: ${count(ns)}${
    values.length ? `, plus ${values.length} non-callable: ${values.join(", ")}` : ""
  }\n  ` +
    `loaded code in THIS repl: no process, no log folder, and another repl of yours cannot see it. ` +
    `loadTools(${
      JSON.stringify(name)
    }, path) again replaces this handle and runs nothing; unloadTools(${
      JSON.stringify(name)
    }) drops it, awaiting this module's dispose() first if it exports one. Either way the old instance ` +
    `stays RESIDENT — repl_stop is what frees its timers, sockets and memory.\n\n` +
    toolLines("tools", name, ns);
}

/**
 * `help(tools)` — THE INVENTORY of loaded code: every name, and the verb that adds one.
 *
 * Same rule as `help(workers)`: `help` answers "what can I call", which is static. Nothing here has a
 * status to report — loaded code cannot be running or parked or exited — and that absence is most of why it
 * is a category of its own rather than a fourth kind of worker.
 */
function toolsInventory(root: Record<string, Record<string, unknown>>): string {
  const names = Object.keys(root).sort();
  const listed = names.length
    ? names.map((n) => {
      const k = Object.keys(root[n]).length;
      const about = moduleDocs[n];
      return `tools.${n}: ${k} export${k === 1 ? "" : "s"}${about ? ` — ${short(about)}` : ""}`;
    }).join("\n")
    : "tools: (nothing loaded)";
  return `${listed}` +
    `\nloadTools(name, path): a local module's exports, as tools.<name>.* — no process, and it lives in` +
    ` THIS repl only` +
    `\nunloadTools(name): drop one — it awaits the module's dispose() if it exports a function by that` +
    ` name, then takes the namespace off this list and off tools.<name>` +
    `\nhelp(tools.<name>): one module's surface, and its export names — which is where a cleanup called` +
    ` something else is found, to call yourself before unloading. The MODULE stays resident either way, so` +
    ` repl_stop is the only guaranteed reclaim.`;
}
