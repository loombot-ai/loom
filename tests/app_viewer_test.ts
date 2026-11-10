/**
 * THE FILE VIEWER APP, MOUNTED — the test `loom/library/file-viewer/` shipped without.
 *
 * The app was committed with its own report saying "the app has never been mounted against a real
 * loombot": `render.ts` had been checked by hand in a repl and nothing else had been exercised at all. So
 * this file is not a unit test of the renderer (that would re-check the one thing that WAS checked) — it
 * is the app standing in its real place: a real `serveRegistry`, a session opened THROUGH the registry so
 * its bridge carries loombot's app layer, the server started the way an agent starts it, and the bytes read
 * back over HTTP from the route a browser would use.
 *
 * **The "browser" here is ONE `fetch`, not Chrome** — the same fiction `tests/app_e2e_test.ts` names in its
 * own header ("the browser, with no browser"), and since 2026-10-24 it is also the page's whole transport
 * (card t20261024-022904-fb60): the page POSTs `{event, data}` to `__event` under its own address and the
 * ANSWER is the frame it draws, so what this file reads is exactly what a page reads. What that buys is
 * every byte the page would draw from: the `show` frame a fresh page gets for `ready` (a text file's text,
 * hash and — for markdown — its rendering), `doc.pdf`, and the page's own assets. What it cannot see is
 * pixels, so where a claim is about what the human READS (the truncation banner), it is asserted as the
 * frame carrying the sentence AND the served page holding the line that prints it — stated at that
 * assertion rather than hidden. The EDIT half (saves, conflicts, the modes) is
 * `tests/app_viewer_edit_test.ts`; pixels are the real-Chrome probe.
 *
 * ONE CLAIM PER TEST, and the order is the order a human would notice a fault in:
 *
 *   1. markdown RENDERS, and raw HTML in the file arrives escaped — the security half, asserted directly
 *   2. source arrives as its exact TEXT and hash, editable, with CodeMirror served beside it
 *   3. a SECOND show redraws the open page on the same socket — a RENAME, so the version stays — and
 *      nobody is woken
 *   4. a PDF arrives byte-identical, typed application/pdf, in a registration WITHOUT the bundle
 *   5. what IS still a refusal refuses completely, and the page keeps exactly what it had
 *   6. a file it cannot display answers a DOWNLOAD frame, and the route hands over its bytes
 *   7. the page's COLOURS are loombot's, linked from /theme.css, with no palette of its own
 *   8. the PDF element is an <iframe>, the panel says when it cannot render, and no CodeMirror loads
 *
 * WHAT THIS CAUGHT, once. The server counted a file's lines as `text.split("\n").length`, one MORE than
 * the file has whenever it ends in a newline; claim 2 pins the count (`files.ts` `lineCount` now).
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { Registry } from "../loombot/registry.ts";
import { THEME_CSS, THEME_VARS } from "../shared/theme.ts";
import { serveRegistry } from "../loombot/serve.ts";
import { PAGE } from "../loombot/web.ts";
import { SESSION_SRC } from "./page_script.ts";
import type { Session } from "../loom/session.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import type { AgentWorker } from "../loom/worker/agent.ts";
import { AUTH, authedFetch } from "./authed.ts";
import { rulesIn } from "./css_rules.ts";
import { ownCss } from "./page_css.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/**
 * **THERE IS NO PAGE CREDENTIAL ANY MORE** (card t20261024-022904-fb60), and this is where the function
 * that read one out of the served page used to be. A token was minted per registration to admit the page's
 * SOCKET; a page has no socket, its requests are same-origin and carry the session cookie like every other
 * request a browser makes, and loombot splices nothing into an app's bytes for one. The injection that is
 * left carries `loom/app-changed` and the panel's dismiss, and nothing a test could hand a socket.
 */

/** One fixed scope, because the session cookie's NAME carries a hash of it — `tests/authed.ts`. */
const SCOPE = "/app-viewer-test";
const APP = "viewer";
/** The SYSTEM library entry: its server is what the agent mounts, and the subject of this file. */
const LIB = fromFileUrl(new URL("../loom/library/file-viewer/", import.meta.url));
/** A FILE NAME LONGER THAN A TAB LABEL: loombot's cap is 64 characters (`apps.ts`, `MAX_APP_TITLE`),
 * and this is the task card that exposed it -- 2026-10-09 the viewer asked to register this name and the
 * registration was REFUSED, so the file would not open at all. */
const LONG_NAME = "t20261005-071959-2715-user-management-and-login-three-jobs-and-none-of.md";
/** What the label must be: head, an ellipsis, tail, exactly at the cap. */
const LONG_TITLE = "t20261005-071959-2715-user-manag…login-three-jobs-and-none-of.md";

const VIEWER_MCP = join(LIB, "viewer_mcp.ts");

const enc = new TextEncoder();

// deno-lint-ignore no-explicit-any
type Frame = Record<string, any>;
// deno-lint-ignore no-explicit-any
type Step = Record<string, any>;
/** One scripted turn that runs repl code — the agent's own verb surface, reached the only way it is. */
const js = (code: string): Step => ({ tool: "repl_run", args: { code } });

/** Poll to a deadline. BOUNDED always: a refused upgrade looks exactly like a slow one. */
async function until(
  what: string,
  pred: () => boolean | Promise<boolean>,
  detail: () => string | Promise<string>,
  ms = 25_000,
): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await pred()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("timed out waiting for " + what + "\n" + await detail());
}

// ── the fixtures, which are the files a human would ask for ──────────────────────────────────────────

/** Markdown with an h1, a list, a table, a fence — and RAW HTML, which is claim 1's second half. */
const HELLO_MD = [
  "# Hello, viewer",
  "",
  "A paragraph, and then a line of raw HTML straight out of the file:",
  "",
  "<script>alert(1)</script>",
  "",
  "- one item",
  "- another item",
  "",
  "| kind | shown as |",
  "| ---- | -------- |",
  "| md   | headings |",
  "",
  "```ts",
  "const fenced = 1; // highlighted as its own language",
  "```",
].join("\n") + "\n";

/**
 * SIX lines and a trailing newline, which is what an ordinary file looks like — and the reason claim 2
 * pins the gutter to 1..6 rather than to whatever the descriptor happens to say.
 */
const TINY_TS = [
  "// a comment, so tok-com has something to be",
  'const greeting = "hello";',
  "",
  "export function tiny(): string {",
  "  return greeting;",
  "}",
].join("\n") + "\n";
const TINY_LINES = 6;

/** Lines of `logs/big.txt`. 50k x ~55 B is ~2.7 MiB, past the 2 MiB a text file is carried (and edited) up to. */
const BIG_LINES = 50_000;
/** 12 bytes with a NUL in them: a zip's magic, then nothing any text reader may decode. */
const BLOB_ZIP = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00, 1, 2, 3, 4, 5, 6]);

/**
 * ~290 bytes that start `%PDF-`, ending in three bytes no text pipeline carries by accident: a NUL, a
 * lone 0xFF and a 0x80. Claim 4 compares the served bytes to these, so the comparison is about the
 * base64 round trip through the registration and not about ASCII surviving.
 */
const ONE_PDF: Uint8Array = (() => {
  const text = [
    "%PDF-1.4",
    "% a fixture, not a document: the bytes only have to come back exactly as they went in",
    "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj",
    "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj",
    "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj",
    "trailer<</Root 1 0 R>>",
    "%%EOF",
  ].join("\n") + "\n";
  const body = enc.encode(text);
  const out = new Uint8Array(body.length + 3);
  out.set(body, 0);
  out.set(new Uint8Array([0x00, 0xff, 0x80]), body.length);
  return out;
})();

/** 3 MiB, which is over BOTH the app's own budget and loombot's 2 MiB registration cap. */
function hugePdf(): Uint8Array {
  const bytes = new Uint8Array(3 * 1024 * 1024).fill(0x20);
  bytes.set(enc.encode("%PDF-1.7\n"), 0);
  return bytes;
}

/** Everything the six claims need, written before the session opens — turn 1 is already running. */
async function fixtures(dir: string, above: string): Promise<void> {
  for (const sub of ["docs", "loom", "logs"]) {
    await Deno.mkdir(join(dir, sub), { recursive: true });
  }
  await Deno.writeTextFile(join(dir, "docs", "hello.md"), HELLO_MD);
  await Deno.writeTextFile(join(dir, "loom", "tiny.ts"), TINY_TS);
  await Deno.writeFile(join(dir, "docs", "one.pdf"), ONE_PDF);
  await Deno.writeFile(join(dir, "huge.pdf"), hugePdf());
  const big: string[] = [];
  for (let i = 1; i <= BIG_LINES; i++) {
    big.push("line " + i + ": the quick brown fox jumps over the lazy dog");
  }
  await Deno.writeTextFile(join(dir, "logs", "big.txt"), big.join("\n") + "\n");
  // AN UNKNOWN KIND (claim 6): a name nothing renders, and bytes no text reader may decode — a NUL in the
  // first 8 KiB is what `readForShow` refuses to call text, and the card's answer is the download frame.
  await Deno.writeFile(join(dir, "logs", "blob.zip"), BLOB_ZIP);
  await Deno.writeTextFile(join(dir, "docs", LONG_NAME), "# a long name\n");
  // ABOVE the workspace: the one fixture that must NOT be showable, and the page never learns it exists.
  await Deno.writeTextFile(join(above, "outside.md"), "# not in the workspace\n");
}

// ── the rig: loombot, a workspace, and a session whose turns are scripted ───────────────────────────────

/**
 * A PAGE, with no browser and no socket: `ask` is the `fetch` its own `app.js` makes, and what comes back
 * is the frame it draws. Every claim below is stated as the answer to a request, which is what a page now
 * has instead of a stream of frames it had to sort through.
 */
interface Browser {
  ask(event: string, data?: Record<string, unknown>): Promise<Frame>;
}

interface Tab {
  name: string;
  id: string;
  player: boolean;
  viewers: number;
  version?: number;
  /** loombot's count of how many times this app asked to be put in front of the human. */
  reveal?: number;
}

/**
 * The `show` frame — the one descriptor the page draws from, and this test's main witness. A text file's
 * TEXT travels in it (the registration is the page alone); a PDF names its asset.
 */
interface Current {
  version: number;
  kind: string;
  /** The realpath, which is the only path a save may name. */
  path: string;
  /** Workspace-relative, which is what a human recognises. */
  display: string;
  asset: string;
  mime: string;
  bytes: number;
  lines: number;
  text: string;
  hash: string;
  html?: string;
  editable: boolean;
  noEdit: string;
  /**
   * **A FILE THIS VIEWER CANNOT RENDER** (card t20261028-002834-882a): `show` always answers a frame, and
   * this is the one that replaces the old refusals and the truncation banner. `note` is the sentence the
   * page prints verbatim; `download` is the TOKEN, name, size and chunk size its bytes are asked for with.
   */
  downloadable?: boolean;
  note?: string;
  download?: { token: string; name: string; bytes: number; chunk: number };
}

