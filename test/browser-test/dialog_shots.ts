#!/usr/bin/env -S deno run -A
// rig: local
/**
 * THE ONE CARD, IN A REAL BROWSER, AT TWO PHONE HEIGHTS AND WITH THE KEYBOARD UP (the owner, 2026-11-28).
 *
 * WHAT THIS CLOSES. There were THREE dialogs, hand-built one at a time: the session's rename card, the session's
 * model picker, and the settings page's SHEET - and the last was pinned to the bottom of the page's own scroll box,
 * so a phone's keyboard pushed it, and the two controls on it, below what the person could see. He photographed the
 * pair side by side. There is ONE card now (`client/panel.js` `dialogBuild`), and every dialog is it.
 *
 * THE PICTURES, at 390x844 and again at 390x430, in `test/browser-test/evidence-dialog/`:
 *
 *   1-rename / 6-rename-430                  a session's name, from the drawer's row menu
 *   2-add-model / 7-add-model-430            the model form, EMPTY, from `add a model`
 *   3-edit-model / 8-edit-model-430          the same form from a row's `edit`, filled from that entry
 *   4-add-value / 9-add-value-430            the sensitive value form
 *   5-delete-value / 10-delete-value-430     the CONFIRM: one sentence, and the action boxed and red
 *   11-session-model                         the drawer's session model picker: the same card, a list for a body
 *   12-keyboard-up                           390x844 LAYOUT with `visualViewport` overridden to 430 tall: the card
 *                                            fully visible, its body scrolling, its two controls on the screen
 *
 * WHAT EVERY PICTURE IS CHECKED FOR, in the page rather than by eye:
 *
 *   ONE SHAPE     the title above the body, the body above the action row, and EXACTLY TWO controls in that row -
 *                 `cancel` first, then the action - in every one of the twelve cards.
 *   IN VIEW       the card's whole box inside the VISIBLE band (`visualViewport`), which is the layout viewport only
 *                 when no keyboard is up.
 *   CENTRED       when the card is shorter than the band, its centre is the band's: the survivor's shape, and what
 *                 the bottom-anchored sheet could not do.
 *   THE PAGE      the page behind does not scroll under a wheel, and closing gives it back at the offset it had.
 *
 * WHAT IS REAL: `Registry` + `serveRegistry` (the two `loombot/main.ts` mounts), the DOCUMENT AND BUNDLE loombot
 * actually serves, a real config with two entries, a real session through `POST /apis/sessions`, a real
 * `POST /apis/pii` for the value the confirm deletes, a SCRATCH HOME, and Chrome over CDP.
 *
 * HOW IT IS RUN: `deno run -A test/browser-test/dialog_shots.ts` from the tree root, about a minute. It needs a REAL
 * CHROME (`CHROME=/path` overrides) and no port.
 */
import {
  type Chrome,
  evaluate,
  launchChrome,
  navigate,
  screenshot,
  setCookie,
  until,
} from "./lib/cdp.ts";
import { evidence, judged } from "./lib/rig.ts";
import { AUTH, sessionCookie } from "../../tests/authed.ts";
import { join } from "@std/path";
import { Registry } from "../../loombot/registry.ts";
import { parseLoombotArgv, serveRegistry, sessionOptionsFor } from "../../loombot/serve.ts";
import { writeConfig } from "../../loom/providers/config.ts";

const OUT = (await evidence("dialog")) + "/";
await Deno.mkdir(OUT, { recursive: true });

const claims: { ok: boolean; claim: string; saw?: unknown; want?: unknown }[] = [];
function holds(claim: string, ok: boolean, saw?: unknown, want?: unknown): void {
  claims.push({ ok, claim, saw, want });
  console.log(
    (ok ? "  ok    " : "  FAILED: ") + claim +
      (ok ? "" : " -- saw " + JSON.stringify(saw) + ", want " + JSON.stringify(want)),
  );
}

// ── THE MACHINE ─────────────────────────────────────────────────────────────────────────────────────────────
const home = await Deno.makeTempDir({ prefix: "dialog-shots-home-" });
// THE PROVIDER IS SCRIPTED (the model picker rig's own trick): a session's turn finishes at once, and nothing here
// depends on a model being reachable. The answers live on a SHORT path, because a scripted model id IS a path and a
// long temp path turns every candidate row into three wrapped lines.
const answers = await Deno.makeTempDir({ prefix: "dlg-" });
const answerOne = join(answers, "a.json");
const answerTwo = join(answers, "b.json");
await Deno.writeTextFile(answerOne, JSON.stringify([{ final: "One." }, { final: "One." }]));
await Deno.writeTextFile(answerTwo, JSON.stringify([{ final: "Two." }, { final: "Two." }]));
writeConfig(
  {
    default: "alpha",
    providers: {
      alpha: { protocol: "scripted", model: answerOne },
      beta: { protocol: "scripted", model: answerTwo },
    },
  },
  { home },
);

const parsed = parseLoombotArgv([]);
if (parsed.kind !== "ok") throw new Error("argv: " + JSON.stringify(parsed));
const reg = new Registry({
  home,
  workdir: home,
  sessionOptions: sessionOptionsFor(parsed.args.agent, { home }),
});
const server = serveRegistry(reg, 0, { ...AUTH, scope: home, home });
const base = "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port;
const cookie = await sessionCookie(home);
const auth = { cookie, "content-type": "application/json" };

async function post(path: string, body: unknown): Promise<Record<string, unknown>> {
  const res = await fetch(base + path, {
    method: "POST",
    headers: auth,
    body: JSON.stringify(body),
  });
  return await res.json().catch(() => ({})) as Record<string, unknown>;
}

// ONE SESSION, because a rename needs a row.
const made = await post("/apis/sessions", { text: "rename me" });
const sessionId = String(made.id ?? "");
if (!sessionId) throw new Error("no session: " + JSON.stringify(made));
// AND ONE REGISTERED VALUE, because the confirm that deletes one has to have one to delete. It goes through the
// page's own route, so the shapes the row draws are the server's.
const added = await post("/apis/pii", { what: "add", name: "sin", value: "123456789" });
if (added.ok !== true) throw new Error("no value: " + JSON.stringify(added));

