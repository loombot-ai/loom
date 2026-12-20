// `read` and `edit` — the two verbs that open a file, and the option-name guard they share.
//
// `read` takes ANY file, and asks `../sendable.ts` `classify` what it is: numbered lines for text, an
// Attachment for a block a model reads, a refusal for anything else. `edit` is text-only, because it
// writes the whole file back.
//
// They depend on nothing but Deno's filesystem: no bridge, no globals, no catalogue. `sh` is not here
// even though it is the third verb of the same kind, because it is a PROCESS verb — and because
// `tests/rollout_surface_test.ts` reads its declaration out of `../js_repl.ts` by source to check the
// prompt documents no option it rejects. `onlyOptions` is exported for it, and for `startWorker.agent`.
//
// SCOPE is answered here rather than in `js_repl.ts`, because this is the process the sandbox applies to:
// `realInScope` is the `--allow-read` the runtime skips. WHAT A FILE IS is not answered here — that is
// `classify`, so this verb and the harness backstop cannot disagree about it (2026-10-18).
import { join } from "@std/path";
import { FOLDER_ENTRY_FILES, subEntries } from "../../library.ts";
import { Attachment } from "./attachment.ts";
import {
  appendedForm,
  gunzipBytes,
  GZIP_SUFFIX,
  isAppendStream,
  isGzipKey,
} from "../../run_gzip.ts";
import { isGzipBytes } from "../../trace_gzip.ts";
import {
  childLimits,
  classify,
  describeUnsendable,
  nulInFirst8k,
  pastLimits,
  textOfBytes,
  unsendableAdvice,
} from "../sendable.ts";

/**
 * A TEXT file's contents, or a refusal that says which of the two questions failed. Used by `edit`, which
 * writes the WHOLE file back, so a lossy decode rewrites bytes on lines nobody touched.
 *
 * `Deno.readTextFile` does NOT throw on binary — it decodes lossily. Measured on 10 bytes of PNG header:
 * three U+FFFD replacement characters, and re-encoding gives 16 bytes. `read` no longer refuses binary at
 * all (it returns an Attachment); what is left here is the writing half, where mojibake is not mojibake
 * but CORRUPTION.
 *
 * **It asks `../sendable.ts` rather than decoding for itself**: `textOfBytes` is the decode `classify`
 * decides with, and `nulInFirst8k` is what lets this refusal say WHICH question failed. One consequence,
 * since 2026-10-18: a `%PDF` is not text here either — it used to be, and `edit` would have written a PDF
 * back as text.
 *
 * **SYNCHRONOUS, and that is load-bearing (2026-10-19).** `edit` is READ-MATCH-WRITE: two calls on
 * one file that both read before either writes lose one edit SILENTLY — the later write wins the whole
 * file — while both return line numbers as though the change had landed. Measured twice in one day:
 * `readonly TRACES?: R2Bucket` gone (surfacing as TS2339 about a property that was in the source) and
 * `...traceRoutes` gone (17 tests passing 0, every one a 404 for a route plainly present). A read and a
 * write with no `await` between them cannot interleave at all, so this decode happens BEFORE the first
 * await on the way out, and there is none. `tests/repl_edit_test.ts` forces the interleaving and goes
 * red if one comes back.
 */
function textOf(path: string, verb: string): string {
  const bytes = Deno.readFileSync(realInScope(path, verb, "read"));
  if (nulInFirst8k(bytes)) {
    throw new Error(
      `${verb}: ${path} is a binary file (NUL byte in the first 8000). \`edit\` is text-only — a ` +
        `lossy decode would corrupt it on write. To LOOK at an image, return read(${
          JSON.stringify(path)
        }); to change one, use sh(...) with a tool that understands it.`,
    );
  }
  const text = textOfBytes(bytes);
  if (text === null) {
    throw new Error(
      `${verb}: ${path} is not text \`edit\` can write back — the bytes do not decode as UTF-8 (or they ` +
        `are a PDF, whose header is ASCII by specification). \`edit\` writes the WHOLE file, so a lossy ` +
        `decode would rewrite bytes you did not touch. Convert it with sh(...) and a tool that knows the ` +
        `encoding (iconv, sed), and edit that.`,
    );
  }
  return text;
}