interface Rig {
  id: string;
  host: string;
  /** The workspace, which is the viewer's `--root` and the agent's workdir. */
  dir: string;
  /** The temp root ABOVE the workspace, holding the one file no page may be shown. */
  above: string;
  session: Session;
  root: AgentWorker;
  /** `GET /a/<id>/app/viewer/<file>`, the route a browser uses — `""` is the page shell. */
  asset(file?: string): Promise<Response>;
  /** The descriptor, as a FRESH page gets it: a browser that sends `ready`. */
  current(): Promise<Current>;
  tabs(): Promise<Record<string, Tab>>;
  browser(): Browser;
  said(text: string): Promise<void>;
  saw(): string;
  tail(): string;
  /** Every MCP push that reached the agent — what "the agent was woken" MEANS. */
  pushes(): string[];
  /**
   * What the TOOLS answered, and nothing else.
   *
   * `saw()` includes the assistant's own tool-call arguments, so the repl code that spells "SHOW-NO"
   * counts as an occurrence of it — which is how the first version of claim 5 read five refusals out of
   * three. A claim about what the agent was TOLD belongs on the tool messages alone.
   */
  results(): string;
  /** The viewer's own log, which is the only place its refusals and registrations are narrated. */
  log(): Promise<string>;
}

/**
 * Everything real but the model, stood up once per claim.
 *
 * THE SESSION IS OPENED THROUGH THE REGISTRY, which is the only path that installs loombot's app layer on
 * its bridge: built by hand with `Session.open` the mount below dies with `NO_APP_LAYER`, because there is
 * nobody to register with (`tests/app_register_test.ts` asserts that refusal). `addDirs` carries the
 * library entry so the agent's repl may reach the server it is asked to start, and `rolloutTtlSec` keeps
 * the root PARKED between steps instead of ending the run while the app MCP still holds the only copy of
 * the rendered bytes.
 */
async function withRig(
  script: (c: { dir: string; above: string; id: string; host: string }) => Step[],
  fn: (r: Rig) => Promise<void>,
): Promise<void> {
  const above = await scratchDir("loom-app-viewer-");
  const home = join(above, "home");
  await Deno.mkdir(home, { recursive: true });
  const dir = join(above, "workspace");
  await Deno.mkdir(dir, { recursive: true });
  await fixtures(dir, above);
  const scriptFile = join(above, "script.json");
  const registry = new Registry({
    home,
    sessionOptions: () => ({
      maxContext: DEFAULT_MAX_CONTEXT,
      workdir: "",
      provider: "scripted:" + scriptFile,
      task: "put files on the page with the viewer app",
      mode: "interactive" as const,
      addDirs: [LIB],
      rolloutTtlSec: 180,
    }),
  });
  const reg = registry.create(dir);
  if (!reg.ok) throw new Error(reg.reason);
  const id = reg.sess.id;
  const server = serveRegistry(registry, 0, { ...AUTH, scope: SCOPE });
  const port = (server.addr as Deno.NetAddr).port;
  const host = "127.0.0.1:" + port;
  await Deno.writeTextFile(scriptFile, JSON.stringify(script({ dir, above, id, host })));
  const session = await registry.open(id);
  const worker = session.rollout.root!;
  const opens: Browser[] = [];
  const r: Rig = {
    id,
    host,
    dir,
    above,
    session,
    root: worker,
    saw: () => worker.transcript.map((m) => JSON.stringify(m)).join("\n"),
    tail: () => worker.transcript.slice(-4).map((m) => JSON.stringify(m).slice(0, 900)).join("\n"),
    // NOT the tool results: the mount report carries `show`'s description, which names the save notice
    // (`notifications/app/saved`) it promises — a push is a message the agent did not ask for.
    pushes: () =>
      worker.transcript.filter((m) => (m as { role?: string }).role !== "tool")
        .map((m) => JSON.stringify(m)).filter((m) => m.includes("notifications/app/")),
    results: () =>
      worker.transcript.filter((m) => (m as { role?: string }).role === "tool")
        .map((m) => JSON.stringify((m as { content?: unknown }).content ?? "")).join("\n"),
    said: (text) =>
      until(
        "the agent to say " + text,
        // ASSISTANT messages only: the system prompt mentions mounted tools, so searching the whole
        // transcript for a word like "mounted" is a wait that is over before it starts.
        () =>
          worker.transcript.some((m) =>
            (m as { role?: string }).role === "assistant" &&
            JSON.stringify((m as { content?: unknown }).content ?? "").includes(text)
          ),
        () => r.tail(),
      ),
    asset: (file = "") =>
      authedFetch(
        "http://" + host + "/a/" + id + "/app/" + encodeURIComponent(APP) + "/" + file,
        SCOPE,
      ),
    current: async () => (await (await r.browser()).ask("ready")).data as Current,
    tabs: async () => {
      const res = await authedFetch("http://" + host + "/a/" + id + "/apps", SCOPE);
      const body = await res.json() as { apps: Tab[] };
      return Object.fromEntries(body.apps.map((a) => [a.id, a]));
    },
    log: async () =>
      await Deno.readTextFile(join(session.rollout.tmpDir, "loom-viewer-" + APP + ".log"))
        .catch((e) => "(no viewer log: " + e + ")"),
    browser: () => {
      // A PAGE IS ONE `fetch` NOW: `POST __event` under the app's own address, carried by the session
      // cookie every request from a browser carries. NO TOKEN, NO `?cred`, NO SOCKET — there is nothing
      // for a page to hold open and nothing for loombot to splice into its bytes to admit it.
      //
      // THE PAGE'S OWN NAME rides on every request (`data.page`, `viewer_mcp.ts` `dirtyPages` keys
      // unsaved-ness by it). One constant here, because this rig is one page.
      const base = "http://" + host + "/a/" + id + "/app/" + encodeURIComponent(APP);
      const b: Browser = {
        ask: async (event, data = {}) => {
          const res = await authedFetch(base + "/__event", SCOPE, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ event, data: { ...data, page: "pg-test" } }),
          });
          const body = await res.json();
          assert(
            res.status === 200,
            event + " was answered " + res.status + ": " + JSON.stringify(body),
          );
          return body as Frame;
        },
      };
      opens.push(b);
      return b;
    },
  };
  try {
    await fn(r);
  } finally {
    await registry.close(id).catch(() => {});
    await server.shutdown();
    await Deno.remove(above, { recursive: true }).catch(() => {});
  }
}

/**
 * The code the agent runs to MOUNT the viewer — the spelling its README.md carries, no more.
 *
 * `startWorker.mcp` refuses a command ending in `.ts`, so the command is `deno` and the server is an
 * argument. No port, no workspace id, no credential: the server learns all of that from the registration
 * it makes over the bridge.
 */
const mount = (dir: string): string =>
  [
    'const added = await startWorker.mcp("' + APP + '", "deno", [',
    '  "run", "-A", "' + VIEWER_MCP + '",',
    '  "--root", "' + dir + '",',
    "]);",
    "return added;",
  ].join("\n");

/**
 * The code the agent runs to SHOW files, one `show` per path, each result kept as text.
 *
 * A refusal comes back as an MCP `isError` result, which `loom/mcp.ts` turns into a thrown Error — so a
 * refusal would END the turn and its words are half of claim 5. Hence the catch: the turn carries on and
 * the transcript holds what the agent was told.
 */
const show = (...paths: string[]): string =>
  [
    "const said = [];",
    "for (const p of " + JSON.stringify(paths) + ") {",
    "  try {",
    '    said.push("SHOW-OK " + (await workers.' + APP + ".show({ path: p })).text);",
    "  } catch (e) {",
    '    said.push("SHOW-NO " + (e instanceof Error ? e.message : String(e)));',
    "  }",
    "}",
    'return said.join(" ||| ");',
  ].join("\n");

// ── 1. MARKDOWN ───────────────────────────────────────────────────────────────────────────────────────

Deno.test("app viewer: markdown arrives RENDERED, and raw HTML in the file arrives ESCAPED", async () => {
  await withRig(
    (c) => [
      js(mount(c.dir)),
      { final: "MOUNTED" },
      js(show("docs/hello.md")),
      { final: "SHOWN" },
    ],
    async (r) => {
      await r.said("MOUNTED");
      // ONE TOOL, read off the mount report — which is also the moment the agent is told what it takes.
      assert(
        r.tail().includes("workers." + APP) &&
          r.tail().includes(APP + ".show({ path, readonly?, line? })"),
        "the mount report must name the one tool and its argument: " + r.tail(),
      );
      let tabs = await r.tabs();
      await until(
        "the real route to admit the player",
        async () => (tabs = await r.tabs())[APP]?.player === true,
        () => JSON.stringify(tabs),
      );
      assertEquals(
        tabs[APP].player,
        true,
        "the app's own server is the one participant on its channel",
      );

      r.session.send("show me docs/hello.md");
      await r.said("SHOWN");
      const cur = await r.current();
      assertEquals(cur.kind, "markdown");
      assertEquals(
        cur.display,
        "docs/hello.md",
        "workspace-relative, which is what a human recognises",
      );
      assertEquals(cur.text, HELLO_MD, "the SOURCE travels too: it is what Edit opens");
      assertEquals([cur.editable, cur.noEdit], [true, ""], "a text file is editable by default");
      assertEquals(
        cur.downloadable,
        true,
        "a rendered document still offers the download (every file does)",
      );
      assert(
        cur.download && typeof cur.download.token === "string",
        "and a TOKEN is minted for it too — the bytes are asked for, not linked to",
      );
      const html = cur.html ?? "";
      // THE FILE ACTUALLY APPEARS, as markup and not as a fenced blob of source: a real h1, a real list,
      // a real table — and the fence as ESCAPED TEXT tagged with its language, for the page's CodeMirror
      // to colour (the same highlighter as source files and the edit mode; render.ts has none any more).
      // …and the heading carries the id that makes it an anchor, which is what a `[toc](#x)` jumps to.
      assertStringIncludes(html, '<h1 id="hello-viewer">Hello, viewer</h1>');
      assertStringIncludes(html, "<li>one item</li>");
      // THE WRAPPER TRAVELS WITH IT, asserted through the REAL `show` (card t20261108-043648-5961): a table
      // rendered into the panel without one ran past the panel's edge and nothing scrolled.
      assertStringIncludes(html, '<div class="tablewrap"><table class="md"><thead><tr>');
      assertStringIncludes(
        html,
        '<pre class="fence" data-lang="ts"><code>const fenced = 1; // highlighted as its own language</code></pre>',
      );
      assert(!html.includes("tok-"), "a server-side token class came back: " + html.slice(0, 400));

      // ── the security half of this claim, asserted DIRECTLY ──
      // A viewer renders files out of a repo into a page that holds the session cookie, so a `<script>`
      // in a document is a script in loombot's own origin. `render.ts` escapes raw HTML rather than passing
      // it through; both halves are asserted, because the escaped form appearing says nothing about
      // whether the live form appeared as well.
      assertStringIncludes(html, "&lt;script&gt;alert(1)&lt;/script&gt;");
      assert(
        !html.includes("<script"),
        "raw HTML from the file must NEVER reach the page as markup: " + html.slice(0, 600),
      );
      // MUTANT: make `escapeHtml` in render.ts return its argument — the two lines above are what fail.
    },
  );
});

// ── 2. CODE ───────────────────────────────────────────────────────────────────────────────────────────

