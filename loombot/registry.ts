// `loombot` — many agents, many people, over HTTP.
//
// **The scope boundary is the point of a second binary** (Xiaohu, 2026-09-17): `loom` is one agent, one
// conversation, your terminal; `loombot` is many agents served over HTTP. Keeping them separate decides a
// class of argument in advance — multi-tenancy, auth, listing, idle collection all belong here and never
// muddy `loom` — and it keeps `loom` a small single-agent tool rather than one growing server flags.
//
// Everything below the entry point is SHARED: `Agent`, the renderer, the projection. Two binaries, one
// library. Two binaries, one library, and the tests exercise `serveRegistry` directly rather than through a
// second entry point — `loom --serve` is GONE, and a comment promising it was stale.
import { type HomeArg, homeOf } from "../loom/home.ts";
import {
  configPath,
  loadConfig,
  type LoomConfig,
  resolveProvider,
} from "../loom/providers/config.ts";
import { dirname, join, resolve } from "@std/path";
import { type Handoff, Session as Agent } from "../loom/session.ts";
import {
  emptyInventory,
  type Inventory,
  plusInventory,
  type ShutdownReport,
} from "../loom/shutdown.ts";
import {
  archiveSession,
  deriveName,
  idTime,
  listSessions,
  loadSession,
  type NameFrom,
  readName,
  renameSession,
  sessionName,
  stamp,
  storedName,
  writeName,
} from "../loom/sessions.ts";
import { pruneLine, pruneRuns } from "../loom/prune_runs.ts";
import { shownDir, writeSnapshot } from "../loom/shown.ts";
import type { ChatMessage } from "../loom/providers/types.ts";
import {
  hasSubstance,
  lastRequest,
  requestCount,
  UnconvertedConversationError,
} from "../loom/provenance.ts";
import { type SessionState, stateOf } from "./state.ts";
import { type ImageSnapshots, projectRich, type WebItem, welcomeItem } from "./web_items.ts";
import {
  appendNotices,
  clearNotices,
  newestAt,
  type NoticeRecord,
  noticesFile,
  readNotices,
} from "./notices.ts";
import { RegisteredApps } from "./registered.ts";

/** Where sessions live under a workdir — the one place this path is spelled. */
const SESSIONS_DIR = ".loom/sessions";
/** The session model choice: a spec, one line, beside the conversation (`modelFile`). */
export const MODEL_FILE = "model";

/** Marks the FOLDER shape: a session directory holds its conversation under this name. */
const CONVO_DIR_MARKER = "conversation.jsonl";

// **THE `loombot/` TRANSCRIPT MIGRATION IS GONE, WITH THE INDEX IT RAN FOR** (2026-11-08). It existed to move
// `<dir>/.loom/sessions/loombot/` — the one fixed folder name every directory shared before a session had its
// own — to a session's own folder, the first time the INDEX adopted that row. There is no index and therefore
// no row to move it to. Such a folder is now simply a SESSION named `loombot`: it holds a conversation, the
// disk says so, the panel lists it and `loom --resume loombot` reopens it.

/**
 * What a row says when its session has no name at all: a conversation folder with a file in it and no
 * human request — a session the CLI created and nobody has typed into, or one whose messages were all
 * loom's own. NOT "(nothing said yet)": that string described a session that existed before anybody had
 * said anything, which lazy creation removed.
 */
const UNNAMED = "(unnamed)";

/**
 * What a row says when the conversation HAS substance in it and none of it can name the session: the first
 * thing somebody said was a throwaway, and so was everything after it (`hasSubstance`).
 *
 * NOT `UNNAMED`: that one is the honest word for a session nobody has typed into, and it was being read as
 * the same thing on a forty-five-turn session (the owner's screenshot, 2026-11-09). Two different facts, two
 * different words — one says "not started", this one says "in progress, and nothing yet names it".
 */
const NAMELESS = "(no name yet)";

/**
 * How long DELETE may spend sweeping the runs of the session it just archived.

 * Ten times a stop's `STOP_PRUNE_BUDGET_MS`, and the difference is the reason the number exists: a stop
 * that runs out of time continues at the next one, and a deleted session has no next one, so a budget that
 * cut it short would leave those runs on disk for good. Two seconds is a ceiling, not a delay — an archived
 * session's folders are usually empty of runs by the time the close before this has pruned them.
 */
const DELETE_PRUNE_BUDGET_MS = 2000;

/**
 * WHERE A SESSION WORKS — the directory `dir` names: a leading `~` is HOME, then resolved.
 *
 * THE DIRECTORY IS THE GRANT BOUNDARY, which is why a session carries one at all: it is the agent's
 * `workdir` (read and write scope, and what the prompt tells the agent it has) and the folder its own
 * transcript is written under. A session whose directory is `~` may read and write the whole home
 * directory, and that is the cross-project session stated plainly rather than hidden.
 *
 * EXPORTED so the scope check in `routes.ts` confines the SAME path a session is created for. It checked
 * `resolve(dir)`, which reads `~/x` as a folder named `~` under loombot's cwd — inside the scope whenever loombot
 * was started in it, the default — while this registered `$HOME/x`: measured, `{path:"~"}` registered the
 * whole home directory from a loombot scoped to a folder under it.
 */
export function sessionDir(dir: string, homeArg?: HomeArg): string {
  if (!dir.startsWith("~")) return resolve(dir);
  // No HOME means no `~`: it used to fall back to "/", so registering `~` registered the machine's root.
  const home = homeOf(homeArg);
  if (home === undefined) {
    throw new Error(`no HOME, so ${dir} names nothing — give the path in full`);
  }
  return resolve(dir.replace("~", home));
}

/**
 * THE RETIRED IDS, IN THE DIRECTORY THEY BELONG TO: `<workdir>/.loom/sessions/retired.json`.
 *
 * **THE SESSION LIST IS THE DISK; THIS IS THE ONE FACT A FOLDER CANNOT CARRY** (2026-11-08, card
 * t20261108-160047-11f1). A session IS its folder under `.loom/sessions/`, so the panel needs no index and
 * nothing can empty it by going missing — which is exactly what happened when the daemon's directory under
 * `~/.loom` became `loombot/`: the index was not at the new path, loombot wrote an empty one over the old, and
 * a workspace list vanished with nothing able to warn anybody, because a machine-level file is invisible to
 * every workdir that could have held a copy.
 *
 * What a folder cannot say is that its id is DEAD. An id is issued once and never reused (2026-09-25): a
 * browser tab holds one in its URL, its socket and its localStorage, so an id that came to name a second
 * session would send a tab that is already open to a different agent. A deleted session's folder is a
 * tombstone holding its archive, not a row — so the fact is written down, once, and this is the file.
 *
 * **IT LIVES INSIDE THE WORKDIR**, beside the folders it describes: a moved or removed workspace takes its
 * retired ids with it, and no rename or absence under `~/.loom` can reach it. The shape is
 * `{"retired":["<id>", ...]}` — ids only, sorted. There is no `path` in it and there cannot be: the file is
 * only ever about its own directory, which is the `path` field's whole reason for existing in the index this
 * replaces.
 */
export const RETIRED_FILE = "retired.json";

/** Where a directory's retired ids live: the one spelling, so no caller can invent a second place. */
export function retiredPath(dir: string): string {
  return join(dir, SESSIONS_DIR, RETIRED_FILE);
}

/**
 * THE SESSIONS A DIRECTORY HOLDS, read off the disk — one id per folder under `<dir>/.loom/sessions/` that
 * holds a conversation.
 *
 * **THIS IS THE LIST.** Nothing here consults a file (2026-11-08): a session that exists is a folder, and a
 * folder is a session. It is also `listSessions`' own rule — a folder with a `conversation.jsonl` in it is a
 * conversation `loom --resume` can reach — so the panel and the CLI cannot disagree about which sessions
 * exist, because there is one rule and both read it.
 *
 * A FOLDER THAT HOLDS NOTHING USABLE IS SKIPPED RATHER THAN DRAWN as a row with a blank name and no history:
 * an empty directory, a tombstone a delete left behind (its archive is a `deleted-*.jsonl` and its
 * conversation is gone), a folder left under a name from before the daemon was renamed, a file somebody
 * dropped in here. A folder whose
 * conversation is old-format or torn is NOT skipped — `listSessions` lists it with `turns: 0` and
 * `summary()` says what is wrong with it, because hiding a file a person can see on disk is worse than
 * showing it as empty.
 *
 * A MISSING `.loom/sessions` IS NO SESSIONS: a directory that has never run one, which is the one absence
 * that is not a mistake. Every other failure THROWS instead — an unreadable folder answering "there are
 * none" is how a panel comes up quietly empty, which is the defect this design exists to delete.
 */
