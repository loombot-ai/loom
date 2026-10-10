// The COMPACTOR: a harness-owned fork of the agent, asked to summarise its own conversation.
//
// **Why a fork rather than a summarising prompt.** The compactor is spawned with the parent's own
// messages as its history (`resume`) and the instruction from `compactor.md` as its one new turn. So
// the turns are not SERIALISED into a prompt — they ARE the turns, which buys three things at once:
// the provider's prefix cache matches from token zero (identical system prompt, identical tool
// schemas, identical messages), nothing is lost to rendering, and the compactor is a real agent that
// can check a claim before stating it.
//
// **It resumes the parent's FULL history, not just the part being replaced.** That is a cache decision
// with a prompt consequence, and both halves are load-bearing. The cache half is the TTL arithmetic at
// the `resume:` call site in `runCompaction`: the full history is a prefix the parent wrote seconds ago,
// where the slice's boundary was hours old. The prompt half is that the fork can now SEE what survives
// its own summary — it used to summarise blind and be told "write for yourself with those messages
// gone" — so `compactor.md` can name the boundary, forbid summarising past it, and ask it not to spend
// the cap restating material that is staying in the conversation verbatim.
//
// **The summariser is no longer "the call with no tool schemas".** That was how `ScriptedProvider`
// and the hang-backstop test told a summary apart from a turn, and a fork MUST send the parent's
// exact tool list or it misses the cache silently. So identification moved from an accident of the
// payload to a property of the CALLER: a compactor is an agent whose `purpose` is "compaction", and
// that marker rides in `GenerateOptions` — out of band, so it cannot perturb a single cached byte.
//
// **The report is the compactor's last prose-only assistant turn, NOT its handoff blocks.** A
// handoff is flushed through `OutputBuffer`, which caps at `maxInlineBytes` (8 KB by default) and
// replaces the middle with a marker. A summary is allowed to be far bigger than that — the cap is
// half of what it replaces — so taking the handoff would silently truncate exactly the message this
// design exists to stop truncating silently. The handoff is used for what it is reliable at: waking
// us when the child has spoken.
//
// **Searching from `from`, never from the end of the transcript.** The fork's history contains the
// PARENT's assistant turns. A compactor that dies before replying would otherwise hand back the
// parent's last assistant message as the "summary" — plausible prose, entirely wrong, and no error
// anywhere. `from` is the first index the compactor itself could have written.
import type { ChatMessage } from "../providers/types.ts";
import type { ContentRefusal } from "../providers/rejection.ts";
import { contentText } from "../content.ts";
import { rootUrl } from "../root.ts";

/** The instruction, as a reviewable FILE beside the code rather than a string const buried in it. */
const PROMPT_PATH = rootUrl("loom/worker/compactor.md");

let cached: string | undefined;

/** What the instruction needs to know about this particular compaction. */
interface Ask {
  /**
   * How many of the messages the fork can see are being REPLACED, counted from the first.
   *
   * A COUNT, not the parent's transcript index, and the two differ by one: the parent cuts at
   * `transcript[cut]` where index 0 is the system prompt, and a fork's history never contains that
   * system message (it is rebuilt at the spawn), so what the fork sees as its first message is the
   * parent's index 1. The instruction quotes this number as a boundary the fork can now LOOK at, so an
   * off-by-one here is a boundary drawn one message into surviving material.
   */
  cut: number;
  /**
   * How many messages sit AFTER that boundary — the tail the fork can see and must not summarise.
   *
   * Named in the instruction rather than left to be counted: the fork is being told that the part of
   * its own history beyond `cut` is staying verbatim, and a number it can check that claim against is
   * what makes the claim actionable instead of decorative.
   */
  tail: number;
  cap: number;
  /** The archive of the messages being replaced: provenance for any entry, and the safety net. */
  archive: string;
}

