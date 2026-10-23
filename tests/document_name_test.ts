// The `document` block name Bedrock will accept — and the bug that made EVERY document block fail.
//
// The rule, quoted from the ValidationException the old code produced: "The document file name can only
// contain alphanumeric characters, whitespace characters, hyphens, parentheses, and square brackets. The
// name can't contain more than one consecutive whitespace character."
//
// The expression this replaced was `.replace(/[^\w.-]/g, "_")`. `\w` is `[A-Za-z0-9_]`, so it KEPT periods
// and underscores — the two characters Bedrock rejects — and substituted an underscore for everything else.
// Since every document has an extension, this was not an unlucky-filename bug: it was every document.
//
// Measured 2026-09-21: a sub-agent asked to read `compaction-by-subagent.md` lost its turn on the period,
// three turns in, with its whole task ahead of it. That is the cost this file exists to prevent.
import { assert, assertEquals, assertStringIncludes, assertThrows } from "@std/assert";
import { join } from "@std/path";
import { documentName, imageBlock, inputOf } from "../loom/blocks.ts";
import { imageSize, pastLimits, tooMany } from "../loom/repl/sendable.ts";
import { BEDROCK_LIMITS, OPENAI_LIMITS } from "../loom/providers/attachment_limits.ts";
import * as REAL from "./fixtures/image_headers.ts";
import {
  bedrockDocumentName,
  toConverse,
  withTextForDocuments,
} from "../loom/providers/bedrock.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/** The request with its prompt-cache points taken off. The cache is always on (round-2 D3), and a test of a
 * block's SHAPE is not a test of where the points go — the `cache:` and `ttl:` tests pin those. */
function unmarked<T>(w: T): T {
  return JSON.parse(
    JSON.stringify(w),
    (_k, v) =>
      Array.isArray(v) ? v.filter((b) => !(b && typeof b === "object" && "cachePoint" in b)) : v,
  );
}

// Bedrock's allowed set, as a positive assertion rather than a list of things to avoid.
const ALLOWED = /^[A-Za-z0-9\s()\[\]-]+$/;

Deno.test("documentName: the characters Bedrock rejects never survive", async (t) => {
  const cases = [
    ["compaction-by-subagent.md", "the real filename that broke a real turn"],
    ["rollout_fixtures.ts", "underscores, which the old regex actively introduced"],
    ["report.final.v2.pdf", "several periods"],
    ["my file  (copy).csv", "parens are allowed; the double space is not"],
    ["données_été.txt", "non-ASCII letters are outside the allowed set"],
    ["[draft] notes.md", "square brackets are allowed"],
    ["....", "a name made entirely of rejected characters"],
    ["", "empty input"],
  ];
  for (const [input, why] of cases) {
    await t.step(`${JSON.stringify(input)} — ${why}`, () => {
      const out = documentName(input);
      assert(out.length > 0, `name must be non-empty, Bedrock requires it (${why})`);
      assert(
        ALLOWED.test(out),
        `${JSON.stringify(out)} contains a character Bedrock rejects (from ${
          JSON.stringify(input)
        })`,
      );
      assertEquals(
        /\s\s/.test(out),
        false,
        `${JSON.stringify(out)} has consecutive whitespace, which the message forbids explicitly`,
      );
    });
  }
});

Deno.test("documentName: it keeps the name READABLE rather than mangling it", () => {
  // A sanitiser that returned a constant would pass every assertion above. What makes this one useful is
  // that a human reading the transcript can still tell which file was shown.
  assertEquals(documentName("compaction-by-subagent.md"), "compaction-by-subagent-md");
  assertEquals(documentName("notes (draft).pdf"), "notes (draft)-pdf");
  // The extension is not load-bearing: the block carries `format` separately, which is what the model
  // reads the type from. Dropping the dot costs nothing.
  assert(
    documentName("a.pdf").includes("pdf"),
    "the extension is still legible, just not as a period",
  );
});

