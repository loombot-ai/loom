// CONSENT, THE TRIGGER, AND THE PROMISE — the half of `t20261018-222415-fb7e` that does not depend on the
// transport. Three things are pinned here, and each one is pinned so that the change it guards against turns
// it RED:
//
//   * THE CONSENT RECORD is per workdir, is recorded WITH A TIME, and a REVOKE IS NOT A DELETE — the record
//     survives with its original time in it, and the objects stay in the store. A test that only asserted
//     "uploads are off now" would pass against an implementation that deleted the file, which destroys
//     exactly the half ("was this ever on, and since when") the card asked for.
//   * THE DECISION IS `decideSegment`'s AND NOT A SECOND RULE. With consent off NOTHING is stored, and with
//     consent on an archive of blank lines is still dropped — BY THE SAME FUNCTION, quoting its reason, so a
//     filter that drifted out of `loom/segments.ts` shows up as a failed assertion here.
//   * THE PROMISE: WITH CONSENT OFF NOTHING OPENS A SOCKET. Asserted as a MECHANISM and not as a grep — a
//     sink that opens a real socket and a process denied the net — in both directions, so the green run is
//     evidence rather than a coincidence: with consent OFF the sink is never reached under `net: false`, and
//     with consent ON the very same sink and the very same permission FAILS on the socket.
//
// The store is a DIRECTORY (`tools/fake_store.ts`), so "the object is gone" is assertable as an ABSENCE:
// through the sink (`get` rejects, `list` forgets the key) and through the filesystem a person would look at.
// A fake that remembered what it had been asked to delete could not be probed at all.
import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import { join, relative } from "@std/path";
import { captureSegment, consentOf, keyOf, type Sink, workdirOf } from "../loom/trace_upload.ts";
import { GZIP_SUFFIX, isGzipBytes } from "../loom/trace_gzip.ts";
import {
  ConfigError,
  consentPathOf,
  readConsentSection,
  setConsent,
} from "../loom/providers/config.ts";
import { accountOf, decideSegment, parseSegmentPath, segmentRefsOf } from "../loom/segments.ts";
import { FakeStore } from "../tools/fake_store.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
import { compressFinal } from "../loom/run_gzip.ts";

const USER = '{"role":"user","content":"do the thing"}';
const ASSIST = '{"role":"assistant","content":"done","tool_calls":[]}';

const REL = "root/trace/history-1.jsonl";
const LIVE = "root/trace/trace.jsonl";
const BLANK = "root/trace/history-2.jsonl";

/** A workdir with one session and one run in it — the real layout, so `workdirOf` has a real `.loom/` to
 * find and the object KEYS are the ones a person would see. */
async function fixture(): Promise<{ workdir: string; run: string; file: string }> {
  const workdir = await scratchDir("loom-upload-workdir-");
  const run = join(workdir, ".loom", "sessions", "20261018T221415-ab12", "run-20261018T222415");
  await Deno.mkdir(join(run, "root", "trace"), { recursive: true });
  await Deno.writeTextFile(join(run, "run.json"), "{}");
  // TWO MESSAGES AND A TRAILING NEWLINE: so the object's bytes are provably the RECORDED RANGE rather than
  // the file (the newline at the end is outside `[start, end)`).
  await Deno.writeTextFile(join(run, REL), USER + "\n" + ASSIST + "\n");
  // NOTHING TO STORE: the content rule's case, and the one a size rule gets wrong.
  await Deno.writeTextFile(join(run, BLANK), "\n\n\n");
  await Deno.writeTextFile(join(run, LIVE), USER + "\n");
  // NOT A SEGMENT: a repl's transcript — a trace-named file that is not on the agent-folder grammar.
  await Deno.mkdir(join(run, "root", "repl", "default", "trace"), { recursive: true });
  await Deno.writeTextFile(
    join(run, "root", "repl", "default", "trace", "trace.jsonl"),
    USER + "\n",
  );
  return { workdir, run, file: join(run, REL) };
}

async function store(): Promise<FakeStore> {
  const root = await scratchDir("loom-upload-store-");
  return new FakeStore(join(root, "bucket"));
}

/** Every object in a store, read off the FILESYSTEM — the probe a person would run. */
async function objectsOnDisk(root: string): Promise<string[]> {
  const found: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    for await (const e of Deno.readDir(dir)) {
      const path = join(dir, e.name);
      if (e.isDirectory) await walk(path);
      else found.push(relative(root, path));
    }
  };
  await walk(root).catch(() => {});
  return found.sort();
}

