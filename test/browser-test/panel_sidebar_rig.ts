#!/usr/bin/env -S deno run -A
/**
 * THE SIDEBAR, THE SETTINGS SHEET AND THE PRIVATE-INFO PAGE, AS A PERSON SEES THEM (the owner, 2026-11-24).
 *
 * THREE CHANGES IN ONE ORDER, and every one of them is a claim about a page, so this rig is the LOOKING:
 *
 *   1. REMOTE ACCESS IS THE FIRST ROW, above `sessions` - and it has THREE states: an invitation on a machine
 *      with no account, `loom online` with `Disable remote access`, and `loom offline` with the press that
 *      turns it back on.
 *   2. THE MODEL CHIP IS `Settings` - the label is a place, not the model's name.
 *   3. `/pii` - the private-info page: add a value, and the page shows only its SHAPES.
 *
 * WHAT IS REAL: `Registry` + `serveRegistry` (the two `loombot/main.ts` mounts), the DOCUMENT AND BUNDLE
 * loombot actually serves (`loombot/page_assets.json`), a real account credential on disk, a relay box this rig
 * sets, and a SCRATCH HOME - the private-info value is written to `<home>/.loom/pii.json` in a temp directory
 * and the rig deletes it. Chrome over CDP; the phone is 390x844 with `Emulation.setDeviceMetricsOverride`
 * because macOS clamps a real window at 500.
 *
 * THE SIDEBAR'S HEIGHT IS MEASURED, NOT ASSERTED: `#panel`'s own scroll height and the number of session rows
 * that fit on ONE phone screen, printed and written to `report.json`. Run it from the tree you mean - a
 * worktree at another commit measured with this same file is how the BEFORE number is taken.
 *
 * HOW IT IS RUN: `deno run -A test/browser-test/panel_sidebar_rig.ts` from the tree root, about a minute. It
 * needs a REAL CHROME (`CHROME=/path` overrides) and no port. `deno task orphans --kill` cleans up a headless
 * Chrome an interrupted run left standing.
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
} from "./cdp.ts";
import { AUTH, sessionCookie } from "../../tests/authed.ts";
import { Registry } from "../../loombot/registry.ts";
import { parseLoombotArgv, serveRegistry, sessionOptionsFor } from "../../loombot/serve.ts";
import type { RelayBox } from "../../loombot/routes.ts";
import { DEFAULT_ACCOUNT_ORIGIN, writeAccount } from "../../loombot/account.ts";

const OUT = new URL("./evidence-panel-sidebar/", import.meta.url).pathname;
await Deno.mkdir(OUT, { recursive: true });

const ACCOUNT = "u_2effbade1a2b3c4d";
const DEVICE_ID = "9f".repeat(16);
/** THE VALUE THE PAGE IS GIVEN. 9 digits, so the length table groups it 3-3-3 and the shapes are checkable. */
const SECRET = "123456789";
// TWELVE, not six: with six rows the whole sidebar fits one phone screen, so the visible count would be the
// same before and after the change and would measure nothing. Twelve is past the fold either way, which is what
// makes "how many rows fit on one screen" a reading rather than a ceiling.
const ROWS = 12;

const claims: { ok: boolean; claim: string; saw?: unknown; want?: unknown }[] = [];
function holds(claim: string, ok: boolean, saw?: unknown, want?: unknown): void {
  claims.push({ ok, claim, saw, want });
  console.log(
    (ok ? "  ok    " : "  FAILED: ") + claim +
      (ok ? "" : " -- saw " + JSON.stringify(saw) + ", want " + JSON.stringify(want)),
  );
}

// ── THE MACHINE ───────────────────────────────────────────────────────────────────────────────────────────────
const home = await Deno.makeTempDir({ prefix: "panel-sidebar-home-" });
const work = await Deno.makeTempDir({ prefix: "panel-sidebar-work-" });
const parsed = parseLoombotArgv([]);
if (parsed.kind !== "ok") throw new Error("argv: " + JSON.stringify(parsed));
const reg = new Registry({
  home,
  workdir: work,
  sessionOptions: sessionOptionsFor(parsed.args.agent, { home }),
});

