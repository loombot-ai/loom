#!/usr/bin/env -S deno run -A
/**
 * FOUR RUNS, ONE STATE EACH, ON A LOCAL EDGE (card t20261022-032215-74eb).
 *
 *   deno run -A test/browser-test/relay_redirect.ts [--port auto] [--keep]
 *
 * WHAT THIS PROVES, AND WHY THE FOUR ARE FOUR. Xiaohu's requirement: the relay client "must not sit at
 * `connecting...`. It should redirect to the account page immediately" - for no permission, for an expired
 * credential, AND (his correction of the design) for "a credential accepted and the machine genuinely absent".
 * The acceptance test is four runs that differ in EXACTLY ONE THING each, because a control that differs in two
 * wasted three hypotheses on a neighbouring bug on the night this card was written:
 *
 *   1  no ticket at all                       -> the account, `why=no-credential`
 *   2  a garbage ticket                       -> the account, `why=refused`
 *   3  a valid ticket, machine stopped        -> the account, `why=no-machine`
 *   4  a valid ticket, machine CONNECTED      -> NOT the account: the page stays, which is the healthy case
 *
 * WHERE IT RUNS: a LOCAL edge - `apps/loom-relay/tools/dev_stack.ts` in `--local` mode, one origin, the account
 * on a local D1 and the relay under workerd - so runs 1 to 3 reach an account and a relay without touching
 * production, and run 3 gets a real client lease signed by the same key the relay verifies.
 *
 * WHAT RUN 4 IS AND IS NOT. The one thing that differs from run 3 is a DEVICE SOCKET on the run's own device id:
 * a real WebSocket to `/d/<id>/device` carrying a real admission token and a real machine lease, exactly as
 * `apps/loom-relay/tests/dev_stack_test.ts` step 5 dials one. It is NOT a loomd, so the handshake past the
 * admission does not complete and the page sits in `handshaking` rather than `ready`. That is enough for what
 * this file is about - the page does not LEAVE - and it is stated rather than glossed: the full tunnel is
 * proved by that step, not here.
 */
import { evaluate, launchChrome, navigate } from "./cdp.ts";
import { admissionProtocols, admissionToken, deviceIdOfKey } from "../../relay/admission.ts";
import { signLease } from "../../relay/lease_issue.ts";

const LOOM_HQ = Deno.env.get("LOOM_HQ") ??
  "/Users/xxie/Workspace/loombot-ai/loom-hq";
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

/** The four runs' outcomes, in order, as this script reports them. */
interface Run {
  readonly name: string;
  readonly differs: string;
  readonly landed: string;
  /**
   * THE REASON THE ADDRESS CARRIES (`?why=...`), which is the evidence that SURVIVES the redirect. The page's own
   * `globalThis.__leave` does not: it is written in the document that navigates away, so reading it afterwards
   * always answers null - measured here, and the reason this field is not that one.
   */
  readonly why: string;
  readonly ok: boolean;
}

const runs: Run[] = [];

/** A machine the account has bound, and (for run 4) a socket on the relay for it. */
async function bindMachine(
  origin: string,
  cookie: string,
  name: string,
  deviceId: string,
): Promise<string> {
  const asked = await fetch(origin + "/device/code", {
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

/** A device's socket on the relay, exactly as a loomd offers it: its admission token and its machine lease. */
function dialDevice(
  origin: string,
  deviceId: string,
  protocols: readonly string[],
): Promise<{ opened: boolean; why: string }> {
  const url = origin.replace(/^http/, "ws") + "/d/" + deviceId + "/device";
  return new Promise((resolve) => {
    const ws = new WebSocket(url, protocols.slice());
    ws.onopen = () => resolve({ opened: true, why: "" });
    ws.onerror = () => resolve({ opened: false, why: "error" });
    ws.onclose = (event) => resolve({ opened: false, why: "close " + event.code });
  });
}

/** WHERE THE TAB IS, once it has stopped moving: a redirect is a SECOND document load. */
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
    // which is exactly what a real loomd does when it asks for six digits.
    const stoppedKey = crypto.getRandomValues(new Uint8Array(32));
    const healthyKey = crypto.getRandomValues(new Uint8Array(32));
    // TWO DEVICES, because runs 3 and 4 must differ in ONE thing: the same ticket path, the same page, and a
    // device socket on one of them and not the other.
    const stopped = await bindMachine(
      stack.origin,
      cookie,
      "the stopped one",
      await deviceIdOfKey(stoppedKey),
    );
    const healthy = await bindMachine(
      stack.origin,
      cookie,
      "the connected one",
      await deviceIdOfKey(healthyKey),
    );
    const stoppedTicket = await ticketFor(stack.origin, cookie, stopped);
    const healthyTicket = await ticketFor(stack.origin, cookie, healthy);

    // RUN 4's one difference: a real device socket, dialled the way a loomd dials it.
    const signing = JSON.parse(await Deno.readTextFile(devStack.devLeaseKeyPath()));
    const token = await admissionToken(healthyKey);
    const lease = await signLease(signing, {
      account: "relayredirect",
      deviceId: healthy,
      exp: Date.now() + 3_600_000,
    });
    const socket = await dialDevice(
      stack.origin,
      healthy,
      admissionProtocols(token, lease),
    );
    if (!socket.opened) {
      throw new Error("the relay refused run 4's device: " + socket.why);
    }
    console.log("[stack] run 4's device socket is open on " + healthy);

    const tab = await launchChrome();
    chrome = tab;
    await navigate(tab, stack.origin + "/client/", { timeoutMs: 20_000 });

    const check = async (
      name: string,
      differs: string,
      url: string,
      expect: "account" | "not-account",
    ) => {
      await forget(tab);
      await navigate(tab, url, { timeoutMs: 20_000 });
      const landed = await settle(tab);
      const why = new URL(landed).searchParams.get("why") ?? "";
      // THE PAGE'S OWN RECORD OF WHAT IT GOT TO (`__dial`, `__peer`, `__sr`): a run that lands in the wrong
      // place has to say WHICH half was wrong, or the only evidence is a URL that looks fine.
      const probe = await evaluate<string>(
        tab,
        "JSON.stringify({peer: globalThis.__peer ?? null, dial: globalThis.__dial ?? null, " +
          "claim: (globalThis.__sr && globalThis.__sr.claim) ?? null, " +
          "announced: globalThis.__announced ?? null})",
      );
      console.log("        probe: " + probe);
      const onAccount = landed.indexOf(stack.origin + "/account") === 0;
      const ok = expect === "account" ? onAccount : !onAccount;
      runs.push({ name: name, differs: differs, landed: landed, why: why, ok: ok });
      console.log(
        (ok ? "PASS  " : "FAIL  ") + name + "  (" + differs + ")\n        landed: " + landed +
          (why === "" ? "" : "\n        said:   why=" + why),
      );
    };

    await check(
      "1 no ticket at all",
      "nothing to dial with",
      stack.origin + "/client/",
      "account",
    );
    await check(
      "2 a garbage ticket",
      "a ticket the account will refuse",
      stack.origin + "/client/?ticket=not-a-ticket-at-all",
      "account",
    );
    await check(
      "3 a valid ticket, machine stopped",
      "a real lease, and no device socket",
      stoppedTicket,
      "account",
    );
    await check(
      "4 a valid ticket, machine connected",
      "a real lease, and a device socket on the id",
      healthyTicket,
      "not-account",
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
  console.log((runs.length - failed.length) + " of " + runs.length + " landed where they should");
  if (failed.length > 0) Deno.exitCode = 1;
}

await main();
