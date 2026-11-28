/**
 * WHAT STATE A SESSION IS IN, AND WHEN IT LAST CHANGED - the machine's half of the one frame that says it
 * (card t20261104-060017-0253, replacing the notification decision that used to live here).
 *
 * IT USED TO DECIDE WHETHER TO INTERRUPT SOMEBODY, ON A ONE-SECOND GRACE, and both of those are gone with the
 * notify intent frame they existed for:
 *
 *   THE GRACE IS DELETED, and this is the argument rather than a preference. It existed because the machine
 *   had to guess whether a state would HOLD before it said it had arrived: `finished` was "a turn ended", a
 *   follow-up could interrupt it inside the window, and a banner for a state that healed a quarter second
 *   later was the noise that gets notifications switched off. A state FRAME needs no such guess - it says
 *   "this session is now X, since T", and a state that heals a moment later produces a second frame that
 *   says so. The debounce belonged to the ANNOUNCEMENT, and the announcement is now a fact about the present.
 *
 *   THE DECISION MOVED TO THE MACHINE (`bannerWords` below), and then the relay's gate on it was DELETED
 *   (2026-11-10, card t20261110-051705-1fd2). Whether a person should be interrupted is a fact about a
 *   conversation, so it is taken here by putting `notify` on the frame or leaving it off: `idle` and `parked`
 *   carry words, a turn in flight and `closed` carry none. The relay reads that string as an opaque banner, hands the
 *   frame to the account, and has no opinion about sockets any more - suppression is the service worker's on
 *   the panel's own origin, and an ack from one device no longer silences another.
 *
 * WHAT IS LEFT IS ONE FUNCTION AND ONE TRACKER, and the tracker exists because a FRAME IS A TRANSITION:
 * `SessionStates` remembers the last state it reported per session and answers only when that changed, so a
 * tick that finds nothing new sends nothing and the twenty sessions nobody is touching cost one comparison
 * each. The FIRST observation of a session is a baseline and not a transition - a process that starts while
 * ten sessions are parked says nothing about ten sessions, exactly as it should.
 *
 * THE FOUR WORDS ARE `relay/protocol.ts` `SESSION_STATES`, in its order, and `tests/relay_protocol_test.ts` holds
 * the two lists together. `closed` IS one of them since 2026-11-04 (card t20261104-060017-0253): a session nobody
 * started is a session in a state, the panel draws it, and a state the panel draws is a state the machine says. It
 * was left out of the first version of this file on the argument that a row without a worker has no state at all -
 * which is true of an AGENT and false of a row, and a row is what a person looks at.
 */
import {
  MAX_STATE_NOTIFY_BODY,
  MAX_STATE_NOTIFY_TITLE,
  type NotifyWords,
} from "../relay/protocol.ts";
import type { WorkerStatus } from "../loom/worker/types.ts";

/**
 * THE STATES A SESSION CAN BE IN, and the wire's vocabulary - **THE ROOT WORKER'S OWN WORDS, NOT A PROJECTION OF
 * THEM** (the owner, 2026-11-28: "show the server's word, delete both foldings").
 *
 * `thinking` (a provider call is in flight and it is the only thing outstanding), `running` (the turn is working -
 * a tool executing, a queued message, the gap between two calls), `waiting` (the root is parked in a `wait()` of
 * its own asking: not working, not stopped), `parked` (the last thing that happened was a notice to you - a
 * question, an interrupt, a TTL expiry, a failed compaction - and nothing moves until you answer:
 * `Registry.stalled`), `idle` (a turn ended and nothing is in flight - somebody can give the next instruction) and
 * `closed` (nobody started it, or it was stopped: there is no agent, and the row says so).
 *
 * `busy` USED TO BE ONE OF THE FOUR, and it is the word this list exists to delete. `loom/worker/worker.ts`
 * derives `thinking` and `running` as two real answers - "18 minutes into a provider call" and "wedged" look
 * identical without the first - and this file folded both into `busy`, which the page then folded into `running`
 * a second time. A session that was THINKING said `running`, and no reader could tell which it was. The wire
 * carries the worker's word now and the page draws it; what is left of the projection is `isTurn()`, one line,
 * for the readers that genuinely need a boolean (the banner's predecessor, the panel's Interrupt item).
 *
 * THE TERMINAL WORDS ARE NOT HERE, deliberately: a worker that has stopped is a session with no agent, and that is
 * `closed`. A session's state is not its worker's lifecycle, and the row's own `open`/`running` booleans say the
 * rest.
 */
export const SESSION_STATES = [
  "idle",
  "parked",
  "thinking",
  "running",
  "waiting",
  "closed",
] as const;

/** One of them. Which of them WAKES SOMEBODY is not this file's question, and is not a subset. */
export type SessionState = (typeof SESSION_STATES)[number];

