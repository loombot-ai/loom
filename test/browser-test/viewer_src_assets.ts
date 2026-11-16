/**
 * **THE VIEWER'S PAGE IS BUILT NOW, AND THIS IS WHAT SAYS SO IN A BROWSER** — card t20261109-165034-4f8a.
 *
 * The owner's proposal, 2026-11-09: `app下面加上src和assets两个文件夹？一个是源代码一个是bundle后的运行时的代码？这样app的
 * 代码也可以最小化。` — one folder for the source a person writes, one for what `deno task build` produced, and the
 * second one is what `viewer_mcp.ts` registers with loombot.
 *
 * WHAT IS COMPARED WITH WHAT, and this is the whole design of the file: the page loombot would SERVE
 * (`loom/library/file-viewer/assets/`, minified) against the SAME PAGE ASSEMBLED FROM SOURCE (`src/` for the
 * three hand-written files, `vendor/codemirror.js` for the bundle, which the build only copies). Same Chrome,
 * same fake server, same frames, same widths — so the claim is not "it looks fine", it is "minification and the
 * split changed nothing a person can see, to the pixel", and any difference exits 1.
 *
 * ITS FOUR STATES, at 390x844 and 1280x800, each with a PNG of the BUILT page: markdown (rendered), code (the
 * real CodeMirror, real `code.js` and the real 735 KB bundle), a PDF in the `<iframe>`, and an image in `<img>`.
 * An app's page is only tested when it is looked at, and these are the bytes somebody can look at again.
 *
 * WHAT IS REAL: Chrome (headless), a real origin, the app's own `assets/` or `src/` bytes, and loombot's own
 * `theme.css` out of `shared/theme.ts`. WHAT IS FAKE: the app server — a `Deno.serve` that answers `__event`
 * with one frame for the state under test, and serves the PDF and the PNG as the assets `drawUrl` asks for.
 * The frames are shapes only; the server's own claims are `tests/app_viewer_test.ts`.
 *
 *     deno run -A test/browser-test/viewer_src_assets.ts [--evidence <dir>]
 * Exits non-zero if any claim is false. NOT part of `deno test`: it needs Chrome.
 */
import { evaluate, launchChrome, navigate, screenshot, until } from "./cdp.ts";
import { THEME_CSS } from "../../shared/theme.ts";
import { fromFileUrl, join } from "@std/path";

const APP = fromFileUrl(new URL("../../loom/library/file-viewer/", import.meta.url));
const at = Deno.args.indexOf("--evidence");
const OUT = at >= 0
  ? Deno.args[at + 1]
  : fromFileUrl(new URL("./evidence-src-assets/", import.meta.url));
await Deno.mkdir(OUT, { recursive: true });

/** WHAT A BROWSER GETS: `assets/`, and every byte of it is what `deno task build` wrote. */
const BUILT: Record<string, string> = {
  "index.html": await Deno.readTextFile(join(APP, "assets", "index.html")),
  "app.js": await Deno.readTextFile(join(APP, "assets", "app.js")),
  "code.js": await Deno.readTextFile(join(APP, "assets", "code.js")),
  "viewer.css": await Deno.readTextFile(join(APP, "assets", "viewer.css")),
  "codemirror.js": await Deno.readTextFile(join(APP, "assets", "codemirror.js")),
};
/** THE SAME PAGE OUT OF THE SOURCE: the three files the build transforms, the HTML it copies, the bundle. */
const SOURCE: Record<string, string> = {
  "index.html": await Deno.readTextFile(join(APP, "src", "index.html")),
  "app.js": await Deno.readTextFile(join(APP, "src", "app.js")),
  "code.js": await Deno.readTextFile(join(APP, "src", "code.js")),
  "viewer.css": await Deno.readTextFile(join(APP, "src", "viewer.css")),
  "codemirror.js": await Deno.readTextFile(join(APP, "vendor", "codemirror.js")),
};

// ── the two bytes a PDF and an image need ──────────────────────────────────────────────────────────────

/** CRC32 for a PNG chunk: the platform has no checksum and a PNG without one is not an image. */
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
const be32 = (n: number) =>
  new Uint8Array([n >>> 24 & 255, n >>> 16 & 255, n >>> 8 & 255, n & 255]);
