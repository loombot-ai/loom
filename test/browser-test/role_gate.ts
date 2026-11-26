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
 * names the element and not just the number. EACH ROLE'S CARRIERS ARE THE PAGE'S CLASSES, every selector is
 * counted, and a selector that matched NOTHING fails by name (`ROLES` says why the list is classes now):
 *
 *   1  page title          one font-size, one weight, one colour
 *   2  body and controls   the fields' one font-size, taken by every text-entry control on the page; and no
 *                          control anywhere is left on a size that is not one of the page's four tokens (the
 *                          user agent's own font is the defect that half exists for). The drawer's boxed rows are
 *                          NOT here: they are navigation and they take the label's size (role 3b)
 *   2b field label         the label over a field: the label's own size, one voice with the block label
 *   3  block label         one font-size, one letter-spacing, upper case, and NO RULE of its own, so nothing is
 *                          drawn between a label and the body under it
 *   3b drawer row          every boxed row of the drawer: one font-size, and it is the block label's
 *   4  prose               the note under a block label - and EVERY prose line of the traces block, which is
 *                          where this role used to stop short: one font-size, one colour, ONE case rule (every
 *                          one starts with a capital) and its size IS the label's, one step under the rows'
 *   4b state line          what the SERVER says about a state - a refusal, the answer to a press, the daemon's
 *                          note: one font-size, and it is ONE STEP UNDER prose. The two are never one size, and
 *                          that difference is the claim (a state line drifting up to prose's is the defect a
 *                          block with two prose sizes is made of)
 *   4c switch row          the traces consent: a row because a person presses it, at the PROSE's size because
 *                          its words are a sentence - and its mark is the page's, not the browser's
 *   4d mark                every mark on the page: at most ONE character, in a reserved 1em cell, in ONE ink
 *   5  row second line     one font-size, one colour
 *   6  row action          one font-size and one colour for the verbs that act on a row or a list; one OTHER
 *                          colour for the ones that take something away - `Stop loom` is one of them, and it
 *                          was the only destructive press on the page this rig could not see; and the action's
 *                          ink differs from the ink of the line it acts on (5)
 *   7  alignment           per surface: every row's text starts at ONE x, every row's leading action's left edge
 *                          is ONE x, and every action's right edge is ONE x
 *   8  dialog              every dialog is ONE card (radius, border, padding), ONE title size, the same two
 *                          controls in one order (cancel, then the action), the action boxed, and the action's
 *                          word ONE word; AND a row inside a dialog is the page's ROW - no box of its own, and
 *                          a mark that is one GLYPH in a reserved cell rather than a word
 *   9  blocks              the air between two adjacent blocks is ONE number, and that number is the block
 *                          token's: 2.5 x the step a row spends (the row gap), so a boundary is not a row
 *   10 drawer gamma        two rows in ONE GROUP are ONE step apart, and a group BOUNDARY is BIGGER than that
 *                          step - an ORDERING rather than three numbers a sheet could drift away from
 *   11 the case            the page's THREE case layers (`shared/type_scale.ts`), one claim each, with every
 *                          carrier found BY CLASS: a block label is UPPER; a row in a THING's place is
 *                          Capitalised and never opens with a press verb; a label in an ACTION's place - a row, a
 *                          press, or a dialog's title that names the action - is lower case
 *
 * **AND ONE CLAIM THAT IS NOT A ROLE AT ALL: THE CENSUS** (2026-11-28, and it is the answer to "the gate was
 * true and useless"). A role list is still written by hand, so the rig also walks the RENDERED page and reports
 * every visible line that wears NO role - the ones it names, by element, in a `LOOSE` line. A line nobody
 * classified is how four prose lines, a fold and a browser checkbox came to sit in a block the report called
 * consistent: they were not in anybody's carrier list, so nothing measured them and nothing said so.
 *
 * WHAT IS MEASURED, AND WHERE. `getComputedStyle` on the rendered page at 390x844, in the settings page, in the
 * drawer, and in EVERY dialog the product has - rename, the session model pick, add a model, edit a model, add
 * a value, a delete confirm, a device revoke and the daemon's own stop. A role's size/colour claims are about
 * the PRODUCT, so they are judged across every surface that carries that role; ALIGNMENT is judged per surface,
 * because two surfaces are two columns and an x cannot be shared between them.
 *
 * THE DOCUMENT IS THE DEV ONE, and that is a claim of its own (2026-11-28): this server is started CLOSEABLE,
 * and a closeable server serves the half of the bundle that draws the daemon's own control. The only document a
 * release serves has no `Stop loom` in it at all, so a rig that serves the release cannot judge the one press
 * on the page that ends the program.
 *
 * WHAT IS NOT CLAIMED, deliberately, so the list above is not read as complete: a row's own CONTENT line (a
 * model's name, a value's name, a session's name) is a `row text` carrier and is judged for ALIGNMENT only -
 * there is no one size for a name; the drawer's strip of row actions (`.acts > .act`) belongs to the drawer's
 * own grammar; and `revoke all` is judged as a LIST action and not as a destructive one, because its words were
 * asked for muted by the owner - a gate that reddened them would be arguing with a decision he made rather than
 * finding a defect.
 *
 * AND THE CASE'S OWN NON-CLAIMS, said out loud for the same reason: a row's own CONTENT (a session's name, a device's
 * name) is a value and not a label; the phone's row (`#acctgo`) prints an ADDRESS - data, so no case rule holds it;
 * a field's label (`session name`, `session model`) names neither a thing nor an action, which is why the dialog's
 * title claim judges ONLY a title whose first word is a press verb; and the one label that is a sentence (`Use loom
 * from your phone.`) is prose, which role 4 already holds to a capital.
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
 * `deno task check`. It writes `test/browser-test/evidence-role-gate/report.json` and FIFTEEN PNGs beside it -
 * the drawer, the settings page, two adjacent blocks and the TRACES block in LIGHT, the drawer and the page
 * again in DARK, and the eight dialogs - and it EXITS NON-ZERO when a role has more than one value, when a role's carrier matches no
 * element, or when a visible line wears no role at all. That last one is the point of it now.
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
// **AND THIS SERVER IS CLOSEABLE, WHICH IS WHAT PUTS THE DAEMON'S OWN PRESS ON THE PAGE** (2026-11-28):
// `closeable` is `prod !== true && close !== undefined` (loombot/routes.ts), and `page_assets.ts` serves the DEV
// half of the bundle to a closeable server - the document a developer is looking at, and the only one that
// DRAWS `Stop loom` (client/panel.js, `if (LOOM_DEV_ONLY) daemonBind()`). Without it this rig measured the
// release's page, where the control is absent, and the one destructive press on the page that no role names
// went unnoticed. The stub is a stub on purpose: what this rig presses is CANCEL, and a rig that could shut
// itself down would be measuring its own last frame.
const server = serveRegistry(reg, 0, {
  ...AUTH,
  scope: home,
  home,
  close: () => {},
});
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
 * THE CARRIERS OF EACH ROLE, AS THE PAGE'S OWN CLASSES.
 *
 * **IT WAS A LIST OF IDS, AND A LIST OF IDS ONLY PROVES THE IDS** (2026-11-28, from the owner's photograph of
 * the traces block). The prose role said `#modelhint` and `#piisaid`, measured both at 14px and declared the
 * page consistent - while the block under them held four more prose lines, a fold and a browser-drawn
 * checkbox, none of which was in the list. A gate whose carrier list is written by hand measures the hand.
 *
 * SO A ROLE IS A CLASS THE PAGE MARKS ELEMENTS WITH, and every carrier below is one:
 *
 *   - NOTHING HERE IS AN ID. An id is what a REQUEST fills (`consentstate`, `provlist`, a session's row) and
 *     what a redraw replaces; a class is what the SHEET draws, which is what a role claim is about. `.blocklab`,
 *     `.blocksaid`, `.modelact` are the page's own vocabulary and the stylesheet's own hooks, so a role's
 *     carrier list and the sheet's selectors are the same names.
 *   - A ROLE MAY HAVE MORE THAN ONE CLASS, because this page draws more than one row: a model's second line is
 *     `.modeloptmeta`, a device's is `.devrowmeta`, a session's is `.about`. What a role may NOT have is a
 *     hand-picked list of ELEMENTS.
 *   - A SURFACE ROOT STAYS (`#panel`), and one selector below is region-scoped by TAG: `#panel h2` is the
 *     drawer's heading, the drawer has exactly one, and a class added to it would be a marker whose rules the
 *     id selector `#panel h2` outranks - a class that does not mark anything is the same defect one layer up.
 *
 * A SELECTOR MAY BE SHARED BY TWO ROLES ON PURPOSE: `.modelpick` is a MARK (one glyph in a cell) and the
 * picker's row is where a mark is judged; the block's own paragraph is PROSE and the page's body size is
 * taken by its fields. The claims are different claims.
 *
 * **AND THE LIST IS NOT TRUSTED TO BE COMPLETE EITHER**: every selector below must MATCH at least one element
 * (a role that measured nothing has proved nothing), and `CENSUS_READ` walks the rendered page and names every
 * visible line that wears no role at all - which is the finding this gate could not make before, and the one
 * that let the traces block through.
 */
const ROLES: [role: string, sel: string][] = [
  // 1. THE PAGE TITLE
  ["page title", ".settingstitle"],
  // 2. BODY TEXT AND CONTROLS: the fields. **THE DRAWER'S BOXED ROWS ARE NOT HERE AND THEY ARE NOT BODY TEXT**
  // (the owner, 2026-11-28): they are navigation, so they take the LABEL size, and they are carried as
  // `drawer row` below - the carrier list said `body` for one day after the rows moved, which is how a green
  // gate can describe a page that no longer exists.
  ["body", ".provfield"],
  // 2b. THE LABEL OVER A FIELD: the small label voice, and nothing else's.
  ["field label", ".provlab"],
  // 3. THE BLOCK LABEL: the page's own labels, and the drawer's one heading
  ["block label", ".blocklab"],
  ["block label", "#panel h2"],
  // 4. THE PROSE UNDER A BLOCK LABEL - the note that says what a block is for, and the traces block's OWN
  // lines: the state, the directory it governs and the time the consent was given are prose a person reads,
  // so they wear .blocksaid like every other one. They used to be .provnote at the meta size, which is how
  // one block held two roles and neither was measured.
  ["prose", ".blocksaid"],
  ["prose", ".blockhint"],
  // 4b. THE STATE LINE: what the SERVER says about a state, and the one family on this page that is TOGGLED.
  // It is the meta size on purpose - a note about a state is not the prose that explains a block - and this
  // role is where that difference is held, so a state line drifting up to prose's size fails here.
  ["state line", ".provnote"],
  // 4c. A ROW THAT IS A SWITCH: the traces consent. A row because a person presses it, prose because its words
  // are a sentence - and the page draws its MARK rather than leaving a checkbox to the browser.
  ["switch row", ".consentrow"],
  // 4d. THE PAGE'S MARK: one glyph in a reserved cell, the same class on the settings page's model row and on
  // the traces switch, so a mark drawn two ways fails here.
  ["mark", ".modelpick"],
  ["mark", ".consentpick"],
  // 5. A ROW'S SECOND LINE
  ["row second line", ".about"],
  ["row second line", ".piishapes"],
  ["row second line", ".devrowmeta"],
  ["row second line", ".modeloptmeta"],
  // 6. A ROW'S ACTION - and which of them takes something away is the page's own class, not a guess
  ["row action", ".modelact:not(.modeldel)"],
  ["row action", ".piirowedit"],
  ["row action", ".blockact:not(.blockdel)"],
  // **THE DESTRUCTIVE FAMILY IS ONE CLASS PER LIST AND THEY ARE ONE ROLE** (2026-11-28): `Stop loom` used to be
  // `.act danger` - the DRAWER's button primitive wearing a colour - so it was the one destructive press on the
  // page this gate did not measure at all. `.blockdel` puts it in this family, and the claims below judge all
  // four the same way: text, the meta size, the theme's danger ink, and the page's one card asking first.
  ["row action destructive", ".modeldel"],
  ["row action destructive", ".piirowdel"],
  ["row action destructive", ".devrowdel"],
  ["row action destructive", ".blockdel"],
  // 7. A ROW'S TEXT, and a row that is navigation. Alignment is claimed per surface - see COLUMNS.
  ["row text", ".modeltext"],
  ["row text", ".piiname"],
  // **AND THE MASKED FORM OF A VALUE IS THE SAME LINE** (found by the census, 2026-11-28): `.piiplace` - the
  // `[[masked sin]]` beside a value's name - is drawn by the client as a SIBLING of `.piiname`, so no role
  // owned it and no claim was ever made about the second half of a row's first line.
  ["row text", ".piiplace"],
  ["row text", ".devrowname"],
  ["row text", ".rowtext"],
  ["row text", ".acctlabel"],
  ["row text", ".modeloptname"],
  ["drawer row", "#panel .open"],
  // 8. THE DIALOG
  ["card", ".dialogcard"],
  ["dialog title", ".dialogtitle"],
  ["dialog cancel", ".dialogno"],
  ["dialog action", ".dialoggo"],
  ["dialog row", ".modelopt"],
  // 11. THE CASE, ONE LAYER PER CLAIM. **EVERY CARRIER IS FOUND BY CLASS AND NONE BY ID** (the lesson the TRACES block
  // paid for): a claim that named `#acctbtn` would pass for ever after that row was renamed, and would say nothing
  // about the next row. The class is the markup's own declaration of which of the three layers a label belongs to,
  // and `shared/type_scale.ts` is where the three are written down.
  // `#settingspage` AND `#panel` STAY ON THE THREE THAT HAVE THEM: `.btn` is the shared primitive and the drawer
  // has one too, so the page's `.btn` and the drawer's are the same class meaning two things. The card's two
  // controls lost their roots with the rest of `#dialog` - `.dialogno` and `.dialoggo` are the card's own.
  ["case block", "#settingspage .blocklab"],
  ["case block", "#panel h2"],
  ["case thing", "#panel .rowthing"],
  ["case action", "#panel .rowact"],
  ["case action", "#settingspage .blockact"],
  ["case action", "#settingspage .btn"],
  ["case action", ".dialogno"],
  ["case action", ".dialoggo"],
  ["case title", ".dialogtitle"],
];

/**
 * **EVERY LINE THE PAGE PAINTS, AND WHETHER A ROLE OWNS IT** - the completeness half of this gate, and the
 * reason the traces block cannot go quiet again.
 *
 * AN ELEMENT IS A CANDIDATE when it paints words OF ITS OWN (a text node of its own that is not blank) and
 * paints them on screen. IT IS COVERED when it, or the nearest ancestor inside its surface, wears a role's
 * selector: A ROLE'S CARRIER IS A LINE, and the pieces inside a line - the `<time>` in "Turned on at ...", the
 * link inside a sentence, a `#` in a masked value - belong to it and take its ink and its size whole.
 *
 * WHAT IT FINDS ON THE PAGE THIS RIG WAS BUILT FOR, which is why it exists: `#consentdir`, `#consentsay` and
 * `#consentat` were `<p class="provnote">` at the meta size, no role owned them, and the label above them was
 * a lowercase sentence with a browser checkbox on it. Every one of those printed as a PASS in this rig's own
 * report, because the prose role's carrier list did not name them.
 */
const CENSUS_READ = `(() => {
  const ROLES = ${JSON.stringify(ROLES)};
  const sels = ROLES.map((r) => r[1]);
  const roots = ["#settingspage", "#dialog"];
  const ownWords = (el) => {
    for (const n of el.childNodes) {
      if (n.nodeType === 3 && String(n.textContent || "").trim() !== "") return true;
    }
    return false;
  };
  const inRole = (el) => {
    for (const s of sels) {
      try { if (el.matches(s)) return true; } catch (e) { /* a selector this browser cannot parse */ }
    }
    return false;
  };
  /** The nearest role carrier at or above this element, inside its surface; the element itself counts. */
  const carrier = (el, root) => {
    let n = el;
    while (n && n !== root) {
      if (inRole(n)) return n;
      n = n.parentElement;
    }
    return null;
  };
  const shape = (el, sel) => ({
    surface: sel,
    tag: el.tagName.toLowerCase(),
    id: el.id || null,
    cls: String(el.className || ""),
    text: (el.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 48),
  });
  const out = [];
  for (const sel of roots) {
    const root = document.querySelector(sel);
    if (!root || root.getClientRects().length === 0) continue;
    for (const el of root.querySelectorAll("*")) {
      if (el.getClientRects().length === 0) continue;
      if (!ownWords(el)) continue;
      const line = carrier(el, root);
      if (!line) {
        out.push(Object.assign({ kind: "no-role" }, shape(el, sel)));
        continue;
      }
      // **AND A PIECE INSIDE A LINE TAKES THAT LINE'S INK** (2026-11-28). A line is ONE colour: an element that
      // is not a carrier of its own and paints words in a SECOND one is a link the user agent drew, or a span
      // that took the browser's default. One blue word inside a grey sentence is the same defect the traces
      // switch's checkbox was - ink the page did not choose - one element further in, and the ancestor rule
      // above would otherwise excuse it. Found on the first run: "account -> traces", inside prose, in UA blue.
      if (line === el) continue;
      // THE CARD IS A BOX AND NOT A LINE (see the header's "what it does not claim"): a dialog's body is the
      // dialog's own grammar, and the card's four corners are what role 8 claims about it. Judged here it would
      // be a claim that every word inside a card shares one grey, which is not a rule this product has.
      if (line.matches(".dialogcard")) continue;
      const mine = getComputedStyle(el).color;
      const theirs = getComputedStyle(line).color;
      if (mine !== theirs) {
        out.push(Object.assign({ kind: "second-ink", ink: mine, lineInk: theirs }, shape(el, sel)));
      }
    }
  }
  return out;
})()`;

/**
 * ONE FINDING OF THE CENSUS: a line no role owns (`no-role`), or a piece inside a line that painted itself in a
 * second ink (`second-ink`, with both colours, so the report can name what it found and what it should have
 * been).
 */
interface Unclaimed {
  kind: "no-role" | "second-ink";
  surface: string;
  tag: string;
  id: string | null;
  cls: string;
  text: string;
  ink?: string;
  lineInk?: string;
}

/** The one evaluate that takes every reading for one scene, so nothing can move between two of them. */
const scanSource = (scene: string): string =>
  `(() => {
  const ROLES = ${JSON.stringify(ROLES)};
  const round = (n) => Math.round(n * 10) / 10;
  const out = [];
  for (const [role, sel] of ROLES) {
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
      el.classList.contains("block") && shown(el));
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
        rules: b.querySelectorAll(".blockrule").length,
      };
    });
    // THE ROW'S OWN STEP: the token a row spends above its content, which is the one the block gap is 2.5 of. It is
    // read as the TOKEN and not off a row's box, because a list's first and last row HAND THEIR PADDING BACK
    // (.modelrow:first-child/:last-child) - two rows on the page are two ends, so geometry here measures 0. The
    // geometry is the fallback for a browser that leaves the custom property unsubstituted.
    const token = round(parseFloat(getComputedStyle(inner).getPropertyValue("--gap-row")));
    const stepEl = inner.querySelector(".rowcontent");
    out.rowStep = !isNaN(token) ? token : (stepEl
      ? round(parseFloat(getComputedStyle(stepEl).paddingTop))
      : null);
  }
  // **THE DRAWER'S THREE GAPS** (the owner, 2026-11-28). The two control rows are PEERS, and the account row's group
  // is the row plus the one line the unsigned machine writes under it ("Use loom from your phone.") - so the peer gap
  // is measured from the LAST line of that group, which is what the sheet's --sp-2 is spent on. The two boxes on
  // their own are reported beside it and not claimed on: a sentence between two boxes is air the boxes cannot own.
  const acctGroup = document.getElementById("account");
  const acctRow = document.getElementById("acctbtn");
  const sett = document.getElementById("provbtn");
  const h2 = document.querySelector("#panelroot h2");
  const first = document.querySelector("#wslist .wsrow");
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

// ── THE ASSERTIONS ─────────────────────────────────────────────────────────────────────────────────────────
/** A carrier, named the way a person would point at it: the id if it has one, else the element and its class. */
function label(r: Reading): string {
  const head = r.id ? "#" + r.id : r.tag + "." + (String(r.cls).split(" ")[0] || "?");
  return head + (r.text ? ' "' + r.text.slice(0, 26) + '"' : "");
}

function carriers(role: string, scenes: string[], sel?: string): Reading[] {
  return readings.filter((r) =>
    r.seen && r.role === role && scenes.includes(r.scene) &&
    (sel === undefined || r.sel === sel)
  );
}

/**
 * THE COLUMNS. Alignment is a claim about ONE surface at a time, and what belongs to a surface is its own list
 * of CLASSES - not a role name, because the drawer is still open BEHIND a dialog (the picker is opened from the
 * drawer's own row menu) and a role-shaped query would compare the drawer's column with the card's.
 *
 * THE STRINGS ARE THE CARRIER SELECTORS, character for character: a column says which of a role's carriers are
 * in ONE column on ONE surface, so it is a subset of `ROLES` and not a second naming of the page.
 */
const COLUMNS: Record<string, { rowText: string[]; lead: string[]; edge: string[] }> = {
  settings: {
    rowText: [".modeltext", ".piiname", ".devrowname"],
    lead: [".modelact:not(.modeldel)", ".piirowedit"],
    edge: [".modeldel", ".piirowdel", ".devrowdel", ".blockact:not(.blockdel)"],
  },
  drawer: {
    rowText: [".rowtext", ".acctlabel"],
    lead: [],
    edge: [],
  },
  "session-model": {
    rowText: [".modeloptname"],
    lead: [],
    edge: [],
  },
};

/**
 * THE ELEMENTS OF ONE COLUMN ON ONE SURFACE. The SELECTOR is the filter as well as the surface, because a
 * selector can be named twice on purpose - `.modelact` is a row action AND the row's leading verb - and a
 * column that took both copies would print every element twice and count it twice.
 */
function inColumn(scene: string, sels: string[]): Reading[] {
  return readings.filter((r) => r.seen && r.scene === scene && sels.includes(r.sel));
}

/**
 * WHICH SURFACES CARRY A ROLE. A size or a colour is about the PRODUCT, so a role is judged across every surface
 * that draws it; alignment is about one column, and `COLUMNS` says which.
 *
 * THE DEFAULT IS EVERY SCENE THAT RAN, which is the honest answer for a role that belongs to the page rather
 * than to one of its panels: the fields are only ever visible inside the card, so naming their scenes here
 * would be a second hand-written list to keep true. What is NOT the default is a role the DRAWER also draws
 * (a block label, a row's second line) - those name the drawer, because the two sheets agree about the label
 * and the test is that they still do.
 */
function surfacesFor(role: string, scenes: string[], dialogScenes: string[]): string[] {
  switch (role) {
    case "page title":
    case "prose":
    case "switch row":
    case "row action":
    case "row action destructive":
      return ["settings"];
    case "block label":
      return ["settings", "drawer"];
    case "row second line":
      return ["settings", "drawer", "session-model"];
    case "mark":
      return ["settings", "session-model"];
    case "field label":
      return dialogScenes;
    default:
      return scenes;
  }
}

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

/**
 * **THE PRESS VERBS: the words this product's presses open with** - the vocabulary that makes "an action phrase in a
 * thing's place" a FINDING rather than a taste.
 *
 * IT IS DECLARED, NOT DERIVED FROM THE PAGE, and that is the whole point: the defect the claim exists for was two
 * verbs (`Enable` / `Disable`) that NO OTHER CONTROL ON THE PAGE said, so a vocabulary learned from the rendered
 * actions would have learned nothing and passed the row. A new verb on a press is a word for this list.
 */
const PRESS_VERBS = new Set([
  "add",
  "cancel",
  "choose",
  "delete",
  "disable",
  "edit",
  "enable",
  "new",
  "pick",
  "remove",
  "rename",
  "revoke",
  "save",
  "sign",
  "turn",
  "verify",
]);

/** A label's first word, lower-cased and without a trailing ellipsis: how a press verb is detected. */
function firstWord(text: string): string {
  return (text.split(/\s+/)[0] || "").replace(/…/g, "").toLowerCase();
}

/** ONE READING PER ELEMENT: the drawer stands behind every dialog, so a scene list reads its rows more than once. */
function once(list: Reading[]): Reading[] {
  const seen = new Map<string, Reading>();
  for (const r of list) seen.set(r.sel + "|" + (r.id || "") + "|" + r.text, r);
  return [...seen.values()];
}

async function report(): Promise<void> {
  console.log(
    "\n=== THE ROLES, one line each: the value found, and the elements that carried it\n",
  );
  const everyScene = Object.keys(gaps);
  const dialogScenes = Object.keys(dialogs);
  const ON: Record<string, string[]> = {};
  for (const [role] of ROLES) ON[role] = surfacesFor(role, everyScene, dialogScenes);

  // ── THE SURFACE, SELECTOR BY SELECTOR ─────────────────────────────────────────────────────────────────────
  // **A ROLE WITH NO ELEMENT IS A FAILURE, NOT A PASS** (2026-11-28). Every line here prints how many elements
  // its selector actually found ON THE RENDERED PAGE, and a selector that found none fails BY NAME: an empty
  // carrier is the one thing a hand-written list CAN be caught at, and it is how `#dialog .modeloptuse` matched
  // nothing for a day while the role it shared a name with stayed green.
  console.log(
    "\n=== THE SURFACE, selector by selector: the elements each carrier actually found\n",
  );
  for (const [role, sel] of ROLES) {
    // **TWO COUNTS, BECAUSE A CARRIER CAN BE ABSENT OR MERELY OFF SCREEN** (2026-11-28). `matched` is every
    // element the selector finds anywhere in the document; `list` is the ones this run could SEE. A selector that
    // finds NOTHING AT ALL is a claim about nothing and fails by name: `#settingspage .rowaction` was declared by
    // the case role and no element has ever carried it, and `.modeloptuse` had been hiding beside `.modelpick`
    // for a day. One that finds only HIDDEN elements is a real carrier this fixture never opens (`#settingspage
    // .btn` is the Codex sign-in, and the protocol here is scripted), and it says so rather than passing as if
    // something had been measured.
    const matched = readings.filter((r) =>
      r.role === role && r.sel === sel && everyScene.includes(r.scene)
    );
    const list = carriers(role, everyScene, sel);
    console.log(
      "  ROLE  " + role.padEnd(24) + "elements".padEnd(15) + String(list.length).padStart(3) +
        " on screen, " + String(matched.length).padStart(3) + " in the DOM  <- " +
        (list.slice(0, 4).map(label).join(", ") ||
          (matched.length
            ? "HIDDEN in every scene this run reached"
            : "NOTHING: no element carries it")),
    );
    holds(
      role + " (" + sel +
        "): the carrier matches at least ONE element in the document - a selector nothing carries is a " +
        "claim about nothing, and it hides beside the ones that carry the role",
      matched.length > 0,
      { matched: matched.length, onScreen: list.length },
      ">= 1 element in the DOM",
    );
  }

  // ── THE CENSUS ────────────────────────────────────────────────────────────────────────────────────────────
  // **AND THE PAGE IS NOT ALLOWED A LINE NO ROLE OWNS** (2026-11-28): the carrier list above is still written by
  // hand, so the other half of the claim walks the rendered document and names every visible line that wears no
  // role at all. THIS is the finding that was missing when the traces block shipped: its three state lines and
  // a lowercase switch label were on the page, wore no role, and every line of this report still said ok.
  console.log("\n=== THE CENSUS: the lines on the page that NO role owns\n");
  const where = (u: Unclaimed) =>
    (u.surface + " " + u.tag + (u.id ? "#" + u.id : "." + (u.cls.split(" ")[0] || "?"))).padEnd(30);
  const loose = unclaimed.filter((u) => u.kind === "no-role");
  const inks = unclaimed.filter((u) => u.kind === "second-ink");
  for (const u of loose) console.log("  LOOSE " + where(u) + ' "' + u.text + '"');
  for (const u of inks) {
    console.log(
      "  INK   " + where(u) + ' "' + u.text + '"  ' + (u.ink || "?") + " in a " +
        (u.lineInk || "?") +
        " line",
    );
  }
  console.log(
    "  LOOSE " + (loose.length ? loose.length + " line(s) belong to no role" : "none") + "   |   " +
      "INK " + (inks.length ? inks.length + " piece(s) in a second ink" : "none"),
  );
  holds(
    "census: every visible line on the settings page and in the card wears a role - a page cannot grow a " +
      "line that nothing judges",
    loose.length === 0,
    loose,
    "no line without a role",
  );
  holds(
    "census: and a piece INSIDE a line takes that line's ink - a line is one colour, so a link or a span " +
      "cannot paint itself in the browser's",
    inks.length === 0,
    inks,
    "one ink per line",
  );

  // 1. PAGE TITLE: one size, one weight, one colour.
  const title = carriers("page title", ON["page title"]);
  oneValue("page title", "font-size", size, title);
  oneValue("page title", "weight", (r) => r.weight, title);
  oneValue("page title", "colour", ink, title);

  // 2. BODY TEXT AND CONTROLS: one size, and nothing on a size nobody chose.
  const body = carriers("body", ON["body"]);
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
  // **THE FIELDS ARE THE BODY ROLE AND THEY ARE MEASURED WHERE THEY ARE DRAWN** (2026-11-28): this used to read
  // "every field and the block's paragraph are ONE size" and compare the fields against a `body` role whose
  // only visible carrier on the settings page was the traces switch's CHECKBOX - so the claim was true, and it
  // was about nothing. The fields are judged in the card, where the form is (role 2's `.provfield`), and this
  // line is the other half: every text-entry control anywhere on the page takes that one size.
  holds(
    "body and controls: every text-entry control on the page takes the fields' ONE size",
    fields.length > 0 && new Set(fields.map((f) => f.size)).size === 1 &&
      [...new Set(fields.map((f) => f.size))][0] === bodyOne,
    { fields: fields.map((f) => (f.id || f.cls) + " " + f.size), body: bodyOne },
    "one size, the body's",
  );

  // 3. BLOCK LABEL: one size, one letter-spacing. **ITS CASE IS NOT CLAIMED HERE**: case is the page's second scale,
  // it has a role of its own (11), and a rule stated in two places is a rule that drifts.
  const blockLabels = carriers("block label", ON["block label"]);
  oneValue("block label", "font-size", size, blockLabels);
  oneValue("block label", "letter-spacing", (r) => r.ls, blockLabels);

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
  const prose = carriers("prose", ON["prose"]);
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

  // 4b. THE STATE LINE: the family that is TOGGLED - a refusal, the answer to a press, what the daemon says.
  // It is NOT prose and must never become it: a note about a state is the meta line, one step under the prose
  // that explains a block, and the two sizes being different is the claim (a `provnote` that drifted up to 14
  // would have made one block two prose sizes, which is the defect the traces block was hiding).
  const stateLines = carriers("state line", ON["state line"]);
  oneValue("state line", "font-size", size, stateLines);
  const stateSizes = [...new Set(stateLines.map(size))];
  holds(
    "state line: its ONE size is one step UNDER the prose's - a line about a state is not the block's prose",
    stateSizes.length === 1 && proseSizes.length === 1 && stateSizes[0] !== proseSizes[0],
    { state: stateSizes, prose: proseSizes },
    "two sizes, and the state line's is the smaller",
  );

  // 4c. A ROW THAT IS A SWITCH: a row because a person presses it, and prose because its words are a sentence.
  // It reads as one line and takes the prose's size - so a switch's label cannot drift into the meta type.
  const switches = carriers("switch row", ON["switch row"]);
  oneValue("switch row", "font-size", size, switches);
  holds(
    "switch row: it takes the prose's own size - its words are a sentence, not a control's label",
    switches.length > 0 && proseSizes.length === 1 &&
      [...new Set(switches.map(size))][0] === proseSizes[0],
    { row: [...new Set(switches.map(size))], prose: proseSizes },
    "the prose size",
  );

  // 4d. THE PAGE'S MARK: at most ONE character, in a reserved cell, in ONE ink. The settings page's model row
  // and the traces switch draw it with the same class, and the picker's candidates with it too - so a mark
  // drawn as a word, or in a second ink, fails here rather than being seen by eye.
  const marks = carriers("mark", ON["mark"]);
  oneValue("mark", "colour", ink, marks);
  holds(
    "mark: every one is at most ONE character - a glyph in a cell, never a word",
    marks.length > 0 && marks.every((r) => [...r.text].length <= 1),
    marks.map((r) => (r.cls || r.tag) + ' "' + r.text + '"'),
    "at most one character",
  );

  // 4e. THE LABEL OVER A FIELD - `name`, `protocol`, `maxContext` - in the label's own voice, and at the same
  // step as the block label that heads the column.
  const fieldLabels = carriers("field label", ON["field label"]);
  oneValue("field label", "font-size", size, fieldLabels);
  holds(
    "field label: it takes the block label's size - one label voice on the page, not two",
    fieldLabels.length > 0 && labelSizes.length === 1 &&
      [...new Set(fieldLabels.map(size))][0] === labelSizes[0],
    { field: [...new Set(fieldLabels.map(size))], block: labelSizes },
    "the label's one size",
  );

  // 5. ROW SECOND LINE: one size, one colour.
  const secondLine = carriers("row second line", ON["row second line"]);
  oneValue("row second line", "font-size", size, secondLine);
  const secondInk = oneValue("row second line", "colour", ink, secondLine);

  // 6. ROW ACTION: one size and one colour, the destructive ones one OTHER colour, and ink that differs from 5.
  const acts = carriers("row action", ON["row action"]);
  oneValue("row action", "font-size", size, acts);
  const actInk = oneValue("row action", "colour", ink, acts);
  const danger = carriers("row action destructive", ON["row action destructive"]);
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
    const rows = inColumn(scene, col.rowText);
    if (rows.length) oneValue("alignment @" + scene, "row text x", sizeX, rows);
    const lead = inColumn(scene, col.lead);
    if (lead.length) oneValue("alignment @" + scene, "lead action x", sizeX, lead);
    const edge = inColumn(scene, col.edge);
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
  // AND THE MARK A ROW CARRIES IS ROLE 4d's, not a second claim about the same class: `.modeloptuse` - the
  // picker's old WORD badge - had been matching nothing in this list since the badge became a glyph, while the
  // role it shared a name with stayed green. A dead selector is what the per-selector counts above catch.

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
      " .blockrule=" + r.rules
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

  // 11. THE CASE, IN THREE LAYERS (`shared/type_scale.ts`). ONE CLAIM PER LAYER, over carriers the markup declares
  // by class - so a label that is silently none of the three is a non-claim this file states, not a hole.
  const caseScenes = [...Object.keys(dialogs), "drawer", "settings"];

  // LAYER 1: A BLOCK LABEL IS UPPER CASE - where you are.
  const blockCase = once(carriers("case block", caseScenes));
  console.log(
    "  ROLE  " + "case / block".padEnd(24) + "layer 1".padEnd(15) +
      (blockCase.map((r) => JSON.stringify(r.text) + " " + r.tt).join("   |   ") || "nothing"),
  );
  holds(
    "case: LAYER 1 - every BLOCK LABEL is UPPER CASE",
    blockCase.length > 0 && blockCase.every((r) => r.tt === "uppercase"),
    blockCase.map((r) => label(r) + " " + r.tt),
    "uppercase",
  );

  // LAYER 2: A THING - a place or a facility - IS CAPITALISED, AND NEVER OPENS WITH A PRESS VERB. The second half is
  // the finding this role was written for: `Enable remote access` / `Disable remote access` started with a capital and
  // were still ACTIONS in a thing's place, which no case-blind check can see.
  const things = once(carriers("case thing", ["drawer"]));
  console.log(
    "  ROLE  " + "case / thing".padEnd(24) + "layer 2".padEnd(15) +
      (things.map((r) => JSON.stringify(r.text) + " -> " + JSON.stringify(firstWord(r.text))).join(
        "   |   ",
      ) ||
        "nothing"),
  );
  holds(
    "case: LAYER 2 - a row in a THING's place starts with a CAPITAL",
    things.length > 0 && things.every((r) => /^[A-Z]/.test(r.text)),
    things.map((r) => label(r)),
    "a capital on every one",
  );
  holds(
    "case: LAYER 2 - and NO row in a THING's place opens with a press verb: the label names the facility, not the press",
    things.length > 0 && things.every((r) => !PRESS_VERBS.has(firstWord(r.text))),
    things.map((r) => JSON.stringify(r.text) + " opens with " + JSON.stringify(firstWord(r.text))),
    "a name, never a verb",
  );

  // LAYER 3: AN ACTION IS LOWER CASE - a drawer row that does something, a press, and the dialog's two controls.
  const caseActs = once(carriers("case action", caseScenes));
  console.log(
    "  ROLE  " + "case / action".padEnd(24) + "layer 3".padEnd(15) +
      (caseActs.map((r) => JSON.stringify(r.text)).join("   |   ") || "nothing"),
  );
  holds(
    "case: LAYER 3 - every label in an ACTION's place is LOWER CASE",
    caseActs.length > 0 &&
      caseActs.every((r) =>
        r.text.length > 0 && /^[a-z]/.test(r.text) && r.text === r.text.toLowerCase()
      ),
    caseActs.map((r) => label(r) + " " + JSON.stringify(r.text)),
    "lower case on every one",
  );
  holds(
    "case: LAYER 3 - and the drawer keeps a row of EACH kind, so the two layers are a distinction the page makes",
    once(carriers("case action", ["drawer"])).length > 0 && things.length > 0,
    {
      drawerActions: once(carriers("case action", ["drawer"])).map((r) => r.text),
      drawerThings: things.map((r) => r.text),
    },
    "one row of each kind in the drawer",
  );

  // LAYER 3, THE DIALOG'S TITLE: a title that NAMES THE ACTION is lower case (`disable remote access`), and one that
  // names neither is not judged - `session name` is a field's label, and this claim says so rather than guessing.
  const titles = once(carriers("case title", Object.keys(dialogs)));
  const named = titles.filter((r) => PRESS_VERBS.has(firstWord(r.text)));
  const unnamed = titles.filter((r) => !PRESS_VERBS.has(firstWord(r.text)));
  console.log(
    "  ROLE  " + "case / dialog".padEnd(24) + "title".padEnd(15) +
      (named.map((r) => JSON.stringify(r.text)).join("   |   ") || "nothing") +
      (unnamed.length
        ? "   (not an action, not judged: " + unnamed.map((r) =>
          JSON.stringify(r.text)
        ).join(", ") + ")"
        : ""),
  );
  holds(
    "case: LAYER 3 - a dialog's title that NAMES THE ACTION is lower case",
    named.length >= 3 && named.every((r) => r.text === r.text.toLowerCase()),
    named.map((r) => JSON.stringify(r.text)),
    "lower case, on every title that names an action",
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
/** Every visible line that no role owns, collected scene by scene and claimed once. */
const unclaimed: Unclaimed[] = [];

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
  const d = await evaluate<DialogRead | null>(chrome, DIALOG_READ);
  if (d) dialogs[name] = d;
  // THE COMPLETENESS HALF, taken in the same breath as the carriers: the lines the roles did NOT find. One
  // entry per line, whatever scene it was found in - a line that is loose in one scene is loose.
  const loose = await evaluate<Unclaimed[]>(chrome, CENSUS_READ);
  let added = 0;
  for (const u of loose) {
    if (
      unclaimed.some((x) =>
        x.kind === u.kind && x.surface === u.surface && x.tag === u.tag && x.text === u.text
      )
    ) continue;
    unclaimed.push(u);
    added++;
  }
  await new Promise((r) => setTimeout(r, 150));
  await shot(name);
  const seen = got.filter((r) => r.seen);
  console.log(
    "  scene " + name.padEnd(16) + seen.length + " carriers, " +
      new Set(seen.map((r) => r.role)).size + " roles, " + added + " loose line(s)",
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
      el.classList.contains("block") && el.getClientRects().length > 0);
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

/**
 * ONE BLOCK, ON THE SCREEN (2026-11-28): the settings page's own frame ends above the traces block, so the
 * block this rig was sent to fix had no picture of its own. What it shows is what the claims are about - the
 * prose lines under the label, the switch with the page's mark in its reserved cell, and no fold.
 */
async function shotBlock(id: string, name: string): Promise<void> {
  const ok = await evaluate<boolean>(
    chrome,
    `(() => {
    const box = document.getElementById(${JSON.stringify(id)});
    const page = document.getElementById("settingspage");
    if (!box || !page) return false;
    page.scrollTop += box.getBoundingClientRect().top - 40;
    return true; })()`,
  );
  if (!ok) throw new Error("no block to photograph: " + id);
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
  await shotBoundary("blocks");
  await shotBlock("settingsconsent", "traces");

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

  // ── STOP LOOM: the daemon's own press, and the page's ONE CARD asking first ───────────────────────────────
  // It sits at the end of the settings page, it is the only press on the page that ends the program, and it
  // used to ask in `window.confirm()` - an OS dialog this product does not draw. What is measured here is that
  // it asks in the page's card at all (a title, a loss line and the card's two controls), and the destructive
  // role above is what holds its size and its ink.
  await click(`document.querySelector("#provdaemon .blockdel")`);
  await until(chrome, `document.getElementById("dialog").hidden === false`, {
    what: "the stop-loom confirm",
    timeoutMs: 10_000,
  });
  await scene("stop-loom");
  await cancel();

  // ── THE SAME TWO SURFACES IN DARK (the owner, 2026-11-28): the spacing is a question about the PAGE, and a light
  // page and a dark one are two pages as far as a photograph is concerned. NO SCENE HERE, on purpose: `scene` files
  // readings into the role claims, and a claim is made across surfaces at ONE theme - the inks are read where they
  // were first read. This pass takes pictures.
  await setTheme("dark");
  await navigate(chrome, base + "/", { timeoutMs: 30_000 });
  await until(chrome, `document.querySelectorAll("#wslist .wsrow").length >= 3`, {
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
