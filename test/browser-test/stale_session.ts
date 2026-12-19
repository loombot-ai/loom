#!/usr/bin/env -S deno run -A
// rig: measures
/**
 * A TAB ON A SESSION THAT IS GONE, IN A REAL BROWSER (card t20261106-181205-staletab).
 *
 * THE OWNER'S REPORT, in three console lines from one action (he switched to a tab):
 *
 *   GET /session/20261015T170910/apps   401    <- refreshTabs <- switchTo
 *   WS  /session/20261015T170910/ws     failed <- openConversationSocket <- replaceSocket <- switchTo
 *   GET /session/20261015T170910/ws     401    <- onClose
 *
 * THE SESSION WAS THREE WEEKS OLD and the machine no longer had it; the 401s were the GUARD, refusing a
 * cookie that had run out (fifteen minutes of idleness, and every loombot restart, because that table is
 * memory). This rig reproduces BOTH in one press and measures what the page does about them:
 *
 *   1. a page on a LIVE session with its socket up, so the sidebar was drawn by a machine that answered;
 *   2. the browser's cookie DELETED, so nothing that happens next can reach this page (no read, no nudge,
 *      no close) -- the state the owner's tab had been sitting in for three weeks;
 *   3. the other session DELETED on the machine, with the cookie this rig kept -- so the row on screen is
 *      a lie from here on, which is exactly the tab he pressed;
 *   4. A REAL PRESS on that stale row, and twelve seconds of watching: every request, every console line,
 *      what the status row says, whether the row is still drawn, and what a reload then does.
 *
 * WHAT THE TWO RUNS ARE FOR: run it on main's client and again on the fix. What changes is the number of
 * requests after the press (a retry loop, or one) and whether the page says anything a person can act on.
 *
 * NOTHING OF THE PERSON'S IS TOUCHED: its own port, its own HOME (so its own pairing), its own workdir (so
 * its own device identity), and NO relay section in the config it copies in -- a copied relay key is how a
 * rig evicts the live machine from its own slot.
 *
 *   test/browser-test/stale_session.ts [--keep] [--width 390] [--evidence <dir>]
 */
import {
  evaluate,
  fill,
  freePort,
  launchChrome,
  navigate,
  pressSelector,
  until,
} from "./lib/cdp.ts";

const REPO = decodeURIComponent(new URL("../../", import.meta.url).pathname);
const DENO = Deno.execPath();
/** THE RUNNER'S OWN CACHE, read BEFORE HOME is overridden: a child with a fresh HOME re-resolves it. */
const DENO_CACHE = Deno.env.get("DENO_DIR") ??
  (Deno.env.get("HOME") ?? "") + "/Library/Caches/deno";
const REAL_HOME = Deno.env.get("HOME") ?? "";

const flag = (name: string): string | undefined => {
  const at = Deno.args.indexOf(name);
  return at < 0 ? undefined : Deno.args[at + 1];
};
const has = (name: string): boolean => Deno.args.includes(name);
const sleep = (ms: number): Promise<void> => new Promise((ok) => setTimeout(ok, ms));

const rig = await Deno.makeTempDir({ prefix: "loom-stale-rig-" });
const home = rig + "/home";
const work = rig + "/work";
const evidence = flag("--evidence") ?? rig + "/evidence";
await Deno.mkdir(work, { recursive: true });
await Deno.mkdir(home + "/.loom", { recursive: true });
await Deno.mkdir(evidence, { recursive: true });
const port = freePort();
const ORIGIN = "http://127.0.0.1:" + port;

const lines: string[] = [];
const say = (s: string): void => {
  console.log(s);
  lines.push(s);
};

// ── 0. THE GROUND. A provider that RESOLVES and nothing else: the panel sends a machine with nothing saved
// to /settings on first paint, so a rig with an empty config never reaches the page this card is about. Only
// `providers` and `default` are copied, and NO relay section (see the header).
const real = JSON.parse(
  await Deno.readTextFile(REAL_HOME + "/.loom/config.json").catch(() => "{}"),
) as { providers?: Record<string, unknown>; default?: string };
const providers = real.providers && Object.keys(real.providers).length ? real.providers : {
  rig: {
    protocol: "openai",
    model: "rig-canned",
    baseUrl: "http://127.0.0.1:1/v1",
    keyEnv: "RIG_MODEL_KEY",
  },
};
await Deno.writeTextFile(
  home + "/.loom/config.json",
  JSON.stringify({ default: real.default ?? "rig", providers }, null, 2),
);

