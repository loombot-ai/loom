// The terminal driver's public face — one module for `main.ts` to load, **lazily**.
//
// Why lazily: a gym runs this same entrypoint (`loom_harbor` execs `loom/main.ts` with a task),
// and a task-mode run prints one string. It has no use for a renderer, a line editor or an
// activity stream, and with ink in here a static import would drag React into every trial.
// Verified: `deno run --cached-only` on the task-mode path never resolves it.
//
// This module is thin on purpose. It used to hold a second copy of the conversation — a durable log,
// a rolling activity window, and a `replay()` that rebuilt the screen from the transcript on resume
// while the live screen was built from events. Two accounts of one conversation, and they disagreed:
// an agent's prose on a turn that also called a tool reached the transcript and never the screen, so
// loom looked like it had ignored a direct question. Everything displayed now comes from
// `store.sync(transcript)`. What remains here is how an item looks, and the driver's own notices.
import { renderMarkdown } from "./markdown.ts";
import { notice, refresh, resetStore, setBusy, watch } from "./store.ts";
import type { Item } from "./transcript.ts";
import type { ChatMessage } from "../providers/types.ts";

export { chat } from "./tui.tsx";
// `notice` for a line the driver's host has to say while ink draws (`loom/start_notes.ts`).
export { notice, resetStore };

/**
 * Wire the core's two callbacks to "re-read the transcript".
 *
 * `onProgress`'s payload is unused, and that is the point: an event is a signal to LOOK, never a fact
 * to record, so there is no path by which the screen could drift from what the model saw. `setBusy` on
 * a handoff is one exception, because "the agent has parked" is not something a transcript can say.
 *
 * **A handoff's `[loom]` lines are the other, and they are here because their absence was silent.**
 * A worker writes four kinds of notice to its OUTPUT buffer rather than its transcript — a provider
 * error, an interrupt, the step budget, a crash — and a parent reads them at handoff. **The root has
 * no parent**, so on the root those four went nowhere: `bedrock:us.anthropic.claude-opus-5[1m]` (the
 * `[1m]` is not part of a Bedrock model id) returned `AccessDeniedException`, the loop wrote
 * `[loom] provider error: Your account is not authorized…`, and the screen showed a bare `parked` with
 * no explanation. Reported 2026-09-15; the same silence covered Ctrl-C and a crashed worker.
 *
 * This does NOT reopen the second-account hazard the projection rule exists to close. That rule is
 * about the CONVERSATION: an event stream describing turns could disagree with what the model saw, and
 * once did. These lines are the opposite — the model never saw them, there is no transcript entry to
 * disagree with, and the buffer RECORDS them as notices (`OutputBuffer.notice`), so which lines are the
 * harness is a field on the handoff rather than a guess from their first characters. Prose is
 * left to the projection: the agent's own text is written to BOTH the buffer and the transcript, so
 * noticing every block would print each reply twice.
 */
export function observe(
  transcript: () => ChatMessage[],
  // The root's inputs sent and not yet read (`AgentWorker.queuedInputs`), drawn as queued in the live region.
  queued: () => ChatMessage[] = () => [],
): {
  onProgress: () => void;
  onHandoff: (h: { notices?: string[] }) => void;
} {
  watch(() => [transcript(), queued()]);
  const tick = refresh;
  return {
    onProgress: tick,
    onHandoff: (h) => {
      tick();
      // The handoff's NOTICES, a field (`Handoff.notices`) — not its lines that start `[loom]`, which
      // would dim any line of the agent's own reply that happened to begin with the prefix.
      // Its FIRST line, as before: a crash notice carries a stack, and the screen wants the headline.
      for (const n of h.notices ?? []) notice(dim(n.split("\n")[0]));
      setBusy(false);
    },
  };
}

/**
 * A short orientation for a NEW conversation.
 *
 * Only when nothing was resumed: a resumed session shows its own transcript, which already says where
 * you are. Two lines, because a wall of banner is the thing you stop reading — the model and workdir
 * answer "am I pointed at the right thing", and the keys answer the two questions a first-time
 * terminal raises (how do I send a newline, how do I get out).
 */
export function welcome(info: { provider: string; workdir: string; servers: string[] }): void {
  const mounted = info.servers.length ? ` · workers.${info.servers.join(", workers.")}` : "";
  notice(
    `\x1b[1mWelcome to loom.\x1b[22m ${dim(`Write code to act — ${info.provider}${mounted}`)}\n${
      dim(`${info.workdir} · /help · Ctrl-J newline · Ctrl-Z bg · Ctrl-D exit`)
    }`,
  );
}