/**
 * The `Ask` for one compaction, derived so the two numbers in the instruction cannot disagree.
 *
 * `tail` is not a parameter anywhere: it is `history.length - cut` and nothing else, and a caller
 * allowed to pass it could tell the fork that more or fewer messages survive than actually do. Same
 * reason `summaryCap` exists in `compact.ts` — the number quoted in the prompt and the number the code
 * acts on are one expression.
 *
 * THROWS when the boundary is not inside the history it is a boundary of. That is a programming error,
 * not a runtime condition, and `#compact` turns every throw on this path into the archive pointer, so
 * the loud version costs a summary and the quiet version would cost a prompt that lies about what
 * survives.
 */
export function askFor(p: {
  history: ChatMessage[];
  cut: number;
  cap: number;
  archive: string;
}): Ask {
  if (p.cut < 1 || p.cut > p.history.length) {
    throw new Error(
      "compaction boundary " + p.cut + " is outside the " + p.history.length +
        " messages the fork is being sent",
    );
  }
  return { cut: p.cut, tail: p.history.length - p.cut, cap: p.cap, archive: p.archive };
}

/**
 * The instruction, with everything the compactor needs to act on filled in.
 *
 * Read once per process and kept: it is a shipped file, and a compaction fires at the moment the
 * agent can least afford extra work. A missing file THROWS, deliberately — `#compact` catches it and
 * degrades to the archive pointer, which is lossless, where a built-in fallback prompt would be a
 * second, never-exercised mode.
 */
export async function compactionInstruction(ask: Ask): Promise<string> {
  cached ??= await Deno.readTextFile(PROMPT_PATH);
  return cached
    .replaceAll("{{cut}}", String(ask.cut))
    .replaceAll("{{tail}}", String(ask.tail))
    .replaceAll("{{cap}}", String(ask.cap))
    .replaceAll("{{archive}}", ask.archive);
}

/**
 * What the parent sends back when a summary is too long — the whole reason a retry here is rational.
 *
 * A blind retry of the same prompt is superstition: same input, same model, same output. This one is
 * INFORMED, and the two numbers are the information.
 */
export function tooLongNotice(len: number, cap: number): string {
  return "[loom] That summary was NOT accepted: it is " + len + " characters and the cap is " +
    cap +
    " — it has to be shorter than what it replaces or the conversation grows instead of shrinking. " +
    "Send the summary again, shorter by at least " + (len - cap + 1) +
    " characters. Cut detail you " +
    "can re-read from the workdir before you cut anything the task depends on.";
}

/**
 * The compactor's latest PROSE-ONLY assistant turn at or after `from`, with its index.
 *
 * Prose-only because a turn that called a tool is the compactor checking something, not reporting.
 * The index comes back so a rejected reply is rejected ONCE: the next wait searches past it, or a
 * child that parks again without speaking would be told the same numbers twice.
 */
export function report(
  transcript: ChatMessage[],
  from: number,
): { text: string; at: number } | undefined {
  for (let i = transcript.length - 1; i >= from; i--) {
    const m = transcript[i];
    if (!m || m.role !== "assistant") continue;
    if (((m.tool_calls ?? []) as unknown[]).length) continue;
    const text = contentText(m.content).trim();
    if (text) return { text, at: i };
  }
  return undefined;
}

/**
 * One handoff, or the end of the worker — whichever comes first, with handoffs winning a tie.
 *
 * A sink rather than an `await` on an event: the child is STARTED by the spawn, so it can park and
 * hand off before the first caller gets here. Counting them means a report cannot be missed in that
 * window.
 */
export function handoffSink(): {
  onHandoff: () => void;
  next: (done: Promise<void>) => Promise<boolean>;
} {
  let pending = 0;
  let wake: (() => void) | undefined;
  const release = () => {
    const w = wake;
    wake = undefined;
    w?.();
  };
  return {
    onHandoff: () => {
      pending++;
      release();
    },
    async next(done: Promise<void>): Promise<boolean> {
      if (pending > 0) {
        pending--;
        return true;
      }
      await new Promise<void>((resolve) => {
        wake = resolve;
        void done.then(release);
      });
      if (pending > 0) {
        pending--;
        return true;
      }
      return false;
    },
  };
}

