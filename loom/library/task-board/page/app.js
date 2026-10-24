// THE BROWSER HALF OF THE TASK BOARD. Its comments are the point, as in the two example apps: this file
// is what an agent copies when it is asked for a page like this one, so what it says about the split
// matters as much as what it does.
//
// THE SPLIT, from the page's side:
//
//   * the page READS NOTHING. Every record below arrived in ONE action from rules.ts — which read the
//     board with tasks.ts, the same parser the agent's own verbs use. There is no path here, no fetch, no
//     parser and no index: a page that could re-read a board on its own is a page that could disagree
//     about one, and a second parser is the thing that drifts first.
//   * therefore TYPING IS NOT AN EVENT. Searching and finding a record are arithmetic over the frame
//     rules.ts already sent, so a keystroke costs nothing and reaches nobody. The events this page sends
//     are `ready` on connect, `refresh` when the human asks, `close` when they end the app, and
//     `showing` when THEY open a task — each one mechanical, each one answered in about a millisecond,
//     none of them the agent's.
//   * it WRITES NO RECORD, and it KEEPS ONE FACT. No button changes a record: claiming a task and moving
//     it between states are decisions, and they go through the agent (`tasks.ts`). Which task is open is
//     the page's own business and travels: a click reports it (`showing`), and `board` carries it back,
//     which is how a page that connects LATE or reloads opens the task the app remembers instead of the
//     list. Nothing else is cached: `board/` stays the only store of the records, and Refresh re-reads.
//
// THE SOCKET, and this is the whole of the page's half of the app contract (SKILL.md, "The page
//     list. Nothing else is cached: `board/` stays the only store of the records, and Refresh re-reads.
//   * AND IT GIVES THAT ONE FACT AN ADDRESS, which is the one place "which card is showing" can be READ
//     without asking anybody: `?id=<card>` (or `#<card>`) names a card for a page that has none, every
//     selection is written back to the address, and Back/Forward are followed. The address is a VIEW of
//     `showing` and never its store — the state is the truth, and this is a second place the same fact
//     can be read. What writing one is allowed to BE (measured) is the "the address" section below.
//
//   * the SCHEME follows the page and the HOST comes from the page: location.protocol + location.host,
//     NEVER location.origin — that is the one fact a frame with an OPAQUE origin cannot give you (it
//     reads "null", and a URL built from it throws before anything is sent). protocol and host are
//     facts of this page's own URL, they survive it, and while loomd serves the page the page IS at
//     loomd — so this line needs no port, no session id and no app name.
//   * the TOKEN is the PAGE's: loomd splices window.loomApp.token into every app page IT SERVES, and
//     this socket presents it as ?cred=. The session cookie is NOT what admits this socket.
//
//   * AND WHAT THE PAGE SAYS WHEN IT IS NOT OPEN IS PART OF THAT CONTRACT. A socket may fail; a page may
//     not be SILENT about it. A wrong token, a page loomd never spliced one into and a worker that is not
//     registered all arrive the same way — no cards and no words — and MEASURED on a phone that is a page
//     with its chrome and NOTHING under it, reported as "the app still does not display". So "the channel"
//     further down is a STATE that has words on the page, a retry of its own, and one rule: a board with
//     nothing on it and a page that never connected must never look alike.
//
// (?player=<credential> on the same path is the app's OWN SERVER. One socket, two ends, two credentials.)
const wsScheme = location.protocol === "https:" ? "wss://" : "ws://";
const wsPath = location.pathname.replace(/\/+$/, "") + "/ws";
// `globalThis` and `window` are the same object in a page; written this way because these files are
// linted as Deno modules, which have no `window`.
const pageToken = (globalThis.loomApp && globalThis.loomApp.token) || "";
const wsUrl = wsScheme + location.host + wsPath + "?cred=" + encodeURIComponent(pageToken);

const el = (id) => document.getElementById(id);
/**
 * THE ONE SOCKET, and it is `null` until `connect()` dials — so everything that talks to loomd goes through
 * `send`, which is where a page with nothing open SAYS SO instead of throwing into a console nobody reads.
 */
let ws = null;
const send = (event, data = {}) => {
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    // A VERB PRESSED ON A SOCKET THAT IS NOT OPEN IS SAID, not swallowed (the file viewer's `sendEvent`):
    // the human pressed Refresh, and "nothing was asked of anybody" must not look like an answer. It is
    // RETURNED rather than thrown, because a throw in a click handler is as silent as the console is.
    note(
      channel === "no-token"
        ? "this page was served without a token, so nothing was sent — reload the app from loomd's panel"
        : "not connected to loomd, so nothing was sent — the page retries by itself",
      true,
    );
    return false;
  }
  ws.send(JSON.stringify({ event, data }));
  return true;
};

/** The five states, in the order they are drawn: what is unfinished first, what is over last. */
const STATES = ["open", "claimed", "done", "deferred", "dropped"];
/** The states a reader is here for, so they are the ones already open. The rest are one click away. */
const DEFAULT_OPEN = ["open", "claimed"];

/** A record id as `tasks.ts` mints one (`t20261005-071707-5cf6`): the shape `links` means by an id. */
const TASK_ID = /^t[0-9]{8}-[0-9]{6}-[0-9a-f]{4}$/;

/**
 * THE ONLY DATA THIS PAGE HAS: the last frame `rules.ts` sent — {board, at, records, error?}.
 *
 * It is not a cache. Nothing is reused across a reload, no copy is kept anywhere, and `board/` is still
 * the only store: Refresh asks rules.ts to read it again, and this object is replaced whole.
 */
