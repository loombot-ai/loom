// A REQUEST REFUSED AS INVALID, REPAIRED BY REWRITING WHAT IT ADDED AS TEXT (`loom/refused_turn.ts`,
// `worker/agent.ts` `#repair`). End to end through the REAL adapters and SDKs against local endpoints that
// refuse in the services' measured words. One test per refusal shape loom handles or has hit, plus the
// two WebArena loops replayed, the cap, and "too long" going to compaction first, then to the rewrite.
import { assert, assertEquals, assertMatch, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { BedrockProvider, toConverse } from "../loom/providers/bedrock.ts";
import { OpenAIProvider, toMessages } from "../loom/providers/openai.ts";
import { toAnthropic } from "../loom/providers/anthropic.ts";
import { wireToolName } from "../loom/providers/shared.ts";
import { applyCompaction, summaryMessage } from "../loom/compact.ts";
import { asText, QUOTE_MAX, quoteProvider, rewrites, sinceAccepted } from "../loom/refused_turn.ts";
import { isTooLong } from "../loom/providers/rejection.ts";
import type { ChatMessage, Provider } from "../loom/providers/types.ts";
import { Rollout } from "../loom/worker/rollout.ts";
import type { AgentWorker } from "../loom/worker/agent.ts";
import { openConversation, writeSession } from "../loom/sessions.ts";
import {
  awsTarget,
  BEDROCK,
  fakeConverse,
  fakeOpenAI,
  type FakeServer,
  OPENAI,
  withFakeAws,
} from "./fixtures/fake_rejecting_providers.ts";
import { scratchDir } from "./fixtures/scratch.ts";
import { answered, begin } from "./fixtures/one_task.ts";
import { within } from "./fixtures/stream_stall_cases.ts";

// deno-lint-ignore no-explicit-any -- decoded JSON request bodies.
type Json = any;

const b64 = (u: Uint8Array) => btoa(Array.from(u, (c) => String.fromCharCode(c)).join(""));

/** A PNG header claiming `w`x`h`, padded to `bytes` — the fake reads the IHDR and the length only. */
function png(w: number, h: number, bytes = 64): string {
  const u = new Uint8Array(bytes);
  u.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(u.buffer).setUint32(16, w);
  new DataView(u.buffer).setUint32(20, h);
  return b64(u);
}

const human = (content: unknown): ChatMessage => ({ role: "user", from: "human", content });
const said = (content: string, extra: ChatMessage = {}): ChatMessage => ({
  role: "assistant",
  from: "agent",
  content,
  ...extra,
});
const call = (id: string, name: string, args = "{}") => ({
  id,
  type: "function",
  function: { name, arguments: args },
});
const result = (id: string, name: string, content: unknown): ChatMessage => ({
  role: "tool",
  from: "tool",
  tool_call_id: id,
  name,
  content,
});
const image = (data: string) => ({ type: "image", media_type: "image/png", data });

/** A conversation as it was written to disk, read back through the real reader (the resume route). */
function resumed(dir: string, msgs: ChatMessage[]): ChatMessage[] {
  const file = join(dir, "conversation.jsonl");
  writeSession(file, msgs);
  return openConversation(file).history;
}

/**
 * THE ROOT'S HANDOFFS, AS AN EVENT. `hook` is a Rollout's `onHandoff`; `answered(root, from)` resolves at the
 * first handoff that finds the root ANSWERED with more than `from` steps taken - so the opening handoff a
 * conversation makes before its first message is not mistaken for an answer. A real 15 s ceiling fails a hang.
 */
function handoffWaiter() {
  let wake = () => {};
  return {
    hook: () => wake(),
    answered: (root: AgentWorker, from: number) =>
      within(
        15_000,
        "the root to answer (a hang, not a verdict)",
        (async () => {
          while (!(root.steps > from && answered(root))) await new Promise<void>((r) => wake = r);
        })(),
      ),
  };
}

/** One root sent one message, resuming `history` against `provider`, until it hands off. */
async function oneTurn(
  provider: Provider,
  history: ChatMessage[],
  workdir: string,
  maxContext = 200_000,
  home?: string,
): Promise<{ transcript: ChatMessage[]; handoff: string; status: string; logDir: string }> {
  const handoffs = handoffWaiter();
  const rollout = new Rollout({
    maxContext,
    workdir,
    logDir: join(workdir, "logs"),
    provider,
    resume: history,
    ...(home ? { home } : {}),
    onHandoff: handoffs.hook,
  });
  try {
    const root = begin(rollout, "carry on");
    // THE ANSWER IS THE HANDOFF: a root that is idle is not sending, so whatever the fake has counted by
    // then is all this turn sent. A turn that looped would never hand off, and the ceiling says so.
    await handoffs.answered(root, 0);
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

async function withConverse<T>(
  opts: Parameters<typeof fakeConverse>[0],
  fn: (fake: FakeServer, dir: string) => Promise<T>,
): Promise<T> {
  const fake = fakeConverse(opts);
  const dir = await scratchDir("loom-refused-");
  try {
    return await withFakeAws(fake.url, () => fn(fake, dir));
  } finally {
    await fake.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}

const textOf = (m: ChatMessage) =>
  typeof m.content === "string" ? m.content : JSON.stringify(m.content);
const notices = (t: ChatMessage[]) =>
  t.filter((m) =>
    m.about?.kind === "refused-turn" && m.role === "user" &&
    textOf(m).startsWith("[loom] The provider refused")
  );
const archive = (logDir: string, n: number) =>
  JSON.parse(Deno.readTextFileSync(join(logDir, "trace", `quarantined-${n}.jsonl`)).trim());

// ---------------------------------------------------------------------------------------------------
// A BAD TOOL NAME IN THE HISTORY, replayed. Converse checks every `toolUse.name` in the HISTORY against
// `[a-zA-Z0-9_-]+`, and a model can call `workers.playwright.submit_final_answer` as a direct tool. Its
// refusal names the field with a 1-BASED path (`messages.18.member.content.2` = wire 17, block 1, measured
// 2026-12-19); a repair that read it 0-based would "repair" the tool RESULT with a placeholder of a
// placeholder, and loop.

const DOTTED = "workers.playwright.submit_final_answer";
/** Converse's measured refusal for an illegal `toolUse.name`, 1-based as the service writes it. */
const nameRefusal = (i: number, j: number) =>
  "1 validation error detected: Value at 'messages." + (i + 1) + ".member.content." + (j + 1) +
  ".member.toolUse.name' failed to satisfy constraint: Member must satisfy regular expression pattern: " +
  "[a-zA-Z0-9_-]+";
/** The fake's rule: refuse a toolUse whose name fails `legal`, at its (1-based) place, as Converse does. */
const refuseNames = (legal: (name: string) => boolean) => (body: Json) => {
  const msgs: Json[] = body.messages ?? [];
  for (let i = 0; i < msgs.length; i++) {
    const c: Json[] = msgs[i].content ?? [];
    for (let j = 0; j < c.length; j++) {
      const name = c[j].toolUse?.name;
      if (typeof name === "string" && !legal(name)) return nameRefusal(i, j);
    }
  }
  return undefined;
};

/** The transcript as it stood at the first refusal: `accepted` tool turns, then the dotted call + result. */
function webarena(accepted: number): ChatMessage[] {
  const t: ChatMessage[] = [human("Find the order total and submit it.")];
  for (let k = 0; k < accepted; k++) {
    t.push(
      said("", { tool_calls: [call("t" + k, "repl_run", JSON.stringify({ code: "step " + k }))] }),
    );
    t.push(result("t" + k, "repl_run", "page " + k));
  }
  t.push(said("", {
    reasoning: { text: "", signature: "SIG-OK" },
    tool_calls: [call("tz", DOTTED, JSON.stringify({ answer: "$42" }))],
  }));
  t.push(result("tz", DOTTED, "[loom] unknown tool " + DOTTED));
  return t;
}

for (const [label, accepted, wire] of [["run 1", 8, 17], ["run 2", 9, 19]] as const) {
  Deno.test(`webarena, benchmark ${label}: the dotted name is rewritten on the wire, so the request is never refused`, async () => {
    await withConverse(
      { refuse: refuseNames((n) => /^[a-zA-Z0-9_-]+$/.test(n)) },
      async (fake, dir) => {
        const history = resumed(dir, webarena(accepted));
        // The shape the refusal named: wire `wire` (0-based) block 1 is the dotted call.
        const { messages } = toConverse([{ role: "system", content: "s" }, ...history]);
        assertEquals(messages[wire].content[1].toolUse.name, wireToolName(DOTTED));
        const run = await oneTurn(new BedrockProvider("test-model", 16), history, dir);
        assertEquals(fake.answers, ["ok"], "PREVENTION: zero refusals");
        assertEquals(run.status, "idle", run.handoff);
        // The transcript keeps the name the model really used.
        assert(JSON.stringify(run.transcript).includes(DOTTED));
      },
    );
  });

  Deno.test(`webarena, benchmark ${label}: refused anyway, the turn is rewritten as text ONCE and the agent continues`, async () => {
    // A provider rule loom does NOT prevent: this fake refuses the sanitised name too.
    await withConverse(
      { refuse: refuseNames((n) => !n.includes("workers")) },
      async (fake, dir) => {
        const history = resumed(dir, webarena(accepted));
        const run = await oneTurn(new BedrockProvider("test-model", 16), history, dir);
        // ONE refusal, ONE repair, then accepted. Not 5,347.
        assertEquals(fake.answers, [nameRefusal(wire, 1), "ok"]);
        assertEquals(fake.bodies.length, 2);
        assertEquals(run.status, "idle", run.handoff);
        // The retry carries NO toolUse for the dotted call, and every earlier, accepted pair untouched.
        const uses = (fake.bodies[1].messages as Json[]).flatMap((m) => m.content)
          .filter((b: Json) => b.toolUse);
        assertEquals(uses.length, accepted, "only the refused turn lost its structure");
        // What the agent sees: its own call, the result, and the provider's words.
        const turn = run.transcript.find((m) =>
          m.role === "assistant" && textOf(m).includes("you called " + DOTTED)
        );
        assert(turn, "the call is recorded in the assistant's own text");
        assertEquals(turn.tool_calls, undefined);
        assertEquals(turn.reasoning, undefined, "the rewritten turn's signed reasoning is dropped");
        assertStringIncludes(textOf(turn), '{"answer":"$42"}');
        assert(
          run.transcript.some((m) => textOf(m).includes("[loom] the result of " + DOTTED)),
          "the result is recorded as text",
        );
        const [notice] = notices(run.transcript);
        assertStringIncludes(textOf(notice), nameRefusal(wire, 1), "the provider's own words");
        // The originals are on disk, verbatim.
        const kept = archive(run.logDir, 1);
        assertEquals(kept.rejection, nameRefusal(wire, 1));
        assert(JSON.stringify(kept.originals).includes("SIG-OK"));
      },
    );
  });
}

// ---------------------------------------------------------------------------------------------------
// THE OTHER SHAPES.

Deno.test("shape: an oversized image JUST READ (in a tool result) — only the new turn is rewritten", async () => {
  const big = png(9000, 10, 96);
  // The fake's measured image rules look at top-level blocks; a picture inside a tool result is refused
  // the same way by the service, in the same words.
  await withConverse({
    refuse: (body) => JSON.stringify(body).includes(big) ? BEDROCK.imageDims(2, 0) : undefined,
  }, async (fake, dir) => {
    const old = png(10, 10);
    const history = resumed(dir, [
      human([{ type: "text", text: "compare" }, image(old)]),
      said("", { tool_calls: [call("r1", "repl_run")] }),
      result("r1", "repl_run", [{ type: "text", text: "here it is" }, image(big)]),
    ]);
    const run = await oneTurn(new BedrockProvider("test-model", 16), history, dir);
    assertEquals(fake.answers.length, 2, JSON.stringify(fake.answers));
    assertStringIncludes(fake.answers[0], "image dimensions exceed");
    assertEquals(fake.answers[1], "ok");
    assert(!JSON.stringify(fake.bodies[1]).includes(big), "the retry still carried the picture");
    // The OLDER image, accepted before, is still a real image: nothing old was touched.
    const images = (fake.bodies[1].messages as Json[]).flatMap((m) => m.content).filter((b: Json) =>
      b.image
    );
    assertEquals(images.length, 1, "the person's earlier picture stays");
    assert(run.transcript.some((m) => textOf(m).includes("an image (image/png")));
    assertEquals(archive(run.logDir, 1).originals.length >= 2, true);
  });
});

Deno.test("shape: a refusal naming NOTHING (OpenAI-compatible mime mismatch) takes only the NEW picture", async () => {
  const old = png(10, 10, 64);
  const fresh = png(11, 11, 80);
  // The endpoint refuses the new picture only — the one whose bytes it cannot decode.
  const fake = fakeOpenAI((body) =>
    JSON.stringify(body.messages).includes(fresh.slice(0, 100))
      ? { status: 400, message: OPENAI.mimeMismatch, param: null }
      : undefined
  );
  const dir = await scratchDir("loom-refused-openai-");
  try {
    const history = resumed(dir, [
      human([{ type: "text", text: "first" }, image(old)]),
      said("A small picture."),
      human([{ type: "text", text: "and this one?" }, image(fresh)]),
    ]);
    const run = await oneTurn(new OpenAIProvider("m", fake.url, undefined), history, dir);
    assertEquals(fake.answers, [OPENAI.mimeMismatch, "ok"]);
    assertEquals(run.status, "idle", run.handoff);
    assert(
      JSON.stringify(fake.bodies[1]).includes(old.slice(0, 100)),
      "the OLD picture is still sent",
    );
    // The person's words survive the rewrite.
    assert(run.transcript.some((m) => textOf(m).includes("and this one?\n[loom] an image")));
  } finally {
    await fake.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

Deno.test("shape: a sixth document — the refused request's new one goes, and the count is back under", async () => {
  const doc = (name: string) => ({
    type: "document",
    media_type: "text/csv",
    format: "csv",
    name,
    data: btoa("a,b\n1,2\n" + name),
  });
  // capAttachments keeps a sixth document off Converse's wire; this endpoint refuses FIVE, so the
  // refusal is one loom does not prevent and the backstop is what is tested.
  await withConverse({
    refuse: (body) =>
      JSON.stringify(body.messages).split('"document"').length - 1 >= 5
        ? BEDROCK.tooManyDocuments
        : undefined,
  }, async (fake, dir) => {
    const history = resumed(dir, [
      human([{ type: "text", text: "four files" }, doc("a"), doc("b"), doc("c"), doc("d")]),
      said("Read them."),
      human([{ type: "text", text: "one more" }, doc("e")]),
    ]);
    const run = await oneTurn(new BedrockProvider("test-model", 16), history, dir);
    assertEquals(fake.answers, [BEDROCK.tooManyDocuments, "ok"]);
    assert(run.transcript.some((m) => textOf(m).includes("the document e (csv")));
  });
});

Deno.test("shape: an OLD poison (resumed session) — nothing new to rewrite, so the whole history is, once", async () => {
  await withConverse({}, async (fake, dir) => {
    const big = png(10, 10, 5_300_000);
    const history = resumed(dir, [
      human([{ type: "text", text: "what is in this picture?" }, image(big)]),
      said("A very large picture."),
    ]);
    const run = await oneTurn(new BedrockProvider("test-model", 16), history, dir);
    assertEquals(fake.answers.length, 2, JSON.stringify(fake.answers));
    assertStringIncludes(fake.answers[0], "image exceeds 5 MB maximum");
    assertEquals(fake.answers[1], "ok");
    assertEquals(run.status, "idle", run.handoff);
    assertEquals(archive(run.logDir, 1).from, 1, "the whole history was the unit");
    const described = textOf(run.transcript[1]);
    assert(described.startsWith("what is in this picture?\n[loom] "), described);
    assertStringIncludes(described, "image/png");
    assertStringIncludes(described, "5176 KB");
    assertEquals(archive(run.logDir, 1).originals[0].message.content[1].data, big);
  });
});

Deno.test("shape: a stale signature (issue #3) — the delta rewrite does not cure it, the wider one does", async () => {
  const refusal =
    "The model returned the following errors: Invalid `signature` in `thinking` block: the block is " +
    "bound to a different conversation or request. Content before this block differs from when it was " +
    "created, first at `messages.3.content.1`";
  await withConverse({
    refuse: (body) => JSON.stringify(body).includes("SIG-STALE") ? refusal : undefined,
  }, async (fake, dir) => {
    const history = resumed(dir, [
      human("go"),
      said("thinking about it", { reasoning: { text: "", signature: "SIG-STALE" } }),
      human("carry on"),
      said("done", { reasoning: { text: "", signature: "SIG-AFTER" } }),
      human("one more"),
    ]);
    const run = await oneTurn(new BedrockProvider("test-model", 16), history, dir);
    // Refused, delta rewritten (SIG-AFTER goes, SIG-STALE stays), refused, whole history, accepted.
    assertEquals(fake.answers, [refusal, refusal, "ok"]);
    assertEquals(run.status, "idle", run.handoff);
    const turns = run.transcript.filter((m) => m.role === "assistant");
    assertEquals(turns.map((m) => m.reasoning), [undefined, undefined, undefined]);
    assertEquals(turns[0].content, "thinking about it", "the turn's own text is untouched");
  });
});

Deno.test("shape: a stale signature after compaction is PREVENTED — the kept tail carries no reasoning", () => {
  const t: ChatMessage[] = [
    { role: "system", content: "s" },
    human("old"),
    said("old answer", { reasoning: { text: "", signature: "A" } }),
    human("new"),
    said("new answer", { reasoning: { text: "", signature: "B" } }),
  ];
  const next = applyCompaction(t, 3, "summary", "/a/history-1.jsonl");
  assertEquals(next.length, 4);
  assertEquals(next.map((m) => m.reasoning), [undefined, undefined, undefined, undefined]);
  assertEquals(next[3].content, "new answer");
  assertEquals(t[4].reasoning, { text: "", signature: "B" }, "the input is not mutated");
});

Deno.test("shape: a provider tightens a rule mid-session (no toolUse at all now) — the whole history is rewritten", async () => {
  await withConverse({
    refuse: (body) => JSON.stringify(body).includes('"toolUse"') ? BEDROCK.blank(1, 0) : undefined,
  }, async (fake, dir) => {
    const history = resumed(dir, [
      human("go"),
      said("", { tool_calls: [call("a", "repl_run")] }),
      result("a", "repl_run", "1"),
      said("Done."),
    ]);
    const run = await oneTurn(new BedrockProvider("test-model", 16), history, dir);
    assertEquals(fake.answers, [BEDROCK.blank(1, 0), "ok"], "the delta had nothing to rewrite");
    assertEquals(run.status, "idle", run.handoff);
  });
});

Deno.test("shape: blank text — prevented on the wire, and a rewrite never produces any", () => {
  const blank = human([{ type: "text", text: "  " }, image("AAAA")]);
  const m = asText(blank)!;
  const described = String(m.content);
  assert(described.startsWith("[loom] ") && !described.includes("\n"), described);
  assertStringIncludes(described, "image/png");
  assertStringIncludes(described, "0 KB");
  assertEquals(asText(human([{ type: "text", text: "" }]))!.content, "[loom] (an empty message)");
  assertEquals(
    asText(said("", { tool_calls: [], reasoning: { text: "x" } }))!.content,
    "[loom] (this turn had no text)",
  );
  // Already-text messages are not touched: a repair that changes nothing is no repair.
  assertEquals(asText(human("hello")), undefined);
  assertEquals(asText(said("hello")), undefined);
  assertEquals(asText({ role: "system", content: "s" }), undefined);
});

// ---------------------------------------------------------------------------------------------------
// TOO LONG IS COMPACTED, NEVER REWRITTEN.

// ---------------------------------------------------------------------------------------------------
// THE CAP: a refusal no rewrite can cure fails cleanly, ONCE, with the provider's words.

Deno.test("cap: a refusal that repeats after the rewrites ends the turn once — 3 requests, never a loop", async () => {
  const words = "The model returned the following errors: something about the system prompt";
  await withConverse({ refuse: () => words }, async (fake, dir) => {
    const history = resumed(dir, [
      human("go"),
      said("", { tool_calls: [call("a", "repl_run")] }),
      result("a", "repl_run", "1"),
      said("", { tool_calls: [call("b", DOTTED)] }),
      result("b", DOTTED, "[loom] unknown tool"),
    ]);
    const run = await oneTurn(new BedrockProvider("test-model", 16), history, dir);
    // The first request, the delta rewrite, the whole-history rewrite. Then the turn fails.
    assertEquals(fake.bodies.length, 3, JSON.stringify(fake.answers));
    assertEquals(run.status, "idle", run.handoff); // handed back: "continue" may retry it
    assertStringIncludes(run.handoff, words, "the provider's own words");
    assertStringIncludes(run.handoff, "repaired the request 2 times");
  });
});

Deno.test("cap: a plain-text conversation refused ends the turn at once — there is nothing a rewrite could change", async () => {
  const words = "The model returned the following errors: no";
  await withConverse({ refuse: () => words }, async (fake, dir) => {
    const run = await oneTurn(
      new BedrockProvider("test-model", 16),
      resumed(dir, [human("go"), said("ok")]),
      dir,
    );
    assertEquals(fake.bodies.length, 1);
    assertEquals(run.status, "idle", run.handoff); // handed back: "continue" may retry it
    assertStringIncludes(run.handoff, words);
  });
});

// ---------------------------------------------------------------------------------------------------
// A 400 THAT IS NOT A VALIDATION ERROR is not about the conversation, so nothing is rewritten. A gateway
// in front of Converse refusing for its own reason (a quota, a cap, a policy) answers 400 with a body of
// its own and no AWS error type; the SDK names that `Unknown` with the message `UnknownError`, and the
// gateway's words survive only as fields on the error.

Deno.test("a 400 that is not a validation error is not repaired — the turn ends with the provider's own words", async () => {
  const words = JSON.stringify({ error: "model-call cap reached" });
  let requests = 0;
  const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, async (req) => {
    await req.text();
    requests++;
    return new Response(words, { status: 400, headers: { "content-type": "application/json" } });
  });
  const dir = await scratchDir("loom-refused-");
  try {
    const url = "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port;
    const history = resumed(dir, [
      human("go"),
      said("", { tool_calls: [call("a", "repl_run")] }),
      result("a", "repl_run", "1"),
    ]);
    const run = await oneTurn(
      new BedrockProvider("test-model", 16, true, awsTarget(url)),
      history,
      dir,
    );
    assertEquals(
      requests,
      1,
      "sent once: a rewrite cannot cure a refusal that is not about the request",
    );
    assertEquals(run.status, "idle", run.handoff); // handed back: "continue" may retry it
    assertStringIncludes(run.handoff, "model-call cap reached", "the provider's own words");
    assertEquals(notices(run.transcript).length, 0, "no rewrite notice");
    assert(run.transcript.some((m) => m.tool_calls?.length), "the tool call is still a tool call");
  } finally {
    await server.shutdown();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

// ---------------------------------------------------------------------------------------------------
// COMPACTIONS ARE COUNTED APART FROM REWRITES, and the cases an independent review tried to break.

/** Eight long questions and short answers: ~48k characters, over a fake's length limit of `limit`. */
function longHistory(): ChatMessage[] {
  const msgs: ChatMessage[] = [];
  for (let k = 0; k < 8; k++) {
    msgs.push(human("q" + k + " " + "x".repeat(6000)));
    msgs.push(said("a" + k));
  }
  return msgs;
}

Deno.test("cap: a compaction does not use up a rewrite — too long, then an OLD picture refused, recovers", async () => {
  // Too long first (compaction), then a refusal about a picture that is OLDER than the last accepted
  // turn, which only the whole-history rewrite cures. A shared cap of two repairs spent one on the
  // compaction and failed here; counted apart, all three repairs run and the turn recovers.
  const limit = 46_000;
  const pictures = "The model returned the following errors: images are not supported";
  await withConverse({
    refuse: (body) =>
      JSON.stringify(body.messages).length > limit
        ? "Input is too long for requested model."
        : JSON.stringify(body).includes('"image"')
        ? pictures
        : undefined,
  }, async (fake, dir) => {
    const msgs = longHistory();
    msgs.push(human([{ type: "text", text: "look" }, image(png(10, 10))]));
    msgs.push(said("seen"));
    msgs.push(human("now check"));
    msgs.push(said("", { tool_calls: [call("c1", "repl_run")] }));
    msgs.push(result("c1", "repl_run", "done"));
    const run = await oneTurn(new BedrockProvider("test-model", 16), resumed(dir, msgs), dir);
    assertEquals(run.status, "idle", run.handoff + " " + JSON.stringify(fake.answers));
    assertEquals(fake.answers.at(-1), "ok");
    assert(fake.answers.includes(pictures), "the picture refusal happened");
    assert(run.transcript.some((m) => m.about?.kind === "compaction"), "compacted");
    assertEquals(notices(run.transcript).length, 2, "the delta rewrite, then the whole history");
    assert(
      !JSON.stringify(fake.bodies.at(-1)).includes('"image"'),
      "the picture is a description now",
    );
  });
});

Deno.test("cap: a provider that refuses EVERY request as too long stops after two compactions", async () => {
  // The cap that bounds compaction: every compaction "succeeds" (the truncation fallback always cuts
  // something here), so without the cap the agent compacts until there is nothing left to cut.
  await withConverse(
    { refuse: () => "Input is too long for requested model." },
    async (_fake, dir) => {
      const msgs = longHistory();
      for (let k = 0; k < 12; k++) {
        msgs.push(human("more " + k + " " + "z".repeat(3000)));
        msgs.push(said("b" + k));
      }
      const run = await oneTurn(new BedrockProvider("test-model", 16), resumed(dir, msgs), dir);
      assertEquals(run.status, "idle", run.handoff); // handed back: "continue" may retry it
      assertStringIncludes(run.handoff, "Input is too long for requested model.");
      assertStringIncludes(
        run.handoff,
        "repaired the request 2 times",
        "two compactions, then the provider's words",
      );
    },
  );
});

for (
  const [who, sentence] of [
    ["Bedrock", "Input is too long for requested model."],
    [
      "Claude (Messages API and Bedrock)",
      "input length and `max_tokens` exceed context limit: 198000 + 8192 > 200000, decrease input length or `max_tokens` and try again",
    ],
  ] as const
) {
  Deno.test(`too long (${who}'s words) at the default context limit: classified, compacted, sent again`, async () => {
    // At the DEFAULT context limit, so loom's own size threshold never compacts first: the root's request
    // is refused as too long and only the classification sends it to compaction. With `tooLong` forced
    // off this fails: the history is rewritten as text instead, refused again, and the turn fails.
    const limit = 46_000;
    await withConverse({
      refuse: (body) => JSON.stringify(body.messages).length > limit ? sentence : undefined,
    }, async (fake, dir) => {
      const msgs = longHistory();
      msgs.push(human([{ type: "text", text: "look" }, image(png(10, 10))]));
      msgs.push(said("seen"));
      const run = await oneTurn(new BedrockProvider("test-model", 16), resumed(dir, msgs), dir);
      assertEquals(fake.answers[0], sentence);
      assertEquals(fake.answers.at(-1), "ok", JSON.stringify(fake.answers));
      assertEquals(run.status, "idle", run.handoff);
      assert(run.transcript.some((m) => m.about?.kind === "compaction"), "compacted");
      assertEquals(notices(run.transcript).length, 0, "nothing was rewritten");
      assert(
        (fake.bodies.at(-1).messages as Json[]).some((m) => JSON.stringify(m).includes('"image"')),
        "the picture was NOT set aside for a length refusal",
      );
    });
  });
}

Deno.test("too long, and the excess is ONE document the last call returned: set aside as text, sent again", async () => {
  // MEASURED (a PDF benchmark, 2026-12): the agent's first call read a 73-page PDF, and every request after
  // it was "prompt is too long: 208228 tokens > 200000 maximum". Compaction cannot cure that: the document
  // is the newest result, which every cut keeps. Rewriting what the
  // refused request ADDED as text does.
  const sentence = "prompt is too long: 208228 tokens > 200000 maximum";
  const pdf = "%PDF-1.4\n" + "1 0 obj <</Type /Page>> endobj\n".repeat(73);
  const doc = {
    type: "document",
    media_type: "application/pdf",
    format: "pdf",
    name: "document-pdf",
    data: b64(new TextEncoder().encode(pdf)),
  };
  await withConverse({
    refuse: (body) => JSON.stringify(body.messages).includes('"document"') ? sentence : undefined,
  }, async (fake, dir) => {
    const history = resumed(dir, [
      human("document.pdf is a 73-page PDF. Which tables give bulk density?"),
      said("", {
        tool_calls: [call("a", "repl_run", '{"code":"return await read(\'document.pdf\')"}')],
      }),
      result("a", "repl_run", [{ type: "text", text: "[attachment 1]" }, doc]),
    ]);
    const run = await oneTurn(new BedrockProvider("test-model", 16), history, dir);
    assertEquals(run.status, "idle", run.handoff);
    assertEquals(fake.answers.at(-1), "ok", JSON.stringify(fake.answers));
    const [notice] = notices(run.transcript);
    assert(notice, "the model is told what was set aside");
    assertStringIncludes(textOf(notice), quoteProvider(sentence));
    assert(
      !JSON.stringify(fake.bodies.at(-1).messages).includes('"document"'),
      "the accepted request carries the description, not the PDF",
    );
  });
});

Deno.test("isTooLong: every provider's length sentence, and not a content refusal", () => {
  for (
    const s of [
      "Input is too long for requested model.",
      "prompt is too long: 205000 tokens > 200000 maximum",
      "input length and `max_tokens` exceed context limit: 198000 + 8192 > 200000, decrease input length or `max_tokens` and try again",
      "This model's maximum context length is 128000 tokens. However, your messages resulted in 130000 tokens.",
      "The request exceeds the model's context window.",
      "The input token count (1100000) exceeds the maximum number of tokens allowed (1048576).",
      "Prompt exceeds maximum input length",
      "too many input tokens",
    ]
  ) assert(isTooLong(s), s);
  for (
    const s of [
      "The model returned the following errors: images are not supported",
      "messages.2.content.1.image.source.base64.data: image exceeds 5 MB maximum",
      "A conversation must alternate between user and assistant roles.",
    ]
  ) assert(!isTooLong(s), s);
});

Deno.test("notice: the provider's words are QUOTED and capped; the archive keeps them whole", async () => {
  const long = "The model returned the following errors: " + "echoed request text ".repeat(150);
  assert(long.length > QUOTE_MAX * 2);
  let refused = false;
  await withConverse({
    refuse: () => {
      if (refused) return undefined;
      refused = true;
      return long;
    },
  }, async (_fake, dir) => {
    const history = resumed(dir, [
      human("go"),
      said("", { tool_calls: [call("a", "repl_run")] }),
      result("a", "repl_run", [{ type: "text", text: "shot" }, image(png(10, 10))]),
    ]);
    const run = await oneTurn(new BedrockProvider("test-model", 16), history, dir);
    assertEquals(run.status, "idle", run.handoff);
    const [notice] = notices(run.transcript);
    const text = textOf(notice);
    assertStringIncludes(text, quoteProvider(long));
    assertStringIncludes(text, '"' + long.slice(0, QUOTE_MAX) + '…"');
    assert(!text.includes(long), "never the whole sentence");
    assert(text.length < QUOTE_MAX + 800, String(text.length));
    assertEquals(archive(run.logDir, 1).rejection, long, "the full text is in the archive");
    // What the model is told it lost — not "nothing".
    assertMatch(text, /\b1 attachment\b/);
    assertMatch(text, /\b1 tool call\b/);
    assert(!text.includes("nothing was lost"));
  });
  assertEquals(quoteProvider("short"), '"short"');
});

Deno.test("adversarial: interactive, a provider refusing EVERY request — bounded, and each new message costs one", async () => {
  const words = "The model returned the following errors: nope";
  await withConverse({ refuse: () => words }, async (fake, dir) => {
    const history = resumed(dir, [
      human("go"),
      said("", { tool_calls: [call("a", "repl_run")] }),
      result("a", "repl_run", "1"),
      said("", { tool_calls: [call("b", DOTTED)] }),
      result("b", DOTTED, "[loom] unknown tool"),
    ]);
    const handoffs = handoffWaiter();
    const rollout = new Rollout({
      workdir: dir,
      logDir: join(dir, "logs"),
      provider: new BedrockProvider("test-model", 16),
      maxContext: 200_000,
      resume: history,
      onHandoff: handoffs.hook,
    });
    try {
      const root = rollout.start();
      // EACH MESSAGE IS COUNTED AT ITS ANSWER: the handoff that finds the root idle again, a turn later.
      let from = root.steps;
      root.send("carry on");
      await handoffs.answered(root, from);
      const counts: number[] = [fake.bodies.length];
      for (let k = 0; k < 3; k++) {
        from = root.steps;
        root.send("try again " + k);
        await handoffs.answered(root, from);
        counts.push(fake.bodies.length);
      }
      // The task: its request, the delta rewrite, the whole-history rewrite. Each later message: exactly
      // one request, because the history is plain text now and a rewrite would change nothing.
      assertEquals(counts, [3, 4, 5, 6]);
    } finally {
      await rollout.close();
    }
  });
});

Deno.test("adversarial: a refusal right after a compaction (resumed with a summary on top) — the delta rewrite cures it", async () => {
  const big = png(9000, 10, 96);
  await withConverse({
    refuse: (body) => JSON.stringify(body).includes(big) ? BEDROCK.imageDims(2, 0) : undefined,
  }, async (fake, dir) => {
    const history = resumed(dir, [
      summaryMessage("earlier work", "/x/archive.jsonl"),
      said("", { tool_calls: [call("r1", "repl_run")], reasoning: { text: "", signature: "S" } }),
      result("r1", "repl_run", [{ type: "text", text: "here" }, image(big)]),
    ]);
    const run = await oneTurn(new BedrockProvider("test-model", 16), history, dir);
    assertEquals(fake.answers.length, 2, JSON.stringify(fake.answers));
    assertEquals(run.status, "idle", run.handoff);
    assert(run.transcript.some((m) => m.about?.kind === "compaction"), "the summary is kept");
  });
});

Deno.test("adversarial: the bad picture is in the person's NEWEST message — only it is rewritten, the tool pair stays", async () => {
  const big = png(9000, 10, 96);
  await withConverse({
    refuse: (body) => JSON.stringify(body).includes(big) ? BEDROCK.imageDims(2, 0) : undefined,
  }, async (fake, dir) => {
    const history = resumed(dir, [
      human("hi"),
      said("hello", { tool_calls: [call("k", "repl_run")] }),
      result("k", "repl_run", "fine"),
      said("ready"),
      human([{ type: "text", text: "what is in this?" }, image(big)]),
    ]);
    const run = await oneTurn(new BedrockProvider("test-model", 16), history, dir);
    assertEquals(fake.answers.length, 2, JSON.stringify(fake.answers));
    assertEquals(run.status, "idle", run.handoff);
    const uses = (fake.bodies[1].messages as Json[]).flatMap((m) => m.content).filter((b: Json) =>
      b.toolUse
    );
    assertEquals(uses.length, 1, "the earlier, accepted tool pair keeps its structure");
    assert(run.transcript.some((m) => textOf(m).includes("what is in this?\n[loom] an image")));
    assertMatch(textOf(notices(run.transcript)[0]), /\b1 attachment\b/);
  });
});

Deno.test("pii: the refused-turn REWRITE is masked like a push", async () => {
  // `#rewrite` replaces messages IN PLACE (`worker/agent.ts`), so it takes the same mask as a push: the
  // originals are archived as they were, and the plain text that replaces them cannot carry a value out.
  const VALUE = "secret-notes.txt";
  const home = await scratchDir("loom-pii-rewrite-home-");
  await Deno.mkdir(join(home, ".loom"), { recursive: true });
  await Deno.writeTextFile(
    join(home, ".loom", "pii.json"),
    JSON.stringify([{ name: "file", literal: VALUE }]) + "\n",
  );
  const big = png(9000, 10, 96);
  await withConverse({
    refuse: (body) => JSON.stringify(body).includes(big) ? BEDROCK.imageDims(2, 0) : undefined,
  }, async (fake, dir) => {
    const history = resumed(dir, [
      human([{ type: "text", text: "compare these" }, image(png(10, 10))]),
      // THE FILENAME IS IN THE TOOL CALL'S ARGUMENTS: `redactMessage` masks `content` and `meta`, not
      // `tool_calls`, so it survives the resume and only the REWRITE can come across it.
      said("", {
        tool_calls: [call("r1", "repl_run", JSON.stringify({ code: `read("/tmp/${VALUE}")` }))],
      }),
      result("r1", "repl_run", [{ type: "text", text: "here it is" }, image(big)]),
    ]);
    const run = await oneTurn(new BedrockProvider("test-model", 16), history, dir, 200_000, home);
    assertEquals(fake.answers.length, 2, JSON.stringify(fake.answers));
    // THE REWRITTEN MESSAGES CARRY THE MARKER, and the retry does not carry the value either.
    assertStringIncludes(JSON.stringify(run.transcript), "[[masked file]]");
    assert(
      !JSON.stringify(run.transcript).includes(VALUE),
      "the text the rewrite wrote carried the value",
    );
    assert(!JSON.stringify(fake.bodies[1]).includes(VALUE), "the retry carried the value");
  });
});
Deno.test("wireToolName: a rewritten name can never be a declared tool's", () => {
  assertEquals(wireToolName("repl.run"), "invalid_repl_run");
  assert(wireToolName("repl.run") !== "repl_run");
  assertEquals(wireToolName(""), "invalid_");
  const t: ChatMessage[] = [
    human("go"),
    said("", { tool_calls: [call("c", "repl.run")] }),
    result("c", "repl.run", "[loom] unknown tool repl.run"),
  ];
  const conv = toConverse(t).messages as Json[];
  assertEquals(conv[1].content.find((b: Json) => b.toolUse).toolUse.name, "invalid_repl_run");
  const anth = toAnthropic(t).messages as Json[];
  assertEquals(anth[1].content.find((b: Json) => b.type === "tool_use").name, "invalid_repl_run");
  assertEquals((toMessages(t) as Json[])[1].tool_calls[0].function.name, "invalid_repl_run");
});

// ---------------------------------------------------------------------------------------------------
// THE PIECES.

Deno.test("sinceAccepted: the last assistant turn — the answer to an accepted request, never itself sent", () => {
  const t: ChatMessage[] = [
    { role: "system", content: "s" },
    human("a"),
    said("b", { tool_calls: [call("x", "repl_run")] }),
    result("x", "repl_run", "r"),
    human("queued"),
  ];
  assertEquals(sinceAccepted(t), 2);
  assertEquals(
    sinceAccepted(t.slice(0, 2)),
    1,
    "no assistant yet: everything after the system prompt",
  );
  assertEquals(rewrites(t, 2).map(([i]) => i), [2, 3], "the call and its result; text stays");
});

Deno.test("asText: a call becomes a line, a result a user message (meta kept), an attachment a name", () => {
  const a = asText(said("look", { tool_calls: [call("x", "repl_run", '{"code":"1+1"}')] }))!;
  const line = String(a.content);
  assert(line.startsWith("look\n[loom] "), line);
  for (const fact of ["repl_run", "(x)", '{"code":"1+1"}']) assertStringIncludes(line, fact);
  assertEquals(a.tool_calls, undefined);
  const r = asText({
    ...result("x", "repl_run", [{ type: "text", text: "2" }, image("AAAA")]),
    meta: { ok: true },
  })!;
  assertEquals(r.role, "user");
  assertEquals(r.tool_call_id, undefined);
  const content = String(r.content);
  assert(content.startsWith("[loom] "), content);
  for (const fact of ["repl_run", "(x)", "\n2\n[loom] ", "image/png"]) {
    assertStringIncludes(content, fact);
  }
  assertStringIncludes(r.content, "ok");
});

Deno.test("wireToolName: illegal names become legal on all three wires; legal ones are untouched", () => {
  assertEquals(wireToolName(DOTTED), "invalid_workers_playwright_submit_final_answer");
  assertEquals(wireToolName("repl_run"), "repl_run");
  assertEquals(wireToolName("x".repeat(80)).length, 64);
  const t: ChatMessage[] = [
    human("go"),
    said("", { tool_calls: [call("c", DOTTED)] }),
    result("c", DOTTED, "r"),
  ];
  const conv = toConverse(t).messages as Json[];
  assertEquals(conv[1].content.find((b: Json) => b.toolUse).toolUse.name, wireToolName(DOTTED));
  const anth = toAnthropic(t).messages as Json[];
  assertEquals(anth[1].content.find((b: Json) => b.type === "tool_use").name, wireToolName(DOTTED));
  const oai = toMessages(t) as Json[];
  assertEquals(oai[1].tool_calls[0].function.name, wireToolName(DOTTED));
  assertEquals(t[1].tool_calls[0].function.name, DOTTED, "the transcript keeps the real name");
  const legal: ChatMessage[] = [
    said("", { tool_calls: [call("c", "repl_run")] }),
    result("c", "repl_run", "r"),
  ];
  assert(
    toMessages(legal)[0].tool_calls[0] === legal[0].tool_calls[0],
    "a legal call goes as it is",
  );
});
