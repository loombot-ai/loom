// The transient-failure POLICY both providers hand to their SDK.
//
// Not a general resilience layer: it exists because a provider hiccup should not end a run that has
// been going for hours. A 503 ("Bedrock is unable to process your request") killed a live rollout
// mid-task, and the harness treats a provider error as fatal by design.
//
// This file used to contain the MECHANISM too — `fetchWithRetry`, a loop around `fetch` that
// classified statuses, backed off, and rebuilt drained response bodies. Both SDKs retry, and theirs
// know more than ours did: the AWS one classifies throttling separately from server errors and shares
// a retry quota across calls, so a rate-limited fleet does not each independently hammer the endpoint.
// (That quota is per CLIENT, and a throttle that outlasts the ladder replaces the Bedrock client —
// `withTurnDeadline`'s `onDeadline` — so the most it can cost is one fast round; see `TURN_RETRIES`.)
// What is left is the three numbers loom has an opinion about, and the reasons it has one — none of
// which an SDK default can know, because they come from incidents in THIS harness.
//
// Retried by both SDKs: 408 / 429 / 5xx and network errors. NOT retried: other 4xx (a bad request or
// bad credentials fails identically next time, and hiding that behind ten attempts makes it harder to
// diagnose, not easier) and an abort, which is a DECISION — verified for the AWS client, which
// surfaces `AbortError` rather than retrying, so pressing Esc still stops a turn.

import type { AssistantTurn } from "./types.ts";

/** ONE LADDER: the requests an SDK (or `anthropic.ts`'s own loop) sends for one call before it gives up,
 * sized so the whole ladder is about A MINUTE and fits inside `FIRST_EVENT_MS` with room for the slowest
 * prefill measured (42.3 s). The waits are exponential from 0.5 s, jittered up to 2x, capped at 8 s:
 *   - Bedrock (the SDK hands the delay hook steps 1-9): 1-2, 2-4, 4-8, then 8 s six times = 55-62 s;
 *   - Anthropic (loom's loop, steps 0-8): 0.5-1, 1-2, 2-4, 4-8, then 8 s five times = 47.5-55 s;
 *   - OpenAI (the SDK's own schedule, `maxRetries` 10): 0.5 s doubling to 8 s, jittered down to 75%,
 *     = 41.6-55.5 s.
 * A server's `retry-after` is obeyed up to a minute (`RETRY_AFTER_MAX_MS`), so it can lengthen a ladder.
 * A throttle that outlasts one ladder is not the end of the turn: `withTurnDeadline` runs the whole ladder
 * again (on a fresh client, for Bedrock), `TURN_RETRIES` times — about five minutes of patience in all; a
 * 503, `UNAVAILABLE_RETRIES` times. */
export const ATTEMPTS = 10;
export const MAX_DELAY_MS = 8_000;
const BASE_MS = 500;

/**
 * The longest server-directed wait loom will sit out: a `retry-after` (or `retry-after-ms`) is obeyed up
 * to a minute, the official clients' number, and a longer one waits the minute (`backoffMs`, for
 * `anthropic.ts` and `chatgpt.ts`; the OpenAI SDK sleeps whatever it is sent, openai 6.49.0
 * `retryRequest`). The server knows when its window reopens. A ladder is about a minute unless the server
 * asks for longer; then what ends the round is either the first-event bound (`FIRST_EVENT_MS`) — for
 * the OpenAI SDK, whose ladder runs inside one bounded request — or, for `anthropic.ts` and
 * `chatgpt.ts`, which re-arm the bound for each request (`onRestart`), the end of their own ladder (nine
 * waits of at most a minute). Either way the outer loop (`withTurnDeadline`: five rounds, a 503 two) takes
 * over, so nothing waits without end.
 */
export const RETRY_AFTER_MAX_MS = 60_000;

/**
 * The wait a response ASKS for, in ms, or undefined when it names none: `retry-after-ms` (Anthropic sends
 * it), else `retry-after` as seconds or as an HTTP date. Only a raw-`fetch` provider reads it — an SDK's
 * own retry loop already does.
 */
export function retryAfterMs(headers: Headers): number | undefined {
  const ms = Number(headers.get("retry-after-ms") ?? NaN);
  if (Number.isFinite(ms) && ms >= 0) return ms;
  const raw = headers.get("retry-after");
  if (raw === null || !raw.trim()) return undefined;
  const s = Number(raw);
  if (Number.isFinite(s)) return s >= 0 ? s * 1000 : undefined;
  const at = Date.parse(raw);
  return Number.isNaN(at) ? undefined : Math.max(0, at - Date.now());
}

/**
 * THE TWO STALL BOUNDS, now that both providers STREAM. A stall is SILENCE: no event for a bound, reset
 * by every event — so a slow answer that keeps talking is never cut off, however long it takes, and a
 * connection that dies mid-answer is noticed in `SILENCE_MS` rather than at the end of a total-time budget.
 *
 * What these replace, and why each was wrong in its own way. Both providers used to make ONE non-streamed
 * call, and the only thing that could be timed was the WHOLE call: `STALL_MS` (90 s, Bedrock, the SDK's
 * `requestTimeout`), `OPENAI_STALL_MS` (600 s, a judgement nobody measured), and `TURN_STALL_MS` =
 * `turnStallFor(stallMs)` = twice that, around the lot. A total-time bound has to be at least as long as the
 * longest HEALTHY answer, so it is always also how long a DEAD connection takes to notice — up to 20 minutes a
 * turn on the OpenAI path — and it still kills the healthy answer that happens to be longer than the guess.
 *
 * **Measured, 2026-09-25, us-west-2, `us.anthropic.claude-opus-5` via `ConverseStream`**, wall clock from
 * `send()` to each stream event (the response headers arrive WITH the first event, never before it):
 *
 *     request                                  context      out tok   first event   worst gap
 *     "say hello in five words"                   404 tok        16      1.4 s        0.1 s
 *     hard proof + tool call                      486           2247     19.3 s        6.5 s
 *     harder proof + 4 KB tool call               488           5245     38.0 s       22.1 s
 *     300-line literal tool call                  478           4687      6.1 s       31.6 s
 *     summarise 224k tokens + tool call       224,075            368      8.6 s        0.5 s
 *       -- the same, with the two request fields `bedrock.ts` now sends (`streamingFields`) --
 *     300-line literal tool call (beta only)     476           5125     10.7 s        1.6 s
 *     "is 1000003 prime"                          418            214      3.1 s        0.1 s
 *     harder proof + 4 KB tool call               491           5097      4.0 s        5.8 s
 *     5x5 lamp puzzle + tool call                 479           1857      6.1 s        1.3 s
 *     summarise 224k tokens + tool call       224,073            466     10.6 s        0.6 s
 *     same, 334k tokens                       334,264           1003     19.9 s        1.1 s
 *     same, 893k tokens (cold, no cache)      893,386           1057     42.3 s        1.3 s
 *
 * **The first five rows are why streaming alone is not enough on Bedrock.** Opus 5 thinks by default and its
 * thinking is ENCRYPTED (`~/.loom/library/bedrock-reasoning-is-encrypted`): the reasoning block arrives WHOLE,
 * with the very first event, after the thinking is done — so time-to-first-event IS thinking time, 38 s for
 * 5k tokens and on course for ~6 min at the 32k `maxTokens`. And a tool call's input is BUFFERED by the
 * service and flushed at the end: the 31.6 s "gap" is the model writing a 300-line argument with nothing on
 * the wire. Under that request shape the silences are bounded only by output length, which is the old
 * total-time problem again. Two request fields fix it (`bedrock.ts`, `streamingFields`, both measured above):
 * `anthropic_beta: fine-grained-tool-streaming` streams the tool input as it is written (31.6 s -> 1.6 s),
 * and `thinking.display: "summarized"` streams a summary of the thinking (38.0 s first event -> 4.0 s). What
 * is left is PREFILL, which scales with context: 8.6-10.6 s at 224k tokens, 19.9 s at 334k, 42.3 s at 893k.
 * `loom-hq/docs/streaming.md` measured ttft 10-12 s on long answers earlier, consistent with this.
 */

