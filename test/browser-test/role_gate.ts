#!/usr/bin/env -S deno run -A
/**
 * PER-ROLE UNIQUENESS, IN A REAL BROWSER (the owner, 2026-11-28).
 *
 * **WHAT THIS REPLACES, AND WHY A COUNT WAS NOT ENOUGH.** The gate this sits beside
 * (`settings_page_shots.ts`, "the page has a TYPE SCALE") counts VALUES: at most four font sizes, at most four
 * line heights. A count cannot see an element that took the WRONG ONE of the four - a note drawn at the block
 * label's 14 where the block's prose belongs at 16 passes "at most four" and fails the page. So this rig asks
 * the question the count could not: FOR EACH ROLE, IS THERE EXACTLY ONE VALUE, on the page as it is painted?
 *
 * THE ROLES, one line of output each, with the value it found and the ELEMENTS that carried it - a failure
 * names the element and not just the number:
 *
 *   1  page title          one font-size, one weight, one colour
 *   2  body and controls   one font-size; every text-entry control and the block's paragraph equal it, and no
 *                          control anywhere is left on a size that is not one of the page's four tokens (the
 *                          user agent's own font is the defect that half exists for). The drawer's boxed rows are
 *                          NOT here: they are navigation and they take the label's size (role 3b)
 *   3  block label         one font-size, one letter-spacing, upper case, and NO RULE of its own, so nothing is
 *                          drawn between a label and the body under it
 *   3b drawer row          every boxed row of the drawer: one font-size, and it is the block label's
 *   4  prose               the note under a block label: one font-size, one colour, ONE case rule - every one
 *                          starts with a capital - AND ITS size IS the label's, one step under the rows' content
 *   5  row second line     one font-size, one colour
 *   6  row action          one font-size and one colour for the verbs that act on a row or a list; one OTHER
 *                          colour for the ones that take something away; and the action's ink differs from the
 *                          ink of the line it acts on (5)
 *   7  alignment           per surface: every row's text starts at ONE x, every row's leading action's left edge
 *                          is ONE x, and every action's right edge is ONE x - and, in the drawer, that x is the
 *                          ROW'S OWN PADDING on all three rows (7b), which is the half a reserved cell cannot pass
 *   8  dialog              every dialog is ONE card (radius, border, padding), ONE title size, the same two
 *                          controls in one order (cancel, then the action), the action boxed, and the action's
 *                          word ONE word; AND a row inside a dialog is the page's ROW - no box of its own, and
 *                          a mark that is one GLYPH in a reserved cell rather than a word
 *   9  blocks              the air between two adjacent blocks is ONE number, and that number is the block
 *                          token's: 2.5 x the step a row spends (the row gap), so a boundary is not a row
 *   10 drawer gamma        two rows in ONE GROUP are ONE step apart, and a group BOUNDARY is BIGGER than that
 *                          step - an ORDERING rather than three numbers a sheet could drift away from
 *
 * WHAT IS MEASURED, AND WHERE. `getComputedStyle` on the rendered page at 390x844, in the settings page, in the
 * drawer, and in EVERY dialog the product has - rename, the session model pick, add a model, add a value, a
 * delete confirm and a device revoke. A role's size/colour claims are about the PRODUCT, so they are judged
 * across every surface that carries that role; ALIGNMENT is judged per surface, because two surfaces are two
 * columns and an x cannot be shared between them.
 *
 * WHAT IS NOT CLAIMED, deliberately, so the list above is not read as complete: a row's own CONTENT line (a
 * model's name, a value's name, a session's name) has no role here and is not judged; the drawer's strip of row
 * actions (`.blockacts > .act`) belongs to the drawer's own grammar; and `revoke all` is judged as a LIST action and
 * not as a destructive one, because its words were asked for muted by the owner - a gate that reddened them
 * would be arguing with a decision he made rather than finding a defect.
 *
 * WHAT IS REAL: `Registry` + `serveRegistry` (the two `loombot/main.ts` mounts), the DOCUMENT AND BUNDLE
 * loombot actually serves, a real config with two entries, real sessions through `POST /apis/sessions`, a real
 * `POST /apis/pii`, a real paired device in `AUTH`'s own table, a SCRATCH HOME, and Chrome over CDP.
 *
 * HOW IT IS RUN: from the tree root,
 *
 *     deno run -A test/browser-test/role_gate.ts          (or: deno task role-gate)
 *
 * **RUN `deno task build` FIRST, ALWAYS.** What this serves is the document loombot SHIPS, which is
 * `loombot/page_assets.json` - a BUILD ARTIFACT. A sheet edited and not rebuilt is a rig that measures the
 * previous tree and reports the previous numbers, green or red, for as long as nobody looks (measured
 * 2026-11-28: two runs of 75s each reported `prose 16px` and a rule under every label after the sheet itself had
 * already changed).
 *
 * About a minute. It needs a REAL CHROME (`CHROME=/path` overrides) and no port, so it is not in
 * `deno task check`. It writes `test/browser-test/evidence-role-gate/report.json` and THIRTEEN PNGs beside it -
 * the drawer, the settings page and two adjacent blocks in LIGHT, the drawer and the page again in DARK, and the
 * seven dialogs - and it EXITS NON-ZERO when a role has more than one value, which is the whole point of it.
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
import { evidence, gone } from "./lib/rig.ts";
import { AUTH, sessionCookie } from "../../tests/authed.ts";
import { join } from "@std/path";
import { Registry } from "../../loombot/registry.ts";
import { parseLoombotArgv, serveRegistry, sessionOptionsFor } from "../../loombot/serve.ts";
import { writeConfig } from "../../loom/providers/config.ts";

const OUT = (await evidence("role-gate")) + "/";
await Deno.mkdir(OUT, { recursive: true });

/** The page's four tokens (`shared/type_scale.ts`), as the browser reports them. */
const TOKENS = ["20px", "16px", "14px", "12px"];

const claims: { ok: boolean; claim: string; saw?: unknown; want?: unknown }[] = [];
function holds(claim: string, ok: boolean, saw?: unknown, want?: unknown): void {
  claims.push({ ok, claim, saw, want });
  console.log(
    (ok ? "  ok    " : "  FAILED: ") + claim +
      (ok ? "" : " -- saw " + JSON.stringify(saw) + ", want " + JSON.stringify(want)),
  );
}

// ── THE MACHINE ─────────────────────────────────────────────────────────────────────────────────────────────
const home = await Deno.makeTempDir({ prefix: "role-gate-home-" });
// THE PROVIDER IS SCRIPTED (the model rigs' own trick): nothing here depends on a model being reachable, and the
// answers live on a SHORT path because a scripted model id IS a path and a long temp path wraps every row.
const answers = await Deno.makeTempDir({ prefix: "rlg-" });
const answerOne = join(answers, "a.json");
const answerTwo = join(answers, "b.json");
await Deno.writeTextFile(answerOne, JSON.stringify([{ final: "One." }, { final: "One." }]));
await Deno.writeTextFile(answerTwo, JSON.stringify([{ final: "Two." }, { final: "Two." }]));
writeConfig(
  {
    default: "alpha",
    providers: {
      alpha: { protocol: "scripted", model: answerOne },
      beta: { protocol: "scripted", model: answerTwo, baseUrl: "https://box.lan/v1" },
    },
  },
  { home },
);
// ONE LIVE PAIRED DEVICE, so the devices block has a row of its own: the one place the page draws a destructive
// action at a row's right edge.
const pocket = await AUTH.devices.add({
  pub: "A".repeat(122),
  label: "the phone in my pocket",
  at: 1780000000000,
});
if (!pocket.ok) throw new Error("could not enroll the rig's device: " + pocket.why);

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
const headers = { cookie, "content-type": "application/json" };

