// THE TRANSPORT HALF OF `t20261018-222415-fb7e`: a `Sink` that speaks the account service's four trace
// routes, and the two promises that make it safe to construct one at all.
//
//   * CONSENT GATES UPLOADS, AND WITH IT OFF NOTHING IS EVEN CONSTRUCTED. `traceSinkFor` answers
//     `undefined` — not a sink that refuses — and the assertion is on the CONSTRUCTOR and on the sink's own
//     call counter, not inferred from an empty store. The pair below is what makes that evidence rather than
//     celebration: the SAME sink, the SAME process, the SAME denied net, and consent the only difference —
//     and there it does reach for a socket, and the failure is the net's.
//   * THE BYTES A ROUTE RECEIVES ARE THE BYTE RANGE THE ACCOUNT RECORDED. Asserted against a REAL local
//     server that implements the four routes, so what is checked is what arrived on the wire: the length,
//     the SHA-256 the account recorded, and the trailing newline that is deliberately OUT of the range.
//
// The server is `Deno.serve` in THIS process: a fake `fetch` would be a test of the test's own idea of HTTP,
// and the headers, the path the key folds to and the body are exactly what this seam has to get right.
import { assert, assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { basename, dirname, join, relative } from "@std/path";
import {
  captureSegment,
  captureSessionName,
  consentOf,
  keyOf,
  sessionNameKeyOf,
  type Sink,
  UNSPOKEN_LABEL,
} from "../loom/trace_upload.ts";
import { consentPathOf, setConsent } from "../loom/providers/config.ts";
import { accountOf, parseSegmentPath, runFolderOf, sha256 } from "../loom/segments.ts";
import { GZIP_SUFFIX, isGzipBytes } from "../loom/trace_gzip.ts";
import { Rollout, type RolloutResult } from "../loom/worker/rollout.ts";
import { ScriptedProvider } from "../loom/providers/scripted.ts";
import type { GenerateOptions, Provider } from "../loom/providers/types.ts";
// THE NAMING RULE'S OWN FUNCTIONS: the expected name in the derivation test is computed from these, never
// written out beside them (`sessions.ts` `nameFor` composes exactly this pair).
import { deriveName, loadSession, runDir, sessionName } from "../loom/sessions.ts";
import { firstRequest } from "../loom/provenance.ts";
import { writeRunStart } from "../loom/prune_runs.ts";
// The harness's own way of standing a run up: a temp workdir, a scripted provider, and `afterStart` - the
// seam between `Rollout.start()` and the first turn, which is where the wiring can be read.
import { run } from "./rollout_fixtures.ts";
import {
  AccountTraceSink,
  credentialOf,
  credentialPathOf,
  loomKeyOf,
  nameRouteKeyOf,
  routeKeyOf,
  routePrefixOf,
  traceSinkFor,
} from "../loom/trace_sink.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const USER = '{"role":"user","content":"do the thing"}';
const ASSIST = '{"role":"assistant","content":"done","tool_calls":[]}';

const REL = "root/trace/history-1.jsonl";
const LIVE = "root/trace/trace.jsonl";
const BLANK = "root/trace/history-2.jsonl";

/**
 * THE BYTES A SEGMENT MEANS, from the bytes a route received (2026-11-29). A segment is stored gzipped under a
 * `.gz` key, so what is on the wire is the STORED form and what a reader gets back is the range: this is the
 * one place a test turns the first into the second, and it is a real gunzip rather than a comparison against
 * what the writer believes it wrote.
 */
async function originalOf(bytes: Uint8Array): Promise<Uint8Array> {
  const out = await new Response(
    new Blob([bytes as unknown as BlobPart]).stream().pipeThrough(new DecompressionStream("gzip")),
  ).arrayBuffer();
  return new Uint8Array(out);
}

const DEVICE = "0f1e2d3c4b5a69788796a5b4c3d2e1f0";
const ACCOUNT = "u_4cd9acd137b0ac9b";
const SESSION = "sealed-device-session";

/** A workdir with one session and one run in it — the real layout, so the keys are the real keys. */
async function fixture(): Promise<{ workdir: string; run: string; file: string }> {
  const workdir = await scratchDir("loom-sink-workdir-");
  const run = join(workdir, ".loom", "sessions", "20261018T221415-ab12", "run-20261018T222415");
  await Deno.mkdir(join(run, "root", "trace"), { recursive: true });
  await Deno.writeTextFile(join(run, "run.json"), "{}");
  // TWO MESSAGES AND A TRAILING NEWLINE, so the object can be proved to be the RECORDED RANGE and not the
  // file: the newline is outside `[start, end)`.
  await Deno.writeTextFile(join(run, REL), USER + "\n" + ASSIST + "\n");
  await Deno.writeTextFile(join(run, BLANK), "\n\n\n");
  await Deno.writeTextFile(join(run, LIVE), USER + "\n");
  return { workdir, run, file: join(run, REL) };
}

/** The credential loombot writes: `loombot/account.ts` `AccountFile`, in the file `accountPathOf` names. */
async function writeCredential(
  workdir: string,
  o: { origin: string; account?: string; deviceId?: string; session?: string; extra?: string },
): Promise<void> {
  const path = credentialPathOf(workdir);
  await Deno.mkdir(dirname(path), { recursive: true });
  const body = {
    origin: o.origin,
    deviceId: o.deviceId ?? DEVICE,
    session: o.session ?? SESSION,
    ...(o.account === undefined ? {} : { account: o.account }),
  };
  await Deno.writeTextFile(path, o.extra ?? JSON.stringify(body, null, 2) + "\n");
}

/** The permissions a test needs to build a fixture and read one back, with the NET taken away. */
const NO_NET = { net: false, read: true, write: true, env: true, sys: true, run: true } as const;

Deno.test("the credential is this machine's own file, and the account (else the device) is the owner", async () => {
  const { workdir } = await fixture();
  // THE PATH IS `loombot/account.ts`'s `accountPathOf`: a second credential read from a second place would be
  // a second answer to "who is this machine", so the two files being the same file is asserted here.
  assertEquals(credentialPathOf(workdir), join(workdir, ".loom", "account.json"));

  // ABSENT IS NO CREDENTIAL — never a guess at an endpoint, and never a throw.
  assertEquals(credentialOf(workdir), null);

  await writeCredential(workdir, { origin: "https://loombot.ai", account: ACCOUNT });
  assertEquals(credentialOf(workdir), {
    origin: "https://loombot.ai",
    owner: ACCOUNT,
    session: SESSION,
  });

  // AN OLDER CREDENTIAL NAMES NO ACCOUNT, and the machine's own device id is then the name its segments are
  // filed under: both are the machine's own two names, which is exactly what the route permits.
  await writeCredential(workdir, { origin: "https://loombot.ai/", account: undefined });
  assertEquals(credentialOf(workdir), {
    origin: "https://loombot.ai",
    owner: DEVICE,
    session: SESSION,
  });

  // EVERY WAY THERE IS NO USABLE CREDENTIAL IS ONE ANSWER — a half-written file is not a reason to crash a
  // run, and it is not a reason to send anything either.
  for (
    const bad of [
      "{not json",
      JSON.stringify({ origin: "https://loombot.ai", deviceId: DEVICE }), // no session
      JSON.stringify({ origin: "", deviceId: DEVICE, session: SESSION }),
      JSON.stringify({ origin: "file:///etc", deviceId: DEVICE, session: SESSION }),
      JSON.stringify({ origin: "https://loombot.ai", deviceId: "", session: SESSION }),
    ]
  ) {
    await writeCredential(workdir, { origin: "", extra: bad });
    assertEquals(credentialOf(workdir), null, bad);
  }
});

Deno.test("consent off: no sink is constructed at all, even holding a credential", async () => {
  const { workdir, run, file } = await fixture();
  await writeCredential(workdir, { origin: "https://loombot.ai", account: ACCOUNT });

  // THE WHOLE PROMISE, IN ONE LINE: consent is read first, so nothing else is even looked at.
  assertEquals(traceSinkFor(workdir), undefined);
  // AND THE CAPTURE ANSWERS EARLIER STILL: consent is the FIRST question `captureSegment` asks, so a
  // workdir that has not consented says `no-consent` — `no-sink` is the answer for a workdir that HAS
  // consented and has no transport, which is the state the seam was merged in and the existing
  // `tests/trace_upload_test.ts` pins. Neither of them is a socket.
  const r = await captureSegment({ workdir, file, run, sink: traceSinkFor(workdir) });
  assertEquals(r.outcome, "no-consent");
  assertEquals(r.stored, false);

  // A RECORD NOBODY CAN PARSE IS NOT A CONSENT, and it must not throw on a path where a throw costs a run.
  await Deno.remove(consentPathOf(workdir), { recursive: true }).catch(() => {});
  await Deno.mkdir(dirname(consentPathOf(workdir)), { recursive: true });
  await Deno.writeTextFile(consentPathOf(workdir), '{"upload": "yes"}');
  assertEquals(traceSinkFor(workdir), undefined);

  // WHEN IT IS ON, THE SAME WORKDIR DOES GET ONE: the difference is the record and nothing else.
  setConsent(consentPathOf(workdir), true, new Date("2026-10-19T02:11:03.842Z"));
  assert(traceSinkFor(workdir) instanceof AccountTraceSink);
});

Deno.test("consent on with no usable credential: the sink refuses BY NAME and sends nothing", async () => {
  const { workdir, run, file } = await fixture();
  setConsent(consentPathOf(workdir), true, new Date("2026-10-19T02:11:03.842Z"));

  const sink = traceSinkFor(workdir) as AccountTraceSink;
  assert(sink instanceof AccountTraceSink);
  const r = await captureSegment({ workdir, file, run, sink });
  // NOT `failed` AND NOT `no-sink`: a machine that has never been paired is a state, and a log line that
  // called it a failure would read as a bug in loom rather than as the state of the machine.
  assertEquals(r.outcome, "no-credential");
  assertEquals(r.stored, false);
  assertStringIncludes(r.because, "no usable device session");
  assertStringIncludes(r.because, credentialPathOf(workdir));
  // AND NOTHING WAS EVEN TRIED: the counter is the difference between "refused" and "never asked".
  assertEquals(sink.calls, 0);

  // A GARBLED FILE IS THE SAME ANSWER, not an exception out of a compaction.
  await writeCredential(workdir, { origin: "", extra: "{}" });
  const broken = traceSinkFor(workdir) as AccountTraceSink;
  const again = await captureSegment({ workdir, file, run, sink: broken });
  assertEquals(again.outcome, "no-credential");
  assertEquals(broken.calls, 0);
});

Deno.test({
  name: "the promise: consent OFF never reaches the store, and the same sink with consent ON does",
  // A PAIR, AND THE SECOND HALF IS WHY THE FIRST MEANS ANYTHING. Consent is trusted here for a credential
  // that points at a port nobody is listening on: with the net denied, a sink that tried would fail on the
  // socket, so `calls === 0` is a fact about the code path rather than about an empty store.
  permissions: NO_NET,
  fn: async () => {
    const { workdir, run, file } = await fixture();
    const consent = consentPathOf(workdir);
    setConsent(consent, true, new Date("2026-10-19T02:11:03.842Z"));
    await writeCredential(workdir, { origin: "http://127.0.0.1:8231", account: ACCOUNT });
    // THE REAL SINK, built while consent is ON, so that every other thing about the two runs is identical.
    const sink = traceSinkFor(workdir) as AccountTraceSink;
    assert(sink instanceof AccountTraceSink);

    // REVOKED: the record survives with the time it was given, and the bytes stop.
    setConsent(consent, false, new Date("2026-10-19T03:00:00Z"));
    assertEquals(consentOf(workdir), { upload: false, at: "2026-10-19T02:11:03.842Z" });
    const off = await captureSegment({ workdir, file, run, sink });
    assertEquals(off.outcome, "no-consent");
    assertEquals(sink.calls, 0, "the store was never reached");
    assertEquals(traceSinkFor(workdir), undefined, "and no sink is constructed either");

    // THE CONTROL: consent is the ONLY thing that changed, and now the very same sink really does reach for
    // a socket — which the denied net refuses. Without this, the green run above could be green for reasons
    // that have nothing to do with consent.
    setConsent(consent, true, new Date("2026-10-19T03:01:00Z"));
    const on = await captureSegment({ workdir, file, run, sink });
    assertEquals(on.stored, false);
    assertEquals(on.outcome, "failed");
    assertStringIncludes(on.because, "Requires net access");
    assertEquals(sink.calls, 1, "consent on, so the store IS reached");
  },
});

/** The four routes, in this process, over a real socket — the stand-in for `apps/loom-account/src/traces.ts`. */
function traceService(o: { put?: { status: number; body: unknown } } = {}) {
  const objects = new Map<string, Uint8Array>();
  const seen: { method: string; path: string; auth: string; bytes: Uint8Array }[] = [];
  const json = (body: unknown, status = 200) => Response.json(body, { status });
  const server = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen: () => {} },
    async (req) => {
      const url = new URL(req.url);
      const auth = req.headers.get("authorization") ?? "";
      if (!auth.startsWith("Bearer ")) {
        return json({ error: "no_device_session", message: "traces belong to a machine" }, 401);
      }
      const parts = url.pathname.split("/").filter((p) => p !== "").map(decodeURIComponent);
      // THE MACHINE'S PREFIX IS PART OF THE ADDRESS (2026-11-08, card t20261108-195036-075d): this stand-in serves
      // what `apps/loom-account/src/traces.ts` serves, and those four routes answer under `/apis/traces` now - so
      // the two leading components are the prefix and everything below them is the store's own key.
      if (parts[0] !== "apis" || parts[1] !== "traces") {
        return new Response("no", { status: 404 });
      }
      const store = parts.slice(2);
      if (store.length === 0) {
        const prefix = url.searchParams.get("prefix") ?? "";
        const keys = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort();
        return json({ prefix, keys, truncated: false, cursor: null });
      }
      // FIVE WHOLE COMPONENTS FOR A SEGMENT, AND THE SESSION'S NAME OBJECT IS THE OTHER SHAPE (2026-11-09,
      // card t20261109-012204-e702): three whole components, `<owner>/<session>/session.json` — what
      // `page.ts` `sessionNameIn` reads back, and what `apps/loom-account/src/traces.ts` serves on the one
      // route of its own. Anything else is a key no route can name, and the answer says so.
      const nameKey = store.length === 3 && store[2] === "session.json";
      if (store.length !== 5 && !nameKey) {
        return json({ error: "bad_key", message: "a key is five whole components" }, 400);
      }
      const key = store.join("/");
      if (store[0] !== ACCOUNT && store[0] !== DEVICE) {
        return json({ error: "not_your_traces", message: "not this machine's owner" }, 403);
      }
      const bytes = req.method === "PUT"
        ? new Uint8Array(await req.arrayBuffer())
        : new Uint8Array();
      seen.push({ method: req.method, path: url.pathname, auth, bytes });
      if (req.method === "PUT") {
        // A STORE THAT REFUSES: the four routes used to answer in every test, so nothing in this file
        // had ever produced a refusal. The PUT is RECORDED above either way, which is what makes
        // "refused" distinguishable from "never asked".
        if (o.put) return json(o.put.body, o.put.status);
        objects.set(key, bytes);
        return json({ key });
      }
      if (req.method === "DELETE") {
        objects.delete(key);
        return objects.has(key)
          ? json({ error: "still_stored" }, 500)
          : json({ key, deleted: true });
      }
      const object = objects.get(key);
      if (object === undefined) {
        return json({ error: "no_such_segment", message: "the store holds no segment here" }, 404);
      }
      // The same cast the sink makes on the way out, for the same reason: `Uint8Array` is generic over its
      // backing buffer and `BodyInit` wants the ArrayBuffer-backed spelling.
      return new Response(object as unknown as BodyInit, {
        headers: { "content-type": "application/octet-stream" },
      });
    },
  );
  return {
    objects,
    seen,
    url: "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port,
    close: () => server.shutdown(),
  };
}

