/**
 * READ A PDF AS TEXT, with no tool to install and no network: pdf.js is vendored beside this file.
 *
 * WHY THIS EXISTS. A task that needs more documents than one request can carry cannot be done with
 * attachments: the per-request cap keeps the newest and leaves the oldest out, so each read pushes an older
 * document out and re-attaching it pushes another out — a cycle with no exit, measured as turns 9-40 of a run
 * reading the same six PDFs. The way out is to stop attaching and read the text, and the notice that told the
 * model so named `pdftotext`, which a container does not have (the model's own first call was
 * `which tesseract pdftotext python3`, and it found none of them). This is the thing that IS there.
 *
 * WHAT IT IS NOT: OCR. A scanned page holds pictures, not text, and `pdfText` answers "" for it rather than
 * pretending. That is a fact about the file, so a caller must not retry it.
 *
 * THE FOUR TRAPS, each measured against pdf.js 4.10.38 on Deno (2026-12-06):
 *
 *   1. IT DETACHES THE INPUT. `getDocument` TRANSFERS the ArrayBuffer to its worker, so the caller's
 *      `Uint8Array` is empty the moment it returns (measured: `byteLength` 0 after a successful parse, and a
 *      second `getDocument` on the same array throws `DataCloneError: ArrayBuffer at index 0 is already
 *      detached`). So the bytes are copied here, once, and the caller's array survives.
 *   2. IT PRINTS ON STDOUT. The browser build warns "Please use the legacy build in Node.js environments"
 *      through `console.log` AT IMPORT, which in a repl lands in the transcript as noise the model then reads.
 *      `console.log` is silenced for the length of the import and restored in a `finally`.
 *   3. IT FETCHES ITS FONTS unless told where they are. `useWorkerFetch` makes the worker read
 *      `standardFontDataUrl` itself, which is what removes the "Ensure that the `standardFontDataUrl` API
 *      parameter is provided" warning on every page that uses Helvetica or Times.
 *   4. `isEvalSupported: false`, because a font's `/Widths` can otherwise be turned into a `Function` — this
 *      reads documents it did not write.
 */
/** Which pages to read: 1-based numbers, or an inclusive range. Absent means every page. */
export type Pages = readonly number[] | { readonly from: number; readonly to: number };

export interface PdfInfo {
  /** How many pages the document has. */
  readonly pages: number;
  /** The document's metadata: Title, Author, Producer, CreationDate, and what the format declares. */
  readonly info: Record<string, unknown>;
}

/** The folder this module sits in, so the vendored engine and fonts are found wherever the entry is copied. */
const HERE = new URL("./", import.meta.url);

// deno-lint-ignore no-explicit-any
type PdfJs = any;
let engine: Promise<PdfJs> | undefined;

/**
 * The engine, imported ONCE per process, with `console.log` silenced across the import (trap 2).
 *
 * The silencing is as narrow as it can be: only `console.log`, only while the module evaluates, and restored
 * in a `finally` so a failed import cannot leave the repl's console broken. `console.error` and
 * `console.warn` are untouched — a real warning still reaches the log.
 */
function pdfjs(): Promise<PdfJs> {
  engine ??= (async () => {
    const log = console.log;
    console.log = () => {};
    try {
      const pdf = await import(new URL("./pdf.min.mjs", HERE).href);
      // THE WORKER IS NAMED, not guessed. Without this the build looks for `pdf.worker.mjs` beside it — the
      // UNSHIPPED name — and every call fails with "Setting up fake worker failed: Module not found". Naming
      // the minified file is what lets the entry carry one worker instead of two (measured 2026-12-06:
      // 1.4 MB against 3.6 MB for both, and the text identical).
      pdf.GlobalWorkerOptions.workerSrc = new URL("./pdf.worker.min.mjs", HERE).href;
      return pdf;
    } finally {
      console.log = log;
    }
  })();
  return engine;
}

/** A path, or the bytes themselves. */
export type Source = string | URL | Uint8Array | ArrayBuffer;

/**
 * The bytes to hand pdf.js, ALWAYS A COPY (trap 1).
 *
 * A `Uint8Array` is copied with `slice()`; an `ArrayBuffer` is copied whole. Reading a path costs one read
 * either way, so there is nothing to save by handing the original over.
 */