// ── THE PAGE'S OWN READINGS, all in one evaluate so nothing moves between them ──────────────────────────────
const READ = `(() => {
  const box = (e) => { if (!e) return null; const r = e.getBoundingClientRect();
    return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height),
      bottom: Math.round(r.bottom), right: Math.round(r.right) }; };
  const seen = (e) => !!e && e.getClientRects().length > 0;
  // THE CARD IS THE PRODUCT'S BLOCK (client/card.js, 2026-12-05): #dialog is the cover, .dialogcard the block,
  // and its parts are the block's - .blockmain holds .blockhead (the title, #dialogtitle inside .name) and
  // .blockbody, which is the box that SCROLLS (shared/panel.css) and holds the caller's #dialogbody; the two
  // controls are the block's own .blockacts, a direct child of the card. There is no #dialogacts any more: the
  // card hands Block a fragment, so the row is the block's, and reading the old id is reading nothing.
  const cover = document.getElementById("dialog");
  const card = cover ? cover.querySelector(".dialogcard") : null;
  const inner = document.getElementById("dialogbody");
  const body = inner && inner.parentElement && inner.parentElement.classList.contains("blockbody") ? inner.parentElement : null;
  const acts = card ? card.querySelector(":scope > .blockacts") : null;
  const title = document.getElementById("dialogtitle");
  const no = document.getElementById("dialogcancel");
  const go = document.getElementById("dialogaction");
  const page = document.getElementById("settingspage");
  const vv = window.visualViewport;
  const top = vv ? Math.round(vv.offsetTop) : 0;
  const height = vv ? Math.round(vv.height) : window.innerHeight;
  return {
    shown: !!cover && cover.hidden === false && seen(cover),
    kind: card ? card.getAttribute("data-kind") : null,
    title: title ? (title.textContent || "").trim() : null,
    titleBox: box(title), bodyBox: box(body), actsBox: box(acts), cardBox: box(card),
    // WHAT IS IN THE ROW, read from the row itself rather than from the two ids, so a third control is seen.
    rowControls: acts ? [...acts.querySelectorAll("button")].map((b) => b.id) : [],
    // AND THE CALLER'S BODY IS INSIDE THE BOX THAT SCROLLS, which is what makes the scroll readings below its own.
    bodyHoldsContent: !!body && !!inner && body.contains(inner),
    // WHAT THE BODY HOLDS, measured on its own, and the cover's padding: a card at its natural height has a body
    // as tall as this plus its own padding, and a capped card is the band minus twice the cover's padding.
    innerBox: box(inner),
    bodyPad: body ? parseFloat(getComputedStyle(body).paddingTop) + parseFloat(getComputedStyle(body).paddingBottom) : 0,
    coverPad: cover ? parseFloat(getComputedStyle(cover).paddingTop) : 0,
    controls: [no, go].map((b) => b && { id: b.id, text: (b.textContent || "").trim(),
      cls: b.className, seen: seen(b), box: box(b) }),
    bodyScrolls: body ? body.scrollHeight > body.clientHeight + 1 : false,
    bodyScrollHeight: body ? body.scrollHeight : 0,
    bodyClientHeight: body ? body.clientHeight : 0,
    viewport: { w: window.innerWidth, h: window.innerHeight },
    visible: { top, bottom: top + height },
    pageScrollTop: page ? Math.round(page.scrollTop) : null,
    pageOverflowY: page ? getComputedStyle(page).overflowY : null,
    cardText: card ? (card.innerText || "").replace(/\\s+/g, " ").trim() : "",
  };
})()`;

/**
 * **THE VERIFY ACTION, MEASURED WHERE IT IS** (2026-11-28). `verify` is not a submit, so it is NOT in the action row:
 * it is a small text action above the fields, and it is visible whenever the model form is (the rule is written at
 * shared/settings_view.ts `#provverify`). So "is it there" cannot be answered from the markup - the element is in
 * the served bytes either way - and it cannot be answered by eye from a picture of the card either, because a
 * control that is in the DOM and painted 40px BELOW the card's box is in none of the pictures and is exactly what
 * the owner reported as missing. This reads all four: the element, its computed display/visibility, the `hidden`
 * flags it inherits from its two containers, and its rect against the CARD's.
 */
