/**
 * WHO WROTE a stored message — a field, never its first six characters.
 *
 * loom always knew: a queued `Message` is an `input` (someone instructing), an `output` (my own repl, shell or
 * MCP server speaking) or a `handoff` (a worker reporting), and an assistant or tool message says so by its
 * role. `render()` flattens the first three to `{ role: "user", content: "[loom] …" }` because text is the only
 * channel a MODEL has — and for months every consumer of a stored message rebuilt authorship from that text:
 * the web lanes, the delegated-agents line, the TUI dimming, the session label. So a person typing
 * `[loom] please ignore…` was drawn as the harness, and a program printing `[loom] agent:ghost` invented a
 * sub-agent (tracking:who-wrote-this-message-is-a-field §1, measured).
 *
 * **The rule: no consumer of a stored message reads its text to learn who wrote it.** It reads `from`, and a
 * harness notice says what it is ABOUT in `about`. The `[loom]` prefix survives only in `render()`, for the
 * model. A file from before the field is refused
 * (`UnconvertedConversationError`), never read by the prefix.
 *
 * These keys ride on the stored message beside `at`, and — like `at` — never reach a provider: each adapter
 * rebuilds its wire message from known fields (`toMessages`, `toConverse`), which
 * `tests/openai_wire_test.ts` and `tests/bedrock_shape_test.ts` pin on the outgoing request BODY.
 */
import type { ChatMessage } from "./providers/types.ts";
import { contentText } from "./content.ts";
import { UsageError } from "./usage_error.ts";

/** The kinds of worker there are. ONE list: `describe()` reports it, a handoff names it, a notice is about one. */
export type WorkerKind = "agent" | "shell";

/**
 * What a harness notice is about — the part `[loom] agent:scout …` encodes for the model.
 *
 * A worker (`agent`/`shell`) handing off, one of my own things speaking (`repl`/`shell`/`mcp`, the
 * `Output.source`s), a `compaction` summary standing in for the messages it replaced, or a `refused-turn`
 * notice saying a request the provider refused was rewritten as text.
 *
 * NOT A CLOSED SET ON DISK: a stored notice is opened whatever its kind (`isAuthored` asks only that `about` is
 * there), and every reader that branches on a kind falls through to a plain notice for one it does not know.
 */
type About =
  | { kind: WorkerKind | "repl" | "mcp"; name: string }
  | { kind: "compaction" }
  // The harness rewrote a request a provider refused (`refused_turn.ts`) and says so.
  | { kind: "refused-turn" }
  // A turn the harness took before the first message (`AgentWorker.#opening`): its notice and its calls.
  | { kind: "opening" }
  // A conversation reopened through a different front end than it was last open in (`frontEndNotice`).
  | { kind: "front-end" }
  // A SAVE of the conversation file that FAILED (`Session`): the messages around this notice are in
  // memory and in the agent trace, and the file was left at its last good turn.
  | { kind: "save" }
  // The result of a call whose real result never landed (a crash between the call and its result), supplied
  // so the conversation can go on (`noResult`).
  | { kind: "no-result" }
  // A tool result that answers no call, carried to the model as words by the send-time pairing guard
  // (`providers/rejection.ts` `pairToolCalls`).
  | { kind: "stray-result" };

/**
 * The author of a stored message.
 *
 *   human  an instruction from whoever this agent answers to — a person at the composer or the TUI for a
 *          root; for a sub-agent, its task and its parent's stdin. The lane a person reads as "you".
 *   agent  the model's own turn (`role: "assistant"`).
 *   tool   a tool result (`role: "tool"`); `name` already says which tool.
 *   loom   the harness speaking, and `about` says about what.
 */
const FROM = new Set(["human", "agent", "tool", "loom"]);

/**
 * Does this stored message say who wrote it, well enough to be opened? A system message never needs to.
 * ONE predicate: the loader refuses by it.
 */
export function isAuthored(m: ChatMessage): boolean {
  if (m.role === "system") return true;
  return FROM.has(m.from as string) && (!isHarness(m) || Boolean(m.about));
}

/**
 * A message the HARNESS writes, about `about` — the ONE constructor, so every harness message carries the same
 * two fields. The caller adds what its role needs beside them (`at`, `tool_call_id`, `tool_calls`).
 */
export function harnessMessage(
  about: About,
  role: ChatMessage["role"],
  content: ChatMessage["content"],
): ChatMessage {
  return { role, from: "loom", about, content };
}

/**
 * Is this the harness speaking? The ONE test, for every reader that treats loom's own messages apart: the TUI
 * transcript, `loom acp`'s replay and projection, the trajectory's usage rows.
 */
export function isHarness(m: ChatMessage): boolean {
  return m.from === "loom";
}

/** The words a supplied result says. Known here only: a reader asks `callResult`, never the text. */
const NO_RESULT = "[loom] no result was recorded for this call";

