---
name: reading-a-pdf
description: "Read when a PDF's text has to become TEXT — a table, a number, a quote you can search — or when a task needs more documents than one request can carry (the per-request cap; a sixth PDF pushes the first out, and attaching it again only pushes another out). The tool to reach for when pdftotext is not installed, which in a container it is not."
as_of: "2026-12-06"
---

# Reading a PDF as text

    const pdf = await loadTools("pdf", "<this folder>/pdf.ts");
    const text = await pdf.pdfText("invoice.pdf");        // every page, as text
    const { pages, info } = await pdf.pdfInfo("invoice.pdf");
    const one = await pdf.pdfText("invoice.pdf", { pages: [3] });

Pure JavaScript and Deno, with no dependency to install: the PDF engine (pdf.js, Mozilla's, Apache-2.0) is
vendored beside this file, so it works in any container loom runs in, offline, with no `pdftotext`, no
Python and no `npm install`.

## When to read this instead of attaching the file

Attaching a PDF is right when the model should LOOK at it — a layout, a chart, a scanned page. Reading it as
text is right when the answer is in the words or the numbers, because text can be searched, counted, summed
and quoted, and an attachment cannot.

**And there is a hard reason, not a preference: a request carries a limited number of documents.** A
provider's per-request cap keeps the newest and leaves the oldest out, so a task that needs six PDFs cannot
hold six at once — each new attachment pushes an older one out, and re-attaching the one that fell out pushes
another out instead. That is a cycle with no exit, and it is the shape of a run that reads the same six files
until its turn budget is gone. Read them as text here and the cap never applies: text is text.

## What it returns

- `pdfText(path, { pages })` — the text of every page (or of the pages you name, 1-based), joined with a
  blank line between pages. `pages` also accepts a `{ from, to }` range.
- `pdfTextPages(path, { pages })` — `string[]`, one entry per page, when you want to handle pages separately.
- `pdfInfo(path)` — `{ pages, info }`: the page count and the document's metadata (`Title`, `Author`,
  `Producer`, dates), which is often where a document says what it is.

Every one takes a PATH or the BYTES (`Uint8Array`), so a file you downloaded inside the repl works the same
way.

## The traps, measured

1. **pdf.js DETACHES the bytes you hand it.** It transfers the buffer to its worker, so the `Uint8Array` you
   passed is empty (`byteLength === 0`) the moment `getDocument` returns. This module copies first, so your
   array survives — but if you call pdf.js yourself, copy: `data.slice()`.
2. **A PDF with no text layer returns nothing, and that is not an error.** A SCANNED document is pages of
   pictures: there is no text to extract, and no amount of retrying changes that. `pdfText` returning `""`
   (or a page of it) means "look at this one", so attach it, or read it with a vision model. Do not loop.
3. **The engine warns on stdout when it loads.** The build meant for a browser prints "Please use the legacy
   build in Node.js environments" through `console.log`, which lands in a repl's output. This module silences
   `console.log` for the length of the import and puts it back, so nothing of that reaches your transcript.
4. **An encrypted PDF throws `PasswordException`** rather than returning empty text — the message says so, and
   the file needs its password before anything can read it.
5. **A broken PDF can still be read.** pdf.js recovers from a missing `endobj` or a wrong cross-reference
   table and warns; the text usually comes out anyway. Only a file that is not a PDF at all throws.

## What it is not

No OCR — a scanned page has no text to find, and this entry does not guess at one. No layout reconstruction:
tables come out as their text, in reading order, not as a grid; if the numbers' COLUMNS are the answer, parse
the lines you get and split on the spacing, or attach the page and look at it. No rendering to an image.

## Why the engine is vendored here

Five things, all pdf.js 4.10.38, unmodified, with its licence beside them (`PDFJS-LICENSE`):

| file / folder        | what it is                                                                                                                                               | size   |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| `pdf.min.mjs`        | the engine                                                                                                                                               | 353 kB |
| `pdf.worker.min.mjs` | the worker it runs in — NAMED, because the build otherwise looks for the unshipped `pdf.worker.mjs` and every call fails "Setting up fake worker failed" | 1.4 MB |
| `standard_fonts/`    | the 10 Foxit + 4 Liberation fonts a PDF's NON-EMBEDDED standard font needs                                                                               | 800 kB |
| `cmaps/`             | the character maps for CJK and other multi-byte encodings                                                                                                | 1.6 MB |

They are byte-for-byte what `npm pack pdfjs-dist@4.10.38` holds (`package/build/`, `package/standard_fonts/`,
`package/cmaps/`, `package/LICENSE`), so a reader can check them against the published tarball rather than
trusting this tree. They are here rather than fetched because a container may have no network, and because a
version that floats is a version whose behaviour changes under a run that was measured. Measured on one machine, 2026-12-06, a
14-page paper (82,817 characters of text): the FIRST call takes about 410 ms — that is the engine loading and
the document parsing — and the other 13 pages about 300 ms together.
