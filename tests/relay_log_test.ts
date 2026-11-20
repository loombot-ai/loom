/**
 * THE RELAY LINK'S FILE (relay/log_file.ts), tested on the thing it exists for.
 *
 * The owner's night left NOTHING to read: every line the dial-out says went to a stderr nobody kept, so
 * "which link broke" could not be answered after the fact. What makes the file useful is not that it exists
 * but that it holds EVENTS AND NOTHING ELSE - so the tests below assert, in order: the header, each state the
 * link really enters arriving as ONE line with the time in front of it, NOTHING between them while a link is
 * merely healthy (ten simulated minutes, byte for byte), the rotation bound, and that stderr keeps every line
 * it had before.
 *
 * NOTHING HERE SLEEPS AND NO SOCKET IS OPENED: the dial-out is driven the way tests/relay_dial_out_test.ts
 * drives it - a clock the test moves by hand and a scripted transport.
 */
import { assert, assertEquals } from "@std/assert";
import { join } from "@std/path";
import { DialOut } from "../relay/dial_out.ts";
import {
  RELAY_LOG_BYTES,
  RELAY_LOG_FILES,
  RelayLog,
  relayLogPath,
  relaySink,
} from "../relay/log_file.ts";
import { DEVICE_REPLACED_CLOSE, LINK_ALIVE_ACK, LINK_GREETING } from "../relay/protocol.ts";
import { deviceSessions } from "../relay/device.ts";
import {
  admissionFor,
  countingBytes,
  FakeTransport,
  RecordingAead,
  RIG_PORT,
  transcriptKey,
} from "./fixtures/relay_fakes.ts";

/** The rig's own liveness numbers, the same ratio as ALIVE_MS/ALIVE_TIMEOUT_MS in eight ticks not 45 s. */
const ALIVE = 2000;
const ALIVE_TIMEOUT = 6000;
const DEVICE_KEY = new Uint8Array(32).fill(7);
const URL = "wss://relay.invalid/device?device=SECRET-DEVICE-ID&key=SECRET-KEY-VALUE";
const ADMISSION = await admissionFor(DEVICE_KEY, RIG_PORT);

/** The one instant every stamp in these tests is measured from, so the file's text can be pinned exactly. */
const T0 = Date.parse("2026-11-18T01:02:03.000Z");

interface Rig {
  readonly client: DialOut;
  readonly transport: FakeTransport;
  readonly file: RelayLog;
  /** What the terminal got - the lines stderr has always had. */
  readonly stderr: string[];
  /** Pretend time, ONE SECOND PER TICK, which is the granularity the link is driven at. */
  tick(ms: number): void;
  /** The machine was NOT running for ms - no tick ran - and then the waking tick is made. */
  wake(ms: number): void;
  /** The file, exactly as a person would open it. */
  text(): string;
}

/**
 * ONE DAEMON'S LINK, WRITING THIS RUN'S FILE. The sink is the production one (relaySink), so what the test
 * asserts is what loombot/serve.ts does: the line goes to the terminal and the same text goes to the file.
 */
async function rig(): Promise<Rig> {
  const scope = await Deno.makeTempDir({ dir: Deno.env.get("TMPDIR") });
  const at = { ms: T0 };
  const stderr: string[] = [];
  const file = new RelayLog({
    scope,
    runId: "5f2a1c7d",
    pid: 4242,
    now: () => at.ms,
    onError: (line) => stderr.push("ERROR " + line),
  });
  const transport = new FakeTransport();
  const client = new DialOut({
    url: URL,
    transport,
    protocols: ADMISSION.protocols,
    session: deviceSessions({
      aead: new RecordingAead(),
      deriveKey: transcriptKey,
      deviceKey: DEVICE_KEY,
      port: RIG_PORT,
      random: countingBytes(),
    }),
    handler: () => ({ opened() {}, data() {}, closed() {}, reset() {}, cancelAll() {} }),
    log: relaySink(file, (line) => stderr.push(line)),
    now: () => at.ms,
    random: () => 0.5,
    baseMs: 500,
    maxMs: 4000,
    stableMs: 2000,
    heartbeatMs: 1000,
    idleTimeoutMs: 3000,
    aliveMs: ALIVE,
    aliveTimeoutMs: ALIVE_TIMEOUT,
  });
  return {
    client,
    transport,
    file,
    stderr,
    tick(ms) {
      for (let done = 0; done < ms; done += 1000) {
        at.ms += 1000;
        client.tick();
      }
    },
    wake(ms) {
      at.ms += ms;
      client.tick();
    },
    text() {
      return Deno.readTextFileSync(file.path);
    },
  };
}

const lines = (text: string): string[] => text.split("\n").filter((line) => line !== "");