/**
 * Time from the START of a call to its FIRST stream event. **120 s**: 2.8x the slowest first event
 * measured (42.3 s, an 893k-token context sent cold), where the largest context in this machine's turn logs
 * is 616k tokens. It is deliberately not tighter, for two reasons that are both measurements: prefill grows
 * with context (a 1M-token context extrapolates to ~48 s), and this clock also contains the SDK's own
 * pre-response retries — a 429 or a 5xx before the stream starts is still retried inside the SDK, whose
 * ladder is at most ~62 s (`ATTEMPTS`) — so 42 s of prefill plus the ladder (~104 s) still fits.
 * (`anthropic.ts` re-arms this bound per request, `onRestart`, so its ladder is not inside it at all.)
 *
 * An OpenAI-compatible server (vLLM) was NOT measured — none is reachable from this machine — and gets
 * the same bound: its first event is also prefill (+ queueing), and it streams reasoning and, with a tool
 * parser that streams, tool arguments token by token. If a local server's prefill of a long context ever
 * exceeds this, the retry notice says "did not respond within 2m" and this is the number to raise.
 */
export const FIRST_EVENT_MS = 120_000;

/**
 * The first-event bound in force: `LOOM_FIRST_EVENT_MS` when it names a positive finite number of ms, else
 * `FIRST_EVENT_MS`. Read at CALL time rather than at module load, so a test can set it around the one call
 * it is measuring instead of at import — the same shape, and for the same reason, as `quiesceGraceMs()`
 * (`worker/worker.ts`) and `quitGraceMs()` (`session.ts`).
 *
 * WHY IT EXISTS. A proxy that BUFFERS the whole reply (`BaseHTTPRequestHandler` in front of the model, or a
 * vLLM path that does not flush) accepts every path and sends nothing until the generation is finished, so
 * the first event IS the whole turn: `FIRST_EVENT_MS` fires on a healthy long turn, loom retries it
 * (`TURN_RETRIES`) and pays the same wait each time. The 8-minute non-stream bound does not apply — it is
 * chosen by `provider.streams === false`, which a proxy that ACCEPTS the stream never sets. So the number
 * has to be raisable, and this is the door. No flag, no entry field, no config key: the smallest version.
 *
 * A junk or non-positive value falls back to the default AND SAYS SO, once, on stderr. The fallbacks
 * elsewhere in loom are silent, and here that would be the wrong way round: someone who mistypes this
 * (`120s`, `2m`, `0`) would keep the 120 s bound while believing they had raised it — the exact failure,
 * one layer up. One line naming the variable and the value ignored is what makes it fixable.
 */
export function firstEventMs(): number {
  return envBoundMs(FIRST_EVENT_MS, "first-event bound");
}

/**
 * `LOOM_FIRST_EVENT_MS` read for a caller whose own default is `fallback`: the number when it is a
 * positive finite one, else `fallback` — and the warning names `fallback`, the bound actually in force,
 * because the non-streamed path's is 480 s and not 120 s. Said ONCE for each value and bound: the agent
 * reads this every turn, and the same line every turn is noise.
 */
let warnedFor = "";
function envBoundMs(fallback: number, what: string): number {
  const raw = Deno.env.get("LOOM_FIRST_EVENT_MS");
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (Number.isFinite(n) && n > 0) return n;
  const key = `${raw}\0${what}`;
  if (warnedFor !== key) {
    warnedFor = key;
    console.error(
      `\x1b[2m[loom] LOOM_FIRST_EVENT_MS=${JSON.stringify(raw)} is not a positive number of ms; ` +
        `ignored, using the ${fmtMs(fallback)} ${what}\x1b[22m`,
    );
  }
  return fallback;
}

/**
 * Silence allowed BETWEEN stream events, once the first has arrived. **30 s**: 5x the longest gap measured
 * with the request shape loom sends (5.8 s, inside a summarised 5k-token think), and 19x the longest gap
 * inside a streamed tool argument (1.6 s). It is the dead-connection detector now — close a laptop lid
 * mid-answer and the socket is lost with no RST and no FIN, so this is how long loom takes to notice —
 * and it replaces the SDK's `requestTimeout`, which is no longer set.
 *
 * **What it does NOT cover: a model whose thinking or tool input is silent.** The 22.1 s and 31.6 s rows
 * above are the request shape WITHOUT `streamingFields`; a model that thinks by default but is not given
 * `thinking.display` would be cut off here mid-think. `bedrock.ts` sends the display only to the model
 * family that thinks unasked (Opus 5); a model that must be ASKED to think (Haiku 4.5, Sonnet 4.5) is not
 * asked, so it has nothing silent to do.
 */
export const SILENCE_MS = 30_000;

/**
 * The WHOLE-CALL bound for a provider that cannot stream, and therefore reports no events.
 *
 * `withTurnDeadline` already degrades correctly for such a call — `ms` times the whole call when
 * `onEvent` never fires — so this is not a second mechanism, only the right NUMBER for that shape.
 * `FIRST_EVENT_MS` (120 s) is the wrong one: it budgets prefill plus the SDK's pre-response ladder,
 * where a non-streamed call must additionally contain the entire GENERATION. Measured streamed totals
 * (`loom-hq/docs/streaming.md`, 2026-09-25) are 16.2 s for a 249-event Opus 5 answer and 6.5 s for Haiku 4.5,
 * but the tail is what varies: the same table's 893k-token context spent 42.3 s before its first event,
 * and generation is added to that, not overlapped with it.
 *
 * **8 minutes**, which is `FIRST_EVENT_MS` plus a generation budget of the same order as the worst
 * think measured (~6 min at a 32k thinking budget). Deliberately loose, and the looseness is the
 * POINT being paid for: with no events there is nothing to distinguish a wedge from a long answer, so
 * the only safe bound is one that cannot kill a healthy turn. That is strictly worse hang detection
 * than `SILENCE_MS` gives, which is why streaming stays the default and `bedrock.ts` says so on stderr
 * when it falls back.
 *
 * `PREWIRE_MS` is unaffected and still catches the failure this cannot: a call that never reaches the
 * wire is bounded in 10 s either way, because that probe counts bytes sent, not events received.
 */
export const NONSTREAM_TURN_MS = 480_000;

/**
 * The non-streamed whole-call bound IN FORCE: `NONSTREAM_TURN_MS`, or `LOOM_FIRST_EVENT_MS` when that is set
 * and LARGER. On this path the whole reply IS the first event, so the variable that already says "the reply
 * may take this long to start arriving" (`firstEventMs`, the buffering-proxy door) is the one to honour —
 * a second variable for the same fact would be two numbers a person must keep in step. Only ever RAISED:
 * the default 120 s first-event bound, or a small test value, must not shrink a bound that has to contain
 * the whole generation. Read at call time, like `firstEventMs`; a junk value warns naming THIS bound.
 */
export function nonStreamTurnMs(): number {
  return Math.max(NONSTREAM_TURN_MS, envBoundMs(NONSTREAM_TURN_MS, "non-streamed bound"));
}

/**
 * The per-request bound the agent loop arms (`agent.ts`, `withTurnDeadline`'s `ms`): the whole-call
 * `nonStreamTurnMs()` for a provider that reports no events (`Provider.streams === false`), else the
 * first-event `firstEventMs()`. `undefined` is "streams", like the interface's own default.
 */
export function turnBoundMs(streams: boolean | undefined): number {
  return streams === false ? nonStreamTurnMs() : firstEventMs();
}

