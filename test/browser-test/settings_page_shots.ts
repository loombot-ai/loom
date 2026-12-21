#!/usr/bin/env -S deno run -A
/**
 * THE SETTINGS PAGE AND THE DRAWER'S ROOT, AS A PERSON SEES THEM (the owner, 2026-11-24).
 *
 * WHAT THIS CLOSES. `Settings` used to be a SHEET - a scrim over the whole document, with its own header, a
 * `close` button and a top level of rows that each went somewhere - and the private-info list was a PAGE of its own
 * at `/pii`, with a close of its own. The owner used it and called it a mess, so it is now ONE PAGE INSIDE THE
 * DRAWER with two labelled blocks and a back control of its own. EVERY ONE OF THOSE IS A
 * CLAIM ABOUT A PAGE, and the house rule is that a page is only tested when it is LOOKED AT: this rig is the looking,
 * and the pictures it writes are the evidence.
 *
 * THE PICTURES, at 390x844 (and one at 390x430, with the phone's keyboard up), in
 * `test/browser-test/evidence-settings-page/`:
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
 *                                 reads it in (2026-11-25). `6`, `7` and `8` are the same page with a field focused,
 *                                 light and dark.
 *
 * THE CARD, AND IT IS ONE CARD FOR EVERY FORM ON THE PAGE (2026-11-27): `9-sheet-add-model`, `10-sheet-edit-model`,
 * `11-sheet-add-value`, `12-sheet-delete-value` (the CONFIRM mode, one sentence saying what is lost, the action boxed
 * and red) and `13-sheet-keyboard-up`, which sets the visual viewport to 390x430 so the card has to end on the
 * screen, scroll its own body, and keep its pair of controls reachable.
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
  press,
  pressSelector,
  screenshot,
  setCookie,
  until,
} from "./lib/cdp.ts";
import { evidence, gone, retired, retiredClaims } from "./lib/rig.ts";
import { AUTH, sessionCookie } from "../../tests/authed.ts";
import { Registry } from "../../loombot/registry.ts";
import { parseLoombotArgv, serveRegistry, sessionOptionsFor } from "../../loombot/serve.ts";
import { writeConfig } from "../../loom/providers/config.ts";

const OUT = (await evidence("settings-page")) + "/";
await Deno.mkdir(OUT, { recursive: true });

/** THE VALUE THE FORM IS GIVEN. 9 digits, so the length table groups it 3-3-3 and the shapes are checkable. */
const SIN = "123456789";
/** WHAT A ROW MUST READ: the entry's name, and the model it would run. */
// (BY_NAME, below MODELS, is the order the page lists them in.)
const MODELS = [
  { name: "alpha", model: "claude-sonnet-5-5", protocol: "anthropic" },
  { name: "beta", model: "gpt-5.1", protocol: "openai" },
  // **A THIRD ENTRY ON THE FIRST ENTRY'S MODEL** (the owner, 2026-11-26): item 8 says a row shows the MODEL, and
  // `profile · model` comes back ONLY when two configured entries use the same model id. One machine with both
  // cases on it is what proves both halves - and it is the case the rig could not show with two entries.
  { name: "gamma", model: "claude-sonnet-5-5", protocol: "anthropic" },
  // **A FOURTH ENTRY, BECAUSE HIS MACHINE HAS FOUR** (the owner, 2026-11-27): with three, the list never filled its
  // 40vh scroller, and the claim that every row's action line is visible could not see the bug he photographed - the
  // LAST row's actions were below the scroller's edge. A fourth row is what reaches the bottom.
  { name: "deepseek-4-1-flash", model: "deepseek-ai/DeepSeek-V4.1-Flash-1017", protocol: "openai" },
] as const;
const BY_NAME = [...MODELS].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

const claims: { ok: boolean; claim: string; saw?: unknown; want?: unknown }[] = [];
function holds(claim: string, ok: boolean, saw?: unknown, want?: unknown): void {
  claims.push({ ok, claim, saw, want });
  console.log(
    (ok ? "  ok    " : "  FAILED: ") + claim +
      (ok ? "" : " -- saw " + JSON.stringify(saw) + ", want " + JSON.stringify(want)),
  );
}
// A CLAIM THE DESIGN MOVED AWAY FROM is `retired` (lib/rig.ts) with the commit that moved it, and is in
// report.json's `retired`. A claim that is merely RED is never retired here.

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
      gamma: { protocol: "anthropic", model: MODELS[2].model },
      [MODELS[3].name]: {
        protocol: "openai",
        model: MODELS[3].model,
        baseUrl: "https://api.deepseek.com/v1",
      },
    },
  },
  { home },
);
// **AND TWO MORE PAIRED DEVICES** (the owner, 2026-11-26): the device block had NO rows of its own in this rig, so
// the page's one row drawing could not be checked against a device row at all - and "every per-row action shares
// one right edge" is a claim about a device row too. They go into the SAME table the session belongs to (`AUTH`'s
// repo, which is what `serveRegistry` reads): a repo of this rig's own would not know the device the cookie is
// bound to, and the guard would send every request back to the pairing page. One live row and one REVOKED row,
// which is also the pair the block is designed around - a revoked row stays, muted, with nothing to press.
const pocket = await AUTH.devices.add({
  pub: "A".repeat(122),
  label: "the phone in my pocket",
  at: 1780000000000,
});
if (pocket.ok) await AUTH.devices.revoke(pocket.device.id, 1785000000000);

const server = serveRegistry(reg, 0, { ...AUTH, scope: home, home });
const base = "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port;

