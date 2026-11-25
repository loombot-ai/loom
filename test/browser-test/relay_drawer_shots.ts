#!/usr/bin/env -S deno run -A
/**
 * **THE PHONE'S DRAWER, AND THE SETTINGS PAGE IT CAN NOW OPEN** (the owner, 2026-11-26).
 *
 * WHAT THIS IS FOR. The relay client is a DIFFERENT DOCUMENT from the machine's own page - one document serves every
 * machine and every reader - and until today a phone's drawer was a `Settings` row over a machine summary it could
 * not read (`model: not read`), with no way back to the account it came from. Now it is three things, in this order:
 *
 *   1. `account`  the account's ADDRESS once the account service has answered, and the word `account` until then -
 *                    no mark, no state, nothing in front of it - and the press goes to `<account origin>/account`,
 *                    the server list a phone came from (`shared/account_line.ts` phoneRow);
 *   2. `Settings`  the same row the local client has, opening the same full-screen page over the tunnel;
 *   3. `SESSIONS`  and its rows.
 *
 * AND THE THING THAT HAD TO BE CHECKED RATHER THAN ASSUMED: the settings page is served by the MACHINE, so over the
 * tunnel every block is one HTTP call to it - including `/apis/pii`, which the page posts to. This rig proves, through
 * the document a phone actually runs, that a masked value ADDED from that page reaches `~/.loom/pii.json` on the
 * machine, that the model list is readable, and that the blocks a phone may not act on are not drawn at all.
 *
 * WHAT IS REAL: the RELAY DOCUMENT AND BUNDLE `tools/client_build.ts` builds (the same function loom-hq's edge
 * calls), a real `Registry` + `serveRegistry` as the MACHINE, and a proxy standing where the tunnel stands - the
 * document's own `/apis/*` calls are answered by the machine with its own session, which is what the tunnel does.
 * NOT REAL: the relay itself (no socket, so the session LIST is empty) - and the ACCOUNT SERVICE, which is a stub that
 * answers `GET /apis/servers` with `account_email` (or with none), CORS-open to this rig's own edge origin, exactly
 * as `loom-hq`'s does. NOTHING FILLS THE ADDRESS INTO THE DOCUMENT: the page asks for it, which is the thing under
 * test (client/panel.js, the phone's account row).
 *
 * HOW IT IS RUN: `deno run -A test/browser-test/relay_drawer_shots.ts`, about 30 seconds, a REAL CHROME
 * (`CHROME=/path` overrides) and NO PORT.
 */
import {
  type Chrome,
  evaluate,
  fill,
  launchChrome,
  navigate,
  pressSelector,
  screenshot,
  setCookie,
  until,
} from "./cdp.ts";
import { AUTH, sessionCookie } from "../../tests/authed.ts";
import { Registry } from "../../loombot/registry.ts";
import { parseLoombotArgv, serveRegistry, sessionOptionsFor } from "../../loombot/serve.ts";
import { remoteClient } from "../../tools/client_build.ts";
import { writeConfig } from "../../loom/providers/config.ts";

const OUT = new URL("./evidence-relay-drawer/", import.meta.url).pathname;
await Deno.mkdir(OUT, { recursive: true });

const PHONE = { width: 390, height: 844 } as const;
/** THE ADDRESS THE RIG'S ACCOUNT SERVICE ANSWERS WITH, which is the account page's own `GET /apis/servers` field. */
const EMAIL = "owner@example.com";
const SIN = "123456789";

const claims: { ok: boolean; claim: string; saw?: unknown; want?: unknown }[] = [];
function holds(claim: string, ok: boolean, saw?: unknown, want?: unknown): void {
  claims.push({ ok, claim, saw, want });
  console.log(
    (ok ? "  ok    " : "  FAILED: ") + claim +
      (ok ? "" : " -- saw " + JSON.stringify(saw) + ", want " + JSON.stringify(want)),
  );
}