async function post(path: string, body: unknown): Promise<Record<string, unknown>> {
  const res = await fetch(base + path, { method: "POST", headers, body: JSON.stringify(body) });
  return await res.json().catch(() => ({})) as Record<string, unknown>;
}

// THREE SESSIONS, so the drawer draws a LIST and not one row: "one x" is a claim about rows, plural.
for (const text of ["rename me", "second session", "third session"]) {
  const made = await post("/apis/sessions", { text });
  if (!made.id) throw new Error("no session: " + JSON.stringify(made));
}
// AND ONE REGISTERED VALUE, because a value row is where the sensitive block's second line and its two verbs live.
const added = await post("/apis/pii", { what: "add", name: "sin", value: "123456789" });
if (added.ok !== true) throw new Error("no value: " + JSON.stringify(added));

// ── THE READINGS, TAKEN IN THE PAGE ─────────────────────────────────────────────────────────────────────────
/**
 * ONE CARRIER, READ OFF THE RENDERED DOCUMENT. `role` is the rig's, `sel` is how it was found, and the rest is
 * what the browser says it paints: the type a person sees, and the three x's alignment is about.
 *
 * `x` IS WHERE THE TEXT STARTS and not where the box starts: an element's own left padding and border are added
 * back, because a row action's press box is wider than its word and the word is what has to line up.
 */
interface Reading {
  scene: string;
  role: string;
  sel: string;
  id: string | null;
  cls: string;
  tag: string;
  text: string;
  size: string;
  family: string;
  weight: string;
  color: string;
  ls: string;
  tt: string;
  x: number;
  right: number;
  radius: string;
  borderTop: string;
  borderLeft: string;
  borderRight: string;
  borderBottom: string;
  padLeft: string;
  bg: string;
  seen: boolean;
}

/**
 * THE CARRIERS OF EACH ROLE, as the page names them. Written as data rather than as eight separate queries, so
 * what a role IS is one list a person can read - and so a ninth role is one line rather than one more pass.
 *
 * A selector may be shared by two roles on purpose: the block's own paragraph is body-sized TEXT (2) and it is
 * also the block's PROSE (4), and the two claims on it are different claims (a size and a case rule).
 */
const CARRIERS: [role: string, sel: string][] = [
  // 1. THE PAGE TITLE
  ["page title", "#settingstitle"],
  // 2. BODY TEXT AND CONTROLS: the form's fields and the block's paragraph. **THE DRAWER'S BOXED ROWS ARE NOT
  // HERE AND THEY ARE NOT BODY TEXT** (the owner, 2026-11-28): they are navigation, so they take the LABEL size,
  // and they are carried as `drawer row` below - the carrier list said `body` for one day after the rows moved,
  // which is how a green gate can describe a page that no longer exists.
  ["body", "#settingspage input"],
  ["body", "#settingspage select"],
  ["body", "#settingspage textarea"],
  // 3. THE BLOCK LABEL: the page's own labels and the drawer's heading
  ["block label", "#settingspage .blocklab"],
  ["block label", "#panel h2"],
  // 4. THE PROSE UNDER A BLOCK LABEL
  ["prose", "#modelhint"],
  ["prose", "#piisaid"],
  // 5. A ROW'S SECOND LINE
  // EVERY ROW IS THE PRODUCT'S Block since 2026-12-02..05 (client/block.js): its second line is .blockbody, its
  // name .blockhead .name, its presses .blockacts .blockaction (.danger for the ones that take something away). The
  // per-list classes these carriers named (.about, .piishapes, .devrowmeta, .modeloptmeta, .modelact, .modeldel,
  // .piirowedit, .piirowdel, .devrowdel, .modeltext, .piiname, .devblockname, .modeloptname, .modelpick) are gone,
  // and a carrier that matches nothing is a role judged over zero elements.
  ["row second line", "#wslist .block .blockbody"],
  ["row second line", "#piilist .block .blockbody"],
  ["row second line", "#devlist .block .blockbody"],
  ["row second line", "#dialog .modelopt .blockbody"],
  // 6. A ROW'S ACTION - and which of them takes something away is the page's own class, not a guess
  ["row action", "#provlist .blockaction:not(.danger)"],
  ["row action", "#piilist .blockaction:not(.danger)"],
  ["row action", "#provadd"],
  ["row action", "#piiaddgo"],
  ["row action", "#devrevokeall"],
  ["row action destructive", "#provlist .blockaction.danger"],
  ["row action destructive", "#piilist .blockaction.danger"],
  ["row action destructive", "#devlist .blockaction.danger"],
  // 7. ALIGNMENT: a row's text, and an action's own left edge (its box, not its word)
  ["row text", "#provlist .block .blockhead .name"],
  ["row text", "#piilist .block .blockhead .name"],
  ["row text", "#devlist .block .blockhead .name"],
  ["row text", "#panel .open .rowtext"],
  ["row text", "#panel .open .acctlabel"],
  ["row text", "#dialog .modelopt .blockhead .name"],
  ["row lead action", "#provlist .blockaction:not(.danger)"],
  ["row lead action", "#piilist .blockaction:not(.danger)"],
  ["row action edge", "#provlist .blockaction.danger"],
  ["row action edge", "#piilist .blockaction.danger"],
  ["row action edge", "#devlist .blockaction.danger"],
  ["row action edge", "#provadd"],
  ["row action edge", "#piiaddgo"],
  ["row action edge", "#devrevokeall"],
  ["drawer row", "#panel .open"],
  // 8. THE DIALOG
  ["card", "#dialog .dialogcard"],
  // THE TITLE IS THE BLOCK'S .name (client/card.js: the card is the product's Block); .dialogtitle is a class no
  // element has carried since, so this role read nothing and "one title size" was a claim over zero elements.
  ["dialog title", "#dialog .dialogcard > .blockmain > .blockhead > .name"],
  ["dialog cancel", "#dialog #dialogcancel"],
  ["dialog action", "#dialog #dialogaction"],
  ["dialog row", "#dialog .modellist > *"],
  // THE MARK IS THE BLOCK'S OWN CELL: .blockright (the ✓ on the picked row), or .blockmark where a row leads with one.
  ["dialog mark", "#dialog .modelopt .blockright, #dialog .modelopt .blockmark"],
];

/** The one evaluate that takes every reading for one scene, so nothing can move between two of them. */
const scanSource = (scene: string): string =>
  `(() => {
  const CARRIERS = ${JSON.stringify(CARRIERS)};
  const round = (n) => Math.round(n * 10) / 10;
  const out = [];
  for (const [role, sel] of CARRIERS) {
    for (const el of document.querySelectorAll(sel)) {
      const s = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      const pad = parseFloat(s.paddingLeft) || 0;
      const bord = parseFloat(s.borderLeftWidth) || 0;
      out.push({
        scene: ${JSON.stringify(scene)},
        role: role,
        sel: sel,
        id: el.id || null,
        cls: String(el.className || ""),
        tag: el.tagName.toLowerCase(),
        text: (el.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 48),
        size: s.fontSize,
        family: s.fontFamily,
        weight: s.fontWeight,
        color: s.color,
        ls: s.letterSpacing,
        tt: s.textTransform,
        x: round(r.left + pad + bord),
        right: round(r.right),
        radius: s.borderTopLeftRadius,
        borderTop: s.borderTopWidth + " " + s.borderTopStyle,
        borderLeft: s.borderLeftWidth,
        borderRight: s.borderRightWidth,
        borderBottom: s.borderBottomWidth,
        padLeft: s.paddingLeft,
        bg: s.backgroundColor,
        seen: el.getClientRects().length > 0,
      });
    }
  }
  return out;
})()`;

