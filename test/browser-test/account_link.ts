#!/usr/bin/env -S deno run -A
/**
 * THE ACCOUNT ROW'S PLACE IN THE PANEL, AT 390x844, IN A REAL CHROME AGAINST A REAL `loombot/main.ts`.
 *
 * WHAT IS LEFT OF THIS RIG, AND WHY (rewritten 2026-12-22). It was written with 557e6bf3 (the owner, 2026-10-29: a
 * home-screen app has no address bar, so the panel owes a person a way out to the account, as ONE row in the
 * sidebar, and "nothing in the settings sheet: one place only"). It measured a row that is gone - the machine's
 * name, a dot, a door to `<account>/account`, the old sentence as a tooltip - and every claim about those parts is
 * DELETED rather than restated: the machine name left with 29344518, the dot and the door with 718cf8c6 and
 * a3238282 (one button, `Remote access`, in every state), and `tests/loombot_account_line_test.ts` ("the state
 * words, the dot, the door and the second press are GONE") pins their absence with no browser. What the row says,
 * posts and draws in each state is `account_row_shots.ts`; that the bind press really leaves for the account's page
 * is `bind_dials_same_id.ts` (a real press, a stand-in account service) and `tests/loombot_account_panel_test.ts`
 * (the 303 with the code prefilled). The phone's own way out (`#acctgo`) is `relay_drawer_shots.ts`.
 *
 * WHAT ONLY THIS RIG ASKS - the two halves of the 2026-10-29 decision that are LAYOUT, which no test without a
 * browser can see:
 *
 *   1. one press of the drawer's own control (`#menu`) puts the row's press wholly on a 390x844 screen, and a
 *      finger at its centre lands on the press and not on something over it;
 *   2. the row is ONE line at 390 - its label does not wrap;
 *   3. the row is drawn once, in the drawer, and the settings page does not carry it: one place only.
 *
 *   deno run -A test/browser-test/account_link.ts [--evidence <dir>]
 */
import {
  evaluate,
  fill,
  freePort,
  launchChrome,
  navigate,
  pressSelector,
  screenshot,
  until,
} from "./lib/cdp.ts";
import type { Chrome } from "./lib/cdp.ts";
import { evidence } from "./lib/rig.ts";

const HERE = decodeURIComponent(new URL(".", import.meta.url).pathname);
const CHECKOUT = HERE + "../..";
const OUT = await evidence("account-link");
const RIG = await Deno.makeTempDir({ prefix: "loom-account-link-rig-" });
const WORK = RIG + "/work";
const HOME = RIG + "/home";
const PORT = freePort();
const PHONE = { width: 390, height: 844 };

const failures: string[] = [];
const report: Record<string, unknown> = {};
function holds(claim: string, ok: boolean, saw: unknown): void {
  console.log(
    (ok ? "  ok    " : "  FAILED: ") + claim + (ok ? "" : " -- saw " + JSON.stringify(saw)),
  );
  if (!ok) failures.push(claim);
}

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

/**
 * THE ROW AS A FINGER FINDS IT, in the page (a string: `document` exists there, not here). The label's LINES are
 * counted off the text's own client rects - one top per line - so a label that wraps inside a button whose width
 * holds it is still two lines, which an overflow check would not see.
 */
const ROW_JS = `(() => {
  const press = document.getElementById("acctbtn");
  const label = press ? press.querySelector(".acctlabel") : null;
  const vw = window.innerWidth, vh = window.innerHeight;
  const r = press ? press.getBoundingClientRect() : null;
  const sized = !!r && r.width > 0 && r.height > 0;
  const hit = sized ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
  let labelLines = null;
  if (label) {
    const range = document.createRange();
    range.selectNodeContents(label);
    const tops = new Set();
    for (const q of range.getClientRects()) if (q.width > 0) tops.add(Math.round(q.top));
    labelLines = tops.size;
  }
  return {
    box: r ? { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) } : null,
    viewport: { w: vw, h: vh },
    onScreen: sized && r.top >= 0 && r.bottom <= vh && r.left >= 0 && r.right <= vw,
    hit: hit ? (hit.id || hit.className || hit.tagName) : null,
    hitIsPress: !!(hit && press && press.contains(hit)),
    label: label ? (label.textContent || "").trim() : null,
    labelLines: labelLines,
  };
})()`;

/** WHERE THE ROW IS DRAWN: how many, whether in the drawer, and whether the open settings page carries any of it. */
const PLACE_JS = `(() => {
  const rows = document.querySelectorAll("#acctline");
  const panel = document.getElementById("panel");
  const page = document.getElementById("settingspage");
  return {
    rows: rows.length,
    inDrawer: rows.length === 1 && !!panel && panel.contains(rows[0]),
    settingsOpen: !!page && !page.hidden,
    inSettings: !!page && !!page.querySelector('#acctline, #acctbtn, form[action^="/apis/account/"]'),
  };
})()`;

