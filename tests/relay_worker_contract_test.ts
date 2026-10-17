/**
 * THE SOURCE-LEVEL CONTRACT FOR THE FOUR PROPERTIES AND THE ORDER OF ADMISSION, AND THE PROOF THAT IT BITES.
 *
 * The failure this file exists for is named in the brief and it is the reason a source check is worth having
 * at all: HIBERNATION SILENTLY OFF. A relay that used the plain `accept()` relays every message correctly,
 * passes every behavioural test, and bills for an idle connection around the clock. Nobody reads that off a
 * diff, so the rule is written once in `relay/worker/contract.ts` and asserted here - and the second test
 * feeds that same checker BROKEN COPIES of the real files, so a rule that had quietly stopped matching is a
 * failure rather than a green run nobody can violate.
 *
 * THE NUMBERS ARE PRINTED, NOT INFERRED, as the page-script gate's own test prints them: a green run says how
 * many files, rules and checks it measured.
 */
import { assert, assertEquals } from "@std/assert";
import {
  checkRelayWorker,
  formatFindings,
  formatReport,
  ruleReasons,
} from "../relay/worker/contract.ts";
import worker from "../relay/worker/index.ts";
import { signLease } from "../relay/lease_issue.ts";
import { CLIENT_SOCKET_PATH } from "../relay/worker/routing.ts";
import { FakeNamespace, handshake, holderOf } from "./fixtures/relay_worker_fakes.ts";

const OBJECT = await Deno.readTextFile(new URL("../relay/worker/object.ts", import.meta.url));
const INDEX = await Deno.readTextFile(new URL("../relay/worker/index.ts", import.meta.url));
const ADMISSION = await Deno.readTextFile(new URL("../relay/admission.ts", import.meta.url));
const PAGE = await Deno.readTextFile(new URL("../relay/peer_page.ts", import.meta.url));
const LEASE = await Deno.readTextFile(new URL("../relay/lease.ts", import.meta.url));
const TOML = await Deno.readTextFile(new URL("../relay/worker/wrangler.toml", import.meta.url));
// THE PHONE'S OWN PAGE, which the Worker serves: the file the rule about it reads.
const PHONE_MAIN = await Deno.readTextFile(new URL("../relay/peer/main.ts", import.meta.url));

// THE FIXTURES THE MEASURED ARM AT THE END OF THIS FILE NEEDS: one key holder to admit, one stranger to
// refuse, and a lease this key signed for the holder's device - the same shapes `tests/relay_worker_test.ts`
// drives, cut down to the doors the rule names.
const HOST = "relay.loombot.ai";
const LEASE_JWK = JSON.parse(
  '{"kty":"OKP","crv":"Ed25519","d":"IdV4j1GAjNK4tRKBEjkidD6L2W2rGkwSa1-TFRgYW10","x":"O94iMfeTCyPdP5tT7dsvVYUIbUCH8t9B4TxPJG-00lY","key_ops":["sign"],"ext":true}',
) as JsonWebKey;
const LEASE_PUBLIC_KEY = "O94iMfeTCyPdP5tT7dsvVYUIbUCH8t9B4TxPJG-00lY";
const HOLDER = await holderOf(7);
const STRANGER = await holderOf(8);
const DEVICE_URL = "https://" + HOST + "/d/" + HOLDER.id + "/device";
const TUNNEL_URL = "https://" + HOST + "/d/" + HOLDER.id + "/panel";
const DEVICE_LEASE = await signLease(LEASE_JWK, {
  account: "contract",
  deviceId: HOLDER.id,
  exp: Date.now() + 86_400_000,
});

Deno.test("the relay worker: the four properties and the admission order a reviewer cannot hold in their head", async () => {
  const report = await checkRelayWorker();
  console.log(formatReport(report));
  for (const rule of ruleReasons()) console.log("  " + rule.id + ": " + rule.why);
  assert(report.findings.length === 0, "\n" + formatFindings(report.findings));
  // A CHECK THAT MEASURED NOTHING ALSO PASSES: every rule must have run, over every file.
  assertEquals(report.checks, report.rules.length);
  assert(report.files.includes("object.ts") && report.files.includes("wrangler.toml"));
});

