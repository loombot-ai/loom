// THE BACKEND `loom acp` DRIVES: one loom `Session` per ACP session — the same `Session.open` the CLI's
// interactive mode uses, so the agent loop, the system prompt, the repl and its verbs, the library,
// sub-agents, compaction and MCP workers are loom's own and nothing forks. What this file adds is the
// translation: an ACP prompt is `Session.send`, the turn ends at the root's handoff, and what the
// transcripts gained in between is projected into `session/update`s (`./protocol.ts` `project`), together
// with the MCP calls the agents' repl code made (`ToolBridge.onToolCall`), which are in no transcript.
//
// THREE THINGS A CLIENT'S DEADLINE NEEDS, because Harbor sends no `session/cancel` and kills nothing
// gracefully (measured: on its agent timeout the container is torn down and loom gets no signal at all):
//   - a TTL of our own (`ttlSec`, `LOOM_ACP_TTL_SEC`), counted from process start, which ends the turn
//     and closes the session — traces, conversation and `loom-trajectory.json` written — before the
//     client's clock does;
//   - LIVE persistence: every agent's trace is saved as soon as its transcript grows (so the assistant
//     message whose call is still running is on disk), and `loom-trajectory.json` is rewritten on a short
//     clock, so even a SIGKILL leaves both;
//   - a signal / end-of-input path (`close`) that does the same once more, in full.
import { join } from "@std/path";
import { Session } from "../session.ts";
import { agentOptions, type LoomArgs } from "../flags.ts";
import { sessionPath } from "../sessions.ts";
import type { Handoff } from "../session.ts";
import type { ChatMessage } from "../providers/types.ts";
import type { ToolCallEvent } from "../worker/bridge.ts";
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
import { MCP_CALLS_FILE, writeLoomTrajectory } from "./atif.ts";

/** How often the transcripts are re-read while a prompt runs. A sub-agent has no progress callback of
 * its own (only the root's is wired), so its calls reach the wire on this clock. */
const TICK_MS = 250;
/** How often `loom-trajectory.json` is rewritten while something is changing — except that a NEW tool call
 * (the thing a kill would otherwise lose) writes it at once. */
const ATIF_EVERY_MS = 2_000;
/** An MCP result's text is cut here on the wire and in the record. */
const MCP_TEXT_CAP = 20_000;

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

