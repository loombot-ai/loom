// The run folder: ONE FOLDER PER AGENT, the same shape at every depth.
//
// Xiaohu, 2026-09-22, and the design is tracking:run-folder-layout: you navigate by
// NAME and never decode a worker id to find something. An agent folder holds its own conversation, its
// own logs, and a folder per kind of child it can have.
//
//     run-<ts>/
//       run.json                      written at START: pid, startedAt, provider; sealedAt at close (prune_runs.ts),
//                                     frontEnd (session.ts: the resume notice across front ends)
//       meta.json                     the run summary — the entry point, unchanged in shape
//       prompt/
//         system-<sha8>.md            the system prompt, once per DISTINCT prompt in the run
//         tools-<sha8>.json           the tool schemas that went with it
//       root/                         the root agent. EVERY agent folder has this shape.
//         meta.json                   which prompt it used, and its worker id
//         trace/
//           trace.jsonl               its CURRENT transcript, system message removed
//           history-1.jsonl             what its 1st compaction removed, in order
//           quarantined-1.jsonl         attachments a refusal set aside (AgentWorker #quarantine)
//           usage.jsonl               every model call's tokens, one line per call
//         log/handoff.log             what it said upward
//         repl/default/{stdout,stderr}
//         mcp/<server>/stderr
//         compact/1/                  a compaction fork — a fork is an agent, so it is one of these
//         worker/<name>/{stdout,stderr}   a shell worker: no transcript, just its streams
//         agents/<name>/              sub-agents, same shape, recursively
//
// **A FINISHED FILE IS KEPT AS `<name>.gz`** in a session's run (`run_gzip.ts`): an archive once its compaction
// is over, every stream of an agent folder when its worker is released. Every reader opens `<name>` as either
// form (`run_gzip.ts` `readRunFile`), so the names above are still the names a reader uses.
//
// **There is no main.jsonl, and no <id>-<name>.jsonl.** The old layout was recursive on one side and
// flat on the other: logs nested by agent while traces sat at the run root with the hierarchy encoded
// in filenames, so reading one agent's conversation beside its own logs meant translating
// "agent-loombot-login-w-6" (a directory) into "w-6-loombot-login.jsonl" (a file somewhere else) by hand.
// Nothing reads the old shape any more and there is no fallback (Xiaohu: old runs do not have to stay
// readable) — one layout, no conditionals.
//
// **Every path in the run folder comes from here.** Paths are strings, so a second site that spells a
// folder by hand is invisible to the compiler and stays wrong until someone reads a trace. The
// functions that CREATE a folder do the mkdir themselves for the same reason: a LogSink whose
// directory is missing swallows the error by design (see output.ts), so an uncreated folder is a
// silently empty log rather than a failure.
import { join } from "@std/path";

/** The file every agent's current transcript lives in, inside its own trace/ folder. */
export const TRACE_FILE = "trace.jsonl";

/** Every model call's tokens, one JSON line per call, inside the agent's own trace/ folder (`traces.ts`
 * `UsageLog`). Beside `trace.jsonl` because it is the same kind of record: what this agent did, as it did it. */
export const USAGE_FILE = "usage.jsonl";

/** An agent's log file, RELATIVE to its folder: the sink is <agent>/log/handoff.log. */
export const AGENT_LOG = join("log", "handoff.log"); // declared as an AgentFile below

/**
 * Written into the run folder at START (the rest of the run's metadata is written at close, so a crash
 * loses it), and given `sealedAt` by the run's own close (`prune_runs.ts` `sealRun`): a SEALED run is the
 * only kind `loom --doctor` offers to prune.
 */
export const RUN_START_FILE = "run.json";

/** Per-agent meta: the prompt hash it used and the worker id that ran it. */
export const AGENT_META = "meta.json";

/**
 * WHAT A FILE'S WRITER DOES WHEN IT IS FINISHED WITH IT, which is what `run_gzip.ts` needs to know to keep it
 * gzipped: a WHOLE file is written whole (a later writer replaces it), an APPEND stream only ever grows (a
 * later writer adds to it), and `{ kept }` is a file that stays plain, with the reason.
 */
export type AgentFileFinal = "whole" | "append" | { kept: string };

