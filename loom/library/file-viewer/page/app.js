// The viewer page: VIEW a file, EDIT it in place, SAVE it back — and one `fetch` to the MCP server that owns
// the file. THE PAGE HAS NO SOCKET (card t20261024-022904-fb60): its data comes over the same carriage as its
// own bytes, `POST __event` under its own address, and the answer is the frame a socket used to carry.
//
// The page never touches the disk and never picks a path. It is handed a file (`show`: the kind, and for a
// text file its text, the HASH it was served at, whether it is editable, and for markdown its rendering)
// and it hands back a save (`save`: that path, the text, that base hash). Every rule — which path may be
// saved, the conflict check, binary and size, the atomic write — is the SERVER'S (`viewer_mcp.ts`,
// `files.ts`); this page only says what the server said. One owner per rule.
//
// THE MODES, in Xiaohu's words: "user clicks Edit to go to edit mode, clicks Save to go back to viewer
// mode, and the agent is notified automatically."
//
//   view    the default. Markdown rendered (#view); source in CodeMirror READ-ONLY (#editor); a PDF in an
//           <iframe>; an image in an <img>. Edit is offered only for an editable text file.
//   edit    the SAME CodeMirror, editable — for markdown it replaces the rendering with the source.
//           Save writes and returns to view; Cmd/Ctrl-S writes and STAYS (the mid-edit habit); Cancel
//           leaves without saving, and with unsaved changes it ASKS, inline (the panel frame cannot show
//           a dialog: its sandbox has no allow-modals). The header then shows ONLY Save and Cancel: no
//           hint line (Cmd/Ctrl-S is in Save's title) and no Close, which is a view-mode button.
//
// What the page does own is what only a page can know: whether its buffer is DIRTY. It reports each change
// of that (`dirty`) so the server can put a `*` in the tab title and say who is holding something; it
// keeps a DRAFT in localStorage, because inside the panel frame a beforeunload prompt is not allowed to
// appear either; and IT IS WHERE A CHANGE THAT CANNOT BE DRAWN YET WAITS — a page's unsaved work never
// gates the agent's `show` or another page, so a change that arrives while the human is typing here is
// ANNOUNCED, the read that would apply it is NOT made, and the page reads and draws it when the buffer is
// resolved (SKILL.md, the page contract, rule 6).
//
// CodeMirror is loaded by `loadCode()` — a dynamic import of this app's own `code.js` — the first time a
// text file is shown, and never for a PDF or an image.
const here = location.pathname.replace(/\/+$/, "");
// The page's URL is /a/<workspace>/app/<name>/: both halves of the per-app storage prefix come from it.
const where = /\/a\/([^/]+)\/app\/([^/]+)/.exec(here);
const WS = where ? decodeURIComponent(where[1]) : "";
const APP = where ? decodeURIComponent(where[2]).replace(/@.*$/, "") : "viewer";
const el = (id) => document.getElementById(id);
const view = el("view"), pdf = el("pdf"), img = el("img"), notice = el("notice"), hint = el("hint");
const body = document.body;

// IS THIS THE PANEL'S FRAME, or this page's own tab? A sandboxed frame is where a PDF may not render at
// all (see the pdf branch of draw, and the comment on #hint in index.html).
const framed = globalThis.self !== globalThis.top;

const kib = (n) => n < 1024 ? n + " B" : (n / 1024).toFixed(n < 10240 ? 1 : 0) + " KiB";
/**
 * TYPE · SIZE · LINES, one unit on a wide header (index.html #facts). A narrow one may break it, only AFTER
 * a "·": every other space is non-breaking (it broke before the dot, 2026-10-01).
 */
const factsOf = (...parts) => parts.map((p) => String(p).replace(/ /g, "\u00a0")).join("\u00a0· ");

// ── state ───────────────────────────────────────────────────────────────────────────────────────────

/** The last `show` frame: what is on the page. */
let cur = null;
/** "view" or "edit". Edit exists only for an editable text file. */
let mode = "view";
/** The text as last saved or served — dirty is "the buffer is not this". */
let savedText = null;
let dirty = false;
/**
 * A CHANGE THAT COULD NOT BE DRAWN YET, because the human was editing here.
 *
 * A `show` used to be PUSHED to every page, so one that landed while this buffer was not empty was HELD
 * (`pending`), announced and drawn when the buffer was resolved. There is no push any more: the panel says
 * "this app changed" and the page re-reads, so a change now means THE APP'S STATE MOVED and this page has
 * not looked. Two ways to get it wrong, and both are failures:
 *
 *   * A PAGE THAT RE-READ WHILE IT WAS EDITING would draw the app's copy of the file over the text being
 *     typed, which is how an edit gets eaten. So the read does not happen while `dirty`.
 *   * A PAGE THAT SKIPPED THE READ IN SILENCE would sit on a file that is no longer the one on show and
 *     say nothing about it — a stale page, which looks exactly like a working one.
 *
 * `waiting` is the fact that tells them apart, and the sentence in `loom/app-changed` is how a person is
 * told: something is waiting, and it opens when the buffer is resolved (a Save that lands with nothing
 * typed since, or a Cancel that discards).
 */
let waiting = false;
/** The save in flight: the text it carried, and whether it was the Save BUTTON (back to view). */
let inflight = null;

// ── the last read, kept across a reload ─────────────────────────────────────────────────────────────
//
// **A RELOAD IS NOT THIS PAGE'S DECISION, AND IT USED TO BE A BLANK PAGE** (card t20261025-061113-3784;
// the board's page had the same hole first). The panel reloads an open frame when the app's version
// moves, and a restart of the app's MCP re-registers, so the reload lands while a file is being read;
// every byte this page held was in `cur`, so a reload was "Nothing shown yet" plus a fetch of the
// whole frame, and a failed fetch was reported over nothing. The rule this follows is the board's
// (building-a-loom-app/SKILL.md, the page contract, rule 8), with the differences a read of BYTES
// forces — the full measurement story lives there and on the card; what the page needs is this:
//
//   * ONE KEY PER APP AND SESSION, from this page's own ADDRESS (`app:<session>:<app>:read`, the
//     keyspace the drafts live in). The name keeps its `@agent` suffix although the draft key strips
//     it: a draft has the base hash to check itself against, a kept read has nothing, so two agents'
//     apps of one name must not share.
//   * WRITTEN ON A SUCCESSFUL READ AND NEVER OTHERWISE — a `show` that was drawn, and the save that
//     replaced it — and replaced only by a read whose `rev` is not OLDER, so two tabs of one app
//     cannot make it go backwards.
//   * A FAILED READ NEVER EMPTIES THE SCREEN: the file stays, the failure is said in `#status`
//     beside it, and the channel sentence ("the file on screen is the last one read") is at last true.
//   * THE VIEW IS KEPT WITH THE READ — which screen is up, and how far down the reader was.
//
// THE SIZE IS THE DECISION THE MEASUREMENT MADE: `localStorage` is ONE budget of about 5 MB of
// characters for the whole origin (loomd's own page keeps a person's unsent draft in it; so do the
// drafts below), and the read is BYTES. Measured with the real `files.ts` and `render.ts`: a source
// file at the server's own ceiling keeps to a record of 2,098,213 characters, a 457 KB markdown
// document to 1,532,672 with its rendering, one level of a directory tree to 2,772. So the ceiling is
// `KEPT_MAX`, 2 MiB of characters — a record no bigger than the biggest file the server shows whole,
// ~40% of the origin — and a read past it is not dropped: it degrades to the PATH, the facts and a
// `stale` note, and the page paints the header and says the bytes were too big to keep while it reads
// again (measured: markdown past ~600 KB of source, and a source file within ~3 KB of the ceiling).
const KEPT_VERSION = 1;
/** THE CEILING, in characters of JSON — the server's own file ceiling (`files.ts` `MAX_FILE_BYTES`). */
const KEPT_MAX = 2 * 1024 * 1024;
/** THE ONE KEY A READ IS KEPT UNDER, from the address the page was served at. No address (this page
    opened outside loomd), no keep: a read has nothing to be right about without one. */
const APPRAW = where ? decodeURIComponent(where[2]) : "viewer";
const KEEP = where === null ? null : "app:" + WS + ":" + APPRAW + ":read";
/** THE STATE VERSION OF THE LAST FRAME THAT ARRIVED (`answered`) — what `keepRead` labels a read with.
    Null when the app keeps none, and then nothing is refused. */
let lastRev = null;
/** Whether WHAT IS ON SCREEN is the kept read rather than an answer — the connecting line's fact. */
let keptOnScreen = false;
/** The read this document is holding in memory, as the record keeps it — or null for nothing kept. */
let keptNow = null;
/** THE OFFSET A PAINT COULD NOT REACH YET, and the file it belongs to — see `aimScroll`. */
let rescroll = 0;
let rescrollPath = "";

/** THIS BROWSER'S STORAGE, or null — a privacy mode refuses it, and a page with no memory is simply
    the page this one used to be. Nothing here may throw: what is on screen never depends on the copy. */
function storage() {
  try {
    return typeof localStorage === "undefined" || localStorage === null ? null : localStorage;
  } catch {
    return null;
  }
}

/** THE KEPT READ, as the record stores it, or null. A value that is not one of this page's reads is
    dropped without a word — there is no schema between this page and itself across a reload, so the
    shape is checked where it is read, not trusted where it was written. */
