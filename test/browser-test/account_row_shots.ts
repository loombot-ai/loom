#!/usr/bin/env -S deno run -A
/**
 * THE PANEL'S ACCOUNT ROW, AS A PERSON SEES IT (owner's ruling, 2026-11-09).
 *
 * WHAT THIS CLOSES. The row lost its first word - it printed the machine's name, which on the owner's machine is a
 * container's twelve hex characters (`c0c7db018bed`), an id nobody can act on - and what took that place is the
 * state in words: `loombot online`. The press under it stopped saying `Bind to loom` (which says
 * nothing a person wants) and says `Remote access`, with a phone beside it, and the account page's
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
 * **SINCE 2026-11-24/28 THE ROW IS ONE BUTTON, AND THE STATE IS THE PHONE'S INK PLUS `aria-pressed`** - the state
 * words, the dot and the door described above are gone, and `EXPECT` below says what replaced them. **AND SINCE
 * 2026-01-01 ITS WORDS ARE THE ACCOUNT** (owner): the address on the credential this rig writes - the same word
 * the phone's row says - while the machine is signed in and knows one, and `Remote access`, the facility's name,
 * only where there is no account to name - and the accessible name and `title` are `Remote access` where the row
 * says the facility and `Remote access — <address>` where it says the account (WCAG 2.5.3, the visible word
 * inside the name). FOUR
 * LINK STATES, the four a relay box can answer:
 *
 *   unbound       no credential: grey, `bind`, and the unsigned machine's one sentence under it
 *   after-press   bound and the link is up: GREEN, pressed, `unbind` (which asks first)
 *   reconnecting  bound and the link is trying: grey, `dial`
 *   link-down     bound and the link is off: grey, `dial` - the same row as reconnecting, by design
 *
 * EACH AT 390x844 AND 1280x900, IN LIGHT AND IN DARK: 16 PNGs into `test/browser-test/evidence-account-row/`,
 * with `report.json` beside them. The pictures must split into exactly the three drawings (reconnecting and
 * link-down are one), in every mode - a screenshot of the wrong part of the page photographs one state many times.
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
} from "./lib/cdp.ts";
import { evidence } from "./lib/rig.ts";
import { AUTH, sessionCookie } from "../../tests/authed.ts";
import { Registry } from "../../loombot/registry.ts";
import { parseLoombotArgv, serveRegistry, sessionOptionsFor } from "../../loombot/serve.ts";
import type { RelayBox } from "../../loombot/routes.ts";
// NO `RelayLinkView` HERE ANY MORE (2026-11-10): the box's link carries `failures` as well, which the panel's
// view does not - the row draws three words and an instant, `/apis/server` reports the link's own count.
type LinkNow = {
  readonly state: "connected" | "reconnecting" | "off";
  readonly failures: number;
  readonly since: number;
};
import { DEFAULT_ACCOUNT_ORIGIN, writeAccount } from "../../loombot/account.ts";
import { ROW_LABEL, UNSIGNED_LINE } from "../../shared/account_line.ts";

const OUT = (await evidence("account-row")) + "/";
await Deno.mkdir(OUT, { recursive: true });

const ACCOUNT = "u_2effbade1a2b3c4d";
const DEVICE_ID = "9f".repeat(16);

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

/**
 * **THE ADDRESS THIS RIG'S CREDENTIAL CARRIES** (owner, 2026-01-01): the row is the ACCOUNT now, so the label this
 * rig asserts in its bound states is an address and not the facility's name. A FIXTURE - no account service
 * answered it, and it is nobody's mailbox.
 *
 * **39 CHARACTERS, ON PURPOSE** (review of #223): the "the label is not clipped" claim below is measured against
 * an address the row's width could fail to hold - a short fixture would measure nothing.
 */
const EMAIL = "someone.with.a.long.address@example.test";

