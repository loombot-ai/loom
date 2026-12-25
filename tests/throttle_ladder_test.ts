/**
 * A THROTTLE IS RIDDEN OUT IN TWO LAYERS, BOTH CONFIGURATION — against the real SDKs (the AWS SDK over the
 * `node:http2` fake Bedrock or `h1Bedrock` over `#http=1.1`, the OpenAI SDK) and loom's own Anthropic client, through local servers that refuse
 * with a throttle N times before answering. What is pinned, per provider:
 *
 *   (a) throttles inside ONE ladder (`ATTEMPTS`) are retried by the SDK, inside one first-event window, and the
 *       outer loop never runs a round;
 *   (b) a throttle longer than one ladder is recovered by `withTurnDeadline`'s next round, on a fresh client;
 *   (c) a throttle past all five rounds (`TURN_RETRIES` + 1) ends the turn with a `ThrottledError` that says so;
 *   (d) a stream that goes SILENT mid-answer, a complete tool call already streamed, is discarded and the turn
 *       resent (a `StreamSilenceError` round, as before): the turn that comes back is the resent one, so the
 *       partial turn's tool call is never in it — and the agent runs tools only from the turn it is handed
 *       (`worker/agent.ts`: `turn = await call()`, then `turn.toolCalls`);
 *   (e) a 503 / `ServiceUnavailableException` gets two rounds, not five (`UNAVAILABLE_RETRIES`);
 *   and, Bedrock only, the SDK's per-client retry quota, once drained, costs one fast round and not the turn;
 *   a refusal the server said not to retry (`x-should-retry: false`, `insufficient_quota`) gets no round;
 *   and a server's `retry-after` of a minute (`RETRY_AFTER_MAX_MS`) is obeyed, the first-event bound ending a round
 *   that waits longer than it.
 *
 * Every wait runs on a FAKE CLOCK (`FakeTime`, `onFakeClock` at `RATE`): the AWS SDK's retry sleep, the OpenAI SDK's, loom's own
 * `backoffMs` waits, the watchdogs and the fake servers' pauses are all `setTimeout`s, so they run at the shipped
 * lengths, `RATE` times faster than the wall clock; only the local network is real time. Attempt counts and
 * waits are the shipped ones, the OpenAI SDK's own ladder included.
 */
import { assert, assertEquals, assertInstanceOf, assertStringIncludes } from "@std/assert";
import { onFakeClock, RATE } from "./fixtures/fake_clock.ts";
import {
  ATTEMPTS,
  FIRST_EVENT_MS,
  firstEventMs,
  MAX_DELAY_MS,
  MidStreamError,
  RETRY_AFTER_MAX_MS,
  throttled,
  ThrottledError,
  TURN_RETRIES,
  TurnDeadlineError,
  unavailable,
  withTurnDeadline,
} from "../loom/providers/retry.ts";
import { BedrockProvider } from "../loom/providers/bedrock.ts";
import { OpenAIProvider } from "../loom/providers/openai.ts";
import { AnthropicError, AnthropicProvider } from "../loom/providers/anthropic.ts";
import type { Provider } from "../loom/providers/types.ts";
import {
  anthropicAnswer,
  converseFrame,
  fakeAnthropicStream,
  fakeBedrockStream,
  fakeOpenAIStream,
  type Step,
  type StreamServer,
} from "./fixtures/fake_streams.ts";
import { awsTarget } from "./fixtures/fake_rejecting_providers.ts";
import http from "node:http";

/** Test first-event bound, on the fake clock: 300 s, 3 s of wall clock at `RATE` — the room the real local I/O
 * needs (the fake clock does not slow the network down, so a millisecond of it is `RATE` fake ones) — and a whole
 * ladder (62 s) fits inside it with room to spare. */
const FIRST = 3_000 * RATE;
const ROUNDS = TURN_RETRIES + 1;

const loose = { sanitizeOps: false, sanitizeResources: false };

/** The real `setTimeout`, taken before any `FakeTime` replaces it: a pause the fake clock does not own. */
const WALL_TIMEOUT = globalThis.setTimeout;

/** One turn as the agent runs it: the default rounds, the client dropped whenever a round ends. */
function turn(
  p: Provider,
  counts: { discards: number },
  signal?: AbortSignal,
  silenceMs = FIRST,
  ms = FIRST,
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
      onDeadline: () => {
        counts.discards++;
        p.discardClient?.();
      },
    },
  );
}

