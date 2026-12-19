#!/usr/bin/env -S deno run -A
// rig: edge — needs LOOM_HQ (the relay app's dev_stack.ts) and wrangler
/**
 * THE RELAY CLIENT'S ANSWERS ON A LOCAL EDGE, AND THE WINDOW AN ABSENT MACHINE IS GIVEN (cards
 * t20261022-032215-74eb and t20261025-022128-934f).
 *
 *   deno run -A test/browser-test/relay_redirect.ts [--port auto] [--keep]
 *
 * WHAT THIS PROVES, AND WHY IT IS SIX RUNS. Xiaohu's requirement was that the relay client must not sit at
 * `connecting...`: "it should redirect to the account page immediately" - for no permission, for an expired
 * credential, and (his correction) for "a credential accepted and the machine genuinely absent". Then, on
 * 2026-10-25, the other half arrived with the evidence: HIS OWN PAGE read `why=no-machine&device=0ee9507e...`,
 * said the machine was OFFLINE, and a refresh a moment later said ONLINE. The relay knows a machine by the socket
 * it holds, and he had restarted loombot seconds earlier - so the page had turned a moment into a fact, and the
 * redirect was the instrument of it.
 *
 * SO NOTHING NAVIGATES ON ITS OWN ANY MORE, and this file is written to the page that shipped instead:
 *
 *   1  no ticket at all                       -> STAYS: "no session", one press, why=no-credential
 *   2  a garbage ticket                       -> STAYS: the account's own refusal, one press, why=refused
 *   3  a valid ticket, machine stopped        -> STAYS ~5s (the answer, one re-read), then the relay's sentence and one
 *                                                press, why=no-machine - and it left on the FIRST answer until
 *                                                2026-10-25, which is the bug
 *   4  a valid ticket, machine connected      -> STAYS, says nothing, offers nothing (the healthy case)
 *   5  the window: connected, socket KILLED, socket BACK   -> NOTHING AT ALL. No sentence, no control, no
 *                                                navigation. This is the 2:25 reproduction.
 *   6  connected, socket KILLED and left dead -> the control for run 5: the sentence and the press DO arrive,
 *                                                and the page still has not moved; the press is what moves it.
 *
 * WHAT RUNS 5 AND 6 DO AND DO NOT PROVE. The device socket here is NOT a loombot: the handshake past the admission
 * does not complete, so a machine that comes back takes the page to `handshaking`, not `ready` (run 4's note says
 * the same). That is enough for what this file is about, because the fact the page acts on is the RELAY's - "is
 * there a device socket for this credential" - and it is the relay that answers it. The step from `handshaking`
 * to `ready` clears the window too, and that half is pinned by `tests/client_redirect_test.ts`
 * ("a machine that comes back inside the window produces NOTHING"), which can hand the page that status.
 *
 * WHERE IT RUNS: a LOCAL edge - `apps/loom-relay/tools/dev_stack.ts` in `--local` mode, one origin, the account
 * on a local D1 and the relay under workerd - so no run touches production and run 3 gets a real client lease
 * signed by the same key the relay verifies.
 *
 * THE PAGE IT MEASURES IS BUILT FROM THIS CHECKOUT. The stack builds the edge's client through loom-hq's `loom/`
 * mapping, so a checkout that is not the one the mapping names measures the WRONG BYTES - which is what the first
 * run of this file against a worktree did, silently, until the four old rows "passed". `LOOM_HQ` must name a
 * loom-hq whose `apps/loom-relay/deno.json` maps `loom/` at the tree you are changing.
 */
import { evaluate, launchChrome, navigate } from "./lib/cdp.ts";
import { judged } from "./lib/rig.ts";
import { admissionProtocols, admissionToken, deviceIdOfKey } from "../../relay/admission.ts";
import { signLease } from "../../relay/lease_issue.ts";
// THE ADDRESS IS DERIVED (`relayUrlFor`), never spelled here: a rig that builds `/d/<id>/device` by hand is a
// rig that dials a path the deployment 404s the day the mount moves.
import { relayUrlFor } from "../../relay/device_url.ts";

/**
 * THE PORT THIS RIG'S PRETEND SERVERS SERVE ON. Nothing listens on it: the socket below is a device's, dialled
 * by this file, and what it needs is that its admission token and the id in its path are derived from the SAME
 * `(key, port)` - which since 2026-11-10 is what a server's identity is.
 */
