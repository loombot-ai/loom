// THE BACKEND `loom acp` DRIVES: one loom `Session` per ACP session — the same `Session.open` the CLI's
// interactive mode uses, watched by the same `LiveSession` task mode runs under (`./live.ts`: live persistence,
// `loom-trajectory.json`, MCP-call recording, the projection into `session/update`s), so the agent loop, the
// system prompt, the repl and its verbs, the library, sub-agents, compaction and MCP workers are loom's own and
// nothing forks. What this file adds is the ACP side: an ACP prompt is `Session.send`, the turn ends at the root's
// handoff, and how it ended becomes a stop reason — or a JSON-RPC error, for a provider error that outlived its
// retries (ACP has no "error" stop reason; task mode exits 1 for the same thing).
//
// THREE THINGS A CLIENT'S DEADLINE NEEDS, because Harbor sends no `session/cancel` and kills nothing
// gracefully (measured: on its agent timeout the container is torn down and loom gets no signal at all):
//   - a TTL of our own (`ttlSec`, `LOOM_ACP_TTL_SEC`), counted from process start, which ends the turn
//     and closes the session — traces, conversation and `loom-trajectory.json` written — before the
//     client's clock does;
//   - LIVE persistence (`LiveSession.flush`), so even a SIGKILL leaves the traces and the trajectory;
//   - a signal / end-of-input path (`close`) that does the same once more, in full.
import { join } from "@std/path";
import { agentOptions, type LoomArgs } from "../flags.ts";
import { sessionPath } from "../sessions.ts";
import { quiesceGraceMs } from "../worker/worker.ts";
import {
  type AcpMcpServer,
  type Backend,
  modelValueOfSpec,
  RPC,
  RpcError,
  type StopReason,
  toLoomSpec,
  type Update,
  type Usage,
} from "./protocol.ts";
import { LiveSession, TICK_MS } from "./live.ts";

export { mcpText } from "./live.ts";

/** The JSON-RPC error code of a prompt that ended on a provider error (in the implementation-defined range). */
export const PROVIDER_ERROR_CODE = -32001;
/** How long a cancelled turn is given to hand off before `session/cancel`'s prompt answers anyway. */
const CANCEL_SETTLE_MS = 5_000;

export interface BackendConfig {
  args: LoomArgs;
  /** The spec a new session starts on: `--provider`, else `LOOM_ACP_PROVIDER`, else the config default. */
  defaultSpec?: string;
  /** More model values to advertise beside the current one (`LOOM_ACP_MODELS`, comma-separated). */
  models?: string[];
  /** Resolve a spec (or entry name) into what `Session.open` needs, or throw a sentence. */
  resolve: (
    spec: string | undefined,
  ) => { spec: string; entry?: { maxContext?: number; maxTokens?: number } };
  shell?: string;
  /** Where each session's conversation and run folders go (`LOOM_ACP_TRACE_DIR`); absent = `<cwd>/.loom`. */
  traceDir?: string;
  /** Write `loom-trajectory.json` (ATIF). Default on when traceDir is set. */
  atif?: boolean;
  /** Stream sub-agents' tool calls with `_meta.loom` (default true). */
  subagentCalls?: boolean;
  /** A parked root (live children or execs) is waited for this long for its next handoff. */
  quiesceMs?: number;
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
  spec?: string;
  live?: LiveSession;
  cancelled: boolean;
  wakeCancel?: () => void;
  mounted: string[];
}

/**
 * What every agent in the run billed between two instants, from loom's own per-call record: each agent's
 * `trace/usage.jsonl` under the run folder, one row per model call attempt. Read from DISK rather than from
 * the live workers' counters because a sub-agent that was stopped before the prompt ended (the usual shape:
 * report, then `stopWorker`) leaves `rollout.workers` and takes its counters with it — measured: a run
 * reported 66,127 input tokens, the root's alone, while its sub-agent had read 32,682 more.
 */
