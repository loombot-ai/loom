/**
 * THE FILE VIEWER APP, MOUNTED — the test `loom/library/file-viewer/` shipped without.
 *
 * The app was committed with its own report saying "the app has never been mounted against a real
 * loomd": `render.ts` had been checked by hand in a repl and nothing else had been exercised at all. So
 * this file is not a unit test of the renderer (that would re-check the one thing that WAS checked) — it
 * is the app standing in its real place: a real `serveRegistry`, a session opened THROUGH the registry so
 * its bridge carries loomd's app layer, the server started the way an agent starts it, and the bytes read
 * back over HTTP from the route a browser would use.
 *
 * **The "browser" here is a Deno WebSocket, not Chrome** — the same fiction `tests/app_e2e_test.ts` names
 * in its own header ("the browser, with no browser"). What that buys is every byte the page would draw
 * from: the `show` frame a fresh page gets for `ready` (a text file's text, hash and — for markdown — its
 * rendering), `doc.pdf`, and the page's own assets. What it cannot see is pixels, so where a claim is about
 * what the human READS (the truncation banner), it is asserted as the frame carrying the sentence AND the
 * served page holding the line that prints it — stated at that assertion rather than hidden. The EDIT half
 * (saves, conflicts, the modes) is `tests/app_viewer_edit_test.ts`; pixels are the real-Chrome probe.
 *
 * ONE CLAIM PER TEST, and the order is the order a human would notice a fault in:
 *
 *   1. markdown RENDERS, and raw HTML in the file arrives escaped — the security half, asserted directly
 *   2. source arrives as its exact TEXT and hash, editable, with CodeMirror served beside it
 *   3. a SECOND show redraws the open page on the same socket — a RENAME, so the version stays — and
 *      nobody is woken
 *   4. a PDF arrives byte-identical, typed application/pdf, in a registration WITHOUT the bundle
 *   5. the refusals REFUSE, and the page still gets exactly what it got before
 *   6. a huge text file is TRUNCATED (and not editable), and the page is told by how much
 *   7. the page's COLOURS are loomd's, linked from /theme.css, with no palette of its own
 *   8. the PDF element is an <iframe>, the panel says when it cannot render, and no CodeMirror loads
 *
 * WHAT THIS CAUGHT, once. The server counted a file's lines as `text.split("\n").length`, one MORE than
 * the file has whenever it ends in a newline; claim 2 pins the count (`files.ts` `lineCount` now).
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { Registry } from "../loomd/registry.ts";
import { THEME_CSS, THEME_VARS } from "../shared/theme.ts";
import { serveRegistry } from "../loomd/serve.ts";
import { PAGE } from "../loomd/web.ts";
import type { Session } from "../loom/session.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import type { AgentWorker } from "../loom/worker/agent.ts";
import { AUTH, authedFetch, opened } from "./authed.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/**
 * THE PAGE'S OWN CREDENTIAL, read out of the page loomd serves — how a browser gets it, and the only way
 * a test can: it is minted with the registration and written nowhere (not in the registration response, not
 * in a file, not in a header). Reading it out of the page is also the cheap proof that the INJECTION
 * happened: a socket-only test would pass on a token nothing ever delivered.
 */
function pageToken(html: string, what: string): string {
  const m = /window\.loomApp = \{ token: "([0-9a-f]{32})" \}/.exec(html);
  if (!m) {
    throw new Error("no page token in the served page for " + what + ": " + html.slice(0, 200));
  }
  return m[1];
}

/** One fixed scope, because the session cookie's NAME carries a hash of it — `tests/authed.ts`. */
const SCOPE = "/app-viewer-test";
const APP = "viewer";
/** The SYSTEM library entry: its server is what the agent mounts, and the subject of this file. */
const LIB = fromFileUrl(new URL("../loom/library/file-viewer/", import.meta.url));
/** A FILE NAME LONGER THAN A TAB LABEL: loomd's cap is 64 characters (`apps.ts`, `MAX_APP_TITLE`),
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
/** `<x>` times this is 3 MiB of one line: past the cap, with no newline to cut at. */
const ONE_LINE_REPEAT = 1024 * 1024;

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

