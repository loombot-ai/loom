// THE HOUSE BROWSER RIG FOR THE FILE VIEWER AND THE BOARD — real Chrome, the REAL page bytes, a REAL
// touch on a phone viewport, and the page-contract snippet spliced into the page exactly as loombot serves
// it. Card t20261027-025619-fb7e: one phone screenshot stacked a folder's listing under a file's facts,
// another showed a dead Close, a third showed a 10px crumb sliver, and the old rig was green through all
// of them because it only ever clicked a FRESH page at desktop width.
//
// What this file claims, in order:
//
//   1-4  show(folder) lists; rows keep name + size·mtime (dirs marked /); the TITLE names the folder and
//        ROOT-relative ("loom" for the root); a file view's crumb is the chain of FOLDER names, never the
//        file; the CRUMB is the way up (no ".." row, card t20261108-084109). A LISTING HAS A CRUMB TOO, with its own
//        folder inert (card t20261028-002834-882a — the two views, one rule).
//
//   AND THE TYPE/SIZE/LINES ROW IS GONE (6c2b334, 2026-10-28): `#facts` — "Markdown · 8.5 KiB · 126 lines"
//   on a file, "8 entries" on a listing — was removed and the CRUMB took its slot in the header's second
//   row. So "exactly one kind's chrome" is judged on the crumb and the no-edit sentence now: the two parts
//   of the header both views SHARE, which is where a paint that outlived its frame used to stand. A rig
//   that still read `#facts` reported four claims red about a row that does not exist (card
//   t20261109-172208-f444).
//   4b-f BACK, in a real browser: the stack pops to the previous VIEW (a file from a listing, a listing
//        from a file), the landing does not push its own return, and an empty stack is a disabled row.
//   5    THE PHONE (390x844, Input.dispatchTouchEvent — a real touch, not element.click()): taps go
//        through on a fresh listing AND after the stacked state, and the crumb band is not a sliver.
//   6    THE STACK: a kept FILE read repaints while a FOLDER show lands mid-import (a delayed code.js makes
//        that deterministic) -> EXACTLY ONE kind's chrome. And the reverse direction (kept listing, file
//        show) too.
//   7    The other kinds' chrome is gone after a transition: the PDF's hint/pdf, the code file's editor
//        (and A MARKDOWN'S IS NOT THERE AT ALL until Edit — card t20261028-022447-aa96),//        and an EMPTY show clearing facts/noEdit/crumb/listing. AND THE DOWNLOAD: a file this viewer cannot
//        render draws the server's sentence and nothing else, the menu OFFERS Download for that frame, and
//        a real press ASKS ITS OWN `__event` FOR THE CHUNKS and saves the bytes —
//        a real Chrome download in the panel's own sandbox (which grants allow-downloads: measured, see
//        client/conversation.js), and the saved file read back off disk (card t20261028-010039-c7a2).
//   8    CLOSE WORKS WITH THE CHANNEL DOWN, for BOTH apps, through the one shared verb: the page posts
//        {type:"loom/app-close"}, the panel deregisters the frame and folds, and the sentence says what the
//        page CANNOT do. The app may answer `detached` (durable) or refuse the ask at all.
//
// THE TRAPS this rig was built through, kept because they cost the time: element.click() fires a click no
// browser would; a same-frame answer looks exactly like a dead tap; a warm module cache hides the await a
// real repaint has; and a fake frame whose `display` is an absolute path cannot catch a server-side leak.
//
// **HOW IT IS RUN, AND WHAT IT NEEDS** (2026-11-09): `deno task viewer-rig` from the tree root — or
// `deno run -A test/browser-test/folder_check.ts` — about 45 seconds, and it writes one PNG per state it
// looks at into `/tmp/loom-folder-check/` (printed at the end). It needs a REAL CHROME (`CHROME=/path`
// overrides the macOS default) and it needs NO PORT: the stand-in loombot binds `port: 0` and `cdp.ts`'s
// `freePort()` asks the kernel for Chrome's, so a port somebody else holds can neither fail this run nor
// mix it with another. That, and the browser, are why it is not in `deno task check` — a gate that needed
// Chrome would be red on a machine that has none. What it CAN be stopped by is a Chrome an earlier run left
// standing after a kill, so `preflight` below asks first and refuses, in the shape of
// `worker/profile_states_check.ts` (loom-hq): an answer is a refusal, because the numbers that follow
// would be about another browser. `deno task orphans --kill` is that cleanup.
import { evaluate, launchChrome, navigate, press, screenshot, until } from "./lib/cdp.ts";
import { appPageSnippet } from "../../loombot/routes.ts";
import { THEME_CSS } from "../../shared/theme.ts";
import { gone } from "./lib/rig.ts";

const VIEWER = new URL("../../loom/library/file-viewer/assets/", import.meta.url).pathname;
// THE SENTENCE IS THE SERVER'S (viewer_mcp.ts `DOWNLOAD_SENTENCE`), READ OUT OF ITS SOURCE rather than
// retyped: a rig that spelt its own copy would go on passing after the real one changed. Reading the file
// is the only way — IMPORTING it would start the app (it serves a socket at module load).
const SERVER_SRC = await Deno.readTextFile(
  new URL("../../loom/library/file-viewer/download.ts", import.meta.url),
);
const DOWNLOAD_SENTENCE = SERVER_SRC.match(/DOWNLOAD_SENTENCE = "([^"]+)"/)?.[1] ?? "";
/**
 * THE REFUSAL A BACK CAN BE ANSWERED WITH (card t20261109-233720-26f0): `viewer_mcp.ts` refuses an
 * `open_path` for a path this life never drew and tags it `from: "open_path"`. The words are the rig's
 * (the server's own are `files.ts`'s `human` sentence and this stand-in does not have them), and what is
 * claimed about them is that they SURVIVE, not that they are these words.
 */
const OPEN_REFUSED = "that view is not one this viewer drew";
if (!DOWNLOAD_SENTENCE) throw new Error("download.ts no longer defines DOWNLOAD_SENTENCE");
const BOARD = new URL("../../loom/library/task-board/assets/", import.meta.url).pathname;
const OUT = "/tmp/loom-folder-check/";
await Deno.mkdir(OUT, { recursive: true });
const ROOT = "/rig/loom";

/**
 * THE PREFLIGHT: WHAT THIS RIG NEEDS, ASKED BEFORE IT SPENDS A MINUTE.
 *
 * **IT DOES NOT NEED A PORT.** Both ports here are asked of the kernel and given back — `Deno.serve({port: 0})`
 * below and `cdp.ts`'s `freePort()` — so "the port is taken" cannot be the reason this run is wrong; the
 * reason it CAN be wrong is a browser that is not this run's. That is the trap `worker/profile_states_check.ts`
 * names (loom-hq, 2026-11-09): `--headless=new` re-execs, so a killed rig leaves the real browser standing,
 * and a run that adopts it measures a browser it did not launch. So the leftover is ASKED FIRST and an answer
 * is a refusal, with the cleanup in the sentence.
 */
async function preflight(): Promise<void> {
  const chrome = Deno.env.get("CHROME") ??
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  try {
    const st = await Deno.stat(chrome);
    if (!st.isFile) throw new Error("not a regular file");
    if ((st.mode ?? 0) & 0o111) {
      /* executable: the usual case */
    } else throw new Error("not executable");
  } catch (e) {
    throw new Error(
      "this rig drives a real browser, and there is none it can run at " + chrome + " (" +
        (e instanceof Error ? e.message : String(e)) +
        "). Install Chrome, or set CHROME=/path/to/chrome, then run it again.",
    );
  }
  // A CHROME THIS RIG LAUNCHED IS MARKED BY ITS PROFILE'S PREFIX (`cdp.ts` `loom-browser-rig-`), and one a
  // killed run left behind is still holding a core's worth of work. Refused, not killed here: a rig that
  // kills processes it did not start is a worse neighbour than one that says so.
  const ps = await new Deno.Command("/bin/ps", { args: ["-Ao", "pid,command"] }).output();
  // **ONE BROWSER IS MANY PROCESSES** — a helper per renderer, and `--headless=new` re-execs — so the count
  // that means something is the PROFILE's: every Chrome this rig launches carries `--user-data-dir=` with the
  // prefix, and one leftover browser is one profile. Measured 2026-11-09: ONE launch, eleven matching lines,
  // and a sentence counting eleven would have sent the reader looking for eleven browsers.
  const profiles = [
    ...new Set(
      new TextDecoder().decode(ps.stdout).split("\n")
        .map((l) => /--user-data-dir=(\S*loom-browser-rig-\S*)/.exec(l)?.[1])
        .filter((p): p is string => !!p),
    ),
  ];
  if (profiles.length) {
    throw new Error(
      profiles.length + " headless Chrome(s) from an earlier run are still standing (" +
        profiles.join(", ") +
        "): `deno task orphans --kill` stops them. A run against one of those would be measuring another " +
        "browser's state, which is what this refusal is for.",
    );
  }
  console.log(
    "preflight: chrome " + chrome + "; no fixed port (both are asked of the kernel); evidence in " +
      OUT,
  );
}
await preflight();

