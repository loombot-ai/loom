// THE PHONE'S WAY IN, as a whole: a six-digit code, its five minutes, its single use, the three wrong tries that
// kill it, and the rule that replaced the QR - WHO MAY SEE ONE, which since 2026-10-05 is "nobody, over HTTP".
//
// WHY THIS FILE. `loom-hq/docs/remote-access.md` §7.4b lists things that are not provable by reading the store: "the
// same 401 as a wrong key", "a request cannot get one", "a restart does not honour the old code" are all claims
// about a server answering a real request.
//
// **THE ASSERTION THAT FLIPPED, TWICE** (2026-10-05, `bugs/open/agent-can-read-the-provider-key-file.md`): this
// file used to prove that a TUNNELLED request was shown no code while a LOCAL one was, with `isLocalRequest` as
// the rule. The local half WAS the hole - anything running as this user could load the page, or POST /pair, and
// be handed a working credential - so it went to "NOTHING is shown one from either side, and no route mints at
// all". Then Xiaohu pushed back on the second half of that too (the header of `pair_code.ts` says why), and the
// rule that replaced it is the one this file now pins: a request may SHOW the code and may never REPLACE it. So
// the two claims here are that NO RESPONSE carries a code, and that no number of requests can rotate the live
// one. The QR tests went with the QR: what a phone does is TYPE six digits.
// `loombot_pairing_test.ts` is the file next door and set the pattern — the unit tests passed once while the token
// was never handed to the server, and only a `fetch` found it.
//
// THE THROTTLE IS PER PROCESS (`auth.ts` `LOGIN_FAILURES`), so every test here that causes a refusal resets it
// on the way in and on the way out: this file deliberately produces more wrong attempts than any other.
import { assert, assertEquals, assertMatch, assertStringIncludes } from "@std/assert";
import { FakeTime } from "@std/testing/time";
import { AUTH } from "./authed.ts";
// NO DECODER ANY MORE (2026-10-05): this file used to decode its own QR with `npm:jsqr` (a decoder that is not
// the encoder, so a symmetric mistake inside one library could not hide). There is no QR, so both the import and
// the dependency are gone from `deno.json`.
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { join } from "@std/path";
import { Registry } from "../loombot/registry.ts";
import { noteLoginSuccess } from "../loombot/auth.ts";
import {
  PAIR_CODE_DIGITS,
  PAIR_CODE_MAX_WRONG,
  PAIR_CODE_NEEDS_TTY,
  PAIR_CODE_TTL_MS,
  pairAlreadyLine,
  pairBanner,
  pairBootLine,
  PairCode,
  pairNoDeviceLine,
  printPairLine,
} from "../loombot/pair_code.ts";
import { serveRegistry } from "../loombot/serve.ts";
import { b64urlEncode } from "../loombot/b64.ts";
import { DeviceRepo, devicesPath } from "../loombot/devices.ts";
import { childEnv, scriptedProvider } from "./spawned.ts";
// THE CREDENTIAL GUARD — `codeForms` and `noCodeIn` — MOVED TO `./pair_code_guard.ts` (2026-10-09): three
// test files assert it now, and importing one `_test.ts` from another would register that file's tests in
// this run. What it rejects, and what it deliberately does not, is documented there.
import { noCodeIn } from "./pair_code_guard.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const T = "abc123abc123abc123abc123abc123ab";
/** The Set-Cookie a loombot plants: the shared prefix, THIS INSTANCE'S hash, and the session format. */
/** What a browser sends — the presence of `text/html` is the whole basis of "show the form, not a 401". */
const BROWSER = { accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8" };
/**
 * A header a tunnel adds: every one of these means the request did NOT come from this machine. The rule itself
 * (`auth.ts` `isLocalRequest`, 2026-10-03) was DELETED on 2026-10-05 - it had no caller left - and what it
 * measured lives in `loom-hq/docs/remote-access.md` section 7.5, which is where the relay's marker rule reads it.
 */
const PROXY_HEADERS: Array<[string, string]> = [
  ["x-forwarded-for", "100.101.102.103"],
  ["x-forwarded-proto", "https"],
  ["x-forwarded-host", "loom.test"],
  ["forwarded", "for=100.101.102.103;proto=https"],
  ["x-real-ip", "100.101.102.103"],
  ["tailscale-user-login", "someone@example.com"],
];

/**
 * NO CODE-SHAPED RUN AT ALL — the assertion for a response from a loombot that has minted NOTHING.
 *
 * Only meaningful where the caller has already pinned that premise (no terminal, or a start that declined to
 * mint): with nothing live, six digits in a response are either a code that leaked out of a store or a mint
 * that should not have happened. Where a code IS live, `noCodeIn` is the assertion, and it is the precise one.
 */
/**
 * **A CODE SHAPE IN WHAT A PERSON READS, NOT IN WHAT THE PAGE CARRIES** (2026-12-11, card 89b0).
 *
 * The scan is over the page's TEXT, so a `<style>` element is stripped first. It has to be: publishing the block
 * vocabulary put `#000000` in the sheet a page links - measured, one run of six digits - and the scan reported
 * it as a code shape on a page where nothing was minted. A hex colour inside a `<style>` is not something a
 * person can mistake for six digits read out from a terminal; a number in the page's own markup is.
 *
 * The property is unchanged: nothing minted means nothing code-shaped is VISIBLE.
 */
function noCodeShapeIn(body: string): boolean {
  const readable = body.replace(/<style[\s\S]*?<\/style>/gi, " ");
  return !/[0-9]{6}/.test(readable);
}

/** The address a code line points at in these tests: the LINE is not what they are about. */
const AT = "http://127.0.0.1:7777";

/**
 * WHAT A PERSON AT THE TERMINAL WOULD BE LOOKING AT, split by stream.
 *
 * The two streams are the whole security of a showing - a code goes to stdout, and the sentence explaining
 * that there is no terminal goes to stderr, which IS loombot's log - so they are captured separately and every
 * assertion below says which one it is about.
 */
interface Shown {
  out: string[];
  err: string[];
}

/** The sink `printPairLine` writes into, so a test reads the BYTES rather than asking whether it was called. */
function sink(shown: Shown): Pick<Console, "log" | "error"> {
  return {
    log: (...lines: unknown[]) => void shown.out.push(lines.map(String).join(" ")),
    error: (...lines: unknown[]) => void shown.err.push(lines.map(String).join(" ")),
  };
}

/** The six digits in a code line, or `undefined`: that there WAS one is the caller's assertion. */
function codeIn(line: string | undefined): string | undefined {
  return line?.match(/code ([0-9]{6})/)?.[1];
}

/** A real server on a real port, with its OWN code store — so a test can look inside it — and its own HOME. */
async function withServer(
  fn: (f: { base: string; codes: PairCode; shown: Shown }) => Promise<void>,
  opts: { publicHosts?: string[]; terminal?: boolean } = {},
): Promise<void> {
  const root = await scratchDir("loombot_pair_");
  const home = join(root, "home");
  await Deno.mkdir(home, { recursive: true });
  const codes = new PairCode();
  const reg = new Registry({
    home,
    sessionOptions: () => ({
      workdir: home,
      provider: "scripted:[]",
      task: "",
      mode: "interactive",
      maxContext: DEFAULT_MAX_CONTEXT,
    }),
  });
  // **THE SHOWING `serve.ts` HANDS THE SERVER, WITH A RECORDING SINK INSTEAD OF THE REAL CONSOLE**: what these
  // tests read is what a person at the machine would see, on the path a request for the page actually takes.
  // It is the same two functions the daemon composes (`pairBanner`, then `printPairLine`), and the rule they
  // pin - SHOW the live code, never REPLACE it - is the rule the daemon runs, not a copy of it kept here.
  const shown: Shown = { out: [], err: [] };
  const where = { at: AT, isTerminal: opts.terminal !== false };
  const server = serveRegistry(reg, 0, {
    ...AUTH,
    scope: home,
    hostname: "127.0.0.1",
    publicHosts: opts.publicHosts ?? [],
    pairCodes: codes,
    showPairCode: () => printPairLine(pairBanner(codes, where), sink(shown)),
  });
  const port = (server.addr as Deno.NetAddr).port;
  noteLoginSuccess();
  try {
    await fn({ base: `127.0.0.1:${port}`, codes, shown });
  } finally {
    noteLoginSuccess();
    await server.shutdown();
    await reg.closeAll();
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
}

/** `redirect: "manual"`, because a followed 303 hides the thing under test. Bodies are always read. */
async function req(
  base: string,
  path: string,
  init: RequestInit = {},
): Promise<{ status: number; headers: Headers; body: string }> {
  const res = await fetch(`http://${base}${path}`, { redirect: "manual", ...init });
  return { status: res.status, headers: res.headers, body: await res.text() };
}

const form = (fields: Record<string, string>) => ({
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams(fields).toString(),
});

/** A port the OS picks and then releases: loombot takes a port, it does not choose one. */
function freePort(): number {
  const probe = Deno.listen({ port: 0 });
  const port = (probe.addr as Deno.NetAddr).port;
  probe.close();
  return port;
}

/** Polls /pairing, the one route that answers 200 before anybody has logged in. */
async function upWithin(port: number, ms: number): Promise<boolean> {
  for (let i = 0; i < ms / 100; i++) {
    await new Promise((r) => setTimeout(r, 100));
    try {
      const r = await fetch(`http://127.0.0.1:${port}/pairing`, { redirect: "manual" });
      await r.body?.cancel();
      if (r.status === 200) return true;
    } catch { /* not listening yet */ }
  }
  return false;
}

/** Wait for a line to appear on a child's stderr — the banner is the thing under test here. */
async function until(get: () => string, needle: string, ms = 20_000): Promise<boolean> {
  for (let i = 0; i < ms / 100; i++) {
    if (get().includes(needle)) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

interface Running {
  child: Deno.ChildProcess;
  /** Everything it has printed to stderr so far. */
  said: () => string;
  /** Everything it has written to STDOUT so far — empty unless `stdout: "piped"` was asked for. */
  printed: () => string;
  /** Whether stdout was PIPED: there is a second stream to read, and to drain at teardown. */
  stdoutPiped: boolean;
  done: Promise<void>;
}

/**
 * A real loombot, in its own HOME and scope, with its STDERR COLLECTED.
 *
 * `stdout: "piped"` to READ what it writes there, which is what turns "a code goes to stdout and nowhere else"
 * into an assertion rather than a reading of the source. EITHER WAY stdout is not a terminal, so either way a
 * code is refused; what piping adds is the ability to prove that NOTHING was written.
 */
function spawnLoombot(opts: {
  port: number;
  home: string;
  script: string;
  extra?: string[];
  stdout?: "null" | "piped";
}): Running {
  // THE MODEL COMES FROM THIS HOME'S CONFIG FILE (2026-10-05): loombot has no `--provider` flag and no
  // separator any more, so a hermetic run is an ENTRY the child reads out of its own HOME.
  scriptedProvider(opts.home, opts.script);
  const piped = opts.stdout === "piped";
  const child = new Deno.Command(Deno.execPath(), {
    args: [
      "run",
      "-A",
      new URL("../loombot/main.ts", import.meta.url).pathname,
      "--port",
      String(opts.port),
      ...(opts.extra ?? []),
    ],
    stdout: piped ? "piped" : "null",
    stderr: "piped",
    cwd: opts.home,
    env: childEnv({ HOME: opts.home }),
  }).spawn();
  let text = "";
  let out = "";
  const decoder = new TextDecoder();
  const done = (async () => {
    try {
      for await (const chunk of child.stderr) text += decoder.decode(chunk);
    } catch { /* the stream was cancelled at teardown */ }
  })();
  // A PIPED STREAM NOBODY READS IS A RESOURCE THE TEST SANITIZER REPORTS, so this drain starts here rather than
  // at the first assertion that wants it - the same shape as the one above.
  const drained = piped
    ? (async () => {
      try {
        for await (const chunk of child.stdout) out += decoder.decode(chunk);
      } catch { /* the stream was cancelled at teardown */ }
    })()
    : Promise.resolve();
  return {
    child,
    said: () => text,
    printed: () => out,
    stdoutPiped: piped,
    done: Promise.all([done, drained]).then(() => {}),
  };
}

/** Killed, reaped and DRAINED: an unread piped stream is a resource the test sanitizer reports. */
async function stop(run: Running): Promise<void> {
  try {
    run.child.kill("SIGKILL");
  } catch { /* already gone */ }
  try {
    await run.child.status;
  } catch { /* already reaped */ }
  await run.child.stderr.cancel().catch(() => {});
  if (run.stdoutPiped) await run.child.stdout.cancel().catch(() => {});
  await run.done;
}

/** How many times a sentence appears - the SIGNAL's answer is a SECOND line, not a first one. */
function times(text: string, needle: string): number {
  let n = 0;
  for (let i = text.indexOf(needle); i !== -1; i = text.indexOf(needle, i + needle.length)) n++;
  return n;
}

/** Wait until a COUNT reaches what it should: the only honest way to see a line that is a REPEAT. */
async function untilTimes(get: () => number, want: number, ms = 20_000): Promise<boolean> {
  for (let i = 0; i < ms / 100; i++) {
    if (get() >= want) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

/**
 * A request written BY HAND, because `Host` is a FORBIDDEN header in `fetch`: a forged one is silently dropped
 * and the request arrives spelled `127.0.0.1:port`, which is the one shape this test is not about.
 */
async function raw(base: string, head: string[]): Promise<{ status: number; body: string }> {
  const port = Number(base.split(":")[1]);
  const conn = await Deno.connect({ hostname: "127.0.0.1", port });
  try {
    const bytes = new TextEncoder();
    await conn.write(bytes.encode([...head, "connection: close", "", ""].join("\r\n")));
    const chunks: Uint8Array[] = [];
    const buf = new Uint8Array(8192);
    while (true) {
      const n = await conn.read(buf);
      if (n === null) break;
      chunks.push(buf.slice(0, n));
    }
    let out = "";
    for (const c of chunks) out += new TextDecoder().decode(c);
    return { status: Number(out.split(" ")[1]), body: out };
  } finally {
    try {
      conn.close();
    } catch { /* the peer closed first */ }
  }
}

Deno.test("pair code: six digits from the CSPRNG, one live at a time, a second mint replacing the first", () => {
  const codes = new PairCode();
  assertEquals(codes.live(), undefined, "nothing is live before anything is minted");
  assertEquals(codes.redeem("000000"), false, "and a guess against nothing is refused, not thrown");

  const now = Date.now();
  const first = codes.mint();
  assertMatch(first.code, /^[0-9]{6}$/, `six digits, got ${first.code}`);
  // A WINDOW rather than an equality: `mint` reads the clock itself, microseconds after this line did.
  assert(
    Math.abs(first.expiresAt - now - PAIR_CODE_TTL_MS) < 1000,
    `five minutes from now, got ${first.expiresAt - now}ms`,
  );
  assertEquals(codes.live()?.code, first.code, "and it is the live one");

  const second = codes.mint();
  assertEquals(
    codes.redeem(first.code),
    false,
    "a second mint REPLACES the first: at most one at a time",
  );
  assertEquals(codes.live()?.code, second.code, "the new code is the live one");
  assertEquals(codes.redeem(second.code), true, "and it redeems");

  // 64 mints over a 10^6 space: a collision is LEGAL (birthday bound, about one run in 500), so this asserts
  // "not a clock and not a constant" rather than perfection — a clock or a constant collapses these to a handful.
  const many = new Set(Array.from({ length: 64 }, () => new PairCode().mint().code));
  assert(
    many.size >= 60,
    "64 mints give at least 60 distinct codes, so this is not a clock: " + many.size,
  );
  // And NOT A COUNTER: twelve in a row strictly increasing would happen by chance about once in 12! (2e-9), while a
  // counter does it every time — which matters, because a counter is a guessable code.
  const run = Array.from({ length: 12 }, () => Number(new PairCode().mint().code));
  const rising = run.every((v, i) => i === 0 || v > run[i - 1]);
  assert(!rising, "twelve mints are not strictly increasing, so this is not a counter");
});

Deno.test("pair code: three wrong tries burn it — the FOURTH attempt with the correct code fails", () => {
  // The strength of a six-digit code is this and not its length (`loom-hq/docs/remote-access.md` §7.4b point 2), so it
  // is asserted with the correct code in hand: nothing survives three guesses.
  const said: string[] = [];
  const real = console.error;
  console.error = (...args: unknown[]) => void said.push(args.map(String).join(" "));
  try {
    const codes = new PairCode();
    const live = codes.mint();
    const wrong = ["000000", "111111", "222222", "333333"].filter((c) => c !== live.code).slice(
      0,
      3,
    );
    assertEquals(wrong.length, 3);
    for (const guess of wrong) assertEquals(codes.redeem(guess), false, `refused: ${guess}`);
    assertEquals(codes.live(), undefined, "after the third wrong try there is no code left");
    assertEquals(codes.redeem(live.code), false, "and the CORRECT code is not a way in any more");

    // WHAT IT SAYS: that somebody tried, and NEVER what they tried.
    assert(
      said.some((line) => line.includes("the code is now invalid")),
      `the third refusal should say the code is dead: ${said.join(" | ")}`,
    );
    for (const line of said) {
      for (const guess of wrong) {
        assert(!line.includes(guess), `the log echoed what was tried: ${line}`);
      }
    }
  } finally {
    console.error = real;
  }
});

Deno.test("pair code: it expires after the shipped five minutes", () => {
  assertEquals(PAIR_CODE_TTL_MS, 300_000, "the default TTL is the design's five minutes");
  assertEquals(PAIR_CODE_DIGITS, 6);
  assertEquals(PAIR_CODE_MAX_WRONG, 3);

  // A FAKE CLOCK, so the assertion is about the rule rather than about how slow the machine was, and the
  // five minutes are the shipped ones rather than a shorter budget handed in.
  using time = new FakeTime(1_000_000);
  const codes = new PairCode();
  const live = codes.mint();
  assertEquals(live.expiresAt, 1_000_000 + PAIR_CODE_TTL_MS, "five minutes from the mint");
  time.tick(PAIR_CODE_TTL_MS - 1);
  assertEquals(codes.live()?.code, live.code, "live one millisecond before the deadline");
  assertEquals(codes.redeem(live.code), true, "and it redeems");
  assertEquals(codes.live(), undefined, "once, though: the same code is spent");

  // AND ONE LEFT ALONE IS DEAD AT THE DEADLINE ITSELF.
  const stale = codes.mint();
  time.tick(PAIR_CODE_TTL_MS);
  assertEquals(codes.live(), undefined, "an expired code is not shown");
  assertEquals(codes.redeem(stale.code), false, "and it cannot be redeemed");
});

Deno.test("pair: a code is NOT a session any more - the form refuses it AND does not spend it", async () => {
  // **THIS TEST USED TO PROVE THE OPPOSITE** (2026-10-05): that six digits typed off a screen redeemed for a
  // thirty-day cookie. That was exactly the hole - a code was a way IN, so anything able to read one was inside,
  // and "anything" included every process running as this user. A code buys a DEVICE now (`POST /pairing/enroll`,
  // with a public key whose private half never leaves the page), and this route does not read the code store at
  // all: it refuses, and it spends nothing.
  await withServer(async ({ base, codes }) => {
    const live = codes.mint();
    const first = await req(base, "/pairing", form({ code: live.code }));
    assertEquals(first.status, 405, "a code at the door's own path is not a method that exists");
    assertEquals(first.headers.get("set-cookie"), null, "and plants no cookie");
    assertEquals(
      codes.live()?.code,
      live.code,
      "and the code is NOT spent: enrollment is the only spender",
    );
    // THE OTHER DIRECTION, so this is about the route and not about a broken code: the same digits are still a
    // working credential at the door that takes them (driven end to end in tests/pairing_enroll_test.ts).
    const again = await req(base, "/pairing", form({ code: live.code }));
    assertEquals(
      again.status,
      first.status,
      "and trying again is refused the same way, as many times as you like",
    );
    assertEquals(codes.live()?.code, live.code, "still live");
  });
});

Deno.test("pair: neither the form NOR a JSON body takes a code - and a real one is not told apart from a guess", async () => {
  await withServer(async ({ base, codes }) => {
    const typed = codes.mint();
    const posted = await req(base, "/pairing", form({ code: typed.code, next: "/apis/sessions" }));
    assertEquals(posted.status, 405, "the digits typed off the screen are not a way in");
    assertEquals(posted.headers.get("set-cookie"), null, "and plant nothing");
    const asJson = codes.mint();
    const json = await req(base, "/pairing", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: asJson.code }),
    });
    assertEquals(json.status, 405, "nor a JSON body");
    assertEquals(json.headers.get("set-cookie"), null);
    // ONE ANSWER FOR BOTH, and it is not politeness: this route never looks at a code, so it cannot answer a
    // caller who is asking whether the digits they hold are the real ones.
    const wrong = await req(base, "/pairing", form({ code: "000000" }));
    assertEquals(
      wrong.status,
      posted.status,
      "a guess and a real code are answered IDENTICALLY: this route does not look at one",
    );
    // AND THE KEY IS NOT WHAT IT REDEEMS EITHER (2026-10-05): the master key's own way in is gone with the
    // form, so the same POST is a 405 like every other body. What this route redeems now is nothing at all.
    const key = await req(base, "/pairing", form({ token: T, next: "/apis/sessions" }));
    assertEquals(key.status, 405, "the master key is not a way in here either");
    assertEquals(key.headers.get("set-cookie"), null, "and it plants nothing");
  });
});

Deno.test("pair: nothing carries a code through a redirect any more, and a code in a query is inert", async () => {
  // THIS TEST USED TO PROVE THE OPPOSITE (2026-10-05): that a scanned QR's `/?code=<six digits>` survived
  // `toPairing` and redeemed at the far end. That was the feature, and it was also the shape of the hole - a
  // working credential reachable by any local caller, inside an HTTP response. Now nothing carries a code
  // anywhere, and the query value that used to be the whole mechanism is simply not read.
  await withServer(async ({ base, codes }) => {
    const live = codes.mint();
    const scannedShape = await req(base, `/?code=${live.code}`, { headers: BROWSER });
    assertEquals(scannedShape.status, 303, "an unauthenticated browser is still sent to the form");
    assertEquals(
      scannedShape.headers.get("location"),
      "/pairing?next=%2F",
      "with NO code riding the redirect - the one thing that used to",
    );
    assertEquals(codes.live()?.code, live.code, "and the code was not spent by being ignored");

    // A CODE ON A GET IS NOT REDEEMED EITHER: a GET /pairing answers the form, whoever asks and whatever it
    // carries. This is the route a QR used to point at, so this is where the difference is visible.
    const page = await req(base, `/pairing?code=${live.code}`, { headers: BROWSER });
    assertEquals(page.status, 200);
    assertStringIncludes(page.body, "loombot \u2014 pairing");
    assertEquals(codes.live()?.code, live.code, "still live: a GET is not a way in");

    // A TOKEN IN THE QUERY STILL AUTHENTICATES NOTHING AND IS STILL DROPPED - the rule that predates all this.
    const tokenInUrl = await req(base, `/?token=${T}`, { headers: BROWSER });
    assertEquals(
      tokenInUrl.headers.get("location"),
      "/pairing?next=%2F",
      "no code, no query, no token",
    );
    assertEquals((await req(base, `/sessions?token=${T}`)).status, 401);
  });
});

Deno.test("pair: the credential guard is about THIS CODE in every usable form, and about nothing else", () => {
  const code = "123456";
  // THE FOUR FORMS, written out rather than recomputed, so this pins the FORMS and not the helper that looks
  // for them: the digits, a payload that HIDES them (base64url — what a QR would have carried, and what an
  // inline data: URL or a JSON field holds), their hex, and the `?code=` shape the old flow scanned.
  assertEquals(
    noCodeIn("type the code printed on the terminal: 123456", code),
    false,
    "the digits",
  );
  assertEquals(
    noCodeIn("<svg><text>123456</text></svg>", code),
    false,
    "the same digits inside markup",
  );
  assertEquals(
    noCodeIn('<img src="data:image/png;base64,MTIzNDU2">', code),
    false,
    "base64url of them",
  );
  assertEquals(noCodeIn("313233343536", code), false, "and their hex");
  assertEquals(noCodeIn("/?code=123456", code), false, "and the URL shape that used to be scanned");

  // AND THE THREE SHAPES IT USED TO REFUSE ARE NOT CREDENTIALS — which is the whole point of the narrowing:
  // loombot's own pages may draw an icon, a colour or a build number without a test about credentials failing.
  assertEquals(
    noCodeIn('<svg viewBox="0 0 1 1"></svg>', code),
    true,
    "an svg that carries no code",
  );
  assertEquals(noCodeIn('/* <svg viewBox="0 0 1 1"></svg> */', code), true, "named in a comment");
  assertEquals(noCodeIn('<form class="pair"></form>', code), true, "the phone section that was");
  assertEquals(
    noCodeIn("build 20261009, colour #1a2b3c", code),
    true,
    "a digit run that is not this code",
  );

  // MUTANT: take the base64 form or the hex form out of `codeForms` and the assertion naming it fails — those
  // two catch what nothing else would, which is why they are there. The `code=` form cannot be caught alone
  // (the digits are always in it), and putting any of the three shapes back fails the four assertions above.
});

Deno.test("pair: EVERY response loombot serves WITHOUT a session — and its own stylesheet — carries no form of the code", async () => {
  // THE INVARIANT, WALKED RATHER THAN ASSUMED (2026-10-09). "No response carries a code" is a claim about
  // every answer an unauthenticated caller can get, so each one is asked for here and scanned: the door's
  // page; the 401 every other path gets (`auth.ts:396`, the response that TELLS a caller where the door is);
  // the 303 redirect to the door (`toPairing`, `auth.ts:467`); the 403 an undeclared `Host` gets
  // (`auth.ts:295`); the 405 a POST gets (`routes.ts:194`); and the things served ABOVE the cookie guard
  // beside the door — `/theme.css` (`routes.ts:726`) and the server descriptor (`routes.ts:713`).
  await withServer(async ({ base, codes }) => {
    const live = codes.mint();
    const asked: Array<[string, number, { status: number; body: string }]> = [
      ["the door's page", 200, await req(base, "/pairing", { headers: BROWSER })],
      ["the 401 another path gets", 401, await req(base, "/apis/sessions")],
      [
        "the redirect to the door",
        303,
        await req(base, `/?code=${live.code}`, { headers: BROWSER }),
      ],
      ["the stylesheet an app may link", 200, await req(base, "/assets/theme.css")],
      ["the server descriptor", 200, await req(base, "/apis/server")],
      // THE SHARPEST ONE: a request that CARRIES the code in its own body, answered by a route that does not
      // read it. `methodNotAllowed` returns a constant (`routes.ts:195`); this is what says it stays one.
      [
        "the 405 to a POST carrying the code",
        405,
        await req(base, "/pairing", form({ code: live.code })),
      ],
      [
        "the 403 an undeclared name gets",
        403,
        // `/pairing` is above the name check (`routes.ts`), so the 403 has to be asked for at a path the
        // NAME RULE actually guards.
        await raw(base, ["GET /apis/sessions HTTP/1.1", "Host: evil.com"]),
      ],
    ];
    for (const [what, want, res] of asked) {
      assertEquals(res.status, want, what);
      assertEquals(noCodeIn(res.body, live.code), true, `${what} carries no form of the code`);
    }
    // AND NONE OF THEM SPENT OR REPLACED IT: each is a read of the door, never a way through it.
    assertEquals(
      codes.live()?.code,
      live.code,
      "the code those responses were answered around is still live",
    );
  }, { publicHosts: ["loom.test"] });
});
Deno.test("pair: NO response carries a code, and requests SHOW without ROTATING one", async () => {
  // **THE TEST WHOSE ASSERTION FLIPPED, TWICE** (2026-10-05). It used to prove that a TUNNELLED request was
  // shown no code while a LOCAL one was - an asymmetry guarded by `isLocalRequest` - and the local half WAS the
  // hole: anything running as this user could load the page, or POST /pair, and be handed a working credential.
  //
  // **AND THE REPLACEMENT WAS TOO STRONG** (Xiaohu, later the same day): a request MAY show a code - the phone
  // opens the page while somebody is standing at the machine, and the terminal may have scrolled past it -
  // and what it may never do is REPLACE one, because `mint()` replaces and anything able to reach `/pairing`
  // could then rotate the code forever with no credential at all. So the two claims left standing are what this
  // test pins:
  //   - NO RESPONSE EVER CARRIES A CODE, whoever asks and whatever for: the code goes to this machine's
  //     terminal and nowhere else, so a caller that is not at this machine cannot read what it caused;
  //   - AND ONE LIVE CODE SURVIVES ANY NUMBER OF REQUESTS: the first one here mints (there was nothing to
  //     re-print) and the seven that follow show THAT code rather than making a new one.
  await withServer(async ({ base, codes, shown }) => {
    assertEquals(codes.live(), undefined, "nothing is live yet");
    let firstShown: string | undefined;
    for (const [name, value] of PROXY_HEADERS) {
      const page = await req(base, "/pairing", { headers: { ...BROWSER, [name]: value } });
      assertEquals(page.status, 200, name);
      // The FIRST request minted a first code, because there was nothing to re-print; every later one found it
      // live and re-printed it.
      firstShown ??= codes.live()?.code;
      assert(
        firstShown !== undefined,
        `${name}: the request showed a code on this machine's terminal`,
      );
      assertEquals(
        codes.live()?.code,
        firstShown,
        `${name}: the live code is the one already shown`,
      );
      // AND THE RESPONSE IS NOT ONE OF THE PLACES IT WENT. The code goes to this machine's TERMINAL, and what
      // a response may carry is nothing a caller could read it back out of.
      assertEquals(
        noCodeIn(page.body, firstShown),
        true,
        `${name}: no form of the code, in the response`,
      );

      const gone = await req(base, "/pair", { method: "POST", headers: { [name]: value } });
      // THE ROUTE IS GONE, so the GUARD answers: 401, the same answer any unknown path gets without a
      // credential. It used to be 403 from the route itself, which is a different thing - a route that exists
      // and refuses, rather than no route at all.
      assertEquals(gone.status, 401, `${name}: POST /pair does not exist any more`);
      assertEquals(codes.live()?.code, firstShown, `${name}: and it changed nothing`);
    }

    // AND THE LOCAL REQUEST, which is the one that used to be privileged: it is shown the code on the TERMINAL
    // like everybody else, and its RESPONSE is a page with nothing in it.
    const local = await req(base, "/pairing", { headers: BROWSER });
    assertEquals(local.status, 200);
    assert(
      firstShown !== undefined,
      "a code was shown above: every request in the loop showed one",
    );
    assertEquals(
      noCodeIn(local.body, firstShown),
      true,
      "loopback gets a page with nothing in it too",
    );
    assertEquals(codes.live()?.code, firstShown, "and the same live code, not a fresh one");
    assertEquals(
      (await req(base, "/pair", { method: "POST" })).status,
      401,
      "and the same absent route, from the caller that used to be handed a code",
    );

    // THE PAGE IS THE SAME BYTES for a local caller and a tunnelled one, which is the strongest way to say that
    // no decision is left in it: nothing about the response depends on where the request came from.
    const tunnelled = await req(base, "/pairing", {
      headers: { ...BROWSER, "x-forwarded-for": "100.101.102.103" },
    });
    assertEquals(tunnelled.body, local.body, "byte for byte, whatever the caller");

    // **AND EVERY ONE OF THOSE REQUESTS SHOWED THE SAME CODE ON THE TERMINAL** - eight showings, one code. The
    // door may be asked again and again (that is the whole feature), and only a person at this machine may
    // replace the code it shows.
    assertEquals(
      shown.out.length,
      PROXY_HEADERS.length + 2,
      `one showing per request: ${shown.out.length}`,
    );
    for (const line of shown.out) assertEquals(codeIn(line), firstShown, line);
    assertEquals(
      shown.err.length,
      0,
      "and none of it went to the log: there was a terminal and a code",
    );
  }, { publicHosts: ["loom.test"] });
});

Deno.test("pair: with no --public-host loombot still starts, says the phone will get a 403, and mints nothing", async () => {
  // WHAT A DECLARED NAME IS FOR NOW (2026-10-05). A code no longer needs one: it is typed into a page, so there
  // is no URL to build and nothing to refuse over. What a name IS still needed for is a phone's request being
  // answered at all - and this is the boot line that says so, on stderr, because it is not a credential.
  //
  // WHAT IT DOES NOT RE-ASSERT (2026-11-24): the page's shape, the absent `/pair` route and "no code in the log"
  // are the same facts `pair: a loombot whose output is not a terminal mints NO code, and its log says why`
  // already drives on the same kind of spawned process - that test was this one plus the page and the route.
  // What is left here is the fact only this test has: a start with no declared name still comes up, and says
  // what a phone will get.
  const dir = await scratchDir("loombot_pair_nohost_");
  const home = join(dir, "home");
  await Deno.mkdir(home, { recursive: true });
  const script = join(dir, "s.json");
  await Deno.writeTextFile(script, JSON.stringify([{ final: "ACK" }]));
  const port = freePort();
  const run = await spawnLoombot({ port, home, script });
  try {
    assert(
      await until(run.said, "no --public-host declared", 30_000),
      `expected the name warning:\n${run.said()}`,
    );
    assert(await upWithin(port, 15_000), "loombot is up all the same");
    assertStringIncludes(run.said(), PAIR_CODE_NEEDS_TTY, "and a pipe still mints no code");
  } finally {
    await stop(run);
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

Deno.test("pair: no way in is left but a device — and an attempt at the door spends nothing", async () => {
  // NOTHING THAT HAPPENS AT `/pairing` MAY SPEND A CODE: enrollment is the only spender, so a stranger's failed
  // attempt cannot invalidate the digits the operator is reading off their own terminal.
  await withServer(async ({ base, codes }) => {
    const live = codes.mint();
    const wrong = await req(base, "/pairing", form({ token: "definitely-not-it" }));
    assertEquals(wrong.status, 405);
    assert(!wrong.body.includes("definitely-not-it"), "nothing is echoed");
    const asJson = await req(base, "/pairing", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: T, code: live.code }),
    });
    assertEquals(asJson.status, 405, "JSON is not a way in either");
    assertEquals(codes.live()?.code, live.code, "and the live code is untouched");
    // A TOKEN IN THE QUERY AUTHENTICATES NOTHING, and has not since 2026-09-22.
    assertEquals(
      (await req(base, `/pairing?token=${T}`)).headers.get("set-cookie"),
      null,
      "and a token in the query authenticates nothing",
    );
  }, { publicHosts: ["loom.test"] });
});

Deno.test("pair: a fresh store is what a restart means — the previous code is not a way in", () => {
  const before = new PairCode();
  const live = before.mint();
  const after = new PairCode();
  assertEquals(after.live(), undefined, "the new process has no code at all");
  assertEquals(after.redeem(live.code), false, "and the old one is not a way in");
  assertEquals(
    before.redeem(live.code),
    true,
    "while it is still live in the process that minted it",
  );
});

Deno.test("pair: a loombot whose output is not a terminal mints NO code, and its log says why", async () => {
  // **THE RULE, ON A REAL PROCESS** (2026-10-05). A code goes to stdout and only when stdout is a terminal,
  // because stderr IS loombot's log and a code in a log is a code an agent can read. A spawned loombot has a piped
  // stdout, so this is the branch a service manager lands in - and the assertion is that NO code exists at all,
  // in either stream, rather than merely that one was not shown.
  const dir = await scratchDir("loombot_pair_tty_");
  const home = join(dir, "home");
  await Deno.mkdir(home, { recursive: true });
  const script = join(dir, "s.json");
  await Deno.writeTextFile(script, JSON.stringify([{ final: "ACK" }]));
  const port = freePort();
  const run = await spawnLoombot({ port, home, script, extra: ["--public-host", "loom.test"] });
  try {
    assert(
      await until(run.said, PAIR_CODE_NEEDS_TTY, 30_000),
      `expected the no-tty line:\n${run.said()}`,
    );
    assert(await upWithin(port, 15_000), "loombot came up all the same");

    // NOT MERELY UNSHOWN: nothing was minted, so there is no code to find anywhere - no line, no route, no page.
    assert(!/code [0-9]{6}/.test(run.said()), `no code line in stderr:\n${run.said()}`);
    const page = await fetch(`http://127.0.0.1:${port}/pairing`);
    assertEquals(page.status, 200);
    // NOTHING WAS MINTED, so the same shape assertion as at the door: there is no code that could be in here.
    assertEquals(noCodeShapeIn(await page.text()), true, "the page carries nothing");
    const gone = await fetch(`http://127.0.0.1:${port}/pair`, { method: "POST" });
    assertEquals(gone.status, 401, "and nothing mints on request either: the route is gone");

    // AND SIX DIGITS ARE WORTH NOTHING, because there is no store to be right about: a guess is a refusal.
    const guess = await fetch(`http://127.0.0.1:${port}/pairing`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code: "000000" }),
      redirect: "manual",
    });
    await guess.body?.cancel();
    assertEquals(guess.status, 405, "a guess against no store is a method that does not exist");
  } finally {
    await stop(run);
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

Deno.test("pair: the TERMINAL CHECK governs every showing — a pipe shows no code, mints none, and says why", () => {
  // THE BRANCH A PIPE CANNOT REACH, tested as a function: a rule whose refusal branch is only reachable from a
  // real terminal is a rule nobody can check (`pair_code.ts`), and that refusal is the whole of what keeps a
  // code out of a log. THE ONE PATH THAT SHOWS A CODE RUNS IT - the page's `pairBanner` - and the start's
  // `pairBootLine` runs the same check with NO STORE BEHIND IT (it takes none), because a terminal is not a
  // condition that may be honoured on one path and waived on the other.
  const piped = new PairCode();
  const refused = pairBanner(piped, { at: AT, isTerminal: false });
  assertEquals(refused.minted, false, "no terminal, no code");
  assertEquals(refused.onStdout, false, "and the sentence goes where the log goes");
  assertEquals(refused.text, PAIR_CODE_NEEDS_TTY);
  assertEquals(
    piped.live(),
    undefined,
    "AND NOTHING WAS MINTED: there is no code to find anywhere",
  );
  assertEquals(
    piped.redeem("000000"),
    false,
    "so there is nothing to redeem, whatever a person types",
  );
  const booted = pairBootLine({ at: AT, isTerminal: false, paired: false });
  assertEquals(booted.minted, false, "and a START gets no code from a pipe either");
  assertEquals(booted.onStdout, false, "it is a line of log, like the one above");
  assertEquals(
    booted.text,
    PAIR_CODE_NEEDS_TTY,
    "the SAME sentence, whichever path reached the refusal",
  );

  // WHICH STREAM, driven through the real printer: this one branch is what the feature rests on, so it is
  // exercised rather than read.
  const quiet: Shown = { out: [], err: [] };
  printPairLine(refused, sink(quiet));
  assertEquals(quiet.out, [], "a refusal never touches stdout");
  assertEquals(
    quiet.err,
    [`[loombot] ${PAIR_CODE_NEEDS_TTY}`],
    "it goes to the log, prefixed like every other loombot line",
  );

  const terminal = new PairCode();
  const shown = pairBanner(terminal, { at: AT, isTerminal: true });
  assertEquals(shown.minted, true);
  assertEquals(shown.onStdout, true, "a code goes where a person is looking");
  const code = terminal.live()?.code;
  assertEquals(typeof code, "string");
  assertEquals(code?.length, PAIR_CODE_DIGITS);
  assertStringIncludes(shown.text, `code ${code}`);
  assertStringIncludes(shown.text, AT, "and it says where to type it");
  assert(!shown.text.includes("https://"), "and NO URL is constructed from --public-host any more");
  assert(!/[\u2580\u2584\u2588]/.test(shown.text), "no half-block QR art: that went on 2026-10-04");
  const loud: Shown = { out: [], err: [] };
  printPairLine(shown, sink(loud));
  assertEquals(loud.err, [], "the log gets nothing when there IS a code to show");
  assertEquals(loud.out.length, 1, "the code is on stdout, once");
  assertStringIncludes(loud.out[0], `code ${code}`);

  // **ASKING AGAIN SHOWS THE SAME CODE RATHER THAN REPLACING IT** - the rule a request rests on, and the
  // reason the page may ask as often as a phone asks for it.
  const again = pairBanner(terminal, { at: AT, isTerminal: true });
  assertEquals(again.text, shown.text, "the live code, not a fresh one");
  assertEquals(terminal.live()?.code, code, "and the store is untouched by the second showing");
  // AND THE SHOWING THAT MADE NOTHING SAYS SO. `PairLine.minted` is `pair_code.ts`'s own words for
  // "whether a code was made for it", and a re-print makes none: only `mint()` does, and this branch did
  // not reach it. The field is what a caller has to decide "was a code just made" with, so a TRUE here
  // is a fact that disagrees with the module's own doc comment.
  assertEquals(again.minted, false, "the second showing made no code");
});

Deno.test("pair: a Host nobody declared gets NO code — the rebinding shape, refused", async () => {
  // The hole this closes, and it was open until this test was written: a rebinding page is ON LOOPBACK and a
  // browser adds no proxy header of its own, so it looks local to every rule except the door's name check —
  // and it can READ its own same-origin response. Without that check the page would hand it a code, or
  // `POST /pair` would, and it could redeem what it had just read.
  await withServer(async ({ base, codes, shown }) => {
    const page = await raw(base, [
      "GET /pairing HTTP/1.1",
      "Host: evil.com",
      `Accept: ${BROWSER.accept}`,
    ]);
    // `/pairing` still ANSWERS — it is the way in, and the page it renders is the one anybody at this machine
    // can use — but it hands over nothing. (Refusing the page outright for an undeclared name is the guard's
    // job on every other path, and the login route is above the guard by design; what mattered here was that
    // no CODE leaves in the response.)
    assertEquals(page.status, 200, page.body.slice(0, 200));
    // **A SHOWING IS NOT A HANDOVER, and that difference is the whole rule** (2026-10-05). This page may make
    // loombot print the code on THIS MACHINE'S terminal - the request asked for the door, and the terminal may
    // have scrolled - and a page that rebound DNS onto loombot can neither read that print (a code goes to
    // stdout, never into a body) nor REPLACE it, which is the denial the rule exists to prevent. So a FIRST code
    // was minted here, because there was nothing to re-print, and every request after it shows THAT one.
    const first = codeIn(shown.out[0]);
    assert(first !== undefined, `expected a code on the terminal: ${JSON.stringify(shown)}`);
    assertEquals(codes.live()?.code, first, "the request showed the live code");
    // AND THE RESPONSE CARRIES NO FORM OF IT: what a request may cause is a print on the TERMINAL, never a
    // reading back out of the body.
    assertEquals(
      noCodeIn(page.body, first),
      true,
      "the page carries no form of the code it caused",
    );

    // AND THE ROUTE THAT USED TO MINT FOR IT IS GONE (2026-10-05): not refused, ABSENT. A 403 was the old
    // answer and it was the right one while the route existed; a route that does not exist cannot be argued with.
    const minted = await raw(base, ["POST /pair HTTP/1.1", "Host: evil.com", "content-length: 0"]);
    assertEquals(minted.status, 403, minted.body.slice(0, 200));
    assertEquals(
      codes.live()?.code,
      first,
      "and that POST changed nothing: it is not a route that exists",
    );

    // WHAT THE NAME CHECK STILL DEFENDS, and it is the thing that always mattered: a rebinding page cannot reach
    // a PROTECTED path, because the guard refuses a `Host` nobody declared before it looks at the credential.
    const protectedPath = await raw(base, ["GET /apis/sessions HTTP/1.1", "Host: evil.com"]);
    assertEquals(protectedPath.status, 403, protectedPath.body.slice(0, 200));

    // AND WITH A DECLARED NAME THE SAME ROUTES ARE NOT REFUSED, which is what says the refusal is about the
    // name rather than about these routes being shut.
    const named = await raw(base, [
      "GET /pairing HTTP/1.1",
      "Host: loom.test",
      `Accept: ${BROWSER.accept}`,
    ]);
    assertEquals(named.status, 200, named.body.slice(0, 200));
    assertEquals(
      noCodeIn(named.body, first),
      true,
      "a declared name gets the same page, and it carries no form of the code",
    );
    assertEquals(
      codes.live()?.code,
      first,
      "AND THE SAME CODE: a request may cause a showing and can never rotate the live code",
    );
  }, { publicHosts: ["loom.test"] });
});

Deno.test("pairing: the OLD door names are not doors - an old name cannot sign anybody in", async () => {
  // **NO ALIASES BEFORE A RELEASE** (Xiaohu, 2026-10-05). `/login` was this door under an older name and
  // `/connect` under a newer one; both are DELETED rather than forwarded. The reason is structural: an alias is
  // a second name the guard has to exempt, and the door is meant to be ONE prefix (`auth.ts` `PAIRING_PREFIX`,
  // `loom-hq/docs/remote-access.md` section 7.4d).
  //
  // The assertion that matters is NOT "the old URL 404s" - an unauthenticated browser is sent to the door
  // whatever it asked for. It is that **an old name cannot redeem anything**: a token posted to it plants no
  // cookie and a code in its query is not spent.
  await withServer(async ({ base, codes }) => {
    for (const old of ["/login", "/connect"]) {
      const page = await req(base, old, { headers: BROWSER });
      assertEquals(page.status, 303, old + " is not a route: a browser is sent to the door");
      // **AND NOT WHERE YOU LAND.** The door used to carry the old name in `next`, so the reward for typing the
      // code was a 404 at `/connect` — the path Xiaohu's own bookmark still had, 2026-10-05. A deleted name
      // cannot be where pairing lands you: there is nothing there to return to.
      assertEquals(
        page.headers.get("location"),
        "/pairing?next=" + encodeURIComponent("/"),
        old + " is never the path you land on after pairing",
      );
      assertEquals(page.headers.get("set-cookie"), null, "a page load plants nothing");
      const posted = await req(base, old, form({ token: T, next: "/apis/sessions" }));
      assertEquals(posted.status, 401, old + " does not redeem a token: there is no route there");
      assertEquals(
        posted.headers.get("set-cookie"),
        null,
        "and no cookie is planted by the attempt",
      );
    }
    const live = codes.mint();
    // A LIVE PATH, deliberately: this pair of assertions is about the QUERY being dropped and the path
    // surviving, and an old door name lands at `/` — a name that is not carried is not where anybody lands —
    // so the sample has to be a real page or the property stops being the thing under test.
    const withCode = await req(base, "/settings?next=%2F&code=" + live.code, { headers: BROWSER });
    assertEquals(withCode.status, 303, "the query, which could carry a code, is not carried");
    assertEquals(
      withCode.headers.get("location"),
      "/pairing?next=%2Fsettings",
      "only the path is carried",
    );
    assertEquals(codes.live()?.code, live.code, "and dropping it spends nothing");
    // AND THE DOOR ITSELF STILL WORKS, so this test is about the aliases and not about a broken server.
    const door = await req(base, "/pairing", { headers: BROWSER });
    assertEquals(door.status, 200, "the door renders without auth");
    const redeemed = await req(base, "/pairing", form({ code: live.code, next: "/" }));
    assertEquals(
      redeemed.status,
      405,
      "and a code POSTed to the door is a method that does not exist: it buys a DEVICE now",
    );
    assertEquals(codes.live()?.code, live.code, "nor is it spent by the attempt");
  }, { publicHosts: ["loom.test"] });
});

// ===========================================================================================================
// ONE TRIGGER, ONE RULE. A REQUEST for the page SHOWS the code that is live and never replaces it - and the
// terminal check governs every showing there is, which is the whole of what keeps a code out of a log.
// ===========================================================================================================

Deno.test("pair: a request for the page SHOWS the live code and NEVER rotates it", async () => {
  // **THE RULE XIAOHU'S ASK RESTATED.** The phone opening `/pairing` is a reason to PRINT the code and never a
  // reason to REPLACE it: `mint()` replaces, so a request that minted would let anything able to reach the door
  // rotate the code forever, and the six digits on the terminal would never survive long enough to be typed.
  // That denial needs no credential at all, and this is the test that would catch it coming back.
  await withServer(async ({ base, codes, shown }) => {
    const live = codes.mint(); // a code from before this request, as a request for the page once made one
    for (let i = 0; i < 3; i++) {
      const page = await req(base, "/pairing", { headers: BROWSER });
      assertEquals(page.status, 200);
      assertEquals(
        noCodeIn(page.body, live.code),
        true,
        "and the RESPONSE carries no form of it, however many times it is asked for",
      );
    }
    // THE SAME CODE THREE TIMES: re-printing is the feature, rotating is the defect.
    assertEquals(shown.out.length, 3, `three showings, got ${JSON.stringify(shown)}`);
    for (const line of shown.out) assertEquals(codeIn(line), live.code, line);
    assertEquals(shown.err.length, 0, "and the log gets nothing: there was a terminal and a code");
    // THE DEADLINE TOO, which is what makes this a comparison of VALUES rather than of digits: a second mint
    // would move it even if the CSPRNG happened to draw the same six.
    assertEquals(codes.live(), live, "same code AND same deadline: nothing was minted");
    // AND THE DIGITS IN THAT PERSON'S HAND STILL WORK, which is what "not rotated" means to them.
    assertEquals(
      codes.redeem(live.code),
      true,
      "the code from before the requests is still the way in",
    );
  });
});

Deno.test("pair: with NO live code, a request for the page mints a FIRST one and shows it", async () => {
  // The other half of the same rule, and the flow Xiaohu described: the phone opens the page, the machine
  // prints a code, he types it. "Mint when there is nothing to show" is not the denial case - there is no live
  // code to rotate - and it is what makes the page work at all on a loombot nobody has looked at yet.
  await withServer(async ({ base, codes, shown }) => {
    assertEquals(codes.live(), undefined, "nothing is live: this loombot has not shown a code yet");
    const page = await req(base, "/pairing", { headers: BROWSER });
    assertEquals(page.status, 200);
    const live = codes.live();
    assert(
      live !== undefined,
      "the request SHOWED one: with nothing to re-print, a first code is minted",
    );
    assertMatch(live.code, /^[0-9]{6}$/);
    assertEquals(shown.out.length, 1, "shown once");
    assertEquals(codeIn(shown.out[0]), live.code, "and the terminal shows exactly that code");
    assert(
      Math.abs(live.expiresAt - Date.now() - PAIR_CODE_TTL_MS) < 1000,
      "five minutes from the REQUEST, the same TTL the boot line gets",
    );
    assertEquals(noCodeIn(page.body, live.code), true, "and none of it is in the response");
    // AND A SECOND REQUEST DOES NOT MAKE A SECOND ONE, which is the half that must not drift: the first mint
    // is the last one until this code expires, is redeemed, or is burned.
    await req(base, "/pairing", { headers: BROWSER });
    assertEquals(codes.live(), live, "the second request re-printed it and minted nothing");
    assertEquals(shown.out.length, 2, "two showings, one code");
  });
});

Deno.test("pair: an EXPIRED or BURNED code is replaced by the next request — there is nothing to re-print", async () => {
  // `live()` drops an expired code and a third wrong try burns one, so in both cases the page finds NOTHING to
  // show and mints. The shipped five minutes pass on a FAKE CLOCK started after the server (so the server's
  // own timers stay real) and running at wall rate from there, so the request below is served as usual.
  await withServer(async ({ base, codes, shown }) => {
    const stale = codes.mint();
    using time = new FakeTime(undefined, { advanceRate: 1 });
    time.tick(PAIR_CODE_TTL_MS);
    assertEquals(codes.live(), undefined, "the code expired");
    await req(base, "/pairing", { headers: BROWSER });
    const fresh = codes.live();
    assert(fresh !== undefined, "the request mints, because there was nothing left to show");
    // THE DEADLINE RATHER THAN THE DIGITS: the whole TTL passed, so a new code cannot carry the old
    // deadline - and re-showing the expired one is impossible, since `live()` returns nothing.
    assert(
      fresh.expiresAt > stale.expiresAt,
      "a NEW deadline: this is not the expired code shown again",
    );
    assertEquals(codeIn(shown.out[0]), fresh.code, "and the terminal shows the new one");
  });

  await withServer(async ({ base, codes, shown }) => {
    const burned = codes.mint();
    for (const guess of ["000000", "111111", "222222"].filter((c) => c !== burned.code)) {
      assertEquals(codes.redeem(guess), false, `refused: ${guess}`);
    }
    assertEquals(codes.live(), undefined, "the third wrong try burned it");
    const page = await req(base, "/pairing", { headers: BROWSER });
    assertEquals(page.status, 200, "the door is a door again, with a new code behind it");
    const fresh = codes.live();
    assert(fresh !== undefined, "so the next request shows a NEW one rather than nothing at all");
    assertEquals(codeIn(shown.out[0]), fresh.code);
    assertEquals(codes.redeem(fresh.code), true, "and it is a working code");
  });
});

Deno.test("pair: with NO terminal there is no code at all — the pipe gets the sentence, and nothing else", async () => {
  // **THE CHECK ON A REAL PROCESS**, and a spawned loombot is the case this rule exists for: its stdout IS a
  // pipe, which is what a service manager, a `> file` and CI all give it. NO code may exist in either stream,
  // and the sentence saying why is the only thing the boot line may add.
  const dir = await scratchDir("loombot_pair_notty_");
  const home = join(dir, "home");
  await Deno.mkdir(home, { recursive: true });
  const script = join(dir, "s.json");
  await Deno.writeTextFile(script, JSON.stringify([{ final: "ACK" }]));
  const port = freePort();
  const run = await spawnLoombot({
    port,
    home,
    script,
    extra: ["--public-host", "loom.test"],
    stdout: "piped",
  });
  try {
    assert(
      await until(run.said, PAIR_CODE_NEEDS_TTY, 30_000),
      `expected the no-tty line:\n${run.said()}`,
    );
    assert(await upWithin(port, 15_000), "loombot came up all the same");

    // ONE: A REQUEST FOR THE PAGE, which with nothing live would mint a first code - if there were a terminal
    // to put it on. The baseline is taken HERE, after the polls above: `upWithin` asks for the page too, and
    // every one of those asks is a showing with no terminal to go to.
    const base = times(run.said(), PAIR_CODE_NEEDS_TTY);
    const page = await fetch(`http://127.0.0.1:${port}/pairing`);
    assertEquals(page.status, 200, "the door is still a door");
    // NO TERMINAL, so nothing was ever minted (the sentence above is the premise): with no live code, any six
    // digits in this response would be a code that came from somewhere it should not have.
    assertEquals(noCodeShapeIn(await page.text()), true, "and its response carries nothing");
    assert(
      await untilTimes(() => times(run.said(), PAIR_CODE_NEEDS_TTY), base + 1),
      `expected the sentence again, for the request:\n${run.said()}`,
    );
    assertEquals(
      run.printed(),
      "",
      "AND NOTHING ON STDOUT: no terminal, no code - the assertion this whole rule is about",
    );

    // **AND NOTHING ADVERTISES A SIGNAL** (Xiaohu, 2026-10-06): there is no gesture at the terminal that asks
    // for a second code any more, so neither stream may name one. Asserted as the bare STRING rather than as a
    // line, because what is forbidden is the hint, wherever it lands - and the pid was the whole of its value.
    assert(
      !/kill -USR/.test(run.said() + run.printed()),
      "no signal is advertised, on either stream",
    );
    assert(!/code [0-9]{6}/.test(run.said() + run.printed()), "no code line in either stream");
  } finally {
    await stop(run);
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

Deno.test("pair: a start with a DEVICE in the table prints no code — it says it is paired, and names the page", async () => {
  // ON A REAL PROCESS, and this is the half a function test cannot reach: `pairBootLine` is right only if
  // `serve.ts` HANDS it the answer the device table gave - and the table is open before the server is. The
  // sentence is compared byte for byte against the function `serve.ts` prints it from, so a start that
  // printed two different sentences for one answer fails here rather than in somebody's terminal.
  const dir = await scratchDir("loombot_pair_paired_");
  const home = join(dir, "home");
  await Deno.mkdir(home, { recursive: true });
  const script = join(dir, "s.json");
  await Deno.writeTextFile(script, JSON.stringify([{ final: "ACK" }]));
  // THE ROW IS WRITTEN THE WAY THE PRODUCT WRITES ONE (`DeviceRepo.add`), because a hand-built file would be a
  // second opinion about the format - and it has to be a LIVE row for the boot line to find it.
  const repo = await DeviceRepo.open(devicesPath(home));
  const keys = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign", "verify"],
  );
  const added = await repo.add({
    pub: b64urlEncode(new Uint8Array(await crypto.subtle.exportKey("spki", keys.publicKey))),
    label: "a phone from yesterday",
    at: Date.now(),
  });
  if (!added.ok) throw new Error("could not enroll the fixture device: " + added.why);
  const port = freePort();
  const run = await spawnLoombot({ port, home, script, stdout: "piped" });
  try {
    const wanted = pairAlreadyLine(`http://127.0.0.1:${port}/`);
    assert(await until(run.said, wanted, 30_000), `expected the paired line:\n${run.said()}`);
    // NOT THE OTHER BRANCH, asserted BEFORE anything asks for the page: a request with no cookie is a stranger
    // at the door and prints the no-tty sentence, which is not what this test is about.
    assert(
      !run.said().includes(PAIR_CODE_NEEDS_TTY),
      `a machine with a device is not an unpaired one:\n${run.said()}`,
    );
    assert(
      !/code [0-9]{6}/.test(run.said() + run.printed()),
      "and no code exists in either stream",
    );
    assert(!/kill -USR/.test(run.said() + run.printed()), "nor anything advertising a signal");
    // AND IT IS A FINISHED BOOT, not a line printed on the way to a crash.
    assert(await upWithin(port, 15_000), "the paired sentence came from a loombot that came up");
  } finally {
    await stop(run);
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

Deno.test("pair: the BOOT line says one of TWO sentences — and never a code, whatever the table says", () => {
  // THE DECISION ITSELF, and the test above proves `serve.ts` hands it the real answer: it passes `paired`
  // from `devices.list().some(isLive)`. What the answer DOES is here.
  //
  // **AND NEITHER SENTENCE IS A CODE** (Xiaohu, 2026-10-06). The unpaired branch is the one that printed six
  // digits until this round - it was the last case that did - so this table is the rule: `paired` picks the
  // SENTENCE and nothing else, and `pairBootLine` takes no code store at all, which is why it cannot print
  // one however the table reads.
  //
  // NO TERMINAL IS REACHABLE ONLY HERE: a spawned loombot's stdout is a pipe, and a test that inherited a
  // terminal would be a test whose answer depended on who ran it. The real-process test below asks the same
  // question of a real loombot on a REAL terminal (through `/usr/bin/script`), which is where the boot code of
  // the round before this one was visible.
  const cases = [
    [true, true, pairAlreadyLine(AT)],
    [false, true, pairNoDeviceLine(AT)],
    [false, false, PAIR_CODE_NEEDS_TTY],
    // THE PAIRED SENTENCE SURVIVES A PIPE, and that is not an oversight: it is not a credential, it is
    // logged like every other line, and whoever reads it wants the page rather than six digits.
    [true, false, pairAlreadyLine(AT)],
  ] as const;
  for (const [paired, isTerminal, wanted] of cases) {
    const line = pairBootLine({ at: AT, isTerminal, paired });
    assertEquals(line.text, wanted, "paired=" + paired + " terminal=" + isTerminal);
    assertEquals(line.minted, false, "a start mints nothing, ever");
    assertEquals(
      line.onStdout,
      false,
      "and nothing it says belongs on the stream a code would use",
    );
    assert(!/[0-9]{6}/.test(line.text), "and no sentence carries a code: " + line.text);
  }

  // THE UNPAIRED SENTENCE NAMES THE PAGE, which is the whole of what replaces the code: the request that page
  // makes is where a code comes from, and both sentences point at the same one.
  const fresh = pairNoDeviceLine(AT);
  assertStringIncludes(fresh, "no device paired yet");
  assertStringIncludes(fresh, AT + "/pairing", "the page a request goes to is in the line");
  assertStringIncludes(
    pairAlreadyLine(AT),
    AT + "/pairing",
    "and both sentences name the same page",
  );
  assert(
    !/restart/.test(fresh + pairAlreadyLine(AT) + PAIR_CODE_NEEDS_TTY),
    "a restart is not a way to ask for a code, so no sentence may suggest one",
  );
});

/**
 * A REAL LOOMBOT ON A REAL TERMINAL, which is the one thing a pipe cannot give it.
 *
 * `/usr/bin/script` allocates a pty and runs the command on it, so `Deno.stdout.isTerminal()` inside the
 * child is TRUE - and that is the case this round is about: a start used to print a code HERE, and a test
 * whose child has a piped stdout cannot tell the difference. Everything the child writes to either stream
 * arrives on the pty, so `printed()` is what a person at that terminal would be looking at, while `said()`
 * is only the noise `script` makes itself.
 */
const PTY_RUNNER = "/usr/bin/script";

function spawnLoombotOnATerminal(opts: { port: number; home: string; script: string }): Running {
  scriptedProvider(opts.home, opts.script);
  const child = new Deno.Command(PTY_RUNNER, {
    args: [
      "-q",
      "/dev/null",
      Deno.execPath(),
      "run",
      "-A",
      new URL("../loombot/main.ts", import.meta.url).pathname,
      "--port",
      String(opts.port),
    ],
    stdout: "piped",
    stderr: "piped",
    cwd: opts.home,
    env: childEnv({ HOME: opts.home }),
  }).spawn();
  let shown = "";
  let noise = "";
  const decoder = new TextDecoder();
  const reading = async (stream: ReadableStream<Uint8Array>, keep: (s: string) => void) => {
    try {
      for await (const chunk of stream) keep(decoder.decode(chunk));
    } catch { /* the stream was cancelled at teardown */ }
  };
  return {
    child,
    said: () => noise,
    printed: () => shown,
    stdoutPiped: true,
    done: Promise.all([
      reading(child.stdout, (s) => void (shown += s)),
      reading(child.stderr, (s) => void (noise += s)),
    ]).then(() => {}),
  };
}

/** Whether the binary is there at all: a machine without one is told so rather than quietly passing. */
async function isThere(path: string): Promise<boolean> {
  try {
    await Deno.stat(path);
    return true;
  } catch {
    return false;
  }
}

/** Wait until NOTHING is listening: the pty's loombot goes when `script` does, and this proves that it did. */
async function refusesWithin(port: number, ms: number): Promise<boolean> {
  for (let i = 0; i < ms / 100; i++) {
    try {
      const conn = await Deno.connect({ port, hostname: "127.0.0.1" });
      conn.close();
    } catch {
      return true;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

Deno.test("pair: on a REAL TERMINAL a start prints no code — the request after it is what prints one", async () => {
  // **THE ASSERTION A PIPE CANNOT MAKE** (Xiaohu, 2026-10-06). Every other test in this file gives its loombot
  // a piped stdout, and a pipe refuses a code for a reason that has nothing to do with this round: what this
  // round is about is a start that COULD print one and does not, even on a fresh machine with nothing paired.
  // So the child runs on a pty - what a person's own terminal is - and the whole rule is one sequence:
  //
  //   at boot            no code, and the sentence saying where one comes from
  //   a request for the page   the code, and the SAME one however often it is asked for (never replaced)
  //
  // MUTANT: put the boot line back on `pairBanner`, or print any code at boot. The assertion below that no
  // code is on the terminal before anything asks for the page goes red.
  if (Deno.build.os !== "darwin" || !(await isThere(PTY_RUNNER))) {
    // SAID OUT LOUD rather than silently passed: the claim is about a real terminal, and this machine has no
    // way to give one to the child. (macOS ships `/usr/bin/script`; on Linux the same binary takes a `-c`.)
    console.warn("no " + PTY_RUNNER + ": skipping the boot-on-a-terminal test");
    return;
  }
  const dir = await scratchDir("loombot_pair_pty_");
  const home = join(dir, "home");
  await Deno.mkdir(home, { recursive: true });
  const script = join(dir, "s.json");
  await Deno.writeTextFile(script, JSON.stringify([{ final: "ACK" }]));
  const port = freePort();
  const run = spawnLoombotOnATerminal({ port, home, script });
  try {
    const deviceLine = pairNoDeviceLine("http://127.0.0.1:" + port + "/");
    assert(
      await until(run.printed, deviceLine, 30_000),
      "expected the unpaired sentence on the terminal:\n" + run.printed(),
    );
    // THE WHOLE ROUND, ONE ASSERTION: at the moment the old line printed six digits, this one prints none.
    // No request has been made yet - `upWithin` below is the first one - so this is the boot line alone.
    const atBoot = run.printed();
    assert(!/code [0-9]{6}/.test(atBoot), "a start printed a code:\n" + atBoot);

    // AND NOW THE ONE THING THAT DOES: those polls ARE requests for the page, and a request is the only
    // path to `pairBanner` there is. The code exists only after one of them.
    assert(
      await upWithin(port, 15_000),
      "loombot came up, and the sentence above was its own line",
    );
    assert(
      await until(run.printed, "phone login: code ", 15_000),
      "the request printed no code:\n" + run.printed(),
    );
    const first = run.printed().match(/code ([0-9]{6})/)?.[1];
    assert(typeof first === "string", "a code, once somebody asked for the page");

    // NOT ROTATED BY ASKING AGAIN: showing is not minting, on this path as everywhere else.
    const showings = times(run.printed(), "phone login: code ");
    const page = await fetch("http://127.0.0.1:" + port + "/pairing", { redirect: "manual" });
    assertEquals(page.status, 200, "the door is a door");
    await page.text();
    assert(await untilTimes(() => times(run.printed(), "phone login: code "), showings + 1));
    assertEquals(
      new Set(run.printed().match(/code [0-9]{6}/g) ?? []),
      new Set(["code " + first]),
      "one code, however many times the page was asked for",
    );
  } finally {
    await stop(run);
    // THE PTY GOES WITH `script`, and loombot lives in that session - so a child still holding the port would
    // be a stray this test made. Bounded rather than hoped for: 10s, then the test says so.
    assert(await refusesWithin(port, 10_000), "loombot held the port after script was killed");
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