Deno.test("consent: per workdir, recorded WITH A TIME, and a revoke keeps the record", async () => {
  const { workdir } = await fixture();
  const path = consentPathOf(workdir);
  assertEquals(path, join(workdir, ".loom", "consent.json"));

  // ABSENT IS OFF — the posture, not a default, and there is no spelling of "unknown" that lets a byte out.
  assertEquals(readConsentSection(path), null);
  assertEquals(consentOf(workdir), { upload: false });

  const on = setConsent(path, true, new Date("2026-10-19T02:11:03.842Z"));
  assertEquals(on, { upload: true, at: "2026-10-19T02:11:03.842Z" });
  assertEquals(readConsentSection(path), { upload: true, at: "2026-10-19T02:11:03.842Z" });
  assertEquals(consentOf(workdir), { upload: true, at: "2026-10-19T02:11:03.842Z" });
  assertEquals(
    (await Deno.stat(path)).mode! & 0o777,
    0o600,
    "the record is written 0600, like the relay's",
  );

  // REVOKING IS TURNING IT OFF. The record still stands, with the time it was given: that is the fact a
  // person is entitled to read afterwards, and deleting the file would destroy exactly it.
  const off = setConsent(path, false, new Date("2026-10-19T02:30:00Z"));
  assertEquals(off, { upload: false, at: "2026-10-19T02:11:03.842Z" });
  assertEquals(readConsentSection(path), { upload: false, at: "2026-10-19T02:11:03.842Z" });
  assert((await Deno.stat(path)).isFile, "the record outlives the consent it recorded");

  // A REVOKE OF A WORKDIR THAT NEVER CONSENTED writes nothing: there is no time to carry, and inventing one
  // would be an account of a consent nobody gave.
  const never = await fixture();
  assertEquals(setConsent(consentPathOf(never.workdir), false), null);
  assertEquals(readConsentSection(consentPathOf(never.workdir)), null);
});

Deno.test("consent: a record with no TIME is refused, and a malformed one lets nothing through", async () => {
  const { workdir, file } = await fixture();
  const path = consentPathOf(workdir);

  // The card's requirement is a consent recorded WITH A TIME, so a record without one is refused by name
  // rather than read as a consent from some unstated moment.
  await Deno.writeTextFile(path, '{"upload": true}');
  assertThrows(() => readConsentSection(path), ConfigError);
  await Deno.writeTextFile(path, '{"upload": "yes", "at": "now"}');
  assertThrows(() => readConsentSection(path), ConfigError);
  await Deno.writeTextFile(
    path,
    '{"upload": true, "at": "2026-10-19T02:11:03.842Z", "why": "because"}',
  );
  assertThrows(() => readConsentSection(path), ConfigError);

  // AND THE CAPTURE FAILS CLOSED on it: the throw is reported as an outcome and nothing is put, so a record
  // nobody can read is not a record that lets bytes out.
  const bucket = await store();
  const r = await captureSegment({ workdir, file, sink: bucket });
  assertEquals(r.stored, false);
  assertEquals(r.outcome, "failed");
  assertStringIncludes(r.because, "unknown field");
  assertEquals(await bucket.list(""), []);
});

/** THE STORED BYTES, GUNZIPPED: the object as the file it came from. The one read every assertion below makes. */
async function original(bytes: Uint8Array): Promise<Uint8Array> {
  const out = await new Response(
    new Blob([bytes as unknown as BlobPart]).stream().pipeThrough(new DecompressionStream("gzip")),
  ).arrayBuffer();
  return new Uint8Array(out);
}

