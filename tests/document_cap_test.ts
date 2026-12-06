// THE REQUEST-WIDE ATTACHMENT CAP, end to end: a transcript that has ACCUMULATED more documents than the
// provider takes per request still produces a request the provider accepts, and a payload that pushes the
// transcript past the cap is delivered with a note naming what every later request now leaves out.
//
// Both halves exist because of one measured failure (2026-09-25): a real workspace conversation held 6
// document blocks across 4 messages and every request after that was refused with "You can’t include more
// than 5 documents in a request", including the first after a restart. The cap is per REQUEST and a request
// re-sends the whole transcript, so a per-message check cannot bound one. The numbers and the verbatim
// refusals are in loom/providers/attachment_limits.ts; the local Converse stand-in here enforces them.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { imageBlock } from "../loom/blocks.ts";
import { BEDROCK_LIMITS } from "../loom/providers/attachment_limits.ts";
import {
  type Attached,
  attachmentsInTranscript,
  capAttachments,
  dropNote,
} from "../loom/providers/attachment_cap.ts";
import { BedrockProvider, toConverse } from "../loom/providers/bedrock.ts";
import type { ChatMessage } from "../loom/providers/types.ts";
import { fakeConverse, withFakeAws } from "./fixtures/fake_rejecting_providers.ts";
import { agentSaw, js, run } from "./rollout_fixtures.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const sink = () => ({ writeLine: (_: string) => {} });
const human = (content: unknown): ChatMessage => ({ role: "user", from: "human", content });
const said = (content: string): ChatMessage => ({ role: "assistant", from: "agent", content });

/** A PDF of `size` bytes — `%PDF` is all the sniff reads, and the size is what the note reports. `pages`
 * page objects, because the cap charges a PDF its pages and one with none it can see the whole budget. */
function pdf(size: number, pages = 1): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(size);
  b.set(new TextEncoder().encode("%PDF-1.4\n" + "<< /Type /Page >>\n".repeat(pages)));
  return b;
}

/** `n` documents written to `dir` and turned into blocks by the REAL writer every door goes through. */
function documents(dir: string, n: number): ChatMessage[] {
  const blocks = [];
  for (let i = 0; i < n; i++) {
    const p = join(dir, "doc-" + i + ".pdf");
    Deno.writeFileSync(p, pdf(250_000 + i * 10_000));
    const b = imageBlock(p, [dir], sink(), BEDROCK_LIMITS);
    assert(b && b.type === "document", "imageBlock made no document block for " + p);
    blocks.push(b);
  }
  return blocks as unknown as ChatMessage[];
}

const wireBlocks = (body: { messages: { content: unknown[] }[] }) =>
  // deno-lint-ignore no-explicit-any
  body.messages.flatMap((m) => m.content as any[]);

/**
 * SIX documents across four messages — the shape that killed a real conversation — reaches the provider as
 * FIVE, oldest replaced by a note naming it, its size and where its bytes are. The transcript is untouched:
 * nothing is destroyed, and the next request caps itself again.
 *
 * Real writers (`imageBlock`), the real adapter and the real SDK, against a local Converse that refuses by
 * the measured rules.
 * MUTANT, measured failing here: `toConverse` not calling `capAttachments` — the local server then answers
 * the verbatim "You can’t include more than 5 documents in a request" and `generate` throws.
 */
