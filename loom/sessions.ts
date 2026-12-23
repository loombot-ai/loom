// A durable conversation: the root agent's transcript, one JSON per line, in
// `<workdir>/.loom/sessions/<id>/conversation.jsonl`. Separate from `traces.ts` — a trace is a
// training artifact keyed by workdir with one slot per run, a session is a thing you
// come back to.
//
// The file holds NON-SYSTEM messages only, so line 0 is the first user message. Loading
// is then `[buildSystem(caps), ...lines]` with no discard rule, which is what makes a
// resumed conversation pick up an edited system prompt.
import { NO_RESULT, pairToolCalls } from "./providers/rejection.ts";
import { UsageError } from "./usage_error.ts";
import { basename, join, resolve } from "@std/path";
import { appendWhole } from "./append.ts";
import type { ChatMessage } from "./providers/types.ts";
import {
  assertAuthored,
  firstRequest,
  hasSubstance,
  isAuthored,
  labelsRequest,
  lastRequest,
  requestCount,
  UNCONVERTED_LABEL,
  UnconvertedConversationError,
} from "./provenance.ts";

const DIR = ".loom/sessions";

/** The conversation file inside a session folder. */
const CONVO = "conversation.jsonl";

/**
 * WHERE A START POINTS — the one place `--resume`, and the ABSENCE of it, become a path. It cannot throw.
 *
 * FOUR spellings, one sentence each. **The default changed on 2026-10-01** (Xiaohu): OMITTING THE FLAG
 * STARTS A NEW CONVERSATION. A fresh start is what every other agent CLI does, and the old rule — no flag
 * resumed the newest — meant a script, a one-shot run or a gym silently CONTINUED whatever this directory
 * was last used for: it inherited that conversation and went on polluting it, with nothing on screen saying
 * so.
 *
 *   - no flag        → a NEW conversation: a fresh id, a new folder, empty history.
 *   - `--resume`     → the LAST session here — exactly what the old default meant, and now the only way to
 *                      say it. The bare flag is why `last` stays deleted: a magic VALUE for a name that
 *                      means something else is how four behaviours came to live in one string.
 *   - `--resume <id>` → that session. The id names the FOLDER (`<workdir>/.loom/sessions/<id>/`), and a
 *                      name that does not exist yet STARTS it, which is what makes the first `--resume
 *                      notes` work.
 *   - `--resume <path>` → that FILE, wherever it lies (`./notes.jsonl`), which is how a wrapper
 *                      (loom-debug) pins every restart to one conversation.
 *
 * **IT TAKES THE ID, NOT THE NAME, and that is now load-bearing.** A session also has a display NAME
 * (`loom-hq/docs/session-naming.md`), two sessions may share one, and naming a session by its name here would make
 * that ambiguity the CLI's problem — it would address whichever of the two it found first. The flag takes
 * the id, which is the folder, which is unique by construction.
 *
 * **NO `mode` PARAMETER**, because the mode decides nothing here: a task run and an interactive one both
 * start fresh when nothing was asked, and a task run that explicitly asks for a session gets it. The
 * alternative — an absent flag meaning "the newest" — makes a clean slate something a caller obtains by
 * having no way to ask for it.
 *
 * A session is a **folder** — `<id>/conversation.jsonl` — so that a run's traces and logs sit beside the
 * conversation they belong to (see `runDir`). That is the ONLY layout: a flat `<id>.jsonl` is not read
 * (Xiaohu, 2026-09-23: "we don't need to support legacy layout"), and his home was verified empty of them
 * first — zero flat files against 22 folder sessions.
 */
export function sessionPath(spec: string | undefined, workdir: string): string {
  const dir = join(workdir, DIR);
  // A PATH is used as given — that is how a wrapper (loom-debug) pins every restart to one conversation,
  // including one outside the workdir. Checked FIRST, so `./notes.jsonl` is a file and `notes.jsonl` — which
  // ends in the same extension but names no directory — is a NAME like any other.
  if (spec && (spec.includes("/") || spec.endsWith(".jsonl"))) return spec;
  // NO FLAG: a new conversation, which needs no argument to explain it.
  if (spec === undefined) return join(dir, newId(), CONVO);
  // A NAME always means the folder layout — the same path whether this call is resuming it or starting it.
  // A same-named flat file beside it is NOT consulted: it would be the old layout answering for a name in
  // the new one, which is the ambiguity this refuses to have.
  if (spec) return join(dir, spec, CONVO);
  // BARE `--resume`: where you were last IN, not the one started last — `listSessions` orders by last write
  // for exactly this reason. Nothing saved here means the same thing as no flag at all: a new conversation.
  const newest = listSessions(workdir)[0];
  return newest ? newest.path : join(dir, newId(), CONVO);
}

/**
 * Where THIS run's artifacts go: `<session>/<run-id>/` with `logs/` under it — MADE here, exclusively
 * (`claimRunDir`), so no two runs ever share one.
 *
 * Per run, not per session, because they have different lifetimes — a session spans every
 * resume and `/restart`, while traces and logs describe one process. Sharing one directory
 * across runs is what made each run overwrite the last one's traces.
 */
export function runDir(sessionFile: string | undefined, workdir: string): string {
  return claimRunDir(runParent(sessionFile, workdir), `run-${stamp()}`);
}

/**
 * MAKE THE RUN FOLDER, EXCLUSIVELY, and return it. A run folder is named by the SECOND, so two processes on
 * one session — or a `/restart` that closes and reopens within one second — asked for the same name, and
 * shared it: the first one's release compressed the second's live `trace.jsonl`, and the first one's seal
 * (`prune_runs.ts` `sealRun`) marked the second's live run prunable. So the name is CLAIMED with a
 * non-recursive `mkdir`, which fails for whoever comes second, and a name already taken gets a suffix the
 * way `newId` does (`run-<stamp>-<4 hex>`) — still a `run-<stamp>` prefix, which is all `runTime` reads.
 */
function claimRunDir(parent: string, id: string): string {
  Deno.mkdirSync(parent, { recursive: true });
  for (let i = 0;; i++) {
    const path = join(parent, i === 0 ? id : `${id}-${crypto.randomUUID().slice(0, 4)}`);
    try {
      Deno.mkdirSync(path);
      return path;
    } catch (e) {
      if (!(e instanceof Deno.errors.AlreadyExists) || i >= 20) throw e;
    }
  }
}