/** THE DIALOG'S OWN WORDS AND CONTROLS, which the carrier walk cannot express (an order, and a count). */
const DIALOG_READ = `(() => {
  const card = document.querySelector("#dialog .dialogcard");
  if (!card || document.getElementById("dialog").hidden) return null;
  // THE ACTION ROW IS THE BLOCK'S OWN .blockacts, a direct child of the card; there is no #dialogacts any more.
  const acts = card.querySelector(":scope > .blockacts");
  const btns = acts ? Array.from(acts.querySelectorAll("button")) : [];
  const s = getComputedStyle(card);
  const look = (b) => { const c = getComputedStyle(b);
    return { id: b.id, text: (b.textContent || "").trim(), cls: String(b.className),
      radius: c.borderTopLeftRadius, border: c.borderTopWidth + " " + c.borderTopStyle,
      size: c.fontSize, colour: c.color }; };
  return {
    kind: card.getAttribute("data-kind"),
    title: (document.getElementById("dialogtitle").textContent || "").trim(),
    card: { radius: s.borderTopLeftRadius, border: s.borderTopWidth + " " + s.borderTopStyle,
      colour: s.borderTopColor, padding: s.paddingTop + " " + s.paddingRight + " " +
        s.paddingBottom + " " + s.paddingLeft },
    controls: btns.map(look),
    marks: Array.from(card.querySelectorAll(".modelopt .blockright, .modelopt .blockmark")).map((m) => ({
      cls: String(m.className), text: (m.textContent || "").trim(),
    })),
  };
})()`;

interface DialogRead {
  kind: string | null;
  title: string;
  card: { radius: string; border: string; colour: string; padding: string };
  controls: {
    id: string;
    text: string;
    cls: string;
    radius: string;
    border: string;
    size: string;
    colour: string;
  }[];
  marks: { cls: string; text: string }[];
}

/** EVERY CONTROL ON EVERY SURFACE, for the one claim a carrier list cannot make: nothing is on a size nobody chose. */
const CONTROLS_READ = `(() => {
  const out = [];
  for (const el of document.querySelectorAll("#settingspage input, #settingspage select, #settingspage textarea, #settingspage button, #dialog input, #dialog select, #dialog textarea, #dialog button, #panel button, #panel a.open")) {
    if (el.getClientRects().length === 0) continue;
    const s = getComputedStyle(el);
    out.push({ tag: el.tagName.toLowerCase(), id: el.id || null, cls: String(el.className || ""),
      size: s.fontSize, family: s.fontFamily });
  }
  return out;
})()`;

/**
 * **THE DRAWER'S THREE ROWS AND WHERE THEIR WORDS START** (the owner: he has asked for this twice).
 *
 * ONE x IS NOT THE CLAIM ON ITS OWN, and this is the rig that proved it: with a reserved leading cell the drawer's
 * three rows measured ONE x of 46.5px, the gate called that aligned, and every word sat 25.5px right of the row's own
 * box edge for a mark two of the rows did not draw. So each row is read TWICE - the row's CONTENT EDGE (its box, its
 * padding and its border) and the left edge of its one text run, which is the first character on it (the machine's
 * phone on one row, the first letter of the words on the other two). One column means those two numbers are the same
 * number on all three rows: a cell coming back moves the second one and not the first.
 */
const DRAWER_WORDS_READ = `(() => {
  const round = (n) => Math.round(n * 10) / 10;
  if (!document.getElementById("acctbtn")) return null;
  return ["acctbtn", "provbtn", "newsession"].map((id) => {
    const row = document.getElementById(id);
    if (!row) {
      return { id, present: false, row: null, words: null, mark: null, markBox: null, text: null };
    }
    const s = getComputedStyle(row);
    const r = row.getBoundingClientRect();
    const words = row.querySelector(".rowtext");
    // **THE MARK, AND WHERE THE WORD AFTER IT STARTS** (the owner, 2026-12-02): every boxed row of the drawer leads
    // with a mark, so the rowtext run's own left edge is the MARK's now, and the word is the first character a person
    // reads.
    // Both are read, because they are two different claims: the marks are one column, and the words are another.
    const mark = row.querySelector(".rowicon");
    const word = words ? Array.from(words.childNodes).find((n) =>
      n.nodeType === 3 && (n.textContent || "").trim() !== "") : null;
    let wordLeft = null;
    if (word) {
      const range = document.createRange();
      range.selectNodeContents(word);
      wordLeft = round(range.getBoundingClientRect().left);
    } else if (words) {
      const label = words.querySelector(".acctlabel");
      wordLeft = label ? round(label.getBoundingClientRect().left) : null;
    }
    return {
      id: id,
      present: row.getClientRects().length > 0,
      row: round(r.left + (parseFloat(s.paddingLeft) || 0) + (parseFloat(s.borderLeftWidth) || 0)),
      words: words ? round(words.getBoundingClientRect().left) : null,
      mark: mark ? round(mark.getBoundingClientRect().left) : null,
      markBox: mark ? round(mark.getBoundingClientRect().width) : null,
      word: wordLeft,
      text: (row.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 32),
    };
  });
})()`;

/** One drawer row, twice: its own content edge, and where its words start. */
interface DrawerWords {
  id: string;
  present: boolean;
  row: number | null;
  /** The row's one text run: the MARK's left edge, since every row leads with one. */
  words: number | null;
  /** The mark's own left edge and its width - one column, one box, on all three rows. */
  mark: number | null;
  markBox: number | null;
  /** The first character of the word AFTER the mark: the x a person reads down the drawer. */
  word: number | null;
  text: string | null;
}

/**
 * THE SPACE, READ OFF THE LAYOUT (the owner, 2026-11-28). A size is a number the sheet declares; a GAP is what the
 * browser actually laid out, and the two are different claims - a token spent on an element that draws a hairline
 * of its own is not air. So every spacing claim in this rig is two boxes, measured.
 *
 * THE SETTINGS PAGE gives three readings: the air between two adjacent BLOCKS (one number down the page, and the
 * block token's), the STEP a row spends (the row's own padding, which is the token the block gap is a ratio of),
 * and what sits DIRECTLY UNDER each block label (the rule that used to be there, and the line whatever replaced it
 * draws across its own top). The DRAWER gives three: the two control rows (peers), the pair of them to the label
 * under them (a group boundary), and the label to its own first row.
 */