/**
 * The REAL path of `path`, refused unless this process is granted `need` on THAT — not on the text.
 *
 * Deno checks `--allow-read`/`--allow-write` against the path as WRITTEN (measured on 2.9.6): a symlink
 * the workdir already contained reads and writes wherever it points. With `sh()` off the sandbox is the
 * boundary, so `read("link.txt")` returned 70 bytes from outside it and `edit` rewrote the file there
 * (2026-09-25). Asking the permission API about the resolved path is the check the runtime skips, and it
 * needs no copy of the grant list: the grants ARE the scope. A link that stays inside is still followed.
 * `read()` does the same by resolving the real path before it reads the bytes (`./attachment.ts`).
 *
 * Agent code calling `Deno.readFile` itself is not covered and cannot be from here (loom-hq/docs/loom-design.md §8).
 *
 * **SYNCHRONOUS for the same reason `textOf` is — and it matters MORE here.** On `edit`'s write path
 * this check sits INSIDE the read-to-write window, so an `await` in it is a place another edit can slip
 * in and overwrite this one's work. `Deno.realPathSync` + `querySync` are the same two questions, asked
 * of the same path, with the answer in hand before the next statement runs.
 */
function realInScope(path: string, verb: string, need: "read" | "write"): string {
  const real = Deno.realPathSync(path);
  const { state } = Deno.permissions.querySync({ name: need, path: real });
  if (state !== "granted") {
    throw new Error(
      `${verb}: ${path} resolves to ${real}, which is outside your ${need} scope — a symlink out of the ` +
        "workdir is not a way out of it.",
    );
  }
  return real;
}

// A file, or a range of its lines, numbered the way a compiler numbers them.
//
/**
 * Reject option names a verb does not take, naming the ones it does.
 *
 * **Measured cost of not doing this.** On SWE-bench `sympy-20916` the agent called
 * `read(path, {start: 480, end: 600})` — the range is `{from, to}` — and got the WHOLE FILE back, 8.3 KB,
 * silently. It noticed something was wrong, fell back to `sed -n` for the range on the next turn, and ran
 * out of budget on a task the same model resolved in 23 turns with a correct call. A JS object drops
 * unknown keys without a word, so the guess cost a turn AND the context, and reported success.
 *
 * `{start, end}` is not a careless guess — it is what half the ecosystem calls it. The verb is the one
 * place that knows better, so it says so rather than guessing what was meant.
 */
export function onlyOptions(verb: string, opts: object, allowed: string[]): void {
  const extra = Object.keys(opts).filter((k) => !allowed.includes(k));
  if (extra.length === 0) return;
  const B = String.fromCharCode(96);
  const q = (n: string) => B + n + B;
  const names = allowed.map(q).join(", ");
  throw new TypeError(
    `${verb}() has no ${extra.map(q).join(", ")} option — it takes ${names}.`,
  );
}
/**
 * What the RESULT says about parameters that could not apply — or undefined when none were passed.
 *
 * `from`, `to` and `numbers` address LINES, and a file that is not text has none. The contract is IGNORED
 * rather than refused: an agent should not fail for passing a parameter that does not apply, and a refusal
 * would make it pay a turn to learn what the result can say for free. Said ONCE, on the Attachment's
 * `note`, which `encode()` (./value.ts) puts in the text part just before the file.
 */
function ignoredNote(
  path: string,
  opts: { from?: number; to?: number; numbers?: boolean },
): string | undefined {
  const asked = (["from", "to", "numbers"] as const).filter((k) => opts[k] !== undefined);
  if (asked.length === 0) return undefined;
  return `read(${JSON.stringify(path)}): ${asked.join(", ")} ${
    asked.length === 1 ? "applies" : "apply"
  } to a text file only — ignored for this one.`;
}

