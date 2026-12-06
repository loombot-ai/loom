// The Converse adapter, offline: shape only, no network.
import { converseTextResponse } from "./fixtures/fake_streams.ts";
import { withFakeAws } from "./fixtures/fake_rejecting_providers.ts";
import { assert, assertEquals, assertStringIncludes, assertThrows } from "@std/assert";
import { decodeBase64 } from "@std/encoding/base64";
import {
  BedrockProvider,
  cachePositions,
  parseTurn,
  toConverse,
} from "../loom/providers/bedrock.ts";
import {
  acceptsCachePoints,
  acceptsTtl,
  cacheTtls,
  stableEnd,
} from "../loom/providers/cache_points.ts";
import { keysIn, storedTranscript } from "./provenance_fixtures.ts";
import { render } from "../loom/worker/agent.ts";
import type { ChatMessage } from "../loom/providers/types.ts";

/** The request with its prompt-cache points taken off. The cache is always on (round-2 D3), and a test of a
 * block's SHAPE is not a test of where the points go — the `cache:` and `ttl:` tests pin those. */
function unmarked<T>(w: T): T {
  return JSON.parse(
    JSON.stringify(w),
    (_k, v) =>
      Array.isArray(v) ? v.filter((b) => !(b && typeof b === "object" && "cachePoint" in b)) : v,
  );
}

Deno.test("converse: consecutive user messages are passed through, not merged", () => {
  // Two lines typed while the agent was busy, or two children handing off in one
  // turn, both produce a run of user messages. Converse documents alternation but
  // accepts these (verified live against us.anthropic.claude-opus-4-8), so we do NOT
  // flatten them — the transcript stays the truthful per-sender record.
  const { messages } = toConverse([
    { role: "system", content: "sys" },
    { role: "user", content: "first request" },
    { role: "user", content: "second request" },
    { role: "assistant", content: "ok" },
  ]);
  assertEquals(messages.map((m) => m.role), ["user", "user", "assistant"]);
});

Deno.test("converse: system goes to its own field; tool calls unwrap from OpenAI shape", () => {
  const { system, messages } = unmarked(toConverse([
    { role: "system", content: "be brief" },
    { role: "user", content: "go" },
    {
      role: "assistant",
      content: "",
      tool_calls: [{
        id: "c1",
        type: "function",
        function: { name: "repl_run", arguments: '{"code":"1+1"}' },
      }],
    },
    { role: "tool", tool_call_id: "c1", content: [{ type: "text", text: "2" }] },
  ]));
  assertEquals(system, [{ text: "be brief" }]);
  assertEquals(messages.map((m) => m.role), ["user", "assistant", "user"]);
  assertEquals(messages[1].content[0].toolUse, {
    toolUseId: "c1",
    name: "repl_run",
    input: { code: "1+1" }, // parsed from the JSON *string* OpenAI shape uses
  });
  assertEquals(messages[2].content[0].toolResult.toolUseId, "c1");
});

Deno.test("converse: a block-array user message becomes real content blocks", () => {
  // An `output` message (an exec's own output) and a handoff both carry a ContentBlock[],
  // not a string. Sending `{text: [...]}` for one is a bare `400 {}` from Converse — the
  // shape the whole W4 output path produces every turn.
  const { messages } = toConverse([
    {
      role: "user",
      content: [{ type: "text", text: "[loom] repl:default" }, {
        type: "image",
        media_type: "image/png",
        data: "AAAA",
        // deno-lint-ignore no-explicit-any
      }] as any,
    },
  ]);
  assertEquals(messages[0].content[0], { text: "[loom] repl:default" });
  // BYTES, not the base64 string. Over raw HTTP the string was right — it is what Converse's JSON
  // wants — but the SDK base64-encodes `source.bytes` itself, so passing the string double-encodes it
  // and the model answers `ValidationException: Could not process image`. Verified live both ways
  // against a real PNG on claude-haiku-4-5: string failed, Uint8Array came back "License plate."
  assertEquals(messages[0].content[1], {
    image: { format: "png", source: { bytes: decodeBase64("AAAA") } },
  });
});

Deno.test("converse: parallel tool results are grouped into ONE user message", () => {
  // Two sessions in one turn is the idiom the design invites, so this is the common
  // case, not an edge one: Bedrock rejects a turn whose toolResults are split across
  // messages ("Expected toolResult blocks at messages.N.content").
  const { messages } = toConverse([
    { role: "user", content: "go" },
    {
      role: "assistant",
      content: "",
      tool_calls: [
        { id: "t1", type: "function", function: { name: "repl_run", arguments: "{}" } },
        { id: "t2", type: "function", function: { name: "repl_run", arguments: "{}" } },
        // deno-lint-ignore no-explicit-any
      ] as any,
    },
    // deno-lint-ignore no-explicit-any
    { role: "tool", tool_call_id: "t1", content: [{ type: "text", text: "a" }] as any },
    // deno-lint-ignore no-explicit-any
    { role: "tool", tool_call_id: "t2", content: [{ type: "text", text: "b" }] as any },
    { role: "user", content: "next" },
  ]);
  assertEquals(messages.map((m) => m.role), ["user", "assistant", "user", "user"]);
  const ids = messages[2].content.map((b: { toolResult: { toolUseId: string } }) =>
    b.toolResult.toolUseId
  );
  assertEquals(ids, ["t1", "t2"], "both results in one message, in order");
  assertEquals(messages[3].content[0], { text: "next" }, "the message after them survives");
});

