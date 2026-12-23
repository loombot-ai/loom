// THE BACKEND `loom acp` DRIVES: one `LiveSession` (`./live.ts`, the lifecycle task mode shares) per ACP session,
// opened like the CLI's interactive mode, so the agent loop, system prompt, repl, library, sub-agents, compaction
// and MCP workers are loom's own. What this file adds is the ACP side: the client's MCP servers, a prompt as one
// turn, its usage, its trajectory, and how it ended as a stop reason — or a JSON-RPC error for a provider error
// that outlived its retries (ACP has no "error" stop reason; task mode exits 1 for the same thing).
//
// A CLIENT'S DEADLINE: Harbor sends no `session/cancel` and no signal on its agent timeout (measured: the
// container is torn down), so `ttlSec` (`--task-ttl` / `LOOM_TASK_TTL`), counted from process start, ends the
// turn and closes the session first; live persistence covers a SIGKILL.
import { join } from "@std/path";
import { agentOptions, type LoomArgs } from "../flags.ts";
import { loadSession as loadStored, sessionPath } from "../sessions.ts";
import { USAGE_FILE } from "../layout.ts";
import { GZIP_SUFFIX, readRunText } from "../run_gzip.ts";
import type { UsageLine } from "../traces.ts";
import {
  type AcpMcpServer,
  type Backend,
  fromAcp,
  modelValueOfSpec,
  mountCalls,
  replay,
  RPC,
  RpcError,
  type StopReason,
  type Update,
  type Usage,
} from "./protocol.ts";
import { LiveSession, PROVIDER_ERROR_NOTICE } from "./live.ts";
import { taskEntryRead } from "../library.ts";
import { sweepAtStart } from "../start_notes.ts";

/** The JSON-RPC error code of a prompt that ended on a provider error (in the implementation-defined range). */
export const PROVIDER_ERROR_CODE = -32001;

export interface BackendConfig {
  args: LoomArgs;
  /** The spec a new session starts on: `--provider`, else `LOOM_ACP_PROVIDER`, else the config default. */
  defaultSpec?: string;
  /** Resolve a spec (or entry name) into what `Session.open` needs, or throw a sentence. */
  resolve: (
    spec: string | undefined,
  ) => { spec: string; entry?: { maxContext?: number; maxTokens?: number } };
  /** Where each session's conversation, run folder and trajectory go (`LOOM_ACP_TRACE_DIR`); absent = `<cwd>/.loom`. */
  traceDir?: string;
  /** The system library root (`LOOM_SYSTEM_LIBRARY`, possibly composed with `LOOM_EXTRA_LIBRARY`). */
  systemLibraryDir?: string;
  /** Wall clock for the whole process, from `startedAt`: the turn in flight is ended and the session closed. */
  ttlSec?: number;
  startedAt?: number;
  version: string;
  log: (line: string) => void;
}

interface Entry {
  cwd: string;
  servers: AcpMcpServer[];
  /** The RESOLVED spec, once something resolved: what the session advertises, and whether it can open. */
  spec?: string;
  /** The choice AS GIVEN - an entry name, a one-off, or `undefined` for the default - resolved again at the
   * open. Never the resolved spec: an entry's is `NAME:MODEL`, which the resolver reads as a one-off
   * naming no protocol. */
  pick?: string;
  live?: LiveSession;
  /** A LOADED session's stored conversation, which it goes on in; absent = a new one (`#open` picks it). */
  sessionFile?: string;
}

/**
 * What every agent in the run billed between two instants: each agent's `usage.jsonl` (`UsageLine`, one row per
 * model call attempt) under the run folder. From disk, because a sub-agent stopped before the prompt ended takes
 * its live counters with it.
 */
