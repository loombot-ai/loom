/**
 * WHERE THE KEY LIVES, AND WHAT HAPPENS WHEN IT IS GONE.
 *
 * The brief asks what a phone does on a fresh browser, a wiped site, a private tab - and the answer has to be
 * a SCREEN, not an exception, so it is worth a test of its own rather than a line inside the page test. Two
 * halves: what the store answers when there is nothing to answer with (every one of no database, no store, no
 * record, a record from another version, a record with a key of the wrong width), and what the ONE LINE a
 * person pastes is allowed to be. The parse rules are strict on purpose: a key of the wrong length would dial,
 * offer a hello nobody can pin, and look connected while being useless.
 */
import { assertEquals, assertThrows } from "@std/assert";
import {
  decodeKey,
  forgetPairing,
  type KeyStoreFactory,
  PairingError,
  parsePairing,
  readPairing,
  relayKeyLine,
  savePairing,
} from "../relay/peer_key.ts";

const KEY = "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc";
const URL = "wss://relay.loombot.dev/d/0123456789abcdef0123456789abcdef/panel";

/** The store, as `loomd/device_session_js.ts` opens it: one database, one object store, one record. */
function store(
  record: unknown,
): { factory: KeyStoreFactory; held: () => unknown; written: unknown[] } {
  let held = record;
  const written: unknown[] = [];
  const request = (result: () => unknown) => {
    const req: Record<string, unknown> = {};
    queueMicrotask(() => {
      (req as { result: unknown }).result = result();
      (req.onsuccess as (() => void) | null)?.();
    });
    return req as never;
  };
  const objectStore = {
    get: () => request(() => held),
    put: (value: unknown) => {
      held = value;
      written.push(value);
      return request(() => undefined);
    },
    delete: () => {
      held = undefined;
      return request(() => undefined);
    },
  };
  const factory = {
    open: () => {
      const req: Record<string, unknown> = {};
      queueMicrotask(() => {
        req.result = {
          objectStoreNames: { contains: () => true },
          createObjectStore: () => undefined,
          transaction: () => ({ objectStore: () => objectStore }),
          close: () => {},
        };
        (req.onsuccess as (() => void) | null)?.();
      });
      return req as never;
    },
  };
  return { factory: factory as unknown as KeyStoreFactory, held: () => held, written };
}

Deno.test("key: the line a person pastes is the config's own line, and nothing else is accepted", () => {
  assertEquals(parsePairing('  {"url":"' + URL + '","deviceKey":"' + KEY + '"}  '), {
    url: URL,
    deviceKey: KEY,
  });
  // A KEY IN A URL IS THE THING THIS WHOLE FILE EXISTS TO PREVENT, so it is refused BY NAME.
  assertThrows(
    () => parsePairing(URL + "?key=" + KEY),
    PairingError,
    "never go",
  );
  assertThrows(() => parsePairing(""), PairingError, "paste the relay line");
  assertThrows(() => parsePairing("not json"), PairingError, "in braces");
  assertThrows(() => parsePairing("[]"), PairingError, "a JSON object");
  assertThrows(
    () => parsePairing('{"url":"http://x/","deviceKey":"' + KEY + '"}'),
    PairingError,
    "ws://",
  );
  assertThrows(() => parsePairing('{"url":"' + URL + '"}'), PairingError, "43 characters");
  assertThrows(() => parsePairing('{"url":"' + URL + '","deviceKey":"short"}'), PairingError, "43");
  // 32 bytes, and the same width `~/.loom/config.json` holds.
  assertEquals(decodeKey(KEY).length, 32);
  assertEquals(decodeKey(KEY)[0], 7);
  assertEquals(
    relayKeyLine({ url: URL, deviceKey: KEY }),
    '{"url":"' + URL + '","deviceKey":"' + KEY + '"}',
  );
});

Deno.test("key: a phone with no key anywhere gets null, not an exception", async () => {
  // No IndexedDB at all: a private window that refuses it.
  assertEquals(await readPairing(undefined), null);
  // An empty store.
  assertEquals(await readPairing(store(null).factory), null);
  // A record from some other version of this file.
  assertEquals(await readPairing(store({ pairing: "something else" }).factory), null);
  assertEquals(await readPairing(store("a string").factory), null);
  // A record whose key is the wrong width: it is refused rather than half-accepted.
  assertEquals(await readPairing(store({ url: URL, deviceKey: "short" }).factory), null);
  assertEquals(
    await readPairing(store({ url: "http://elsewhere/", deviceKey: KEY }).factory),
    null,
  );
});

Deno.test("key: a good record round-trips through the same store the pairing page uses", async () => {
  const s = store(null);
  await savePairing(s.factory, { url: URL, deviceKey: KEY });
  assertEquals(s.held(), { url: URL, deviceKey: KEY });
  assertEquals(await readPairing(s.factory), { url: URL, deviceKey: KEY });
  await forgetPairing(s.factory);
  assertEquals(
    await readPairing(s.factory),
    null,
    "forgetting it is the answer to handing the phone over",
  );
});

Deno.test("key: a store that refuses to open is a screen, not a thrown promise", async () => {
  const broken = {
    open: () => {
      const req: Record<string, unknown> = {};
      queueMicrotask(() => (req.onerror as (() => void) | null)?.());
      return req as never;
    },
  } as unknown as KeyStoreFactory;
  assertEquals(await readPairing(broken), null);
});

const LEASE_URL = "wss://relay.example/d/abc/panel";

/**
 * THE DEVICE LEASE TRAVELS IN THE SAME LINE AS THE KEY, and a machine with no subscription produces exactly
 * the line it always did - that difference is what a phone must be able to trust, so it is asserted rather
 * than assumed. A field that is not a lease this phone can read is refused BY NAME: keeping it would mean
 * offering something the relay will refuse and nobody can explain.
 */
Deno.test("key: the pairing line carries the device lease, and refuses a lease it cannot read", async () => {
  const { newLeaseKey, signLease } = await import("../relay/lease_issue.ts");
  const key = await newLeaseKey();
  const lease = await signLease(key.jwk, {
    account: "test",
    deviceId: "0ff668d0c0946256c4282fc6ca7af3cd",
    exp: Date.now() + 3_600_000,
  });
  const bare = JSON.stringify({ url: LEASE_URL, deviceKey: KEY });
  assertEquals(
    relayKeyLine({ url: LEASE_URL, deviceKey: KEY }),
    bare,
    "no lease, the OLD bytes, unchanged",
  );
  assertEquals(parsePairing(bare).lease, undefined);
  const withLease = relayKeyLine({ url: LEASE_URL, deviceKey: KEY, lease });
  assertEquals(parsePairing(withLease).lease, lease);
  assertEquals(parsePairing(withLease).deviceKey, KEY, "and the key is still carried");
  assertThrows(
    () => parsePairing(JSON.stringify({ url: LEASE_URL, deviceKey: KEY, lease: "nonsense" })),
    PairingError,
  );
});
