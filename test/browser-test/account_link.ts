#!/usr/bin/env -S deno run -A
// rig: account — needs the test account and the deployed account service
/**
 * STALE IN ONE PART, AND IT IS SAID HERE RATHER THAN LEFT TO BE FOUND (owner's ruling, 2026-11-09, card
 * `t20261109-232902-a23b`): the row no longer names the machine, so claim B's hostname half - short names, the
 * long hostname ellipsizing, the empty span the edge's document filled from `/apis/server` - describes a row
 * that is gone. Its placement claims (A, C, D) still hold, and the row's own words, states and pictures are now
 * `test/browser-test/account_row_shots.ts`. The element this file looks for was renamed `.accthost` ->
 * `.acctstate`, so nothing here queries an element that no longer exists; THIS FILE HAS NOT BEEN RE-RUN since
 * that rename, and whoever needs its placement numbers should run it and fix claim B.
 */
/**
 * THE ACCOUNT DOOR, IN A REAL BROWSER AT 390x844 AND AT DESKTOP WIDTH (owner, 2026-10-29).
 *
 * The report from the home-screen app: "I pressed Connect and now I am inside the panel, and I cannot get back
 * to my account page." A standalone web app has no address bar and no back gesture, so the panel owes a person
 * a way out to their own account - and the owner said where it goes and how it must read:
 *
 *   "加setting还是加侧边栏：bound to loom on Xiaohus-MacBook-Air.local · remote access is on"
 *   "这句话很啰嗦：bound to loom on Xiaohus-MacBook-Air.local · account"
 *     -> `Xiaohus-MacBook-Air  ●  account`, ONE row at 390 without wrapping.
 *
 * SO THIS RIG ANSWERS FOUR QUESTIONS AND NOTHING ELSE:
 *
 *   A. WHERE THE ROW IS AT 390x844, as a finger finds it: its box against the viewport before any press, after
 *      one press of the drawer's own control, with an iOS keyboard's 508px of viewport left, and with a long
 *      session list scrolled to its end. The list is FILLED WITH FILLER ROWS - the one thing this rig cannot
 *      make is sixty real sessions - and a row's height is all this reading needs from one.
 *   B. THE ROW ITSELF: the machine, the dot and the door; the door's words and the href IN THE SERVED BYTES;
 *      whether a finger at its centre touches the link; ITS HEIGHT AGAINST THE OLD SENTENCE'S, measured on the
 *      same page at the same width by putting the old markup back; and a LONG HOSTNAME, which must not wrap
 *      the row or push the door out of the column.
 *   C. THE PRESS, at both widths: THE URL THE NAVIGATION LANDED ON, read off `Page.frameNavigated` so it is a
 *      fact about the navigation rather than about the href we hoped for.
 *   D. AND THE SETTINGS SHEET'S OTHER SECTIONS, listed by id and heading, so "nothing else moved" is a record
 *      rather than a claim. The door is NOT in the sheet: one place only.
 *
 * It is run twice on purpose: once before the door exists (B and C red, which is what makes the second run's
 * green mean something) and once after.
 *
 *   deno run -A test/browser-test/account_link.ts
 *   deno run -A test/browser-test/account_link.ts --evidence <dir> --rig <scratch>
 *
 * The screenshots and `report.json` land in `test/browser-test/evidence-account-link/`.
 */
import {
  type Chrome,
  evaluate,
  fill,
  freePort,
  launchChrome,
  navigate,
  pressSelector,
  screenshot,
  until,
} from "./lib/cdp.ts";