export async function usageBetween(runDir: string, from: number, to: number): Promise<Usage> {
  const u = { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, cachedWriteTokens: 0 };
  const walk = async (dir: string): Promise<void> => {
    let entries: Deno.DirEntry[] = [];
    try {
      entries = await Array.fromAsync(Deno.readDir(dir));
    } catch {
      return;
    }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory && e.name !== "repl" && e.name !== "tmp") await walk(p);
      else if (e.isFile && e.name === "usage.jsonl") {
        const text = await Deno.readTextFile(p).catch(() => "");
        for (const ln of text.split("\n")) {
          if (!ln.trim()) continue;
          let r: Record<string, unknown>;
          try {
            r = JSON.parse(ln);
          } catch {
            continue;
          }
          const at = Number(r.at ?? 0);
          if ((r.status ?? "ok") !== "ok" || at < from || at > to) continue;
          const n = (k: string) => Number(r[k] ?? 0) || 0;
          // ACP's inputTokens is everything the model read; loom keeps uncached, cache read and write apart.
          u.inputTokens += n("input") + n("cacheRead") + n("cacheWrite");
          u.outputTokens += n("output");
          u.cachedReadTokens += n("cacheRead");
          u.cachedWriteTokens += n("cacheWrite");
        }
      }
    }
  };
  await walk(runDir);
  return u;
}

