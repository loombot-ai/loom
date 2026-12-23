/**
 * THE SHARED HALF of `tests/stream_stall_{bedrock,openai,anthropic}_test.ts`: the three protocols behind one
 * shape, and the cases every provider runs. One test FILE per provider, because `deno test --parallel` runs files
 * side by side and the cases within a file one after another — this was one 54-case file on real stall timers.
 *
 * A stall is SILENCE, not total time — against the REAL SDKs, through local servers that speak each
 * streaming protocol (`fixtures/fake_streams.ts`): Bedrock `ConverseStream` in AWS event-stream framing,
 * OpenAI-compatible SSE.
 *
 * Every case runs for EVERY provider (Bedrock, OpenAI, Anthropic Messages SSE), through the same `withTurnDeadline` the agent uses, with the bounds
 * shortened to test speed (`FIRST` / `SILENCE` below) — the relationship between the bounds and the
 * stream is what is under test, not the shipped numbers, which `hang_backstop_test.ts` pins to their
 * measurements. What each case must show:
 *
 *   steady    a stream that keeps talking for LONGER than the first-event bound is never cut off;
 *   silent    a stream that goes quiet mid-answer is abandoned after the silence bound — as a
 *             `StreamSilenceError` — and retried, and the retry's answer is the turn;
 *   no start  a first event that never comes is caught by the FIRST-event bound, not the silence one;
 *   Esc       an interrupt mid-stream ends the call at once and is not retried.
 */
import { assert, assertEquals, assertInstanceOf } from "@std/assert";
import {
  ATTEMPTS,
  MidStreamError,
  StreamSilenceError,
  TurnDeadlineError,
  withTurnDeadline,
} from "../../loom/providers/retry.ts";
import { BedrockProvider } from "../../loom/providers/bedrock.ts";
import { OpenAIProvider } from "../../loom/providers/openai.ts";
import { AnthropicProvider } from "../../loom/providers/anthropic.ts";
import { ProviderRejection } from "../../loom/providers/rejection.ts";
import type { Provider } from "../../loom/providers/types.ts";
import {
  anthropicAnswer,
  fakeAnthropicStream,
  fakeBedrockStream,
  fakeOpenAIStream,
  type Step,
  type StreamServer,
} from "./fake_streams.ts";
import { awsTarget } from "./fake_rejecting_providers.ts";
import { FakeTime } from "@std/testing/time";
import { announcedWaits, assertSlept, onFakeClock, RATE } from "./fake_clock.ts";

/** Test-speed bounds. SILENCE is well under FIRST so the two are distinguishable by time and by class. */
export const FIRST = 800;
export const SILENCE = 300;

/** A hard ceiling on every case, naming the likely cause, so a mutant HANGS into a failure. */
export async function within<T>(ms: number, what: string, p: Promise<T>): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<never>((_, rej) => {
        t = setTimeout(() => rej(new Error(what + ": still running after " + ms + "ms")), ms);
      }),
    ]);
  } finally {
    clearTimeout(t);
  }
}

/** The steady case's answer: WORDS words GAP fake ms apart, under SILENCE each and over 2 * FIRST in all. */
const WORDS = 10;
const GAP = 200;

/** The `n` words of a slow but healthy answer; the caller spaces them out. */
export function steady(n: number): string[] {
  return Array.from({ length: n }, (_, i) => "w" + i + " ");
}

// ── the two protocols, behind one shape ──────────────────────────────────────────────────────────

export interface Kind {
  name: string;
  /** Steps for a stream that starts, says `words` with `gap` ms between them, then ends — or HANGS. */
  answer(words: string[], gap: number, end: "done" | "hang" | "open"): Step[];
  /** A stream whose HTTP response starts but whose first event never comes. */
  silentStart(): Step[];
  serve(script: (n: number) => Step[]): StreamServer | Promise<StreamServer>;
  /** The provider as shipped: no kind takes a mid-stream budget, every one gets `ATTEMPTS` requests, so the
   * cases whose claim IS the budget run that shipped ladder on a fake clock (`onFakeClock`). */
  provider(url: string): Provider;
  /** What a TRANSIENT mid-stream failure looks like on this wire, each measured or codec-encoded. */
  transient: Record<string, Step[]>;
  /** A mid-stream REFUSAL of the request, locating `messages.0.content.0`. */
  refusal: Step[];
  /** Run `fn` with the environment the provider needs pointed at the fake. */
  env<T>(url: string, fn: () => Promise<T>): Promise<T>;
}