/**
 * How long a provider call may take to REACH THE WIRE, and the answer to "can we detect the stall
 * earlier than 90s" (Xiaohu, 2026-09-22: "is there a way to detect stall earlier so that we can retry
 * in time, instead of waiting for 90s?").
 *
 * The then `STALL_MS` could not answer it. It reached the SDK as `requestTimeout`, which bounds an attempt
 * that STARTED; the wedge this bound exists for starts nothing at all — 34 minutes with `#inFlight` set, no
 * outbound socket and not one CPU tick in five seconds. Everything before the first byte is outside
 * its reach: credential resolution, region resolution, signing.
 *
 * So the Bedrock client is INSTRUMENTED (`bedrock.ts`): a middleware sitting innermost in the
 * `deserialize` step — the last thing the stack does before the HTTP handler is invoked — reports the
 * moment a request actually reaches the wire. This clock runs from the start of the call to that
 * moment and bounds nothing else. Reaching the wire DISARMS it (the timer is cleared), so a slow
 * model is never cut off by this bound; only a call that never sent a byte is.
 *
 * **TEN SECONDS, and this is the measurement it comes from.** Instrumented on this machine
 * (2026-09-22, us-west-2, a `ConverseCommand` against claude-haiku-4-5), wall-clock from `send()` to
 * the probe firing:
 *
 *     credential source                                 COLD (1st call)   WARM (same client)
 *     static keys in ~/.aws/credentials                   7.8 - 8.2 ms      0.4 - 1.6 ms
 *     session keys in ~/.aws/credentials                        7.9 ms      0.8 - 1.0 ms
 *     credential_process (`ada`), token already cached   1001 - 1078 ms      0.9 - 1.5 ms
 *
 *     region resolution from ~/.aws/config (39 profiles)      1.1 - 1.2 ms
 *     client construction                                          1.3 ms
 *
 * The worst HEALTHY cold path measured is ~1.1s and is dominated by one thing: a `credential_process`
 * subprocess. 10s is nine times that and three orders of magnitude above the warm path that every
 * turn after the first takes, so this bound cannot fire on a healthy call — the property that matters.
 * It is deliberately not tighter: a `credential_process` that must refresh (`ada` doing an
 * mwinit/conduit round trip, `aws sso login` writing a token file) legitimately takes seconds, and
 * cutting that off would turn a slow login into a failed turn.
 *
 * **WHY THE STALL HAPPENS, which the case file lists as unknown.** `credential_process` is run by
 * `@aws-sdk/credential-provider-process` as `promisify(exec)(credentialProcess)` with **no timeout
 * option** — read from the installed 3.972.71, not assumed. A child that never exits therefore hangs
 * credential resolution forever, and that shape matches every recorded symptom: no outbound socket of
 * loom's own (the child owns any socket it opens), no CPU of loom's own (we are blocked on the child),
 * and the SDK's ten attempts unentered because no attempt ever began. This remains a HYPOTHESIS and
 * the bound does not depend on it — a deadline on "did we reach the wire" is agnostic about where the
 * time went — but it is the first mechanism consistent with all of the evidence, and it is why the
 * remedy is a FRESH CLIENT: a new client re-runs the chain and spawns a new child instead of waiting
 * on the wedged one for ever.
 *
 * Read in exactly one place — `withPreWireDeadline`, which takes no other bound — so there is no second
 * copy of the number to drift. A test proves the bound fires without spending it by running the shipped
 * number on a fake clock (`prewire_stall_test.ts`), not by passing a shorter one.
 *
 * **The OpenAI provider is deliberately out of scope.** It has no credential chain, no region
 * resolution and no signing: an API key is read from the environment and sent as a header, so it has
 * no pre-wire stage to stall in, and `FIRST_EVENT_MS` already covers the only wait it has.
 * If an OpenAI-compatible endpoint ever grows a token exchange, this is the bound to give it.
 */
export const PREWIRE_MS = 10_000;

/** `200` -> `"200ms"`, `600_000` -> `"600s"`. A sub-second deadline is reachable (a test's
 * `withTurnDeadline` bound, or `LOOM_FIRST_EVENT_MS=500`), and `Math.round(ms / 1000)` rendered 200ms as "0s" — a message that reads as a bug in loom rather than
 * a bound being hit. One function, because the deadline message and the retry notice must not be able
 * to spell the same duration differently. */
function fmtMs(ms: number): string {
  return ms >= 1000 ? `${Math.round(ms / 1000)}s` : `${ms}ms`;
}

/**
 * Thrown when OUR deadline fired — as opposed to anything the call itself threw.
 *
 * The distinction is the whole retry decision, and it cannot be made on the message: an abort, a 4xx
 * and a fired deadline all arrive as `Error`. The class is checked with `instanceof`, so a caller's
 * interrupt (a `DOMException`) can never be mistaken for a stall and retried — the property
 * `retry.ts` documents at the top of this file, that an abort is a DECISION.
 *
 * The message's wording is asserted by `hang_backstop_test.ts`. It carried a second obligation until
 * 2026-09-22 — `mcp.ts` keyed its SSE-fallback decision on `/did not respond within/` — and that is
 * gone with the fallback: `mcp.ts` now checks `instanceof TurnDeadlineError`, which is the
 * distinction this class exists to make and cannot be broken by rewording.
 */
/**
 * The deadline's words when the SERVICE ANSWERED — with a refusal, every time, until the bound ran out.
 *
 * Found on the apex loombot session, 2026-09-28: "the request was sent and no answer came back (a slow model
 * or a lost connection)" was reported twice, six minutes each, and both halves were false. Replayed from
 * its conversation.jsonl with loom's own request builder, every attempt was ANSWERED within 1-15 s — by
 * `ServiceUnavailableException` (HTTP 503, "Bedrock is unable to process your request") — and the SDK's
 * own retry ladder (`ATTEMPTS`, ten, backoff to 8 s) spent the whole first-event bound on nine of them
 * before this deadline fired. The refusals never reached the message, because the SDK retries them
 * silently and a deadline only knows that no EVENT came. A reader sent to look at the network or at the
 * model's speed was looking at neither: the connection worked, and the service said no.
 *
 * So a deadline that saw refusals names them, and says the one thing a refusal proves — the service was
 * reached. It does not guess why the service refused; the name is what to search for. Nor does it claim
 * the model was fast: measured live, the attempt in flight when the bound fired had been waiting ~95 s.
 */
function refusedClause(r: { count: number; last: string }): string {
  return "the service was reached and refused " +
    (r.count === 1 ? "the one attempt" : r.count + " attempts") + " in that time (last: " + r.last +
    "), a failure on the service's side rather than the network";
}

export class TurnDeadlineError extends Error {
  /**
   * `reachedWire` is whether the call REPORTED that its request went out (`GenerateOptions.onWire`).
   * The message used to say "nothing was sent or received" unconditionally, which was false for every
   * call that reached the wire and simply took too long — the slow-model case sent its reader looking
   * for a network problem. A call that reports nothing is not claimed to have sent nothing either:
   * silence from a caller that never instruments is not evidence.
   */
  constructor(
    label: string,
    readonly ms: number,
    message?: string,
    readonly reachedWire = false,
    /** The attempts the SERVICE refused inside this bound (`GenerateOptions.onRefused`), and the last
     * refusal named. See `refusedClause`. */
    readonly refused?: { count: number; last: string },
  ) {
    super(
      message ??
        (label + " did not respond within " + fmtMs(ms) + " — " +
          (refused?.count
            ? refusedClause(refused)
            : reachedWire
            ? "the request was sent and no answer came back (a slow model or a lost connection)"
            : "no answer came back") +
          ', so the turn was abandoned. Say "continue" to retry it.'),
    );
    this.name = "TurnDeadlineError";
  }
}

