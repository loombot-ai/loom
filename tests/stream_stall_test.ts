/**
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
import { assert, assertEquals, assertInstanceOf, assertStringIncludes } from "@std/assert";
import { DEFAULT_MAX_CONTEXT, Rollout } from "../loom/worker/rollout.ts";
import { ttlFloor } from "./rollout_fixtures.ts";
import { FakeTime } from "@std/testing/time";
import {
  ATTEMPTS,
  MidStreamError,
  StreamSilenceError,
  TurnDeadlineError,
  withTurnDeadline,
} from "../loom/providers/retry.ts";
import { BedrockProvider } from "../loom/providers/bedrock.ts";
import { OpenAIProvider } from "../loom/providers/openai.ts";
import { AnthropicProvider } from "../loom/providers/anthropic.ts";
import { ProviderRejection } from "../loom/providers/rejection.ts";
import type { Provider } from "../loom/providers/types.ts";
import {
  anthropicAnswer,
  fakeAnthropicStream,
  fakeBedrockStream,
  fakeOpenAIStream,
  type Step,
  type StreamServer,
} from "./fixtures/fake_streams.ts";
import { awsTarget, withFakeAws } from "./fixtures/fake_rejecting_providers.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/** Test-speed bounds. SILENCE is well under FIRST so the two are distinguishable by time and by class. */
const FIRST = 800;
const SILENCE = 300;

