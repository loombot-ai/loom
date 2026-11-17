/**
 * WHERE THE RELAY ADDRESS LIVES, and why it lives there.
 *
 * The relay address is a FILE and not a flag: the trigger is that an account knows this machine, so the fact
 * belongs beside the WORKDIR it describes (2026-10-18, card t20261018-201256-0912) - `<scope>/.loom/relay.json`
 * - not in the machine-wide config and not on a command line somebody has to remember. These tests pin what
 * that makes true: a complete section round-trips through the workdir's file, a half-written one is refused by
 * the field it is missing rather than honoured, and a workdir with no section dials nothing - UNCONDITIONALLY,
 * with no fallback to the machine file.
 *
 * **AND WHAT A WORKDIR THAT HAS NONE CAN DO ABOUT IT** (2026-10-19). Nothing on the DIAL path ever makes a
 * section - a workdir that never bound still relays nothing - while the two paths a PERSON takes (the
 * panel's Bind POST and `loom account login`) call `loombot/account.ts` `relaySectionFor`, which mints exactly
 * one when the workdir has none. A key cannot be typed: it is 32 random bytes and the id is derived from it.
 */
import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import { join } from "@std/path";
import {
  ConfigError,
  parseConfig,
  readConfig,
  readRelaySection,
  relayPathOf,
  writeConfig,
  writeRelaySection,
} from "../loom/providers/config.ts";
import { b64urlDecode, b64urlEncode } from "../loombot/b64.ts";
import { DEFAULT_RELAY_ORIGIN, relayOrigin, relaySectionFor } from "../loombot/account.ts";
import { relayConfigOf } from "../loombot/relay.ts";
import { deviceIdOfKey } from "../relay/admission.ts";
import { deviceIdInUrl, idMismatch, relayUrlFor, storedDeviceId } from "../relay/device_url.ts";
import { SEAM } from "../relay/seam.generated.ts";
import { withEnvWindow } from "./fixtures/env_window.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const KEY = b64urlEncode(new Uint8Array(32).fill(7));
const URL = "wss://relay.loombot.dev/device";
/**
 * THE PORT THIS RIG MINTS ITS IDENTITY FOR. Since 2026-11-10 a section's URL names `H(key, port)`, so the
 * number is part of what the file has to be read back against - and this rig's own server would serve on
 * it. It is not `DEFAULT_PORT`: a rig that used the default would be green only while nothing is special
 * about 7777, and the whole point of the card is that nothing is.
 */
const PORT = 7788;

async function withHome<T>(body: (home: string) => Promise<T> | T): Promise<T> {
  const home = await scratchDir("loom-relay-config-");
  try {
    return await body(home);
  } finally {
    await Deno.remove(home, { recursive: true }).catch(() => {});
  }
}

Deno.test("relay: a workdir's address and key round-trip through its own relay file", async () => {
  await withHome(async (home) => {
    const scope = await scratchDir("loom-relay-scope-");
    try {
      const path = relayPathOf(scope);
      writeRelaySection(path, { url: URL, deviceKey: KEY });
      assertEquals(readRelaySection(path), { url: URL, deviceKey: KEY });
      assertEquals(relayConfigOf({ scope }), { url: URL, deviceKey: KEY });
      // THE MACHINE FILE IS NOT A SOURCE ANY MORE: a section there is read by nothing - not even when the
      // workdir has no file of its own (the next test pins that half).
      writeConfig({ providers: {}, relay: { url: URL, deviceKey: KEY } }, { home });
      assertEquals(
        readConfig({ home }).relay,
        { url: URL, deviceKey: KEY },
        "the machine file still parses - it is simply not read for a relay",
      );
      assertEquals(
        relayConfigOf({ scope }),
        { url: URL, deviceKey: KEY },
        "the workdir file still wins",
      );
    } finally {
      await Deno.remove(scope, { recursive: true }).catch(() => {});
    }
  });
});

