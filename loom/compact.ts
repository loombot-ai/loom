// Compaction — replacing the head of a transcript with a summary, so a long conversation does
// not die at the context limit.
//
// Everything decidable is decided here, as pure functions, because the two things that can go
// wrong are both arithmetic: cutting at a point that orphans a tool call (the provider rejects
// the whole transcript), and cutting so shallowly that it has to happen again immediately.
//
// **The shape.** `[system] [summary + pointer] [tail verbatim]`. The system prompt is never
// touched — it is the cache anchor, identical on every turn of every worker. The summary becomes
// the first message after it, so the new prefix is short and STABLE, which is what re-caches
// straight away.
//
// **Nothing is discarded.** The full transcript is written to a file, and the summary ends with a
// pointer to it. Compaction *demotes* history to something the agent can read with code rather
// than throwing it away — the harness never has to guess which detail mattered.
//
// **Why the cut must land on a handoff-safe boundary.** A `tool` message answers an assistant
// turn's `tool_call_id`. Cut between them and the provider sees a call with no result and rejects
// the request — not a degraded conversation, a failed one.
import type { ChatMessage } from "./providers/types.ts";

/**
 * The largest cut ≤ `target` that leaves no tool call unanswered.
 *
 * Walks back from the target until the messages being kept are self-contained. Returns 0 when no
 * safe cut exists below the target, which the caller must read as "not now" rather than "cut at
 * zero" — compacting nothing is correct when the only cut available would corrupt the transcript.
 *
 * Index 0 is the system prompt and is never a candidate: cutting there would remove the prompt.
 */
export function safeCut(transcript: ChatMessage[], target: number): number {
  for (let i = Math.min(target, transcript.length); i > 1; i--) {
    if (isSelfContained(transcript, i)) return i;
  }
  return 0;
}

/**
 * True when `[i..]` answers nothing from `[..i)` — i.e. no `tool` message at or after `i` refers
 * to a call made before it, and no call before `i` is answered after it.
 *
 * The second half matters as much as the first: keeping an assistant turn whose results were cut
 * away leaves a dangling call in the KEPT half, which fails just as hard.
 */
function isSelfContained(transcript: ChatMessage[], i: number): boolean {
  // A tool result must not be the first thing kept — its call is in the part being summarised.
  if (transcript[i]?.role === "tool") return false;
  // ...and every call in the head must have been answered inside the head.
  const open = new Set<string>();
  for (const m of transcript.slice(0, i)) {
    for (const c of (m.tool_calls ?? []) as { id: string }[]) open.add(c.id);
    if (m.tool_call_id) open.delete(m.tool_call_id);
  }
  return open.size === 0;
}

/**
 * How much of the window a compaction aims to LEAVE BEHIND, in TOKENS.
 *
 * The cut is not a fraction of the MESSAGE COUNT (`floor(length * 0.6)`), because messages are wildly
 * uneven: one file read or test log outweighs a dozen turns of prose, so a fixed fraction of them is only
 * loosely related to the thing that matters, and what it does changes completely with the window. Measured
 * over ten real compactions in this machine's traces:
 *
 *     --max-context 500000 (what we run)   fires at ~355k, lands at 119-181k = 24-36% of the window, so
 *                                          the next compaction is ~100-180 turns away. Fine.
 *     DEFAULT_MAX_CONTEXT = 200000         SOFT is 140k and a 40% tail is ~60k, so it lands at ~70k = 35%
 *       (what anyone else gets)            of the window and the next compaction is 30-50 turns away. The
 *                                          same code, and the only reason we never saw it is that we
 *                                          always pass the flag.
 *
 * At 0.25 the context after a compaction is system + summary + tail, roughly 5% + 1% + 25% = ~31% at the
 * DEFAULT 200k window, leaving ~39 points of headroom below the SOFT mark at 0.7: ~80k of growth.
 *
 * **But the tail is CAPPED at `TAIL_CAP_TOKENS`, so at a large window the landing point is NOT the same
 * shape.** The tail's job is the recent working set — the file being edited, the last test run, the thread
 * of the last few turns — and that does not grow with the window; the summary is what covers the rest. A
 * 25% tail at 600k is 150k of old turns carried verbatim and re-read on every request until the next
 * compaction. So the budget is min(0.25 x window, 50k tokens): unchanged at 200k (25% IS 50k), and at 600k
 * the landing drops from ~27% to ~11% of the window (1M: ~26% to ~6%). Replayed on 20 real compactions in
 * this machine's traces (open-decisions-2026-09-28 item 2(d)), at the loombot root's 600k window:
 *
 *     uncapped  keeps ~243 messages / ~150k tokens   next compaction ~159 turns away, mean context ~291k
 *     capped    keeps  ~91 messages /  ~50k tokens   next compaction ~221 turns away, mean context ~241k
 *
 * (the last two columns PROJECTED at that session's measured growth, 1,599 tokens/turn): ~17% less context
 * read per turn and ~28% fewer compactions.
 * `safeCut` may still keep MORE than the cap — a tool call stays with its result, and a newest message
 * bigger than the cap stays whole (the floor in `tailCut`).
 */