/**
 * Thrown when a call never REACHED THE WIRE within `PREWIRE_MS`.
 *
 * A SUBCLASS of `TurnDeadlineError`, and that is the entire plumbing of the retry: `withTurnDeadline`
 * retries exactly `instanceof TurnDeadlineError`, so a pre-wire stall is retried — with a fresh client
 * — by the same lines that retry a whole-call deadline, and an interrupt is still never retried. A
 * subclass rather than a widened catch, because widening that catch is precisely how the
 * abort-is-a-DECISION property gets lost, and `hang_backstop_test.ts` pins it.
 *
 * The message NAMES THE STAGE. "did not respond" sends whoever reads it to look at the network, and
 * this failure is not on the network: it is in credential resolution, region resolution or signing.
 * On this machine the first thing to check is whether a `credential_process` is hung (see `PREWIRE_MS`).
 *
 * `ms` is inherited, so the retry notice can report the bound that actually fired — 10s here, not the
 * 120s first-event bound, which would be a lie about how long loom waited.
 */
export class PreWireStallError extends TurnDeadlineError {
  constructor(label: string, ms: number) {
    super(
      label,
      ms,
      `${label} never reached the wire within ${
        fmtMs(ms)
      } — nothing was sent at all, so this is a PRE-WIRE stall: credential resolution, region ` +
        `resolution or signing, not a slow model. Say "continue" to retry it.`,
    );
    this.name = "PreWireStallError";
  }
}

/**
 * Thrown when a stream that HAD started goes quiet for `SILENCE_MS` — the dead connection mid-answer.
 *
 * A subclass of `TurnDeadlineError` for `PreWireStallError`'s reason: `withTurnDeadline` retries exactly
 * `instanceof TurnDeadlineError`, so a silent stream is aborted and retried — with the client dropped — by
 * the lines that already retry every other stall, and an interrupt is still never retried. `ms` is the
 * SILENCE bound, so the retry notice reports the wait that actually happened.
 *
 * The message says how much had arrived, because that separates the two causes worth telling apart: a
 * stream that died after hundreds of events is a lost connection, one that died after the first is more
 * likely the service.
 */
export class StreamSilenceError extends TurnDeadlineError {
  constructor(label: string, ms: number, readonly events: number) {
    super(
      label,
      ms,
      label + " went silent mid-answer: no stream event for " + fmtMs(ms) + " after " + events +
        (events === 1 ? " event" : " events") +
        ' (most likely a lost connection), so the turn was abandoned. Say "continue" to retry it.',
      true,
    );
    this.name = "StreamSilenceError";
  }
}

/**
 * ONE bounded attempt: race a provider call against a SILENCE watchdog, and reject with
 * `TurnDeadlineError` if the watchdog wins. `withTurnDeadline` wraps this to add the retry; nothing
 * else should call it.
 *
 * The watchdog is armed at `ms` BEFORE the call starts (the order `withPreWireDeadline` documents: an
 * event reported synchronously must find a timer to reset). Every `onEvent()` the call reports re-arms
 * it at `silenceMs`. So `ms` bounds the time to the FIRST event and `silenceMs` every gap after it, and
 * NOTHING bounds the total: a slow answer that keeps talking is never cut off. A call that reports no
 * events at all (an MCP handshake, a provider that does not stream) is bounded by `ms` as a whole,
 * which is exactly what it was before streaming.
 *
 * The timer is ALWAYS cleared, including when the call throws — a pending timer keeps the process
 * alive and would make a short task-mode run hang after its work was done. An event arriving AFTER
 * the attempt settled re-arms nothing, for the same reason.
 *
 * The signal is aborted before rejecting, so the underlying request is actually cancelled rather than
 * left running detached: without that, a wedged call keeps its socket and its retry budget while loom
 * has already moved on, and two calls end up in flight for one turn.
 */