// ── 1. THE MACHINE, on a real pty: a loombot whose stdout is a pipe mints NO pairing code at all, which reads
// exactly like a broken door (`loombot/pair_code.ts` `PAIR_CODE_NEEDS_TTY`).
let transcript = "";
const dec = new TextDecoder();
function pump(stream: ReadableStream<Uint8Array>): void {
  (async () => {
    for await (const chunk of stream) transcript += dec.decode(chunk, { stream: true });
  })();
}
async function waitFor(re: RegExp, what: string, timeoutMs: number): Promise<string> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const m = transcript.match(re);
    if (m) return m[0];
    await sleep(100);
  }
  throw new Error(
    "the pty never printed " + what + ". Its last words: " + JSON.stringify(transcript.slice(-600)),
  );
}
let loombot: Deno.ChildProcess | undefined;
let loombotIn: WritableStreamDefaultWriter<Uint8Array> | undefined;
/** START IT ON THIS WORKDIR AND THIS HOME, which is what makes a restart the SAME machine. */
const startLoombot = (): void => {
  loombot = new Deno.Command("script", {
    args: [
      "-q",
      "/dev/null",
      DENO,
      "run",
      "-A",
      "--config",
      REPO + "deno.json",
      REPO + "loombot/main.ts",
      "--port",
      String(port),
      "--public-host",
      "127.0.0.1:" + port,
    ],
    cwd: work,
    env: { ...Deno.env.toObject(), HOME: home, DENO_DIR: DENO_CACHE, NO_COLOR: "1" },
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  loombotIn = loombot.stdin.getWriter();
  pump(loombot.stdout);
  pump(loombot.stderr);
};
/** THE ^C A PERSON GIVES IT -- the same signal, so its workers and its trace flush go the same way. */
const stopLoombot = async (): Promise<void> => {
  const held = loombot;
  if (!held) return;
  try {
    await loombotIn?.write(new TextEncoder().encode("\u0003"));
  } catch { /* its stdin is already gone */ }
  const gone = await Promise.race([
    held.status.then(() => true),
    new Promise<boolean>((r) => setTimeout(() => r(false), 15000)),
  ]);
  if (!gone) {
    try {
      held.kill("SIGTERM");
    } catch { /* already gone */ }
  }
  await held.status.catch(() => {});
  loombot = undefined;
  loombotIn = undefined;
};
/** Up and answering: a GET of `/` is a 401 until somebody pairs, and that is the door being served. */
const loombotUp = async (): Promise<void> => {
  for (let i = 0;; i++) {
    try {
      const r = await fetch(ORIGIN + "/", { redirect: "manual" });
      await r.body?.cancel();
      if (r.status === 401 || r.status === 303) return;
    } catch { /* not up yet */ }
    if (i > 160) throw new Error("loombot never answered on " + ORIGIN);
    await sleep(250);
  }
};
startLoombot();
const width = Number(flag("--width") ?? 1280);
let chrome: Awaited<ReturnType<typeof launchChrome>> | undefined;
try {
  // THE MACHINE ANSWERS BEFORE ANY BROWSER ARRIVES.
  await loombotUp();

  chrome = await launchChrome({ width, height: 900 });
  await chrome.cdp.send("Log.enable");
  type Note = { at: number; kind: string; text: string };
  type Hit = { at: number; url: string; status: number };
  const log: Note[] = [];
  const net: Hit[] = [];
  const opened: string[] = [];
  const $ = chrome;
  // THE PAGE'S OWN WORDS AND THE NETWORK'S, kept separately: a console line is what the owner photographed,
  // a response is what the server answered, and this card is about the two telling different stories.
  $.on("Log.entryAdded", (p) => {
    const e = (p.entry ?? {}) as { level?: string; text?: string };
    log.push({ at: Date.now(), kind: String(e.level ?? "?"), text: String(e.text ?? "") });
  });
  $.on("Runtime.exceptionThrown", (p) => {
    const d = (p.exceptionDetails ?? {}) as { text?: string };
    log.push({ at: Date.now(), kind: "exception", text: String(d.text ?? "") });
  });
  $.on("Network.responseReceived", (p) => {
    const r = (p.response ?? {}) as { url?: string; status?: number };
    net.push({ at: Date.now(), url: String(r.url ?? ""), status: Number(r.status ?? 0) });
  });
  $.on("Network.webSocketCreated", (p) => {
    opened.push(String((p as { url?: string }).url ?? ""));
  });

  // ── 2. PAIR THE BROWSER: the pty prints the six digits, the page types them.
  await navigate($, ORIGIN + "/pairing");
  const line = await waitFor(/phone login: code \d{6}/, "a pairing code", 30000);
  const code = line.slice(-6);
  await until(
    $,
    "(() => { const g = document.getElementById('go');" +
      " if (!g) return false; const r = g.getBoundingClientRect();" +
      " return r.width > 0 && r.height > 0; })()",
    { what: "the pairing box", timeoutMs: 20000 },
  );
  await fill($, "#digits", code);
  await pressSelector($, "#go");
  await until($, "location.pathname === '/' && !!document.getElementById('in')", {
    what: "the panel after pairing",
    timeoutMs: 30000,
  });
  say("paired: the code came off a real pty and the browser landed on the panel");

  /** The browser's own session on this loombot, as a `cookie` header this rig can send. */
  const loombotCookie = async (): Promise<string> => {
    const r = await $.cdp.send("Network.getCookies", { urls: [ORIGIN + "/"] });
    const held = ((r.result ?? {}) as { cookies?: { name: string; value: string }[] }).cookies ??
      [];
    const one = held.find((c) => c.name.startsWith("loom_session"));
    if (!one) {
      throw new Error(
        "the browser holds no loombot session after pairing: " +
          JSON.stringify(held.map((c) => c.name)),
      );
    }
    return one.name + "=" + one.value;
  };
  /** A row with no agent behind it: `hold` makes the session and resolves no provider, so no model is paid. */
  const newSession = async (cookie: string, text: string): Promise<string> => {
    const r = await fetch(ORIGIN + "/apis/sessions", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ text, hold: true }),
    });
    const j = await r.json() as { ok?: boolean; id?: string; reason?: string };
    if (!j.ok || !j.id) throw new Error("loombot refused a session: " + JSON.stringify(j));
    return j.id;
  };

  const cookie = await loombotCookie();
  const A = await newSession(cookie, "the one he left open");
  const B = await newSession(cookie, "the one he is on");
  say("two sessions: A=" + A + " (the stale one), B=" + B + " (the page he is on)");

  // ── 3. THE TAB, ON A, with its socket up: the state a tab is in before it is left alone.
  await navigate($, ORIGIN + "/session/" + A);
  await until(
    $,
    "document.getElementById('status') &&" +
      " !/connecting/.test(document.getElementById('status').textContent || '')",
    { what: "the session's socket", timeoutMs: 30000 },
  );
  say("the tab is on A=" + A + " with its socket connected");

  // ── 4. AND THEN HE LEFT IT ALONE FOR THREE WEEKS. What that IS, for a page, is a FROZEN TAB: no script,
  // no timer, no event -- and a socket that dies under it without it ever hearing the close. That is
  // `Page.setWebLifecycleState`, which is the platform's own word for it rather than a redefinition of
  // `visibilityState`, and it is the difference between a page that is told and the owner's tab, which
  // nothing could tell.
  await $.cdp.send("Page.setWebLifecycleState", { state: "frozen" });
  say("the tab is frozen: no script runs, and its socket is not being listened to");

  // ── 5. NOW THE WORLD MOVES WITHOUT IT, twice over: the session it is on is DELETED, and the machine it
  // is on is RESTARTED (whose cookie table is memory, so every browser cookie on it dies -- the owner's
  // 401s, and no 4404 close ever reaches a frozen page).
  const del = await fetch(ORIGIN + "/session/" + A + "/delete", {
    method: "POST",
    headers: { cookie },
  });
  const delBody = (await del.text()).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(
    0,
    120,
  );
  say("deleted A on the machine: POST /session/" + A + "/delete -> " + del.status + " " + delBody);
  // ── 5b. WHAT THE SERVER SAYS, one line per case: the table the card asks for, all measured against the
  // machine while its index is live and this rig holds the cookie the browser was using. The difference
  // between GONE (404, the machine has not got this id) and NOT-YOU (401, the guard refused the cookie) is
  // the whole fix, and it is the server's split rather than the page's.
  const probe = async (path: string): Promise<string> => {
    const r = await fetch(ORIGIN + path, { headers: { cookie } });
    const body = (await r.text()).replace(/\s+/g, " ").trim().slice(0, 72);
    return r.status + " " + body;
  };
  say(
    "GET /session/" + B + "/apps  (a session the machine has)  -> " +
      await probe("/session/" + B + "/apps"),
  );
  say(
    "GET /session/" + A + "/apps  (the one just deleted)       -> " +
      await probe("/session/" + A + "/apps"),
  );
  say(
    "GET /session/" + A + "/ws    (plain GET, deleted)         -> " +
      await probe("/session/" + A + "/ws"),
  );
  say(
    "GET /session/" + A + "       (the document, deleted)      -> " + await probe("/session/" + A),
  );
  say(
    "GET /session/20261015T170910/apps (never in this index)  -> " +
      await probe("/session/20261015T170910/apps"),
  );
  say(
    "GET /session/" + B + "/ws    (plain GET, live)            -> " +
      await probe("/session/" + B + "/ws"),
  );
  await stopLoombot();
  startLoombot();
  await loombotUp();
  say("restarted the machine (its cookie table is memory, so the tab's cookie is dead too)");
  const stillIndexed = await fetch(ORIGIN + "/session/" + A + "/apps", { headers: { cookie } });
  say("GET /session/" + A + "/apps with the OLD cookie -> " + stillIndexed.status);
  await stillIndexed.body?.cancel();

  // ── 6. HE SWITCHES BACK TO THE TAB. That is ONE action, and everything below is what it costs.
  const at = Date.now();
  const fromLog = log.length;
  const fromNet = net.length;
  await $.cdp.send("Page.setWebLifecycleState", { state: "active" });
  say("the tab is active again: that is the switch");
  await sleep(12000);
  const mine = (u: string): boolean => u.includes("/session/" + A);
  const asked = net.slice(fromNet).filter((h) => mine(h.url));
  const sockets = opened.filter((u) => u.includes("/session/" + A));
  const said = log.slice(fromLog);
  const late = asked.filter((h) => h.at - at > 6000);
  say("");
  say("=== WHAT THE SWITCH COST ===");
  say("requests about A: " + asked.length + " (" + late.length + " of them in the second half)");
  for (const h of asked) {
    say("  +" + (h.at - at) + "ms " + h.status + " " + h.url.split("/session/")[1]);
  }
  say("websockets to A: " + sockets.length);
  for (const s of sockets) say("  " + s.replace(ORIGIN, ""));
  say("console lines: " + said.length);
  for (const n of said) say("  +" + (n.at - at) + "ms " + n.kind + " " + n.text.slice(0, 160));
  const page = await evaluate<Record<string, string>>(
    $,
    "({ path: location.pathname," +
      " status: (document.getElementById('status') || {}).textContent || ''," +
      " composermsg: (document.getElementById('composermsg') || {}).textContent || ''," +
      " panelmsg: (document.getElementById('panelmsg') || {}).textContent || ''," +
      " saved: (function () { try { return String(sessionStorage.getItem('loom.apps.' + " +
      JSON.stringify(A) + ")); } catch (e) { return 'threw'; } })()," +
      " rows: Array.prototype.map.call(document.querySelectorAll('#wslist .block')," +
      "   (r) => (r.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 40)).join(' | ') })",
  );
  say("");
  say("=== WHAT THE PAGE SAYS NOW ===");
  say("address: " + page.path);
  say("status row: " + JSON.stringify(page.status));
  say("composer line: " + JSON.stringify(page.composermsg));
  say("panel line: " + JSON.stringify(page.panelmsg));
  say("sidebar: " + page.rows);
  say("sessionStorage[loom.apps.<A>]: " + page.saved);

  // ── 7. AND A RELOAD of the stale address, which is the other half of the card.
  const reload = await navigate($, ORIGIN + "/session/" + A, { timeoutMs: 20000 });
  await sleep(3000);
  const after = await evaluate<Record<string, string>>(
    $,
    "({ path: location.pathname + location.search," +
      " status: (document.getElementById('status') || {}).textContent || ''," +
      " title: document.title })",
  );
  say("");
  say("=== AND A RELOAD OF THE STALE ADDRESS ===");
  say(
    "loaded=" + reload.loaded + " landed on " + after.path + " - status " +
      JSON.stringify(after.status),
  );

  const report = {
    width,
    port,
    A,
    B,
    askedCount: asked.length,
    lateCount: late.length,
    sockets,
    said,
    page,
    after,
  };
  await Deno.writeTextFile(evidence + "/stale-session.json", JSON.stringify(report, null, 2));
  await Deno.writeTextFile(evidence + "/stale-session.txt", lines.join("\n") + "\n");
  say("evidence: " + evidence);
} finally {
  await chrome?.stop();
  await chrome?.removeProfile();
  await stopLoombot();
  if (has("--keep")) console.log("rig kept at " + rig);
  else await Deno.remove(rig, { recursive: true }).catch(() => {});
}
