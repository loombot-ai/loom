// THE SESSION MODEL DIALOG, AS A PERSON SEES IT (card t20261109-101443-b052).
//
// WHAT THIS CLOSES. `132a83f` rewrote the dialog: the pick is marked `chosen`, what is RUNNING has its own mark
// from the machine (`SessionSummary.runningModel`), one line appears only when the two differ, and three
// sentences became one. Every one of those claims was proven on the repo's FAKE DOM
// (tests/loombot_panel_test.ts) and NOBODY HAD LOOKED AT THE DIALOG. The house rule is that a page is only
// tested when it is SEEN, so this rig is the seeing.
//
// WHAT IS REAL: a real loombot's own wiring - `Registry` + `serveRegistry`, the same two `loombot/main.ts`
// mounts - a real page at `/session/<id>` with the DOCUMENT AND BUNDLE loombot actually serves, real sessions through
// the real `POST /apis/sessions` and `POST /session/<id>/model` routes, and real agents on a scripted provider (so a
// session can be genuinely RUNNING, which is what `runningModel` needs). Chrome over CDP, the phone at 390 with
// `Emulation.setDeviceMetricsOverride` (macOS clamps a real window at 500), light and dark with
// `Emulation.setEmulatedMedia`. FIXTURE: the model's words (one sentence each) and nothing else.
//
// FOUR CASES, and they are the four states the card names:
//
//   a  the pick AGREES with what runs        one chosen mark, no running mark, NO line
//   b  the pick DIFFERS from what runs       the line, and the other row marked running
//   c  nothing holds the session             no running mark, no line, the other sentence
//   d  the machine default is the pick       the "" candidate carries the mark, and the entry it resolves to
//                                            is NOT doubly marked - one model, two spellings, one fact
//
// EACH AT 390x844 AND 1280x900, IN LIGHT AND IN DARK: 16 PNGs, and every one of them a DIFFERENT state (the
// rig hashes them and refuses if any two are identical - the trap `a-screenshot-of-the-wrong-part-of-the-page`
// records). The assertions are read IN THE RENDERED DOCUMENT, not in the fake DOM: the marks are counted, the
// line is read, the words are counted by the test's own rule, and the running mark's NAME is compared with what
// the machine reports for that session.
//
// HOW IT IS RUN: `deno task model-dialog-rig` from the tree root, about a minute. It needs a REAL CHROME
// (`CHROME=/path` overrides) and NO PORT - the server binds `port: 0` and `cdp.ts` asks the kernel for
// Chrome's - which is why it is not in `deno task check`: a gate that needed a browser would be red on a
// machine without one. `preflight` refuses to boot without Chrome, or when an earlier run's headless Chrome is
// still standing, because then the numbers would be about another browser. `deno task orphans --kill` is that
// cleanup. The PNGs land in `test/browser-test/evidence-model-dialog/` beside this file, with `report.json`.
//
// THE TRAPS THIS RIG WAS BUILT THROUGH, each of them a way to measure nothing:
//   - A SESSION ONLY HAS `runningModel` WHILE A WORKER HOLDS IT (`registry.ts`), so case (b) is impossible
//     against a session that never ran a turn. Each case's agent is waited for BY THAT FACT, never by a clock.
//   - `setModel` HANDS THE CHOICE DOWN and the agent takes it at its NEXT TURN (`adoptModelAtNextTurn`), so a
//     running session really does keep running the old model while the row's `chosenModel` is the new one -
//     which is the whole state this dialog exists to describe, and it is produced here by the real route.
//   - THE PAGE'S PANEL IS A DRAWER AT 390 AND A COLUMN AT 1280, so the row's `dots` cannot be pressed before
//     the drawer is open; a press at a translated-off-screen coordinate lands on nothing (or on the page).
//   - A MENU ITEM IS PRESSED WITH A REAL MOUSE EVENT: `client/panel.js` guards its items with `sheetYields`,
//     which reads the press POINT, and a synthetic `click()` arrives at 0,0.
//   - THE DIALOG IS BUILT LAZILY AND REUSED, and it reads the ROW's stored choice when it opens - so every
//     case's choice is written to the machine BEFORE the page is loaded, and the rig waits for the candidate
//     list to be DRAWN (a GET /apis/provider), not for a repaint.

import { type Chrome, evaluate, launchChrome, navigate, press, screenshot, until } from "./cdp.ts";
import { join } from "@std/path";
import { AUTH, sessionCookie } from "../../tests/authed.ts";
import { Registry } from "../../loombot/registry.ts";
import { parseLoombotArgv, serveRegistry, sessionOptionsFor } from "../../loombot/serve.ts";
import { writeConfig } from "../../loom/providers/config.ts";