async function oneBoundedAttempt<T>(
  call: (
    signal: AbortSignal,
    onWire: () => void,
    onEvent: () => void,
    onRestart: () => void,
    onRefused: (why: string) => void,
  ) => Promise<T>,
  ms: number,
  silenceMs: number,
  label: string,
  outer?: AbortSignal,
): Promise<T> {
  // A FRESH controller per attempt, which is the whole reason this is a function rather than a loop
  // body reusing one: attempt 1 ends by aborting its controller, and an already-aborted signal handed
  // to attempt 2 would make the retry fail instantly without a request ever leaving — a retry that
  // cannot succeed, which is worse than none because it doubles nothing but the log.
  const inner = new AbortController();
  // A caller's own interrupt (Ctrl-C) must still reach the request through our controller — and must END
  // the attempt at once, whatever the call is doing: the AWS SDK sleeps out a scheduled retry (up to 8 s)
  // with a plain timer that no signal reaches. So the race is REJECTED with the caller's own reason first,
  // then the request cancelled. It stays an abort: `withTurnDeadline` never retries one.
  const relay = () => {
    const r = outer?.reason;
    fail(r instanceof Error ? r : new DOMException("aborted", "AbortError"));
    inner.abort(r);
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let settled = false;
  // Set by the call when its request goes out, so a fired deadline can say which of the two it was.
  let reachedWire = false;
  let events = 0;
  // Refusals the provider saw inside this attempt (a 503 the SDK retried, a reset), so a deadline that
  // fires after them can say the service ANSWERED rather than "no answer came back" (`refusedClause`).
  let refusals = 0;
  let lastRefusal = "";
  let fail: (e: Error) => void = () => {};
  const fire = () => {
    // REJECT FIRST, then cancel. Aborting first lets the inner call's own `AbortError` win the
    // race, and the caller gets a bare "aborted" instead of the one message that says what
    // happened — which is the whole reason this wrapper exists rather than a plain timer.
    fail(
      events === 0
        ? new TurnDeadlineError(
          label,
          ms,
          undefined,
          reachedWire,
          refusals ? { count: refusals, last: lastRefusal } : undefined,
        )
        : new StreamSilenceError(label, silenceMs, events),
    );
    inner.abort(new DOMException("turn deadline", "TimeoutError"));
  };
  const onEvent = () => {
    if (settled) return;
    events++;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(fire, silenceMs);
  };
  // A NEW REQUEST inside the same attempt (`withMidStreamRetry`, after a stream failed mid-answer): back to
  // the first-event bound, events forgotten. Without it the retry's backoff and prefill would be timed by
  // the SILENCE bound — 30 s against a measured 42 s prefill — and a healthy retry would be killed.
  const onRestart = () => {
    if (settled) return;
    events = 0;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(fire, ms);
  };
  try {
    const clock = new Promise<never>((_, reject) => {
      fail = reject;
      timer = setTimeout(fire, ms);
    });
    if (outer) {
      if (outer.aborted) relay();
      else outer.addEventListener("abort", relay, { once: true });
    }
    return await Promise.race([
      call(inner.signal, () => reachedWire = true, onEvent, onRestart, (why) => {
        if (settled) return;
        refusals++;
        lastRefusal = why;
      }),
      clock,
    ]);
  } finally {
    settled = true;
    if (timer !== undefined) clearTimeout(timer);
    outer?.removeEventListener("abort", relay);
  }
}

/**
 * How many times `withTurnDeadline` retries a turn, by default: a fired deadline, or a THROTTLE the
 * provider's own ladder gave up on (`throttled`). **FOUR since 2026-12-17, Xiaohu's call** (it was two,
 * for deadlines only, from 2026-09-22): batch runs under one shared quota were throttled for minutes, and
 * one ladder (`ATTEMPTS`, about a minute) ended them mid-task. Five rounds of the ladder is about five
 * minutes of throttling tolerated (5 x 55-62 s on Bedrock), each round on a fresh client (Bedrock) or a fresh
 * request (elsewhere). A 503 gets fewer (`UNAVAILABLE_RETRIES`).
 *
 * No backoff between rounds, and no jitter: a round only starts after the SDK's own ladder backed off
 * (and jittered) for a minute, so another wait would only lengthen the turn.
 *
 * WHY THE RETRY QUOTA CANNOT END A TURN EARLY. The AWS SDK's `StandardRetryStrategy` keeps a token bucket
 * per client (500 tokens; a retry costs 5, or 10 for a transient error; a success refunds the last retry's
 * cost), and it has no setting to turn it off. Within one round it cannot bite: a full ladder is 9 retries,
 * at most 90 tokens, and every round starts on a NEW client (`onDeadline`), so a new bucket. Across turns
 * the client is reused, and a run of throttled-then-answered calls can drain it (a full ladder of 429s nets
 * 40 tokens, of 503s 80: six to twelve such calls); then the next throttle is thrown at once instead of retried — which is a throttle the
 * ladder gave up on, so this loop replaces the client and the next round has a full bucket. The most it
 * costs is one round of the five, spent in one request rather than a minute (`throttle_ladder_test.ts`).
 */
export const TURN_RETRIES = 4;

/**
 * The retries an UNAVAILABLE turn gets instead (`unavailable`: 503, `ServiceUnavailableException`): ONE, so
 * at most two rounds, about two minutes. **Xiaohu's call, 2026-12-17**: a throttle (429 / 529) is the shared
 * quota saying "later", which minutes of patience outlast; a 503 that a whole ladder did not clear is more
 * likely an outage, and five minutes of silence before saying so costs more than it buys. A turn whose LAST
 * refusal is a 503 stops after the second round, however the earlier rounds ended.
 */
export const UNAVAILABLE_RETRIES = 1;

/** HTTP statuses that mean "too busy, try again later": a throttle (429), unavailable (503), Anthropic's
 * "overloaded" (529). */
const THROTTLE_STATUS = new Set([429, 503, 529]);
/** The same, as the AWS SDK names them when an error carries no status. */
const THROTTLE_NAMES = new Set(["ThrottlingException", "ServiceUnavailableException"]);

/** The server said NOT to retry: Anthropic's (and OpenAI's) `x-should-retry: false` — `AnthropicError.shouldRetry`,
 * or the header on an OpenAI `APIError` — or OpenAI's `insufficient_quota`, a 429 that is a billing state,
 * not a rate window, and that no amount of waiting clears. */
function toldNotToRetry(err: unknown): boolean {
  // deno-lint-ignore no-explicit-any
  const e = err as any;
  if (e?.shouldRetry === false) return true;
  if (typeof e?.headers?.get === "function" && e.headers.get("x-should-retry") === "false") {
    return true;
  }
  return e?.code === "insufficient_quota" || e?.error?.code === "insufficient_quota" ||
    e?.type === "insufficient_quota";
}

/**
 * Is this a THROTTLE OR OVERLOAD the provider's own ladder gave up on, before any answer streamed — the one
 * provider error `withTurnDeadline` retries? From what each provider throws once its ladder is exhausted:
 *   - Bedrock: the SDK's `ThrottlingException` / `ServiceUnavailableException` (`$metadata.httpStatusCode`
 *     429 / 503);
 *   - OpenAI-compatible: the SDK's `APIError` with `status` 429 / 503;
 *   - Anthropic: `anthropic.ts` wraps its `AnthropicError` (`status` 429 / 529 / 503) as the `cause`.
 *
 * **Not a `MidStreamError`** (a throttle that arrived inside a 200 stream, whose `cause` may well be a
 * `ThrottlingException`): that has had `withMidStreamRetry`'s own budget of resends — each one discarding the
 * partial answer, which is safe because a provider returns only a whole `AssistantTurn` and the agent runs
 * tools from nothing else — and propagates as it always did.
 * **Not a refusal the server said not to retry** (`x-should-retry: false`, OpenAI's `insufficient_quota`):
 * the server knows the next request fails the same way.
 * An abort, a refusal (`ProviderRejection`, a 4xx) and anything unrecognised are not throttles either.
 */
export function throttled(e: unknown): boolean {
  if (e instanceof MidStreamError || e instanceof TurnDeadlineError) return false;
  // deno-lint-ignore no-explicit-any
  const err = e as any;
  if (toldNotToRetry(err) || toldNotToRetry(err?.cause)) return false;
  const status = err?.status ?? err?.$metadata?.httpStatusCode;
  if (typeof status === "number") return THROTTLE_STATUS.has(status);
  if (THROTTLE_NAMES.has(err?.name)) return true;
  // One level of `cause`, for `anthropic.ts`'s wrapper — and only one with a status of its own.
  const cause = err?.cause;
  if (cause === undefined || cause === e || cause instanceof MidStreamError) return false;
  const inner = cause?.status ?? cause?.$metadata?.httpStatusCode;
  return typeof inner === "number" && THROTTLE_STATUS.has(inner);
}

/**
 * Is this the AWS SDK's CREDENTIAL CHAIN failing — `CredentialsProviderError`, typically "Could not load
 * credentials from any providers" — the other provider error `withTurnDeadline` retries?
 *
 * The SDK resolves credentials in its `serialize` step (`httpAuthSchemeMiddleware`), BEFORE its retry
 * middleware, so its own ladder never sees this error: a chain that failed ONCE — a `credential_process` or
 * an SSO token cache caught mid-refresh — ended the turn on the spot, and an agent with nobody to say
 * "continue" (a sub-agent, a long-running watcher) went idle. It gets the turn's rounds instead, with
 * `backoffMs` between them because no SDK backed off first; the SDK's credential cache keeps no failure, so
 * each round walks the chain again. A chain that is simply not configured fails every round: the cost is
 * the backoff, 7.5-15 s, and then the SDK's own error, whose message says what to fix.
 */
export function credentialFailure(e: unknown): boolean {
  return (e as { name?: unknown } | null | undefined)?.name === "CredentialsProviderError";
}

/** Is this throttle an UNAVAILABLE one (503, `ServiceUnavailableException`), which gets
 * `UNAVAILABLE_RETRIES` rather than `TURN_RETRIES`? */
export function unavailable(e: unknown): boolean {
  // deno-lint-ignore no-explicit-any
  const err = e as any;
  const status = err?.status ?? err?.$metadata?.httpStatusCode ?? err?.cause?.status ??
    err?.cause?.$metadata?.httpStatusCode;
  return status === 503 || err?.name === "ServiceUnavailableException";
}

/**
 * The turn's error once every round was throttled: says how many rounds and how long, and carries the last
 * refusal as `cause` and its `status` (so `usage.jsonl` still files it under 429).
 */
export class ThrottledError extends Error {
  readonly status?: number;
  constructor(label: string, rounds: number, ms: number, override readonly cause: unknown) {
    super(
      label + " was still throttled after " + rounds + " rounds of retries over " + fmtMs(ms) +
        " (last: " + throttleName(cause) +
        '), so the turn was abandoned. Say "continue" to retry it.',
      { cause },
    );
    this.name = "ThrottledError";
    // deno-lint-ignore no-explicit-any
    const c = cause as any;
    const s = c?.status ?? c?.$metadata?.httpStatusCode ?? c?.cause?.status;
    if (typeof s === "number") this.status = s;
  }
}

/** `ThrottlingException, HTTP 429: Too many tokens` — enough of the refusal to recognise it. */
function throttleName(e: unknown): string {
  // deno-lint-ignore no-explicit-any
  const err = e as any;
  const status = err?.status ?? err?.$metadata?.httpStatusCode ?? err?.cause?.status;
  const ctor = err?.constructor?.name;
  const name = err?.name && err.name !== "Error"
    ? err.name
    : ctor && ctor !== "Error" && ctor !== "Object"
    ? ctor
    : "error";
  const msg = String(err?.message ?? e).split("\n", 1)[0].slice(0, 120);
  return name + (typeof status === "number" ? ", HTTP " + status : "") + ": " + msg;
}

/**
 * Bound a provider call and RETRY A FIRED DEADLINE with a fresh request, a fresh controller and — this
 * is the part that was missing — a fresh CLIENT.
 *
 * **Why retry at all, when the SDK already made ten attempts.** By the time this deadline fires the
 * SDK's own ladder (`ATTEMPTS` = 10, about a minute of backoff) was either
 * exhausted or — the measured case — never entered at all. The wedge that motivated this bound sat at
 * 34 minutes with no outbound socket and no CPU: the time went BEFORE the first byte, in
 * credential/region resolution and signing, which is upstream of everything `requestTimeout` and the
 * retry strategy can see. The SDK cannot retry a request it never started, so its ten attempts are not
 * evidence that a retry is pointless here; they were never tried.
 *
 * **`onDeadline` is what makes the next attempt genuinely fresh, and until 2026-09-22 it did not
 * exist.** This comment used to claim that "a fresh attempt re-resolves credentials", and that claim
 * was FALSE: `bedrock.ts` memoises its client (`#client ??= new BedrockRuntimeClient(...)`) exactly so
 * the credential provider's memoisation survives between turns, so the retry re-entered the same
 * wedged resolution and could only fail the same way. The hook is called whenever OUR deadline fires,
 * before any retry decision, and the Bedrock provider answers it by discarding its client. The healthy
 * path keeps its memoisation — this is drop-on-failure, not never-cache, because re-walking the chain
 * (and, for an SSO profile, re-reading the token cache) every turn is a real cost.
 *
 * **MORE THAN ONCE — and the reason the old argument was wrong.** What stood here was: the failure is
 * "either transient or structural", so one retry buys the transient case and further attempts only
 * postpone a structural diagnosis. That reasoning assumed each attempt is the SAME experiment. It no
 * longer is. Attempt 2 now runs a NEW credential resolution in a new client, which for the mechanism
 * we have evidence for — a `credential_process` child that never exits (`PREWIRE_MS`) — is an
 * independent draw rather than a re-await of the same wedged child, so the odds it succeeds are not
 * the odds the first attempt had. And the cost of being wrong collapsed: a pre-wire stall is now
 * detected in `PREWIRE_MS` (10s), not `ms` (then 180s), so three attempts of a pre-wire wedge cost ~30s
 * where one used to cost three minutes. Two retries was the value Xiaohu chose on that evidence, and four
 * (`TURN_RETRIES`) since the throttle rounds below share the count; the worst case for a stream that never
 * starts is 5 x `ms`, and for one that keeps going silent mid-answer 5 x (`ms` + the answer so far +
 * `silenceMs`) — each attempt restarts the answer from the top.
 *
 * **A THROTTLE THE PROVIDER'S LADDER GAVE UP ON is retried the same way** (`throttled`): the SDK already
 * backed off for about a minute (`ATTEMPTS`), so the next round starts at once — a fresh client on Bedrock
 * (`onDeadline` is called for it too), a fresh request elsewhere — and gets a whole new ladder. After the
 * last round (the fifth; the second for a 503, `UNAVAILABLE_RETRIES`) the turn fails with a `ThrottledError`
 * naming the rounds, the time and the last refusal. A `MidStreamError` is not one of these: it has had
 * `withMidStreamRetry`'s resends (`throttled`); nor is a refusal the server said not to retry.
 *
 * **A FAILED CREDENTIAL CHAIN gets the same rounds** (`credentialFailure`), each after a `backoffMs` wait;
 * after the last one the turn fails with the SDK's own `CredentialsProviderError`.
 *
 * **An interrupt is never retried.** Retrying only on `TurnDeadlineError`, a recognised throttle and a
 * credential failure is what guarantees it: a caller's abort surfaces as the SDK's `AbortError` (or, if it lands before the call, as the relayed
 * reason), never as our own class, so Ctrl-C propagates on the spot. Checked explicitly by
 * `hang_backstop_test.ts`, because it is the property most easily lost by widening the catch — and
 * belt-and-braces, the caller's signal is re-tested before the next attempt starts, so an abort that
 * arrives in the same tick as the deadline still wins.
 *
 * `retries: 0` opts out, for callers where a second wait is worse than the failure. `mcp.ts` uses it:
 * a handshake failure has a human at the CLI watching a mount, and doubling a 15s wait there is a
 * regression, not a recovery.
 */
export async function withTurnDeadline<T>(
  call: (
    signal: AbortSignal,
    onWire: () => void,
    onEvent: () => void,
    onRestart: () => void,
    onRefused: (why: string) => void,
  ) => Promise<T>,
  opts: {
    /** Time to the FIRST event the call reports — or, for a call that reports none, the whole call.
     * Default `FIRST_EVENT_MS`. */
    ms?: number;
    /** Silence allowed between events once the first has arrived. Default `SILENCE_MS`. */
    silenceMs?: number;
    signal?: AbortSignal;
    label?: string;
    retries?: number;
    /** Called every time OUR deadline fires, or a throttle or credential round ends, so the caller can
     * throw away whatever might be wedged — for `bedrock.ts`, its cached client (and with it the SDK's
     * retry quota). Deliberately a callback rather than a `Provider` argument:
     * `retry.ts` is the policy and must not learn what a provider is. */
    onDeadline?: () => void;
  } = {},
): Promise<T> {
  const ms = opts.ms ?? FIRST_EVENT_MS;
  const silenceMs = opts.silenceMs ?? SILENCE_MS;
  const label = opts.label ?? "provider";
  const retries = opts.retries ?? TURN_RETRIES;
  const t0 = Date.now();
  for (let attempt = 0;; attempt++) {
    try {
      return await oneBoundedAttempt(call, ms, silenceMs, label, opts.signal);
    } catch (e) {
      // ONLY our own fired deadline, a throttle the provider's ladder gave up on and a failed credential
      // chain are retryable. Anything else — an abort (a DECISION), a 4xx, a `MidStreamError` that already
      // had `withMidStreamRetry`'s resends — propagates untouched. `retries: 0` leaves the last two untouched.
      const throttle = retries > 0 && !(e instanceof TurnDeadlineError) && throttled(e);
      const creds = retries > 0 && credentialFailure(e);
      if (!(e instanceof TurnDeadlineError) && !throttle && !creds) throw e;
      // DROP WHATEVER MIGHT BE WEDGED, before deciding whether to retry — and unconditionally, not
      // only when a retry follows. The state this exists to discard (a memoised credential resolution
      // that never completes) outlives the call, so leaving it in place would hand the NEXT turn the
      // same wedge: the failure would repeat at the top of the conversation after the user says
      // "continue", which is the shape that made this bug cost six minutes at a time.
      opts.onDeadline?.();
      // THE CALLER'S ABORT WINS, and is reported as an abort rather than as a stall.
      //
      // Found by a test, not by inspection: with the caller's signal already aborted, a provider that
      // registers its abort listener AFTER the fact never settles, so the deadline fires and the caller
      // was told "did not respond within 60ms" for a turn the USER stopped. That is a lie in the one
      // place it matters most — an interrupt reported as a provider fault sends whoever reads it
      // looking for a network problem that does not exist. A real SDK rejects immediately on an
      // already-aborted signal so this is rarely reached in production, which is precisely why it
      // needed a test to find and why it must not be left to the SDK to get right.
      //
      // It also makes the no-retry-on-interrupt property hold independently of the deadline's timing:
      // whether the abort or the clock wins the race, an aborted caller never starts a second call.
      if (opts.signal?.aborted) {
        throw opts.signal.reason ?? new DOMException("aborted", "AbortError");
      }
      // A 503 gets fewer rounds than a throttle (`UNAVAILABLE_RETRIES`), decided by THIS refusal.
      const limit = throttle && unavailable(e) ? Math.min(retries, UNAVAILABLE_RETRIES) : retries;
      if (attempt >= limit) {
        throw throttle ? new ThrottledError(label, attempt + 1, Date.now() - t0, e) : e;
      }
      // A failed credential chain was not backed off by any SDK, so this round waits first — announced by
      // `backoffMs`, which prints and sleeps in one function.
      if (creds) {
        await abortableSleep(
          backoffMs(attempt, label + " (" + throttleName(e) + ")", undefined, limit + 1),
          opts.signal,
        );
        continue;
      }
      // `attempt` is 0-based, so the NEXT attempt is human-numbered `attempt + 2` of `retries + 1`.
      // Computed at the call site, where the loop variable's base is visible, rather than inside the
      // reporter — the printed retry and the retry that happens must not be able to disagree, which is
      // the same reason `backoffMs` prints and sleeps in one function.
      announceTurnRetry(label, e, attempt + 2, limit + 1);
    }
  }
}

/**
 * ONE call, bounded from its start to the moment it REACHES THE WIRE — the ten-second detector.
 *
 * The shape is dictated by what has to be measured. Only the provider can say when its request
 * reached the HTTP handler (it owns the SDK's middleware stack), so `send` is handed a `reachedWire`
 * callback to invoke at that instant; everything before that instant is the stage this bounds, and
 * everything after it belongs to `FIRST_EVENT_MS` and `SILENCE_MS`. Disarming is a `clearTimeout`, so the healthy path pays
 * one `setTimeout`, one `clearTimeout` and one `Promise.race` per call and nothing at all after the
 * first byte — measured pre-wire cost on this machine is under 2ms warm (`PREWIRE_MS`).
 *
 * The timer is ALWAYS cleared, including when the call throws: a pending timer keeps the process alive
 * and would make a short task-mode run hang after its work was done. Same trap as
 * `oneBoundedAttempt`, which this deliberately mirrors — including REJECTING BEFORE ABORTING, so the
 * caller gets `PreWireStallError` rather than the inner call's own `AbortError`, and including the
 * fresh controller per call with the caller's signal relayed onto it, so Ctrl-C still reaches a
 * request that has not been sent yet.
 *
 * It does NOT retry. Retrying is `withTurnDeadline`'s job one layer up, where the client can be
 * dropped first; a retry here would re-enter the same wedged credential resolution, which is the exact
 * mistake this whole change is fixing.
 */
export async function withPreWireDeadline<T>(
  send: (signal: AbortSignal, reachedWire: () => void) => Promise<T>,
  opts: { label?: string; signal?: AbortSignal } = {},
): Promise<T> {
  const ms = PREWIRE_MS;
  const label = opts.label ?? "provider";
  const inner = new AbortController();
  const relay = () => inner.abort(opts.signal?.reason);
  if (opts.signal) {
    if (opts.signal.aborted) relay();
    else opts.signal.addEventListener("abort", relay, { once: true });
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let reached = false;
  const disarm = () => {
    reached = true;
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };
  try {
    // THE CLOCK IS ARMED BEFORE THE CALL STARTS, and that order is load-bearing rather than tidy. The
    // first version built the race array in the obvious order, `[send(...), clock]`, so `send` ran — and
    // a `reachedWire()` invoked SYNCHRONOUSLY found `timer` still undefined, disarmed nothing, and the
    // bound then fired on a call that had already reached the wire. Caught by the test that makes a call
    // reach the wire and then take three times its own bound. The `reached` flag is the belt to that
    // braces: even if the ordering is ever broken again, the timer refuses to fire after the wire.
    const clock = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        if (reached) return;
        reject(new PreWireStallError(label, ms));
        inner.abort(new DOMException("pre-wire deadline", "TimeoutError"));
      }, ms);
    });
    return await Promise.race([send(inner.signal, disarm), clock]);
  } finally {
    disarm();
    opts.signal?.removeEventListener("abort", relay);
  }
}