export class LoomBackend implements Backend {
  #entries = new Map<string, Entry>();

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
      cancelled: false,
      mounted: [],
    });
    return Promise.resolve({
      sessionId,
      model: spec ? modelValueOfSpec(spec) : "",
      models: (this.cfg.models ?? []).map(modelValueOfSpec),
    });
  }

  setModel(sessionId: string, value: string): Promise<void> {
    const e = this.#entry(sessionId);
    if (e.live) {
      // A running Session's provider is fixed at open. Swapping it mid-conversation is loombot's model
      // dialog, which this minimal door does not carry.
      throw new RpcError(
        RPC.INVALID_REQUEST,
        "the model can only be chosen before the first prompt",
      );
    }
    e.spec = this.cfg.resolve(value).spec; // throws a sentence for an unknown or keyless one
    return Promise.resolve();
  }

  #entry(id: string): Entry {
    const e = this.#entries.get(id);
    if (!e) throw new RpcError(RPC.INVALID_PARAMS, `unknown session: ${id}`);
    return e;
  }

  /** The session that writes the top-level `<traceDir>/loom-trajectory.json`: the FIRST one opened. */
  #topSession?: string;

  /**
   * WHERE A SESSION'S `loom-trajectory.json` GOES — one file per session, so two sessions never overwrite each
   * other. The first session opened writes `<traceDir>/loom-trajectory.json`, the path a single-session client
   * (Harbor: one session per trial, `LOOM_ACP_TRACE_DIR` under its agent logs) finds without knowing the id; every
   * later one writes `<traceDir>/<sessionId>/loom-trajectory.json`, beside its conversation.
   */
  #trajectoryOf(id: string): string | undefined {
    if (!this.cfg.traceDir || !(this.cfg.atif ?? true)) return undefined;
    this.#topSession ??= id;
    return this.#topSession === id
      ? join(this.cfg.traceDir, "loom-trajectory.json")
      : join(this.cfg.traceDir, id, "loom-trajectory.json");
  }

  /** Milliseconds left on the TTL, or undefined when there is none. */
  #left(): number | undefined {
    if (!this.cfg.ttlSec) return undefined;
    return (this.cfg.startedAt ?? Date.now()) + this.cfg.ttlSec * 1000 - Date.now();
  }

  async #open(id: string, e: Entry): Promise<{ live: LiveSession; note: string }> {
    if (!e.spec) {
      throw new RpcError(
        RPC.INVALID_REQUEST,
        "no model: start `loom acp --provider ...`, set LOOM_ACP_PROVIDER, configure a default, or set the `model` config option",
      );
    }
    const { spec, entry } = this.cfg.resolve(e.spec);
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
      sessionFile,
      mode: "interactive",
      shell: this.cfg.shell,
    }, {
      trajectory: this.#trajectoryOf(id),
      sessionId: id,
      subagentCalls: this.cfg.subagentCalls,
      version: this.cfg.version,
      log: this.cfg.log,
    });
    // THE CLIENT'S MCP SERVERS, mounted BEFORE the root exists: an ownerless mount at open is visible to
    // every agent (root and sub-agents) and charged to no budget (`Session.#ownerOf`). They are loom
    // workers like any `startWorker.mcp` would make: `workers.<name>.<tool>(...)` from repl code.
    const lines: string[] = [];
    const refused: string[] = [];
    for (const s of e.servers) {
      const t = toLoomSpec(s);
      if ("refused" in t) {
        refused.push(`${t.name || "(unnamed)"}: ${t.refused}`);
        continue;
      }
      try {
        const tools = await live.session.rollout.bridge.mcp!.mount(t.name, t.spec);
        e.mounted.push(t.name);
        lines.push(`- workers.${t.name}: ${tools.map((x) => x.name).join(", ") || "(no tools)"}`);
      } catch (err) {
        refused.push(`${t.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    for (const r of refused) this.cfg.log(`[loom acp] mcp server not mounted: ${r}`);
    live.session.start();
    const note = lines.length || refused.length
      ? [
        "[loom acp] The client started these MCP servers for this session, already mounted as workers " +
        "(call them from repl code; help(workers.<name>) prints each signature):",
        ...lines,
        ...(refused.length ? ["Not mounted:", ...refused.map((r) => `- ${r}`)] : []),
      ].join("\n")
      : "";
    return { live, note };
  }

  async prompt(sessionId: string, text: string, emit: (u: Update) => void) {
    const e = this.#entry(sessionId);
    if (e.live?.closed) {
      throw new RpcError(RPC.INVALID_REQUEST, "this session has ended (its time limit ran out)");
    }
    const left = this.#left();
    if (left !== undefined && left <= 0) {
      throw new RpcError(RPC.INVALID_REQUEST, "loom acp: LOOM_ACP_TTL_SEC has already run out");
    }
    e.cancelled = false;
    let note = "";
    if (!e.live) {
      const opened = await this.#open(sessionId, e);
      e.live = opened.live;
      note = opened.note;
      // The root's opening handoff (it parks at once, with nothing to do) happened inside `start()`.
      e.live.flush();
      e.live.buffered = [];
    }
    const live = e.live;
    live.prompts++;
    if (live.owed !== undefined) {
      // a cancelled turn that had not handed off when its cancel was answered: finish it first, silently
      const owed = live.owed;
      live.owed = undefined;
      live.emit = () => {};
      const stopper = setInterval(() => live.session.interrupt(), 100);
      await this.#handoffAfter(live, owed, Math.max(0, this.#left() ?? CANCEL_SETTLE_MS * 6));
      clearInterval(stopper);
      live.flush();
      live.buffered = [];
    }
    // What happened between prompts (a child's late report waking the root) goes out first.
    for (const u of live.buffered.splice(0)) emit(u);
    live.emit = emit;
    const startedAt = Date.now();
    const handoffsBefore = live.handoffs.length;
    const tick = setInterval(() => live.flush(), TICK_MS);
    live.progress = () => live.flush();
    let stopReason: StopReason = "end_turn";
    let leftRunning = false;
    let timedOut = false;
    let seen = handoffsBefore;
    try {
      live.session.send(note ? `${note}\n\n${text}` : text);
      // THE TURN ENDS AT THE ROOT'S HANDOFF — unless it handed off PARKED, which means something under it
      // is still going (a sub-agent, a promoted exec). Then its next handoff is awaited, within the same
      // quiescence grace a task-mode root gets (`Worker.read`), so a delegated answer is not cut off.
      for (;;) {
        const status = await new Promise<string>((resolve) => {
          const timers: ReturnType<typeof setTimeout>[] = [];
          const done = (s: string) => {
            for (const t of timers) clearTimeout(t);
            live.wake = undefined;
            e.wakeCancel = undefined;
            resolve(s);
          };
          const check = () => {
            if (live.handoffs.length > seen) {
              const h = live.handoffs[live.handoffs.length - 1];
              seen = live.handoffs.length;
              done(h.status);
            }
          };
          live.wake = check;
          e.wakeCancel = () => done("cancelled");
          const last = live.handoffs[live.handoffs.length - 1];
          if (seen > handoffsBefore && last?.status === "parked") {
            timers.push(setTimeout(() => done("grace"), this.cfg.quiesceMs ?? quiesceGraceMs()));
          }
          const ttl = this.#left();
          if (ttl !== undefined) timers.push(setTimeout(() => done("ttl"), Math.max(0, ttl)));
          check();
        });
        if (status === "cancelled" || e.cancelled) {
          stopReason = "cancelled";
          break;
        }
        if (status === "ttl") {
          timedOut = true;
          break;
        }
        if (status === "grace") {
          leftRunning = true;
          break;
        }
        if (status !== "parked") break;
      }
      // A CANCELLED TURN IS STOPPED, NOT ABANDONED: its repl calls were killed (`cancel`) and any model call
      // it starts is aborted until the root hands off, so its late answer cannot end the NEXT prompt.
      if (stopReason === "cancelled" && !live.closed) seen = await this.#settle(live, seen);
    } finally {
      clearInterval(tick);
      live.progress = undefined;
      live.flush();
      live.releaseDeferred();
    }
    const { end, notices } = live.turnEnd(handoffsBefore, timedOut);
    if (timedOut) {
      // THE TTL: stop the tree, then close — `Session.close` writes the traces and the conversation, and the
      // trajectory follows. The client still gets a well-formed answer, before its own deadline.
      notices.push(
        `[loom] LOOM_ACP_TTL_SEC (${this.cfg.ttlSec}s) exceeded — the turn was ended and the session closed`,
      );
      live.session.interrupt();
      await live.close(live.session.rollout.result()).catch((err) =>
        this.cfg.log(`[loom acp] close failed: ${(err as Error).message}`)
      );
      live.flush();
    }
    for (const n of notices) {
      emit({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: n } });
    }
    live.emit = (u) => live.buffered.push(u);
    const usage = await usageBetween(live.session.runDir, startedAt, Date.now() + 1);
    const meta: Record<string, unknown> = {
      runDir: live.session.runDir,
      ...(notices.length ? { notices } : {}),
      ...(leftRunning ? { leftRunning: true } : {}),
      ...(timedOut ? { timedOut: true } : {}),
    };
    await live.writeTrajectory();
    const trajectory = this.#trajectoryOf(sessionId);
    if (trajectory) meta.trajectory = trajectory;
    // HOW THE TURN ENDED (the mapping task mode makes into an exit code, `worker/rollout.ts` `result`): a
    // refusal is ACP's own "refusal"; a provider error that outlived its retries has no stop reason in ACP, so it
    // is the prompt's JSON-RPC ERROR, carrying the same _meta (notices included) — never a quiet "end_turn".
    if (stopReason === "end_turn" && end === "refused") stopReason = "refusal";
    if (stopReason === "end_turn" && end === "provider_error") {
      const last = notices.filter((n) => n.startsWith("[loom] provider error:")).at(-1) ??
        "provider error";
      throw new RpcError(PROVIDER_ERROR_CODE, last.trim(), {
        _meta: { loom: { ...meta, outcome: "provider_error" } },
        usage,
      });
    }
    return { stopReason, usage, meta };
  }

  cancel(sessionId: string): void {
    const e = this.#entries.get(sessionId);
    if (!e?.live) return;
    e.cancelled = true;
    // ACP's cancel stops the turn's model call AND its tool calls. loom's interrupt aborts the model call; a repl
    // call cannot be cancelled short of ending its process (`AgentWorker.interrupt`), so the root's BUSY repls are
    // stopped — `repl_stop`'s own path, which costs that repl's variables. Sub-agents are not the turn, and keep going.
    e.live.session.interrupt();
    const root = e.live.session.rollout.root as unknown as {
      repls?: { name: string; running: boolean }[];
      stopRepl?: (name: string) => Promise<unknown>;
    } | undefined;
    for (const r of root?.repls ?? []) {
      if (r.running) void root!.stopRepl?.(r.name).catch(() => {});
    }
    e.wakeCancel?.();
  }

  /**
   * Wait for the cancelled turn's own handoff (index > `seen`), aborting every model call it starts meanwhile, so
   * the turn ends here and not inside the next prompt. Bounded by CANCEL_SETTLE_MS; past it, the next prompt
   * waits the rest out first (`owed`) with its updates dropped. Returns the handoff count it consumed up to.
   */
  async #settle(live: LiveSession, seen: number): Promise<number> {
    const stopper = setInterval(() => live.session.interrupt(), 100);
    try {
      const got = await this.#handoffAfter(live, seen, CANCEL_SETTLE_MS);
      if (!got) live.owed = seen;
      return live.handoffs.length;
    } finally {
      clearInterval(stopper);
    }
  }

  /** Resolve true at the first handoff past `seen` that is not PARKED on live work, false after `ms`. */
  #handoffAfter(live: LiveSession, seen: number, ms: number): Promise<boolean> {
    return new Promise((resolve) => {
      const done = (v: boolean) => {
        clearTimeout(timer);
        if (live.wake === check) live.wake = undefined;
        resolve(v);
      };
      const check = () => {
        if (live.handoffs.length > seen) done(true);
      };
      const timer = setTimeout(() => done(false), ms);
      live.wake = check;
      check();
    });
  }

  /** Close every session: traces and conversations are written by `Session.close`, as for the CLI, and
   * `loom-trajectory.json` once more after it. The signal and end-of-input path. */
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
