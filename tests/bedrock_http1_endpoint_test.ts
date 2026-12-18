/**
 * A CUSTOM ENDPOINT IS HTTP/2 BY DEFAULT, AND `#http=1.1` IS THE ONE WAY TO ASK FOR HTTP/1.1.
 *
 * Replaced 2026-11-28 (owner's decision) an older rule — "an endpoint a person named is a proxy, so speak
 * HTTP/1.1 to it" — which was wrong in the common case: a VPC endpoint, a gateway in front of the real
 * service, and every local stub of the service itself speak HTTP/2, and `BedrockRuntimeClient`'s own
 * `runtimeConfig` already defaults to `NodeHttp2Handler`. The old rule passed `NodeHttpHandler` whenever
 * an endpoint was set, so the DEFAULT was the one thing almost nobody wants.
 *
 *     bedrock:MODEL@URL            -> HTTP/2 (the SDK's own default; no requestHandler passed)
 *     bedrock:MODEL@URL#http=1.1   -> HTTP/1.1 (NodeHttpHandler passed)
 *     no endpoint at all           -> HTTP/2 (unchanged)
 *
 * **Why a `#` fragment and not a query parameter.** The URL's own query string has to survive untouched:
 * `http://proxy:4000/v1?x=1#http=1.1` keeps `?x=1` and drops the fragment. A fragment that is not
 * `http=1.1` is left alone — it is part of the URL, not loom's business.
 *
 * **The sentence is the deliverable.** A request that fails at the protocol level must say what to do:
 * `this endpoint did not answer HTTP/2; if it speaks HTTP/1.1 only, write bedrock:MODEL@URL#http=1.1`.
 * Without it, flipping the default would turn every 1.1-only proxy from "works" into "Protocol error".
 *
 * WHAT EACH TEST ASSERTS ON, and why it is not a private field:
 *   - the default and the fragment are asserted on WHAT A STUB RECEIVED. A `node:http2` stub answers only
 *     HTTP/2, a `node:http` stub only HTTP/1.1, so "the request arrived" IS the protocol claim.
 *   - the no-endpoint half cannot be sent (it would go to real AWS), so it is read off the client the
 *     provider builds — the one place "we passed nothing" is visible.
 *   - the sentence is asserted on the MESSAGE, because the message is the whole reason this design is
 *     safe: a person whose proxy speaks 1.1 has to be told the one spelling that fixes it.
 */
import http from "node:http";
import http2 from "node:http2";
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { BedrockProvider } from "../loom/providers/bedrock.ts";
import { makeProvider } from "../loom/providers/factory.ts";
import { converseFrame } from "./fixtures/fake_streams.ts";
import { withFakeAws } from "./fixtures/fake_rejecting_providers.ts";

