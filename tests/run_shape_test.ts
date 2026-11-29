// THE RUN FOLDER SHAPES A DOOR MAKES, AND WHETHER ANY OF THEM CAN BE UPLOADED (`t20261019-051424-28aa`).
//
// THE FINDING, AS FILED: a run kept under `.loom/runs/<run>` cannot be uploaded at all, and nothing would
// notice. MEASURED 2026-10-19 (a scratch workdir with consent, a real `Rollout` that really compacted, a
// stand-in service on loopback), and the measurement is more specific than the filing in two ways:
//
//   * THE SHAPE IS NOT "A RUN OUTSIDE `.loom`". A run kept genuinely outside it — `--session /tmp/notes.jsonl`
//     keeps its runs beside that file — UPLOADS: `keyOf` names it by its own folder name and the route's `-`
//     session slot takes it. The shape that could not be uploaded was `<workdir>/.loom/runs/<run>`, which is
//     INSIDE `.loom` and has no SESSION: its key kept a `runs` level, so `routeKeyOf` answered null, `put`
//     threw before a socket was opened, and the capture reported `failed` — a word that reads as a transport
//     fault rather than as the shape of the run.
//   * TWO THINGS WERE WRONG, NOT ONE. Besides that fold, `session.ts` wrote `run.json` only when the run had
//     a conversation file, and `run.json` is what makes a folder a run AT ALL: `segments.ts` `runFolderOf` is
//     asked before anything else, so a run with no conversation of its own had no segments to send.
//
// AND NOTHING WAS VISIBLE FROM EITHER SIDE. Read off that same run's own folder, the account said the
// segment would be stored ("1 message(s), 4011 characters"); the run's log said `failed`; the page a person
// looks at simply held fewer runs than there were. `tests/trace_sink_test.ts` pins the whole chain, but only
// for the session shape both real doors make — so a door that produced any other shape uploaded nothing and
// no test went red. That is what this file is for: the property, asserted on the run folders the DOOR's own
// functions choose (never on a hand-built folder, which is exactly what would keep it green), plus the one
// end-to-end drive of the shape that used to be silent.
import { gzipForStore } from "../loom/trace_gzip.ts";
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { basename, dirname, join, relative } from "@std/path";
import { consentPathOf, setConsent } from "../loom/providers/config.ts";
import { accountOf, runFolderOf, sha256 } from "../loom/segments.ts";
import { runDir, sessionPath } from "../loom/sessions.ts";
import { writeRunStart } from "../loom/prune_runs.ts";
import { captureSegment, consentOf, keyOf } from "../loom/trace_upload.ts";
import {
  AccountTraceSink,
  credentialPathOf,
  loomKeyOf,
  routeKeyOf,
  traceSinkFor,
} from "../loom/trace_sink.ts";
import { Session } from "../loom/session.ts";
import { Rollout } from "../loom/worker/rollout.ts";
import { ScriptedProvider } from "../loom/providers/scripted.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const ACCOUNT = "u_4cd9acd137b0ac9b";
const DEVICE = "0f1e2d3c4b5a69788796a5b4c3d2e1f0";
const SEALED = "sealed-device-session";
const BIG = { input: 200_000, output: 10 };
/** One archive's path inside a run folder, which is the whole input the trigger has. */
const REL = "root/trace/history-1.jsonl";
const AT = "2026-10-19T02:11:03.842Z";

/** The credential loombot writes, in the one file `credentialPathOf` names — inside THIS workdir. */
async function writeCredential(workdir: string, origin: string): Promise<void> {
  const path = credentialPathOf(workdir);
  await Deno.mkdir(dirname(path), { recursive: true });
  await Deno.writeTextFile(
    path,
    JSON.stringify({ origin, deviceId: DEVICE, session: SEALED, account: ACCOUNT }) + "\n",
  );
}

/** The account service's four routes, on loopback: `tests/trace_sink_test.ts` has the same one, and what it
 * is here for is the PUT — the route's own record of what arrived, never the sink's belief. */