/** The folder a run of `sessionFile` goes in (`runDir`). */
function runParent(sessionFile: string | undefined, workdir: string): string {
  if (!sessionFile) return join(workdir, ".loom", "runs");
  // The session's OWN folder, whatever spelling named it. This used to key on the FILENAME matching
  // `conversation.jsonl`, so `--session ./notes.jsonl` threw its traces and logs into `.loom/runs`
  // while a normal session kept them beside the conversation — "where are the logs" having the two
  // answers that `main.ts` says were removed.
  const folder = join(sessionFile, "..");
  // EXCEPT a conversation file sitting DIRECTLY in `.loom/sessions` — which a `--session <path>.jsonl`
  // can still be — because that parent is shared by every session, so runs there would land among them.
  //
  // RESOLVED, because a PATH may be spelled relative to the process's cwd while `workdir` is absolute:
  // `--session .loom/sessions/notes.jsonl` from the workdir is that same file, and the string comparison
  // missed it, so the run landed in `.loom/sessions/run-<stamp>` — among the session folders, the one thing
  // this exception exists to prevent, and a run folder whose key nothing can upload (`trace_upload.ts`
  // `keyOf` names `sessions/<session>/<run>`, and `.loom/sessions/run-<stamp>` is neither that nor a run
  // with no session). MEASURED 2026-10-19 with `keyOf`/`routeKeyOf`: that spelling's key was REFUSED.
  if (resolve(folder) === resolve(join(workdir, DIR))) return join(workdir, ".loom", "runs");
  return folder;
}

/**
 * The creation instant encoded in an auto-assigned id, or undefined for a hand-named file.
 *
 * EXPORTED because it is how a ROW gets a created-at time without a second field anywhere: the id IS the
 * creation stamp (`newId`, and loombot's own stamp-and-bump in `registry.ts`), so the identity a person needs
 * to tell two similar rows apart is already in the string the session is addressed by.
 */
export function idTime(name: string): number | undefined {
  const m = name.match(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)/);
  if (!m) return undefined;
  const [, y, mo, d, h, mi, sec] = m;
  const t = Date.parse(`${y}-${mo}-${d}T${h}:${mi}:${sec}Z`);
  return Number.isNaN(t) ? undefined : t;
}