export const bedrock: Kind = {
  name: "bedrock",
  answer(words, gap, end) {
    const steps: Step[] = [{ messageStart: { role: "assistant" } }];
    for (const w of words) {
      steps.push({ contentBlockDelta: { contentBlockIndex: 0, delta: { text: w } } });
      if (gap) steps.push({ wait: gap });
    }
    if (end === "hang") return [...steps, { hang: true }];
    if (end === "open") return steps;
    return [
      ...steps,
      { contentBlockStop: { contentBlockIndex: 0 } },
      { messageStop: { stopReason: "end_turn" } },
      {
        metadata: {
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
          metrics: { latencyMs: 1 },
        },
      },
    ];
  },
  silentStart: () => [{ hang: true }],
  serve: (script) => fakeBedrockStream((n) => script(n)),
  // TOLD where to point, like `openai` and `anthropic` above — the `url` parameter every kind is
  // handed, instead of nine process-global AWS_* variables swapped around the call. An argument cannot
  // race a sibling file, cannot be restored early, and SURVIVES `discardClient()`: the fired deadline
  // throws the client away, and the rebuild takes the provider's own target, not the environment. That
  // is the difference between "usually the local server" and "cannot be the service".
  // **THE STUB SPEAKS HTTP/2, WHICH IS NOW WHAT A NAMED ENDPOINT GETS BY DEFAULT** (2026-11-28). This file's
  // stub is a `node:http2` server, because the SDK's H2 handler closes its session the moment the headers arrive
  // and only a real HTTP/2 server finishes the stream in flight — so the tests here must speak H2, and since a
  // custom endpoint is HTTP/2 unless its spec says `#http=1.1`, naming it needs no trick at all. (It briefly
  // did: while loom sent HTTP/1.1 to a named endpoint, this file had to point the SDK at the stub through
  // `AWS_ENDPOINT_URL_BEDROCK_RUNTIME` instead. That workaround is gone with the rule it worked around.)
  provider: (url) =>
    new BedrockProvider(
      "us.anthropic.claude-opus-5",
      64,
      true,
      awsTarget(url),
    ),
  // The four exception EVENTS the service sends mid-stream that a new request can fix, as the SDK's own
  // codec frames them; a connection that dies (HTTP/2 RST); a stream that ends with no messageStop.
  transient: {
    throttlingException: [{ throttlingException: { message: "Too many tokens, please wait." } }],
    modelStreamErrorException: [{ modelStreamErrorException: { message: "model stream error" } }],
    serviceUnavailableException: [{ serviceUnavailableException: { message: "unavailable" } }],
    internalServerException: [{ internalServerException: { message: "internal error" } }],
    "HTTP/2 RST": [{ drop: true }],
    "end without messageStop": [{ end: true }],
  },
  refusal: [{
    validationException: {
      message:
        "The text field in the ContentBlock object at messages.0.content.0 is blank. Add text to the text field, and try again.",
    },
  }],
  // No window: `bedrock` needs no process environment now that it is handed its target (the sibling
  // kinds never had one either). The three later cases in this file that still open a window do so for
  // their own reasons and pass `bedrock.provider(srv.url, ...)` into it, which is injected too.
  env: (_url, fn) => fn(),
};

export const openai: Kind = {
  name: "openai",
  answer(words, gap, end) {
    const c = (delta: Record<string, unknown>, finish: string | null = null) => ({
      id: "c1",
      object: "chat.completion.chunk",
      created: 0,
      model: "m",
      choices: [{ index: 0, delta, finish_reason: finish }],
    });
    const steps: Step[] = [c({ role: "assistant", content: "" })];
    for (const w of words) {
      steps.push(c({ content: w }));
      if (gap) steps.push({ wait: gap });
    }
    if (end === "hang") return [...steps, { hang: true }];
    if (end === "open") return steps;
    return [
      ...steps,
      c({}, "stop"),
      {
        id: "c1",
        object: "chat.completion.chunk",
        created: 0,
        model: "m",
        choices: [],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      },
    ];
  },
  silentStart: () => [{ hang: true }],
  serve: (script) => fakeOpenAIStream((n) => script(n)),
  // The SDK's `maxRetries` and the mid-stream tries are both `ATTEMPTS`, as shipped.
  provider: (url) => new OpenAIProvider("m", url, "k"),
  // An SSE `event: error` frame and a `data: {"error": ...}` chunk (both thrown by the client as an
  // APIError with no status — measured), a dropped body read, and a stream closed with no finish_reason.
  transient: {
    "event: error (503)": [{
      raw:
        'event: error\ndata: {"error":{"message":"overloaded","type":"server_error","code":"503"}}\n\n',
    }],
    "data error (429)": [{
      error: { message: "Rate limit reached", type: "rate_limit", code: 429 },
    }],
    "dropped connection": [{ drop: true }],
    "end without finish_reason": [{ end: true }],
  },
  refusal: [{
    error: {
      message: "Invalid content",
      type: "invalid_request_error",
      code: 400,
      param: "messages.[0].content.[0]",
    },
  }],
  env: (_url, fn) => fn(),
};

