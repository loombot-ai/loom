/**
 * A CREDENTIAL CHAIN THAT FAILS ONCE DOES NOT END THE TURN. The AWS SDK resolves credentials in its
 * `serialize` step (`httpAuthSchemeMiddleware`), BEFORE its retry middleware, so a chain that fails —
 * `CredentialsProviderError: Could not load credentials from any providers`, e.g. while a
 * `credential_process` or an SSO cache is being refreshed — is never retried by the SDK's own ladder.
 * Without a round of its own the turn ended on the first one, and an agent with nobody to say "continue"
 * (a sub-agent, a watcher) sat idle.
 *
 * Real SDK, real `BedrockProvider`, a local `node:http2` fake Bedrock; the credentials function is the
 * client's own config seam and throws the SDK's own error class. Turns run as `worker/agent.ts` runs them
 * (`withTurnDeadline`, the client dropped whenever a round ends), on a fake clock.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { CredentialsProviderError } from "@smithy/core/config";
import { onFakeClock, RATE } from "./fixtures/fake_clock.ts";
import { TURN_RETRIES, withTurnDeadline } from "../loom/providers/retry.ts";
import { BedrockProvider } from "../loom/providers/bedrock.ts";
import { fakeBedrockStream, type Step } from "./fixtures/fake_streams.ts";

const FIRST = 3_000 * RATE;
const loose = { sanitizeOps: false, sanitizeResources: false };

const answer = (text: string): Step[] => [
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

/** A provider whose credential chain fails its first `failures` resolutions, then yields fake keys. */
function provider(url: string, failures: number) {
  const seen = { resolutions: 0 };
  const p = new BedrockProvider("us.anthropic.claude-opus-5", 64, true, {
    endpoint: url,
    region: "us-west-2",
    credentials: () => {
      if (seen.resolutions++ < failures) {
        return Promise.reject(
          new CredentialsProviderError("Could not load credentials from any providers", {
            tryNextLink: false,
          }),
        );
      }
      return Promise.resolve({ accessKeyId: "AKIAFAKE", secretAccessKey: "fake" });
    },
  });
  const turn = (signal?: AbortSignal) =>
    withTurnDeadline(
      (signal, onWire, onEvent, onRestart, onRefused) =>
        p.generate([{ role: "user", content: [{ type: "text", text: "hi" }] }], [], {
          signal,
          onWire,
          onEvent,
          onRestart,
          onRefused,
        }),
      {
        ms: FIRST,
        silenceMs: FIRST,
        label: "the model",
        signal,
        onDeadline: () => p.discardClient?.(),
      },
    );
  return { turn, seen };
}

Deno.test({
  ...loose,
  name: "credentials: a chain that fails once is retried on a fresh client, and the turn completes",
  fn: async () => {
    const srv = await fakeBedrockStream(() => answer("made it"));
    try {
      const { turn, seen } = provider(srv.url, 1);
      const { value, lines } = await onFakeClock(() => turn());
      assertEquals(value.text, "made it");
      assertEquals(seen.resolutions, 2);
      assertEquals(srv.bodies.length, 1, "nothing reached the wire until credentials resolved");
      assert(
        lines.some((l) => l.includes("CredentialsProviderError")),
        "the retry is announced, naming the failure:\n" + lines.join("\n"),
      );
    } finally {
      await srv.close();
    }
  },
});

Deno.test({
  ...loose,
  name:
    "credentials: a chain that never recovers ends the turn, bounded, saying it was credentials",
  fn: async () => {
    const srv = await fakeBedrockStream(() => answer("unreachable"));
    try {
      const { turn, seen } = provider(srv.url, Infinity);
      const { value: err } = await onFakeClock(() => turn().then(() => null, (e: Error) => e));
      assert(err, "the turn must fail");
      assertEquals(seen.resolutions, TURN_RETRIES + 1);
      assertEquals(srv.bodies.length, 0);
      // The SDK's own error, whole: its message is the one that says what to fix.
      assert(err instanceof CredentialsProviderError, `expected the SDK's error, got ${err.name}`);
      assertStringIncludes(err.message, "Could not load credentials from any providers");
    } finally {
      await srv.close();
    }
  },
});

Deno.test({
  ...loose,
  name:
    "credentials: an interrupt during the wait between rounds ends the turn at once, with no retry",
  fn: async () => {
    const srv = await fakeBedrockStream(() => answer("unreachable"));
    try {
      const { turn, seen } = provider(srv.url, Infinity);
      const abort = new AbortController();
      // On a frozen clock no backoff ends by itself, so the turn is parked in the first wait when the
      // interrupt lands.
      const { value: err } = await onFakeClock(async () => {
        const p = turn(abort.signal).then(() => null, (e: Error) => e);
        // The wait has begun when `backoffMs` has announced it (it prints, then the sleep starts).
        let waiting = false;
        const print = console.error;
        console.error = (...a: unknown[]) => {
          if (String(a[0]).includes("retrying in")) waiting = true;
          print(...a);
        };
        for (let i = 0; !waiting && i < 100_000; i++) await Promise.resolve();
        console.error = print;
        assert(waiting, "the turn never reached the wait between rounds");
        abort.abort(new DOMException("interrupted", "AbortError"));
        return await p;
      }, 0);
      assert(err, "the turn must fail");
      assertEquals(err.name, "AbortError");
      assertEquals(seen.resolutions, 1, "no round after the interrupt");
    } finally {
      await srv.close();
    }
  },
});
