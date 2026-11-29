/**
 * `classify` — the ONE place a file's type is decided — and the drift test that keeps `read` honest.
 *
 * Two properties, and they are different kinds of test:
 *
 *  - the TABLE, which pins what the classifier answers for each kind of file. It is written as the ROW
 *    Xiaohu measured, not as a description of the code: `.ts`, `.json` and `.html` are the three files a
 *    boolean could not answer for (card t20261018-183634-0fba, `## Two findings from 2026-10-18`).
 *  - the DRIFT test, which is criterion (d) of that card: the expectation for `read()` is not written
 *    down here at all, it is `classify` itself, called on the same bytes in this process — so a `read`
 *    that answers "is this text" some other way fails even when both answers look reasonable alone.
 *
 * `classify` is a pure function over bytes, so the table needs no repl; the drift test needs a real one
 * (fixtures in `rollout_fixtures.ts`).
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { classify, type FileKind, isMpo, singleFrameJpeg } from "../loom/repl/sendable.ts";
import { agentSaw, js, run } from "./rollout_fixtures.ts";
import { removeScratchAtEnd } from "./fixtures/scratch.ts";
import * as REAL from "./fixtures/image_headers.ts";

const enc = (s: string) => new TextEncoder().encode(s);

/** A 1x1 transparent PNG — the smallest thing with a real image magic in it. */
const PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAEAQH/7gAWxAAAAABJRU5ErkJggg==";
const png = () => Uint8Array.from(atob(PNG_B64), (c) => c.charCodeAt(0));

/** The bytes of every file the classifier is asked about. One source for the table AND for the drift
 * test's repl — which writes exactly these, from the same base64. */
const FILES: Record<string, () => Uint8Array> = {
  "src.ts": () => enc("export const answer = 42;\n"),
  "page.json": () => enc('{"a": 1, "b": [true]}\n'),
  "page.html": () => enc("<!DOCTYPE html>\n<html><body>hi</body></html>\n"),
  // Decodes, and does NOT open like html: still text. The name is not consulted.
  "frag.html": () => enc("<div>hi</div>\n"),
  "notes.md": () => enc("# Notes\n\n- one\n"),
  "data.csv": () => enc("a,b\n1,2\n"),
  "doc.txt": () => enc("hello\n"),
  "plain.pdf": () => enc("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n"),
  // NOT text (0xE9 alone is not UTF-8), but the name says txt — so it travels as a text BLOCK.
  "binary.txt": () => new Uint8Array([0x68, 0xe9, 0x6c, 0x6c, 0x6f]),
  // NOT text and named csv: the csv BRANCH is only reachable this way, which is the point of the row.
  "binary.csv": () => new Uint8Array([0x61, 0x2c, 0xe9]),
  // Opens like html and does not decode: recognised as html from the BYTES, not the name.
  "weird.html": () => new Uint8Array([...enc("<html>"), 0x89, ...enc("</html>")]),
  // Not text, no magic, no name that means anything.
  "blob.bin": () => new Uint8Array([0x00, 0x01, 0x02, 0x03, 0xff]),
  "logo.png": png,
};

const TABLE: { name: string; want: FileKind; why: string }[] = [
  {
    name: "src.ts",
    want: "text",
    why: "a source file: NUL-free, valid UTF-8 — the row a boolean got wrong",
  },
  { name: "page.json", want: "text", why: "same shape as a source file, and the same answer" },
  {
    name: "page.html",
    want: "text",
    why:
      "html DECODES, and the decode is asked before the document sniff — so it is text, not a block",
  },
  { name: "frag.html", want: "text", why: "and a .html that does not open like html is text too" },
  { name: "notes.md", want: "text", why: "markdown" },
  { name: "data.csv", want: "text", why: "csv decodes, so it comes back as LINES" },
  { name: "doc.txt", want: "text", why: "plain text" },
  {
    name: "plain.pdf",
    want: { block: "document", format: "pdf", media_type: "application/pdf" },
    why: "%PDF is printable ASCII: the one magic the decode cannot see, so it is asked by name",
  },
  {
    name: "binary.txt",
    want: { block: "text", format: "txt", media_type: "text/plain" },
    why:
      "the SECOND SPELLING of text: not decodable, but a document block of this format is refused",
  },
  {
    name: "binary.csv",
    want: { block: "document", format: "csv", media_type: "text/csv" },
    why: "csv is LINES when it decodes and a document when it does not",
  },
  {
    name: "weird.html",
    want: { block: "document", format: "html", media_type: "text/html" },
    why: "html is recognised by its opening bytes, so a non-decodable one is still a document",
  },
  { name: "blob.bin", want: "unsendable", why: "not text, no magic, no name that means anything" },
  {
    name: "logo.png",
    want: { block: "image", format: "png", media_type: "image/png" },
    why: "the image magic is asked first, before anything can call it text",
  },
];

Deno.test("classify: every kind of file, answered in one place", () => {
  for (const row of TABLE) {
    assertEquals(classify(FILES[row.name](), row.name), row.want, row.why);
  }
});

