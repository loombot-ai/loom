// SNAPSHOTS of the images an agent's REPLY names with `![alt](path)` — the human-facing half of
// tracking:images-attach-in-markdown-out (step 4, §6.4 and §6.5).
//
// A model can only WRITE text, so a picture for the human is a path in the reply and the page draws it.
// Drawing the path LIVE would break the moment the run closes (TMPDIR is where the prompt tells an agent to
// put scratch, and it is removed at close) and would silently change history when a file is overwritten.
// So when a reply LANDS — the first moment loom has it, while TMPDIR certainly exists — every in-scope image
// it names is copied into `shown/` beside the conversation file, and the page draws the copy. The reply's
// text is never rewritten: it keeps the path the agent wrote, and the message's own `shown` field maps it
// to the copy.
//
// **Beside the CONVERSATION, not the run.** A conversation outlives every run that writes it (a loombot
// restart is a new run over the same file), so the pictures share its lifetime — and the lifetime of its
// `/clear` archives, whose messages carry the same `shown` maps. So `clearSession` KEEPS `shown/` (C2 in
// `tracking:on-disk-layout`: it used to remove it, and left an archive pointing at
// pictures that were gone). Nothing in loom deletes a snapshot; deleting the conversation FOLDER is how a
// person removes them.
//
// IMAGES ONLY, by the bytes (`sniffImage`): a PDF stays text. At most MAX_PER_REPLY snapshots per reply and
// MAX_BYTES each, no flag. Anything refused stays literal markdown on the page, and the REASON goes to the
// log line callback — never to the page, never to the model.
import { createHash } from "node:crypto";
import { basename, dirname, isAbsolute, join, resolve, SEPARATOR } from "@std/path";
import { parse } from "./markdown/parse.js";
import { sniffImage } from "./repl/sendable.ts";

/** The folder beside the conversation file. */
const SHOWN_DIR = "shown";
/** Snapshots taken per reply; the next image reference stays literal (decided 2026-09-25, no flag). */
export const MAX_PER_REPLY = 16;
/** Bytes per snapshot; a bigger file stays literal. */
const MAX_BYTES = 10 * 1024 * 1024;
/** A snapshot's name: a content hash and the sniffed type. The route serves nothing else. */
const SNAPSHOT_NAME = /^[0-9a-f]{32}[.](png|jpg|gif|webp)$/;
const EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

/**
 * The snapshot folder for one conversation file. A session FOLDER's conversation has `shown/` beside it;
 * a conversation named by PATH (`--session ./notes.jsonl`) gets `notes.jsonl.shown/`, because the folder
 * it sits in is not loom's — it may be the workdir, or hold other conversations — and a plain `shown/`
 * there was shared between them (and, back when `/clear` deleted pictures, removed whoever it belonged to).
 */
export function shownDir(conversationFile: string): string {
  return basename(conversationFile) === "conversation.jsonl"
    ? join(dirname(conversationFile), SHOWN_DIR)
    : conversationFile + "." + SHOWN_DIR;
}

type Inline = { type: string; href?: string; text?: string; children?: Inline[] };
/** One list item and the list under it: the parser nests by indent, so this is a tree, not a run. */
type Item = { children: Inline[]; items?: Item[] };
type Block = {
  type: string;
  children?: Inline[];
  head?: Inline[][];
  rows?: Inline[][][];
  items?: Item[];
};

/**
 * Every `![alt](href)` the shared parser finds, in order — through the PARSER, so an image written inside
 * a code span or a fenced block is code, not a reference, exactly as the page draws it.
 */
function imageHrefs(text: string): string[] {
  const out: string[] = [];
  const walk = (nodes: Inline[] | undefined) => {
    for (const n of nodes ?? []) {
      if (n.type === "image" && n.href) out.push(n.href);
      walk(n.children);
    }
  };
  // AN IMAGE IN A SUB-ITEM IS STILL AN IMAGE. A nested item is a LIST under its parent's `items` (the
  // parser nests by indent), so this walk follows the same tree the page draws. Without the recursion the
  // picture is not attached and the reply shows the literal markdown -- silently, which is why this has
  // its own test in tests/sessions_test.ts and not one folded into the list-rendering ones.
  const walkItems = (items: Item[] | undefined) => {
    for (const it of items ?? []) {
      walk(it.children);
      walkItems(it.items);
    }
  };
  for (const b of (parse(text) as { children: Block[] }).children) {
    walk(b.children);
    for (const cell of b.head ?? []) walk(cell);
    for (const row of b.rows ?? []) for (const cell of row) walk(cell);
    walkItems(b.items);
  }
  return out;
}

/** Where a reply may point: the workdir, its `--add-dir` grants and the run's TMPDIR (§6.5). */
interface ShownScope {
  workdir: string;
  roots: string[];
}

function real(p: string): string | undefined {
  try {
    return Deno.realPathSync(p);
  } catch {
    return undefined;
  }
}

/** A file's size, or undefined when it is not there. */
function sizeOf(p: string): number | undefined {
  try {
    return Deno.statSync(p).size;
  } catch {
    return undefined;
  }
}

/**
 * Snapshot one href, or say why not. The path is resolved against the workdir, then REAL-pathed, and the
 * real path must sit inside a real-pathed root — so a symlink in the workspace pointing out of it is
 * refused, which is stricter than the repl's own backstop and costs nothing here.
 */