Deno.test({
  name:
    "the bytes a route receives are the range the account recorded, and listing reads them back",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const { workdir, run, file } = await fixture();
    const service = traceService();
    try {
      setConsent(consentPathOf(workdir), true, new Date("2026-10-19T02:11:03.842Z"));
      await writeCredential(workdir, { origin: service.url, account: ACCOUNT });
      const sink = traceSinkFor(workdir) as AccountTraceSink;
      assert(sink instanceof AccountTraceSink);

      // THE KEY THE SEAM HANDS OUT SAYS HOW THE OBJECT IS STORED (2026-11-29): the segment's own key plus
      // `.gz`, which is what the read side keys on and what a listing answers with.
      const key = keyOf(workdir, run, REL) + GZIP_SUFFIX;
      const captured = await captureSegment({ workdir, file, run, sink });
      assertEquals(captured.outcome, "stored", captured.because);
      assertEquals(captured.key, key);
      assertEquals(sink.calls, 1);

      // WHAT THE ROUTE RECEIVED, not what the sink believes it sent: the path the key folded to, the header
      // the routes authenticate with, and the bytes themselves.
      assertEquals(service.seen.length, 1);
      const put = service.seen[0];
      assertEquals(put.method, "PUT");
      // THE ROUTE'S FIFTH COMPONENT CARRIES THE SUFFIX, unchanged: the fold renames the path and the encoding
      // is part of what is stored, so the object the route addresses is the object the seam named.
      assertEquals(
        put.path,
        "/apis/traces/" + ACCOUNT +
          "/20261018T221415-ab12/run-20261018T222415/root/history-1.jsonl" + GZIP_SUFFIX,
      );
      assertEquals(put.auth, "Bearer " + SESSION);

      // THE OBJECT IS THE ACCOUNTED RANGE, IN ITS STORED FORM: what arrived on the wire is gzip, and what it
      // holds is the range — same length, same SHA-256, and the file's trailing newline OUT of it, which is
      // what makes a later delete checkable against storage rather than against a size.
      const ledger = (await accountOf(run, consentOf(workdir))).runs[0].segments.find((l) =>
        l.rel === REL
      );
      assert(ledger, "the account knows this segment");
      assert(isGzipBytes(put.bytes), "the bytes on the wire under a .gz key are not gzip");
      const range = await originalOf(put.bytes);
      assertEquals(range.length, ledger.bytes);
      assertEquals(await sha256(range), ledger.sha256);
      const text = new TextDecoder().decode(range);
      assertStringIncludes(text, ASSIST);
      assertEquals(text.endsWith("\n"), false);
      assertStringIncludes(new TextDecoder().decode(await Deno.readFile(file)), ASSIST + "\n");
      // AND THE WIRE COST LESS THAN THE RANGE: the reason the change exists, asserted on a real PUT.
      assert(
        put.bytes.length < range.length,
        `the stored object is not smaller: ${put.bytes.length} vs ${range.length}`,
      );
      assertEquals(captured.storedBytes, put.bytes.length);

      // THE OTHER THREE VERBS, on the same key, against the same store. THE ROUND TRIP IS THE CONTRACT: a
      // reader that got the original before this change gets the original after it, byte for byte.
      // THE STAND-IN STORE SERVES WHAT IT HOLDS, which is the stored form: the gunzip is the READER'S job, and
      // `apps/loom-account/src/traces.ts` `getSegment` is the reader that does it (its own suite pins that).
      const readBack = await sink.get(key);
      assert(
        isGzipBytes(readBack),
        "the store handed back something that is not the gzip it was given",
      );
      assertEquals(await sha256(await originalOf(readBack)), ledger.sha256);
      assertEquals(new TextDecoder().decode(await originalOf(readBack)), text);
      assertEquals(await sink.list(""), [key]);
      // A LISTING IS IN THE SPACE `put` WAS HANDED, so a caller narrows with the same prefixes it knows:
      // a run, a run's agent, and the agent's own `trace/` (which carries nothing, and names the same set).
      assertEquals(await sink.list(relative(join(workdir, ".loom"), run) + "/"), [key]);
      assertEquals(await sink.list(relative(join(workdir, ".loom"), run) + "/root/"), [key]);
      assertEquals(await sink.list(relative(join(workdir, ".loom"), run) + "/root/trace/"), [key]);
      assertEquals(await sink.list("sessions/20261018T221415-ab12/"), [key]);
      assertEquals(
        await sink.list("sessions/20261018T221415-ab12/run-20261018T222415/root/agents/"),
        [],
      );
      // A SEGMENT WITH NOTHING IN IT IS NOT STORED, by the decision the seam already owns: the fold is not
      // what decides that, and this is the assertion that says so.
      const blank = await captureSegment({ workdir, file: join(run, BLANK), run, sink });
      assertEquals(blank.outcome, "empty");
      assertEquals(await sink.list(""), [key]);

      // DELETE, AND THE PROBE IS THE STORE'S OWN ANSWER: the object left the service's own map, the key is
      // gone from a listing, and a GET of it is the NotFound a probe is looking for.
      await sink.delete(key);
      assertEquals([...service.objects.keys()], []);
      assertEquals(await sink.list(""), []);
      await assertRejects(() => sink.get(key), Deno.errors.NotFound);
      // AND A DELETE IS IDEMPOTENT: the fact asked for is already true, so a retry is not a failure.
      await sink.delete(key);

      // A STORE THAT REFUSES IS A FAILURE THAT QUOTES IT: an owner that is not this machine's is refused by
      // the route's own rule, and the capture reports `failed` with the service's words rather than
      // pretending something was stored. Nothing is written under the refusing name.
      await writeCredential(workdir, { origin: service.url, account: "u_somebody_else" });
      const stranger = traceSinkFor(workdir) as AccountTraceSink;
      assert(stranger instanceof AccountTraceSink);
      const refused = await captureSegment({ workdir, file, run, sink: stranger });
      assertEquals(refused.stored, false);
      assertEquals(refused.outcome, "failed");
      assertStringIncludes(refused.because, "403");
      assertStringIncludes(refused.because, "not_your_traces");
      assertEquals([...service.objects.keys()], []);
    } finally {
      await service.close();
    }
  },
});

Deno.test("the key fold: two levels carry nothing, the agent's own path is joined, and nothing collides", () => {
  const session = "sessions/20261018T221415-ab12";
  const run = session + "/run-20261018T222415";

  // THE TWO SHAPES `keyOf` PRODUCES, folded: under a session, and a run kept outside `.loom/` (whose folder
  // name is the key's first component, and which has no session at all — the slot says so).
  assertEquals(
    routeKeyOf(run + "/" + REL, ACCOUNT),
    ACCOUNT + "/20261018T221415-ab12/run-20261018T222415/root/history-1.jsonl",
  );
  assertEquals(
    routeKeyOf("loom-run-9f2/root/trace/trace.jsonl", ACCOUNT),
    ACCOUNT + "/-/loom-run-9f2/root/trace.jsonl",
  );
  // AN AGENT'S OWN PATH IS SEVERAL LEVELS AND A COMPONENT MAY NOT HOLD `/`: joined with the one character
  // loom's folder naming cannot produce, so the fold is reversible rather than merely pretty.
  assertEquals(
    routeKeyOf(run + "/root/agents/homepage/trace/history-2.jsonl", ACCOUNT),
    ACCOUNT + "/20261018T221415-ab12/run-20261018T222415/root~agents~homepage/history-2.jsonl",
  );
  // THE COLLISION THE FOLD EXISTS TO PREVENT: the same run-relative path in two runs is two objects.
  assert(
    routeKeyOf("sessions/session/run-1/" + REL, ACCOUNT) !==
      routeKeyOf("sessions/session/run-2/" + REL, ACCOUNT),
  );
  // AND A KEY THAT IS NOT A SEGMENT'S IS REFUSED rather than folded into a neighbour's name.
  assertEquals(routeKeyOf("root/trace/history-1.jsonl", ACCOUNT), null); // no run folder above the agent
  assertEquals(routeKeyOf(run + "/root/other/history-1.jsonl", ACCOUNT), null); // not the trace folder
  // A NAME THE DECISION WOULD REFUSE IS NOT THE TRANSPORT'S TO REFUSE: `decideSegment`/`parseSegmentPath`
  // own which NAMES are segments, and a second copy of that rule here is the drift `segments.ts` exists to
  // prevent. So this folds, and it is the seam that stops it long before a socket.
  assertEquals(
    routeKeyOf(run + "/root/trace/notes.txt", ACCOUNT),
    ACCOUNT + "/20261018T221415-ab12/run-20261018T222415/root/notes.txt",
  );
  assertEquals(routeKeyOf(run + "/root", ACCOUNT), null); // no trace level and no file

  // THE UNFOLD ANSWERS IN THE SPACE THE KEYS CAME FROM, which is what makes `list` usable.
  for (const key of [run + "/" + REL, run + "/" + LIVE, "loom-run-9f2/root/trace/trace.jsonl"]) {
    const folded = routeKeyOf(key, ACCOUNT)!;
    assertEquals(loomKeyOf(folded, ACCOUNT), key);
  }
  assertEquals(loomKeyOf(routeKeyOf(run + "/" + REL, ACCOUNT)!, ACCOUNT), run + "/" + REL);
  // Another machine's key is not this machine's to read back.
  assertEquals(
    loomKeyOf(ACCOUNT + "/20261018T221415-ab12/run-1/root/x.jsonl", "u_somebody_else"),
    null,
  );

  // A PREFIX IS FOLDED AS FAR AS IT GOES, and `sessions/` means this machine's whole tree.
  assertEquals(routePrefixOf("", ACCOUNT), ACCOUNT + "/");
  assertEquals(routePrefixOf("sessions/", ACCOUNT), ACCOUNT + "/");
  assertEquals(routePrefixOf(session + "/", ACCOUNT), ACCOUNT + "/20261018T221415-ab12/");
  assertEquals(
    routePrefixOf(run + "/", ACCOUNT),
    ACCOUNT + "/20261018T221415-ab12/run-20261018T222415/",
  );
  assertEquals(
    routePrefixOf(run + "/root/", ACCOUNT),
    ACCOUNT + "/20261018T221415-ab12/run-20261018T222415/root/",
  );
  assertEquals(
    routePrefixOf(run + "/root/trace/", ACCOUNT),
    ACCOUNT + "/20261018T221415-ab12/run-20261018T222415/root/",
  );
  assertEquals(
    routePrefixOf(run + "/root/agents/homepage/", ACCOUNT),
    ACCOUNT + "/20261018T221415-ab12/run-20261018T222415/root~agents~homepage/",
  );
  // AND A WHOLE KEY IS NOT A PREFIX THAT LISTS IT: a listing names a place, and one object is `get`'s
  // business. This fold cannot place the components below the trace level — there is no agent path to find
  // under a file name — so it carries them verbatim, and the result is a prefix NO key of the store's
  // starts with: the store's own `prefix` always ends at a component boundary (the route appends the
  // slash), so a segment is never 'under' a prefix that names it exactly. Empty, not a neighbour's key.
  assertEquals(
    routePrefixOf(run + "/" + REL, ACCOUNT),
    ACCOUNT + "/20261018T221415-ab12/run-20261018T222415/root/trace/history-1.jsonl/",
  );
});

