#!/usr/bin/env -S deno run -A
/**
 * **REMOTE ACCESS, AS A PERSON SEES IT: ONE ROW, ONE PRESS, FIVE STATES - AND THE FOUR THAT CAN BE PHOTOGRAPHED**
 * (owner's decision, 2026-11-24).
 *
 * WHAT THIS CLOSES. The row used to be a state in words with a live dot and a door to the account page, over a
 * press chosen by `signedIn` alone; the decision replaced all of that with ONE button whose phone is inked grey or
 * green. Every one of those is a claim about a page, and the house rule is that a page is only tested when it is
 * LOOKED AT - so this rig is the looking, at 390x844, in a real Chrome.
 *
 * **AND SINCE 2026-11-28 THE BUTTON SAYS ONE NAME IN EVERY STATE** (the owner: the row is a THING, not an action).
 * It was `Enable remote access` while off and `Disable remote access` while on, so the state was carried by the
 * WORDS and the ink reinforced them; now it is `Remote access` both times, and the state is the ink (`--ok` green
 * while this machine works, `--dim` grey while it does not) PLUS `aria-pressed`, which is the same fact for a
 * reader that never sees a colour. The claims below were rewritten with it: what used to be "two different labels"
 * is "two inks, two pressed states, ONE name".
 *
 * WHAT IS REAL: a real loombot's own wiring - `Registry` + `serveRegistry`, the two things `loombot/main.ts`
 * mounts - a real page at `/` with the DOCUMENT AND BUNDLE loombot actually serves, a real account credential on
 * disk (`loombot/account.ts` `writeAccount`), and a REAL RELAY BOX (`loombot/routes.ts` `RelayBox`) whose answers
 * this rig sets, because `working` is exactly one of those answers.
 *
 * THE FOUR PICTURES, into `test/browser-test/evidence-remote-row/`:
 *
 *   1-enable         no account: `Remote access`, phone grey, `aria-pressed="false"`, no sentence, no dot, no door
 *   2-disable-green  the link is live: `Remote access`, phone GREEN, `aria-pressed="true"` - the state is the ink
 *   3-enabling       pressed, and the machine has not answered: `enabling…` (an ACTION, so lower case), DISABLED,
 *                    still grey, no animation
 *   4-failed         pressed, dialled, and the link never came up: `Remote access` again with the one line
 *                    under it, `Couldn't turn it on. Try again in a moment.`
 *
 * **THE FIFTH STATE IS THE FIRST ONE, AND THEY DIFFER BY ONE SENTENCE** (the owner, 2026-11-26 corrected the
 * 2026-11-24 decision here). A machine with no account and a machine whose link died draw the SAME ROW, and this
 * rig measures that: the markup with the form's route, the script's token and the unsigned machine's one sentence
 * held out is byte-identical. The sentence - "Use loom from your phone." - is drawn UNDER the row while `signedIn`
 * is false, because that is the one screen where a person with no account learns why the press exists, so the two
 * PICTURES are one line apart and the rig says which line.
 *
 * AND THE ROW IS THE `Settings` ROW'S TWIN: same width, same height, same border, same type - measured, box
 * against box, in the same drawer.
 *
 * HOW IT IS RUN: `deno run -A test/browser-test/remote_row_shots.ts` from the tree root, about 40 seconds (much
 * of it the 15 s deadline state 4 exists to prove). It needs a REAL CHROME (`CHROME=/path` overrides) and NO PORT
 * - the server binds `port: 0` and `cdp.ts` asks the kernel for Chrome's - which is why it is not in
 * `deno task check`: a gate that needed a browser would be red on a machine without one. `deno task orphans
 * --kill` cleans up a headless Chrome an interrupted run left standing.
 */
import {
  type Chrome,
  evaluate,
  launchChrome,
  navigate,
  pressSelector,
  screenshot,
  setCookie,
  until,
} from "./lib/cdp.ts";
import { evidence, gone } from "./lib/rig.ts";
import { AUTH, sessionCookie } from "../../tests/authed.ts";
import { Registry } from "../../loombot/registry.ts";
import { parseLoombotArgv, serveRegistry, sessionOptionsFor } from "../../loombot/serve.ts";
import type { RelayBox } from "../../loombot/routes.ts";
import { DEFAULT_ACCOUNT_ORIGIN, writeAccount } from "../../loombot/account.ts";
import {
  ENABLING_LABEL,
  FAILED_LINE,
  PRESS_BIND,
  PRESS_UNBIND,
  RECONNECTING_LINE,
  ROW_LABEL,
} from "../../shared/account_line.ts";

