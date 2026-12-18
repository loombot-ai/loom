/**
 * A LONG THROTTLE IS RIDDEN OUT, A DEAD ATTEMPT IS STILL CUT — against the real AWS SDK and loom's own Anthropic
 * client, through local servers that refuse with a throttle N times before answering.
 *
 * Batch runs under a shared quota were throttled for minutes, and loom gave up after its old ladder (10 attempts,
 * about 48 s) or, sooner, when the first-event watchdog — which timed the whole call, retries included — read the
 * retries as a stall. What is pinned:
 *
 *   - a throttle longer than the old ladder (12 refusals > the old 9 retries) is retried to an answer, with no
 *     watchdog firing although the ladder takes many first-event bounds (Bedrock and Anthropic);
 *   - the bound is PER ATTEMPT: an attempt that hangs after the throttle is still cut one bound after it began;
 *   - the AWS SDK's retry quota (a per-client token bucket) does not starve consecutive throttled calls.
 *
 * The backoff runs at test speed through `backoffClock.scale`; the attempt counts and the cap are the shipped ones.
 */
import { assert, assertEquals, assertInstanceOf, assertStringIncludes } from "@std/assert";
import {
  ATTEMPTS,
  backoffClock,
  TurnDeadlineError,
  withTurnDeadline,
} from "../loom/providers/retry.ts";
import { BedrockProvider, H2AwareRetryStrategy } from "../loom/providers/bedrock.ts";
import { AnthropicProvider } from "../loom/providers/anthropic.ts";
import type { Provider } from "../loom/providers/types.ts";
import { fakeAnthropicStream, fakeBedrockStream, type Step } from "./fixtures/fake_streams.ts";
import { awsTarget } from "./fixtures/fake_rejecting_providers.ts";

/** Test-speed first-event bound: far shorter than the scaled ladder below, so a whole-call clock would fire. */
const FIRST = 1_000;
/** 60 s -> 0.6 s: a 12-refusal ladder takes ~3-5 s, i.e. several FIRST bounds. */
const SCALE = 0.01;
/** More refusals than the OLD ladder had retries (10 attempts = 9 retries). */
const THROTTLES = 12;

const loose = { sanitizeOps: false, sanitizeResources: false };

/** Run `fn` with the backoff at test speed and stderr captured. */
async function fast<T>(
  fn: () => Promise<T>,
  scale = SCALE,
): Promise<{ value: T; lines: string[] }> {
  const was = backoffClock.scale;
  backoffClock.scale = scale;
  const lines: string[] = [];
  const orig = console.error;
  console.error = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
  try {
    return { value: await fn(), lines };
  } finally {
    console.error = orig;
    backoffClock.scale = was;
  }
}

/** One turn through the agent's own wrapper: the first-event bound at FIRST, no deadline retry. */
function turn(p: Provider, signal?: AbortSignal) {
  return withTurnDeadline(
    (s, onWire, onEvent, onRestart, onRefused) =>
      p.generate([{ role: "user", content: [{ type: "text", text: "hi" }] }], [], {
        signal: s,
        onWire,
        onEvent,
        onRestart,
        onRefused,
      }),
    { ms: FIRST, silenceMs: FIRST, label: "the model", retries: 0, signal },
  );
}

const converseAnswer = (text: string): Step[] => [
  { messageStart: { role: "assistant" } },
  { contentBlockDelta: { contentBlockIndex: 0, delta: { text } } },
  { contentBlockStop: { contentBlockIndex: 0 } },
  { messageStop: { stopReason: "end_turn" } },
  {
    metadata: {
      usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
      metrics: { latencyMs: 1 },
    },
  },
];

const bedrockProvider = (url: string) =>
  new BedrockProvider("us.anthropic.claude-opus-5", 64, undefined, 1, true, awsTarget(url));

const THROTTLED = {
  status: 429,
  type: "ThrottlingException",
  message: "Too many tokens, please wait before trying again.",
};

