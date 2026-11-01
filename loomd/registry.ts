// `loomd` — many agents, many people, over HTTP.
//
// **The scope boundary is the point of a second binary** (Xiaohu, 2026-09-17): `loom` is one agent, one
// conversation, your terminal; `loomd` is many agents served over HTTP. Keeping them separate decides a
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
import { join, resolve } from "@std/path";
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
  writeName,
} from "../loom/sessions.ts";
import { pruneLine, pruneRuns } from "../loom/prune_runs.ts";
import { shownDir, writeSnapshot } from "../loom/shown.ts";
import type { ChatMessage } from "../loom/providers/types.ts";
import { lastRequest, requestCount, UnconvertedConversationError } from "../loom/provenance.ts";
import type { AppLayer, MessageArrival, WorkerStatus } from "../loom/worker/types.ts";
import type { Arrival } from "./notify.ts";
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

/**
 * THE NAME THE MIGRATION LOOKS FOR: the transcript folder a session had when one session per directory
 * was all a directory could hold (`<dir>/.loom/sessions/loomd/`).
 *
 * Read ONCE, by the migration in `Registry`'s constructor, and never written: a session's transcript
 * folder is named after the SESSION, so two sessions in one directory keep two conversations instead of
 * overwriting one.
 */
const LEGACY_SESSION = "loomd";

/**
 * What a row says when its session has no name at all: a conversation folder with a file in it and no
 * human request — a session the CLI created and nobody has typed into, or one whose messages were all
 * loom's own. NOT "(nothing said yet)": that string described a session that existed before anybody had
 * said anything, which lazy creation removed.
 */
const UNNAMED = "(unnamed)";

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
 * `resolve(dir)`, which reads `~/x` as a folder named `~` under loomd's cwd — inside the scope whenever loomd
 * was started in it, the default — while this registered `$HOME/x`: measured, `{path:"~"}` registered the
 * whole home directory from a loomd scoped to a folder under it.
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

/** One row of the index: a directory and the id it was given, once. */
interface IndexEntry {
  id: string;
  path: string;
}

/**
 * What the index holds: every SESSION loomd knows about, and the RETIRED ids — every id a delete let go of,
 * with the directory it worked in.
 *
 * **THE INDEX IS GLOBAL; THE TRANSCRIPTS ARE NOT** (2026-10-01). One loomd serves one machine and has to be
 * able to LIST a session it is not in, so this file lives under HOME (`~/.loom/loomd/sessions.json`) and
 * records each session's DIRECTORY — that is the whole reason the `path` field is here and not in a
 * transcript's location. What a session SAID stays beside the work, at
 * `<path>/.loom/sessions/<id>/conversation.jsonl`, so a project archive keeps its own history, a transcript
 * never travels into an unrelated session, and the `~/.loom/library` and `~/.loom/sessions` pair exists for
 * the cross-project session whose directory is `~`.
 *
 * **AN ID IS ASSIGNED ONCE AND NEVER REUSED** (loomd review, 2026-09-25). A browser tab holds an id — the
 * page is `/a/<id>`, its socket `/a/<id>/ws`, its drafts and paste chips sit in localStorage under it — so an
 * id that comes to name a different session sends that tab to a different agent. Measured
 * before this: the index held paths only and ids were DERIVED at every read, so register `/x/api` (api) and
 * `/y/api` (api-2), forget api, register `/z/api` — z got the freed `api`; and after a restart y became
 * `api` and z `api-2`, and the tab still open on api-2 reconnected to y. So the id is stored beside its
 * path, and a retired id is remembered so it is never handed to a second SESSION. An id is issued once and
 * never reissued, to that directory or any other: `create` in a directory whose session was deleted makes a
 * NEW session with a new id and its own transcript folder, and a tab still open on the old id finds nothing
 * (a 404) rather than somebody else's agent.
 *
 * `legacy` is an index written before ids were stored — a bare array of paths. The registry gives it ids
 * ONCE, by the derivation every such index was read with (so no open tab moves across the upgrade), and
 * writes them straight back.
 */
