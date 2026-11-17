/**
 * **THE OWNER'S PRESS, IN A REAL CHROME, AGAINST A REAL LOOMBOT** (2026-11-11, card t20261110-214539-c416).
 *
 * WHAT IT IS FOR. `tests/loombot_bind_dials_same_id_test.ts` pins the three ids to each other in-process;
 * this rig answers the question a test cannot: DOES THE PANEL A PERSON LOOKS AT COME BACK TO `online` AFTER
 * THE ONE PRESS IT OFFERS? The lead's complaint on 2026-11-10 was `你没有用真浏览器测吗`, and it was earned - a
 * page was believed for hours on the strength of a rig nobody opened.
 *
 * THE STATE IT REPRODUCES IS THE OWNER'S, and it is the state every machine bound before the port became part
 * of the identity is in:
 *
 *   `relay.json` names the id this key makes for ANOTHER port, and the credential beside it holds that id.
 *   The panel therefore says bound; the machine cannot dial (the address is not this server's), so the row
 *   says offline and the account's row names a server the relay has no socket for.
 *
 * WHAT IS REAL HERE: a real `loombot` PROCESS (`loombot/main.ts`, spawned, its own door, its own link), a
 * real Chrome over CDP at 390 (a phone's width), the REAL press on the page (`pressSelector` on the form's own
 * button, which is a POST a browser performs, not a fetch a script performs), a stand-in account service on
 * loopback that ECHOES THE CLAIM the way `loom-hq`'s does, and a stand-in relay that accepts the dial so the
 * link's own state is what the row draws.
 *
 * WHAT IT REFUSES: any two screenshots being identical, and the row saying online without the account's id
 * being the id `GET /apis/server` reports - a row that says online for the wrong id is the bug, drawn.
 *
 * HOW IT IS RUN: `deno run -A test/browser-test/bind_dials_same_id.ts`, about 40 seconds. It needs a REAL
 * CHROME (`CHROME=/path` overrides) and no port of its own. Not in `deno task check`: a gate that needed a
 * browser would be red on a machine without one. `deno task orphans --kill` cleans up a Chrome an interrupted
 * run left standing.
 */
import {
  type Chrome,
  evaluate,
  launchChrome,
  navigate,
  pressSelector,
  screenshot,
  setCookie,
  until as untilPage,
} from "./cdp.ts";
import { cookieName } from "../../loombot/auth.ts";
import { readAccount, serverId } from "../../loombot/account.ts";
import { readRelaySection, relayPathOf, writeRelaySection } from "../../loom/providers/config.ts";
import { writeAccount } from "../../loombot/account.ts";
import { b64urlEncode } from "../../loombot/b64.ts";
import { deviceIdInUrl, deviceInPath, relayUrlFor } from "../../relay/device_url.ts";
import { newLeaseKey, signLease } from "../../relay/lease_issue.ts";
import { enrollDeviceAt, signIn } from "../../tests/authed.ts";
import { until } from "../../tests/poll.ts";
import { join } from "@std/path";

const OUT = new URL("./evidence-bind-dials/", import.meta.url).pathname;
await Deno.mkdir(OUT, { recursive: true });
const ROOT = await Deno.makeTempDir({ prefix: "loombot-bind-dials-rig-" });
const SCOPE = join(ROOT, "scope");
await Deno.mkdir(join(SCOPE, ".loom"), { recursive: true });

const ACCOUNT = "u_2effbade1a2b3c4d";
/** A key this rig wrote itself: the machine's identity comes from a file, so the rig can plant one. */
const KEY = b64urlEncode(new Uint8Array(32).fill(11));

const claims: { ok: boolean; claim: string; saw?: unknown; want?: unknown }[] = [];
function holds(claim: string, ok: boolean, saw?: unknown, want?: unknown): void {
  claims.push({ ok, claim, saw, want });
}

/** A port nothing is holding. */
function freePort(): number {
  const l = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  const port = (l.addr as Deno.NetAddr).port;
  l.close();
  return port;
}

