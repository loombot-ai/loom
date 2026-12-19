/**
 * **A FILE SOMEBODY IS READING, RELOADED UNDER THEM, IN A REAL BROWSER** — card t20261025-061113-3784.
 *
 * The board's page had this hole first (card t20261025-051703-9964, `board_keeps_its_read.ts`, which this
 * file is shaped on). The viewer's page held its read in `cur` — the file, its text, its rendering, its
 * tree — so the panel's reload of an open frame (a version bump, an MCP restart) came back as "Nothing
 * shown yet" plus a fetch of the WHOLE frame, and a failed fetch was reported over nothing.
 *
 * WHAT IS REAL HERE: Chrome, a real `localStorage`, real documents (each `navigate` is a new one), the
 * app's own `index.html`, `app.js`, `code.js` and the vendored bundle out of the repo, and a real HTTP
 * origin serving them. WHAT IS FAKE: the app SERVER, which is a `Deno.serve` that answers `__event` with
 * the one `show` frame this run is about. That is the seam this card is about — the page's half — and the
 * server is deliberately able to do the three things a real one does to it: ANSWER, HOLD (a request nobody
 * has answered yet), and be GONE (a 503 with nobody behind it).
 *
 * THE CLAIMS, in the order the script makes them:
 *
 *   1. a read is KEPT, under one key naming this app and this session;
 *   2. a RELOAD PAINTS IT BEFORE ANY ANSWER — while the app HOLDS the request, so no answer can exist:
 *      the file, its rendering, the editor's text, and the sentence that says which read it is;
 *   3. the SCROLL comes back — how far down the reader was in the file;
 *   4. a FAILED read never empties the screen: the file stays and the failure is said beside it;
 *   5. the key is per session: the same browser at another session's address paints NOTHING;
 *   6. a read PAST THE CEILING degrades to the path, the CRUMB and a `stale` note, and says so — and the
 *      read that follows fills the screen.
 *
 *     deno run -A test/browser-test/viewer_keeps_its_read.ts [--evidence <dir>]
 * Exits non-zero if any claim is false. It is NOT part of `deno test`: it needs Chrome, and the rest of
 * this directory is measured the same way (`board_keeps_its_read.ts`, `frame_visit.ts`).
 */
import { evaluate, launchChrome, navigate, press, screenshot, until } from "./cdp.ts";

const args = Deno.args;
const evidenceAt = args.indexOf("--evidence");
const evidence = evidenceAt >= 0 ? args[evidenceAt + 1] : "test/browser-test/evidence-viewer-read";
const PAGE = new URL("../../loom/library/file-viewer/assets/", import.meta.url).pathname;

/** THE FILE, as the server's `show` frame carries it: markdown, tall enough that `main` scrolls. */
const paragraphs = Array.from({ length: 160 }, (_, i) => i);
const MD_TEXT = "# Kept read\n\n" +
  paragraphs.map((i) =>
    "Paragraph " + i + " with a few words of body so the rendering has height.\n"
  )
    .join("\n");
const MD_HTML = '<h1 id="kept-read">Kept read</h1>\n' +
  paragraphs.map((i) =>
    "<p>Paragraph " + i + " with a few words of body so the rendering has height.</p>"
  )
    .join("\n");
const mdFrame = (hash: string) => ({
  version: 1,
  kind: "markdown",
  path: "/w/docs/kept.md",
  display: "docs/kept.md",
  text: MD_TEXT,
  html: MD_HTML,
  hash,
  bytes: MD_TEXT.length,
  lines: MD_TEXT.split("\n").length,
  editable: true,
  noEdit: "",
  line: null,
  by: "agent",
});
/** THE FILE THAT DOES NOT FIT: a source file just over the ceiling, so the record degrades. */
const BIG_TEXT = "x".repeat(2 * 1024 * 1024 + 4096);
const bigFrame = () => ({
  version: 1,
  kind: "code",
  path: "/w/src/big.ts",
  display: "src/big.ts",
  // THE CHAIN, because a screen with no bytes still has to say where it is (2026-10-29): the record keeps
  // it where it used to keep the type/size/lines text.
  crumbs: [{ name: "src", path: "/w/src" }],
  text: BIG_TEXT,
  hash: "hb",
  bytes: BIG_TEXT.length,
  lines: 1,
  editable: true,
  noEdit: "",
  line: null,
  by: "agent",
});

