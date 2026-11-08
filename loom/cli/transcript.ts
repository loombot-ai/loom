// The transcript, projected into what the screen shows. **Pure**, so it is testable without a
// terminal — and it is the ONE source the display is built from.
//
// Why one source: the live screen used to be assembled from `Activity` events while a resumed screen
// was assembled from the transcript, and the two disagreed. The disagreement had a cost — an agent
// answered "Nearly, I'm on the last step" on a turn that also called a tool, the live screen dropped
// it (text only reached the buffer on turns that STOPPED), and the user concluded loom would not
// reply. Resuming the same session printed it. Projecting the transcript makes that class of bug
// unrepresentable: if the model saw it, the screen shows it.
//
// The projection is deliberately lossy in one direction only. Turns you and the agent took are
// verbatim; everything else — tool calls, their results, repl output, `[loom]` machinery — collapses
// into a count plus the last couple of lines, because that is the part nobody re-reads.
import type { ChatMessage } from "../providers/types.ts";
import { isLoom } from "../provenance.ts";
import { contentText } from "../content.ts";

/**
 * One thing on screen. `machine` is a whole run of machinery, already collapsed.
 *
 * `notice` is the one item `project` never produces: the welcome line, a `/help` page, "interrupted".
 * Those are the driver talking to you rather than anything the model saw, so they have no transcript
 * to come from — but they still belong in the record, in arrival order with everything else.
 */
export type Item =
  | { kind: "you"; text: string }
  | { kind: "agent"; text: string }
  /**
   * `meta` is the METADATA of the newest line when that line is an exec's result — a compact summary
   * (`metaSummary`), shown by both renderers as metadata, apart from the value. Absent otherwise, so it
   * can never sit under a line it does not describe.
   */
  | { kind: "machine"; count: number; tail: string[]; meta?: string }
  | { kind: "notice"; text: string };

/** How many machinery lines survive the collapse. Two, so you can see what is happening now and
 * what happened just before it — one line is a spinner, and the rest is in the logs and `/jobs`. */
export const TAIL = 2;

/**
 * How many characters of a machinery line survive.
 *
 * `TAIL` bounds how many LINES you see; this bounds how WIDE one is, and without it the collapse only
 * handled transcripts that are tall. A tool result that is one 4,000-character line was printed whole,
 * and the `(+N lines)` suffix cheerfully said "+0 lines" while flooding the screen.
 *
 * 100 because that is about one visual line in both renderers — a terminal is usually 80-120 columns, and
 * the web page is `max-width:900px` at 14px monospace. Requested by Xiaohu 2026-09-21.
 */
export const WIDTH = 100;

/**
 * The text `project` reads a message as — an image block included, as the literal "(image)", and a
 * document as its format, "(pdf)".
 *
 * EXPORTED because `loombot/web.ts` has to ask the same question this answers: its projection pairs
 * `project`'s items back to the messages they came from, and the pairing drifts unless "does this
 * message say anything" is decided by the same function in both. A second copy of the rule was what
 * made an image render against the wrong item (see `projectRich`).
 */
export function textOf(content: unknown): string {
  // An attachment is NAMED, so the terminal says a file went with the message; the parts run together.
  return contentText(content, {
    image: () => "(image)",
    document: (b) => `(${(b.format as string | undefined) ?? "document"})`,
    join: "",
  }).trim();
}

/**
 * First line, whitespace-collapsed, capped at `WIDTH`, with a count of what was dropped.
 *
 * **The cap is applied to the line and the `(+N lines)` suffix is appended AFTER it**, deliberately: the
 * suffix is the part that says something was dropped, so letting a long line push it past the cap would
 * remove exactly the information the cap makes more necessary. A capped line therefore reads
 * `<100 chars>… (+3 lines)` and is at most `WIDTH` plus that short suffix.
 *
 * ONE place, and that is the point — this is inside `project`, and both renderers are built on it: the TUI
 * draws from it, and `loombot/web.ts` keeps "`project`'s already-collapsed text" for machinery. Capping in
 * either renderer would have fixed one and left the other.
 */
