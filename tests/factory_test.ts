// The provider spec parse. `openai:MODEL@URL` fuses two facts that used to live in different kinds of
// place — a flag and an env var — which let one be set and the other forgotten. This pins the split.
import { completionSseResponse } from "./fixtures/fake_streams.ts";
import { assertEquals, assertStringIncludes, assertThrows } from "@std/assert";
import { makeProvider, splitOpenAiSpec } from "../loom/providers/factory.ts";
import { limitsOf } from "../loom/providers/attachment_limits.ts";
import { UsageError } from "../loom/usage_error.ts";
import { withPiiHome } from "./fixtures/pii_home.ts";
import { removeScratchAtEnd } from "./fixtures/scratch.ts";

Deno.test("factory: openai:MODEL@URL splits into the two halves", () => {
  assertEquals(splitOpenAiSpec("qwen38@http://localhost:8000/v1"), {
    model: "qwen38",
    baseUrl: "http://localhost:8000/v1",
  });
});

Deno.test("factory: no @ is REFUSED — there is no second place the endpoint can come from", () => {
  // This returned `{model}` with no `baseUrl` while `LOOM_OPENAI_BASE_URL` existed to complete it. The
  // variable is gone: half an answer in argv and the other half in the environment is how the pair came
  // apart, and a stale export sent a run somewhere nobody named. The message must show the FORM, since
  // "no endpoint" alone does not say where to put one.
  const e = assertThrows(() => splitOpenAiSpec("gpt-4o-mini"), Error, "no endpoint");
  assertStringIncludes((e as Error).message, "openai:MODEL@URL");
});

Deno.test("factory: the split takes the FIRST @, so credentials in a URL survive", () => {
  // A URL may legitimately contain an `@` (`https://user:pw@host`); a model name may not. Splitting on
  // the last one takes the URL's own `@` and yields the model `qwen38@https://user:pw`.
  assertEquals(splitOpenAiSpec("qwen38@https://user:pw@vllm.internal/v1"), {
    model: "qwen38",
    baseUrl: "https://user:pw@vllm.internal/v1",
  });
});

Deno.test("factory: half a spec is REFUSED, not guessed at", () => {
  // An endpoint with no model cannot be rescued by asking `/v1/models`: that costs a round trip before
  // the run starts, cannot tell a wrong URL from a dead server, and needs a tie-break when several are
  // served. Refusing beats guessing.
  assertThrows(() => splitOpenAiSpec("qwen38@"), Error, "no endpoint");
  assertThrows(() => splitOpenAiSpec("@http://localhost:8000/v1"), Error, "no model");
});

Deno.test("factory: an unknown prefix is a bad provider", async () => {
  // `makeProvider` is async, so the failure is a rejected promise — `assertThrows` would not see it.
  let msg = "";
  try {
    await makeProvider("vertex:claude"); // was anthropic:, until that became a provider
  } catch (e) {
    msg = e instanceof Error ? e.message : String(e);
  }
  assertEquals(msg, "bad provider: vertex:claude");
});

Deno.test("factory: an @-spec reaches the wire as the endpoint AND the model", async () => {
  // End to end, because a correct split is not the same as correct WIRING: the constructor takes
  // (model, baseUrl) positionally, so transposing them still typechecks and would only show up here.
  // Against a real socket, because the client is a `#private` field and cannot be inspected.
  // ITS OWN PII HOME: a provider key is a pii entry now, and `withPiiHome` keeps this machine's real list
  // out of the question.
  await withPiiHome({}, async () => {
    let got: { path: string; model: string } | undefined;
    const server = Deno.serve(
      { port: 0, hostname: "127.0.0.1", onListen: () => {} },
      async (req) => {
        const body = await req.json();
        got = { path: new URL(req.url).pathname, model: body.model };
        return completionSseResponse({
          choices: [{ message: { role: "assistant", content: "ok" } }],
        });
      },
    );
    try {
      const p = await makeProvider(`openai:qwen38@http://127.0.0.1:${server.addr.port}/v1`);
      await p.generate([{ role: "user", content: "hi" }], []);
      assertEquals(got?.path, "/v1/chat/completions");
      assertEquals(got?.model, "qwen38", "the model half must not be swapped with the URL");
    } finally {
      await server.shutdown();
    }
  });
});

Deno.test("factory: no pii entry for the key still builds — the client refuses an empty one", async () => {
  // The OpenAI client THROWS on `apiKey: ""` (`Missing credentials…`), so an unset key would make a
  // local vLLM — which wants no key at all — unreachable, and blame credentials for it. Unset sends a
  // placeholder. THE KEY IS A PII ENTRY NOW, and this test's own home has none, so
  // the machine's real pii list cannot decide it either.
  await withPiiHome({}, async () => {
    const p = await makeProvider("openai:qwen38@http://127.0.0.1:1/v1");
    assertEquals(typeof p.generate, "function");
  });
});

/**
 * EACH PROVIDER GETS ITS KEY, and gets it from the FACTORY (round-2 D4): `factory.ts` is the one place that
 * reads `ANTHROPIC_API_KEY` and `OPENAI_API_KEY`; the providers take the key as an argument. So through
 * the factory each key reaches the wire, and a provider built directly with no key sends none from the
 * environment — the placeholder, for OpenAI.
 *
 * MUTANT, measured failing here: `OpenAIProvider`'s `apiKey` defaulting to the environment again — the
 * direct construction then sends the env key.
 */
