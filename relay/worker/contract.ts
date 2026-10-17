// THE FOUR PROPERTIES AND THE ORDER OF ADMISSION, AS A CHECK A MACHINE RUNS INSTEAD OF A REVIEWER REMEMBERING.
//
// The failure mode this file exists for is stated in `object.ts`'s banner: hibernation silently off, the
// auto-response silently unregistered, a routing table quietly written - each one is invisible in a
// behaviour test (the relay still relays) and each one shows up in a bill. A reviewer holding four
// properties in their head while reading a diff is the mechanism that does not work, so the mechanism here
// is the one `loomd/page_script_names.ts` uses for the inline page scripts: the rule is stated once, in code,
// and the test asserts it holds - and asserts it BITES by feeding it a broken copy of the same files.
//
// THE FIFTH THING is not a property of the object but of the edge: the admission check must run BEFORE the
// call that wakes an object, or a stranger costs what a customer costs. A test that reads only the STATUS
// cannot see a check that moved one line down (the stranger is still refused, after an object was woken for
// them) - but the WAKE is observable, so the order is measured as behaviour TOO: the arm at the end of
// `tests/relay_worker_contract_test.ts` drives every refusal on the doors this rule names past a namespace
// that records what it was asked, `tests/relay_worker_test.ts` carries the full matrices over the same
// record, and `relay/worker/dev_check.ts` counts the object's own awake lines against a real workerd. None
// of the three can cover a path NOBODY DRIVES YET, which is how this edge grows - the client's own socket
// arrived that way - so the order is also THIS source rule, and WHERE it reads is the whole of what went
// wrong with it.
//
// WHAT THE ORDER RULE READ, AND WHAT IT READS NOW. It compared POSITIONS IN THE FILE, which was only ever
// a proxy for the thing it is for: the moment Phase 3 added a second handler above the fetch handler
// (`clientSocket`) the file's first `.get(` moved into it, and the rule reported that an object is asked
// for before admits( is called about a door whose check was already in FRONT of the work - two false
// findings, and a third from counting the wakes of two handlers as if they were one path. Positions in a
// file are a fact about the file's LAYOUT. What is read now is the order WITHIN THE HANDLER THAT REACHES
// THE WAKE: the region is the declaration a wake is reached from, EVERY handler is read (so a door no test
// has been taught yet is read the day it lands), and an unrelated branch written above it cannot change the
// answer. What this still cannot see is a wake in one branch being credited to a check written in a SIBLING
// branch of the same handler: the one-wake count below narrows that, and the behavioural arms decide it.
//
// WHAT IS SCANNED. Every `.ts` beside this file and `wrangler.toml`, read from disk, COMMENTS STRIPPED. The
// stripping is not tidiness: a rule of the form "this file must not contain X" would otherwise fire on the
// comment that explains why it does not, and a rule of the form "must contain Y" would be satisfied by a
// comment mentioning Y. Prose is not evidence in either direction.
//
// WHAT IS NOT SCANNED, said plainly: whether the auto-response is registered UNCONDITIONALLY (the
// behavioural test asserts that by constructing the object and looking at what it registered), whether the
// ping and pong strings are the ones loomd actually sends (the behavioural test drives the real
// `RelayClient`), and whether anything secret reaches a log (the behavioural test captures `console`). A
// source check is for the shapes that have no observable behaviour until the bill arrives; everything that
// HAS behaviour is asserted as behaviour.

/** One rule that did not hold. */
export interface Finding {
  readonly file: string;
  readonly rule: string;
  readonly detail: string;
}

export interface ContractReport {
  readonly files: readonly string[];
  readonly rules: readonly string[];
  /** How many individual comparisons ran. A check that measured nothing also passes. */
  readonly checks: number;
  readonly findings: readonly Finding[];
}

export interface ContractOptions {
  /** File name to text, overriding what is on disk - how the mutation test feeds a broken copy. */
  readonly also?: Readonly<Record<string, string>>;
}

