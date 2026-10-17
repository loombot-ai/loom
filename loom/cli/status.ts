// The system-status row: what loom is holding right now, in one dim line above the prompt.
//
// Why above: the input box has to stay the LAST row ink draws (see `tui.tsx` — a row after it
// reopens the stacked-frame bug the layout test pins), and everything else that is not the
// conversation already lives in that column: the collapsed run of machinery, then this row.
//
// Why a separate module: this is a **pure string builder** over the worker tree, so it is testable
// without a terminal — the same reason `/jobs` lives in `commands.ts` as `walk`. It answers
// three questions the collapsed machinery cannot, because they are about state and not events:
// how many processes am I holding, how many of them are agents, and how full is the context.
import type { Session } from "../session.ts";
import type { WorkerStatus } from "../worker/types.ts";
import { AgentWorker } from "../worker/agent.ts";

/**
 * How long one provider call may be open before the row starts saying so.
 *
 * A healthy turn is seconds, so this is high enough that normal work never shows a ticking number and
 * low enough to appear long before the 300s stall timeout — the window in which a user reaches for
 * `sample` was five minutes of no feedback at all.
 */
export const QUIET_WAIT_SEC = 20;

/**
 * How long an exec may be outstanding before the row says how long, in seconds.
 *
 * Higher than `QUIET_WAIT_SEC` because the two clocks measure different kinds of patience: nobody
 * chooses to wait 20s on a model, while a build or a test suite legitimately takes minutes and its
 * age is not news. Past a minute it is: a promoted exec is normal, a stale one is not, and the row
 * cannot tell you which without the number
 * (tracking:an-exec-can-hang-for-hours-unseen-and-unkillable — an exec outstanding for 13.5 hours
 * and one outstanding for 2 seconds rendered identically, as `1 mid-exec`).
 */
export const SLOW_EXEC_SEC = 60;

/**
 * Seconds as a magnitude a human reads at a glance: `48620` → `13.5h`.
 *
 * Exact seconds up to 90, because that is the range where a person is counting them, then minutes,
 * then hours with one decimal. The bug this exists for is `48620s` being technically complete and
 * practically unreadable — the whole point of printing an age is that a multi-hour one cannot be
 * mistaken for ordinary work.
 */
export function elapsed(sec: number): string {
  if (sec < 90) return `${Math.round(sec)}s`;
  if (sec < 5400) return `${Math.round(sec / 60)}m`;
  return `${(sec / 3600).toFixed(1)}h`;
}

/** The counts behind the row. Data, not text: a web UI would render these its own way. */
export interface SystemStatus {
  /** The ROOT's own repls — the ones `repl_list` shows. A nested agent's repls are its own. */
  repls: number;
  /** How many of those are mid-exec. */
  running: number;
  /**
   * How long the LONGEST outstanding exec has been running, once that is worth saying
   * (`SLOW_EXEC_SEC`); undefined when nothing is mid-exec or it is all young.
   *
   * Beside `running` rather than instead of it: the count answers "how much is going on" and this
   * answers "for how long", and it was the missing one. Same "report it only once it matters" rule as
   * `waitingSec`, for the same reason — a digit ticking through normal work is how a row stops being
   * read.
   */
  execSec?: number;
  /** The root's own status — `waiting` included, since it is a `WorkerStatus` member and not a
   * separate flag to recombine here. */
  status: WorkerStatus;
  /** Live sub-agents anywhere below the root. */
  agents: number;
  /**
   * Agents compacting right now, anywhere in the tree INCLUDING the root.
   *
   * The one number in this row that is not about the quota: a compactor is harness-owned and parentless,
   * so its repl is a real process `procsUsed` does not count and `procBudget` does not limit. That is the
   * definition (`maxProcesses` is the agents' quota, not the host's capacity), and this field is what
   * keeps the definition honest — a host is sized as `procBudget` plus these, and without it that second
   * term was invisible.
   */
  compacting: number;
  /** Processes the root has committed, against what it may hold — the budget a spawn fails on. */
  procsUsed: number;
  procBudget: number;
  /** Context tokens the LAST provider call paid for, and the mark compaction fires at (0 = off). */
  context: number;
  /**
   * Seconds the open provider call has been waiting, once that is long enough to be worth saying.
   *
   * Undefined when no call is open OR when it is still young — the row must not gain a digit that
   * changes every second during normal work, which is why the threshold lives here and not in the
   * renderer: a caller reading `SystemStatus` as data wants the same "is this worth reporting" answer.
   */
  waitingSec?: number;
  contextLimit: number;
  /**
   * Prompt-cache tokens for this run so far: read from the cache, and written into it.
   *
   * Here because the ROW is where a regression would be seen. The cost of caching is invisible without it —
   * a write bills at 1.25x, so a run that writes a big prefix and reads none of it is paying MORE than one
   * with caching off, and nothing said so. Measured at the time this was added: ordinary agent turns read
   * 98.6% of their prompt tokens from cache, while the compaction fork read 3.1% and wrote ~200k per run,
   * which nobody had noticed in the months the numbers were being collected
   * (tracking:compaction-fork-misses-the-prompt-cache).
   */
  cacheRead: number;
  cacheWrite: number;
}

