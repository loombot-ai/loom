#!/usr/bin/env -S deno run -A
/**
 * THE SETTINGS SHEET'S OWN HEADER, IN A REAL BROWSER AT 390x844 (card t20261028-223848-8416).
 *
 * WHAT THE UNIT TEST CANNOT SAY. `tests/settings_header_test.ts` holds the markup and the rules — one header,
 * one close control, the shared drawing, no app strip, no z-index. None of that is a SCREEN: a rule can reach
 * an element and still look wrong, and the claims here are all of that kind.
 *
 *   1. THE MARK IS RENDERED — a 20px box rather than the 128px the SVG is authored at, and INK ON THE PAGE in
 *      the colour the header sets. Measured from PIXELS: the mark's own box is captured, decoded back in the
 *      page and its ink found and averaged, so a glyph that drew the file's fallback (#141414 on a dark page —
 *      the bug `shared/brand_icon.ts` records) fails here and passes nothing.
 *   2. BOTH SCHEMES, in the same tab, by emulating the media feature the palette switches on.
 *   3. THE TOP ROW IS COVERED, AND NOT REACHABLE: `document.elementFromPoint` at a top-row control's own centre
 *      answers with something inside the sheet, and a REAL mouse press there does not open the drawer. The app
 *      strip is measured the same way — but on a machine with no app the rule is `display:none`
 *      (`#appmenubtn { display:none }`, shown by `body[data-apps="some"]`), so registering a real app would
 *      need an MCP server and an agent turn. THE RIG THEREFORE FORCES THAT ONE ATTRIBUTE, which is the page's
 *      own switch and nothing else, and says so where it does it; the strip's box is then measured open and
 *      closed, and the two are compared pixel for pixel.
 *   4. THE HEADER DOES NOT OVERLAP THE SHEET'S FIRST CONTROL, and the way out is inside the screen.
 *   5. AND THE STRIP COMES BACK when the sheet closes — the same hit test answers the strip's own button.
 *
 * NOTHING OF THE OWNER'S IS TOUCHED: own port, own workdir, own HOME, a pairing code off a pty (a pipe prints
 * none, by design — `loombot/pair_code.ts`), and a provider in the rig's own config so the sheet arrives SHUT (a
 * machine with no model ships it open, which is a different picture). No agent turn is run.
 *
 *   deno run -A test/browser-test/settings_header.ts
 *   deno run -A test/browser-test/settings_header.ts --evidence <dir> --port 7799 --rig <scratch>
 *
 * The screenshots and `report.json` land in `test/browser-test/evidence-settings-header/`.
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
const PORT = Number(flag("--port") ?? freePort());
const RIG = flag("--rig") ?? await Deno.makeTempDir({ prefix: "loom-settings-header-rig-" });
const EVIDENCE = flag("--evidence") ?? HERE + "evidence-settings-header";
const WORK = RIG + "/work";
const HOME = RIG + "/home";
const DENO = Deno.execPath();
const WIDTH = 390;
const HEIGHT = 844;

const said: string[] = [];
const say = (s: string): void => {
  said.push(s);
  console.log("[settings-header] " + s);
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

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
  top: number;
  bottom: number;
  left: number;
  right: number;
}
interface Hit extends Box {
  /** The top element at the box's centre, named. */
  onTop: string | null;
  /** Its nearest id, up the tree and including itself - which control a finger would be touching. */
  onTopId: string | null;
  /** Whether that element is inside the settings sheet. */
  onTopInSheet: boolean;
  /** Whether it is the app strip's control, or something inside it. */
  onTopInAppButton: boolean;
}
interface Reading {
  url: string;
  scheme: string;
  viewClass: string | null;
  headerText: string | null;
  header: Box | null;
  mark:
    | (Box & { stroke: string; strokeWidth: string; authored: string; inlineIn: string | null })
    | null;
  headerColor: string | null;
  cardBg: string | null;
  close: Box | null;
  firstControl: ({ id: string; tag: string; section: string } & Box) | null;
  overlapPx: number | null;
  menuButton: Hit | null;
  appButton: Hit | null;
  appExpanded: string | null;
  appMenuHidden: boolean | null;
  drawerOpen: boolean;
  docScrollW: number;
  innerW: number;
  innerH: number;
}