function oneLine(s: string): string {
  const lines = s.trimEnd().split("\n"); // not /\s+$/: quadratic on a long inner whitespace run
  const head = lines[0].replace(/\s+/g, " ").trim();
  const cut = head.length > WIDTH ? head.slice(0, WIDTH) + "…" : head;
  const more = lines.length > 1 ? ` (+${lines.length - 1} lines)` : "";
  return cut + more;
}

/**
 * An exec's metadata as one short line: `273ms · procs_free 7 · returned`.
 *
 * Its own format, not the JSON the model reads, because a screen shows it to a PERSON as metadata:
 * `elapsed_ms` becomes a duration, a `true` flag its name, a string (`message`) itself, anything else
 * `key value`. Capped at `WIDTH` like every machinery line. `undefined` when there is none.
 *
 * Exported so the page summarises with the same function — two copies are two formats.
 */
export function metaSummary(meta: unknown): string | undefined {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return undefined;
  const parts = Object.entries(meta as Record<string, unknown>).flatMap(([k, v]) => {
    if (k === "elapsed_ms" && typeof v === "number") return [`${v}ms`];
    if (v === true) return [k];
    if (v === false || v === undefined || v === null) return [];
    if (typeof v === "string") return [v];
    if (typeof v === "number") return [`${k} ${v}`];
    return [`${k} ${JSON.stringify(v)}`];
  });
  if (!parts.length) return undefined;
  const line = parts.join(" · ").replace(/\s+/g, " ");
  return line.length > WIDTH ? line.slice(0, WIDTH) + "…" : line;
}

/** `repl_run {"code":"return 1"}` → `repl_run return 1`. The arguments are the interesting part. */
function callLine(call: Record<string, unknown>): string {
  const fn = (call.function ?? {}) as { name?: string; arguments?: string };
  const name = String(fn.name ?? "tool");
  let args = "";
  try {
    const parsed = JSON.parse(String(fn.arguments ?? "{}"));
    // `code` is the whole point of a repl call; anything else reads better as its values.
    args = typeof parsed.code === "string"
      ? parsed.code
      : Object.entries(parsed).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(" ");
  } catch {
    args = String(fn.arguments ?? "");
  }
  return oneLine(args ? `${name} ${args}` : name);
}

/**
 * Project a transcript into display items.
 *
 * Consecutive machinery is merged into one `machine` item, so a turn that ran thirty execs is one
 * collapsed row rather than thirty.
 *
 * AND A COMPACTION'S SUMMARY IS MACHINERY ON PURPOSE (Xiaohu, 2026-10-23: "after a compaction, can a person
 * see that summary on the page: no need to see it"). It is a `[loom]` message, so it collapses like any
 * other harness line - two lines, capped - and the archive it points at is a file no route serves. That is
 * the DECISION rather than an oversight: do not add a branch here to draw it in full, and do not add a route
 * for `history-<n>.jsonl`, without asking again. An assistant message can contribute BOTH: its prose is a turn of
 * the conversation, and its tool calls are machinery — that split is exactly what the old code got
 * wrong by treating a message with tool calls as having nothing to say.
 */
export function project(messages: ChatMessage[]): Item[] {
  return projectWithSources(messages).items;
}

/**
 * `project`, and for each item the messages it was built from.
 *
 * ONE WALK, so the items and their sources cannot disagree. `sources[k]` is the messages item `k` was built from: the one message of a `you` or `agent` item, and the
 * tool results and harness messages of a `machine` item (a tool CALL is a line with no message of its own).
 * It is what lets a richer renderer (`loombot/web_items.ts`) draw an item's images from its OWN messages
 * without re-deriving which messages those are — a second copy of these rules drifted three times — and
 * what places a harness notice among the items by TIME (each message carries `at`; `loombot/web_items.ts`).
 *
 * (It used to return `ends` too — per item, how many non-system messages had been read — as the anchor for
 * notices. A compaction rewrites the transcript shorter, so an index anchor from before one pointed past
 * the end; time is the one anchor that survives compaction, resume and clear, so `ends` went.)
 */