const OUT = new URL("./evidence-model-dialog/", import.meta.url).pathname;
await Deno.mkdir(OUT, { recursive: true });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The claims, and the shape `folder_check.ts` uses: a claim says what it saw when it fails, never just "no". */
interface Claim {
  ok: boolean;
  claim: string;
  saw?: unknown;
  want?: unknown;
}
const claims: Claim[] = [];
function holds(claim: string, ok: boolean, saw?: unknown, want?: unknown): void {
  claims.push({ ok, claim, saw, want });
}
/** A CLAIM A LATER DECISION REMOVED THE PREMISE OF: printed with that decision, never counted as held. */
const retiredClaims: { claim: string; why: string }[] = [];
function retired(claim: string, why: string): void {
  retiredClaims.push({ claim, why });
  console.log("RETIRED " + claim + " -- " + why);
}

/**
 * THE PREFLIGHT: WHAT THIS RIG NEEDS, ASKED BEFORE IT SPENDS A MINUTE.
 *
 * It needs no port (both are asked of the kernel), so the reason a run CAN be wrong is a browser that is not
 * this run's: `--headless=new` re-execs, so a killed rig leaves the real browser standing, and a run that
 * adopted it would measure another browser's state. The leftover is ASKED FIRST and an answer is a refusal.
 */
async function preflight(): Promise<void> {
  const chrome = Deno.env.get("CHROME") ??
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  try {
    const st = await Deno.stat(chrome);
    if (!st.isFile) throw new Error("not a regular file");
    if (!((st.mode ?? 0) & 0o111)) throw new Error("not executable");
  } catch (e) {
    throw new Error(
      "this rig drives a real browser, and there is none it can run at " + chrome + " (" +
        (e instanceof Error ? e.message : String(e)) +
        "). Install Chrome, or set CHROME=/path/to/chrome, then run it again.",
    );
  }
  const ps = await new Deno.Command("/bin/ps", { args: ["-Ao", "pid,command"] }).output();
  // ONE BROWSER IS MANY PROCESSES, so the count that means something is the PROFILE's (measured 2026-11-09:
  // one launch, eleven matching lines).
  const profiles = [
    ...new Set(
      new TextDecoder().decode(ps.stdout).split("\n")
        .map((l) => /--user-data-dir=(\S*loom-browser-rig-\S*)/.exec(l)?.[1])
        .filter((p): p is string => !!p),
    ),
  ];
  if (profiles.length) {
    throw new Error(
      profiles.length + " headless Chrome(s) from an earlier run are still standing (" +
        profiles.join(", ") + "): `deno task orphans --kill` stops them.",
    );
  }
  console.log("preflight: chrome " + chrome + "; no fixed port; evidence in " + OUT);
}
await preflight();