const DEVICE_PORT = 7788;

/**
 * THE WORDS THE PAGE OWES AFTER ITS ONE RETRY, AND THEY ARE THE PAGE'S (card t20261123-212727-7052): the relay's
 * `NO_DEVICE_CLOSE` sentence is a claim about the MACHINE, taken from one moment of its socket list, and it reads
 * as "your machine is not running" - which was false every time a 300ms blip cost a page its socket. Spelled here
 * rather than imported because this rig measures the DEPLOYED page's words, and importing them would make a page
 * that changed its sentence and a rig that followed it agree on nothing. MUTANT: the relay's sentence put back.
 *
 * AND NO `(why=no-machine)` ON IT (owner, 2026-11-24): a reason code is plumbing, so the glass carries the sentence
 * and the word lives in the account page's address. MUTANT: the parenthetical put back - runs 3 and 6 both say so.
 */
const UNREACHABLE = "could not reach the machine just now";

const LOOM_HQ = Deno.env.get("LOOM_HQ") ?? "";
if (LOOM_HQ === "") {
  throw new Error(
    "LOOM_HQ is unset - this rig measures a page built through loom-hq's `loom/` mapping, so name a" +
      " checkout of loom-hq whose apps/loom-relay/deno.json maps loom/ at the tree being changed",
  );
}
const RELAY_APP = LOOM_HQ + "/apps/loom-relay";

const devStack = await import(
  "file://" + RELAY_APP + "/tools/dev_stack.ts"
) as unknown as {
  startStack: (
    options: unknown,
    say: (line: string) => void,
  ) => Promise<{
    origin: string;
    stop: () => Promise<void>;
  }>;
  parseOptions: (argv: readonly string[]) => unknown;
  devLeaseKeyPath: () => string;
  DEV_LOGIN_PASSWORD: string;
};

const say = (line: string) => console.log("[stack] " + line);

/** One run's outcome, and the two things worth reading when it is wrong: where the tab is, and what it said. */
interface Run {
  readonly name: string;
  readonly differs: string;
  /** Where the tab ended up - the URL, whether it moved or not. */
  readonly landed: string;
  /** THE LINE THE PERSON WOULD READ (`#composermsg`), which is the surface every row below is about. */
  readonly said: string;
  /** The reason word on the door's own address, which is the evidence that survives a press. */
  readonly why: string;
  readonly ok: boolean;
}

const runs: Run[] = [];

/** A machine the account has bound, and (for runs 4 to 6) a socket on the relay for it. */
async function bindMachine(
  origin: string,
  cookie: string,
  name: string,
  deviceId: string,
): Promise<string> {
  const asked = await fetch(origin + "/apis/device/code", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name: name,
      deviceId: deviceId,
      // THE TWO CLAIMS A MACHINE MAKES (`apps/loom-account/src/capabilities.ts`): an account refuses to bind a
      // machine that cannot run the client the edge serves.
      protocol: 1,
      capabilities: ["chat.turn", "settings.provider"],
    }),
  });
  if (asked.status !== 200) throw new Error("device/code " + asked.status);
  const minted = await asked.json() as { user_code: string };
  const approved = await fetch(origin + "/account/device/approve", {
    method: "POST",
    redirect: "manual",
    headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
    body: "user_code=" + minted.user_code,
  });
  if (approved.status !== 303) {
    throw new Error("approve answered " + approved.status);
  }
  return deviceId;
}

/** THE CONNECT BUTTON, which is the only thing that mints a ticket: `POST /account/devices/<id>/use`. */
async function ticketFor(
  origin: string,
  cookie: string,
  deviceId: string,
): Promise<string> {
  const use = await fetch(origin + "/account/devices/" + deviceId + "/use", {
    method: "POST",
    redirect: "manual",
    headers: { cookie },
  });
  if (use.status !== 303) throw new Error("Connect answered " + use.status);
  const location = use.headers.get("location") ?? "";
  const ticket = new URL(location, origin).searchParams.get("ticket");
  if (ticket === null || ticket === "") {
    throw new Error("Connect minted no ticket: " + location);
  }
  return location.startsWith("http") ? location : origin + location;
}

/**
 * A device's socket on the relay, exactly as a loombot offers it: its admission token and its machine lease.
 *
 * THE HANDLE COMES BACK WITH THE ANSWER, and that is what runs 5 and 6 are made of: the window is a machine that
 * goes away, and the only way to make one go away is to close this socket. A rig that dropped the handle could
 * only ever test a machine that was never there.
 */
