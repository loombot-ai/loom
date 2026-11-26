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
 *   2  body and controls   one font-size; every text-entry control and every boxed drawer row equals it, and no
 *                          control anywhere is left on a size that is not one of the page's four tokens (the
 *                          user agent's own font is the defect that half exists for)
 *   3  block label         one font-size, one letter-spacing, upper case
 *   4  prose               the note under a block label: one font-size, one colour, and ONE case rule - every
 *                          one starts with a capital
 *   5  row second line     one font-size, one colour
 *   6  row action          one font-size and one colour for the verbs that act on a row or a list; one OTHER
 *                          colour for the ones that take something away; and the action's ink differs from the
 *                          ink of the line it acts on (5)
 *   7  alignment           per surface: every row's text starts at ONE x, every row's leading action's left edge
 *                          is ONE x, and every action's right edge is ONE x
 *   8  dialog              every dialog is ONE card (radius, border, padding), ONE title size, the same two
 *                          controls in one order (cancel, then the action), the action boxed, and the action's
 *                          word ONE word; AND a row inside a dialog is the page's ROW - no box of its own, and
 *                          a mark that is one GLYPH in a reserved cell rather than a word
 *
 * WHAT IS MEASURED, AND WHERE. `getComputedStyle` on the rendered page at 390x844, in the settings page, in the
 * drawer, and in EVERY dialog the product has - rename, the session model pick, add a model, add a value, a
 * delete confirm and a device revoke. A role's size/colour claims are about the PRODUCT, so they are judged
 * across every surface that carries that role; ALIGNMENT is judged per surface, because two surfaces are two
 * columns and an x cannot be shared between them.
 *
 * WHAT IS NOT CLAIMED, deliberately, so the list above is not read as complete: a row's own CONTENT line (a
 * model's name, a value's name, a session's name) has no role here and is not judged; the drawer's strip of row
 * actions (`.acts > .act`) belongs to the drawer's own grammar; and `revoke all` is judged as a LIST action and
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
 * About a minute. It needs a REAL CHROME (`CHROME=/path` overrides) and no port, so it is not in
 * `deno task check`. It writes `test/browser-test/evidence-role-gate/report.json` and eight PNGs beside it, and
 * it EXITS NON-ZERO when a role has more than one value - which is the whole point of it.
 */
import {
  type Chrome,
  evaluate,
  launchChrome,
  navigate,
  screenshot,
  setCookie,
  until,
} from "./cdp.ts";
import { AUTH, sessionCookie } from "../../tests/authed.ts";
import { join } from "@std/path";
import { Registry } from "../../loombot/registry.ts";
import { parseLoombotArgv, serveRegistry, sessionOptionsFor } from "../../loombot/serve.ts";
import { writeConfig } from "../../loom/providers/config.ts";