export async function usageBetween(runDir: string, from: number, to: number): Promise<Usage> {
  const u = { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, cachedWriteTokens: 0 };
  const walk = async (dir: string): Promise<void> => {
    const entries = await Array.fromAsync(Deno.readDir(dir)).catch(() => [] as Deno.DirEntry[]);
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory && e.name !== "repl" && e.name !== "tmp") await walk(p);
      // EITHER FORM (`../run_gzip.ts`): a sub-agent that ended has its `usage.jsonl` kept as `usage.jsonl.gz`.
      // Read ONCE per folder, by the plain name: `readRunText` already joins both forms when both are there
      // (a plain one beside the `.gz` is a later writer's new lines, or a finished merge's leftover), so
      // reading each entry would count the `.gz` twice.
      else if (
        e.isFile &&
        (e.name === USAGE_FILE ||
          (e.name === USAGE_FILE + GZIP_SUFFIX && !entries.some((x) => x.name === USAGE_FILE)))
      ) {
        for (const ln of (await readRunText(join(dir, USAGE_FILE)).catch(() => "")).split("\n")) {
          let r: UsageLine;
          try {
            r = JSON.parse(ln);
          } catch {
            continue;
          }
          if ((r.status ?? "ok") !== "ok" || r.at < from || r.at > to) continue;
          // ACP's inputTokens is everything the model read; loom keeps uncached, cache read and write apart.
          u.inputTokens += (r.input ?? 0) + (r.cacheRead ?? 0) + (r.cacheWrite ?? 0);
          u.outputTokens += r.output ?? 0;
          u.cachedReadTokens += r.cacheRead ?? 0;
          u.cachedWriteTokens += r.cacheWrite ?? 0;
        }
      }
    }
  };
  await walk(runDir);
  return u;
}

export class LoomBackend implements Backend {
  #entries = new Map<string, Entry>();
  /** The start sweep of each session cwd this process has seen (`#sweep`), so `close` can wait for them. */
  #swept = new Map<string, Promise<void>>();
  /** The session that writes the top-level `<traceDir>/loom-trajectory.json`: the FIRST one opened. */
  #topSession?: string;

  constructor(private readonly cfg: BackendConfig) {}

