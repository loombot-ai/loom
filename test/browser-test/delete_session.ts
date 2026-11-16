/**
 * WHAT THE BROWSER IS ON AFTER A SESSION IS DELETED FROM THE PANEL (owner's report, 2026-11-06).
 *
 * The report, in his words and his screenshot: "I deleted a session and the page that followed was the relay's
 * generic document - `loombot RELAY` / `Nothing is served at this path.` / `A machine's address on this relay is
 * the one your account showed you when you paired it`."
 *
 * SO THIS WALKS IT: a real session on the rig's own loombot, opened at its own address on the REAL relay, with
 * the row's own `dots` and then its `delete` pressed, and the address and the document recorded before and
 * after. The window is set to 390x844 - his phone - with `Emulation.setDeviceMetricsOverride`, and the panel
 * is a DRAWER at that width, so the drawer is opened to reach the row and the same drawer is what the second
 * screenshot shows.
 *
 * WHERE THE CLIENT COMES FROM IS THE CALLER'S BUSINESS (`rig.ts` `--delete-session-tree`), and it is the whole
 * difference between measuring the deployment and measuring a tree's change: the edge serves the bundle it was
 * released with, so a fix under `client/` is invisible until either is chosen.
 */
import { type Chrome, evaluate, navigate, screenshot, until } from "./cdp.ts";

export interface DeleteWalkDeps {
  readonly chrome: Chrome;
  /** The relay's own origin, off the Connect ticket: a session page is `<relay>/server/<id>/session/<id>`. */
  readonly relay: string;
  readonly device: string;
  /** The rig's loombot, for creating the session this walk deletes. */
  readonly port: number;
  readonly loombotCookie: string;
  readonly evidence: string;
}

export interface DeleteWalkResult {
  readonly ok: boolean;
  readonly evidence: string[];
  readonly readings: Record<string, unknown>;
}

const sleep = (ms: number): Promise<void> => new Promise((ok) => setTimeout(ok, ms));

/** WHAT A PERSON READS: the address, the title, and the words on the page. */
interface Page {
  readonly url: string;
  readonly title: string;
  readonly text: string;
  /** The `#panelmsg` line inside the drawer - where a panel verb says what changed. */
  readonly panelmsg: string;
}

