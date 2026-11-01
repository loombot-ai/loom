/**
 * THE DECISION LAYER FOR PUSH NOTIFICATIONS (card t20261025-042734-8733) - the one place that owns
 * whether a state change wakes the person, and the one place that can be tested without a machine,
 * a socket or a push service.
 *
 * THE TAXONOMY IS THE WHOLE OF THE RISK, and it is deliberately tiny. Exactly THREE states are
 * CLASSIFIED - and since 2026-10-30 exactly ONE of them notifies (`NOTIFY_ON`, the owner's one trigger):
 * the other two are still named here because the panel and the tick read them, and because a later decision
 * to alert on one has to be able to say WHICH. The three that NEED A PERSON:
 *
 *   `finished`  a turn ENDED - the session is `idle` with nothing in flight: nothing will move until
 *               somebody says something. This is "the task is done".
 *   `parked`    the last turn FAILED and will not retry itself - `Registry.stalled`, the same predicate
 *               the panel's dot reads. This is "the turn failed and needs you".
 *   `asked`     A MESSAGE ARRIVED for this session and NOTHING WAS RUNNING when it landed (the owner's rule,
 *               2026-10-31: every message, idle or parked, and nothing while busy). This is "a decision is
 *               waiting", and it is an EVENT rather than a state: see `Observation.arrival` and
 *               `NotifyDecider`'s arrival branch, because that difference is the whole of card
 *               t20261101-022930-f840. WHAT IS STILL PROVISIONAL, and deliberately, is the NOISE - a receipt
 *               notifies like a question, and a message the agent answers in two seconds notifies like one
 *               nothing picks up; that rule is written down in `#arrived`.
 *
 * NEVER notified, and this is what the list is FOR: streaming, busy, a refused dial, the machine
 * absent, a reconnect - every one of those is a moment that has already proved transient (cards 2804
 * and 934f are the precedents), and a notification is worse than a sentence when it is wrong, because
 * it wakes a person. The classification below cannot reach them: `running` and `thinking` are not
 * `idle`, a refused dial appends a harness notice (which un-asks the conversation and parks it - the
 * `parked` sentence, not a fourth one), and a reconnect changes no state this layer reads.
 *
 * THE THREE RULES THIS FILE OWNS, in the order the card gives them, and THE ONE THAT LEFT (t20261028-041748-2963):
 *
 *   GRACE          a state must still hold when the grace is out. A state that heals inside it produces
 *                  NOTHING - there was no event to report. GRACE_MS is 6.5s and the number is not
 *                  "~5s" for one reason: the card's own example is "the parked that heals in six
 *                  seconds produces nothing", and a 5s window would notify at 5s over a state that
 *                  died at 6. 6.5s covers that example with margin and stays under 934f's 8s
 *                  wall-clock deadline, which is the same lesson measured on the page.
 *   DEDUPE         one notification per EPISODE - one continuous hold of one state. Two observations
 *                  of the same state are one episode and one notification; a state that is left and
 *                  re-entered is a new episode and may notify again, because two turns that finish are
 *                  two things worth being told about.
 *   NO QUIET HERE  THERE IS NO QUIET RULE IN THIS FILE, and its absence is the rule (card t20261028-041748-2963,
 *                  Xiaohu's own decision: 'suppressing messages is the service worker's job, not a heartbeat's').
 *                  It used to be here - QUIET_TTL_MS, an `Observation.watched` fed by the page's ten-second "I am
 *                  being looked at" report, and a due episode that was CONSUMED when a page was watching. The
 *                  page no longer reports anything to this machine, and this machine no longer asks: the service
 *                  worker suppresses a notification for exactly one case - a VISIBLE client that told it, out of
 *                  its own mouth, that it is showing THIS session - and it shows every other one. That is why
 *                  an observation has no `watched` field: a decider that cannot be told cannot be silent by
 *                  accident, and the fallback belongs where the answer is knowable.
 *   THE FORMAT     title "loom", the MACHINE name, body `<session name> - <sentence>`, and the session name as the
 *                  thread/collapse id. NO TRANSCRIPT CONTENT EVER LEAVES THE MACHINE, and since 2026-10-31 that is
 *                  a property of the DECISION rather than of a formatter: a `Decision` is a session ID and one of
 *                  three state words, so there is no parameter a transcript could travel in.
 *
 * WHICH OF THESE THE HOSTED PATH USES, because it reads as if all of it left the machine (card
 * t20261028-040757-2093). It does not. A `Decision` - a session ID and one of three state words - is the whole of
 * what this machine says, and SINCE 2026-10-31 IT GOES TO THE ACCOUNT (card t20261031-213512-50fb, commit
 * `5c90666`): `notify_account.ts` POSTs it to `/devices/<id>/notify`, the account resolves the person from that
 * device row and sends to every subscription that person has, and the words a person reads are applied there. NO
 * PAYLOAD IS FORMATTED ON THIS MACHINE: the self-hosted key, its send and the formatter that shaped its body are
 * deleted (commit `4b932fc` - push is a loombot account feature), and a machine with no account sends nothing.
 * The relay's notify frame is still in the tree (`relay/protocol.ts` `encodeNotifyFrame`, `relay/dial_out.ts`
 * `notify`) and the tick does NOT take that road: `routes.ts` `notifyHosted` is the one sender.
 *
 * THIS FILE IS PURE: no clock, no socket, no fetch, no config. The caller (`routes.ts`'s tick) reads
 * the machine and hands in an `Observation` with `now`; everything this file returns is a decision.
 */