function remembered() {
  const s = storage();
  if (s === null || KEEP === null) return null;
  let kept = null;
  try {
    kept = JSON.parse(s.getItem(KEEP) || "null");
  } catch {
    return null;
  }
  if (!kept || kept.v !== KEPT_VERSION) return null;
  if (kept.stale === true) {
    return typeof kept.path === "string" && typeof kept.display === "string" &&
        typeof kept.kind === "string"
      ? kept
      : null;
  }
  const f = kept.frame;
  if (
    !f || typeof f.path !== "string" || typeof f.display !== "string" || typeof f.kind !== "string"
  ) {
    return null;
  }
  if ((f.kind === "code" || f.kind === "markdown") && typeof f.text !== "string") return null;
  return {
    rev: typeof kept.rev === "number" ? kept.rev : null,
    frame: f,
    screen: kept.screen === "tree" ? "tree" : "file",
    scroll: typeof kept.scroll === "number" && isFinite(kept.scroll) && kept.scroll >= 0
      ? Math.round(kept.scroll)
      : 0,
  };
}

/** PUT ONE RECORD IN THE STORE — the one place a read is written. A record past the ceiling is not
    thrown away: it degrades to the PATH, the facts and a `stale` note — unless this is a view change,
    which never demotes a read a previous write kept whole. */
function storeRead(record, allowStale = true) {
  const s = storage();
  if (s === null || KEEP === null) return;
  const text = JSON.stringify({ v: KEPT_VERSION, ...record });
  if (text.length > KEPT_MAX) {
    if (allowStale) storeStale(record.frame);
    return;
  }
  try {
    s.setItem(KEEP, text);
    keptNow = record;
  } catch {
    // A FULL OR REFUSING STORE IS NOT THIS PAGE'S FAULT: what is on screen is unaffected, and the next
    // successful read is what brings the kept copy up to date.
  }
}

/** THE PATH AND THE FACTS, when the bytes do not fit: a reload paints the header of the file that was
    on show and says why the bytes are not under it. Nothing of the bytes is kept — that is the point
    of the ceiling — and the read the page asks for anyway is what fills the screen. */
function storeStale(frame) {
  const s = storage();
  if (s === null || KEEP === null || !frame) return;
  const record = {
    stale: true,
    path: String(frame.path || ""),
    display: String(frame.display || frame.path || ""),
    kind: String(frame.kind || ""),
    bytes: typeof frame.bytes === "number" ? frame.bytes : 0,
    lines: typeof frame.lines === "number" ? frame.lines : 0,
    noEdit: String(frame.noEdit || ""),
    facts: el("facts").textContent,
  };
  try {
    s.setItem(KEEP, JSON.stringify({ v: KEPT_VERSION, ...record }));
    keptNow = record;
  } catch { /* as above: what is on screen is unaffected */ }
}

/** THE APP SAID THERE IS NOTHING ON SHOW: the kept read goes with it, so a reload starts from the
    truth rather than from a file the app has put away. */
function dropRead() {
  keptNow = null;
  keptOnScreen = false;
  rescroll = 0;
  try {
    const s = storage();
    if (s !== null && KEEP !== null) s.removeItem(KEEP);
  } catch { /* nothing to drop */ }
}

/** KEEP THIS READ — when a `show` has been drawn and when the save that replaced it has landed, and
    nowhere else. The frame kept is the frame on screen; the rev is the one the answer that produced it
    carried, and an OLDER read never replaces a newer one already kept. */
function keepRead(rev) {
  if (KEEP === null || !cur || cur.kind === "empty") return;
  const at = typeof rev === "number" ? rev : null;
  const was = remembered();
  if (was !== null && !was.stale && was.rev !== null && at !== null && at < was.rev) return;
  storeRead({
    frame: { ...cur },
    rev: at,
    screen: body.classList.contains("screen-tree") ? "tree" : "file",
    scroll: theScroll(),
  });
}

/** AND THE VIEW IS KEPT WITH THE READ, written when it changes and not only when a read lands — a
    fold and re-open re-points the frame at the app's entry page and re-loads the document
    (`client/conversation.js` `openApp`), and what must not survive that is a page that forgot where it
    was. A scroll is one stringify of the whole record (measured 2.5-5.5 ms at the sizes that fit), so
    the write is DEBOUNCED TRAILING — once per pause, not once per 300 ms of a burst: the one place
    this page differs from the board's 90 KB of rows. */
let viewTimer = 0;
function keepViewSoon() {
  clearTimeout(viewTimer);
  viewTimer = setTimeout(() => {
    viewTimer = 0;
    keepView();
  }, 300);
}
function keepView() {
  if (keptNow === null || keptNow.stale || !cur || cur.kind === "empty") return;
  if (cur.path !== keptNow.frame.path) return;
  storeRead({
    frame: { ...cur },
    rev: keptNow.rev,
    screen: body.classList.contains("screen-tree") ? "tree" : "file",
    scroll: theScroll(),
  }, false);
}

/** THE ELEMENT THAT SCROLLS THE SCREEN THE READER IS ON, or null: the tree screen scrolls its own
    section, the source scrolls inside CodeMirror, and everything else — the rendering, a PDF, a
    picture — scrolls `main`. */
function scroller() {
  if (body.classList.contains("screen-tree")) return el("tree");
  if (body.classList.contains("cm")) {
    return ed && ed.view && ed.view.scrollDOM ? ed.view.scrollDOM : null;
  }
  return typeof document.querySelector === "function" ? document.querySelector("main") : null;
}

/** HOW FAR DOWN THE READER IS, as the record keeps it: 0 for a screen that does not scroll. */
function theScroll() {
  const s = scroller();
  const at = s && typeof s.scrollTop === "number" ? s.scrollTop : 0;
  return isFinite(at) && at > 0 ? Math.round(at) : 0;
}

/** AIM FOR THE KEPT OFFSET: at the paint, and after every draw of the file it belongs to, until it is
    reached or the file changes. The editor fills ASYNC (the bundle imports on first text), so the
    place the reader was may only exist once the text has landed — an aim, not a one-shot. */
function aimScroll() {
  const s = scroller();
  const at = s && typeof s.scrollTop === "number" ? s.scrollTop : 0;
  if (rescroll === 0 || !cur || cur.path !== rescrollPath || at >= rescroll) {
    rescroll = 0;
    return;
  }
  if (s) s.scrollTop = rescroll;
}

/** A SCROLL ANYWHERE IN THIS PAGE: the reader's place moved — or the aim just applied it, which is the
    same write — so the view is kept soon, and an aim that has not landed yet is over. Scroll events do
    not bubble, but the capture phase still walks down from the document, which is why this hears the
    tree's section, `main` and CodeMirror's scroller alike. */
document.addEventListener("scroll", () => {
  rescroll = 0;
  keepViewSoon();
}, { capture: true, passive: true });

/** THE LAST READ IS PAINTED BEFORE ANY FETCH: the document a reload brings back is the file somebody
    was reading. The paint goes through the page's own `draw` — the header and the tree are
    synchronous, the text fills when the bundle lands, and the connecting line is SAID AGAIN after the
    draw, because the draw's own lines would have cleared it. */
function paintLastRead() {
  const kept = remembered();
  if (kept === null) return;
  if (kept.stale) return paintStale(kept);
  keptNow = kept;
  lastRev = kept.rev;
  rescroll = kept.scroll;
  rescrollPath = kept.frame.path;
  // THE READER'S OWN FACTS the agent's frame carried at the time are not re-asserted by memory: a kept
  // `line` was the agent's goto at show time, honored when it was shown, and a kept `by: "link"` would
  // say the human just clicked a link. The FILE is what memory restores; where in it is the scroll.
  const again = { ...kept.frame, line: null, by: kept.frame.by === "link" ? "" : kept.frame.by };
  void draw(again, true).then(() => {
    // A FRESH ANSWER GOT THERE FIRST and drew some other file: memory does not argue with the app.
    if (!cur || cur.path !== kept.frame.path) return;
    if (kept.screen === "tree" && cur.tree) showScreen("tree");
    aimScroll();
    // AND THE RESTORED VIEW IS THE RECORD, written now rather than on the scroll debounce: the 300 ms
    // between this and a debounced write is a window in which a second reload forgets the restore
    // this one just did.
    keepView();
    renderChannel();
  }).catch(() => renderChannel());
}

/** THE STALE RECORD: the header of the file that was on show, and the sentence that says why the bytes
    are not under it. Nothing here needs the app — it is painted before the ask, and the ask, or its
    failure said beside it in `#status`, is what replaces it. */
function paintStale(kept) {
  keptNow = kept;
  keptOnScreen = true;
  const name = kept.display.slice(kept.display.lastIndexOf("/") + 1);
  el("title").textContent = name;
  el("path").textContent = kept.display;
  el("path").title = kept.path;
  el("facts").textContent = kept.facts || "";
  el("noedit").textContent = kept.noEdit || "";
  el("back").disabled = true;
  el("refresh").disabled = true;
  el("edit").disabled = true;
  document.title = APP + " • " + name;
  view.className = "empty";
  view.textContent = kept.display +
    " is what was on show — its bytes were too big to keep across this reload, so it is being read again.";
}

// ── CodeMirror, loaded once and only for text ───────────────────────────────────────────────────────

/** THE ONE PLACE the bundle is imported. A PDF or an image never calls this. */
function loadCode() {
  return import("./code.js");
}
let code = null;
let ed = null;
async function editor() {
  if (ed) return ed;
  code = await loadCode();
  ed = code.createEditor(el("editor"), { changed, save: () => save(false, false) });
  return ed;
}

// For a probe driving a real browser: a module's bindings are not reachable from Runtime.evaluate.
globalThis.loomViewer = {
  state: () => ({
    kind: cur && cur.kind,
    mode,
    dirty,
    codeLoaded: code !== null,
    text: ed ? ed.text() : null,
  }),
};

