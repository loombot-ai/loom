// THE PHONE'S WAY IN: one six-digit code, five minutes, single use, in memory, one at a time, dead after three
// wrong tries - and NOTHING ELSE. There is no QR code any more (Xiaohu, 2026-10-05): it was the "discovery
// before there is a directory" mechanism, and relay replaces that discovery with the account's device list, so
// drawing one now would be building the thing the next release deletes. What replaced it on the page is a
// sentence, and what a phone does instead is TYPE the six digits.
//
// **A REQUEST MAY SHOW A CODE; IT MAY NEVER REPLACE ONE** (this is the security of the whole file, and it was
// RESTATED 2026-10-05, after Xiaohu asked for a code when a phone connects): `mint()` REPLACES what is live,
// so a request that minted would let anything able to reach `/pairing` — a neighbour on the tunnel, a page
// that rebound DNS onto this machine — rotate the code forever, and the six digits on the terminal would never
// survive long enough to be typed. That denial needs NO CREDENTIAL AT ALL, which is why it is the one thing
// this file forbids. SHOWING is the other act, and it is the flow we want: the phone opens the page while
// somebody is standing at the machine, so a request re-prints the code that is LIVE (a terminal scrolls, and
// the person may simply have missed it) and mints only when there is NOTHING to show. `pairBanner` is that rule
// in one function: THE LIVE ONE, OR A FIRST ONE — and never the third thing, which is replacing a live one.
//
// **AND A CODE IS PRINTED WHEN SOMEBODY REQUESTS THE DOOR — A START PRINTS NONE, EVER** (Xiaohu, 2026-10-06,
// his last word on it: a code printed at startup is out of date, it should print when it is asked for, even
// for a local browser). The start used to be `pairBanner`'s second caller, and that is what put a code on
// a terminal nobody had asked anything of — first unconditionally, then while the table held no live device.
// Both are gone. What a start says is `pairBootLine`: the already-paired sentence, or the
// nothing-paired-yet sentence naming the page, or `PAIR_CODE_NEEDS_TTY` with no terminal — no code in any
// of the three, not on the first start of a fresh machine and not for a local browser either.
// `pairBootLine` therefore takes NO CODE STORE: a boot line that cannot mint is one that cannot print a
// code, which is the rule as a signature rather than as a promise about today's body. `pairBanner` has
// TWO callers left, and both of them are the page's own request: the `GET` for a person at the door
// (`serve.ts` `showPairCode`), and the ask the page makes after a sign-in that FAILED (`routes.ts`
// `POST /pairing/code`). A caller that is not the page — the start line, or any other route — is the bug
// rather than a feature.
//
// **AND A SHOWING IS EARNED BY THE REQUEST, NOT BY THE ABSENCE OF A COOKIE** (2026-10-21, card
// t20261021-003315-7b45; rewritten 2026-11-08). `pairDoor` below is the other half of "who may be shown
// one", and it asks about THE REQUEST rather than about the device table: a restart empties the session
// table (`sessions.ts`) exactly as fifteen idle minutes empty a cookie, so every lapsed browser arrives
// looking like a stranger - and the door used to answer that by minting a code under a boot line already
// saying this machine was paired. It now shows one only for a request that was NOT sent here; one that
// WAS sent here asks for it itself, after a sign-in that failed.
//
// **WHERE A CODE IS SHOWN: stdout, and only when stdout is a real TERMINAL**, because stderr IS loombot's log
// and a code in a log is a code an agent can read. `serve.ts` is the only printer, and `isTerminal` is handed
// in — so the branch that REFUSES is reachable from a test — which is what makes "under a service manager,
// through a pipe, or behind `> file` there is NO code at all, and `PAIR_CODE_NEEDS_TTY` says why" true rather
// than hoped for.
//
// Xiaohu, 2026-10-03: "本地登陆没问题。手机登陆需要二维码，5 分钟、一次有效。" The QR half of that is gone; the
// code half is this file, and since 2026-10-05 it is the WAY IN rather than half of one (`loom-hq/docs/remote-access.md`
// 7.4d): the device table and the per-device key arrived, so a redeemed code does not mint a cookie here at
// all — it enrolls a DEVICE, which then signs for a short-lived session (`auth.ts` `enrollRoute`).
//
// WHY A CODE AT ALL: the master key is 32 hex characters, and on a phone that means pecking them out - once a
// month, per browser, with the phone's keypad in the way. Six digits can be read off this machine's screen and
// tapped in, and the strength does not come from the length: a million combinations is nothing to a script.
// It comes from FIVE MINUTES, ONE USE, and THREE WRONG TRIES, and behind those from the same login throttle
// the form uses (`auth.ts` `loginRefusal`).
//
// IN MEMORY ONLY, never on disk, and deliberately: a code asserts that somebody is AT THIS MACHINE NOW, so a
// restart is entitled to lose it, and it cannot outlive the process that minted it.
//
// THAT IS NOT THE REVOCATION STORY, and this sentence claimed it was "while per-device keys do not exist"
// until 2026-10-20: the device table and the per-device key arrived 2026-10-05 (the paragraph above), so a
// device is revoked BY NAME (`devices_api.ts` `revoke`) and `revoke-all` ends every one of them at once. The
// master key is no longer the only thing that can end access.
//
// **REDEMPTION IS OPEN TO EVERY PEER AND EVERY NAME**, deliberately: the phone arrives THROUGH the tunnel, so
// it is never local, and the caller that needs to redeem is the one already holding the code. The door's name
// check (`auth.ts` `originAndHostRefusal`) still runs ahead of every route here, and the asymmetry to
// hold on to is that the code was handed over on the TERMINAL - not that a peer may spend it.
//
// WHAT A REFUSAL SAYS: that somebody is trying, and never what they tried - the rule `auth.ts` already
// follows for the master key (`noteLoginFailure`), for the same reason. The comparison is that file's
// `sameSecret`, so a wrong code costs the same time whatever it was.
import { sameSecret } from "./auth.ts";