import type { WorkerStatus } from "../loom/worker/types.ts";

/** How long a state must hold before it is believed. See the header for the number. */
export const GRACE_MS = 6500;

/** The three things a person can be told about, and nothing else. Which of them WAKES somebody is `NOTIFY_ON`. */
export type NotifyState = "finished" | "parked" | "asked";

/**
 * WHAT A SNAPSHOT CAN BE IN: the two states a tick can read off the machine. `asked` is NOT one of them any
 * more (card t20261101-022930-f840): it is an EVENT - a message ARRIVED while nothing was running - so it is
 * decided in `step` from `Observation.arrival`, and `classify` never answers it. Keeping it in `NotifyState`
 * deleting it is what lets a `Decision` and `SENTENCES` name the one thing this feature is for.
 */
export type SnapshotState = Exclude<NotifyState, "asked">;

/** The one sentence per state, in Xiaohu's words on the card. The body is `<session> - <sentence>`. */
export const SENTENCES: Record<NotifyState, string> = {
  finished: "a turn finished",
  parked: "the turn failed and needs you",
  asked: "a decision is waiting",
};

/** The notification's title, fixed: the machine and the session are the other two lines. */
/**
 * **THE ONE TRIGGER** (owner's decision, 2026-10-30; card t20261031-213512-50fb).
 *
 * `classify` below still answers which of the three states a session is in, because all three are REAL - the
 * panel draws them, the tick reads them, and a machine that could not name them would be a machine that could
 * not say what is happening. This constant is the separate question of which of them WAKES SOMEBODY, and the
 * owner's answer is exactly one:
 *
 *     "an agent has parked and is waiting for you. Nothing else - not a finished turn, not an error, not a
 *      restart. It is the only event that is wasted if nobody looks, and anything else becomes noise, and
 *      noise gets switched off."
 *
 * MAPPED ONTO THE THREE: a finished turn is `finished`, an error is `parked` (`Registry.stalled` - the turn
 * failed and will not retry), and a restart is the BASELINE below (a state already in force when the decider
 * first looks is not news). The one that is left is `asked`: A MESSAGE ARRIVED for this session while nothing
 * was running, and nobody has been told yet. That is the park this feature exists for: nothing will move the
 * session until somebody looks. IT IS AN EVENT, NOT A STATE (2026-10-31): press Save in a viewer and the
 * message that Save sends is what wakes you, so the decision is made when it LANDS rather than by reading the
 * conversation's newest entry back - and the noise control is the session's own `busy` at that instant.
 *
 * CHANGING THE PRODUCT IS CHANGING THIS LINE, and `tests/loomd_notify_test.ts` pins both the value and the
 * events it excludes, so a later edit is a deliberate act with a red test rather than a drift.
 */
