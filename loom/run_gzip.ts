// A RUN FILE THAT HAS STOPPED CHANGING IS KEPT GZIPPED, AND ITS NAME SAYS SO: `trace_gzip.ts`'s rule, on disk.
//
// THE RULE IS THE STORE'S, NOT A SECOND ONE: a name whose last component ends `.gz` holds gzip, every other
// name holds the bytes loom wrote (`./trace_gzip.ts` `GZIP_SUFFIX`, `isGzipKey`). The store has used it since
// 2026-11-29; the run folder uses it from here. `history-3.jsonl` that has been compressed is
// `history-3.jsonl.gz` beside where it was, and nothing else about the tree changes.
//
// WHEN: AT THE MOMENT THE WRITER SAYS THE FILE IS FINAL, which loom already decides for upload and nowhere
// else. There is no age, no sweep and no liveness question, because the process that wrote the bytes is the
// one compressing them, at the point it knows it will write no more:
//
//   * a compaction ARCHIVE (`history-<n>.jsonl`) once its compaction is over and it has been offered to the
//     store — upload point 1 in `worker/agent.ts`. It is written whole and never appended to.
//   * every stream an agent folder holds — `trace/trace.jsonl`, `trace/usage.jsonl`, `repl/<name>/stdout`,
//     `mcp/<name>/stderr`, a shell worker's two streams — when the WORKER is released (`worker/worker.ts`
//     `release`): after `endOfRun` (upload point 2, the last write to the trace), after `dispose` (the repl
//     that wrote stdout is gone) and after the MCP servers it owned are closed. A sub-agent's files go when
//     IT ends, so a long session compresses as it goes rather than all at once at the quit.
//
// WHICH FILES: `loom/layout.ts` `AGENT_FILES`, the run folder's tree as data (`finalStreamsOf` walks it).
//
// WHAT IS NOT COMPRESSED, and why: `log/handoff.log` takes late lines after a stop (a compaction failure
// logged after `stop()`, `worker/output.ts` `LogSink.writeLine`), so its writer never declares it final;
// `meta.json`, `run.json` and `prompt/` are kilobytes and written at the session's close; `tmp/` is scratch,
// removed at a clean exit (`worker/rollout.ts` `#removeTmpDir`); `uploads/` are a person's files.
//
// ONLY INSIDE A RUN FOLDER (an ancestor holding `run.json`, `segments.ts` `runFolderOf`): a worker logging
// into a tool's or a test's own folder keeps its plain files, because nothing there promises a reader that
// knows the rule.
//
// EVERY READER OPENS EITHER FORM: `readRunFile(path)` reads `path`, and when it is not there, `path.gz`
// gunzipped. When BOTH exist, an APPEND stream (`isAppendStream`: usage, stdout, stderr) is the `.gz` THEN
// the plain file — the plain one is a late line or a restarted writer's continuation, or, when its bytes are
// the END of the gunzipped `.gz`, the leftover of a merge a crash interrupted, which is ignored
// (`isMergedLeftover`) — and a WHOLE file
// (a trace, an archive) is the plain one, which is the newer whole that its writer is replacing it with. A compaction summary keeps
// naming `.../root/trace/history-3.jsonl`, so a reader that follows it must use this, and `read()`,
// `search`, the file viewer, `segments.ts`, `acp/atif.ts` and `acp/backend.ts` do.
import { basename, dirname, join } from "@std/path";
import { AGENT_FILES, type AgentFile } from "./layout.ts";
import { GZIP_SUFFIX, isGzipBytes, isGzipKey } from "./trace_gzip.ts";

export { GZIP_SUFFIX, isGzipKey };

/** `bytes` gzipped by the platform's own `CompressionStream`; null where the platform has none. */
export async function gzipBytes(bytes: Uint8Array): Promise<Uint8Array<ArrayBuffer> | null> {
  if (typeof CompressionStream === "undefined") return null;
  const gz = await new Response(
    new Blob([bytes as unknown as BlobPart]).stream().pipeThrough(new CompressionStream("gzip")),
  ).arrayBuffer();
  return new Uint8Array(gz);
}