Deno.test("relay: a half-written section is refused by the field it is missing", () => {
  const parse = (relay: unknown) =>
    parseConfig(JSON.stringify({ providers: {}, relay }), "config.json");
  // A machine that names a relay but no key would dial, hand over a hello no phone could pin, and look up.
  assertThrows(() => parse({ url: URL }), ConfigError);
  assertThrows(() => parse({ deviceKey: KEY }), ConfigError);
  assertThrows(() => parse({ url: "https://relay.example/", deviceKey: KEY }), ConfigError);
  assertThrows(() => parse({ url: URL, deviceKey: KEY.slice(0, 42) }), ConfigError);
  assertThrows(() => parse({ url: URL, deviceKey: KEY, account: "someone" }), ConfigError);
  assertThrows(() => parse("wss://relay.example/"), ConfigError);
  const why = assertThrows(() => parse({ url: URL, deviceKey: KEY.slice(0, 42) }), ConfigError);
  assert(why.message.includes("deviceKey"), why.message);
});

Deno.test("relay: a workdir that is not registered with one has no relay to dial", async () => {
  await withHome(async (home) => {
    const scope = await scratchDir("loom-relay-bare-");
    try {
      // No file at all is the ordinary state of a workdir nobody has registered.
      assertEquals(relayConfigOf({ scope }), null);
      writeConfig({ providers: {} }, { home });
      assertEquals(relayConfigOf({ scope }), null);
      // AND THE MACHINE FILE CANNOT STAND IN FOR IT: this is the rule with no exception clause.
      writeConfig({ providers: {}, relay: { url: URL, deviceKey: KEY } }, { home });
      assertEquals(relayConfigOf({ scope }), null, "a machine section is not a workdir's");
    } finally {
      await Deno.remove(scope, { recursive: true }).catch(() => {});
    }
  });
});

/**
 * THE `lease` SLOT IS NOT A FIELD OF THIS SECTION ANY MORE (2026-11-04). It was the machine's one
 * entitlement slot; `loombot/account.ts` `readLease` stopped falling back to it on 2026-10-18, and the parser
 * went on ACCEPTING it - a field a person could paste a lease into and believe. It is refused now as an
 * unknown field, BY NAME, with the two fields the section does take. Absence is still the normal state: a
 * machine with no subscription relays nothing and says nothing.
 */
Deno.test("relay: a `lease` in the section is REFUSED by name, and the section is url + deviceKey", () => {
  const parse = (extra: Record<string, unknown>) =>
    parseConfig(
      JSON.stringify({ providers: {}, relay: { url: URL, deviceKey: KEY, ...extra } }),
      "config.json",
    );
  assertThrows(
    () => parse({ lease: "loom-lease.v1." + "A".repeat(8) + "." + "B".repeat(8) }),
    ConfigError,
    "unknown field - relay takes url and deviceKey",
  );
  assertEquals(
    parse({}).relay,
    { url: URL, deviceKey: KEY },
    "the two fields it does take, unchanged",
  );
});

/**
 * **THE SECTION WRITTEN FROM NOTHING**, which is the state the bug was reported from (2026-10-19): a
 * workdir that had never bound, so there was no `<scope>/.loom/relay.json` at all - and the only sentence
 * loombot had for it told the person to add a 43-character secret that only the machine can make. This test
 * begins with no file, mints through the ONE function the panel's Bind and `loom account login` both call,
 * and pins what ends up on disk: the 43 characters, at 0600, with an address whose path names the id the
 * key derives - the form BOTH ends read (`relay/device_url.ts`).
 */
