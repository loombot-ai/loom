// The Anthropic provider against the REAL Messages API — the things no fake can settle, because the fake
// was written from the documentation and these are the documentation's claims.
//
// SKIPPED unless ANTHROPIC_API_KEY is set (each test is then reported `ignored`, and a line on stderr says
// why). With a key:
//
//   ANTHROPIC_API_KEY=sk-ant-… deno test -A tests/anthropic_live_test.ts < /dev/null
//
// Optional: LOOM_LIVE_ANTHROPIC_MODEL (default claude-haiku-4-5, the cheap one), LOOM_LIVE_ANTHROPIC_OPUS
// (default claude-opus-5 — the model Bedrock sends adaptive thinking to, for the signature round trip),
// LOOM_LIVE_ANTHROPIC_URL (a proxy, as in anthropic:MODEL@URL). Costs cents: every prompt is tiny except
// the cache test's ~6k-token system prompt, sent twice.//
// NOT IN THE DEFAULT SUITE (2026-10-13, Xiaohu: "these tests should be separated out — not run because
// a key exists, but because they are really needed; normally they do not run"). `deno task test` and
// `tools/test_changed.ts` both refuse this file, and a key in the environment is not consent. It runs
// ONLY from its own task:
//
//   ANTHROPIC_API_KEY=sk-ant-… deno task test:live
//
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { AnthropicProvider } from "../../loom/providers/anthropic.ts";
import type { ChatMessage } from "../../loom/providers/types.ts";

const key = Deno.env.get("ANTHROPIC_API_KEY");
const model = Deno.env.get("LOOM_LIVE_ANTHROPIC_MODEL") ?? "claude-haiku-4-5";
const opus = Deno.env.get("LOOM_LIVE_ANTHROPIC_OPUS") ?? "claude-opus-5";
const baseUrl = Deno.env.get("LOOM_LIVE_ANTHROPIC_URL") || undefined;
if (!key) {
  console.error(
    "anthropic_live_test: ANTHROPIC_API_KEY is not set — every live test is SKIPPED (reported as ignored)",
  );
}
const live = (name: string, fn: () => Promise<void>) =>
  Deno.test({ name: "live anthropic: " + name, ignore: !key, fn });
const provider = (m = model) => new AnthropicProvider(m, { baseUrl, apiKey: key, maxTokens: 1024 });
const user = (content: unknown): ChatMessage => ({ role: "user", content });

// ── fixtures that must be REAL files: a model refuses a fake PNG, a parser a fake PDF ───────────

function crc32(bytes: Uint8Array): number {
  let c = ~0;
  for (const b of bytes) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

async function png(w: number, h: number, rgb: [number, number, number]): Promise<string> {
  const raw = new Uint8Array(h * (1 + 3 * w));
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) raw.set(rgb, y * (1 + 3 * w) + 1 + 3 * x);
  }
  const idat = new Uint8Array(
    await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream("deflate")))
      .arrayBuffer(),
  );
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    const v = new DataView(out.buffer);
    v.setUint32(0, data.length);
    out.set(new TextEncoder().encode(type), 4);
    out.set(data, 8);
    v.setUint32(8 + data.length, crc32(out.slice(4, 8 + data.length)));
    return out;
  };
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, w);
  v.setUint32(4, h);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", idat),
    chunk("IEND", new Uint8Array()),
  ];
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) all.set(p, at), at += p.length;
  return btoa(Array.from(all, (c) => String.fromCharCode(c)).join(""));
}

/** A one-page PDF saying `text`, with a correct xref table. */
function pdf(text: string): string {
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 4 0 R " +
    "/Resources << /Font << /F1 5 0 R >> >> >>",
    "", // the stream, below
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  const stream = "BT /F1 24 Tf 20 60 Td (" + text + ") Tj ET";
  objs[3] = "<< /Length " + stream.length + " >>\nstream\n" + stream + "\nendstream";
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(body.length);
    body += (i + 1) + " 0 obj\n" + o + "\nendobj\n";
  });
  const xref = body.length;
  body += "xref\n0 " + (objs.length + 1) + "\n0000000000 65535 f \n" +
    offsets.map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("") +
    "trailer\n<< /Size " + (objs.length + 1) + " /Root 1 0 R >>\nstartxref\n" + xref + "\n%%EOF\n";
  return btoa(body);
}

// ── what the live run exercises ──────────────────────────────────────────────────────────────────

