/**
 * THE HAND-RUN RIG FOR THE ACCOUNT JOIN - not in the gate, like `loom-hq/apps/loom-relay/tools/dev_stack.ts`,
 * because it starts a real `wrangler dev` and waits for a port. The app it starts is the LIVE one,
 * `loom-hq/apps/loom-account`: the standalone `loombot-ai/account` checkout was this app's first home and is
 * superseded (it has no `clients.ts`, and its own README says nothing was ever deployed from it).
 *
 * WHAT IT PROVES that no unit test can: loombot's own client (`loombot/account.ts`) talking to the REAL account
 * service in workerd, over the shapes the service actually serves - the code it mints, the poll that answers
 * "not yet" until somebody approves, the session it issues, and the lease it signs. The lease is then checked
 * by the RELAY'S verifier, which also checks the device id, so this is the join between the two services.
 *
 *     deno run -A tools/account_e2e.ts [--account <path to the account repo>] [--origin <a running stack>]
 *            [--port N] [--persist <dir>] [--dev-password <value>] [--lease-public-key <base64url>]
 *            [--entitled 0] [--server-seconds N]
 *
 *     no --origin   the rig starts ITS OWN `wrangler dev` of the account app, on `--port` (a fresh one each
 *                   run, and it refuses to start on a port that already answers), against a FRESH persist
 *                   directory it makes and prints, and it stops the server at the end whatever happened. The
 *                   stack it starts is handed a THROWAWAY password of the rig's own (never a stored secret:
 *                   `--var` is in `ps` and in shell history), so an ordinary run needs no store at all.
 *     --origin URL  NOTHING IS STARTED and NO SCHEMA IS APPLIED: the rig is pointed at a stack somebody else
 *                   is running - a local one on a port you chose, or a deployment:
 *                       deno run -A tools/account_e2e.ts --origin https://loombot.ai --entitled 0
 *                   The value it presents is then the store's `DEV_LOGIN`, because a stack this rig did not
 *                   start has a value of its own and the store is the only place on this machine that knows
 *                   it. `--entitled 0` asks the development door not to write a subscription, which is what
 *                   leaves PRODUCTION's test account's own subscription exactly as it was.
 *
 * THE DOOR, AND WHY THIS RIG NAMES THE REFUSAL IT GOT. `POST /auth/dev` is the account service's own
 * development login (`apps/loom-account/src/dev.ts`) and the value of the `DEV_LOGIN` var IS its password,
 * presented as `authorization: Bearer <value>`. The rig reads that value out of `~/.loom.dev.vars` - loom's
 * one dev store, which serves TWO stacks and since 2026-10-19 labels every key with the one it serves - and
 * it PRINTS THE LABEL above the key, so a refusal names the stack the value came from instead of leaving a
 * 401 on the screen for somebody to read as "the gate works". That rule is `tools/operator_probe.ts`'s (in
 * `apps/loom-account/tools/`), copied in shape on purpose: two instruments that disagree about what a refusal
 * means are worse than one.
 *
 * THE LABEL IS READ AS THE STORE WRITES IT: the comment lines directly above the key, stopping at a bare
 * `#`, which is how that file separates one key's label from the block above it (without that stop the
 * FIRST key's label is the file's whole preamble). That is the one place this rig's reader is narrower than
 * the probe's; the five answers below are identical, and those are what the two instruments must agree about.
 *
 * FIVE ANSWERS, AND ONLY TWO OF THEM ARE ABOUT THE WHOLE DOOR:
 *
 *     200                    the deployment compares this value equal: this run is past the door
 *     405                    the path IS in the table and not for this METHOD (the router's own sentence)
 *     401 no_dev_password    the route is there and the request carried no Bearer pair
 *     401 bad_dev_password   the route is there, a Bearer arrived, and it is NOT this deployment's value -
 *                            which is not "the door is shut": it is "this value is another stack's"
 *     404 = the unknown-path body   the path is NOT REGISTERED: DEV_LOGIN is unset on that deployment
 *
 * TWO BUGS THIS RIG WAS, AND HOW EACH WAS READ (both fixed 2026-10-19, card `t20261019-082219-b7fa`):
 *
 *   - IT CALLED THE DOOR WITH A GET AND NO BEARER, and this door is POST with one, so it answered 405 and the
 *     rig could not run at all. THE METHOD IS IN THE WORKER'S OWN ROUTER, which is what makes a 405 a sentence
 *     rather than an accident: `src/dev.ts`'s banner says a GET must not mint anything, its `devRoutes()`
 *     registers one `{method: "POST"}`, and `src/index.ts` answers any other method on a registered path with
 *     `405 method_not_allowed`. So the old 405 WAS the router saying "this path exists and is not for that
 *     method", and it read as a closed door. This rig now asks the GET ON PURPOSE on every run, prints what
 *     it answers, and classifies it.
 *   - IT READ ITS OWN ARGUMENT AS `Deno.args[Deno.args.indexOf("--account") + 1] ?? "<default>"`: with no
 *     `--account` the `indexOf` is -1, so +1 reads ARGUMENT 0, and the `??` fallback only fires when there
 *     are no arguments at all - `deno run -A tools/account_e2e.ts --origin http://127.0.0.1:8800` made the
 *     account repo literally `--origin`. THE INDEX IS WHAT THE USAGE LINE SAYS: `[--account <path>]` takes
 *     the argument AFTER the flag, so `arg()` below (the probe's own reader, verbatim) and nothing more. And
 *     the whole DECISION BLOCK prints before anything uses it, so a wrong path - or a wrong port, or a value
 *     from the wrong stack - is visible before it is used rather than after it has answered.
 *
 * WHAT IT CANNOT PROVE, in the same voice as the probe:
 *   - NOTHING ABOUT THE DEPLOYED BYTES unless `--origin` names them. A local run measures the account app in
 *     THIS checkout, handed its own `SESSION_SECRET`, its own lease key and a throwaway password, so it is no
 *     evidence at all about loombot.ai's secret, its database or its lease key.
 *   - IT DOES NOT MEASURE THE DOOR'S SAFETY. It answers "does this deployment hold this value", which a
 *     stranger's key also answers, and it says nothing about who else holds one. A 401 here is a fact about
 *     the value, never about the door (see the probe and `~/.loom/library/loom-dev-vars-two-stacks/README.md`).
 *   - IT CHECKS A LEASE WITH THE RELAY'S VERIFIER **IMPORTED FROM THIS REPO**, not with a running relay: it
 *     proves the bytes the account signed verify under `relay/lease.ts` and name this device, and it says
 *     nothing about whether a deployed relay is up, admits this device, or serves this account. And when no
 *     public half of the deployment's lease key is available it SKIPS the check and says so rather than
 *     reporting a signature failure it cannot know anything about.
 *   - A RUN WITH `--entitled 0` NEVER EXERCISES THE SUBSCRIPTION WRITE (`src/dev.ts` skips it), and a run
 *     against an account with NO subscription cannot reach the lease at all: the renewal answers
 *     `not_entitled` and this rig fails there, saying so. Binding without a subscription is a different
 *     question with its own instrument, `apps/loom-account/tools/free_account_bind.ts`.
 *   - NOTHING HERE IS READ-ONLY. It writes a device row, a credential and a lease for the development door's
 *     ONE test account, on whatever stack `--origin` names - which account is a fact about a deployment, and it is
 *     in the private library entry `test-account`, not here. The credential, the relay
 *     section and the lease go under `--workdir` (a fresh temp dir, removed at the end), and `~/.loom` is
 *     never written - so no run of this creates `~/.loom/account.json` or `~/.loom/consent.json`.
 *
 * FOUR THINGS THIS RIG LEARNED THE HARD WAY, all of them found by running it rather than by reading:
 *   - the port is FRESH per run. A fixed port let a leftover workerd answer, silently, with an older
 *     SESSION_SECRET - and every request looked like a client bug. It now REFUSES to start on a port that
 *     already answers, and says whether the port was free again after the stop.
 *   - the service's own log is KEPT and printed, stderr included. Without it the only evidence was the
 *     client's side.
 *   - `verifyLease` takes FOUR arguments and wants the PUBLIC KEY AS BASE64: passing the keypair's own
 *     property name instead returns null from the guard, which reads exactly like a bad signature.
 *   - THE CREDENTIAL, THE RELAY SECTION AND THE LEASE ARE PER WORKDIR (2026-10-18): `writeAccount`,
 *     `readLease` and `renewLeaseOnFile` want a `scope` and refuse a caller that names none, and the relay
 *     section moved out of `~/.loom/config.json` into `<scope>/.loom/relay.json`. This rig names ONE
 *     directory for all three (`--workdir`), which is also what keeps it out of a person's `~/.loom`.
 */