/** The bytes a gzip stream holds. Throws on bytes that are not gzip. */
export async function gunzipBytes(gz: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const plain = await new Response(
    new Blob([gz as unknown as BlobPart]).stream().pipeThrough(new DecompressionStream("gzip")),
  ).arrayBuffer();
  return new Uint8Array(plain);
}

/** What compressing one file did: its plain size, its stored size, and how long it took. */
export interface Compressed {
  /** The plain path, which no longer exists. */
  from: string;
  /** `from + ".gz"`. */
  to: string;
  bytes: number;
  storedBytes: number;
  ms: number;
  /** Where an earlier `.gz` that would not gunzip was kept (`<name>.corrupt-<stamp>.gz`), when there was one. */
  corrupt?: string;
  /** The plain file was the leftover of a merge that finished (`isMergedLeftover`): deleted, nothing written. */
  leftover?: true;
}

/** A pass that ran past its deadline: abandoned, its temp file removed, and the plain file left as it was. */
class OutOfBudget extends Error {}

/** The earlier `.gz` of an append stream would not gunzip to its end: kept aside, never dropped. */
class OlderUnreadable extends Error {}

/** `chunk`, all of it: `write` may take less than it was given. */
async function writeAll(f: Deno.FsFile, chunk: Uint8Array): Promise<void> {
  let off = 0;
  while (off < chunk.length) off += await f.write(chunk.subarray(off));
}

/**
 * FSYNC A DIRECTORY, so a rename in it survives a power loss and not only a process crash. Best effort: a
 * platform that cannot open a directory for syncing (Windows) still has the rename, which is atomic.
 */
function syncDir(dir: string): void {
  try {
    const d = Deno.openSync(dir, { read: true });
    try {
      d.syncSync();
    } finally {
      d.close();
    }
  } catch { /* cannot sync a directory here */ }
}

/** Each source's chunks in turn (a `.gz` gunzipped), counting the plain ones; `gzipInto`'s throws. */
async function* chunksOf(
  sources: { path: string; gunzip: boolean }[],
  deadline: number | undefined,
  count: { plain: number },
): AsyncGenerator<Uint8Array<ArrayBuffer>> {
  for (const s of sources) {
    const file = await Deno.open(s.path, { read: true });
    const stream: ReadableStream<Uint8Array> = s.gunzip
      ? file.readable.pipeThrough(new DecompressionStream("gzip"))
      : file.readable;
    try {
      for await (const c of stream) {
        if (deadline !== undefined && Date.now() > deadline) throw new OutOfBudget();
        if (!s.gunzip) count.plain += c.length;
        yield c as Uint8Array<ArrayBuffer>;
      }
    } catch (e) {
      if (s.gunzip && !(e instanceof OutOfBudget)) throw new OlderUnreadable(String(e));
      throw e;
    }
  }
}

/**
 * ONE STREAMING PASS: each source in turn (a `.gz` gunzipped on the way) → `CompressionStream` → `tmp`, which
 * is fsynced and closed before this returns. Nothing is held whole in memory: a chunk at a time, so a 500 MB
 * trace costs what one chunk costs. Throws `OutOfBudget` past `deadline`, `OlderUnreadable` when a gunzipped
 * source fails.
 */
async function gzipInto(
  tmp: string,
  sources: { path: string; gunzip: boolean }[],
  deadline: number | undefined,
): Promise<{ plain: number; stored: number }> {
  let stored = 0;
  const count = { plain: 0 };
  const f = await Deno.open(tmp, { write: true, createNew: true });
  try {
    const gz = ReadableStream.from(chunksOf(sources, deadline, count)).pipeThrough(
      new CompressionStream("gzip"),
    );
    for await (const c of gz) {
      await writeAll(f, c);
      stored += c.length;
    }
    f.syncSync();
  } finally {
    f.close();
  }
  return { plain: count.plain, stored };
}

