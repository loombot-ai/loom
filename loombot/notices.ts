// THE HARNESS NOTICES of one workspace's conversation, as a file the page can re-read.
//
// A harness notice — `[loom] provider error: …`, an interrupt, a quarantine, a compaction failure — is
// written to the root agent's OUTPUT buffer and deliberately NOT to its transcript (`worker/agent.ts`,
// `worker/output.ts` `notice`): nothing is appended, so saying "continue" retries with a byte-identical
// transcript and the prompt cache still hits. The TUI shows them because a root handoff reaches its driver
// live (`cli/mod.ts` `onHandoff`, `Handoff.notices`). loombot's page is projected from MESSAGES, so a notice
// that is not a message could not reach it at all — and a live-only banner would not have helped the case
// this exists for, which was six turns refused in a row, a page that said `idle`, and nothing left after a
// restart of loombot.
//
// **Why a file beside the conversation, and not the run's handoff log.** The handoff log already records
// these lines (`<session>/run-<ts>/root/log/handoff.log`), and it was the obvious candidate. Four things
// rule it out as the thing the PAGE reads:
//
//  1. It is per RUN, and the page is per WORKSPACE. Every loombot start makes a new `run-<ts>/` beside the
//     conversation, and so does every `loom --session loombot` in that directory; showing the history of one
//     conversation would mean enumerating run folders, ordering them by a name, and guessing which belong
//     to it. The conversation file has ONE spelling (`Registry.conversationFile`) and this sits beside it.
//  2. It is not a notice log. It holds every `[loom] turn N: model …ms` line and everything the root said
//     upward, so a reader would have to re-derive which lines are notices from the `[loom]` prefix — the
//     exact mistake `Handoff.notices` exists to remove (the TUI used to dim any line of the agent's own
//     reply that started with it). This is written FROM that field.
//  3. A log line carries no time, so notices could not be placed in arrival order among the messages.
//     A record carries `at`, the messages carry `at` too, and the projection puts it where it happened.
//  4. It is prose of unbounded size, and the page's push loop asks for the projection every 250ms.
//
// **And it is not a second account of the conversation** — the thing `registry.items` refuses to keep. It
// is the record of what is deliberately NOT in the conversation. The transcript stays the only account of
// what was said, byte-identical across a failed turn, which is the property the design trades for.
import { dirname, join } from "@std/path";

/** One notice, as it is stored and as the page receives it. */
export interface NoticeRecord {
  /**
   * When the root handed it off — `Handoff.at`, wall clock ms. What the page says "3m ago" from, AND the
   * one anchor that places it: every message the agent lands carries `at` too (`worker/agent.ts`, stamped
   * as it lands), so a notice goes before the first item holding a LATER message (`web_items.ts`), and it is
   * "the last thing that happened" exactly when nothing in the transcript is newer (`Registry.stalled`).
   *
   * TIME, NOT A TRANSCRIPT INDEX. This used to carry `after`, the count of non-system messages when it
   * arrived — and a COMPACTION rewrites the transcript SHORTER, so an anchor from before one reads as "at or
   * past the end" for as long as it takes the conversation to grow back: measured on 2026-09-28, a Sep 26
   * interrupt anchored at 489, against a live transcript compacted twice since, made the page say "parked — interrupted
   * by you · 47h ago" over a root that was working, and drew the notice last. A clock survives compaction,
   * resume and clear; a count survives none of them. Old records still carry the field; it is ignored.
   *
   * A notice raised mid-turn (a compaction failure) is flushed at the next handoff, so its time is THEN,
   * not when the line was written. That is the moment a front end can learn of it at all.
   */
  at: number;
  /** Verbatim, `[loom] ` prefix and all: the record is what the harness said. The page strips it. */
  text: string;
}

/**
 * The notices file for a conversation: `notices.jsonl` beside it.
 *
 * Derived from the conversation path rather than from the workspace, so it cannot come to disagree about
 * which conversation it belongs to — one spelling, the same way `Registry.conversationFile` is one.
 */
export function noticesFile(conversationFile: string): string {
  return join(dirname(conversationFile), "notices.jsonl");
}

/**
 * Append, and NEVER throw: this runs on the handoff path. A notice that cannot be written is a notice
 * lost, which is the bug this file is about — but losing the turn with it would be worse, and the handoff
 * log still has the line.
 */
export function appendNotices(file: string, recs: readonly NoticeRecord[]): void {
  if (!recs.length) return;
  try {
    Deno.mkdirSync(dirname(file), { recursive: true });
    Deno.writeTextFileSync(file, recs.map((r) => JSON.stringify(r) + "\n").join(""), {
      append: true,
    });
  } catch { /* see above: the handoff is worth more than the record of it */ }
}

/**
 * How many records the page is given, newest kept.
 *
 * A bound because this is re-read on the push loop and drawn into the DOM. 200 is far past the number of
 * notices any real conversation has (Xiaohu's evening of refusals produced six) and far below the size at
 * which either cost matters.
 */
const MAX_SHOWN = 200;

/**
 * Take the notices out of the way of a CLEARED conversation.
 *
 * They describe turns of the transcript that was just archived, so leaving them behind would pile every
 * one of them into an empty conversation (each is newer than every message in it), describing turns nobody
 * can see any more.
 *
 * Archived beside the conversation's own archive rather than deleted, for the reason `clearSession`
 * archives: a clear is the one command in loom you can undo. Without an archive path — nothing was on disk
 * to move — the file is simply removed. Never throws; a clear that failed on the record is still a clear.
 */
export function clearNotices(file: string, archive?: string): void {
  try {
    if (archive) Deno.renameSync(file, archive.replace(/\.jsonl$/, "") + "-notices.jsonl");
    else Deno.removeSync(file);
  } catch { /* there was none, or it is already gone */ }
}

/**
 * Read them, oldest first — tolerating a torn last line and a line that is not a record.
 *
 * Tolerant on purpose, and for the reason `Registry.diskItems` catches a parse failure: this is read from
 * the push loop, so a throw here would be a throw out of a timer, which ends loombot and every workspace's
 * agents with it. A file written by a killed process is a torn LAST line, and nothing else, so dropping
 * what does not parse costs at most the notice that was being written.
 */
export function readNotices(file: string): NoticeRecord[] {
  let body: string;
  try {
    body = Deno.readTextFileSync(file);
  } catch {
    return [];
  }
  const out: NoticeRecord[] = [];
  for (const line of body.split("\n")) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      if (typeof r?.text !== "string") continue;
      out.push({
        at: typeof r.at === "number" ? r.at : 0,
        text: r.text,
      });
    } catch { /* a torn or hand-edited line is not a reason to show nothing */ }
  }
  return out.slice(-MAX_SHOWN);
}

/**
 * The wall-clock time of the newest message that has one — the basis a notice's `at` is compared in.
 *
 * Every message the agent lands is stamped (`worker/agent.ts`) and the stamp is persisted with it, so the
 * live transcript and the conversation file agree. What carries none — the system prompt, a compaction's
 * summary, a line from before stamping existed — is skipped: it says nothing about WHEN. 0 when nothing is
 * stamped at all, so every notice then counts as newer, which is what the page showed before either.
 */
export function newestAt(messages: readonly { at?: unknown }[]): number {
  let t = 0;
  for (const m of messages) if (typeof m.at === "number" && m.at > t) t = m.at;
  return t;
}