const OUT = (await evidence("remote-row")) + "/";
await Deno.mkdir(OUT, { recursive: true });

const ACCOUNT = "u_2effbade1a2b3c4d";
const DEVICE_ID = "9f".repeat(16);
/** THE WIDTH THE DECISION WAS MADE AT. A phone, which is what this row is about. */
const PHONE = { width: 390, height: 844 } as const;

const claims: { ok: boolean; claim: string; saw?: unknown; want?: unknown }[] = [];
function holds(claim: string, ok: boolean, saw?: unknown, want?: unknown): void {
  claims.push({ ok, claim, saw, want });
  console.log(
    (ok ? "  ok    " : "  FAILED: ") + claim +
      (ok ? "" : " -- saw " + JSON.stringify(saw) + ", want " + JSON.stringify(want)),
  );
}

// ── THE MACHINE: a real Registry, a real server, and a relay box this rig owns ────────────────────────────────
const home = await Deno.makeTempDir({ prefix: "remote-row-home-" });
const parsed = parseLoombotArgv([]);
if (parsed.kind !== "ok") throw new Error("argv: " + JSON.stringify(parsed));
const reg = new Registry({
  home,
  workdir: home,
  sessionOptions: sessionOptionsFor(parsed.args.agent, { home }),
});

/**
 * THE THREE ANSWERS THE ROW DRAWS FROM, set here and nowhere else.
 *
 * `gate` is the one state a machine cannot show by itself: a press that has been ACCEPTED and not answered,
 * which is what `Enabling…` stands for. `start()` returning a promise nobody resolves is exactly that, and its
 * resolution is the rig's, so the picture is taken while the press is still in the air.
 */