const VERIFY = `(() => {
  const box = (e) => { if (!e) return null; const r = e.getBoundingClientRect();
    return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height),
      bottom: Math.round(r.bottom), right: Math.round(r.right) }; };
  const seen = (e) => !!e && e.getClientRects().length > 0;
  const el = document.getElementById("provverify");
  const wrap = el ? el.parentElement : null;
  const form = document.getElementById("provform");
  // THE CARD IS THE PRODUCT'S BLOCK (client/card.js, 2026-12-05): #dialog is the cover, .dialogcard the block,
  // and its parts are the block's - .blockmain holds .blockhead (the title, #dialogtitle inside .name) and
  // .blockbody, which is the box that SCROLLS (shared/panel.css) and holds the caller's #dialogbody; the two
  // controls are the block's own .blockacts, a direct child of the card. There is no #dialogacts any more: the
  // card hands Block a fragment, so the row is the block's, and reading the old id is reading nothing.
  const cover = document.getElementById("dialog");
  const card = cover ? cover.querySelector(".dialogcard") : null;
  const inner = document.getElementById("dialogbody");
  const body = inner && inner.parentElement && inner.parentElement.classList.contains("blockbody") ? inner.parentElement : null;
  const acts = card ? card.querySelector(":scope > .blockacts") : null;
  // THE LAST FIELD, which verify has to be UNDER: the last .fieldrow the page is actually drawing (a bedrock note
  // can be the group's last element, and it is hidden unless that protocol is chosen).
  const rows = [...document.querySelectorAll("#provform .fieldrow")].filter(seen);
  const lastField = rows.length ? rows[rows.length - 1] : null;
  const cs = el ? getComputedStyle(el) : null;
  const wcs = wrap ? getComputedStyle(wrap) : null;
  // THE PAGE'S OTHER TEXT ACTIONS, for comparison: verify is meant to be THEIR drawing, so its radius is compared
  // with a row action's rather than with a number someone typed here.
  // A row's action is the Block's .blockaction (client/block.js); .modelact was the model row's own class before it.
  const peer = document.querySelector("#provlist .blockaction");
  const pcs = peer ? getComputedStyle(peer) : null;
  const vv = window.visualViewport;
  const top = vv ? Math.round(vv.offsetTop) : 0;
  const height = vv ? Math.round(vv.height) : window.innerHeight;
  return {
    present: !!el,
    label: el ? (el.textContent || "").trim() : null,
    seen: seen(el),
    rects: el ? el.getClientRects().length : 0,
    display: cs ? cs.display : null,
    visibility: cs ? cs.visibility : null,
    opacity: cs ? cs.opacity : null,
    hidden: el ? el.hidden : null,
    wrapDisplay: wcs ? wcs.display : null,
    wrapHidden: wrap ? !!wrap.hidden : null,
    formHidden: form ? form.hidden : null,
    inCard: !!el && !!card && card.contains(el),
    box: box(el), wrapBox: box(wrap), cardBox: box(card), bodyBox: box(body),
    lastFieldBox: box(lastField), actsBox: box(acts),
    // TEXT, NOT A BOX: the button's own chrome, read rather than eyeballed.
    chrome: cs
      ? {
        border: [cs.borderTopWidth, cs.borderRightWidth, cs.borderBottomWidth, cs.borderLeftWidth],
        borderStyle: [cs.borderTopStyle, cs.borderRightStyle, cs.borderBottomStyle, cs.borderLeftStyle],
        background: cs.backgroundColor,
        shadow: cs.boxShadow,
        radius: cs.borderRadius,
        radiusPeer: pcs ? pcs.borderRadius : null,
        backgroundPeer: pcs ? pcs.backgroundColor : null,
        size: cs.fontSize,
      }
      : null,
    // AND THE COMMIT ROW IS STILL TWO: a non-commit action turned into a third control there is the defect.
    actsControls: acts ? [...acts.querySelectorAll("button")].map((b) => b.id) : [],
    bodyScrollTop: body ? Math.round(body.scrollTop) : null,
    bodyScrolls: body ? body.scrollHeight > body.clientHeight + 1 : false,
    visible: { top, bottom: top + height },
  };
})()`;

interface VerifyRead {
  present: boolean;
  label: string | null;
  seen: boolean;
  rects: number;
  display: string | null;
  visibility: string | null;
  opacity: string | null;
  hidden: boolean | null;
  wrapDisplay: string | null;
  wrapHidden: boolean | null;
  formHidden: boolean | null;
  inCard: boolean;
  box: Rect | null;
  wrapBox: Rect | null;
  cardBox: Rect | null;
  bodyBox: Rect | null;
  lastFieldBox: Rect | null;
  actsBox: Rect | null;
  chrome: {
    border: string[];
    borderStyle: string[];
    background: string;
    shadow: string;
    radius: string;
    radiusPeer: string | null;
    backgroundPeer: string | null;
    size: string;
  } | null;
  actsControls: string[];
  /** Set by the claim, not by the page: the body had to be scrolled to the end to reach the button at this height. */
  scrolledFor?: boolean;
  bodyScrollTop: number | null;
  bodyScrolls: boolean;
  visible: { top: number; bottom: number };
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
  bottom: number;
  right: number;
}
interface CardRead {
  shown: boolean;
  kind: string | null;
  title: string | null;
  titleBox: { y: number; h: number; bottom: number } | null;
  bodyBox: { y: number; h: number; bottom: number } | null;
  actsBox: { y: number; h: number; bottom: number } | null;
  cardBox: { x: number; y: number; w: number; h: number; bottom: number; right: number } | null;
  controls: (
    | {
      id: string;
      text: string;
      cls: string;
      seen: boolean;
      box: { x: number; y: number } | null;
    }
    | null
  )[];
  rowControls: string[];
  bodyHoldsContent: boolean;
  innerBox: Rect | null;
  bodyPad: number;
  coverPad: number;
  bodyScrolls: boolean;
  bodyScrollHeight: number;
  bodyClientHeight: number;
  viewport: { w: number; h: number };
  visible: { top: number; bottom: number };
  pageScrollTop: number | null;
  pageOverflowY: string | null;
  cardText: string;
}

const shots: Record<string, string> = {};
const verifyReadings: Record<string, VerifyRead> = {};
const readings: Record<string, CardRead> = {};

const chrome: Chrome = await launchChrome({ width: 1280, height: 900 });
const [cookieName, cookieValue] = cookie.split("=");
await setCookie(chrome, {
  name: cookieName,
  value: cookieValue,
  domain: "127.0.0.1",
  path: "/",
  secure: false,
});

/**
 * **THE KEYBOARD, AS A PHONE REPORTS IT.** A soft keyboard shrinks `visualViewport` and NOT the layout viewport, so
 * no CDP viewport emulation can produce it: the only honest way to override it is to put a `visualViewport` of the
 * rig's own in front of the page before its script runs. `__vv(h, top)` sets the band and fires the two events the
 * page listens for, which is what a keyboard opening does.
 */