// ── the app: one request, one answer, and no socket ─────────────────────────────────────────────────
//
// THE PAGE HAS NO SOCKET (Xiaohu, 2026-10-24: "I want simple and efficient"; card t20261024-022904-fb60).
// Its data comes over the same carriage as its own bytes — ONE `fetch` — and the answer is the frame a
// socket used to carry, `{action, data}`. The contract, in the order it matters to this page:
//
//   * THE ADDRESS IS RELATIVE: `__event`, under this document's own directory. The page is at
//     `/a/<session>/app/<name>/` on the machine and at `/d/<device>/a/<session>/app/<name>/` at the edge
//     (a published app is served by a service worker there), and a relative URL is the same one in both. No
//     host, no port, no session id, no app name, no device — and NO TOKEN: loomd splices nothing into this
//     page any more, because there is no socket left for a token to admit.
//   * ONE REQUEST, ONE ANSWER. `ask()` posts `{event, data}` and resolves with the app's own frame. A
//     request that cannot be answered fails with a SENTENCE rather than a bare "Failed to fetch", because
//     everything it can fail with is about to be read by a person.
//   * WHEN TO RE-READ IS THE PAGE'S TO SAY. The panel holds the session socket, so it is what learns that
//     this app changed: it posts ONE message into this frame, the line loomd splices into every app page
//     turns it into a `loom/app-changed` DOCUMENT EVENT, and this page reads again. No data, no id, no app
//     name and no protocol — the frame already knows what it is — and ONE NUMBER, `detail.rev`: the app's
//     state version. This page remembers the number of every answer it draws and skips a change whose
//     number it already holds, which is what turns a save's own change into ONE request instead of two
//     (card t20261024-061042-9b1e; `held`, below).
//   * SO A CHANGE IS A RE-READ, NOT A FRAME: the agent's `show`, a rename, another tab's reload. This page
//     therefore never parses a pushed frame, never checks an origin, and has no reconnect of its own — the
//     one it used to have is the ladder below, which now retries a READ.
//
// AND IT LEARNS OF A FAILURE WHEN IT ASKS, AND NOWHERE ELSE. Nothing can push a failure at a page with no
// socket: it finds out on the next request — a press, a re-read, or its own retry. A file that is on screen
// is therefore still what the app last said, which is still TRUE, and the page says so instead of emptying
// itself. That is the design's stated cost, and it is why the channel is a STATE with words on the page.
/** THE ONE ADDRESS THIS PAGE ASKS, relative to its own document: the app's own data path. */
const ENDPOINT = "__event";
/**
 * THIS PAGE'S NAME, once per load, on every request. The server keeps unsaved-ness PER PAGE
 * (viewer_mcp.ts `dirtyPages`): one flag for all pages was cleared by any new tab's `ready`, so a Close
 * from that tab went through over another tab's edits. It identifies this page to its own server and is
 * NOT a correlation id — an answer comes back to the request that asked it, and needs no id to find its
 * way home (loomd mints `reply` for that and strips it before a page sees the frame).
 */
const PAGE_ID = "pg-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);

/**
 * ONE REQUEST, ONE ANSWER — the page's whole way of talking to its app.
 *
 * IT THROWS A SENTENCE AND NEVER A BARE NETWORK ERROR, because what it fails with is read by a person:
 * "Failed to fetch" is what a console says, and `#status` owes a reader the reason in words. A refused
 * request carries the server's own sentence (`{ok:false, reason}`); nothing is invented over it.
 *
 * AND THE ERROR KEEPS THE STATUS, because a 404 is a DIFFERENT FACT from a 503: loomd has no such app any
 * more, so that is the app being OVER rather than a channel that will come back. `unreachable` below is
 * where the two are told apart.
 */
async function ask(event, data = {}) {
  let res;
  try {
    res = await fetch(ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ event, data: { ...data, page: PAGE_ID } }),
    });
  } catch (e) {
    throw new Error((e && e.message) || "the viewer's server did not answer");
  }
  if (!res.ok) {
    let why = "";
    try {
      const said = await res.json();
      why = said && said.reason ? String(said.reason) : "";
    } catch { /* a refusal with no body is still a refusal */ }
    const err = new Error(why || ("the viewer's server answered " + res.status));
    // THE NUMBER IS PART OF THE FACT and not spare detail: it is the whole difference between "not
    // answering, and it retries" and "this app is over", and a page that dropped it would have nothing
    // to tell the two apart by.
    err.status = res.status;
    throw err;
  }
  try {
    return await res.json();
  } catch {
    throw new Error("the answer was not a frame");
  }
}

/**
 * EVERY VERB THIS PAGE HAS goes through the same call, and `send` is its fire-and-forget half: a click, a
 * keystroke's dirty report and a departure report a fact and do not wait for the answer, because their
 * callers are event handlers and a handler that awaited would have to explain itself to nobody. It always
 * answers true: whether the request LANDED is not knowable synchronously any more, and a failure is said
 * when it comes (`unreachable`, below) rather than guessed at now.
 */
const send = (event, data = {}) => {
  void ask(event, data).then(answered, unreachable);
  return true;
};

// ── the channel: what the page says while it cannot reach its app ────────────────────────────────────
//
// THE DEFECT THIS SECTION EXISTS FOR (2026-10-21, a phone against a live loomd): the page drew its chrome
// and under it nothing — no file, no error, no "connecting". A request can fail; a page may not be SILENT
// about it. So the channel is a STATE, drawn in the one place a person is already reading, `#status`:
//
//   "connecting"  a read is in flight and has not been answered yet.
//   "open"        the app answered. The frame then speaks for itself — its own sentence about a link, a
//                 truncation, a save — and the channel says NOTHING: that silence is the healthy case, and
//                 it is what keeps a file on screen from ever sounding like a page that failed.
//   "closed"      a request failed, in words, and it is RETRIED on a ladder of this page's own. A 503 or
//                 a failed connection: nobody answered THIS time.
//   "over"        the APP is over, and it is TERMINAL. Two ways to learn it and one state: its Close is
//                 answered with `player_left`, and everything else (an agent's `stopWorker`, a crash, a
//                 session ending) arrives as `404 no such app`. Never retried, and the sentence names the
//                 one move that helps — and it keeps an unsaved buffer where it is.
//
// THE RETRY IS THIS PAGE'S OWN, and what it retries is the READ, which is the only move a page without a
// socket has: the delay doubles up to LAST_RETRY_MS (a page that hammered loomd would be somebody else's
// outage), it starts over when the network comes back (`online`) or the person comes back to the tab
// (`visibilitychange`), and a BACKGROUND tab asks nothing at all — iOS suspends one mid-request, and the
// wake event is what brings it back.
const FIRST_RETRY_MS = 1000;
const LAST_RETRY_MS = 15000;
let channel = "connecting";
/** The delay the NEXT retry will wait: doubled on every failure, and put back to FIRST by an answer. */
let retryMs = FIRST_RETRY_MS;
/** The delay the PENDING retry is waiting, or 0 for none — what the sentence counts down, and what a test reads. */
let retryInMs = 0;
let retryTimer = 0;
/** Whether the app ever answered, which is how "connecting" and "reading again" are told apart. */
let everOpened = false;
/** Why the last attempt failed, in the app's or the network's own words, or "" — the reason in `#status`. */
let closedReason = "";

/** Whether the channel is in a state a person has to ACT on, as opposed to a moment in the life of one. */
function fault() {
  return channel === "closed" || channel === "over";
}

/** A BACKGROUND TAB ASKS NOTHING: iOS suspends one mid-request, and a wake event is what brings it back. */
function backgrounded() {
  return document.hidden === true || document.visibilityState === "hidden";
}

/**
 * WHAT THE PAGE SAYS ABOUT ITS CHANNEL, in a person's words — `""` the whole time the app answers and the
 * frame speaks. The promise a failed save is owed is kept from the old close handler, because it is still
 * TRUE: saving is not possible while the channel is down, and what is on screen is the last thing read.
 */
function channelText() {
  if (channel === "closed") {
    const why = closedReason === "" ? "" : " (" + closedReason + ")";
    const when = retryInMs > 0
      ? "retrying in " + Math.round(retryInMs / 1000) + "s"
      : "it retries the moment this tab is looked at again";
    return "the viewer's server is not answering" + why + " — " + when +
      ". Saving is not possible until it is back, and the file on screen is the last one read.";
  }
  if (channel === "connecting") {
    // A KEPT READ IS WHAT THE SCREEN HOLDS while this ask is in flight — the one line this page has
    // says so, because a page drawing an old file in silence would be claiming a freshness it has not
    // got. This is the board's #note sentence, said here: this page's channel line is its only note.
    if (keptOnScreen) {
      return "reading the file again — what is on screen is the last read this page kept";
    }
    return everOpened ? "reading the file again…" : "connecting to the viewer's server…";
  }
  return "";
}

/** The channel's one line, in `#status`. Silent in the two states where the frame is the whole answer. */
function renderChannel() {
  if (channel === "open" || channel === "over") return;
  say(channelText(), fault() ? "bad" : "");
}

/**
 * A FRAME FROM THE APP: the channel is open (whatever it said), the ladder is back, and it is drawn.
 *
 * **AN ANSWER IS THE CONNECTION, BACK** (card t20261026-024522-fd4a): `over` is per CONNECTION, not per
 * for ever. The frame in hand is the app answering — the one fact a page without a socket can hold — so
 * whatever `over` the restart window said is spent HERE, before `handle` draws. The state still exists
 * and two things still bring it on (a `player_left` frame, a 404 to any request): what no longer exists
 * is its FOREVER. A `player_left` that arrives as an answer un-overs here and is ended again by its own
 * draw, which is the same page, one request later.
 */