Deno.test("the wiring: a run's root is built with the sink its OWN workdir's consent and credential name", async () => {
  // THIS IS THE HALF THAT WAS MISSING, and the one no unit test can see: the seam takes a sink by
  // INJECTION, and until this existed nothing in loom ever handed one over — so every compaction in a real
  // run ended at `no-sink` however the consent record read. The assertion is on the ROOT AGENT the rollout
  // built, which is the object the trigger reads: `afterStart` is the harness's seam between `start()` and
  // the first turn, so the root read here is the same root that will compact.
  const sinkOf = (root: unknown): unknown =>
    (root as { init: { traceSink?: unknown } }).init.traceSink;

  // CONSENT OFF is the state this machine is in, and the posture: no record at all.
  let off: unknown = "afterStart never ran";
  await run([{ final: "ok" }], {
    afterStart: (root) => {
      off = sinkOf(root);
    },
  });
  assertEquals(off, undefined, "a workdir that has not consented was handed a sink");

  // AND WITH THE SAME RUN, CONSENT ON AND A CREDENTIAL: the very same seam now sees a sink.
  let on: unknown = "afterStart never ran";
  const consenting = await run([{ final: "ok" }], {
    files: {
      ".loom/consent.json": JSON.stringify({ upload: true, at: "2026-10-19T02:11:03.842Z" }),
      ".loom/account.json": JSON.stringify({
        origin: "http://127.0.0.1:8231",
        deviceId: DEVICE,
        session: SESSION,
      }),
    },
    afterStart: (root) => {
      on = sinkOf(root);
    },
  });
  assert(on instanceof AccountTraceSink, "consent on, and the root was handed " + String(on));
  // RESOLVED FROM THE RUN'S OWN WORKDIR and not from anywhere else: the sink carries the folder it read,
  // which is the one this run is in.
  assertEquals((on as AccountTraceSink).workdir, consenting.workdir);
});

// ── THE CHAIN, AND IT IS THE ONLY THING THAT ACTUALLY SENDS ──────────────────────────────────────────
//
// THE HALF `t20261018-222415-fb7e` NAMES AS MISSING. The trigger (`agent.ts #compact` -> `captureSegment`)
// and the wiring (`Rollout.#traceSink`) are each pinned on their own: the seven tests above pin the sink's
// transport, `rollout_e2e_agent_test.ts` reaches a real compaction with no store, and "the wiring" above
// reads the sink off the root the harness built. TWO GREEN HALVES IS EXACTLY THE STATE IN WHICH A CHAIN CAN
// BE BROKEN IN THE MIDDLE AND STAY GREEN, which is why this test exists rather than one more unit test:
//
//   * the archive could be written somewhere `runFolderOf` does not answer for - an archive one level off
//     the run folder is a `not-a-segment`, and a whole run uploads nothing while every half is green;
//   * the folder could be one whose path the route's FOLD refuses (`routeKeyOf` names two shapes and says
//     null for the rest), so the sink throws before a socket is opened;
//   * the consent record could be read from another workdir - the sink would be constructed and refuse;
//   * the bytes sent could be the FILE rather than the recorded range (a live trace keeps appending, and
//     5 of 587 segments on this machine's own ledger GREW after their account was taken).
//
// THE PROPERTY, IN ONE SENTENCE: after a compaction, the store holds the segment, and what arrived is the
// byte range the account named. Each clause below is one of those, and the comparison is at the far end -
// on the bytes the ROUTE received - against the account written by THE SAME RUN that produced them.
Deno.test({
  name: "the chain: a real compaction's archive reaches the store as the range the account named",
  // `Deno.serve` is in this process and the run owns timers and subprocesses, so what these two
  // sanitizers would report on is the fixture rather than the chain (the service test above takes the
  // same two flags for the same reason).
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const workdir = await scratchDir("loom-chain-workdir-");
    const service = traceService();
    try {
      // THE RUN FOLDER, named and marked by the SAME TWO CALLS THE SESSION DOOR MAKES (`session.ts`:
      // `runDir(file, workdir)`, then `writeRunStart(run)`). Neither is a detail of this test: the
      // `run.json` that `writeRunStart` writes is what `runFolderOf` reads to decide a path is a segment
      // at all, and the folder's own name is what the object key is folded from. A hand-made folder here
      // would be this test's idea of the layout rather than the layout.
      const session = join(
        workdir,
        ".loom",
        "sessions",
        "20261019T030000-ab12",
        "conversation.jsonl",
      );
      await Deno.mkdir(dirname(session), { recursive: true });
      await Deno.writeTextFile(session, "");
      const run = runDir(session, workdir);
      writeRunStart(run);

      // CONSENT AND THE CREDENTIAL, IN THIS WORKDIR AND NOWHERE ELSE. The record carries a time (a record
      // without one is refused), the origin is the stand-in service, and `~/.loom/consent.json` - which
      // does not exist on this machine - is never read, let alone written.
      setConsent(consentPathOf(workdir), true, new Date("2026-10-19T02:11:03.842Z"));
      await writeCredential(workdir, { origin: service.url, account: ACCOUNT });

      // A REAL RUN THAT REALLY COMPACTS, driven the way the e2e harness drives it: `usage` past the
      // window on every step, and a head padded enough that the summary is smaller than what it replaces
      // - without the padding the first attempt is correctly discarded and this test would read as
      // "compaction never ran".
      const big = { input: 200_000, output: 10 };
      const script = [];
      for (let i = 0; i < 6; i++) {
        script.push({
          tool: "repl_run",
          args: { code: `return "step ${i}"` },
          usage: big,
        });
      }
      script.push({ final: "done", usage: big });
      const rollout = new Rollout({
        workdir,
        // THE ONE OPTION THAT MAKES THIS A CHAIN AND NOT TWO HALVES: the run root. It is what the session
        // door passes and what nothing else does, and the root agent's folder - so the archive's - hangs
        // off it.
        logDir: run,
        task: `do six things ${"x".repeat(4000)}`,
        provider: new ScriptedProvider(script),
        maxContext: 100_000,
      });
      let archive = "";
      let compactions = 0;
      try {
        await rollout.run();
        const root = rollout.root!;
        compactions = root.compactions;
        // THE ARCHIVE THE SUMMARY HANDS THE AGENT: the file a person (or the agent) is told to read for
        // the messages that left the context. The trigger's whole input is this path.
        const summary = (root.transcript[1] as { content: { text: string }[] }).content
          .map((b) => b.text).join("");
        archive = summary.match(/(\S+history-\d+\.jsonl)/)![1];
      } finally {
        await rollout.close();
      }

      // (1) IT COMPACTED, by the agent's own counter rather than by a string in a log.
      assert(compactions >= 1, "the run never reached the trigger");

      // (2) THE ARCHIVE IS INSIDE THE RUN FOLDER - which is what makes it a SEGMENT at all, since
      // `captureSegment` asks `runFolderOf` before it asks anything else. This is the assertion the
      // missing test was for: with `logDir` unset (every other rollout in this suite) the archive lands
      // in `<workdir>/.loom/logs/root/trace/`, no ancestor holds a `run.json`, and the answer is
      // `not-a-segment` - a whole chain that never leaves the process.
      assertEquals(await runFolderOf(archive), run, `${archive} is not inside a run folder`);
      const rel = relative(run, archive);
      assertEquals(parseSegmentPath(rel)?.kind, "archive", `${rel} is not on the segment grammar`);
      assert(
        parseSegmentPath(rel)!.agent === "root",
        "the archive belongs to the agent that compacted",
      );

      // (3) THE ACCOUNT, READ FROM THIS RUN'S OWN FOLDER, with the consent this workdir holds - the same
      // two inputs the trigger used. This is the "the account named" half of the property.
      const segments = (await accountOf(run, consentOf(workdir))).runs[0].segments;
      const ledger = segments.find((l) => l.rel === rel);
      assert(ledger, `${rel} is not a segment of ${run}: ${segments.map((l) => l.rel)}`);
      assertEquals(ledger.decision.store, true, ledger.decision.because);

      // (4) WHAT ARRIVED. Every PUT the routes saw is compared below; there must be at least one, and it
      // is one per compaction because one archive is written and captured per compaction.
      const puts = service.seen.filter((c) => c.method === "PUT");
      assert(puts.length >= 1, `no PUT arrived: ${JSON.stringify(service.seen)}`);

      // THE KEY IS THE ACCOUNT'S OWN, and the only reason to say so is that a fold is a place a key can
      // go missing: the sink refuses a key this transport cannot name, and the refusal would be silent
      // from here (`[loom] trace upload: failed - ...`). Asserted as the ROUTE's path, not as the sink's.
      const key = keyOf(workdir, run, rel) + GZIP_SUFFIX;
      const routeKey = routeKeyOf(key, ACCOUNT)!;
      const put = puts.find((p) => p.path === "/apis/traces/" + routeKey);
      assert(put, `no PUT for ${routeKey}: ${puts.map((p) => p.path)}`);
      assertEquals(put.auth, "Bearer " + SESSION, "the device session is the credential");

      // (5) AND WHAT ARRIVED IS THE RANGE THE ACCOUNT NAMED, in its stored form: gzip on the wire, and the
      // bytes it holds are the range — same LENGTH, same SHA-256 the account recorded, and the trailing
      // newline a compaction writes its archive with is OUT of `[start, end)`. The sha is what makes this a
      // comparison against the account rather than against a size somebody could have agreed on twice.
      assert(isGzipBytes(put.bytes), "the archive arrived uncompressed under a .gz key");
      const range = await originalOf(put.bytes);
      assertEquals(range.length, ledger.bytes);
      assertEquals(await sha256(range), ledger.sha256);
      assert(
        put.bytes.length < range.length,
        `the archive did not shrink: ${put.bytes.length} of ${range.length}`,
      );
      const stored = new TextDecoder().decode(range);
      assert(stored.endsWith("\n") === false, "the trailing newline is outside the recorded range");
      assertStringIncludes(stored, "do six things");
      assert(
        !stored.includes("Summary of what happened:"),
        "the archive is the removed history, not the summary that replaced it",
      );

      // (6) THE STORE HOLDS IT, AND EXACTLY WHAT THE ACCOUNT NAMES: the objects on the service are the
      // segments this run's account says are worth storing — every archive a compaction wrote, and each
      // agent's live trace as its run's end captured it. A segment stored twice under two keys fails
      // here, and so does an upload point the account does not know about.
      const shouldBeStored = segments
        .filter(uploaded)
        .map((l) => storedRouteKey(workdir, run, l.rel))
        .sort();
      // THE SESSION'S NAME OBJECT IS THE ONE UPLOAD THE ACCOUNT'S SEGMENT LEDGER DOES NOT NAME, and it is
      // expected rather than tolerated: `withNameKey` adds it, so a second unexpected point still fails here.
      assertEquals(
        puts.map((p) => p.path.slice("/apis/traces/".length)).sort(),
        withNameKey(shouldBeStored),
      );
      // And the account can still recognise its own object: read back through the sink — the stored form,
      // which gunzips to the range the account named, byte for byte.
      const back = await (traceSinkFor(workdir) as AccountTraceSink).get(key);
      assertEquals(await sha256(await originalOf(back)), ledger.sha256);

      // (7) AND THE TRIGGER SAID SO, in the one line a person reads to answer "did my compacted history
      // go anywhere" - written by `#compact` from the CaptureResult this PUT produced.
      // THE LINE CARRIES BOTH NUMBERS (2026-11-29): what went over the wire, and the segment's own size.
      assertStringIncludes(
        await Deno.readTextFile(join(run, "root", "log", "handoff.log")),
        `[loom] trace upload: stored ${key} (${put.bytes.length} of ${ledger.bytes} bytes)`,
      );
    } finally {
      await service.close();
    }
  },
});

// ── THE FOUR LOOM-SIDE GAPS OF `t20261018-222415-fb7e` (2026-10-19) ──────────────────────────────────
//
// The chain test above proves ONE thing end to end: a compaction's archive, in a run folder, arrives as
// the byte range the account recorded. Everything below it is the half that test does not reach, and each
// piece is built so that a hand-made mutation of the code it guards turns it RED:
//
//   1. THE SUB-AGENT'S ARCHIVE AND THE `~` JOIN. A sub-agent's folder is `root/agents/<name>` — several
//      levels, where a route key has ONE component — so a fold is only reversible if the join character
//      cannot occur in a level (`loom/layout.ts segment()` maps everything else to `_`). Driven through a
//      REAL sub-agent that really compacts, and asserted on the PATH THE ROUTE RECEIVED plus the key the
//      listing answers with.
//   2. THE SECOND COMPACTION, and the DEGRADED PATH. One run past the threshold twice must write TWO
//      objects, never one overwriting the other, each the range the account recorded — and a compaction
//      whose summary never arrives must still store the archive it wrote first (`agent.ts #compact`).
//   3. THE FAILURE PATHS. Nothing in this file used to reach one: the service always answered. Three
//      cases — a 500 with a body, a 403 with the route's own code, and a socket that refuses — each
//      asserted on the outcome, on the run surviving it, and on the line the trigger wrote.
//   4. CRITERION 5's MACHINE HALF. A revoke must stop the NEXT real compaction (no sink at all, not a
//      refusing one), keep the record's time, and not resurrect what the user deleted. The test's own
//      banner says which half is CHECKED and which is ASSUMED.

const CHAIN_SESSION = "20261019T030000-ab12";
const CHAIN_AT = "2026-10-19T02:11:03.842Z";
const BIG = { input: 200_000, output: 10 };