/**
 * EVERY READING IN ONE EVALUATE, so the page cannot move between them. The hit test is the honest half:
 * `elementFromPoint` answers what a finger would touch, which is what "reachable" means and what
 * `getComputedStyle` cannot say about an element sitting UNDER a scrim.
 */
const READ = `(() => {
  const box = (el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right) }; };
  const view = document.getElementById("settingsview");
  const card = view ? view.querySelector(".viewcard") : null;
  const head = document.getElementById("viewhead");
  const mark = head ? head.querySelector("svg") : null;
  const close = document.getElementById("viewclose");
  // THE FIRST CONTROL UNDER THE HEADER: the sheet's own first control that is not the header's way out.
  let first = null;
  if (card && head) {
    for (const el of card.querySelectorAll("button, input, select, textarea, a")) {
      if (head.contains(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      first = el;
      break;
    }
  }
  const hit = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    const name = (n) => n ? (n.id ? "#" + n.id : n.tagName.toLowerCase() + (n.className ? "." + String(n.className).split(" ")[0] : "")) : null;
    const nearestId = top && top.closest ? (top.closest("[id]") || {}).id || null : null;
    return Object.assign({}, box(el), { onTop: name(top), onTopId: nearestId, onTopInSheet: !!(top && top.closest && top.closest("#settingsview")), onTopInAppButton: !!(top && top.closest && top.closest("#appmenubtn")) });
  };
  const appBtn = document.getElementById("appmenubtn");
  const appMenu = document.getElementById("appmenu");
  return {
    url: location.href,
    scheme: matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light",
    viewClass: view ? view.className : null,
    headerText: head ? head.textContent.replace(/\\s+/g, " ").trim() : null,
    header: head ? box(head) : null,
    mark: mark ? Object.assign({}, box(mark), {
      stroke: getComputedStyle(mark).stroke,
      strokeWidth: getComputedStyle(mark).strokeWidth,
      authored: (mark.getAttribute("width") || "") + "x" + (mark.getAttribute("height") || ""),
      inlineIn: mark.parentElement ? (mark.parentElement.className || "(none)") : null,
    }) : null,
    headerColor: head ? getComputedStyle(head).color : null,
    cardBg: card ? getComputedStyle(card).backgroundColor : null,
    close: close ? box(close) : null,
    firstControl: first ? Object.assign({ id: first.id, tag: first.tagName.toLowerCase(), section: (first.closest("section") || {}).id || "" }, box(first)) : null,
    overlapPx: (head && first) ? Math.round(head.getBoundingClientRect().bottom - first.getBoundingClientRect().top) : null,
    menuButton: hit(document.getElementById("menu")),
    appButton: hit(appBtn),
    appExpanded: appBtn ? appBtn.getAttribute("aria-expanded") : null,
    appMenuHidden: appMenu ? !!appMenu.hidden : null,
    drawerOpen: document.body.getAttribute("data-drawer") === "open",
    docScrollW: document.documentElement.scrollWidth,
    innerW: innerWidth,
    innerH: innerHeight,
  };
})()`;

/** The PNG of one box on the screen, base64, for a pixel reading or a before/after comparison. */
async function shotOf(chrome: Chrome, at: Box): Promise<string> {
  const clip = {
    x: at.x,
    y: at.y,
    width: Math.max(at.w, 1),
    height: Math.max(at.h, 1),
    scale: 1,
  };
  const shot = await chrome.cdp.send("Page.captureScreenshot", { format: "png", clip });
  const data = String((shot.result as { data?: string }).data ?? "");
  if (!data) throw new Error("no pixels came back for the box at " + JSON.stringify(at));
  return data;
}

/**
 * THE INK IN ONE BOX, COUNTED FROM PIXELS. The browser is the decoder: the clip is decoded back in the page and
 * every pixel that differs from the box's own corner is ink. `strongestInk` is the pixel with the largest
 * distance from the background — the one a thin antialiased stroke still draws at nearly full coverage — and
 * that is the number to hold to the colour; `meanInk` is the blend over all of them and is reported for shape.
 */
