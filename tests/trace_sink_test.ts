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
import { dirname, join, relative } from "@std/path";
import { captureSegment, consentOf, keyOf } from "../loom/trace_upload.ts";
import { consentPathOf, setConsent } from "../loom/providers/config.ts";
import { accountOf, parseSegmentPath, runFolderOf, sha256 } from "../loom/segments.ts";
import { Rollout } from "../loom/worker/rollout.ts";
import { ScriptedProvider } from "../loom/providers/scripted.ts";
import { runDir } from "../loom/sessions.ts";
import { writeRunStart } from "../loom/prune_runs.ts";
// The harness's own way of standing a run up: a temp workdir, a scripted provider, and `afterStart` - the
// seam between `Rollout.start()` and the first turn, which is where the wiring can be read.
import { run } from "./rollout_fixtures.ts";
import {
  AccountTraceSink,
  credentialOf,
  credentialPathOf,
  loomKeyOf,
  routeKeyOf,
  routePrefixOf,
  traceSinkFor,
} from "../loom/trace_sink.ts";

const USER = '{"role":"user","content":"do the thing"}';
const ASSIST = '{"role":"assistant","content":"done","tool_calls":[]}';

const REL = "root/trace/compacted-1.jsonl";
const LIVE = "root/trace/trace.jsonl";
const BLANK = "root/trace/compacted-2.jsonl";

const DEVICE = "0f1e2d3c4b5a69788796a5b4c3d2e1f0";
const ACCOUNT = "u_4cd9acd137b0ac9b";
const SESSION = "sealed-device-session";