export async function deleteSessionOnRelay(deps: DeleteWalkDeps): Promise<DeleteWalkResult> {
  const { chrome, relay, device, port, loombotCookie, evidence } = deps;
  const evidenceLines: string[] = [];
  const readings: Record<string, unknown> = { relay, device };
  const shots: string[] = [];

  const read = (): Promise<Page> =>
    evaluate<Page>(
      chrome,
      `({ url: location.href, title: document.title,
          text: (document.body ? document.body.innerText : "").replace(/\\s+/g, " ").trim().slice(0, 400),
          panelmsg: (function () { const m = document.getElementById("panelmsg"); return m ? m.textContent : ""; })() })`,
    );

  /** The status of that address as ANYBODY gets it - the request-level fact beside the browser's. */
  const httpOf = async (url: string): Promise<string> => {
    try {
      const r = await fetch(url, { redirect: "manual" });
      await r.body?.cancel();
      return r.status + " " + (r.headers.get("content-type") ?? "");
    } catch (e) {
      return "threw: " + (e instanceof Error ? e.message : String(e));
    }
  };

  // THE PHONE THE REPORT CAME FROM. `innerWidth` is read BACK, because a viewport that was asked for and one
  // that arrived are two different facts and the drawer's behaviour depends on the second.
  await chrome.cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    mobile: false,
  });
  readings.innerWidth = await evaluate<number>(chrome, "innerWidth");

  // A SESSION, created by the machine's own route and nothing delivered to it: `POST /apis/sessions` makes the
  // row and names it (`loombot/routes.ts`), so no agent, no model and no turn is involved in what follows.
  const stamp = String(Date.now()).slice(-6);
  const created = await fetch(`http://127.0.0.1:${port}/apis/sessions`, {
    method: "POST",
    headers: { cookie: loombotCookie, "content-type": "application/json" },
    body: JSON.stringify({ text: "delete walk " + stamp }),
  });
  const session = await created.json() as { ok?: boolean; id?: string; reason?: string };
  if (!session.ok || !session.id) {
    return {
      ok: false,
      evidence: ["loombot refused a session: " + (session.reason ?? "?")],
      readings,
    };
  }
  const sessionId = session.id;
  const title = "delete walk " + stamp;
  readings.session = sessionId;
  evidenceLines.push(
    `a session on the machine: ${sessionId} (POST /apis/sessions, nothing delivered)`,
  );

  // OPENED THE WAY A ROW OPENS IT - at its own address on this edge.
  const sessionAddress = `${relay}/server/${device}/session/${encodeURIComponent(sessionId)}`;
  await navigate(chrome, sessionAddress, { timeoutMs: 60_000 });
  await until(
    chrome,
    `document.getElementById("status") && !/connecting/.test(document.getElementById("status").textContent || "")`,
    { what: "the session's socket on the relay's page", timeoutMs: 60_000 },
  );
  await sleep(2500);
  const before = await read();
  readings.before = before;
  readings.beforeHttp = await httpOf(before.url);
  evidenceLines.push(`before: ${before.url} — ${readings.beforeHttp}`);

  // THE PRESS. The drawer first (390 is a drawer width), then the row's own `dots`, then `delete` - and the
  // confirm is answered by the rig, keeping its text as evidence of WHICH sentence the warning was.
  const pressed = await evaluate<Record<string, unknown>>(
    chrome,
    `(() => {
      const out = { rows: [], asked: null, buttons: [], error: "" };
      window.__rigAsked = null;
      window.confirm = function (t) { window.__rigAsked = String(t); return true; };
      const menu = document.getElementById("menu");
      if (menu && document.body.dataset.drawer !== "open") menu.click();
      const find = function () {
        return Array.prototype.slice.call(document.querySelectorAll("#wslist .wsrow"))
          .find(function (r) { return (r.textContent || "").indexOf(${
      JSON.stringify(title)
    }) === 0; });
      };
      out.rows = Array.prototype.slice.call(document.querySelectorAll("#wslist .wsrow"))
        .map(function (r) { return (r.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 40); });
      let row = find();
      if (!row) { out.error = "no row for " + ${JSON.stringify(title)}; return out; }
      row.querySelector("button.dots").click();
      // THE MENU REDRAWS THE LIST, so the node above is stale: find the row again (measured 2026-10-06).
      row = find();
      const sheet = row && row.querySelector(".sheet");
      if (!sheet) { out.error = "the row's menu did not open"; return out; }
      const buttons = Array.prototype.slice.call(sheet.querySelectorAll("button"));
      out.buttons = buttons.map(function (b) { return (b.textContent || "").trim(); });
      const del = buttons.find(function (b) { return (b.textContent || "").trim() === "delete"; });
      if (!del) { out.error = "no delete in the sheet"; return out; }
      del.click();
      return out;
    })()`,
  );
  readings.pressed = pressed;
  evidenceLines.push(`the press: ${JSON.stringify(pressed.buttons)} on the row "${title}"`);

  // THE WAIT IS FOR THE ADDRESS TO MOVE, because that is the whole claim: deleting the session this page is
  // showing is a NAVIGATION (`client/panel.js` `runPanelVerb`).
  let moved = false;
  for (let i = 0; i < 160; i++) {
    const now = await evaluate<string>(chrome, "location.href");
    if (now !== before.url) {
      moved = true;
      break;
    }
    await sleep(250);
  }
  await sleep(3000);
  readings.moved = moved;
  readings.confirmAsked = await evaluate<string | null>(chrome, "window.__rigAsked");

  const after = await read();
  readings.after = after;
  readings.afterHttp = await httpOf(after.url);
  evidenceLines.push(
    `after: ${after.url} — ${readings.afterHttp} — title ${JSON.stringify(after.title)}`,
  );

  const pageShot = `${evidence}/delete-after-390.png`;
  await screenshot(chrome, pageShot);
  shots.push(pageShot);

  // AND THE DRAWER, opened: at 390 the panel is shut until the menu button is pressed, so whatever the page
  // says about the delete is said on a surface this shot is the only record of.
  const drawer = await evaluate<{ opened: boolean; panelmsg: string }>(
    chrome,
    `(() => { const menu = document.getElementById("menu");
       if (menu && document.body.dataset.drawer !== "open") menu.click();
       const m = document.getElementById("panelmsg");
       return { opened: document.body.dataset.drawer === "open", panelmsg: m ? m.textContent : "" }; })()`,
  );
  readings.drawer = drawer;
  const elementShot = `${evidence}/delete-after-390-drawer.png`;
  const box = await evaluate<{ x: number; y: number; w: number; h: number } | null>(
    chrome,
    `(() => { const el = document.getElementById("panel"); if (!el) return null;
       const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`,
  );
  if (box && box.w > 0 && box.h > 0) {
    await chrome.cdp.send("Page.captureScreenshot", {
      format: "png",
      clip: { x: box.x, y: box.y, width: box.w, height: box.h, scale: 2 },
    }).then(async (r) => {
      const bytes = Uint8Array.from(
        atob(String((r as { data?: string }).data ?? "")),
        (c) => c.charCodeAt(0),
      );
      await Deno.writeFile(elementShot, bytes);
    });
    shots.push(elementShot);
  }
  evidenceLines.push(
    `the panel, drawer opened: ${JSON.stringify(drawer)} — ${pageShot}, ${elementShot}`,
  );

  await Deno.writeTextFile(
    `${evidence}/delete-session.json`,
    JSON.stringify({ readings, shots }, null, 2),
  );

  // WHAT "OK" MEANS: the browser is still ON THIS EDGE (not on the account, not on a dead host) and the page it
  // landed on is the product's own - either the machine's page (where the notice is) or, on the machine's own
  // home, `/`. The address is reported either way; this flag only says the walk itself ran.
  const ok = moved && /^https?:\/\/(relay\.loombot\.ai|localhost|127\.0\.0\.1)/.test(after.url);
  return { ok, evidence: evidenceLines, readings };
}