Deno.test("bedrock: a turn with text and one with a tool call both parse", () => {
  const plain = parseTurn({
    output: { message: { content: [{ text: "hi" }] } },
    stopReason: "end_turn",
    usage: { inputTokens: 120, outputTokens: 7, cacheReadInputTokens: 100 },
  });
  assertEquals(plain.text, "hi");
  assertEquals(plain.toolCalls, []);
  // Usage is captured, cache reads included — a total that hides them makes a well-cached
  // run look as costly as a cold one.
  assertEquals(plain.usage, { input: 120, output: 7, cacheRead: 100 });
  const withTool = parseTurn({
    output: {
      message: {
        content: [{ toolUse: { toolUseId: "t1", name: "repl_run", input: { code: "1" } } }],
      },
    },
    stopReason: "tool_use",
  });
  assertEquals(withTool.toolCalls, [{ id: "t1", name: "repl_run", arguments: { code: "1" } }]);
});

Deno.test("bedrock: an empty turn is an error naming stopReason, not a silent park", () => {
  // The failure this reproduces: with no maxTokens set, Converse defaults Anthropic models
  // to 512 tokens. A reasoning-heavy turn spends all of it and returns content with no text
  // block, so the agent wrote nothing to its buffer and parked — indistinguishable, from the
  // outside, from a task it decided to ignore.
  const err = assertThrows(
    () => parseTurn({ output: { message: { content: [] } }, stopReason: "max_tokens" }),
    Error,
  );
  assertStringIncludes(err.message, "max_tokens");
  assertStringIncludes(err.message, "--max-tokens");

  // Reasoning-only content is the same hole: blocks are present, none of them usable.
  assertThrows(
    () => parseTurn({ output: { message: { content: [{ reasoningContent: { text: "hmm" } }] } } }),
    Error,
    "empty turn",
  );
});

Deno.test("cache: points land after the system prompt, on the tail, and where the last request ended", () => {
  // Prompt caching bills only the UNCACHED tail. Verified against Bedrock: a 5604-token prefix
  // behind a cache point billed inputTokens 9 on the second call. Since the transcript is
  // append-only, the whole prefix is cacheable — a system-prompt-only point would leave the
  // other 97% of a long conversation at full price.
  const msgs = [{ role: "system", content: "sys" }];
  for (let i = 0; i < 40; i++) {
    msgs.push({ role: i % 2 ? "assistant" : "user", content: `m${i}` });
  }
  const { system, messages } = toConverse(msgs);

  const isPoint = (b: unknown) => !!(b as { cachePoint?: unknown }).cachePoint;
  assert(isPoint(system.at(-1)!), "the system prompt gets the point that never moves");
  const marked = messages
    .map((m, i) => [i, (m.content as unknown[]).some(isPoint)] as const)
    .filter(([, has]) => has).map(([i]) => i);
  // Four maximum, and Bedrock REJECTS a fifth, so three on the messages plus the system one: the tail,
  // the message before the newest assistant turn (where the previous request ended), and the stride anchor.
  assertEquals(marked, [32, 38, 39], `three message points, got ${marked}`);
});

// The prompt cache is ALWAYS on (round-2 D3): there is no switch, so every request carries its points.
// MUTANT, measured failing: `toConverse`'s old `cache = false` default guarding the points.
Deno.test("cache: always on in toConverse — the system prompt and the tail carry points", () => {
  const { system, messages } = toConverse([
    { role: "system", content: "sys" },
    { role: "user", content: "hi" },
  ]);
  const point = (b: unknown) => !!(b as { cachePoint?: unknown }).cachePoint;
  assert(system.some(point), "the system prompt's point");
  assert(messages.flatMap((m) => m.content as unknown[]).some(point), "the tail's point");
});

Deno.test("cache: the point count never exceeds what Bedrock allows", () => {
  // Five earns `A maximum of 4 blocks with cache_control may be provided`, so the arithmetic
  // that picks positions must never produce more than three (the fourth is the system prompt's).
  for (const n of [0, 1, 2, 7, 8, 9, 100, 1000]) {
    assert(cachePositions(n).size <= 3, `${n} messages produced ${cachePositions(n).size} points`);
  }
  // A short conversation gets one, not zero — otherwise nothing caches until turn 8.
  assertEquals(cachePositions(1).size, 1);
});

