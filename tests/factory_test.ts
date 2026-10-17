// The provider spec parse. `openai:MODEL@URL` fuses two facts that used to live in different kinds of
// place — a flag and an env var — which let one be set and the other forgotten. This pins the split.
import { completionSseResponse } from "./fixtures/fake_streams.ts";
import { assertEquals, assertStringIncludes, assertThrows } from "@std/assert";
import { makeProvider, splitOpenAiSpec } from "../loom/providers/factory.ts";
import { withEnvWindow } from "./fixtures/env_window.ts";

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
  let got: { path: string; model: string } | undefined;
  const server = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen: () => {} }, async (req) => {
    const body = await req.json();
    got = { path: new URL(req.url).pathname, model: body.model };
    return completionSseResponse({ choices: [{ message: { role: "assistant", content: "ok" } }] });
  });
  try {
    const p = await makeProvider(`openai:qwen38@http://127.0.0.1:${server.addr.port}/v1`);
    await p.generate([{ role: "user", content: "hi" }], []);
    assertEquals(got?.path, "/v1/chat/completions");
    assertEquals(got?.model, "qwen38", "the model half must not be swapped with the URL");
  } finally {
    await server.shutdown();
  }
});

Deno.test("factory: no OPENAI_API_KEY still builds — the client refuses an empty one", async () => {
  // The OpenAI client THROWS on `apiKey: ""` (`Missing credentials…`), so an unset key would make a
  // local vLLM — which wants no key at all — unreachable, and blame credentials for it. Unset sends a
  // placeholder.
  const savedKey = Deno.env.get("OPENAI_API_KEY");
  Deno.env.delete("OPENAI_API_KEY");
  try {
    const p = await makeProvider("openai:qwen38@http://127.0.0.1:1/v1");
    assertEquals(typeof p.generate, "function");
  } finally {
    if (savedKey !== undefined) Deno.env.set("OPENAI_API_KEY", savedKey);
  }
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
Deno.test("factory: each provider gets its key from the environment through the factory, and only there", async () => {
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
    // SERIALISED ACROSS THE RUN'S ISOLATES (`withEnvWindow`, 2026-10-17). `deno test --parallel` gives each
    // test FILE its own ISOLATE and the ENVIRONMENT is the OS's, so a sibling's `Deno.env.set` of one of
    // these names is what THIS process holds until that sibling restores it — and the assertions below are
    // about the value that reached the WIRE, so a collision fails naming credentials. Two files that each
    // save and restore in a `finally` are not synchronisation: two windows are not a lock. The window saves
    // whatever the process had and puts it back (a value, or nothing).
    await withEnvWindow(["OPENAI_API_KEY", "ANTHROPIC_API_KEY"], async () => {
      Deno.env.set("OPENAI_API_KEY", "sk-openai-env");
      Deno.env.set("ANTHROPIC_API_KEY", "sk-anthropic-env");
      const hi = [{ role: "user" as const, content: "hi" }];
      await (await makeProvider(`openai:m@${base}/v1`)).generate(hi, []);
      await (await makeProvider(`anthropic:claude-test@${base}`)).generate(hi, []).catch(() => {});
      await new OpenAIProvider("m", base + "/v1", undefined).generate(hi, []);
      const openai = seen.filter((r) => r.path.endsWith("/chat/completions"));
      const anthropic = seen.filter((r) => !r.path.endsWith("/chat/completions"));
      assertEquals(openai[0].auth, "Bearer sk-openai-env", "the OpenAI key, through the factory");
      assertEquals(
        anthropic[0]?.xKey,
        "sk-anthropic-env",
        "the Anthropic key, through the factory",
      );
      assertEquals(
        openai[1].auth,
        "Bearer no-key-configured",
        "a direct construction reads no environment",
      );
    });
  } finally {
    await server.shutdown();
  }
});
