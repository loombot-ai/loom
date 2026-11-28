/**
 * A BEDROCK SPEC THAT NAMES AN ENDPOINT MUST CALL THAT ENDPOINT.
 *
 * `bedrock:MODEL@URL` and `NAME:MODEL@URL` both LOOK like they name an endpoint, and until this file they
 * did not agree on what they meant. `fromEntry` split at the first `@` and handed the URL to `awsTarget`, so
 * an entry's spec was honoured; the BARE prefix took everything after `bedrock:` as the model id, so
 * `bedrock:MODEL@URL` sent `MODEL@URL` as a model id and - with no endpoint at all - resolved the region's
 * real AWS host. A spec that names an endpoint and silently calls somebody else's is the worst shape a
 * wrong target can take: the run looks like it worked.
 *
 * So every test here asserts on WHERE THE REQUEST WENT - a local stub that answers - and never on a private
 * field. The two routes are asserted SIDE BY SIDE, because the defect was two parsers for one syntax and a
 * fix that repaired only one of them would pass half of this file.
 *
 * THE WINDOW IS THE INSTRUMENT, not decoration. `withFakeAws` points `AWS_ENDPOINT_URL_BEDROCK_RUNTIME` at
 * the wall (`http://127.0.0.1:1`) and supplies fake credentials, so a spec whose `@URL` was dropped fails
 * to connect instead of reaching real AWS and billing somebody. That is also what makes the pre-fix
 * failure a REFUSED CONNECTION rather than a mystery - and why running this file does not need the
 * machine's `~/.aws`.
 */
import { assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { makeProvider, makeProviderFrom } from "../loom/providers/factory.ts";
import {
  clearProviderRegistry,
  type LoomConfig,
  registerProviders,
} from "../loom/providers/config.ts";
import { withFakeAws } from "./fixtures/fake_rejecting_providers.ts";
import { converseFrame } from "./fixtures/fake_streams.ts";
import { UsageError } from "../loom/usage_error.ts";

/**
 * A local Bedrock that records the path each request arrived on, and answers the way the service does.
 *
 * STREAMED, because `BedrockProvider` asks for `ConverseStream` by default (`stream: true`) and a plain
 * JSON body is then a "Truncated event message received" - a test that failed for its fixture rather than
 * for its subject. The frames are the ones `fixtures/fake_rejecting_providers.ts` measured.
 */
function stub() {
  const paths: string[] = [];
  const frames = [
    { messageStart: { role: "assistant" } },
    { contentBlockDelta: { contentBlockIndex: 0, delta: { text: "ok" } } },
    { contentBlockStop: { contentBlockIndex: 0 } },
    { messageStop: { stopReason: "end_turn" } },
    {
      metadata: {
        usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        metrics: { latencyMs: 1 },
      },
    },
  ].map(converseFrame);
  const s = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, async (req) => {
    await req.body?.cancel();
    paths.push(new URL(req.url).pathname);
    return new Response(new Blob(frames as BlobPart[]).stream(), {
      headers: { "content-type": "application/vnd.amazon.eventstream" },
    });
  });
  return {
    paths,
    url: `http://127.0.0.1:${(s.addr as Deno.NetAddr).port}`,
    close: () => s.shutdown(),
  };
}

const MSGS = [{ role: "user" as const, content: "hi" }];

Deno.test("bedrock:MODEL@URL calls THAT endpoint — the bare prefix honours its @URL", async () => {
  const srv = stub();
  try {
    await withFakeAws(null, async () => {
      const provider = await makeProvider(`bedrock:test-model@${srv.url}`);
      // The answer comes from the stub. Before the fix this rejected with a connection refused on
      // 127.0.0.1:1 - the wall - because the URL was swallowed into the model id and no endpoint was set.
      assertEquals((await provider.generate(MSGS, [])).text, "ok");
      assertEquals(srv.paths.length, 1, "the request reached the stub, once");
      // The MODEL half survived the split: the request names the model, not `MODEL@URL`.
      // The STREAMED path, because that is what the provider asks for by default.
      assertEquals(srv.paths[0], "/model/test-model/converse-stream");
    });
  } finally {
    await srv.close();
  }
});

