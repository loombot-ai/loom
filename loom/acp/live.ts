// A loom `Session` WATCHED from outside — the one owner of a session's lifecycle for both front ends. Task mode
// (`main.ts`) opens it, runs `Session.run()` under it and closes it; `loom acp` (`./backend.ts`) opens it, runs
// turns on it, cancels and closes it. What it adds to the Session:
//   - LIVE PERSISTENCE: every agent's trace is saved as soon as its transcript grows (an assistant message whose
//     call is still running included), so a SIGKILL leaves it;
//   - `loom-trajectory.json` (`./atif.ts`), rewritten at once on a new tool call and every 2 s otherwise;
//   - the MCP calls the agents' repl code makes (`ToolBridge.onToolCall`), recorded for that trajectory;
//   - the projection of what the transcripts gained into ACP `session/update`s (`./protocol.ts` `project`).
// Nothing here changes what the agent does: the loop, prompt, repl, library and sub-agents are the Session's.
import { join, relative } from "@std/path";
import { Session, type SessionOptions } from "../session.ts";
import type { Handoff } from "../session.ts";
import type { ChatMessage } from "../providers/types.ts";
import type { ToolCallEvent } from "../worker/bridge.ts";
import type { RolloutResult } from "../worker/rollout.ts";
import { quiesceGraceMs } from "../worker/worker.ts";
import { type AgentLabel, callIdOf, modelValueOfSpec, project, type Update } from "./protocol.ts";
import { MCP_CALLS_FILE, writeLoomTrajectory } from "./atif.ts";

/** How often the transcripts are re-read while a turn runs (a sub-agent has no progress callback of its own). */
const TICK_MS = 250;
/** How often `loom-trajectory.json` is rewritten while something changes; a NEW tool call writes it at once. */
const ATIF_EVERY_MS = 2_000;
/** An MCP result's text is cut here on the wire and in the record. */
const MCP_TEXT_CAP = 20_000;
/** How long a cancelled turn is given to hand off before the cancelled prompt answers anyway. */
const CANCEL_SETTLE_MS = 5_000;

