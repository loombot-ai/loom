import type { Session } from "../../loom/session.ts";
import type { Rollout, RolloutResult } from "../../loom/worker/rollout.ts";
import type { AgentWorker } from "../../loom/worker/agent.ts";

/** Start the root (a conversation) and send it `text` as its first message; `""` sends nothing. */
export function begin(rollout: Rollout, text: string): AgentWorker {
  const root = rollout.start();
  if (text) root.send(text, "user", "user");
  return root;
}

/**
 * Has the root taken up a message and come back to rest? A conversation's root hands off once on opening, idle
 * and waiting for its first message, before any turn: that handoff is not an answer, so this counts turns.
 */
export function answered(root: AgentWorker): boolean {
  return root.steps > 0 && (root.status === "idle" || root.status === "parked" || root.terminal);
}

/**
 * ONE MESSAGE AND NO MORE, on the path a front end takes: send `text`, set the `endOnIdle` that
 * `Session.end()` sets ("no more input is coming"), and wait for the park that ends the root. Without
 * `end()`'s quit grace, because a test waits for the answer rather than for a person to leave. A provider
 * error is handed back, as in any conversation, so it ends `completed` with the error's text.
 */
export async function runToPark(rollout: Rollout, text: string): Promise<RolloutResult> {
  const root = begin(rollout, text);
  root.endOnIdle = true;
  await root.done;
  return rollout.result();
}

/** `runToPark` through a `Session`, so the session knows its root. */
export function oneTask(session: Session, text: string): Promise<RolloutResult> {
  session.start();
  return runToPark(session.rollout, text);
}
