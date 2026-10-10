// The BROWSER half of the example app. Its comments are the point: this file is what an agent copies
// when it is asked to build an app, so what it says about the split matters as much as what it does.
//
// THE SPLIT, from the page's side:
//
//   * every click sends an EVENT and nothing else — the page never decides anything it renders;
//   * events the app's rules.ts can answer come back in about a millisecond, over the same socket;
//   * the ONE event that needs judgement ("raise the limit") comes back when the agent has answered,
//     which is seconds, because a model answers at a turn boundary. Say so in the UI rather than
//     pretending otherwise — "asking the agent…" is the honest spinner.
//
// What this file must NOT do: enforce the limit itself. Not because it could not, but because there
// would then be two copies of the rule — one here and one in rules.ts — and the day they disagree the
// page shows a number the channel refuses. One owner per rule, and the owner is rules.ts because it is
// also the thing whose state the channel server persists (channel-state.json — state.json is loomd's
// board file, and two writers on it corrupt each other silently).

// THE SOCKET, and this is the whole of the page's half of the app contract (SKILL.md, "The page contract").
//
//   * the SCHEME follows the page and the HOST comes from the page: location.protocol + location.host,
//     NEVER location.origin: that is the one fact a frame with an OPAQUE origin cannot give you (it reads
//     "null", and a URL built from it throws before anything is sent). protocol and host are facts of this
//     page's own URL, they survive that, and while loomd serves the page the page IS at loomd — so this same
//     line needs no port, no session id and no app name, and a publisher that serves these bytes elsewhere
//     supplies the page's address rather than the app spelling a host.
//   * the TOKEN is the PAGE's: loomd splices window.loomApp.token into every app page IT SERVES, and this
//     socket presents it as ?cred=. The session cookie is NOT what admits this socket — it is only ever
//     there while the page is same-origin, so a published page has none, which is the case this exists for.
//     Wrong or missing is a plain 401, before the upgrade.
//
// (?player=<credential> on the same path is the app's OWN SERVER. One socket, two ends, two credentials.)
const wsScheme = location.protocol === "https:" ? "wss://" : "ws://";
const wsPath = location.pathname.replace(/\/+$/, "") + "/ws";
// `globalThis` and `window` are the same object in a page; written this way because these files are
// linted as Deno modules, which have no `window`.
const pageToken = (globalThis.loomApp && globalThis.loomApp.token) || "";
const ws = new WebSocket(
  wsScheme + location.host + wsPath + "?cred=" + encodeURIComponent(pageToken),
);

const el = (id) => document.getElementById(id);
const send = (event, data = {}) => ws.send(JSON.stringify({ event, data }));

// ── draw ─────────────────────────────────────────────────────────────────────────────────────────────
// One renderer, fed only by the "state" action. The buttons do not touch it: a click that drew its own
// result would be a second copy of the rules, and it would be wrong the first time one is refused.
function draw(s) {
  el("count").textContent = String(s.count);
  el("limit").textContent = "limit " + s.limit +
    (s.raises ? " (raised " + s.raises + "\u00d7 by the agent)" : "");
}

// ── clicks: send an event, render nothing ────────────────────────────────────────────────────────────
el("up").onclick = () => send("bump", { by: 1 });
el("down").onclick = () => send("bump", { by: -1 });
el("reset").onclick = () => send("reset");

el("ask").onclick = () => {
  // THE ONE DECISION. It reaches the agent as an MCP notification and is answered at a turn boundary,
  // so the page says it is waiting. Nothing else in this app costs a model call.
  el("verdict").textContent = "asking the agent\u2026";
  send("raise", { to: Number(el("to").value), why: el("why").value });
};

// ── actions from the channel ─────────────────────────────────────────────────────────────────────────
ws.onmessage = (ev) => {
  const { action, data = {} } = JSON.parse(ev.data);
  switch (action) {
    // Mechanical, and the only thing that ever draws the numbers.
    case "state":
      draw(data);
      el("note").textContent = "";
      return;

    // Mechanical too: the rules refused, with a reason, before any model was involved. If this ever
    // feels slow, something has been moved out of rules.ts that belongs in it.
    case "refused":
      draw(data);
      el("note").textContent = data.reason ?? "refused";
      return;

    // The agent's decision. "state" follows it (rules.action returns one), so this only has to say what
    // was decided — the numbers redraw themselves.
    case "raise_granted":
      el("verdict").textContent = "granted: the limit is now " + data.limit;
      return;
    case "raise_denied":
      el("verdict").textContent = "declined: " + (data.reason ?? "no reason given");
      return;

    // THE PLAYER IS GONE — `stopWorker("tally")` on the agent's side, which closes the MCP server,
    // which sends this before it closes the socket. Handling it is not optional: without it the page
    // would keep rendering a live app whose buttons answer nothing, which is the same defect as a panel
    // polling a 401 for ever. Say it plainly and stop pretending to be interactive.
    case "player_left":
      document.body.classList.add("dead");
      el("note").textContent = "the agent closed this app (" + (data.reason ?? "unmounted") +
        "). Nothing is listening; reload once it is mounted again.";
      return;

    case "error":
      el("note").textContent = data.reason ?? "error";
      return;
  }
};

// The socket closing WITHOUT a player_left first means loomd went away (or the last viewer left and it
// tidied up). Same honesty, different cause.
ws.onclose = () => {
  if (document.body.classList.contains("dead")) return;
  document.body.classList.add("dead");
  el("note").textContent = "the channel closed. Reload when loom is back.";
};

// A reloaded page must not have to be told what the state is by a model: `hello` is mechanical, so this
// costs one round trip over a socket that is already open.
ws.onopen = () => send("hello");
