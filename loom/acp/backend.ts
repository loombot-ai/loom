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
import { sessionPath } from "../sessions.ts";
import { USAGE_FILE } from "../layout.ts";
import { GZIP_SUFFIX, readRunText } from "../run_gzip.ts";
import type { UsageLine } from "../traces.ts";
import {
  type AcpMcpServer,
  type Backend,
  modelValueOfSpec,
  mountCall,
  RPC,
  RpcError,
  type StopReason,
  type Update,
  type Usage,
} from "./protocol.ts";
import { LiveSession, PROVIDER_ERROR_NOTICE } from "./live.ts";
import { BUILTIN_DIR } from "../library.ts";

/** The system-library entry the opening reads: advice for a run whose first message is the whole task. */
export const TASK_ENTRY = "unattended-task";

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
    this.#entries.set(sessionId, {
      cwd: p.cwd,
      servers: p.mcpServers,
      spec,
      pick: this.cfg.defaultSpec,
    });
    return Promise.resolve({ sessionId, model: spec ? modelValueOfSpec(spec) : "" });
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
    const sessionFile = this.cfg.traceDir
      ? join(this.cfg.traceDir, id, "conversation.jsonl")
      : sessionPath(undefined, e.cwd);
    if (this.cfg.traceDir) await Deno.mkdir(join(this.cfg.traceDir, id), { recursive: true });
    const live = await LiveSession.open({
      ...agentOptions(this.cfg.args, entry, e.cwd),
      ...(this.cfg.systemLibraryDir ? { systemLibraryDir: this.cfg.systemLibraryDir } : {}),
      workdir: e.cwd,
      provider: spec,
      task: "",
      opening: this.#opening(e.servers),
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

  /**
   * THE OPENING (`AgentWorker.#opening`): the code the root runs in its repl as one turn before the client's
   * first message — `startWorker.mcp` for each client server (`mountCall`) and a `read` of the system
   * library's `TASK_ENTRY`, concurrently. So the client's servers are the ROOT's exactly as if it had started
   * them, because it did: each costs it one slot, it can stop and restart it, its exit notice and pushes reach
   * it, and a sub-agent does not see it. Each value is what that call gives an agent — the load report a
   * self-mount gets, or a refusal (the budget included) as its error's text, so one refusal hides no other
   * report and the session goes on.
   *
   * The entry is read only when this run's system library has it: a candidate library under evaluation
   * (`LOOM_SYSTEM_LIBRARY`) may not.
   */
  #opening(servers: AcpMcpServer[]): string | undefined {
    const entry = join(this.cfg.systemLibraryDir ?? BUILTIN_DIR, TASK_ENTRY);
    let has = false;
    try {
      has = Deno.statSync(join(entry, "README.md")).isFile;
    } catch { /* absent */ }
    const calls = [...servers.map(mountCall), ...(has ? [`read(${JSON.stringify(entry)})`] : [])];
    if (!calls.length) return undefined;
    return [
      "const settled = (p) => p.catch((e) => String(e));",
      "return await Promise.all([",
      ...calls.map((c) => `  settled(${c}),`),
      "]);",
    ].join("\n");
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
  }
}