// ── the frames the app would send (shapes only: the server's own claims are `tests/app_viewer_test.ts`) ─
const entry = (name: string, path: string, dir: boolean, bytes = 0) => ({
  name,
  path,
  dir,
  bytes: dir ? 0 : bytes,
  mtime: 1730000000000,
});
const crumbs = (...names: string[]) => {
  const out = [{ name: "loom", path: ROOT }];
  let at = ROOT;
  for (const n of names) {
    at = at + "/" + n;
    out.push({ name: n, path: at });
  }
  return out;
};
const tall = Array.from(
  { length: 60 },
  (_, i) =>
    "<p>Paragraph " + i +
    " of a long changelog, enough to make main far taller than the screen.</p>",
).join("");
const rootListing = {
  kind: "listing",
  path: ROOT,
  display: "loom",
  version: 1,
  editable: false,
  noEdit:
    "a folder is not a file — the rows below open, and a file in the folder is the thing to read or edit",
  entries: [
    entry("client", ROOT + "/client", true),
    entry("loombot", ROOT + "/loombot", true),
    entry("shared", ROOT + "/shared", true),
    entry("CHANGELOG.md", ROOT + "/CHANGELOG.md", false, 8700),
    entry("panel.js", ROOT + "/panel.js", false, 41000),
    entry("a.pdf", ROOT + "/a.pdf", false, 12000),
    entry("b.txt", ROOT + "/b.txt", false, 9000000),
    entry("c.md", ROOT + "/c.md", false, 10),
  ],
  note: "",
  // A LISTING CARRIES THE CHAIN TOO (card t20261028-002834-882a), ending at ITSELF: the page makes the
  // segment that names what is on show inert, which here is the only one there is.
  crumbs: crumbs(),
};
const clientListing = {
  ...rootListing,
  path: ROOT + "/client",
  display: "client",
  entries: [
    entry("panel.js", ROOT + "/client/panel.js", false, 41000),
  ],
  crumbs: crumbs("client"),
};
const fileFrame = {
  kind: "markdown",
  path: ROOT + "/CHANGELOG.md",
  display: "CHANGELOG.md",
  version: 1,
  text: "# Changelog\n\n" + tall,
  html: "<h1>Changelog</h1>" + tall,
  hash: "h-md",
  // **THE SERVER PUTS THIS ON EVERY FILE FRAME** (viewer_mcp `showFrame`), so the rig's frames carry
  // it too: without it a page that dispatched on this flag instead of on `kind` would look correct
  // here (mutant M5, card t20261028-022447-aa96).
  downloadable: true,
  bytes: 8700,
  lines: 126,
  editable: false,
  noEdit: "",
  truncated: null,
  line: null,
  by: "agent",
  crumbs: crumbs(),
};
/**
 * AN EDITABLE MARKDOWN FILE, and it exists for ONE rule (card t20261028-022447-aa96): a markdown file's
 * view mode is the server's RENDERING, so the read-only paint must create NO editor at all — the editor
 * comes into being on the press that makes its box visible. `fileFrame` above is `editable: false`, so it
 * has no Edit row to press.
 */
const mdFrame = {
  kind: "markdown",
  path: ROOT + "/notes.md",
  display: "notes.md",
  version: 1,
  text: "# Notes\n\n- one\n- two\n",
  html: "<h1>Notes</h1>\n<ul><li>one</li><li>two</li></ul>",
  hash: "h-md2",
  downloadable: true,
  bytes: 24,
  lines: 5,
  editable: true,
  noEdit: "",
  truncated: null,
  line: null,
  by: "agent",
  crumbs: crumbs(),
};
const codeFrame = {
  kind: "code",
  path: ROOT + "/panel.js",
  display: "panel.js",
  version: 1,
  text: "export const x = 1;\n".repeat(20),
  hash: "h-js",
  downloadable: true,
  bytes: 41000,
  lines: 20,
  editable: true,
  noEdit: "",
  truncated: null,
  line: null,
  by: "agent",
  crumbs: crumbs(),
};
const pdfFrame = {
  kind: "pdf",
  path: ROOT + "/a.pdf",
  display: "a.pdf",
  version: 1,
  asset: "a.pdf",
  downloadable: true,
  mime: "application/pdf",
  bytes: 12000,
  lines: 0,
  editable: false,
  noEdit: "",
  truncated: null,
  line: null,
  by: "agent",
  crumbs: crumbs(),
};
/**
 * THE BYTES OF THE FILE THE DOWNLOAD CELL SAVES, and they are a TABLE rather than a string: nine million
 * bytes is a "several MB" file (the card's own bar), and any byte can be named from its offset, so a probe
 * of the SAVED file can check a handful of positions instead of holding two copies of it.
 */
const DOWNLOAD_BYTES = 9000000;
/** The real viewer's own chunk (`download.ts` `CHUNK_BYTES`), so this rig answers in the real sizes. */
const DOWNLOAD_CHUNK = 524288;
const rigByte = (i: number): number => (i * 37 + 11) % 256;
/**
 * BASE64 OF BYTES, and NOT `String.fromCharCode(...bytes)`: 512 KiB of arguments is a stack overflow, which
 * is exactly the detail that makes a rig's answer differ from the app's.
 */
const b64Of = (bytes: Uint8Array): string => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 8192) {
    s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(s);
};

// **A FILE THIS VIEWER CANNOT RENDER** (card t20261028-002834-882a): the frame that replaced both the
// old refusal and the truncation banner — a sentence where the file would be, the reason in the no-edit
// line, and the URL the bytes come from. `downloadable: true` is the flag the page dispatches on; there is
// NO text, html, or asset on it, because there is nothing to draw.
const downloadFrame = {
  kind: "download",
  path: ROOT + "/b.txt",
  display: "b.txt",
  version: 1,
  text: "",
  hash: "",
  bytes: 9000000,
  lines: 0,
  editable: false,
  noEdit: "too big to render: 8.58 MiB, and this viewer renders at most 2.00 MiB of one file",
  downloadable: true,
  note: DOWNLOAD_SENTENCE,
  download: { token: "t0", name: "b.txt", bytes: DOWNLOAD_BYTES, chunk: DOWNLOAD_CHUNK },
  line: null,
  by: "agent",
  crumbs: crumbs(),
};
const noEditFrame = {
  kind: "code",
  path: ROOT + "/c.md",
  display: "c.md",
  version: 1,
  text: "binary-ish",
  hash: "h-bin",
  downloadable: true,
  bytes: 10,
  lines: 1,
  editable: false,
  noEdit: "this file is not UTF-8 text, so it cannot be saved from here",
  line: null,
  by: "agent",
  crumbs: crumbs(),
};
const emptyFrame = {
  kind: "empty",
  path: "",
  display: "",
  version: 1,
  editable: false,
  noEdit: "",
  bytes: 0,
  lines: 0,
  text: "",
  hash: "",
  line: null,
  by: "agent",
};
/**
 * A FILE INSIDE the `client` FOLDER — `codeFrame` is root-level and is reused for both paths, so a back
 * from `client` would be answered with a path of another folder. This one is the row under `clientListing`
 * and its crumb is that folder's chain, which is what the back cells below move between.
 */
const clientFile = {
  ...codeFrame,
  path: ROOT + "/client/panel.js",
  crumbs: crumbs("client"),
};
const byPath: Record<string, unknown> = {
  [ROOT]: rootListing,
  [ROOT + "/client"]: clientListing,
  [ROOT + "/client/panel.js"]: clientFile,
  [ROOT + "/CHANGELOG.md"]: fileFrame,
  [ROOT + "/panel.js"]: codeFrame,
  [ROOT + "/a.pdf"]: pdfFrame,
  [ROOT + "/b.txt"]: downloadFrame,
  [ROOT + "/c.md"]: noEditFrame,
  [ROOT + "/notes.md"]: mdFrame,
};
const boardFrame = {
  records: [],
  at: "2026-10-27T00:00:00.000Z",
  board: "rig",
  showing: null,
};

// ── the stand-in loombot + the app servers ────────────────────────────────────────────────────────────
let current: unknown = rootListing;
/**
 * How many READS fail next — `ready`/`reload` only, and that precision is the trap this rig paid for:
 * a page being LEFT sends `gone` on its way out, and a count of "the next ask" was spent by the unload
 * instead of by the reload's first read — so the new page's `ready` was answered with the OLD frame.
 */
let refuseReads = 0;
/** A COLD MODULE FETCH: the repaint of a kept read awaits this import, and a warm cache hides the await. */
let slowCodeMs = 0;
/** What the app answers a Close: "detached" (durable: it declines) or "refuse" (never heard). */
let closeMode = "detached";
/** Hang every `open_path` a BACK asks for — road (b)'s "the answer never arrives" (card 26f0). */
let hangOpen = false;
/**
 * THE REQUESTS A HELD ANSWER IS HOLDING, so the cell that hangs one can let them go again. A handler that
 * returns a promise nothing ever resolves keeps `server.shutdown()` — and so the whole rig — waiting FOR
 * EVER: measured 2026-11-09, a green run of 41 claims sat in that shutdown for six minutes.
 */
const heldAnswers = new Set<() => void>();
/** Answer an `open_path` with the server's refusal instead of a frame — road (b)'s other half. */
let refuseOpen = false;
const asks: { app: string; event: string; path?: string }[] = [];
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const HARNESS = (app: string) =>
  `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>html,body{margin:0;height:100%;overflow:hidden}iframe{display:block;width:100%;height:100%;border:0}</style>
</head><body data-panel="open">
<!-- NO SANDBOX, WHICH IS THE PANEL'S OWN SHAPE SINCE 2026-11-06: client/conversation.js makeFrame dropped
     the attribute, because with allow-scripts beside allow-same-origin it was escapable and Chrome said so
     on every app open. A download cell in this harness is evidence about the panel only if the harness is
     what it stands in for — and the panel now hands the frame no sandbox at all, so allow-downloads is moot
     (an unsandboxed frame saves a file without asking). -->
<iframe id="app" src="/session/w1/app/${app}/?v=panel1"></iframe>
<script>
window.__posts = [];
window.__sentences = [];
addEventListener("message", function (e) {
  var d = e.data;
  if (!d || d.type !== "loom/app-close") return;
  window.__posts.push(d.type);
  // WHAT THE PAGE SAID, read while it is still there: the sentence is part of the fix.
  try {
    var doc = document.getElementById("app").contentDocument;
    var s = doc.getElementById("status") || doc.getElementById("note") || doc.getElementById("channel");
    window.__sentences.push(s ? s.textContent : "");
  } catch (x) { window.__sentences.push("(unreadable)"); }
  // THE PANEL'S HALF, in the two lines the real one takes: deregister the frame, fold the panel.
  var f = document.getElementById("app");
  if (f) f.remove();
  document.body.dataset.panel = "folded";
});
</script></body></html>`;