let board = null;
/** The search text: id, title and body, case-insensitive, every word required. Arithmetic, not an event. */
let query = "";
/**
 * The task whose detail is open, by id, or null for the list — and it is THE APP'S fact rather than this
 * page's: it arrives on every `board` frame (`showing`) and goes back out as `showing` when the human
 * picks one.
 */
let selectedId = null;
/** Which groups the human has opened or shut, by state. Untouched groups follow DEFAULT_OPEN. */
const expanded = new Map();

// ── the address: the same one fact, as a URL ─────────────────────────────────────────────────────────
//
// WHICH TASK IS SHOWING IS THE APP'S FACT: it arrives in every `board` frame as `showing`, and this page's
// own `send("showing", …)` is how a human's choice is folded into it. THE ADDRESS IS A VIEW OF IT, and the
// whole of the arithmetic between the two is three rules and the forty lines below them:
//
//   * ON THE WAY IN, `?id=<card>` — or `#<card>` — NAMES A CARD for a page that has not been told anything
//     yet. It is read at load and spent on the FIRST `board` frame, because an id is only worth opening
//     against records this page actually holds; an id the board does not hold is SAID and the view stays
//     where it was. That one claim WINS over `showing`: a URL somebody handed you is an instruction, not a
//     promise that the app's memory is right about what to look at. It is also REPORTED (`showing`) on the
//     spot, so the app agrees at once and the two are never out of step.
//   * ON THE WAY OUT, every change of `selectedId` is written back — `pushState` for a card somebody
//     PICKED (a row, an id in `links`, the way back to the list), so Back returns to the card they were
//     looking at, and `replaceState` for a selection that ARRIVED (the entry address, the app's `showing`,
//     the agent's `select`), because nobody navigated and a view does not own anybody's history.
//   * AND BACK/FORWARD ARE FOLLOWED: `popstate` is the human moving, so whatever the address now names is
//     opened and reported, exactly as a click on a row is. Nothing is written there: the address is
//     already where they put it.
//
// IT IS ALSO ALLOWED, and that is why this exists at all. MEASURED 2026-10-09 in headless Chrome, against
// a frame carrying THIS page's own sandbox attribute (`allow-scripts allow-forms allow-same-origin`),
// served from an /a/<session>/app/<name>/ path:
//
//   * `history.replaceState(null, "", "?id=<card>")`, `history.pushState(…)` and `location.hash = "#<card>"`
//     ALL SUCCEED. Each is a SAME-DOCUMENT navigation: no further request for this page, the document's own
//     token survived, and CDP reported `navigatedWithinDocument` rather than a frame navigation.
//     `history.back()`, `history.forward()` and `popstate` all work in that frame too, and the address it
//     writes is readable from OUTSIDE it (`frame.contentWindow.location`) because the sandbox has
//     `allow-same-origin` — without it that same read is a cross-origin SecurityError.
//   * `location.pathname` is untouched by any of them, so `wsPath` — computed once, at load — is still
//     `/a/<session>/app/<name>/ws` afterwards: this page's own socket is not disturbed by its own address.
//   * AND THE OTHER HALF IS THE TRAP THIS FILE ALREADY KNEW: assigning to `location` — `location.href = …`,
//     `location.search = …` — is NOT an address write, it NAVIGATES. Measured in the same frame: the page
//     re-requested its own URL at once and came back as a NEW document (a `Page.frameNavigated` event, a
//     new token, the board gone). So this page never assigns to `location`; it writes the history, and that
//     difference is the whole of why a card can have an address without the board, its rows and every
//     control being thrown away with it (t20261009-182107-6176 is what that costs — see `renderDetail`).

