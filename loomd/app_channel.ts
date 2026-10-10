// The APP CHANNEL: who is connected to one app, and what loomd says about why they went.
//
// Split out of `loomd/serve.ts` with nothing changed. These four structures and the two functions over them
// are ONE thing — the bookkeeping behind `/a/<id>/app/<name>/ws` — and they are not the routes: the routes
// (`loomd/routes.ts`) relay frames and answer POSTs, while this file answers "is anyone looking" and "what
// do I tell the agent about the last one leaving". Either reads without the other, which is the test that it
// is a seam.
//
// **`LEAVING_WHY` LIVES HERE, WITH THE REASONING ABOVE IT, AND THAT PAIRING IS THE POINT.** The sentence an
// agent is told is loomd's own, chosen from this table by a CODE the page sends; the page never sends the
// sentence. Free text from behind a session cookie, reaching a model's context, is an injection route — so
// the table and the paragraph explaining why there is a table must not be separated. Whoever adds a case has
// to read the reason in the same screenful as the cases.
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
 * WHY THE LAST BROWSER WENT — for the few hundred milliseconds between the panel saying so and the socket
 * actually closing. Keyed the same way `appPeers` is.
 *
 * **A SOCKET CLOSE CANNOT NAME A CAUSE.** A tab switch, a closed page, a reload and a crashed renderer all
 * arrive here as the same event, and the owning agent is told "nobody is looking" with no way to tell which.
 * The PANEL knows one of those cases and only one: when it swaps the iframe for another app, it is doing
 * that on purpose. So it POSTs `/a/<id>/app/<name>/leaving` and WAITS for the answer before assigning the
 * new `src` — an awaited round trip on loopback, so the note is here BEFORE the socket the note is about
 * closes, which a fire-and-forget beacon could not promise.
 *
 * **loomd WRITES THE WORDS, the page only names the cause.** The body carries a code out of `LEAVING_WHY`
 * and nothing else reaches an agent's context: this text ends up in a notification a model reads, so a page
 * free to write it would be a prompt-injection route with a session cookie for a key.
 *
 * THE RESIDUAL IMPRECISION, stated rather than hidden: the note is per APP, not per socket, because loomd
 * has no per-tab identity (one cookie serves every tab of one browser). With two tabs on one app, a switch
 * in one can label the OTHER tab's departure if it happens inside the freshness window. Bounded by
 * `LEAVING_FRESH_MS` and by deleting the note the moment it is used.
 */
export const appLeaving = new Map<string, { reason: string; at: number }>();
/**
 * loomd's own sentence for each cause a page may name. Nothing else is accepted, or repeated.
 *
 * ONE ENTRY, because one case is all the panel can honestly claim. FOLDING keeps the frame and its socket
 * (`foldApp` in `web.ts` deliberately keeps the src), and a frame dropped because the app was UNMOUNTED has
 * no live player to tell. A closed tab, a reload, a navigation away and a crash all announce nothing, which
 * is why the fallback exists and why it says what loomd saw rather than what it supposes.
 */
export const LEAVING_WHY: Record<string, string> = {
  switched: "the panel switched to another app",
};
/**
 * How long a note stays usable. A panel swap closes the old frame within a few milliseconds of the POST
 * returning; seconds of slack would only widen the window in which a note can label the wrong departure.
 */
const LEAVING_FRESH_MS = 3_000;

/** loomd's words for why the last browser went: the panel's note if there is a fresh one, else what loomd
 * itself observed and nothing more. CONSUMED — a note explains one departure. */
export function leavingReason(key: string): string {
  const note = appLeaving.get(key);
  appLeaving.delete(key);
  if (note && Date.now() - note.at <= LEAVING_FRESH_MS) return note.reason;
  return "no viewers left";
}

/**
 * Who is on one app channel right now: whether its PLAYER is connected, and how many browsers are.
 *
 * Read off the same two structures the broadcast uses, rather than counted into a third: a tab that said
 * "player connected" while the broadcast had nobody to send to would be the panel-polling-a-401 defect in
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
