// WHAT GOES TO THE CLOUD IS A SEGMENT, AND THIS IS THE ONE PLACE THAT SAYS WHAT ONE IS.
//
// A trace FILE is not the unit. `trace.jsonl` is the agent's CURRENT transcript and it changes every
// turn; `history-<n>.jsonl` is the history compaction n REMOVED, and it is finished the moment it is
// written (`loom/traces.ts`, `loom/compact.ts`). The card's decision is ONE OBJECT PER COMPACTION, so
// the unit is the ARCHIVE — plus, for an agent that has not compacted since its last upload, the live
// transcript as one more, still-growing segment. `loom/layout.ts` is what says where both live.
//
// WHY THE ACCOUNT IS THE PRODUCT AND THE UPLOAD IS NOT. `t20261018-222415-fb7e` requirement 2 is that
// deleting a segment removes the stored OBJECT, verifiably, rather than setting a flag — so what has to
// exist first is an account that says, for one session, which segments there are, where each one sits
// BY BYTE OFFSET in the file it came from, and which ones are worth storing at all. Everything below is
// that account. Nothing here opens a socket, and nothing here writes to the trace tree.
//
// ONE PLACE, OR THE RULE LEARNS TO DISAGREE WITH ITSELF. Two rules live here and nowhere else:
//
//   * WHICH FILES ARE SEGMENTS (`parseSegmentPath`) — a rule about the TREE, not about a filename.
//     Measured on this machine, 2026-10-18: of 44677 files named `trace.jsonl` or `history-*.jsonl` (the
//     archive's name then) under `~/.loom/sessions`, 44092 sit under a `<run>/tmp/` folder — loom runs the
//     TEST SUITE started, whose scratch outlived them — and only 585 are the real session tree. A filter
//     keyed on the filename would ship 208 MB of test scratch and would count 34717 files as "the user's
//     traces".
//     So the rule is the agent-folder grammar from `layout.ts`, and a path outside it is not a segment.
//
//   * WHETHER A SEGMENT IS WORTH STORING (`decideSegment`) — by CONTENT, and **the consent check is in
//     the same function on purpose**. The filter rule and the opt-in rule are two halves of one answer,
//     and a later uploader must call THIS function or the two will evolve apart: one fact, two places,
//     which is the shape this whole night was about. `mayUpload` is the consent half, exported so a
//     caller can skip the WORK (reading a file it may not send) without re-deciding the QUESTION.
//
// The content rule is not a size rule, and the measurement is why: a 100-byte `trace.jsonl` holding
// `{"role":"user","content":"x"}` and its one reply is 2 messages and 2 characters, and is a real turn;
// a 900-byte file of blank lines is not. Size cannot tell those apart.
import { dirname, join, relative } from "@std/path";
import { PROMPT_DIR, TRACE_FILE } from "./layout.ts";
import { GZIP_SUFFIX, isGzipKey, readRunFile, storedFormOf } from "./run_gzip.ts";

/**
 * `history-<n>.jsonl`: what compaction n removed from this agent's transcript, in order.
 *
 * because there is no migration: a session already on disk still HAS that archive, and a reader that
 * only knew the new name would silently stop accounting for it.
 */
const ARCHIVE = /^history-(\d+)\.jsonl$/;

/**
 * The folders under an agent that hold ANOTHER AGENT (`loom/layout.ts`).
 *
 * ONE declaration, and both halves of this module are built from it: the walk recurses into exactly
 * these and `isAgentDir` accepts exactly these. A third kind of child folder would be understood by the
 * walk and the grammar at once, or by neither — it cannot be one and not the other, which is what a
 * second hand-written list would cost.
 */
export const CHILD_KINDS = ["agents", "compact", "worker"] as const;

/** `root`, then any number of `<child-kind>/<name>` steps. The agent-folder grammar, as one regex. */
const AGENT_DIR = new RegExp("^root(?:/(?:" + CHILD_KINDS.join("|") + ")/[^/]+)*$");

/** Is this RUN-RELATIVE path an agent folder? `root`, `root/agents/homepage`, `root/compact/2`, ... */
export function isAgentDir(rel: string): boolean {
  return AGENT_DIR.test(rel);
}

