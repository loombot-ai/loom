/**
 * THE DECISION LAYER FOR PUSH NOTIFICATIONS (card t20261025-042734-8733) - the one place that owns whether a
 * state change wakes the person, and the one place that can be tested without a machine, a socket or a push
 * service.
 *
 * WHAT WAKES SOMEBODY IS THE STATE, NOT AN ARRIVAL (owner, 2026-11-01: 我不是一直说 parked/idle 就推送吗? …
 * 通知的目的是告诉用户可以接受新指令了或者需要新指令不是吗). Two states need a person, and both are states of the
 * CONVERSATION rather than things that pass through it:
 *
 *   `finished`  a turn ENDED - the session is `idle` with nothing in flight: nothing will move until somebody
 *               says something. This is "done, it is your turn".
 *   `parked`    the last turn FAILED and will not retry itself - `Registry.stalled`, the same predicate the
 *               panel's dot reads. This is "the turn failed and it needs you".
 *
 * WHILE A TURN IS IN FLIGHT NOTHING IS SENT, and that is the whole noise control: a person can act on neither
 * state while something is running, and a banner over a turn that is about to speak for itself is the noise
 * that gets a feature switched off.
 *
 * NOBODY'S IDENTITY IS A TERM HERE, and that is a property of what an observation IS rather than a rule about
 * it: three facts about the session - its status word, whether a turn is in flight, whether the last one failed
 * - and not one of them says WHO spoke. A person who typed the instruction is not owed a silence, and one who
 * walked away from the page is exactly who this is for: the turn their message starts ends `finished` like any
 * other. Whether a screen is showing this conversation is the SERVICE WORKER's question, and it answers it from
 * a client that told it so.
 *
 * NEVER notified, and this is what the list is FOR: streaming, busy, a refused dial, the machine absent, a
 * reconnect - every one of those is a moment that has already proved transient (cards 2804 and 934f are the
 * precedents), and a notification is worse than a sentence when it is wrong, because it wakes a person. The
 * classification below cannot reach them: a turn in flight carries `busy` whatever its status word says, a
 * refused dial appends a harness notice (which parks the conversation - the `parked` sentence, not a third one),
 * and a reconnect changes no state this layer reads.
 *
 * THE THREE RULES THIS FILE OWNS, in the order the card gives them, and THE ONE THAT LEFT (t20261028-041748-2963):
 *
 *   GRACE          a state must still hold when the grace is out. A state that heals inside it produces
 *                  NOTHING - there was no event to report. GRACE_MS IS ONE SECOND, and it is that small because
 *                  of the one thing it is for now (card t20261101-172149-c04c): ABSORBING A FOLLOW-UP - a
 *                  session that goes idle for 300ms and is busy again in the same instant must not ring twice.
 *                  It was 6.5 seconds, and that number was sized for a world where the only thing that could
 *                  suppress a notification was a stored flag on the relay saying a browser was visible, so the
 *                  window had to be long enough for somebody to look at the screen inside it - and every "it is
 *                  your turn" paid the whole six and a half seconds. Suppression is now an ACKNOWLEDGEMENT OF
 *                  THE MESSAGE ITSELF: the relay numbers what it hands the page, the page names the number it
 *                  saw, and the gate compares two ids. Nothing here has to wait for a person any more, so the
 *                  number a person actually feels - the delay before their phone rings - loses five and a half
 *                  seconds. A MACHINE THAT DIES RIGHT AFTER PARKING STILL DELIVERS NOTHING, unchanged and the
 *                  reason the machine is the sender at all: the intent is written here before the grace, and the
 *                  grace only says WHEN (`routes.ts` `notifyRelay`).
 *   DEDUPE         one notification per EPISODE - one continuous hold of one state. Two observations of the
 *                  same state are one episode and one notification; a state that is left and re-entered is a
 *                  new episode and may notify again, because two turns that finish are two things worth being
 *                  told about.
 *   NO QUIET HERE  THERE IS NO QUIET RULE IN THIS FILE, and its absence is the rule (card t20261028-041748-2963,
 *                  Xiaohu's own decision: 'suppressing messages is the service worker's job, not a heartbeat's').
 *                  It used to be here - QUIET_TTL_MS, an `Observation.watched` fed by the page's ten-second "I am
 *                  being looked at" report, and a due episode that was CONSUMED when a page was watching. The
 *                  page no longer reports anything to this machine, and this machine no longer asks: the service
 *                  worker suppresses a notification for exactly one case - a VISIBLE client that told it, out of
 *                  its own mouth, that it is showing THIS session - and it shows every other one. That is why an
 *                  observation has no `watched` field: a decider that cannot be told cannot be silent by
 *                  accident, and the fallback belongs where the answer is knowable.
 *   THE FORMAT     title "loom", the MACHINE name, body `<session name> - <sentence>`, and the session name as the
 *                  thread/collapse id. NO TRANSCRIPT CONTENT EVER LEAVES THE MACHINE, and since 2026-10-31 that is
 *                  a property of the DECISION rather than of a formatter: a `Decision` is a session ID and one of
 *                  two state words, so there is no parameter a transcript could travel in.
 *
 * WHICH OF THESE THE ROAD CARRIES, because it reads as if all of it left the machine (card t20261028-040757-2093).
 * It does not. A `Decision` - a session ID and one of two state words - is the whole of what this file decides,
 * and SINCE 2026-11-01 IT GOES UP THE RELAY LINK this machine already holds (card t20261101-035251-6387): ONE
 * frame, `{"peer":"notify",...}` (`relay/protocol.ts` `encodeNotifyFrame`), which the relay's Durable Object
 * either drops (a page acknowledged the last message this machine sent for that session, by its number) or hands
 * to the ACCOUNT, which owns the
 * subscriptions and the signing key and resolves the person from the machine's own device row. NO PAYLOAD IS
 * FORMATTED ON THIS MACHINE: the self-hosted key, its send and the formatter that shaped its body are deleted
 * (commit `4b932fc` - push is a loombot account feature), and a machine with no link sends nothing.
 * `routes.ts` `notifyRelay` is the one sender, and it carries the session's NAME beside the two facts above
 * because the account cannot know it and the banner has to say which session wants the person.
 *
 * THIS FILE IS PURE: no clock, no socket, no fetch, no config. The caller (`routes.ts`'s tick) reads the machine
 * and hands in an `Observation` with `now`; everything this file returns is a decision.
 */