/**
 * Say on screen that a wedged turn is being retried. **stderr, for `backoffMs`'s reasons**, which are
 * worth restating because the pull to make this an Activity event is strong: a provider is constructed
 * before any Rollout exists, so threading an observer down here would pass a callback through three
 * layers that otherwise do not know each other — and this must be visible in task-mode and gym runs,
 * which have no Activity stream at all. Grey via `\x1b[2m` directly, not `cli/mod.ts`'s `dim`, because
 * a provider must not import the terminal driver.
 *
 * SILENCE IS THE BUG THIS AVOIDS. A retry that is not announced doubles the wait before a failure with
 * nothing on screen to explain it, which is indistinguishable from the unkillable hang all of this
 * replaced. The line names the bound that fired, so the wait ahead is predictable rather than mysterious.
 */
function announceTurnRetry(
  label: string,
  why: unknown,
  next: number,
  of: number,
): void {
  if (!(why instanceof TurnDeadlineError)) {
    console.error(
      `\x1b[2m[loom] ${label} was throttled through the provider's own retries (${
        throttleName(why)
      }); ` +
        `sending it again (attempt ${next}/${of})\x1b[22m`,
    );
    return;
  }
  // THE BOUND THAT FIRED COMES FROM THE ERROR, not from the caller's `ms`. A pre-wire stall is
  // detected at `PREWIRE_MS` while `ms` is the outer deadline, so reporting `ms` here would tell
  // someone loom waited 120s when it waited 10 — and the whole point of this line is that the wait
  // ahead is predictable from it.
  const what = why instanceof PreWireStallError
    ? `never reached the wire within ${fmtMs(why.ms)}`
    : why instanceof StreamSilenceError
    ? `went silent mid-answer — no event for ${fmtMs(why.ms)}`
    : why.refused?.count
    ? `was refused ${why.refused.count}x within ${fmtMs(why.ms)} (last: ${why.refused.last})`
    : `stalled — no response within ${fmtMs(why.ms)}`;
  console.error(
    `\x1b[2m[loom] ${label} ${what}; retrying with a fresh request ` +
      `(attempt ${next}/${of})\x1b[22m`,
  );
}