export function projectWithSources(
  messages: ChatMessage[],
): { items: Item[]; sources: ChatMessage[][] } {
  const items: Item[] = [];
  /** Parallel to `items`: the messages each was built from (see above). */
  const sources: ChatMessage[][] = [];
  const add = (it: Item, from: ChatMessage[]) => {
    items.push(it);
    sources.push(from);
  };
  // Merge into the trailing machine item, or start one.
  const machine = (line: string, meta: string | undefined, from: ChatMessage | undefined) => {
    const last = items.at(-1);
    if (last?.kind === "machine") {
      if (from) sources[sources.length - 1].push(from);
      last.count++;
      last.tail = [...last.tail, line].slice(-TAIL);
      if (meta) last.meta = meta;
      else delete last.meta;
    } else {
      add(
        { kind: "machine", count: 1, tail: [line], ...(meta ? { meta } : {}) },
        from ? [from] : [],
      );
    }
  };

  for (const m of messages) {
    const role = String(m.role ?? "");
    // The system prompt is the cache prefix, not a turn — and it is thousands of tokens.
    if (role === "system") continue;
    const text = textOf(m.content);

    if (role === "user") {
      // WHO WROTE IT decides the lane — the `from` field, never the text (`../provenance.ts`). A person
      // typing "[loom] …" is you; the harness is machinery. The prefix is stripped from a notice's LINE
      // only because it is the model's marker and says nothing on a screen that already dims the row.
      if (text && !isLoom(m)) add({ kind: "you", text }, [m]);
      else if (text) machine(oneLine(text.replace(/^\[loom\]\s*/, "")), undefined, m);
      continue;
    }
    if (role === "assistant") {
      if (text) add({ kind: "agent", text }, [m]);
      // A tool CALL is a line with no message behind it: its message is the agent item's, if any.
      for (const c of (m.tool_calls ?? []) as Record<string, unknown>[]) {
        machine(callLine(c), undefined, undefined);
      }
      continue;
    }
    // A tool result: its VALUE collapsed to one grey line, and its METADATA — a field, never part of
    // the value (`../providers/tool_meta.ts`) — summarised beside it for the renderer to show as
    // metadata. A result with no value is its metadata alone, which is still a step worth counting.
    const meta = role === "tool" ? metaSummary(m.meta) : undefined;
    if (role === "tool" && (text || meta)) machine(text ? oneLine(text) : "", meta, m);
  }
  return { items, sources };
}

/**
 * Your past requests, oldest first — what ↑ walks back through in the input box.
 *
 * Another projection of the same items, rather than a second reading of the transcript, so it cannot
 * disagree with what is on screen: a line you can see above the prompt is a line ↑ can recall, and a
 * harness notice — the harness talking to itself — is neither, because `project` already classified
 * it as machinery. Recalling one into your input box would never be what you wanted.
 *
 * It exists because the history used to start EMPTY on every launch. `--resume last` restored the
 * conversation to the screen and to the model, and then ↑ found nothing to recall, which is the one
 * place a person looks for a message they just sent.
 */
export function requests(items: Item[]): string[] {
  return items.flatMap((i) => i.kind === "you" ? [i.text] : []);
}

/**
 * Where the frozen part of the screen ends.
 *
 * A trailing `machine` item is still GROWING — the next tool result changes its count — so it cannot
 * be written into scrollback yet. Everything before it is final and never changes again. That is the
 * whole of the live/durable seam: no flags, no bookkeeping, just "is the last item still open".
 */
export function split(items: Item[]): { frozen: Item[]; open?: Item } {
  const last = items.at(-1);
  return last?.kind === "machine" ? { frozen: items.slice(0, -1), open: last } : { frozen: items };
}
