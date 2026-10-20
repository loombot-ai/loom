// The BROWSER half of the board example. Its comments are the point: this file is what an agent copies
// when it is asked to build an app, so what it says about the split matters as much as what it does.
//
// THE SPLIT, from the page's side:
//
//   * every click sends an EVENT and nothing else — the page never decides anything it renders;
//   * a click the rules can answer comes back in about a millisecond over the same socket: a placed stone,
//     or a "refused" with a reason (taken square, out of turn, finished game);
//   * the ONE thing that needs judgement — which square the opponent plays — comes back when the agent has
//     answered, which is seconds, because a model answers at a turn boundary. So the page says "thinking…"
//     instead of pretending otherwise.
//
// TWO EVENTS PER HUMAN MOVE, and the reason is in rules.ts: a rule returns either a state change or a
// decision, never both. So `play` commits the stone mechanically (instant, always) and `opponent` is the
// separate question the agent is woken for. One extra frame on an open socket costs microseconds; doing it
// in one event would mean the human's own stone waited on a model.
//
// What this file must NOT do: decide legality itself. Not because it could not — a taken square is obvious
// — but because there would then be two copies of the rule, and the day they disagree the page draws a
// board the channel refuses. One owner per rule, and the owner is rules.ts, because it is also the thing
// whose state the channel server persists (channel-state.json).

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

/**
 * How many times in a row the agent has answered with an illegal move.
 *
 * Re-asking is the PAGE's business, not a game rule: the rules cannot pick a square, so there is nothing
 * mechanical to fall back on, and an unbounded retry loop would spend a turn boundary per attempt for as
 * long as a confused model kept it up. Two silent retries, then a button — which is honest about who is
 * stuck.
 */
let rejected = 0;
const RETRIES = 2;

// ── draw ─────────────────────────────────────────────────────────────────────────────────────────────
// One renderer, fed ONLY by the "state" action. A click draws nothing: the board on screen is always the
// board the rules hold, which is what makes an illegal position impossible to render — including one the
// agent proposed, since an illegal `move` reaches this page before the rules refuse it and must not be
// drawn on the way past.
function draw(s) {
  const board = el("board");
  // ONE NUMBER, and the CSS owns the geometry: the board is --n equal columns, each cell is square by
  // `aspect-ratio`, and how wide the board may be is the page's business. This set grid-template-columns
  // itself, to `repeat(n, auto)`, which is how a fixed 4rem cell stayed 4rem at 15 columns and ran off
  // the page (see the note in index.html).
  board.style.setProperty("--n", String(s.size));
  if (board.children.length !== s.cells.length) {
    board.textContent = "";
    for (let i = 0; i < s.cells.length; i++) {
      const b = document.createElement("button");
      // The square's NAME is what the rules and the agent both speak: B2, not index 4.
      b.dataset.square = String.fromCharCode(65 + (i % s.size)) +
        String(Math.floor(i / s.size) + 1);
      b.onclick = () => play(b.dataset.square);
      board.appendChild(b);
    }
  }
  for (let i = 0; i < s.cells.length; i++) {
    const b = board.children[i];
    b.textContent = s.cells[i] ?? "";
    b.disabled = Boolean(s.cells[i] || s.over || s.turn !== s.human);
  }
  el("asked").textContent = s.asked ? "the agent has been asked " + s.asked + "\u00d7" : "";
  el("verdict").textContent = s.over
    ? (s.over === "draw" ? "a draw" : s.over === s.human ? "you win" : "the agent wins")
    : s.turn === s.human
    ? "your move"
    : "thinking\u2026";
}

// ── clicks: send an event, render nothing ────────────────────────────────────────────────────────────
function play(square) {
  rejected = 0;
  el("note").textContent = "";
  send("play", { square });
}

el("new").onclick = () => {
  rejected = 0;
  el("note").textContent = "";
  send("new");
};

