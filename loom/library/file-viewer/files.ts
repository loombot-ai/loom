/**
 * What the file viewer does to FILES — resolving the shown path inside the workspace, reading it for the
 * page (and deciding whether it may be edited), the conflict check, the atomic write and the line count a
 * save notice carries. Pure of MCP and of sockets, so every refusal here is testable as a function call
 * (`tests/app_viewer_edit_test.ts`), and `viewer_mcp.ts` is only the wiring around it.
 *
 * **Every refusal is a sentence a person can act on**, because two different readers get it: the agent (a
 * tool result) and the human (the page prints it verbatim). "refused" alone is unactionable; "refused: X is
 * binary" is not.
 */
import { escapeHtml } from "./render.ts";

/**
 * A REFUSAL IS A MESSAGE, NOT AN EXCEPTION TYPE: both readers read text — and there ARE two readers,
 * which is why a refusal is written in two VOICES (t20261009-201706-c56d).
 *
 *   the AGENT reads the tool result. It can run `ls`, call show again, copy a file, restart the app.
 *   the HUMAN reads the page's status line, verbatim. It can click, save and cancel — nothing else.
 *
 * `message` is the agent's sentence, which is the default because a refusal's own verb ("show", "save")
 * belongs to the agent; `human` is the sentence the page prints. A refusal that tells its reader to do
 * something ONLY an agent can do has to carry the human one — "Check the path with `ls`" is a sentence a
 * human reads as nonsense, and it was reaching them (a click on a broken markdown link lands here).
 * `refusalText` is how a caller asks for the right voice, and it is the ONE place that chooses.
 */
export class Refused extends Error {
  readonly human: string;
  constructor(message: string, human?: string) {
    super(message);
    this.human = human ?? message;
  }
}

/** The sentence a refusal READS AS, for whoever is reading it. `why(e)` for a log line is the message. */
export function refusalText(e: unknown, who: "agent" | "human"): string {
  if (e instanceof Refused) return who === "human" ? e.human : e.message;
  return e instanceof Error ? e.message : String(e);
}

/**
 * BYTES AS BASE64, for the one thing this app carries that way: a picture inlined into the html a page is
 * handed (`inlineImages`). Chunked, because `String.fromCharCode(...bytes)` on a whole file overflows the
 * argument list. It used to live in viewer_mcp.ts, which grew the other user of it.
 */
export function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(s);
}

/**
 * THE FILE CHANGED UNDER THE PAGE. Its own class because the page answers it differently from every other
 * refusal: it offers RELOAD or OVERWRITE, and never picks one silently.
 */
export class Conflict extends Refused {
  constructor(message: string, readonly diskHash: string) {
    super(message);
  }
}

/**
 * THE SIZE CAP, on what is carried to the page and on what is saved. A text file travels over the app
 * socket, not in the registration, so it does not compete with the bundle for loomd's 16 MiB — the cap is
 * about editing: CodeMirror is comfortable well past this, a human editing a 2 MB file by hand is rare, and
 * a log or a minified bundle that size is not something to edit here. Past it the page shows the start of
 * the file, SAYS so, and offers no Edit.
 */
export const MAX_FILE_BYTES = 2 * 1024 * 1024;
/** How far into a file the NUL test looks — the same 8 KiB the file viewer and git use. */
const BINARY_PROBE = 8192;

/*
 * THE PICTURES A MARKDOWN DOCUMENT NAMES. `inlineImages` below fills each one into the html the page is
 * handed, as a data: URL, so these are the caps on what one document may carry — and they are byte caps
 * on the FILE, because the frame carries the html: what one costs on the wire is 4/3 of this.
 */
/** One picture. The same cap as a file the socket carries, for the same reason. */
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
/** …and one document's pictures TOGETHER: twenty of the above is not one page. */
export const IMAGE_BUDGET = 8 * 1024 * 1024;
/**
 * The kinds of picture an `<img>` in a document carries here, by extension. `svg` is here and NOT in
 * `viewer_mcp.ts`'s `BY_URL`: a picture in a document is drawn by an `<img>` whatever it is, while BY_URL
 * is about SHOWING that file as the app's one thing — and its `pdf` entry is the one that needs a browser
 * plugin, which is the whole of that list's story (SKILL.md, "A PDF in the panel").
 */
export const IMAGE_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
};

const enc = new TextEncoder();