/**
 * The files this contract covers: the whole Worker, the three files outside it that wrangler bundles into it
 * - the admission rule, the wire's constants and the lease format, because they are built from a directory
 * with no node_modules and so are held to the same imports as the Worker itself - and THE PHONE'S OWN PAGE,
 * which this Worker once served and which carries one rule of its own (see `PHONE_PAGE`).
 */
const FILES = [
  "../admission.ts",
  "../protocol.ts",
  "../lease.ts",
  "../peer/main.ts",
  "../peer/credential.ts",
  "../peer/dom.ts",
  "../peer_page.ts",
  "object.ts",
  "index.ts",
  "workerd.ts",
  "routing.ts",
  "say.ts",
  // WHAT IS LEFT OF THE EDGE'S OWN CLIENT HALF, and it is TWO STRINGS: the URL of the one document this
  // Worker serves and the file it reads it from (`CLIENT_PAGE_PATH`, `CLIENT_PAGE_ASSET`). The documents,
  // the file map and the service worker that went with them were retired on 2026-10-17 -- `remote.ts`'s own
  // header is the record. It is a file wrangler bundles, so it is held to the same rules as the rest of the
  // deployed code.
  "remote.ts",
  "contract.ts",
  "dev_check.ts",
  "wrangler.toml",
] as const;

/**
 * THE FILES THE WORKER IS: what wrangler bundles from `main`. `contract.ts` and `dev_check.ts` sit beside
 * them and are TOOLS - the rig prints a transcript and always will - so the rules about what the deployed
 * code may do are scoped to this list and the ones about this directory are not.
 */
const DEPLOYED = [
  "object.ts",
  "index.ts",
  "workerd.ts",
  "routing.ts",
  "say.ts",
  "remote.ts",
] as const;

/**
 * THE PHONE'S OWN PAGE, which this Worker once served and no path reaches any more. Its document is
 * `relay/worker/assets/index.html`, which `relay/peer/shell.ts` writes as `phonePage()` and nothing else;
 * the client inlined into it is the bundle `relay/peer/build.ts` makes from `main.ts`. The worker script
 * that used to sit beside it (`sw.ts`, and the served `assets/d/sw.js`) went with the registration nobody
 * makes any more (2026-10-17), which is why the one rule below is about the SOURCES in this list and not
 * about what a browser is handed.
 *
 * THE BUNDLE IS NOT SCANNED, and that is not an omission. `relay/peer/page.js` is these four files PLUS the wire
 * - `protocol.ts` and `peer.ts` name the device key on purpose, because it is the field a device's hello
 * carries - so a scan of the bundle would fire on the protocol rather than on the page. That the bundle is
 * these bytes is `tests/relay_subresources_test.ts`'s business; what the page's OWN code may say is the rule
 * below.
 */
const PHONE_PAGE = [
  "../peer/main.ts",
  "../peer_page.ts",
  "../peer/credential.ts",
  "../peer/dom.ts",
] as const;

/** The compatibility date the design needs, and the reason is in `wrangler.toml`. */
export const MIN_COMPAT_DATE = "2026-04-07";

interface Files {
  text(name: string): string;
  code(name: string): string;
  count(name: string, needle: string): number;
  hits(name: string, pattern: RegExp): number;
}

interface Rule {
  readonly id: string;
  /** Why the rule exists, in one sentence - the thing a reviewer would otherwise have to recall. */
  readonly why: string;
  readonly run: (files: Files) => Finding[];
}

/** WHAT WAKES AN OBJECT, named precisely: this is the call the whole order rule is about. */
const WAKE = "env.RELAY_DEVICE.get(";

/**
 * EVERY CREDENTIAL CHECK THE EDGE MAKES, with the sentence a check MISSING ANYWHERE is reported with: a
 * check nobody wrote is not an order problem, so it is read once for the whole edge rather than per handler.
 */