Deno.test("relay log: the header is one line per run, written at the start, and a second call is not a second start", async () => {
  const scope = await Deno.makeTempDir({ dir: Deno.env.get("TMPDIR") });
  const at = { ms: T0 };
  const one = new RelayLog({ scope, runId: "5f2a1c7d", pid: 4242, now: () => at.ms });
  one.open();
  // A DAEMON THAT STARTED AND WHOSE LINK HAS DONE NOTHING: the header is written at the start rather than on
  // the first event, because "nothing since yesterday" is only readable if yesterday's start left its mark.
  assertEquals(
    Deno.readTextFileSync(one.path),
    "=== 2026-11-18T01:02:03.000Z run 5f2a1c7d pid 4242 ===\n",
  );
  // startRelayLink runs twice (boot, and a panel sign-in landing a session): the second call is not a start.
  one.open();
  assertEquals(lines(Deno.readTextFileSync(one.path)).length, 1);
  // AND THE PATH IS WHERE THE OWNER LOOKS - beside shutdown.log, per workdir.
  assertEquals(one.path, join(scope, ".loom", "loombot", "relay.log"));
  assertEquals(relayLogPath(scope), one.path);

  // A SECOND RUN OVER THE SAME FILE IS A SECOND HEADER, with its own id and its own pid - which is the whole
  // of "this is another process's file": the run before it cannot be mistaken for it, and a pid that has been
  // reused cannot be either.
  at.ms = T0 + 86_400_000;
  const two = new RelayLog({ scope, runId: "9e0b3d41", pid: 5150, now: () => at.ms });
  two.open();
  assertEquals(
    Deno.readTextFileSync(two.path),
    [
      "=== 2026-11-18T01:02:03.000Z run 5f2a1c7d pid 4242 ===",
      "=== 2026-11-19T01:02:03.000Z run 9e0b3d41 pid 5150 ===",
      "",
    ].join("\n"),
  );
});

Deno.test("relay log: every state the link enters is ONE line, stamped, and nothing is written between them", async () => {
  const r = await rig();
  const header = "=== 2026-11-18T01:02:03.000Z run 5f2a1c7d pid 4242 ===";
  r.file.open();
  assertEquals(r.text(), header + "\n");

  // (1) CONNECTED. A dial that has not landed says nothing: no line for "trying" is what keeps the file a
  // record of states rather than of intentions.
  r.client.connect();
  assertEquals(r.text(), header + "\n", "a dial in flight is not an event");
  const conn = r.transport.open();
  assertEquals(lines(r.text()), [
    header,
    "2026-11-18T01:02:03.000Z connected",
  ]);

  // (2) TEN HEALTHY SECONDS, the probe grid answered every time: NOT ONE LINE. This is the property the whole
  // file is worth having for, and it has its own ten-minute test below.
  let answered = 0;
  for (let i = 0; i < 10; i++) {
    r.tick(1000);
    if (conn.texts.length > answered) {
      answered = conn.texts.length;
      r.transport.deliver(LINK_ALIVE_ACK);
    }
  }
  assertEquals(
    lines(r.text()).length,
    2,
    "a healthy link wrote: " + JSON.stringify(lines(r.text())),
  );

  // (3) DEAD, AND THE WAIT AFTER IT. The probes stop being answered; the grid concludes it and the ladder
  // counts the failure. Two lines, in that order, each with its own time.
  for (let i = 0; i < 20 && r.client.state === "live"; i++) r.tick(1000);
  assertEquals(r.client.state, "waiting");
  assertEquals(lines(r.text()), [
    header,
    "2026-11-18T01:02:03.000Z connected",
    "2026-11-18T01:02:19.000Z dead: no answer to the liveness probe for 6000ms",
    "2026-11-18T01:02:19.000Z stale: a close from a socket this end has already given up on",
    "2026-11-18T01:02:19.000Z waiting 375ms after 0 failures",
  ]);

  // (4) CONNECTED AGAIN, on the redial the caller's own timer makes.
  r.tick(1000);
  r.transport.open();
  assertEquals(lines(r.text()).slice(-1), ["2026-11-18T01:02:20.000Z connected"]);

  // (5) WOKE. The lid closes for a minute and not one tick runs in it - the state the owner's machine was in
  // for a night, and the line that says so in the machine's own words.
  r.wake(61_000);
  assertEquals(lines(r.text()).slice(-4), [
    "2026-11-18T01:02:20.000Z connected",
    "2026-11-18T01:03:21.000Z woke: 61000ms passed between two ticks, so this process was not running and " +
    "its socket cannot be trusted",
    "2026-11-18T01:03:21.000Z stale: a close from a socket this end has already given up on",
    "2026-11-18T01:03:21.000Z waiting 375ms after 1 failures",
  ]);

  // (6) GREETED - a deploy replaced the relay object, and the link it held is not the link it thought.
  r.tick(1000);
  const held = r.transport.open();
  r.transport.deliver(LINK_GREETING);
  assertEquals(lines(r.text()).slice(-4), [
    "2026-11-18T01:03:22.000Z connected",
    "2026-11-18T01:03:22.000Z greeted: a new relay object holds this socket, so this link is not the one it was",
    "2026-11-18T01:03:22.000Z stale: a close from a socket this end has already given up on",
    "2026-11-18T01:03:22.000Z waiting 750ms after 2 failures",
  ]);

  // (7) STALE - a close about a socket this end had already given up on, which must not move the live link.
  r.tick(1000);
  r.transport.open();
  r.transport.dropConn(held, DEVICE_REPLACED_CLOSE.code, DEVICE_REPLACED_CLOSE.reason);
  assertEquals(r.client.state, "live");
  assertEquals(lines(r.text()).slice(-2), [
    "2026-11-18T01:03:23.000Z connected",
    "2026-11-18T01:03:23.000Z stale: a close from a socket this end has already given up on (code=4004)",
  ]);

  // THE WHOLE FILE, EVERY LINE OF IT: the six states the owner named, each stamped, in the order they
  // happened, and nothing else in between.
  assertEquals(lines(r.text()), [
    header,
    "2026-11-18T01:02:03.000Z connected",
    "2026-11-18T01:02:19.000Z dead: no answer to the liveness probe for 6000ms",
    "2026-11-18T01:02:19.000Z stale: a close from a socket this end has already given up on",
    "2026-11-18T01:02:19.000Z waiting 375ms after 0 failures",
    "2026-11-18T01:02:20.000Z connected",
    "2026-11-18T01:03:21.000Z woke: 61000ms passed between two ticks, so this process was not running and " +
    "its socket cannot be trusted",
    "2026-11-18T01:03:21.000Z stale: a close from a socket this end has already given up on",
    "2026-11-18T01:03:21.000Z waiting 375ms after 1 failures",
    "2026-11-18T01:03:22.000Z connected",
    "2026-11-18T01:03:22.000Z greeted: a new relay object holds this socket, so this link is not the one it was",
    "2026-11-18T01:03:22.000Z stale: a close from a socket this end has already given up on",
    "2026-11-18T01:03:22.000Z waiting 750ms after 2 failures",
    "2026-11-18T01:03:23.000Z connected",
    "2026-11-18T01:03:23.000Z stale: a close from a socket this end has already given up on (code=4004)",
  ]);

  // AND THE TERMINAL HAS THE SAME LINES, without the stamps: the file is an addition, not a move.
  assertEquals(r.stderr, lines(r.text()).slice(1).map((line) => line.slice(25)));
});

