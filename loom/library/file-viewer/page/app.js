// The viewer page: VIEW a file, EDIT it in place, SAVE it back — and a socket to the MCP server that owns
// the file.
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
// gates the agent's `show` or another page, so a `show` that lands while the human is typing here is
// ANNOUNCED and kept, and drawn when the buffer is resolved (SKILL.md, the page contract, rule 6).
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
 * A `show` THAT COULD NOT BE DRAWN YET, because the human is editing here. The server pushes a show for
 * every file it puts on the page, and one that arrives while this buffer is not empty is KEPT here and
 * drawn the moment the buffer is resolved — the Save button landing, or Cancel discarding it. ONE frame,
 * the latest, for the reason `served` exists in `viewer_mcp.ts`: the agent's last word on a file is the one
 * that counts. Only ever a file OTHER than this one — a show of the file already open and unsaved is not a
 * change to apply over the human's text, it is the file they are already looking at.
 */
let pending = null;
/** The save in flight: its id, the text it carried, and whether it was the Save BUTTON (back to view). */
let inflight = null;
/** Request ids this page sent, so a broadcast answer to ANOTHER tab is not taken as ours. */
const mine = new Set();
let seq = 0;
const nextId = () => {
  const id = "p" + Date.now().toString(36) + "-" + ++seq;
  mine.add(id);
  return id;
};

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

// ── the socket ──────────────────────────────────────────────────────────────────────────────────────

let ws = null;
/**
 * THIS PAGE'S NAME, once per load, on every frame. loomd relays a browser's frames with no identity, and the
 * server keeps unsaved-ness PER PAGE (viewer_mcp.ts `dirtyPages`): one flag for all pages was cleared by
 * any new tab's `ready`, so a Close from that tab went through over another tab's edits.
 */
const PAGE_ID = "pg-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
const sendEvent = (event, data) => {
  if (ws.readyState !== WebSocket.OPEN) {
    say("not connected to the viewer's server — nothing was sent", "bad");
    return false;
  }
  ws.send(JSON.stringify({ event, data: { ...data, page: PAGE_ID } }));
  return true;
};
/**
 * RECONNECT. A page that marked itself dead and STAYED dead was the bug reported 2026-09-30: the app says
 * farewell when it goes (`player_left`, channel.ts) and dials straight back in when it is re-registered,
 * but nothing ever brought THIS page back — a gray panel in front of a live app until somebody reloaded
 * the tab, and a re-registration that keeps the same version does not reload the frame either (loomd
 * reloads only on a version MOVE). Reconnecting is where the two halves meet again, and the app re-sends
 * the file on every `ready`, so the view is restored by the server's own show rather than by this page
 * guessing. Unsaved edits survive it: the `show` handler refuses to redraw over a dirty page.
 */
// Page contract (SKILL.md): scheme+host from the page, never location.origin; token spliced in by loomd.
const WS_URL = (location.protocol === "https:" ? "wss://" : "ws://") + location.host + here +
  "/ws?cred=" + encodeURIComponent((globalThis.loomApp && globalThis.loomApp.token) || "");
const RETRY_MAX_MS = 15000;
let retryMs = 1000;
let retryTimer = 0;
function connect() {
  clearTimeout(retryTimer);
  ws = new WebSocket(WS_URL);
  ws.onopen = () => {
    retryMs = 1000;
    body.classList.remove("dead");
    sendEvent("ready", { id: nextId() });
  };
  ws.onmessage = onMessage;
  ws.onclose = () => {
    body.classList.add("dead");
    say(
      "the connection to the viewer's server closed — saving is not possible until it is back",
      "bad",
    );
    // NOT WHILE THE TAB IS HIDDEN: a background page is not worth an attempt a second, and the
    // `visibilitychange` below reconnects the moment the person comes back to it.
    if (!document.hidden) {
      retryTimer = setTimeout(connect, retryMs = Math.min(retryMs * 2, RETRY_MAX_MS));
    }
  };
}
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && (!ws || ws.readyState !== WebSocket.OPEN)) connect();
});