const CREDENTIAL: readonly (readonly [string, string])[] = [
  ["admits(", "no admits( call: nothing asks whether this handshake holds the device's key"],
  ["verifyLease(", "no verifyLease( call: entitlement is not checked at the edge at all"],
  [
    "verifyClientLease(",
    "no verifyClientLease( call: a phone's credential is not checked at the edge at all",
  ],
];

/** One piece of the edge: the declaration a request is served by, and the span of code it is. */
interface Handler {
  readonly name: string;
  readonly from: number;
  readonly to: number;
}

/**
 * THE EDGE, SPLIT AT ITS HANDLERS, WHICH IS THE THING THIS RULE HAS TO REASON ABOUT.
 *
 * A rule about the ORDER of two calls is only honest when the two calls are in the same piece of code, and
 * the whole file is not that piece: `clientSocket` is a door of its own, with its own check and its own
 * wake, and where its lines sit relative to the fetch handler is a fact about the file's LAYOUT rather than
 * about the decision a request meets. So the region is the declaration a wake is reached from, and every
 * rule below reads positions WITHIN one of these.
 *
 * A region ends at the next declaration, so a function nested inside a handler is a region of its own: a
 * check in the outer handler does not count for a wake inside the inner one, which is the strict direction -
 * the function that reaches an object is where its caller's credential should have been decided.
 */