Deno.test("capAttachments: six documents across four messages are sent as five, the oldest as a note", async () => {
  const dir = await Deno.realPath(await scratchDir("loom-doc-cap-"));
  const fake = fakeConverse();
  try {
    const d = documents(dir, 6);
    // 3 in one message, then one each — 6 documents, 4 messages, exactly the poisoned conversation.
    const transcript: ChatMessage[] = [
      human([{ type: "text", text: "three at once" }, d[0], d[1], d[2]]),
      said("ok"),
      human([{ type: "text", text: "a fourth" }, d[3]]),
      said("ok"),
      human([{ type: "text", text: "a fifth" }, d[4]]),
      said("ok"),
      human([{ type: "text", text: "a sixth" }, d[5]]),
    ];
    await withFakeAws(fake.url, async () => {
      const turn = await new BedrockProvider("m", 64).generate(transcript, []);
      assertEquals(turn.text, "ok", "the request was accepted: " + fake.answers.join(" | "));
    });
    assertEquals(fake.answers, ["ok"], "one request, accepted");
    // deno-lint-ignore no-explicit-any
    const docs = wireBlocks(fake.bodies[0]).filter((b: any) => b.document);
    assertEquals(docs.length, 5, "five documents on the wire, not six");
    assertEquals(
      // deno-lint-ignore no-explicit-any
      docs.map((b: any) => b.document.name),
      ["doc-1-pdf", "doc-2-pdf", "doc-3-pdf", "doc-4-pdf", "doc-5-pdf"],
      "the NEWEST five survive; the oldest is the one dropped",
    );
    const note = fake.bodies[0].messages[0].content[1] as { text: string };
    assertStringIncludes(note.text, "a document (doc-0-pdf, 0.25 MB) was left out of THIS request");
    assertStringIncludes(note.text, "Bedrock takes at most 5 documents per request");
    // AND NO COUNT OF THE CONVERSATION: it used to say "this conversation holds 6", which changed every
    // time another attachment arrived and moved the prompt prefix with it (issue #1).
    assert(!/\bholds \d+/.test(note.text), "the note names no count: " + note.text);
    assertStringIncludes(note.text, join(dir, "doc-0.pdf"));
    assertEquals(
      attachmentsInTranscript(transcript).length,
      6,
      "the TRANSCRIPT still holds all six: the cap shapes the request, it destroys nothing",
    );
    // The same transcript sent again caps itself again — the conversation is not poisoned.
    await withFakeAws(fake.url, async () => {
      await new BedrockProvider("m", 64).generate(transcript, []);
    });
    assertEquals(fake.answers, ["ok", "ok"]);
  } finally {
    await fake.close();
    await Deno.remove(dir, { recursive: true });
  }
});

/**
 * Under the cap nothing is touched at all — the same array comes back, so the request is byte-identical to
 * what it was and a cached prefix is not perturbed.
 * MUTANT, measured failing here: `capAttachments` always copying (assertStrictEquals fails).
 */