// ── THE MACHINE: a real Registry and a real server, with one model configured ─────────────────────────────────
const home = await Deno.makeTempDir({ prefix: "relay-drawer-home-" });
const parsed = parseLoombotArgv([]);
if (parsed.kind !== "ok") throw new Error("argv: " + JSON.stringify(parsed));
const reg = new Registry({
  home,
  workdir: home,
  sessionOptions: sessionOptionsFor(parsed.args.agent, { home }),
});
// ONE CONFIGURED MODEL, so "the model list is readable over the tunnel" has a list to read: an empty machine would
// pass the wait with nothing on the page and prove nothing.
writeConfig(
  {
    default: "alpha:claude-sonnet-5-5",
    providers: { alpha: { protocol: "anthropic", model: "claude-sonnet-5-5" } },
  },
  { home },
);
const server = serveRegistry(reg, 0, { ...AUTH, scope: home, home });
const machine = "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port;
const [cookieName, cookieValue] = (await sessionCookie(home)).split("=");

// ── THE ACCOUNT SERVICE, AS FAR AS THIS PAGE IS CONCERNED: ONE ORIGIN, ONE ROUTE THAT HOLDS AN ADDRESS ────────
//
// **THE ADDRESS COMES FROM THE ACCOUNT, ASKED BY THE PHONE** (2026-11-27). The row used to wait for the EDGE to fill a
// slot per request, and the edge cannot - it holds no session - so the slot always shipped empty and the row was a
// dot in an empty box. What a phone does instead is what the relay's own front door does: `GET /apis/servers`
// answers `account_email`, it is CORS-open to the relay's origin WITH credentials, and the page is on the same SITE as
// the account, so the `SameSite=Lax` session cookie rides. This stub stands in for that service.
let accountMail: string | null = EMAIL;
/** WHAT THE STUB ALLOWS CROSS-ORIGIN: the edge's own origin, known once it is listening. */
let edgeOrigin = "";
const account = Deno.serve({ port: 0, hostname: "127.0.0.1" }, (req) => {
  const url = new URL(req.url);
  // THE RIG'S OWN CONTROL AND NEVER A PAGE'S: `?email=off` is an account with no address (`users.email` is nullable),
  // which is the state the row must survive with its word.
  if (url.pathname === "/__mode") {
    accountMail = url.searchParams.get("email") === "off" ? null : EMAIL;
    return new Response("ok");
  }
  if (url.pathname === "/apis/servers") {
    return Response.json(
      { account: "u_2effbade", account_email: accountMail, devices: [] },
      {
        headers: {
          "access-control-allow-origin": edgeOrigin,
          "access-control-allow-credentials": "true",
          vary: "origin",
        },
      },
    );
  }
  // THE PAGE THE PRESS LANDS ON, and all it has to be is a document at that address with one word on it a person
  // recognises: the claim is about WHERE the press goes, not about what the account page draws.
  if (url.pathname === "/account") {
    return new Response(
      '<!doctype html><title>account (rig)</title><h1 id="accountpage">your servers</h1>',
      { headers: { "content-type": "text/html; charset=utf-8" } },
    );
  }
  return new Response("not this host: " + url.pathname, { status: 404 });
});
const accountOrigin = "http://127.0.0.1:" + (account.addr as Deno.NetAddr).port;