const box = {
  on: false,
  link: null as
    | { state: "connected" | "reconnecting" | "off"; failures: number; since: number }
    | null,
  started: 0,
  /** TRUE WHILE THE NEXT `start()` MUST HANG: the press the rig photographs mid-air. */
  hang: false,
  /** The resolvers of the `start()`s that are hanging, so the rig can let them go after the picture. */
  hung: [] as (() => void)[],
  isOn() {
    return box.on;
  },
  linkNow() {
    return box.link;
  },
  start(): Promise<void> {
    // **A PRESS IS NOT A LINK.** `on` is the rig's answer to "is this machine working", and a start that dialled
    // into nothing must leave it false - which is the state `4-failed` exists to photograph.
    box.started++;
    if (!box.hang) return Promise.resolve();
    return new Promise<void>((resolve) => {
      box.hung.push(resolve);
    });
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
  // request is empty - and an empty mark matches nothing, which is the rule routes.ts states for a server with
  // no relay at all.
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

const bound = (on: boolean) =>
  on
    ? writeAccount(
      {
        origin: DEFAULT_ACCOUNT_ORIGIN,
        deviceId: DEVICE_ID,
        session: "row-rig-session",
        account: ACCOUNT,
      },
      { scope: home, origin: DEFAULT_ACCOUNT_ORIGIN },
    )
    : Deno.remove(home + "/.loom/account.json").catch(() => {});

// ── THE READINGS, in the page, as a string (the repo's own convention: `document` exists there, not here) ─────
const READ = `(() => {
  const acct = document.getElementById("account");
  const btn = document.getElementById("acctbtn");
  const form = document.getElementById("acctline");
  const err = document.getElementById("accterr");
  const label = acct && acct.querySelector(".acctlabel");
  const icon = acct && acct.querySelector(".accticon");
  // THE THEME'S OWN INK, resolved by the browser rather than written here: a colour copied into a rig is a
  // colour that stops being the theme's the day the palette moves.
  const inkOf = (v) => {
    const p = document.createElement("span");
    p.style.color = v;
    document.body.appendChild(p);
    const c = getComputedStyle(p).color;
    p.remove();
    return c;
  };
  const box = (e) => {
    if (!e) return null;
    const r = e.getBoundingClientRect();
    return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width),
             h: Math.round(r.height), right: Math.round(r.right) };
  };
  const style = (e) => {
    if (!e) return null;
    const s = getComputedStyle(e);
    return {
      border: s.borderTopWidth + " " + s.borderTopStyle + " " + s.borderTopColor,
      radius: s.borderTopLeftRadius,
      font: s.fontSize + "/" + s.lineHeight,
      family: s.fontFamily,
      bg: s.backgroundColor,
      colour: s.color,
    };
  };
  return {
    hasRow: !!(acct && btn && form),
    rowHTML: acct ? acct.outerHTML : null,
    rowText: acct ? (acct.textContent || "").trim() : null,
    label: label ? (label.textContent || "").trim() : null,
    words: btn ? (btn.textContent || "").trim().split(/\\s+/).filter((w) => w !== "").length : null,
    state: btn ? btn.dataset.state : null,
    pressed: btn ? btn.getAttribute("aria-pressed") : null,
    press: form ? (form.dataset.press || null) : null,
    postTo: form ? form.getAttribute("action") : null,
    disabled: btn ? btn.disabled : null,
    ink: icon ? getComputedStyle(icon).color : null,
    grey: inkOf("var(--dim)"),
    green: inkOf("var(--ok)"),
    iconBox: box(icon),
    // ONE PRESS AND NOTHING ELSE: no second button, no dot, no door, and no sentence but the failure's.
    buttons: acct ? acct.querySelectorAll("button").length : 0,
    forms: acct ? acct.querySelectorAll("form").length : 0,
    dots: acct ? acct.querySelectorAll(".dot").length : 0,
    doors: acct ? acct.querySelectorAll("a").length : 0,
    paragraphs: acct ? acct.querySelectorAll("p").length : 0,
    // NO ANIMATION, which the decision asks for by name on the press's own state.
    animations: acct ? acct.getAnimations({ subtree: true }).length : 0,
    said: err ? (err.textContent || "").trim() : null,
    saidShown: !!(err && err.getClientRects().length > 0),
    btnBox: box(btn),
    settingsBox: box(document.getElementById("provbtn")),
    btnStyle: style(btn),
    settingsStyle: style(document.getElementById("provbtn")),
    // THE ROW'S TYPOGRAPHY (the owner, 2026-11-25): the press and the Settings row above it are one box and were
    // still two rules - this one was CENTRED because it wears .open, which is the new-session link's shape. The
    // reading is where the words sit: the press's own alignment, the phone at the content's left edge, the label
    // after it, and the chevron that only the row which NAVIGATES carries.
    // **THE DRAWER'S TYPE, WALKED THE SAME WAY AS THE PAGE'S** (the owner, 2026-11-26): every element of the panel
    // and its computed style, because "it looks consistent" is not a check.
    typeScale: (() => {
      const sizes = {};
      const leads = {};
      const families = {};
      const controls = [];
      const bump = (m, k) => {
        m[k] = (m[k] || 0) + 1;
      };
      for (const e of document.querySelectorAll("#panel, #panel *")) {
        const s = getComputedStyle(e);
        bump(sizes, s.fontSize);
        bump(leads, s.lineHeight);
        bump(families, s.fontFamily);
        if (/^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(e.tagName)) {
          controls.push({ tag: e.tagName.toLowerCase(), size: s.fontSize, family: s.fontFamily });
        }
      }
      return { sizes, leads, families, controls };
    })(),
    align: btn ? getComputedStyle(btn).textAlign : null,
    iconLeft: icon ? Math.round(icon.getBoundingClientRect().left) : null,
    labelLeft: label ? Math.round(label.getBoundingClientRect().left) : null,
    contentLeft: btn
      ? Math.round(
        btn.getBoundingClientRect().left + (parseFloat(getComputedStyle(btn).paddingLeft) || 0),
      )
      : null,
    chevrons: acct ? acct.querySelectorAll("${gone(".chev")}").length : null,
    settingsChevrons: (() => {
      const s = document.getElementById("provbtn");
      return s ? s.querySelectorAll("${gone(".chev")}").length : null;
    })(),
    rowBox: box(acct),
    drawer: document.body.getAttribute("data-drawer"),
    viewport: { w: window.innerWidth, h: window.innerHeight },
  };
})()`;

type Reading = {
  hasRow: boolean;
  rowHTML: string | null;
  rowText: string | null;
  label: string | null;
  words: number | null;
  state: string | null;
  /** WHAT `aria-pressed` ANSWERS: the state said beside the name, for a reader that cannot see the ink. */
  pressed: string | null;
  press: string | null;
  postTo: string | null;
  disabled: boolean | null;
  ink: string | null;
  grey: string;
  green: string;
  iconBox: { w: number; h: number } | null;
  buttons: number;
  forms: number;
  dots: number;
  doors: number;
  paragraphs: number;
  animations: number;
  said: string | null;
  saidShown: boolean;
  btnBox: { x: number; y: number; w: number; h: number; right: number } | null;
  settingsBox: { x: number; y: number; w: number; h: number; right: number } | null;
  btnStyle: {
    border: string;
    radius: string;
    font: string;
    family: string;
    bg: string;
    colour: string;
  };
  settingsStyle: {
    border: string;
    radius: string;
    font: string;
    family: string;
    bg: string;
    colour: string;
  };
  align: string | null;
  iconLeft: number | null;
  labelLeft: number | null;
  contentLeft: number | null;
  chevrons: number | null;
  settingsChevrons: number | null;
  rowBox: { x: number; y: number; w: number; h: number; right: number } | null;
  typeScale: {
    sizes: Record<string, number>;
    leads: Record<string, number>;
    families: Record<string, number>;
  };
  drawer: string | null;
  viewport: { w: number; h: number };
};

/** ONE LOAD, ONE DRAWER, ONE ROW: the shape every state below starts from. */
async function openDrawer(chrome: Chrome): Promise<Reading> {
  await navigate(chrome, base + "/", { timeoutMs: 30_000 });
  // AT 390 THE PANEL IS A DRAWER, AND THE ROW IS INSIDE IT: a reading of a `display:none` subtree is a reading
  // of nothing (every box 0x0, and every screenshot the same screenshot).
  await pressSelector(chrome, "#menu");
  await until(
    chrome,
    'document.body.getAttribute("data-drawer") === "open"',
    { what: "the drawer to open", timeoutMs: 5_000 },
  );
  return await evaluate<Reading>(chrome, READ);
}

/**
 * **TAKE THE POINTER OFF THE ROW.** A press leaves the mouse where it was, and `#panel .open:hover` draws a
 * different border - so a picture taken straight after a press would measure and show the HOVER row and the claim
 * that it is the Settings row's twin would fail on a difference no person sees. Parked in the drawer's own empty
 * space, which is over no control.
 */
async function park(chrome: Chrome): Promise<void> {
  await chrome.cdp.send("Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x: PHONE.width - 10,
    y: PHONE.height - 10,
    button: "none",
    clickCount: 0,
  });
}

/** THE ONE CLAIM EVERY PICTURE CARRIES: one press, no second control, no old row. */
function oneRow(name: string, read: Reading): void {
  holds(
    name + ": the row is ONE button in ONE form, and the phone is drawn",
    read.buttons === 1 && read.forms === 1 && read.iconBox !== null,
    { buttons: read.buttons, forms: read.forms, icon: read.iconBox },
    { buttons: 1, forms: 1, icon: "1em square" },
  );
  holds(
    name + ": no dot, no door, no second control",
    read.dots === 0 && read.doors === 0,
    { dots: read.dots, doors: read.doors },
    { dots: 0, doors: 0 },
  );
  // THE STATE WORDS ARE GONE, not merely hidden: "loom online", "offline", "on your phone" and the invitation
  // sentence are what the decision deleted, and a row that carried one of them would be the old row with a new
  // button bolted on.
  for (const gone of ["online", "offline", "on your phone", "Reach this machine"]) {
    holds(
      name + ": the words " + JSON.stringify(gone) + " are not on the row",
      !(read.rowText || "").toLowerCase().includes(gone.toLowerCase()),
      read.rowText,
      "no " + gone,
    );
  }
  // AND IT IS THE `Settings` ROW'S TWIN: same width, same height, same border, same type, in one column.
  const a = read.btnBox;
  const b = read.settingsBox;
  holds(
    name + ": the press is the Settings row's own size",
    !!a && !!b && a.x === b.x && Math.abs(a.w - b.w) <= 1 && Math.abs(a.h - b.h) <= 1,
    { press: a, settings: b },
    "same left, same width, same height (1px)",
  );
  // **AND ITS WORDS SIT WHERE THE SETTINGS ROW'S DO** (the owner, 2026-11-25): left, with the phone leading them.
  holds(
    name +
      ": the row is LEFT-aligned, the phone leads it, and nothing sits at its right",
    read.align === "left" && read.iconLeft !== null && read.contentLeft !== null &&
      Math.abs(read.iconLeft - read.contentLeft) <= 1 &&
      read.labelLeft !== null && read.iconLeft !== null && read.labelLeft > read.iconLeft &&
      // NO CHEVRON ON EITHER (the owner, 2026-11-26): the drawer's rows are one kind of thing.
      read.chevrons === 0 && read.settingsChevrons === 0,
    {
      align: read.align,
      icon: read.iconLeft,
      content: read.contentLeft,
      label: read.labelLeft,
      chevrons: read.chevrons,
      settingsChevrons: read.settingsChevrons,
    },
    "left, the phone first, no chevron on the press",
  );
  holds(
    name + ": the press is the Settings row's own border, radius and type",
    JSON.stringify(read.btnStyle) === JSON.stringify(read.settingsStyle),
    { press: read.btnStyle, settings: read.settingsStyle },
    "identical",
  );
  const ts = read.typeScale as {
    sizes: Record<string, number>;
    leads: Record<string, number>;
    families: Record<string, number>;
  };
  holds(
    name + ": the drawer's PANEL has at most four font sizes and ONE family, controls included",
    Object.keys(ts.sizes).length <= 4 && Object.keys(ts.families).length === 1 &&
      Object.keys(ts.leads).length <= 6,
    {
      sizes: Object.keys(ts.sizes),
      leads: Object.keys(ts.leads),
      families: Object.keys(ts.families),
    },
    "at most four sizes, one family",
  );
  holds(
    name + ": the row is on the screen, in a 390x844 viewport",
    !!read.rowBox && read.rowBox.h > 0 && read.rowBox.w > 0 &&
      read.rowBox.right <= read.viewport.w &&
      read.viewport.w === PHONE.width && read.viewport.h === PHONE.height,
    { row: read.rowBox, viewport: read.viewport },
    "inside the column",
  );
}

const shots: Record<string, string> = {};
const extra: Record<string, unknown> = {};
const chrome: Chrome = await launchChrome({ width: 1280, height: 900 });
// THE SESSION, AS A BROWSER CARRIES IT AND NOTHING ELSE: a panel with no cookie answers 303 to `/pairing`, which
// is a rig that photographs the pairing page and calls it the account row.
const [cookieName, cookieValue] = (await sessionCookie(home)).split("=");
await setCookie(chrome, {
  name: cookieName,
  value: cookieValue,
  domain: "127.0.0.1",
  path: "/",
  secure: false,
});
try {
  await chrome.cdp.send("Emulation.setDeviceMetricsOverride", {
    width: PHONE.width,
    height: PHONE.height,
    deviceScaleFactor: 2,
    mobile: true,
  });
  // ONE SCHEME, LIGHT: the decision is about a label and an ink, and the light palette is the one the two tokens
  // were picked against. The dark half is `shared/theme.ts`'s, and it is not what this row changed.
  await chrome.cdp.send("Emulation.setEmulatedMedia", {
    media: "",
    features: [{ name: "prefers-color-scheme", value: "light" }],
  });

  // ── 1-enable: no account ────────────────────────────────────────────────────────────────────────────────────
  console.log("\n=== 1-enable");
  await bound(false);
  box.on = false;
  box.link = null;
  box.hang = false;
  const signedOut = await openDrawer(chrome);
  shots["1-enable"] = OUT + "1-enable.png";
  await screenshot(chrome, shots["1-enable"]);
  holds(
    "1-enable: the press says " + JSON.stringify(ROW_LABEL) +
      ", grey, `aria-pressed` false, and posts to the bind",
    signedOut.label === ROW_LABEL && signedOut.state === "enable" &&
      signedOut.press === "bind" && signedOut.postTo === "/apis/account/bind" &&
      signedOut.ink === signedOut.grey && signedOut.pressed === "false" &&
      signedOut.disabled === false,
    signedOut,
    { label: ROW_LABEL, ink: "grey", pressed: "false", postTo: "/apis/account/bind" },
  );
  holds(
    "1-enable: no line under the press, and nothing animating",
    !signedOut.saidShown && signedOut.animations === 0,
    { said: signedOut.saidShown, animations: signedOut.animations },
    { said: false, animations: 0 },
  );
  // **AND THE SENTENCE IT WOULD LEAVE IS STILL THE GENERIC ONE** (2027-01-01): a machine with no link view and
  // no account has nothing to say about WHY, so `#accterr` carries `FAILED_LINE` - in the document, hidden,
  // until a press fails. A machine that does have a link view gets its own sentence: see 4-failed.
  holds(
    "1-enable: the sentence it would leave is the generic one, and it is hidden",
    signedOut.said === FAILED_LINE && !signedOut.saidShown,
    { said: signedOut.said, shown: signedOut.saidShown },
    { said: FAILED_LINE, shown: false },
  );
  oneRow("1-enable", signedOut);

  // ── 2-disable-green: the link is live ───────────────────────────────────────────────────────────────────────
  console.log("\n=== 2-disable-green");
  await bound(true);
  box.on = true;
  box.link = { state: "connected", failures: 0, since: Date.now() - 60_000 };
  box.hang = false;
  const working = await openDrawer(chrome);
  shots["2-disable-green"] = OUT + "2-disable-green.png";
  await screenshot(chrome, shots["2-disable-green"]);
  holds(
    "2-disable-green: the press says " + JSON.stringify(ROW_LABEL) +
      ", GREEN, `aria-pressed` true, and posts to the unbind",
    working.label === ROW_LABEL && working.state === "working" &&
      working.postTo === "/apis/account/unbind" && working.ink === working.green &&
      working.ink !== working.grey && working.pressed === "true" &&
      working.disabled === false,
    { label: working.label, ink: working.ink, grey: working.grey, green: working.green },
    { label: ROW_LABEL, ink: "the theme's green" },
  );
  holds(
    "2-disable-green: the STATE is the difference - two inks, two pressed states, and ONE name",
    working.ink !== signedOut.ink && working.pressed === "true" && signedOut.pressed === "false" &&
      working.label === signedOut.label && working.label === ROW_LABEL,
    {
      working: { ink: working.ink, pressed: working.pressed, label: working.label },
      resting: { ink: signedOut.ink, pressed: signedOut.pressed, label: signedOut.label },
    },
    "the ink and `aria-pressed` say which state, the label says which thing",
  );
  // **THE PRESS THAT TAKES SOMETHING AWAY ASKS FIRST, AND THE TOKEN IS HOW THE SCRIPT KNOWS** (2026-11-29). This
  // claim used to read "disabling needs no script, so there is no data-press" - TRUE UNTIL 2026-11-28, when
  // `ca6f9c8` put the page's confirm card in front of the unbind and gave every press its token
  // (`shared/account_line.ts` `press`: bind for the account page, dial for the redial, unbind for the one that
  // asks). The token is on the FORM, beside the route it belongs to. A page with no script still posts the same
  // form to the same route - that is the progressive half, and `oneRow` below is what holds the row to it - but the
  // script's own answer to `unbind` is the card, so "there is no data-press" was asserting a design that was
  // deliberately replaced.
  holds(
    "2-disable-green: the press that takes access away is asked first, so its token says unbind",
    working.press === PRESS_UNBIND && signedOut.press === PRESS_BIND,
    { working: working.press, resting: signedOut.press },
    { working: PRESS_UNBIND, resting: PRESS_BIND },
  );
  oneRow("2-disable-green", working);

  // ── THE FIFTH STATE, unphotographed because it is the FIRST one ─────────────────────────────────────────────
  console.log("\n=== the two enables, side by side");
  await bound(true);
  box.on = false;
  box.link = null;
  box.hang = false;
  const signedInOff = await openDrawer(chrome);
  const settle = (html: string | null) =>
    (html || "")
      .replace(/action="\/apis\/account\/[a-z]+"/, 'action="(the route)"')
      .replace(/data-press="[a-z]+"/, 'data-press="(the script s)"')
      // **AND THE ONE SENTENCE AN UNSIGNED MACHINE GETS IS HELD OUT** (the owner, 2026-11-26): it is the state's
      // own, it is drawn only while `signedIn` is false, and it is the ONE difference the two enables are allowed to
      // have - the PRESS is still one row, which is what this claim is about. It is asserted on its own below.
      .replace(/<p id="acctwhy" class="acctwhy">[^<]*<\/p>/, "");
  holds(
    "the two enables are the same row: byte-identical but for the route, the script's token and the unsigned sentence",
    settle(signedInOff.rowHTML) === settle(signedOut.rowHTML),
    { bound: settle(signedInOff.rowHTML), unbound: settle(signedOut.rowHTML) },
    "identical",
  );
  holds(
    "1-enable: and the unsigned machine is the one that is TOLD, in one sentence, why the press exists",
    (signedOut.rowHTML || "").includes("Use loom from your phone.") &&
      !(signedInOff.rowHTML || "").includes("acctwhy"),
    { unsigned: signedOut.paragraphs, signedIn: signedInOff.paragraphs },
    "one sentence, on the unsigned machine only",
  );
  const twin = await Deno.makeTempDir({ prefix: "remote-row-twin-" });
  const twinPng = twin + "/signed-in-off.png";
  await screenshot(chrome, twinPng);
  const digest = async (path: string) => {
    const bytes = await Deno.readFile(path);
    return [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
      .slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("");
  };
  const same = (await digest(twinPng)) === (await digest(shots["1-enable"]));
  extra["signed-in-off-is-the-same-picture"] = same;
  // **THE TWO PICTURES DIFFER BY ONE SENTENCE, AND THAT IS HIS CALL** (the owner, 2026-11-26). Until today this
  // claim was "identical bytes", because a person who could tell the two states apart would learn which act they
  // were about to perform. He decided the unsigned machine IS told, under the row, what a phone has to do with it -
  // so the pictures cannot be identical and the claim is the difference: one line, on the unsigned one, and both
  // presses otherwise the same row. The DOM half above is where that is proved exactly; this is the pixel half.
  holds(
    "the two enables are the same picture but for the unsigned sentence - one line, and only there",
    !same && (signedOut.rowHTML || "").includes("Use loom from your phone.") &&
      !(signedInOff.rowHTML || "").includes("acctwhy"),
    same ? "identical bytes: the sentence is not on the picture" : "one line apart",
    "one line apart, and it is the unsigned one that carries it",
  );
  await Deno.remove(twin, { recursive: true }).catch(() => {});

  // ── 3-enabling: pressed, and the machine has not answered ───────────────────────────────────────────────────
  console.log("\n=== 3-enabling");
  box.hang = true;
  box.hung.length = 0;
  await openDrawer(chrome);
  // **THE PRESS ITSELF IS THE INPUT**, and what it must do before the machine has answered is the claim: a person
  // who is not told "on the spot" presses the button three times and does three things.
  await pressSelector(chrome, "#acctbtn");
  // THE ANSWER ON THE SPOT (`client/panel.js` `acctBusy`): the words and the disabled button are there before the
  // machine has said anything, and the press's own request is still in the air behind this rig's gate.
  await until(
    chrome,
    `document.getElementById("acctbtn").disabled === true`,
    { what: "the press to answer on the spot", timeoutMs: 5_000 },
  );
  await park(chrome);
  const enabling = await evaluate<Reading>(chrome, READ);
  shots["3-enabling"] = OUT + "3-enabling.png";
  await screenshot(chrome, shots["3-enabling"]);
  holds(
    "3-enabling: the press says " + JSON.stringify(ENABLING_LABEL) +
      ", is DISABLED, and is still grey",
    enabling.label === ENABLING_LABEL && enabling.disabled === true &&
      enabling.state === "enable" && enabling.ink === enabling.grey &&
      enabling.pressed === "false",
    {
      label: enabling.label,
      disabled: enabling.disabled,
      ink: enabling.ink,
      pressed: enabling.pressed,
    },
    { label: ENABLING_LABEL, disabled: true, ink: "grey", pressed: "false" },
  );
  holds(
    "3-enabling: nothing is animating, and the row still has no sentence",
    enabling.animations === 0 && !enabling.saidShown,
    { animations: enabling.animations, said: enabling.saidShown },
    { animations: 0, said: false },
  );
  oneRow("3-enabling", enabling);
  // THE PRESS IS ANSWERED NOW, so the rig leaves no request hanging behind the next navigation.
  box.hang = false;
  for (const go of box.hung.splice(0)) go();

  // ── 4-failed: pressed, dialled, and the link never came up ──────────────────────────────────────────────────
  console.log("\n=== 4-failed");
  box.hang = false;
  box.on = false;
  // **THE PAGE LOADS WHILE THE LINK IS GONE, AND THE PRESS LANDS ON A LINK THAT IS RECONNECTING** (2027-01-01).
  // That difference is the whole of the claim below: the paragraph in THIS document was drawn with the generic
  // sentence in it, and the sentence the press must end on is the one the machine serves now
  // (`shared/account_line.ts` `RECONNECTING_LINE`, copied by `client/panel.js` `acctSay`). A rig that loaded the
  // reconnecting row and then pressed it could not tell a copy from a snapshot - which is exactly how a copy
  // that never ran passed this file once.
  box.link = null;
  const prePress = await openDrawer(chrome);
  holds(
    "4-failed: the page loaded with the GENERIC sentence in it, hidden",
    prePress.said === FAILED_LINE && !prePress.saidShown,
    { said: prePress.said, shown: prePress.saidShown },
    { said: FAILED_LINE, shown: false },
  );
  // AND NOW THE MACHINE'S LINK IS SOMETHING ELSE: the socket keeps closing, which is the state a bound machine
  // is stuck in, and the one the row names out loud. `box.on` stays FALSE - a link that is dialling is not
  // "working", which is the judgement this whole file exists to pin.
  box.link = { state: "reconnecting", failures: 1379, since: Date.now() - 3_700_000 };
  const dialled = box.started;
  await pressSelector(chrome, "#acctbtn");
  await park(chrome);
  // THE DEADLINE IS THE CLAIM (`client/panel.js` `ACCT_WAIT_MS`): a press that does not end in a working machine
  // must SAY SO rather than stand there saying `Enabling…` for ever. The wait here is longer than the page's own
  // because this is the state that proves the page gives up.
  await until(
    chrome,
    `document.getElementById("accterr") && !document.getElementById("accterr").hidden`,
    { what: "the failed press to say so", timeoutMs: 40_000 },
  );
  const failed = await evaluate<Reading>(chrome, READ);
  shots["4-failed"] = OUT + "4-failed.png";
  await screenshot(chrome, shots["4-failed"]);
  holds(
    "4-failed: the press really was made, and the machine dialled",
    box.started === dialled + 1,
    { before: dialled, after: box.started },
    dialled + 1,
  );
  holds(
    "4-failed: back to " + JSON.stringify(ROW_LABEL) + ", grey, and pressable again",
    failed.label === ROW_LABEL && failed.disabled === false &&
      failed.state === "enable" && failed.ink === failed.grey,
    { label: failed.label, disabled: failed.disabled, ink: failed.ink },
    { label: ROW_LABEL, disabled: false, ink: "grey" },
  );
  holds(
    "4-failed: ONE line under it, and it NAMES THE LINK'S STATE rather than a generic apology",
    failed.saidShown && failed.said === RECONNECTING_LINE && failed.paragraphs === 1,
    { said: failed.said, shown: failed.saidShown, paragraphs: failed.paragraphs },
    { said: RECONNECTING_LINE, shown: true, paragraphs: 1 },
  );
  oneRow("4-failed", failed);

  // AND NO TWO PICTURES ARE THE SAME: a rig that photographed one state four times would pass every claim above.
  const hashes = new Map<string, string>();
  for (const [name, path] of Object.entries(shots)) {
    const d = await (async () => {
      const bytes = await Deno.readFile(path);
      return [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
        .slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("");
    })();
    if (hashes.has(d)) {
      holds("no two pictures are the same", false, name + " == " + hashes.get(d), "four states");
    } else {
      hashes.set(d, name);
    }
  }
  holds("4 pictures, every one of a different state", hashes.size === 4, hashes.size, 4);
} finally {
  try {
    await chrome.stop();
  } catch { /* already gone */ }
  await chrome.removeProfile().catch(() => {});
  await server.shutdown();
  await reg.closeAll();
  await Deno.remove(home, { recursive: true }).catch(() => {});
}

const failed = claims.filter((c) => !c.ok);
await Deno.writeTextFile(
  OUT + "report.json",
  JSON.stringify({ claims, shots, ...extra }, null, 2) + "\n",
);
console.log(
  "\n" + (claims.length - failed.length) + " of " + claims.length + " claims held; " +
    Object.keys(shots).length + " PNGs in " + OUT,
);
if (failed.length > 0) Deno.exit(1);