function exists(path: string): boolean {
  try {
    Deno.statSync(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * THE COMPACT TIMESTAMP — `20261001T035309` — that ids, archives and run folders are named from.
 *
 * EXPORTED because loombot names session ids with it too (`registry.ts`): one spelling of one idea, and a
 * second copy of a date format is exactly the kind of drift nobody notices until two ids of the same
 * session disagree.
 */
export function stamp(): string {
  return new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "");
}

function newId(): string {
  return `${stamp()}-${crypto.randomUUID().slice(0, 4)}`;
}

/**
 * A SESSION'S NAME: a LABEL, never an identifier. It is not unique, it is never a key, and it is never a
 * path — `loom-hq/docs/session-naming.md` is the whole argument, and the short version is that the ID identifies
 * (a compact timestamp, the conversation FOLDER) while the NAME describes (a short phrase a person reads
 * in a list). Two sessions may share a name, and that is the truth rather than a collision.
 *
 * IT LIVES HERE, BESIDE THE CONVERSATION, because the mechanism is SHARED: loombot renders the name for a
 * panel row and loom says which session it resumed, and both read the same rule and the same stored
 * value. Two front ends with two ideas of what a session is called is the drift this file exists to
 * prevent.
 */

/**
 * HOW LONG A NAME MAY BE — and the clamp IS the mechanism, not a request to the caller: a first request is
 * often a pasted paragraph and a row is one line.
 *
 * 48 characters or 7 words, WHICHEVER COMES FIRST, cut at a word boundary, NO ELLIPSIS. The row adds its
 * own when it needs one; an ellipsis STORED in the name would be counted against this same budget on every
 * later read, and would end up inside the data as a fact about the text.
 */
export const NAME_MAX_CHARS = 48;
export const NAME_MAX_WORDS = 7;

/**
 * WHERE A NAME CAME FROM, stored BESIDE it, and the reason it is a field rather than an assumption.
 *
 * A summarizer is a later upgrade (REV 2 in `loom-hq/docs/session-naming.md`): it replaces the name ONLY IF THE
 * USER HAS NOT SET ONE. Without this field the upgrade has to guess, and the first thing it guesses wrong
 * is somebody's rename — which is exactly why the field is written from day one, while every name is still
 * derived and the distinction costs nothing.
 */
export type NameFrom = "derived" | "user" | "summarized";

/** A session's name, and where it came from. */
interface SessionName {
  name: string;
  from: NameFrom;
}

/** The file a name is stored in, inside the session's OWN folder (the one named by the id). */
const NAME_FILE = "session.json";

/**
 * The name a request would be given: NORMALIZED, then CLAMPED. `""` when nothing survives, and every
 * caller must read that as "no name" — an empty name is a FAILURE, not a name that happens to be blank.
 *
 * The three normalizing steps are in the order of the failure each one prevents, and are applied in a
 * SMALL LOOP because they uncover each other: `\"hi there\".` is a quote, a period and a quote again.
 *
 *   - WHITESPACE, first: a pasted block is otherwise a name with line breaks in it, and no CSS makes that
 *     one line. Every run of it — newline, tab, the spaces around them — becomes ONE space.
 *   - SURROUNDING QUOTES or backticks: `"fix the flaky test"` is what a person copies out of a chat.
 *   - A TRAILING COLON OR PERIOD: how the first line of a message ends when it is a sentence.
 */
export function normalizeName(text: string): string {
  let out = text.replace(/\s+/g, " ").trim();
  const EDGE = /^[`"'\u2018\u2019\u201c\u201d]+|[`"'\u2018\u2019\u201c\u201d]+$/g;
  for (let pass = 0; pass < 3; pass++) {
    const before = out;
    out = out.replace(EDGE, "").trim();
    out = out.replace(/[:.]+$/, "").trim();
    if (out === before) break;
  }
  return out;
}

/**
 * The name cut to its budget: at most 7 words, at most 48 characters, at a WORD boundary.
 *
 * ONE case cannot end at a boundary and is cut hard instead: a single word longer than the character budget
 * — a pasted URL, a hash, a stack frame — where "the first 48 characters" is the only answer that keeps
 * the row to one line. Everything else stops BEFORE the word that would not fit, which is what makes the
 * result read as a phrase rather than as a truncation.
 */
function clampName(text: string): string {
  const words = text.split(" ").filter(Boolean);
  let out = "";
  for (const word of words) {
    const next = out ? out + " " + word : word;
    if (next.length > NAME_MAX_CHARS) return out || next.slice(0, NAME_MAX_CHARS);
    out = next;
    if (out.split(" ").length >= NAME_MAX_WORDS) break;
  }
  return out;
}

/**
 * The whole rule in one step: a request in, a name out (`""` when there is none).
 *
 * WHAT IS NOT ASKED HERE IS WHETHER THE REQUEST HAS SUBSTANCE. That question belongs to the SEARCH over a
 * conversation (`provenance.ts` `firstRequest`, `hasSubstance`), because only a search can skip a
 * throwaway and go on to the next request — and a name a PERSON typed is not a request at all: a rename to
 * "ok" is somebody's name for their session and this function's job is to normalize and clamp it, not to
 * argue with it.
 */
export function deriveName(request: string): string {
  return clampName(normalizeName(request));
}

/**
 * The file a session's name is stored in: `session.json` BESIDE its conversation, so it needs no index and
 * no second lookup — the folder IS the id, and both front ends can reach it from the path they already have.
 *
 * A conversation named by a PATH (`--resume ./notes.jsonl`) gets `notes.json` next to it. That is the same
 * rule, and it is the reason a name travels with the file rather than with a directory loombot happens to know.
 */
function nameFile(conversationFile: string): string {
  return join(conversationFile, "..", NAME_FILE);
}

/**
 * The stored name, or `undefined` when there is none to read.
 *
 * Tolerant on purpose — a name is a LABEL: a missing file, a hand-edited one or a field of the wrong type
 * costs the label and must never cost the conversation. A file with no `from` reads as `derived`, which is
 * the safe direction: an unlabelled name is not a user's name, so a summarizer may replace it.
 */
export function readName(conversationFile: string): SessionName | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(Deno.readTextFileSync(nameFile(conversationFile)));
  } catch {
    return undefined;
  }
  const o = raw as { name?: unknown; from?: unknown } | null;
  if (!o || typeof o.name !== "string" || !o.name) return undefined;
  const from = o.from === "user" || o.from === "summarized" ? o.from : "derived";
  return { name: o.name, from };
}

/**
 * Write a name beside the conversation. NOTHING THROWS: a read-only folder costs the label, and the label
 * is the one thing here that can be recomputed — the conversation cannot.
 */
export function writeName(conversationFile: string, n: SessionName): void {
  try {
    Deno.mkdirSync(join(conversationFile, ".."), { recursive: true });
    Deno.writeTextFileSync(nameFile(conversationFile), JSON.stringify(n) + "\n");
  } catch { /* read-only, or gone: the conversation is what matters */ }
}

/**
 * THE ROW, ON DISK: `row.json` beside `conversation.jsonl`, carrying the facts a LIST is made of.
 *
 * WHY IT EXISTS (card t20261109-144538-1c13, measured 2026-11-09): a list row used to be DERIVED by
 * parsing the conversation — `listSessions` read every line of every session to get a name, a turn count
 * and the latest request. One `listSessions` cost 34 ms over 14 sessions, and every listing paid it
 * again: a start-up with 200 sessions paid for 200 conversations before a row was drawn. **A closed
 * session does not change**, so the derivation belongs ON DISK — written when the conversation is written,
 * read instead of redone, and never computed twice for the same bytes.
 *
 * ONE WRITER, and it is the code that already owns the conversation: `appendSession` (a turn),
 * `writeSession` (compaction's rewrite), `archiveSession` (delete) and `renameSession` (the name).
 * Nothing else formats a row — the CLI's `/resume`, loombot's panel and its live rows all read a closed
 * session through `listSessions`, which prefers this file. A writer that finds no row does NOT invent
 * one: a new session's first listing parses once and writes the row from what it derived (see
 * `listSessions`), which is where the facts of a whole conversation are cheap to have.
 *
 * IT IS A CACHE AND SAYS SO. `conversation` stamps the file this row describes — its size and mtime — and
 * a reader uses the row only while the stamp still matches. So a conversation written by something that
 * does not maintain the row (an older build, another tool, a hand edit) is DETECTED rather than believed:
 * the reader falls back to the parse it always did and repairs the row.
 */
/**
 * 2 SINCE THE NAME STOPPED BEING "the first thing somebody typed": the name a row caches is produced by
 * `firstRequest`'s search, and a row written by version 1 was named by the first REQUEST whatever it was —
 * so on a session somebody started with "ok" or ".." the row holds a name this rule would not derive. A row
 * of an unknown version reads as ABSENT (`readRow`), which is the documented migration path and costs one
 * parse of each session, once; the parse writes the name the current rule gives.
 */
export const ROW_VERSION = 2;

/** The row file inside a session folder. */
const ROW = "row.json";

/** The facts a list row is made of — one session, as `listSessions` answers for it. */
export interface SessionRow {
  /** The row's own shape, so a later one is ignored rather than misread (`ROW_VERSION`). */
  version: number;
  /** What the row is called, and where that name came from (`NameFrom`: derived, user, summarized). */
  name: string;
  nameFrom: NameFrom;
  /** Requests a person has made — `requestCount`, the same rule an open session's row is counted by. */
  turns: number;
  /** The latest request, `lastRequest` — the line a row shows under its name. */
  last: string;
  /** The conversation is in a format this loom REFUSES to read; the row says so instead of a label. */
  unconverted: boolean;
  /** Last write, ms since epoch — the conversation's mtime when the row was written, and the sort key. */
  at: number;
  /** THE FILE THIS ROW DESCRIBES. Same bytes and same mtime, or the row is about something older. */
  conversation: { bytes: number; mtimeMs: number };
}

/** A conversation's size and mtime: the stamp that says whether a row is still about this file. */
interface ConvStamp {
  bytes: number;
  mtimeMs: number;
}

/** The row file for a conversation — the same "beside it" rule `session.json` follows. */
function rowFile(conversationFile: string): string {
  return join(conversationFile, "..", ROW);
}

/** The conversation's stamp, or `undefined` when there is no file to stamp. */
function convStamp(conversationFile: string): ConvStamp | undefined {
  try {
    const st = Deno.statSync(conversationFile);
    return { bytes: st.size, mtimeMs: st.mtime?.getTime() ?? 0 };
  } catch {
    return undefined;
  }
}

/**
 * The stored row, or `undefined` when there is none to read — tolerant for `readName`'s reason: this is a
 * CACHE, so a missing, hand-edited or half-written one must cost a re-parse and never a conversation.
 *
 * A row of an unknown `version` reads as ABSENT, so a later shape is ignored rather than misread. `at` is
 * required to equal the stamp's own mtime: "when was this last written" lives in two fields, so a row that
 * answers it two ways is a row with nothing to say.
 */
export function readRow(conversationFile: string): SessionRow | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(Deno.readTextFileSync(rowFile(conversationFile)));
  } catch {
    return undefined;
  }
  const o = raw as Record<string, unknown> | null;
  const conv = o?.conversation as Record<string, unknown> | undefined;
  if (
    !o || o.version !== ROW_VERSION || typeof o.name !== "string" || typeof o.last !== "string" ||
    typeof o.turns !== "number" || typeof o.unconverted !== "boolean" || typeof o.at !== "number" ||
    (o.nameFrom !== "derived" && o.nameFrom !== "user" && o.nameFrom !== "summarized") ||
    !conv || typeof conv.bytes !== "number" || typeof conv.mtimeMs !== "number" ||
    o.at !== conv.mtimeMs
  ) return undefined;
  return {
    version: ROW_VERSION,
    name: o.name,
    nameFrom: o.nameFrom,
    turns: o.turns,
    last: o.last,
    unconverted: o.unconverted,
    at: o.at,
    conversation: { bytes: conv.bytes, mtimeMs: conv.mtimeMs },
  };
}

/**
 * THE ONE GENERATOR for a row's facts — the writers call it, and so does `listSessions` on the one listing
 * that has to parse a session — so a row can never say something a parse of the same messages would not.
 * Never throws.
 *
 * The NAME is the caller's: `sessionName`'s answer (the user's override, a summary, the derived name), which
 * is the name's one rule — `listSessions` materializes and records exactly what it shows, and the WRITERS
 * record the same answer without creating `session.json` as a side effect of saving a conversation.
 */