function traceService() {
  const objects = new Map<string, Uint8Array>();
  const seen: { method: string; path: string; auth: string; bytes: Uint8Array }[] = [];
  const json = (body: unknown, status = 200) => Response.json(body, { status });
  const server = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen: () => {} },
    async (req) => {
      const url = new URL(req.url);
      const auth = req.headers.get("authorization") ?? "";
      const parts = url.pathname.split("/").filter((p) => p !== "").map(decodeURIComponent);
      // THE MACHINE PREFIX IS PART OF THE ADDRESS (2026-11-08, card t20261108-195036-075d): this stand-in serves
      // what `apps/loom-account/src/traces.ts` serves, and those routes answer under `/apis/traces` now.
      if (parts[0] !== "apis" || parts[1] !== "traces") {
        return new Response("no", { status: 404 });
      }
      const store = parts.slice(2);
      if (store.length === 0) {
        return json({ keys: [...objects.keys()], truncated: false, cursor: null });
      }
      if (store.length !== 5) return json({ error: "bad_key" }, 400);
      const key = store.join("/");
      const bytes = req.method === "PUT"
        ? new Uint8Array(await req.arrayBuffer())
        : new Uint8Array();
      seen.push({ method: req.method, path: url.pathname, auth, bytes });
      if (req.method === "PUT") {
        objects.set(key, bytes);
        return json({ key });
      }
      const object = objects.get(key);
      if (object === undefined) {
        return json({ error: "no_such_segment", message: "the store holds no segment here" }, 404);
      }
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

/** `n` tool turns that report far past a 100k window, then a final one: what fires the compaction. */
function turns(n: number, tag: string): unknown[] {
  const script: unknown[] = [];
  for (let i = 0; i < n; i++) {
    script.push({ tool: "repl_run", args: { code: `return "${tag} ${i}"` }, usage: BIG });
  }
  script.push({ final: "done", usage: BIG });
  return script;
}

// ── THE SHAPE: `<workdir>/.loom/runs/<run>`, END TO END ─────────────────────────────────────────────────
//
// THE RUN FOLDER IS THE DOOR'S OWN CHOICE, and the assertion below says which one it made, because a
// hand-built `.loom/runs/run-x` would test this file's idea of the layout instead of the layout. The
// spelling that reaches it is a PATH to a conversation file sitting directly in `.loom/sessions`:
// `sessionPath` returns a path as given, and `runDir` keeps that parent out of the runs' way, because it is
// shared by every session and runs there would land among the session folders.
Deno.test({
  name:
    "the session-less shape: a run kept under .loom/runs uploads, and the account agrees with the store",
  // A real run owns timers, repls and subprocesses, and `Deno.serve` is in this process: what these two
  // sanitizers would report on is the fixture rather than the chain.
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const workdir = await scratchDir("loom-run-shape-");
    const service = traceService();
    try {
      const session = sessionPath(join(workdir, ".loom", "sessions", "notes.jsonl"), workdir);
      await Deno.mkdir(dirname(session), { recursive: true });
      await Deno.writeTextFile(session, "");
      // THE DOOR'S OWN TWO CALLS (`session.ts`): the run folder, then the marker that makes it a run.
      const run = runDir(session, workdir);
      writeRunStart(run);
      assertEquals(
        join(run, ".."),
        join(workdir, ".loom", "runs"),
        "not the shape this test is about",
      );

      // CONSENT AND THE CREDENTIAL, IN THIS WORKDIR AND NOWHERE ELSE: `~/.loom/consent.json` is never read.
      setConsent(consentPathOf(workdir), true, new Date(AT));
      await writeCredential(workdir, service.url);

      // A REAL RUN THAT REALLY COMPACTS, in that run folder — the same `logDir: run` the door passes.
      const rollout = new Rollout({
        workdir,
        logDir: run,
        task: "do six things " + "x".repeat(4000),
        provider: new ScriptedProvider(turns(6, "runs") as never),
        maxContext: 100_000,
      });
      let archive = "";
      try {
        await rollout.run();
        const root = rollout.root!;
        assert(root.compactions >= 1, "the run never reached the trigger");
        const summary = (root.transcript[1] as { content: { text: string }[] }).content
          .map((b) => b.text).join("");
        archive = summary.match(/(\S+history-\d+\.jsonl)/)![1];
      } finally {
        await rollout.close();
      }
      const rel = relative(run, archive);

      // (1) THE KEY. This is the fold that used to be unnameable: `runs/run-x/root/trace/history-1.jsonl`
      // was refused by `routeKeyOf`, and the run uploaded nothing. The rule is the route's own: a run with no
      // session has no session level, so the run's slot is the run folder's name and nothing else.
      assertEquals(await runFolderOf(archive), run, `${archive} is not inside a run folder`);
      const key = keyOf(workdir, run, rel);
      assertEquals(
        key,
        basename(run) + "/" + rel,
        "the key kept a level the route has no slot for",
      );
      // **THE KEY THE SINK PUTS IS THE STORED FORM** (2026-11-29): since a segment is written gzipped its key's
      // last component ends `.gz` (`loom/trace_gzip.ts`), and `captureSegment` folds THAT key. Asking the route
      // for the recorded name instead asked about a key nothing puts under, which is why this test saw no PUT.
      const stored = await gzipForStore(key, new Uint8Array());
      const routeKey = routeKeyOf(stored.key, ACCOUNT);
      assert(routeKey !== null, `${key} is not a key the route can name`);
      assertEquals(
        routeKey.startsWith(ACCOUNT + "/-/"),
        true,
        "a run with no session takes the `-` slot",
      );
      // AND THE ROUND TRIP, which is what makes a listing and a delete address the object a put made.
      // THE ROUND TRIP IS THE STORED FORM'S: a listing answers with the `.gz` key a put was handed.
      assertEquals(loomKeyOf(routeKey, ACCOUNT), stored.key);

      // (2) IT REACHED THE STORE. The account is read off this run's OWN folder with the consent this
      // workdir holds — the same two inputs the trigger used — so the comparison is against what the run
      // itself says should be stored, and the assertion that would have failed before is that the two
      // sides agree at all: the account said `store` while the sink said nothing could be named.
      const segments = (await accountOf(run, consentOf(workdir))).runs[0].segments;
      const ledger = segments.find((l) => l.rel === rel);
      assert(ledger, `${rel} is not a segment of ${run}: ${segments.map((l) => l.rel)}`);
      assertEquals(ledger.decision.store, true, ledger.decision.because);
      const puts = service.seen.filter((c) => c.method === "PUT");
      const put = puts.find((p) => p.path === "/apis/traces/" + routeKey);
      assert(put, `no PUT for ${routeKey}: ${puts.map((p) => p.path)}`);
      assertEquals(put.auth, "Bearer " + SEALED, "the device session is the credential");
      // And the bytes are the range the ACCOUNT recorded, not the file: same length, same SHA-256.
      // **THE BYTES PUT ARE THE STORED FORM** (2026-11-29): a segment travels gzipped, so the PUT carries the
      // gzipped range and the LEDGER still records the file's own length and hash - the account's numbers are
      // about the file, and the store's are about the object. What is asserted is that the two agree: the
      // object decompresses to exactly the range the account recorded.
      const back = new Uint8Array(
        await new Response(
          new Blob([put.bytes as BlobPart]).stream().pipeThrough(new DecompressionStream("gzip")),
        ).arrayBuffer(),
      );
      assertEquals(back.length, ledger.bytes);
      assertEquals(await sha256(back), ledger.sha256);
      assertEquals(
        service.objects.has(routeKey),
        true,
        "the store holds the key the route was given",
      );

      // (3) AND THE RUN SAID SO, in the one line a person reads to answer "did my compacted history go
      // anywhere". Before this fix the same line read `failed`, which is a word about a transport.
      assertStringIncludes(
        await Deno.readTextFile(join(run, "root", "log", "handoff.log")),
        // **THE LINE NAMES THE KEY THAT WAS STORED AND THE BYTES THAT WERE SENT** (2026-11-29): since a segment
        // travels gzipped, the stored key ends `.gz` and the count is the object's length - the ledger's
        // `bytes` is the FILE's, and the account's numbers describe the file.
        `[loom] trace upload: stored ${stored.key} (${put.bytes.length} of ${ledger.bytes} bytes)`,
      );
    } finally {
      await service.close();
    }
  },
});