/**
 * The one sentence for a path this process could not read at all — missing, or outside the grant — naming
 * the path AS THE CALLER WROTE IT, since that is the string it has to fix.
 *
 * A DIRECTORY used to be one of those, coming back as the runtime's own "Is a directory". It is not any
 * more: a folder is read as the library entry at it (`readFolder`), so that answer has no path to here and
 * the prose that named it is gone with it.
 *
 * The scope refusal arrives here as well and keeps its own words ("resolves to …, which is outside your
 * read scope"), so the whole cause is carried through rather than replaced; only its final period is
 * dropped, so the sentence does not end twice.
 */
function cannotRead(path: string, e: unknown): Error {
  const why = (e instanceof Error ? e.message : String(e)).replace(/\.$/, "");
  // AND THE CAUSE'S NAME SURVIVES. `read` used to propagate Deno's own error, so callers discriminate
  // on `e.name` — `NotFound` for a file that is not there, `NotCapable` for one outside the grant — and a
  // plain `Error` here would answer `Error` to every one of them. The message is ours; the identity is the
  // runtime's.
  const err = new Error(
    `read(${JSON.stringify(path)}): cannot read that file — ${why}. Files are read with YOUR ` +
      `permissions, so the path has to be inside your workdir, TMPDIR, a library root or this run's ` +
      `own folder; copy it into your workdir or TMPDIR first if it is not.`,
  );
  if (e instanceof Error && e.name) err.name = e.name;
  return err;
}