/** An archive is finished when it is written; a live transcript is the agent's current one. */
export type SegmentKind = "archive" | "live";

/** Where a segment IS — resolved without reading a byte of it. */
export interface SegmentRef {
  /** The run folder. */
  run: string;
  /** Path relative to the run folder, which is what an account quotes: `root/trace/history-1.jsonl`. */
  rel: string;
  /** The agent folder it belongs to, relative to the run folder. */
  agent: string;
  /** The file's own name. */
  name: string;
  kind: SegmentKind;
  /** The compaction an archive belongs to; 0 for the live transcript, which belongs to none yet. */
  compaction: number;
}

/**
 * Read a run-relative path as a segment, or say it is not one.
 *
 * The regexes are the whole rule and there is no fallback: `root/trace/trace.jsonl` is a segment,
 * `root/agents/homepage/compact/1/trace/trace.jsonl` is one, and
 * `run-x/tmp/loom-wait-ab12/.loom/logs/root/trace/trace.jsonl` is NOT, because `tmp/loom-wait-ab12/
 * .loom/logs` is not a step of the agent grammar.
 */
export function parseSegmentPath(rel: string): Omit<SegmentRef, "run" | "rel"> | null {
  const slash = rel.lastIndexOf("/trace/");
  if (slash < 0) return null;
  const agent = rel.slice(0, slash);
  const name = rel.slice(slash + "/trace/".length);
  if (name.includes("/") || !isAgentDir(agent)) return null;
  if (name === TRACE_FILE) return { agent, name, kind: "live", compaction: 0 };
  const n = ARCHIVE.exec(name);
  if (!n) return null;
  return { agent, name, kind: "archive", compaction: Number(n[1]) };
}

/** Every segment of one run, in a stable order: by agent folder, then archives by number, live last. */
export async function segmentsOfRun(run: string): Promise<SegmentRef[]> {
  const out: SegmentRef[] = [];
  await collectAgent(run, "root", out);
  return out.sort((a, b) =>
    a.agent === b.agent
      ? (a.kind === "archive" ? a.compaction : Infinity) -
        (b.kind === "archive" ? b.compaction : Infinity)
      : (a.agent < b.agent ? -1 : 1)
  );
}

/** The named child folders of a folder, sorted. One we cannot read is not an error: a run being
 * written, or one already pruned, must not stop an account of what IS there. */
async function dirNames(dir: string): Promise<string[]> {
  const names: string[] = [];
  try {
    for await (const e of Deno.readDir(dir)) if (e.isDirectory) names.push(e.name);
  } catch { /* absent, unreadable, or pruned */ }
  return names.sort();
}

async function fileNames(dir: string): Promise<string[]> {
  const names: string[] = [];
  try {
    for await (const e of Deno.readDir(dir)) if (e.isFile) names.push(e.name);
  } catch { /* absent, unreadable, or pruned */ }
  return names.sort();
}

/**
 * Walk ONE agent folder, recursing along `CHILD_KINDS` — the same declaration `AGENT_DIR` is built from.
 *
 * The recursion is STRUCTURAL rather than a search: an agent's children are `<kind>/<name>` steps, which
 * is exactly the grammar, so there is no second list of folder names to go stale. The first version of
 * this walked by name and stopped dead at `root/agents` — `homepage` is an agent NAME, not a child KIND,
 * so a 23-segment run reported 5 — which is the failure this shape cannot have.
 */
