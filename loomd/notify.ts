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
 *   `asked`     an app's ask is waiting - the newest thing in the session's conversation is a report
 *               from an app channel (`notifications/app/<method>`, the decision the app's own rules
 *               could not make), and nothing has answered it. This is "a decision is waiting".
 *               WHICH METHODS COUNT IS `Registry.askWaiting`'S QUESTION, and it is PROVISIONAL: it is
 *               every app report today (`.../saved` included, so the pipe can be proved end to end
 *               after a save went unanswered and nobody was woken), and the final rule - an app report
 *               ASKING THE PERSON SOMETHING, not every save - is written down there beside it. This
 *               STATE keeps its one meaning when that narrows: "a decision is waiting".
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
 *   THE FORMAT     title fixed "loom", subtitle the MACHINE name, body `<session name> - <sentence>`,
 *                  and the session name doubles as the thread/collapse id. NO TRANSCRIPT CONTENT EVER
 *                  LEAVES THE MACHINE: `formatNotification` takes a machine name, a session name and a
 *                  state, and nothing else - there is no parameter a transcript could reach it through,
 *                  which is why the shape can be pinned by a test that fails on any content.
 *
 * WHICH OF THESE THE HOSTED PATH USES, because it reads as if all of it left the machine (card
 * t20261028-040757-2093). It does not. A `Decision` - a session ID and one of three state words - goes up the
 * device socket as one frame (`relay/protocol.ts` `encodeNotifyFrame`), the relay stamps the DEVICE and signs an
 * EMPTY push with the service's key, and the browser's service worker writes the words: the title from
 * `NOTIFY_TITLE`, the sentence from `SENTENCES` (imported, so there is one copy), the device the relay stamped,
 * and the session's ID rather than its NAME. `formatNotification` below is the SELF-HOSTED payload's format, where
 * this machine signs and can therefore say anything it likes without a courier seeing it.
 *
 * THIS FILE IS PURE: no clock, no socket, no fetch, no config. The caller (`routes.ts`'s tick) reads
 * the machine and hands in an `Observation` with `now`; everything this file returns is a decision.
 */

import type { WorkerStatus } from "../loom/worker/types.ts";

/** How long a state must hold before it is believed. See the header for the number. */
export const GRACE_MS = 6500;

/** The three states that notify, and nothing else. */
export type NotifyState = "finished" | "parked" | "asked";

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
 * first looks is not news). The one that is left is `asked`: an agent that has STOPPED and cannot proceed
 * until a person answers - the decision an app's own rules could not make, sitting as the newest thing in the
 * conversation. That is the park this feature exists for: nothing will move the session until somebody looks.
 *
 * CHANGING THE PRODUCT IS CHANGING THIS LINE, and `tests/loomd_notify_test.ts` pins both the value and the
 * events it excludes, so a later edit is a deliberate act with a red test rather than a drift.
 */
export const NOTIFY_ON: readonly NotifyState[] = ["asked"];

/** The notification's title, fixed: the machine and the session are the other two lines. */
export const NOTIFY_TITLE = "loom";

/**
 * WHAT THE TICK SAW ABOUT ONE SESSION, at one instant. Every field is a fact the machine already
 * keeps - `status` and `busy` are the worker's own, `stalled` is `Registry.stalled`, `askWaiting` is
 * the newest transcript item. Nothing here is derived twice: the caller reads, this file decides. NOTHING HERE IS A
 * PAGE'S WORD, which is what this interface stopped having a field for (card t20261028-041748-2963).
 */
export interface Observation {
  /** The root worker's own status word, or `closed` for a session that is not loaded. */
  status: WorkerStatus | "closed";
  /** A turn is in flight (`running` or `thinking` - the lossy projection the frame already carries). */
  busy: boolean;
  /** The last turn failed and will not retry itself (`Registry.stalled`). */
  stalled: boolean;
  /** The newest thing in the conversation is an app's ask, unanswered. */
  askWaiting: boolean;
}