// ── THE PROPERTY: EVERY RUN FOLDER THE DOOR CAN CHOOSE IS ONE THAT CAN BE UPLOADED ─────────────────────
//
// This is the test that goes red if a door starts producing a run shape nothing can upload, which is what
// the card asked for and what nothing in this suite did before: the folders below are the DOOR's own
// answers (`sessionPath` then `runDir`), reached through the same two functions `session.ts` calls, and
// every one of them is asked for a key the route can read back. A hand-built `.loom/runs/run-x` would have
// kept the old fold green; these cannot.
//
// The relative spellings are here on purpose: they were the second half of the same bug, and they were
// MEASURED — `--session .loom/sessions/notes.jsonl` from the workdir put its run in
// `<workdir>/.loom/sessions/run-<stamp>` (among the session folders, which is the thing `runDir`'s
// exception exists to prevent) because it compared a relative folder with an absolute one. The workdir is
// `Deno.cwd()` so a relative path names the directory the person meant — no `chdir`, which in a parallel
// suite is everyone's state.
Deno.test("every spelling of the session flag reaches a run folder whose key the route can read back", async () => {
  const workdir = Deno.cwd();
  const spellings: (string | undefined)[] = [
    undefined, // no flag at all: `sessionPath` starts a fresh session folder
    "work", // a NAME: the folder layout, resumed or started
    "./notes.jsonl", // a PATH beside the process, outside `.loom`
    ".loom/sessions/notes.jsonl", // a relative PATH directly inside `.loom/sessions`
    join(workdir, ".loom", "sessions", "notes.jsonl"), // the same file, spelled absolutely
    join(workdir, "elsewhere", "notes.jsonl"),
    "/tmp/outside/notes.jsonl",
  ];
  for (const spec of spellings) {
    const file = sessionPath(spec, workdir);
    const run = runDir(file, workdir);
    if (join(run, "..") === join(workdir, ".loom", "sessions")) {
      // THE RUN LANDING AMONG THE SESSION FOLDERS IS ITS OWN DEFECT: `listSessions` reads that folder.
      assert(false, `--session ${spec} put its run beside the sessions: ${run}`);
    }
    // **THE KEY IS THE STORED FORM** (2026-11-29): a segment is PUT as `<name>.gz` (`trace_gzip.ts`), and the
    // route is asked of THAT key - asking it of the recorded name asked about an object nothing writes, and
    // then compared a listing's answer against the wrong side.
    const key = (await gzipForStore(keyOf(workdir, run, REL), new Uint8Array())).key;
    const route = routeKeyOf(key, ACCOUNT);
    assert(
      route !== null,
      `--session ${spec}: runDir chose ${run}, whose key ${key} no route can name`,
    );
    assertEquals(
      loomKeyOf(route, ACCOUNT),
      key,
      "a listing must answer with the key a put was handed, or a delete addresses another object",
    );
  }

  // AND THE SHAPE WITH NO CONVERSATION FILE AT ALL — `runDir(undefined, …)`, the shape the finding names.
  // No door passes `undefined` today (`main.ts` always resolves a session file, `loombot` always passes
  // `conversationFile`), which is why the property above is asserted over the spellings that ARE reachable
  // as well as this one: the card's question is what happens when a door starts producing it.
  const bare = runDir(undefined, workdir);
  assertEquals(join(bare, ".."), join(workdir, ".loom", "runs"));
  const bareKey = (await gzipForStore(keyOf(workdir, bare, REL), new Uint8Array())).key;
  const route = routeKeyOf(bareKey, ACCOUNT);
  assert(
    route !== null,
    `runDir(undefined, …) = ${bare} names a run nothing can upload: ${bareKey}`,
  );
  assertEquals(loomKeyOf(route, ACCOUNT), bareKey);
});