/** The page's own bar and back control, which it no longer draws. */
const OWN_BAR = gone("#settingspage .settingshead, #settingspage .settingsback");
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
  const blocks = [...document.querySelectorAll("#settingspage .settingsblock")].map((s) => {
    const lab = s.querySelector(".blocklab");
    // **THERE IS NO RULE UNDER A LABEL ANY MORE** (the owner, 2026-11-28), so what this reads is what the browser
    // actually put directly under it. the rule stays in the reading as a box, and it is null on every block now: the
    // separation is the air between blocks, which labelToBody/lastToNext below and the per-role gate measure.
    const rule = s.querySelector("${gone(".blockrule")}");
    const under = lab
      ? [...s.children].find((k) =>
        k !== lab && k.getClientRects().length > 0 &&
        (lab.compareDocumentPosition(k) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
      )
      : null;
    return {
      id: s.id,
      label: lab ? lab.textContent.trim() : null,
      rule: box(rule),
      underLabel: under ? under.tagName.toLowerCase() + "." + String(under.className || "") : null,
    };
  });
  const rows = [...document.querySelectorAll("#provlist .modelrow")].map((r) => ({
    text: (r.textContent || "").trim().replace(/\\s+/g, " "),
    cls: r.className,
    name: r.getAttribute("data-name"),
  }));
  const entries = [...document.querySelectorAll("#piilist .piientry")].map((e) => ({
    name: (e.querySelector(".blockhead .name") || {}).textContent || null,
    place: (e.querySelector(".piiplace") || {}).textContent || null,
    shapes: [...e.querySelectorAll(".piishape")].map((s) => s.textContent),
    delete: !!e.querySelector(".blockaction.danger"),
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
    titleAboveFirstBlock: !!(title && document.querySelector("#settingspage .settingsblock")) &&
      title.getBoundingClientRect().bottom <=
        document.querySelector("#settingspage .settingsblock").getBoundingClientRect().top + 1,
    // THE PAGE DRAWS NO BAR OF ITS OWN: no header, and no control of its own that leaves it.
    ownBar: !!document.querySelector("${OWN_BAR}"),
    ownClose: [...document.querySelectorAll("#settingspage button")]
      .map((b) => (b.textContent || "").trim().toLowerCase())
      .filter((t) => t === "close").length,
    blocks: blocks,
    rows: rows,
    addRow: (() => { const a = document.getElementById("provadd"); return a ? { text: (a.textContent || "").trim(), cls: a.className, shown: seen(a) } : null; })(),
    said: (() => { const s = document.getElementById("piisaid"); return s ? (s.textContent || "").trim() : null; })(),
    entries: entries,
    emptySaid: (() => { const l = document.getElementById("piilist"); return l ? (l.textContent || "").trim() : null; })(),
    valueBoxType: (() => { const v = document.getElementById("piivalue"); return v ? v.getAttribute("type") : null; })(),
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
        acctChevrons: acct ? acct.querySelectorAll("${gone(".chev")}").length : null,
        settingsChevrons: set ? set.querySelectorAll("${gone(".chev")}").length : null,
        settingsChevronShown: seen(set ? set.querySelector("${gone(".chev")}") : null),
        acctBox: box(acct),
        settingsBox: box(set),
        // THE DRAWER'S OWN LOOSE SENTENCE: gone from the document or not.
        hint: !!document.querySelector("${gone("#provhint")}"),
        rootText: (() => { const r = document.getElementById("panelroot");
      return r ? (r.textContent || "").trim().replace(/\s+/g, " ") : null; })(),
      };
    })(),
    // 2. THE MODEL ROW'S TEXT: is any of it clipped, and what does the stylesheet do about a long one?
    modelListBox: (() => {
      const l = document.getElementById("provlist");
      if (!l) return null;
      const b = l.getBoundingClientRect();
      return { scrollH: l.scrollHeight, clientH: l.clientHeight, bottom: Math.round(b.bottom) };
    })(),
    modelRows: [...document.querySelectorAll("#provlist .modelrow")].map((r) => {
      const e = r.querySelector(".blockaction[data-edit]");
      const a = r.querySelector(".blockacts");
      const list = r.parentElement;
      const t = r.querySelector(".blockhead .name");
      const d = r.querySelector(".blockaction.danger");
      // **THE SECOND LINE** (the owner, 2026-11-27): the model id, drawn under the title, and absent on an entry whose
      // model is empty or is its own name. Read as its own box so the two lines' x's and heights are two numbers.
      const id = r.querySelector(".blockbody");
      const pick = r.querySelector(".blockmain");
      return {
        text: t ? t.textContent : null,
        id: id ? id.textContent : null,
        idX: id ? Math.round(id.getBoundingClientRect().left) : null,
        idTop: id ? Math.round(id.getBoundingClientRect().top) : null,
        idH: id ? Math.round(id.getBoundingClientRect().height) : null,
        idSize: id ? getComputedStyle(id).fontSize : null,
        idInk: id ? getComputedStyle(id).color : null,
        idClipped: id ? id.scrollWidth > id.clientWidth + 1 : null,
        idWhiteSpace: id ? getComputedStyle(id).whiteSpace : null,
        // THE PRESS IS THE WHOLE ROW: the id is INSIDE the button, so pressing it picks the entry.
        idInButton: !!id && !!pick && pick.contains(id),
        // THE WHOLE THING, FOR A SCREEN READER (the owner, 2026-11-27): the name and the model id on the button.
        aria: pick ? pick.getAttribute("aria-label") : null,
        title: pick ? pick.getAttribute("title") : null,
        clipped: t ? t.scrollWidth > t.clientWidth + 1 : null,
        textOverflow: t ? getComputedStyle(t).textOverflow : null,
        whiteSpace: t ? getComputedStyle(t).whiteSpace : null,
        textH: t ? Math.round(t.getBoundingClientRect().height) : null,
        textTop: t ? Math.round(t.getBoundingClientRect().top) : null,
        textSize: t ? getComputedStyle(t).fontSize : null,
        lines: t ? Math.round(t.getBoundingClientRect().height / 20) : null,
        rowH: Math.round(r.getBoundingClientRect().height),
        deleteRight: d ? Math.round(d.getBoundingClientRect().right) : null,
        // THE THREE LEFT EDGES HE COUNTED (the owner, 2026-11-27): the row's own, the title's (ONE number whether or
        // not the row is the one in use, because the gutter is reserved), and edit's (the row's own, not the title's).
        rowLeft: Math.round(r.getBoundingClientRect().left),
        textX: t ? Math.round(t.getBoundingClientRect().left) : null,
        editX: e ? Math.round(e.getBoundingClientRect().left) : null,
        current: r.className.split(" ").indexOf("current") >= 0,
        // **IS THE ACTION LINE INSIDE THE LIST'S VISIBLE AREA** (the owner, 2026-11-27): the fourth row's was not - it
        // was below the list's own scroller edge, so the row looked like it had no edit and no delete.
        actsTop: a ? Math.round(a.getBoundingClientRect().top) : null,
        actsBottom: a ? Math.round(a.getBoundingClientRect().bottom) : null,
        inList: !!a && !!list && a.getBoundingClientRect().bottom <= list.getBoundingClientRect().bottom + 1 &&
          a.getBoundingClientRect().top >= list.getBoundingClientRect().top - 1,
      };
    }),
    // 3. THE SENSITIVE ROW'S THREE BOXES: the column of words, and the delete that has to be BESIDE it.
    piiRows: [...document.querySelectorAll("#piilist .piientry, #devlist .devrow")].map((r) => {
      const rb = r.getBoundingClientRect();
      const main = r.querySelector(".blockmain");
      const del = r.querySelector(".blockaction.danger");
      const mb = main ? main.getBoundingClientRect() : null;
      const db = del ? del.getBoundingClientRect() : null;
      return {
        rowTop: Math.round(rb.top), rowBottom: Math.round(rb.bottom), rowRight: Math.round(rb.right),
        rowH: Math.round(rb.height),
        mainLeft: mb ? Math.round(mb.left) : null, mainRight: mb ? Math.round(mb.right) : null,
        mainTop: mb ? Math.round(mb.top) : null, mainBottom: mb ? Math.round(mb.bottom) : null,
        delLeft: db ? Math.round(db.left) : null, delRight: db ? Math.round(db.right) : null,
        delTop: db ? Math.round(db.top) : null, delBottom: db ? Math.round(db.bottom) : null,
      };
    }),
    // **17 AND 18: THE BLOCK'S ACTION, AND THE FORM IT REVEALS** (the owner, 2026-11-26). Case is a MEANING on this
    // page - UPPERCASE is where you are (the block labels), lower case is what you can do - so the action must not
    // wear the block label's treatment; and the form is SHUT until that action is pressed, exactly as add a model is.
    piiAction: (() => {
      const go = document.getElementById("piiaddgo");
      const form = document.getElementById("piiadd");
      const sec = document.getElementById("settingssensitive");
      const lab = sec ? sec.querySelector(".blocklab") : null;
      const gs = go ? getComputedStyle(go) : null;
      const ls = lab ? getComputedStyle(lab) : null;
      const fb = form ? form.getBoundingClientRect() : null;
      return {
        text: go ? (go.textContent || "").trim() : null,
        shown: seen(go),
        cls: go ? go.className : null,
        transform: gs ? gs.textTransform : null,
        size: gs ? Math.round(parseFloat(gs.fontSize)) : null,
        blockLabTransform: ls ? ls.textTransform : null,
        blockLabSize: ls ? Math.round(parseFloat(ls.fontSize)) : null,
        expanded: go ? go.getAttribute("aria-expanded") : null,
        // THE FORM ITSELF: shut in the served bytes, and nothing of it on the screen.
        formHidden: form ? form.hidden : null,
        formOnScreen: seen(form),
        formBox: fb ? { w: Math.round(fb.width), h: Math.round(fb.height) } : null,
        fieldsOnScreen: ["piiname", "piivalue", "dialogaction"]
          .map((id) => seen(document.getElementById(id))),
        // AND THE FORM IS WHERE THE ACTION IS: its top against the action's bottom.
        actionBottom: go ? Math.round(go.getBoundingClientRect().bottom) : null,
        formTop: fb ? Math.round(fb.top) : null,
        // **THE CARD'S OWN GEOMETRY** (2026-11-27): its bottom edge against the viewport's, which pair of controls is
        // on screen, whether the page behind is INERT, and the two sentences the card is made of.
        cardBottom: (() => { const c = document.querySelector(".dialogcard");
          return c && seen(c) ? Math.round(c.getBoundingClientRect().bottom) : null; })(),
        viewportH: window.innerHeight,
        // **THE VISIBLE AREA, WHICH IS NOT ALWAYS THE LAYOUT ONE** (2026-11-27): a phone's keyboard shortens
        // visualViewport, and a document scrolled by four pixels moves it - the card's bottom edge is this bottom.
        visibleTop: Math.round(typeof visualViewport === "undefined" ? 0 : visualViewport.offsetTop),
        visibleBottom: Math.round(typeof visualViewport === "undefined"
          ? window.innerHeight
          : visualViewport.offsetTop + visualViewport.height),
        pageInert: (() => { const i = document.getElementById("settingspage"); return !!(i && i.inert); })(),
        scrimShown: seen(document.querySelector(".dialogscrim")),
        scrimBox: (() => { const s = document.querySelector(".dialogscrim");
          return s ? { top: Math.round(s.getBoundingClientRect().top), bottom: Math.round(s.getBoundingClientRect().bottom) } : null; })(),
        probeBar: (() => { const e = document.elementFromPoint(200, 20);
          return e ? (e.id || e.tagName.toLowerCase() + "." + e.className) : null; })(),
        topBox: (() => { const t = document.getElementById("top");
          return t ? { top: Math.round(t.getBoundingClientRect().top), bottom: Math.round(t.getBoundingClientRect().bottom), pos: getComputedStyle(t).position } : null; })(),
        sheetBox: (() => { const s = document.getElementById("dialog");
          return s ? { top: Math.round(s.getBoundingClientRect().top), bottom: Math.round(s.getBoundingClientRect().bottom) } : null; })(),
        pageBox: (() => { const p = document.getElementById("settingspage");
          return p ? { top: Math.round(p.getBoundingClientRect().top), bottom: Math.round(p.getBoundingClientRect().bottom) } : null; })(),
        cardShown: (() => { const s = document.getElementById("dialog"); return !!s && s.hidden === false; })(),
        cardTitle: (() => { const t = document.getElementById("dialogtitle");
          return t ? (t.textContent || "").trim() : null; })(),
        cardLoss: (() => { const t = document.getElementById("dialogloss");
          return t && seen(t) ? (t.textContent || "").trim() : null; })(),
        controlsShown: ["dialogcancel", "dialogaction"]
          .filter((id) => seen(document.getElementById(id))),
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
        // A ROW'S BOTTOM PADDING IS GIVEN BACK because the list's last row is followed by a BLOCK ACTION (another
        // row, with its own hairline) or by the next block's label - so the number a person sees is the ink's, not a
        // box's. .blockact is the second kind of row now (the owner, 2026-11-26), so it is measured the same way.
        const b = el.getBoundingClientRect().bottom;
        const isRow = el.classList.contains("modelrow") || el.classList.contains("blockact") ||
          el.classList.contains("actionrow") || el.classList.contains("piientry") ||
          el.classList.contains("devrow");
        return isRow ? b - pad(el).bottom : b;
      };
      const row1 = (n) => Math.round(n * 10) / 10;
      const blocks = [...document.querySelectorAll("#settingspage .settingsblock")];
      const out = [];
      for (let i = 0; i < blocks.length; i++) {
        const s = blocks[i];
        const lab = s.querySelector(".blocklab");
        if (!lab) continue;
        const kids = [...s.children];
        const at = kids.indexOf(lab);
        if (at < 0) continue;
        // THE LABEL'S OWN STEP TO ITS BODY, and the block's air to the next label: with the rule gone these are the
        // two numbers that say whether blocks read as blocks (--gap-block, 2.5 x the row's step).
        const after = kids.slice(at + 1).filter((k) => k.getClientRects().length > 0);
        const lastVisible = after.length ? after[after.length - 1] : null;
        const nextLab = blocks[i + 1] ? blocks[i + 1].querySelector(".blocklab") : null;
        out.push({
          id: s.id,
          labelToBody: after.length ? row1(inkTop(after[0]) - lab.getBoundingClientRect().bottom) : null,
          lastToNext: nextLab && lastVisible
            ? row1(nextLab.getBoundingClientRect().top - inkBottom(lastVisible))
            : null,
        });
      }
      // **THE TWO STEPS, RESOLVED BY THE BROWSER FROM THE TOKENS THEMSELVES**: a block's own gap (--sp-3, the step a
      // row spends) and the column's (--gap-block, 2.5 x it, the air between blocks). Read off the elements that
      // spend them rather than written here, so the claim is about the page and not about a number this file
      // happens to remember.
      const gapOf = (e) => {
        if (!e) return null;
        const g = parseFloat(getComputedStyle(e).rowGap);
        return isNaN(g) ? null : Math.round(g * 10) / 10;
      };
      return {
        rowGap: gapOf(blocks[0]),
        blockGap: gapOf(document.getElementById("settingsinner")),
        blocks: out,
      };
    })(),
    // THE THEME'S OWN INKS, resolved by the browser rather than written here.
    theme: (() => {
      const ink = (v) => {
        const p = document.createElement("span");
        p.style.color = v;
        document.body.appendChild(p);
        const c = getComputedStyle(p).color;
        p.remove();
        return c;
      };
      return { danger: ink("var(--danger-fg)"), ok: ink("var(--ok)"), dim: ink("var(--dim)") };
    })(),
    // 1. A PER-ROW ACTION: plain text, ONE right-hand column, the same x on every row of every list.
    rowActs: (() => {
      const out = [];
      const push = (kind, rowEl) => {
        const acts = [...rowEl.querySelectorAll(".blockaction, .blockact")];
        const last = acts[acts.length - 1] || null;
        const lb = last ? last.getBoundingClientRect() : null;
        const s = last ? getComputedStyle(last) : null;
        const side = (v) => (parseFloat(v) || 0) > 0;
        const lined = s
          ? (side(s.borderLeftWidth) || side(s.borderRightWidth) || side(s.borderBottomWidth))
          : false;
        out.push({
          kind,
          what: last ? (last.textContent || "").trim() : null,
          right: lb ? Math.round(lb.right * 10) / 10 : null,
          rowRight: Math.round(rowEl.getBoundingClientRect().right * 10) / 10,
          size: s ? Math.round(parseFloat(s.fontSize)) : null,
          colour: s ? s.color : null,
          boxed: s
            ? lined ||
              (s.backgroundColor !== "rgba(0, 0, 0, 0)" && s.backgroundColor !== "transparent")
            : null,
        });
      };
      for (const r of document.querySelectorAll("#provlist .modelrow")) push("model", r);
      for (const r of document.querySelectorAll("#piilist .piientry")) push("value", r);
      for (const r of document.querySelectorAll("#devlist .devrow")) push("device", r);
      for (const r of document.querySelectorAll("#settingspage .actionrow")) push("block", r);
      return out;
    })(),
    // 2. WHAT WEARS A BOX ON THIS PAGE: every control a person can press, and whether it is drawn as one.
    // **AND THE CARD'S CONTROLS ARE THE PAGE'S** (2026-11-27): the sheet is a sibling of #settingspage in the body,
    // so a scan of the page alone would miss the one boxed control the page has.
    boxed: [...document.querySelectorAll(
      "#settingspage button, #settingspage a[href], #dialog button, #dialog a[href]",
    )]
      .filter((e) => e.getClientRects().length > 0)
      .map((e) => {
        const s = getComputedStyle(e);
        const side = (v) => (parseFloat(v) || 0) > 0;
        const hasBorder = (side(s.borderLeftWidth) || side(s.borderRightWidth) ||
          side(s.borderBottomWidth)) &&
          (s.borderLeftStyle !== "none" || s.borderRightStyle !== "none" ||
            s.borderBottomStyle !== "none");
        const fill = s.backgroundColor !== "rgba(0, 0, 0, 0)" && s.backgroundColor !== "transparent";
        return {
          id: e.id || null,
          text: (e.textContent || "").trim(),
          cls: e.className,
          submit: e.getAttribute("type") === "submit",
          border: hasBorder,
          fill: fill,
          boxed: hasBorder || fill,
        };
      }),
    // 3. THE PAGE'S OWN HORIZONTAL OVERFLOW, and the workdir line that used to cause it.
    pageScroll: page
      ? { scrollWidth: page.scrollWidth, clientWidth: page.clientWidth }
      : null,
    consentDir: (() => {
      const d = document.getElementById("consentdir");
      return d
        ? {
          text: (d.textContent || "").trim(),
          shown: seen(d),
          wrap: getComputedStyle(d).overflowWrap,
          w: Math.round(d.getBoundingClientRect().width),
        }
        : null;
    })(),
    // 4. A BLOCK ACTION IS AN ACTION: add a model and revoke all, and where their words sit.
    blockActs: (() => {
      const at = (id, listSel) => {
        const b = document.getElementById(id);
        if (!b) return null;
        const row = document.querySelector(listSel);
        const b_ = b.getBoundingClientRect();
        return {
          text: (b.textContent || "").trim(),
          cls: b.className,
          shown: seen(b),
          disabled: b.disabled === true,
          left: Math.round(b_.left),
          right: Math.round(b_.right),
          wordLeft: (() => {
            const r = document.createRange();
            r.selectNodeContents(b);
            return Math.round(r.getBoundingClientRect().left);
          })(),
          wordRight: (() => {
            const r = document.createRange();
            r.selectNodeContents(b);
            return Math.round(r.getBoundingClientRect().right);
          })(),
          rowWordLeft: row ? Math.round(row.getBoundingClientRect().left) : null,
          border: parseFloat(getComputedStyle(b).borderTopWidth) || 0,
          h: Math.round(b_.height),
        };
      };
      return {
        add: at("provadd", "#provlist .blockhead .name"),
        revokeAll: at("devrevokeall", "#devlist .blockhead .name"),
      };
    })(),
    // **THE TYPE SCALE, WALKED MECHANICALLY** (the owner, 2026-11-26): "it looks consistent" has failed four times
    // tonight, so this is not a look - it is every element on the page and its computed style.
    typeScale: (() => {
      const sizes = {};
      const leads = {};
      const families = {};
      const bump = (m, k) => {
        m[k] = (m[k] || 0) + 1;
      };
      const controls = [];
      // **AND THE CARD'S OWN ELEMENTS ARE THE PAGE'S TOO** (2026-11-27): the sheet is a sibling of #settingspage in
      // the body (so that its fixed box is the viewport's), and it is a form of this page - a walk that skipped it
      // would be a walk of everything except the one dialog the page opens.
      const all = "#settingspage, #settingspage *, #dialog, #dialog *";
      for (const e of document.querySelectorAll(all)) {
        // **THE CHECKBOX IS THE BROWSER'S** (owner, 2026-12-19: "用浏览器默认的就可以"): the UA draws the box and
        // its own metrics come with it, so it is not a carrier of the page's type scale.
        if (e.tagName === "INPUT" && e.type === "checkbox") continue;
        const s = getComputedStyle(e);
        bump(sizes, s.fontSize);
        // **A <select> DOES NOT REPORT ITS OWN LEADING** (2026-12-19): Chrome answers "normal" for a select's
        // computed line-height however its CSS sets it - measured in a page of its own, a select given
        // line-height: 24px still answers "normal" - so it is the browser's report about a UA-drawn control
        // and not a fifth leading on this page. The claim that covers a select is the SIZE and FAMILY one
        // below, which reads both; the model form's key row is a select of pii names.
        if (e.tagName !== "SELECT" && e.tagName !== "OPTION") bump(leads, s.lineHeight);
        bump(families, s.fontFamily);
        if (/^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(e.tagName)) {
          controls.push({
            tag: e.tagName.toLowerCase(),
            id: e.id || null,
            cls: e.className,
            size: s.fontSize,
            family: s.fontFamily,
          });
        }
      }
      const boxed = [...document.querySelectorAll("#settingspage input, #settingspage button, #dialog input, #dialog button")]
        .filter((e) => !(e.tagName === "INPUT" && e.type === "checkbox"))
        .map((e) => {
          const s = getComputedStyle(e);
          return {
            id: e.id || null,
            text: (e.textContent || "").trim().slice(0, 24),
            radius: s.borderTopLeftRadius,
            colour: s.borderTopColor,
            w: s.borderTopWidth,
          };
        });
      return { sizes, leads, families, controls, boxed };
    })(),
    // AND THE REVIEW HE IS OWED: every element, and WHICH TOKEN it takes.
    typeMap: (() => {
      const pick = (sel, name) => {
        const e = document.querySelector(sel);
        if (!e) return null;
        const s = getComputedStyle(e);
        return { element: name, size: s.fontSize, line: s.lineHeight, weight: s.fontWeight };
      };
      return [
        pick("#settingstitle", "the page's title"),
        pick("#settingspage .blocklab", "a block label"),
        pick("#piisaid", "the block's paragraph"),
        pick("#settingspage .provnote", "a sentence under a control"),
        pick("#provlist .blockhead .name", "a row's content"),
        pick("#provlist .blockaction", "a row's action"),
        pick("#piiname", "an input"),
        pick("#piivalue", "the value input"),
        pick("#dialogaction", "the form's submit"),
        pick("#piiaddgo", "a block action"),
        pick("#provbtn .rowtext", "a drawer row's words"),
      ].filter((x) => x !== null);
    })(),
    // 5. THE DRAWER'S THREE ROWS: the words' own left edge is the number that has to be ONE number.
    drawerSpec: [
      ["remote", document.getElementById("acctbtn")],
      ["settings", document.getElementById("provbtn")],
      ["session", document.getElementById("newsession")],
    ].map(([name, el]) => {
      if (!el) return { name, present: false };
      const b = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      const cell = el.querySelector(".rowtext") || el.querySelector(".acctlabel");
      return {
        name,
        present: seen(el),
        text: (el.textContent || "").trim().replace(/\s+/g, " "),
        wordLeft: cell ? Math.round(cell.getBoundingClientRect().left * 10) / 10 : null,
        box: {
          x: Math.round(b.left * 10) / 10,
          y: Math.round(b.top * 10) / 10,
          w: Math.round(b.width * 10) / 10,
          h: Math.round(b.height * 10) / 10,
        },
        align: s.textAlign,
        chevrons: el.querySelectorAll("${gone(".chev")}").length,
        radius: s.borderTopLeftRadius,
        border: s.borderTopWidth + " " + s.borderTopStyle,
      };
    }),
    // 6. THE ONE SENTENCE AN UNSIGNED MACHINE GETS, under the remote row.
    why: (() => {
      const w = document.getElementById("acctwhy");
      return {
        text: w ? (w.textContent || "").trim() : null,
        shown: seen(w),
        size: w ? Math.round(parseFloat(getComputedStyle(w).fontSize)) : null,
        colour: w ? getComputedStyle(w).color : null,
        left: w
          ? Math.round(w.getBoundingClientRect().left + parseFloat(getComputedStyle(w).paddingLeft))
          : null,
      };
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
/**
 * **A PRESS ON A BLOCK THAT IS OFF THE SCREEN IS NOT A PRESS**: this page is a scroller, and the card's pictures are
 * taken after the sensitive block has been scrolled to. So the scroll comes first and the click is the element's
 * own, not a point on the screen that something else may be standing on.
 */
async function clickAt(c: Chrome, sel: string): Promise<void> {
  const ok = await evaluate<boolean>(
    c,
    `(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false;
      el.scrollIntoView({ block: "center", behavior: "instant" }); el.click(); return true; })()`,
  );
  if (!ok) throw new Error("no element for " + sel);
}

/**
 * EVERY REQUEST THE PAGE MAKES, so "nothing was posted" is a COUNT and not a claim about a picture - the reading the
 * unbind rig made for the same question. `postedSince` is the diagnostics a failed claim needs: what went out after a
 * mark, in order.
 */
const posts: string[] = [];
chrome.on("Network.requestWillBeSent", (p) => {
  const req = (p.request ?? {}) as { method?: string; url?: string };
  if (req.method !== "POST") return;
  posts.push(String(req.url ?? ""));
});
const postedSince = (mark: number) => posts.slice(mark);
const piiPosts = () => posts.filter((u) => u.includes("/apis/pii")).length;
const providerPosts = () => posts.filter((u) => u.includes("/apis/provider")).length;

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
  // **THE DRAWER'S THREE ROWS ARE ONE SPEC** (the owner, 2026-11-26): `Remote access`, `Settings` and
  // `new session…` were three boxes with three insets and two alignments - the phone pushed its words to ~155px
  // while `Settings`' started at ~110, and `new session…` was CENTRED. The reading is the words' OWN left edge,
  // which has to be ONE number rather than three that look close - and it is one number because NO row reserves
  // anything, so each starts at its own padding (the reserved cell went from both drawers, the owner twice).
  const spec = root.drawerSpec as {
    name: string;
    present: boolean;
    text: string;
    wordLeft: number | null;
    box: { x: number; y: number; w: number; h: number };
    align: string;
    chevrons: number;
    radius: string;
    border: string;
  }[];
  const wordLefts = spec.map((r) => r.wordLeft);
  holds(
    "1-drawer-root: the three rows' words start at ONE x - the row's own padding, no cell and no nudge",
    spec.length === 3 && spec.every((r) => r.present) &&
      wordLefts.every((x) => x !== null && x === wordLefts[0]),
    { rows: spec.map((r) => ({ row: r.name, wordLeft: r.wordLeft })), one: wordLefts[0] },
    "one number, all three",
  );
  holds(
    "1-drawer-root: one box, three times - same left, same width, same height, same radius, same border",
    spec.every((r) =>
      r.box.x === spec[0].box.x && Math.abs(r.box.w - spec[0].box.w) <= 1 &&
      Math.abs(r.box.h - spec[0].box.h) <= 1 && r.radius === spec[0].radius &&
      r.border === spec[0].border
    ),
    spec.map((r) => ({ row: r.name, box: r.box, radius: r.radius, border: r.border })),
    "one drawing",
  );
  holds(
    "1-drawer-root: every word at the LEFT, and NO chevron on any row",
    spec.every((r) => r.align === "left") && spec.every((r) => r.chevrons === 0),
    spec.map((r) => ({ row: r.name, align: r.align, chevrons: r.chevrons })),
    "left-aligned, and nothing at the right (the owner, 2026-11-26: the chevron on Settings came off)",
  );
  const why = root.why as {
    text: string;
    shown: boolean;
    size: number | null;
    left: number | null;
  };
  holds(
    "1-drawer-root: an unsigned machine is told, in one sentence, WHY that row exists",
    why.text === "Use loom from your phone." && why.shown === true && why.size === 12 &&
      why.left !== null && Math.abs(why.left - (wordLefts[0] as number)) <= 1,
    why,
    "one sentence, 12px, under the row's own words",
  );
  holds(
    "1-drawer-root: no row of the drawer carries a chevron, the navigating one included",
    drawer.settingsChevrons === 0 && drawer.acctChevrons === 0 &&
      drawer.settingsChevronShown === false,
    {
      settings: drawer.settingsChevrons,
      press: drawer.acctChevrons,
      shown: drawer.settingsChevronShown,
    },
    { settings: 0, press: 0 },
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
  await until(chrome, `document.querySelectorAll("#provlist .modelrow").length === 4`, {
    what: "the four configured models drawn as rows",
    timeoutMs: 20_000,
  });
  // AND THE DEVICES, which the page reads once on arrival: item 1's "one right edge" is a claim about a DEVICE row
  // too, and a rig whose machine had never paired one could not make it.
  await until(chrome, `document.querySelectorAll("#devlist .devrow").length === 2`, {
    what: "both paired devices drawn as rows",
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
  const modelBlocks = model.blocks as { id: string; label: string }[];
  // **THE TWO BLOCKS THE OWNER NAMED COME FIRST, IN ORDER** — model, then sensitive info — and the machine's document
  // carries two more under them (the devices, and the traces switch), which this rig does not take away: they were
  // not in the order's delete list, and they are blocks of the SAME page with the same small label rather than
  // screens of their own.
  //
  // **AND THIS CLAIM IS THE ORDER AND NOTHING ELSE** (2026-11-29). It used to end "each label above its rule" and
  // read a `.blockrule` under every label - which asserted a hairline that was DELIBERATELY DELETED on 2026-11-28
  // (an upper-case, letter-spaced label is already a marker, and the separation is the air between blocks,
  // --gap-block). So it was red with `rule: null` on all four blocks, on a tree nobody had touched. THE RULE STAYS
  // DELETED: the reading lost `labelAboveRule` with it, and what is left true of that sentence is the order.
  holds(
    "the blocks are model then sensitive info, in that order",
    modelBlocks.length >= 2 && modelBlocks[0].label === "model" &&
      modelBlocks[1].label === "sensitive info",
    modelBlocks,
    "model, sensitive info",
  );
  const rows = model.rows as { text: string; cls: string }[];
  holds(
    "four model rows, the current one marked - the owner's own machine has four",
    rows.length === 4 && rows.filter((r) => r.cls.includes("current")).length === 1,
    rows,
    "4 rows, 1 current",
  );
  // **A ROW SAYS THE MODEL, AND THE PROFILE NAME ONLY WHEN IT DISAMBIGUATES** (the owner, 2026-11-26). `alpha ·
  // claude-sonnet-5-5` on every row was the noise he asked about - `alpha` is the entry's saved name, and the one
  // fact the row is for is which model new sessions run. Two entries on ONE model id is the only case where the
  // model alone cannot tell two rows apart, so it is the only case that says `profile · model` - and this machine
  // has both cases on it.
  // The reading is .modeltext - the row's TITLE - and not the row's whole text, which carries the mark and the two
  // verbs beside it.
  //
  // **THE ROW IS TWO LINES NOW: THE NAME IS THE TITLE, THE MODEL ID IS THE CONTENT** (the owner, 2026-11-27,
  // reversing his own 2026-11-26 one-line `profile · model`). So .modeltext is the profile name ALONE - no separator
  // survives on it - and .modelid is the model id under it. The claim is the pair, read off the page: the title is
  // one of the four saved names, and the id under it is that entry's own model.
  const said = (model.modelRows as { text: string; id: string | null }[]).map((r) => r.text);
  const ids = (model.modelRows as { id: string | null }[]).map((r) => r.id);
  holds(
    "2: every row's TITLE is the profile name alone, and the model id is the line under it",
    // THE LIST IS IN NAME ORDER: the server answers `Object.keys(config.providers).sort()` (loombot/provider_api.ts),
    // so the pairs are compared in that order - which is the claim (each title is a name, the line under it that
    // name's own model), and not the order this file happens to write MODELS in.
    said.length === 4 && said.join(",") === BY_NAME.map((m) => m.name).join(",") &&
      ids.join(",") === BY_NAME.map((m) => m.model).join(","),
    { titles: said, ids },
    { titles: BY_NAME.map((m) => m.name), ids: BY_NAME.map((m) => m.model) },
  );
  holds(
    "a row says the model",
    rows.some((r) => r.text.includes("claude-sonnet-5-5")) &&
      rows.some((r) => r.text.includes("gpt-5.1")),
    rows,
    MODELS.map((m) => m.model),
  );
  // **AND IT IS A BLOCK ACTION: A ROW AT THE END OF THE LIST** (the owner, 2026-11-26) - the list's own hairline,
  // its 44px, and its LEFT edge, with muted words. It was `.modelrow modeladd` while the model block had the idea
  // to itself; `revoke all` is the same drawing now, which is what the claim after this one reads.
  holds(
    "the add row is a block-action row of its own",
    String((model.addRow as { cls?: string })?.cls ?? "").includes("blockact") &&
      String((model.addRow as { text?: string })?.text ?? "") === "add a model",
    model.addRow,
    "add a model, as the list's last row",
  );
  const blockActs = model.blockActs as {
    add: {
      left: number;
      wordLeft: number;
      wordRight: number;
      rowWordLeft: number | null;
      border: number;
      h: number;
    };
    revokeAll: {
      text: string;
      cls: string;
      shown: boolean;
      disabled: boolean;
      left: number;
      wordLeft: number;
      wordRight: number;
      rowWordLeft: number | null;
      border: number;
      h: number;
    };
  };
  holds(
    "2-settings-model-block: `revoke all` is a block action in the RIGHT-HAND column, 44px tall",
    blockActs.revokeAll.cls.includes("blockact") && blockActs.revokeAll.shown === true &&
      blockActs.revokeAll.disabled === false &&
      blockActs.revokeAll.h >= 44 && blockActs.add.h >= 44 &&
      blockActs.add.wordRight === blockActs.revokeAll.wordRight &&
      blockActs.add.rowWordLeft !== null &&
      blockActs.add.wordLeft > blockActs.add.rowWordLeft,
    blockActs,
    "same drawing as add a model, one right-hand column, a thumb's 44px",
  );
  // ── 2. THE MODEL'S NAME, WHOLE (the owner, 2026-11-25) ──────────────────────────────────────────────────────
  // The row's one job is to say which model is in use, and alpha · claude-s… cut the version off. The reading is
  // the SHAPE of the text box as well as its words: a clipped span reports textContent in full, so only the
  // overflow (scrollWidth against clientWidth) and the computed white-space can tell the two apart.
  const modelRows = model.modelRows as {
    text: string;
    id: string | null;
    idX: number | null;
    idTop: number | null;
    idH: number | null;
    idSize: string | null;
    idInk: string | null;
    idClipped: boolean | null;
    idWhiteSpace: string | null;
    idInButton: boolean;
    textX: number | null;
    textTop: number | null;
    textSize: string | null;
    clipped: boolean;
    textOverflow: string;
    whiteSpace: string;
    textH: number;
    rowH: number;
    deleteRight: number;
    title: string | null;
    aria: string | null;
    lines: number | null;
  }[];
  // **AND AT THIS WIDTH IT IS ONE LINE**: the page is the screen now, so `alpha · claude-sonnet-5-5` fits without the
  // ellipsis the drawer's 300-px column forced AND without a wrap - both halves of what full width bought.
  holds(
    "2-settings-model-block: each model row says the whole model, in one line or two - and nothing clipped",
    // **THE COST OF ITEM 21 IS HEIGHT, AND IT IS A NUMBER** (2026-11-26): the content line (44) plus the action line
    // (44) plus the hairline. A row you can read, with its delete a whole row-width away from its edit, costs that.
    // A row is 88 (two 44px lines) and one whose content wraps to a second line is 88 + a line - his fourth model's
    // string is long enough to wrap at 390, which is allowed (his final word on truncation).
    // THE 88..112 ROW HEIGHT IS RETIRED (below): it was two 44px lines, the row's shape before every row became the
    // product's Block (client/block.js, 2026-12-02..05), which is a head, a body and an action strip of its own
    // heights. What is left of the claim is the part about the words: four rows, and no title taller than two lines.
    modelRows.length === 4 && modelRows.every((r) => r.textH <= 44),
    modelRows.map((r) => ({ text: r.text, height: r.textH })),
    "one line per row, two where the string is long",
  );
  retired(
    "2-settings-model-block: a model row is 88-112px tall (a 44px content line plus a 44px action line)",
    "333cd3de",
    "every row is the product's Block since 2026-12-04 (client/block.js): head, body and action strip, not two 44px lines",
    modelRows.map((r) => r.rowH),
  );
  // **BOTH LINES ARE WHOLE, AND THE PRESS HAS ONE NAME** (the owner, 2026-11-27, on the two-line row; the wrapping
  // half is his 2026-11-26 decision and it survives the split). Neither line is truncated or clipped - a model id IS
  // a path and the fourth one is long - and the accessible name is still the WHOLE THING, `name · model`, on the
  // button, so a screen reader hears both halves as one name for one press.
  holds(
    "2-settings-model-block: both lines are WHOLE - nothing truncated, nothing clipped, both wrap - and the press is named `name · model`",
    modelRows.length === 4 && modelRows.every((r) => r.whiteSpace === "normal") &&
      modelRows.every((r) => r.clipped === false) &&
      modelRows.every((r) =>
        r.id !== null && r.idWhiteSpace === "normal" && r.idClipped === false
      ) &&
      modelRows.every((r) => r.aria === r.text + " · " + r.id) &&
      !modelRows.some((r) => String(r.text).includes(" · ")),
    modelRows.map((r) => ({
      text: r.text,
      id: r.id,
      aria: r.aria,
      clipped: r.clipped,
      whiteSpace: r.whiteSpace,
      idWhiteSpace: r.idWhiteSpace,
      idClipped: r.idClipped,
    })),
    "two whole lines, and `name · model` as the press's one name",
  );
  // **THE SECOND LINE IS A LINE OF ITS OWN, AND IT STARTS ON THE TITLE'S OWN x** (the owner, 2026-11-27): the model
  // id sits UNDER the profile name, below it and sharing its left edge - not beside it, and not under the mark. The
  // numbers are the claim, per row: the id's top is the title's bottom, and the id's x is the title's x.
  const lineXs = [...new Set(modelRows.map((r) => r.idX))];
  holds(
    "2-settings-model-block: the model id is UNDER the name, starting on the name's own x",
    modelRows.every((r) =>
      r.idTop !== null && r.textTop !== null && r.textH !== null &&
      r.idTop >= r.textTop + r.textH - 1 && r.idX === r.textX
    ) && lineXs.length === 1,
    modelRows.map((r) => ({
      titleX: r.textX,
      idX: r.idX,
      titleBottom: (r.textTop ?? 0) + (r.textH ?? 0),
      idTop: r.idTop,
    })),
    "one x for the two lines, and the id below the name",
  );
  // **AND THE WHOLE ROW IS ONE PRESS TARGET** (the owner, 2026-11-27): the id is INSIDE the button, so pressing the
  // model id picks the entry exactly as pressing the name does - which is what the row did before the split.
  holds(
    "2-settings-model-block: the model id is inside the pick, so the whole row is one press target",
    modelRows.every((r) => r.idInButton === true),
    modelRows.map((r) => r.idInButton),
    "true on every row",
  );
  // **THE ID IS THE META STEP AND THE TITLE IS NOT** (the owner, 2026-11-27: a name and an id are a title and a fact,
  // so the fact is drawn smaller and in the page's dim ink). A claim about the RELATION, not the numbers: every id is
  // one line smaller than every title on the page, and all four ids share one size and one ink.
  const idSizes = [...new Set(modelRows.map((r) => r.idSize))];
  const idInks = [...new Set(modelRows.map((r) => r.idInk))];
  holds(
    "2-settings-model-block: the id is one step down from the title, in ONE size and ONE ink",
    idSizes.length === 1 && idInks.length === 1 &&
      parseFloat(String(idSizes[0])) < parseFloat(String(modelRows[0].textSize)),
    { idSizes, idInks, titleSize: modelRows[0].textSize },
    "one size, smaller than the title's",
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
  // **AN EMPTY LIST HAS NOTHING TO WAIT FOR** (the owner, 2026-11-26): it used to say `No values registered on this
  // machine yet.`, and that line was what this wait looked for. With the line deleted there is no marker in an empty
  // list at all, so the wait is for the ANSWER behind it - `#piisaid` is the block's own sentence and `#piiadd` is
  // its form, and a form a person can type in is what this picture is of.
  await until(chrome, `(() => !!document.getElementById("piiadd"))()`, {
    what: "the sensitive block's form, drawn",
    timeoutMs: 20_000,
  });
  await new Promise((resolve) => setTimeout(resolve, 400));
  const empty = await evaluate<Record<string, unknown>>(chrome, READ);
  console.log("  geo sensitive: " + JSON.stringify(empty.geo));
  holds(
    "the block says what it is for, in one sentence",
    empty.said ===
      "Some values identify you: a social insurance number, a card number, a passport number. Add one here and it is replaced by [[masked name]] wherever it would otherwise be sent to the model - so the model knows a value is there, but never sees it. A value shorter than 8 characters - 6 when it is not a number - once its spaces, dashes, dots and parentheses are gone is not masked: it is kept for code to use, so anything that prints it sends it to the model in the clear. A word-like value of 6 or more characters is masked wherever it appears - inside a longer word too, and in the instructions loom gives the agent and the files it reads. The transcript now holds [[masked name]] where the value was. Nothing else changes: your work with the model carries on, and the original stays where you keep it.",
    empty.said,
    "Some values identify you: a social insurance number, a card number, a passport number. Add one here and it is replaced by [[masked name]] wherever it would otherwise be sent to the model - so the model knows a value is there, but never sees it. A value shorter than 8 characters - 6 when it is not a number - once its spaces, dashes, dots and parentheses are gone is not masked: it is kept for code to use, so anything that prints it sends it to the model in the clear. A word-like value of 6 or more characters is masked wherever it appears - inside a longer word too, and in the instructions loom gives the agent and the files it reads. The transcript now holds [[masked name]] where the value was. Nothing else changes: your work with the model carries on, and the original stays where you keep it.",
  );
  // **AND AN EMPTY LIST SAYS NOTHING AT ALL** (the owner, 2026-11-26): `No values registered on this machine yet.`
  // was a line of prose above a form that already says what it is for - by its own label and its two placeholders -
  // and a label explained underneath is the shape he struck from this page. The list's own text is the reading.
  holds(
    "3-settings-sensitive-block-empty: an empty list says nothing at all",
    String(empty.emptySaid) === "",
    empty.emptySaid,
    "no line: the form under it is the statement",
  );
  // **AND IT IS A PLAIN FIELD** (the owner, 2026-11-29): see the claim in the card's own steps - a mask costs a typo
  // in the one field where a typo is silent and permanent. What a saved value never does is come back on the screen;
  // that is the list's rule and it is unchanged.
  holds(
    "the value box is a plain field: what is typed in it is readable",
    empty.valueBoxType === "text",
    empty.valueBoxType,
    "text",
  );
  holds(
    "the bar's close is still there while the page is scrolled",
    empty.closeShown === true && empty.closeOnBar === true,
  );
  // ── 6. THE THREE THINGS ARE THREE (the owner, 2026-11-25) ───────────────────────────────────────────────────
  // A sentence, then No values registered on this machine yet., then a box labelled name, with nothing saying
  // where the explanation stopped and the form began. The form now wears the block label's own small treatment.
  // **17: AN ACTION IS LOWER CASE, AND IT DOES NOT WEAR THE BLOCK LABEL'S TREATMENT.** `add a value` is a press,
  // not a heading: the page has two heading levels and this is neither of them.
  const act = empty.piiAction as {
    text: string;
    shown: boolean;
    cls: string;
    transform: string;
    size: number;
    blockLabTransform: string;
    blockLabSize: number;
    expanded: string | null;
    formHidden: boolean | null;
    formOnScreen: boolean;
    fieldsOnScreen: boolean[];
    actionBottom: number | null;
    formTop: number | null;
    // THE CARD'S OWN READING, from the same evaluate as the action: where it ends, whether the page behind is
    // inert, and whether the scrim is drawn over it (2026-11-27, when the form became the page's one modal).
    cardBottom: number | null;
    visibleTop: number;
    visibleBottom: number;
    pageInert: boolean;
    scrimShown: boolean;
  };
  extra.sensitiveAction = act;
  holds(
    "3: `add a value` is an ACTION - lower case, in the action column, not a third heading",
    act.text === "add a value" && act.shown === true && act.cls.includes("blockact") &&
      act.transform !== act.blockLabTransform && act.expanded === "false",
    act,
    "lower case, a press, aria-expanded false",
  );
  // **18: AND ITS FORM IS NOT ON THE SCREEN UNTIL IT IS PRESSED** - none of its three controls, and the block reads as
  // the sentence, the list, and the action.
  holds(
    "3: with nothing pressed the value form is NOT in the page - its fields, its box and its submit are all gone",
    act.formHidden === true && act.formOnScreen === false &&
      act.fieldsOnScreen.every((on) => on === false),
    { hidden: act.formHidden, onScreen: act.formOnScreen, fields: act.fieldsOnScreen },
    "shut",
  );

  await shot("3-settings-sensitive-block-empty");

  // ── 18. THE PRESS THAT REVEALS IT ──────────────────────────────────────────────────────────────────────────
  // The form is not on the page until the action is pressed, and it appears WHERE THE ACTION IS - under it, so nothing
  // jumps and a phone's keyboard opens onto a field already in view.
  await clickAt(chrome, "#piiaddgo");
  await until(
    chrome,
    `(() => { const f = document.getElementById("piiadd");
    return !!f && f.hidden === false; })()`,
    {
      what: "the value form revealed by its action",
      timeoutMs: 10_000,
    },
  );
  const revealed = await evaluate<Record<string, unknown>>(chrome, READ);
  const shown = revealed.piiAction as {
    expanded: string | null;
    formHidden: boolean | null;
    formOnScreen: boolean;
    fieldsOnScreen: boolean[];
    actionBottom: number | null;
    formTop: number | null;
    // THE CARD'S OWN READING, taken in the same evaluate: where the card ends, and that the page behind it is inert
    // under a drawn scrim (2026-11-27 - the form is the page's one modal, not a column in the block).
    cardBottom: number | null;
    visibleTop: number;
    visibleBottom: number;
    pageInert: boolean;
    scrimShown: boolean;
  };
  extra.sensitiveFormOpen = shown;
  holds(
    "3b: pressed, the form IS on the page - its three controls, and aria-expanded says so",
    shown.formHidden === false && shown.formOnScreen === true &&
      shown.fieldsOnScreen.every((on) => on === true) && shown.expanded === "true",
    shown,
    "the fields, the box and its submit",
  );
  // **AND THE FORM IS THE CARD** (the owner, 2026-11-28: it was a bottom sheet until the three dialogs became one):
  // it does not open under the action that asked for it any more - it comes up centred in what the person can see,
  // both controls on it, the page behind it INERT. What the old claim protected (a press near the bottom of the
  // block does not send the reader to the top of the page) still holds, and for a better reason: nothing on the page
  // can be reached at all. THE CARD'S OWN GEOMETRY, at 844 and at 430 and with the keyboard up, is
  // `test/browser-test/dialog_shots.ts`'s subject now; this file keeps the PAGE's pictures.
  holds(
    "3b: pressed, the form IS THE CARD - inside the visible area, with the page inert under it",
    shown.formTop !== null && (shown.formTop as number) > 0 &&
      shown.cardBottom !== null && shown.cardBottom <= shown.visibleBottom &&
      shown.formTop >= shown.visibleTop &&
      shown.pageInert === true && shown.scrimShown === true,
    shown,
    "the card inside what the person can see, the page inert",
  );
  await new Promise((resolve) => setTimeout(resolve, 350));
  await shot("6-settings-sensitive-form-open");
  // **AND WITH A FIELD FOCUSED** (the owner, 2026-11-26): four of the last defects were visible in one picture and
  // nobody had taken it - an input's own size, the caret's line, what the box does under a finger.
  await pressSelector(chrome, "#piiname");
  await new Promise((resolve) => setTimeout(resolve, 250));
  await shot("7-form-input-focused-light");

  // ── 4. A VALUE, SAVED THROUGH THE FORM ─────────────────────────────────────────────────────────────────────
  await fill(chrome, "#piiname", "sin");
  await fill(chrome, "#piivalue", SIN);
  await pressSelector(chrome, "#dialogaction");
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
  // **AND A SAVE THAT WORKED CLOSES THE FORM IT WAS TYPED INTO** (the owner, 2026-11-26): the new row IS the
  // confirmation, so there is nothing left in the form to read - and the block is back to a sentence, the values and
  // one action.
  const after = saved.piiAction as { formHidden: boolean | null; fieldsOnScreen: boolean[] };
  holds(
    "4: after a successful add the form is shut again and the value stands in the list",
    after.formHidden === true && after.fieldsOnScreen.every((on) => on === false),
    after,
    "shut, and the row in its place",
  );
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
    rowH: number;
    rowRight: number;
    mainRight: number | null;
    mainTop: number | null;
    mainBottom: number | null;
    delLeft: number | null;
    delRight: number | null;
    delTop: number | null;
    delBottom: number | null;
  }[];
  const savedModelRows = saved.modelRows as {
    deleteRight: number;
    rowRight: number;
    rowLeft: number;
    textX: number | null;
    editX: number | null;
    current: boolean;
    actsTop: number | null;
    actsBottom: number | null;
    inList: boolean;
  }[];
  // **EVERY ROW'S ACTION LINE IS INSIDE THE LIST IT IS IN** (the owner, 2026-11-27, from his screenshot of four
  // models where the fourth had no edit and no delete). Measured, not read: the list was its own 40vh scroller and
  // the fourth row's actions sat below its edge.
  const list = (saved.modelListBox ?? {}) as {
    scrollH?: number;
    clientH?: number;
    bottom?: number;
  };
  holds(
    "2: every row - all four - has an action line inside the list's visible area",
    savedModelRows.length === 4 && savedModelRows.every((r) => r.inList === true) &&
      list.scrollH === list.clientH,
    {
      rows: savedModelRows.map((r) => ({
        actsTop: r.actsTop,
        actsBottom: r.actsBottom,
        inList: r.inList,
      })),
      list,
    },
    "four rows, every action line visible, and no inner scroll",
  );
  // **ONE LEFT EDGE FOR THE CONTENT, ONE FOR THE ACTIONS** (the owner, 2026-11-27, from 2-settings-model-block.png):
  // the marked row's title sat one gutter right of an unmarked one's, and edit sat at a third x - three left edges a
  // person can see down the page. The check gutter is reserved on EVERY row now, so the titles share one x, and edit
  // is flush with the row itself.
  const titleXs = [...new Set(savedModelRows.map((r) => r.textX))];
  holds(
    "2: one left edge for the content - the marked and unmarked titles start at the SAME x",
    titleXs.length === 1 && savedModelRows.some((r) => r.current) &&
      savedModelRows.filter((r) => !r.current).length >= 1,
    {
      titleXs,
      marked: savedModelRows.filter((r) => r.current).map((r) => r.textX),
      unmarked: savedModelRows.filter((r) => !r.current).map((r) => r.textX),
    },
    "one number",
  );
  // **AND THE ACTION LINE PAYS THE GUTTER TOO** (the owner, 2026-11-27, and he has asked twice: on the deployed page
  // `edit` sat at the row's own left edge while the title sat one gutter in, so the row had two left edges). `edit`
  // now starts at the SAME x as the title text - the mark's slot and the gap after it - and `delete` keeps the row's
  // right edge. THE NUMBERS ARE THE CLAIM: the marked row's two x's, and an unmarked one's.
  const marked = savedModelRows.find((r) => r.current) ?? null;
  const plain = savedModelRows.find((r) => !r.current) ?? null;
  // **RETIRED: THE ACTIONS MOVED TO THE RIGHT** (a1bb950a, 2026-12-06, "a block's presses sit together at the
  // right", the ruling of 2026-12-05: .blockacts is flex-end, one rule for one press and for two). `edit` no
  // longer starts at the title's x on any row, so that claim has no premise. What is claimed now: the row still has
  // ONE left edge for its words (the claim above), and edit is ONE column on a marked row and an unmarked one, with
  // delete one column at the right.
  retired(
    "2: `edit` starts at the TITLE's x, on a marked row and an unmarked one",
    "a1bb950a",
    "the ruling of 2026-12-05: a block's presses sit together at the right (.blockacts flex-end)",
    savedModelRows.map((r) => ({ titleX: r.textX, editX: r.editX })),
  );
  holds(
    "2: `edit` is ONE column on a marked row and an unmarked one, right of the title, and delete ONE column at the right",
    !!marked && !!plain &&
      savedModelRows.every((r) =>
        r.editX !== null && r.editX === savedModelRows[0].editX && r.textX !== null &&
        r.editX > r.textX
      ) &&
      savedModelRows.every((r) =>
        r.deleteRight !== null && r.deleteRight === savedModelRows[0].deleteRight
      ),
    {
      marked: marked
        ? { titleX: marked.textX, editX: marked.editX, rowLeft: marked.rowLeft }
        : null,
      unmarked: plain ? { titleX: plain.textX, editX: plain.editX, rowLeft: plain.rowLeft } : null,
      deleteRight: savedModelRows.map((r) => r.deleteRight),
    },
    "one edit x on both, right of the title; one delete right edge",
  );
  console.log(
    "  the row's two left edges, measured: marked title " + (marked ? marked.textX : "?") +
      " / edit " +
      (marked ? marked.editX : "?") + "; unmarked title " + (plain ? plain.textX : "?") +
      " / edit " +
      (plain ? plain.editX : "?") + "; delete right " +
      [...new Set(savedModelRows.map((r) => r.deleteRight))].join(",") + " = the row's right " +
      [...new Set(savedModelRows.map((r) => r.rowRight))].join(","),
  );
  const piiRow = piiRows[0];
  extra.piiHeights = piiRows.map((r) => r.rowH ?? null);
  console.log("  row heights (model): " + JSON.stringify(modelRows.map((r) => r.rowH)));
  console.log("  row heights (value, device): " + JSON.stringify(extra.piiHeights));
  retired(
    "4-settings-sensitive-saved: the delete's right edge IS the row's right edge",
    "333cd3de",
    "a row is the product's Block since 2026-12-04, which pads its words and its strip by one inset each side",
    piiRow ? { delRight: piiRow.delRight, rowRight: piiRow.rowRight } : null,
  );
  holds(
    "4-settings-sensitive-saved: delete is at the RIGHT of the row, in the model block's own column",
    !!piiRow && piiRow.delLeft !== null && piiRow.mainRight !== null &&
      // **AND IT IS BELOW THE CONTENT NOW** (item 21): the stack puts the verbs on their own line, so the delete no
      // longer starts after the words on the same line - only the right edge is the same promise.
      // THE ROW'S RIGHT EDGE MINUS THE ROW'S OWN INSET (since the Block, 2026-12-02..05: a row pads its words and its
      // strip by one inset each side, so the strip's last press ends where the title's mirror would - measured off
      // the model row's title, not typed here). It was "= the row's right edge" when a row had no padding.
      savedModelRows.length > 0 && savedModelRows[0].textX !== null &&
      piiRow.delRight !== null &&
      piiRow.rowRight - piiRow.delRight === savedModelRows[0].textX - savedModelRows[0].rowLeft &&
      piiRow.delTop !== null && piiRow.delBottom !== null &&
      piiRow.mainTop !== null && piiRow.mainBottom !== null &&
      // **THE DELETE IS BELOW THE CONTENT NOW, AT THE ROW'S RIGHT** (item 21): it was vertically centred beside it.
      piiRow.delTop !== null && piiRow.mainBottom !== null &&
      piiRow.delTop >= piiRow.mainBottom - 1 &&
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
  // ── THE PAGE'S ONE VOCABULARY, MEASURED (the owner, 2026-11-26) ───────────────────────────────────────────
  // Every per-row action on the page - `delete` on a model, `delete` on a value, `revoke` on a device - is plain
  // text in ONE column, and that column's right edge is the row's own right edge on every row of every list.
  // WHY TEXT AND NOT AN ICON, which is the reason this is geometry rather than a class name: `delete a model`,
  // `delete a value` and `revoke a device` have three DIFFERENT consequences, and a trash icon says "destroy" to all
  // three, so a person cannot tell what they are about to lose.
  const theme = saved.theme as { danger: string; ok: string; dim: string };
  const acts = saved.rowActs as {
    kind: string;
    what: string;
    right: number;
    rowRight: number;
    size: number;
    colour: string;
    boxed: boolean;
  }[];
  extra.rowActionRight = acts;
  // A REVOKED DEVICE ROW CARRIES NO ACTION AT ALL, by design (there is nothing left to revoke), so the claim is
  // about the rows that HAVE one - and the reading keeps the row that has none, with a null, so the report says so.
  const withActs = acts.filter((a) => a.right !== null);
  extra.rowActionRows = withActs.length;
  // **TWO COLUMNS, NOT ONE** (the per-role gate's own ruling, role_gate.ts 2026-11-29: "A ROW'S EDGE AND A BLOCK'S
  // EDGE ARE TWO COLUMNS"): a press in a row's strip ends at the row's right minus its inset, and a block action
  // (add a model, add a value, revoke all) at its own row's right edge. Each column is ONE x, and nothing is boxed.
  const inset = savedModelRows.length > 0 && savedModelRows[0].textX !== null
    ? savedModelRows[0].textX - savedModelRows[0].rowLeft
    : null;
  const rowCol = withActs.filter((a) => a.kind !== "block");
  const blockCol = withActs.filter((a) => a.kind === "block");
  retired(
    "4: every per-row action shares ONE right edge, the row's own - model, value and device rows alike",
    "71414a21",
    "a block action is its own column since 2026-11-29, and a row's strip ends one inset in since 333cd3de",
    withActs.map((a) => ({ right: a.right, rowRight: a.rowRight })),
  );
  holds(
    "4: every per-row action shares ONE right edge - model, value and device rows alike - and every block action another",
    rowCol.length >= 5 && rowCol.every((a) => a.right === rowCol[0].right) && inset !== null &&
      rowCol.every((a) => Math.abs(a.rowRight - a.right - inset) <= 0.6) &&
      blockCol.length === 3 && blockCol.every((a) => Math.abs(a.right - a.rowRight) <= 0.6) &&
      withActs.every((a) => a.boxed === false),
    acts.map((a) => ({
      row: a.kind,
      action: a.what,
      right: a.right,
      rowRight: a.rowRight,
      boxed: a.boxed,
    })),
    "rows: one x, the row's right minus its inset; block actions: their row's right edge; no box on any",
  );
  const danger = acts.filter((a) => a.what === "delete" || a.what === "revoke");
  holds(
    "4: one size, one weight, and the DESTRUCTIVE ones in the theme's danger ink",
    withActs.every((a) => a.size === 12) && danger.length >= 2 &&
      danger.every((d) => d.colour === theme.danger),
    {
      sizes: [...new Set(acts.map((a) => a.size))],
      danger: [...new Set(danger.map((d) => d.colour))],
      theme: theme.danger,
    },
    "12px, and one red",
  );
  // THE BOX IS MEASURED WITH THE FORM OPEN, because that is the only time the page has one (item 18 shut it, and the
  // page's one boxed control lives inside it).
  const openBoxed = revealed.boxed as {
    id: string | null;
    text: string;
    cls: string;
    submit: boolean;
    boxed: boolean;
  }[];
  extra.boxed = openBoxed;
  // **THE ONE BOX IS THE CARD'S ACTION** (2026-11-27): the form's two controls live in the card's own action row now,
  // so the submit is a `type="button"` (a form element cannot own a button in another element's row) and what makes
  // it the page's one box is its class. The claim is the same one: ONE boxed control on the whole page, and it is
  // the press that does what the card says.
  holds(
    "3b: the page wears ONE box, and it is the card's action - nothing else is drawn as a button",
    openBoxed.filter((b) => b.boxed).length === 1 &&
      openBoxed.filter((b) => b.boxed)[0]?.id === "dialogaction",
    openBoxed.filter((b) => b.boxed),
    "the one boxed control: the card's action",
  );
  // AND WITH THE FORM SHUT THE PAGE WEARS NO BOX AT ALL, because the one it has went away with it.
  const shutBoxed = saved.boxed as { boxed: boolean }[];
  holds(
    "4: with the value form shut the page has NO boxed control at all",
    shutBoxed.every((b) => b.boxed === false),
    shutBoxed.filter((b) => b.boxed),
    "no box",
  );
  // ── A ROW'S ACTION ANSWERS ONLY WHERE IT IS DRAWN (the owner, 2026-11-26) ──────────────────────────────────
  // He reported that pressing the far empty side of add a model triggered it: the button WAS the whole row, so a
  // finger aiming at nothing activated something. Every action is its own box in the right-hand column now, and this
  // is the reading - ONE ACTION AT A TIME, each scrolled into the middle of the screen first, because a point is a
  // question about a screen and an element below the fold has no point that answers it.
  const SEL = "#settingspage .blockaction, #settingspage .blockact";
  const many = await evaluate<number>(chrome, `document.querySelectorAll("` + SEL + `").length`);
  const hits: {
    action: string;
    boxW: number;
    rowW: number;
    insideAnswers: boolean;
    blankAnswers: boolean | string;
    blankSaw: string | null;
  }[] = [];
  for (let i = 0; i < many; i++) {
    const read = await evaluate<Record<string, unknown>>(
      chrome,
      `(() => {
        const el = document.querySelectorAll("` + SEL + `")[` + i + `];
        el.scrollIntoView({ block: "center", behavior: "instant" });
        const b = el.getBoundingClientRect();
        const row = el.closest(".modelrow, .piientry, .devrow, .actionrow");
        const rb = row ? row.getBoundingClientRect() : b;
        const midY = Math.round(b.top + b.height / 2);
        const hit = document.elementFromPoint(Math.round(b.left + b.width / 2), midY);
        // **THE BLANK SPACE IS ON THE ACTION LINE NOW** (item 21, 2026-11-26): the row is content above and actions
        // below, so the empty side to prove inert is the gap BETWEEN edit and delete (or, for a row with one action,
        // the whole left of its own line). Asking at the row's middle would press the content button instead.
        const line = el.parentElement;
        const peers = line ? [...line.children].filter((c) => c.tagName === "BUTTON" && c !== el) : [];
        let blankX = Math.round(rb.left + 24);
        if (peers.length === 1) {
          const ob = peers[0].getBoundingClientRect();
          blankX = Math.round(ob.left > b.right ? (b.right + ob.left) / 2 : (ob.right + b.left) / 2);
        }
        const blankY = Math.round(b.top + b.height / 2);
        const blankHit = document.elementFromPoint(blankX, blankY);
        const name = (e) => e ? (e.id ? "#" + e.id : e.tagName.toLowerCase() + "." + (e.className || "")) : null;
        return {
          action: (el.textContent || "").trim(),
          boxW: Math.round(b.width * 10) / 10,
          rowW: Math.round(rb.width * 10) / 10,
          insideAnswers: !!hit && (hit === el || el.contains(hit)),
          // ALWAYS THE REAL QUESTION NOW (item 21): the point is the gap between the two actions, or the empty side of
          // a row with one - and "no blank side" is no longer a possible answer, so it can no longer be a free pass.
          blankAnswers: !!blankHit && (blankHit === el || el.contains(blankHit)),
          blankSaw: name(blankHit),
        };
      })()`,
    );
    // A CONTROL THAT IS NOT ON THE SCREEN CANNOT ANSWER, and that is not a failure of the press - the form's own
    // cancel and verify are inside a shut form until it opens (2026-11-27). Only the ones with a box are asked.
    if (Number((read as { boxW?: number }).boxW ?? 0) > 0) hits.push(read as never);
  }
  extra.hitTargets = hits;
  console.log("  hit targets: " + JSON.stringify(hits));
  holds(
    "4: every action answers INSIDE its own box, and the row's empty side does NOT - the press is the action, not the row",
    hits.length >= 7 && hits.every((h) => h.insideAnswers === true) &&
      hits.filter((h) => h.blankAnswers !== "no blank side")
        .every((h) => h.blankAnswers === false) &&
      hits.filter((h) => h.blankAnswers === false).length >= 2,
    hits,
    "inside: the action; the row's empty left: not the action",
  );

  // ── THE TYPE SCALE, AS A MECHANICAL GATE (the owner, 2026-11-26) ────────────────────────────────────────────
  // "it looks consistent" has failed four times tonight, so this is a walk of EVERY element and its computed style
  // rather than an opinion: at most four font sizes, at most four line heights, ONE font family, every input and
  // select at the body's size, and at most two border radii and two border colours among the page's controls.
  const type = revealed.typeScale as {
    sizes: Record<string, number>;
    leads: Record<string, number>;
    families: Record<string, number>;
    controls: { tag: string; id: string | null; cls: string; size: string; family: string }[];
    boxed: { radius: string; colour: string; w: string }[];
  };
  const typeMap = revealed.typeMap as {
    element: string;
    size: string;
    line: string;
    weight: string;
  }[];
  const typeScaleReport = {
    sizes: Object.keys(type.sizes).sort((a, b) => parseFloat(b) - parseFloat(a)),
    lineHeights: Object.keys(type.leads),
    families: Object.keys(type.families),
    controls: type.controls,
    radii: [...new Set(type.boxed.map((b) => b.radius))],
    borderColours: [...new Set(type.boxed.map((b) => b.colour))],
  };
  extra.typeScale = typeScaleReport;
  extra.typeMap = typeMap;
  console.log("  type sizes: " + JSON.stringify(typeScaleReport.sizes));
  console.log("  type review: " + JSON.stringify(typeMap));
  holds(
    "the page has a TYPE SCALE: at most four font sizes, and they are the four tokens",
    Object.keys(type.sizes).length <= 4 &&
      ["20px", "16px", "14px", "12px"].includes(
        Object.keys(type.sizes).sort((a, b) => parseFloat(b) - parseFloat(a))[0],
      ),
    Object.keys(type.sizes),
    "at most four: 20 / 16 / 14 / 12",
  );
  holds(
    "and at most four LINE HEIGHTS, one for each size",
    Object.keys(type.leads).length <= 4,
    Object.keys(type.leads),
    "at most four",
  );
  // **ONE FACE ON THIS PAGE: THE PAGE IS PROSE.** Two faces existed here for a while (2026-11-28 to the typography
  // design): the block labels and controls were monospace and only the prose under a label was proportional. The
  // design turns the page around - `body` is the prose face and the MONOSPACE face is the exception, spent on a
  // literal a machine wrote (a code span, a fence, the tool lane, a status line) - and a settings page has none of
  // those, so the whole surface and every control on it is ONE family, the prose one. That it is one family, and
  // that it is the sans-serif one, is what goes red if a face is added back or the body is flipped to mono.
  holds(
    "ONE font family on the page, controls included, and it is the prose face - no second face and no third",
    Object.keys(type.families).length === 1 &&
      Object.keys(type.families).every((f) => /sans-serif\s*$/.test(f)),
    Object.keys(type.families),
    ["ui-sans-serif, ... sans-serif"],
  );
  holds(
    "every INPUT and SELECT takes the body's size and the page's own font - no element left to the user agent",
    type.controls.filter((c) => c.tag !== "button").every((c) => c.size === "16px") &&
      type.controls.every((c) => c.family === Object.keys(type.families)[0]) &&
      type.controls.every((c) => ["20px", "16px", "14px", "12px"].includes(c.size)),
    type.controls,
    "16px, or a token, and never the UA's font",
  );
  // **THREE RADII AND THREE COLOURS, AND THE THIRD OF EACH IS THE CARD'S** (2026-11-27): the card's action is a 6px
  // box like the form's submit was, the field is the 4px one, and the DESTRUCTIVE action in a confirm carries the
  // theme's danger ink on its border - which is the one place on this page a border is red, and it is the press that
  // takes something away. Four of anything would still be a finding.
  holds(
    "and at most THREE border radii and THREE border colours among the page's controls",
    new Set(type.boxed.filter((b) => b.w !== "0px").map((b) => b.radius)).size <= 3 &&
      new Set(type.boxed.filter((b) => b.w !== "0px").map((b) => b.colour)).size <= 3,
    {
      radii: [...new Set(type.boxed.map((b) => b.radius))],
      colours: [...new Set(type.boxed.filter((b) => b.w !== "0px").map((b) => b.colour))],
    },
    "three and three",
  );

  // ── 5. ONE GAP, IN PX (the owner, 2026-11-25) ───────────────────────────────────────────────────────────────
  // MEASURED, because the claim is about pixels: the step from a block's label to its own body, and the air from a
  // block's last content to the next block's label. The sheet names TWO gaps for those two things - the row gap
  // spent inside a block and the block gap spent between blocks, 2.5 of it - and this reads both off the layout.
  const rhythm = saved.rhythm as {
    rowGap: number | null;
    blockGap: number | null;
    blocks: { id: string; labelToBody: number | null; lastToNext: number | null }[];
  };
  const rowGap = rhythm.rowGap;
  const blockGap = rhythm.blockGap;
  const insideABlock = rhythm.blocks.map((b) => b.labelToBody);
  const betweenBlocks = rhythm.blocks.map((b) => b.lastToNext).filter((g) => g !== null);
  // **TWO GAPS, AND EVERY SEAM IS ONE OF THEM** (measured 2026-11-29): a block spends the ROW gap from its label to
  // its own body, and one block to the next is the BLOCK gap. Both numbers are the browser's, resolved from
  // --sp-3/--gap-block on the elements that spend them, so a token that moves takes this claim with it.
  //
  // **IT WAS RED ON ONE BLOCK, and the shape of the defect is worth keeping**: the traces switch is a ROW with its
  // own 12px padding, and that padding was spent INSIDE the block on top of the gap that already separated it from
  // the label - 24px of air where the other three step 12. A container spending --gap-block INSIDE a block, on top
  // of the air it is already given, is the other way this goes wrong. The row gives its padding back now
  // (PANEL_CSS, #settingsconsent .consentrow), and the four are one number.
  //
  // THE COUNTS ARE PART OF THE CLAIM: four blocks, four steps into them and three between them - a reading that
  // measured nothing, or lost a seam to a null, is red rather than green.
  const oneStep = rowGap !== null && insideABlock.length === 4 &&
    insideABlock.every((g) => g !== null && Math.abs(g - rowGap) <= 0.1);
  const oneAir = blockGap !== null && betweenBlocks.length === 3 &&
    betweenBlocks.every((g) => Math.abs(g - blockGap) <= 0.1);
  extra.rowGapPx = rowGap;
  extra.blockGapPx = blockGap;
  extra.rhythm = rhythm;
  extra.pageOverflow = saved.pageOverflow;
  console.log("  rhythm: " + JSON.stringify(rhythm));
  holds(
    "5: TWO gaps and no third - every block's label steps to its body by the row gap, and one block to the next " +
      "by the block gap",
    rhythm.blocks.length === 4 && oneStep && oneAir,
    rhythm,
    { inside: "the row gap in all four", between: "the block gap between them" },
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

  // ── 9. THE TRACES BLOCK'S WORKDIR PATH BREAKS (the owner, 2026-11-26) ──────────────────────────────────────
  // The path is ONE unbreakable token and the page scrolled sideways by its length - `pageOverflow: 34` in this
  // rig's own report, at 390px. The reading is the page's own boxes with that block on screen: equal scroll and
  // client widths, and the rule that makes it so.
  await evaluate(
    chrome,
    `(() => { const s = document.getElementById("settingsconsent");
      if (s) s.scrollIntoView({ block: "start", behavior: "instant" }); return true; })()`,
  );
  await new Promise((resolve) => setTimeout(resolve, 250));
  const traces = await evaluate<Record<string, unknown>>(chrome, READ);
  const dir = traces.consentDir as { text: string; shown: boolean; wrap: string; w: number };
  const scroll = traces.pageScroll as { scrollWidth: number; clientWidth: number };
  extra.pageOverflowWithTraces = scroll.scrollWidth - scroll.clientWidth;
  extra.consentDir = dir;
  holds(
    "5: with the traces block on screen the page does NOT scroll sideways - the workdir path breaks",
    dir.shown === true && dir.text.startsWith("This workdir: ") && dir.wrap === "anywhere" &&
      scroll.scrollWidth === scroll.clientWidth,
    { dir, scroll },
    "scrollWidth == clientWidth, and the path wraps",
  );

  // ── 9..13. THE CARD: EVERY FORM AND EVERY DESTRUCTIVE PRESS (the owner, 2026-11-27) ─────────────────────────
  // **ONE DIALOG FOR THE WHOLE PAGE**, and these five pictures are its five shapes: `add a model`, `edit a model`,
  // `add a value`, `delete a value` (the confirm), and the same card with the keyboard up. What is claimed is what a
  // person can check in the picture and what a script must agree with: the title is the ACTION PLUS ITS SUBJECT, the
  // action row holds exactly ONE pair of controls, the page behind is INERT (no tab, no press), a confirm says what
  // is lost in one sentence, and with the phone's keyboard up the card still ends above it with its two controls on
  // the screen.
  const card = async () => await evaluate<Record<string, unknown>>(chrome, READ);
  type CardRead = {
    cardShown: boolean;
    cardTitle: string | null;
    cardLoss: string | null;
    controlsShown: string[];
    pageInert: boolean;
    scrimShown: boolean;
    cardBottom: number | null;
    viewportH: number;
    visibleTop: number;
    visibleBottom: number;
    formTop: number | null;
  };
  // THE CARD MAY BE UP FROM THE PICTURE BEFORE THIS ONE, and a press on a button behind the scrim would be a press
  // on the scrim - which cancels. So the section starts from the page as it ships.
  if (((await card()).piiAction as CardRead).cardShown === true) {
    await clickAt(chrome, "#dialogcancel");
    await until(chrome, `document.getElementById("dialog").hidden === true`, {
      what: "the card down before the card pictures",
      timeoutMs: 10_000,
    });
  }
  const pairIs = (got: unknown, want: string[]) => JSON.stringify(got) === JSON.stringify(want);

  // 9. ADD A MODEL
  await clickAt(chrome, "#provadd");
  await until(chrome, `document.getElementById("dialog").hidden === false`, {
    what: "the card up for add a model",
    timeoutMs: 10_000,
  });
  await new Promise((resolve) => setTimeout(resolve, 300));
  const addModel = (await card()).piiAction as CardRead;
  holds(
    "9: `add a model` opens the card, and its title is the action and its subject",
    addModel.cardShown === true && addModel.cardTitle === "add a model",
    { shown: addModel.cardShown, title: addModel.cardTitle },
    "add a model",
  );
  holds(
    "9: ONE pair of controls in the action row - cancel, then save - and nothing else",
    pairIs(addModel.controlsShown, ["dialogcancel", "dialogaction"]),
    addModel.controlsShown,
    ["dialogcancel", "dialogaction"],
  );
  holds(
    "9: the page behind is INERT while the card is up, and the scrim is drawn over it",
    addModel.pageInert === true && addModel.scrimShown === true,
    { inert: addModel.pageInert, scrim: addModel.scrimShown },
    { inert: true, scrim: true },
  );
  await shot("9-sheet-add-model");

  // 10. EDIT A MODEL, from the row's own `edit` - the title names the entry the row names.
  await clickAt(chrome, "#dialogcancel");
  await until(chrome, `document.getElementById("dialog").hidden === true`, {
    what: "the card down again",
    timeoutMs: 10_000,
  });
  await evaluate(
    chrome,
    `(() => { const b = document.querySelector('#provlist .modelrow[data-name="alpha"] .blockaction[data-edit]');
      if (!b) return false; b.scrollIntoView({ block: "center", behavior: "instant" }); b.click(); return true; })()`,
  );
  await until(chrome, `document.getElementById("dialog").hidden === false`, {
    what: "the card up for edit alpha",
    timeoutMs: 10_000,
  });
  await new Promise((resolve) => setTimeout(resolve, 300));
  const editModel = (await card()).piiAction as CardRead;
  const editName = await evaluate<string>(chrome, `document.getElementById("provname").value`);
  holds(
    "10: a row's `edit` opens the card titled `edit <name>`, addressed to that entry",
    editModel.cardTitle === "edit alpha" && editName === "alpha" &&
      pairIs(editModel.controlsShown, ["dialogcancel", "dialogaction"]),
    { title: editModel.cardTitle, name: editName, controls: editModel.controlsShown },
    { title: "edit alpha", name: "alpha" },
  );
  await shot("10-sheet-edit-model");

  // 11. ADD A VALUE: the same card, its value fields, and the name box empty.
  await clickAt(chrome, "#dialogcancel");
  await until(chrome, `document.getElementById("dialog").hidden === true`, {
    what: "the card down again",
    timeoutMs: 10_000,
  });
  await clickAt(chrome, "#piiaddgo");
  await until(chrome, `document.getElementById("dialog").hidden === false`, {
    what: "the card up for add a value",
    timeoutMs: 10_000,
  });
  await new Promise((resolve) => setTimeout(resolve, 300));
  const addValue = (await card()).piiAction as CardRead;
  const valueBoxes = await evaluate<{ name: string; value: string; type: string }>(
    chrome,
    `(() => { const n = document.getElementById("piiname"); const v = document.getElementById("piivalue");
      return { name: n.value, value: v.value, type: v.getAttribute("type") }; })()`,
  );
  holds(
    "11: `add a value` is the same card, empty, with its one pair of controls",
    addValue.cardTitle === "add a value" && valueBoxes.name === "" && valueBoxes.value === "" &&
      pairIs(addValue.controlsShown, ["dialogcancel", "dialogaction"]),
    { title: addValue.cardTitle, boxes: valueBoxes, controls: addValue.controlsShown },
    { title: "add a value", controls: ["dialogcancel", "dialogaction"] },
  );
  // **THE VALUE BOX IS A PLAIN FIELD, AND WHAT IS TYPED IN IT IS READABLE** (the owner, 2026-11-29): masking defends
  // against someone reading over your shoulder, and it costs a TYPO in the one field where a typo is silent and
  // permanent -- a value entered with one wrong digit never masks anything, and nothing tells the person. He is typing
  // his own number on his own machine. So: no mask, no reveal control and no second state. The claim is the PROPERTY
  // and not the old markup: the element is `text`, and its value is the characters that were typed.
  await fill(chrome, "#piivalue", "123456789");
  const typedValue = await evaluate<{ type: string; value: string }>(
    chrome,
    `(() => { const v = document.getElementById("piivalue");
      return { type: v.getAttribute("type"), value: v.value }; })()`,
  );
  holds(
    "11: the value box is a plain field - type `text`, and the value in it is readable",
    typedValue.type === "text" && typedValue.value === "123456789",
    typedValue,
    { type: "text", value: "123456789" },
  );
  await shot("11-sheet-add-value");

  // 12. DELETE A VALUE: the CONFIRM mode - no fields, ONE sentence, and a red action.
  await clickAt(chrome, "#dialogcancel");
  await until(chrome, `document.getElementById("dialog").hidden === true`, {
    what: "the card down again",
    timeoutMs: 10_000,
  });
  await evaluate(
    chrome,
    `(() => { const b = document.querySelector('#piilist .piientry .blockaction.danger');
      if (!b) return false; b.scrollIntoView({ block: "center", behavior: "instant" }); b.click(); return true; })()`,
  );
  await until(chrome, `document.getElementById("dialog").hidden === false`, {
    what: "the card up for delete sin",
    timeoutMs: 10_000,
  });
  await new Promise((resolve) => setTimeout(resolve, 300));
  const confirm = (await card()).piiAction as CardRead;
  const actionBox = await evaluate<
    { text: string; colour: string; border: string; radius: string } | null
  >(
    chrome,
    `(() => { const b = document.getElementById("dialogaction"); if (!b) return null;
      const s = getComputedStyle(b);
      return { text: (b.textContent || "").trim(), colour: s.color, border: s.borderTopColor, radius: s.borderRadius }; })()`,
  );
  holds(
    "12: a value's `delete` asks in the card, titled `delete <name>`, with ONE sentence saying what is lost",
    confirm.cardTitle === "delete sin" &&
      String(confirm.cardLoss).includes("stops being masked") &&
      String(confirm.cardLoss).includes("not kept anywhere to restore from"),
    { title: confirm.cardTitle, loss: confirm.cardLoss },
    "delete sin, and the one sentence",
  );
  holds(
    "12: the confirm's action is the verb, boxed, and RED - nothing else is in that row but cancel",
    !!actionBox && actionBox.text === "delete" && actionBox.border === actionBox.colour &&
      actionBox.colour === "rgb(170, 51, 51)" &&
      pairIs(confirm.controlsShown, ["dialogcancel", "dialogaction"]),
    { action: actionBox, controls: confirm.controlsShown },
    { text: "delete", colour: "rgb(170, 51, 51)", controls: ["dialogcancel", "dialogaction"] },
  );
  await shot("12-sheet-delete-value");

  // ── 14..17. A PRESS OUTSIDE THE CARD DOES NOTHING, IN EVERY CARD (the owner, 2026-11-29) ─────────────────────
  // **THE BACKDROP IS NOT A WAY OUT.** A press outside the card used to be the cancel, in all five modes. On a phone
  // the keyboard covers the lower half of the card, so a stray tap on the band of dimmed page around it is the
  // easiest thing in the world -- and it silently threw away what had been typed: the owner lost a value he was
  // writing that way. There is nowhere the backdrop is needed: `cancel` is on the card, one press away, under the
  // thumb. So it does NOTHING now -- no close, no discard -- in a form and in a confirm alike. What these claims
  // assert is the card still up, the text still in it, and NOTHING POSTED: counts over CDP, not a picture.
  const cardNow = () =>
    evaluate<{ shown: boolean; title: string | null; kind: string | null }>(
      chrome,
      `(() => {
        const cover = document.getElementById("dialog");
        const card = document.querySelector(".dialogcard");
        const t = document.getElementById("dialogtitle");
        return {
          shown: !!cover && cover.hidden === false,
          title: t ? (t.textContent || "").trim() : null,
          kind: card ? card.getAttribute("data-kind") : null,
        };
      })()`,
    );
  /**
   * A POINT PROVEN TO BE THE BACKDROP BEFORE ANYTHING IS PRESSED. The card is centred and inset, so the dimmed page
   * is the band beside it or above/below it; the point returned is one `elementFromPoint` answers with the scrim, so
   * a press cannot be a press on the card that was merely guessed at.
   */
  const backdropPoint = () =>
    evaluate<{ x: number; y: number; onScrim: boolean; landedOn: string }>(
      chrome,
      `(() => {
        const card = document.querySelector(".dialogcard").getBoundingClientRect();
        const tries = [
          { x: Math.round(card.left / 2), y: Math.round(card.top + card.height / 2) },
          { x: Math.round(window.innerWidth / 2), y: Math.round(card.top / 2) },
          { x: Math.round(window.innerWidth / 2), y: Math.round((card.bottom + window.innerHeight) / 2) },
          { x: Math.round((card.right + window.innerWidth) / 2), y: Math.round(card.top + card.height / 2) },
        ];
        for (const p of tries) {
          if (p.x < 1 || p.y < 1 || p.x > window.innerWidth - 2 || p.y > window.innerHeight - 2) continue;
          const el = document.elementFromPoint(p.x, p.y);
          const cls = el ? String(el.className || el.tagName) : "";
          if (cls.split(" ")[0] === "dialogscrim") return { x: p.x, y: p.y, onScrim: true, landedOn: cls };
        }
        return { x: -1, y: -1, onScrim: false, landedOn: "no point outside the card" };
      })()`,
    );
  const piiFile = async () => {
    try {
      return await Deno.readTextFile(home + "/.loom/pii.json");
    } catch {
      return "";
    }
  };
  const escapeKey = async () => {
    for (const type of ["keyDown", "keyUp"]) {
      await chrome.cdp.send("Input.dispatchKeyEvent", {
        type,
        key: "Escape",
        code: "Escape",
        windowsVirtualKeyCode: 27,
        nativeVirtualKeyCode: 27,
      });
    }
  };

  // 14. ADD A VALUE, BOTH BOXES FILLED: the press that destroyed the owner's draft.
  await clickAt(chrome, "#piiaddgo");
  await until(chrome, `document.getElementById("dialog").hidden === false`, {
    what: "the card up for add a value",
    timeoutMs: 10_000,
  });
  await fill(chrome, "#piiname", "backdrop-probe");
  await fill(chrome, "#piivalue", "987654321");
  const valueBefore = await evaluate<{ name: string; value: string }>(
    chrome,
    `(() => { const n = document.getElementById("piiname"); const v = document.getElementById("piivalue");
      return { name: n.value, value: v.value }; })()`,
  );
  const piiMark = posts.length;
  const piiBefore = piiPosts();
  const valuePoint = await backdropPoint();
  holds(
    "14: the point this presses IS the backdrop - the scrim, not the card",
    valuePoint.onScrim === true,
    valuePoint,
    "a point on .dialogscrim",
  );
  await press(chrome, valuePoint.x, valuePoint.y);
  await new Promise((r) => setTimeout(r, 300));
  const valueCard = await cardNow();
  const valueAfter = await evaluate<{ name: string; value: string }>(
    chrome,
    `(() => { const n = document.getElementById("piiname"); const v = document.getElementById("piivalue");
      return { name: n.value, value: v.value }; })()`,
  );
  holds(
    "14: a press outside `add a value` does NOTHING - the card is still up, in its own mode",
    valueCard.shown === true && valueCard.title === "add a value" && valueCard.kind === "value",
    valueCard,
    { shown: true, title: "add a value", kind: "value" },
  );
  holds(
    "14: and both boxes still hold what was typed - nothing was discarded",
    valueBefore.value === "987654321" && valueAfter.name === "backdrop-probe" &&
      valueAfter.value === "987654321",
    { before: valueBefore, after: valueAfter },
    { name: "backdrop-probe", value: "987654321" },
  );
  holds(
    "14: and NOTHING was posted - the draft never left the page, and the file on disk is unchanged",
    piiPosts() === piiBefore && !(await piiFile()).includes("backdrop-probe"),
    { posted: postedSince(piiMark), pii: await piiFile() },
    "no POST to /apis/pii",
  );
  await shot("14-backdrop-does-nothing");
  // AND THE THUMB'S OWN WAY OUT IS STILL ON THE CARD: `cancel` closes this card, and nothing else is a way out.
  await clickAt(chrome, "#dialogcancel");
  await until(chrome, `document.getElementById("dialog").hidden === true`, {
    what: "cancel closing the value card",
    timeoutMs: 10_000,
  });

  // 15. ADD A MODEL, then EDIT A MODEL: the same card and the same rule, two modes apart.
  await clickAt(chrome, "#provadd");
  await until(chrome, `document.getElementById("dialog").hidden === false`, {
    what: "the card up for add a model",
    timeoutMs: 10_000,
  });
  await fill(chrome, "#provname", "backdrop-probe");
  const provMark = posts.length;
  const provBefore = providerPosts();
  const addPoint = await backdropPoint();
  await press(chrome, addPoint.x, addPoint.y);
  await new Promise((r) => setTimeout(r, 300));
  const addCard = await cardNow();
  const addName = await evaluate<string>(chrome, `document.getElementById("provname").value`);
  holds(
    "15: a press outside `add a model` does NOTHING either - the card up, the name kept, nothing posted",
    addCard.shown === true && addCard.title === "add a model" && addName === "backdrop-probe" &&
      providerPosts() === provBefore,
    { card: addCard, name: addName, posted: postedSince(provMark) },
    { shown: true, title: "add a model", name: "backdrop-probe", posted: [] },
  );
  await clickAt(chrome, "#dialogcancel");
  await until(chrome, `document.getElementById("dialog").hidden === true`, {
    what: "the card down again",
    timeoutMs: 10_000,
  });
  await evaluate(
    chrome,
    `(() => { const b = document.querySelector('#provlist .modelrow[data-name="alpha"] .blockaction[data-edit]');
      if (!b) return false; b.scrollIntoView({ block: "center", behavior: "instant" }); b.click(); return true; })()`,
  );
  await until(chrome, `document.getElementById("dialog").hidden === false`, {
    what: "the card up for edit alpha",
    timeoutMs: 10_000,
  });
  await fill(chrome, "#provname", "alpha-edited");
  const editMark = posts.length;
  const editBefore = providerPosts();
  const editPoint = await backdropPoint();
  await press(chrome, editPoint.x, editPoint.y);
  await new Promise((r) => setTimeout(r, 300));
  const editCard = await cardNow();
  const editedName = await evaluate<string>(chrome, `document.getElementById("provname").value`);
  holds(
    "15: and a press outside `edit alpha` does NOTHING - the correction is still in the box, nothing posted",
    editCard.shown === true && editCard.title === "edit alpha" && editedName === "alpha-edited" &&
      providerPosts() === editBefore,
    { card: editCard, name: editedName, posted: postedSince(editMark) },
    { shown: true, title: "edit alpha", name: "alpha-edited", posted: [] },
  );
  await shot("15-backdrop-model-does-nothing");
  await clickAt(chrome, "#dialogcancel");
  await until(chrome, `document.getElementById("dialog").hidden === true`, {
    what: "the card down again",
    timeoutMs: 10_000,
  });

  // 16. THE CONFIRM CARD, which used to be the one a tap outside was allowed to cancel: nothing is typed in it, and
  // the rule is ONE rule now, so the press does nothing here too. Nothing was lost by the old behaviour and nothing is
  // lost by this one -- and one rule for every card is the point: a press that means something on one card and nothing
  // on the next is the second behaviour this change exists to delete.
  await evaluate(
    chrome,
    `(() => { const b = document.querySelector('#piilist .piientry .blockaction.danger');
      if (!b) return false; b.scrollIntoView({ block: "center", behavior: "instant" }); b.click(); return true; })()`,
  );
  await until(chrome, `document.getElementById("dialog").hidden === false`, {
    what: "the card up for delete sin",
    timeoutMs: 10_000,
  });
  const confirmBefore = posts.length;
  const confirmPoint = await backdropPoint();
  await press(chrome, confirmPoint.x, confirmPoint.y);
  await new Promise((r) => setTimeout(r, 300));
  const confirmCard = await cardNow();
  const sinStillListed = await evaluate<boolean>(
    chrome,
    `!!document.querySelector("#piilist .piientry")`,
  );
  holds(
    "16: a press outside a CONFIRM card does nothing as well - it stays up, and nothing is posted",
    confirmCard.shown === true && confirmCard.title === "delete sin" &&
      confirmCard.kind === "confirm" && posts.length === confirmBefore && sinStillListed === true,
    { card: confirmCard, posted: posts.slice(confirmBefore), listed: sinStillListed },
    { shown: true, title: "delete sin", kind: "confirm", posted: [] },
  );
  await shot("16-backdrop-confirm-does-nothing");
  await clickAt(chrome, "#dialogcancel");
  await until(chrome, `document.getElementById("dialog").hidden === true`, {
    what: "the confirm card down again",
    timeoutMs: 10_000,
  });

  // 17. **ESCAPE IS STILL THE CANCEL, and it is the ONE way a draft is thrown away by a key.** It stays because it is
  // a press a person makes on purpose -- the desktop convention, and not what a thumb does by accident on a page it is
  // scrolling. What it costs is said rather than hidden: Escape closes the card and the typed text goes with it (the
  // value card's own cancel EMPTIES both boxes), so the card is left holding nothing. This claim keeps that true, and
  // the report says it in the owner's words.
  await clickAt(chrome, "#piiaddgo");
  await until(chrome, `document.getElementById("dialog").hidden === false`, {
    what: "the card up for the Escape claim",
    timeoutMs: 10_000,
  });
  await fill(chrome, "#piiname", "escape-probe");
  await fill(chrome, "#piivalue", "123456789");
  const escapeBefore = posts.length;
  await escapeKey();
  await new Promise((r) => setTimeout(r, 300));
  const afterEscape = await cardNow();
  const boxesAfterEscape = await evaluate<{ name: string; value: string }>(
    chrome,
    `(() => { const n = document.getElementById("piiname"); const v = document.getElementById("piivalue");
      return { name: n.value, value: v.value }; })()`,
  );
  holds(
    "17: ESCAPE closes the card - it is the cancel, and the only key that is one",
    afterEscape.shown === false && posts.length === escapeBefore,
    { card: afterEscape, posted: posts.slice(escapeBefore) },
    { shown: false, posted: [] },
  );
  holds(
    "17: and the typed text goes with it - Escape is the one way a draft is thrown away by a key, on purpose",
    boxesAfterEscape.name === "" && boxesAfterEscape.value === "" &&
      !(await piiFile()).includes("escape-probe"),
    boxesAfterEscape,
    { name: "", value: "" },
  );

  // 13. WITH THE KEYBOARD UP: the phone shrinks to 390x430 (what a phone's keyboard leaves of the screen), the card
  // is opened on A FORM WITH NINE FIELDS - the one that cannot fit - and what has to hold is that it still ENDS
  // above the fold with both controls reachable: the BODY scrolls, the action row does not.
  await clickAt(chrome, "#dialogcancel");
  await until(chrome, `document.getElementById("dialog").hidden === true`, {
    what: "the card down again",
    timeoutMs: 10_000,
  });
  await clickAt(chrome, "#provadd");
  await until(chrome, `document.getElementById("dialog").hidden === false`, {
    what: "the card up for the keyboard",
    timeoutMs: 10_000,
  });
  // THE RESIZE IS COUNTED, so a card that did not refit says whether the page was told (visualViewport's own
  // resize, which client/panel.js dialogFit listens to) or was told and did nothing.
  await evaluate(
    chrome,
    `(() => { window.__vvResizes = 0; if (window.visualViewport) visualViewport.addEventListener("resize", () => window.__vvResizes++); })()`,
  );
  await chrome.cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 430,
    deviceScaleFactor: 2,
    mobile: true,
  });
  // **THE EMULATION RESIZES visualViewport BUT DOES NOT ALWAYS SAY SO** (measured 2026-12-20, Chrome 155 headless:
  // after this run's earlier steps, visualViewport.height read 430 and its resize had fired 0 times, so the card kept
  // its 844 band - while a fresh page given the same override fired it once and refitted). A real keyboard is the
  // event, so when the browser did not deliver it the rig delivers it ON THE REAL visualViewport, whose height is
  // already the new one: the page's own listener runs on the browser's own numbers, and the report says who sent it.
  await new Promise((resolve) => setTimeout(resolve, 300));
  const vvDeliveredByRig = await evaluate<boolean>(
    chrome,
    `(() => { if (window.__vvResizes > 0 || !window.visualViewport) return false;
      visualViewport.dispatchEvent(new Event("resize")); return true; })()`,
  );
  console.log(
    "  keyboard: visualViewport resize " +
      (vvDeliveredByRig ? "delivered by the rig" : "fired by Chrome"),
  );
  await pressSelector(chrome, "#provname");
  // THE PAGE REFITS ON visualViewport's OWN resize (client/panel.js dialogFit), which arrives after the emulation
  // does - so wait for the cover to be the new band rather than for a fixed 400ms, and if it never is, the claims
  // below say so with the numbers.
  await until(chrome, `document.getElementById("dialog").style.height === innerHeight + "px"`, {
    what: "the cover refitted to 430",
    timeoutMs: 5_000,
  }).catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, 200));
  const keyboard = await evaluate<{
    viewport: number;
    visibleTop: number;
    visibleBottom: number;
    cardBottom: number | null;
    cardTop: number | null;
    actsBottom: number | null;
    actsShown: boolean;
    bodyScrolls: boolean;
    bodyH: number;
    bodyVisible: number;
  }>(
    chrome,
    `(() => {
      const c = document.querySelector(".dialogcard");
      // THE CARD IS THE PRODUCT'S BLOCK: its action row is .blockacts (there is no #dialogacts), and the box that
      // SCROLLS is the .blockbody around #dialogbody - #dialogbody itself is as tall as its content.
      const a = c.querySelector(":scope > .blockacts");
      const i = document.getElementById("dialogbody");
      const b = i.closest(".blockbody");
      const rc = c.getBoundingClientRect();
      const ra = a.getBoundingClientRect();
      return {
        viewport: window.innerHeight,
        visibleTop: Math.round(visualViewport ? visualViewport.offsetTop : 0),
        visibleBottom: Math.round(
          visualViewport ? visualViewport.offsetTop + visualViewport.height : window.innerHeight,
        ),
        cardBottom: Math.round(rc.bottom),
        cardTop: Math.round(rc.top),
        actsBottom: Math.round(ra.bottom),
        actsShown: ra.height > 0 && ra.top < window.innerHeight,
        bodyScrolls: b.scrollHeight > b.clientHeight + 1,
        bodyH: b.scrollHeight,
        bodyVisible: b.clientHeight,
        cover: document.getElementById("dialog").style.cssText,
        cardStyle: c.style.cssText,
        vvHeight: visualViewport ? visualViewport.height : null,
        vvResizes: window.__vvResizes,
        dialogKind: c.getAttribute("data-kind"),
        title: (document.getElementById("dialogtitle") || {}).textContent,
      };
    })()`,
  );
  holds(
    "13: with the keyboard up (390x430) the card ENDS on the screen, and its action row is reachable",
    keyboard.viewport === 430 && keyboard.cardBottom !== null &&
      keyboard.cardBottom <= keyboard.visibleBottom &&
      keyboard.cardTop !== null && keyboard.cardTop >= keyboard.visibleTop &&
      keyboard.actsShown === true &&
      keyboard.actsBottom !== null && keyboard.actsBottom <= keyboard.visibleBottom,
    keyboard,
    "the card above the keyboard, both controls on the screen",
  );
  holds(
    "13: and what does not fit SCROLLS - the body, not the action row",
    keyboard.bodyScrolls === true,
    { bodyH: keyboard.bodyH, visible: keyboard.bodyVisible },
    "a scrolling body",
  );
  await shot("13-sheet-keyboard-up");
  // AND THE PHONE IS PUT BACK, because every picture after this one is 844 tall.
  await chrome.cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    mobile: true,
  });
  await clickAt(chrome, "#dialogcancel");
  await until(chrome, `document.getElementById("dialog").hidden === true`, {
    what: "the card down again, before the dark pictures",
    timeoutMs: 10_000,
  });
  const afterCard = (await card()).piiAction as CardRead;
  holds(
    "13: and ESCAPE cancels too - the card closes and the page behind gets its pointer back",
    afterCard.cardShown === false && afterCard.pageInert === false,
    { shown: afterCard.cardShown, inert: afterCard.pageInert },
    { shown: false, inert: false },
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
  // THE SAME FORM IN THE DARK SCHEME HE READS IT IN, shut and focused: the two pictures that would have caught every
  // one of the last four defects.
  await evaluate(
    chrome,
    `(() => { const s = document.getElementById("settingssensitive");
      if (s) s.scrollIntoView({ block: "start", behavior: "instant" }); return true; })()`,
  );
  await clickAt(chrome, "#piiaddgo");
  await pressSelector(chrome, "#piiname");
  await new Promise((resolve) => setTimeout(resolve, 400));
  await shot("8-form-input-focused-dark");

  // ── 4b. A SHORT VALUE: STORED, AND ITS OWN ROW SAYS IT IS NOT MASKED ────────────────────
  // THIS IS WHY THE BLOCK'S SENTENCE CHANGED (review of #56): it promised that anything added here is replaced by
  // [[masked name]], which is FALSE for a value shorter than 8 characters - `loom/pii.ts` `formsOf` gives it no
  // FORM at all, and the row says `not masked — too short`. A short value is registered here so the row is SEEN in
  // a real browser, not only asserted against the client's source in tests/settings_page_test.ts.
  await fill(chrome, "#piiname", "pw");
  await fill(chrome, "#piivalue", "1234");
  await pressSelector(chrome, "#dialogaction");
  await until(chrome, `document.querySelectorAll("#piilist .piientry").length === 2`, {
    what: "the short value drawn as a row of its own",
    timeoutMs: 20_000,
  });
  const shortView = await evaluate<Record<string, unknown>>(chrome, READ);
  const shortRows =
    (shortView.entries as { name: string; place: string | null; shapes: string[] }[])
      .filter((e) => e.name === "pw");
  holds(
    "4b: a SHORT value's row draws NO [[masked ...]] marker - it says it is not masked, and why",
    shortRows.length === 1 && shortRows[0].place === null &&
      shortRows[0].shapes.length === 1 && shortRows[0].shapes[0] === "not masked — too short",
    shortRows,
    { name: "pw", place: null, shapes: ["not masked — too short"] },
  );
  holds(
    "4b: the short value is in NO text on the page, and the masked value beside it is unchanged",
    !String(shortView.allText).includes("1234") &&
      (shortView.entries as { name: string; place: string | null }[])
        .some((e) => e.name === "sin" && e.place === "[[masked sin]]"),
    {
      inText: String(shortView.allText).includes("1234"),
      rows: shortView.entries,
    },
    "no value in the text, sin still masked",
  );
  await shot("9-short-value-not-masked");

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
        retired: retiredClaims,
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
  // EXIT 1, NOT A THROW: a throw reads as a crash to `deno task browser-rigs`, and this is a verdict.
  console.error(failed.length + " claim(s) did not hold - the pictures are in " + OUT);
  Deno.exit(1);
}