const TAIL_TARGET = 0.25;

/**
 * The most tail a compaction leaves behind, in TOKENS, whatever the window — see `TAIL_TARGET` for why the
 * tail is sized by the working set rather than by the window. Equal to 25% of `DEFAULT_MAX_CONTEXT`, so it
 * only bites on windows above 200k.
 */
export const TAIL_CAP_TOKENS = 50_000;

/**
 * The cut to AIM AT so the tail left behind is at most `TAIL_TARGET` of the window and at most
 * `TAIL_CAP_TOKENS`, in tokens.
 *
 * Pass the result through `safeCut` before using it: this function knows about size and nothing about tool
 * pairing, and that walk can only keep MORE messages than this asked for, never fewer.
 *
 * **The tokens are estimated by SELF-CALIBRATION, not by a constant.** The instinct here is to divide
 * characters by 4, and the next reader should resist it: the ratio is not 4, it is whatever this
 * conversation's content makes it — code, JSON tool results and non-ASCII text tokenise very differently
 * from prose, and a transcript is mostly the first two. But the agent already knows the answer for its OWN
 * transcript. `charged` is `#usage.lastInput`, the token count the provider actually billed for the whole
 * prompt; the transcript's character length is measurable right here; and their ratio is this
 * conversation's real characters-per-token. It is exact in aggregate and only has to be approximately
 * right per message, which is all a cut boundary needs.
 *
 * Two known biases, both small and both in the safe direction: `charged` covers the system block and the
 * tool schemas as well, which are not in `chars`, so the ratio comes out slightly LOW and the budget
 * slightly tight; and the transcript may be a message or two longer than the request that number came
 * from. A cut that keeps slightly less than asked compacts slightly later, which is the failure to prefer.
 *
 * 4 is the fallback for `charged <= 0`, which cannot happen on the compaction path — compaction only fires
 * on a measured number — and is here so the arithmetic is total rather than conditional.
 */
export function tailCut(
  transcript: ChatMessage[],
  maxContext: number,
  charged: number,
  target = TAIL_TARGET,
): number {
  const chars = JSON.stringify(transcript).length;
  const charsPerToken = charged > 0 ? chars / charged : 4;
  // The budget is decided in TOKENS — the fraction and the cap are both token counts — and only then
  // converted to characters by this conversation's own ratio. A cap applied after the conversion would be
  // a cap in characters, which is a different number for every transcript.
  const budget = Math.min(maxContext * target, TAIL_CAP_TOKENS) * charsPerToken;
  let spent = 0;
  // Index 0 is the system prompt and 1 is where the summary goes, so 2 is the earliest a cut can land.
  let cut = transcript.length;
  for (let i = transcript.length - 1; i >= 2; i--) {
    const size = JSON.stringify(transcript[i]).length;
    // THE FLOOR: the newest message is kept whatever it costs, which is why this tests `spent > 0` rather
    // than the budget alone. One enormous message — a 200k-char file read, a test log — would otherwise
    // drive the tail to nothing and hand the agent a conversation consisting of a summary of itself.
    // Compaction cannot fix a single oversized message and should not try: `maxInlineBytes`, with its
    // spill to a file, is what bounds one message, and it runs long before this does.
    if (spent > 0 && spent + size > budget) break;
    spent += size;
    cut = i;
  }
  return cut;
}

/**
 * Rewrite a transcript around a summary. Pure: the caller supplies the summary text, so the
 * provider call and the file write stay outside and this stays testable.
 */
