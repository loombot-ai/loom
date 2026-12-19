// rig: local
// THE SIDEBAR ROW'S NAME, SEEN ON THE REAL PAGE (card t20261109-232902-c4fa).
//
// WHAT THIS CLOSES. The owner reported a row reading `.. parked · waits for input` on a forty-five-turn
// session, and the naming rule was then measured in code only: `deriveName("好的")` returned `好的`,
// `deriveName("ok")` returned `ok`, and `deriveName("..")` returned `""` — so a throwaway first line named a
// long session, and a contentless one earned `(unnamed)` on a session with forty-five turns of substance.
// Both halves of that are now a rule (`loom/provenance.ts` `hasSubstance`, searched by `firstRequest`) and a
// row label (`loombot/registry.ts` `UNNAMED`/`NAMELESS`), proven in `tests/sessions_test.ts` and
// `tests/registry_test.ts` — and NOBODY HAD LOOKED AT THE ROW. This rig is the looking.
//
// WHAT IS REAL: a real loombot's own wiring (`Registry` + `serveRegistry`, the two mounts `loombot/main.ts`
// uses), a real page at `/` with the document and bundle loombot serves, real conversations written on a real
// disk by the real writers (`appendSession`, `writeSession`, `renameSession`, and `appendNotices` for the
// failure), and the rows drawn from `registry.list()` — the same `SessionSummary` the panel is drawn from in
// production. Chrome over CDP, at 1280x900 and 390x844 (macOS clamps a real window at 500, so the phone is
// `Emulation.setDeviceMetricsOverride`). FIXTURE: one conversation per case, and nothing else.
//
// ELEVEN CASES, one row each, and they are the card's cases as DATA rather than as adjectives:
//
//   `..`, `...`, `ok`, `好的`, `继续`, a picture with no words   ->  (no name yet)
//   `继续 fix the sidebar`                                       ->  itself
//   only loom spoke                                              ->  (unnamed)
//   a name the person typed                                      ->  theirs, whatever it says
//   a name a summary replaced it with                            ->  the summary
//   a conversation whose waits for input, on disk               ->  closed  (the row does NOT say
//                                                                  "parked · waits for input", which is
//                                                                  the other half of the owner's screenshot)
//
// HOW IT IS RUN: `deno task session-names-rig` from the tree root, about forty seconds. It needs a REAL
// CHROME (`CHROME=/path` overrides) and NO PORT — the server binds `port: 0` and `cdp.ts` asks the kernel for
// Chrome's — which is why it is not in `deno task check`: a gate that needed a browser would be red on a
// machine without one. `preflight` refuses to boot without Chrome, or when an earlier run's headless Chrome is
// still standing, because then the picture would be of another browser. The PNGs land in
// `test/browser-test/evidence-session-names/` beside this file, with `report.json`.
//
// THE TRAPS THIS RIG WAS BUILT THROUGH:
//   - SIX ROWS SHARE ONE NAME (`(no name yet)`), so a row is found by its `data-id`, never by its text: a
//     `find` on the title would assert six times about one row.
//   - A CLOSED ROW IS DRAWN FROM `row.json`, so the fixture writes its conversations through the real writers
//     and lets `listSessions` record the row. A fixture that wrote a row by hand would be measuring itself;
//     one that wrote `session.json` LAST would be measured through a row that still holds the derived name.
//   - THE PANEL IS A DRAWER AT 390 AND A COLUMN AT 1280: the rows are off-canvas until the drawer opens, and
//     a screenshot taken then is a picture of the conversation page.
//   - `Emulation.setDeviceMetricsOverride` is what makes the phone real, and the viewport is READ BACK rather
//     than assumed (a screenshot of the wrong size is a screenshot of the wrong page).
//   - TWO PNGs OF ONE STATE ARE ONE PNG: every capture is hashed and the run refuses if two are identical.
//   - THE LIST IS TALLER THAN THE PANEL AT BOTH WIDTHS (eleven rows, seven on screen), so each width is
//     photographed TWICE — the top and the bottom — rather than claiming rows the picture does not hold.