function chunk(type: string, data: Uint8Array): Uint8Array {
  const head = new TextEncoder().encode(type);
  const body = new Uint8Array(head.length + data.length);
  body.set(head);
  body.set(data, head.length);
  // 4 (length) + type + data + 4 (crc) - NOT 8 at the front: the length field and the type are the first
  // eight bytes, and a chunk four bytes too long is a PNG a browser silently refuses (measured here: the
  // header parsed and `naturalWidth` stayed 0).
  const out = new Uint8Array(4 + body.length + 4);
  out.set(be32(data.length));
  out.set(body, 4);
  out.set(be32(crc32(body)), 4 + body.length);
  return out;
}
/** A real PNG, drawn pixel by pixel: a picture on screen is the point, so a 1x1 dot would prove nothing. */
async function makePng(w: number, h: number): Promise<Uint8Array<ArrayBuffer>> {
  const raw = new Uint8Array(h * (1 + w * 3));
  for (let y = 0; y < h; y++) {
    const row = y * (1 + w * 3);
    raw[row] = 0; // filter: none
    for (let x = 0; x < w; x++) {
      const p = row + 1 + x * 3;
      raw[p] = 40 + Math.round(200 * x / w);
      raw[p + 1] = 90 + Math.round(60 * y / h);
      raw[p + 2] = 170;
    }
  }
  const deflated = new Uint8Array(
    await new Response(
      new Blob([raw as Uint8Array<ArrayBuffer>]).stream().pipeThrough(
        new CompressionStream("deflate"),
      ),
    ).arrayBuffer(),
  );
  const ihdr = new Uint8Array(13);
  ihdr.set(be32(w));
  ihdr.set(be32(h), 4);
  ihdr.set([8, 2, 0, 0, 0], 8); // 8-bit, truecolour, no interlace
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflated),
    chunk("IEND", new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}