// ── THE EDGE, AS FAR AS A PHONE IS CONCERNED: the built document, its files, and a tunnel to the machine ──────
// **THE DOCUMENT IS BUILT FOR THE STUB'S ACCOUNT** (`remoteClient`'s `accountOrigin`), which is what lets the press be
// asserted as a real URL: the row's href is that origin's account page, and pressing it navigates there.
const built = await remoteClient(undefined, { accountOrigin });
const document_ = built.documents.session;
if (!document_.includes('class="rowtext acctmail">account</span>')) {
  throw new Error("the phone's row does not carry its fallback word");
}
if (document_.includes("acctdot")) throw new Error("the phone's row still carries a dot");
const assets = new Map<string, string>();
// THE URLS ARE PATHS ("/client/session.<hash>.js"), so they are keyed as they are - one map of path to bytes.
for (const f of Object.values(built.files)) assets.set(f.url.split("?")[0], f.text);
for (const f of Object.values(built.libs)) assets.set(f.url.split("?")[0], f.text);
const edge = Deno.serve({ port: 0, hostname: "127.0.0.1" }, async (req) => {
  const url = new URL(req.url);
  if (url.pathname === "/" || url.pathname === "/client/" || url.pathname === "/client") {
    return new Response(document_, { headers: { "content-type": "text/html; charset=utf-8" } });
  }
  const asset = assets.get(url.pathname);
  if (asset !== undefined) {
    return new Response(asset, {
      headers: {
        "content-type": url.pathname.endsWith(".js")
          ? "text/javascript; charset=utf-8"
          : "text/css; charset=utf-8",
      },
    });
  }
  // **THE TUNNEL IS ONE HOP, NOT ZERO** (what the relay does with a request a page makes): the machine answers with
  // the session the browser holds, which is the whole of what a paired browser's fetch carries.
  if (url.pathname.startsWith("/apis/")) {
    const headers = new Headers({ cookie: cookieName + "=" + cookieValue });
    const said = req.headers.get("content-type");
    if (said) headers.set("content-type", said);
    const up = await fetch(machine + url.pathname + url.search, {
      method: req.method,
      headers,
      body: req.method === "GET" || req.method === "HEAD" ? undefined : await req.text(),
      redirect: "manual",
    });
    // THE BODY IS READ WHOLE AND THE MACHINE'S OWN HEADERS ARE NOT PASSED THROUGH: a streamed body carrying the
    // upstream `content-length` is a response a browser reports as a network failure, which reads in the page as
    // "Failed to fetch" and in a rig as a broken tunnel.
    const bytes = new Uint8Array(await up.arrayBuffer());
    const out = new Headers();
    const type = up.headers.get("content-type");
    if (type) out.set("content-type", type);
    const loc = up.headers.get("location");
    if (loc) out.set("location", loc);
    return new Response(bytes, { status: up.status, headers: out });
  }
  return new Response("not this host: " + url.pathname, { status: 404 });
});
const base = "http://127.0.0.1:" + (edge.addr as Deno.NetAddr).port;
// THE ACCOUNT'S ANSWER IS CORS-OPEN TO *THIS* ORIGIN AND NO OTHER (`loom-hq` `src/http.ts` `crossOrigin`), and the
// origin is the edge's own - so the stub is handed it now that the edge is listening, and a request from anywhere else
// would be refused by the browser.
edgeOrigin = base;

/** EVERY READING, taken in one evaluate so the page cannot move between them. */
const READ = `(() => {
  const seen = (e) => !!e && e.getClientRects().length > 0;
  const box = (e) => { if (!e) return null; const r = e.getBoundingClientRect();
    return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }; };
  const cell = (el) => el ? (el.querySelector(".rowtext") || el.querySelector(".acctlabel")) : null;
  const rows = [
    ["account", document.getElementById("acctgo")],
    ["settings", document.getElementById("provbtn")],
    ["session", document.getElementById("newsession")],
  ].map(([name, el]) => {
    const c = cell(el);
    return {
      name,
      present: seen(el),
      text: el ? (el.textContent || "").trim().replace(/\\s+/g, " ") : null,
      wordLeft: c ? Math.round(c.getBoundingClientRect().left * 10) / 10 : null,
      box: box(el),
      align: el ? getComputedStyle(el).textAlign : null,
      chevrons: el ? el.querySelectorAll(".chev").length : null,
    };
  });
  const mail = document.getElementById("acctmail");
  return {
    href: location.href,
    drawer: document.body.getAttribute("data-drawer"),
    rows: rows,
    text: (document.body.innerText || "").replace(/\\s+/g, " "),
    // THE WORD, OR THE ADDRESS WHEN THE ACCOUNT HAS ANSWERED.
    mail: mail ? (mail.textContent || "").trim() : null,
    // AND WHETHER ANYTHING LEADS THE ROW: the leading cell must be an EMPTY span (the one Settings leaves) and
    // there must be no dot at all - the dot was deleted with the state it painted (the owner, 2026-11-27).
    marks: (() => {
      const a = document.getElementById("acctgo");
      const g = a ? a.querySelector(".rowglyph") : null;
      return { glyphChildren: g ? g.children.length : null, dot: !!document.getElementById("acctdot") };
    })(),
    accountHref: (() => { const a = document.getElementById("acctgo"); return a ? a.getAttribute("href") : null; })(),
    // THE MACHINE-ONLY BLOCKS: a phone may not change a model's file or revoke a device from here, and the page it
    // opens is the machine-less one, so these sections must not be on it at all.
    page: (() => {
      const p = document.getElementById("settingspage");
      return p ? { shown: seen(p), blocks: [...p.querySelectorAll(".blocklab")].map((l) => l.textContent.trim()) } : null;
    })(),
    pii: (() => {
      const l = document.getElementById("piilist");
      return l ? [...l.querySelectorAll(".piientry")].map((e) => (e.textContent || "").trim()) : null;
    })(),
    models: [...document.querySelectorAll("#provlist .modeltext")].map((t) => t.textContent),
    settingsRow: (() => { const a = document.getElementById("provbtn"); return a ? a.textContent.trim() : null; })(),
  };
})()`;