const OUT = new URL("./evidence-role-gate/", import.meta.url).pathname;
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
  // 2. BODY TEXT AND CONTROLS: the drawer's boxed rows, the form's fields, and the block's paragraph
  ["body", "#panel .open"],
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
  ["row second line", "#wslist .wsrow .about"],
  ["row second line", "#piilist .piishapes"],
  ["row second line", "#devlist .devrowmeta"],
  ["row second line", "#dialog .modeloptmeta"],
  // 6. A ROW'S ACTION - and which of them takes something away is the page's own class, not a guess
  ["row action", "#provlist .modelact:not(.modeldel)"],
  ["row action", "#piilist .piirowedit"],
  ["row action", "#provadd"],
  ["row action", "#piiaddgo"],
  ["row action", "#devrevokeall"],
  ["row action destructive", "#provlist .modeldel"],
  ["row action destructive", "#piilist .piirowdel"],
  ["row action destructive", "#devlist .devrowdel"],
  // 7. ALIGNMENT: a row's text, and an action's own left edge (its box, not its word)
  ["row text", "#provlist .modeltext"],
  ["row text", "#piilist .piiname"],
  ["row text", "#devlist .devrowname"],
  ["row text", "#panel .open .rowtext"],
  ["row text", "#panel .open .acctlabel"],
  ["row text", "#dialog .modeloptname"],
  ["row lead action", "#provlist .modelact:not(.modeldel)"],
  ["row lead action", "#piilist .piirowedit"],
  ["row action edge", "#provlist .modeldel"],
  ["row action edge", "#piilist .piirowdel"],
  ["row action edge", "#devlist .devrowdel"],
  ["row action edge", "#provadd"],
  ["row action edge", "#piiaddgo"],
  ["row action edge", "#devrevokeall"],
  ["drawer row", "#panel .open"],
  // 8. THE DIALOG
  ["card", "#dialog .dialogcard"],
  ["dialog title", "#dialog .dialogtitle"],
  ["dialog cancel", "#dialog #dialogcancel"],
  ["dialog action", "#dialog #dialogaction"],
  ["dialog row", "#dialog .modellist > *"],
  ["dialog mark", "#dialog .modeloptuse, #dialog .modelpick"],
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
  const acts = document.getElementById("dialogacts");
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
    marks: Array.from(card.querySelectorAll(".modeloptuse, .modelpick")).map((m) => ({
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
const COLUMNS: Record<string, { rowText: string[]; lead: string[]; edge: string[] }> = {
  settings: {
    rowText: ["#provlist .modeltext", "#piilist .piiname", "#devlist .devrowname"],
    lead: ["#provlist .modelact:not(.modeldel)", "#piilist .piirowedit"],
    edge: [
      "#provlist .modeldel",
      "#piilist .piirowdel",
      "#devlist .devrowdel",
      "#provadd",
      "#piiaddgo",
      "#devrevokeall",
    ],
  },
  drawer: {
    rowText: ["#panel .open .rowtext", "#panel .open .acctlabel"],
    lead: [],
    edge: [],
  },
  "session-model": {
    rowText: ["#dialog .modeloptname"],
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
    "body and controls: every field, every boxed drawer row and the block's paragraph are ONE size",
    fields.length > 0 && fields.every((f) => f.size === bodyOne),
    { fields: fields.map((f) => (f.id || f.cls) + " " + f.size), rows: bodyOne },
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
  }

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
  holds(
    "dialog: a row inside the card is the page's ROW - no box, one hairline on top",
    dialogRows.length > 0 &&
      dialogRows.every((r) =>
        r.radius === "0px" && r.borderLeft === "0px" && r.borderRight === "0px" &&
        r.borderBottom === "0px" && r.borderTop === "1px solid" && r.padLeft === "0px"
      ),
    dialogRows.map((r) =>
      (r.id || r.cls) + " r=" + r.radius + " b=" + r.borderTop + "/" + r.borderLeft
    ),
    "radius 0, a 1px hairline on top and no other border, no padding of its own",
  );
  const marks = carriers("dialog mark", ["session-model"]);
  holds(
    "dialog: a mark in a row is ONE GLYPH in a reserved cell, not a word",
    marks.length > 0 && marks.every((r) => [...r.text].length <= 1),
    marks.map((r) => (r.cls || r.tag) + ' "' + r.text + '"'),
    "at most one character",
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
    `Array.from(document.querySelectorAll("#wslist .wsrow .acts button")).find((b) =>
      String(b.className).includes("dots"))`,
  );
  await until(chrome, `!!document.querySelector("#wslist .wsrow .sheet")`, {
    what: "the row menu",
    timeoutMs: 10_000,
  });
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
  await until(chrome, `document.querySelectorAll("#wslist .wsrow").length >= 3`, {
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
  await clickWord("#wslist .wsrow .sheet", "rename");
  await until(chrome, `document.getElementById("dialog").hidden === false`, {
    what: "the rename card",
    timeoutMs: 10_000,
  });
  await scene("rename");
  await cancel();

  // ── THE SESSION MODEL PICK, the drawer's own dialog ───────────────────────────────────────────────────────
  await openRowMenu();
  await clickWord("#wslist .wsrow .sheet", "model");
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
  await click(`document.querySelector("#piilist .piientry .piirowdel")`);
  await until(chrome, `document.getElementById("dialog").hidden === false`, {
    what: "the delete confirm",
    timeoutMs: 10_000,
  });
  await scene("delete-value");
  await cancel();

  // ── REVOKE A DEVICE: the same card, another subject and another verb ──────────────────────────────────────
  await click(`document.querySelector("#devlist .devrow .devrowdel")`);
  await until(chrome, `document.getElementById("dialog").hidden === false`, {
    what: "the revoke confirm",
    timeoutMs: 10_000,
  });
  await scene("revoke-device");
  await cancel();
} catch (e) {
  holds("every scene was reached", false, e instanceof Error ? e.message : String(e), "all ten");
} finally {
  await report();
  await reg.closeAll();
  await server.shutdown();
  await chrome.stop();
}
