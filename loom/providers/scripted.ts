// Deterministic provider for hermetic tests. `script` is a list of turns:
//   {"tool": "python", "args": {...}}          // one tool call
//   {"tools": [{"name":.., "args":..}, ...]}    // parallel tool calls
//   {"text": "..."}                             // a prose-only turn; the episode continues
//   {"final": "text"}                           // end the episode
//   {"sent": true}                              // end the episode, answering WHAT IT WAS SENT (below)
// Returned in order, ignoring model input — except `sent`, whose reply is the JSON list of every non-system
// message it was given, `[{role, text}]`, so a test driving a subprocess can assert what the model read.
import type { AssistantTurn, ChatMessage, GenerateOptions, Provider } from "./types.ts";
import { limitsOf } from "./attachment_limits.ts";

// deno-lint-ignore no-explicit-any
type Step = Record<string, any>;

export class ScriptedProvider implements Provider {
  /** Bedrock's — the strictest a real run uses — so a hermetic test is refused exactly where production is. */
  readonly attachmentLimits = limitsOf("scripted");

  private i = 0;
  constructor(private script: Step[]) {}

  // Takes the options and ignores them: nothing here waits, so nothing can be aborted.
  generate(_m?: unknown, _t?: unknown, _o?: GenerateOptions): Promise<AssistantTurn> {
    // COMPACTION is answered without consuming a step, and it is told apart by `opts.purpose`.
    //
    // It used to be told apart by having NO TOOL SCHEMAS, which was true while compaction was one
    // tool-less provider call. It is now a FORK of the agent, sending the parent's exact tool list on
    // purpose (the prefix cache matches only if it does), so the payloads are identical and the marker
    // has to be explicit. Keying on `_t.length === 0` here would silently hand the compactor the
    // ROOT's next scripted step — the "a live child eats the root's turns" hang, arriving on a path no
    // test asked for a child on.
    //
    // Prose and no tool call, so the fork answers, parks, hands off, and is done in one turn.
    //
    // Sharing the script made every compaction test depend on WHEN compaction fired. A summariser
    // call stole the next turn (so the transcript came out shorter, and `MIN_GROWTH` then behaved
    // differently) and returned that turn's text — usually "" for a tool step, which reads as "the
    // summariser returned nothing" and falls back to truncation. So a threshold change re-timed
    // compaction and two tests failed for reasons that had nothing to do with either threshold.
    if (_o?.purpose === "compaction") {
      return Promise.resolve({ text: "[scripted] the head, summarised", toolCalls: [] });
    }
    if (this.i >= this.script.length) {
      return Promise.resolve({ text: "[scripted] end of script", toolCalls: [] });
    }
    const step = this.script[this.i++];
    // A STEP THAT THROWS, which is how a test drives the FAILURE half of the agent loop — a 400, a 502, a
    // fired deadline — without a fake endpoint per case. The object is thrown AS IT IS, so a step can
    // throw anything a provider can: a `ProviderRejection` with its status, a `TurnDeadlineError`, a bare
    // `Error`. Nothing here decides what a failure means; the agent does, and that is the code under test.
    if ("throws" in step) throw step.throws;
    // `usage` in a step is passed straight through, which is how a test drives anything that
    // reacts to context size (compaction) without a real model.
    const usage = step.usage;
    // A turn that is PROSE and nothing else — no tool call, and the episode CONTINUES. This exists to
    // reproduce a model emitting text loom cannot act on: a malformed fenced block, a half-written call, a
    // refusal. Before it, `scripted:` could only express well-formed calls, so the whole class of "the model
    // said something unusable" was untestable — and one instance of it shipped (an unclosed ```repl_run
    // fence, which loom correctly refused to run and silently did nothing about).
    // Only when there is NO call: `{"text": ..., "tool": ...}` already means "prose AND a call", which
    // `rollout_surface_test` depends on (prose on a tool-call turn must reach the screen). Matching on `text`
    // alone silently DISCARDED the tool call — caught by that test failing in isolation.
    if ("text" in step && !("tool" in step) && !("tools" in step)) {
      return Promise.resolve({
        text: String((step as { text: unknown }).text),
        toolCalls: [],
        ...(usage ? { usage } : {}),
      });
    }
    if ("sent" in step) {
      const sent = ((_m ?? []) as ChatMessage[]).filter((m) => m.role !== "system").map((m) => ({
        role: m.role,
        text: typeof m.content === "string"
          ? m.content
          : Array.isArray(m.content)
          ? m.content.map((p: { text?: unknown }) => typeof p?.text === "string" ? p.text : "")
            .join("")
          : "",
      }));
      return Promise.resolve({
        text: JSON.stringify(sent),
        toolCalls: [],
        ...(usage ? { usage } : {}),
      });
    }
    if ("final" in step) {
      return Promise.resolve({ text: step.final, toolCalls: [], ...(usage ? { usage } : {}) });
    }
    const calls: Step[] = step.tools ?? [{ name: step.tool, args: step.args ?? {} }];
    return Promise.resolve({
      text: step.text ?? "",
      ...(usage ? { usage } : {}),
      toolCalls: calls.map((c, j) => ({
        id: `c${this.i}_${j}`,
        name: c.name,
        arguments: c.args ?? {},
      })),
    });
  }
}