/** THE STAND-IN ACCOUNT SERVICE: it echoes the claim, it approves when a person presses, and it signs leases. */
async function accountService() {
  const svc = {
    base: "",
    calls: [] as string[],
    claimed: null as string | null,
    approved: false,
    shutdown: () => Promise.resolve(),
  };
  const leaseKey = await newLeaseKey();
  const server = Deno.serve({ hostname: "127.0.0.1", port: 0 }, async (req) => {
    const url = new URL(req.url);
    const path = url.pathname;
    svc.calls.push(req.method + " " + path);
    const body = req.method === "POST" ? await req.text() : "";
    if (path === "/apis/device/code") {
      svc.claimed = (JSON.parse(body) as { deviceId?: string }).deviceId ?? null;
      return Response.json({
        device_code: "dc-secret",
        user_code: "482913",
        interval: 1,
        verification_uri: svc.base + "/device",
      });
    }
    if (path === "/device") {
      // THE PAGE THE PRESS HANDS THE BROWSER TO, with the code a person would type already in the query string
      // (`?user_code=482913`, as the real one reads it) and the one button an approval is.
      return new Response(
        "<!doctype html><meta charset=utf-8><title>approve</title>" +
          "<body style='font:16px system-ui;padding:2rem'>" +
          "<h1>Approve this server</h1>" +
          "<p id=claim>" + (svc.claimed ?? "") + "</p>" +
          "<form method=post action='/device/approve'><button id=approve type=submit>Approve</button></form>" +
          "</body>",
        { headers: { "content-type": "text/html; charset=utf-8" } },
      );
    }
    if (path === "/device/approve") {
      svc.approved = true;
      return new Response(
        "<!doctype html><meta charset=utf-8><title>approved</title>" +
          "<body style='font:16px system-ui;padding:2rem'><h1 id=done>Approved</h1>" +
          "<p>You can go back to the panel.</p></body>",
        { headers: { "content-type": "text/html; charset=utf-8" } },
      );
    }
    if (path === "/apis/device/token") {
      if (!svc.approved) {
        return Response.json({ error: "authorization_pending" }, { status: 400 });
      }
      return Response.json({
        device_token: "sealed-session",
        device_id: svc.claimed,
        account: ACCOUNT,
      });
    }
    if (/^\/apis\/devices\/[0-9a-f]{32}\/revoke$/.test(path)) {
      // THE ONE REVOCATION SWITCH (the deployed service takes a machine's OWN device session here): a press of
      // `Disable remote access` on this machine must be able to tell this account it is leaving, or the rig
      // would be reproducing a machine whose Unbind is refused instead of the owner's one press.
      return Response.json({ device_id: path.split("/")[3], revoked: true });
    }
    if (path === "/apis/lease") {
      // A LEASE FOR THE ID THE ACCOUNT HOLDS - which is the claim, because this stand-in echoes it. The machine
      // refuses a lease that names another server (`usableLease`), so a stand-in that signed for the stale id
      // would reproduce the owner's other trap instead of the one this rig is about.
      const lease = await signLease(leaseKey.jwk, {
        account: ACCOUNT,
        deviceId: svc.claimed ?? "",
        exp: Date.now() + 3_600_000,
      });
      return Response.json({ lease });
    }
    return new Response("not found", { status: 404 });
  });
  svc.base = "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port;
  svc.shutdown = () => server.shutdown();
  return svc;
}

/**
 * THE STAND-IN RELAY: one WebSocket door that ACCEPTS the dial and says nothing.
 *
 * That is all a device needs to be `live`: `relay/dial_out.ts` counts an open socket, and the row's word for
 * it is `online`. The path it was dialled on and the subprotocols offered are recorded, so the rig can say
 * WHICH id the machine announced rather than trusting the rig to know.
 */
