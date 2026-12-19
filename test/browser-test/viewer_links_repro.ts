// rig: local
/**
 * **A MARKDOWN LINK IN THE FILE VIEWER, PRESSED IN A REAL BROWSER** — the two defects of 2026-11-02:
 * an external URL that cannot be opened, and a link that is not drawn as one.
 *
 * WHAT IS REAL HERE, and it is everything except the model: `serveRegistry` (loombot's own HTTP surface, its
 * own routes, its own auth), a session opened THROUGH the registry so its bridge carries loombot's app
 * layer, the real `viewer_mcp.ts` registering itself the way an agent starts it, the app's own
 * `index.html`/`app.js` bytes, loombot's panel page (`/session/<id>`) with the app in the panel's sandboxed frame,
 * and Chrome over CDP with a REAL mouse press per link. WHAT IS FAKE: the provider, which is
 * `scripted:` — `mount` then `show`, so the file is on the page without a model turn.
 *
 * WHY NOT THE OWNER'S RUNNING loombot: `/session/<id>/app/<viewer>/` at 127.0.0.1:7777 answers 401 to any browser
 * that holds no device session, and a session is minted only by pairing (a code printed on loombot's own
 * terminal). The server code, routes and page bytes below are that same build; what differs is the port
 * and the device table.
 *
 *     deno run -A test/browser-test/viewer_links_repro.ts --expect before|after --evidence <dir>
 *
 * `--expect after` is the default. `--expect before` passes only if the defect is there (both links drawn as plain text, the external one
 * refused, no new target); `--expect after` passes only if it is not. Exits non-zero when a claim is false,
 * and always writes `report.json` plus one PNG per step.
 */
import { join } from "@std/path";
import { AUTH, authedFetch, sessionCookie } from "../../tests/authed.ts";
import { Registry } from "../../loombot/registry.ts";
import { serveRegistry } from "../../loombot/serve.ts";
import { DEFAULT_MAX_CONTEXT } from "../../loom/worker/rollout.ts";
import {
  evaluate,
  launchChrome,
  navigate,
  press,
  pressSelector,
  screenshot,
  setCookie,
  until,
} from "./lib/cdp.ts";
import { evidence as evidenceDir, judged } from "./lib/rig.ts";

const args = Deno.args;
const flag = (name: string): string | undefined => {
  const at = args.indexOf(name);
  return at < 0 ? undefined : args[at + 1];
};
const evidence = await evidenceDir("viewer-links");
// THE FIX IS IN, so a bare run claims it (`after`); `before` is for a tree from before it, `report` only reads.
const expect = flag("--expect") ?? "after";
const APP = "viewer";
/** One fixed scope: the session cookie's NAME carries a hash of it. */
const SCOPE = "/viewer-links-repro";
const LIB = decodeURIComponent(
  new URL("../../loom/library/file-viewer/", import.meta.url).pathname,
);
const VIEWER_MCP = join(LIB, "viewer_mcp.ts");

/**
 * THE FILE ON SHOW, and it carries one of each kind plus one nothing may follow: the internal link is the
 * behaviour that must not change, the external one is the defect, and `javascript:` is the url the
 * renderer's allowlist already refuses (it must stay refused).
 */
const LINKS_MD = [
  "# Links",
  "",
  "An internal one: [other](./other.md)",
  "",
  "An external one: [example](https://example.com/)",
  "",
  "A refused one: [click me](javascript:alert(1))",
  "",
].join("\n");
const OTHER_MD = "# Other\n\nYou arrived at the other file.\n";

type Step = Record<string, unknown>;
const js = (code: string): Step => ({ tool: "repl_run", args: { code } });