Deno.test("the relay worker: the contract bites - each broken copy is reported, by the rule that owns it", async () => {
  const cases: { rule: string; also: Record<string, string>; what: string }[] = [
    {
      rule: "hibernation",
      what: "the plain accept() this whole file is about",
      also: { "object.ts": OBJECT.replace("acceptWebSocket(", "accept(") },
    },
    {
      rule: "no-routing-table",
      what: "a routing table in storage",
      also: { "object.ts": OBJECT + "\nconst table = this.host.storage;\n" },
    },
    {
      rule: "compat-date",
      what: "a compatibility date from before the runtime answers Close frames",
      also: {
        "wrangler.toml": TOML.replace(
          'compatibility_date = "2026-04-07"',
          'compatibility_date = "2026-03-01"',
        ),
      },
    },
    {
      rule: "auto-response",
      what: "the heartbeat left to wake the object",
      also: {
        "object.ts": OBJECT.replace(".setWebSocketAutoResponse(", ".registerSomethingElse("),
      },
    },
    {
      rule: "relative-imports",
      what: "a bare specifier the bundler cannot resolve for workerd",
      also: { "object.ts": OBJECT.replace('from "./routing.ts"', 'from "@std/path"') },
    },
    {
      rule: "one-console",
      what: "a log line written where nothing constrains what goes in it",
      also: { "object.ts": OBJECT + '\nconsole.log("the url was " + request.url);\n' },
    },
    {
      rule: "admission-before-object",
      what: "the admission check removed from the edge",
      also: { "index.ts": INDEX.replace("admits(", "admitted(") },
    },
    {
      rule: "admission-before-object",
      what: "an object asked for before the stranger is checked",
      also: {
        "index.ts": INDEX.replace(
          "if (!await admits(",
          "env.RELAY_DEVICE.get(0);\n    if (!await admits(",
        ),
      },
    },
    {
      rule: "admission-before-object",
      what: "admission repeated inside the object",
      also: { "object.ts": OBJECT + "\nconst again = admits(id, header);\n" },
    },
    {
      rule: "admission-before-object",
      what: "an object asked for before the lease is checked",
      also: {
        "index.ts": INDEX.replace(
          "!await verifyLease(",
          "env.RELAY_DEVICE.get(0);\n    if (!await verifyLease(",
        ),
      },
    },
    {
      rule: "admission-before-object",
      what: "entitlement checked only after the object was woken",
      also: { "index.ts": INDEX.replace("verifyLease(", "entitled(") },
    },
    {
      rule: "admission-before-object",
      what: "a THIRD door above the fetch handler, waking an object with no check of its own",
      // THE SHAPE THAT BLINDED THE RULE THIS REPLACES, kept as a case of its own: a handler written ABOVE
      // the fetch handler is a door of its own, and this one wakes an object with no credential check in
      // front of it. It is what `clientSocket` would have been if its check had been written after its
      // wake - and what the old rule did with a door above the fetch was report the FETCH handler for it,
      // because the file's first `.get(` had moved up there. Every handler is read now, and the finding
      // names the door it is about.
      also: {
        "index.ts": INDEX.replace(
          "export default {",
          "async function thirdDoor(request: Request, env: RelayEnv): Promise<Response> {\n" +
            '  return env.RELAY_DEVICE.get(env.RELAY_DEVICE.idFromName("x")).fetch(request);\n' +
            "}\n\nexport default {",
        ),
      },
    },
    {
      rule: "admission-before-object",
      what: "a phone admitted with no credential of its own",
      also: { "index.ts": INDEX.replace("verifyClientLease(", "clientEntitled(") },
    },
    {
      rule: "admission-before-object",
      what: "an object asked for before the phone's credential is checked",
      also: {
        "index.ts": INDEX.replace(
          "!await verifyClientLease(",
          "env.RELAY_DEVICE.get(0);\n    if (!await verifyClientLease(",
        ),
      },
    },
    {
      rule: "no-private-key-in-the-worker",
      what: "the edge importing the signing half",
      // THE ANCHOR IS THE ONE IMPORT SHAPE THAT CANNOT DRIFT: the names `index.ts` reads out of
      // `../lease.ts` were reformatted to one per line, and the single-line replacement that used to be
      // here had quietly become a NO-OP. A case that mutates nothing asserts nothing - it reported
      // "NOT RED" - and it hid behind the two admission failures above it.
      also: {
        "index.ts": INDEX.replace(
          "import {",
          'import { signLease } from "../lease_issue.ts";\nimport {',
        ),
      },
    },
    {
      rule: "no-private-key-in-the-worker",
      what: "a signing call inside the module the Worker bundles",
      also: {
        "../lease.ts": LEASE + '\nconst made = crypto.subtle.sign("Ed25519", key, bytes);\n',
      },
    },
    {
      rule: "bundle-safe",
      what: "a host API in the lease format the Worker bundles",
      also: { "../lease.ts": LEASE + "\nconst home = Deno.env.get('HOME');\n" },
    },
    {
      rule: "bundle-safe",
      what: "a host API in the admission rule the Worker bundles",
      also: { "../admission.ts": ADMISSION + "\nconst home = Deno.env.get('HOME');\n" },
    },
    {
      rule: "sqlite-classes",
      what: "a class the free plan cannot create",
      also: { "wrangler.toml": TOML.replace("new_sqlite_classes", "new_classes") },
    },
    {
      rule: "binding-names",
      what: "a binding renamed on one side only",
      also: { "wrangler.toml": TOML.replace('name = "RELAY_DEVICE"', 'name = "RELAY_DEVICES"') },
    },
    {
      rule: "phone-page-never-holds-the-device-key",
      what: "the machine's key put back on the phone's own page",
      also: { "../peer/main.ts": PHONE_MAIN + "\nconst held = pairing.deviceKey;\n" },
    },
    {
      rule: "phone-page-never-holds-the-device-key",
      what: "the machine's own door derived on the phone's page",
      also: { "../peer/main.ts": PHONE_MAIN + "\nconst token = await admissionToken(bytes);\n" },
    },
    {
      rule: "phone-page-never-holds-the-device-key",
      what: "the shell markup carrying a field to paste the key into",
      also: { "../peer_page.ts": PAGE + "\nconst pair = JSON.parse(line).deviceKey;\n" },
    },
  ];
  for (const one of cases) {
    const report = await checkRelayWorker({ also: one.also });
    const rules = [...new Set(report.findings.map((finding) => finding.rule))];
    assert(report.findings.length > 0, "NOT RED: " + one.what);
    assertEquals(rules, [one.rule], formatFindings(report.findings));
  }
});