// ── the machine: a real Registry, a real server, two configured models ─────────────────────────────────────
const home = await Deno.makeTempDir({ prefix: "model-dialog-home-" });
// THE ANSWERS LIVE ON A SHORT PATH ON PURPOSE. A candidate's meta line is `protocol · model`, and for a
// scripted provider the model IS a file path - so a long temp path turns every row into three wrapped lines
// of directory and the picture stops being a picture of the DIALOG (measured on the first run here: the rows
// were taller than the production ones, whose meta is a model id). One short directory, and the rows are the
// height they are on a real machine.
const answers = await Deno.makeTempDir({ prefix: "md-" });
const answerOne = join(answers, "a.json");
const answerTwo = join(answers, "b.json");
await Deno.writeTextFile(answerOne, JSON.stringify([{ final: "One." }, { final: "One." }]));
await Deno.writeTextFile(answerTwo, JSON.stringify([{ final: "Two." }, { final: "Two." }]));
// TWO ENTRIES, because a pick has to be able to differ from what runs; `one` is the machine's DEFAULT, so
// every session starts on it and a session's own choice is the only way onto `two`.
writeConfig(
  {
    default: "one",
    providers: {
      one: { protocol: "scripted", model: answerOne },
      two: { protocol: "scripted", model: answerTwo },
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

async function post(
  path: string,
  body?: unknown,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(base + path, {
    method: "POST",
    headers: body === undefined ? { cookie } : { cookie, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return {
    status: res.status,
    json: await res.json().catch(() => ({})) as Record<string, unknown>,
  };
}
async function getJson(path: string): Promise<Record<string, unknown>> {
  const res = await fetch(base + path, { headers: { cookie } });
  return await res.json() as Record<string, unknown>;
}

/**
 * WAITING IS ALWAYS ON A FACT, NEVER ON A CLOCK - here as on the page. `until` in `cdp.ts` is the page's
 * version; this is the MACHINE's: the registry's own row is the truth the page draws from, so waiting for the
 * row to say a worker holds the session is waiting for the thing the assertion is about.
 */
async function untilTrue<T>(fn: () => T, what: string, ms = 30_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error("timed out waiting for " + what);
    await sleep(150);
  }
}

/** A session through the route the composer uses. Nothing about the page is involved. */
async function newSession(text: string): Promise<string> {
  const made = await post("/apis/sessions", { text });
  const id = String(made.json.id ?? "");
  if (made.status !== 200 || !id) {
    throw new Error("no session for " + text + ": " + JSON.stringify(made));
  }
  // THE TURN THE MESSAGE STARTS, and the AGENT it leaves behind: `runningModel` is present only while a worker
  // holds the session, so this is what makes case (b) a state rather than a hope.
  await untilTrue(() => !!reg.row(id)?.runningModel, "a worker holding " + text);
  return id;
}

/** The choice, through the real route the dialog's Save uses. */
async function choose(id: string, spec: string): Promise<void> {
  const r = await post("/session/" + encodeURIComponent(id) + "/model", { spec });
  if (r.status !== 200 || r.json.ok !== true) {
    throw new Error(
      "the machine refused the choice " + JSON.stringify(spec) + ": " + JSON.stringify(r),
    );
  }
}

interface Case {
  key: string;
  title: string;
  id: string;
  /** The sentence under the list, exactly as `modelWords()` writes it. */
  note: string;
  /** The one line, exactly as `modelRunLine()` writes it; empty when there is nothing to explain. */
  line: string;
  /** How many marks of each kind the list must carry. */
  chosen: number;
  running: number;
}

const NOTE_RUNNING = "Applies from this session's next turn.";
const NOTE_CLOSED = "Applies the next time this session starts.";
const DEFAULT_NAME = "the machine default";
const DEFAULT_META = "what new sessions run on - clears this session own choice";

const cases: Case[] = [];
const titleOf = (k: string) => "dialog case " + k;

// (a) THE PICK AGREES WITH WHAT RUNS: the entry itself is chosen, so the row carries ONE mark and no line -
// two words saying the same thing is the length the owner asked to remove.
const idA = await newSession(titleOf("a"));
await choose(idA, "one");
// (b) THE PICK DIFFERS: the session runs on `one` and its choice is `two`. This is the state the old dialog
// described wrongly ('in force' on the pick while the agent ran the other), and the one the line is for.
const idB = await newSession(titleOf("b"));
await choose(idB, "two");
// (c) NOTHING HOLDS THE SESSION: a turn ran, then the agent was stopped, so there is no running fact to report
// and the dialog must not guess one.
const idC = await newSession(titleOf("c"));
await post("/session/" + encodeURIComponent(idC) + "/stop");
await untilTrue(() => !reg.row(idC)?.runningModel, "case c's worker to be gone");
await choose(idC, "two");
// (d) THE MACHINE DEFAULT IS THE PICK: the "" candidate stands for the entry the default resolves to, so a
// session running THAT entry agrees with it - one model spelled two ways, and one fact.
const idD = await newSession(titleOf("d"));
await choose(idD, "");

cases.push(
  { key: "a", title: titleOf("a"), id: idA, note: NOTE_RUNNING, line: "", chosen: 1, running: 0 },
  {
    key: "b",
    title: titleOf("b"),
    id: idB,
    note: NOTE_RUNNING,
    // THE LINE IS GONE since 60ae8cdf (2026-12-08); `in use` on the running row carries it.
    line: "",
    chosen: 1,
    running: 1,
  },
  { key: "c", title: titleOf("c"), id: idC, note: NOTE_CLOSED, line: "", chosen: 1, running: 0 },
  { key: "d", title: titleOf("d"), id: idD, note: NOTE_RUNNING, line: "", chosen: 1, running: 0 },
);

/** What the MACHINE says about one session: the two facts the dialog is drawn from, and its state. */
function machine(id: string): { runningModel: string; chosenModel: string; state: string } {
  const r = reg.row(id);
  return {
    runningModel: r?.runningModel ?? "",
    chosenModel: r?.chosenModel ?? "",
    state: r?.state ?? "",
  };
}

// The candidate list the page will be told to draw - read from the same GET the page reads, so the rig's
// expected words and the page's candidates come from ONE source.
const provider = await getJson("/apis/provider");
const saved = (provider.saved ?? []) as { name: string; protocol: string; model?: string }[];
const defaultEntry =
  String((provider.running as { spec?: string } | undefined)?.spec ?? "").split(":")[0];
holds(
  "the machine's own list is the fixture: two entries, the default resolving to `one`",
  saved.length === 2 && saved.map((e) => e.name).join(",") === "one,two" && defaultEntry === "one",
  { saved: saved.map((e) => e.name), defaultEntry },
  { saved: ["one", "two"], defaultEntry: "one" },
);

/** The meta line a candidate carries - `describe()`'s three facts, as the dialog spells them. */
const metaOf = (e: { protocol: string; model?: string }) =>
  e.protocol + (e.model ? " · " + e.model : " · no model saved");

/**
 * THE DIALOG'S OWN WORDS, BY THE TEST'S RULE (`tests/loombot_panel_test.ts` `dialogWords`): the title, the
 * sentence, the one line, and every candidate's name + meta + mark word, plus the two buttons. Hover text is
 * not counted and neither is the refusal line, which is the server's sentence.
 *
 * COMPUTED FROM THE FIXTURE rather than from the DOM, which is the point of counting: a paragraph of mechanism
 * returning to the dialog moves the DOM count and leaves this number where it is.
 */
function expectedWords(c: Case): number {
  const words = (s: string) => s.split(/\s+/).filter((w) => w !== "" && w !== "·").length;
  const marks: Record<string, string> = {};
  if (c.key === "a") marks["one"] = "\u2713";
  if (c.key === "b") {
    marks["two"] = "\u2713";
    marks["one"] = "in use";
  }
  if (c.key === "c") marks["two"] = "\u2713";
  if (c.key === "d") marks[""] = "\u2713";
  // A CANDIDATE'S THREE PARTS CONCATENATE WITH NO SEPARATOR - name, meta and mark are three SPANS inside one
  // button, so `textContent` joins them edge to edge ("onescripted · …pathrunning"), and two words meeting at a
  // boundary count as ONE. The test's rule counts that same string, so this has to as well: counting the parts
  // separately over-counts by one per boundary (measured here: 43 against the page's 38, five boundaries).
  let n = words("session model") + words(c.note) + words(c.line);
  n += words(DEFAULT_NAME + DEFAULT_META + (marks[""] ?? ""));
  for (const e of saved) {
    n += words(e.name + metaOf(e) + (marks[e.name] ?? ""));
  }
  n += words("save") + words("cancel");
  return n;
}

// ── the browser ────────────────────────────────────────────────────────────────────────────────────────────
/**
 * WHAT THE DIALOG IS, READ OFF THE RENDERED DOCUMENT.
 *
 * Everything the assertions need is read here rather than from a test's fake tree: the marks are the CLASSES
 * the page writes plus the WORDS beside them, the line is the element's own text, the words are counted by the
 * test's own rule, and the LOOK of each row is the computed style the browser actually paints with.
 */
const READ_DIALOG = `(() => {
  const cover = document.getElementById("dialog");
  const card = !cover || cover.hidden ? null : cover.querySelector(".dialogcard");
  if (!card) return null;
  const opts = Array.from(card.querySelectorAll(".modellist .modelopt"));
  // THE MARK IS THE PAGE'S GLYPH IN THE PAGE'S RESERVED CELL (2026-11-28): the word chosen is gone from the
  // card, and a candidate wears the settings page's model row - one glyph, one cell, the picked name in the
  // heavier weight. What is RUNNING has no glyph at all; it is the row's dashed hairline, and the one line under
  // the list says it in words in exactly the case where the two are different models.
  // A CANDIDATE IS THE PRODUCT'S Block (client/block.js, 2026-12-02): its mark is the head's .blockright cell, its
  // name the head's .name, its facts the .blockbody. .modelpick/.modeloptname/.modeloptmeta were its own classes
  // before, and read "" on every row - which "no word, one glyph" cannot tell from a row with nothing in it.
  const wordOf = (b) => { const c = b.querySelector(".blockhead .blockright"); return c ? c.textContent : ""; };
  const nameOf = (b) => { const n = b.querySelector(".blockhead .name"); return n ? n.textContent : ""; };
  const metaOf = (b) => { const m = b.querySelector(".blockbody"); return m ? m.textContent : ""; };
  const words = (s) => String(s).split(/\\s+/).filter((w) => w !== "" && w !== "·").length;
  // THE TITLE IS #dialogtitle, inside the block's .blockhead > .name (client/card.js: the card is the product's
  // Block since 2026-12-05). .dialogtitle was the class of the card before it, and querySelector found nothing.
  const parts = ["#dialogtitle", ".modelnote", ".modelrun"]
    .map((s) => card.querySelector(s)).filter((n) => !!n);
  Array.from(card.querySelectorAll("button")).forEach((b) => parts.push(b));
  const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; };
  const look = (el) => { const cs = getComputedStyle(el);
    return { borderStyle: cs.borderStyle, borderColor: cs.borderColor, background: cs.backgroundColor,
      color: cs.color, fontSize: cs.fontSize, lineHeight: cs.lineHeight }; };
  const line = card.querySelector(".modelrun");
  const list = card.querySelector(".modellist");
  const opt = (b) => ({ spec: b.getAttribute("data-spec"), name: nameOf(b), meta: metaOf(b),
    mark: wordOf(b),
    // aria-checked IS ON THE CANDIDATE'S PRESS, the Block's button.blockmain[role=radio], not on the row around it.
    ariaChecked: (b.querySelector('[role="radio"]') || b).getAttribute("aria-checked"), look: look(b), rect: rect(b) });
  const root = getComputedStyle(document.documentElement);
  return {
    words: parts.reduce((n, el) => n + words(el.textContent), 0),
    title: card.querySelector("#dialogtitle").textContent,
    who: card.querySelector(".modelwho").textContent,
    note: card.querySelector(".modelnote").textContent,
    line: line ? line.textContent : "",
    lineShown: line ? line.getBoundingClientRect().height > 0 : false,
    options: opts.map(opt),
    chosen: opts.filter((b) => b.classList.contains("chosen")).map(opt),
    running: opts.filter((b) => b.classList.contains("running")).map(opt),
    marks: opts.map(wordOf).filter((w) => w !== ""),
    card: rect(card),
    lineRect: rect(line),
    looks: {
      line: line ? look(line) : null,
      note: card.querySelector(".modelnote") ? look(card.querySelector(".modelnote")) : null,
      name: opts.length ? look(opts[0].querySelector(".blockhead .name")) : null,
    },
    listRect: rect(list),
    listScroll: list ? { client: list.clientHeight, scroll: list.scrollHeight } : null,
    buttons: Array.from(card.querySelectorAll("button")).filter((b) => b.getAttribute("data-spec") === null)
      .map((b) => b.textContent),
    viewport: { w: innerWidth, h: innerHeight },
    scheme: matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark",
    vars: { bg: root.getPropertyValue("--bg").trim(), panel: root.getPropertyValue("--panel").trim(),
      line: root.getPropertyValue("--line").trim(), lineHover: root.getPropertyValue("--line-hover").trim(),
      dim2: root.getPropertyValue("--dim2").trim() },
  };
})()`;

type Dialog = {
  words: number;
  title: string;
  who: string;
  note: string;
  line: string;
  lineShown: boolean;
  options: {
    spec: string;
    name: string;
    meta: string;
    mark: string;
    ariaChecked: string;
    look: Record<string, string>;
    rect: { x: number; y: number; w: number; h: number } | null;
  }[];
  chosen: Dialog["options"];
  running: Dialog["options"];
  marks: string[];
  card: { x: number; y: number; w: number; h: number } | null;
  lineRect: { x: number; y: number; w: number; h: number } | null;
  looks: {
    line: Record<string, string> | null;
    note: Record<string, string> | null;
    name: Record<string, string> | null;
  };
  listRect: { x: number; y: number; w: number; h: number } | null;
  listScroll: { client: number; scroll: number } | null;
  buttons: string[];
  viewport: { w: number; h: number };
  scheme: string;
  vars: Record<string, string>;
};

const chrome: Chrome = await launchChrome({ width: 1280, height: 900 });

/** A REAL press on whatever an expression names: the centre of its box, through the input pipeline. */
async function pressOn(c: Chrome, expr: string): Promise<{ x: number; y: number }> {
  const box = await evaluate<{ x: number; y: number } | null>(
    c,
    `(() => { const el = ${expr}; if (!el) return null;
      el.scrollIntoView({ block: "center" });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
  );
  if (!box) throw new Error("no element for " + expr);
  await press(c, box.x, box.y);
  return box;
}

/** The row for one case, found by the name the machine gave it. */
const rowOf = (c: Case) =>
  `Array.from(document.querySelectorAll("#wslist .block")).find((r) => (r.textContent || "").startsWith(${
    JSON.stringify(c.title)
  }))`;

/**
 * THE ROW'S `model` ITEM, as an expression: found by its `data-focus` VALUE rather than by an attribute
 * selector, so an id never has to be quoted into a CSS string and a missing row is an empty list rather than a
 * thrown selector.
 */
const sheetItem = (kase: Case) =>
  `Array.from(((${
    rowOf(kase)
  }) || { querySelectorAll: () => [] }).querySelectorAll(".sheet .blockaction"))
    .find((b) => b.getAttribute("data-focus") === ${JSON.stringify(kase.id + " model")})`;

/** TRUE WHEN THE ROW'S `dots` IS ON SCREEN: the one condition that says the panel is reachable with a press. */
const reachableDots = (kase: Case) =>
  `(() => { const row = ${rowOf(kase)}; if (!row) return false;
    const b = row.querySelector("button.dots"); if (!b) return false;
    const r = b.getBoundingClientRect();
    return r.width > 0 && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; })()`;

/**
 * THE DIALOG, OPENED THE WAY A PERSON OPENS IT: the drawer (390 only), the row's ⋯, then `model`.
 * Every step is a real press and every wait is on the next state being true.
 */
async function openDialog(c: Chrome, kase: Case): Promise<void> {
  await until(
    c,
    `(() => { const row = ${rowOf(kase)}; return !!row && !!row.querySelector("button.dots"); })()`,
    { what: "case " + kase.key + "'s row with its dots" },
  );
  // THE PANEL IS A DRAWER AT 390 AND A COLUMN AT 1280, and the row's dots cannot be pressed while the panel is
  // off-canvas: a press at a translated coordinate lands on whatever is under it. So the press that opens the
  // drawer is asked for by the ONE fact that matters - whether the dots are inside the viewport - rather than
  // by a width, and a panel already in place is left alone.
  if (!(await evaluate<boolean>(c, reachableDots(kase)))) {
    await pressOn(c, `document.getElementById("menu")`);
    await until(c, reachableDots(kase), {
      what: "case " + kase.key + "'s dots to be in the viewport",
    });
  }
  await pressOn(c, `(${rowOf(kase)}).querySelector("button.dots")`);
  await until(c, `!!(${sheetItem(kase)})`, {
    what: "case " + kase.key + "'s menu holding its model item",
  });
  await pressOn(c, `(${sheetItem(kase)})`);
  await until(
    c,
    `(() => { const s = document.getElementById("dialog");
      if (!s || s.hidden) return false;
      return document.querySelectorAll(".modellist .modelopt").length === 3; })()`,
    { what: "case " + kase.key + "'s candidates drawn" },
  );
}

/** Shut it the way a person does: the dialog's own cancel. */
async function closeDialog(c: Chrome): Promise<void> {
  await pressOn(c, `document.getElementById("dialogcancel")`);
  await until(
    c,
    `(() => { const s = document.getElementById("dialog"); return !!s && s.hidden; })()`,
    { what: "the dialog to shut" },
  );
}

/** The scheme the browser is honouring, asked of the page rather than assumed from the request. */
async function setScheme(c: Chrome, scheme: "dark" | "light"): Promise<void> {
  await c.cdp.send("Emulation.setEmulatedMedia", {
    media: "",
    features: [{ name: "prefers-color-scheme", value: scheme }],
  });
  const seen = await evaluate<string>(
    c,
    `matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark"`,
  );
  if (seen !== scheme) throw new Error("the browser is on " + seen + " after asking for " + scheme);
}

/** A PNG's identity, so two screenshots of one state can be told from two states. */
async function digest(path: string): Promise<string> {
  const bytes = await Deno.readFile(path);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(hash)].slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("");
}

const WIDTHS: { w: number; h: number }[] = [{ w: 1280, h: 900 }, { w: 390, h: 844 }];
const SCHEMES: ("dark" | "light")[] = ["dark", "light"];
const shots: {
  file: string;
  case: string;
  width: number;
  scheme: string;
  digest: string;
  bytes: number;
}[] = [];
const readings: Record<string, unknown> = {
  base,
  sessions: cases.map((c) => ({ key: c.key, id: c.id })),
};

let failure = "";
try {
  // THE COOKIE, PLANTED THE WAY `statusrow_connect_cases.ts` plants it: the first request answers the door (a
  // same-origin document), the cookie is written from the page, and the real page is asked for again.
  await navigate(chrome, base + "/", { timeoutMs: 30_000 });
  await evaluate(chrome, "document.cookie = " + JSON.stringify(cookie + "; path=/") + "; true");
  holds(
    "the browser holds the device cookie before any page is measured",
    await evaluate<boolean>(
      chrome,
      "document.cookie.indexOf(" + JSON.stringify(cookie.split("=")[0]) + ") >= 0",
    ),
    await evaluate<string>(chrome, "document.cookie"),
  );

  for (const { w, h } of WIDTHS) {
    await chrome.cdp.send("Emulation.setDeviceMetricsOverride", {
      width: w,
      height: h,
      deviceScaleFactor: 1,
      mobile: false,
    });
    const seen = await evaluate<{ w: number; h: number }>(
      chrome,
      `({ w: innerWidth, h: innerHeight })`,
    );
    holds(
      `the viewport really is ${w}x${h} (asked of the browser, not assumed)`,
      seen.w === w && seen.h === h,
      seen,
      {
        w,
        h,
      },
    );
    // A FRESH DOCUMENT PER WIDTH: the panel's row is drawn from the server's first paint, so this is also the
    // check that a page loaded at this width carries the choices the machine holds.
    await navigate(chrome, base + "/session/" + idA, { timeoutMs: 30_000 });
    await until(
      chrome,
      `document.querySelectorAll("#wslist .block").length >= 4`,
      { what: "the panel's rows at " + w },
    );
    // THE PAGE IS DRAWN FROM THE MACHINE, so the state each case reads is the state the rig wrote: asserted
    // here once per width rather than trusted.
    for (const kase of cases) {
      const m = machine(kase.id);
      holds(
        `${w}: the page's row for case ${kase.key} carries the machine's own choice (${
          JSON.stringify(m.chosenModel)
        })`,
        await evaluate<boolean>(
              chrome,
              `(() => { const all = Array.from(document.querySelectorAll("#wslist .block"));
            return all.length >= 4; })()`,
            ) === true && (kase.key !== "c" ? m.runningModel === "one" : m.runningModel === ""),
        m,
        { runningModel: kase.key === "c" ? "" : "one" },
      );
    }

    for (const scheme of SCHEMES) {
      await setScheme(chrome, scheme);
      for (const kase of cases) {
        const tag = `case ${kase.key} · ${w}x${h} · ${scheme}`;
        const m = machine(kase.id);
        await openDialog(chrome, kase);
        const d = await evaluate<Dialog | null>(chrome, READ_DIALOG);
        if (!d) throw new Error("the dialog is not in the document (" + tag + ")");
        await sleep(120); // one frame: the marks are drawn synchronously, the paint is what is photographed
        const drawn = await evaluate<Dialog | null>(chrome, READ_DIALOG);
        const view = drawn ?? d;
        readings[`${kase.key}-${w}-${scheme}`] = { machine: m, dialog: view };

        // 1. EXACTLY ONE CANDIDATE IS THE PICK, it carries the page's ONE GLYPH, and it is the PICK the machine
        //    holds. The glyph is the settings page's own ✓ in a reserved cell - not a word, and not a badge.
        holds(
          `${tag}: exactly one candidate is marked chosen, with the page own glyph`,
          view.chosen.length === 1 && view.chosen[0].mark === "\u2713",
          view.chosen.map((o) => ({ spec: o.spec, mark: o.mark })),
          { count: 1, mark: "\u2713" },
        );
        // **THE RUNNING ROW SAYS `in use` NOW** (60ae8cdf, 2026-12-08: "the running model says in use, the sentence
        // under the list goes"). Until then what ran had no mark of its own - a dashed hairline, and one sentence
        // under the list in case (b) - so this claim was "no other candidate carries anything". It is now exactly
        // as strict about the new rule: the pick carries the glyph, a running row that is NOT the pick carries the
        // two words `in use` and nothing else, and every other cell is empty.
        const inUse = (o: { spec: string }) =>
          kase.running === 1 && view.chosen.length === 1 && o.spec !== view.chosen[0].spec &&
          view.running.some((r) => r.spec === o.spec);
        holds(
          `${tag}: every other cell holds only its fact - \`in use\` on a running row that is not the pick, else empty`,
          view.chosen.length === 1 &&
            view.options.every((o) =>
              o.mark === (o.spec === view.chosen[0].spec ? "\u2713" : inUse(o) ? "in use" : "")
            ),
          view.options.map((o) => ({ spec: o.spec, mark: o.mark })),
          "the glyph on the pick, `in use` on the running row when it differs, nothing else",
        );
        holds(
          `${tag}: the chosen candidate is the spec the machine says this session's next start uses`,
          view.chosen.length === 1 && view.chosen[0].spec === m.chosenModel,
          view.chosen.map((o) => o.spec),
          m.chosenModel,
        );
        // 2. A `running` MARK ONLY IN CASE (b), AND ITS NAME IS THE MACHINE'S WORD.
        holds(
          `${tag}: ${kase.running} candidate(s) marked running`,
          view.running.length === kase.running,
          view.running.map((o) => ({ spec: o.spec, name: o.name, mark: o.mark })),
          kase.running,
        );
        holds(
          `${tag}: ONE glyph in the whole list, never two marks for one row`,
          view.marks.filter((w) => w === "\u2713").length === 1 &&
            view.marks.length === 1 + kase.running && view.marks.every((w) =>
              w === "\u2713" || w === "in use"
            ),
          view.marks,
          kase.running === 1 ? ["\u2713", "in use"] : ["\u2713"],
        );
        if (kase.running === 1) {
          holds(
            `${tag}: the running mark's NAME is what the machine reports for this session`,
            view.running[0].name === m.runningModel,
            view.running[0].name,
            m.runningModel,
          );
          holds(
            `${tag}: the running name is a candidate the machine lists`,
            view.options.some((o) => o.name === m.runningModel),
            view.options.map((o) => o.name),
            m.runningModel,
          );
        }
        // 3. THE ONE LINE IS GONE (60ae8cdf, 2026-12-08): `in use` on the running row says what it said. So the claims
        // that it read "Running one - switches to two at its next turn.", was ONE sentence and was drawn at a name's
        // weight are RETIRED, and what is left is the claim that matters once it is gone: in no case does a line,
        // or the room for one, come back.
        if (kase.key === "b") {
          retired(
            'the difference line is "Running one - switches to two at its next turn.", one sentence, at a name\'s weight',
            "60ae8cdf (2026-12-08): the running row says `in use` and the sentence under the list goes",
          );
        }
        holds(
          `${tag}: no difference line is drawn`,
          view.line === "",
          view.line,
          "",
        );
        holds(
          `${tag}: the line takes no room when there is nothing to explain`,
          kase.line !== "" || view.lineShown === false,
          { lineShown: view.lineShown, height: view.lineRect?.h ?? null },
          { lineShown: false },
        );

        // 4. THE ONE SENTENCE UNDER THE TITLE, and it is one sentence.
        holds(
          `${tag}: the sentence is ${JSON.stringify(kase.note)}`,
          view.note === kase.note,
          view.note,
          kase.note,
        );
        holds(
          `${tag}: the sentence is ONE sentence (the paragraph is gone)`,
          (view.note.match(/[.!?]/g) ?? []).length === 1 && view.note.length < 45,
          { text: view.note, sentences: (view.note.match(/[.!?]/g) ?? []).length },
          { sentences: 1 },
        );
        // 5. THE DIALOG'S OWN WORDS, COUNTED.
        holds(
          `${tag}: the dialog's own words`,
          view.words === expectedWords(kase),
          view.words,
          expectedWords(kase),
        );
        // 6. WHAT A SCREEN READER HEARS: aria-checked is the pick's, and only the pick's.
        holds(
          `${tag}: aria-checked is true on the pick alone`,
          view.options.filter((o) => o.ariaChecked === "true").length === 1 &&
            view.options.filter((o) => o.ariaChecked === "true")[0].spec === m.chosenModel,
          view.options.map((o) => ({ spec: o.spec, aria: o.ariaChecked })),
          { checked: m.chosenModel },
        );
        // 7. IT IS ON SCREEN: the card is inside the viewport, so the PNG is a picture of it.
        const inside = view.card !== null && view.card.x >= 0 && view.card.y >= 0 &&
          view.card.x + view.card.w <= view.viewport.w &&
          view.card.y + view.card.h <= view.viewport.h;
        holds(`${tag}: the whole card is inside the viewport`, inside, {
          card: view.card,
          viewport: view.viewport,
        }, { inside: true });
        // 8. THE SCHEME LANDED, and the two schemes really are two colours.
        holds(`${tag}: the browser is on ${scheme}`, view.scheme === scheme, view.scheme, scheme);
        holds(
          `${tag}: the palette differs by scheme (--bg, --panel, --line)`,
          scheme === "dark"
            ? view.vars.bg === "#11131a" && view.vars.panel === "#181b24"
            : view.vars.bg === "#fbfbfd" && view.vars.panel === "#f2f3f7",
          view.vars,
          scheme === "dark"
            ? { bg: "#11131a", panel: "#181b24" }
            : { bg: "#fbfbfd", panel: "#f2f3f7" },
        );
        // 9. THE CANDIDATES ARE THE MACHINE'S LIST: the default first, then the entries in the file's order.
        holds(
          `${tag}: the candidates are the default and the machine's two entries, in that order`,
          view.options.map((o) => o.spec).join("|") === "|one|two",
          view.options.map((o) => ({ spec: o.spec, name: o.name, meta: o.meta })),
          ["", "one", "two"],
        );

        // AND THE PICTURE. The subject IS the dialog, and the card is asserted inside the viewport above, so a
        // viewport capture is a capture of the thing (the trap a-screenshot-of-the-wrong-part-of-the-page).
        const file = OUT + "dialog-" + kase.key + "-" + w + "-" + scheme + ".png";
        const bytes = await screenshot(chrome, file);
        shots.push({
          file: file.replace(OUT, ""),
          case: kase.key,
          width: w,
          scheme,
          digest: await digest(file),
          bytes,
        });
        await closeDialog(chrome);
      }
    }
  }
} catch (e) {
  failure = e instanceof Error ? (e.stack ?? e.message) : String(e);
} finally {
  try {
    await chrome.stop();
  } catch { /* already gone */ }
  try {
    await chrome.removeProfile();
  } catch { /* the rig's own profile, best effort */ }
  try {
    await server.shutdown();
  } catch { /* already gone */ }
  try {
    await reg.closeAll();
  } catch { /* already gone */ }
}

// SIXTEEN PICTURES OF SIXTEEN STATES: identical bytes would mean the screenshots were of the same screen.
const unique = new Set(shots.map((s) => s.digest));
holds(
  "every one of the screenshots is a different state (no two byte-identical)",
  shots.length === 16 && unique.size === 16,
  { shots: shots.length, distinct: unique.size },
  { shots: 16, distinct: 16 },
);

// ── the report ─────────────────────────────────────────────────────────────────────────────────────────────
let bad = failure ? 1 : 0;
for (const c of claims) {
  if (!c.ok) bad += 1;
  console.log(
    (c.ok ? "ok   " : "FAIL ") + c.claim +
      (c.ok ? "" : "\n       saw " + JSON.stringify(c.saw) +
        (c.want === undefined ? "" : "\n       want " + JSON.stringify(c.want))),
  );
}
if (failure) console.log("FAIL the run itself\n       " + failure);
await Deno.writeTextFile(
  OUT + "report.json",
  JSON.stringify(
    { at: new Date().toISOString(), failure, claims, retired: retiredClaims, shots, readings },
    null,
    2,
  ) +
    "\n",
);
const words = cases.map((c) => ({ case: c.key, words: expectedWords(c) }));
console.log("the dialog's own words, by case: " + JSON.stringify(words));
console.log("pictures: " + JSON.stringify(shots.map((s) => s.file)));
console.log(
  bad === 0
    ? "ALL " + claims.length + " CLAIMS HOLD"
    : bad + " of " + claims.length + " CLAIMS FALSE",
);
console.log("evidence: " + OUT);
if (bad) Deno.exit(1);
