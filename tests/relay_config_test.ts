/**
 * WHERE THE RELAY ADDRESS LIVES, and why it lives there.
 *
 * The relay address is a CONFIG VALUE and not a flag: the trigger is that an account knows this machine, so
 * the fact belongs in the machine config beside the model, not on a command line somebody has to remember.
 * These tests pin the three things that makes true - a complete section round-trips, a half-written one is
 * refused by the field it is missing rather than honoured, and a machine with no section dials nothing.
 */
import { assert, assertEquals, assertThrows } from "@std/assert";
import {
  ConfigError,
  configPath,
  parseConfig,
  readConfig,
  writeConfig,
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

Deno.test("relay: a registered machine's address and key round-trip through the machine config", async () => {
  await withHome((home) => {
    const path = writeConfig({ providers: {}, relay: { url: URL, deviceKey: KEY } }, { home });
    assertEquals(path, configPath(home));
    const read = readConfig({ home });
    assertEquals(read.relay, { url: URL, deviceKey: KEY });
    assertEquals(relayConfigOf({ home }), { url: URL, deviceKey: KEY });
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

Deno.test("relay: a machine that is not registered with one has no relay to dial", async () => {
  await withHome((home) => {
    // No file at all is the ordinary state of a machine nobody has registered.
    assertEquals(relayConfigOf({ home }), null);
    writeConfig({ providers: {} }, { home });
    assertEquals(relayConfigOf({ home }), null);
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