function answered(frame) {
  // THE STATE VERSION THIS ANSWER CARRIES, first of all — the draw this answer drives captures it, and
  // `keepRead` labels the read it stores with the rev of the answer that produced it, so two tabs of
  // one app cannot make the kept read go backwards. Null when the app keeps none.
  lastRev = frame && typeof frame.rev === "number" ? frame.rev : null;
  // THE STATE CLEARS BEFORE `handle` DRAWS, and the frame itself is the re-read — no second request.
  everOpened = true;
  channel = "open";
  retryMs = FIRST_RETRY_MS;
  // CLEAR FIRST, THEN FORGET: an id zeroed before `clearTimeout` is a timer nobody can cancel, and it
  // fires into a page that has already read its file. (Counted on the board's page first, by the test
  // that reads pending timers; the same line is here for the same reason.)
  clearTimeout(retryTimer);
  retryTimer = 0;
  retryInMs = 0;
  closedReason = "";
  body.classList.remove("dead");
  handle(frame && frame.action, (frame && frame.data) || {});
  // **THE ANSWER'S NUMBER IS WHAT THIS PAGE HAS HANDLED** — the one fact the echo of its own save is
  // compared against (`loom/app-changed` above). Absent when the app keeps none, and then `held` stays
  // null and nothing is ever skipped on a number.
  if (frame && typeof frame.rev === "number") held = frame.rev;
  // AND A CHANGE THAT LANDED WHILE THIS READ WAS IN FLIGHT IS READ ONCE MORE: the answer may predate it,
  // and one extra request is cheaper than a stale file (`loom/app-changed` above).
  if (again) read();
}

/** WHAT A REQUEST SAYS WHEN THE APP IS GONE — the words in the terminal sentence, and the one thing a page
 * can say without knowing what loomd put in a body it sends as plain text. */
const GONE = "its server is gone";

/**
 * NOT AN ANSWER: said where a person is looking, and retried — unless the app is GONE, where a retry argues
 * with a fact.
 */
function unreachable(e) {
  // THE SAVE THAT WAS IN FLIGHT WENT WITH THE REQUEST: a write nobody will confirm is not in flight any
  // more, and leaving it set would refuse every later Save with "a save is already on its way". **THE
  // BUFFER IS NOT THE REQUEST**: the text stays in the editor and stays `dirty`, which is what `ended`
  // below promises a person, and what a 404 arriving mid-edit must not take away.
  inflight = null;
  if (channel === "over") return;
  // **A 404 IS THE APP BEING OVER, AND NOTHING ELSE IS.** `startWorker`/`stopWorker`, a crash and the
  // session ending all leave loomd with no registration, and it answers the next request `404 no such app`
  // (`loomd/routes.ts`). No socket is there to be pushed a farewell down, so this failing request is the
  // ONLY witness a page has — and it is TERMINAL: nothing is listening, nothing will be until the app is
  // started again, and a retry would be a page arguing with a fact. A 503 or a failed connection is the
  // other half of the same test: nobody answered THIS time, so the page keeps asking (`dropped`).
  if (e && e.status === 404) return ended(GONE);
  dropped((e && e.message) || String(e) || "the viewer's server did not answer");
}

/**
 * THE APP IS OVER, drawn in ONE place because there are two ways to learn it and they must not drift: the
 * `player_left` frame, which is the answer to this page's own Close, and a 404 to anything else.
 *
 * **AND A BUFFER IS STILL THE PERSON'S.** The edits cannot be saved — the app that would write them is gone
 * — but throwing a half-written file away because a REQUEST failed is a different act, and the one thing
 * this page must not do. So the text stays exactly where it is, the sentence says it was NOT saved, and the
 * only move offered is the one that can actually land: start the app again and reload.
 */
function ended(why) {
  if (channel === "over") return;
  channel = "over";
  body.classList.add("dead");
  say(
    "the viewer's server stopped: " + (why || "no reason given") +
      (dirty
        ? " — your unsaved edits are still on screen and were NOT saved: copy them before you reload"
        : " — reload this page once it is running again"),
    "bad",
  );
}

function dropped(why) {
  body.classList.add("dead");
  closedReason = why;
  channel = "closed";
  retryLater();
  say(channelText(), "bad");
}

/** THE LADDER: the delay doubles up to LAST_RETRY_MS, and a background tab is given none at all. */
function retryLater() {
  clearTimeout(retryTimer);
  retryTimer = 0;
  retryInMs = 0;
  if (backgrounded()) return;
  retryInMs = retryMs;
  retryMs = Math.min(retryMs * 2, LAST_RETRY_MS);
  retryTimer = setTimeout(fresh, retryInMs);
}

/**
 * ASK WHAT IS ON SHOW — the ONE place a read is started, so the state, the handlers and the retry cannot
 * be attached in one place and forgotten in another. `ready` is the event: the app answers it with the
 * frame this page draws, and it is every retry's first word too, which is what makes a page that lost its
 * app come back with the file it never threw away.
 */
function fresh() {
  clearTimeout(retryTimer);
  retryTimer = 0;
  retryInMs = 0;
  closedReason = "";
  channel = "connecting";
  renderChannel();
  read();
}

/**
 * A NEW REASON TO TRY — the network back, or the person back at the tab — so the ladder starts over AND
 * the read happens now rather than when the old delay was due. A read already in flight is left alone:
 * two reads at once would be two answers racing to draw the same page.
 */
function wake() {
  if (channel !== "closed") return;
  retryMs = FIRST_RETRY_MS;
  fresh();
}

/**
 * THE PAGE SAYS WHEN TO RE-READ, and the ONE thing that stops it is a buffer of the human's that is not
 * saved. **A PAGE THAT RE-READ WHILE IT WAS EDITING WOULD DRAW OVER THE TEXT** — the frame carries the
 * file as the app has it, and applying that to a page in the middle of an edit is how an edit is eaten.
 * **AND A PAGE THAT SKIPPED THE READ IN SILENCE WOULD BE STALE AND SAY NOTHING** — the file on screen
 * would no longer be the one on show, which is the one value this app broadcasts.
 *
 * So the read WAITS, and the waiting is SAID in `#status`: `waiting` says it is still owed, and the buffer
 * being resolved (a Save landing with nothing typed since, or a Cancel that discards) is what reads again
 * and draws — `openWaiting`, which is the whole of this page's half of the page contract's rule 6.
 */
/**
 * **THE PARTS THIS PAGE DRAWS, AND THE ONE RULE THAT MAKES NAMES SAFE** (card t20261024-061052-2740;
 * `building-a-loom-app/SKILL.md`, THE PAGE CONTRACT, rule 7).
 *
 * A push names the parts of the app's state that changed — `["file"]`, `["tree", "shown"]` — and a page
 * reads the ones it is DRAWING among them. `DRAWN` is that set, `KNOWN` is every part this page has ever
 * heard of, and the difference between them is the whole of the safety:
 *
 *   * A NAME THIS PAGE DOES NOT KNOW is a change. It may be a part of an app newer than this page, and the
 *     page cannot tell that from a part it simply does not draw — so it reads. That costs a request.
 *   * A PUSH THAT NAMES NOTHING (no `parts` at all) is the same: the app, or a loomd older than this,
 *     did not say which part changed, so everything this page draws is read. That is exactly what every
 *     page did before names existed.
 *   * A NAME IT KNOWS AND IS NOT DRAWING is the one case that costs nothing — and it is the case the
 *     mechanism exists for. It can never be the other way round: a name can only make a read
 *     UNNECESSARY. Getting a name wrong, or forgetting one, therefore costs a request and never an update,
 *     which is what makes this a fact to compare rather than an instruction to obey.
 *
 * The viewer DRAWS ALL FOUR (`tree`, `file`, `cursor`, `shown`): a file is on screen, and the tree and the
 * cursor are behind and around it. So for this app the saving is in the parts it does NOT draw, which today
 * is none — and the rule is still written out, because the next app is copied from this one.
 */
const DRAWN = ["tree", "file", "cursor", "shown"];
/** Every part this page has heard of. A name outside it is treated as changed (`mustRead`). */
const KNOWN = DRAWN;

/**
 * HOW MANY READS ARE IN FLIGHT — 0 or 1, and `1` is what keeps a burst from being a read per frame. It is
 * counted rather than read off `channel`, because a change's re-read must NOT set `channel` to
 * "connecting": that is a sentence on the page ("reading the file again…"), and a push is not this page's
 * news.
 */
let reading = 0;
/**
 * Whether a change this page DID have to act on arrived while a read was in flight. Without numbers there
 * is no way to know whether the answer already includes it, so it is read once more — one extra request in
 * the rare overlap, never a stale file.
 */
let again = false;

/** The parts a `loom/app-changed` carried, or null when the panel or the app named none. */
function partsOf(e) {
  const parts = e && e.detail ? e.detail.parts : undefined;
  return Array.isArray(parts) ? parts : null;
}

/**
 * THE APP'S STATE VERSION THIS PAGE HAS HANDLED, from the `rev` its last ANSWER carried — or null when the
 * app keeps none. It is the ONLY thing that makes the echo of this page's own save free: the answer to the
 * `save` POST carries the number, so the push the same change causes is not newer and costs no request.
 *
 * IT IS NOT A LICENCE. One number cannot certify WHICH PARTS this page holds, so it decides nothing about
 * them: a part it is drawing is read whenever the number is newer, and a name it does not know is read even
 * when it is not. The number collapses duplicates and echoes, and that is all.
 */
let held = null;

/** The `rev` a `loom/app-changed` carried, or null when the panel or the app kept none. */
function revOf(e) {
  const rev = e && e.detail ? e.detail.rev : undefined;
  return typeof rev === "number" ? rev : null;
}

/**
 * WHETHER THIS CHANGE IS ONE THIS PAGE HAS TO READ FOR — the whole of rule 7, in five lines.
 *
 * No names → yes. A name I do not know → yes. A name I know and am not drawing → no. An empty list is an
 * app saying it changed nothing a page can see → no.
 */
function mustRead(parts) {
  if (parts === null) return true;
  if (parts.length === 0) return false;
  return parts.some((part) => KNOWN.indexOf(part) < 0 || DRAWN.indexOf(part) >= 0);
}

/**
 * ASK WHAT IS ON SHOW — the ONE place a read is started, and the ONE place `again` is cleared: it belongs
 * to the read that is starting, and the answer is what decides whether one more is owed.
 */
function read() {
  again = false;
  reading++;
  void ask("ready").then(answered, unreachable).finally(() => {
    reading--;
  });
}

