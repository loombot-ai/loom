// The SERVER SIDE of the web renderer: a transcript projected into the items the page draws.
//
// Split out of `web.ts` because this is the only part of the renderer that runs in DENO and can be
// tested by calling it: `projectRich` is `project` with the content blocks KEPT (the terminal renders an
// image as the literal string "(image)", which is the entire difference in the data path), and
// `welcomeItem` is the first thing a new conversation shows. Everything else web.ts serves is a string
// for the browser and can only be tested by parsing it.
//
// `web.ts` re-exports every name here for the tests; the registry imports THIS module, because `web.ts` also
// re-exports the page scripts and the daemon has no use for their source (`page_assets.ts`).
import { decodeBase64 } from "@std/encoding/base64";
import { projectWithSources } from "../loom/cli/transcript.ts";
import type { NoticeRecord } from "./notices.ts";
import { aboutWorker } from "../loom/provenance.ts";
import type { ChatMessage } from "../loom/providers/types.ts";
import type { ContentBlock } from "../loom/worker/types.ts";

/**
 * A block as the browser needs it: text as text, and a picture BY REFERENCE.
 *
 * **A PICTURE'S BYTES NEVER CROSS THIS FRAME** (2026-10-23, card t20261023-035736-5d77). A block used to
 * carry a `dataUrl` of the whole picture, base64 inlined — and every `state` frame
 * carries EVERY item, so one 3.75 MB screenshot (the provider's own cap, so a legal one) became 5,000,004
 * characters re-sent on every frame of every turn: measured, 65 MB for ONE frame of a 500-item session and
 * 261 MB for the four frames one turn sends (see the report on that card). Base64 of an already-compressed
 * image does not compress, so no amount of `permessage-deflate` could have saved a byte of it.
 *
 * What a block carries instead is the snapshot's own NAME — a content hash — and the page fetches
 * `/session/<id>/shown/<key>` (`loom/shown.ts`, `routes.ts`): content-addressed, served
 * `private, max-age=31536000, immutable`, so a browser asks for those bytes ONCE and never again. That is
 * the same address, and the same cache entry, a reply's `![alt](path)` picture already uses
 * (`client/markdown.js`), so one mechanism serves both and a picture shown twice is fetched once.
 *
 * `missing` is the OTHER half, and it is not decoration: a snapshot can go away under a page — a session
 * folder deleted and replaced, a run directory swept — where an inlined picture could not, because it WAS
 * the frame. A block that cannot name a picture says why, and the page prints that sentence instead of
 * drawing a broken image with no explanation.
 */
export type WebBlock =
  | { kind: "text"; text: string }
  | { kind: "image"; key: string }
  | { kind: "image"; missing: string };

/**
 * WHERE A PICTURE'S BYTES GO, and the key they are served under.
 *
 * The daemon's answer writes them beside the conversation (`loom/shown.ts` `writeSnapshot`, into the same
 * `shown/` a reply's snapshot goes to) and answers the content hash; a caller that has no such place
 * answers `missing` instead. **There is no third answer that inlines the bytes** — that is the whole point
 * of the type, and the reason it is a required argument in spirit: `projectRich` without one draws no
 * picture rather than a 5 MB frame.
 */
export type ImageSnapshots = (bytes: Uint8Array) => { key: string } | { missing: string };

/**
 * The options `projectRich` is asked with.
 *
 * `pictures` is OPTIONAL only so that a caller which has no transcript pictures to draw (a unit test, a
 * path with no session behind it) need not invent one. Omitting it does NOT fall back to inlining: every
 * image block then says `missing`, which is visible on the page and costs nothing on the wire.
 */
export interface Projection {
  notices?: readonly NoticeRecord[];
  pictures?: ImageSnapshots;
}