const server = Deno.serve({ port: 0, hostname: "127.0.0.1" }, async (req) => {
  const url = new URL(req.url);
  if (req.method === "POST" && url.pathname.endsWith("__event")) {
    const app = url.pathname.includes("/app/board/") ? "board" : "viewer";
    const body = await req.json();
    const path = body.data && body.data.path;
    asks.push({ app, event: body.event, path });
    if (refuseReads > 0 && (body.event === "ready" || body.event === "reload")) {
      refuseReads -= 1;
      return json(503, { reason: "the rig is standing in for a restarting loombot" });
    }
    if (app === "board") {
      if (body.event === "close") {
        return closeMode === "refuse"
          ? json(503, { reason: "the rig is standing in for a restarting loombot" })
          : json(200, { action: "detached", data: { reason: "the Close button" } });
      }
      return json(200, { action: "board", data: boardFrame });
    }
    // **THE BYTES, ONE CHUNK PER REQUEST** (card t20261028-010039-c7a2): the app hands a page a token and a
    // chunk size, and the page asks its own `__event` for each piece — the ONE address a relayed page can
    // reach, and the shape the real viewer answers with. The bytes are GENERATED per chunk so the rig never
    // holds nine megabytes, and they are a table a byte-at-a-time comparison can name.
    if (body.event === "download") {
      const offset = Number((body.data && body.data.offset) || 0);
      const length = Math.max(0, Math.min(DOWNLOAD_CHUNK, DOWNLOAD_BYTES - offset));
      const bytes = new Uint8Array(length);
      for (let i = 0; i < length; i++) bytes[i] = rigByte(offset + i);
      return json(200, {
        action: "bytes",
        data: {
          token: body.data && body.data.token,
          offset,
          length,
          b64: b64Of(bytes),
          done: offset + length >= DOWNLOAD_BYTES,
        },
      });
    }
    if (body.event === "open_path") {
      // A BACK WHOSE ANSWER NEVER COMES (card t20261109-233720-26f0): the request is read and never
      // answered — a viewer whose server has stopped talking, which is the owner's road (b).
      if (hangOpen && body.data && body.data.back === true) {
        return await new Promise<Response>((answer) => {
          heldAnswers.add(() =>
            answer(json(503, { reason: "the rig let go of the answer it was holding" }))
          );
        });
      }
      // OR A VIEW THIS APP WILL NOT TAKE: the refusal a back can be answered with.
      if (refuseOpen) {
        return json(200, { action: "error", data: { reason: OPEN_REFUSED, from: "open_path" } });
      }
      current = byPath[String(path)] ?? rootListing;
      return json(200, { action: "show", data: current });
    }
    if (body.event === "close") {
      return closeMode === "refuse"
        ? json(503, { reason: "the rig is standing in for a restarting loombot" })
        : json(200, { action: "detached", data: { reason: "the Close button" } });
    }
    if (body.event === "ready" || body.event === "reload") {
      return json(200, { action: "show", data: current });
    }
    return json(200, { action: "ack", data: {} });
  }
  if (req.method === "GET" && url.pathname === "/panel") {
    const app = url.searchParams.get("app") === "board" ? "board" : "viewer";
    return new Response(HARNESS(app), { headers: { "content-type": "text/html; charset=utf-8" } });
  }
  if (url.pathname === "/assets/theme.css") {
    return new Response(THEME_CSS, { headers: { "content-type": "text/css" } });
  }
  const appDir = url.pathname.includes("/app/board/") ? BOARD : VIEWER;
  // THE APP'S OWN SHEET IS A FILE NOW (card t20261109-233649-9f35): the page links `<name>.css` out of the
  // folder it was built into, so a rig that serves only the scripts hands the browser a page with NO layout
  // of its own — every row and every menu row in the wrong place, and a real mouse press lands nowhere.
  for (const name of ["app.js", "code.js", "codemirror.js", "viewer.css", "board.css"]) {
    if (url.pathname.endsWith("/" + name)) {
      if (name === "code.js" && slowCodeMs > 0) {
        await new Promise((r) => setTimeout(r, slowCodeMs));
      }
      return new Response(await Deno.readTextFile(appDir + name), {
        headers: {
          "content-type": name.endsWith(".css")
            ? "text/css; charset=utf-8"
            : "text/javascript; charset=utf-8",
        },
      });
    }
  }
  if (/\/session\/[^/]+\/app\/[^/]+\/?$/.test(url.pathname)) {
    const html = await Deno.readTextFile(appDir + "index.html");
    const headEnd = html.indexOf(">", html.search(/<head\b[^>]*>/i)) + 1;
    const spliced = html.slice(0, headEnd) + appPageSnippet() + html.slice(headEnd);
    return new Response(spliced, { headers: { "content-type": "text/html; charset=utf-8" } });
  }
  return new Response("no such file in this rig", { status: 404 });
});
const origin = "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port;
const appUrl = (name: string, v: string) => origin + "/session/w1/app/" + name + "/?v=" + v;
const panelUrl = (name: string) => origin + "/panel?app=" + name;

// ── claims, the page's state, and the two inputs ────────────────────────────────────────────────────
const claims: { claim: string; ok: boolean; saw: unknown; want?: unknown }[] = [];
function check(claim: string, saw: unknown, want: unknown): void {
  claims.push({ claim, ok: JSON.stringify(saw) === JSON.stringify(want), saw, want });
}
/** A claim about a condition, with what was actually seen when it fails. */
function holds(claim: string, ok: boolean, saw: unknown): void {
  claims.push({ claim, ok, saw });
}
// A THROW IS A VERDICT TOO: the sections are try/finally (so each Chrome is stopped), and what escapes them
// is a rig that did not reach the rest of its claims. One line and exit 1, with the claims judged so far,
// rather than a stack the runner reads as a crash.
addEventListener("unhandledrejection", (e) => {
  e.preventDefault();
  const why = e.reason instanceof Error ? e.reason.message : String(e.reason);
  for (const c of claims) {
    if (!c.ok) console.log("FAIL " + c.claim + "\n       saw " + JSON.stringify(c.saw));
  }
  console.log(
    "FAILED: the rig did not reach all its claims (" + claims.filter((c) => c.ok).length + " of " +
      claims.length + " judged so far held): " + why,
  );
  Deno.exit(1);
});

