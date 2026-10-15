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
import { notice, refresh, resetStore, setBusy, watch } from "./store.ts";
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

// THE LOOK OF AN ITEM LIVES IN `./paint.ts` (2026-10-15). It used to be defined here, and `tui.tsx`
// imported it from here -- while this module re-exports `chat` from `tui.tsx`. That cycle is harmless
// under the source loader and FATAL in the release pipeline: the compiled binary hung at the module's
// instantiation and printed nothing at all (found by building the release locally and giving it a pty).
// Re-exported, so every existing caller still reads these from here.
import { dim, META_OFF, META_ON, paint, spaced } from "./paint.ts";
export { dim, META_OFF, META_ON, paint, spaced };