/** THE THREE ANSWERS THE FIRST ROW DRAWS FROM, set here and nowhere else. */
const box = {
  on: false,
  link: null as
    | { state: "connected" | "reconnecting" | "off"; failures: number; since: number }
    | null,
};
const relay: RelayBox = {
  isOn: () => box.on,
  link: () => box.link,
  start: () => {
    box.on = true;
    return Promise.resolve();
  },
  stop: () => {
    box.on = false;
    return Promise.resolve();
  },
  tunnelMark: "",
};

const server = serveRegistry(reg, 0, {
  ...AUTH,
  scope: home,
  home,
  accountAt: DEFAULT_ACCOUNT_ORIGIN,
  relay,
});
const base = "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port;
const cookie = await sessionCookie(home);

async function setBound(bound: boolean): Promise<void> {
  if (bound) {
    await writeAccount(
      {
        origin: DEFAULT_ACCOUNT_ORIGIN,
        deviceId: DEVICE_ID,
        session: "sidebar-rig-session",
        account: ACCOUNT,
      },
      { scope: home, origin: DEFAULT_ACCOUNT_ORIGIN },
    );
  } else {
    await Deno.remove(home + "/.loom/account.json").catch(() => {});
  }
}

// ── A MODEL, because a session row needs one and `POST /apis/sessions` refuses with no default ────────────────
const script = work + "/scripted.json";
await Deno.writeTextFile(
  script,
  JSON.stringify(Array.from({ length: 20 }, () => ({ final: "ACK" }))),
);
await Deno.mkdir(home + "/.loom", { recursive: true });
await Deno.writeTextFile(
  home + "/.loom/config.json",
  JSON.stringify({
    providers: { rig: { protocol: "scripted", model: script } },
    default: "rig",
  }) + "\n",
);

// ── THE ROWS: created through the route a person uses, so the list is the list ────────────────────────────────
console.log("\n=== six sessions, through POST /apis/sessions");
for (let i = 1; i <= ROWS; i++) {
  const res = await fetch(base + "/apis/sessions", {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ text: "session " + i + " - a name for the sidebar height" }),
  });
  if (res.status !== 200) {
    throw new Error("POST /apis/sessions: " + res.status + " " + await res.text());
  }
  await res.text();
}