/** The card an address names: `?id=` first (the form this page writes), then `#<card>`; `""` for neither. */
function addressId() {
  let raw = "";
  try {
    raw = new URLSearchParams(location.search).get("id") || "";
  } catch {
    // A search string that is not one names no card, and is not a reason to throw during a page load.
  }
  if (raw === "") {
    try {
      raw = decodeURIComponent(String(location.hash).replace(/^#/, ""));
    } catch {
      raw = "";
    }
  }
  return raw.trim();
}

/**
 * THE ADDRESS THIS PAGE WRITES: its own path and query, `id` set (or gone), and no fragment. The `#<card>`
 * form is READ and never written — this page has no anchors, so a fragment here only ever meant a card —
 * and the query is the form that survives a copy-paste whole.
 */
function addressFor(id) {
  const params = new URLSearchParams(location.search);
  if (id) params.set("id", id);
  else params.delete("id");
  const q = params.toString();
  return location.pathname + (q === "" ? "" : "?" + q);
}

/** Where this page actually is, in the one form the browser and this file both agree on. */
function here() {
  return location.pathname + location.search + location.hash;
}

/**
 * PUT THE SELECTION IN THE ADDRESS — the ONE writer, so `?id=` and the detail cannot come to say different
 * things. A no-op when the address already says it, which is what keeps a render that changed nothing (a
 * keystroke in the search box, a Refresh, a frame carrying the same `showing`) out of anybody's history.
 *
 * `push` is for a card somebody PICKED; `false` for one that ARRIVED (see the section header). And it is
 * never `location.href = …`: that is the navigation the measurement above closed off.
 */
function showInAddress(push) {
  const want = addressFor(selectedId);
  if (want !== here()) {
    try {
      history[push ? "pushState" : "replaceState"](null, "", want);
    } catch (e) {
      // The address is a VIEW, so a browser that refuses to write it must not take the board with it: it
      // is said once, and the page goes on working.
      note("this page could not write its own address (" + (e && e.message) + ")", true);
    }
  }
  renderAddress();
}

/**
 * THE ADDRESS OF THIS PAGE, ON THE PAGE — the one thing a person in the panel cannot otherwise get: the app
 * runs in a FRAME, and a frame has no address bar. Absolute, out of `location.protocol + location.host` and
 * never `location.origin` (the one fact a frame with an opaque origin cannot give — see the socket note at
 * the top of this file), and drawn as TEXT, because it is something to copy rather than to click.
 */
function renderAddress() {
  const line = location.protocol + "//" + location.host + here();
  el("addr").textContent = "address " + line;
  el("addr").title =
    "the address of this page, and it names the card that is showing: open it and that " +
    "card opens. Copy it — a click here would load a new document into the frame and take the board with it.";
}

/**
 * BACK AND FORWARD, FOLLOWED. Measured to fire inside this page's own sandbox, and the reason the address
 * is a view rather than a decoration: the human moved, so whatever the address now names is opened and
 * REPORTED, exactly as a click on a row is. Nothing is written here — the address is already where they
 * put it — and the one case that writes is an id the board does not hold, which cannot stay in the address
 * of a page that is not showing it.
 */
globalThis.addEventListener("popstate", () => {
  const id = addressId();
  if (id === "") {
    selectedId = null;
    render();
    send("showing", { id: null });
    return;
  }
  if (showTask(id, false)) send("showing", { id });
  else showInAddress(false);
});

/**
 * THE CARD THE ADDRESS NAMES ON THE WAY IN, read once at load and spent on the first `board` frame. Once,
 * and not on every frame, on purpose: a page that re-opened its URL's card each time the board was read
 * would fight the human every time they clicked a row.
 */
let entryId = addressId();

// AND IT IS PAINTED AT LOAD, before the socket has connected: the address is the one fact this page has
// without being told anything, and a page in the panel has nowhere else it could be seen.
renderAddress();

// ── drawing ──────────────────────────────────────────────────────────────────────────────────────────
// One renderer per area, fed only by `board` and by the two pieces of local UI state (query, selected).
// Nothing here decides anything about the board: it filters, groups and prints what rules.ts sent.

function render() {
  renderHead();
  renderChannel();
  renderList();
  renderDetail();
}

function renderHead() {
  // THE ADDRESS IS A FACT OF THE PAGE AND NOT OF THE BOARD, so it is drawn before the first frame arrives —
  // and it is drawn from `location`, so the line cannot claim an address the browser is not at.
  renderAddress();
  if (!board) {
    el("count").textContent = "";
    el("count").title = "";
    return;
  }
  const by = {};
  for (const state of STATES) by[state] = 0;
  for (const rec of board.records) if (by[rec.state] !== undefined) by[rec.state]++;
  el("count").textContent = board.records.length + " tasks · " +
    STATES.filter((s) => by[s] > 0).map((s) => by[s] + " " + s).join(" · ");
  el("count").title = el("count").textContent;
}

/**
 * The search, over ID, TITLE and BODY (why + acceptance criteria) — the name a record is quoted by, and
 * the two things it says about itself. The id is matched as a SUBSTRING, so the short form people and
 * agents use ("97d6") and the whole id both find the record. Every word has to appear, so "claim lock"
 * narrows 75 records to the ones about both.
 */
function matches(rec) {
  if (query === "") return true;
  const body = (rec.why || "") + "\n" + (rec.acceptance || []).join("\n");
  const hay = ((rec.id || "") + "\n" + rec.title + "\n" + body).toLowerCase();
  return query.toLowerCase().split(/\s+/).every((word) => hay.includes(word));
}

function renderList() {
  const list = el("list");
  list.textContent = "";
  if (!board) {
    // NOTHING HAS BEEN READ YET, so the page says WHY in the place the cards would be — never an empty
    // list, because an empty list is exactly what a board with nothing on it looks like. This is the
    // sentence that was missing on the phone: the chrome was drawn and under it there was nothing at all.
    const said = line(readingText());
    said.classList.toggle("bad", fault());
    list.append(said);
    return;
  }
  let shown = 0;
  for (const state of STATES) {
    const all = board.records.filter((rec) => rec.state === state);
    const hits = all.filter(matches);
    // A SEARCH SHOWS ONLY WHAT MATCHES, headings included: a group heading over an empty list is noise
    // while someone is narrowing 75 records down to two.
    if (query !== "" && hits.length === 0) continue;

    const group = document.createElement("details");
    group.className = "group";
    // `open` is set BEFORE the listener, so a programmatic change is not recorded as the human's.
    group.open = query !== ""
      ? true
      : (expanded.has(state) ? expanded.get(state) : DEFAULT_OPEN.includes(state));
    group.addEventListener("toggle", () => expanded.set(state, group.open));

    const summary = document.createElement("summary");
    summary.append(document.createTextNode(state + " "));
    const n = document.createElement("span");
    n.className = "n";
    n.textContent = query === ""
      ? "(" + hits.length + ")"
      : "(" + hits.length + " of " + all.length + ")";
    summary.append(n);
    group.append(summary);
    for (const rec of hits) {
      group.append(row(rec));
      shown++;
    }
    list.append(group);
  }
  if (shown === 0) {
    list.append(line(
      board.records.length === 0
        ? "this board is empty. Nothing is open, claimed, done, deferred or dropped."
        : "no record matches " + JSON.stringify(query) + " in any id, title or body.",
    ));
  }
}

/** One row: what a reader picks a task by — the title, its tags, and the facts that date it. */
function row(rec) {
  const node = document.createElement("div");
  node.className = "row";
  node.tabIndex = 0;
  node.setAttribute("role", "button");
  node.setAttribute("aria-label", "open " + rec.title);
  const top = document.createElement("div");
  top.className = "rowtop";
  const title = document.createElement("span");
  title.className = "title";
  title.textContent = rec.title;
  top.append(title);
  if (rec.tags && rec.tags.length > 0) top.append(chips(rec.tags));
  const meta = document.createElement("div");
  meta.className = "meta";
  meta.textContent = [
    rec.id,
    rec.owner || "unowned",
    rec.worktree || "",
    "updated " + short(rec.updated),
  ]
    .filter((part) => part !== "").join(" · ");
  // One line, cut with an ellipsis: the full text is a long-press away.
  meta.title = meta.textContent;
  node.append(top, meta);
  const open = () => {
    selectedId = rec.id;
    render();
    // THE HUMAN'S OWN CHOICE, REPORTED: this is the one fact the app cannot work out for itself, and the
    // rule behind `showing` folds it into state without waking anybody. A page that connects later is
    // handed it back in the `board` frame, which is what makes the panel follow the state rather than
    // the last action anyone happened to be connected for.
    send("showing", { id: rec.id });
    // AND A CHOICE IS A NAVIGATION, so it PUSHES: Back returns to the card they were looking at. What
    // ARRIVES instead — `showing` in a frame, the agent's `select`, an id in the page's own address —
    // replaces, because a view does not own anybody's history.
    showInAddress(true);
  };
  node.addEventListener("click", open);
  node.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      open();
    }
  });
  return node;
}