/** The page's own state, from the top document or from inside the panel's iframe. `D` is its `document`. */
const stateOf = (D: string) =>
  `(() => {
  const $ = (id) => ${D}.getElementById(id);
  const rows = ${D}.querySelectorAll("#listrows li.row");
  const crumb = $("crumb");
  const r = crumb.getBoundingClientRect();
  return {
    rows: rows.length,
    // THE BROWSER'S OWN COUNT, not the page's model of it (card t20261109-233720-26f0): Chrome stops taking
    // pushState at 50 entries in one document and says nothing, so this number is what a claim about
    // walkable has to be checked against. (NO BACKTICKS IN HERE: this whole function is a template literal.)
    histLen: ${D}.defaultView.history.length,
    dirs: ${D}.querySelectorAll("#listrows li.row[data-dir]").length,
    first: rows.length ? rows[0].textContent : null,
    names: Array.from(rows).map((x) => x.getAttribute("data-name")),
    fileAt: (() => {
      const f = Array.from(rows).find((x) => !x.hasAttribute("data-dir"));
      return f && f.querySelector(".at") ? f.querySelector(".at").textContent : "";
    })(),
    // THE LISTING HAS NO HEAD LINE ANY MORE (card t20261108-084109): the TITLE names the folder and the
    // crumb says where it sits, so "which folder" is read from the title — and noHead is the claim that the
    // second copy of the path is gone.
    // THE FRAME'S OWN DOCUMENT (card t20261109-233720-26f0): this used to read the top document, which in a
    // panel frame is the HARNESS's — so this field was null for every panel claim and no cell could say what
    // the frame was showing. NO BACKTICKS IN HERE: the whole function is a template literal.
    head: $("title") ? $("title").textContent : null,
    noHead: !${D}.querySelector("${gone("#listdir")}"),
    listOn: $("list").classList.contains("on"),
    facts: ($("facts") || {}).textContent || "",
    // THE ROW IS GONE (6c2b334): "absent" is the fact worth asserting now, and it is NOT "empty" — an empty
    // facts line is what a claim read once the element was removed, which is how a removed row passed for a
    // row with nothing in it. (NO BACKTICKS IN HERE: this whole function is a template literal.)
    factsRow: !!$("facts"),
    noedit: ($("noedit") || {}).textContent || "",
    notice: ($("notice") || {}).textContent || "",
    crumbOn: crumb.classList.contains("on"),
    crumbText: crumb.textContent,
    crumbSegs: crumb.querySelectorAll("button[data-path]").length,
    // WHERE YOU ARE: the inert segment (#crumb .here), which is a span and not a button — the crumb's
    // one rule, in both views (card t20261028-002834-882a). NO BACKTICKS: this function IS a template
    // literal, which is how one careless quote turns the whole rig into a syntax error.
    crumbHere: (crumb.querySelector(".here") || {}).textContent || "",
    backOff: ($("back") || {}).disabled,
    downloadOff: ($("download") || {}).disabled,
    crumbH: Math.round(r.height),
    crumbScrollH: crumb.scrollHeight,
    crumbClientH: crumb.clientHeight,
    crumbDisplay: getComputedStyle(crumb).display,
    viewShown: getComputedStyle($("view")).display !== "none",
    viewLen: $("view").innerHTML.length,
    editorShown: getComputedStyle($("editor")).display !== "none",
    pdfOn: $("pdf").classList.contains("on"),
    imgOn: $("img").classList.contains("on"),
    // #hint (the framed-PDF warning) WAS REMOVED by 57c54556 (2026-11-15, "viewer: no PDF warning"):
    // its absence is the fact now, so it is read as present-or-not rather than dereferenced. (NO BACKTICKS.)
    hintOn: $("hint") ? $("hint").classList.contains("on") : null,
    hintGone: !${D}.querySelector("${gone("#hint")}"),
    bodyClass: ${D}.body.className,
    status: ($("status") || {}).textContent || "",
    // **WHAT THE LAST DOWNLOAD HANDED THE BROWSER** (card t20261028-010039-c7a2): a save leaves nothing on
    // the page to look at, so the page's own probe surface is where a rig asks. The window is the frame's
    // (contentDocument.defaultView), read the same way for the top document and for the panel's iframe.
    saveName: (() => {
      try { const s = ${D}.defaultView.loomViewer.lastSave(); return s ? s.name : ""; } catch (x) { return ""; }
    })(),
    saveLen: (() => {
      try { const s = ${D}.defaultView.loomViewer.lastSave(); return s ? s.bytes.length : -1; } catch (x) { return -1; }
    })(),
  };
})()`;
const centreOf = (sel: string, D = "document") =>
  `(() => {
  const el = ${D}.querySelector(${JSON.stringify(sel)});
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), w: Math.round(r.width), h: Math.round(r.height) };
})()`;
// deno-lint-ignore no-explicit-any
type C = any;
async function touch(chrome: C, x: number, y: number): Promise<void> {
  await chrome.cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x, y, id: 1, radiusX: 2, radiusY: 2, force: 1 }],
  });
  await chrome.cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * PRESS A ROW OF THE MENU FOR REAL. The panel is a native `<details>`, so the OPEN is the browser's own
 * state (`open = true`, which is exactly what a press on the summary does) and the ROW is then a real
 * press at its centre — `el.click()` fires a click no browser would, which is the trap this rig was built
 * through. `pick` closes the menu on the press, so the next row needs its own open.
 */
async function pressMenuRow(chrome: C, id: string, D = "document"): Promise<void> {
  await evaluate(chrome, `${D}.getElementById("menu").open = true`);
  await sleep(120);
  const c = await evaluate<{ x: number; y: number }>(chrome, centreOf("#" + id, D));
  if (!c) throw new Error("no row in the menu: #" + id);
  await press(chrome, c.x, c.y);
  await sleep(300);
}

// ═══ 1-4. THE VIEWER AT DESKTOP WIDTH: the listing, the crumb, the way back ═════════════════════════
console.log("== viewer: listing, crumb, rows ==");
const desk = await launchChrome({ width: 760, height: 620 });
try {
  current = rootListing;
  await navigate(desk, appUrl("viewer", "d1"));
  await until(desk, "document.querySelectorAll('#listrows li.row').length >= 8", {
    timeoutMs: 5000,
  });
  const s1 = await evaluate<Record<string, unknown>>(desk, stateOf("document"));
  check("1. show(folder): 8 rows, 3 dirs marked with /, the head is the root's NAME", {
    rows: s1.rows,
    dirs: s1.dirs,
    first: s1.first,
    head: s1.head,
    crumbOn: s1.crumbOn,
    crumbSegs: s1.crumbSegs,
    crumbHere: s1.crumbHere,
    listOn: s1.listOn,
    viewShown: s1.viewShown,
    backOff: s1.backOff,
  }, {
    rows: 8,
    dirs: 3,
    first: "client/Oct 26, 2024",
    head: "loom",
    // **A LISTING HAS A CRUMB NOW** (card t20261028-002834-882a): it used to be hidden here, and the one
    // segment it draws is the folder on show — so it is `here`, and it is NOT a control.
    crumbOn: true,
    crumbSegs: 0,
    crumbHere: "loom",
    listOn: true,
    viewShown: false,
    backOff: true,
  });
  holds(
    "1b. a file row keeps its size and its date",
    (s1.fileAt as string).includes("·"),
    s1.fileAt,
  );
  await screenshot(desk, OUT + "1-listing.png");

  const cClient = await evaluate<{ x: number; y: number }>(
    desk,
    centreOf("#listrows li.row[data-path='/rig/loom/client']"),
  );
  await press(desk, cClient.x, cClient.y);
  await until(
    desk,
    "document.getElementById('title').textContent === 'client'",
    { timeoutMs: 5000 },
  );
  const s2 = await evaluate<Record<string, unknown>>(desk, stateOf("document"));
  check("2. clicking a folder enters its listing, named root-relative", {
    head: s2.head,
    rows: s2.rows,
    names: s2.names,
    noHead: s2.noHead,
  }, { head: "client", rows: 1, names: ["panel.js"], noHead: true });
  // THE WAY UP IS THE CRUMB (card t20261108-084109): there is no ".." row, so the press that goes up is the
  // chain's first segment — the workspace.
  const cUp = await evaluate<{ x: number; y: number }>(desk, centreOf("#crumb button"));
  await press(desk, cUp.x, cUp.y);
  await until(desk, "document.querySelectorAll('#listrows li.row').length >= 8", {
    timeoutMs: 5000,
  });
  check(
    "2b. the crumb's top segment goes back up",
    (await evaluate<Record<string, unknown>>(desk, stateOf("document"))).head,
    "loom",
  );

  const cFile = await evaluate<{ x: number; y: number }>(
    desk,
    centreOf("#listrows li.row[data-path='/rig/loom/CHANGELOG.md']"),
  );
  await press(desk, cFile.x, cFile.y);
  await until(desk, "document.getElementById('view').innerHTML.length > 500", { timeoutMs: 5000 });
  const s3 = await evaluate<Record<string, unknown>>(desk, stateOf("document"));
  check(
    "3. a file shows: the listing leaves, the listing's sentence goes, no file name in the crumb",
    {
      listOn: s3.listOn,
      rows: s3.rows,
      // THE SHARED PARTS OF THE HEADER, which are what a listing->file transition can leave standing: the
      // no-edit sentence (the listing's "a folder is not a file" is the one a stale paint leaves behind) and
      // the removed facts row, which must not come back with either kind.
      noedit: s3.noedit,
      factsRow: s3.factsRow,
      crumbOn: s3.crumbOn,
      crumbText: s3.crumbText,
      crumbSegs: s3.crumbSegs,
      crumbNamesTheFile: (s3.crumbText as string).includes("CHANGELOG.md"),
      viewShown: s3.viewShown,
    },
    {
      listOn: false,
      rows: 0,
      noedit: "",
      factsRow: false,
      crumbOn: true,
      crumbText: "loom",
      crumbSegs: 1,
      crumbNamesTheFile: false,
      viewShown: true,
    },
  );
  // **THE HEAD PRINTS THE NAME ONCE** (2026-10-27): `#title` is the name and `#path` is where it sits, so
  // a file at the app's root must leave `#path` EMPTY — the phone screenshot of a doubled
  // "CHANGELOG.md CHANGELOG.md" is what this claim is for. Read from the two spans, not the pixels.
  const head = await evaluate<{ t: string; p: string }>(
    desk,
    "({ t: document.getElementById('title').textContent, p: document.getElementById('path').textContent })",
  );
  check("3b. the head names the file ONCE, and #path is where it sits (empty at the root)", head, {
    t: "CHANGELOG.md",
    p: "",
  });
  await screenshot(desk, OUT + "3-file-crumb.png");

  const cSeg = await evaluate<{ x: number; y: number }>(desk, centreOf("#crumb button[data-path]"));
  await press(desk, cSeg.x, cSeg.y);
  await until(desk, "document.querySelectorAll('#listrows li.row').length >= 8", {
    timeoutMs: 5000,
  });
  check(
    "4. a crumb segment opens that folder's listing",
    (await evaluate<Record<string, unknown>>(desk, stateOf("document"))).head,
    "loom",
  );

  // ═══ 4b-4f. BACK: a path stack, and the listing's crumb with its last segment inert ══════════════════
  // The moves so far, in order: the root listing (the page's first draw — no push), `client` (+ROOT), `..`
  // (+ROOT/client), CHANGELOG.md (+ROOT), the crumb's `loom` segment (+ROOT/CHANGELOG.md). So the stack is
  // [ROOT, ROOT/client, ROOT, ROOT/CHANGELOG.md] and the page is on the ROOT LISTING.
  holds(
    "4b. Back is OFFERED after moves, and Disabled is the only sentence for an empty one",
    (await evaluate(desk, "document.getElementById('back').disabled")) === false,
    await evaluate(desk, "document.getElementById('back').disabled"),
  );
  await pressMenuRow(desk, "back");
  await until(desk, "document.getElementById('view').innerHTML.length > 500", { timeoutMs: 5000 });
  const b1 = await evaluate<Record<string, unknown>>(desk, stateOf("document"));
  check("4c. Back from a FOLDER LISTING goes to the previous view — the file that was on show", {
    listOn: b1.listOn,
    viewShown: b1.viewShown,
    crumbText: b1.crumbText,
    crumbSegs: b1.crumbSegs,
    crumbHere: b1.crumbHere,
  }, { listOn: false, viewShown: true, crumbText: "loom", crumbSegs: 1, crumbHere: "" });
  await pressMenuRow(desk, "back");
  await until(desk, "document.querySelectorAll('#listrows li.row').length >= 8", {
    timeoutMs: 5000,
  });
  check(
    "4d. and Back again lands on the folder listing it came from",
    (await evaluate<Record<string, unknown>>(desk, stateOf("document"))).head,
    "loom",
  );
  await pressMenuRow(desk, "back");
  await until(
    desk,
    "document.getElementById('title').textContent === 'client'",
    { timeoutMs: 5000 },
  );
  const b3 = await evaluate<Record<string, unknown>>(desk, stateOf("document"));
  check("4e. a LISTING's crumb: the chain up is buttons, its own folder is inert", {
    crumbOn: b3.crumbOn,
    crumbSegs: b3.crumbSegs,
    crumbText: b3.crumbText,
    crumbHere: b3.crumbHere,
    head: b3.head,
  }, {
    crumbOn: true,
    crumbSegs: 1,
    crumbText: "loom/client",
    crumbHere: "client",
    head: "client",
  });
  await screenshot(desk, OUT + "4e-back-listing-crumb.png");
  await pressMenuRow(desk, "back");
  await until(desk, "document.querySelectorAll('#listrows li.row').length >= 8", {
    timeoutMs: 5000,
  });
  const b4 = await evaluate<Record<string, unknown>>(desk, stateOf("document"));
  check("4f. the stack is EMPTY at the end, and Back says so — it does not push its own return", {
    head: b4.head,
    backOff: b4.backOff,
    crumbHere: b4.crumbHere,
  }, { head: "loom", backOff: true, crumbHere: "loom" });
} finally {
  await desk.stop();
  await desk.removeProfile();
}

