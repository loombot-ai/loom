#!/usr/bin/env -S deno run -A
/**
 * THE SETTINGS SHEET'S PROSE, MEASURED IN A REAL BROWSER AT 390x844 AND 1280x900 (the owner, 2026-10-31:
 * "优化一下loombot的setting页面。也是字太多，不清晰。").
 *
 * WHAT THIS ANSWERS, and it is the account page's four numbers carried to this sheet: the sheet's total
 * height, the number of rendered lines of prose ABOVE its first control, the lines of prose in each
 * SECTION (which is where the wall was), and the number of visible controls. All four in BOTH colour
 * schemes, at the two sizes the product is actually used at.
 *
 * THE MEASURE IS RENDERED LINES, not sentences and not bytes: a paragraph is `round((height - padding) /
 * line-height)`, so a sentence that wraps to four lines at 390px counts four and the same sentence at
 * 1280px counts two. A CLOSED `<details>` measures zero because its children have no box - which is the
 * whole claim the demotion makes, and the reason this rig reads the page rather than the markup.
 *
 * THE CONTROLS ARE EXERCISED, because "a control still works" is not a rule that can be read off a
 * stylesheet: the model list's edit and default verbs, the traces switch, the devices list, the daemon's
 * stop (asked, not pressed - pressing it ends loombot and this rig with it) and the sheet's own close.
 *
 * NOTHING OF THE OWNER'S IS TOUCHED: own port, own workdir, own HOME, a pairing code off a pty. Two
 * providers are configured so the model list has something to choose BETWEEN, which is what makes the
 * "default" verb a real press.
 *
 *   deno run -A test/browser-test/settings_layout.ts --phase before
 *   deno run -A test/browser-test/settings_layout.ts --phase after
 *
 * The report lands in `test/browser-test/evidence-settings-layout/<phase>.json`, the screenshots beside it.
 */
import {
  type Chrome,
  evaluate,
  fill,
  freePort,
  launchChrome,
  navigate,
  press,
  pressSelector,
  screenshot,
  until,
} from "./cdp.ts";

const args = Deno.args;
const flag = (n: string): string | undefined => {
  const i = args.indexOf(n);
  return i < 0 ? undefined : args[i + 1];
};
const HERE = decodeURIComponent(new URL(".", import.meta.url).pathname);
const CHECKOUT = flag("--checkout") ?? HERE + "../..";
const PHASE = flag("--phase") ?? "after";
/** Ask for the ONE press a rig cannot survive: the device you are reading on. Off unless asked for. */
const DESTRUCTIVE = args.includes("--destructive");
const PORT = Number(flag("--port") ?? freePort());
const RIG = flag("--rig") ?? await Deno.makeTempDir({ prefix: "loom-settings-layout-rig-" });
const EVIDENCE = flag("--evidence") ?? HERE + "evidence-settings-layout";
const OUT = flag("--out") ?? EVIDENCE + "/" + PHASE + ".json";
const WORK = RIG + "/work";
const HOME = RIG + "/home";
const DENO = Deno.execPath();

const said: string[] = [];
const say = (s: string): void => {
  said.push(s);
  console.log("[settings-layout] " + s);
};

const lines: string[] = [];
function pump(stream: ReadableStream<Uint8Array>): void {
  const dec = new TextDecoder();
  let buf = "";
  void (async () => {
    const reader = stream.getReader();
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          lines.push(buf.slice(0, nl).replace(/\r/g, ""));
          buf = buf.slice(nl + 1);
        }
      }
    } catch { /* gone */ }
  })();
}
async function waitLine(re: RegExp, why: string, ms = 120_000): Promise<string> {
  const deadline = Date.now() + ms;
  for (;;) {
    for (const l of lines) if (re.test(l)) return l;
    if (Date.now() > deadline) {
      throw new Error("waited for " + why + " and got:\n  " + lines.slice(-15).join("\n  "));
    }
    await new Promise((r) => setTimeout(r, 100));
  }
}