Deno.test("app viewer: source arrives as its exact TEXT and hash, editable, with CodeMirror served beside it", async () => {
  await withRig(
    (c) => [
      js(mount(c.dir)),
      { final: "MOUNTED" },
      js(show("loom/tiny.ts")),
      { final: "SHOWN" },
    ],
    async (r) => {
      await r.said("MOUNTED");
      r.session.send("show me loom/tiny.ts");
      await r.said("SHOWN");
      const cur = await r.current();
      assertEquals([cur.kind, cur.display, cur.editable], ["code", "loom/tiny.ts", true]);
      // THE TEXT, byte for byte, and the hash a save must match — of the bytes ON DISK.
      assertEquals(cur.text, TINY_TS);
      const disk = await Deno.readFile(join(r.dir, "loom", "tiny.ts"));
      const hex = [...new Uint8Array(await crypto.subtle.digest("SHA-256", disk))]
        .map((b) => b.toString(16).padStart(2, "0")).join("");
      assertEquals(cur.hash, hex);
      // A FILE THAT ENDS IN A NEWLINE HAS N LINES, NOT N+1 — the count the page prints (this caught an
      // off-by-one once, when the server rendered the gutter; CodeMirror draws it now).
      assertEquals(cur.lines, TINY_LINES, "the count the page prints is the file's own line count");
      // HIGHLIGHTING IS THE PAGE'S: code.js and the vendored bundle are this app's own assets, served by
      // loombot as JavaScript (a module the page imports), not something fetched from anywhere else.
      for (const f of ["code.js", "codemirror.js"]) {
        const res = await r.asset(f);
        assertEquals(res.status, 200, f);
        assertStringIncludes(res.headers.get("content-type") ?? "", "javascript", f);
        await res.body?.cancel();
      }
    },
  );
});

// ── 3. A SECOND SHOW, AND NOTHING HERE WAKES THE AGENT ─────────────────────────────────────────────────

Deno.test("app viewer: a second show redraws the OPEN page, and NOTHING wakes the agent — not a show, not the last browser leaving", async () => {
  await withRig(
    (c) => [
      js(mount(c.dir)),
      { final: "MOUNTED" },
      js(show("docs/hello.md")),
      { final: "SHOWN-1" },
      js(show("loom/tiny.ts")),
      { final: "SHOWN-2" },
    ],
    async (r) => {
      await r.said("MOUNTED");
      // VERSION 1 IS THE BOOT REGISTRATION: the tab is there, empty, before any file has been named — so
      // the human clicking the tab first sees a page rather than a 404.
      let tabs = await r.tabs();
      await until(
        "the app to be registered and playing",
        async () => (tabs = await r.tabs())[APP]?.player === true,
        () => JSON.stringify(tabs),
      );
      assertEquals(tabs[APP].version, 1);
      // AND IT IS NOT A REVEAL. The boot registration is the tab appearing with an empty page, which nobody
      // asked to look at — so the count loombot keeps for "the human asked to see this" is still 0 and no open
      // panel moves (loombot/web.ts drawTabs, loom/worker/types.ts AppRegistration.reveal).
      assertEquals(tabs[APP].reveal, 0, "starting an app is not somebody asking to see a file");

      const b = await r.browser();
      // The page asks: `app.js` posts `ready` and the server answers with whatever is current.
      const one = await b.ask("ready");
      assertEquals(one.action, "show");
      assertEquals(one.data.version, 1);
      assertEquals(one.data.kind, "empty");

      r.session.send("show me docs/hello.md");
      await r.said("SHOWN-1");
      // A PUSH IS A RE-READ, and this is what that sentence means for a person: the agent shows a file,
      // the panel tells the page its app said something, and the page asks again — THIS is what it draws.
      const two = await b.ask("ready");
      assertEquals(two.data.display, "docs/hello.md");
      assertEquals(two.data.kind, "markdown");

      r.session.send("now show me loom/tiny.ts instead");
      await r.said("SHOWN-2");
      const three = await b.ask("ready");
      assertEquals(three.data.display, "loom/tiny.ts");
      assertEquals(three.data.kind, "code");
      assertEquals(
        three.data.text,
        TINY_TS,
        "the bytes behind the frame ARE the second file",
      );

      // TWO FILES ON ONE PAGE, and ONE VERSION. Nothing restarted: the app was never re-registered, so the
      // panel was never told to reload, and the same server is still the player. This is the claim the human
      // would notice first if it broke, because the symptom is a tab that goes blank and comes back.
      tabs = await r.tabs();
      // A TEXT FILE IS NOT IN THE REGISTRATION — it travels in the frame — so a show re-registers the SAME
      // bytes under a new title (`tiny.ts`), which loombot treats as a RENAME and keeps the version:
      // the open panel is relabelled, NOT reloaded, which is what lets an edit survive the next show.
      assertEquals(
        tabs[APP].version,
        1,
        "showing text re-registers as a rename: the version stays",
      );
      assertEquals((tabs[APP] as Tab & { title?: string }).title, "tiny.ts");
      // ONE REVEAL PER SHOW, through the real chain: the viewer sets the flag on the push, the bridge reads
      // it off the body, loombot adds it to this app's tally and the /apps projection carries it. Two shows,
      // two reveals, and the boot registration contributed none — which is what lets a page open itself for
      // a file somebody asked for without opening for every app that merely pushed new bytes.
      assertEquals(tabs[APP].reveal, 2, "show({path}) IS the human asking, and each one says so");
      assertEquals(tabs[APP].player, true, "the same server, still playing");
      assertEquals((await r.current()).display, "loom/tiny.ts");

      // A GRACE WINDOW, or this asserts an absence of TIME rather than an absence of pushes.
      await new Promise((res) => setTimeout(res, 500));
      assertEquals(
        r.pushes(),
        [],
        "showing a file is not a decision: no notifications/app/* may reach the agent — " +
          r.tail(),
      );
      assertEquals(r.session.busy, false, "with no turn left in flight");

      // ── AND NEITHER DOES A PAGE GOING AWAY (2026-09-24) ──
      //
      // This app asked to be told "nobody is looking" for one day, and Xiaohu killed it: "or the fileview
      // still notifies the agent when no-one is viewing? If so, why do we want the file viewer to notify?"
      // Zero browsers is a tab switch, a folded panel, a reload or a person walking away —
      // indistinguishable — and the notice cost its owner a turn whose most obvious action was to stop an
      // app somebody was reading. The notice itself is DELETED for every app (2026-10-20).
      //
      // **AND THE DEPARTURE IS NO LONGER A SIGNAL AT ALL** (card t20261024-022904-fb60). It used to be: a
      // page held a socket, so the last one closing was an event loombot could see, and it closed the player
      // with a reason the app read (`channel.ts` set `watching` false and dialled straight back in). A page
      // has no socket now, so there is nothing to close, nothing to report and NOTHING TO WAKE — which is
      // the whole of what this half of the test can still assert, and it is asserted rather than assumed.
      // WHAT CEASED WITH IT, by name: the `viewers` count on this projection, the "the last page left (no
      // viewers left)" log line, and `watching()` ever going back to false. Nothing replaced them.
      await new Promise((res) => setTimeout(res, 500));
      assertEquals(
        r.pushes(),
        [],
        "a page going away must not wake the agent: " + r.tail(),
      );
      // WHAT MUST STILL HAPPEN, because "do not wake my owner" is not "go away": a page that comes back —
      // a reload, a swapped-back tab — finds the file it left, and nothing had to restart for it.
      const again = await r.browser();
      const back = await again.ask("ready");
      assertEquals(back.data.version, 1, "the version it left");
      assertEquals(back.data.display, "loom/tiny.ts", "and the file it left");
      assertEquals(r.pushes(), [], "and the return is not a notification either");
    },
  );
});

// ── 4. PDF ────────────────────────────────────────────────────────────────────────────────────────────

Deno.test("app viewer: a PDF is carried byte-identical, and loombot's header now says application/pdf", async () => {
  await withRig(
    (c) => [
      js(mount(c.dir)),
      { final: "MOUNTED" },
      js(show("docs/one.pdf")),
      { final: "SHOWN" },
    ],
    async (r) => {
      await r.said("MOUNTED");
      r.session.send("show me docs/one.pdf");
      await r.said("SHOWN");
      const cur = await r.current();
      assertEquals(cur.kind, "pdf");
      assertEquals(cur.asset, "doc.pdf");
      assertEquals(cur.bytes, ONE_PDF.length);
      assertEquals(cur.lines, 0, "nothing here parses a PDF, so there are no lines to count");
      assertEquals([cur.editable, cur.text], [false, ""], "a PDF has no edit mode");
      // A PDF IS an asset, so its registration's bytes changed: loombot's version moved.
      assertEquals(cur.version, 2);
      // AND THE BUNDLE IS NOT IN IT: a PDF is registered in the page without CodeMirror, so the 735 KB
      // cannot be loaded for it even by accident — and the PDF gets that room under the 2 MiB cap.
      const cm = await r.asset("codemirror.js");
      assertEquals(cm.status, 404, "a PDF registration carries the CodeMirror bundle");
      await cm.body?.cancel();
      const app = await r.asset("app.js");
      assertEquals(app.status, 200, "positive control: the page itself is served");
      await app.body?.cancel();

      const res = await r.asset("doc.pdf");
      assertEquals(res.status, 200);
      const got = new Uint8Array(await res.arrayBuffer());
      // BYTE-IDENTICAL, through base64 into the registration and back out of the route. The fixture ends
      // in a NUL, a 0xFF and a 0x80 on purpose: a pipeline that went through a string decode somewhere
      // would mangle exactly those and pass everything else.
      assertEquals(got.length, ONE_PDF.length, "the same number of bytes");
      assertEquals(got, ONE_PDF, "and the same bytes");
      assertEquals(new TextDecoder().decode(got.subarray(0, 5)), "%PDF-", "still a PDF at byte 0");

      // ── THE AGREEMENT, WHICH USED TO BE A GAP ──
      // Both sides now say PDF. The app knows it from the file and says so in its descriptor; loombot types
      // an asset from its EXTENSION (`contentType` in `loombot/apps.ts`) and, since the commit that closed
      // this, has a `pdf` entry. Before it, the route answered `application/octet-stream` and Chrome
      // DOWNLOADED the file instead of rendering it, so `page/app.js` fetched the bytes and handed its
      // <embed> a `blob:` URL built from the type it already knew.
      //
      // These two assertions are why that workaround could be deleted safely, and they are what stops it
      // coming back: remove `pdf` from loombot's table and the header assertion fails HERE, naming the
      // cause, rather than showing up as a browser silently downloading a file six months from now.
      assertEquals(cur.mime, "application/pdf", "what the APP knows, in its own descriptor");
      assertEquals(
        res.headers.get("content-type"),
        "application/pdf",
        "what LOOMBOT says, from the extension — the two agree, so no blob: URL is needed",
      );
      // AND THE WORKAROUND IS GONE, asserted so it cannot creep back: the page points its <embed> at the
      // asset URL like everything else, with no fetch and no object URL to revoke.
      // **THE ONE `createObjectURL` IN THIS PAGE IS THE DOWNLOAD'S** (card t20261028-010039-c7a2): a save
      // really does turn bytes into a blob, and that is not the PDF workaround coming back — so the count is
      // pinned rather than the name, and the save is the function that owns it.
      // THE SOURCE, NOT THE SERVED BYTES (2026-11-09): the viewer's page is BUILT now - `deno task build` in
      // the app writes `assets/` from `src/` with esbuild, minified - so a string this file greps for
      // (`function handToBrowser(`, the assertion's own text) is not in the artifact, and its absence would
      // have read as a bug in the page. What loombot SERVES is still asserted from the registration: the
      // positive control below is `r.asset("app.js")` and it must answer 200.
      const pageJs = await Deno.readTextFile(join(LIB, "src", "app.js"));
      assertEquals(
        pageJs.split("URL.createObjectURL").length - 1,
        1,
        "exactly one object URL in the page, and it is the download's",
      );
      assertStringIncludes(pageJs, "function handToBrowser(", "the download's one save");
      assertStringIncludes(
        pageJs,
        'const src = d.asset + "?v=" + d.version;',
        "the <embed> loads the asset itself",
      );
    },
  );
});

// ── 5. REFUSALS ───────────────────────────────────────────────────────────────────────────────────────