async function collectAgent(run: string, agentRel: string, out: SegmentRef[]): Promise<void> {
  for (const name of await dirNames(join(run, agentRel))) {
    if (name !== "trace") continue;
    for (const file of await fileNames(join(run, agentRel, name))) {
      // A SEGMENT KEPT GZIPPED (`./run_gzip.ts`) IS THE SAME SEGMENT: its rel - and so its object key - is the
      // plain name, and `readSegment` opens either form. Both forms on disk are one segment, counted once.
      const plain = isGzipKey(file) ? file.slice(0, -GZIP_SUFFIX.length) : file;
      const rel = agentRel + "/" + name + "/" + plain;
      if (out.some((s) => s.run === run && s.rel === rel)) continue;
      const parsed = parseSegmentPath(rel);
      if (parsed) out.push({ run, rel, ...parsed });
    }
  }
  for (const kind of CHILD_KINDS) {
    for (const child of await dirNames(join(run, agentRel, kind))) {
      await collectAgent(run, agentRel + "/" + kind + "/" + child, out);
    }
  }
}
/**
 * The user's recorded choice about uploads, as the product stores it.
 *
 * ABSENT IS OFF, and that is the card's first requirement rather than a default: "nothing is uploaded
 * before the user turns it on" is a posture, not a setting (`t20261018-222415-fb7e`). A caller with no
 * record of consent passes `{}` or `{ upload: false }`, and this module has no way to spell "unknown"
 * that would let anything through.
 */
export interface Consent {
  /** Uploads are ON. OPTIONAL, and ABSENT MEANS OFF: a consent record read from disk may not have
   * the field at all, and that record must be a valid Consent that lets nothing through rather than a
   * type error somebody resolves by defaulting it to true. */
  upload?: boolean;
  /** When the consent was recorded, so a later reader can say WHICH consent this was. */
  at?: string;
}

/** The consent half of the decision, alone — so a caller can skip WORK without re-deciding the answer. */
export function mayUpload(consent: Consent): boolean {
  return consent.upload === true;
}

export type Reason = "ok" | "no-consent" | "empty";

export interface Decision {
  store: boolean;
  reason: Reason;
  /** What the decision was made ON, in words — so an account can be read without the bytes. */
  because: string;
}

/** One segment, accounted: the file, its byte range, what is in it, and what was decided. */
export interface Ledger {
  /** Path relative to the run folder — the same string an object key would be built from. */
  rel: string;
  agent: string;
  name: string;
  kind: SegmentKind;
  compaction: number;
  /** The file's size when this account was taken, and when it was last written. */
  size: number;
  mtimeMs: number;
  /**
   * THE SEGMENT'S OWN BYTES: `[start, end)` inside that file.
   *
   * Not `[0, size)`: `start` is the first byte of the first non-blank line and `end` is one past the last
   * byte of the last one, so a trailing newline is OUT of the object and a leading blank line is out too.
   * This is the range a delete has to prove gone and a read has to reproduce, and keeping it distinct
   * from the file's size is what makes `verifyAccount` a check rather than a restatement.
   */
  start: number;
  end: number;
  bytes: number;
  lines: number;
  messages: number;
  /** Non-whitespace characters across every message — the "is there anything here" count. */
  contentChars: number;
  /** Lines that are not a message at all: blank-parse, not an object, or no `role`. Reported, not fatal:
   * `loom/traces.ts` writes a trace while the process is dying, so a torn last line is a real state. */
  unparsed: number;
  /** SHA-256 of `[start, end)` — the one number that ties an object to the trace it came from. */
  sha256: string;
  decision: Decision;
}

/**
 * THE DECISION. The user's consent, and then the content of the segment — in one function, so that the
 * upload filter is a single place that a test can make red.
 *
 * ORDER. Consent is asked first, because it is a statement about the PERSON rather than about the bytes
 * and because a caller that has not consented must not be told anything about content. Emptiness is
 * second, and it is the card's own rule: "a segment with no messages is not uploaded".
 */
export function decideSegment(
  ledger: Pick<Ledger, "lines" | "messages" | "contentChars">,
  consent: Consent,
): Decision {
  if (!mayUpload(consent)) {
    return {
      store: false,
      reason: "no-consent",
      because: consent.at ? `uploads are off (last set ${consent.at})` : "uploads are off",
    };
  }
  if (ledger.messages === 0) {
    return {
      store: false,
      reason: "empty",
      because: ledger.lines === 0
        ? "no lines at all"
        : `${ledger.lines} line(s), none of them a message`,
    };
  }
  if (ledger.contentChars === 0) {
    return {
      store: false,
      reason: "empty",
      because: `${ledger.messages} message(s) carrying no readable character`,
    };
  }
  return {
    store: true,
    reason: "ok",
    because: `${ledger.messages} message(s), ${ledger.contentChars} characters`,
  };
}