export async function sha256(bytes: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * RESOLVE A PATH INSIDE THE WORKSPACE, or refuse it. `Deno.realPath` on both sides is the whole check, and
 * it is deliberately the strict one: it resolves `..` and follows symlinks, so `../../etc/passwd` and a
 * symlink pointing out of the tree are the same answer. The PAGE is served to a browser, so it may only
 * show files from the workspace. The realpath is also the only path a save may later name: nothing a page
 * sends is ever resolved into a new one.
 */
export async function resolveInWorkspace(
  raw: string,
  root: string,
): Promise<{ abs: string; rel: string }> {
  const asked = String(raw ?? "").trim();
  if (!asked) {
    throw new Refused("show needs a path: the file you want on the page, relative to " + root);
  }
  const guess = asked.startsWith("/") ? asked : root + "/" + asked.replace(/^\.\//, "");
  let abs: string;
  try {
    abs = await Deno.realPath(guess);
  } catch {
    // TWO VOICES, because a click on a broken markdown LINK lands here too: the human cannot run `ls`.
    throw new Refused(
      "no such file: " + asked + " does not exist under " + root +
        " — nothing was shown, and the page still holds what it held. Check the path with `ls` and call show again.",
      "no such file: " + asked + " does not exist under " + root + " — nothing was shown.",
    );
  }
  if (abs !== root && !abs.startsWith(root + "/")) {
    throw new Refused(
      "refused: " + abs + " is outside this viewer's workspace (" + root +
        "). The PAGE is served to a browser, so it may only show files from the workspace — otherwise a tab " +
        "becomes a file browser for the whole disk. You can still read that file yourself; to put it on the " +
        "page, copy it into the workspace, or restart this app with --root pointing at the tree you mean.",
      "refused: " + abs + " is outside this viewer's workspace (" + root +
        "), and the page is served to a browser: it may only show files from the workspace. Nothing was shown.",
    );
  }
  const info = await Deno.stat(abs);
  if (info.isDirectory) {
    throw new Refused(
      "refused: " + abs + " is a directory, and show takes one file. Name a file inside it.",
      "refused: " + abs +
        " is a directory, and this viewer shows one file at a time. Nothing was shown.",
    );
  }
  if (!info.isFile) {
    throw new Refused("refused: " + abs + " is not a regular file, so there is nothing to show.");
  }
  // root itself is a directory and was refused above, so abs is strictly under it.
  return { abs, rel: abs.slice(root.length + 1) };
}

export const lineCount = (text: string): number =>
  text === "" ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0);

const kib = (n: number): string =>
  n < 1024
    ? n + " B"
    : n < 1048576
    ? (n / 1024).toFixed(1) + " KiB"
    : (n / 1048576).toFixed(2) + " MiB";

/** A text file as the page gets it, and whether the human may edit it (and if not, why not). */
export interface TextDoc {
  abs: string;
  /** What the page shows: the whole file, or — for a file past the cap — its first lines. */
  text: string;
  /** SHA-256 of the BYTES on disk — the base a save must match. "" when the file is not editable. */
  hash: string;
  /** The file's size on disk. */
  bytes: number;
  /** Lines of `text`. */
  lines: number;
  /** "" when the human may edit it; otherwise the sentence the page and the agent are given. */
  noEdit: string;
  truncated: null | {
    lines: number;
    ofLines: number | null;
    bytes: number;
    ofBytes: number;
    note: string;
  };
}

/**
 * READ A TEXT FILE FOR THE PAGE. One reader for view and edit, because the page shows the text it would
 * edit — so the rules that protect an edit decide here, once, whether there may BE one:
 *
 *   BINARY      a NUL in the first 8 KiB is REFUSED outright: not text, not shown, not edited.
 *   TOO BIG     past `max` the page shows the first lines that fit and SAYS so, and the file is NOT
 *               editable: saving a truncated buffer would delete the rest of the file.
 *   NOT UTF-8   shown decoded lossily and NOT editable: saving it back would rewrite every byte that did
 *               not decode.
 */
export async function readForShow(abs: string, max = MAX_FILE_BYTES): Promise<TextDoc> {
  const size = (await Deno.stat(abs)).size;
  const file = await Deno.open(abs, { read: true });
  let raw: Uint8Array;
  try {
    // One byte past the cap tells a file of exactly `max` bytes from a bigger one without trusting stat.
    const buf = new Uint8Array(Math.min(size, max) + 1);
    let n = 0;
    while (n < buf.length) {
      const got = await file.read(buf.subarray(n));
      if (got === null) break;
      n += got;
    }
    raw = buf.subarray(0, n);
  } finally {
    file.close();
  }
  if (raw.subarray(0, BINARY_PROBE).includes(0)) {
    throw new Refused(
      "refused: " + abs +
        " looks like binary data (a NUL byte in the first 8 KiB), and this viewer " +
        "shows text, markdown, PDFs and images. If it really is text, copy it to a .txt name.",
      "refused: " + abs +
        " looks like binary data (a NUL byte in the first 8 KiB), and this viewer shows text, markdown, " +
        "PDFs and pictures. Nothing was shown.",
    );
  }
  const whole = raw.byteLength <= max;
  if (whole) {
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(raw);
      return {
        abs,
        text,
        hash: await sha256(raw),
        bytes: raw.byteLength,
        lines: lineCount(text),
        noEdit: "",
        truncated: null,
      };
    } catch {
      const text = new TextDecoder().decode(raw);
      return {
        abs,
        text,
        hash: "",
        bytes: raw.byteLength,
        lines: lineCount(text),
        noEdit:
          "not editable: the file is not valid UTF-8, so saving it through a text buffer would " +
          "rewrite every byte that did not decode.",
        truncated: null,
      };
    }
  }
  // PAST THE CAP: a prefix, cut at its last newline — or inside the line, for a file that has none.
  let text = new TextDecoder().decode(raw.subarray(0, max), { stream: true });
  const nl = text.lastIndexOf("\n");
  const lineCut = nl < 0;
  if (!lineCut) text = text.slice(0, nl + 1);
  const lines = lineCount(text) || 1;
  const shown = new TextEncoder().encode(text).byteLength;
  return {
    abs,
    text,
    hash: "",
    bytes: size,
    lines,
    noEdit: "not editable: the file is " + kib(size) + " and the cap is " + kib(max) +
      ", so the page holds only its start — and saving that would delete the rest.",
    truncated: {
      lines,
      ofLines: null,
      bytes: shown,
      ofBytes: size,
      note: "showing the first " + lines + " lines" +
        (lineCut ? ", line " + lines + " cut short" : "") +
        " (" + kib(shown) + " of " + kib(size) +
        ") — the rest of the file was never read. The rest is " +
        "not in this page.",
    },
  };
}

