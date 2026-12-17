// THE BACKEND `loom acp` DRIVES: one loom `Session` per ACP session — the same `Session.open` the CLI's
// interactive mode uses, so the agent loop, the system prompt, the repl and its verbs, the library,
// sub-agents, compaction and MCP workers are loom's own and nothing forks. What this file adds is the
// translation: an ACP prompt is `Session.send`, the turn ends at the root's handoff, and what the
// transcripts gained in between is projected into `session/update`s (`./protocol.ts` `project`).
import { join } from "@std/path";
import { Session } from "../session.ts";
import { agentOptions, type LoomArgs } from "../flags.ts";
import { sessionPath } from "../sessions.ts";
import type { Handoff } from "../session.ts";
import type { ChatMessage } from "../providers/types.ts";
import { quiesceGraceMs } from "../worker/worker.ts";
import {
  type AcpMcpServer,
  type AgentLabel,
  type Backend,
  callIdOf,
  modelValueOfSpec,
  project,
  RPC,
  RpcError,
  type StopReason,
  toLoomSpec,
  type Update,
  type Usage,
} from "./protocol.ts";
import { writeLoomTrajectory } from "./atif.ts";

/** How often the transcripts are re-read while a prompt runs. A sub-agent has no progress callback of
 * its own (only the root's is wired), so its calls reach the wire on this clock. */
const TICK_MS = 250;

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
  /** Write `loom-trajectory.json` (ATIF) beside the run after every prompt. Default on when traceDir is set. */
  atif?: boolean;
  /** Stream sub-agents' tool calls with `_meta.loom` (default true). */
  subagentCalls?: boolean;
  /** A parked root (live children or execs) is waited for this long for its next handoff. */
  quiesceMs?: number;
  version: string;
  log: (line: string) => void;
}

interface Live {
  session: Session;
  /** Per worker id: how much of its transcript is already on the wire. */
  seen: Map<string, number>;
  /** Per worker id: the label its updates carry (non-root). */
  labels: Map<string, AgentLabel>;
  /** Per worker id: tool calls started and not yet answered, in order. */
  open: Map<string, string[]>;
  handoffs: Handoff[];
  wake?: () => void;
  progress?: () => void;
  prompts: number;
}

interface Entry {
  cwd: string;
  servers: AcpMcpServer[];
  spec?: string;
  live?: Live;
  cancelled: boolean;
  wakeCancel?: () => void;
  mounted: string[];
}