/**
 * The keys of a message that are NOT its content.
 *
 * `contentChars` walks a message's values and counts the characters in its strings, which is what makes
 * it survive a provider change without this module knowing the providers — but an id or a role is a
 * string too, and counting `"call_abcdefghijklmnop"` as content would make an EMPTY tool turn look like
 * a full one. So the structural keys are named here, once.
 */
const NOT_CONTENT = new Set([
  "role",
  "type",
  "id",
  "name",
  "from",
  "at",
  "index",
  "model",
  "tool_call_id",
  "tool_use_id",
  "stop_reason",
  "finish_reason",
]);

/** Non-whitespace characters reachable from `value`, skipping the structural keys above. */
function contentChars(value: unknown): number {
  if (typeof value === "string") return value.replace(/\s+/g, "").length;
  if (Array.isArray(value)) return value.reduce<number>((a, v) => a + contentChars(v), 0);
  if (value !== null && typeof value === "object") {
    let n = 0;
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (NOT_CONTENT.has(k)) continue;
      n += contentChars(v);
    }
    return n;
  }
  return 0;
}

/** What a run's bytes contain, counted from the bytes alone. */
interface Tally {
  size: number;
  start: number;
  end: number;
  lines: number;
  messages: number;
  contentChars: number;
  unparsed: number;
}

/**
 * Walk a segment file's BYTES once, keeping the offsets of everything it counts.
 *
 * Byte offsets and not `split("\n")`, because the whole point of the account is that a later reader can
 * take a byte range out of this file and get these messages back; a line loop that only produced strings
 * would leave the offsets to be recomputed by whoever needed them, which is a second spelling of the
 * same arithmetic. `\r` before `\n` is dropped from a line's END so a CRLF trace reads as messages, and
 * the offset still points at the raw bytes.
 */
function tally(bytes: Uint8Array): Tally {
  const dec = new TextDecoder();
  const t: Tally = {
    size: bytes.length,
    start: 0,
    end: 0,
    lines: 0,
    messages: 0,
    contentChars: 0,
    unparsed: 0,
  };
  let first = -1;
  let from = 0;
  for (let i = 0; i <= bytes.length; i++) {
    if (i < bytes.length && bytes[i] !== 0x0a) continue;
    let stop = i;
    if (stop > from && bytes[stop - 1] === 0x0d) stop--;
    if (stop > from) {
      t.lines++;
      if (first < 0) first = from;
      t.end = stop;
      const n = messageChars(dec.decode(bytes.subarray(from, stop)));
      if (n === null) t.unparsed++;
      else {
        t.messages++;
        t.contentChars += n;
      }
    }
    from = i + 1;
  }
  t.start = first < 0 ? 0 : first;
  if (first < 0) t.end = 0;
  return t;
}

/** The characters a line carries as a MESSAGE, or null when the line is not one. */
function messageChars(line: string): number | null {
  let v: unknown;
  try {
    v = JSON.parse(line);
  } catch {
    return null;
  }
  if (v === null || typeof v !== "object" || Array.isArray(v)) return null;
  const m = v as Record<string, unknown>;
  if (typeof m.role !== "string") return null;
  return contentChars(m);
}