Deno.test({
  ...loose,
  name:
    "bedrock: a throttle longer than the old ladder is retried to an answer, and no watchdog fires",
  fn: async () => {
    const srv = await fakeBedrockStream((n) =>
      n < THROTTLES ? THROTTLED : converseAnswer("made it")
    );
    try {
      const t0 = Date.now();
      const { value, lines } = await fast(() => turn(bedrockProvider(srv.url)));
      const took = Date.now() - t0;
      assertEquals(value.text, "made it");
      assertEquals(srv.bodies.length, THROTTLES + 1);
      assert(
        took > 2 * FIRST,
        `the ladder outlasted several first-event bounds (${took} ms), which is the point`,
      );
      assertEquals(lines.filter((l) => l.includes("failed — attempt")).length, THROTTLES);
      assert(
        !lines.some((l) => l.includes("did not respond")),
        "no watchdog fired: " + lines.join("\n"),
      );
    } finally {
      await srv.close();
    }
  },
});

Deno.test({
  ...loose,
  name:
    "bedrock: the first-event bound is PER ATTEMPT — an attempt that hangs after a throttle is cut one bound later",
  fn: async () => {
    const started: number[] = [];
    const srv = await fakeBedrockStream((
      n,
    ) => (started.push(Date.now()), n < 3 ? THROTTLED : [{ hang: true }]));
    try {
      const { value: err } = await fast(() =>
        turn(bedrockProvider(srv.url)).then(() => null, (e) => e)
      );
      assertInstanceOf(err, TurnDeadlineError);
      assertEquals(srv.bodies.length, 4, "the hanging attempt was the fourth request");
      // The hang began when the fourth request started; the deadline came one FIRST after that, not after a
      // whole-call budget and not never.
      const hangStart = started[3];
      const firedAfter = Date.now() - hangStart;
      assert(
        firedAfter >= FIRST - 50 && firedAfter < FIRST + 700,
        `cut ${firedAfter} ms after the attempt began`,
      );
    } finally {
      await srv.close();
    }
  },
});

Deno.test({
  ...loose,
  name: "bedrock: the SDK's retry quota does not starve consecutive throttled calls on one client",
  fn: async () => {
    // Each call is refused 14 times (a full ladder's worth of retries) and then answered. The SDK's bucket holds
    // 500 tokens, costs 5-10 a retry and refunds one retry's cost on success: unmanaged, it runs dry by the
    // fourth such call, which then fails after 11 retries.
    const PER_CALL = ATTEMPTS - 1;
    const srv = await fakeBedrockStream((n) =>
      n % (PER_CALL + 1) < PER_CALL
        ? {
          status: 503,
          type: "ServiceUnavailableException",
          message: "Bedrock is unable to process your request.",
        }
        : converseAnswer("ok " + n)
    );
    const p = bedrockProvider(srv.url);
    try {
      for (let call = 1; call <= 6; call++) {
        const { value, lines } = await fast(
          () => turn(p).then((v) => v.text, (e) => "FAILED: " + String(e).slice(0, 80)),
          0.002,
        );
        const retried = lines.filter((l) => l.includes("failed — attempt")).length;
        assertStringIncludes(value, "ok", `call ${call} after ${retried} retries`);
      }
      assertEquals(srv.bodies.length, 6 * (PER_CALL + 1));
    } finally {
      await srv.close();
    }
  },
});

Deno.test("bedrock: the retry strategy holds NO capacity - a thousand throttled calls with no success are each retried in full", async () => {
  // THE QUOTA TEST ABOVE, WITHOUT ITS FLOOR. It pins six calls; a bucket big enough for six would pass it. Here
  // no call ever succeeds (`recordSuccess` is never called, so nothing is refunded), and every one of 1000 calls
  // still gets its full ladder: ATTEMPTS - 1 retries, then a refusal for the attempt count alone. Any hidden
  // bucket - the SDK's is 500 tokens at 5 a retry, gone after 100 retries - refuses early. And the state the
  // strategy carries is exactly the label of the last failure and the attempt ceiling.
  const strategy = new H2AwareRetryStrategy(ATTEMPTS);
  const throttled = { errorType: "THROTTLING" as const };
  const scale = backoffClock.scale;
  const quiet = console.error;
  backoffClock.scale = 0;
  console.error = () => {};
  try {
    for (let call = 0; call < 1000; call++) {
      let token = await strategy.acquireInitialRetryToken("call-" + call);
      for (let retry = 1; retry < ATTEMPTS; retry++) {
        token = await strategy.refreshRetryTokenForRetry(token, throttled);
        assertEquals(token.getRetryCount(), retry, `call ${call}, retry ${retry}`);
      }
      const refused = await strategy.refreshRetryTokenForRetry(token, throttled).then(
        () => false,
        () => true,
      );
      assert(refused, `call ${call}: the attempt after the ladder must be refused`);
    }
  } finally {
    backoffClock.scale = scale;
    console.error = quiet;
  }
  assertEquals(Object.keys(strategy).sort(), ["lastFailure", "maxAttempts"]);
});