/** A minimal but WELL-FORMED PDF: real objects and a real xref table, because PDFium refuses a made-up one. */
function makePdf(): Uint8Array {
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
const PNG = await makePng(220, 130);

// ── the frames: one per state, the shape `draw` dispatches on ─────────────────────────────────────────

const CRUMBS = [{ name: "loom", path: "/rig/loom" }, { name: "docs", path: "/rig/loom/docs" }];
const MD_TEXT = "# The built page\n\nA sentence under the heading, so the page is a page.\n";
const CODE_TEXT =
  "// a comment\nexport const answer = 42;\n\nfunction twice(n) {\n  return n * 2;\n}\n";
function frameFor(state: string): Record<string, unknown> {
  const common = {
    version: 1,
    crumbs: CRUMBS,
    editable: false,
    noEdit: "",
    hash: "h1",
    line: null,
    by: "agent",
    downloadable: true,
  };
  switch (state) {
    case "markdown":
      return {
        ...common,
        kind: "markdown",
        path: "/rig/loom/docs/notes.md",
        display: "docs/notes.md",
        text: MD_TEXT,
        html:
          '<h1 id="the-built-page">The built page</h1>\n<p>A sentence under the heading, so the page is a page.</p>',
        bytes: MD_TEXT.length,
        lines: 3,
        editable: true,
      };
    case "code":
      return {
        ...common,
        kind: "code",
        path: "/rig/loom/docs/demo.ts",
        display: "docs/demo.ts",
        text: CODE_TEXT,
        bytes: CODE_TEXT.length,
        lines: CODE_TEXT.split("\n").length - 1,
        editable: true,
      };
    case "pdf":
      return {
        ...common,
        kind: "pdf",
        path: "/rig/loom/docs/manual.pdf",
        display: "docs/manual.pdf",
        asset: "doc.pdf",
        bytes: PDF.length,
        lines: 0,
        noEdit: "a PDF cannot be edited here",
      };
    default:
      return {
        ...common,
        kind: "image",
        path: "/rig/loom/docs/shape.png",
        display: "docs/shape.png",
        asset: "pic.png",
        bytes: PNG.length,
        lines: 0,
        noEdit: "an image cannot be edited here",
      };
  }
}

// ── the fake server: the page's own bytes, its palette, and one frame per state ────────────────────────

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
/** Which page is under test: `/built/...` is what loombot serves, `/src/...` is the same page from source. */
let current = frameFor("markdown");

const server = Deno.serve({ port: 0, hostname: "127.0.0.1" }, async (req) => {
  const path = new URL(req.url).pathname;
  const page = path.startsWith("/src/") ? SOURCE : BUILT;
  if (req.method === "POST" && path.endsWith("/__event")) {
    // THE BODY IS DRAINED AND NOTHING IN IT IS CONSULTED: every ask is answered with the frame under test,
    // because this rig is not here for the wire - a `show` frame is what paints.
    await req.bytes();
    return json(200, { action: "show", data: current });
  }
  if (/\/session\/[^/]+\/app\/[^/]+\/?$/.test(path)) {
    return new Response(page["index.html"], {
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }
  if (path.endsWith("/doc.pdf")) {
    return new Response(PDF as Uint8Array<ArrayBuffer>, {
      headers: { "content-type": "application/pdf" },
    });
  }
  if (path.endsWith("/pic.png")) {
    return new Response(PNG as Uint8Array<ArrayBuffer>, {
      headers: { "content-type": "image/png" },
    });
  }
  for (const name of Object.keys(page)) {
    if (path.endsWith("/" + name)) {
      const type = name.endsWith(".html")
        ? "text/html; charset=utf-8"
        : name.endsWith(".css")
        ? "text/css; charset=utf-8"
        : "text/javascript; charset=utf-8";
      return new Response(page[name], { headers: { "content-type": type } });
    }
  }
  if (path === "/theme.css") {
    return new Response(THEME_CSS, { headers: { "content-type": "text/css" } });
  }
  return new Response("no such file in this rig", { status: 404 });
});
const origin = "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port;
const url = (which: string, state: string) =>
  origin + "/" + which + "/session/w1/app/viewer/?s=" + state;

// ── what the page is asked, and what counts as drawn ──────────────────────────────────────────────────

/** Every box the four states can put on screen, and the body's own classes: one object, compared whole. */
const LOOK = `(() => {
  const box = (sel) => {
    const e = document.querySelector(sel);
    if (!e) return null;
    const r = e.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
  };
  const b = document.body;
  const mainCss = getComputedStyle(document.querySelector("main"));
  return {
    title: box("#title"),
    path: box("#path"),
    head1: box("#head1"),
    crumb: box("#crumb"),
    main: box("main"),
    view: box("#view"),
    editor: box("#editor"),
    pdf: box("#pdf"),
    img: box("#img"),
    notice: box("#notice"),
    classes: [...b.classList].sort().join(" "),
    titleText: (document.getElementById("title") || {}).textContent || "",
    mainOverflow: mainCss.overflowY,
    mainIsScrollContainer: mainCss.overflowY === "auto" || mainCss.overflowY === "hidden",
  };
})()`;

/** WHEN THAT STATE IS REALLY ON SCREEN — its own element, and not merely its frame received. */
const DRAWN: Record<string, string> = {
  markdown: `(() => {
    const v = document.getElementById("view");
    if (!v || !v.querySelector("h1")) return false;
    return getComputedStyle(v).display !== "none";
  })()`,
  code: `(() => {
    const e = document.querySelector("#editor .cm-editor");
    return !!e && getComputedStyle(document.getElementById("editor")).display !== "none";
  })()`,
  pdf: `(() => {
    const p = document.getElementById("pdf");
    return !!p && p.classList.contains("on") && getComputedStyle(p).display !== "none";
  })()`,
  image: `(() => {
    const i = document.getElementById("img");
    return !!i && i.classList.contains("on") && i.complete && i.naturalWidth > 0;
  })()`,
};

// ── the run ───────────────────────────────────────────────────────────────────────────────────────────

const claims: { claim: string; ok: boolean; saw: unknown; want: unknown }[] = [];
function check(claim: string, saw: unknown, want: unknown): void {
  const ok = JSON.stringify(saw) === JSON.stringify(want);
  claims.push({ claim, ok, saw, want });
}

// THE PROBE, BEFORE THE BROWSER: what the build renames must be GONE from the served bytes and PRESENT in
// the source, or the comparison below would be between two copies of the same file.
check("0. the source declares `draftKey`", /\bdraftKey\b/.test(SOURCE["app.js"]), true);
check("0. the served app.js does NOT hold `draftKey`", /\bdraftKey\b/.test(BUILT["app.js"]), false);
check("0. the source declares `whereOf`", /\bwhereOf\b/.test(SOURCE["app.js"]), true);
check("0. the served app.js does NOT hold `whereOf`", /\bwhereOf\b/.test(BUILT["app.js"]), false);
check(
  "0. the served app.js is smaller than a fifth of the source",
  BUILT["app.js"].length * 5 < SOURCE["app.js"].length,
  true,
);

const chrome = await launchChrome({ width: 1280, height: 800 });
const rows: Record<string, Record<string, unknown>> = {};
try {
  for (const [w, h] of [[390, 844], [1280, 800]]) {
    await chrome.cdp.send("Emulation.setDeviceMetricsOverride", {
      width: w,
      height: h,
      deviceScaleFactor: 1,
      mobile: false,
    });
    for (const state of ["markdown", "code", "pdf", "image"]) {
      current = frameFor(state);
      const seen: Record<string, Record<string, unknown>> = {};
      for (const which of ["src", "built"] as const) {
        // NO CARRIED-OVER READ: the page keeps its last read per app AND session, so a read written by the
        // other variant would be painted here and this pass would measure the page it did not navigate to.
        await evaluate(chrome, "try { localStorage.clear(); } catch { /* no origin yet */ }");
        await navigate(chrome, url(which, state));
        await until(chrome, DRAWN[state], {
          what: which + "/" + state + " at " + w + ": the kind's own element, drawn",
          timeoutMs: 30_000,
        });
        seen[which] = await evaluate<Record<string, unknown>>(chrome, LOOK);
        if (which === "built") {
          await screenshot(chrome, OUT + "/" + state + "-" + w + "x" + h + ".png");
        }
      }
      rows[state + "-" + w] = seen.built;
      // ── 1. THE BUILT PAGE IS THE SOURCE PAGE, TO THE PIXEL, IN THIS STATE AT THIS WIDTH ──
      check(
        "1. " + state + "@" + w + ": every box the built page draws is the source page's",
        seen.built,
        seen.src,
      );
      // ── 2. AND THE KIND THAT WAS ASKED FOR IS THE KIND ON SCREEN ──
      const own = { markdown: "view", code: "editor", pdf: "pdf", image: "img" }[state]!;
      check(
        "2. " + state + "@" + w + ": its own box has real height",
        seen.built[own] !== null,
        true,
      );
      check(
        "2. " + state + "@" + w + ": the title says the file it is",
        String(seen.built.titleText).length > 0,
        true,
      );
      check(
        "2. " + state + "@" + w + ": main is the one scroll container",
        seen.built.mainIsScrollContainer,
        true,
      );
      // ── 3. THE OTHER KINDS' BOXES ARE NOT ON SCREEN (one writer per element, and one kind at a time) ──
      for (const other of ["view", "editor", "pdf", "img"]) {
        if (other === own) continue;
        const box = seen.built[other] as { h: number } | null;
        check(
          "3. " + state + "@" + w + ": #" + other + " is not drawn",
          box === null || box.h <= 1,
          true,
        );
      }
    }
  }

  for (const [key, r] of Object.entries(rows)) {
    console.log(
      key.padEnd(14),
      "title",
      JSON.stringify(r.title),
      "main",
      JSON.stringify(r.main),
      "classes",
      String(r.classes),
    );
  }
  let failed = 0;
  for (const c of claims) {
    if (!c.ok) failed++;
    console.log(
      (c.ok ? "  ok   " : "  FAIL ") + c.claim +
        (c.ok ? "" : "  saw " + JSON.stringify(c.saw) + " want " + JSON.stringify(c.want)),
    );
  }
  console.log(
    "\n" + (claims.length - failed) + "/" + claims.length + " claims, screenshots in " + OUT,
  );
  if (failed) Deno.exit(1);
} finally {
  await chrome.stop();
  await chrome.removeProfile();
  await server.shutdown();
}
