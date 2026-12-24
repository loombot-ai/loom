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
 * So every test here that sends asserts on WHERE THE REQUEST WENT - a local stub that answers. The one about a
 * bare spec reads the client the provider builds instead, because sending it would reach real AWS. The two routes are asserted SIDE BY SIDE, because the defect was two parsers for one syntax and a
 * fix that repaired only one of them would pass half of this file.
 *
 * FOR THE TESTS THAT SEND, THE WINDOW IS THE INSTRUMENT. `withFakeAws` points `AWS_ENDPOINT_URL_BEDROCK_RUNTIME` at
 * the wall (`http://127.0.0.1:1`) and supplies fake credentials, so a spec whose `@URL` was dropped fails
 * to connect instead of reaching real AWS and billing somebody. That is also what makes the pre-fix
 * failure a REFUSED CONNECTION rather than a mystery - and why running this file does not need the
 * machine's `~/.aws`.
 */
import http from "node:http";
import { assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import type { BedrockProvider } from "../loom/providers/bedrock.ts";
import { makeProvider, makeProviderFrom, splitModelSpec } from "../loom/providers/factory.ts";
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

/**
 * A Bedrock that speaks HTTP/1.1 and nothing else — a plain `node:http` server, the shape of the proxy
 * `#http=1.1` exists for. It records every request and answers the way the service does, so a request
 * that ARRIVES is answered and the turn succeeds: "the request arrived" IS the protocol claim.
 */
async function h1Stub() {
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
  const server = http.createServer((req, res) => {
    paths.push(req.url ?? "");
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/vnd.amazon.eventstream" });
      for (const f of frames) res.write(f);
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    paths,
    url: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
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

Deno.test("the ambient AWS endpoint is untouched: a bare bedrock:MODEL hands the SDK no endpoint of loom's own", async () => {
  // `AWS_ENDPOINT_URL_BEDROCK_RUNTIME` is the SDK's to read, at request time, and loom must not read it or turn
  // the SDK's reading off: a bare spec builds a client with no endpoint of ours, where `@URL` builds one with it.
  const cases = [["bedrock:test-model", false], [
    "bedrock:test-model@http://127.0.0.1:9",
    true,
  ]] as const;
  for (const [spec, custom] of cases) {
    const client = await (await makeProvider(spec) as BedrockProvider).bedrockClient();
    // deno-lint-ignore no-explicit-any
    const config = (client as any).config;
    client.destroy();
    assertEquals(config.isCustomEndpoint, custom, spec);
    assertEquals(config.endpoint === undefined, !custom, spec + ": an endpoint of loom's own");
    assertEquals(
      config.ignoreConfiguredEndpointUrls === true,
      false,
      spec + ": the SDK still reads the ambient one",
    );
  }
});

// ── `#http=1.1`: the ONE fragment loom reads off a spec's @URL ──────────────────────────────────────
//
// A custom endpoint is HTTP/2 by default (owner's decision, 2026-11-28), and the fragment is the only way
// to ask for the other transport. These pin the PARSE, because it is the one place the two halves — the
// URL and the transport — could come apart: the fragment must leave `baseUrl` exactly as written, keep a
// query string that was already there, and stay out of the model id.

Deno.test("#http=1.1 comes off the END of the @URL, and the URL is left exactly as written", () => {
  assertEquals(splitModelSpec("test-model@http://h:1/v1#http=1.1", "s", "f"), {
    model: "test-model",
    baseUrl: "http://h:1/v1",
    http1: true,
  });
  // No fragment: no `http1` KEY at all, rather than `http1: false` — the target it becomes is built with
  // a spread, and a present-but-false key would be a second spelling of "default".
  assertEquals(splitModelSpec("test-model@http://h:1/v1", "s", "f"), {
    model: "test-model",
    baseUrl: "http://h:1/v1",
  });
});

Deno.test("#http=1.1 keeps the URL's own query string, which is why it is a fragment", () => {
  // The reason for `#` over `?`: `http://proxy:4000/v1?x=1` is a URL somebody meant, and a query
  // parameter would have been sent to the endpoint itself.
  assertEquals(splitModelSpec("m@http://proxy:4000/v1?x=1#http=1.1", "s", "f"), {
    model: "m",
    baseUrl: "http://proxy:4000/v1?x=1",
    http1: true,
  });
});

Deno.test("a fragment that is not http=1.1 is part of the URL, not loom's business", () => {
  // Left ALONE, untouched — including a near-miss, which is not guessed at: the endpoint receives it as
  // its own fragment, and the failure is a connection error rather than a silent change of transport.
  for (
    const url of [
      "http://h/v1#section",
      "http://h/v1#http=1.0",
      "http://h/v1#HTTP=1.1",
      "http://h/v1#",
    ]
  ) {
    assertEquals(splitModelSpec(`m@${url}`, "s", "f"), { model: "m", baseUrl: url });
  }
});

Deno.test("#http=1.1 on an ENTRY's spec reaches the entry's endpoint as 1.1", async () => {
  // The entry path, end to end: the transport rides with the spec that asked for it, and the endpoint is
  // still the entry's own. The fragment goes on the URL — that is where it is parsed — and the entry's
  // baseUrl is what the spec's URL REPLACES, so the two are spelled together the way a person would.
  const srv = await h1Stub();
  try {
    // Credentials from the process chain: a fake-AWS window, so no real account is needed or reachable.
    const turn = await withFakeAws(srv.url, async () =>
      await (await makeProviderFrom(
        { name: "awsbox", protocol: "bedrock", baseUrl: "http://127.0.0.1:1" },
        `awsbox:test-model@${srv.url}#http=1.1`,
      )).generate(MSGS, []));
    assertEquals(turn.text, "ok");
    assertEquals(srv.paths[0], "/model/test-model/converse-stream");
  } finally {
    await srv.close();
  }
});

Deno.test("an entry reached WITHOUT the fragment keeps HTTP/2, so an H1-only stub is not reached", async () => {
  // The other half, and the one that would silently pass if the entry path defaulted to 1.1: the entry's
  // baseUrl is an endpoint like any other, and HTTP/2 is what it gets. The failure names the fragment.
  const srv = await h1Stub();
  try {
    const err = await withFakeAws(srv.url, async () =>
      await (await makeProviderFrom(
        { name: "awsbox", protocol: "bedrock", baseUrl: srv.url },
        "awsbox:test-model",
      )).generate(MSGS, []).then(() => undefined, (e) => e as Error));
    assertStringIncludes(String(err?.message), "#http=1.1");
    assertEquals(srv.paths.length, 0, "an HTTP/2 request never became an HTTP/1.1 one");
  } finally {
    await srv.close();
  }
});