import {
  type Chrome,
  evaluate,
  launchChrome,
  navigate,
  press,
  screenshot,
  until,
} from "./lib/cdp.ts";
import { evidence, judged } from "./lib/rig.ts";
import { join } from "@std/path";
import { AUTH, sessionCookie } from "../../tests/authed.ts";
import { Registry } from "../../loombot/registry.ts";
import { appendNotices, noticesFile } from "../../loombot/notices.ts";
import { parseLoombotArgv, serveRegistry, sessionOptionsFor } from "../../loombot/serve.ts";
import { writeConfig } from "../../loom/providers/config.ts";
import { appendSession, renameSession, writeName, writeSession } from "../../loom/sessions.ts";

const OUT = (await evidence("session-names")) + "/";
await Deno.mkdir(OUT, { recursive: true });

/**
 * THIS RIG'S OWN BROWSER PROFILE, SPELLED HERE RATHER THAN LEFT TO `launchChrome`.
 *
 * The scratch directory is SHARED with whatever else this run is doing (two agents in one loom run share
 * `$TMPDIR`), so "a `loom-browser-rig-*` profile under my TMPDIR is an earlier run of mine" is FALSE: a
 * sibling lane's live browser sits there too, and killing it would break a run in flight. A profile at a path
 * only this rig names can only be a leftover of THIS rig, which is what the preflight may kill.
 */
const PROFILE = join(Deno.env.get("TMPDIR") ?? ".", "session-names-rig-profile");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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

/**
 * THE PREFLIGHT: WHAT THIS RIG NEEDS, ASKED BEFORE IT SPENDS A MINUTE.
 *
 * No port is fixed (both are asked of the kernel), so the way a run can be wrong is a browser that is not
 * this run's: `--headless=new` re-execs, so a killed rig leaves the real browser standing, and a run that
 * adopted it would photograph another browser's state. The leftover is ASKED FIRST, and an answer is a
 * refusal — `deno task orphans --kill` is that cleanup.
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
  const profiles = [
    ...new Set(
      new TextDecoder().decode(ps.stdout).split("\n")
        .map((l) => /--user-data-dir=(\S*loom-browser-rig-\S*)/.exec(l)?.[1])
        .filter((p): p is string => !!p),
    ),
  ];
  // **A LEFTOVER OF THIS RIG'S OWN EARLIER RUN IS KILLED, NOT REFUSED** — and the difference is measured,
  // not stylistic. `--headless=new` re-execs, so the browser survives the rig's own `stop()` (its SIGTERM
  // reaches the launcher, not the browser), and `deno task orphans --kill` does not sweep Chrome at all: on
  // this machine it answered "none" while a rig's browser was still standing. So the profile this rig NAMES
  // (`PROFILE`) is the one thing that can only be its own leftover, and a rig that cannot be run twice is not
  // a rig. Anything ELSE is still refused: that is another rig's browser — possibly a sibling lane's, live —
  // and adopting it would measure the wrong page.
  const mine = profiles.filter((p) => p === PROFILE || p.startsWith(PROFILE + "/"));
  const others = profiles.filter((p) => !mine.includes(p));
  for (const p of mine) {
    const killed = await new Deno.Command("/usr/bin/pkill", { args: ["-f", "user-data-dir=" + p] })
      .output().catch(() => undefined);
    console.log(
      "preflight: killed an earlier run of THIS rig's browser (" + p + ", pkill " +
        (killed?.code ?? "?") + ")",
    );
  }
  if (others.length) {
    throw new Error(
      others.length + " headless Chrome(s) from an earlier run are still standing (" +
        others.join(", ") + "): `deno task orphans --kill` stops them.",
    );
  }
  console.log("preflight: chrome " + chrome + "; no fixed port; evidence in " + OUT);
}
await preflight();

// ── the fixture: eleven conversations on a real disk, one per case ─────────────────────────────────────────
const work = await Deno.makeTempDir({ prefix: "session-names-work-" });
const home = await Deno.makeTempDir({ prefix: "session-names-home-" });
// A SCRIPTED PROVIDER, because a `Registry` resolves one for the first send; nothing here sends, so the file
// is only what the resolution finds.
const answers = join(home, "a.json");
await Deno.writeTextFile(answers, JSON.stringify([{ final: "ACK" }]));
writeConfig(
  { default: "rig", providers: { rig: { protocol: "scripted", model: answers } } },
  { home },
);

/** The image block a paste sends: no `text`, so it says nothing to name a session with. */
const IMAGE_BLOCK = [{ type: "image", mimeType: "image/png", data: "aGk=" }];
const human = (text: string) => ({ role: "user", from: "human", content: text });
const loomSays = (text: string) => ({
  role: "user",
  from: "loom",
  content: text,
  about: { kind: "repl", name: "default" },
});
const agentSays = (text: string) => ({ role: "assistant", from: "agent", content: text });