function dialDevice(
  origin: string,
  deviceId: string,
  protocols: readonly string[],
): Promise<{ socket: WebSocket; opened: boolean; why: string }> {
  const url = relayUrlFor(origin.replace(/^http/, "ws"), deviceId);
  return new Promise((resolve) => {
    const socket = new WebSocket(url, protocols.slice());
    socket.onopen = () => resolve({ socket: socket, opened: true, why: "" });
    socket.onerror = () => resolve({ socket: socket, opened: false, why: "error" });
    socket.onclose = (event) =>
      resolve({ socket: socket, opened: false, why: "close " + event.code });
  });
}

/** WHERE THE TAB IS, once it has stopped moving: a redirect is a SECOND document load, and a claim reloads once. */
async function settle(
  chrome: Awaited<ReturnType<typeof launchChrome>>,
): Promise<string> {
  let last = "";
  let stableFor = 0;
  for (let i = 0; i < 100; i++) {
    const href = await evaluate<string>(chrome, "location.href");
    if (href === last) {
      stableFor += 1;
      if (stableFor >= 5) return href;
    } else {
      last = href;
      stableFor = 0;
    }
    await new Promise((ok) => setTimeout(ok, 200));
  }
  return last;
}

/** Each run starts from nothing: no lease, no device pointer, no claim from the run before it. */
async function forget(
  chrome: Awaited<ReturnType<typeof launchChrome>>,
): Promise<void> {
  await evaluate(chrome, "sessionStorage.clear(); localStorage.clear(); 'ok'");
}

/**
 * THE PAGE'S OWN LINE AND ITS ONE CONTROL, read out of the DOM - `#composermsg` is the slot a phone actually shows
 * (`client/panel.js` `panelMsgDoor`), and the anchor in it is the press the platform handed the panel.
 */
interface OnPage {
  readonly landed: string;
  readonly said: string;
  readonly door: string;
  readonly peer: string;
  readonly announced: string;
}

async function readPage(
  chrome: Awaited<ReturnType<typeof launchChrome>>,
): Promise<OnPage> {
  const raw = await evaluate<string>(
    chrome,
    "JSON.stringify({landed: location.href, " +
      "said: (document.getElementById('composermsg') || {}).hidden === true ? '' : " +
      "((document.getElementById('composermsg') || {}).textContent || ''), " +
      "door: ((document.querySelector('#composermsg a') || {}).href) || '', " +
      "peer: (globalThis.__peer && globalThis.__peer.phase) || '', " +
      "announced: globalThis.__announced || ''})",
  );
  return JSON.parse(raw) as OnPage;
}

/** WAIT FOR THE PAGE TO SAY SOMETHING, and give up loudly: a sentence that never arrives is a run that failed. */
async function waitForSaid(
  chrome: Awaited<ReturnType<typeof launchChrome>>,
  ms: number,
): Promise<OnPage> {
  const until = Date.now() + ms;
  let seen = await readPage(chrome);
  while (Date.now() < until) {
    if (seen.said !== "" || seen.door !== "") return seen;
    await new Promise((ok) => setTimeout(ok, 250));
    seen = await readPage(chrome);
  }
  return seen;
}