Deno.test("cache: every request reads the WHOLE previous request — a point on this tail and on the last one's", () => {
  // The point that matters is the one on the previous request's LAST message: that request wrote its
  // tail there, so this request's read lands on it and only the new messages are billed as a write. A
  // placement that trails the tail (the old stride of 8) bills everything after its point as full-price
  // input on EVERY turn — 12% of 19,349 replayed real requests. Walked as a real tool loop, with parallel
  // tool results and a person interjecting, because those change how many wire messages a turn adds.
  const t: ChatMessage[] = [{ role: "system", content: "sys" }, { role: "user", content: "task" }];
  const pointsOf = (msgs: Record<string, unknown>[]) =>
    msgs.flatMap((m, i) =>
      (m.content as Record<string, unknown>[]).some((b) => b.cachePoint) ? [i] : []
    );
  const strip = (msgs: Record<string, unknown>[]) =>
    JSON.stringify(msgs.map((m) => ({
      ...m,
      content: (m.content as Record<string, unknown>[]).filter((b) => !b.cachePoint),
    })));
  let prev: Record<string, unknown>[] | undefined;
  for (let turn = 0; turn < 30; turn++) {
    const { system, messages } = toConverse(t);
    assert(
      system.some((b) => (b as { cachePoint?: unknown }).cachePoint),
      "the system prompt's point",
    );
    const points = pointsOf(messages);
    assert(
      points.length <= 3,
      `turn ${turn}: ${points.length} message points — four in all is the maximum`,
    );
    assert(points.includes(messages.length - 1), `turn ${turn}: the tail is not cached: ${points}`);
    if (prev) {
      // Append-only on the wire too, or the entry the last request wrote is not a prefix of this one.
      assertEquals(
        strip(messages.slice(0, prev.length)),
        strip(prev),
        `turn ${turn}: the prefix moved`,
      );
      assert(
        points.includes(prev.length - 1),
        `turn ${turn}: nothing reads the last request's tail`,
      );
    }
    prev = messages;
    const id = `c${turn}`;
    const parallel = turn % 5 === 3;
    t.push({
      role: "assistant",
      content: "working",
      tool_calls: [id, ...(parallel ? [id + "b"] : [])].map((x) => ({
        id: x,
        type: "function" as const,
        function: { name: "repl_run", arguments: '{"code":"1"}' },
      })),
    });
    t.push({ role: "tool", tool_call_id: id, name: "repl_run", content: "ok " + turn });
    if (parallel) {
      t.push({ role: "tool", tool_call_id: id + "b", name: "repl_run", content: "ok b" });
    }
    if (turn % 7 === 4) t.push({ role: "user", content: "a person says something" });
  }
});

Deno.test("reasoning: a signed thinking block round-trips, and leads the turn it belongs to", () => {
  // Anthropic extended thinking returns `reasoningContent.reasoningText.{text,signature}` and wants
  // the SIGNATURE back with the block across tool-use turns — so a string-typed field would carry the
  // prose and silently lose the proof. It must also come FIRST in the content array: the thinking
  // belongs to the turn it precedes.
  const turn = parseTurn({
    output: {
      message: {
        content: [
          { reasoningContent: { reasoningText: { text: "let me count", signature: "sig-abc" } } },
          { text: "the answer is 4" },
        ],
      },
    },
    usage: { inputTokens: 10, outputTokens: 5 },
  });
  assertEquals(turn.text, "the answer is 4", "thinking must not leak into the handoff text");
  assertEquals(turn.reasoning, { text: "let me count", signature: "sig-abc" });

  const { messages } = toConverse([
    { role: "user", content: "how much?" },
    { role: "assistant", content: "the answer is 4", reasoning: turn.reasoning },
  ]);
  // deno-lint-ignore no-explicit-any -- the Converse block union is the SDK's; this asserts on shape.
  const blocks = messages[1].content as any[];
  assertEquals(
    blocks[0],
    { reasoningContent: { reasoningText: { text: "let me count", signature: "sig-abc" } } },
    "the thinking block must be first, signature included",
  );
  assertEquals(blocks[1].text, "the answer is 4");
});

