// THE DEVICE TABLE, tested where it can actually fail: the FILE.
//
// What these pin, and why each one is not optional (loom-hq/docs/remote-access.md section 7.8, item 6):
//
//  * the mode is 0600 in a 0700 directory, INCLUDING after a rewrite. A rename keeps the mode of the
//    file it replaced, so a table written once as 0644 would stay world-readable forever;
//  * the TEXT holds only public material. A device credential is a keypair and the private half never
//    leaves the device, so a table containing a usable secret would mean the design was not built;
//  * a MISSING file is an empty table, and a CORRUPT one refuses every device. Those two must not be
//    the same state: the second is what an interrupted write looks like.

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  addDevice,
  byPub,
  DeviceRepo,
  type DevicesFile,
  devicesPath,
  findDevice,
  isLive,
  labelFromUserAgent,
  loadDevices,
  parseDevices,
  revokeAllDevices,
  revokeDevice,
  saveDevices,
  TOUCH_MS,
  touchDevice,
  validPub,
} from "../loombot/devices.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const AT = 1790000000000;
/** The shape a page produces from generateKey plus exportKey("spki"), base64url. Not a real key. */
const PUB = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE" +
  "aGVsbG8gd29ybGQgdGhpcyBpcyBub3QgYSByZWFsIGtleSBidXQgaXQgaXMgbG9uZyBlbm91Z2g";
const PUB2 = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE" +
  "YW5vdGhlciBmYWtlIGtleSBqdXN0IGFzIGxvbmcgYXMgdGhlIGZpcnN0IG9uZSB3YXM";