export interface Saved {
  hash: string;
  bytes: number;
  lines: number;
  /** The text that was on disk before this write — what a save notice diffs against. */
  before: string;
}

/**
 * SAVE: refuse a stale base, then write ATOMICALLY — a temp file in the same directory, then `rename`, so
 * a reader (the agent, a build, git) sees the old bytes or the new ones and never half of either. Same
 * directory because a rename across filesystems is not atomic. The temp takes the original's mode, so a
 * save does not strip an executable bit.
 *
 * **A stale base is REFUSED, never merged and never overwritten**, unless the caller says `force` — which
 * the page only sends after a human pressed "overwrite" on the conflict it was shown.
 *
 * The window between the hash check and the rename is not locked: a writer landing in that millisecond is
 * overwritten. Closing it needs a lock every other writer honours, and none of them (git, an editor, the
 * agent's own `Deno.writeTextFile`) would.
 */
export async function saveAtomic(
  abs: string,
  text: string,
  base: string,
  opts: { force?: boolean; max?: number } = {},
): Promise<Saved> {
  const max = opts.max ?? MAX_FILE_BYTES;
  const bytes = enc.encode(text);
  if (bytes.byteLength > max) {
    throw new Refused(
      "refused: the text is " + bytes.byteLength + " bytes and the viewer's edit cap is " + max +
        " bytes; nothing was written.",
    );
  }
  let disk: Uint8Array;
  try {
    disk = await Deno.readFile(abs);
  } catch {
    throw new Refused(
      "refused: " + abs +
        " is gone from disk since you opened it; nothing was written. Reopen the " +
        "path to recreate it from a new file, or copy your text out first.",
      // THE SAVE REFUSAL IS ALWAYS READ BY THE HUMAN (the page prints it; the agent has no save verb),
      // and the text they typed is still in the page — which is what they need to be told.
      "refused: " + abs +
        " is gone from disk since it was shown here; nothing was written. Your text is still in the " +
        "page — copy it out before you close it.",
    );
  }
  const diskHash = await sha256(disk);
  if (diskHash !== base && !opts.force) {
    throw new Conflict(
      "refused: " + abs + " changed on disk since you opened it — nothing was written. Reload it " +
        "(your edits here are discarded) or overwrite it (the change on disk is discarded).",
      diskHash,
    );
  }
  const info = await Deno.stat(abs);
  const slash = abs.lastIndexOf("/");
  const tmp = abs.slice(0, slash + 1) + "." + abs.slice(slash + 1) + ".loom-edit-" +
    crypto.randomUUID().slice(0, 8) + ".tmp";
  try {
    await Deno.writeFile(tmp, bytes, { mode: info.mode ?? 0o644, createNew: true });
    if (info.mode !== null) await Deno.chmod(tmp, info.mode & 0o7777);
    await Deno.rename(tmp, abs);
  } catch (e) {
    await Deno.remove(tmp).catch(() => {});
    throw new Refused(
      "could not save " + abs + ": " + (e instanceof Error ? e.message : String(e)) +
        " — the file on disk is unchanged.",
    );
  }
  return {
    hash: await sha256(bytes),
    bytes: bytes.byteLength,
    lines: lineCount(text),
    before: new TextDecoder().decode(disk),
  };
}

