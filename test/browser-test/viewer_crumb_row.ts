/**
 * **THE TYPE/SIZE/LINES ROW WENT, AND THE CRUMB TOOK ITS SLOT** — card t20261029-005319-a681, measured at
 * 390x844 in a real Chrome, in BOTH colour schemes, against the page as it was.
 *
 * The row that said "Markdown · 7.6 KiB · 120 lines" carried nothing a reader asked for; the crumb carries
 * where they are. So the crumb moves UP out of its own band into that row, the header is two rows instead
 * of three, and this script is what says so with numbers rather than a screenshot alone:
 *
 *   1. NO `#facts` ELEMENT AT ALL — not hidden, gone, with no writer left behind it;
 *   2. THE CRUMB IS IN THE HEADER, in the slot the facts line had: same top, same left, one line;
 *   3. THE CRUMB IS ONE LINE THAT SCROLLS — a chain too long for 366px overflows sideways and never wraps
 *      into a thin column, which is the rule the facts line carried and the only thing it was good for;
 *   4. NOTHING ELSE MOVED: the title and the path occupy the same rect, to the pixel, on the old page and
 *      the new one — and the page is SHORTER by exactly the band the crumb used to sit in;
 *   5. the same holds with `prefers-color-scheme: dark`, which is the second screenshot.
 *
 * WHAT IS REAL: Chrome, a real origin, the app's own `index.html`/`app.js`/`code.js`/bundle and loombot's own
 * `theme.css` (from `shared/theme.ts`). WHAT IS FAKE: the app server — a `Deno.serve` that answers
 * `__event` with one markdown `show` frame that carries a chain. The OLD page is served from the commit
 * this branch was cut from (`git show <base>:...`), so "nothing else moved" is a comparison, not a claim.
 *
 *     deno run -A test/browser-test/viewer_crumb_row.ts [--evidence <dir>]
 * Exits non-zero if any claim is false. NOT part of `deno test`: it needs Chrome.
 */
import { evaluate, launchChrome, navigate, screenshot, until } from "./cdp.ts";
import { THEME_CSS } from "../../shared/theme.ts";

const args = Deno.args;
const at = args.indexOf("--evidence");
const EVIDENCE = at >= 0 ? args[at + 1] : "test/browser-test/evidence-crumb-row";
await Deno.mkdir(EVIDENCE, { recursive: true });

/** THE PAGE AS IT WAS: the commit this branch was cut from. Both files come out of git, not a copy. */
const BASE = "a8a4745b535dc709071f83ff9da03801496e558d";
const PAGE = new URL("../../loom/library/file-viewer/assets/", import.meta.url).pathname;
const REL = "loom/library/file-viewer/page/";

function fromGit(name: string): string | null {
  const out = new Deno.Command("git", {
    args: ["show", BASE + ":" + REL + name],
    stdout: "piped",
    stderr: "null",
  }).outputSync();
  return out.success ? new TextDecoder().decode(out.stdout) : null;
}

const NEW_PAGE: Record<string, string> = {
  "index.html": await Deno.readTextFile(PAGE + "index.html"),
  "app.js": await Deno.readTextFile(PAGE + "app.js"),
  "code.js": await Deno.readTextFile(PAGE + "code.js"),
  "codemirror.js": await Deno.readTextFile(PAGE + "codemirror.js"),
  // THE PAGE'S OWN SHEET: since 938ca78e (2026-11-09) the viewer's rules live in `assets/viewer.css`, not in
  // index.html — a rig that does not serve it measures an unstyled page (a 456px header, ink rgb(0,0,0)).
  "viewer.css": await Deno.readTextFile(PAGE + "viewer.css"),
};
const OLD_PAGE: Record<string, string> = {
  "index.html": fromGit("index.html") ?? "",
  "app.js": fromGit("app.js") ?? "",
  "code.js": NEW_PAGE["code.js"],
  "codemirror.js": NEW_PAGE["codemirror.js"],
};
const haveOld = OLD_PAGE["index.html"] !== "" && OLD_PAGE["app.js"] !== "";

// ── the frame: one markdown file, with a chain long enough to overrun a 366px row ───────────────────────
const MD_TEXT = "# The crumb's row\n\nBody text under the header, so the page is a page.\n";
const MD_HTML = '<h1 id="the-crumbs-row">The crumb\'s row</h1>\n' +
  "<p>Body text under the header, so the page is a page.</p>";