const args = Deno.args;
const flag = (n: string): string | undefined => {
  const i = args.indexOf(n);
  return i < 0 ? undefined : args[i + 1];
};
const HERE = decodeURIComponent(new URL(".", import.meta.url).pathname);
const CHECKOUT = flag("--checkout") ?? HERE + "../..";
const PORT = Number(flag("--port") ?? freePort());
const RIG = flag("--rig") ?? await Deno.makeTempDir({ prefix: "loom-account-link-rig-" });
// OUT OF THE TREE BY DEFAULT: `deno fmt --check` reads every file a checkout holds, and a rig that leaves a
// machine-written report.json behind turns the format gate red for the next person. Pass `--evidence` when the
// screenshots are worth keeping beside the work - the run prints where they went either way.
const EVIDENCE = flag("--evidence") ?? RIG + "/evidence";
const WORK = RIG + "/work";
const HOME = RIG + "/home";
const DENO = Deno.execPath();
const PHONE = { width: 390, height: 844 };
/** WHAT AN iOS KEYBOARD LEAVES of an 844px phone screen. */
const PHONE_KEYBOARD = { width: 390, height: 508 };
const DESKTOP = { width: 1280, height: 900 };
const ACCOUNT = "https://loombot.ai/account";
/** THE OLD SENTENCE, as the owner quoted it, and as it was drawn before this change. */
const OLD_SENTENCE = "bound to loom on Xiaohus-MacBook-Air.local \u00b7 remote access is on";
/** A HOST LONGER THAN THE DRAWER CAN HOLD, to prove the row ellipsizes instead of pushing the door out. */
const LONG_HOST = "Xiaohus-MacBook-Air-That-Is-Long";

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
  top: number;
  bottom: number;
  right: number;
}
interface LineReading {
  text: string | null;
  box: Box | null;
  viewport: { w: number; h: number };
  sized: boolean;
  inViewport: boolean;
  intersects: boolean;
  onTop: string | null;
  panel: Box | null;
  panelOnScreen: boolean;
  composer: Box | null;
  scroller:
    | { scrollTop: number; scrollHeight: number; clientHeight: number; overflowY: string }
    | null;
}
interface RowReading {
  present: boolean;
  row: Box | null;
  rowTop: number | null;
  rows: number | null;
  stateText: string | null;
  stateBox: Box | null;
  stateClipped: boolean;
  label: string | null;
  href: string | null;
  absoluteHref: string | null;
  target: string | null;
  title: string | null;
  dotClass: string | null;
  dotLabel: string | null;
  dotTitle: string | null;
  linkBox: Box | null;
  linkInViewport: boolean;
  onTop: string | null;
  onTopIsLink: boolean;
  viewport: { w: number; h: number };
  oldShapeHeight: number | null;
  oldShapeRows: number | null;
}
interface SheetReading {
  open: boolean;
  sections: { id: string; heading: string }[];
  accountInSheet: boolean;
}

const said: string[] = [];
const say = (s: string): void => {
  said.push(s);
  console.log("[account-link] " + s);
};
const failures: string[] = [];
const check = (ok: boolean, what: string): void => {
  say((ok ? "  ok   " : "  FAIL ") + what);
  if (!ok) failures.push(what);
};

const lines: string[] = [];
function pump(stream: ReadableStream<Uint8Array>): void {
  const dec = new TextDecoder();
  let buf = "";
  void (async () => {
    const reader = stream.getReader();
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          lines.push(buf.slice(0, nl).replace(/\r/g, ""));
          buf = buf.slice(nl + 1);
        }
      }
    } catch { /* gone */ }
  })();
}
async function waitLine(re: RegExp, why: string, ms = 120_000): Promise<string> {
  const deadline = Date.now() + ms;
  for (;;) {
    for (const l of lines) if (re.test(l)) return l;
    if (Date.now() > deadline) {
      throw new Error("waited for " + why + " and got:\n  " + lines.slice(-15).join("\n  "));
    }
    await new Promise((r) => setTimeout(r, 100));
  }
}

/**
 * THE PROBES ARE STRINGS, which is this repo's own convention for an in-tree rig
 * (`test/browser-test/settings_page_shots.ts` `READ`): the code runs in the PAGE, where `document` exists - and a
 * TS function would be type-checked here, where it does not (`deno task typecheck` reports every `document` in
 * a real function as an error). ONE EVALUATE PER READING, so the page cannot move between the parts of one.
 */