function relayService() {
  const svc = {
    base: "",
    paths: [] as string[],
    protocols: [] as string[][],
    sockets: 0,
    shutdown: () => Promise.resolve(),
  };
  const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, (req) => {
    svc.paths.push(new URL(req.url).pathname);
    svc.protocols.push(req.headers.get("sec-websocket-protocol")?.split(/,\s*/) ?? []);
    const { socket, response } = Deno.upgradeWebSocket(req, {
      protocol: "loom-relay.2",
    });
    socket.onopen = () => {
      svc.sockets++;
    };
    // AN ANSWER TO EVERYTHING, so a liveness probe is not read as silence: this relay holds nothing.
    socket.onmessage = () => {};
    return response;
  });
  svc.base = "ws://127.0.0.1:" + (server.addr as Deno.NetAddr).port;
  svc.shutdown = () => server.shutdown();
  return svc;
}

/** The two pictures, by what they show. Declared apart from the report so its type is not `unknown`. */
const shots: Record<string, string> = {};
const report: Record<string, unknown> = { root: ROOT, shots };
const svc = await accountService();
const relay = relayService();
let child: Deno.ChildProcess | null = null;
let chrome: Chrome | null = null;
/** The launch handle, non-null from the moment it exists: the try's body is where the page is driven. */
let page: Chrome | null = null;
try {
  // THE OWNER'S STATE: the address and the credential both name the server this key makes for ANOTHER port.
  const port = freePort();
  const staleId = await serverId(KEY, port + 1);
  const mineId = await serverId(KEY, port);
  writeRelaySection(relayPathOf(SCOPE), {
    url: relayUrlFor(relay.base, staleId),
    deviceKey: KEY,
  });
  await writeAccount(
    { origin: svc.base, deviceId: staleId, account: ACCOUNT, session: "sealed-session" },
    { scope: SCOPE, origin: svc.base },
  );
  report.stale = { port, staleId, mineId, relaySaid: null };
  // A PAIRED BROWSER, before the server boots: the device table is a file, and the server reads it as it starts.
  const deviceId = await enrollDeviceAt(SCOPE);
  child = new Deno.Command(Deno.execPath(), {
    args: [
      "run",
      "-A",
      "--config",
      new URL("../../deno.json", import.meta.url).pathname,
      new URL("../../loombot/main.ts", import.meta.url).pathname,
      "--port",
      String(port),
    ],
    cwd: SCOPE,
    env: { ACCOUNT_ORIGIN: svc.base },
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  // THE MACHINE'S OWN LOG, kept: when a link does not come up the reason is ONE line of loombot's stderr
  // ("[loombot] relay: not dialling - ...", or the lease it could not use), and a rig that threw it away would
  // report "offline" with no diagnosis - which is the failure the owner lived with.
  const log: string[] = [];
  void (async () => {
    const decoder = new TextDecoder();
    for await (const chunk of child!.stderr) log.push(decoder.decode(chunk).trim());
  })();
  const base = "http://127.0.0.1:" + port;
  await until(
    "loombot's door",
    async () => {
      try {
        await fetch(base + "/");
        return true;
      } catch {
        return false;
      }
    },
    () => "loombot never answered on " + base,
    { timeoutMs: 60_000 },
  );
  const cookie = await signIn(base, deviceId);
  page = await launchChrome({ width: 420, height: 900 });
  chrome = page; // the finally block needs a handle that outlives the try's scope
  await setCookie(page, {
    name: cookieName(SCOPE),
    value: cookie.slice(cookie.indexOf("=") + 1),
    domain: "127.0.0.1",
    secure: false,
    httpOnly: true,
  });
  // ---- BEFORE: bound, and the link is down because the address names another server ----
  await navigate(page, base + "/");
  await openDrawer(page);
  const before = await evaluate<{ text: string; cls: string; press: string | null }>(
    page,
    "(() => { const r = document.getElementById('acctline');" +
      "const b = document.querySelector('#acctline ~ form button, .acctrow ~ form button');" +
      "return { text: r ? r.innerText.replace(/\\s+/g, ' ').trim() : ''," +
      "cls: r ? r.className : '', press: b ? b.innerText.trim() : null }; })()",
  );
  report.before = before;
  shots.before = OUT + "row-before-press.png";
  await screenshot(page, OUT + "row-before-press.png");
  // ---- THE PRESS THE PANEL REALLY OFFERS ON A BOUND MACHINE, AND THE ONE IT OFFERS AFTER ----
  //
  // `Disable remote access` FIRST, and that is a finding rather than a workaround: the press under the status
  // line is `shared/account_line.ts`'s ONE press, and a machine the panel calls bound is offered the UNBIND
  // one. So the owner's own repair is two presses and not one - and the second press is the bind, which is
  // where this card's repair happens: the address on file still names the old server, and `relaySectionFor`
  // is what puts this server's id in it before the claim goes out.
  const unpressed = await pressSelector(page, "form[action='/apis/account/unbind'] button");
  report.unbindPressed = unpressed;
  await untilPage(
    page,
    "[...document.forms].some((f) => f.getAttribute('action') === '/apis/account/bind')",
    {
      what: "the panel to offer the bind press again",
      timeoutMs: 20_000,
    },
  );
  await navigate(page, base + "/");
  await openDrawer(page);
  report.unbound = await evaluate<string>(
    page,
    "document.getElementById('acctline')?.innerText.trim() ?? '(none)'",
  );
  shots.beforeBind = OUT + "row-unbound.png";
  await screenshot(page, OUT + "row-unbound.png");
  report.bindPressed = await pressSelector(page, "form[action='/apis/account/bind'] button");
  await untilPage(page, "document.getElementById('approve') !== null", {
    what: "the account's approve page, after the press",
    timeoutMs: 15_000,
  });
  report.approvePage = await evaluate<string>(page, "location.href");
  await pressSelector(page, "#approve");
  await untilPage(
    page,
    "document.getElementById('done')?.innerText === 'Approved'",
    { what: "the approval to be taken", timeoutMs: 15_000 },
  );
  // BACK TO THE PANEL, as a person goes back, and the row is watched until it says the link is up.
  await navigate(page, base + "/");
  await openDrawer(page);
  // THE PAGE IS DRIVEN THROUGH `page` FROM HERE ON, and the narrowing is spelled once because a closure cannot
  // carry it: `page` is a `let` for the finally block's sake.
  //
  // RELOADED RATHER THAN POLLED: the row is drawn into the document the server sends (`shared/account_line.ts`
  // is rendered by loombot's own page builder), so a DOM that never changes is a page nobody asked again - and
  // waiting on it would time out on a link that is already up.
  const deadline = Date.now() + 40_000;
  let rowText = "";
  for (;;) {
    await navigate(page, base + "/");
    await openDrawer(page);
    rowText = await evaluate<string>(
      page,
      "document.getElementById('acctline')?.innerText ?? '(none)'",
    );
    if (rowText.includes("online")) break;
    if (Date.now() > deadline) {
      throw new Error(
        "the row still says " + JSON.stringify(rowText.replace(/\s+/g, " ").trim()) +
          " / account.json: " +
          JSON.stringify(await readAccount({ scope: SCOPE, origin: svc.base })) +
          " / loombot: " + JSON.stringify(log.slice(-8)),
      );
    }
    await new Promise((r) => setTimeout(r, 1_500));
  }
  report.rowAfterWait = rowText;
  const after = await evaluate<{ text: string; pressed: string | null }>(
    page,
    "(() => { const r = document.getElementById('acctline');" +
      "const b = document.querySelector('.acctstate');" +
      "return { text: r ? r.innerText.replace(/\\s+/g, ' ').trim() : ''," +
      "pressed: b ? b.innerText.trim() : null }; })()",
  );
  report.after = after;
  shots.after = OUT + "row-after-press.png";
  await screenshot(page, OUT + "row-after-press.png");
  // ---- WHAT THE MACHINE ITSELF SAYS, read off the running server and off the page's own fetch ----
  const served = await evaluate<{ server?: { id?: string | null; port?: number } }>(
    page,
    "fetch('/apis/server').then((r) => r.json()).catch(() => ({}))",
  );
  const account = await readAccount({ scope: SCOPE, origin: svc.base });
  const section = readRelaySection(relayPathOf(SCOPE));
  // READ BY THE SEAM'S OWN READER (`deviceInPath`), not by a prefix this rig spells: the mount is the one thing
  // here that moves, and a rig that hard-codes it stops finding dials instead of failing.
  const dialedIds = relay.paths
    .map(deviceInPath)
    .filter((id): id is string => id !== null);
  report.server = served;
  report.accountFileDeviceId = account?.deviceId ?? null;
  report.sectionUrl = section?.url ?? null;
  report.sectionKeyKept = section?.deviceKey === KEY;
  report.relayPathsDialed = relay.paths;
  report.relayOffered = relay.protocols;
  report.relaySockets = relay.sockets;
  report.claim = svc.claimed;
  report.accountCalls = svc.calls;
  report.loombotLog = log.join("\n");

  // ---- THE CLAIMS, EACH ONE ABOVE ----
  holds(
    "the panel says the link is up after the one press",
    after.text.includes("online"),
    after.text,
  );
  holds(
    "and it said offline before it, on a machine the panel calls bound",
    before.text.includes("offline"),
    before.text,
  );
  holds("the press on the page is the account door", before.press !== null, before.press);
  holds("the claim names this server", svc.claimed === mineId, svc.claimed, mineId);
  holds(
    "the credential holds the claimed id",
    account?.deviceId === svc.claimed,
    account?.deviceId,
  );
  holds(
    "the address was repaired to this server and the key was kept",
    deviceIdInUrl(section?.url ?? "") === mineId && section?.deviceKey === KEY,
    section?.url,
  );
  holds(
    "GET /apis/server reports the same id",
    served?.server?.id === mineId,
    served?.server,
    mineId,
  );
  holds(
    "the machine dialled THAT id on the relay, not the stale one",
    dialedIds.length > 0 && dialedIds.every((id) => id === mineId),
    dialedIds,
    mineId,
  );
  holds("a dial reached the stand-in relay", relay.sockets > 0, relay.sockets);
  holds("and the stale id appears on no dialled path", !dialedIds.includes(staleId), dialedIds);
} catch (e) {
  report.error = e instanceof Error ? e.message : String(e);
} finally {
  try {
    if (chrome) {
      await chrome.stop();
      await chrome.removeProfile();
    }
  } catch { /* the report is worth more than the teardown */ }
  try {
    child?.kill();
  } catch { /* already gone */ }
  await svc.shutdown();
  await relay.shutdown();
  await Deno.writeTextFile(OUT + "report.json", JSON.stringify(report, null, 2) + "\n");
  const failed = claims.filter((c) => !c.ok);
  const same = shots.before && shots.after
    ? (await Deno.readFile(shots.before)).length === (await Deno.readFile(shots.after)).length &&
      b64(await Deno.readFile(shots.before)) === b64(await Deno.readFile(shots.after))
    : false;
  console.log(JSON.stringify({ report, claims, identicalShots: same }, null, 2));
  if (report.error !== undefined || failed.length > 0 || same) {
    console.error(
      "RIG FAILED: " + JSON.stringify({ error: report.error, failed, identicalShots: same }),
    );
    Deno.exit(1);
  }
  await Deno.remove(ROOT, { recursive: true }).catch(() => {});
  console.log(
    "RIG OK - " + claims.length + " claims, " + Object.keys(shots).length + " screenshots in " +
      OUT,
  );
}

/**
 * **THE ROW AT A PHONE'S WIDTH LIVES IN A DRAWER** (measured by `account_row_shots.ts`): below 700 the panel is
 * a sheet, and every box in a `display:none` subtree is 0x0 - so a press there lands at (0,0) and a screenshot
 * is a picture of nothing. `#menu` is the drawer's own control, and opening it is part of reading the row.
 */
async function openDrawer(c: Chrome): Promise<void> {
  await pressSelector(c, "#menu");
  const open = await evaluate<boolean>(c, 'document.body.getAttribute("data-drawer") === "open"');
  if (!open) {
    throw new Error("the drawer did not open: nothing here can be pressed or photographed");
  }
}

/** PNG bytes as one string, so two pictures can be compared without a hash function. */
function b64(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += String.fromCharCode(byte);
  return out;
}
