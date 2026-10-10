/**
 * The RULES half of the example app — the fast layer, and the whole point of the design.
 *
 * `app_mcp.ts` imports this module from the app directory and asks it about every browser event. The
 * contract is three exports, two of them optional:
 *
 *     export const initial            state when there is no channel-state.json yet
 *     export function event(name, data, state)   REQUIRED
 *         return {state?, actions?}   MECHANICAL — answered here, in microseconds, agent never involved
 *         return null                 a DECISION — becomes one MCP notification, costs a turn boundary
 *     export function action(name, data, state)  optional: fold the agent's answer into state
 *     export const notifyWhenIdle     optional: ask to be told when nobody is looking. DEFAULT: NO
 *
 * **Read the split below as the rule for every app you write.** Everything a computer can decide is
 * decided here; the agent is asked exactly one kind of question. In this app:
 *
 *     bump    +1 / -1 within [0, limit]      MECHANICAL. A refusal at the limit is instant, and it has
 *                                            to be: 2 seconds to be told "that is the limit" reads as
 *                                            broken, while 2 seconds for a judgement reads as thinking.
 *     hello   a page that just loaded        MECHANICAL. A reload must not cost a model call.
 *     reset   back to zero                   MECHANICAL. The rule is arithmetic; nobody need approve it.
 *     raise   "let me go past the limit"     A DECISION. There is no rule for it — that is precisely why
 *                                            it is the agent's, and why the human typed a reason.
 *
 * No import: a rules module is a plain Deno module with no dependency on loom, so it type-checks on its
 * own and an app directory can be copied anywhere.
 */

/** This app's state. Its shape is the app's business — `app_mcp.ts` only stores and passes it. */
interface Tally {
  count: number;
  limit: number;
  /** How many times the agent has granted a raise, so the state file shows the history of decisions. */
  raises: number;
}

type Rec = Record<string, unknown>;
interface Handled {
  state?: Tally;
  actions?: { action: string; data?: Rec }[];
}

export const initial: Tally = { count: 0, limit: 10, raises: 0 };

/**
 * **NO, DO NOT WAKE MY AGENT WHEN THE TAB CLOSES.** Absent means the same thing; it is spelled out because
 * this file is what an app is copied from, and the knob is worth knowing about.
 *
 * The panel shows one app at a time, so every switch to another app closes this app's socket. For a counter
 * that costs a TURN to learn that somebody changed tabs, and there is nothing to do about it: the state is on
 * disk, the channel dials back in by itself, and a browser that returns finds what it left. An app that
 * should say `true` is one whose PROCESS is the cost of being watched — the file viewer holds a server open
 * to show one file, so "nobody is looking" is precisely when its owner should stop it.
 */
export const notifyWhenIdle = false;

/** The full picture, which is also the redraw: one action the page can render from nothing. */
function shown(s: Tally): { action: string; data: Rec } {
  return { action: "state", data: { ...s } };
}

export function event(name: string, data: Rec, s: Tally): Handled | null {
  switch (name) {
    // A page that just connected, or reconnected. Answered from memory — this is why a reload is free.
    case "hello":
      return { actions: [shown(s)] };

    case "bump": {
      const by = data.by === -1 ? -1 : 1;
      const next = s.count + by;
      // THE VALIDATED LIMIT, and it is refused HERE. The page gets a reason it can show immediately,
      // and the agent never learns this happened — there is nothing to decide about arithmetic.
      if (next > s.limit) {
        return {
          actions: [{
            action: "refused",
            data: {
              reason: "the limit is " + s.limit + " — ask for a higher one if you need it",
              ...s,
            },
          }],
        };
      }
      if (next < 0) {
        return {
          actions: [{ action: "refused", data: { reason: "it cannot go below zero", ...s } }],
        };
      }
      const after = { ...s, count: next };
      return { state: after, actions: [shown(after)] };
    }

    case "reset": {
      const after = { ...s, count: 0 };
      return { state: after, actions: [shown(after)] };
    }

    // A DECISION. `null` is the whole of how an app says "this one needs judgement": the server turns it
    // into one notification carrying `data` and the state, and the agent answers with
    // workers.<app>.send({action: "raise_granted", data: {limit}}) or "raise_denied".
    case "raise":
      return null;

    default:
      // An unknown event is NOT a decision. Waking a model for a typo in your own page would teach it to
      // debug your JavaScript by hand, one turn boundary at a time.
      return { actions: [{ action: "error", data: { reason: "unknown event: " + name } }] };
  }
}

/**
 * The agent's decision, folded back into state.
 *
 * Without this the two halves would disagree the moment a decision CHANGES something: the agent grants a
 * limit of 25, the page renders 25, and the next `bump` is refused against 10 — a bug that looks like the
 * model lying. The action itself has already gone to the page (that is what `send` means); what is
 * returned here is the state change and any redraw that follows from it.
 */
export function action(name: string, data: Rec, s: Tally): Handled | void {
  if (name !== "raise_granted") return; // "raise_denied" changes nothing; the page just says so
  const to = typeof data.limit === "number" ? Math.floor(data.limit) : s.limit;
  // The agent is trusted for the DECISION, not for arithmetic: a granted limit below the current count
  // would make the page render an impossible state.
  const limit = Math.max(to, s.count);
  const after: Tally = { ...s, limit, raises: s.raises + 1 };
  return { state: after, actions: [shown(after)] };
}