import type { WorkerStatus } from "../loom/worker/types.ts";

/** How long a state must hold before it is believed: ONE SECOND, and the header says why it is that and no more. */
export const GRACE_MS = 1000;

/**
 * THE TWO STATES THIS MACHINE CAN DECIDE, AS THE ONE DECLARATION: `NotifyState` is derived from this list, so a
 * word added to or taken from it IS the type, and there is no second spelling of the vocabulary to drift from it.
 */
export const NOTIFY_STATES = ["finished", "parked"] as const;

/** The two things a person can be told about, and nothing else. Which of them WAKES somebody is `NOTIFY_ON`. */
export type NotifyState = (typeof NOTIFY_STATES)[number];

/** The one sentence per state, in Xiaohu's words on the card. The body is `<session> - <sentence>`. */
export const SENTENCES: Record<NotifyState, string> = {
  finished: "a turn finished",
  parked: "the turn failed and needs you",
};

/**
 * **THE ONE TRIGGER** (owner's decision, 2026-11-01; card t20261031-213512-50fb): the two states a person can act
 * on, both of them, and nothing else.
 *
 *     "我不是一直说parked/idle就推送吗?…通知的目的是告诉用户可以接受新指令了或者需要新指令不是吗?"
 *
 * A finished turn is "you can give me a new instruction"; a park is "I need one". They are the same interruption
 * seen from the two ends of a turn, which is why the constant names two words and not one: a machine that only
 * said "parked" would be silent for every turn that ENDS, and an ending is the common case.
 *
 * WHAT IS STILL SEPARATE FROM CLASSIFICATION, and why this constant exists at all: `classify` answers which of
 * the two states a session is IN - a question with one right answer, which the panel's dot and any later reader
 * share - and this constant answers which of them WAKES SOMEBODY, which is a product decision the owner has
 * changed more than once. CHANGING THE PRODUCT IS CHANGING THIS LINE, and `tests/loomd_notify_test.ts` pins both
 * the value and the events it excludes, so a later edit is a deliberate act with a red test rather than a drift.
 *
 * TODAY IT IS THE WHOLE VOCABULARY, which is why this line reads as `NOTIFY_STATES` instead of repeating the two
 * words: a product that woke somebody for only one of them writes the subset HERE, and the vocabulary stays what
 * the machine is able to decide.
 */
