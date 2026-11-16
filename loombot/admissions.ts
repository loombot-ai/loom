// WHO LET THIS SOCKET IN, AND WHO TURNED IT AWAY — the app socket's admission decisions, kept as a TALLY.
//
// WHY THIS FILE EXISTS. `tests/app_page_token_test.ts` asserts that an app socket is REFUSED by watching the
// CLIENT, and a refused upgrade looks exactly like a slow one: the socket never opens. So `refused()` there
// can report "error", "close" or "no answer in 5s" and nothing else — and when it reported the OTHER verdict,
// "the socket OPENED, and it must not", the file could not say WHICH door had stood open. That is board card
// t20261009-213743-5340, and the same sentence appears in commit 03ccd29c.
//
// A CLIENT CANNOT ANSWER IT, and that is not a gap in the test: every refusal on this route is ONE plain 401
// (`routes.ts`, `unauthorized`), deliberately, so that an unauthenticated caller never learns which of its
// guesses was nearly right. The distinction exists only inside the process, so the SERVER keeps its own
// account of it, and a test reads that account IN THE SAME PROCESS the server runs in.
//
// ONE ENTRY PER DECISION about a `/session/<id>/app/<name>/ws` handshake, and what the entries mean:
//
//   player-token   `?player=`: matched the credential loombot minted for this registration, or did not
//   no-credential  NO `?player` AT ALL: refused ABOVE the cookie guard, so a session cookie never got a say.
//                  **AND `page-token` IS GONE FROM THIS LIST** (card t20261024-022904-fb60): `?cred` was a
//                  page's credential for its own socket, a page has no socket, and loombot mints nothing a
//                  page could present. A handshake carrying one is an ordinary no-credential refusal.
//   cookie-guard   the handshake reached the session-cookie guard at all. It should not: the two branches
//                  above answer every such path, and a socket admitted by a PERSON'S session is exactly what
//                  this route stopped doing on 2026-09-24. An entry here is an ALARM, not a fact of the
//                  design — and it is the only way the answer "a cookie let it in" could ever be written down.
//
// SO A SOCKET THAT OPENS HAS AN ENTRY WHOSE VERDICT IS `admit`, naming the door, the app and the kind of
// credential presented: `admit player-token` for the app's own server. If a check had passed a credential it
// should not have, the entry says so; if the check was never reached, there is no entry at all. Those two
// are the answers the card asked for, and the difference the client cannot see.
//
// THE ONE RULE, AND IT COVERS ALL THREE THINGS THIS FILE PRODUCES: no credential VALUE and no QUERY STRING is
// ever recorded, logged or drawn. Not in the tally below, not in the refusal LINE printed once per refusal
// (an operator's log), and not in the COUNT the status row draws — that is a number and nothing else. A page
// token, a player token, a session cookie and a session id are the things being guessed at, and a tally a
// FAILING TEST PRINTS, a terminal log and a screenshot of a page must not become second copies of them.
//
// WHAT IS IN, AND IT IS THE WHOLE VOCABULARY: `admission` (which door answered), `verdict`, `given` (the KIND
// of credential presented — never the credential), `app` (the name the URL named), `why` (one machine word
// for the way it failed) and `path` (the PATHNAME). The query string — the one place `?cred` and `?player`
// can carry a secret — is never read here and never stored: `path` is `url.pathname`, and the query is where
// a token is. `explain()` is the ONE place those fields become a sentence, so the line an operator reads and
// the line a failing test prints cannot drift apart.
//
// BOUNDED ON PURPOSE: loombot runs for days, and an unbounded array fed by a route an unauthenticated caller
// can reach is a leak with a request count for a fuse. 64 is more than one test needs and nothing a server
// would notice; the oldest entry is dropped, and a test that cares reads the tally immediately.

/** Which door answered — the BRANCH that decided, which is not the same thing as the route. */
export type AdmissionKind = "player-token" | "no-credential" | "cookie-guard";

/** What KIND of credential the handshake presented. Never the credential itself — see the header. */
export type CredentialGiven = "player" | "cookie" | "none";

/** One decision, as the server took it. */
export type Admission = {
  /** `Date.now()` at the decision, so a test can match one against one client-side failure. */
  at: number;
  admission: AdmissionKind;
  verdict: "admit" | "refuse";
  /** The PATHNAME. The query string is where a credential lives, so it is not stored. */
  path: string;
  /** The app name the URL named — the registration the credential claimed to speak for. */
  app: string;
  given: CredentialGiven;
  /** WHY, in one machine word: the verdict of the comparison, or the way a refusal was reached. */
  why: string;
};

const CAP = 64;
const kept: Admission[] = [];