const onMessage = (ev) => {
  const msg = JSON.parse(ev.data);
  const d = msg.data || {};
  const ours = d.id != null && mine.has(d.id);
  if (msg.action === "show") {
    // NEVER OVER UNSAVED WORK — AND NEVER REFUSED FOR IT EITHER. A `show` reaches every page (which file is
    // on show is this app's one thing), another tab's `ready`/`reload` is broadcast to all of them, and an
    // agent's `show` is the same frame. What such a frame may NOT do is replace text this page has not
    // saved, so the buffer stays and the page SAYS what is waiting. That is the whole of the old refusal's
    // job, done on the side that holds the text (SKILL.md, the page contract, rule 6): the server no longer
    // turns the agent away, and no page turns another page away.
    if (dirty && !ours) {
      // A DIFFERENT FILE IS A CHANGE TO APPLY LATER; the same one is what is already on screen, with the
      // human's edits in it — its frame carries the DISK text, so applying that would drop their work.
      pending = d.path && cur && d.path !== cur.path ? d : null;
      say(
        pending
          ? "the agent showed " + (d.display || "another file") +
            " — your unsaved edits here are kept; it opens when you are done with them"
          : "another page reloaded " + (d.display || "the file") +
            "; your unsaved edits here are kept",
        "warn",
      );
      return;
    }
    return void draw(d).catch((e) => fail("could not draw", e));
  }
  if (msg.action === "goto") {
    if (ed && cur && d.path === cur.path && d.line) ed.goto(d.line);
    return;
  }
  if (msg.action === "goto_anchor") {
    // A `#fragment` IN THE FILE ON SHOW (t20261009-201706-c56d). The SERVER checked the id — the headings
    // of the rendering carry the ids render.ts minted, and it is the one place that knows them — and this
    // is the scroll. The answer goes to the page that asked (`ours`): which file is on show is the app's
    // one thing and every page gets that, but where in it somebody is looking is that page's own, so a
    // second tab showing this file keeps its place instead of jumping under its reader.
    if (!ours || !cur || d.path !== cur.path) return;
    return jumpTo(d.anchor);
  }
  if (msg.action === "children") {
    // ONE LEVEL, decided and read by the server (viewer_mcp.ts `expand`): which folders are in it, and
    // whether this click may open one, were both settled there. This page only puts the nodes where the
    // node they were asked for is.
    if (!ours) return;
    return openTree(d);
  }
  if (msg.action === "saved") return saved(d, ours);
  if (msg.action === "save_refused") {
    if (!ours) return;
    const leave = inflight ? inflight.leave : false;
    inflight = null;
    say("not saved", "bad");
    if (d.conflict) {
      // THE CONFLICT IS OFFERED, NEVER DECIDED: reload loses the edits here, overwrite loses the change
      // on disk, and which to lose is the human's call.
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
  // A CLEAN page's Close used to be refused back here (`close_refused`) because ANOTHER page held unsaved
  // edits, and the question was asked on this page. BOTH ARE GONE (2026-10-20): the server does not refuse
  // the close, and a page's state never gates another page's action (SKILL.md, the page contract, rule 6).
  if (msg.action === "error") {
    if (d.id != null && !ours) return;
    say(d.reason || "error", "bad");
    return;
  }
  // `app_replaced` (loomd swapped this app's bytes) IS DELIBERATELY NOT ANSWERED HERE. What it carried
  // was loomd's own count of registrations; the show frame describing the swap follows on the same socket.
  if (msg.action === "player_left") {
    body.classList.add("dead");
    say(
      "the viewer's server stopped: " + (d.reason || "no reason given") + " — reconnecting",
      "bad",
    );
  }
};

// LAST, because `connect` hands the socket `onMessage` — a `const` above it in this module — and calling
// it earlier is a temporal-dead-zone throw rather than a missing handler.
connect();

// ── drawing a file ──────────────────────────────────────────────────────────────────────────────────

// ── the tree ─────────────────────────────────────────────────────────────────────────────────────────
//
// THE WORKSPACE, AS THE SERVER DREW IT: one level, every folder collapsed, and a click sends back the path
// the node was DRAWN with (`data-path` — the server's own realpath) so the server can open ONE level of it
// (`children`) or answer with a sentence (`note`). This page never reads a directory and never works out a
// path: which folders exist, whether a click may open one, and how much of one is listed are all decided
// on the server (files.ts `listTree`, `renderedDir`). An empty node is not a thing this page can draw.

/** ONE NODE. A folder is a row that opens; a file is the end of the branch. */
function treeItem(n) {
  const li = document.createElement("li");
  li.setAttribute("data-path", n.path);
  if (n.dir) {
    li.setAttribute("data-dir", "1");
    li.textContent = n.name + "/";
  } else li.textContent = n.name;
  return li;
}
/** A SENTENCE WHERE THE CHILDREN WOULD BE: a folder past its bound is never an empty node. */
function treeNote(text) {
  const p = document.createElement("p");
  p.className = "note";
  p.textContent = text;
  return p;
}
/** THE WHOLE TREE, from a `show` frame. No tree at all = nothing has drawn one, and the column goes. */
function drawTree(t) {
  const box = el("tree");
  box.classList.toggle("on", !!t);
  box.textContent = "";
  if (!t) return;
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
async function draw(d) {
  // WHAT WAS WAITING IS NOT WAITING ANY MORE: this draw is it, or something newer (an agent's later show,
  // a reload this page asked for).
  pending = null;
  if (!d || d.kind === "empty") {
    cur = null;
    drawTree(null);
    return;
  }
  cur = d;
  drawTree(d.tree || null);
  el("path").textContent = d.display;
  el("path").title = d.path;
  hideBar();
  // WHO PUT IT THERE, and only for a CLICK ON A LINK in the file that was on show (by: link): the human's
  // own navigation, which has just replaced the file under them. An agent `show` says NOTHING -- the file
  // is the whole message, and the sentence was a row of the header (Xiaohu, 2026-10-15, phone screenshot:
  // "为什么有个 shown by the agent？删掉"; measured the same day, it took the 390x844 header from
  // 113.16px to 136.44px). `say("")` leaves the span empty, and `#meta > span:empty { display: none }`
  // (index.html) is what keeps an empty span from taking a row.
  say(d.by === "link" ? "opened from a link" : "");
  // TRUNCATION IS SAID OUT LOUD: the server wrote the sentence, and the page prints it verbatim.
  notice.textContent = d.truncated ? "truncated: " + d.truncated.note : "";
  notice.classList[d.truncated ? "add" : "remove"]("on");
  // Read-only says nothing: no Edit button is enough (2026-10-01). Too big / not UTF-8 still say why.
  el("noedit").textContent = d.readonly ? "" : d.noEdit || "";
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
  if (cur) sendEvent("dirty", { path: cur.path, dirty });
}

function paint() {
  body.classList.toggle("dirty", dirty);
  el("mark").textContent = dirty ? "●" : "";
  el("mark").title = dirty ? "unsaved changes" : "";
  const name = cur ? cur.path.slice(cur.path.lastIndexOf("/") + 1) : "";
  document.title = APP + (name ? " • " + name + (dirty ? "*" : "") : "");
}

/** `leave` is the Save BUTTON: when the write lands, go back to view mode. Cmd/Ctrl-S stays. */
function save(force, leave) {
  if (!cur || !cur.editable || mode !== "edit") return;
  if (inflight) return say("a save is already on its way");
  const text = ed.text();
  const id = nextId();
  const sent = sendEvent("save", {
    id,
    path: cur.path,
    text,
    base: cur.hash,
    force: force === true,
    done: leave === true,
  });
  if (!sent) return;
  inflight = { id, text, leave: leave === true };
  say(force ? "overwriting…" : "saving…");
}

function saved(d, ours) {
  if (!ours || !inflight || inflight.id !== d.id) return;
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
  sendEvent("dirty", { path: cur.path, dirty });
  if (!dirty) dropDraft();
  el("facts").textContent = factsOf(code.langName(cur.path), kib(d.bytes), d.lines + " lines");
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
      (pending && !opens
        ? "; " + (pending.display || "a file") + " from the agent is still waiting"
        : ""),
    "ok",
  );
  // AND THE BUFFER IS RESOLVED: the Save button landed, the page is back in view mode with nothing
  // unsaved, so what the agent showed while the human was typing opens. NOT from a Cmd/Ctrl-S — that is
  // still an edit, and taking the file out from under it is the interruption this page exists to avoid.
  if (opens) openPending();
}

/** Cancel: nothing to lose, leave; unsaved changes, ASK — inline, and never discard in silence. */
function cancel() {
  if (mode !== "edit") return;
  if (!dirty) {
    hideBar();
    leaveEdit();
    // NOTHING TO LOSE, SO NOTHING IS ASKED — and leaving edit mode is the human being done, so a file the
    // agent showed while they were typing opens here too (`openPending` writes its own sentence).
    if (pending) return openPending();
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
      // The buffer is gone, so what arrived while it was here is drawn: the human chose to discard the
      // edits, not to be kept away from the file the agent showed.
      openPending();
    }],
    ["Keep editing", "go back to the text", hideBar],
  ]);
}

