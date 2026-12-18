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
// gunzipped. The PLAIN file wins when both exist — a writer that came back to a name it had finished
// (a sub-agent restarted under the same name) is writing the newer bytes. A compaction summary keeps
// naming `.../root/trace/history-3.jsonl`, so a reader that follows it must use this, and `read()`,
// `search`, the file viewer, `segments.ts`, `acp/atif.ts` and `acp/backend.ts` do.
import { dirname, join } from "@std/path";
import { TRACE_FILE, USAGE_FILE } from "./layout.ts";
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
}

/**
 * COMPRESS ONE FINAL FILE: `path` becomes `path.gz`, and `path` is removed. Null when there was nothing to
 * do — no such file, not a regular file, an empty one (twenty bytes of gzip header for zero bytes of data
 * buys nothing), a name that already ends `.gz`, or a platform without `CompressionStream`.
 *
 * ATOMIC FOR A READER: the gzip is written to a temp name and RENAMED into place before the plain file is
 * removed, so at every instant one of the two forms is whole on disk.
 *
 * `append`: when `path.gz` is already there — the same name finished before, by a writer that then came back
 * to it — an APPEND stream (a log, `usage.jsonl`) keeps both: the new `.gz` holds the old bytes, then the
 * new. A WHOLE file (`trace.jsonl`, an archive) is replaced, which is what its writer did to it on disk.
 */
export async function compressFinal(
  path: string,
  opts: { append?: boolean } = {},
): Promise<Compressed | null> {
  if (isGzipKey(path)) return null;
  const t0 = performance.now();
  let st: Deno.FileInfo;
  try {
    st = await Deno.lstat(path);
  } catch {
    return null;
  }
  if (!st.isFile || st.size === 0) return null;
  let bytes = await Deno.readFile(path);
  const plainBytes = bytes.length;
  const to = path + GZIP_SUFFIX;
  if (opts.append) {
    try {
      const before = await gunzipBytes(await Deno.readFile(to));
      const both = new Uint8Array(before.length + bytes.length);
      both.set(before);
      both.set(bytes, before.length);
      bytes = both;
    } catch { /* no earlier form, or one that does not gunzip: the new bytes alone */ }
  }
  const gz = await gzipBytes(bytes);
  if (gz === null) return null;
  const tmp = join(dirname(path), "." + crypto.randomUUID().slice(0, 8) + ".gz.tmp");
  try {
    await Deno.writeFile(tmp, gz);
    await Deno.rename(tmp, to);
  } catch (e) {
    try {
      await Deno.remove(tmp);
    } catch { /* never written */ }
    throw e;
  }
  await Deno.remove(path);
  return {
    from: path,
    to,
    bytes: plainBytes,
    storedBytes: gz.length,
    ms: Math.round(performance.now() - t0),
  };
}

/** Which form of a run file is on disk: the plain path when it is there, else `path.gz`; null for neither. */
export async function storedFormOf(path: string): Promise<{ path: string; gz: boolean } | null> {
  for (const [p, gz] of [[path, false], [path + GZIP_SUFFIX, true]] as const) {
    try {
      if ((await Deno.stat(p)).isFile) return { path: p, gz };
    } catch { /* not this form */ }
  }
  return null;
}

/**
 * A RUN FILE'S BYTES, whichever form it is in: `path`, else `path.gz` gunzipped. A path that is itself a
 * `.gz` holding gzip is gunzipped too, so a listing's name can be read as well as the name a summary quotes.
 * Throws `Deno.errors.NotFound` naming `path` when neither form is there.
 */
export async function readRunFile(path: string): Promise<Uint8Array<ArrayBuffer>> {
  try {
    const bytes = await Deno.readFile(path);
    return isGzipKey(path) && isGzipBytes(bytes) ? await gunzipBytes(bytes) : bytes;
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

/** `readRunFile`, decoded as UTF-8. */
export async function readRunText(path: string): Promise<string> {
  return new TextDecoder().decode(await readRunFile(path));
}

/** A process's two streams, as a repl (`repl/<name>/`) and a shell worker (`worker/<name>/`) name their files. */
const STREAMS = ["stdout", "stderr"] as const;

/**
 * THE STREAMS OF ONE AGENT FOLDER THAT ARE FINAL WHEN ITS WORKER IS RELEASED (`loom/layout.ts` has the tree),
 * each with whether it is an append stream. Its OWN files only: `agents/`, `compact/` and `worker/` hold other
 * workers, which compress their own when they end.
 */
export function finalStreamsOf(agentDir: string): { path: string; append: boolean }[] {
  const out: { path: string; append: boolean }[] = [];
  const files = (dir: string): string[] => {
    try {
      return [...Deno.readDirSync(dir)].filter((e) => e.isFile).map((e) => e.name).sort();
    } catch {
      return [];
    }
  };
  const dirs = (dir: string): string[] => {
    try {
      return [...Deno.readDirSync(dir)].filter((e) => e.isDirectory).map((e) => e.name).sort();
    } catch {
      return [];
    }
  };
  const trace = join(agentDir, "trace");
  for (const name of files(trace)) {
    if (name === TRACE_FILE || /^(history|quarantined)-\d+\.jsonl$/.test(name)) {
      out.push({ path: join(trace, name), append: false });
    } else if (name === USAGE_FILE) out.push({ path: join(trace, name), append: true });
  }
  for (const repl of dirs(join(agentDir, "repl"))) {
    for (const s of STREAMS) out.push({ path: join(agentDir, "repl", repl, s), append: true });
  }
  for (const server of dirs(join(agentDir, "mcp"))) {
    out.push({ path: join(agentDir, "mcp", server, "stderr"), append: true });
  }
  // A shell worker's folder (`worker/<name>/`) holds its two streams and nothing else.
  for (const s of STREAMS) {
    if (files(agentDir).includes(s)) out.push({ path: join(agentDir, s), append: true });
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
 * COMPRESS EVERY FINAL STREAM OF ONE AGENT FOLDER (`finalStreamsOf`), one at a time — a quit compresses the
 * root's, and one file in memory at a time is the bound on what that costs. Never throws: a file that could
 * not be compressed stays as it was, which every reader can still open.
 */
export async function compressAgentFolder(agentDir: string): Promise<Compressed[]> {
  if (!inRunFolder(agentDir)) return [];
  const done: Compressed[] = [];
  for (const s of finalStreamsOf(agentDir)) {
    try {
      const c = await compressFinal(s.path, { append: s.append });
      if (c) done.push(c);
    } catch { /* left plain: still readable */ }
  }
  return done;
}
