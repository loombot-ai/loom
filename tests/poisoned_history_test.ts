// A POISONED HISTORY, end to end: a transcript holding content the provider refuses, sent through the
// REAL adapter and the REAL SDK to a local endpoint that answers what the service answers
// (`fixtures/fake_rejecting_providers.ts`, strings measured live). What a repair must do: find the
// block the rejection is about, quarantine it (placeholder in the transcript, original on disk), tell
// the model AND the person — every attachment in one pass when the refusal names no block — and then END
// THE TURN, so the next turn is sent against the repaired history and succeeds. What it must not do:
// touch anything on a throttle, or retry a request it has just repaired.
import { assert, assertEquals, assertInstanceOf, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { imageBlock } from "../loom/blocks.ts";
import { BedrockProvider, toConverse } from "../loom/providers/bedrock.ts";
import { OPENAI_LIMITS } from "../loom/providers/attachment_limits.ts";
import { OpenAIProvider, parseCompletion } from "../loom/providers/openai.ts";
import { AnthropicProvider } from "../loom/providers/anthropic.ts";
import { converseRejection as converseErr } from "../loom/providers/bedrock.ts";
import {
  ContentRefusal,
  type Culprit,
  NO_RESULT,
  pairToolCalls,
  ProviderRejection,
  refusalNotice,
} from "../loom/providers/rejection.ts";
import { ThrottlingException, ValidationException } from "@aws-sdk/client-bedrock-runtime";
import { TURN_RETRIES } from "../loom/providers/retry.ts";
import type { AssistantTurn, ChatMessage, Provider } from "../loom/providers/types.ts";
import { DEFAULT_MAX_CONTEXT, Rollout } from "../loom/worker/rollout.ts";
import { loadSession, readSession, writeSession } from "../loom/sessions.ts";
import { Session } from "../loom/session.ts";
import { ScriptedProvider } from "../loom/providers/scripted.ts";
import {
  documentTokens,
  estimateTokens,
  IMAGE_TOKENS_MAX,
  imageSize,
  imageTokens,
  PDF_TOKENS_PER_PAGE,
} from "../loom/estimate.ts";
import { testProvider, ttlFloor } from "./rollout_fixtures.ts";
import {
  anthropicAnswer,
  completionSseResponse,
  converseStreamResponse,
  fakeAnthropicStream,
  sseFrame,
} from "./fixtures/fake_streams.ts";
import {
  BEDROCK,
  converseRejection,
  fakeConverse,
  fakeOpenAI,
  type FakeServer,
  OPENAI,
  withFakeAws,
} from "./fixtures/fake_rejecting_providers.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const b64 = (u: Uint8Array) => btoa(Array.from(u, (c) => String.fromCharCode(c)).join(""));

/** A PNG header claiming `w`x`h`, padded to `bytes` — the fake reads the IHDR and the length only. */
function png(w: number, h: number, bytes = 64): string {
  const u = new Uint8Array(bytes);
  u.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(u.buffer).setUint32(16, w);
  new DataView(u.buffer).setUint32(20, h);
  return b64(u);
}

/**
 * A conversation as an OLDER loom wrote it to disk, read back through the real reader. That is the
 * route an oversized image still has into a transcript: `imageBlock` refuses one today, but a session
 * file written before it did is resumed as it is.
 */
function resumed(dir: string, msgs: ChatMessage[]): ChatMessage[] {
  const file = join(dir, "conversation.jsonl");
  writeSession(file, msgs);
  return loadSession(file);
}

/** The file's messages exactly as stored — past `trim`, which now repairs orphans itself. For the tests of
 * the SEND-TIME guard, which must hold for whatever reaches a provider without passing through `trim`. */
function untrimmed(dir: string, msgs: ChatMessage[]): ChatMessage[] {
  const file = join(dir, "conversation.jsonl");
  writeSession(file, msgs);
  return readSession(file);
}

/** Run one task-mode root against `provider` resuming `history`; returns the root once it handed off. */
async function runTask(
  provider: Provider,
  history: ChatMessage[],
  workdir: string,
): Promise<{ transcript: ChatMessage[]; handoff: string; status: string; logDir: string }> {
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "carry on",
    workdir,
    logDir: join(workdir, "logs"),
    provider,
    rolloutTtlSec: ttlFloor(30),
    mode: "task",
    resume: history,
  });
  try {
    const root = rollout.start();
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline && !(root.lastHandoff && root.status !== "running")) {
      await new Promise((r) => setTimeout(r, 20));
    }
    assert(
      root.lastHandoff && root.status !== "running",
      "the root never finished within 15s — a hang, not a verdict: " + root.status + " " +
        JSON.stringify(root.lastHandoff ?? {}).slice(0, 300),
    );
    return {
      transcript: root.transcript as ChatMessage[],
      handoff: JSON.stringify(root.lastHandoff ?? {}),
      status: root.status,
      logDir: root.logDir,
    };
  } finally {
    await rollout.close();
  }
}

const human = (content: unknown): ChatMessage => ({ role: "user", from: "human", content });
const said = (content: string, extra: ChatMessage = {}): ChatMessage => ({
  role: "assistant",
  from: "agent",
  content,
  ...extra,
});

async function withConverse<T>(
  opts: Parameters<typeof fakeConverse>[0],
  fn: (fake: FakeServer, dir: string) => Promise<T>,
): Promise<T> {
  const fake = fakeConverse(opts);
  const dir = await scratchDir("loom-poison-");
  try {
    return await withFakeAws(fake.url, () => fn(fake, dir));
  } finally {
    await fake.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}

/**
 * AN OPENAI-COMPATIBLE ENDPOINT THAT REFUSES A PICTURE IT CANNOT TAKE, and answers everything else.
 *
 * It refuses any request still carrying an `image_url` part whose URL is a `data:` URI, with the sentence
 * measured 2026-11-29 (DeepSeek 4.1 Flash through SiliconFlow, a real phone photo) — no `param`, no
 * `messages[i].content[j]` in the words, no part types, so nothing in `openAIRejection` locates it.
 *
 * **It exists because `fakeOpenAI` CANNOT TEST A REPAIR.** That fake is handed the body and refuses on
 * `JSON.stringify(body.messages).includes("image_url")` — and the refusal's own sentence contains
 * `image_url` too, so once the picture is replaced by a placeholder and the notice, the RETRY still
 * matches and is refused again. The repair then reads as broken when it is the fake that is wrong. This
 * one looks at the PART, which is what the endpoint looks at.
 */
function imageUrlEndpoint(): {
  url: string;
  answers: string[];
  bodies: Json[];
  close: () => Promise<void>;
} {
  const answers: string[] = [];
  const bodies: Json[] = [];
  const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, async (req) => {
    const body = await req.json();
    bodies.push(body);
    const parts = (body.messages as { content?: unknown }[]).flatMap((m) =>
      Array.isArray(m.content) ? m.content : []
    ) as { type?: string; image_url?: { url?: string } }[];
    const refused = parts.some((p) =>
      p?.type === "image_url" && String(p.image_url?.url ?? "").startsWith("data:")
    );
    if (refused) {
      answers.push(OPENAI.mimeMismatch);
      return new Response(
        JSON.stringify({
          error: {
            message: OPENAI.mimeMismatch,
            type: "invalid_request_error",
            param: null,
            code: null,
          },
        }),
        { status: 400, headers: { "content-type": "application/json" } },
      );
    }
    answers.push("ok");
    const base = { id: "c1", object: "chat.completion.chunk", created: 0, model: body.model };
    const frames = [
      {
        ...base,
        choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: null }],
      },
      { ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
      { ...base, choices: [], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } },
    ].map(sseFrame);
    frames.push(sseFrame("[DONE]"));
    return new Response(new Blob(frames as BlobPart[]).stream(), {
      headers: { "content-type": "text/event-stream" },
    });
  });
  return {
    url: "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port + "/v1",
    answers,
    bodies,
    close: () => server.shutdown(),
  };
}

// ---------------------------------------------------------------------------------------------------
// The fake is only evidence if it refuses what Bedrock refused. These are the shapes of the live probe
// (2026-09-25), as JSON bodies, against the messages Bedrock returned for them.

