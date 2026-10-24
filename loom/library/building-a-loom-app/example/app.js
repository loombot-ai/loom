// The BROWSER half of the example app. Its comments are the point: this file is what an agent copies
// when it is asked to build an app, so what it says about the split matters as much as what it does.
//
// THE SPLIT, from the page's side:
//
//   * every click sends an EVENT and nothing else — the page never decides anything it renders;
//   * events the app's rules.ts can answer come back in about a millisecond, in the answer to the very
//     request that asked;
//   * the ONE event that needs judgement ("raise the limit") comes back when the agent has answered,
//     which is seconds, because a model answers at a turn boundary. Say so in the UI rather than
//     pretending otherwise — "asking the agent…" is the honest spinner. What the answer looks like
//     when it lands is the one rule this file states about decisions, and it states it once, at the
//     switch below.
//
// What this file must NOT do: enforce the limit itself. Not because it could not, but because there
// would then be two copies of the rule — one here and one in rules.ts — and the day they disagree the
// page shows a number the channel refuses. One owner per rule, and the owner is rules.ts because it is
// also the thing whose state the channel server persists (channel-state.json — state.json is loomd's
// board file, and two writers on it corrupt each other silently).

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

// ── draw ─────────────────────────────────────────────────────────────────────────────────────────────
// One renderer, fed by the "state" action and by one fact of its own: whether an ask of ours is out
// (`pending`, below). The buttons decide nothing — a click that drew its own result would be a second
// copy of the rules, and it would be wrong the first time one is refused; what a click may say is what
// it is WAITING for, and `draw` owns the line from the first read onwards.
let pending = false;

function draw(s) {
  el("count").textContent = String(s.count);
  el("limit").textContent = "limit " + s.limit +
    (s.raises ? " (raised " + s.raises + "\u00d7 by the agent)" : "");
  // THE VERDICT LINE, drawn like every other fact: from the state's `verdict` field, which the rules
  // keep when the agent's decision is folded (rules.ts). While one of OUR asks is still out, the
  // spinner wins — no read has answered it yet. The read that carries a verdict IS the answer: it
  // names the outcome and ends the wait. (A SECOND ask can be ended early by the PREVIOUS ask's
  // verdict still in the state; the page then shows the last settled answer, which is the state that
  // is true, until the new one lands. The ask itself cannot live in the rules' state — a decision and
  // a state change are exclusive, `event` returns one or the other — so this is the page's own fact.)
  el("verdict").textContent = pending && !s.verdict
    ? "asking the agent\u2026"
    : s.verdict === "granted"
    ? "granted \u2014 the limit is " + s.limit
    : s.verdict === "denied"
    ? "denied \u2014 the limit stays " + s.limit
    : "";
  if (s.verdict) pending = false;
}

// ── clicks: send an event, render nothing ────────────────────────────────────────────────────────────
el("up").onclick = () => send("bump", { by: 1 });
el("down").onclick = () => send("bump", { by: -1 });
el("reset").onclick = () => send("reset");

el("ask").onclick = () => {
  // THE ONE DECISION. It reaches the agent as an MCP notification — one that names the app's own tool
  // as the way to answer — and is answered at a turn boundary, so the page says it is waiting, here so
  // the person sees it at once and from every read until the answer lands. Nothing else in this app
  // costs a model call.
  pending = true;
  el("verdict").textContent = "asking the agent\u2026";
  send("raise", { to: Number(el("to").value), why: el("why").value });
};

// ── the answers ───────────────────────────────────────────────────────────────────────────────────────
// Nothing arrives here that this page did not ask for, so this is `handle(what came back)`, not a listener.
function handle(action, data = {}) {
  switch (action) {
    // Mechanical, and the only thing that ever draws the numbers. The buttons do not touch it: a click that
    // drew its own result would be a second copy of the rules, and it would be wrong the first time one is
    // refused. It also UNDOES the dead state below — an app that answers again is alive again, and nothing
    // but a successful read is needed to say so.
    case "state":
      // THE STATE IS ALSO THE ANSWER TO "WHAT DID THE AGENT DECIDE", so the verdict line is drawn from it
      // like everything else (see `draw`). A page left saying "asking the agent…" after the agent has
      // answered is that trap in its smallest form, and a line the click may write but no read may redraw
      // is how it happens — the click's spinner is the one thing on this page that is not state, and the
      // next read owns replacing it.
      draw(data);
      el("note").textContent = "";
      document.body.classList.remove("dead");
      return;
    // The app TOOK the event and has nothing to add yet: "raise" is on its way to the agent, and the answer
    // comes back later as a change this page is told about (see the listener below). Say so rather than
    // pretending to know.
    case "ack":
      return;
    // Mechanical too: the rules refused, with a reason, before any model was involved. If this ever feels
    // slow, something has been moved out of rules.ts that belongs in it.
    case "refused":
      draw(data);
      el("note").textContent = data.reason ?? "refused";
      return;
    // AND NO CASE FOR THE DECISION ITSELF — this file used to carry `raise_granted` / `raise_denied` arms
    // that could not run, and the rule they got wrong is stated here once: A DECISION'S ANSWER REACHES A
    // PAGE AS STATE. The agent answers through the app's own `verdict` tool (rules.ts), the tool's fold is
    // adopted, persisted and broadcast, and a broadcast is one "the app changed" that makes every page
    // READ AGAIN — the action name on it is delivered to nobody, because no request is waiting on a frame
    // (app_mcp.ts, above `Handled`). So the decision arrives as the re-read's `state`, and the two dead
    // arms are one live reading of it, in `draw`.
    case "error":
      el("note").textContent = data.reason ?? "error";
      return;
  }
}

/**
 * Ask the app something and get the frame to draw back — the ONE way this page talks to it.
 *
 * A request that cannot be answered is not a lost click: the fetch REJECTS with a sentence, and a person
 * reading the page sees it. That is the whole of the error handling an app needs, and it is why the page
 * has no retry ladder of its own: a re-read is cheap and idempotent, and the next click or the next change
 * is what retries.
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

/** A click: ask, and draw the answer. */
function send(event, data = {}) {
  ask(event, data).then((frame) => handle(frame.action, frame.data)).catch(dead);
}

// THE CHANNEL IS DOWN, and this page is where the person finds out. The strip that leads here draws ONE dot
// with two states — the app's channel is up, or it is not, orange when it is not — and it stops there. THIS
// is where the person actually is, so the page says the same thing and stops pretending to be interactive.
// When the app ENDS (its own Quit, or the agent's stopWorker) there is nothing left to answer at all: the
// request fails, and the answer to "why" is the one thing loomd cannot give a page — so the sentence is
// about what a person can act on, which is a reload once the app is running again.
function dead(err) {
  document.body.classList.add("dead");
  el("note").textContent = "the app's channel is down (" + String(err?.message ?? err) +
    "). Reload once it is running again.";
}

// A CHANGE THE APP HAS — a publish, or the agent's decision folded into state — is not pushed at a page.
// The panel posts ONE `loom/app-changed` message into this document and the page READS. It is a document
// event rather than a callback so an app needs no code beyond this listener, and it carries no data: the
// page knows what it is showing.
document.addEventListener("loom/app-changed", () => send("hello"));

// A reloaded page must not have to be told what the state is by a model: `hello` is mechanical, so this is
// one round trip. loomd sends nothing on its own — it holds no app state, and has stopped pretending to.
send("hello");