/** The refusals this process has recorded (`refusalCount`), beside the bounded ring above. See THE ONE RULE:
 * a NUMBER is the whole of what leaves this process for the status row. */
let refusals = 0;

function add(entry: Omit<Admission, "at">): Admission {
  // RETURNS WHAT IT KEPT, so `noteRefuse` can say the entry out loud without a second push and without
  // reaching back into the ring for a copy of what it just wrote.
  const a: Admission = { at: Date.now(), ...entry };
  kept.push(a);
  // THE OLDEST GOES FIRST, so a burst (a test hammering a wrong token, a probe from the network) can never
  // grow this past the cap and can never displace the LAST decision — which is the one a refusal test reads.
  if (kept.length > CAP) kept.shift();
  return a;
}

/** A credential was ACCEPTED: record which admission accepted it and for which registration. */
export function noteAdmit(entry: Omit<Admission, "at" | "verdict">): void {
  add({ verdict: "admit", ...entry });
}

/**
 * A credential was REJECTED: record which admission rejected it, and why — AND SAY IT ONCE, OUT LOUD.
 *
 * THE LINE IS HALF THE POINT OF THIS FILE. The tally's whole trouble was that only a test could reach it: a
 * refused upgrade looks exactly like a slow one from every client's side, so an operator watching a refusal
 * happen had no way at all to learn which door had shut. Every refusal therefore also prints one line, on
 * stderr where loombot's other log lines already go, carrying the door and the reason at the moment it happens.
 *
 * IT IS `explain()`'S SENTENCE AND NOTHING ELSE, deliberately: those are the words vetted under THE ONE RULE
 * at the top of this file, so no credential value and no query string can reach the log — and the line an
 * operator reads is the same one a failing test prints.
 */
export function noteRefuse(entry: Omit<Admission, "at" | "verdict">): void {
  const a = add({ verdict: "refuse", ...entry });
  refusals++;
  console.error("[loombot] " + explain(a));
}

/** Every decision still held, OLDEST FIRST. A copy: a caller cannot edit the server's own account. */
export function admissions(): Admission[] {
  return kept.map((a) => ({ ...a }));
}

/**
 * HOW MANY REFUSALS THIS PROCESS HAS RECORDED — since it started, or since `clearAdmissions`.
 *
 * A NUMBER, and a number is the whole of what ever crossed (`routes.ts` puts it in the frame): what reaches a
 * browser, and a screenshot of that browser, cannot be a copy of anything secret. It was DRAWN on the status
 * row for a day and Xiaohu had it taken off (2026-10-10: "4 refused" has no place on the bar) — so what makes
 * a refusal noticeable where it happens is the line `noteRefuse` prints, one per refusal, naming the door and
 * the way it failed. That line was always the answer to "why"; the count was only ever the notice.
 *
 * Kept beside the ring rather than derived from it: the tally is BOUNDED and drops its oldest entry, and "how
 * many handshakes were turned away" is not a question 64 entries can answer.
 */
export function refusalCount(): number {
  return refusals;
}

/**
 * Drop the tally — and the COUNT with it, because a count that outlived a clear would be a second tally
 * nobody asked for: a test that clears to attribute the next decision to the handshake it just made would
 * read every earlier refusal as its own.
 */
export function clearAdmissions(): void {
  kept.length = 0;
  refusals = 0;
}

/**
 * ONE ENTRY AS A SENTENCE — the words a failing test prints, written here rather than in the test so that the
 * server's account of a refusal and the test's report of it cannot drift apart.
 */
export function explain(a: Admission): string {
  const who = a.app ? `app "${a.app}"` : "an app the URL did not name";
  const gave = a.given === "none" ? "nothing" : `a ${a.given} credential`;
  return `${a.verdict === "admit" ? "ADMITTED" : "refused"} by the ${a.admission} admission, ` +
    `presenting ${gave} for ${who}: ${WHY[a.why] ?? a.why}`;
}

/**
 * The refusals, in the same vocabulary `registered.ts` answers its own comparison in. One word per way of not
 * holding the credential, because "no" alone is the question this card could not answer: a token that did not
 * match and a registration that was never looked up are different findings.
 */
const WHY: Record<string, string> = {
  match: "the credential matched the one minted for this registration",
  "no-credential": "no credential was presented at all",
  "no-registration": "no registration of that session answers to that name",
  unminted: "that registration holds no such credential",
  mismatch: "the credential presented was not this registration's",
  "no parameter": "neither ?player nor ?cred was present, so no token was ever compared",
  "the session cookie":
    "the session-cookie guard admitted it, which this route is not supposed to reach",
  "reached the guard":
    "it reached the session-cookie guard and was refused there, not by an app admission",
  "unreadable path": "the path did not decode, and was refused before any credential was read",
};