import { b64urlDecode, b64urlEncode } from "../loombot/b64.ts";
import { deviceIdOfKey } from "../relay/admission.ts";
import { newLeaseKey } from "../relay/lease_issue.ts";
import { verifyLease } from "../relay/lease.ts";
import { relayPathOf, writeRelaySection } from "../loom/providers/config.ts";
import {
  DEFAULT_RELAY_ORIGIN,
  deviceFlow,
  readLease,
  renewLeaseOnFile,
  writeAccount,
} from "../loombot/account.ts";
import { relayUrlFor } from "../relay/device_url.ts";
import { DEFAULT_PORT } from "../loombot/ports.ts";

/** The account app this rig drives, and the default for `--account` when the flag is absent:
 * `LOOM_ACCOUNT_APP` names it, since the app is loom-hq's and is not in this repository. */
const DEFAULT_ACCOUNT_REPO = Deno.env.get("LOOM_ACCOUNT_APP") ?? "";
const WRANGLER = Deno.env.get("WRANGLER") ?? "wrangler";
// THE TREE STOP IS THE SHARED ONE (loom/devserver.ts): `wrangler dev` is a node supervisor + esbuild +
// workerd, and killing the workerd alone lets its parent start another on the same port — measured 2026-11-08.
import { portFree, stopDevServer } from "../loom/devserver.ts";
/** The local D1's name in that app's `wrangler.toml`, which `d1 execute` wants spelled out. */
const DB = "loom-account";
/** The development door (`apps/loom-account/src/dev.ts`), which is POST-only. */
const DOOR_PATH = "/auth/dev";
/** The var whose VALUE is that door's password, and the store key it is kept under. */
const KEY = "DEV_LOGIN";
/**
 * THE PASSWORD THIS RIG HANDS A STACK IT STARTS ITSELF: made up here, so no stored secret ever reaches a
 * command line. The store says the same thing in its own words - "never put one in a command's arguments" -
 * and a locally started stack needs nothing from it.
 */