function snapshot(
  href: string,
  scope: ShownScope,
  dir: string,
): { name: string } | { reason: string } {
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return { reason: "a URL, not a file path" };
  const abs = resolve(isAbsolute(href) ? href : join(scope.workdir, href));
  const p = real(abs);
  if (!p) return { reason: "no such file" };
  const roots = scope.roots.map(real).filter((r): r is string => !!r);
  if (!roots.some((r) => p === r || p.startsWith(r + SEPARATOR))) {
    return { reason: "outside the read scope" };
  }
  let size: number;
  try {
    const st = Deno.statSync(p);
    if (!st.isFile) return { reason: "not a file" };
    size = st.size;
  } catch (e) {
    return { reason: "cannot stat: " + (e as Error).message };
  }
  if (size > MAX_BYTES) return { reason: size + " bytes, over the " + MAX_BYTES + "-byte cap" };
  let bytes: Uint8Array;
  try {
    bytes = Deno.readFileSync(p);
  } catch (e) {
    return { reason: "cannot read: " + (e as Error).message };
  }
  return writeSnapshot(dir, bytes);
}

/**
 * SNAPSHOT THESE BYTES — the write half of this module, and the ONE place a snapshot's name is decided.
 *
 * It is its own entry point because a picture does not only reach a conversation as a PATH. A pasted image
 * and an image from `attach()` both arrive as a BLOCK that already carries the bytes (`repl.ts` builds
 * `{type, media_type, data, path}`), and the frame that carries that block to a browser has to name a file
 * to fetch rather than carry megabytes of base64 — on every frame, for ever (`loombot/web_items.ts`). By the
 * time a page draws a RESUMED conversation the block's own path can be gone, so the bytes are the only
 * copy there is.
 *
 * Same cap, same sniff, same content-addressed name, same atomic write as a path snapshot: a reply that
 * shows a picture and a block that carries the same bytes therefore land on ONE file with ONE name, and
 * the two renderers cannot disagree about where a picture lives.
 */
export function writeSnapshot(
  dir: string,
  bytes: Uint8Array,
): { name: string } | { reason: string } {
  if (bytes.length > MAX_BYTES) {
    return { reason: bytes.length + " bytes, over the " + MAX_BYTES + "-byte cap" };
  }
  const type = sniffImage(bytes);
  if (!type) return { reason: "not an image (only png, jpeg, gif and webp are drawn)" };
  const name = createHash("sha256").update(bytes).digest("hex").slice(0, 32) + "." + EXT[type];
  const out = join(dir, name);
  // Content-addressed, so a file already here of this LENGTH is these bytes. The length is checked because
  // a name alone proved nothing once a write could be torn: a kill mid-write left a short file under the
  // final name, which still sniffed as an image and was drawn, cut off, by every later reply showing it.
  // Written to a temp name and RENAMED, so from now on the final name only ever holds a whole file.
  if (sizeOf(out) !== bytes.length) {
    Deno.mkdirSync(dir, { recursive: true });
    const tmp = join(dir, "." + crypto.randomUUID() + ".tmp");
    try {
      Deno.writeFileSync(tmp, bytes);
      Deno.renameSync(tmp, out);
    } catch (e) {
      try {
        Deno.removeSync(tmp);
      } catch { /* never created, or already renamed: nothing to clean */ }
      return { reason: "cannot write the snapshot: " + (e as Error).message };
    }
  }
  return { name };
}

/**
 * Snapshot what one assistant reply shows the human, EAGERLY — called by the root agent as the reply
 * lands, before it is pushed to the transcript, so the returned map is written ONTO the stored message
 * (`shown: {href: name}`) and arrives with it everywhere: the live projection, the file, a resume. A
 * provider never sees it — each adapter rebuilds its wire message from known fields (`loom/provenance.ts`).
 *
 * Per MESSAGE, never per text: a reply is snapshotted once, when it is written, so two replies with the
 * same words naming a file that changed between them each keep their own picture.
 *
 * Undefined when the reply names no image loom could take — then there is no field at all.
 */
export function snapshotReply(
  conversationFile: string,
  text: string,
  scope: ShownScope,
  log: (line: string) => void,
): Record<string, string> | undefined {
  const dir = shownDir(conversationFile);
  const shown: Record<string, string> = {};
  let taken = 0;
  for (const href of new Set(imageHrefs(text))) {
    if (taken >= MAX_PER_REPLY) {
      log("[loom] not shown: " + href + ": over the " + MAX_PER_REPLY + "-image cap for one reply");
      continue;
    }
    const r = snapshot(href, scope, dir);
    if ("reason" in r) {
      log("[loom] not shown: " + href + ": " + r.reason);
      continue;
    }
    shown[href] = r.name;
    taken++;
  }
  return taken ? shown : undefined;
}

/** The bytes of one snapshot and their type, or undefined — for the route. Takes a NAME, never a path. */
export function readSnapshot(
  conversationFile: string,
  name: string,
): { bytes: Uint8Array; type: string } | undefined {
  if (!SNAPSHOT_NAME.test(name)) return undefined;
  let bytes: Uint8Array;
  try {
    bytes = Deno.readFileSync(join(shownDir(conversationFile), name));
  } catch {
    return undefined;
  }
  const type = sniffImage(bytes);
  return type ? { bytes, type } : undefined;
}