Deno.test("transcript timestamps never reach a provider", async () => {
  // Every transcript message carries `at` (when it landed) so a trace can answer "where did the time go".
  // That key MUST NOT go on the wire: an API rejects unknown message fields, and a silent 400 on every
  // call is the failure mode. It is safe because each provider REBUILDS the wire message explicitly rather
  // than spreading the transcript object — this test is what keeps that true when someone adds a provider.
  const msgs = [
    { role: "system", content: "sys", at: 111 },
    { role: "user", content: "hi", at: 222 },
    {
      role: "assistant",
      content: "yo",
      at: 333,
      tool_calls: [{ id: "c1", type: "function", function: { name: "repl_run", arguments: "{}" } }],
    },
    { role: "tool", tool_call_id: "c1", content: "ok", at: 444 },
  ];

  const { toMessages } = await import("../loom/providers/openai.ts");
  const openai = JSON.stringify(toMessages(msgs));
  assert(!/"at"/.test(openai), `openai put \`at\` on the wire: ${openai}`);
  assert(/"hi"/.test(openai), "and it must still carry the content");

  const { toConverse } = await import("../loom/providers/bedrock.ts");
  const bedrock = JSON.stringify(toConverse(msgs));
  assert(!/"at"/.test(bedrock), `bedrock put \`at\` on the wire: ${bedrock}`);
  assert(/"hi"/.test(bedrock), "and it must still carry the content");

  // And WHO WROTE IT (`from`, `about`), which rides beside `at`. Checked at the ADAPTER as well as on the
  // body below, because on Bedrock the body alone cannot see an adapter that spreads the message: the SDK's
  // serialiser drops unknown members itself (measured — `{ ...m, role, content }` in `toConverse` still
  // sends a clean body). That is a second layer, not a reason to lean on it.
  const sent = storedTranscript();
  for (
    const [who, wire] of [["openai", toMessages(sent)], [
      "bedrock",
      toConverse(sent),
    ]] as const
  ) {
    const found = keysIn(wire);
    for (const k of ["from", "about", "at", "seq", "shown"]) {
      assert(
        !found.has(k),
        `${who} built \`${k}\` into its wire messages: ${JSON.stringify(wire)}`,
      );
    }
  }
});

Deno.test({
  name: "bedrock: who wrote a message (`from`, `about`) never reaches the request body",
  // The SDK's node HTTP handler pools keep-alive sockets it owns; the server is shut down in `finally`.
  // Same local-endpoint technique as `prewire_stall_test.ts`: the real client, real SigV4, a local server.
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const bodies: string[] = [];
    const server = Deno.serve(
      { hostname: "127.0.0.1", port: 0, onListen: () => {} },
      async (req) => {
        bodies.push(await req.text());
        return converseTextResponse("ok");
      },
    );
    try {
      await withFakeAws(`http://127.0.0.1:${server.addr.port}`, async () => {
        const sent = storedTranscript();
        assert(
          sent.some((m) => m.from === "loom" && m.about),
          "precondition: the fixture carries the fields",
        );
        assert(sent.some((m) => m.shown), "precondition: and a reply's snapshot map");
        // Cache ON, the shipped default, so the body is the one production sends.
        const turn = await new BedrockProvider("test-model", 16).generate(sent, []);
        assertEquals(turn.text, "ok", "precondition: the local endpoint answered");
        const body = JSON.parse(bodies[0]);
        // The WHOLE inference config: no `temperature` (modes round 2 — an opt-in nobody set, and one
        // newer models refuse outright).
        assertEquals(body.inferenceConfig, { maxTokens: 16 });
        const found = keysIn(body.messages);
        for (const k of ["from", "about", "at", "seq", "shown"]) {
          assert(!found.has(k), `\`${k}\` reached the bedrock body: ${bodies[0]}`);
        }
        assertStringIncludes(
          bodies[0],
          "[loom] agent:scout idle",
          "the model still reads the marker",
        );
      });
    } finally {
      await server.shutdown();
    }
  },
});

Deno.test("converse: no blank text reaches the wire — the two rules Bedrock and Anthropic enforce", () => {
  // Measured live 2026-09-25 (haiku-4-5): a "" text block anywhere is refused by Bedrock, and a message whose
  // only content is whitespace text is refused by Anthropic. Either is re-sent, and refused, forever.
  // Built through the REAL path: `render` is what turns a queued message into a transcript entry, and
  // `workers.x.stdin("")` reaches it with text "".
  const at = 0;
  const { messages } = toConverse([
    render({ kind: "input", from: "user", name: "user", at, seq: 0, text: "" }),
    { role: "assistant", content: "\n" },
    render({ kind: "input", from: "user", name: "user", at, seq: 0, text: "  \n" }),
    { role: "assistant", content: "ok" },
    { role: "user", content: [{ type: "text", text: "real" }, { type: "text", text: "" }] },
  ]);
  for (const [i, m] of messages.entries()) {
    const texts = m.content.filter((b: { text?: string }) => typeof b.text === "string");
    for (const b of texts) assert(b.text !== "", "a blank text block at messages." + i);
    assert(
      texts.some((b: { text: string }) => b.text.trim()),
      "nothing but whitespace at messages." + i,
    );
  }
  assertEquals(messages[0].content[0], { text: "(empty message)" });
  assertEquals(messages[1].content[0], { text: "(no text)" });
  assertEquals(messages[4].content.slice(0, 1), [{ text: "real" }]);
});

Deno.test("converse: whitespace beside real content is left alone — both measured accepted", () => {
  const call = { id: "a1", type: "function", function: { name: "echo", arguments: "{}" } };
  const { messages } = unmarked(toConverse([
    {
      role: "user",
      content: [{ type: "text", text: "[loom] repl:x\n" }, { type: "text", text: " " }],
    },
    { role: "assistant", content: "\n\n", tool_calls: [call] },
  ]));
  assertEquals(messages[0].content, [{ text: "[loom] repl:x\n" }, { text: " " }]);
  assertEquals(messages[1].content[0], { text: "\n\n" });
});