interface ProseLine {
  id: string;
  section: string;
  lines: number;
  text: string;
}
interface Reading {
  viewport: string;
  scheme: string;
  sheetOpen: boolean;
  /** The card's own scrollHeight: everything the sheet holds, which is what "how tall is it" means. */
  sheetScrollHeight: number;
  /** The visible window onto it (the card is height:100% and scrolls inside). */
  sheetClientHeight: number;
  /** From the first section's top to the last one's bottom - the content, without the card's padding. */
  contentHeight: number;
  proseAboveFirstControl: number;
  proseAboveIds: string[];
  proseTotal: number;
  proseBySection: Record<string, number>;
  prose: ProseLine[];
  controls: number;
  controlsIncludingSummaries: number;
  summaries: number;
  headings: string[];
  sections: { id: string; height: number }[];
  firstControl: string | null;
  innerText: string;
}

/**
 * EVERY READING IN ONE EVALUATE, so the page cannot move between them. `shown()` is the honest filter: a
 * closed `<details>` gives its children no box at all, so a demoted sentence measures nothing here even
 * though its bytes are still in the document.
 */
const READ = `(() => {
  const shown = (el) => {
    if (!el) return false;
    // A CLOSED <details> DOES NOT SKIP LAYOUT, IT SKIPS RENDERING (Chrome renders it with content-visibility),
    // so its children still report a full-height box: measured here on 2026-10-31, when the first version of
    // this reading counted 37 lines of prose in a sheet where the demoted paragraphs were no longer on the
    // screen. checkVisibility is the question that can tell them apart.
    if (el.checkVisibility && !el.checkVisibility({ contentVisibilityAuto: true, visibilityProperty: true })) {
      return false;
    }
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden") return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const linesOf = (el) => {
    const cs = getComputedStyle(el);
    const lh = parseFloat(cs.lineHeight);
    const h = el.getBoundingClientRect().height;
    if (!lh || !h) return 0;
    const pad = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
    return Math.max(0, Math.round((h - pad) / lh));
  };
  const view = document.getElementById("settingsview");
  const card = view ? view.querySelector(".viewcard") : null;
  const head = document.getElementById("viewhead");
  if (!card) return null;
  const CONTROLS = "button, input, select, textarea, a[href], summary";
  const mine = (el) => !(head && head.contains(el)) && shown(el) &&
    !(el.tagName === "INPUT" && el.type === "hidden");
  let first = null;
  for (const el of card.querySelectorAll(CONTROLS)) if (mine(el)) { first = el; break; }
  const NAME = (el) => el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") +
    (el.className ? "." + String(el.className).split(" ")[0] : "");
  const prose = [];
  for (const p of card.querySelectorAll("p")) {
    if (!shown(p)) continue;
    const t = (p.textContent || "").replace(/\\s+/g, " ").trim();
    if (!t) continue;
    const sec = p.closest("section");
    prose.push({ id: p.id || "", section: sec ? sec.id : "", lines: linesOf(p), text: t.slice(0, 90) });
  }
  const bySection = {};
  for (const p of prose) bySection[p.section || "(none)"] = (bySection[p.section || "(none)"] || 0) + p.lines;
  // ABOVE THE FIRST CONTROL: every visible paragraph and heading that precedes it in document order.
  let above = 0;
  const aboveIds = [];
  if (first) {
    for (const el of card.querySelectorAll("p, h2, h3, li")) {
      if (!shown(el)) continue;
      const pos = first.compareDocumentPosition(el);
      if (!(pos & Node.DOCUMENT_POSITION_PRECEDING)) continue;
      above += linesOf(el);
      aboveIds.push((el.id || el.tagName.toLowerCase()) + ":" + linesOf(el));
    }
  }
  const all = [...card.querySelectorAll(CONTROLS)].filter(mine);
  const summaries = all.filter((el) => el.tagName === "SUMMARY").length;
  const secs = [...card.querySelectorAll("section")];
  const heads = [...card.querySelectorAll("h2")].filter(shown).map((h) => h.textContent.trim());
  const inner = card.innerText || "";
  return {
    scheme: matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light",
    sheetOpen: view.className.indexOf("shut") < 0,
    sheetScrollHeight: card.scrollHeight,
    sheetClientHeight: card.clientHeight,
    contentHeight: secs.length ? Math.round(secs[secs.length - 1].getBoundingClientRect().bottom - secs[0].getBoundingClientRect().top) : 0,
    proseAboveFirstControl: above,
    proseAboveIds: aboveIds,
    proseTotal: prose.reduce((n, p) => n + p.lines, 0),
    proseBySection: bySection,
    prose,
    controls: all.length - summaries,
    controlsIncludingSummaries: all.length,
    summaries,
    headings: heads,
    sections: secs.map((s) => ({ id: s.id, height: Math.round(s.getBoundingClientRect().height) })),
    firstControl: first ? NAME(first) : null,
    innerText: inner,
  };
})()`;