await Deno.mkdir(WORK, { recursive: true });
await Deno.mkdir(HOME + "/.loom", { recursive: true });
// A PROVIDER, SO THE SETTINGS PAGE ARRIVES SHUT: with nothing configured the machine opens it on its own.
await Deno.writeTextFile(
  HOME + "/.loom/config.json",
  JSON.stringify({
    providers: {
      rig: {
        protocol: "openai",
        model: "rig-canned",
        baseUrl: `http://127.0.0.1:${PORT}/v1`,
        keyEntry: "RIG_MODEL_KEY",
        maxContext: 200000,
      },
    },
    default: "rig",
  }) + "\n",
);

let chrome: Chrome | undefined;
let loombot: Deno.ChildProcess | undefined;
const base = `http://127.0.0.1:${PORT}`;
try {
  // UNDER `script`, because the pairing code is printed to a terminal and this is how the rig reads it.
  loombot = new Deno.Command("script", {
    args: [
      "-q",
      "/dev/null",
      Deno.execPath(),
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

  chrome = await launchChrome({
    profile: RIG + "/chrome",
    width: PHONE.width,
    height: PHONE.height,
  });
  await chrome.cdp.send("Emulation.setDeviceMetricsOverride", {
    width: PHONE.width,
    height: PHONE.height,
    deviceScaleFactor: 1,
    mobile: false,
  });

  // A PAIRING CODE OFF THE TERMINAL, as a person signs this browser in.
  await navigate(chrome, base + "/pairing");
  const code = (await waitLine(/phone login: code \d{6}/, "the pairing code", 30_000)).match(
    /code (\d{6})/,
  )?.[1];
  if (!code) throw new Error("no six digits in the pairing line");
  await until(
    chrome,
    `(() => { const g = document.getElementById("go"); if (!g) return false;
      const r = g.getBoundingClientRect(); return r.width > 0 && r.height > 0; })()`,
    { what: "the pairing box", timeoutMs: 20_000 },
  );
  await fill(chrome, "#digits", code);
  await pressSelector(chrome, "#go");
  await until(chrome, `location.pathname === "/" && !!document.getElementById("in")`, {
    what: "the panel after pairing",
    timeoutMs: 30_000,
  });
  await new Promise((r) => setTimeout(r, 1000));

  // 1. ONE PRESS OF #menu, AND THE ROW IS UNDER A FINGER.
  await pressSelector(chrome, "#menu");
  await until(chrome, `document.body.getAttribute("data-drawer") === "open"`, {
    what: "the drawer to open",
    timeoutMs: 10_000,
  });
  await new Promise((r) => setTimeout(r, 600));
  const row = await evaluate<{
    onScreen: boolean;
    hitIsPress: boolean;
    labelLines: number | null;
    [k: string]: unknown;
  }>(chrome, ROW_JS);
  report.row = row;
  await screenshot(chrome, OUT + "/phone-drawer-open.png");
  holds(
    "390x844: one press of #menu puts the row's press on the screen, and a finger at its centre lands on it",
    row.onScreen && row.hitIsPress,
    row,
  );
  // 2. ONE LINE.
  holds("390x844: the row is one line - its label does not wrap", row.labelLines === 1, row);

  // 3. ONE PLACE: in the drawer, and not in the settings page - read with the settings page OPEN.
  await pressSelector(chrome, "#provbtn");
  await until(
    chrome,
    `!!document.getElementById("settingspage") && !document.getElementById("settingspage").hidden`,
    { what: "the settings page open", timeoutMs: 15_000 },
  );
  await new Promise((r) => setTimeout(r, 400));
  const place = await evaluate<
    { rows: number; inDrawer: boolean; settingsOpen: boolean; inSettings: boolean }
  >(
    chrome,
    PLACE_JS,
  );
  report.place = place;
  await screenshot(chrome, OUT + "/phone-settings-open.png");
  holds(
    "the row is drawn once, in the drawer, and the open settings page carries none of it",
    place.rows === 1 && place.inDrawer && place.settingsOpen && !place.inSettings,
    place,
  );
} catch (e) {
  report.error = e instanceof Error ? (e.stack ?? e.message) : String(e);
  console.log("  FAILED: the rig threw -- " + report.error);
  failures.push("the rig threw");
} finally {
  try {
    if (chrome) await chrome.stop();
  } catch { /* gone */ }
  try {
    if (loombot) {
      loombot.kill("SIGTERM");
      await loombot.status;
    }
  } catch { /* gone */ }
  await Deno.writeTextFile(
    OUT + "/report.json",
    JSON.stringify({ ...report, failures }, null, 1) + "\n",
  );
  await Deno.remove(RIG, { recursive: true }).catch(() => {});
}
console.log(
  failures.length === 0
    ? "3 of 3 claims held"
    : failures.length + " FAILED: " + failures.join(" | "),
);
if (failures.length > 0) Deno.exit(1);