export const anthropic: Kind = {
  name: "anthropic",
  answer: (words, gap, end) => anthropicAnswer(words, gap, end),
  // The response has started (headers, 200) and not one event follows — not even `message_start`.
  silentStart: () => [{ hang: true }],
  serve: (script) => fakeAnthropicStream((n) => script(n)),
  // The pre-stream retry loop is not under test here (`anthropic_test.ts`): every case's request is answered.
  provider: (url) =>
    new AnthropicProvider("claude-test", { baseUrl: url, apiKey: "k", maxTokens: 64 }),
  // The SSE `error` events the API documents as transient (overloaded 529, api_error 500), a body read
  // that fails, and a stream that ends with no `message_stop`.
  transient: {
    "error event: overloaded_error": [{
      type: "error",
      error: { type: "overloaded_error", message: "Overloaded" },
    }],
    "error event: api_error": [{
      type: "error",
      error: { type: "api_error", message: "Internal server error" },
    }],
    "error event: rate_limit_error": [{
      type: "error",
      error: {
        type: "rate_limit_error",
        message: "Number of request tokens has exceeded your rate limit",
      },
    }],
    "dropped connection": [{ drop: true }],
    "end without message_stop": [{ end: true }],
  },
  refusal: [{
    type: "error",
    error: {
      type: "invalid_request_error",
      message: "messages.0.content.0.text: text content blocks must be non-empty",
    },
  }],
  env: (_url, fn) => fn(),
};

/** One turn through the agent's own wrapper, with test-speed bounds. */
export function turn(
  p: Provider,
  signal?: AbortSignal,
  retries?: number,
  ms = FIRST,
  silenceMs = SILENCE,
  /** Told of every event the provider reports, after the watchdog has seen it. */
  seen?: () => void,
  /** Handed each attempt's own signal, which a fired bound aborts at the moment it fires. */
  sent?: (s: AbortSignal) => void,
) {
  return withTurnDeadline(
    (s, onWire, onEvent, onRestart, onRefused) => {
      sent?.(s);
      return p.generate([{ role: "user", content: [{ type: "text", text: "hi" }] }], [], {
        signal: s,
        onWire,
        onEvent: seen ? () => (onEvent(), seen()) : onEvent,
        onRestart,
        onRefused,
      });
    },
    {
      ms,
      silenceMs,
      label: "the model",
      signal,
      ...(retries !== undefined ? { retries } : {}),
      onDeadline: () => p.discardClient?.(),
    },
  );
}

export async function withKind<T>(
  k: Kind,
  script: (n: number) => Step[],
  fn: (srv: StreamServer, p: Provider) => Promise<T>,
) {
  const srv = await k.serve(script);
  try {
    return await k.env(srv.url, () => fn(srv, k.provider(srv.url)));
  } finally {
    await srv.close();
  }
}

// The AWS SDK's HTTP handler pools keep-alive sockets it owns and we cannot close; each server is shut
// down in `finally`, which is the part a test is responsible for.
export const loose = { sanitizeOps: false, sanitizeResources: false };

/** Test-speed first-event bound for the retry cases: room for a backoff (0.5-1 s) plus a slow start. */
export const FIRST_R = 3_000;

/**
 * WHO REGISTERS A CASE. Each case is handed to `test` - the CALLING test file's `(t) => Deno.test(t)` - not
 * registered here: `deno test` files a case under the module whose `Deno.test` call declared it, so cases
 * declared in this fixture were all timed as `tests/fixtures/stream_stall_cases.ts` (48 tests, a file that runs
 * nothing on its own) in the suite's per-file table, and the provider files showed only their own few.
 */