export const NOTIFY_ON: readonly NotifyState[] = ["asked"];

/**
 * ONE MESSAGE ARRIVING, AS THE ARRIVAL IT WAS (card t20261101-022930-f840). `Registry` counts these per
 * session at the instant each message lands on the session's own queue, so nothing here is read back out of
 * the conversation: a message is what STARTS a turn, and the agent's own entry lands after it, so "the newest
 * entry is the message" is false by construction (`Registry.askWaiting`'s `at(-1)`, the dead end this replaced).
 *
 * `busy` IS THE OWNER'S CONDITION, captured where it is still true: `Session.busy` - a turn in flight - AT THE
 * ARRIVAL. It is the same field `Observation.busy` carries, so there is one vocabulary and no second notion of
 * idle anywhere in this feature.
 */
export interface Arrival {
  /** How many messages have landed on this session's queue since this loomd started: one per arrival. */
  readonly count: number;
  /** When the newest one landed (the machine's clock, at the push). */
  readonly at: number;
  /** Who sent it: `user`, or the id of the worker that spoke. */
  readonly from: string;
  /** What kind of message it was - see `MessageArrival` in `loom/worker/types.ts`. */
  readonly kind: "input" | "output" | "handoff";
  /** For an `output`: which of the agent's own things spoke (a repl, a shell worker, an MCP server). */
  readonly source?: "repl" | "shell" | "mcp";
  /** A turn in flight at that instant (`Session.busy`). FALSE IS "idle or parked, nothing running". */
  readonly busy: boolean;
}

/**
 * WHAT THE TICK SAW ABOUT ONE SESSION, at one instant. Every field is a fact the machine already
 * keeps - `status` and `busy` are the worker's own, `stalled` is `Registry.stalled`, `arrival` is the
 * count `Registry` took at each arrival. Nothing here is derived twice: the caller reads, this file decides.
 * NOTHING HERE IS A PAGE'S WORD, which is what this interface stopped having a field for (card
 * t20261028-041748-2963).
 */
export interface Observation {
  /** The root worker's own status word, or `closed` for a session that is not loaded. */
  status: WorkerStatus | "closed";
  /** A turn is in flight (`running` or `thinking` - the lossy projection the frame already carries). */
  busy: boolean;
  /** The last turn failed and will not retry itself (`Registry.stalled`). */
  stalled: boolean;
  /** The newest message that landed on this session's queue - or undefined when none has. */
  arrival?: Arrival | undefined;
}

/**
 * WHICH OF THE TWO STATES THIS OBSERVATION IS IN, or none. The order IS the precedence, and a stalled
 * conversation is not `finished` even when its status word reads `idle` - the failure is the truth the
 * person needs, and `stalled` is what says it.
 *
 * IT NO LONGER ANSWERS `asked`, AND THAT IS THE FIX (card t20261101-022930-f840): "is an app's ask the
 * newest thing here" was asked of a snapshot and could never be true, because a message arrives as the thing
 * that starts a turn and the agent's entry follows it. An arrival is not a state to be observed; `step` reads
 * it from `Observation.arrival` and decides there.
 */
export function classify(o: Observation): SnapshotState | undefined {
  if (o.stalled) return "parked";
  if (o.status === "idle" && !o.busy) return "finished";
  return undefined;
}

/** A decided notification: the session it is about and the state that held. THE FORMAT IS APPLIED WHERE THE WORDS
 * ARE WRITTEN (the account's side, on the hosted road), so a decision never carries text of its own - and it is
 * exactly what crosses the wire (`relay/protocol.ts` `NotifyAsk`). */