/** Where a session's files are, spelled out: the folder IS the id (`sessions.ts` `sessionId`). */
const sessFile = (id: string) => join(work, ".loom", "sessions", id, "conversation.jsonl");

interface Case {
  key: string;
  id: string;
  /** What the row must read, exactly as the page draws it. */
  title: string;
  /** The requests the conversation is made of, in order: a string, or the image block alone. */
  says: (string | typeof IMAGE_BLOCK)[];
  /** Runs after the conversation is written — the real verb that produced the stored name. */
  after?: (file: string) => void;
  why: string;
}

// THE IDS ARE STAMPS, as the registry's are, and distinct so a row can be addressed by one.
const CASES: Case[] = [
  {
    key: "dots",
    id: "20261109T110001-aa01",
    title: "(no name yet)",
    says: [".."],
    why: "the owner's literal: punctuation only, on a session with a turn behind it",
  },
  {
    key: "ellipsis",
    id: "20261109T110002-aa02",
    title: "(no name yet)",
    says: ["..."],
    why: "no word at all",
  },
  {
    key: "ok",
    id: "20261109T110003-aa03",
    title: "(no name yet)",
    says: ["ok"],
    why: "an acknowledgement",
  },
  {
    key: "hao",
    id: "20261109T110004-aa04",
    title: "(no name yet)",
    says: ["好的"],
    why: "the same in Chinese",
  },
  {
    key: "jixu",
    id: "20261109T110005-aa05",
    title: "(no name yet)",
    says: ["继续"],
    why: "keep going, naming nothing",
  },
  {
    key: "image",
    id: "20261109T110006-aa06",
    title: "(no name yet)",
    says: [IMAGE_BLOCK],
    why: "a picture alone says nothing to name with",
  },
  {
    key: "mixed",
    id: "20261109T110007-aa07",
    title: "继续 fix the sidebar",
    says: ["继续 fix the sidebar"],
    why: "SUBSTANCE: a throwaway word is only a throwaway when the request is made of nothing else",
  },
  {
    key: "loom-only",
    id: "20261109T110008-aa08",
    title: "(unnamed)",
    says: [],
    after: (file) => {
      // ONLY THE HARNESS AND ITS OWN REPL SPOKE: no human request at all, so no turn — the one state that IS
      // `(unnamed)`, and the word the fix must keep for it.
      writeSession(file, [
        loomSays("[loom] a notice about the run"),
        agentSays("nothing to do yet"),
        loomSays("[loom] repl:default"),
      ]);
    },
    why: "a conversation where nobody said anything: `(unnamed)` is the honest word",
  },
  {
    key: "user",
    id: "20261109T110009-aa09",
    title: "my own name for it",
    says: ["ok"],
    after: (file) => {
      // THE REAL VERB: `renameSession` is what the panel's inline edit calls. It writes `from: "user"` AND
      // patches the row, which is why a one-word name survives here and does not survive as a derivation.
      renameSession(file, "my own name for it");
    },
    why: "a name a person typed is theirs, even a throwaway — and it is never overwritten",
  },
  {
    key: "summarized",
    id: "20261109T110010-aa10",
    title: "the sidebar row's name",
    says: ["..", "ok"],
    after: (file) => {
      // A SUMMARIZER'S NAME WINS. It is written, then the conversation is rewritten by `writeSession` — the
      // writer whose row records the name it now resolves to. Writing only `session.json` would leave
      // `row.json` saying the derived name, and a CLOSED row is drawn from that file: the trap is measured,
      // not assumed, and it is why the two writes are in this order.
      writeName(file, { name: "the sidebar row's name", from: "summarized" });
      writeSession(file, [human(".."), agentSays("ACK"), human("ok"), agentSays("ACK")]);
    },
    why: "a stored summary outranks the derivation, including where there is nothing to derive",
  },
  {
    key: "failed",
    id: "20261109T110011-aa11",
    title: "继续 fix the sidebar",
    says: ["继续 fix the sidebar"],
    after: (file) => {
      // THE OWNER'S DISK SHAPE: a session whose waits for input, closed, with the harness's notice beside the
      // conversation and stamped with that instant. Written through `appendNotices`, the function the
      // handoff path calls — so the row is being asked the question the screenshot asked.
      appendNotices(noticesFile(file), [{
        at: Date.now() - 3_600_000,
        text: "[loom] provider error: your account is not authorized",
      }]);
    },
    why: "the row's OTHER half: what does a closed session whose waits for input say",
  },
];