function handlersIn(code: string): Handler[] {
  const starts: { at: number; name: string }[] = [];
  for (const match of code.matchAll(/(?:async function (\w+)|async (fetch)\()/g)) {
    // The declaration name, or `fetch` for the method - the one declaration whose name is a member.
    starts.push({ at: match.index ?? 0, name: match[1] ?? "fetch" });
  }
  return starts.map((start, at) => ({
    name: start.name,
    from: start.at,
    to: at + 1 < starts.length ? starts[at + 1].at : code.length,
  }));
}

/** Every position a needle is written at inside one region, in the order the file writes them. */
function positionsOf(code: string, needle: string, from: number, to: number): number[] {
  const out: number[] = [];
  for (
    let at = code.indexOf(needle, from);
    at !== -1 && at < to;
    at = code.indexOf(needle, at + needle.length)
  ) {
    out.push(at);
  }
  return out;
}

const RULES: readonly Rule[] = [
  {
    id: "hibernation",
    why:
      "a plain accept() keeps the object awake for the life of the socket, and an idle connection " +
      "that costs nothing is the whole point",
    run: (files) => {
      const out: Finding[] = [];
      if (files.count("object.ts", "acceptWebSocket(") === 0) {
        out.push({
          file: "object.ts",
          rule: "hibernation",
          detail:
            "no acceptWebSocket( call: this object does not use the Hibernation WebSocket API",
        });
      }
      if (files.count("object.ts", "accept(") > 0) {
        out.push({
          file: "object.ts",
          rule: "hibernation",
          detail: "an accept( call is present, which takes the object out of hibernation",
        });
      }
      return out;
    },
  },
  {
    id: "auto-response",
    why:
      "the device pings every 30 seconds; answered by the runtime it is free, answered by the object " +
      "it is a billable request every 30 seconds",
    run: (files) => {
      const out: Finding[] = [];
      if (files.count("object.ts", "setWebSocketAutoResponse(") === 0) {
        out.push({
          file: "object.ts",
          rule: "auto-response",
          detail: "no setWebSocketAutoResponse( call: the heartbeat would wake this object",
        });
      }
      if (files.count("workerd.ts", "WebSocketRequestResponsePair") === 0) {
        out.push({
          file: "workerd.ts",
          rule: "auto-response",
          detail: "nothing constructs a WebSocketRequestResponsePair",
        });
      }
      return out;
    },
  },
  {
    id: "no-routing-table",
    why:
      "who is connected is the object's own socket list; a map of device ids to sockets in storage is " +
      "the thing this design exists to avoid",
    run: (files) => {
      const out: Finding[] = [];
      if (files.count("object.ts", "getWebSockets(") === 0) {
        out.push({
          file: "object.ts",
          rule: "no-routing-table",
          detail: "no getWebSockets( call: who is connected is not being asked of the runtime",
        });
      }
      if (files.count("object.ts", "serializeAttachment(") === 0) {
        out.push({
          file: "object.ts",
          rule: "no-routing-table",
          detail:
            "no serializeAttachment( call: the one thing this relay keeps is not on the socket",
        });
      }
      if (files.hits("object.ts", /\.storage\b/) > 0) {
        out.push({
          file: "object.ts",
          rule: "no-routing-table",
          detail:
            "a .storage access: nothing in this object may be durable except a socket's attachment",
        });
      }
      return out;
    },
  },
  {
    id: "compat-date",
    why:
      "from 2026-04-07 the runtime answers Close frames by itself; an earlier date changes how the " +
      "object behaves without changing the code",
    run: (files) => {
      const toml = parseToml(files.text("wrangler.toml"));
      const date = toml.top.compatibility_date ?? "";
      if (date < MIN_COMPAT_DATE) {
        return [{
          file: "wrangler.toml",
          rule: "compat-date",
          detail: "compatibility_date is " + (date === "" ? "missing" : date) + ", need " +
            MIN_COMPAT_DATE,
        }];
      }
      return [];
    },
  },
  {
    id: "sqlite-classes",
    why:
      "only SQLite-backed classes can be created on the free plan, and this relay is meant to run at " +
      "$0 for one person",
    run: (files) => {
      const toml = parseToml(files.text("wrangler.toml"));
      const out: Finding[] = [];
      const migration = toml.sections.filter((s) => s.name === "migrations").at(-1);
      if (migration === undefined || !("new_sqlite_classes" in migration.values)) {
        out.push({
          file: "wrangler.toml",
          rule: "sqlite-classes",
          detail:
            "no new_sqlite_classes in the last [[migrations]]: this class cannot be created for free",
        });
      }
      if ((migration?.values.new_classes ?? "").length > 0) {
        out.push({
          file: "wrangler.toml",
          rule: "sqlite-classes",
          detail: "a new_classes entry is present, which the free plan refuses",
        });
      }
      return out;
    },
  },
  {
    id: "binding-names",
    why:
      "a rename on one side of the binding is a deploy-time failure, and the class_name is what the " +
      "migration creates",
    run: (files) => {
      const toml = parseToml(files.text("wrangler.toml"));
      const out: Finding[] = [];
      const main = toml.top.main ?? "";
      if (main === "") {
        out.push({ file: "wrangler.toml", rule: "binding-names", detail: "no main = entry point" });
        return out;
      }
      if (files.count(main, "export") === 0) {
        out.push({
          file: main,
          rule: "binding-names",
          detail: "wrangler.toml names this as main and it exports nothing",
        });
      }
      const binding = toml.sections.find((s) => s.name === "durable_objects.bindings");
      const name = binding?.values.name ?? "";
      const className = binding?.values.class_name ?? "";
      if (name === "" || className === "") {
        out.push({
          file: "wrangler.toml",
          rule: "binding-names",
          detail: "[[durable_objects.bindings]] needs both name and class_name",
        });
      } else {
        if (files.count("index.ts", name) === 0) {
          out.push({
            file: "index.ts",
            rule: "binding-names",
            detail: "the binding " + name + " is never used, so nothing is routed",
          });
        }
        if (files.count(main, className) === 0) {
          out.push({
            file: main,
            rule: "binding-names",
            detail: "the class " + className + " is not exported from " + main,
          });
        }
      }
      return out;
    },
  },
  {
    id: "relative-imports",
    why:
      "wrangler's bundler resolves the module graph, and a bare specifier cannot be resolved for a " +
      "runtime that has no registry - the mistake is a deploy failure or a bundle that does not run",
    run: (files) => {
      const out: Finding[] = [];
      for (const name of FILES) {
        if (!name.endsWith(".ts")) continue;
        for (const spec of specifiersIn(files.code(name))) {
          if (!spec.startsWith(".") && !spec.startsWith("/")) {
            out.push({
              file: name,
              rule: "relative-imports",
              detail: "specifier " + spec + " is not relative",
            });
          }
        }
      }
      return out;
    },
  },
  {
    id: "admission-before-object",
    why:
      "a refused stranger must cost nothing and an unentitled device must cost nothing, so BOTH checks " +
      "sit in front of the call that wakes an object: a check after it is still a refusal, and an object " +
      "was woken for it",
    run: (files) => {
      const code = files.code("index.ts");
      const out: Finding[] = [];
      const handlers = handlersIn(code);
      // A CHECK THAT IS NOT WRITTEN AT ALL is not an order problem, so it is read once for the whole edge.
      for (const [call, missing] of CREDENTIAL) {
        if (code.indexOf(call) === -1) {
          out.push({ file: "index.ts", rule: "admission-before-object", detail: missing });
        }
      }
      // ONE WAKE, ONE HANDLER. Every handler is read, so a door that landed after this rule was written is
      // measured the day it lands - `clientSocket` is one, and the file-position rule this replaces could
      // not see its check and its wake as a pair at all.
      for (const handler of handlers) {
        const wakes = positionsOf(code, WAKE, handler.from, handler.to);
        if (wakes.length === 0) continue;
        const checks = CREDENTIAL
          .flatMap(([call]) => positionsOf(code, call, handler.from, handler.to))
          .sort((a, b) => a - b);
        for (const wake of wakes) {
          if (checks.some((check) => check < wake)) continue;
          out.push({
            file: "index.ts",
            rule: "admission-before-object",
            detail: "an object is asked for (.get() inside " + handler.name +
              ", and no credential check is written before it in that handler",
          });
        }
      }
      // THE DEVICE'S OWN HANDLER CARRIES THE CLIENT'S CHECK TOO, and exactly ONE wake may come before it:
      // the device's own return, on the branch above, which only a caller that proved it holds the device
      // key reaches. A second one there is an object woken for a phone that has proved nothing - and this
      // count is the one place the rule reads a SHAPE rather than one pair of positions.
      const device = handlers.find((handler) =>
        positionsOf(code, "admits(", handler.from, handler.to).length > 0
      );
      if (device !== undefined) {
        const clientCheck = positionsOf(code, "verifyClientLease(", device.from, device.to);
        const deviceWakes = positionsOf(code, WAKE, device.from, device.to);
        if (clientCheck.length === 0) {
          out.push({
            file: "index.ts",
            rule: "admission-before-object",
            detail: "no verifyClientLease( in " + device.name +
              ", the handler that reaches the device's own wake: nothing checks a phone's credential on " +
              "the path that reaches the tunnel",
          });
        } else {
          const before = deviceWakes.filter((wake) => wake < clientCheck[0]).length;
          if (before !== 1) {
            out.push({
              file: "index.ts",
              rule: "admission-before-object",
              detail: "an object is asked for (.get() " + before +
                " times before a phone's credential is checked, and only the device's own branch may do " +
                "that once",
            });
          }
        }
      }
      // AND THE OBJECT NEVER DECIDES ADMISSION - a fact about another file, read exactly as it always was.
      if (files.count("object.ts", "admits(") > 0) {
        out.push({
          file: "object.ts",
          rule: "admission-before-object",
          detail: "admits( inside the object: admission is the edge's decision, made once",
        });
      }
      return out;
    },
  },
  {
    id: "bundle-safe",
    why:
      "wrangler bundles the Worker with no node_modules and runs it where there is no Deno: the " +
      "admission rule and the wire's constants may use WebCrypto and nothing else of the host",
    run: (files) => {
      const out: Finding[] = [];
      for (const name of ["../admission.ts", "../protocol.ts", "../lease.ts"]) {
        if (files.hits(name, /\b(Deno|process|Buffer)\./) > 0) {
          out.push({
            file: name,
            rule: "bundle-safe",
            detail: "a host API (Deno., process. or Buffer.) in a file the Worker bundles",
          });
        }
      }
      return out;
    },
  },
  {
    id: "one-console",
    why:
      "a Worker's log is a shipped surface; one file writes lines so that the scrubbing rule has one " +
      "place to be wrong in, and every call site passes fixed prose",
    run: (files) => {
      const out: Finding[] = [];
      for (const name of DEPLOYED) {
        if (name === "say.ts") continue;
        if (files.count(name, "console.") > 0) {
          out.push({
            file: name,
            rule: "one-console",
            detail: "console. outside say.ts: a log line written where nothing constrains it",
          });
        }
      }
      if (files.count("say.ts", "console.") === 0) {
        out.push({
          file: "say.ts",
          rule: "one-console",
          detail: "say.ts writes nothing, so there is no log at all",
        });
      }
      return out;
    },
  },
  {
    id: "no-private-key-in-the-worker",
    why:
      "the edge verifies leases and must never be ABLE to mint one: the signing half lives on the " +
      "issuer's machine, and the module the Worker bundles confirms signatures rather than making them",
    run: (files) => {
      const out: Finding[] = [];
      for (const name of [...DEPLOYED, "../lease.ts"]) {
        if (files.code(name).includes("lease_issue")) {
          out.push({
            file: name,
            rule: "no-private-key-in-the-worker",
            detail:
              "the signing half is named here: a private key would be one import from the edge",
          });
        }
      }
      const signing: readonly (readonly [string, string])[] = [
        ["sign(", "a sign( call"],
        ['"jwk"', "a JWK import"],
        ['"pkcs8"', "a pkcs8 import"],
      ];
      for (const [needle, what] of signing) {
        if (files.count("../lease.ts", needle) > 0) {
          out.push({
            file: "../lease.ts",
            rule: "no-private-key-in-the-worker",
            detail: what +
              " in the module the Worker bundles: it verifies a lease and cannot make one",
          });
        }
      }
      return out;
    },
  },
  {
    id: "phone-page-never-holds-the-device-key",
    why:
      "a phone is let in by a client lease the ACCOUNT mints and never by the machine's key: a key in " +
      "this page is the machine's own secret sitting in a browser, and the token it derives is the " +
      "MACHINE's door",
    run: (files) => {
      const out: Finding[] = [];
      const never: readonly (readonly [string, RegExp, string])[] = [
        [
          "deviceKey",
          /\bdeviceKey\b/,
          "the machine's KEY is named here, and this page must never hold one",
        ],
        [
          "admissionToken",
          /\badmissionToken\b|\badmissionProtocols\b/,
          "the token a device key derives is built here: that is the MACHINE's door, not a phone's",
        ],
      ];
      for (const name of PHONE_PAGE) {
        for (const [needle, pattern, why] of never) {
          const hits = files.hits(name, pattern);
          if (hits === 0) continue;
          out.push({
            file: name,
            rule: "phone-page-never-holds-the-device-key",
            detail: why + " " + hits + "x " + needle,
          });
        }
      }
      return out;
    },
  },
];

/** Run every rule over the Worker as it is on disk, or over a mutated copy of it. */
export async function checkRelayWorker(opts: ContractOptions = {}): Promise<ContractReport> {
  const raw = new Map<string, string>();
  for (const name of FILES) {
    const override = opts.also?.[name];
    raw.set(
      name,
      override ?? await Deno.readTextFile(new URL("./" + name, import.meta.url)),
    );
  }
  const stripped = new Map<string, string>();
  const files: Files = {
    text: (name) => raw.get(name) ?? "",
    code: (name) => {
      const hit = stripped.get(name);
      if (hit !== undefined) return hit;
      const out = stripComments(files.text(name));
      stripped.set(name, out);
      return out;
    },
    count: (name, needle) => countOf(files.code(name), needle),
    hits: (name, pattern) => matches(files.code(name), pattern),
  };

  const findings: Finding[] = [];
  let checks = 0;
  for (const rule of RULES) {
    const found = rule.run(files);
    checks += 1;
    for (const finding of found) findings.push(finding);
  }
  return { files: [...FILES], rules: RULES.map((rule) => rule.id), checks, findings };
}

/** The numbers, printed rather than inferred - a green run says what it measured. */
export function formatReport(report: ContractReport): string {
  return "relay worker contract: " + report.files.length + " files, " + report.rules.length +
    " rules, " + report.checks + " checks, " + report.findings.length + " findings\n  rules: " +
    report.rules.join(" ") + "\n  files: " + report.files.join(" ");
}

export function formatFindings(findings: readonly Finding[]): string {
  return findings.map((f) => f.file + " [" + f.rule + "] " + f.detail).join("\n");
}

/** The rules, with the reason each one exists - so a reader of a failure is told why it is a failure. */
export function ruleReasons(): readonly { id: string; why: string }[] {
  return RULES.map((rule) => ({ id: rule.id, why: rule.why }));
}

function countOf(text: string, needle: string): number {
  let n = 0;
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + needle.length)) {
    n += 1;
  }
  return n;
}