interface Live {
  session: Session;
  /** Per worker id: how much of its transcript is already on the wire. */
  seen: Map<string, number>;
  /** Per worker id: the label its updates carry (non-root). */
  labels: Map<string, AgentLabel>;
  /** Per worker id: wire ids of tool calls started and not yet answered, in order. */
  open: Map<string, string[]>;
  handoffs: Handoff[];
  wake?: () => void;
  progress?: () => void;
  /** Where updates go: the prompt's emitter, or the buffer between prompts. */
  emit: (u: Update) => void;
  buffered: Update[];
  /** MCP calls seen and not yet put on the wire, in order. */
  mcp: ToolCallEvent[];
  /** MCP call id -> the wire id of the call it was made inside (fixed when it started). */
  mcpParent: Map<string, string | undefined>;
  /** An MCP call's END, held until the call it ran inside answers (see `#flush`). */
  deferred: Map<string, Update[]>;
  /** Set when anything was written since the last trajectory write. */
  dirty: boolean;
  atifAt: number;
  atifBusy?: Promise<void>;
  /** A trailing write, armed when a change arrives inside the throttle window. */
  atifTimer?: ReturnType<typeof setTimeout>;
  /** Set by `#flush` when it put a new tool call on the wire. */
  urgent: boolean;
  closed: boolean;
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

/** An MCP tool result as text: its text parts joined, else its JSON. */
export function mcpText(result: unknown): string {
  const r = result as { content?: unknown; text?: unknown } | undefined;
  let text: string;
  // loom's repl-facing shape first ({text, files}), then MCP's own ({content: [parts]}).
  if (r && typeof r.text === "string") text = r.text;
  else if (r && Array.isArray(r.content)) {
    text = r.content.map((p: Record<string, unknown>) =>
      p?.type === "text" ? String(p.text ?? "") : `[${String(p?.type ?? "part")}]`
    ).join("");
  } else if (typeof result === "string") text = result;
  else {
    try {
      text = JSON.stringify(result) ?? "";
    } catch {
      text = String(result);
    }
  }
  return text.length > MCP_TEXT_CAP
    ? text.slice(0, MCP_TEXT_CAP) + `… [${text.length} chars]`
    : text;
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

  /** Milliseconds left on the TTL, or undefined when there is none. */
  #left(): number | undefined {
    if (!this.cfg.ttlSec) return undefined;
    return (this.cfg.startedAt ?? Date.now()) + this.cfg.ttlSec * 1000 - Date.now();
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
      emit: (u) => live.buffered.push(u),
      buffered: [],
      mcp: [],
      mcpParent: new Map(),
      deferred: new Map(),
      dirty: false,
      atifAt: 0,
      urgent: false,
      closed: false,
      prompts: 0,
    };
    live.session = await Session.open({
      ...agentOptions(this.cfg.args, entry, e.cwd),
      ...(this.cfg.systemLibraryDir ? { systemLibraryDir: this.cfg.systemLibraryDir } : {}),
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
    // THE MCP CALLS REPL CODE MAKES: queued here, put on the wire by `#flush` (after the transcript calls
    // they are made inside), recorded for the ATIF when they end.
    live.session.rollout.bridge.onToolCall = (ev) => {
      // The transcripts first, so the repl call this one was made inside is open on the wire; its parent is
      // fixed at START, since by the end the repl call may have answered.
      this.#flush(live);
      if (ev.phase === "start") live.mcpParent.set(ev.id, this.#parentOf(live, ev.worker.id));
      live.mcp.push(ev);
      if (ev.phase === "end") void this.#recordMcp(id, live, ev);
      this.#flush(live);
    };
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

  /** The open call an MCP call was made inside: the caller's newest unanswered call on the wire. */
  #parentOf(live: Live, workerId: string): string | undefined {
    const open = live.open.get(workerId);
    return open?.length ? open[open.length - 1] : undefined;
  }

  async #recordMcp(_id: string, live: Live, ev: ToolCallEvent): Promise<void> {
    const parent = live.mcpParent.get(ev.id);
    const raw = parent && parent.startsWith(`${ev.worker.id}/`)
      ? parent.slice(ev.worker.id.length + 1)
      : parent;
    const row = {
      id: ev.id,
      agentId: ev.worker.id,
      agent: ev.worker.name,
      parentToolCallId: raw,
      server: ev.server,
      tool: ev.name,
      arguments: Object.keys(ev.kwargs).length || !ev.positional.length
        ? ev.kwargs
        : { args: ev.positional },
      at: ev.at,
      ms: ev.ms,
      ok: ev.ok,
      ...(ev.ok ? { text: mcpText(ev.result) } : { error: ev.error }),
    };
    try {
      await Deno.writeTextFile(
        join(live.session.runDir, MCP_CALLS_FILE),
        JSON.stringify(row) + "\n",
        {
          append: true,
        },
      );
    } catch { /* a record that cannot be written is not a reason to fail the call */ }
    live.dirty = true;
  }

  /** Put on the wire whatever every agent's transcript gained since the last look, and the MCP calls. */
  #flush(live: Live): void {
    const rollout = live.session.rollout;
    const root = rollout.root as AnyWorker;
    for (const w of rollout.workers.values() as Iterable<AnyWorker>) {
      const transcript = w?.transcript as ChatMessage[] | undefined;
      if (!Array.isArray(transcript)) continue;
      const isRoot = w === root;
      let from = live.seen.get(w.id);
      if (from === undefined) {
        // Index 0 is the system prompt; a NEW agent's transcript is otherwise all news.
        from = isRoot ? transcript.length : 1;
        if (!isRoot) {
          const parentId = w.parent?.id as string | undefined;
          const pcall = parentId ? this.#parentOf(live, parentId) : undefined;
          live.labels.set(w.id, {
            id: String(w.id),
            name: String(w.name ?? w.id),
            ...(parentId ? { parentId: String(parentId) } : {}),
            ...(pcall ? { parentToolCallId: pcall } : {}),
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
      // LIVE PERSISTENCE: the transcript grew, so its trace goes to disk now — including an assistant
      // message whose call is still running, which loom itself saves only when the next input is taken.
      try {
        w.persistTrace?.();
      } catch { /* the next save will say so */ }
      live.dirty = true;
      if (!isRoot && this.cfg.subagentCalls === false) continue;
      const label = isRoot ? undefined : live.labels.get(w.id);
      for (const u of project(fresh, label)) {
        const open = live.open.get(w.id) ?? [];
        if (u.sessionUpdate === "tool_call") {
          open.push(String(u.toolCallId));
          live.urgent = true;
        }
        if (u.sessionUpdate === "tool_call_update") {
          const i = open.indexOf(String(u.toolCallId));
          if (i >= 0) open.splice(i, 1);
          // The MCP calls made inside it finish FIRST on the wire, so a client that ends a step at the first
          // completed call (Harbor's converter does) keeps the repl call and its inner calls in one step.
          for (const d of live.deferred.get(String(u.toolCallId)) ?? []) live.emit(d);
          live.deferred.delete(String(u.toolCallId));
        }
        live.open.set(w.id, open);
        live.emit(u);
      }
    }
    // MCP calls AFTER the transcripts, so the repl call they were made inside is already open on the wire.
    for (const ev of live.mcp.splice(0)) {
      const parent = live.mcpParent.get(ev.id);
      const isRoot = ev.worker.id === root?.id;
      if (!isRoot && this.cfg.subagentCalls === false) continue;
      const meta = {
        _meta: {
          loom: {
            via: "mcp",
            server: ev.server,
            tool: ev.name,
            agent: ev.worker.name,
            agentId: ev.worker.id,
            ...(ev.worker.parent ? { parentAgentId: ev.worker.parent } : {}),
            ...(parent ? { parentToolCallId: parent } : {}),
          },
        },
      };
      const toolCallId = callIdOf(ev.id, isRoot ? undefined : live.labels.get(ev.worker.id));
      if (ev.phase === "start") {
        live.emit({
          sessionUpdate: "tool_call",
          toolCallId,
          title: `${isRoot ? "" : `${ev.worker.name}: `}workers.${ev.server}.${ev.name}`,
          kind: "other",
          status: "in_progress",
          rawInput: Object.keys(ev.kwargs).length || !ev.positional.length
            ? ev.kwargs
            : { args: ev.positional },
          ...meta,
        });
      } else {
        const text = ev.ok ? mcpText(ev.result) : `error: ${ev.error}`;
        const end: Update = {
          sessionUpdate: "tool_call_update",
          toolCallId,
          status: ev.ok ? "completed" : "failed",
          content: [{ type: "content", content: { type: "text", text } }],
          rawOutput: { output: text, ms: ev.ms },
          ...meta,
        };
        const stillOpen = parent && (live.open.get(ev.worker.id) ?? []).includes(parent);
        if (stillOpen) live.deferred.set(parent, [...(live.deferred.get(parent) ?? []), end]);
        else live.emit(end);
      }
    }
    this.#maybeAtif(live);
  }

  /** The trajectory's write clock: at once for a new call, else at most every ATIF_EVERY_MS, trailing. */
  #maybeAtif(live: Live): void {
    if (!live.dirty || live.closed) return;
    const wait = ATIF_EVERY_MS - (Date.now() - live.atifAt);
    if (live.urgent || wait <= 0) {
      if (live.atifBusy) {
        // a write is running: one more after it, so the newest state lands
        if (!live.atifTimer) live.atifTimer = setTimeout(() => this.#trailing(live), 50);
        return;
      }
      live.urgent = false;
      void this.#writeAtif(live);
    } else if (!live.atifTimer) {
      live.atifTimer = setTimeout(() => this.#trailing(live), wait);
    }
  }

  #trailing(live: Live): void {
    live.atifTimer = undefined;
    this.#maybeAtif(live);
  }

  /** Rewrite `loom-trajectory.json` — at most one write at a time, the latest state wins. */
  #writeAtif(live: Live, sessionId?: string): Promise<void> {
    if (!(this.cfg.atif ?? !!this.cfg.traceDir) || !this.cfg.traceDir) return Promise.resolve();
    if (live.atifBusy) return live.atifBusy;
    live.dirty = false;
    live.atifAt = Date.now();
    const sid = sessionId ?? [...this.#entries.entries()].find(([, v]) => v.live === live)?.[0] ??
      "";
    live.atifBusy = writeLoomTrajectory(live.session.runDir, {
      sessionId: sid,
      version: this.cfg.version,
      model: modelValueOfSpec(live.session.spec),
      out: join(this.cfg.traceDir, "loom-trajectory.json"),
    }).then(
      () => {},
      (err) =>
        this.cfg.log(`[loom acp] loom-trajectory.json not written: ${(err as Error).message}`),
    )
      .finally(() => (live.atifBusy = undefined));
    return live.atifBusy;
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
      this.#flush(e.live);
      e.live.buffered = [];
    }
    const live = e.live;
    live.prompts++;
    // What happened between prompts (a child's late report waking the root) goes out first.
    for (const u of live.buffered.splice(0)) emit(u);
    live.emit = emit;
    const startedAt = Date.now();
    const handoffsBefore = live.handoffs.length;
    const tick = setInterval(() => this.#flush(live), TICK_MS);
    live.progress = () => this.#flush(live);
    let stopReason: StopReason = "end_turn";
    let leftRunning = false;
    let timedOut = false;
    const notices: string[] = [];
    try {
      live.session.send(note ? `${note}\n\n${text}` : text);
      let seen = handoffsBefore;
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
              for (const x of live.handoffs.slice(seen)) notices.push(...(x.notices ?? []));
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
    } finally {
      clearInterval(tick);
      live.progress = undefined;
      this.#flush(live);
      // an inner call whose repl call never answered (cancelled, timed out) still gets its end
      for (const ds of live.deferred.values()) for (const d of ds) live.emit(d);
      live.deferred.clear();
    }
    if (timedOut) {
      // THE TTL: stop the tree, then close — `Session.close` writes the traces and the conversation, and the
      // trajectory follows. The client still gets a well-formed answer, before its own deadline.
      notices.push(
        `[loom] LOOM_ACP_TTL_SEC (${this.cfg.ttlSec}s) exceeded — the turn was ended and the session closed`,
      );
      live.session.interrupt();
      await this.#closeLive(sessionId, live);
      this.#flush(live);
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
    await live.atifBusy;
    await this.#writeAtif(live, sessionId);
    if (this.cfg.traceDir && (this.cfg.atif ?? true)) {
      meta.trajectory = join(this.cfg.traceDir, "loom-trajectory.json");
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

  async #closeLive(sessionId: string, live: Live): Promise<void> {
    if (live.closed) return;
    live.closed = true;
    if (live.atifTimer) clearTimeout(live.atifTimer);
    this.#flush(live); // persists every grown transcript, the in-flight assistant message included
    const s = live.session;
    try {
      await s.close(s.rollout.result());
    } catch (err) {
      this.cfg.log(`[loom acp] close failed: ${(err as Error).message}`);
    }
    await live.atifBusy;
    await this.#writeAtif(live, sessionId);
  }

  /** Close every session: traces and conversations are written by `Session.close`, as for the CLI, and
   * `loom-trajectory.json` once more after it. The signal and end-of-input path. */
  async close(): Promise<void> {
    await Promise.allSettled(
      [...this.#entries.entries()].filter(([, e]) => e.live).map(([id, e]) =>
        this.#closeLive(id, e.live!)
      ),
    );
  }
}
