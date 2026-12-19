// `OpenAIProvider` against a REAL HTTP server — the official client, a socket, and JSON on both ends.
//
// `openai_shape_test.ts` covers `toMessages` as a function; this covers everything after it. The gap
// between them is where every bug in this file has actually lived: the adapter can be perfect and the
// PROVIDER still wrong, because nothing proved the client serialises what the adapter built, that
// `tools`/`tool_choice` reach the wire at all, or that a response with a `tool_call` comes back out as an
// `AssistantTurn` the loop can use. Those were three claims with no test behind them, on a provider that
// had never once been run against anything that answers HTTP.
//
// A local `Deno.serve` rather than `api.openai.com`: no key, no network, milliseconds, and — the part a
// real endpoint cannot give — the request body is CAPTURED and asserted. What a live call proves beyond
// this is only "the strictest server accepts it", and it cannot be in the suite.
//
// Same pattern as `fixtures/http_mcp_server.ts`, for the same reason.
import { assert, assertEquals, assertStringIncludes, assertThrows } from "@std/assert";
import { OpenAIProvider } from "../loom/providers/openai.ts";
import { keysIn, storedTranscript } from "./provenance_fixtures.ts";

import { completionSseResponse } from "./fixtures/fake_streams.ts";

// deno-lint-ignore no-explicit-any
type Json = any;

/** A `/chat/completions` that records what it was sent and replies with `reply`. */
function fakeOpenAI(reply: Json) {
  const seen: Json[] = [];
  const server = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen: () => {} }, async (req) => {
    seen.push({
      path: new URL(req.url).pathname,
      auth: req.headers.get("authorization"),
      body: await req.json(),
    });
    // The provider STREAMS since 2026-09-25: the same reply, as the chunks a server sends for it.
    return completionSseResponse(reply);
  });
  return {
    seen,
    url: `http://127.0.0.1:${server.addr.port}/v1`,
    stop: () => server.shutdown(),
  };
}

/** The response shape a real endpoint returns for a turn that called one tool. */
const TOOL_TURN = {
  choices: [{
    message: {
      role: "assistant",
      content: "on it",
      tool_calls: [{
        id: "call_1",
        type: "function",
        function: { name: "repl_run", arguments: '{"code":"return 1+1"}' },
      }],
    },
  }],
  usage: {
    prompt_tokens: 120,
    completion_tokens: 7,
    prompt_tokens_details: { cached_tokens: 100 },
  },
};

Deno.test("openai wire: a turn round-trips — request body asserted, tool call parsed back out", async () => {
  const fake = fakeOpenAI(TOOL_TURN);
  try {
    const p = new OpenAIProvider("qwen3-27b", fake.url, "sk-test");
    const turn = await p.generate(
      [
        { role: "system", content: "be good" },
        {
          role: "user",
          content: [
            { type: "text", text: "look" },
            { type: "image", media_type: "image/png", data: "AAAA" },
          ],
        },
      ],
      [{
        name: "repl_run",
        description: "run code",
        parameters: { type: "object", properties: {} },
      }],
    );

    // --- what went OUT ---------------------------------------------------------------------------
    assertEquals(fake.seen.length, 1);
    const { path, auth, body } = fake.seen[0];
    assertEquals(path, "/v1/chat/completions", "the base URL must not be mangled");
    assertEquals(auth, "Bearer sk-test");
    assertEquals(body.model, "qwen3-27b");
    // `toMessages` ran and its output SURVIVED serialisation: the image block is a data URI, not
    // loom's own `{type:"image"}`, which is the shape a real endpoint rejects outright.
    assertEquals(body.messages[0], { role: "system", content: "be good" });
    assertEquals(body.messages[1].content[1], {
      type: "image_url",
      image_url: { url: "data:image/png;base64,AAAA" },
    });
    // Tools reach the wire wrapped, and `tool_choice` with them — without it a server is free to
    // never call anything, which reads as a model that ignores its tools.
    assertEquals(body.tools, [{
      type: "function",
      function: {
        name: "repl_run",
        description: "run code",
        parameters: { type: "object", properties: {} },
      },
    }]);
    assertEquals(body.tool_choice, "auto");

    // --- what came BACK --------------------------------------------------------------------------
    assertEquals(turn.text, "on it");
    assertEquals(turn.toolCalls.length, 1);
    // PARSED, not the raw string: `#dispatch` reads `call.arguments` as an object.
    assertEquals(turn.toolCalls[0], {
      id: "call_1",
      name: "repl_run",
      arguments: { code: "return 1+1" },
    });
    // `prompt_tokens` (120) includes the 100 cached ones, so `input` is the 20 uncached and
    // input + cacheRead is the real context, not 220.
    assertEquals(turn.usage, { input: 20, output: 7, cacheRead: 100 });
  } finally {
    await fake.stop();
  }
});