  newSession(p: { cwd: string; mcpServers: AcpMcpServer[] }) {
    const sessionId = crypto.randomUUID();
    let spec: string | undefined;
    try {
      spec = this.cfg.resolve(this.cfg.defaultSpec).spec;
    } catch {
      spec = undefined; // no default: the client must pick one (set_config_option) before prompting
    }
    this.#sweep(p.cwd);
    this.#entries.set(sessionId, {
      cwd: p.cwd,
      servers: p.mcpServers,
      spec,
      pick: this.cfg.defaultSpec,
    });
    return Promise.resolve({ sessionId, model: spec ? modelValueOfSpec(spec) : "" });
  }

  /**
   * WHERE A STORED SESSION IS LOOKED UP: where this process would have WRITTEN it — `<LOOM_ACP_TRACE_DIR>/<id>/`
   * when the client set one (that is where every session of such a process lives), else loom's own store under
   * the request's cwd, `<cwd>/.loom/sessions/<id>/`, the folder `--resume <id>` names. ONE place, not a search:
   * an id found in the other store would be a conversation this configuration never wrote.
   */
  storedFile(id: string, cwd: string): string {
    return this.cfg.traceDir
      ? join(this.cfg.traceDir, id, "conversation.jsonl")
      : sessionPath(id, cwd);
  }

  /**
   * ACP `session/load`: the stored conversation `sessionId` names goes on under that id. Its history comes back
   * for the replay; `Session.open` resumes the same file at the first prompt (the CLI's `--resume <id>`), and the
   * client's `mcpServers` are kept and mounted exactly as `session/new`'s are. Unlike `--resume`, an id with no
   * conversation is REFUSED rather than started: a client loads what it saw listed, so a miss is its error.
   */
  loadSession(p: { sessionId: string; cwd: string; mcpServers: AcpMcpServer[] }) {
    const id = p.sessionId;
    // A FOLDER NAME and nothing else: `sessionPath` takes a path as given, and a load must not reach outside the store.
    if (!id || /[\/\\]/.test(id) || id.startsWith(".") || id.endsWith(".jsonl")) {
      throw new RpcError(
        RPC.INVALID_PARAMS,
        `session/load: ${JSON.stringify(id)} is not a session id`,
      );
    }
    if (this.#entries.has(id)) {
      throw new RpcError(RPC.INVALID_REQUEST, `session/load: ${id} is already open`);
    }
    const file = this.storedFile(id, p.cwd);
    try {
      if (!Deno.statSync(file).isFile) throw new Error("not a file");
    } catch {
      throw new RpcError(
        RPC.RESOURCE_NOT_FOUND,
        `session/load: no session ${id} (looked for ${file})`,
      );
    }
    let history;
    try {
      history = loadStored(file);
    } catch (e) {
      // The id and cwd were good and the file is there: a file that does not load is not the client's params.
      throw new RpcError(RPC.INTERNAL, `session/load: ${e instanceof Error ? e.message : e}`);
    }
    let spec: string | undefined;
    try {
      spec = this.cfg.resolve(this.cfg.defaultSpec).spec;
    } catch {
      spec = undefined;
    }
    this.#sweep(p.cwd);
    this.#entries.set(id, {
      cwd: p.cwd,
      servers: p.mcpServers,
      spec,
      pick: this.cfg.defaultSpec,
      sessionFile: file,
    });
    return Promise.resolve({ model: spec ? modelValueOfSpec(spec) : "", history: replay(history) });
  }

  setModel(sessionId: string, value: string): Promise<void> {
    const e = this.#entry(sessionId);
    if (e.live) {
      // A running Session's provider is fixed at open.
      throw new RpcError(
        RPC.INVALID_REQUEST,
        "the model can only be chosen before the first prompt",
      );
    }
    // Throws a sentence for an unknown one. A KEYLESS one is accepted and sent as it resolves; an endpoint that
    // rejects it answers the provider error saying what loom sent and the fix (`providers/factory.ts` `explainAuth`).
    e.spec = this.cfg.resolve(value).spec;
    e.pick = value;
    return Promise.resolve();
  }

  #entry(id: string): Entry {
    const e = this.#entries.get(id);
    if (!e) throw new RpcError(RPC.INVALID_PARAMS, `unknown session: ${id}`);
    return e;
  }

  /**
   * One `loom-trajectory.json` per session. The first session opened writes `<traceDir>/loom-trajectory.json`, the
   * path a single-session client (Harbor: one session per trial) finds without knowing the id; every later one
   * writes `<traceDir>/<sessionId>/loom-trajectory.json`, beside its conversation.
   */
  #trajectoryOf(id: string): string | undefined {
    if (!this.cfg.traceDir) return undefined;
    this.#topSession ??= id;
    return join(
      this.cfg.traceDir,
      ...(this.#topSession === id ? [] : [id]),
      "loom-trajectory.json",
    );
  }

  /** Milliseconds left on the TTL, or undefined when there is none. */
  #left(): number | undefined {
    if (!this.cfg.ttlSec) return undefined;
    return (this.cfg.startedAt ?? Date.now()) + this.cfg.ttlSec * 1000 - Date.now();
  }

  async #open(id: string, e: Entry): Promise<LiveSession> {
    if (!e.spec) {
      throw new RpcError(
        RPC.INVALID_REQUEST,
        "no model: start `loom acp --provider ...`, set LOOM_ACP_PROVIDER, configure a default, or set the `model` config option",
      );
    }
    const { spec, entry } = this.cfg.resolve(e.pick);
    // A NEW session is written where a later `session/load` of THIS id looks (`storedFile`): its folder is named by
    // the ACP id, with or without a trace dir, so every id `session/new` hands out can be loaded.
    const sessionFile = e.sessionFile ?? this.storedFile(id, e.cwd);
    if (this.cfg.traceDir) await Deno.mkdir(join(this.cfg.traceDir, id), { recursive: true });
    const servers = e.servers.map(fromAcp);
    const live = await LiveSession.open({
      ...agentOptions(this.cfg.args, entry, e.cwd),
      ...(this.cfg.systemLibraryDir ? { systemLibraryDir: this.cfg.systemLibraryDir } : {}),
      workdir: e.cwd,
      provider: spec,
      task: "",
      // THE OPENING (`AgentWorker.#opening`): `startWorker.mcp` for each client server, concurrently, one turn
      // before the client's first message (`mountCalls`). So they are the ROOT's exactly as if it had started them,
      // because it did: each costs it one slot, it can stop and restart it, its pushes and exit notice reach it,
      // and a sub-agent does not see it. Each server's load report is what a self-mount gets; a refusal (the
      // budget, or a spec loom cannot start) is said by name, and the session goes on.
      // The mounts in EVERY process, a loaded session's too (they live in this process, and each load reports
      // them); the entry's read only for a NEW task session (a time limit), never a loaded one.
      // A LOADED session is one even when its stored file holds no turns (`e.sessionFile` is set only by a load).
      opening: (resumed) => [
        ...mountCalls(servers),
        ...(this.cfg.ttlSec && !resumed && e.sessionFile === undefined
          ? taskEntryRead(this.cfg.systemLibraryDir)
          : []),
      ],
      clientServers: Object.fromEntries(
        servers.flatMap((s) => "spec" in s ? [[s.name, s.spec]] : []),
      ),
      sessionFile,
      mode: "interactive",
    }, {
      trajectory: this.#trajectoryOf(id),
      sessionId: id,
      version: this.cfg.version,
      log: this.cfg.log,
    });
    live.session.start();
    // The root's opening handoff (it parks at once, with nothing to do) happened inside `start()`.
    live.flush();
    live.buffered = [];
    return live;
  }

  async prompt(sessionId: string, text: string, emit: (u: Update) => void) {
    const e = this.#entry(sessionId);
    if (e.live?.closed) {
      throw new RpcError(RPC.INVALID_REQUEST, "this session has ended (its time limit ran out)");
    }
    const left = this.#left();
    if (left !== undefined && left <= 0) {
      throw new RpcError(
        RPC.INVALID_REQUEST,
        "loom acp: the task time limit (--task-ttl / LOOM_TASK_TTL) has already run out",
      );
    }
    e.live ??= await this.#open(sessionId, e);
    const live = e.live;
    const turn = await live.turn(
      text,
      emit,
      left === undefined ? undefined : {
        deadline: Date.now() + left,
        notice:
          `[loom] the task time limit (--task-ttl / LOOM_TASK_TTL, ${this.cfg.ttlSec}s) was exceeded — the turn was ended and the session closed`,
      },
    );
    const usage = await usageBetween(live.session.runDir, turn.startedAt, Date.now() + 1);
    await live.writeTrajectory();
    const trajectory = this.#trajectoryOf(sessionId);
    const meta: Record<string, unknown> = {
      runDir: live.session.runDir,
      ...(turn.notices.length ? { notices: turn.notices } : {}),
      ...(turn.leftRunning ? { leftRunning: true } : {}),
      ...(turn.end === "timed_out" ? { timedOut: true } : {}),
      ...(trajectory ? { trajectory } : {}),
    };
    // HOW THE TURN ENDED (the mapping task mode makes into an exit code, `worker/rollout.ts` `result`): a refusal is
    // ACP's own "refusal"; a provider error has no stop reason in ACP, so it is the prompt's JSON-RPC ERROR.
    let stopReason: StopReason = turn.cancelled ? "cancelled" : "end_turn";
    if (stopReason === "end_turn" && turn.end === "refused") stopReason = "refusal";
    if (stopReason === "end_turn" && turn.end === "provider_error") {
      const last = turn.notices.filter((n) => n.startsWith(PROVIDER_ERROR_NOTICE)).at(-1) ??
        "provider error";
      throw new RpcError(PROVIDER_ERROR_CODE, last.trim(), {
        _meta: { loom: { ...meta, outcome: "provider_error" } },
        usage,
      });
    }
    return { stopReason, usage, meta };
  }

  cancel(sessionId: string): void {
    this.#entries.get(sessionId)?.live?.cancel();
  }

  /**
   * THE CLI'S START SWEEPS (`start_notes.ts` `sweepAtStart`), ONCE PER DISTINCT SESSION CWD: a session names its
   * workdir, and that is where a dead run's leftovers are (the process's own cwd is only where the client spawned
   * it, so it is not swept). IN THE BACKGROUND: nothing waits on it — it spares live sessions and this process's
   * own tree — so neither `initialize` nor the session's answer is held by its `ps`. Its lines go to the log
   * (stderr). `close` waits for it, so a process never exits with a sweep half done.
   */
  #sweep(cwd: string): void {
    if (!this.#swept.has(cwd)) this.#swept.set(cwd, sweepAtStart(cwd, this.cfg.log));
  }

  /** Close every session (the signal and end-of-input path): `Session.close` writes the traces and conversation. */
  async close(): Promise<void> {
    const results = await Promise.allSettled(
      [...this.#entries.values()].filter((e) => e.live).map((e) =>
        e.live!.close(e.live!.session.rollout.result())
      ),
    );
    for (const r of results) {
      if (r.status === "rejected") {
        this.cfg.log(`[loom acp] close failed: ${(r.reason as Error)?.message ?? r.reason}`);
      }
    }
    await Promise.all(this.#swept.values()); // never rejects: `sweepAtStart` says its failures
  }
}