function reloadFromDisk() {
  if (!cur) return;
  dropDraft();
  dirty = false;
  sendEvent("reload", { id: nextId() });
}

/**
 * DRAW WHAT WAS WAITING. Called only where this page's buffer is RESOLVED — the Save button landed (back in
 * view mode, nothing unsaved) or Cancel discarded the edits — because that IS "the human's pace": the file
 * the agent showed is not put on screen while they are in the middle of something, and it is not thrown
 * away either. Anything else keeps it waiting: a Ctrl-S (which stays in edit mode), or typing back to the
 * saved text.
 */
function openPending() {
  const d = pending;
  pending = null;
  if (d) draw(d).catch((e) => fail("could not draw", e));
}

/**
 * The Refresh button: read this file from disk again. A CLEAN page has nothing to lose, so it is the same
 * `reload` a refused save offers. A DIRTY one is the human's own unsaved text — `reloadFromDisk` calls
 * `dropDraft()` — so it is the question that path asks, never a silent discard. (The button is drawn only
 * in view mode, where this page is clean by construction: `changed` marks dirty in edit mode alone, and
 * every way back to view is clean. The branch stays because it is the RULE, not because it fires today.)
 */
function refreshFromDisk() {
  if (!cur || cur.editable !== true) return;
  if (!dirty) return reloadFromDisk();
  askBar("reload from disk and lose your unsaved edits?", [
    ["Reload from disk", "discard my edits here", () => {
      hideBar();
      reloadFromDisk();
    }],
    ["Keep editing", "go back to the text", hideBar],
  ]);
}

