/**
 * AN ENDPOINT A PERSON NAMED IS REACHED OVER HTTP/1.1 — because a proxy that speaks only 1.1 is the
 * common case, and `BedrockRuntimeClient` does not speak 1.1 by default.
 *
 * The SDK's own `runtimeConfig` for bedrock-runtime is
 * `requestHandler: NodeHttp2Handler.create({ disableConcurrentStreams: true })` — HTTP/2, because the
 * bidirectional-streaming API needs it. Every OTHER AWS client defaults to `NodeHttpHandler` (HTTP/1.1).
 * loom passes no `requestHandler`, so it inherits the H2 default, and a server that answers HTTP/1.1
 * only refuses the H2 preface with `Protocol error`.
 *
 * **The stub has to be `node:http`, not `Deno.serve`.** Measured on Deno 2.9.7: `Deno.serve` negotiates
 * h2c — a raw `PRI * HTTP/2.0` preface gets a SETTINGS frame back and an HTTP/2 request is answered 200
 * — so a `Deno.serve` stub passes this test on the UNFIXED tree and proves nothing. `node:http` is
 * HTTP/1.1 and nothing else: the unfixed client throws `Protocol error` in 15 ms and the stub receives
 * nothing.
 *
 * So this test asserts on what the STUB RECEIVED, not on a private field: the request either arrives or
 * it does not, and that is the whole claim. The stub answers 400 with a `ValidationException`, which the
 * provider already classifies — what matters is that a request got there to be answered.
 *
 * The other half of the fix is asserted here too: with NO endpoint override the SDK's default is left
 * alone. That is not testable by sending (it would go to real AWS), so it is read off the client the
 * provider builds — the one place a "simplification" back to one handler would show up.
 */
import http from "node:http";
import { assert, assertEquals } from "@std/assert";
import { BedrockProvider } from "../loom/providers/bedrock.ts";

/**
 * A PLAIN `node:http` server on loopback: HTTP/1.1 only, which is the point. It records every request
 * and answers with the refusal the provider knows how to classify.
 */
async function stub() {
  let requests = 0;
  const srv = http.createServer((req, res) => {
    requests++;
    // Drained, so the connection is not left half-read whatever the provider does with the answer.
    req.resume();
    req.on("end", () => {
      res.writeHead(400, {
        "content-type": "application/json",
        "x-amzn-errortype": "ValidationException",
      });
      res.end(JSON.stringify({ message: "stub: this is not a real Converse request" }));
    });
  });
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
  return {
    get requests() {
      return requests;
    },
    url: `http://127.0.0.1:${(srv.address() as { port: number }).port}`,
    close: () => new Promise<void>((resolve) => srv.close(() => resolve())),
  };
}

/** A credential PROVIDER — a function the client calls to sign — never the process chain. */
const CREDS = () => () => Promise.resolve({ accessKeyId: "AKIAHTTP1", secretAccessKey: "s" });
const MSGS = [{ role: "user" as const, content: "hi" }];

Deno.test("a named endpoint is reached over HTTP/1.1", async () => {
  const srv = await stub();
  try {
    const provider = new BedrockProvider("test-model", 16, undefined, 1, false, {
      endpoint: srv.url,
      region: "us-west-2",
      credentials: CREDS(),
    });
    // The turn is refused (the stub is not Bedrock) — what is asserted is that the refusal was the
    // STUB's, which means a request crossed a 1.1-only socket to get it.
    let failure: unknown;
    try {
      await provider.generate(MSGS, []);
    } catch (e) {
      failure = e;
    }
    assertEquals(srv.requests, 1, `the stub received the request (failure: ${failure})`);
    assert(failure !== undefined, "the stub's 400 is not a turn");
    assert(
      !/Protocol error/.test(String((failure as Error)?.message)),
      `not a protocol error: ${(failure as Error)?.message}`,
    );
  } finally {
    await srv.close();
  }
});

Deno.test("an endpoint override gets HTTP/1.1, and no override keeps the SDK's H2 default", async () => {
  // Both halves in one test, because they are one decision: the handler is chosen BY the endpoint, and a
  // change that made it unconditional would pass the first assertion alone.
  const overridden = new BedrockProvider("test-model", 16, undefined, 1, false, {
    endpoint: "http://127.0.0.1:1",
    region: "us-west-2",
    credentials: CREDS(),
  });
  const one = await overridden.bedrockClient();
  // deno-lint-ignore no-explicit-any
  assertEquals((one as any).config.requestHandler.constructor.name, "NodeHttpHandler");
  one.destroy();

  // No `endpoint`: the client is built exactly as before this fix, so real AWS keeps the H2 transport the
  // bidirectional-streaming path needs. Read off the client rather than sent, because sending would go to
  // real AWS — and the client's own handler is the only honest witness of "we passed nothing".
  const provider = new BedrockProvider("test-model", 16, undefined, 1, false, {
    region: "us-west-2",
    credentials: CREDS(),
  });
  const client = await provider.bedrockClient();
  // The handler is not on the client's public type: `config` is the resolved one the SDK built.
  // deno-lint-ignore no-explicit-any
  const handler = (client as any).config.requestHandler;
  assertEquals(handler.constructor.name, "NodeHttp2Handler", "the SDK's H2 default, untouched");
  client.destroy();
});