/**
 * A stream that FAILED MID-ANSWER in a way the next request can fix: a throttle, a 5xx-class exception
 * event, a dropped connection, a stream that ended before its stop event. Thrown by a provider — which is
 * the only place that knows what its SDK surfaces mid-stream — and retried by `withMidStreamRetry`.
 *
 * WHY loom retries these itself: an SDK's retry strategy ends when the response HEADERS arrive, and on a
 * stream that is the first event. Before streaming, the same throttle or 5xx arrived as the HTTP status
 * of a non-streamed call and the SDK retried it (`ATTEMPTS`, `backoffMs`); now it arrives inside a 200
 * response, and without this it would end the turn — streaming would be a regression.
 *
 * NOT a `TurnDeadlineError`: the watchdog's retries (`TURN_RETRIES`, client dropped) are for a call that
 * went quiet; this is a call that SAID it failed, and gets the SDK's budget and backoff instead.
 */
export class MidStreamError extends Error {
  constructor(readonly label: string, override readonly cause: unknown, readonly tries = 1) {
    super(
      label + " stream failed mid-answer" + (tries > 1 ? " " + tries + " times" : "") + ": " +
        (cause instanceof Error ? cause.message : String(cause)),
      { cause },
    );
    this.name = "MidStreamError";
  }
}

/**
 * A stream that ENDED without its stop event (`messageStop`, a `finish_reason`). Measured through the real
 * SDKs: an HTTP/2 RST, a destroyed session and an early `END_STREAM` all end Bedrock's event iterator
 * QUIETLY, with no exception — so a dropped connection would otherwise be a successful half-answer.
 */
export class StreamTruncatedError extends Error {
  constructor(label: string) {
    super(
      label + ": the stream ended before the answer did (no stop event) — a dropped connection",
    );
    this.name = "StreamTruncatedError";
  }
}

/**
 * Run a streamed request, and on a `MidStreamError` DISCARD THE PARTIAL ANSWER and send it again — up to
 * `ATTEMPTS` requests in all (the SDK's own budget), waiting `backoffMs` between them, announced
 * on stderr like every other retry. Each retry starts from the top: nothing of the failed stream is kept,
 * because a half-assembled answer is not a prefix the model can be made to continue.
 *
 * `onRestart` is called as each retry BEGINS — before the backoff — so the stall watchdog times the wait
 * plus the new request's prefill against the first-event bound (`withTurnDeadline`), not the silence one.
 *
 * AN INTERRUPT STOPS AT ONCE: the backoff sleep ends on the caller's signal, and an aborted signal is
 * re-checked before every request, so Esc during a retry does not wait out the delay or send another.
 * Anything that is not a `MidStreamError` — a rejection, a stall, an abort — propagates untouched.
 */