/**
 * FIVE MINUTES, and the number is the design's: long enough to walk to the phone, short enough that a code
 * read over a shoulder is stale by the time anybody types it.
 *
 * Named so the terminal and the tests all quote one number, and so the CONSTRUCTOR can take a different one:
 * a test that waited five minutes to prove expiry would be a test nobody runs.
 */
export const PAIR_CODE_TTL_MS = 300_000;

/** SIX DIGITS: the most a person will happily tap into a phone that is already in their hand. */
export const PAIR_CODE_DIGITS = 6;

/** THREE WRONG TRIES AND THE CODE IS DEAD - the strength of a six-digit code (loom-hq/docs/remote-access.md 7.4b). */
export const PAIR_CODE_MAX_WRONG = 3;
/**
 * THE ONE SENTENCE FOR "no code is being shown, because loombot's output is not a terminal".
 *
 * Said when loombot was started by a service manager, behind a `> file`, or in any other way whose output no
 * person is looking at - the same condition that would have put the code in a log. It is NOT an error: a
 * machine that runs this way is one that was enrolled while somebody was watching, and the sentence is here so
 * that the absence of a code reads as a decision rather than as a bug.
 *
 * **IT POINTS AT WHERE A CODE COMES FROM, NOT AT A RESTART** (Xiaohu, 2026-10-06). It used to end with "start
 * it in one, or restart it in one to ask again", and once asking became a REQUEST for the pairing page that
 * clause was a lie: restarting asks for nothing and prints nothing. What it says instead is the one thing that
 * is true — a code comes from a request for the pairing page, and here there is nowhere for it to go.
 */
export const PAIR_CODE_NEEDS_TTY =
  "no pairing code (a terminal is required): loombot's output is not a terminal, and the code a request for " +
  "the pairing page prints has nowhere to go";

/**
 * ONE SHOWING OF THE DOOR'S LINE: the words, which stream they belong on, and whether a code was made for it.
 *
 * `onStdout` is the caller's business rather than this file's: a code goes where a person is looking, and the
 * sentence explaining that there is no terminal goes where every other line of loombot's log goes.
 */
export interface PairLine {
  text: string;
  onStdout: boolean;
  minted: boolean;
}

/** THE SENTENCE A CODE IS SHOWN IN, in one place so startup and a later showing cannot print two formats. */
function codeLine(code: string, at: string): string {
  return `phone login: code ${code} - five minutes, single use; type it at ${at} on this machine,` +
    ` or at your tunnel's address on the phone`;
}