const CHAIN = [
  { name: "Workspace", path: "/w" },
  { name: "loom", path: "/w/loom" },
  { name: "documentation", path: "/w/loom/documentation" },
  { name: "guides", path: "/w/loom/documentation/guides" },
  { name: "writing", path: "/w/loom/documentation/guides/writing" },
];
const frame = () => ({
  version: 1,
  kind: "markdown",
  path: "/w/loom/documentation/guides/writing/kept.md",
  display: "documentation/guides/writing/kept.md",
  crumbs: CHAIN,
  text: MD_TEXT,
  html: MD_HTML,
  hash: "h1",
  bytes: MD_TEXT.length,
  lines: 3,
  editable: true,
  noEdit: "",
  line: null,
  by: "agent",
});

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const server = Deno.serve({ port: 0, hostname: "127.0.0.1" }, async (req) => {
  const path = new URL(req.url).pathname;
  /** WHICH PAGE: `/old/...` is the tree this branch was cut from, `/new/...` is what this branch does. */
  const page = path.startsWith("/old/") ? OLD_PAGE : NEW_PAGE;
  if (req.method === "POST" && path.endsWith("/__event")) {
    let sent: { event?: string } = {};
    try {
      sent = JSON.parse(await req.text());
    } catch { /* a broken body answers like a broken body: an ack below */ }
    const event = String(sent.event ?? "");
    if (event === "ready" || event === "reload" || event === "open_path") {
      return json(200, { action: "show", data: frame() });
    }
    return json(200, { action: "ack", data: {} });
  }
  // THE PAGE ITSELF: `/session/<session>/app/<name>/` — loombot's own shape, and the only URL that serves html.
  if (/\/session\/[^/]+\/app\/[^/]+\/?$/.test(path)) {
    return new Response(page["index.html"], {
      headers: { "content-type": "text/html; charset=utf-8" },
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
  // loombot serves its palette here; `shared/theme.ts` is that sheet, so both schemes are the real ones.
  // The OLD page links `/theme.css`; since d696060c (2026-12-12) the page links `/assets/theme.css`.
  if (path === "/theme.css" || path === "/assets/theme.css") {
    return new Response(THEME_CSS, { headers: { "content-type": "text/css" } });
  }
  return new Response("no such file in this rig", { status: 404 });
});
const origin = "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port;
const url = (which: "new" | "old", v: string) =>
  origin + "/" + which + "/session/w1/app/viewer/?v=" + v;

const claims: { claim: string; ok: boolean; saw: unknown; want: unknown }[] = [];
function check(claim: string, saw: unknown, want: unknown): void {
  const ok = typeof want === "function"
    ? (want as (s: unknown) => boolean)(saw)
    : JSON.stringify(saw) === JSON.stringify(want);
  claims.push({ claim, ok, saw, want: typeof want === "function" ? "<predicate>" : want });
}

/** WHAT IS ON THE PAGE, asked of the page: rects to the pixel, the crumb's own line box, the header's rows. */
const LOOK = `(() => {
  const box = (id) => {
    const e = document.getElementById(id);
    if (!e) return null;
    const b = e.getBoundingClientRect();
    return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) };
  };
  const header = document.querySelector("header");
  const hb = header.getBoundingClientRect();
  const crumb = document.getElementById("crumb");
  const cb = crumb ? crumb.getBoundingClientRect() : null;
  const cs = crumb ? getComputedStyle(crumb) : null;
  const head1 = document.getElementById("head1").getBoundingClientRect();
  const bodyCss = getComputedStyle(document.body);
  const links = [...document.querySelectorAll('link[rel="stylesheet"]')];
  return {
    sheets: links.map((l) => l.getAttribute("href") + ":" + (l.sheet ? l.sheet.cssRules.length > 0 : false)),
    facts: document.getElementById("facts") !== null,
    title: box("title"),
    path: box("path"),
    head1: box("head1"),
    factsBox: box("facts"),
    crumb: cb ? { x: Math.round(cb.x), y: Math.round(cb.y), w: Math.round(cb.width), h: Math.round(cb.height) } : null,
    crumbInHeader: crumb ? !!crumb.closest("header") : false,
    crumbBelowTheTitleRow: cb ? Math.round(cb.y) >= Math.round(head1.bottom) - 1 : false,
    crumbLineRects: crumb ? crumb.getClientRects().length : 0,
    crumbBox: crumb
      ? { scrollWidth: crumb.scrollWidth, clientWidth: crumb.clientWidth,
          scrollHeight: crumb.scrollHeight, clientHeight: crumb.clientHeight }
      : null,
    crumbWhiteSpace: cs ? cs.whiteSpace : null,
    crumbOverflowX: cs ? cs.overflowX : null,
    crumbSegments: crumb ? [...crumb.children].map((c) => c.textContent) : [],
    header: { y: Math.round(hb.y), h: Math.round(hb.height), bottom: Math.round(hb.bottom) },
    headerText: header.textContent.replace(/\\s+/g, " ").trim(),
    mainTop: Math.round(document.querySelector("main").getBoundingClientRect().y),
    scheme: matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light",
    ink: bodyCss.color,
    paper: bodyCss.backgroundColor,
  };
})()`;

const chrome = await launchChrome({ width: 390, height: 844 });
const rows: Record<string, Record<string, unknown>> = {};
let exitCode = 0;
try {
  for (const scheme of ["light", "dark"] as const) {
    await chrome.cdp.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-color-scheme", value: scheme }],
    });
    for (const which of haveOld ? (["old", "new"] as const) : (["new"] as const)) {
      // NO CARRIED-OVER READ: the two pages share an origin and a session key, so a record the other one
      // wrote would be painted here and this pass would measure the wrong document.
      // (the FIRST pass runs it on `about:blank`, where the store is denied — hence the try.)
      await evaluate(chrome, "try { localStorage.clear(); } catch { /* no origin yet */ }");
      await navigate(chrome, url(which, scheme));
      // **THE FRAME'S CHROME, ALL OF IT.** The crumb is drawn before the CodeMirror import; the facts line
      // the OLD page writes comes AFTER it — so waiting on the crumb alone measured that page mid-paint
      // (an empty second row, `main` 34px too high) and would have reported a layout that never existed.
      await until(
        chrome,
        `(() => {
          const c = document.getElementById("crumb");
          const f = document.getElementById("facts");
          return !!c && c.classList.contains("on") && (f === null || f.textContent.trim() !== "");
        })()`,
        { what: which + "/" + scheme + ": the chain, and every row the page has, drawn" },
      );
      rows[which + "-" + scheme] = await evaluate<Record<string, unknown>>(chrome, LOOK);
      await screenshot(chrome, EVIDENCE + "/" + which + "-390x844-" + scheme + ".png");
    }
  }

  const n = rows["new-light"], d = rows["new-dark"];
  const o = rows["old-light"];

  // ── 0. THE COMPARISON HAS BOTH SIDES: claims 2 and 4 are measured against the old page, so no old page is
  // a failure, not a skipped claim (a claim judged against nothing is a claim that cannot fail).
  check("0. the OLD page came out of git at " + BASE.slice(0, 8), haveOld, true);
  check(
    "0. and the old page drew its facts line (the slot claim 2 measures against)",
    !!(o && o.factsBox),
    true,
  );

  // ── 0. THE PAGE IS THE STYLED PAGE: every sheet it links arrived and holds rules, in both passes ─────────
  // Without this, a sheet the rig forgot to serve measures as a layout defect (it did: 2026-12-17).
  for (const key of ["new-light", "new-dark"]) {
    const sheets = rows[key].sheets as string[];
    check("0. " + key + ": the page links stylesheets", sheets.length > 0, true);
    check(
      "0. " + key + ": every linked sheet loaded with rules",
      sheets.filter((s) => !s.endsWith(":true")),
      [],
    );
  }

  // ── 1. THE ROW IS GONE, not hidden ───────────────────────────────────────────────────────────────────
  check("1. no #facts element in the document", n.facts, false);
  check(
    "1. and the header never says a size or a line count",
    /KiB|\d+ lines/.test(String(n.headerText)),
    false,
  );

  // ── 2. THE CRUMB IS IN THE HEADER, IN THAT SLOT ──────────────────────────────────────────────────────
  check("2. the crumb is inside <header>", n.crumbInHeader, true);
  check("2. it sits on the row UNDER the title/path row", n.crumbBelowTheTitleRow, true);
  if (haveOld && o && o.factsBox) {
    check(
      "2. its top is the facts line's top, to the pixel (the slot it took)",
      (n.crumb as Record<string, number>).y - (o.factsBox as Record<string, number>).y,
      0,
    );
    check(
      "2. its left edge is the facts line's left edge",
      (n.crumb as Record<string, number>).x - (o.factsBox as Record<string, number>).x,
      0,
    );
  }

  // ── 3. ONE LINE THAT SCROLLS, NEVER A THIN COLUMN ────────────────────────────────────────────────────
  check("3. the crumb is one line box", n.crumbLineRects, 1);
  check("3. its rule is nowrap + horizontal scroll", [n.crumbWhiteSpace, n.crumbOverflowX], [
    "nowrap",
    "auto",
  ]);
  check(
    "3. a chain longer than the row overflows SIDEWAYS",
    (n.crumbBox as Record<string, number>).scrollWidth >
      (n.crumbBox as Record<string, number>).clientWidth,
    true,
  );
  check(
    "3. and it did NOT grow taller to fit (no wrap)",
    (n.crumbBox as Record<string, number>).scrollHeight <=
      (n.crumbBox as Record<string, number>).clientHeight + 1,
    true,
  );
  check("3. it lost none of the chain's names", n.crumbSegments, [
    "Workspace",
    "/",
    "loom",
    "/",
    "documentation",
    "/",
    "guides",
    "/",
    "writing",
  ]);

  // ── 4. NOTHING ELSE MOVED, AND THE PAGE IS SHORTER BY THE BAND ───────────────────────────────────────
  if (haveOld) {
    check("4. the TITLE is the same rect on both pages", n.title, o.title);
    check("4. the PATH is the same rect on both pages", n.path, o.path);
    check(
      "4. the first row is the same height",
      (n.head1 as Record<string, number>).h,
      (o.head1 as Record<string, number>).h,
    );
    check("4. the header keeps its own height (title row + the row under it)", n.header, o.header);
    check(
      "4. main starts HIGHER: the crumb's band is gone",
      Number(n.mainTop) < Number(o.mainTop),
      true,
    );
    check(
      "4. higher by exactly the band the crumb used to fill",
      Number(o.mainTop) - Number(n.mainTop),
      (o.crumb as Record<string, number>).h,
    );
    check(
      "4. and the crumb now fits the header's own row",
      (n.crumb as Record<string, number>).h <
        (o.crumb as Record<string, number>).h,
      true,
    );
  }

  // ── 5. THE SAME PAGE IN DARK, with the palette really changing ───────────────────────────────────────
  check("5. the second pass really rendered dark", [d.scheme, n.scheme], ["dark", "light"]);
  check("5. the two schemes paint different ink", d.ink !== n.ink, true);
  check("5. the dark pass has no facts element either", d.facts, false);
  check("5. the dark crumb is in the header, one line", [d.crumbInHeader, d.crumbLineRects], [
    true,
    1,
  ]);
  check(
    "5. and its rect is the light one's (a scheme is a colour, not a layout)",
    d.crumb,
    n.crumb,
  );
  check("5. the dark title and path are where the light ones are", [d.title, d.path], [
    n.title,
    n.path,
  ]);

  for (const [key, r] of Object.entries(rows)) {
    console.log(
      key.padEnd(12),
      "header",
      JSON.stringify(r.header),
      "main",
      r.mainTop,
      "crumb",
      JSON.stringify(r.crumb),
      "facts",
      r.facts ? JSON.stringify(r.factsBox) : "none",
      "ink",
      r.ink,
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
    "\n" + (claims.length - failed) + "/" + claims.length + " claims, screenshots in " + EVIDENCE,
  );
  if (failed) exitCode = 1;
} catch (e) {
  // ONE LINE, NOT A STACK: the rig never reached its claims, and the reason is the whole verdict.
  console.log(
    "FAILED: the rig did not reach its claims: " + (e instanceof Error ? e.message : String(e)),
  );
  exitCode = 1;
} finally {
  await chrome.stop();
  await chrome.removeProfile();
  await server.shutdown();
}
// AN EXPLICIT EXIT EITHER WAY, and only AFTER the finally: an exit inside the try skipped chrome.stop() and
// left a headless Chrome standing (found 2026-12-17: it made folder_check.ts refuse to start), while a
// natural end waits ~60 s on something under cdp.ts.
Deno.exit(exitCode);
