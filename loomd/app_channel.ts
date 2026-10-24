// The APP CHANNEL: who is connected to one app, and what loomd says about why they went.
//
// Split out of `loomd/serve.ts` with nothing changed. These four structures and the two functions over them
// are ONE thing — the bookkeeping behind `/a/<id>/app/<name>/ws` — and they are not the routes: the routes
// (`loomd/routes.ts`) relay frames and answer POSTs, while this file answers "is anyone looking" and "what
// do I tell the agent about the last one leaving". Either reads without the other, which is the test that it
// is a seam.
//
// **THE SENTENCE A DEPARTURE GETS IS LOOMD'S OWN, AND IT IS WRITTEN BESIDE THE NOTE IT EXPLAINS**, which is
// the pairing that matters: no word a page sends can reach it -- there is no word (2026-10-20, card
// t20261020-165357-4d8c: the code-to-sentence table went, with the one code in it). Whoever adds a second
// sentence reads the reasoning in the same screenful as the case, which is where a table used to be, and
// nothing from behind a session cookie is repeated because nothing a page sends is read.
//
// Module-scoped, as it was in serve.ts: one server per process (see `appPeers`).

/**
 * Open sockets per app, so one participant's frame reaches every other view of that app.
 *
 * Module-scoped rather than per-server because `serveRegistry` is called once per process; a second server
 * in one process would share it, which no caller does and a test would catch.
 */
export const appPeers = new Map<string, Set<WebSocket>>();

/**
 * Which sockets are BROWSERS rather than the player's channel.
 *
 * A `WeakSet` so a closed socket needs no cleanup: the only question ever asked of it is "is this one a
 * browser", and a socket nobody holds is a socket nobody will ask about.
 */
export const browsers = new WeakSet<WebSocket>();

/**
 * WHEN THE PANEL SAID IT WAS LEAVING -- for the few hundred milliseconds between that and the socket
 * actually closing. Keyed the same way `appPeers` is, and the value is only the TIME: the sentence is
 * loomd's, there is one of them, and there is nothing else to carry.
 *
 * **A SOCKET CLOSE CANNOT NAME A CAUSE.** A tab switch, a closed page, a reload and a crashed renderer all
 * arrive here as the same event, and the owning agent is told "nobody is looking" with no way to tell which.
 * The PANEL knows one of those cases and only one: when it swaps the iframe for another app, it is doing
 * that on purpose. So it POSTs `/a/<id>/app/<name>/leaving` and WAITS for the answer before assigning the
 * new `src` -- an awaited round trip on loopback, so the note is here BEFORE the socket the note is about
 * closes, which a fire-and-forget beacon could not promise.
 *
 * **THE PAGE SENDS NO CAUSE, SO NOTHING IT WRITES CAN BE READ.** There is one cause (`PANEL_LEFT`, below)
 * and loomd is where it is written; the route does not read the body at all. It used to be a CODE the page
 * sent and this file looked up -- a vocabulary, an acceptance branch and a 400 for every other spelling,
 * with no second sentence for any of it to choose between.
 *
 * THE RESIDUAL IMPRECISION, stated rather than hidden: the note is per APP, not per socket, because loomd
 * has no per-tab identity (one cookie serves every tab of one browser). With two tabs on one app, a switch
 * in one can label the OTHER tab's departure if it happens inside the freshness window. Bounded by
 * `LEAVING_FRESH_MS` and by deleting the note the moment it is used.
 */
export const appLeaving = new Map<string, number>();
/**
 * loomd's own sentence for the one cause a page can have -- and there being ONE is why this is a constant
 * rather than a table a code is looked up in.
 *
 * THE PANEL FOLDING is the only case that can be claimed: `foldApp` in `web.ts` keeps the frame and its
 * socket (it deliberately keeps the src), and a frame dropped because the app was UNMOUNTED has no live
 * player to tell. A closed tab, a reload, a navigation away and a crash all announce nothing, which is why
 * the fallback exists and why it says what loomd saw rather than what it supposes.
 *
 * A SECOND SENTENCE WOULD BE A SECOND CASE, and this is where it goes -- beside the route that files the
 * note and the window that bounds it -- rather than a word back on the wire.
 */
const PANEL_LEFT = "the panel switched to another app";
/**
 * How long a note stays usable. A panel swap closes the old frame within a few milliseconds of the POST
 * returning; seconds of slack would only widen the window in which a note can label the wrong departure.
 */
const LEAVING_FRESH_MS = 3_000;

/** loomd's words for why the last browser went: `PANEL_LEFT` if the panel said so and the note is fresh,
 * else what loomd itself observed and nothing more. CONSUMED -- a note explains one departure. */
export function leavingReason(key: string): string {
  const at = appLeaving.get(key);
  appLeaving.delete(key);
  if (at !== undefined && Date.now() - at <= LEAVING_FRESH_MS) return PANEL_LEFT;
  return "no viewers left";
}

/**
 * Who is on one app channel right now: whether its PLAYER is connected, and how many browsers are.
 *
 * Read off the same two structures the broadcast uses, rather than counted into a third: a tab that said
 * "player connected" while the broadcast had nobody to send to would be the panel-re-reading-a-401 defect in
 * a new costume — a UI that looks alive because it is reporting its own bookkeeping instead of the thing.
 *
 * OPEN sockets only. A socket that is CLOSING is one whose frames nobody will act on, and counting it is
 * how a player that has already gone keeps a tab looking normal for the seconds that matter most.
 */