/** Which of the three states this observation is in, or none. The order IS the precedence: an ask is
 * the newest thing by construction (a parked conversation's newest item is its failure notice, not an
 * ask), and a stalled conversation is not `finished` even when its status word reads `idle` - the
 * failure is the truth the person needs, and `stalled` is what says it. */
export function classify(o: Observation): NotifyState | undefined {
  if (o.askWaiting) return "asked";
  if (o.stalled) return "parked";
  if (o.status === "idle" && !o.busy) return "finished";
  return undefined;
}

/** A decided notification: the session it is about and the state that held. The FORMAT is applied by
 * `formatNotification` on the self-hosted path and by the service worker on the hosted one, so a decision never
 * carries text of its own - and it is exactly what crosses the wire (`relay/protocol.ts` `NotifyAsk`). */
export interface Decision {
  session: string;
  state: NotifyState;
}

/** The notification as the payload carries it - the whole of what leaves the machine. */
export interface NotificationBody {
  title: string;
  subtitle: string;
  body: string;
  /** The thread/collapse id: the session name, so seven sessions are seven stacks. */
  tag: string;
}

/** THE FORMAT, and the whole of the privacy line in one function: it takes a machine name, a session
 * name and a state. A transcript cannot reach it, so a body that is not `<session> - <sentence>` is a
 * bug this signature makes unwriteable - and the test pins the output anyway. */
export function formatNotification(
  machine: string,
  session: string,
  state: NotifyState,
): NotificationBody {
  return {
    title: NOTIFY_TITLE,
    subtitle: machine,
    body: session + " - " + SENTENCES[state],
    tag: session,
  };
}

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
 */
export class NotifyDecider {
  /** One entry per session that is IN a notify-state, keyed by session id. */
  readonly #episodes = new Map<
    string,
    { state: NotifyState; enteredAt: number; notified: boolean }
  >();
  /** The sessions this decider has observed at least once - the baseline. */
  readonly #seen = new Set<string>();

  /** The sessions currently holding an episode, so the caller can drop the dead ones. */
  get ids(): Iterable<string> {
    return this.#episodes.keys();
  }

  /** Observe one session at `now`; answer with the notifications that are DUE (usually none). */
  step(id: string, o: Observation, now: number): Decision[] {
    // WHICH STATES ARE ALERTED ON IS `NOTIFY_ON`'S QUESTION, AND A STATE THAT IS NOT ONE IS TREATED AS NO
    // STATE AT ALL: no episode is opened, nothing is believed through a grace, and a session holding it can
    // never speak. It is still CLASSIFIED (the panel's row reads the same `classify`), so the two questions
    // stay separate and one of them is a constant.
    const classified = classify(o);
    const state = classified !== undefined && NOTIFY_ON.includes(classified)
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
      return [];
    }
    if (state === undefined) {
      // The state was left. Whether it notified or not, its moment is gone: a state that healed
      // inside the grace produces nothing, and one that notified is not re-told for holding on.
      if (held) this.#episodes.delete(id);
      return [];
    }
    if (held && held.state === state) {
      // THE SAME EPISODE: at most one notification, and only once the grace is out. The state still
      // holds by construction - this observation just classified it - so the only questions left are
      // has the grace been survived, has it already spoken, and is anybody looking.
      if (held.notified || now - held.enteredAt < GRACE_MS) return [];
      held.notified = true;
      // AND IT IS DUE. WHETHER THE PERSON IS LOOKING AT THIS SESSION IS NOT THIS FILE'S QUESTION (card
      // t20261028-041748-2963): the service worker decides that, from a client it can see that has told it which
      // session it is showing, and every case it cannot decide notifies. A machine that asked would need a
      // heartbeat, and a heartbeat is exactly what the card deleted.
      return [{ session: id, state }];
    }
    // A NEW EPISODE: the session entered a notify-state it was not in (or its state changed kind -
    // a turn that fails while an ask waits is a different sentence). The grace starts now.
    this.#episodes.set(id, { state, enteredAt: now, notified: false });
    return [];
  }

  /** Drop one session's episode - a session that was deleted, or is being closed, owes nothing. */
  forget(id: string): void {
    this.#episodes.delete(id);
  }
}