Deno.test("the Bedrock provider sanitises a bad name it is HANDED, because history cannot be un-poisoned", () => {
  // The failure this guards is not "one turn lost". A document block lives in the transcript, and every later
  // request re-sends the whole history — so a single rejected name fails every subsequent call forever.
  //
  // Measured 2026-09-21: a sub-agent hit it on turn 3, then failed identically on every following turn,
  // INCLUDING the one carrying the message meant to rescue it. No instruction can fix a poisoned history,
  // which is why the guarantee has to sit at send time rather than only where the block is built.
  //
  // Three ways a bad name arrives with the builder already correct: a session file written by an older loom
  // and resumed; a running process holding an older module (exactly how the measurement happened — the fix
  // was on disk and inert, because Deno caches modules per process); and any future caller that builds a
  // block without going through `repl.ts`.
  const poisoned = [
    "compaction-by-subagent.md",
    "figure.pdf",
    "rollout_fixtures.ts",
    "two  spaces.txt",
    "....",
  ];
  for (const bad of poisoned) {
    const out = bedrockDocumentName(bad);
    assert(out.length > 0, `${bad} must not sanitise to empty — Bedrock requires a non-empty name`);
    assert(
      /^[A-Za-z0-9\s()\[\]-]+$/.test(out),
      `${JSON.stringify(out)} still contains a character Bedrock rejects (from ${bad})`,
    );
    assertEquals(/\s\s/.test(out), false, `${JSON.stringify(out)} has consecutive whitespace`);
  }
});

Deno.test("the two sanitisers agree, since they are deliberately duplicated", () => {
  // Duplicated rather than shared: a provider importing from the repl layer would invert the dependency, and
  // the two exist for different reasons — one keeps a name readable at build time, the other guarantees a
  // valid request however the block arrived. Duplication is the right call AND it can drift, so this is the
  // thing that would catch the drift.
  for (const n of ["a.pdf", "x_y.md", "notes (draft).txt", "  ", "", "ünïcodé.csv", "[a] b.md"]) {
    assertEquals(
      documentName(n),
      bedrockDocumentName(n),
      `the two sanitisers disagree on ${JSON.stringify(n)}`,
    );
  }
});

Deno.test("toConverse ACTUALLY applies the sanitiser to a document block it is given", () => {
  // The test above calls `bedrockDocumentName` directly, which proves the function is right and proves
  // NOTHING about whether the provider calls it. A mutation run confirmed that gap: replacing
  // `name: bedrockDocumentName(b.name)` with `name: b.name` left every assertion passing. This closes it by
  // going through the real conversion, which is the only thing a request is actually built from.
  const poisoned = "compaction-by-subagent.md";
  const { messages } = toConverse([
    {
      role: "user",
      content: [
        { type: "text", text: "here it is" },
        // The shape a poisoned session file or an older loom would hand us.
        {
          type: "document",
          media_type: "text/markdown",
          format: "md",
          name: poisoned,
          data: btoa("# hello"),
          path: "/somewhere/" + poisoned,
        },
      ],
    } as never,
  ]);
  const found = JSON.stringify(messages);
  assertEquals(
    found.includes(poisoned),
    false,
    `the raw name survived into the request: ${found.slice(0, 300)}`,
  );
  const doc = (messages[0] as never as { content: { document?: { name: string } }[] }).content
    .find((b) => b.document)?.document;
  assert(doc, "the document block must still be there — sanitising is not dropping it");
  assert(
    /^[A-Za-z0-9\s()\[\]-]+$/.test(doc.name),
    `${doc.name} contains a character Bedrock rejects`,
  );
});

// ── imageBlock: the one primitive every model-bound attachment goes through (loom/blocks.ts) ──────────
const PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AAAwAB/AF+8wUGAAAAAElFTkSuQmCC",
  ),
  (c) => c.charCodeAt(0),
);

function sink() {
  const lines: string[] = [];
  return { lines, writeLine: (l: string) => void lines.push(l) };
}