// ═══ 4g-4k. THE BACK THAT DOES NOT MOVE: the owner's screen, both roads, and a sentence that ENDS ═════
// CARD t20261109-233720-26f0, the owner's SECOND report: a photograph of the viewer in a panel frame, the
// crumb reading `Workspace / tasks / open`, and `going back…` in the status line while nothing happened.
// The paragraph in `src/app.js` that says `walkable` guards that silence was already there, so what these
// claims are about is the SENTENCE, not the move: a press that says it is going must end in a line that is
// TRUE, whichever road it took, and a failing press must say what failed.
//
// THE ONE NUMBER THIS RIG HAS TO KNOW is the page's own bound on a press's effect, and it is READ OUT OF THE
// SOURCE rather than guessed: a wait here that no page could meet would pass against a page with no bound at
// all, which is the trap the server's download sentence is read for.
const APP_SRC = new URL("../../loom/library/file-viewer/src/app.js", import.meta.url).pathname;
const BACK_MS = Number(
  (await Deno.readTextFile(APP_SRC)).match(/const BACK_MS = (\d+)/)?.[1] ?? NaN,
);
if (!Number.isFinite(BACK_MS)) {
  throw new Error("src/app.js no longer defines `const BACK_MS = <number>`");
}
/** How long a claim waits for the bound to have run out: the page's own number, plus room for the draw. */
const AFTER_BACK_MS = BACK_MS + 500;

console.log("== the back that does not move: the owner's route, both roads ==");
const back = await launchChrome({ width: 1280, height: 900 });
const D = "document.getElementById('app').contentDocument";
/** A real press on a row of the frame's listing, at its centre. */
const pressRowIn = async (path: string) => {
  const c = await evaluate<{ x: number; y: number }>(
    back,
    centreOf("#listrows li.row[data-path='" + path + "']", D),
  );
  if (!c) throw new Error("no row in the listing for " + path);
  await press(back, c.x, c.y);
};
/** The frame's own state, through the page's elements — the same probe every other cell reads. */
const frameState = () => stateOf(D);
try {
  // 4g. THE OWNER'S ROUTE, DRIVEN: a PANEL FRAME, a listing an AGENT opened, a row pressed, and a Back
  // press whose `open_path` the viewer's server TAKES AND NEVER ANSWERS. That is his screen — the sentence
  // said at the press stood on it until the page was reloaded (photographed against the page as it was at
  // 8faf4d9: `evidence-viewer-back/before-back-sentence-stuck.png`). What is claimed now is that the
  // sentence ENDS within its bound, and that what it ends on is the truth about the stack: the view did NOT
  // move (the answer it is waiting for never came), and the stack it walked is now empty.
  current = clientListing;
  hangOpen = true;
  await navigate(back, panelUrl("viewer"));
  await until(back, `${D}.querySelectorAll("#listrows li.row").length >= 1`, { timeoutMs: 8000 });
  await pressRowIn(ROOT + "/client/panel.js");
  await until(back, `${D}.getElementById("title").textContent === "panel.js"`, { timeoutMs: 8000 });
  await pressMenuRow(back, "back", D);
  const atPress = await evaluate<Record<string, unknown>>(back, frameState());
  await screenshot(back, OUT + "4g-back-said-at-the-press.png");
  await sleep(AFTER_BACK_MS);
  const endedBack = await evaluate<Record<string, unknown>>(back, frameState());
  await screenshot(back, OUT + "4g-back-after-the-bound.png");
  check(
    "4g. a Back whose answer never arrives ends on the truth about the stack, not on 'going back…'",
    {
      atPress: atPress.status,
      later: endedBack.status,
      moved: endedBack.head,
      backOff: endedBack.backOff,
    },
    // THE VIEW DID NOT MOVE — the answer it is waiting for never came — and the stack it walked is now
    // empty: that is why "nothing to go back to" is the TRUE line here and not an apology.
    { atPress: "going back…", later: "nothing to go back to", moved: "panel.js", backOff: true },
  );
  hangOpen = false;

  // 4h. ROAD (a): THE BROWSER'S WALK LANDS ON AN ENTRY THAT IS NOT OURS. A frame's history can hold an entry
  // this page never made — the panel's own navigation put one there — and a Back that walks to it moves
  // nothing this page knows. The sentence must not outlive it: the walk settles the press, and the page says
  // NOTHING rather than a claim about a move that did not happen.
  current = clientListing;
  await navigate(back, panelUrl("viewer"));
  await until(back, `${D}.querySelectorAll("#listrows li.row").length >= 1`, { timeoutMs: 8000 });
  // THE FOREIGN ENTRY GOES BEHIND THE MOVE BELOW, so the walk lands on it: `pushState` here is this
  // document's history gaining an entry whose state is not `{loomView}`, which is what a walk can land on and
  // the one thing the page itself never makes.
  await evaluate(back, `${D}.defaultView.history.pushState(null, "")`);
  await pressRowIn(ROOT + "/client/panel.js");
  await until(back, `${D}.getElementById("title").textContent === "panel.js"`, { timeoutMs: 8000 });
  await pressMenuRow(back, "back", D);
  await sleep(600);
  const foreign = await evaluate<Record<string, unknown>>(back, frameState());
  await screenshot(back, OUT + "4h-back-landed-off-our-history.png");
  check(
    "4h. a walk that lands on an entry which is not ours says nothing, and claims no move",
    { status: foreign.status, moved: foreign.head },
    { status: "", moved: "panel.js" },
  );

  // 4i. ROAD (b)'s OTHER HALF: THE `open_path` IS REFUSED. The refusal is the server's sentence and it has
  // to SURVIVE the refresh read it triggers — a draw is the one writer of `#status`, so the reason used to be
  // on screen for one frame and then an empty line over a screen that had not moved.
  current = clientListing;
  refuseOpen = true;
  await navigate(back, panelUrl("viewer"));
  await until(back, `${D}.querySelectorAll("#listrows li.row").length >= 1`, { timeoutMs: 8000 });
  const up = await evaluate<{ x: number; y: number }>(
    back,
    centreOf("#crumb button[data-path='" + ROOT + "']", D),
  );
  if (!up) throw new Error("the listing's crumb drew no way up");
  await press(back, up.x, up.y);
  await sleep(900);
  const refused = await evaluate<Record<string, unknown>>(back, frameState());
  await screenshot(back, OUT + "4i-back-refused-still-said.png");
  check(
    "4i. a REFUSED open_path is said, and the reason outlives the refresh's own draw",
    { status: refused.status, moved: refused.head },
    { status: OPEN_REFUSED, moved: "client" },
  );
  refuseOpen = false;

  // 4j. THE SOCKET IS NOT OPEN: with the channel down an `open_path` goes to a server nobody answers, so a
  // Back cannot land anywhere. Said at once, in one sentence — and the stack is NOT spent on a request that
  // cannot land, so the row stays offered and the press can be made again once the server is back.
  current = clientListing;
  await navigate(back, panelUrl("viewer"));
  await until(back, `${D}.querySelectorAll("#listrows li.row").length >= 1`, { timeoutMs: 8000 });
  await pressRowIn(ROOT + "/client/panel.js");
  await until(back, `${D}.getElementById("title").textContent === "panel.js"`, { timeoutMs: 8000 });
  refuseReads = 1;
  await evaluate(back, `${D}.dispatchEvent(new CustomEvent("loom/app-changed"))`);
  await until(back, `${D}.body.classList.contains("dead")`, { timeoutMs: 5000 });
  await pressMenuRow(back, "back", D);
  const offline = await evaluate<Record<string, unknown>>(back, frameState());
  await screenshot(back, OUT + "4j-back-with-the-channel-down.png");
  check(
    "4j. a Back with the viewer's server not answering is said once, and the stack is kept",
    { said: String(offline.status).startsWith("nothing went back"), backOff: offline.backOff },
    { said: true, backOff: false },
  );

  // 4k. THE COUNT IS NOT THE BROWSER'S (card t20261109-233720-26f0; measured 2026-11-09 through CDP):
  // Chrome stops taking `pushState` at FIFTY entries in one document and says NOTHING — pushes 51..60 threw
  // no error and left the count at 50 — so `walkable` can count entries that are not there, and the
  // `history.back()` after them answers with silence. AND A BACK THAT CAN WALK STILL WALKS: the press at the
  // cap is a move like any other, which is the "no change where a back works" half of the fix.
  current = rootListing;
  await navigate(back, panelUrl("viewer"));
  await until(back, `${D}.querySelectorAll("#listrows li.row").length >= 1`, { timeoutMs: 8000 });
  for (let i = 0; i < 26; i++) {
    await pressRowIn(ROOT + "/panel.js");
    await until(back, `${D}.getElementById("title").textContent === "panel.js"`, {
      timeoutMs: 8000,
    });
    const seg = await evaluate<{ x: number; y: number }>(
      back,
      centreOf("#crumb button[data-path='" + ROOT + "']", D),
    );
    if (!seg) throw new Error("the file's crumb drew no way up to the root");
    await press(back, seg.x, seg.y);
    await until(back, `${D}.querySelectorAll("#listrows li.row").length >= 1`, { timeoutMs: 8000 });
  }
  const capped = await evaluate<Record<string, unknown>>(back, frameState());
  check(
    "4k. 52 moves take one document's history to its CAP of 50 — the page's count is not the browser's",
    { histLen: capped.histLen, backOff: capped.backOff },
    { histLen: 50, backOff: false },
  );
  await pressMenuRow(back, "back", D);
  await until(back, `${D}.getElementById("title").textContent === "panel.js"`, { timeoutMs: 8000 });
  const walkedAtCap = await evaluate<Record<string, unknown>>(back, frameState());
  check(
    "4k2. and a back that CAN walk still walks at the cap — the fix costs a working back nothing",
    { moved: walkedAtCap.head, said: walkedAtCap.status },
    { moved: "panel.js", said: "" },
  );
} finally {
  hangOpen = false;
  refuseOpen = false;
  for (const letGo of heldAnswers) letGo();
  heldAnswers.clear();
  await back.stop();
  await back.removeProfile();
}