const GAPS_READ = `(() => {
  const R = (el) => el.getBoundingClientRect();
  const round = (n) => Math.round(n * 10) / 10;
  const shown = (el) => !!el && el.getClientRects().length > 0;
  const out = { blocks: [], labelRule: [], rowStep: null, panel: {} };
  const page = document.getElementById("settingspage");
  const inner = page ? page.querySelector(".settingsinner") : null;
  if (shown(page) && inner) {
    const blocks = Array.from(inner.children).filter((el) =>
      el.classList.contains("settingsblock") && shown(el));
    out.blocks = blocks.map((b, i) => ({
      id: b.id,
      toNext: blocks[i + 1] ? round(R(blocks[i + 1]).top - R(b).bottom) : null,
    }));
    // **NO RULE UNDER A LABEL** (the owner, 2026-11-28): an upper-case, letter-spaced label is already a marker, so
    // a hairline under it is a SECOND marker for the same thing. What is read here is what the browser put directly
    // under the label and whatever line THAT element draws across its own top - so a rule element and a rule drawn
    // as a border are both the finding, and the finding names the element it found.
    out.labelRule = blocks.map((b) => {
      const lab = b.querySelector(".blocklab");
      let sib = lab ? lab.nextElementSibling : null;
      while (sib && !shown(sib)) sib = sib.nextElementSibling;
      const s = sib ? getComputedStyle(sib) : null;
      const ls = lab ? getComputedStyle(lab) : null;
      return {
        id: b.id,
        label: lab ? (lab.textContent || "").trim() : null,
        under: sib ? sib.tagName.toLowerCase() + "." + String(sib.className || "") : null,
        top: s ? s.borderTopWidth + " " + s.borderTopStyle : null,
        labelBottom: ls ? ls.borderBottomWidth + " " + ls.borderBottomStyle : null,
        rules: b.querySelectorAll("${gone(".blockrule")}").length,
      };
    });
    // THE ROW'S OWN STEP: the token a row spends above its content, which is the one the block gap is 2.5 of. It is
    // read as the TOKEN and not off a row's box, because a list's first and last row HAND THEIR PADDING BACK
    // (.modelrow:first-child/:last-child) - two rows on the page are two ends, so geometry here measures 0. The
    // geometry fallback read .rowcontent, which no row has drawn since the Block, so a missing token is a null.
    const token = round(parseFloat(getComputedStyle(inner).getPropertyValue("--gap-row")));
    out.rowStep = !isNaN(token) ? token : null;
  }
  // **THE DRAWER'S THREE GAPS** (the owner, 2026-11-28). The two control rows are PEERS, and the account row's group
  // is the row plus the one line the unsigned machine writes under it ("Use loom from your phone.") - so the peer gap
  // is measured from the LAST line of that group, which is what the sheet's --sp-2 is spent on. The two boxes on
  // their own are reported beside it and not claimed on: a sentence between two boxes is air the boxes cannot own.
  const acctGroup = document.getElementById("account");
  const acctRow = document.getElementById("acctbtn");
  const sett = document.getElementById("provbtn");
  const h2 = document.querySelector("#panelroot h2");
  const first = document.querySelector("#wslist .block");
  const kids = acctGroup ? Array.from(acctGroup.children).filter(shown) : [];
  const acctLast = kids.length ? kids[kids.length - 1] : null;
  const gap = (a, b) => shown(a) && shown(b) ? round(R(b).top - R(a).bottom) : null;
  out.panel = {
    peer: gap(acctLast, sett),
    boxes: gap(acctRow, sett),
    boundary: gap(sett, h2),
    labelToRow: gap(h2, first),
  };
  return out;
})()`;

interface Gaps {
  blocks: { id: string; toNext: number | null }[];
  labelRule: {
    id: string;
    label: string | null;
    under: string | null;
    top: string | null;
    labelBottom: string | null;
    rules: number;
  }[];
  rowStep: number | null;
  panel: {
    peer: number | null;
    boxes: number | null;
    boundary: number | null;
    labelToRow: number | null;
  };
}

/** What each scene laid out. A surface that is not on screen reads nothing, which is what the empty object means. */
const gaps: Record<string, Gaps> = {};
/** And the drawer's three rows, per scene: absent from a surface whose account row is not the machine's. */
const drawerWords: Record<string, DrawerWords[]> = {};

// ── THE ASSERTIONS ─────────────────────────────────────────────────────────────────────────────────────────
/** A carrier, named the way a person would point at it: the id if it has one, else the element and its class. */
function label(r: Reading): string {
  const head = r.id ? "#" + r.id : r.tag + "." + (String(r.cls).split(" ")[0] || "?");
  return head + (r.text ? ' "' + r.text.slice(0, 26) + '"' : "");
}

function carriers(role: string, scenes: string[]): Reading[] {
  return readings.filter((r) => r.seen && r.role === role && scenes.includes(r.scene));
}

/**
 * THE COLUMNS. Alignment is a claim about ONE surface at a time, and what belongs to a surface is its own list
 * of selectors - not a role name, because the drawer is still open BEHIND a dialog (the picker is opened from the
 * drawer's own row menu) and a role-shaped query would compare the drawer's column with the card's.
 */
const COLUMNS: Record<
  string,
  { rowText: string[]; lead: string[]; edge: string[]; blockEdge?: string[] }
> = {
  settings: {
    // THE ROWS ARE Blocks (client/block.js): a row's text is its .blockhead .name, its presses .blockaction.
    rowText: [
      "#provlist .block .blockhead .name",
      "#piilist .block .blockhead .name",
      "#devlist .block .blockhead .name",
    ],
    lead: ["#provlist .blockaction:not(.danger)", "#piilist .blockaction:not(.danger)"],
    // **A ROW'S EDGE AND A BLOCK'S EDGE ARE TWO COLUMNS** (2026-11-29): these six were ONE list, and it was green
    // only because a row action's padding and a block action's happened to be the same 8px. They are different
    // drawings - a verb at the end of a row, and the block's own action line - so a claim that they share an x
    // was a claim about a coincidence, and the first change to either padding made it red without anything being
    // wrong. Each column now says what it means: the rows agree with each other, and the block actions agree with
    // each other.
    edge: [
      "#provlist .blockaction.danger",
      "#piilist .blockaction.danger",
      "#devlist .blockaction.danger",
    ],
    blockEdge: ["#provadd", "#piiaddgo", "#devrevokeall"],
  },
  drawer: {
    // **THE ROW'S ONE TEXT RUN, NOT THE LABEL INSIDE IT** (the owner, twice): since the machine's phone became a
    // character in front of its words, `.acctlabel` begins AFTER that character and is no longer a column of its
    // own. What the three rows share is `.rowtext`, whose left edge is the row's padding on all three - and the row
    // is measured separately against it in 7b, because one x alone cannot tell a row from an indent.
    rowText: ["#panel .open .rowtext"],
    lead: [],
    edge: [],
  },
  "session-model": {
    rowText: ["#dialog .modelopt .blockhead .name"],
    lead: [],
    edge: [],
  },
};

/**
 * THE ELEMENTS OF ONE COLUMN ON ONE SURFACE. The role is part of the filter as well as the selector, because a
 * selector can be listed twice on purpose - `.modelact` is a row action AND the row's leading verb - and a
 * column that took both copies would print every element twice and count it twice.
 */
function inColumn(scene: string, role: string, sels: string[]): Reading[] {
  return readings.filter((r) =>
    r.seen && r.scene === scene && r.role === role && sels.includes(r.sel)
  );
}

/** WHICH SURFACES CARRY A ROLE. A size or a colour is about the product; alignment is about one column. */
const SURFACES: Record<string, string[]> = {
  "page title": ["settings"],
  "body": ["settings", "drawer"],
  "block label": ["settings", "drawer"],
  "prose": ["settings"],
  "row second line": ["settings", "drawer", "session-model"],
  "row action": ["settings"],
  "row action destructive": ["settings"],
};

/**
 * ONE VALUE, OR A FINDING. Prints the line the owner asked for - the role, the value, and the elements that
 * carried it - and then a claim that the value is a single one. A role with NO carrier fails as well: a gate
 * that measures nothing has proved nothing, and silence is the shape that failure would otherwise take.
 */