Deno.test("relay: a workdir with no file at all is given one, and its address names the id its key makes", async () => {
  await withHome(async (home) => {
    const scope = await scratchDir("loom-relay-mint-");
    try {
      const path = relayPathOf(scope);
      // FROM NOTHING: no file, and the reader says so rather than guessing one.
      await assertRejects(() => Deno.stat(path), Deno.errors.NotFound);
      assertEquals(relayConfigOf({ scope }), null);

      const minted = await relaySectionFor({ scope, port: PORT });
      assert(
        /^[A-Za-z0-9_-]{43}$/.test(minted.deviceKey),
        "the key is base64url of 32 bytes, which is 43 characters: " +
          JSON.stringify(minted.deviceKey),
      );
      const id = await deviceIdOfKey(b64urlDecode(minted.deviceKey), PORT);
      assertEquals(
        minted.url,
        DEFAULT_RELAY_ORIGIN + "/server/" + id + "/device",
        "the deployment's own relay, with the id this key makes in the path",
      );

      // **ON DISK**, read back from the bytes rather than from what the function returned.
      const written = JSON.parse(Deno.readTextFileSync(path)) as { url: string; deviceKey: string };
      assertEquals(written.deviceKey, minted.deviceKey);
      assertEquals(written.url, minted.url);
      assertEquals(deviceIdInUrl(written.url), id, "the path form both ends read");
      assertEquals(readRelaySection(path), minted, "and the reader accepts what the writer wrote");
      assertEquals(
        await idMismatch(written.url, b64urlDecode(written.deviceKey), PORT),
        null,
        "and the check the dialer makes before any socket exists passes on it",
      );
      const mode = (await Deno.stat(path)).mode ?? 0;
      assertEquals(
        mode & 0o777,
        0o600,
        "the file is private: it holds the secret admission is built from",
      );

      // A SECOND ASK IS THE SAME MACHINE: an identity is minted once, not once per press.
      assertEquals(await relaySectionFor({ scope, port: PORT }), minted, "no second key");
      // AND A MACHINE FILE CANNOT STAND IN FOR IT: that is not this workdir's section, and it never was.
      writeConfig({ providers: {}, relay: { url: URL, deviceKey: KEY } }, { home });
      assertEquals(await relaySectionFor({ scope, port: PORT }), minted);
    } finally {
      await Deno.remove(scope, { recursive: true }).catch(() => {});
    }
  });
});

/**
 * **ABSENT AND MALFORMED STAY DIFFERENT, THROUGH THE NEW PATH TOO.** A workdir with no file is MINTED one; a
 * file that will not parse is refused in the reader's own words and left BYTE FOR BYTE as it was. Replacing
 * it would silently discard a key that may already be registered to an account, and the two failures reading
 * as one is the specific thing the card says must not happen.
 */
Deno.test("relay: a file that will not parse is refused, and is NOT replaced by a mint", async () => {
  const scope = await scratchDir("loom-relay-junk-");
  try {
    const path = relayPathOf(scope);
    await Deno.mkdir(join(scope, ".loom"), { recursive: true });
    // NOT JSON AT ALL.
    const junk = "{ this was somebody's edit";
    await Deno.writeTextFile(path, junk);
    await assertRejects(() => relaySectionFor({ scope, port: PORT }), ConfigError, "is not JSON");
    assertEquals(await Deno.readTextFile(path), junk, "the file is left exactly as it was");
    // AND A KEY OF THE WRONG SHAPE GETS THE SAME TREATMENT: the reader names the field, and the remedy is
    // the one a person needs (delete it - a workdir with no section is given one as it binds).
    const short = JSON.stringify({ url: URL, deviceKey: KEY.slice(0, 42) }, null, 2) + "\n";
    await Deno.writeTextFile(path, short);
    const why = await assertRejects(() => relaySectionFor({ scope, port: PORT }), ConfigError);
    assert(why.message.includes("deviceKey"), why.message);
    assert(why.message.includes("delete it"), "and it says what to do: " + why.message);
    assertEquals(await Deno.readTextFile(path), short);
  } finally {
    await Deno.remove(scope, { recursive: true }).catch(() => {});
  }
});

/**
 * **WHICH RELAY A WORKDIR IS POINTED AT IS THE ENVIRONMENT**, the same shape as `ACCOUNT_ORIGIN`
 * (`loombot/account.ts` holds both addresses side by side, and both readers trim a trailing slash). The window
 * is `withEnvWindow` because `deno test --parallel` runs every FILE of a run in ONE process with ONE
 * environment, so a bare `Deno.env.set` here is a value a sibling reads (tests/env_isolation_test.ts).
 */
Deno.test("relay: the address a workdir mints is RELAY_ORIGIN's, with this deployment's as the default", async () => {
  await withEnvWindow(["RELAY_ORIGIN"], async () => {
    Deno.env.delete("RELAY_ORIGIN");
    assertEquals(relayOrigin(), DEFAULT_RELAY_ORIGIN, "no variable: the deployed relay");
    Deno.env.set("RELAY_ORIGIN", "ws://127.0.0.1:8787/");
    assertEquals(
      relayOrigin(),
      "ws://127.0.0.1:8787",
      "a trailing slash is trimmed, as ACCOUNT_ORIGIN's is",
    );
    const scope = await scratchDir("loom-relay-origin-");
    try {
      const minted = await relaySectionFor({ scope, port: PORT });
      assert(minted.url.startsWith("ws://127.0.0.1:8787/server/"), minted.url);
    } finally {
      await Deno.remove(scope, { recursive: true }).catch(() => {});
    }
    // AND A BASE THAT IS NOT A RELAY ENDPOINT FAILS IN THE PRESS THAT CAUSED IT - the composed section is
    // checked by the reader's own rules BEFORE it is written, so a typo here cannot leave a file on disk
    // that throws on the next read and takes the panel with it.
    Deno.env.set("RELAY_ORIGIN", "https://relay.example.com");
    const other = await scratchDir("loom-relay-bad-origin-");
    try {
      await assertRejects(
        () => relaySectionFor({ scope: other, port: PORT }),
        ConfigError,
        "ws://",
      );
      await assertRejects(() => Deno.stat(relayPathOf(other)), Deno.errors.NotFound);
    } finally {
      await Deno.remove(other, { recursive: true }).catch(() => {});
    }
  });
});