function matches(text: string, pattern: RegExp): number {
  const global = new RegExp(
    pattern.source,
    pattern.flags.includes("g") ? pattern.flags : pattern.flags + "g",
  );
  return [...text.matchAll(global)].length;
}

/** Every module specifier in a piece of code, static or dynamic. Comments are already gone. */
function specifiersIn(code: string): string[] {
  const out: string[] = [];
  for (const match of code.matchAll(/(?:from|import)\s*\(?\s*["']([^"'\s]+)["']/g)) {
    out.push(match[1]);
  }
  return out;
}

/**
 * COMMENTS OUT, CODE IN. A character walk rather than a regex because `//` inside a string is a URL and
 * `/*` inside a string is prose about code - the naive version gets both wrong, and the rules here are
 * exactly the ones that would be got wrong (a comment saying "never accept()", a URL in a specifier).
 */
function stripComments(code: string): string {
  let out = "";
  let at = 0;
  while (at < code.length) {
    const ch = code[at];
    const next = code[at + 1];
    if (ch === "/" && next === "/") {
      const end = code.indexOf("\n", at);
      at = end === -1 ? code.length : end;
      continue;
    }
    if (ch === "/" && next === "*") {
      const end = code.indexOf("*/", at + 2);
      at = end === -1 ? code.length : end + 2;
      out += " ";
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      const end = endOfString(code, at, ch);
      out += code.slice(at, end);
      at = end;
      continue;
    }
    out += ch;
    at += 1;
  }
  return out;
}

function endOfString(code: string, from: number, quote: string): number {
  let at = from + 1;
  while (at < code.length) {
    if (code[at] === "\\") {
      at += 2;
      continue;
    }
    if (code[at] === quote) return at + 1;
    if (quote !== "`" && code[at] === "\n") return at;
    at += 1;
  }
  return code.length;
}

interface Section {
  readonly name: string;
  readonly values: Record<string, string>;
}

interface Toml {
  readonly top: Record<string, string>;
  readonly sections: readonly Section[];
}

/**
 * AS MUCH TOML AS THIS RELAY'S CONFIG USES: `key = value` at the top level and under `[section]` /
 * `[[section]]` headers, with quoted values unquoted and everything else left as written. Thirty lines
 * instead of a dependency, because the two things being read here are a date and three names.
 */
function parseToml(text: string): Toml {
  const top: Record<string, string> = {};
  const sections: Section[] = [];
  let current: Record<string, string> = top;
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const header = /^\[\[?([^\]]+)\]?\]$/.exec(trimmed);
    if (header !== null) {
      const values: Record<string, string> = {};
      sections.push({ name: header[1].trim(), values });
      current = values;
      continue;
    }
    const pair = /^([A-Za-z0-9_.-]+)\s*=\s*(.*)$/.exec(trimmed);
    if (pair === null) continue;
    current[pair[1]] = unquote(pair[2]);
  }
  return { top, sections };
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}
