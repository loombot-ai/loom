#!/usr/bin/env -S deno run -A
// rig: local
/**
 * THE CHATGPT SIGN-IN BLOCK, IN A REAL BROWSER, AT A PHONE'S WIDTH (2026-11-06).
 *
 * WHY THIS FILE EXISTS: the form's five states are facts about a FILE on the machine that runs loombot, and the
 * owner reads this page on a phone. Nothing but a browser can show that the block fits, that the press is drawn
 * only where it can do something, or that the credential fields really go away - a fake DOM agrees with
 * whatever the script says, and CSS text is not evidence.
 *
 * WHAT IS REAL: a `loombot` of THIS checkout, on a real pty, in its own workdir and its own HOME, paired through
 * the six digits it prints; Chrome over CDP at 390x844 (device metrics, `mobile: true`); the model form itself.
 * WHAT IS NOT: the credential file. The rig WRITES `$CODEX_HOME/auth.json` where Codex CLI would, and puts a
 * `codex` on the child's PATH that is a shell script sleeping twenty seconds - so the press is real (loombot
 * spawns a process), and no browser flow to chatgpt.com is ever opened.
 *
 *   deno run -A test/browser-test/codex_signin_local.ts --rig <scratch> --evidence <dir> [--port 7801]
 *
 * THE FIVE STATES ARE ALL REACHED HERE, and the last one needs a second loombot: `codex` is found on the PATH by
 * `which()`, so "not on this machine's PATH" is only true of a process whose PATH does not have it. That second
 * run reuses the same HOME and port, so the browser's cookie survives the restart.
 */
import {
  type Chrome,
  evaluate,
  freePort,
  launchChrome,
  navigate,
  pressSelector,
  screenshot,
  until,
} from "./lib/cdp.ts";
import { evidence, judged } from "./lib/rig.ts";

const args = Deno.args;
const flag = (n: string): string | undefined => {
  const i = args.indexOf(n);
  return i < 0 ? undefined : args[i + 1];
};
const HERE = decodeURIComponent(new URL(".", import.meta.url).pathname);
const CHECKOUT = flag("--checkout") ?? HERE + "../..";
const PORT = Number(flag("--port") ?? freePort());
const RIG = flag("--rig") ?? await Deno.makeTempDir({ prefix: "loom-codex-rig-" });
const EVIDENCE = await evidence("codex-signin");
const WORK = RIG + "/work";
const HOME = RIG + "/home";

const CODEX = RIG + "/codex"; // the CODEX_HOME the credential file lives in
const BIN = RIG + "/bin"; // the PATH directory the fake `codex` sits in
const AUTH = CODEX + "/auth.json";
/**
 * **A CODEX_HOME TO READ INSTEAD OF THE FIXTURE** (`--codex-home ~/.codex`), and `--only-ready` to stop after
 * the one state a REAL sign-in is in. That is how the block is photographed against the owner's own file:
 * loombot reads it (the CLI judges it, this module reads its two claims) and the page shows a plan and a date.
 * NOTHING IS COPIED: the rig points at that directory and never writes it. */
const REAL_CODEX_HOME = flag("--codex-home");
const ONLY_READY = args.includes("--only-ready");
/** How many `expect`s were judged: the verdict's count. */
let expected = 0;
const REPORT_NAME = ONLY_READY ? "report-real.json" : "report.json";
const DENO = Deno.execPath();
/** THE PHONE: what the owner reads this on (Xiaohu's own screenshots are 390 wide). */
const PHONE = { width: 390, height: 844, deviceScaleFactor: 2 };

const said: string[] = [];
const say = (s: string): void => {
  said.push(s);
  console.log("[codex] " + s);
};