// The agent takes X and opens; the "state" handler below asks it for that first move.
el("new-agent").onclick = () => {
  rejected = 0;
  el("note").textContent = "";
  send("new", { human: "O" });
};

// QUIT: the rules end the app (`close` in rules.ts). What follows is the player_left handler below.
el("quit").onclick = () => send("quit");

/**
 * Ask the agent for its move. THE ONE DECISION in this app.
 *
 * Sent by the page rather than by the rules, because `rules.ts` answers events and does not originate
 * them — and the guard against asking when it is not the agent's move lives THERE, so this can be a plain
 * send without a second copy of the rule.
 */
function askOpponent() {
  send("opponent");
}

// ── actions from the channel ─────────────────────────────────────────────────────────────────────────
ws.onmessage = (ev) => {
  const { action, data = {} } = JSON.parse(ev.data);
  switch (action) {
    // Mechanical, and the only thing that ever draws the board. A change the app pushes is APPLIED AT
    // ONCE, and nothing this page is in the middle of doing refuses it (SKILL.md, the page contract, rule
    // 6: a page's state never gates another page's action, or the agent's). A page that holds something it
    // would lose — the file viewer's unsaved buffer — keeps it, says a change is waiting, and draws the
    // change when the person is done; an app with nothing unsaved has nothing to keep.
    case "state":
      draw(data);
      // The position is committed, so NOW there is something to ask about. This is the second half of the
      // two-event sequence, and the rules refuse it if it is not actually the opponent's move.
      if (!data.over && data.turn !== data.human) askOpponent();
      return;

    // Mechanical too: the rules refused, with a reason, before any model was involved. If this ever feels
    // slow, something has been moved out of rules.ts that belongs in it.
    case "refused":
      draw(data);
      el("note").textContent = data.reason ?? "refused";
      return;

    // The agent answered with a move that is not legal. The position is unchanged, so asking again is
    // safe — but bounded, because each ask is a turn boundary and a model that cannot find a legal square
    // would otherwise be asked for ever.
    case "illegal":
      draw(data);
      rejected++;
      el("note").textContent = "the agent tried " + (data.square ?? "?") + ": " + data.reason +
        (rejected > RETRIES
          ? " — click a square to carry on, or start a new game"
          : " — asking again");
      if (rejected <= RETRIES) askOpponent();
      return;

    // The agent's move landed. "state" follows it (rules.action returns one), so this only says what was
    // played — the board redraws itself.
    case "played":
      rejected = 0;
      el("note").textContent = "";
      return;

    // THE CHANNEL IS DOWN, and this page is where the person finds out. The strip that leads here draws
    // ONE dot with two states — the app's channel is up, or it is not, orange when it is not — and it
    // stops there. THIS is where the person actually is, so the page says the same thing and stops
    // pretending to be interactive. `player_left` arrives here because the app ENDED: the Quit button
    // (rules.ts `close`), or the agent's stopWorker; either way the server sends it before the close.
    case "player_left":
      document.body.classList.add("dead");
      el("note").textContent = "the app's channel is down (" + (data.reason ?? "unmounted") +
        "). Nothing is listening; reload once it is running again.";
      return;

    case "error":
      el("note").textContent = data.reason ?? "error";
      return;
  }
};

// The socket closing WITHOUT a player_left first means loomd went away (or the last viewer left and it
// tidied up). THE SAME STATE AND THE SAME WORDS, a different cause: the strip has one dot for both,
// because what the person needs from either is one answer — nothing is answering here.
ws.onclose = () => {
  if (document.body.classList.contains("dead")) return;
  document.body.classList.add("dead");
  el("note").textContent = "the app's channel is down. Reload when loom is back.";
};

// A reloaded page must not have to be told the position by a model: `hello` is mechanical, so this costs
// one round trip over a socket that is already open. loomd sends nothing on connect — it holds no app
// state and stopped pretending to in 2026-09-22 — so the page is what starts the conversation.
ws.onopen = () => send("hello");