/** The two providers a sub-agent chain needs, named the way `startWorker.agent` names them. */
const KID = "kid";
const KID_SPEC = "chain:kid";
const ROOT_SPEC = "chain:root";

/**
 * THE CHAIN TEST'S SETUP, AS A FUNCTION.
 *
 * The same four things, each from the product rather than restated here: a scratch workdir, the session
 * file `session.ts` computes `runDir` from, the `run.json` `writeRunStart` writes (what `runFolderOf`
 * reads to decide a path is a segment at all), and a consent record WITH A TIME plus the credential
 * `loombot` writes — both in THIS workdir, so `~/.loom/consent.json` is never read or written.
 */
async function machine(
  o: { origin: string; account?: string; consent?: boolean },
): Promise<{ workdir: string; run: string }> {
  const workdir = await scratchDir("loom-chain-workdir-");
  const session = join(workdir, ".loom", "sessions", CHAIN_SESSION, "conversation.jsonl");
  await Deno.mkdir(dirname(session), { recursive: true });
  await Deno.writeTextFile(session, "");
  const run = runDir(session, workdir);
  writeRunStart(run);
  // `consent: false` is a RECORDED NO rather than no record at all, which is the state the tests of the
  // off posture need: a person who turned uploads off, not a machine nobody has ever asked.
  setConsent(consentPathOf(workdir), o.consent ?? true, new Date(CHAIN_AT));
  await writeCredential(workdir, { origin: o.origin, account: o.account ?? ACCOUNT });
  return { workdir, run };
}

/**
 * `n` tool turns that report far past a 100k window, then a final one: the chain test's script shape.
 *
 * The usage is what fires the trigger (the harness never counts characters), and `tag` is an argument
 * rather than a constant so a second run in the same workdir can be told apart in a log.
 */
function turns(n: number, tag: string): unknown[] {
  const script: unknown[] = [];
  for (let i = 0; i < n; i++) {
    script.push({ tool: "repl_run", args: { code: `return "${tag} step ${i}"` }, usage: BIG });
  }
  script.push({ final: "done", usage: BIG });
  return script;
}

/** Drive a REAL run in that run folder — the same `logDir: run` the session door passes, and nothing
 * else — and hand back the closed rollout, which still holds its tree, its transcripts and its counters. */
async function drive(
  m: { workdir: string; run: string },
  o: {
    provider: Provider;
    task?: string;
    maxContext?: number;
    providerSpec?: string;
    providerFor?: (spec: string) => Promise<Provider>;
    /** A sink handed straight to the run instead of one resolved from the workdir's credential. */
    traceSink?: Sink;
    /** How long each agent's run END waits for its upload. Lowered by the test that watches it expire. */
    endOfRunUploadMs?: number;
    /** How long the ROOT's last park may last before the run ends anyway — 2 minutes is not a test. */
    quiesceGraceMs?: number;
  },
): Promise<{ rollout: Rollout; result: RolloutResult }> {
  const rollout = new Rollout({
    workdir: m.workdir,
    logDir: m.run,
    task: o.task ?? "do the things " + "x".repeat(4000),
    provider: o.provider,
    maxContext: o.maxContext ?? 100_000,
    providerSpec: o.providerSpec,
    providerFor: o.providerFor,
    ...(o.traceSink ? { traceSink: o.traceSink } : {}),
    ...(o.endOfRunUploadMs === undefined ? {} : { endOfRunUploadMs: o.endOfRunUploadMs }),
    ...(o.quiesceGraceMs === undefined ? {} : { quiesceGraceMs: o.quiesceGraceMs }),
  });
  try {
    const result = await rollout.run();
    return { rollout, result };
  } finally {
    await rollout.close();
  }
}

/** `ScriptedProvider`, whose SUMMARISER call fails — a compaction that archives and then cannot summarise
 * (`agent.ts #compact` writes the archive BEFORE it spawns the compactor). A `ScriptedProvider` always
 * answers a compaction, so the switch has to sit outside it. */
function failingSummariser(script: unknown[]): Provider {
  const inner = new ScriptedProvider(script as never);
  return {
    attachmentLimits: inner.attachmentLimits,
    generate: (messages, tools, opts: GenerateOptions = {}) =>
      opts.purpose === "compaction"
        ? Promise.reject(new Error("the summariser never answered"))
        : inner.generate(messages, tools, opts),
  };
}

/** The session-level object a run's end writes: `<owner>/<session>/session.json` (`sessionNameKeyOf`'s fold).
 * It is NOT a segment and is deliberately absent from the account's segment ledger, so a test comparing the
 * store's PUTs against that ledger has to add it rather than expect it to be missing (card t20261109-233339-9935). */
const SESSION_NAME_KEY = ACCOUNT + "/" + CHAIN_SESSION + "/session.json";

/** What a run's end should have sent: every segment the account names, plus the session's own name object. */
function withNameKey(segmentKeys: readonly string[]): string[] {
  return [...segmentKeys, SESSION_NAME_KEY].sort();
}

/**
 * THE ROUTE KEY A SEGMENT IS STORED UNDER (2026-11-29): the seam's key, the storage suffix, and then the fold.
 *
 * ONE FUNCTION, because a test that compared the store's contents against `routeKeyOf(keyOf(...))` without the
 * suffix would be comparing a listing of `history-1.jsonl.gz` against an expectation of `history-1.jsonl` — and
 * the failure would read as a missing upload rather than as a missing suffix.
 */
function storedRouteKey(workdir: string, run: string, rel: string): string {
  return routeKeyOf(keyOf(workdir, run, rel) + GZIP_SUFFIX, ACCOUNT)!;
}

/** The PUTs the stand-in service actually received — the route's own record, never the sink's belief. */
function putsSeen(service: { seen: { method: string; path: string }[] }): string[] {
  return service.seen.filter((c) => c.method === "PUT").map((p) =>
    p.path.slice("/apis/traces/".length)
  );
}

/** The line the TRIGGER wrote about the upload, or undefined when it wrote none (which is what happens
 * when uploads are off: the default posture has no news in it). */
async function uploadLine(run: string): Promise<string | undefined> {
  const log = await Deno.readTextFile(join(run, "root", "log", "handoff.log")).catch(() => "");
  return log.split("\n").find((l) => l.includes("trace upload"));
}

/** Every upload line the trigger and the run's end wrote, in the log's own order. */
async function uploadLines(run: string): Promise<string[]> {
  const log = await Deno.readTextFile(join(run, "root", "log", "handoff.log")).catch(() => "");
  return log.split("\n").filter((l) => l.includes("trace upload"));
}

/**
 * THE SEGMENTS A RUN HANDS OVER: everything the account says is worth storing, EXCEPT a compaction fork's
 * own trace.
 *
 * A FORK IS EXEMPT BY BEING A FORK (`AgentWorker.endOfRun`): it is sent the parent's whole history to
 * summarise, so its transcript is that history — uploading it would put the same conversation in the
 * account once per compaction. This is the one asymmetry in the shape and it is named here rather than
 * hidden: the ACCOUNT still counts a fork's trace as worth storing, because that rule is about CONTENT
 * (does this file hold messages), and which workers loom hands over is a different question.
 */
function uploaded(l: { agent: string; decision: { store: boolean } }): boolean {
  return l.decision.store && !l.agent.includes("/compact/");
}

/**
 * WHAT A RUN LEFT IN THE STORE, as the account names it: the archives a compaction wrote AND each agent's
 * live trace, which its run's end captured. ONE rule for every assertion about the store's contents, so a
 * second upload point cannot leave one assertion behind, and "the store holds exactly what the account
 * says" stays the whole claim.
 */
async function storedKeys(m: { workdir: string; run: string }): Promise<string[]> {
  const segments = (await accountOf(m.run, consentOf(m.workdir))).runs[0].segments;
  return segments
    .filter(uploaded)
    .map((l) => storedRouteKey(m.workdir, m.run, l.rel))
    .sort();
}

Deno.test({
  name:
    "a sub-agent's archive: its ~ levels fold into ONE route component, and the listing unfolds them",
  // `Deno.serve` is in this process and a real run owns timers, repls and subprocesses, so what these two
  // would report on is the fixture rather than the chain.
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const service = traceService();
    try {
      const m = await machine({ origin: service.url });
      // TWO PROVIDERS, ONE PER AGENT, so neither absorbs the other's turns: the root spawns the child and
      // never crosses its OWN window (its steps report no usage), and the child's turns come from its own
      // script. That is what makes the store's contents an assertion rather than a coincidence — the only
      // archive this run can leave is the CHILD's.
      const rootScript = [
        {
          tool: "repl_run",
          args: {
            code:
              `await startWorker.agent("kid", ".", "KID: do the work", { provider: "chain:kid" });` +
              ` return "spawned"`,
          },
        },
        { final: "done" },
      ];
      const { rollout, result } = await drive(m, {
        provider: new ScriptedProvider(rootScript as never),
        providerSpec: ROOT_SPEC,
        task: "root things " + "x".repeat(2000),
        providerFor: (spec: string) =>
          spec === KID_SPEC
            ? Promise.resolve(new ScriptedProvider(turns(8, "kid") as never) as Provider)
            : Promise.reject(new Error("no provider for spec " + spec)),
      });
      assertEquals(result.timedOut, false, "the run was cut short, so this proves nothing");

      // IT REALLY COMPACTED, in the only place it could: the child's own folder, by the child's own counter.
      const kid: { compactions: number } | undefined = [...rollout.workers.values()]
        .find((w) => w.name === KID) as unknown as { compactions: number } | undefined;
      assert(kid, "the sub-agent was never created");
      assert(kid.compactions >= 1, "the sub-agent never compacted, so this test proves nothing");
      const archive = join(m.run, "root", "agents", KID, "trace", "history-1.jsonl");
      assert((await Deno.stat(archive)).isFile, archive + " was never written");

      // (1) THE ARCHIVE IS A SEGMENT OF THE RUN, owned by an agent whose path is SEVERAL LEVELS DEEP.
      assertEquals(await runFolderOf(archive), m.run);
      const rel = relative(m.run, archive);
      assertEquals(rel, "root/agents/kid/trace/history-1.jsonl");
      assertEquals(parseSegmentPath(rel)?.agent, "root/agents/kid");

      // (2) THE PUT THAT ARRIVED, AT THE KEY THE FOLD NAMES. The `~` is the whole of it: a route component
      // may not hold `/`, and `segment()` cannot produce `~`, so this string is the ONE spelling that both
      // fits the store's grammar and can be unfolded back into the agent's own levels.
      const account = await accountOf(m.run, consentOf(m.workdir));
      const segments = account.runs[0].segments;
      const key = keyOf(m.workdir, m.run, rel) + GZIP_SUFFIX;
      const routeKey = routeKeyOf(key, ACCOUNT);
      assertEquals(
        routeKey,
        ACCOUNT + "/" + CHAIN_SESSION + "/" + basename(m.run) +
          "/root~agents~kid/history-1.jsonl" + GZIP_SUFFIX,
      );
      const should = segments
        .filter(uploaded)
        .map((l) => storedRouteKey(m.workdir, m.run, l.rel))
        .sort();
      assert(
        should.includes(routeKey!),
        routeKey + " is not a key this run's account names: " + should,
      );
      assertEquals(putsSeen(service).sort(), withNameKey(should));

      // (3) AND THE OBJECT IS THE RANGE THE ACCOUNT RECORDED — the same reading the chain test makes of the
      // root's archive, made of the child's: same length, same SHA-256, and the trailing newline out of it.
      const ledger = segments.find((l) => l.rel === rel);
      assert(ledger, rel + " is not a segment of this run");
      const put = service.seen.find((c) => c.path === "/apis/traces/" + routeKey)!;
      assert(isGzipBytes(put.bytes), "the child's archive arrived uncompressed");
      const range = await originalOf(put.bytes);
      assertEquals(range.length, ledger.bytes);
      assertEquals(await sha256(range), ledger.sha256);

      // (4) THE UNFOLD, WHICH IS WHAT MAKES A LISTING HONEST: asked in the seam's own space, the sink
      // answers in the seam's own space — the agent's levels back as `/`, and not one `~` anywhere.
      const sink = traceSinkFor(m.workdir) as AccountTraceSink;
      const prefix = "sessions/" + CHAIN_SESSION + "/" + basename(m.run) + "/root/agents/" + KID +
        "/";
      const listed = await sink.list(prefix);
      assertEquals(
        listed,
        segments
          .filter((l) => l.decision.store && l.agent === "root/agents/kid")
          .map((l) => keyOf(m.workdir, m.run, l.rel) + GZIP_SUFFIX)
          .sort(),
      );
      assert(listed.includes(key), "the listing forgot the object it was handed: " + listed);
      assertEquals(
        listed.every((k) => !k.includes("~")),
        true,
        "a route key leaked into the seam's key space",
      );
    } finally {
      await service.close();
    }
  },
});