export interface Decision {
  session: string;
  state: NotifyState;
}

// THE SELF-HOSTED PAYLOAD'S FORMAT STOOD HERE - `formatNotification`, and `NotificationBody` with it - AND IS
// DELETED (2026-10-31, commit `4b932fc`: push is a loombot account feature). It had exactly one caller, the send
// this machine no longer makes, and that whole path went with it. THE PRIVACY LINE IT GUARDED IS STILL GUARDED,
// one layer out and by construction: a `Decision` above is a session ID and one state word, and
// `tests/loomd_notify_account_test.ts` pins the account's body as exactly three fields, none of which a
// transcript could reach.

/**
 * THE EPISODES OF EVERY SESSION, stepped once per tick.
 *
 * An EPISODE is one continuous hold of one state. It opens when a session enters a notify-state, and
 * it can produce AT MOST ONE notification, at the first tick at or after `enteredAt + GRACE_MS` - by
 * which tick the state has had to survive every observation in between, which is the grace. The
 * episode closes when the state is left (for another state or for none); a later re-entry is a new
 * episode with its own grace and its own notification.
 *
 * The tick drives it rather than a timer: the caller already wakes 250ms for the sockets, and a check
 * per tick is STRICTER than a check at one instant - a state must hold through the whole window, not
 * merely at its end. The cost of that strictness is the tick's own granularity (a notification lands
 * within 250ms of its grace being out), which is nothing against a 6.5s window.
 *
 * AN ARRIVAL IS NOT AN EPISODE (card t20261101-022930-f840). A message has ALREADY arrived, so there
 * is nothing to hold through a window and nothing that can heal: `#arrived` speaks on the tick that first
 * sees the delivery, and its dedupe is the delivered COUNT rather than a state's continuity. The two halves
 * therefore answer different questions - "did something arrive that nobody has spoken about" and "is a
 * state still true" - and both end in one `Decision` each.
 */
export class NotifyDecider {
  /** One entry per session that is IN a notify-state, keyed by session id. */
  readonly #episodes = new Map<
    string,
    { state: NotifyState; enteredAt: number; notified: boolean }
  >();
  /** The sessions this decider has observed at least once - the baseline. */
  readonly #seen = new Set<string>();
  /**
   * ONE ENTRY PER SESSION THAT HAS HAD AN APP REPORT: how many of its arrivals this decider has SPOKEN
   * about. That number is the whole dedupe of the arrival path - a message is one delivery, so it is one
   * notification, and a session's replies, compactions and transcripts cannot make it speak twice.
   *
   * IT IS NOT THE BASELINE `#seen` PROTECTS. A count here is this loomd process's own tally of arrivals
   * (`Registry` counts them as they land on the queue), so there is no such thing as "a message that
   * was already here when the decider first looked": every number in it arrived after this process started,
   * and a restart cannot replay one.
   */
  readonly #spoken = new Map<string, number>();
  /** Which states may speak. `NOTIFY_ON` in production, and see the constructor for why it can be given. */
  readonly #on: readonly NotifyState[];

  /**
   * `on` IS `NOTIFY_ON` FOR EVERY CALLER THAT MATTERS, and the parameter exists for one kind of caller: the
   * tests that pin the episode machinery. The owner's one line names exactly one thing and that thing is an
   * arrival, so without this the grace and the dedupe could not be driven at all - a test would have to wait
   * for a product change to exercise them. Production passes nothing, and `step` reads the same list for the
   * arrival and for the states so the two can never disagree about what may wake somebody.
   */
  constructor(on: readonly NotifyState[] = NOTIFY_ON) {
    this.#on = on;
  }