/** A workdir with one session and one run in it — the real layout, so the keys are the real keys. */
async function fixture(): Promise<{ workdir: string; run: string; file: string }> {
  const workdir = await Deno.makeTempDir({ prefix: "loom-sink-workdir-" });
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

/** The credential loomd writes: `loomd/account.ts` `AccountFile`, in the file `accountPathOf` names. */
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
  // THE PATH IS `loomd/account.ts`'s `accountPathOf`: a second credential read from a second place would be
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
function traceService() {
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
      if (parts[0] !== "traces") return new Response("no", { status: 404 });
      if (parts.length === 1) {
        const prefix = url.searchParams.get("prefix") ?? "";
        const keys = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort();
        return json({ prefix, keys, truncated: false, cursor: null });
      }
      // FIVE WHOLE COMPONENTS, and the owner first — the store's own rule, so the fold is checked against it.
      if (parts.length !== 6) {
        return json({ error: "bad_key", message: "a key is five whole components" }, 400);
      }
      const key = parts.slice(1).join("/");
      if (parts[1] !== ACCOUNT && parts[1] !== DEVICE) {
        return json({ error: "not_your_traces", message: "not this machine's owner" }, 403);
      }
      const bytes = req.method === "PUT"
        ? new Uint8Array(await req.arrayBuffer())
        : new Uint8Array();
      seen.push({ method: req.method, path: url.pathname, auth, bytes });
      if (req.method === "PUT") {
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

      const key = keyOf(workdir, run, REL);
      const captured = await captureSegment({ workdir, file, run, sink });
      assertEquals(captured.outcome, "stored", captured.because);
      assertEquals(captured.key, key);
      assertEquals(sink.calls, 1);

      // WHAT THE ROUTE RECEIVED, not what the sink believes it sent: the path the key folded to, the header
      // the routes authenticate with, and the bytes themselves.
      assertEquals(service.seen.length, 1);
      const put = service.seen[0];
      assertEquals(put.method, "PUT");
      assertEquals(
        put.path,
        "/traces/" + ACCOUNT + "/20261018T221415-ab12/run-20261018T222415/root/compacted-1.jsonl",
      );
      assertEquals(put.auth, "Bearer " + SESSION);

      // THE OBJECT IS THE ACCOUNTED RANGE: same length, same SHA-256, and the file's trailing newline is
      // OUT of it — which is what makes a later delete checkable against storage rather than against a size.
      const ledger = (await accountOf(run, consentOf(workdir))).runs[0].segments.find((l) =>
        l.rel === REL
      );
      assert(ledger, "the account knows this segment");
      assertEquals(put.bytes.length, ledger.bytes);
      assertEquals(await sha256(put.bytes), ledger.sha256);
      const text = new TextDecoder().decode(put.bytes);
      assertStringIncludes(text, ASSIST);
      assertEquals(text.endsWith("\n"), false);
      assertStringIncludes(new TextDecoder().decode(await Deno.readFile(file)), ASSIST + "\n");

      // THE OTHER THREE VERBS, on the same key, against the same store.
      const readBack = await sink.get(key);
      assertEquals(await sha256(readBack), ledger.sha256);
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
    ACCOUNT + "/20261018T221415-ab12/run-20261018T222415/root/compacted-1.jsonl",
  );
  assertEquals(
    routeKeyOf("loom-run-9f2/root/trace/trace.jsonl", ACCOUNT),
    ACCOUNT + "/-/loom-run-9f2/root/trace.jsonl",
  );
  // AN AGENT'S OWN PATH IS SEVERAL LEVELS AND A COMPONENT MAY NOT HOLD `/`: joined with the one character
  // loom's folder naming cannot produce, so the fold is reversible rather than merely pretty.
  assertEquals(
    routeKeyOf(run + "/root/agents/homepage/trace/compacted-2.jsonl", ACCOUNT),
    ACCOUNT + "/20261018T221415-ab12/run-20261018T222415/root~agents~homepage/compacted-2.jsonl",
  );
  // THE COLLISION THE FOLD EXISTS TO PREVENT: the same run-relative path in two runs is two objects.
  assert(
    routeKeyOf("sessions/a/run-1/" + REL, ACCOUNT) !==
      routeKeyOf("sessions/a/run-2/" + REL, ACCOUNT),
  );
  // AND A KEY THAT IS NOT A SEGMENT'S IS REFUSED rather than folded into a neighbour's name.
  assertEquals(routeKeyOf("root/trace/compacted-1.jsonl", ACCOUNT), null); // no run folder above the agent
  assertEquals(routeKeyOf(run + "/root/other/compacted-1.jsonl", ACCOUNT), null); // not the trace folder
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
    ACCOUNT + "/20261018T221415-ab12/run-20261018T222415/root/trace/compacted-1.jsonl/",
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
    const workdir = await Deno.makeTempDir({ prefix: "loom-chain-workdir-" });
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
        archive = summary.match(/(\S+compacted-\d+\.jsonl)/)![1];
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
      const key = keyOf(workdir, run, rel);
      const routeKey = routeKeyOf(key, ACCOUNT)!;
      const put = puts.find((p) => p.path === "/traces/" + routeKey);
      assert(put, `no PUT for ${routeKey}: ${puts.map((p) => p.path)}`);
      assertEquals(put.auth, "Bearer " + SESSION, "the device session is the credential");

      // (5) AND WHAT ARRIVED IS THE RANGE THE ACCOUNT NAMED, not the file: same LENGTH, same SHA-256 the
      // account recorded, and the trailing newline a compaction writes its archive with is OUT of
      // `[start, end)`. The sha is what makes this a comparison against the account rather than against
      // a size somebody could have agreed on twice.
      assertEquals(put.bytes.length, ledger.bytes);
      assertEquals(await sha256(put.bytes), ledger.sha256);
      const stored = new TextDecoder().decode(put.bytes);
      assert(stored.endsWith("\n") === false, "the trailing newline is outside the recorded range");
      assertStringIncludes(stored, "do six things");
      assert(
        !stored.includes("Summary of what happened:"),
        "the archive is the removed history, not the summary that replaced it",
      );

      // (6) THE STORE HOLDS IT, and it holds NOTHING ELSE OF THIS RUN'S: the objects on the service are
      // exactly the segments this run's account says are worth storing. An uploader that also sent the
      // live trace, or that stored a segment twice under two keys, fails here.
      const shouldBeStored = segments
        .filter((l) => l.kind === "archive" && l.decision.store)
        .map((l) => routeKeyOf(keyOf(workdir, run, l.rel), ACCOUNT)!)
        .sort();
      assertEquals(puts.map((p) => p.path.slice("/traces/".length)).sort(), shouldBeStored);
      // And the account can still recognise its own object: read back through the sink, byte for byte.
      const back = await (traceSinkFor(workdir) as AccountTraceSink).get(key);
      assertEquals(await sha256(back), ledger.sha256);

      // (7) AND THE TRIGGER SAID SO, in the one line a person reads to answer "did my compacted history
      // go anywhere" - written by `#compact` from the CaptureResult this PUT produced.
      assertStringIncludes(
        await Deno.readTextFile(join(run, "root", "log", "handoff.log")),
        `[loom] trace upload: stored ${key} (${ledger.bytes} bytes)`,
      );
    } finally {
      await service.close();
    }
  },
});