// A verb rather than a recipe because of what the recipe cost: measured across one session's 55 execs,
// **34% re-implemented this exact function** — `(await Deno.readTextFile(f)).split("\n")`, a `seg(a,b)`
// helper, `.map((l, i) => (a + i) + ": " + l)` — and re-implemented it per exec, because `const` does
// not survive one. `loadTools` is the answer to that and was never reached for; a verb needs no
// reaching. The line numbers are the point: they are what makes a follow-up `edit` or a report to the
// user refer to something, and they are what the agent was hand-rolling.
//
// 1-based and inclusive, like every editor and every compiler error. Out-of-range bounds clamp rather
// than throw — asking for lines 1..500 of a 200-line file is a reasonable way to say "all of it".
//
// ONE VERB FOR ANY FILE (2026-10-18), which is why the return type branches. This verb was text-only and
// REFUSED everything else, with a second verb `attach(path)` beside it for a picture or a document — and
// the name of neither said which one a given path wanted, so the agent had to classify the bytes from a
// file name before it could open them. The merge removes the choice: `read(a.ts)` returns lines,
// `read(a.png)` returns an Attachment, and `attach` is not on the surface at all.
//
// `from`/`to`/`numbers` are IGNORED on a file that is not text, and `forceTxt` is the one direction of
// knowledge the CALLER has and the bytes do not — so it is the one flag, and it is a refusal when it
// cannot be honoured rather than a silent fallback.
export async function read(
  path: string,
  opts: { from?: number; to?: number; numbers?: boolean; forceTxt?: boolean } = {},
): Promise<string | Attachment> {
  onlyOptions("read", opts, ["from", "to", "numbers", "forceTxt"]);
  // A non-boolean is REFUSED rather than coerced, for the reason `onlyOptions` exists: `{numbers: "false"}`
  // is truthy, so guessing would number the lines of a payload someone is about to write to a file — the
  // silent-wrong case that cost a SWE-bench task above.
  if (opts.numbers !== undefined && typeof opts.numbers !== "boolean") {
    throw new Error(
      `read: numbers must be true or false, not ${typeof opts.numbers} (${
        JSON.stringify(opts.numbers)
      }). Pass {numbers: false} for the text alone.`,
    );
  }
  if (opts.forceTxt !== undefined && typeof opts.forceTxt !== "boolean") {
    throw new Error(
      `read: forceTxt must be true or false, not ${typeof opts.forceTxt} (${
        JSON.stringify(opts.forceTxt)
      }). Pass {forceTxt: true} to insist on the text path.`,
    );
  }

  // ONE read, in the process the sandbox applies to, and resolution and reading share a `try` because a
  // missing file, a directory and a path outside the grant all belong in the same sentence — the one that
  // names the path the caller asked for.
  let abs: string;
  let info: Deno.FileInfo;
  // A RUN FILE KEPT GZIPPED (`../../run_gzip.ts`): a compaction summary names `.../history-3.jsonl`, and once
  // that archive is final it is `history-3.jsonl.gz` on disk. The name the summary quotes is the one an agent
  // follows, so a missing `path` is read as `path.gz` when THAT is there - the same scope check, on its real
  // path - and the bytes below are the gunzipped ones.
  let gz = false;
  try {
    abs = realInScope(path, "read", "read");
    info = await Deno.stat(abs);
  } catch (e) {
    if (!(e instanceof Deno.errors.NotFound) || isGzipKey(path)) throw cannotRead(path, e);
    try {
      abs = realInScope(path + GZIP_SUFFIX, "read", "read");
      info = await Deno.stat(abs);
      gz = true;
    } catch {
      throw cannotRead(path, e);
    }
  }
  // A FOLDER IS A LIBRARY ENTRY, AND A FILE IS A FILE: two kinds of path, two behaviours, no flag. Reading
  // a FILE never comes through `readFolder`, which is the property the split buys - pinned byte for byte in
  // `tests/read_folder_test.ts`.
  if (info.isDirectory) return await readFolder(path, abs, opts);
  let bytes: Uint8Array;
  try {
    bytes = await Deno.readFile(abs);
  } catch (e) {
    throw cannotRead(path, e);
  }
  // BOTH FORMS OF AN APPEND STREAM (`../../run_gzip.ts` `isAppendStream`): a late line or a restarted worker
  // recreated `stdout` beside `stdout.gz`, and the older bytes are in the `.gz` - so they come first, as
  // `readRunFile` reads them. Same scope check on the `.gz`'s real path; one that will not gunzip is left out.
  if (!gz && !isGzipKey(abs) && isAppendStream(abs)) {
    try {
      const older = await gunzipBytes(
        await Deno.readFile(realInScope(path + GZIP_SUFFIX, "read", "read")),
      );
      bytes = appendedForm(older, bytes); // a plain file that is a finished merge's leftover reads once
    } catch { /* no older form here, or one that does not gunzip: the plain bytes */ }
  }
  // GZIP, OPENED: the fallback above always, and a `.gz` named outright when what it holds is TEXT - a run
  // folder's listing shows `trace.jsonl.gz`, and that name must read as the transcript it is. A `.gz` of
  // anything else (a tarball) stays the bytes it is, and `classify` answers for them as before.
  if (gz || (isGzipKey(abs) && isGzipBytes(bytes))) {
    let plain: Uint8Array;
    try {
      plain = await gunzipBytes(bytes);
    } catch (e) {
      throw cannotRead(path, e);
    }
    if (gz || textOfBytes(plain) !== null) {
      if (textOfBytes(plain) === null) {
        throw new Error(
          `read(${
            JSON.stringify(path)
          }): it is stored gzipped as ${abs}, and what it holds is not text`,
        );
      }
      bytes = plain;
    }
  }

  // WHAT THE FILE IS, from the ONE place that answers it. Everything below reads this answer rather than
  // asking a second question of its own: whether to refuse, which limit applies, and which branch runs.
  const kind = classify(bytes, abs);
  // INSISTING ON TEXT COMES FIRST, and it says what the bytes ACTUALLY are instead of borrowing the
  // unsendable wording: a PNG is a file a model can be sent, and telling an agent otherwise would be a
  // second, wrong answer about the same bytes.
  if (kind !== "text" && opts.forceTxt === true) {
    const what = typeof kind === "string"
      ? describeUnsendable(bytes)
      : kind.block === "image"
      ? `they are an image (${kind.media_type})`
      : kind.block === "text"
      ? `they are a ${kind.format} file whose bytes do not decode — it would travel as TEXT, unreadable as lines`
      : `they are a ${kind.format} document`;
    throw new Error(
      `read(${JSON.stringify(path)}): forceTxt asked for the text path, and ${what}. Nothing was ` +
        `decoded: omit forceTxt and the bytes decide, or convert the file with sh(...).`,
    );
  }
  if (kind === "unsendable") {
    throw new Error(`read(${JSON.stringify(path)}): ${unsendableAdvice(bytes)}`);
  }
  // ONE size check, SHARED BY BOTH PATHS, and before the branch. Which limit applies is `classify`'s
  // answer and not a second sniff: a file that comes back as LINES builds no block, so nothing the
  // provider said can bound it; anything that would become a block is checked here, whichever answer it
  // got. Left on the attachment path alone, this verb would be an entrance for exactly what `attach`
  // refused — a 20 MB workbook.
  const past = pastLimits(bytes, childLimits(), abs);
  if (past) throw new Error(`read(${JSON.stringify(path)}): ${past}.`);

  if (kind === "text") {
    // `classify` said text, so this is the same decode it decided with — `textOfBytes` is one function,
    // and the answer and the payload cannot come from two.
    const text = textOfBytes(bytes) ?? "";

    const lines = text.split("\n");
    const from = Math.max(1, opts.from ?? 1);
    const to = Math.min(lines.length, opts.to ?? lines.length);
    const part = lines.slice(from - 1, to);
    // `numbers: false` — the text ALONE, for text that is about to be handed to something that is not a
    // human reading a diff: a sub-agent's brief, a payload you will write back. The default stays NUMBERED
    // because the numbers are the point (see above), and because three separate agents in one week wrote
    // numbered text back over a file (tracking:writing-a-payload-in-repl-code-is-a-trap). This flag does not
    // fix that — a flag nobody passes prevents nothing — but it is what makes the unnumbered read available
    // WITHOUT reaching for `Deno.readTextFile`, which has no binary guard at all and decodes lossily.
    if (opts.numbers === false) return part.join("\n");
    const w = String(to).length;
    return part
      .map((l, i) => `${String(from + i).padStart(w)}: ${l}`)
      .join("\n");
  }
  // Not text, and a block a model reads: the file itself is the answer.
  return new Attachment(abs, ignoredNote(path, opts));
}
/**
 * A FOLDER, READ AS THE LIBRARY ENTRY AT IT — the file it is read through (`FOLDER_ENTRY_FILES`), said in
 * the FIRST line so a foreign skill folder cannot be mistaken for one of ours, then one line per entry
 * DIRECTLY under it.
 *
 * THE BODY IS `read(<that file>)`, the same call and not a second copy of its rules, so what a folder
 * returns cannot drift from what the file returns — and `from`/`to`/`numbers`/`forceTxt` address the entry
 * file's lines exactly as they would there.
 *
 * A folder with no entry file but with sub-entries lists them: a collection without prose of its own is
 * still an entry. A folder with neither is refused BY NAME, with the way to see what IS in it — `search`,
 * because a plain listing is Deno's job and never `read`'s.
 */