const rounds = (lines: string[]) =>
  lines.filter((l) => l.includes("throttled through the provider's own retries"));
const deadlines = (lines: string[]) => lines.filter((l) => l.includes("did not respond"));

// ── the three providers, behind one shape ──────────────────────────────────────────────────────────

interface Kind {
  name: string;
  /** Requests ONE ladder sends before the provider gives up. */
  ladder: number;
  /** "throttle" refuses with the provider's throttle (`status`), "unavailable" with its 503. */
  serve(
    script: (n: number) => "throttle" | "unavailable" | Step[],
  ): StreamServer | Promise<StreamServer>;
  provider(url: string): Provider;
  /** A healthy answer saying `text`. */
  answer(text: string): Step[];
  /** An answer that streams one COMPLETE tool call, then goes silent. */
  stalledToolCall(): Step[];
  /** The status the turn's `ThrottledError` carries. */
  status: number;
}

const converse = (text: string, end = true): Step[] => [
  { messageStart: { role: "assistant" } },
  { contentBlockDelta: { contentBlockIndex: 0, delta: { text } } },
  ...(end
    ? [
      { contentBlockStop: { contentBlockIndex: 0 } },
      { messageStop: { stopReason: "end_turn" } },
      {
        metadata: {
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
          metrics: { latencyMs: 1 },
        },
      },
    ]
    : []),
];

const bedrockProvider = (url: string) =>
  new BedrockProvider("us.anthropic.claude-opus-5", 64, true, awsTarget(url));

const bedrock: Kind = {
  name: "bedrock",
  ladder: ATTEMPTS,
  serve: (script) =>
    fakeBedrockStream((n) => {
      const s = script(n);
      return s === "throttle"
        ? {
          status: 429,
          type: "ThrottlingException",
          message: "Too many tokens, please wait before trying again.",
        }
        : s === "unavailable"
        ? {
          status: 503,
          type: "ServiceUnavailableException",
          message: "Bedrock is unable to process your request.",
        }
        : s;
    }),
  provider: bedrockProvider,
  answer: (text) => converse(text),
  stalledToolCall: () => [
    { messageStart: { role: "assistant" } },
    {
      contentBlockStart: {
        contentBlockIndex: 0,
        start: { toolUse: { toolUseId: "t1", name: "rm" } },
      },
    },
    { contentBlockDelta: { contentBlockIndex: 0, delta: { toolUse: { input: '{"path":"x"}' } } } },
    { contentBlockStop: { contentBlockIndex: 0 } },
    { hang: true },
  ],
  status: 429,
};

const chunk = (delta: Record<string, unknown>, finish: string | null = null) => ({
  id: "c1",
  object: "chat.completion.chunk",
  created: 0,
  model: "m",
  choices: [{ index: 0, delta, finish_reason: finish }],
});

const openai: Kind = {
  name: "openai",
  ladder: ATTEMPTS + 1, // the SDK's `maxRetries` is ATTEMPTS: a first request and ten retries
  serve: (script) =>
    fakeOpenAIStream((n) => {
      const s = script(n);
      return s === "throttle"
        ? { status: 429, message: "Rate limit reached for requests" }
        : s === "unavailable"
        ? { status: 503, message: "Service Unavailable" }
        : s;
    }),
  provider: (url) => new OpenAIProvider("m", url, "k"),
  answer: (text) => [
    chunk({ role: "assistant", content: "" }),
    chunk({ content: text }),
    chunk({}, "stop"),
  ],
  stalledToolCall: () => [
    chunk({
      role: "assistant",
      tool_calls: [{
        index: 0,
        id: "t1",
        type: "function",
        function: { name: "rm", arguments: '{"path":"x"}' },
      }],
    }),
    { hang: true },
  ],
  status: 429,
};

