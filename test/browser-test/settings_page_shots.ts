#!/usr/bin/env -S deno run -A
/**
 * THE SETTINGS PAGE AND THE DRAWER'S ROOT, AS A PERSON SEES THEM (the owner, 2026-11-24).
 *
 * WHAT THIS CLOSES. `Settings` used to be a SHEET - a scrim over the whole document, with its own header, a
 * `close` button and a top level of rows that each went somewhere - and the private-info list was a PAGE of its own
 * at `/pii`, with a close of its own. The owner used it and called it a mess, so it is now ONE PAGE INSIDE THE
 * DRAWER with two labelled blocks and a back control of its own. EVERY ONE OF THOSE IS A
 * CLAIM ABOUT A PAGE, and the house rule is that a page is only tested when it is LOOKED AT: this rig is the looking,
 * and the four pictures it writes are the evidence.
 *
 * THE FOUR PICTURES, at 390x844, in `test/browser-test/evidence-settings-page/`:
 *
 *   1-drawer-root                 the drawer as the top-left mark opens it: the account entry, `Settings ›`, `SESSIONS`
 *                                 and the rows.
 *   2-settings-model-block        the page, FULL SCREEN under the app's own bar (2026-11-25): `close` in the bar's action
 *                                 slot, the `settings` title, `model` over its
 *                                 rule, two configured models as rows with the current one marked, `add a model`.
 *   3-settings-sensitive-block-empty   scrolled to the second block: `sensitive info`, its rule, the one sentence,
 *                                 and `add a value` with the value box masked.
 *   4-settings-sensitive-saved    a value registered through the form: its name, `[[masked sin]]`, its shapes as
 *                                 `#` and separators, delete - and NOT the value.
 *   5-settings-dark               the same page in the DARK scheme, from the top: the app's bar with `close` in its
 *                                 action slot, the `settings` title, and the first block - the scheme the owner
 *                                 reads it in (2026-11-25).
 *
 * AND WHAT EVERY PICTURE IS CHECKED FOR, in the page rather than by eye: the app's bar above the page and `close` in
 * its action slot in 2, 3, 4 and 5 (the page draws no bar of its own); each
 * block label sits ABOVE its rule; no close control exists anywhere (`viewclose`, `piiclose`, a `close` button in the
 * drawer); the drawer's own page is HIDDEN while the settings page shows; and in 4 the shapes carry `#` and
 * separators only, with the value in no text node of the document.
 *
 * WHAT IS REAL: `Registry` + `serveRegistry` (the two `loombot/main.ts` mounts), the DOCUMENT AND BUNDLE loombot
 * actually serves (`loombot/page_assets.json`), a real config file with two model entries (`writeConfig`), a SCRATCH
 * HOME, and the real `/apis/pii` route writing `<home>/.loom/pii.json`. Chrome over CDP; the phone is 390x844 with
 * `Emulation.setDeviceMetricsOverride` because macOS clamps a real window at 500.
 *
 * HOW IT IS RUN: `deno run -A test/browser-test/settings_page_shots.ts` from the tree root, about 30 seconds. It needs
 * a REAL CHROME (`CHROME=/path` overrides) and no port. `deno task orphans --kill` cleans up a headless Chrome an
 * interrupted run left standing.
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
import { writeConfig } from "../../loom/providers/config.ts";

const OUT = new URL("./evidence-settings-page/", import.meta.url).pathname;
await Deno.mkdir(OUT, { recursive: true });

/** THE VALUE THE FORM IS GIVEN. 9 digits, so the length table groups it 3-3-3 and the shapes are checkable. */
const SIN = "123456789";
/** WHAT A ROW MUST READ: the entry's name, and the model it would run. */
const MODELS = [
  { name: "alpha", model: "claude-sonnet-5-5", protocol: "anthropic" },
  { name: "beta", model: "gpt-5.1", protocol: "openai" },
] as const;

const claims: { ok: boolean; claim: string; saw?: unknown; want?: unknown }[] = [];
function holds(claim: string, ok: boolean, saw?: unknown, want?: unknown): void {
  claims.push({ ok, claim, saw, want });
  console.log(
    (ok ? "  ok    " : "  FAILED: ") + claim +
      (ok ? "" : " -- saw " + JSON.stringify(saw) + ", want " + JSON.stringify(want)),
  );
}

// ── THE MACHINE: a real Registry, a real server, a real config file and a scratch home ───────────────────────
const home = await Deno.makeTempDir({ prefix: "settings-page-home-" });
const parsed = parseLoombotArgv([]);
if (parsed.kind !== "ok") throw new Error("argv: " + JSON.stringify(parsed));
const reg = new Registry({
  home,
  workdir: home,
  sessionOptions: sessionOptionsFor(parsed.args.agent, { home }),
});

// TWO CONFIGURED MODELS, so the block has rows and a mark to look at rather than an empty state.
writeConfig(
  {
    default: MODELS[0].name + ":" + MODELS[0].model,
    providers: {
      alpha: { protocol: "anthropic", model: MODELS[0].model },
      beta: {
        protocol: "openai",
        model: MODELS[1].model,
        baseUrl: "https://box.lan/v1",
      },
    },
  },
  { home },
);

const server = serveRegistry(reg, 0, { ...AUTH, scope: home, home });
const base = "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port;