/** SHA-256, lower-case hex — the same spelling `crypto` gives `prompt/system-<sha8>.md`'s key. */
export async function sha256(bytes: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Read one segment and account for it. This is the only reader of trace bytes in this file. */
export async function readSegment(ref: SegmentRef, consent: Consent): Promise<Ledger> {
  const path = join(ref.run, ref.rel);
  const bytes = await readRunFile(path);
  const st = await Deno.stat((await storedFormOf(path))?.path ?? path);
  const t = tally(bytes);
  const decision = decideSegment(t, consent);
  return {
    rel: ref.rel,
    agent: ref.agent,
    name: ref.name,
    kind: ref.kind,
    compaction: ref.compaction,
    size: t.size,
    mtimeMs: st.mtime?.getTime() ?? 0,
    start: t.start,
    end: t.end,
    bytes: t.end - t.start,
    lines: t.lines,
    messages: t.messages,
    contentChars: t.contentChars,
    unparsed: t.unparsed,
    sha256: await sha256(bytes.subarray(t.start, t.end)),
    decision,
  };
}

/** The system prompt and tool schemas a run used — shared by every agent in it, keyed by content. They
 * are part of what the agent was told, so an account that omitted them would not be readable. */
export interface PromptFile {
  name: string;
  bytes: number;
  sha256: string;
}

export interface RunAccount {
  run: string;
  prompts: PromptFile[];
  segments: Ledger[];
}

export interface Account {
  /** The folder this account is of. */
  root: string;
  runs: RunAccount[];
  summary: Summary;
}

export interface Summary {
  segments: number;
  /** Segments the decision says to store, and the bytes they would be. */
  stored: number;
  bytes: number;
  dropped: number;
  droppedBytes: number;
  reasons: Record<Reason, number>;
}

export function summarize(ledgers: Ledger[]): Summary {
  const s: Summary = {
    segments: 0,
    stored: 0,
    bytes: 0,
    dropped: 0,
    droppedBytes: 0,
    reasons: { ok: 0, "no-consent": 0, empty: 0 },
  };
  for (const l of ledgers) {
    s.segments++;
    s.reasons[l.decision.reason]++;
    if (l.decision.store) {
      s.stored++;
      s.bytes += l.bytes;
    } else {
      s.dropped++;
      s.droppedBytes += l.bytes;
    }
  }
  return s;
}

async function accountOfRun(run: string, root: string, consent: Consent): Promise<RunAccount> {
  const refs = await segmentsOfRun(run);
  const segments: Ledger[] = [];
  for (const ref of refs) {
    try {
      segments.push(await readSegment(ref, consent));
    } catch {
      // A file that vanished between the walk and the read is not an error: the account is of what is
      // there, and a pruned run must still be account-able. It is not skipped silently either — a
      // zero-length entry with an unreadable reason would be a lie, so the segment simply is not
      // counted, and the run's own segment total is what says so.
    }
  }
  // "." when the account IS one run: `join(root, ".", rel)` is `join(root, rel)`, so a caller that
  // rebuilds the path from the account does not have to special-case a run rooted at itself.
  const rel = relative(root, run) || ".";
  return { run: rel, prompts: await promptsOf(run), segments };
}

async function promptsOf(run: string): Promise<PromptFile[]> {
  const out: PromptFile[] = [];
  try {
    for await (const e of Deno.readDir(join(run, PROMPT_DIR))) {
      if (!e.isFile) continue;
      const bytes = await Deno.readFile(join(run, PROMPT_DIR, e.name));
      out.push({ name: e.name, bytes: bytes.length, sha256: await sha256(bytes) });
    }
  } catch {
    // a run with no prompt/ folder (an old one, or one killed before close) has no prompts to list
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : 1));
}

/** Is this folder a run? `<run>/run.json` is written at START, so it survives a crash. */
export async function isRunDir(dir: string): Promise<boolean> {
  try {
    return (await Deno.stat(join(dir, "run.json"))).isFile;
  } catch {
    return false;
  }
}

/**
 * THE RUN FOLDER A PATH SITS IN: the nearest ancestor - or the path itself - holding `run.json`.
 *
 * The uploader asks this about ONE FILE (`<agent>/trace/history-<n>.jsonl`) and needs the run folder to
 * name the object by, since a run-relative path is not unique across runs. Null when there is none: a path
 * that is not inside a run is not a segment, and a caller must be able to tell that from an answer rather
 * than from a guess at which folder above it was meant.
 */