// ── THE MARKER: A RUN WITH NO CONVERSATION FILE IS STILL A RUN ─────────────────────────────────────────
//
// `run.json` is not bookkeeping: `segments.ts` `runFolderOf` walks up looking for it and answers null
// without it, so a folder without one is not a run and holds no segments to send. This is `Session.open` —
// the door — with no session file, which is the only way to reach the shape without spelling a path.
Deno.test({
  name:
    "the door's marker: a run with no conversation file is still marked, so its archive is a segment",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const workdir = await scratchDir("loom-run-shape-bare-");
    const script = join(workdir, "script.json");
    await Deno.writeTextFile(script, JSON.stringify([{ final: "ok" }]));
    const session = await Session.open({
      workdir,
      provider: "scripted:" + script,
      task: "",
      mode: "interactive",
      maxContext: 200_000,
      maxProcesses: 8,
    });
    try {
      assertEquals(join(session.runDir, ".."), join(workdir, ".loom", "runs"));
      const rec = JSON.parse(await Deno.readTextFile(join(session.runDir, "run.json")));
      assertEquals(rec.pid, Deno.pid, "the record is on disk before the run does anything");
      // THE PROVIDER IS RECORDED TOO, not only the pid: `/model`'s whole promise is that "which model
      // answered this" stays answerable afterwards, and `session.ts` puts the spec it was built from here
      // (`writeRunStart(run, opts.provider)`). The half above it — that `/model` writes the field that
      // resolves to this spec — is `commands_test.ts`'s `model:` block.
      assertEquals(
        rec.provider,
        "scripted:" + script,
        "run.json names the provider the run was built with",
      );
      // THE PROPERTY `run.json` IS FOR, stated where it is decided: a path inside this folder is a segment
      // because the folder is a run.
      assertEquals(await runFolderOf(join(session.runDir, REL)), session.runDir);
    } finally {
      await session.close();
      await Deno.remove(workdir, { recursive: true }).catch(() => {});
    }
  },
});