Deno.test("trigger: the object is the RECORDED RANGE, and the decision is decideSegment's own", async () => {
  const { workdir, run, file } = await fixture();
  const bucket = await store();

  // CONSENT OFF: nothing is stored, and the reason is the consent's rather than the content's.
  const refused = await captureSegment({ workdir, file, run, sink: bucket });
  assertEquals(refused.outcome, "no-consent");
  assertEquals(refused.stored, false);
  assertEquals(await bucket.list(""), []);

  setConsent(consentPathOf(workdir), true, new Date("2026-10-19T02:11:03.842Z"));

  const rel = relative(run, file);
  const captured = await captureSegment({ workdir, file, run, sink: bucket });
  assertEquals(captured.outcome, "stored");
  // THE KEY SAYS HOW THE OBJECT IS STORED (2026-11-29): the seam's key plus the gzip suffix on its last
  // component, which is what the read side keys on.
  assertEquals(captured.key, keyOf(workdir, run, rel) + GZIP_SUFFIX);
  assertEquals(
    captured.key,
    "sessions/20261018T221415-ab12/run-20261018T222415/" + REL + GZIP_SUFFIX,
  );

  // WHAT LANDED IS THE ACCOUNT'S RANGE, not the file: same length once gunzipped, same SHA-256, and the
  // trailing newline is OUT of it — which is what makes a later delete checkable against storage.
  const account = await accountOf(run, consentOf(workdir));
  const ledger = account.runs[0].segments.find((l) => l.rel === rel);
  assert(ledger, "the account knows this segment");
  const object = await bucket.get(captured.key!);
  // THE STORED OBJECT IS GZIP, and the bytes it holds are the range: the suffix is not a claim the bytes
  // do not keep.
  assert(isGzipBytes(object), "the object under a .gz key is not gzip");
  const range = await original(object);
  assertEquals(range.length, ledger.bytes);
  assertEquals(ledger.bytes, (USER + "\n" + ASSIST).length);
  assertStringIncludes(
    new TextDecoder().decode(range),
    ASSIST,
  );
  assertEquals(new TextDecoder().decode(range).endsWith("\n"), false);
  // AND THE TWO NUMBERS THE RESULT CARRIES ARE THE TWO FACTS: the range's length, and what was put.
  assertEquals(captured.bytes, ledger.bytes);
  assertEquals(captured.storedBytes, object.length);
  assertStringIncludes(new TextDecoder().decode(await Deno.readFile(file)), ASSIST + "\n");

  // THE CONTENT RULE IS `decideSegment`'s AND THE REASON QUOTED IS ITS SENTENCE — the anti-drift assertion:
  // a second rule living in the uploader could agree on this case and disagree on the next one, but it
  // could not quote the decision.
  const blank = await captureSegment({ workdir, file: join(run, BLANK), run, sink: bucket });
  assertEquals(blank.outcome, "empty");
  assertEquals(
    blank.because,
    decideSegment({ lines: 0, messages: 0, contentChars: 0 }, consentOf(workdir)).because,
  );
  assertEquals((await bucket.list("")).length, 1, "the empty archive added nothing");

  // AND A TRACE-NAMED FILE THAT IS NOT A SEGMENT IS NOT STORED: the tree rule, applied by `parseSegmentPath`
  // and not by a filename test in the uploader.
  const repl = join(run, "root", "repl", "default", "trace", "trace.jsonl");
  assertEquals(parseSegmentPath(relative(run, repl)), null);
  const stranger = await captureSegment({ workdir, file: repl, run, sink: bucket });
  assertEquals(stranger.outcome, "not-a-segment");
  assertEquals((await bucket.list("")).length, 1);
});

Deno.test("trigger: the run folder is DERIVED from the file when the caller does not name one", async () => {
  // THE AGENT'S OWN CALL SHAPE: a compaction knows the file it just wrote and the workdir it is in, and
  // nothing else - so the run the key is built from has to come off the path (`runFolderOf`). If that
  // derivation were wrong, the objects would land under a key naming the wrong run, which is a collision
  // and not a visible failure.
  const { workdir, run } = await fixture();
  const bucket = await store();
  setConsent(consentPathOf(workdir), true);
  const derived = await captureSegment({ workdir, file: join(run, LIVE), sink: bucket });
  assertEquals(derived.outcome, "stored");
  assertEquals(derived.key, keyOf(workdir, run, LIVE) + GZIP_SUFFIX);
  assertEquals(await bucket.list(""), [derived.key]);
});

Deno.test("trigger: with no sink, consent ON still sends nothing and says so", async () => {
  const { workdir, run, file } = await fixture();
  setConsent(consentPathOf(workdir), true);
  // THE STATE OF THIS MACHINE: the transport half does not exist, so nothing constructs a sink — and the
  // capture reports that rather than pretending to have uploaded.
  const r = await captureSegment({ workdir, file, run });
  assertEquals(r.outcome, "no-sink");
  assertEquals(r.stored, false);
});