export function sessionFolders(dir: string): string[] {
  const sessions = join(dir, SESSIONS_DIR);
  let entries: Deno.DirEntry[];
  try {
    entries = [...Deno.readDirSync(sessions)];
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return [];
    throw new Error(
      `cannot list the sessions in ${sessions}: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  const out: string[] = [];
  for (const e of entries) {
    // FOLDERS ONLY, and a folder only when it holds the conversation: a file directly in here (this
    // registry's own `retired.json`, a stray `.jsonl`) is not a session, and neither is a folder that holds
    // nothing a session is made of.
    if (!e.isDirectory) continue;
    if (!there(join(sessions, e.name, CONVO_DIR_MARKER))) continue;
    out.push(e.name);
  }
  // **ITS ORDER IS CREATION ORDER, AND THAT IS NOT THE PANEL'S ORDER** (an id is a stamp). This answers
  // "which folders are sessions", and `adopt` walks it once at startup; the order a PERSON reads is
  // `list()`'s — one place, sorted by last use, which the sidebar and the picker's welcome both draw
  // (card t20261123-213253-de24). Sorting this by mtime would stat every conversation to answer a question
  // nobody displays.
  return out.sort();
}

/** Is there anything at this path? A missing one is `false`, which is what every caller here wants. */
function there(path: string): boolean {
  try {
    Deno.statSync(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * A DIRECTORY'S RETIRED IDS, read as one shape and refused by name in any other — the discipline the session
 * index had before it was deleted, now applied to the one file a workdir keeps.
 *
 * A MISSING FILE IS THE EMPTY SET: a directory that has never deleted a session has nothing to retire, and
 * that absence is not a mistake. A file in another shape THROWS, naming the path, the shape expected and what
 * the file actually holds, so loombot refuses to start rather than reissue an id it was told is dead.
 *
 * **A ROW THAT NAMES A PATH IS REFUSED WHEN THE PATH IS NOT THIS DIRECTORY**, and that is the answer to what
 * happens to a `path` that is not the daemon's workdir. Nothing can write one any more — this file is per
 * workdir, and `create` refuses a directory that is not it — so one can only be a hand edit or a file from
 * between the two designs. Refusing by name is right where dropping it would be wrong in both directions:
 * adopted, it retires an id this directory never issued; ignored, it lets a dead id be handed out again. The
 * refusal names the file, the id, the path, and the directory.
 */
export function readRetiredFile(file: string, workdir: string): string[] {
  const want = `expected {"retired":["<id>", ...]}`;
  let text: string;
  try {
    text = Deno.readTextFileSync(file);
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return [];
    throw new Error(`${file} is not the retired-id file this loombot reads (${want}): ${e}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new Error(
      `${file} is not the retired-id file this loombot reads (${want}): not JSON - ${e}`,
    );
  }
  const rows = (raw as { retired?: unknown } | null)?.retired;
  if (!Array.isArray(rows)) {
    throw new Error(
      `${file} is not the retired-id file this loombot reads (${want}): it holds ` +
        `${describeShape(raw)} and no "retired" array`,
    );
  }
  const ids: string[] = [];
  for (const row of rows) {
    // A bare id is the spelling this writes; `{id}` is tolerated because it is what a person copying a row
    // out of the old index would write, and it says exactly as much. A row with no id retires nothing.
    const id = typeof row === "string" ? row : (row as { id?: unknown } | null)?.id;
    if (typeof id !== "string" || !id) continue;
    const path = (row as { path?: unknown } | null)?.path;
    if (typeof path === "string" && path !== workdir) {
      throw new Error(
        `${file} retires ${id} for ${path}, which is not the directory this loombot works in ` +
          `(${workdir}): this file belongs to one workdir, and an id retired somewhere else is one ` +
          `this directory never issued`,
      );
    }
    ids.push(id);
  }
  return ids;
}

/**
 * Written whole after every delete: the ids, sorted, and NOTHING about where a session worked.
 *
 * NOTHING THROWS. An unwritable file costs the memory of a dead id, which shows up as a page reopening on a
 * session that is not the one it named — visible, and undone by deleting that one too. Refusing the delete
 * over it would be worse: the archive is what matters, and it is written either way.
 *
 * SORTED so a diff of this file is a diff of the set. It also means a write that changed nothing produces the
 * same bytes, which is the property a file rewritten after every delete needs.
 */
export function writeRetiredFile(file: string, ids: Iterable<string>): void {
  try {
    Deno.mkdirSync(dirname(file), { recursive: true });
    Deno.writeTextFileSync(file, JSON.stringify({ retired: [...ids].sort() }, null, 2) + "\n");
  } catch { /* see above: the cost is a remembered id, never the conversation */ }
}

/** What a file holds, in a few words, for the refusals above: "a bare array", "an object with [...]". */
function describeShape(raw: unknown): string {
  if (Array.isArray(raw)) return "a bare array";
  if (raw === null) return "null";
  if (typeof raw !== "object") return "a " + typeof raw;
  return "an object with " + JSON.stringify(Object.keys(raw as Record<string, unknown>));
}

/**
 * A SESSION: where it works, and the conversation loombot has been having there.
 *
 * **THE SESSION IS THE ENTITY; THE DIRECTORY IS ONE OF ITS FIELDS** (2026-10-01, replacing the workspace).
 * A session used to BE a directory — one agent per folder, `register` idempotent on the path, and one fixed
 * conversation name inside it — which made `clear` the only way to begin something new and made two
 * projects in one directory indistinguishable in the panel. Now two sessions may work in one directory,
 * each with its OWN transcript folder named after its id, and starting a new session is the honest version
 * of clearing. **A session still CARRIES a directory**, and that is not a compromise: the directory IS the
 * grant boundary (see `sessionDir`).
 *
 * `path` is the agent's `workdir`, which is the CAPABILITY GRANT — read and write scope, and what the
 * prompt tells the agent it has. loombot's own cwd (`~`) must never be handed to a session for that reason:
 * an agent opened for `~/work/api` may write there and not across the rest of home.
 *
 * **An agent is a REVIVED CONVERSATION, not a resident process.** `Agent.open` reads the session file if
 * it exists and starts fresh if it does not, so "create" and "resume" are one code path differing only by
 * whether the file is there. An idle session therefore costs a FILE, not a process: ten sessions is
 * ten files, and a restart of this server loses nothing.
 */
interface Session {
  /**
   * Stable, URL-safe, assigned once and never copied from anywhere. IT IS THE SESSION'S FOLDER'S NAME.
   *
   * That is the whole identity, and it is why the folder list can be the session list: one name answers what
   * the URL needs and where the disk puts it, and `conversationFile` is a function of the session. Chosen
   * unique against the live set, the retired set AND the folders (`adopt`), because an id a browser tab
   * holds must never come to name a second session.
   */
  id: string;
  /**
   * Absolute directory: THIS REGISTRY'S WORKDIR, or the one a caller named — never a field of anything
   * stored. A session lives only as a folder under it, so the directory is a fact about the loombot rather
   * than about the row (it was a field of every row of the machine-wide index until 2026-11-08).
   */
  path: string;
  /** Open only while someone is talking to it. `undefined` means "on the panel, not loaded". */
  agent?: Agent;
  /**
   * When this session last went from closed to RUNNING — the running group's sort key, most recent first.
   *
   * Stamped in exactly one place: the branch of `open()` that CREATES a session. The already-open branch,
   * which is what the socket hits per frame and what a click on a running session reaches, stamps nothing,
   * so a running row never moves (Xiaohu, 2026-09-25: "If I click on a running agent, don't change it's
   * position, keep the position stable"). 0 until the first start in this process.
   */
  startedAt: number;
  /**
   * When this session last went from running to CLOSED — the closed group's sort key, most recent first.
   *
   * Stamped by `close()` when it stops a RUNNING session, by the root's own ending when it dies on its own
   * (see `open()`), and by `create()` — a session you have just made is the most recent thing on the panel.
   * SEEDED at `adopt` from the last write to the conversation on disk, so after a loombot restart — when every
   * session is closed — the closed group comes back in the order the agents last worked, not in index order.
   * A running agent's saves never re-seed it: it is read once.
   */
  stoppedAt: number;
  /**
   * THE MODEL THIS CONVERSATION RESUMES ON, when someone chose one for IT rather than taking the config
   * default. Nullish means "no choice of its own" and is the ordinary case.
   *
   * WHATEVER `--provider` TAKES: an entry name from the config file (what the picker offers - `GET
   * /apis/provider` lists those entries), or a whole one-off spec (`NAME:MODEL[@URL]`). Measured 2026-10-11:
   * `setModel` accepts `openai:switched@http://127.0.0.1:9/v1` and returns ok, so this is the flag own
   * grammar and not just a name - my earlier comment here said "an entry name" and was too narrow.
   *
   * It resolves through `resolveProvider`, the one function both doors resolve a provider with; the doors
   * differ in which spellings REACH it, which is why this is stored in the flag own spelling rather than the
   * config default one. A choice that no longer resolves falls back to the default instead of making the
   * conversation unopenable (see `sessionProvider`).
   */
  model?: string;
  /**
   * Words the human sent that the agent will now NEVER read: still in the root's queue when its session
   * ended (a close, or the root ending on its own). Handed back to the page, which puts them in the
   * composer draft and acknowledges by `seq` (`takeUnsent`) — so a close cannot silently eat what you
   * typed. Measured before this existed: a message queued mid-turn and then a close of the session was
   * gone from the screen, from the queue and from the conversation on disk.
   */
  unsent?: { seq: number; texts: string[] };
}

/** The TEXT a human typed, from a rendered input message — plain strings or text blocks, nothing else. */
function typedText(m: ChatMessage): string {
  const c = m.content;
  if (typeof c === "string") return c;
  if (!Array.isArray(c)) return "";
  return c.filter((b) => b?.type === "text" && typeof b.text === "string").map((b) => b.text).join(
    "\n",
  );
}

/** One row of the side panel: a session, what it is CALLED, and what it is doing. */
export interface SessionSummary {
  id: string;
  /**
   * THE ROW'S TEXT: the session's NAME — the first request, normalized and clamped, or whatever the user
   * renamed it to (`sessions.ts`, the one mechanism both front ends read).
   *
   * IT IS THE FIRST REQUEST, and it does not move: what a person means by "the library-browser session".
   * Naming it after the LAST request would rename the row as work moved on, which is how two sessions end
   * up on the same words.
   *
   * A NAME IS NOT A KEY. Two rows may carry the same text and that is a fact about the names, not a
   * collision to be numbered away: everything that ADDRESSES a row — the link, the verbs, the open menu,
   * the delete confirmation's action — uses the ID, and the confirmation prints the name as TEXT.
   */
  title: string;
  /**
   * THE LAST REQUEST — the row's tooltip, and what replaced the directory there.
   *
   * The tooltip held the session's directory, which with ONE loombot workdir is the same string on every row
   * and therefore worth nothing. The last request is worth something: what this session is doing NOW, next
   * to the name that says what it is about.
   */
  last: string;
  /**
   * The same directory, absolute: what a person would type to get there, and what the delete confirmation
   * names as the place the archive is written. Every row of one loombot carries the same value, which is why
   * it is NOT on screen any more — and, since 2026-11-08, it is not STORED anywhere either: it is computed
   * from the session's folder, so there is no second copy of it to disagree with the workdir.
   */
  path: string;
  /**
   * WHEN THE SESSION WAS CREATED, ms since epoch — the stable identity a person needs to tell two similar
   * rows apart, now that the name is not unique and the directory is not shown.
   *
   * Read off the ID (which IS a creation stamp) and falling back to the conversation file's own birthtime
   * for a session somebody named by hand. Different from `at`, which is when it last DID anything.
   */
  created: number;
  /**
   * LAST ACTIVITY: when this session's conversation was last written, ms since epoch, and 0 when nothing has
   * been said in it yet. The conversation file's own mtime — the same number `sessions.ts` orders a `/resume`
   * list by, so the panel and the CLI cannot disagree about which session was used last.
   */
  at: number;
  turns: number;
  open: boolean;
  /**
   * Which GROUP the row is drawn in: above the panel's divider when true, below it when false. See
   * `isRunning` for the rule — it is NOT `open`, because a session whose root has died is open and dead.
   */
  running: boolean;
  /**
   * THE MODEL THIS SESSION NAMED FOR ITSELF, when it has named one (Xiaohu, 2026-10-11): the spec stored
   * beside its conversation (`modelFile`, read in `adopt`), which its NEXT start will be built with.
   *
   * **THE CHOICE, NOT THE RUNNING TRUTH, and the two are different fields on purpose.** A session that is
   * already running is on the provider its agent was BUILT with, which is what `model(id)` answers (off the
   * open agent); choosing here does not move it (`setModel` says the same thing in one place). Answering
   * this question with that one is how a row comes to name a model the session is not on - and answering
   * it the other way, as a resolution, is how a list comes to be stale: this is the string that is ALREADY
   * in memory, read from the file once, and kept in step by `setModel`.
   *
   * ABSENT, NOT EMPTY, when the session has no choice of its own: the picker reads 'no choice' from the
   * absence, and a field that could be "" would be a second way of saying the same thing.
   */
  chosenModel?: string;
  /**
   * WHAT THIS SESSION IS RUNNING ON NOW, as the entry NAME a person reads - **present only while it has a
   * worker, and absent for every other row.**
   *
   * THE OTHER HALF OF THE PAIR, and that is the whole of why it exists. `chosenModel` above is the pick --
   * "the string that its NEXT start will be built with" -- and this is what `model(id)` answers off the live
   * root. The two differ for exactly as long as a choice has not been taken up, and a dialog that marks the
   * PICK as if it were running tells a person their session is on a model it has never called: the confusion
   * the picker exists to prevent (card t20261109-101443-b052).
   *
   * ABSENT, NOT EMPTY, WHEN NOTHING IS RUNNING. `model(id)` answers "what a restart would use" for a closed
   * session, and putting THAT in a field named running would be the same lie the other way round. Absence is
   * what a page reads as "there is no running fact here, mark nothing".
   *
   * THE NAME AND NOT THE SPEC, by `modelLabel`'s rule: a picker's candidates are entry names, so this is the
   * one form the two can be compared in. It follows a handover at a turn boundary because it is derived from
   * `model(id)`, never from the spec the agent was built with.
   */
  runningModel?: string;
  /**
   * THE STATE THIS SESSION IS IN, as one of four words: @@idle@@, @@parked@@, @@busy@@, or @@closed@@ for one
   * with no worker (card t20261104-060017-0253).
   *
   * IT IS A SNAPSHOT AND IT IS NOT AN ANNOUNCEMENT. The frame is how a CHANGE is said (@@relay/protocol.ts@@
   * @@encodeStateFrame@@, sent once per transition, with the @@since@@ that says when it began); this field is
   * how a page that has just LOADED, or one that has no socket at all, learns the state of the rows it is about
   * to draw. The word comes from @@state.ts@@ @@stateOf@@ — the same function behind every frame — so the two
   * cannot spell a status differently.
   *
   * EXCLUDED FROM @@stamp@@'s FORM on purpose, and that line is the change: a field in the form is a field that
   * bumps a @@rev@@, and a @@rev@@ that moves on a status flip sends the row — the content frame this change
   * exists to stop sending.
   */
  state: SessionState | "closed";
  /**
   * **THE ROW'S OWN VERSION, AND IT IS A COUNTER RATHER THAN A CLOCK** (2026-10-22, card
   * t20261022-t20261023-031657-add6).
   *
   * A page that is told about a row has to answer one question before it draws: is this newer than what I
   * am holding? A TIMESTAMP CANNOT ANSWER IT. Two changes inside one millisecond tie, and the case that
   * matters is a snapshot fetch in flight while a frame arrives — the page then holds two accounts of one
   * row with nothing to decide between them. A counter has no ties and no clock: `rev` is bumped once per
   * observed change, machine-wide, so "newer" is `>` and never "about the same time as".
   *
   * BUMPED IN `list()` AND NOWHERE ELSE, which is the same argument the projection has: one function is
   * what every reader of a row goes through (`GET /apis/sessions`, the first paint embedded in the page, and
   * the socket's frame), so the number a frame carries and the number a snapshot carries cannot come from
   * two places. A change is observed by comparing the row's own FORM with the form it had when its rev was
   * last bumped — so a rename, a model choice, a title and a status flip all count, rather than the state
   * changes somebody remembered to announce.
   */
  rev: number;
}

/**
 * A ROW AS A PANEL READS IT: the machine's row, and the STATE the tracker last reported for it.
 *
 * THE STATE IS ADDED WHERE THE ROW IS ANSWERED, not where it is built (`routes.ts` `withStates`), and that
 * placement is the whole of the rule: `stamp` below turns a row's form into its `rev`, so a field built HERE
 * would bump a version on a status flip and re-send a content frame - exactly the duplicate this change
 * deletes. Added afterwards, it rides every snapshot and can never cause one.
 *
 * IT IS A SNAPSHOT AND NOT AN ANNOUNCEMENT. A page that reads gets the state as of that read; a page that is
 * CONNECTED hears the control frame (`relay/protocol.ts` `encodeStateFrame`), and `since` is what the two
 * agree on — a later snapshot can only ever be applied over an older one.
 */
export type SessionRow = SessionSummary;

/**
 * THE ID A NEW SESSION IS GIVEN: A COMPACT TIMESTAMP, to the second.
 *
 * It is never displayed, so its only jobs are to be unique, orderable, and a usable FOLDER NAME — and a
 * timestamp is all three by construction. It replaced the DIRECTORY's slug, and it had to: with one loombot
 * workdir every session in a process would have been handed the same base name, and the panel would have
 * read `loom`, `loom-2`, `loom-3`. A timestamp also matches the stamps the run folders already carry.
 *
 * NOT `date+index`: an index is per-day bookkeeping the UI never shows (the id is displayless), it has to be
 * maintained, and it goes wrong the moment a session is deleted — ids are never reissued, so the sequence
 * grows holes and a row could read `-3` with no `-1` or `-2` in sight. The readable version of the same
 * information is the created-at time, which the row shows.
 *
 * A STAMP TO THE SECOND CAN COLLIDE — a script, or an impatient double click — which is what `adopt`'s
 * check-and-bump loop is for, against the live set AND the retired one.
 */
// `stamp` is `sessions.ts`'s own (20261001T035309), imported rather than respelled: the CLI's ids, the run
// folders and these ids are one spelling of one idea.
/**
 * When this session's conversation was last written, or 0 if there is none.
 *
 * The SEED for `stoppedAt`, read once per session at adopt, so the closed group's order survives a restart
 * of this process. Takes the conversation FILE rather than the directory, so the path is spelled in one place
 * (`conversationFile`) and this cannot come to disagree with the file `list()` reads. `statSync` rather
 * than `listSessions`: mtime is exactly what `listSessions` reports as `at`, without loading every message
 * of every conversation at startup to get it.
 */
function lastWriteOnDisk(file: string): number {
  try {
    return Deno.statSync(file).mtime?.getTime() ?? 0;
  } catch {
    // No conversation yet, or a directory that has gone: a session with nothing written in it sorts at the
    // bottom until somebody opens it, which is where a never-used row belongs.
    return 0;
  }
}

/**
 * THE ID AS THE ORDER'S LAST WORD, DESCENDING: a tie on a millisecond is broken towards the LATER-created
 * session, which is the direction the group already reads in (most recent at the top).
 *
 * The id is a compact timestamp (`stamp`, `sessions.ts`), fixed width to the second, and a second session of
 * the same second carries `-2`, `-3` … — so ordering the STRING orders the sessions: a later id is a session
 * made later. Its precision is the second, so inside one second it says only which was made first, and that is
 * exactly what a tie on a millisecond needs: not "which is more recent", but one answer that is the same
 * answer every time.
 *
 * THE ONE PLACE A STRING SORT IS NOT CHRONOLOGICAL: `-10` sorts before `-2`. Ten sessions created in a single
 * second would come back in a deterministic but not chronological order past the ninth — total, which is what
 * this is for, and honest about what an unpadded counter can promise.
 */
function idLast(a: string, b: string): number {
  return a < b ? 1 : a > b ? -1 : 0;
}

/**
 * WHEN THIS SESSION WAS LAST USED — the sorting key both surfaces read (card t20261123-213253-de24).
 *
 * THE NEWEST OF THE THREE THINGS THAT ARE A SESSION BEING USED AT ALL:
 *   • a MESSAGE, which is the conversation file's mtime and is the row's own `at` (`summary`, from
 *     `listSessions`' listing — the same number the CLI orders `--resume` by);
 *   • an OPEN, `startedAt`, stamped in `open()` when a session goes from closed to running;
 *   • a CLOSE, `stoppedAt`, stamped by `close()`, by the root ending on its own, by `create()`, and SEEDED
 *     at `adopt` from the last write on disk.
 *
 * CREATION IS THE FALLBACK, and only for a session that has never been used: a row somebody made and left
 * still has a place, and it is the one its creation deserves rather than the bottom of the list.
 *
 * **WHY THE MAXIMUM AND NOT ONE FIELD, WHICH IS THE BUG THIS REPLACES.** `stoppedAt` alone ordered the closed
 * group by the last CLOSE *this process saw*, so a conversation the CLI resumed an hour ago — a write
 * loombot never watched, because it was not a transition in `close()` — kept the stamp it was ADOPTED with,
 * possibly ten days old. That session then sat under one made three days ago and never opened at all, which
 * is exactly what the owner reported. `startedAt` alone is meaningless for a session nobody has opened
 * since this daemon started, which is most of them after a restart.
 *
 * **AND IT KEEPS XIAOHU'S 2026-09-25 RULE**: clicking a running session still moves nothing, because the
 * already-open branch of `open()` stamps nothing and a press writes no message. What orders the rows is the
 * WORK in them.
 */
function lastUsed(
  sess: { startedAt: number; stoppedAt: number },
  wroteAt: number,
  created: number,
): number {
  const used = Math.max(wroteAt, sess.startedAt, sess.stoppedAt);
  return used > 0 ? used : created;
}

/**
 * THE SESSION REGISTRY: id -> Session, each holding at most one Agent, opened on demand and closed only
 * when something explicitly stops it.
 *
 * **THERE IS NO AUTOMATIC COLLECTION, deliberately** (Xiaohu, 2026-09-17). An agent stays open until it is
 * explicitly stopped. Three bugs turned up in one attempt at LRU collection — a `busy` check that raced the
 * turn finishing, LRU ordered by open-time rather than by attention, and `Date.now()` ties leaving
 * `Array.sort` in insertion order so a just-touched agent was still the victim — but none of those is the
 * real argument.
 *
 * The real argument is that **`Agent.busy` cannot see the work that matters.** It reflects the model
 * turn. An agent can have a repl exec mid-command, a shell worker holding a port, or a sub-agent running,
 * with `busy` false throughout. Collecting one then destroys work nothing was watching, and the person
 * finds out later. Explicit stop is honest: the human knows what they started.
 *
 * The cost is a real one and is left visible rather than papered over: `maxProcesses` lives on `Rollout`
 * and defaults to 24, so the budget is PER AGENT and ten open agents could mean 240 processes. If that
 * bites, the answer is a REFUSAL to open the eleventh — a thing the person can see and act on — not a
 * silent close of something they were using.
 */
export class Registry {
  readonly sessions = new Map<string, Session>();

  /**
   * APPS THAT REGISTERED THEMSELVES — held here because this is the one object both halves can reach:
   * `open()` hands each Agent the layer for its session, and `serveRegistry` serves what those
   * sessions were handed. A second instance anywhere would be an app that registered into a strip nobody
   * draws (`tracking:apps-register-themselves`).
   */
  readonly registered = new RegisteredApps();

  /**
   * In-flight starts, by SESSION OBJECT — see `open()`, which shares one between concurrent opens, and
   * `closeSess()`, which waits for one before deciding there is nothing to close.
   *
   * Keyed by the object rather than the id because `delete` takes the object out of `sessions` before it
   * closes it, and an id key would then hand a row created in that window whatever the old one left behind.
   */
  private readonly starting = new Map<Session, Promise<Agent>>();
  /**
   * In-flight closes, by id — the id, not the object, because what a close is protecting is the
   * CONVERSATION FILE, and that is named by the id. `start()` waits for one so
   * a click during a stop does not open a second session over a file the first is still writing.
   */
  private readonly closing = new Map<string, Promise<boolean>>();
  /** Closes of sessions `delete` has already taken out of `sessions`, which `closeAll` cannot iterate. */
  private readonly detached = new Set<Promise<unknown>>();
  /**
   * RETIRED IDS: every id a delete let go of, for THIS directory. Never written here — the file is
   * `retiredPath`, and it is the one thing a session folder cannot say (`RETIRED_FILE`). A `Set` rather than
   * the map of id -> path it used to be, because the path was always this one directory's.
   */
  private readonly retired = new Set<string>();
  /** The last stamp `tick()` handed out. */
  private clock = 0;
  /**
   * THE LAST REV HANDED OUT, and what each row said when it was: the counter behind a row's `rev`, which
   * says why it is a counter. Bumped in `list()` only, for a row whose FORM has changed since it was last
   * stamped — so a row nobody has touched keeps its number for the life of the process, and "newer" stays a
   * comparison rather than a guess.
   *
   * ONE COUNTER FOR THE MACHINE rather than one per session: two rows must never share a number, because a
   * page that applied row A's snapshot at rev 7 and then hears row B at rev 7 would have to decide which
   * one it was looking at.
   */
  private nextRev = 0;
  /** id -> the row's form when its rev was last bumped, and the rev it was given. See `stamp`. */
  private readonly rowRevs = new Map<string, { form: string; rev: number }>();

  /** `diskItems` memo: id -> the projection of that file at that mtime/size. See `diskItems`. */
  private readonly diskProjection = new Map<
    string,
    { file: string; key: string; items: WebItem[] }
  >();

  /**
   * conversation FILE -> WHERE A PICTURE IN THAT CONVERSATION GOES.
   *
   * One sink per file, held for the life of the process, and the IDENTITY matters rather than the
   * behaviour: `web_items.ts` memoises a picture's key against the sink it was resolved with, so a fresh
   * closure per frame would decode and hash every picture four times a second and buy nothing. A file's
   * `shown/` folder is a function of the file, so one entry cannot come to mean another conversation's.
   */
  private readonly pictureSinks = new Map<string, ImageSnapshots>();

  /** `notices` memo, on the file's own identity exactly as `diskProjection` is. See `notices`. */
  private readonly noticeCache = new Map<
    string,
    { file: string; key: string; recs: NoticeRecord[] }
  >();

  /** The ONE reading of the `home` option (`null`: there is none). */
  readonly home: string | null;

  /**
   * THE ONE DIRECTORY THIS LOOMBOT WORKS IN (`undefined`: a registry with no disk, which only a test makes),
   * resolved once in the constructor. `<workdir>/.loom/sessions/` IS the session list, and
   * `<workdir>/.loom/sessions/retired.json` is the one fact the folders cannot carry.
   */
  readonly workdir: string | undefined;

  constructor(
    private opts: {
      /**
       * THE ONE DIRECTORY EVERY SESSION WORKS IN: loombot's own, from where it was started.
       *
       * **THE BOUNDARY IS THE LOOMBOT WORKDIR** (Xiaohu, 2026-10-01). A session does not choose a directory:
       * there is nothing to choose, so nothing asks — no picker page, no `{path}` on POST /sessions, and no
       * per-session folder to make. Start loombot in `~` and every session in it may read and write the home
       * directory; start it in a repository and every session is confined to that. THIS IS THE SCOPE, and
       * since 2026-10-05 it is the only place it can come from -- there is no flag to disagree with it -- so
       * the confinement and the boundary are one resolution rather than two that can drift apart.
       *
       * It is what a session's agents get as their `workdir`, what its transcript folder sits under, and the
       * sentence the new-session page says out loud: "this session may read and write <here>".
       */
      workdir?: string;
      /**
       * Whose home this loombot is (`HomeArg` in ../loom/home.ts): what a typed `~` registers, what a label
       * is shortened against, and whose personal library every session it opens names. Omitted, this
       * process's HOME — read ONCE, here, since a loombot does not change home while it runs. A test passes
       * its temp dir instead of moving the process-wide HOME, which `deno test --parallel` shares with
       * every sibling file (tracking:a-test-leaks-its-temporary-home).
       */
      home?: HomeArg;
      /**
       * Everything else `Agent.open` needs — the provider, the mode, the task.
       *
       * **`workdir` and `sessionFile` are NOT taken from here**: `open()` overrides both from the SESSION,
       * because those two are what a session IS (the capability grant, and the file its conversation lives
       * in) and a caller spelling them is a caller that can disagree with the row that was clicked. That
       * disagreement is the bug this redesign was for.
       */
      sessionOptions:
        & ((sess: { id: string; path: string; model?: string }) => Parameters<typeof Agent.open>[0])
        & {
          /** Called when an agent is torn down: the next start of the same id is a NEW run (`serve.ts`). */
          forget?: (id: string) => void;
        };
      /**
       * `Agent.open`, replaceable — A TEST SEAM and nothing else. It is how a test holds a start OPEN, which
       * is the only way to put a stop or a delete deterministically inside the window between "the session
       * is being built" and "the registry holds it" (`registry_test.ts`, the start-window tests). A sleep
       * would race; a gate here does not. Production passes nothing.
       */
      openSession?: typeof Agent.open;
    },
  ) {
    this.home = homeOf(opts.home) ?? null;
    // THE ONE DIRECTORY THIS LOOMBOT WORKS IN, resolved once (a leading `~` is HOME, as `sessionDir` means
    // it): `<workdir>/.loom/sessions/` is the whole list of sessions, so without a directory there is
    // nothing on the disk to read and nothing to keep.
    this.workdir = opts.workdir?.trim() ? sessionDir(opts.workdir, opts.home) : undefined;
    if (this.workdir === undefined) return;
    const file = retiredPath(this.workdir);
    // THE RETIRED IDS FIRST, so nothing adopted below can be handed an id a delete let go of. A file in
    // another shape THROWS here, and `serve.ts` therefore exits without binding: a tolerant read is how a
    // stale file became a panel that came up quietly empty.
    for (const id of readRetiredFile(file, this.workdir)) this.retired.add(id);
    // **THE LIST, FROM THE DISK**: the folders that hold a conversation, minus the ones the retired file
    // names. A retired id with a folder behind it is a delete that was interrupted between the two writes
    // (see `delete`), and the dead id outranks the folder.
    for (const id of sessionFolders(this.workdir)) {
      if (this.retired.has(id)) continue;
      this.adopt(this.workdir, id);
    }
  }

  /**
   * THE RETIRED IDS, WRITTEN. There is no session list to persist any more — the folders are the list — so a
   * delete is the one thing that writes, and it writes the one fact the folders cannot say.
   */
  private persistRetired(): void {
    if (this.workdir === undefined) return; // no directory, so no place on disk to remember a dead id
    writeRetiredFile(retiredPath(this.workdir), this.retired);
  }

  /**
   * START A SESSION in `dir`, and return it: **a new one every time**, which is what replaced both "new
   * workspace" and `clear`.
   *
   * NOT IDEMPOTENT ON THE DIRECTORY any more, and that is the change rather than an oversight. It used to
   * return the row a directory already had, because a workspace WAS a directory and two rows would have
   * meant two agents sharing one conversation file. Two sessions in one directory is now the FEATURE: each
   * has its own id and therefore its own folder under `.loom/sessions/`, so "I am done with this
   * conversation, start me a clean one" is one click instead of a destructive verb — and the conversation
   * you leave stays on the panel, with its transcript, to come back to.
   *
   * Refuses what cannot be a session's directory rather than making a row that fails on click.
   */
  create(dir?: string): { ok: true; sess: Session } | { ok: false; reason: string } {
    // THE LOOMBOT WORKDIR, unless a caller named one — and loombot's routes pass NOTHING: there is no path on
    // the wire any more, because a session does not choose a directory. The argument survives for the lower
    // layer's own sake and for a test.
    const asked = dir ?? this.workdir ?? "";
    // EMPTY IS NOT "HERE". `resolve("")` is loombot's own cwd, which is not a directory anybody chose — and
    // when a caller passes one of its own it need not even be inside the scope.
    if (!asked.trim()) {
      return { ok: false, reason: "a session needs a directory to work in" };
    }
    const path = sessionDir(asked, this.home);
    let stat: Deno.FileInfo;
    try {
      stat = Deno.statSync(path);
    } catch {
      return { ok: false, reason: `no such directory: ${path}` };
    }
    if (!stat.isDirectory) return { ok: false, reason: `not a directory: ${path}` };
    // **A DIRECTORY THIS DAEMON DOES NOT WORK IN IS REFUSED BY NAME** (2026-11-08). Such a row used to be
    // possible: a machine-wide index could hold any directory, and its `path` was how the list reached it.
    // A session is now a folder under ONE directory's `.loom/sessions/`, so a session made anywhere else
    // would be one nothing lists — created and immediately invisible, which is the failure this design
    // deletes rather than reproduces. NOTHING can create one any more: this is the only door.
    if (this.workdir !== undefined && path !== this.workdir) {
      return {
        ok: false,
        reason:
          `${path} is not this loombot's workdir (${this.workdir}): a session exists as a folder ` +
          `under <workdir>/.loom/sessions, so one made elsewhere would be a session nothing lists`,
      };
    }
    const sess = this.adopt(path);
    // **THE FOLDER IS THE SESSION, SO MAKING A SESSION MAKES ITS FOLDER** — with an EMPTY conversation in it,
    // which is what `sessionFolders` asks for and what a delete takes away. Without this the row would live
    // in this process only and a restart would lose a session created seconds earlier: the exact illusion
    // "the list is the disk" exists to end.
    try {
      Deno.mkdirSync(join(path, SESSIONS_DIR, sess.id), { recursive: true });
      const file = this.conversationFile(sess);
      // NEVER OVER AN EXISTING FILE: `adopt` refused an id any folder already holds, so this cannot be
      // another session's conversation, and truncating one would be the worst thing this function could do.
      if (!there(file)) Deno.writeTextFileSync(file, "");
    } catch (e) {
      this.sessions.delete(sess.id);
      return {
        ok: false,
        reason: `cannot make the session's folder under ${join(path, SESSIONS_DIR)}: ` +
          (e instanceof Error ? e.message : String(e)),
      };
    }
    // THE ROW YOU JUST MADE IS THE MOST RECENT ONE, so it takes a stamp: `adopt` seeds `stoppedAt` from the
    // disk, and a session with nothing written in it yet would otherwise sort at the bottom of the closed
    // group until its own page opened it.
    sess.stoppedAt = this.tick();
    return { ok: true, sess };
  }

  /**
   * NAME A SESSION FROM THE REQUEST THAT CREATED IT, and answer with the name.
   *
   * **LAZY CREATION IS WHY THIS EXISTS AT ALL**: a session comes into existence WITH its first request,
   * so that request is its name from the moment there is a session to name — no placeholder, no window in
   * which a row is called something else. It is recorded HERE rather than derived later because a LIVE
   * transcript holds a queued message one tick after `send`, and a row that reads "(unnamed)" for a
   * second after you pressed send is exactly the flicker this avoids.
   *
   * `from: "derived"` is the honest label — nobody typed this name into a box — and it is what makes a
   * RENAME (`rename`) and a summarizer added later able to tell their own name from the default one.
   *
   * `""` when the request cannot name anything — and THAT IS NOT A WRITE. The gate is `hasSubstance`, the
   * same rule `firstRequest` searches by: a session begun with "ok" or ".." gets NO name here, and its row
   * says it has none yet (`summary`); the name arrives with the first request that has substance, which
   * `sessionName` derives from the live transcript. Writing a throwaway down as a DERIVED name would be
   * this rule's own bug — a row saying "ok" over forty-five turns of real work. Nothing throws: this runs on
   * the way to the first turn of a brand-new session.
   */
  nameFrom(id: string, request: string): string {
    const sess = this.sessions.get(id);
    const name = hasSubstance(request) ? deriveName(request) : "";
    if (!sess || !name) return "";
    writeName(this.conversationFile(sess), { name, from: "derived" });
    return name;
  }
  /**
   * RENAME a session: the name is metadata, and this is the one verb that changes it.
   *
   * **KEYED BY THE ID, like every other verb.** The name is what a person types and reads — and is never
   * a key: not a path, not a URL, not an index key, and never something a session is looked up by. That is
   * exactly what makes two sessions sharing a name harmless, and it is the invariant to keep.
   *
   * EMPTY CLEARS THE OVERRIDE and returns the row to the name its own first request gives it — the second
   * half of the verb, not an error. The stored `from` field is what makes both halves safe: a name the user
   * set is never overwritten, by this, by the derive-on-read, or by the summarizer that is coming.
   *
   * Nothing is pushed and no tab is told. A name is not something a conversation depends on, and the panel
   * redraws itself from `list()` on the next read.
   */
  rename(
    id: string,
    text: string,
  ): { ok: true; name: string; from: NameFrom } | { ok: false; reason: string } {
    const sess = this.sessions.get(id);
    if (!sess) return { ok: false, reason: `no such session: ${id}` };
    // The live transcript when there is one, for the same reason `list()` prefers it: a file lags a turn
    // behind, and clearing the override has to return the name the row is SHOWING, not an older one.
    const store = renameSession(
      this.conversationFile(sess),
      text,
      sess.agent?.rollout.root?.transcript,
    );
    // THE NAME IS ON SCREEN THE MOMENT IT IS SET, so the listing cache is dropped here rather than waited
    // out: a test that renames and then reads the row (tests/loombot_panel_test.ts) caught the one-second
    // window this cache would otherwise put between the press and the row.
    this.listings.delete(sess.path);
    return { ok: true, name: store?.name ?? "", from: store?.from ?? "derived" };
  }
  /**
   * DELETE a session: it leaves the panel, its agent is stopped, its conversation is ARCHIVED, and the run
   * folders nothing is holding open are swept.
   *
   * **ARCHIVED RATHER THAN REMOVED, and that is not squeamishness.** The transcript is the record of the
   * work and it is cheap; what is expensive about a session is its run folders — a trace, an MCP log per
   * server, the app state of every app it ran — and `prune_runs` already knows how to sweep those. So this
   * deletes the ROW, keeps the bytes as `deleted-<stamp>.jsonl` inside the session's own folder, and prunes
   * what an archived session has no use for. There is no delete policy to invent here.
   *
   * **THERE IS NO `forget` ANY MORE**, and its absence is the point of the change rather than a tidy-up:
   * forgetting was the undoable half of a pair whose other half was `clear`, and both existed because a
   * workspace WAS a directory — the conversation belonged to the folder, so a row could be dropped and
   * picked back up. A session is not a directory: `create` makes a new one every time, so a dropped row
   * would never come back and the only honest pair is "stop" and "delete".
   */
  async delete(id: string): Promise<{ ok: boolean; archived?: string }> {
    const sess = this.sessions.get(id);
    if (!sess) return { ok: false };
    // OUT OF THE MAP FIRST, then closed. The other order left a window after the close in which an `open()`
    // could still find the row and start a session the delete then made unreachable — no route finds it and
    // `closeAll` iterates `sessions`, so its processes outlived loombot. Out of the map, nothing can start it
    // again, and `closeSess` waits out a start that was already in flight (`starting`).
    this.sessions.delete(id);
    // **THE ID IS RETIRED BEFORE THE ROW CAN VANISH, AND THAT ORDER IS THE SAFETY** (2026-11-08). One delete
    // writes two things — this file, and the folder's conversation becoming an archive — and no filesystem
    // makes that one atomic step. Written this way round, a crash in between leaves an id that is retired
    // while its folder is still a session, which the next start skips (the retired file outranks a folder);
    // the other order would leave a deleted session's id reusable, which is a tab reconnecting to somebody
    // else's agent. An id retired too early costs nothing.
    this.retired.add(id);
    this.persistRetired();
    const closing = this.closeSess(sess);
    this.detached.add(closing);
    let archived: string | undefined;
    try {
      await closing;
      // AFTER the close, deliberately: the stop's own prune of the live conversation has run by then, and no
      // handoff is left to land a save over the file being archived.
      archived = archiveSession(this.conversationFile(sess), "deleted");
      // THE HARNESS NOTICES GO WITH IT: they are anchored to the transcript this just archived, so a
      // notices file left behind would describe a conversation that is no longer there — and nothing would
      // ever sweep it.
      clearNotices(noticesFile(this.conversationFile(sess)), archived);
      this.noticeCache.delete(id);
    } finally {
      this.detached.delete(closing);
    }
    if (archived) await this.pruneArchive(archived);
    return { ok: true, ...(archived ? { archived } : {}) };
  }

  /**
   * Sweep an ARCHIVED session's run folders — the same `prune_runs` a stop uses, on a folder whose
   * conversation is an archive (`prune_runs.ts`: only a live run is kept).
   *
   * ITS OWN BUDGET, longer than a stop's. A stop that runs out of time continues at the next one; a deleted
   * session has no next one, so being cut short here would leave the runs on disk for good.
   *
   * Nothing throws out of here: the archive is already written by the time this runs, and it is the part
   * worth keeping.
   */
  private async pruneArchive(path: string): Promise<void> {
    try {
      const line = pruneLine(await pruneRuns(path, { budgetMs: DELETE_PRUNE_BUDGET_MS }));
      if (line) console.error(line);
    } catch { /* the runs stay; the transcript is archived either way */ }
  }

  /**
   * A SESSION FOR A FOLDER THAT IS ON THE DISK: `stored` is the name the folder already has, or a fresh
   * stamp when this is a session being created.
   *
   * **AN ID IS NEVER HANDED OUT TWICE** (2026-09-25): it is a browser tab's address, so an id that came to
   * name a second session would send a tab that is already open to a different agent. The check is against
   * the live set, the retired set, AND THE FOLDERS — the last one arrives with the disk list and is the
   * ground truth: a folder nobody lists (an empty one, or a tombstone whose id was not retired) still holds
   * the name, and two sessions must never come to one folder.
   *
   * `stored` is honoured unless another row already holds it, and is never re-minted — it IS the folder, so
   * an adopted row under a new id would read a conversation at a path that does not exist.
   *
   * **A ROW IS CLOSED WHEN ADOPTED**, because nothing is running in a process that has just started, so its
   * place is in the closed group; without a seed every row would come back at zero and the group would be in
   * folder order, which is nobody's idea of recent. The last write to its OWN conversation is when its agent
   * last worked, which is as close to "when it stopped" as the disk knows. Read HERE, at adopt, and never
   * again: `list()` used to fold the disk time in on every call, which put a running agent's own saves in
   * charge of the order.
   */
  private adopt(path: string, stored?: string): Session {
    let id = stored && !this.sessions.has(stored) ? stored : undefined;
    if (!id) {
      // THE STAMP, the same shape a run folder and a CLI session id carry. The bump loop is what makes a
      // collision harmless: two sessions made in one second are two ids, and neither takes a retired one.
      const base = stamp();
      id = base;
      for (
        let n = 2;
        this.sessions.has(id) || this.retired.has(id) || there(join(path, SESSIONS_DIR, id));
        n++
      ) id = base + "-" + n;
    }
    const sess: Session = {
      id,
      path,
      startedAt: 0,
      stoppedAt: lastWriteOnDisk(this.conversationFile({ id, path })),
    };
    sess.model = this.readChosenModel(sess);
    this.sessions.set(id, sess);
    return sess;
  }

  /**
   * A SESSION'S OWN CONVERSATION: `<dir>/.loom/sessions/<id>/conversation.jsonl`.
   *
   * **THE ID IS THE FOLDER'S NAME**, which is what makes two sessions in one directory possible: one folder
   * per session, so a second conversation has somewhere to go. It is also a name the CLI can reach —
   * `loom --session <id>` in that directory opens this same conversation — which is the point of one agent
   * with two front ends.
   *
   * A function of the SESSION rather than of the directory, so nothing has to be looked up or guessed:
   * ONE SPELLING, computed here, so there is no gap between two on-disk shapes for a bug to live in.
   */
  /**
   * WHERE A CONVERSATION CHOSEN MODEL LIVES: one small file beside its transcript, so the choice travels with
   * the conversation rather than with this machine index - a rebuilt index does not lose it, and a door that
   * is not loombot (the CLI resuming the same file) can read it too.
   */
  modelFile(sess: { id: string; path: string }): string {
    return join(sess.path, SESSIONS_DIR, sess.id, MODEL_FILE);
  }

  /** The choice on disk, or undefined - including when the file is unreadable, which is not an error here. */
  readChosenModel(sess: { id: string; path: string }): string | undefined {
    try {
      const text = Deno.readTextFileSync(this.modelFile(sess)).trim();
      return text || undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * CHOOSE THE MODEL THIS CONVERSATION RESUMES ON (Xiaohu, 2026-10-11: the middle path - a session may name
   * its own model, and it takes effect at its NEXT START).
   *
   * NOTHING RUNNING CHANGES: this writes the choice and drops the resolved memo (`sessionOptions.forget`) so
   * the next START resolves afresh, and deliberately does not touch an open agent - its provider is fixed for
   * its life (`loom/worker/agent.ts`), which is exactly what `model()` above reports.
   */
  async setModel(id: string, spec: string): Promise<{ ok: true } | { ok: false; message: string }> {
    const sess = this.sessions.get(id);
    if (!sess) return { ok: false, message: "no such session" };
    // REFUSED HERE, WHERE IT CAN BE READ, not at the next start - and with the resolution a start makes
    // (`resolveProvider`: flag, else the file default), so a spec that passes here is a spec that starts.
    let config: LoomConfig;
    try {
      config = loadConfig({ home: this.opts.home });
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : String(e) };
    }
    const verdict = resolveProvider({ config, path: configPath(this.opts.home), flag: spec });
    if (!verdict.ok) return { ok: false, message: verdict.message };
    const file = this.modelFile(sess);
    await Deno.mkdir(join(sess.path, SESSIONS_DIR, sess.id), { recursive: true });
    await Deno.writeTextFile(file, spec.trim() + "\n");
    sess.model = spec.trim() || undefined;
    this.opts.sessionOptions.forget?.(id);
    // HAND IT TO THE WHOLE TREE (Xiaohu, 2026-10-11), to take effect at each worker own next turn: a worker
    // in flight is never interrupted, so a parked or busy one keeps its old model until it runs again. A
    // worker that STARTS later needs nothing here - `#childModel` reads `providerSpec` and `maxContext` off
    // the parent, so a child spawned after this inherits the new model by itself.
    const given = this.opts.sessionOptions({ id: sess.id, path: sess.path, model: sess.model });
    const root = sess.agent?.rollout?.root;
    if (root) this.handModelTo(root, given);
    // AND THE SESSION OWN NUMBER FOLLOWS THE WORKERS. The state frame draws
    // `ctx <used>/<Session.contextLimit>` (loombot/routes.ts), which is the window the session was
    // OPENED with; the workers above were just told the new one. Without this line the header and the
    // compaction side disagree for the rest of the session (Xiaohu, 2026-10-15).
    sess.agent?.adoptContextLimit(given.maxContext);
    // THE RECORD (Xiaohu, 2026-10-11): one line in the conversation, and ONLY a record - a notice lives in
    // `notices.jsonl` beside the transcript and never in it, so the model never reads it (`loombot/notices.ts`).
    // It says WHICH boundary, because that is the whole difference between this and the settings page.
    appendNotices(noticesFile(this.conversationFile(sess)), [
      {
        at: Date.now(),
        text: sess.model
          ? "[loom] model: " + sess.model + " - this session will use it " +
            (sess.agent ? "from its next turn." : "when it next starts.")
          : "[loom] model: back to the machine default - " +
            (sess.agent ? "from this session next turn." : "when it next starts."),
      },
    ]);
    return { ok: true };
  }

  /**
   * HAND A MODEL DOWN A WORKER TREE, one worker at a time, each to adopt at its own turn boundary. Walks
   * children because a sub-agent holds its own provider for its whole life; the duck-typed test is what
   * keeps repls and shells - the other kinds in the same tree - out of it.
   */
  private handModelTo(
    w: Parameters<NonNullable<Agent["rollout"]>["spawn"]>[1],
    given: Parameters<typeof Agent.open>[0],
  ): void {
    const adopt =
      (w as { adoptModelAtNextTurn?: (s: string, m: number) => void }).adoptModelAtNextTurn;
    if (typeof adopt === "function") adopt.call(w, given.provider, given.maxContext);
    for (const c of w.children ?? []) this.handModelTo(c, given);
  }

  conversationFile(sess: { id: string; path: string }): string {
    return join(sess.path, SESSIONS_DIR, sess.id, CONVO_DIR_MARKER);
  }

  /**
   * WHERE THIS CONVERSATION'S PICTURES GO, as `projectRich` asks for them — the same `shown/` folder a
   * reply's `![alt](path)` snapshot lands in (`loom/shown.ts`), so a page fetches a picture from ONE
   * address whichever way the picture reached the transcript.
   *
   * The bytes come from the BLOCK rather than from its `path`: by the time a resumed conversation is
   * drawn, the file an `attach()` block names can be gone (TMPDIR is swept at the end of a run), while the
   * base64 in the block is the copy loom kept. Content-addressed, so projecting the same transcript twice
   * writes one file and names it the same both times.
   */
  private pictures(sess: { id: string; path: string }): ImageSnapshots {
    const file = this.conversationFile(sess);
    let sink = this.pictureSinks.get(file);
    if (!sink) {
      const dir = shownDir(file);
      sink = (bytes: Uint8Array) => {
        const r = writeSnapshot(dir, bytes);
        return "name" in r ? { key: r.name } : { missing: r.reason };
      };
      this.pictureSinks.set(file, sink);
    }
    return sink;
  }

  /**
   * The root's harness notices, written from its handoff — the whole write side of `loombot/notices.ts`.
   * Stamped with the handoff's own time, which is the only anchor a record carries (`NoticeRecord.at`).
   *
   * Nothing throws out of here: it runs on the handoff path, and a record is worth less than the turn.
   */
  private recordNotices(sess: Session, h: Handoff): void {
    if (!h.notices?.length) return;
    appendNotices(
      noticesFile(this.conversationFile(sess)),
      h.notices.map((text) => ({ at: h.at, text })),
    );
  }

  /**
   * This session's harness notices, memoised on the file's own identity.
   *
   * A MEMO, not state, for the reason `diskItems` gives: the key is the path plus mtime plus size, so the
   * only thing it can hand back is what the current bytes say. Read for an OPEN session too — the file is
   * the single record, so the page a reload draws and the page a restart draws come from the same bytes,
   * which is what `live-only` could not give and what Xiaohu lost an evening to.
   */
  notices(id: string): NoticeRecord[] {
    const sess = this.sessions.get(id);
    if (!sess) return [];
    const file = noticesFile(this.conversationFile(sess));
    const key = this.noticeKey(sess);
    // No notices file at all is the normal case for a conversation nothing went wrong in.
    if (!key) return [];
    const hit = this.noticeCache.get(id);
    if (hit && hit.file === file && hit.key === key) return hit.recs;
    const recs = readNotices(file);
    this.noticeCache.set(id, { file, key, recs });
    return recs;
  }

  /**
   * PARKED BECAUSE THE LAST TURN FAILED — which is not `idle`, and is the second half of the 2026-09-25
   * report: the page said `idle` while every turn was being refused, and idle is the one word that tells a
   * reader there is nothing to see.
   *
   * DERIVED, not stored, and deliberately NOT a new `WorkerStatus`. The status axis is one question — what
   * is this worker doing, and can it progress without me — and `idle` answers it correctly: nothing will
   * move until you say something. What it cannot carry is WHY, and a sixth word in an enum shared by the
   * agent's own state machine, the TUI row, `describe()` and the panel is a second vocabulary for one
   * question (`worker/types.ts` records what two of them cost). So the status stays what it is and loombot
   * adds the reason beside it, out of the record it already keeps.
   *
   * The predicate is exactly "the last thing that happened was a harness notice":
   *
   *  - nothing is in flight (`session.busy`) — while a turn is running `thinking` is the truth;
   *  - the newest notice is at least as new as the newest message (`newestAt`), so nothing has been said
   *    since. By TIME: an index anchor read "at or past the end" after every compaction, which rewrites the
   *    transcript shorter — a two-day-old interrupt parked a working root that way (`NoticeRecord.at`).
   *
   * That covers the class rather than the provider error: an interrupt, a TTL expiry, a quarantine, a
   * compaction failure all park the root the same way and all say so through the same field. And it heals
   * itself — one more message or reply is newer than the notice, and the page goes quiet again.
   */
  stalled(id: string): { at: number; text: string } | undefined {
    const session = this.sessions.get(id)?.agent;
    if (!session || session.busy) return undefined;
    const last = this.notices(id).at(-1);
    if (!last) return undefined;
    const said = newestAt(session.rollout.root?.transcript ?? []);
    return last.at >= said ? { at: last.at, text: last.text } : undefined;
  }

  /** The notices file's identity — mtime and size, or "" when there is none. Keys both memos. */
  private noticeKey(sess: Session): string {
    try {
      const st = Deno.statSync(noticesFile(this.conversationFile(sess)));
      return `${st.mtime?.getTime() ?? 0}:${st.size}`;
    } catch {
      return "";
    }
  }
  /**
   * Every SESSION loombot knows about, loaded or not — the side panel.
   *
   * Rows come from the INDEX, not from a scan: a session is something you started deliberately, so loombot
   * never goes looking for conversations to show you. What it reads per row is that session's OWN ROW —
   * `row.json` beside its conversation, which carries `title`, `turns` and `at` — so a row says what the
   * session is about and when it last did anything, not only where it works, and a CLOSED session's
   * conversation is not parsed at all (card t20261109-144538-1c13, `sessions.ts`). A LIVE session is the
   * exception and stays one: its transcript is in memory a turn ahead of its file, so this reads the
   * transcript for the conversation you are having and the row for every other.
   *
   * A session whose directory has GONE is still listed, with `turns: 0` — the row is how a person discovers
   * it moved and deletes it. Silently dropping rows for missing paths would make the list edit itself,
   * which is the one thing a list must not do.
   */
  /** The per-directory listing cache `listingOf` reads - see its doc for the measurement. */
  private listings = new Map<string, { at: number; list: ReturnType<typeof listSessions> }>();

  list(): SessionSummary[] {
    // TWO GROUPS, AND WITHIN EACH ONE THE MOST RECENTLY USED FIRST (card t20261123-213253-de24).
    // Running first, then — below the panel's divider — the closed ones, because that is the one grouping
    // Xiaohu asked for on 2026-09-25 and a person reads "what is up" before "what was". Inside a group the
    // key is `lastUsed`: a message, an open or a close, whichever is newest, and creation only for a session
    // nobody has used. It used to be `startedAt` for one group and `stoppedAt` for the other — see
    // `lastUsed` for the reported case that got wrong. Sorted on the sessions rather than on the summaries,
    // because the summary a browser is sent carries no timestamp of its own: the order IS the information,
    // and the group is `running`.
    //
    // THIS IS THE ONE PLACE BOTH SURFACES READ. The sidebar draws `GET /apis/sessions` (and the same rows,
    // written into the page as `PANEL_BOOT`), and the picker's welcome draws those same rows — so the panel
    // and the picker cannot order one list two ways. `sessionFolders` is a different question (which
    // folders exist, for `adopt`) and its id order is creation order, deliberately and for that job only.
    // **THE ORDER IS TOTAL, AND THE LAST WORD IS THE ID** (2026-11-11). A stamp is a millisecond and a
    // conversation file's mtime is a millisecond, so two rows CAN tie: two agents that finished inside one
    // millisecond, or two files pinned to the same instant. A tie used to leave the order to `Array.sort`'s
    // stability, and therefore to the order the rows went INTO this map - the order `create` was called in, or,
    // after a restart, whatever `sessionFolders` listed. That is a promise nothing in this file made: the panel
    // would come back in one order and be free to come back in another, from the same disk. The id is the one
    // per-session fact that is unique, is never reused, and sorts (§ `idLast`), so the comparator ends on it and
    // the same set of sessions always comes back in the same order.
    const rows = [...this.sessions.values()]
      // ONE ROW READ PER SESSION, built here rather than after the sort: the key needs the row's own `at`
      // and `created` (see `lastUsed`), and the sort needs the row. The count of `summary()` calls is
      // unchanged — this is the same one read per session, moved in front of the sort.
      .map((sess) => ({ sess, row: this.summary(sess) }))
      .map(({ sess, row }) => ({
        sess,
        row,
        k: {
          group: this.isRunning(sess) ? 1 : 0,
          at: lastUsed(sess, row.at, row.created),
        },
      }))
      .sort((x, y) => (y.k.group - x.k.group) || (y.k.at - x.k.at) || idLast(x.sess.id, y.sess.id))
      .map(({ row }) => this.stamp(row));
    // ONCE PER ROW IT JUST RETURNED: an id the panel no longer holds keeps no form, so a machine that has
    // deleted a thousand sessions does not carry a thousand dead entries.
    const live = new Set(rows.map((r) => r.id));
    for (const id of [...this.rowRevs.keys()]) if (!live.has(id)) this.rowRevs.delete(id);
    return rows;
  }

  /**
   * ONE ROW'S CONTENT, BEFORE ITS `rev` — the projection `list()` draws and `row()` answers with, so a
   * single row cannot come to disagree with the list it belongs to. Everything here is per SESSION
   * rather than per panel: what it is called, what it is doing, and where.
   *
   * THE ORDER IS NOT HERE. Which group a row is in and where it sits inside it is `list()`'s, because
   * the row a browser is sent carries no stamp of its own: the order IS the information (see `open()`).
   */
  /**
   * THE SESSIONS IN ONE DIRECTORY, READ ONCE A SECOND RATHER THAN ONCE PER ROW PER TICK.
   *
   * MEASURED 2026-11-09 while the daemon sat at 100% CPU with a panel open: `listSessions(workdir)` takes
   * 34 ms over the 14 sessions in `/Users/xxie/Workspace`, and `summary()` called it ONCE PER SESSION on
   * every tick - six sessions meant six identical reads, and `pushClients` runs at 4 Hz, so the tick alone
   * spent 814 ms of every second re-reading the same directory. A fresh daemon with no browser attached
   * measured 3.4% CPU, which is what says the cost is in this path and not in idling.
   *
   * A SECOND IS THE RIGHT WINDOW: a row's times and turn count are prose about a conversation, not a
   * real-time signal, and the panel's own push is the only reader of this.
   *
   * AND THE LISTING ITSELF NO LONGER PARSES ANYTHING: since `row.json` (card t20261109-144538-1c13) a
   * closed session is read from its row, so what this cache now bounds is a scroll of a few hundred small
   * files rather than a parse of a few hundred conversations.
   */
  private listingOf(path: string): ReturnType<typeof listSessions> {
    const cached = this.listings.get(path);
    const now = Date.now();
    if (cached && now - cached.at < 1_000) return cached.list;
    const list = listSessions(path);
    this.listings.set(path, { at: now, list });
    return list;
  }

  private summary(sess: Session): Omit<SessionSummary, "rev"> {
    // ONE UNREADABLE FILE COSTS ONE ROW. `listSessions` throws on a session file that does not parse
    // (a torn last line from a killed writer) — ANY session in the folder, not only this one — and this
    // list is the first paint of `/` and of every `/session/<id>`, and the panel's read. Measured before the
    // catch: one broken CLI session in one directory made all three a 500 for EVERY session, and the
    // panel's read swallowed the 500 and froze. The row says what is wrong instead of a title.
    let info: ReturnType<typeof listSessions>[number] | undefined;
    let unreadable = "";
    try {
      // THIS SESSION'S OWN conversation, found by its id — which is its folder's name. It used to look
      // for the one fixed name every directory shared; two sessions in one directory is why it cannot.
      info = this.listingOf(sess.path).find((i) => i.id === sess.id);
    } catch (e) {
      unreadable = "(cannot read the sessions in " + join(sess.path, SESSIONS_DIR) + ": " +
        (e instanceof Error ? e.message : String(e)) + ")";
    }
    const root = sess.agent?.rollout.root;
    // WHAT IT IS RUNNING ON NOW - the picker's OTHER mark, and only a session with a worker has it
    // (`runningModel` above says why absence is the honest answer for the rest, and why it is a name rather
    // than a spec). Through `modelLabel`, which reads `model(id)`: the live root, so it follows a handover
    // at a turn boundary, and the state frame's `model` goes through the same function (`routes.ts`
    // `frameTail`), so a row and a frame cannot name different models for one session.
    const runningModel = sess.agent ? this.modelLabel(sess.id) : "";
    // A LOADED session answers from its LIVE transcript; a closed one from its file. Not two accounts
    // of one conversation — the same one, read wherever it currently is: the file is written when the
    // agent saves, so the row for the conversation you are having would otherwise lag behind the
    // screen next to it.
    const live = root?.transcript;
    // THE NAME, from `sessions.ts` — the one mechanism, so this row and `loom --resume`'s notice
    // cannot disagree about what a session is called. A LIVE transcript is passed in rather than
    // letting it read the file, which lags a turn behind; a closed session is answered from the
    // listing, which read the file once already and derived the same name from it.
    // **A ROW CREATED AND NOT YET SPOKEN IN STILL HAS ITS NAME** (2026-10-22, card
    // t20261022-043219-09eb). Creation and the first message are two events (see `routes.ts` POST
    // /apis/sessions), so for as long as a picture takes to upload the row has a name file and an EMPTY
    // conversation — and a conversation with no message in it derives no name, so the title would read
    // "(unnamed)" until the message landed. The name file is one small read, taken ONLY when the listing
    // gave no name; `info.name` is used otherwise, off the conversation that was already read.
    // AND A NAME THAT WAS ONLY EVER DERIVED IS A CACHE, so this reads the file through `storedName`: an
    // authored name (a rename, a summary) answers, and a `derived` one only while it still passes the rule
    // that produced it. That is the second half of the throwaway bug — a `session.json` written before the
    // substance rule holds "ok", the listing has no name to give (there is nothing to derive one from), and
    // a row that trusted the file would put "ok" on screen for the rest of the session's life.
    const stored = info?.name ? undefined : storedName(readName(this.conversationFile(sess)));
    const name =
      (live
        ? sessionName(this.conversationFile(sess), live)?.name
        : (info?.name ?? stored?.name)) ??
        "";
    const turns = live ? requestCount(live) : info?.turns ?? 0;
    return {
      id: sess.id,
      // NO "(nothing said yet)" ANY MORE, and its absence is part of the change rather than tidying:
      // what is left is the two real failures: a transcript that cannot be read (a torn line, an
      // old-format file), which says so, and a folder with a conversation in it and no human message
      // yet. (A row with NO conversation is not a failure — it is the space between creating a session
      // and sending its first message — and it answers with the name its request gave it.)
      // AND WHEN THERE IS NO NAME, THE ROW SAYS WHICH KIND OF NO-NAME IT IS (`UNNAMED`/`NAMELESS`): a
      // session nobody has said anything in yet is unfinished, and one with turns that never said anything
      // with substance HAS NO NAME YET — the difference the owner's screenshot could not see, where a
      // forty-five-turn session read `(unnamed)` as if it were brand new.
      title: name || unreadable || (turns > 0 ? NAMELESS : UNNAMED),
      last: (live ? lastRequest(live) : info?.last) ?? "",
      path: sess.path,
      // FROM THE DISK, always: last activity is when the conversation was last WRITTEN, which is the
      // same number `listSessions` orders a `/resume` list by — so the panel and the CLI cannot
      // disagree about which of two sessions was used last.
      at: info?.at ?? 0,
      // CREATED, not last active: with one loombot workdir and a name two rows may share, the time a row
      // began is the only thing left that tells two similar rows apart. From the ID (a stamp), which
      // survives a copy and a filesystem without birthtimes; the listing's fallback covers a session
      // somebody named by hand.
      created: idTime(sess.id) ?? info?.created ?? 0,
      turns,
      open: Boolean(sess.agent),
      // AND THE STATUS WORD IS NOT HERE ANY MORE (card t20261104-060017-0253). It left with `stalled`
      // beside it, and both left for the same reason: a session's STATE is said ONCE now, by the control
      // frame that states it on every transition (`relay/protocol.ts` `encodeStateFrame`, written by
      // `routes.ts` `stateTick`), and this row is the CONTENT a panel draws. That is not a tidiness
      // rule: the row's form is what a `rev` is bumped for (`stamp` below), so a status word living here
      // made every turn end re-send a panel frame - the duplicate the change exists to delete. A reader
      // that wants the state asks `routes.ts` for the row as IT sends it, which carries
      // `state: {state, since}` from `state.ts`, or hears the frame.
      //
      // AND `closed` IS A STATE, the fourth one (2026-11-04): a session with no worker says so in the word the panel
      // draws, rather than the panel inferring it from `open` - a page and a machine spelling one fact two ways is
      // exactly the drift the word is here to stop.
      //
      // **A ROW ALWAYS CARRIES IT, WHICH IS THE SPLIT THE OWNER CHOSE** (card t20261104-060017-0253, 2026-11-04): the
      // BINARY frame is full - a snapshot, authoritative for the moment it is sent, sent on attach and when content
      // changes - and the CONTROL frame is incremental, one session's transition. So a panel that has just opened reads
      // every state off its own rows and needs no frame it missed, and an open panel patches from the state frames. A
      // row that always carries `state` is what makes the snapshot trivially correct: there is no field to remember to
      // add to the snapshot alone, and no second shape for a client to have to know about.
      // THE STATE, AS A WORD, for the reader that has no socket: a page's first paint and `GET /apis/sessions`
      // are where a panel gets the dots it never saw a frame for. It is the SAME function that produces every
      // state frame (`state.ts` `stateOf`), so the two cannot spell a status differently, and it is the one
      // field `stamp` below deliberately drops: a status flip must not bump a `rev`, or the row would be a
      // content frame announcing a state — the duplicate this change deletes.
      state: stateOf({
        status: sess.agent ? root?.status ?? "idle" : "closed",
        busy: sess.agent?.busy ?? false,
        stalled: !!this.stalled(sess.id),
      }),
      running: this.isRunning(sess),
      // THE SESSION'S OWN MODEL, when it has one, for the row's picker (`chosenModel` above says why
      // this is the stored choice and not a resolution).
      ...(sess.model ? { chosenModel: sess.model } : {}),
      // AND WHAT IT IS ON NOW, beside it, because the two are different facts and the picker marks them
      // as such (card t20261109-101443-b052). Absent - never resolved - when no worker holds this session.
      ...(runningModel ? { runningModel: runningModel } : {}),
    };
  }

  /**
   * ONE ROW, STAMPED — exactly what `GET /apis/sessions` would say about this session at this moment,
   * with the same `rev` it would get in the list.
   *
   * FOR A ROUTE THAT ANSWERS ABOUT ONE SESSION (POST /session/<id>/open, `routes.ts`), which used to be a read
   * of the whole list: `list()` reads every session's conversation file to say what each row is, and a
   * press that starts one session wants one row rather than the cost of the panel.
   *
   * UNDEFINED IS THE HONEST ANSWER for an id this registry does not hold; the caller decides what that
   * means on the wire, and every route that reaches here has already answered 404 for it.
   */
  row(id: string): SessionSummary | undefined {
    const sess = this.sessions.get(id);
    return sess === undefined ? undefined : this.stamp(this.summary(sess));
  }

  /**
   * ONE ROW, STAMPED WITH ITS REV — the only place a rev is ever handed out.
   *
   * THE FORM IS COMPARED, NOT A LIST OF FIELDS: what makes a row new to a reader is that it SAYS something
   * different, and a list of the fields somebody remembered to watch goes stale the first time a field is
   * added to this row. `rev` is 0 in the form, so the comparison is about everything else, and the row that
   * comes back unaltered carries the number it already had.
   */
  private stamp(row: Omit<SessionSummary, "rev">): SessionSummary {
    // THE STATE IS NOT PART OF THE FORM, and that is the whole of why a status flip never sends a row: the row's
    // form is what a `rev` is handed out for, and a state that reached here would make every turn end a content
    // frame again (`relay/protocol.ts` `encodeStateFrame` is where a change is announced).
    const form = JSON.stringify({ ...row, rev: 0, state: undefined });
    const held = this.rowRevs.get(row.id);
    if (held !== undefined && held.form === form) return { ...row, rev: held.rev };
    const rev = ++this.nextRev;
    this.rowRevs.set(row.id, { form, rev });
    return { ...row, rev };
  }

  /**
   * The Agent for a session, opening it if it is not loaded.
   *
   * Idempotent and safe to call per socket message: an already-open session is returned as-is, which is what
   * makes "click a session and start working" cost nothing after the first message.
   *
   * **ONLY THE BRANCH THAT CREATES A SESSION IS A START, and only it stamps `startedAt`.** This is called for
   * EVERY socket frame and for every click on a row, so the already-open branch has to be free of side
   * effects on the order: stamping there is the bug Xiaohu reported twice — first as rows jumping during a
   * turn (2026-09-24), then as a click on a RUNNING session still sending it to the top (2026-09-25).
   *
   * A session whose root has ENDED (`failed`, `stopped`, `exited`) counts as not open: it is replaced by a
   * fresh one, resumed from the same conversation file, and that is a start. Such a session cannot be sent
   * to — `Worker.send` throws on a terminal worker — so returning it would leave a row that is drawn as
   * closed (see `isRunning`) and that a click does not start, which is exactly what the request forbids.
   *
   * Concurrent calls for one closed session share ONE start: the page request and its socket both open,
   * and two sessions over one conversation file is the thing this registry exists to prevent.
   *
   * No fixed `traceDir`: trace directories are per RUN, and `session.ts` is explicit that sharing one is
   * what made each run overwrite the previous one's traces. `Agent.open` derives its own, under the
   * session — so a run's logs sit beside the conversation they belong to.
   */
  async open(id: string): Promise<Agent> {
    const sess = this.sessions.get(id);
    if (!sess) throw new Error(`no such session: ${id}`);
    if (sess.agent && this.isRunning(sess)) return sess.agent;
    const pending = this.starting.get(sess);
    if (pending) return pending;
    const start = this.start(sess);
    this.starting.set(sess, start);
    try {
      return await start;
    } finally {
      this.starting.delete(sess);
    }
  }

  /** The closed -> running transition: a new Agent for `sess`, and the stamp that puts it at the top. */
  private async start(sess: Session): Promise<Agent> {
    // A STOP STILL TEARING DOWN is waited out first: `closeSess` clears `sess.agent` before it awaits the
    // teardown, so without this a click during a stop would open a second session over the conversation file
    // the first is still writing. Its failure is not this start's: the old session is gone either way.
    await this.closing.get(sess.id)?.catch(() => {});
    // A dead session is torn down first. Not stamped, because it is not running — its root ending already
    // did (below). `teardown` and NOT `close()`: this start is already in `starting`, and `close()` waits
    // for the start in `starting` — so calling it here would be this start waiting for itself.
    if (sess.agent) await this.teardown(sess);
    // **THE SESSION'S OWN MODEL GOES IN HERE** (2026-10-11), or a choice made for this conversation reaches
    // nothing: `sessionOptions` is the ONE door a start resolves its provider through (`serve.ts`
    // `sessionOptionsFor` -> `sessionProvider`), and the choice is what makes `setModel` a setting rather
    // than a note. `sess.model` is read off the disk at `adopt` and kept in step by `setModel`, so this is
    // the same string `model()` answers with for a session that is not running - one answer, two readers.
    const given = this.opts.sessionOptions({ id: sess.id, path: sess.path, model: sess.model });
    const agent = await (this.opts.openSession ?? Agent.open)({
      ...given,
      // The two the WORKSPACE decides, applied LAST so no caller's spelling can win: the directory the
      // agent may read and write, and the one conversation file for it. The old code let the call site
      // spell the session path while `list()` spelled another, which is how a CLI-made conversation came
      // to be listed, opened at a path that did not exist, projected empty and greeted as new.
      workdir: sess.path,
      sessionFile: this.conversationFile(sess),
      // This loombot's home unless the caller named one: the personal library the session's prompt names and
      // grants is the one under the home this registry was built with, not whatever HOME reads at open.
      home: given.home === undefined ? this.home : given.home,
      // WHAT LETS THIS SESSION PUBLISH A UI. The session id is bound in HERE, not carried in a
      // registration request: an app never names the session it appears in, because the answer is a
      // fact loombot holds about the session its caller belongs to (ruling 3). A `loom` run in a terminal
      // gets no layer at all and `/app/register` refuses, which is the answer to how a terminal session
      // publishes a UI: it does not.
      apps: this.registered.layerFor(sess.id),
      frontEnd: "web",
      // THE ROOT'S HARNESS NOTICES, to the file beside its conversation (`loombot/notices.ts`). This hook is
      // the whole mechanism: `Handoff.notices` is a FIELD the harness already fills for every notice the
      // root emits — a provider error, an interrupt, a quarantine, a compaction failure — and loombot was
      // simply the one front end not reading it. Nothing in `loom/` changes, and in particular nothing is
      // appended to the transcript: that is what keeps "continue" a byte-identical retry.
      onHandoff: (h) => {
        this.recordNotices(sess, h);
        given.onHandoff?.(h);
      },
    });
    const root = agent.start();
    sess.agent = agent;
    sess.startedAt = this.tick();
    // RUNNING -> CLOSED WITHOUT A CLICK: the root ended on its own (a crash, or a provider error in a mode
    // that is fatal). The row leaves the running group the moment that happens — `isRunning` reads the
    // root — so it is stamped then, and lands at the top of the closed group like any other stop. Guarded
    // on identity so an ending CAUSED by `close()` (which clears `sess.agent` first) stamps nothing here:
    // `close()` has already decided whether that ending is a stop.
    root.done.then(() => {
      if (sess.agent !== agent) return;
      sess.stoppedAt = this.tick();
      // Ended on its own with your words still queued: nobody will ever drain them.
      this.keepUnsent(sess, agent);
    });
    return agent;
  }

  /**
   * WHAT "RUNNING" MEANS for the panel: a live session whose root worker is not terminal.
   *
   * Not `Boolean(sess.agent)`. A root that has `failed`, `stopped` or `exited` leaves its session open —
   * nothing collects it — but it will not answer: `Worker.send` throws on a terminal worker, so the next
   * thing typed is refused. Nobody would call that running, so it is drawn with the closed group, and a
   * click on it starts a fresh session (`open()`). Every non-terminal status — `idle`, `parked`,
   * `thinking`, `running`, `waiting` — is running: an idle agent still holds its repl and its workers.
   */
  private isRunning(sess: Session): boolean {
    return Boolean(sess.agent) && !sess.agent!.rollout.root?.terminal;
  }

  /**
   * A stamp for a transition: wall-clock ms, but strictly increasing within this registry.
   *
   * Wall clock so a stop stamped now compares against the disk seeds `adopt` read (`stoppedAt`); strictly
   * increasing because two transitions in one millisecond would otherwise tie, and a tie leaves the order
   * to whatever the Map's insertion order happens to be.
   */
  private tick(): number {
    this.clock = Math.max(Date.now(), this.clock + 1);
    return this.clock;
  }

  /** Close a session back to its file. The conversation survives; the processes do not.
   *
   * `report`, when a shutdown is collecting one, is what makes the quit say what it killed — one RUN node
   * per session, and every kill site inside it recording against that node (`loom/shutdown.ts`). */
  async close(
    id: string,
    report?: ShutdownReport,
    { shutdown = false }: { shutdown?: boolean } = {},
  ): Promise<boolean> {
    const sess = this.sessions.get(id);
    if (!sess) return false;
    return await this.closeSess(sess, report, { shutdown });
  }

  /**
   * THE CLOSE, for a session object — which `delete` needs, because it has taken the row out of `sessions`
   * already. Its contract is "nothing is running afterwards", and a session still being BUILT is running
   * a moment later, so:
   *
   *  · A START IN FLIGHT is waited for, then what it produced is closed. Before this, `sess.agent` was
   *    still undefined inside that window, the close did nothing, and the start attached a live session a
   *    moment later — a stop silently dropped, and under `forget` an agent no route could reach and no
   *    shutdown would close. Looped, so a start that failed and was immediately retried is waited for too.
   *  · A START THAT FAILS does not make this throw: nothing is running, which is what was asked for. The
   *    caller of `open()` gets the failure; the stop does not.
   *  · A CLOSE ALREADY IN FLIGHT (two stops during one start) is waited for rather than raced, so the
   *    second caller also returns with nothing running. It reports `false`: it closed nothing itself.
   */
  private async closeSess(
    sess: Session,
    report?: ShutdownReport,
    { shutdown = false }: { shutdown?: boolean } = {},
  ): Promise<boolean> {
    // Only the END of an in-flight start or close matters here; its failure is reported by whoever began it.
    for (let p = this.starting.get(sess); p; p = this.starting.get(sess)) await p.catch(() => {});
    if (!sess.agent) {
      await this.closing.get(sess.id)?.catch(() => {});
      return false;
    }
    const closing = this.teardown(sess, report, { shutdown });
    this.closing.set(sess.id, closing);
    try {
      return await closing;
    } finally {
      if (this.closing.get(sess.id) === closing) this.closing.delete(sess.id);
    }
  }

  /** Tear down the session `sess` holds NOW, waiting for nothing. `closeSess` is the one that waits. */
  private async teardown(
    sess: Session,
    report?: ShutdownReport,
    { shutdown = false }: { shutdown?: boolean } = {},
  ): Promise<boolean> {
    const id = sess.id;
    const s = sess.agent;
    if (!s) return false;
    // RUNNING -> CLOSED: the row goes to the top of the closed group. Stamped only when it WAS running — a
    // session whose root already ended was stamped by that ending, and stopping the corpse is not a second
    // stop. NOT at shutdown: the stamps live in this process's memory and die with it, and a restarted
    // loombot orders the closed group from the disk seed instead (`adopt`).
    if (this.isRunning(sess) && !shutdown) sess.stoppedAt = this.tick();
    // Cleared BEFORE awaiting: `close()` cascades stop() through the worker tree and can take a moment,
    // and a socket arriving in that window must not be handed a Agent that is being torn down.
    sess.agent = undefined;
    // THE MODEL MEMORY GOES WITH THE AGENT. `sessionOptions` remembers the spec a session was resolved onto
    // for the SAME RUN's later questions; once the agent is gone, the next start is a new run and must
    // resolve afresh. That is what makes "change the model, then restart that session" true - and why this
    // is here rather than on deletion, which is only the last way a session stops.
    this.opts.sessionOptions.forget?.(id);
    const record = report?.run(id, id);
    // Taken BEFORE the close, because the close itself can consume them: stopping the root ends a running
    // exec, the loop drains its queue for the next turn and then returns on seeing it is terminal — so the
    // words leave the queue and reach neither the transcript nor the screen. Measured, not argued: reading
    // the queue AFTER the close found it empty with both queued messages gone.
    const unread = this.unreadMark(s);
    try {
      // `Agent.close` writes the run's files (`meta.json`, `prompt/`) from the rollout's own result:
      // there is no result to forget any more (round-2 D1). This used to pass `undefined` while close
      // wrote only when given one, so no loombot close wrote them (tracking:session-review-2026-09).
      await s.close(undefined, record);
    } finally {
      // In a `finally` so a session that threw on its way down is still a run with a duration and a
      // subtree, rather than an entry the report has to call unsettled.
      record?.done();
      // Whatever the root had accepted and not read when it stopped is never going to be read: back to
      // the page's draft with it, rather than gone. Not at shutdown — no page is left to hand it to.
      if (!shutdown) this.keepUnsent(sess, s, unread);
    }
    // A BACKSTOP, not the path that matters: closing the session cascades `serverGone` through every MCP
    // server it held, so the registrations are normally gone before this line. It is here for the endings
    // that skip a teardown — a session that threw on its way down would otherwise leave a tab whose
    // process is dead, which is the exact state ruling 2 exists to make impossible.
    this.registered.dropSession(id);
    return true;
  }

  async closeAll(report?: ShutdownReport): Promise<void> {
    for (const id of [...this.sessions.keys()]) await this.close(id, report, { shutdown: true });
    // And the rows `forget` has already let go of: their close may still be waiting on a start, and a
    // shutdown that returned before it would leave that start's processes behind loombot.
    await Promise.all([...this.detached].map((p) => p.catch(() => {})));
  }

  /** What every OPEN session is holding, summed: the counts a shutdown announces before it starts. */
  shutdownInventory(): Inventory {
    let inv = emptyInventory();
    for (const sess of this.sessions.values()) {
      if (sess.agent) inv = plusInventory(inv, sess.agent.inventory());
    }
    return inv;
  }
  /**
   * The transcript projection for `id` — from the live Agent when one is open, and from the
   * conversation FILE when one is not.
   *
   * **An OPEN agent with nothing in it gets the welcome notice instead of a blank page.** The terminal
   * does this at `main.ts:501` and the condition there is the load-bearing part: greet only when nothing
   * was resumed, because a resumed session shows its own transcript and that says where you are far
   * better than a banner. The same condition here, read off the PROJECTION rather than off
   * `session.resumed`: zero items is exactly "nothing to show", and it covers a case the terminal's flag
   * does not — a session file that exists but projects to nothing.
   *
   * **Why it is computed here and not stored.** The alternative is to push a notice into a list the
   * registry keeps beside the transcript, so the greeting stays in scrollback the way the terminal's does.
   * That is a SECOND ACCOUNT of one conversation, which is the bug class `transcript.ts` and `web.ts` were
   * both written to make unrepresentable — and it cannot be put in the transcript itself, because the
   * transcript is what the model sees and a banner is not addressed to the model. So the greeting is a
   * function of the transcript, and it goes away the moment there is anything real to show. That is a
   * genuine difference from the terminal, and it is the right side of the trade: the greeting exists to
   * answer "is this thing pointed at the right model" on an empty page, which is the only time it is asked.
   *
   * **A CLOSED agent projects its FILE, and still gets no greeting.** Those were two halves of one
   * sentence and only one half was load-bearing. The greeting must stay away for the reason it always
   * had to: with no session there is no provider, and a banner naming one would lie. But projecting
   * NOTHING was never that same claim. The conversation is on disk, `list()` above is already reading
   * it through `listSessions` to label the row you clicked, and showing a blank page for a row that
   * says "40 turns" is the bug Xiaohu reported — `/stop` used to blank the transcript of the agent you
   * had just been talking to, though nothing had been lost.
   *
   * **This is not the second account, and it is one line away from being one, so: nothing is stored and
   * nothing is merged.** `loadSession` is the same reader a resume goes through (`session.ts:108`,
   * `const resume = file ? loadSession(file) : undefined`), `projectRich` is the same projection the
   * open branch uses, and `project` skips the system message — so an open agent and a closed one
   * project the same items from the same bytes, and there is no second code path deciding what was
   * said. A second ACCOUNT would be a list kept BESIDE the transcript, able to disagree with it. This
   * is the transcript, read from where it lives.
   */
  /**
   * THE MODEL THIS SESSION RUNS ON, asked through the SAME door the greeting and the panel row use
   * (`sessionOptions`, resolved once per session and remembered). One answer for the whole session, because
   * the choice is resolved per SESSION (Xiaohu, 2026-10-11): it is what the root, and any child that names
   * no provider of its own, run on. A child MAY carry its own provider - `startWorker.agent` takes one, and
   * a child that names none inherits its PARENT rather than the root (`tests/subagent_provider_test.ts`) - so
   * this is the SESSION model, not a claim about every row a card draws. A session still running gets the
   * choice it resolved with; one
   * that has stopped has already forgotten it, and this then answers what a RESTART would use, which is the
   * truth about that session. Empty when no such session is held.
   */
  model(id: string): string {
    const sess = this.sessions.get(id);
    if (!sess) return "";
    // TWO STATES, TWO TRUE ANSWERS. A RUNNING session is asked what it is running on and anything else is
    // asked what a restart would use, which is that choice when there is one. Answering the first question
    // with the second is how a card comes to say a model the session is not on.
    //
    // A RUNNING SESSION IS ASKED THE LIVE ROOT, NOT `sess.agent.spec` (Xiaohu, 2026-10-11). That accessor
    // is `opts.provider` - the string the session was BUILT with - so it goes stale the moment a handover
    // is adopted at a turn boundary, and the card would name the model the session left. The root own
    // `providerSpec` moves with its provider (measured on card a844: the wrong answer is exactly this one).
    if (sess.agent) return sess.agent.rollout.root?.providerSpec ?? sess.agent.spec;
    return this.opts.sessionOptions({ id: sess.id, path: sess.path, model: sess.model }).provider;
  }

  /**
   * THE CONFIG ENTRY THIS SESSION RUNS ON, FOR A PERSON TO READ (Xiaohu, 2026-10-12): `deepseek-4-1-flash`,
   * not `deepseek-4-1-flash:deepseek-ai/DeepSeek-V4.1-Flash@https://api.siliconflow.com/v1`. He sent a
   * screenshot of the long form wrapping onto three lines in a phone-width status row: "just the config name,
   * the model id and url are not needed".
   *
   * A SPEC IS `NAME:MODEL[@URL]` - `SpecChoice.spec` says so in those words - and NAME is the config entry
   * (or a built-in protocol, when a file `default` names one). So the part before the FIRST colon is the
   * name and everything after it is what he does not need. The first colon, because the URL after `@` has one
   * too. Nothing is cut when the spec has no colon at all: the whole spec beats an empty label.
   *
   * DERIVED FROM `model()`, so it follows a session that adopted a model at a turn boundary - the label is a
   * function of what it is on NOW, and cannot go stale the way a stored string would.
   */
  modelLabel(id: string): string {
    const spec = this.model(id);
    const cut = spec.indexOf(":");
    return cut > 0 ? spec.slice(0, cut) : spec;
  }

  items(id: string): WebItem[] {
    const sess = this.sessions.get(id);
    if (!sess) return [];
    const s = sess.agent;
    if (!s) return this.diskItems(id);
    const items = projectRich(s.rollout.root?.transcript ?? [], {
      notices: this.notices(id),
      pictures: this.pictures(sess),
    });
    if (items.length) return items;
    return [welcomeItem({
      provider:
        this.opts.sessionOptions({ id: sess.id, path: sess.path, model: sess.model }).provider,
      // The WORKSPACE, which is what the greeting is about: the directory this agent may read and write.
      workdir: sess.path,
      servers: s.mountedServers,
    })];
  }

  /**
   * The human's messages the root has ACCEPTED and not yet read: sent while it was mid-turn, waiting in its
   * input queue for the next turn boundary. The page draws them under the log, marked queued.
   *
   * **Not a second account of the conversation.** It is the root's own queue, read at push time
   * (`AgentWorker.queuedInputs`), and the drain that takes a message out of it puts that message in the
   * transcript in the same synchronous step — so any one frame has it in exactly one of `items` and
   * `queued`, and it moves from one to the other with no frame in which it is in neither or both.
   * Projected with the transcript's own `projectRich` from the same rendered message the drain appends,
   * so the queued item and the item it becomes are the same item.
   *
   * Empty for a closed session: nothing is queued where nothing is running.
   */
  queued(id: string): WebItem[] {
    const sess = this.sessions.get(id);
    const root = sess?.agent?.rollout.root;
    if (!sess || !root || root.terminal) return [];
    // NO NOTICES HERE, on purpose: a queued message is drawn under the log rather than among it, and the
    // notices in this frame are already drawn by `items`. A picture it carries still needs somewhere to go,
    // which is the same folder the item it becomes will use.
    return projectRich(root.queuedInputs, { pictures: this.pictures(sess) });
  }

  /** The root's queued human words and how long its transcript was, taken at one instant. */
  private unreadMark(s: Agent): { queued: ChatMessage[]; at: number } {
    const root = s.rollout.root;
    return { queued: root?.queuedInputs ?? [], at: root?.transcript.length ?? 0 };
  }

  /**
   * Move a finished session's human words that were queued at `mark` and never reached the transcript
   * after it to `sess.unsent`, appended to any not yet taken. Without a mark (the root ended on its own, and
   * nothing drains a terminal worker's queue) that is simply what is still queued.
   */
  private keepUnsent(sess: Session, s: Agent, mark = this.unreadMark(s)): void {
    const read = new Set(
      (s.rollout.root?.transcript ?? []).slice(mark.at)
        .filter((m) => m.role === "user").map((m) => JSON.stringify(m.content)),
    );
    const texts = mark.queued.filter((m) => !read.has(JSON.stringify(m.content)))
      .map(typedText).filter((t) => t.trim());
    if (!texts.length) return;
    sess.unsent = { seq: this.tick(), texts: [...(sess.unsent?.texts ?? []), ...texts] };
  }

  /** What `keepUnsent` is holding for this session's page, if anything. */
  unsent(id: string): { seq: number; texts: string[] } | undefined {
    return this.sessions.get(id)?.unsent;
  }

  /**
   * The page has put them in its draft. Cleared only if `seq` is the one it saw, so an acknowledgement
   * that crossed a NEWER handback in flight cannot throw the newer words away.
   */
  takeUnsent(id: string, seq: unknown): void {
    const sess = this.sessions.get(id);
    if (sess?.unsent && sess.unsent.seq === seq) sess.unsent = undefined;
  }

  /**
   * What a closed agent's conversation projects to, memoised on the file's own identity.
   *
   * **A memo, not state.** The key is the path plus mtime plus size, so the only thing it can hand back
   * is what the current bytes project to; it cannot drift from the file the way a kept copy could. It
   * earns its place because `serve.ts` asks for this projection on every 250ms tick in order to decide
   * whether anything changed, and re-parsing a megabyte of JSONL four times a second for a conversation
   * nobody is adding to is a cost that only appears once somebody has a long session.
   *
   * mtime granularity is filesystem-dependent, so a rewrite landing inside one tick AND leaving the byte
   * count identical would be missed until the next write. Nothing in THIS process writes a closed
   * agent's file — `close()` clears the session first — so the only writer is another loom, and its
   * next append fixes it.
   */
  /**
   * THE CHEAP KEY THAT SAYS "NOTHING CHANGED" — what `routes.ts` asks before it projects a frame at all
   * (2026-10-24, card `a1e2`).
   *
   * WHY THIS EXISTS. `pushFrame` projects the whole conversation, and the push loop ran that four times a
   * second for every open socket and then compared the result with the frame it had already sent. So a page with
   * 294 items paid for a full projection of all 294, four times a second, for as long as it was open, whether
   * anything had changed or not. This answers the same question for the price of a few field reads.
   *
   * WHAT MAKES IT RIGHT, and each part is a way a frame could otherwise go stale:
   *
   *  - THE TRANSCRIPT'S LENGTH is the append: every message reaches this array through one `push`, and no
   *    append is invisible to it. The projection is a pure function of the array, so a change to it is a change
   *    to the frame and nothing else can be.
   *  - THE TWO COUNTERS ARE THE CHANGES AN APPEND CANNOT EXPRESS: a compaction replaces the older part of the
   *    conversation with a summary and a quarantine replaces one block with a placeholder, so both edit messages
   *    that are already there — and a transcript can come out of a compaction LONGER than it went in (see
   *    `compactions` in `loom/worker/agent.ts`).
   *  - THE NOTICES' FILE IDENTITY, because a notice is drawn among these items and a refused turn writes one
   *    with the conversation untouched. It is the same `noticeKey` the projection memoises on.
   *  - THE MOUNTED SERVERS, because a conversation with nothing in it is drawn as the greeting, and the greeting
   *    names them (`welcomeItem`). A join of a handful of short names.
   *
   * "" MEANS NOTHING IS CACHED, and it is answered for the one case where caching would cost more than it saves:
   * a transcript holding no more than its system prompt projects to a single greeting item, so a session with no
   * previous frame is the CHEAP case rather than the expensive one. It is also what a session this registry does
   * not hold answers, and what a closed session whose file has gone answers.
   *
   * A CLOSED SESSION IS THE SAME QUESTION over the source `diskItems` already memoises — the file — so it
   * answers the same `diskKey` and the rule has one spelling.
   */
  frameKey(id: string): string {
    const sess = this.sessions.get(id);
    if (!sess) return "";
    const s = sess.agent;
    // NOTHING IS RUNNING, so the conversation IS the file and the file's identity is the whole key.
    if (!s) {
      const key = this.diskKey(sess);
      return key === "" ? "" : "closed|" + key;
    }
    const root = s.rollout.root;
    const transcript = root?.transcript ?? [];
    if (transcript.length <= 1) return "";
    return [
      transcript.length,
      root?.compactions ?? 0,
      root?.quarantines ?? 0,
      s.mountedServers.join(","),
      this.noticeKey(sess),
    ].join("|");
  }

  /**
   * A CONVERSATION FILE'S IDENTITY — path, mtime and size — plus the notices beside it.
   *
   * The key `diskItems` memoises on and the key a closed session's frame is held under, so a projection and a
   * frame cannot disagree about what "the same file" means. "" when the file is not there, which both callers
   * read as "nothing to project".
   */
  private diskKey(sess: Session): string {
    const file = this.conversationFile(sess);
    try {
      const st = Deno.statSync(file);
      // THE NOTICES FILE IS PART OF THE KEY: they are drawn among these items, so a new notice with the
      // conversation unchanged — which is exactly what a refused turn is — has to invalidate this.
      return `${file}:${st.mtime?.getTime() ?? 0}:${st.size}|${this.noticeKey(sess)}`;
    } catch {
      return "";
    }
  }

  private diskItems(id: string): WebItem[] {
    const sess = this.sessions.get(id);
    if (!sess) return [];
    const file = this.conversationFile(sess);
    // THE SAME KEY `frameKey` HOLDS A CLOSED SESSION'S FRAME UNDER, so the memo and the frame cannot disagree
    // about what "the same file" means. "" is a file that has gone, which is not an error here.
    const key = this.diskKey(sess);
    if (key === "") return [];
    const hit = this.diskProjection.get(id);
    if (hit && hit.file === file && hit.key === key) return hit.items;
    let items: WebItem[];
    try {
      items = projectRich(loadSession(file), {
        notices: this.notices(id),
        pictures: this.pictures(sess),
      });
    } catch (e) {
      // A file from before authorship was a field is REFUSED, and the page says so — naming the file and
      // what the file is — rather than drawing a blank history or guessing who wrote what.
      //
      // AND SO IS A FILE THAT DOES NOT PARSE — a torn last line from a writer killed mid-append, or a hand
      // edit. IT IS CAUGHT RATHER THAN RETHROWN because this runs on the push loop's timer: measured, a throw took
      // one tick, taking every session's agents with it, because one tab was watching one closed
      // session. Memoised like any projection, so the next write to the file is looked at afresh.
      const text = e instanceof UnconvertedConversationError
        ? e.message
        : `cannot read the conversation at ${file}: ${e instanceof Error ? e.message : String(e)}`;
      items = [{ kind: "notice", blocks: [{ kind: "text", text }] }];
    }
    this.diskProjection.set(id, { file, key, items });
    return items;
  }
}