/**
 * THE APP, as far as the page can tell — its whole state is this ONE WORD, and the ONE frame it has on
 * show. `answer` replies with the frame; `hold` takes the request and answers nothing (which is what "the
 * request is still in flight" means to a page); `gone` is a 503 with nobody behind it, loombot's own words
 * for a channel that has no server.
 */
let mode: "answer" | "hold" | "gone" = "answer";
let frame: Record<string, unknown> = mdFrame("h1");
/** Requests taken and not yet answered: released by `release()`, so a run cannot end with one in flight. */
const held: (() => void)[] = [];

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const server = Deno.serve({ port: 0, hostname: "127.0.0.1" }, async (req) => {
  const path = new URL(req.url).pathname;
  if (req.method === "POST" && path.endsWith("/__event")) {
    let sent: { event?: string; data?: unknown } = {};
    try {
      sent = JSON.parse(await req.text());
    } catch { /* the page builds the body; a broken one answers like a broken one */ }
    if (mode === "hold") {
      return await new Promise<Response>((resolve) => {
        held.push(() =>
          resolve(json(503, { ok: false, reason: "no player is connected to this app" }))
        );
      });
    }
    if (mode === "gone") {
      // LOOMBOT'S OWN WORDS for an event nobody answered: a 503 is a channel that is not answering YET.
      return json(503, { ok: false, reason: "no player is connected to this app" });
    }
    const event = String(sent.event ?? "");
    if (event === "save") {
      return json(200, {
        action: "saved",
        data: { path: "/w/docs/kept.md", hash: "h2", bytes: 1, lines: 1 },
      });
    }
    if (event === "ready" || event === "reload" || event === "open_path") {
      return json(200, { action: "show", data: frame });
    }
    return json(200, { action: "ack", data: {} });
  }
  for (const name of ["app.js", "code.js", "codemirror.js", "viewer.css"]) {
    if (path.endsWith("/" + name)) {
      // THE PAGE'S OWN SHEET TOO (viewer.css, since 938ca78e 2026-11-09): `main` only scrolls under its rules,
      // so claim 3 (the scroll comes back) measured nothing on an unstyled page.
      const type = name.endsWith(".css")
        ? "text/css; charset=utf-8"
        : "text/javascript; charset=utf-8";
      return new Response(await Deno.readTextFile(PAGE + name), {
        headers: { "content-type": type },
      });
    }
  }
  // The page links `/assets/theme.css` since d696060c (2026-12-12); `/theme.css` was the old address.
  if (path === "/theme.css" || path === "/assets/theme.css") {
    // loombot serves its palette here; this rig is about what the page DOES, so an empty sheet will do and
    // the page's own Canvas fallbacks keep it readable.
    return new Response("", { headers: { "content-type": "text/css" } });
  }
  if (/\/session\/[^/]+\/app\/[^/]+\/?$/.test(path)) {
    return new Response(await Deno.readTextFile(PAGE + "index.html"), {
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }
  return new Response("no such file in this rig", { status: 404 });
});
const origin = "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port;
const app = (session: string, v: string) => origin + "/session/" + session + "/app/viewer/?v=" + v;
const KEY = "app:w1:viewer:read";

const claims: { claim: string; ok: boolean; saw: unknown; want: unknown }[] = [];
function check(claim: string, saw: unknown, want: unknown): void {
  claims.push({ claim, ok: JSON.stringify(saw) === JSON.stringify(want), saw, want });
}

/** WHAT IS ON THE PAGE, asked of the page itself: the header, the editor, its two lines, and its store. */
function lookJs(key: string) {
  return `(() => {
    const kept = JSON.parse(localStorage.getItem(${JSON.stringify(key)}) || "null");
    return {
      title: document.getElementById("title").textContent,
      path: document.getElementById("path").textContent,
      crumbOn: document.getElementById("crumb").classList.contains("on"),
      crumb: [...document.getElementById("crumb").children].map((c) => c.textContent).join(""),
      status: document.getElementById("status").textContent,
      rendered: document.getElementById("view").innerHTML.length,
      editor: document.getElementById("editor").textContent,
      stale: document.getElementById("view").textContent,
      // THE FILE'S TEXT ON SCREEN. A markdown file in view mode is its RENDERING: its editor does not exist
      // until Edit is pressed (card t20261028-022447-aa96, src/app.js editor()), so #editor is empty
      // on every paint of this file and "the text is there" is read off #view. (NO BACKTICKS: a template.)
      hasText: document.getElementById("view").textContent.includes("Paragraph 7"),
      editing: document.body.classList.contains("editing"),
      keys: Object.keys(localStorage).filter((k) => k.indexOf("app:") === 0).sort(),
      kept: kept && kept.frame ? kept.frame.display : (kept && kept.stale ? "stale:" + kept.display : null),
      keptScroll: kept && typeof kept.scroll === "number" ? kept.scroll : null,
    };
  })()`;
}

const chrome = await launchChrome({ width: 700, height: 480 });
/** A REAL PRESS at an element's centre (CDP mouse events), never `el.click()`. */
async function pressId(id: string): Promise<void> {
  const c = await evaluate<{ x: number; y: number } | null>(
    chrome,
    `(() => { const e = document.getElementById(${JSON.stringify(id)}); if (!e) return null;
      const r = e.getBoundingClientRect(); return r.width > 0 ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null; })()`,
  );
  if (!c) throw new Error("nothing on screen to press: #" + id);
  await press(chrome, c.x, c.y);
}
/** A ROW OF THE PAGE'S MENU: the native `<details>` opened as its summary would, then the row pressed. */
async function pressMenuRow(id: string): Promise<void> {
  await evaluate(chrome, `document.getElementById("menu").open = true`);
  await new Promise((r) => setTimeout(r, 300));
  await pressId(id);
}
let crashed = "";
try {
  // ── 1. THE FILE, READ ─────────────────────────────────────────────────────────────────────────────
  await navigate(chrome, app("w1", "1"));
  await until(chrome, `document.getElementById("view").innerHTML.length > 1000`, {
    what: "the file read from the app and rendered",
  });
  // THE RECORD IS WRITTEN WHEN THE DRAW HAS LANDED (src/app.js keepRead), which can be a tick after the
  // rendering is in the DOM: give it up to 3 s, then judge — a record that never comes still fails below.
  await until(chrome, `localStorage.getItem(${JSON.stringify(KEY)}) !== null`, {
    what: "the read kept",
    timeoutMs: 3000,
  }).catch(() => false);
  const read = await evaluate<Record<string, unknown>>(chrome, lookJs(KEY));
  check("1. the app answered and the file is drawn", [read.title, Number(read.rendered) > 1000], [
    "kept.md",
    true,
  ]);
  check("1. and the read is KEPT, under one key for this app and session", read.keys, [KEY]);
  check("1. the kept read is the file", read.kept, "docs/kept.md");

  // ── 1b. THE READER'S OWN ACT, which the panel survives: how far down they were ────────────────────
  await evaluate(chrome, `document.querySelector("main").scrollTop = 120`);
  // THE SCROLL WRITE IS DEBOUNCED to 300 ms, so the wait is what makes the kept record the truth.
  await new Promise((r) => setTimeout(r, 700));
  const viewed = await evaluate<{ scroll: number | null }>(
    chrome,
    `JSON.parse(localStorage.getItem(${JSON.stringify(KEY)}) || "null")`,
  );
  check("1b. where the page was scrolled to is in the record", viewed.scroll, 120);

  // ── 2. THE VERSION BUMP, WITH THE APP HOLDING THE REQUEST ─────────────────────────────────────────
  // A NEW DOCUMENT AT A NEW `?v=`, which is what the panel does after a re-registration, and the app does
  // not answer at all: anything on the screen below can only have come out of `localStorage`.
  mode = "hold";
  await navigate(chrome, app("w1", "2"));
  await until(
    chrome,
    `document.getElementById("view").textContent.includes("Paragraph 3")`,
    { what: "the last read painted with no answer possible" },
  );
  const bumped = await evaluate<Record<string, unknown>>(chrome, lookJs(KEY));
  check(
    "2. a reload with NO answer still has the file (mutant: a page that paints empty first)",
    [bumped.title, Number(bumped.rendered) > 1000],
    ["kept.md", true],
  );
  check("2. the file's text is on screen, from the record", bumped.hasText, true);
  check(
    "2. and the page says WHICH read it is",
    String(bumped.status).includes("the last read"),
    true,
  );
  check(
    "2. the request is still in flight: the app has answered nothing",
    String(bumped.status).includes("reading the file again"),
    true,
  );
  check("2. the URL's ?v= is not part of the key", bumped.keys, [KEY]);

  // ── 2b. THE ANSWER ARRIVES: the same file, and nothing argues with it ─────────────────────────────
  mode = "answer";
  for (const go of held.splice(0)) go();
  await until(chrome, `document.querySelector("main").scrollTop === 120`, {
    what: "the read answered and the reader is back where they were",
  });
  const settled = await evaluate<Record<string, unknown>>(chrome, lookJs(KEY));
  check("2b. the same file, still drawn, at the reader's place", [
    settled.title,
    settled.keptScroll,
  ], ["kept.md", 120]);

  // ── 3. THE READ THAT FAILS, AND THE SCREEN IT DOES NOT EMPTY ──────────────────────────────────────
  // A page learns of a failure when it ASKS, so the app is gone and the panel's own "something changed" —
  // the one document event the injected line turns a push into — is what fires the read.
  mode = "gone";
  await evaluate(
    chrome,
    `document.dispatchEvent(new CustomEvent("loom/app-changed", { detail: {} }))`,
  );
  await until(chrome, `document.getElementById("status").textContent.includes("not answering")`, {
    what: "the failed read said so",
  });
  const failed = await evaluate<Record<string, unknown>>(chrome, lookJs(KEY));
  check(
    "4. the failure is in words, with loombot's reason",
    String(failed.status).includes("no player is connected to this app"),
    true,
  );
  check(
    "4. and it says the file on screen is the last one read",
    String(failed.status).includes("the file on screen is the last one read"),
    true,
  );
  check(
    "4. the file is STILL THERE (mutant: a failure that clears the screen)",
    [failed.title, failed.hasText],
    ["kept.md", true],
  );
  check("4. a failed read did not overwrite the kept one", failed.keptScroll, 120);

  // ── 4b. RELOADED AGAIN, STILL FAILING: THE OLD READ FIRST, THE FAILURE BESIDE IT ──────────────────
  await navigate(chrome, app("w1", "3"));
  await until(
    chrome,
    `document.getElementById("status").textContent.includes("not answering") ||
     document.getElementById("status").textContent.includes("reading the file again")`,
    { what: "the fresh document painted the old read" },
  );
  await until(chrome, `document.getElementById("view").textContent.includes("Paragraph 3")`, {
    what: "the old read's text, with no answer possible",
  });
  const again = await evaluate<Record<string, unknown>>(chrome, lookJs(KEY));
  check("4b. a reload paints the old read first", [again.title, Number(again.rendered) > 1000], [
    "kept.md",
    true,
  ]);
  check(
    "4b. and the failure line is beside the file, not instead of it",
    String(again.status).includes("not answering"),
    true,
  );
  await Deno.mkdir(evidence, { recursive: true });
  await screenshot(chrome, evidence + "/viewer-after-a-bump-with-the-app-gone.png");
  // **THE EDITOR'S TEXT CAME FROM THE RECORD TOO** — restated 2026-12-17. This was read off `#editor` on
  // the paint, and a markdown file has had NO editor until Edit since card t20261028-022447-aa96 (the blank
  // editor a phone showed: CodeMirror is created only where its box is visible). The same claim now is a
  // real press of the menu's Edit on a fresh document painted from the record while the app is GONE (here,
  // after 4b: done at 2 it would move the scroll 2b/3 measure): the editor that comes into being holds the
  // kept text, so the record carried the bytes and not only the rendering.
  await pressMenuRow("edit");
  await until(chrome, `document.getElementById("editor").textContent.includes("Paragraph 7")`, {
    what: "Edit pressed on the kept read, with the app gone: the editor holds the kept text",
  });
  const editing = await evaluate<Record<string, unknown>>(chrome, lookJs(KEY));
  check("4c. Edit on the kept read: the editor holds the record's text, with the app gone", [
    editing.editing,
    String(editing.editor).includes("Paragraph 7"),
    mode,
  ], [true, true, "gone"]);
  await pressId("cancel");
  await until(chrome, `!document.body.classList.contains("editing")`, {
    what: "Cancel back to the view",
  });

  // ── 5. ANOTHER SESSION IN THE SAME BROWSER PAINTS NOTHING ─────────────────────────────────────────
  mode = "hold";
  await navigate(chrome, app("w2", "1"));
  await new Promise((r) => setTimeout(r, 1200)); // the paint window: nothing should come out of storage
  const other = await evaluate<Record<string, unknown>>(chrome, lookJs(KEY));
  check("5. another session's page paints none of the first session's file", [
    other.title,
    other.editor,
    other.hasText,
  ], ["", "", false]);
  check(
    "5. it says it is connecting, not that a read is on screen",
    String(other.status).includes("connecting to the viewer's server"),
    true,
  );
  check("5. the first session's kept read is untouched and still the only one", other.keys, [KEY]);
  mode = "answer";
  for (const go of held.splice(0)) go();
  await until(chrome, `document.getElementById("title").textContent === "kept.md"`, {
    what: "the second session's own read answered",
  });

  // ── 6. A READ PAST THE CEILING: THE PATH AND THE FACTS, AND THE SENTENCE ──────────────────────────
  frame = bigFrame();
  await navigate(chrome, app("w3", "1"));
  await until(chrome, `document.getElementById("title").textContent === "big.ts"`, {
    what: "the big file read and drawn",
  });
  const bigKept = await evaluate<Record<string, unknown>>(
    chrome,
    `JSON.parse(localStorage.getItem("app:w3:viewer:read") || "null")`,
  );
  check("6. the record past the ceiling is the STALE note, not the bytes", bigKept.stale, true);
  check("6. nothing of the bytes is in it", bigKept.text, undefined);
  mode = "hold";
  await navigate(chrome, app("w3", "2"));
  await until(chrome, `document.getElementById("view").textContent.includes("too big to keep")`, {
    what: "the stale paint, with no answer possible",
  });
  const stale = await evaluate<Record<string, unknown>>(chrome, lookJs("app:w3:viewer:read"));
  check(
    "6. a reload paints the header of the file that was on show",
    // THE PATH SPAN IS EMPTY because the chain says where this is (`header`'s rule since 2026-10-27).
    [stale.title, stale.path],
    ["big.ts", ""],
  );
  // THE WAY OUT IS NOT EMPTIED BY A READ THAT KEPT NO BYTES (2026-10-29): the crumb came out of the record.
  check("6. and the CRUMB is drawn with it, from the record alone", [stale.crumbOn, stale.crumb], [
    true,
    "src",
  ]);
  check("6. no editor, because there are no bytes", stale.editor, "");
  check(
    "6. and the page says why",
    String(stale.stale).includes("its bytes were too big to keep across this reload"),
    true,
  );
  // AND THE READ IT ASKS FOR ANYWAY IS WHAT FILLS THE SCREEN.
  mode = "answer";
  frame = mdFrame("h1");
  for (const go of held.splice(0)) go();
  await until(chrome, `document.getElementById("view").textContent.includes("Paragraph 3")`, {
    what: "the read that follows the stale note",
  });
  // As at 1: the record lands a tick after the draw — up to 3 s, then judged.
  await until(
    chrome,
    `(JSON.parse(localStorage.getItem("app:w3:viewer:read") || "null") || {}).frame !== undefined`,
    { what: "the answered read kept over the stale note", timeoutMs: 3000 },
  ).catch(() => false);
  const filled = await evaluate<Record<string, unknown>>(chrome, lookJs("app:w3:viewer:read"));
  check(
    "6. the read that answered replaced the note with the file",
    [filled.kept, filled.hasText],
    [
      "docs/kept.md",
      true,
    ],
  );
} catch (e) {
  // ONE LINE, NOT A STACK: the claims judged so far are reported below, and the rig fails.
  crashed = e instanceof Error ? e.message : String(e);
} finally {
  for (const go of held.splice(0)) go();
  await chrome.stop();
  await chrome.removeProfile();
  await server.shutdown();
}

const bad = claims.filter((c) => !c.ok);
await Deno.mkdir(evidence, { recursive: true });
await Deno.writeTextFile(
  evidence + "/report.json",
  JSON.stringify({ at: new Date().toISOString(), origin, claims }, null, 2) + "\n",
);
for (const c of claims) {
  console.log(
    (c.ok ? "ok   " : "FAIL ") + c.claim +
      (c.ok
        ? ""
        : "\n       saw " + JSON.stringify(c.saw) + "\n       want " + JSON.stringify(c.want)),
  );
}
if (crashed) console.log("FAILED: the rig did not reach all its claims: " + crashed);
console.log(
  bad.length === 0 && !crashed
    ? "ALL CLAIMS HOLD (" + claims.length + ")"
    : bad.length + " CLAIM(S) FALSE of " + claims.length +
      (crashed ? ", and the run stopped short" : ""),
);
// AN EXPLICIT EXIT EITHER WAY: with every claim judged and the browser stopped, something under cdp.ts keeps
// the event loop alive for ~60 s (measured 2026-12-17: a 6 s run took 65 s to exit).
Deno.exit(bad.length > 0 || crashed ? 1 : 0);