/** One file of an agent folder: the folder it sits in, its name, and what happens to it when final. */
export interface AgentFile {
  /** Path segments below the agent folder; `"*"` is one child folder per name (a repl, a server). */
  dir: readonly string[];
  /** The file name, or the pattern a numbered name matches. */
  name: string | RegExp;
  /** A name the pattern matches, for a test that builds the tree from this list. */
  example?: string;
  final: AgentFileFinal;
}

/** A repl's folder, one per name: `<agent>/repl/<name>/` (`replLogDir`), holding a process's two streams. */
const REPL_FOLDER = ["repl", "*"] as const;

/**
 * THE TREE ABOVE, AS DATA: every file an agent folder holds of its own (its children's folders —
 * `agents/`, `compact/`, `worker/` — are agent folders of their own and hold the same list). A shell
 * worker's folder is the same shape with only its two streams. `run_gzip.ts` `finalStreamsOf` walks THIS,
 * so a new stream declared here is compressed when its worker is released, and `tests/run_gzip_test.ts`
 * fails for one that is neither compressed nor `kept` with a reason.
 */
export const AGENT_FILES: readonly AgentFile[] = [
  { dir: ["trace"], name: /^history-\d+\.jsonl$/, example: "history-1.jsonl", final: "whole" },
  {
    dir: ["trace"],
    name: /^quarantined-\d+\.jsonl$/,
    example: "quarantined-1.jsonl",
    final: "whole",
  },
  { dir: ["trace"], name: TRACE_FILE, final: "whole" },
  { dir: ["trace"], name: USAGE_FILE, final: "append" },
  { dir: REPL_FOLDER, name: "stdout", final: "append" },
  { dir: REPL_FOLDER, name: "stderr", final: "append" },
  { dir: ["mcp", "*"], name: "stderr", final: "append" },
  // A shell worker's folder (`shellWorkerDir`): its two streams and nothing else.
  { dir: [], name: "stdout", final: "append" },
  { dir: [], name: "stderr", final: "append" },
  {
    dir: ["log"],
    name: "handoff.log",
    final: {
      kept: "takes late lines after a stop (a compaction failure logged after stop(), " +
        "worker/output.ts LogSink.writeLine), so its writer never declares it final",
    },
  },
  { dir: [], name: AGENT_META, final: { kept: "kilobytes, written at the session's close" } },
];

/**
 * Folders under an agent that belong to SOMEBODY ELSE or are not log output.
 *
 * logBytesOf() answers "is this worker doing anything" and stops at these: a child has its own
 * describe() entry with its own number, and counting it in the parent would report the same bytes at
 * every level of the tree. trace/ is here too — it is written once at close, so counting it would make
 * a finished agent look busy at the exact moment it stopped being.
 */
export const NOT_MY_OUTPUT: readonly string[] = ["agents", "compact", "worker", "trace"];

/** One path segment, from a name the AGENT chose. startWorker.agent("../..", ...) would otherwise
 * climb out of the tree it is supposed to be nested in. */
function segment(name: string): string {
  const s = name.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^[.]+/, "");
  return s || "unnamed";
}

/**
 * Claim a FRESH folder: <parent>/<base>, or <base>-2, <base>-3... if that name is taken.
 *
 * The only place a collision can arise is a name, since names replaced ids in paths — two sub-agents
 * called "scraper" in one run used to be told apart by the id in the folder name. Decided as the -2
 * suffix (design, decision 4), and the suffix has to be allocated against the FILESYSTEM rather than a
 * counter in memory: a folder survives its worker's stopWorker() on purpose, so the record a counter would
 * live in is gone while the directory it named is still there.
 *
 * mkdir NON-recursively, so AlreadyExists is the collision and the claim is atomic — two workers
 * spawned in the same tick cannot both win the same name.
 */
function claim(parent: string, base: string): string {
  Deno.mkdirSync(parent, { recursive: true });
  for (let n = 1;; n++) {
    const dir = join(parent, n === 1 ? base : base + "-" + n);
    try {
      Deno.mkdirSync(dir);
      return dir;
    } catch (e) {
      if (!(e instanceof Deno.errors.AlreadyExists)) throw e;
    }
  }
}