document.addEventListener("loom/app-changed", (e) => {
  if (channel === "over") {
    // THE CHANNEL RE-COVERS ITSELF (card t20261025-061114-f6b7: the dial ladder hands over to a
    // re-registration ladder, and an app outlives any loomd life), so the `over` this page said in the
    // restart window is often already stale when the next announcement lands. ONE read, here: the page
    // looks again instead of staying deaf to an app that returned (card t20261026-024522-fd4a — the
    // change-blind page was the whole of the dead clicks). The buffer still gates the read as everywhere
    // else (rule 6), and a read already in flight is answered once more (`again`) rather than doubled.
    if (dirty) {
      waiting = true;
      say(
        "a change is waiting from the viewer — your unsaved edits here are kept; it opens when you are done with them",
        "warn",
      );
      return;
    }
    if (reading > 0) {
      again = true;
      return;
    }
    retryMs = FIRST_RETRY_MS;
    fresh();
    return;
  }
  // THE SAVE THIS PAGE JUST MADE: the answer to its own POST carried this number, so the push that
  // follows the same change is the echo of a state already drawn. This is the one line the number buys.
  const rev = revOf(e);
  if (rev !== null && held !== null && rev <= held) return;
  if (!mustRead(partsOf(e))) return;
  if (dirty) {
    waiting = true;
    say(
      "a change is waiting from the viewer — your unsaved edits here are kept; it opens when you are done with them",
      "warn",
    );
    return;
  }
  // A READ IS ALREADY IN FLIGHT, and two reads at once would be two answers racing to draw the same page.
  // Whether that answer already includes this change cannot be known without numbers, so the page reads
  // once more when it lands — one extra request in an overlap, and never a file left stale behind it.
  if (reading > 0) {
    again = true;
    return;
  }
  read();
});

document.addEventListener("visibilitychange", () => {
  if (!backgrounded()) wake();
});
globalThis.addEventListener("online", wake);

/**
 * WHAT THE APP SAID, by its action — one switch, and it is the whole of this page's reading half. The frame
 * is exactly what a socket used to deliver, so the drawing below never learns which carrier brought it.
 *
 * THERE IS NO "IS THIS OURS" TEST ANY MORE, and that absence is the correlation: an answer comes back to
 * the REQUEST that asked it (`channel.ts` tags every frame written while a frame is being handled, and
 * loomd strips the id before a page sees it), so a frame in this function is this page's by construction.
 * Where the old test mattered — a second tab's `saved`, a `goto_anchor` meant for another page — those
 * frames are not delivered here at all now: they answer THAT page's request.
 */
function handle(action, data) {
  const d = data || {};
  if (action === "show") {
    // NEVER OVER UNSAVED WORK — AND NEVER REFUSED FOR IT EITHER. Which file is on show is this app's one
    // thing and every page is told about it; what such a frame may not do is replace text this page has not
    // saved. That is the whole of the old refusal's job, done on the side that holds the text (SKILL.md,
    // the page contract, rule 6): the server no longer turns the agent away, and no page turns another page
    // away.
    if (dirty && cur) {
      // A CHANGE THAT ARRIVED WHILE THIS PAGE WAS EDITING. It is not drawn now (that would eat the edit)
      // and it is not dropped either: the page SAYS it is waiting, and reads again when the buffer is
      // resolved. `draw` clears `waiting`, because a draw IS the change — or something newer than it.
      waiting = true;
      say(
        "a change from the viewer is waiting — your unsaved edits here are kept; it opens when you are done with them",
        "warn",
      );
      return;
    }
    return void draw(d).catch((e) => fail("could not draw", e));
  }
  if (action === "goto") {
    if (ed && cur && d.path === cur.path && d.line) ed.goto(d.line);
    return;
  }
  if (action === "goto_anchor") {
    // A `#fragment` IN THE FILE ON SHOW (t20261009-201706-c56d). The SERVER checked the id — the headings of
    // the rendering carry the ids render.ts minted, and it is the one place that knows them — and this is
    // the scroll. Where in the file somebody is looking is THAT page's own business: the answer goes back
    // to the page that asked, so a second tab showing this file keeps its place instead of jumping under
    // its reader.
    if (!cur || d.path !== cur.path) return;
    return jumpTo(d.anchor);
  }
  if (action === "children") {
    // ONE LEVEL, decided and read by the server (viewer_mcp.ts `expand`): which folders are in it, and
    // whether this click may open one, were both settled there. This page only puts the nodes where the
    // node they were asked for is.
    //
    // A WALK THE SERVER REFUSED IS SAID, and one kind of it is a REFRESH TRIGGER (card
    // t20261026-024522-fd4a): `stale` on the frame means the server never drew this node at all — the
    // page holds a tree from an older life, the restart's — and reading once is how the page stops being
    // frozen. A bound's refusal ("5 levels deep") is true of every life this app has had, so it is only
    // said, where the children would have gone, as before.
    if (d.note) {
      say(d.note, "bad");
      if (d.stale) return read();
    }
    return openTree(d);
  }
  if (action === "saved") return saved(d);
  if (action === "save_refused") {
    const leave = inflight ? inflight.leave : false;
    inflight = null;
    say("not saved", "bad");
    if (d.conflict) {
      // THE CONFLICT IS OFFERED, NEVER DECIDED: reload loses the edits here, overwrite loses the change on
      // disk, and which to lose is the human's call.
      askBar(d.reason, [
        ["Reload from disk", "discard my edits here", () => reloadFromDisk()],
        ["Overwrite", "replace the file with my text", () => save(true, leave)],
        ["Keep editing", "decide later", hideBar],
      ]);
    } else {
      askBar(d.reason, [["OK", "dismiss", hideBar]]);
    }
    return;
  }
  if (action === "ack") {
    // THE APP TOOK IT AND HAS NOTHING TO SAY: `dirty` and `gone` change the app's own bookkeeping and
    // produce no frame at all, and `channel.ts` answers that silence itself so no request is left hanging.
    // Nothing to draw, and nothing wrong — it is the quiet success of every one of them.
    return;
  }
  // A CLEAN page's Close used to be refused back here (`close_refused`) because ANOTHER page held unsaved
  // edits, and the question was asked on this page. BOTH ARE GONE (2026-10-20): the server does not refuse
  // the close, and a page's state never gates another page's action (SKILL.md, the page contract, rule 6).
  if (action === "error") {
    // THE SERVER'S REFUSAL, said where the person is looking. An open_path refusal (`from` on the frame,
    // viewer_mcp.ts) is staleness evidence — this page named a path the server no longer remembers — so
    // it is a refresh trigger, not silence: ONE read (card t20261026-024522-fd4a). A link's refusal is
    // not staleness, and says only.
    say(d.reason || "error", "bad");
    if (d.from === "open_path") return read();
    return;
  }
  // `app_replaced` (loomd swapped this app's bytes) IS DELIBERATELY NOT ANSWERED HERE. What it carried was
  // loomd's own count of registrations; the show frame describing the swap follows as a re-read.
  if (action === "detached") {
    // THE PAGE'S CLOSE, DECLINED (the durable viewer, card t20261025-061114-f6b7): the server answers
    // the request with this frame and ends nothing — the viewer stays registered for the next `show`,
    // the tab stays in the strip, and this page keeps working. The sentence is the whole of what a
    // press here produces; the panel is folded with Hide.
    say("this page is detached; the viewer stays running — fold the panel with Hide", "");
    return;
  }
  if (action === "player_left") {
    // THE APP IS OVER, and this frame rides on a request that was being answered when the app ended
    // (`unmount`) — it is NOT the answer to this page's Close any more: the durable viewer answers
    // that with `detached` (above) and ends for nobody's button. A viewer the agent stopped, one that
    // crashed, or a session that ended pushes this farewell at nobody, and the page learns it from a
    // `404 no such app` on its next request — `unreachable` above.
    ended(d.reason);
  }
}

// ── drawing a file ──────────────────────────────────────────────────────────────────────────────────

// ── the tree ─────────────────────────────────────────────────────────────────────────────────────────
//
// THE WORKSPACE, AS THE SERVER DREW IT: one level, every folder collapsed, and a click sends back the path
// the node was DRAWN with (`data-path` — the server's own realpath) so the server can open ONE level of it
// (`children`), SHOW the file (`open_path`) or answer with a sentence (`note`). This page never reads a
// directory and never works out a path: which folders exist, whether a click may open one, which file is on
// show, and how much of one is listed are all decided on the server (files.ts `listTree`, `renderedDir`,
// `renderedFile`). An empty node is not a thing this page can draw.
//
// AND IT IS A SCREEN (`body.screen-tree`), not a column beside the file: on a 420px panel a sidebar left the
// file 172px of width, which is measured. One of the two screens is up at a time and Back goes between them.

/** ONE NODE. A folder is a row that opens; a file is a row that SHOWS it; ".." is the way out. */
function treeItem(n) {
  const li = document.createElement("li");
  li.setAttribute("data-path", n.path);
  if (n.dir) {
    li.setAttribute("data-dir", "1");
    li.textContent = n.name + "/";
  } else li.textContent = n.name;
  // THE FILE ON SHOW, as the SERVER marked it: the tree says where you are, and this page could not work
  // that out for itself (the paths it holds are the ones it was given).
  if (n.current) {
    li.setAttribute("data-current", "1");
    li.setAttribute("aria-current", "page");
  }
  if (n.up) li.setAttribute("data-up", "1");
  return li;
}
/** A SENTENCE WHERE THE CHILDREN WOULD BE: a folder past its bound is never an empty node. */
function treeNote(text) {
  const p = document.createElement("p");
  p.className = "note";
  p.textContent = text;
  return p;
}
/** WHERE THE TREE IS, as the server's own word for that folder — the screen's heading, never a path this
    page worked out. Rendered text, not a path: it is what the person reads. */