// ONE CONVERSATION PER CASE, WRITTEN BY THE WRITERS THAT WRITE THEM IN PRODUCTION.
for (const kase of CASES) {
  const file = sessFile(kase.id);
  // A human message with no words is the image block alone; `render` sends it that way (`worker/agent.ts`).
  const msgs = kase.says.map((s) =>
    typeof s === "string" ? human(s) : { role: "user", from: "human", content: s }
  );
  // ACK replies, so every case is a conversation and not a lone request — and ONE TURN AT A TIME, which is
  // how a conversation is written: `appendSession` is the writer a turn uses.
  for (const m of msgs) {
    appendSession(file, [m, agentSays("ACK")]);
  }
  // AND THEN THE VERB THIS CASE IS ABOUT, if it has one (`renameSession`, a summary, a notice).
  kase.after?.(file);
}

// ── the machine ────────────────────────────────────────────────────────────────────────────────────────────
const parsed = parseLoombotArgv([]);
if (parsed.kind !== "ok") throw new Error("argv: " + JSON.stringify(parsed));
const reg = new Registry({
  home,
  workdir: work,
  sessionOptions: sessionOptionsFor(parsed.args.agent, { home }),
});
const server = serveRegistry(reg, 0, { ...AUTH, scope: work, home });
const base = "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port;
// THE COOKIE'S NAME IS SCOPED TO THE SERVER'S SCOPE, not to HOME: `cookieName(scope)` is what the page's
// browser would have after pairing, so it is minted for the scope this server was given — minting it for
// HOME (as `model_dialog_rig.ts` can, where the two are one directory) gets a cookie the door ignores, and
// every page answers 303 /pairing.
const cookie = await sessionCookie(work);

/** The machine's own answer per case — what the page must be drawing, read from the registry, not the DOM. */
const machine = () => {
  const rows = reg.list();
  const out: Record<string, { title: string; turns: number; last: string; stalled: boolean }> = {};
  for (const k of CASES) {
    const r = rows.find((x) => x.id === k.id);
    out[k.key] = {
      title: r?.title ?? "(no row)",
      turns: r?.turns ?? -1,
      last: r?.last ?? "",
      // THE MACHINE'S ANSWER ABOUT THE FAILED TURN: `stalled` is derived from the notices file AND a live
      // agent (`registry.ts`), so a closed session has none — which is the other half of the verdict.
      stalled: Boolean(reg.stalled(k.id)),
    };
  }
  return out;
};