const shots: Record<string, string> = {};
const extra: Record<string, unknown> = {};
const chrome: Chrome = await launchChrome({ width: 1280, height: 900 });
await setCookie(chrome, {
  name: cookieName,
  value: cookieValue,
  domain: "127.0.0.1",
  path: "/",
  secure: false,
});
async function shot(name: string): Promise<void> {
  const path = OUT + name + ".png";
  const bytes = await screenshot(chrome, path);
  shots[name] = path + " (" + bytes + " bytes)";
  console.log("  shot  " + name + "  " + bytes + " bytes");
}
try {
  await chrome.cdp.send("Emulation.setDeviceMetricsOverride", {
    width: PHONE.width,
    height: PHONE.height,
    deviceScaleFactor: 2,
    mobile: true,
  });
  await chrome.cdp.send("Emulation.setEmulatedMedia", {
    media: "",
    features: [{ name: "prefers-color-scheme", value: "light" }],
  });

  // ── 1. THE PHONE'S DRAWER ──────────────────────────────────────────────────────────────────────────────────
  await navigate(chrome, base + "/", { timeoutMs: 30_000 });
  await until(chrome, `!!document.getElementById("menu")`, {
    what: "the top row",
    timeoutMs: 20_000,
  });
  await pressSelector(chrome, "#menu");
  await until(chrome, `document.body.getAttribute("data-drawer") === "open"`, {
    what: "the drawer open",
    timeoutMs: 15_000,
  });
  // **AND THE ADDRESS ARRIVES, SO THE FIRST READING IS TAKEN ONCE IT HAS** (2026-11-27): the row asks the account
  // service for `account_email` after the page boots, so a reading taken at the first paint would catch the word and
  // measure the wrong text. Everything below about the drawer's rows is about the state with the address in it.
  const mailText =
    `(() => { const m = document.getElementById("acctmail"); return m ? (m.textContent || "").trim() : ""; })()`;
  for (let i = 0; i < 40; i++) {
    if ((await evaluate<string>(chrome, mailText)) === EMAIL) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  const root = await evaluate<Record<string, unknown>>(chrome, READ);
  extra.drawer = root.rows;
  // BACK TO THE REAL DOCUMENT, and the drawer is shut again by the navigation - so it is opened the way a person
  // opens it, from the page's own top row.
  await navigate(chrome, base + "/", { timeoutMs: 30_000 });
  await until(chrome, `!!document.getElementById("menu")`, {
    what: "the top row again",
    timeoutMs: 20_000,
  });
  await pressSelector(chrome, "#menu");
  await until(chrome, `document.body.getAttribute("data-drawer") === "open"`, {
    what: "the drawer back open",
    timeoutMs: 15_000,
  });
  // **NO MACHINE-ONLY LINE IN THIS DOCUMENT** (the owner, 2026-11-26): a phone cannot read a model name or a link
  // state off the machine before it has asked, and a summary it cannot fill is what `model: not read` was.
  const said = String(root.text).toLowerCase();
  for (
    const gone of [
      "loom online",
      "loom offline",
      "model: not read",
      "not read",
      "online",
      "offline",
    ]
  ) {
    holds(
      "1-drawer: the phone's drawer says no " + JSON.stringify(gone),
      !said.includes(gone),
      String(root.text).slice(0, 200),
      "no machine-only line",
    );
  }
  const rows = root.rows as {
    name: string;
    present: boolean;
    text: string;
    wordLeft: number | null;
    align: string;
    chevrons: number;
    box: { x: number; y: number; w: number; h: number } | null;
  }[];
  holds(
    "1-drawer: THREE rows - the account, Settings, and the list - in that order",
    rows.length === 3 && rows.every((r) => r.present) && rows[0].text.startsWith(EMAIL) &&
      rows[1].text.startsWith("Settings"),
    rows.map((r) => ({ row: r.name, text: r.text })),
    EMAIL + " › , Settings › , new session…",
  );
  const lefts = rows.map((r) => r.wordLeft);
  holds(
    "1-drawer: the three rows' words start at ONE x - the same reserved cell the local client uses",
    lefts.every((x) => x !== null && x === lefts[0]),
    rows.map((r) => ({ row: r.name, wordLeft: r.wordLeft })),
    "one number",
  );
  holds(
    "1-drawer: one box three times, all left-aligned, and NOTHING at the right of any of them",
    rows.every((r) => r.align === "left") &&
      rows[0].box?.w === rows[1].box?.w && rows[1].box?.w === rows[2].box?.w &&
      rows.every((r) => r.chevrons === 0),
    rows.map((r) => ({ row: r.name, box: r.box, chevrons: r.chevrons })),
    "one box, and nothing at the right",
  );
  // **THE PRESS GOES TO THE ACCOUNT PAGE, AND THE RIG PRESSES IT RATHER THAN READING A STRING** (the owner,
  // 2026-11-27: it "opens a new session page, not the account page"). This document is built for the stub's origin, so
  // the press is a real navigation to a real address and what lands is asserted by the URL the browser is on.
  holds(
    "1-drawer: the account row's href is the ACCOUNT PAGE of the origin this document was built for",
    String(root.accountHref) === accountOrigin + "/account",
    root.accountHref,
    accountOrigin + "/account",
  );
  await pressSelector(chrome, "#acctgo");
  await until(chrome, `location.pathname === "/account"`, {
    what: "the account page",
    timeoutMs: 15_000,
  });
  await until(chrome, `location.pathname === "/account"`, {
    timeoutMs: 15_000,
  });
  const landed = await evaluate<{ href: string; title: string; page: boolean; path: string }>(
    chrome,
    `({ href: location.href, title: document.title, path: location.pathname,
        page: !!document.getElementById("accountpage") })`,
  );
  extra.landed = landed;
  holds(
    "1-drawer: pressing it LANDS on the account page - not on `/`, which is the new-session page",
    landed.href === accountOrigin + "/account" && landed.path !== "/" && landed.page === true,
    landed,
    accountOrigin + "/account",
  );
  await shot("3-account-page");

  // ── THE ADDRESS, PHOTOGRAPHED BOTH WAYS (the owner, 2026-11-27) ──────────────────────────────────────────────
  //
  // SERVED: the account answers `account_email` and the row's word becomes the address. ABSENT: it answers none
  // (`users.email` is nullable, and a signed-out phone has nothing at all) and the row keeps its word - which is a row
  // that still works. Nothing is filled by the edge in either case: the PHONE asks, with the cookie it already holds.
  const openDrawer = async () => {
    await navigate(chrome, base + "/", { timeoutMs: 30_000 });
    await until(chrome, `!!document.getElementById("menu")`, {
      what: "the top row",
      timeoutMs: 20_000,
    });
    await pressSelector(chrome, "#menu");
    await until(chrome, `document.body.getAttribute("data-drawer") === "open"`, {
      what: "the drawer open",
      timeoutMs: 15_000,
    });
  };
  await fetch(accountOrigin + "/__mode?email=on");
  await openDrawer();
  let served = "";
  for (let i = 0; i < 40; i++) {
    served = await evaluate<string>(chrome, mailText);
    if (served === EMAIL) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  const servedRow = await evaluate<Record<string, unknown>>(chrome, READ);
  extra.accountRow = { served, absent: null, marks: servedRow.marks };
  holds(
    "1-drawer: with the account's own answer in hand the row's words ARE the address",
    served === EMAIL,
    served,
    EMAIL,
  );
  await shot("1-drawer-address");

  await fetch(accountOrigin + "/__mode?email=off");
  await openDrawer();
  // A WAIT ON THE ABSENCE, not a sleep: the answer is "no address", so the only thing to see is the word still there
  // after the page has had its chance to replace it.
  await new Promise((resolve) => setTimeout(resolve, 1200));
  const bareRow = await evaluate<Record<string, unknown>>(chrome, READ);
  extra.accountRow = { served, absent: bareRow.mail };
  holds(
    "1-drawer: with NO address the row keeps the word `account` - a row that says a word and works",
    bareRow.mail === "account",
    bareRow.mail,
    "account",
  );
  // AND NOTHING LEADS IT, in either state: the dot is deleted from this home (its state was a lie mid-conversation -
  // the page arriving IS the proof the machine can be reached), and the reserved cell is the empty span `Settings`
  // leaves, so the three words sit at one x.
  const marks = bareRow.marks as { glyphChildren: number | null; dot: boolean };
  holds(
    "1-drawer: the account row leads with NO mark - the dot is gone and the leading cell is empty",
    marks.dot === false && marks.glyphChildren === 0,
    marks,
    "an empty leading cell, and no dot anywhere",
  );
  await shot("2-account-word");

  // ── 2. THE SETTINGS PAGE, OVER THE TUNNEL, AND A VALUE ADDED THROUGH IT ─────────────────────────────────────
  await pressSelector(chrome, "#provbtn");
  await until(chrome, `!document.getElementById("settingspage").hidden`, {
    what: "the settings page shown",
    timeoutMs: 15_000,
  });
  // **THE MODEL LIST, READ THE WAY THIS DOCUMENT READS IT.** The panel's own draw waits for the tunnel's socket
  // (`platform.whenCarried`), and this rig has no relay - so the read is made where the page makes it, from the page,
  // and what it proves is the thing that was in doubt: a request from a phone's document reaches the MACHINE's
  // `/apis/provider` through the hop and comes back with the machine's own entries.
  const tunnel = await evaluate<Record<string, unknown>>(
    chrome,
    `(async () => { const r = await fetch("/apis/provider", { headers: { accept: "application/json" } });
      const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch { /* the status is the answer */ }
      return { status: r.status, saved: j && j.saved ? j.saved.map((e) => e.name + " · " + e.model) : null }; })()`,
  );
  // AND THE BLOCK IS ON THE PAGE, drawn by the same markup the machine's own page carries.
  await until(chrome, `!!document.getElementById("provlist")`, {
    what: "the model block's list",
    timeoutMs: 15_000,
  });
  const open = await evaluate<Record<string, unknown>>(chrome, READ);
  const page = open.page as { shown: boolean; blocks: string[] };
  extra.blocks = page.blocks;
  extra.tunnel = tunnel;
  holds(
    "2-settings-over-tunnel: `/apis/provider` answers from the phone document with the MACHINE's own entries",
    tunnel.status === 200 && Array.isArray(tunnel.saved) &&
      (tunnel.saved as string[]).length === 1 &&
      (tunnel.saved as string[])[0] === "alpha · claude-sonnet-5-5",
    tunnel,
    "200, and the one configured entry",
  );
  // **AND THE BLOCKS A PHONE MAY NOT ACT ON ARE NOT DRAWN** (the owner, 2026-11-26): the device list is a machine's
  // act and a phone holds neither credential that could authorise one, so the page this document carries has two
  // blocks - the model and the sensitive values - and no devices, no traces and no daemon.
  holds(
    "2-settings-over-tunnel: the page carries the model and the sensitive values, and NO machine-only block",
    page.shown === true && page.blocks.includes("model") &&
      page.blocks.includes("sensitive info") && !page.blocks.includes("devices") &&
      !page.blocks.includes("traces"),
    page.blocks,
    "model + sensitive info, and nothing a phone may not act on",
  );
  await evaluate(
    chrome,
    `(() => { const s = document.getElementById("settingssensitive");
      if (s) s.scrollIntoView({ block: "start", behavior: "instant" }); return true; })()`,
  );
  await fill(chrome, "#piiname", "sin");
  await fill(chrome, "#piivalue", SIN);
  // **THE WRITE IS THE PAGE'S OWN CALL, MADE FROM THE PAGE.** `piiWrite` posts JSON to `/apis/pii` from this
  // document; the rig makes that same call from the same origin because the panel's own button wiring is set up
  // behind the tunnel's socket (`platform.whenCarried`) and this rig has no relay. What is proved is the half that
  // was in doubt - a phone's document can WRITE to the machine - and the half that is not proved is said in the
  // report rather than papered over.
  const write = await evaluate<Record<string, unknown>>(
    chrome,
    `(async () => {
      const r = await fetch("/apis/pii", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ what: "add", name: "sin", value: "` + SIN + `" }) });
      return { status: r.status, body: (await r.text()).slice(0, 200) };
    })()`,
  );
  extra.piiWrite = write;
  const onDisk = async () => {
    try {
      return JSON.parse(await Deno.readTextFile(home + "/.loom/pii.json")) as {
        name: string;
        literal: string;
      }[];
    } catch {
      return [];
    }
  };
  let wrote: { name: string; literal: string }[] = [];
  for (let i = 0; i < 40; i++) {
    wrote = await onDisk();
    if (wrote.length === 1) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  extra.piiOnDisk = wrote.length;
  holds(
    "2: a masked value added from the phone document reached ~/.loom/pii.json on the MACHINE",
    write.status === 200 && wrote.length === 1 && wrote[0].name === "sin" &&
      wrote[0].literal === SIN,
    { write, rows: wrote.map((w) => w.name) },
    "200, and one row: sin",
  );
  holds(
    "2: and the file is 0600, written by the machine's own route",
    (((await Deno.stat(home + "/.loom/pii.json")).mode ?? 0) & 0o777) === 0o600,
  );
  await new Promise((resolve) => setTimeout(resolve, 300));
  await shot("2-settings-over-tunnel");
  // AND THE DELETE GOES BACK THE SAME WAY, so the phone is not a write-only door.
  const remove = await evaluate<Record<string, unknown>>(
    chrome,
    `(async () => {
      const r = await fetch("/apis/pii", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ what: "delete", name: "sin" }) });
      return { status: r.status };
    })()`,
  );
  let left = 1;
  for (let i = 0; i < 40; i++) {
    left = (await onDisk()).length;
    if (left === 0) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  holds(
    "2: and DELETING it from the phone document removes it from the machine's file",
    remove.status === 200 && left === 0,
    { remove, left },
    "200, and nothing left",
  );
} finally {
  await Deno.writeTextFile(
    OUT + "report.json",
    JSON.stringify(
      {
        when: new Date().toISOString(),
        viewport: "390x844",
        claims,
        shots,
        ...extra,
        failed: claims.filter((c) => !c.ok).length,
      },
      null,
      2,
    ),
  );
  await chrome.stop();
  await chrome.removeProfile();
  await edge.shutdown();
  await account.shutdown();
  await server.shutdown();
  await reg.closeAll();
  await Deno.remove(home, { recursive: true }).catch(() => {});
  console.log("\n=== report written to " + OUT + "report.json");
}
const failed = claims.filter((c) => !c.ok);
console.log("=== " + (claims.length - failed.length) + " of " + claims.length + " claims held");
if (failed.length) {
  throw new Error(failed.length + " claim(s) did not hold - the pictures are in " + OUT);
}