/** One anchor as the browser sees it, measured from the TOP page's coordinates. */
interface Anchor {
  text: string;
  outer: string;
  href: string | null;
  dataHref: string | null;
  target: string | null;
  rel: string | null;
  /** `getComputedStyle` of this anchor, in the app frame's own window. */
  color: string;
  decoration: string;
  cursor: string;
  /** Where a real mouse press lands, in the top document's viewport. */
  at: { x: number; y: number };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main(): Promise<void> {
  await Deno.mkdir(evidence, { recursive: true });
  const above = await Deno.makeTempDir({ prefix: "loom-viewer-links-" });
  const home = join(above, "home");
  const dir = join(above, "workspace");
  await Deno.mkdir(join(home, ".loom"), { recursive: true });
  await Deno.mkdir(join(dir, "docs"), { recursive: true });
  await Deno.writeTextFile(join(dir, "docs", "links.md"), LINKS_MD);
  await Deno.writeTextFile(join(dir, "docs", "other.md"), OTHER_MD);

  const scriptFile = join(above, "script.json");
  const registry = new Registry({
    home,
    sessionOptions: () => ({
      maxContext: DEFAULT_MAX_CONTEXT,
      workdir: "",
      provider: "scripted:" + scriptFile,
      task: "put a file with links on the page",
      mode: "interactive" as const,
      addDirs: [LIB],
      rolloutTtlSec: 180,
    }),
  });
  const reg = registry.create(dir);
  if (!reg.ok) throw new Error(reg.reason);
  const id = reg.sess.id;
  const server = serveRegistry(registry, 0, { ...AUTH, scope: SCOPE });
  const host = "127.0.0.1:" + (server.addr as Deno.NetAddr).port;
  await Deno.writeTextFile(
    scriptFile,
    JSON.stringify([
      js(
        [
          'const added = await startWorker.mcp("' + APP + '", "deno", [',
          '  "run", "-A", ' + JSON.stringify(VIEWER_MCP) + ",",
          '  "--root", ' + JSON.stringify(dir) + ",",
          "]);",
          "return added;",
        ].join("\n"),
      ),
      js("return (await workers." + APP + '.show({ path: "docs/links.md" })).text;'),
    ]),
  );

  // OPENING THE SESSION IS WHAT RUNS THE SCRIPT: the turn mounts the viewer and shows the file.
  await registry.open(id);
  const base = "http://" + host + "/session/" + id + "/app/" + encodeURIComponent(APP);
  const report: Record<string, unknown> = { host, id, expect };
  let chrome: Awaited<ReturnType<typeof launchChrome>> | undefined;
  try {
    // THE APP MUST BE A PLAYER BEFORE A PAGE CAN HEAR ANYTHING FROM IT.
    const tabs = async () => {
      const res = await authedFetch("http://" + host + "/session/" + id + "/apps", SCOPE);
      const body = await res.json() as { apps: Array<{ id: string; player: boolean }> };
      return body.apps.find((a) => a.id === APP);
    };
    let tab = await tabs();
    for (let i = 0; i < 300 && !tab?.player; i++) {
      await sleep(100);
      tab = await tabs();
    }
    if (!tab?.player) {
      throw new Error("the viewer never registered a player: " + JSON.stringify(await tabs()));
    }
    // AND ITS FRAME IS BUILT: the `ready` answer is what the page draws, so asking it here proves the
    // server has the rendering before the browser arrives (it re-asks on load; this is a precondition).
    const ready = await authedFetch(base + "/__event", SCOPE, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ event: "ready", data: { page: "pg-repro" } }),
    });
    const frame = await ready.json() as { kind: string; display: string; html?: string };
    report.serverFrame = { kind: frame.kind, display: frame.display, html: frame.html };

    // ── THE BROWSER, on the panel page, with the session cookie planted first ──
    chrome = await launchChrome({ width: 1100, height: 900 });
    const [name, value] = (await sessionCookie(SCOPE)).split(/=(.*)/s);
    await setCookie(chrome, { name, value, domain: "127.0.0.1", secure: false, httpOnly: true });
    await navigate(chrome, "http://" + host + "/session/" + id);
    await until(chrome, "!!document.querySelector('#tabs a.tab')", {
      what: "the app's tab in the strip",
      timeoutMs: 30_000,
    });
    // THE STRIP IS A MENU NOW (#appmenubtn -> #appmenu -> #tabs), so opening the app is the two presses
    // a person makes: the button, then the row.
    await pressSelector(chrome, "#appmenubtn");
    await until(
      chrome,
      "(() => { const a = document.querySelector('#tabs a.tab');" +
        " if (!a) return false; const r = a.getBoundingClientRect();" +
        " return r.width > 0 && r.height > 0; })()",
      { what: "the app's row in the Apps menu, visible", timeoutMs: 30_000 },
    );
    await screenshot(chrome, join(evidence, "00-panel-tab.png"));
    await pressSelector(chrome, "#tabs a.tab");
    try {
      await until(
        chrome,
        "(() => { const f = document.querySelector('#appframes iframe'); if (!f) return false;" +
          " const d = f.contentDocument; return !!(d && d.querySelector('#view.md a')); })()",
        { what: "the app frame's rendered markdown", timeoutMs: 30_000 },
      );
    } catch (e) {
      // WHAT THE FRAME ACTUALLY IS, so a failed run says why instead of timing out quietly.
      const seen = await evaluate<string>(
        chrome,
        "(() => { const f = document.querySelector('#appframes iframe');" +
          " if (!f) return 'no iframe in #appframes';" +
          " const d = f.contentDocument;" +
          " return JSON.stringify({ src: f.src, hidden: f.hidden, sandbox: f.getAttribute('sandbox')," +
          " ready: d ? d.readyState : null," +
          " body: d && d.body ? d.body.textContent.slice(0, 300) : null }); })()",
      );
      throw new Error("the frame is " + seen + " (" + (e as Error).message + ")");
    }

    /** Every anchor in the frame, with the style the browser actually applies to it. */
    const anchors = async (): Promise<Anchor[]> => {
      const r = await evaluate<{ anchors: Anchor[]; body: { color: string; decoration: string } }>(
        chrome!,
        "(() => {" +
          " const f = document.querySelector('#appframes iframe');" +
          " const d = f.contentDocument, w = f.contentWindow, fr = f.getBoundingClientRect();" +
          " const out = [];" +
          " d.querySelectorAll('#view.md a').forEach((a) => {" +
          "  const r = a.getBoundingClientRect(), cs = w.getComputedStyle(a);" +
          "  out.push({ text: a.textContent, outer: a.outerHTML.slice(0, 240)," +
          "   href: a.getAttribute('href'), dataHref: a.getAttribute('data-href')," +
          "   target: a.getAttribute('target'), rel: a.getAttribute('rel')," +
          "   color: cs.color, decoration: cs.textDecorationLine, cursor: cs.cursor," +
          "   at: { x: fr.left + r.left + r.width / 2, y: fr.top + r.top + r.height / 2 } });" +
          " });" +
          " const body = w.getComputedStyle(d.body);" +
          " return { anchors: out, body: { color: body.color, decoration: body.textDecorationLine } };" +
          "})()",
      );
      report.bodyStyle = r.body;
      return r.anchors;
    };

    const first = await anchors();
    report.anchors = first;
    await screenshot(chrome, join(evidence, "01-links-on-screen.png"));

    // ── THE EXTERNAL LINK, PRESSED ──
    const ext = first.find((a) => a.text === "example");
    if (!ext) throw new Error("no external anchor was drawn: " + JSON.stringify(first));
    const pagesBefore = await pageTargets(chrome);
    // A REAL PRESS at the anchor's own centre, in the parent's coordinates -- the frame is same-origin, so
    // its box and the anchor's box are measured in one document's pixels.
    await press(chrome, ext.at.x, ext.at.y);
    await sleep(2000);
    const afterExt = {
      status: await frameText(chrome, "#status"),
      note: await frameText(chrome, "#notice"),
      shown: await frameText(chrome, "#title"),
      pages: await pageTargets(chrome),
    };
    report.externalClick = afterExt;
    await screenshot(chrome, join(evidence, "02-after-external-press.png"));
    // AND THE TAB ITSELF, from the other end of the same Chrome: a press that opened a target is one fact,
    // and what that target IS is the one a person sees.
    const newTab = afterExt.pages.find((u) => u.includes("example.com"));
    report.newTabPicture = newTab
      ? await captureOtherTarget(chrome, newTab, join(evidence, "03-the-new-tab.png"))
      : false;

    // ── THE INTERNAL LINK, PRESSED (the behaviour that must not change) ──
    // Back to the file with the links first: the app answers `ready` with what it has on show.
    await navigate(chrome, "http://" + host + "/session/" + id);
    await until(chrome, "!!document.querySelector('#appframes iframe')", { timeoutMs: 30_000 });
    await until(
      chrome,
      "(() => { const d = document.querySelector('#appframes iframe').contentDocument;" +
        " return !!(d && d.querySelector('#view.md a')); })()",
      { what: "the markdown again, after the reload", timeoutMs: 30_000 },
    );
    const again = await anchors();
    report.anchorsAfterReload = again;
    const inner = again.find((a) => a.text === "other");
    if (!inner) throw new Error("no internal anchor was drawn: " + JSON.stringify(again));
    await press(chrome, inner.at.x, inner.at.y);
    await sleep(2000);
    const afterInner = {
      title: await frameText(chrome, "#title"),
      path: await frameText(chrome, "#path"),
      status: await frameText(chrome, "#status"),
      heading: await frameText(chrome, "#view.md h1"),
    };
    report.internalClick = afterInner;
    await screenshot(chrome, join(evidence, "04-after-internal-press.png"));

    // ── WHAT THIS RUN CLAIMS ──
    const failures: string[] = [];
    const claims: Array<[string, boolean]> = [];
    const styled = (a: Anchor) => a.color !== (report.bodyStyle as { color: string }).color;
    for (const a of first) {
      if (a.text === "click me") {
        claims.push([
          "a url the allowlist refused is drawn as plain text (" + a.outer + ")",
          !a.href,
        ]);
        continue;
      }
      if (expect === "before") {
        claims.push(["BEFORE: " + a.text + " has no href attribute", a.href === null]);
        claims.push(["BEFORE: " + a.text + " is not link-coloured (" + a.color + ")", !styled(a)]);
        claims.push([
          "BEFORE: " + a.text + " is not underlined (" + a.decoration + ")",
          a.decoration === "none",
        ]);
      } else if (expect === "after") {
        claims.push(["AFTER: " + a.text + " is link-coloured (" + a.color + ")", styled(a)]);
        claims.push([
          "AFTER: " + a.text + " is underlined (" + a.decoration + ")",
          a.decoration.includes("underline"),
        ]);
        claims.push(["AFTER: " + a.text + " has a pointer cursor", a.cursor === "pointer"]);
      }
    }
    if (expect !== "report") {
      const opened = afterExt.pages.filter((p) => !pagesBefore.includes(p));
      const refused = /is a URL, not a file in this workspace/i.test(afterExt.status);
      if (expect === "before") {
        claims.push(["BEFORE: the external press was refused, and the page said so", refused]);
        claims.push(["BEFORE: no new page target was created", opened.length === 0]);
        claims.push([
          "BEFORE: the panel kept its frame (still links.md)",
          afterExt.shown.includes("links.md"),
        ]);
      } else {
        claims.push([
          "AFTER: a new page target was opened at the url",
          opened.some((u) => u.includes("example.com")),
        ]);
        claims.push([
          "AFTER: the app's own frame stayed on links.md",
          afterExt.shown.includes("links.md"),
        ]);
        claims.push(["AFTER: the page printed no refusal (" + afterExt.status + ")", !refused]);
        claims.push([
          "AFTER: the external anchor has target=_blank and rel=noopener noreferrer",
          first.some((a) =>
            a.text === "example" && a.target === "_blank" &&
            a.rel === "noopener noreferrer" && a.href === "https://example.com/"
          ),
        ]);
      }
      claims.push([
        "the internal link still opens the file it names (title " + afterInner.title + ")",
        afterInner.title === "other.md" && (afterInner.heading ?? "").includes("Other"),
      ]);
    }
    for (const [what, ok] of claims) {
      console.log((ok ? "PASS " : "FAIL ") + what);
      if (!ok) failures.push(what);
    }
    report.claims = claims.map(([what, ok]) => ({ what, ok }));
    report.failures = failures;
    await Deno.writeTextFile(join(evidence, "report.json"), JSON.stringify(report, null, 2));
    if (failures.length && expect !== "report") {
      // A VERDICT, NOT A CRASH: exit 1 once the finally below has torn the browser down (a throw read as a crash).
      console.error(failures.length + " claim(s) false:\n  " + failures.join("\n  "));
      Deno.exitCode = 1;
    }
    judged(claims.length);
    console.log("[viewer-links] " + claims.length + " claims, " + failures.length + " false");
  } finally {
    await chrome?.stop().catch(() => {});
    await chrome?.removeProfile().catch(() => {});
    await registry.close(id).catch(() => {});
    await server.shutdown();
    await Deno.remove(above, { recursive: true }).catch(() => {});
  }
}