/** 3 MiB, which is over BOTH the app's own budget and loomd's 2 MiB registration cap. */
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
  // ONE LINE of 3 MiB — a minified bundle, a one-line JSON dump. Truncating by LINES cannot shrink it.
  await Deno.writeTextFile(
    join(dir, "logs", "oneline.json"),
    '{"k":"' + "<x>".repeat(ONE_LINE_REPEAT) + '"}',
  );
  await Deno.writeTextFile(join(dir, "docs", LONG_NAME), "# a long name\n");
  // ABOVE the workspace: the one fixture that must NOT be showable, and the page never learns it exists.
  await Deno.writeTextFile(join(above, "outside.md"), "# not in the workspace\n");
}

// ── the rig: loomd, a workspace, and a session whose turns are scripted ───────────────────────────────

interface Browser {
  ws: WebSocket;
  got: Frame[];
  /** `null` until the page's own socket closes — claim 3 is that it never does. */
  closed: { code: number; reason: string } | null;
  send(event: string, data?: Record<string, unknown>): void;
  next(what: string, pred: (f: Frame) => boolean, from?: number): Promise<number>;
  close(): Promise<void>;
}

interface Tab {
  name: string;
  id: string;
  player: boolean;
  viewers: number;
  version?: number;
  /** loomd's count of how many times this app asked to be put in front of the human. */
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
  truncated: null | {
    lines: number;
    ofLines: number | null;
    bytes: number;
    ofBytes: number;
    note: string;
  };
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
  browser(): Promise<Browser>;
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
 * THE SESSION IS OPENED THROUGH THE REGISTRY, which is the only path that installs loomd's app layer on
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
    indexFile: join(home, ".loom", "loomd", "workspaces.json"),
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
    current: async () => {
      const b = await r.browser();
      b.send("ready", { id: "fresh" });
      const at = await b.next(
        "the answer to ready",
        (f) => f.action === "show" && f.data?.id === "fresh",
      );
      const cur = b.got[at].data as Current;
      await b.close();
      return cur;
    },
    tabs: async () => {
      const res = await authedFetch("http://" + host + "/a/" + id + "/apps", SCOPE);
      const body = await res.json() as { apps: Tab[] };
      return Object.fromEntries(body.apps.map((a) => [a.id, a]));
    },
    log: async () =>
      await Deno.readTextFile(join(session.rollout.tmpDir, "loom-viewer-" + APP + ".log"))
        .catch((e) => "(no viewer log: " + e + ")"),
    browser: async () => {
      // NO `?player`, and NO COOKIE EITHER: this is a PAGE, and what admits it is the page's own token,
      // read out of the page loomd serves — which is the only place it exists, and the read a browser
      // does for free by being handed the page.
      const html = await (await authedFetch(
        "http://" + host + "/a/" + id + "/app/" + encodeURIComponent(APP) + "/",
        SCOPE,
      )).text();
      const ws = new WebSocket(
        "ws://" + host + "/a/" + id + "/app/" + encodeURIComponent(APP) + "/ws?cred=" +
          pageToken(html, APP),
      );
      const b: Browser = {
        ws,
        got: [],
        closed: null,
        send: (event, data = {}) => ws.send(JSON.stringify({ event, data })),
        next: async (what, pred, from = 0) => {
          const find = () => b.got.findIndex((f, i) => i >= from && pred(f));
          await until(
            "the page to receive " + what,
            () => find() >= 0,
            () => JSON.stringify(b.got.map((f) => ({ action: f.action, v: f.data?.version }))),
          );
          return find();
        },
        close: () => {
          const done = new Promise<void>((res) => {
            if (ws.readyState === WebSocket.CLOSED) return res();
            ws.addEventListener("close", () => res(), { once: true });
          });
          ws.close();
          return done;
        },
      };
      ws.addEventListener("message", (ev) => {
        try {
          b.got.push(JSON.parse(String(ev.data)));
        } catch { /* a non-JSON frame is not something this app sends */ }
      });
      ws.addEventListener("close", (ev) => (b.closed = { code: ev.code, reason: ev.reason }));
      await opened(ws);
      opens.push(b);
      return b;
    },
  };
  try {
    await fn(r);
  } finally {
    for (const b of opens) await b.close().catch(() => {});
    await registry.close(id).catch(() => {});
    await server.shutdown();
    await Deno.remove(above, { recursive: true }).catch(() => {});
  }
}