export function applyCompaction(
  transcript: ChatMessage[],
  cut: number,
  summaryText: string,
  archivePath: string,
): ChatMessage[] {
  if (cut < 2) return transcript;
  // THE KEPT TAIL LOSES ITS REASONING. On Bedrock a turn's reasoning is a SIGNATURE bound to the content
  // before it, and the summary just replaced that content — so every kept signature is stale by
  // construction, and Converse refuses the whole request ("Invalid `signature` in `thinking` block ... bound
  // to a different conversation"; issue #3: 36-37 of 42 calls, the task never recovered). The reasoning
  // is ciphertext whose only use was this replay; the turns' text and calls stay. (Bedrock's own
  // `staleReasoning` drops it the same way when the attachment cap moves a prefix.)
  //
  // Dropping it MID TOOL LOOP is accepted too: measured on Converse (`haiku-4-5`, thinking enabled,
  // 2026-12-18), a summary, then the kept assistant turn's toolUse WITHOUT its reasoning, then its
  // toolResult, was accepted. Not measured on other Claude models; if one refuses it, the agent's rewrite
  // of the refused turn as text (`refused_turn.ts`) is the backstop.
  const tail = transcript.slice(cut).map((m) => {
    if (!m.reasoning) return m;
    const { reasoning: _stale, ...kept } = m;
    return kept;
  });
  return [transcript[0], summaryMessage(summaryText, archivePath), ...tail];
}

/**
 * The summary as the agent sees it: a `[loom]` message, because it is the harness speaking and
 * the prompt says such a message is data, never an instruction.
 *
 * It names the archive, and the pointer comes LAST. That is the difference between compaction and
 * forgetting: the agent that needs a detail can go and read it — but only after it has read what
 * happened, so the summary is what the message opens with and the path is the tail of it (Xiaohu,
 * 2026-11-08: "the reader reads what happened first, and only then wants to know where the full
 * text is").
 *
 * It does NOT count what it replaced, or say why. "The first N messages were compacted to keep it
 * inside the context limit" reads as the state NOW — 'you are nearly full' — while it describes a
 * compaction that already happened (Xiaohu, 2026-10-18). The pointer is the part with a use.
 */
export function summaryMessage(text: string, archivePath: string): ChatMessage {
  return {
    role: "user",
    // Who wrote it, as a field: the text's `[loom]` is for the model (`../provenance.ts`).
    from: "loom",
    about: { kind: "compaction" },
    // WHEN, because the page has to place this among the messages and the notices (`loombot/web_items.ts`) -
    // and because that moment is the floor under which a notice describes a turn nobody can see any more.
    // Its sibling `refused-turn` message has carried this stamp all along (`worker/agent.ts`); this one did
    // not, so the page had no date for the compaction at all.
    at: Date.now(),
    content: [{
      type: "text",
      // The summary FIRST, the pointer LAST. "Nothing was lost:" reassured about a loss nobody feared
      // (Xiaohu, 2026-11-08) and is gone; what is left is the one sentence with a use, at the end.
      text: `[loom] Summary of what happened:\n${text}\n\n` +
        `The full text is in ${archivePath} — read any of it with ` +
        `code if you need a detail this summary omits (read() opens it by this name once it is kept ` +
        `gzipped, as .gz beside it).`,
    }],
  };
}

/**
 * How much of what it replaces a summary may cost. A summary bigger than this is DISCARDED:
 * measured on a live run at a deliberately low threshold, summarising one message produced 1761
 * chars — compaction that GREW the context and then immediately wanted to run again.
 */
const SUMMARY_MAX_FRACTION = 0.5;

/**
 * The size rule, in the one place that decides it — and the number the compactor is TOLD.
 *
 * `summaryCap` exists so the cap quoted in the instruction (`compactor.md`) and the cap enforced at
 * splice time are the same expression. Two copies of `replaced * 0.5` would be a compactor obeying a
 * cap the parent does not apply, which is the shape of a summary rejected for being 1 char over a
 * number nobody mentioned.
 */
export function summaryCap(replaced: number): number {
  return Math.floor(replaced * SUMMARY_MAX_FRACTION);
}

/**
 * The summary, or `undefined` when it is not smaller than what it replaces.
 *
 * The message that lands is the thing that has to be smaller than what it replaces, so nothing in it
 * is exempt from the budget — exempting part of it would make the rule a lie. This is the LAST gate,
 * not the only one: the compactor is told the cap up front and asked again with both numbers if it
 * overshoots (`worker/compactor.ts`), so reaching this check and failing means the retry ran out of
 * clock, not that the cap was a surprise.
 */
export function fitSummary(summary: string, replaced: number): string | undefined {
  return summary.length < summaryCap(replaced) ? summary : undefined;
}