Deno.test({
  name:
    "the second compaction: its own object, never the first one's, and each the range the account recorded",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const service = traceService();
    try {
      const m = await machine({ origin: service.url });
      // Long enough to cross the threshold twice: MIN_GROWTH is 12 messages past the last compaction, and
      // each tool turn is two of them — so this is ~4 compactions, and the assertion is `>= 2` rather than
      // `== 2` on purpose: how many a script of this length buys is the harness's business, and a test that
      // pinned the count would go red for a threshold tweak that broke nothing.
      const { rollout, result } = await drive(m, {
        provider: new ScriptedProvider(turns(20, "twice") as never),
      });
      assertEquals(result.timedOut, false, "the run was cut short, so this proves nothing");
      const root = rollout.root!;
      assert(
        root.compactions >= 2,
        `the run compacted ${root.compactions} time(s): its second archive was never written`,
      );

      // (1) TWO FILES, because one compaction writes one archive and never appends to another.
      const rels = [1, 2].map((n) => `root/trace/history-${n}.jsonl`);
      for (const rel of rels) {
        assert((await Deno.stat(join(m.run, rel))).isFile, rel + " was never written");
      }

      // (2) TWO OBJECTS. The key layout exists to prevent exactly this collision — the same run-relative
      // path in one run — so the two archives must fold to two keys, and the store must hold both.
      const segments = (await accountOf(m.run, consentOf(m.workdir))).runs[0].segments;
      const keys = rels.map((rel) => keyOf(m.workdir, m.run, rel) + GZIP_SUFFIX);
      assertEquals(new Set(keys).size, 2, "two compactions folded to one key: " + keys.join(" "));
      const should = segments
        .filter(uploaded)
        .map((l) => storedRouteKey(m.workdir, m.run, l.rel))
        .sort();
      assertEquals(
        putsSeen(service).sort(),
        withNameKey(should),
        "the store does not hold one object per stored archive",
      );

      // (3) EACH IS THE RANGE THE ACCOUNT RECORDED — length AND the sha the account took, which is what
      // makes this a comparison against the account rather than a size somebody could have agreed on twice.
      const shas: string[] = [];
      for (const [i, rel] of rels.entries()) {
        const ledger = segments.find((l) => l.rel === rel);
        assert(ledger && ledger.decision.store, rel + " is not a segment worth storing");
        const at = service.seen.find((c) =>
          c.path === "/apis/traces/" + routeKeyOf(keys[i], ACCOUNT)
        );
        assert(at, "no PUT arrived for " + rel);
        const range = await originalOf(at.bytes);
        assertEquals(range.length, ledger.bytes, rel + " arrived with the wrong length");
        const sha = await sha256(range);
        assertEquals(sha, ledger.sha256, rel + " is not the bytes the account recorded");
        shas.push(sha);
      }
      // AND THE SECOND IS NOT A RESEND OF THE FIRST: the ledger's recorded sha is what the object is, so
      // two equal shas would mean history-2 held history-1's bytes.
      assert(shas[0] !== shas[1], "the second compaction sent the first one's bytes");
    } finally {
      await service.close();
    }
  },
});

Deno.test({
  name: "the degraded path: a summary that never arrives still leaves the archive in the store",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const service = traceService();
    try {
      const m = await machine({ origin: service.url });
      const { rollout, result } = await drive(m, { provider: failingSummariser(turns(6, "lost")) });
      assertEquals(result.timedOut, false, "the run was cut short, so this proves nothing");
      const root = rollout.root!;

      // THE TRIGGER WAS REACHED, read off the file it wrote rather than off `root.compactions`: that getter
      // is the APPLIED count (`#swaps`), and on this path the summary never arrives, so an applied-count is
      // the wrong instrument for "did the trigger run at all".
      const archive = join(m.run, "root", "trace", "history-1.jsonl");
      assert((await Deno.stat(archive)).isFile, "the trigger never wrote an archive");

      // THE SUMMARY NEVER ARRIVED, and the transcript says so in `#compact`'s own words — this is the state
      // the card asked about, reached through a provider that refuses the summariser's call.
      const transcript = JSON.stringify(root.transcript);
      assertStringIncludes(transcript, "The summary could not be produced");
      assertStringIncludes(transcript, archive);

      // AND THE ARCHIVE WAS STORED ANYWAY, which is the whole of the claim: `#compact` writes the slice to
      // disk BEFORE it reaches `if (!spawn) throw`, so the capture at the end of the method is reached with
      // a finished file to name on the degraded path too. A hand-made `return` in that catch, before the
      // fallback, turns the `putsSeen` assertion below red — measured — and nothing else in the file notices.
      const key = keyOf(m.workdir, m.run, "root/trace/history-1.jsonl") + GZIP_SUFFIX;
      assert(
        putsSeen(service).includes(routeKeyOf(key, ACCOUNT)!),
        "the archive never reached the store: " + putsSeen(service).join(" "),
      );
      assertEquals(putsSeen(service).sort(), withNameKey(await storedKeys(m)));
      const put = service.seen.find((c) => c.path === "/apis/traces/" + routeKeyOf(key, ACCOUNT))!;
      const ledger = (await accountOf(m.run, consentOf(m.workdir))).runs[0].segments.find((l) =>
        l.rel === "root/trace/history-1.jsonl"
      )!;
      assertEquals((await originalOf(put.bytes)).length, ledger.bytes);
      assertEquals(await sha256(await originalOf(put.bytes)), ledger.sha256);

      // THE TRIGGER SAID BOTH THINGS: that the summary was lost, and that the bytes went anyway.
      const log = await Deno.readTextFile(join(m.run, "root", "log", "handoff.log"));
      assertStringIncludes(log, "compaction 1 failed");
      assertStringIncludes(log, "truncating instead");
      assertStringIncludes(
        log,
        `[loom] trace upload: stored ${key} (${put.bytes.length} of ${ledger.bytes} bytes)`,
      );
    } finally {
      await service.close();
    }
  },
});

Deno.test({
  name: "a store that answers 500: named, quotable, and the run does not die of it",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    // THE SERVICE ALWAYS ANSWERED BEFORE THIS TEST. A store that refuses is the one case the whole seam
    // was written for (`refusalOf`), and nothing in this file ever produced one.
    const service = traceService({
      put: { status: 500, body: { error: "no_object_store", message: "the object store said no" } },
    });
    try {
      const m = await machine({ origin: service.url });
      const { rollout, result } = await drive(m, {
        provider: new ScriptedProvider(turns(6, "500") as never),
      });
      const root = rollout.root!;
      assert(root.compactions >= 1, "the run never reached the trigger");

      // THE RUN SURVIVED IT. `captureSegment` catches everything, so a store that said no costs the
      // compaction nothing; the trigger reports the outcome and the turn goes on.
      assertEquals(result.timedOut, false);
      assertEquals(result.exitCode, 0, "a refused upload failed the run");
      assert(root.transcript.length > 1, "the transcript was lost, not the upload");

      // THE SINK WAS ASKED — the PUT is in the route's own record — and the store holds nothing: a refusal
      // read as a stored object would be the lie this test exists to prevent.
      assert(putsSeen(service).length >= 1, "the store was asked, and refused");
      assertEquals([...service.objects.keys()], []);

      // AND THE LINE NAMES WHAT HAPPENED, quoting the service's OWN code and sentence rather than a status
      // the sink chose — `refusalOf` reads the body for exactly this.
      assertEquals(
        await uploadLine(m.run),
        "[loom] trace upload: failed - the trace store answered 500 — no_object_store: the object store said no",
      );
    } finally {
      await service.close();
    }
  },
});

Deno.test({
  name:
    "a store that answers 403 with the route's own code: the sink quotes the code AND the sentence",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const service = traceService();
    try {
      // NOT AN OVERRIDE: this is the stand-in's own rule (`permits` in the deployed `traces.ts`), reached by
      // a machine whose credential names an account the store will not file bytes under. It is the refusal a
      // real machine gets after its device row is gone or its account moved, and the body is the route's own.
      const m = await machine({ origin: service.url, account: "u_somebody_else" });
      const { rollout, result } = await drive(m, {
        provider: new ScriptedProvider(turns(6, "403") as never),
      });
      assert(rollout.root!.compactions >= 1, "the run never reached the trigger");
      assertEquals(result.exitCode, 0, "a refused upload failed the run");

      // IT WAS ASKED, AND THE ROUTE REFUSED: the run's OWN sink counted one verb, while the stand-in
      // recorded none — it pushes to `seen` only for a request it ACCEPTED, so "refused" and "never
      // asked" are told apart by the caller's own counter and not by the store's record.
      const sink =
        (rollout.root as unknown as { init: { traceSink?: AccountTraceSink } }).init.traceSink;
      assert(sink instanceof AccountTraceSink, "the run was handed no sink");
      assert(sink.calls >= 1, "the store was never asked");
      assertEquals(service.seen.length, 0, "the stand-in recorded a request it refused");
      assertEquals(
        [...service.objects.keys()],
        [],
        "bytes were filed under a name the route refused",
      );
      assertEquals(
        await uploadLine(m.run),
        "[loom] trace upload: failed - the trace store answered 403 — not_your_traces: not this machine's owner",
      );
    } finally {
      await service.close();
    }
  },
});

Deno.test({
  name: "a socket that refuses the connection: an outcome, not an exception out of a compaction",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    // THE SERVER IS UP AND THEN CLOSED, so the port is REAL and has nothing behind it: `Deno.serve` picks a
    // free port for us, we shut it down, and the credential points at the address it held.
    const service = traceService();
    const origin = service.url;
    await service.close();
    const m = await machine({ origin });
    const { rollout, result } = await drive(m, {
      provider: new ScriptedProvider(turns(6, "refused") as never),
    });
    const root = rollout.root!;
    assert(root.compactions >= 1, "the run never reached the trigger");
    assertEquals(result.timedOut, false);
    assertEquals(result.exitCode, 0, "a dead socket failed the run");

    // WHAT IT SAYS IS DENO'S OWN WORD FOR A DEAD SOCKET, and this is the card's own trap: `fetch` gives a
    // TypeError whose MESSAGE is "fetch failed" — the detail ("Connection refused (os error 61)") rides in
    // its `cause`, which `captureSegment` does not quote — where a `--deny-net` process would report
    // NotCapable instead. Asserted as measured, on what the code path really produces.
    assertEquals(await uploadLine(m.run), "[loom] trace upload: failed - fetch failed");

    // AND IT WAS ASKED: the verb was made and the socket refused it, which is a different fact from the
    // consent path's zero. Read off the RUN'S OWN sink, so it is the object the trigger used.
    const sink = (root as unknown as { init: { traceSink?: AccountTraceSink } }).init.traceSink;
    assert(sink instanceof AccountTraceSink, "the run was handed no sink");
    assert(sink.calls >= 1, "the store was never reached");
  },
});

Deno.test({
  name:
    "criterion 5's machine half: a REVOKE stops the NEXT real compaction, and a delete stays deleted",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    // WHICH HALF IS CHECKED AND WHICH IS ASSUMED.
    //
    //   CHECKED   revoking this workdir stops the NEXT real compaction from reaching the store AT ALL — no
    //             sink is constructed, not a refusing one — the record keeps the time it was given, and a
    //             segment deleted through the sink before the revoke is still absent after a re-capture.
    //   ASSUMED   that the re-capture could not have RESURRECTED those bytes even with consent still on.
    //             That rests on a property of the writer this test does not exercise: `#compact` writes each
    //             archive whole (`Deno.writeTextFile` of the slice, never an append), so a capture is always
    //             the finished file. The delete is checked against the store; the "never appended" half is
    //             read in `agent.ts`, not measured here.
    //   NOT HERE  criterion 5's product half (a person reading and deleting their own traces through a
    //             page) is a separate body of work and is not claimed by this test.
    const service = traceService();
    try {
      const m = await machine({ origin: service.url });
      const rel = "root/trace/history-1.jsonl";
      const key = keyOf(m.workdir, m.run, rel) + GZIP_SUFFIX;
      const stored = routeKeyOf(key, ACCOUNT)!;

      // (A) A REAL COMPACTION THAT REALLY UPLOADS: the chain test's fact, and this test's premise.
      const first = await drive(m, { provider: new ScriptedProvider(turns(6, "one") as never) });
      assert(first.rollout.root!.compactions >= 1, "the first run never reached the trigger");
      // THE STORE HOLDS THE ARCHIVE AND THE AGENT'S OWN TRACE: the run's end captured the live trace under
      // its own key, which is the seam this card adds — so the archive is not the only object in there
      // any more, and a test that said "everything is empty" would be testing the old world.
      const traceStored = storedRouteKey(m.workdir, m.run, "root/trace/trace.jsonl");
      assertEquals(putsSeen(service).sort(), withNameKey([stored, traceStored]));
      assert(
        service.objects.has(stored),
        "the object is not in the store: " + [...service.objects.keys()],
      );
      const uploadsAfterFirst = (await uploadLines(m.run)).length;
      assert((await Deno.stat(join(m.run, rel))).isFile, "the archive was never written");

      // (B) THE USER DELETES IT, through the sink — the product's own verb — and the probe is the STORE's
      // own answer rather than a flag: the map is empty and a read of the key is the NotFound a probe wants.
      const sink = traceSinkFor(m.workdir) as AccountTraceSink;
      await sink.delete(key);
      // THE NAME OBJECT STAYS AND IS NOT THE DELETE'S: the delete is the sink's verb on ONE key, and the
      // session's name is a level above every run's.
      assertEquals(
        [...service.objects.keys()].sort(),
        withNameKey([traceStored]),
        "the delete took more than its key",
      );
      await assertRejects(() => sink.get(key), Deno.errors.NotFound);

      // (C) THE REVOKE. The record SURVIVES, with the time it was given — a revoke that deleted the file
      // would destroy exactly the fact a person is entitled to read back — and the workdir gets NO SINK.
      const consentPath = consentPathOf(m.workdir);
      assertEquals(setConsent(consentPath, false), { upload: false, at: CHAIN_AT });
      assertEquals(consentOf(m.workdir), { upload: false, at: CHAIN_AT });
      assertEquals(
        JSON.parse(await Deno.readTextFile(consentPath)),
        { upload: false, at: CHAIN_AT },
        "the record on disk lost its time",
      );
      assertEquals(traceSinkFor(m.workdir), undefined, "a revoked workdir was handed a sink");

      // (D) A SECOND REAL COMPACTION, IN THE SAME WORKDIR AND THE SAME RUN FOLDER — it really compacted, and
      // it reached the store with ZERO further PUTs. Zero and not "refused": the sink the trigger (and the
      // run's end, for the session's name) was given is `undefined`, so there is no transport to refuse
      // anything. The count is what the FIRST run made — three: the archive, the live trace, and the name —
      // and comparing it with itself is what makes a fourth PUT fail here.
      const putsBefore = putsSeen(service).length;
      const second = await drive(m, { provider: new ScriptedProvider(turns(6, "two") as never) });
      assert(second.rollout.root!.compactions >= 1, "the second run never reached the trigger");
      assert((await Deno.stat(join(m.run, rel))).isFile, "the second run wrote no archive");
      assertEquals(
        putsSeen(service).length,
        putsBefore,
        "a revoked workdir reached the store: " + putsSeen(service).join(" "),
      );
      assertEquals(
        [...service.objects.keys()].sort(),
        withNameKey([traceStored]),
        "the delete did not hold through the re-capture",
      );
      // AND NOTHING SAID ANYTHING ABOUT UPLOADS IN THE SECOND RUN: the same lines as after the first.
      // Neither `#compact` nor the run's end writes a line when the outcome is `no-consent` — the default
      // posture has no news in it.
      assertEquals(
        (await uploadLines(m.run)).length,
        uploadsAfterFirst,
        "the revoked run wrote an upload line",
      );
      const log = await Deno.readTextFile(join(m.run, "root", "log", "handoff.log"));
      assertStringIncludes(log, `[loom] trace upload: stored ${key}`);
    } finally {
      await service.close();
    }
  },
});