/**
 * The code the agent runs to MOUNT the viewer — the spelling its SKILL.md carries, no more.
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
      assertEquals(tabs[APP].viewers, 0, "the player is not a viewer of its own app");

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
      assertEquals(cur.truncated, null, "a 200-byte document is not truncated");
      const html = cur.html ?? "";
      // THE FILE ACTUALLY APPEARS, as markup and not as a fenced blob of source: a real h1, a real list,
      // a real table — and the fence as ESCAPED TEXT tagged with its language, for the page's CodeMirror
      // to colour (the same highlighter as source files and the edit mode; render.ts has none any more).
      // …and the heading carries the id that makes it an anchor, which is what a `[toc](#x)` jumps to.
      assertStringIncludes(html, '<h1 id="hello-viewer">Hello, viewer</h1>');
      assertStringIncludes(html, "<li>one item</li>");
      assertStringIncludes(html, "<table><thead><tr>");
      assertStringIncludes(
        html,
        '<pre class="fence" data-lang="ts"><code>const fenced = 1; // highlighted as its own language</code></pre>',
      );
      assert(!html.includes("tok-"), "a server-side token class came back: " + html.slice(0, 400));

      // ── the security half of this claim, asserted DIRECTLY ──
      // A viewer renders files out of a repo into a page that holds the session cookie, so a `<script>`
      // in a document is a script in loomd's own origin. `render.ts` escapes raw HTML rather than passing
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
      // loomd as JavaScript (a module the page imports), not something fetched from anywhere else.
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
      // asked to look at — so the count loomd keeps for "the human asked to see this" is still 0 and no open
      // panel moves (loomd/web.ts drawTabs, loom/worker/types.ts AppRegistration.reveal).
      assertEquals(tabs[APP].reveal, 0, "starting an app is not somebody asking to see a file");

      const b = await r.browser();
      // The page asks: `app.js` sends `ready` on open and the server answers with whatever is current.
      b.send("ready");
      const one = await b.next("the answer to ready", (f) => f.action === "show");
      assertEquals(b.got[one].data.version, 1);
      assertEquals(b.got[one].data.kind, "empty");

      r.session.send("show me docs/hello.md");
      await r.said("SHOWN-1");
      const two = await b.next(
        "the redraw for the first file",
        (f) => f.action === "show" && f.data?.display === "docs/hello.md",
        one + 1,
      );
      assertEquals(b.got[two].data.kind, "markdown");

      r.session.send("now show me loom/tiny.ts instead");
      await r.said("SHOWN-2");
      const three = await b.next(
        "the redraw for the second file",
        (f) => f.action === "show" && f.data?.display === "loom/tiny.ts",
        two + 1,
      );
      assertEquals(b.got[three].data.kind, "code");
      assertEquals(
        b.got[three].data.text,
        TINY_TS,
        "the bytes behind the frame ARE the second file",
      );

      // TWO FILES ON ONE SOCKET, and ONE VERSION. Nothing restarted: the page was never closed, never told to reload,
      // and the same server is still the player. This is the claim the human would notice first if it
      // broke, because the symptom is a tab that goes blank and comes back.
      assertEquals(b.closed, null, "the page's socket must still be open");
      assertEquals(b.ws.readyState, WebSocket.OPEN);
      tabs = await r.tabs();
      // A TEXT FILE IS NOT IN THE REGISTRATION — it travels in the frame — so a show re-registers the SAME
      // bytes under a new title (`tiny.ts`), which loomd treats as a RENAME and keeps the version:
      // the open panel is relabelled, NOT reloaded, which is what lets an edit survive the next show.
      assertEquals(
        tabs[APP].version,
        1,
        "showing text re-registers as a rename: the version stays",
      );
      assertEquals((tabs[APP] as Tab & { title?: string }).title, "tiny.ts");
      // ONE REVEAL PER SHOW, through the real chain: the viewer sets the flag on the push, the bridge reads
      // it off the body, loomd adds it to this app's tally and the /apps projection carries it. Two shows,
      // two reveals, and the boot registration contributed none — which is what lets a page open itself for
      // a file somebody asked for without opening for every app that merely pushed new bytes.
      assertEquals(tabs[APP].reveal, 2, "show({path}) IS the human asking, and each one says so");
      assertEquals(tabs[APP].player, true, "the same server, still playing");
      assertEquals(tabs[APP].viewers, 1, "the same browser, still watching");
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

      // ── AND NEITHER DOES THE LAST BROWSER LEAVING (2026-09-24) ──
      //
      // This app asked to be told "nobody is looking" for one day, and Xiaohu killed it: "or the fileview
      // still notifies the agent when no-one is viewing? If so, why do we want the file viewer to notify?"
      // Zero browsers is a tab switch, a folded panel, a reload or a person walking away —
      // indistinguishable — and the notice cost its owner a turn whose most obvious action was to stop an
      // app somebody was reading. The notice itself is DELETED for every app now (2026-10-20), so nothing
      // here can be woken by a departure at all.
      //
      // AND THE MOMENT IS NO LONGER HANDED TO THE APP EITHER. loomd closes the player ("no viewers left"),
      // the app dials back in, and the ONE thing the app's own code does there — the parameter it used to
      // answer with, `notifyWhenIdle`, whose hook dropped a stale per-page dirty flag — is DELETED with the
      // `show` refusal that flag used to back up (2026-10-20, the card after the one above). What is left of
      // the departure is one line in the log, which is all that is asserted below. THE REAL DEPARTURE,
      // through the real loomd.
      await b.close();
      let back = await r.tabs();
      await until(
        "the channel to come back with nobody watching",
        async () => {
          back = await r.tabs();
          return back[APP]?.player === true && back[APP]?.viewers === 0;
        },
        () => JSON.stringify(back),
      );
      // A grace window, for the reason the first one had: what used to be pushed waited for the REDIAL, which
      // has now happened, so a notification would already be in the transcript.
      await new Promise((res) => setTimeout(res, 500));
      assertEquals(
        r.pushes(),
        [],
        "the last browser leaving must not wake the agent: " + r.tail(),
      );
      // AND THE DEPARTURE IS STILL ON THE RECORD: loomd's own reason for it, in the channel's own words.
      // Nothing else reaches this log line any more — there is no caller's sentence to append, because no
      // caller is called (`channel.ts`, ChannelInit) — so this is the whole of what a departure leaves.
      const log = await r.log();
      assertStringIncludes(
        log,
        "the last page left (no viewers left)",
        "a silence that is a DECISION and a silence that is a bug look identical from outside: " +
          log,
      );
      assert(
        !log.includes("NOTIFY_WHEN_IDLE"),
        "the viewer's own words for a call that no longer happens are still in the log: " + log,
      );
      // WHAT MUST STILL HAPPEN, because "do not wake my owner" is not "go away": a page that comes back
      // finds the file it left, on a channel nobody had to restart.
      const again = await r.browser();
      again.send("ready");
      const back3 = await again.next("the answer to a RETURNING page", (f) => f.action === "show");
      assertEquals(again.got[back3].data.version, 1, "the version it left");
      assertEquals(again.got[back3].data.display, "loom/tiny.ts", "and the file it left");
      assertEquals(r.pushes(), [], "and the return is not a notification either");
    },
  );
});

// ── 4. PDF ────────────────────────────────────────────────────────────────────────────────────────────

Deno.test("app viewer: a PDF is carried byte-identical, and loomd's header now says application/pdf", async () => {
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
      // A PDF IS an asset, so its registration's bytes changed: loomd's version moved.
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
      // Both sides now say PDF. The app knows it from the file and says so in its descriptor; loomd types
      // an asset from its EXTENSION (`contentType` in `loomd/apps.ts`) and, since the commit that closed
      // this, has a `pdf` entry. Before it, the route answered `application/octet-stream` and Chrome
      // DOWNLOADED the file instead of rendering it, so `page/app.js` fetched the bytes and handed its
      // <embed> a `blob:` URL built from the type it already knew.
      //
      // These two assertions are why that workaround could be deleted safely, and they are what stops it
      // coming back: remove `pdf` from loomd's table and the header assertion fails HERE, naming the
      // cause, rather than showing up as a browser silently downloading a file six months from now.
      assertEquals(cur.mime, "application/pdf", "what the APP knows, in its own descriptor");
      assertEquals(
        res.headers.get("content-type"),
        "application/pdf",
        "what LOOMD says, from the extension — the two agree, so no blob: URL is needed",
      );
      // AND THE WORKAROUND IS GONE, asserted so it cannot creep back: the page points its <embed> at the
      // asset URL like everything else, with no fetch, no Blob and no object URL to revoke.
      const pageJs = await (await r.asset("app.js")).text();
      assert(!pageJs.includes("createObjectURL"), "no blob: URL — loomd's header is correct now");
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
      // Both spellings of "outside", then the one file that cannot fit in a registration at all.
      js(show(join(c.above, "outside.md"), "../outside.md", "huge.pdf")),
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

      r.session.send("now show the file just above the workspace, and then huge.pdf");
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
      // OVER BUDGET: the refusal names the file's size and the limit, which is what makes it actionable.
      assertStringIncludes(said, "huge.pdf is " + 3 * 1024 * 1024 + " bytes");
      assertStringIncludes(said, "this app can carry at most");
      assertStringIncludes(said, "A PDF cannot be truncated");
      assertEquals(
        said.split("refused:").length - 1,
        3,
        "three attempts, three refusals: " + r.tail(),
      );

      // ── and NOTHING HALF-HAPPENED, which is the bug worth catching ──
      // A refusal that still re-registers leaves the human looking at a page that is not the file they
      // asked for and not the file they had. The version is loomd's count of registrations, so it moving
      // at all here means one happened.
      assertEquals(
        (await r.tabs())[APP].version,
        before.version,
        "a refusal registers NOTHING, so loomd's version must not move",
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

// ── 6. TRUNCATION ─────────────────────────────────────────────────────────────────────────────────────

Deno.test("app viewer: a text file too big to carry is TRUNCATED, and the page is told by how much", async () => {
  await withRig(
    (c) => [
      js(mount(c.dir)),
      { final: "MOUNTED" },
      js(show("logs/big.txt")),
      { final: "SHOWN" },
    ],
    async (r) => {
      await r.said("MOUNTED");
      r.session.send("show me logs/big.txt");
      await r.said("SHOWN");
      const cur = await r.current();
      assertEquals(
        cur.kind,
        "code",
        "plain text is still shown, numbered, as its own kind of source",
      );
      const t = cur.truncated;
      assert(
        t,
        "a 2.7 MiB log is past the 2 MiB a text file is carried up to, so it MUST be truncated",
      );
      const size = (await Deno.stat(join(r.dir, "logs", "big.txt"))).size;
      assertEquals(t.ofBytes, size, "of how many bytes: the file's real size");
      assertEquals(
        t.ofLines,
        null,
        "the rest was never read, so the page does not pretend to count it",
      );
      assert(
        t.lines < BIG_LINES && t.lines > 1000,
        "a truncation, not a refusal: " + JSON.stringify(t),
      );
      assert(
        t.bytes <= 2 * 1024 * 1024 && t.bytes < t.ofBytes,
        "and fewer bytes: " + JSON.stringify(t),
      );
      assertEquals(cur.lines, t.lines, "the descriptor counts what it shows");
      // AND IT IS NOT EDITABLE: saving the first 2 MiB back would delete the rest of the file.
      assertEquals(cur.editable, false);
      assertStringIncludes(cur.noEdit, "not editable: the file is");

      // THE PAGE SAYS SO. The sentence is written by the SERVER, because only the server knows whether it
      // read the whole file or a bounded prefix of it.
      assertStringIncludes(t.note, "showing the first " + t.lines + " lines");
      assertStringIncludes(t.note, "The rest is not in this page.");
      // The AGENT is told too, in the result of its own call — otherwise it would report a file as shown.
      assertStringIncludes(r.results(), "TRUNCATED: showing the first " + t.lines);

      // The TEXT stops where the descriptor says it stops: whole lines, from the first.
      assert(
        cur.text.startsWith("line 1: the quick brown fox jumps over the lazy dog\n"),
        cur.text.slice(0, 80),
      );
      assertEquals(
        cur.text.split("\n").length - 1,
        t.lines,
        "whole lines, each ending in its newline",
      );
      assert(
        !cur.text.includes("line " + BIG_LINES + ":"),
        "the last line of the file is NOT in the page, which is the thing being said out loud",
      );

      // ── THE BANNER, with no browser to look at ──
      // This is the one claim a socket cannot see, so it is asserted as the two halves that put the
      // sentence on screen: the descriptor the page draws from carries it (above), and the SERVED page
      // holds the element and the one line that prints it verbatim. If `app.js` ever stops printing it,
      // this fails — which is the property worth pinning, since silence here would be a lie about the
      // file's contents.
      assertStringIncludes(
        await (await r.asset("app.js")).text(),
        'notice.textContent = d.truncated ? "truncated: " + d.truncated.note : "";',
      );
      assertStringIncludes(await (await r.asset("")).text(), 'id="notice"');
    },
  );
});

// ── 7. THE PALETTE ────────────────────────────────────────────────────────────────────────────────────

/**
 * An app must not GUESS the theme, and this is the claim that stops it.
 *
 * Xiaohu opened his first file on 2026-09-24 and got a DARK page inside a light loomd. Both surfaces
 * followed the system and they still disagreed, because a framed document does not see the system: Firefox
 * gives a nested document the EMBEDDER'S used colour scheme as its preference (Media Queries 5), and
 * loomd's panel declared itself dark-only in a stray line under its own "dark light". Measured in the
 * Firefox on this laptop, OS in light mode: panel light, frame dark, the app's own dark hex codes exactly.
 * Chromium does not propagate the preference at all, which is why reading the two stylesheets could not
 * reproduce it.
 *
 * So the fix is not a better guess, it is no guess: loomd publishes its variables at /theme.css and the app
 * LINKS them. What is asserted here is the property, not the pixels — that there is exactly one palette in
 * the system, that the route carrying it is reachable the way a page reaches it, and that the names the app
 * spends are the names loomd defines. The last one is the one that earns its keep: rename a variable in
 * shared/theme.ts and this fails, instead of every app quietly losing its colours.
 *
 * THE STANDALONE TAB is covered by construction rather than by a second test: the href is ABSOLUTE and the
 * route sits above the cookie guard, so the same one line works for a page loomd frames and a page a human
 * opens from the URL show() returned. Both are asserted below — no cookie, and with one.
 */