async function readFolder(
  path: string,
  abs: string,
  opts: { from?: number; to?: number; numbers?: boolean; forceTxt?: boolean },
): Promise<string | Attachment> {
  const rows = subEntries(abs);
  // THE FOUR FIELDS, one row each: path · name · description · as_of. An EMPTY field is dropped rather than
  // printed blank, so a foreign README with no front matter still shows its path and its folder name.
  const listing = rows.map((r) =>
    "  " + [r.path + " · " + r.name, r.description, r.as_of === "" ? "" : "as of " + r.as_of]
      .filter((s) => s !== "")
      .join(" · ")
  );
  const tail = listing.length === 0 ? [] : ["", `Sub-entries (${rows.length}):`, ...listing];
  for (const name of FOLDER_ENTRY_FILES) {
    const file = join(abs, name);
    let body: string | Attachment;
    try {
      body = await read(file, opts);
    } catch (e) {
      // A name the folder does not have is the next name's turn; anything else is its own failure.
      if (e instanceof Error && e.name === "NotFound") continue;
      throw e;
    }
    const head = `read(${JSON.stringify(path)}): a folder, and its entry file is ${name}`;
    if (typeof body === "string") return [head, body, ...tail].join("\n");
    // Not text: the entry file itself is the answer, so what lies under it rides on the note rather than
    // becoming text that would have to pretend to be that file.
    const note = [
      body.note,
      rows.length === 0
        ? ""
        : `${rows.length} sub-entries under it: ${rows.map((r) => r.path).join(", ")}`,
    ].filter(Boolean).join(" ");
    return new Attachment(body.path, note || undefined);
  }
  if (rows.length > 0) {
    return [
      `read(${JSON.stringify(path)}): a folder, no ${
        FOLDER_ENTRY_FILES.join(", ")
      } in it - its ${rows.length} sub-entries:`,
      ...listing,
    ].join("\n");
  }
  throw new Error(
    `read(${JSON.stringify(path)}): not a library entry — the folder holds none of ${
      FOLDER_ENTRY_FILES.join(", ")
    }, and no child folder holding a README.md either. To see what is in it, search({ in: ${
      JSON.stringify(path)
    } }).`,
  );
}