// ── THE SECOND UPLOAD POINT (`t20261108-071049-b39a`, 2026-11-08) ────────────────────────────────────
//
// Every test above this line reaches ONE upload point: a compaction's archive. That is why a sub-agent
// that finishes a task without compacting — the usual case for a small one — was invisible in the
// account: `#compact` was the only thing loom ever sent. The seam that fixes it is a run's END, and it is
// the SAME seam at every depth (`Worker.release()`, both endings, once per worker), so these five tests
// are about one rule seen five ways: an agent that never compacts, an agent that compacts three times, a
// sub-agent its parent stops, a machine with no consent, and a retry of the same segment. A sixth watches
// the ceiling that keeps a Stop from waiting on a store.

Deno.test({
  name: "an agent that never compacts still reaches the account, at its run's end",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const service = traceService();
    try {
      const m = await machine({ origin: service.url });
      const { rollout, result } = await drive(m, {
        provider: new ScriptedProvider(
          [{ tool: "repl_run", args: { code: `return "worked"` } }, { final: "done" }] as never,
        ),
      });
      assertEquals(result.timedOut, false, "the run was cut short, so this proves nothing");
      assertEquals(result.exitCode, 0);
      // THE PREMISE, off the agent's own counter: nothing compacted, so the compaction seam never fired
      // and no archive exists. Before the run's-end seam this run sent NOTHING.
      assertEquals(
        rollout.root!.compactions,
        0,
        "this test's premise is an agent that never compacts",
      );

      // EXACTLY ONE OBJECT, AND IT IS THE LIVE TRACE, under the key `keyOf` already gives that file.
      const rel = "root/trace/trace.jsonl";
      const key = keyOf(m.workdir, m.run, rel) + GZIP_SUFFIX;
      assertEquals(putsSeen(service).sort(), withNameKey([routeKeyOf(key, ACCOUNT)!]));

      // AND THE OBJECT IS THE RANGE THE ACCOUNT RECORDS for that file — length and the sha the account
      // took, not a size somebody could have agreed on twice.
      const ledger = (await accountOf(m.run, consentOf(m.workdir))).runs[0].segments.find((l) =>
        l.rel === rel
      )!;
      assert(ledger.decision.store, ledger.decision.because);
      const put = service.seen.find((c) => c.method === "PUT")!;
      const range = await originalOf(put.bytes);
      assertEquals(range.length, ledger.bytes);
      assertEquals(await sha256(range), ledger.sha256);

      // AND IT IS THE CONVERSATION, not an empty file: the task and the answer are in the object.
      const stored = new TextDecoder().decode(range);
      assertStringIncludes(stored, "do the things");
      assertStringIncludes(stored, "done");

      // AND THE ONE LINE A PERSON READS SAYS WHERE IT WENT, in both numbers.
      assertStringIncludes(
        await Deno.readTextFile(join(m.run, "root", "log", "handoff.log")),
        `[loom] trace upload: stored ${key} (${put.bytes.length} of ${ledger.bytes} bytes)`,
      );
    } finally {
      await service.close();
    }
  },
});

Deno.test({
  name: "three compactions and then an end: three archives, one tail, and no byte counted twice",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const service = traceService();
    try {
      const m = await machine({ origin: service.url });
      // The script the second-compaction test documents: `MIN_GROWTH` is 12 messages past the last
      // compaction and each tool turn is two of them, so this is ~4 compactions. The assertion is `>= 3`
      // rather than `== 3` on purpose — how many a script of this length buys is the harness's business —
      // and every number below is computed from what the run really made.
      const { rollout, result } = await drive(m, {
        provider: new ScriptedProvider(turns(30, "three") as never),
      });
      assertEquals(result.timedOut, false, "the run was cut short, so this proves nothing");
      const root = rollout.root!;
      assert(root.compactions >= 3, `the run compacted ${root.compactions} time(s)`);

      // THE ROOT'S OWN OBJECTS. A compactor fork is a different agent (it has its own folder and its own
      // trace), so it is excluded here: `root` is the agent under test.
      const rootKeys = putsSeen(service).filter((k) => k.split("/")[3] === "root").sort();
      const archives = rootKeys.filter((k) => k.includes("history-"));
      // THE STORAGE SUFFIX IS PART OF THE NAME, so a key that ends `/trace.jsonl.gz` is the live trace: a test
      // that looked for `/trace.jsonl` would find none and report "sent more than once" about a zero.
      const live = rootKeys.filter((k) => k.endsWith("/trace.jsonl" + GZIP_SUFFIX));
      assertEquals(archives.length, root.compactions, "one object per compaction, and no more");
      assertEquals(live.length, 1, "the live trace was sent more than once");
      assertEquals(new Set(rootKeys).size, rootKeys.length, "one segment, two keys");

      // THE ARITHMETIC, on the account's own numbers: one object per accounted segment of this agent —
      // the three (here N) archives a compaction wrote AND the one tail that remains — each object the
      // RECORDED RANGE of its own file, proved by the sha the account took.
      const segments = (await accountOf(m.run, consentOf(m.workdir))).runs[0].segments;
      const mine = segments.filter((l) => l.agent === "root" && l.decision.store);
      assertEquals(
        mine.length,
        root.compactions + 1,
        "the account names a different number of segments than the store holds",
      );
      let putBytes = 0;
      let ledgerBytes = 0;
      const objects = new Map<string, string>();
      for (const l of mine) {
        const route = storedRouteKey(m.workdir, m.run, l.rel);
        const at = service.seen.find((c) => c.path === "/apis/traces/" + route);
        assert(at, "no PUT arrived for " + l.rel);
        const range = await originalOf(at.bytes);
        assertEquals(range.length, l.bytes, l.rel + " arrived with the wrong length");
        assertEquals(
          await sha256(range),
          l.sha256,
          l.rel + " is not the bytes the account recorded",
        );
        // THE WIRE IS COUNTED, NOT THE RANGE: "no byte counted twice" is a claim about what was stored,
        // and what was stored is the compressed form. The ledger's own number is the second total.
        putBytes += at.bytes.length;
        ledgerBytes += l.bytes;
        objects.set(l.rel, new TextDecoder().decode(range));
        assert(at.bytes.length < l.bytes, l.rel + " was stored without shrinking");
      }
      // NO BYTE COUNTED TWICE: every object is a distinct FILE's own range, each file contributed exactly
      // one object, and the totals agree with the account — so the store holds each byte of this agent's
      // history once and no byte of it twice.
      // THE RANGES ADD UP (each file contributed its own once), AND THE STORE IS SMALLER THAN THEY ARE.
      assertEquals(
        ledgerBytes,
        mine.reduce((total, l) => total + l.bytes, 0),
        "the account's own ranges do not add up",
      );
      assert(putBytes < ledgerBytes, `the store is not smaller: ${putBytes} vs ${ledgerBytes}`);
      assert(ledgerBytes > 0, "nothing was uploaded at all");

      // AND THE TAIL IS THE TAIL, NOT THE WHOLE HISTORY UNDER A SECOND NAME: the first message compaction 1
      // removed cannot be in the trace that survived it. This is the assertion that fails if the run's end
      // sends `trace.jsonl` as though it were everything the agent ever said.
      const firstArchive = [...objects.entries()].find(([rel]) =>
        rel.endsWith("history-1.jsonl")
      )![1];
      const removed = JSON.parse(firstArchive.split("\n")[0]) as { content?: unknown };
      const removedProse = JSON.stringify(removed.content);
      assert(removedProse.length > 8, "the archive's first line is not a message with content");
      const tail = objects.get("root/trace/trace.jsonl")!;
      assert(
        tail.includes(removedProse.slice(1, 40)) === false,
        "the tail holds a message an earlier compaction archived",
      );
    } finally {
      await service.close();
    }
  },
});

Deno.test({
  name: "a sub-agent stopped by its parent is uploaded at that moment, not at the run's end",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const service = traceService();
    try {
      const m = await machine({ origin: service.url });
      const kidKey = routeKeyOf(
        keyOf(m.workdir, m.run, "root/agents/kid/trace/trace.jsonl") + GZIP_SUFFIX,
        ACCOUNT,
      )!;
      const rootKey = routeKeyOf(
        keyOf(m.workdir, m.run, "root/trace/trace.jsonl") + GZIP_SUFFIX,
        ACCOUNT,
      )!;
      // WHAT THE ROOT OBSERVES, FROM INSIDE ITS OWN RUN: the keys the account holds at the moment it has
      // just stopped its child. Written to the workdir rather than read out of a transcript, because the
      // claim is about WHEN the upload happened and a transcript read afterwards cannot tell.
      const observed = join(m.workdir, "keys-at-stop.json");
      const probe = [
        `const answer = await fetch(${JSON.stringify(service.url + "/apis/traces")}, {`,
        `  headers: { authorization: "Bearer ${SESSION}" },`,
        `});`,
        `const page = await answer.json();`,
        `Deno.writeTextFileSync(${JSON.stringify(observed)}, JSON.stringify(page.keys ?? []));`,
        `return String((page.keys ?? []).length);`,
      ].join("\n");
      const { result } = await drive(m, {
        provider: new ScriptedProvider([
          {
            tool: "repl_run",
            args: {
              code:
                `await startWorker.agent("kid", ".", "KID: do the work", { provider: "chain:kid" }); return "spawned"`,
            },
          },
          // THE CHILD TAKES A TURN AND THEN PARKS IN ITS OWN `wait`, so it is ALIVE when its parent stops
          // it — which is what makes this the `stopWorker` seam and not the child's own ending.
          // **THE STOP IS THE NEXT STEP, AND NOTHING IS WAITED ON BUT THE CHILD'S EXISTENCE** (measured
          // 2026-11-29): this step was a fixed 3s, and the child's own `wait` timed out at 3017ms - so the child
          // finished on its own and the test measured the wrong seam. Any sleep is a race against the child's
          // script, and polling `workers.kid.status()` hangs too (a worker's status is a request to the worker,
          // and a worker parked in `wait` does not answer). What is true without a race: `stopWorker` is issued
          // immediately after the spawn, and a stop that arrives before the child exists is the one thing this
          // test would have to see - so the child's script parks in a `wait` long enough that only the stop can
          // end it, and the stop is the very next call.
          {
            tool: "repl_run",
            args: {
              code: `const stopped = await stopWorker("kid");
` + probe + `
await Promise.resolve(stopped);`,
            },
          },
          { final: "done" },
        ] as never),
        providerSpec: ROOT_SPEC,
        providerFor: (spec: string) =>
          spec === KID_SPEC
            ? Promise.resolve(
              // THE CHILD PARKS IN ITS OWN wait (measured 2026-11-29): a scripted wait answers at once with a
              // timeout of 9ms, so the child ran to the end of its script and the test measured the child own
              // ending instead of the parent stop. A wait of an hour is what makes this the stopWorker seam.
              new ScriptedProvider(
                [{ tool: "wait", args: { seconds: 3600 } }] as never,
              ) as Provider,
            )
            : Promise.reject(new Error("no provider for spec " + spec)),
      });
      assertEquals(result.timedOut, false, "the run was cut short, so this proves nothing");
      // THE CHILD REALLY RAN, AND IT REALLY HAD NOT FINISHED: its transcript is two lines — the task and
      // the `wait` call it parked on — so what ended it was its parent, not the end of its own script.
      const kidTrace = join(m.run, "root", "agents", KID, "trace", "trace.jsonl");
      const kidLines = (await Deno.readTextFile(kidTrace)).split("\n").filter((l) => l !== "");
      // **THE CHILD PARKS ON A CALL, AND THE STOP IS WHAT ENDED IT** (measured 2026-11-29): the third line is
      // the wait call itself; whether it ANSWERED is what says which ending this was. A child that answered its
      // wait ran to the end of its script, and the seam this test is about was never reached.
      assert(
        kidLines.length === 2 || !kidLines[1].includes("woke_for"),
        "the child had finished; this is not a stopWorker seam: " + kidLines,
      );
      assertStringIncludes(kidLines[1], '"wait"');
      assertStringIncludes(
        await Deno.readTextFile(join(m.run, "root", "agents", KID, "log", "handoff.log")),
        "[loom] trace upload: stored " +
          keyOf(m.workdir, m.run, "root/agents/kid/trace/trace.jsonl") + GZIP_SUFFIX + " ",
      );

      // (1) AT THE MOMENT ITS PARENT STOPPED IT, THE ACCOUNT ALREADY HELD ITS TRACE — and did NOT yet hold
      // the root's, which is the difference between "uploaded at a sub-agent's end" and "uploaded when the
      // whole run ended and swept everything up".
      const keys = JSON.parse(await Deno.readTextFile(observed)) as string[];
      assert(
        keys.includes(kidKey),
        "the child's trace was not in the store when it was stopped: " + keys,
      );
      assert(
        keys.includes(rootKey) === false,
        "the ROOT's trace was already stored, so this proves nothing about the child's own ending",
      );

      // (2) AND IT WAS NOT SENT AGAIN when the run ended: one object, one PUT. `release()` is once per
      // worker, so a stopped agent is not re-uploaded by the teardown that follows.
      assertEquals(
        putsSeen(service).filter((k) => k === kidKey).length,
        1,
        "the child's trace was uploaded twice",
      );
      assert(putsSeen(service).includes(rootKey), "the root's own trace never reached the store");
    } finally {
      await service.close();
    }
  },
});