function treeHead(t) {
  const p = document.createElement("p");
  p.setAttribute("id", "treedir");
  p.textContent = t.display || "";
  return p;
}
/** THE WHOLE TREE, from a `show` frame. No tree at all = nothing has drawn one, and the screen is not
    reachable (app.js `canBack`), because a back button onto an empty screen is a dead end. */
function drawTree(t) {
  const box = el("tree");
  box.classList.toggle("on", !!t);
  box.textContent = "";
  if (!t) return;
  box.appendChild(treeHead(t));
  if (t.note) box.appendChild(treeNote(t.note));
  const ul = document.createElement("ul");
  for (const n of t.nodes || []) ul.appendChild(treeItem(n));
  box.appendChild(ul);
}

/** THE NODE A PATH NAMES, found in the DOM the server's own frame drew it into. */
function treeNode(box, path) {
  for (const n of box.children) {
    if (n.getAttribute("data-path") === path) return n;
    const deeper = treeNode(n, path);
    if (deeper) return deeper;
  }
  return null;
}
/** ONE LEVEL ARRIVES: the node opens, and its children (or the sentence) go under it. */
function openTree(d) {
  const li = treeNode(el("tree"), d.path);
  if (!li) return;
  li.setAttribute("data-loaded", "1");
  li.classList.add("open");
  if (d.note) {
    li.appendChild(treeNote(d.note));
    return;
  }
  const ul = document.createElement("ul");
  for (const n of d.children || []) ul.appendChild(treeItem(n));
  li.appendChild(ul);
}

// ── the screens ──────────────────────────────────────────────────────────────────────────────────────
//
// TWO SCREENS, ONE AT A TIME: the TREE (where the file you are reading sits, and what is beside it) and the
// FILE (all of the width). A click on a folder opens it IN PLACE on the tree screen — one level, which is
// what the server sends — and a click on a file puts the FILE screen up. BACK GOES BACK: it is a STACK, not
// a toggle (card t20261020-181818-5573), so the tree you return to is the tree you left, with every folder
// you had opened still open, because the DOM is not rebuilt to go back.
//
// THE STACK IS NOT PERSISTED and does not need to be: which screen is up is a view of the ONE `show` on the
// page, and every `show` rebuilds both the tree and the stack.
let stack = [];

/** WHICH SCREEN IS UP, which is ONE class on the body: the CSS does the rest. */
function showScreen(name) {
  body.classList.toggle("screen-tree", name === "tree");
  body.classList.toggle("screen-file", name === "file");
  paint();
  // WHICH SCREEN IS UP IS A VIEW FACT the record keeps: a reload comes back on the screen the reader
  // was on, not on the file the frame put up.
  keepViewSoon();
}
/** A `show` starts a fresh stack: the tree (when the frame carried one) under the file it is showing. */
function startScreens(hasTree) {
  stack = hasTree ? ["tree", "file"] : ["file"];
  body.classList.toggle("screen-tree", false);
  body.classList.toggle("screen-file", true);
}
/** Is there anything to go back to? ".." is not this: that is the tree, and Back is the history of screens. */
function canBack() {
  return stack.length > 1;
}
/** BACK: pop one screen. Nothing is discarded — the file is not edited here, and a dirty buffer cannot be
    on screen with the menu (edit mode has Save and Cancel, and no menu at all). */
function back() {
  if (!canBack()) return;
  stack.pop();
  showScreen(stack[stack.length - 1]);
}
/** A CLICK ON A FILE IN THE TREE: the same act as `show`, driven by the page. The server looks the path up
    (it may only be one it DREW), and answers with the frame a `show` would make — which is what puts the
    file screen up, with an updated tree. Nothing is decided here. */
function openFromTree(path) {
  return send("open_path", { path });
}
async function draw(d, kept = false) {
  // WHAT WAS WAITING IS NOT WAITING ANY MORE: this draw is it, or something newer (an agent's later show,
  // a reload this page asked for).
  waiting = false;
  // WHAT PUT THIS FRAME THERE: the app speaking (an answer — memory is no longer what is on screen), or
  // the kept read (memory speaking, before any answer). The connecting line's sentence reads it, and
  // `drewRev` is the version of THIS frame, captured before the first await — the tail's keep must not
  // label the frame with a rev an answer that landed mid-draw carried.
  keptOnScreen = kept;
  const drewRev = lastRev;
  if (!d || d.kind === "empty") {
    // NOTHING IS ON SHOW, so there is no screen to go back to either: the tree went with the file it drew.
    // AND THE KEPT READ GOES WITH IT: the app said there is nothing, and memory does not outlive that.
    cur = null;
    dropRead();
    drawTree(null);
    startScreens(false);
    return;
  }

  cur = d;
  drawTree(d.tree || null);
  // THE SCREENS ARE STARTED FROM THIS FRAME: the tree, when one came with the file, under the file itself.
  // A `show` is always the FILE, because that is what the agent (or a click) just asked for; Back is how the
  // person gets to the tree, and it is the frame's OWN tree they land on.
  startScreens(!!d.tree);

  el("path").textContent = d.display;
  el("path").title = d.path;
  hideBar();
  // WHO PUT IT THERE, and only for a CLICK ON A LINK in the file that was on show (by: link): the human's
  // own navigation, which has just replaced the file under them. An agent `show` says NOTHING -- the file
  // is the whole message, and the sentence was a row of the header (Xiaohu, 2026-10-15, phone screenshot:
  // "为什么有个 shown by the agent？删掉"; measured the same day, it took the 390x844 header from
  // 113.16px to 136.44px). `say("")` leaves the span empty, and `#meta > span:empty { display: none }`
  // (index.html) is what keeps an empty span from taking a row. A file opened from the TREE (by: tree) says
  // nothing either: the person clicked it, and the file on the screen is the answer.
  say(d.by === "link" ? "opened from a link" : "");
  // TRUNCATION IS SAID OUT LOUD: the server wrote the sentence, and the page prints it verbatim.
  notice.textContent = d.truncated ? "truncated: " + d.truncated.note : "";
  notice.classList[d.truncated ? "add" : "remove"]("on");
  // **WHY THE EDIT ITEM IS DISABLED IS THIS LINE, and it is here in EVERY case that has a reason** — too
  // big, not UTF-8, or shown `readonly`. It used to be dropped for a readonly show ("no Edit button says
  // that", 2026-10-01), which was true while the button was ON the header: inside a closed menu nothing is
  // visible, so the absent item cannot be the sentence any more and this line carries it (card
  // t20261020-181818-5573).
  el("noedit").textContent = d.noEdit || "";

  body.classList.toggle("can-edit", d.editable === true);
  savedText = null;
  setMode("view");
  dirty = false;
  paint();
  if (d.kind === "pdf" || d.kind === "image") return drawUrl(d);
  // about:blank rather than removing the attribute: dropping an <iframe>'s src does not navigate it, so
  // the old PDF would stay loaded behind a display:none element.
  pdf.setAttribute("src", "about:blank");
  pdf.classList.remove("on");
  img.classList.remove("on");
  body.classList.remove("pdf");
  hint.classList.remove("on");
  const e = await editor();
  el("facts").textContent = factsOf(code.langName(d.path), kib(d.bytes), d.lines + " lines");
  savedText = d.text;
  e.load(d.path, d.text);
  if (d.kind === "markdown") {
    // Rendered by the SERVER, where every byte of the file was escaped; fences coloured here.
    view.className = "md";
    view.innerHTML = d.html;
    code.highlightFences(view);
  }
  setMode("view");
  if (d.line) e.goto(d.line);
  if (d.editable) offerDraft(d);
  // THE READ IS KEPT, and the reader's place is aimed for. The agent's `line` is the one instruction
  // that outranks memory — it is where the agent just said to look — so it ends any aim this page held;
  // every other draw of the file the reader was reading puts them back where they were. The kept paint
  // re-keeps its own frame here, which is what writes the restored screen and scroll into the record.
  if (d.line) rescroll = 0;
  // THE AIM BEFORE THE KEEP: the record a reload restores is written at the place the aim just put the
  // reader, not at the top the load started them at — no 300 ms window in which a second reload would
  // forget the restore it just did.
  aimScroll();
  keepRead(drewRev);
}