/** The compact stamp (`sessions.ts` `stamp`), spelled here so this module imports nothing of the session. */
const nowStamp = () => new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "");

/**
 * COMPRESS ONE FINAL FILE: `path` becomes `path.gz`, and `path` is removed. Null when there was nothing to
 * do — no such file, not a regular file, an empty one (twenty bytes of gzip header for zero bytes of data
 * buys nothing), a name that already ends `.gz`, or a platform without `CompressionStream` — and null when
 * `deadline` passed mid-file: the temp file is removed and the plain file stays, readable, for the next
 * release of that name or `loom --doctor` to compress.
 *
 * STREAMED (file → `CompressionStream` → temp file), never read whole: one chunk in memory at a time.
 *
 * DURABLE BEFORE ANYTHING IS DELETED: the gzip is written to a temp name, fsynced and closed, RENAMED into
 * place, and the directory fsynced — and only then is the plain file removed. So a process crash at any
 * point leaves one whole form on disk, and so does a power loss (on a filesystem that honours fsync).
 *
 * `append`: when `path.gz` is already there — the same name finished before, by a writer that then came back
 * to it — an APPEND stream (a log, `usage.jsonl`) keeps both: the new `.gz` holds the old bytes, then the
 * new — except a plain file that is the LEFTOVER of a merge a crash interrupted after its rename
 * (`isMergedLeftover`), which is deleted (`leftover` in the result). A WHOLE file (`trace.jsonl`, an
 * archive) is replaced, which is what its writer did to it on disk; after the same crash both forms hold the
 * same bytes, so replacing is right there too.
 * An earlier `.gz` that will NOT gunzip is never dropped: it is renamed `<name>.corrupt-<stamp>.gz` beside it
 * (`corrupt` in the result), and the new `.gz` holds the new bytes.
 *
 * NOT GUARDED: a writer still holding the plain file OPEN. Every writer this is called for has closed its
 * file (`Worker.release` runs it after `dispose` and after the MCP sinks closed); a line a CLOSED `LogSink`
 * gets later finds no plain file and is counted in `droppedLines`.
 */
export async function compressFinal(
  path: string,
  opts: { append?: boolean; deadline?: number } = {},
): Promise<Compressed | null> {
  if (isGzipKey(path)) return null;
  if (typeof CompressionStream === "undefined") return null;
  const t0 = performance.now();
  let st: Deno.FileInfo;
  try {
    st = await Deno.lstat(path);
  } catch {
    return null;
  }
  if (!st.isFile || st.size === 0) return null;
  const dir = dirname(path);
  const to = path + GZIP_SUFFIX;
  const older = opts.append === true && await Deno.lstat(to).then((s) => s.isFile, () => false);
  // A LEFTOVER of a merge that finished (`isMergedLeftover`): a crash came between the rename below and the
  // delete. Its bytes are already the `.gz`'s end, so merging again would store them twice — delete it.
  if (older) {
    let leftover: boolean;
    try {
      leftover = await endsWithFile(to, path, st.size, opts.deadline);
    } catch (e) {
      if (e instanceof OutOfBudget) return null;
      throw e;
    }
    if (leftover) {
      await Deno.remove(path);
      syncDir(dir);
      return {
        from: path,
        to,
        bytes: 0,
        storedBytes: 0,
        ms: Math.round(performance.now() - t0),
        leftover: true,
      };
    }
  }
  const pass = async (withOlder: boolean) => {
    const tmp = join(dir, "." + crypto.randomUUID().slice(0, 8) + ".gz.tmp");
    // SINGLE WRITER: each stream is released once, by its own process; run folders are exclusive (claimed);
    // `loom --doctor` compresses only SEALED runs — so nothing else writes `path` or `to` during this merge.
    const sources = [
      ...(withOlder ? [{ path: to, gunzip: true }] : []),
      { path, gunzip: false },
    ];
    try {
      return { tmp, ...(await gzipInto(tmp, sources, opts.deadline)) };
    } catch (e) {
      await Deno.remove(tmp).catch(() => {});
      throw e;
    }
  };
  let corrupt: string | undefined;
  let r: { tmp: string; plain: number; stored: number };
  try {
    try {
      r = await pass(older);
    } catch (e) {
      if (!(e instanceof OlderUnreadable)) throw e;
      // KEPT ASIDE, NOT DROPPED: whatever of the old history is still recoverable is in this file.
      corrupt = join(dir, basename(path) + ".corrupt-" + nowStamp() + GZIP_SUFFIX);
      if (await Deno.lstat(corrupt).then(() => true, () => false)) {
        corrupt = corrupt.slice(0, -GZIP_SUFFIX.length) + "-" + crypto.randomUUID().slice(0, 4) +
          GZIP_SUFFIX;
      }
      await Deno.rename(to, corrupt);
      syncDir(dir);
      r = await pass(false);
    }
  } catch (e) {
    if (e instanceof OutOfBudget) return null;
    throw e;
  }
  try {
    await Deno.rename(r.tmp, to);
  } catch (e) {
    await Deno.remove(r.tmp).catch(() => {});
    throw e;
  }
  syncDir(dir);
  await Deno.remove(path);
  return {
    from: path,
    to,
    bytes: r.plain,
    storedBytes: r.stored,
    ms: Math.round(performance.now() - t0),
    ...(corrupt ? { corrupt } : {}),
  };
}