Deno.test("capAttachments: a transcript within the cap is returned unchanged, same array", async () => {
  const dir = await Deno.realPath(await scratchDir("loom-doc-cap-under-"));
  try {
    const d = documents(dir, 5);
    const transcript: ChatMessage[] = [human([{ type: "text", text: "five" }, ...d])];
    const capped = capAttachments(transcript, BEDROCK_LIMITS);
    assertEquals(capped.dropped.length, 0);
    assert(capped.messages === transcript, "the input array itself, not a copy");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

/**
 * A small document is named in BYTES. `mb()` is the unit provider limits are stated in and renders anything
 * under 5 KB as "0 MB" — measured live on 2026-09-25, where the model quoted "(paper-0-txt, 0 MB)" back out
 * of the note. A size the model reads has to be a size.
 * MUTANT, measured failing here: dropNote using mb() for every size.
 */
Deno.test("dropNote: a small document is named in bytes, not 0 MB", () => {
  const small: Attached = { kind: "document", name: "notes-txt", bytes: 45, index: 0, block: 1 };
  assertStringIncludes(dropNote(small, BEDROCK_LIMITS), "a document (notes-txt, 45 bytes)");
  assertStringIncludes(
    dropNote({ ...small, bytes: 4_500_000 }, BEDROCK_LIMITS),
    "a document (notes-txt, 4.5 MB)",
  );
});

/**
 * THE NOTE IS A FUNCTION OF THE ATTACHMENT AND THE LIMITS, AND OF NOTHING ELSE.
 *
 * It used to say how many attachments the conversation HELD ("... and this conversation holds 6"), which is
 * a fact about the conversation at the moment of the request — so every new attachment rewrote every
 * earlier note, the prompt prefix moved from the first dropped attachment onward on every turn, and a
 * prompt cache (a byte prefix) could never reuse anything after it. Measured on Bedrock with six PDFs
 * (issue #1): a cache-read share of 0.17 where a stable prefix reads 0.87.
 *
 * MUTANT, measured failing here: `dropNote` taking the conversation's counts again (the two notes differ,
 * and the second assertion names the count).
 */
Deno.test("dropNote: the same attachment gets the same note however many the conversation holds", () => {
  // REAL one-page PDFs, so each spends one page of the media budget and the DOCUMENT COUNT is what leaves
  // the oldest out — the limit whose note used to name how many the conversation held.
  const a: Attached = {
    kind: "document",
    name: "paper-pdf",
    bytes: pagedPdf(1).length,
    index: 0,
    block: 1,
    over: "count",
  };
  const papers = (n: number) =>
    capAttachments(
      [
        human([
          { type: "text", text: "x" },
          ...Array.from({ length: n }, () => pdfBlock("paper-pdf", pagedPdf(1))),
        ]),
      ] as ChatMessage[],
      BEDROCK_LIMITS,
    ).messages[0].content as { text?: string }[];
  const six = papers(6);
  const seven = papers(7);
  assertEquals(
    six[1].text,
    seven[1].text,
    "the note for the same dropped attachment never changes",
  );
  assertEquals(six[1].text, dropNote(a, BEDROCK_LIMITS));
  assert(
    !/\bholds \d+/.test(six[1].text ?? ""),
    "the note names no count of the conversation: " + six[1].text,
  );
  // AND IT DOES NOT INVITE THE LOOP IT MEASURES (issue #2): re-attaching pushes another, older attachment
  // out, and the way back to the content is READING IT AS TEXT, not another attachment.
  assertStringIncludes(six[1].text ?? "", "pushes another, older attachment out");
  assertStringIncludes(six[1].text ?? "", "Read the files as TEXT instead of attaching them");
  // THE WAY OUT IS A THING THAT SHIPS (issue #6, follow-up to #2). It used to say `pdftotext`, which a
  // container does not have — the model's own first call in the issue's run was `which tesseract pdftotext
  // python3`, and it found none. The system library's `reading-a-pdf` is pure Deno and travels with loom.
  assertStringIncludes(six[1].text ?? "", "reading-a-pdf");
  assertStringIncludes(six[1].text ?? "", "pdfText");
  assert(!(six[1].text ?? "").includes("Re-attach"), "no invitation to re-attach");
});

/**
 * THE DOOR IS NOT A WALL: a repl return that pushes the CONVERSATION past the per-request cap is delivered,
 * and its result names the older attachment every later request now leaves out. Five documents already in
 * the conversation plus one attached is six; the next request carries the newest five and a note for the
 * oldest. It used to be REFUSED, so a conversation holding five documents could never attach a sixth.
 *
 * A real rollout, a real repl child, a real `read()`; the five held documents arrive by RESUME, which is
 * how a conversation that has been going for a while looks.
 * MUTANT, measured failing here: `#overLimit` refusing when `leftOutBy` names anything (the old wall).
 */
Deno.test("the door: a sixth document attaches, the result names the one dropping out, the next request carries 5", async () => {
  const dir = await Deno.realPath(await scratchDir("loom-doc-door-"));
  try {
    const d = documents(dir, 5);
    const resume: ChatMessage[] = [
      human([{ type: "text", text: "here are three papers" }, d[0], d[1], d[2]]),
      said("ok"),
      human([{ type: "text", text: "two more" }, d[3], d[4]]),
      said("ok"),
    ];
    const { result } = await run([
      js(
        "Deno.writeFileSync('new-a.pdf', new TextEncoder().encode('%PDF-1.4 << /Type /Page >>'));" +
          " return ['ATTACHED', await read('new-a.pdf')]",
      ),
      { final: "ok" },
    ], { resume });
    const saw = agentSaw(result.transcript);
    assertStringIncludes(saw, "ATTACHED", "the payload was delivered: " + saw);
    assertStringIncludes(saw, "this older attachment is left out");
    assertStringIncludes(saw, ": doc-0-pdf.", "the result names the one dropping out: " + saw);
    assert(!saw.includes("doc-1-pdf"), "only the oldest drops out: " + saw);
    const transcript = result.transcript as ChatMessage[];
    assertEquals(attachmentsInTranscript(transcript).length, 6, "the sixth entered the transcript");
    // Top-level blocks AND those inside a tool result, which is where a repl return's attachment rides.
    // deno-lint-ignore no-explicit-any
    const blocks: any[] = wireBlocks({ messages: toConverse(transcript).messages as any });
    const docs: string[] = blocks.flatMap((b) => b.toolResult ? b.toolResult.content : [b])
      .filter((b) => b.document).map((b) => b.document.name);
    assertEquals(docs.length, 5, "the next request carries five: " + docs.join(", "));
    assert(!docs.includes("doc-0-pdf"), "and not the one the result named");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

/** A real PDF of `pages` pages — its page objects are what Bedrock counts, and what `pdfPages` reads. */
function pagedPdf(pages: number): Uint8Array {
  const objs: string[] = [];
  const kids: string[] = [];
  objs[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  for (let p = 0; p < pages; p++) {
    const pg = 4 + 2 * p;
    kids.push(pg + " 0 R");
    objs[pg] = "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents " + (pg + 1) +
      " 0 R >>";
    const s = "BT /F1 24 Tf 20 100 Td (page " + (p + 1) + ") Tj ET";
    objs[pg + 1] = "<< /Length " + s.length + " >>\nstream\n" + s + "\nendstream";
  }
  objs[2] = "<< /Type /Pages /Kids [" + kids.join(" ") + "] /Count " + pages + " >>";
  objs[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
  let out = "%PDF-1.4\n";
  for (let i = 1; i < objs.length; i++) out += i + " 0 obj\n" + objs[i] + "\nendobj\n";
  return new TextEncoder().encode(out + "%%EOF\n");
}

const b64 = (u: Uint8Array) => btoa(Array.from(u, (c) => String.fromCharCode(c)).join(""));
const pdfBlock = (name: string, bytes: Uint8Array) =>
  ({
    type: "document",
    format: "pdf",
    media_type: "application/pdf",
    name,
    data: b64(bytes),
  }) as unknown as ChatMessage;
const pngBlock = () =>
  ({
    type: "image",
    media_type: "image/png",
    data: b64(new Uint8Array(64)),
  }) as unknown as ChatMessage;

/**
 * THE MEDIA BUDGET, counted the way Bedrock counts it: images PLUS document pages against 100. The live
 * shape (2026-09-25, haiku-4-5): a 3-page PDF and 99 images was refused "Too much media: 3 document pages +
 * 99 images > 100", although 1 document and 99 images are each under their own count. The request that
 * goes out must be under 100 by that count — here the oldest, the PDF, is left out with a note.
 * And a PDF whose pages cannot be counted is charged the whole budget, so it never travels beside media
 * that could push the request over.
 * MUTANT, measured failing here: `overCap` ignoring `mediaPerRequest` (the per-kind counts alone).
 */
Deno.test("capAttachments: images plus document PAGES stay under 100 — a 3-page PDF and 99 images", () => {
  const images = Array.from({ length: 99 }, pngBlock);
  const transcript: ChatMessage[] = [
    { role: "system", content: "you are loom" },
    human([{ type: "text", text: "a paper" }, pdfBlock("paper-pdf", pagedPdf(3))]),
    said("ok"),
    human([{ type: "text", text: "and pictures" }, ...images]),
  ];
  // deno-lint-ignore no-explicit-any
  const blocks: any[] = wireBlocks({ messages: toConverse(transcript).messages as any });
  const onWire = {
    images: blocks.filter((b) => b.image).length,
    pdfs: blocks.filter((b) => b.document).length,
  };
  const bedrockCount = onWire.images + 3 * onWire.pdfs;
  assert(bedrockCount <= 100, "Bedrock's count of the request: " + JSON.stringify(onWire));
  assertEquals(onWire, { images: 99, pdfs: 0 }, "the OLDEST, the PDF, is the one left out");
  const note = blocks.find((b) => typeof b.text === "string" && b.text.includes("paper-pdf"));
  assertStringIncludes(
    note?.text ?? "",
    "takes at most 100 images plus document pages per request",
  );
  assert(!/\bholds \d+/.test(note?.text ?? ""), "and names no count of the conversation");

  // Uncounted: a PDF with no page objects to see is charged the budget, so it goes alone.
  const uncounted: ChatMessage[] = [
    { role: "system", content: "you are loom" },
    human([{ type: "text", text: "a picture" }, pngBlock()]),
    said("ok"),
    human([{ type: "text", text: "a compressed paper" }, pdfBlock("packed-pdf", pdf(64, 0))]),
  ];
  // deno-lint-ignore no-explicit-any
  const wire2: any[] = wireBlocks({ messages: toConverse(uncounted).messages as any });
  assertEquals(
    { images: wire2.filter((b) => b.image).length, pdfs: wire2.filter((b) => b.document).length },
    { images: 0, pdfs: 1 },
    "an uncounted PDF spends the whole budget: the older image is left out",
  );
});

/**
 * SIGNED REASONING AFTER A MOVED PREFIX IS NOT SENT (issue #1, part (b)).
 *
 * A thinking signature is bound to the content BEFORE it. When the cap drops an attachment, every assistant
 * turn generated while that attachment was still sent has a prefix that no longer exists, and Bedrock
 * refuses the whole request: "Invalid `signature` in `thinking` block ... first at
 * `messages.6.content.1`". Measured in the issue's runs: 36-37 of 42 model calls were that error.
 *
 * So the reasoning of such a turn is left out of THIS request only (the transcript keeps it), and a turn
 * whose prefix did not move keeps its reasoning — dropping it there would throw away the cache and the
 * model's own thinking for nothing.
 *
 * MUTANT, measured failing here: `toConverse` sending `m.reasoning` unconditionally (the first assertion
 * finds a reasoningContent block in the stale turn).
 */
Deno.test("toConverse: reasoning is left out after the cap moved the prefix, and kept where it did not", () => {
  // A REAL one-page PDF: a document is charged its PAGES, and one whose pages cannot be counted is charged
  // the whole media budget — which would leave every document but one out for a reason this is not about.
  const doc = (name: string) => pdfBlock(name, pagedPdf(1));
  const thinking = (sig: string) => ({ text: "", signature: sig });
  // Four documents, a turn that reasoned while all four were sent, then two more: the cap now leaves the
  // OLDEST out, so the reasoning of the middle turn sits after a prefix that changed — and the last turn's
  // own reply was generated against a set that has moved since, so its signature is bound to a turn that no
  // longer exists either.
  const transcript: ChatMessage[] = [
    human([
      { type: "text", text: "four" },
      doc("d0-pdf"),
      doc("d1-pdf"),
      doc("d2-pdf"),
      doc("d3-pdf"),
    ]),
    { role: "assistant", from: "agent", content: "noted", reasoning: thinking("SIG-EARLY") },
    human([{ type: "text", text: "two more" }, doc("d4-pdf"), doc("d5-pdf")]),
    { role: "assistant", from: "agent", content: "noted", reasoning: thinking("SIG-LATE") },
  ];
  // deno-lint-ignore no-explicit-any
  const wire = toConverse(transcript).messages as any[];
  // deno-lint-ignore no-explicit-any
  const sigs = wire.flatMap((m) => m.content as any[])
    .filter((b) => b.reasoningContent)
    // deno-lint-ignore no-explicit-any
    .map((b: any) => b.reasoningContent.reasoningText.signature);
  assertEquals(sigs, [], "no signature survives a prefix that moved under it");
  assertEquals(
    (transcript[1] as { reasoning?: unknown }).reasoning,
    thinking("SIG-EARLY"),
    "the TRANSCRIPT keeps it: the cap shapes the request, it destroys nothing",
  );

  // A conversation the cap never touched sends every signature it has — the request is byte-identical.
  const under: ChatMessage[] = [
    human([{ type: "text", text: "one" }, doc("only-pdf")]),
    { role: "assistant", from: "agent", content: "noted", reasoning: thinking("SIG-1") },
    human("and a word"),
    { role: "assistant", from: "agent", content: "noted", reasoning: thinking("SIG-2") },
  ];
  // deno-lint-ignore no-explicit-any
  const kept = (toConverse(under).messages as any[]).flatMap((m) => m.content as any[])
    .filter((b) => b.reasoningContent)
    .map((b) => b.reasoningContent.reasoningText.signature);
  assertEquals(kept, ["SIG-1", "SIG-2"], "nothing moved, so nothing is dropped");
});

/**
 * A CALL THAT PUSHES THE CONVERSATION PAST THE PER-REQUEST LIMIT SAYS SO IN ITS OWN RESULT (issue #2).
 *
 * The loop the issue measured: a task needs six documents, the model reads them one per turn, and each
 * read pushes out the one it needs NEXT — so it never has all of them at once, and it re-reads the same
 * six in a fixed cycle (one run wrote "Still need T0r6Ou8zvqTA." and kept cycling; 148 turns ran into the
 * timeout). A generic repeated-call notice fired in every looping run and in 5 guarded loops the model
 * never acted on it, so the notice has to say what THIS call did and what to do instead.
 *
 * Five documents already in the conversation, then one read: the result is DELIVERED (the door is not a
 * wall) and it names the document it pushed out AND says to read it as text (the `reading-a-pdf` entry,
 * which ships and needs nothing installed) or to work in code.
 *
 * MUTANT, measured failing here: `leftOutNote` not saying what to do instead (the second assertion).
 */
Deno.test("the door: a read that pushes out a document says so, and says to convert it to text", async () => {
  const dir = await Deno.realPath(await scratchDir("loom-doc-limit-"));
  try {
    const d = documents(dir, 5);
    const resume: ChatMessage[] = [
      human([{ type: "text", text: "three papers" }, d[0], d[1], d[2]]),
      said("ok"),
      human([{ type: "text", text: "two more" }, d[3], d[4]]),
      said("ok"),
    ];
    const { result } = await run([
      js(
        "Deno.writeFileSync('sixth.pdf', new TextEncoder().encode('%PDF-1.4 << /Type /Page >>'));" +
          " return ['ATTACHED', await read('sixth.pdf')]",
      ),
      { final: "ok" },
    ], { resume });
    const saw = agentSaw(result.transcript);
    assertStringIncludes(saw, "this older attachment is left out", saw);
    // THE WAY OUT IS AN ENTRY THAT SHIPS, NOT A TOOL THE CONTAINER MAY NOT HAVE (issue #6, follow-up to #2).
    // It used to say `pdftotext`, and in the run that filed the issue the model's first call was
    // `which tesseract pdftotext python3` — none of them existed, so the sentence named a way out that was
    // not there. `reading-a-pdf` is pure Deno and travels with loom, which is what makes it an instruction.
    assertStringIncludes(
      saw,
      "reading-a-pdf",
      "the result names the system-library entry that reads a PDF as text",
    );
    assertStringIncludes(saw, "loadTools", "and how to load it");
    assertStringIncludes(saw, "pdfText", "and the call that returns the text");
    assertStringIncludes(saw, "in code", "and that working in code is the other way");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