Deno.test("fake converse: refuses the measured shapes with the measured words, accepts the rest", () => {
  const U = (content: unknown[]) => ({ role: "user", content });
  const A = (content: unknown[]) => ({ role: "assistant", content });
  const use = { toolUse: { toolUseId: "t1", name: "f", input: {} } };
  const cases: [unknown[], string | undefined][] = [
    [[U([{ text: "say hi" }])], undefined],
    [[U([{ text: "" }])], BEDROCK.blank(0, 0)],
    [[U([{ text: "hi" }, { text: "" }])], BEDROCK.blank(0, 1)],
    [[U([{ text: "   " }])], BEDROCK.whitespace],
    [[U([{ text: "hi" }]), A([{ text: "\n" }]), U([{ text: "go on" }])], BEDROCK.whitespace],
    [[U([{ text: "hi" }]), A([]), U([{ text: "go on" }])], BEDROCK.empty(1)],
    [
      [U([{ text: "hi" }]), A([{ text: "x" }, use]), U([{ text: "go on" }])],
      BEDROCK.toolUseWithoutResult(2, ["t1"]),
    ],
    [[
      U([{ text: "hi" }]),
      A([{ text: "x" }]),
      U([{ toolResult: { toolUseId: "t9", content: [] } }]),
    ], BEDROCK.tooManyResults(2)],
    [
      [U([{ text: "?" }, { image: { format: "png", source: { bytes: png(10, 10, 4322583) } } }])],
      BEDROCK.imageBytes(0, 1, 5763444),
    ],
    [
      [U([{ text: "?" }, { image: { format: "png", source: { bytes: png(8001, 4) } } }])],
      BEDROCK.imageDims(0, 1),
    ],
    [
      [U([{ text: "?" }, {
        image: { format: "png", source: { bytes: b64(new Uint8Array([1, 2, 3, 4, 5])) } },
      }])],
      BEDROCK.couldNotProcessImage,
    ],
    [[U([{ text: "hi" }, { text: "  " }])], undefined],
    [[
      U([{ text: "hi" }]),
      A([{ text: "\n\n" }, use]),
      U([{ toolResult: { toolUseId: "t1", content: [] } }]),
    ], undefined],
  ];
  for (const [messages, want] of cases) {
    assertEquals(converseRejection({ messages }), want, JSON.stringify(messages).slice(0, 120));
  }
  // The live answers, pasted from the probe, so the builders above cannot drift from what was measured.
  assertEquals(
    BEDROCK.blank(4, 1),
    "The text field in the ContentBlock object at messages.4.content.1 is blank. Add text to the text field, and try again.",
  );
  assertEquals(
    BEDROCK.imageBytes(0, 1, 5763444),
    "The model returned the following errors: messages.0.content.1.image.source.bytes: image exceeds 5 MB maximum: 5763444 bytes > 5242880 bytes",
  );
  assertEquals(
    BEDROCK.toolUseWithoutResult(2, ["t1"]),
    "The model returned the following errors: messages.2: `tool_use` ids were found without `tool_result` blocks immediately after: t1. Each `tool_use` block must have a corresponding `tool_result` block in the next message.",
  );
});

// ---------------------------------------------------------------------------------------------------
// CAUSE 1 — an oversized image, resumed from a session file an older loom wrote.

const bigImage = () => png(10, 10, 4_000_000); // 5.33 MB of base64: past the 5 MB the model takes

Deno.test("poison: an oversized image in the history is quarantined and the conversation continues", async () => {
  await withConverse({}, async (fake, dir) => {
    const image = bigImage();
    const history = resumed(dir, [
      human([{ type: "text", text: "what is in this picture?" }, {
        type: "image",
        media_type: "image/png",
        data: image,
      }]),
      said("A very large picture."),
    ]);
    const p = new BedrockProvider("test-model", 16);

    // WITHOUT a repair, every retry is refused the same way: nothing about the request changed.
    const sys = { role: "system", content: "you are loom" };
    for (let k = 0; k < 2; k++) {
      const err = await p.generate([sys, ...history, human("hello?")], []).then(
        () => undefined,
        (e) => e,
      );
      assertStringIncludes(String(err?.message), "image exceeds 5 MB maximum");
    }
    fake.answers.length = 0;
    fake.bodies.length = 0;

    const run = await runTask(p, history, dir);
    // **ONE REFUSAL, THEN THE NEXT TURN** (2026-11-29): the repair ends the refused turn and the loop sends the
    // repaired history at once, so the fake sees exactly two requests. The count is asserted on BODIES as well,
    // because `answers` records only what the fake ANSWERED - a request that is refused is recorded once.
    assertEquals(fake.bodies.length, 2, "the repaired turn goes out exactly once");
    assertEquals(
      fake.answers.length,
      2,
      "one refusal, then the next turn: " + JSON.stringify(fake.answers),
    );
    assertStringIncludes(fake.answers[0], "image exceeds 5 MB maximum");
    assertEquals(
      fake.answers[1],
      "ok",
      "the next turn must be accepted — the conversation continues",
    );
    assertEquals(run.status, "idle", run.handoff); // a task root that answered parks idle

    // The image is gone from the SECOND request and from the transcript, replaced by a placeholder...
    assert(
      !JSON.stringify(fake.bodies[1]).includes(image.slice(0, 200)),
      "the next turn still carried the image",
    );
    const first = run.transcript[1];
    assertEquals(
      first.content[0],
      { type: "text", text: "what is in this picture?" },
      "only the culprit is replaced",
    );
    assertEquals(first.content[1].type, "text");
    assertStringIncludes(first.content[1].text, "quarantined");
    // ...the model is told, in a harness notice it can read...
    const notice = run.transcript.find((m) =>
      m.role === "user" && JSON.stringify(m.content).includes("quarantined") && m !== first
    );
    assert(notice, "no notice told the model what happened");
    // ...AND NOT IN THE PROVIDER'S WORDS. The notice is pushed into the transcript, so every later
    // request re-sends it: a refusal that names its trigger ("the image_url data URL must declare the
    // real image format") would be carried back into the retry, which is refused exactly as the first
    // request was (measured 2026-11-29 — the retry failed on its own notice). MUTANT: the notice quoting
    // `e.message`, as it did before; the end-to-end test below fails with two refusals.
    assert(
      !JSON.stringify(notice.content).includes("image exceeds 5 MB maximum"),
      "the model's notice re-sends the refusal: " + JSON.stringify(notice.content),
    );
    // ...and the original is on disk, not destroyed.
    const archive = join(run.logDir, "trace", "quarantined-1.jsonl");
    const kept = JSON.parse(Deno.readTextFileSync(archive).trim());
    assertEquals(kept.taken[0].original.data, image, "the archive must hold the original bytes");
    assertStringIncludes(JSON.stringify(notice.content), archive);
  });
});

// ---------------------------------------------------------------------------------------------------
// CAUSE 3 — a tool call with no result, in the MIDDLE of a history, reaching the provider untrimmed.

Deno.test("poison: a tool call with no result mid-history is repaired before sending — no refusal at all", async () => {
  await withConverse({}, async (fake, dir) => {
    const history = untrimmed(dir, [
      human("list the files"),
      said("", {
        tool_calls: [{
          id: "t1",
          type: "function",
          function: { name: "repl_list", arguments: "{}" },
        }],
      }),
      human("never mind, say hi"),
      said("", {
        tool_calls: [{
          id: "t2",
          type: "function",
          function: { name: "repl_list", arguments: "{}" },
        }],
      }),
      { role: "tool", from: "tool", tool_call_id: "t2", name: "repl_list", content: "no repls" },
      said("hi"),
    ]);
    assertEquals(history.length, 6, "precondition: the orphan is in what is sent");
    const run = await runTask(
      new BedrockProvider("test-model", 16),
      history,
      dir,
    );
    assertEquals(fake.answers, ["ok"], "the orphan must never reach the wire");
    assertEquals(run.status, "idle", run.handoff); // a task root that answered parks idle
    assertEquals(
      run.transcript[2].tool_calls[0].id,
      "t1",
      "the guard repairs the REQUEST, not the transcript",
    );
  });
});

// ---------------------------------------------------------------------------------------------------
// CAUSE 4 — too many attachments for one REQUEST. The counts are per REQUEST and every request re-sends
// the whole transcript, so these ACCUMULATE: measured 2026-09-25, six documents spread over four messages
// killed a real workspace conversation, and the first request after a restart failed identically. The cap
// (`providers/attachment_cap.ts`) keeps a request under the limit, and this is the other half — a history
// that is ALREADY past it, which prevention can no longer help.

/** A one-page document block of `bytes` bytes named `name` — %PDF is all any sniff reads, and the page
 * object is what the attachment cap charges it (one it cannot count spends the whole media budget). */
function document(name: string, bytes = 64): ChatMessage {
  const u = new Uint8Array(bytes);
  u.set(new TextEncoder().encode("%PDF-1.4\n<< /Type /Page >>\n"));
  return {
    type: "document",
    media_type: "application/pdf",
    format: "pdf",
    name,
    data: b64(u),
  } as unknown as ChatMessage;
}

Deno.test("poison: the document-count refusal quarantines the OLDEST document, and the conversation continues", async () => {
  // The local server refuses the FIRST request with the measured words whatever it carries — the shape
  // the adapter now keeps off the wire is exactly the one a poisoned session file still holds.
  await withConverse(
    { refuse: (_b, n) => n === 0 ? BEDROCK.tooManyDocuments : undefined },
    async (fake, dir) => {
      const history = resumed(dir, [
        human([
          { type: "text", text: "read these two" },
          document("doc-0-pdf"),
          document("doc-1-pdf"),
        ]),
        said("Two papers."),
        human([{ type: "text", text: "and this one" }, document("doc-2-pdf")]),
        said("Three papers."),
      ]);
      const run = await runTask(
        new BedrockProvider("test-model", 16),
        history,
        dir,
      );
      assertEquals(
        fake.answers.length,
        2,
        "one refusal, then the next turn: " +
          JSON.stringify(fake.answers.map((a) => a.slice(0, 60))),
      );
      assertStringIncludes(fake.answers[0], "more than 5 documents in a request");
      assertEquals(
        fake.answers[1],
        "ok",
        "the retry must be accepted — the conversation continues",
      );
      assertEquals(run.status, "idle", run.handoff);
      // The OLDEST document is the one taken out: the newest are what the conversation is working on.
      const first = run.transcript[1];
      assertEquals(first.content[1].type, "text");
      assertStringIncludes(first.content[1].text, "quarantined");
      assertStringIncludes(first.content[1].text, "the document doc-0-pdf");
      assertEquals(first.content[2].type, "document", "the newer document beside it is untouched");
      assertEquals(first.content[2].name, "doc-1-pdf");
      const sent = JSON.stringify(fake.bodies[1]);
      assertEquals(
        (sent.match(/"document"/g) ?? []).length,
        2,
        "the retry carries the two survivors and not the culprit",
      );
      const archive = join(run.logDir, "trace", "quarantined-1.jsonl");
      const kept = JSON.parse(Deno.readTextFileSync(archive).trim());
      assertEquals(
        kept.taken[0].original.name,
        "doc-0-pdf",
        "the archive holds the original document",
      );
      assertStringIncludes(kept.rejection, "more than 5 documents in a request");
    },
  );
});