async function setBound(bound: boolean): Promise<void> {
  if (bound) {
    await writeAccount(
      {
        origin: DEFAULT_ACCOUNT_ORIGIN,
        deviceId: DEVICE_ID,
        session: "row-rig-session",
        account: ACCOUNT,
        accountEmail: EMAIL,
      },
      { scope: home, origin: DEFAULT_ACCOUNT_ORIGIN },
    );
  } else {
    await Deno.remove(home + "/.loom/account.json").catch(() => {});
  }
}

const STATES = [
  { name: "unbound", bound: false, on: false, link: null },
  {
    name: "after-press",
    bound: true,
    on: true,
    // `failures` IS PART OF THE LINK'S ANSWER SINCE 2026-11-10 (`loombot/routes.ts` `RelayBox.link`): it is
    // what `/apis/server` reports beside the state, and the row this rig photographs does not draw it.
    link: { state: "connected", failures: 0, since: Date.now() - 60_000 },
  },
  {
    name: "reconnecting",
    bound: true,
    on: true,
    link: { state: "reconnecting", failures: 2, since: Date.now() - 90_000 },
  },
  { name: "link-down", bound: true, on: false, link: null },
] as const;

/**
 * WHAT EACH STATE MUST DRAW, as ONE table (the rig used to carry the answers inline and they went stale the day the
 * row's words changed, which is what a table read from one place does not).
 *
 * **THE DESIGN THIS TABLE WAS WRITTEN FOR IS GONE, AND THIS IS THE ONE THAT REPLACED IT** (rewritten 2026-12-20).
 * Until 2026-11-24 the row was a STATE IN WORDS (`loombot online` / `offline` / `on your phone`) with a live dot and
 * a door to the account page, over a press that said `Use from another device`. Two commits replaced all of that
 * (718cf8c6 "loses the dot", a3238282 "the row names the thing"): ONE button, whose words are the ACCOUNT once
 * the machine knows one (owner, 2026-01-01) and `Remote access` otherwise, and the state is the phone's INK -
 * `--ok` green while the machine works, `--dim`
 * grey while it does not - PLUS `aria-pressed`, the same fact for a reader who never sees a colour. So every claim
 * about state words, the dot, the door and the word count has no element left to be about; they are RETIRED, and
 * what this rig still measures that no other rig does is the LINK: four answers of a real relay box, at two widths
 * and two themes. `remote_row_shots.ts` measures the press's own life (enabling, failed) on the same row.
 *
 *   unbound       no credential            bind   (a navigation to the account page), grey, the unsigned sentence
 *   after-press   bound, link connected    unbind (asks first), GREEN, pressed
 *   reconnecting  bound, link trying       dial   (/apis/account/relay), grey - "not working" is the one question
 *   link-down     bound, link off          dial, grey - the SAME ROW as reconnecting, by design (account_line.ts
 *                                          `working`: connected, or not)
 */
const EXPECT: Record<
  string,
  {
    action: string;
    act: string;
    state: string;
    ink: "ok" | "dim";
    pressed: string;
    sentence: boolean;
  }
> = {
  unbound: {
    action: "/apis/account/bind",
    act: "bind",
    state: "enable",
    ink: "dim",
    pressed: "false",
    sentence: true,
  },
  "after-press": {
    action: "/apis/account/unbind",
    act: "unbind",
    state: "working",
    ink: "ok",
    pressed: "true",
    sentence: false,
  },
  reconnecting: {
    action: "/apis/account/relay",
    act: "dial",
    state: "enable",
    ink: "dim",
    pressed: "false",
    sentence: false,
  },
  "link-down": {
    action: "/apis/account/relay",
    act: "dial",
    state: "enable",
    ink: "dim",
    pressed: "false",
    sentence: false,
  },
};