// deno-lint-ignore no-explicit-any
type AnyWorker = any;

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

  async #open(id: string, e: Entry): Promise<{ live: Live; note: string }> {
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
    const live: Live = {
      session: undefined as unknown as Session,
      seen: new Map(),
      labels: new Map(),
      open: new Map(),
      handoffs: [],
      prompts: 0,
    };
    live.session = await Session.open({
      ...agentOptions(this.cfg.args, entry, e.cwd),
      workdir: e.cwd,
      provider: spec,
      task: "",
      sessionFile,
      mode: "interactive",
      shell: this.cfg.shell,
      onHandoff: (h) => {
        live.handoffs.push(h);
        live.wake?.();
      },
      onProgress: () => live.progress?.(),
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

  /** Put on the wire whatever every agent's transcript gained since the last look. */
  #flush(live: Live, emit: (u: Update) => void): void {
    const rollout = live.session.rollout;
    const root = rollout.root as AnyWorker;
    for (const w of rollout.workers.values() as Iterable<AnyWorker>) {
      const transcript = w?.transcript as ChatMessage[] | undefined;
      if (!Array.isArray(transcript)) continue;
      const isRoot = w === root;
      if (!isRoot && this.cfg.subagentCalls === false) continue;
      let from = live.seen.get(w.id);
      if (from === undefined) {
        // Index 0 is the system prompt; a NEW agent's transcript is otherwise all news.
        from = isRoot ? transcript.length : 1;
        if (!isRoot) {
          const parentId = w.parent?.id as string | undefined;
          const parentOpen = parentId ? live.open.get(parentId) : undefined;
          const parentLabel = parentId ? live.labels.get(parentId) : undefined;
          const pcall = parentOpen?.length ? parentOpen[parentOpen.length - 1] : undefined;
          live.labels.set(w.id, {
            id: String(w.id),
            name: String(w.name ?? w.id),
            ...(parentId ? { parentId: String(parentId) } : {}),
            // The parent's call ids on the wire are already prefixed for a sub-agent parent.
            ...(pcall ? { parentToolCallId: parentLabel ? pcall : pcall } : {}),
          });
        }
      }
      if (transcript.length < from) from = transcript.length; // compaction shortened it
      if (transcript.length === from) {
        live.seen.set(w.id, from);
        continue;
      }
      const fresh = transcript.slice(from);
      live.seen.set(w.id, transcript.length);
      const label = isRoot ? undefined : live.labels.get(w.id);
      for (const u of project(fresh, label)) {
        const open = live.open.get(w.id) ?? [];
        if (u.sessionUpdate === "tool_call") open.push(String(u.toolCallId));
        if (u.sessionUpdate === "tool_call_update") {
          const i = open.indexOf(String(u.toolCallId));
          if (i >= 0) open.splice(i, 1);
        }
        live.open.set(w.id, open);
        emit(u);
      }
    }
  }

  async prompt(sessionId: string, text: string, emit: (u: Update) => void) {
    const e = this.#entry(sessionId);
    e.cancelled = false;
    let note = "";
    if (!e.live) {
      const opened = await this.#open(sessionId, e);
      e.live = opened.live;
      note = opened.note;
      // The root's opening handoff (it parks at once, with nothing to do) happened inside `start()`.
      this.#flush(e.live, () => {});
    }
    const live = e.live;
    live.prompts++;
    const startedAt = Date.now();
    const handoffsBefore = live.handoffs.length;
    const tick = setInterval(() => this.#flush(live, emit), TICK_MS);
    live.progress = () => this.#flush(live, emit);
    let stopReason: StopReason = "end_turn";
    let leftRunning = false;
    const notices: string[] = [];
    try {
      live.session.send(note ? `${note}\n\n${text}` : text);
      let seen = handoffsBefore;
      // THE TURN ENDS AT THE ROOT'S HANDOFF — unless it handed off PARKED, which means something under it
      // is still going (a sub-agent, a promoted exec). Then its next handoff is awaited, within the same
      // quiescence grace a task-mode root gets (`Worker.read`), so a delegated answer is not cut off.
      for (;;) {
        const status = await new Promise<string>((resolve) => {
          let timer: ReturnType<typeof setTimeout> | undefined;
          const done = (s: string) => {
            if (timer !== undefined) clearTimeout(timer);
            live.wake = undefined;
            e.wakeCancel = undefined;
            resolve(s);
          };
          const check = () => {
            if (live.handoffs.length > seen) {
              const h = live.handoffs[live.handoffs.length - 1];
              for (const x of live.handoffs.slice(seen)) notices.push(...(x.notices ?? []));
              seen = live.handoffs.length;
              done(h.status);
            }
          };
          live.wake = check;
          e.wakeCancel = () => done("cancelled");
          const last = live.handoffs[live.handoffs.length - 1];
          if (seen > handoffsBefore && last?.status === "parked") {
            timer = setTimeout(() => done("grace"), this.cfg.quiesceMs ?? quiesceGraceMs());
          }
          check();
        });
        if (status === "cancelled" || e.cancelled) {
          stopReason = "cancelled";
          break;
        }
        if (status === "grace") {
          leftRunning = true;
          break;
        }
        if (status !== "parked") break;
      }
    } finally {
      clearInterval(tick);
      live.progress = undefined;
      this.#flush(live, emit);
    }
    for (const n of notices) {
      emit({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: n } });
    }
    const usage = await usageBetween(live.session.runDir, startedAt, Date.now() + 1);
    const meta: Record<string, unknown> = {
      runDir: live.session.runDir,
      ...(notices.length ? { notices } : {}),
      ...(leftRunning ? { leftRunning: true } : {}),
    };
    if (this.cfg.atif ?? !!this.cfg.traceDir) {
      try {
        meta.trajectory = await writeLoomTrajectory(live.session.runDir, {
          sessionId,
          version: this.cfg.version,
          model: modelValueOfSpec(live.session.spec),
          out: this.cfg.traceDir ? join(this.cfg.traceDir, "loom-trajectory.json") : undefined,
        });
      } catch (err) {
        this.cfg.log(`[loom acp] loom-trajectory.json not written: ${(err as Error).message}`);
      }
    }
    return { stopReason, usage, meta };
  }

  cancel(sessionId: string): void {
    const e = this.#entries.get(sessionId);
    if (!e?.live) return;
    e.cancelled = true;
    // loom's own Ctrl-C: aborts the model call in flight (an exec running keeps running, as at a terminal).
    e.live.session.interrupt();
    e.wakeCancel?.();
  }

  /** Close every session: traces and conversations are written by `Session.close`, as for the CLI. */
  async close(): Promise<void> {
    const all = [...this.#entries.values()].filter((e) => e.live);
    await Promise.allSettled(all.map(async (e) => {
      const s = e.live!.session;
      try {
        await s.close(s.rollout.result());
      } catch (err) {
        this.cfg.log(`[loom acp] close failed: ${(err as Error).message}`);
      }
      if (this.cfg.atif ?? !!this.cfg.traceDir) {
        await writeLoomTrajectory(s.runDir, {
          sessionId: [...this.#entries.entries()].find(([, v]) => v === e)?.[0] ?? "",
          version: this.cfg.version,
          model: modelValueOfSpec(s.spec),
          out: this.cfg.traceDir ? join(this.cfg.traceDir, "loom-trajectory.json") : undefined,
        }).catch(() => {});
      }
    }));
  }
}

export { callIdOf };