/**
 * IS A TURN IN FLIGHT UNDER THIS WORD? - the projection, in ONE line, for the readers that need a boolean rather
 * than a word.
 *
 * IT IS NOT THE VALUE EVERYTHING ELSE IS BUILT ON, which is what `busy` was: the frame carries the word, the page
 * draws the word, and the two places that genuinely ask a yes/no question - "was a turn in flight" for a banner,
 * "is there something to interrupt" for the panel's menu - derive it from the word, once each, at that reader.
 */
export function isTurn(state: SessionState): boolean {
  return state === "running" || state === "thinking";
}

/**
 * THE ONE SENTENCE PER STATE, in Xiaohu's words on the card, AND IT IS THE BANNER'S BODY NOW (2026-11-12): the
 * machine sends the sentence itself (`bannerWords` below, `relay/protocol.ts` `NotifyWords`), so the words a lock
 * screen prints are chosen HERE. The account used to hold this table's twin (`apps/loom-account/src/deliver.ts`) and
 * printed it for every frame - which is why a `parked` banner said "A turn finished": the edge may not read the state
 * word (`notify-path-reads-no-state-words`), so it had one sentence for every state, and the machine has four. A
 * turn's sentence exists so the vocabulary is whole, not because a phone is ever woken by one.
 */
export const SENTENCES: Record<SessionState, string> = {
  idle: "a turn finished",
  parked: "it waits for input",
  // THE TWO HALVES OF A TURN SAY THE SAME THING TO A LOCK SCREEN, because a banner is about the TURN and not about
  // which of its two states it is in - and nobody is woken by a turn starting anyway (`bannerWords` refuses both).
  thinking: "a turn started",
  running: "a turn started",
  waiting: "it waits for input",
  closed: "the session ended",
};

/**
 * WHAT THE TICK SAW ABOUT ONE SESSION, at one instant. Every field is a fact the machine already keeps -
 * `status` is the worker's own, `stalled` is `Registry.stalled`. Nothing here is derived twice: the caller reads,
 * this file answers with a word.
 *
 * THERE IS NO `busy` FIELD, and its absence is the change: it was `session.busy`, the lossy projection of the very
 * word `status` already carries, and having both is what let one of them be believed over the other.
 */
export interface Observation {
  /** The root worker's own status word, or `closed` for a session that is not loaded. */
  status: WorkerStatus | "closed";
  /** The last thing that happened was a notice to you and nothing is in flight, so it will not move until you
   * answer - a question, an interrupt, a TTL expiry, a quarantined turn, a failed compaction (`Registry.stalled`).
   * NOT a synonym for "failed": an agent that asked something parks exactly the same way. */
  stalled: boolean;
}

/**
 * WHICH OF THE THREE STATES THIS OBSERVATION IS IN, or `undefined` for a session that has no worker to have
 * one.
 *
 * THE BUSY GATE COMES FIRST AND IS NOT A DETAIL: `stalled` stays true while the turn that RESUMES a failed
 * conversation runs - the notice it reads is still the newest thing in the notices file - so without this
 * line a session would be reported parked in the middle of the very turn that is already handling it.
 *
 * A STALLED CONVERSATION IS NOT `idle` even when its status word reads `idle`: the failure is the truth the
 * person needs, and `parked` is what says so.
 */
export function stateOf(o: Observation): SessionState {
  // THE ROOT'S OWN WORD, FIRST AND UNCHANGED - that is the whole of this function now. `thinking` and `running` are
  // two answers and both are passed through: folding them is the defect this replaced.
  if (o.status === "closed") return "closed";
  if (o.status === "thinking") return "thinking";
  if (o.status === "running") return "running";
  if (o.status === "waiting") return "waiting";
  // A TERMINAL WORKER IS A SESSION WITH NO AGENT: the root's record outlives its process for a moment, and `closed`
  // is what the row says about a session nobody can send to.
  if (o.status === "exited" || o.status === "failed" || o.status === "stopped") return "closed";
  // AND THE STALL, which is this file's own fact and not the worker's: a root that is `parked` or `idle` while the
  // last thing that happened was a notice to you is STOPPED UNTIL YOU ANSWER, and that is what the row must say. The
  // order is the old one and it matters: a turn in flight that has not failed yet is not parked, even while an older
  // failure is still in the registry (`Registry.stalled` clears on the next turn) - which is why the words above are
  // returned before this line is reached.
  if (o.stalled) return "parked";
  return "idle";
}