// ── cache TTLs (tracking:prompt-cache, "The TTL strategy") ──────────────────────────

/** [message index, ttl] of every cache point, in wire order; the system prompt's as index -1. */
function ttlsOf(wire: { system: Record<string, unknown>[]; messages: Record<string, unknown>[] }) {
  const out: [number, unknown][] = [];
  const of = (b: Record<string, unknown>) => (b.cachePoint as { ttl?: unknown }).ttl;
  for (const b of wire.system) if (b.cachePoint) out.push([-1, of(b)]);
  wire.messages.forEach((m, i) => {
    for (const b of m.content as Record<string, unknown>[]) if (b.cachePoint) out.push([i, of(b)]);
  });
  return out;
}

/** user/assistant alternating, `n` wire messages after the system prompt. */
function alternating(n: number): ChatMessage[] {
  const t: ChatMessage[] = [{ role: "system", content: "sys" }];
  for (let i = 0; i < n; i++) t.push({ role: i % 2 ? "assistant" : "user", content: "m" + i });
  return t;
}

Deno.test("ttl: the stride point and the system prompt are 1h, the tail and the previous tail 5m", () => {
  // 21 messages: tail 20, previous tail 18 (before the newest assistant, 19), stride point 16.
  // MUTANT: every point 1h (cacheTtls ignoring the anchor) — the moving points come out 1h and this fails.
  assertEquals(ttlsOf(toConverse(alternating(21), undefined, true)), [
    [-1, "1h"],
    [16, "1h"],
    [18, "5m"],
    [20, "5m"],
  ]);
});

Deno.test("ttl: a tail ON a stride message is 5m; the NEXT request puts the 1h marker on it (the upgrade)", () => {
  // 17 messages: the tail IS the new stride point 16. It is written at 5m, as a tail (Xiaohu, 2026-09-27:
  // no all-1h request); nothing before it is 1h, so the order holds.
  // MUTANT: the approved-then-dropped special case (a tail on a stride makes the request all 1h) — fails.
  assertEquals(ttlsOf(toConverse(alternating(17), undefined, true)), [
    [-1, "1h"],
    [14, "5m"],
    [16, "5m"],
  ]);
  // 19 messages: the next request. Its previous tail is 16, the stride point: 1h, AT the cache hit, so
  // it bills no 1h write (B - A = 0) and writes a 1-hour entry there (a breakpoint writes its entry).
  // MUTANT: the stride point 5m whenever it is also the previous tail — [16, "5m"] and this fails.
  assertEquals(ttlsOf(toConverse(alternating(19), undefined, true)), [
    [-1, "1h"],
    [16, "1h"],
    [18, "5m"],
  ]);
  // A one-message conversation: its only point is the tail (stride point 0), so 5m.
  assertEquals(ttlsOf(toConverse(alternating(1), undefined, true)), [[-1, "1h"], [0, "5m"]]);
});

Deno.test("ttl: a request that CROSSES a stride with its tail past it keeps the order — the old tail is 1h", () => {
  // Parallel tool results: the previous request ended at 14, this one adds three results and the tail is 17.
  // So the stride point 16 lies between the previous tail and the tail, and a 5m point at 14 would come
  // before a 1h one — the documented order forbids it. 14 is the cache hit, so its 1h mark bills nothing.
  // MUTANT: moving points always 5m — [14, "5m"] and this fails.
  const at = cacheTtls(cachePositions(18, 15), 18, true);
  assertEquals([...at].sort((a, b) => a[0] - b[0]), [[14, "1h"], [16, "1h"], [17, "5m"]]);
});