/** Read the tree. `undefined` before `start()`, when there is nothing to report yet. */
export function systemStatus(session: Session): SystemStatus | undefined {
  const root = session.rollout.root;
  if (!root) return undefined;
  // Terminal workers are records, not processes: counting them would report load that has gone.
  const live = root.subtree().filter((w) => !w.terminal && w !== root);
  const repls = root.repls;
  return {
    repls: repls.length,
    running: repls.filter((r) => r.running).length,
    // The OLDEST live exec, because a fresh one beside a hung one must not hide it — that masking is
    // how 13.5 hours went unnoticed. `busyForSec` is undefined on an idle repl, so this is a max over
    // the running ones without needing the flag.
    execSec: (() => {
      const ages = repls.map((r) => r.busyForSec ?? 0);
      const oldest = ages.length ? Math.max(...ages) : 0;
      return oldest >= SLOW_EXEC_SEC ? oldest : undefined;
    })(),
    status: root.status,
    agents: live.filter((w) => w instanceof AgentWorker).length,
    // The ROOT counts too — it is the agent most likely to be compacting, being the one with the longest
    // conversation — so this walks root plus descendants rather than `live`, which excludes it.
    compacting: [root, ...live].filter((w) => w instanceof AgentWorker && w.compacting).length,
    procsUsed: root.procSpent,
    procBudget: root.procBudget,
    context: root.usage?.lastInput ?? 0,
    contextLimit: session.contextLimit,
    // The WHOLE TREE's cache traffic, not the root's: a compaction fork and a sub-agent spend real tokens
    // and the person watching one row is paying for all of them. `totals()` includes workers that have been
    // purged, which per-worker arithmetic here could not.
    cacheRead: session.rollout.totals().cacheRead,
    cacheWrite: session.rollout.totals().cacheWrite,
    // Past QUIET_WAIT_SEC only. A stalled attempt is invisible until the stall watchdog fires and
    // retries (`FIRST_EVENT_MS` / `SILENCE_MS`), so this covers the window where loom looks hung.
    waitingSec: root instanceof AgentWorker && (root.thinkingSec ?? 0) >= QUIET_WAIT_SEC
      ? root.thinkingSec
      : undefined,
  };
}