  /**
   * Every session this decider is holding ANYTHING about - an episode, or a count of arrivals it has spoken
   * for - so the caller can drop the ones that are gone.
   *
   * BOTH MAPS, not only the episodes: a session deleted after an arrival and before any state would
   * otherwise leave its watermark here for the life of the process, and a set that only ever grows is a leak
   * the delete route cannot see.
   */
  get ids(): Iterable<string> {
    return new Set([...this.#episodes.keys(), ...this.#spoken.keys()]);
  }

  /**
   * Observe one session at `now`; answer with the notifications that are DUE (usually none).
   *
   * THE ARRIVAL IS DECIDED FIRST AND ON ITS OWN TERMS (`#arrived`): a message that landed since the last tick
   * is one notification, now, whatever `status` and `busy` say. Everything after it is the state machine,
   * which is what `NOTIFY_ON` guards for the states - and the one state it names today (`asked`) is decided
   * above, so the machine below runs and says nothing until an owner puts a state in that line.
   */
  step(id: string, o: Observation, now: number): Decision[] {
    const said: Decision[] = [];
    if (this.#arrived(id, o.arrival)) said.push({ session: id, state: "asked" });
    // WHICH STATES ARE ALERTED ON IS `NOTIFY_ON`'S QUESTION, AND A STATE THAT IS NOT ONE IS TREATED AS NO
    // STATE AT ALL: no episode is opened, nothing is believed through a grace, and a session holding it can
    // never speak. It is still CLASSIFIED (the panel's row reads the same `classify`), so the two questions
    // stay separate and one of them is a constant.
    const classified = classify(o);
    const state = classified !== undefined && this.#on.includes(classified)
      ? classified
      : undefined;
    const held = this.#episodes.get(id);
    if (!this.#seen.has(id)) {
      // THE BASELINE: the first time a session is observed, the state it is ALREADY in is not news.
      // A loomd that has just restarted holds a dozen idle sessions and a parked one or two, all of
      // them states that were in force before this process existed - and a restart that woke the
      // person about every one of them would be the notification feature teaching the person to
      // disable the notification feature. The state is recorded as already spoken for, so leaving it
      // and re-entering it later is the transition that notifies.
      this.#seen.add(id);
      if (state !== undefined) {
        this.#episodes.set(id, { state, enteredAt: now, notified: true });
      }
      // AN ARRIVAL AT THE FIRST LOOK STILL SPEAKS: the baseline is about a STATE that was already in force,
      // and an arrival's count is this process's own tally - see `#spoken`.
      return said;
    }
    if (state === undefined) {
      // The state was left. Whether it notified or not, its moment is gone: a state that healed
      // inside the grace produces nothing, and one that notified is not re-told for holding on.
      if (held) this.#episodes.delete(id);
      return said;
    }
    if (held && held.state === state) {
      // THE SAME EPISODE: at most one notification, and only once the grace is out. The state still
      // holds by construction - this observation just classified it - so the only questions left are
      // has the grace been survived, has it already spoken, and is anybody looking.
      if (held.notified || now - held.enteredAt < GRACE_MS) return said;
      held.notified = true;
      // AND IT IS DUE. WHETHER THE PERSON IS LOOKING AT THIS SESSION IS NOT THIS FILE'S QUESTION (card
      // t20261028-041748-2963): the service worker decides that, from a client it can see that has told it which
      // session it is showing, and every case it cannot decide notifies. A machine that asked would need a
      // heartbeat, and a heartbeat is exactly what the card deleted.
      said.push({ session: id, state });
      return said;
    }
    // A NEW EPISODE: the session entered a notify-state it was not in (or its state changed kind -
    // a turn that fails while a wait is under way is a different sentence). The grace starts now.
    this.#episodes.set(id, { state, enteredAt: now, notified: false });
    return said;
  }

  /**
   * A MESSAGE ARRIVED AND NOTHING WAS RUNNING, SO THE PERSON IS TOLD. **THIS IS THE WORKING VERSION OF THE
   * RULE** - the owner's, of 2026-10-31, in his words: 每个消息如果是 idle 或者 parked 就可以通知对吧? - every
   * message arriving for a session that is idle or parked notifies, and while it is busy nothing is sent (that
   * is the noise control, and it costs no clock).
   *
   * WHICH PREDICATE IS READ, in one sentence: `Arrival.busy`, which is `Session.busy` at the instant the
   * message landed - "a turn is in flight", the SAME field `Observation.busy` carries and the same question
   * `classify` answers, so `false` is exactly the tree's `finished` (status `idle`) or `parked` (the last turn
   * failed, `Registry.stalled`). No status word is compared here, no clock is read, and there is no second
   * notion of idle anywhere in this feature.
   *
   * `busy` IS THE ARRIVAL'S, NOT THE TICK'S, and that is not a detail: the arrival is what starts the turn, so
   * 250ms later the agent is `thinking` and every report would be suppressed by the turn it caused. The session
   * reads it at the push (`loom/session.ts`) and it travels with the message.
   *
   * THE OWNER'S ONE EXCLUSION, and the tree CAN tell: a message the person typed in the panel arrives as
   * `kind: "input"` from `user` - the queue's own `from`/`kind` (`loom/worker/types.ts` `Input`), which is the
   * sender, not a guess made from the text. Notifying somebody about the sentence they just wrote is the one
   * piece of noise that is wrong even under "ignore noise", so it is excluded HERE rather than by a second
   * detector somewhere else.
   *
   * ONE PER ARRIVAL, AND THE COUNT IS THE DEDUPE. `Registry` counts arrivals as they land, so `count` answers
   * "how many messages has this session had" and the watermark answers "which of them have been spoken for":
   * a second tick over the same number says nothing, and two messages are two notifications. THE ARRIVAL IS
   * CONSUMED WHATEVER THE ANSWER - a message that arrived while the agent was busy is not saved up and
   * delivered when it goes quiet, because it is that turn's input and the turn has it.
   *
   * NO GRACE, AND THAT IS THE DIFFERENCE FROM THE STATE PATH: a message has already arrived, so no window can
   * tell you anything about it - the grace asks "is this still true", which is the right question for a state
   * and a meaningless one for an event that has been delivered.
   *
   * WHAT IS DELIBERATELY DEFERRED, so a later reader does not take it for an oversight. This rule cannot tell
   * a report ASKING A PERSON SOMETHING from a RECEIPT (`saved`, `closed`, `idle`), and it cannot tell a
   * message the agent answers within seconds from one nothing picks up: both are noise, and both were
   * deferred on purpose (先把推做好，不用管噪音 - make the push work first). The narrowing when it comes is
   * two changes in this method's neighbourhood, not a redesign: name the app methods that ASK (a report with
   * a question in it) instead of every arrival, and give an arrival a grace - one that the agent answering
   * inside it closes - which is what this file's episode machinery already does for states.
   */
  #arrived(id: string, arrival: Arrival | undefined): boolean {
    const acted = this.#spoken.get(id) ?? 0;
    if (arrival === undefined || arrival.count <= acted) return false;
    this.#spoken.set(id, arrival.count);
    // `NOTIFY_ON` STILL DECIDES WHETHER THIS KIND OF EVENT MAY WAKE ANYBODY: the arrival IS the `asked`
    // decision, so a machine whose one line does not name `asked` sends nothing.
    if (!this.#on.includes("asked")) return false;
    // THE PERSON'S OWN MESSAGE IS NOT NEWS: they are looking at the page they typed it on.
    if (arrival.kind === "input" && arrival.from === "user") return false;
    // AND NOTHING WAS RUNNING WHEN IT LANDED - the owner's condition, read off the arrival.
    return !arrival.busy;
  }

  /**
   * Drop one session's episode - a session that was deleted, or is being closed, owes nothing.
   *
   * THE ARRIVAL WATERMARK GOES WITH IT, and only ever here: it is per-session state for a session that no
   * longer exists. A session that is merely CLOSED keeps its count, because `Registry`'s tally is the
   * process's and a re-opened session's next message must still be newer than the last one spoken about.
   */
  forget(id: string): void {
    this.#episodes.delete(id);
    this.#spoken.delete(id);
  }
}