/** <run>/root/, created. One root per run, so it is never suffixed — it is THE entry point. */
export function rootAgentDir(run: string): string {
  const dir = join(run, "root");
  Deno.mkdirSync(dir, { recursive: true });
  return dir;
}

/** <parent>/agents/<name>/, created, suffixed if that name is taken. */
export function subAgentDir(parentDir: string, name: string): string {
  return claim(join(parentDir, "agents"), segment(name));
}

/** <parent>/worker/<name>/, created, suffixed if that name is taken. A shell worker is not an agent
 * — it holds its two streams and nothing else — so it gets no trace/ and no log/. */
export function shellWorkerDir(parentDir: string, name: string): string {
  return claim(join(parentDir, "worker"), segment(name));
}

/**
 * <parent>/compact/<n>/, created — the next free number under this agent.
 *
 * A compaction fork IS an agent (design, decision 3): the ARCHIVE is the parent's own removed history
 * and lives in <parent>/trace/history-<n>.jsonl, while the fork has a conversation of its own and so
 * gets a full agent folder here. Numbered rather than named because "compact-w-1-2" is exactly the kind
 * of name this layout deletes.
 *
 * The number is allocated HERE, against the filesystem, and is therefore the parent's nth FORK rather
 * than its nth compaction. Those coincide unless a compaction fails between writing its archive and
 * spawning a fork (the archive is written first, deliberately — see AgentWorker.#compact), in which
 * case compact/2 sits beside history-3.jsonl. The fork folder is authoritative for the fork and the
 * archive names its own compaction; neither is derived from the other.
 */
export function compactionAgentDir(parentDir: string): string {
  const parent = join(parentDir, "compact");
  Deno.mkdirSync(parent, { recursive: true });
  for (let n = 1;; n++) {
    const dir = join(parent, String(n));
    try {
      Deno.mkdirSync(dir);
      return dir;
    } catch (e) {
      if (!(e instanceof Deno.errors.AlreadyExists)) throw e;
    }
  }
}

/** <agent>/repl/<name>/, created. NOT claimed: a repl has no id and a stopped one started again under
 * the same name is the same repl to the agent, so it appends to the log it already had. */
export function replLogDir(agentDir: string, name: string): string {
  const dir = join(agentDir, "repl", segment(name));
  Deno.mkdirSync(dir, { recursive: true });
  return dir;
}

/** <agent>/mcp/<server>/, created. Not claimed, for the reason a repl is not: a server unmounted and
 * mounted again under the same name is the same server to the agent. */
export function mcpLogDir(agentDir: string, name: string): string {
  const dir = join(agentDir, "mcp", segment(name));
  Deno.mkdirSync(dir, { recursive: true });
  return dir;
}

/** <agent>/trace/, created — the conversation and its archives. A FOLDER, not a file, because the
 * conversation is already more than one artefact (design, decision 5). */
export function traceDirOf(agentDir: string): string {
  const dir = join(agentDir, "trace");
  Deno.mkdirSync(dir, { recursive: true });
  return dir;
}

/** The run's shared prompt folder, under every run. ONE declaration: `promptDirOf` creates it
 * and a reader that must NOT create it (an audit, a doctor) joins this name.
 */
export const PROMPT_DIR = "prompt";

/** <run>/prompt/, created — shared by every agent in the run, keyed by content. */
export function promptDirOf(run: string): string {
  const dir = join(run, PROMPT_DIR);
  Deno.mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * The first 8 hex of SHA-256 — how prompt/ is keyed.
 *
 * CONTENT-addressed rather than one system.md per run, because "every agent shares one prompt" is true
 * today and not guaranteed: buildSystem folds in the allowSh wording and the workdir's own library
 * listing, and a sub-agent working in a git WORKTREE names its parent's loom folder's library by
 * absolute path (`startWorker.agent`'s `loomDir`) — so its prompt
 * legitimately differs from the root's. Measured across 14 runs on this machine: exactly one distinct
 * prompt per run, 13,703-14,476 chars. So the common case is one file, which is what was asked for, and
 * the hash is what keeps "shared" a measured fact instead of an assumption that fails silently.
 *
 * 8 hex is 4 bytes: these are cache keys inside one run folder, not a content store.
 */
export async function sha8(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest).slice(0, 4)].map((b) => b.toString(16).padStart(2, "0")).join(
    "",
  );
}