/**
 * AN APPEND STREAM, by its name: `usage.jsonl` and a process's `stdout`/`stderr` (`finalStreamsOf` has
 * where they sit). When both forms of one are on disk — a late line, or a worker restarted under the same
 * name, recreated the plain file beside the `.gz` — its content is the `.gz` THEN the plain file.
 */
export function isAppendStream(path: string): boolean {
  return APPEND_NAMES.has(basename(path));
}

/** Which form of a run file is on disk: the plain path when it is there, else `path.gz`; null for neither. */
export async function storedFormOf(path: string): Promise<{ path: string; gz: boolean } | null> {
  if (await isFileAt(path)) return { path, gz: false };
  if (await isFileAt(path + GZIP_SUFFIX)) return { path: path + GZIP_SUFFIX, gz: true };
  return null;
}

/** Is there a file at this path? The one question `storedFormOf` asks of both forms, and the one the
 * append-stream reader asks of the `.gz` beside a plain file. */
export async function isFileAt(path: string): Promise<boolean> {
  try {
    return (await Deno.stat(path)).isFile;
  } catch {
    return false;
  }
}

/**
 * IS `plain` THE LEFTOVER OF A MERGE THAT FINISHED? `compressFinal` writes `<name>.gz` (the older bytes,
 * then the plain file's), renames it into place, and only then deletes the plain file — so a crash between
 * the rename and the delete leaves a plain file whose bytes are exactly the END of the gunzipped `.gz`.
 * Read as `.gz`-then-plain, that content would be counted TWICE (usage double-billed). So a plain file
 * that equals the `.gz`'s tail is ignored by every reader, and the next release of that name or
 * `loom --doctor` deletes it (`compressFinal`). The cost of the rule: a genuine late tail that happens to
 * repeat the `.gz`'s last bytes exactly is read once rather than twice — a duplicated log line, never a
 * usage row, which carries its own timestamp. NOT "prefer the `.gz"": lines written after a release
 * legitimately live in the plain file, and they still read after it.
 */
export function isMergedLeftover(older: Uint8Array, plain: Uint8Array): boolean {
  if (plain.length === 0 || plain.length > older.length) return false;
  const off = older.length - plain.length;
  for (let i = 0; i < plain.length; i++) if (older[off + i] !== plain[i]) return false;
  return true;
}

