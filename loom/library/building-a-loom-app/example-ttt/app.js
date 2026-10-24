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

// THE ENDPOINT, and this is the whole of the page's half of the app contract (SKILL.md, "The page contract").
//
//   * the ADDRESS comes from the page: location.pathname IS this app's address, and its data is one POST
//     under it. Never location.origin — that is the one fact a frame with an OPAQUE origin cannot give you
//     (it reads "null", and a URL built from it throws before anything is sent). pathname is a fact of this
//     page's own URL, it survives that, and it needs no port, no session id and no app name: a publisher
//     that serves these bytes elsewhere supplies the page's address rather than the app spelling a host.
//   * the CREDENTIAL is the SESSION COOKIE, which the browser sends by itself because the page is served
//     from the address it asks. Nothing is spliced into these bytes for it, so there is nothing to read out
//     of them and nothing to keep.
//   * NOTHING IS PUSHED AT A PAGE. Every frame this page draws is the ANSWER to a request it made, and a
//     change the app has — a publish, or the agent's decision folded into state — arrives as ONE
//     `loom/app-changed` message from the panel, after which the page READS. That is the whole transport:
//     one request, one frame back.
const ENDPOINT = location.pathname.replace(/\/+$/, "") + "/__event";

const el = (id) => document.getElementById(id);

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

// QUIT: the rules end the app (`close` in rules.ts) — the server stops for good, and what a page finds
// after that is a request nobody answers (see `dead` below).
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

// ── the answers ───────────────────────────────────────────────────────────────────────────────────────
// Nothing arrives here that this page did not ask for: every frame is the answer to a request this page
// made, so this is `handle(what came back)` rather than a listener on a channel.
function handle(action, data = {}) {
  switch (action) {
    // Mechanical, and the only thing that ever draws the board. It also UNDOES the dead state below: an app
    // that answers again is alive again, and a successful read is all it takes to say so.
    case "state":
      draw(data);
      document.body.classList.remove("dead");
      // The position is committed, so NOW there is something to ask about. This is the second half of the
      // two-event sequence, and the rules refuse it if it is not actually the opponent's move.
      if (!data.over && data.turn !== data.human) askOpponent();
      return;

    // The app TOOK the event and has nothing to add yet: "opponent" is with the agent and its move comes
    // back later, as a change this page is told about (see the listener below).
    case "ack":
      return;

    // Mechanical too: the rules refused, with a reason, before any model was involved. If this ever feels
    // slow, something has been moved out of rules.ts that belongs in it.
    case "refused":
      draw(data);
      el("note").textContent = data.reason ?? "refused";
      return;

    // The agent answered with a move that is not legal. The position is unchanged, so asking again is safe
    // — but bounded, because each ask is a turn boundary and a model that cannot find a legal square would
    // otherwise be asked for ever.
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

    case "error":
      el("note").textContent = data.reason ?? "error";
      return;
  }
}

/**
 * Ask the app something and get the frame to draw back — the ONE way this page talks to it.
 *
 * A request that cannot be answered is not a lost move: the fetch REJECTS with a sentence and the person
 * reading the page sees it. THE CHANNEL IS DOWN is the page's one failure state, and the strip that leads
 * here draws the same fact as one orange dot — this is where the person actually is, so the page says it
 * and stops pretending to be interactive.
 */
async function ask(event, data = {}) {
  const res = await fetch(ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ event, data }),
  });
  if (!res.ok) throw new Error("the app is not answering (" + res.status + ")");
  return await res.json();
}

/** A click, or a reload: ask, and draw the answer. */
function send(event, data = {}) {
  ask(event, data).then((frame) => handle(frame.action, frame.data)).catch(dead);
}

function dead(err) {
  document.body.classList.add("dead");
  el("note").textContent = "the app's channel is down (" + String(err?.message ?? err) +
    "). Reload once it is running again.";
}

// A CHANGE THE APP HAS — a publish, or the agent's move folded into state — is not pushed at a page. The
// panel posts ONE `loom/app-changed` message into this document and the page READS; it carries no data,
// because the page knows what it is showing.
document.addEventListener("loom/app-changed", () => send("hello"));

// A reloaded page must not have to be told the position by a model: `hello` is mechanical, so this is one
// round trip. loomd sends nothing on its own — it holds no app state, and has stopped pretending to.
send("hello");