/** One thing on screen, with content blocks intact. `project`'s `Item` flattened to a string. */
export interface WebItem {
  kind: "you" | "agent" | "machine" | "notice";
  blocks: WebBlock[];
  /**
   * For `notice`: THIS IS THE HARNESS, not the page's own greeting.
   *
   * Both are notices and both are drawn in the notice lane, but only one of them is a report that
   * something went wrong with the run — a provider error, an interrupt, a quarantine, a compaction
   * failure — so only one of them is marked and stamped. A field rather than a fifth `kind` because the
   * lane, the colour and the socket protocol are already right: what the page adds is a marker and the
   * time (`client/conversation.js`).
   */
  harness?: true;
  /** For a harness `notice`: when it arrived, wall-clock ms (`NoticeRecord.at`). */
  at?: number;
  /** For `machine`: how many machinery messages collapsed into this. */
  count?: number;
  /**
   * For `machine`: the newest result's METADATA, summarised (`metaSummary`) — drawn small and apart from
   * the value, never inside a text block. Absent when the newest line is not an exec's result.
   */
  meta?: string;
  /**
   * For `machine`: sub-agents heard from in this run, if any.
   *
   * Kept to NAMES, deliberately. Delegation is invisible otherwise — a browser shows nothing while the
   * interesting work happens in a child — but a general reader wants "work was handed off and came back",
   * not loom's worker scheduling. Absent when nothing was delegated.
   */
  delegated?: string[];
  /**
   * For `agent`: the images this reply shows the human, as {href as written: snapshot name}
   * (`loom/shown.ts`), copied from the stored message's own `shown` field. The page draws `![alt](href)` from `/session/<id>/shown/<name>` when the href is here,
   * and as literal text when it is not. The reply's text itself is never rewritten.
   */
  shown?: Record<string, string>;
}

/**
 * `project()`, but images survive.
 *
 * Deliberately built ON `project` rather than beside it: the collapse rules — which messages are
 * machinery, how a run of them merges, that a message FROM loom is the harness talking — are
 * subtle, were arrived at by fixing real disagreements between the live and resumed screens, and must
 * not fork. So `project` decides the ITEMS and this decides their CONTENT.
 *
 * The pairing is positional: `project` emits one item per non-system message for `you`/`agent`, and
 * merges runs into one `machine` item. Machinery keeps `project`'s already-collapsed text, because
 * nobody re-reads it and an image inside tool machinery is not what this step is about.
 */
/**
 * Drop what a rendered image makes redundant: the `[attachment N](image)` placeholder, and the repl result
 * envelope that follows it.
 *
 * Only applied when an image is actually being rendered — otherwise the placeholder is the ONLY evidence
 * an image existed and removing it would lose information rather than tidy it.
 */
function stripImagePlaceholders(text: string): string {
  return text
    // TWO forms, and missing the second is what made a bare `(image)` survive the first version of this:
    // `[attachment N](image){…}` is a repl RESULT line with its envelope, and a bare `(image)` is what
    // `transcript.ts` writes for an image block by itself.
    // `[img N]` is the label before 662d1ce renamed it: every conversation stored before then still says
    // it, and those files are converted and opened, so the old spelling is a READER of stored history
    // here, not a wire format anyone still writes.
    .replace(/\[(?:attachment|img) \d+\]\(image\)(\{.*\})?/g, "")
    .replace(/^\s*\(image\)\s*$/gm, "")
    // A line that held nothing else is now blank; collapse the run rather than leaving a gap.
    .split("\n")
    .filter((l, i, a) => l.trim() !== "" || (i > 0 && a[i - 1].trim() !== ""))
    .join("\n")
    .trim();
}