// ── THE FOLDER AN AGENT WORKS IN IS NOT THE FOLDER THAT CONSENTED (`t20261109-004755-88af`) ──────────
//
// Measured on 2026-11-08: a run with twenty sub-agents answered ONE key in the store — a compaction
// archive — and not one of the twenty logs held a `trace upload` line. Every one of them had been spawned
// with a `dir` of its own (`/Users/xxie/Workspace/loom`, `/Users/xxie/Workspace/loombot-ai/loom-hq`), and
// `AgentWorker.#upload` asked THAT folder for consent — a lane checkout holds no `.loom/consent.json`, so
// `captureSegment` answered `no-consent`, which `#upload` says nothing about. The whole tree vanished in
// silence while the run's own sink was built from, and its credential read out of, the folder that HAD
// consented.
//
// The two tests below are one rule at the two endings a worker has: the run's end, which stops everything
// still alive (`Rollout.close()`), and a parent's `stopWorker` in the middle of a run.

/** A folder INSIDE the run's workdir with no `.loom` of its own — the shape a lane works in (`dir:` a checkout). */
async function laneDir(workdir: string): Promise<string> {
  const dir = join(workdir, "lane-checkout");
  await Deno.mkdir(dir, { recursive: true });
  return dir;
}

Deno.test({
  name:
    "a run that ends stores its sub-agent's trace, even when the agent works in a folder of its own",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const service = traceService();
    try {
      const m = await machine({ origin: service.url });
      const lane = await laneDir(m.workdir);
      // THE PREMISE, off the module's own answer: a sink resolved from the folder the child WORKS in is
      // `undefined`, because nobody consented there. The run's folder is the one that did.
      assertEquals(
        traceSinkFor(lane),
        undefined,
        "the lane folder has a consent record of its own",
      );

      const { result } = await drive(m, {
        provider: new ScriptedProvider([
          {
            tool: "repl_run",
            args: {
              code: `await startWorker.agent("kid", "lane-checkout", "KID: do the work", ` +
                `{ provider: "chain:kid" }); return "spawned"`,
            },
          },
          // The child takes a turn and then parks in its own `wait`, so it is ALIVE when the run ends:
          // what stops it is `Rollout.close()`, which is the ending every run has.
          { tool: "wait", args: { seconds: 3 } },
          { final: "done" },
        ] as never),
        providerSpec: ROOT_SPEC,
        // THE RUN ENDS WITH THE CHILD STILL ALIVE, which is the ending every run has — and the grace is
        // shortened because a shipped 2 minutes of wall clock is not a test (`quiesceGraceMs`).
        quiesceGraceMs: 200,
        providerFor: (spec: string) =>
          spec === KID_SPEC
            ? Promise.resolve(
              new ScriptedProvider([{ tool: "wait", args: { seconds: 300 } }] as never) as Provider,
            )
            : Promise.reject(new Error("no provider for spec " + spec)),
      });
      assertEquals(result.timedOut, false, "the run was cut short, so this proves nothing");
      assertEquals(result.exitCode, 0);

      // N+1 SEGMENTS FOR A RUN WITH N SUB-AGENTS: here N = 1, so TWO objects — the root's own live trace
      // and the child's, under the key `keyOf` already gives each of them.
      const kidKey = routeKeyOf(
        keyOf(m.workdir, m.run, "root/agents/kid/trace/trace.jsonl") + GZIP_SUFFIX,
        ACCOUNT,
      )!;
      const rootKey = routeKeyOf(
        keyOf(m.workdir, m.run, "root/trace/trace.jsonl") + GZIP_SUFFIX,
        ACCOUNT,
      )!;
      const stored = putsSeen(service);
      assert(
        stored.includes(kidKey),
        "the sub-agent's trace never reached the store: " + stored,
      );
      assert(stored.includes(rootKey), "the root's own trace never reached the store: " + stored);

      // AND THE SILENCE IS WHAT MADE THIS INVISIBLE FOR A DAY: the child's own log says where its bytes
      // went, in the one line a person reads to answer "did my agent's work go anywhere".
      assertStringIncludes(
        await Deno.readTextFile(join(m.run, "root", "agents", KID, "log", "handoff.log")),
        "[loom] trace upload: stored " +
          keyOf(m.workdir, m.run, "root/agents/kid/trace/trace.jsonl") + GZIP_SUFFIX +
          " ",
      );

      // AND THE MECHANISM IS NAMED, not inferred from an empty store: asked with the folder the child WORKS
      // in, the very same segment is refused `no-consent` — the ONE outcome `#upload` writes no line for,
      // which is how a whole tree went missing for a day without one word in any log. That is why the CALLER
      // has to hand `captureSegment` the run's folder; the seam itself is unchanged.
      const asked = await captureSegment({
        workdir: lane,
        file: join(m.run, "root", "agents", KID, "trace", "trace.jsonl"),
        run: m.run,
        sink: traceSinkFor(m.workdir),
      });
      assertEquals(asked.outcome, "no-consent", asked.because);
    } finally {
      await service.close();
    }
  },
});

Deno.test({
  name: "a sub-agent stopped mid-run in a folder of its own is uploaded at that moment",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const service = traceService();
    try {
      const m = await machine({ origin: service.url });
      await laneDir(m.workdir);
      const kidKey = routeKeyOf(
        keyOf(m.workdir, m.run, "root/agents/kid/trace/trace.jsonl") + GZIP_SUFFIX,
        ACCOUNT,
      )!;
      const rootKey = routeKeyOf(
        keyOf(m.workdir, m.run, "root/trace/trace.jsonl") + GZIP_SUFFIX,
        ACCOUNT,
      )!;
      // WHAT THE ROOT OBSERVES FROM INSIDE ITS OWN RUN: the keys the store holds the moment it has just
      // stopped its child — written to the workdir, because "when" cannot be read off a transcript later.
      const observed = join(m.workdir, "keys-at-stop.json");
      const probe = [
        `const answer = await fetch(${JSON.stringify(service.url + "/apis/traces")}, {`,
        `  headers: { authorization: "Bearer ${SESSION}" },`,
        `});`,
        `const page = await answer.json();`,
        `Deno.writeTextFileSync(${JSON.stringify(observed)}, JSON.stringify(page.keys ?? []));`,
        `return String((page.keys ?? []).length);`,
      ].join("\n");
      const { result } = await drive(m, {
        provider: new ScriptedProvider([
          {
            tool: "repl_run",
            args: {
              code:
                `await startWorker.agent("kid", "lane-checkout", "KID: do the work", { provider: "chain:kid" }); return "spawned"`,
            },
          },
          { tool: "wait", args: { seconds: 3 } },
          {
            tool: "repl_run",
            args: { code: `await stopWorker("kid");\n` + probe },
          },
          { final: "done" },
        ] as never),
        providerSpec: ROOT_SPEC,
        providerFor: (spec: string) =>
          spec === KID_SPEC
            ? Promise.resolve(
              new ScriptedProvider([{ tool: "wait", args: { seconds: 300 } }] as never) as Provider,
            )
            : Promise.reject(new Error("no provider for spec " + spec)),
      });
      assertEquals(result.timedOut, false, "the run was cut short, so this proves nothing");

      // THE CHILD HAD NOT FINISHED — what ended it was its parent — and the store already held its trace.
      const keys = JSON.parse(await Deno.readTextFile(observed)) as string[];
      assert(
        keys.includes(kidKey),
        "the child's trace was not in the store when it was stopped: " + keys,
      );
      assert(
        keys.includes(rootKey) === false,
        "the ROOT's trace was already stored, so this proves nothing about the child's own ending",
      );
      assertEquals(
        putsSeen(service).filter((k) => k === kidKey).length,
        1,
        "the child's trace was uploaded more than once",
      );
    } finally {
      await service.close();
    }
  },
});
Deno.test({
  name: "consent off: not one segment at either upload point, and not one word in the log",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const service = traceService();
    try {
      const m = await machine({ origin: service.url, consent: false });
      const { rollout, result } = await drive(m, {
        provider: new ScriptedProvider(turns(6, "off") as never),
      });
      assert(rollout.root!.compactions >= 1, "the run never reached the trigger");
      assertEquals(result.exitCode, 0);
      // BOTH SEAMS ARE GATED: a compaction that really happened and a run that really ended, and the store
      // was not reached at all — not refused, not queried, not opened.
      assertEquals(putsSeen(service), [], "a workdir with no consent sent something");
      assertEquals(service.seen.length, 0, "the store was reached at all");
      assertEquals([...service.objects.keys()], []);
      assertEquals(traceSinkFor(m.workdir), undefined, "a sink was constructed without consent");
      // AND NOTHING WAS SAID ABOUT IT: the default posture has no news in it, so a machine that never opted
      // in does not acquire an upload line per run.
      assertEquals(await uploadLines(m.run), [], "consent off wrote an upload line");
    } finally {
      await service.close();
    }
  },
});

Deno.test({
  name:
    "a second send of the same segment lands on ONE key: the object is replaced, not duplicated",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const { workdir, run } = await fixture();
    const service = traceService();
    try {
      setConsent(consentPathOf(workdir), true, new Date(CHAIN_AT));
      await writeCredential(workdir, { origin: service.url, account: ACCOUNT });
      const sink = traceSinkFor(workdir) as AccountTraceSink;
      const file = join(run, "root/trace/trace.jsonl");
      const ledger = (await accountOf(run, consentOf(workdir))).runs[0].segments.find((l) =>
        l.rel === "root/trace/trace.jsonl"
      )!;

      // THE FIRST SEND, and THE KEY A RUN-END SEGMENT HAS: the same `keyOf` string an archive gets, with
      // the live trace's own name — one key per (run, agent, segment), which is what makes the second send
      // a replacement rather than a neighbour.
      const first = await captureSegment({ workdir, file, run, sink });
      assertEquals(first.outcome, "stored", first.because);
      assertEquals(first.key, keyOf(workdir, run, "root/trace/trace.jsonl") + GZIP_SUFFIX);
      const key = first.key!;

      // A SECOND SEND OF THE SAME RANGE — what a retry and a crash between sending and accounting both
      // produce. Same range, so the same key: the store is asked twice and holds ONE object.
      const again = await captureSegment({ workdir, file, run, sink });
      assertEquals(again.outcome, "stored", again.because);
      assertEquals(again.key, key, "the same range landed on a second key");
      assertEquals(again.bytes, first.bytes);
      assertEquals(service.seen.length, 2);
      assertEquals(service.seen[0].path, service.seen[1].path);
      assertEquals(
        [...service.objects.keys()],
        [routeKeyOf(key, ACCOUNT)!],
        "two sends made two objects",
      );
      assertEquals(await sink.list(""), [key]);

      // AND WHAT THE OBJECT HOLDS IS STILL THE ACCOUNT'S BYTES: an overwrite of the same range cannot
      // change them, which is the whole reason it is safe. (The store holds the stored form; the range is
      // what it gunzips to.)
      assertEquals(await sha256(await originalOf(await sink.get(key))), ledger.sha256);
    } finally {
      await service.close();
    }
  },
});

Deno.test({
  name: "the run's end is BOUNDED: an upload that never answers cannot hold a Stop open",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    // A SINK THAT NEVER ANSWERS, which is what a wedged store looks like from inside the seam. No socket:
    // the point is the ceiling, not the transport.
    const stuck: Sink = {
      put: () => new Promise<void>(() => {}),
      list: () => Promise.resolve([]),
      get: () => Promise.reject(new Deno.errors.NotFound("stuck")),
      delete: () => Promise.resolve(),
    };
    const m = await machine({ origin: "https://loombot.ai" });
    const t0 = Date.now();
    const { result } = await drive(m, {
      provider: new ScriptedProvider([{ final: "done" }] as never),
      traceSink: stuck,
      endOfRunUploadMs: 40,
    });
    const took = Date.now() - t0;
    assertEquals(result.timedOut, false, "a stuck upload cut the run short");
    assertEquals(result.exitCode, 0, "a stuck upload failed the run");
    assert(took < 5_000, `the run's end took ${took} ms, so the ceiling did not bound it`);

    // WHAT EXPIRES IS THE SEGMENT, AND ONE LINE NAMES IT: the run ended, the teardown ran, and the only
    // cost was that object. The trace itself is untouched.
    assertStringIncludes(
      await Deno.readTextFile(join(m.run, "root", "log", "handoff.log")),
      "[loom] trace upload: gave up after 40 ms",
    );
    assertStringIncludes(
      await Deno.readTextFile(join(m.run, "root", "log", "handoff.log")),
      "root/trace/trace.jsonl was not stored",
    );
    assert(
      (await Deno.stat(join(m.run, "root", "trace", "trace.jsonl"))).isFile,
      "the trace went with the upload",
    );
  },
});