Deno.test("delete: the object is GONE from the store, and a probe reads the absence", async () => {
  const { workdir, run, file } = await fixture();
  const bucket = await store();
  setConsent(consentPathOf(workdir), true);

  const stored = await captureSegment({ workdir, file, run, sink: bucket });
  assertEquals(stored.outcome, "stored");
  const key = stored.key!;
  assertEquals(await bucket.list(""), [key]);
  assertEquals((await objectsOnDisk(bucket.root)).length, 1);

  await bucket.delete(key);

  // THE ASSERTION THAT MATTERS. Not "a record says it was deleted": the object is not there, read back
  // through the sink AND off the filesystem, and `get` REJECTS rather than answering with nothing.
  await assertRejects(() => bucket.get(key), Deno.errors.NotFound);
  assertEquals(await bucket.list(""), []);
  assertEquals(await bucket.list("sessions/"), []);
  assertEquals(await objectsOnDisk(bucket.root), []);
  // Deleting one that is already gone is not an error: a delete a caller repeats must not become a failure.
  await bucket.delete(key);
});

Deno.test("revoke: it stops FUTURE uploads and does not delete what is already stored", async () => {
  const { workdir, run, file } = await fixture();
  const bucket = await store();
  const path = consentPathOf(workdir);
  setConsent(path, true, new Date("2026-10-19T02:11:03.842Z"));

  const first = await captureSegment({ workdir, file, run, sink: bucket });
  assertEquals(first.outcome, "stored");

  setConsent(path, false, new Date("2026-10-19T02:30:00Z"));

  // FUTURE UPLOADS STOP — the next segment (the live transcript) is refused, and the store is untouched.
  const after = await captureSegment({ workdir, file: join(run, LIVE), run, sink: bucket });
  assertEquals(after.outcome, "no-consent");
  assertEquals(await bucket.list(""), [first.key]);

  // AND THE REVOKE DID NOT DELETE ANYTHING: what a user removed is removed because they removed it, and
  // what they did not remove is still there. Turning consent off is not a silent purge.
  await bucket.delete(first.key!);
  assertEquals(await bucket.list(""), []);
  setConsent(path, true, new Date("2026-10-19T03:00:00Z"));
  setConsent(path, false, new Date("2026-10-19T03:01:00Z"));
  assertEquals(await bucket.list(""), [], "a revoke never resurrects what a user removed");
  assertEquals(await objectsOnDisk(bucket.root), []);
});

/**
 * A SINK THAT OPENS A SOCKET — the control that makes the two tests below evidence rather than celebration.
 *
 * It counts every verb it is handed, so "the uploader never reached the store" is an assertion about the
 * sink rather than an inference from an empty bucket, and its `put` does a real `Deno.connect`: under a
 * process denied the net that fails, LOUDLY, which is the point.
 */
class SocketSink implements Sink {
  calls = 0;
  constructor(readonly endpoint = { hostname: "127.0.0.1", port: 9 }) {}
  async put(): Promise<void> {
    this.calls++;
    const conn = await Deno.connect(this.endpoint);
    conn.close();
  }
  list(): Promise<string[]> {
    this.calls++;
    return Promise.resolve([]);
  }
  get(): Promise<Uint8Array> {
    this.calls++;
    return Promise.resolve(new Uint8Array());
  }
  delete(): Promise<void> {
    this.calls++;
    return Promise.resolve();
  }
}

/** The permissions a test needs to build a fixture and read one back, with the NET taken away. */
const NO_NET = { net: false, read: true, write: true, env: true, sys: true, run: true } as const;

Deno.test({
  name: "promise: with consent OFF nothing opens a socket, in a process that cannot",
  permissions: NO_NET,
  fn: async () => {
    const { workdir, run, file } = await fixture();
    const sink = new SocketSink();
    const r = await captureSegment({ workdir, file, run, sink });
    // Consent is off — and this is a mechanism, not a grep: any socket in this process is a failure, so a
    // green run with a socket-opening sink proves the code path never got there.
    assertEquals(r.outcome, "no-consent");
    assertEquals(sink.calls, 0, "the store was never reached");
  },
});

Deno.test({
  name:
    "promise: the control — the SAME sink under the SAME denied net does reach for a socket when consent is ON",
  permissions: NO_NET,
  fn: async () => {
    const { workdir, run, file } = await fixture();
    setConsent(consentPathOf(workdir), true);
    const sink = new SocketSink();
    const r = await captureSegment({ workdir, file, run, sink });
    // WITHOUT THIS TEST THE ONE ABOVE IS WORTHLESS: if the sink were not really a socket, or the net were
    // not really denied, "consent off stored nothing" would be true for reasons that have nothing to do
    // with consent. Here consent is the only thing that changed, and the failure is the net's.
    assertEquals(sink.calls, 1, "consent on, so the store IS reached");
    assertEquals(r.stored, false);
    assertEquals(r.outcome, "failed");
    assertStringIncludes(r.because, "Requires net access");
  },
});