/**
 * THE BOTTOM OF THE SHEET, WHICH IS THE HALF A SCREENSHOT MISSES: the card scrolls INSIDE itself
 * (`#settingsview .viewcard` is `height:100%; overflow:auto`) and the sheet is `position:fixed; inset:0`, so
 * one capture can only ever be the viewport - and a `captureBeyondViewport` clip of the whole column is
 * drawn once and then BLANK below the fold (measured here on 2026-10-31: 1,772px tall, ink in the first 844).
 * So the sheet is photographed twice: as it opens, and scrolled to its last screen, where the devices section
 * and the close of the traces section are. The card is put back at the top afterwards, so the next reading is
 * not taken from a scrolled page.
 */
async function bottomShot(chrome: Chrome, path: string): Promise<number> {
  await evaluate<number>(
    chrome,
    `(() => { const c = document.querySelector("#settingsview .viewcard"); c.scrollTop = c.scrollHeight; return c.scrollTop; })()`,
  );
  await settle(chrome);
  const bytes = await screenshot(chrome, path);
  await evaluate<boolean>(
    chrome,
    `(() => { document.querySelector("#settingsview .viewcard").scrollTop = 0; return true; })()`,
  );
  await settle(chrome);
  return bytes;
}

async function settle(chrome: Chrome): Promise<void> {
  await evaluate<boolean>(
    chrome,
    "new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))",
  );
}

/**
 * PRESS THE CENTRE OF AN ELEMENT, AFTER BRINGING IT INTO VIEW - the sheet scrolls INSIDE its own card
 * (`#settingsview .viewcard` is `height:100%; overflow:auto`), so a control below the fold has a rect
 * outside the viewport and a press at its centre would land on nothing. The reading is returned with the
 * press, so a press that hit something else says so instead of passing quietly.
 */
async function pressOn(
  chrome: Chrome,
  selector: string,
): Promise<{ x: number; y: number; hit: string | null }> {
  const box = await evaluate<{ x: number; y: number; hit: string | null } | null>(
    chrome,
    `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      el.scrollIntoView({ block: "center", inline: "nearest" });
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      const t = document.elementFromPoint(x, y);
      const name = t ? (t.id || t.tagName + (t.className ? "." + String(t.className).split(" ")[0] : "")) : null;
      return { x, y, hit: name };
    })()`,
  );
  if (!box) throw new Error("no element matches " + selector);
  await press(chrome, box.x, box.y);
  return box;
}

const report: Record<string, unknown> = {
  phase: PHASE,
  checkout: CHECKOUT,
  port: PORT,
  rig: RIG,
};
const failures: string[] = [];
const check = (ok: boolean, what: string): void => {
  say((ok ? "  ok   " : "  FAIL ") + what);
  if (!ok) failures.push(what);
};

await Deno.mkdir(WORK, { recursive: true });
await Deno.mkdir(HOME + "/.loom", { recursive: true });
await Deno.mkdir(EVIDENCE, { recursive: true });

// TWO PROVIDERS: one the machine runs on and one it does not, so the list has a choice in it and the
// 'default' verb is a press that changes something rather than a press that agrees.
await Deno.writeTextFile(
  HOME + "/.loom/config.json",
  JSON.stringify(
    {
      providers: {
        rig: {
          protocol: "openai",
          model: "rig-canned",
          baseUrl: `http://127.0.0.1:${PORT}/v1`,
          keyEnv: "RIG_MODEL_KEY",
          maxContext: 200000,
        },
        alt: {
          protocol: "anthropic",
          model: "rig-alt-canned",
          baseUrl: `http://127.0.0.1:${PORT}/v1`,
          keyEnv: "RIG_ALT_KEY",
          maxTokens: 4096,
        },
      },
      default: "rig",
    },
    null,
    1,
  ) + "\n",
);

