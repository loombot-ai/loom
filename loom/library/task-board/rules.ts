/**
 * The task board PAGE's RULES — the mechanical half of the app `board_mcp.ts` serves, and the reason a
 * page turn is never a turn of the agent's.
 *
 * ## The one rule this file exists for: a page READS through here
 *
 * `app_mcp.ts` hands every browser event to `event()` below, and NOTHING reaches the agent unless a rule
 * returns `null`; with no rules module at all every event is REFUSED. So a read that happened in the
 * page's own JavaScript — a second parser, a fetch of the board's files, an index built once and trusted
 * afterwards — would either leave the page dead or become a second implementation of the record format,
 * drifting from `tasks.ts` the first time the format moves. This file reads the board WITH `tasks.ts`:
 * one parser, one set of state folders, one `<id>-<slug>.md` suffix rule.
 *
 * `event()` IS SYNCHRONOUS, and that is not a style choice: `app_mcp.ts` calls it as
 * `rules.event(name, data, state)` with NO await, so a promise returned here would be neither a decision
 * nor an answer — the page would silently get nothing. That is why the reader is `readBoard` (sync) and
 * not `list`/`show` (async), and why `tasks.ts` exports one at all.
 *
 * ## Two directions, ONE fact: which task the page is showing
 *
 * The records themselves are read-only here: no event changes one, and `board/` is still their only
 * store. What travels as well is a SELECTION, because it is the one fact only the two ends have:
 *
 *     the agent   `send({action: \"select\", data: {id}})`  → opens the task in every page, AND is
 *                                                          folded here by `action()`
 *     the human   a click on a row                        → the page sends `showing`, folded here
 *     a page that connects, reloads or refreshes          → `board` carries `showing` back to it
 *
 * THAT LAST LINE IS THE WHOLE POINT, and it was a bug before it was a design: an action reaches whoever
 * is connected at that instant and is NEVER REPLAYED. Four `select`s in one afternoon opened a task on
 * nobody's screen, because the panel happened to be showing another app at the time. STATE is what a late
 * page can be given; an action is not.
 *
 * ## A second page is a second READER, not a stale copy of the first
 *
 * loomd delivers every action of a rule to EVERY browser on the app, so "broadcast this click" means
 * moving every page — and the human's own click is the one thing that must not (t20261009-193432-d5f1;
 * the argument in full is in SKILL.md). The panel shows one app at a time, so a second page is a page
 * somebody opened ON PURPOSE elsewhere (another device); moving one of them
 * mid-read is an interruption with no way back, while NOT moving it costs a disagreement that heals —
 * `showing` is what the app REMEMBERS, not a census of what each page draws. So `event("showing")` folds
 * the state and sends nothing, and the agent's `select`/`refresh` (the other direction) still reach every
 * page, because that is what `send` means.
 *
 * ## Where the board is
 *
 * `--board <path>`, default `board/` under the CWD. It is the SERVER's argv: the rules run inside that
 * process, and app_mcp has no channel to hand a rule a flag. The CWD is the agent's workdir under
 * `startWorker.mcp`, which is where a repo's own board/ lives.
 */
import { readBoard } from "./tasks.ts";
import { markdownHtml } from "../file-viewer/render.ts";

type Rec = Record<string, unknown>;

/** `--flag value` off this process's argv: the same private convention `app_mcp.ts` uses. */
function flag(name: string): string | undefined {
  const i = Deno.args.indexOf("--" + name);
  return i >= 0 && i + 1 < Deno.args.length ? Deno.args[i + 1] : undefined;
}

const BOARD = flag("board") ?? "board";

/** One read of the board, as the page gets it: every record, full, plus where and when it was read. */
export interface Frame {
  board: string;
  at: string;
  records: unknown[];
  /**
   * WHICH TASK THE PAGE IS SHOWING, as this app remembers it — null for the list. It travels in the
   * SAME message as the records on purpose: a page that connects late has to find out what is showing,
   * and a second message for it would be a second thing to lose.
   */
  showing: string | null;
  /** Set when the board could not be read at all — a corrupt record, a directory that is not one. */
  error?: string;
}

