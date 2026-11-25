#!/usr/bin/env -S deno run -A
/**
 * **THE PHONE'S DRAWER, AND THE SETTINGS PAGE IT CAN NOW OPEN** (the owner, 2026-11-26).
 *
 * WHAT THIS IS FOR. The relay client is a DIFFERENT DOCUMENT from the machine's own page - one document serves every
 * machine and every reader - and until today a phone's drawer was a `Settings` row over a machine summary it could
 * not read (`model: not read`), with no way back to the account it came from. Now it is three things, in this order:
 *
 *   1. `● email ›`   the account: the dot is the reachability and wears NO word, the address is the edge's, and the
 *                    press goes back to the relay's main screen (`shared/account_line.ts` phoneRow);
 *   2. `Settings ›`  the same row the local client has, opening the same full-screen page over the tunnel;
 *   3. `SESSIONS`    and its rows.
 *
 * AND THE THING THAT HAD TO BE CHECKED RATHER THAN ASSUMED: the settings page is served by the MACHINE, so over the
 * tunnel every block is one HTTP call to it - including `/apis/pii`, which the page posts to. This rig proves, through
 * the document a phone actually runs, that a masked value ADDED from that page reaches `~/.loom/pii.json` on the
 * machine, that the model list is readable, and that the blocks a phone may not act on are not drawn at all.
 *
 * WHAT IS REAL: the RELAY DOCUMENT AND BUNDLE `tools/client_build.ts` builds (the same function loom-hq's edge
 * calls), a real `Registry` + `serveRegistry` as the MACHINE, and a proxy standing where the tunnel stands - the
 * document's own `/apis/*` calls are answered by the machine with its own session, which is what the tunnel does.
 * NOT REAL: the relay itself (no socket, so the session LIST is empty), and the edge's per-request fill of the
 * account address - this rig does it, because the fill lives in loom-hq and is not reachable from this tree.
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
/** WHAT THE EDGE WOULD FILL IN, and the reason the row is a slot: one document serves every reader. */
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

// ── THE EDGE, AS FAR AS A PHONE IS CONCERNED: the built document, its files, and a tunnel to the machine ──────
const built = await remoteClient();
const document_ = built.documents.session;
// **THE ADDRESS IS THE EDGE'S PER REQUEST** (`ACCOUNT_EMAIL_SLOT`): the build ships the row with an empty cell, and
// this stands in for the fill loom-hq does - which is the one part of this feature this tree cannot reach.
// **AND THE ROW IS NEVER A LONE DOT** (the owner, 2026-11-27, from his screenshot: a green dot in an otherwise empty
// box). The cell ships with the word "account" in it and the slot beside it; an edge that substitutes writes the
// address into the slot and the page puts it in the cell. Both cases are proved below.
const filledDoc = document_.replace(/data-slot=""/, 'data-slot="' + EMAIL + '"');
if (filledDoc === document_) throw new Error("the phone's row has no address slot to fill");
if (!document_.includes('class="rowtext acctmail"') || !document_.includes(">account</span>")) {
  throw new Error("the phone's row does not carry its fallback word");
}
const assets = new Map<string, string>();
// THE URLS ARE PATHS ("/client/session.<hash>.js"), so they are keyed as they are - one map of path to bytes.
for (const f of Object.values(built.files)) assets.set(f.url.split("?")[0], f.text);
for (const f of Object.values(built.libs)) assets.set(f.url.split("?")[0], f.text);
const edge = Deno.serve({ port: 0, hostname: "127.0.0.1" }, async (req) => {
  const url = new URL(req.url);
  if (url.pathname === "/" || url.pathname === "/client/" || url.pathname === "/client") {
    return new Response(filledDoc, { headers: { "content-type": "text/html; charset=utf-8" } });
  }
  // THE SAME DOCUMENT WITH THE SLOT STILL EMPTY, which is what a phone gets when the edge has not filled it - the
  // state the owner photographed (2026-11-27): a green dot in an otherwise empty box.
  if (url.pathname === "/unfilled") {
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
  const dot = document.getElementById("acctdot");
  return {
    href: location.href,
    drawer: document.body.getAttribute("data-drawer"),
    rows: rows,
    text: (document.body.innerText || "").replace(/\\s+/g, " "),
    dot: dot ? { shown: seen(dot), ink: getComputedStyle(dot).backgroundColor, cls: dot.className,
      label: dot.getAttribute("aria-label") } : null,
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
  const root = await evaluate<Record<string, unknown>>(chrome, READ);
  extra.drawer = root.rows;
  // **THE ACCOUNT ROW IS NEVER A LONE DOT** (the owner, 2026-11-27): with the address in the slot the row's words are
  // the address; with the slot empty they are the fallback word, because a row whose only content is a dot is not a
  // row. Both states, in a browser, one after the other.
  const mailText =
    `(() => { const m = document.getElementById("acctmail"); return m ? (m.textContent || "").trim() : ""; })()`;
  const filledMail = await evaluate<string>(chrome, mailText);
  await navigate(chrome, base + "/unfilled", { timeoutMs: 30_000 });
  await until(chrome, `!!document.getElementById("acctmail")`, {
    what: "the account row on the unfilled document",
    timeoutMs: 20_000,
  });
  await new Promise((resolve) => setTimeout(resolve, 600));
  const bareMail = await evaluate<string>(chrome, mailText);
  extra.accountRow = { filled: filledMail, unfilled: bareMail };
  holds(
    "1-drawer: with the address filled the account row's words ARE the address",
    filledMail === EMAIL,
    filledMail,
    EMAIL,
  );
  holds(
    "1-drawer: with the slot EMPTY the account row still says a word - it is not a lone dot",
    bareMail.length > 0 && bareMail.indexOf("{{") !== 0,
    bareMail,
    "a word",
  );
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
  const dot = root.dot as { shown: boolean; ink: string; cls: string; label: string | null };
  holds(
    "1-drawer: the account row's dot is drawn, says nothing on screen, and carries the fact aloud",
    dot.shown === true && dot.cls.startsWith("acctdot") && (dot.label ?? "").length > 0 &&
      !String(root.text).includes("reachable"),
    dot,
    "a dot, and an aria-label rather than a word",
  );
  holds(
    "1-drawer: the account row goes back to the RELAY'S MAIN SCREEN - a phone is never trapped in one machine",
    String(root.accountHref).startsWith("https://") && String(root.accountHref).endsWith("/"),
    root.accountHref,
    "an absolute address, this account's own",
  );
  await shot("1-drawer");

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