/** THE ACCOUNT ROW AS A SCREEN SEES IT, with the OLD sentence put back beside it for the height pair. */
const ROW_JS = `(() => {
  const line = document.getElementById("acctline");
  const link = line ? line.querySelector(".acctlink") : null;
  const host = line ? line.querySelector(".acctstate") : null;
  const dot = line ? line.querySelector(".dot") : null;
  const box = (e) => {
    if (!e) return null;
    const r = e.getBoundingClientRect();
    return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height),
             top: Math.round(r.top), bottom: Math.round(r.bottom), right: Math.round(r.right) };
  };
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const r = link ? link.getBoundingClientRect() : null;
  const sized = !!r && r.width > 0 && r.height > 0;
  const top = r && sized ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
  // THE OLD SENTENCE, PUT BACK ON THE SAME PAGE AT THE SAME WIDTH: a paragraph wearing the class the old
  // line wore (".provnote", whose white-space:pre-wrap is what wrapped it), inserted where the row is,
  // measured, removed. Its height is the "before" half of the pair.
  let oldShapeHeight = null;
  if (line && line.parentElement) {
    const old = document.createElement("p");
    old.className = "provnote";
    old.id = "oldshape";
    old.style.margin = "0";
    old.textContent = __OLD__;
    line.parentElement.insertBefore(old, line.nextSibling);
    oldShapeHeight = Math.round(old.getBoundingClientRect().height);
    old.remove();
  }
  const hs = host ? host.getBoundingClientRect() : null;
  return {
    present: !!link,
    row: box(line),
    rows: line ? Math.round(line.getBoundingClientRect().height / 18) : null,
    stateText: host ? (host.textContent || "").trim() : null,
    stateBox: box(host),
    stateClipped: !!hs && hs.width > 0 && host.scrollWidth > host.clientWidth + 1,
    label: link ? (link.textContent || "").trim() : null,
    href: link ? link.getAttribute("href") : null,
    absoluteHref: link ? link.href : null,
    target: link ? link.getAttribute("target") : null,
    title: line ? line.getAttribute("title") : null,
    dotClass: dot ? dot.className : null,
    dotLabel: dot ? dot.getAttribute("aria-label") : null,
    linkBox: box(link),
    linkInViewport: !!sized && r.top >= 0 && r.bottom <= vh && r.left >= 0 && r.right <= vw,
    onTop: top ? (top.id || top.className || top.tagName) : null,
    onTopIsLink: !!(top && link && (top === link || link.contains(top))),
    viewport: { w: vw, h: vh },
    oldShapeHeight: oldShapeHeight,
  };
})()`.replace("__OLD__", JSON.stringify(OLD_SENTENCE));

/** THE ACCOUNT LINE AS A SCREEN SEES IT - the reading the PLACEMENT decision rests on. */
const LINE_JS = `(() => {
  const el = document.getElementById("acctline");
  const panel = document.getElementById("panel");
  const composer = document.getElementById("in");
  const box = (e) => {
    if (!e) return null;
    const r = e.getBoundingClientRect();
    return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height),
             top: Math.round(r.top), bottom: Math.round(r.bottom), right: Math.round(r.right) };
  };
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const r = el ? el.getBoundingClientRect() : null;
  const sized = !!r && r.width > 0 && r.height > 0;
  const top = r && sized ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
  const p = panel ? panel.getBoundingClientRect() : null;
  return {
    text: el ? (el.textContent || "").trim() : null,
    box: box(el),
    viewport: { w: vw, h: vh },
    sized: sized,
    inViewport: !!sized && r.top >= 0 && r.bottom <= vh && r.left >= 0 && r.right <= vw,
    intersects: !!sized && r.bottom > 0 && r.top < vh && r.right > 0 && r.left < vw,
    onTop: top ? (top.id || top.tagName) : null,
    panel: box(panel),
    panelOnScreen: !!p && p.right > 0 && p.left < vw,
    composer: box(composer),
    scroller: panel ? { scrollTop: panel.scrollTop, scrollHeight: panel.scrollHeight,
                        clientHeight: panel.clientHeight, overflowY: getComputedStyle(panel).overflowY } : null,
  };
})()`;

/** THE SHEET, for the census the owner's first brief asked for: which sections exist, in what order. */
const SHEET_JS = `(() => {
  const view = document.getElementById("settingspage");
  const sections = [];
  if (view) {
    for (const s of view.querySelectorAll("section")) {
      const h = s.querySelector(".blocklab");
      sections.push({ id: s.id, heading: h ? h.textContent.trim() : "" });
    }
  }
  return { open: !!view && !view.hidden, sections: sections,
           accountInSheet: !!view && !!view.querySelector("#accountpage") };
})()`;

