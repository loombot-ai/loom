// The APP CHANNEL: the app's own socket, and the one request waiting on it.
//
// Split out of `loombot/serve.ts` with nothing changed. These structures and the functions over them are ONE
// thing — the bookkeeping behind `/session/<id>/app/<name>/ws` — and they are not the routes: the routes
// (`loombot/routes.ts`) answer POSTs and read frames, while this file holds the peer sets, the queue of
// requests and the correlation id that tells an ANSWER from a PUSH. Either reads without the other, which is
// the test that it is a seam.
//
// **ONE PARTICIPANT IS LEFT ON THIS SOCKET AND IT IS THE APP'S SERVER** (card t20261024-022904-fb60). An app
// is FETCH-FIRST: a page's questions arrive as `POST __event`, loombot asks the player with `appCall`, and the
// answer goes back to that request. So there are no BROWSER sockets here any more, and with them went the
// presence cascade this file used to carry — the `browsers` set, the note the panel filed before it swapped
// a frame (`appLeaving`), the sentence a departure was labelled with (`leavingReason`) and the view count
// (`appPresence`). A page is a request; requests are not people, and pretending to count them was the only
// thing that machinery could still do.
//
// Module-scoped, as it was in serve.ts: one server per process (see `appPeers`).

/**
 * Open sockets per app. ONE, in practice — the app's own channel server — and a Set rather than a slot
 * because a server that redials while its old socket is still closing is two sockets for a moment.
 *
 * Module-scoped rather than per-server because `serveRegistry` is called once per process; a second server
 * in one process would share it, which no caller does and a test would catch.
 */
export const appPeers = new Map<string, Set<WebSocket>>();

/**
 * NOTHING IS KEPT HERE, and that is the point (card t20261024-061052-2740): the frame names the parts it
 * changed, this process carries the names, and the PAGE decides. There is no counter to store, no map to
 * compare and nothing that can fall out of step between a machine and the page it is talking to — a
 * revision would have been a second state loombot owns, and this design has tried that once already.
 */
/**
 * THE PARTS AN APP NAMED, as they go on to a page — or `null` for a frame that names none.
 *
 * A NAME IS ALL THIS IS, and that is deliberate: this process never compares, counts or stores them
 * (card t20261024-061052-2740). Names, not versions, because there is nothing for loombot to keep and
 * nothing that can fall out of step: the PAGE holds what it has drawn and decides. Anything that is not a
 * list of strings is "names none", which a page reads as "read everything you draw" — so a malformed frame
 * costs a read rather than an update.
 */
export function partNames(parts: unknown): string[] | null {
  if (!Array.isArray(parts)) return null;
  const names = parts.filter((p): p is string => typeof p === "string" && p !== "");
  // AN EMPTY LIST IS NOT "NO NAMES": it is an app saying it changed nothing, which is an answer a page can
  // act on. Only a frame that carries no list at all is the "read everything" case.
  return parts.length === 0 && names.length === 0 ? [] : names;
}

// probe

// ── THE APP AS AN HTTP ANSWER: one request in, one answer out ─────────────────────────────────────────
//
// **AN APP HAS NO SOCKET AND ITS DATA ARRIVES BY `fetch`** (card t20261024-022904-fb60). The page POSTs
// `{event, data}` to `/session/<id>/app/<name>/__event`; this file is where that POST waits for the app's own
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
    if (p.readyState === WebSocket.OPEN) return p;
  }
  return null;
}

/**
 * Whether one app's own server is connected — `appPlayer`, as the boolean a projection wants.
 *
 * **AND NO `viewers` COUNT** (card t20261024-022904-fb60). It was the number of browser sockets on this
 * app's channel, and there are none: a page is a request that arrives and is answered. A field that can
 * only ever be 0 is one a reader has to be taught to distrust, so it is gone from the projection rather
 * than left true-by-accident.
 */
export function appPresence(key: string): { player: boolean } {
  return { player: appPlayer(key) !== null };
}