Deno.test("openai wire: no tools means no `tools` key at all, not an empty array", async () => {
  // The compaction summariser calls `generate` with no tools. Omitting an optional key is the
  // spec-clean form, so unlike the two shape choices in `toMessages` this needs no folklore: there is
  // no reason to send `tools: []` when the field is optional.
  const fake = fakeOpenAI({ choices: [{ message: { role: "assistant", content: "summary" } }] });
  try {
    const turn = await new OpenAIProvider("m", fake.url, "k").generate([{
      role: "user",
      content: "sum up",
    }], []);
    assert(!("tools" in fake.seen[0].body), "an empty tool list must not appear on the wire");
    assert(!("tool_choice" in fake.seen[0].body));
    assertEquals(turn.toolCalls, []);
    assertEquals(turn.text, "summary");
    // Absent usage is zeros, not undefined — the accounting adds these up unconditionally.
    assertEquals(turn.usage, { input: 0, output: 0 });
  } finally {
    await fake.stop();
  }
});

Deno.test("openai wire: no endpoint is a LOUD failure, not a silent default to OpenAI", () => {
  // A default endpoint makes the commonest setup mistake silent: `openai:qwen38` would go to OpenAI,
  // which answers about an unknown model or a bad key, so you debug credentials instead of noticing you
  // never said where your server was. Constructing with no endpoint must THROW and the message must
  // show the form that supplies one.
  //
  // Checked on the CONSTRUCTOR as well as on `factory.ts`'s parse, because a programmatic caller reaches
  // this directly and there is no longer any environment fallback behind it.
  let message = "";
  try {
    new OpenAIProvider("qwen38", "", undefined);
    throw new Error("an unset endpoint must throw");
  } catch (e) {
    message = e instanceof Error ? e.message : String(e);
  }
  assertStringIncludes(message, "openai:MODEL@URL");
  // Whitespace is not an endpoint either: a shell that interpolated an empty variable yields this.
  assertThrows(() => new OpenAIProvider("qwen38", "   ", undefined));
  // And the failure must NOT be a default: nothing may name OpenAI as where it went instead.
  assert(!message.includes('api.openai.com/v1"'), "must not silently fall back");
});

Deno.test("openai wire: an in-flight request is abortable", async () => {
  // The only way an interrupt reaches a turn that is waiting on a model (`GenerateOptions.signal`).
  // Untested, it is a parameter that could be dropped on the floor and nothing would notice until a
  // user pressed ctrl-c and waited out the full 300s timeout.
  const server = Deno.serve(
    { port: 0, hostname: "127.0.0.1", onListen: () => {} },
    () => new Promise<Response>(() => {}),
  ); // never answers
  const ac = new AbortController();
  try {
    const p = new OpenAIProvider("m", `http://127.0.0.1:${server.addr.port}/v1`, "k");
    const pending = p.generate([{ role: "user", content: "hi" }], [], { signal: ac.signal });
    ac.abort();
    await pending.then(
      () => {
        throw new Error("an aborted request must reject");
      },
      () => {},
    );
  } finally {
    await server.shutdown();
  }
});

