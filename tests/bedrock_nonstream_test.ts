/**
 * BEDROCK WITHOUT `InvokeModelWithResponseStream` — the fallback, and the line it must not cross.
 *
 * `bedrock:InvokeModel` and `bedrock:InvokeModelWithResponseStream` are separate IAM actions, and a role
 * can hold only the first (measured 2026-09-29 against a credential helper holding only `InvokeModel`:
 * `Converse` answered, `ConverseStream` was denied on every model). Before this,
 * such a role could not run loom at all — the provider streamed unconditionally, so every turn died on an
 * `AccessDeniedException` that named an IAM action nobody reading the rollout would connect to a
 * transport choice.
 *
 * What is asserted here:
 *
 *   1. FORCED non-streamed produces the same `AssistantTurn` as the streamed path, and takes `/converse`.
 *   2. DISCOVERED: a denied stream falls back inside the SAME call — one turn, no error out — and the
 *      recorded routes show `/converse-stream` then `/converse`.
 *   3. It LATCHES: the next turn sends one request, straight to `/converse`. The refusal is a policy, so
 *      re-probing would spend a round trip per turn to be told the same thing.
 *   4. `streamingFields` are NOT sent on a non-streamed request. They change the wire framing of a stream
 *      there is no longer any stream to observe, and `thinking.display` additionally changes what the
 *      model RETURNS (summarised reasoning where a plain call returns ""), which would move the turn.
 *   5. **The guard**: any OTHER `AccessDeniedException` still fails. `InvokeModel` denied, a model not
 *      enabled, a resource policy on the inference profile — none is fixed by dropping to `/converse`,
 *      and falling back on them would replace one clear error with two confusing ones.
 *
 * The bound that moves with the transport is `retry.ts`'s (`NONSTREAM_TURN_MS` vs `SILENCE_MS`) and is
 * tested there; this file tests the transport choice.
 */
import { assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { BedrockProvider, parseTurn, streamActionDenied } from "../loom/providers/bedrock.ts";
import { converseEvents, fakeBedrockStream, type Json } from "./fixtures/fake_streams.ts";
import { withFakeAws } from "./fixtures/fake_rejecting_providers.ts";

const MODEL = "us.anthropic.claude-opus-5";

/** One scripted non-streamed body, served as JSON on `/converse` and as events on `/converse-stream`. */
const RES: Json = {
  output: {
    message: {
      role: "assistant",
      content: [{ text: 'Hello — ünïcode, "quotes", and\nnewlines.' }],
    },
  },
  stopReason: "end_turn",
  usage: {
    inputTokens: 7,
    outputTokens: 23,
    totalTokens: 10840,
    cacheReadInputTokens: 10810,
    cacheWriteInputTokens: 512,
  },
  metrics: { latencyMs: 1413 },
};

/** The refusal the service sends, verbatim in shape and wording, when the role lacks the action. */
const DENIED = {
  status: 403,
  type: "AccessDeniedException",
  message: "User: arn:aws:sts::123456789012:assumed-role/example-role/example-session is not " +
    "authorized to perform: bedrock:InvokeModelWithResponseStream on resource: " +
    `arn:aws:bedrock:us-west-2:123456789012:inference-profile/${MODEL} because no identity-based ` +
    "policy allows the bedrock:InvokeModelWithResponseStream action",
};

const MSGS = [{ role: "user" as const, content: 'Hello — ünïcode, "quotes", and\nnewlines.' }];

Deno.test("non-streamed generate returns the streamed turn, via /converse", async () => {
  const srv = await fakeBedrockStream(() => converseEvents(RES, 3), () => RES);
  try {
    await withFakeAws(srv.url, async () => {
      // `stream: false` — the constructor seam, so this path is exercised without faking a 403.
      const provider = new BedrockProvider(MODEL, 64, undefined, 1, false);
      assertEquals(provider.streams, false);
      const turn = await provider.generate(MSGS, []);
      assertEquals(turn, parseTurn(RES, 64));
      assertEquals(srv.paths.map((p) => p.split("/").pop()), ["converse"]);
    });
  } finally {
    await srv.close();
  }
});

Deno.test("a denied stream falls back inside the same call", async () => {
  // Request 0 is the stream attempt and is refused; request 1 is the fallback. Keyed on the request
  // INDEX because the script does not see the path, and the fallback sends exactly one more request.
  const srv = await fakeBedrockStream(
    (n) => (n === 0 ? DENIED : converseEvents(RES, 3)),
    () => RES,
  );
  try {
    await withFakeAws(srv.url, async () => {
      const provider = new BedrockProvider(MODEL, 64, undefined, 1);
      assertEquals(provider.streams, true, "starts out streaming");
      const turn = await provider.generate(MSGS, []);
      // The turn survived: the caller sees an answer, not the IAM error.
      assertEquals(turn, parseTurn(RES, 64));
      assertEquals(srv.paths.map((p) => p.split("/").pop()), ["converse-stream", "converse"]);
      assertEquals(provider.streams, false, "and the provider now says it does not stream");
    });
  } finally {
    await srv.close();
  }
});

Deno.test("the fallback latches: later turns do not retry the stream", async () => {
  const srv = await fakeBedrockStream(
    (n) => (n === 0 ? DENIED : converseEvents(RES, 3)),
    () => RES,
  );
  try {
    await withFakeAws(srv.url, async () => {
      const provider = new BedrockProvider(MODEL, 64, undefined, 1);
      await provider.generate(MSGS, []);
      await provider.generate(MSGS, []);
      // Three requests in all, not four: the second turn never attempts the stream again.
      assertEquals(
        srv.paths.map((p) => p.split("/").pop()),
        ["converse-stream", "converse", "converse"],
      );
    });
  } finally {
    await srv.close();
  }
});

Deno.test("streamingFields are not sent on a non-streamed request", async () => {
  const srv = await fakeBedrockStream(
    (n) => (n === 0 ? DENIED : converseEvents(RES, 3)),
    () => RES,
  );
  try {
    await withFakeAws(srv.url, async () => {
      const provider = new BedrockProvider(MODEL, 64, undefined, 1);
      await provider.generate(MSGS, []);
      const [streamed, fellBack] = srv.bodies;
      // The streamed attempt asks for them — Opus 5 gets both the beta tag and adaptive thinking.
      assertStringIncludes(
        JSON.stringify(streamed.additionalModelRequestFields ?? {}),
        "fine-grained-tool-streaming",
      );
      // The fallback asks for neither, so the body is the one a plain `Converse` caller would send.
      assertEquals(fellBack.additionalModelRequestFields, undefined);
    });
  } finally {
    await srv.close();
  }
});

Deno.test("an unrelated AccessDenied is NOT a fallback signal", async () => {
  const cases: Record<string, string> = {
    // The OTHER action. `InvokeModel` is a substring of `InvokeModelWithResponseStream`, so a loose
    // match would read this as "drop to /converse" — and /converse is exactly what is denied.
    "InvokeModel denied":
      "User: arn:aws:sts::1:assumed-role/r/u is not authorized to perform: bedrock:InvokeModel on " +
      "resource: x because no identity-based policy allows the bedrock:InvokeModel action",
    "model not enabled":
      "You don't have access to the model with the specified model ID. Request access in the console.",
  };
  for (const [name, message] of Object.entries(cases)) {
    const srv = await fakeBedrockStream(() => ({
      status: 403,
      type: "AccessDeniedException",
      message,
    }));
    try {
      await withFakeAws(srv.url, async () => {
        const provider = new BedrockProvider(MODEL, 64, undefined, 1);
        await assertRejects(() => provider.generate(MSGS, []), Error, undefined, name);
        // No second request, and the provider still believes it streams: nothing was "handled".
        assertEquals(srv.paths.length, 1, name);
        assertEquals(provider.streams, true, name);
      });
    } finally {
      await srv.close();
    }
  }
});

Deno.test("streamActionDenied keys on the action name, not the status", () => {
  const denied = (message: string) =>
    Object.assign(new Error(message), {
      name: "AccessDeniedException",
    });
  assertEquals(streamActionDenied(denied(DENIED.message)), true);
  // Case-insensitive: the action name is matched, not its exact casing.
  assertEquals(streamActionDenied(denied("bedrock:invokemodelwithresponsestream")), true);
  // The shorter action must not match, or the fallback would fire on the error it cannot fix.
  assertEquals(streamActionDenied(denied("not authorized: bedrock:InvokeModel")), false);
  // Right message, wrong exception: a throttle that happens to mention the action is not a policy.
  assertEquals(
    streamActionDenied(
      Object.assign(new Error(DENIED.message), { name: "ThrottlingException" }),
    ),
    false,
  );
  assertEquals(streamActionDenied(new Error("boom")), false);
  assertEquals(streamActionDenied(undefined), false);
});