async function inkOf(chrome: Chrome, png: string): Promise<Record<string, unknown>> {
  return await evaluate<Record<string, unknown>>(
    chrome,
    `(async () => {
      const img = new Image();
      img.src = "data:image/png;base64," + ${JSON.stringify(png)};
      await img.decode();
      const c = new OffscreenCanvas(img.width, img.height);
      const g = c.getContext("2d");
      g.drawImage(img, 0, 0);
      const px = g.getImageData(0, 0, img.width, img.height).data;
      const bg = [px[0], px[1], px[2]];
      let n = 0, sr = 0, sg = 0, sb = 0, strongest = null, bestD = -1;
      for (let i = 0; i < px.length; i += 4) {
        const r = px[i], gg = px[i + 1], b = px[i + 2];
        const d = Math.abs(r - bg[0]) + Math.abs(gg - bg[1]) + Math.abs(b - bg[2]);
        if (d < 60) continue;
        n++; sr += r; sg += gg; sb += b;
        if (d > bestD) { bestD = d; strongest = [r, gg, b]; }
      }
      return {
        w: img.width, h: img.height, bg,
        inkPixels: n,
        meanInk: n ? [Math.round(sr / n), Math.round(sg / n), Math.round(sb / n)] : null,
        strongestInk: strongest,
      };
    })()`,
  );
}

/** How many pixels of two boxes of the screen differ, decoded side by side in the page. */
async function diffOf(
  chrome: Chrome,
  one: string,
  two: string,
): Promise<Record<string, unknown>> {
  return await evaluate<Record<string, unknown>>(
    chrome,
    `(async () => {
      const load = async (b64) => {
        const img = new Image();
        img.src = "data:image/png;base64," + b64;
        await img.decode();
        const c = new OffscreenCanvas(img.width, img.height);
        const g = c.getContext("2d");
        g.drawImage(img, 0, 0);
        return g.getImageData(0, 0, img.width, img.height);
      };
      const a = await load(${JSON.stringify(one)});
      const b = await load(${JSON.stringify(two)});
      if (a.width !== b.width || a.height !== b.height) return { sizes: [a.width, a.height, b.width, b.height] };
      let differ = 0;
      const total = a.width * a.height;
      for (let i = 0; i < a.data.length; i += 4) {
        if (Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2]) > 30) differ++;
      }
      return { w: a.width, h: a.height, total, differ };
    })()`,
  );
}

/** "rgb(26, 29, 36)" -> [26, 29, 36]; null when the browser says something else. */
function rgbOf(css: string | null): number[] | null {
  const m = (css ?? "").match(/rgba?\(([^)]+)\)/);
  if (!m) return null;
  const parts = m[1].split(",").map((s) => Number(s.trim()));
  return parts.length >= 3 ? [parts[0], parts[1], parts[2]] : null;
}
function distance(a: readonly number[], b: readonly number[]): number {
  return Math.round(
    Math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2),
  );
}

/** Two frames, because a media change is applied at that beat. */
async function settle(chrome: Chrome): Promise<void> {
  await evaluate<boolean>(
    chrome,
    "new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))",
  );
}

const report: Record<string, unknown> = {
  checkout: CHECKOUT,
  port: PORT,
  rig: RIG,
  viewport: `${WIDTH}x${HEIGHT}`,
};
const failures: string[] = [];
const check = (ok: boolean, what: string): void => {
  say((ok ? "  ok   " : "  FAIL ") + what);
  if (!ok) failures.push(what);
};

await Deno.mkdir(WORK, { recursive: true });
await Deno.mkdir(HOME + "/.loom", { recursive: true });
await Deno.mkdir(EVIDENCE, { recursive: true });