Deno.test("ttl: over a long run, 5m never precedes 1h, the tail is 5m, and every stride point gets its 1h marker", () => {
  // The tool loop of the placement test above: parallel tool results and a person interjecting change
  // how many wire messages a turn adds, so the tail lands on, before and past stride points.
  // MUTANTS, each fails here: moving points always 5m (a crossing puts 5m before 1h); a tail on a stride
  // point 1h; the stride point never 1h.
  const t: ChatMessage[] = [{ role: "system", content: "sys" }, { role: "user", content: "task" }];
  const seenStride = new Set<number>();
  const marked = new Set<number>(); // stride points that some request carried as 1h
  let onStride = 0, crossed = 0;
  for (let turn = 0; turn < 80; turn++) {
    const wire = toConverse(t, undefined, true);
    const pts = ttlsOf(wire);
    const n = wire.messages.length;
    const anchor = Math.floor((n - 1) / 8) * 8;
    assertEquals(pts[0], [-1, "1h"], "turn " + turn + ": the system prompt is 1h");
    const order = pts.map(([, ttl]) => ttl);
    const firstShort = order.indexOf("5m");
    if (firstShort >= 0) {
      assert(
        !order.slice(firstShort).includes("1h"),
        "turn " + turn + ": 5m before 1h: " + JSON.stringify(pts),
      );
    }
    assert(order.every((x) => x === "1h" || x === "5m"), "turn " + turn + ": a point with no ttl");
    assertEquals(pts.at(-1), [n - 1, "5m"], "turn " + turn + ": the tail");
    for (const [i, ttl] of pts) {
      if (i >= 0 && i < n - 1) {
        // A stride point that IS the tail is 5m, and then nothing before it needs 1h.
        const hour = anchor < n - 1 && i <= anchor;
        assertEquals(ttl, hour ? "1h" : "5m", "turn " + turn + ": point " + i);
      }
    }
    if (!seenStride.has(anchor)) {
      seenStride.add(anchor);
      if (anchor === n - 1) onStride++;
      else crossed++;
    }
    if (anchor < n - 1) marked.add(anchor);
    const id = "c" + turn;
    const parallel = turn % 5 === 3;
    t.push({
      role: "assistant",
      content: "working",
      tool_calls: [id, ...(parallel ? [id + "b"] : [])].map((x) => ({
        id: x,
        type: "function" as const,
        function: { name: "repl_run", arguments: '{"code":"1"}' },
      })),
    });
    t.push({ role: "tool", tool_call_id: id, name: "repl_run", content: "ok " + turn });
    if (parallel) {
      t.push({ role: "tool", tool_call_id: id + "b", name: "repl_run", content: "ok b" });
    }
    if (turn % 7 === 4) t.push({ role: "user", content: "a person says something" });
  }
  // Both kinds of stride arrival happened, so the walk exercised both rules; and every stride point but
  // the newest (which may still be the tail) was carried as 1h by some request — the upgrade's marker.
  assert(onStride > 3 && crossed > 3, "on a stride " + onStride + ", crossing past one " + crossed);
  const strides = [...seenStride].sort((a, b) => a - b).slice(0, -1);
  assertEquals(strides.filter((x) => !marked.has(x)), [], "stride points never marked 1h");
});

Deno.test("ttl: only models that take it — the list the AWS guide gives, Bedrock and Anthropic ids alike", () => {
  for (
    const m of [
      "us.anthropic.claude-opus-5-5",
      "us.anthropic.claude-opus-5",
      "anthropic.claude-opus-4-5-20251101-v1:0",
      "us.anthropic.claude-sonnet-4-5-20250929-v1:0",
      "us.anthropic.claude-sonnet-5",
      "global.anthropic.claude-haiku-4-5-20251001-v1:0",
      "us.anthropic.claude-fable-5",
      "claude-opus-4-5",
      "us.anthropic.claude-opus-5[1m]",
    ]
  ) assert(acceptsTtl(m), m + " takes ttl");
  for (
    const m of [
      "test-model",
      "us.anthropic.claude-opus-4-1-20250805-v1:0",
      "anthropic.claude-sonnet-4-20250514-v1:0",
      "anthropic.claude-3-7-sonnet-20250219-v1:0",
      "us.anthropic.claude-haiku-4-2",
      "us.anthropic.claude-opus-4-50",
      "meta.llama3-70b-instruct-v1:0",
    ]
  ) assert(!acceptsTtl(m), m + " does not");
});

Deno.test("ttl: without it the request is today's, byte for byte", () => {
  for (const n of [1, 9, 17, 21, 40]) {
    const t = alternating(n);
    // MUTANT: ttlField always writing a ttl ("5m" for none) — the bytes differ and this fails.
    assertEquals(
      JSON.stringify(toConverse(t, undefined, false)),
      JSON.stringify(toConverse(t)),
    );
    assert(!JSON.stringify(toConverse(t)).includes('"ttl"'), n + ": a ttl with long off");
  }
});

Deno.test("ttl: the 1h part of a write is read from cacheDetails", () => {
  const turn = (usage: Record<string, unknown>) =>
    parseTurn({ output: { message: { content: [{ text: "ok" }] } }, usage }).usage;
  // Measured on Opus 5.5 (probe X1): write 6780 = 1h 4916 + 5m 1864.
  assertEquals(
    turn({
      inputTokens: 4,
      outputTokens: 1,
      cacheWriteInputTokens: 6780,
      cacheDetails: [{ ttl: "1h", inputTokens: 4916 }, { ttl: "5m", inputTokens: 1864 }],
    }),
    { input: 4, output: 1, cacheWrite: 6780, cacheWrite1h: 4916 },
  );
  assertEquals(turn({ inputTokens: 4, outputTokens: 1, cacheWriteInputTokens: 9 }), {
    input: 4,
    output: 1,
    cacheWrite: 9,
  });
});