/** A hard ceiling on every case, naming the likely cause, so a mutant HANGS into a failure. */
async function within<T>(ms: number, what: string, p: Promise<T>): Promise<T> {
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

/** The `n` words of a slow but healthy answer; the caller spaces them out. */
function steady(n: number): string[] {
  return Array.from({ length: n }, (_, i) => "w" + i + " ");
}

// ── the two protocols, behind one shape ──────────────────────────────────────────────────────────

interface Kind {
  name: string;
  /** Steps for a stream that starts, says `words` with `gap` ms between them, then ends — or HANGS. */
  answer(words: string[], gap: number, end: "done" | "hang" | "open"): Step[];
  /** A stream whose HTTP response starts but whose first event never comes. */
  silentStart(): Step[];
  serve(script: (n: number) => Step[]): StreamServer | Promise<StreamServer>;
  /** `tries`: requests a stream failing mid-answer gets in all (the providers' test seams). A kind with a
   * `ladder` has no such seam and ignores it. */
  provider(url: string, tries?: number): Provider;
  /** Set when the provider takes no mid-stream budget: OpenAI's is the SDK's own, `ATTEMPTS`, always. The
   * cases whose claim IS the budget then run that shipped ladder on a fake clock (`onLadder`) and expect
   * this many requests where the other kinds expect the `tries` they were given. */
  ladder?: number;
  /** What a TRANSIENT mid-stream failure looks like on this wire, each measured or codec-encoded. */
  transient: Record<string, Step[]>;
  /** A mid-stream REFUSAL of the request, locating `messages.0.content.0`. */
  refusal: Step[];
  /** Run `fn` with the environment the provider needs pointed at the fake. */
  env<T>(url: string, fn: () => Promise<T>): Promise<T>;
}

const bedrock: Kind = {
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
  provider: (url, tries) =>
    new BedrockProvider(
      "us.anthropic.claude-opus-5",
      64,
      undefined,
      tries ?? 1,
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

const openai: Kind = {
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
  // No budget to give: the SDK's `maxRetries` and the mid-stream tries are both `ATTEMPTS`, as shipped.
  provider: (url) => new OpenAIProvider("m", url, "k", 0.7),
  ladder: ATTEMPTS,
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

const anthropic: Kind = {
  name: "anthropic",
  answer: (words, gap, end) => anthropicAnswer(words, gap, end),
  // The response has started (headers, 200) and not one event follows — not even `message_start`.
  silentStart: () => [{ hang: true }],
  serve: (script) => fakeAnthropicStream((n) => script(n)),
  // `attempts: 1`: the pre-stream retry loop is not what is under test here (`anthropic_test.ts`).
  provider: (url, tries) =>
    new AnthropicProvider("claude-test", {
      baseUrl: url,
      apiKey: "k",
      maxTokens: 64,
      attempts: 1,
      midStreamTries: tries ?? 1,
    }),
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
function turn(
  p: Provider,
  signal?: AbortSignal,
  retries?: number,
  ms = FIRST,
  silenceMs = SILENCE,
) {
  return withTurnDeadline(
    (s, onWire, onEvent, onRestart, onRefused) =>
      p.generate([{ role: "user", content: [{ type: "text", text: "hi" }] }], [], {
        signal: s,
        onWire,
        onEvent,
        onRestart,
        onRefused,
      }),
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

async function withKind<T>(
  k: Kind,
  script: (n: number) => Step[],
  fn: (srv: StreamServer, p: Provider) => Promise<T>,
  tries?: number,
) {
  const srv = await k.serve(script);
  try {
    return await k.env(srv.url, () => fn(srv, k.provider(srv.url, tries)));
  } finally {
    await srv.close();
  }
}

// The AWS SDK's HTTP handler pools keep-alive sockets it owns and we cannot close; each server is shut
// down in `finally`, which is the part a test is responsible for.
const loose = { sanitizeOps: false, sanitizeResources: false };

for (const k of [bedrock, openai, anthropic]) {
  Deno.test({
    ...loose,
    name:
      `${k.name} stream: a slow but STEADY answer longer than the first-event bound is not killed`,
    fn: () =>
      withKind(k, () => k.answer(steady(12), 150, "done"), async (srv, p) => {
        const t0 = Date.now();
        const t = await within(15_000, "a steady stream", turn(p));
        const took = Date.now() - t0;
        assertEquals(t.text, steady(12).join(""));
        // The property: it outlived the bound a total-time clock would have killed it at — twice over.
        assert(
          took > 2 * FIRST,
          `took ${took}ms, which does not outlast the ${FIRST}ms first-event bound`,
        );
        assertEquals(srv.bodies.length, 1, "nothing was retried");
      }),
  });

  Deno.test({
    ...loose,
    name: `${k.name} stream: SILENCE mid-answer is a StreamSilenceError after the silence bound`,
    fn: () =>
      withKind(k, () => k.answer(["half ", "an ", "answer "], 0, "hang"), async (srv, p) => {
        const t0 = Date.now();
        const err = await within(10_000, "a stream gone silent", turn(p, undefined, 0))
          .then(() => null, (e) => e);
        const took = Date.now() - t0;
        assertInstanceOf(err, StreamSilenceError);
        assertEquals(err.ms, SILENCE, "the bound that fired is the SILENCE bound");
        assert(err.events >= 3, `it saw the ${err.events} events that arrived`);
        // Fired by silence, not by the first-event clock: well before FIRST from the start.
        assert(took >= SILENCE * 0.9, `fired after ${took}ms, before the silence bound`);
        assert(took < FIRST, `fired after ${took}ms — that is the first-event bound, not silence`);
        assertEquals(srv.bodies.length, 1);
      }),
  });

  Deno.test({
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

  Deno.test({
    ...loose,
    name: `${k.name} stream: a first event that never comes is caught by the FIRST-event bound`,
    fn: () =>
      withKind(k, () => k.silentStart(), async (srv, p) => {
        const t0 = Date.now();
        const err = await within(10_000, "a stream that never starts", turn(p, undefined, 0))
          .then(() => null, (e) => e);
        const took = Date.now() - t0;
        assertInstanceOf(err, TurnDeadlineError);
        assert(!(err instanceof StreamSilenceError), "no event arrived, so it is not a silence");
        assertEquals(err.ms, FIRST);
        // Not the silence bound armed from the start: that would have fired at SILENCE.
        assert(
          took >= FIRST * 0.9,
          `fired after ${took}ms, before the ${FIRST}ms first-event bound`,
        );
        assertEquals(srv.bodies.length, 1);
      }),
  });

  Deno.test({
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
        const pending = turn(p, ac.signal).then(() => null, (e) => e);
        await new Promise((r) => setTimeout(r, 350));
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
        await new Promise((r) => setTimeout(r, SILENCE + 100));
        assertEquals(srv.bodies.length, 1, "an interrupt is never retried");
      }),
  });
}

/**
 * THE WIRING, through the real agent loop. `agent.ts` is where `onEvent` is handed from the watchdog to
 * `generate`; without that one line a streamed answer is bounded by the first-event clock AS A WHOLE and
 * every long healthy answer dies at 120 s in production — while every provider-level test above still
 * passes. So: a steady answer that outlasts the loop's first-event bound, through `Rollout`.
 */
Deno.test({
  ...loose,
  name: "agent loop: a steady stream longer than the first-event bound completes the turn",
  fn: async () => {
    const words = steady(10);
    const srv = openai.serve(() => openai.answer(words, 150, "done")) as StreamServer;
    const workdir = await scratchDir("loom-stream-agent-");
    const rollout = new Rollout({
      maxContext: DEFAULT_MAX_CONTEXT,
      task: "probe",
      workdir,
      provider: openai.provider(srv.url),
      rolloutTtlSec: ttlFloor(30),
      firstEventMs: 500,
      silenceMs: 400,
      mode: "task",
    });
    try {
      const root = rollout.start();
      const by = Date.now() + 15_000;
      while (Date.now() < by && !root.lastHandoff) await new Promise((r) => setTimeout(r, 20));
      // A HANG IS A HANG. Falling out of that loop used to be read by the next line as a wrong answer —
      // "the handoff does not say late start" — about a turn that never handed anything off, which is a
      // claim the test cannot make and a reviewer cannot check. 15 s is a hang detector with ~15x the
      // room this turn needs, not a bound the product is being held to.
      assert(root.lastHandoff, "the turn never finished within 15s — the worker is " + root.status);
      assertStringIncludes(JSON.stringify(root.lastHandoff ?? {}), words.join("").trim());
      assertEquals(
        srv.bodies.length,
        1,
        "the 1.5 s answer was not cut off at the 500 ms bound and retried",
      );
    } finally {
      await rollout.close();
      await srv.close();
      await Deno.remove(workdir, { recursive: true }).catch(() => {});
    }
  },
});

// ── mid-stream failures: retried like the SDK retries a status, refused like a 400, stopped by Esc ──

/** Test-speed first-event bound for the retry cases: room for a backoff (0.5-1 s) plus a slow start. */
const FIRST_R = 3_000;

/** The fake clock's speed for a kind that runs its whole shipped ladder (`Kind.ladder`): 100 fake ms a
 * wall-clock ms, so ten requests and their backoffs (about a minute) replay in under a second, as in
 * `throttle_ladder_test.ts`. */
const RATE = 100;

/** Run a case with `x`, the factor its bounds are written in: 1 on the wall clock, or `RATE` under a
 * `FakeTime` advancing at `RATE` when the kind has a `ladder`. Every bound the case chooses (the ceiling,
 * first-event, silence) is multiplied by `x`, so it keeps its wall-clock room; what is compressed is the
 * ladder's backoff, a `setTimeout` like every other wait on the path. The local network stays real time. */
async function onLadder<T>(k: Kind, fn: (x: number) => Promise<T>): Promise<T> {
  if (!k.ladder) return await fn(1);
  const time = new FakeTime(undefined, { advanceRate: RATE });
  try {
    return await fn(RATE);
  } finally {
    time.restore();
  }
}

for (const k of [bedrock, openai, anthropic]) {
  // Every transient shape, classified through the REAL SDK. `tries: 1` so the classification surfaces
  // without a backoff: a transient one is a MidStreamError, and it names what the SDK threw. A kind with
  // a `ladder` cannot be given one try, so it runs the shipped ladder on the fake clock: a transient
  // failure is then retried every time, and the turn still ends in the MidStreamError, after them all.
  for (const [what, tail] of Object.entries(k.transient)) {
    Deno.test({
      ...loose,
      name: `${k.name} mid-stream: ${what} is TRANSIENT`,
      fn: () =>
        onLadder(
          k,
          (x) =>
            withKind(k, () => [...k.answer(["half "], 0, "open"), ...tail], async (srv, p) => {
              const err = await within(
                5_000 * x,
                what,
                turn(p, undefined, 0, FIRST_R * x, SILENCE * x),
              ).then(
                () => null,
                (e) => e,
              );
              assertInstanceOf(err, MidStreamError, String(err));
              assertEquals(err.tries, k.ladder ?? 1);
              assertEquals(srv.bodies.length, k.ladder ?? 1);
            }, 1),
        ),
    });
  }

  Deno.test({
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
        10,
      );
    },
  });

  Deno.test({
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
        10,
      ),
  });

  Deno.test({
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
        10,
      ),
  });

  Deno.test({
    ...loose,
    name:
      `${k.name} mid-stream: the budget is finite — every request failing ends the turn after its tries`,
    fn: () =>
      onLadder(k, (x) =>
        withKind(
          k,
          () => [...k.answer(["x "], 0, "open"), ...Object.values(k.transient)[0]],
          async (srv, p) => {
            const err = await within(
              10_000 * x,
              "an exhausted budget",
              turn(p, undefined, 0, FIRST_R * x, SILENCE * x),
            ).then(() => null, (e) => e);
            // The budget given (2), or for a kind with a `ladder` the shipped one, run in full.
            const budget = k.ladder ?? 2;
            assertInstanceOf(err, MidStreamError);
            assertEquals(err.tries, budget);
            assertEquals(srv.bodies.length, budget, budget + " requests, and no more");
          },
          2,
        )),
  });

  Deno.test({
    ...loose,
    name: `${k.name} mid-stream: a REFUSAL goes to the rejection path, located, and is not retried`,
    fn: () =>
      withKind(k, () => [...k.answer(["half "], 0, "open"), ...k.refusal], async (srv, p) => {
        const err = await within(5_000, "a mid-stream refusal", turn(p, undefined, 0, FIRST_R))
          .then(() => null, (e) => e);
        assertInstanceOf(err, ProviderRejection, String(err));
        assert(err.culprit !== undefined, "located, so the block can be quarantined");
        assertEquals(srv.bodies.length, 1, "a refusal is the same next time: never retried");
      }, 10),
  });

  Deno.test({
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
        10,
      ),
  });
}

Deno.test({
  ...loose,
  name:
    "bedrock: an error BEFORE the stream started is the SDK's to retry, never loom's mid-stream retry",
  // A modelled exception with a non-200 status the SDK does not retry (424, ModelStreamErrorException):
  // the NAME is on loom's transient list, so only the stream-start guard keeps loom from retrying it — and
  // for a 429/503 the SDK has already spent its ten attempts, so a second loop would be a hundred.
  fn: async () => {
    const srv = await fakeBedrockStream(() => ({
      status: 424,
      type: "ModelStreamErrorException",
      message: "failed dependency",
    }));
    try {
      const err = await withFakeAws(
        srv.url,
        () => turn(bedrock.provider(srv.url, 10), undefined, 0, FIRST_R).then(() => null, (e) => e),
      );
      assert(err && !(err instanceof MidStreamError), String(err));
      assertEquals(srv.bodies.length, 1, "one request: nothing retried it");
    } finally {
      await srv.close();
    }
  },
});

/**
 * A SERVICE THAT KEEPS REFUSING is named by the deadline, not blamed on the network or the model.
 *
 * The apex loombot session, 2026-09-28: "the request was sent and no answer came back (a slow model or a
 * lost connection)", twice, six minutes each. Replayed, every attempt was answered in seconds by a 503
 * `ServiceUnavailableException`, which the SDK retried silently until the first-event bound fired. Here
 * the fake refuses every request the same way, and the message must carry the refusal and its count.
 */
Deno.test({
  ...loose,
  name:
    "bedrock: a deadline after the SDK retried 503s names the refusal, not a slow model or the network",
  fn: async () => {
    const srv = await fakeBedrockStream(() => ({
      status: 503,
      type: "ServiceUnavailableException",
      message: "Bedrock is unable to process your request.",
    }));
    try {
      const err = await withFakeAws(
        srv.url,
        () => turn(bedrock.provider(srv.url, 10), undefined, 0, FIRST_R).then(() => null, (e) => e),
      );
      assert(err instanceof TurnDeadlineError, String(err));
      assert(srv.bodies.length >= 2, `the SDK retried: ${srv.bodies.length} requests`);
      assertStringIncludes(err.message, "ServiceUnavailableException, HTTP 503");
      assertStringIncludes(err.message, `refused ${srv.bodies.length} attempts`);
      assert(!err.message.includes("no answer came back"), err.message);
      assert(!err.message.includes("a slow model or a lost connection"), err.message);
    } finally {
      await srv.close();
    }
  },
});

/**
 * THE onRestart WIRING, through the real agent loop — `agent.ts` hands the watchdog's restart to
 * `generate`, and without it a mid-stream retry's backoff is timed by the SILENCE bound: the watchdog
 * fires, and the turn survives only because the OUTER deadline retry happens to start it again. So the
 * witness is the number of fired deadlines (the provider's `discardClient`, which the loop calls on every
 * one), not the outcome — the outcome is the same either way.
 */
Deno.test({
  ...loose,
  name: "agent loop: a mid-stream retry is timed by the first-event bound, so no deadline fires",
  fn: async () => {
    const srv = openai.serve((n) =>
      n === 0
        ? [...openai.answer(["a "], 0, "open"), ...Object.values(openai.transient)[0]]
        : [{ wait: 400 }, ...openai.answer(["late start"], 0, "done")]
    ) as StreamServer;
    const inner = openai.provider(srv.url, 10);
    let deadlines = 0;
    const provider: Provider = {
      attachmentLimits: inner.attachmentLimits,
      generate: (m, t, o) => inner.generate(m, t, o),
      discardClient: () => void deadlines++,
    };
    const workdir = await scratchDir("loom-stream-restart-");
    const rollout = new Rollout({
      maxContext: DEFAULT_MAX_CONTEXT,
      task: "probe",
      workdir,
      provider,
      rolloutTtlSec: ttlFloor(30),
      firstEventMs: FIRST_R,
      silenceMs: 300,
      mode: "task",
    });
    try {
      const root = rollout.start();
      const by = Date.now() + 15_000;
      while (Date.now() < by && !root.lastHandoff) await new Promise((r) => setTimeout(r, 20));
      // A HANG IS A HANG. Falling out of that loop used to be read by the next line as a wrong answer —
      // "the handoff does not say late start" — about a turn that never handed anything off, which is a
      // claim the test cannot make and a reviewer cannot check. 15 s is a hang detector with ~15x the
      // room this turn needs, not a bound the product is being held to.
      assert(root.lastHandoff, "the turn never finished within 15s — the worker is " + root.status);
      assertStringIncludes(JSON.stringify(root.lastHandoff ?? {}), "late start");
      assertEquals(
        deadlines,
        0,
        "the retry's backoff and slow start were not mistaken for a stall",
      );
      assertEquals(srv.bodies.length, 2);
    } finally {
      await rollout.close();
      await srv.close();
      await Deno.remove(workdir, { recursive: true }).catch(() => {});
    }
  },
});

/**
 * THE onRefused WIRING, through the real agent loop: `agent.ts` hands the watchdog's refusal counter to
 * `generate`. Without it the provider has nowhere to report a 503 and the turn fails with the old
 * "no answer came back (a slow model or a lost connection)" — the apex symptom.
 */
Deno.test({
  ...loose,
  name: "agent loop: a refusal the provider reports reaches the deadline message",
  fn: async () => {
    const provider: Provider = {
      attachmentLimits: openai.provider("http://127.0.0.1:1", 1).attachmentLimits,
      generate: (_m, _t, o) => {
        o?.onWire?.();
        o?.onRefused?.("ServiceUnavailableException, HTTP 503");
        return new Promise((_, reject) =>
          o?.signal?.addEventListener("abort", () => reject(o.signal!.reason), { once: true })
        );
      },
    };
    const workdir = await scratchDir("loom-stream-refused-");
    const rollout = new Rollout({
      maxContext: DEFAULT_MAX_CONTEXT,
      task: "probe",
      workdir,
      provider,
      rolloutTtlSec: ttlFloor(30),
      firstEventMs: 200,
      silenceMs: 200,
      mode: "task",
    });
    try {
      const root = rollout.start();
      const by = Date.now() + 15_000;
      while (Date.now() < by && !root.lastHandoff) await new Promise((r) => setTimeout(r, 20));
      // A HANG IS A HANG. Falling out of that loop used to be read by the next line as a wrong answer —
      // "the handoff does not say late start" — about a turn that never handed anything off, which is a
      // claim the test cannot make and a reviewer cannot check. 15 s is a hang detector with ~15x the
      // room this turn needs, not a bound the product is being held to.
      assert(root.lastHandoff, "the turn never finished within 15s — the worker is " + root.status);
      const said = JSON.stringify(root.lastHandoff ?? {});
      assertStringIncludes(said, "refused the one attempt");
      assertStringIncludes(said, "ServiceUnavailableException, HTTP 503");
    } finally {
      await rollout.close();
      await Deno.remove(workdir, { recursive: true }).catch(() => {});
    }
  },
});

/**
 * THE SDK'S OWN RETRY LINE names the failure too. It used to read "bedrock failed — attempt 2/10", ten times a
 * turn during the apex 503s, with nothing to say the service was refusing. MUTANT: the strategy not recording
 * `lastFailure` -> the line reads "bedrock failed" and this fails.
 */
Deno.test({
  ...loose,
  name:
    "bedrock: each SDK retry line names the error it is retrying (ServiceUnavailableException, HTTP 503)",
  fn: async () => {
    const srv = await fakeBedrockStream(() => ({
      status: 503,
      type: "ServiceUnavailableException",
      message: "Bedrock is unable to process your request.",
    }));
    const lines: string[] = [];
    const orig = console.error;
    console.error = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
    try {
      await withFakeAws(
        srv.url,
        () => turn(bedrock.provider(srv.url, 10), undefined, 0, FIRST_R).then(() => null, (e) => e),
      );
    } finally {
      console.error = orig;
      await srv.close();
    }
    const retries = lines.filter((l) => l.includes("failed — attempt"));
    assert(
      retries.length >= 1,
      "the SDK retried and said so: " + JSON.stringify(lines.slice(0, 5)),
    );
    for (const l of retries) {
      assertStringIncludes(l, "bedrock (ServiceUnavailableException, HTTP 503) failed — attempt");
    }
  },
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