function rowOf(
  msgs: readonly ChatMessage[],
  stamp: ConvStamp,
  named: SessionName | undefined,
  unconverted = false,
): SessionRow {
  // An unconverted conversation has no text anybody may classify, so it has no name either — the same
  // answer the unfiled list gives (`listSessions`).
  return {
    version: ROW_VERSION,
    name: named?.name ?? "",
    nameFrom: named?.from ?? "derived",
    turns: requestCount(msgs),
    last: lastRequest(msgs),
    unconverted,
    at: stamp.mtimeMs,
    conversation: { bytes: stamp.bytes, mtimeMs: stamp.mtimeMs },
  };
}

/**
 * Write the row. NOTHING THROWS, like `writeName`: a read-only session folder costs this row and nothing
 * else — the conversation is what matters, and a row that could not be written is simply re-derived by
 * the next listing.
 *
 * Not atomic (no temp file and rename, as `writeSession` needs): a crash mid-write can leave a torn row, and
 * a torn row is HARMLESS by construction — `readRow` answers absent for anything it cannot parse, so the
 * session lists by parsing and the row is rewritten on the way. Paying two syscalls per turn to make a cache
 * atomic would be the tail wagging the dog.
 */
function writeRow(conversationFile: string, row: SessionRow): void {
  try {
    Deno.mkdirSync(join(conversationFile, ".."), { recursive: true });
    Deno.writeTextFileSync(rowFile(conversationFile), JSON.stringify(row) + "\n");
  } catch { /* read-only, or gone: the conversation is what matters */ }
}

/**
 * THE ROW FOR THIS EXACT FILE, or `undefined` — the reader's whole rule in one function. A row is used only
 * while the conversation is the one it describes: same bytes, same mtime.
 */
function freshRow(conversationFile: string, stamp: ConvStamp): SessionRow | undefined {
  const row = readRow(conversationFile);
  if (!row) return undefined;
  if (row.conversation.bytes !== stamp.bytes || row.conversation.mtimeMs !== stamp.mtimeMs) {
    return undefined;
  }
  return row;
}

/** Drop a row, because the conversation it described is no longer there (`archiveSession`). */
function removeRow(conversationFile: string): void {
  try {
    Deno.removeSync(rowFile(conversationFile));
  } catch { /* nothing stored */ }
}

/**
 * Put a new name in the row, keeping the rest of it: a rename touches no message, so `turns`, `last` and
 * the stamp stay exactly as they were. No row means nothing to patch — the session is on the migration
 * path anyway, and the listing that parses it derives the same name from `session.json`.
 */
function patchRowName(conversationFile: string, n: SessionName | undefined): void {
  const row = readRow(conversationFile);
  if (!row) return;
  writeRow(conversationFile, { ...row, name: n?.name ?? "", nameFrom: n?.from ?? row.nameFrom });
}

/**
 * THE NAME'S RULE, PURE — no materializing write, and no conversation read when the caller has the messages.
 * `sessionName` below is this plus the write, and `row.json`'s generator is this plus nothing: one rule,
 * asked by three readers, so the row a list draws and the name `--resume` prints cannot diverge.
 */
function nameFor(
  conversationFile: string,
  stored: SessionName | undefined,
  msgs?: readonly ChatMessage[],
): SessionName | undefined {
  if (stored?.from === "user") return stored;
  let text: string;
  try {
    text = firstRequest(msgs ?? loadSession(conversationFile));
  } catch {
    // AN UNREADABLE CONVERSATION HAS NO NAME TO DERIVE FROM, so the stored one stands — nothing here can
    // say it is wrong (a torn file is not evidence about the name it was given).
    return stored;
  }
  const derived = deriveName(text);
  // A STORED SUMMARY OUTRANKS THE VERBATIM DERIVATION, including where there is none: it is the later
  // upgrade of the same name, and a summarizer is never demoted by the rule it replaces.
  if (stored?.from === "summarized") return stored;
  if (derived) return { name: derived, from: "derived" };
  // NOTHING IN THIS CONVERSATION CAN NAME IT — and that is an ANSWER, not a failure to have one: this
  // session has no name yet, and `undefined` is how one is said (the row says so, `registry.ts`).
  // `storedName` is what keeps a name an OLDER loom derived from a throwaway line from standing here.
  return storedName(stored);
}

/**
 * THE ONE RULE FOR A STORED NAME WITH NOTHING TO DERIVE FROM: a name somebody AUTHORED survives, a name
 * that was only DERIVED survives only while it still passes the rule that produced it.
 *
 * The distinction is the `from` field's whole purpose, and this is the second reader it serves (the first
 * is `nameFor` above). A DERIVED name is a CACHE of `firstRequest`'s search: "ok" and ".." are what that
 * search used to return, so a `session.json` written before the substance rule holds a name the rule now
 * refuses, and a row that read it back would put the throwaway on screen for the life of the session. A
 * `user` name is the person's whatever it says — "ok" renamed by hand is theirs and is never questioned —
 * and a `summarized` one was written by a model that read the conversation.
 *
 * `loombot/registry.ts` asks this of the name file when a CLOSED session's row gives none: the same
 * question, answered once, so a panel and a `--resume` notice cannot disagree about it.
 */
export function storedName(stored: SessionName | undefined): SessionName | undefined {
  if (!stored) return undefined;
  if (stored.from !== "derived") return stored;
  return hasSubstance(stored.name) ? stored : undefined;
}

/**
 * THE NAME FOR A SESSION. One function, so loombot's row and loom's resume notice cannot disagree.
 *
 * The rules, in the order they settle the answer:
 *
 *   1. A NAME THE USER SET IS RETURNED AS-IS and nothing overwrites it — not this, and not the summarizer
 *      that is coming. This is the whole reason `from` is stored.
 *   2. Otherwise the name is THE FIRST REQUEST WITH SUBSTANCE, normalized and clamped — the first thing
 *      somebody said that says what the work is, found by `firstRequest`, which skips a throwaway line
 *      (`ok`, `好的`, `..`) and goes on. A session begun with "ok" is named by the request after it.
 *   3. A stored SUMMARY outranks the verbatim derivation (it is the later upgrade of the same name), which
 *      is what keeps a summarizer from being demoted by the rule it replaces.
 *   4. NOTHING WITH SUBSTANCE ANYWHERE IS "NO NAME YET", not a failure and not a fallback to whatever a
 *      previous rule cached: `storedName` answers which stored names still stand — an authored one does,
 *      a `derived` one only while it passes the same rule.
 *
 * It MATERIALIZES the derived name — writes it, with `from: "derived"` — the first time it is read, because
 * the stored field has to record where the name came from from day one. Only when the value or the source
 * would CHANGE, so a poll in loombot rewrites nothing, and never over a `user` name.
 *
 * `msgs` is the caller's already-loaded transcript when it has one (loombot's `list()` walks every session
 * four times a second and must not read each file twice); without it the conversation is read here, and a
 * file that cannot be read leaves the stored name alone.
 */