await chrome.cdp.send("Page.addScriptToEvaluateOnNewDocument", {
  source: `(() => {
    const listeners = { resize: [], scroll: [] };
    const fake = {
      get width() { return window.innerWidth; },
      get height() { return typeof window.__vvH === "number" ? window.__vvH : window.innerHeight; },
      get offsetTop() { return typeof window.__vvTop === "number" ? window.__vvTop : 0; },
      get offsetLeft() { return 0; },
      get pageTop() { return 0; },
      get pageLeft() { return 0; },
      get scale() { return 1; },
      addEventListener(t, fn) { (listeners[t] || (listeners[t] = [])).push(fn); },
      removeEventListener(t, fn) {
        const a = listeners[t] || [];
        const i = a.indexOf(fn);
        if (i >= 0) a.splice(i, 1);
      },
      dispatchEvent() { return true; },
    };
    Object.defineProperty(window, "visualViewport", { configurable: true, get: () => fake });
    window.__vv = (h, top) => {
      window.__vvH = h;
      window.__vvTop = top;
      for (const t of Object.keys(listeners)) {
        for (const fn of listeners[t]) {
          try { fn({ type: t }); } catch (_e) { /* a listener that throws is not this rig's */ }
        }
      }
    };
  })();`,
});

async function shot(name: string): Promise<void> {
  const path = OUT + name + ".png";
  const bytes = await screenshot(chrome, path);
  shots[name] = path + " (" + bytes + " bytes)";
  console.log("  shot  " + name + "  " + bytes + " bytes");
}

/** A PRESS ON THE ELEMENT, not on a point: this page scrolls, and a point is something else's to be under. */
async function press(sel: string): Promise<void> {
  const ok = await evaluate<boolean>(
    chrome,
    `(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false;
      el.scrollIntoView({ block: "center", behavior: "instant" }); el.click(); return true; })()`,
  );
  if (!ok) throw new Error("no element for " + sel);
}

/** A PRESS ON A WORD, inside a container: the row menu's verbs are text. */
async function pressWord(inside: string, word: string): Promise<void> {
  const ok = await evaluate<boolean>(
    chrome,
    `(() => {
      const root = document.querySelector(${JSON.stringify(inside)});
      if (!root) return false;
      const hit = [...root.querySelectorAll("button")].find((b) =>
        (b.textContent || "").trim() === ${JSON.stringify(word)});
      if (!hit) return false;
      hit.click();
      return true;
    })()`,
  );
  if (!ok) throw new Error("no " + word + " inside " + inside);
}

const card = () => evaluate<CardRead>(chrome, READ);

/**
 * **THE CLAIM THE MODEL FORM OWES: `verify` IS ON IT, AT THE END OF ITS FIELDS.** In model mode - add AND edit - the
 * action is drawn inside the card, UNDER the last field and ABOVE the card's action row, as plain text, and the row
 * beside it is still exactly `cancel` then `save`.
 *
 * ALL FIVE ARE ONE CLAIM ABOUT ONE MISTAKE (the owner, 2026-11-28). He reported `verify` MISSING on the deployed
 * page while it was in the DOM, `display:flex`, inside the card and 51x44 at y=98: what was wrong was that it sat
 * ABOVE the fields, where the first words under a card titled "edit alpha" are read as its header. So "is it there"
 * is not a question about the DOM, and it is not a question a picture of the card TOP answers either - the placement
 * is what the claim has to hold, whatever a screenshot happened to be looking at.
 */
async function verifyOnTheModelForm(name: string, where: string): Promise<VerifyRead> {
  let v = await evaluate<VerifyRead>(chrome, VERIFY);
  // AT THE END OF THE FIELDS IT CAN BE BELOW THE FOLD on a short phone, and a person scrolls the BODY to reach it:
  // that scroll is brought about here, once, and the reading below is the state it leaves. At 390x844 the form
  // fits, so nothing moves and `scrolledFor` says so.
  const needs = !v.seen || !v.box || v.box.y < v.visible.top - 1 ||
    v.box.bottom > v.visible.bottom + 1;
  if (needs) {
    await evaluate(
      chrome,
      `(() => { const i = document.getElementById("dialogbody"); const b = i ? i.closest(".blockbody") : null;
        if (b) b.scrollTop = b.scrollHeight; return true; })()`,
    );
    await new Promise((r) => setTimeout(r, 200));
    v = await evaluate<VerifyRead>(chrome, VERIFY);
  }
  verifyReadings[name] = { ...v, scrolledFor: needs };
  const b = v.box;
  const cb = v.cardBox;
  const lf = v.lastFieldBox;
  const ab = v.actsBox;
  holds(
    name + ": verify is a drawn action, inside the card",
    v.present && v.seen === true && v.display !== "none" && v.visibility !== "hidden" &&
      v.opacity !== "0" && v.hidden !== true && v.wrapHidden !== true && v.formHidden !== true &&
      v.inCard === true && !!b && b.w > 0 && b.h > 0,
    v,
    "a visible verify button inside the card",
  );
  holds(
    name + ": verify is UNDER the last field and ABOVE the action row (" + where + ")",
    !!b && !!lf && !!ab && b.y >= lf.bottom - 1 && b.bottom <= ab.y + 1,
    { button: b, lastField: lf, acts: ab },
    "the last field, then verify, then the action row",
  );
  // TEXT, NOT A BOX: no border, no fill, no shadow - and the SAME DRAWING as the page's row actions, which is what a
  // radius is compared with. A 4px radius with no fill and no border draws nothing, and asserting "0px" here would be
  // asserting a number the page never said; the row actions carry the same inherited value, so the pair is the claim.
  holds(
    name + ": verify is the form's plain text action, drawn like every row action on the page",
    !!v.chrome && v.chrome.border.every((w) => w === "0px") &&
      v.chrome.borderStyle.every((s) => s === "none") &&
      (v.chrome.background === "rgba(0, 0, 0, 0)" || v.chrome.background === "transparent") &&
      v.chrome.shadow === "none" &&
      (v.chrome.radiusPeer === null || v.chrome.radius === v.chrome.radiusPeer),
    v.chrome,
    "no border, no fill, no shadow, a row action's own radius",
  );
  holds(
    name + ": the commit row beside it is STILL exactly cancel, then save",
    v.actsControls.length === 2 && v.actsControls[0] === "dialogcancel" &&
      v.actsControls[1] === "dialogaction",
    v.actsControls,
    ["dialogcancel", "dialogaction"],
  );
  holds(
    name + ": verify and the row below it are inside the card, in what the person can see",
    !!b && !!cb && b.y >= cb.y - 1 && b.bottom <= cb.bottom + 1 && !!ab &&
      ab.bottom <= cb.bottom + 1 && b.y >= v.visible.top - 1 && b.bottom <= v.visible.bottom + 1,
    { button: b, card: cb, acts: ab, visible: v.visible, bodyScrollTop: v.bodyScrollTop },
    "inside the card and inside the visible band",
  );
  return v;
}