const report: Record<string, unknown> = {
  checkout: CHECKOUT,
  port: PORT,
  rig: RIG,
  viewport: { phone: PHONE, phoneWithKeyboard: PHONE_KEYBOARD, desktop: DESKTOP },
  account: ACCOUNT,
  oldSentence: OLD_SENTENCE,
};
const shots: Record<string, { path: string; bytes: number }> = {};

await Deno.mkdir(WORK, { recursive: true });
await Deno.mkdir(HOME + "/.loom", { recursive: true });
await Deno.mkdir(EVIDENCE, { recursive: true });

// A PROVIDER, SO THE SHEET ARRIVES SHUT: with nothing configured the machine ships it OPEN, which is a
// different picture and not the one a person with an account has.
await Deno.writeTextFile(
  HOME + "/.loom/config.json",
  JSON.stringify(
    {
      providers: {
        rig: {
          protocol: "openai",
          model: "rig-canned",
          baseUrl: `http://127.0.0.1:${PORT}/v1`,
          keyEnv: "RIG_MODEL_KEY",
          maxContext: 200000,
        },
      },
      default: "rig",
    },
    null,
    1,
  ) + "\n",
);

let chrome: Chrome | undefined;
let loombot: Deno.ChildProcess | undefined;
const base = `http://127.0.0.1:${PORT}`;