/** A chip per tag, drawn wherever a record is — a row on the list and the detail alike. */
function chips(tags) {
  const box = document.createElement("span");
  box.className = "chips";
  for (const tag of tags) {
    const chip = document.createElement("span");
    chip.className = "tag";
    chip.textContent = tag;
    box.append(chip);
  }
  return box;
}

/**
 * THE HEADER'S ONE SLOT HOLDS ONE OF TWO CONTROLS. A search over the list cannot narrow a page that is
 * showing a single record, so the box and the way back are SUBSTITUTES rather than neighbours: the list
 * gets the search box, a card gets `← all tasks`, and whichever is not showing is `hidden`. The
 * substitution is decided HERE, in the same pass as the view, so the two cannot come to disagree about
 * which view is on screen.
 */
function showSearch(on) {
  el("q").hidden = !on;
  el("back").hidden = on;
}

/**
 * BACK TO THE LIST IS A CHOICE TOO: the app stops remembering the task, so the next page to connect is
 * handed the list the human is actually looking at. And it PUSHES like any other choice, so Back returns
 * to the card they just left.
 */
function backToList() {
  selectedId = null;
  render();
  send("showing", { id: null });
  showInAddress(true);
}

function renderDetail() {
  const detail = el("detail");
  const list = el("list");
  const rec = board && selectedId ? board.records.find((r) => r.id === selectedId) : null;
  if (!rec) {
    // Back to the list — and if the record VANISHED (the board was re-read and it moved), its detail
    // cannot be shown from memory, because there is no memory here beyond the frame. THE ADDRESS IS NOT
    // WRITTEN FROM HERE: a renderer that writes history beats the human's own click to it ("back to the
    // list" PUSHES, and this branch runs first), and a renderer that decides things is the drift this page
    // is written against. The one place a selection can go STALE is a `board` frame, and the address is
    // corrected there — where the frame that took the card away is.
    selectedId = null;
    detail.hidden = true;
    detail.textContent = "";
    list.hidden = false;
    showSearch(true);
    return;
  }
  list.hidden = true;
  detail.hidden = false;
  detail.textContent = "";
  showSearch(false);

  const h = document.createElement("h2");
  h.textContent = rec.title;
  detail.append(h);

  const labels = document.createElement("div");
  labels.className = "chips";
  const pill = document.createElement("span");
  pill.className = "pill " + rec.state;
  pill.textContent = rec.state;
  labels.append(pill);
  if (rec.tags && rec.tags.length > 0) labels.append(chips(rec.tags));
  detail.append(labels);

  // WHERE IT CAME FROM AND WHO HAS IT, which is what a reader asks next: the id to quote, the folder
  // whose name IS the state, the owner and their worktree, who asked for it, and the two times.
  detail.append(terms([
    ["id", rec.id],
    ["owner", rec.owner || "unowned"],
    ["worktree", rec.worktree || ""],
    ["source", rec.source && rec.source.who ? rec.source.who : "nobody recorded"],
    ["words", rec.source && rec.source.words ? rec.source.words : ""],
    ["created", long(rec.created)],
    ["updated", long(rec.updated)],
    ["file", rec.path || ""],
  ]));

  detail.append(section("Why", body(rec.why, rec.whyHtml)));

  const ul = document.createElement("ul");
  ul.className = "acceptance";
  // EACH ITEM IS ITS OWN MARKDOWN, rendered in the server beside the item's own text: `acceptance` holds
  // one string per bullet, so the bullet drawn here is the one `render.ts` made of that string.
  const itemHtml = Array.isArray(rec.acceptanceHtml) ? rec.acceptanceHtml : [];
  (rec.acceptance || []).forEach((item, i) => {
    const li = document.createElement("li");
    li.className = "markdown";
    inject(li, item, itemHtml[i]);
    ul.append(li);
  });
  detail.append(section("Acceptance criteria", ul));

  // WHAT A LINK VALUE MAY DO ON THIS PAGE, and this is the whole of it: nothing that touches `location`.
  //
  // The board is served into loomd's app panel, which is an
  // <iframe sandbox="allow-scripts allow-forms allow-same-origin"> — and the report of 2026-10-09
  // (t20261009-182107-6176) is what that costs: a CARD ID in `links` passed `safeUrl()` as a relative URL,
  // so a click sent the frame to /a/<session>/app/board/<id>, loomd answered the app's 404 ("no <file> in
  // app <name>"), and the board, its rows and every control were gone with no way back.
  //
  // MEASURED in headless Chrome on 2026-10-09, against a frame with exactly this sandbox attribute:
  //
  //   * a RELATIVE href pressed inside the frame navigates the FRAME ITSELF: /app -> /second. So does an
  //     ABSOLUTE http:// URL. An absolute URL is NOT the safe half of this, and neither is a path that
  //     happens to exist — this page IS the app, and any document load replaces it.
  //   * target="_blank" does nothing at all: the frame stays and NO new page target is created (the
  //     sandbox has no allow-popups), so a link cannot be rescued by asking for another tab.
  //   * `mailto:` did not navigate the frame either, but that is the OS's protocol handler answering a
  //     headless browser rather than a promise, so it is text here too.
  //   * history.back() DID restore the app (a frame navigation is one joint-history entry), but nothing
  //     in the panel goes back: loomd's tab strip does not reload a frame it already has (openApp,
  //     web_page_js.ts), which is the "no way back" as it was reported.
  //
  // SO every link value is drawn as TEXT — selectable, copyable, inert. The ONE click that stays in the
  // page is a value that NAMES A TASK on this board: it opens that task's detail and touches no location.
  // Nothing else here follows anything, and nothing offers to: the panel's ↗ item that loaded this app
  // in a real tab was deleted on 2026-10-24 (card t20261024-open-in-tab), and a tab is the one place an
  // app cannot work at the edge anyway. The value is text, and copying it is what a reader can do.
  const links = document.createElement("ul");
  links.className = "links";
  for (const link of rec.links || []) {
    const li = document.createElement("li");
    const id = String(link).trim();
    if (TASK_ID.test(id)) {
      li.append(taskButton(link, id));
    } else {
      // A URL, a path into the repo, a scheme nothing should run: each of them the TEXT it is. A click
      // does nothing, which is the point — the value is still in front of the reader, to read or copy.
      const code = document.createElement("code");
      code.textContent = link;
      li.append(code);
    }
    links.append(li);
  }
  const box = document.createElement("div");
  box.append(linkText(), links);
  detail.append(section("Links", box));

  if (rec.notes && rec.notes.length > 0) {
    const ul2 = document.createElement("ul");
    ul2.className = "acceptance";
    for (const n of rec.notes) {
      const li = document.createElement("li");
      // A note is history: when, who, and what they said, in the words the record kept.
      li.textContent = (n.at ? short(n.at) + " " : "") + (n.who ? "(" + n.who + ") " : "") + n.text;
      ul2.append(li);
    }
    detail.append(section("Notes", ul2));
  }
}