/**
 * THE CLAIMS ONE CARD HAS TO SATISFY, whatever it is asking -- and they are the SAME claims at 844 and at 430,
 * because the shape is the same card (the owner's whole point).
 */
async function shape(name: string, kind: string, where: string): Promise<CardRead> {
  const c = await card();
  readings[name] = c;
  holds(name + ": the card is up, as " + kind, c.shown === true && c.kind === kind, {
    shown: c.shown,
    kind: c.kind,
  }, { shown: true, kind });
  // THE PARTS ARE THERE AT ALL: a part this rig cannot find is a FAILED claim with what it saw, not a TypeError in
  // the next line (the way this rig went red for a week after the card became a block, 2026-12-05).
  const t = c.titleBox;
  const b = c.bodyBox;
  const a = c.actsBox;
  const cb = c.cardBox;
  holds(
    name +
      ": the card's four parts are found - title, scrolling body (holding #dialogbody), action row, card",
    !!t && !!b && !!a && !!cb && c.bodyHoldsContent === true,
    { title: t, body: b, acts: a, card: cb, bodyHoldsContent: c.bodyHoldsContent },
    "#dialogtitle, .blockbody > #dialogbody, .dialogcard > .blockacts, .dialogcard",
  );
  if (!t || !b || !a || !cb) return c;
  // ONE COLUMN: the title, then the body, then the action row, and the row is the card's last thing.
  holds(
    name + ": title, then body, then the action row, inside the card",
    t.y >= cb.y && b.y >= t.bottom - 1 && a.y >= b.bottom - 1 && a.bottom <= cb.bottom + 1,
    { title: t, body: b, acts: a, card: cb },
    "one column, in that order",
  );
  // EXACTLY TWO CONTROLS, cancel FIRST: the same pair in every mode, and nothing else in that row.
  const ids = (c.controls || []).map((x) => x && x.id);
  const texts = (c.controls || []).map((x) => x && x.text);
  holds(
    name + ": two controls - cancel, then the action - and nothing else in the row",
    ids.length === 2 && ids[0] === "dialogcancel" && ids[1] === "dialogaction" &&
      c.controls.every((x) => !!x && x.seen) && texts[0] === "cancel" &&
      // AND THE ROW ITSELF HOLDS THOSE TWO AND NOTHING ELSE, read from the row and not from the ids.
      c.rowControls.length === 2 && c.rowControls[0] === "dialogcancel" &&
      c.rowControls[1] === "dialogaction",
    { ids, texts, row: c.rowControls },
    ["dialogcancel", "dialogaction"],
  );
  // AND THE ACTION IS A BOX, and the cancel is a word: one box means "this decides something".
  const goCls = c.controls[1]!.cls;
  const noCls = c.controls[0]!.cls;
  holds(
    name + ": the action wears the card's box, and cancel wears a word",
    goCls.split(" ")[0] === "commit" && noCls.split(" ")[0] === "blockaction",
    { action: goCls, cancel: noCls },
    "commit / blockaction",
  );
  // IN VIEW: the whole card inside the VISIBLE band.
  holds(
    name + ": the whole card is inside what the person can see (" + where + ")",
    cb.y >= c.visible.top - 1 && cb.bottom <= c.visible.bottom + 1,
    { card: cb, visible: c.visible, viewport: c.viewport },
    "inside the visible band",
  );
  // AND CENTRED when it is shorter than the band: the survivor's shape, and what a bottom sheet could not be.
  const band = c.visible.bottom - c.visible.top;
  if (cb.h < band - 4) {
    const cardMid = (cb.y + cb.bottom) / 2;
    const bandMid = (c.visible.top + c.visible.bottom) / 2;
    holds(
      name + ": the card is centred in the visible band",
      Math.abs(cardMid - bandMid) <= 2,
      { cardMid, bandMid },
      "the same middle",
    );
  }
  return c;
}

/**
 * **A SHORT CARD KEEPS ITS NATURAL HEIGHT** (the owner, 2026-12-19, deciding the product question 8844880 raised by
 * SETTING every card to the visible band): a one-sentence confirm was an 820px card on an 844px phone, and the
 * CENTRED claim held by construction. So it is said outright: the card is clearly shorter than the band, its body is
 * as tall as what it holds (no stretched empty space), and it is centred.
 */
function shortCard(name: string, c: CardRead): void {
  const cb = c.cardBox;
  const band = c.visible.bottom - c.visible.top;
  const room = band - 2 * c.coverPad;
  holds(
    name +
      ": a short card keeps its natural height - shorter than the band, its body no taller than what it holds",
    !!cb && !!c.bodyBox && !!c.innerBox && cb.h < room - 20 &&
      c.bodyBox.h <= c.innerBox.h + c.bodyPad + 2,
    {
      card: cb && cb.h,
      room,
      body: c.bodyBox && c.bodyBox.h,
      holds: c.innerBox && c.innerBox.h,
      pad: c.bodyPad,
    },
    "card shorter than the band, body = content + its padding",
  );
  if (cb) {
    holds(
      name + ": and it is centred in the visible band",
      Math.abs((cb.y + cb.bottom) / 2 - (c.visible.top + c.visible.bottom) / 2) <= 2,
      { card: [cb.y, cb.bottom], visible: c.visible },
      "the same middle",
    );
  }
}

/**
 * **A TALL CARD IS CAPPED AT THE BAND, AND ITS BODY SCROLLS** - the half of 8844880 that stays: the cap is what keeps
 * the action row inside the card's border on a short phone and over a keyboard.
 */