async function main(): Promise<void> {
  const argv = Deno.args.length === 0 ? ["--local", "--port", "auto"] : Deno.args;
  const options = devStack.parseOptions(argv);
  const stack = await devStack.startStack(options, say);
  let chrome: Awaited<ReturnType<typeof launchChrome>> | null = null;
  try {
    // ---- the account a person would be signed in to, and two machines on it ------------------------------
    const signIn = await fetch(stack.origin + "/signin", {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "password=" + encodeURIComponent(devStack.DEV_LOGIN_PASSWORD),
    });
    if (signIn.status !== 303) throw new Error("sign-in answered " + signIn.status);
    const cookie = signIn.headers.getSetCookie().map((one) => one.split(";")[0])
      .join("; ");

    // A MACHINE'S ID IS THE HASH OF ITS OWN DEVICE KEY (`relay/admission.ts`), and the relay checks that the
    // token, the lease and the path all name the SAME id - so the id is derived here and handed to the account,
    // which is exactly what a real loombot does when it asks for six digits.
    const stoppedKey = crypto.getRandomValues(new Uint8Array(32));
    const healthyKey = crypto.getRandomValues(new Uint8Array(32));
    // TWO DEVICES, because the runs must differ in ONE thing: the same ticket path, the same page, and a device
    // socket on one of them and not the other.
    const stopped = await bindMachine(
      stack.origin,
      cookie,
      "the stopped one",
      await deviceIdOfKey(stoppedKey, DEVICE_PORT),
    );
    const healthy = await bindMachine(
      stack.origin,
      cookie,
      "the connected one",
      await deviceIdOfKey(healthyKey, DEVICE_PORT),
    );

    const signing = JSON.parse(await Deno.readTextFile(devStack.devLeaseKeyPath()));
    const token = await admissionToken(healthyKey, DEVICE_PORT);
    const lease = await signLease(signing, {
      account: "relayredirect",
      deviceId: healthy,
      exp: Date.now() + 3_600_000,
    });

    const tab = await launchChrome();
    chrome = tab;
    await navigate(tab, stack.origin + "/client/", { timeoutMs: 20_000 });

    const record = (
      name: string,
      differs: string,
      seen: OnPage,
      ok: boolean,
    ) => {
      const why = seen.door === "" ? "" : (new URL(seen.door).searchParams.get("why") ?? "");
      runs.push({ name, differs, landed: seen.landed, said: seen.said, why, ok });
      console.log(
        (ok ? "PASS  " : "FAIL  ") + name + "  (" + differs + ")\n        landed: " + seen.landed +
          (seen.said === "" ? "\n        said:   (nothing)" : "\n        said:   " + seen.said) +
          (seen.door === "" ? "\n        door:   (none)" : "\n        door:   " + seen.door) +
          "\n        probe:  peer=" + seen.peer + " announced=" + seen.announced,
      );
      return { why };
    };

    /** THE DOOR, as 2026-11-12 draws it: THIS STACK'S OWN ORIGIN, because the relay serves the page and the door is
     * the relay's front page - so a stack sends its own person to its own door. No query and no device: the servers
     * list reads neither, and the reason word is on the sentence beside the press. */
    const isDoor = (href: string): boolean => href === stack.origin + "/";

    /** THE ACCOUNT PAGE, which only the four 403s still reach (`refusalDoor`): the account's own origin, one path,
     * this machine and the arrival word. */
    const isAccountDoor = (href: string, why: string): boolean =>
      href.indexOf(stack.origin + "/account") === 0 &&
      new URL(href).searchParams.get("why") === why;

    /** THE PRESS, and the whole point of it: the address it drew is where it goes, on one press. */
    const pressDoor = async (): Promise<string> => {
      await evaluate(
        tab,
        "document.querySelector('#composermsg a').click(); 'pressed'",
      );
      return await settle(tab);
    };

    // ---- 1: a page with no credential at all ------------------------------------------------------------
    await forget(tab);
    await navigate(tab, stack.origin + "/client/", { timeoutMs: 20_000 });
    let seen = await waitForSaid(tab, 10_000);
    await record(
      "1 no ticket at all",
      "nothing to dial with",
      seen,
      seen.landed.indexOf(stack.origin + "/client") === 0 && /no session/i.test(seen.said) &&
        isDoor(seen.door),
    );

    // ---- 2: a ticket the account will refuse ------------------------------------------------------------
    await forget(tab);
    await navigate(tab, stack.origin + "/client/?ticket=not-a-ticket-at-all", {
      timeoutMs: 20_000,
    });
    seen = await waitForSaid(tab, 10_000);
    // THE ACCOUNT'S OWN WORDS ARE ON THE PAGE, and this is what says so: the claim refused the ticket, so the
    // sentence a person reads is the account's refusal of it - not a sentence this rig made up.
    await record(
      "2 a garbage ticket",
      "a ticket the account will refuse",
      seen,
      // EITHER DOOR IS AN HONEST ANSWER HERE and this rig does not have to decide which of the account's two answers
      // a dev stack gives a spent ticket: a 401 signs in AT THE DOOR (2026-11-12), the four 403s still go to the
      // account page, and both are named by the sentence above the press.
      seen.landed.indexOf(stack.origin + "/client") === 0 && /ticket/i.test(seen.said) &&
        (isDoor(seen.door) || isAccountDoor(seen.door, "refused")),
    );

    // ---- 3: a real lease, and no device socket: the window, then the relay's sentence -------------------
    await forget(tab);
    await navigate(tab, await ticketFor(stack.origin, cookie, stopped), { timeoutMs: 20_000 });
    await settle(tab);
    // NOTHING FOR THE FIRST MOMENTS: this is the card. The sentence is owed only after the window is spent,
    // so a page that says it here is a page that believed the first answer.
    const early = await readPage(tab);
    seen = await waitForSaid(tab, 15_000);
    await record(
      "3 a valid ticket, machine stopped",
      "a real lease, and no device socket",
      seen,
      early.said === "" && early.door === "" &&
        seen.landed.indexOf(stack.origin + "/client") === 0 &&
        seen.said.indexOf(UNREACHABLE) === 0 &&
        seen.said.indexOf("why=") === -1 &&
        isDoor(seen.door),
    );
    // AND THE PRESS IS WHAT MOVES IT: the address the door drew, once.
    const pressed = await pressDoor();
    await record(
      "3b the press on that door",
      "one press, no navigation before it",
      await readPage(tab),
      isDoor(pressed),
    );

    // ---- 4: a real lease, and a device socket on the id: the healthy case --------------------------------
    let socket = await dialDevice(stack.origin, healthy, admissionProtocols(token, lease));
    if (!socket.opened) {
      throw new Error("the relay refused run 4's device: " + socket.why);
    }
    console.log("[stack] run 4's device socket is open on " + healthy);
    await forget(tab);
    await navigate(tab, await ticketFor(stack.origin, cookie, healthy), { timeoutMs: 20_000 });
    await settle(tab);
    await new Promise((ok) => setTimeout(ok, 3000));
    seen = await readPage(tab);
    await record(
      "4 a valid ticket, machine connected",
      "a real lease, and a device socket on the id",
      seen,
      seen.landed.indexOf(stack.origin + "/client") === 0 && seen.said === "" && seen.door === "",
    );

    // ---- 5: THE WINDOW. The machine goes away for a moment and comes back: NOTHING happens ---------------
    //
    // THIS IS XIAOHU'S 2:25. The socket is closed the way a loombot's is when it restarts, the page redials and
    // meets "there is no machine here", and the socket is back before the window is spent - so there is no event
    // to report, and the page must report none: no sentence, no control, no navigation.
    const before = (await readPage(tab)).landed;
    socket.socket.close(1000);
    await new Promise((ok) => setTimeout(ok, 1000));
    socket = await dialDevice(stack.origin, healthy, admissionProtocols(token, lease));
    if (!socket.opened) {
      throw new Error("the relay refused the machine's return: " + socket.why);
    }
    console.log("[stack] run 5: the machine's socket came back " + healthy);
    // THE WHOLE WINDOW IS SAMPLED, not just its end: a sentence that appeared and was cleared is still a page
    // that said "your machine is gone" over a machine that was coming back.
    let spokeEarly = "";
    for (let i = 0; i < 24; i++) {
      const during = await readPage(tab);
      if (spokeEarly === "" && (during.said !== "" || during.door !== "")) {
        spokeEarly = during.said + " " + during.door;
      }
      await new Promise((ok) => setTimeout(ok, 250));
    }
    seen = await readPage(tab);
    await record(
      "5 the machine went away and came back",
      "the socket killed and restored inside the window",
      seen,
      spokeEarly === "" && seen.said === "" && seen.door === "" && seen.landed === before,
    );
    if (spokeEarly !== "") console.log("        SAID DURING THE WINDOW: " + spokeEarly);

    // ---- 6: THE CONTROL. The same, and the machine stays away: the sentence and the press DO arrive --------
    socket.socket.close(1000);
    console.log("[stack] run 6: the machine's socket is gone and stays gone");
    const staying = await readPage(tab);
    seen = await waitForSaid(tab, 20_000);
    await record(
      "6 the machine stayed away",
      "the socket killed and left dead (the control for run 5)",
      seen,
      seen.said.indexOf(UNREACHABLE) === 0 &&
        seen.said.indexOf("why=") === -1 && seen.landed === staying.landed &&
        isDoor(seen.door),
    );
  } finally {
    if (chrome !== null) {
      await chrome.stop();
      await chrome.removeProfile();
    }
    await stack.stop();
  }

  const failed = runs.filter((run) => !run.ok);
  console.log("");
  judged(runs.length);
  console.log((runs.length - failed.length) + " of " + runs.length + " landed where they should");
  if (failed.length > 0) Deno.exitCode = 1;
}

await main();