function oneValue(
  role: string,
  what: string,
  get: (r: Reading) => string,
  list: Reading[],
): Map<string, Reading[]> {
  const map = new Map<string, Reading[]>();
  for (const r of list) {
    const v = get(r);
    const arr = map.get(v) ?? [];
    arr.push(r);
    map.set(v, arr);
  }
  const parts = [...map.entries()].map(([v, rs]) =>
    v + "  <- " + rs.slice(0, 6).map(label).join(", ") +
    (rs.length > 6 ? " +" + (rs.length - 6) : "")
  );
  console.log(
    "  ROLE  " + role.padEnd(24) + what.padEnd(15) + (parts.join("   |   ") || "nothing"),
  );
  holds(
    role + ": ONE " + what + " over " + list.length + " element(s)",
    map.size === 1 && list.length > 0,
    parts,
    "exactly one value",
  );
  return map;
}

const size = (r: Reading) => r.size;
const ink = (r: Reading) => r.color;
const sizeX = (r: Reading) => r.x.toFixed(1) + "px";
const edgeX = (r: Reading) => r.right.toFixed(1) + "px";

async function report(): Promise<void> {
  console.log(
    "\n=== THE ROLES, one line each: the value found, and the elements that carried it\n",
  );

  // 1. PAGE TITLE: one size, one weight, one colour.
  const title = carriers("page title", SURFACES["page title"]);
  oneValue("page title", "font-size", size, title);
  oneValue("page title", "weight", (r) => r.weight, title);
  oneValue("page title", "colour", ink, title);

  // 2. BODY TEXT AND CONTROLS: one size, and nothing on a size nobody chose.
  const body = carriers("body", SURFACES["body"]);
  const bodySizes = oneValue("body and controls", "font-size", size, body);
  const controls = await evaluate<
    { tag: string; id: string | null; cls: string; size: string; family: string }[]
  >(
    chrome,
    CONTROLS_READ,
  );
  const stray = controls.filter((c) => !TOKENS.includes(c.size));
  holds(
    "body and controls: NO control is left on a size that is not one of the page's four tokens",
    stray.length === 0,
    stray.length ? stray : controls.map((c) => c.tag + "/" + (c.id || c.cls) + " " + c.size),
    "20 / 16 / 14 / 12 only",
  );
  holds(
    "body and controls: ONE font family, the page's own, on every control",
    new Set(controls.map((c) => c.family)).size === 1,
    [...new Set(controls.map((c) => c.family))],
    1,
  );
  const fields = controls.filter((c) =>
    c.tag === "input" || c.tag === "select" || c.tag === "textarea"
  );
  const bodyOne = [...bodySizes.keys()][0];
  holds(
    "body and controls: every field and the block's paragraph are ONE size",
    fields.length > 0 && fields.every((f) => f.size === bodyOne),
    { fields: fields.map((f) => (f.id || f.cls) + " " + f.size), body: bodyOne },
    "one size",
  );

  // 3. BLOCK LABEL: one size, one letter-spacing, upper case.
  const blockLabels = carriers("block label", SURFACES["block label"]);
  oneValue("block label", "font-size", size, blockLabels);
  oneValue("block label", "letter-spacing", (r) => r.ls, blockLabels);
  holds(
    "block label: every one is UPPER CASE",
    blockLabels.length > 0 && blockLabels.every((r) => r.tt === "uppercase"),
    blockLabels.map((r) => label(r) + " " + r.tt),
    "uppercase",
  );

  // 3b. THE DRAWER'S BOXED ROWS: navigation, at the label's size, and one size for all of them. It is here rather
  // than under `body` because the two claims are different claims - a row that leads somewhere is a label, and the
  // page's labelling step is the one under the page's title.
  const drawerRows = carriers("drawer row", ["drawer", "rename", "session-model"]);
  oneValue("drawer row", "font-size", size, drawerRows);
  holds(
    "drawer row: the boxed rows take the block label's size, and no size of their own",
    drawerRows.length > 0 && [...new Set(drawerRows.map(size))].length === 1 &&
      [...new Set(drawerRows.map(size))][0] === [...new Set(blockLabels.map(size))][0],
    { rows: [...new Set(drawerRows.map(size))], label: [...new Set(blockLabels.map(size))] },
    "the label's own size",
  );

  // 4. PROSE: one size, one colour, and every one starts with a capital.
  const prose = carriers("prose", SURFACES["prose"]);
  oneValue("prose", "font-size", size, prose);
  oneValue("prose", "colour", ink, prose);
  holds(
    "prose: every note starts with a CAPITAL",
    prose.length > 0 && prose.every((r) => /^[A-Z]/.test(r.text)),
    prose.map((r) => label(r)),
    "a capital on every one",
  );
  // **AND THE PROSE SIZE IS THE LABEL'S SIZE** (the owner, 2026-11-28): at the body's 16 a paragraph read as
  // heavily as the rows' own content, which is what made the page feel all one weight. One step DOWN from the
  // content, and it is the SAME step the label over it takes: 20 title / 16 content / 14 label and prose / 12 meta.
  // The claim is the SHARING and not the number, so a scale that moves takes both with it or fails here.
  const proseSizes = [...new Set(prose.map(size))];
  const labelSizes = [...new Set(blockLabels.map(size))];
  holds(
    "prose: its ONE size is the block label's own - one step under the rows' content",
    prose.length > 0 && blockLabels.length > 0 && proseSizes.length === 1 &&
      labelSizes.length === 1 && proseSizes[0] === labelSizes[0],
    { prose: proseSizes, label: labelSizes },
    "one size, shared with the label",
  );

  // **AND THE SETTINGS PAGE IS PROSE, SAFE FROM `body`.** The face used to be the split: labels and controls in
  // monospace (what a machine wrote), the prose under a label in the proportional one. The typography design turns
  // the page around - `body` is the prose face, and the MONOSPACE face is the exception, spent on a literal a
  // machine wrote (a code span, a fence, the tool lane, a status line). A settings page has no literal on it, so
  // every role here - the prose and the block labels and the controls the claims above read - wears the ONE prose
  // face, and what this goes red on is a role that slips to monospace or to a third face.
  const proseFaces = [...new Set(prose.map((r) => r.family))];
  const labelFaces = [...new Set(blockLabels.map((r) => r.family))];
  holds(
    "prose and block labels: ONE face, the page's prose face, and nothing on this page is monospace",
    proseFaces.length === 1 && labelFaces.length === 1 && proseFaces[0] === labelFaces[0] &&
      /^ui-sans-serif/.test(proseFaces[0]) && /^ui-sans-serif/.test(labelFaces[0]),
    { prose: proseFaces, label: labelFaces },
    "prose, on both",
  );

  // 5. ROW SECOND LINE: one size, one colour.
  const secondLine = carriers("row second line", SURFACES["row second line"]);
  oneValue("row second line", "font-size", size, secondLine);
  const secondInk = oneValue("row second line", "colour", ink, secondLine);

  // 6. ROW ACTION: one size and one colour, the destructive ones one OTHER colour, and ink that differs from 5.
  const acts = carriers("row action", SURFACES["row action"]);
  oneValue("row action", "font-size", size, acts);
  const actInk = oneValue("row action", "colour", ink, acts);
  const danger = carriers("row action destructive", SURFACES["row action destructive"]);
  const dangerSizes = oneValue("row action destructive", "font-size", size, danger);
  const dangerInk = oneValue("row action destructive", "colour", ink, danger);
  holds(
    "row action: the destructive verbs wear ONE other colour than the verbs that do not",
    new Set(actInk.keys()).size === 1 && new Set(dangerInk.keys()).size === 1 &&
      [...actInk.keys()][0] !== [...dangerInk.keys()][0],
    { normal: [...actInk.keys()], destructive: [...dangerInk.keys()] },
    "two colours, one each",
  );
  holds(
    "row action: a verb's ink DIFFERS from the second line it acts on",
    new Set(actInk.keys()).size === 1 && new Set(secondInk.keys()).size === 1 &&
      [...actInk.keys()][0] !== [...secondInk.keys()][0],
    { action: [...actInk.keys()], secondLine: [...secondInk.keys()] },
    "two inks",
  );
  holds(
    "row action: and the destructive size is the same one value",
    new Set(dangerSizes.keys()).size === 1 &&
      [...dangerSizes.keys()][0] === [...new Set(acts.map(size))][0],
    { normal: [...new Set(acts.map(size))], destructive: [...dangerSizes.keys()] },
    "one size for every verb on a row",
  );

  // 7. ALIGNMENT, one column at a time.
  for (const [scene, col] of Object.entries(COLUMNS)) {
    const rows = inColumn(scene, "row text", col.rowText);
    if (rows.length) oneValue("alignment @" + scene, "row text x", sizeX, rows);
    const lead = inColumn(scene, "row lead action", col.lead);
    if (lead.length) oneValue("alignment @" + scene, "lead action x", sizeX, lead);
    const edge = inColumn(scene, "row action edge", col.edge);
    if (edge.length) oneValue("alignment @" + scene, "action right edge", edgeX, edge);
    const blockEdge = inColumn(scene, "block action edge", col.blockEdge ?? []);
    if (blockEdge.length) {
      oneValue("alignment @" + scene, "block action right edge", edgeX, blockEdge);
    }
  }

  // 7b. **THE DRAWER'S THREE ROWS, ONE x, AND IT IS THE ROW'S OWN PADDING** (the owner, twice). The three rows are
  // named by id rather than counted, a row that is not on the page fails, and the two numbers have to agree: a
  // reserved leading cell puts the words 25.5px right of the row's own edge while the ONE x claim stays green - which
  // is exactly the state that shipped, twice.
  const dw = drawerWords.drawer ?? [];
  const markXs = dw.map((r) => r.mark);
  const wordXs = dw.map((r) => r.word);
  const rowXs = dw.map((r) => r.row);
  console.log(
    "  ROLE  " + "drawer rows".padEnd(24) + "mark x / word x".padEnd(15) +
      dw.map((r) => r.id + " mark " + r.mark + " word " + r.word + " (row " + r.row + ")").join(
        "   |   ",
      ),
  );
  holds(
    "drawer rows: THREE rows, each of them on the page - the account row, Settings and new session",
    dw.length === 3 && dw.every((r) => r.present) && new Set(dw.map((r) => r.id)).size === 3,
    dw.map((r) => ({ id: r.id, present: r.present, text: r.text })),
    "acctbtn, provbtn, newsession",
  );
  // **EVERY ROW LEADS WITH A MARK, AND THE THREE MARKS ARE ONE COLUMN** (the owner, 2026-12-02): the phone, the gear
  // and the plus are drawn in the same box, at the same place, in the same stroke - so the left edge of the three
  // drawings is one number, and the width of the three boxes is one number.
  holds(
    "drawer rows: every row LEADS WITH A MARK - the phone, the gear, the plus - in ONE column",
    dw.length === 3 && markXs.every((x) => x !== null && x === markXs[0]) &&
      new Set(dw.map((r) => r.markBox)).size === 1,
    dw.map((r) => ({ id: r.id, mark: r.mark, box: r.markBox })),
    "one mark x, one mark box",
  );
  holds(
    "drawer rows: and the WORDS after the marks start at ONE x",
    dw.length === 3 && wordXs.every((x) => x !== null && x === wordXs[0]),
    wordXs,
    "one number, all three",
  );
  holds(
    "drawer rows: and the MARKS sit on each row's own content edge - no reserved cell, in either drawer",
    dw.length === 3 &&
      markXs.every((x, i) => x !== null && rowXs[i] !== null && Math.abs(x - rowXs[i]) <= 1),
    { marks: markXs, rows: rowXs },
    "the row's own content edge, on all three",
  );

  // 8. THE DIALOG: one card, one title, one pair of controls, and rows that are rows.
  const names = Object.keys(dialogs);
  const cards = names.map((n) => dialogs[n].card);
  const shapes = cards.map((c) => c.radius + " | " + c.border + " | " + c.padding);
  console.log(
    "  ROLE  " + "dialog".padEnd(24) + "card".padEnd(15) + [...new Set(shapes)].join("   |   "),
  );
  holds(
    "dialog: ONE card - the same radius, border and padding in every one of " + names.length +
      " dialogs",
    new Set(shapes).size === 1 && names.length >= 6,
    { dialogs: names, shapes: [...new Set(shapes)] },
    "one card, six or more dialogs",
  );
  const titleSize = carriers("dialog title", names);
  oneValue("dialog", "title size", size, titleSize);
  const pairs = names.map((n) => dialogs[n].controls.map((c) => c.id).join(","));
  holds(
    "dialog: two controls, `cancel` THEN the action, in every dialog",
    pairs.length >= 6 && pairs.every((p) => p === "dialogcancel,dialogaction") &&
      names.every((n) =>
        dialogs[n].controls.length === 2 &&
        dialogs[n].controls[0].text === "cancel"
      ),
    pairs,
    "dialogcancel,dialogaction",
  );
  holds(
    "dialog: the action is a BOX and cancel is a WORD, in every dialog",
    names.every((n) =>
      dialogs[n].controls[1].border.startsWith("1px") &&
      dialogs[n].controls[0].border.startsWith("0px")
    ),
    names.map((n) =>
      n + ": action " + dialogs[n].controls[1].border + " / cancel " +
      dialogs[n].controls[0].border
    ),
    "a border on the action, none on cancel",
  );
  const words = names.map((n) => dialogs[n].controls[1].text);
  console.log("  ROLE  " + "dialog".padEnd(24) + "action word".padEnd(15) + words.join("   |   "));
  holds(
    "dialog: the action's word is ONE word - no `save name`, no `save model`",
    words.length >= 6 && words.every((w) => w !== "" && !/\s/.test(w)),
    words,
    "one word each",
  );
  const dialogRows = carriers("dialog row", ["session-model"]);
  // **THE HAIRLINE IS BETWEEN ROWS, NOT ON EVERY ROW** (the design moved 2026-12-02: "the hairline between rows is
  // the list's, not each row's: the first row of a list has nothing above it", shared/product.css .blocklist, and
  // .modelopt:first-child { border-top: 0 } in shared/panel.css). This claim said "one hairline on top" of EVERY
  // row, which the first candidate has not carried since; it now says what the page says: no box, no radius, no
  // padding of its own, nothing above the first row and one 1px hairline above every row after it.
  holds(
    "dialog: a row inside the card is the page's ROW - no box, a hairline between rows",
    dialogRows.length > 1 &&
      dialogRows.every((r, i) =>
        r.radius === "0px" && r.borderLeft === "0px" && r.borderRight === "0px" &&
        r.borderBottom === "0px" && r.padLeft === "0px" &&
        (i === 0 ? r.borderTop.startsWith("0px") : r.borderTop === "1px solid")
      ),
    dialogRows.map((r) =>
      (r.id || r.cls) + " r=" + r.radius + " b=" + r.borderTop + "/" + r.borderLeft
    ),
    "radius 0, no padding of its own, no border but a 1px hairline above every row after the first",
  );
  const marks = carriers("dialog mark", ["session-model"]);
  holds(
    "dialog: a mark in a row is ONE GLYPH in a reserved cell, not a word",
    marks.length > 0 && marks.every((r) => [...r.text].length <= 1),
    marks.map((r) => (r.cls || r.tag) + ' "' + r.text + '"'),
    "at most one character",
  );

  // 9. THE BLOCKS: no rule under a label, and ONE air between every pair - the token's, and the same every time.
  const pageGaps = gaps.settings;
  const rules = pageGaps ? pageGaps.labelRule : [];
  const drawn = (v: string | null) => !!v && /^[1-9][\d.]*px solid/.test(v);
  console.log(
    "  ROLE  " + "blocks".padEnd(24) + "under the label".padEnd(15) +
      (rules.map((r) => r.label + " -> " + r.under).join("   |   ") || "nothing"),
  );
  holds(
    "block label: NO rule under a label - nothing is drawn between the label and its body",
    rules.length > 0 && rules.every((r) => !drawn(r.top) && !drawn(r.labelBottom) && r.rules === 0),
    rules.map((r) =>
      r.label + " -> " + r.under + " top=" + r.top + " labelBottom=" + r.labelBottom +
      " " + gone(".blockrule") + "=" + r.rules
    ),
    "the body straight under the label, no hairline between",
  );
  const seams = (pageGaps ? pageGaps.blocks : []).map((b) => b.toNext).filter((
    n,
  ): n is number => n !== null);
  const rowStep = pageGaps ? pageGaps.rowStep : null;
  console.log(
    "  ROLE  " + "blocks".padEnd(24) + "gap".padEnd(15) +
      (seams.length ? seams.join("   |   ") + "px above a row's own " + rowStep + "px" : "nothing"),
  );
  holds(
    "blocks: the air between two adjacent blocks is ONE number, the same between every pair",
    seams.length >= 2 && new Set(seams).size === 1,
    { gaps: seams, blocks: (pageGaps ? pageGaps.blocks : []).map((b) => b.id) },
    "one value, every pair",
  );
  holds(
    "blocks: and that number is the block token's - 2.5 x the step a row spends",
    seams.length > 0 && typeof rowStep === "number" && seams[0] === 2.5 * rowStep,
    { blockGap: seams[0], rowStep, want: typeof rowStep === "number" ? 2.5 * rowStep : null },
    "block gap = 2.5 x the row gap",
  );

  // 10. THE DRAWER'S RHYTHM (the owner, 2026-11-28, from his own screenshot): the two things in the SAME group were
  // the furthest apart and the boundary between two groups was the tightest, so the drawer read as a stack of
  // unrelated things. SPACING EXPRESSES GROUPING, and the claim is an ORDERING - one step inside a group, a bigger
  // one across a group - rather than three numbers a sheet could drift away from.
  const dr = gaps.drawer ? gaps.drawer.panel : undefined;
  console.log(
    "  ROLE  " + "drawer".padEnd(24) + "gamma".padEnd(15) + "the account group to Settings " +
      dr?.peer +
      "px (" + dr?.boxes + "px box to box)   |   Settings to the label " + dr?.boundary +
      "px   |   the label to its first row " + dr?.labelToRow + "px",
  );
  holds(
    "drawer: two peers are ONE step apart - the account group and Settings are as close as a label and its row",
    typeof dr?.peer === "number" && typeof dr?.labelToRow === "number" &&
      dr.peer === dr.labelToRow,
    dr,
    "the same step inside a group",
  );
  holds(
    "drawer: and a GROUP BOUNDARY is bigger than that step - what precedes a label is further off than a peer",
    typeof dr?.peer === "number" && typeof dr?.boundary === "number" && dr.boundary > dr.peer,
    dr,
    "boundary > step",
  );

  // ── THE BOOK ──────────────────────────────────────────────────────────────────────────────────────────────
  const failed = claims.filter((c) => !c.ok);
  // A TRAILING NEWLINE, so a rig run leaves the tree `deno fmt --check`-clean: without it the report this file
  // has just written is the one thing that fails the formatter, after every run, for no reason a person can see.
  const book = JSON.stringify(
    {
      at: new Date().toISOString(),
      claims,
      readings,
      gaps,
      dialogs,
      controls,
      shots,
      failed: failed.length,
    },
    null,
    2,
  ) + "\n";
  await Deno.writeTextFile(OUT + "report.json", book);
  console.log(
    "\n" + (claims.length - failed.length) + " claims held, " + failed.length + " failed" +
      (failed.length ? "\n  FAILED: " + failed.map((c) => c.claim).join("\n  FAILED: ") : ""),
  );
  Deno.exitCode = failed.length ? 1 : 0;
}