/**
 * Both COUNT refusals, mapped on the real request the real adapter built. Nothing in either message names
 * a block — no `messages.N.content.M`, no id — so the culprit is chosen: the OLDEST of that kind.
 * MUTANT, measured failing here: `locateInConverse` without the two count branches (culprit undefined,
 * so nothing is repaired and the conversation stays dead — which is what it did before this).
 */
Deno.test("poison: the count refusals locate the oldest attachment — documents, images, and media", () => {
  const transcript: ChatMessage[] = [
    { role: "system", content: "you are loom" },
    human([{ type: "text", text: "two pictures" }, {
      type: "image",
      media_type: "image/png",
      data: png(10, 10),
    }, { type: "image", media_type: "image/png", data: png(11, 11) }]),
    said("Two pictures."),
    human([{ type: "text", text: "two papers" }, document("doc-0-pdf"), document("doc-1-pdf")]),
  ];
  const origins = new WeakMap<object, Culprit>();
  const { messages: conv } = toConverse(transcript, origins);
  const at = (message: string) =>
    converseErr(
      new ValidationException({ message, $metadata: { httpStatusCode: 400 } }),
      conv,
      origins,
    )?.culprit;
  assertEquals(at(BEDROCK.tooManyDocuments), { index: 3, block: 1 }, "the oldest DOCUMENT");
  assertEquals(at(BEDROCK.tooMuchMedia(0, 101)), { index: 1, block: 1 }, "the oldest IMAGE");
  // A media refusal about PAGES, with no image in the request at all, is about the oldest document.
  const docsOnly = new WeakMap<object, Culprit>();
  const only = toConverse([transcript[0], transcript[3]], docsOnly).messages;
  assertEquals(
    converseErr(
      new ValidationException({
        message: BEDROCK.tooMuchMedia(140, 0),
        $metadata: { httpStatusCode: 400 },
      }),
      only,
      docsOnly,
    )?.culprit,
    { index: 1, block: 1 },
    "the oldest document, when pages are what overflowed",
  );
});

/**
 * The MEDIA refusal names two numbers, and they say which attachment a quarantine can help with. Found in
 * review: the image was always taken first, so "140 document pages + 1 images > 100" quarantined the one
 * image — which cannot bring 140 pages under 100 — spent the single retry on a request refused the same
 * way, and only the NEXT turn took the document. And with both kinds spending, the image the person had
 * just attached went before a PDF from long ago, against the oldest-first rule the other count refusal
 * and `capAttachments` keep.
 * MUTANT, measured failing here: the old branch, `oldest(image) ?? oldest(document)`.
 */
Deno.test("poison: the media refusal takes the attachment that can repair it — pages alone mean a document", () => {
  const transcript: ChatMessage[] = [
    { role: "system", content: "you are loom" },
    human([{ type: "text", text: "a long paper" }, document("paper-pdf")]),
    said("A long paper."),
    human([{ type: "text", text: "and now this screenshot" }, {
      type: "image",
      media_type: "image/png",
      data: png(10, 10),
    }]),
  ];
  const origins = new WeakMap<object, Culprit>();
  const { messages: conv } = toConverse(transcript, origins);
  const at = (message: string) =>
    converseErr(
      new ValidationException({ message, $metadata: { httpStatusCode: 400 } }),
      conv,
      origins,
    )?.culprit;
  assertEquals(
    at(BEDROCK.tooMuchMedia(140, 1)),
    { index: 1, block: 1 },
    "140 pages are past 100 on their own: only the document can repair it",
  );
  assertEquals(
    at(BEDROCK.tooMuchMedia(100, 1)),
    { index: 1, block: 1 },
    "both kinds spend: the OLDEST goes, not the screenshot just attached",
  );
  assertEquals(
    at(BEDROCK.tooMuchMedia(0, 101)),
    { index: 3, block: 1 },
    "images alone past the limit: an image, whatever the documents",
  );
  // The image OLDER than the document: oldest-first alone would take it, and it cannot repair 140 pages.
  const imageFirst = new WeakMap<object, Culprit>();
  const flipped = toConverse(
    [transcript[0], transcript[3], said("A screenshot."), transcript[1]],
    imageFirst,
  );
  assertEquals(
    converseErr(
      new ValidationException({
        message: BEDROCK.tooMuchMedia(140, 1),
        $metadata: { httpStatusCode: 400 },
      }),
      flipped.messages,
      imageFirst,
    )?.culprit,
    { index: 3, block: 1 },
    "pages past the limit on their own: the document, even when the image is older",
  );
});

// ---------------------------------------------------------------------------------------------------
// What must NOT be treated as poison.

Deno.test("poison: a rejection naming no block, with NO attachment, fails exactly as before", async () => {
  // THE FALLBACK MAY ONLY GUESS BETWEEN ATTACHMENTS (`rejection.ts` `unlocatedCulprit`), so the proof
  // that it is not a general "quarantine something" is a request with none. It used to be this test's
  // two junk images — and that case is now REPAIRED on purpose (the oldest picture goes), which is what
  // `poison: a refusal naming nothing, with several attachments` below measures end to end.
  // The refusal is the one this file already carries for a picture it cannot decode, sent for a request
  // that carries none: a shape the measured rules could never produce, which is what `refuse` is for.
  await withConverse(
    { refuse: (_b, n) => (n === 0 ? BEDROCK.couldNotProcessImage : undefined) },
    async (fake, dir) => {
      const history = resumed(dir, [
        human([{ type: "text", text: "no pictures here" }]),
        said("Noted."),
      ]);
      const before = JSON.stringify(history);
      const run = await runTask(
        new BedrockProvider("test-model", 16),
        history,
        dir,
      );
      assertEquals(
        fake.answers,
        [BEDROCK.couldNotProcessImage],
        "exactly one request: no retry without a culprit",
      );
      assertEquals(run.status, "failed");
      assertStringIncludes(
        run.handoff,
        "provider error: The model returned the following errors: Could not process image",
      );
      assertEquals(
        JSON.stringify(run.transcript.slice(1, 3)),
        before,
        "the history must be untouched",
      );
    },
  );
});