/**
 * +/- LINES between two texts: the shortest insert/delete script (Myers), so a changed line is one removed
 * and one added, as `git diff --stat` counts it. Only the edit DISTANCE is computed, in O((N+M)D) time and
 * O(N+M) space; past `cap` the answer is the upper bound (every line of the differing middle), which is
 * still true as a +/- and costs nothing.
 */
export function lineDelta(a: string, b: string, cap = 4000): { added: number; removed: number } {
  const x = a === "" ? [] : a.replace(/\n$/, "").split("\n");
  const y = b === "" ? [] : b.replace(/\n$/, "").split("\n");
  let s = 0;
  while (s < x.length && s < y.length && x[s] === y[s]) s++;
  let ex = x.length, ey = y.length;
  while (ex > s && ey > s && x[ex - 1] === y[ey - 1]) ex--, ey--;
  const n = ex - s, m = ey - s;
  if (n === 0 || m === 0) return { added: m, removed: n };
  const max = Math.min(n + m, cap);
  const off = max + 1;
  const v = new Int32Array(2 * max + 3);
  for (let d = 0; d <= max; d++) {
    for (let k = -d; k <= d; k += 2) {
      let i = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1])
        ? v[off + k + 1]
        : v[off + k - 1] + 1;
      let j = i - k;
      while (i < n && j < m && x[s + i] === y[s + j]) i++, j++;
      v[off + k] = i;
      if (i >= n && j >= m) {
        // d = added + removed, and added - removed = m - n.
        return { added: (d + m - n) / 2, removed: (d - m + n) / 2 };
      }
    }
  }
  return { added: m, removed: n };
}

// ── the pictures a document names ────────────────────────────────────────────────────────────────────