Deno.test({
  name: "the command: consent OFF is green under --deny-net and stores nothing; consent ON stores",
  // Spawns Deno processes, so it is slower than the others and is run without the suite's sanitizers.
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const { workdir, run } = await fixture();
    const cwd = new URL("..", import.meta.url).pathname;
    const runTool = async (args: string[], storeDir: string) => {
      const cmd = new Deno.Command(Deno.execPath(), {
        args: ["run", "-A", ...args, run, "--fake", storeDir],
        stdout: "piped",
        stderr: "piped",
        cwd,
      });
      const out = await cmd.output();
      const dec = new TextDecoder();
      return { code: out.code, stdout: dec.decode(out.stdout), stderr: dec.decode(out.stderr) };
    };
    /** A count off the tool's own tally, so the assertion is on the number and not on the spacing. */
    const count = (stdout: string, label: string): number => {
      const m = new RegExp("^\\s+" + label + "\\s+(\\d+)", "m").exec(stdout);
      return m ? Number(m[1]) : NaN;
    };

    // CONSENT OFF, UNDER `--deny-net`: any socket in the process would be a hard failure, and the run is
    // green with nothing stored.
    const offStore = await store();
    const off = await runTool(
      ["--deny-net", "tools/trace_upload.ts", "--consent", "off"],
      offStore.root,
    );
    assertEquals(off.code, 0, off.stderr);
    assertEquals(count(off.stdout, "no-consent"), 3);
    assertEquals(
      count(off.stdout, "stored"),
      NaN,
      "the tool prints no stored line when nothing was stored",
    );
    assertStringIncludes(off.stdout, "OFF  (no record in " + consentPathOf(workdir));
    assertEquals(await offStore.list(""), []);
    assertEquals(await objectsOnDisk(offStore.root), []);

    // CONSENT ON, THE SAME COMMAND (bar the word): the segments go to the store, the empty archive does not.
    const onStore = await store();
    const on = await runTool(["tools/trace_upload.ts", "--consent", "on"], onStore.root);
    assertEquals(on.code, 0, on.stderr);
    assertEquals(count(on.stdout, "stored"), 2);
    assertEquals(count(on.stdout, "empty"), 1);
    assertStringIncludes(on.stdout, "ON   since ");
    assertStringIncludes(on.stdout, "2 object(s)");
    assertEquals(await onStore.list(""), [
      "sessions/20261018T221415-ab12/run-20261018T222415/" + REL + GZIP_SUFFIX,
      "sessions/20261018T221415-ab12/run-20261018T222415/" + LIVE + GZIP_SUFFIX,
    ]);

    // AND A REVOKE, WHICH IS THE TRUE PAIR: the same command with `off`, a fresh store, `--deny-net` again —
    // everything about it is identical except the consent, and now the consent has been ON and was revoked.
    const revokedStore = await store();
    const revoked = await runTool(
      ["--deny-net", "tools/trace_upload.ts", "--consent", "off"],
      revokedStore.root,
    );
    assertEquals(revoked.code, 0, revoked.stderr);
    assertEquals(count(revoked.stdout, "no-consent"), 3);
    assertStringIncludes(revoked.stdout, "OFF  (the consent on record was given 2026-");
    assertEquals(await revokedStore.list(""), []);
  },
});