Deno.test("openai wire: reasoning_content is captured, kept out of text, and sent BACK", async () => {
  // vLLM's `--reasoning-parser` splits thinking into `reasoning_content` and leaves `content` clean.
  // Both halves matter and each fails differently:
  //  - not READING it loses the field entirely, and Qwen3.8's own chat template then renders
  //    `<think>\n\n</think>` for every assistant turn in history — a model that apparently thought
  //    nothing, which is a silent capability regression rather than an error;
  //  - not SENDING it back is the same defect one turn later.
  // One canned reply for both calls: the second call is only there to inspect what was SENT.
  const fake = fakeOpenAI({
    choices: [{
      message: {
        role: "assistant",
        content: "the answer is 4",
        reasoning_content: "let me count: 2 + 2",
      },
    }],
  });
  try {
    const p = new OpenAIProvider("qwen38", fake.url, undefined);
    const turn = await p.generate([{ role: "user", content: "how much?" }], []);
    assertEquals(turn.text, "the answer is 4", "thinking must not be part of the handoff text");
    assertEquals(turn.reasoning, { text: "let me count: 2 + 2" });

    // And the round trip: an assistant message carrying `reasoning` goes out as `reasoning_content`.
    await p.generate([
      { role: "user", content: "how much?" },
      { role: "assistant", content: "the answer is 4", reasoning: turn.reasoning },
      { role: "user", content: "and again?" },
    ], []);
    const sent = fake.seen[1].body.messages as Record<string, unknown>[];
    assertEquals(sent[1].reasoning_content, "let me count: 2 + 2");
    assertEquals(sent[1].content, "the answer is 4", "content stays the answer, not the thinking");
    // A turn with no reasoning must not gain an empty field — an empty string renders an empty
    // `<think>` block, which is the failure this test exists to prevent.
    assertEquals("reasoning_content" in sent[0], false);
  } finally {
    await fake.stop();
  }
});

Deno.test("openai wire: the OTHER spelling — vLLM 0.29 returns `reasoning`, not `reasoning_content`", async () => {
  // Measured against a live vLLM 0.29.0 with `--reasoning-parser qwen3`: the message carried
  // `reasoning`, and `content` was null. Reading only `reasoning_content` therefore drops the field on
  // exactly the server loom targets — which is the silent-regression case, not a hypothetical.
  // Outgoing stays `reasoning_content` regardless, because that is the name the chat template reads.
  const fake = fakeOpenAI({
    choices: [{ message: { role: "assistant", content: "4", reasoning: "2 and 2 make 4" } }],
  });
  try {
    const p = new OpenAIProvider("qwen38", fake.url, undefined);
    const turn = await p.generate([{ role: "user", content: "2+2?" }], []);
    assertEquals(turn.reasoning, { text: "2 and 2 make 4" });
    await p.generate([
      { role: "user", content: "2+2?" },
      { role: "assistant", content: "4", reasoning: turn.reasoning },
    ], []);
    const sent = fake.seen[1].body.messages as Record<string, unknown>[];
    assertEquals(sent[1].reasoning_content, "2 and 2 make 4", "outgoing uses the template's name");
    assertEquals("reasoning" in sent[1], false, "do not send both spellings");
  } finally {
    await fake.stop();
  }
});

Deno.test("openai wire: who wrote a message (`from`, `about`) never reaches the request body", async () => {
  // A stored message carries its author beside `at` (`loom/provenance.ts`). A strict endpoint rejects an
  // unknown message key; a lax one forwards it. Either way it must not be on the wire — asserted on the
  // BODY the server received, after the client serialised it, not on what `toMessages` returned.
  const fake = fakeOpenAI({ choices: [{ message: { role: "assistant", content: "ok" } }] });
  try {
    const sent = storedTranscript();
    assert(
      sent.some((m) => m.from === "loom" && m.about),
      "precondition: the fixture carries the fields",
    );
    assert(sent.some((m) => m.shown), "precondition: and a reply's snapshot map");
    await new OpenAIProvider("m", fake.url, "k").generate(sent, []);
    const body = fake.seen[0].body;
    assertEquals(body.temperature, 0.7, "the shipped temperature is sent");
    const keys = keysIn(body.messages);
    for (const k of ["from", "about", "at", "seq", "shown"]) {
      assert(!keys.has(k), `\`${k}\` reached the openai body: ${JSON.stringify(body.messages)}`);
    }
    // And the MODEL still reads the harness marker: the prefix lives on in the text `render` wrote.
    assertStringIncludes(JSON.stringify(body.messages), "[loom] agent:scout idle");
    assertEquals(
      body.messages.length,
      sent.length,
      "every message still went, only the fields did not",
    );
  } finally {
    await fake.stop();
  }
});