const anthropic: Kind = {
  name: "anthropic",
  ladder: ATTEMPTS,
  serve: (script) =>
    fakeAnthropicStream((n) => {
      const s = script(n);
      return s === "throttle"
        ? { status: 529, type: "overloaded_error", message: "Overloaded" }
        : s === "unavailable"
        ? { status: 503, type: "api_error", message: "Service Unavailable" }
        : s;
    }),
  provider: (url) =>
    new AnthropicProvider("claude-test", { baseUrl: url, apiKey: "k", maxTokens: 64 }),
  answer: (text) => anthropicAnswer([text]),
  stalledToolCall: () => [
    ...anthropicAnswer([], 0, "open").slice(0, 2), // message_start, ping
    {
      type: "content_block_start",
      index: 0,
      content_block: { type: "tool_use", id: "t1", name: "rm", input: {} },
    },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "input_json_delta", partial_json: '{"path":"x"}' },
    },
    { type: "content_block_stop", index: 0 },
    { hang: true },
  ],
  status: 529,
};

for (const k of [bedrock, openai, anthropic]) {
  Deno.test({
    ...loose,
    name:
      `${k.name}: (a) throttles inside one ladder are the SDK's — answered in one watchdog window, no round`,
    fn: async () => {
      const n = k.ladder - 1; // every retry one ladder has
      const srv = await k.serve((i) => i < n ? "throttle" : k.answer("made it"));
      const counts = { discards: 0 };
      try {
        const { value, lines, took } = await onFakeClock(() => turn(k.provider(srv.url), counts));
        assertEquals(value.text, "made it");
        assertEquals(srv.bodies.length, n + 1, "the ladder's own requests, and nothing more");
        assert(took < FIRST, `inside one first-event window: ${took} ms`);
        assertEquals(rounds(lines), [], "no outer round");
        assertEquals(deadlines(lines), [], "no watchdog fired");
        assertEquals(counts.discards, 0);
      } finally {
        await srv.close();
      }
    },
  });

  Deno.test({
    ...loose,
    name:
      `${k.name}: (b) a throttle longer than one ladder is recovered by the next round, on a fresh client`,
    fn: async () => {
      const n = k.ladder + 1; // one whole ladder refused, then one more
      const srv = await k.serve((i) => i < n ? "throttle" : k.answer("made it"));
      const counts = { discards: 0 };
      try {
        const { value, lines } = await onFakeClock(() => turn(k.provider(srv.url), counts));
        assertEquals(value.text, "made it");
        assertEquals(srv.bodies.length, n + 1);
        const r = rounds(lines);
        assertEquals(r.length, 1, lines.join("\n"));
        assertStringIncludes(r[0], `attempt 2/${ROUNDS}`);
        assertStringIncludes(r[0], "HTTP " + k.status);
        assertEquals(counts.discards, 1, "the client was dropped for the new round");
        assertEquals(deadlines(lines), []);
      } finally {
        await srv.close();
      }
    },
  });

  Deno.test({
    ...loose,
    name:
      `${k.name}: (c) a throttle past every round ends the turn with a ThrottledError that says so`,
    fn: async () => {
      const srv = await k.serve(() => "throttle");
      const counts = { discards: 0 };
      try {
        const { value: err, lines } = await onFakeClock(() =>
          turn(k.provider(srv.url), counts).then(() => null, (e) => e)
        );
        assertInstanceOf(err, ThrottledError);
        assertEquals(srv.bodies.length, ROUNDS * k.ladder, "five whole ladders, no more");
        assertEquals(rounds(lines).length, ROUNDS - 1);
        assertStringIncludes(err.message, `throttled after ${ROUNDS} rounds of retries`);
        assertStringIncludes(err.message, "HTTP " + k.status);
        assertStringIncludes(err.message, 'Say "continue" to retry it.');
        assertEquals(err.status, k.status, "usage.jsonl still files it by status");
        assert(throttled(err.cause), "the last refusal rides along as the cause");
      } finally {
        await srv.close();
      }
    },
  });

  Deno.test({
    ...loose,
    name:
      `${k.name}: (e) a 503 past one ladder gets ONE more round, not four — then a ThrottledError`,
    fn: async () => {
      const srv = await k.serve(() => "unavailable");
      const counts = { discards: 0 };
      try {
        const { value: err, lines } = await onFakeClock(() =>
          turn(k.provider(srv.url), counts).then(() => null, (e) => e)
        );
        assertInstanceOf(err, ThrottledError);
        // MUTANT: the 503 limit dropped — five ladders are sent, and this fails.
        assertEquals(srv.bodies.length, 2 * k.ladder, "two whole ladders, no more");
        assertEquals(rounds(lines).length, 1);
        assertStringIncludes(rounds(lines)[0], "attempt 2/2");
        assertStringIncludes(err.message, "throttled after 2 rounds of retries");
        assertEquals(err.status, 503);
        assertEquals(counts.discards, 2);
      } finally {
        await srv.close();
      }
    },
  });

  Deno.test({
    ...loose,
    name:
      `${k.name}: (d) a stream gone silent mid-answer is discarded and the turn resent — the partial tool call never returns`,
    fn: async () => {
      const srv = await k.serve((i) => i === 0 ? k.stalledToolCall() : k.answer("made it"));
      const counts = { discards: 0 };
      try {
        const { value, lines } = await onFakeClock(() =>
          turn(k.provider(srv.url), counts, undefined, 300 * RATE)
        );
        assertEquals(value.text, "made it", "the turn is the RESENT request's answer");
        assertEquals(value.toolCalls, [], "nothing of the partial turn — its tool call — is in it");
        assertEquals(srv.bodies.length, 2, "the stalled request, then one resend");
        assert(
          lines.some((l) =>
            l.includes("went silent mid-answer") && l.includes(`attempt 2/${ROUNDS}`)
          ),
          lines.join("\n"),
        );
        assertEquals(counts.discards, 1, "a fresh client for the resend, as for any round");
        assertEquals(rounds(lines), [], "a silence is a deadline round, not a throttle round");
      } finally {
        await srv.close();
      }
    },
  });
}