// ── the credential file, exactly as Codex CLI writes it (`codex-rs/login/src/auth/storage.rs`) ──────────
const ACCOUNT = "5b1f0f4e-0000-4000-8000-000000000000";
function jwt(claims: Record<string, unknown>): string {
  const b64 = btoa(JSON.stringify(claims)).replace(/\+/g, "-").replace(/\//g, "_").replace(
    /=+$/,
    "",
  );
  return "eyJhbGciOiJSUzI1NiJ9." + b64 + ".c2lnbmF0dXJl";
}
function authJson(o: { exp: number; plan?: string }): string {
  return JSON.stringify({
    auth_mode: "chatgpt",
    OPENAI_API_KEY: null,
    tokens: {
      id_token: jwt({
        email: "owner@example.com",
        "https://api.openai.com/auth": {
          chatgpt_plan_type: o.plan ?? "plus",
          chatgpt_account_id: ACCOUNT,
        },
      }),
      access_token: jwt({ exp: o.exp }),
      refresh_token: "rt-rig-not-a-real-token",
      account_id: ACCOUNT,
    },
    last_refresh: "2026-11-06T02:00:00Z",
  });
}

// ── the loombot, on a pty (a pipe prints no pairing code: `loombot/pair_code.ts`) ────────────────────────────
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
async function waitLine(re: RegExp, why: string, ms = 120_000, from = 0): Promise<string> {
  // `from` IS THE SECOND PAIRING'S FRIEND: the first run's six digits are still in `lines`, and a scan from
  // the beginning answers with a code the restarted loombot has never heard of.
  const deadline = Date.now() + ms;
  for (;;) {
    for (const l of lines.slice(from)) if (re.test(l)) return l;
    if (Date.now() > deadline) {
      throw new Error("waited for " + why + " and got:\n  " + lines.slice(-15).join("\n  "));
    }
    await new Promise((r) => setTimeout(r, 100));
  }
}
function startLoombot(path: string) {
  const child = new Deno.Command("script", {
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
    env: {
      ...Deno.env.toObject(),
      HOME,
      CODEX_HOME: REAL_CODEX_HOME ?? CODEX,
      // THE FAKE `codex` FIRST, and for the LAST run a PATH with no codex at all.
      PATH: path,
      NO_COLOR: "1",
    },
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  pump(child.stdout);
  pump(child.stderr);
  return child;
}
/**
 * STOP IT THE WAY A PERSON DOES ON A PTY: Ctrl-C on the stdin, which `script` forwards to the foreground
 * process group. A SIGTERM to the `script` WRAPPER leaves the deno inside it holding the port - measured here:
 * the second loombot then answered `net::ERR_CONNECTION_REFUSED` because nothing was listening on the address
 * the browser still had, and its own bind had failed.
 */
async function stopLoombot(child: Deno.ChildProcess): Promise<void> {
  try {
    const w = child.stdin.getWriter();
    await w.write(new TextEncoder().encode("\u0003"));
    w.releaseLock();
  } catch { /* gone */ }
  await child.status.catch(() => {});
  // THE LOG GOES WITH IT: `waitLine` scans what has arrived, and the first run's "Listening on" answered for
  // a second loombot that had not started yet - measured, and it read as a browser that could not connect.
  lines.length = 0;
  // AND THE PORT HAS TO BE THE NEW ONE'S, not the old one's ghost.
  for (let i = 0; i < 100; i++) {
    if (!(await open())) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("the port " + PORT + " never came free after the loombot stopped");
}

/** Is anything listening on the rig's port? */
async function open(): Promise<boolean> {
  try {
    const c = await Deno.connect({ hostname: "127.0.0.1", port: PORT });
    c.close();
    return true;
  } catch {
    return false;
  }
}

const CHIPS =
  `(() => [...document.querySelectorAll('#provprotocols [data-protocol]')].map((b) => b.textContent))()`;
const BLOCK = `(() => ({
  state: (document.getElementById("provcodexstate") || {}).textContent || "",
  stateHidden: !!(document.getElementById("provcodexstate") || {}).hidden,
  // THE LINE OF HOW (2026-11-06): the sentence under the state, and whether it is on screen at all - the two
  // halves of "it appears where it helps and nowhere else", read off the RENDERED page rather than the markup.
  hint: (document.getElementById("provcodexhint") || {}).textContent || "",
  hintHidden: !!(document.getElementById("provcodexhint") || {}).hidden,
  pressHidden: !!(document.getElementById("provcodexgo") || {}).hidden,
  press: document.getElementById("provcodexgo") ? document.getElementById("provcodexgo").textContent : "",
  baseUrlHidden: !!(document.getElementById("provurlrow") || {}).hidden,
  keysHidden: !!(document.getElementById("provkeys") || {}).hidden,
  blockHidden: !!(document.getElementById("provcodex") || {}).hidden,
  model: document.getElementById("provmodel") ? document.getElementById("provmodel").placeholder : "",
  path: location.pathname,
}))()`;

/**
 * WAIT FOR THE BLOCK TO SAY SOMETHING, and fail with what it said instead. A bare timeout turns every
 * failure into the same 20 seconds; the block's own words are the report (a 500 from the press, a page that
 * never sent the request, a state nobody expected).
 */
async function untilBlock(chrome: Chrome, needle: string, what: string) {
  try {
    return await until<Record<string, unknown>>(
      chrome,
      `(() => { const s = document.getElementById("provcodexstate").textContent;
        return s.indexOf(${JSON.stringify(needle)}) >= 0 ? ${BLOCK} : null; })()`,
      { what, timeoutMs: 20_000 },
    );
  } catch (e) {
    const now = await evaluate<Record<string, unknown>>(chrome, BLOCK);
    throw new Error(String(e) + " — the block says: " + JSON.stringify(now));
  }
}

/**
 * PRESS A BUTTON, AND PROVE IT IS THE THING AT ITS OWN CENTRE FIRST. A synthesized mouse press at a
 * coordinate lands on whatever is on top there, and this sheet scrolls - so a click that misses is silent
 * (the block simply never changes) and reads exactly like a broken control. `elementFromPoint` is the
 * hittability evidence and the failure is loud; the press itself is the element's own handler.
 */
async function pressButton(chrome: Chrome, id: string): Promise<Record<string, unknown>> {
  const hit = await evaluate<Record<string, unknown>>(
    chrome,
    `(() => { const el = document.getElementById(${JSON.stringify(id)});
      if (!el) return { ok: false, why: "no such element" };
      const r = el.getBoundingClientRect();
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const top = document.elementFromPoint(cx, cy);
      return { ok: !!top && (top === el || el.contains(top)),
        why: top ? (top.id || top.className || top.tagName) : "nothing at that point",
        rect: { x: Math.round(cx), y: Math.round(cy), w: Math.round(r.width), h: Math.round(r.height) } }; })()`,
  );
  if (!hit.ok) {
    throw new Error("#" + id + " is not the thing at its own centre: " + JSON.stringify(hit));
  }
  await evaluate(chrome, `document.getElementById(${JSON.stringify(id)}).click()`);
  return hit;
}

/**
 * **THE SHEET IS OPENED THE WAY A PHONE OPENS IT: the drawer, then the door** (as `settings_page_shots.ts` does
 * it, and for the same measured reason). Pairing lands on the session page, where the settings sheet is SHUT
 * and every element of the form exists with a 0x0 box - measured here, and it is the trap that made a working
 * press read as a broken one. THE DOOR IS AN IN-PAGE MOVE, not a navigation (`client/panel.js`
 * `settingsOpenNow`): `Page.navigate` to `/settings` answers `net::ERR_ABORTED` on this document, which cost
 * three runs before the door press explained it.
 */
async function openSheet(chrome: Chrome): Promise<void> {
  // **A READ DURING A NAVIGATION IS A NULL** (measured: `#settingspage` was null right after pairing, because
  // the panel replaces the address with /settings on its own when nothing is configured). So the first wait is
  // for A DOCUMENT THAT HAS THE SHEET IN IT, whichever address it settles on.
  await until(chrome, `!!document.getElementById("settingspage")`, {
    what: "a document with the settings sheet in it",
    timeoutMs: 30_000,
  });
  const open = `(() => { const v = document.getElementById("settingspage");
    return !!v && !v.hidden; })()`;
  if (await evaluate<boolean>(chrome, open)) return;
  await pressSelector(chrome, "#menu").catch(() => {});
  await evaluate(
    chrome,
    `(() => { const b = document.getElementById("provbtn"); if (b) b.click(); return !!b; })()`,
  );
  try {
    await until(chrome, open, { what: "the settings sheet", timeoutMs: 8_000 });
    return;
  } catch {
    // THE PAGE'S OWN OPENER, as the last resort: the sheet is a STATE of this document, and this is the
    // function the door calls.
    await evaluate(
      chrome,
      `(() => { if (typeof settingsOpenNow === "function") { settingsOpenNow(); return true; } return false; })()`,
    );
    await until(chrome, open, { what: "the settings sheet, opened by the page", timeoutMs: 8_000 });
  }
}

async function shoot(chrome: Chrome, name: string): Promise<string> {
  await evaluate(
    chrome,
    `(() => { const el = document.getElementById("provcodex");
    if (el) el.scrollIntoView({ block: "center" }); return true; })()`,
  );
  await new Promise((r) => setTimeout(r, 300));
  const path = EVIDENCE + "/" + name;
  await screenshot(chrome, path);
  return path;
}

await Deno.mkdir(WORK, { recursive: true });
await Deno.mkdir(HOME, { recursive: true });
await Deno.mkdir(CODEX, { recursive: true });
await Deno.mkdir(BIN, { recursive: true });
await Deno.mkdir(EVIDENCE, { recursive: true });
// **THE CHILD'S PATH HAS NO /usr/local/bin** (it is `BIN` plus the system directories), and that is what makes
// the LAST state reachable without a second loombot, a restart or a second pairing: deleting the fake `codex`
// leaves the machine with no `codex` anywhere, which is the state where the block says so and draws no press.
const REAL_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
// **AND `login status` IS ANSWERED BY THE REAL CLI**, by absolute path - so the four file-states are decided by
// Codex's own verdict on a fixture `auth.json`, which is the oracle this route actually ships. The fake only
// ever stands in for the LONG-RUNNING `codex login`, which must not open a browser flow in a rig.
const REAL_CODEX = await (async () => {
  for (const dir of (Deno.env.get("PATH") ?? "").split(":")) {
    if (!dir || dir === BIN) continue;
    const candidate = dir + "/codex";
    try {
      if ((await Deno.stat(candidate)).isFile) return candidate;
    } catch { /* not here */ }
  }
  throw new Error(
    "no real `codex` on this machine's PATH: the oracle would be a fake talking to itself",
  );
})();
// **AND IT HAS TO BE THE CLI ITSELF** (2026-12-20): a `codex` on PATH that is a WRAPPER around the CLI can run
// `--version` and still answer `login status` with an error of its own; the block faithfully draws that error,
// and the rig then timed out on "not signed in" as if the page were wrong. So the oracle is asked the question it
// is here to answer, on an empty CODEX_HOME, and must give the CLI's own "not logged in". Anything else is a
// machine without the oracle, said as such with exit 3 - which `deno task browser-rigs` reports as a
// precondition, not as a failed claim.
{
  const empty = await Deno.makeTempDir({ prefix: "codex-oracle-" });
  const probe = await new Deno.Command(REAL_CODEX, {
    args: ["login", "status"],
    env: { CODEX_HOME: empty },
    stdout: "piped",
    stderr: "piped",
  }).output().catch(() => null);
  await Deno.remove(empty, { recursive: true }).catch(() => {});
  const said = probe
    ? new TextDecoder().decode(probe.stdout) + new TextDecoder().decode(probe.stderr)
    : "";
  if (!/not logged in/i.test(said)) {
    console.error(
      "PRECONDITION: the codex on PATH (" + REAL_CODEX +
        ") does not answer `login status` as the Codex CLI " +
        "does (said " + JSON.stringify(said.trim().slice(0, 120)) +
        "); this rig needs the CLI itself as its oracle",
    );
    Deno.exit(3);
  }
}
const FAKE_CODEX = [
  "#!/bin/sh",
  'if [ "$1" = "login" ] && [ "$2" = "status" ]; then exec ' + REAL_CODEX + ' "$@"; fi',
  'if [ "$1" = "login" ]; then sleep 20; exit 0; fi',
  "exit 1",
  "",
].join("\n");
await Deno.writeTextFile(BIN + "/codex", FAKE_CODEX);
await Deno.chmod(BIN + "/codex", 0o755);

const report: Record<string, unknown> = {
  checkout: CHECKOUT,
  port: PORT,
  rig: RIG,
  viewport: PHONE,
};
const states: Record<string, unknown> = {};
let chrome: Chrome | undefined;
let loombot: Deno.ChildProcess | undefined;
try {
  loombot = startLoombot(BIN + ":" + REAL_PATH);
  await waitLine(/Listening on/, "the listening line");
  report.loombot = "pid " + loombot.pid;

  chrome = await launchChrome({
    profile: RIG + "/chrome",
    width: PHONE.width,
    height: PHONE.height,
  });
  await chrome.cdp.send("Page.enable", {});
  await chrome.cdp.send("Emulation.setDeviceMetricsOverride", {
    width: PHONE.width,
    height: PHONE.height,
    deviceScaleFactor: PHONE.deviceScaleFactor,
    mobile: true,
  });

  // ── THE DOOR, as every rig here passes it.
  await pair(chrome);
  // **THE DOOR, AND THEN THE SHEET** - pairing lands on the session page with the settings sheet SHUT, where
  // every element of the form exists and has a 0x0 box. Measured here: pressing a button on that page is a
  // click on nothing, and the block's state (which is drawn either way) reads exactly as if the press were
  // broken. `/settings` is the door the owner actually uses.
  await openSheet(chrome);
  const opened = await evaluate<Record<string, unknown>>(
    chrome,
    `(() => { const f = document.getElementById("provform");
      if (f && f.hidden) { const a = document.getElementById("provadd"); if (a && !a.hidden) a.click(); }
      const r = document.getElementById("provcodex").getBoundingClientRect();
      return { path: location.pathname, formOpen: !!(f && !f.hidden), blockBox: { w: Math.round(r.width) } }; })()`,
  );
  report.opened = opened;
  if (!opened.formOpen) {
    throw new Error("the form is closed on /settings: " + JSON.stringify(opened));
  }
  report.chips = await evaluate(chrome, CHIPS);
  say("the form offers " + JSON.stringify(report.chips));

  if (ONLY_READY) {
    // ── THE REAL SIGN-IN, IN THE FORM. One state, one picture: what the owner sees on his own machine.
    await evaluate(
      chrome,
      `document.querySelector('#provprotocols [data-protocol="chatgpt"]').click()`,
    );
    const real = await untilBlock(chrome, "signed in", "signed in (the real file)");
    states.ready = { ...real, shot: await shoot(chrome, "07-real-file.png") };
    say("the real file: " + JSON.stringify(real.state) + " | press drawn: " + !real.pressHidden);
    throw new Error("DONE");
  }

  // ── THE PROTOCOL PRESS: chatgpt, and the two credential fields go.
  await evaluate(
    chrome,
    `document.querySelector('#provprotocols [data-protocol="chatgpt"]').click()`,
  );
  await until(chrome, `!document.getElementById("provcodexstate").hidden`, {
    what: "the sign-in block's first answer",
    timeoutMs: 20_000,
  });

  // 1. ABSENT: this machine has no `~/.codex/auth.json` - the state the owner's own machine is in.
  const absent = await untilBlock(chrome, "not signed in", "not signed in");
  states.absent = { ...absent, shot: await shoot(chrome, "01-absent.png") };
  // **THE ONE THING THIS RIG EXISTS FOR NOW** (Xiaohu, 2026-11-06): a person who reads "not signed in" does not
  // necessarily know what pressing the button does, so ONE line under it says so - and it is on screen, because
  // `codex` is here and the press is drawn.
  expect(absent.hintHidden === false, "absent draws the line of how");
  expect(
    String(absent.hint).indexOf("opens a browser") >= 0,
    "and it says what pressing does: " + absent.hint,
  );
  expect(/\n/.test(String(absent.hint)) === false, "one line, not a paragraph");
  say("absent: " + JSON.stringify(absent.state) + " | press drawn: " + !absent.pressHidden);
  say("absent hint: " + JSON.stringify(absent.hint));

  // 2. SIGNING-IN: the press, and a real process behind it (the fake sleeps twenty seconds).
  const pressed = await pressButton(chrome, "provcodexgo");
  const signing = await untilBlock(chrome, "signing in", "signing in");
  states.signingIn = { ...signing, press: pressed, shot: await shoot(chrome, "02-signing-in.png") };
  // NO SECOND LINE WHILE A SIGN-IN RUNS: the state already says to finish in the browser.
  expect(signing.hintHidden === true, "signing-in has no line of how: " + signing.hint);
  say("signing-in: " + JSON.stringify(signing.state) + " | press drawn: " + !signing.pressHidden);

  // 3. READY: the file LANDS - written here where Codex CLI would write it - and the block notices by mtime.
  await Deno.writeTextFile(
    AUTH,
    authJson({ exp: Math.floor(Date.now() / 1000) + 3599, plan: "plus" }),
  );
  const ready = await untilBlock(chrome, "signed in", "signed in");
  states.ready = { ...ready, shot: await shoot(chrome, "03-ready.png") };
  expect(ready.hintHidden === true, "ready is an answer: no line under it, got " + ready.hint);
  say("ready: " + JSON.stringify(ready.state));

  // 4. EXPIRED: the same file, an access token past its `exp`. The chip is pressed again to re-read.
  await Deno.writeTextFile(
    AUTH,
    authJson({ exp: Math.floor(Date.now() / 1000) - 600, plan: "plus" }),
  );
  await evaluate(
    chrome,
    `document.querySelector('#provprotocols [data-protocol="chatgpt"]').click()`,
  );
  const expired = await untilBlock(chrome, "expired", "expired");
  states.expired = { ...expired, shot: await shoot(chrome, "04-expired.png") };
  expect(
    expired.hintHidden === true,
    "expired names its own press: no line of how, got " + expired.hint,
  );
  say("expired: " + JSON.stringify(expired.state) + " | press drawn: " + !expired.pressHidden);

  // 5. REFUSED: a file that is Codex's, and is an API key rather than a sign-in.
  await Deno.writeTextFile(
    AUTH,
    JSON.stringify({ auth_mode: "apikey", OPENAI_API_KEY: "sk-rig-not-a-real-key", tokens: null }),
  );
  await evaluate(
    chrome,
    `document.querySelector('#provprotocols [data-protocol="chatgpt"]').click()`,
  );
  const refused = await untilBlock(chrome, "holds an API key", "refused");
  states.refused = { ...refused, shot: await shoot(chrome, "05-refused.png") };
  expect(
    refused.hintHidden === true,
    "a refusal needs no gloss: no line of how, got " + refused.hint,
  );
  say("refused: " + JSON.stringify(refused.state));

  // ── 6. NO `codex` ON THE PATH: nothing is signed in, and nothing here could start a sign-in - so the block
  // says so in one sentence and draws NO press. `which()` is asked on every read, so deleting the one `codex`
  // the child can see IS the state; the daemon, the session, the sheet and the page stay exactly as they are.
  // (A restart was tried first and is the wrong instrument: a second loombot has a second device table and a
  // second session, and three runs went on re-pairing instead of on the block.)
  await Deno.remove(AUTH).catch(() => {});
  await Deno.remove(BIN + "/codex");
  await evaluate(
    chrome,
    `document.querySelector('#provprotocols [data-protocol="chatgpt"]').click()`,
  );
  const noCodex = await untilBlock(chrome, "PATH", "no codex on the path");
  states.noCodex = { ...noCodex, shot: await shoot(chrome, "06-no-codex.png") };
  // **AND WITH NO `codex` AT ALL THE LINE BECOMES THE COMMAND** - the one thing to do first, in the form that
  // does not have to guess the platform.
  expect(noCodex.hintHidden === false, "a machine with no codex gets a line of how");
  expect(
    String(noCodex.hint).indexOf("npm install -g @openai/codex") >= 0,
    "and the line is the install command: " + noCodex.hint,
  );
  say("no codex: " + JSON.stringify(noCodex.state) + " | press drawn: " + !noCodex.pressHidden);
  say("no codex hint: " + JSON.stringify(noCodex.hint));
} catch (e) {
  // `DONE` is `--only-ready` reaching its one picture. Anything else is a real failure and goes up.
  if (!(e instanceof Error) || e.message !== "DONE") {
    if (!(e instanceof Error) || !e.message.startsWith("EXPECTED ")) throw e;
    // A FALSE CLAIM IS A VERDICT, not a crash: said, and the exit code set, after the teardown below.
    console.error("FAILED: " + e.message);
    Deno.exitCode = 1;
  }
} finally {
  report.states = states;
  report.said = said;
  await Deno.writeTextFile(EVIDENCE + "/" + REPORT_NAME, JSON.stringify(report, null, 2) + "\n");
  try {
    await chrome?.removeProfile();
  } catch { /* the rig's own tree removes it */ }
  if (loombot) await stopLoombot(loombot);
}
console.log(JSON.stringify({ evidence: EVIDENCE, states: Object.keys(states) }, null, 2));
judged(expected);

/**
 * **PAIRING, ONCE PER loombot.** A browser session is minted by the daemon that answered, so a RESTARTED loombot
 * (the run with no `codex` on its PATH) asks for the six digits again - measured here: the second run's
 * `GET /apis/provider/codex` came back 401, `authedFetch` tried to renew, and the block sat on "checking the
 * sign-in…". The digits are printed on the pty when `/pairing` is requested, so this reads them off the
 * lines that arrived AFTER the request.
 */
async function pair(chrome: Chrome): Promise<void> {
  const from = lines.length;
  await navigate(chrome, `http://127.0.0.1:${PORT}/pairing`);
  const codeLine = await waitLine(/phone login: code \d{6}/, "the pairing code", 30_000, from);
  const code = codeLine.match(/code (\d{6})/)?.[1];
  if (!code) throw new Error("no six digits: " + codeLine);
  await until(
    chrome,
    `(() => { const g = document.getElementById("go"); if (!g) return false;
      const r = g.getBoundingClientRect(); return r.width > 0 && r.height > 0; })()`,
    { what: "the pairing box", timeoutMs: 20_000 },
  );
  await fillDigits(chrome, code);
  await pressSelector(chrome, "#go");
  await until(chrome, `!!document.getElementById("settingspage")`, {
    what: "the document after pairing",
    timeoutMs: 30_000,
  });
}

/** One expected fact, and the run stops on the first that is not so: a rig that reports a state nobody checked
 *  is a rig that agrees with whatever the page does. */
function expect(ok: boolean, why: string): void {
  expected++;
  if (!ok) throw new Error("EXPECTED " + why);
}

/** The pairing box, typed into the way the other rigs do it. */
async function fillDigits(chrome: Chrome, code: string): Promise<void> {
  await evaluate(
    chrome,
    `(() => { const el = document.getElementById("digits");
      if (!el) return false;
      const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")?.set;
      if (set) set.call(el, ${JSON.stringify(code)}); else el.value = ${JSON.stringify(code)};
      el.dispatchEvent(new Event("input", { bubbles: true }));
      return true; })()`,
  );
}