/**
 * THE RULE'S SUBJECT, MEASURED AT THE EDGE INSTEAD OF READ OFF THE PAGE.
 *
 * `admission-before-object` reads POSITIONS in `index.ts`, and a position is a proxy; this is the thing the
 * proxy is FOR - a handshake that will be refused is refused with an object NEVER REACHED. The namespace
 * below records every question it is asked, so "the object was never woken" is a number rather than a claim,
 * and one admitted dial proves the counter is live: a page of zeros read off a namespace nobody ever asks
 * anything is green for the wrong reason.
 *
 * IT IS DELIBERATELY SMALL - the four doors the rule names, one refusable dial each, and one admitted device
 * dial. `tests/relay_worker_test.ts` carries the matrices (every way a credential can be wrong, and the
 * bytes of every refusal) and `relay/worker/dev_check.ts` counts the object's own awake lines against a real
 * workerd. This arm is here because this is the file that owns the rule, and because it is where a real break
 * in `index.ts` shows up as a MEASUREMENT - an object was asked for - rather than as a failure about the
 * order of two lines.
 */
Deno.test("the relay worker: a handshake that will be refused never reaches an object", async () => {
  const siteOf = (namespace: FakeNamespace) => ({ RELAY_DEVICE: namespace, LEASE_PUBLIC_KEY });
  const refuses: { what: string; url: string; header: string | null }[] = [
    { what: "the device's own path, with no token at all", url: DEVICE_URL, header: null },
    {
      what: "the device's own path, with a stranger's token",
      url: DEVICE_URL,
      header: STRANGER.offered,
    },
    {
      what: "the device's own path, with the holder's token and no lease",
      url: DEVICE_URL,
      header: HOLDER.offered,
    },
    { what: "the tunnel, with no client lease", url: TUNNEL_URL, header: null },
    {
      what: "a path OUTSIDE the client's class, with no lease",
      url: "https://" + HOST + "/d/" + HOLDER.id + "/stop",
      header: null,
    },
    {
      what: "the client's own socket, with no lease",
      url: "https://" + HOST + CLIENT_SOCKET_PATH,
      header: null,
    },
  ];
  for (const one of refuses) {
    const namespace = new FakeNamespace({ fetch: () => new Response("stub") });
    const res = await worker.fetch(
      handshake(one.url, one.header === null ? {} : { "sec-websocket-protocol": one.header }),
      siteOf(namespace),
    );
    // THE STATUS EXACTLY: "it refused" is not an assertion. A 404 or a 426 here would be a different
    // decision, and a rule about admission reading a different decision is the blindness this file hunts.
    assertEquals(res.status, 403, one.what);
    assertEquals(namespace.asked, [], one.what + ": an object was asked for");
    assertEquals(namespace.got, [], one.what + ": the request was handed to an object");
  }
  // AND THE COUNTER IS LIVE: the same binding is asked exactly once for the holder of the key offering a
  // lease this key signed, so the zeros above are a measurement rather than an absence.
  const welcome = new FakeNamespace({ fetch: () => new Response("stub") });
  const admitted = await worker.fetch(
    handshake(DEVICE_URL, { "sec-websocket-protocol": HOLDER.offered + ", " + DEVICE_LEASE }),
    siteOf(welcome),
  );
  assertEquals(admitted.status, 200);
  assertEquals(welcome.asked, [HOLDER.id]);
  assertEquals(welcome.got, [HOLDER.id]);
});