live("a plain turn STREAMS (many events) and reports usage", async () => {
  let events = 0;
  const t = await provider().generate(
    [user("Count from 1 to 30, comma-separated, nothing else.")],
    [],
    { onEvent: () => events++ },
  );
  assertStringIncludes(t.text, "30");
  assert(events > 5, `only ${events} events — is it streaming?`);
  assert(t.usage!.input > 0 && t.usage!.output > 0, JSON.stringify(t.usage));
});

live("a tool call and its result round-trip, loom's tool schema as input_schema", async () => {
  const tools = [{
    name: "add",
    description: "Add two numbers.",
    parameters: {
      type: "object",
      properties: { a: { type: "number" }, b: { type: "number" } },
      required: ["a", "b"],
    },
  }];
  const p = provider();
  const ask = user("Use the add tool to add 2 and 3. Then say the result.");
  const t = await p.generate([ask], tools);
  assertEquals(t.toolCalls.length, 1, t.text);
  assertEquals(t.toolCalls[0].name, "add");
  assertEquals(t.toolCalls[0].arguments, { a: 2, b: 3 });
  const t2 = await p.generate([
    ask,
    {
      role: "assistant",
      content: t.text,
      tool_calls: [{
        id: t.toolCalls[0].id,
        type: "function",
        function: { name: "add", arguments: JSON.stringify(t.toolCalls[0].arguments) },
      }],
    },
    { role: "tool", tool_call_id: t.toolCalls[0].id, content: "5", meta: { elapsed_ms: 1 } },
  ], tools);
  assertStringIncludes(t2.text, "5");
});

live("prompt caching: the second identical request READS what the first wrote", async () => {
  // Past Haiku 4.5's 4096-token minimum cacheable prefix.
  const system = "You are a terse assistant. " + "Loom is a harness for agents. ".repeat(900);
  const msgs: ChatMessage[] = [{ role: "system", content: system }, user("Say OK.")];
  const p = provider();
  const a = await p.generate(msgs, []);
  const b = await p.generate(msgs, []);
  assert((a.usage!.cacheWrite ?? 0) + (a.usage!.cacheRead ?? 0) > 4000, JSON.stringify(a.usage));
  assert((b.usage!.cacheRead ?? 0) > 4000, "no cache read: " + JSON.stringify(b.usage));
  assert(b.usage!.input < 100, "the cached prefix was billed as input: " + JSON.stringify(b.usage));
});

live("an image and a PDF as native blocks, and a text document", async () => {
  const t = await provider().generate([user([
    {
      type: "text",
      text:
        "Three answers, one per line: the colour of the image, the word in the PDF, the word in the text document.",
    },
    { type: "image", media_type: "image/png", data: await png(64, 64, [255, 0, 0]) },
    {
      type: "document",
      format: "pdf",
      media_type: "application/pdf",
      name: "word",
      data: pdf("PAPAYA"),
    },
    {
      type: "document",
      format: "txt",
      media_type: "text/plain",
      name: "note",
      data: btoa("The word is QUINCE."),
    },
  ])], []);
  const said = t.text.toUpperCase();
  assertStringIncludes(said, "RED");
  assertStringIncludes(said, "PAPAYA");
  assertStringIncludes(said, "QUINCE");
});

live("a bad key is an error naming ANTHROPIC_API_KEY, not retried", async () => {
  const t0 = Date.now();
  const err = await new AnthropicProvider(model, { baseUrl, apiKey: "sk-ant-not-a-key" })
    .generate([user("hi")], []).then(() => null, (e) => e);
  assertStringIncludes(String(err), "ANTHROPIC_API_KEY");
  assert(Date.now() - t0 < 5_000, "a 401 was retried");
});

live(
  "thinking: Opus 5's signed thinking goes back with its signature and the next turn is accepted",
  async () => {
    const p = provider(opus);
    const tools = [{
      name: "lookup",
      description: "Look a word up.",
      parameters: { type: "object", properties: { word: { type: "string" } }, required: ["word"] },
    }];
    const ask = user("Think about it, then call lookup with the word 'loom'.");
    const t = await p.generate([ask], tools);
    assert(t.reasoning?.signature, "no signed thinking came back: " + JSON.stringify(t.reasoning));
    assert(t.toolCalls.length === 1, t.text);
    const t2 = await p.generate([
      ask,
      {
        role: "assistant",
        content: t.text,
        reasoning: t.reasoning,
        tool_calls: [{
          id: t.toolCalls[0].id,
          type: "function",
          function: { name: "lookup", arguments: JSON.stringify(t.toolCalls[0].arguments) },
        }],
      },
      { role: "tool", tool_call_id: t.toolCalls[0].id, content: "a frame for weaving" },
    ], tools);
    assert(t2.text || t2.toolCalls.length, "the signed history was accepted and answered");
  },
);