Deno.test({
  ...loose,
  name:
    "anthropic: a throttle longer than the old ladder is retried to an answer, and no watchdog fires",
  fn: async () => {
    const answer: Step[] = [
      {
        type: "message_start",
        message: {
          id: "m",
          role: "assistant",
          content: [],
          usage: { input_tokens: 1, output_tokens: 0 },
        },
      },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "made it" } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } },
      { type: "message_stop" },
    ];
    const srv = fakeAnthropicStream((n) =>
      n < THROTTLES
        ? {
          status: 429,
          type: "rate_limit_error",
          message: "Number of request tokens has exceeded your rate limit",
        }
        : answer
    );
    try {
      const p = new AnthropicProvider("claude-test", {
        baseUrl: srv.url,
        apiKey: "k",
        maxTokens: 64,
      });
      const t0 = Date.now();
      const { value, lines } = await fast(() => turn(p));
      const took = Date.now() - t0;
      assertEquals(value.text, "made it");
      assertEquals(srv.bodies.length, THROTTLES + 1);
      assert(took > 2 * FIRST, `the ladder outlasted several first-event bounds (${took} ms)`);
      assert(!lines.some((l) => l.includes("did not respond")), "no watchdog fired");
    } finally {
      await srv.close();
    }
  },
});

Deno.test({
  ...loose,
  name:
    "anthropic: an attempt that hangs after a throttle is still cut one first-event bound after it began",
  fn: async () => {
    const started: number[] = [];
    const srv = fakeAnthropicStream((n) => (
      started.push(Date.now()),
        n < 3 ? { status: 529, type: "overloaded_error", message: "Overloaded" } : [{ hang: true }]
    ));
    try {
      const p = new AnthropicProvider("claude-test", {
        baseUrl: srv.url,
        apiKey: "k",
        maxTokens: 64,
      });
      const { value: err } = await fast(() => turn(p).then(() => null, (e) => e));
      assertInstanceOf(err, TurnDeadlineError);
      assertEquals(srv.bodies.length, 4);
      const firedAfter = Date.now() - started[3];
      assert(
        firedAfter >= FIRST - 50 && firedAfter < FIRST + 700,
        `cut ${firedAfter} ms after the attempt began`,
      );
    } finally {
      await srv.close();
    }
  },
});

/**
 * Esc DURING A SCHEDULED WAIT ends the turn at once, on every provider. The AWS SDK sleeps out a retry with a timer no
 * signal reaches, so before the fix an abort waited out the whole delay (now up to a minute). The abort stays an abort:
 * not a deadline, not retried.
 */
for (
  const [name, serve, provider, scale] of [
    [
      "bedrock",
      () => fakeBedrockStream(() => THROTTLED),
      (url: string) => bedrockProvider(url),
      10, // step 1 (1-2 s) -> a first wait of 10-20 s
    ],
    [
      "anthropic",
      () =>
        fakeAnthropicStream(() => ({
          status: 429,
          type: "rate_limit_error",
          message: "Number of request tokens has exceeded your rate limit",
        })),
      (url: string) =>
        new AnthropicProvider("claude-test", { baseUrl: url, apiKey: "k", maxTokens: 64 }),
      20, // step 0 (0.5-1 s) -> a first wait of 10-20 s
    ],
  ] as const
) {
  Deno.test({
    ...loose,
    name:
      `${name}: Esc during a long scheduled retry wait ends the turn within a second, as an abort`,
    fn: async () => {
      const srv = await serve();
      try {
        const ac = new AbortController();
        setTimeout(() => ac.abort(new DOMException("interrupted by the user", "AbortError")), 200);
        const t0 = Date.now();
        const { value: err } = await fast(
          () => turn(provider(srv.url), ac.signal).then(() => null, (e) => e),
          scale,
        );
        const took = Date.now() - t0;
        assert(err instanceof Error && err.name === "AbortError", `an abort, not ${err}`);
        assert(!(err instanceof TurnDeadlineError));
        assert(took < 1_200, `the turn ended ${took} ms after it began, the abort at 200 ms`);
        assertEquals(srv.bodies.length, 1, "nothing was sent after the abort");
      } finally {
        await srv.close();
      }
    },
  });
}