async function bytesOf(source: Source): Promise<Uint8Array> {
  if (typeof source === "string" || source instanceof URL) {
    const path = source instanceof URL ? source : new URL(source, "file://" + Deno.cwd() + "/");
    if (path.protocol !== "file:") {
      throw new Error(
        "pdfText takes a PATH or bytes, not a URL: " + path.href +
          ". Download it first (fetch, then pass the Uint8Array).",
      );
    }
    return await Deno.readFile(path);
  }
  if (source instanceof Uint8Array) return source.slice();
  if (source instanceof ArrayBuffer) return new Uint8Array(source.slice(0));
  throw new TypeError(
    "pdfText takes a path (string), a file: URL, a Uint8Array or an ArrayBuffer; got " +
      typeof source,
  );
}

/** Every page number `pages` names, 1-based, clamped to the document and in order. */
function pageNumbers(pages: Pages | undefined, count: number): number[] {
  if (pages === undefined) return Array.from({ length: count }, (_, i) => i + 1);
  const wanted = Array.isArray(pages) ? pages : Array.from(
    { length: (pages as { to: number }).to - (pages as { from: number }).from + 1 },
    (_, i) => (pages as { from: number }).from + i,
  );
  const out = wanted
    .map((n) => Math.trunc(Number(n)))
    .filter((n) => Number.isFinite(n) && n >= 1 && n <= count);
  if (!out.length) {
    throw new RangeError(
      "no page of " + count + " is named by " + JSON.stringify(pages) + "; pages are 1-based",
    );
  }
  return out;
}

/**
 * One page's text, with its own line breaks.
 *
 * pdf.js hands back ITEMS, each a run of glyphs, and the breaks between them are POSITIONS, not characters:
 * an item carries `hasEOL` when the line ends after it, and a gap wider than the font's own space is a break
 * that no item records. So the items are joined in order and a line break is written where `hasEOL` says so —
 * which is what makes a table's rows separate lines rather than one long string.
 */
// deno-lint-ignore no-explicit-any
function pageText(items: readonly any[]): string {
  const out: string[] = [];
  for (const item of items) {
    if (typeof item.str === "string") out.push(item.str);
    if (item.hasEOL) out.push("\n");
  }
  return out.join("")
    // A line's trailing spaces are the layout's, not the text's.
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Open a document and hand it to `fn`, closing it whatever happens: a worker left open holds the process. */
async function withDocument<T>(
  source: Source,
  fn: (doc: PdfJs) => Promise<T>,
): Promise<T> {
  const pdf = await pdfjs();
  const data = await bytesOf(source);
  const doc = await pdf.getDocument({
    data,
    // Trap 3: the worker reads the vendored fonts itself, so no fetch and no warning per page.
    useWorkerFetch: true,
    standardFontDataUrl: new URL("./standard_fonts/", HERE).href,
    cMapUrl: new URL("./cmaps/", HERE).href,
    cMapPacked: true,
    // Trap 4: a document this code did not write is not evaluated.
    isEvalSupported: false,
  }).promise;
  try {
    return await fn(doc);
  } finally {
    await doc.destroy().catch(() => {});
  }
}

/**
 * THE TEXT OF A PDF, one string: every page (or the pages named), a blank line between pages.
 *
 * `""` for a page with no text layer — a scanned page — is the honest answer and not a failure: there is no
 * text to find. A caller that gets `""` should attach the file or read it with a vision model, NOT retry.
 */
export async function pdfText(source: Source, opts: { pages?: Pages } = {}): Promise<string> {
  const pages = await pdfTextPages(source, opts);
  return pages.join("\n\n");
}

/** The same, one string per page, so a caller can tell WHICH page said what. */
export async function pdfTextPages(
  source: Source,
  opts: { pages?: Pages } = {},
): Promise<string[]> {
  return await withDocument(source, async (doc) => {
    const numbers = pageNumbers(opts.pages, doc.numPages);
    const out: string[] = [];
    for (const n of numbers) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      out.push(pageText(content.items));
      page.cleanup();
    }
    return out;
  });
}

/**
 * HOW MANY PAGES, AND WHAT THE DOCUMENT SAYS ABOUT ITSELF — the cheap question, asked before reading.
 *
 * A page count is what tells a caller whether a document is one request's worth or a hundred, and the
 * metadata is often where a file says what it is (`Title`, `Author`) when its name does not.
 */
export async function pdfInfo(source: Source): Promise<PdfInfo> {
  return await withDocument(source, async (doc) => {
    const md = await doc.getMetadata().catch(() => ({ info: {} }));
    return { pages: doc.numPages, info: (md?.info ?? {}) as Record<string, unknown> };
  });
}