export function sessionName(
  conversationFile: string,
  msgs?: readonly ChatMessage[],
): SessionName | undefined {
  const stored = readName(conversationFile);
  const named = nameFor(conversationFile, stored, msgs);
  // THE MATERIALIZING HALF, and only for a DERIVED name: a row written by `row.json`'s generator records
  // the same answer without this, so a WRITE never creates `session.json` as a side effect of saving a
  // conversation — the label is materialized when it is LISTED or NAMED, exactly as it was before.
  if (named?.from === "derived" && stored?.name !== named.name) {
    writeName(conversationFile, { name: named.name, from: "derived" });
  }
  return named;
}

/**
 * RENAME a session: what the panel's inline edit and nothing else calls.
 *
 * EMPTY CLEARS THE OVERRIDE, and that is the second half of the verb rather than an error: it puts the row
 * back to the name its own first request gives it, which is what somebody who clears the box means. The
 * cleared state is written out as a DERIVED name rather than by deleting the file, so the stored field goes
 * on saying where the name came from.
 *
 * The same normalize-and-clamp applies: a rename is subject to the row's budget too, since the row is one
 * line and a person typing a paragraph into it has not asked for a two-line name.
 */
export function renameSession(
  conversationFile: string,
  text: string,
  msgs?: readonly ChatMessage[],
): SessionName | undefined {
  const asked = deriveName(text);
  if (asked) {
    const set: SessionName = { name: asked, from: "user" };
    writeName(conversationFile, set);
    // THE ROW CARRIES THE NAME TOO, so a rename that stopped at `session.json` would leave the list showing
    // the old one until something re-parsed the conversation — and nothing re-parses it now that the row is
    // preferred. Both halves are written here, in the one verb that changes a name.
    patchRowName(conversationFile, set);
    return set;
  }
  try {
    Deno.removeSync(nameFile(conversationFile));
  } catch { /* nothing stored: the derived name is the answer either way */ }
  const back = sessionName(conversationFile, msgs);
  patchRowName(conversationFile, back);
  return back;
}

/**
 * WHICH SESSION A RUN IS IN, at both ends of it: the line a resume prints, and the line an interactive
 * run prints on the way out. HERE rather than inline in `main.ts` so the format is one thing a test can
 * read — the CLI is the half of the naming mechanism that has no browser to look at, and a session named
 * one way on the way in and another on the way out is exactly the drift these two functions prevent.
 *
 * The NAME is what a person recognizes and the ID is what `--resume` takes, so both are said, and the id
 * alone stands in for a session that has no name yet (a conversation made and not yet typed into).
 */
export function resumeNotice(
  named: SessionName | undefined,
  id: string,
  messages: number,
): string {
  return `[loom] resuming ${named ? `"${named.name}" ` : ""}(${id}) — ${messages} message(s)`;
}

/**
 * The mirror of `resumeNotice`, printed when an INTERACTIVE run ends: the session it was IN and the
 * command that comes back to it. Said after the session closes, so it names the one the run ENDED in —
 * `/new` can change it mid-run — and printed only if that session was written to at all: a run that
 * created nothing has nothing to come back to.
 */
export function endingNotice(named: SessionName | undefined, id: string): string {
  return `[loom] was in ${
    named ? `"${named.name}" ` : ""
  }(${id}) — resume it with: loom --resume ${id}`;
}
/**
 * HOW TO ADDRESS A SESSION ON THE COMMAND LINE, from the file it lives in.
 *
 * The standard layout is `<workdir>/.loom/sessions/<id>/conversation.jsonl`, so the ID is the folder's name
 * — which is what `--resume <id>` takes. Anything else (a conversation a wrapper pinned at a path) is
 * addressed by that path, and `--resume` takes it verbatim. Either answer fed back to `--resume` reaches the
 * same conversation, and that is the only property this needs to have.
 */
export function sessionId(sessionFile: string): string {
  return basename(sessionFile) === CONVO ? basename(join(sessionFile, "..")) : sessionFile;
}
function readDir(dir: string): Deno.DirEntry[] {
  try {
    return [...Deno.readDirSync(dir)];
  } catch {
    return [];
  }
}

/** One saved conversation, described well enough to pick from a list. */
export interface SessionInfo {
  path: string;
  /** The auto-assigned folder name. Never chosen by a person, so never meaningful — which
   * is why a picker shows the first message instead. */
  id: string;
  /** When it was started, ms since epoch. Shown, but not what orders the list. */
  created: number;
  /**
   * Last write, ms since epoch — and the ordering key.
   *
   * Starting `loom` with no `--session` is how you get back into a conversation you just left
   * (`sessionPath` picks the newest), so it has to mean **the one you were last
   * in**. Ordering by creation instead would send you to a session you happened to start
   * later in the day and had already finished with.
   */
  at: number;
  turns: number;
  /**
   * The LATEST request, which is what identifies a conversation to the person coming back to it.
   *
   * It was the opening one, and that is the wrong end of a session that has moved on: a thread begun
   * with "how is loadSkills used?" and last used to ask about a colour was labelled by the question
   * from two days ago, so it read as somebody else's conversation. Reported as "I cannot find it under
   * /resume". `used <time>` is already about recency; the label may as well agree with it.
   */
  last: string;
  /**
   * THE SESSION'S NAME — the first request, normalized and clamped, or whatever the user renamed it to.
   *
   * A picker shows this rather than the id, which nobody can read: an id like `20260905T234501-8b40`
   * distinguishes folders, and the name is what distinguishes conversations. `last` stays beside it
   * because the two answer different questions — what this session IS, and what it is doing now.
   *
   * `""` for a conversation that cannot be read (an old-format file) or has no human request in it yet.
   */
  name: string;
}

/**
 * Every session in a workdir, newest first.
 *
 * Each entry carries the first thing *you* said, because an id like `20260905T234501-8b40`
 * distinguishes files but not conversations — nobody remembers which timestamp was the one
 * about rate limits.
 *
 * Corrupt or empty files are listed with `turns: 0` rather than skipped: hiding a file you
 * can see on disk is worse than showing it as empty.
 */