export const NOTIFY_ON: readonly NotifyState[] = NOTIFY_STATES;

/**
 * WHAT THE TICK SAW ABOUT ONE SESSION, at one instant. Every field is a fact the machine already keeps - `status`
 * and `busy` are the worker's own, `stalled` is `Registry.stalled`. Nothing here is derived twice: the caller
 * reads, this file decides. NOTHING HERE IS A PAGE'S WORD, which is what this interface stopped having a field
 * for (card t20261028-041748-2963).
 */
export interface Observation {
  /** The root worker's own status word, or `closed` for a session that is not loaded. */
  status: WorkerStatus | "closed";
  /** A turn is in flight (`running` or `thinking` - the lossy projection the frame already carries). */
  busy: boolean;
  /** The last turn failed and will not retry itself (`Registry.stalled`). */
  stalled: boolean;
}

/**
 * WHICH OF THE TWO STATES THIS OBSERVATION IS IN, or none. The order IS the precedence.
 *
 * THE BUSY GATE COMES FIRST AND IS NOT A DETAIL: `stalled` stays true while the turn that RESUMES a failed
 * conversation runs - the notice it reads is still the newest thing in the notices file - so without this line a
 * session would be announced as parked in the middle of the very turn that is already handling it. A turn in
 * flight is not a state anybody can act on, whichever of the two it would otherwise be.
 *
 * A stalled conversation is not `finished` even when its status word reads `idle`: the failure is the truth the
 * person needs, and `stalled` is what says so.
 */
export function classify(o: Observation): NotifyState | undefined {
  if (o.busy) return undefined;
  if (o.stalled) return "parked";
  if (o.status === "idle") return "finished";
  return undefined;
}

/** A decided notification: the session it is about and the state that held. THE FORMAT IS APPLIED WHERE THE WORDS
 * ARE WRITTEN (the account's side, on the hosted road), so a decision never carries text of its own - and it is
 * exactly what crosses the wire (`relay/protocol.ts` `NotifyAsk`). */
export interface Decision {
  session: string;
  state: NotifyState;
}

// AND NOTHING BELOW THIS LINE FORMATS A PAYLOAD, WHICH IS THE PRIVACY LINE ITSELF: a `Decision` is a session ID and
// one state word, the intent frame adds the session's NAME and nothing else (`relay/protocol.ts` `NotifyAsk`,
// pinned field by field in `tests/relay_protocol_test.ts`), and the words a banner prints are the account's. A
// formatter on this side would be a second place a banner could be written from.

/**
 * THE EPISODES OF EVERY SESSION, stepped once per tick.
 *
 * An EPISODE is one continuous hold of one state. It opens when a session enters a notify-state, and it can
 * produce AT MOST ONE notification, at the first tick at or after `enteredAt + GRACE_MS` - by which tick the
 * state has had to survive every observation in between, which is the grace. The episode closes when the state is
 * left (for another state or for none); a later re-entry is a new episode with its own grace and its own
 * notification.
 *
 * The tick drives it rather than a timer: the caller already wakes 250ms for the sockets, and a check per tick is
 * STRICTER than a check at one instant - a state must hold through the whole window, not merely at its end. The
 * cost of that strictness is the tick's own granularity (a notification lands within 250ms of its grace being
 * out), which is a quarter of the one-second window it is measured against - and it was a sixteenth of the 6.5s
 * window this number used to be.
 */