export function projectRich(
  messages: ChatMessage[],
  opts: Projection = {},
): WebItem[] {
  const notices = opts.notices ?? [];
  // Each item WITH the messages it was built from, from `project`'s own walk. This file used to
  // re-derive them — a `speaking` list and a `machinery` list mirroring `project`'s rules, walked with
  // two cursors — and the mirror drifted three times (an assistant message with only tool calls, an
  // image-only message, and counting per message where `project` counts per line), each one rendering
  // images on the wrong item. One walk cannot disagree with itself.
  const { items, sources } = projectWithSources(messages);
  const rich = items.map((it, k) => {
    if (it.kind === "machine") {
      // Machinery keeps `project`'s already-collapsed text — nobody re-reads a tool call — but IMAGES
      // ride through. An image is the one thing inside machinery that is payload rather than noise, and
      // it is where images actually LIVE: `attach()` is called in a repl, so the block arrives on a
      // `role: "tool"` message, which `transcript.ts:109` collapses to one line. Found by the browser
      // test, which is the whole reason it drives a real browser instead of asserting on the projection:
      // I had assumed an image would arrive on an `agent` turn, and the assumption was wrong.
      const run = sources[k];
      const imgs: WebBlock[] = [];
      for (const m of run) {
        for (const b of blocksOf(m.content, opts.pictures)) if (b.kind === "image") imgs.push(b);
      }
      // The tail is written for the TERMINAL, where `[attachment 1](image)` is the only way to say an image was
      // there. Here the image itself is rendered right below it, so the placeholder is the same thing said
      // twice — and the repl's JSON envelope beside a picture is noise. Both are dropped when an image
      // rides along. Found in a screenshot: `[attachment 1](image){"elapsed_ms":68,"workers":0,…}` sat above the
      // picture it described.
      let tail = imgs.length ? stripImagePlaceholders(it.tail.join("\n")) : it.tail.join("\n");
      // **Delegation gets one line, deliberately.** A sub-agent spawning and reporting is otherwise
      // indistinguishable from any other machinery, so a browser shows nothing while the interesting work
      // happens elsewhere. But a nested transcript is the wrong cure: a person watching a task wants to
      // know work was handed off and came back, not how loom schedules workers. So: the names of the
      // sub-agents heard from in this run of machinery, and nothing else.
      //
      // From the FIELD: a notice about an agent names it in `about`. It used to be a regex over every
      // message's text, tool output included, so a program printing "[loom] agent:ghost" put a phantom
      // sub-agent on the page (measured, `who-wrote-this-message-is-a-field.md` §1).
      const delegated = [
        ...new Set(run.flatMap((m) => aboutWorker(m, "agent") ?? [])),
      ];
      if (delegated.length) {
        // **The one-line summary REPLACES the raw worker chatter it summarises.** Measured in a screenshot
        // from the pod: `delegated to researcher — reported back` sat directly below
        // `agent:researcher idle, waiting for input (+1 lines)` and a repl JSON envelope — the same fact
        // said twice, once in loom's internal vocabulary. Keeping both is worse than keeping neither.
        tail = tail
          .split("\n")
          .filter((line) => !delegated.some((name) => line.trim().startsWith(`agent:${name} `)))
          .join("\n");
      }
      return {
        kind: "machine" as const,
        count: it.count,
        ...(it.meta ? { meta: it.meta } : {}),
        blocks: [
          ...(tail.trim() ? [{ kind: "text" as const, text: tail }] : []),
          ...imgs,
        ],
        // Omitted entirely when nothing was delegated, so the common case carries no extra field.
        ...(delegated.length ? { delegated } : {}),
      };
    }
    if (it.kind === "notice") {
      return { kind: "notice" as const, blocks: [{ kind: "text" as const, text: it.text }] };
    }
    // BY SOURCE, not by text. Matching an item back to its message by comparing strings was the first
    // approach and it was wrong for a reason worth recording: `project`'s item text is a LOSSY render of
    // the content (an image block becomes the literal "(image)"), so comparing it against a rendering of
    // the same message that keeps images never matches, and the fallback silently dropped the image.
    // Caught by the test for an image on an ASSISTANT turn — a path no provider exercises yet, which is
    // exactly why it was worth writing.
    //
    // `project` names the message it built this item from (`sources`), so no string comparison at all.
    const m = sources[k][0];
    // THE PICTURES THIS REPLY SHOWS, as the stored message carries them (`loom/shown.ts`): written onto the
    // message when it landed, so they arrive in the same frame as its text and belong to THIS message only.
    const pics = it.kind === "agent" && m?.shown && typeof m.shown === "object"
      ? m.shown as Record<string, string>
      : undefined;
    return {
      kind: it.kind,
      blocks: m ? blocksOf(m.content, opts.pictures) : [{ kind: "text" as const, text: it.text }],
      ...(pics ? { shown: pics } : {}),
    };
  });
  return withNotices(rich, sources, notices);
}

/**
 * ONE harness notice as an item: the notice lane, marked as the harness, stamped with when it arrived.
 *
 * The `[loom] ` prefix is dropped for the reason `project` drops it from a machinery line — it is the
 * MODEL's marker for "this is the harness speaking", and a page that already draws the harness in its own
 * colour, with its own marker, says it better. The record on disk keeps it verbatim.
 */
function noticeItem(r: NoticeRecord): WebItem {
  return {
    kind: "notice",
    harness: true,
    at: r.at,
    blocks: [{ kind: "text", text: r.text.replace(/^\[loom\]\s*/, "").trim() }],
  };
}

