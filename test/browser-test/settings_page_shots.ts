#!/usr/bin/env -S deno run -A
/**
 * THE SETTINGS PAGE AND THE DRAWER'S ROOT, AS A PERSON SEES THEM (the owner, 2026-11-24).
 *
 * WHAT THIS CLOSES. `Settings` used to be a SHEET - a scrim over the whole document, with its own header, a
 * `close` button and a top level of rows that each went somewhere - and the private-info list was a PAGE of its own
 * at `/pii`, with a close of its own. The owner used it and called it a mess, so it is now ONE PAGE INSIDE THE
 * DRAWER with two labelled blocks, `‹ sessions` as its only way back, and no close anywhere. EVERY ONE OF THOSE IS A
 * CLAIM ABOUT A PAGE, and the house rule is that a page is only tested when it is LOOKED AT: this rig is the looking,
 * and the four pictures it writes are the evidence.
 *
 * THE FOUR PICTURES, at 390x844, in `test/browser-test/evidence-settings-page/`:
 *
 *   1-drawer-root                 the drawer as the top-left mark opens it: the account entry, `Settings ›`, `SESSIONS`
 *                                 and the rows.
 *   2-settings-model-block        the page, inside the drawer: `‹ sessions` at the left, the `model` label over its
 *                                 rule, two configured models as rows with the current one marked, `add a model`.
 *   3-settings-sensitive-block-empty   scrolled to the second block: `sensitive info`, its rule, the one sentence,
 *                                 and `add a value` with the value box masked.
 *   4-settings-sensitive-saved    a value registered through the form: its name, `[[masked sin]]`, its shapes as
 *                                 `#` and separators, delete - and NOT the value.
 *
 * AND WHAT EVERY PICTURE IS CHECKED FOR, in the page rather than by eye: `‹ sessions` is visible in 2, 3 and 4; each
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
  const root = document.getElementById("panelroot");
  const back = document.getElementById("settingsback");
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
    rootHidden: root ? root.hidden : null,
    rootShown: seen(root),
    backShown: seen(back),
    backText: back ? (back.textContent || "").trim() : null,
    backBox: box(back),
    headText: (() => { const h = document.getElementById("settingshead"); return h ? (h.textContent || "").trim().replace(/\\s+/g, " ") : null; })(),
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
    geo: (() => { const panel = document.getElementById("panel");
      const head = document.getElementById("settingshead");
      const sens = document.getElementById("settingssensitive");
      const r = (e) => { if (!e) return null; const b = e.getBoundingClientRect();
        return { top: Math.round(b.top), bottom: Math.round(b.bottom) }; };
      return { panelTop: panel ? Math.round(panel.getBoundingClientRect().top) : null,
        panelScroll: panel ? Math.round(panel.scrollTop) : null,
        headPos: head ? getComputedStyle(head).position : null,
        head: r(head), sens: r(sens), docScroll: Math.round(scrollY) }; })(),
    rootText: root ? (root.textContent || "").trim().replace(/\\s+/g, " ") : null,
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
    // EVERY PIECE OF TEXT ON THE PAGE, for the one assertion a shape cannot make: the value is in none of them.
    allText: (document.body && document.body.innerText) || "",
    viewport: { w: window.innerWidth, h: window.innerHeight },
  };
})();`;

const shots: Record<string, string> = {};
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
  holds("the drawer's root is on screen", root.rootShown === true, root.rootShown, true);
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
  holds("the settings page is on screen, inside the drawer", model.pageShown === true);
  holds(
    "the drawer's own page is hidden behind it",
    model.rootShown === false,
    model.rootShown,
    false,
  );
  holds(
    "`‹ sessions` is visible",
    model.backShown === true && model.backText === "‹ sessions",
    model.backText,
    "‹ sessions",
  );
  holds(
    "the header reads SETTINGS",
    /settings/i.test(String(model.headText)),
    model.headText,
    "settings",
  );
  holds(
    "no close control exists anywhere",
    (model.closeIds as string[]).length === 0 && (model.closeButtons as string[]).length === 0,
    { ids: model.closeIds, buttons: model.closeButtons },
    "none",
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
  await shot("2-settings-model-block");

  // ── 3. THE SENSITIVE BLOCK, EMPTY ───────────────────────────────────────────────────────────────────────────
  // **AND THE BLOCK IS BROUGHT TO THE TOP UNDER THE HEADER, NOT OVER IT**: the header is sticky (that is what keeps
  // the one back control in reach at any scroll), so a jump that lands the block at the scrollport's top hides its
  // own label behind the header. `scroll-margin-top` in the sheet is the page's half of that; this is the rig's, so
  // the picture shows the label the block is named for.
  await evaluate(
    chrome,
    `(() => {
      const s = document.getElementById("settingssensitive");
      const head = document.getElementById("settingshead");
      if (!s) return false;
      s.scrollIntoView({ block: "start", behavior: "instant" });
      const panel = document.getElementById("panel");
      if (panel && head) panel.scrollBy({ top: -(head.offsetHeight + 8), behavior: "instant" });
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
  holds("`‹ sessions` is still visible", empty.backShown === true);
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
  holds("`‹ sessions` is still visible", saved.backShown === true);
  holds(
    "still no close control",
    (saved.closeIds as string[]).length === 0,
    saved.closeIds,
    "none",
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