Deno.test("poison: a throttle is NOT poison, even one whose words name a message", async () => {
  const fake = fakeOpenAI(() => ({
    status: 429,
    message: OPENAI.rateLimited + " on messages.[1]",
    param: "messages.[1]",
    type: "requests",
  }));
  const dir = await scratchDir("loom-poison-");
  try {
    const history = [human("hello"), said("hi")];
    const before = JSON.stringify(history);
    const run = await runTask(new OpenAIProvider("m", fake.url, undefined), history, dir);
    assertEquals(run.status, "failed");
    // Throttled through every round (`TURN_RETRIES`), and said so, with the status.
    assertStringIncludes(run.handoff, "provider error: the model was still throttled after");
    assertStringIncludes(run.handoff, "HTTP 429");
    assertEquals(
      JSON.stringify(run.transcript.slice(1, 3)),
      before,
      "a throttle must not touch the history",
    );
    assert(!run.transcript.some((m) => JSON.stringify(m.content ?? "").includes("quarantined")));
    assertEquals(
      fake.answers.length,
      (TURN_RETRIES + 1) * 11,
      "the SDK's own ten retries in each of the rounds, and no repair on top of them",
    );
  } finally {
    await fake.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

// ---------------------------------------------------------------------------------------------------
// CAUSE 2 — blank text. `toConverse`'s `nonBlank` keeps every measured blank shape off the wire, so the
// measured rules alone never refuse it now. The first test proves that through the real reader; the
// second makes the fake SAY the blank-text refusal about a chosen block, which is what proves the
// refusal is traced back through the fold (system out, tool results merged, a document's text block
// prepended) to the right transcript block.

Deno.test("poison: blank text from an older session file never reaches the wire", async () => {
  await withConverse({}, async (fake, dir) => {
    const history = resumed(dir, [
      human(""),
      said("\n"),
      human([{ type: "text", text: "" }]),
    ]);
    const run = await runTask(
      new BedrockProvider("test-model", 16),
      history,
      dir,
    );
    assertEquals(fake.answers, ["ok"]);
    assertEquals(run.status, "idle", run.handoff);
  });
});

Deno.test("poison: a refusal naming messages.N.content.M quarantines THAT transcript block", async () => {
  // Wire message 3 is the user message at transcript [5]: [0] system leaves the list, [3]+[4] (two tool
  // results) merge into wire 2. Its content.1 is the transcript's block 1 — the second text.
  await withConverse(
    { refuse: (_b, n) => (n === 0 ? BEDROCK.blank(3, 1) : undefined) },
    async (fake, dir) => {
      const calls = [0, 1].map((k) => ({
        id: "c" + k,
        type: "function",
        function: { name: "repl_list", arguments: "{}" },
      }));
      const history = resumed(dir, [
        human("go"),
        said("", { tool_calls: calls }),
        { role: "tool", from: "tool", tool_call_id: "c0", name: "repl_list", content: "a" },
        { role: "tool", from: "tool", tool_call_id: "c1", name: "repl_list", content: "b" },
        human([{ type: "text", text: "keep me" }, { type: "text", text: "the culprit" }, {
          type: "text",
          text: "keep me too",
        }]),
        said("fine"),
      ]);
      const run = await runTask(
        new BedrockProvider("test-model", 16),
        history,
        dir,
      );
      assertEquals(fake.answers, [BEDROCK.blank(3, 1), "ok"]);
      const m = run.transcript[5].content;
      assertEquals(m[0].text, "keep me");
      assertStringIncludes(m[1].text, "quarantined");
      assertEquals(m[2].text, "keep me too");
      const kept = JSON.parse(
        Deno.readTextFileSync(join(run.logDir, "trace", "quarantined-1.jsonl")),
      );
      assertEquals(kept.taken[0].original, { type: "text", text: "the culprit" });
    },
  );
});

// ---------------------------------------------------------------------------------------------------
// A SIGNED THINKING BLOCK BOUND TO A PREFIX THAT MOVED (issue #3).

/**
 * The signature refusal NAMES the turn it is about (`messages.N.content.M`), and the repair must take the
 * reasoning of THAT turn out — in one pass, not one unrelated block per call.
 *
 * Measured in the issue's runs (Bedrock, Claude Sonnet 5.5, task mode): 36-37 of 42 model calls were this
 * same error and the task never recovered, because the repair removed the block a `messages.N.content.M`
 * path names — which here is the turn's TEXT — and the next request carried the stale signature again.
 *
 * MUTANT, measured failing here: `converseRejection` locating the path before the signature rule (the
 * reasoning stays, and the second answer is the same refusal).
 */
Deno.test("poison: a signature refusal repairs the reasoning of the turn it names, and the run continues", async () => {
  const refusal =
    "The model returned the following errors: Invalid `signature` in `thinking` block: the block is " +
    "bound to a different conversation or request. Content before this block differs from when it was " +
    "created, first at `messages.3.content.1`";
  await withConverse(
    { refuse: (_b, n) => (n === 0 ? refusal : undefined) },
    async (fake, dir) => {
      // TWO reasoning turns, and only the first is stale: the path names wire message 3, the USER message
      // after it ("Content before this block differs ... first at"). The second turn's signature is fine
      // on its own — it is stale only because it sits after a prefix that moved, which is why a repair
      // that stops at the turn the path names leaves it to be refused again on the next call.
      const history = resumed(dir, [
        human("go"),
        {
          role: "assistant",
          from: "agent",
          content: "thinking about it",
          reasoning: {
            text: "",
            signature: "SIG-STALE",
          },
        },
        human("carry on"),
        {
          role: "assistant",
          from: "agent",
          content: "done",
          reasoning: {
            text: "",
            signature: "SIG-AFTER",
          },
        },
        human("one more"),
      ]);
      const run = await runTask(new BedrockProvider("test-model", 16), history, dir);
      assertEquals(fake.answers, [refusal, "ok"], "ONE repair, then the request is accepted");
      // BY ROLE: the root's own system prompt is message 0, so the resumed history starts at 1.
      const repaired = run.transcript.find((m, i) => i > 0 && m.role === "assistant") as {
        reasoning?: unknown;
        content?: unknown;
      };
      assertEquals(
        repaired.reasoning,
        undefined,
        "the stale reasoning is gone from the transcript",
      );
      assertEquals(repaired.content, "thinking about it", "and the turn's own text is untouched");
      const kept = JSON.parse(
        Deno.readTextFileSync(join(run.logDir, "trace", "quarantined-1.jsonl")),
      );
      assertEquals(kept.taken[0].original, { text: "", signature: "SIG-STALE" });
      // AND EVERY LATER ASSISTANT TURN'S, in the same pass: its prefix includes the same change, so its
      // signature is stale for the same reason — and a second call that removed one more block per attempt
      // is the loop this issue is about.
      const later = run.transcript.filter((m, i) => i > 0 && m.role === "assistant");
      assertEquals(
        later.length,
        3,
        "both resumed assistant turns are still there, plus the repair notice's reply",
      );
      assertEquals(
        later.map((m) => (m as { reasoning?: unknown }).reasoning),
        [undefined, undefined, undefined],
        "the turn named and the one after it both lost their reasoning",
      );
      // AND THE NOTICE SAYS WHAT WENT, IN THE HARNESS'S OWN VOICE (issue #6, follow-up to #3). It used to
      // read "1 attachment was set aside" and be stored as a `user` message `from: "human"` — so a repair
      // that took out THINKING told the model, and through it the person, that a file was the problem, and
      // every reader that asks who wrote a message read loom's own repair as something the person said.
      const notice = run.transcript.find((m) => m.about?.kind === "quarantine");
      assert(notice, "the repair left a notice in the transcript");
      const said = typeof notice.content === "string"
        ? notice.content
        : (notice.content as { text?: string }[]).map((b) => b.text ?? "").join("");
      assertStringIncludes(said, "reasoning", "it names what was actually taken: " + said);
      assert(
        !/attachment/i.test(said),
        "and never calls it an attachment: " + said,
      );
      assertEquals(notice.from, "loom", "the harness is speaking, not a person");
      assertEquals(
        notice.role,
        "user",
        "still a user-role message: text is the only channel a model has",
      );
    },
  );
});

// ---------------------------------------------------------------------------------------------------
// ONCE, and loudly after that.

// ---------------------------------------------------------------------------------------------------
// OpenAI: the same path through the other adapter. `param` locates the part.

Deno.test("poison: openai — a 400 whose param names an image part quarantines that image", async () => {
  const fake = fakeOpenAI((body) =>
    JSON.stringify(body.messages).includes("image_url")
      ? { status: 400, message: "Invalid image.", param: "messages.[1].content.[1]" }
      : undefined
  );
  const dir = await scratchDir("loom-poison-");
  try {
    const image = png(10, 10);
    const history = resumed(dir, [
      human([{ type: "text", text: "look" }, {
        type: "image",
        media_type: "image/png",
        data: image,
      }]),
      said("I see."),
    ]);
    const run = await runTask(new OpenAIProvider("m", fake.url, undefined), history, dir);
    assertEquals(fake.answers, ["Invalid image.", "ok"]);
    assertEquals(run.status, "idle", run.handoff);
    assertStringIncludes(run.transcript[1].content[1].text, "quarantined");
    assertEquals(run.transcript[1].content[0].text, "look");
  } finally {
    await fake.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

// ---------------------------------------------------------------------------------------------------
// THE FALLBACK: a refusal that names NOTHING, on a request carrying an attachment.
//
// MEASURED 2026-11-29, DeepSeek 4.1 Flash through SiliconFlow, a real phone photo (a multi-picture JPEG):
//
//     400 The declared image MIME type (image/jpeg) does not match the actual image format (mpo);
//         the image_url data URL must declare the real image format.
//
// No `param`, no `messages[i].content[j]` in the words, no part types — so `find()` returned undefined,
// `#quarantine` returned false, and the session was DEAD: the picture rides in the history, so every
// later request was refused the same way and no instruction could ever succeed. (The image half is fixed
// — an MPO goes as its first frame — which stops that sentence, not the class.)

Deno.test("poison: openai — a 400 naming NOTHING, with ONE attachment, quarantines it and the run continues", async () => {
  const fake = fakeOpenAI((body) =>
    JSON.stringify(body.messages).includes("image_url")
      ? { status: 400, message: OPENAI.mimeMismatch, param: null }
      : undefined
  );
  const dir = await scratchDir("loom-poison-unlocated-");
  try {
    const image = png(10, 10);
    const history = resumed(dir, [
      human([{ type: "text", text: "what is this?" }, {
        type: "image",
        media_type: "image/png",
        data: image,
      }]),
      said("A picture."),
    ]);
    const run = await runTask(new OpenAIProvider("m", fake.url, undefined), history, dir);
    // MUTANT: `find()` without the `unlocated()` fallback — nothing locates the picture, `#quarantine`
    // returns false, and this is [mimeMismatch] with the run `failed`: the session stays dead.
    // ONE refused request, then the NEXT TURN succeeds — the repair is in the history, no retry.
    assertEquals(
      fake.answers,
      [OPENAI.mimeMismatch, "ok"],
      "one refusal, then the next turn",
    );
    assertEquals(run.status, "idle", run.handoff);
    // The model is told, in a placeholder where its picture was...
    const first = run.transcript[1];
    assertEquals(first.content[0].text, "what is this?", "only the culprit is replaced");
    assertStringIncludes(first.content[1].text, "quarantined");
    assertStringIncludes(first.content[1].text, "an image");
    // ...and the retry carries the placeholder instead of the bytes.
    assert(
      !JSON.stringify(fake.bodies[1]).includes(image.slice(0, 40)),
      "the next turn still carried the image",
    );
    const kept = JSON.parse(
      Deno.readTextFileSync(join(run.logDir, "trace", "quarantined-1.jsonl")),
    );
    assertEquals(kept.taken[0].original.data, image, "the archive holds the original bytes");
    assertEquals(kept.culprits, [{ index: 1, block: 1 }]);
  } finally {
    await fake.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

Deno.test("poison: openai — a 400 naming NOTHING, with SEVERAL attachments, quarantines ALL of them in one pass", async () => {
  // A REAL STREAMED ENDPOINT, not `fakeOpenAI`, and that is the point: the refusal's own words contain
  // `image_url`, so a fake that keys on that substring would refuse the RETRY too — on the placeholder's
  // or the notice's copy of the refusal, which is the very trap this test now catches. This one refuses
  // any request whose image part is still a `data:` URL, and accepts the rest.
  const { url, answers, close } = imageUrlEndpoint();
  const dir = await scratchDir("loom-poison-unlocated-");
  try {
    const old = png(10, 10);
    const recent = png(12, 12);
    const history = resumed(dir, [
      human([{ type: "text", text: "two pictures" }, {
        type: "image",
        media_type: "image/png",
        data: old,
      }]),
      said("The first."),
      human([{ type: "text", text: "and this one" }, {
        type: "image",
        media_type: "image/png",
        data: recent,
      }]),
      said("The second."),
    ]);
    const run = await runTask(new OpenAIProvider("m", url, undefined), history, dir);
    // ONE refused request, then the NEXT TURN succeeds: both pictures were set aside in that one pass,
    // so the next request carries two placeholders and is accepted. That is the owner requirement
    // (the next turn must work), and it is exactly two requests - a third would be a retry.
    assertEquals(answers, [OPENAI.mimeMismatch, "ok"], "one refusal, then the next turn");
    assertEquals(run.status, "idle", run.handoff);
    // BOTH pictures went, IN ONE PASS — the refusal named neither, so neither could be ruled out.
    // MUTANT: `allAttachments` returning only the first — the second placeholder is missing and the
    // next turn carries a picture the endpoint will not take.
    assertStringIncludes(run.transcript[1].content[1].text, "quarantined");
    assertStringIncludes(run.transcript[3].content[1].text, "quarantined");
    const archive = (n: number) =>
      JSON.parse(Deno.readTextFileSync(join(run.logDir, "trace", `quarantined-${n}.jsonl`)));
    assertEquals(
      archive(1).culprits,
      [{ index: 1, block: 1 }, { index: 3, block: 1 }],
      "both, in one pass",
    );
    assertEquals(archive(1).taken[0].culprit, { index: 1, block: 1 }, "the OLDEST first");
    assertEquals(archive(1).taken[0].original.data, old);
    assertEquals(archive(1).taken[1].culprit, { index: 3, block: 1 });
    assertEquals(archive(1).taken[1].original.data, recent);
  } finally {
    await close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

Deno.test("poison: openai — a 400 naming NOTHING on a request with NO attachment is still not repaired", async () => {
  // The fallback may only guess between ATTACHMENTS. A text-only request refused for no stated reason is
  // a refusal no quarantine can repair, and deleting a message to fix it would be a guess with the
  // conversation's own words as the stake — so it fails exactly as it did before the fallback existed.
  const fake = fakeOpenAI(() => ({
    status: 400,
    message: "Something about this request.",
    param: null,
  }));
  const dir = await scratchDir("loom-poison-unlocated-");
  try {
    const history = resumed(dir, [human("hello"), said("hi")]);
    const before = JSON.stringify(history);
    const run = await runTask(new OpenAIProvider("m", fake.url, undefined), history, dir);
    assertEquals(fake.answers, ["Something about this request."], "exactly one request: no retry");
    assertEquals(run.status, "failed");
    assertEquals(JSON.stringify(run.transcript.slice(1, 3)), before, "nothing was touched");
  } finally {
    await fake.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

// MEASURED live 2026-10-03: SiliconFlow answers a `file` part with a body naming no field and no path —
// only the part types it takes. Before `unlistedPart`, this transcript was an UNRECOVERABLE session: the
// document block rides along with every later request, so even a message asking to fix it is refused.
//
// SINCE 2026-10-05 that shape cannot leave `toMessages` at all — a document block becomes a statement
// in the text (`openai.ts` `documentNote`), which is what the test BELOW this one pins. So what
// exercises the locator now is the other end of the same sentence, and it is a real class: an endpoint
// whose line takes TEXT ONLY refuses an `image_url` part, and without `unlistedPart` the image would
// ride in the history and refuse every later request — an UNRECOVERABLE session, exactly as the
// document was. The refusal's SHAPE is what matters here (see `OPENAI.textOnly` in the fixture, which
// says outright that it is constructed rather than measured).
Deno.test("poison: openai — a refusal naming only the part TYPES quarantines that part, and the run continues", async () => {
  const carries = (body: Json, type: string) =>
    (body.messages as { content?: { type?: string }[] }[]).some((m) =>
      Array.isArray(m.content) && m.content.some((p) => p?.type === type)
    );
  const fake = fakeOpenAI((body) =>
    carries(body, "image_url") ? { status: 400, message: OPENAI.textOnly, param: null } : undefined
  );
  const dir = await scratchDir("loom-poison-");
  try {
    const history = resumed(dir, [
      human("list"),
      said("", {
        tool_calls: [{
          id: "t1",
          type: "function",
          function: { name: "repl_run", arguments: "{}" },
        }],
      }),
      {
        role: "tool",
        from: "tool",
        tool_call_id: "t1",
        name: "repl_run",
        content: [
          { type: "text", text: '{"bytes":149701}' },
          // The image a returned `read()` would have made — a hand-built block, because a transcript
          // an OLDER loom wrote is the only way one of these reaches a provider unexamined.
          { type: "image", media_type: "image/png", data: png(10, 10) },
        ],
      },
      said("ok"),
    ]);
    const run = await runTask(new OpenAIProvider("m", fake.url, undefined), history, dir);
    // MUTANT: drop the `unlistedPart()` fallback in `openAIRejection` — nothing locates the part,
    // `#quarantine` returns false, and the run ends `failed` with the refusal as its only answer.
    assertEquals(
      fake.answers,
      [OPENAI.textOnly, "ok"],
      "the refusal and ONE retry — one part, one repair",
    );
    assertEquals(run.status, "idle", run.handoff);
    // The IMAGE went, and the tool result's own value stayed.
    assertStringIncludes(run.transcript[3].content[1].text, "quarantined");
    assertEquals(run.transcript[3].content[0].text, '{"bytes":149701}');
  } finally {
    await fake.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

// THE SAME REFUSAL, WITH THE SHAPE FIXED AT THE SOURCE (2026-10-05). `imageBlock` sends a `.md` as TEXT
// now, so the request above cannot happen: ONE answer, on the first try, nothing quarantined, and no
// round trip spent rescuing anybody. The test above it is the BACKSTOP — the repair for a block that is
// already in a transcript (`quarantine.ts`), which is what a session file written by an older loom still
// needs — and it is NOT the reason a bad block may be sent.
// MUTANT, measured failing here: `imageBlock` building a `document` block for a plain-text format, as it
// did before this date. The request then carries a `file` part, this fake refuses it with the measured
// `OPENAI.partTypes`, and `fake.answers` is the refusal PLUS a retry: the conversation is saved by
// quarantine instead of never being in danger.
Deno.test("attach: a .md in the history is TEXT, so an OpenAI endpoint never refuses the request", async () => {
  const carries = (body: Json, type: string) =>
    (body.messages as { content?: { type?: string }[] }[]).some((m) =>
      Array.isArray(m.content) && m.content.some((p) => p?.type === type)
    );
  const fake = fakeOpenAI((body) =>
    carries(body, "file") ? { status: 400, message: OPENAI.partTypes, param: null } : undefined
  );
  const dir = await scratchDir("loom-attach-md-");
  try {
    Deno.writeTextFileSync(
      join(dir, "voice-mode.md"),
      "# Voice mode\n\nA .md is text, and the document block is for formats a model parses.\n",
    );
    // The REAL writer, then the REAL session round trip a resumed conversation takes.
    const block = imageBlock(
      join(dir, "voice-mode.md"),
      [dir],
      { writeLine: () => {} },
      OPENAI_LIMITS,
    );
    assert(block, "precondition: imageBlock made a block for a readable .md");
    const history = resumed(dir, [
      human([{ type: "text", text: "read this file" }, block]),
      said("Read it."),
    ]);
    const run = await runTask(new OpenAIProvider("m", fake.url, undefined), history, dir);
    assertEquals(fake.answers, ["ok"], "ONE answer: there was nothing to quarantine");
    assertEquals(run.status, "idle", run.handoff);
    const body = JSON.stringify(fake.bodies[0].messages);
    assertStringIncludes(
      body,
      "A .md is text, and the document block is for formats a model parses.",
      "the markdown went, as text",
    );
    assertEquals(body.includes('"type":"file"'), false, "no file part was sent");
    // No trace of a quarantine, because nothing was ever refused (`quarantine.ts` needs no rescue here).
    let trace: string[] = [];
    try {
      trace = [...Deno.readDirSync(join(run.logDir, "trace"))].map((e) => e.name);
    } catch { /* no trace dir: nothing was archived */ }
    assertEquals(trace.filter((n) => n.startsWith("quarantined-")), []);
  } finally {
    await fake.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

Deno.test("poison: openai — a tool call with no result mid-history is repaired before sending", async () => {
  const unanswered = (body: { messages: ChatMessage[] }) => {
    const ms = body.messages;
    for (let i = 0; i < ms.length; i++) {
      for (const c of ms[i].tool_calls ?? []) {
        let j = i + 1;
        while (ms[j]?.role === "tool" && ms[j].tool_call_id !== c.id) j++;
        if (ms[j]?.role !== "tool") {
          return {
            status: 400,
            message: OPENAI.toolCallWithoutResult([c.id]),
            param: "messages.[" + (i + 1) + "].role",
          };
        }
      }
    }
    return undefined;
  };
  const fake = fakeOpenAI(unanswered);
  const dir = await scratchDir("loom-poison-");
  try {
    const history = untrimmed(dir, [
      human("list"),
      said("", {
        tool_calls: [{
          id: "t1",
          type: "function",
          function: { name: "repl_list", arguments: "{}" },
        }],
      }),
      human("never mind"),
      said("", {
        tool_calls: [{
          id: "t2",
          type: "function",
          function: { name: "repl_list", arguments: "{}" },
        }],
      }),
      { role: "tool", from: "tool", tool_call_id: "t2", name: "repl_list", content: "none" },
      said("ok"),
    ]);
    const run = await runTask(new OpenAIProvider("m", fake.url, undefined), history, dir);
    assertEquals(fake.answers, ["ok"], "the orphan must never reach the wire");
    assertEquals(run.status, "idle", run.handoff);
  } finally {
    await fake.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

// ---------------------------------------------------------------------------------------------------
// The classifiers, on the errors the SDKs themselves build.

Deno.test("poison: bedrock — a ThrottlingException is not a rejection; a ValidationException is", () => {
  const conv = [{ role: "user", content: [{ text: "hi" }] }];
  const origins = new WeakMap<object, Culprit>([[conv[0].content[0], { index: 1 }]]);
  const msg = "messages.0.content.0 — " + BEDROCK.throttled;
  const $metadata = { httpStatusCode: 429 };
  assertEquals(
    converseErr(new ThrottlingException({ message: msg, $metadata }), conv, origins),
    undefined,
  );
  const v = converseErr(
    new ValidationException({ message: BEDROCK.blank(0, 0), $metadata: { httpStatusCode: 400 } }),
    conv,
    origins,
  );
  assertEquals(v?.culprit, { index: 1 });
  assertEquals(v?.message, BEDROCK.blank(0, 0), "the provider's words, unchanged");
});

Deno.test("pairing guard: a stray result becomes a labelled user message; a missing one is synthesised", () => {
  const t: ChatMessage[] = [
    { role: "system", content: "s" },
    { role: "tool", tool_call_id: "x", content: "orphan" },
    {
      role: "assistant",
      content: "",
      tool_calls: [{ id: "a", function: { name: "f", arguments: "{}" } }, {
        id: "b",
        function: { name: "f", arguments: "{}" },
      }],
    },
    { role: "tool", tool_call_id: "b", content: "B" },
  ];
  const p = pairToolCalls(t);
  assertEquals(p.messages.map((m) => m.role), ["system", "user", "assistant", "tool", "tool"]);
  assertStringIncludes(p.messages[1].content, "orphan");
  assertEquals(p.messages[4], { role: "tool", tool_call_id: "a", content: NO_RESULT });
  assertEquals(p.origin, [0, 1, 2, 3, -1]);
  const ok: ChatMessage[] = [t[0], { role: "user", content: "hi" }];
  assert(
    pairToolCalls(ok).messages === ok,
    "an intact history is passed through as the same array",
  );
});

// ---------------------------------------------------------------------------------------------------
// The session FILE: a quarantine changes an earlier message in place, which an append cannot carry.

Deno.test("poison: the session file is rewritten — a resume does not bring the poison back", async () => {
  await withConverse({}, async (fake, dir) => {
    const image = bigImage();
    const file = join(dir, ".loom", "sessions", "s1", "conversation.jsonl");
    writeSession(file, [
      human([{ type: "text", text: "look" }, {
        type: "image",
        media_type: "image/png",
        data: image,
      }]),
      said("I see."),
    ]);
    const session = await Session.open({
      workdir: dir,
      provider: "bedrock:test-model",
      task: "",
      mode: "interactive",
      sessionFile: file,
      maxContext: DEFAULT_MAX_CONTEXT,
      maxProcesses: 8,
    });
    try {
      const root = session.start();
      session.send("hello?");
      for (let i = 0; i < 400 && !fake.answers.includes("ok"); i++) {
        await new Promise((r) => setTimeout(r, 25));
      }
      for (let i = 0; i < 200 && root.status === "running"; i++) {
        await new Promise((r) => setTimeout(r, 25));
      }
      assertEquals(fake.answers.map((a) => a.slice(0, 40)), [fake.answers[0].slice(0, 40), "ok"]);
      const saved = JSON.stringify(loadSession(file));
      assert(
        !saved.includes(image.slice(0, 200)),
        "the file still holds the image: a resume re-poisons",
      );
      assertStringIncludes(saved, "quarantined");
    } finally {
      await session.close();
    }
  });
});

// ---------------------------------------------------------------------------------------------------
// CAUSE 3's ORIGIN — review-cli's note: "a tool call left without its result when a dispatch rejects
// inside Promise.all". Measured true on `next`: the worker crashed (terminal) with the call as the last
// thing in its transcript and no result. Now the throw is that call's result.

Deno.test("a dispatch that throws answers its own call — no orphan, no crash", async () => {
  const dir = await scratchDir("loom-poison-");
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "go",
    workdir: dir,
    logDir: join(dir, "logs"),
    provider: new ScriptedProvider([{ tool: "repl_list", args: {} }, { final: "after" }]),
    rolloutTtlSec: ttlFloor(30),
    mode: "task",
  });
  try {
    const root = rollout.start();
    // The seam: `#dispatch` looks the handler up on the instance, so this is the handler that runs.
    (root as unknown as Record<string, unknown>).repl_list = () => {
      throw new Error("boom: a handler threw");
    };
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline && !(root.lastHandoff && root.status !== "running")) {
      await new Promise((r) => setTimeout(r, 20));
    }
    assertEquals(root.status, "idle", JSON.stringify(root.lastHandoff ?? {}).slice(0, 300));
    const t = root.transcript as ChatMessage[];
    const call = t.findIndex((m) => m.tool_calls?.length);
    assertEquals(t[call + 1].role, "tool", "the call must be answered right after it");
    assertEquals(t[call + 1].tool_call_id, t[call].tool_calls[0].id);
    assertStringIncludes(JSON.stringify(t[call + 1].content), "boom: a handler threw");
    assertStringIncludes(JSON.stringify(root.lastHandoff), "after");
  } finally {
    await rollout.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

// ---------------------------------------------------------------------------------------------------
// The SIZE of a resumed image. A resume estimates its context before the first call; at four characters
// a token a 4.4 MB base64 image read as ~1.1M tokens — past HARD of a 200K window — so the root compacted
// its history away before sending anything (found while building the oversized-image test above).

Deno.test("a resumed history with one big image does NOT compact before its first call", async () => {
  await withConverse({}, async (fake, dir) => {
    // 1000x1000 claimed by the IHDR, 4.4 MB of base64: under Bedrock's 5 MB, so the request is valid.
    const image = png(1000, 1000, 3_300_000);
    const history = resumed(dir, [
      human([{ type: "text", text: "what is this?" }, {
        type: "image",
        media_type: "image/png",
        data: image,
      }]),
      said("A picture."),
    ]);
    const rollout = new Rollout({
      maxContext: DEFAULT_MAX_CONTEXT,
      task: "carry on",
      workdir: dir,
      logDir: join(dir, "logs"),
      provider: new BedrockProvider("test-model", 16),
      rolloutTtlSec: ttlFloor(30),
      mode: "task",
      resume: history,
    });
    try {
      const root = rollout.start();
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline && !(root.lastHandoff && root.status !== "running")) {
        await new Promise((r) => setTimeout(r, 20));
      }
      assertEquals(
        root.compactions,
        0,
        "compacted before the first call — the image was costed as text",
      );
      assertEquals(fake.answers, ["ok"], "one request, the turn itself");
      assert(
        JSON.stringify(fake.bodies[0]).includes(image.slice(0, 200)),
        "the image must be in it",
      );
      assertEquals(root.status, "idle", JSON.stringify(root.lastHandoff ?? {}).slice(0, 300));
    } finally {
      await rollout.close();
    }
  });
});

Deno.test("estimate: an image costs its pixels (w*h/750, capped), read from PNG/GIF/JPEG/WebP headers", () => {
  const u = (xs: number[], pad = 64) => {
    const b = new Uint8Array(Math.max(pad, xs.length));
    b.set(xs);
    return b;
  };
  // GIF89a, 300x200 little-endian.
  assertEquals(imageSize(u([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 44, 1, 200, 0])), [300, 200]);
  // JPEG: SOI, a 16-byte APP0, then SOF0 with height 480, width 640.
  const app0 = [0xff, 0xe0, 0, 16, ...new Array(14).fill(0)];
  assertEquals(imageSize(u([0xff, 0xd8, ...app0, 0xff, 0xc0, 0, 17, 8, 1, 0xe0, 2, 0x80])), [
    640,
    480,
  ]);
  // WebP VP8X, canvas 1024x768 stored minus one, 24-bit little-endian.
  const riff = [
    0x52,
    0x49,
    0x46,
    0x46,
    0,
    0,
    0,
    0,
    0x57,
    0x45,
    0x42,
    0x50,
    0x56,
    0x50,
    0x38,
    0x58,
    10,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
  ];
  assertEquals(imageSize(u([...riff, 0xff, 0x03, 0, 0xff, 0x02, 0])), [1024, 768]);
  // The cost: 300x200 = 80 tokens; 8000x8000 is resized first, so the documented cap; unreadable = the cap.
  assertEquals(imageTokens(png(300, 200)), 80);
  assertEquals(imageTokens(png(8000, 8000)), IMAGE_TOKENS_MAX);
  assertEquals(
    imageTokens(b64(new Uint8Array(1_000_000))),
    IMAGE_TOKENS_MAX,
    "never the base64 length",
  );
  // A transcript: the text by characters, the image by its pixels — not 1.1M tokens of base64.
  const big = png(1000, 1000, 3_300_000);
  const t = [{
    role: "user",
    content: [{ type: "text", text: "x".repeat(400) }, {
      type: "image",
      media_type: "image/png",
      data: big,
    }],
  }];
  const est = estimateTokens(t);
  assert(est > 1333 && est < 1333 + 200, "text ~100 + image 1334, got " + est);
});

Deno.test("estimate: a PDF costs 3,000 tokens a page; a text document its characters", () => {
  const enc = (s: string) => b64(new TextEncoder().encode(s));
  const pdf =
    "%PDF-1.4\n1 0 obj << /Type /Pages /Count 2 >>\n2 0 obj << /Type /Page >>\n3 0 obj << /Type/Page >>\n";
  assertEquals(documentTokens({ format: "pdf", data: enc(pdf) }), 2 * PDF_TOKENS_PER_PAGE);
  assertEquals(documentTokens({ format: "txt", data: enc("y".repeat(4000)) }), 1000);
});

// ══ CONTENT REFUSALS ══════════════════════════════════════════════════════════════════════════════
//
// A CONTENT REFUSAL — a provider's safety filter declining the content — is ONE loom-level outcome
// (`ContentRefusal`, loom/providers/rejection.ts), whichever provider says it: never retried, one notice
// saying "continue" resends the same content, a compaction that falls back saying it was a refusal, and
// a task run that ends `refused` (exit 3, meta.json `outcome`) so an eval does not count it as a wrong
// answer. Decided 2026-09-28 (session review item 7). Each provider is driven through its REAL client
// against a local fake, so "no retry was sent" is a count of requests the server actually received.

// deno-lint-ignore no-explicit-any
type Json = any;
const hello: ChatMessage[] = [{ role: "user", content: "hello" }];

/** What `generate` threw, or a failure naming the turn it returned instead. */
async function thrown(p: Promise<unknown>): Promise<unknown> {
  return await p.then((t) => {
    throw new Error("expected a refusal, got a turn: " + JSON.stringify(t));
  }, (e) => e);
}

// ── bedrock ──────────────────────────────────────────────────────────────────────────────────────

/** The real Converse client, real SigV4, against a local endpoint answering every request with `res`. */
async function withBedrock(res: Json, fn: (p: BedrockProvider, bodies: string[]) => Promise<void>) {
  const bodies: string[] = [];
  const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, async (req) => {
    bodies.push(await req.text());
    return converseStreamResponse(res);
  });
  try {
    await withFakeAws("http://127.0.0.1:" + server.addr.port, async () => {
      await fn(new BedrockProvider("test-model", 64), bodies);
    });
  } finally {
    await server.shutdown();
  }
}

// The SDK pools keep-alive sockets it owns; the server is shut down in `finally`.
const SDK = { sanitizeOps: false, sanitizeResources: false };

Deno.test({
  ...SDK,
  name:
    "bedrock: stopReason content_filtered — the empty, reasoning-only turn measured 4 times — is a ContentRefusal, sent once",
  fn: () =>
    withBedrock({
      // The shape in the logs: only reasoning, 467-937 output tokens, and the filter's stop reason.
      output: {
        message: {
          role: "assistant",
          content: [{ reasoningContent: { reasoningText: { text: "hm" } } }],
        },
      },
      stopReason: "content_filtered",
      usage: { inputTokens: 5, outputTokens: 467, totalTokens: 472 },
    }, async (p, bodies) => {
      const e = await thrown(p.generate(hello, []));
      // MUTANT: drop the BEDROCK_REFUSALS check in parseTurn — it is the old "empty turn" Error again.
      assertInstanceOf(e, ContentRefusal);
      assertEquals(e.provider, "bedrock");
      assertEquals(e.signal, "stopReason: content_filtered");
      assertEquals(
        bodies.length,
        1,
        "a refusal is never retried: the same content is refused again",
      );
    }),
});

Deno.test({
  ...SDK,
  name:
    "bedrock: stopReason guardrail_intervened is the same outcome even though the turn carries text",
  fn: () =>
    withBedrock({
      // A guardrail answers with its own canned message; that text is not the model's answer.
      output: {
        message: { role: "assistant", content: [{ text: "Sorry, I cannot help with that." }] },
      },
      stopReason: "guardrail_intervened",
      usage: { inputTokens: 5, outputTokens: 7, totalTokens: 12 },
    }, async (p, bodies) => {
      const e = await thrown(p.generate(hello, []));
      assertInstanceOf(e, ContentRefusal);
      assertEquals(e.signal, "stopReason: guardrail_intervened");
      assertEquals(bodies.length, 1);
    }),
});

// ── anthropic ────────────────────────────────────────────────────────────────────────────────────

/** The documented streaming refusal: partial text, then `stop_reason: "refusal"` with `stop_details`. */
function refusalStream(details: Json) {
  return anthropicAnswer(["Hello.."]).map((s: Json) =>
    s.type === "message_delta"
      ? { ...s, delta: { stop_reason: "refusal", stop_sequence: null, stop_details: details } }
      : s
  );
}

function anthropicAt(url: string) {
  return new AnthropicProvider("claude-test", {
    baseUrl: url,
    apiKey: "sk-test",
    maxTokens: 64,
    attempts: 10,
    midStreamTries: 3,
    sleep: () => Promise.resolve(),
  });
}

Deno.test("anthropic: stop_reason refusal is a ContentRefusal carrying stop_details, sent once — partial text is not an answer", async () => {
  const details = {
    type: "refusal",
    category: "cyber",
    explanation: "This request was declined because it could enable cyber harm.",
  };
  const srv = fakeAnthropicStream(() => refusalStream(details));
  try {
    const e = await thrown(anthropicAt(srv.url).generate(hello, []));
    // MUTANT: drop the `stop_reason === "refusal"` check in parseMessage — "Hello.." comes back as a turn.
    assertInstanceOf(e, ContentRefusal);
    assertEquals(e.provider, "anthropic");
    assertEquals(e.signal, "stop_reason: refusal, category cyber");
    // MUTANT: stop copying `stop_details` off message_delta — the explanation is lost.
    assertEquals(e.detail, details.explanation);
    assertEquals(srv.bodies.length, 1, "a refusal is never retried");
  } finally {
    await srv.close();
  }
  // null category and explanation are documented too: the refusal still stands, with nothing invented.
  const bare = fakeAnthropicStream(() =>
    refusalStream({ type: "refusal", category: null, explanation: null })
  );
  try {
    const e = await thrown(anthropicAt(bare.url).generate(hello, []));
    assertInstanceOf(e, ContentRefusal);
    assertEquals(e.signal, "stop_reason: refusal");
    assertEquals(e.detail, undefined);
  } finally {
    await bare.close();
  }
});

// ── openai-compatible ────────────────────────────────────────────────────────────────────────────

function openAIServing(answer: () => Response) {
  let calls = 0;
  const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, async (req) => {
    await req.body?.cancel();
    calls++;
    return answer();
  });
  return {
    provider: new OpenAIProvider("m", "http://127.0.0.1:" + server.addr.port + "/v1", "sk-test"),
    calls: () => calls,
    stop: () => server.shutdown(),
  };
}

Deno.test("openai: finish_reason content_filter is a ContentRefusal, sent once — whatever content arrived first", async () => {
  const s = openAIServing(() =>
    completionSseResponse({
      choices: [{
        message: { role: "assistant", content: "Here is the start of" },
        finish_reason: "content_filter",
      }],
    })
  );
  try {
    const e = await thrown(s.provider.generate(hello, []));
    // MUTANT: drop the content_filter check in parseCompletion — half a sentence becomes the answer.
    assertInstanceOf(e, ContentRefusal);
    assertEquals(e.provider, "openai");
    assertEquals(e.signal, "finish_reason: content_filter");
    assertEquals(s.calls(), 1, "a refusal is never retried");
  } finally {
    await s.stop();
  }
});

Deno.test("openai: a 400 with error.code content_filter (Azure's prompt filter) is a ContentRefusal, not a ProviderRejection", async () => {
  const s = openAIServing(() =>
    Response.json({
      error: {
        message:
          "The response was filtered due to the prompt triggering Azure OpenAI's content management policy.",
        type: null,
        param: "prompt",
        code: "content_filter",
        status: 400,
      },
    }, { status: 400 })
  );
  try {
    const e = await thrown(s.provider.generate(hello, []));
    // MUTANT: drop the `e.code === "content_filter"` check — it leaves as a ProviderRejection, which the
    // agent would try to quarantine a block for.
    assert(!(e instanceof ProviderRejection), "a refusal of content is not an invalid request");
    assertInstanceOf(e, ContentRefusal);
    assertEquals(e.signal, "error.code: content_filter");
    assertStringIncludes(e.message, "content management policy");
    assertEquals(s.calls(), 1);
  } finally {
    await s.stop();
  }
});

Deno.test("openai: a message whose `refusal` is set with nothing else is a ContentRefusal; vLLM's null `refusal` is not", () => {
  const e = (() => {
    try {
      parseCompletion({
        choices: [{
          message: { role: "assistant", content: null, refusal: "I can't help with that." },
          finish_reason: "stop",
        }],
      });
    } catch (e) {
      return e;
    }
  })();
  assertInstanceOf(e, ContentRefusal);
  assertEquals(e.detail, "I can't help with that.");
  // Measured: vLLM sends `refusal: null` on every message. That must stay an ordinary answer.
  const t = parseCompletion({
    choices: [{
      message: { role: "assistant", content: "hi", refusal: null },
      finish_reason: "stop",
    }],
  });
  assertEquals(t.text, "hi");
});

Deno.test("openai: a STREAMED refusal (`delta.refusal`) reaches the parser and is a ContentRefusal, sent once", async () => {
  const base = { id: "c1", object: "chat.completion.chunk", created: 0, model: "m" };
  const chunk = (delta: Json, finish: string | null = null) =>
    sseFrame({ ...base, choices: [{ index: 0, delta, finish_reason: finish }] });
  const s = openAIServing(() =>
    new Response(
      new Blob([
        chunk({ role: "assistant", content: "" }),
        chunk({ refusal: "I can't " }),
        chunk({ refusal: "help with that." }),
        chunk({}, "stop"),
        sseFrame("[DONE]"),
      ] as BlobPart[]).stream(),
      { headers: { "content-type": "text/event-stream" } },
    )
  );
  try {
    const e = await thrown(s.provider.generate(hello, []));
    // MUTANT: stop accumulating `delta.refusal` in assembleCompletion — an empty turn comes back instead.
    assertInstanceOf(e, ContentRefusal);
    assertEquals(e.detail, "I can't help with that.");
    assertEquals(s.calls(), 1);
  } finally {
    await s.stop();
  }
});

// ── the agent: one place, one notice, no retry ───────────────────────────────────────────────────

const FILTERED = () => new ContentRefusal("bedrock", "stopReason: content_filtered");

Deno.test("notice: says the PROVIDER refused THIS content, that it was not retried, and that continue resends it", () => {
  const n = refusalNotice(FILTERED());
  assertEquals(
    n,
    "[loom] the provider refused this content — bedrock refused this content (stopReason: content_filtered). " +
      'Not retried: the same request is refused again. Saying "continue" resends the same content, so ' +
      "rephrase or change the request (or drop what triggered it) instead.",
  );
});

/** A provider whose first `refusals` calls are refused, and which answers `ok` after that. */
function refusing(refusals: number) {
  const seen: number[] = [];
  const p = {
    generate(m: ChatMessage[]): Promise<AssistantTurn> {
      seen.push(m.length);
      if (seen.length <= refusals) return Promise.reject(FILTERED());
      return Promise.resolve({ text: "ok", toolCalls: [] });
    },
  };
  return { provider: testProvider(p), seen };
}

async function settled(root: { status: string; lastHandoff?: unknown }) {
  for (let i = 0; i < 600 && !(root.lastHandoff && root.status !== "running"); i++) {
    await new Promise((r) => setTimeout(r, 20));
  }
}

Deno.test('agent: a refusal is handled in one place — no retry, the notice, parked; "continue" resends the same content', async () => {
  const workdir = await scratchDir("loom-refusal-agent-");
  const { provider, seen } = refusing(1);
  const rollout = new Rollout({
    task: "",
    workdir,
    logDir: join(workdir, "logs"),
    provider,
    rolloutTtlSec: ttlFloor(30),
    maxContext: DEFAULT_MAX_CONTEXT,
    mode: "interactive",
  });
  try {
    const root = rollout.start();
    root.send("tell me something filtered");
    await settled(root);
    // MUTANT: in the loop, catch a ContentRefusal and call the provider again — this is 2.
    assertEquals(seen.length, 1, "the refusal was retried: " + seen.length + " calls");
    assertEquals(
      root.status,
      "idle",
      "a conversation waits for the person, as for any provider error",
    );
    const said = JSON.stringify(rollout.handoffs.at(-1));
    // MUTANT: print the generic "provider error:" line for a refusal too — the notice is missing.
    assertStringIncludes(said, "the provider refused this content");
    assertStringIncludes(said, "resends the same content");
    assert(
      !said.includes("provider error:"),
      "a refusal is not reported as a generic provider error",
    );
    assertEquals(root.refusal?.signal, "stopReason: content_filtered");
    // Nothing was appended for the refused turn, so "continue" really does resend the same history.
    root.send("continue");
    await new Promise((r) => setTimeout(r, 50));
    await settled(root);
    assertEquals(seen.length, 2);
    assertEquals(seen[1], seen[0] + 1, 'the second request is the first plus the "continue"');
    assertEquals(root.refusal, undefined, "an answered turn clears the refusal");
  } finally {
    await rollout.close();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

Deno.test("task: a refused root ends with the outcome `refused` and exit 3 — not a wrong answer (0), not a fault (1)", async () => {
  const workdir = await scratchDir("loom-refusal-task-");
  const { provider, seen } = refusing(99);
  const rollout = new Rollout({
    task: "tell me something filtered",
    workdir,
    logDir: join(workdir, "logs"),
    provider,
    rolloutTtlSec: ttlFloor(30),
    maxContext: DEFAULT_MAX_CONTEXT,
    mode: "task",
  });
  try {
    const root = rollout.start();
    await settled(root);
    const r = rollout.result();
    assertEquals(seen.length, 1, "not retried in a task run either");
    // MUTANT: exitCode 1 for every failed root (the code before this) — this is 1.
    assertEquals(r.exitCode, 3);
    assertEquals(r.outcome, "refused");
    assertEquals(r.refusal?.provider, "bedrock");
    assertEquals(r.refusal?.signal, "stopReason: content_filtered");
  } finally {
    await rollout.close();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

Deno.test("task: any OTHER provider error in a task run stays `failed`, exit 1", async () => {
  const workdir = await scratchDir("loom-refusal-fault-");
  const p = testProvider({ generate: () => Promise.reject(new Error("INJECTED 503")) });
  const rollout = new Rollout({
    task: "anything",
    workdir,
    logDir: join(workdir, "logs"),
    provider: p,
    rolloutTtlSec: ttlFloor(30),
    maxContext: DEFAULT_MAX_CONTEXT,
    mode: "task",
  });
  try {
    await settled(rollout.start());
    const r = rollout.result();
    // MUTANT: `refused` whenever the root failed — this is 3.
    assertEquals(r.exitCode, 1);
    assertEquals(r.outcome, "failed");
    assertEquals(r.refusal, undefined);
  } finally {
    await rollout.close();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

Deno.test("task: an OpenAI EMPTY turn is an ordinary provider error — `failed`, exit 1, sent once", async () => {
  // No path of its own: parseCompletion throws the same kind of Error bedrock.ts and anthropic.ts throw
  // for an empty turn, and the agent's one catch treats it as any other provider error. Before, this was
  // an empty reply the task run stored and ended on — exit 0, scored as an answer.
  const workdir = await scratchDir("loom-openai-empty-");
  const s = openAIServing(() =>
    completionSseResponse({
      choices: [{ message: { role: "assistant", content: "" }, finish_reason: "stop" }],
    })
  );
  const rollout = new Rollout({
    task: "anything",
    workdir,
    logDir: join(workdir, "logs"),
    provider: s.provider,
    rolloutTtlSec: ttlFloor(30),
    maxContext: DEFAULT_MAX_CONTEXT,
    mode: "task",
  });
  try {
    await settled(rollout.start());
    const r = rollout.result();
    // MUTANT: drop the empty-turn check in parseCompletion — the run ends on an empty reply, not 1.
    assertEquals(r.exitCode, 1);
    assertEquals(r.outcome, "failed");
    assertEquals(r.refusal, undefined, "an empty turn is not a refusal");
    assertEquals(s.calls(), 1, "not retried");
  } finally {
    await rollout.close();
    await s.stop();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

// The CLI's exit code and meta.json for a content refusal: `tests/main_exit_codes_test.ts`. A refused
// COMPACTOR: `tests/hang_backstop_test.ts`, beside the wedged one. Both spawn a real process or run a
// real compaction, so each is a file of its own rather than a section of this one.

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