export async function withMidStreamRetry<T>(
  run: () => Promise<T>,
  opts: { label: string; signal?: AbortSignal; onRestart?: () => void },
): Promise<T> {
  for (let attempt = 0;; attempt++) {
    opts.signal?.throwIfAborted();
    try {
      return await run();
    } catch (e) {
      if (!(e instanceof MidStreamError)) throw e;
      opts.signal?.throwIfAborted();
      if (attempt + 1 >= ATTEMPTS) throw new MidStreamError(e.label, e.cause, attempt + 1);
      opts.onRestart?.();
      const delay = backoffMs(attempt, opts.label + " (mid-stream: " + errorName(e.cause) + ")");
      await abortableSleep(delay, opts.signal);
    }
  }
}

function errorName(e: unknown): string {
  return e instanceof Error ? e.name : "error";
}

/** A sleep an abort ends at once (rejecting with the signal's reason). Exported for `anthropic.ts`'s
 * pre-response retry loop, which is the only one loom runs itself rather than through an SDK. */
export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const onAbort = () => {
      clearTimeout(t);
      reject(signal?.reason);
    };
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * The wait before the next attempt, and the one place a retry is ANNOUNCED.
 *
 * Exponential with jitter, because a 429 usually means several rollouts hit the same endpoint at once
 * and lockstep retries would just collide again. The cap is applied AFTER jitter, so the ceiling is a
 * real guarantee rather than an average.
 *
 * Logging and sleeping used to be separate, and the printed delay came from a different formula than
 * the sleep. They are one function now, so a retry cannot be reported as something other than what
 * happens. It goes to **stderr**, not the Activity stream: a provider is constructed before any
 * Rollout exists, so threading an observer down here would pass a callback through three layers that
 * otherwise do not know each other — and it should be visible in task-mode runs too. Grey, like every
 * other bit of machinery on screen, because at full contrast ten retries read as ten errors;
 * `\x1b[2m` directly rather than `cli/mod.ts`'s `dim`, because a provider must not import the terminal
 * driver — that would drag ink into gym runs, which is what the lazy `await import` exists to avoid.
 */
export function backoffMs(
  attempt: number,
  label: string,
  retryAfter?: number,
  of = ATTEMPTS,
): number {
  // A SERVER-DIRECTED wait wins when it is one we are willing to honour (`retryAfterMs`): the server
  // knows when its rate window reopens, and retrying before it only spends an attempt on a second 429.
  // Capped at a minute (`RETRY_AFTER_MAX_MS`), so a server asking for an hour waits a minute.
  const told = retryAfter !== undefined && retryAfter > 0;
  const delay = told
    ? Math.min(retryAfter, RETRY_AFTER_MAX_MS)
    : Math.min(BASE_MS * 2 ** attempt * (1 + Math.random()), MAX_DELAY_MS);
  console.error(
    `\x1b[2m[loom] ${label} failed — attempt ${attempt + 1}/${of}, retrying in ${
      (delay / 1000).toFixed(1)
    }s${told ? " (the server's retry-after)" : ""}\x1b[22m`,
  );
  return delay;
}

/**
 * Is this an HTTP/2 stream that died without ever producing a response?
 *
 * **Why loom needs its own opinion here.** `@smithy/node-http-handler`'s H2 transport rejects with a
 * bare `Error` when a stream emits `close` with nothing fulfilled — and only names it
 * `TimeoutError` when `session.destroyed` happens to be set:
 *
 * ```js
 * const error = new Error("Unexpected error: http2 request did not get a response");
 * if (session.destroyed) { error.name = "TimeoutError"; }
 * rejectWithDestroy(error);
 * ```
 *
 * Smithy's classifier keys on `error.name` (`TRANSIENT_ERROR_CODES`), so the named branch retries and
 * the unnamed one does not: no `name`, no `code`, no `$retryable`, no `$metadata` — it matches
 * nothing, is classified `CLIENT_ERROR`, and fails on the FIRST occurrence with all ten of our
 * attempts unused. Verified by running Smithy's own `isTransientError` against both shapes:
 * `TimeoutError` -> true, bare `Error` -> false.
 *
 * That unnamed branch is the GOAWAY case, and it is the common one in practice: a long-lived H2
 * session is reclaimed by the server or a load balancer, the in-flight stream dies, and the session
 * object is still alive. It is unmistakably transient — the next attempt opens a new connection and
 * works — so treating it as fatal loses a turn to something a single retry would hide.
 *
 * MESSAGE MATCHING, reluctantly. The handler discards every structured signal before we see it, so
 * the message is the only thing left to key on. Scoped to the three messages that handler emits for a
 * stream that produced no response (lines 128-162 of `node-http2-handler.js`): the unfulfilled close,
 * an abnormal abort, and a frame error. All three mean "this stream is dead", none can mean "your
 * request was wrong", so none risks retrying something that will fail identically forever.
 */
export function isDeadHttp2Stream(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : "";
  return /http2 request did not get a response/.test(msg) ||
    // **The GOAWAY itself**, reported live by Xiaohu 2026-09-17 as
    // `[loom] provider error: New streams cannot be created after receiving a GOAWAY`.
    //
    // This one comes from a DIFFERENT place than the three below: Node's http2 client raises it when
    // `request()` is called on a session whose peer has already sent GOAWAY — so it is thrown BEFORE a
    // stream exists, where the others are thrown when an existing stream dies. Same cause (the server or
    // a load balancer reclaimed a long-lived H2 session), same remedy (the next attempt opens a fresh
    // connection), and the old predicate missed it: verified `false` against the real message, which is
    // why a routine connection recycle cost a whole turn and surfaced as a scary error to a person.
    /New streams cannot be created after receiving a GOAWAY/.test(msg) ||
    /HTTP\/2 stream is abnormally aborted/.test(msg) ||
    /Frame type id \d+ in stream id \d+ has failed/.test(msg);
}

/**
 * A turn that STOPPED AT THE OUTPUT CAP HAVING WRITTEN ONLY REASONING — no text, no tool call. Thrown by the
 * parsers (`bedrock.ts` `parseTurn`, `anthropic.ts` `parseMessage`, `openai.ts`'s `finish_reason:
 * length`) instead of their plain empty-turn `Error`, with the same message, so `worker/agent.ts` can tell
 * it from an empty turn that a second draw cannot fix.
 *
 * Why it is worth a second draw: how long a model thinks is SAMPLED, and the same request can come back
 * with an answer. Seen on a long agentic puzzle task (Bedrock, a Sonnet-class model with adaptive
 * reasoning, the 32768 default cap): one turn's reasoning consumed the whole cap, and the plain error ended
 * the run after 273 s — a task another harness completed. Raising the cap for the retry is not something
 * loom can do honestly: nothing in `providers/` records any model's real output limit, so the higher
 * number would be a guess.
 *
 * `usage` rides along because those tokens were BILLED: the attempt is a line in `usage.jsonl` with them.
 */
export class ReasoningOnlyTurn extends Error {
  override name = "ReasoningOnlyTurn";
  constructor(
    message: string,
    /** What the provider reported for the attempt, in `AssistantTurn.usage`'s shape. */
    readonly usage?: AssistantTurn["usage"],
  ) {
    super(message);
  }
}

/**
 * How many times a {@link ReasoningOnlyTurn} is re-sent before the turn fails: ONE, so at most two
 * attempts. Each costs a whole cap of output (~4.5 min and 32k tokens at the Bedrock default), so the
 * bound is what stops a model that thinks past the cap EVERY time from paying for it indefinitely; one
 * retry buys the case the evidence shows, a single over-long draw.
 */
export const REASONING_RETRIES = 1;

/** The line a re-drawn {@link ReasoningOnlyTurn} gets on stderr — `announceTurnRetry`'s shape and colour. */
export function announceReasoningRetry(label: string, next: number, of: number): void {
  console.error(
    `\x1b[2m[loom] ${label} spent its whole output cap on reasoning and wrote no answer; ` +
      `sending the same request again (attempt ${next}/${of})\x1b[22m`,
  );
}