// ═══ 5. THE PHONE: 390x844 and a REAL TOUCH (Input.dispatchTouchEvent, never element.click) ═══════════
console.log("== phone 390x844: real touch ==");
const phone = await launchChrome({ width: 390, height: 844 });
try {
  current = rootListing;
  await navigate(phone, appUrl("viewer", "p1"));
  await until(phone, "document.querySelectorAll('#listrows li.row').length >= 8", {
    timeoutMs: 5000,
  });
  const t1 = await evaluate<{ x: number; y: number }>(
    phone,
    centreOf("#listrows li.row[data-path='/rig/loom/client']"),
  );
  await touch(phone, t1.x, t1.y);
  await until(
    phone,
    "document.getElementById('title').textContent === 'client'",
    { timeoutMs: 5000 },
  );
  const ph2 = await evaluate<Record<string, unknown>>(phone, stateOf("document"));
  // **ONE ROW, NOT TWO** (card t20261108-084109, commit da97e2c): the ".." row is gone — the CRUMB is the
  // way up — so `client` holds the one file it has. The desktop twin of this claim was rewritten in that
  // commit and this one was left asserting the row that no longer exists, which is what made it red.
  check("5a. a TOUCH on a folder row opens its listing", { head: ph2.head, rows: ph2.rows }, {
    head: "client",
    rows: 1,
  });
  const tUp = await evaluate<{ x: number; y: number }>(
    phone,
    centreOf("#crumb button"),
  );
  await touch(phone, tUp.x, tUp.y);
  await until(phone, "document.querySelectorAll('#listrows li.row').length >= 8", {
    timeoutMs: 5000,
  });
  const t2 = await evaluate<{ x: number; y: number }>(
    phone,
    centreOf("#listrows li.row[data-path='/rig/loom/CHANGELOG.md']"),
  );
  await touch(phone, t2.x, t2.y);
  await until(phone, "document.getElementById('view').innerHTML.length > 500", { timeoutMs: 6000 });
  const ph3 = await evaluate<Record<string, unknown>>(phone, stateOf("document"));
  check("5b. a TOUCH on a file row shows the file", {
    listOn: ph3.listOn,
    viewShown: ph3.viewShown,
    crumbText: ph3.crumbText,
  }, { listOn: false, viewShown: true, crumbText: "loom" });
  // **THE CRUMB IS A ROW, NOT A BAND** (6c2b334, 2026-10-28): it took the facts row's slot and lost its
  // band — padding, border, background — so its height is its own TEXT LINE (22px at this page's 14px
  // Menlo), where the band was 34px. The sliver this claim exists for was 10px (the box clipped its line),
  // so the number to hold is not the old band's: the line must be WHOLE — the crumb's content fits its box,
  // and the row is horizontal with one segment. 20px is the floor under a 22px line, not a band's height.
  holds(
    "5c. the crumb band renders its line at 390px — not a sliver (h=" + ph3.crumbH + "px)",
    (ph3.crumbH as number) >= 20 &&
      (ph3.crumbScrollH as number) <= (ph3.crumbClientH as number) + 1 &&
      ph3.crumbDisplay === "flex" && ph3.crumbSegs === 1,
    {
      crumbH: ph3.crumbH,
      crumbScrollH: ph3.crumbScrollH,
      crumbClientH: ph3.crumbClientH,
      crumbDisplay: ph3.crumbDisplay,
      crumbSegs: ph3.crumbSegs,
    },
  );
  await screenshot(phone, OUT + "5-phone-file-crumb.png");
  const tSeg = await evaluate<{ x: number; y: number }>(
    phone,
    centreOf("#crumb button[data-path]"),
  );
  await touch(phone, tSeg.x, tSeg.y);
  await until(phone, "document.querySelectorAll('#listrows li.row').length >= 8", {
    timeoutMs: 5000,
  });
  check(
    "5d. a TOUCH on the crumb segment goes up to the root",
    (await evaluate<Record<string, unknown>>(phone, stateOf("document"))).head,
    "loom",
  );
} finally {
  await phone.stop();
  await phone.removeProfile();
}

// ═══ 6. THE STACK: a kept FILE read repainting while a FOLDER show lands mid-import ══════════════════
// The phone's screenshot: file facts under a folder's listing. Two facts make it deterministic: the
// reload's FIRST ask fails (the restart window), and code.js is slow, so the kept repaint's
// `await editor()` is still open when the retry's FOLDER frame draws.
console.log("== stacked state (kept file + folder show mid-repaint) ==");
const stack = await launchChrome({ width: 390, height: 844 });
try {
  current = fileFrame;
  await navigate(stack, appUrl("viewer", "s1"));
  await until(stack, "document.getElementById('view').innerHTML.length > 500", { timeoutMs: 8000 });
  await sleep(500); // the kept read is written by the draw's tail
  slowCodeMs = 2500;
  refuseReads = 1;
  current = rootListing;
  await navigate(stack, appUrl("viewer", "s2"));
  await until(stack, "document.querySelectorAll('#listrows li.row').length >= 8", {
    timeoutMs: 8000,
  });
  await sleep(2600); // past the slow import: the old paint's tail has resumed (and must not have painted)
  const st = await evaluate<Record<string, unknown>>(stack, stateOf("document"));
  // WHAT THE FILE'S CHROME WOULD BE NOW: `#facts` is gone (6c2b334), so the leak this claim keeps watch on
  // is the CRUMB — a file's chain draws its folder as a BUTTON (1 segment), a listing's draws the folder on
  // show INERT (0 segments), so a file paint that outlived its frame leaves a pressable segment behind — and
  // the no-edit sentence, which the two kinds write differently.
  check("6. kept FILE read + FOLDER show: EXACTLY ONE kind's chrome (the file's crumb gone)", {
    rows: st.rows,
    listOn: st.listOn,
    noedit: (st.noedit as string).slice(0, 22),
    crumbSegs: st.crumbSegs,
    crumbOn: st.crumbOn,
    crumbHere: st.crumbHere,
    viewShown: st.viewShown,
    editorShown: st.editorShown,
    status: st.status,
  }, {
    rows: 8,
    listOn: true,
    noedit: "a folder is not a file",
    crumbSegs: 0,
    // A LISTING DRAWS ITS OWN CRUMB NOW (card t20261028-002834-882a): the band is on, and the one segment
    // is the folder on show — so the OLD file's crumb cannot be what is standing there.
    crumbOn: true,
    crumbHere: "loom",
    viewShown: false,
    editorShown: false,
    status: "",
  });
  await screenshot(stack, OUT + "6-stacked.png");
  const t3 = await evaluate<{ x: number; y: number }>(
    stack,
    centreOf("#listrows li.row[data-path='/rig/loom/client']"),
  );
  await touch(stack, t3.x, t3.y);
  await until(
    stack,
    "document.getElementById('title').textContent === 'client'",
    { timeoutMs: 5000 },
  );
  check(
    "6b. the page still navigates after the raced repaint",
    (await evaluate<Record<string, unknown>>(stack, stateOf("document"))).head,
    "client",
  );

  current = rootListing;
  await navigate(stack, appUrl("viewer", "s3"));
  await until(stack, "document.querySelectorAll('#listrows li.row').length >= 8", {
    timeoutMs: 5000,
  });
  await sleep(400);
  refuseReads = 1;
  current = fileFrame;
  await navigate(stack, appUrl("viewer", "s4"));
  await until(stack, "document.getElementById('view').innerHTML.length > 500", { timeoutMs: 8000 });
  const rev = await evaluate<Record<string, unknown>>(stack, stateOf("document"));
  check("6c. kept LISTING read + FILE show: the listing's chrome is gone, the file's is whole", {
    listOn: rev.listOn,
    rows: rev.rows,
    noedit: rev.noedit,
    factsRow: rev.factsRow,
    crumbOn: rev.crumbOn,
    crumbText: rev.crumbText,
    crumbSegs: rev.crumbSegs,
    viewShown: rev.viewShown,
  }, {
    listOn: false,
    rows: 0,
    noedit: "",
    factsRow: false,
    crumbOn: true,
    crumbText: "loom",
    // THE FILE'S OWN CHAIN: the folder it sits in is a BUTTON here — a listing's last segment is inert.
    crumbSegs: 1,
    viewShown: true,
  });
  await screenshot(stack, OUT + "6-reverse.png");
} finally {
  await stack.stop();
  await stack.removeProfile();
}