Deno.test("throttled(): a MidStreamError is never a throttle round — it has had withMidStreamRetry's own budget", () => {
  const inner = Object.assign(new Error("Too many tokens"), {
    name: "ThrottlingException",
    $metadata: { httpStatusCode: 429 },
  });
  assert(throttled(inner), "the same error at stream start IS a throttle");
  assert(!throttled(new MidStreamError("bedrock", inner, 10)));
  assert(!throttled(Object.assign(new Error("bad"), { status: 400 })), "a refusal is not");
  assert(!throttled(new DOMException("aborted", "AbortError")), "an abort is not");
});

Deno.test("throttled(): a refusal the server said not to retry is not a round; unavailable() is the 503 class", () => {
  // anthropic.ts throws its AnthropicError wrapped, as the cause.
  const said = (should?: boolean) =>
    new Error("anthropic: 429 rate_limit_error: slow down", {
      cause: new AnthropicError("rate_limit_error", "slow down", 429, undefined, should),
    });
  assert(throttled(said(undefined)), "a plain 429 is a throttle");
  assert(!throttled(said(false)), "x-should-retry: false is obeyed");
  // The OpenAI SDK's APIError: `status`, `headers`, `code`.
  const api = (code: string | null, headers: Record<string, string> = {}) =>
    Object.assign(new Error("429 You exceeded your current quota"), {
      status: 429,
      code,
      headers: new Headers(headers),
    });
  assert(throttled(api(null)), "a plain OpenAI 429 is a throttle");
  assert(!throttled(api("insufficient_quota")), "a billing state, not a rate window");
  assert(!throttled(api(null, { "x-should-retry": "false" })));
  assert(unavailable(Object.assign(new Error("x"), { $metadata: { httpStatusCode: 503 } })));
  assert(unavailable(Object.assign(new Error("x"), { name: "ServiceUnavailableException" })));
  assert(unavailable(new Error("w", { cause: new AnthropicError("api_error", "down", 503) })));
  assert(!unavailable(Object.assign(new Error("x"), { status: 429 })));
  assert(!unavailable(new Error("w", { cause: new AnthropicError("overloaded_error", "o", 529) })));
});

Deno.test({
  ...loose,
  name: "anthropic: a 429 with x-should-retry: false ends the turn at once — no ladder, no round",
  fn: async () => {
    const srv = await fakeAnthropicStream(() => ({
      status: 429,
      type: "rate_limit_error",
      message: "Number of request tokens has exceeded your daily rate limit",
      headers: { "x-should-retry": "false" },
    }));
    try {
      const counts = { discards: 0 };
      const { value: err, lines } = await onFakeClock(() =>
        turn(anthropic.provider(srv.url), counts).then(() => null, (e) => e)
      );
      assert(
        err instanceof Error && !(err instanceof ThrottledError),
        `the refusal itself, not ${err}`,
      );
      assertStringIncludes(String(err), "429 rate_limit_error");
      // MUTANT: throttled() ignoring x-should-retry — five rounds of one request each, and this fails.
      assertEquals(srv.bodies.length, 1);
      assertEquals(rounds(lines), []);
    } finally {
      await srv.close();
    }
  },
});