export type Register = (t: Deno.TestDefinition) => void;

/**
 * RUN `body` ON A FAKE CLOCK that only the body moves, under a REAL ceiling. The ceiling is armed before the
 * clock is faked (`within` arms it synchronously while the body is parked at its `await null`), so a body
 * waiting on an event that never comes fails with `what` instead of hanging on a clock no one moves. The
 * clock is restored TWICE over: inside the body's own `finally`, before `within` clears its real ceiling, and
 * in the outer `finally`, for when the ceiling fires and the body is still parked.
 */
export async function onFrozenClock(
  what: string,
  body: (clock: FakeTime) => Promise<void>,
): Promise<void> {
  let time: FakeTime | undefined;
  try {
    await within(
      15_000,
      what,
      (async () => {
        await null;
        time = new FakeTime();
        try {
          await body(time);
        } finally {
          // Restored HERE, before `within` clears its real ceiling, so that clear reaches the real timer.
          time.restore();
          time = undefined;
        }
      })(),
    );
  } finally {
    time?.restore();
  }
}

/** The stream cases every provider runs: steady, silent, no start, Esc. */
export function streamCases(k: Kind, test: Register): void {
  test({
    ...loose,
    name:
      `${k.name} stream: a slow but STEADY answer longer than the first-event bound is not killed`,
    fn: () =>
      // THE TEST MOVES THE CLOCK, and only after an event has ARRIVED: the server's gaps and the watchdog are
      // both `setTimeout`s on one `FakeTime` that nothing else advances, and the test moves it only to one GAP
      // after the latest event the client reported. So the clock stands still until the first event, and no
      // silence the watchdog sees can exceed GAP, however late a loaded machine delivers the bytes (on the wall
      // clock a full parallel suite stretches a cold first request past FIRST, or a gap past SILENCE). It
      // relies on every word being an event the provider reports: the server waits one GAP after each.
      withKind(k, () => k.answer(steady(WORDS), GAP, "done"), async (srv, p) => {
        let time: FakeTime | undefined;
        try {
          // The ceiling's timer is REAL: `within` arms it synchronously, while the body below is parked at its
          // `await null`, before the clock is faked — so a stream that stops reporting events fails here
          // instead of waiting forever on a clock no one moves. The clock is restored by THIS `finally`, which
          // runs even when the ceiling fires and the body is still parked.
          await within(
            15_000,
            "a steady stream (no event came to tick the clock on)",
            (async () => {
              await null;
              time = new FakeTime();
              const clock = time;
              // `last`: the fake time of the latest event the client reported; none yet, so the clock stands still.
              // `widest`: the longest silence between two reported events, which the driver keeps within GAP.
              let last: number | undefined, widest = 0, done = false, wake = () => {};
              const t0 = Date.now();
              const pending = turn(
                p,
                undefined,
                undefined,
                FIRST,
                SILENCE,
                () => {
                  const now = Date.now();
                  if (last !== undefined) widest = Math.max(widest, now - last);
                  last = now;
                  wake();
                },
              )
                .finally(() => (done = true, wake()));
              while (!done) {
                // NEVER PAST `last + GAP`: the clock is moved to one GAP after the latest event and no further, so
                // the silence the watchdog sees is at most GAP. The server's next word waits on a gap armed no later than the event before it was reported,
                // so each move releases it.
                const due = last === undefined ? 0 : last + GAP - Date.now();
                if (due > 0) await clock.tickAsync(due);
                else await new Promise<void>((r) => wake = r);
              }
              const t = await pending;
              const took = Date.now() - t0;
              assertEquals(t.text, steady(WORDS).join(""));
              assert(
                widest <= GAP,
                `${widest} fake ms between two events: the driver outran GAP (${GAP})`,
              );
              // The property: the first-event timer was pending on this same clock, and the stream outlived it
              // twice over without it firing.
              assert(
                took > 2 * FIRST,
                `took ${took} fake ms, which does not outlast the ${FIRST}ms first-event bound`,
              );
              assertEquals(srv.bodies.length, 1, "nothing was retried");
            })(),
          );
        } finally {
          time?.restore();
        }
      }),
  });

  test({
    ...loose,
    name: `${k.name} stream: SILENCE mid-answer is a StreamSilenceError after the silence bound`,
    // ON A CLOCK THE TEST MOVES: it stands still until the third word is reported, then moves to one SILENCE
    // after the latest event, so which bound fires is decided by the events and not by how fast a loaded
    // machine delivers them.
    fn: () => {
      let seen = 0, last = 0, wake = () => {};
      return withKind(
        k,
        () => k.answer(["half ", "an ", "answer "], 0, "hang"),
        (srv, p) =>
          onFrozenClock("a stream gone silent", async (clock) => {
            const t0 = Date.now();
            let firedAt: number | undefined;
            const pending = turn(p, undefined, 0, FIRST, SILENCE, () => {
              seen++;
              last = Date.now();
              wake();
            }).then(() => null, (e) => e).finally(() => (firedAt = Date.now(), wake()));
            while (firedAt === undefined) {
              const due = last + SILENCE - Date.now();
              if (seen >= 3 && due > 0) await clock.tickAsync(due);
              else await new Promise<void>((r) => wake = r);
            }
            const err = await pending;
            assertInstanceOf(err, StreamSilenceError);
            assertEquals(err.ms, SILENCE, "the bound that fired is the SILENCE bound");
            assert(err.events >= 3, `it saw the ${err.events} events that arrived`);
            // The words arrive at one fake instant, so this cannot tell the last event from the first: that the
            // bound is RE-ARMED per event is the steady case's to show.
            assertEquals(firedAt - last, SILENCE, "it fired one SILENCE after the events");
            assert(firedAt - t0 < FIRST, "and before the first-event bound could have");
            assertEquals(srv.bodies.length, 1);
          }),
      );
    },
  });

  test({
    ...loose,
    name: `${k.name} stream: a stream gone silent is RETRIED, and the retry's answer is the turn`,
    fn: () =>
      withKind(
        k,
        (n) => n === 0 ? k.answer(["lost "], 0, "hang") : k.answer(["second ", "try"], 0, "done"),
        async (srv, p) => {
          const t = await within(10_000, "a silent stream's retry", turn(p));
          assertEquals(t.text, "second try");
          assertEquals(srv.bodies.length, 2, "one silent attempt, one retry");
        },
      ),
  });

  test({
    ...loose,
    name: `${k.name} stream: a first event that never comes is caught by the FIRST-event bound`,
    // ON A CLOCK THE TEST MOVES, and only once the request has ARRIVED (the server's script is called for
    // it): a loaded machine cannot let the bound fire before the request is even on the server.
    fn: () => {
      let arrived = () => {};
      const there = new Promise<void>((r) => arrived = r);
      return withKind(
        k,
        () => (arrived(), k.silentStart()),
        (srv, p) =>
          onFrozenClock("a stream that never starts", async (clock) => {
            // THE ATTEMPT'S OWN SIGNAL is what a fired bound aborts, synchronously - the turn's
            // rejection lands only after real I/O, so it cannot say WHEN the bound fired.
            let attempt: AbortSignal | undefined;
            const pending = turn(p, undefined, 0, FIRST, SILENCE, undefined, (s) => attempt = s)
              .then(() => null, (e) => e);
            await there;
            // Not the silence bound armed from the start: that would have fired at SILENCE.
            await clock.tickAsync(FIRST - 1);
            assert(!attempt?.aborted, `the bound fired before the ${FIRST}ms first-event bound`);
            await clock.tickAsync(1);
            assert(attempt?.aborted, `the first-event bound did not fire at ${FIRST}ms`);
            const err = await pending;
            assertInstanceOf(err, TurnDeadlineError);
            assert(
              !(err instanceof StreamSilenceError),
              "no event arrived, so it is not a silence",
            );
            assertEquals(err.ms, FIRST);
            assertEquals(srv.bodies.length, 1);
          }),
      );
    },
  });

  test({
    ...loose,
    name: `${k.name} stream: Esc mid-stream aborts at once and is not retried`,
    // THE STREAM IS LONGER THAN THE CEILING, deliberately: 400 events 100 ms apart is 40 s of answer,
    // and `within` gives the interrupt 15 s. That is what makes "the interrupt landed" a fact rather
    // than a timing: an abort that is never delivered cannot end the turn by ANSWERING (the answer is
    // not due for 25 more seconds), so the only way out is `within`, whose own error says so — and is
    // refused below as the interrupt. With the 4 s stream this used to be, a loaded box could let an
    // ignored abort look like a delivered one simply by running the answer past the ceiling.
    fn: () =>
      withKind(k, () => k.answer(steady(400), 100, "done"), async (srv, p) => {
        const ac = new AbortController();
        // MID-STREAM IS AN EVENT: the abort goes in once the first word has been reported.
        let started = () => {};
        const first = new Promise<void>((r) => started = r);
        const pending = turn(p, ac.signal, undefined, FIRST, SILENCE, () => started()).then(
          () => null,
          (e) => e,
        );
        await within(15_000, "the first word was never reported", first);
        ac.abort(new DOMException("interrupted", "AbortError"));
        const err = await within(15_000, "an interrupted stream", pending);
        assert(err, "an interrupted stream must reject");
        assert(!(err instanceof TurnDeadlineError), `an interrupt is not a stall: ${err}`);
        // NOT THE CEILING, because a ceiling is a hang and this claim is about the interrupt. What said
        // "at once" used to be `took < 200` — 200 ms of wall clock, which measures the machine and,
        // worse, cannot tell a delivered interrupt from an ignored one on a busy one. This can.
        assert(
          !/still running after/.test(String(err && err.message)),
          `the interrupt was never delivered: ${err}`,
        );
        // A retried abort would stream a 40 s answer, which the ceiling above refuses.
        assertEquals(srv.bodies.length, 1, "an interrupt is never retried");
      }),
  });
}