/** 48153 → `48.2k`. Tokens are read as a magnitude, never counted exactly. */
function tokens(n: number): string {
  if (n < 1000) return `${n}`;
  if (n < 100_000) return `${(n / 1000).toFixed(1)}k`;
  return `${Math.round(n / 1000)}k`;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * One line, and only ever one.
 *
 * It opens with the one thing you always want to know — its `WorkerStatus`, straight from the tree:
 * is loom working, thinking, deliberately waiting on its own work, or waiting for YOU? `running` was
 * once the only word for all of working, so a session 18 minutes into one provider call read the same
 * as a wedged one; `thinking` is the narrower answer. A word, not a colour or a
 * spinner: it is unambiguous when pasted into a bug report, and "is the task done?" should be
 * answerable by looking rather than by asking. It is the only part that is never dropped, so a session
 * that holds nothing still says which it is.
 *
 * The ranking lives in `Worker.status` and not here, which is the whole point: this function chooses
 * no words. It used to recompute one from the CLI's `busy` flag, and that is how the row came to
 * disagree with `describe()` about the same worker in 18 of 30 combinations.
 *
 * Zero-valued parts are dropped: a resting session holds no sub-agents and saying so three times
 * is the kind of chrome you stop reading. Repls and the process budget show as soon as anything is
 * held, because they are the two numbers a spawn or an exec can fail on, and context shows once it
 * is nonzero. A repl is created lazily by the exec that first names one, so "0 repls · procs 0/32"
 * is the true state of every conversation before its first exec and worth nothing.
 *
 * NOT truncated, and no longer takes a width. Truncating to `width - 1` was meant to stop the row
 * wrapping, and it caused the thing it was preventing: on a narrower window that row exceeds the
 * width, the terminal re-wraps it into two rows, ink believes it wrote one, erases one, and the
 * remainder survives. Repeated over a drag-resize that leaves a row of half-drawn copies. Letting
 * ink wrap it means ink counts the rows it actually drew.
 */
export function formatStatus(s: SystemStatus): string {
  // ONE word, straight from the tree. `thinking` is a WorkerStatus now, so there is no second axis to
  // combine and no way for this row to disagree with `describe()` — which it did in 18 of the 30
  // combinations of the old (status, activity, busy), including rendering "running" for a worker that
  // had already exited.
  //
  // The `busy` parameter is GONE, not merely unused. It was the CLI's "a turn is in flight" boolean,
  // and it existed to smooth a strobe that was an artefact of the second axis: `activity` blinked to
  // undefined between two tool calls, so a word driven by it flickered. `status` never blinks — a
  // worker mid-turn is `running` whether or not a provider call happens to be open at that instant —
  // so the smoothing had nothing left to smooth, and a parameter that changes no output is a lie
  // about the interface. `store.busy` itself survives: the TUI still needs it for Ctrl-D arming and
  // abandonment, which are questions about the CLI's own turn, not about the tree.
  const parts: string[] = [s.status];
  // Directly after the word it qualifies: "thinking 143s" answers the question the word alone raises
  // once it has been on screen a while. Dropped entirely when short, so a normal turn reads as before.
  //
  // And it names the way out. Ctrl-C aborts the call and the transcript stays clean, so "continue"
  // retries it — but nothing advertised that while you were stuck, which is the half of this bug the
  // elapsed count alone does not fix: a user watching a silent row reached for `sample` instead. The
  // hint appears ONLY past the threshold, where waiting has become a decision; on a normal turn it
  // would be noise offering to cancel work that is about to land.
  if (s.waitingSec !== undefined) {
    parts[0] = `${s.status} ${s.waitingSec}s — Ctrl-C to abandon`;
  }
  const holding = s.repls || s.agents || s.procsUsed || s.context || s.compacting;
  if (!holding) return `  ${parts[0]}`;
  // "mid-exec", not "running": the word is already taken by the line's first part, where it means
  // the AGENT is working. A repl running code is a different fact and needs a different word.
  //
  // And this field is why the first part may say `thinking` over a busy repl at all: a promoted exec
  // is reported HERE, independently of the status word, so giving the word to the open provider call
  // hides nothing (`AgentWorker.thinking`). Deleting this count would take that guarantee with it.
  // ...and how long the oldest of them has been going, once that is old enough to matter. A bare
  // count was not enough: a 13.5-hour exec and a 2-second one both rendered as `(1 mid-exec)`, so the
  // row a human watches all day could not tell healthy work from a hang
  // (tracking:an-exec-can-hang-for-hours-unseen-and-unkillable). Inside the same parenthetical rather
  // than as a second part, because it qualifies THIS count and nothing else.
  const age = s.execSec === undefined ? "" : ` ${elapsed(s.execSec)}`;
  parts.push(plural(s.repls, "repl") + (s.running ? ` (${s.running} mid-exec${age})` : ""));
  if (s.agents) parts.push(plural(s.agents, "sub-agent"));
  // BEFORE `procs`, and deliberately adjacent to it: it is the term that number does not include. A
  // compaction spends an OS process no budget reserves, so reading "procs 1/1 · compacting" tells you the
  // host is running two, which "procs 1/1" alone silently denied.
  //
  // The bare word when there is one, because that is the overwhelmingly common case and a count of 1 reads
  // as though a number were the point. Zero is dropped like every other zero in this row.
  if (s.compacting) {
    parts.push(s.compacting === 1 ? "compacting" : `${s.compacting} compacting`);
  }
  parts.push(`procs ${s.procsUsed}/${s.procBudget}`);
  // ALWAYS with its denominator, because `contextLimit` is `Session.contextLimit` and a session cannot
  // be opened without a positive window (`rollout.ts` refuses one). The two branches that used to drop
  // it existed for `--max-context 0`, the never-compact mode, which no longer exists — and a row
  // reading `ctx 48.0k` with no mark was the only visible sign a run had it.
  //
  // NO PERCENTAGE (Xiaohu, 2026-10-10): the pair says it, and the row reads faster without it. The
  // page's row dropped its own in the same change, so the two still read alike.
  if (s.context) {
    parts.push(`ctx ${tokens(s.context)}/${tokens(s.contextLimit)}`);
  }
  // CACHE, as a share and a write count, and only once there is cache traffic to report — a scripted run and
  // a provider without prompt caching say nothing rather than "cache 0%".
  //
  // Two numbers because they answer different questions. The SHARE is health: 98% means the prefix is being
  // reused, and a number that falls tells you a prompt change started invalidating it. The WRITE is the bill:
  // it charges 1.25x, it is what a cache MISS costs, and it is the number that made a compaction fork
  // writing ~200k tokens per run visible after months of it being invisible.
  const cacheTotal = s.cacheRead + s.cacheWrite;
  if (cacheTotal) {
    const share = Math.round((s.cacheRead / cacheTotal) * 100);
    parts.push(`cache ${share}%${s.cacheWrite ? ` (wrote ${tokens(s.cacheWrite)})` : ""}`);
  }
  return `  ${parts.join(" · ")}`;
}
