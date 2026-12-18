// THE UPLOAD SEAM: one trigger, four verbs, and no transport.
//
// WHAT THIS FILE IS, AND WHAT IT DELIBERATELY IS NOT. `loom/segments.ts` decides which files are segments
// and whether one is worth storing; `tools/trace_segments.ts` prints that account and decides nothing. This
// is the third piece: `captureSegment`, the ONE function a trigger calls, and `Sink`, the ONE interface it
// calls INTO. There is no HTTP client here, no bucket, no signature, no queue, no credential and no client
// id — WHERE the bytes go (straight to an object store the way `tools/release_r2.ts` does, or through the
// account service) is a decision being made above this card, and `Sink` is the seam that decision lands on.
//
// THE SINK IS FOUR VERBS AND NO MORE. That is the shape requirement 3 needs: `put`/`list`/`get`/`delete` is
// how a PROBE of a store is written ("the objects are gone" has to be readable as an ABSENCE, not as a flag
// somebody set), and it is the shape a fake and a real store can both satisfy. A fifth verb here would be a
// transport decision smuggled in through the interface.
//
// NOTHING OPENS A SOCKET UNLESS A SINK IS HANDED IN, and nothing is registered anywhere: no default, no
// environment lookup, no singleton. `sink` absent or null captures nothing and SAYS SO. That is the state of
// this machine today — the transport half is a card of its own — and it is also the property the
// `--deny-net` and `permissions: {net: false}` runs in `tests/trace_upload_test.ts` pin: with consent off
// this function returns before it can reach a verb, so there is no socket to deny.
//
// AND THE DECISION IS NOT RE-DECIDED HERE. `mayUpload` is asked FIRST, so a workdir that has not consented
// is not even READ — `segments.ts` exports it for exactly that — and the content rule that follows is
// `decideSegment`, by way of `readSegment`. A second rule in this file ("and also skip ...") is the drift
// `segments.ts` exists to prevent.
//
// AN OBJECT IS STORED GZIPPED, AND ITS KEY SAYS SO (2026-11-29). The bytes put are the recorded range, gzipped
// once here — the one place that already holds them — and the key gains `.gz` on its last component:
//
//     sessions/20261018T221415-ab12/run-20261018T222415/root/trace/history-1.jsonl
//  -> <owner>/20261018T221415-ab12/run-20261018T222415/root/history-1.jsonl.gz
//
// MEASURED 2026-11-29: one real session is 1120 files / 1375.3 MB, and a transcript is JSONL — 9.8 MB of
// `history-1.jsonl` is 5.9 MB gzipped, and a 11.0 MB trace that is mostly base64 image data is still 8.3 MB.
// Nothing in the path compressed before this: this function read the file, the sink posted the bytes, the
// account service handed them to R2. `CompressionStream("gzip")` is the platform's own, so there is no
// dependency and no second implementation to disagree with the reader's.
//
// THE SUFFIX IS THE ENCODING'S ONLY RECORD, and that is a decision rather than an accident: the run bundle
// streams an object straight into a `.tar.gz` and the transcripts page sizes a run from a LISTING, and
// neither can see an object metadata field without a HEAD per key. `apps/loom-account/src/trace_gzip.ts`
// is the one place the rule is spelled, and the read path there gunzips on the way out — so a reader that
// got the file before this change gets the same file after it.
//
// THE SHA-256 IS CHECKED BEFORE COMPRESSION, on the bytes the account recorded, so what is proved is still
// that the segment is the accounted range. `CaptureResult.bytes` stays the length of the RANGE — the file's
// size, which is what a log line about a segment means — and `storedBytes` is what went over the wire.
//
// WHAT AN OBJECT IS, AND IS NOT. The bytes put are the RECORDED RANGE `[start, end)` of the file — never the
// whole file, and never a size re-derived from disk. Measured on this machine's own ledger: 5 of 587
// segments GREW after the account was taken (a live trace keeps appending), so "upload what the file holds"
// and "upload what was accounted" are different objects, and only the second one can be proved gone later.
// The SHA-256 the account recorded is checked against the bytes about to be sent, so what lands in the store
// is a thing the account can still recognise as its own.
import { basename, dirname, join, relative, resolve } from "@std/path";
// THE STORED FORM'S ONE CONSTANT, shared with the reader that has to know it: `apps/loom-account/src/trace_gzip.ts`
// imports nothing from here (two repositories), so the SUFFIX is the contract and this is the copy of it that
// writes. `tests/trace_gzip_test.ts` pins the two spellings to the same string.
import { gzipForStore } from "./trace_gzip.ts";
import { GZIP_SUFFIX, isGzipKey, readRunFile } from "./run_gzip.ts";
import { consentPathOf, readConsentSection } from "./providers/config.ts";
// THE TWO HALVES OF THE ONE NAMING RULE, IMPORTED RATHER THAN RESTATED: `sessions.ts` `deriveName` and
// `provenance.ts` `firstRequest` are the functions the panel's own answer is made of (`sessions.ts` `nameFor`),
// so a change to the rule reaches this path without a second edit here — and a copy of it here would be a
// second answer to what a session is called.
import { deriveName, loadSession } from "./sessions.ts";
import { firstRequest } from "./provenance.ts";
import {
  type Consent,
  mayUpload,
  parseSegmentPath,
  readSegment,
  type Reason,
  runFolderOf,
  sha256,
} from "./segments.ts";