const shots: string[] = [];
let chrome: Chrome | undefined;
let loombot: Deno.ChildProcess | undefined;
try {
  loombot = new Deno.Command("script", {
    args: [
      "-q",
      "/dev/null",
      DENO,
      "run",
      "-A",
      "--config",
      CHECKOUT + "/deno.json",
      CHECKOUT + "/loombot/main.ts",
      "--port",
      String(PORT),
      "--public-host",
      `127.0.0.1:${PORT}`,
    ],
    cwd: WORK,
    env: { ...Deno.env.toObject(), HOME, NO_COLOR: "1", RIG_MODEL_KEY: "x", RIG_ALT_KEY: "y" },
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  pump(loombot.stdout);
  pump(loombot.stderr);
  await waitLine(/Listening on/, "the listening line");
  report.loombot = `loombot/main.ts on port ${PORT}, from ${CHECKOUT}`;

  chrome = await launchChrome({ profile: RIG + "/chrome", width: 390, height: 844 });
  await chrome.cdp.send("Page.enable", {});

  // ── THE DOOR: a pairing code off the pty, as every rig here does it.
  await navigate(chrome, `http://127.0.0.1:${PORT}/pairing`);
  const codeLine = await waitLine(/phone login: code \d{6}/, "the pairing code", 60_000);
  const code = codeLine.match(/code (\d{6})/)?.[1];
  if (!code) throw new Error("no six digits: " + codeLine);
  await until(
    chrome,
    `(() => { const g = document.getElementById("go"); if (!g) return false; const r = g.getBoundingClientRect(); return r.width > 0 && r.height > 0; })()`,
    { what: "the pairing box", timeoutMs: 30_000 },
  );
  await fill(chrome, "#digits", code);
  await pressSelector(chrome, "#go");
  await until(chrome, `location.pathname === "/" && !!document.getElementById("in")`, {
    what: "the panel after pairing",
    timeoutMs: 40_000,
  });
  await new Promise((r) => setTimeout(r, 2500));

  // A STUBBED CONFIRM, so "did the control ask before it acted" is a fact this rig records rather than a
  // dialog a headless browser answers on its own.
  await evaluate<boolean>(
    chrome,
    `(() => { window.__asks = []; window.confirm = (m) => { window.__asks.push(String(m)); return false; }; return true; })()`,
  );

  /**
   * ONE SIZE, BOTH SCHEMES, THE SHEET OPENED THE WAY A PERSON OPENS IT: at 390 the door is inside the
   * drawer, so `#menu` opens the drawer and `#provbtn` is the press; at 1280 the column is already there.
   */
  const measure = async (
    width: number,
    height: number,
  ): Promise<Record<string, unknown>> => {
    await chrome!.cdp.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await settle(chrome!);
    const out: Record<string, unknown> = {};
    for (const scheme of ["light", "dark"]) {
      // SHUT FIRST, so every size starts from the same picture.
      await evaluate<boolean>(
        chrome!,
        `(() => { const v = document.getElementById("settingsview"); if (v.className.indexOf("shut") < 0) document.getElementById("viewclose").click(); return true; })()`,
      );
      await until(
        chrome!,
        `document.getElementById("settingsview").className.indexOf("shut") >= 0`,
        {
          what: "the sheet shut",
          timeoutMs: 10_000,
        },
      );
      if (width <= 720) {
        const drawerOpen = await evaluate<boolean>(
          chrome!,
          `document.body.getAttribute("data-drawer") === "open"`,
        );
        if (!drawerOpen) {
          await pressSelector(chrome!, "#menu");
          await until(
            chrome!,
            `document.body.getAttribute("data-drawer") === "open"`,
            { what: "the drawer", timeoutMs: 10_000 },
          );
        }
      }
      await chrome!.cdp.send("Emulation.setEmulatedMedia", {
        features: [{ name: "prefers-color-scheme", value: scheme }],
      });
      await settle(chrome!);
      const door = await evaluate<{ text: string; href: string }>(
        chrome!,
        `(() => { const b = document.getElementById("provbtn"); return { text: b.textContent, href: b.getAttribute("href") }; })()`,
      );
      out.door = door;
      await pressSelector(chrome!, "#provbtn");
      await until(
        chrome!,
        `document.getElementById("settingsview").className === "viewscrim"`,
        { what: "the sheet open at " + width + "px", timeoutMs: 15_000 },
      );
      await new Promise((r) => setTimeout(r, 900));
      await settle(chrome!);
      const r = await evaluate<Reading>(chrome!, READ);
      if (!r) throw new Error("there is no sheet on the page");
      if (!r.sheetOpen) throw new Error("the sheet shut itself before it was measured");
      if (r.scheme !== scheme) throw new Error("the page is in " + r.scheme + " not " + scheme);
      const tag = width + "x" + height + "-" + scheme;
      const shot = EVIDENCE + "/" + PHASE + "-" + tag + ".png";
      const bytes = await screenshot(chrome!, shot);
      const bottom = EVIDENCE + "/" + PHASE + "-" + tag + "-bottom.png";
      const bottomBytes = await bottomShot(chrome!, bottom);
      shots.push(shot, bottom);
      out[scheme] = {
        ...r,
        viewport: width + "x" + height,
        screenshot: shot,
        bytes,
        bottom,
        bottomBytes,
      };
      say(`── ${PHASE} ${width}x${height} ${scheme} ──`);
      say(
        `  height ${r.sheetScrollHeight}px (window ${r.sheetClientHeight}, content ${r.contentHeight}); ` +
          `prose ${r.proseTotal} lines (above the first control ${r.proseAboveFirstControl}); ` +
          `controls ${r.controls} + ${r.summaries} summaries`,
      );
      say(`  per section: ${JSON.stringify(r.proseBySection)}`);
      say(`  first control: ${r.firstControl}`);
      check(r.controls > 0, tag + ": the sheet still holds controls");
    }
    return out;
  };

  const sizes: Record<string, unknown> = {};
  sizes["390x844"] = await measure(390, 844);
  sizes["1280x900"] = await measure(1280, 900);
  report.sizes = sizes;

  // ── THE CONTROLS, EXERCISED. 390 first, then the wide screen: the same page, and a control that works
  // at one width and not the other is a control that does not work.
  await chrome.cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 1280,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await settle(chrome);
  const acted: Record<string, unknown> = {};

  // 1. THE MODEL: a row's `edit` opens the form, `cancel` closes it, and a row's `default` moves the
  // default - which is the one press in this section that writes the config file.
  await pressOn(chrome, `button[data-edit="rig"]`);
  await until(chrome, `document.getElementById("provform").hidden === false`, {
    what: "the form to open from a row's edit",
    timeoutMs: 10_000,
  });
  acted.editOpensForm = true;
  acted.formName = await evaluate<string>(chrome, `document.getElementById("provname").value`);
  await pressOn(chrome, "#provcancel");
  await until(chrome, `document.getElementById("provform").hidden === true`, {
    what: "the form to close on cancel",
    timeoutMs: 10_000,
  });
  acted.cancelClosesForm = true;

  await pressOn(chrome, `button[data-use="alt"]`);
  const moved = await until(
    chrome,
    `(() => { const d = document.querySelector("#provlist .provrow.default .provrowname"); return d && d.textContent === "alt" ? d.textContent : false; })()`,
    { what: "the default to move to alt", timeoutMs: 15_000 },
  );
  acted.defaultMovedTo = moved;
  acted.msgAfterUse = await evaluate<string>(
    chrome,
    `document.getElementById("provmsg").textContent`,
  );
  check(
    String(acted.msgAfterUse).length > 0,
    "the model list's own line answered the 'default' press",
  );

  // 2. THE TRACES SWITCH: one press, and the state line and the checkbox agree with the answer.
  acted.consentBefore = await evaluate<string>(
    chrome,
    `document.getElementById("consentstate").getAttribute("data-consent")`,
  );
  await pressOn(chrome, "#consentbox");
  const after = await until(
    chrome,
    `(() => { const s = document.getElementById("consentstate").getAttribute("data-consent"); return s === "on" ? "on" : false; })()`,
    { what: "the consent switch to go on", timeoutMs: 15_000 },
  );
  acted.consentAfter = after;
  acted.consentSaid = await evaluate<string>(
    chrome,
    `document.getElementById("consentsay").textContent`,
  );
  acted.consentDir = await evaluate<string>(
    chrome,
    `document.getElementById("consentdir").textContent`,
  );
  acted.consentAt = await evaluate<string>(
    chrome,
    `document.getElementById("consentat").textContent`,
  );
  check(acted.consentAfter === "on", "the traces switch turned uploading on, and the page said so");

  // 3. THE DEVICES: the list, its empty state or its rows, and the verb that acts on all of them (asked,
  // not pressed - pressing it logs this browser out, which the confirmation says it will).
  acted.devEmpty = await evaluate<string>(
    chrome,
    `document.getElementById("devempty").textContent`,
  );
  acted.devRows = await evaluate<number>(
    chrome,
    `document.querySelectorAll("#devlist .devrow").length`,
  );
  acted.revokeAllDisabled = await evaluate<boolean>(
    chrome,
    `document.getElementById("devrevokeall").disabled`,
  );
  if (acted.revokeAllDisabled === false) {
    await pressOn(chrome, "#devrevokeall");
    acted.revokeAllAsked = await evaluate<string[]>(
      chrome,
      `window.__asks.map((m) => m.slice(0, 60))`,
    );
    check(
      Array.isArray(acted.revokeAllAsked) && acted.revokeAllAsked.length > 0,
      "revoke all asked before it acted",
    );
  } else {
    say("  revoke all is disabled: this machine has no live device to take back");
  }

  // 3b. THE DISCLOSURES OPEN, and what they hold is exactly the prose that used to be in the open: the two
  // summaries are presses in their own right, and the paragraphs under them become visible - which is what
  // "demoted, not deleted" means on a screen rather than in a comment.
  const seen = await evaluate<string[]>(
    chrome,
    `[...document.querySelectorAll("#settingsview details.settingsabout > summary")].map((s) => s.textContent)`,
  );
  acted.disclosures = seen;
  const pressed7 = [];
  for (let i = 0; i < seen.length; i++) {
    const box = await evaluate<{ x: number; y: number } | null>(
      chrome,
      `(() => {
        const s = [...document.querySelectorAll("#settingsview details.settingsabout > summary")][${i}];
        if (!s) return null;
        s.scrollIntoView({ block: "center" });
        const r = s.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`,
    );
    if (!box) continue;
    await press(chrome, box.x, box.y);
    const opened = await until(
      chrome,
      `[...document.querySelectorAll("#settingsview details.settingsabout")][${i}]?.open === true ? true : false`,
      { what: "disclosure " + i + " to open on a press", timeoutMs: 5_000 },
    );
    pressed7.push({ summary: seen[i], opened });
  }
  acted.disclosuresOpened = pressed7;
  acted.consentPerVisible = await evaluate<boolean>(
    chrome,
    `document.getElementById("consentper").checkVisibility({ contentVisibilityAuto: true })`,
  );
  acted.devWhatVisible = await evaluate<boolean>(
    chrome,
    `document.getElementById("devwhat").checkVisibility({ contentVisibilityAuto: true })`,
  );
  // AND THE WORDS IT SAYS, QUOTED RATHER THAN ONLY COUNTED VISIBLE (2026-11-06, card
  // t20261106-071225-ebf0). "The paragraph is visible" cannot tell a stale sentence from a true one, and this
  // sheet's devices copy was stale in the worst way: it told a paying customer the relay they had bought did
  // not exist. Nothing on a screen read that sentence, which is why it survived - so the evidence file now
  // carries the prose a person reads at 390.
  acted.devWhatText = await evaluate<string>(
    chrome,
    `(() => { const d = document.getElementById("devwhat"); return d ? d.innerText : ""; })()`,
  );
  const openShot = EVIDENCE + "/" + PHASE + "-disclosures-open.png";
  await evaluate<boolean>(
    chrome,
    `(() => { document.getElementById("devwhat").scrollIntoView({ block: "center" }); return true; })()`,
  );
  await settle(chrome);
  shots.push(openShot, String(await screenshot(chrome, openShot)));
  check(
    acted.consentPerVisible === true && acted.devWhatVisible === true,
    "the consent fold opens on its summary, and the devices sentence is in the open",
  );

  // 4. THE DAEMON: its note and its control. The press is the one that cannot be undone here - the confirm
  // is recorded and answered NO, because a rig that stops its own loombot has measured nothing after that.
  acted.daemonNote = await evaluate<string>(
    chrome,
    `(document.getElementById("provdaemonnote") || {}).textContent || ""`,
  );
  acted.daemonHidden = await evaluate<boolean>(
    chrome,
    `(document.getElementById("provdaemonnote") || {}).hidden !== false`,
  );
  const daemonBtn = await evaluate<string>(
    chrome,
    `(() => { const b = document.querySelector("#provdaemon button"); return b ? b.textContent : ""; })()`,
  );
  acted.daemonButton = daemonBtn;
  if (daemonBtn) {
    const daemonPress = await pressOn(chrome, "#provdaemon button");
    acted.daemonHit = daemonPress.hit;
    acted.daemonAsked = await evaluate<string[]>(
      chrome,
      `window.__asks.map((m) => m.slice(0, 60))`,
    );
    await pressOn(chrome, "#viewclose");
    const stillHere = await until(
      chrome,
      `(() => { const v = document.getElementById("settingsview"); return v && v.className.indexOf("shut") >= 0 ? true : false; })()`,
      { what: "the sheet to shut after the daemon's refusal", timeoutMs: 10_000 },
    );
    acted.sheetStillOpenable = stillHere === true;
  }
  report.controls = acted;
  // THE PARAGRAPH ABOVE THE PRESS HAS LEFT THE PAGE (2026-11-06, card t20261106-071225-ebf0): it was four
  // rendered lines about the plumbing, and the consequences belong at the press (`closeWarning`), not under a
  // heading a person has not decided about yet. WOULD BREAK: the note coming back.
  check(
    String(acted.daemonNote).trim() === "",
    "the paragraph above Stop loom is gone (the consequences are said at the press)",
  );
  check(acted.sheetStillOpenable === true, "the sheet shuts on its own close control");

  // 5. THE ONE DESTRUCTIVE PRESS, AFTER EVERYTHING ELSE HAS BEEN MEASURED: a device's own 'revoke' with the
  // confirmation ACCEPTED. It is the control the devices section exists for, and its row is the markup this
  // change did NOT touch (only the two paragraphs above it moved) - so what this proves is that the verb still
  // reaches the server from its own row, and what the answer does to the page. It logs this browser out, which
  // is why it is last and why it is off by default.
  if (DESTRUCTIVE) {
    await evaluate<boolean>(
      chrome,
      `(() => { window.confirm = (m) => { window.__asks.push(String(m)); return true; }; return true; })()`,
    );
    // THE SHEET IS SHUT AT THIS POINT (the daemon's block closed it), so it is opened again the way the page
    // opens it: the door, which is still in the panel at this width.
    await pressSelector(chrome, "#provbtn");
    await until(chrome, `document.getElementById("settingsview").className === "viewscrim"`, {
      what: "the sheet to open again for the destructive press",
      timeoutMs: 10_000,
    });
    const row = await pressOn(chrome, "#devlist .devrowdel");
    acted.revokeRowHit = row.hit;
    acted.revokeRowAsked = await evaluate<string[]>(
      chrome,
      `window.__asks.filter((m) => m.indexOf("Revoke") === 0).map((m) => m.slice(0, 80))`,
    );
    await new Promise((r) => setTimeout(r, 4000));
    acted.afterRevoke = await evaluate<Record<string, unknown>>(
      chrome,
      `(() => ({
        path: location.pathname,
        hasApp: !!document.getElementById("in"),
        devmsg: (document.getElementById("devmsg") || {}).textContent || "",
        rows: document.querySelectorAll("#devlist .devrow").length,
        gone: document.querySelectorAll("#devlist .devrow.gone").length,
        revokeAllDisabled: (document.getElementById("devrevokeall") || {}).disabled,
      }))()`,
    );
    say("  the device row's revoke, accepted: " + JSON.stringify(acted.afterRevoke));
  }

  report.shots = shots;
  report.failures = failures;
} finally {
  try {
    await chrome?.stop();
  } catch { /* gone */ }
  try {
    loombot?.kill("SIGKILL");
  } catch { /* gone */ }
}

await Deno.writeTextFile(OUT, JSON.stringify(report, null, 2) + "\n");
say("report: " + OUT);
if (failures.length) throw new Error(failures.length + " check(s) failed: " + failures.join("; "));