function drawUrl(d) {
  el("facts").textContent = factsOf(d.kind === "pdf" ? "pdf" : d.mime, kib(d.bytes));
  body.classList.remove("cm");
  view.style.display = "none";
  const src = d.asset + "?v=" + d.version;
  if (d.kind === "image") {
    pdf.setAttribute("src", "about:blank");
    pdf.classList.remove("on");
    body.classList.remove("pdf");
    hint.classList.remove("on");
    img.setAttribute("src", src);
    img.setAttribute("alt", d.display);
    img.classList.add("on");
    return;
  }
  // THE ELEMENT IS AN <iframe>, WHICH IS NOT COSMETIC. In loomd's panel this document is inside a
  // sandboxed frame, and a sandboxed browsing context may not load PLUGINS — which is what Chrome's PDF
  // viewer is. Measured 2026-09-24, Chrome 153 and Firefox 152, panel and standalone tab:
  //
  //   element     Chrome in panel        Firefox in panel   either, standalone
  //   <embed>     empty box, no error    empty box          renders
  //   <iframe>    broken-document icon   RENDERS (pdf.js)   renders
  //
  // So the <iframe> is the only element that renders in the panel in any browser, and it renders in a
  // tab in both. Chrome in the panel cannot be fixed from here, so #hint says so.
  img.classList.remove("on");
  pdf.setAttribute("src", src);
  pdf.classList.add("on");
  body.classList.add("pdf");
  if (framed) {
    // Without the query: a URL a human is about to paste into a tab has no business carrying one.
    el("hinturl").textContent = location.href.split(/[?#]/)[0];
    hint.classList.add("on");
  }
}

/**
 * VIEW or EDIT. What is on screen follows from the kind and the mode and nothing else: source is always
 * the editor; markdown is the rendering in view and the editor in edit.
 */
function setMode(m) {
  mode = m;
  const text = cur && (cur.kind === "code" || cur.kind === "markdown");
  body.classList.toggle("editing", m === "edit");
  body.classList.toggle("cm", !!text && (cur.kind === "code" || m === "edit"));
  view.style.display = text && cur.kind === "markdown" && m === "view" ? "" : "none";
  if (ed) ed.setEditable(m === "edit");
}

function enterEdit() {
  if (!cur || !cur.editable || !ed) return;
  hideBar();
  setMode("edit");
  // NO HINT LINE: the mode is the buttons (only Save and Cancel), and Cmd/Ctrl-S is in Save's title.
  say("");
}

/** Back to view mode. The buffer is what was saved (or served), so the view shows exactly that. */
function leaveEdit() {
  setMode("view");
  if (cur && cur.kind === "markdown" && cur.html != null) {
    view.innerHTML = cur.html;
    code.highlightFences(view);
  }
}

// ── editing ─────────────────────────────────────────────────────────────────────────────────────────

function changed() {
  if (!cur || savedText === null || mode !== "edit") return;
  // Compared as TEXT, so undoing back to the saved state is clean again.
  setDirty(ed.text() !== savedText);
  keepDraft();
}

function setDirty(v) {
  if (v === dirty) return;
  dirty = v;
  paint();
  if (cur) send("dirty", { path: cur.path, dirty });
}

function paint() {
  body.classList.toggle("dirty", dirty);
  el("mark").textContent = dirty ? "●" : "";
  el("mark").title = dirty ? "unsaved changes" : "";
  const name = cur ? cur.path.slice(cur.path.lastIndexOf("/") + 1) : "";
  // THE TITLE IS THE NAME and the path line under it is where it sits: two spans, and this only fills the
  // one it owns (`#path` is set from the frame, by `draw`).
  el("title").textContent = name;
  document.title = APP + (name ? " • " + name + (dirty ? "*" : "") : "");
  // **EVERY ROW OF THE MENU IS ALWAYS THERE AND SAYS WHETHER IT CAN ACT** (theme.ts, `.loom-menu-panel`).
  // Inside a closed menu the ABSENCE of an item cannot be the sentence it used to be, so an action that
  // cannot run is drawn DISABLED — and the reason an edit cannot run is the facts group's `#noedit` line,
  // which is why that line is filled in every case that has a reason (see `draw`).
  el("back").disabled = !canBack();
  el("refresh").disabled = !cur || cur.editable !== true;
  el("edit").disabled = !cur || cur.editable !== true;
  el("close").disabled = false;
}

/** `leave` is the Save BUTTON: when the write lands, go back to view mode. Cmd/Ctrl-S stays. */
function save(force, leave) {
  if (!cur || !cur.editable || mode !== "edit") return;
  if (inflight) return say("a save is already on its way");
  inflight = { text: ed.text(), leave: leave === true };
  say(force ? "overwriting…" : "saving…");
  send("save", {
    path: cur.path,
    text: inflight.text,
    base: cur.hash,
    force: force === true,
    done: leave === true,
  });
}

/**
 * THE ANSWER TO THIS PAGE'S OWN SAVE, by construction: an answer comes back to the request that asked it, so
 * there is no id to compare and no other tab's save can arrive here. What makes it this page's QUESTION is
 * `inflight` — one save at a time, the text it carried, and whether it was the Save BUTTON.
 */
function saved(d) {
  if (!inflight) return;
  const { text, leave } = inflight;
  inflight = null;
  cur.hash = d.hash;
  cur.bytes = d.bytes;
  cur.lines = d.lines;
  cur.text = text;
  if (d.html != null) cur.html = d.html;
  savedText = text;
  hideBar();
  // SAID AGAIN EITHER WAY: the server cleared its flag on the save, so text typed while the save was in
  // flight has to be reported as dirty even though this page never stopped thinking so.
  dirty = ed.text() !== savedText;
  paint();
  send("dirty", { path: cur.path, dirty });
  if (!dirty) dropDraft();
  el("facts").textContent = factsOf(code.langName(cur.path), kib(d.bytes), d.lines + " lines");
  // THE SAVE IS A READ TOO: the file on screen is now the file that was written, and the record a
  // reload restores is this one — not the one the show served, whose hash would offer a stale draft.
  keepRead(lastRev);
  const when = new Date().toLocaleTimeString();
  const what = "saved " + d.bytes + " bytes, " + d.lines + " lines" +
    (d.force ? " (overwrote the disk)" : "");
  // Back to the view only if nothing was typed while the save was in flight: that text is not on disk.
  const opens = leave && !dirty;
  if (opens) leaveEdit();
  say(
    what + " at " + when +
      (leave && dirty ? " — you typed since, so you are still editing" : "") +
      // A WAITING FILE IS NOT LOST WITH THE NOTICE: this line is about to replace the sentence that said
      // one was waiting, so while it is not opening it says so again. (Cmd/Ctrl-S lands here: it saves and
      // STAYS in edit mode, which is not the human being done.)
      (waiting && !opens ? "; the change that is waiting from the viewer still is" : ""),
    "ok",
  );
  // AND THE BUFFER IS RESOLVED: the Save button landed, the page is back in view mode with nothing
  // unsaved, so what the agent showed while the human was typing opens. NOT from a Cmd/Ctrl-S — that is
  // still an edit, and taking the file out from under it is the interruption this page exists to avoid.
  if (opens) openWaiting();
}

/** Cancel: nothing to lose, leave; unsaved changes, ASK — inline, and never discard in silence. */
function cancel() {
  if (mode !== "edit") return;
  if (!dirty) {
    hideBar();
    leaveEdit();
    // NOTHING TO LOSE, SO NOTHING IS ASKED — and leaving edit mode is the human being done, so a file the
    // agent showed while they were typing is read and drawn here too (`openWaiting` asks, and the answer
    // draws).
    if (waiting) return openWaiting();
    return say("");
  }
  askBar("You have unsaved changes to " + cur.display + ". Leave edit mode and discard them?", [
    ["Discard changes", "throw my edits away and go back to the view", () => {
      hideBar();
      ed.replace(savedText);
      setDirty(false);
      dropDraft();
      leaveEdit();
      say("changes discarded");
      // The buffer is gone, so what arrived while it was here is READ and drawn: the human chose to
      // discard the edits, not to be kept away from the file the agent showed.
      openWaiting();
    }],
    ["Keep editing", "go back to the text", hideBar],
  ]);
}

function reloadFromDisk() {
  if (!cur) return;
  dropDraft();
  dirty = false;
  send("reload", {});
}

/**
 * READ WHAT WAS WAITING. Called only where this page's buffer is RESOLVED — the Save button landed (back in
 * view mode, nothing unsaved) or Cancel discarded the edits — because that IS "the human's pace": the file
 * the agent showed is not put on screen while they are in the middle of something, and it is not thrown
 * away either. Anything else keeps it waiting: a Ctrl-S (which stays in edit mode), or typing back to the
 * saved text.
 *
 * AND IT ASKS RATHER THAN DRAWING A HELD FRAME, because a change is a RE-READ now: what the app has is not
 * known until the page asks, and the answer to that ask is the `show` it draws. `dirty` refuses here as
 * well, so "done with them" is a fact about the buffer and not about the moment this was called.
 */
function openWaiting() {
  if (!waiting || dirty) return;
  waiting = false;
  read();
}

/**
 * The Refresh button: read this file from disk again, and it is the same `reload` a refused save offers.
 *
 * IT ASKS NOTHING, because there is nothing here to lose: the menu this button lives in is not drawn in
 * edit mode at all (`body.editing #menu` in index.html), and `changed` marks dirty in edit mode alone — so
 * a page that can press Refresh is clean by construction. The confirmation that used to sit here was a
 * branch for a buffer this button cannot see, and a branch kept "because it is the RULE" is a branch no
 * test can reach; the human's own unsaved text is protected where it exists, by `show`'s waiting note and
 * by Cancel's question.
 */
function refreshFromDisk() {
  if (!cur || cur.editable !== true) return;
  reloadFromDisk();
}

// EVERY ITEM CLOSES THE MENU FIRST: the panel is over the page, and an action chosen from it must not
// leave it hanging open behind the change it made. The `<details>` is the state, so this is the only line
// of menu logic in the page.
const pick = (fn) => () => {
  el("menu").open = false;
  fn();
};
el("back").onclick = pick(() => back());
el("refresh").onclick = pick(() => refreshFromDisk());
el("edit").onclick = pick(() => enterEdit());
el("save").onclick = () => save(false, true);
el("cancel").onclick = () => cancel();
el("close").onclick = pick(() => closeViewer());

// ── THE MENU'S OTHER TWO EXITS ─────────────────────────────────────────────────────────────────────────
// A native <details> opens itself and closes only when its own summary is pressed AGAIN. The outside press
// has been here since this page was written (the click handler further down used to carry it); the KEY did
// not, and neither did the BOARD's page have the press at all -- one menu, three behaviours, until card
// t20261021-063446-f637. Both exits are here now, in the one place the menu's own logic lives, and the look
// stays shared/theme.ts's.
const menu = el("menu");
// A PRESS ANYWHERE BUT THE MENU SHUTS IT, in the CAPTURE phase so a control that cancels a press cannot keep
// it open, and by walking the targets a <details> CONTAINS rather than by closest("details") -- closest would
// also answer yes for a press inside a DIFFERENT disclosure on the page. Nothing here OPENS it: the browser
// does that, on the summary.
document.addEventListener("pointerdown", (e) => {
  if (!menu.open) return;
  const t = e.target;
  if (t === menu || (t && menu.contains && menu.contains(t))) return;
  menu.open = false;
}, true);
// AND ESCAPE, which the element does not answer either. Read HERE rather than in loomd's escape stack: this
// is a separate document, and that stack belongs to the page around it.
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && menu.open) menu.open = false;
});