/**
 * WHERE STORED BYTES GO. FOUR VERBS, and the whole of what a real store has to satisfy.
 *
 * It is deliberately not a `Bucket` with options, and deliberately not shaped like any vendor: the point of
 * this card was to fix the SEAM, and every field a real store would want (a region, a credential, a
 * content-type) is a decision that belongs to the transport card rather than here. What a fake needs and a
 * real store needs are the same four things, and nothing else is asked of either.
 */
export interface Sink {
  /** Store `bytes` under `key`, replacing whatever was there. */
  put(key: string, bytes: Uint8Array): Promise<void>;
  /** Every key under `prefix` — how a person sees what their own consent has put in a store. */
  list(prefix: string): Promise<string[]>;
  /** The bytes at `key`. Rejects (`NotFound`) when there is nothing there: an absent object is the answer a
   * probe is looking for, so it must not be spelled as an empty one. */
  get(key: string): Promise<Uint8Array>;
  /** Remove the object at `key`. Removing one that is already absent is not an error — a delete that has to
   * ask first would make a retry a failure. */
  delete(key: string): Promise<void>;
}

/**
 * WHAT A SINK ITSELF CAN REFUSE WITH, by name. TWO, and each is one the SEAM cannot spell for itself:
 * both are answers about the machine or about the segment rather than about a store, so a sink is the only
 * thing that can know them.
 *
 * `no-credential` — a sink built for a workdir that has consented and holds NO USABLE CREDENTIAL has
 * nothing to be asked for and nothing to send. It is not a failure — nothing was attempted and nothing
 * went wrong — so it is not reported as one: a run whose machine has never been paired would otherwise log
 * "failed" on every compaction, which reads as a bug in loom rather than as the state of the machine.
 *
 * `unnameable-key` — the key is not one the transport can fold to a route, so there is no object to ask
 * for. Also not a failure: no socket is opened and no store is asked (the sink's `calls` stays 0). It is
 * named because the alternative is `failed`, which a reader takes for a network or a credential and not for
 * "this run's folder shape cannot be uploaded" — which is the state a run kept somewhere `keyOf` does not
 * name is in, and a state that must never be silence.
 */
export type SinkOutcome = "no-credential" | "unnameable-key";

/**
 * A SINK REFUSING, WITH AN OUTCOME OF ITS OWN (`SinkOutcome`). `captureSegment` turns one of these into its
 * outcome and its sentence, and anything else a sink throws is the seam's `failed` — so a transport that has
 * a REASON for sending nothing can name it without this file learning anything about transports.
 */
export class SinkRefusal extends Error {
  constructor(readonly outcome: SinkOutcome, reason: string) {
    super(reason);
    this.name = "SinkRefusal";
  }
}

/**
 * WHY A CAPTURE DID OR DID NOT SEND ANYTHING: the DECISION's own reasons (`segments.ts`, `Reason`), plus the
 * seam's, plus a sink's own named refusal (`SinkOutcome`). Kept as one union so that a caller — a test most
 * of all — reads the outcome off the result instead of guessing from an empty store which of the ways it was.
 */
