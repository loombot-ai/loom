#!/usr/bin/env -S deno run -A
/**
 * THE PRESS THAT TURNS REMOTE ACCESS OFF, ASKED FIRST - IN A REAL BROWSER, ON A PHONE (the owner, 2026-11-28:
 * 加上确认).
 *
 * WHAT THIS CLOSES. The drawer's account row is a plain form POST to `/apis/account/unbind`, so one press turned
 * remote access off with no question - and a phone that was using the machine dropped in the same second. The row
 * now carries `data-press="unbind"`, and the script answers it with the page's ONE card (`dialogConfirm`, which is
 * `dialogOpen`): what is lost in one sentence, `cancel`, and `disable` in the page's red box.
 *
 * THE THREE PRESSES, IN ORDER, and every one of them measured at 390x844 in a real Chrome:
 *
 *   1. press the row                 the card appears and NOTHING IS POSTED - the row underneath is unchanged.
 *   2. press `cancel`                 still nothing posted, and the row is exactly where it was.
 *   3. press the card's `disable`     ONE POST to `/apis/account/unbind`, and the row the server answers with is
 *                                    the enable press again - the credential is gone, so the words are back to
 *                                    the facility's name (`Remote access`), grey ink,
 *                                    `aria-pressed="false"`, posting to the bind.
 *
 * **AND THE ROW'S NAME NEVER CHANGES, WHICH IS WHAT MAKES THIS RIG WORTH RE-READING** (the owner, 2026-11-28): the
 * label used to be the state (`Disable…` / `Enable…`), so "the row went back" was a claim about a WORD. It is a
 * claim about `data-state`, the ink and `aria-pressed` now, and the assertions below read those.
 *
 * AND THE SECOND HALF OF THE CLAIM, which is why the button is still a submit inside the form: with no script the
 * POST must still work. That is asserted from the SERVED BYTES (a `type="submit"` inside `method="post"
 * action="/apis/account/unbind"`) rather than by disabling the script, because what the page does with the
 * document it is served is the fact; `tests/loombot_account_line_test.ts` holds the same claim on the markup.
 *
 * WHAT IS REAL: a `Registry` + `serveRegistry` (the two `loombot/main.ts` mounts), the DOCUMENT AND BUNDLE loombot
 * actually serves, a real credential on disk (`writeAccount`), a REAL RELAY BOX whose link this rig sets to
 * `connected` - that is what makes the row the working one - and a STAND-IN ACCOUNT SERVICE on loopback, which is
 * where the unbind's revocation goes: it counts the calls, so "nothing was posted" and "one POST" are both read
 * from the same place.
 *
 * HOW IT IS RUN: `deno task unbind-confirm-rig` from the tree root, about 25 seconds. It needs a REAL CHROME
 * (`CHROME=/path` overrides) and NO PORT - the server binds `port: 0` and `cdp.ts` asks the kernel for Chrome's -
 * which is why it is not in `deno task check`: a gate that needed a browser would be red on a machine without one.
 * A PNG per state and `report.json` land in `test/browser-test/evidence-unbind-confirm/`.
 */
import {
  type Chrome,
  evaluate,
  launchChrome,
  navigate,
  pressSelector,
  screenshot,
  setCookie,
  until,
} from "./lib/cdp.ts";
import { evidence } from "./lib/rig.ts";
import { AUTH, sessionCookie } from "../../tests/authed.ts";
import { Registry } from "../../loombot/registry.ts";
import { parseLoombotArgv, serveRegistry, sessionOptionsFor } from "../../loombot/serve.ts";
import type { RelayBox } from "../../loombot/routes.ts";
import { readAccount, writeAccount } from "../../loombot/account.ts";
import { PRESS_UNBIND, ROW_LABEL } from "../../shared/account_line.ts";

const OUT = (await evidence("unbind-confirm")) + "/";
await Deno.mkdir(OUT, { recursive: true });