Deno.test("NAME:MODEL@URL calls THAT endpoint — the entry path, the same assertion", async () => {
  // The twin. `fromEntry` already honoured the URL, and this pins it so the two parsers cannot drift back
  // apart: the day one of them stops splitting, one of these two goes red.
  const srv = stub();
  const config: LoomConfig = {
    providers: { awsbox: { protocol: "bedrock", region: "eu-west-3" } },
  };
  registerProviders(config);
  try {
    await withFakeAws(null, async () => {
      const provider = await makeProvider(`awsbox:test-model@${srv.url}`);
      assertEquals((await provider.generate(MSGS, [])).text, "ok");
      assertEquals(srv.paths.length, 1, "the request reached the stub, once");
      // The STREAMED path, because that is what the provider asks for by default.
      assertEquals(srv.paths[0], "/model/test-model/converse-stream");
    });
  } finally {
    clearProviderRegistry();
    await srv.close();
  }
});

Deno.test("an entry's own baseUrl is still the endpoint when the spec names none", async () => {
  // The other half of the pair, so the shared parse cannot be "fixed" by making the URL mandatory: a bare
  // `NAME:MODEL` keeps resolving through the entry, which is what `makeProviderFrom` is for.
  const srv = stub();
  try {
    await withFakeAws(null, async () => {
      const provider = await makeProviderFrom(
        { name: "awsbox", protocol: "bedrock", baseUrl: srv.url },
        "awsbox:test-model",
      );
      assertEquals((await provider.generate(MSGS, [])).text, "ok");
      // The STREAMED path, because that is what the provider asks for by default.
      assertEquals(srv.paths[0], "/model/test-model/converse-stream");
    });
  } finally {
    await srv.close();
  }
});

Deno.test("a bedrock model id that still holds an @ is REFUSED, naming the spec and the form", async () => {
  // Two `@`s BEFORE the URL means the person meant something this syntax cannot say - a model id is sent,
  // so a wrong one is a request to the wrong model at somebody's expense. Note the ASYMMETRY, which is the
  // rule: `bedrock:m@http://h/a@b` is FINE (the URL's own `@`), `bedrock:a@b@http://h` is not (the model
  // half holds one). An `@` with nothing after it is refused as half a pair, as it is for every protocol.
  for (const spec of ["bedrock:a@b@http://127.0.0.1:9", "bedrock:a@b@c", "bedrock:test-model@"]) {
    const e = await assertRejects(() => makeProvider(spec), UsageError);
    assertStringIncludes(e.message, spec, "the message must quote the spec that was typed");
    assertStringIncludes(e.message, "bedrock:MODEL_ID@URL", "and the form that is accepted");
  }
});

Deno.test("a URL with credentials in it is NOT a double @ — the split takes the first", async () => {
  // The other side of the refusal above: `https://user:pw@host/v1` holds an `@` and is perfectly legal,
  // which is why the split takes the FIRST one and why the double-`@` test looks at what the URL half
  // looks like rather than merely counting.
  const srv = stub();
  try {
    const withCreds = srv.url.replace("http://", "http://user:pw@");
    await withFakeAws(null, async () => {
      const provider = await makeProvider(`bedrock:test-model@${withCreds}`);
      assertEquals((await provider.generate(MSGS, [])).text, "ok");
      assertEquals(srv.paths[0], "/model/test-model/converse-stream");
    });
  } finally {
    await srv.close();
  }
});

Deno.test("the ambient AWS endpoint is untouched: a bare bedrock:MODEL still resolves it", async () => {
  // `AWS_ENDPOINT_URL_BEDROCK_RUNTIME` is the SDK's to read, and this fix must not start reading it. The
  // window's value is the WALL, so a bare spec fails to CONNECT - which is the proof that the AMBIENT
  // endpoint (not a URL of ours) is what it resolved.
  const err = await withFakeAws(null, async () => {
    const provider = await makeProvider("bedrock:test-model");
    try {
      await provider.generate(MSGS, []);
      return undefined;
    } catch (e) {
      return e as Error;
    }
  });
  assertEquals(err !== undefined, true, "a bare spec must not have found a server");
  const text = String(err?.message ?? err) +
    String((err as { cause?: unknown } | undefined)?.cause ?? "");
  assertEquals(text.includes("127.0.0.1:1") || text.includes("ECONNREFUSED"), true, text);
});