/** An append stream's content from both forms: the `.gz`'s bytes, then the plain file's unless it is a leftover. */
export function appendedForm(older: Uint8Array, plain: Uint8Array): Uint8Array<ArrayBuffer> {
  if (isMergedLeftover(older, plain)) return older as Uint8Array<ArrayBuffer>;
  const both = new Uint8Array(older.length + plain.length);
  both.set(older);
  both.set(plain, older.length);
  return both;
}

/**
 * The streamed form of `isMergedLeftover`, for a file too big to hold whole: does `gzPath` gunzip to
 * bytes ending in `plainPath`'s `plainSize` bytes? The `.gz` is one member written by `CompressionStream`,
 * so its trailer's ISIZE is its length mod 2^32 — where the comparison starts — and the length actually
 * gunzipped is checked against it at the end, so a wrong guess answers false, never a false true. False
 * for a `.gz` that will not gunzip (the merge handles that); `OutOfBudget` past `deadline`.
 */
async function endsWithFile(
  gzPath: string,
  plainPath: string,
  plainSize: number,
  deadline: number | undefined,
): Promise<boolean> {
  const gz = await Deno.open(gzPath, { read: true });
  let isize: number;
  try {
    const size = (await gz.stat()).size;
    if (size < 18) return false;
    const tail = new Uint8Array(4);
    await gz.seek(size - 4, Deno.SeekMode.Start);
    let got = 0;
    while (got < 4) {
      const n = await gz.read(tail.subarray(got));
      if (n === null) return false;
      got += n;
    }
    isize = new DataView(tail.buffer).getUint32(0, true);
  } finally {
    gz.close();
  }
  if (plainSize > isize) return false; // (a >4 GiB .gz answers false here at worst: merged, as before)
  const start = isize - plainSize;
  const plain = await Deno.open(plainPath, { read: true });
  try {
    let pos = 0;
    const buf = new Uint8Array(64 * 1024);
    let have = 0; // bytes of buf[0, have) read from plain and not yet compared
    let used = 0;
    const file = await Deno.open(gzPath, { read: true });
    const stream = file.readable.pipeThrough(new DecompressionStream("gzip"));
    try {
      for await (const c of stream) {
        if (deadline !== undefined && Date.now() > deadline) throw new OutOfBudget();
        let i = Math.max(0, start - pos);
        while (i < c.length) {
          if (used === have) {
            const n = await plain.read(buf);
            if (n === null) return false; // the .gz goes on past the plain file's end
            have = n;
            used = 0;
          }
          const k = Math.min(c.length - i, have - used);
          for (let j = 0; j < k; j++) if (c[i + j] !== buf[used + j]) return false;
          i += k;
          used += k;
        }
        pos += c.length;
      }
    } catch (e) {
      if (e instanceof OutOfBudget) throw e;
      return false;
    }
    return pos === isize && used === have && (await plain.read(buf)) === null;
  } finally {
    plain.close();
  }
}

/**
 * A RUN FILE'S BYTES, whichever form it is in: `path`, else `path.gz` gunzipped — and for an append stream
 * with both forms on disk, the `.gz` then `path` (`isAppendStream`). A path that is itself a
 * `.gz` holding gzip is gunzipped too, so a listing's name can be read as well as the name a summary quotes.
 * Throws `Deno.errors.NotFound` naming `path` when neither form is there.
 */
export async function readRunFile(path: string): Promise<Uint8Array<ArrayBuffer>> {
  try {
    const bytes = await Deno.readFile(path);
    if (isGzipKey(path)) return isGzipBytes(bytes) ? await gunzipBytes(bytes) : bytes;
    // BOTH FORMS OF AN APPEND STREAM: the older bytes are in the `.gz`, so they come first — unless the
    // plain file is the LEFTOVER of a merge that finished (`appendedForm`). One that will not gunzip is left
    // out rather than hiding the plain bytes too.
    if (isAppendStream(path)) {
      const older = await Deno.readFile(path + GZIP_SUFFIX).then(gunzipBytes, () => null);
      if (older) return appendedForm(older, bytes);
    }
    // A WHOLE file with both forms reads as the plain one. A crash between the rename and the delete
    // leaves the SAME bytes in both, so that is right then too; otherwise the plain one is the newer whole.
    return bytes;
  } catch (e) {
    if (!(e instanceof Deno.errors.NotFound) || isGzipKey(path)) throw e;
  }
  try {
    return await gunzipBytes(await Deno.readFile(path + GZIP_SUFFIX));
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) {
      throw new Deno.errors.NotFound(`no such file: ${path} (nor ${path + GZIP_SUFFIX})`);
    }
    throw e;
  }
}