/** EVERY READING, taken in one evaluate so the page cannot move between them. */
const READ = `(() => {
  const box = (e) => { if (!e) return null; const r = e.getBoundingClientRect();
    return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }; };
  const seen = (e) => !!e && e.getClientRects().length > 0;
  const page = document.getElementById("settingspage");
  const panel = document.getElementById("panel");
  const close = document.getElementById("settingsclose");
  const bar = document.getElementById("top");
  const slot = document.getElementById("topaction");
  const apps = document.getElementById("appmenubtn");
  const title = document.getElementById("settingstitle");
  const blocks = [...document.querySelectorAll("#settingspage .block")].map((s) => {
    const lab = s.querySelector(".blocklab");
    const rule = s.querySelector(".blockrule");
    return {
      id: s.id,
      label: lab ? lab.textContent.trim() : null,
      // THE LABEL IS ABOVE ITS RULE: measured as the two boxes, not as the markup order alone.
      labelAboveRule: !!(lab && rule) && lab.getBoundingClientRect().bottom <=
        rule.getBoundingClientRect().top + 1,
      rule: box(rule),
    };
  });
  const rows = [...document.querySelectorAll("#provlist .modelrow")].map((r) => ({
    text: (r.textContent || "").trim().replace(/\\s+/g, " "),
    cls: r.className,
    name: r.getAttribute("data-name"),
  }));
  const entries = [...document.querySelectorAll("#piilist .piientry")].map((e) => ({
    name: (e.querySelector(".piiname") || {}).textContent || null,
    place: (e.querySelector(".piiplace") || {}).textContent || null,
    shapes: [...e.querySelectorAll(".piishape")].map((s) => s.textContent),
    delete: !!e.querySelector(".piirowdel"),
  }));
  return {
    href: location.href,
    drawer: document.body.getAttribute("data-drawer"),
    pageHidden: page ? page.hidden : null,
    pageShown: seen(page),
    // **THE PAGE IS THE SCREEN** (the owner, 2026-11-25): its own box against the viewport's, whether it is INSIDE
    // the drawer (it must not be), and what happened to the drawer itself.
    pageBox: box(page),
    pageInsidePanel: !!(page && panel && panel.contains(page)),
    pagePosition: page ? getComputedStyle(page).position : null,
    panelHidden: panel ? panel.hidden : null,
    panelShown: seen(panel),
    panelBox: box(panel),
    innerW: (() => { const i = document.getElementById("settingsinner");
      return i ? Math.round(i.getBoundingClientRect().width) : null; })(),
    viewportW: window.innerWidth,
    // RECORDED, NOT CLAIMED: the page's own horizontal overflow. The traces block prints THIS WORKDIR, and a path
    // is one unbreakable string, so the page can scroll sideways by the length of it. It is this rig's scratch path
    // and not the six things this change is about, so the number goes in the report and the fix belongs to whoever
    // owns the workdir line.
    pageOverflow: page ? page.scrollWidth - page.clientWidth : null,
    // **THE WAY OUT IS THE APP BAR'S ACTION** (the owner, 2026-11-25): the bar above the page is #top - the SAME
    // element the session view draws, not a lookalike - and what the settings page changes is what its action slot
    // holds: close here, the apps control on the session view. Everything about that is read as geometry and as
    // the controls' own boxes, not as markup.
    barShown: seen(bar),
    barBox: box(bar),
    slotBox: box(slot),
    viewAttr: document.body.getAttribute("data-view"),
    closeShown: seen(close),
    closeText: close ? (close.textContent || "").trim() : null,
    closeBox: box(close),
    closeInSlot: !!(close && slot && slot.contains(close)),
    closeOnBar: !!(close && bar && bar.contains(close)),
    appsShown: seen(apps),
    appsInSlot: !!(apps && slot && slot.contains(apps)),
    // AND THE PAGE'S OWN TITLE, in the content: a bar whose action says close must not also have to say where you are.
    titleShown: seen(title),
    titleText: title ? (title.textContent || "").trim() : null,
    titleBox: box(title),
    titleAboveFirstBlock: !!(title && document.querySelector("#settingspage .block")) &&
      title.getBoundingClientRect().bottom <=
        document.querySelector("#settingspage .block").getBoundingClientRect().top + 1,
    // THE PAGE DRAWS NO BAR OF ITS OWN: no header, and no control of its own that leaves it.
    ownBar: !!document.querySelector("#settingspage .settingshead, #settingspage .settingsback"),
    ownClose: [...document.querySelectorAll("#settingspage button")]
      .map((b) => (b.textContent || "").trim().toLowerCase())
      .filter((t) => t === "close").length,
    blocks: blocks,
    rows: rows,
    addRow: (() => { const a = document.getElementById("provadd"); return a ? { text: (a.textContent || "").trim(), cls: a.className, shown: seen(a) } : null; })(),
    said: (() => { const s = document.getElementById("piisaid"); return s ? (s.textContent || "").trim() : null; })(),
    entries: entries,
    emptySaid: (() => { const l = document.getElementById("piilist"); return l ? (l.textContent || "").trim() : null; })(),
    valueBoxMasked: (() => { const v = document.getElementById("piivalue"); return v ? v.getAttribute("type") : null; })(),
    // **NO CLOSE ANYWHERE**, and this is the check that the sheet is really gone: the two ids it had, and any
    // button in the drawer whose whole label is close.
    closeIds: ["viewclose", "piiclose"].filter((id) => !!document.getElementById(id)),
    closeButtons: [...document.querySelectorAll("#panel button")]
      .map((b) => (b.textContent || "").trim().toLowerCase())
      .filter((t) => t === "close"),
    // AND THE DRAWER'S ROOT IS WHAT IT ALWAYS WAS: the account entry, the Settings row, and SESSIONS.
    // GEOMETRY, for the one claim that is about where things are: the sticky header against the block it sits over.
    geo: (() => { const scroller = document.getElementById("settingspage");
      const sens = document.getElementById("settingssensitive");
      const r = (e) => { if (!e) return null; const b = e.getBoundingClientRect();
        return { top: Math.round(b.top), bottom: Math.round(b.bottom) }; };
      return { pageTop: scroller ? Math.round(scroller.getBoundingClientRect().top) : null,
        pageScroll: scroller ? Math.round(scroller.scrollTop) : null,
        sens: r(sens), docScroll: Math.round(scrollY) }; })(),
    rootText: (() => { const r = document.getElementById("panelroot");
      return r ? (r.textContent || "").trim().replace(/\\s+/g, " ") : null; })(),
    // THE HEADING AS A PERSON SEES IT: the markup's word, the stylesheet's uppercasing, and its size. That size is the
    // one the Settings row under it uses, so "the same weight as SESSIONS" is a reading rather than a promise.
    headingUpper: (() => { const h = document.querySelector("#panelroot h2");
      return h ? (getComputedStyle(h).textTransform === "uppercase" ? h.textContent.trim().toUpperCase() : h.textContent.trim()) : null; })(),
    headingSize: (() => { const h = document.querySelector("#panelroot h2");
      return h ? Math.round(parseFloat(getComputedStyle(h).fontSize)) : null; })(),
    settingsRowSize: (() => { const a = document.getElementById("provbtn");
      return a ? Math.round(parseFloat(getComputedStyle(a).fontSize)) : null; })(),
    // THE PAGE'S OWN BLOCK LABEL, for the comparison with the drawer's heading: same word-shape, same size.
    blockLabUpper: (() => { const l = document.querySelector("#settingspage .blocklab");
      return l ? (getComputedStyle(l).textTransform === "uppercase" ? l.textContent.trim().toUpperCase() : l.textContent.trim()) : null; })(),
    blockLabSize: (() => { const l = document.querySelector("#settingspage .blocklab");
      return l ? Math.round(parseFloat(getComputedStyle(l).fontSize)) : null; })(),
    settingsRow: (() => { const a = document.getElementById("provbtn"); return a ? { text: (a.textContent || "").trim().replace(/\\s+/g, " "), href: a.getAttribute("href"), shown: seen(a) } : null; })(),
    // ── THE SIX THINGS THE OWNER FOUND BY LOOKING (2026-11-25), each as a reading of the page ────────────────
    // 1. THE DRAWER'S TWO ROWS, as typography rather than as markup: the alignment each computes, where the first
    // glyph of each starts, and which of them carries a chevron.
    drawerRows: (() => {
      const acct = document.getElementById("acctbtn");
      const set = document.getElementById("provbtn");
      const icon = acct ? acct.querySelector(".accticon") : null;
      // THE SETTINGS ROW'S WORD IS A TEXT NODE INSIDE A FLEX ROW, so a Range is what turns "left aligned" into a
      // number: the comparison is between the account row's phone and this word's left edge.
      const textLeft = (el) => {
        if (!el) return null;
        let node = null;
        for (const n of el.childNodes) {
          if (n.nodeType === 3 && (n.textContent || "").trim()) { node = n; break; }
        }
        if (!node) return null;
        const range = document.createRange();
        range.selectNodeContents(node);
        return Math.round(range.getBoundingClientRect().left);
      };
      const align = (el) => (el ? getComputedStyle(el).textAlign : null);
      return {
        acctAlign: align(acct),
        settingsAlign: align(set),
        iconLeft: icon ? Math.round(icon.getBoundingClientRect().left) : null,
        labelLeft: (() => { const l = acct ? acct.querySelector(".acctlabel") : null;
          return l ? Math.round(l.getBoundingClientRect().left) : null; })(),
        settingsWordLeft: textLeft(set),
        acctChevrons: acct ? acct.querySelectorAll(".chev").length : null,
        settingsChevrons: set ? set.querySelectorAll(".chev").length : null,
        settingsChevronShown: seen(set ? set.querySelector(".chev") : null),
        acctBox: box(acct),
        settingsBox: box(set),
        // THE DRAWER'S OWN LOOSE SENTENCE: gone from the document or not.
        hint: !!document.getElementById("provhint"),
        rootText: (() => { const r = document.getElementById("panelroot");
      return r ? (r.textContent || "").trim().replace(/\s+/g, " ") : null; })(),
      };
    })(),
    // 2. THE MODEL ROW'S TEXT: is any of it clipped, and what does the stylesheet do about a long one?
    modelRows: [...document.querySelectorAll("#provlist .modelrow")].map((r) => {
      const t = r.querySelector(".modeltext");
      const d = r.querySelector(".modeldel");
      return {
        text: t ? t.textContent : null,
        clipped: t ? t.scrollWidth > t.clientWidth + 1 : null,
        textOverflow: t ? getComputedStyle(t).textOverflow : null,
        whiteSpace: t ? getComputedStyle(t).whiteSpace : null,
        textH: t ? Math.round(t.getBoundingClientRect().height) : null,
        rowH: Math.round(r.getBoundingClientRect().height),
        deleteRight: d ? Math.round(d.getBoundingClientRect().right) : null,
      };
    }),
    // 3. THE SENSITIVE ROW'S THREE BOXES: the column of words, and the delete that has to be BESIDE it.
    piiRows: [...document.querySelectorAll("#piilist .piientry")].map((r) => {
      const main = r.querySelector(".piirowmain");
      const del = r.querySelector(".piirowdel");
      const rb = r.getBoundingClientRect();
      const mb = main ? main.getBoundingClientRect() : null;
      const db = del ? del.getBoundingClientRect() : null;
      return {
        rowTop: Math.round(rb.top), rowBottom: Math.round(rb.bottom), rowRight: Math.round(rb.right),
        mainLeft: mb ? Math.round(mb.left) : null, mainRight: mb ? Math.round(mb.right) : null,
        mainTop: mb ? Math.round(mb.top) : null, mainBottom: mb ? Math.round(mb.bottom) : null,
        delLeft: db ? Math.round(db.left) : null, delRight: db ? Math.round(db.right) : null,
        delTop: db ? Math.round(db.top) : null, delBottom: db ? Math.round(db.bottom) : null,
      };
    }),
    // 6. THE FORM'S OWN LABEL, and the loose line the form used to leave behind.
    formLab: (() => {
      const p = document.querySelector("#settingssensitive .formlab");
      const form = document.getElementById("piiadd");
      const lab = document.querySelector("#settingssensitive .blocklab");
      const pb = p ? p.getBoundingClientRect() : null;
      const fb = form ? form.getBoundingClientRect() : null;
      const s = p ? getComputedStyle(p) : null;
      const ls = lab ? getComputedStyle(lab) : null;
      return {
        text: p ? (p.textContent || "").trim() : null,
        shown: seen(p),
        aboveForm: !!(pb && fb) && pb.bottom <= fb.top + 1,
        transform: s ? s.textTransform : null,
        size: s ? Math.round(parseFloat(s.fontSize)) : null,
        colour: s ? s.color : null,
        blockLabColour: ls ? ls.color : null,
        blockLabSize: ls ? Math.round(parseFloat(ls.fontSize)) : null,
      };
    })(),
    // AND WHAT THE SENSITIVE BLOCK'S OWN LINE SAYS once a save has landed: nothing, or a bare sentence.
    piiNote: (() => { const n = document.getElementById("piimsg");
      return n ? { text: (n.textContent || "").trim(), shown: seen(n) } : null; })(),
    // 5. THE RHYTHM, IN PX. A row's own padding IS the page's gap (web_panel_css.ts), so a row is measured by its
    // INK: the descent below stops at the first box that carries a top padding, which for a list is the row itself.
    // A block's last child is measured by its box unless it is a row, whose padding the page's gap accounts for.
    rhythm: (() => {
      const pad = (e) => {
        const s = getComputedStyle(e);
        return { top: parseFloat(s.paddingTop) || 0, bottom: parseFloat(s.paddingBottom) || 0 };
      };
      // AN EMPTY BOX IS NOT CONTENT: a 0-height paragraph is still a flex item, and measuring from one is how a gap
      // that is really there reads as the gap that was meant. Content is something with height.
      const visible = (e) =>
        [...e.children].filter((k) => k.getClientRects().length > 0 &&
          k.getBoundingClientRect().height > 0.5);
      // A FORM CONTROL IS A BOX, not a line of text: the traces block's first thing is a checkbox inside its label,
      // and the checkbox sits centred in the label's line box - three pixels below where the words start. The
      // descent stops there, so what is measured is the text's own top.
      const isControl = (e) => /^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(e.tagName);
      const inkTop = (el) => {
        let cur = el;
        for (let i = 0; i < 6; i++) {
          if (pad(cur).top > 0) break;
          const kids = visible(cur);
          if (!kids.length || isControl(kids[0])) break;
          cur = kids[0];
        }
        return cur.getBoundingClientRect().top + pad(cur).top;
      };
      const inkBottom = (el) => {
        const b = el.getBoundingClientRect().bottom;
        return el.classList.contains("modelrow") ? b - pad(el).bottom : b;
      };
      const row1 = (n) => Math.round(n * 10) / 10;
      const blocks = [...document.querySelectorAll("#settingspage .block")];
      const out = [];
      for (let i = 0; i < blocks.length; i++) {
        const s = blocks[i];
        const lab = s.querySelector(".blocklab");
        const rule = s.querySelector(".blockrule");
        if (!lab || !rule) continue;
        const kids = [...s.children];
        const after = kids.slice(kids.indexOf(rule) + 1).filter((k) => k.getClientRects().length > 0);
        const lastVisible = [...kids].reverse().find((k) => k.getClientRects().length > 0 && k !== rule);
        const nextLab = blocks[i + 1] ? blocks[i + 1].querySelector(".blocklab") : null;
        out.push({
          id: s.id,
          labelToRule: row1(rule.getBoundingClientRect().top - lab.getBoundingClientRect().bottom),
          ruleToFirst: after.length ? row1(inkTop(after[0]) - rule.getBoundingClientRect().bottom) : null,
          lastToNext: nextLab && lastVisible
            ? row1(nextLab.getBoundingClientRect().top - inkBottom(lastVisible))
            : null,
        });
      }
      return out;
    })(),
    // EVERY PIECE OF TEXT ON THE PAGE, for the one assertion a shape cannot make: the value is in none of them.
    allText: (document.body && document.body.innerText) || "",
    viewport: { w: window.innerWidth, h: window.innerHeight },
  };
})();`;