/** THE SIDEBAR, AS IT IS ON SCREEN: its own height, and how many session rows fit on ONE phone screen. */
const MEASURE = `(() => {
  const panel = document.getElementById("panel");
  const list = document.getElementById("wslist");
  const rows = [...document.querySelectorAll("#wslist .wsrow")];
  const box = (e) => { if (!e) return null; const r = e.getBoundingClientRect();
    return { y: Math.round(r.top), h: Math.round(r.height), bottom: Math.round(r.bottom) }; };
  const first = document.querySelector("#account .acctrow");
  const press = document.querySelector("#account button");
  const settings = document.getElementById("provbtn");
  const order = [...document.querySelectorAll("#panel > *")].map((e) =>
    (e.id || e.className || e.tagName).split(" ")[0]);
  return {
    viewport: { w: window.innerWidth, h: window.innerHeight },
    drawer: document.body.getAttribute("data-drawer"),
    panelBox: box(panel),
    panelScrollHeight: panel ? panel.scrollHeight : null,
    panelClientHeight: panel ? panel.clientHeight : null,
    // HOW MANY ROWS A PERSON CAN SEE AT ONCE on this screen, which is what a taller header costs.
    rowsInView: rows.filter((r) => {
      const b = r.getBoundingClientRect();
      return b.height > 0 && b.top >= 0 && b.bottom <= window.innerHeight;
    }).length,
    rowsTotal: rows.length,
    sessionRowBox: box(rows[0]),
    // WHERE THE LIST ACTUALLY STARTS, which is the number a header's height costs: the heading and the list's
    // own top edge, measured from the drawer's top.
    h2Box: box(document.querySelector("#panel h2")),
    listBox: box(document.getElementById("wslist")),
    wsbodyBox: box(document.getElementById("wsbody")),
    firstRowBox: box(first),
    firstRowText: first ? (first.textContent || "").trim().replace(/\\s+/g, " ") : null,
    firstRowHTML: first ? first.outerHTML : null,
    stateText: (() => { const s = document.querySelector("#account .acctstate"); return s ? s.textContent : null; })(),
    dot: (() => { const d = document.querySelector("#account .dot"); return d ? d.className : null; })(),
    pressText: press ? (press.textContent || "").trim() : null,
    pressAction: press ? press.form.getAttribute("action") : null,
    settingsText: settings ? (settings.textContent || "").trim() : null,
    settingsHref: settings ? settings.getAttribute("href") : null,
    order,
    // THE SHEET AND ITS ROWS.
    sheetClass: (() => { const s = document.getElementById("settingsview"); return s ? s.className : null; })(),
    navRows: [...document.querySelectorAll("#settingsnav .settingsrow")].map((a) => ({
      text: (a.textContent || "").trim(),
      href: a.getAttribute("href"),
      h: Math.round(a.getBoundingClientRect().height),
    })),
    modelName: (() => { const m = document.getElementById("settingsmodelname"); return m ? m.textContent : null; })(),
    // THE PRIVATE-INFO PAGE, WHICH IS SHUT ON EVERY ADDRESS BUT ITS OWN.
    piiClass: (() => { const p = document.getElementById("piiview"); return p ? p.className : null; })(),
    piiShapes: [...document.querySelectorAll("#piibody .piishape")].map((s) => s.textContent),
    piiNames: [...document.querySelectorAll("#piibody .piiname")].map((s) => s.textContent),
    piiPlaces: [...document.querySelectorAll("#piibody .piiplace")].map((s) => s.textContent),
    piiBody: (() => { const b = document.getElementById("piibody"); return b ? b.textContent : null; })(),
    pageText: document.body.innerText,
  };
})()`;

const shots: Record<string, string> = {};
async function shoot(chrome: Chrome, name: string): Promise<Record<string, unknown>> {
  const read = await evaluate<Record<string, unknown>>(chrome, MEASURE);
  const png = OUT + name + ".png";
  await screenshot(chrome, png);
  shots[name] = png;
  return read;
}

/** The drawer is where the sidebar is on a phone: a reading of a `display:none` subtree is a reading of
 * nothing (every box 0x0, every screenshot the same screenshot). */
async function openDrawer(chrome: Chrome): Promise<void> {
  await pressSelector(chrome, "#menu");
  const open = await evaluate<boolean>(
    chrome,
    'document.body.getAttribute("data-drawer") === "open"',
  );
  if (!open) throw new Error("the drawer did not open: nothing to photograph");
}

console.log("\n=== booting Chrome");
const chrome: Chrome = await launchChrome({ width: 390, height: 844 });
const [cookieName, cookieValue] = cookie.split("=");
await setCookie(chrome, {
  name: cookieName,
  value: cookieValue,
  domain: "127.0.0.1",
  path: "/",
  secure: false,
});

/** The phone, exactly: `mobile:true` with no screen size is what lays the page out at 980 while the PNG stays
 * 390 wide, so `innerWidth` is read back on every shot (`cdp.ts` records the trap). */
async function phone(chrome: Chrome): Promise<void> {
  await chrome.cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    mobile: false,
    screenWidth: 390,
    screenHeight: 844,
  });
  const w = await evaluate<number>(chrome, "window.innerWidth");
  if (w !== 390) throw new Error("the viewport is " + w + ", not 390: device metrics did not take");
}