/**
 * The notices, put back where they arrived — BY TIME.
 *
 * Every message carries `at`, stamped as it landed (`worker/agent.ts`), and so does every notice
 * (`NoticeRecord.at`), so a notice belongs before the first item holding a message NEWER than it. Nothing is
 * merged into an item and nothing is recomputed: the items are the transcript's own projection
 * (`projectWithSources` names each one's messages), and these sit between them. An item built only from
 * unstamped messages — a compaction's summary, a tool CALL line — takes the time of the item before it,
 * so it never pulls a notice above something that happened earlier.
 *
 * A NOTICE OLDER THAN THE WHOLE TRANSCRIPT goes FIRST, not last. That is the compaction case this used to
 * get wrong: it anchored by transcript index, a compaction rewrites the transcript shorter, and a notice
 * from before one was drawn at the bottom as the newest thing on the page (a two-day-old interrupt,
 * 2026-09-28). A clock survives compaction, resume and clear; an index survives none of them.
 *
 * ARRIVAL ORDER AMONG NOTICES ALWAYS HOLDS, because the file is read in order and this walks it once.
 */
function withNotices(
  items: WebItem[],
  sources: ChatMessage[][],
  notices: readonly NoticeRecord[],
): WebItem[] {
  if (!notices.length) return items;
  const out: WebItem[] = [];
  let n = 0;
  // The newest stamp seen so far, through item k: non-decreasing, whatever an unstamped message says.
  let t = 0;
  /**
   * NOTICES OLDER THAN THIS ARE NOT DRAWN.
   *
   * A COMPACTION PUTS TURNS OUT OF THE TRANSCRIPT, and a notice describing one of them now refers to
   * something no page can show - the same reason `clearNotices` takes a cleared conversation notices
   * away with it (`notices.ts`). So the floor rises to the compaction own time, and it rises rather
   * than being set, because a conversation can be compacted more than once and the newest compaction is
   * the one whose floor matters.
   *
   * ONLY A STAMPED COMPACTION RAISES IT, and an unstamped one is left alone on purpose. A transcript
   * written before 2026-10-14 carries a compaction message with no `at` (`loom/compact.ts`), and the only
   * dates near it belong to messages AFTER it: using one would hide every notice raised between the
   * compaction and the next landed message - and the notice raised there is a provider error on the very
   * next request, which is the one case this whole file exists for (Xiaohu, 2026-09-25). An undated
   * compaction therefore leaves the page as it was, until the next one.
   */
  let floor = 0;
  for (let k = 0; k < items.length; k++) {
    for (const m of sources[k]) if (typeof m.at === "number" && m.at > t) t = m.at;
    for (const m of sources[k]) {
      if (m.about?.kind === "compaction" && typeof m.at === "number" && m.at > floor) floor = m.at;
    }
    while (n < notices.length && notices[n].at < t) {
      if (notices[n].at >= floor) out.push(noticeItem(notices[n]));
      n++;
    }
    out.push(items[k]);
  }
  while (n < notices.length) {
    if (notices[n].at >= floor) out.push(noticeItem(notices[n]));
    n++;
  }
  return out;
}

function blocksOf(content: unknown, pictures?: ImageSnapshots): WebBlock[] {
  if (typeof content === "string") return [{ kind: "text", text: content }];
  if (!Array.isArray(content)) return [];
  const out: WebBlock[] = [];
  for (const b of content as ContentBlock[]) {
    if (b?.type === "text") out.push({ kind: "text", text: String(b.text ?? "") });
    else if (b?.type === "image") {
      // Fields verified against `repl.ts:459`, which is the only place an image block is built:
      // `{type, media_type, data, path}`, `data` already base64. Not guessed — a wrong field name here
      // would render a broken image with no error, which is the failure this step exists to catch.
      if (b.data) out.push(pictureBlock(b, pictures));
    } else if (b?.type === "document") {
      // A PASTED PDF (or an attached document) is not drawn — a browser has no thumbnail of one to give —
      // but it is NAMED, as the same placeholder the terminal draws (`textOf`), so a sent message never
      // silently hides that a file went with it.
      out.push({ kind: "text", text: `(${b.format ?? "document"})` });
    }
  }
  return out;
}

/**
 * ONE image block as the browser needs it: a snapshot KEY, or the reason there is none.
 *
 * THE RESOLUTION IS MEMOISED ON THE BLOCK ITSELF, and that is a cost argument rather than a flourish:
 * `registry.items()` is called for every watching socket on every 250 ms tick (`routes.ts` `push`), so
 * without this a session with a dozen screenshots would decode and hash tens of megabytes of base64 four
 * times a second to arrive at the same dozen names. The cache is a `WeakMap` keyed by the block object,
 * so it dies with the message: a transcript that is dropped or re-read (`loadSession`, a resume) starts
 * from nothing and cannot hand back a stale name. THE SINK IS PART OF THE ENTRY because two sessions — or
 * two tests — can project the same message objects into different folders and must not share an answer.
 */