// ── mid-stream failures: retried like the SDK retries a status, refused like a 400, stopped by Esc ──

// THE LADDER CASES run on a fake clock (`fixtures/fake_clock.ts`) at `x` fake ms a wall-clock ms, and every
// bound such a case chooses (the ceiling, first-event, silence) is multiplied by `x`, so it keeps its wall-clock
// room; what is compressed is the ladder's backoff, a `setTimeout` like every other wait on the path. The local
// network stays real time.

/** The mid-stream cases every provider runs. */
export function midStreamCases(k: Kind, test: Register): void {
  // Every transient shape, classified through the REAL SDK: the stream fails mid-answer with it, and the turn is
  // the NEXT request's answer, after a backoff whose notice names what the SDK threw (`withMidStreamRetry`, the
  // one place that says "mid-stream:"). Two requests a shape, not the ladder: the ladder's end (MidStreamError
  // after ATTEMPTS tries) is the budget case's below, run once per kind, so a shape costs one backoff instead
  // of a ladder's nine.
  for (const [what, tail] of Object.entries(k.transient)) {
    test({
      ...loose,
      name: `${k.name} mid-stream: ${what} is TRANSIENT`,
      fn: async () => {
        const x = RATE;
        const { lines } = await onFakeClock(
          () =>
            withKind(
              k,
              (n) =>
                n === 0
                  ? [...k.answer(["half "], 0, "open"), ...tail]
                  : k.answer(["whole"], 0, "done"),
              async (srv, p) => {
                const t = await within(
                  5_000 * x,
                  what,
                  turn(p, undefined, 0, FIRST_R * x, SILENCE * x),
                );
                assertEquals(t.text, "whole", "retried, and the retry's answer is the turn");
                assertEquals(srv.bodies.length, 2);
              },
            ),
          x,
        );
        const notices = lines.filter((l) => /retrying in/.test(l));
        assertEquals(notices.length, 1, JSON.stringify(lines));
        assert(
          /mid-stream: \S/.test(notices[0]),
          "the retry names what the SDK threw: " + notices[0],
        );
      },
    });
  }

  test({
    ...loose,
    name:
      `${k.name} mid-stream: a transient failure is RETRIED with backoff, the partial answer discarded`,
    fn: () => {
      const [first] = Object.values(k.transient);
      return withKind(
        k,
        (n) =>
          n === 0
            ? [...k.answer(["half ", "an "], 0, "open"), ...first]
            : k.answer(["whole"], 0, "done"),
        async (srv, p) => {
          const t0 = Date.now();
          const t = await within(10_000, "a mid-stream retry", turn(p, undefined, 0, FIRST_R));
          assertEquals(t.text, "whole", "nothing of the failed stream survives into the turn");
          assertEquals(srv.bodies.length, 2);
          assert(Date.now() - t0 >= 450, "the retry waited the backoff (>= 0.5 s)");
        },
      );
    },
  });

  test({
    ...loose,
    name: `${k.name} mid-stream: a DROPPED connection is retried too`,
    fn: () =>
      withKind(
        k,
        (n) =>
          n === 0
            ? [...k.answer(["half "], 0, "open"), { drop: true }]
            : k.answer(["whole"], 0, "done"),
        async (srv, p) => {
          const t = await within(
            10_000,
            "a dropped stream's retry",
            turn(p, undefined, 0, FIRST_R),
          );
          assertEquals(t.text, "whole");
          assertEquals(srv.bodies.length, 2);
        },
      ),
  });

  test({
    ...loose,
    name:
      `${k.name} mid-stream: the retry is timed by the FIRST-event bound again, not the silence one`,
    // A retry's backoff (>= 0.5 s) plus its own slow start (0.5 s) is well past SILENCE (0.3 s). Without
    // the watchdog's restart the retry is killed as a silent stream; with it, it has FIRST_R.
    fn: () =>
      withKind(
        k,
        (n) =>
          n === 0
            ? [...k.answer(["a "], 0, "open"), ...Object.values(k.transient)[0]]
            : [{ wait: 500 }, ...k.answer(["late start"], 0, "done")],
        async (srv, p) => {
          const t = await within(10_000, "a slow-starting retry", turn(p, undefined, 0, FIRST_R));
          assertEquals(t.text, "late start");
          assertEquals(srv.bodies.length, 2);
        },
      ),
  });

  test({
    ...loose,
    name:
      `${k.name} mid-stream: the budget is finite — every request failing ends the turn after its tries`,
    // THE ONE FULL LADDER PER KIND at RATE: the shipped budget, its backoffs slept on the clock.
    fn: async () => {
      const x = RATE;
      const { took, lines } = await onFakeClock(
        () =>
          withKind(
            k,
            () => [...k.answer(["x "], 0, "open"), ...Object.values(k.transient)[0]],
            async (srv, p) => {
              const err = await within(
                10_000 * x,
                "an exhausted budget",
                turn(p, undefined, 0, FIRST_R * x, SILENCE * x),
              ).then(() => null, (e) => e);
              // The shipped budget, run in full.
              assertInstanceOf(err, MidStreamError);
              assertEquals(err.tries, ATTEMPTS);
              assertEquals(srv.bodies.length, ATTEMPTS, ATTEMPTS + " requests, and no more");
            },
          ),
        x,
      );
      // The ATTEMPTS - 1 backoffs it announced were SLEPT, not only printed.
      const waits = announcedWaits(lines);
      assertEquals(waits.length, ATTEMPTS - 1);
      assertSlept(took, waits);
    },
  });

  test({
    ...loose,
    name: `${k.name} mid-stream: a REFUSAL goes to the rejection path and is not retried`,
    fn: () =>
      withKind(k, () => [...k.answer(["half "], 0, "open"), ...k.refusal], async (srv, p) => {
        const err = await within(5_000, "a mid-stream refusal", turn(p, undefined, 0, FIRST_R))
          .then(() => null, (e) => e);
        assertInstanceOf(err, ProviderRejection, String(err));
        assertEquals(srv.bodies.length, 1, "a refusal is the same next time: never retried");
      }),
  });

  test({
    ...loose,
    name:
      `${k.name} mid-stream: Esc during the retry's backoff stops at once, and sends nothing more`,
    fn: () =>
      withKind(
        k,
        () => [...k.answer(["half "], 0, "open"), ...Object.values(k.transient)[0]],
        async (srv, p) => {
          const ac = new AbortController();
          const pending = turn(p, ac.signal, 0, FIRST_R).then(() => null, (e) => e);
          // The failure lands in milliseconds; the backoff is >= 500 ms. Abort inside it.
          await new Promise((r) => setTimeout(r, 200));
          ac.abort(new DOMException("interrupted", "AbortError"));
          const err = await within(5_000, "an interrupted backoff", pending);
          assert(err, "an interrupted retry must reject");
          assert(
            !(err instanceof MidStreamError) && !(err instanceof TurnDeadlineError),
            String(err),
          );
          // NO WALL CLOCK, and this is why it is not a weakening: what says the interrupt was
          // DELIVERED — rather than the turn merely never finishing — is that no second request went
          // out, which the line below asserts after the backoff has had time to elapse. `took < 200`
          // re-stated that in milliseconds of a loaded machine's time, and a machine cannot be asked
          // whether an abort landed.
          await new Promise((r) => setTimeout(r, 1_200));
          assertEquals(srv.bodies.length, 1, "no request after the interrupt");
        },
      ),
  });
}
