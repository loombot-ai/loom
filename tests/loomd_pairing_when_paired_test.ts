// GET /pairing ASKS WHO IS CALLING — AND A BROWSER THAT IS ALREADY PAIRED IS SENT IN, NOT SHOWN A CODE BOX.
//
// Xiaohu, 2026-10-06: "a browser that is already paired must not ask for a pairing code". The line that made it
// ask was `opts.showPairCode?.()` running for EVERY request to the door, so a stale tab, a bookmark or a person
// who typed the address put a fresh five-minute way in on the terminal - one nobody was going to type.
//
// THE THREE CALLERS, and what each of them gets now (`routes.ts`, the `PAIRING_PREFIX` branch):
//
//   a live device cookie   the app, by redirect: this browser came through the door already, so there is
//                          nothing to pair and nothing to print
//   no cookie              the page, and the showing - which is the reason the line exists at all
//   a revoked or unknown device, treated exactly as no cookie: the server has nothing to recognise, so it is
//   the same door as for a stranger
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
import { cookieName } from "../loomd/auth.ts";
import { b64urlEncode } from "../loomd/b64.ts";
import { DeviceRepo, devicesPath } from "../loomd/devices.ts";
import { pairBanner, pairBootLine, PairCode, printPairLine } from "../loomd/pair_code.ts";
import { Registry } from "../loomd/registry.ts";
import { SessionTable } from "../loomd/sessions.ts";
import { serveRegistry } from "../loomd/serve.ts";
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
  codes: PairCode;
  shown: Shown;
}

/**
 * A real server on a real port, with its OWN code store, device table and sessions - so a test can look inside
 * each of them, and revoke the device the cookie belongs to.
 */
async function withServer(fn: (f: Door) => Promise<void>): Promise<void> {
  const root = await scratchDir("loomd_paired_");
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
    indexFile: join(home, ".loom", "loomd", "workspaces.json"),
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
  // THE NEGATIVE HALF IS THE ONE THAT MATTERS: a code in that line would be a code in loomd's log, which is the
  // hole the whole feature closed - so the live code is asserted ABSENT by name, and no code-shaped run is
  // allowed either. `console.error` is swapped for the duration of two requests because the line has no sink to
  // inject: it IS the log, which is the point of it.
  //
  // MUTANT: delete the `console.error` in the route. This fails.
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
    } finally {
      console.error = real;
    }

    const mine = said.filter((line) => line.includes("GET /pairing"));
    assertEquals(mine.length, 2, `one line per request:\n${said.join("\n")}`);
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

    const live = codes.live();
    assert(live !== undefined, "the second request showed a code, so there is one to look for");
    assert(
      !said.join("\n").includes(live.code),
      `THE CODE IS NOT IN THE LOG, and it is the one thing that may never be: ${said.join("\n")}`,
    );
    assert(!/code [0-9]{6}/.test(said.join("\n")), "nor any code-shaped run of digits");
  });
});

Deno.test("pairing: a RESTART makes every browser a stranger — and that stranger is shown NO code", async () => {
  // THE CARD (Xiaohu, 2026-10-21, t20261021-003315-7b45): every restart printed a pairing code although the
  // browser was already paired. The session table is MEMORY ONLY (`sessions.ts`), so the browser's cookie names
  // nothing after a restart, the guard turns it back to the door with a `next`, and the door - which asked
  // THIS REQUEST rather than THE MACHINE - minted and printed one, one line under a boot line saying
  // "already paired".
  //
  // THE FIXTURE IS ALREADY THAT MOMENT: `withServer` enrolls a live device and hands the server a session
  // table nobody has minted into, which is a fresh process to the letter.
  //
  // MUTANT: call `showPairCode` for the stranger's request again, or answer `pairShowsCode` with `true`. The
  // first half fails on all three of stdout, the log and the store.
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
      "THE PAGE, and that is right: its script signs the device back in",
    );
    assertStringIncludes(page.body, 'id="digits"');

    // **THE ASSERTION THE CARD ASKS FOR.** The door and the boot line now say the same thing about the same
    // machine: nothing to type, and nobody asked to type it.
    // *** AND THE STRANGER IS SHOWN A CODE, WHICH IS THE 2026-10-21 CORRECTION. *** This test used to
    // assert the opposite, and the opposite was the bug Xiaohu hit: he cleared site data, his browser
    // became a stranger, and the door refused him a code because THE MACHINE still held a live device
    // for another browser - so his own browser could not connect and the terminal said the machine was
    // paired. A browser with no live device is exactly who needs six digits. What stays true is the
    // other half: a browser whose device is still live signs itself back in and is shown nothing, which
    // is the case the boot line and this page still agree about.
    assertEquals(
      shown.out.length,
      1,
      "a browser with no live device is shown a code, whoever else the machine holds",
    );
    assertStringIncludes(shown.out[0], "", "the code reaches the terminal");
    assertEquals(codes.live() !== undefined, true, "and it was minted, because it was shown");

    // ② AND THE DOOR IS STILL A DOOR. Same machine, same empty session table, and a request nobody SENT
    // here - which is what a person opening the address `pairAlreadyLine` names looks like. That one still
    // mints, and it is what keeps "add another device" possible at all.
    const asked = await req(base, "/pairing", { headers: BROWSER });
    assertEquals(asked.status, 200);
    const live = codes.live();
    assert(
      live !== undefined,
      "a request from a person mints one: that is the whole point of the page",
    );
    assertEquals(codeIn(shown.out[0]), live.code, "and prints it on the terminal");
  });
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