function section(heading, content) {
  const box = document.createElement("section");
  const h = document.createElement("h3");
  h.textContent = heading;
  box.append(h, content);
  return box;
}

function body(text, html) {
  // A DIV AND NOT A `p`: the rendered markdown is blocks of its own (`<p>`, `<ul>`, `<pre>`, and a
  // heading a record wrote), and a `p` cannot hold one.
  const box = document.createElement("div");
  box.className = "body markdown";
  inject(box, text, html);
  return box;
}

/**
 * PUT A FIELD THE SERVER RENDERED INTO THE PAGE — the ONE place this page puts HTML in, and the whole of
 * why that is allowed.
 *
 * The reason it is safe is NOT that a record is trusted. It is that the HTML was made in the SERVER
 * (`rules.ts`, from `file-viewer/render.ts` — the renderer the file viewer's own view mode uses), which
 * escapes every piece of text it draws and gives a link no href to follow: a script tag, an `onerror=`,
 * a `javascript:` URL all arrive here as the characters they are. This page never renders markdown,
 * never reads a file and never builds markup out of a record; it puts finished, escaped HTML in one
 * place, which is exactly what the viewer's page does with the same renderer.
 *
 * AND THE TEXT IS STILL THE FALLBACK, so nothing depends on the rendered field being there: a frame from
 * a server that did not render it, or a field that is empty, is drawn with `textContent` — precisely
 * what this page drew before there was any HTML to inject.
 */
function inject(el, text, html) {
  if (typeof html === "string" && html !== "") el.innerHTML = html;
  else el.textContent = text || "";
  return el;
}

function terms(pairs) {
  const dl = document.createElement("dl");
  for (const [key, value] of pairs) {
    if (value === "" || value === undefined || value === null) continue;
    const dt = document.createElement("dt");
    dt.textContent = key;
    const dd = document.createElement("dd");
    dd.textContent = value;
    dl.append(dt, dd);
  }
  return dl;
}

function line(text) {
  const p = document.createElement("p");
  p.className = "meta";
  p.textContent = text;
  return p;
}

/**
 * OPEN ONE TASK BY ID — the whole of what `action === "select"` does, and now also what a task id in a
 * record's links does (`taskButton`), what the page's own ADDRESS claims, and what a Back lands on: ONE
 * path, so the agent pointing at a task, a URL somebody was handed and a click on its id cannot drift
 * apart. A task the board does not hold is SAID, and the view stays where it was: an id that moved between
 * the read and this call is not a reason to throw away what is on screen.
 *
 * `push` goes straight to `showInAddress`: a card the human picked pushes a history entry, and everything
 * that ARRIVES here — the agent, the entry address, a Back — replaces the one that is already there.
 */