/** The account the service mints today (`u_` and 16 hex), and the id the relay derives from a device key. */
const ACCOUNT = "u_2effbade1a2b3c4d";
const DEVICE_ID = "9f".repeat(16);

/**
 * THE CARD'S WORDS, SPELLED OUT HERE RATHER THAN IMPORTED, and that is the point of this file: a rig that read
 * them off `shared/account_line.ts` would agree with whatever the module came to say. What a person must read is
 * the requirement, so it is written down once, in the sentence he asked for, and the page has to match it.
 */
const TITLE = "disable remote access";
const LOSS = "Your phone will not be able to open this machine until you turn it back on.";

const claims: { ok: boolean; claim: string; saw?: unknown; want?: unknown }[] = [];
function holds(claim: string, ok: boolean, saw?: unknown, want?: unknown): void {
  claims.push({ ok, claim, saw, want });
  console.log(
    (ok ? "  ok    " : "  FAILED: ") + claim +
      (ok ? "" : " -- saw " + JSON.stringify(saw) + ", want " + JSON.stringify(want)),
  );
}

// ── THE MACHINE ──────────────────────────────────────────────────────────────────────────────────────────────
const home = await Deno.makeTempDir({ prefix: "unbind-confirm-home-" });

/**
 * THE ACCOUNT SERVICE IS A STAND-IN ON LOOPBACK, and it has to be: unbinding is an ACCOUNT act (the route tells the
 * service first and changes nothing if it refuses), and the real one is another origin no rig may dial. Its log is
 * what makes "one POST" a fact rather than a guess - an unbind that ran twice would ask it twice.
 */
const revokes: string[] = [];
const svc = Deno.serve({ hostname: "127.0.0.1", port: 0 }, (req) => {
  const url = new URL(req.url);
  if (req.method === "POST" && url.pathname === "/apis/servers/" + DEVICE_ID + "/revoke") {
    revokes.push(url.pathname);
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  }
  return new Response(JSON.stringify({ error: "not_here" }), {
    status: 404,
    headers: { "content-type": "application/json" },
  });
});
const ACCOUNT_AT = "http://127.0.0.1:" + (svc.addr as Deno.NetAddr).port;

/** THE THREE ANSWERS THE ROW DRAWS FROM: a live link, which is what makes the press the disabling one. */
const relay: RelayBox = {
  isOn: () => true,
  link: () => ({ state: "connected", failures: 0, since: Date.now() - 60_000 }),
  start: () => Promise.resolve(),
  stop: () => Promise.resolve(),
  // NOBODY CAME THROUGH A TUNNEL HERE: the rig opens the page directly, so the mark that admits a relayed request
  // is empty - and an empty mark matches nothing, the rule for a server with no relay at all (`loombot/routes.ts`).
  tunnelMark: "",
};

const parsed = parseLoombotArgv([]);
if (parsed.kind !== "ok") throw new Error("argv: " + JSON.stringify(parsed));
const reg = new Registry({
  home,
  workdir: home,
  sessionOptions: sessionOptionsFor(parsed.args.agent, { home }),
});
const server = serveRegistry(reg, 0, {
  ...AUTH,
  scope: home,
  home,
  accountAt: ACCOUNT_AT,
  relay,
});
const base = "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port;
const cookie = await sessionCookie(home);

// THE CREDENTIAL IS A REAL FILE ON DISK: this is what `signedIn` reads, and what the unbind has to take away.
await writeAccount(
  { origin: ACCOUNT_AT, deviceId: DEVICE_ID, session: "rig-device-session", account: ACCOUNT },
  { scope: home, origin: ACCOUNT_AT },
);