Deno.test("classify: .ts, .json and .html are TEXT — the three the old boolean could not answer for", () => {
  // The card's criterion (b), by name, because these three are its judge. Until 2026-10-18 `sendableType`
  // answered `false` for a `.ts` and a `.html` — "not a type a model can be SENT", which is true of
  // neither as text — and a caller reading that as "not text" made an Attachment of every source file.
  for (const name of ["src.ts", "page.json", "page.html"]) {
    assertEquals(classify(FILES[name](), name), "text", `${name} must come back as TEXT`);
  }
  // And the class of file that is a block must NOT have been swept in with them.
  assertEquals(typeof classify(FILES["logo.png"](), "logo.png"), "object");
  assertEquals(classify(FILES["blob.bin"](), "blob.bin"), "unsendable");
});

Deno.test("drift: `read()` returns LINES for exactly the files `classify` calls text, and nothing else", async () => {
  // **ONE SOURCE, TWO READERS** (the card's criterion (d)). The expected answer per file is computed by
  // calling `classify` HERE, in the test's process, on the same bytes the repl writes — never typed out
  // as a list. A `read` that re-derived the answer would have to agree with this table to stay green,
  // and the mutant this is aimed at is exactly the one that does not.
  const want: Record<string, string> = {};
  for (const [name, bytes] of Object.entries(FILES)) {
    const kind = classify(bytes(), name);
    want[name] = kind === "text" ? "lines" : kind === "unsendable" ? "refused" : "attachment";
  }
  // A file of the wrong type is REFUSED rather than attached, so the two negative arms are named apart.
  assert(want["blob.bin"] === "refused" && want["logo.png"] === "attachment");

  const payload = Object.entries(FILES).map(([name, bytes]) => [
    name,
    btoa(String.fromCharCode(...bytes())),
  ]);
  const { result, workdir } = await run([
    js(`const files = ${JSON.stringify(payload)};
        for (const [name, b64] of files) {
          await Deno.writeFile(name, Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
        }
        const out = {};
        for (const [name] of files) {
          try {
            const got = await read(name);
            out[name] = typeof got === "string" ? "lines" : "attachment";
          } catch { out[name] = "refused"; }
        }
        return out;`),
    { final: "done" },
  ]);
  const seen = agentSaw(result.transcript);
  for (const [name, wanted] of Object.entries(want)) {
    assertStringIncludes(
      seen,
      `"${name}":"${wanted}"`,
      `${name}: classify said ${wanted}, so read() must say it too`,
    );
  }
  await Deno.remove(workdir, { recursive: true });
});

