/**
 * A stall is SILENCE, not total time — Bedrock `ConverseStream` through the real AWS SDK, plus the Bedrock-only cases.
 *
 * The cases and the three protocols are `fixtures/stream_stall_cases.ts`; see its header for what each case must
 * show. One file per provider so `deno test --parallel` runs them side by side.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { FakeTime } from "@std/testing/time";
import { MidStreamError, TurnDeadlineError } from "../loom/providers/retry.ts";
import { fakeBedrockStream } from "./fixtures/fake_streams.ts";
import { withFakeAws } from "./fixtures/fake_rejecting_providers.ts";
import { removeScratchAtEnd } from "./fixtures/scratch.ts";
import {
  bedrock,
  FIRST_R,
  loose,
  midStreamCases,
  streamCases,
  turn,
} from "./fixtures/stream_stall_cases.ts";

/** The SDK's ladder runs at its shipped lengths on a fake clock at `RATE` times the wall clock (`FakeTime`:
 * its retry sleep, the watchdog and the fake server's pauses are all `setTimeout`s). The network stays real, so
 * the first-event bound is given in fake time with the 3 s of wall clock it had (`FIRST_R * RATE`). */
const RATE = 100;
async function onFastClock<T>(fn: () => Promise<T>): Promise<T> {
  const time = new FakeTime(undefined, { advanceRate: RATE });
  try {
    return await fn();
  } finally {
    time.restore();
  }
}

// Registered HERE, so the suite's per-file timing files these cases under this file (`Register`).
streamCases(bedrock, (t) => Deno.test(t));
midStreamCases(bedrock, (t) => Deno.test(t));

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
 * `ServiceUnavailableException`, which the SDK retried silently until the first-event bound fired. The bound
 * is per request now, so a deadline after refusals is an attempt that then HANGS: here the fake refuses three
 * requests that way and never answers the fourth, and the message must carry the refusals and their count.
 */
Deno.test({
  ...loose,
  name:
    "bedrock: a deadline after the SDK retried 503s names the refusal, not a slow model or the network",
  fn: async () => {
    const srv = await fakeBedrockStream((n) =>
      n < 3
        ? {
          status: 503,
          type: "ServiceUnavailableException",
          message: "Bedrock is unable to process your request.",
        }
        : [{ hang: true }]
    );
    try {
      const err = await onFastClock(() =>
        withFakeAws(
          srv.url,
          () =>
            turn(bedrock.provider(srv.url, 10), undefined, 0, FIRST_R * RATE).then(
              () => null,
              (e) => e,
            ),
        )
      );
      assert(err instanceof TurnDeadlineError, String(err));
      assertEquals(srv.bodies.length, 4, `the SDK retried, then the fourth request hung`);
      assertStringIncludes(err.message, "ServiceUnavailableException, HTTP 503");
      assertStringIncludes(err.message, "refused 3 attempts");
      assert(!err.message.includes("no answer came back"), err.message);
      assert(!err.message.includes("a slow model or a lost connection"), err.message);
    } finally {
      await srv.close();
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
    // Three refusals, then an answer: the ladder is minutes long now, and only its lines are under test.
    const srv = await fakeBedrockStream((n) =>
      n < 3
        ? {
          status: 503,
          type: "ServiceUnavailableException",
          message: "Bedrock is unable to process your request.",
        }
        : bedrock.answer(["ok"], 0, "done")
    );
    const lines: string[] = [];
    const orig = console.error;
    console.error = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
    try {
      await onFastClock(() =>
        withFakeAws(
          srv.url,
          () =>
            turn(bedrock.provider(srv.url, 10), undefined, 0, FIRST_R * RATE).then(
              () => null,
              (e) => e,
            ),
        )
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