Deno.test({
  name: "the command: --list and --delete probe the store rather than trusting it",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const { workdir, run } = await fixture();
    const bucket = await store();
    setConsent(consentPathOf(workdir), true);
    // THE KEY THE OBJECT IS ACTUALLY STORED UNDER, taken from the capture rather than spelled here: the
    // command has to list and delete what was stored, and what was stored is the compressed form.
    const captured = await captureSegment({ workdir, file: join(run, REL), run, sink: bucket });
    assertEquals(captured.outcome, "stored");
    const key = captured.key!;

    const cwd = new URL("..", import.meta.url).pathname;
    const list = await new Deno.Command(Deno.execPath(), {
      args: ["run", "-A", "tools/trace_upload.ts", run, "--fake", bucket.root, "--list"],
      stdout: "piped",
      stderr: "piped",
      cwd,
    }).output();
    const before = new TextDecoder().decode(list.stdout);
    assertStringIncludes(before, key);

    const del = await new Deno.Command(Deno.execPath(), {
      args: ["run", "-A", "tools/trace_upload.ts", run, "--fake", bucket.root, "--delete", key],
      stdout: "piped",
      stderr: "piped",
      cwd,
    }).output();
    const after = new TextDecoder().decode(del.stdout);
    assertEquals(del.code, 0, new TextDecoder().decode(del.stderr));
    assertEquals(
      after.includes(key),
      false,
      "the listing after the delete does not name the object",
    );
    assertStringIncludes(after, "0 object(s)");
    assertEquals(await objectsOnDisk(bucket.root), []);
  },
});

Deno.test({
  name: "the account command prints the workdir's consent and its time",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const { workdir, run } = await fixture();
    const cwd = new URL("..", import.meta.url).pathname;
    const segments = async () => {
      const out = await new Deno.Command(Deno.execPath(), {
        args: ["run", "-A", "--deny-net", "tools/trace_segments.ts", run],
        stdout: "piped",
        stderr: "piped",
        cwd,
      }).output();
      return { code: out.code, stdout: new TextDecoder().decode(out.stdout) };
    };

    // NOT RECORDED, SAID AS SUCH — the state a workdir is in before anybody consents.
    const never = await segments();
    assertStringIncludes(never.stdout, "consent      OFF  (no record: " + consentPathOf(workdir));

    // RECORDED: the state AND the time, because a consent a person cannot read is not one.
    setConsent(consentPathOf(workdir), true, new Date("2026-10-19T02:11:03.842Z"));
    const on = await segments();
    assertEquals(on.code, 0);
    assertStringIncludes(on.stdout, "consent      ON   since 2026-10-19T02:11:03.842Z");

    // REVOKED: off, and the time it was given still readable.
    setConsent(consentPathOf(workdir), false);
    const off = await segments();
    assertStringIncludes(
      off.stdout,
      "consent      OFF  (the consent on record was given 2026-10-19T02:11:03.842Z)",
    );
  },
});

Deno.test("segments: a run, a session and a sessions root all resolve to the same segments", async () => {
  const { workdir, run } = await fixture();
  const session = join(workdir, ".loom", "sessions", "20261018T221415-ab12");
  const root = join(workdir, ".loom", "sessions");

  const of = async (path: string) => (await segmentRefsOf(path)).map((r) => r.rel).sort();
  const expected = [REL, BLANK, LIVE].sort();
  assertEquals(await of(run), expected);
  assertEquals(await of(session), expected);
  assertEquals(await of(root), expected);
  // and the refs carry the run FOLDER, which is what an object key is built from
  assertEquals((await segmentRefsOf(root)).every((r) => r.run === run), true);
  // AND THE WALK DOES NOT FOLLOW THE ACCOUNT: `segmentRefsOf` reads no bytes at all, which is what lets a
  // consent-off run of the uploader be free.
  assertEquals(workdirOf(join(run, REL)), workdir);
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
Deno.test("capture: a segment named by its .gz path is the PLAIN rel's segment - same key, same bytes", async () => {
  // A finished run keeps `history-1.jsonl` as `history-1.jsonl.gz` (`loom/run_gzip.ts`), and a listing names
  // the `.gz`. `capture` strips the suffix, so a re-upload stores under the key the first upload used.
  const { workdir, run, file } = await fixture();
  setConsent(consentPathOf(workdir), true, new Date("2026-10-19T02:11:03.842Z"));
  const first = await captureSegment({ workdir, file, run, sink: await store() });
  assertEquals(first.outcome, "stored");
  const bucket = await store();
  assert(await compressFinal(file), "the archive is kept gzipped now");
  const again = await captureSegment({ workdir, file: file + GZIP_SUFFIX, run, sink: bucket });
  assertEquals(again.outcome, "stored", again.because);
  assertEquals(again.key, first.key);
  assertEquals(
    again.key,
    keyOf(workdir, run, REL) + GZIP_SUFFIX,
    "the PLAIN rel, gzip-suffixed once",
  );
  assertEquals(
    new TextDecoder().decode(await original(await bucket.get(again.key!))),
    USER + "\n" + ASSIST,
    "the recorded range, read through the .gz",
  );
});

removeScratchAtEnd();
