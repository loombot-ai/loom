/**
 * A BEDROCK PROVIDER IS TOLD WHERE TO POINT — no process environment involved.
 *
 * `BedrockProvider` used to call `resolveRegion()` and `awsCredentials()` itself, which made the PROCESS
 * the only lever over it. That was the odd one out in this repo: `OpenAIProvider` takes `baseUrl` and
 * `apiKey` as arguments and states the rule in its own comment — "a provider is given its key, never looks
 * for it" — and `AnthropicProvider` takes a `url`. The gap showed up verbatim in the stream-stall tests (`fixtures/stream_stall_cases.ts`),
 * where the two adapters sit in the same structure:
 *
 *     provider: (url,  tries) => new OpenAIProvider("m", url, "k", ...)   // the url goes in
 *     provider: (_url, tries) => new BedrockProvider(...)                 // nowhere to put it
 *
 * Two costs, neither test-only: one AWS identity per process (so a sub-agent or the compactor could be
 * handed a different `modelId` and nothing else — not a region, not an account), and tests that had to
 * mutate process-global `AWS_*`, which raced under `deno test --parallel`.
 *
 * So these tests deliberately DO NOT use `withFakeAws`. That is the point being asserted: the provider is
 * reachable by argument — except for the one test that proves it POSITIVELY, which borrows `withFakeAws`
 * to point the environment somewhere broken and shows the injected target still wins.
 *
 * There is deliberately no "an empty target still uses the process" test: every other Bedrock suite
 * constructs `new BedrockProvider(model, maxTokens)` with no target and passes, so the default path is
 * already asserted a few hundred times over. Adding one here would have meant clearing nine process-global
 * variables for a fact already covered, which is the trade this file exists to stop making.
 */
import { assertEquals } from "@std/assert";
import { BedrockProvider } from "../loom/providers/bedrock.ts";
import { withFakeAws } from "./fixtures/fake_rejecting_providers.ts";

/** The body a non-streamed `/converse` returns. These tests send `ConverseCommand`, not the stream. */
const OK = {
  output: { message: { role: "assistant", content: [{ text: "ok" }] } },
  stopReason: "end_turn",
  usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
  metrics: { latencyMs: 1 },
};

/** A local Bedrock that records what reached it. `ConverseCommand` only — these tests are about routing. */
function server() {
  const seen: { path: string; region: string; auth: string; body: unknown }[] = [];
  const s = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, async (req) => {
    const auth = req.headers.get("authorization") ?? "";
    seen.push({
      path: new URL(req.url).pathname,
      // SigV4 puts the signing region in the credential scope: `.../20260930/us-west-2/bedrock/aws4_request`.
      region: auth.match(/\/\d{8}\/([a-z0-9-]+)\/bedrock\//)?.[1] ?? "",
      auth,
      body: await req.json().catch(() => ({})),
    });
    return Response.json(OK);
  });
  return {
    seen,
    url: `http://127.0.0.1:${(s.addr as Deno.NetAddr).port}`,
    close: () => s.shutdown(),
  };
}

const MSGS = [{ role: "user" as const, content: "hi" }];
/** A credential PROVIDER — a function the client calls to sign — not a promise of keys. */
const CREDS = () => () => Promise.resolve({ accessKeyId: "AKIAINJECTED", secretAccessKey: "s" });

Deno.test("an injected endpoint, region and credentials are what the request uses", async () => {
  const srv = server();
  try {
    const provider = new BedrockProvider("test-model", 16, undefined, 1, false, {
      endpoint: srv.url,
      region: "eu-west-3",
      credentials: CREDS(),
    });
    const turn = await provider.generate(MSGS, []);
    assertEquals(turn.text, "ok", "the injected endpoint answered");
    assertEquals(srv.seen.length, 1);
    // Region reached the SIGNATURE, not just the client: it is in the SigV4 credential scope.
    assertEquals(srv.seen[0].region, "eu-west-3");
    // And the injected key signed it, so the standard chain was never consulted.
    assertEquals(srv.seen[0].auth.includes("AKIAINJECTED"), true, srv.seen[0].auth);
  } finally {
    await srv.close();
  }
});

Deno.test("an injected target beats the process environment", async () => {
  // The positive proof that nothing falls back to the process. `withFakeAws` is used for its LOCK and its
  // env at once: it points AWS_ENDPOINT_URL_BEDROCK_RUNTIME at a dead port and AWS_REGION at us-west-2,
  // both of which would break or mis-sign this call if they won. Going through the helper rather than
  // setting the variables here is the rule `tests/env_isolation_test.ts` asserts — one serialised window.
  const srv = server();
  try {
    await withFakeAws("http://127.0.0.1:1", async () => {
      const provider = new BedrockProvider("test-model", 16, undefined, 1, false, {
        endpoint: srv.url,
        region: "eu-west-3",
        credentials: CREDS(),
      });
      assertEquals(
        (await provider.generate(MSGS, [])).text,
        "ok",
        "the ARGUMENT's endpoint answered",
      );
      assertEquals(
        srv.seen[0].region,
        "eu-west-3",
        "the ARGUMENT's region signed it, not AWS_REGION",
      );
    });
  } finally {
    await srv.close();
  }
});

Deno.test("two providers in ONE process can point at different targets", async () => {
  // The deployment shape the missing seam made inexpressible: a root agent and its sub-agent are the same
  // process, so before this the second could differ only by `modelId`.
  const a = server();
  const b = server();
  try {
    const one = new BedrockProvider("model-a", 16, undefined, 1, false, {
      endpoint: a.url,
      region: "us-west-2",
      credentials: CREDS(),
    });
    const two = new BedrockProvider("model-b", 16, undefined, 1, false, {
      endpoint: b.url,
      region: "eu-central-1",
      credentials: CREDS(),
    });
    await Promise.all([one.generate(MSGS, []), two.generate(MSGS, [])]);
    assertEquals([a.seen.length, b.seen.length], [1, 1], "each went to its own endpoint");
    assertEquals(a.seen[0].region, "us-west-2");
    assertEquals(b.seen[0].region, "eu-central-1");
    // Concurrently, and with no lock: there is no shared state left to serialise.
    assertEquals(a.seen[0].path.includes("model-a"), true, a.seen[0].path);
    assertEquals(b.seen[0].path.includes("model-b"), true, b.seen[0].path);
  } finally {
    await a.close();
    await b.close();
  }
});