function showTask(id, push) {
  const rec = board ? board.records.find((r) => r.id === id) : null;
  if (!rec) {
    note("no task " + JSON.stringify(id) + " on the board that was last read", true);
    return false;
  }
  selectedId = rec.id;
  // AND ITS GROUP IS OPEN BEHIND IT, so "← all tasks" comes back to a list that shows where this card
  // lives instead of a shut group it is inside of — which is what "open that card" has to mean when the
  // card's own state is one of the three that start collapsed.
  expanded.set(rec.state, true);
  render();
  showInAddress(push);
  return true;
}

/**
 * THE ONE LINK VALUE THAT IS CLICKABLE: a value that names a task. A BUTTON and never an `<a>`, because a
 * button has no href to follow — there is nothing in it for the sandbox to send this frame to. An id the
 * last read does not hold goes down the same path as `select`: the note says so and the detail stays put.
 */
function taskButton(link, id) {
  const b = document.createElement("button");
  b.className = "link";
  b.type = "button";
  b.textContent = link;
  b.title = "opens this task in the page — this click does not navigate";
  b.addEventListener("click", () => showTask(id, true));
  return b;
}

/** The sentence that says why the links below are text, so that text does not read as a broken link. */
function linkText() {
  const p = document.createElement("p");
  p.className = "meta";
  p.textContent =
    "shown as text: a click on a link here would take this frame away from the app for " +
    "good, and there is no way back. the value is still here to read, and to copy.";
  return p;
}

/** A timestamp as a reader wants it: the minute, and no timezone arithmetic in the page. */
function short(iso) {
  return String(iso || "").slice(0, 16).replace("T", " ");
}
/**
 * THE STAMP, SHOWN AS IT WAS WRITTEN, ZONE AND ALL (Xiaohu, 2026-10-24): `2026-10-24 11:15 +08:00`, not
 * `2026-10-24 03:15 UTC`. No arithmetic happens here - the offset is read off the string and printed, which is
 * what "static is enough" asks for, and it cannot be wrong because nothing converts.
 *
 * A `Z` STAMP STILL READS: cards written before the change carry one, and `Z` means UTC, so it says so rather
 * than pretending to know an offset it was never given.
 */
function long(iso) {
  const s = String(iso || "");
  if (!s) return "";
  const m = /([+-])(\d{2}):(\d{2})$/.exec(s);
  if (m) return short(s) + " " + m[1] + m[2] + ":" + m[3];
  if (/Z$/.test(s)) return short(s) + " UTC";
  return short(s);
}

function note(text, bad) {
  const n = el("note");
  n.textContent = text;
  // The line is one line, cut with an ellipsis when it does not fit: the full text stays one long-press away.
  n.title = text;
  n.classList.toggle("bad", bad === true);
}

// ── the page's controls, and the frames that come back ───────────────────────────────────────────────

el("q").addEventListener("input", (e) => {
  query = e.target.value.trim();
  render();
});
// THE MENU'S ITEMS CLOSE THE PANEL FIRST: a native <details> stays open until its summary is pressed again,
// and an action chosen from it must not leave it hanging over the page behind the change it made. That is
// the only line of menu logic here — the look and the disclosure are shared/theme.ts's.
const pick = (fn) => () => {
  el("menu").open = false;
  fn();
};
el("refresh").addEventListener("click", pick(() => send("refresh")));

// ── THE MENU'S OTHER TWO EXITS, which the element does not have ────────────────────────────────────────
// A native <details> opens itself and closes only when its own summary is pressed AGAIN: there is no
// outside-press behaviour and no Escape on the element, and a menu left hanging over the board is the one
// annoyance a menu this size can be. The VIEWER's page has had the outside press since it was written and
// this one did not (card t20261021-063446-f637) -- a press anywhere else left it open, which is what a person
// means by "it does not collapse when I click elsewhere". The LOOK is shared/theme.ts's and stays there; a
// stylesheet cannot listen, so these lines are the page's.
const menu = el("menu");
// A PRESS ANYWHERE BUT THE MENU SHUTS IT, in the CAPTURE phase so a control that cancels a press cannot keep
// it open. Nothing here OPENS it: that is the browser's, on the summary.
document.addEventListener("pointerdown", (e) => {
  if (!menu.open) return;
  const t = e.target;
  if (t === menu || (t && menu.contains && menu.contains(t))) return;
  menu.open = false;
}, true);
// AND ESCAPE, which the element does not answer either. It is read HERE rather than in loomd's escape stack
// (client/panel.js escLayers): this is a separate document, and that stack belongs to the page around it.
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && menu.open) menu.open = false;
});
// WIRED ONCE, because this button lives in the header for the life of the page: a listener added per
// render would stack. (The detail's own button was created fresh each time, so it could not.)
el("back").addEventListener("click", backToList);
el("close").addEventListener("click", pick(() => send("close")));

