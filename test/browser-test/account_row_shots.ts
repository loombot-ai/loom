#!/usr/bin/env -S deno run -A
/**
 * THE PANEL'S ACCOUNT ROW, AS A PERSON SEES IT (owner's ruling, 2026-11-09, card `t20261109-232902-a23b`).
 *
 * WHAT THIS CLOSES. The row lost its first word - it printed the machine's name, which on the owner's machine is a
 * container's twelve hex characters (`c0c7db018bed`), an id nobody can act on - and what took that place is the
 * state in words: `reachable from another device`. The press under it stopped saying `Bind to loom` (which says
 * nothing a person wants) and says `Use from another device`, with a phone beside it, and the account page's
 * empty-machines sentence names that same press with that same glyph. EVERY ONE OF THOSE IS A CLAIM ABOUT A PAGE,
 * and the house rule is that a page is only tested when it is LOOKED AT, so this rig is the looking.
 *
 * WHAT IS REAL: a real loombot's own wiring - `Registry` + `serveRegistry`, the same two `loombot/main.ts` mounts
 * - a real page at `/` with the DOCUMENT AND BUNDLE loombot actually serves, a real account credential on disk
 * (`loombot/account.ts` `writeAccount`), and a REAL RELAY BOX (`loombot/routes.ts` `RelayBox`) whose three
 * answers this rig sets, because the row's three states are exactly those three answers. Chrome over CDP, the
 * phone at 390 with `Emulation.setDeviceMetricsOverride` (macOS clamps a real window at 500), light and dark with
 * `Emulation.setEmulatedMedia`.
 *
 * FOUR STATES, and they are the four a person can be in:
 *
 *   unbound       no credential: "not reachable from another device", the door, and the press
 *   after-press   bound and the link is up: "reachable from another device" - THE SENTENCE THAT SAYS WHAT THE
 *                 PRESS CHANGED, and the reason the press can be pressed at all
 *   reconnecting  bound and the link is trying: "reconnecting since <time>"
 *   link-down     bound and the link is off: "not reachable from another device"
 *
 * EACH AT 390x844 AND 1280x900, IN LIGHT AND IN DARK: 16 PNGs into `test/browser-test/evidence-account-row/`,
 * with `report.json` beside them. The rig HAS the pictures and refuses if any two are identical (a screenshot of
 * the wrong part of the page is the trap `a-screenshot-of-the-wrong-part-of-the-page` records).
 *
 * HOW IT IS RUN: `deno task account-row-rig` from the tree root, about 40 seconds. It needs a REAL CHROME
 * (`CHROME=/path` overrides) and NO PORT - the server binds `port: 0` and `cdp.ts` asks the kernel for Chrome's -
 * which is why it is not in `deno task check`: a gate that needed a browser would be red on a machine without one.
 * `deno task orphans --kill` cleans up a headless Chrome an interrupted run left standing.
 */