// ═══ 7. THE OTHER KINDS' CHROME, and the EMPTY show that must clear everything ══════════════════════
console.log("== the other kinds' chrome ==");
const kinds = await launchChrome({ width: 900, height: 700 });
/** Chrome's own download events — the only evidence that a press SAVED rather than drew. */
const downloads: string[] = [];
kinds.on("Browser.downloadWillBegin", (p) => {
  downloads.push(String((p as { suggestedFilename?: string }).suggestedFilename ?? ""));
});
await kinds.cdp.send("Browser.setDownloadBehavior", {
  behavior: "allow",
  downloadPath: OUT + "downloads/",
  eventsEnabled: true,
});
try {
  // WHAT THE APP IS SHOWING IS THE RIG'S ONE GLOBAL (`current`), and section 6 left it on a FILE: a panel
  // is a page arriving at whatever is on show, so this section says which that is before it navigates.
  current = rootListing;
  await navigate(kinds, panelUrl("viewer"));
  const D = "document.getElementById('app').contentDocument";
  try {
    await until(kinds, `${D}.getElementById("list").classList.contains("on")`, { timeoutMs: 8000 });
  } catch {
    // A PAGE THAT DREW NOTHING IS THE ONE FAILURE WITH NO EVIDENCE, so its whole state is printed: the
    // class list, the status line (the page's own sentence about its channel), the crumb, and what the
    // head says. A timeout with only its timeout is a bug report nobody can act on.
    const say = await evaluate<Record<string, unknown>>(
      kinds,
      `(() => {
        const d = ${D};
        const g = (id) => { const n = d.getElementById(id); return n ? { cls: n.className, text: (n.textContent || '').slice(0, 160) } : null; };
        return { href: d.location.href, body: d.body ? d.body.className : '?', list: g('list'), listrows: g('listrows'), status: g('status'), crumb: g('crumb'), head: g('head') };
      })()`,
    );
    throw new Error("the panel's page drew no listing: " + JSON.stringify(say));
  }
  const pressRow = async (path: string, Dd: string) => {
    // A ROW BELOW THE FOLD HAS NO CENTRE ON SCREEN: a real press goes to the viewport, so the row is
    // scrolled into view first (a listed folder can be longer than 700px).
    await evaluate<unknown>(
      kinds,
      `${Dd}.querySelector(${
        JSON.stringify("#listrows li.row[data-path='" + path + "']")
      }).scrollIntoView({ block: "center" })`,
    );
    await sleep(120);
    const c = await evaluate<{ x: number; y: number }>(
      kinds,
      centreOf(`#listrows li.row[data-path='${path}']`, Dd),
    );
    await press(kinds, c.x, c.y);
  };
  const pressCrumb = async (Dd: string) => {
    const c = await evaluate<{ x: number; y: number }>(
      kinds,
      centreOf("#crumb button[data-path]", Dd),
    );
    await press(kinds, c.x, c.y);
  };
  await pressRow(ROOT + "/a.pdf", D);
  await until(kinds, `${D}.getElementById("pdf").classList.contains("on")`, { timeoutMs: 5000 });
  const k1 = await evaluate<Record<string, unknown>>(kinds, stateOf(D));
  // RESTATED 2026-12-17: "and, framed, the hint" — the framed-PDF warning #hint was removed by design in
  // 57c54556 (2026-11-15, "viewer: no PDF warning"; src/index.html lost the element). The claim at the same
  // strength is that a framed PDF draws the pdf element and body.pdf AND that no hint element is left at all.
  check("7a. a PDF draws the pdf element, and (57c54556) no " + gone("#hint") + " element exists", {
    pdfOn: k1.pdfOn,
    bodyPdf: (k1.bodyClass as string).includes("pdf"),
    hintGone: k1.hintGone,
  }, { pdfOn: true, bodyPdf: true, hintGone: true });
  await pressCrumb(D);
  await until(kinds, `${D}.querySelectorAll("#listrows li.row").length >= 8`, { timeoutMs: 5000 });
  const k2 = await evaluate<Record<string, unknown>>(kinds, stateOf(D));
  check(
    "7b. after a folder show, the PDF's chrome is gone (pdf, body.pdf; no " + gone("#hint") + ")",
    {
      pdfOn: k2.pdfOn,
      bodyPdf: (k2.bodyClass as string).includes("pdf"),
      hintGone: k2.hintGone,
      listOn: k2.listOn,
    },
    { pdfOn: false, bodyPdf: false, hintGone: true, listOn: true },
  );

  await pressRow(ROOT + "/panel.js", D);
  await until(kinds, `${D}.body.classList.contains("cm")`, { timeoutMs: 5000 });
  const k3 = await evaluate<Record<string, unknown>>(kinds, stateOf(D));
  check("7c. a code file shows the editor (body.cm)", {
    editorShown: k3.editorShown,
    cm: (k3.bodyClass as string).includes("cm"),
  }, { editorShown: true, cm: true });
  await pressCrumb(D);
  await until(kinds, `${D}.querySelectorAll("#listrows li.row").length >= 8`, { timeoutMs: 5000 });
  const k4 = await evaluate<Record<string, unknown>>(kinds, stateOf(D));
  check("7d. after a folder show, the editor is gone (body.cm, #editor)", {
    editorShown: k4.editorShown,
    cm: (k4.bodyClass as string).includes("cm"),
  }, { editorShown: false, cm: false });

  // ── **A FILE IT CANNOT DISPLAY** (card t20261028-002834-882a): the sentence, and the Download row ──
  await pressRow(ROOT + "/b.txt", D);
  await until(kinds, `${D}.getElementById("notice").classList.contains("on")`, { timeoutMs: 5000 });
  const k5 = await evaluate<Record<string, unknown>>(kinds, stateOf(D));
  holds(
    "7e. a file it cannot display says so, in the SERVER's sentence",
    k5.notice === DOWNLOAD_SENTENCE,
    k5.notice,
  );
  check("7f. and NOTHING of it is drawn: no editor, no pdf, no listing, no text", {
    editorShown: k5.editorShown,
    pdfOn: k5.pdfOn,
    imgOn: k5.imgOn,
    listOn: k5.listOn,
    rows: k5.rows,
  }, { editorShown: false, pdfOn: false, imgOn: false, listOn: false, rows: 0 });
  holds(
    "7g. the reason is in the no-edit line, and the menu OFFERS Download for this frame",
    (k5.noedit as string).includes("too big to render") && k5.downloadOff === false,
    { noedit: k5.noedit, downloadOff: k5.downloadOff },
  );
  // **AND THE BYTES REALLY COME** (card t20261028-010039-c7a2): a real press on the row, the page asking its
  // own `__event` for the chunks, Chrome's own download event for the file the frame named, and the file on
  // disk read back. This is the part a frame cannot state: the save has to be the BYTES rather than a
  // plausible filename. THE PANEL NO LONGER SANDBOXES THE FRAME (2026-11-06, `client/conversation.js`
  // `makeFrame` — the attribute went because with allow-scripts beside allow-same-origin it was escapable),
  // so `allow-downloads` is moot and this harness carries no sandbox either: what is left is the page's own
  // default action, which is what 7h found being cancelled by the page's link handler (t20261109-172208-f444).
  downloads.length = 0;
  await pressMenuRow(kinds, "download", D);
  // THE CHUNKS ARE 18 REQUESTS ON A REAL SOCKET, so this waits for the page's own record of the save rather
  // than a stopwatch. Bounded: a page that never saves must fail the claim below and not hang the rig.
  await until(
    kinds,
    "(() => { try { return " + D +
      ".defaultView.loomViewer.lastSave() !== null; } catch (x) { return false; } })()",
    { timeoutMs: 20000 },
  ).catch(() => {});
  await sleep(600);
  const k7d = await evaluate<Record<string, unknown>>(kinds, stateOf(D));
  check("7h. the press SAVED the file the frame named, under its own name and size", {
    name: k7d.saveName,
    bytes: k7d.saveLen,
    chrome: downloads.some((n) => n.includes("b.txt")),
  }, { name: "b.txt", bytes: DOWNLOAD_BYTES, chrome: true });
  // AND THE FILE IN CHROME'S DOWNLOAD FOLDER IS THOSE BYTES: the table is deterministic, so a handful of
  // offsets — one per side of a chunk boundary and the last byte — names the whole nine megabytes.
  const savedFile = OUT + "downloads/b.txt";
  let savedBytes: Uint8Array | null = null;
  for (let i = 0; i < 40 && savedBytes === null; i++) {
    try {
      const bytes = await Deno.readFile(savedFile);
      if (bytes.byteLength === DOWNLOAD_BYTES) savedBytes = bytes;
    } catch {
      /* Chrome writes a .crdownload first, so a missing file is "not yet" and not a failure */
    }
    if (savedBytes === null) await sleep(250);
  }
  holds(
    "7h2. and the saved file IS the bytes the app sent: " +
      (savedBytes === null ? "nothing saved" : savedBytes.byteLength + " bytes"),
    savedBytes !== null &&
      [0, 1, DOWNLOAD_CHUNK - 1, DOWNLOAD_CHUNK, DOWNLOAD_BYTES - 1].every((i) =>
        savedBytes![i] === rigByte(i)
      ),
    savedBytes === null ? "no file" : savedBytes.byteLength,
  );
  // ONE PICTURE OF WHAT THE PRESS LEFT ON THE SCREEN: the frame it could not render, the sentence naming
  // Download, and the menu row that was pressed — the state a person sees, kept beside the numbers.
  await screenshot(kinds, OUT + "7-download.png");
  // AND A FILE THAT RENDERS DOES NOT OFFER IT: the row is there and disabled, which is this page's rule
  // for every control it cannot act on (theme.ts, `.loom-menu-panel`).
  await pressCrumb(D);
  await until(kinds, `${D}.querySelectorAll("#listrows li.row").length >= 8`, { timeoutMs: 5000 });
  const kk6 = await evaluate<Record<string, unknown>>(kinds, stateOf(D));
  check("7i. after a folder show, the sentence is gone and Download is off again", {
    notice: kk6.notice,
    downloadOff: kk6.downloadOff,
    crumbSegs: kk6.crumbSegs,
    crumbHere: kk6.crumbHere,
  }, { notice: "", downloadOff: true, crumbSegs: 0, crumbHere: "loom" });

  await pressRow(ROOT + "/c.md", D);
  // THE FILE'S OWN REASON, not the listing's: a folder already puts a sentence in `#noedit`, so waiting
  // for "non-empty" would pass on the frame this press is replacing.
  await until(kinds, `${D}.getElementById("noedit").textContent.includes("not UTF-8")`, {
    timeoutMs: 5000,
  });
  const k6 = await evaluate<Record<string, unknown>>(kinds, stateOf(D));
  holds(
    "7g. a file that cannot be edited says why",
    (k6.noedit as string).includes("not UTF-8 text"),
    k6.noedit,
  );
  // ── **THE EDITOR IS CREATED WHERE ITS BOX IS VISIBLE** (card t20261028-022447-aa96). A markdown file's
  // view mode is the server's rendering, so its read-only paint creates NO editor at all — the page's own
  // probe says `text: null` — and the press that makes the box visible is where one comes into being, with
  // the file's text in it. That is the state a phone never reached: CodeMirror measured in the hidden box
  // left a blank editor, and nothing on the page could tell, so the page must not measure it there.
  //
  // A FRESH PAGE with the store cleared first, because "created no editor" is a fact about a page that had
  // none: a kept read (from the code file two cells up) would paint one before this frame landed, and the
  // claim would then be about the order two frames arrived in rather than about this paint.
  current = mdFrame;
  await evaluate(kinds, "localStorage.clear()");
  await navigate(kinds, panelUrl("viewer"));
  await until(kinds, `${D}.querySelectorAll("#view h1").length === 1`, { timeoutMs: 8000 });
  const m1 = await evaluate<Record<string, unknown>>(kinds, stateOf(D));
  const m1text = await evaluate<string | null>(
    kinds,
    "(() => { try { return " + D +
      ".defaultView.loomViewer.state().text; } catch (x) { return 'the page has no probe'; } })()",
  );
  check("7j. a markdown view is the RENDERING, and the read-only paint made NO editor", {
    viewShown: m1.viewShown,
    viewLen: (m1.viewLen as number) > 0,
    editorShown: m1.editorShown,
    text: m1text,
  }, { viewShown: true, viewLen: true, editorShown: false, text: null });
  await pressMenuRow(kinds, "edit", D);
  await until(
    kinds,
    "(() => { try { const s = " + D +
      ".defaultView.loomViewer.state(); return s.mode === 'edit' && typeof s.text === 'string'; } catch (x) { return false; } })()",
    { timeoutMs: 5000 },
  ).catch(() => {});
  const m2 = await evaluate<Record<string, unknown>>(kinds, stateOf(D));
  const m2text = await evaluate<string | null>(
    kinds,
    "(() => { try { return " + D +
      ".defaultView.loomViewer.state().text; } catch (x) { return 'the page has no probe'; } })()",
  );
  check("7k. Edit shows the TEXT of a markdown file, in the editor it just created", {
    text: m2text,
    editorShown: m2.editorShown,
    cm: (m2.bodyClass as string).includes("cm"),
  }, { text: mdFrame.text, editorShown: true, cm: true });
  current = emptyFrame;
  await evaluate(
    kinds,
    `document.getElementById('app').contentWindow.postMessage({ type: "loom/app-changed" }, "*")`,
  );
  await sleep(700);
  const k7 = await evaluate<Record<string, unknown>>(kinds, stateOf(D));
  check("7h. an EMPTY show clears every kind's chrome (facts, noEdit, crumb, listing)", {
    facts: k7.facts,
    noedit: k7.noedit,
    crumbOn: k7.crumbOn,
    listOn: k7.listOn,
    rows: k7.rows,
  }, { facts: "", noedit: "", crumbOn: false, listOn: false, rows: 0 });
} finally {
  await kinds.stop();
  await kinds.removeProfile();
}