/**
 * ONE ROW AS THE PAGE DRAWS IT, by the id it carries rather than by the text it shows: six of these rows say
 * the same words, so a text lookup would assert six times about whichever row it found first.
 */
const READ_ROW = (id: string) =>
  `(() => {
  const row = Array.from(document.querySelectorAll("#wslist .block"))
    .find((r) => r.getAttribute("data-id") === ${JSON.stringify(id)});
  if (!row) return null;
  const name = row.querySelector(".name");
  // THE ROW IS THE PRODUCT'S Block (client/block.js, 99d25ce7): the state word is its .blockright, the activity
  // line its .blockbody, and the dot sits in the .blockmark cell before the name. .st, .about and .name .dot were
  // the row's classes before it, and each read "" - which a claim on the word or the turns cannot tell from silence.
  const st = row.querySelector(".blockhead .blockright");
  return {
    name: (name ? name.textContent : "").trim(),
    word: (st ? st.textContent : "").trim(),
    about: (row.querySelector(".blockbody") || {}).textContent || "",
    dot: ((row.querySelector(".blockmark .dot") || {}).className) || "",
    tip: name ? name.getAttribute("title") : null,
    visible: (() => { const r = row.getBoundingClientRect();
      return r.width > 0 && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; })(),
  };
})()`;