export interface Index {
  sessions: Array<{ id?: string; path: string }>;
  retired: IndexEntry[];
  legacy: boolean;
}

/**
 * The index, or an empty one for a file that is missing or unreadable.
 *
 * Tolerant on purpose: the index is a CONVENIENCE — the list of sessions you have started — and no
 * conversation lives in it. A corrupt one costs the panel, which "new session" refills, so failing to
 * start over it would be the worse behaviour. (It also costs the retired ids, so a corrupt index is the one
 * way an id can be issued twice; nothing loomd writes produces one.)
 */
export function readIndexFile(file: string): Index {
  const empty: Index = { sessions: [], retired: [], legacy: false };
  let raw: unknown;
  try {
    raw = JSON.parse(Deno.readTextFileSync(file));
  } catch {
    return empty;
  }
  if (Array.isArray(raw)) {
    return {
      sessions: raw.filter((p): p is string => typeof p === "string").map((path) => ({ path })),
      retired: [],
      legacy: true,
    };
  }
  if (!raw || typeof raw !== "object") return empty;
  const o = raw as { sessions?: unknown; workspaces?: unknown; retired?: unknown };
  const rows = (v: unknown) =>
    (Array.isArray(v) ? v : []).filter((e): e is { id?: unknown; path: string } =>
      Boolean(e) && typeof e === "object" && typeof (e as { path?: unknown }).path === "string"
    );
  // A FILE WRITTEN BEFORE SESSIONS EXISTED names its rows `workspaces`, and they ARE sessions: a session
  // carries the directory it works in, so the old row is the new row with one fewer word. Read as one, and
  // `legacy` sends the file back out in the new spelling at the next start rather than at the next create.
  const named = o.sessions !== undefined ? o.sessions : o.workspaces;
  return {
    sessions: rows(named).map((e) =>
      typeof e.id === "string" && e.id ? { id: e.id, path: e.path } : { path: e.path }
    ),
    retired: rows(o.retired).filter((e): e is IndexEntry =>
      typeof e.id === "string" && e.id !== ""
    ),
    legacy: o.sessions === undefined && named !== undefined,
  };
}

/** The registered paths — for readers that want the list and not the ids. */
export function readIndex(file: string): string[] {
  return readIndexFile(file).sessions.map((s) => s.path);
}

/** Written whole, after every create and delete, and once at startup for an index that had no ids. */
function writeIndexFile(
  file: string,
  index: { sessions: IndexEntry[]; retired: IndexEntry[] },
): void {
  try {
    Deno.mkdirSync(join(file, ".."), { recursive: true });
    Deno.writeTextFileSync(file, JSON.stringify(index, null, 2) + "\n");
  } catch {
    // An unwritable index means the panel forgets across restarts, which is visible and recoverable.
    // Refusing to create a session over it would not be.
  }
}

/**
 * THE ONE-TIME MOVE OF THE SESSION LIST, from wherever it used to be to `file`.
 *
 * The list was per SCOPE (`<scope>/.loom/loomd/workspaces.json`) and, before scopes existed, under HOME;
 * it is ONE global file now, because a loomd has to be able to list a session it is not in. Returns the
 * file the rows were taken from, or undefined when there was nothing to move — which is what a caller
 * prints a line about, because a panel that comes up empty after a change is the silent loss this project
 * keeps refusing.
 *
 * COPIED, not moved: a loomd already running from another scope is still reading its own file, and taking
 * it away would empty that panel. The candidates are tried in order and the FIRST one with rows wins, so a
 * scope's own list beats the pre-scope global one. One migration per machine, ever: the new file existing
 * is what says so.
 */