el("refresh").onclick = () => refreshFromDisk();
el("edit").onclick = () => enterEdit();
el("save").onclick = () => save(false, true);
el("cancel").onclick = () => cancel();
el("close").onclick = () => closeViewer();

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
  if (sendEvent("close", { id: nextId() })) say("closing the viewer…");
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
  // A FOLDER IN THE TREE, first: it is not inside #view, so it can never be a markdown link, and a click
  // sends back the path the node was DRAWN with and nothing else (viewer_mcp.ts `expand`).
  const li = e.target && e.target.closest ? e.target.closest("li[data-dir]") : null;
  if (li) {
    if (li.classList.contains("open")) {
      li.classList.remove("open");
      return;
    }
    li.classList.add("open");
    // ALREADY READ: the node keeps its children or its sentence, and re-opening it costs no socket.
    if (li.getAttribute("data-loaded")) return;
    if (!sendEvent("expand", { id: nextId(), path: li.getAttribute("data-path") })) {
      li.classList.remove("open");
    }
    return;
  }
  const a = e.target && e.target.closest ? e.target.closest("a[data-href]") : null;
  if (!a) return;
  e.preventDefault();
  const href = a.getAttribute("data-href") || "";
  if (!href) {
    return say("that link is not a url this viewer may open — nothing was sent", "bad");
  }
  if (sendEvent("open", { id: nextId(), href })) say("opening " + href + "…");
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
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ event: "gone", data: { page: PAGE_ID } }));
  }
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