/**
 * Colour, applied **per row**.
 *
 * ink re-emits SGR for each row it draws and does not carry ours across a line break — measured: a
 * highlighted string spanning two rows came back with the colour closed at the end of the first and
 * the second row bare. So wrapping a whole multi-line block in one pair of codes greys only its first
 * line, which is exactly how a collapsed run ended up with a grey head and plain tail lines.
 *
 * A terminal's own wrap is different and needs no help: colour state persists as it wraps, which is
 * what makes an unbroken long line stay one block (see `paint`). This is only for the `\n` we put in.
 */
function ansi(text: string, open: string, close = "\x1b[0m"): string {
  return text.split("\n").map((line) => open + line + close).join("\n");
}

/** Grey, for anything that is machinery rather than conversation. */
export const dim = (t: string) => ansi(t, "\x1b[2m", "\x1b[22m");

/**
 * One item, as the text to print. **Nothing in here breaks a line.**
 *
 * That is why resizing works now. ink lays text out itself: give `<Text>` a string wider than its box
 * and it inserts real `\r\n` at the width it had when the line was written, and closes the colour at
 * the end of the first row. Measured at width 40 — which is why a highlighted message used to be
 * highlighted for one row and bare for the rest, and why nothing re-wrapped when the window changed.
 * `<Static>` never re-renders, so those breaks were permanent.
 *
 * So every durable row goes to the terminal unbroken (see the oversized container in `tui.tsx`) and
 * the TERMINAL wraps it. A terminal's colour state persists across its own wrap, so the background
 * lands on every continuation row — and it all re-wraps when you resize.
 *
 * What that costs: the block hugs the text instead of reaching the right margin. Filling a row to its
 * edge needs either padding (frozen at the width it was written at) or `\x1b[K`, which ink strips —
 * verified: our `\x1b[0m` came back out as `\x1b[39m\x1b[49m` and the EL was gone. Reflow is worth
 * more than a straight right edge.
 */
export function paint(item: Item): string {
  switch (item.kind) {
    case "you":
      // Background AND foreground: a background alone inherits the theme's foreground, and a dark
      // block with dark text is unreadable on a light terminal. `»` carries the same distinction
      // without colour, so it survives a paste, a monochrome terminal and a colourblind reader.
      return ansi(`» ${item.text.split("\n").join("\n  ")}`, "\x1b[48;5;238m\x1b[38;5;255m");
    case "agent":
      return renderMarkdown(item.text.replace(/\n$/, ""));
    case "notice":
      return item.text;
    case "machine":
      return dim(collapse(item));
  }
}

/**
 * A run of machinery as one grey block: how much of it there was, then the last couple of lines.
 *
 * The count carries the information — "31 worker messages" says a turn did a lot of work without
 * spending 31 rows saying so. The tail is there because the newest line is usually the one you are
 * about to ask about. Everything folded away is still in the traces, the repl logs and `/jobs`.
 */
function collapse(item: Extract<Item, { kind: "machine" }>): string {
  const head = `  [${item.count} worker message${item.count === 1 ? "" : "s"}…]`;
  // An exec with no value has an empty line: nothing to print for it but its metadata.
  const lines = item.tail.filter((l) => l).map((l) => `  ${l}`);
  // The newest result's METADATA, as metadata: its own row, marked `└` and ITALIC inside the grey, so it
  // never reads as part of the value above it (`../providers/tool_meta.ts`).
  const meta = item.meta ? [`  └ ${META_ON}${item.meta}${META_OFF}`] : [];
  return [head, ...lines, ...meta].join("\n");
}

/** Italic on and off — the meta row's style, distinct from the dim value lines it sits under. */
export const META_ON = "\x1b[3m";
export const META_OFF = "\x1b[23m";

/**
 * Does this item need a blank line above it?
 *
 * Air belongs at a change of speaker and nowhere else — a run of consecutive agent replies used to be
 * double-spaced into what read as separate answers. Machinery counts as loom's voice, not a third
 * one, or a grey line between two replies would split one stretch in half.
 */
export function spaced(prev: Item | undefined, item: Item): boolean {
  if (!prev) return false; // nothing above the first line to be separated from
  const voice = (i: Item) => (i.kind === "you" ? "you" : "loom");
  return voice(prev) !== voice(item);
}