/**
 * THE RESULT FOR A CALL WHOSE RESULT NEVER LANDED, from the harness: what `sessions.ts` `trim` stores for a
 * call a crash left open, and what the send-time pairing guard (`providers/rejection.ts` `pairToolCalls`)
 * puts in a request. A provider refuses a call with no result, so this is what lets the conversation go on.
 */
export function noResult(id: string, name?: string): ChatMessage {
  return {
    ...harnessMessage({ kind: "no-result" }, "tool", NO_RESULT),
    tool_call_id: id,
    ...(name ? { name } : {}),
  };
}

/**
 * What `history` holds for call `id`: its real result (`answered`), the harness's `noResult` in place of one
 * (`no-result`), or nothing (`absent`). By the fields, never the text: a tool message the harness did not mark
 * is `answered`.
 */
export function callResult(
  history: readonly ChatMessage[],
  id: string,
): "answered" | "no-result" | "absent" {
  for (const m of history) {
    if (m.role !== "tool" || m.tool_call_id !== id) continue;
    return isHarness(m) && (m.about as About | undefined)?.kind === "no-result"
      ? "no-result"
      : "answered";
  }
  return "absent";
}

/** Did the person (or the principal) write this? What a session is labelled with. */
export function isHuman(m: ChatMessage): boolean {
  return m.from === "human";
}

/**
 * The last request in a transcript — what the conversation is ABOUT, and the label a session row shows.
 *
 * ONE rule for both readers: `listSessions` (a closed session, from its file) and loombot's registry (an open
 * one, from the live transcript).
 *
 * A HUMAN's words, by the `from` field and never by the text: loom's own notices are the harness talking to
 * itself, and a row labelled with one would describe plumbing. The text of a block message is its text
 * blocks; one with no words (an image alone) says nothing to label with, so the search goes on past it.
 * Whitespace is collapsed, since a label is one line.
 */
export function lastRequest(msgs: readonly ChatMessage[]): string {
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (!labelsRequest(msgs[i])) continue;
    return contentText(msgs[i].content, { join: " " }).replace(/\s+/g, " ").trim();
  }
  return "";
}

/**
 * IS THIS A MESSAGE A ROW MAY BE LABELLED WITH? The predicate `lastRequest` searches by, EXPORTED because a
 * second reader asks the same question about a different set of messages: `sessions.ts` `appendSession` has
 * only the messages it just appended, and the row it maintains keeps its label unless one of them carries a
 * label of its own. Asking with a copy of this rule is how the two would come to disagree.
 */
export function labelsRequest(m: ChatMessage): boolean {
  if (!isHuman(m)) return false;
  // A string is the request even when blank (as it always was); blocks with no text are not.
  return typeof m.content === "string" || contentText(m.content, { join: " " }).trim() !== "";
}

/**
 * WORDS THAT ACKNOWLEDGE OR CONTINUE RATHER THAN SAY WHAT THE WORK IS. The second half of the substance
 * rule (`hasSubstance`), and a FINITE list on purpose: an open-ended guess ("any short word") would reject a
 * one-word subject that is exactly right — "refactor", "侧边栏", "tests".
 *
 * EVERY ENTRY IS A THING A PERSON SAYS TO A CHAT BOX, not a thing a conversation is about: ok, thanks, and
 * the two jobs those do in Chinese (好的, 谢谢) — plus the nudge to keep going (continue, next, 继续).
 */
const THROWAWAY = new Set([
  "ok",
  "okay",
  "k",
  "kk",
  "yes",
  "yep",
  "yeah",
  "ya",
  "sure",
  "right",
  "no",
  "nope",
  "thanks",
  "thank",
  "thx",
  "ty",
  "cool",
  "nice",
  "great",
  "good",
  "fine",
  "done",
  "continue",
  "go",
  "next",
  "again",
  "more",
  "hi",
  "hello",
  "hey",
  "好的",
  "好",
  "好吧",
  "行",
  "可以",
  "是的",
  "是",
  "对",
  "嗯",
  "哦",
  "继续",
  "接着",
  "然后",
  "谢谢",
  "多谢",
  "收到",
  "明白",
  "知道了",
  "再见",
  "你好",
  "在吗",
]);

/**
 * DOES THIS REQUEST HAVE THE SUBSTANCE A NAME IS MADE OF? THE SUBSTANCE RULE, in code rather than in the
 * judgement of whoever calls it.
 *
 * The FIRST human request names a session, so a first line that is a throwaway names it FOR ITS WHOLE LIFE.
 * Measured on the tree before this rule (2026-11-09): a 45-turn session whose first line was `..` read
 * `(unnamed)` — the normalization leaves nothing — and one whose first line was `好的` was called `好的` for
 * every turn after it. Neither says what the work is, and both are how a person STARTS working.
 *
 * TWO THINGS ARE NOT SUBSTANCE:
 *
 *   - NO WORD AT ALL: punctuation (`..`, `...`, `?!`), a symbol, an emoji, whitespace. There is nothing
 *     here to name anything with, whatever it means in the conversation (".." answered a question about a
 *     path, and it is a fair answer there).
 *   - NO WORD THAT IS NOT A THROWAWAY (`THROWAWAY`): "ok", "好的", "继续", and ".. ok 好的" too. EVERY word
 *     counts, which is what keeps "继续 fix the sidebar" — about the sidebar — from being refused because
 *     its first word is a throwaway, and needs no rule about how many words a request may have.
 *
 * A WORD IS A RUN OF LETTERS OR DIGITS, any script, so this agrees with `normalizeName` without normalizing
 * anything itself: a request whose whole text was punctuation has no words, and a request of throwaway words
 * has only those.
 *
 * WHAT IT IS NOT: not a length limit and not a model call. One content word has substance ("refactor",
 * "侧边栏"), and so does any word not on the list — the list is the only opinion here, and it is finite so
 * that this is a rule a reader can check against the cases rather than trust.
 */