Deno.test({
  ...loose,
  name: "openai: insufficient_quota is a billing state — one ladder (the SDK's), no outer round",
  fn: async () => {
    const srv = fakeOpenAIStream(() => ({
      status: 429,
      message: "You exceeded your current quota, please check your plan and billing details.",
      code: "insufficient_quota",
    }));
    try {
      const counts = { discards: 0 };
      const { value: err, lines } = await onFakeClock(() =>
        turn(openai.provider(srv.url), counts).then(() => null, (e) => e)
      );
      assert(
        err instanceof Error && !(err instanceof ThrottledError),
        `the refusal itself, not ${err}`,
      );
      assertEquals(srv.bodies.length, openai.ladder, "the SDK's own ladder, and no round after it");
      assertEquals(rounds(lines), []);
    } finally {
      await srv.close();
    }
  },
});

/** A server that asks for a MINUTE on every 429 (`retry-after: 60`, the cap, `RETRY_AFTER_MAX_MS`), until a
 * round has ended. The wait is obeyed, so a ladder is no longer about a minute, and what ends the round
 * differs by who runs the ladder; either way the outer loop takes over and the next round succeeds. */
function minuteTurn(p: Provider, counts: { discards: number }) {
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
      // The bound the agent passes (`worker/agent.ts`), here from the environment.
      ms: firstEventMs(),
      silenceMs: FIRST,
      label: "the model",
      onDeadline: () => void counts.discards++,
    },
  );
}

async function withFirstEventMs<T>(ms: number, fn: () => Promise<T>): Promise<T> {
  const was = Deno.env.get("LOOM_FIRST_EVENT_MS");
  Deno.env.set("LOOM_FIRST_EVENT_MS", String(ms));
  try {
    return await fn();
  } finally {
    if (was === undefined) Deno.env.delete("LOOM_FIRST_EVENT_MS");
    else Deno.env.set("LOOM_FIRST_EVENT_MS", was);
  }
}

/** OpenAI: the SDK runs the ladder inside ONE request of ours, so the first-event bound spans it. The SDK
 * sleeps the 60 s (on the fake clock); a 30 s bound stands for the 120 s one, which is likewise shorter than
 * the ladder of minute waits (10 x 60 s), and ends the round. */
Deno.test({
  ...loose,
  name:
    "openai: a 60 s retry-after on every 429 is obeyed; the first-event bound ends the round and the next one succeeds",
  fn: async () => {
    assertEquals(RETRY_AFTER_MAX_MS, 60_000);
    const counts = { discards: 0 };
    const srv = await fakeOpenAIStream(() =>
      counts.discards > 0
        ? openai.answer("made it")
        : { status: 429, message: "Rate limit reached", headers: { "retry-after": "60" } }
    );
    try {
      const { value, lines, took } = await withFirstEventMs(
        30_000,
        () => onFakeClock(() => minuteTurn(openai.provider(srv.url), counts)),
      );
      assertEquals(value.text, "made it");
      // MUTANT: the 8 s cap back (`capRetryAfter`) — the SDK retries at 80 ms and sends a third request.
      assertEquals(
        lines.filter((l) => l.includes("no response within 30s")).length,
        1,
        lines.join("\n"),
      );
      assertEquals(rounds(lines), [], "a deadline round, not a throttle round");
      assertEquals(counts.discards, 1);
      assertEquals(
        srv.bodies.length,
        2,
        "one refused request (its 60 s wait cut), then the next round's answer",
      );
      assert(
        took < RETRY_AFTER_MAX_MS,
        `the round ended at the 30 s bound, inside the minute's wait; the turn took ${took} ms`,
      );
    } finally {
      await srv.close();
    }
  },
});

