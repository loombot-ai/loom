// THE REAL-BROWSER CHECK Xiaohu asked for: show(file) renders the file and NO listing;
// show(folder) renders the listing; subdirectory rows click through. Real Chrome, the real page.
import { evaluate, launchChrome, navigate, screenshot, until } from "./cdp.ts";

const PAGE = new URL("../../loom/library/file-viewer/page/", import.meta.url).pathname;

const entry = (name: string, path: string, dir: boolean, extra: Record<string, unknown> = {}) => ({
  name,
  path,
  dir,
  bytes: dir ? 0 : 41000,
  mtime: 1,
  ...extra,
});
const rootListing = {
  kind: "listing",
  path: "/loom",
  display: "loom",
  version: 1,
  editable: false,
  noEdit: "a folder is not a file - the rows below open",
  entries: [
    entry("..", "/loom", true, { up: true }),
    entry("client", "/loom/client", true),
    entry("loomd", "/loom/loomd", true),
    entry("CHANGELOG.md", "/loom/CHANGELOG.md", false),
  ],
  note: "",
};
const clientListing = {
  kind: "listing",
  path: "/loom/client",
  display: "client",
  version: 1,
  editable: false,
  noEdit: "rows open",
  entries: [
    entry("..", "/loom", true, { up: true }),
    entry("panel.js", "/loom/client/panel.js", false),
  ],
  note: "",
};
const mdFrame = {
  kind: "markdown",
  path: "/loom/CHANGELOG.md",
  display: "CHANGELOG.md",
  version: 1,
  text: "# Changelog\n\nhello",
  html: "<h1>Changelog</h1><p>hello</p>",
  hash: "h",
  bytes: 12,
  lines: 3,
  editable: false,
  noEdit: "",
  truncated: null,
  line: null,
  by: "agent",
};
let current: Record<string, unknown> = rootListing;
const clicks: { event: string; path?: string }[] = [];

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const server = Deno.serve({ port: 0, hostname: "127.0.0.1" }, async (req) => {
  const url = new URL(req.url);
  if (req.method === "POST" && url.pathname.endsWith("__event")) {
    const body = await req.json();
    clicks.push({ event: body.event, path: body.data && body.data.path });
    if (body.event === "open_path") {
      const p = String(body.data.path);
      current = p === "/loom/client"
        ? clientListing
        : p === "/loom/client/panel.js"
        ? mdFrame
        : p === "/loom/CHANGELOG.md"
        ? mdFrame
        : rootListing;
    }
    if (body.event === "ready" || body.event === "reload" || body.event === "open_path") {
      return json(200, { action: "show", data: current });
    }
    return json(200, { action: "ack", data: {} });
  }
  for (const name of ["app.js", "code.js", "codemirror.js"]) {
    if (url.pathname.endsWith("/" + name)) {
      return new Response(await Deno.readTextFile(PAGE + name), {
        headers: { "content-type": "text/javascript; charset=utf-8" },
      });
    }
  }
  if (url.pathname.endsWith(".css")) {
    return new Response("", { headers: { "content-type": "text/css" } });
  }
  if (/\/a\/[^/]+\/app\/[^/]+\/?$/.test(url.pathname)) {
    return new Response(await Deno.readTextFile(PAGE + "index.html"), {
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }
  return new Response("no such file in this rig", { status: 404 });
});

const origin = "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port;
const app = (v: string) => origin + "/a/w1/app/viewer/?v=" + v;
const claims: { claim: string; ok: boolean; saw: unknown; want: unknown }[] = [];
const check = (claim: string, saw: unknown, want: unknown) =>
  claims.push({ claim, ok: JSON.stringify(saw) === JSON.stringify(want), saw, want });
const look = `(() => ({
  rows: document.querySelectorAll("#listrows li").length,
  first: (document.querySelector("#listrows li") || {}).textContent || null,
  dirs: document.querySelectorAll("#listrows li[data-dir]").length,
  rendered: document.getElementById('view').innerHTML.length,
  head: (document.getElementById("listdir") || {}).textContent || null,
  listOn: document.getElementById("list").classList.contains("on"),
}))()`;

const chrome = await launchChrome({ width: 700, height: 480 });
await navigate(chrome, app("1"));
await until(chrome, "document.querySelectorAll('#listrows li').length >= 4", { timeoutMs: 5000 });
const look1 = await evaluate<Record<string, unknown>>(chrome, look);
check("show(folder) renders the listing: four rows, dirs, NO markdown", {
  rows: look1.rows,
  dirs: look1.dirs,
  rendered: (look1.rendered as number) > 1000,
}, { rows: 4, dirs: 3, rendered: false });
await screenshot(chrome, "/tmp/folder-1-listing.png");

// CLICK the client/ row: the page sends open_path and redraws onto the nested listing
await evaluate(chrome, `document.querySelector('#listrows li[data-path="/loom/client"]').click()`);
await until(chrome, "document.body.textContent.indexOf('panel.js') !== -1", { timeoutMs: 5000 });
const look2 = await evaluate<Record<string, unknown>>(chrome, look);
check("clicking a subdirectory enters its listing", { head: look2.head, rows: look2.rows }, {
  head: "client",
  rows: 2,
});
await screenshot(chrome, "/tmp/folder-2-nested.png");

// CLICK the file row: the file renders, the listing is gone
await evaluate(
  chrome,
  `document.querySelector('#listrows li[data-path="/loom/client/panel.js"]').click()`,
);
await until(chrome, "document.getElementById('view').innerHTML.length > 50", { timeoutMs: 5000 });
const look3 = await evaluate<Record<string, unknown>>(chrome, look);
console.log("CLICKS " + JSON.stringify(clicks).slice(0, 300));
console.log("L3 " + JSON.stringify(look3).slice(0, 300));
check("clicking a file renders it and the listing leaves the screen", {
  listOn: look3.listOn,
  rendered: (look3.rendered as number) > 50,
}, { listOn: false, rendered: true });
await screenshot(chrome, "/tmp/folder-3-file.png");

// show(file) straight: a fresh navigate delivers the FILE frame first
current = mdFrame;
await navigate(chrome, app("2"));
await until(chrome, "document.getElementById('view').innerHTML.length > 20", { timeoutMs: 5000 });
const look4 = await evaluate<Record<string, unknown>>(chrome, look);
check("show(file) renders the file and shows NO directory", {
  rows: look4.rows,
  rendered: (look4.rendered as number) > 20,
}, { rows: 0, rendered: true });
await screenshot(chrome, "/tmp/folder-4-showfile.png");

await server.shutdown();
let bad = 0;
for (const c of claims) {
  if (!c.ok) bad += 1;
  console.log(
    (c.ok ? "ok  " : "FAIL") + " " + c.claim + (c.ok ? "" : "  saw " + JSON.stringify(c.saw)),
  );
}
console.log(
  bad === 0
    ? "ALL " + claims.length + " CLAIMS HOLD"
    : bad + " of " + claims.length + " CLAIMS FALSE",
);
if (bad) Deno.exit(1);