export function appPresence(key: string): { player: boolean; viewers: number } {
  let player = false;
  let viewers = 0;
  for (const p of appPeers.get(key) ?? []) {
    if (p.readyState !== WebSocket.OPEN) continue;
    if (browsers.has(p)) viewers++;
    else player = true;
  }
  return { player, viewers };
}
// probe

// ── THE APP AS AN HTTP ANSWER: one request in, one answer out ─────────────────────────────────────────
//
// **AN APP HAS NO SOCKET AND ITS DATA ARRIVES BY `fetch`** (card t20261024-022904-fb60). The page POSTs
// `{event, data}` to `/a/<id>/app/<name>/__event`; this file is where that POST waits for the app's own
// answer, which still travels over the PLAYER socket because that is the one line the app's server holds.
//
// WHY A CORRELATION ID AND NOT "THE NEXT FRAME": an app's server pushes too (`tools.<app>.send(...)`), so
// the next frame on the wire is not necessarily an answer to anything. `reply` rides out on the request
// frame and comes back on every frame the app emits while handling it (`channel.ts` sets that context, so
// no app's own `rules.ts` knows this exists). A frame that comes back carrying no `reply` is a PUSH:
// nothing is waiting for it, and the page is told to RE-READ instead.
//
// ONE REQUEST AT A TIME PER APP, and that is correctness rather than politeness: the app sets its reply
// context per frame it receives, so two requests in flight at once would let the second tag the first
// one's late answer. A reader waits, and a board read is milliseconds.

/** One answer: the app's frame, or the sentence saying why there was none. */
export interface AppAnswer {
  /** The app's own frame — `{action, data}`, with `reply` taken back off it. */
  frame: Record<string, unknown> | null;
  /** What went wrong, in the page's words. Empty when `frame` is set. */
  why: string;
}

interface Call {
  id: string;
  text: string;
  send: (text: string) => boolean;
  resolve: (answer: AppAnswer) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** How long a page waits for an app that is connected. A page is a person looking at it. */
export const APP_CALL_MS = 10_000;

const waiting = new Map<string, Call[]>();
const inFlight = new Map<string, Call>();
let minted = 0;

/**
 * ASK AN APP SOMETHING AND WAIT FOR ITS ANSWER, queued behind whatever this app is already answering.
 *
 * `send` is the caller's own write to the player socket, so this file never holds a socket: a `false`
 * return is "no player is connected", which is answered at once rather than left to the timeout.
 */
export function appCall(
  key: string,
  event: string,
  data: unknown,
  send: (text: string) => boolean,
  timeoutMs: number = APP_CALL_MS,
): Promise<AppAnswer> {
  return new Promise((resolve) => {
    const id = "c" + (++minted).toString(36);
    const call: Call = {
      id,
      text: JSON.stringify({ event, data, reply: id }),
      send,
      resolve,
      timer: 0 as unknown as ReturnType<typeof setTimeout>,
    };
    const queue = waiting.get(key);
    if (queue === undefined) waiting.set(key, [call]);
    else queue.push(call);
    pump(key, timeoutMs);
  });
}

function pump(key: string, timeoutMs: number): void {
  if (inFlight.has(key)) return;
  const queue = waiting.get(key);
  const next = queue?.shift();
  if (queue !== undefined && queue.length === 0) waiting.delete(key);
  if (next === undefined) return;
  inFlight.set(key, next);
  if (!next.send(next.text)) {
    settle(key, next, { frame: null, why: "no player is connected to this app" });
    return;
  }
  next.timer = setTimeout(
    () => settle(key, next, { frame: null, why: "the app did not answer in time" }),
    timeoutMs,
  );
}

function settle(key: string, call: Call, answer: AppAnswer): void {
  clearTimeout(call.timer);
  if (inFlight.get(key) === call) inFlight.delete(key);
  call.resolve(answer);
  pump(key, APP_CALL_MS);
}

/**
 * A FRAME FROM THE APP: is something waiting for it?
 *
 * `true` means it WAS an answer and has been handed to the request that asked, so nothing else should do
 * anything with it. `false` means it is a PUSH, and the caller turns that into "re-read".
 */
export function appAnswered(key: string, frame: Record<string, unknown>): boolean {
  const call = inFlight.get(key);
  if (call === undefined) return false;
  if (frame.reply !== call.id) return false;
  const answer: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(frame)) if (k !== "reply") answer[k] = v;
  settle(key, call, { frame: answer, why: "" });
  return true;
}

/** What an app is waiting to answer — for a test that needs to see the queue rather than trust it. */
export function appQueue(key: string): { flying: boolean; queued: number } {
  return { flying: inFlight.has(key), queued: waiting.get(key)?.length ?? 0 };
}

/**
 * THE PLAYER SOCKET FOR ONE APP - the app's own server, and the only participant that can answer a page.
 *
 * Read off the same peer set the broadcast uses (as `appPresence` does, and for the same reason: a second
 * count is a second thing that can disagree with reality). `null` is "no server is connected", which a POST
 * is answered with at once rather than left to a timeout.
 */
export function appPlayer(key: string): WebSocket | null {
  for (const p of appPeers.get(key) ?? []) {
    if (p.readyState === WebSocket.OPEN && !browsers.has(p)) return p;
  }
  return null;
}