/**
 * THE LINE A REQUEST FOR THE PAGE SHOWS: the code that is LIVE, or - only when there is none - a FIRST one.
 *
 * **SHOWING IS NOT MINTING, and that is the rule of this whole file.** This may be called as often as a phone
 * asks for the page, and it can never replace a code that is still live: `mint()` replaces, so a request that
 * reached for it directly would let anything able to reach `/pairing` rotate the code forever (see the
 * header). Nothing here replaces a live code, and nothing anywhere else does either - what ends one is the
 * clock, a redemption, three wrong tries, or the process.
 *
 * **IT HAS EXACTLY ONE CALLER: THE REQUEST** (Xiaohu, 2026-10-06). The start was the second one — it called
 * this and printed a code nobody had asked for — and the boot line below now answers with one of two sentences
 * and never reaches a store at all. A second caller of THIS function is the bug, not a feature.
 *
 * `isTerminal` is handed in rather than read here, because the decision is the interesting part and a decision
 * whose refusal branch is only reachable from a real terminal is one nobody can test: `serve.ts` passes
 * `Deno.stdout.isTerminal()`, and the tests pass both (`tests/loombot_pair_code_test.ts`). With no terminal
 * NOTHING IS SHOWN AND NOTHING IS MINTED - a code with no screen to go to must not exist either.
 */
export function pairBanner(
  codes: PairCode,
  opts: { at: string; isTerminal: boolean },
): PairLine {
  if (!opts.isTerminal) return { text: PAIR_CODE_NEEDS_TTY, onStdout: false, minted: false };
  // SHOWING IS NOT MINTING, AND `minted` SAYS WHICH ONE HAPPENED. `mint()` is reached only when there was
  // nothing to re-print, so a REQUEST that found a live code reports `minted: false` - the field's own
  // words (see `PairLine`), and the fact a caller has to decide "was a code just made" with. It read
  // `true` for every showing, which is the one answer this file may not give.
  const live = codes.live();
  const code = live ?? codes.mint();
  return { text: codeLine(code.code, opts.at), onStdout: true, minted: live === undefined };
}

/**
 * **WHETHER A GET /pairing EARNS A SHOWING — AND THE DOOR CANNOT KNOW WHO WILL SIGN ITSELF IN**
 * (2026-10-21, card t20261021-003315-7b45, second reading; rewritten 2026-11-08).
 *
 * THE COMPLAINT THAT STARTED THIS was six digits printed on the way through, with nobody at the machine.
 * The cause is a session's life, read literally: the cookie is `Max-Age=900` and the table's entry is an
 * ABSOLUTE fifteen minutes (`sessions.ts` `SESSION_TTL_MS`, and `verify` refuses rather than extends), so a
 * browser left idle for a quarter of an hour arrives at the guard with a cookie the table has already
 * expired. The guard answers it the way it answers any browser it does not recognise - `303
 * /pairing?next=...` - and that browser is NOT a stranger: its device's private key is in its own IndexedDB,
 * which no cookie expiry touches. The page's script reads that key, takes a nonce and signs itself back in
 * with no input at all (`client/device.js` `signIn`), then lands on `next`. Every part of that works. The
 * code printed on the way was the only thing in it nobody used.
 *
 * WHY THE DOOR CANNOT TELL THE TWO CALLERS APART, and why this is not a predicate on the device table: what
 * decides is a key in the BROWSER's storage, and a navigation never carries it. A `GET /pairing` carries a
 * cookie or nothing. The guard's `next` is the closest the server gets, and it is not the answer - it says
 * some page bounced this browser here, which is equally what a browser holding a key looks like and what a
 * person whose site data was wiped looks like. THE PAGE CAN ANSWER IT, by trying: it asks for a code
 * (`POST /pairing/code`, `auth.ts` `codeRoute`) only after a sign-in that FAILED.
 *
 * SO, the two callers:
 *
 *   a person at the door     no `next` - the address `pairAlreadyLine` names. Shown here, and minted if
 *                            there is no live one: this is the whole reason a code exists.
 *   sent here by the guard   nothing here and nothing minted. The page signs itself in and lands; if it
 *                            CANNOT - no key at all, a revoked device, a throttle - it makes the one request
 *                            that asks and the six digits appear then. That is the cleared-site-data case the
 *                            old rule served, and it is not allowed to need anything more than a browser.
 *
 * `why` IS THE OTHER HALF OF THE ANSWER: the words the `GET /pairing` log line ends with when nothing was
 * shown, so a later reader of loombot's stderr can tell WHICH of the two reasons a request had. The condition
 * that used to stand at that line (`held === undefined && !show`) could never be true, so the line said
 * nothing about no code at all, and the words it would have said described a rule already retired.
 *
 * BOTH FAIL CLOSED WHEN FORGED: a stranger who adds `?next=/` denies THEMSELF the showing at the GET - and
 * is handed a code by their own page a moment later, because a browser with no key is exactly what reaches
 * the ask. Nothing is gained by lying about either field.
 */