const OWN_PASSWORD = "e2e-dev-password";
const DEVICE_KEY = b64urlEncode(new Uint8Array(32).fill(0x3c));

/** Every flag takes a value, read the way the usage line spells it: the argument AFTER the flag, or nothing. */
function arg(name: string): string | undefined {
  const at = Deno.args.indexOf(name);
  return at < 0 ? undefined : Deno.args[at + 1];
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** The store, and only under $HOME: it is outside every repo on purpose, so no checkout can commit it. */
function storePath(): string {
  const home = Deno.env.get("HOME");
  if (home === undefined || home.trim() === "") {
    throw new Error("no $HOME, so no ~/.loom.dev.vars to read");
  }
  return home + "/.loom.dev.vars";
}

interface Stored {
  readonly value: string;
  readonly label: string;
}

/**
 * THE KEY AND THE LABEL ABOVE IT, and the label is not decoration: it is the thing that was missing when a
 * local stack's value was read as production's. Comments sit on their own line, so this walks upwards.
 *
 * COPIED FROM `apps/loom-account/tools/operator_probe.ts`, verbatim, because the two instruments have to agree
 * about what a store line means - a second reader is a second answer.
 */
async function keyFromStore(key: string): Promise<Stored | null> {
  const lines = (await Deno.readTextFile(storePath())).split("\n");
  const at = lines.findIndex((line) => line.startsWith(key + "="));
  if (at < 0) return null;
  const label: string[] = [];
  for (let i = at - 1; i >= 0; i--) {
    // A BARE "#" IS THE STORE'S OWN PARAGRAPH BREAK, and this stops there: the file is one comment block
    // above its FIRST key, so walking to the top of it prints the file's preamble as that key's label.
    // The probe walks the whole way up; this is the ONE place the two readers differ, and it does not
    // change the five answers below - which is the thing that must not differ.
    if (!lines[i].startsWith("#") || /^#[ \t]*$/.test(lines[i])) break;
    label.unshift(lines[i].replace(/^#\s?/, ""));
  }
  return {
    value: lines[at].slice(key.length + 1).trim().replace(/^["']|["']$/g, ""),
    label: label.join(" ").trim(),
  };
}

// `portFree` is `loom/devserver.ts`'s: the port reading is the same gate for both rigs, and so is the tree
// stop that has to make it true again.
function indent(text: string, prefix: string): string {
  return text.split("\n").map((line) => prefix + line).join("\n");
}

/** One wrangler command, in the account repo, with both streams kept. */
async function run(args: readonly string[]): Promise<{ code: number; out: string }> {
  const p = await new Deno.Command(WRANGLER, {
    args: [...args],
    cwd: accountRepo,
    stdout: "piped",
    stderr: "piped",
  }).output();
  const text = new TextDecoder().decode(p.stdout) + new TextDecoder().decode(p.stderr);
  return { code: p.code, out: text.trim() };
}

/** A refusal this rig classified, as opposed to a crash: reported as a reading, not as a stack trace. */
class Refusal extends Error {}

/**
 * ASK THE DOOR, AND SAY WHICH FACT THE ANSWER IS. Two questions that READ AND WRITE NOTHING come first: a GET
 * on the door - which mints nothing, and that is WHY the door is POST-only, so a 405 here is the router's own
 * sentence about the method - and an unknown path, whose 404 body is what tells "this path is not registered"
 * apart from "this deployment is not there at all". Only then is the real question asked.
 *
 * It never prints the value or the cookie, only which key it used and where that value came from: `whereFrom`.
 */
async function askTheDoor(opts: {
  readonly origin: string;
  readonly password: string;
  readonly whereFrom: string;
  readonly entitled: boolean;
}): Promise<{ readonly ok: boolean; readonly cookie: string }> {
  const refuse = (): { ok: boolean; cookie: string } => ({ ok: false, cookie: "" });

  const method = await fetch(opts.origin + DOOR_PATH);
  const methodBody = (await method.text()).trim();
  console.log("  GET  " + DOOR_PATH + " -> " + method.status + " " + methodBody);
  if (method.status === 404) {
    console.log(
      "REFUSED, AND IT IS NOT ABOUT THE VALUE: " + DOOR_PATH + " is not registered on " +
        opts.origin +
        " - a path this service does not know, under every method - so DEV_LOGIN is UNSET on that " +
        "deployment. (An unknown path answers the same 404.)",
    );
    return refuse();
  }
  const unknown = await fetch(opts.origin + "/no/such/path");
  const unknownBody = (await unknown.text()).trim();

  const query = opts.entitled ? "" : "?entitled=0";
  const answer = await fetch(opts.origin + DOOR_PATH + query, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + opts.password },
  });
  const body = (await answer.text()).trim();
  const cookie = (answer.headers.get("set-cookie") ?? "").split(";")[0];
  console.log("  POST " + DOOR_PATH + query + " -> " + answer.status + " " + body);

  if (answer.status === 200) {
    console.log(
      "ACCEPTED: " + opts.origin + " compares the value equal - it came from " + opts.whereFrom +
        " - so this run is past the door, and the cookie it set is named " +
        (cookie === ""
          ? "(NOTHING: the door opened without a session!)"
          : cookie.split("=")[0] + "."),
    );
    return { ok: true, cookie };
  }
  if (answer.status === 405) {
    console.log(
      "REFUSED AT THE DOOR, BY METHOD: a 405 is the router saying THIS PATH IS IN THE TABLE AND NOT FOR " +
        "THIS METHOD - not a closed door, and not a bad value. The door is POST " + DOOR_PATH +
        ". Answer: " +
        body,
    );
    return refuse();
  }
  if (answer.status === 404 && body === unknownBody) {
    console.log(
      "REFUSED, AND IT IS NOT ABOUT THE VALUE: " + DOOR_PATH + " is not registered on " +
        opts.origin +
        " (it answers exactly what an unknown path answers), so DEV_LOGIN is UNSET on that deployment.",
    );
    return refuse();
  }
  if (answer.status === 401 && body.includes("bad_dev_password")) {
    console.log(
      'REFUSED: this deployment does not compare equal to the value sent. THAT IS NOT "THE DOOR WORKS" ' +
        "- it says this value is not this deployment's. It came from " + opts.whereFrom +
        " - read the stack named there before believing this refusal. Answer: " + body,
    );
    return refuse();
  }
  if (answer.status === 401 && body.includes("no_dev_password")) {
    console.log(
      "REFUSED, AND THAT IS A RIG BUG: the route is there and the request carried no Bearer pair - this " +
        "rig always sends one. Answer: " + body,
    );
    return refuse();
  }
  if (answer.status === 503) {
    console.log(
      "REFUSED: this deployment's DEV_LOGIN is set to nothing, so it has no development login - a state " +
        "the route table is supposed to make unreachable. Answer: " + body,
    );
    return refuse();
  }
  console.log("UNEXPECTED: HTTP " + answer.status + " " + body);
  return refuse();
}

/**
 * THE PUBLIC HALF OF THE KEY THE DEPLOYMENT SIGNS LEASES WITH, and where it came from - because a lease
 * checked against the WRONG public key reads exactly like a bad signature, which is the trap the header's
 * third bullet already names once.
 *
 *   - a stack this rig started: the pair it generated and handed that stack with `--var LEASE_PRIVATE_JWK`.
 *   - a stack it did not start: `--lease-public-key <base64url>`, else the `x` of the relay lease key file
 *     (`~/.loom/secrets/relay-lease.jwk`), which is production's pair on this machine.
 *   - NOT the store's `LEASE_PUBLIC_KEY`: that key is LABELLED LOCAL, and checking a deployment's lease
 *     against another stack's public key would report "the relay would refuse this lease" for a reason that
 *     is not true. When nothing is available the check is SKIPPED and said out loud.
 */
async function deploymentLeaseKey(): Promise<
  { readonly b64: string; readonly from: string } | null
> {
  if (generated !== null) {
    return {
      b64: generated.publicKeyB64,
      from: "the pair this rig generated and handed this stack",
    };
  }
  const typed = arg("--lease-public-key");
  if (typed !== undefined) return { b64: typed, from: "--lease-public-key" };
  const home = Deno.env.get("HOME");
  if (home === undefined || home === "") return null;
  const path = home + "/.loom/secrets/relay-lease.jwk";
  try {
    const jwk = JSON.parse(await Deno.readTextFile(path)) as { x?: unknown };
    if (typeof jwk.x !== "string" || jwk.x === "") return null;
    return { b64: jwk.x, from: path + " (its x)" };
  } catch {
    return null; // no file, or not a JWK: nothing to check against, which is said rather than guessed at.
  }
}

// ---------------------------------------------------------------------------------------------------------
// THE DECISION BLOCK. Everything below is decided HERE, printed as it is decided, and only then used - so a
// wrong path, a port somebody else holds, or a value from the wrong stack is visible before it is used.
// ---------------------------------------------------------------------------------------------------------
const accountRepo = arg("--account") ?? DEFAULT_ACCOUNT_REPO;
if (accountRepo === "") {
  throw new Error(
    "no account repo: pass --account <path> or set LOOM_ACCOUNT_APP - the account app is loom-hq's" +
      " apps/loom-account, which does not live in this repository",
  );
}
const remote = arg("--origin")?.replace(/\/+$/, "");
const port = Number(arg("--port") ?? String(8800 + Math.floor(Math.random() * 90)));
const ORIGIN = remote ?? "http://127.0.0.1:" + port;
const entitled = arg("--entitled") !== "0";
const serverSeconds = Number(arg("--server-seconds") ?? "300");
const typed = arg("--dev-password");

let held: Stored | null = null;
let storeTrouble = "";
try {
  held = await keyFromStore(KEY);
} catch (e) {
  storeTrouble = storePath() + " cannot be read: " + message(e);
}
const presented = typed ?? (remote === undefined ? OWN_PASSWORD : held?.value);
const whereFrom = typed !== undefined
  ? "the command line (--dev-password), NOT the store"
  : remote === undefined
  ? "this rig's own throwaway, handed to the stack it started with --var " + KEY
  : held === null
  ? "the store " + storePath() + ", which has no " + KEY + " line"
  : "the store " + storePath() + " under " + KEY + ', labelled "' +
    (held.label === "" ? "NO LABEL" : held.label) + '"';

if (presented === undefined) {
  console.log(
    storeTrouble === ""
      ? storePath() + " has no " + KEY +
        " line and no --dev-password was given: nothing to present at the door."
      : storeTrouble,
  );
  Deno.exit(2);
}

const workdir = await Deno.makeTempDir({ prefix: "account-e2e-" });
const persist = remote === undefined
  ? arg("--persist") ?? await Deno.makeTempDir({ prefix: "account-e2e-state-" })
  : "";

console.log("=== 0. what this run decided, before it uses any of it");
console.log(
  "  account repo: " + accountRepo +
    (arg("--account") === undefined
      ? "  (no --account: the usage line's default)"
      : "  (from --account)"),
);
console.log(
  "  stack:        " +
    (remote === undefined
      ? "LOCAL - this rig starts its own wrangler dev of the app above, and applies the schema first"
      : remote + " - running already: this run starts NOTHING and applies NO schema"),
);
console.log("  origin:       " + ORIGIN);
if (remote === undefined) {
  console.log(
    "  port:         " + port +
      "  (fresh each run; the rig refuses to start on a port that answers)",
  );
  console.log("  persist:      " + persist + "  (fresh, made by this run; removed at the end)");
}
console.log(
  "  workdir:      " + workdir +
    "  (credential, relay section and lease; ~/.loom is never written)",
);
console.log(
  "  door:         POST " + ORIGIN + DOOR_PATH + (entitled ? "" : "?entitled=0") +
    "   password from " +
    whereFrom,
);
console.log(
  "  subscription: " +
    (entitled
      ? "the door WILL write an active subscription for its one test account"
      : "NOT written (?entitled=0): the account's own subscription is left exactly as it is"),
);
console.log(
  "  store:        " +
    (storeTrouble === "" ? storePath() + " (read; the value is never printed)" : storeTrouble),
);
console.log(
  "  store label:  " + (held === null || held.label === "" ? "(nothing to name)" : held.label),
);

// ---------------------------------------------------------------------------------------------------------
// THE STACK, IF THIS RIG HAS TO START ONE.
// ---------------------------------------------------------------------------------------------------------
const serverLog: string[] = [];
let server: Deno.ChildProcess | null = null;
let drain: Promise<void> = Promise.resolve();
let generated: { jwk: JsonWebKey; publicKeyB64: string } | null = null;
let up = true;

if (remote === undefined) {
  console.log("=== 1. the schema, into the LOCAL d1");
  const schema = await run([
    "d1",
    "execute",
    DB,
    "--local",
    "--persist-to",
    persist,
    "--file=schema.sql",
  ]);
  console.log("  exit=" + schema.code);
  if (schema.code !== 0) {
    console.log(indent(schema.out, "  | "));
    console.log("THE RIG FAILED: the schema did not apply");
    Deno.exit(1);
  }

  console.log("=== 2. the account service, locally, on port " + port);
  if (!await portFree(port)) {
    console.log(
      "THE RIG FAILED: port " + port +
        " already answers, and a leftover workerd answering silently is the " +
        "trap this rig's own header names. Say --port <a free one>.",
    );
    Deno.exit(1);
  }
  console.log("  the port was free before the start");
  const bound = setTimeout(() => {
    console.log("  the server outlived its bound of " + serverSeconds + "s: killing it");
    try {
      server?.kill("SIGTERM");
    } catch { /* already gone */ }
  }, serverSeconds * 1000);
  Deno.unrefTimer(bound);

  generated = await newLeaseKey();
  server = new Deno.Command(WRANGLER, {
    args: [
      "dev",
      "--local",
      "--port",
      String(port),
      "--ip",
      "127.0.0.1",
      "--persist-to",
      persist,
      "--var",
      "SESSION_SECRET:e2e-secret",
      "--var",
      KEY + ":" + OWN_PASSWORD,
      "--var",
      "ACCOUNT_ORIGIN:" + ORIGIN,
      "--var",
      "LEASE_PRIVATE_JWK:" + JSON.stringify(generated.jwk),
    ],
    cwd: accountRepo,
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  // BOTH STREAMS ARE DRAINED, and the stderr half is not a detail: a piped stream nobody reads fills up and
  // the child blocks on its own log line, which looks exactly like a service that never came up.
  drain = (async () => {
    for (const stream of [server!.stdout, server!.stderr]) {
      for await (const chunk of stream) {
        for (const line of new TextDecoder().decode(chunk).split("\n")) {
          if (line.trim() !== "") serverLog.push(line.trim());
        }
      }
    }
  })();
  up = await (async () => {
    for (let i = 0; i < 90; i++) {
      try {
        if ((await fetch(ORIGIN + "/no/such/path")).status === 404) return true;
      } catch { /* not yet */ }
      await new Promise((r) => setTimeout(r, 1000));
    }
    return false;
  })();
}

let failed = true;
let said = "";
try {
  if (!up) throw new Error("no answer on " + ORIGIN + " within 90s");

  console.log(
    "=== 3. THE DOOR: POST " + ORIGIN + DOOR_PATH + (entitled ? "" : "?entitled=0") +
      ", password from " +
      whereFrom,
  );
  const door = await askTheDoor({ origin: ORIGIN, password: presented, whereFrom, entitled });
  if (!door.ok) {
    throw new Refusal(
      "the door refused this run, so nothing after it can work. The READING above is the result of this " +
        "run, and it names which refusal it was.",
    );
  }
  if (door.cookie === "") {
    throw new Error("the door answered 200 and set no cookie, so nothing can be approved");
  }
  console.log("  the door's session cookie is held; neither it nor the password is ever printed");

  console.log("=== 4. THE MACHINE LOGS IN: loombot's client asks, a person approves");
  const shown: string[] = [];
  const flow = deviceFlow({
    origin: ORIGIN,
    name: "e2e machine",
    deviceKey: DEVICE_KEY,
    // THIS RIG RUNS NO LOOMBOT, so the port is the one a server would serve on if it started: the identity
    // is `H(key, port)` and this rig writes a relay section and a lease for it (2026-11-10).
    port: DEFAULT_PORT,
    show: (line) => {
      shown.push(line);
      console.log(line);
    },
    sleep: () => new Promise((r) => setTimeout(r, 1000)),
  });
  let digits = "";
  for (let i = 0; i < 300 && digits === ""; i++) {
    const found = /type: (\d{6})/.exec(shown.join("\n"));
    if (found !== null) digits = found[1];
    else await new Promise((r) => setTimeout(r, 100));
  }
  if (digits === "") throw new Error("the client never showed six digits to approve");
  const approve = await fetch(ORIGIN + "/apis/device/approve", {
    method: "POST",
    headers: { "content-type": "application/json", cookie: door.cookie },
    body: JSON.stringify({ user_code: digits }),
  });
  const approved = (await approve.json()) as { account?: string; device_id?: string };
  console.log("  approve -> " + approve.status + " " + JSON.stringify(approved).slice(0, 110));
  const session = await flow;
  const id = await deviceIdOfKey(b64urlDecode(DEVICE_KEY), DEFAULT_PORT);
  if (session.deviceId !== id) {
    throw new Error("the id loombot claims is not the one the relay derives");
  }
  console.log("  the machine holds a session and claims id " + id);

  console.log("=== 5. THE RENEWAL, into THIS WORKDIR's own credential, relay section and lease");
  const deps = { scope: workdir, home: workdir, origin: ORIGIN };
  // THE ADDRESS IS DERIVED, NOT SPELLED (2026-11-11): this rig writes the same file a person's machine dials,
  // and it used to spell the OLD mount by hand - `/d/`, which is the path the deployment has not served since
  // 2026-11-16, and exactly the fault that stranded the owner's phone. A rig that plants a stale path is a rig
  // that reproduces the bug it is meant to test, so it goes through the one derivation like every writer.
  writeRelaySection(relayPathOf(workdir), {
    url: relayUrlFor(DEFAULT_RELAY_ORIGIN, id),
    deviceKey: DEVICE_KEY,
  });
  await writeAccount({
    origin: ORIGIN,
    deviceId: session.deviceId,
    session: session.session,
    ...(session.account === undefined ? {} : { account: session.account }),
  }, deps);
  const renewed = await renewLeaseOnFile(deps);
  console.log("  renewLeaseOnFile -> " + renewed);
  if (renewed !== "renewed") throw new Error("the renewal did not land: " + renewed);
  const lease = await readLease(deps);
  if (lease === null) throw new Error("no lease landed in this workdir's own file");
  console.log("  " + lease.slice(0, 96) + "…");

  console.log("=== 6. THE RELAY'S OWN VERIFIER, on a lease it never issued");
  const publicKey = await deploymentLeaseKey();
  if (publicKey === null) {
    console.log(
      "  NOT CHECKED: no public half of this stack's lease key was available (say --lease-public-key, or " +
        "leave the pair at ~/.loom/secrets/relay-lease.jwk). The lease above is UNVERIFIED - see WHAT IT " +
        "CANNOT PROVE.",
    );
  } else {
    console.log("  checking against " + publicKey.from);
    const verified = await verifyLease(publicKey.b64, lease, id, Date.now());
    console.log("  verifyLease -> " + JSON.stringify(verified));
    if (verified === null) throw new Error("the relay would refuse this lease");
    if (verified.deviceId !== id) {
      throw new Error("the lease names a device the relay would not recognise");
    }
    if (approved.account === undefined) {
      console.log("  the approval named no account, so the lease's account is not compared");
    } else if (verified.account !== approved.account) {
      throw new Error("the lease names " + verified.account + ", not " + approved.account);
    } else {
      console.log("  and it names the machine and the account that approved it");
    }
  }
  console.log("=== account e2e done ===");
  failed = false;
} catch (e) {
  said = e instanceof Refusal ? "REFUSED: " + e.message : "THE RIG FAILED: " + message(e);
} finally {
  console.log("=== the service's own last words");
  if (serverLog.length === 0) console.log("  | (nothing: this run started no server)");
  for (const line of serverLog.slice(-14)) console.log("  | " + line);
  if (server !== null) {
    // AS A TREE, AND THE PORT IS THE VERDICT — `loom/devserver.ts` says why one pid is not enough
    // (`wrangler dev`'s node supervisor respawns the workerd that binds) and why "SIGTERM was sent" is not
    // an answer. `pkill -P` was this file's own version of the walk and it reached the supervisor's
    // CHILDREN only, so a respawned workerd was never in the set.
    const stopped = await stopDevServer({ pid: server.pid, port, marker: persist });
    await drain.catch(() => {});
    for (const pid of stopped.killed) console.log("  stopped pid " + pid + " (with its tree)");
    console.log(
      "  port " + port + " is free again: " +
        (stopped.portFree === true ? "yes" : "NO - something is still listening on it"),
    );
  }
  await Deno.remove(workdir, { recursive: true }).catch(() => {});
  if (persist !== "") await Deno.remove(persist, { recursive: true }).catch(() => {});
  if (said !== "") console.log(said);
  if (failed) Deno.exit(1);
}
