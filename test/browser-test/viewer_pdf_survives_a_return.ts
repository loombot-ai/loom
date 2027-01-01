#!/usr/bin/env -S deno run -A
/**
 * **A PDF ON SHOW IS NOT RELOADED WHEN THE PERSON COMES BACK TO THE TAB** — the owner, 2026-11-11:
 * `我切换程序离开浏览器再回来的时候viewer里面的pdf会闪一下`. Commit 57c54556 answered it in `drawUrl` (`?v=` makes
 * "the same document" a string compare, and the same src is not assigned again), and the flash stayed: every
 * draw begins at `resetPaint()`, which pointed the frame at `about:blank` FIRST, so the compare in `drawUrl`
 * could never see the src it was guarding and the PDF reloaded — a flash, and back to page 1 — on every return.
 *
 * WHAT IS MEASURED, three facts per cell, none of them the page's own word for itself: how many times the
 * fake server SERVED the PDF (`cache-control: no-store`, so a reload is a request), every `src` the `#pdf`
 * element was given (the element's own `setAttribute`, wrapped on the instance after the first draw), and
 * every `load` the frame fired. The re-read is CONFIRMED to have happened (the server counts the page's
 * `__event` asks), so "nothing reloaded" is never a pass about a return that asked nothing.
 *
 * THE CELLS:
 *
 *   visibilitychange-event   `document.hidden` overridden, hidden/visible dispatched (the handler, named)
 *   another-tab              a real second tab activated, then this one again (the browser doing it)
 *   version-moved            the file changed while away (`?v=2`): the PDF MUST reload — the positive control
 *
 * WHAT IS REAL: Chrome (headless), the viewer's BUILT page (`assets/`, what loombot serves — run
 * `cd loom/library/file-viewer && deno task build` after changing `src/`). WHAT IS FAKE: the app server, a
 * `Deno.serve` that answers every `__event` with the frame under test, shaped as `viewer_mcp.ts` sends it
 * (`src: asset + "?v=" + version`).
 *
 *     deno run -A test/browser-test/viewer_pdf_survives_a_return.ts [--evidence <dir>]
 * Exits 1 if any claim is false. NOT part of `deno test`: it needs Chrome.
 */
import { evaluate, launchChrome, navigate, until } from "./lib/cdp.ts";
import { evidence } from "./lib/rig.ts";
import { THEME_CSS } from "../../shared/theme.ts";
import { fromFileUrl, join } from "@std/path";

const APP = fromFileUrl(new URL("../../loom/library/file-viewer/assets/", import.meta.url));
const OUT = await evidence("pdf-return");
const PAGE: Record<string, string> = {};
for (const name of ["index.html", "app.js", "code.js", "viewer.css"]) {
  PAGE[name] = await Deno.readTextFile(join(APP, name));
}

/** A minimal but WELL-FORMED PDF: real objects and a real xref table, because PDFium refuses a made-up one. */
function makePdf(): Uint8Array<ArrayBuffer> {
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << >> >>",
    "<< /Length 44 >>\nstream\nBT /F1 18 Tf 20 100 Td (loom viewer) Tj ET\nendstream",
  ];
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let i = 0; i < objs.length; i++) {
    offsets.push(body.length);
    body += (i + 1) + " 0 obj\n" + objs[i] + "\nendobj\n";
  }
  const xref = body.length;
  body += "xref\n0 " + (objs.length + 1) + "\n0000000000 65535 f \n";
  for (const o of offsets) body += String(o).padStart(10, "0") + " 00000 n \n";
  body += "trailer\n<< /Size " + (objs.length + 1) + " /Root 1 0 R >>\nstartxref\n" + xref +
    "\n%%EOF\n";
  return new TextEncoder().encode(body);
}
const PDF = makePdf();