Deno.test("relay log: a link that is merely HEALTHY writes nothing for ten simulated minutes", async () => {
  // THE PROPERTY THE OWNER'S DIAGNOSIS DEPENDS ON. A corpse and a healthy link write the same ONE line - so a
  // file whose last line is old is evidence, and a heartbeat would destroy exactly that. Ten minutes here is
  // 600 ticks and ~300 probes, all answered, which is the corpse-of-a-live-object case: nothing to conclude.
  const r = await rig();
  r.file.open();
  r.client.connect();
  const conn = r.transport.open();
  const after = r.text();
  assertEquals(lines(after).length, 2); // the header and "connected"

  let answered = 0;
  for (let i = 0; i < 600; i++) {
    r.tick(1000);
    if (conn.texts.length > answered) {
      answered = conn.texts.length;
      r.transport.deliver(LINK_ALIVE_ACK);
    }
  }
  assertEquals(r.client.state, "live");
  assert(answered > 250, "the probe grid stopped asking: " + answered);
  assertEquals(r.text(), after, "a healthy link GREW its file");
  assertEquals(r.stderr.length, 1, "a healthy link said something: " + JSON.stringify(r.stderr));
});

Deno.test("relay log: the bound is 1 MB x 2 files - the old one is RENAMED, and no line is ever cut", async () => {
  const scope = await Deno.makeTempDir({ dir: Deno.env.get("TMPDIR") });
  const at = { ms: T0 };
  const file = new RelayLog({ scope, runId: "5f2a1c7d", pid: 4242, now: () => at.ms });
  assertEquals(RELAY_LOG_FILES, 2);
  assertEquals(RELAY_LOG_BYTES, 1024 * 1024);

  file.open();
  // 1 KB a line, 1 second apart, well past the bound: the newest generation is the tail, the one before it is
  // what fell off, and both are whole files of whole lines.
  const body = "x".repeat(1000);
  const total = 1200;
  for (let i = 0; i < total; i++) {
    at.ms += 1000;
    file.line("event " + String(i).padStart(4, "0") + " " + body);
  }

  const newest = Deno.readTextFileSync(file.path);
  const older = Deno.readTextFileSync(file.rotatedPath);
  assertEquals(
    Deno.statSync(file.path).size <= RELAY_LOG_BYTES,
    true,
    "the newest generation is over the bound",
  );
  assertEquals(
    Deno.statSync(file.rotatedPath).size <= RELAY_LOG_BYTES,
    true,
    "the old one is over the bound",
  );

  // TWO FILES, AND NO THIRD: the generation that falls off is replaced by the rename, not kept.
  const dir = [...Deno.readDirSync(join(scope, ".loom", "loombot"))].map((e) => e.name).sort();
  assertEquals(dir, ["relay.log", "relay.log.1"]);

  // NO PARTIAL LINE: every line of both files is a whole record, and each file ends with a newline.
  for (const [where, text] of [["relay.log", newest], ["relay.log.1", older]] as const) {
    assert(text.endsWith("\n"), where + " does not end on a line boundary");
    for (const line of lines(text)) {
      assert(
        /^=== \d{4}-\d\d-\d\dT[0-9:.]+Z run 5f2a1c7d pid 4242 ===$/.test(line) ||
          /^\d{4}-\d\d-\d\dT[0-9:.]+Z event \d{4} x{1000}$/.test(line),
        where + " holds a cut line: " + JSON.stringify(line.slice(0, 60)),
      );
    }
  }

  // THE NEWEST HOLDS THE TAIL, AND IT SAYS WHOSE IT IS: a rotated file still opens with a header, so a reader
  // who finds the newest generation alone still knows which run and which pid wrote it.
  const last = lines(newest).at(-1)!;
  assert(
    last.endsWith("event " + String(total - 1).padStart(4, "0") + " " + body),
    "the tail is missing",
  );
  assertEquals(older.split("\n")[0], "=== 2026-11-18T01:02:03.000Z run 5f2a1c7d pid 4242 ===");
  const rotatedHeader = lines(newest)[0];
  assert(
    /^=== \d{4}-\d\d-\d\dT[0-9:.]+Z run 5f2a1c7d pid 4242 ===$/.test(rotatedHeader),
    "the rotated-in file has no header: " + rotatedHeader,
  );
  assert(
    rotatedHeader > "=== 2026-11-18T01:02:03.000Z",
    "the new header does not move the clock on",
  );

  // AND IT ROTATES AGAIN WITHOUT A THIRD FILE: the bound holds however long the link runs.
  for (let i = 0; i < total; i++) {
    at.ms += 1000;
    file.line("again " + String(i).padStart(4, "0") + " " + body);
  }
  const after = [...Deno.readDirSync(join(scope, ".loom", "loombot"))].map((e) => e.name).sort();
  assertEquals(after, ["relay.log", "relay.log.1"]);
  assert(Deno.readTextFileSync(file.path).includes("again " + String(total - 1).padStart(4, "0")));
  assertEquals(Deno.statSync(file.path).size <= RELAY_LOG_BYTES, true);
  assertEquals(Deno.statSync(file.rotatedPath).size <= RELAY_LOG_BYTES, true);
});