/** Anthropic: `anthropic.ts` runs the ladder itself and RE-ARMS the first-event bound for each request
 * (`onRestart`), so a wait shorter than the bound never trips it — and a minute is shorter than 120 s. At
 * the shipped numbers (the fake clock at 500x: 60 s -> 120 ms, 120 s -> 240 ms) every wait is obeyed, the ladder runs
 * to its end (nine minute waits, about nine minutes in production), the round ends as a THROTTLE round, and the
 * next round succeeds. Bounded: five rounds of it at most (`TURN_RETRIES`). */
Deno.test({
  ...loose,
  name:
    "anthropic: a 60 s retry-after on every 429 is obeyed for the whole ladder; the outer loop's next round succeeds",
  fn: async () => {
    assertEquals(RETRY_AFTER_MAX_MS, 60_000);
    const counts = { discards: 0 };
    const srv = await fakeAnthropicStream(() =>
      counts.discards > 0 ? anthropic.answer("made it") : {
        status: 429,
        type: "rate_limit_error",
        message: "slow down",
        headers: { "retry-after": "60" },
      }
    );
    try {
      const { value, lines } = await withFirstEventMs(
        FIRST_EVENT_MS,
        () => onFakeClock(() => minuteTurn(anthropic.provider(srv.url), counts), 500),
      );
      assertEquals(value.text, "made it");
      const waits = lines.filter((l) => l.includes("(the server's retry-after)"));
      // MUTANT: the 8 s cap back — "retrying in 0.0s" (16 ms), not the minute.
      assertEquals(waits.length, ATTEMPTS - 1, lines.join("\n"));
      assert(waits.every((l) => l.includes("retrying in 60.0s")), waits.join("\n"));
      assertEquals(rounds(lines).length, 1, "the ladder gave up: one throttle round");
      assertEquals(
        lines.filter((l) => l.includes("no response within")),
        [],
        "the bound never fired",
      );
      assertEquals(srv.bodies.length, ATTEMPTS + 1);
    } finally {
      await srv.close();
    }
  },
});

Deno.test({
  ...loose,
  name:
    "bedrock: a stall that FIRES the deadline is still a round of its own (TurnDeadlineError), as before",
  fn: async () => {
    const srv = await fakeBedrockStream((n) => n === 0 ? [{ hang: true }] : converse("made it"));
    const counts = { discards: 0 };
    try {
      const { value, lines } = await onFakeClock(() => turn(bedrockProvider(srv.url), counts));
      assertEquals(value.text, "made it");
      assertEquals(srv.bodies.length, 2);
      assertEquals(counts.discards, 1);
      assert(lines.some((l) => l.includes("stalled") && l.includes(`attempt 2/${ROUNDS}`)));
    } finally {
      await srv.close();
    }
  },
});

/** The slow turn's script: a word, a pause past the other turn's whole ladder, the rest. */
const slowAnswer: Step[] = [
  { messageStart: { role: "assistant" } },
  { contentBlockDelta: { contentBlockIndex: 0, delta: { text: "slow " } } },
  { wait: 1_500 * RATE },
  ...converse("answer").slice(1),
];
const THROTTLE = {
  status: 429,
  type: "ThrottlingException",
  message: "Too many tokens, please wait before trying again.",
};