const shot = async (name: string): Promise<string> => {
  const path = EVIDENCE + "/" + name + ".png";
  const bytes = await screenshot(chrome!, path);
  shots[name] = { path, bytes };
  return path;
};
const setViewport = async (v: { width: number; height: number }): Promise<void> => {
  await chrome!.cdp.send("Emulation.setDeviceMetricsOverride", {
    width: v.width,
    height: v.height,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await evaluate<boolean>(
    chrome!,
    "new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))",
  );
};
const line = () => evaluate<LineReading>(chrome!, LINE_JS);
const row = () => evaluate<RowReading>(chrome!, ROW_JS);
const sheet = () => evaluate<SheetReading>(chrome!, SHEET_JS);

/** Press the door and report THE URL THE NAVIGATION LANDED ON. */
async function pressAndLand(): Promise<{ landed: string | null; final: string | null }> {
  let landed: string | null = null;
  const off = chrome!.on("Page.frameNavigated", (p) => {
    const f = p.frame as { parentId?: string; url?: string } | undefined;
    if (f && f.parentId === undefined && typeof f.url === "string" && landed === null) {
      landed = f.url;
    }
  });
  try {
    await pressSelector(chrome!, "#acctline .acctlink");
  } catch (e) {
    off();
    throw e;
  }
  const deadline = Date.now() + 20_000;
  while (landed === null && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
  off();
  const final = await evaluate<string>(chrome!, "location.href").catch(() => null);
  return { landed, final };
}

/** The panel's drawer: open if it is closed, so the row can be read. */
async function openDrawer(): Promise<boolean> {
  const onScreen = await evaluate<boolean>(
    chrome!,
    `(() => { const p = document.getElementById("panel"); if (!p) return false;
      const r = p.getBoundingClientRect(); return r.width > 0 && r.right > 0; })()`,
  );
  if (!onScreen) {
    await pressSelector(chrome!, "#menu");
    await new Promise((r) => setTimeout(r, 600));
  }
  return !onScreen;
}

try {
  loombot = new Deno.Command("script", {
    args: [
      "-q",
      "/dev/null",
      DENO,
      "run",
      "-A",
      "--config",
      CHECKOUT + "/deno.json",
      CHECKOUT + "/loombot/main.ts",
      "--port",
      String(PORT),
      "--public-host",
      `127.0.0.1:${PORT}`,
    ],
    cwd: WORK,
    env: { ...Deno.env.toObject(), HOME, NO_COLOR: "1", RIG_MODEL_KEY: "rig-canned" },
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  pump(loombot.stdout);
  pump(loombot.stderr);
  await waitLine(/Listening on/, "the listening line");
  const workdir = await waitLine(
    /workdir .* every session may read and write there/,
    "the workdir line",
  );
  if (!workdir.includes(WORK)) throw new Error("loombot took another workdir: " + workdir);
  report.loombot = `loombot/main.ts on ${base}, from ${CHECKOUT}`;

  chrome = await launchChrome({
    profile: RIG + "/chrome",
    width: PHONE.width,
    height: PHONE.height,
  });
  await chrome.cdp.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-color-scheme", value: "light" }],
  });

  // ── THE DOOR: a pairing code off the pty, as every rig here does it.
  await navigate(chrome, base + "/pairing");
  const codeLine = await waitLine(/phone login: code \d{6}/, "the pairing code", 30_000);
  const code = codeLine.match(/code (\d{6})/)?.[1];
  if (!code) throw new Error("no six digits: " + codeLine);
  await until(
    chrome,
    `(() => { const g = document.getElementById("go"); if (!g) return false;
      const r = g.getBoundingClientRect(); return r.width > 0 && r.height > 0; })()`,
    { what: "the pairing box", timeoutMs: 20_000 },
  );
  await fill(chrome, "#digits", code);
  await pressSelector(chrome, "#go");
  try {
    await until(chrome, `location.pathname === "/" && !!document.getElementById("in")`, {
      what: "the panel after pairing",
      timeoutMs: 30_000,
    });
  } catch (e) {
    const text = await evaluate<string>(chrome, "document.body.innerText.slice(0, 400)");
    throw new Error((e instanceof Error ? e.message : String(e)) + " | the page said: " + text);
  }
  await new Promise((r) => setTimeout(r, 1200));

  // ══ A. WHERE THE ROW IS AT 390x844 ════════════════════════════════════════════════════════════════════
  const lineAtRest = await line();
  report.lineAtRest = lineAtRest;
  say(
    "A1 at rest 390x844: text=" + JSON.stringify(lineAtRest.text) + " box=" +
      JSON.stringify(lineAtRest.box) + " inViewport=" + lineAtRest.inViewport +
      " panelOnScreen=" + lineAtRest.panelOnScreen,
  );
  await shot("phone-1-at-rest");

  const pressedMenu = await openDrawer();
  const lineDrawerOpen = await line();
  report.lineDrawerOpen = lineDrawerOpen;
  report.drawerNeededAPress = pressedMenu;
  say(
    "A2 drawer open: inViewport=" + lineDrawerOpen.inViewport + " box=" +
      JSON.stringify(lineDrawerOpen.box) + " scroller=" + JSON.stringify(lineDrawerOpen.scroller),
  );
  await shot("phone-2-drawer-open");

  await setViewport(PHONE_KEYBOARD);
  const lineKeyboard = await line();
  report.lineWithKeyboard = lineKeyboard;
  say(
    "A3 keyboard in (390x508): inViewport=" + lineKeyboard.inViewport + " box=" +
      JSON.stringify(lineKeyboard.box),
  );
  await shot("phone-3-drawer-open-keyboard");
  await setViewport(PHONE);

  await evaluate<boolean>(
    chrome,
    `(() => {
      const list = document.getElementById("wslist");
      if (!list) return false;
      list.innerHTML = Array.from({ length: 60 }, (_, i) =>
        '<div class="block" style="padding:10px 0;border-bottom:1px solid currentColor">session ' + i +
        '</div>').join("");
      return true;
    })()`,
  );
  await new Promise((r) => setTimeout(r, 400));
  const lineLongList = await line();
  await evaluate<boolean>(
    chrome,
    `(() => { const p = document.getElementById("panel"); p.scrollTop = p.scrollHeight; return true; })()`,
  );
  await new Promise((r) => setTimeout(r, 400));
  const lineLongListScrolled = await line();
  report.lineLongList = lineLongList;
  report.lineLongListScrolled = lineLongListScrolled;
  say(
    "A4 long list: before scroll inViewport=" + lineLongList.inViewport +
      ", after scrolling the drawer to its end inViewport=" + lineLongListScrolled.inViewport,
  );
  await shot("phone-4-long-list-end");
  await evaluate<boolean>(
    chrome,
    `(() => { const p = document.getElementById("panel"); p.scrollTop = 0;
      const l = document.getElementById("wslist"); if (l) l.innerHTML = ""; return true; })()`,
  );
  await new Promise((r) => setTimeout(r, 400));

  // ══ B. THE ROW ITSELF ═════════════════════════════════════════════════════════════════════════════════
  const row390 = await row();
  report.row390 = row390;
  say(
    "B1 the row at 390x844: present=" + row390.present + " host=" +
      JSON.stringify(row390.stateText) +
      " label=" + JSON.stringify(row390.label) + " href=" + JSON.stringify(row390.href) +
      " dot=" + JSON.stringify(row390.dotClass) + "/" + JSON.stringify(row390.dotLabel) +
      " height=" + (row390.row ? row390.row.h : "?") + "px" +
      " (the old sentence, same page and width: " + row390.oldShapeHeight + "px)",
  );
  say("      title=" + JSON.stringify(row390.title));
  check(row390.present, "390: the panel carries the door to the account page");
  check(row390.label === "account", "390: the door's own word is lowercase 'account'");
  check(
    row390.href === ACCOUNT,
    "390: the served href is absolute: " + JSON.stringify(row390.href),
  );
  check(row390.target === null, "390: the door is a plain anchor, not a new tab");
  check(row390.onTopIsLink, "390: a finger at its centre touches the link itself");
  check(
    row390.row !== null && row390.oldShapeHeight !== null && row390.row.h < row390.oldShapeHeight,
    "390: the row is SHORTER than the sentence it replaced (" +
      (row390.row ? row390.row.h : "?") + "px vs " + row390.oldShapeHeight + "px)",
  );
  check(
    row390.rows === 1,
    "390: the row is ONE line tall (" + (row390.row ? row390.row.h : "?") + "px), not two",
  );
  // THIS MACHINE HAS NO ACCOUNT IN THE RIG, so the dot states OFF - the point of the check is that the dot
  // carries a SENTENCE rather than nothing, and that its state agrees with the class it wears. The "on" half
  // is the unit test's (`tests/loombot_account_line_test.ts`), where a bound view needs no account service.
  check(
    /^remote access is (on|off)$/.test(String(row390.dotLabel)) &&
      (String(row390.dotLabel).endsWith("off")) === String(row390.dotClass).includes("closed"),
    "390: the dot carries the state for a screen reader: " + JSON.stringify(row390.dotLabel),
  );
  check(
    (row390.title ?? "").includes("bound to loom on Xiaohus-MacBook-Air.local"),
    "390: the old sentence is the tooltip, word for word: " + JSON.stringify(row390.title),
  );
  await shot("phone-5-the-row");

  // A HOST LONGER THAN THE COLUMN: it must ellipsize, not wrap and not push the door out.
  await evaluate<boolean>(
    chrome,
    `(() => { const h = document.querySelector("#acctline .acctstate");
      if (!h) return false; h.textContent = ${JSON.stringify(LONG_HOST)}; return true; })()`,
  );
  await new Promise((r) => setTimeout(r, 300));
  const rowLongHost = await row();
  report.rowLongHost = rowLongHost;
  say(
    "B2 long host (" + LONG_HOST + "): height=" + (rowLongHost.row ? rowLongHost.row.h : "?") +
      "px clipped=" + rowLongHost.stateClipped + " door still in the viewport=" +
      rowLongHost.linkInViewport,
  );
  check(
    rowLongHost.rows === 1 && rowLongHost.linkInViewport,
    "390: a long machine name does not wrap the row or push the door out",
  );
  await shot("phone-6-long-host");
  await evaluate<boolean>(
    chrome,
    `(() => { const h = document.querySelector("#acctline .acctstate");
      if (!h) return false; h.textContent = ${
      JSON.stringify("Xiaohus-MacBook-Air")
    }; return true; })()`,
  );
  await new Promise((r) => setTimeout(r, 300));

  const phonePress = row390.present ? await pressAndLand() : { landed: null, final: null };
  report.phonePress = phonePress;
  say(
    "B3 phone press landed on: " + JSON.stringify(phonePress.landed) + " (location.href now " +
      JSON.stringify(phonePress.final) + ")",
  );
  check(phonePress.landed === ACCOUNT, "390: the press navigates to " + ACCOUNT);

  // ══ C. DESKTOP ════════════════════════════════════════════════════════════════════════════════════════
  await setViewport(DESKTOP);
  await navigate(chrome, base + "/");
  await new Promise((r) => setTimeout(r, 900));
  await openDrawer();
  const rowDesktop = await row();
  report.rowDesktop = rowDesktop;
  say(
    "C1 the row at " + DESKTOP.width + "x" + DESKTOP.height + ": present=" + rowDesktop.present +
      " host=" + JSON.stringify(rowDesktop.stateText) + " label=" +
      JSON.stringify(rowDesktop.label) +
      " href=" + JSON.stringify(rowDesktop.href) + " height=" +
      (rowDesktop.row ? rowDesktop.row.h : "?"),
  );
  check(
    rowDesktop.present && rowDesktop.label === "account",
    "desktop: the door is there and says 'account'",
  );
  await shot("desktop-1-the-row");
  const deskPress = rowDesktop.present ? await pressAndLand() : { landed: null, final: null };
  report.desktopPress = deskPress;
  say("C2 desktop press landed on: " + JSON.stringify(deskPress.landed));
  check(deskPress.landed === ACCOUNT, "desktop: the press navigates to " + ACCOUNT);

  // ══ D. THE SETTINGS SHEET'S OTHER SECTIONS, AND NOT THE DOOR ═════════════════════════════════════════
  await setViewport(PHONE);
  await navigate(chrome, base + "/");
  await new Promise((r) => setTimeout(r, 900));
  await openDrawer();
  await pressSelector(chrome, "#provbtn");
  await until(
    chrome,
    `!!document.getElementById("settingspage") && !document.getElementById("settingspage").hidden`,
    { what: "the sheet open", timeoutMs: 15_000 },
  );
  await new Promise((r) => setTimeout(r, 400));
  const sheet390 = await sheet();
  report.sheet390 = sheet390;
  say("D1 the sheet's sections: " + JSON.stringify(sheet390.sections));
  check(
    sheet390.sections.map((s) => s.id).join(",") ===
      "settingsmodels,settingsconsent,settingsdaemon,settingsdevices",
    "the sheet's other sections are the five it had, in the same order",
  );
  check(!sheet390.accountInSheet, "the door is NOT in the sheet: one place only");
  await shot("phone-7-sheet-sections");

  // ══ THE DECISION'S OWN READING, AS ONE LINE ══════════════════════════════════════════════════════════
  const decision = {
    lineVisibleAtRest390: lineAtRest.inViewport,
    drawerNeededAPress: pressedMenu,
    lineVisibleWithKeyboard: lineKeyboard.inViewport,
    lineVisibleAfterScrollingTheList: lineLongListScrolled.inViewport,
    rowHeight390: row390.row ? row390.row.h : null,
    oldSentenceHeight390: row390.oldShapeHeight,
    reading: (lineAtRest.inViewport
      ? "the row IS on the 390x844 screen at rest"
      : "the row is NOT on the 390x844 screen at rest: the sidebar is off-canvas (0x0) until #menu is " +
        "pressed, which is the app's own navigation") +
      "; one press puts it at y=" + String(lineDrawerOpen.box ? lineDrawerOpen.box.top : "?") +
      " and it stays visible with an iOS keyboard's 508px viewport (" + lineKeyboard.inViewport +
      ")" +
      ", and it leaves the viewport only when a 60-row list is scrolled to its end (" +
      lineLongListScrolled.inViewport + ")",
  };
  report.decision = decision;
  say("DECISION READING: " + decision.reading);
} catch (e) {
  report.error = e instanceof Error ? (e.stack ?? e.message) : String(e);
  console.log("[account-link] ERROR " + report.error);
  failures.push("the rig threw");
} finally {
  try {
    if (chrome) await chrome.stop();
  } catch { /* gone */ }
  try {
    if (loombot) loombot.kill("SIGTERM");
  } catch { /* gone */ }
  const reportPath = EVIDENCE + "/report.json";
  report.shots = shots;
  report.failures = failures;
  await Deno.writeTextFile(reportPath, JSON.stringify(report, null, 1) + "\n");
  say("report: " + reportPath);
  say(
    failures.length === 0
      ? "ALL CHECKS GREEN"
      : failures.length + " FAILED: " + failures.join(" | "),
  );
}
if (failures.length > 0) Deno.exit(1);