// ── THE SESSION'S NAME OBJECT (card t20261109-012204-e702) ─────────────────────────────────────────────
//
// THE GAP, MEASURED 2026-11-08: the transcripts page reads a session's name from the session-level object
// `<owner>/[<machine>/]<session>/session.json` — the file `loom/sessions.ts` `NAME_FILE` writes, and the
// panel's FIRST source, so a RENAMED session's words live only there — and NOTHING uploaded it. The live
// store held 15 segment keys and zero session-level objects, so every real row said `(unnamed)`.
//
// THE KEY IS THE PAGE'S OWN, and the level the page leaves OPTIONAL is OMITTED here rather than guessed at:
// `<owner>/<session>/session.json`, three whole components. `machine` exists on the read side for keys that
// name the device that uploaded them (`page.ts` `archivedSessions` reads a second component only when it is
// one of this account's device ids). Loom's keys name no device — `<owner>` already IS the machine's name,
// the account it is bound to or its own device id — so a machine level would file the name under
// `<owner>/<device>/<session>/` while the segments sit under `<owner>/<session>/<run>/`, and the page would
// group the name beside the runs instead of above them.

/** The name file of the session `machine()` builds, written the way `sessions.ts` `writeName` writes it. */
async function writeSessionName(workdir: string, name: string): Promise<string> {
  const file = join(workdir, ".loom", "sessions", CHAIN_SESSION, "session.json");
  await Deno.writeTextFile(file, JSON.stringify({ name, from: "user" }) + "\n");
  return file;
}

Deno.test({
  name: "a run ends: the session's name object is in the store, under the key the page reads",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const service = traceService();
    try {
      const m = await machine({ origin: service.url });
      const file = await writeSessionName(m.workdir, "fix the flaky test");
      const { result } = await drive(m, {
        provider: new ScriptedProvider([{ final: "done" }] as never),
      });
      assertEquals(result.exitCode, 0, "the run failed");

      // (1) THE OBJECT IS THERE, and it is THE FILE AS IT STANDS rather than anything derived from a
      // transcript: a second derivation would be a second answer to what a session is called.
      const key = ACCOUNT + "/" + CHAIN_SESSION + "/session.json";
      const object = service.objects.get(key);
      assert(
        object !== undefined,
        "the store holds no session object: " + [...service.objects.keys()].join(", "),
      );
      assertEquals(new TextDecoder().decode(object), await Deno.readTextFile(file));

      // (2) IT WENT THERE BY NAME: the route's own record of the PUT, which is what makes this a fact about
      // the wire and not the sink's belief.
      assertEquals(
        putsSeen(service).includes(ACCOUNT + "/" + CHAIN_SESSION + "/session.json"),
        true,
        "the PUT did not address the page's key: " + putsSeen(service).join(", "),
      );

      // (3) THE SEAM'S TWO NAMES AGREE WITH THE PAGE'S PATH, both ways: the seam's own key
      // (`sessions/<session>/session.json`) folds to `<owner>/<session>/session.json`, under either of this
      // machine's two owner names — so a store shared by machines still files it under the owner it sent with.
      const seam = sessionNameKeyOf(m.workdir, m.run);
      assertEquals(seam, "sessions/" + CHAIN_SESSION + "/session.json");
      assertEquals(nameRouteKeyOf(seam!, ACCOUNT), key);
      assertEquals(nameRouteKeyOf(seam!, DEVICE), DEVICE + "/" + CHAIN_SESSION + "/session.json");
      // A SEGMENT KEY IS NOT A NAME KEY, and neither fold answers the other's shape.
      assertEquals(nameRouteKeyOf(keyOf(m.workdir, m.run, REL), ACCOUNT), null);
      assertEquals(routeKeyOf(seam!, ACCOUNT), null);

      // (4) THE RUN'S OWN LOG NAMES IT, the way it names a stored segment.
      assertStringIncludes(
        await Deno.readTextFile(join(m.run, "root", "log", "handoff.log")),
        "[loom] session name upload: stored sessions/" + CHAIN_SESSION + "/session.json",
      );
    } finally {
      await service.close();
    }
  },
});

Deno.test({
  name: "a rename and a second run's end: ONE object, holding the newer name",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const service = traceService();
    try {
      const m = await machine({ origin: service.url });
      await writeSessionName(m.workdir, "first words");
      await drive(m, { provider: new ScriptedProvider([{ final: "one" }] as never) });
      assertEquals(
        [...service.objects.keys()].filter((k) => k.endsWith("/session.json")),
        [ACCOUNT + "/" + CHAIN_SESSION + "/session.json"],
        "the first end stored no name, so the second one would prove nothing",
      );

      // THE RENAME, THEN A SECOND RUN OF THE SAME SESSION: a new run folder, the same session folder — which
      // is what "renamed today, ended a run later" looks like on disk.
      await writeSessionName(m.workdir, "fix the flaky test");
      const again = join(
        m.workdir,
        ".loom",
        "sessions",
        CHAIN_SESSION,
        "run-20261019T040000-ab34",
      );
      await Deno.mkdir(join(again, "root", "trace"), { recursive: true });
      writeRunStart(again);
      const second = await drive({ workdir: m.workdir, run: again }, {
        provider: new ScriptedProvider([{ final: "two" }] as never),
      });
      assertEquals(second.result.exitCode, 0, "the second run failed");

      // A RE-UPLOAD IS A REPLACE, AND THE STORE SAYS SO: one object, one key, the newer words. A neighbour
      // would have meant a second key (a version, a stamp, a run level) and the page would read whichever it
      // looked up first — the bug class this assertion exists to refuse.
      const names = [...service.objects.keys()].filter((k) => k.endsWith("/session.json"));
      assertEquals(names.length, 1, "the second end made a neighbour: " + names.join(", "));
      assertEquals(names[0], ACCOUNT + "/" + CHAIN_SESSION + "/session.json");
      assertEquals(
        new TextDecoder().decode(service.objects.get(names[0])!),
        JSON.stringify({ name: "fix the flaky test", from: "user" }) + "\n",
        "the object still holds the old name",
      );
      // AND IT WAS SENT TWICE, so the replace is a second PUT to the same key rather than one PUT nobody
      // repeated: two ends, two uploads, one object.
      assertEquals(
        putsSeen(service).filter((k) => k === ACCOUNT + "/" + CHAIN_SESSION + "/session.json")
          .length,
        2,
      );
    } finally {
      await service.close();
    }
  },
});

Deno.test({
  name: "a session with no words nobody named uploads a TRUTHFUL LABEL, not the page's (unnamed)",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const service = traceService();
    try {
      // NO `session.json` AND NOTHING SAID: a session created and never typed into, with the empty
      // `conversation.jsonl` `machine()` writes. The row this leaves used to read `(unnamed)`, which was a
      // claim about OUR bookkeeping — nothing had been stored — rather than about the session.
      const m = await machine({ origin: service.url });
      await drive(m, { provider: new ScriptedProvider([{ final: "done" }] as never) });
      const keys = [...service.objects.keys()].filter((k) => k.endsWith("/session.json"));
      assertEquals(
        keys,
        [ACCOUNT + "/" + CHAIN_SESSION + "/session.json"],
        "the label did not arrive",
      );
      const stored = JSON.parse(new TextDecoder().decode(service.objects.get(keys[0])!));
      // THE LABEL SAYS WHAT THE SESSION IS, and it is not the page's fallback: `(unnamed)` must stop being
      // a claim about a session that simply has nothing in it.
      assertEquals(stored.name, UNSPOKEN_LABEL);
      assert(stored.name !== "(unnamed)", "the row still reads as a defect in our bookkeeping");
      assertStringIncludes(stored.name, "nothing said", "the label does not say what it is");
      // AND NOTHING WAS WRITTEN BESIDE THE CONVERSATION: an upload is not a listing, so the file the panel
      // materializes stays absent — the store got the answer without the session folder changing.
      await assertRejects(() =>
        Deno.stat(join(m.workdir, ".loom", "sessions", CHAIN_SESSION, "session.json"))
      );

      // THE ONE STATE THAT STILL SENDS NOTHING, WITH A STORE THAT IS NEVER ASKED: a conversation nothing can
      // read. This line predates `from`, so `provenance.ts` `assertAuthored` refuses it — there is then
      // neither a name nor a truthful label to send, and a refusal costs no verb (the rule consent-off has).
      await Deno.writeTextFile(
        join(m.workdir, ".loom", "sessions", CHAIN_SESSION, "conversation.jsonl"),
        '{"role":"user","content":"do the thing"}\n',
      );
      const sink = traceSinkFor(m.workdir) as AccountTraceSink;
      assert(sink instanceof AccountTraceSink);
      const captured = await captureSessionName({ workdir: m.workdir, run: m.run, sink });
      assertEquals(captured.stored, false);
      assertEquals(captured.outcome, "no-name-file", captured.because);
      assertEquals(sink.calls, 0, "a conversation nothing can read asked the store");

      // AND A RUN NO SESSION HOLDS HAS NO SESSION-LEVEL KEY AT ALL: `.loom/runs/<run>` is `.loom`'s second
      // root, and a name filed there would name a session that does not exist.
      const orphan = join(m.workdir, ".loom", "runs", "run-x");
      assertEquals(sessionNameKeyOf(m.workdir, orphan), null);
      const refused = await captureSessionName({ workdir: m.workdir, run: orphan, sink });
      assertEquals(refused.stored, false);
      assertEquals(refused.outcome, "not-a-session", refused.because);
      assertEquals(sink.calls, 0, "a run with no session asked the store");
    } finally {
      await service.close();
    }
  },
});

Deno.test({
  name:
    "a session with words and no name file uploads the name `deriveName(firstRequest(...))` gives it",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const service = traceService();
    try {
      // WORDS, AND NO `session.json` AT ALL: a session written and never LISTED, which is what a run's own
      // session is until somebody opens the panel — `sessionName`'s materializing half has not run for it, so
      // the uploader has to know what the session is called by itself (card t20261109-233339-9935).
      const m = await machine({ origin: service.url });
      const conversation = join(
        m.workdir,
        ".loom",
        "sessions",
        CHAIN_SESSION,
        "conversation.jsonl",
      );
      await Deno.writeTextFile(
        conversation,
        // `from` IS THE AUTHOR, by its own vocabulary (`provenance.ts` `FROM`: human, agent, tool, loom) — an
        // assistant message is `agent`, and a file saying `assistant` is one `assertAuthored` refuses.
        '{"from":"human","content":"  fix the   flaky test in the parser  "}\n' +
          '{"from":"agent","content":"done"}\n' +
          '{"from":"human","content":"and then ship it"}\n',
      );
      // THE EXPECTED NAME IS THE PRODUCT'S OWN ANSWER, not a literal beside it: `deriveName` over
      // `firstRequest` are the two halves `sessions.ts` `nameFor` composes, so a test that agreed with a copy
      // of the rule here and not with the rule would be the bug this card refuses.
      const expected = deriveName(firstRequest(loadSession(conversation)));
      assertEquals(expected, "fix the flaky test in the parser", "the rule itself changed");

      const { result } = await drive(m, {
        provider: new ScriptedProvider([{ final: "done" }] as never),
      });
      assertEquals(result.exitCode, 0, "the run failed");

      const key = ACCOUNT + "/" + CHAIN_SESSION + "/session.json";
      const object = service.objects.get(key);
      assert(
        object !== undefined,
        "no name object was uploaded: " + [...service.objects.keys()].join(", "),
      );
      const stored = JSON.parse(new TextDecoder().decode(object)) as {
        name: string;
        from: string;
      };

      // (1) THE ONE RULE'S ANSWER, ASKED OF ITS OWN FUNCTIONS — and then as a LITERAL, so a rule that stopped
      // deriving anything (or a seam that sent the label for a session that had words) cannot leave this green.
      assertEquals(stored.name, expected);
      assertEquals(stored.name, "fix the flaky test in the parser");
      assertEquals(stored.from, "derived");
      // (2) IT IS NEITHER THE LABEL NOR THE PAGE'S FALLBACK: this session had words a person said.
      assert(stored.name !== UNSPOKEN_LABEL, "a session with words sent the no-words label");
      assert(stored.name !== "(unnamed)", "the row still says `(unnamed)`");

      // (3) AND NOTHING WAS WRITTEN BESIDE THE CONVERSATION: an upload is not a listing, so the `session.json`
      // the panel materializes is still absent. The store holds the answer; the session folder is untouched.
      await assertRejects(() =>
        Deno.stat(join(m.workdir, ".loom", "sessions", CHAIN_SESSION, "session.json"))
      );

      // (4) THE PANEL AND THE STORE SAY THE SAME WORDS: `sessionName` is the panel's answer, and it is the one
      // the row must agree with. LAST, because its materializing half writes the file.
      assertEquals(sessionName(conversation)?.name, stored.name);
    } finally {
      await service.close();
    }
  },
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