Deno.test("app viewer: what it refuses it refuses COMPLETELY — the page keeps serving what it had", async () => {
  await withRig(
    (c) => [
      js(mount(c.dir)),
      { final: "MOUNTED" },
      js(show("docs/hello.md")),
      { final: "SHOWN" },
      // Both spellings of "outside": the ONE thing `show` still refuses (card t20261028-002834-882a — a
      // file it cannot render is a download frame now, not a refusal, and `huge.pdf` is claimed there).
      js(show(join(c.above, "outside.md"), "../outside.md")),
      { final: "REFUSED" },
    ],
    async (r) => {
      await r.said("MOUNTED");
      r.session.send("show me docs/hello.md");
      await r.said("SHOWN");
      const snap = (c: Current) => JSON.stringify([c.display, c.kind, c.text, c.hash, c.html]);
      const before = {
        version: (await r.tabs())[APP].version,
        title: (await r.tabs())[APP] as Tab & { title?: string },
        current: snap(await r.current()),
      };
      assertEquals(before.version, 1, "the boot registration, renamed by one show of a text file");

      r.session.send("now show the file just above the workspace, and then above it again");
      await r.said("REFUSED");
      const said = r.results();
      // ── the WORDS, because a refusal an agent cannot act on is a dead end ──
      // OUTSIDE THE WORKSPACE, both spellings: the absolute path and `../`. `Deno.realPath` on both sides
      // is what makes them the same answer, so the refusal must appear twice.
      assertEquals(
        said.split("is outside this viewer").length - 1,
        2,
        "an absolute path out of the tree and a `..` out of the tree are the SAME refusal: " +
          r.tail(),
      );
      assertStringIncludes(said, "may only show files from the workspace");
      assertEquals(
        said.split("refused:").length - 1,
        2,
        "two attempts, two refusals — and that is now the ONLY refusal `show` has: " + r.tail(),
      );

      // ── and NOTHING HALF-HAPPENED, which is the bug worth catching ──
      // A refusal that still re-registers leaves the human looking at a page that is not the file they
      // asked for and not the file they had. The version is loombot's count of registrations, so it moving
      // at all here means one happened.
      assertEquals(
        (await r.tabs())[APP].version,
        before.version,
        "a refusal registers NOTHING, so loombot's version must not move",
      );
      assertEquals(
        snap(await r.current()),
        before.current,
        "a fresh page gets exactly what it got before the refusals: the markdown is still on show",
      );
      assertEquals(((await r.tabs())[APP] as Tab & { title?: string }).title, before.title.title);
      const stray = await r.asset("doc.pdf");
      assertEquals(stray.status, 404, "and the PDF that was refused left no asset behind");
      await stray.body?.cancel();
      // MUTANT: in `viewer_mcp.ts`'s `catch (e)` for a Refused, register again before answering — the
      // words above all still pass and these four assertions fail.
    },
  );
});

// ── 6. A FILE THAT CANNOT BE DISPLAYED IS A DOWNLOAD ──────────────────────────────────────────────────

/**
 * **THE CARD'S SIMPLIFICATION, FROM BOTH ENDS** (card t20261028-002834-882a): `show` ALWAYS answers a frame,
 * so the three things that used to be decided here — a PDF past the app's registration budget, a text file
 * past the 2 MiB cap (and its truncation banner with it), a picture past it — are ONE answer, and what a
 * person gets is the BYTES. So this claim reads the FRAME — and the frame says where they are — because a
 * frame is JSON and a file's bytes are not, which is why the bytes are ASKED FOR rather than named in a URL.
 *
 * AND IT PINS THE DELETION, because the card asks for the gating to be DELETED rather than bypassed: a test
 * that only read the new answer would pass just as happily with the old branches still in place.
 * MUTANTS RUN AND RED AT ./: `readCurrent` throwing the `Undisplayable` on instead of answering the download
 * frame (the binary file then answers an `error` and this reads an empty frame) — and the one THIS card is
 * about, a frame carrying a loopback URL again, which fails the RELAYED chain test in
 * `app_viewer_edit_test.ts` with nothing saved: on a phone that address is the phone.
 * the assertions below name rather than describe.
 */
Deno.test("app viewer: a file it cannot display answers a DOWNLOAD frame — a token, no URL", async () => {
  await withRig(
    (c) => [
      js(mount(c.dir)),
      { final: "MOUNTED" },
      js(show("logs/big.txt")),
      { final: "ONE" },
      js(show("huge.pdf")),
      { final: "TWO" },
      js(show("logs/blob.zip", "docs/hello.md")),
      { final: "THREE" },
    ],
    async (r) => {
      await r.said("MOUNTED");
      const sentence = "file cannot be displayed. Click download to download.";

      // ── 1. A TEXT FILE PAST THE CAP: a frame with a sentence and a URL, and no text at all ──
      r.session.send("show me the big log");
      await r.said("ONE");
      const big = await r.current();
      assertEquals(
        big.kind,
        "download",
        "the kind says what the page may draw: " + JSON.stringify(big).slice(0, 300),
      );
      assertEquals(big.downloadable, true);
      assertEquals(
        big.note,
        sentence,
        "the sentence is the server's, and the page prints it verbatim",
      );
      assertEquals(
        big.text,
        "",
        "and NO text: nothing of a 2.7 MiB file travels in a frame now",
      );
      assertEquals(big.editable, false);
      const bigPath = join(r.dir, "logs", "big.txt");
      const bigSize = (await Deno.stat(bigPath)).size;
      assertEquals(big.bytes, bigSize, "the frame states the file's real size");
      assertStringIncludes(big.noEdit, "too big to render");
      assertStringIncludes(big.noEdit, "2.00 MiB");
      const dl = (big.download ?? {}) as Record<string, unknown>;
      assert(
        /^[0-9a-f]{32}$/.test(String(dl.token ?? "")),
        "a TOKEN, never a path: " + JSON.stringify(dl),
      );
      assertEquals(dl.name, "big.txt", "and the file's own name, which is what it is saved as");
      assertEquals(
        dl.chunk,
        512 * 1024,
        "and the size one answer may carry, so the page never has to guess one",
      );
      // **NOTHING ON THIS FRAME IS AN ADDRESS THE BROWSER RESOLVES ITSELF** (card t20261028-010039-c7a2):
      // the old shape was an absolute loopback URL, and on a phone "127.0.0.1" is the PHONE — which is the
      // defect this test now pins. The bytes are asked for at `__event` instead; the two tests that prove
      // they ARRIVE are in `app_viewer_edit_test.ts` (the chunk protocol against the real server, and the
      // chain one through a relay).
      assert(!("url" in dl), "no URL on the frame: " + JSON.stringify(dl));
      assert(
        !JSON.stringify(big).includes("127.0.0.1"),
        "and no loopback address anywhere on it: " + JSON.stringify(big).slice(0, 240),
      );
      // THE AGENT IS TOLD THE SAME SENTENCE in its own answer — otherwise it reports the file as shown.
      assertStringIncludes(r.results(), sentence);

      // ── 3. THE OLD PDF REFUSAL IS A FRAME TOO: past the registration budget, so past what can be drawn ──
      r.session.send("now huge.pdf");
      await r.said("TWO");
      const pdf = await r.current();
      assertEquals(pdf.display, "huge.pdf");
      assertEquals([pdf.kind, pdf.downloadable, pdf.note], ["download", true, sentence]);
      assertEquals(pdf.bytes, 3 * 1024 * 1024);
      assertStringIncludes(pdf.noEdit, "too big to render");
      assertEquals(pdf.download?.name, "huge.pdf", "the PDF is offered the same way, by token");
      assert(
        !("url" in (pdf.download ?? {})),
        "and with no URL for the reader's machine to resolve",
      );

      // ── 4. AN UNKNOWN KIND: not text (a NUL in the first 8 KiB), and neither a PDF nor a picture ──
      r.session.send("now the zip, then the markdown");
      await r.said("THREE");
      assert(!r.results().includes("SHOW-NO"), "the zip was NOT refused: " + r.results());
      // THE MARKDOWN WAS SHOWN AFTER IT, so the zip is read out of the ANSWER it produced: every kind of
      // file opens, and the one with no renderer says so and offers its bytes.
      assertEquals((await r.current()).display, "docs/hello.md");
      assertStringIncludes(r.results(), "download, 12 B");

      // ── 5. THE DELETION, read out of the two files that carried the gating ──
      const server = await Deno.readTextFile(join(LIB, "viewer_mcp.ts"));
      assert(!server.includes("cannot be truncated"), "the PDF refusal is GONE, not bypassed");
      assert(!server.includes("ofLines"), "and so is the truncation descriptor");
      const page = await Deno.readTextFile(join(LIB, "src", "app.js"));
      assert(!page.includes("d.truncated"), "and the page no longer prints a truncation banner");
      assertStringIncludes(page, 'notice.textContent = d.note || "";');
    },
  );
});

// ── 7. THE PALETTE ────────────────────────────────────────────────────────────────────────────────────

/**
 * An app must not GUESS the theme, and this is the claim that stops it.
 *
 * Xiaohu opened his first file on 2026-09-24 and got a DARK page inside a light loombot. Both surfaces
 * followed the system and they still disagreed, because a framed document does not see the system: Firefox
 * gives a nested document the EMBEDDER'S used colour scheme as its preference (Media Queries 5), and
 * loombot's panel declared itself dark-only in a stray line under its own "dark light". Measured in the
 * Firefox on this laptop, OS in light mode: panel light, frame dark, the app's own dark hex codes exactly.
 * Chromium does not propagate the preference at all, which is why reading the two stylesheets could not
 * reproduce it.
 *
 * So the fix is not a better guess, it is no guess: loombot publishes its variables at /theme.css and the app
 * LINKS them. What is asserted here is the property, not the pixels — that there is exactly one palette in
 * the system, that the route carrying it is reachable the way a page reaches it, and that the names the app
 * spends are the names loombot defines. The last one is the one that earns its keep: rename a variable in
 * shared/theme.ts and this fails, instead of every app quietly losing its colours.
 *
 * THE STANDALONE TAB is covered by construction rather than by a second test: the href is ABSOLUTE and the
 * route sits above the cookie guard, so the same one line works for a page loombot frames and a page a human
 * opens from the URL show() returned. Both are asserted below — no cookie, and with one.
 */