// ═══ 8. CLOSE WITH THE CHANNEL DOWN — BOTH APPS, through the one shared verb ═════════════════════════
// The panel harness is the parent: it receives {type:"loom/app-close"}, deregisters the frame and folds.
// The app is DURABLE in one run (it answers `detached`) and UNREACHABLE in the other (the ask is refused).
console.log("== Close while detached: viewer and board ==");
const closer = await launchChrome({ width: 900, height: 700 });
const closeCase = async (appName: string, mode: "detached" | "refuse", label: string) => {
  closeMode = mode;
  current = rootListing;
  await navigate(closer, panelUrl(appName));
  const D = "document.getElementById('app').contentDocument";
  await until(closer, `${D}.getElementById("menu")`, { timeoutMs: 8000 });
  await sleep(900); // the first frame drawn
  const cMenu = await evaluate<{ x: number; y: number }>(closer, centreOf("#menu > summary", D));
  await press(closer, cMenu.x, cMenu.y);
  await until(closer, `${D}.getElementById("menu").open === true`, { timeoutMs: 3000 });
  const cClose = await evaluate<{ x: number; y: number }>(closer, centreOf("#close", D));
  await press(closer, cClose.x, cClose.y);
  await until(closer, "window.__posts.length > 0", { timeoutMs: 5000 }).catch(() => {});
  const seen = await evaluate<Record<string, unknown>>(
    closer,
    `({
    posts: window.__posts.slice(),
    sentences: window.__sentences.slice(),
    frame: document.getElementById("app") === null ? "gone" : "here",
    panel: document.body.dataset.panel,
  })`,
  );
  check(`8. Close while ${label} (${appName}): the frame goes locally, the panel folds`, {
    posts: seen.posts,
    frame: seen.frame,
    panel: seen.panel,
  }, { posts: ["loom/app-close"], frame: "gone", panel: "folded" });
  const said = (((seen.sentences as string[]) || [""])[0]) || "";
  holds(
    `8. and the sentence (${label}, ${appName}) says what the page cannot do, never what it can`,
    said.includes("detached") && said.includes("cannot edit or save") &&
      !said.includes("stays running") && !said.includes("Hide"),
    said,
  );
  await screenshot(closer, OUT + "8-close-" + appName + "-" + mode + ".png");
};
try {
  await closeCase("viewer", "detached", "the app is durable and declines");
  await closeCase("viewer", "refuse", "the channel is down");
  await closeCase("board", "detached", "the app is durable and declines");
  await closeCase("board", "refuse", "the channel is down");
} finally {
  await closer.stop();
  await closer.removeProfile();
  await server.shutdown();
}

// ── the report ─────────────────────────────────────────────────────────────────────────────────────
let bad = 0;
for (const c of claims) {
  if (!c.ok) bad += 1;
  console.log(
    (c.ok ? "ok   " : "FAIL ") + c.claim +
      (c.ok ? "" : "\n       saw " + JSON.stringify(c.saw) +
        (c.want === undefined ? "" : "\n       want " + JSON.stringify(c.want))),
  );
}
console.log(
  bad === 0
    ? "ALL " + claims.length + " CLAIMS HOLD"
    : bad + " of " + claims.length + " CLAIMS FALSE",
);
console.log("asks: " + JSON.stringify(asks.slice(0, 14)));
console.log("evidence: " + OUT + " (one PNG per state, and the download folder Chrome saved into)");
if (bad) Deno.exit(1);