/**
 * Close: the VIEWER ends — its server exits, its tab leaves the strip, its agent is told. At once, with no
 * question from THIS page, because this page cannot be dirty while Close is on screen: Close is hidden in
 * edit mode (index.html), `changed` marks dirty only in edit mode, and every way back to view (Cancel's
 * discard, a Save that landed with nothing typed since, a reload) is clean. A DRAFT left in localStorage by
 * a closed panel is not a dirty buffer: it is only offered, and a Close keeps it for next time.
 *
 * AND NO PAGE IS ASKED ABOUT ANOTHER PAGE'S EDITS (2026-10-20). The server used to answer a plain close
 * with `close_refused`, naming the dirty file, and this page asked "Close anyway?" — one page's state
 * gating another page's action, which is the design this page is written against (SKILL.md, the page
 * contract, rule 6). The text in that other page is not lost by closing: its browser keeps it as a DRAFT
 * and offers it on the next show, which is why the close simply goes — and why the file that went with it
 * is named to the AGENT, which can act on it, instead of being asked of the person closing.
 */
function closeViewer() {
  requestClose();
}
function requestClose() {
  hideBar();
  say("closing the viewer…");
  send("close", {});
}
// Cmd/Ctrl-S outside the editor (the header) is still a save that STAYS, never the browser's "save page".
addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "s") {
    e.preventDefault();
    if (!ed || !ed.hasFocus()) save(false, false);
  }
});

// ── a click on a markdown link ───────────────────────────────────────────────────────────────────────
//
// A LINK IN A RENDERED FILE IS NOT AN ANCHOR. `render.ts` draws an `a` with NO href and the url in
// `data-href`, because this page runs inside the panel of loomd — a sandboxed iframe — where a press on an
// href navigates the FRAME ITSELF, relative and absolute alike, and nothing in the panel brings it back
// (MEASURED in headless Chrome: loom/library/loom-app-frame-navigation/MEMORY.md, and this app's SKILL.md).
//
// So a click is a MESSAGE, not a location: this page sends the href it was DRAWN with — never a path it
// worked out — and the server answers by showing that file, or with the sentence that says why it will not
// (`open`, viewer_mcp.ts). One owner per rule, exactly as with `save`. A url the renderer refused carries
// an empty data-href and is not sent anywhere.
/**
 * SCROLL THE RENDERING TO A HEADING, on the frame the server sent (`goto_anchor`). The lookup is scoped to
 * `#view`, where the rendering is — NOT to the whole document: this page's own chrome has ids of its own
 * (#view, #save, #close, …), and a heading whose text is "Close" has to scroll to itself and not to the
 * page's Close button. The id is the SERVER's word for what it rendered; this page only finds it, which
 * is why nothing here ever works out what an anchor is called.
 */
function jumpTo(id) {
  const attr = String(id).replace(/["\\]/g, "\\$&");
  const t = view.querySelector('[id="' + attr + '"]');
  if (!t || !t.scrollIntoView) {
    return say("there is no heading " + JSON.stringify(id) + " in this file", "bad");
  }
  t.scrollIntoView({ block: "start" });
  say("");
}

addEventListener("click", (e) => {
  const t = e.target;
  // THE OUTSIDE PRESS LEFT THIS HANDLER: a menu is closed on a pointerdown now, with the key beside it, where
  // the rest of the menu's logic is (see "THE MENU'S OTHER TWO EXITS" above). One exit, one place, and the
  // same two lines on the board's page.
  // A ROW IN THE TREE, first: it is not inside #view, so it can never be a markdown link, and a click sends
  // back the path the node was DRAWN with and nothing else (viewer_mcp.ts `expand`, `open_path`).
  const li = t && t.closest ? t.closest("li") : null;
  if (li) {
    const path = li.getAttribute("data-path");
    // **THE FOLDER IS THE ROW ITSELF, NOT AN ANCESTOR THAT HAPPENS TO BE ONE.** This used to resolve the
    // click with `closest("li[data-dir]")`, which walks UP — so a press on a FILE inside an open folder
    // found the folder's own row and collapsed it, and the file the person was pointing at vanished from
    // the tree. Measured in Chrome on 2026-10-21 (headless, a real mouse event on `inner.md`: the folder
    // `deep/` closed and the page did not move).
    if (li.getAttribute("data-dir")) {
      if (li.classList.contains("open")) {
        li.classList.remove("open");
        return;
      }
      li.classList.add("open");
      // ALREADY READ: the node keeps its children or its sentence, and re-opening it costs no request.
      if (li.getAttribute("data-loaded")) return;
      send("expand", { path });
      return;
    }
    // A FILE: the SAME THING `show` DOES, driven by the page (viewer_mcp.ts `open_path`). The path is the
    // one the node was drawn with, and the server looks it up — which is the whole of what a click may ask.
    if (!path) return;
    if (openFromTree(path)) say("opening " + (li.textContent || "") + "…");
    return;
  }
  const a = e.target && e.target.closest ? e.target.closest("a[data-href]") : null;
  if (!a) return;

  e.preventDefault();
  const href = a.getAttribute("data-href") || "";
  if (!href) {
    return say("that link is not a url this viewer may open — nothing was sent", "bad");
  }
  send("open", { href });
  say("opening " + href + "…");
});

// ── leaving with unsaved changes ────────────────────────────────────────────────────────────────────
//
// A standalone tab asks through the browser. The panel frame CANNOT ask, so the draft below is what
// survives there: show the file again and the page offers it.
addEventListener("beforeunload", (e) => {
  if (!dirty) return;
  e.preventDefault();
  e.returnValue = "";
});
// LEAVING: tell the server this page's flag goes with it — a closed tab must not refuse Close for ever. Its
// draft stays in localStorage and is offered on the next show. Quietly: nobody is reading the status now.
addEventListener("pagehide", () => {
  // A REQUEST IS THE ONLY WAY TO SAY IT NOW, and it is fired and not awaited: the page is leaving, and
  // whether the answer arrives is not its business. Best effort by design — a crashed tab says nothing
  // either, which is the accepted cost of a per-page flag rather than a lock (viewer_mcp.ts).
  void ask("gone").catch(() => {});
});

// THE PER-APP PREFIX, app:<workspace>:<app name>: — loomd's own keys live under `loom.` in this same
// origin, and one keyspace means an app could break the human's draft in loomd itself
// (tracking:apps-for-non-trivial-uis, gap G).
const draftKey = (path) => "app:" + WS + ":" + APP + ":draft:" + path;
let draftTimer = 0;
function keepDraft() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => {
    if (!cur) return;
    try {
      if (dirty) {
        localStorage.setItem(
          draftKey(cur.path),
          JSON.stringify({ base: cur.hash, text: ed.text(), at: Date.now() }),
        );
      } else localStorage.removeItem(draftKey(cur.path));
    } catch {
      // No storage, or over quota: the page still works, but SAYS it has no safety net.
      say("your draft could not be kept in this browser — save before you close the panel", "warn");
    }
  }, 300);
}
function dropDraft() {
  clearTimeout(draftTimer);
  try {
    if (cur) localStorage.removeItem(draftKey(cur.path));
  } catch { /* nothing to drop */ }
}
function offerDraft(d) {
  let draft = null;
  try {
    draft = JSON.parse(localStorage.getItem(draftKey(d.path)) || "null");
  } catch { /* a corrupt draft is no draft */ }
  if (!draft || typeof draft.text !== "string" || draft.text === d.text) return;
  const stale = draft.base !== d.hash;
  askBar(
    "Unsaved edits to " + d.display + " from " + new Date(draft.at).toLocaleString() +
      " survived a reload." +
      (stale ? " The file has changed on disk since — saving them will ask." : ""),
    [
      ["Restore", "put my edits back, in edit mode", () => {
        hideBar();
        // Restored as an EDIT, so it is undoable, and on the base it was made against: if the disk moved,
        // the save is a conflict the human is shown rather than a silent overwrite.
        setMode("edit");
        cur.hash = draft.base;
        ed.replace(draft.text);
      }],
      ["Discard", "forget them", () => {
        hideBar();
        dropDraft();
      }],
    ],
  );
}

// ── what the page says ──────────────────────────────────────────────────────────────────────────────

function say(text, kind) {
  const s = el("status");
  s.textContent = text || "";
  s.className = kind || "";
}
function fail(what, e) {
  say(what + ": " + (e && e.message ? e.message : e), "bad");
}
function askBar(text, buttons) {
  const bar = el("bar");
  bar.textContent = "";
  const p = document.createElement("span");
  p.textContent = text;
  bar.appendChild(p);
  for (const [label, title, fn] of buttons) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.title = title;
    b.onclick = fn;
    bar.appendChild(b);
  }
  bar.classList.add("on");
}
function hideBar() {
  el("bar").classList.remove("on");
  el("bar").textContent = "";
}

// ── and then the page starts ────────────────────────────────────────────────────────────────────────
//
// THE KEPT READ IS PAINTED FIRST, and the ask follows it: a reload comes back as the file somebody was
// reading, and the read is what replaces it or confirms it. BOTH are here at the file's end, and that
// is not cosmetic: the paint goes through the page's own `draw`, whose synchronous half touches what
// the sections above declare (`stack` among them), and a call from higher up would reach it in the
// declaration's temporal dead zone — which is exactly the throw the line above `fresh` warns about,
// reached one section earlier. The paint is SYNCHRONOUS as far as the header, the tree and the screens;
// the text fills when the editor bundle lands, and the ask below is what replaces the paint or
// confirms it.
paintLastRead();

// LAST, and it has to be: `fresh` reads the state declared above it, and a `const` read before its own line
// has executed is a temporal-dead-zone throw rather than a page that merely failed to read.
fresh();