function onMessage(ev) {
  const msg = JSON.parse(ev.data);
  const action = msg.action;
  const data = msg.data || {};
  if (action === "board") {
    board = data;
    // THE SELECTION COMES FROM THE APP, never from this page's memory: `showing` is what rules.ts
    // remembers, and adopting it here is the whole of what makes a page that connects late, reloads or
    // comes back to the panel open the task the agent pointed at — an action is not replayed to it.
    selectedId = data.showing ?? null;
    render();
    // WHAT WAS READ AND WHEN, and a read that failed says so here rather than pretending the board is
    // empty — a corrupt record is the one thing rules.ts cannot answer and this page cannot either.
    if (data.error) note("the board could not be read: " + data.error, true);
    else note("read " + long(data.at) + " from " + data.board, false);
    // A FRAME CAN ALSO TAKE THE SELECTION AWAY — a card that moved off the board, or a re-read that no
    // longer holds it: `renderDetail` has drawn the LIST, and the address has to stop naming a card nobody
    // is looking at. A non-null `showing` that leaves `selectedId` null is that whole condition.
    // A FRAME THAT COULD NOT BE READ CHANGES NOTHING ABOUT THE ADDRESS: nothing is known about the board,
    // and the address is the one fact that still holds — the next read settles it either way.
    if (!data.error && data.showing != null && selectedId === null) showInAddress(false);
    // THE ADDRESS GETS ITS ONE SAY — here, after the frame is drawn and after the note is written, because
    // "no task … on the board" is something the human has to be able to READ, and `showTask` is what says it.
    // A READ THAT FAILED IS NOT ONE OF THOSE FRAMES: there are no records to open anything against, and
    // claiming otherwise would talk over the note that says the board could not be read — so the claim
    // WAITS, and the next frame that can answer it is the one that spends it (Refresh, or a re-read).
    if (entryId !== "" && !data.error) {
      const claimed = entryId;
      entryId = "";
      if (showTask(claimed, false)) {
        // Reported unless the app already remembers exactly this: one rule either way, no turn, and it is
        // what makes a URL somebody was handed stick for the next page to connect.
        if ((data.showing ?? "") !== claimed) send("showing", { id: claimed });
      } else {
        // An id the board does not hold: the note above says so, and the address stops naming a card
        // nobody is looking at.
        showInAddress(false);
      }
    }
    return;
  }
  if (action === "select") {
    // THE AGENT POINTING AT ONE TASK (`workers.board.send({ action: "select", data: { id } })`) — and the
    // page's own answers to a task id in a record's links, to an id in its own ADDRESS and to a Back are
    // the SAME call, so they cannot drift apart. A `select` ARRIVES rather than being picked, so it
    // replaces the address instead of pushing one.
    showTask(data.id, false);
    return;
  }
  if (action === "error") {
    note(data.reason || "error", true);
    return;
  }
  if (action === "app_replaced") {
    // loomd swapped this app's bytes (the agent published a new version): the page in front of the
    // human is the OLD one, so it reloads itself rather than drifting from what is being served.
    location.reload();
    return;
  }
  if (action === "player_left") {
    // THE APP IS OVER — the Close button (rules.ts returns a `close`), or `stopWorker("board")` on the
    // agent's side. Without this the page keeps looking alive and answering nobody. IT IS NOT A CHANNEL
    // TO REDIAL: the app itself is gone, so the state is terminal and the note carries the reason.
    channel = "over";
    document.body.classList.add("dead");
    note(
      "this board app was closed (" + (data.reason || "unmounted") +
        "). Reload once it is running again.",
      true,
    );
    renderChannel();
  }
}

// ── the socket, and what the page says while it is not open ───────────────────────────────────────────
//
// THE DEFECT THIS SECTION EXISTS FOR, measured on a phone against a live loomd (2026-10-21): the page drew
// its chrome — the "Tasks" heading, Refresh, Close, the search box — and under them NOTHING. No cards, no
// error, no "connecting". A wrong or missing `window.loomApp.token`, a loomd that never spliced one in and
// a worker that is not registered for the session all arrive at that same picture, and it looks exactly
// like a board with nothing on it. A socket may fail; SILENCE may not.
//
// SO THE CHANNEL IS ONE OF FIVE STATES, drawn in TWO places — the header's own line (#channel) and the
// list's placeholder, which is where the person looked:
//
//   "no-token"    loomd served this page without splicing `window.loomApp.token` in. There is nothing to
//                 dial WITH and the upgrade is refused before it happens, so this state does not dial and
//                 does not retry: it says so, and a reload is what fixes it.
//   "connecting"  a dial is in flight — the first one, or one after a drop.
//   "open"        the socket is up. The page then says what it READ (`#note`) and nothing about the
//                 channel: silence here is the HEALTHY case's signature, which is what keeps a board with
//                 nothing on it from ever sounding like a page that failed.
//   "closed"      it opened and then closed, or loomd stopped answering. Said, and RETRIED.
//   "over"        `player_left`: the APP is over (its Close, or `stopWorker("board")`). Not a channel to
//                 redial; the note already carries the reason.
//
// THE RETRY IS THIS PAGE'S OWN, AND IT CANNOT FIGHT LOOMD'S. loomd splices a redial into every app page it
// serves (`routes.ts`, `appPageSnippet` job 3): six dials over about a minute, and only THEN is this page's
// `onclose` fired — "close means the host has stopped trying". So the two ladders are SEQUENTIAL rather
// than simultaneous: a drop that recovers never reaches this one, and this one starts where the host gave
// up. The delay doubles up to LAST_RETRY_MS (a page that hammered loomd would be somebody else's outage),
// and it starts over — the ladder AND the dial — when the network comes back (`online`) or the person
// comes back to the tab (`visibilitychange`), the same two events the host wakes on. A background tab gets
// no dial at all: iOS suspends one mid-dial, and the wake event is what brings it back.
const FIRST_RETRY_MS = 1000;
const LAST_RETRY_MS = 15000;
let channel = pageToken === "" ? "no-token" : "connecting";
/** The delay the NEXT retry will wait: doubled on every attempt, and put back to FIRST by an open. */
let retryMs = FIRST_RETRY_MS;
/** The delay the PENDING retry is waiting, or 0 for none — what #channel counts down, and what a test reads. */
let retryInMs = 0;
let retryTimer = 0;
/** Whether the socket ever opened, which is how "connecting" and "reconnecting" are told apart. */
let everOpened = false;
/** Why it closed, in the browser's own words (`1006` and the like), or "" when it said nothing. */
let closedReason = "";

/** Whether the channel is in a state a person has to ACT on, as opposed to a moment in the life of one. */
function fault() {
  return channel === "no-token" || channel === "closed" || channel === "over";
}