import {
  type Chrome,
  evaluate,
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
// NO `RelayLinkView` HERE ANY MORE (2026-11-10): the box's link carries `failures` as well, which the panel's
// view does not - the row draws three words and an instant, `/apis/instance` reports the link's own count.
type LinkNow = {
  readonly state: "connected" | "reconnecting" | "off";
  readonly failures: number;
  readonly since: number;
};
import { DEFAULT_ACCOUNT_ORIGIN, writeAccount } from "../../loombot/account.ts";

const OUT = new URL("./evidence-account-row/", import.meta.url).pathname;
await Deno.mkdir(OUT, { recursive: true });

const ACCOUNT = "u_2effbade1a2b3c4d";
const DEVICE_ID = "9f".repeat(16);
/** WHAT THE PRESS SAYS, and what the account page's empty sentence names. Kept here as ONE string. */
const PRESS = "Use from another device";
const REACHABLE = "reachable from another device";
const NOT_REACHABLE = "not reachable from another device";

const claims: { ok: boolean; claim: string; saw?: unknown; want?: unknown }[] = [];
function holds(claim: string, ok: boolean, saw?: unknown, want?: unknown): void {
  claims.push({ ok, claim, saw, want });
  console.log(
    (ok ? "  ok    " : "  FAILED: ") + claim +
      (ok ? "" : " -- saw " + JSON.stringify(saw) + ", want " + JSON.stringify(want)),
  );
}

// ── THE MACHINE: a real Registry, a real server, and a relay box this rig owns ────────────────────────────────
const home = await Deno.makeTempDir({ prefix: "account-row-home-" });
const parsed = parseLoombotArgv([]);
if (parsed.kind !== "ok") throw new Error("argv: " + JSON.stringify(parsed));
const reg = new Registry({
  home,
  workdir: home,
  sessionOptions: sessionOptionsFor(parsed.args.agent, { home }),
});

/** THE THREE ANSWERS THE ROW DRAWS FROM, set here and nowhere else - and mutable, since one page is reloaded. */
const box = {
  on: false,
  link: null as LinkNow | null,
  isOn() {
    return box.on;
  },
  linkNow() {
    return box.link;
  },
  start(): Promise<void> {
    box.on = true;
    return Promise.resolve();
  },
  stop(): Promise<void> {
    box.on = false;
    return Promise.resolve();
  },
};
const relay: RelayBox = {
  isOn: () => box.isOn(),
  link: () => box.linkNow(),
  start: () => box.start(),
  stop: () => box.stop(),
  // NOBODY CAME THROUGH A TUNNEL HERE: this rig opens the page directly, so the mark that admits a relayed
  // request is empty - and an empty mark matches nothing, which is the rule routes.ts states for a server
  // with no relay at all.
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

async function setBound(bound: boolean): Promise<void> {
  if (bound) {
    await writeAccount(
      {
        origin: DEFAULT_ACCOUNT_ORIGIN,
        deviceId: DEVICE_ID,
        session: "row-rig-session",
        account: ACCOUNT,
      },
      { scope: home, origin: DEFAULT_ACCOUNT_ORIGIN },
    );
  } else {
    await Deno.remove(home + "/.loom/account.json").catch(() => {});
  }
}

const STATES = [
  { name: "unbound", bound: false, on: false, link: null, words: NOT_REACHABLE },
  {
    name: "after-press",
    bound: true,
    on: true,
    // `failures` IS PART OF THE LINK'S ANSWER SINCE 2026-11-10 (`loombot/routes.ts` `RelayBox.link`): it is
    // what `/apis/instance` reports beside the state, and the row this rig photographs does not draw it.
    link: { state: "connected", failures: 0, since: Date.now() - 60_000 },
    words: REACHABLE,
  },
  {
    name: "reconnecting",
    bound: true,
    on: true,
    link: { state: "reconnecting", failures: 2, since: Date.now() - 90_000 },
    words: "reconnecting since",
  },
  { name: "link-down", bound: true, on: false, link: null, words: NOT_REACHABLE },
] as const;

// ── THE READINGS, in the page, as strings (the repo's own convention: `document` exists there, not here) ────
const READ = `(() => {
  const row = document.getElementById("acctline");
  const box = (e) => { if (!e) return null; const r = e.getBoundingClientRect();
    return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height),
             right: Math.round(r.right) }; };
  const words = (s) => (s || "").trim().split(/\\s+/).filter((w) => w !== "").length;
  const state = row ? row.querySelector(".acctstate") : null;
  const dot = row ? row.querySelector(".dot") : null;
  const door = row ? row.querySelector(".acctlink") : null;
  const press = document.querySelector("#account button");
  const phone = press ? press.querySelector("svg.phone") : null;
  return {
    rowText: row ? (row.textContent || "").trim() : null,
    // THE PARTS, SEPARATELY: textContent joins two spans with no space between them, so "device" + "account"
    // would count as one word - which is a count of the markup, not of what a person reads.
    rowWords: state && door ? words(state.textContent) + words(door.textContent) : null,
    rowHTML: row ? row.outerHTML : null,
    rowBox: box(row),
    stateText: state ? (state.textContent || "").trim() : null,
    dotClass: dot ? dot.className : null,
    dotHidden: dot ? dot.getAttribute("aria-hidden") : null,
    doorBox: box(door),
    doorHref: door ? door.getAttribute("href") : null,
    pressText: press ? (press.textContent || "").trim() : null,
    pressHTML: press ? press.outerHTML : null,
    pressWords: press ? words(press.textContent) : null,
    phoneBox: box(phone),
    title: row ? row.getAttribute("title") : null,
    rowVisible: !!(row && row.getClientRects().length > 0),
    // NOTHING CLIPPED: an ellipsis here would cut the end of the sentence off, which is the half that says what
    // the machine is (a one-line row did exactly that before the row learned to wrap).
    stateClipped: !!state && state.scrollWidth > state.clientWidth + 1,
    drawer: document.body.getAttribute("data-drawer"),
    side: document.body.getAttribute("data-side"),
    viewport: { w: window.innerWidth, h: window.innerHeight },
  };
})()`;

const MODES = [
  { width: 390, height: 844, scheme: "light" },
  { width: 390, height: 844, scheme: "dark" },
  { width: 1280, height: 900, scheme: "light" },
  { width: 1280, height: 900, scheme: "dark" },
] as const;

console.log("\n=== booting");
const chrome: Chrome = await launchChrome({ width: 1280, height: 900 });
// THE SESSION, AS A BROWSER CARRIES IT AND NOTHING ELSE: a panel with no cookie answers 303 to `/pairing`,"
// which is a rig that photographs the pairing page and calls it the account row.
const [cookieName, cookieValue] = (await sessionCookie(home)).split("=");
await setCookie(chrome, {
  name: cookieName,
  value: cookieValue,
  domain: "127.0.0.1",
  path: "/",
  secure: false,
});
const shots: Record<string, string> = {};
try {
  for (const state of STATES) {
    await setBound(state.bound);
    box.on = state.on;
    box.link = state.link;
    for (const mode of MODES) {
      await chrome.cdp.send("Emulation.setDeviceMetricsOverride", {
        width: mode.width,
        height: mode.height,
        deviceScaleFactor: 2,
        mobile: mode.width < 700,
      });
      await chrome.cdp.send("Emulation.setEmulatedMedia", {
        media: "",
        features: [{ name: "prefers-color-scheme", value: mode.scheme }],
      });
      await navigate(chrome, base + "/", { timeoutMs: 30_000 });
      // AT 390 THE PANEL IS A DRAWER AND THE ROW IS INSIDE IT: a reading of a `display:none` subtree is a
      // reading of nothing (every box 0x0, and every screenshot the same screenshot). `#menu` is the
      // drawer's own control, pressed with a real mouse event because `sheetYields` reads the press point.
      if (mode.width < 700) {
        await pressSelector(chrome, "#menu");
        const open = await evaluate<boolean>(
          chrome,
          'document.body.getAttribute("data-drawer") === "open"',
        );
        if (!open) {
          throw new Error("the drawer did not open at " + mode.width + ": nothing to photograph");
        }
      }
      const read = await evaluate<Record<string, unknown>>(chrome, READ);
      const name = state.name + "-" + mode.width + "-" + mode.scheme;
      const png = OUT + "row-" + name + ".png";
      await screenshot(chrome, png);
      shots[name] = png;

      // THE STATE WORD IS THE FACT, in the words the ruling gave it.
      if (state.name === "reconnecting") {
        holds(
          name + ": the row says the link is trying, with the instant",
          String(read.stateText || "").startsWith("reconnecting since "),
          read.stateText,
          "reconnecting since <hh:mm>",
        );
      } else {
        holds(
          name + ": the row says " + JSON.stringify(state.words),
          read.stateText === state.words,
          read.stateText,
          state.words,
        );
      }
      // THE MACHINE'S NAME AND ANY ID IT WOULD PRINT ARE NOWHERE ON THE ROW.
      holds(
        name + ": no machine name and no hex id on the row",
        !String(read.rowHTML || "").includes("accthost") &&
          !String(read.rowHTML || "").includes(Deno.hostname()) &&
          !/[0-9a-f]{12}/.test(String(read.rowText || "")),
        read.rowText,
        "the state, a dot and the door",
      );
      // THE DOT IS DECORATION NOW: the word beside it is the statement.
      holds(name + ": the dot is aria-hidden", read.dotHidden === "true", read.dotHidden, "true");
      // THE DOOR IS STILL INSIDE THE COLUMN AT 390 - the row is one line and the link never shrinks.
      holds(
        name + ": the state is not clipped and the door is inside the column",
        read.stateClipped === false && read.doorBox !== null &&
          (read.doorBox as { right: number }).right <= (read.viewport as { w: number }).w,
        { clipped: read.stateClipped, door: read.doorBox, viewport: read.viewport },
        "no ellipsis, right <= viewport width",
      );
      if (state.name === "unbound") {
        // THE PRESS: the phrase, the phone, and the phone drawn at the text's own size.
        holds(
          name + ": the press says " + JSON.stringify(PRESS) + " with a phone",
          read.pressText === PRESS && String(read.pressHTML || "").includes('svg class="phone"'),
          read.pressText,
          PRESS,
        );
        holds(
          name + ": the phone is drawn, and at the text's size",
          read.phoneBox !== null && (read.phoneBox as { w: number }).w >= 10 &&
            (read.phoneBox as { w: number }).w <= 16,
          read.phoneBox,
          "10..16 px wide",
        );
        holds(
          name + ": the press is 4 words, the row 6",
          read.pressWords === 4 && read.rowWords === 6,
          { press: read.pressWords, row: read.rowWords },
          { press: 4, row: 6 },
        );
      }
      console.log(
        "  " + name + ": row " + JSON.stringify(read.rowText) + " (" + read.rowWords + " words)" +
          (read.pressText === null
            ? ""
            : ", press " + JSON.stringify(read.pressText) + " (" + read.pressWords + " words)"),
      );
    }
  }

  // AND NO TWO PICTURES ARE THE SAME: a rig that photographed one state four times would pass every claim above.
  const hashes = new Map<string, string>();
  for (const [name, path] of Object.entries(shots)) {
    const bytes = await Deno.readFile(path);
    const digest = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
      .slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("");
    if (hashes.has(digest)) {
      holds(
        "no two pictures are the same",
        false,
        name + " == " + hashes.get(digest),
        "different states",
      );
    } else {
      hashes.set(digest, name);
    }
  }
  holds("16 pictures, every one of a different state", hashes.size === 16, hashes.size, 16);
} finally {
  try {
    await chrome.stop();
  } catch { /* already gone */ }
  await server.shutdown();
  await reg.closeAll();
  await Deno.remove(home, { recursive: true }).catch(() => {});
}

const failed = claims.filter((c) => !c.ok);
await Deno.writeTextFile(OUT + "report.json", JSON.stringify({ claims, shots }, null, 2) + "\n");
console.log(
  "\n" + (claims.length - failed.length) + " of " + claims.length + " claims held; " +
    Object.keys(shots).length + " PNGs in " + OUT,
);
if (failed.length > 0) Deno.exit(1);
