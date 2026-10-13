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

const OBJECT = await Deno.readTextFile(new URL("../relay/worker/object.ts", import.meta.url));
const INDEX = await Deno.readTextFile(new URL("../relay/worker/index.ts", import.meta.url));
const ADMISSION = await Deno.readTextFile(new URL("../relay/admission.ts", import.meta.url));
const PAGE = await Deno.readTextFile(new URL("../relay/peer_page.ts", import.meta.url));
const LEASE = await Deno.readTextFile(new URL("../relay/lease.ts", import.meta.url));
const TOML = await Deno.readTextFile(new URL("../relay/worker/wrangler.toml", import.meta.url));
// THE PHONE'S OWN PAGE, which the Worker serves: the file the rule about it reads.
const PHONE_MAIN = await Deno.readTextFile(new URL("../relay/peer/main.ts", import.meta.url));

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
      also: {
        "index.ts": INDEX.replace(
          'import { clientLeaseOffered, leaseOffered, verifyClientLease, verifyLease } from "../lease.ts";',
          'import { signLease } from "../lease_issue.ts";\nimport { leaseOffered, verifyLease } from "../lease.ts";',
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