/** A BACKGROUND TAB GETS NO DIAL: iOS suspends one mid-dial, and a wake event is what brings it back. */
function backgrounded() {
  return document.hidden === true || document.visibilityState === "hidden";
}

/** What a person can do with a close code: the two that mean something, and honesty about the rest. */
function closeReason(ev) {
  const code = ev && typeof ev.code === "number" ? ev.code : 0;
  if (code === 1006) return "the connection dropped";
  if (code === 1000) return "closed normally";
  return code === 0 ? "" : "code " + code;
}

/** The header's channel line, in a person's words — `""` when the socket is open and the board speaks. */
function channelText() {
  if (channel === "no-token") {
    return "this page was served without a token, so loomd will refuse its channel — reload the app " +
      "from loomd's panel";
  }
  // OPEN, AND THEREFORE SILENT: this is the healthy case's signature, and everything the page has to say
  // then it says elsewhere — `#note` says what was read, and the list says what is on it.
  if (channel === "open" || channel === "over") return "";
  if (channel === "closed") {
    const why = closedReason === "" ? "" : " (" + closedReason + ")";
    const when = retryInMs > 0
      ? "retrying in " + Math.round(retryInMs / 1000) + "s"
      : "it retries the moment this tab is looked at again";
    return "the channel to loomd closed" + why + " — " + when +
      ". The board below is the last read and stays readable.";
  }
  return everOpened ? "reconnecting to loomd…" : "connecting to loomd…";
}

/**
 * WHAT THE LIST SAYS WHEN THERE IS NO BOARD TO DRAW — in the place the cards would be, because that is where
 * a person looked and found nothing. Deliberately NOT the empty board's sentence: "this board is empty" is
 * a claim about a board, and this page can only make it once it has read one.
 */
function readingText() {
  if (channel === "no-token") {
    return "no board has been read: this page was served without a token, so loomd refuses its " +
      "channel. Reload the app from loomd's panel.";
  }
  if (channel === "over") {
    return "no board has been read: this board app was closed. Reload the page once it is running again.";
  }
  if (channel === "closed") {
    return "the board could not be read: the channel to loomd closed" +
      (closedReason === "" ? "" : " (" + closedReason + ")") +
      ". It reconnects by itself, and this list fills in when it does.";
  }
  return "connecting to loomd… and this list fills in by itself when the app answers.";
}

/**
 * THE CHANNEL'S ONE LINE, above `#note`. Hidden the whole time the socket is open, because there is then
 * nothing to say — `#note` says what was read and the list says what is on it. Red for the states a person
 * has to act on, dim for the two that are the page working on its own.
 */
function renderChannel() {
  const p = el("channel");
  const text = channelText();
  p.textContent = text;
  p.title = text;
  p.hidden = text === "";
  p.classList.toggle("bad", fault());
}

/**
 * DIAL — the ONE place a socket is created, so the handlers, the state and the retry cannot be attached in
 * one place and forgotten in another. A page served without a token does not dial at all: loomd refuses the
 * upgrade before it happens, and a doomed dial a second is a page that looks busy and says nothing.
 */
function connect() {
  clearTimeout(retryTimer);
  retryTimer = 0;
  retryInMs = 0;
  closedReason = "";
  if (pageToken === "") {
    channel = "no-token";
    render();
    return;
  }
  channel = "connecting";
  ws = new WebSocket(wsUrl);
  ws.onopen = onOpen;
  ws.onmessage = onMessage;
  ws.onclose = onClose;
  render();
}

function onOpen() {
  everOpened = true;
  channel = "open";
  retryMs = FIRST_RETRY_MS;
  retryInMs = 0;
  closedReason = "";
  document.body.classList.remove("dead");
  render();
  // loomd sends nothing on connect — it holds no app state and stopped pretending to in 2026-09-22 — so
  // the page starts the conversation, and `ready` is mechanical: one round trip over a socket that is
  // already open, and it never reaches the agent. IT IS EVERY REDIAL'S FIRST WORD TOO, which is what makes
  // a page that lost its socket come back with the cards it never threw away.
  send("ready");
}

/**
 * THE SOCKET IS GONE. Said on the page and retried — unless the app itself is over (`player_left` has
 * already said so, and `dead` is the truth there) or there was never a token to dial with.
 */
function onClose(ev) {
  if (channel === "over" || channel === "no-token") return;
  document.body.classList.add("dead");
  closedReason = closeReason(ev);
  channel = "closed";
  retryLater();
  render();
}

/** The ladder: the delay doubles up to LAST_RETRY_MS, and a background tab is given none at all. */
function retryLater() {
  clearTimeout(retryTimer);
  retryTimer = 0;
  retryInMs = 0;
  if (backgrounded()) return;
  retryInMs = retryMs;
  retryMs = Math.min(retryMs * 2, LAST_RETRY_MS);
  retryTimer = setTimeout(connect, retryInMs);
}

/**
 * A NEW REASON TO TRY — the network back, or the person back at the tab — so the ladder starts over AND the
 * dial happens now rather than when the old delay was due. A dial already in flight is left alone: two
 * sockets to one channel would look like two browsers to the app's own server.
 */
function wake() {
  if (channel === "no-token" || channel === "over") return;
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
  retryMs = FIRST_RETRY_MS;
  connect();
}

document.addEventListener("visibilitychange", () => {
  if (!backgrounded()) wake();
});
globalThis.addEventListener("online", wake);

// LAST, and it has to be: `connect` reads the state declared above it, and a `const` read before its own
// line has executed is a temporal-dead-zone throw rather than a page that merely failed to dial.
connect();