// Points ONLY where the model takes them (`acceptsCachePoints`), as `acceptsTtl` gates their lifetimes.
// Measured 2026-09-29: DeepSeek, Qwen, GLM, Devstral, MiniMax, gpt-oss and Kimi K2.5 REFUSE a request with
// points ("did not allow prompt caching"), Kimi K3 too ("doesn't support the cachePoint field"); Claude
// and Nova accept them, and Nova writes the cache.
Deno.test("cache: points only for a model that takes them — Claude and Nova ids, Bedrock and Anthropic alike", () => {
  for (
    const m of [
      "us.anthropic.claude-opus-5-5",
      "us.anthropic.claude-sonnet-4-20250514-v1:0",
      "global.anthropic.claude-haiku-4-5-20251001-v1:0",
      "claude-opus-4-5",
      "us.amazon.nova-pro-v1:0",
      "amazon.nova-micro-v1:0",
      "us.amazon.nova-2-lite-v1:0",
    ]
  ) assert(acceptsCachePoints(m), m + " takes points");
  for (
    const m of [
      "deepseek.v3.2",
      "qwen.qwen3-coder-480b-a35b-v1:0",
      "zai.glm-4.7",
      "mistral.devstral-2-123b",
      "minimax.minimax-m2.5",
      "openai.gpt-oss-120b-1:0",
      "moonshotai.kimi-k2.5",
      "us.moonshotai.kimi-k3",
      "meta.llama3-70b-instruct-v1:0",
      "test-model",
    ]
  ) assert(!acceptsCachePoints(m), m + " takes none");
});

// The gate is EXACT, both directions, on the last measurement: `tools/bedrock_cache_probe.ts` sent every
// text model and inference profile in us-west-2 and us-east-1 a ~5.5k-token request with a cachePoint,
// and recorded which accepted it AND read it back. A model gated OUT that reads (a silent cost regression)
// fails here as surely as one gated IN that refuses (every request refused). Re-run the probe when Bedrock
// changes; a model it adds or moves then fails this test instead of changing the bill.
// MUTANT: `|deepseek\.` added to the regex — deepseek.v3.2 (rejected) is gated in and this fails.
Deno.test("cache: the gate EQUALS the probe — points for exactly the ids measured to accept AND read them", async () => {
  const probe = JSON.parse(
    await Deno.readTextFile(new URL("../tools/bedrock_cache_probe.json", import.meta.url)),
  ) as { results: { region: string; id: string; skipped?: string; cachePoint?: string }[] };
  const measured = probe.results.filter((r) => !r.skipped);
  const wrong = measured
    .filter((r) => acceptsCachePoints(r.id) !== (r.cachePoint === "reads"))
    .map((r) => r.region + " " + r.id + ": measured " + r.cachePoint);
  assertEquals(wrong, []);
  // Not vacuous: both directions, Claude and Nova among the ones that read.
  const reads = measured.filter((r) => r.cachePoint === "reads").map((r) => r.id);
  assert(reads.some((id) => id.includes("claude-")) && reads.some((id) => id.includes("nova-")));
  assert(measured.some((r) => r.cachePoint === "rejected"), "no model measured refusing points");
});

Deno.test({
  name:
    "cache: the provider sends points to Claude and Nova, and to DeepSeek, Qwen or Kimi a request with NONE",
  // The real client and SigV4 against a local endpoint, as the ttl test below.
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const bodies: string[] = [];
    const server = Deno.serve(
      { hostname: "127.0.0.1", port: 0, onListen: () => {} },
      async (req) => {
        bodies.push(await req.text());
        return converseTextResponse("ok");
      },
    );
    try {
      await withFakeAws("http://127.0.0.1:" + server.addr.port, async () => {
        const t = alternating(21);
        const withPoints = ["us.anthropic.claude-opus-5-5", "us.amazon.nova-pro-v1:0"];
        const without = [
          "deepseek.v3.2",
          "qwen.qwen3-coder-480b-a35b-v1:0",
          "us.moonshotai.kimi-k3",
        ];
        for (const m of [...withPoints, ...without]) {
          await new BedrockProvider(m, 16).generate(t, []);
        }
        const sent = bodies.map((b) => JSON.parse(b));
        const points = (b: { system: unknown[]; messages: { content: unknown[] }[] }) =>
          [...b.system, ...b.messages.flatMap((m) => m.content)].filter((x) =>
            !!(x as { cachePoint?: unknown }).cachePoint
          ).length;
        // MUTANT: the regex without `amazon\.nova-` — Nova's body has 0 points and this fails.
        assertEquals(
          sent.slice(0, 2).map(points),
          [4, 4],
          "Claude and Nova: the system point and three more",
        );
        // What `--no-cache` sent before round-2 D3: today's request with every point block taken out.
        const bare = toConverse(t);
        const strip = (bs: unknown[]) =>
          bs.filter((x) => !(x as { cachePoint?: unknown }).cachePoint);
        const noCache = JSON.stringify({
          system: strip(bare.system),
          messages: bare.messages.map((m) => ({ ...m, content: strip(m.content as unknown[]) })),
        });
        without.forEach((m, i) => {
          const b = sent[2 + i];
          // MUTANT: pass `true` for `acceptsCachePoints(this.modelId)` in `generate` — points here, fails.
          assert(!bodies[2 + i].includes("cachePoint"), m + ": no cachePoint anywhere in the body");
          assertEquals(JSON.stringify({ system: b.system, messages: b.messages }), noCache, m);
        });
      });
    } finally {
      await server.shutdown();
    }
  },
});