export type CaptureOutcome =
  | Reason
  | SinkOutcome
  | "stored"
  | "no-sink"
  | "not-a-segment"
  | "changed"
  | "failed"
  // THE SESSION-LEVEL OBJECT two (`captureSessionName` below), named rather than folded into `failed`: a
  // conversation nothing can READ is not a failure of any verb, so a log line has to be able to say which of
  // the two it was. A session with no words is `stored` — it sends `UNSPOKEN_LABEL`, which is an answer.
  | "no-name-file"
  | "not-a-session";

export interface CaptureResult {
  stored: boolean;
  outcome: CaptureOutcome;
  /** The object key, when the segment got far enough to have one. */
  key?: string;
  /** How many bytes the segment IS — the length of the RANGE, not of the file. The number a log line about
   * the segment means, and the number it had before compression. */
  bytes?: number;
  /** How many bytes were PUT: `bytes` for an uncompressed sink, and the gzipped length for a compressed one. */
  storedBytes?: number;
  /** In words: the decision's own sentence when the decision was the reason, and the seam's otherwise. */
  because: string;
}

export interface CaptureOptions {
  /** The WORKDIR whose consent governs: the record is `<workdir>/.loom/consent.json`, and there is no other
   * source — not the machine config, not a flag, not an environment variable. */
  workdir: string;
  /** The segment FILE on disk, absolute. */
  file: string;
  /** The RUN folder `file` sits in. Absent: derived from the file by walking up to the folder holding
   * `run.json` (`runFolderOf`), which is the same rule `isRunDir` is. */
  run?: string;
  /** Where the bytes go. ABSENT OR NULL SENDS NOTHING: there is no default sink anywhere in loom. */
  sink?: Sink | null;
  /** The object key. Defaults to `keyOf(workdir, run, rel)`. */
  key?: string;
}

/** `.loom`'s OWN second root for a run with no conversation file of its own (`sessions.ts` `runDir`). */
const RUNS_ROOT = "runs";

/**
 * THE OBJECT KEY OF A SEGMENT: the run's own place in the workdir, then the segment's path inside it —
 * `sessions/20261018T221415-ab12/run-20261018T222415/root/trace/history-3.jsonl`.
 *
 * THE RUN IS IN THE KEY because a RUN-RELATIVE path is not unique: every run has a `root/trace/history-1.jsonl`
 * and a `root/trace/trace.jsonl`, so a store keyed on the rel alone would overwrite one run's archive with the
 * next one's — silently, and only for the segments that matter. What goes in front is the run's path under
 * `<workdir>/.loom`, which is the string a person sees in a listing of their own traces; a run that lives
 * OUTSIDE this workdir's `.loom/` (a `--session /tmp/notes.jsonl` run keeps its runs beside that file) falls
 * back to the run folder's own name rather than to `../../../tmp/run-x`.
 *
 * THE WORKDIR IS NOT IN THE KEY, on purpose. Keys are workdir-relative, so a store shared by several
 * machines gets namespaced by DEVICE above this — by whoever owns the transport, which is the decision this
 * card leaves open and the reason `Sink` takes a whole key rather than a path.
 *
 * THE TWO SHAPES, AND WHICH RUNS GET WHICH. A key the route cannot name is a run nothing can upload, and
 * NOTHING about that failure is visible from here: the fold refuses long after this function answered. So
 * the rule is stated once, and it covers every place a run is kept. A run WITH a session keeps it —
 * `sessions/<session>/<run>`. A run with NO session — one under `<workdir>/.loom/runs/<run>` (`sessions.ts`
 * `runDir`, the second root a run with no conversation file of its own goes in), or anywhere outside this
 * workdir's `.loom/` at all — is named by the RUN FOLDER'S OWN NAME, which is exactly what the route's `-`
 * session slot means: there is no session level, so there must be none in the key either.
 *
 * MEASURED 2026-10-19: the `.loom/runs/<run>` shape used to keep its `runs` level, and `routeKeyOf` refuses
 * that key — so every segment of such a run was unsendable, while the account the same run was quoted
 * against said it would be stored and the run's own log said only `failed`.
 */