/** What the harness needs of a compactor. Narrow on purpose: no import of `agent.ts`, so this file
 * can be unit-tested against a fake worker, which is where the retry and the `from` guard are
 * pinned. */
export interface CompactorWorker {
  readonly id: string;
  readonly transcript: ChatMessage[];
  readonly done: Promise<void>;
  readonly status: string;
  /** Its last handoff, if any — what it SAID when it stopped, which is how a failure names its cause. */
  readonly lastHandoff?: { blocks: unknown[] };
  /** Set when its last model call was a content refusal (`AgentWorker.refusal`): the failure is THAT. */
  readonly refusal?: ContentRefusal;
  send(text: string): void;
  stop(): Promise<void>;
}

export interface CompactorSpawn {
  name: string;
  /**
   * The parent's WHOLE history, verbatim: the messages being replaced AND the tail that is staying.
   *
   * It was the slice alone — just the messages being replaced — and that is the cache bug this now
   * fixes. See the call site in `runCompaction` for why the full history is what hits the cache and
   * the slice could not.
   */
  resume: ChatMessage[];
  task: string;
  ttlSec: number;
  onHandoff: () => void;
}

export type SpawnCompactor = (req: CompactorSpawn) => Promise<CompactorWorker>;

/**
 * How many over-cap replies are answered with the numbers before the compaction is given up.
 *
 * **A clock is not enough of a bound, measured.** With `ttlSec` as the only limit, a compactor that
 * keeps returning the same over-cap text retries as fast as the provider answers — and against a
 * scripted provider that is a hot loop: one test drove it to 4 GB of heap and killed the runtime in
 * under four seconds, each iteration appending another copy of the rejected summary to a transcript
 * nobody would ever read. Wall-clock is the bound that matters to the WAITING AGENT; this is the bound
 * on the WORK, and they are different questions.
 *
 * 3 because the information is delivered on the first retry: an agent told "8,412 against a 6,000 cap"
 * that misses three times in a row is not going to be persuaded by a fourth telling, and the loud
 * failure below is more use than a fourth attempt. This is the same finding `#hardTried` records —
 * unbounded retry was measured to thrash — arrived at from the other end.
 */
export const MAX_INFORMED_RETRIES = 3;

/**
 * Drive one compaction: spawn the fork, wait, validate, retry INFORMED, and return the summary.
 *
 * Throws when the clock runs out or the child ends without an accepted summary, naming what it did
 * instead. That is the loud failure the design asks for: the caller has already written the archive,
 * so the cost is the prose and nothing else.
 */