/**
 * A TEST'S OWN COPY OF THE SEAM, FOR A TEST'S OWN WINDOW.
 *
 * `deno test --parallel` gives every test FILE its own ISOLATE (deno.json), so a module's exports are this
 * file's alone - which is exactly what `Deno.env` is not (`tests/fixtures/env_window.ts` argues that at
 * length and needs a file-system lock for it). So the mount can be changed here, synchronously, with no lock:
 * no sibling isolate can see it, and the `finally` puts it back for the tests after this one in this file.
 */
async function withServerMount<T>(mount: string, body: () => Promise<T> | T): Promise<T> {
  const seam = SEAM as unknown as { SERVER_MOUNT: string };
  const was = seam.SERVER_MOUNT;
  seam.SERVER_MOUNT = mount;
  try {
    return await body();
  } finally {
    seam.SERVER_MOUNT = was;
  }
}

/**
 * **A CREDENTIAL OUTLIVES THE SEAM, SO THE ADDRESS IN IT IS DERIVED AND NOT OBEYED** (2026-11-11).
 *
 * MEASURED: a machine's `<scope>/.loom/relay.json` held `url = wss://relay.loombot.ai/d/<id>/device` after the
 * mount was renamed to `/server/`. The file was valid, the daemon was up and healthy, and every Connect on the
 * owner's phone answered "that server is not connected to the relay" - because the dial went to a path the
 * deployment 404s, and a WebSocket that is 404ed reports nothing but close code 1006. The repair was a person
 * editing the file. This is the SECOND time a stored derived value stranded the machine (the first was a
 * credential naming another device id), so what is pinned here is the SHAPE: the file keeps the origin and the
 * id, and the path comes from the seam at read time.
 *
 * THE FILE WRITTEN HERE IS THE ONE THE LEAD REPAIRED BY HAND, byte for byte: a right id under an old mount.
 */
Deno.test("relay: a credential written under an old mount is repaired, and the dial uses the derived url", async () => {
  const scope = await scratchDir("loom-relay-oldmount-");
  try {
    const path = relayPathOf(scope);
    const id = await deviceIdOfKey(b64urlDecode(KEY), PORT);
    const stale = JSON.stringify(
      { url: "wss://relay.loombot.dev/d/" + id + "/device", deviceKey: KEY },
      null,
      2,
    ) + "\n";
    await Deno.mkdir(join(scope, ".loom"), { recursive: true });
    await Deno.writeTextFile(path, stale);
    // WHAT IS WRONG WITH IT IS INVISIBLE TO THE READER THAT ASSUMES TODAY'S MOUNT: `deviceIdInUrl` sees no
    // device at all in a `/d/<id>/device` path, which is why the old repair (`named === id`) handed the file
    // back unchanged and the machine kept dialling a 404.
    assertEquals(
      deviceIdInUrl("wss://relay.loombot.dev/d/" + id + "/device"),
      null,
      "today's mount is the only one it can read",
    );
    assertEquals(
      storedDeviceId("wss://relay.loombot.dev/d/" + id + "/device"),
      id,
      "and the id is in that path all the same",
    );

    const derived = "wss://relay.loombot.dev/server/" + id + "/device";
    const dial = relayConfigOf({ scope });
    assertEquals(
      dial?.url,
      derived,
      "the url the dial uses is the one the seam derives, not the one on file",
    );
    assertEquals(
      dial?.deviceKey,
      KEY,
      "and the key is untouched: it may already be registered to an account",
    );
    // THE FILE NOW SAYS IT, so a later reader - the next boot, a person with an editor - reads the truth
    // rather than the stale path, and the repair is not repeated for ever.
    assertEquals(
      await Deno.readTextFile(path),
      JSON.stringify({ url: derived, deviceKey: KEY }, null, 2) + "\n",
      "rewritten once, with the corrected url",
    );
    assertEquals(readRelaySection(path)?.url, derived);
    // AND THE CHECK THE DIALER MAKES BEFORE ANY SOCKET EXISTS PASSES ON IT: the address it opens is the one
    // the relay serves.
    assertEquals(await idMismatch(derived, b64urlDecode(KEY), PORT), null);
    // ONCE: a second read finds nothing to repair, and leaves the bytes exactly as they are.
    const bytes = await Deno.readTextFile(path);
    assertEquals(relayConfigOf({ scope })?.url, derived);
    assertEquals(await Deno.readTextFile(path), bytes, "a repair does not oscillate");
    // AND THE PRESS THAT EXISTS TO UNSTRAND A MACHINE REPAIRS THE SAME HALF, through the one derivation the
    // mint uses: a person whose link is down presses Bind, and must not be told "you are already bound".
    await Deno.writeTextFile(path, stale);
    assertEquals((await relaySectionFor({ scope, port: PORT })).url, derived);
    assertEquals(readRelaySection(path)?.url, derived, "and the file says so afterwards");
  } finally {
    await Deno.remove(scope, { recursive: true }).catch(() => {});
  }
});