// A PROVIDER, SO THE SHEET ARRIVES SHUT: with nothing configured the machine ships it OPEN (the empty state has
// to be readable before the script runs), which is the one picture this rig does not want to measure.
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
    env: { ...Deno.env.toObject(), HOME, NO_COLOR: "1", RIG_MODEL_KEY: "rig-canned" },
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  pump(loombot.stdout);
  pump(loombot.stderr);
  await waitLine(/Listening on/, "the listening line");
  const workdir = await waitLine(
    /workdir .* every session may read and write there/,
    "the workdir line",
  );
  if (!workdir.includes(WORK)) throw new Error("loombot took another workdir: " + workdir);
  report.workdir = workdir.trim();
  report.loombot = `loombot/main.ts on port ${PORT}, from ${CHECKOUT}`;

  chrome = await launchChrome({ profile: RIG + "/chrome", width: WIDTH, height: HEIGHT });
  await chrome.cdp.send("Page.enable", {});

  // ── THE DOOR: a pairing code off the pty, as every rig here does it.
  await navigate(chrome, `http://127.0.0.1:${PORT}/pairing`);
  const codeLine = await waitLine(/phone login: code \d{6}/, "the pairing code", 30_000);
  const code = codeLine.match(/code (\d{6})/)?.[1];
  if (!code) throw new Error("no six digits: " + codeLine);
  await until(
    chrome,
    `(() => { const g = document.getElementById("go"); if (!g) return false; const r = g.getBoundingClientRect(); return r.width > 0 && r.height > 0; })()`,
    { what: "the pairing box", timeoutMs: 20_000 },
  );
  await fill(chrome, "#digits", code);
  await pressSelector(chrome, "#go");
  await until(chrome, `location.pathname === "/" && !!document.getElementById("in")`, {
    what: "the panel after pairing",
    timeoutMs: 30_000,
  });
  await new Promise((r) => setTimeout(r, 1500));
  await chrome.cdp.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-color-scheme", value: "light" }],
  });
  await settle(chrome);

  // ── 0. SHUT AT REST, which is the picture the top row is in.
  const shut = await evaluate<Reading>(chrome, READ);
  report.shutAtRest = shut;
  check(shut.viewClass === "viewscrim shut", "the sheet arrives shut on the machine's page");

  // ── 1. THE PRESS PATH, AS A PHONE TAKES IT. The door is inside the DRAWER at 390px, so the list control
  // opens the drawer and `#provbtn` is the press. (A press aimed at an element with no size lands at (0,0) and
  // reads as a dead click — the trap `test/browser-test/AGENT.md` records — so the drawer is opened first and
  // the panel is waited for.)
  await pressSelector(chrome, "#menu");
  await until(chrome, `getComputedStyle(document.getElementById("panel")).display !== "none"`, {
    what: "the drawer to open",
    timeoutMs: 10_000,
  });
  await pressSelector(chrome, "#provbtn");
  await until(chrome, `document.getElementById("settingsview").className === "viewscrim"`, {
    what: "the sheet to open on a press",
    timeoutMs: 10_000,
  });
  await settle(chrome);
  const pressed = await evaluate<Reading>(chrome, READ);
  report.pressOpened = pressed;
  check(
    pressed.viewClass === "viewscrim" && pressed.headerText === "settings close",
    "the door's press on a phone opens a sheet whose header says what it is (" +
      JSON.stringify(pressed.headerText) + ")",
  );
  say("the door's press, after the drawer, opened the sheet at " + pressed.url);

  // ── 2. THE WAY OUT: the sheet shuts on its own close control, and the top row is a page again.
  await pressSelector(chrome, "#viewclose");
  await until(chrome, `document.getElementById("settingsview").className === "viewscrim shut"`, {
    what: "the sheet to shut on the close control",
    timeoutMs: 10_000,
  });
  await new Promise((r) => setTimeout(r, 600));
  const closedAfterPress = await evaluate<Reading>(chrome, READ);
  report.closedAfterPress = closedAfterPress;
  check(
    closedAfterPress.viewClass === "viewscrim shut" &&
      closedAfterPress.menuButton?.onTopId === "menu",
    "closing the sheet hands the top row back: what is at the list control's centre is #menu (" +
      JSON.stringify(closedAfterPress.menuButton?.onTopId) + ")",
  );
  const shotClosed = EVIDENCE + "/settings-closed-390x844-light.png";
  await screenshot(chrome, shotClosed);
  shots.push(shotClosed);

  // ── 3. THE SETTINGS ADDRESS, WHERE THE MEASUREMENTS ARE TAKEN: `/settings` is the same document and the
  // sheet opens on arrival — and a fresh document has no drawer state to describe the picture.
  await navigate(chrome, `http://127.0.0.1:${PORT}/settings`, { timeoutMs: 30_000 });
  await until(chrome, `document.getElementById("settingsview").className === "viewscrim"`, {
    what: "the sheet to open at /settings",
    timeoutMs: 15_000,
  });
  await settle(chrome);
  const atAddress = await evaluate<Reading>(chrome, READ);
  report.atSettingsAddress = atAddress;
  check(
    atAddress.viewClass === "viewscrim" && atAddress.headerText === "settings close",
    "at /settings the header is the title and the one way out (" +
      JSON.stringify(atAddress.headerText) + ")",
  );
  check(
    atAddress.appButton === null,
    "this machine has no app, so the strip's own control has no box at all (#appmenubtn is display:none " +
      "until body[data-apps=some]) - the row it lives in is measured below",
  );

  // ── 4. LIGHT, then DARK, in the same tab: the same drawing has to be ink in both.
  const schemes: Record<string, unknown> = {};
  for (const scheme of ["light", "dark"]) {
    await chrome.cdp.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-color-scheme", value: scheme }],
    });
    await settle(chrome);
    const r = await evaluate<Reading>(chrome, READ);
    if (r.scheme !== scheme) {
      throw new Error("the page is in " + r.scheme + " while " + scheme + " is emulated");
    }
    if (!r.mark) throw new Error("there is no mark in the sheet's header");
    // THE APP STRIP IS NOT MEASURED HERE: this machine has registered no app, so `#appmenubtn` is
    // `display:none` and there is nothing to reach. Step 5 forces the body attribute the page's own script
    // sets and measures the strip in its real place.
    const markPng = await shotOf(chrome, r.mark);
    const ink = await inkOf(chrome, markPng);
    const shot = EVIDENCE + "/settings-390x844-" + scheme + ".png";
    const bytes = await screenshot(chrome, shot);
    shots.push(shot);
    const expected = rgbOf(r.headerColor);
    const strongest = (ink.strongestInk ?? null) as number[] | null;
    const mean = (ink.meanInk ?? null) as number[] | null;
    schemes[scheme] = { reading: r, ink, screenshot: shot, screenshotBytes: bytes };
    say(`── ${scheme} ──`);
    say(
      `  the header says ${JSON.stringify(r.headerText)}; the mark ${r.mark.w}x${r.mark.h} at ` +
        `(${r.mark.x},${r.mark.y}), authored ${r.mark.authored}, stroke ${r.mark.stroke} ` +
        `(width ${r.mark.strokeWidth}); header colour ${r.headerColor}; card bg ${r.cardBg}`,
    );
    say(
      `  its ink, from the pixels: ${JSON.stringify(ink.inkPixels)} px, mean ${
        JSON.stringify(mean)
      }, ` +
        `strongest ${JSON.stringify(strongest)} over ${JSON.stringify(ink.bg)}`,
    );
    check(r.viewClass === "viewscrim", scheme + ": the sheet is open");
    check(
      r.mark.w === r.mark.h && r.mark.w >= 16 && r.mark.w <= 28,
      scheme +
        ": the mark is a square glyph in the icon range, not the 128px the SVG is authored at (" +
        r.mark.w + "x" + r.mark.h + ")",
    );
    check(
      r.mark.stroke === r.headerColor,
      scheme + ": the mark's stroke IS the header's colour (" + r.mark.stroke + ")",
    );
    check(
      !!strongest && !!expected && distance(strongest, expected) <= 30,
      scheme + ": the pixels on the page are that colour (strongest ink " +
        JSON.stringify(strongest) +
        " vs header " + JSON.stringify(expected) + ", distance " +
        (strongest && expected ? distance(strongest, expected) : "-") + ")",
    );
    if (scheme === "dark") {
      // THE MEASURED BUG, AS A NUMBER: an SVG loaded as an image drew the file's own fallback here.
      check(
        !!strongest && distance(strongest, [20, 20, 20]) > 150,
        "dark: the ink is nowhere near the fallback #141414 the image route drew (" +
          (strongest ? distance(strongest, [20, 20, 20]) : "-") + " from it)",
      );
    } else {
      check(
        !!strongest && !!expected && expected[0] < 120,
        "light: the ink is the dark ink on the light page",
      );
    }
    // THE HEADER DOES NOT SIT ON THE FIRST CONTROL, measured as the gap between the two boxes.
    check(
      (r.overlapPx ?? 1) <= 0,
      scheme + ": the header does not overlap the first control below it (overlap " + r.overlapPx +
        "px, gap " + (r.overlapPx === null ? "-" : String(-r.overlapPx)) + "px; that control is " +
        JSON.stringify(r.firstControl?.id ?? r.firstControl?.tag) + " in #" +
        (r.firstControl?.section ?? "?"),
    );
    // THE WAY OUT IS ON THE SCREEN.
    check(
      !!r.close && r.close.bottom <= r.innerH && r.close.right <= r.innerW && r.close.left >= 0,
      scheme + ": the close control is inside the 390x844 screen (" + JSON.stringify(r.close) + ")",
    );
    // THE TOP ROW IS COVERED AND NOT REACHABLE: the hit test, and then a REAL press at the same point.
    check(
      r.menuButton !== null && r.menuButton.onTopInSheet,
      scheme +
        ": the top row is COVERED - what is at the list control's centre is inside the sheet (" +
        JSON.stringify(r.menuButton?.onTopId) + ")",
    );
    if (r.menuButton) {
      const at = r.menuButton;
      await press(chrome, at.x + at.w / 2, at.y + at.h / 2);
      const after = await evaluate<Reading>(chrome, READ);
      check(
        !after.drawerOpen && after.viewClass === "viewscrim",
        scheme + ": pressing where the list control is does NOT reach it (data-drawer " +
          JSON.stringify(after.drawerOpen) + ", the sheet still open)",
      );
    }
    // AND NOTHING SPILLS SIDEWAYS: a mark, a title and a button on a 390px phone.
    check(
      r.docScrollW <= r.innerW,
      scheme + ": the page does not scroll sideways (" + r.docScrollW + " <= " + r.innerW + ")",
    );
  }
  report.schemes = schemes;

  // ── 5. THE APP STRIP, ON THE MACHINE'S OWN SWITCH. `#appmenubtn { display:none }` and
  // `body[data-apps="some"] #appmenubtn { display:flex }` — the attribute the page's script sets when the
  // session has an app. Registering a REAL app needs an MCP server and an agent turn, so this FORCES THAT ONE
  // ATTRIBUTE and nothing else: the control, its place in the row and the scrim over it are the page's own.
  await chrome.cdp.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-color-scheme", value: "dark" }],
  });
  await settle(chrome);
  await evaluate(chrome, `(document.body.setAttribute("data-apps", "some"), true)`);
  await settle(chrome);
  const withApps = await evaluate<Reading>(chrome, READ);
  report.stripForced = withApps;
  if (!withApps.appButton) throw new Error("the app strip is still not on screen after data-apps");
  const stripBox = withApps.appButton;
  check(
    stripBox.onTopInSheet,
    "the app strip is COVERED: what is at its centre is inside the sheet (" +
      JSON.stringify(stripBox.onTopId) + ")",
  );
  check(
    withApps.appMenuHidden === true,
    "the app menu itself is shut, so there is no second route to it",
  );
  // AND THE STRIP'S OWN BOX IS NOT WHAT IS PAINTED THERE while the sheet is open: the same box is captured open
  // and shut, and the two are compared pixel for pixel.
  const stripOpenPng = await shotOf(chrome, stripBox);
  const shotStrip = EVIDENCE + "/settings-390x844-dark-strip-behind.png";
  shots.push(shotStrip);
  await screenshot(chrome, shotStrip);
  say("the strip, forced visible: its box is " + JSON.stringify(stripBox));
  // A REAL PRESS AT THE STRIP'S OWN CENTRE, now that the open picture is captured: were the scrim not there,
  // this is a press ON the strip and opens the app menu. What it reaches is the sheet - and here that is the
  // sheet's own close control, which is exactly what sits where the strip's centre is (the header's button
  // reaches to x=378 and the strip's box starts at 318).
  await press(chrome, stripBox.x + stripBox.w / 2, stripBox.y + stripBox.h / 2);
  const afterPressStrip = await evaluate<Reading>(chrome, READ);
  report.stripPress = afterPressStrip;
  check(
    afterPressStrip.appExpanded === "false" && afterPressStrip.appMenuHidden === true,
    "pressing where the strip is does NOT reach it: the app menu never opened (aria-expanded " +
      afterPressStrip.appExpanded + ", #appmenu hidden " + afterPressStrip.appMenuHidden + ")",
  );
  say(
    "that press landed on " + JSON.stringify(stripBox.onTopId) +
      " - a control of the sheet's - and the " +
      "sheet is now " + JSON.stringify(afterPressStrip.viewClass),
  );
  // THE SHEET IS PUT BACK OPEN if that press shut it, so the before/after below is one sheet, two states.
  if (afterPressStrip.viewClass !== "viewscrim") {
    await navigate(chrome, `http://127.0.0.1:${PORT}/settings`, { timeoutMs: 30_000 });
    await until(chrome, `document.getElementById("settingsview").className === "viewscrim"`, {
      what: "the sheet to be open again for the strip's before and after",
      timeoutMs: 15_000,
    });
    await settle(chrome);
  }

  // ── 6. THE SAME BOX, WITH THE SHEET SHUT: the strip is back, unrebuilt and unchanged.
  // THE ATTRIBUTE IS SET AGAIN FIRST, because the reopen above may have loaded a fresh document and this one
  // is the page's own switch over what the session HAS - it is not persisted, and a reload does not carry it.
  await evaluate(chrome, `(document.body.setAttribute("data-apps", "some"), true)`);
  await settle(chrome);
  await pressSelector(chrome, "#viewclose");
  await until(chrome, `document.getElementById("settingsview").className === "viewscrim shut"`, {
    what: "the sheet to shut",
    timeoutMs: 10_000,
  });
  await settle(chrome);
  const closedWithApps = await evaluate<Reading>(chrome, READ);
  report.stripAfterClose = closedWithApps;
  if (!closedWithApps.appButton) {
    throw new Error("the app strip is not on screen after the sheet shut");
  }
  const stripShutPng = await shotOf(chrome, closedWithApps.appButton);
  const diff = await diffOf(chrome, stripOpenPng, stripShutPng);
  report.stripDiff = diff;
  say("the strip's box, open vs shut: " + JSON.stringify(diff));
  check(
    Number(diff.differ ?? 0) > Number(diff.total ?? 0) * 0.1,
    "the strip is NOT VISIBLE while the sheet is open: its box differs from the same box with the sheet " +
      "shut (" + diff.differ + " of " + diff.total + " pixels)",
  );
  check(
    closedWithApps.appButton.onTopInAppButton && !closedWithApps.appButton.onTopInSheet,
    "and with the sheet shut the strip is REACHABLE: what is at its centre is the strip's own control (" +
      JSON.stringify(closedWithApps.appButton.onTopId) + ", inside #appmenubtn " +
      closedWithApps.appButton.onTopInAppButton + ")",
  );
  const shotStripBack = EVIDENCE + "/settings-closed-390x844-dark-apps.png";
  await screenshot(chrome, shotStripBack);
  shots.push(shotStripBack);

  report.screenshots = shots;
  report.said = said;
  report.failures = failures;
  report.ok = failures.length === 0;
  await Deno.writeTextFile(EVIDENCE + "/report.json", JSON.stringify(report, null, 2) + "\n");
  console.log("EVIDENCE " + EVIDENCE + "/report.json");
  if (failures.length) {
    console.error("FAILED " + failures.length + " claim(s):");
    for (const f of failures) console.error(" - " + f);
    Deno.exit(1);
  }
} finally {
  try {
    await loombot?.stdin.getWriter().write(new TextEncoder().encode("\u0003"));
  } catch { /* gone */ }
  await loombot?.status.catch(() => {});
  await chrome?.stop();
}