// ── THE READINGS, in the page, as strings (the repo's own convention: `document` exists there, not here) ────
const READ = `(() => {
  const row = document.getElementById("acctline");
  const box = (e) => { if (!e) return null; const r = e.getBoundingClientRect();
    return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height),
             right: Math.round(r.right) }; };
  const press = document.getElementById("acctbtn");
  const icon = press ? press.querySelector(".accticon") : null;
  const label = press ? press.querySelector(".acctlabel") : null;
  const why = document.getElementById("acctwhy");
  // THE THEME'S TWO INKS, resolved by the browser on a probe, so "green" is the theme's green in light AND in dark.
  const ink = (v) => { const p = document.createElement("span"); p.style.color = v; document.body.appendChild(p);
    const c = getComputedStyle(p).color; p.remove(); return c; };
  return {
    rowText: row ? (row.textContent || "").trim() : null,
    rowHTML: row ? row.outerHTML : null,
    pressText: press ? (press.textContent || "").trim() : null,
    pressAction: row ? row.getAttribute("action") : null,
    pressAct: row ? row.getAttribute("data-press") : null,
    pressState: press ? press.getAttribute("data-state") : null,
    pressed: press ? press.getAttribute("aria-pressed") : null,
    pressName: press ? press.getAttribute("aria-label") : null,
    pressTitle: press ? press.getAttribute("title") : null,
    pressBox: box(press),
    iconInk: icon ? getComputedStyle(icon).color : null,
    iconHidden: icon ? icon.getAttribute("aria-hidden") : null,
    iconBox: box(icon),
    labelClipped: !!label && label.scrollWidth > label.clientWidth + 1,
    why: why && why.getClientRects().length > 0 ? (why.textContent || "").trim() : null,
    inks: { ok: ink("var(--ok)"), dim: ink("var(--dim)") },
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
/** Each state's row markup, per mode: reconnecting and link-down must be the same bytes. */
const rows: Record<string, string> = {};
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

      // WHAT THE ROW DRAWS IN THIS STATE - from the table, so a state and its drawing cannot come apart again.
      const want = EXPECT[state.name];
      const inks = read.inks as { ok: string; dim: string };
      // **THE WORDS ARE THE ACCOUNT WHEN THE MACHINE IS SIGNED IN AND KNOWS ONE** (owner, 2026-01-01), the
      // facility's name otherwise - so the one state with no credential reads `Remote access` and the three bound
      // ones read the address this rig wrote on the credential: the desktop row and the phone's row agree.
      const wantLabel = state.bound ? EMAIL : ROW_LABEL;
      holds(
        name + ": the row says " + JSON.stringify(wantLabel) +
          (state.bound
            ? " - the account it is signed in as"
            : " - the facility, with no account to name"),
        read.pressText === wantLabel,
        read.pressText,
        wantLabel,
      );
      // **AND THE FACILITY IS STILL NAMED FOR A READER WHO HEARS THE BUTTON AND FOR A HOVER, WITH THE VISIBLE
      // WORD INSIDE THE NAME** (WCAG 2.5.3, Label in Name): `Remote access` where the row says the facility, and
      // `Remote access — <address>` where it says the account - so the name is never a word the row does not
      // show, and a hover shows the WHOLE address even when the row could not fit it.
      const wantName = state.bound ? ROW_LABEL + " — " + EMAIL : ROW_LABEL;
      holds(
        name + ": the button is called " + JSON.stringify(wantName) +
          " to a screen reader and on hover",
        read.pressName === wantName && read.pressTitle === wantName,
        { ariaLabel: read.pressName, title: read.pressTitle },
        { ariaLabel: wantName, title: wantName },
      );
      // AND THE VISIBLE WORD IS INSIDE THE ACCESSIBLE NAME, whether or not the row had the width for all of it.
      holds(
        name + ": the visible word is inside the accessible name",
        String(read.pressName || "").includes(String(read.pressText || "\u0000")),
        { name: read.pressName, visible: read.pressText },
        "the visible label is a substring of the accessible name",
      );
      holds(
        name + ": the press is `" + want.act + "`, posting to " + want.action + ", data-state " +
          want.state,
        read.pressAction === want.action && read.pressAct === want.act &&
          read.pressState === want.state,
        { action: read.pressAction, act: read.pressAct, state: read.pressState },
        { action: want.action, act: want.act, state: want.state },
      );
      holds(
        name + ": the phone is the theme's " + (want.ink === "ok" ? "GREEN" : "grey") +
          ", and it is decoration",
        read.iconInk === inks[want.ink] &&
          read.iconInk !== inks[want.ink === "ok" ? "dim" : "ok"] &&
          read.iconHidden === "true",
        { ink: read.iconInk, hidden: read.iconHidden },
        { ink: inks[want.ink], hidden: "true" },
      );
      // **THE STATE FOR A READER WHO CANNOT SEE THE INK** (a3238282, 2026-11-28: "plus `aria-pressed`,
      // which the served bytes carry").
      holds(
        name + ": aria-pressed says the same thing the ink does",
        read.pressed === want.pressed,
        read.pressed,
        want.pressed,
      );
      holds(
        name + ": the phone is drawn, and at the text's size",
        read.iconBox !== null && (read.iconBox as { w: number }).w >= 10 &&
          (read.iconBox as { w: number }).w <= 16,
        read.iconBox,
        "10..16 px wide",
      );
      holds(
        name +
          (want.sentence
            ? ": the unsigned machine's one sentence is under the row"
            : ": and no sentence under it"),
        want.sentence ? read.why === UNSIGNED_LINE : read.why === null,
        read.why,
        want.sentence ? UNSIGNED_LINE : null,
      );
      // THE MACHINE'S NAME AND ANY ID IT WOULD PRINT ARE NOWHERE ON THE ROW (the 2026-11-09 claim, still the rule).
      holds(
        name + ": no machine name and no hex id on the row",
        !String(read.rowHTML || "").includes("accthost") &&
          !String(read.rowHTML || "").includes(Deno.hostname()) &&
          !/[0-9a-f]{12}/.test(String(read.rowText || "")),
        read.rowText,
        "the label alone",
      );
      holds(
        name + ": the label is not clipped and the press is inside the column",
        read.labelClipped === false && read.pressBox !== null &&
          (read.pressBox as { right: number }).right <= (read.viewport as { w: number }).w,
        { clipped: read.labelClipped, press: read.pressBox, viewport: read.viewport },
        "no ellipsis, right <= viewport width",
      );
      rows[name] = String(read.rowHTML || "");
    }
  }

  // RECONNECTING AND LINK-DOWN ARE ONE ROW BY DESIGN, AND EVERYTHING ELSE IS A DIFFERENT ROW. The markup says it
  // exactly; the pictures say it for the eye - a rig that photographed one state four times would pass every claim
  // above, so the pictures must split into exactly the three drawings the table names, in every mode.
  for (const mode of MODES) {
    const tag = "-" + mode.width + "-" + mode.scheme;
    holds(
      "reconnecting" + tag + " and link-down" + tag + " draw the SAME row (both are `not working`)",
      rows["reconnecting" + tag] !== undefined &&
        rows["reconnecting" + tag] === rows["link-down" + tag],
      { reconnecting: rows["reconnecting" + tag], linkDown: rows["link-down" + tag] },
      "byte-identical markup",
    );
  }
  const hashes = new Map<string, string>();
  for (const [name, path] of Object.entries(shots)) {
    const bytes = await Deno.readFile(path);
    const digest = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
      .slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("");
    const seen = hashes.get(digest);
    const sameRowByDesign = seen !== undefined &&
      seen.replace(/^(reconnecting|link-down)/, "") ===
        name.replace(/^(reconnecting|link-down)/, "") &&
      /^(reconnecting|link-down)/.test(seen) && /^(reconnecting|link-down)/.test(name);
    if (seen !== undefined && !sameRowByDesign) {
      holds(
        "no two pictures of DIFFERENT drawings are the same",
        false,
        name + " == " + seen,
        "different states",
      );
    }
    if (seen === undefined) hashes.set(digest, name);
  }
  holds(
    "16 pictures, and 12 different ones: three drawings in each of four modes",
    hashes.size === 12,
    hashes.size,
    12,
  );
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