export function keyOf(workdir: string, run: string, rel: string): string {
  const under = relative(join(workdir, ".loom"), run);
  // `.loom/runs/<run>` FIRST, because it is the one shape that is INSIDE `.loom` and still has no session.
  // `runs` is `.loom`'s own second root and that level IS the session slot this run does not have: keeping
  // it produced `runs/run-x/root/trace/history-1.jsonl`, which `trace_sink.ts` `routeKeyOf` REFUSES — so
  // a run kept under `.loom/runs` uploaded nothing, while the account quoted against it said it would.
  // Folded to the folder's own name, the key says what the route's `-` says: a run with no session at all.
  if (under === join(RUNS_ROOT, basename(run))) return basename(run) + "/" + rel;
  return (under.startsWith("..") ? basename(run) : under) + "/" + rel;
}

/** `sessions/` — `.loom`'s own level between the workdir and a session folder (`sessions.ts`), and the level
 * a session-level object is keyed under: the route has no slot for it, exactly as it has none for a run's. */
const SESSIONS_ROOT = "sessions";

/** The name file's own name, as `sessions.ts` `NAME_FILE` spells it. The page keys on this word, so the
 * object's last component IS the file's name rather than anything this file invents (`page.ts` `isNameObject`). */
const NAME_FILE = "session.json";

/** The conversation beside the name file, as `sessions.ts` `CONVO` spells it. THE WORDS A SESSION IS NAMED BY
 * ARE IN THIS FILE and in no run's transcript: a run's `trace/` is an archive of a turn, and the session's own
 * first request is the conversation's first human message. */
const CONVERSATION_FILE = "conversation.jsonl";

/**
 * WHAT A ROW SAYS FOR A SESSION NOTHING WAS SAID IN — a truthful label, and the answer to the complaint that
 * `(unnamed)` was a claim about OUR bookkeeping rather than about the session (2026-11-09).
 *
 * It is a LABEL and it reads like one (the parentheses the page's own fallback uses), so nobody mistakes it
 * for words a person typed. It goes into the name object because that is the one thing the page reads a row's
 * first word from: a session with no words needs a row that says what it is, not one that says we lost
 * something.
 */
export const UNSPOKEN_LABEL = "(a session with nothing said in it)";

/**
 * THE SESSION'S OWN KEY IN THE SEAM'S SPACE: `sessions/<session>/session.json`, or null when this run's
 * folder is not one a session holds.
 *
 * A SESSION IS NOT A RUN, AND ITS NAME IS NOT THE RUN'S: the name file sits BESIDE a session's conversation
 * (`sessions.ts` `nameFile`), one level ABOVE the folder every segment of a run is keyed under — so this is
 * the second shape `keyOf` cannot answer. `keyOf` names a file INSIDE a run; this names the one file a
 * session has that is not in a run at all.
 *
 * THE KEY IS THE PAGE'S OWN, and it is why this function exists rather than a string built at the call site:
 * `page.ts` `sessionNameIn` reads `<owner>/<session>/session.json` under the session's own prefix, and a
 * second spelling of that path would be a second answer to where a name lives.
 *
 * NULL IS A REFUSAL, and it covers every folder the session level does not hold: a run kept beside a
 * `--session /tmp/notes.jsonl` file (its runs are not under `.loom` at all), a run under `.loom/runs/<run>`
 * (`sessions.ts` `runDir`, the second root a run with no conversation of its own goes in), and any deeper
 * folder. A key derived from one of those would file a name under a session that is not the renamed one.
 */
export function sessionNameKeyOf(workdir: string, run: string): string | null {
  // BOTH SEPARATORS, because `relative` answers in the platform's own and this key is always a URL's.
  const parts = relative(join(workdir, ".loom"), run).split(/[\\/]/);
  if (parts.length !== 3 || parts[0] !== SESSIONS_ROOT) return null;
  if (parts[1] === "" || parts[2] === "") return null;
  return [SESSIONS_ROOT, parts[1], NAME_FILE].join("/");
}

