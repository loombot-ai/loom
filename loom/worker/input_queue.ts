// InputQueue — one per worker; the only thing that wakes a parked worker.
// Deliberately dumb: it stores, orders, and signals. The flush and the park decision live in
// Worker.read() (loom-hq/docs/object-design.md §1).
import type { Message, Unstamped } from "./types.ts";

export class InputQueue {
  #q: Message[] = [];
  #seq = 0;
  #waiters: (() => void)[] = [];

  /**
   * CALLED FOR EVERY MESSAGE THAT ARRIVES, AS IT ARRIVES - the one place all of them pass through, whichever
   * sender put them there (a person's instruction, a repl's value, a shell worker's line, an MCP server's
   * push, a child's handoff).
   *
   * ONE READER, AND IT IS A FRONT END'S: loomd installs it on the session's own queue to decide whether the
   * person should be woken (card t20261101-022930-f840). IT RUNS BEFORE THE WAKE, on purpose - the wake is what
   * starts the turn, and after that the object being observed IS the turn.
   *
   * IT MUST NOT THROW: a throwing observer would lose the message it was called about, so whoever installs one
   * catches inside it. `session.ts` is the only installer and says so there.
   */
  onArrive?: (m: Message) => void;

  /** Stamp with the next seq, tell the observer, enqueue, wake every waiter. Generic so a caller that
   * pushed a handoff gets a handoff back, not the whole union. */
  push<T extends Unstamped>(e: T): T & { seq: number } {
    const m = { ...e, seq: ++this.#seq };
    // **THE OBSERVER RUNS BEFORE THE QUEUE CAN SEE THE MESSAGE** (measured, 2026-10-31). `Worker.status` reads
    // `inputQueue.length > 0` as "a queued message, so I am running" - so a hook that ran AFTER the enqueue was
    // told the session was BUSY by the very message it was deciding about, and every notification this feature
    // exists to send was suppressed. Before the enqueue, the question `Session.busy` asks is about the session
    // as it was when the message arrived, which is the only moment it can be asked.
    this.onArrive?.(m as Message);
    this.#q.push(m as Message);
    const waiters = this.#waiters;
    this.#waiters = [];
    for (const wake of waiters) wake();
    return m;
  }

  get length(): number {
    return this.#q.length;
  }

  /**
   * What is waiting, WITHOUT consuming it — a copy, so a reader cannot reach in and reorder or drop.
   * For a screen that has to show a message between its send and the drain that folds it into the
   * transcript (`AgentWorker.queuedInputs`); nothing that decides anything reads it.
   */
  peek(): readonly Message[] {
    return [...this.#q];
  }

  /** Pop everything — non-blocking. What an agent loop uses between turns. */
  drain(): Message[] {
    const all = this.#q;
    this.#q = [];
    return all;
  }

  /**
   * Resolve once the queue is non-empty, WITHOUT consuming: the message that woke
   * you is still there for the following drain(), and a handoff carries the payload,
   * so consuming here would swallow it. Every reader drains — a code worker's
   * the agent loop is the only reader — so there is no consuming variant.
   *
   * Checks the queue FIRST. Otherwise a push landing between a caller's
   * "am I quiescent?" test and its await would never wake anyone — the worker
   * would hang forever holding a message it was already sent.
   */
  whenReady(): Promise<void> {
    if (this.#q.length) return Promise.resolve();
    return new Promise((resolve) => this.#waiters.push(resolve));
  }

  /**
   * Resolve once something queued MATCHES, without consuming — re-parking on each push until it does.
   *
   * Generic on purpose: the predicate is the caller's business, which is what this file's header means by
   * "deliberately dumb — it stores, orders, and signals; the park decision lives in Worker.read()". An
   * earlier version hard-coded `from === "user"` here and that put topology knowledge in the wrong object.
   *
   * **This replaced a sequence-number watermark, and the replacement is the fix.** The interrupt path used
   * to park for anything "newer than everything currently queued", because a worker with a live child has
   * machine messages arriving continuously and the interrupted loop otherwise resumed on them instantly —
   * so Ctrl-C aborted one call after another and the prompt never came back. Real problem, over-general
   * cure: "newer" depends on arrival ORDER, so a message the user typed BEFORE pressing Ctrl-C was
   * indistinguishable from a repl result and sat unread until something newer arrived. Reported by Xiaohu
   * 2026-09-21, who typed twice during a stalled call and had to kill the session to recover.
   *
   * Loops on the NEXT push rather than on `whenReady`, which resolves immediately whenever the queue is
   * non-empty — with machine messages sitting in it that would spin instead of parking.
   */
  async whenMatching(match: (m: Message) => boolean): Promise<void> {
    while (!this.#q.some(match)) {
      await new Promise<void>((resolve) => this.#waiters.push(resolve));
    }
  }
}
