import { assert, assertEquals } from "@std/assert";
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

Deno.test("retry: the strategy RETRIES a dead H2 stream that Smithy would have given up on", async () => {
  // End to end through the real Smithy machinery: build the strategy bedrock.ts builds, hand it the
  // error the transport throws, and check a retry token comes back rather than a refusal.
  //
  // This is the fix's actual claim. `isDeadHttp2Stream` being right proves nothing on its own — the
  // classification has to reach the decision, and that decision lives in the SDK.
  // The BARE specifier, resolved through `deno.json` — the same import `bedrock.ts` uses. This test
  // asserts on the behaviour of the SDK version loom actually ships with, so naming a version here at
  // all would let the two drift apart silently: the test would keep passing against a version nothing
  // uses. It was `npm:@smithy/util-retry@4`, which was closer but still a second place a version was
  // written (and added a duplicate lockfile entry, the visible symptom). `no-import-prefix` is the
  // lint rule that says so, and it is right.
  const { ConfiguredRetryStrategy } = await import("@smithy/util-retry");
  const { isDeadHttp2Stream } = await import("../loom/providers/retry.ts");

  // The same override bedrock.ts installs, re-declared here so the test exercises the MECHANISM
  // without constructing a Bedrock client (which would resolve a region and credentials).
  class H2Aware extends ConfiguredRetryStrategy {
    // deno-lint-ignore no-explicit-any
    override refreshRetryTokenForRetry(token: any, errorInfo: any) {
      if (errorInfo.errorType === "CLIENT_ERROR" && isDeadHttp2Stream(errorInfo.error)) {
        errorInfo = { ...errorInfo, errorType: "TRANSIENT" };
      }
      return super.refreshRetryTokenForRetry(token, errorInfo);
    }
  }

  // Cast because `RetryErrorInfo.error` is typed `SdkError` (`$metadata`, `$response`, ...) while the
  // H2 transport throws a PLAIN Error with none of it — which is precisely why Smithy cannot classify
  // it and why this fix exists. Faking an SdkError here would test a shape that never occurs.
  // deno-lint-ignore no-explicit-any
  const goaway = new Error("Unexpected error: http2 request did not get a response") as any;
  const scope = "test";

  // BASELINE: the unmodified strategy, which is what shipped before this fix. A CLIENT_ERROR is
  // refused, and that refusal is the lost turn.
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

  // AND THE FIX: the same error, the same classification, now retried.
  const ours = new H2Aware(10, () => 1);
  const token = await ours.refreshRetryTokenForRetry(
    await ours.acquireInitialRetryToken(scope),
    { error: goaway, errorType: "CLIENT_ERROR" },
  );
  assert(token, "the dead-stream error must now yield a retry token");
  assertEquals(token.getRetryCount(), 1);

  // And a REAL client error is still refused — the override must not have opened the floodgates.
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

Deno.test("retry: bedrock.ts is actually WIRED to the H2-aware strategy", async () => {
  // The mutant this exists for: reverting bedrock.ts to a stock `ConfiguredRetryStrategy` left every
  // other test in this file green, because they re-declare the subclass locally and never touch the
  // wiring. A fix unreachable from production is not a fix.
  //
  // A SOURCE assertion, which needs justifying. The client is built inside a private method
  // (`#bedrock`), its config resolves region and credentials, and `BedrockProvider` takes no injected
  // client — so there is no way to observe the real strategy without either credentials or adding a
  // seam to production for a test's benefit. Between a test that cannot run in CI and a crude one that
  // catches the regression, the crude one wins. What the strategy DOES is covered behaviourally above;
  // this only pins that bedrock.ts still reaches for it.
  const src = await Deno.readTextFile(new URL("../loom/providers/bedrock.ts", import.meta.url));
  assert(
    // Two steps since the retry line names its failure (the delay callback reads the strategy's `lastFailure`):
    // `const strategy = new H2AwareRetryStrategy(...)`, then `retryStrategy: strategy`. The behavioural witness
    // of the same wiring is stream_stall_bedrock_test's "each SDK retry line names the error", through the real provider.
    /const strategy[^=]*=\s*new H2AwareRetryStrategy\(/.test(src) &&
      /retryStrategy:\s*strategy\b/.test(src),
    "bedrock.ts no longer installs H2AwareRetryStrategy — a dead H2 stream is fatal again",
  );
  assert(
    /class H2AwareRetryStrategy extends ConfiguredRetryStrategy/.test(src),
    "H2AwareRetryStrategy must still extend ConfiguredRetryStrategy, or it loses loom's backoff",
  );
  assert(
    /isDeadHttp2Stream\(errorInfo\.error\)/.test(src),
    "the override must consult isDeadHttp2Stream",
  );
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