Deno.test("app viewer: the page wears loombot's palette, published once and linked, never guessed", async () => {
  await withRig(
    (c) => [
      js(mount(c.dir)),
      { final: "MOUNTED" },
    ],
    async (r) => {
      await r.said("MOUNTED");

      // ── what loombot SERVES as the app's page ──
      const page = await (await r.asset("")).text();
      assertStringIncludes(
        page,
        '<link rel="stylesheet" href="/theme.css"',
        "the one line that opts an app into loombot's palette",
      );
      assert(
        !page.includes("prefers-color-scheme"),
        "the app asks the browser nothing about the theme: that question is what got answered differently " +
          "inside the panel than outside it",
      );
      assertEquals(
        (page + "\n" + await (await r.asset("viewer.css")).text()).match(/#[0-9a-fA-F]{3,8}\b/g),
        null,
        "and neither the page nor its sheet holds a colour of its own — a second source of truth IS the bug",
      );

      // ── the route, reached the way the page reaches it: absolute, same origin, no credential ──
      const bare = await fetch("http://" + r.host + "/theme.css");
      assertEquals(bare.status, 200, "a stylesheet needed before first paint cannot 401");
      assertStringIncludes(bare.headers.get("content-type") ?? "", "text/css");
      assertEquals(
        await bare.text(),
        THEME_CSS,
        "what the route serves is the palette itself, not a copy of it",
      );
      const withCookie = await authedFetch("http://" + r.host + "/theme.css", SCOPE);
      assertEquals(withCookie.status, 200, "and a logged-in browser gets the same route");
      assertEquals(await withCookie.text(), THEME_CSS);

      // ── the NAMES the app spends are the names loombot defines ──
      // THE PAGE'S OWN RULES ARE THE SHEET IT LINKS (card t20261109-233649-9f35): the variables it spends are
      // in assets/viewer.css, not in the document, so what is read here is page + sheet — the two files a
      // browser is handed under the one address.
      const sheet = await (await r.asset("viewer.css")).text();
      const spent = page + "\n" + sheet;
      const used = [...new Set([...spent.matchAll(/var\((--[a-z0-9-]+)/g)].map((m) => m[1]))]
        .sort();
      assert(
        used.length >= 8,
        "this asserts a mapping, so it has to find one: " + JSON.stringify(used),
      );
      assertEquals(
        used.filter((v) => !THEME_VARS.includes(v)),
        [],
        "every variable the app uses is one loombot publishes (shared/theme.ts), so a rename there fails " +
          "HERE rather than un-theming every app: " + JSON.stringify(THEME_VARS),
      );

      // EVERY PUBLISHED NAME IS PUBLISHED TWICE — once in the dark default and once in the light
      // override. Without this line the mutation that matters most survives: renaming a variable in ONE of
      // loombot's two blocks leaves THEME_VARS (a union of both) unchanged, while every page that spends it
      // shows a dark colour in light mode. Measured — that mutant passed until this assertion existed.
      const cut = THEME_CSS.indexOf("@media");
      const names = (css: string) =>
        [...new Set([...css.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]))].sort();
      assertEquals(
        names(THEME_CSS.slice(0, cut)),
        names(THEME_CSS.slice(cut)),
        "the dark default and the light override define the same variables, so no name is themed in " +
          "one scheme only",
      );

      // ── and loombot's own three pages are built from the same string, none of them dark-only ──
      const panel = await (await authedFetch("http://" + r.host + "/a/" + r.id, SCOPE))
        .text();
      const home = await (await authedFetch("http://" + r.host + "/", SCOPE)).text();
      const door = await (await fetch("http://" + r.host + "/pairing")).text();
      // THE PANEL AND HOME CARRY IT IN THEIR LINKED STYLESHEET, MINIFIED: the palette is no longer a verbatim
      // run of text there, so what is asserted is what the palette IS - every name it publishes, defined.
      const sheetOf = async (html: string) =>
        await (await authedFetch(
          "http://" + r.host + /<link rel="stylesheet" href="([^"]+)"/.exec(html)![1],
          SCOPE,
        )).text();
      const shell = [await sheetOf(panel), await sheetOf(home)];
      assertEquals(shell[0], shell[1], "both pages link the same stylesheet");
      for (const name of THEME_VARS) {
        assertStringIncludes(shell[0], name + ":", "the shell sheet defines " + name);
      }
      for (
        const [what, html] of [["panel", shell[0]], ["home", shell[1]], ["door", door]]
      ) {
        if (what === "door") {
          assertStringIncludes(
            html,
            THEME_CSS,
            what + " inlines the published palette rather than carrying a copy",
          );
        }
        assertEquals(
          [...html.matchAll(/(?<!prefers-)color-scheme:\s*([^;}]+)/g)].map((m) => m[1].trim()),
          ["dark light"],
          what +
            ": one colour-scheme declaration, and it names BOTH schemes. A page that claims to be " +
            "dark-only tells Firefox to tell every frame inside it that dark is preferred, which is the " +
            "bug this file exists to keep fixed",
        );
      }
    },
  );
});

// ── 8. THE PDF ELEMENT, AND THE PANEL'S CAVEAT ────────────────────────────────────────────────────────

/**
 * A fake element: what `page/app.js` actually touches, and nothing more.
 *
 * `classes` is exposed as a Set so an assertion can read it, because "is the caveat showing" is a class
 * and not a string in the source. (The page's MODES are pinned against a fuller fake in
 * `tests/app_viewer_edit_test.ts`; this one only has to carry a PDF and the file after it.)
 */
interface FakeEl {
  classes: Set<string>;
  attrs: Record<string, string>;
  textContent: string;
  innerHTML: string;
  className: string;
  title: string;
  style: Record<string, string>;
  classList: {
    add: (c: string) => void;
    remove: (c: string) => void;
    toggle: (c: string, on?: boolean) => void;
    contains: (c: string) => boolean;
  };
  setAttribute: (k: string, v: string) => void;
  removeAttribute: (k: string) => void;
  getAttribute: (k: string) => string | null;
  /** The crumb's segments, and the headings a document's rendering carries. */
  children: FakeEl[];
  appendChild: (c: FakeEl) => void;
  /** THE MENU'S OWN STATE: the page disables a row it cannot act on, and a test reads that (`#back`). */
  disabled?: boolean;
  /** What the page wired to a press (`#back`'s row): assigned, never added as a listener. */
  onclick?: () => void;
  /** The listeners the page registered on this element (the crumb's delegated click). */
  listeners: Record<string, (e?: unknown) => void>;
  addEventListener: (name: string, fn: (e?: unknown) => void) => void;
}

function fakeEl(): FakeEl {
  const classes = new Set<string>();
  const el: FakeEl = {
    classes,
    attrs: {},
    textContent: "",
    innerHTML: "",
    className: "",
    title: "",
    style: {},
    classList: {
      add: (c) => void classes.add(c),
      remove: (c) => void classes.delete(c),
      toggle: (c, on) => void ((on ?? !classes.has(c)) ? classes.add(c) : classes.delete(c)),
      contains: (c) => classes.has(c),
    },
    setAttribute: (k, v) => void (el.attrs[k] = v),
    removeAttribute: (k) => void delete el.attrs[k],
    getAttribute: (k) => (k in el.attrs ? el.attrs[k] : null),
    children: [],
    appendChild: (c) => void el.children.push(c),
    listeners: {},
    addEventListener: (name: string, fn: (e?: unknown) => void) => void (el.listeners[name] = fn),
  };
  // `textContent = ""` IS HOW THE CRUMB AND THE LISTING ARE CLEARED before they are rebuilt, and in a DOM
  // that takes their children with it — so the fake does the same, or a redraw stacks two chains.
  let text = "";
  Object.defineProperty(el, "textContent", {
    get: () => text,
    set: (v: unknown) => {
      text = String(v);
      if (text === "") el.children.length = 0;
    },
  });
  return el;
}

/**
 * RUN the page's script against a fake DOM, hand it one `show` frame, and hand back what it drew.
 *
 * Every global `page/app.js` touches is a PARAMETER of a `new Function`, so a fake shadows each one —
 * `globalThis` included: shadowing it is what lets a test say "this page is inside a frame"
 * (`globalThis.self !== globalThis.top`) without a browser. The page's one dynamic import (of `code.js`,
 * and through it the CodeMirror bundle) is rewritten to a stub that COUNTS, and the rewrite is asserted.
 */
async function runPage(
  src: string,
  opts: {
    framed: boolean;
    href: string;
    cur: unknown;
    /**
     * WHAT THE NEXT `open_path` IS ANSWERED WITH — a frame, exactly as the app answers a click. Without it
     * a click is answered `ack`, which is what the claims that only read the CHROME want; with it a test
     * can walk the page (a crumb, then Back) and see what it draws.
     */
    answer?: (data: Record<string, unknown>) => unknown;
    /**
     * THE BROWSER STORAGE, for a test that needs TWO pages of the SAME browser: a reload is a new document
     * with the same storage (`localStorage`), and that is the difference the kept read lives on and the
     * Back stack must not (card t20261028-002834-882a). Omitted, the page gets a store that holds nothing.
     */
    store?: Map<string, string>;
  },
): Promise<{
  el: (id: string) => FakeEl;
  body: FakeEl;
  imports: () => number;
  /** EVERY event the page asked its app for, in order — `ready` at load, and nothing else in these tests. */
  asked: string[];
  /** A REAL CLICK, run through the page's own window listener — the handler is `addEventListener("click")`. */
  click: (e: Record<string, unknown>) => void;
  /** EVERY message the page posted to its PARENT, which is the panel when `framed` (see the link claim). */
  posted: Array<{ type?: string; url?: string }>;
  /** EVERY `open()` the page called, which is how a TOP-LEVEL page opens a url: the browser's own tab. */
  opened: string[];
}> {
  const els = new Map<string, FakeEl>();
  const el = (id: string): FakeEl => {
    const had = els.get(id);
    if (had) return had;
    const made = fakeEl();
    els.set(id, made);
    return made;
  };
  const body = fakeEl();
  const url = new URL(opts.href);
  const document = {
    getElementById: (id: string) => el(id),
    body,
    title: "",
    // THE PAGE HAS A RETRY LADDER OF ITS OWN and listens for `visibilitychange` and `loom/app-changed`, so a
    // fake document needs the listener surface a browser gives it. The timer is immediate here, which is why
    // a retry would land on the next line rather than after a second — and this rig's app always answers.
    hidden: false,
    addEventListener: () => {},
    // THE CRUMB AND THE LISTING BUILD THEIR SEGMENTS AND ROWS with `createElement` — the fake has to make
    // elements or a draw that carries a chain cannot run at all (card t20261028-002834-882a).
    createElement: () => fakeEl(),
  };
  const asked: string[] = [];
  /**
   * THE APP, as one request and one answer: `ready` is answered with the frame this test is about — which is
   * what a page DRAWS now that it has no socket to be pushed down — and anything else is taken and has
   * nothing to add.
   */
  // deno-lint-ignore no-unused-vars
  const fetchApp = (u: string, init?: { body?: string }) => {
    let event = "";
    try {
      event = String(JSON.parse(String(init && init.body)).event);
    } catch { /* the page builds the body; a malformed one is its own bug */ }
    asked.push(event);
    const data = (JSON.parse(String(init && init.body)).data ?? {}) as Record<string, unknown>;
    const answer = event === "open_path" && opts.answer ? opts.answer(data) : undefined;
    const frame = event === "ready"
      ? { action: "show", data: JSON.parse(JSON.stringify(opts.cur)) as unknown }
      : answer === undefined
      ? { action: "ack", data: {} }
      : { action: "show", data: JSON.parse(JSON.stringify(answer)) as unknown };
    return Promise.resolve({
      ok: true,
      status: 200,
      json: () => Promise.resolve(frame),
    } as unknown as Response);
  };
  let imports = 0;
  const stub = {
    createEditor: () => ({
      load() {},
      setEditable() {},
      text: () => "",
      goto() {},
      hasFocus: () => false,
    }),
    langName: () => "Markdown",
    highlightFences() {},
  };
  const imp = 'return import("./code.js");';
  assert(src.includes(imp), "app.js no longer imports code.js the way this rig rewrites");
  // THE PAGE'S WINDOW, with the two things a link needs and a fake DOM would otherwise not have: a parent to
  // post to (the panel, when `framed`), and `open` — the top-level page's own way to a tab. `self.parent`
  // and `self.open` are how app.js reaches them, so they hang off the object it is handed as `globalThis`.
  const posted: Array<{ type?: string; url?: string }> = [];
  const opened: string[] = [];
  const here: Record<string, unknown> = {};
  const parentWin = opts.framed
    ? { postMessage: (m: unknown) => void posted.push(m as never) }
    : here;
  here.parent = parentWin;
  here.open = (u: string) => (opened.push(u), null);
  const glob = {
    self: here,
    top: opts.framed ? {} : here,
    parent: parentWin,
    open: here.open,
    addEventListener: () => {},
  };
  /** The page's own window listeners, captured: `addEventListener` is a parameter of the Function below. */
  const winListeners: Record<string, (e?: unknown) => void> = {};
  new Function(
    "document",
    "location",
    "fetch",
    "globalThis",
    "addEventListener",
    "setTimeout",
    "clearTimeout",
    "loadStub",
    "localStorage",
    src.replace(imp, "return loadStub();"),
  )(
    document,
    { origin: url.origin, pathname: url.pathname, href: opts.href },
    fetchApp,
    glob,
    (name: string, fn: (e?: unknown) => void) => void (winListeners[name] = fn),
    (fn: () => void) => (fn(), 0),
    () => {},
    () => (imports++, Promise.resolve(stub)),
    // THE PAGE KEEPS ITS LAST READ in `localStorage` now (card t20261025-061113-3784), and Deno HAS a
    // real one — a rig without a stub would read a record a previous test left in it and paint that
    // instead of the frame this test is about, and write this test's frame into the machine's store.
    opts.store
      ? {
        getItem: (k: string) => opts.store?.get(k) ?? null,
        setItem: (k: string, v: string) => void opts.store?.set(k, v),
        removeItem: (k: string) => void opts.store?.delete(k),
      }
      : { getItem: () => null, setItem: () => {}, removeItem: () => {} },
  );
  for (let i = 0; i < 20; i++) await Promise.resolve();
  return {
    el,
    body,
    imports: () => imports,
    asked,
    click: (e) => winListeners.click?.(e),
    posted,
    opened,
  };
}