export function listSessions(workdir: string): SessionInfo[] {
  const dir = join(workdir, DIR);
  const out: SessionInfo[] = [];
  for (const e of readDir(dir)) {
    // FOLDERS ONLY, and that is not tidiness: `sessionPath` resolves a name to a folder, so listing a
    // flat file would offer a row that opening by name cannot reach — it would start a new, empty
    // conversation instead. A file directly in here (including a stray `.jsonl`) is skipped.
    const path = e.isDirectory ? join(dir, e.name, CONVO) : "";
    if (!path || !exists(path)) continue;
    let at = 0, born = 0, stamp: ConvStamp | undefined;
    try {
      const st = Deno.statSync(path);
      at = st.mtime?.getTime() ?? 0;
      born = st.birthtime?.getTime() ?? 0;
      stamp = { bytes: st.size, mtimeMs: at };
    } catch { /* vanished between readDir and stat */ }
    // THE ROW, WHEN IT IS STILL ABOUT THIS FILE — and then not one line of the conversation is read.
    // This is the owner's point (card t20261109-144538-1c13): a CLOSED session does not change, so its
    // row is derived once and read from then on. The unconverted label is applied HERE, in the one place
    // that turns a stored row into a line; the row keeps the raw `lastRequest` text and the flag beside it.
    const kept = stamp ? freshRow(path, stamp) : undefined;
    if (kept) {
      out.push({
        path,
        id: e.name,
        created: idTime(e.name) ?? (born || at),
        at,
        turns: kept.turns,
        last: kept.unconverted ? UNCONVERTED_LABEL : kept.last,
        name: kept.unconverted ? "" : kept.name,
      });
      continue;
    }
    // NO ROW, OR ONE ABOUT A DIFFERENT FILE: THE MIGRATION PATH, and it is deliberately the old one.
    // A session written before `row.json` existed, by an older loom, or by another tool that owns its own
    // conversations, is still listed by PARSING it — the list never depends on the row being there, and a
    // conversation nothing has touched keeps that promise. The parse is then WRITTEN DOWN (below), which
    // is what ends the migration for that session: the next listing reads the row instead.
    // An unconverted file is still LISTED — a row is how a person finds it — but says what it is rather
    // than a label derived from text nobody may classify any more.
    let msgs: ChatMessage[] = [];
    let unconverted = false;
    try {
      msgs = loadSession(path);
    } catch (e) {
      // Corrupt (a torn last line from a kill mid-append, say): listed with turns 0, as the doc above
      // promises. A throw here took the whole list down — the interactive default, /resume, and loombot's
      // session rows — over one file.
      if (e instanceof UnconvertedConversationError) unconverted = true;
    }
    // THE ONE GENERATOR, given the messages this already read: the name from `sessionName` (the
    // materializing half included, as it has always been on this path — a list is where a derived name is
    // written to `session.json`), the count and the last request from the same rule an open session's row
    // uses. `row` is absent only when the file vanished between `readDir` and the stat, and then the three
    // values below are the ones this function computed for itself.
    const named = unconverted ? undefined : sessionName(path, msgs);
    const row = stamp ? rowOf(msgs, stamp, named, unconverted) : undefined;
    out.push({
      path,
      id: e.name,
      // The id embeds the moment it was created, which beats birthtime: it is the same on
      // every filesystem and survives a copy.
      created: idTime(e.name) ?? (born || at),
      at,
      turns: row ? row.turns : requestCount(msgs),
      last: unconverted
        ? UNCONVERTED_LABEL
        // The last request you made — ONE rule, shared with loombot's live rows (`lastRequest`).
        : (row ? row.last : lastRequest(msgs)),
      // THE NAME, from the same messages this just read: `sessionName` gets them rather than reading the
      // file a second time, and it writes the derived name out the first time it is asked (see there).
      // An unconverted file has no text anybody may classify, so it has no name either.
      name: unconverted ? "" : (row ? row.name : (named?.name ?? "")),
    });
    // AND THE DERIVATION IS WRITTEN DOWN — the migration's other half. Writing from a READ is the trade
    // `sessionName` already makes with `session.json` (a label materialized on first need), and it is made
    // HERE because this is where the facts of the whole conversation were just paid for: there is no
    // migration command and no start-up sweep, and a session that gains nothing (a folder that vanished, a
    // torn file) simply stays on the parse path. `writeRow` never throws, so a read-only folder lists.
    if (row) writeRow(path, row);
  }
  return out.sort((a, b) => b.at - a.at);
}

/**
 * Replace the file with `msgs` — used when compaction has REPLACED the head of the transcript
 * rather than added to it.
 *
 * Append cannot express that: compaction summarises the older ~60% and keeps the rest verbatim, so
 * the preserved tail is already in the file BEFORE the summary would land at the end. A loader
 * reading "from the last summary onward" would find the summary and none of the tail. Expressing it
 * as an append needs a per-compaction file offset, re-based every time (a second compaction indexes
 * an already-compacted array) — which leaves two readings of one file, the raw lines and the
 * effective conversation, for every reader to disambiguate. A rewrite keeps one invariant: the file
 * is the conversation the agent holds.
 *
 * Nothing is lost. The messages this drops were archived verbatim to `<agent>/trace/history-<n>.jsonl`
 * BEFORE the summariser ran, so they survive even a failed summary.
 *
 * Temp file plus rename, because the append it replaces was crash-safe by construction — a crash
 * cost at most the turn in flight. `rename` within a directory is atomic, so that still holds: a
 * reader sees either the old conversation or the new one, never a half-written file.
 */
