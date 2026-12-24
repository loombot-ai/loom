// OutputBuffer + LogSink — a worker's output on the way to context.
// See loom-hq/docs/object-design.md §2.
//
// "output" is the content stream (a returned value, an error, an agent's own words); "stdout" is
// reserved for the OS stream carrying the harness<->repl protocol. One buffer class: the only
// difference between transparent and opaque is WHO DRAINS which buffer, so a buffer never knows where
// its contents go.
import { dirname, join } from "@std/path";
import { NOT_MY_OUTPUT } from "../layout.ts";
import type { ContentBlock } from "./types.ts";

const enc = new TextEncoder();
const bytesOf = (s: string) => enc.encode(s).length;

/**
 * Split into pieces of at most `max` BYTES, never mid-character.
 *
 * Iterating with `for…of` walks code POINTS, so a surrogate pair is never cut in half — slicing by
 * `.length` would produce a lone surrogate and a mojibake preview. Counted in bytes rather than
 * characters because the budget is a context budget: 4096 CJK characters is ~12 KB.
 */
function chunked(line: string, max: number): string[] {
  if (bytesOf(line) <= max) return [line]; // the overwhelmingly common case, allocating nothing
  const out: string[] = [];
  let cur = "", n = 0;
  for (const ch of line) {
    const w = bytesOf(ch);
    if (n + w > max && cur) {
      out.push(cur);
      cur = "";
      n = 0;
    }
    cur += ch;
    n += w;
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * Per-payload context budget, INCLUDING the truncation notice — head and tail are shares of this one
 * number, not two budgets each worth it.
 *
 * 8 KiB, doubled from 4 KiB when the cap was made to mean what it says. Head+tail were each capped at
 * the full value, so a large payload delivered ~8,243 bytes at the 4 KiB setting; fixing that without
 * moving the default would have HALVED what every existing caller actually received, which is a
 * behaviour change dressed as a bug fix. 8 KiB keeps the delivered budget where it has been all along
 * (~2,000 tokens) and makes the cap honest at the same time.
 */
export const DEFAULT_MAX_INLINE_BYTES = 8 * 1024;
export const DEFAULT_MAX_INLINE_IMAGES = 4;

/**
 * Where a log lives says WHO OWNS IT: every path in a run folder comes from `loom/layout.ts`, which
 * holds the tree and the reasoning. This file only writes into the folders that module hands out.
 *
 * So `describe()` advertises ONE folder per worker instead of a path per artifact — a new artifact kind
 * needs no new field and there is no field to pick wrong. It replaced `logPath(dir, id)` =
 * `<dir>/<id>.log`, which advertised `w-2.log` while that worker's repl output went to
 * `w-2-default.log` — a different file, named by a convention the reader had to already know. Measured:
 * an EMPTY `w-2.log` was read as "the subagent has hung" while 227 KB of its progress sat in a file
 * nothing advertised.
 *
 * A folder SURVIVES its worker's `stopWorker()`: the record goes, the evidence stays, and the evidence is
 * exactly why you would look.
 */
/**
 * Bytes this worker has written, for `describe().logBytes` — the cheap "is it doing anything".
 *
 * Recursive over its own folder but SKIPPING nested worker folders, because those are separate
 * `describe()` entries with their own number: counting a child's output in its parent's total
 * would report the same bytes at every level of the tree and make a parked parent look busy.
 */
export function logBytesOf(dir: string): number {
  let n = 0;
  let entries: Deno.DirEntry[];
  try {
    entries = [...Deno.readDirSync(dir)];
  } catch {
    return 0; // not created yet, or gone
  }
  for (const e of entries) {
    if (e.isDirectory) {
      if (NOT_MY_OUTPUT.includes(e.name)) continue; // someone else's folder, or not log output at all
      n += logBytesOf(join(dir, e.name));
      continue;
    }
    try {
      n += Deno.statSync(join(dir, e.name)).size;
    } catch { /* raced with a delete */ }
  }
  return n;
}

/** Append-only log file: every complete line, whether or not it reaches context. */
export class LogSink {
  #file?: Deno.FsFile;

  // ponytail: unbounded. Rotation is a disk guard for many parallel rollouts
  // (loom-design §10) and we run one; add it when that lands — and settle then how
  // it squares with spill paths, which must not dangle.
  constructor(readonly path: string) {
    // Create it EMPTY, now, rather than on the first line. The path is advertised by
    // `help(workers)` and `repl_list()` as "read this to see what is happening", and the fd was
    // opened lazily — so a worker that had not yet written a line advertised a path that did not
    // exist. Measured: a subagent 20 minutes and 40 turns into real work reported
    // `logPath: …/w-2.log` with `logBytes: 0` and nothing on disk, because an agent's own log only
    // gets lines for compaction and spills. Whoever followed that path to answer "is it stuck" got
    // `No such file or directory` and had to guess. An empty file is the honest answer to that
    // question; a missing one looks like the worker is broken.
    try {
      // The DIRECTORY too, and before the open: a sink's folder is nested now
      // (`<agent>/log/handoff.log`), and the catch below is deliberately silent — so a missing parent
      // was not a failure, it was an empty log nobody could explain.
      //
      // NOT the same guard as `writeLine`'s, which covers the folder disappearing LATER (a removed
      // worktree, a deleted temp dir). This one is what makes the advertised path exist at all, on the
      // spot, which is the promise the eager open below is here to keep.
      Deno.mkdirSync(dirname(path), { recursive: true });
      Deno.openSync(path, { create: true, append: true, write: true }).close();
    } catch {
      // Unwritable dir: writeLine will surface it. Never fail construction over a log.
    }
  }

  /**
   * Append one line, and NEVER let that kill the process.
   *
   * A log write is diagnostics. Losing a line is a cost; taking the run down is a defect — and it did, on
   * 2026-09-22, three times before I read the log instead of the count. `compact_test.ts` failed with an
   * UNCAUGHT `NotFound` from this line and cancelled the four tests after it: a compaction fork's log write
   * landed after the test had removed its temp directory, so the parent directory of `path` was gone. The
   * write came from a dangling promise, so nothing could catch it and the whole test FILE died.
   *
   * Two changes, because the two failures are different:
   *
   * 1. `create: true` creates the FILE, never the DIRECTORY. So a sink whose directory does not exist — a
   *    fork's folder under a workdir that has since been removed — throws on every line. `mkdirSync` with
   *    `recursive` fixes the ordinary case where the folder was simply never made.
   * 2. Anything still thrown is DROPPED, once, with a counter. In production this is reachable without any
   *    test harness: `git worktree remove` on a tree an agent is still writing into, a full disk, a revoked
   *    permission. None of those is a reason to lose the run.
   *
   * The counter exists so a silent drop is not invisible: `droppedLines` is the honest answer to "why is
   * this log short", and a test asserts it rather than asserting the absence of a crash.
   */
  writeLine(line: string): void {
    // CLOSED is not "not yet opened". Lines do arrive after `close()` — a shell worker's pipes outliving
    // its drain grace, a compaction failure logged after `stop()` — and reopening for them leaked one fd
    // per sink that nothing would ever close, and `mkdir -p`'d a REMOVED folder (a torn-down temp dir, a
    // removed worktree) back into existence to hold one line. So a late line is appended through a
    // one-shot handle, into a file that still exists, or dropped and counted.
    if (this.#closed) {
      try {
        const f = Deno.openSync(this.path, { append: true, write: true });
        try {
          f.writeSync(enc.encode(line + "\n"));
        } finally {
          f.close();
        }
      } catch {
        this.droppedLines++;
      }
      return;
    }
    try {
      if (!this.#file) {
        try {
          Deno.mkdirSync(dirname(this.path), { recursive: true });
        } catch {
          // Already there, or not creatable — the open below decides which, and it is allowed to fail.
        }
        this.#file = Deno.openSync(this.path, { create: true, append: true, write: true });
      }
      this.#file.writeSync(enc.encode(line + "\n"));
    } catch {
      // The fd may be the thing that went bad (a removed directory invalidates it on some platforms), so
      // forget it: the next line reopens, which is how a sink recovers if the directory comes back.
      this.#file = undefined;
      this.droppedLines++;
    }
  }

  /** Lines this sink could not write. Never resets; read it when a log looks short. */
  droppedLines = 0;

  #closed = false;

  close(): void {
    this.#closed = true;
    this.#file?.close();
    this.#file = undefined;
  }
}

/**
 * Holds output between handoffs, bounded: the first `cap` bytes (head, frozen once
 * full) plus a rolling tail of the most recent `cap` bytes. Everything in between
 * is on disk already, written line by line as it arrives — so a worker that prints
 * a gigabyte costs ~2*cap of memory, not a gigabyte.
 */
export class OutputBuffer {
  #head: string[] = [];
  #headBytes = 0;
  #tail: string[] = [];
  #tailBytes = 0;
  #images: ContentBlock[] = [];
  #dropped: string[] = []; // paths of images we declined to inline
  /** The harness notices written since the last flush — see `notice`. */
  #notices: string[] = [];
  #bytes = 0;
  #lines = 0;
  /**
   * Bytes the rolling tail has DISCARDED — the only honest test for "was anything lost".
   *
   * `#tail.length > 0` was used for it and is a different question: the tail is where a chunk goes
   * once the head is full, so a payload between `#cap` and `2 * #cap` sat in head+tail COMPLETE and
   * still carried a truncation notice. Measured with `#cap` 4096: 5,000 bytes in, all 5,000 delivered
   * across two chunks, marker in the middle claiming loss. That sends the reader to a log file to
   * recover text already in front of them, and teaches them to distrust a marker that is usually
   * right — worse than either the notice or the truncation alone.
   */
  #discarded = 0;

  #cap: number;
  /**
   * The cap SPLIT across the two ends, because the cap is a promise about how much
   * context one payload can cost and head+tail must therefore fit inside it TOGETHER.
   *
   * They were each capped at the full `#cap`, so the setting named half of what it delivered: at the 4096
   * default a large payload returned 8,243 bytes. Not a rounding error — a caller sizing a context
   * budget from the setting was wrong by 2x. `tui.tsx` documents the same 8 KiB today (`maxInlineBytes`,
   * the number `DEFAULT_MAX_INLINE_BYTES` above sets), because the two moved together.
   *
   * Head takes the larger share: it holds the start of the value, which is where a JSON object says
   * what it is, and where a stack trace names the error. The tail exists because the OUTCOME is
   * usually last, which needs less room than the shape.
   */
  #headCap: number;
  #tailCap: number;
  #maxImages: number;

  constructor(readonly logs?: LogSink, cap?: number, maxImages?: number) {
    this.#cap = cap ?? DEFAULT_MAX_INLINE_BYTES;
    // The MARKER is charged to the budget too, so the delivered payload is <= cap including the notice
    // — otherwise the honest fix would still overshoot the number the cap names, by the length of the
    // sentence announcing it.
    const reserve = Math.min(96, Math.floor(this.#cap / 4));
    this.#tailCap = Math.max(1, Math.floor((this.#cap - reserve) * 0.4));
    this.#headCap = Math.max(1, this.#cap - reserve - this.#tailCap);
    this.#maxImages = maxImages ?? DEFAULT_MAX_INLINE_IMAGES;
  }

  /**
   * ONE complete payload, capped and logged — the non-streaming use, named instead of improvised.
   *
   * `Repl.#capped` was building a throwaway instance at the call site, which worked and read like a
   * workaround. It is not one: an exec's returned value is a whole payload that happens to want the
   * same head+tail treatment, and per-payload accounting is CORRECT for it (a value is one thing, not
   * a stream shared with whatever else the repl is saying).
   *
   * Deliberately NOT a shared pure function over the full text, which is what I first offered Xiaohu
   * and then could not build honestly: the streaming case accumulates head and tail incrementally so a
   * worker printing a gigabyte costs ~2*cap of memory rather than a gigabyte. A function taking the
   * whole string cannot serve that, so "collapse them" would have meant either duplicating the
   * head/tail logic or making the streaming case allocate everything. A named constructor is the
   * honest version of the cleanup.
   */
  static one(text: string, logs?: LogSink, cap?: number, maxImages?: number): ContentBlock[] {
    const buf = new OutputBuffer(logs, cap, maxImages);
    buf.write({ type: "text", text });
    return buf.flush().blocks;
  }

  /**
   * A HARNESS notice: written like any text, so whoever reads the handoff still reads it, and ALSO recorded
   * as one, so a front end can tell loom's voice from the agent's by a field rather than by a line starting
   * `[loom]`. That test was `cli/mod.ts`'s, and it dimmed any line of an agent's own reply that happened to
   * begin with the prefix (`../provenance.ts`).
   */
  notice(text: string): void {
    this.#notices.push(text.replace(/\n+$/, ""));
    this.write({ type: "text", text });
  }

  write(b: ContentBlock): void {
    // A DOCUMENT rides the same cap as an image, and for the same reasons: both are large binary payload
    // the model reads, and both need "declined to inline, so name the path" rather than silent loss.
    if (b.type === "image" || b.type === "document") {
      if (this.#images.length < this.#maxImages) this.#images.push(b);
      else this.#dropped.push(b.path ?? "<unnamed>");
      return;
    }
    // Every write is a COMPLETE payload, so a fragment without a trailing newline is a line like any
    // other: holding it for a newline could only lose the last line of something already finished.
    const parts = b.text.split("\n");
    if (parts.at(-1) === "") parts.pop(); // trailing newline: not an extra empty line
    for (const line of parts) this.#line(line);
  }

  /**
   * One line: whole to the LOG, then in cap-sized pieces to the preview buffer.
   *
   * The chunking is not decoration — without it `maxInlineBytes` did not bound a single long line at
   * all. The rolling tail keeps `#tail.length > 1`, so one line longer than the cap was never trimmed:
   * it went to the tail, stayed there alone, and the "preview" was the entire line. Measured before the
   * fix: `--max-inline-bytes 200` and `return { data: 'y'.repeat(20000) }` produced a **20,244 byte**
   * tool result — with the truncation marker printed above it, which is worse than silent.
   *
   * It survived because `notify` rendered with `Deno.inspect`, which breaks long output across lines.
   * A returned value is **JSON**, which is one line by construction, so the value contract turned the
   * rare case into the default one.
   *
   * The log gets the line whole: chunking is a preview concern, and a log with a 20 KB JSON split
   * across six lines is a log you cannot grep.
   */
  #line(line: string): void {
    this.logs?.writeLine(line);
    this.#lines++;
    this.#bytes += bytesOf(line) + 1;
    // Later pieces are sized to the HEAD's share, minus 1 for the newline a line's last piece carries. At exactly the
    // budget a chunk is one byte too big to fit, so the head stayed EMPTY and the preview was
    // marker-then-tail — the start of the value, where a JSON object says what it is, never survived.
    // A LINE'S PIECES ARE ONE LINE: only the last carries the newline, so `flush` puts back exactly what
    // was written. A newline between pieces would land INSIDE any value longer than the head's share, and a
    // returned JSON string would no longer parse. The first piece takes what room the head has LEFT, so a
    // payload under the cap fills the head and then the tail, and arrives whole.
    const size = Math.max(1, this.#headCap - 1);
    const room = this.#tail.length ? 0 : this.#headCap - this.#headBytes - 1;
    const first = room > 0 ? chunked(line, room)[0] : "";
    const pieces = first === line ? [line] : [
      ...(first ? [first] : []),
      ...chunked(line.slice(first.length), size),
    ];
    pieces.forEach((piece, i) => this.#buffer(i === pieces.length - 1 ? piece + "\n" : piece));
  }

  #buffer(s: string): void {
    const n = bytesOf(s);
    // The head CLOSES once the tail has begun: a later entry that still fit would jump ahead of the tail.
    if (!this.#tail.length && this.#headBytes + n <= this.#headCap) {
      this.#head.push(s);
      this.#headBytes += n;
      return;
    }
    this.#tail.push(s);
    this.#tailBytes += n;
    // Trim to fit by BYTES, shaving the oldest entry rather than dropping it whole. Dropping whole
    // made delivery non-monotonic: at `#cap` 4096, 8,190 bytes came back complete while 8,300 came
    // back as 4,205 — one byte more input, half the preview gone, because a 4,095-byte chunk left in
    // one piece. The reader cannot tell those two cases apart, and the bigger payload looked emptier.
    while (this.#tailBytes > this.#tailCap) {
      const need = this.#tailBytes - this.#tailCap;
      const oldest = this.#tail[0];
      const whole = bytesOf(oldest);
      if (whole <= need || this.#tail.length === 1 && whole <= need) {
        this.#tail.shift();
        this.#tailBytes -= whole;
        this.#discarded += whole;
        continue;
      }
      // Shave `need` bytes off the front, walking code POINTS so a surrogate pair is never split.
      let dropped = 0, i = 0;
      for (const ch of oldest) {
        if (dropped >= need) break;
        dropped += bytesOf(ch);
        i += ch.length;
      }
      this.#tail[0] = oldest.slice(i);
      this.#tailBytes -= dropped;
      this.#discarded += dropped;
      if (dropped === 0) break; // nothing shaveable: stop rather than spin
    }
  }

  /**
   * Take the payload and reset. A flush is **just blocks**: the truncation notice lives IN
   * the text (see `#marker`), so no receiver re-renders it — an earlier version returned
   * truncated/bytes/lines/path too and every reader appended a second notice saying what
   * the marker already said, costing the agent context twice. The CALLER routes it (an exec reply, or a handoff
   * message to the parent) — that routing is the whole transparent/opaque choice.
   *
   * Preview is head + tail, never head alone: the result or the stack trace is
   * usually at the end. An empty buffer yields empty blocks, so a handoff with
   * nothing to say carries nothing.
   */
  flush(): { blocks: ContentBlock[]; notices?: string[] } {
    // Loss, not spill: bytes actually dropped, so a complete head+tail preview says nothing.
    const truncated = this.#discarded > 0;
    const blocks: ContentBlock[] = [];
    // The TAIL IS ALWAYS EMITTED: a tail conditional on `truncated` would silently drop a complete
    // second chunk.
    const head = this.#head.join("");
    const cut = truncated ? (head && !head.endsWith("\n") ? "\n" : "") + this.#marker() + "\n" : "";
    // Every entry that ends a line carries its newline; the payload's own last one is not part of it.
    const text = (head + cut + this.#tail.join("")).replace(/\n$/, "");
    if (text) blocks.push({ type: "text", text });
    blocks.push(...this.#images);
    const notices = [...this.#notices];
    if (this.#dropped.length) {
      const text =
        `[loom] ${this.#dropped.length} image(s) not inlined; read() them a few at a time: ${
          this.#dropped.join(" ")
        }`;
      blocks.push({ type: "text", text });
      notices.push(text);
    }
    // `notices` only when there are any, so the common flush is still just blocks.
    const out = notices.length ? { blocks, notices } : { blocks };
    this.#notices = [];
    this.#head = [];
    this.#headBytes = 0;
    this.#tail = [];
    this.#tailBytes = 0;
    this.#discarded = 0;
    this.#images = [];
    this.#dropped = [];
    this.#bytes = 0;
    this.#lines = 0;
    return out;
  }

  #marker(): string {
    // Actionable, because this string is the ONLY truncation notice anyone gets.
    const where = this.logs ? ` — read the rest from ${this.logs.path} with code` : "";
    return `… [output truncated: ${this.#lines} lines, ${this.#bytes} B total${where}] …`;
  }
}
