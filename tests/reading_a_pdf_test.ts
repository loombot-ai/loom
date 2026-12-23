// THE SYSTEM LIBRARY'S `reading-a-pdf` ENTRY, RUN FOR REAL (issue #6, follow-up to #2).
//
// The drop note and the read notice reach the model 33-34 times in a looping run, and they must not name
// `pdftotext` — a tool the container does not have: the model's own first call in the issue's run was
// `which tesseract pdftotext python3`, and it found none of them. So the way out of the document cap is an
// entry that SHIPS, and this file is what makes that a claim rather than a sentence: a PDF is built here,
// byte by byte, and read back through the entry's own module.
//
// IT RUNS THE VENDORED ENGINE, which is the point. A test that mocked pdf.js would pass while the entry
// failed in a container — the failure mode the whole entry exists to remove.
import { assert, assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { BUILTIN_DIR } from "../loom/library.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/**
 * A ONE-PAGE PDF carrying `text`, written by hand: catalog, page tree, page, content stream, one font.
 *
 * No library builds the fixture, on purpose — a fixture made by the thing under test proves nothing, and
 * this file must not gain a dependency to test that there are no dependencies.
 */
function onePagePdf(text: string): Uint8Array {
  const objs: string[] = [];
  objs[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objs[2] = "<< /Type /Pages /Kids [3 0 R] /Count 1 >>";
  objs[3] = "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] " +
    "/Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>";
  // AN EMPTY `text` IS A PAGE WITH AN EMPTY CONTENT STREAM — what a scan looks like to a text extractor.
  const stream = text === ""
    ? ""
    : "BT /F1 16 Tf 20 120 Td (" + text + ") Tj 0 -30 Td (second line) Tj ET";
  objs[4] = "<< /Length " + stream.length + " >>\nstream\n" + stream + "\nendstream";
  objs[5] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let i = 1; i < objs.length; i++) {
    offsets[i] = out.length;
    out += i + " 0 obj\n" + objs[i] + "\nendobj\n";
  }
  const xref = out.length;
  out += "xref\n0 " + objs.length + "\n0000000000 65535 f \n";
  for (let i = 1; i < objs.length; i++) out += String(offsets[i]).padStart(10, "0") + " 00000 n \n";
  out += "trailer\n<< /Size " + objs.length + " /Root 1 0 R >>\nstartxref\n" + xref + "\n%%EOF\n";
  return new TextEncoder().encode(out);
}

/** The entry's module, loaded the way an agent loads it — from the folder the prompt names. */
const ENTRY = join(BUILTIN_DIR, "reading-a-pdf", "pdf.ts");

Deno.test("reading-a-pdf: the entry ships a module that reads a PDF's text, with nothing installed", async () => {
  const dir = await Deno.realPath(await scratchDir("loom-pdf-"));
  try {
    const path = join(dir, "invoice.pdf");
    await Deno.writeFile(path, onePagePdf("Hello invoice total 42"));
    const pdf = await import(ENTRY);
    // THE THREE VERBS THE ENTRY'S README TEACHES. A rename here without the README is a reader following an
    // instruction that does not exist, so the names are asserted rather than assumed.
    for (const name of ["pdfText", "pdfTextPages", "pdfInfo"]) {
      assertEquals(typeof pdf[name], "function", "the entry exports " + name);
    }
    const text = await pdf.pdfText(path);
    assertStringIncludes(text, "Hello invoice total 42", text);
    assertStringIncludes(text, "second line", "both lines of the page: " + text);
    const info = await pdf.pdfInfo(path);
    assertEquals(info.pages, 1);
    const pages = await pdf.pdfTextPages(path, { pages: [1] });
    assertEquals(pages.length, 1);
    assertStringIncludes(pages[0], "invoice total");
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

Deno.test("reading-a-pdf: the caller's BYTES survive the call (pdf.js detaches them) and a bad page is refused", async () => {
  const dir = await Deno.realPath(await scratchDir("loom-pdf-bytes-"));
  try {
    const bytes = onePagePdf("from bytes");
    const pdf = await import(ENTRY);
    const text = await pdf.pdfText(bytes);
    assertStringIncludes(text, "from bytes");
    // THE TRAP THIS MODULE EXISTS TO ABSORB, measured 2026-12-06: pdf.js TRANSFERS the ArrayBuffer to its
    // worker, so the array a caller handed over is empty the moment getDocument returns, and a second call
    // on it throws "ArrayBuffer at index 0 is already detached". A COPY is what keeps a caller's value.
    assert(bytes.byteLength > 0, "the caller's Uint8Array is still there: " + bytes.byteLength);
    assertStringIncludes(await pdf.pdfText(bytes), "from bytes", "and can be read a second time");
    // A page number the document does not have is REFUSED, not silently answered with nothing.
    await assertRejects(() => pdf.pdfText(bytes, { pages: [9] }), RangeError);
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

Deno.test('reading-a-pdf: a scanned page (no text layer) answers "" and does not throw', async () => {
  const dir = await Deno.realPath(await scratchDir("loom-pdf-empty-"));
  try {
    // A page with an empty content stream: what a scan looks like to a text extractor.
    const path = join(dir, "scan.pdf");
    await Deno.writeFile(path, onePagePdf(""));
    const pdf = await import(ENTRY);
    const text = await pdf.pdfText(path);
    assert(typeof text === "string", "a string, not a throw: " + typeof text);
    assertEquals(
      text.trim(),
      "",
      "there is no text to find, and the entry says so by returning none",
    );
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

removeScratchAtEnd();