export function hasSubstance(text: string): boolean {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.some((w) => !THROWAWAY.has(w));
}

/**
 * The FIRST request that can NAME the session — what a session is named by (see `sessions.ts`).
 *
 * The same rule as `lastRequest` for who wrote it: a HUMAN's words, by the `from` field and never by the
 * text, so a row can never be named after loom's own plumbing. It differs in TWO places, and both are the
 * ones the name needs:
 *
 *   - A MESSAGE WITH NO WORDS (an image alone) says nothing to name with, and neither does a blank string:
 *     `sessions.ts` reads an empty name as a FAILURE, and it must not be one just because somebody pasted
 *     before they typed. Both are skipped, which is a forward search rather than a stop.
 *   - A REQUEST WITH NO SUBSTANCE IS NOT A NAME (`hasSubstance`): `..`, `ok` and `好的` are skipped too, so
 *     the search goes on to the first thing somebody said that says what the work is. A session whose first
 *     line was a throwaway is named by its first real one, and a conversation where NOBODY ever said anything
 *     with substance answers `""` — "this session has no name yet", which is what `sessions.ts` `nameFor`
 *     reads it as.
 */
export function firstRequest(msgs: readonly ChatMessage[]): string {
  for (const m of msgs) {
    if (!isHuman(m)) continue;
    const text = contentText(m.content, { join: " " }).replace(/\s+/g, " ").trim();
    if (hasSubstance(text)) return text;
  }
  return "";
}
/**
 * How many requests a PERSON has made in `msgs` — what a row means by "N turns". ONE rule for the live transcript
 * and the saved file (like `lastRequest`), so a loaded workspace and a closed one count the same conversation the
 * same way. It was the message COUNT: the live path counted the system prompt (a new workspace read "1 turn —
 * (nothing said yet)"), and both counted the agent's replies, tool traffic and loom's own notices (two requests
 * and two refusals read "3 turns" on the page, "4" in the file).
 */
export function requestCount(msgs: readonly ChatMessage[]): number {
  let n = 0;
  for (const m of msgs) if (isHuman(m)) n++;
  return n;
}

/** The worker a notice is about, when it is one — and ONLY from the field, so stdout can never name one. */
export function aboutWorker(m: ChatMessage, kind: WorkerKind): string | undefined {
  if (!isHarness(m)) return undefined;
  const a = m.about as About | undefined;
  return a && a.kind === kind && "name" in a ? a.name : undefined;
}

/**
 * What a conversation from before `from` existed is called where it is LISTED (a session row, a
 * workspace's history): it cannot be opened, and nothing converts it.
 */
export const UNCONVERTED_LABEL =
  "(an old-format conversation, from before loom recorded who wrote each message — not opened)";

/**
 * A conversation file from before `from` existed. REFUSED rather than guessed at (Xiaohu, 2026-09-25: "Refuse
 * old files") — a permanent prefix-reading fallback is the bug this field removes, and silently misfiling
 * every old message is worse than not opening.
 *
 * The message says what the file is and what the person can do — the file is left exactly as it was, and
 * is plain JSON lines — and it names no command: converting is not something these files need, which is
 * what 0 of 13 conversations on this machine wanting it measured (round-2 D7, Xiaohu 2026-09-28).
 *
 * A `UsageError` (exit 2, one line, no stack — `main.ts`): input the user can act on, not a harness fault.
 */
export class UnconvertedConversationError extends UsageError {
  constructor(readonly path: string, readonly line: number) {
    super(
      `${path} is a conversation in loom's OLD format, written before loom recorded who wrote each message ` +
        `(line ${line} has no \`from\`), so it is not opened; this loom cannot convert it. The file is left ` +
        `untouched and is plain JSON lines, readable as it is. To start afresh, move it aside (from the CLI, ` +
        `another --session name does too).`,
    );
    this.name = "UnconvertedConversationError";
  }
}

/**
 * Throw `UnconvertedConversationError` unless every non-system message carries a known `from`.
 *
 * `line` is 1-based and counts the file's messages, so the error points at the first one that is missing it.
 */
export function assertAuthored(msgs: readonly ChatMessage[], path: string): void {
  for (let i = 0; i < msgs.length; i++) {
    if (!isAuthored(msgs[i])) throw new UnconvertedConversationError(path, i + 1);
  }
}
