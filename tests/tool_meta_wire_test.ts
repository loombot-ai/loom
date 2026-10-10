// A tool result's METADATA reaches each provider as its own part, after the value, never glued INTO it
// (`loom/providers/tool_meta.ts`). Asserted on the BODY a local server received from the real SDK — the
// AWS client with real SigV4, the official OpenAI client — because that is what leaves the machine.
//
// The value is JSON ending in `}` on purpose: that is the case the glued format made ambiguous, since
// `{"answer":{"ok":true}}{"elapsed_ms":273,...}` has no boundary a reader could find without knowing it.
import { assertEquals, assertStringIncludes } from "@std/assert";
import { BedrockProvider } from "../loom/providers/bedrock.ts";
import { OpenAIProvider } from "../loom/providers/openai.ts";
import { metaLine } from "../loom/providers/tool_meta.ts";
import { toolSchemas } from "../loom/worker/agent.ts";
import { completionSseResponse, converseTextResponse } from "./fixtures/fake_streams.ts";

// deno-lint-ignore no-explicit-any
type Json = any;

const VALUE = '{"answer":{"ok":true}}';
const META = { elapsed_ms: 273, procs_free: 7, returned: true };
const LINE = '[meta] {"elapsed_ms":273,"procs_free":7,"returned":true}';

/** A stored transcript whose one tool result carries `content` and the metadata FIELD beside it. */
function transcript(content: Json[]): Json[] {
  return [
    { role: "user", content: "go" },
    {
      role: "assistant",
      content: "",
      tool_calls: [{ id: "t1", type: "function", function: { name: "repl_run", arguments: "{}" } }],
    },
    { role: "tool", name: "repl_run", tool_call_id: "t1", content, meta: META },
  ];
}

const PNG = "iVBORw0KGgo="; // bytes are never decoded as an image on either path here

async function bedrockBody(sent: Json[]): Promise<Json> {
  const bodies: string[] = [];
  const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, async (req) => {
    bodies.push(await req.text());
    return converseTextResponse("ok");
  });
  // TOLD where to point (`AwsTarget`), rather than swapping nine process-global variables around the
  // call. The env version of this block raced every sibling file under `deno test --parallel` — one
  // process, one environment — and needed `withFakeAws`'s lock to be safe. An argument needs nothing.
  try {
    const turn = await new BedrockProvider("test-model", 16, undefined, undefined, true, {
      endpoint: `http://127.0.0.1:${server.addr.port}`,
      region: "us-west-2",
      credentials: () => Promise.resolve({ accessKeyId: "AKIATEST", secretAccessKey: "secret" }),
    }).generate(sent, []);
    assertEquals(turn.text, "ok", "precondition: the local endpoint answered");
    return JSON.parse(bodies[0]);
  } finally {
    await server.shutdown();
  }
}

async function openaiBody(sent: Json[]): Promise<Json> {
  const bodies: Json[] = [];
  const server = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen: () => {} }, async (req) => {
    bodies.push(await req.json());
    return completionSseResponse({ choices: [{ message: { role: "assistant", content: "ok" } }] });
  });
  try {
    const p = new OpenAIProvider("m", `http://127.0.0.1:${server.addr.port}/v1`, "k");
    const turn = await p.generate(sent, []);
    assertEquals(turn.text, "ok", "precondition: the local endpoint answered");
    return bodies[0];
  } finally {
    await server.shutdown();
  }
}

const sanitize = { sanitizeOps: false, sanitizeResources: false };

Deno.test({
  name: "bedrock body: the value's blocks, then the metadata as its OWN block, on its own line",
  ...sanitize,
  fn: async () => {
    const body = await bedrockBody(transcript([{ type: "text", text: VALUE }]));
    const inner = body.messages[2].content[0].toolResult.content;
    // In order: the value exactly as returned, then the metadata. The newline is not decoration —
    // Converse concatenates adjacent blocks with no separator (measured, see tool_meta.ts).
    assertEquals(inner, [{ text: VALUE }, { text: "\n" + LINE }]);
    // The value round-trips EXACTLY: the block parses back to what the code returned.
    assertEquals(JSON.parse(inner[0].text), { answer: { ok: true } });
  },
});

Deno.test({
  name: "bedrock body: an image value keeps its place; the metadata still comes last",
  ...sanitize,
  fn: async () => {
    const body = await bedrockBody(transcript([
      { type: "text", text: VALUE },
      { type: "image", media_type: "image/png", data: PNG },
    ]));
    const inner = body.messages[2].content[0].toolResult.content;
    assertEquals(inner.map((b: Json) => Object.keys(b)[0]), ["text", "image", "text"]);
    assertEquals(inner[0].text, VALUE);
    assertEquals(inner[2].text, "\n" + LINE);
  },
});

Deno.test({
  name: "bedrock body: a result with NO value is the metadata line alone, with no blank line",
  ...sanitize,
  fn: async () => {
    const body = await bedrockBody(transcript([]));
    assertEquals(body.messages[2].content[0].toolResult.content, [{ text: LINE }]);
  },
});

Deno.test("openai body: the tool message is the value, a newline, and the metadata line LAST", async () => {
  const body = await openaiBody(transcript([{ type: "text", text: VALUE }]));
  const tool = body.messages.find((m: Json) => m.role === "tool");
  assertEquals(tool.content, VALUE + "\n" + LINE);
  // Recoverable exactly: everything before the LAST line is the value.
  const cut = tool.content.lastIndexOf("\n[meta] ");
  assertEquals(tool.content.slice(0, cut), VALUE);
  assertEquals(JSON.parse(tool.content.slice(0, cut)), { answer: { ok: true } });
});

Deno.test("openai body: with an image the parts are value text, image, then the metadata part", async () => {
  const body = await openaiBody(transcript([
    { type: "text", text: VALUE },
    { type: "image", media_type: "image/png", data: PNG },
  ]));
  const tool = body.messages.find((m: Json) => m.role === "tool");
  assertEquals(tool.content, [
    { type: "text", text: VALUE },
    { type: "image_url", image_url: { url: "data:image/png;base64," + PNG } },
    { type: "text", text: LINE },
  ]);
});

Deno.test("openai body: no value means the metadata line alone", async () => {
  const body = await openaiBody(transcript([]));
  assertEquals(body.messages.find((m: Json) => m.role === "tool").content, LINE);
});

Deno.test("the repl_run schema shows the model the EXACT line an adapter sends", () => {
  // The schema is where every model learns the format. Its example is the line `metaLine` builds for
  // the same metadata, so the two cannot drift apart.
  const run = toolSchemas().find((t) => t.name === "repl_run")!;
  assertStringIncludes(run.description, "`" + metaLine(META) + "`");
  assertStringIncludes(
    toolSchemas().find((t) => t.name === "repl_sh")!.description,
    "[meta] {...}",
  );
});