async function withFile(fn: (path: string, dir: string) => void | Promise<void>): Promise<void> {
  const dir = await scratchDir("loom-devices-");
  try {
    await Deno.mkdir(dir + "/.loom", { recursive: true, mode: 0o700 });
    await fn(dir + "/.loom/devices.json", dir);
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}

/** A fixture, and the one place the test file asserts instead of the module: adding must succeed. */
function mustAdd(
  file: DevicesFile,
  opts: { label: string; pub: string; at: number; id?: string },
): DevicesFile {
  const res = addDevice(file, opts);
  if (!res.ok) throw new Error("fixture: " + res.why);
  return res.file;
}

function one(pub = PUB, at = AT): DevicesFile {
  return mustAdd({ version: 1, devices: [] }, { label: "iPhone", pub, at, id: "aaaa1111" });
}

Deno.test("devices: 0600 in a 0700 directory, and a REWRITE does not lose the mode", async () => {
  await withFile(async (path, dir) => {
    await saveDevices(path, one());
    assertEquals((await Deno.stat(path)).mode! & 0o777, 0o600, "the file is 0600");
    assertEquals(
      (await Deno.stat(dir + "/.loom")).mode! & 0o777,
      0o700,
      "and its directory is 0700",
    );
    // Rewrite ONTO the existing path: a rename keeps the mode of the file it replaced, which is why
    // saveDevices chmods after the rename.
    await saveDevices(path, one(PUB2));
    assertEquals((await Deno.stat(path)).mode! & 0o777, 0o600, "still 0600 after a rewrite");
    assertEquals(
      await Deno.stat(path + ".tmp").catch(() => null),
      null,
      "no temp file left behind",
    );
  });
});

Deno.test("devices: the text holds the PUBLIC key and nothing a thief could use", async () => {
  await withFile(async (path) => {
    await saveDevices(path, one());
    const text = await Deno.readTextFile(path);
    assertStringIncludes(text, PUB, "the public key is stored verbatim");
    const row = JSON.parse(text).devices[0];
    assertEquals(
      Object.keys(row).sort(),
      ["createdAt", "id", "label", "lastSeenAt", "pub", "revokedAt"],
      "a row has exactly these fields: no place for a secret, and none for a session",
    );
    assertEquals(validPub(row.pub), true, "and what is stored passes validPub itself");
    assertEquals(text.includes("priv"), false, "no private material, by name or by accident");
  });
});

Deno.test("devices: a MISSING file is an empty table; a CORRUPT one refuses every device", async () => {
  await withFile(async (path) => {
    const absent = await loadDevices(path);
    assertEquals(absent.ok, true, "a machine that has never paired anything is not an error");
    if (absent.ok) {
      assertEquals(absent.existed, false);
      assertEquals(absent.file.devices.length, 0);
    }
    const bads = [
      "",
      "not json at all",
      "[1,2,3]",
      "{}",
      '{"version":2,"devices":[]}',
      '{"version":1,"devices":"nope"}',
    ];
    for (const bad of bads) {
      await Deno.writeTextFile(path, bad);
      const res = await loadDevices(path);
      assertEquals(res.ok, false, "refuses: " + JSON.stringify(bad));
      if (!res.ok) assert(res.why.length > 0, "and it says why");
    }
  });
});

Deno.test("devices: ONE unreadable row refuses the whole table (a half-read device is not revoked)", async () => {
  await withFile(async (path) => {
    const good = one();
    const withBad = {
      version: 1,
      devices: [...good.devices, {
        id: "bbbb2222",
        label: "phone",
        createdAt: AT,
        lastSeenAt: AT,
        revokedAt: null,
      }],
    };
    await Deno.writeTextFile(path, JSON.stringify(withBad));
    assertEquals(
      (await loadDevices(path)).ok,
      false,
      "a row with no usable public key is not skipped",
    );
    for (const pub of ["!!!not base64!!!", "AAAA", "short"]) {
      assertEquals(validPub(pub), false, "not a public key: " + pub);
      await Deno.writeTextFile(
        path,
        JSON.stringify({ ...withBad, devices: [{ ...withBad.devices[0], pub }] }),
      );
      assertEquals((await loadDevices(path)).ok, false, "refuses a row holding " + pub);
    }
  });
});

Deno.test("devices: revoke writes revokedAt, keeps the row, and survives a round trip", async () => {
  await withFile(async (path) => {
    const file = mustAdd(one(), { label: "iPad", pub: PUB2, at: AT, id: "bbbb2222" });
    const revoked = revokeDevice(file, "aaaa1111", AT + 5);
    assertEquals(revoked.revoked, true);
    assertEquals(
      isLive(findDevice(revoked.file, "aaaa1111")!, AT + 6),
      false,
      "dead the moment it is revoked",
    );
    assertEquals(
      isLive(findDevice(revoked.file, "bbbb2222")!, AT + 6),
      true,
      "the other one is untouched",
    );
    await saveDevices(path, revoked.file);
    const back = await loadDevices(path);
    assert(back.ok);
    if (back.ok) {
      assertEquals(
        back.file.devices.length,
        2,
        "the revoked row is still there: an audit needs it",
      );
      assertEquals(
        findDevice(back.file, "aaaa1111")!.revokedAt,
        AT + 5,
        "and the timestamp round-trips",
      );
    }
    assertEquals(
      revokeDevice(revoked.file, "aaaa1111", AT + 99).revoked,
      false,
      "revoking again does nothing",
    );
    assertEquals(
      revokeAllDevices(revoked.file, AT + 9).count,
      1,
      "revoke-all counts only the live ones",
    );
  });
});

Deno.test("devices: lastSeenAt and lastIp are written at most once a minute", async () => {
  await withFile(() => {
    const file = one();
    const first = touchDevice(file, "aaaa1111", AT + 1000, "100.64.0.9");
    assertEquals(first.changed, true, "the first sighting of an address is worth recording");
    assertEquals(
      findDevice(first.file, "aaaa1111")!.lastSeenAt,
      AT,
      "but inside the minute the timestamp holds still",
    );
    assertEquals(
      touchDevice(first.file, "aaaa1111", AT + 2000, "100.64.0.9").changed,
      false,
      "same address, same minute: nothing to write",
    );
    const moved = touchDevice(first.file, "aaaa1111", AT + 3000, "100.64.0.10");
    assertEquals(moved.changed, true, "a new address is worth recording");
    assertEquals(findDevice(moved.file, "aaaa1111")!.lastSeenAt, AT, "still inside the minute");
    assertEquals(
      findDevice(moved.file, "aaaa1111")!.lastIp,
      "100.64.0.10",
      "while the address moves",
    );
    const later = touchDevice(moved.file, "aaaa1111", AT + TOUCH_MS, "100.64.0.10");
    assertEquals(later.changed, true, "a minute later the timestamp is written again");
    assertEquals(findDevice(later.file, "aaaa1111")!.lastSeenAt, AT + TOUCH_MS);
    assertEquals(
      touchDevice(later.file, "nosuchid", AT + TOUCH_MS).changed,
      false,
      "an unknown id changes nothing",
    );
  });
});

Deno.test("devices: addDevice refuses anything that is not a public key, and the table does not move", () => {
  const file: DevicesFile = { version: 1, devices: [] };
  for (const pub of ["", "not base64!", "AAAA", "a".repeat(400), undefined, 42]) {
    const res = addDevice(file, { label: "x", pub, at: AT });
    assertEquals(res.ok, false, "refused: " + String(pub));
  }
  assertEquals(file.devices.length, 0, "nothing was added by a refusal");
  const two = addDevice(file, { label: "  ", pub: PUB, at: AT });
  assert(two.ok);
  assertEquals(
    two.device.label,
    "unnamed device",
    "an empty label gets one, rather than an empty row",
  );
  assertEquals(two.device.id.length, 8, "ids are 8 hex characters");
  assertEquals(byPub(two.file, PUB)!.id, two.device.id, "and the key finds its device");
  assertEquals(
    addDevice(two.file, { label: "again", pub: PUB2, at: AT, id: two.device.id }).ok,
    false,
    "the same id twice is refused, not silently overwritten",
  );
});

Deno.test("devices: an unreadable table is a REFUSAL, not an empty one", async () => {
  await withFile(async (path) => {
    await Deno.mkdir(path, { recursive: true });
    const res = await loadDevices(path);
    assertEquals(res.ok, false, "a directory where the table should be refuses every device");
    await Deno.remove(path, { recursive: true });
  });
});

Deno.test("devices: what is on disk parses back to the same table (it is a file, not a cache)", async () => {
  await withFile(async (path) => {
    await saveDevices(path, one());
    assertEquals(parseDevices(await Deno.readTextFile(path))?.devices.length, 1);
    assertEquals(devicesPath("/Users/someone"), "/Users/someone/.loom/devices.json");
    assertEquals(
      devicesPath("/Users/someone/"),
      "/Users/someone/.loom/devices.json",
      "a trailing slash is fine",
    );
  });
});

Deno.test("devices: labels come from the User-Agent, and never pretend to be precise", () => {
  assertEquals(
    labelFromUserAgent(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1",
    ),
    "iPhone \u00b7 Safari",
  );
  assertEquals(
    labelFromUserAgent("Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/120 Mobile"),
    "Android \u00b7 Chrome",
  );
  assertEquals(
    labelFromUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Firefox/121.0"),
    "Mac \u00b7 Firefox",
  );
  assertEquals(labelFromUserAgent(null), "device", "no User-Agent is still a device");
  assertEquals(
    labelFromUserAgent("curl/8.4.0"),
    "device",
    "and a client that is not a browser says so honestly",
  );
});

// A REVOCATION THAT COULD NOT BE WRITTEN IS NOT A REVOCATION (2026-10-10).
//
// `add` has had this rule from the start: it writes the file BEFORE the caller is allowed to treat the
// device as enrolled, so a table that will not take the write means no device and no session. Revoking is
// the same act in the other direction, and it needs the same rule for a sharper reason: a table that
// cannot record a revocation and says it succeeded is a phone that stops working NOW and comes back at the
// NEXT START, because the file a restart reads never heard about it. The copy in memory must not run ahead
// of the file, whatever the file is doing.
Deno.test("devices: a revocation the FILE would not take is not one - memory does not lead the file", async () => {
  await withFile(async (path) => {
    const repo = await DeviceRepo.open(path);
    const added = await repo.add({ label: "iPhone · Safari", pub: PUB, at: AT });
    if (!added.ok) throw new Error("fixture: " + added.why);
    const id = added.device.id;
    assertEquals(repo.live(id, AT + 1)?.id, id, "it is live to begin with");

    // THE WRITE IS BROKEN WITHOUT PERMISSIONS, so the failure is the same one for every user who runs this:
    // `saveDevices` writes `path + ".tmp"`, and a DIRECTORY is sitting where that file goes.
    await Deno.mkdir(path + ".tmp");

    assertEquals(
      await repo.revoke(id, AT + 5),
      false,
      "nothing was recorded, so nothing is claimed",
    );
    assertEquals(
      repo.live(id, AT + 6)?.id,
      id,
      "and the copy the guard reads does not pretend it was revoked",
    );
    assertEquals(await repo.revokeAll(AT + 7), 0, "revoke-all claims no row it could not write");
    assertEquals(repo.live(id, AT + 8)?.id, id, "still live, and still the same row");

    // AND THE FILE AGREES, which is the half that survives a restart - the reason any of this matters.
    await Deno.remove(path + ".tmp", { recursive: true });
    const back = await DeviceRepo.open(path);
    assertEquals(back.live(id, AT + 9)?.id, id, "a restart still finds the device paired");
  });
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