/**
 * ONE LINE, WHATEVER ARRIVED - the shape rule, applied to both of a banner's strings before either is cut.
 *
 * Every control character and every run of whitespace becomes ONE space, and the ends are trimmed. That is exactly the
 * treatment the edge's own `sessionNameOf` gave the session's name until 2026-11-12, and it moved here for the same
 * reason the rest of the copy did: the edge prints `notify.title` and `notify.body` VERBATIM now and owns no copy of
 * either, so a flattener on the edge would be a second place that knows what a banner is - a second copy of one rule,
 * which is a second thing to be wrong. THE WIRE CANNOT DO THIS EITHER: it bounds each string's LENGTH
 * (`relay/protocol.ts` `MAX_STATE_NOTIFY_TITLE` / `_BODY`) and has no opinion about its SHAPE, so a name holding a
 * newline passes every check on the way out and wraps the banner at the lock screen - the 2026-11-01 complaint, back
 * the week the edge stopped flattening. One function, one place, and it is the place that chooses the words.
 */
function flatten(text: string): string {
  // `\s` is every whitespace JavaScript knows, INCLUDING the Unicode line and paragraph separators (`\u2028`/29) and
  // the no-break spaces - none of which are control characters. `\p{Cc}` is every control character: `\t`, `\n`,
  // `\r`, and the ones a terminal moves a cursor with (ESC, BEL), which no whitespace class covers. A run of either,
  // or of a mixture, is one space; the trim is what stops a leading newline becoming a leading space.
  return text.replace(/[\s\p{Cc}]+/gu, " ").trim();
}

/** ONE TRANSITION, as the wire takes it: the session, the state that just began, and when. */
export interface Transition {
  readonly session: string;
  readonly state: SessionState;
  /** The instant this state began, ms since epoch - `since` in the frame, and the panel's own clock. */
  readonly since: number;
  /** THE BANNER'S TWO STRINGS, when somebody should be told - absent when nobody should (`bannerWords`). */
  readonly notify?: NotifyWords;
}

/**
 * WHETHER THIS TRANSITION IS WORTH A PERSON'S ATTENTION, AND IN WHAT WORDS - the ONE place that decision is taken.
 *
 * It lives here, on the machine, because it is a fact about a conversation and not about a socket: `idle` (a turn
 * ended, so the next move is the person's) and `parked` (the last thing that happened was a notice to you, so nothing moves until you answer - a question, an interrupt, a TTL expiry, a quarantined turn, a failed compaction: `Registry.stalled`) are the two states
 * where somebody has something to do. A turn starting - `thinking` or `running` - is nothing to act on, and `closed`
 * is a session leaving, which is a row's news and not a lock screen's. ABSENT IS THE ANSWER for those, which is why
 * the frame carries no `notify` at all.
 *
 * THE COPY IS THE MACHINE'S TOO, BOTH HALVES OF IT: the TITLE is the session's own name, or the id when it has none -
 * a banner that says nothing is a banner a person cannot place - and the BODY is `SENTENCES[state]`, the one sentence
 * that says what happened. Until 2026-11-12 the edge printed the body from one constant of its own, so a `parked`
 * banner (the machine stopped until somebody answers) arrived saying "A turn finished"; the edge may not read the
 * state word, so the words have to come from here (`relay/protocol.ts` `NotifyWords`).
 */