let version = 1;
const frame = () => ({
  version,
  crumbs: [{ name: "docs", path: "/rig/docs" }],
  editable: false,
  noEdit: "a PDF cannot be edited here",
  hash: "h" + version,
  line: null,
  by: "agent",
  downloadable: true,
  kind: "pdf",
  path: "/rig/docs/manual.pdf",
  display: "docs/manual.pdf",
  asset: "doc.pdf",
  src: "doc.pdf?v=" + version,
  mime: "application/pdf",
  text: "",
  bytes: PDF.length,
  lines: 0,
});

const served = { pdf: 0, asks: 0 };
const server = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen() {} }, async (req) => {
  const path = new URL(req.url).pathname;
  if (req.method === "POST" && path.endsWith("/__event")) {
    await req.bytes();
    served.asks++;
    return Response.json({ action: "show", data: frame() });
  }
  if (/\/session\/[^/]+\/app\/[^/]+\/?$/.test(path)) {
    return new Response(PAGE["index.html"], { headers: { "content-type": "text/html" } });
  }
  if (path.endsWith("/doc.pdf")) {
    served.pdf++;
    return new Response(PDF, {
      headers: { "content-type": "application/pdf", "cache-control": "no-store" },
    });
  }
  for (const name of Object.keys(PAGE)) {
    if (path.endsWith("/" + name)) {
      const type = name.endsWith(".css") ? "text/css" : "text/javascript";
      return new Response(PAGE[name], { headers: { "content-type": type } });
    }
  }
  if (path === "/theme.css") {
    return new Response(THEME_CSS, { headers: { "content-type": "text/css" } });
  }
  return new Response("no such file in this rig", { status: 404 });
});
const origin = "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port;

/** THE RECORDER, installed on the element once, after the first draw, and zeroed per cell: every src it
 *  is given, every load. */
const WATCH = `(() => {
  const p = document.getElementById("pdf");
  window.__srcs = [];
  window.__loads = 0;
  if (window.__watching) return true;
  window.__watching = true;
  const own = p.setAttribute.bind(p);
  p.setAttribute = function (k, v) { if (k === "src") window.__srcs.push(String(v)); return own(k, v); };
  p.addEventListener("load", function () { window.__loads++; });
  return true;
})()`;
const READ = `(() => ({
  src: document.getElementById("pdf").getAttribute("src"),
  on: document.getElementById("pdf").classList.contains("on"),
  srcs: window.__srcs, loads: window.__loads, hidden: document.hidden,
}))()`;

type Chrome = Awaited<ReturnType<typeof launchChrome>>;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The handler, named: `document.hidden` overridden, hidden then visible dispatched, the override removed. */
async function syntheticReturn(chrome: Chrome): Promise<void> {
  await evaluate(
    chrome,
    `(() => {
      Object.defineProperty(document, "hidden", { configurable: true, get: function () { return true; } });
      Object.defineProperty(document, "visibilityState", { configurable: true, get: function () { return "hidden"; } });
      document.dispatchEvent(new Event("visibilitychange"));
      return true;
    })()`,
  );
  await sleep(400);
  await evaluate(
    chrome,
    `(() => {
      delete document.hidden; delete document.visibilityState;
      document.dispatchEvent(new Event("visibilitychange"));
      return true;
    })()`,
  );
}

/** The browser doing it: a second tab activated, then this one (the only way back to `visible` headless). */
async function realReturn(chrome: Chrome, self: string): Promise<void> {
  const made = await chrome.cdp.send("Target.createTarget", { url: "about:blank" });
  const other = String((made.result as { targetId?: string }).targetId ?? "");
  await chrome.cdp.send("Target.activateTarget", { targetId: other });
  await sleep(700);
  await chrome.cdp.send("Target.activateTarget", { targetId: self });
  // THE BELT: activation alone is the browser's decision, and headless keeps a background tab hidden.
  await chrome.cdp.send("Page.bringToFront");
  await sleep(300);
  await chrome.cdp.send("Target.closeTarget", { targetId: other });
}

const claims: { claim: string; ok: boolean; saw: unknown; want: unknown }[] = [];
function check(claim: string, saw: unknown, want: unknown): void {
  claims.push({ claim, ok: JSON.stringify(saw) === JSON.stringify(want), saw, want });
}