// ── THE PAGE'S OWN READING, all in one evaluate so nothing moves between the facts ────────────────────────────
const READ = `(() => {
  const form = document.getElementById("acctline");
  const btn = document.getElementById("acctbtn");
  const cover = document.getElementById("dialog");
  const card = cover ? cover.querySelector(".dialogcard") : null;
  const title = document.getElementById("dialogtitle");
  const loss = document.getElementById("dialogloss");
  const no = document.getElementById("dialogcancel");
  const go = document.getElementById("dialogaction");
  const seen = (e) => !!e && e.getClientRects().length > 0;
  const box = (e) => { if (!e) return null; const r = e.getBoundingClientRect();
    return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height),
             bottom: Math.round(r.bottom), right: Math.round(r.right) }; };
  return {
    rowText: btn ? (btn.textContent || "").trim() : null,
    rowAct: form ? form.getAttribute("data-press") : null,
    rowAction: form ? form.getAttribute("action") : null,
    rowMethod: form ? form.getAttribute("method") : null,
    rowBtnType: btn ? btn.getAttribute("type") : null,
    rowState: btn ? btn.dataset.state : null,
    rowPressed: btn ? btn.getAttribute("aria-pressed") : null,
    cardShown: !!cover && cover.hidden === false && seen(card),
    cardKind: card ? card.getAttribute("data-kind") : null,
    title: title ? (title.textContent || "").trim() : null,
    loss: loss ? (loss.textContent || "").trim() : null,
    lossShown: seen(loss),
    controls: [no, go].map((b) => b && { id: b.id, text: (b.textContent || "").trim(), cls: b.className,
      seen: seen(b), box: box(b) }),
    cardBox: box(card),
    rowBox: box(btn),
    viewport: { w: window.innerWidth, h: window.innerHeight },
  };
})()`;

interface Read {
  rowText: string | null;
  rowAct: string | null;
  rowAction: string | null;
  rowMethod: string | null;
  rowBtnType: string | null;
  rowState: string | null;
  rowPressed: string | null;
  cardShown: boolean;
  cardKind: string | null;
  title: string | null;
  loss: string | null;
  lossShown: boolean;
  controls: ({ id: string; text: string; cls: string; seen: boolean; box: unknown } | null)[];
  cardBox: { x: number; y: number; w: number; h: number; bottom: number; right: number } | null;
  rowBox: unknown;
  viewport: { w: number; h: number };
}

const read = () => evaluate<Read>(chrome, READ);
const shot = async (name: string) => {
  const path = OUT + name + ".png";
  const bytes = await screenshot(chrome, path);
  shots[name] = path;
  console.log("  shot  " + name + ".png (" + bytes + " bytes)");
};
const shots: Record<string, string> = {};

const chrome: Chrome = await launchChrome({ width: 1280, height: 900 });
/** EVERY REQUEST THE PAGE MAKES, so "nothing was posted" is a count and not a claim about the picture. */
const unbindPosts: string[] = [];
const allPosts: string[] = [];

