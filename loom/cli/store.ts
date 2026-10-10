// The seam between loom and the React tree — now a *projection* of the transcript rather than a
// second account of it.
//
// The old store accumulated its own record from `Activity` callbacks: a durable log, a rolling
// activity window, a folded counter, a transient status line. That was a parallel history, and it
// disagreed with the real one — an agent's prose on a turn that also called a tool never reached it,
// so the screen dropped an answer the model had plainly given. This store holds no history of its
// own. It reads the transcript and appends what is new.
//
// Two rules do all the work:
//
//  - **Append only.** `entries` never shrinks and an emitted entry is never rewritten, because
//    `<Static>` writes each one into the terminal's scrollback once and cannot take it back.
//  - **The tail is open.** A run of machinery is still growing while the agent works, so it is not
//    frozen until something else follows it (`split` in transcript.ts). That is the entire live /
//    durable boundary.
import { type Item, project, TAIL } from "./transcript.ts";
import type { ChatMessage } from "../providers/types.ts";

/** An item plus the identity `<Static>` needs to know it has already emitted it. */
export interface Entry {
  id: number;
  item: Item;
}

interface State {
  /** Append-only, in arrival order: your turns, the agent's, collapsed machinery, notices. */
  entries: Entry[];
  /**
   * Is the agent working, or is it waiting for you?
   *
   * The one piece of genuine UI state, because the transcript cannot answer it: a transcript that
   * ends in a tool result looks the same whether the next provider call is in flight or the agent has
   * parked. Coarse on purpose — true from the moment you send until the answer lands — since a flag
   * derived from individual provider calls blinks off between every step of a tool loop.
   */
  busy: boolean;
  /**
   * Your turns the agent has ACCEPTED and not yet read — its own `queuedInputs`, projected — drawn in the
   * LIVE region, marked queued, never in scrollback.
   *
   * `session.send` does not append to the transcript: it pushes onto the root's input queue, drained at its
   * next turn boundary, which mid-turn is after the provider call in flight (and after a hard compaction).
   * Read from the root on every tick rather than kept here, so it is not a second account: the drain that
   * takes a message out of the queue appends it to the transcript in the same step, and one `sync` sees
   * both, so a message moves from here to `entries` in one commit — never on screen twice, never nowhere.
   *
   * It REPLACES a single optimistic echo (`pending`), which had two faults: it held one string, so a
   * second send overwrote the first and the first appeared nowhere until the drain; and any `you` item
   * landing withdrew it, whether or not it was the message it stood for.
   */
  queued: Item[];
}

const empty = (): State => ({ entries: [], busy: false, queued: [] });

let state: State = empty();
let nextId = 1;
/**
 * How many transcript messages have been folded in already.
 *
 * Counted rather than diffed, because the transcript is not append-only from the model's side:
 * compaction REPLACES a span of messages with a summary, so it can get shorter. When it does, this
 * resets to the new length and nothing is re-emitted — the screen is a historical record and does not
 * get rewritten because the model's context was rewritten under it.
 */
let consumed = 0;
const listeners = new Set<() => void>();

function commit(next: State): void {
  state = next;
  for (const fn of listeners) fn();
}

/**
 * Merge one item into the record.
 *
 * Machinery merges into a trailing machine entry instead of appending, which is what turns thirty
 * execs into one collapsed row. Anything else closes that run by simply following it.
 */
function absorb(entries: Entry[], item: Item): Entry[] {
  const last = entries.at(-1);
  if (item.kind === "machine" && last?.item.kind === "machine") {
    const merged: Item = {
      kind: "machine",
      count: last.item.count + item.count,
      tail: [...last.item.tail, ...item.tail].slice(-TAIL),
      // The NEWER item's: it holds the newest line, and `meta` only ever describes the newest line.
      ...(item.meta ? { meta: item.meta } : {}),
    };
    // A new object, not a mutation: `useSyncExternalStore` compares snapshots by identity.
    return [...entries.slice(0, -1), { id: last.id, item: merged }];
  }
  return [...entries, { id: nextId++, item }];
}

/**
 * Fold in whatever the transcript has gained since last time.
 *
 * Called on every event the core reports — an exec starting, an exec finishing, a handoff. The events
 * themselves carry nothing; they are a signal to look. That is why the display cannot drift from the
 * transcript: there is no path by which it could.
 */
export function sync(messages: ChatMessage[], queuedInputs: ChatMessage[] = []): void {
  let next = state;
  const queued = project(queuedInputs);
  if (JSON.stringify(queued) !== JSON.stringify(state.queued)) next = { ...next, queued };
  if (messages.length < consumed) {
    // Compaction. Keep the screen, forget the vanished messages.
    consumed = messages.length;
  } else if (messages.length > consumed) {
    const fresh = project(messages.slice(consumed));
    consumed = messages.length;
    let entries = next.entries;
    for (const item of fresh) entries = absorb(entries, item);
    if (entries !== next.entries) next = { ...next, entries };
  }
  // ONE commit for the transcript and the queue together: a drained message leaves `queued` and joins
  // `entries` in the same repaint.
  if (next !== state) commit(next);
}

/** Where `refresh` reads from: the root's transcript and its queued inputs. Set by `observe`. */
let source: (() => [ChatMessage[], ChatMessage[]]) | undefined;

export function watch(fn: () => [ChatMessage[], ChatMessage[]]): void {
  source = fn;
}

/**
 * Re-read the root now. Every event is a signal to look (`observe`), and so is a send: pushing onto the
 * queue fires no event, and without this a message sent mid-turn would wait for the next one to show.
 */
export function refresh(): void {
  if (source) sync(...source());
}

/** A line from the driver itself — the welcome, a command's output, "interrupted". */
export function notice(text: string): void {
  commit({ ...state, entries: absorb(state.entries, { kind: "notice", text }) });
}

/** Working, or waiting for you. Set on send, cleared when the answer lands. */
export function setBusy(busy: boolean): void {
  if (state.busy === busy) return; // no repaint for no change
  commit({ ...state, busy });
}

export function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function snapshot(): State {
  return state;
}

/** Drop everything — between sessions, so a switch does not inherit the old transcript. */
export function resetStore(): void {
  state = empty();
  consumed = 0;
  commit(state);
}