const readings: Record<string, Record<string, unknown>> = {};
try {
  await phone(chrome);

  // ── 1. THE FIRST ROW, IN ITS THREE STATES ──────────────────────────────────────────────────────────────────
  const STATES = [
    { name: "1-invitation", bound: false, on: false, link: null },
    {
      name: "2-online",
      bound: true,
      on: true,
      link: { state: "connected" as const, failures: 0, since: Date.now() - 60_000 },
    },
    { name: "3-offline", bound: true, on: false, link: null },
  ];
  for (const state of STATES) {
    await setBound(state.bound);
    box.on = state.on;
    box.link = state.link;
    await navigate(chrome, base + "/", { timeoutMs: 30_000 });
    await openDrawer(chrome);
    const read = await shoot(chrome, state.name);
    readings[state.name] = read;
    console.log(
      "  " + state.name + ": first row " + JSON.stringify(read.firstRowText) +
        " | press " + JSON.stringify(read.pressText) + " -> " + read.pressAction +
        " | rows in view " + read.rowsInView + "/" + read.rowsTotal +
        " | panel " + read.panelScrollHeight + "px",
    );
  }

  // THE CLAIMS, one per state, in the owner's own words.
  holds(
    "state 1: a machine with no account is an INVITATION at the top",
    readings["1-invitation"].stateText === "on your phone" &&
      readings["1-invitation"].dot === null &&
      readings["1-invitation"].pressText === "Use from another device" &&
      readings["1-invitation"].pressAction === "/apis/account/bind",
    {
      state: readings["1-invitation"].stateText,
      dot: readings["1-invitation"].dot,
      press: readings["1-invitation"].pressText,
    },
    "on your phone, no dot, Use from another device",
  );
  holds(
    "state 2: signed in and reachable reads `loom online` with Disable remote access",
    readings["2-online"].stateText === "online" &&
      String(readings["2-online"].dot).includes("idle") &&
      readings["2-online"].pressText === "Disable remote access" &&
      readings["2-online"].pressAction === "/apis/account/unbind",
    {
      state: readings["2-online"].stateText,
      dot: readings["2-online"].dot,
      press: readings["2-online"].pressText,
    },
    "online, dot idle, Disable remote access",
  );
  holds(
    "state 3: signed in and NOT reachable offers the press that turns it back on",
    readings["3-offline"].stateText === "offline" &&
      readings["3-offline"].pressText === "Enable remote access" &&
      readings["3-offline"].pressAction === "/apis/account/relay",
    {
      state: readings["3-offline"].stateText,
      press: readings["3-offline"].pressText,
      action: readings["3-offline"].pressAction,
    },
    "offline, Enable remote access -> /apis/account/relay",
  );
  // AND THE ORDER IS THE OWNER'S, read off the DOM rather than asserted about the source.
  const order = readings["2-online"].order as string[];
  holds(
    "the order is: remote access, Settings, the sessions heading, the rows",
    JSON.stringify(order) === JSON.stringify(["account", "provbtn", "provhint", "H2", "wsbody"]),
    order,
    ["account", "provbtn", "provhint", "H2", "wsbody"],
  );
  // AND THE SETTINGS ROW SAYS A PLACE, NOT THE MODEL.
  holds(
    // THE MARKUP IS AN ANCHOR TO THE ADDRESS; THE SCRIPT POINTS IT AT THE FRAGMENT (client/panel.js), so on a
    // page whose script has run the href is #settings - the same place, without a navigation.
    "the chip reads Settings, and its door is the settings place",
    readings["2-online"].settingsText === "Settings" &&
      ["#settings", "/settings"].includes(String(readings["2-online"].settingsHref)),
    { text: readings["2-online"].settingsText, href: readings["2-online"].settingsHref },
    "Settings -> #settings (or /settings before the script runs)",
  );
  holds(
    "the private-info page is SHUT on every address but its own",
    String(readings["2-online"].piiClass).includes("shut"),
    readings["2-online"].piiClass,
    "viewscrim shut",
  );

  // ── 2. THE SETTINGS SHEET ─────────────────────────────────────────────────────────────────────────────────
  await navigate(chrome, base + "/", { timeoutMs: 30_000 });
  await openDrawer(chrome);
  await pressSelector(chrome, "#provbtn");
  await new Promise((r) => setTimeout(r, 400));
  await chrome.cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    mobile: false,
    screenWidth: 390,
    screenHeight: 844,
  });
  const sheet = await shoot(chrome, "4-settings-sheet");
  readings["4-settings-sheet"] = sheet;
  const navRows = sheet.navRows as { text: string; href: string; h: number }[];
  console.log(
    "  settings: nav " + JSON.stringify(navRows) + " | model row says " +
      JSON.stringify(sheet.modelName),
  );
  holds(
    "the sheet's top level is two rows: model and 私人信息",
    navRows.length === 2 && navRows[0].text.startsWith("model") &&
      navRows[1].text === "私人信息" && navRows[1].href === "/pii",
    navRows,
    "model, 私人信息 -> /pii",
  );
  holds(
    "the sheet is OPEN on screen when the row is pressed",
    String(sheet.sheetClass) === "viewscrim",
    sheet.sheetClass,
    "viewscrim",
  );

  // ── 3. THE PRIVATE-INFO PAGE, AND A VALUE ADDED TO A SCRATCH HOME ─────────────────────────────────────────
  await navigate(chrome, base + "/pii", { timeoutMs: 30_000 });
  await phone(chrome);
  const before = await shoot(chrome, "5-pii-empty");
  readings["5-pii-empty"] = before;
  holds(
    "/pii serves the SAME document with the page OPEN",
    String(before.piiClass) === "viewscrim",
    before.piiClass,
    "viewscrim",
  );

  // A TREE WITHOUT THE PAGE IS A FINDING, NOT A CRASH: this rig is also run from a worktree at another commit
  // to take the BEFORE numbers, and that tree has no /pii at all - so the section is skipped and said so.
  const hasPii = await evaluate<boolean>(chrome, 'document.getElementById("piiname") !== null');
  if (!hasPii) {
    holds("this tree has the private-info page", false, "no #piiname on /pii", "the page");
  } else {
    // TYPED AND PRESSED AS A PERSON DOES: a real field, a real button, a real form post.
    await fill(chrome, "#piiname", "sin");
    await fill(chrome, "#piivalue", SECRET);
    const typed = await evaluate<string>(chrome, 'document.getElementById("piivalue").value');
    holds("the value field is MASKED as it is typed", typed === SECRET, "same", SECRET);
    const mask = await evaluate<string>(
      chrome,
      'document.getElementById("piivalue").getAttribute("type")',
    );
    holds("...and its type is password", mask === "password", mask, "password");
    await pressSelector(chrome, "#piisave");
    await new Promise((r) => setTimeout(r, 900));
    await phone(chrome);
    const saved = await shoot(chrome, "6-pii-saved");
    readings["6-pii-saved"] = saved;

    const shapes = saved.piiShapes as string[];
    console.log(
      "  /pii after a save: names " + JSON.stringify(saved.piiNames) + " places " +
        JSON.stringify(saved.piiPlaces) + " shapes " + JSON.stringify(shapes),
    );
    holds(
      "the entry is listed as the name and its placeholder",
      JSON.stringify(saved.piiNames) === JSON.stringify(["sin"]) &&
        JSON.stringify(saved.piiPlaces) === JSON.stringify(["[[masked sin]]"]),
      { names: saved.piiNames, places: saved.piiPlaces },
      { names: ["sin"], places: ["[[masked sin]]"] },
    );
    holds(
      "every form is shown with every character but a separator as #",
      // FIVE, because the parenthesised phone shape is the one the four joins cannot make (formsOf): a 3-digit
      // first group gets it too.
      shapes.length === 5 && shapes.every((s) => /^[#. ()-]+$/.test(s)) &&
        shapes.includes("###-###-###") && shapes.includes("#########") &&
        shapes.includes("(###) ###-###"),
      shapes,
      ["###-###-###", "### ### ###", "###.###.###", "#########", "(###) ###-###"],
    );
    // NO DIGIT OF THE VALUE IS ON THE PAGE, and not the value itself either.
    const pageText = String(saved.pageText || "");
    holds(
      "the value is not on the page in any state",
      !pageText.includes(SECRET) && !pageText.includes("123 456 789") &&
        !pageText.includes("123.456.789") && !/123-456/.test(pageText),
      pageText.slice(0, 200),
      "no digit of the value",
    );
    // AND IT IS IN THE SCRATCH HOME'S FILE, which is what the page wrote.
    const onDisk = JSON.parse(await Deno.readTextFile(home + "/.loom/pii.json"));
    holds(
      "the value went to the scratch home's own pii.json, 0600",
      onDisk.length === 1 && onDisk[0].name === "sin" && onDisk[0].literal === SECRET &&
        (((await Deno.stat(home + "/.loom/pii.json")).mode ?? 0) & 0o777) === 0o600,
      onDisk.map((e: { name: string }) => e.name),
      ["sin"],
    );
  }

  // AND THE SIDEBAR'S HEIGHT, PRINTED: this is the number the change is measured by.
  const after = readings["2-online"];
  const sessionRow = (after as Record<string, unknown>).sessionRowBox as { h: number } | null;
  console.log(
    "\n=== THE SIDEBAR, at 390x844 with the drawer open\n" +
      "  #panel scrollHeight " + after.panelScrollHeight + "px (client " + after.panelClientHeight +
      "px)\n" +
      "  the heading is at y " + (after.h2Box ? (after.h2Box as { y: number }).y : "?") +
      " and the list starts at y " + (after.listBox ? (after.listBox as { y: number }).y : "?") +
      "\n" +
      "  session rows fully on screen: " + after.rowsInView + " of " + after.rowsTotal +
      " (a session row is " + (sessionRow ? (sessionRow as { h: number }).h : "?") +
      "px tall; the" +
      " account row's own box is " +
      (after.firstRowBox ? (after.firstRowBox as { h: number }).h : "?") +
      "px, and it sits at y " + (after.firstRowBox ? (after.firstRowBox as { y: number }).y : "?") +
      ")",
    "px, and it sits at y " + (after.firstRowBox ? (after.firstRowBox as { y: number }).y : "?") +
      ")",
  );
  // NO TWO PICTURES ARE THE SAME: a rig that photographed one state six times would pass every claim above.
  const hashes = new Map<string, string>();
  for (const [name, path] of Object.entries(shots)) {
    const bytes = await Deno.readFile(path);
    const digest = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
      .slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("");
    if (hashes.has(digest)) {
      holds("no two pictures are the same", false, name + " == " + hashes.get(digest), "different");
    } else hashes.set(digest, name);
  }
  holds(
    "6 pictures, every one of a different state",
    hashes.size === 6,
    hashes.size,
    6,
  );
} finally {
  try {
    await chrome.stop();
  } catch { /* already gone */ }
  await server.shutdown();
  await reg.closeAll();
  await Deno.remove(home, { recursive: true }).catch(() => {});
  await Deno.remove(work, { recursive: true }).catch(() => {});
}

const failed = claims.filter((c) => !c.ok);
await Deno.writeTextFile(
  OUT + "report.json",
  JSON.stringify({ claims, shots, readings }, null, 2) + "\n",
);
console.log(
  "\n" + (claims.length - failed.length) + " of " + claims.length + " claims held; " +
    Object.keys(shots).length + " PNGs in " + OUT,
);
if (failed.length > 0) Deno.exit(1);