export function bannerWords(
  state: SessionState,
  session: string,
  name: string,
  // NOT OPTIONAL, AND `undefined` IS AN ANSWER RATHER THAN AN ABSENCE: a banner announces a TRANSITION, so a
  // caller that cannot say which state this one replaces has no banner to ask for. Required, so a new call site
  // is made to think about it instead of inheriting a silence that looks like a decision.
  was: SessionState | undefined,
  // THE REASON, WHEN THE MACHINE HAS ONE (the owner, 2026-11-12: `既然loombot会自己决定发什么，那notify完全可以看
  // 原因啊`). `parked` is not only a failure: it is "the last thing that happened was a notice to you", and while
  // `SENTENCES.parked` says the generic sentence, the notice ITSELF says why - "the turn failed: rate limit", "the
  // agent asked a question". So the words come from the notice when there is one, and the sentence is the fallback.
  reason?: string,
): NotifyWords | undefined {
  if (state !== "idle" && state !== "parked") return undefined;
  // **ONE BANNER PER TURN, AND ONLY EVER FOR A TURN** (the owner: 2026-11-09 `idle跳parked就不发`, and 2026-11-12
  // `loombot启动的时候会推送a turn finished`). A banner says a TURN FINISHED, so the state it came from has to be
  // one a turn runs in - `isTurn` below, which is `thinking` or `running` - and nothing else. Every other predecessor
  // is refused, and each is a different reason rather than one rule spelled several ways:
  //
  //   `idle`/`parked` - the `parked` that follows a turn's `idle` inside the same turn (the agent asking
  //                     something) is the SAME news arriving again, so one banner per turn and not two;
  //   `undefined`     - **THE FIRST LOOK IS NOT A TRANSITION.** A state seen for the first time is a process that
  //                     has just started, or a session it has just adopted: nothing was observed to finish, so
  //                     nothing here may claim that something did;
  //   `closed`        - **AN OPENING IS NOT A TURN.** `registry.adopt` gives every folder on disk a row with no
  //                     agent at boot ("on the panel, not loaded"), so the last observation of a restored session
  //                     before the first tick is `closed`, and `closed -> idle` is somebody OPENING it - which is
  //                     the banner the owner got on starting loombot, saying a turn finished about a turn that
  //                     never ran.
  if (was === undefined || !isTurn(was)) return undefined;

  // BOTH STRINGS ARE FLATTENED TO ONE LINE FIRST, THEN CUT - the order matters and both halves are the machine's:
  // the SHAPE (`flatten` above, one line whatever arrived) and the LENGTH (the wire's own two bounds, so the machine
  // decides the copy and the wire only enforces the caps, `relay/protocol.ts` `MAX_STATE_NOTIFY_TITLE` and `_BODY`).
  // Flattening AFTER the cut would spend the title's 160 characters on whitespace and hand back a title that is
  // entirely spaces - refused below as no banner at all - for a session that has a perfectly good name.
  const title = flatten(name.trim() === "" ? session : name.trim()).slice(
    0,
    MAX_STATE_NOTIFY_TITLE,
  );
  // A TITLE THAT IS STILL EMPTY IS NO BANNER AT ALL: the wire refuses an empty string, so a frame built from one
  // would be dropped rather than sent, and a banner with no title is a banner a person cannot place.
  if (title === "") return undefined;
  // THE NOTICE'S OWN SENTENCE WHEN THERE IS ONE, AND ONE FLATTENING FOR BOTH CASES: a reason that flattens
  // to nothing is no reason, and the generic sentence is then the honest answer.
  const said = reason === undefined ? "" : flatten(reason);
  const body = said === "" ? flatten(SENTENCES[state]) : said;
  return { title, body: body.slice(0, MAX_STATE_NOTIFY_BODY) };
}

/**
 * THE LAST STATE REPORTED PER SESSION, stepped once per tick by the caller.
 *
 * A FRAME IS A TRANSITION AND NOT A STATE: `step` answers `null` for the tick after the first one that saw the
 * same word, which is the whole of the "no repeated frames for the passage of time" rule. There is no timer,
 * no window and nothing stored anywhere but this map: an episode is not a thing any more, because the frame
 * that opened it was the announcement and the frame that closes it is the next one.
 */
export class SessionStates {
  /** session id -> the state last reported for it, and when it began. A session with no worker is absent. */
  readonly #last = new Map<string, Transition>();

  /**
   * STEP ONE SESSION and answer the transition, or `null` when there is none.
   *
   * `now` IS THE CALLER'S CLOCK (this module still holds none): it becomes `since` exactly when the state
   * changed, so the number the panel reads is the tick that saw the change and not the tick that read it. A
   * BASELINE gets its `since` too, because the row's snapshot states one and the passage of time is the
   * panel's to draw.
   */
  step(id: string, o: Observation, now: number): Transition | null {
    const state = stateOf(o);
    if (state === undefined) {
      // NO WORKER, NO STATE: the session is out of the vocabulary while it is closed, and the row says
      // `closed` by itself. Forgetting it is what makes the next opening a baseline rather than a frame that
      // announces a state the panel could have read from the row it is drawing.
      this.#last.delete(id);
      return null;
    }
    const was = this.#last.get(id);
    if (was !== undefined && was.state === state) return null;
    const at: Transition = { session: id, state, since: now };
    this.#last.set(id, at);
    // THE FIRST STATE OF A SESSION IS A BASELINE: a process that comes up beside ten idle sessions announces
    // none of them, and the row's snapshot is where a reader gets those ten. Every change AFTER it is a frame.
    return was === undefined ? null : at;
  }

  /** Every session this tracker is holding a state for, so the caller can drop the ones that are gone. */
  get ids(): Iterable<string> {
    return this.#last.keys();
  }

  /**
   * THE STATE ONE SESSION IS IN, for the row's snapshot (`registry.list`) - or `undefined` for a session
   * this tracker has never observed, which is a row drawn without a dot until the next tick.
   *
   * A SNAPSHOT AND NOT A SECOND ANNOUNCEMENT: this is the answer a page gets when it READS, and it is the same
   * function (`stateOf`) that produced every frame. What it can never do is cause a frame - `Registry` keeps
   * it out of the row's `rev` for exactly that reason.
   */
  snapshot(id: string): { readonly state: SessionState; readonly since: number } | undefined {
    const at = this.#last.get(id);
    return at === undefined ? undefined : { state: at.state, since: at.since };
  }

  /** Drop a session that no longer exists - an id is never reused, so an entry kept is an entry kept forever. */
  forget(id: string): void {
    this.#last.delete(id);
  }
}