/**
 * A FILE THAT IS ONE HUGE LINE IS TRUNCATED TOO — the SKILL says a huge TEXT file is truncated, never
 * refused. The fit loop only dropped LINES and stopped at one, so a 3 MiB one-line JSON rendered to ~9 MiB
 * of HTML, went to loomd anyway, and came back as loomd's own size refusal: "could not show".
 */
Deno.test("app viewer: a text file that is ONE huge line is truncated inside the line, not refused", async () => {
  await withRig(
    (
      c,
    ) => [js(mount(c.dir)), { final: "MOUNTED" }, js(show("logs/oneline.json")), {
      final: "SHOWN",
    }],
    async (r) => {
      await r.said("MOUNTED");
      r.session.send("show me logs/oneline.json");
      await r.said("SHOWN");
      const said = r.results();
      assert(
        !said.includes("could not show"),
        "refused instead of truncated: " +
          said.slice(said.indexOf("could not show"), said.indexOf("could not show") + 300),
      );
      const cur = await r.current();
      assertEquals(cur.display, "logs/oneline.json", "the file is on show: " + r.tail());
      const t = cur.truncated;
      assert(t, "3 MiB is past the 2 MiB a text file is carried up to, so it MUST be truncated");
      assertEquals([t.lines, cur.editable], [1, false]);
      assert(
        t.bytes > 100_000 && t.bytes < t.ofBytes,
        "a real prefix of the line: " + JSON.stringify(t),
      );
      assertStringIncludes(t.note, "cut");
      assertStringIncludes(said, "TRUNCATED");
      // The line's head, as TEXT: CodeMirror draws it as characters, so nothing of it is markup.
      assert(cur.text.startsWith('{"k":"<x><x>'), cur.text.slice(0, 40));
    },
  );
});
Deno.test("app viewer: the page wears loomd's palette, published once and linked, never guessed", async () => {
  await withRig(
    (c) => [
      js(mount(c.dir)),
      { final: "MOUNTED" },
    ],
    async (r) => {
      await r.said("MOUNTED");

      // ── what loomd SERVES as the app's page ──
      const page = await (await r.asset("")).text();
      assertStringIncludes(
        page,
        '<link rel="stylesheet" href="/theme.css"',
        "the one line that opts an app into loomd's palette",
      );
      assert(
        !page.includes("prefers-color-scheme"),
        "the app asks the browser nothing about the theme: that question is what got answered differently " +
          "inside the panel than outside it",
      );
      assertEquals(
        page.match(/#[0-9a-fA-F]{3,8}\b/g),
        null,
        "and it holds no colour of its own — a second source of truth IS the bug",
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

      // ── the NAMES the app spends are the names loomd defines ──
      const used = [...new Set([...page.matchAll(/var\((--[a-z0-9-]+)/g)].map((m) => m[1]))].sort();
      assert(
        used.length >= 8,
        "this asserts a mapping, so it has to find one: " + JSON.stringify(used),
      );
      assertEquals(
        used.filter((v) => !THEME_VARS.includes(v)),
        [],
        "every variable the app uses is one loomd publishes (shared/theme.ts), so a rename there fails " +
          "HERE rather than un-theming every app: " + JSON.stringify(THEME_VARS),
      );

      // EVERY PUBLISHED NAME IS PUBLISHED TWICE — once in the dark default and once in the light
      // override. Without this line the mutation that matters most survives: renaming a variable in ONE of
      // loomd's two blocks leaves THEME_VARS (a union of both) unchanged, while every page that spends it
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

      // ── and loomd's own three pages are built from the same string, none of them dark-only ──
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
  };
  return el;
}

/**
 * RUN the page's script against a fake DOM, push it one `show` frame, and hand back what it drew.
 *
 * Every global `page/app.js` touches is a PARAMETER of a `new Function`, so a fake shadows each one —
 * `globalThis` included: shadowing it is what lets a test say "this page is inside a frame"
 * (`globalThis.self !== globalThis.top`) without a browser. The page's one dynamic import (of `code.js`,
 * and through it the CodeMirror bundle) is rewritten to a stub that COUNTS, and the rewrite is asserted.
 */
async function runPage(
  src: string,
  opts: { framed: boolean; href: string; cur: unknown },
): Promise<{
  el: (id: string) => FakeEl;
  body: FakeEl;
  imports: () => number;
  // deno-lint-ignore no-explicit-any
  socket: any;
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
    // THE PAGE RECONNECTS (see app_viewer_edit_test.ts): it listens for `visibilitychange` and retries a
    // dropped socket on a timer, so a fake document needs the two surfaces a browser gives it. The timer
    // is immediate here, which makes the retry land on the next line rather than after a second.
    hidden: false,
    addEventListener: () => {},
  };
  // deno-lint-ignore no-explicit-any
  let socket: any = null;
  // deno-lint-ignore no-explicit-any
  function FakeSocket(this: any, u: string) {
    this.url = u;
    this.readyState = 1;
    this.send = () => {};
    socket = this;
  }
  FakeSocket.OPEN = 1;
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
  const here = {};
  const glob = opts.framed ? { self: here, top: {} } : { self: here, top: here };
  new Function(
    "document",
    "location",
    "WebSocket",
    "globalThis",
    "addEventListener",
    "setTimeout",
    "clearTimeout",
    "loadStub",
    src.replace(imp, "return loadStub();"),
  )(
    document,
    { origin: url.origin, pathname: url.pathname, href: opts.href },
    FakeSocket,
    glob,
    () => {},
    (fn: () => void) => (fn(), 0),
    () => {},
    () => (imports++, Promise.resolve(stub)),
  );
  socket.onmessage({ data: JSON.stringify({ action: "show", data: opts.cur }) });
  for (let i = 0; i < 20; i++) await Promise.resolve();
  return { el, body, socket, imports: () => imports };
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
 * WHY THIS TEST EXISTS: "it seems that, file viewer does not work for pdf files" (2026-09-24, in loomd's
 * PANEL). The bytes were right and the header was right — claim 4 above had already pinned both — and the
 * page still showed nothing, because loomd frames an app with
 *
 *     <iframe id="appframe" title="app" sandbox="allow-scripts allow-forms allow-same-origin">
 *
 * and a sandboxed browsing context has the SANDBOXED PLUGINS FLAG set, with no token in the HTML spec
 * that unsets it. Chrome's PDF viewer is a plugin (PDFium via MimeHandlerView), so the old `<embed>` drew
 * an empty box and logged `Failed to load '...' as a plugin, because the frame into which the plugin is
 * loading is sandboxed` — a console line no human reads, which is why the report quoted no error.
 *
 * MEASURED 2026-09-24, Chrome 153 and Firefox 152, this app's real bytes behind loomd's real frame markup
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
 *      a link: the same sandbox grants no allow-popups, so a link asking for a new tab is blocked —
 *      measured with a real trusted click, which opened nothing and logged the refusal
 *   3. IN A TAB the caveat stays off, because there the PDF renders
 *   4. THE PREMISE, read off loomd's own page: the app frame is sandboxed and grants no popups. Relax
 *      that (a per-app capability, a weaker default) and this fails — which is the moment to revisit the
 *      caveat rather than leave the page apologising for something that got fixed.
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
      const pageJs = await (await r.asset("app.js")).text();

      // ── 1. the element, in the markup loomd serves ──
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
        "NOT A LINK anywhere: the app frame's sandbox grants no allow-popups, so a link asking for a new " +
          "tab is blocked inside it and the control would be dead — a URL to copy is the honest one",
      );

      // ── 2. the caveat, IN THE PANEL: the script is run, not grepped ──
      const framed = await runPage(pageJs, {
        framed: true,
        // The `?v=` is loomd's: `openApp` re-points the frame at the app whenever its version bumps.
        href: "http://127.0.0.1:7791/a/ws1/app/viewer/?v=3",
        cur: PDF_CUR,
      });
      assertEquals(
        framed.el("pdf").attrs.src,
        "doc.pdf?v=3",
        "the asset itself, whose header loomd types as application/pdf — no blob: URL",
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
        /#hint\s*\{[^}]*display:\s*none/.test(page),
        "hidden until something turns it on, or every file would come with a PDF caveat",
      );
      assertEquals(
        framed.el("hinturl").textContent,
        "http://127.0.0.1:7791/a/ws1/app/viewer/",
        "with this page's URL to open in a tab, and WITHOUT loomd's ?v= on the end of it",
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

      // ── and it goes away when the next file is not a PDF, over the socket the panel page holds ──
      framed.socket.onmessage({
        data: JSON.stringify({
          action: "show",
          data: {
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
        }),
      });
      for (let i = 0; i < 20; i++) await Promise.resolve();
      assert(!framed.el("hint").classes.has("on"), "a markdown file needs no PDF caveat");
      assertEquals(framed.imports(), 1, "positive control: a text file DOES import code.js");
      assertEquals(
        framed.el("pdf").attrs.src,
        "about:blank",
        "and the PDF is navigated away: dropping an <iframe>'s src leaves the old document loaded",
      );

      // ── 4. the premise, from loomd's own page ──
      assertStringIncludes(
        PAGE,
        'sandbox="allow-scripts allow-forms allow-same-origin"',
        "the app frame is sandboxed, which is WHY a plugin cannot load in it",
      );
      assert(
        !/sandbox="[^"]*allow-popups/.test(PAGE),
        "and grants no allow-popups, which is why the caveat is text and not a link",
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
      // THE LABEL IS THE CUT, NOT THE REFUSAL: loomd refuses a title over its cap, so a viewer that
      // handed over the whole name would not register at all -- and the file would not open.
      assertEquals(
        tab.title,
        LONG_TITLE,
        "head, an ellipsis, tail -- 64 characters, both ends kept",
      );
      assert(
        (tab.title ?? "").length <= 64,
        "what was registered must fit the cap loomd enforces",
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
 * A CLICK ON A MARKDOWN LINK, from the server's side, over the real loomd (card t20261009-184950-2ba3).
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
      b.send("ready", { id: "fresh" });
      await b.next("the file on show", (f) => f.action === "show" && f.data?.id === "fresh");

      // THE HREF IS THE PAGE'S, THE RESOLUTION IS THE SERVER'S: `../loom/tiny.ts` written in `docs/hello.md`
      // is the workspace's `loom/tiny.ts`, handed to the page as an ordinary `show`.
      b.send("open", { id: "l1", href: "../loom/tiny.ts" });
      const linked = await b.next(
        "the linked file",
        (f) => f.action === "show" && f.data?.display === "loom/tiny.ts",
      );
      assertEquals(b.got[linked].data.text, TINY_TS, "the bytes are the linked file's");
      assertEquals(
        b.got[linked].data.by,
        "link",
        "the page is told a link opened it, not the agent",
      );

      // A URL IS NOT A FILE. The refusal is the page's own sentence, and it promises nothing: this app
      // follows no URL at all, and says what a URL is and where it can be copied from instead.
      b.send("open", { id: "l2", href: "https://example.com/x" });
      const url = await b.next("the refusal", (f) => f.action === "error" && f.data?.id === "l2");
      assertStringIncludes(b.got[url].data.reason, "is a URL, not a file in this workspace");
      assertStringIncludes(b.got[url].data.reason, "copied from");
      assertStringIncludes(b.got[url].data.reason, "https://example.com/x");

      // AND OUT OF THE WORKSPACE IS THE ANSWER A PATH GETS: the fixture that lives above the workspace is
      // not reachable from a link either.
      b.send("open", { id: "l3", href: "../../outside.md" });
      const out = await b.next(
        "the refusal for a link out of the tree",
        (f) => f.action === "error" && f.data?.id === "l3",
      );
      assertStringIncludes(b.got[out].data.reason, "outside this viewer's workspace");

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
  const html = await Deno.readTextFile(LIB + "page/index.html");
  // The slice ends at `#meta {`: the `#facts, #ver` selector list went with the version span (2026-10-20),
  // and a boundary naming a `#facts` rule whose position is free is a slice that can come back empty.
  const head = html.slice(html.indexOf("#head1 {"), html.indexOf("#meta {"));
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

  const meta = html.slice(html.indexOf("#meta {"), html.indexOf("#facts {"));
  assertStringIncludes(
    meta,
    "justify-content: flex-start",
    "and the facts start under it, not at the right",
  );
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