/** The page targets Chrome knows about, by url — the only witness that a TAB was opened. */
async function pageTargets(chrome: { port: number }): Promise<string[]> {
  const res = await fetch("http://127.0.0.1:" + chrome.port + "/json/list");
  const list = await res.json() as Array<{ type: string; url: string }>;
  return list.filter((t) => t.type === "page").map((t) => t.url);
}

/**
 * PICTURE THE TAB THE PRESS OPENED, over its OWN CDP socket: `launchChrome` attaches to one target, and the
 * tab a link opens is a second one — so this is the only way to photograph what the person got.
 */
async function captureOtherTarget(
  chrome: { port: number },
  url: string,
  path: string,
): Promise<boolean> {
  const res = await fetch("http://127.0.0.1:" + chrome.port + "/json/list");
  const list = await res.json() as Array<{
    type: string;
    url: string;
    webSocketDebuggerUrl: string;
  }>;
  const target = list.find((t) => t.type === "page" && t.url.startsWith(url));
  if (!target) return false;
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error("no CDP socket on the tab that was opened"));
  });
  let next = 1;
  const waiting = new Map<number, (v: Record<string, unknown>) => void>();
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    if (typeof m.id === "number") {
      const done = waiting.get(m.id);
      if (done) {
        waiting.delete(m.id);
        done((m.result ?? {}) as Record<string, unknown>);
      }
    }
  };
  const send = (method: string, params: Record<string, unknown> = {}) =>
    new Promise<Record<string, unknown>>((resolve) => {
      const id = next++;
      waiting.set(id, resolve);
      ws.send(JSON.stringify({ id, method, params }));
    });
  await send("Page.enable");
  await new Promise((r) => setTimeout(r, 1500));
  const shot = await send("Page.captureScreenshot", { format: "png" });
  const bytes = Uint8Array.from(atob(String(shot.data)), (c) => c.charCodeAt(0));
  await Deno.writeFile(path, bytes);
  ws.close();
  return true;
}

/** The text of one element inside the app frame, which is same-origin and therefore readable. */
async function frameText(
  chrome: Awaited<ReturnType<typeof launchChrome>>,
  selector: string,
): Promise<string> {
  return await evaluate<string>(
    chrome,
    "(() => { const f = document.querySelector('#appframes iframe');" +
      " if (!f || !f.contentDocument) return '';" +
      " const el = f.contentDocument.querySelector(" + JSON.stringify(selector) + ");" +
      " return el ? el.textContent.trim() : ''; })()",
  );
}

await main();