const chrome = await launchChrome({ width: 1280, height: 800 });
const report: Record<string, unknown> = {};
try {
  await navigate(chrome, origin + "/session/w1/app/viewer/");
  await until(
    chrome,
    `(() => { const p = document.getElementById("pdf"); return !!p && p.classList.contains("on") && p.getAttribute("src") === "doc.pdf?v=1"; })()`,
    { what: "the PDF drawn", timeoutMs: 30_000 },
  );
  await sleep(1500);
  // **BY URL, NOT `type === "page"`**: `launchChrome` opens its own `about:blank` target besides the one this
  // rig navigated, and `find(type === "page")` picked whichever Chrome listed first — on the measuring box
  // the blank one, so `another-tab` never came back visible and the cell measured nothing (10/17, not 17/17).
  const targets = await chrome.cdp.send("Target.getTargets");
  const self = String(
    ((targets.result as { targetInfos?: { targetId: string; type: string; url?: string }[] })
      .targetInfos ?? [])
      .find((t) => t.type === "page" && (t.url ?? "").startsWith(origin))?.targetId ?? "",
  );
  if (!self) throw new Error("no page target at " + origin + " to bring back to the front");

  for (const cell of ["visibilitychange-event", "another-tab", "version-moved"]) {
    await evaluate(chrome, WATCH);
    const before = { ...served };
    if (cell === "version-moved") version = 2;
    if (cell === "another-tab") await realReturn(chrome, self);
    else await syntheticReturn(chrome);
    const t0 = Date.now();
    while (served.asks === before.asks && Date.now() - t0 < 8000) await sleep(100);
    await sleep(2000);
    const seen = await evaluate<
      { src: string; on: boolean; srcs: string[]; loads: number; hidden: boolean }
    >(
      chrome,
      READ,
    );
    const row = {
      ...seen,
      asks: served.asks - before.asks,
      pdfServes: served.pdf - before.pdf,
    };
    report[cell] = row;
    // **A CELL WHOSE PAGE NEVER CAME BACK HAS MEASURED NOTHING**, and the cells after it would be claims
    // about a hidden page (no re-read, so "nothing reloaded" is true about nothing): stop here, by name.
    if (seen.hidden) {
      throw new Error(
        cell +
          ": the page did not become visible again — no cell after this one can measure a return (" +
          JSON.stringify(row) + ")",
      );
    }
    const want = "doc.pdf?v=" + version;
    check(cell + ": the return re-read the file (an ask reached the app)", row.asks > 0, true);
    check(cell + ": the page is visible again", seen.hidden, false);
    check(cell + ": the PDF is on show at " + want, [seen.on, seen.src], [true, want]);
    if (cell === "version-moved") {
      check(cell + ": the changed file was fetched again", row.pdfServes > 0, true);
      check(cell + ": the last src it was given is the new version", seen.srcs.at(-1), want);
    } else {
      check(cell + ": the PDF was NOT fetched again", row.pdfServes, 0);
      check(cell + ": #pdf was given no src at all", seen.srcs, []);
      check(cell + ": the frame did not load again", seen.loads, 0);
    }
  }

  await Deno.writeTextFile(OUT + "/report.json", JSON.stringify(report, null, 2));
  for (const [k, v] of Object.entries(report)) console.log(k.padEnd(24), JSON.stringify(v));
  let failed = 0;
  for (const c of claims) {
    if (!c.ok) failed++;
    console.log(
      (c.ok ? "  ok   " : "  FAIL ") + c.claim +
        (c.ok ? "" : "  saw " + JSON.stringify(c.saw) + " want " + JSON.stringify(c.want)),
    );
  }
  console.log("\n" + (claims.length - failed) + "/" + claims.length + " claims, report in " + OUT);
  if (failed) Deno.exitCode = 1;
} finally {
  await chrome.stop();
  await chrome.removeProfile();
  await server.shutdown();
}