/**
 * THE BYTES A RUN FILE HOLDS AT `[start, end)` AND NOT THE REST OF IT.
 *
 * A SEGMENT'S RANGE IS WHAT WAS STORED, SO IT IS WHAT PROVING ONE READS: `readRunFile` hands back the whole
 * file, and `verifyAccount` re-read one per segment it held - a 3.1 GB session tree, read whole a second
 * time. A PLAIN FILE IS SEEKED AND READ FOR THE RANGE (`plainRange`), which is the whole of the saving; a
 * gzipped one cannot be seeked and is still read whole, as it was. Fewer bytes than asked for mean the file
 * ends inside the range, and `start + bytes.length` is its length then.
 *
 * THE NAME IS ALWAYS A SEGMENT'S - `parseSegmentPath` admits `trace.jsonl` and `history-N.jsonl` and nothing
 * else - so the form is `storedFormOf`'s answer and nothing beside it: a segment is never named `.gz`, and an
 * append stream (`isAppendStream`: `usage.jsonl`, `stdout`, `stderr`) is never a segment.
 */
export async function readRunRange(
  path: string,
  start: number,
  end: number,
): Promise<Uint8Array<ArrayBuffer>> {
  if (end <= start) return new Uint8Array(0);
  const form = await storedFormOf(path);
  if (form === null) {
    throw new Deno.errors.NotFound("no such file: " + path + " (nor " + path + GZIP_SUFFIX + ")");
  }
  // A GZIP CANNOT BE SEEKED: read whole and the range cut out of it, as it was before this reader.
  if (form.gz) {
    const all = await readRunFile(form.path);
    return all.subarray(Math.min(start, all.length), Math.min(end, all.length));
  }
  return await plainRange(form.path, start, end);
}

/** `[start, end)` of a plain file, read in place. The range is clamped to the file, so a corrupt `end`
 * asks for the bytes the file has rather than allocating from the account's own number. */
async function plainRange(
  path: string,
  start: number,
  end: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const size = (await Deno.stat(path)).size;
  const from = Math.min(start, size);
  const want = Math.min(end, size) - from;
  if (want <= 0) return new Uint8Array(0);
  const buf = new Uint8Array(want);
  const file = await Deno.open(path, { read: true });
  try {
    await file.seek(from, Deno.SeekMode.Start);
    let got = 0;
    while (got < want) {
      const n = await file.read(buf.subarray(got));
      if (n === null || n === 0) break;
      got += n;
    }
    return got === want ? buf : buf.subarray(0, got);
  } finally {
    file.close();
  }
}

/** `readRunFile`, decoded as UTF-8. */
export async function readRunText(path: string): Promise<string> {
  return new TextDecoder().decode(await readRunFile(path));
}

/** Does `name` match a declared file's name? */
const named = (f: AgentFile, name: string) =>
  typeof f.name === "string" ? f.name === name : f.name.test(name);

/** The declared files whose writer finishes them — every `AGENT_FILES` entry not `kept` plain. */
const COMPRESSED = AGENT_FILES.filter((f) => typeof f.final === "string");

/** The names of the declared APPEND streams (usage, stdout, stderr), which is what `isAppendStream` asks. */
const APPEND_NAMES = new Set(
  AGENT_FILES.filter((f) => f.final === "append").map((f) => f.name).filter((n) =>
    typeof n === "string"
  ),
);