/** A PRESS ON AN ELEMENT'S OWN CENTRE — a synthetic `click()` arrives at 0,0 and lands on nothing. */
async function pressOn(chrome: Chrome, expression: string): Promise<void> {
  const box = await evaluate<{ x: number; y: number } | null>(
    chrome,
    `(() => { const el = (${expression}); if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
  );
  if (!box) throw new Error("nothing to press: " + expression);
  await press(chrome, box.x, box.y);
}

/** TRUE WHEN THE PANEL IS REACHABLE WITH A PRESS: the rows' own geometry, not a width. */
const rowsInView = `(() => {
  const rows = Array.from(document.querySelectorAll("#wslist .block"));
  if (!rows.length) return false;
  const r = rows[0].getBoundingClientRect();
  return r.width > 0 && r.left >= 0 && r.right <= innerWidth;
})()`;

/** A PNG's identity, so two screenshots of one state can be told from two states. */
async function digest(path: string): Promise<string> {
  const bytes = await Deno.readFile(path);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(hash)].slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("");
}

const WIDTHS: { w: number; h: number }[] = [{ w: 1280, h: 900 }, { w: 390, h: 844 }];
const shots: { file: string; width: number; what: string; digest: string; bytes: number }[] = [];
const readings: Record<string, unknown> = {
  base,
  work,
  cases: CASES.map((c) => ({ key: c.key, id: c.id })),
};

const chrome: Chrome = await launchChrome({ width: 1280, height: 900, profile: PROFILE });
let failure = "";
try {
  // THE COOKIE, PLANTED THE WAY `model_dialog_rig.ts` plants it: the first request answers the door (a
  // same-origin document), the cookie is written from the page, and the real page is asked for again.
  await navigate(chrome, base + "/", { timeoutMs: 30_000 });
  await evaluate(chrome, "document.cookie = " + JSON.stringify(cookie + "; path=/") + "; true");
  holds(
    "the door's cookie is in the page",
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
      "({ w: innerWidth, h: innerHeight })",
    );
    holds(
      `the viewport really is ${w}x${h} (asked of the browser, not assumed)`,
      seen.w === w && seen.h === h,
      seen,
      { w, h },
    );

    // A FRESH DOCUMENT PER WIDTH: the rows are drawn from the machine's first paint, so this is also the
    // check that a page loaded at this width carries the names the machine holds.
    await navigate(chrome, base + "/", { timeoutMs: 30_000 });
    await until(chrome, `document.querySelectorAll("#wslist .block").length >= ${CASES.length}`, {
      what: `the panel's ${CASES.length} rows at ${w}`,
    });
    // 390 IS A DRAWER: the rows exist in the document but sit off-canvas until the menu is pressed, and a
    // screenshot taken then is a picture of the conversation page.
    if (!(await evaluate<boolean>(chrome, rowsInView))) {
      // THE MENU, PRESSED WHERE IT IS: the panel is a drawer, and a press at an invented coordinate lands on
      // the conversation page underneath.
      await pressOn(chrome, 'document.getElementById("menu")');
      await until(chrome, rowsInView, { what: `the panel's rows in the viewport at ${w}` });
    }

    // THE MACHINE'S ANSWER, ONCE PER WIDTH, and the page's compared with it row by row.
    const byId = machine();
    for (const kase of CASES) {
      const drawn = await evaluate<
        {
          name: string;
          word: string;
          about: string;
          dot: string;
          tip: string | null;
          visible: boolean;
        } | null
      >(chrome, READ_ROW(kase.id));
      if (!drawn) throw new Error(`no row for case ${kase.key} at ${w}`);
      readings[`${kase.key}-${w}`] = { machine: byId[kase.key], row: drawn };
      holds(
        `${w} · ${kase.key}: the row is drawn, and it reads ${
          JSON.stringify(kase.title)
        } — ${kase.why}`,
        drawn.name === kase.title,
        drawn.name,
        kase.title,
      );
      holds(
        `${w} · ${kase.key}: and the row says what the machine says about it`,
        drawn.name === byId[kase.key].title,
        { row: drawn.name, machine: byId[kase.key].title },
        { same: true },
      );
      // THE `about` LINE IS THE TURNS, so a `(no name yet)` row cannot be one that has said nothing: this is
      // the half of the owner's screenshot that said `(unnamed)` about forty-five turns.
      holds(
        `${w} · ${kase.key}: the row's activity line counts its turns`,
        drawn.about.includes(
          byId[kase.key].turns === 1 ? "1 turn ·" : byId[kase.key].turns + " turns ·",
        ) ||
          byId[kase.key].turns === 0 && !/\d turns?/.test(drawn.about),
        drawn.about,
        { turns: byId[kase.key].turns },
      );
    }

    // ── THE ROW'S OTHER HALF: `parked · waits for input` ─────────────────────────────────────────────────
    // A SESSION WHOSE LAST TURN FAILED AND IS NOW CLOSED says `closed` — and the failure is nowhere on the
    // row. That is what the pair is, measured from both ends: `Registry.stalled` answers `false` for a
    // session with no worker (the notice is on disk and no agent is reading it), and the panel draws the
    // word the state frame says, which for a session nobody started is `closed`.
    const failed = await evaluate<{ name: string; word: string; dot: string } | null>(
      chrome,
      READ_ROW(CASES.find((c) => c.key === "failed")!.id),
    );
    holds(
      `${w} · the failed-turn row says \`closed\` and does NOT claim \`parked · waits for input\``,
      failed !== null && failed.word === "closed" && !failed.word.includes("parked"),
      failed,
      { word: "closed" },
    );
    holds(
      `${w} · and the machine agrees there is nothing stalled about a session with no worker`,
      byIdFailedStalled(byId) === false,
      byIdFailedStalled(byId),
      false,
    );
    holds(
      `${w} · the name of that row is its first substantial request, not its failure`,
      failed !== null && failed.name === "继续 fix the sidebar",
      failed?.name,
      "继续 fix the sidebar",
    );

    // THE OPEN ROWS: every one of the six throwaway rows SAYS the same words, which is the fact and also the
    // reason the lookup above is by id.
    const names = await evaluate<string[]>(
      chrome,
      `Array.from(document.querySelectorAll("#wslist .block .name")).map((n) => n.textContent.trim())`,
    );
    holds(
      `${w} · six rows read \`(no name yet)\` and one reads \`(unnamed)\` — the two different no-names`,
      names.filter((n) => n === "(no name yet)").length === 6 &&
        names.filter((n) => n === "(unnamed)").length === 1,
      names,
      { nameless: 6, unnamed: 1 },
    );
    holds(
      `${w} · no row shows an id (the addressable half is never displayed)`,
      !names.some((n) => /^\d{8}T\d{6}/.test(n)),
      names,
      { ids: 0 },
    );

    // AND THE PICTURE. The subject IS the panel, so the capture is the viewport the rows were asserted in.
    const file = OUT + "names-" + w + ".png";
    // THE BYTES FIRST, THEN THE HASH: a digest taken before the capture reads a file that is not there.
    const bytes = await screenshot(chrome, file);
    shots.push({
      file: file.replace(OUT, ""),
      width: w,
      what: "the panel's rows, all " + CASES.length + " of them",
      digest: await digest(file),
      bytes,
    });
    {
      // **THE LIST IS TALLER THAN THE PANEL AT BOTH WIDTHS** — eleven rows, seven of them on screen — so the
      // rows below the fold are photographed too: a picture that stops at the seventh row would report four
      // cases as unmeasured, and a rig that asserts in the DOM but only photographs the top is how a claim
      // gets reported about a row nobody looked at.
      await evaluate(
        chrome,
        `(() => { const rows = Array.from(document.querySelectorAll("#wslist .block"));
          rows[rows.length - 1].scrollIntoView({ block: "end" }); return true; })()`,
      );
      await sleep(200);
      const bottom = OUT + "names-" + w + "-bottom.png";
      const more = await screenshot(chrome, bottom);
      shots.push({
        file: bottom.replace(OUT, ""),
        width: w,
        what: "the panel's rows, scrolled to the last one",
        digest: await digest(bottom),
        bytes: more,
      });
    }
  }
} catch (e) {
  failure = e instanceof Error ? (e.stack ?? e.message) : String(e);
} finally {
  try {
    await chrome.stop();
    // AND THE BROWSER ITSELF: `stop()` SIGTERMs the process it launched, and a `--headless=new` browser is a
    // re-exec'd child of it, so without this the page this run measured stays alive for the next one.
    await new Deno.Command("/usr/bin/pkill", { args: ["-f", "user-data-dir=" + chrome.profile] })
      .output().catch(() => undefined);
  } catch { /* already gone */ }
  try {
    // THE PROFILE IS THE RIG'S OWN (`launchChrome` is told the path), so `removeProfile` declines to delete a
    // caller's tree and this is the caller: 130 MB per run of a real page, and a next run that must not find
    // this one's.
    await Deno.remove(PROFILE, { recursive: true }).catch(() => {});
  } catch { /* best effort */ }
  try {
    await server.shutdown();
  } catch { /* already gone */ }
  try {
    await reg.closeAll();
  } catch { /* already gone */ }
}

/** `stalled` for the failed case, out of the map `machine()` answered with. */
function byIdFailedStalled(byId: Record<string, { stalled: boolean }>): boolean | undefined {
  return byId["failed"]?.stalled;
}

// THREE PICTURES OF THREE STATES: identical bytes would mean the screenshots were of the same screen.
const unique = new Set(shots.map((s) => s.digest));
holds(
  "every screenshot is a different state (no two byte-identical)",
  shots.length === 4 && unique.size === 4,
  { shots: shots.length, distinct: unique.size },
  { shots: 4, distinct: 4 },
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
  JSON.stringify({ at: new Date().toISOString(), failure, claims, shots, readings }, null, 2) +
    "\n",
);
console.log("pictures: " + JSON.stringify(shots.map((s) => s.file)));
judged(claims.length);
console.log(
  bad === 0
    ? "ALL " + claims.length + " CLAIMS HOLD"
    : bad + " of " + claims.length + " CLAIMS FALSE",
);
console.log("evidence: " + OUT);
if (bad) Deno.exit(1);