/** A Bedrock over plain `node:http` (`#http=1.1`) with the same script shape as `fakeBedrockStream`. */
async function h1Bedrock(
  script: (body: string) => Step[] | typeof THROTTLE | Promise<typeof THROTTLE>,
) {
  const bodies: string[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Uint8Array[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", async () => {
      const body = new TextDecoder().decode(await new Blob(chunks as BlobPart[]).bytes());
      bodies.push(body);
      const answer = await script(body);
      try {
        if (!Array.isArray(answer)) {
          res.writeHead(answer.status, {
            "content-type": "application/json",
            "x-amzn-errortype": answer.type,
          });
          res.end(JSON.stringify({ message: answer.message }));
          return;
        }
        res.writeHead(200, { "content-type": "application/vnd.amazon.eventstream" });
        for (const step of answer) {
          if ("wait" in step) await new Promise((r) => setTimeout(r, step.wait as number));
          else res.write(converseFrame(step));
        }
        res.end();
      } catch {
        // the client went away: what the test is about, not a fault of the fake
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    bodies,
    url: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/**
 * ONE PROVIDER, TWO TURNS AT ONCE. One BedrockProvider serves every agent of a session on its spec
 * (`rollout.ts` `#providerFor`; a sub-agent naming no provider shares its parent's), so a sibling's healthy
 * stream can be on the very client a throttled turn's round discards. The slow turn streams a word, pauses
 * past the other turn's whole ladder, and finishes; the throttled turn needs one round, so one discard.
 *
 * Over HTTP/2 an event stream has an isolated session the client's `destroy()` never touches (smithy
 * `createIsolatedSession`, not pooled); over `#http=1.1` `destroy()` destroys the agent and every socket on
 * it, in use or not — so the 1.1 case is the one that kills the mutant.
 */
for (const transport of ["h2", "http1.1"] as const) {
  Deno.test({
    ...loose,
    name:
      `bedrock (${transport}): one provider, two turns at once — a throttle round's fresh client does not cut the other's stream`,
    fn: async () => {
      let throttles = 0;
      const script = (body: string) =>
        body.includes("slow-one")
          ? slowAnswer
          : throttles++ < ATTEMPTS + 1
          ? THROTTLE
          : converse("made it");
      const srv = transport === "h2"
        ? await fakeBedrockStream((_n, body) => script(JSON.stringify(body)))
        : await h1Bedrock(script);
      const sent = () => srv.bodies.map((b) => typeof b === "string" ? b : JSON.stringify(b));
      const p = new BedrockProvider("us.anthropic.claude-opus-5", 64, true, {
        ...awsTarget(srv.url),
        ...(transport === "http1.1" ? { http1: true } : {}),
      });
      const counts = { discards: 0 };
      const ask = (text: string) =>
        withTurnDeadline(
          (s, onWire, onEvent, onRestart, onRefused) =>
            p.generate([{ role: "user", content: [{ type: "text", text }] }], [], {
              signal: s,
              onWire,
              onEvent,
              onRestart,
              onRefused,
            }),
          {
            ms: FIRST,
            silenceMs: FIRST,
            label: "the model",
            onDeadline: () => {
              counts.discards++;
              p.discardClient?.();
            },
          },
        );
      try {
        const { value: [slow, throttled], lines } = await onFakeClock(async () => {
          const slow = ask("slow-one");
          // The slow turn's request is on the client before the throttled turn starts.
          while (sent().length === 0) await new Promise((r) => setTimeout(r, 5));
          return await Promise.all([slow, ask("throttled-one")]);
        });
        assertEquals(throttled.text, "made it");
        assertEquals(rounds(lines).length, 1, "the throttled turn took one round");
        assertEquals(counts.discards, 1);
        // MUTANT: discardClient() destroying the client while the slow stream is on it — over 1.1 that
        // stream dies and is resent, and this fails.
        assertEquals(slow.text, "slow answer");
        assertEquals(
          sent().filter((b) => b.includes("slow-one")).length,
          1,
          "the slow turn was sent once, never cut and resent",
        );
      } finally {
        await srv.close();
      }
    },
  });
}

Deno.test({
  ...loose,
  name: "bedrock: a drained SDK retry quota costs one fast round, never the turn",
  fn: async () => {
    // Every call is refused a whole ladder's retries (ATTEMPTS - 1) and then answered, on ONE reused client.
    // The SDK's bucket (500 tokens, 5 a throttle retry, the last retry's cost refunded on success) nets 40 a
    // call, so it runs dry around the thirteenth: that call's throttle is thrown without its ladder, and the
    // round that follows has a new client, so a new bucket. The call still answers.
    //
    // OVER `#http=1.1`: the bucket is the SDK's retry strategy, not the transport's, and these 160
    // ConverseStream requests (144 of them throttled) over HTTP/2 killed deno itself — measured on Linux,
    // deno 2.9.7, this test alone: 14 of 60 runs died (nghttp2's `find_stream_on_goaway_func` assertion, or
    // SIGSEGV); over 1.1, 0 of 60.
    //
    // NO WALL-CLOCK TIME REACHES THE DEADLINE: the clock is frozen and moves only by the waits the retries
    // announce (`onFakeClock` at `"announced"`), so the turn's own bound is all the room the ladders need. One throttle
    // is answered after a one-second WALL-CLOCK pause — nearly three times the deadline on a clock running
    // at 1000x, and the shape a loaded machine produced there: a second discard, no second round.
    const PER_CALL = ATTEMPTS - 1;
    const STALLED = 5; // the fifth request: call 1, mid-ladder
    let since = 0, seen = 0;
    const srv = await h1Bedrock(() => {
      seen++;
      if (since < PER_CALL) {
        since++;
        return seen === STALLED
          ? new Promise((r) => WALL_TIMEOUT(() => r(THROTTLE), 1_000))
          : THROTTLE;
      }
      since = 0;
      return converse("ok");
    });
    const p = new BedrockProvider("us.anthropic.claude-opus-5", 64, true, {
      ...awsTarget(srv.url),
      http1: true,
    });
    const counts = { discards: 0 };
    let roundsSeen = 0;
    try {
      for (let call = 1; call <= 16; call++) {
        const { value, lines } = await onFakeClock(() => turn(p, counts), "announced");
        assertEquals(value.text, "ok", `call ${call}`);
        roundsSeen += rounds(lines).length;
      }
      assertEquals(roundsSeen, 1, "the bucket drained once, and cost one round");
      assertEquals(counts.discards, 1);
      assertEquals(srv.bodies.length, 16 * (PER_CALL + 1), "no request was lost or added");
    } finally {
      await srv.close();
    }
  },
});

Deno.test("the shipped numbers: one ladder plus the slowest prefill fits the first-event bound; five ladders is ~5 min", () => {
  // The Bedrock SDK hands the delay hook steps 1..ATTEMPTS-1 (`ConfiguredRetryStrategy`); each is at most
  // 2 x 0.5 s x 2^step, capped at MAX_DELAY_MS. That is the longest ladder any provider here runs.
  let ladderMax = 0;
  for (let step = 1; step < ATTEMPTS; step++) {
    ladderMax += Math.min(1_000 * 2 ** step, MAX_DELAY_MS);
  }
  const SLOWEST_PREFILL_MS = 42_300; // 893k tokens, cold (`FIRST_EVENT_MS`)
  assertEquals(ladderMax, 62_000);
  assert(
    ladderMax + SLOWEST_PREFILL_MS < FIRST_EVENT_MS,
    `${ladderMax} + prefill < ${FIRST_EVENT_MS}`,
  );
  assertEquals(ROUNDS, 5);
  const total = ROUNDS * ladderMax;
  assert(total >= 4.5 * 60_000 && total <= 5.5 * 60_000, `five ladders: ${total} ms`);
});

/** Esc DURING A SCHEDULED WAIT ends the turn at once: the AWS SDK sleeps out a retry with a timer no signal
 * reaches. The abort stays an abort — not a deadline, not a throttle round. The fake clock is FROZEN, so the
 * first wait (and every watchdog) never ends by itself: only the abort, on a real 200 ms timer set before the
 * clock is faked, can end the turn. */
for (
  const [name, serve, provider] of [
    ["bedrock", () => bedrock.serve(() => "throttle"), bedrockProvider],
    ["anthropic", () => anthropic.serve(() => "throttle"), anthropic.provider],
  ] as const
) {
  Deno.test({
    ...loose,
    name: `${name}: Esc during a scheduled retry wait ends the turn, as an abort`,
    fn: async () => {
      const srv = await serve();
      try {
        const ac = new AbortController();
        setTimeout(() => ac.abort(new DOMException("interrupted by the user", "AbortError")), 200);
        // A HANG DETECTOR, not the criterion: nothing but the abort can end this turn, so a turn that stops
        // honouring it would hang the suite. Real like the abort's timer, so set before the clock is faked.
        const hung = Promise.withResolvers<never>();
        const hang = setTimeout(
          () => hung.reject(new Error("the abort did not end the turn")),
          30_000,
        );
        const counts = { discards: 0 };
        const { value: err, lines } = await onFakeClock(
          () =>
            Promise.race([
              turn(provider(srv.url), counts, ac.signal).then(() => null, (e) => e),
              hung.promise,
            ]),
          0,
        ).finally(() => clearTimeout(hang));
        assert(err instanceof Error && err.name === "AbortError", `an abort, not ${err}`);
        assert(!(err instanceof TurnDeadlineError) && !(err instanceof ThrottledError));
        assertEquals(srv.bodies.length, 1, "nothing was sent after the abort");
        assertEquals(rounds(lines), []);
      } finally {
        await srv.close();
      }
    },
  });
}