export interface SessionNameOptions {
  /** The WORKDIR whose consent governs — the RUN's folder, not an agent's own (`traceWorkdir` in
   * `worker/agent.ts`): a sub-agent's `dir` is routinely a checkout that has consented to nothing. */
  workdir: string;
  /** The RUN folder, absolute. Its PARENT is the session whose name this is. */
  run: string;
  /** Where the bytes go. ABSENT OR NULL SENDS NOTHING: there is no default sink anywhere in loom. */
  sink?: Sink | null;
  /** The object key. Defaults to `sessionNameKeyOf(workdir, run)`. */
  key?: string;
}

/**
 * THE SESSION'S NAME OBJECT: the run-end seam's other upload, and the one a person's RENAME travels by.
 *
 * THE FIRST GAP IT CLOSED, MEASURED 2026-11-08 (card t20261109-012204-e702): the transcripts page reads a
 * session's name from the session-level object `<owner>/[<machine>/]<session>/session.json` and NOTHING
 * uploaded it — the live store held 15 segment keys and zero session-level objects, so every real row said
 * `(unnamed)`.
 *
 * THE SECOND GAP, MEASURED 2026-11-09 (card t20261109-233339-9935): `session.json` is written LAZILY — only
 * when a session is LISTED or renamed (`sessions.ts` `sessionName`'s materializing half) — so a session nobody
 * had listed had no file to send, and this seam's "no file, send nothing" left three real rows reading
 * `(unnamed)` (1 run each, 162 B / 92 B / 150.7 KB, 8 Nov 15:47-15:51) beside the owner's own named session.
 * A name that only exists after somebody lists the session cannot be relied on at upload time, and `(unnamed)`
 * was never a fact about the session: it was a fact about our bookkeeping.
 *
 * SO THE BYTES COME FROM ONE OF THREE PLACES, and none of them invents a naming rule:
 *
 *   1. `session.json` IF IT IS THERE, AS IT STANDS. It is the panel's FIRST source, so a RENAMED session's
 *      words are there and nowhere else, and re-deriving over them would be a second answer to what the
 *      session is called.
 *   2. OTHERWISE THE ONE RULE, over the conversation this same run wrote: `sessions.ts` `deriveName` over
 *      `provenance.ts` `firstRequest` — the very functions `sessions.ts` `nameFor` is made of, imported above
 *      — sent as `{"name":...,"from":"derived"}`, which is `readName`'s own spelling of the file.
 *   3. A SESSION WITH NOTHING SAID IN IT SENDS `UNSPOKEN_LABEL`, a truthful label: the row then says what it
 *      is instead of reading as a defect in our bookkeeping.
 *
 * NOTHING IS WRITTEN ON DISK HERE. `sessionName` materializes a derived name when a session is LISTED, and an
 * upload is not a listing: the object sent is the answer, and the session folder is left exactly as it was —
 * so an upload can never be the thing that changed what a session is called.
 *
 * THE ORDER IS `captureSegment`'S, for its reason: consent, then the shape, then the sink, then the bytes.
 * With consent off not one byte of a name is read, so "uploads are off" stays a property of the code path.
 *
 * A RE-UPLOAD IS A REPLACE: one key, so a session renamed and ended twice has ONE object holding the newer
 * words — the store's `put` overwrites, and nothing here appends, versions or adds a second key.
 *
 * IT NEVER THROWS, and every way there is nothing to send is an outcome that says which: `no-name-file` (the
 * conversation cannot be READ — an old-format or corrupt one — so there is neither a stored name nor a
 * truthful label to send), `not-a-session` (a run no session in this workdir holds), and
 * `no-consent`/`no-sink` as before.
 */
export async function captureSessionName(o: SessionNameOptions): Promise<CaptureResult> {
  try {
    return await captureName(o);
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    return { stored: false, outcome: "failed", because: why };
  }
}