/**
 * LET THE PAGE FINISH WHAT A CLICK STARTED: `send` is fire-and-forget, and an answer runs `draw`, which
 * awaits the CodeMirror stub. Promise turns, not milliseconds — nothing here is on a timer (the page's
 * own retry ladder is stubbed immediate, and this rig's app always answers).
 */
async function settle(): Promise<void> {
  for (let i = 0; i < 60; i++) await Promise.resolve();
}

/** The descriptor the MCP registers for a PDF — claim 4 above asserts these exact fields off the wire. */
const PDF_CUR = {
  version: 3,
  kind: "pdf",
  path: "/w/docs/one.pdf",
  display: "docs/one.pdf",
  asset: "doc.pdf",
  mime: "application/pdf",
  bytes: 290,
  lines: 0,
  text: "",
  hash: "",
  editable: false,
  noEdit: "",
  truncated: null,
};

/**
 * WHY THIS TEST EXISTS: "it seems that, file viewer does not work for pdf files" (2026-09-24, in loombot's
 * PANEL). The bytes were right and the header was right — claim 4 above had already pinned both — and the
 * page still showed nothing, because loombot frames an app with
 *
 *     <iframe id="appframe" title="app" sandbox="allow-scripts allow-forms allow-same-origin">
 *
 * and a sandboxed browsing context has the SANDBOXED PLUGINS FLAG set, with no token in the HTML spec
 * that unsets it. Chrome's PDF viewer is a plugin (PDFium via MimeHandlerView), so the old `<embed>` drew
 * an empty box and logged `Failed to load '...' as a plugin, because the frame into which the plugin is
 * loading is sandboxed` — a console line no human reads, which is why the report quoted no error.
 *
 * MEASURED 2026-09-24, Chrome 153 and Firefox 152, this app's real bytes behind loombot's real frame markup
 * and the `application/pdf` header claim 4 pins:
 *
 *     element     Chrome in panel        Firefox in panel   either, standalone tab
 *     <embed>     empty box, no error    empty box          renders
 *     <iframe>    broken-document icon   RENDERS (pdf.js)   renders
 *
 * No browser is installed for CI, so the pixels are in the commit message. What is asserted here is the
 * page that was measured, the behaviour of its caveat, and the premise both rest on:
 *
 *   1. the PDF element is an <iframe> — the only element that renders in the panel in ANY browser
 *   2. FRAMED, the page says a PDF may not render and shows its own URL (no `?v=` on it) as TEXT and not
 *      a link: a press on an `href` in a frame navigates the FRAME, so a link to open in a tab is a dead
 *      control there
 *   3. IN A TAB the caveat stays off, because there the PDF renders
 *   4. THE PREMISE, read off loombot's own page: the app frame carries no sandbox (2026-11-06), so the page
 *      cannot lean on the browser to refuse a plugin — the <iframe> is the page's own choice, and the
 *      caveat is a statement about what a frame renders rather than about what a sandbox blocks. Change
 *      the element and this fails, which is the moment to re-measure rather than leave the page
 *      apologising for something that got fixed.
 */
