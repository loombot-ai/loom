/**
 * WHERE THE RELAY ADDRESS LIVES, and why it lives there.
 *
 * The relay address is a FILE and not a flag: the trigger is that an account knows this machine, so the fact
 * belongs beside the WORKDIR it describes (2026-10-18, card t20261018-201256-0912) - `<scope>/.loom/relay.json`
 * - not in the machine-wide config and not on a command line somebody has to remember. These tests pin what
 * that makes true: a complete section round-trips through the workdir's file, a half-written one is refused by
 * the field it is missing rather than honoured, and a workdir with no section dials nothing - UNCONDITIONALLY,
 * with no fallback to the machine file.
 */
import { assert, assertEquals, assertThrows } from "@std/assert";
import {
  ConfigError,
  parseConfig,
  readConfig,
  readRelaySection,
  relayPathOf,
  writeConfig,
  writeRelaySection,
} from "../loom/providers/config.ts";
import { b64urlEncode } from "../loomd/b64.ts";
import { relayConfigOf } from "../loomd/relay.ts";

const KEY = b64urlEncode(new Uint8Array(32).fill(7));
const URL = "wss://relay.loombot.dev/device";

async function withHome<T>(body: (home: string) => Promise<T> | T): Promise<T> {
  const home = await Deno.makeTempDir({ prefix: "loom-relay-config-" });
  try {
    return await body(home);
  } finally {
    await Deno.remove(home, { recursive: true }).catch(() => {});
  }
}

Deno.test("relay: a workdir's address and key round-trip through its own relay file", async () => {
  await withHome(async (home) => {
    const scope = await Deno.makeTempDir({ prefix: "loom-relay-scope-" });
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
    const scope = await Deno.makeTempDir({ prefix: "loom-relay-bare-" });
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
 * ABSENT AND JUNK ARE DIFFERENT FAILURES, and it matters which one is the config's business. A field of the
 * wrong TYPE is a mistake in the file and is refused where the file is read. A string that is not a lease -
 * stale, or issued to another machine - is carried, and the dialer treats it as absent (`usableLease`), so a
 * lapsed subscription reads as "relays nothing, with a line in the log" rather than as a config that will
 * not parse.
 */
Deno.test("relay: the lease in the section round-trips, and a machine with none is the same object", () => {
  const lease = "loom-lease.v1." + "A".repeat(8) + "." + "B".repeat(8);
  const section = (extra: Record<string, unknown>) =>
    parseConfig(
      JSON.stringify({ providers: {}, relay: { url: URL, deviceKey: KEY, ...extra } }),
      "config.json",
    );
  assertEquals(section({ lease }).relay, { url: URL, deviceKey: KEY, lease });
  assertEquals(section({ lease: "was a lease once" }).relay?.lease, "was a lease once");
  assertThrows(() => section({ lease: 42 }), ConfigError, "relay.lease");
  assertEquals(
    section({}).relay,
    { url: URL, deviceKey: KEY },
    "no lease: the same object as before",
  );
});