export async function runCompaction(p: {
  spawn: SpawnCompactor;
  name: string;
  /**
   * The parent's history in full, its system message excluded — the slice being replaced followed by
   * the tail that is staying. `cut` says where one ends and the other begins.
   */
  history: ChatMessage[];
  /** How many leading messages of `history` are being replaced. */
  cut: number;
  cap: number;
  archive: string;
  ttlSec: number;
  onWorker?: (w: CompactorWorker) => void;
  log?: (line: string) => void;
}): Promise<string> {
  // TWO bounds, because they bound different things: `ttlSec` is how long the agent may be made to
  // wait, `MAX_INFORMED_RETRIES` is how many times the same information is worth sending.
  const sink = handoffSink();
  const instruction = await compactionInstruction(askFor(p));
  // THE FULL HISTORY, not the slice — and the whole reason is the provider cache's five-minute TTL.
  //
  // Resuming the slice asked the provider for a prefix boundary the parent had last written when the
  // parent was that short. The cut is at 60% of the transcript, so by the time compaction fires the
  // parent has grown ~40% beyond it: measured across all 13 archives on one machine, the boundary the
  // fork asked for was between 54 and 347 MINUTES old, against a five-minute TTL. Every compaction
  // therefore missed by construction, reading only the system+tools point that every call rewrites
  // (~6.6k of ~200k, a ~3% hit rate against 98.6% for an ordinary turn).
  //
  // The full history is the prefix the parent wrote SECONDS ago, because compaction fires at the end of
  // a turn. And the cache POINTS line up, which is the other half of the arithmetic.
  //
  // `cachePositions(count, stride = 8)` puts three rolling points at multiples of 8 derived from the
  // count: `floor((count - 1 - 8k) / 8) * 8` for k = 0, 1, 2. The fork is a FEW messages ahead of the
  // payload whose entry it wants — not one. The parent's last request is followed by the parent's own
  // reply, and on the tool-result hook by the results as well, before `#maybeCompact` even runs; then the
  // instruction is appended. So the fork sends the parent request plus 2 or 3 (measured: 2 at a turn
  // boundary, one more when a tool loop triggered it), and they are all APPENDED — which is what makes
  // this safe twice over. Every point the parent wrote is at an index below its own message count, so it
  // sits inside the byte-identical region; and a 2-3 message step crosses at most one stride boundary, so
  // at worst the top of the three points moves on and the other two are still exactly the points the
  // parent just wrote. There is therefore ALWAYS a shared point within two strides of the tail, seconds
  // old — where resuming the slice put every point hours out of date.
  //
  // What does NOT change is what the parent does with the result: the archive holds only the slice, and
  // the swap replaces only `transcript[1..cut]`. The tail is sent so the fork can SEE what survives —
  // `compactor.md` tells it not to summarise that part — not because the tail is going anywhere.
  const w = await p.spawn({
    name: p.name,
    resume: p.history,
    task: instruction,
    ttlSec: p.ttlSec,
    onHandoff: sink.onHandoff,
  });
  p.onWorker?.(w);
  // The system prompt, then the seeded history, then the instruction: everything from here on is the
  // compactor speaking. Counted off `history`, which is the whole thing the fork was resumed with — off
  // `cut` it would point into the parent's own tail turns, and the first of those would be handed back
  // as the "summary": plausible prose, entirely wrong, no error anywhere.
  let from = p.history.length + 1;
  let rejected = 0;
  const t0 = Date.now();
  try {
    while (true) {
      const spoke = await sink.next(w.done);
      const said = report(w.transcript, from);
      if (!spoke) {
        // A REFUSAL is thrown as itself, so the caller can say the provider refused the content rather
        // than report a generic failure — it falls back exactly as any other failure does (`#compact`).
        if (w.refusal) throw w.refusal;
        // The MEASURED time, not `ttlSec`: a fork that failed on its first call ends in milliseconds, and
        // "after 180s" would send a reader looking for a timeout that never happened. And what it last
        // said, which for a failed fork is the provider's error — "it never replied" alone hid that.
        const last = contentText(w.lastHandoff?.blocks ?? []).trim();
        throw new Error(
          "the compactor " + w.id + " is " + w.status + " after " +
            ((Date.now() - t0) / 1000).toFixed(1) + "s of its " + p.ttlSec +
            "s clock without an accepted summary" +
            (last ? " — it said: " + last.slice(0, 300) : "") +
            (said
              ? " (its last reply was " + said.text.length + " chars, over the " + p.cap + " cap)"
              : rejected
              ? " (" + rejected + " reply(s), all over the " + p.cap + " cap)"
              : " (it never replied)"),
        );
      }
      if (!said) continue; // it spoke, but not with prose — a tool turn, so keep waiting
      if (said.text.length < p.cap) return said.text;
      rejected++;
      from = said.at + 1;
      if (rejected > MAX_INFORMED_RETRIES) {
        throw new Error(
          "the compactor " + w.id + " sent " + rejected + " replies over the " + p.cap +
            " char cap, the last of them " + said.text.length + " chars",
        );
      }
      p.log?.(
        "[loom] compaction: reply " + rejected + " is " + said.text.length + " chars, over the " +
          p.cap + " cap — asking again with the numbers",
      );
      w.send(tooLongNotice(said.text.length, p.cap));
    }
  } finally {
    // ACCEPTED -> the parent stops the child. Also the path for every failure, so a compactor never
    // outlives the compaction it was spawned for.
    await w.stop();
  }
}