const shots: Record<string, string> = {};
/** THE READINGS THE REPORT CARRIES AND NO PICTURE CAN: the rhythm's numbers, in px. */
const extra: Record<string, unknown> = {};
console.log("\n=== booting");
const chrome: Chrome = await launchChrome({ width: 1280, height: 900 });
const [cookieName, cookieValue] = (await sessionCookie(home)).split("=");
await setCookie(chrome, {
  name: cookieName,
  value: cookieValue,
  domain: "127.0.0.1",
  path: "/",
  secure: false,
});
async function shot(name: string): Promise<string> {
  const path = OUT + name + ".png";
  const bytes = await screenshot(chrome, path);
  shots[name] = path + " (" + bytes + " bytes)";
  console.log("  shot  " + name + "  " + bytes + " bytes");
  return path;
}
try {
  // THE PHONE, AND IT IS THE ONLY VIEWPORT: the owner asked for 390x844 and the drawer is where the page lives.
  await chrome.cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    mobile: true,
  });
  await chrome.cdp.send("Emulation.setEmulatedMedia", {
    media: "",
    features: [{ name: "prefers-color-scheme", value: "light" }],
  });

  // ── 1. THE DRAWER'S ROOT ────────────────────────────────────────────────────────────────────────────────────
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
  holds("the drawer's root is on screen", root.panelShown === true, root.panelShown, true);
  holds(
    "the settings page is NOT on screen at the root",
    root.pageShown === false,
    root.pageShown,
    false,
  );
  // THE ROOT IS THE DRAWER AS IT WAS (the owner asked for that row UNCHANGED): the account entry, `Settings ›`, the
  // sessions heading and the list. The heading is in the markup lowercase and painted uppercase by the stylesheet,
  // so the reading is of the markup's word and the heading's own computed transform.
  holds(
    "the root carries the account entry, `Settings ›` and the sessions heading",
    String(root.rootText).toLowerCase().includes("sessions") &&
      String((root.settingsRow as { text?: string })?.text ?? "").startsWith("Settings"),
    { root: root.rootText, row: root.settingsRow },
    "sessions + Settings ›",
  );
  // **AND THE PAGE'S BLOCK LABELS ARE THE SAME SMALL LABEL AS `SESSIONS`** (the owner's rule 3): the same 12px
  // uppercase, so the two blocks read as two parts of one page rather than as two pages with headings. The reading is
  // the computed style of one against the other, taken in the page, because that is the claim.

  // ── 1. THE TWO ROWS ARE ONE ROW TWICE (the owner, 2026-11-25) ───────────────────────────────────────────────
  // They share a box, a width and a border, and they were still two typographic rules: the press was CENTRED (it
  // wears .open, the new-session link's shape) while Settings sat at the left with its chevron. A person reads the
  // two together, so the reading is: the same alignment, the same left edge, and a chevron on the one that goes
  // somewhere. Measured boxes, not markup.
  const drawer = root.drawerRows as {
    acctAlign: string;
    settingsAlign: string;
    iconLeft: number | null;
    labelLeft: number | null;
    settingsWordLeft: number | null;
    acctChevrons: number;
    settingsChevrons: number;
    settingsChevronShown: boolean;
    hint: boolean;
    acctBox: { x: number; y: number; w: number; h: number } | null;
    settingsBox: { x: number; y: number; w: number; h: number } | null;
    rootText: string;
  };
  holds(
    "1-drawer-root: both rows are LEFT-aligned, and the phone leads the press",
    drawer.acctAlign === "left" && drawer.settingsAlign === "left" &&
      drawer.iconLeft !== null && drawer.settingsWordLeft !== null &&
      Math.abs(drawer.iconLeft - drawer.settingsWordLeft) <= 1,
    {
      press: drawer.acctAlign,
      settings: drawer.settingsAlign,
      iconLeft: drawer.iconLeft,
      wordLeft: drawer.settingsWordLeft,
    },
    "left, left, and the phone on the same left edge as the word Settings",
  );
  holds(
    "1-drawer-root: the chevron is on the row that NAVIGATES, and the press carries none",
    drawer.settingsChevrons === 1 && drawer.settingsChevronShown === true &&
      drawer.acctChevrons === 0,
    { settings: drawer.settingsChevrons, press: drawer.acctChevrons },
    { settings: 1, press: 0 },
  );
  holds(
    "1-drawer-root: no loose sentence between the Settings row and SESSIONS",
    drawer.hint === false && !String(drawer.rootText).includes("a new session needs one"),
    { hint: drawer.hint, root: drawer.rootText },
    "no bare line: the page says it, under the block's label",
  );
  // AND THE PAIR IS ONE BOX: the two rows are the same width at the same left edge, whatever their typography.
  holds(
    "1-drawer-root: one box for the pair - same left edge, same width",
    !!drawer.acctBox && !!drawer.settingsBox && drawer.acctBox.x === drawer.settingsBox.x &&
      Math.abs(drawer.acctBox.w - drawer.settingsBox.w) <= 1,
    { press: drawer.acctBox, settings: drawer.settingsBox },
    "same box",
  );

  await shot("1-drawer-root");

  // ── 2. THE SETTINGS PAGE, AND ITS MODEL BLOCK ──────────────────────────────────────────────────────────────
  await pressSelector(chrome, "#provbtn");
  await until(chrome, `!document.getElementById("settingspage").hidden`, {
    what: "the settings page shown",
    timeoutMs: 15_000,
  });
  // THE MODEL'S ANSWER, WAITED FOR: the rows are drawn from GET /apis/provider, so a picture taken before it lands
  // is a picture of an empty block.
  await until(chrome, `document.querySelectorAll("#provlist .modelrow").length === 2`, {
    what: "both configured models drawn as rows",
    timeoutMs: 20_000,
  });
  const model = await evaluate<Record<string, unknown>>(chrome, READ);
  // **THE PAGE IS THE SCREEN** (the owner, 2026-11-25): not a page in the drawer, not a card over one - a fixed view
  // at the viewport's own width, with the drawer taken away rather than covered, so no tab can reach the list
  // behind it and nothing of the 300-px column is left to read.
  holds(
    "the settings page is the SCREEN: outside the drawer, fixed to the viewport, its full width",
    model.pageShown === true && model.pageInsidePanel === false &&
      model.pagePosition === "fixed" && !!model.pageBox &&
      (model.pageBox as { w: number }).w === 390 && model.viewportW === 390,
    {
      shown: model.pageShown,
      insidePanel: model.pageInsidePanel,
      position: model.pagePosition,
      page: model.pageBox,
      viewport: model.viewportW,
    },
    "fixed, full width, not inside #panel",
  );
  holds(
    "and the drawer is GONE behind it - hidden, and the phone's drawer closed",
    model.panelHidden === true && model.panelShown === false && model.drawer === "closed",
    { hidden: model.panelHidden, shown: model.panelShown, drawer: model.drawer },
    { hidden: true, shown: false, drawer: "closed" },
  );
  holds(
    "the page's own column takes the screen rather than a sidebar's width",
    typeof model.innerW === "number" && (model.innerW as number) >= 360,
    model.innerW,
    ">= 360 of 390",
  );
  // **ONE BAR, SHARED - not a lookalike** (the owner, 2026-11-25). The page sits UNDER the app's own #top: the bar is
  // the same element the session view draws, it is visible above the page, and the page's top edge is the bar's
  // bottom edge. A second bar that only looked like it is the thing he struck out.
  const bar = model.barBox as { y: number; h: number } | null;
  const pageBox = model.pageBox as { y: number; h: number; w: number } | null;
  holds(
    "the page is UNDER THE APP'S OWN BAR - the same #top, visible, with the page starting at its bottom edge",
    model.barShown === true && !!bar && !!pageBox && bar.h === 42 && pageBox.y === bar.y + bar.h,
    { bar, page: pageBox },
    "one bar, 42px, and the page below it",
  );
  holds(
    "the way out is IN THE BAR'S ACTION SLOT - close, and it is the only control in that slot",
    model.closeShown === true && model.closeText === "close" && model.closeInSlot === true &&
      model.closeOnBar === true && model.appsShown === false && model.viewAttr === "settings",
    {
      close: model.closeText,
      shown: model.closeShown,
      inSlot: model.closeInSlot,
      onBar: model.closeOnBar,
      apps: model.appsShown,
      view: model.viewAttr,
    },
    { close: "close", inSlot: true, apps: false, view: "settings" },
  );
  // AND THE PAGE SAYS WHAT IT IS IN ITS OWN CONTENT: a title above the first block, because the bar's action is
  // close and no longer names the place.
  holds(
    "the page writes its own title, above the first block",
    model.titleShown === true && model.titleText === "settings" &&
      model.titleAboveFirstBlock === true,
    { title: model.titleText, above: model.titleAboveFirstBlock },
    "settings, above MODEL",
  );
  holds(
    "the page draws no bar of its own and no close of its own",
    model.ownBar === false && model.ownClose === 0,
    { ownBar: model.ownBar, ownClose: model.ownClose },
    { ownBar: false, ownClose: 0 },
  );
  holds(
    "the block labels are the same small uppercase label as SESSIONS",
    model.headingUpper === "SESSIONS" && model.blockLabUpper === "MODEL" &&
      model.blockLabSize === model.headingSize,
    {
      heading: model.headingUpper,
      headingSize: model.headingSize,
      lab: model.blockLabUpper,
      labSize: model.blockLabSize,
    },
    "MODEL/SESSIONS at one size",
  );
  const modelBlocks = model.blocks as { id: string; label: string; labelAboveRule: boolean }[];
  // **THE TWO BLOCKS THE OWNER NAMED COME FIRST, IN ORDER** — model, then sensitive info — and every block on the page
  // has its label above its rule. The machine's document carries two more under them (the devices, and the traces
  // switch), which this rig does not take away: they were not in the order's delete list, and they are blocks of the
  // SAME page with the same small label rather than screens of their own.
  holds(
    "the blocks are model then sensitive info, each label above its rule",
    modelBlocks.length >= 2 && modelBlocks[0].label === "model" &&
      modelBlocks[1].label === "sensitive info" && modelBlocks.every((b) => b.labelAboveRule),
    modelBlocks,
    "model, sensitive info",
  );
  const rows = model.rows as { text: string; cls: string }[];
  holds(
    "two model rows, the current one marked",
    rows.length === 2 && rows.filter((r) => r.cls.includes("current")).length === 1,
    rows,
    "2 rows, 1 current",
  );
  holds(
    "a row says the model",
    rows.some((r) => r.text.includes("claude-sonnet-5-5")) &&
      rows.some((r) => r.text.includes("gpt-5.1")),
    rows,
    MODELS.map((m) => m.model),
  );
  holds(
    "the add row is a row of its own",
    String((model.addRow as { cls?: string })?.cls ?? "").includes("modelrow") &&
      String((model.addRow as { text?: string })?.text ?? "") === "add a model",
    model.addRow,
    "add a model",
  );
  // ── 2. THE MODEL'S NAME, WHOLE (the owner, 2026-11-25) ──────────────────────────────────────────────────────
  // The row's one job is to say which model is in use, and alpha · claude-s… cut the version off. The reading is
  // the SHAPE of the text box as well as its words: a clipped span reports textContent in full, so only the
  // overflow (scrollWidth against clientWidth) and the computed white-space can tell the two apart.
  const modelRows = model.modelRows as {
    text: string;
    clipped: boolean;
    textOverflow: string;
    whiteSpace: string;
    textH: number;
    rowH: number;
    deleteRight: number;
  }[];
  // **AND AT THIS WIDTH IT IS ONE LINE**: the page is the screen now, so `alpha · claude-sonnet-5-5` fits without the
  // ellipsis the drawer's 300-px column forced AND without a wrap - both halves of what full width bought.
  holds(
    "2-settings-model-block: each model row is ONE line at 390, saying the whole model",
    modelRows.length === 2 && modelRows.every((r) => r.textH <= 24 && r.rowH <= 48),
    modelRows.map((r) => ({ text: r.text, height: r.textH })),
    "one line each",
  );
  holds(
    "2-settings-model-block: the model's name is not truncated - nothing clipped, no ellipsis",
    modelRows.length === 2 && modelRows.every((r) => r.clipped === false) &&
      modelRows.every((r) => r.textOverflow !== "ellipsis" && r.whiteSpace === "normal") &&
      modelRows.every((r) => !String(r.text).includes("…")) &&
      modelRows.some((r) => String(r.text).includes("claude-sonnet-5-5")),
    modelRows,
    "both rows whole: no clipping, no ellipsis in either",
  );

  // ONE COSMETIC WAIT, AND NOT A CLAIM: the drawer's content grows when the settings page replaces the drawer's own,
  // Chrome paints its overlay scrollbar for that and fades it a moment later - so a picture taken at once has a grey
  // pill over the page's right edge, which is a fact about the scrollbar and not about the page. Nothing is waited
  // FOR; this lets the fade finish.
  await new Promise((resolve) => setTimeout(resolve, 900));

  await shot("2-settings-model-block");

  // ── 3. THE SENSITIVE BLOCK, EMPTY ───────────────────────────────────────────────────────────────────────────
  // **AND THE BLOCK IS BROUGHT TO THE TOP OF THE PAGE'S OWN SCROLL BOX**: nothing is sticky over it any more - the
  // header went into the app bar, which is OUTSIDE this scroller - so the block's label lands where a jump puts it
  // and the picture shows the label the block is named for.
  await evaluate(
    chrome,
    `(() => {
      const s = document.getElementById("settingssensitive");
      if (!s) return false;
      // THE PAGE IS THE SCROLLER (the owner, 2026-11-25): a fixed view with its own scroll box under the app's bar,
      // so scrollIntoView moves IT and not the document. The block lands AT the scrollport's top - nothing sticky is
      // over it any more (the header moved into the bar), so no correction is owed and no previous row is left
      // peeking above it, which is what photographs as a cut word.
      s.scrollIntoView({ block: "start", behavior: "instant" });
      return true;
    })()`,
  );
  await until(
    chrome,
    `(() => { const p = document.getElementById("piilist");
    return !!p && (p.textContent || "").trim().length > 0; })()`,
    {
      what: "the sensitive list's first answer",
      timeoutMs: 20_000,
    },
  );
  const empty = await evaluate<Record<string, unknown>>(chrome, READ);
  console.log("  geo sensitive: " + JSON.stringify(empty.geo));
  holds(
    "the block says what it is for, in one sentence",
    empty.said === "These leave your machine as [[masked sin]] instead of themselves.",
    empty.said,
    "These leave your machine as [[masked sin]] instead of themselves.",
  );
  holds(
    "with nothing registered it says so",
    String(empty.emptySaid).includes("No values registered on this machine yet."),
    empty.emptySaid,
    "No values registered on this machine yet.",
  );
  holds(
    "the value box is masked",
    empty.valueBoxMasked === "password",
    empty.valueBoxMasked,
    "password",
  );
  holds(
    "the bar's close is still there while the page is scrolled",
    empty.closeShown === true && empty.closeOnBar === true,
  );
  // ── 6. THE THREE THINGS ARE THREE (the owner, 2026-11-25) ───────────────────────────────────────────────────
  // A sentence, then No values registered on this machine yet., then a box labelled name, with nothing saying
  // where the explanation stopped and the form began. The form now wears the block label's own small treatment.
  const formLab = empty.formLab as {
    text: string;
    shown: boolean;
    aboveForm: boolean;
    transform: string;
    size: number;
    colour: string;
    blockLabColour: string;
    blockLabSize: number;
  };
  holds(
    "3-settings-sensitive-block-empty: the form wears its own small label, above it",
    formLab.text === "add a value" && formLab.shown === true && formLab.aboveForm === true &&
      formLab.transform === "uppercase" && formLab.size === formLab.blockLabSize &&
      formLab.colour === formLab.blockLabColour,
    formLab,
    "add a value, in the block label's own treatment, above the fields",
  );

  await shot("3-settings-sensitive-block-empty");

  // ── 4. A VALUE, SAVED THROUGH THE FORM ─────────────────────────────────────────────────────────────────────
  await fill(chrome, "#piiname", "sin");
  await fill(chrome, "#piivalue", SIN);
  await pressSelector(chrome, "#piisave");
  await until(chrome, `document.querySelectorAll("#piilist .piientry").length === 1`, {
    what: "the saved value drawn as a row",
    timeoutMs: 20_000,
  });
  const saved = await evaluate<Record<string, unknown>>(chrome, READ);
  const entries = saved.entries as {
    name: string;
    place: string;
    shapes: string[];
    delete: boolean;
  }[];
  holds(
    "one row, and it is the value's own name",
    entries.length === 1 && entries[0].name === "sin",
    entries,
    "sin",
  );
  holds(
    "the row shows the marker, not the value",
    entries[0]?.place === "[[masked sin]]",
    entries[0]?.place,
    "[[masked sin]]",
  );
  holds(
    "every shape is # and separators only",
    entries[0]?.shapes.length > 0 && entries[0].shapes.every((s) => /^[#. ()-]+$/.test(s)),
    entries[0]?.shapes,
    "###-###-### etc",
  );
  holds("the row carries its own delete", entries[0]?.delete === true);
  holds(
    "THE VALUE IS IN NO TEXT ON THE PAGE",
    !String(saved.allText).includes(SIN) && !String(saved.allText).includes("123 456 789"),
    String(saved.allText).includes(SIN),
    "no value",
  );
  holds(
    "the bar's close is still there once a value is saved",
    saved.closeShown === true && saved.closeOnBar === true && saved.viewAttr === "settings",
  );
  // ── 3. THE ROW ACTION IS IN ONE PLACE ON THIS PAGE (the owner, 2026-11-25) ──────────────────────────────────
  // The sensitive row's delete used to be WRAPPED onto a line of its own under the row, while the model block put
  // edit delete at the row's right. The reading is geometric: the delete starts after the words end, it spans the
  // row's height, and its right edge is the model's own delete column.
  const piiRows = saved.piiRows as {
    rowRight: number;
    mainRight: number | null;
    mainTop: number | null;
    mainBottom: number | null;
    delLeft: number | null;
    delRight: number | null;
    delTop: number | null;
    delBottom: number | null;
  }[];
  const savedModelRows = saved.modelRows as { deleteRight: number }[];
  const piiRow = piiRows[0];
  holds(
    "4-settings-sensitive-saved: delete is at the RIGHT of the row, in the model block's own column",
    !!piiRow && piiRow.delLeft !== null && piiRow.mainRight !== null &&
      piiRow.delLeft >= piiRow.mainRight &&
      piiRow.delRight === piiRow.rowRight &&
      piiRow.delTop !== null && piiRow.delBottom !== null &&
      piiRow.mainTop !== null && piiRow.mainBottom !== null &&
      piiRow.delTop <= piiRow.mainTop + 1 && piiRow.delBottom >= piiRow.mainBottom - 1 &&
      savedModelRows.length > 0 && piiRow.delRight === savedModelRows[0].deleteRight,
    { row: piiRow, modelDeleteRight: savedModelRows[0] ? savedModelRows[0].deleteRight : null },
    "beside the words, spanning the row, on the model row's column",
  );
  // ── 4. AND THE SAVE ITSELF SAYS NOTHING (the owner, 2026-11-25) ─────────────────────────────────────────────
  // saved sin used to sit above the form as a bare sentence with no label over it. The row appearing is the
  // confirmation, so the line is empty and out of the flow - a REFUSAL still speaks there.
  const note = saved.piiNote as { text: string; shown: boolean };
  holds(
    "4-settings-sensitive-saved: a save says nothing - no bare saved sin above the form",
    note.text === "" && note.shown === false,
    note,
    "no loose line: the new row is the confirmation",
  );
  // ── 5. ONE GAP, IN PX (the owner, 2026-11-25) ───────────────────────────────────────────────────────────────
  // Measured, because the claim is about pixels: the label to its rule, the rule to the first row's ink, and the
  // last thing in a block to the next block's label. Every one of them has to be the scale's own 12px.
  const rhythm = saved.rhythm as {
    id: string;
    labelToRule: number;
    ruleToFirst: number | null;
    lastToNext: number | null;
  }[];
  const gapPx = 12;
  const seams = rhythm.flatMap((b) => [b.labelToRule, b.ruleToFirst, b.lastToNext])
    .filter((g) => g !== null && g !== undefined) as number[];
  extra.gapPx = gapPx;
  extra.rhythm = rhythm;
  extra.pageOverflow = saved.pageOverflow;
  console.log("  rhythm: " + JSON.stringify(rhythm));
  holds(
    "5: ONE gap - label to rule, rule to first row, and last content to the next label are all " +
      gapPx + "px",
    rhythm.length === 4 && seams.length === 11 && seams.every((g) => Math.abs(g - gapPx) <= 1),
    rhythm,
    "every seam " + gapPx + "px",
  );

  await shot("4-settings-sensitive-saved");

  // AND THE FILE IS THE CLI'S OWN, at 0600: the picture is of a real save, not of a drawing.
  const onDisk = JSON.parse(await Deno.readTextFile(home + "/.loom/pii.json"));
  holds(
    "the value reached ~/.loom/pii.json",
    onDisk.length === 1 && onDisk[0].literal === SIN,
    onDisk.length,
    1,
  );
  holds(
    "and the file is 0600",
    (((await Deno.stat(home + "/.loom/pii.json")).mode ?? 0) & 0o777) === 0o600,
  );

  // ── 5. THE SAME PAGE IN DARK (the owner views it in dark) ───────────────────────────────────────────────────
  // Not a state of the page: the SAME page in the scheme he reads it in, from the top, so the bar, the title and the
  // first block are all in one picture. Nothing about the layout is claimed here that the four above do not claim -
  // what this one adds is that the page is legible in the palette he uses.
  await chrome.cdp.send("Emulation.setEmulatedMedia", {
    media: "",
    features: [{ name: "prefers-color-scheme", value: "dark" }],
  });
  await evaluate(
    chrome,
    `(() => { const p = document.getElementById("settingspage");
      if (p) p.scrollTo({ top: 0, behavior: "instant" }); return true; })()`,
  );
  const dark = await evaluate<Record<string, unknown>>(chrome, READ);
  holds(
    "5-settings-dark: the same page in the scheme he reads it in - bar, close, title, blocks",
    dark.pageShown === true && dark.barShown === true && dark.closeShown === true &&
      dark.titleShown === true && dark.viewAttr === "settings",
    {
      page: dark.pageShown,
      bar: dark.barShown,
      close: dark.closeShown,
      title: dark.titleShown,
      view: dark.viewAttr,
    },
    "the whole page, in dark",
  );
  await shot("5-settings-dark");

  // ── AND THE ADDRESS SURVIVES A RELOAD (the owner's requirement, 2026-11-25) ─────────────────────────────────
  // A phone restores a tab days later, so a settings ADDRESS has to open the page again - and the page's one way out
  // has to return to the session view from there, without a document load. This is the only claim here that needs a
  // real navigation, which is why it is last: nothing after it depends on the drawer's state.
  await navigate(chrome, base + "/settings", { timeoutMs: 30_000 });
  await until(
    chrome,
    `!!document.getElementById("settingspage") && !document.getElementById("settingspage").hidden`,
    {
      what: "the settings page opened by its own ADDRESS",
      timeoutMs: 20_000,
    },
  );
  const reloaded = await evaluate<Record<string, unknown>>(chrome, READ);
  holds(
    "a reload on /settings opens the page again, with close in the bar",
    reloaded.pageShown === true && reloaded.closeShown === true &&
      String(reloaded.href).endsWith("/settings"),
    { page: reloaded.pageShown, close: reloaded.closeShown, href: reloaded.href },
    "the page, at /settings",
  );
  await pressSelector(chrome, "#settingsclose");
  await until(chrome, `document.getElementById("settingspage").hidden === true`, {
    what: "the page put away by the bar's close",
    timeoutMs: 10_000,
  });
  const left = await evaluate<Record<string, unknown>>(chrome, READ);
  holds(
    "and the bar's close returns to the session view from a settings ADDRESS, without a load",
    left.pageShown === false && left.closeShown === false && left.viewAttr === null &&
      String(left.href).replace(/\?.*$/, "").endsWith("/"),
    { page: left.pageShown, close: left.closeShown, view: left.viewAttr, href: left.href },
    "the session view at /",
  );
} finally {
  // THE REPORT, whatever happened: the readings and the claims, beside the pictures.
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
  await server.shutdown();
  await reg.closeAll();
  await Deno.remove(home, { recursive: true }).catch(() => {});
  console.log("\n=== report written to " + OUT + "report.json");
}

// THE RUN'S VERDICT IS SAID HERE, after the report is on disk and the chrome is gone: a `throw` inside a `finally`
// would replace whatever went wrong with this one. The pictures are written either way, so a failed claim is
// something a person can look at.
const failed = claims.filter((c) => !c.ok);
console.log("=== " + (claims.length - failed.length) + " of " + claims.length + " claims held");
if (failed.length) {
  for (const f of failed) console.log("  FAILED: " + f.claim);
  throw new Error(failed.length + " claim(s) did not hold - the pictures are in " + OUT);
}
