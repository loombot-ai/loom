// A loom `Session` WATCHED from outside, the one thing `loom acp` and task mode share: the same `Session.open`, plus
//   - LIVE PERSISTENCE: every agent's trace is saved as soon as its transcript grows (an assistant message whose
//     call is still running included — loom itself saves only when the next input is taken), so a SIGKILL leaves it;
//   - `loom-trajectory.json` (ATIF, `./atif.ts`), rewritten at once on a new tool call and every 2 s otherwise;
//   - the MCP calls the agents' repl code makes (`ToolBridge.onToolCall`), recorded for that trajectory;
//   - the projection of what the transcripts gained into ACP `session/update`s (`./protocol.ts` `project`), handed to
//     `emit` — the ACP door sends them on the wire, task mode passes a sink.
// Nothing here changes what the agent does: the loop, prompt, repl, library and sub-agents are the Session's.
import { join } from "@std/path";
import { Session, type SessionOptions } from "../session.ts";
import type { Handoff } from "../session.ts";
import type { ChatMessage } from "../providers/types.ts";
import type { ToolCallEvent } from "../worker/bridge.ts";
import type { RolloutResult } from "../worker/rollout.ts";
import { type AgentLabel, callIdOf, modelValueOfSpec, project, type Update } from "./protocol.ts";
import { MCP_CALLS_FILE, writeLoomTrajectory } from "./atif.ts";

/** How often the transcripts are re-read while a turn runs. A sub-agent has no progress callback of its own (only the
 * root's is wired), so its calls are seen on this clock. */
export const TICK_MS = 250;
/** How often `loom-trajectory.json` is rewritten while something is changing — except that a NEW tool call (the thing
 * a kill would otherwise lose) writes it at once. */
const ATIF_EVERY_MS = 2_000;
/** An MCP result's text is cut here on the wire and in the record. */
const MCP_TEXT_CAP = 20_000;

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
  /** Project sub-agents' tool calls too (default true). */
  subagentCalls?: boolean;
  version: string;
  log: (line: string) => void;
}

// deno-lint-ignore no-explicit-any
type AnyWorker = any;

/** How one turn ended, read off the Session — what task mode maps to an exit code and `loom acp` to a stop reason. */
export type TurnEnd = "completed" | "refused" | "provider_error" | "timed_out";

/** A provider error that outlived its retries, as the agent loop reports it (`worker/agent.ts`): a handoff notice. */
export const PROVIDER_ERROR_NOTICE = "[loom] provider error:";
/** A content refusal's notice (`providers/rejection.ts` `refusalNotice`). */
export const REFUSAL_NOTICE = "[loom] the provider refused this content";

export class LiveSession {
  session!: Session;
  /** Per worker id: how much of its transcript has been seen. */
  readonly seen = new Map<string, number>();
  /** Per worker id: the label its updates carry (non-root). */
  readonly labels = new Map<string, AgentLabel>();
  /** Per worker id: wire ids of tool calls started and not yet answered, in order. */
  readonly open = new Map<string, string[]>();
  readonly handoffs: Handoff[] = [];
  wake?: () => void;
  progress?: () => void;
  /** Where updates go: a prompt's emitter, or the buffer between prompts. */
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
  closed = false;
  prompts = 0;
  /** Set when a cancelled turn had not handed off by the time its cancel was answered: the handoff count to wait past. */
  owed?: number;

  private constructor(readonly cfg: LiveConfig) {}

  /** `Session.open` with the watch attached: the caller's own `onHandoff` / `onProgress` still run. */
  static async open(opts: SessionOptions, cfg: LiveConfig): Promise<LiveSession> {
    const live = new LiveSession(cfg);
    live.session = await Session.open({
      ...opts,
      onHandoff: (h) => {
        live.handoffs.push(h);
        opts.onHandoff?.(h);
        live.wake?.();
      },
      onProgress: () => {
        opts.onProgress?.();
        live.progress?.();
      },
    });
    // THE MCP CALLS REPL CODE MAKES: queued, projected by `flush` after the transcript calls they are made inside,
    // recorded for the trajectory when they end. The transcripts first, so the enclosing repl call is open; the
    // parent is fixed at START, since by the end the repl call may have answered.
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
      if (!isRoot && this.cfg.subagentCalls === false) continue;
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
  releaseDeferred(): void {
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

  /** How the last turn ended, from the handoffs since `from` (an index into `handoffs`) and the root's state. */
  turnEnd(from: number, timedOut: boolean): { end: TurnEnd; notices: string[] } {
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
   * TASK MODE: the Session's own `run()` (its TTL, its ending, its result — so the exit code is unchanged), watched:
   * live persistence and the trajectory on the tick, and once more at the end.
   */
  async runTask(): Promise<RolloutResult> {
    this.emit = () => {}; // no transport: nothing is projected anywhere
    this.buffered = [];
    const tick = setInterval(() => this.flush(), TICK_MS);
    this.progress = () => this.flush();
    try {
      return await this.session.run();
    } finally {
      clearInterval(tick);
      this.progress = undefined;
      this.flush();
      this.releaseDeferred();
    }
  }

  /** `Session.close(result)` — the result as given, as the CLI passes it — then the trajectory once more.
   * Idempotent. */
  close(result?: RolloutResult): Promise<void> {
    // The SAME promise to every caller: a second close (main's `finally` while a signal's close is writing) must
    // wait for the first, as `Session.close` makes it — returning early let the process exit 0 before the
    // signal handler re-raised (tests/hang_backstop_test.ts "SIGINT flushes the transcript").
    this.#closing ??= this.#close(result);
    return this.#closing;
  }
  #closing?: Promise<void>;

  async #close(result?: RolloutResult): Promise<void> {
    this.closed = true;
    if (this.#atifTimer) clearTimeout(this.#atifTimer);
    this.flush(); // persists every grown transcript, the in-flight assistant message included
    // A FAILED CLOSE IS RETHROWN, after the trajectory: `Session.#close` throws a trace that could not be written
    // AFTER its teardown, and task mode's exit 1 for it (main.ts's outer catch, "harness fault") depends on it
    // reaching main. `loom acp` closes with allSettled and logs it there.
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