const pictureCache = new WeakMap<object, { by: ImageSnapshots | undefined; block: WebBlock }>();

function pictureBlock(
  b: Extract<ContentBlock, { type: "image" }>,
  pictures: ImageSnapshots | undefined,
): WebBlock {
  const hit = pictureCache.get(b);
  if (hit && hit.by === pictures) return hit.block;
  const block = resolvePicture(b, pictures);
  pictureCache.set(b, { by: pictures, block });
  return block;
}

function resolvePicture(
  b: Extract<ContentBlock, { type: "image" }>,
  pictures: ImageSnapshots | undefined,
): WebBlock {
  // A PICTURE WITH NOBODY TO STORE IT IS DRAWN AS MISSING, never inlined. The one thing this module must
  // not be able to do again is put a picture's bytes back in a frame, and a fallback here would bring the
  // whole fault back for whatever caller forgot the sink — silently, and only on the wire.
  if (!pictures) return { kind: "image", missing: "no picture store was given to the projection" };
  let bytes: Uint8Array;
  try {
    bytes = decodeBase64(String(b.data));
  } catch {
    // `data` is `encodeBase64`'s output (`loom/blocks.ts:143`), so this is a block written by something
    // else — a hand-edited file, a provider that returned a broken part. Said, not drawn.
    return { kind: "image", missing: "the picture's bytes are not base64" };
  }
  const got = pictures(bytes);
  return "key" in got ? { kind: "image", key: got.key } : { kind: "image", missing: got.missing };
}

/**
 * A short orientation for a NEW conversation, as the one item the page already styles.
 *
 * **The terminal's counterpart is `loom/cli/mod.ts`'s `welcome()`, and this is deliberately NOT
 * shared with it.** Half of that text is keys — Ctrl-J, Ctrl-Z, Ctrl-D — which exist because a terminal
 * raises those questions and a browser does not. Sharing the function would mean either printing dead
 * keybindings into a web page or changing the terminal's greeting to suit the browser, and the branch
 * that decides WHEN to greet (`main.ts:501`) is the part worth copying, not the string.
 *
 * So what is kept and what is dropped:
 *
 *  - KEPT: the name, one line of what loom is, the provider, the mounted servers and the workdir. Those
 *    answer "am I pointed at the right thing", which is the stated purpose of the terminal line and is
 *    MORE pressing here — a browser tab shows none of the flags the server was started with.
 *  - DROPPED: Ctrl-J newline, Ctrl-Z bg, Ctrl-D exit. None has a meaning in the page. The input is an
 *    `<input>`, not a `<textarea>`, so there is no multi-line key to name; nothing backgrounds; and closing
 *    the tab does not end an agent (the registry never collects one behind your back).
 *  - DROPPED: `/help`. **There is no slash-command dispatch in loombot at all** — `serve.ts`'s socket handler
 *    passes the text straight to `session.send()`, so a `/help` typed in the browser goes to the MODEL as a
 *    question about itself. Advertising it would be advertising a command that does not exist.
 *  - NAMED INSTEAD: the two affordances the page really has — Enter sends, and "Interrupt" in the
 *    workspace's ⋯ menu interrupts. Both are verifiable in `PAGE`: `inp.onkeydown` and `turnStopButton`.
 *
 * A `notice`, not a new kind: `.notice` is already styled in `PAGE` and `transcript.ts` already calls the
 * welcome line a notice, so this needs no change to the page or to the socket protocol. The cost is that
 * the terminal's bold/dim split is flattened — a `WebBlock` carries no style and giving it one would mean a
 * new block kind plus a renderer branch, for a purely cosmetic gain.
 */
export function welcomeItem(
  info: { provider: string; workdir: string; servers?: string[] },
): WebItem {
  const servers = info.servers ?? [];
  const mounted = servers.length ? ` · workers.${servers.join(", workers.")}` : "";
  const text = [
    `Welcome to loom. Write code to act — ${info.provider}${mounted}`,
    `${info.workdir} · Enter sends · the ⋯ menu in the list stops a turn`,
  ].join("\n");
  return { kind: "notice", blocks: [{ kind: "text", text }] };
}