try {
  const [cookieName, cookieValue] = cookie.split("=");
  await setCookie(chrome, {
    name: cookieName,
    value: cookieValue,
    domain: "127.0.0.1",
    path: "/",
    secure: false,
  });
  // A PHONE, and `Emulation` rather than a window size: macOS clamps a real window at 500 wide.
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
  await chrome.cdp.send("Network.enable");
  chrome.on("Network.requestWillBeSent", (p) => {
    const req = (p.request ?? {}) as { method?: string; url?: string };
    if (req.method !== "POST") return;
    const url = String(req.url ?? "");
    allPosts.push(url);
    if (url.includes("/apis/account/unbind")) unbindPosts.push(url);
  });

  await navigate(chrome, base + "/", { timeoutMs: 30_000 });
  await until(chrome, `!!document.getElementById("acctbtn")`, { what: "the account row" });
  // THE DRAWER FIRST: on a phone the account row lives in the panel, and the panel starts shut.
  await pressSelector(chrome, "#menu");
  await until(chrome, `document.body.dataset.drawer === "open"`, { what: "the drawer" });
  await evaluate(
    chrome,
    `(() => { const b = document.getElementById("acctbtn");
      if (!b) return false; b.scrollIntoView({ block: "center", behavior: "instant" }); return true; })()`,
  );

  // ── 0. THE ROW THIS RIG IS ABOUT: working, so its press is the one that takes access away ──────────────────
  const before = await read();
  await shot("0-row-working");
  holds(
    "0: a bound machine with a live link says `Remote access` - GREEN, `aria-pressed` true - posting to /apis/account/unbind",
    before.rowText === ROW_LABEL && before.rowAction === "/apis/account/unbind" &&
      before.rowState === "working" && before.rowPressed === "true" &&
      before.rowAct === PRESS_UNBIND,
    { rowText: before.rowText, rowAction: before.rowAction, rowAct: before.rowAct },
    { rowText: ROW_LABEL, rowAction: "/apis/account/unbind", rowAct: PRESS_UNBIND },
  );
  // AND THE BUTTON IS STILL A SUBMIT INSIDE A POST FORM: the half of this change that a page with no script keeps.
  holds(
    "0: the press is a `submit` in a `post` form, so a script-less load still turns remote access off",
    before.rowBtnType === "submit" && before.rowMethod === "post",
    { type: before.rowBtnType, method: before.rowMethod },
    { type: "submit", method: "post" },
  );

  // ── 1. THE PRESS ASKS, AND NOTHING IS POSTED ───────────────────────────────────────────────────────────────
  await pressSelector(chrome, "#acctbtn");
  const asked = await until<Read>(chrome, `(${READ}).cardShown ? (${READ}) : null`, {
    what: "the card",
    timeoutMs: 5_000,
  });
  await shot("1-confirm-card");
  holds("1: the press puts the card up", asked.cardShown === true, asked.cardShown, true);
  holds(
    "1: and it is the page's ONE card, in its confirm mode",
    asked.cardKind === "confirm",
    asked.cardKind,
    "confirm",
  );
  holds(
    "1: NOTHING IS POSTED by the press itself",
    unbindPosts.length === 0,
    { unbind: unbindPosts, all: allPosts },
    "no POST to /apis/account/unbind",
  );
  holds(
    "1: the row underneath still says what it said - the machine has not changed",
    asked.rowText === ROW_LABEL,
    asked.rowText,
    ROW_LABEL,
  );

  // ── 2. THE CARD: the action and its object, what is lost, and two controls ─────────────────────────────────
  holds(
    "2: the title is the action plus its object, lower case",
    asked.title === TITLE,
    asked.title,
    TITLE,
  );
  holds(
    "2: the body is what is ACTUALLY lost - the phone, not `are you sure`",
    asked.loss === LOSS && asked.lossShown === true,
    { loss: asked.loss, shown: asked.lossShown },
    { loss: LOSS, shown: true },
  );
  const ids = asked.controls.map((c) => c && c.id);
  const texts = asked.controls.map((c) => c && c.text);
  const goCls = String(asked.controls[1]?.cls ?? "");
  const noCls = String(asked.controls[0]?.cls ?? "");
  holds(
    "2: two controls - `cancel` as a word, then `disable` in the page's red box",
    ids.length === 2 && ids[0] === "dialogcancel" && ids[1] === "dialogaction" &&
      texts[0] === "cancel" && texts[1] === "disable" &&
      goCls.split(" ")[0] === "commit" && goCls.includes("danger") &&
      noCls.split(" ")[0] === "blockaction",
    { ids, texts, action: goCls, cancel: noCls },
    "cancel (word) then disable (box, danger)",
  );
  holds(
    "2: every control is on the screen, and the whole card is inside 390x844",
    asked.controls.every((c) => !!c && c.seen) && !!asked.cardBox &&
      asked.cardBox.y >= 0 && asked.cardBox.bottom <= asked.viewport.h &&
      asked.cardBox.x >= 0 && asked.cardBox.right <= asked.viewport.w &&
      asked.viewport.w === 390 && asked.viewport.h === 844,
    { card: asked.cardBox, viewport: asked.viewport },
    "inside 390x844",
  );

  // ── 3. CANCEL: nothing posted, and the row unchanged ──────────────────────────────────────────────────────
  await pressSelector(chrome, "#dialogcancel");
  const cancelled = await until<Read>(chrome, `(${READ}).cardShown ? null : (${READ})`, {
    what: "the card to close",
    timeoutMs: 5_000,
  });
  holds("3: cancel shuts the card", cancelled.cardShown === false, cancelled.cardShown, false);
  holds(
    "3: and STILL nothing is posted",
    unbindPosts.length === 0,
    { unbind: unbindPosts, all: allPosts },
    "no POST",
  );
  holds(
    "3: and the row is exactly where it was - `" + ROW_LABEL + "`, posting to the unbind route",
    cancelled.rowText === ROW_LABEL && cancelled.rowAction === "/apis/account/unbind",
    { rowText: cancelled.rowText, rowAction: cancelled.rowAction },
    { rowText: ROW_LABEL, rowAction: "/apis/account/unbind" },
  );
  await shot("2-after-cancel");

  // ── 4. THE CARD'S ACTION IS WHAT SENDS IT: one POST, and the row the server answers with ───────────────────
  await evaluate(
    chrome,
    `(() => { const b = document.getElementById("acctbtn");
      if (!b) return false; b.scrollIntoView({ block: "center", behavior: "instant" }); return true; })()`,
  );
  await pressSelector(chrome, "#acctbtn");
  await until(chrome, `document.getElementById("dialog").hidden === false`, {
    what: "the card again",
  });
  await pressSelector(chrome, "#dialogaction");
  // THE ANSWER IS A NAVIGATION: the route 303s to `/`, and the row a person lands on is the server's.
  await until(
    chrome,
    `!!document.getElementById("acctbtn") &&
    document.getElementById("acctbtn").dataset.state === "enable"`,
    {
      what: "the row the server answers with",
      timeoutMs: 20_000,
    },
  );
  const after = await read();
  holds(
    "4: the card's action posts ONCE, to /apis/account/unbind",
    unbindPosts.length === 1,
    { unbind: unbindPosts, all: allPosts },
    "exactly one",
  );
  holds(
    "4: and the row is the ENABLE press again - the same name, grey, `aria-pressed` false, no unbind left",
    after.rowText === ROW_LABEL && after.rowAct !== PRESS_UNBIND && after.rowAct !== null &&
      after.rowState === "enable" && after.rowPressed === "false",
    {
      rowText: after.rowText,
      rowAct: after.rowAct,
      state: after.rowState,
      pressed: after.rowPressed,
    },
    { rowText: ROW_LABEL, rowAct: "bind or dial", state: "enable", pressed: "false" },
  );
  holds(
    "4: the account was told once, and the credential is gone - unbound, not merely redrawn",
    revokes.length === 1 &&
      (await readAccount({ scope: home, origin: ACCOUNT_AT })) === null,
    { revokes, credential: await readAccount({ scope: home, origin: ACCOUNT_AT }) },
    { revokes: 1, credential: null },
  );
  // AND THE PICTURE OF THAT ROW, so the words are looked at and not only counted.
  await pressSelector(chrome, "#menu");
  await until(chrome, `document.body.dataset.drawer === "open"`, { what: "the drawer again" });
  await evaluate(
    chrome,
    `(() => { const b = document.getElementById("acctbtn");
      if (!b) return false; b.scrollIntoView({ block: "center", behavior: "instant" }); return true; })()`,
  );
  await shot("3-row-enabled");
  holds(
    "5: four pictures of three different states",
    Object.keys(shots).length === 4,
    Object.keys(shots),
    4,
  );
} finally {
  const failed = claims.filter((c) => !c.ok);
  await Deno.writeTextFile(
    OUT + "report.json",
    JSON.stringify({ claims, shots, failed: failed.length }, null, 2) + "\n",
  );
  console.log("\n" + (claims.length - failed.length) + " of " + claims.length + " claims held");
  try {
    await chrome.stop();
  } catch { /* already gone */ }
  await server.shutdown();
  await svc.shutdown();
  await reg.closeAll();
  await Deno.remove(home, { recursive: true }).catch(() => {});
  if (failed.length > 0) Deno.exit(1);
}