/** The `<img>` render.ts draws for a workspace-relative picture: the url is still in `data-src`. */
const IMG_DATA_SRC = /<img alt="([^"]*)" data-src="([^"]*)" \/>/g;

/** An attribute the renderer escaped, back as the text it was: `escapeHtml`'s four, in reverse. */
const htmlText = (s: string): string =>
  s.replaceAll("&quot;", '"').replaceAll("&lt;", "<").replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");

/** What one picture became: the markup that replaces it, and what it spent of the budget. */
interface Inlined {
  html: string;
  used: number;
}

/**
 * FILL IN THE PICTURES OF A RENDERED MARKDOWN DOCUMENT: every `<img data-src="…">` render.ts drew becomes
 * an `<img src="data:…">`, read out of the WORKSPACE through `resolveInWorkspace` — the same realpath gate
 * a markdown LINK goes through (t20261009-201706-c56d).
 *
 * WHY IT HAS TO BE THE SERVER. The page is served by loomd, so a relative `src` is a request to LOOMD for
 * /a/<ws>/app/<name>/pic.png, and loomd has never heard of the picture: it is a file in the WORKSPACE —
 * neither an app asset nor a route. The page cannot fetch it either (it holds no path and has no route of
 * its own), and the browser has no third way to ask. The html IS what reaches the page, so a picture
 * travels inside it as a data: URL or it does not travel — and a data: URL needs no request at all.
 *
 * WHAT IT NEVER LOOKS AT: only what render.ts drew as `data-src`, which is a workspace path and nothing
 * else. An absolute url (the browser's own to fetch) and one the allowlist refused (an empty src) were
 * never in that shape, so this cannot turn either of them into a file read.
 *
 * WHAT CANNOT BE FILLED IN — not in the workspace, not there any more, not a regular file, not a kind an
 * `<img>` draws, or past the caps — keeps NO src, so the browser draws the alt text where the picture would
 * be, and the reason goes in `title`. Nothing happens quietly, and nothing is invented.
 */
export async function inlineImages(
  html: string,
  dir: string,
  root: string,
  budget = IMAGE_BUDGET,
): Promise<string> {
  const jobs = [...html.matchAll(IMG_DATA_SRC)];
  if (jobs.length === 0) return html;
  const done = new Map<string, Inlined>();
  let left = budget;
  for (const job of jobs) {
    // ONE READ PER DISTINCT TAG: a document naming the same picture twice names one file, twice.
    if (done.has(job[0])) continue;
    const got = await picture(job[1], job[2], dir, root, Math.min(MAX_IMAGE_BYTES, left));
    left -= got.used;
    done.set(job[0], got);
  }
  return html.replace(IMG_DATA_SRC, (whole) => done.get(whole)?.html ?? whole);
}

/** One picture: read through the workspace gate, and the `<img>` that stands in its place. */
async function picture(
  alt: string,
  src: string,
  dir: string,
  root: string,
  room: number,
): Promise<Inlined> {
  const tag = (attrs: string): string => '<img alt="' + alt + '" ' + attrs + " />";
  /** No src at all: the browser draws the alt text, and the reason is one hover away. */
  const refuse = (reason: string): Inlined => ({
    html: tag('title="not shown: ' + escapeHtml(reason) + '"'),
    used: 0,
  });
  // THE URL AS A PATH: the fragment and the query belong to the browser, and the attribute was escaped.
  let path: string;
  try {
    path = decodeURIComponent(htmlText(src).split("#")[0].split("?")[0]);
  } catch {
    return refuse(src + " is not a path this app can read (its %-escapes do not decode).");
  }
  const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  const mime = IMAGE_MIME[ext];
  if (!mime) {
    return refuse(
      "this viewer carries png, jpg, gif, webp and svg pictures, and this is " +
        JSON.stringify(ext ? "." + ext : path) + ".",
    );
  }
  let abs: string;
  try {
    // THE SAME GATE, AND THE SAME BASE, AS A LINK: the directory of the file the picture is named in.
    ({ abs } = await resolveInWorkspace(dir + "/" + path, root));
  } catch (e) {
    return refuse(refusalText(e, "human"));
  }
  const size = (await Deno.stat(abs)).size;
  if (size > room) {
    return refuse(
      "it is " + kib(size) + ", and " + kib(room) + " is all that is left for this document's " +
        "pictures (" + kib(MAX_IMAGE_BYTES) + " each, " + kib(IMAGE_BUDGET) + " together).",
    );
  }
  return {
    html: tag('src="data:' + mime + ";base64," + toBase64(await Deno.readFile(abs)) + '"'),
    used: size,
  };
}

// ── the tree ─────────────────────────────────────────────────────────────────────────────────────────

/**
 * HOW FAR AND HOW WIDE THE TREE OPENS, and there are TWO bounds because the answer travels over the same
 * socket the file does: a folder holding more than `TREE_ENTRIES` is refused with a sentence rather than
 * sent, and a folder more than `TREE_DEPTH` levels below the folder the tree STARTED at cannot be opened.
 *
 * AND THE DEPTH IS COUNTED FROM WHERE THE TREE STARTS, which is the folder `show` drew (`viewer_mcp.ts`
 * `refreshTree`: the folder the shown file sits in), not from `--root`. The tree begins where the person is,
 * so the bound has to as well — counted from the workspace root, a file six levels down could not draw the
 * folder it sits in, which is the one thing this tree exists to say; the way deeper is to `show` a file
 * further down, and the refusal says so. `--root` still bounds the SPACE: a folder outside the workspace is
 * refused by `listTree` whatever its depth.
 *
 * AND THE BOUND IS WHY ONE LEVEL PER CLICK IS WORTH IT. One level of one folder is small whatever the
 * workspace holds; three levels of it is whatever the folder happens to hold, and it is a second thing to
 * wait for on the socket the file itself is waiting on.
 */
export const TREE_DEPTH = 4;
export const TREE_ENTRIES = 200;

/**
 * ONE ENTRY OF THE TREE, as a frame carries it and as the page sends it back.
 *
 * `path` IS THE REALPATH, AND IT IS THE ONLY THING A CLICK MAY NAME: the app compares the string it gets
 * against the paths IT rendered (`renderedDir` below) and never resolves it into a path of its own, so a
 * page cannot ask for a folder the agent did not put in front of it. `name` is what the human reads.
 */
export interface TreeNode {
  /** The entry's own name, which is what the page draws. */
  name: string;
  /** The realpath — the key `renderedDir` looks up, and what the page sends back on a click. */
  path: string;
  /** Whether the node opens: a file is the end of the branch. */
  dir: boolean;
  /**
   * THE FILE ON SHOW, marked on the node that IS it. This is what makes the tree say WHERE YOU ARE and not
   * only what is beside you, and the page may not work it out for itself: the paths it holds are the ones it
   * was given, and which of them the viewer is showing is this server's own fact.
   */
  current?: boolean;
  /**
   * THE ".." ROW, drawn by the SERVER when the tree is not at the workspace root. It is a node like any
   * other so that the page never works out a parent path: it sends this node's `path` back like any other
   * click, and the workspace bound in `listTree` is what says whether it may be opened. A tree you cannot
   * walk out of is a decoration, which is why the tree that starts at the shown file's folder needs it.
   */
  up?: boolean;
}

/**
 * ONE LEVEL OF ONE FOLDER, which is the only directory read this app does.
 *
 * `depth` is how many levels below THE FOLDER THE TREE STARTED AT this one sits (that folder is 0, its
 * parent -1), and it too comes from the node that was rendered rather than from this call: the bound is
 * the TREE's, not one listing's, so a folder nothing rendered has no depth to hand here — which is exactly
 * what `renderedDir` refuses.

 *
 * THE POLICY IS THE WALK THIS APP ALREADY HAD (`viewer_mcp.ts` `pageAssets`): dotfiles and `node_modules`
 * are SKIPPED — not listed, not refused, not counted. Every entry is put through `Deno.realPath` and one
 * that resolves outside `root` is skipped with them, so a symlink is not a door out of the workspace and
 * every path the page is given is one this app will read again without resolving anything.
 *
 * EVERY REFUSAL IS A SENTENCE IN TWO VOICES (`Refused`), because the two readers differ: the page prints
 * the human's where the children would be, and the agent's is what a log line gets.
 */
export async function listTree(dir: string, root: string, depth: number): Promise<TreeNode[]> {
  if (dir !== root && !dir.startsWith(root + "/")) {
    throw new Refused(
      "refused: " + dir + " is outside this viewer's workspace (" + root +
        "), and the tree reads only what is inside it — nothing was read.",
      "refused: that folder is outside this viewer's workspace, so it cannot be opened here. Nothing " +
        "was read.",
    );
  }
  if (depth > TREE_DEPTH) {
    throw new Refused(
      "refused: " + dir + " is " + depth +
        " levels below the folder this tree started at, and this tree " +
        "opens " + TREE_DEPTH + ". `show` a file inside that folder to start the tree there.",
      "refused: this folder is " + depth + " levels deep, and the tree opens " + TREE_DEPTH +
        ". Nothing was opened.",
    );
  }

  let info: Deno.FileInfo;
  try {
    info = await Deno.stat(dir);
  } catch {
    throw new Refused(
      "refused: no such folder: " + dir + " — nothing was read.",
      "refused: that folder is not there any more — nothing was read.",
    );
  }
  if (!info.isDirectory) {
    throw new Refused(
      "refused: " + dir + " is a file, and the tree opens folders — nothing was read.",
      "refused: that is a file, not a folder — there is nothing to open.",
    );
  }
  const found: TreeNode[] = [];
  for await (const entry of Deno.readDir(dir)) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    let abs: string, isDir: boolean;
    try {
      abs = await Deno.realPath(dir + "/" + entry.name);
      // The REALPATH's kind, not the directory entry's: a symlink to a folder is a folder here, and a
      // link that resolves outside the workspace was dropped by the check below either way.
      isDir = (await Deno.stat(abs)).isDirectory;
    } catch {
      continue; // gone between the listing and the resolve, or a link to nothing: not a node
    }
    if (abs !== root && !abs.startsWith(root + "/")) continue; // a link out of the workspace
    found.push({ name: entry.name, path: abs, dir: isDir });
  }
  if (found.length > TREE_ENTRIES) {
    throw new Refused(
      "refused: " + dir + " holds " + found.length + " entries and this tree lists at most " +
        TREE_ENTRIES +
        " at a time. Open that folder in your editor, or restart the app with --root " +
        "pointing inside it.",
      "refused: this folder holds " + found.length + " entries, and the tree lists at most " +
        TREE_ENTRIES + " at a time — nothing was opened.",
    );
  }
  // FOLDERS FIRST, then by name: the order a person reads a tree in, and one answer whatever order the
  // filesystem lists a directory in.
  found.sort((a, b) =>
    a.dir === b.dir ? (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) : a.dir ? -1 : 1
  );
  return found;
}

/**
 * WHAT THE TREE DREW, AS ONE MAP: every path a tree frame carried, whether it is a folder, and how many
 * levels below THE FOLDER THE TREE STARTED AT it sits (that folder is 0; its parent, drawn as the ".." row,
 * is -1). It is `served`'s twin — the map a SAVE is checked against — with one owner per path and the same
 * rule: a page's word is COMPARED against what this app produced, never resolved into a path.
 */
export interface Rendered {
  /** Folders open; files are shown. The two are different events, so the kind is part of the lookup. */
  dir: boolean;
  /** Levels below the folder the tree started at. See `TREE_DEPTH` for why it is counted from there. */
  depth: number;
}

/**
 * THE SECURITY CHECK, AND IT IS ONE LOOKUP: the app opens a folder only if IT put that folder in the tree
 * it rendered, and the page sends back the path it was GIVEN.
 *
 * `rendered` is the map every frame's tree was built from — path to what that node was, and how far below
 * the folder the tree started at it sits — so a miss is a path this app never drew, however plausible it
 * looks AND EVEN IF IT EXISTS ON DISK. NO STRING FROM A PAGE IS EVER RESOLVED INTO A PATH HERE. That is the
 * whole of the rule, and the reason the tree hands a browser in an app frame no capability it did not
 * already have: it can name only what the agent already served, and it asks for it again. (`show`'s
 * `served` map, which a save is checked against, is this map's twin — same shape, same rule, one path owner
 * each.)
 *
 * The depth comes back with the lookup because it is the caller that hands `listTree` its depth: one fact,
 * kept in one place, so a node's depth and the bound cannot be two spellings of one rule.
 *
 * AND A CLICK ON A FILE IS THE SAME LOOKUP, WHICH IS WHY IT IS IN THIS FILE: `renderedFile` below answers
 * "may this page name that file for a show", and the answer is the same map. A file the tree DREW may be
 * shown — the page's click is the same act as the agent's `show`, and it replaces the file on screen — and
 * one it did not is refused, so a click can never read a path the person was not already looking at.
 */
export function renderedDir(path: string, rendered: ReadonlyMap<string, Rendered>): number {
  return nodeAt(path, rendered, true).depth;
}

/** "May this page show that file": resolved by the same lookup, and it answers with the paths to nothing. */
export function renderedFile(path: string, rendered: ReadonlyMap<string, Rendered>): void {
  nodeAt(path, rendered, false);
}

/**
 * THE ONE LOOKUP both of the above are: a path this app drew, and of the kind the caller asked for — the
 * refusal names which. Nothing here touches the filesystem: `path` is a key, not a path being opened.
 */
function nodeAt(path: string, rendered: ReadonlyMap<string, Rendered>, dir: boolean): Rendered {
  const node = rendered.get(path);
  if (node === undefined) {
    throw new Refused(
      "refused: " + (path || "(no path)") +
        " is not a " + (dir ? "folder" : "file") +
        " this viewer put in its tree, so there is nothing " + (dir ? "to read" : "to open") +
        ". The tree opens only what it drew for you; `show` a file and the tree that comes with it is what " +
        "a click can name.",
      "refused: this " + (dir ? "folder is" : "file is") +
        " not one the viewer showed you, so it cannot be opened here. Nothing was opened.",
    );
  }
  if (node.dir !== dir) {
    throw new Refused(
      "refused: " + path + " is a " + (node.dir ? "folder" : "file") +
        ", and a click asked for a " +
        (dir ? "folder" : "file") + " — nothing was opened.",
      "refused: that is a " + (node.dir ? "folder" : "file") +
        ", so there is nothing there to open.",
    );
  }
  return node;
}
