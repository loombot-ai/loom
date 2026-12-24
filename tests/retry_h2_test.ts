import { assert, assertEquals } from "@std/assert";
import { BedrockProvider } from "../loom/providers/bedrock.ts";
import { isDeadHttp2Stream } from "../loom/providers/retry.ts";

// The exact errors `@smithy/node-http-handler`'s H2 transport constructs when a stream produces no
// response (node-http2-handler.js, lines 128-162). Built here rather than imported because the SDK
// does not export them — and because these literals ARE the contract: if a future SDK reworded them,
// this file is what catches it.
const unfulfilledClose = () => new Error("Unexpected error: http2 request did not get a response");
const unfulfilledCloseDestroyed = () => {
  // The branch that already worked: `session.destroyed` was set, so the handler names it and Smithy's
  // own classifier calls it transient.
  const e = new Error("Unexpected error: http2 request did not get a response");
  e.name = "TimeoutError";
  return e;
};
const aborted = () =>
  new Error("HTTP/2 stream is abnormally aborted in mid-communication with result code 8.");
const frameError = () => new Error("Frame type id 1 in stream id 3 has failed with code 2.");

Deno.test("retry: the GOAWAY shape is recognised — a bare Error with nothing to key on", () => {
  // The bug this exists for. No name, no code, no `$retryable`, no `$metadata`: Smithy classifies it
  // CLIENT_ERROR and burns none of the ten attempts, so a reclaimed H2 session cost a whole turn.
  const e = unfulfilledClose();
  assertEquals(e.name, "Error", "the premise: the handler leaves this one unnamed");
  assert(isDeadHttp2Stream(e));
});

Deno.test("retry: the other two dead-stream messages are recognised too", () => {
  // Same handler, same "this stream produced no response" condition, equally unnamed.
  assert(isDeadHttp2Stream(aborted()), "abnormal abort");
  assert(isDeadHttp2Stream(frameError()), "frame error");
});

Deno.test("retry: the already-retryable branch is still matched", () => {
  // Harmless but worth pinning: when the handler DOES name it, we agree with Smithy rather than
  // disagreeing in the other direction.
  assert(isDeadHttp2Stream(unfulfilledCloseDestroyed()));
});

Deno.test("retry: a genuine client error is NOT swept up", () => {
  // The risk of matching on messages: retrying something that fails identically forever hides a real
  // fault behind ten attempts and 48 seconds. None of these may match.
  const notOurs = [
    new Error("The security token included in the request is invalid"),
    new Error("ValidationException: max_tokens must be positive"),
    new Error("Your account is not authorized to invoke this API operation"),
    new Error("An error occurred: http2 is enabled"),
    new Error(""),
    new Error("did not get a response"), // the phrase alone, without the http2 request context
  ];
  for (const e of notOurs) {
    assertEquals(isDeadHttp2Stream(e), false, e.message);
  }
});

Deno.test("retry: a non-Error is handled without throwing", () => {
  // A provider can reject with anything; a classifier that throws while classifying would turn a
  // retryable hiccup into a crash.
  for (
    const v of [undefined, null, "a string", 42, {}, {
      message: "http2 request did not get a response",
    }]
  ) {
    assertEquals(isDeadHttp2Stream(v), false, String(v));
  }
});

Deno.test("retry: the client bedrock.ts builds RETRIES a dead H2 stream that Smithy would have given up on", async () => {
  // Through the strategy the real provider installs, so this pins the wiring and the behaviour together:
  // `isDeadHttp2Stream` being right proves nothing unless the classification reaches the SDK's decision.
  // The bare specifier is the one `bedrock.ts` imports, so the baseline is the SDK version loom ships.
  const { ConfiguredRetryStrategy } = await import("@smithy/util-retry");
  const provider = new BedrockProvider("test-model", 16, false, {
    region: "us-west-2",
    credentials: () => Promise.resolve({ accessKeyId: "AKIDTEST", secretAccessKey: "test" }),
  });
  const client = await provider.bedrockClient();
  // deno-lint-ignore no-explicit-any
  const config = (client as any).config;
  const ours = typeof config.retryStrategy === "function"
    ? await config.retryStrategy()
    : config.retryStrategy;
  client.destroy();

  // A PLAIN Error, cast because `RetryErrorInfo.error` is typed `SdkError`: the H2 transport throws none
  // of `$metadata` or `$retryable`, which is why Smithy cannot classify it.
  // deno-lint-ignore no-explicit-any
  const goaway = new Error("Unexpected error: http2 request did not get a response") as any;
  const scope = "test";

  // BASELINE: the stock strategy refuses a CLIENT_ERROR, and that refusal is a lost turn.
  const plain = new ConfiguredRetryStrategy(10, () => 1);
  let plainRefused = false;
  try {
    await plain.refreshRetryTokenForRetry(
      await plain.acquireInitialRetryToken(scope),
      { error: goaway, errorType: "CLIENT_ERROR" },
    );
  } catch {
    plainRefused = true;
  }
  assert(plainRefused, "premise: stock Smithy refuses to retry this error");

  // The provider's strategy retries the same error with the same classification.
  const token = await ours.refreshRetryTokenForRetry(
    await ours.acquireInitialRetryToken(scope),
    { error: goaway, errorType: "CLIENT_ERROR" },
  );
  assert(token, "the dead-stream error must now yield a retry token");
  assertEquals(token.getRetryCount(), 1);

  // And a real client error is still refused.
  let stillRefuses = false;
  try {
    await ours.refreshRetryTokenForRetry(
      await ours.acquireInitialRetryToken(scope),
      // deno-lint-ignore no-explicit-any
      { error: new Error("ValidationException: bad input") as any, errorType: "CLIENT_ERROR" },
    );
  } catch {
    stillRefuses = true;
  }
  assert(stillRefuses, "a genuine client error must still fail fast");
});

Deno.test("h2: the GOAWAY refusal itself is transient", () => {
  // Reported live 2026-09-17: `[loom] provider error: New streams cannot be created after receiving a
  // GOAWAY` ended a turn in a real conversation. The predicate returned FALSE for it — verified before
  // fixing — so a routine connection recycle was classified as a client error and cost the turn, with all
  // ten retry attempts unused.
  //
  // It arrives from a different place than the cases above: Node raises it when `request()` is called on a
  // session whose peer has ALREADY sent GOAWAY, so it is thrown before a stream exists, where the others
  // are thrown when an existing stream dies. Same cause, same remedy.
  assert(
    isDeadHttp2Stream(new Error("New streams cannot be created after receiving a GOAWAY")),
    "the GOAWAY refusal must be retryable",
  );
  // The message as the SDK wraps it, since a wrapper prefix must not defeat the match.
  assert(
    isDeadHttp2Stream(
      new Error("Error: New streams cannot be created after receiving a GOAWAY"),
    ),
    "and still match when wrapped",
  );
  // And the boundary that matters: a real refusal is NOT transient, or a bad model id would be retried
  // ten times before telling anyone.
  assertEquals(
    isDeadHttp2Stream(new Error("Your account is not authorized to invoke this model")),
    false,
    "an authorization failure is fatal, not transient",
  );
});