Deno.test("factory: each provider gets its key from the PII LIST through the factory, and only there", async () => {
  // **THE KEY IS A PII ENTRY NOW**: `factory.ts` is still the one place that resolves
  // it - by the adapter's own default name, out of `~/.loom/pii.json` - and the providers still take it as
  // an argument. So through the factory each key reaches the wire; a provider built DIRECTLY with no key
  // sends none, whatever is in the list.
  //
  // MUTANT, measured failing here: `OpenAIProvider`'s `apiKey` defaulting to the environment (or to the pii
  // list) again - the direct construction then sends the key.
  const { OpenAIProvider } = await import("../loom/providers/openai.ts");
  const seen: { path: string; auth: string | null; xKey: string | null }[] = [];
  const server = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen: () => {} }, async (req) => {
    await req.body?.cancel();
    const path = new URL(req.url).pathname;
    seen.push({ path, auth: req.headers.get("authorization"), xKey: req.headers.get("x-api-key") });
    if (path.endsWith("/chat/completions")) {
      return completionSseResponse({
        choices: [{ message: { role: "assistant", content: "ok" } }],
      });
    }
    // Anthropic: the header is what is being checked; a 401 ends the call without a retry.
    return Response.json(
      { type: "error", error: { type: "authentication_error", message: "no" } },
      {
        status: 401,
      },
    );
  });
  const base = `http://127.0.0.1:${server.addr.port}`;
  try {
    // A PRIVATE HOME (`withPiiHome`): the process's own pii list is not this test's, and neither is the
    // environment - so there is no window to serialise across the run's isolates any more.
    await withPiiHome(
      { OPENAI_API_KEY: "sk-openai-pii", ANTHROPIC_API_KEY: "sk-anthropic-pii" },
      async () => {
        const hi = [{ role: "user" as const, content: "hi" }];
        await (await makeProvider(`openai:m@${base}/v1`)).generate(hi, []);
        await (await makeProvider(`anthropic:claude-test@${base}`)).generate(hi, []).catch(
          () => {},
        );
        await new OpenAIProvider("m", base + "/v1", undefined).generate(hi, []);
        const openai = seen.filter((r) => r.path.endsWith("/chat/completions"));
        const anthropic = seen.filter((r) => !r.path.endsWith("/chat/completions"));
        assertEquals(openai[0].auth, "Bearer sk-openai-pii", "the OpenAI key, through the factory");
        assertEquals(
          anthropic[0]?.xKey,
          "sk-anthropic-pii",
          "the Anthropic key, through the factory",
        );
        assertEquals(
          openai[1].auth,
          "Bearer no-key-configured",
          "a direct construction reads no environment and no pii list",
        );
      },
    );
  } finally {
    await server.shutdown();
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `withPiiHome` makes a scratch home through
// `fixtures/scratch.ts`, and `tests/scratch_registration_test.ts` requires every file that does so to
// register the tidy test — which must be the LAST declaration in the file.

Deno.test("explainAuth: OpenAI's MID-STREAM bad-key error (no status, code invalid_api_key) is the explained 401", async () => {
  // A 200 stream whose first event is OpenAI's own auth error body: the SDK throws it with status UNDEFINED.
  const server = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen: () => {} },
    () =>
      new Response(
        'data: {"error":{"message":"Incorrect API key provided","type":"invalid_request_error","code":"invalid_api_key"}}\n\n',
        { headers: { "content-type": "text/event-stream" } },
      ),
  );
  const url = "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port + "/v1";
  try {
    await withPiiHome({}, async () => {
      const p = await makeProvider(`openai:m@${url}`);
      const e = await p.generate([{ role: "user", content: "hi" }], []).then(
        () => undefined,
        (x) => x,
      );
      assertStringIncludes(
        String(e?.message),
        `${url} rejected the request (401): loom sent no key.`,
      );
    });
  } finally {
    await server.shutdown();
  }
});

Deno.test("--provider-key with a one-off protocol that takes no key from pii is a usage error", async () => {
  for (const spec of ["scripted:/nonexistent.json", "bedrock:some-model", "chatgpt:gpt-5"]) {
    const e = await makeProvider(spec, undefined, "MY_KEY").then(() => undefined, (x) => x);
    assertEquals(e instanceof UsageError, true, spec + ": " + e);
    assertStringIncludes(String(e.message), "takes no key from pii");
  }
});

Deno.test("explainAuth's wrapper forwards the rest of the Provider interface", async () => {
  await withPiiHome({}, async () => {
    // Both wrapped classes hold #private fields, which a Proxy as `this` cannot reach.
    for (const protocol of ["openai", "anthropic"] as const) {
      const p = await makeProvider(`${protocol}:m@http://127.0.0.1:9/v1`);
      assertEquals(p.attachmentLimits, limitsOf(protocol), protocol);
      assertEquals(p.streams, undefined, protocol + ": the real one's (neither declares it)");
      assertEquals(p.discardClient, undefined, protocol);
    }
  });
});

removeScratchAtEnd();