// ── THE RESIDUE: WHAT IS STILL NOT NAMEABLE IS REFUSED BY NAME ─────────────────────────────────────────
//
// The two shapes above are made uploadable. Any OTHER shape a person can spell — the one below is a run
// folder that is neither a session folder nor `.loom/runs` — still cannot be folded to a route, and the
// requirement is that this is a SENTENCE rather than a silence. It is asserted on the capture's outcome,
// because that outcome is the word the run's own log prints, and `failed` is the word it printed before:
// a reader takes `failed` for a network or a credential, not for the shape of their run.
Deno.test("a key the transport cannot name is refused BY NAME, and nothing is asked of any store", async () => {
  const workdir = await scratchDir("loom-run-shape-refuse-");
  const run = join(
    workdir,
    ".loom",
    "sessions",
    "20261019T051424-ab12",
    "nested",
    "run-20261019T052424",
  );
  await Deno.mkdir(join(run, "root", "trace"), { recursive: true });
  await Deno.writeTextFile(join(run, "run.json"), "{}");
  await Deno.writeTextFile(
    join(run, REL),
    '{"role":"user","content":"do the thing"}\n' +
      '{"role":"assistant","content":"done","tool_calls":[]}\n',
  );
  setConsent(consentPathOf(workdir), true, new Date(AT));
  // A PORT NOBODY IS LISTENING ON, so a sink that tried would fail on the net and this test could not be
  // read as "the refusal was the network's".
  await writeCredential(workdir, "http://127.0.0.1:9");
  const sink = traceSinkFor(workdir) as AccountTraceSink;
  assert(sink instanceof AccountTraceSink, "consent is on and a credential is on disk");

  const capped = await captureSegment({
    workdir,
    file: join(run, REL),
    run,
    sink,
    // A RUN INSIDE A SESSION FOLDER BUT NOT ITS OWN: `sessions/<session>/<more>/<run>`, which is neither of
    // the two shapes `keyOf` names. Handed in rather than reached, because what is under test is what a key
    // that cannot be folded produces.
    key: "sessions/20261019T051424-ab12/nested/run-20261019T052424/" + REL,
  });
  assertEquals(capped.outcome, "unnameable-key", capped.because);
  assertEquals(capped.stored, false);
  assertStringIncludes(capped.because, "is not a segment key this transport can name");
  assertEquals(sink.calls, 0, "no verb reached the network, so this is not a failure of one");
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