/**
 * THE STREAMS OF ONE AGENT FOLDER THAT ARE FINAL WHEN ITS WORKER IS RELEASED, each with whether it is an
 * append stream: every file on disk that `loom/layout.ts` `AGENT_FILES` declares and does not keep plain,
 * so a stream declared there is compressed without a second list here. Folder by folder in declaration
 * order, each folder's files sorted. Its OWN files only: `agents/`, `compact/` and `worker/` hold other
 * workers, which compress their own when they end.
 */
export function finalStreamsOf(agentDir: string): { path: string; append: boolean }[] {
  const entries = (dir: string, dirsWanted: boolean): string[] => {
    try {
      return [...Deno.readDirSync(dir)].filter((e) => dirsWanted ? e.isDirectory : e.isFile)
        .map((e) => e.name).sort();
    } catch {
      return [];
    }
  };
  // Each declared folder pattern (`["repl", "*"]`), expanded against the disk to the folders it names.
  const expand = (segs: readonly string[]): string[] => {
    let dirs = [agentDir];
    for (const s of segs) {
      dirs = dirs.flatMap((d) =>
        s === "*" ? entries(d, true).map((c) => join(d, c)) : [join(d, s)]
      );
    }
    return dirs;
  };
  const out: { path: string; append: boolean }[] = [];
  const patterns = [...new Set(COMPRESSED.map((f) => f.dir.join("/")))];
  for (const pattern of patterns) {
    const decls = COMPRESSED.filter((f) => f.dir.join("/") === pattern);
    for (const dir of expand(decls[0].dir)) {
      const names = entries(dir, false);
      for (const f of decls) {
        for (const name of names.filter((n) => named(f, n))) {
          out.push({ path: join(dir, name), append: f.final === "append" });
        }
      }
    }
  }
  return out;
}

/** Is `path` inside a run folder — an ancestor, or itself, holding `run.json`? */
export function inRunFolder(path: string): boolean {
  let dir = path;
  for (;;) {
    try {
      if (Deno.statSync(join(dir, "run.json")).isFile) return true;
    } catch { /* not this one */ }
    const up = dirname(dir);
    if (up === dir) return false;
    dir = up;
  }
}

/**
 * HOW LONG ONE RELEASE MAY SPEND COMPRESSING. Measured at ~49 MB/s, so this is ~250 MB: every ordinary
 * folder finishes far inside it (the largest root folder measured, 20 MB, took 0.5 s), and a pathological
 * one cannot hold a quit open for minutes. What it did not reach stays plain and readable.
 */
export const COMPRESS_BUDGET_MS = 5_000;

/**
 * COMPRESS EVERY FINAL STREAM OF ONE AGENT FOLDER (`finalStreamsOf`), one at a time, streamed — a quit
 * compresses the root's. Within `budgetMs` (default `COMPRESS_BUDGET_MS`): a file the budget runs out in is
 * abandoned whole (its temp file removed) and every file after it is not started, so they all stay PLAIN, for
 * the next release of that name or `loom --doctor` (which offers to compress what a sealed run left plain).
 * Never throws: a file that could not be compressed stays as it was, which every reader can still open.
 */
export async function compressAgentFolder(
  agentDir: string,
  opts: { budgetMs?: number } = {},
): Promise<Compressed[]> {
  if (!inRunFolder(agentDir)) return [];
  return await compressAll(finalStreamsOf(agentDir), opts);
}

/** `compressFinal` over `streams` in order, within one budget; what it compressed. Never throws. */
export async function compressAll(
  streams: { path: string; append: boolean }[],
  opts: { budgetMs?: number } = {},
): Promise<Compressed[]> {
  const deadline = Date.now() + (opts.budgetMs ?? COMPRESS_BUDGET_MS);
  const done: Compressed[] = [];
  for (const s of streams) {
    if (Date.now() > deadline) break;
    try {
      const c = await compressFinal(s.path, { append: s.append, deadline });
      if (c) done.push(c);
    } catch { /* left plain: still readable */ }
  }
  return done;
}
