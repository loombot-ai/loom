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
  isAuthored,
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
 * **NO `mode` PARAMETER ANY MORE**, because the mode no longer decides anything here: a task run and an
 * interactive one both start fresh when nothing was asked, and a task run that explicitly asks for a
 * session gets it. That asymmetry existed only because an absent flag meant "the newest", and its old
 * reason goes with it — a gym now gets a clean slate by DEFAULT rather than by having no way to ask.
 *
 * A session is a **folder** — `<id>/conversation.jsonl` — so that a run's traces and logs sit beside the
 * conversation they belong to (see `runDir`). That is the ONLY layout: the flat `<id>.jsonl` files from
 * before it were read for a while so a layout change would not strand a conversation somebody was in, and
 * Xiaohu ended that on 2026-09-23 — "we don't need to support legacy layout". Verified empty first: zero
 * flat files anywhere under his home, against 22 folder sessions.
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
 * Where THIS run's artifacts go: `<session>/<run-id>/` with `logs/` under it.
 *
 * Per run, not per session, because they have different lifetimes — a session spans every
 * resume and `/restart`, while traces and logs describe one process. Sharing one directory
 * across runs is what made each run overwrite the last one's traces.
 */
export function runDir(sessionFile: string | undefined, workdir: string): string {
  const id = `run-${stamp()}`;
  if (!sessionFile) return join(workdir, ".loom", "runs", id);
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
  if (resolve(folder) === resolve(join(workdir, DIR))) return join(workdir, ".loom", "runs", id);
  return join(folder, id);
}

/**
 * The creation instant encoded in an auto-assigned id, or undefined for a hand-named file.
 *
 * EXPORTED because it is how a ROW gets a created-at time without a second field anywhere: the id IS the
 * creation stamp (`newId`, and loomd's own stamp-and-bump in `registry.ts`), so the identity a person needs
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
 * EXPORTED because loomd names session ids with it too (`registry.ts`): one spelling of one idea, and a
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
 * IT LIVES HERE, BESIDE THE CONVERSATION, because the mechanism is SHARED: loomd renders the name for a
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

/** The whole rule in one step: a request in, a name out (`""` when there is none). */
export function deriveName(request: string): string {
  return clampName(normalizeName(request));
}

/**
 * The file a session's name is stored in: `session.json` BESIDE its conversation, so it needs no index and
 * no second lookup — the folder IS the id, and both front ends can reach it from the path they already have.
 *
 * A conversation named by a PATH (`--resume ./notes.jsonl`) gets `notes.json` next to it. That is the same
 * rule, and it is the reason a name travels with the file rather than with a directory loomd happens to know.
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
 * THE NAME FOR A SESSION. One function, so loomd's row and loom's resume notice cannot disagree.
 *
 * The rules, in the order they settle the answer:
 *
 *   1. A NAME THE USER SET IS RETURNED AS-IS and nothing overwrites it — not this, and not the summarizer
 *      that is coming. This is the whole reason `from` is stored.
 *   2. Otherwise the name is the FIRST REQUEST, normalized and clamped — the real name from the moment the
 *      session exists, so naming is complete and shippable on its own with no model call and no waiting.
 *   3. A stored SUMMARY outranks the verbatim derivation (it is the later upgrade of the same name), which
 *      is what keeps a summarizer from being demoted by the rule it replaces.
 *   4. ANYTHING EMPTY AFTER NORMALIZING IS A FAILURE, NOT A NAME, so whatever was stored stands.
 *
 * It MATERIALIZES the derived name — writes it, with `from: "derived"` — the first time it is read, because
 * the stored field has to record where the name came from from day one. Only when the value or the source
 * would CHANGE, so a poll in loomd rewrites nothing, and never over a `user` name.
 *
 * `msgs` is the caller's already-loaded transcript when it has one (loomd's `list()` walks every session
 * four times a second and must not read each file twice); without it the conversation is read here, and a
 * file that cannot be read leaves the stored name alone.
 */
export function sessionName(
  conversationFile: string,
  msgs?: readonly ChatMessage[],
): SessionName | undefined {
  const stored = readName(conversationFile);
  if (stored?.from === "user") return stored;
  let text = "";
  try {
    text = firstRequest(msgs ?? loadSession(conversationFile));
  } catch { /* an unreadable conversation has no name to derive from; whatever is stored stands */ }
  const derived = deriveName(text);
  if (!derived) return stored;
  if (stored?.from === "summarized") return stored;
  if (stored?.name !== derived) writeName(conversationFile, { name: derived, from: "derived" });
  return { name: derived, from: "derived" };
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
    return set;
  }
  try {
    Deno.removeSync(nameFile(conversationFile));
  } catch { /* nothing stored: the derived name is the answer either way */ }
  return sessionName(conversationFile, msgs);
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
    let at = 0, born = 0;
    try {
      const st = Deno.statSync(path);
      at = st.mtime?.getTime() ?? 0;
      born = st.birthtime?.getTime() ?? 0;
    } catch { /* vanished between readDir and stat */ }
    // An unconverted file is still LISTED — a row is how a person finds it — but says what it is rather
    // than a label derived from text nobody may classify any more.
    let msgs: ChatMessage[] = [];
    let unconverted = false;
    try {
      msgs = loadSession(path);
    } catch (e) {
      // Corrupt (a torn last line from a kill mid-append, say): listed with turns 0, as the doc above
      // promises. A throw here took the whole list down — the interactive default, /resume, and loomd's
      // session rows — over one file.
      if (e instanceof UnconvertedConversationError) unconverted = true;
    }
    out.push({
      path,
      id: e.name,
      // The id embeds the moment it was created, which beats birthtime: it is the same on
      // every filesystem and survives a copy.
      created: idTime(e.name) ?? (born || at),
      at,
      turns: requestCount(msgs),
      last: unconverted
        ? UNCONVERTED_LABEL
        // The last request you made — ONE rule, shared with loomd's live rows (`lastRequest`).
        : lastRequest(msgs),
      // THE NAME, from the same messages this just read: `sessionName` gets them rather than reading the
      // file a second time, and it writes the derived name out the first time it is asked (see there).
      // An unconverted file has no text anybody may classify, so it has no name either.
      name: unconverted ? "" : sessionName(path, msgs)?.name ?? "",
    });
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
 * Nothing is lost. The messages this drops were archived verbatim to `<agent>/trace/compacted-<n>.jsonl`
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
 * ARCHIVE A CONVERSATION BESIDE ITSELF: `conversation.jsonl` becomes `<kind>-<stamp>.jsonl` in the same
 * folder, and the archive's path comes back. `undefined` when there was nothing on disk to move.
 *
 * ONE CALLER SINCE 2026-10-01: deleting a session takes it off the panel for good (`kind: "deleted"`, from
 * loomd). It used to have a second — `/clear`, which emptied a conversation you were still in — and that
 * verb is gone from both front ends, because a session is CREATED rather than emptied. The `kind` argument
 * stays: the archive's name is what a person reads on disk to see why a conversation ended.
 *
 * Archive rather than truncate, for the same reason compaction writes `trace/compacted-<n>.jsonl` before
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
  appendWhole(path, msgs.map((m) => JSON.stringify(m)).join("\n") + "\n");
}