// Replace `old` with `new_` in a file, and THROW unless it matched exactly once.
//
// The throw is the whole feature. Editing was `readTextFile` + `String.replace` + `writeTextFile`, and
// a `replace` whose pattern is absent **succeeds silently** — it returns the string unchanged and the
// write puts it back. Measured over one session: of 12 execs that wrote a file, 6 carried a hand-rolled
// `changed: src !== before` sentinel and 6 carried nothing at all, so half the edits in that session
// were unverified by construction. A verb that refuses is a verb where the safe path is the only path.
//
// Ambiguity is refused too, and counted, because the fix differs: two matches means the anchor needs
// more context, not `{all: true}`. Passing `{all: true}` says "every one of them", which is the other
// legitimate intent — and it still refuses zero.
//
// Returns the 1-based line numbers it changed, so the next thing said about the edit can name lines
// rather than claim success.
/**
 * WHY A REFUSAL NAMES A LINE, measured 2026-10-09. "Read the file and copy the exact bytes" is correct
 * and was not enough: the anchor it refuses is one a hand TYPED, and the differences an eye skips are an
 * escaped backtick, a case, a trailing space. Two such refusals in one session, each a round trip — and
 * one of them re-run as a whole body, which wrote its insert twice. So the message does the comparing:
 * the line of the FILE the anchor most resembles, and how the two differ.
 *
 * The anchor's FIRST line, because a block anchor has to fail somewhere and which line of the file it was
 * aimed at is what the reader needs. Character BIGRAMS, lowercased — one pass, and tolerant of exactly the
 * edits that land here: a case, one typo, one escape. Longer lines are compared only against lines within
 * half their length, which is what keeps a 10,000-line file cheap on a path that runs only when it refuses.
 */
function anchorHint(text: string, anchor: string): string {
  const lines = text.split("\n");
  const want = anchor.split("\n")[0];
  if (want.trim().length < 2) return "";
  const exact = lines.indexOf(want);
  if (exact >= 0 && anchor.includes("\n")) {
    return ` Your anchor's FIRST line is at line ${
      exact + 1
    } untouched, so the difference is further ` +
      `down the anchor — read that range and take the rest from it.`;
  }
  const grams = (s: string) => {
    const m = new Map<string, number>();
    const t = s.toLowerCase();
    for (let i = 0; i + 1 < t.length; i++) {
      const g = t.slice(i, i + 2);
      m.set(g, (m.get(g) ?? 0) + 1);
    }
    return m;
  };
  const mine = grams(want);
  let n = 0;
  for (const v of mine.values()) n += v;
  let at = -1, best = "", score = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (Math.abs(line.length - want.length) > Math.max(24, want.length / 2)) continue;
    const theirs = grams(line);
    let m = 0, shared = 0;
    for (const v of theirs.values()) m += v;
    for (const [g, v] of theirs) {
      const x = mine.get(g);
      if (x !== undefined) shared += Math.min(x, v);
    }
    const s = n + m === 0 ? 0 : (2 * shared) / (n + m);
    if (s > score) {
      score = s;
      at = i;
      best = line;
    }
  }
  if (at < 0 || score < 0.6) return "";
  const shown = best.length > 110 ? best.slice(0, 110) + "..." : best;
  let how = "yours differs only in CASE";
  if (want.toLowerCase() !== best.toLowerCase()) {
    how = want.trim() === best.trim()
      ? "yours differs only in leading or trailing whitespace"
      : (() => {
        let k = 0;
        while (k < want.length && k < best.length && want[k] === best[k]) k++;
        const from = Math.max(0, k - 8);
        return `yours differs first at character ${k} — yours ${
          JSON.stringify(want.slice(from, k + 12))
        }` +
          `, the file ${JSON.stringify(best.slice(from, k + 12))}`;
      })();
  }
  return ` The nearest line in the file is ${at + 1}: ${
    JSON.stringify(shown)
  } (${how}). Take the anchor ` +
    `from that line rather than retyping it: read(path, { from: ${at + 1}, to: ${
      at + 1
    }, numbers: false })` +
    ` hands you its exact bytes.`;
}