export function migrateIndexFile(file: string, legacy: string[]): string | undefined {
  const there = (p: string) => {
    try {
      return Deno.statSync(p).isFile;
    } catch {
      return false;
    }
  };
  if (there(file)) return undefined;
  for (const old of legacy) {
    if (old === file || !there(old)) continue;
    const index = readIndexFile(old);
    if (!index.sessions.length && !index.retired.length) continue;
    // The SPELLING is not carried over: a row written as `workspaces` comes back as `sessions`, which is the
    // whole of what this file's migration is.
    writeIndexFile(file, {
      sessions: index.sessions.filter((s): s is IndexEntry => typeof s.id === "string"),
      retired: index.retired,
    });
    return old;
  }
  return undefined;
}
/**
 * A SESSION: where it works, and the conversation loomd has been having there.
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
 * prompt tells the agent it has. loomd's own cwd (`~`) must never be handed to a session for that reason:
 * an agent opened for `~/work/api` may write there and not across the rest of home.
 *
 * **An agent is a REVIVED CONVERSATION, not a resident process.** `Agent.open` reads the session file if
 * it exists and starts fresh if it does not, so "create" and "resume" are one code path differing only by
 * whether the file is there. An idle session therefore costs a FILE, not a process: ten sessions is
 * ten files, and a restart of this server loses nothing.
 */