Deno.test({
  name:
    "ttl: the provider sends it for a ttl model — every agent's call alike — and never for another",
  // The real client and SigV4 against a local endpoint, as the test above.
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const bodies: string[] = [];
    const server = Deno.serve(
      { hostname: "127.0.0.1", port: 0, onListen: () => {} },
      async (req) => {
        bodies.push(await req.text());
        return converseTextResponse("ok");
      },
    );
    try {
      await withFakeAws("http://127.0.0.1:" + server.addr.port, async () => {
        const t = alternating(21);
        const opus = "us.anthropic.claude-opus-5-5";
        await new BedrockProvider(opus, 16).generate(t, []);
        // A model that takes points but no ttl (a model with no points is the next test's subject).
        await new BedrockProvider("us.anthropic.claude-sonnet-4-20250514-v1:0", 16).generate(t, []);
        const [ttlModel, other] = bodies.map((b) => JSON.parse(b));
        assertEquals(ttlsOf(ttlModel), [[-1, "1h"], [16, "1h"], [18, "5m"], [20, "5m"]]);
        // MUTANT: drop "acceptsTtl(...)" (pass true) — the other model's body carries ttl and this fails.
        assertEquals(ttlsOf(other), [[-1, undefined], [16, undefined], [18, undefined], [
          20,
          undefined,
        ]]);
        assertEquals(
          JSON.stringify({ system: other.system, messages: other.messages }),
          JSON.stringify(toConverse(t)),
          "a model without ttl: today's request, byte for byte",
        );
      });
    } finally {
      await server.shutdown();
    }
  },
});

// ISSUE #5, PART (c) OF #1: once a kind's per-request count is FULL, the prefix changes at the OLDEST
// still-sent attachment on every turn, and the tail/previous/stride points all sit after it - so they
// never read. Measured on Terminal-Bench 2 `financial-document-processor` (6 PDFs, Bedrock's 5-document
// cap): cache-read share 0.17 with those points, 0.87 with the fourth point pinned to `stableEnd`.
Deno.test("cache: stableEnd names the message before the oldest still-sent attachment, and -1 below the cap", () => {
  const doc = { document: { format: "pdf" } };
  const msg = (blocks: unknown[]) => ({ content: blocks });
  const limits = { document: { perRequest: 2 }, image: { perRequest: null } };
  // TWO documents, cap two: full, and the oldest is at message 1, so the stable end is message 0.
  assertEquals(stableEnd([msg([{ text: "a" }]), msg([doc]), msg([doc])], limits), 0);
  // ONE document: nothing is full, so nothing is pinned and the stride anchor answers as before.
  assertEquals(stableEnd([msg([{ text: "a" }]), msg([doc])], limits), -1);
  // A DOCUMENT NESTED IN A toolResult BELONGS TO THE MESSAGE THAT CARRIES IT - a Converse message is the
  // unit a cache point attaches to, so a nested one must be counted on the wire, not skipped.
  assertEquals(
    stableEnd([
      msg([{ text: "a" }]),
      msg([{ toolResult: { toolUseId: "t1", content: [doc] } }]),
      msg([doc]),
    ], limits),
    0,
  );
  // THE EARLIEST WINS when both kinds are full: a point after the earlier one is inside the region the
  // next request changes, so it would never read.
  const both = { document: { perRequest: 1 }, image: { perRequest: 1 } };
  assertEquals(
    stableEnd([msg([{ text: "a" }]), msg([{ image: { format: "png" } }]), msg([doc])], both),
    0,
  );
});

// THE CONTROL: a conversation that never fills the cap must be BYTE-IDENTICAL to what it was before
// `stableEnd` existed. A gate that cannot go red is not a gate, and a change that cannot be inert is
// not a small one.
Deno.test("cache: a conversation below every cap carries the points it always did", () => {
  const doc = (n: number) => ({
    type: "document",
    format: "pdf",
    media_type: "application/pdf",
    name: "d" + n,
    data: "JVBERi0xLjQ=",
  });
  const msgs: { role: string; content: unknown }[] = [{ role: "system", content: "sys" }];
  for (let i = 1; i <= 3; i++) {
    msgs.push({ role: "user", content: [{ type: "text", text: "read " + i }, doc(i)] });
    msgs.push({ role: "assistant", content: [{ type: "text", text: "ok " + i }] });
  }
  const { messages } = toConverse(msgs);
  const isPoint = (b: unknown) => !!(b as { cachePoint?: unknown }).cachePoint;
  const marked = messages
    .map((m, i) => [i, (m.content as unknown[]).some(isPoint)] as const)
    .filter(([, has]) => has).map(([i]) => i);
  // Three documents under a cap of five: the stride anchor at 0, the previous request's end, and the tail.
  assertEquals(marked, [0, 4, 5], `the stride anchor still answers, got ${marked}`);
});
