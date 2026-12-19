// rig: local
/**
 * **THE OWNER'S PRESS, IN A REAL CHROME, AGAINST A REAL LOOMBOT** (2026-11-11, card t20261110-214539-c416).
 *
 * WHAT IT IS FOR. `tests/loombot_bind_dials_same_id_test.ts` pins the three ids to each other in-process;
 * this rig answers the question a test cannot: DOES THE PANEL A PERSON LOOKS AT COME BACK TO WORKING AFTER
 * THE PRESSES IT OFFERS? (Since 2026-11-24/28 the row has no `online` word: WORKING is `data-state="working"`
 * and the phone's green ink - `shared/account_line.ts`. The rig follows whatever press the row offers, and
 * records the sequence, rather than assuming the 2026-11-11 one of unbind-then-bind.) The lead's complaint on 2026-11-10 was `你没有用真浏览器测吗`, and it was earned - a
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
} from "./lib/cdp.ts";
import { evidence, judged } from "./lib/rig.ts";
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

const OUT = (await evidence("bind-dials")) + "/";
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
    if (/^\/apis\/servers\/[0-9a-f]{32}\/revoke$/.test(path)) {
      // THE ONE REVOCATION SWITCH, at loombot's path (`ACCOUNT_REVOKE_PATH`, loombot/account.ts): a press of
      // `Remote access` on this machine must be able to tell this account it is leaving, or the rig
      // would be reproducing a machine whose Unbind is refused instead of a one-press unbind.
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
  /** THE ROW AS THE SERVER DREW IT: which press it is, and whether the machine works. */
  const readRow = (): Promise<
    { text: string; action: string | null; act: string | null; state: string | null }
  > =>
    evaluate(
      page!,
      "(() => { const f = document.getElementById('acctline'); const b = document.getElementById('acctbtn');" +
        "return { text: f ? f.innerText.replace(/\\s+/g, ' ').trim() : ''," +
        "action: f ? f.getAttribute('action') : null, act: f ? f.getAttribute('data-press') : null," +
        "state: b ? b.getAttribute('data-state') : null }; })()",
    );
  const before = await readRow();
  report.before = before;
  shots.before = OUT + "row-before-press.png";
  await screenshot(page, OUT + "row-before-press.png");
  holds(
    "before: the panel calls the machine NOT working, and does not offer the dial loombot refuses for a stale id",
    // A DIAL IS THE ONE PRESS THAT CANNOT REPAIR THIS STATE: loombot refuses it ("relay.url names device X"), so
    // the press the row offers must be the repair itself (bind, which writes this server's id into the address).
    before.state === "enable" && before.act !== null && before.act !== "dial",
    before,
    "data-state enable, and a press that repairs (not dial)",
  );
  // ---- THE PRESSES THE PANEL REALLY OFFERS, FOLLOWED UNTIL IT WORKS ----
  //
  // **WHAT CHANGED SINCE 2026-11-11** (rewritten 2026-12-20): the rig pressed `form[action='/apis/account/unbind']`
  // because a bound machine was then offered UNBIND, so the repair was two presses - unbind, then bind,
  // which is where `relaySectionFor` puts this server's id in the address. Since 2026-11-24 a bound machine whose
  // link is down is offered DIAL (`/apis/account/relay`), and unbind only while it works. So the rig no longer
  // names a press: it presses WHATEVER THE ROW OFFERS - dial, the unbind's confirm, the bind and its approve page
  // - and records the sequence. The claim is unchanged: the panel comes back to working, on THIS server's id, and
  // in at most the two presses the repair always took (unbind, then bind), none of them the same press twice.
  const presses: string[] = [];
  const deadline = Date.now() + 60_000;
  let row = before;
  while (row.state !== "working" && Date.now() < deadline && presses.length < 6) {
    presses.push(row.act ?? "(none)");
    if (row.act === "bind") {
      shots.beforeBind = OUT + "row-unbound.png";
      await screenshot(page, OUT + "row-unbound.png");
      report.bindPressed = await pressSelector(page, "#acctbtn");
      await untilPage(page, "document.getElementById('approve') !== null", {
        what: "the account's approve page, after the press",
        timeoutMs: 15_000,
      });
      report.approvePage = await evaluate<string>(page, "location.href");
      await pressSelector(page, "#approve");
      await untilPage(page, "document.getElementById('done')?.innerText === 'Approved'", {
        what: "the approval to be taken",
        timeoutMs: 15_000,
      });
    } else if (row.act === "unbind") {
      // THE UNBIND ASKS FIRST (2026-11-28): the page's one card, whose action is the press that acts.
      await pressSelector(page, "#acctbtn");
      await untilPage(page, "document.getElementById('dialog')?.hidden === false", {
        what: "the unbind's confirm",
        timeoutMs: 10_000,
      });
      await pressSelector(page, "#dialogaction");
    } else if (row.act === "dial") {
      await pressSelector(page, "#acctbtn");
    } else {
      break;
    }
    // RELOADED RATHER THAN POLLED: the row is drawn into the document the server sends (`shared/account_line.ts`
    // is rendered by loombot's own page builder), so a DOM that never changes is a page nobody asked again.
    const settle = Date.now() + 20_000;
    for (;;) {
      await new Promise((r) => setTimeout(r, 1_500));
      await navigate(page, base + "/");
      await openDrawer(page);
      const now = await readRow();
      if (now.state === "working" || now.act !== row.act || Date.now() > settle) {
        row = now;
        break;
      }
    }
  }
  report.presses = presses;
  report.rowAfterWait = row;
  holds(
    "the repair takes at most two presses, and no press twice",
    presses.length <= 2 && new Set(presses).size === presses.length,
    presses,
    "at most 2, all different (e.g. unbind, bind)",
  );
  holds(
    "the panel comes back to WORKING through the presses it offers",
    row.state === "working",
    {
      presses,
      row,
      account: await readAccount({ scope: SCOPE, origin: svc.base }),
      loombot: log.slice(-8),
    },
    "data-state working",
  );
  const after = await readRow();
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
  // `online`/`offline` WERE WORDS ON THE ROW UNTIL 2026-11-24; the same two facts are now data-state and the ink.
  holds(
    "the panel says the machine works after the presses (data-state working, the unbind press)",
    after.state === "working" && after.act === "unbind",
    after,
    { state: "working", act: "unbind" },
  );
  holds(
    "the row is the account press, one name",
    before.text === "Remote access",
    before.text,
    "Remote access",
  );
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
  judged(claims.length);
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