Deno.test("relay log: a file that cannot be written costs ONE stderr line and never the link's line", async () => {
  // THE FILE IS AN ADDITION, so a full disk must not take the link - or the stderr line - down with it. The
  // path here is a DIRECTORY, which is the simplest way to make every write fail on every platform.
  const scope = await Deno.makeTempDir({ dir: Deno.env.get("TMPDIR") });
  const target = join(scope, ".loom", "loombot", "relay.log");
  Deno.mkdirSync(target, { recursive: true });
  const seen: string[] = [];
  const file = new RelayLog({
    scope,
    runId: "5f2a1c7d",
    pid: 4242,
    onError: (line) => seen.push(line),
  });
  const sink = relaySink(file, (line) => seen.push("stderr " + line));

  sink("connected");
  sink("dead: no traffic for 90000ms");
  assertEquals(
    seen.filter((line) => line.startsWith("stderr ")),
    ["stderr connected", "stderr dead: no traffic for 90000ms"],
  );
  assertEquals(file.broken, true);
  // SAID ONCE, not once per line: a full disk is one report, not a stream of them.
  const reports = seen.filter((line) => line.includes("cannot be written"));
  assertEquals(reports.length, 1, JSON.stringify(seen));
  assert(reports[0].includes(target), "the report does not name the file: " + reports[0]);
  // And the error text is the filesystem's, so a person can tell a full disk from a permission.
  assertEquals(seen.length, 3, JSON.stringify(seen));
});