/**
 * **THE PROPERTY, NOT THE STRING**: a rename of the mount cannot strand a machine.
 *
 * The test above pins what is right TODAY. This one pins why it will still be right after the next rename:
 * the address is built out of `SEAM.SERVER_MOUNT` and `SEAM.DEVICE_PATH` at READ time, so moving the seam
 * moves the address, and a credential written under the old spelling is repaired onto the new one. Nothing
 * here asserts which mount is current - the mount is CHANGED, and what is asserted is that the dial follows.
 *
 * The window is `withServerMount` above: this isolate's copy of the module, put back in a `finally`.
 */
Deno.test("relay: a renamed mount cannot strand a machine - the dial's address follows the seam", async () => {
  const scope = await scratchDir("loom-relay-rename-");
  const was = SEAM.SERVER_MOUNT;
  try {
    const path = relayPathOf(scope);
    const id = await deviceIdOfKey(b64urlDecode(KEY), PORT);
    await withServerMount("/srv/", async () => {
      // THE CREDENTIAL WAS WRITTEN UNDER THE MOUNT THAT HAS JUST MOVED, and nothing rewrites it by hand.
      await Deno.mkdir(join(scope, ".loom"), { recursive: true });
      await Deno.writeTextFile(
        path,
        JSON.stringify(
          { url: "wss://relay.loombot.dev" + was + id + "/device", deviceKey: KEY },
          null,
          2,
        ) +
          "\n",
      );
      const moved = "wss://relay.loombot.dev/srv/" + id + "/device";
      assertEquals(
        relayConfigOf({ scope })?.url,
        moved,
        "a rename moves the address the dial uses, and the machine connects",
      );
      assertEquals(readRelaySection(path)?.url, moved, "and the file follows the seam");
      // IT IS THE SEAM'S OWN ARITHMETIC AND NOT A MATCH AGAINST ONE KNOWN STRING: composed the way the code
      // says it composes it, and read back under the mount that is now current.
      assertEquals(relayUrlFor("wss://relay.loombot.dev", id), moved);
      assertEquals(storedDeviceId(moved), id);
      // AND NO OSCILLATION IN THE OTHER DIRECTION EITHER: a file already wearing the current mount is
      // handed back untouched, whatever that mount is.
      assertEquals(relayConfigOf({ scope })?.url, moved, "a second read changes nothing");
    });
    assertEquals(
      SEAM.SERVER_MOUNT,
      was,
      "the window is closed: the seam is this file's, and it is put back",
    );
    // AND THE ORDINARY WORLD IS UNCHANGED: with the seam as it ships, the same credential still derives.
    assertEquals(relayConfigOf({ scope })?.url, "wss://relay.loombot.dev" + was + id + "/device");
  } finally {
    await Deno.remove(scope, { recursive: true }).catch(() => {});
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