/**
 * `old` and `new` must each be ONE string, refused with the FIX rather than a TypeError from inside.
 *
 * Measured 2026-10-09, twice in one day. `edit(p, ["a", "b"], "c")` threw `anchor.split is not a function`
 * out of `anchorHint` — an error naming neither the argument nor the way out.
 *
 * WORSE, and silent: when the array DOES coerce to text that matches, nothing throws at all. `["OLD"]` is
 * found as "OLD", but `old.length` is the ARRAY's length — 1 — so the splice replaced ONE character and
 * WROTE the file, turning "OLD" into "XLD" and returning a line range as though it had been asked for
 * (measured on this function before the guard existed). An ARRAY replacement is joined with commas by `+`
 * the same way, so a two-line insert would have been written as one, comma-separated line.
 *
 * The note meant to prevent all of this said "multi-line text is an ARRAY of lines joined", which reads as
 * "the argument MAY be an array" — so the note changed too, and this refusal is what makes the sentence
 * impossible to misread.
 *
 * Called BEFORE `textOf`, so a refusal has not read the file, let alone written it.
 */
function oneString(verb: string, name: string, v: unknown): void {
  if (typeof v === "string") return;
  let what: string;
  if (Array.isArray(v)) {
    // The LENGTH, and the value when it prints: `["a","b"]` is what the caller passed, and seeing it beside
    // "an array of 2 elements" is what makes the mistake obvious without a debugger.
    let body = "";
    try {
      body = " " + JSON.stringify(v);
    } catch {
      // A cycle or a BigInt: the count is the part that matters.
    }
    what = `an array of ${v.length} element${v.length === 1 ? "" : "s"}${body}`;
  } else if (v === null) {
    what = "null";
  } else {
    let shown: string | undefined;
    try {
      shown = JSON.stringify(v);
    } catch {
      shown = undefined;
    }
    what = shown === undefined ? typeof v : `${typeof v} ${shown}`;
  }
  // A refusal is read, not parsed: a 10,000-element array must not become the message.
  if (what.length > 160) what = what.slice(0, 160) + "…";
  throw new TypeError(
    verb + ": `" + name + "` must be ONE string — it was given " + what +
      ". Multi-line text is built by joining an array of lines into ONE string, so pass " + name +
      ": lines.join('\\n') — a template literal only when the bytes carry no backtick and no " +
      "${...} interpolation. Nothing was written.",
  );
}

