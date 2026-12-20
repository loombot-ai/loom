// EVERY ENTRY FILE UNDER loom/library/ FITS IN ONE read(). A `README.md` or `AGENT.md` is read BEFORE acting,
// and it reaches the reader through the repl's output cap (`DEFAULT_MAX_INLINE_BYTES`): past it the reader
// gets a head+tail preview, and the middle of the file is a log path most readers never open. Measured in one
// agent run: three of three agents read only the first 80 lines of a 125-line, 9.3 KB entry README and never
// saw the pointer to its two sub-entries on line 124. The convention this pins is written in
// `loom/library/AGENT.md` ("An entry file is read in ONE `read()`").
import { assert } from "@std/assert";
import { fromFileUrl, join, relative } from "@std/path";
import { ENTRY_FILES } from "../loom/entry_files.ts";
import { DEFAULT_MAX_INLINE_BYTES } from "../loom/worker/output.ts";

const LIBRARY = fromFileUrl(new URL("../loom/library", import.meta.url)).replace(/\/+$/, "");
const ENTRY_NAMES = new Set<string>(ENTRY_FILES);

/** The root README is not read through the cap at all: the prompt pastes it whole into every request. */
const ROOT_README = "README.md";

/** A file that cannot be split YET, with the reason. Empty since every entry was split under the cap; a path
 * added here needs its reason, and the second test below fails on a STALE one (a file gone or back under). */
const EXEMPT = new Map<string, string>([]);

/** What `read()` returns for a text file: every line prefixed `<n padded to the widest>: ` - so a file
 * whose raw bytes fit can still be cut. Counted the way `loom/repl/js/fileverbs.ts` numbers lines. */
function numberedBytes(text: string): number {
  const lines = text.split("\n").length;
  const width = String(lines).length;
  return new TextEncoder().encode(text).length + lines * (width + 2);
}

/** Every markdown file under the tree but the root README - an entry file, or a detail file an entry links
 * to, which the reader is just as likely to open with one `read()` - relative to it, with what one `read()`
 * of it returns, in bytes. `_removed/` is retired and no reader reads it (see `loom/library/AGENT.md`). */
function entryFiles(dir = LIBRARY, out: { path: string; bytes: number }[] = []) {
  for (const e of Deno.readDirSync(dir)) {
    const p = join(dir, e.name);
    if (e.isDirectory && e.name !== "_removed" && e.name !== "node_modules") entryFiles(p, out);
    else if (
      e.isFile && (ENTRY_NAMES.has(e.name) || e.name.endsWith(".md")) &&
      relative(LIBRARY, p) !== ROOT_README
    ) {
      out.push({ path: relative(LIBRARY, p), bytes: numberedBytes(Deno.readTextFileSync(p)) });
    }
  }
  return out;
}

Deno.test("library entry size: one read() returns every README.md / AGENT.md - and every file they link - whole", () => {
  const files = entryFiles();
  assert(
    files.length > 20,
    `expected the whole tree, found ${files.length} entry files under ${LIBRARY}`,
  );
  const over = files.filter((f) => f.bytes > DEFAULT_MAX_INLINE_BYTES && !EXEMPT.has(f.path));
  assert(
    over.length === 0,
    `over the ${DEFAULT_MAX_INLINE_BYTES}-byte output cap once read() numbers the lines, so one read() cannot ` +
      `return them whole - lead with what to do and move details into files beside the README ` +
      `(loom/library/AGENT.md):\n  ` +
      over.map((f) => `${f.path}: ${f.bytes} B numbered`).join("\n  "),
  );
});

Deno.test("library entry size: a stale exemption fails - every exempt file is still there and still over", () => {
  const sizes = new Map(entryFiles().map((f) => [f.path, f.bytes]));
  const stale = [...EXEMPT.keys()].filter((p) => !((sizes.get(p) ?? 0) > DEFAULT_MAX_INLINE_BYTES));
  assert(
    stale.length === 0,
    `exempt but now within the cap (or gone) - remove from EXEMPT:\n  ` +
      stale.map((p) => `${p}: ${sizes.get(p) ?? "missing"}`).join("\n  "),
  );
});