export function pairDoor(
  opts: { browserKnown: boolean; sentHere: boolean },
): { show: boolean; why: string } {
  if (opts.browserKnown) {
    return { show: false, why: " — no code: this browser is paired, so it is sent in" };
  }
  if (opts.sentHere) {
    return {
      show: false,
      why: " — no code yet: sent here, and the page asks for one only if it cannot sign itself in",
    };
  }
  return { show: true, why: "" };
}

/**
 * **A START PRINTS NO CODE AT ALL — IT SAYS WHICH OF TWO SENTENCES IT IS** (Xiaohu, 2026-10-06, his last word
 * on it). The device table is the one thing it is asked for, and the answer picks the SENTENCE; it never
 * decides whether a code appears, because nothing at boot appears as one any more.
 *
 * THE BRANCHES, and why each is where it is:
 *
 *   paired       nothing left to pair on this machine, and a sentence saying so, on stderr because it is not a
 *                credential. It names the page, because a second device is the only thing left to want from
 *                this machine (`pairAlreadyLine`).
 *   nothing yet  the other sentence: nothing is paired, and a code comes from opening that page
 *                (`pairNoDeviceLine`). That is not an extra step - whoever wants to pair was going to open
 *                the page anyway, and the request it makes is what prints the code.
 *   no terminal  the sentence in `PAIR_CODE_NEEDS_TTY` - no code, whatever the table says, and the ONE place
 *                that says a terminal is required. (The paired sentence is not subject to it: it is not a
 *                credential, and it is logged like every other line.)
 *
 * `paired` is REQUIRED rather than defaulted, and that is the point: a default would be the bug, since a
 * caller that forgot the field would be answered with the wrong one of the two sentences. The FACT comes from
 * the caller for the reason `isTerminal` does - this file owns the sentence, not the table.
 *
 * **AND IT TAKES NO CODE STORE.** That is the rule as a signature: a boot line with no `PairCode` in reach
 * cannot mint one, so "nothing at boot prints a code" is a property of what this function CAN do rather than a
 * promise about today's body.
 */
export function pairBootLine(
  opts: { at: string; isTerminal: boolean; paired: boolean },
): PairLine {
  if (opts.paired) return { text: pairAlreadyLine(opts.at), onStdout: false, minted: false };
  if (!opts.isTerminal) return { text: PAIR_CODE_NEEDS_TTY, onStdout: false, minted: false };
  return { text: pairNoDeviceLine(opts.at), onStdout: false, minted: false };
}

/** THE PAGE THAT PRINTS A CODE - the one place one is ever asked for, built once so both sentences name it. */
function pairingUrl(at: string): string {
  return (at.endsWith("/") ? at : at + "/") + "pairing";
}

/**
 * The sentence a start prints when this machine is ALREADY paired: no code, and where to add another device.
 *
 * STDERR with every other non-credential line, and it names the door rather than the terminal: what a person
 * who expected six digits needs next is the page, and finding it should not take a document.
 */
export function pairAlreadyLine(at: string): string {
  return "already paired — to add another device, open " + pairingUrl(at);
}

/**
 * The sentence a start prints when NOTHING is paired yet: no code here either, and where one comes from.
 *
 * THE URL IS THE POINT OF IT. A machine with no device is the one case where a person might have expected six
 * digits on the way up, and what replaces them is the one place a code comes from - the request the page
 * makes. The page is also where those digits are typed in, so nothing is asked of a person that the flow did
 * not already ask: open the page, read the code off this terminal, tap it in.
 *
 * STDERR like every other non-credential line, and it is NOT the no-terminal sentence: this one is said when a
 * code COULD be printed here, and it says how to make that happen.
 */
export function pairNoDeviceLine(at: string): string {
  return "no device paired yet — a code is printed when somebody opens " + pairingUrl(at) +
    ", which is where it is typed in";
}