Deno.test("app viewer: the PDF element is an <iframe>, and the panel says when it cannot render one", async () => {
  await withRig(
    (c) => [
      js(mount(c.dir)),
      { final: "MOUNTED" },
    ],
    async (r) => {
      await r.said("MOUNTED");
      const page = await (await r.asset("")).text();
      // THE SOURCE: `runPage` REWRITES the page's one dynamic import to a fake, so it needs the statement
      // as written (the same note is in `tests/app_viewer_edit_test.ts`).
      const pageJs = await Deno.readTextFile(join(LIB, "src", "app.js"));

      // ── 1. the element, in the markup loombot serves ──
      assertStringIncludes(
        page,
        '<iframe id="pdf"',
        "an <iframe>: in a sandboxed frame it is the only element a browser will render a PDF into",
      );
      assert(
        !/<embed[\s>]/.test(page) && !/<object[\s>]/.test(page),
        "and no PLUGIN element: <embed> and <object> are exactly what a sandboxed frame refuses, in both " +
          "browsers, with nothing on the page to say why",
      );
      assert(
        !/<a[\s>]/.test(page) && !/target\s*=/.test(page),
        "NOT A LINK anywhere: a press on an href inside a frame takes the FRAME away, so the control would " +
          "be a one-way trip — a URL to copy is the honest one",
      );

      // ── 2. the caveat, IN THE PANEL: the script is run, not grepped ──
      const framed = await runPage(pageJs, {
        framed: true,
        // The `?v=` is loombot's: `openApp` re-points the frame at the app whenever its version bumps.
        href: "http://127.0.0.1:7791/a/ws1/app/viewer/?v=3",
        cur: PDF_CUR,
      });
      assertEquals(
        framed.el("pdf").attrs.src,
        "doc.pdf?v=3",
        "the asset itself, whose header loombot types as application/pdf — no blob: URL",
      );
      assert(framed.el("pdf").classes.has("on"), "and the element is shown");
      assertEquals(
        framed.imports(),
        0,
        "a PDF imported code.js, and with it the CodeMirror bundle",
      );
      assert(
        framed.el("hint").classes.has("on"),
        "the caveat is ON in the panel: a blank box with nothing to read IS the bug being fixed",
      );
      assertStringIncludes(
        page,
        "A PDF may not render inside loom's panel",
        "and the sentence it shows is the page's own, in the markup",
      );
      // THE ELEMENTS THE SCRIPT REACHES FOR, asserted against the served markup and not against the fake
      // DOM above: `runPage` makes an element for any id asked for, so a #hint or #hinturl deleted from
      // the page would leave the behaviour assertions green and the real page throwing.
      assertStringIncludes(page, '<div id="hint">', "the element the caveat lives in");
      assertStringIncludes(
        page,
        '<code id="hinturl">',
        "and the one this page's URL is written into",
      );
      assert(
        /#hint\s*\{[^}]*display:\s*none/.test(await (await r.asset("viewer.css")).text()),
        "hidden until something turns it on, or every file would come with a PDF caveat",
      );
      assertEquals(
        framed.el("hinturl").textContent,
        "http://127.0.0.1:7791/a/ws1/app/viewer/",
        "with this page's URL to open in a tab, and WITHOUT loombot's ?v= on the end of it",
      );

      // ── 3. the same page in its own TAB: no caveat, because there it renders ──
      const tab = await runPage(pageJs, {
        framed: false,
        href: "http://127.0.0.1:7791/a/ws1/app/viewer/",
        cur: PDF_CUR,
      });
      assertEquals(tab.el("pdf").attrs.src, "doc.pdf?v=3", "the PDF still loads");
      assert(
        !tab.el("hint").classes.has("on"),
        "and the caveat stays off: in a tab both browsers render a PDF, so saying otherwise is noise",
      );

      // ── and the caveat is about the FILE, so a markdown file needs none: the same page, run again with a
      // different frame, which is what a re-read draws when the agent shows something else ──
      const then = await runPage(pageJs, {
        framed: true,
        href: "http://127.0.0.1:7791/a/ws1/app/viewer/?v=4",
        cur: {
          ...PDF_CUR,
          version: 4,
          kind: "markdown",
          asset: "",
          path: "/w/docs/hello.md",
          display: "docs/hello.md",
          text: "# hi\n",
          html: "<h1>hi</h1>",
          editable: true,
        },
      });
      assert(!then.el("hint").classes.has("on"), "a markdown file needs no PDF caveat");
      assertEquals(then.imports(), 1, "positive control: a text file DOES import code.js");
      assertEquals(
        then.el("pdf").attrs.src,
        "about:blank",
        "and the PDF is navigated away: dropping an <iframe>'s src leaves the old document loaded",
      );

      // ── 4. the premise, from loombot's own page ──
      // THE FRAME CARRIES NO SANDBOX SINCE 2026-11-06 (client/conversation.js makeFrame; the reason, and the
      // four measurements behind it, are in shared/web_page_html.ts). This claim was written while the
      // frame was sandboxed, and the sandbox WAS why a plugin could not load in it — so the premise moves
      // with the code rather than being dropped: a PDF is still given an <iframe> and the page still says a
      // PDF may not render, and what is pinned here is that nothing re-added an attribute Chrome calls
      // escapable.
      assert(
        !/setAttribute\(\s*"sandbox"/.test(SESSION_SRC),
        "the app frame is NOT sandboxed, so nothing here may claim the browser is what blocks a plugin",
      );
      // AND NOT IN THE SERVED MARKUP EITHER: the frame's shape is the script's now (the frame pool), so this
      // pins the other half — comments stripped, because the page's own comment records the attribute it
      // dropped, and a rule that a WORD may not appear in a comment gets deleted rather than obeyed.
      assert(
        !/sandbox=/.test(PAGE.replace(/<!--[\s\S]*?-->/g, "")),
        "and the document loombot serves carries no sandbox attribute of its own",
      );
    },
  );
});

// ── 5b. A NAME THAT DOES NOT FIT A TAB LABEL ─────────────────────────────────────────────────────────

Deno.test("app viewer: a file whose NAME is longer than a tab label still opens, cut to the cap", async () => {
  await withRig(
    (c) => [
      js(mount(c.dir)),
      { final: "MOUNTED" },
      js(show("docs/" + LONG_NAME)),
      { final: "SHOWN" },
    ],
    async (r) => {
      await r.said("MOUNTED");
      r.session.send("show me the long one");
      await r.said("SHOWN");
      const tab = (await r.tabs())[APP] as Tab & { title?: string };
      assertEquals(tab.version, 1, "the boot registration, renamed by the show of a text file");
      assertEquals(tab.player, true, "the show still reached the page: the file is on it");
      // THE LABEL IS THE CUT, NOT THE REFUSAL: loombot refuses a title over its cap, so a viewer that
      // handed over the whole name would not register at all -- and the file would not open.
      assertEquals(
        tab.title,
        LONG_TITLE,
        "head, an ellipsis, tail -- 64 characters, both ends kept",
      );
      assert(
        (tab.title ?? "").length <= 64,
        "what was registered must fit the cap loombot enforces",
      );
      assertEquals(
        (await r.current()).display,
        "docs/" + LONG_NAME,
        "the FULL path is what the page holds -- only the tab's label is cut",
      );
      assert(
        !(await r.log()).includes("retitle failed"),
        "no registration was refused: " + (await r.log()),
      );
    },
  );
});

// ── 9. A LINK IN THE PAGE ─────────────────────────────────────────────────────────────────────────────

/**
 * A CLICK ON A MARKDOWN LINK, from the server's side, over the real loombot (card t20261009-184950-2ba3).
 *
 * `render.ts` draws no href at all, so a click arrives as an `open` frame carrying THE HREF AS IT WAS DRAWN
 * and nothing else. Everything a path could get wrong is decided HERE, in one place: the href resolves
 * against the file ON SHOW — a link is written relative to the file it is written in — through the same
 * realpath check `show` makes, so a link out of the workspace is refused exactly as a path is. A URL is not
 * a file: it is refused with a sentence that says so and offers nothing — a URL is not a file in this
 * workspace, this viewer opens files, and the URL can be copied from the file's own source.
 *
 * AND NOBODY IS WOKEN. A human opening another file is a read, and the failure a person would notice here
 * is a turn boundary arriving for a click, so the same absence `show` asserts is asserted again.
 */
Deno.test("app viewer: a click on a link opens a file of the workspace HERE, and a URL is refused as the text it is", async () => {
  await withRig(
    (c) => [
      js(mount(c.dir)),
      { final: "MOUNTED" },
      js(show("docs/hello.md")),
      { final: "SHOWN" },
    ],
    async (r) => {
      await r.said("MOUNTED");
      r.session.send("show me docs/hello.md");
      await r.said("SHOWN");
      const b = await r.browser();
      await b.ask("ready");

      // THE HREF IS THE PAGE'S, THE RESOLUTION IS THE SERVER'S: `../loom/tiny.ts` written in `docs/hello.md`
      // is the workspace's `loom/tiny.ts`, answered as an ordinary `show`.
      const linked = await b.ask("open", { href: "../loom/tiny.ts" });
      assertEquals(linked.action, "show");
      assertEquals(linked.data.display, "loom/tiny.ts");
      assertEquals(linked.data.text, TINY_TS, "the bytes are the linked file's");
      assertEquals(
        linked.data.by,
        "link",
        "the page is told a link opened it, not the agent",
      );

      // A URL IS NOT A FILE. The refusal is the page's own sentence, and it promises nothing: this app
      // follows no URL at all, and says what a URL is and where it can be copied from instead.
      const url = await b.ask("open", { href: "https://example.com/x" });
      assertEquals(url.action, "error");
      assertStringIncludes(url.data.reason, "is a URL, not a file in this workspace");
      assertStringIncludes(url.data.reason, "copied from");
      assertStringIncludes(url.data.reason, "https://example.com/x");

      // AND OUT OF THE WORKSPACE IS THE ANSWER A PATH GETS: the fixture that lives above the workspace is
      // not reachable from a link either.
      const out = await b.ask("open", { href: "../../outside.md" });
      assertEquals(out.action, "error");
      assertStringIncludes(out.data.reason, "outside this viewer's workspace");

      // A GRACE WINDOW, or this asserts an absence of TIME rather than an absence of pushes.
      await new Promise((res) => setTimeout(res, 500));
      assertEquals(r.pushes(), [], "a click on a link is not a decision: " + r.tail());
      assertEquals(r.session.busy, false, "with no turn left in flight");
    },
  );
});

Deno.test("viewer page: the title row takes the first line, and the facts are the second (2026-10-09)", async () => {
  // WHY A SOURCE ASSERTION: the fake DOM has no CSS, so this is the house's way for a layout claim -- the
  // sibling measurement is a REAL page. It was taken on Xiaohu's phone the same evening: he sent a picture
  // of the header with `loom-notes.md` alone on the first line and `Markdown · 1.4 KiB · 19 lines` under it,
  // which is what the file used to put beside the name. THIS IS THE ASSERTION THAT BITES: put the name back
  // on a shared row and the layout goes back to facts-beside-name.
  //
  // **THE ROW GREW, THE RULE DID NOT** (card t20261020-181818-5573): it is now the TITLE + the PATH + the one
  // menu button, so `flex: 1 0 100%` is on `#head1`, the group that holds those three. What must not happen
  // is unchanged: the facts are the row UNDER it, never a neighbour.
  const html = await Deno.readTextFile(join(LIB, "src", "index.html"));
  // THE RULES ARE THE SHEET THE PAGE LINKS (src/viewer.css): the page's own CSS is a source file now, so the
  // layout claims are read from it and the MARKUP claims from the page.
  const sheet = (await ownCss(join(LIB, "src", "index.html"))).sheet;
  // The slice ends at `#meta {`: the `#facts, #ver` selector list went with the version span (2026-10-20),
  // and a boundary naming a `#facts` rule whose position is free is a slice that can come back empty.
  const head = sheet.slice(sheet.indexOf("#head1 {"), sheet.indexOf("#meta {"));
  assertStringIncludes(head, "flex: 1 0 100%", "the title row takes the whole first line");
  for (const id of ["#title", "#path"]) {
    assert(head.indexOf(id + " {") > 0, "the title row holds " + id);
  }
  // (the SUMMARY ELEMENT, not the word: the comment above it names `<details>`/`<summary>` too)
  const summary = html.indexOf('<summary class="loom-icon"');
  assert(
    summary > html.indexOf('id="head1"') && summary < html.indexOf('id="meta"'),
    "and the one menu button is on the title row",
  );

  const meta = sheet.slice(sheet.indexOf("#meta {"), sheet.indexOf("#facts {"));
  assertStringIncludes(
    meta,
    "justify-content: flex-start",
    "and the facts start under it, not at the right",
  );
});

/**
 * **A TABLE IN THE PANEL IS THE BODY'S SIZE, AND IT SCROLLS IN A CONTAINER OF ITS OWN** (card
 * t20261108-043648-5961; the owner's report from a phone: the table's text looked larger than the prose
 * around it, and the right-hand cells were cut off with nothing to scroll). The renderer test holds the
 * wrapper's MARKUP (`file_viewer_render_test.ts`); this holds the two facts about the PAGE, and both are an
 * ABSENCE -- the prose takes the shell's body tier, and neither an inline code span's size nor the scroll
 * container is written here at all, because one statement in shared/theme.ts is what this document links at
 * /theme.css. Measured in real Chrome at 390x844 and 1280x800, light and dark, after the change: the cell
 * 16px, the span inside it 14.4px, the paragraph above it 16px, the wrapper scrolling 1279px of table in
 * 366px, and documentElement.scrollWidth equal to innerWidth at every one of them.
 *
 * MUTANT: give `.md code` a font-size of 0.95em -- the span measures larger than the paragraph.
 * MUTANT: copy `.tablewrap` into this sheet -- that is how the two answers to "does a table scroll" part.
 */
Deno.test("viewer page: a table's prose is the body's size, and its container is the shared sheet's", async () => {
  const sheet = (await ownCss(join(LIB, "src", "index.html"))).sheet;
  const rules: Array<{ sel: string; body: string }> = [];
  rulesIn(sheet, (sel, body) => rules.push({ sel, body }));
  // THE ONE THAT NAMES THE READING SIZE (the other .md rule is the phone's max-width override, inside the
  // 720px block, and it sets no size).
  const md = rules.filter((r) => r.sel === ".md" && /font-size/.test(r.body));
  assertEquals(
    md.length,
    1,
    "one prose rule names the size: " + JSON.stringify(md.map((r) => r.sel)),
  );
  assertStringIncludes(
    md[0].body,
    "font-size: var(--fs-body)",
    "the prose -- a table cell included, since a cell inherits it -- is the body tier",
  );
  // THE ONE CODE SIZE THIS SHEET MAY NAME IS A FENCED BLOCK'S. An INLINE span's is the shared ratio, so no
  // rule here can make one larger than the paragraph it sits beside.
  assertEquals(
    rules.filter((r) => /\bcode\b/.test(r.sel) && /font-size/.test(r.body)).map((r) => r.sel),
    [".md pre.fence code"],
    "an inline code span carries no size of its own",
  );
  // AND THE SCROLL CONTAINER IS NOT HERE EITHER: one statement, in the sheet every panel document has.
  assertEquals(
    rules.filter((r) => r.sel === ".tablewrap").length,
    0,
    "this page must not hold a second wrapper rule",
  );
  assertStringIncludes(
    (await ownCss(join(LIB, "src", "index.html"))).html,
    'href="/theme.css"',
    "and it links the sheet that carries both",
  );
});

// ── 8b. THE OPEN MENU IS ABOVE THE DOCUMENT, AND THE HEADER IS WHY ────────────────────────────────────

/**
 * **THE HEADER IS THE STACKING CONTEXT THE THEME ASSUMES** (card t20261105-225359-8b14, the owner's phone,
 * 2026-11-08: `下拉菜单还是被盖住了` — the menu's panel over a .ts file was COVERED by the code column, with
 * `Back` half-visible under its text).
 *
 * Measured in real Chrome at 390x844 and 1280x800 with render.ts on show: EVERY row of the open panel failed
 * `document.elementFromPoint` at its own centre — the hit was a `div.cm-line` — because CodeMirror's editor
 * is a POSITIONED box (position:relative, z-index auto) LATER IN DOCUMENT ORDER than this page's header, and
 * `shared/theme.ts` gives `.loom-menu-panel` a position and deliberately NO z-index. The theme's own comment
 * relies on "on an app page it is inside a positioned header, which is the stacking context that keeps it on
 * top there"; this page's header was static, so the reliance was false here. The board's header has carried
 * `position: sticky; z-index: 2` since it was written, which is why the same menu is fine there.
 *
 * THE NUMBER BELONGS TO THE HEADER AND NOT TO THE PANEL, which is what makes this test a POLICY rather than
 * a preference: loombot's page asserts that nothing reaching IT sets z-index (`tests/web_test.ts`), and the
 * panel is shared by three menus. So the assertions below are: exactly one rule here carries a z-index and it
 * is the header's; the panel carries none; and the header is POSITIONED, because a number on a static box is
 * a number about nothing.
 */
Deno.test("viewer page: the header is the stacking context that keeps the menu's panel above the document", async () => {
  const sheet = (await ownCss(join(LIB, "src", "index.html"))).sheet;
  const rules: Array<{ sel: string; body: string }> = [];
  rulesIn(sheet, (sel, body) => rules.push({ sel, body }));
  const zindexed = rules.filter((r) => /(^|[;\s])z-index\s*:/.test(r.body));
  assertEquals(
    zindexed.map((r) => r.sel),
    ["header"],
    "the ONE z-index on this page is the header's: a number on the panel would be a second opinion about a " +
      "menu three pages share, and loombot's own page forbids exactly that",
  );
  const header = rules.find((r) => r.sel === "header")!;
  assertStringIncludes(
    header.body,
    "position: relative",
    "and it is positioned, because a z-index alone on a static box is a number about nothing",
  );
  assert(
    /z-index:\s*1\s*;/.test(header.body),
    "the header is above the reading area, and 1 is enough here: nothing else on this page is a stacking context",
  );
  assertEquals(
    rules.filter((r) => r.sel.includes("loom-menu-panel")).map((r) => r.sel),
    [],
    "the menu panel's look is the shared sheet's, not this page's",
  );
});

// ── 9. THE CRUMB IS ONE RULE, AND BACK IS A PATH STACK ────────────────────────────────────────────────

/**
 * **THE CRUMB, IN BOTH VIEWS** (card t20261028-002834-882a): the chain the frame carries is DRAWN, for a
 * file and for a listing, and the segment naming where the person already is is NOT a control. Where that
 * is, is decided by COMPARISON — the segment whose path is the frame's own `path` — which is why one rule
 * covers both views: a listing's own folder is its last segment, while a file's chain ends at the folder it
 * sits in and none of it is where the file is (the file's name is the title above, never a segment).
 *
 * MUTANTS, all RUN and red at ./: every segment a button (the listing's last one then navigates), the draw
 * that lands on a Back PUSHING the path it left (Back never empties), and the stack PERSISTED to
 * localStorage so a reload comes back with one — which is what the page sharing one store with its reload
 * is for. There is no comment-only mutant here: each of those is a behaviour, and each fails an assertion.
 *
 * **AND BACK**, which is a PATH STACK on this page and nothing else: a move pushes where it came from, Back
 * pops it and sends `open_path`, and the draw that lands there must not push the path it left — a stack
 * that pushed its own return would be a history with a forward button nobody asked for. The card's mutant
 * for the reload half is a fact about where the stack LIVES: this page, not the visit.
 */
Deno.test("viewer page: the crumb is one rule in both views, and Back is one move", async () => {
  const pageJs = await Deno.readTextFile(join(LIB, "src", "app.js"));
  const ROOT = "/w";
  const chain = (...names: string[]) => {
    const out = [{ name: "loom", path: ROOT }];
    let at = ROOT;
    for (const n of names) {
      at = at + "/" + n;
      out.push({ name: n, path: at });
    }
    return out;
  };
  /** A SEGMENT AS DRAWN: its path when it is a control, `here:` when it is where the person is. */
  const drawn = (box: FakeEl) =>
    box.children.map((c) =>
      // A SEPARATOR AND THE PLACE YOU ARE carry a className; a CONTROL carries the path it was drawn with
      // — which is the whole of what this test needs to tell apart.
      c.className === "sep"
        ? "/"
        : c.className === "here"
        ? "here:" + c.textContent
        : c.attrs["data-path"]
    );
  const file = {
    kind: "code",
    path: ROOT + "/docs/deep/a.ts",
    display: "docs/deep/a.ts",
    version: 1,
    text: "let a = 1;\n",
    hash: "h",
    bytes: 11,
    lines: 1,
    editable: true,
    noEdit: "",
    line: null,
    by: "agent",
    crumbs: chain("docs", "deep"),
  };
  const listing = {
    kind: "listing",
    path: ROOT + "/docs",
    display: "docs",
    version: 1,
    editable: false,
    noEdit: "",
    entries: [],
    note: "",
    crumbs: chain("docs"),
  };
  const HREF = "http://127.0.0.1:9/a/w1/app/viewer/";

  // ── the FILE view: every folder in the chain is a click, because none of them is where the file is ──
  const one = await runPage(pageJs, { framed: false, href: HREF, cur: file });
  assertEquals(
    drawn(one.el("crumb")),
    [ROOT, "/", ROOT + "/docs", "/", ROOT + "/docs/deep"],
    "three folders, three controls — a file's chain is all ancestors",
  );
  assert(one.el("crumb").classes.has("on"), "and it is on screen at all");
  assertEquals(
    one.el("back").disabled,
    true,
    "a page that has not moved has nothing to go back to",
  );

  // ── the LISTING view: the same chain, and its LAST segment is where the person is ──
  const two = await runPage(pageJs, { framed: false, href: HREF, cur: listing });
  assertEquals(
    drawn(two.el("crumb")),
    [ROOT, "/", "here:docs"],
    "a listing draws the chain too, and its own folder is inert",
  );
  assert(two.el("crumb").classes.has("on"), "shown for a listing, which is the unification");
  // AND A CLICK ON AN ANCESTOR IS THE ONE EVENT there is: `open_path` with the path the SEGMENT was drawn
  // with, never a path the page worked out.
  two.el("crumb").listeners.click({ target: { closest: () => two.el("crumb").children[0] } });
  await settle();
  assertEquals(two.asked, ["ready", "open_path"], "a crumb click asks for the folder it names");

  // ── BACK: one move, one pop, and the landing does not push what it left ──
  // (BACK IS THE BROWSER'S HISTORY SINCE 2026-11-05 — card t20261105-225359-8b14. This rig hands the page
  // no `history` at all, so what it exercises is the FALLBACK the page keeps for a realm that refuses a
  // push: `past`, the same stack. That the two roads are one is `app_viewer_edit_test.ts`'s "three files,
  // Back twice", where a real `history` double is handed over and a real `popstate` is fired.)
  const three = await runPage(pageJs, {
    framed: false,
    href: HREF,
    cur: file,
    answer: (data) => (String(data.path) === listing.path ? listing : file),
  });
  // THE SECOND SEGMENT (`/w/docs`): the folder this file sits in, which is the listing answered below.
  three.el("crumb").listeners.click({ target: { closest: () => three.el("crumb").children[2] } });
  await settle();
  assertEquals(
    drawn(three.el("crumb")),
    [ROOT, "/", "here:docs"],
    "the folder the crumb named is on show, and the crumb says where that is",
  );
  assertEquals(three.el("back").disabled, false, "one move: there is somewhere to go back to");
  // BACK PRESSED: the stack pops the file's path and sends it, and NOTHING else happens on this side.
  three.el("back").onclick?.();
  await settle();
  assertEquals(three.asked, ["ready", "open_path", "open_path"]);
  assertEquals(
    three.el("crumb").children.length,
    5,
    "and the file is back on screen, with its whole chain",
  );
  assertEquals(
    three.el("back").disabled,
    true,
    "AND THE STACK IS EMPTY: the draw that landed on the file did not push the listing it left",
  );
  // **A RELOAD IS A NEW VISIT, AND THE SAME BROWSER**: the SAME storage (`localStorage`, where the kept
  // read lives) and a NEW document. The kept read may come back — that is rule 8 — and Back must not: the
  // stack lives with the PAGE (the card's mutant, and the reason nothing here is persisted).
  const store = new Map<string, string>();
  const first = await runPage(pageJs, {
    framed: false,
    href: HREF,
    cur: file,
    store,
    answer: (data) => (String(data.path) === listing.path ? listing : file),
  });
  first.el("crumb").listeners.click({ target: { closest: () => first.el("crumb").children[2] } });
  await settle();
  assertEquals(first.el("back").disabled, false, "positive control: this page HAS a stack to lose");
  const again = await runPage(pageJs, { framed: false, href: HREF, cur: listing, store });
  assertEquals(again.el("back").disabled, true, "a reload is a new visit, with an empty stack");
});

// ── 10. A LINK: DRAWN AS ONE, AND A URL OPENED BY THE PANEL ───────────────────────────────────────────

/**
 * THE TWO HALVES OF THE 2026-11-02 DEFECT, and they shared a cause: the renderer treated EVERY href as a
 * path.
 *
 * 1. A LINK LOOKED LIKE PROSE. `render.ts` draws a workspace path as an `a` with NO href — correctly, see
 *    claim 1's comment — and a browser colours `:link` only, so with no rule of its own the anchor inherited
 *    the body's colour and its `cursor: pointer` was the only sign it could be pressed. MEASURED in
 *    headless Chrome against the real page (`test/browser-test/viewer_links_repro.ts`, before the fix):
 *    anchor and body both `rgb(26, 29, 36)`, `text-decoration-line: none`.
 * 2. A URL COULD NOT BE OPENED. Every href went to the server as `open`, and `openLink` refused a scheme —
 *    "is a URL, not a file in this workspace" — which is true and useless when the person clicked a link.
 *
 * The fix is a kind the renderer already knew (`workspacePath`): a PATH stays the page's own click, a URL
 * becomes a real href in a tab of the real browser. INSIDE the panel that tab is the PANEL's act — the
 * sandbox has no allow-popups, so `open()` in the frame returns null (measured 2026-09-24) — and the frame
 * asks over the channel it already uses for a renewal. Both halves are asserted here on the page's own
 * script, and the browser measurement above is what says the css and the tab really happen.
 */
Deno.test("viewer page: a link is drawn as a link, and a url is opened by the PANEL", async () => {
  // 1. THE LINK LOOK, from the page's own sheet: the app has no stylesheet of loombot's but the palette.
  const sheet = (await ownCss(join(LIB, "src", "index.html"))).sheet;
  const css = sheet.slice(sheet.indexOf("#view.md a {"), sheet.indexOf("#view.md a[data-href="));
  assertStringIncludes(css, "color: var(--you)", "a link takes loombot's own link colour");
  assertStringIncludes(css, "text-decoration: underline", "and the underline prose does not have");
  assertStringIncludes(css, "cursor: pointer", "and stays pressable");

  // 2. THE CLICK, through the real page script in the fake DOM.
  const pageJs = await Deno.readTextFile(join(LIB, "src", "app.js"));
  const HREF = "http://127.0.0.1:9/a/w1/app/viewer/";
  const cur = {
    kind: "markdown",
    path: "/w/docs/links.md",
    display: "docs/links.md",
    version: 1,
    text: "[other](./other.md)",
    html: '<p><a data-href="./other.md" title="opens that file on this page">other</a></p>',
    hash: "h",
    bytes: 20,
    lines: 1,
    editable: true,
    noEdit: "",
    line: null,
    by: "agent",
    crumbs: [{ name: "docs", path: "/w/docs" }],
  };
  /** The element a press landed on — the page only ever asks it for its attributes. */
  const anchor = (attr: string, value: string) => {
    const a = fakeEl();
    a.setAttribute(attr, value);
    return a;
  };
  const press = (page: { click: (e: Record<string, unknown>) => void }, a: FakeEl, sel: string) => {
    let stopped = false;
    page.click({
      target: { closest: (s: string) => (s === sel ? a : null) },
      preventDefault: () => void (stopped = true),
    });
    return stopped;
  };

  // A URL: the frame ASKS THE PANEL, and asks the app nothing.
  const urlPage = await runPage(pageJs, { framed: true, href: HREF, cur });
  const stopped = press(urlPage, anchor("href", "https://example.com/"), "a[href]");
  assertEquals(
    urlPage.posted,
    [{ type: "loom/open-url", url: "https://example.com/" }],
    "the panel is the one document that may open a tab",
  );
  assertEquals(
    urlPage.asked.filter((e) => e !== "ready"),
    [],
    "a url is not the server's to open: " + JSON.stringify(urlPage.asked),
  );
  assertEquals(stopped, true, "the frame itself must not follow the href");

  // A WORKSPACE PATH: unchanged — the server is asked, and the panel is told nothing.
  const pathPage = await runPage(pageJs, { framed: true, href: HREF, cur });
  assertEquals(press(pathPage, anchor("data-href", "./other.md"), "a[data-href]"), true);
  await settle();
  assert(
    pathPage.asked.includes("open"),
    "a path still goes to the server: " + pathPage.asked.join(","),
  );
  assertEquals(pathPage.posted, [], "and it never leaves the panel");

  // AND THE PANEL'S HALF, from the built bundle this page ships beside the app.
  assertStringIncludes(SESSION_SRC, "loom/open-url");
  assertStringIncludes(
    SESSION_SRC,
    "/^(?:https?|mailto):/i",
    "the panel opens only the schemes a markdown link may be",
  );
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