Deno.test("imageBlock: an in-scope image becomes a block, sniffed from its BYTES", async () => {
  const dir = await Deno.realPath(await scratchDir("loom-blocks-"));
  try {
    // Named .txt on purpose: the bytes decide, not the extension.
    await Deno.writeFile(join(dir, "dot.txt"), PNG);
    const log = sink();
    const b = imageBlock(join(dir, "dot.txt"), [dir], log, BEDROCK_LIMITS);
    // `assert` on the discriminant, not `assertEquals`: `FileBlock` may be any of the three kinds, so
    // it is also what narrows the type for the property reads below.
    assert(b && b.type === "image", "the bytes decide: a PNG named .txt is an image block");
    assertEquals(b.media_type, "image/png");
    assertEquals(b.path, join(dir, "dot.txt"));
    assertEquals(b.data, btoa(String.fromCharCode(...PNG)));
    assertEquals(log.lines, [], "nothing to log on success");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("imageBlock: a PDF is a document block with a name Bedrock accepts", async () => {
  const dir = await Deno.realPath(await scratchDir("loom-blocks-"));
  try {
    await Deno.writeTextFile(join(dir, "fig.pdf"), "%PDF-1.4\n%%EOF\n");
    const b = imageBlock(join(dir, "fig.pdf"), [dir], sink(), BEDROCK_LIMITS);
    assertEquals(b?.type, "document");
    if (b?.type !== "document") return;
    assertEquals(b?.format, "pdf");
    assertEquals(b?.name, "fig-pdf");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

/**
 * **A PLAIN-TEXT FILE IS TEXT — and a PDF is STILL a document block** (2026-10-05: the shape that killed
 * whole conversations). A `.md` travelled as a `document` block, which is Bedrock/Anthropic-native: an
 * OpenAI-compatible endpoint answers `Only text and image_url are supported.`, and because the block
 * rides in the history it refuses every LATER request the same way. `md` and `txt` go as text now
 * (`PLAIN_TEXT_FORMATS`) — for every provider, because the rule is about the FILE and not the adapter —
 * while a PDF keeps the document block that makes it readable in the first place.
 * MUTANT, measured failing here: `imageBlock` building a document block for a plain-text format, as it
 * did before this date; and a document block landing where the PDF is not.
 */
Deno.test("imageBlock: a .md is TEXT the model reads, and a PDF is still a document block", async () => {
  const dir = await Deno.realPath(await scratchDir("loom-blocks-text-"));
  try {
    const prose =
      "# Voice mode\n\nA .md is text; the document block is for formats that need parsing.\n";
    await Deno.writeTextFile(join(dir, "notes.md"), prose);
    await Deno.writeFile(join(dir, "fig.pdf"), new TextEncoder().encode("%PDF-1.4\n%%EOF\n"));

    const md = imageBlock(join(dir, "notes.md"), [dir], sink(), BEDROCK_LIMITS);
    assert(md && md.type === "text", "a .md is sent as text, not as a document block");
    assertStringIncludes(
      md.text,
      "A .md is text; the document block is for formats that need parsing.",
    );
    assertStringIncludes(md.text, "notes.md", "and the block says which file it was");

    // An EMPTY file is still a non-empty block: a blank text block is refused wherever it sits.
    await Deno.writeTextFile(join(dir, "empty.md"), "");
    const empty = imageBlock(join(dir, "empty.md"), [dir], sink(), BEDROCK_LIMITS);
    assert(empty && empty.type === "text");
    assert(empty.text.trim() !== "", "a blank text block is a refusal on its own");

    const pdf = imageBlock(join(dir, "fig.pdf"), [dir], sink(), BEDROCK_LIMITS);
    assert(pdf && pdf.type === "document", "a PDF is STILL a document block");

    // And on the wire, which is what a request is built from: the markdown arrives as words and the
    // PDF as the document block Bedrock parses — the direction that must not move.
    const { messages } = unmarked(toConverse([
      { role: "user", content: [{ type: "text", text: "look at these" }, md, pdf] },
    ] as never));
    // deno-lint-ignore no-explicit-any
    const blocks = (messages[0] as any).content as Record<string, any>[];
    const docs = blocks.filter((b) => "document" in b);
    assertEquals(docs.length, 1, "exactly one document block, and it is the PDF");
    assertEquals(docs[0].document.format, "pdf");
    assert(
      blocks.some((b) => typeof b.text === "string" && b.text.includes("A .md is text")),
      "the markdown arrived as text the model reads",
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("imageBlock: every refusal is null toward the model and a reason in the log", async () => {
  const dir = await Deno.realPath(await scratchDir("loom-blocks-"));
  const other = await Deno.realPath(await scratchDir("loom-blocks-out-"));
  try {
    await Deno.writeFile(join(other, "secret.png"), PNG);
    await Deno.writeFile(join(dir, "blob.bin"), new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7]));
    const cases: [string, string, string][] = [
      // A real, readable image — refused only because it is outside the roots. The one that matters.
      ["out of scope", join(other, "secret.png"), "outside"],
      // A sibling whose name merely STARTS with the root: a prefix test without the separator admits it.
      ["prefix sibling", dir + "-x/a.png", "outside"],
      ["dot-dot escape", join(dir, "..", other.split("/").pop()!, "secret.png"), "outside"],
      ["missing", join(dir, "nope.png"), "could not read"],
      ["wrong type", join(dir, "blob.bin"), "refused to inline"],
      // A SYMLINK ALREADY IN THE WORKDIR, to a file and to a directory outside it. The path as written is
      // inside the root; where it resolves is not. Checked on the text, both were inlined (2026-09-25).
      ["symlinked file", join(dir, "link.png"), "outside"],
      ["through a symlinked dir", join(dir, "linkdir", "secret.png"), "outside"],
    ];
    await Deno.symlink(join(other, "secret.png"), join(dir, "link.png"));
    await Deno.symlink(other, join(dir, "linkdir"));
    for (const [what, path, why] of cases) {
      const log = sink();
      assertEquals(imageBlock(path, [dir], log, BEDROCK_LIMITS), null, what);
      assertEquals(log.lines.length, 1, `${what}: one log line`);
      assertStringIncludes(log.lines[0], why, what);
      assertStringIncludes(log.lines[0], path, `${what}: the log names the path`);
    }
  } finally {
    await Deno.remove(dir, { recursive: true });
    await Deno.remove(other, { recursive: true });
  }
});

Deno.test("inputOf: a send's parts become text + blocks, and every refusal THROWS at the sender", async () => {
  const dir = await Deno.realPath(await scratchDir("loom-inputof-"));
  const other = await Deno.realPath(await scratchDir("loom-inputof-out-"));
  try {
    await Deno.writeFile(join(dir, "a.png"), PNG);
    await Deno.writeFile(join(other, "secret.png"), PNG);
    const log = sink();
    const scope = { roots: [dir], cap: 2, log, limits: BEDROCK_LIMITS };
    const ok = inputOf(
      [
        { type: "text", text: "look\n[attachment 1]" },
        { type: "attachment", path: join(dir, "a.png") },
      ],
      scope,
      "workers.kid.stdin",
    );
    assertEquals(ok.text, "look\n[attachment 1]");
    assertEquals(ok.blocks.map((b) => b.type), ["image"]);
    // A hand-written call naming a file outside the SENDER's roots: the backstop behind read(), loud
    // here because the error goes back to the caller that asked, not into anybody's context.
    const e = assertThrows(() =>
      inputOf([{ type: "attachment", path: join(other, "secret.png") }], scope, "workers.kid.stdin")
    );
    assertStringIncludes(String(e), "workers.kid.stdin: refused to inline");
    assertStringIncludes(String(e), "outside the sender's read scope");
    assertEquals(log.lines.length, 1, "and the operator's log has it too");
    const three = Array.from(
      { length: 3 },
      () => ({ type: "attachment", path: join(dir, "a.png") }),
    );
    assertStringIncludes(
      String(assertThrows(() => inputOf(three, scope, "x"))),
      "at most 2 (--max-inline-imgs 2)",
    );
    assertStringIncludes(
      String(assertThrows(() => inputOf("a string", scope, "x"))),
      "expected parts",
    );
    assertStringIncludes(
      String(assertThrows(() => inputOf([{ type: "image", data: "" }], scope, "x"))),
      "expected",
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
    await Deno.remove(other, { recursive: true });
  }
});

// ── the PROVIDER'S image limits (loom/providers/attachment_limits.ts), enforced by imageBlock ──────────────

/** A PNG whose IHDR says `w` x `h`, padded to `size` bytes — the header is all the limit check reads. */
function pngOf(w: number, h: number, size = 33): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(Math.max(size, 33));
  b.set(REAL.PNG.subarray(0, 33));
  const v = new DataView(b.buffer);
  v.setUint32(16, w);
  v.setUint32(20, h);
  return b;
}

/**
 * imageSize reads each format's header — checked on REAL files (tests/fixtures/image_headers.ts, 53x37).
 * MUTANTS, each measured failing here: PNG width at offset 12; GIF big-endian; JPEG width/height swapped;
 * VP8 without the 14-bit mask; VP8L without the +1; VP8X at offset 23.
 */
Deno.test("imageSize: PNG, JPEG, GIF and all three WebP headers, read from real files", () => {
  for (
    const [name, bytes] of Object.entries({
      PNG: REAL.PNG,
      JPEG: REAL.JPEG,
      GIF: REAL.GIF,
      WEBP_VP8: REAL.WEBP_VP8,
      WEBP_VP8L: REAL.WEBP_VP8L,
      WEBP_VP8X: REAL.WEBP_VP8X,
    })
  ) {
    assertEquals(imageSize(bytes), { width: REAL.W, height: REAL.H }, name);
  }
  assertEquals(imageSize(new TextEncoder().encode("not an image at all")), null);
  // VP8 keeps a 2-bit SCALE above each 14-bit size; a set scale must not read as a bigger image.
  const scaled = REAL.WEBP_VP8.slice();
  scaled[27] |= 0x40;
  scaled[29] |= 0x80;
  assertEquals(imageSize(scaled), { width: REAL.W, height: REAL.H }, "VP8 with scale bits");
});

/**
 * PAST THE PROVIDER'S LIMIT, imageBlock refuses — BEFORE a block exists — naming the limit and the
 * provider; a block Bedrock rejects would poison every later request. 4 MB and 9000 px against Bedrock's
 * 3.75 MB / 8000 px; the same files pass OpenAI's 20 MB / no side limit.
 * MUTANTS, each measured failing here: `pastLimits` not called in imageBlock; `>=` for `>` on the
 * side (8000 refused); the height not checked.
 */
Deno.test("imageBlock: an image past the provider's bytes or pixels is refused, naming the limit and the provider", async () => {
  const dir = await Deno.realPath(await scratchDir("loom-limits-"));
  try {
    const files: Record<string, Uint8Array> = {
      "big.png": pngOf(100, 100, 4_000_000),
      "wide.png": pngOf(9000, 10),
      "tall.png": pngOf(10, 9000),
      "edge.png": pngOf(8000, 8000, 3_750_000),
    };
    for (const [n, b] of Object.entries(files)) await Deno.writeFile(join(dir, n), b);
    const log = sink();
    assertEquals(imageBlock(join(dir, "big.png"), [dir], log, BEDROCK_LIMITS), null);
    assertStringIncludes(
      log.lines.at(-1)!,
      "it is 4 MB, and Bedrock takes at most 3.75 MB per image",
    );
    assertEquals(imageBlock(join(dir, "wide.png"), [dir], log, BEDROCK_LIMITS), null);
    assertStringIncludes(
      log.lines.at(-1)!,
      "it is 9000×10 px, and Bedrock takes at most 8000 px per side",
    );
    assertEquals(imageBlock(join(dir, "tall.png"), [dir], log, BEDROCK_LIMITS), null);
    assertStringIncludes(log.lines.at(-1)!, "10×9000 px");
    assertEquals(
      imageBlock(join(dir, "edge.png"), [dir], log, BEDROCK_LIMITS)?.type,
      "image",
      "AT the limit is within it",
    );
    for (const n of ["big.png", "wide.png", "tall.png"]) {
      assertEquals(
        imageBlock(join(dir, n), [dir], log, OPENAI_LIMITS)?.type,
        "image",
        n + " is fine for OpenAI",
      );
    }
    // The shared check, directly: a document is not an image block, so image limits do not apply to it.
    assertEquals(
      pastLimits(
        new TextEncoder().encode("%PDF-1.4" + "x".repeat(4_000_000)),
        BEDROCK_LIMITS,
      ),
      null,
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

/**
 * A STDIN or TASK attachment past the limit THROWS at the sender, naming it — nothing reaches the child.
 * This is the bridge's check behind read() (a file can grow after read() proved it).
 * MUTANT, measured failing here: inputOf not passing `scope.limits` to imageBlock.
 */
Deno.test("inputOf: a stdin attachment past the provider's limit throws at the sender, naming it", async () => {
  const dir = await Deno.realPath(await scratchDir("loom-limits-in-"));
  try {
    await Deno.writeFile(join(dir, "big.png"), pngOf(100, 100, 4_000_000));
    await Deno.writeFile(join(dir, "wide.png"), pngOf(9000, 10));
    const scope = { roots: [dir], cap: 4, log: sink(), limits: BEDROCK_LIMITS };
    for (
      const [n, why] of [["big.png", "Bedrock takes at most 3.75 MB per image"], [
        "wide.png",
        "Bedrock takes at most 8000 px per side",
      ]]
    ) {
      const e = assertThrows(() =>
        inputOf(
          [{ type: "text", text: "look" }, { type: "attachment", path: join(dir, n) }],
          scope,
          "workers.kid.stdin",
        )
      );
      assertStringIncludes((e as Error).message, "workers.kid.stdin");
      assertStringIncludes((e as Error).message, why);
    }
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

/** An image-only user message (a paste with no words) reaches Bedrock as its image alone — no blank text block, which Converse rejects. */
Deno.test("toConverse: an image-only user message is the image alone", () => {
  const out = unmarked(toConverse([{
    role: "user",
    content: [{ type: "image", media_type: "image/png", data: "iVBORw0KGgo=", path: "/x.png" }],
  }]));
  const content = out.messages.at(-1)!.content as Record<string, unknown>[];
  assertEquals(content.length, 1);
  assert("image" in content[0], JSON.stringify(Object.keys(content[0])));
});

/** A PDF of `size` bytes: `%PDF` is all the sniff reads. */
function pdfOf(size: number): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(size);
  b.set(new TextEncoder().encode("%PDF-1.4"));
  return b;
}

/**
 * DOCUMENTS poison a history the same way: Bedrock rejects one over 4.5 MB, and more than five in a
 * REQUEST (measured 2026-09-25, `providers/attachment_limits.ts`). imageBlock refuses past the size, and
 * inputOf past the count one payload can already break, before any block exists — naming the limit and the
 * provider. The request-wide count is the adapter's.
 * MUTANTS, each measured failing here: pastLimits without its document branch; inputOf not calling tooMany.
 */
Deno.test("imageBlock and inputOf: a document past the provider's size, or too many in one payload, is refused", async () => {
  const dir = await Deno.realPath(await scratchDir("loom-doc-limits-"));
  try {
    await Deno.writeFile(join(dir, "big.pdf"), pdfOf(5_000_000));
    await Deno.writeFile(join(dir, "ok.pdf"), pdfOf(4_000_000));
    const log = sink();
    assertEquals(imageBlock(join(dir, "big.pdf"), [dir], log, BEDROCK_LIMITS), null);
    assertStringIncludes(
      log.lines.at(-1)!,
      "it is 5 MB, and Bedrock takes at most 4.5 MB per document",
    );
    assertEquals(imageBlock(join(dir, "ok.pdf"), [dir], log, BEDROCK_LIMITS)?.type, "document");
    assertEquals(
      imageBlock(join(dir, "big.pdf"), [dir], log, OPENAI_LIMITS)?.type,
      "document",
      "32 MB for OpenAI",
    );
    const scope = { roots: [dir], cap: 10, log: sink(), limits: BEDROCK_LIMITS };
    const e = assertThrows(() =>
      inputOf([{ type: "attachment", path: join(dir, "big.pdf") }], scope, "workers.kid.stdin")
    );
    assertStringIncludes((e as Error).message, "Bedrock takes at most 4.5 MB per document");
    await Deno.writeFile(join(dir, "small.pdf"), pdfOf(100));
    const six = Array.from(
      { length: 6 },
      () => ({ type: "attachment" as const, path: join(dir, "small.pdf") }),
    );
    const many = assertThrows(() => inputOf(six, scope, "workers.kid.stdin"));
    assertStringIncludes(
      (many as Error).message,
      "it carries 6 documents, and Bedrock takes at most 5 per request",
    );
    assertEquals(inputOf(six.slice(1), scope, "task").blocks.length, 5, "five is fine");
    // 100 images per request, measured — the documented 20 per message is not enforced at all, so 21
    // in one payload is fine and 101 is not.
    assertEquals(tooMany(Array(21).fill("image"), BEDROCK_LIMITS), null);
    assertEquals(
      tooMany(Array(101).fill("image"), BEDROCK_LIMITS),
      "it carries 101 images, and Bedrock takes at most 100 per request",
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

/**
 * Bedrock: "If you include a ContentBlock with a document field in the array, you must also include a
 * ContentBlock with a text field." A PDF sent with no words gets one in the REQUEST, naming it.
 * MUTANT, measured failing here: toConverse not applying withTextForDocuments.
 */
Deno.test("toConverse: a document-only user message gets a text block, as Bedrock requires", () => {
  const doc = {
    type: "document",
    format: "pdf",
    media_type: "application/pdf",
    data: "JVBERg==",
    path: "/p.pdf",
    name: "p",
  };
  const out = unmarked(toConverse([{ role: "user", content: [doc] }]));
  const content = out.messages.at(-1)!.content as Record<string, unknown>[];
  assertEquals(content.length, 2);
  assertEquals(content[0], { text: "(pdf)" });
  assert("document" in content[1]);
  // With words, nothing is added.
  const withWords = [{ text: "read this" }, { document: { format: "pdf" } }];
  assertEquals(withTextForDocuments(withWords), withWords);
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