/**
 * WHERE A SHOWING GOES, in one place for every caller: a code to STDOUT, where a person is looking and where
 * loombot writes nothing else, and anything else - the sentence saying there is no terminal - to STDERR, which
 * IS loombot's log.
 *
 * The console is a parameter so a test drives THE SAME printing the daemon does instead of asserting that
 * something was called: which stream a code lands on is the security of the feature, and this is the one
 * branch that decides it.
 */
export function printPairLine(
  line: PairLine,
  out: Pick<Console, "log" | "error"> = console,
): void {
  (line.onStdout ? out.log : out.error)(`[loombot] ${line.text}`);
}

/** A code and the moment it stops working (epoch ms), in one value so a caller cannot hold half of it. */
export interface LivePairCode {
  code: string;
  expiresAt: number;
}

/**
 * THE ONE LIVE CODE. At most one at a time, minting replaces whatever was there, and there is no list to leak.
 *
 * A CLASS with an instance, not module-level state: a loombot holds one (`serve.ts`), a test can hold its own,
 * and "a restart does not honour the previous code" is a property of two instances rather than of a careful
 * reset. The TTL and the clock come from the constructor for the same reason — a test drives 50 ms and a fake
 * clock, and production passes neither.
 */
export class PairCode {
  private readonly ttlMs: number;
  private readonly clock: () => number;
  /** The live code, or undefined when there is none: never minted, used, expired, or burned by wrong tries. */
  private held?: LivePairCode;
  private wrong = 0;

  constructor(opts: { ttlMs?: number; now?: () => number } = {}) {
    this.ttlMs = opts.ttlMs ?? PAIR_CODE_TTL_MS;
    this.clock = opts.now ?? (() => Date.now());
  }

  /**
   * A FRESH CODE, replacing any live one.
   *
   * Replacing rather than refusing: "I need a new one" is what an operator means when they ask again, and a
   * stale code left alive beside a fresh one is two ways in where the design says one.
   */
  mint(): LivePairCode {
    this.held = { code: sixDigits(), expiresAt: this.clock() + this.ttlMs };
    this.wrong = 0;
    return { ...this.held };
  }

  /** The live code, or undefined. An EXPIRED code is dropped here rather than merely reported dead. */
  live(): LivePairCode | undefined {
    const held = this.held;
    if (held === undefined) return undefined;
    if (this.clock() >= held.expiresAt) {
      this.held = undefined;
      this.wrong = 0;
      return undefined;
    }
    return { ...held };
  }

  /**
   * REDEEM IT, ONCE. Any peer may call this — see the asymmetry in the header: the phone arrives through the
   * tunnel, so the redemption path is the one that must NOT be local-only.
   *
   * A wrong attempt is counted, and the third one BURNS THE CODE: nothing survives to be guessed against. The
   * log says a wrong attempt happened and how many there have been; it never says what was tried, and the
   * caller's own logs must not either.
   */
  redeem(given: string): boolean {
    const live = this.live();
    if (live === undefined) {
      // No live code is not "nearly right": there is nothing to burn, and the attempt is refused like any
      // other. The line is the honest version of "somebody is trying".
      console.error("[loombot] pair code refused: no live code");
      return false;
    }
    if (sameSecret(given.trim(), live.code)) {
      // SINGLE USE: the code, not a session, is what is spent.
      this.held = undefined;
      this.wrong = 0;
      return true;
    }
    this.wrong += 1;
    const tried = this.wrong;
    const burned = tried >= PAIR_CODE_MAX_WRONG;
    if (burned) {
      this.held = undefined;
      this.wrong = 0;
    }
    console.error(
      "[loombot] pair code refused: " + tried + " of " + PAIR_CODE_MAX_WRONG + " wrong attempts" +
        (burned ? " — the code is now invalid" : ""),
    );
    return false;
  }
}

/**
 * Six digits from the CSPRNG, with the modulo bias REJECTED rather than accepted.
 *
 * `% 1000000` on a uniform 32-bit value is very slightly non-uniform, and the fix is one comparison. A code an
 * attacker can compute is not a code, so this is the one place that gets to be fussy: nothing derived from the
 * clock, the pid or the workdir, and `Math.random` nowhere near it.
 */
function sixDigits(): string {
  const span = 10 ** PAIR_CODE_DIGITS;
  const keep = Math.floor(0x1_0000_0000 / span) * span;
  const buf = new Uint32Array(1);
  let n: number;
  do {
    crypto.getRandomValues(buf);
    n = buf[0];
  } while (n >= keep);
  return String(n % span).padStart(PAIR_CODE_DIGITS, "0");
}
