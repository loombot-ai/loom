/**
 * THE HAND-RUN RIG FOR THE ACCOUNT JOIN - not in the gate, like `loom-hq/apps/loom-relay/tools/dev_stack.ts`, because it starts
 * a real `wrangler dev` and waits for a port. The app it starts is the LIVE one, `loom-hq/apps/loom-account`:
 * the standalone `loombot-ai/account` checkout was this app's first home and is superseded (it has no
 * `clients.ts`, and its own README says nothing was ever deployed from it).
 *
 * WHAT IT PROVES that no unit test can: loomd's own client (`loomd/account.ts`) talking to the REAL account
 * service in workerd, over the shapes the service actually serves - the code it mints, the poll that answers
 * "not yet" until somebody approves, the session it issues, and the lease it signs. The lease is then checked
 * by the RELAY'S verifier, which also checks the device id, so this is the join between the two services.
 *
 *     deno run -A tools/account_e2e.ts [--account <path to the account repo>]
 *
 * THREE THINGS THIS RIG LEARNED THE HARD WAY, all of them found by running it rather than by reading:
 *   - the port is RANDOM per run. A fixed port let a leftover workerd answer, silently, with an older
 *     SESSION_SECRET - and every request looked like a client bug.
 *   - the service's own log is KEPT and printed. Without it the only evidence was the client's side.
 *   - `verifyLease` takes FOUR arguments and wants the PUBLIC KEY AS BASE64: passing the keypair's own
 *     property name instead returns null from the guard, which reads exactly like a bad signature.
 */
import { b64urlDecode, b64urlEncode } from "../loomd/b64.ts";
import { deviceIdOfKey } from "../relay/admission.ts";
import { newLeaseKey } from "../relay/lease_issue.ts";
import { verifyLease } from "../relay/lease.ts";
import { writeConfig } from "../loom/providers/config.ts";
import { deviceFlow, readLease, renewLeaseOnFile, writeAccount } from "../loomd/account.ts";

const HOME = await Deno.makeTempDir({ prefix: "account-e2e-" });
const PORT = 8800 + Math.floor(Math.random() * 90);
const ORIGIN = "http://127.0.0.1:" + PORT;
const accountRepo = Deno.args[Deno.args.indexOf("--account") + 1] ??
  "/Users/xxie/Workspace/loombot-ai/loom-hq/apps/loom-account";
const wrangler = Deno.env.get("WRANGLER") ?? "/Users/xxie/.npm-global/bin/wrangler";
const DEVICE_KEY = b64urlEncode(new Uint8Array(32).fill(0x3c));

function run(args: readonly string[]): Promise<{ code: number; out: string }> {
  return (async () => {
    const p = await new Deno.Command(wrangler, {
      args: [...args],
      cwd: accountRepo,
      stdout: "piped",
      stderr: "piped",
    })
      .output();
    const text = new TextDecoder().decode(p.stdout) + new TextDecoder().decode(p.stderr);
    return { code: p.code, out: text.trim() };
  })();
}

console.log("=== 1. the schema, into the LOCAL d1");
const schema = await run(["d1", "execute", "loom-account", "--local", "--file=schema.sql"]);
console.log("  exit=" + schema.code);
if (schema.code !== 0) throw new Error("the schema did not apply");

const key = await newLeaseKey();
console.log("=== 2. the account service, locally, on a FRESH port (" + PORT + ")");
const serverLog: string[] = [];
const server = new Deno.Command(wrangler, {
  args: [
    "dev",
    "--port",
    String(PORT),
    "--ip",
    "127.0.0.1",
    "--var",
    "SESSION_SECRET:e2e-secret",
    "--var",
    "DEV_LOGIN:1",
    "--var",
    "ACCOUNT_ORIGIN:" + ORIGIN,
    "--var",
    "LEASE_PRIVATE_JWK:" + JSON.stringify(key.jwk),
  ],
  cwd: accountRepo,
  stdout: "piped",
  stderr: "piped",
}).spawn();
const drain = (async () => {
  for await (const chunk of server.stdout) {
    for (const line of new TextDecoder().decode(chunk).split("\n")) {
      if (line.trim() !== "") serverLog.push(line.trim());
    }
  }
})();
const up = await (async () => {
  for (let i = 0; i < 90; i++) {
    try {
      if ((await fetch(ORIGIN + "/no/such/path")).status === 404) return true;
    } catch { /* not yet */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
})();
let failed = true;
try {
  if (!up) throw new Error("no answer on " + ORIGIN + " within 90s");
  console.log("=== 3. a test account, through the DEV gate only");
  const login = await fetch(ORIGIN + "/auth/dev?as=e2e");
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
  console.log("  /auth/dev -> " + login.status + ", cookie named " + cookie.split("=")[0]);
  if (cookie === "") throw new Error("no account session, so nothing can be approved");
  console.log("=== 4. THE MACHINE LOGS IN: loomd's client asks, a person approves");
  const shown: string[] = [];
  const flow = deviceFlow({
    origin: ORIGIN,
    name: "e2e machine",
    deviceKey: DEVICE_KEY,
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
  const approve = await fetch(ORIGIN + "/device/approve", {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ user_code: digits }),
  });
  const approved = (await approve.json()) as { account?: string; device_id?: string };
  console.log("  approve -> " + approve.status + " " + JSON.stringify(approved).slice(0, 110));
  const session = await flow;
  const id = await deviceIdOfKey(b64urlDecode(DEVICE_KEY));
  if (session.deviceId !== id) {
    throw new Error("the id loomd claims is not the one the relay derives");
  }
  console.log("  the machine holds a session and claims id " + id);
  console.log("=== 5. THE RENEWAL, into THIS STACK'S own lease file");
  writeConfig({
    providers: {},
    relay: { url: "wss://relay.loombot.ai/d/" + id + "/device", deviceKey: DEVICE_KEY },
  }, { home: HOME });
  await writeAccount({ origin: ORIGIN, deviceId: session.deviceId, session: session.session }, {
    home: HOME,
    origin: ORIGIN,
  });
  console.log("  renewLeaseOnFile -> " + (await renewLeaseOnFile({ home: HOME, origin: ORIGIN })));
  const lease = await readLease({ home: HOME, origin: ORIGIN });
  if (lease === null) throw new Error("no lease landed in this stack's own file");
  console.log("  " + lease.slice(0, 96) + "…");
  console.log("=== 6. THE RELAY'S OWN VERIFIER, on a lease it never issued");
  const verified = await verifyLease(key.publicKeyB64, lease, id, Date.now());
  console.log("  verifyLease -> " + JSON.stringify(verified));
  if (verified === null) throw new Error("the relay would refuse this lease");
  if (verified.deviceId !== id) {
    throw new Error("the lease names a device the relay would not recognise");
  }
  if (verified.account !== approved.account) {
    throw new Error("the lease names " + verified.account + ", not " + approved.account);
  }
  console.log("  and it names the machine and the account that approved it");
  console.log("=== account e2e done ===");
  failed = false;
} finally {
  console.log("=== the service's own last words");
  for (const line of serverLog.slice(-14)) console.log("  | " + line);
  try {
    new Deno.Command("pkill", { args: ["-P", String(server.pid)] }).outputSync();
  } catch { /* nothing to kill */ }
  server.kill("SIGTERM");
  await drain.catch(() => {});
  await Deno.remove(HOME, { recursive: true }).catch(() => {});
  if (failed) Deno.exit(1);
}