async function captureName(o: SessionNameOptions): Promise<CaptureResult> {
  const consent = consentOf(o.workdir);
  if (!mayUpload(consent)) {
    return {
      stored: false,
      outcome: "no-consent",
      because: consent.at ? `uploads are off (consent given ${consent.at})` : "uploads are off",
    };
  }
  const key = o.key ?? sessionNameKeyOf(o.workdir, o.run);
  if (key === null) {
    return {
      stored: false,
      outcome: "not-a-session",
      because: o.run +
        " is not a run a session in this workdir holds, so there is no session-level key for its name",
    };
  }
  const dir = dirname(o.run);
  const file = join(dir, NAME_FILE);
  const conversation = join(dir, CONVERSATION_FILE);
  // THE FILE FIRST, ALWAYS: a name somebody RENAMED their session to lives there and nowhere else, and it
  // travels as it stands. The derivation below is for the state `sessionName`'s lazy half leaves a session
  // in — a session nobody has listed yet, which is most of them at the moment a run ends.
  let send: { bytes: Uint8Array; because: string } | null;
  try {
    send = {
      bytes: await Deno.readFile(file),
      because: "the session's own name file, as it stands",
    };
  } catch {
    send = nameFromConversation(conversation);
  }
  if (send === null) {
    // THE ONE STATE WITH NOTHING TRUTHFUL TO SEND: a conversation nothing can read. A name invented from it
    // would be a guess, and the label would be a lie — so nothing is sent and the outcome says which it was.
    return {
      stored: false,
      outcome: "no-name-file",
      because: file + " is not there and " + conversation +
        " cannot be read, so this session has neither a stored name nor one to derive",
    };
  }
  if (!o.sink) {
    return {
      stored: false,
      outcome: "no-sink",
      because: "uploads are on, and no store is configured",
    };
  }
  try {
    await o.sink.put(key, send.bytes);
  } catch (e) {
    if (e instanceof SinkRefusal) return { stored: false, outcome: e.outcome, because: e.message };
    throw e;
  }
  return {
    stored: true,
    outcome: "stored",
    key,
    bytes: send.bytes.length,
    because: send.because,
  };
}

/**
 * THE NAME OBJECT A SESSION WITH NO STORED NAME WOULD HAVE, from its own conversation — or null when that
 * conversation cannot be read.
 *
 * IT IS THE ONE RULE, NOT A COPY OF IT: `deriveName` over `firstRequest` are the exported functions
 * `sessions.ts` `nameFor` composes, so the rule's owner can change it without a second edit here (that is
 * card t20261109-232902-c4fa's, and this path takes whatever it decides). An empty answer is a FAILURE
 * rather than a blank name, exactly as it is there — and the failure of a session with no words at all is not
 * an error to hide: it is `UNSPOKEN_LABEL`, so the row says what the session is.
 *
 * The bytes are `sessions.ts` `writeName`'s spelling (`JSON.stringify` plus a newline), because this object
 * is that file's answer and must read identically wherever it is found.
 */
function nameFromConversation(
  conversation: string,
): { bytes: Uint8Array; because: string } | null {
  let text: string;
  try {
    text = firstRequest(loadSession(conversation));
  } catch {
    return null; // nothing can read it, so there is no name and no truthful label to invent from it.
  }
  const derived = deriveName(text);
  const name = derived === "" ? UNSPOKEN_LABEL : derived;
  return {
    bytes: new TextEncoder().encode(JSON.stringify({ name, from: "derived" }) + "\n"),
    because: derived === ""
      ? conversation + " holds no words a person said, so the row is labelled " + UNSPOKEN_LABEL +
        " rather than named"
      : conversation + " starts with " + JSON.stringify(derived) + ", by the one rule",
  };
}

/**
 * THE WORKDIR A TRACE PATH BELONGS TO: the parent of the nearest `.loom/` above it — the folder whose
 * `consent.json` governs it, and the same folder `sessions.ts` puts a session under.
 *
 * Null when the path is not under a `.loom/` at all (a fixture, a bare temp dir): there is then no record,
 * and the answer is OFF rather than "this machine's", which is the difference between a default and consent.
 */