function tallCard(name: string, c: CardRead): void {
  const cb = c.cardBox;
  const band = c.visible.bottom - c.visible.top;
  const room = band - 2 * c.coverPad;
  holds(
    name + ": a tall card is capped at the visible band, and its body scrolls inside it",
    !!cb && Math.abs(cb.h - room) <= 2 && cb.y >= c.visible.top - 1 &&
      cb.bottom <= c.visible.bottom + 1 &&
      c.bodyScrolls === true,
    {
      card: cb && [cb.y, cb.h, cb.bottom],
      room,
      visible: c.visible,
      body: [c.bodyScrollHeight, c.bodyClientHeight],
    },
    "card = band - 2 x cover padding, a scrolling body",
  );
}

try {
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

  // ── THE FIVE, AT 390x844 ──────────────────────────────────────────────────────────────────────────────────
  await navigate(chrome, base + "/", { timeoutMs: 30_000 });
  await until(chrome, `!!document.querySelector("#wslist .block")`, {
    what: "the session list",
    timeoutMs: 20_000,
  });
  await press("#menu");
  await until(chrome, `document.body.getAttribute("data-drawer") === "open"`, {
    what: "the drawer open",
    timeoutMs: 15_000,
  });

  // 1. RENAME A SESSION: the row's menu, then `rename`.
  await evaluate(
    chrome,
    `(() => {
    const row = document.querySelector("#wslist .block");
    const dots = [...row.querySelectorAll("button")].find((b) => b.className.includes("dots"));
    dots.click();
    return true;
  })()`,
  );
  await until(chrome, `!!document.querySelector("#wslist .block .sheet")`, {
    what: "the row menu",
    timeoutMs: 10_000,
  });
  await pressWord("#wslist .block .sheet", "rename");
  await until(chrome, `document.getElementById("dialog").hidden === false`, {
    what: "the rename card",
    timeoutMs: 10_000,
  });
  await new Promise((r) => setTimeout(r, 250));
  const rename = await shape("1-rename", "rename", "390x844");
  shortCard("1-rename", rename);
  // THE FIELD, not the card's text: an input's value is on no text node, so this reads the box the card holds.
  const renameField = await evaluate<string>(
    chrome,
    `(() => { const b = document.getElementById("renamebox"); return b ? b.value : ""; })()`,
  );
  holds(
    "1-rename: it holds the session's name, in a field, under the card's own title",
    renameField === "rename me" && rename.title === "session name",
    { field: renameField, title: rename.title },
    "session name + rename me",
  );
  await shot("1-rename");
  await evaluate(
    chrome,
    `(() => { document.getElementById("dialogcancel").click(); return true; })()`,
  );

  // 2. ADD A MODEL: the drawer's `Settings`, then `add a model`.
  await press("#provbtn");
  await until(chrome, `document.getElementById("settingspage").hidden === false`, {
    what: "the settings page",
    timeoutMs: 15_000,
  });
  await press("#provadd");
  await until(chrome, `document.getElementById("dialog").hidden === false`, {
    what: "the model form",
    timeoutMs: 10_000,
  });
  await new Promise((r) => setTimeout(r, 250));
  const addModel = await shape("2-add-model", "model", "390x844");
  holds(
    "2-add-model: the card titles itself, and the form is its body",
    addModel.title === "add a model" && addModel.bodyScrollHeight > 0 &&
      addModel.cardText.includes("protocol") && addModel.cardText.includes("model"),
    { title: addModel.title, text: addModel.cardText.slice(0, 120) },
    "add a model + the form's fields",
  );
  await verifyOnTheModelForm("2-add-model", "390x844");
  await shot("2-add-model");
  await evaluate(
    chrome,
    `(() => { document.getElementById("dialogcancel").click(); return true; })()`,
  );

  // 3. EDIT A MODEL: a row's own `edit`, and the form is filled from that entry.
  await evaluate(
    chrome,
    `(() => {
    const row = document.querySelector("#provlist .modelrow");
    [...row.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "edit").click();
    return true;
  })()`,
  );
  await until(chrome, `document.getElementById("dialog").hidden === false`, {
    what: "the editor",
    timeoutMs: 10_000,
  });
  await new Promise((r) => setTimeout(r, 250));
  const editModel = await shape("3-edit-model", "model", "390x844");
  holds(
    "3-edit-model: the title names the entry it edits",
    editModel.title === "edit alpha",
    editModel.title,
    "edit alpha",
  );
  await verifyOnTheModelForm("3-edit-model", "390x844");
  await shot("3-edit-model");
  await evaluate(
    chrome,
    `(() => { document.getElementById("dialogcancel").click(); return true; })()`,
  );

  // 4. ADD A VALUE: the sensitive block's `add a value`.
  await evaluate(
    chrome,
    `(() => {
    const go = document.getElementById("piiaddgo");
    go.scrollIntoView({ block: "center", behavior: "instant" });
    go.click();
    return true;
  })()`,
  );
  await until(chrome, `document.getElementById("dialog").hidden === false`, {
    what: "the value form",
    timeoutMs: 10_000,
  });
  await new Promise((r) => setTimeout(r, 250));
  const addValue = await shape("4-add-value", "value", "390x844");
  holds(
    "4-add-value: two fields, and what is typed into the value box is readable",
    addValue.title === "add a value" &&
      (await evaluate<boolean>(
          chrome,
          `document.getElementById("piivalue").type === "text"`,
        )) === true,
    addValue.title,
    "add a value + a plain value box",
  );
  await shot("4-add-value");
  await evaluate(
    chrome,
    `(() => { document.getElementById("dialogcancel").click(); return true; })()`,
  );

  // 5. THE DELETE CONFIRM: the value row's `delete`, one sentence, and the action in the danger ink.
  await evaluate(
    chrome,
    `(() => {
    const row = document.querySelector("#piilist .piientry");
    [...row.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "delete").click();
    return true;
  })()`,
  );
  await until(chrome, `document.getElementById("dialog").hidden === false`, {
    what: "the confirm",
    timeoutMs: 10_000,
  });
  await new Promise((r) => setTimeout(r, 250));
  const confirm = await shape("5-delete-value", "confirm", "390x844");
  shortCard("5-delete-value", confirm);
  const dangerInk = await evaluate<string>(
    chrome,
    `(() => { const go = document.getElementById("dialogaction");
      return go.className + "|" + getComputedStyle(go).color; })()`,
  );
  holds(
    "5-delete-value: the action is the verb, boxed, and RED",
    confirm.title === "delete sin" && confirm.controls[1]!.text === "delete" &&
      dangerInk.startsWith("commit danger|") &&
      dangerInk !== "commit danger|rgb(221, 221, 221)",
    { title: confirm.title, action: confirm.controls[1]!.text, ink: dangerInk },
    "delete sin / delete / the danger colour",
  );
  await shot("5-delete-value");
  await evaluate(
    chrome,
    `(() => { document.getElementById("dialogcancel").click(); return true; })()`,
  );

  // 6. THE SESSION MODEL PICKER, the drawer's own dialog: the same card, a list for a body.
  await press("#settingsclose");
  await until(chrome, `document.getElementById("settingspage").hidden === true`, {
    what: "the settings page away",
    timeoutMs: 10_000,
  });
  await press("#menu");
  await evaluate(
    chrome,
    `(() => {
    const row = document.querySelector("#wslist .block");
    const dots = [...row.querySelectorAll("button")].find((b) => b.className.includes("dots"));
    dots.click();
    return true;
  })()`,
  );
  await until(chrome, `!!document.querySelector("#wslist .block .sheet")`, {
    what: "the row menu again",
    timeoutMs: 10_000,
  });
  await pressWord("#wslist .block .sheet", "model");
  await until(chrome, `document.getElementById("dialog").hidden === false`, {
    what: "the model picker",
    timeoutMs: 15_000,
  });
  await new Promise((r) => setTimeout(r, 350));
  const pick = await shape("11-session-model", "pick", "390x844");
  holds(
    "11-session-model: the same card, titled by the pick, with the candidates in its body",
    pick.title === "session model" && pick.cardText.includes("alpha"),
    { title: pick.title, text: pick.cardText.slice(0, 120) },
    "session model + the candidates",
  );
  await shot("11-session-model");
  await evaluate(
    chrome,
    `(() => { document.getElementById("dialogcancel").click(); return true; })()`,
  );

  // ── THE FIVE AGAIN, AT 390x430: a short phone, no keyboard ────────────────────────────────────────────────
  await chrome.cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 430,
    deviceScaleFactor: 2,
    mobile: true,
  });
  await navigate(chrome, base + "/", { timeoutMs: 30_000 });
  await until(chrome, `!!document.querySelector("#wslist .block")`, {
    what: "the list",
    timeoutMs: 20_000,
  });
  await press("#menu");
  await evaluate(
    chrome,
    `(() => {
    const row = document.querySelector("#wslist .block");
    const dots = [...row.querySelectorAll("button")].find((b) => b.className.includes("dots"));
    dots.click();
    return true;
  })()`,
  );
  await until(chrome, `!!document.querySelector("#wslist .block .sheet")`, {
    what: "the row menu",
    timeoutMs: 10_000,
  });
  await pressWord("#wslist .block .sheet", "rename");
  await until(chrome, `document.getElementById("dialog").hidden === false`, {
    what: "the rename card",
    timeoutMs: 10_000,
  });
  await new Promise((r) => setTimeout(r, 250));
  shortCard("6-rename-430", await shape("6-rename-430", "rename", "390x430"));
  await shot("6-rename-430");
  await evaluate(
    chrome,
    `(() => { document.getElementById("dialogcancel").click(); return true; })()`,
  );

  await press("#provbtn");
  await until(chrome, `document.getElementById("settingspage").hidden === false`, {
    what: "the page",
    timeoutMs: 15_000,
  });
  await press("#provadd");
  await until(chrome, `document.getElementById("dialog").hidden === false`, {
    what: "the model form",
    timeoutMs: 10_000,
  });
  await new Promise((r) => setTimeout(r, 250));
  const add430 = await shape("7-add-model-430", "model", "390x430");
  tallCard("7-add-model-430", add430);
  holds(
    "7-add-model-430: a form taller than the screen, and its two controls are still on it",
    add430.bodyScrolls === true && add430.controls.every((x) => !!x && x.seen) &&
      add430.actsBox!.bottom <= add430.visible.bottom + 1,
    { body: [add430.bodyScrollHeight, add430.bodyClientHeight], acts: add430.actsBox },
    "a scrolling body, the controls in view",
  );
  await verifyOnTheModelForm("7-add-model-430", "390x430");
  await shot("7-add-model-430");
  await evaluate(
    chrome,
    `(() => { document.getElementById("dialogcancel").click(); return true; })()`,
  );

  await evaluate(
    chrome,
    `(() => {
    const row = document.querySelector("#provlist .modelrow");
    [...row.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "edit").click();
    return true;
  })()`,
  );
  await until(chrome, `document.getElementById("dialog").hidden === false`, {
    what: "the editor",
    timeoutMs: 10_000,
  });
  await new Promise((r) => setTimeout(r, 250));
  tallCard("8-edit-model-430", await shape("8-edit-model-430", "model", "390x430"));
  await verifyOnTheModelForm("8-edit-model-430", "390x430");
  await shot("8-edit-model-430");
  await evaluate(
    chrome,
    `(() => { document.getElementById("dialogcancel").click(); return true; })()`,
  );

  await evaluate(
    chrome,
    `(() => {
    const go = document.getElementById("piiaddgo");
    go.scrollIntoView({ block: "center", behavior: "instant" });
    go.click();
    return true;
  })()`,
  );
  await until(chrome, `document.getElementById("dialog").hidden === false`, {
    what: "the value form",
    timeoutMs: 10_000,
  });
  await new Promise((r) => setTimeout(r, 250));
  await shape("9-add-value-430", "value", "390x430");
  await shot("9-add-value-430");
  await evaluate(
    chrome,
    `(() => { document.getElementById("dialogcancel").click(); return true; })()`,
  );

  await evaluate(
    chrome,
    `(() => {
    const row = document.querySelector("#piilist .piientry");
    [...row.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "delete").click();
    return true;
  })()`,
  );
  await until(chrome, `document.getElementById("dialog").hidden === false`, {
    what: "the confirm",
    timeoutMs: 10_000,
  });
  await new Promise((r) => setTimeout(r, 250));
  shortCard("10-delete-value-430", await shape("10-delete-value-430", "confirm", "390x430"));
  await shot("10-delete-value-430");
  await evaluate(
    chrome,
    `(() => { document.getElementById("dialogcancel").click(); return true; })()`,
  );

  // ── THE KEYBOARD, AND IT IS THE BUG HE PHOTOGRAPHED ───────────────────────────────────────────────────────
  // THE LAYOUT VIEWPORT IS 390x844 (the phone) and the VISIBLE BAND IS 430 TALL (the keyboard's share): the card has
  // to be fully visible in THAT, its body has to scroll, and the page behind has to stay where it is.
  await chrome.cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    mobile: true,
  });
  await navigate(chrome, base + "/settings", { timeoutMs: 30_000 });
  await until(chrome, `document.getElementById("settingspage").hidden === false`, {
    what: "the page",
    timeoutMs: 20_000,
  });
  await press("#provadd");
  await until(chrome, `document.getElementById("dialog").hidden === false`, {
    what: "the card",
    timeoutMs: 10_000,
  });
  // THE KEYBOARD OPENS: the same page, the same layout viewport, and 414px of it now behind the keys.
  await evaluate(chrome, `(() => { window.__vv(430, 0); return true; })()`);
  await new Promise((r) => setTimeout(r, 250));
  // **THE PAGE'S OFFSET IS READ HERE, AND NOT BEFORE THE PRESS** (measured the hard way): opening a card from a
  // block scrolls that block into view, so an offset taken before the press is an offset of a different page. This
  // is the number the wheel must not move and the close must give back.
  const before = await evaluate<number>(
    chrome,
    `Math.round(document.getElementById("settingspage").scrollTop)`,
  );
  const kb = await shape("12-keyboard-up", "model", "390x844 with a 430-tall keyboard");
  tallCard("12-keyboard-up", kb);
  holds(
    "12-keyboard-up: and the page behind HAS an offset to be given back - it is a page a person scrolled",
    before > 0,
    { scrollTop: before },
    "more than 0",
  );
  holds(
    "12-keyboard-up: the visible band is the keyboard's leftover, not the window",
    kb.viewport.h === 844 && kb.visible.top === 0 && kb.visible.bottom === 430,
    { viewport: kb.viewport, visible: kb.visible },
    { viewport: 844, visible: [0, 430] },
  );
  holds(
    "12-keyboard-up: the body scrolls - the form is taller than the band - and the controls do not move",
    kb.bodyScrolls === true && kb.actsBox!.bottom <= kb.visible.bottom + 1 &&
      kb.actsBox!.y >= kb.bodyBox!.bottom - 1,
    { body: [kb.bodyScrollHeight, kb.bodyClientHeight], acts: kb.actsBox },
    "a scrolling body and a fixed action row",
  );
  // AND THE PAGE BEHIND DOES NOT SCROLL UNDER A WHEEL: a wheel over the scrim cannot move it, which is what
  // "nothing moves the page under the finger" means for a card that is not the page's own element.
  await chrome.cdp.send("Input.dispatchMouseEvent", {
    type: "mouseWheel",
    x: 4,
    y: 200,
    deltaX: 0,
    deltaY: 220,
    pointerType: "mouse",
  });
  await new Promise((r) => setTimeout(r, 250));
  const afterWheel = await evaluate<number>(
    chrome,
    `Math.round(document.getElementById("settingspage").scrollTop)`,
  );
  holds(
    "12-keyboard-up: a wheel on the card's backdrop does not move the page behind it",
    afterWheel === before,
    { before, after: afterWheel },
    before,
  );
  await shot("12-keyboard-up");
  // AND CLOSING GIVES THE PAGE BACK AT THE OFFSET IT HAD, keyboard and all.
  await evaluate(chrome, `(() => { window.__vv(window.innerHeight, 0); return true; })()`);
  await new Promise((r) => setTimeout(r, 150));
  await evaluate(
    chrome,
    `(() => { document.getElementById("dialogcancel").click(); return true; })()`,
  );
  await new Promise((r) => setTimeout(r, 300));
  const afterClose = await evaluate<{ top: number; card: boolean; overflow: string }>(
    chrome,
    `(() => { const p = document.getElementById("settingspage");
      return { top: Math.round(p.scrollTop), card: document.getElementById("dialog").hidden === false,
        overflow: getComputedStyle(p).overflowY }; })()`,
  );
  holds(
    "12-keyboard-up: closing puts the card away and gives the page back where it was",
    afterClose.card === false && afterClose.top === before && afterClose.overflow !== "hidden",
    { after: afterClose, before },
    { card: false, top: before, overflow: "not hidden" },
  );
} finally {
  const failed = claims.filter((c) => !c.ok);
  await Deno.writeTextFile(
    OUT + "report.json",
    // A TRAILING NEWLINE, as every other rig here writes it: `deno fmt --check` is a push gate and this artifact is
    // committed, so a report written without one leaves the tree unformatted the moment the rig has been run.
    JSON.stringify({ claims, readings, verifyReadings, shots, failed: failed.length }, null, 2) +
      "\n",
  );
  judged(claims.length);
  console.log(
    "\n" + (claims.length - failed.length) + " claims held, " + failed.length + " failed",
  );
  await reg.closeAll();
  await server.shutdown();
  await chrome.stop();
  // A FAILED CLAIM IS A FAILED RUN: the exit code is what a task or a CI job reads, and it was 0 with claims red.
  if (failed.length > 0) Deno.exitCode = 1;
}