interface Session {
  /**
   * Stable, URL-safe, assigned once and stored in the index. Derived from the DIRECTORY's name, never typed.
   *
   * IT IS ALSO THE SESSION'S TRANSCRIPT FOLDER — `<path>/.loom/sessions/<id>/` — so one name answers what
   * the URL needs and where the disk puts it, and `conversationFile` is a function of the session. Chosen
   * globally unique because an id addresses one row of a machine-wide index.
   */
  id: string;
  /** Absolute directory. The agent's workdir, and what this session's transcript folder sits under. */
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
   * SEEDED at `adopt` from the last write to the conversation on disk, so after a loomd restart — when every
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
interface SessionSummary {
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
   * The tooltip held the session's directory, which with ONE loomd workdir is the same string on every row
   * and therefore worth nothing. The last request is worth something: what this session is doing NOW, next
   * to the name that says what it is about.
   */
  last: string;
  /**
   * The same directory, absolute: what a person would type to get there, and what the delete confirmation
   * names as the place the archive is written. Every row of one loomd carries the same value, which is why
   * it is NOT on screen any more.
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
   * The root worker's own status for a loaded session — `idle`, `parked`, `thinking`, `running`,
   * `waiting` — and `closed` for one that is on the panel but not loaded.
   *
   * The SAME `WorkerStatus` the terminal's status row reads, not a web vocabulary: two spellings of
   * "parked" is how a panel and a `/status` come to disagree about one agent.
   */
  status: WorkerStatus | "closed";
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
   * PARKED BECAUSE ITS LAST TURN FAILED — the row's dot and word say so instead of `idle`.
   *
   * Absent unless it is true, so a healthy row carries no extra field. `Registry.stalled` is the predicate
   * and carries the argument for why this is not a sixth `WorkerStatus`.
   */
  stalled?: true;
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
 * THE ID A NEW SESSION IS GIVEN: a COMPACT TIMESTAMP, to the second.
 *
 * It is never displayed, so its only jobs are to be unique, orderable, and a usable FOLDER NAME — and a
 * timestamp is all three by construction. It replaced the DIRECTORY's slug, and it had to: with one loomd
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
 * THE ONE-TIME TRANSCRIPT MIGRATION, on the way in: a session registered before sessions existed kept its
 * conversation at `<dir>/.loom/sessions/loomd/`, because that folder was named for the HARNESS and every
 * directory shared the one name. A session's folder is named after the SESSION now, so the old folder is
 * moved to the new name the first time this loomd adopts that row.
 *
 * A RENAME, not a copy: both names are inside one parent, so it is atomic and the bytes are the same bytes.
 * It is SKIPPED when the session's own folder already exists — a CLI conversation that happens to be named
 * after this session — because moving one conversation over another is the only way this could lose
 * anything. Nothing is reported: the conversation ends up at the name the session is already addressed by,
 * so both the panel and `loom --session <id>` go on reaching it.
 */
function migrateTranscript(dir: string, id: string): void {
  // The directory a session works in has no legacy case to handle when its own name IS the old one.
  if (id === LEGACY_SESSION) return;
  const from = join(dir, SESSIONS_DIR, LEGACY_SESSION);
  const to = join(dir, SESSIONS_DIR, id);
  const there = (p: string) => {
    try {
      Deno.statSync(p);
      return true;
    } catch {
      return false;
    }
  };
  if (there(to) || !there(join(from, CONVO_DIR_MARKER))) return;
  try {
    Deno.renameSync(from, to);
  } catch {
    /* read-only, or gone: the session reads whatever is at its own folder, and the old one stays */
  }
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
   * RETIRED IDS: id -> the directory it was issued to, for every session a delete took off the panel. Kept
   * (and written to the index) so no id is ever issued to a second session — see `Index`.
   */
  private readonly retired = new Map<string, string>();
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

  /**
   * THE ARRIVALS, per session: every message that has landed on the session's own queue, counted HERE at the
   * moment it landed (`arrived`, which `AppLayer.arrived` calls from `loom/session.ts`). See `arrival`, which is
   * the one reader.
   *
   * THE TALLY IS THIS PROCESS'S, taken at each arrival, which is what makes a notification decidable from an
   * EVENT rather than from a conversation somebody reads afterwards (card t20261101-022930-f840).
   */
  readonly #arrivals = new Map<string, Arrival>();

  /** `notices` memo, on the file's own identity exactly as `diskProjection` is. See `notices`. */
  private readonly noticeCache = new Map<
    string,
    { file: string; key: string; recs: NoticeRecord[] }
  >();

  /** The ONE reading of the `home` option (`null`: there is none). */
  readonly home: string | null;

  constructor(
    private opts: {
      /**
       * Where the INDEX lives — every session this machine knows about, and nothing else.
       *
       * `~/.loom/loomd/sessions.json` in production, and injected so a test can point it at a temp dir: a
       * suite that wrote the real one would put a machine's actual sessions into a person's panel.
       *
       * **THE INDEX IS GLOBAL; THE TRANSCRIPTS ARE NOT.** One loomd serves one machine and has to be able
       * to LIST a session it is not in, so this file sits under HOME and every row records the session's
       * DIRECTORY. The conversation itself stays at `<path>/.loom/sessions/<id>/conversation.jsonl` — beside
       * the work it is about, where the `loom` CLI in that directory can resume it — so losing THIS file
       * costs the LIST rather than any history.
       */
      indexFile: string;
      /**
       * THE ONE DIRECTORY EVERY SESSION WORKS IN: loomd's own, from where it was started.
       *
       * **THE BOUNDARY IS THE LOOMD WORKDIR** (Xiaohu, 2026-10-01). A session does not choose a directory:
       * there is nothing to choose, so nothing asks — no picker page, no `{path}` on POST /sessions, and no
       * per-session folder to make. Start loomd in `~` and every session in it may read and write the home
       * directory; start it in a repository and every session is confined to that. THIS IS THE SCOPE, and
       * since 2026-10-05 it is the only place it can come from -- there is no flag to disagree with it -- so
       * the confinement and the boundary are one resolution rather than two that can drift apart.
       *
       * It is what a session's agents get as their `workdir`, what its transcript folder sits under, and the
       * sentence the new-session page says out loud: "this session may read and write <here>".
       */
      workdir?: string;
      /**
       * Whose home this loomd is (`HomeArg` in ../loom/home.ts): what a typed `~` registers, what a label
       * is shortened against, and whose personal library every session it opens names. Omitted, this
       * process's HOME — read ONCE, here, since a loomd does not change home while it runs. A test passes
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
    const index = readIndexFile(opts.indexFile);
    // Retired FIRST, so an id derived below for a row that has none cannot land on one a delete let go of.
    for (const r of index.retired) this.retired.set(r.id, r.path);
    // Each row is ONE SESSION with the directory it works in, and adopting it migrates that directory's
    // transcript from the old spelling if it still has one (see `migrateTranscript`).
    for (const w of index.sessions) this.adopt(w.path, w.id);
    // ONCE: an index from before ids were stored, or written before sessions existed, is brought into the
    // current spelling here — not at the next create or delete, since until then every restart would derive
    // again, and a hand-edited row in between would move the ids under open tabs.
    if (index.legacy || index.sessions.some((w) => !w.id)) this.persist();
  }

  /** The index, written from the registry as it stands: every session with its id, and every retired id. */
  private persist(): void {
    writeIndexFile(this.opts.indexFile, {
      sessions: [...this.sessions.values()].map(({ id, path }) => ({ id, path })),
      retired: [...this.retired].map(([id, path]) => ({ id, path })),
    });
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
    // THE LOOMD WORKDIR, unless a caller named one — and the only caller that ever names one is a test.
    // loomd's routes pass NOTHING: there is no path on the wire any more, because a session does not choose
    // a directory. The argument survives for the lower layer's own sake (the index can hold rows from
    // elsewhere, and `registry_test.ts` exercises listing and delete across folders), which is why it is
    // OPTIONAL rather than deleted.
    const asked = dir ?? this.opts.workdir ?? "";
    // EMPTY IS NOT "HERE". `resolve("")` is loomd's own cwd, which is not a directory anybody chose — and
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
    const sess = this.adopt(path);
    // THE ROW YOU JUST MADE IS THE MOST RECENT ONE, so it takes a stamp: `adopt` seeds `stoppedAt` from the
    // disk, and a session with nothing written in it yet would otherwise sort at the bottom of the closed
    // group until its own page opened it.
    sess.stoppedAt = this.tick();
    this.persist();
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
   * `""` when nothing survives normalizing: an empty name is a FAILURE, not a name (`sessions.ts`), and
   * the row says `(unnamed)` rather than pretending. Nothing throws — this runs on the way to the first
   * turn of a brand-new session.
   */
  nameFrom(id: string, request: string): string {
    const sess = this.sessions.get(id);
    const name = deriveName(request);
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
    // `closeAll` iterates `sessions`, so its processes outlived loomd. Out of the map, nothing can start it
    // again, and `closeSess` waits out a start that was already in flight (`starting`).
    this.sessions.delete(id);
    // RETIRED, not freed: the id stays this session's, so a tab still open on it finds nothing (a 404)
    // rather than somebody else's agent, and the next session in that directory is issued a fresh one.
    this.retired.set(id, sess.path);
    this.persist();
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
      // AND THE ARRIVALS: the id is retired and never reused, so its tally can never be asked about again.
      this.#arrivals.delete(id);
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
   * In the map, with its id: the one the index STORED for it, else the one this directory had before a
   * delete let it go, else a new one — `api`, then `api-2` — that no row and no retired id holds. A stored
   * id that another row already holds (a hand-edited index) is not honoured: two rows under one id is the
   * thing this exists to prevent.
   *
   * **IT NO LONGER LOOKS FOR A ROW THAT HAS THE DIRECTORY**, and that is what lets two sessions work in one
   * directory. What it still refuses is an id in use or retired, because an id IS a transcript folder's name
   * (`conversationFile`): a session handed a neighbour's id would read a neighbour's conversation.
   */
  private adopt(path: string, stored?: string): Session {
    let id = stored && !this.sessions.has(stored) ? stored : undefined;
    // NO LOOKUP IN `retired` FOR THIS DIRECTORY, deliberately (2026-10-01): an id RETIRED by a delete must
    // never come back, because a tab left open on it would reconnect to a session somebody else just made.
    // A second session in a directory is a second session, with an id of its own.
    if (!id) {
      // THE STAMP, the same shape a run folder carries. The check-and-bump loop is UNCHANGED and is the whole
      // reason a collision is harmless: it looks at the live set AND the retired one, so an id a delete let
      // go of is never handed to a second session and two sessions made in one second are two ids.
      const base = stamp();
      id = base;
      for (let n = 2; this.sessions.has(id) || this.retired.has(id); n++) id = base + "-" + n;
    }
    this.retired.delete(id);
    // THE ONE-TIME TRANSCRIPT MIGRATION, before anything reads or writes this session's conversation.
    migrateTranscript(path, id);
    // SEEDED FROM DISK, ONCE. A session adopted here is CLOSED — nothing is running in a process that has
    // just started — so its place is in the closed group, and without a seed every row would come back at
    // zero and the group would be in index order, which is nobody's idea of recent. The last write to its
    // OWN conversation is when its agent last worked, which is as close to "when it stopped" as the disk
    // knows. Read HERE, at adopt, and never again: `list()` used to fold the disk time in on every call,
    // which put a running agent's own saves in charge of the order.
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
   * is not loomd (the CLI resuming the same file) can read it too.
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
    // `ctx <used>/<Session.contextLimit>` (loomd/routes.ts), which is the window the session was
    // OPENED with; the workers above were just told the new one. Without this line the header and the
    // compaction side disagree for the rest of the session (Xiaohu, 2026-10-15).
    sess.agent?.adoptContextLimit(given.maxContext);
    // THE RECORD (Xiaohu, 2026-10-11): one line in the conversation, and ONLY a record - a notice lives in
    // `notices.jsonl` beside the transcript and never in it, so the model never reads it (`loomd/notices.ts`).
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
   * The root's harness notices, written from its handoff — the whole write side of `loomd/notices.ts`.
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
   * question (`worker/types.ts` records what two of them cost). So the status stays what it is and loomd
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

  /**
   * THE NEWEST ARRIVAL THIS SESSION HAS HAD, AS THE ARRIVAL IT WAS: how many messages have landed on its own
   * queue, what the last one was, and whether anything was running when it landed.
   *
   * **WHAT "ASKED" MEANS NOW, IN ONE SENTENCE: a message arrived for this session while nothing was running,
   * so a person may be needed** - decided from the EVENT (`loomd/notify.ts` `#arrived`, which owns the two
   * gates: the person's own message is not news, and a busy session is left alone).
   *
   * **THE DEAD END THIS REPLACES, MEASURED TWICE ON THE OWNER'S MACHINE (card t20261101-022930-f840).**
   * `askWaiting` asked whether `transcript.at(-1)` was an app report. A report ARRIVES AS A MESSAGE THAT
   * STARTS A TURN, so the agent's own entry is appended after it and the newest entry is never the report: the
   * predicate was false ALWAYS, two viewer Saves produced no notification, and nothing further down the chain
   * was ever reached. Widening the prefix to `notifications/app/` (so a `saved` counted, not only an `event`)
   * was correct and could not help - a predicate that is false by ORDER is not made true by matching more
   * methods. Both facts are kept here because either one alone still looks like the bug.
   */
  arrival(id: string): Arrival | undefined {
    return this.#arrivals.get(id);
  }

  /**
   * ONE MESSAGE, THE MOMENT IT LANDED - the callee of `AppLayer.arrived`, installed on the session's own queue
   * when it starts.
   *
   * NOTHING IS FILTERED HERE. This file records what happened; whether anybody is woken for it is
   * `loomd/notify.ts`'s question, and it is asked there because that is the file a test can drive without a
   * machine (two gates: the person's own message, and a turn already in flight). Counting every arrival is also
   * what makes the COUNT the dedupe: one arrival is one delivery, and no later reply, compaction or transcript
   * can make it arrive twice.
   */
  arrived(sessionId: string, m: MessageArrival): void {
    const had = this.#arrivals.get(sessionId);
    this.#arrivals.set(sessionId, { count: (had?.count ?? 0) + 1, ...m });
  }

  /**
   * THE APP LAYER ONE SESSION IS OPENED WITH: `registered.layerFor` (register, unregister, a server that
   * died) plus the ONE hook this feature needs - an arrival, which the session reports the moment a message
   * lands on its own queue (`loom/session.ts`, through `AppLayer.arrived`).
   *
   * A WRAPPER RATHER THAN A FIELD ON `RegisteredApps`, because an arrival is not a registration: it is a fact
   * about the SESSION, and it belongs beside `stalled` and `notices`, which are this file's. The three
   * registration methods are passed straight through, so each has one implementation still.
   */
  #appsFor(id: string): AppLayer {
    return { ...this.registered.layerFor(id), arrived: (m) => this.arrived(id, m) };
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
   * Every SESSION loomd knows about, loaded or not — the side panel.
   *
   * Rows come from the INDEX, not from a scan: a session is something you started deliberately, so loomd
   * never goes looking for conversations to show you. What it reads per row is that session's OWN
   * conversation — `title`, `turns` and `at` all come from it — so a row says what the session is about and
   * when it last did anything, not only where it works.
   *
   * A session whose directory has GONE is still listed, with `turns: 0` — the row is how a person discovers
   * it moved and deletes it. Silently dropping rows for missing paths would make the list edit itself,
   * which is the one thing a list must not do.
   */
  list(): SessionSummary[] {
    // TWO GROUPS, and only a TRANSITION moves a row within one (Xiaohu, 2026-09-25): running first, the
    // most recently STARTED at the top; then — below the panel's divider — closed, the most recently
    // STOPPED at the top. Sorted on the sessions rather than on the summaries, because the summary a
    // browser is sent carries no timestamp of its own: the order IS the information, and the group is
    // `running`.
    const key = (sess: Session) => this.isRunning(sess) ? [1, sess.startedAt] : [0, sess.stoppedAt];
    const rows = [...this.sessions.values()]
      .map((sess) => ({ sess, k: key(sess) }))
      .sort((x, y) => (y.k[0] - x.k[0]) || (y.k[1] - x.k[1]))
      .map(({ sess }) => this.stamp(this.summary(sess)));
    // ONCE PER ROW IT JUST RETURNED: an id the index no longer holds keeps no form, so a machine that has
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
  private summary(sess: Session): Omit<SessionSummary, "rev"> {
    // ONE UNREADABLE FILE COSTS ONE ROW. `listSessions` throws on a session file that does not parse
    // (a torn last line from a killed writer) — ANY session in the folder, not only this one — and this
    // list is the first paint of `/` and of every `/a/<id>`, and the panel's read. Measured before the
    // catch: one broken CLI session in one directory made all three a 500 for EVERY session, and the
    // panel's read swallowed the 500 and froze. The row says what is wrong instead of a title.
    let info: ReturnType<typeof listSessions>[number] | undefined;
    let unreadable = "";
    try {
      // THIS SESSION'S OWN conversation, found by its id — which is its folder's name. It used to look
      // for the one fixed name every directory shared; two sessions in one directory is why it cannot.
      info = listSessions(sess.path).find((i) => i.id === sess.id);
    } catch (e) {
      unreadable = "(cannot read the sessions in " + join(sess.path, SESSIONS_DIR) + ": " +
        (e instanceof Error ? e.message : String(e)) + ")";
    }
    const root = sess.agent?.rollout.root;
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
    // t20261022-043219-09eb). Creation and the first message are two events now (see
    // `routes.ts` POST /apis/sessions), so for as long as a picture takes to upload the row has a name
    // file and no conversation — and `listSessions` skips a folder with no conversation, so `info` is
    // undefined and the title would read "(unnamed)" until the message landed. The name file is one small
    // read, taken ONLY for a row that has no conversation (the branch above uses `info.name` otherwise).
    const stored = info === undefined ? readName(this.conversationFile(sess)) : undefined;
    const name =
      (live
        ? sessionName(this.conversationFile(sess), live)?.name
        : (info?.name ?? stored?.name)) ??
        "";
    return {
      id: sess.id,
      // NO "(nothing said yet)" ANY MORE, and its absence is part of the change rather than tidying:
      // what is left is the two real failures: a transcript that cannot be read (a torn line, an
      // old-format file), which says so, and a folder with a conversation in it and no human message
      // yet. (A row with NO conversation is not a failure — it is the space between creating a session
      // and sending its first message — and it answers with the name its request gave it.)
      title: name || unreadable || UNNAMED,
      last: (live ? lastRequest(live) : info?.last) ?? "",
      path: sess.path,
      // FROM THE DISK, always: last activity is when the conversation was last WRITTEN, which is the
      // same number `listSessions` orders a `/resume` list by — so the panel and the CLI cannot
      // disagree about which of two sessions was used last.
      at: info?.at ?? 0,
      // CREATED, not last active: with one loomd workdir and a name two rows may share, the time a row
      // began is the only thing left that tells two similar rows apart. From the ID (a stamp), which
      // survives a copy and a filesystem without birthtimes; the listing's fallback covers a session
      // somebody named by hand.
      created: idTime(sess.id) ?? info?.created ?? 0,
      turns: live ? requestCount(live) : info?.turns ?? 0,
      open: Boolean(sess.agent),
      // The root's OWN status, the same enum the terminal's status row reads. `closed` means there is
      // no worker to have a status — so a LOADED session whose root has not appeared yet is `idle`,
      // not `closed`: the browser caught that, a freshly opened conversation showing `closed` in the
      // panel of the page you were talking to it through.
      status: (sess.agent ? root?.status ?? "idle" : "closed") as WorkerStatus | "closed",
      // PARKED BECAUSE THE LAST TURN FAILED (`stalled`). Beside the status word rather than replacing
      // it, for the reason `stalled` gives — one status vocabulary — but the panel is the first place a
      // person looks to see which of their agents is working, and a green `idle` dot on a conversation
      // that has been refused six times is the lie this whole change is about.
      ...(this.stalled(sess.id) ? { stalled: true as const } : {}),
      running: this.isRunning(sess),
      // THE SESSION'S OWN MODEL, when it has one, for the row's picker (`chosenModel` above says why
      // this is the stored choice and not a resolution).
      ...(sess.model ? { chosenModel: sess.model } : {}),
    };
  }

  /**
   * ONE ROW, STAMPED — exactly what `GET /apis/sessions` would say about this session at this moment,
   * with the same `rev` it would get in the list.
   *
   * FOR A ROUTE THAT ANSWERS ABOUT ONE SESSION (POST /a/<id>/open, `routes.ts`), which used to be a read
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
    const form = JSON.stringify({ ...row, rev: 0 });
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
      // This loomd's home unless the caller named one: the personal library the session's prompt names and
      // grants is the one under the home this registry was built with, not whatever HOME reads at open.
      home: given.home === undefined ? this.home : given.home,
      // WHAT LETS THIS SESSION PUBLISH A UI. The session id is bound in HERE, not carried in a
      // registration request: an app never names the session it appears in, because the answer is a
      // fact loomd holds about the session its caller belongs to (ruling 3). A `loom` run in a terminal
      // gets no layer at all and `/app/register` refuses, which is the answer to how a terminal session
      // publishes a UI: it does not.
      apps: this.#appsFor(sess.id),
      frontEnd: "web",
      // THE ROOT'S HARNESS NOTICES, to the file beside its conversation (`loomd/notices.ts`). This hook is
      // the whole mechanism: `Handoff.notices` is a FIELD the harness already fills for every notice the
      // root emits — a provider error, an interrupt, a quarantine, a compaction failure — and loomd was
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
    // loomd orders the closed group from the disk seed instead (`adopt`).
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
      // wrote only when given one, so no loomd close wrote them (tracking:session-review-2026-09).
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
    // shutdown that returned before it would leave that start's processes behind loomd.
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