export function workdirOf(path: string): string | null {
  let dir = resolve(path);
  for (;;) {
    if (basename(dir) === ".loom") return dirname(dir);
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

/**
 * THE CONSENT THAT GOVERNS A WORKDIR, as the DECISION wants it.
 *
 * No record: `{upload: false}`, which is `mayUpload`'s own spelling of off — so "nobody has ever consented
 * here" needs no branch in any caller, and cannot be confused with a yes. A record that is present and
 * MALFORMED throws, as every config read does; the only caller that reads one (`captureSegment`) catches it
 * and sends nothing, so the failure is closed.
 */
export function consentOf(workdir: string): Consent {
  const record = readConsentSection(consentPathOf(workdir));
  return record === null ? { upload: false } : { upload: record.upload, at: record.at };
}

/**
 * THE TRIGGER'S ONE FUNCTION: store this segment, or say why not. It NEVER throws.
 *
 * THE ORDER IS THE DESIGN. Consent, then the run and the segment grammar, then the sink, then the decision,
 * then the bytes — each answering a question the next one needs, and the FIRST one being the person's. With
 * consent off this returns having read nothing at all about the contents of a trace, which is what makes
 * "consent off" a property of the code path rather than a promise in a comment.
 *
 * IT NEVER FAILS A TURN. It is called at a compaction boundary, inside a turn that has already produced its
 * summary; a throw from here would lose the compaction over the loss of an upload, so every failure is
 * caught and reported as an outcome, and the caller decides whether the log line deserves writing.
 */
export async function captureSegment(o: CaptureOptions): Promise<CaptureResult> {
  try {
    return await capture(o);
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    return { stored: false, outcome: "failed", because: why };
  }
}

async function capture(o: CaptureOptions): Promise<CaptureResult> {
  const consent = consentOf(o.workdir);
  if (!mayUpload(consent)) {
    return {
      stored: false,
      outcome: "no-consent",
      because: consent.at ? `uploads are off (consent given ${consent.at})` : "uploads are off",
    };
  }
  const run = o.run ?? await runFolderOf(o.file);
  if (!run) {
    return {
      stored: false,
      outcome: "not-a-segment",
      because: o.file + " is not inside a run folder",
    };
  }
  // A SEGMENT KEPT GZIPPED is named by its PLAIN rel (`./run_gzip.ts`), so a re-upload of a finished run
  // stores under the key the first upload used.
  const file = isGzipKey(o.file) ? o.file.slice(0, -GZIP_SUFFIX.length) : o.file;
  const rel = relative(run, file);
  const parsed = parseSegmentPath(rel);
  if (!parsed) {
    return {
      stored: false,
      outcome: "not-a-segment",
      because: rel + " is not on the agent-folder grammar",
    };
  }
  if (!o.sink) {
    return {
      stored: false,
      outcome: "no-sink",
      because: "uploads are on, and no store is configured",
    };
  }
  const ledger = await readSegment({ run, rel, ...parsed }, consent);
  if (!ledger.decision.store) {
    // THE DECISION'S OWN REASON, never a second guess at it. Consent is already yes above, so what is left
    // is the content rule — and this is the same sentence `tools/trace_segments.ts` prints for this segment.
    return { stored: false, outcome: ledger.decision.reason, because: ledger.decision.because };
  }
  // Read AFTER the ledger was taken, and sliced at the RECORDED offsets: an object is the range, so a file
  // that has grown since (a live transcript being appended to) still yields exactly the accounted bytes.
  const bytes = await readRunFile(file);
  const slice = bytes.subarray(ledger.start, Math.min(ledger.end, bytes.length));
  if (slice.length !== ledger.bytes || await sha256(slice) !== ledger.sha256) {
    return {
      stored: false,
      outcome: "changed",
      because:
        `${rel} is no longer the bytes the account recorded ([${ledger.start}, ${ledger.end}))`,
    };
  }
  const named = o.key ?? keyOf(o.workdir, run, rel);
  // THE ONE PLACE THAT HOLDS THE BYTES, so the one place that compresses them: the SHA-256 above was checked
  // against the RECORDED range, and what is stored is that range in its stored form.
  const { key, bytes: stored } = await gzipForStore(named, slice);
  try {
    await o.sink.put(key, stored);
  } catch (e) {
    // A NAMED REFUSAL IS AN OUTCOME, NOT A FAILURE: see `SinkRefusal`. Anything else a sink throws is left
    // to the catch below, which reports it as `failed` with the sink's own sentence — so a network that was
    // down and a credential that was absent stay different answers.
    if (e instanceof SinkRefusal) return { stored: false, outcome: e.outcome, because: e.message };
    throw e;
  }
  return {
    stored: true,
    outcome: "stored",
    key,
    bytes: slice.length,
    storedBytes: stored.length,
    because: ledger.decision.because,
  };
}