/**
 * Replace `old` with `new` in one text file, and return the line numbers that changed.
 *
 * **THE BODY AWAITS NOTHING, AND THAT IS THE FIX (2026-10-19).** This verb is READ-MATCH-WRITE: read
 * the file, compute the replacement, write the WHOLE file back. Two calls on one file that both read
 * before either writes lose one edit SILENTLY — the later write wins the whole file — while both return
 * line numbers as though the change had landed. Measured twice in one day, and the symptoms pointed
 * nowhere near the cause: `readonly TRACES?: R2Bucket` gone (a TS2339 about a property that WAS in the
 * source) and `...traceRoutes` gone (17 tests passing 0, every one a 404 for a route plainly present).
 * JS is single-threaded, so two calls can interleave only at an `await` — and with none in this body the
 * whole read-match-write runs in ONE turn of the loop. Both edits therefore APPLY, in sequence, which is
 * the outcome to prefer. The other two shapes are honest and were rejected for a cost a caller pays: a
 * per-path lock closes the window by SERIALISING the calls (a second read after the first write, so both
 * still apply, one turn later), and a re-read-before-write refuses the second call outright — a turn spent
 * learning what could have been applied. Making only the WRITE synchronous is NOT one of the shapes: with
 * the read still awaited, both reads complete before either write lands and the edit is lost anyway
 * (measured — `deno test tests/repl_edit_test.ts` stays red).
 *
 * `async` STAYS, because the surface promises `await edit(path, old, new, { all? })` (`verbspecs.ts`),
 * and an `AsyncFunction` whose body returns before its first `await` is still an explicit, awaitable
 * Promise — which is why `require-await` is silenced rather than obeyed below. ADDING AN `await` ABOVE
 * THE WRITE RE-OPENS THE WINDOW: `tests/repl_edit_test.ts` forces the interleaving deterministically
 * and goes red when it comes back. What the fix does NOT cover is listed there too — another PROCESS on
 * the same path (a second repl), a human in an editor, and agent code that writes the file itself.
 */
// deno-lint-ignore require-await -- the body must await NOTHING: a read and a write with no await between them cannot interleave (tests/repl_edit_test.ts).
export async function edit(
  path: string,
  old: string,
  new_: string,
  opts: { all?: boolean } = {},
): Promise<number[]> {
  // Worse than `read`'s case: a wrong key here edits ONE occurrence when every one was asked for, and the
  // return value (the lines it changed) then reports partial success as success.
  onlyOptions("edit", opts, ["all"]);
  // Both arguments, and before the file is even read. `new_` especially: an array there did not throw at
  // all before this — `+` coerced it, so the write happened and the return value reported success.
  oneString("edit", "old", old);
  oneString("edit", "new", new_);
  const before = textOf(path, "edit");
  const n = old ? before.split(old).length - 1 : 0;
  if (!old) throw new Error(`edit(${JSON.stringify(path)}, old, new): \`old\` cannot be empty.`);
  if (n === 0) {
    throw new Error(
      `edit: no match in ${path}. The text to replace was not found — read the file and copy the ` +
        `exact bytes, including indentation.` + anchorHint(before, old),
    );
  }
  if (n > 1 && !opts.all) {
    throw new Error(
      `edit: ${n} matches in ${path}. Give the anchor more surrounding text so it is unique, or pass ` +
        `{all: true} to replace every one.`,
    );
  }
  // SPLICED, never String.replace. Its second argument is a REPLACEMENT PATTERN: dollar-ampersand is the
  // match, dollar-backtick is everything BEFORE it, dollar-1 a capture group. A payload is code, and code
  // contains dollars, so the verb used to corrupt exactly the edits it exists for. Measured 2026-09-24 by a
  // sub-agent writing a dollar-bearing section INTO the entry about payload traps: a file's own first two
  // lines were spliced into the text, edit returned a plausible line range as though it had worked, and
  // deno fmt then reflowed the wreckage — 75 lines lost, caught only by counting headings. Then it bit ME,
  // applying THIS fix: the replacement text names those patterns, so the old code expanded them and left an
  // unparseable file. {all: true} was always immune, because split/join takes no patterns — which is
  // precisely why this hid for so long.
  const at = before.indexOf(old);
  const after = opts.all
    ? before.split(old).join(new_)
    : before.slice(0, at) + new_ + before.slice(at + old.length);
  // The REAL path, checked for write — the read check in `textOf` does not imply the write grant.
  Deno.writeTextFileSync(realInScope(path, "edit", "write"), after);
  // Which lines moved: the first line that differs, through the last, in the file as it now stands.
  const a = before.split("\n"), b = after.split("\n");
  let lo = 0;
  while (lo < a.length && lo < b.length && a[lo] === b[lo]) lo++;
  let hi = b.length - 1;
  for (let i = a.length - 1; i > lo && hi > lo && a[i] === b[hi]; i--) hi--;
  return Array.from({ length: Math.max(0, hi - lo + 1) }, (_, i) => lo + 1 + i);
}