export class NotifyDecider {
  /** One entry per session that is IN a notify-state, keyed by session id. */
  readonly #episodes = new Map<
    string,
    { state: NotifyState; enteredAt: number; notified: boolean }
  >();
  /** The sessions this decider has observed at least once - the baseline. */
  readonly #seen = new Set<string>();
  /** Which states may speak: `NOTIFY_ON`, read once, so no caller can pass a second opinion. */
  readonly #on: readonly NotifyState[] = NOTIFY_ON;

  /** Every session this decider is holding an episode for, so the caller can drop the ones that are gone. */
  get ids(): Iterable<string> {
    return this.#episodes.keys();
  }

  /**
   * Observe one session at `now`; answer with the notifications that are DUE (usually none).
   *
   * **WHERE THE TRANSITION IS OBSERVED: HERE.** A tick carries no "entered" flag and nothing counts entries: the
   * episode map IS last tick's classification of this session, so "entered" is the comparison `held.state !==
   * state` below, and a state that is merely STILL TRUE takes the other branch. THAT IS THE RIGHT INPUT RATHER
   * THAN A NEW COUNTER because the classification is already derived from the three facts the machine keeps
   * (`status`, `busy`, `stalled`): a second count of entries kept beside it could only disagree with the state the
   * panel draws, and a count that disagrees is a notification about a session that is not in the state that was
   * announced.
   *
   * WHICH STATES MAY SPEAK IS `NOTIFY_ON`'S QUESTION, AND A STATE THAT IS NOT ONE IS TREATED AS NO STATE AT ALL:
   * no episode is opened, nothing is believed through a grace, and a session holding it can never speak. It is
   * still CLASSIFIED (any other reader of `classify` gets the same answer), so the two questions stay separate
   * and one of them is a constant.
   */
  step(id: string, o: Observation, now: number): Decision[] {
    const said: Decision[] = [];
    const classified = classify(o);
    const state = classified !== undefined && this.#on.includes(classified)
      ? classified
      : undefined;
    const held = this.#episodes.get(id);
    if (!this.#seen.has(id)) {
      // THE BASELINE: the first time a session is observed, the state it is ALREADY in is not news. A loomd that
      // has just restarted holds a dozen idle sessions and a parked one or two, all of them states that were in
      // force before this process existed - and a restart that woke the person about every one of them would be
      // the notification feature teaching the person to disable the notification feature. The state is recorded
      // as already spoken for, so leaving it and re-entering it later is the transition that notifies.
      this.#seen.add(id);
      if (state !== undefined) {
        this.#episodes.set(id, { state, enteredAt: now, notified: true });
      }
      return said;
    }
    if (state === undefined) {
      // The state was left. Whether it notified or not, its moment is gone: a state that healed inside the grace
      // produces nothing, and one that notified is not re-told for holding on.
      if (held) this.#episodes.delete(id);
      return said;
    }
    if (held && held.state === state) {
      // THE SAME EPISODE: at most one notification, and only once the grace is out. The state still holds by
      // construction - this observation just classified it - so the only questions left are has the grace been
      // survived, and has it already spoken.
      if (held.notified || now - held.enteredAt < GRACE_MS) return said;
      held.notified = true;
      // AND IT IS DUE. WHETHER THE PERSON IS LOOKING AT THIS SESSION IS NOT THIS FILE'S QUESTION (card
      // t20261028-041748-2963): the service worker decides that, from a client it can see that has told it which
      // session it is showing, and every case it cannot decide notifies. A machine that asked would need a
      // heartbeat, and a heartbeat is exactly what the card deleted.
      said.push({ session: id, state });
      return said;
    }
    // A NEW EPISODE: the session entered a notify-state it was not in (or its state changed kind - a turn that
    // ends and a turn that fails are different sentences). The grace starts now.
    this.#episodes.set(id, { state, enteredAt: now, notified: false });
    return said;
  }

  /** Drop one session's episode - a session that was deleted, or is being closed, owes nothing. */
  forget(id: string): void {
    this.#episodes.delete(id);
  }
}