/**
 * READ THE BOARD, and the whole of what this app does with it: every record, full, with where it came
 * from, when, and which task the page is showing. It is exported so a test can drive it against a
 * temporary board — the path otherwise arrives on argv, which a test process does not own.
 *
 * A board that could not be read comes back as an ERROR IN A FRAME, not as a throw: a throw in a rule is
 * answered by the server with a sentence about app code being broken, which tells the reader nothing
 * about which record is wrong. And it is not a decision either — there is nobody to ask.
 */
export function boardFrame(dir: string, showing: string | null = null): Frame {
  const at = new Date().toISOString();
  try {
    // FULL records, not summaries: the page searches the BODY and draws the detail from this one read,
    // so a click is arithmetic in the page and never a second round trip.
    return { board: dir, at, records: readBoard(dir).map(rendered), showing };
  } catch (e) {
    // A BOARD THAT CANNOT BE READ STILL SAYS WHAT IS SHOWING: the records are what failed, not the
    // selection, and a page handed no `showing` would go back to the list the human was just pointed
    // away from.
    return {
      board: dir,
      at,
      records: [],
      showing,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

/**
 * ONE RECORD WITH ITS MARKDOWN RENDERED, BESIDE ITS OWN TEXT — a frame carries BOTH, never one instead
 * of the other.
 *
 * The card's detail page draws two markdown strings: `why` (the body under `## Why`) and one item per
 * top-level bullet under `## Acceptance criteria`. The record's own words go on the wire unchanged, and
 * these two fields are ADDED beside them:
 *
 *     why, acceptance            the record's own words, character for character. The page SEARCHES these
 *                                (app.js matches on id, title and body), and an agent reading a frame
 *                                wants what the file has.
 *     whyHtml, acceptanceHtml    the SAME strings, run through the shared renderer.
 *
 * WHY THE RENDERER IS NOT WRITTEN HERE, and not copied either: `../file-viewer/render.ts` is the file
 * viewer's rendering of a `.md` file, and it is ALREADY shared — its one dependency is the shared parser
 * (`../../markdown/parse.js`) — so an edit reaches the viewer's view mode and this page alike. A renderer
 * written here would be the second implementation of a format this board avoids everywhere else (see the
 * header above, and `tasks.ts`, on one parser and one record format).
 *
 * AND THE HTML IS SAFE TO PUT IN A PAGE, by construction rather than by trusting a record: the renderer
 * escapes every text node it emits and draws a link as an anchor carrying a `data-href` and NO href, so
 * nothing a record can contain arrives as markup and nothing it wrote is something to press. That is the
 * same argument the viewer's own page rests on.
 *
 * IT RUNS IN THE SERVER, for the reason the renderer's header gives: it runs in the server, and the page
 * is handed finished, escaped HTML to put in one `innerHTML`. The page reads no file and parses no
 * markdown.
 */
function rendered(record: unknown): unknown {
  const rec = record as Record<string, unknown>;
  const why = typeof rec.why === "string" ? rec.why : "";
  const acceptance = Array.isArray(rec.acceptance)
    ? rec.acceptance.map((item) => String(item))
    : [];
  return {
    ...rec,
    whyHtml: why === "" ? "" : markdownHtml(why),
    acceptanceHtml: acceptance.map((item) => markdownHtml(item)),
  };
}

/**
 * WHAT THIS APP REMEMBERS, and it is ONE FACT: which task the page is showing.
 *
 * It is not a second copy of the board — that is the two-writers trap this app was written to avoid, and
 * it is why nothing here holds a record. A SELECTION is not a record: it is a fact only this app can
 * hold, because an action is never replayed to a page that was not connected when it was sent, and a page
 * that connects late, reloads, or is swapped back into the panel has no way to learn what the last one
 * was showing.
 *
 * `app_mcp.ts` persists whatever a rule returns as `state` into `$TMPDIR/<app>/channel-state.json`, so
 * this survives the app being restarted. The records never leave `board/`.
 */
export interface BoardState {
  /** The task id the page is showing, or null for the list. */
  showing: string | null;
}

export const initial: BoardState = { showing: null };

/**
 * **THIS APP'S PARTS, AND THE WHOLE OF THE ANSWER TO "DOES A STATUS CHANGE MOVE THE CARD?"**
 * (card t20261024-061052-2740).
 *
 *     list    the records — every task and its state. Written by the AGENT (`tasks.ts`), so the app
 *             learns of a write only when it is told: `send({action:"refresh"})`, which moves this and
 *             nothing else.
 *     card    the brief of the task on screen.
 *     shown   WHICH task is on screen — the pointer, and it is ITS OWN PART. That is not a convention to
 *             remember: a status change moves `list`, `shown` is not in that number, so nothing about a
 *             status change can move a page off the card its reader is reading.
 *
 * A page keeps the map it drew and re-reads only for a part it is DRAWING whose number moved. So the
 * board page with a card open draws `card` and `shown` and not `list`: the agent moving a task from open
 * to done costs that reader nothing at all, and the card stays where it is.
 */
const LIST = "list";
const CARD = "card";
const SHOWN = "shown";

/** What a rule returns. Never `null` here: a DECISION would wake the agent, and nothing in this app is. */
interface Handled {
  state?: BoardState;
  /** Which parts of this app's state this result moved — see `LIST`/`CARD`/`SHOWN` above. */
  parts?: string[];
  /**
   * What the page is handed: an action name and its payload, which `app_mcp` passes on verbatim. The
   * payload is `unknown` rather than `Rec` because the board frame is a NAMED shape (`Frame`) and an
   * interface does not satisfy an index signature — the one place the two meet is here.
   */
  actions?: { action: string; data?: unknown }[];
  close?: string;
}

/**
 * IS THAT ID A TASK ON THE BOARD? The app remembers what it can point at, and an id that names nothing
 * would be remembered as a task nobody can see — the page would say "no task", and the next page to
 * connect would be pointed at it all over again.
 *
 * A board that cannot be READ is not a reason to forget a selection: the id is taken at its word, and the
 * next read is what says whether it is still there. (`readBoard` is a folder read — 6ms for this repo's
 * 108 records — once per click or select, beside a render that repaints the whole list.)
 */
function onTheBoard(id: unknown, dir: string): string | null {
  if (typeof id !== "string" || !id) return null;
  try {
    return readBoard(dir).some((r) => (r as { id?: unknown }).id === id) ? id : null;
  } catch {
    return id;
  }
}

/**
 * THE FOLD ITSELF: the state this app should hold now that it has been told about `id` — which is the ONE
 * place the two directions below meet (the agent's `select` and the page's `showing`).
 *
 * The board's path is a parameter so a test can drive it against a board of its own: `event()` and
 * `action()` pass the process's `--board`, which a test process does not own. A selection that has not
 * changed comes back as the SAME object, so a click on the task already open leaves the state it had.
 */
export function remember(id: unknown, state: BoardState, dir: string = BOARD): BoardState {
  const showing = onTheBoard(id, dir);
  return showing === state.showing ? state : { ...state, showing };
}

/**
 * The events this page sends, all of them MECHANICAL — and the one thing it does not send, which is a
 * decision. `ready` (a page has just connected), `reload` and `refresh` (the human asked) are ONE answer:
 * read the board again and put it in front of the page, with what is showing beside it.
 *
 * `showing` is the human's own choice coming back — they opened a task, or went back to the list — and it
 * is why `state()` can be asked "which task is open in the page?" at any moment. It answers with NO
 * action, and THAT IS THE DECISION (t20261009-193432-d5f1, argued in SKILL.md): the page that reported
 * it is already showing it, and an action here would move every OTHER page — a second tab, another
 * device — to a task a reader in this one clicked. A click is that reader's; the state is what every
 * page syncs to. (The agent's `select` is the other direction and IS for all of them: `send` means "put
 * this in front of whoever is there".) To flip it, return the action as well:
 * `{state: remember(data.id, state), actions: [{action: "select", data: {id}}]}`.
 */
export function event(name: string, data: Rec = {}, state: BoardState = initial): Handled {
  // **A READ, AND IT MOVES NOTHING.** `ready`, `reload` and `refresh` answer with the board a page draws
  // and state nothing, so ten of them leave every number where it was — the property the whole map rests
  // on (`building-a-loom-app/SKILL.md`, rule 7). A version that grew here would make every page's own
  // read look out of date and the mechanism would cost a read per read.
  if (name === "ready" || name === "reload" || name === "refresh") {
    return { actions: [{ action: "board", data: boardFrame(BOARD, state.showing) }] };
  }
  if (name === "showing") {
    // A SELECTION: `shown` moved if the id is a different one, and `card` moved with it, because the
    // brief on screen is the brief of that id. Answered with NO action — the page that reported it is
    // already showing it, and an action here would move every OTHER page. A click on the task already
    // open is the same object back (`remember`) and moves nothing, which is why the empty list is an
    // answer rather than an omission.
    const next = remember(data.id, state);
    return { state: next, parts: next === state ? [] : [SHOWN, CARD] };
  }
  if (name === "close") {
    // THE HUMAN'S Close, drawn by the page: the agent is told (`notifications/app/closed`, `by: "user"`),
    // the tab leaves the strip and this process exits. The board is on disk, so nothing is lost.
    return { close: "the Close button" };
  }
  // AN UNKNOWN EVENT IS NOT A DECISION: waking a model for a typo in our own page teaches it to debug
  // our JavaScript one turn boundary at a time.
  return {
    actions: [{
      action: "error",
      data: {
        event: name,
        reason: 'unknown event "' + name +
          '"; this board answers ready, reload, refresh, showing and close, and it writes no record',
      },
    }],
  };
}

/**
 * THE AGENT POINTING THE PAGE AT ONE TASK — `send({action: "select", data: {id}})`, folded into state.
 *
 * The action itself has already gone to every connected page; that is what `send` means. This is the half
 * that makes it STICK: the app remembers the selection, so the page that connects five minutes later opens
 * the same task instead of the list. Claiming a task and moving it between states stay with the agent
 * (`tasks.ts`), and no record is written here.
 */
export function action(name: string, data: Rec = {}, state: BoardState = initial): Handled | void {
  // *** A DATA CHANGE IS NOT A CODE CHANGE, AND THIS IS WHERE THAT DISTINCTION IS PAID. ***
  // `workers.board.send({action: "refresh"})` is what an agent calls after it moves a record: the board's
  // BYTES did not change, only the records did, so the pages are handed the new read AS AN ACTION. The
  // version never moves, so no page reloads and no player credential is re-minted.
  //
  // WHY THIS EXISTS AT ALL (Xiaohu, 2026-10-20, with a screenshot): the documented call was
  // `workers.board.publish({})`, and `publish` RE-REGISTERS THE APP (`app_mcp.ts` `publishNow` -> `register`),
  // which bumps the version and makes every open panel reload its page. A reload mints a FRESH PLAYER
  // CREDENTIAL, so there is a window where the page is up and this app's socket is not connected yet - the
  // page asks for the board the moment it connects, nobody can answer, and THE BOARD IS EMPTY UNTIL THE HUMAN
  // PRESSES REFRESH. `publish` is still right when the app's BYTES change; it was never right for a record.
  if (name === "refresh") {
    // **THE AGENT SAYS THE RECORDS CHANGED, AND THAT MOVES `list` AND NOTHING ELSE.** This is the one
    // place the board learns of a write at all: the records live on disk and the AGENT writes them
    // (`tasks.ts`), so the app cannot see a status change — it is told one happened. `shown` is
    // deliberately NOT in this list, and that is the whole answer to "does a status change force a page
    // to switch what it shows": the pointer is its own part, so a page with a card open is not even sent
    // looking, and the card its reader is reading stays where it is (card t20261024-061052-2740).
    return {
      actions: [{ action: "board", data: boardFrame(BOARD, state.showing) }],
      parts: [LIST],
    };
  }
  if (name !== "select") return;
  const next = remember(data.id, state);
  // THE AGENT POINTING EVERY PAGE AT ONE TASK: the pointer moved, and the card with it. A `select` for
  // the task already open moves nothing (`remember` gives the same object back).
  return { state: next, parts: next === state ? [] : [SHOWN, CARD] };
}
