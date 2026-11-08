// GET /pairing ASKS WHO IS CALLING — AND A BROWSER THAT IS ALREADY PAIRED IS SENT IN, NOT SHOWN A CODE BOX.
//
// Xiaohu, 2026-10-06: "a browser that is already paired must not ask for a pairing code". The line that made it
// ask was `opts.showPairCode?.()` running for EVERY request to the door, so a stale tab, a bookmark or a person
// who typed the address put a fresh five-minute way in on the terminal - one nobody was going to type.
//
// THE CALLERS, and what each of them gets now (`routes.ts`, the `PAIRING_PREFIX` branch):
//
//   a live device cookie   the app, by redirect: this browser came through the door already, so there is
//                          nothing to pair and nothing to print
//   a person who opened it no `next`, and the showing - which is the reason the line exists at all
//   a request SENT here    the page with nothing shown and nothing minted, because this browser may still
//                          hold a device key and sign itself back in (`client/device.js` `signIn`) - the
//                          case after a session cookie expires, 2026-11-08. If that sign-in FAILS the page
//                          asks for a code itself (`POST /pairing/code`) and the digits appear then, which
//                          is what keeps the cleared-site-data caller working (t20261021-003315-7b45)
//   a revoked or unknown device, treated as the case above: the server has nothing to recognise
//
// WHY THIS FILE HAS ITS OWN TABLES rather than `{ ...AUTH }` (`tests/authed.ts`): case three needs a device it
// can REVOKE, and that file's device is shared by every suite in the run.
//
// The "who asked" line is on stderr and is about evidence, not behaviour: it is here because an unexpected
// GET /pairing should be answerable afterwards, and the assertion that matters most is the negative one - the
// code itself is never in it.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { cookieName } from "../loombot/auth.ts";
import { b64urlEncode } from "../loombot/b64.ts";
import { DeviceRepo, devicesPath } from "../loombot/devices.ts";
import { signedBytes } from "../loombot/device_auth.ts";
import { pairBanner, pairBootLine, PairCode, printPairLine } from "../loombot/pair_code.ts";
import { Registry } from "../loombot/registry.ts";
import { SessionTable } from "../loombot/sessions.ts";
import { serveRegistry } from "../loombot/serve.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/** The address a code line points at in these tests: the LINE is not what they are about. */
const AT = "http://127.0.0.1:7777";
/** What a browser sends. The presence of `text/html` is the whole basis of "the door, not a 401". */
const BROWSER = { accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8" };

/** What a person at the terminal would be looking at, split by stream, as the daemon's own printer sees it. */
interface Shown {
  out: string[];
  err: string[];
}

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

interface Door {
  base: string;
  /** The cookie a browser that paired with THIS server holds: its name, and a session in its table. */
  cookie: () => Promise<string>;
  /** Revoke the one device. Any cookie already minted for it stops naming a live device. */
  revoke: () => Promise<void>;
  deviceId: string;
  /** The fixture device's PRIVATE half, so a test can sign the way `client/device.js` `signIn` does. */
  key: CryptoKey;
  codes: PairCode;
  shown: Shown;
}

/**
 * A real server on a real port, with its OWN code store, device table and sessions - so a test can look inside
 * each of them, and revoke the device the cookie belongs to.
 */
async function withServer(fn: (f: Door) => Promise<void>): Promise<void> {
  const root = await scratchDir("loombot_paired_");
  const home = join(root, "home");
  await Deno.mkdir(home, { recursive: true });
  const codes = new PairCode();
  const devices = await DeviceRepo.open(devicesPath(home));
  const sessions = new SessionTable();
  // THE ONE DEVICE IS ENROLLED THE WAY THE PRODUCT ENROLLS ONE (`DeviceRepo.add`, a real SPKI key), because a
  // hand-built row would be a second opinion about the table's format.
  const keys = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign", "verify"],
  );
  const added = await devices.add({
    pub: b64urlEncode(new Uint8Array(await crypto.subtle.exportKey("spki", keys.publicKey))),
    label: "a paired browser",
    at: Date.now(),
  });
  if (!added.ok) throw new Error("could not enroll the fixture device: " + added.why);
  const shown: Shown = { out: [], err: [] };
  const reg = new Registry({
    home,
    indexFile: join(home, ".loom", "loombot", "workspaces.json"),
    sessionOptions: () => ({
      workdir: home,
      provider: "scripted:[]",
      task: "",
      mode: "interactive",
      maxContext: DEFAULT_MAX_CONTEXT,
    }),
  });
  const server = serveRegistry(reg, 0, {
    scope: home,
    hostname: "127.0.0.1",
    pairCodes: codes,
    devices,
    sessions,
    // THE SHOWING `serve.ts` HANDS THE SERVER, with a recording sink where the terminal is - so what these tests
    // read is what a person at the machine would see, on the path a request actually takes.
    showPairCode: () => printPairLine(pairBanner(codes, { at: AT, isTerminal: true }), sink(shown)),
  });
  const port = (server.addr as Deno.NetAddr).port;
  const cookie = async () => cookieName(home) + "=" + (await sessions.mint(added.device.id)).id;
  try {
    await fn({
      base: `127.0.0.1:${port}`,
      cookie,
      revoke: async () => {
        assert(await devices.revoke(added.device.id, Date.now()), "the fixture device was revoked");
      },
      deviceId: added.device.id,
      key: keys.privateKey,
      codes,
      shown,
    });
  } finally {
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

Deno.test("pairing: a PAIRED browser is sent into the app, and no code reaches the terminal", async () => {
  // ① WHAT THIS WHOLE CARD IS ABOUT. The cookie names a live device, so this browser came through the door
  // already: a box asking for six digits is pointless, and the code the terminal would be handed behind it is a
  // five-minute way in nobody asked for.
  //
  // MUTANT: drop the `deviceOf` branch and call `showPairCode` for every request (`routes.ts`). Every assertion
  // here fails - and nothing else in the suite notices, which is why this test exists.
  await withServer(async ({ base, cookie, codes, shown }) => {
    const held = await cookie();
    const r = await req(base, "/pairing", { headers: { ...BROWSER, cookie: held } });
    assertEquals(r.status, 303, "the door sends a paired browser on rather than showing it a box");
    assertEquals(
      r.headers.get("location"),
      "/",
      "into the app, since nothing said where it was going",
    );
    assertEquals(r.body, "", "and the body is a redirect's, not the page's");
    assertEquals(shown.out, [], "NOTHING reached stdout: the terminal is untouched");
    assertEquals(shown.err, [], "and the log has nothing to say about a code either");
    assertEquals(codes.live(), undefined, "and nothing was minted, so there is no code anywhere");

    // WHERE IT WAS GOING IS KEPT, which is what makes this a landing rather than a home page - and a `next`
    // that is not a local path reduces to `/` (`safeNext`), like every other redirect in this file.
    const deep = await req(base, "/pairing?next=%2Fa%2Frepo-one", {
      headers: { ...BROWSER, cookie: await cookie() },
    });
    assertEquals(deep.status, 303);
    assertEquals(deep.headers.get("location"), "/a/repo-one");
    const offsite = await req(base, "/pairing?next=%2F%2Fevil.com", {
      headers: { ...BROWSER, cookie: await cookie() },
    });
    assertEquals(offsite.status, 303);
    assertEquals(
      offsite.headers.get("location"),
      "/",
      "a host is not a path, and neither is it a destination",
    );
    assertEquals(shown.out, [], "two more requests, still nothing on the terminal");
  });
});

Deno.test("pairing: a caller with NOTHING still gets the page, and the code is printed for it", async () => {
  // ② THE REASON THE LINE EXISTS, and the half that must not be lost while removing the other one: a person who
  // has not paired yet has a phone in their hand and needs the six digits on the terminal.
  //
  // MUTANT: make the route show nothing (or refuse the door) for an unpaired caller. This fails.
  await withServer(async ({ base, codes, shown }) => {
    const r = await req(base, "/pairing", { headers: BROWSER });
    assertEquals(
      r.status,
      200,
      "the page, because this caller has nothing to be sent INTO the app with",
    );
    assertStringIncludes(r.headers.get("content-type") ?? "", "text/html");
    assertStringIncludes(r.body, 'id="digits"', "the one input: the six-digit code");
    const live = codes.live();
    assert(live !== undefined, "and the request SHOWED a code, minting the first one");
    assertEquals(codeIn(shown.out[0]), live.code, "which the terminal was given, on stdout");
    assertEquals(shown.err, [], "with nothing in the log: there was a terminal and a code");
  });
});

Deno.test("pairing: a REVOKED device's cookie is answered as unpaired — the page again, and a fresh code", async () => {
  // ③ THE THIRD CALLER, and the one a careless fix gets wrong: "has a cookie" is not "is paired". A browser
  // holding a session for a device that has been revoked has nothing the server can recognise, so it is the
  // stranger's door - which is exactly the case a person whose phone was lost needs to still work.
  //
  // MUTANT: branch on the cookie being PRESENT rather than on `deviceOf` naming a live device. This fails.
  await withServer(async ({ base, cookie, revoke, codes, shown }) => {
    const held = await cookie();
    await revoke();
    const r = await req(base, "/pairing", { headers: { ...BROWSER, cookie: held } });
    assertEquals(r.status, 200, "the page, exactly as for a caller with no cookie at all");
    assertStringIncludes(r.body, 'id="digits"', "the code box, which is the only way back in");
    const live = codes.live();
    assert(
      live !== undefined,
      "and a code was shown for it, because there is nothing to recognise",
    );
    assertEquals(codeIn(shown.out[0]), live.code, "printed on the terminal like any other showing");
  });
});

Deno.test("pairing: EVERY request for the door leaves a line saying who asked — and never the code", async () => {
  // THE EVIDENCE (Xiaohu, 2026-10-06): "why did a browser ask for /pairing when it is already paired" is the
  // question this line exists to make answerable, so it carries the two things that answer it - which page sent
  // the browser here, and which device the request was holding.
  //
  // THE NEGATIVE HALF IS THE ONE THAT MATTERS: a code in that line would be a code in loombot's log, which is the
  // hole the whole feature closed - so the live code is asserted ABSENT by name, and no code-shaped run is
  // allowed either. `console.error` is swapped for the duration of two requests because the line has no sink to
  // inject: it IS the log, which is the point of it.
  //
  // **AND IT SAYS WHICH OF THE TWO REASONS A REQUEST WAS SHOWN NOTHING** (2026-11-08). The condition that used
  // to end that line (`held === undefined && !show`) could never be true, so it never named one - and a page
  // with no code behind it is exactly the state that took an investigation. So both branches are asserted
  // here, by the words `pair_code.ts` `pairDoor` returns for them.
  //
  // MUTANT: delete the `console.error` in the route. This fails. MUTANT: put the old condition back, or
  // answer `pairDoor` with an empty `why` for either branch - the two assertions below fail on their own line.
  await withServer(async ({ base, cookie, deviceId, codes }) => {
    const said: string[] = [];
    const real = console.error;
    console.error = (...args: unknown[]) => void said.push(args.map(String).join(" "));
    try {
      const held = await cookie();
      const paired = await req(base, "/pairing", {
        headers: { ...BROWSER, cookie: held, referer: "http://example.invalid/a/stale-tab" },
      });
      assertEquals(
        paired.status,
        303,
        "the paired request, which is the one worth being able to account for",
      );
      const stranger = await req(base, "/pairing", { headers: BROWSER });
      assertEquals(stranger.status, 200, "and a request with nothing, which mints the code below");
      // AND THE ARRIVAL THE GUARD MAKES, which is the other reason for no code: sent here by the guard, so
      // the page may sign itself in and asks only if that fails.
      const sentHere = await req(base, "/pairing?next=%2Fsettings", { headers: BROWSER });
      assertEquals(sentHere.status, 200);
    } finally {
      console.error = real;
    }

    const mine = said.filter((line) => line.includes("GET /pairing"));
    assertEquals(mine.length, 3, `one line per request:\n${said.join("\n")}`);
    assertStringIncludes(mine[0], 'referer "http://example.invalid/a/stale-tab"');
    assertStringIncludes(
      mine[0],
      'device "a paired browser" ' + deviceId,
      "the device it carried, by name and id",
    );
    assertStringIncludes(
      mine[1],
      "referer (none), device (no device)",
      "and a caller with nothing is named as such",
    );
    assertStringIncludes(
      mine[0],
      "no code: this browser is paired",
      "the paired request says WHICH reason it was shown nothing",
    );
    assertStringIncludes(
      mine[2],
      "no code yet:",
      "and a request the guard sent says the other reason, not the same words",
    );
    assertStringIncludes(mine[2], "the page asks for one", "naming what happens next");

    const live = codes.live();
    assert(live !== undefined, "the second request showed a code, so there is one to look for");
    assert(
      !said.join("\n").includes(live.code),
      `THE CODE IS NOT IN THE LOG, and it is the one thing that may never be: ${said.join("\n")}`,
    );
    assert(!/code [0-9]{6}/.test(said.join("\n")), "nor any code-shaped run of digits");
  });
});

Deno.test("pairing: a RESTART makes every browser a stranger — and the stranger gets its code by ASKING", async () => {
  // THE CARD (Xiaohu, 2026-10-21, t20261021-003315-7b45), and the fact that made it recur (2026-11-08): a
  // session cookie expiring and a process restarting are the SAME arrival. `sessions.ts` keeps sessions in
  // memory and gives each fifteen ABSOLUTE minutes, and `auth.ts` `sessionCookie` writes the same span as
  // `Max-Age`, so a browser left idle for a quarter of an hour comes back with a cookie the table has already
  // expired. The guard turns it to the door with a `next`, and the door used to mint and print a code on the
  // way - one line under a boot line saying "already paired".
  //
  // IT MAY NOT SHOW ONE AND IT MUST NOT REFUSE ONE. The browser that was merely idle holds its device key and
  // signs itself in, so those digits are ones nobody types (the test below this is that caller); the browser
  // whose site data was wiped holds nothing and needs them - and from inside one GET the two are identical,
  // because the key never travels on a navigation (`pair_code.ts` `pairDoor`). So the page asks, once, after
  // a sign-in that failed, and this test's second half is that request.
  //
  // MUTANT: answer `pairDoor` with `show: true` for a request that was sent here. The first half fails on all
  // three of stdout, the log line and the store. MUTANT: drop `case "/code"` from the switch in `routes.ts`.
  // The second half fails - the ask 404s, and the caller that needs six digits never gets one.
  await withServer(async ({ base, codes, shown }) => {
    const boot = pairBootLine({ at: AT, isTerminal: true, paired: true });
    assertEquals(
      boot.minted,
      false,
      "the boot line can never print a code, whatever the table says",
    );
    assertStringIncludes(
      boot.text,
      "already paired",
      "and this is the sentence it says for this machine",
    );

    // THE NAVIGATION THE CARD IS ABOUT: a page behind the guard, from a browser sending no session.
    const guarded = await req(base, "/settings", { headers: BROWSER });
    assertEquals(guarded.status, 303, "the guard turns that browser back to the door");
    const door = guarded.headers.get("location") ?? "";
    assertEquals(door, "/pairing?next=%2Fsettings", "carrying where it was going");

    const page = await req(base, door, {
      headers: { ...BROWSER, referer: "http://" + base + "/settings" },
    });
    assertEquals(
      page.status,
      200,
      "THE PAGE, and that is right: this browser may still be able to sign itself in",
    );
    assertStringIncludes(page.body, 'id="digits"', "the box is in the bytes, hidden");
    assertStringIncludes(
      page.body,
      "let showed = false;",
      "and THE SCRIPT IS TOLD there is no code behind it, so a failed sign-in has to ask for one",
    );

    // **THE FIRST ASSERTION THE CARD ASKS FOR.** Nothing on the terminal, and nothing minted: this arrival is
    // one the page can finish by itself, and a five-minute way in that nobody asked for is worse than useless.
    assertEquals(shown.out, [], "NOTHING reached stdout on the way in");
    assertEquals(shown.err, [], "and the log has no code line either");
    assertEquals(codes.live(), undefined, "nothing was minted, so there is no code anywhere yet");

    // **AND THE CALLER THAT CANNOT SIGN ITSELF IN STILL GETS ONE** - the 2026-10-21 correction, which must not
    // be weakened by any of this: a browser with no key sends this, and only after its sign-in failed.
    const asked = await req(base, "/pairing/code", { method: "POST", headers: BROWSER });
    assertEquals(asked.status, 204, "the ask is served");
    const live = codes.live();
    assert(live !== undefined, "and it minted the first code, because there was none to show");
    assertEquals(shown.out.length, 1, "the six digits reached the terminal then");
    assertEquals(codeIn(shown.out[0]), live.code, "and it is the live one");

    // A SECOND ASK SHOWS THE SAME CODE. This is the property that makes a page able to ask at all: showing
    // never rotates, so no caller can take the digits off somebody's terminal by asking again.
    const again = await req(base, "/pairing/code", { method: "POST", headers: BROWSER });
    assertEquals(again.status, 204);
    assertEquals(shown.out.length, 2);
    assertEquals(codeIn(shown.out[1]), live.code, "the same code, re-printed");
    assertEquals(codes.live()?.code, live.code, "and the store still holds that one");

    // ② AND THE DOOR IS STILL A DOOR. Same machine, same empty session table, and a request nobody SENT here -
    // which is what a person opening the address `pairAlreadyLine` names looks like. That one still shows at
    // the GET, which is what keeps "add another device" possible at all.
    const person = await req(base, "/pairing", { headers: BROWSER });
    assertEquals(person.status, 200);
    assertEquals(shown.out.length, 3, "a request from a person is shown one on arrival");
    assertEquals(codeIn(shown.out[2]), live.code, "the live one, because showing never rotates");
  });
});

Deno.test("pairing: a browser whose session EXPIRED signs itself back in — no code, and nothing asked", async () => {
  // XIAOHU, TWICE (2026-11-08): six digits printed on a machine that was already paired, and his model of it
  // was right. `SESSION_TTL_MS` is fifteen ABSOLUTE minutes (`sessions.ts` `verify` refuses an expired id
  // rather than extending it) and the cookie's `Max-Age` is the same 900 (`auth.ts` `sessionCookie`), so a
  // browser left alone for a quarter of an hour comes back to the guard with a cookie the table has already
  // expired - and with its DEVICE KEY still in its own IndexedDB, which no cookie expiry touches.
  //
  // THIS TEST RUNS THAT BROWSER'S SIDE ITSELF, with the fixture's own key, which is the only way a suite can
  // hold the caller that caused the report. The exchange is `client/device.js` `signIn` to the byte -
  // challenge, sign, session - and the assertions that matter are the NEGATIVES: the terminal untouched, the
  // store empty, and nothing asked for.
  //
  // MUTANT: make `pairDoor` show for a request that was sent here. `shown.out` is no longer empty and this
  // fails on that line, whatever the exchange below does.
  await withServer(async ({ base, codes, shown, deviceId, key }) => {
    const guarded = await req(base, "/settings", { headers: BROWSER });
    assertEquals(guarded.status, 303, "an expired session is a browser the guard does not know");
    const door = guarded.headers.get("location") ?? "";
    assertEquals(door, "/pairing?next=%2Fsettings");

    const page = await req(base, door, {
      headers: { ...BROWSER, referer: "http://" + base + "/settings" },
    });
    assertEquals(page.status, 200);
    assertStringIncludes(page.body, "let showed = false;");

    // THE PANEL'S OWN SIGN-IN, in the three requests `client/device.js` makes of it.
    const challenge = await req(base, "/pairing/challenge", {
      method: "POST",
      headers: { ...BROWSER, "content-type": "application/json" },
      body: JSON.stringify({ id: deviceId }),
    });
    assertEquals(challenge.status, 200, "the stored device is still live here");
    const nonce = JSON.parse(challenge.body).nonce;
    const sig = b64urlEncode(
      new Uint8Array(
        await crypto.subtle.sign(
          { name: "ECDSA", hash: "SHA-256" },
          key,
          signedBytes(deviceId, nonce),
        ),
      ),
    );
    const session = await req(base, "/pairing/session", {
      method: "POST",
      headers: { ...BROWSER, "content-type": "application/json" },
      body: JSON.stringify({ id: deviceId, nonce, sig, next: "/settings" }),
    });
    assertEquals(
      session.status,
      200,
      "the device signed itself back in with nobody touching anything",
    );
    const planted = (session.headers.get("set-cookie") ?? "").split(";")[0];
    assertStringIncludes(planted, "=", "and a session was planted for it");

    // AND THE PAGE IT WAS GOING TO OPENS, on that same cookie.
    const landed = await req(base, "/settings", { headers: { ...BROWSER, cookie: planted } });
    assertEquals(landed.status, 200, "the panel opens by itself: that is the whole journey");

    assertEquals(shown.out, [], "NOTHING REACHED THE TERMINAL, which is what the report was about");
    assertEquals(shown.err, [], "and no line about a code either");
    assertEquals(codes.live(), undefined, "and nothing was minted, because nothing was needed");
  });
});
// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