export function writeSession(path: string, msgs: ChatMessage[]): void {
  const dir = join(path, "..");
  Deno.mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.${crypto.randomUUID()}.tmp`);
  Deno.writeTextFileSync(
    tmp,
    msgs.map((m) => JSON.stringify(m)).join("\n") + (msgs.length ? "\n" : ""),
  );
  Deno.renameSync(tmp, path);
  // THE ROW MOVES WITH THE BYTES, from the messages just written — so compaction's rewrite cannot leave a
  // row describing the transcript it replaced. The stamp is taken AFTER the rename, so it is this file's.
  const stamp = convStamp(path);
  if (stamp) writeRow(path, rowOf(msgs, stamp, nameFor(path, readName(path), msgs)));
}

/** The saved messages, or `[]` when there is nothing there — so "resume if it exists"
 * needs no separate stat. */
export function loadSession(path: string): ChatMessage[] {
  return trim(readSession(path));
}

/**
 * The file's messages exactly as stored — UNTRIMMED, but refused like `loadSession` if unconverted.
 *
 * For the one caller that must know what `trim` dropped: a resume appends after the file's last line, so
 * a dropped orphan left on disk would sit in front of every later turn (`Session.open`).
 */
export function readSession(path: string): ChatMessage[] {
  let body: string;
  try {
    body = Deno.readTextFileSync(path);
  } catch {
    return [];
  }
  const msgs = body.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
  // REFUSED, not guessed at: a file from before `from` existed says what the file is (`../provenance.ts`).
  assertAuthored(msgs, path);
  return msgs;
}

/**
 * A `--task-file` whose name ends in `.jsonl` is a CONVERSATION (`isConversationTaskFile`): loom's own
 * `conversation.jsonl`, read by the same rules a resume reads it by — one message per line, every message
 * carrying its `from` (an old-format file is the same `UnconvertedConversationError` `readSession` throws)
 * — so a fixture can be recorded from a real session and trimmed rather than hand-written. Its LAST
 * message is the live request (`request`, sent as the task); everything before it (`seed`) is put where a
 * restored conversation goes, so starting from it is a RESUME followed by that request.
 *
 * STRICTER than a resume in one way, on purpose. A resume HEALS an unanswered tool call (`trim` supplies a
 * result saying none was recorded) because a crash is the ordinary way a real file gets one. A fixture has
 * no crash to excuse it: an unanswered call, a result that answers nothing, or a missing/duplicate id is a
 * mistake in the sample, and healing it would quietly change what the sample says happened. So every one
 * is a `UsageError` (exit 2) naming the file's LINE (1-based, counting every line, blank ones included) —
 * never a request the provider refuses. The pairing rule is the send-time guard's own (`pairToolCalls`),
 * so the loader and the wire cannot disagree about what "paired" means. A file whose last message is not
 * a USER message with text in it has no request to send, and is refused the same way.
 *
 * NOT checked, and cannot be: that the conversation agrees with the disk the run starts on. A seeded turn
 * that read a file is only true if the fixture holds that file — the sample author's job (`loom --help`).
 */
/** The rule, by EXTENSION only — the content is never sniffed, so a `.txt` holding JSON stays text. */
export function isConversationTaskFile(path: string): boolean {
  return path.endsWith(".jsonl");
}

export function loadTaskConversation(path: string): { seed: ChatMessage[]; request: string } {
  const bad = (what: string) => new UsageError(`--task-file ${path}: ${what}`);
  let body: string;
  try {
    body = Deno.readTextFileSync(path);
  } catch (e) {
    throw new UsageError(`cannot read --task-file ${path}: ${e instanceof Error ? e.message : e}`);
  }
  const msgs: ChatMessage[] = [];
  const lineOf: number[] = [];
  body.split("\n").forEach((text, i) => {
    if (!text.trim()) return;
    let m: unknown;
    try {
      m = JSON.parse(text);
    } catch (e) {
      throw bad(`line ${i + 1} is not JSON (${e instanceof Error ? e.message : e})`);
    }
    if (!m || typeof m !== "object" || Array.isArray(m)) {
      throw bad(`line ${i + 1} is not a message`);
    }
    msgs.push(m as ChatMessage);
    lineOf.push(i + 1);
  });
  if (!msgs.length) throw bad("holds no messages — a conversation ends in the request to send");
  for (let k = 0; k < msgs.length; k++) {
    // The resume rule, with the FILE's line rather than the message's index.
    if (!isAuthored(msgs[k])) throw new UnconvertedConversationError(path, lineOf[k]);
    // A conversation file never holds the prompt: it is rebuilt at every start, which is what lets an
    // edited one take effect. One here would be sent as a second system message.
    if (msgs[k].role === "system") {
      throw bad(
        `line ${
          lineOf[k]
        } is a system message; a conversation file holds none (the prompt is rebuilt)`,
      );
    }
  }
  // IDS first: the pairing rule matches by id, so a missing or reused one would pair by accident.
  const seen = new Map<string, number>();
  for (let k = 0; k < msgs.length; k++) {
    const m = msgs[k];
    if (m.role === "tool" && (typeof m.tool_call_id !== "string" || !m.tool_call_id)) {
      throw bad(`line ${lineOf[k]} is a tool result with no tool_call_id`);
    }
    const calls: { id?: unknown }[] = m.role === "assistant" ? m.tool_calls ?? [] : [];
    for (const c of calls) {
      if (typeof c.id !== "string" || !c.id) {
        throw bad(`line ${lineOf[k]} has a tool call with no id`);
      }
      const was = seen.get(c.id);
      if (was !== undefined) {
        throw bad(`line ${lineOf[k]} reuses tool call id ${c.id} (first used on line ${was})`);
      }
      seen.set(c.id, lineOf[k]);
    }
  }
  const paired = pairToolCalls(msgs);
  if (paired.messages !== msgs) {
    for (let o = 0; o < paired.messages.length; o++) {
      const from = paired.origin[o];
      if (from === -1) {
        // A synthesised result: the call it answers belongs to the nearest assistant turn above it.
        const id = paired.messages[o].tool_call_id;
        const at = msgs.findIndex((m) =>
          (m.tool_calls ?? []).some((c: { id: string }) => c.id === id)
        );
        throw bad(
          `line ${
            lineOf[at]
          } calls a tool (id ${id}) whose result is not on the lines right after it`,
        );
      }
      if (paired.rewritten.has(o)) {
        throw bad(
          `line ${lineOf[from]} is a tool result (tool_call_id ${
            msgs[from].tool_call_id
          }) that answers no call right before it`,
        );
      }
    }
  }
  // The LIVE request: the last message, and it must be the person's. Anything else — an assistant
  // reply, a tool result — leaves nothing to send, and guessing one would be a request nobody wrote.
  const last = msgs[msgs.length - 1];
  const at = lineOf[msgs.length - 1];
  if (last.role !== "user") {
    throw bad(
      `line ${at} is the last message and its role is ${last.role}; the last must be a USER message — the request this run answers`,
    );
  }
  // Sent as the task, which is text: a string, or text parts (joined). An image or other part has no
  // task form, so it is refused rather than dropped.
  const parts: { type?: string; text?: unknown }[] = Array.isArray(last.content)
    ? last.content
    : [];
  const request = typeof last.content === "string"
    ? last.content
    : parts.length && parts.every((p) => p?.type === "text" && typeof p.text === "string")
    ? parts.map((p) => p.text).join("\n")
    : undefined;
  if (request === undefined) {
    throw bad(`line ${at} is the request, and its content is not text (a string or text parts)`);
  }
  if (!request.trim()) throw bad(`line ${at} is the request, and it is empty`);
  return { seed: msgs.slice(0, -1), request };
}

/**
 * ANSWER every tool call whose result never landed — never cut.
 *
 * Ending a session with `/restart` or Ctrl-D always leaves a complete turn, but a *crashed* process can
 * stop between an assistant's `tool_calls` and its `tool` replies, and a provider refuses a history with
 * a call that has no result. This used to CUT the last tool-call turn when it was open — and with it
 * every message after it: a user message and a reply after the orphan were silently lost (measured
 * through `writeSession`/`loadSession`: six messages came back as one). And it looked only at the LAST
 * tool-call turn, so an orphan further up survived to the wire.
 *
 * Now each missing result is SUPPLIED, right after the results that did land, in the words the send-time
 * pairing guard uses (`providers/rejection.ts` `NO_RESULT`) — so the model's context, the file (which
 * `Session.open` rewrites when this changes the length) and the request all say the same thing, and
 * nothing the model or the person wrote is dropped. The guard stays as the backstop for whatever reaches
 * a provider without passing through here. Returns the input array itself when nothing was open.
 */
export function trim(msgs: ChatMessage[]): ChatMessage[] {
  let out: ChatMessage[] | undefined;
  for (let i = 0; i < msgs.length; i++) {
    const calls: { id: string; function?: { name?: string }; name?: string }[] =
      msgs[i].role === "assistant" ? msgs[i].tool_calls ?? [] : [];
    if (!calls.length) {
      out?.push(msgs[i]);
      continue;
    }
    let j = i + 1;
    const answered = new Set<string>();
    for (; j < msgs.length && msgs[j].role === "tool"; j++) answered.add(msgs[j].tool_call_id);
    const open = calls.filter((c) => !answered.has(c.id));
    if (open.length && !out) out = msgs.slice(0, i);
    if (out) {
      out.push(...msgs.slice(i, j));
      for (const c of open) {
        out.push({
          role: "tool",
          from: "tool",
          name: c.function?.name ?? c.name,
          tool_call_id: c.id,
          content: NO_RESULT,
        });
      }
    }
    i = j - 1;
  }
  return out ?? msgs;
}

/**
 * WAS THIS `repl_run` CODE RUN, AND DID IT ANSWER? True when an assistant turn in `history` called `repl_run` with
 * exactly `code` AND a `tool` reply to that call carries a REAL result — not `NO_RESULT`, the words `trim` supplies
 * for a call a crash cut off before its result. A front end asks it of the conversation it opens, for an opening call
 * that is made once per conversation (`library.ts` `TASK_ENTRY_CALL`): a call with no real result is made again, so
 * the model reads the result rather than only "no result was recorded". Trimmed or not, the answer is the same.
 */
export function answered(history: ChatMessage[], code: string): boolean {
  const ids = new Set<string>();
  for (const m of history) {
    for (const c of m.role === "assistant" ? m.tool_calls ?? [] : []) {
      try {
        if (JSON.parse(c.function?.arguments ?? "").code === code) ids.add(c.id);
      } catch { /* not a repl_run body */ }
    }
  }
  return history.some((m) =>
    m.role === "tool" && ids.has(m.tool_call_id) && m.content !== NO_RESULT
  );
}

/**
 * ARCHIVE A CONVERSATION BESIDE ITSELF: `conversation.jsonl` becomes `<kind>-<stamp>.jsonl` in the same
 * folder, and the archive's path comes back. `undefined` when there was nothing on disk to move.
 *
 * ONE CALLER SINCE 2026-10-01: deleting a session takes it off the panel for good (`kind: "deleted"`, from
 * loombot). It used to have a second — `/clear`, which emptied a conversation you were still in — and that
 * verb is gone from both front ends, because a session is CREATED rather than emptied. The `kind` argument
 * stays: the archive's name is what a person reads on disk to see why a conversation ended.
 *
 * Archive rather than truncate, for the same reason compaction writes `trace/history-<n>.jsonl` before
 * it summarises: the context the model carries and the record of what happened are different things, and
 * only the first is what an empty conversation is for. A verb that destroyed the record would be the one
 * command in loom you could not undo.
 *
 * THE PICTURES STAY (`loom/shown.ts`, C2 in `tracking:on-disk-layout`, decided
 * 2026-09-25). The archive's messages carry the same `shown` maps, naming files in `shown/` — a clear that
 * deleted them left an archive pointing at pictures that were gone (measured). Deleting the conversation
 * FOLDER is how a person removes them.
 */
export function archiveSession(path: string, kind: string): string | undefined {
  if (!exists(path)) return undefined;
  // NEVER onto an existing archive: the stamp is to the second, and a rename REPLACES — two clears in one
  // second used to destroy the first archive. A hard link refuses an existing name, atomically.
  const base = join(path, "..", kind + "-" + stamp());
  for (let n = 1;; n++) {
    const archive = n === 1 ? base + ".jsonl" : base + "-" + n + ".jsonl";
    try {
      Deno.linkSync(path, archive);
    } catch (e) {
      if (e instanceof Deno.errors.AlreadyExists) continue;
      throw e;
    }
    Deno.removeSync(path);
    // THE ROW GOES WITH THE CONVERSATION it described: there is no session left to draw a row for, and a
    // row naming a file that is gone is the one thing this cache must never be.
    removeRow(path);
    return archive;
  }
}

/**
 * Append-only: a turn is written once and never rewritten, so cost is O(new) whatever the
 * length of the conversation.
 *
 * Sync on purpose. It runs on the handoff path, between provider calls, where a few KB
 * costs nothing — and being sync is what makes it safe against `Deno.exit` and removes any
 * need to serialise two quick handoffs against each other.
 *
 * ROLLED BACK WHEN THE WRITE FAILS, so that "a crash costs at most the turn in flight" (see `writeSession`)
 * is true of a FULL DISK as well: half a line of JSON is what the next `--resume` would parse. The rule
 * is stated once in `append.ts`, where the trace file uses the same one.
 *
 * THE ERROR IS STILL THROWN — a save that did not happen must not look like one — and what the rollback
 * buys the caller is that the file is EXACTLY what it was, so nothing needs repairing and the next save
 * can simply write these messages again.
 */
export function appendSession(path: string, msgs: ChatMessage[]): void {
  if (!msgs.length) return;
  // BEFORE the write, because that is the file these messages are being added to: the stamp is what says
  // whether the row on disk still describes it (see `updateRowOnAppend`).
  const before = convStamp(path);
  appendWhole(path, msgs.map((m) => JSON.stringify(m)).join("\n") + "\n");
  updateRowOnAppend(path, msgs, before);
}

/**
 * KEEP THE ROW TRUE ACROSS AN APPEND — without reading the conversation, which is the whole point of
 * appending being O(new) rather than O(the file).
 *
 * The row is updated by ARITHMETIC on what it already says, so it is only worth anything when the row is
 * provably about the file being appended to: the same bytes, the same mtime, taken before the write. Three
 * cases, and each one is a decision:
 *
 *   - THE FILE WAS EMPTY (or did not exist): after this append it holds EXACTLY these messages, so the row
 *     is derived WHOLE by the one generator — the same call `writeSession` makes, and the reason a brand
 *     new session's first turn needs no parse at all.
 *   - NO ROW, OR ONE ABOUT SOMETHING ELSE: nothing is written. Someone else is writing this conversation
 *     (an older build, another tool) or the row was never made, and guessing would turn a guess into a
 *     fact: the stamp stays stale, the next listing parses, and IT writes the row.
 *   - A CONVERSATION THIS BUILD CANNOT READ (`unconverted`): also left alone. Nothing may classify that
 *     file, so nothing may count its turns either.
 */
function updateRowOnAppend(
  conversationFile: string,
  msgs: readonly ChatMessage[],
  before: ConvStamp | undefined,
): void {
  const after = convStamp(conversationFile);
  if (!after) return;
  if (!before || before.bytes === 0) {
    writeRow(
      conversationFile,
      rowOf(msgs, after, nameFor(conversationFile, readName(conversationFile), msgs)),
    );
    return;
  }
  const row = freshRow(conversationFile, before);
  if (!row || row.unconverted) return;
  // A name that was empty when the row was made is answered by the name's own rule now that there are
  // words to name it with — and only then: a name already there does not change on an append.
  const named = row.name ? undefined : sessionName(conversationFile, msgs);
  writeRow(conversationFile, {
    ...row,
    name: named?.name ?? row.name,
    nameFrom: named?.from ?? row.nameFrom,
    turns: row.turns + requestCount(msgs),
    // The label moves only when these messages carry one: a chunk of replies and tool results says
    // nothing about what the conversation is about (`labelsRequest`, the rule `lastRequest` searches by).
    last: msgs.some(labelsRequest) ? lastRequest(msgs) : row.last,
    at: after.mtimeMs,
    conversation: after,
  });
}