/** An MCP tool result as text: loom's repl-facing shape ({text, files}), then MCP's own ({content: [parts]}). */
export function mcpText(result: unknown): string {
  const r = result as { content?: unknown; text?: unknown } | undefined;
  let text: string;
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

export interface LiveConfig {
  /** Where `loom-trajectory.json` goes; absent: not written. */
  trajectory?: string;
  /** The session id the trajectory names. */
  sessionId?: string;
  version: string;
  log: (line: string) => void;
}

// deno-lint-ignore no-explicit-any
type AnyWorker = any;

/** How a turn ended, read off the Session — what task mode maps to an exit code and `loom acp` to a stop reason. */
export type TurnEnd = "completed" | "refused" | "provider_error" | "timed_out";

/** A provider error that outlived its retries, as the agent loop reports it (`worker/agent.ts`): a handoff notice. */
export const PROVIDER_ERROR_NOTICE = "[loom] provider error:";
/** A content refusal's notice (`providers/rejection.ts` `refusalNotice`). */
const REFUSAL_NOTICE = "[loom] the provider refused this content";

/** One `turn()`'s outcome. */
export interface Turn {
  cancelled: boolean;
  end: TurnEnd;
  notices: string[];
  /** The root handed off PARKED (live children or execs) and the grace ran out waiting for more. */
  leftRunning: boolean;
  startedAt: number;
}

export class LiveSession {
  session!: Session;
  /** Per worker id: how much of its transcript has been seen. */
  readonly seen = new Map<string, number>();
  /** Per worker id: the label its updates carry (non-root). */
  readonly labels = new Map<string, AgentLabel>();
  /** Per worker id: wire ids of tool calls started and not yet answered, in order. */
  readonly open = new Map<string, string[]>();
  readonly handoffs: Handoff[] = [];
  #wake?: () => void;
  #progress?: () => void;
  /** Where updates go: a turn's emitter, or the buffer between turns. */
  emit: (u: Update) => void = (u) => this.buffered.push(u);
  buffered: Update[] = [];
  /** MCP calls seen and not yet projected, in order. */
  readonly mcp: ToolCallEvent[] = [];
  /** MCP call id -> the wire id of the call it was made inside (fixed when it started). */
  readonly mcpParent = new Map<string, string | undefined>();
  /** An MCP call's END, held until the call it ran inside answers (see `flush`). */
  readonly deferred = new Map<string, Update[]>();
  #dirty = false;
  #atifAt = 0;
  #atifBusy?: Promise<void>;
  #atifTimer?: ReturnType<typeof setTimeout>;
  #urgent = false;
  #cancel?: () => void;
  /** A cancelled turn that had not handed off when its cancel was answered: the handoff count to wait past. */
  #owed?: number;
  closed = false;

  private constructor(readonly cfg: LiveConfig) {}

  /** `Session.open` with the watch attached: the caller's own `onHandoff` / `onProgress` still run. */
  static async open(opts: SessionOptions, cfg: LiveConfig): Promise<LiveSession> {
    const live = new LiveSession(cfg);
    live.session = await Session.open({
      ...opts,
      onHandoff: (h) => {
        live.handoffs.push(h);
        opts.onHandoff?.(h);
        live.#wake?.();
      },
      onProgress: () => {
        opts.onProgress?.();
        live.#progress?.();
      },
    });
    // THE MCP CALLS REPL CODE MAKES: queued, projected by `flush` after the transcript calls they are made inside,
    // recorded for the trajectory when they end. The parent is fixed at START: by the end it may have answered.
    live.session.rollout.bridge.onToolCall = (ev) => {
      live.flush();
      if (ev.phase === "start") live.mcpParent.set(ev.id, live.parentOf(ev.worker.id));
      live.mcp.push(ev);
      if (ev.phase === "end") void live.#recordMcp(ev);
      live.flush();
    };
    return live;
  }

  /** The open call an MCP call was made inside: the caller's newest unanswered call. */
  parentOf(workerId: string): string | undefined {
    const open = this.open.get(workerId);
    return open?.length ? open[open.length - 1] : undefined;
  }

  async #recordMcp(ev: ToolCallEvent): Promise<void> {
    const parent = this.mcpParent.get(ev.id);
    const logDir = this.session.rollout.workers.get(ev.worker.id)?.logDir;
    const raw = parent && parent.startsWith(`${ev.worker.id}/`)
      ? parent.slice(ev.worker.id.length + 1)
      : parent;
    const row = {
      id: ev.id,
      agentId: ev.worker.id,
      agent: ev.worker.name,
      // The caller's folder, run-relative: what a live trajectory matches on before meta.json names the id.
      ...(logDir ? { dir: relative(this.session.runDir, logDir) } : {}),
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
        join(this.session.runDir, MCP_CALLS_FILE),
        JSON.stringify(row) + "\n",
        {
          append: true,
        },
      );
    } catch { /* a record that cannot be written is not a reason to fail the call */ }
    this.#dirty = true;
  }

  /** Persist and project whatever every agent's transcript gained since the last look, and the MCP calls. */
  flush(): void {
    const rollout = this.session.rollout;
    const root = rollout.root as AnyWorker;
    for (const w of rollout.workers.values() as Iterable<AnyWorker>) {
      const transcript = w?.transcript as ChatMessage[] | undefined;
      if (!Array.isArray(transcript)) continue;
      const isRoot = w === root;
      let from = this.seen.get(w.id);
      if (from === undefined) {
        // Index 0 is the system prompt; a NEW agent's transcript is otherwise all news.
        from = isRoot ? transcript.length : 1;
        if (!isRoot) {
          const parentId = w.parent?.id as string | undefined;
          const pcall = parentId ? this.parentOf(parentId) : undefined;
          this.labels.set(w.id, {
            id: String(w.id),
            name: String(w.name ?? w.id),
            ...(parentId ? { parentId: String(parentId) } : {}),
            ...(pcall ? { parentToolCallId: pcall } : {}),
          });
        }
      }
      if (transcript.length < from) from = transcript.length; // compaction shortened it
      if (transcript.length === from) {
        this.seen.set(w.id, from);
        continue;
      }
      const fresh = transcript.slice(from);
      this.seen.set(w.id, transcript.length);
      // LIVE PERSISTENCE: the transcript grew, so its trace goes to disk now.
      try {
        w.persistTrace?.();
      } catch { /* the next save will say so */ }
      this.#dirty = true;
      const label = isRoot ? undefined : this.labels.get(w.id);
      for (const u of project(fresh, label)) {
        const open = this.open.get(w.id) ?? [];
        if (u.sessionUpdate === "tool_call") {
          open.push(String(u.toolCallId));
          this.#urgent = true;
        }
        if (u.sessionUpdate === "tool_call_update") {
          const i = open.indexOf(String(u.toolCallId));
          if (i >= 0) open.splice(i, 1);
          // The MCP calls made inside it finish FIRST, so a client that ends a step at the first completed call
          // (Harbor's converter does) keeps the repl call and its inner calls in one step.
          for (const d of this.deferred.get(String(u.toolCallId)) ?? []) this.emit(d);
          this.deferred.delete(String(u.toolCallId));
        }
        this.open.set(w.id, open);
        this.emit(u);
      }
    }
    for (const ev of this.mcp.splice(0)) {
      const parent = this.mcpParent.get(ev.id);
      const isRoot = ev.worker.id === root?.id;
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
      const toolCallId = callIdOf(ev.id, isRoot ? undefined : this.labels.get(ev.worker.id));
      if (ev.phase === "start") {
        this.emit({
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
        const stillOpen = parent && (this.open.get(ev.worker.id) ?? []).includes(parent);
        if (stillOpen) this.deferred.set(parent, [...(this.deferred.get(parent) ?? []), end]);
        else this.emit(end);
      }
    }
    this.#maybeAtif();
  }

  /** Inner calls whose repl call never answered (cancelled, timed out) still get their end. */
  #releaseDeferred(): void {
    for (const ds of this.deferred.values()) for (const d of ds) this.emit(d);
    this.deferred.clear();
  }

  #maybeAtif(): void {
    if (!this.#dirty || this.closed || !this.cfg.trajectory) return;
    const wait = ATIF_EVERY_MS - (Date.now() - this.#atifAt);
    if (this.#urgent || wait <= 0) {
      if (this.#atifBusy) {
        // a write is running: one more after it, so the newest state lands
        if (!this.#atifTimer) this.#atifTimer = setTimeout(() => this.#trailing(), 50);
        return;
      }
      this.#urgent = false;
      void this.writeTrajectory();
    } else if (!this.#atifTimer) {
      this.#atifTimer = setTimeout(() => this.#trailing(), wait);
    }
  }

  #trailing(): void {
    this.#atifTimer = undefined;
    this.#maybeAtif();
  }

  /** Rewrite `loom-trajectory.json` — at most one write at a time; waits for one in flight, then writes. */
  async writeTrajectory(): Promise<void> {
    const out = this.cfg.trajectory;
    if (!out) return;
    if (this.#atifBusy) await this.#atifBusy;
    this.#dirty = false;
    this.#atifAt = Date.now();
    this.#atifBusy = writeLoomTrajectory(this.session.runDir, {
      sessionId: this.cfg.sessionId ?? "",
      version: this.cfg.version,
      model: modelValueOfSpec(this.session.spec),
      out,
    }).then(
      () => {},
      (err) => this.cfg.log(`[loom] loom-trajectory.json not written: ${(err as Error).message}`),
    )
      .finally(() => (this.#atifBusy = undefined));
    await this.#atifBusy;
  }

  /** How the turn ended, from the handoffs since `from` (an index into `handoffs`) and the root's state. */
  #turnEnd(from: number, timedOut: boolean): { end: TurnEnd; notices: string[] } {
    const notices = this.handoffs.slice(from).flatMap((h) => h.notices ?? []);
    if (timedOut) return { end: "timed_out", notices };
    const root = this.session.rollout.root as AnyWorker;
    // The root's refusal is its LAST call's; the notice says it was this turn's.
    if (root?.refusal && notices.some((n) => n.startsWith(REFUSAL_NOTICE))) {
      return { end: "refused", notices };
    }
    if (notices.some((n) => n.startsWith(PROVIDER_ERROR_NOTICE))) {
      return { end: "provider_error", notices };
    }
    return { end: "completed", notices };
  }

  /**
   * Resolve at the first handoff past `seen` (its status), at `ms` ("timeout", when given) or on `cancel()`
   * ("cancelled"). The ONE wait every turn, settle and catch-up below uses.
   */
  #handoffAfter(seen: number, ms?: number, cancellable = false): Promise<string> {
    return new Promise((resolve) => {
      const timer = ms === undefined
        ? undefined
        : setTimeout(() => done("timeout"), Math.max(0, ms));
      const done = (s: string) => {
        clearTimeout(timer);
        this.#wake = undefined;
        if (cancellable) this.#cancel = undefined;
        resolve(s);
      };
      this.#wake = () => {
        if (this.handoffs.length > seen) done(this.handoffs[this.handoffs.length - 1].status);
      };
      if (cancellable) this.#cancel = () => done("cancelled");
      this.#wake();
    });
  }

  /** Wait past `seen` with the turn interrupted: the interrupt is latched (`AgentWorker.interrupt`), so any model
   * call the turn starts is refused and a cancelled turn really ends. */
  async #drain(seen: number, ms: number): Promise<boolean> {
    // Not a duplicate of `cancel()`'s. The latch clears when the agent's turn ends, so by the time this runs -
    // after a cancelled prompt resolves, or for the `#owed` catch-up at the head of the NEXT prompt - the root
    // may be in a later turn of its own that `cancel()`'s interrupt never reached.
    this.session.interrupt();
    return (await this.#handoffAfter(seen, ms)) !== "timeout";
  }

  /**
   * ONE INTERACTIVE TURN (`loom acp`'s prompt): `Session.send`, then the root's handoff. A PARKED handoff means
   * something under it is still going (a sub-agent, a promoted exec), so its next one is awaited within the
   * quiescence grace a task-mode root gets (`Worker.read`). `ttl.deadline` (epoch ms) is the time limit: the turn
   * is ended and the session closed, with `ttl.notice` said.
   */
  async turn(
    text: string,
    emit: (u: Update) => void,
    ttl?: { deadline: number; notice: string },
  ): Promise<Turn> {
    const deadline = ttl?.deadline;
    if (this.#owed !== undefined) {
      // the previous turn was cancelled and had not handed off: finish it first, silently
      const owed = this.#owed;
      this.#owed = undefined;
      this.emit = () => {};
      await this.#drain(
        owed,
        deadline === undefined ? CANCEL_SETTLE_MS * 6 : deadline - Date.now(),
      );
      this.flush();
      this.buffered = [];
    }
    // What happened between turns (a child's late report waking the root) goes out first.
    for (const u of this.buffered.splice(0)) emit(u);
    this.emit = emit;
    const startedAt = Date.now();
    const before = this.handoffs.length;
    const unwatch = this.#watch();
    let seen = before;
    let cancelled = false;
    let timedOut = false;
    let leftRunning = false;
    try {
      this.session.send(text);
      for (;;) {
        const parked = seen > before && this.handoffs[seen - 1]?.status === "parked";
        const left = deadline === undefined ? undefined : deadline - Date.now();
        const grace = parked ? quiesceGraceMs() : undefined;
        const ms = left === undefined ? grace : grace === undefined ? left : Math.min(left, grace);
        const status = await this.#handoffAfter(seen, ms, true);
        if (status === "cancelled") cancelled = true;
        else if (status === "timeout") {
          if (left !== undefined && left <= (grace ?? Infinity)) timedOut = true;
          else leftRunning = true;
        } else seen = this.handoffs.length;
        if (status !== "parked") break;
      }
      // A CANCELLED TURN IS STOPPED, NOT ABANDONED: any model call it starts is aborted until the root hands off,
      // so its late answer cannot end the NEXT turn.
      if (cancelled && !(await this.#drain(seen, CANCEL_SETTLE_MS))) this.#owed = seen;
    } finally {
      unwatch();
    }
    const { end, notices } = this.#turnEnd(before, timedOut);
    if (timedOut) {
      notices.push(ttl!.notice);
      this.session.interrupt();
      await this.close(this.session.rollout.result()).catch((err) =>
        this.cfg.log(`[loom] close failed: ${(err as Error).message}`)
      );
      this.flush();
    }
    for (const n of notices) {
      emit({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: n } });
    }
    this.emit = (u) => this.buffered.push(u);
    return { cancelled, end, notices, leftRunning, startedAt };
  }

  /**
   * ACP's cancel: stop the turn's model call AND its tool calls. `interrupt()` is the UI's Ctrl-C (it aborts the
   * model call); a running repl call cannot be cancelled short of ending its process (`AgentWorker.interrupt`),
   * so the root's busy repls are stopped through `stopRepl`, `repl_stop`'s own path — which costs that repl's
   * variables. Sub-agents are not the turn and keep going.
   */
  cancel(): void {
    // Here as well as in `#drain`: a cancel that lands before the turn has registered `#cancel` resolves
    // nothing, so no `#drain` runs for it, and this is the only interrupt it gets.
    this.session.interrupt();
    const root = this.session.rollout.root as AnyWorker;
    for (const r of root?.repls ?? []) if (r.running) void root.stopRepl(r.name).catch(() => {});
    this.#cancel?.();
  }

  /**
   * TASK MODE: the Session's own `run()` (its TTL, its ending, its result — so the exit code is unchanged), watched.
   */
  async runTask(): Promise<RolloutResult> {
    this.emit = () => {}; // no transport: nothing is projected anywhere
    this.buffered = [];
    const unwatch = this.#watch();
    try {
      return await this.session.run();
    } finally {
      unwatch();
    }
  }

  /** Flush on the tick and on the root's progress while something runs; the returned stop flushes once more. */
  #watch(): () => void {
    // A poll, and why no event replaces it: only the ROOT reports progress (`#progress` below); a sub-agent
    // has no progress callback that reaches here, so its transcript's appends are seen only by re-reading.
    const tick = setInterval(() => this.flush(), TICK_MS);
    this.#progress = () => this.flush();
    return () => {
      clearInterval(tick);
      this.#progress = undefined;
      this.flush();
      this.#releaseDeferred();
    };
  }

  /**
   * `Session.close(result)`, then the trajectory once more. The SAME promise to every caller: a second close (main's
   * `finally` while a signal's close is writing) waits for the first, as `Session.close` makes it.
   */
  close(result?: RolloutResult): Promise<void> {
    this.#closing ??= this.#close(result);
    return this.#closing;
  }
  #closing?: Promise<void>;

  async #close(result?: RolloutResult): Promise<void> {
    this.closed = true;
    if (this.#atifTimer) clearTimeout(this.#atifTimer);
    this.flush(); // persists every grown transcript, the in-flight assistant message included
    // A FAILED CLOSE IS RETHROWN, after the trajectory: task mode's exit 1 for a trace that could not be written
    // (main.ts's outer catch, "harness fault") depends on it reaching main.
    let failure: unknown;
    try {
      await this.session.close(result);
    } catch (err) {
      failure = err;
    }
    await this.writeTrajectory();
    if (failure !== undefined) throw failure;
  }
}