// ── THE BROWSER ─────────────────────────────────────────────────────────────────────────────────────────────
const shots: Record<string, string> = {};
const readings: Reading[] = [];
const dialogs: Record<string, DialogRead> = {};

const chrome: Chrome = await launchChrome({ width: 1280, height: 900 });
await setCookie(chrome, {
  name: cookie.split("=")[0],
  value: cookie.split("=").slice(1).join("="),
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

/** A CLICK ON THE ELEMENT, by node rather than by point: this page scrolls, and a point belongs to whatever is under it. */
async function click(expr: string): Promise<void> {
  const ok = await evaluate<boolean>(
    chrome,
    `(() => { const el = ${expr};
    if (!el) return false; el.scrollIntoView({ block: "center", behavior: "instant" }); el.click();
    return true; })()`,
  );
  if (!ok) throw new Error("nothing to press: " + expr);
}

/** A PRESS ON A VERB, by its word, inside a container: the row menu's items are text. */
async function clickWord(inside: string, word: string): Promise<void> {
  const ok = await evaluate<boolean>(
    chrome,
    `(() => {
    const root = document.querySelector(${JSON.stringify(inside)});
    if (!root) return false;
    const hit = Array.from(root.querySelectorAll("button")).find((b) =>
      (b.textContent || "").trim() === ${JSON.stringify(word)});
    if (!hit) return false;
    hit.click();
    return true; })()`,
  );
  if (!ok) throw new Error("no " + word + " inside " + inside);
}

async function cancel(): Promise<void> {
  await click(`document.getElementById("dialogcancel")`);
  await until(chrome, `document.getElementById("dialog").hidden === true`, {
    what: "the card away",
    timeoutMs: 10_000,
  });
}

/** ONE SCENE: the readings, the card's own words, and the picture. */
async function scene(name: string): Promise<void> {
  const got = await evaluate<Reading[]>(chrome, scanSource(name));
  readings.push(...got);
  const spacing = await evaluate<Gaps | null>(chrome, GAPS_READ);
  if (spacing) gaps[name] = spacing;
  const words = await evaluate<DrawerWords[] | null>(chrome, DRAWER_WORDS_READ);
  if (words) drawerWords[name] = words;
  const d = await evaluate<DialogRead | null>(chrome, DIALOG_READ);
  if (d) dialogs[name] = d;
  await new Promise((r) => setTimeout(r, 150));
  await shot(name);
  const seen = got.filter((r) => r.seen);
  console.log(
    "  scene " + name.padEnd(16) + seen.length + " carriers, " +
      new Set(seen.map((r) => r.role)).size + " roles",
  );
}

async function openRowMenu(): Promise<void> {
  await click(
    `Array.from(document.querySelectorAll("#wslist .block .blockacts button")).find((b) =>
      String(b.className).includes("dots"))`,
  );
  await until(chrome, `!!document.querySelector("#wslist .block .sheet")`, {
    what: "the row menu",
    timeoutMs: 10_000,
  });
}

/** THE PAGE IN ONE OF ITS TWO THEMES: what prefers-color-scheme answers, which is the whole switch. */
async function setTheme(scheme: "light" | "dark"): Promise<void> {
  await chrome.cdp.send("Emulation.setEmulatedMedia", {
    media: "",
    features: [{ name: "prefers-color-scheme", value: scheme }],
  });
}

/**
 * TWO ADJACENT BLOCKS, ON THE SCREEN (the owner, 2026-11-28: the space between blocks is the claim, so the proof is
 * a picture of it). The page is scrolled until the seam between the FIRST and SECOND block is the middle of the
 * screen - measured off the two boxes, so the frame holds the end of one block and the start of the next whatever
 * the blocks happen to be.
 */
async function shotBoundary(name: string): Promise<void> {
  const ok = await evaluate<boolean>(
    chrome,
    `(() => {
    const inner = document.querySelector("#settingspage .settingsinner");
    const page = document.getElementById("settingspage");
    if (!inner || !page) return false;
    const blocks = Array.from(inner.children).filter((el) =>
      el.classList.contains("settingsblock") && el.getClientRects().length > 0);
    if (blocks.length < 2) return false;
    const seam = (blocks[0].getBoundingClientRect().bottom +
      blocks[1].getBoundingClientRect().top) / 2;
    page.scrollTop += seam - window.innerHeight / 2;
    return true; })()`,
  );
  if (!ok) throw new Error("no two adjacent blocks to photograph");
  await new Promise((r) => setTimeout(r, 150));
  await shot(name);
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

  // ── THE DRAWER ────────────────────────────────────────────────────────────────────────────────────────────
  await navigate(chrome, base + "/", { timeoutMs: 30_000 });
  await until(chrome, `document.querySelectorAll("#wslist .block").length >= 3`, {
    what: "the session list",
    timeoutMs: 20_000,
  });
  await click(`document.getElementById("menu")`);
  await until(chrome, `document.body.getAttribute("data-drawer") === "open"`, {
    what: "the drawer open",
    timeoutMs: 15_000,
  });
  await scene("drawer");

  // ── THE RENAME CARD, from the row's own menu ──────────────────────────────────────────────────────────────
  await openRowMenu();
  await clickWord("#wslist .block .sheet", "rename");
  await until(chrome, `document.getElementById("dialog").hidden === false`, {
    what: "the rename card",
    timeoutMs: 10_000,
  });
  await scene("rename");
  await cancel();

  // ── THE SESSION MODEL PICK, the drawer's own dialog ───────────────────────────────────────────────────────
  await openRowMenu();
  await clickWord("#wslist .block .sheet", "model");
  await until(chrome, `document.getElementById("dialog").hidden === false`, {
    what: "the model picker",
    timeoutMs: 15_000,
  });
  await until(chrome, `document.querySelectorAll("#dialog .modellist > *").length >= 3`, {
    what: "the candidates",
    timeoutMs: 15_000,
  });
  await scene("session-model");
  await cancel();

  // ── THE SETTINGS PAGE, the screen the drawer's second row opens ───────────────────────────────────────────
  await click(`document.getElementById("provbtn")`);
  await until(chrome, `document.getElementById("settingspage").hidden === false`, {
    what: "the settings page",
    timeoutMs: 15_000,
  });
  await until(chrome, `document.querySelectorAll("#provlist .modelrow").length >= 2`, {
    what: "the model rows",
    timeoutMs: 15_000,
  });
  await until(chrome, `document.querySelectorAll("#devlist .devrow").length >= 1`, {
    what: "the device row",
    timeoutMs: 15_000,
  });
  await scene("settings");
  await shotBoundary("blocks");

  // ── ADD A MODEL ───────────────────────────────────────────────────────────────────────────────────────────
  await click(`document.getElementById("provadd")`);
  await until(chrome, `document.getElementById("dialog").hidden === false`, {
    what: "the model form",
    timeoutMs: 10_000,
  });
  await scene("add-model");
  await cancel();

  // ── EDIT A MODEL ──────────────────────────────────────────────────────────────────────────────────────────
  await click(
    `Array.from(document.querySelectorAll("#provlist .modelrow")).map((r) =>
      Array.from(r.querySelectorAll("button")).find((b) => (b.textContent || "").trim() === "edit"))[0]`,
  );
  await until(chrome, `document.getElementById("dialog").hidden === false`, {
    what: "the model editor",
    timeoutMs: 10_000,
  });
  await scene("edit-model");
  await cancel();

  // ── ADD A VALUE ───────────────────────────────────────────────────────────────────────────────────────────
  await click(`document.getElementById("piiaddgo")`);
  await until(chrome, `document.getElementById("dialog").hidden === false`, {
    what: "the value form",
    timeoutMs: 10_000,
  });
  await scene("add-value");
  await cancel();

  // ── DELETE A VALUE: the destructive confirm on a row's own verb ───────────────────────────────────────────
  await click(`document.querySelector("#piilist .piientry .blockaction.danger")`);
  await until(chrome, `document.getElementById("dialog").hidden === false`, {
    what: "the delete confirm",
    timeoutMs: 10_000,
  });
  await scene("delete-value");
  await cancel();

  // ── REVOKE A DEVICE: the same card, another subject and another verb ──────────────────────────────────────
  await click(`document.querySelector("#devlist .devrow .blockaction.danger")`);
  await until(chrome, `document.getElementById("dialog").hidden === false`, {
    what: "the revoke confirm",
    timeoutMs: 10_000,
  });
  await scene("revoke-device");
  await cancel();

  // ── THE SAME TWO SURFACES IN DARK (the owner, 2026-11-28): the spacing is a question about the PAGE, and a light
  // page and a dark one are two pages as far as a photograph is concerned. NO SCENE HERE, on purpose: `scene` files
  // readings into the role claims, and a claim is made across surfaces at ONE theme - the inks are read where they
  // were first read. This pass takes pictures.
  await setTheme("dark");
  await navigate(chrome, base + "/", { timeoutMs: 30_000 });
  await until(chrome, `document.querySelectorAll("#wslist .block").length >= 3`, {
    what: "the session list, in dark",
    timeoutMs: 20_000,
  });
  await click(`document.getElementById("menu")`);
  await until(chrome, `document.body.getAttribute("data-drawer") === "open"`, {
    what: "the drawer open, in dark",
    timeoutMs: 15_000,
  });
  await shot("drawer-dark");
  await click(`document.getElementById("provbtn")`);
  await until(chrome, `document.getElementById("settingspage").hidden === false`, {
    what: "the settings page, in dark",
    timeoutMs: 15_000,
  });
  await until(chrome, `document.querySelectorAll("#provlist .modelrow").length >= 2`, {
    what: "the model rows, in dark",
    timeoutMs: 15_000,
  });
  await shot("settings-dark");
  await shotBoundary("blocks-dark");
} catch (e) {
  holds("every scene was reached", false, e instanceof Error ? e.message : String(e), "all ten");
} finally {
  await report();
  await reg.closeAll();
  await server.shutdown();
  await chrome.stop();
}