/** The events a real ConverseStream sends, as the SDK's own event-stream framing. */
function frames(): Uint8Array[] {
  return [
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
}

/**
 * A Bedrock that speaks HTTP/2 and nothing else — `node:http2`, not `Deno.serve`: the SDK's H2 handler
 * closes its session as soon as the response headers arrive, and only a real HTTP/2 server finishes the
 * stream in flight (`fixtures/fake_streams.ts` measured that). It records the paths it was asked for.
 */
async function h2Stub() {
  const paths: string[] = [];
  const server = http2.createServer();
  server.on("stream", (stream, headers) => {
    stream.on("error", () => {});
    paths.push(String(headers[":path"] ?? ""));
    stream.on("end", () => {
      try {
        stream.respond({ ":status": 200, "content-type": "application/vnd.amazon.eventstream" });
        for (const f of frames()) stream.write(f);
        stream.end();
      } catch {
        // The client went away first (a retry abandoning its attempt) — not this test's subject.
      }
    });
    stream.resume();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    paths,
    url: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/**
 * A Bedrock that speaks HTTP/1.1 and nothing else — a plain `node:http` server. It records every request
 * and answers the way the service does, so a request that ARRIVES is answered and the turn succeeds.
 */
async function h1Stub(status = 200) {
  const paths: string[] = [];
  const server = http.createServer((req, res) => {
    paths.push(req.url ?? "");
    req.resume();
    req.on("end", () => {
      if (status !== 200) {
        res.writeHead(status, {
          "content-type": "application/json",
          "x-amzn-errortype": "ValidationException",
        });
        res.end(JSON.stringify({ message: "stub: this is not a real Converse request" }));
        return;
      }
      res.writeHead(200, { "content-type": "application/vnd.amazon.eventstream" });
      for (const f of frames()) res.write(f);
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

/** A credential PROVIDER — a function the client calls to sign — never the process chain. */
const CREDS = () => () => Promise.resolve({ accessKeyId: "AKIAHTTP", secretAccessKey: "s" });
const MSGS = [{ role: "user" as const, content: "hi" }];

Deno.test("default: bedrock:MODEL@URL speaks HTTP/2, so an H2 stub completes the stream", async () => {
  const srv = await h2Stub();
  try {
    // A spec resolves its credentials from the process chain, so the call runs in a fake-AWS window: test
    // credentials, no real account reachable. The endpoint is the spec's own.
    const turn = await withFakeAws(
      srv.url,
      async () => await (await makeProvider(`bedrock:test-model@${srv.url}`)).generate(MSGS, []),
    );
    assertEquals(turn.text, "ok");
    assertEquals(srv.paths.length, 1, "the request reached the H2 stub, once");
    assertEquals(srv.paths[0], "/model/test-model/converse-stream");
  } finally {
    await srv.close();
  }
});

Deno.test("#http=1.1: bedrock:MODEL@URL#http=1.1 speaks HTTP/1.1, so an H1-only stub is reached", async () => {
  const srv = await h1Stub();
  try {
    const turn = await withFakeAws(
      srv.url,
      async () =>
        await (await makeProvider(`bedrock:test-model@${srv.url}#http=1.1`)).generate(MSGS, []),
    );
    assertEquals(turn.text, "ok");
    assertEquals(srv.paths.length, 1, "the request reached the 1.1-only stub, once");
    // The fragment is loom's, not the URL's: it must not be sent as part of the path.
    assertEquals(srv.paths[0], "/model/test-model/converse-stream");
  } finally {
    await srv.close();
  }
});

Deno.test("the sentence: an H1-only stub reached WITHOUT the fragment names #http=1.1", async () => {
  // The failure a person actually meets after the default flipped: their proxy speaks 1.1, loom sends the
  // H2 preface, and the transport refuses it. What they get must be the one spelling that fixes it.
  const srv = await h1Stub();
  try {
    const provider = new BedrockProvider("test-model", 16, undefined, 1, true, {
      endpoint: srv.url,
      region: "us-west-2",
      credentials: CREDS(),
    });
    let failure: Error | undefined;
    try {
      await provider.generate(MSGS, []);
    } catch (e) {
      failure = e as Error;
    }
    assert(failure !== undefined, "an HTTP/1.1-only endpoint must not answer an HTTP/2 request");
    assertStringIncludes(failure.message, "#http=1.1");
    assertStringIncludes(failure.message, "did not answer HTTP/2");
    assertEquals(
      srv.paths.length,
      0,
      "nothing was answered: the request never became an HTTP request",
    );
  } finally {
    await srv.close();
  }
});

Deno.test("no endpoint at all keeps the SDK's HTTP/2 default", async () => {
  // Not testable by sending (it would go to real AWS), so it is read off the client the provider builds —
  // the one honest witness of "nothing was passed". A change that made the 1.1 handler unconditional would
  // pass every test above and fail here.
  const provider = new BedrockProvider("test-model", 16, undefined, 1, false, {
    region: "us-west-2",
    credentials: CREDS(),
  });
  const client = await provider.bedrockClient();
  // deno-lint-ignore no-explicit-any
  const handler = (client as any).config.requestHandler;
  assertEquals(handler.constructor.name, "NodeHttp2Handler", "the SDK's H2 default, untouched");
  client.destroy();
});

Deno.test("a 1.1-only endpoint that ASKED for 1.1 is not told to ask again", async () => {
  // The sentence is for a person whose endpoint refused HTTP/2. When the spec already says `#http=1.1`,
  // the transport is their choice — so a failure there is the failure itself (a dead server, a 500), not
  // advice to write the fragment that is already in the spec. Here the stub is answering 400
  // ValidationException over 1.1, and that refusal must come through as itself.
  const srv = await h1Stub(400);
  try {
    const provider = new BedrockProvider("test-model", 16, undefined, 1, false, {
      endpoint: srv.url,
      http1: true,
      region: "us-west-2",
      credentials: CREDS(),
    });
    const err = await provider.generate(MSGS, []).then(() => undefined, (e) => e as Error);
    assert(err !== undefined, "the stub's 400 is not a turn");
    assert(
      !String(err.message).includes("#http=1.1"),
      "the spec already asked for 1.1: " + err.message,
    );
    assertEquals(srv.paths.length, 1, "the request crossed the 1.1 socket and was answered");
  } finally {
    await srv.close();
  }
});

Deno.test("#http=1.1 is the ONLY thing that changes the transport: an endpoint alone does not", async () => {
  // Both halves in one test, because they are one decision: the handler is chosen by the FRAGMENT, and a
  // change that keyed it on the endpoint again would pass the fragment's case alone.
  const overridden = new BedrockProvider("test-model", 16, undefined, 1, false, {
    endpoint: "http://127.0.0.1:1",
    region: "us-west-2",
    credentials: CREDS(),
  });
  const one = await overridden.bedrockClient();
  // deno-lint-ignore no-explicit-any
  assertEquals((one as any).config.requestHandler.constructor.name, "NodeHttp2Handler");
  one.destroy();

  const asked = new BedrockProvider("test-model", 16, undefined, 1, false, {
    endpoint: "http://127.0.0.1:1",
    http1: true,
    region: "us-west-2",
    credentials: CREDS(),
  });
  const two = await asked.bedrockClient();
  // deno-lint-ignore no-explicit-any
  assertEquals((two as any).config.requestHandler.constructor.name, "NodeHttpHandler");
  two.destroy();
});