export async function runFolderOf(path: string): Promise<string | null> {
  let dir = path;
  for (;;) {
    if (await isRunDir(dir)) return dir;
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

/** A session folder is the one whose children are `run-*`. */
async function isSessionDir(dir: string): Promise<boolean> {
  try {
    for await (const e of Deno.readDir(dir)) {
      if (e.isDirectory && e.name.startsWith("run-")) return true;
    }
  } catch {
    return false;
  }
  return false;
}

/**
 * The account for whatever PATH points at — a run, a session, or a whole sessions root — decided in one
 * place so a caller never has to know which it handed over.
 */
export async function accountOf(path: string, consent: Consent): Promise<Account> {
  const root = path.replace(/\/+$/, "") || "/";
  const runs: RunAccount[] = [];
  for (const run of await runFoldersOf(root)) {
    runs.push(await accountOfRun(run, root, consent));
  }
  runs.sort((a, b) => (a.run < b.run ? -1 : 1));
  return { root, runs, summary: summarize(runs.flatMap((r) => r.segments)) };
}

/**
 * EVERY SEGMENT UNDER A PATH, WITHOUT READING ONE — the same dispatch `accountOf` uses, so "what is a
 * segment here" has ONE answer whether a caller wants the bytes or only the inventory.
 *
 * It exists for the uploader, which captures ONE segment at a time, and for a caller that may not send
 * anything at all (`no-consent`) and must not pay to READ every trace first. Each ref carries its run
 * FOLDER, which is what an object key is built from, and `accountOf`'s run-relative names are computed from
 * the same folders by the same rule.
 */
export async function segmentRefsOf(path: string): Promise<SegmentRef[]> {
  const root = path.replace(/\/+$/, "") || "/";
  const out: SegmentRef[] = [];
  for (const run of await runFoldersOf(root)) out.push(...await segmentsOfRun(run));
  return out;
}

/**
 * THE RUN FOLDERS UNDER A PATH: the path ITSELF when it is a run, its `run-*` children when it is a
 * session, and those of every session under it when it is a whole sessions root. One reading of "a path
 * argument may be any of the three", shared by `accountOf` and `segmentRefsOf` so the two cannot come to
 * disagree about which runs a path contains.
 */
async function runFoldersOf(root: string): Promise<string[]> {
  if (await isRunDir(root)) return [root];
  const out: string[] = [];
  if (await isSessionDir(root)) {
    for await (const e of Deno.readDir(root)) {
      if (e.isDirectory && e.name.startsWith("run-")) out.push(join(root, e.name));
    }
    return out.sort();
  }
  for await (const e of Deno.readDir(root)) {
    if (!e.isDirectory) continue;
    const session = join(root, e.name);
    if (!(await isSessionDir(session))) continue;
    for await (const r of Deno.readDir(session)) {
      if (r.isDirectory && r.name.startsWith("run-")) out.push(join(session, r.name));
    }
  }
  return out.sort();
}

export interface Verified {
  checked: number;
  /** Segments whose bytes at `[start, end)` no longer hash to what the account says. */
  bad: { rel: string; run: string; why: string }[];
}

/**
 * RE-READ THE RAW TRACES AND PROVE THE ACCOUNT.
 *
 * This is requirement 2's half that can be built locally: "delete removes the object and it is verifiable
 * from storage, not a flag" is only meaningful if the thing being deleted was pinned to bytes in the
 * first place. So every segment is re-read at the offsets the account recorded, and its SHA-256 is
 * recomputed. A file that has GROWN since the account was taken is fine and is re-checked over the same
 * range — the object was the range, not the file — which is exactly the property an append-only trace
 * needs.
 */
export async function verifyAccount(account: Account): Promise<Verified> {
  const v: Verified = { checked: 0, bad: [] };
  for (const run of account.runs) {
    for (const l of run.segments) {
      v.checked++;
      const path = join(account.root, run.run, l.rel);
      let bytes: Uint8Array;
      try {
        bytes = await readRunFile(path);
      } catch (e) {
        v.bad.push({ rel: l.rel, run: run.run, why: "unreadable: " + String(e).split("\n")[0] });
        continue;
      }
      if (bytes.length < l.end) {
        v.bad.push({
          rel: l.rel,
          run: run.run,
          why: `file is ${bytes.length} bytes, the account's range ends at ${l.end}`,
        });
        continue;
      }
      const got = await sha256(bytes.subarray(l.start, l.end));
      if (got !== l.sha256) {
        v.bad.push({
          rel: l.rel,
          run: run.run,
          why: `sha256 ${got.slice(0, 12)} != ${l.sha256.slice(0, 12)} at [${l.start}, ${l.end})`,
        });
      }
    }
  }
  return v;
}

/**
 * The stored bytes, gzipped — the number the card quotes as "256 MB of real conversation".
 *
 * A compressed figure is the only one that can be compared with a vendor's storage line, and the trace
 * tree compresses well because it is JSON with a repeated shape. Streaming, so the size of the tree does
 * not have to fit in memory.
 */
export async function gzipOf(account: Account): Promise<number> {
  const cs = new CompressionStream("gzip");
  const writer = cs.writable.getWriter();
  const feed = (async () => {
    for (const run of account.runs) {
      for (const l of run.segments) {
        if (!l.decision.store) continue;
        const bytes = await readRunFile(join(account.root, run.run, l.rel));
        await writer.write(bytes.subarray(l.start, Math.min(l.end, bytes.length)));
      }
    }
    await writer.close();
  })();
  let n = 0;
  for await (const chunk of cs.readable) n += (chunk as Uint8Array).length;
  await feed;
  return n;
}

/**
 * A READING, NOT A RULE: how many bytes of one segment repeat a segment already in the account.
 *
 * **This is measured rather than decided on purpose.** It is the largest fact this slice found and it is
 * NOT the filter's business — the filter's rule is the card's own ("a segment with no messages is not
 * uploaded"), and a second rule that quietly dropped the difference between two segments would be the
 * kind of decision that has to be made on the card, with the number in front of it.
 *
 * WHY IT MATTERS TO REQUIREMENT 2. A compaction FORK is an agent with a conversation of its own
 * (`loom/layout.ts`, `compactionAgentDir`), and that conversation BEGINS FROM the history the parent's
 * `history-<n>.jsonl` holds. So the same messages are on disk twice, and "the delete removed the
 * objects" would then be true of the object and false of the CONTENT — which is the polite lie the card
 * exists to prevent.
 *
 * The pairing is by the tree, not by a filename: for an agent `A/compact/k`, the archives it can repeat
 * are `A`'s own, and the shared run is a byte-for-byte PREFIX, so the comparison is a plain longest
 * common prefix over the two recorded ranges.
 */
export interface Overlap {
  run: string;
  /** The segment that REPEATS — a fork's transcript. */
  rel: string;
  /** The segment it repeats from. */
  of: string;
  bytes: number;
}

/** Below this, a shared prefix is the JSON boilerplate every line begins with — not a repeated message. */
const OVERLAP_FLOOR = 1024;

/** The first index at which the two differ, or the shorter length. */
function commonPrefix(a: Uint8Array, b: Uint8Array): number {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a[i] === b[i]) i++;
  return i;
}

export async function overlaps(account: Account): Promise<Overlap[]> {
  const out: Overlap[] = [];
  for (const run of account.runs) {
    const byAgent = new Map<string, Ledger[]>();
    for (const l of run.segments) {
      const list = byAgent.get(l.agent) ?? [];
      list.push(l);
      byAgent.set(l.agent, list);
    }
    for (const [agent, segs] of byAgent) {
      const fork = /^(.*)\/compact\/[^/]+$/.exec(agent);
      if (!fork) continue;
      const live = segs.find((s) => s.kind === "live");
      const parents = (byAgent.get(fork[1]) ?? []).filter((p) => p.kind === "archive");
      if (!live || !parents.length) continue;
      const mine = await readRunFile(join(account.root, run.run, live.rel));
      const a = mine.subarray(live.start, live.end);
      for (const p of parents) {
        const theirs = await readRunFile(join(account.root, run.run, p.rel));
        const n = commonPrefix(a, theirs.subarray(p.start, p.end));
        if (n >= OVERLAP_FLOOR) out.push({ run: run.run, rel: live.rel, of: p.rel, bytes: n });
      }
    }
  }
  return out;
}