Deno.test("forceTxt: insisting on text is refused for anything `classify` does not call text", async () => {
  // The card's criterion, and the half of `forceTxt` a caller actually meets: the flag is the one
  // direction of knowledge only the CALLER has, so it has to be a refusal when it cannot be honoured —
  // naming the file, and saying what the bytes ACTUALLY are rather than borrowing the unsendable
  // wording. A PNG is a file a model can be sent, and telling an agent otherwise would be a second,
  // wrong answer about the same bytes (which is what the first version of this message did).
  const names = ["logo.png", "blob.bin", "binary.txt", "doc.txt"];
  const payload = names.map((n) => [n, btoa(String.fromCharCode(...FILES[n]()))]);
  const { result, workdir } = await run([
    js(`const files = ${JSON.stringify(payload)};
        for (const [name, b64] of files) {
          await Deno.writeFile(name, Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
        }
        const out = {};
        for (const [name] of files) {
          try { const got = await read(name, { forceTxt: true }); out[name] = "read gave " + typeof got; }
          catch (e) { out[name] = e.message; }
        }
        return out;`),
    { final: "done" },
  ]);
  const seen = agentSaw(result.transcript);
  // Derived from `classify` again, not typed out: the file it calls text is the ONLY one the flag may
  // honour.
  for (const n of names) {
    assertEquals(
      seen.includes(`"${n}":"read(`),
      classify(FILES[n](), n) !== "text",
      `${n}: only a file classify calls text may honour forceTxt`,
    );
  }
  assertStringIncludes(seen, 'read(\\"logo.png\\")', "the refusal names the file");
  assertStringIncludes(
    seen,
    "they are an image (image/png)",
    "and says what the bytes ARE — not that a PNG is unreadable, which would be false",
  );
  assertStringIncludes(seen, "not a format a model can read", "a blob gets the unsendable wording");
  assertStringIncludes(
    seen,
    "they are a txt file whose bytes do not decode",
    "and a .txt that is not text is told apart from a document",
  );
  await Deno.remove(workdir, { recursive: true });
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();

// **THE REAL FILE, NOT A HAND-BUILT ONE** (2026-11-28). The first version of this test built an MPO out of hex and
// failed - and the fixture, not the function, was wrong: its segment lengths were guessed, so the walk landed on
// `FF 01` (TEM) and then on bytes that are no marker at all, and `singleFrameJpeg` correctly refused to cut a file
// it could not read. A fixture whose lengths you had to guess is not evidence. `fixtures/real-mpo.jpg` is an
// iPhone 13 Pro Max photo - 4,519,311 bytes - that produced the real 400:
//
//   "The declared image MIME type (image/jpeg) does not match the actual image format (mpo);
//    the image_url data URL must declare the real image format."
//
// Its segment walk, measured 2026-11-28: E0 len 20 "JFIF", E1 len 34457 "Exif", **E2 len 88 "MPF\0"**, E2 len 552
// "ICC_", EA len 766 "AROT", DB len 132, DD len 4, C0 len 17, C4 len 418, SOS at 36474 (len 12, scan at 36488).
// The first frame ends at 4,148,630 and the file runs on to 4,484,830 - the second picture. (Before the Exif
// segment was removed the same two numbers were 4,183,111 and 4,519,311.)
const REAL_MPO = new URL("./fixtures/real-mpo.jpg", import.meta.url);

Deno.test("an MPO is recognised, and only its first picture is sent", async () => {
  const bytes = await Deno.readFile(REAL_MPO);
  // THE FIXTURE IS SCRUBBED: the Exif segment (34,457 bytes - the camera's own record of a person, a place and a
  // time) is removed and everything else is the file the 400 came from, so the structure the test needs is real
  // while the photograph's metadata is not in the repository.
  assertEquals(bytes.length, 4_484_830, "the fixture is not the scrubbed file the 400 came from");
  assert(isMpo(bytes), "the real MPO was not recognised");
  const first = singleFrameJpeg(bytes);
  // THE EXACT LENGTH, not "shorter": 4,183,199 is the last byte of the first frame's `FF D9`, so the cut is at
  // 4,183,111 bytes - and the 336,112 bytes after it are the second picture.
  assertEquals(first.length, 4_148_630, "the first frame was not cut at its own EOI");
  assertEquals([...first.slice(-2)], [0xff, 0xd9], "the first frame does not end at its own EOI");
  assert(!isMpo(first), "the first frame still carries the MPF marker");
  // AND IT IS STILL A JPEG THE CLASSIFIER KNOWS - the whole point is that the bytes stay sendable.
  assertEquals(classify(bytes, "IMG_0001.JPG"), {
    block: "image",
    format: "jpeg",
    media_type: "image/jpeg",
  });
  assertEquals(classify(first, "IMG_0001.JPG"), {
    block: "image",
    format: "jpeg",
    media_type: "image/jpeg",
  });
});

Deno.test("a plain JPEG is left exactly as it is", () => {
  // A REAL 53x37 JPEG already in the repo (`fixtures/image_headers.ts`), so this needs no binary fixture of its
  // own. It carries no `MPF\0` segment, so there is nothing to cut and nothing to strip.
  const plain = REAL.JPEG;
  assertEquals(plain.length, 767, "the plain JPEG fixture changed size");
  assert(!isMpo(plain), "a plain JPEG was called an MPO");
  const out = singleFrameJpeg(plain);
  assertEquals(out.length, plain.length, "a plain JPEG was cut");
  assertEquals([...out], [...plain], "a plain JPEG was altered");
});

Deno.test("an MPF segment FIRST, right after SOI, is recognised and stripped", async () => {
  // **SOME CAMERAS WRITE IT THERE.** Every walk in this module starts at byte 2 and reads whatever comes first, so
  // the MPF segment's POSITION must not matter. This is the real file's own 0xE2 `MPF\0` segment - 90 bytes,
  // copied out of it rather than invented - spliced to the front of a plain JPEG.
  const real = await Deno.readFile(REAL_MPO);
  // THE SCRUBBED FIXTURE HAS NO Exif SEGMENT, so the MPF segment sits directly after SOI: byte 2.
  const MPF_AT = 2;
  const MPF_LEN = 88; // the segment's length field, which counts itself
  const mpf = real.slice(MPF_AT, MPF_AT + 2 + MPF_LEN);
  assertEquals(mpf.length, 90, "the MPF segment is not the 90 bytes measured in the real file");
  assertEquals(
    [...mpf.slice(0, 8)],
    [0xff, 0xe2, 0x00, 0x58, 0x4d, 0x50, 0x46, 0x00],
    "not `FF E2 len MPF\0`",
  );
  const plain = REAL.JPEG;
  const spliced = new Uint8Array(2 + mpf.length + (plain.length - 2));
  spliced.set(plain.subarray(0, 2), 0); // SOI
  spliced.set(mpf, 2); // the MPF segment, first
  spliced.set(plain.subarray(2), 2 + mpf.length); // the rest of the plain JPEG
  assertEquals(spliced.length, 857, "the splice is not 2 + 90 + 765 bytes");
  assert(isMpo(spliced), "an MPF segment first was not recognised");
  const out = singleFrameJpeg(spliced);
  assertEquals(out.length, 767, "the MPF segment was not removed");
  assertEquals(
    [...out],
    [...plain],
    "the result is not the plain JPEG the segment was spliced onto",
  );
  assert(!isMpo(out), "the result still carries the MPF marker");
});

// THE WORKDIR `run()` MAKES IS THIS FILE'S (`fixtures/scratch.ts`), so this file removes it.
removeScratchAtEnd();
