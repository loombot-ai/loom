// THE TWO HOMES MUST SPELL A RULE THE SAME WAY, AND THIS IS THE TEST THAT WOULD HAVE CAUGHT TONIGHT
// (card t20261107-235135-2747).
//
// THE OWNER'S QUESTION started it: `platform.relay.js` cannot import `platform.js`, because the build
// substitutes that specifier with the relay file itself (`tools/client_build.ts` `PLATFORM_SEAM`) and the
// stub's no-ops are bytes the RELAY build must not carry. The question underneath that one was right: with no
// way to share, the same rule gets WRITTEN TWICE - and a fix reaches one copy, the other keeps the old shape.
// Two rules were found spelled twice (2026-11-08), each verbatim, once in each file:
//
//   1. `if (typeof id !== "string" || id === "") return ""` - `sessionAddress`'s refusal of an id that is not
//      one, whose miss is a page NAVIGATING to an address for nothing - `/a/undefined` on the machine and
//      `/s/undefined` at the edge then, `/session/undefined` on both now (card t20261024-034422-d92f,
//      and 17 of them in one day of the relay's traffic).
//   2. `const scheme = location.protocol === "https:" ? "wss://" : "ws://"` - the conversation socket's
//      address, whose miss is a socket the browser refuses to open as mixed content, on a page that then says
//      only "disconnected".
//
// BOTH NOW LIVE IN `client/platform.shared.js`, WHICH NEITHER PLATFORM FILE OWNS, and this file holds the claim
// that they are the SAME rule on both sides. It is the only kind of test that can: every behavioural test in
// this tree runs ONE home, so a rule re-spelled in the other is green everywhere else.
//
// WHY ONE HALF IS DRIVEN AND THE OTHER IS READ. The LOCAL home's socket can be driven: its
// `openConversationSocket` is a browser `WebSocket` over an address, so a fake one records the address. The
// RELAY home's is `tunnelWebSocket`'s client (`relay/peer_ws.ts`), built with a request/fetch/cookie/random
// that its constructor is handed; nothing in it is a browser `WebSocket`, so its half of the socket rule is
// judged from the SOURCE - which is also what makes the mutant red.
import { assert, assertEquals } from "@std/assert";

// THE PARTS OF EACH MODULE THIS FILE ASKS FOR, named rather than `any`: a test that can call anything it likes
// cannot tell a missing export from a renamed one, which is the mistake the seam's own test exists for.
interface Stub {
  sessionAddress: (id: unknown) => string;
  openConversationSocket: (path: string) => unknown;
}
interface Relay {
  sessionAddress: (id: unknown) => string;
}
interface Shared {
  sessionSegment: (id: unknown) => string;
  socketUrl: (path: string) => string;
}
interface Homes {
  stub: Stub;
  relay: Relay;
  shared: Shared;
}

/**
 * BOTH PLATFORM MODULES, AND THE ONE MODULE THEY SHARE.
 *
 * THE BUILD'S OWN DEFINES GO ON `globalThis` FIRST AND THE IMPORTS ARE DYNAMIC: a static import is hoisted
 * above them, and these two modules read the defines as they LOAD (the idiom `tests/session_address_test.ts`
 * and `tests/client_redial_test.ts` already use). `platform.js` cannot be loaded without them at all -
 * `client/AGENT.md` says so, and it is why the seam's own test reads the source instead.
 */
async function homes(): Promise<Homes> {
  const g = globalThis as unknown as Record<string, unknown>;
  // `tools/page_build.ts` `defines()` - the four names the LOCAL build declares.
  g.LOOM_DEV_ONLY = true;
  g.LOOM_DEVICE_PREFIX = "loom.device.";
  g.LOOM_DOOR = "/pairing";
  g.LOOM_CAPS_DEVICES = false;
  // AND THE RELAY BUILD'S ONE STRING, which its document carries rather than its bundle.
  g.LOOM_ACCOUNT_ORIGIN = "https://account.test";
  Object.defineProperty(globalThis, "location", {
    value: {
      protocol: "https:",
      host: "relay.test",
      origin: "https://relay.test",
      // The relay's own home is the device's document; a page that names one is the case with a device in it.
      pathname: "/server/0123456789abcdef0123456789abcdef/session/20261002T033536",
    },
    configurable: true,
  });
  const store = () => ({ getItem: () => null, setItem: () => {}, removeItem: () => {} });
  Object.defineProperty(globalThis, "localStorage", { value: store(), configurable: true });
  Object.defineProperty(globalThis, "sessionStorage", { value: store(), configurable: true });
  const stub = await import("../client/platform.js") as unknown as Stub;
  const relay = await import("../client/platform.relay.js") as unknown as Relay;
  const shared = await import("../client/platform.shared.js") as unknown as Shared;
  return { stub, relay, shared };
}

/** The address's LAST segment: the part a home builds out of a session id, whatever mount it puts in front. */
function segmentOf(address: string): string {
  if (address === "") return "";
  return address.slice(address.lastIndexOf("/") + 1);
}

/** A file's CODE with its comments removed: a rule is judged on what RUNS, never on what is explained. */
async function codeOf(url: URL): Promise<string> {
  const source = await Deno.readTextFile(url);
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^[ \t]*\/\/.*$/gm, "");
}

const PLATFORM = new URL("../client/platform.js", import.meta.url);
const RELAY = new URL("../client/platform.relay.js", import.meta.url);
const SHARED = new URL("../client/platform.shared.js", import.meta.url);

// ─────────────────────────────── SHARED RULE ①: A SESSION ID ───────────────────────────────

Deno.test("client: both homes refuse an id that is not a session, through the one spelling", async () => {
  const { stub, relay, shared } = await homes();
  // THE IDS A PATH AND A MACHINE'S ANSWER CAN CARRY, including the four that minted `/session/undefined`.
  const ids = [undefined, null, "", 7, {}, "20261002T033536", "a b/c"];
  for (const id of ids) {
    const here = stub.sessionAddress(id) as string;
    const there = relay.sessionAddress(id) as string;
    // ① THE TWO HOMES AGREE - on whether there IS an address, and on the segment when there is one. The
    // prefixes are the homes' own (`/session/<seg>` at the machine, `/server/<id>/session/<seg>` at the edge), which is
    // exactly what must differ; the segment is what must not.
    assertEquals(
      segmentOf(here),
      segmentOf(there),
      "the two homes spell " + JSON.stringify(id) + " differently: " + here + " vs " + there,
    );
    // ② AND NEITHER RE-GUESSES IT: the segment is the shared function's own answer, which is the claim that a
    // fix in one file cannot leave the other behind.
    assertEquals(
      segmentOf(here),
      shared.sessionSegment(id),
      "the local home does not answer with `sessionSegment` for " + JSON.stringify(id),
    );
  }
});

// ─────────────────────────────── SHARED RULE ②: A SOCKET'S ADDRESS ───────────────────────────────

Deno.test("client: both homes open the conversation socket at the one spelling of its address", async () => {
  const { stub, shared } = await homes();
  // THE LOCAL HOME, DRIVEN: its socket is the browser's own `WebSocket` over an address, so a fake one can
  // record the address the page was handed. MUTANT: put the scheme and the host back into
  // `client/platform.js` `openConversationSocket` and this is the assertion that has to fail.
  const seen: string[] = [];
  const Fake = class {
    constructor(url: string) {
      seen.push(String(url));
    }
  };
  const g = globalThis as unknown as Record<string, unknown>;
  const before = g.WebSocket;
  g.WebSocket = Fake;
  try {
    stub.openConversationSocket("/session/20261002T033536/ws");
  } finally {
    g.WebSocket = before;
  }
  // ① THE ADDRESS IS THE SHARED FUNCTION'S, INCLUDING THE SCHEME - the document is https:, so wss:.
  assertEquals(
    seen[0],
    shared.socketUrl("/session/20261002T033536/ws"),
    "the local home does not open its socket at `socketUrl(path)`",
  );
  assert(
    seen[0].startsWith("wss://"),
    "a ws:// socket from an https:// page is mixed content: " + seen[0],
  );
  // AND IT FOLLOWS THE PAGE RATHER THAN A CONSTANT: the same rule on an http:// document answers ws://.
  const heldLocation = Object.getOwnPropertyDescriptor(globalThis, "location");
  Object.defineProperty(globalThis, "location", {
    value: {
      protocol: "http:",
      host: "machine.test",
      origin: "http://machine.test",
      pathname: "/session/x",
    },
    configurable: true,
  });
  try {
    assertEquals(shared.socketUrl("/x"), "ws://machine.test/x");
  } finally {
    if (heldLocation) Object.defineProperty(globalThis, "location", heldLocation);
  }
  // ② THE RELAY HOME, JUDGED FROM ITS SOURCE (this file's header says why it cannot be driven): its socket is
  // built with the SAME function, over the MACHINE's path for the page's own.
  const relayCode = await codeOf(RELAY);
  assert(
    relayCode.includes("new Carried(socketUrl(machinePath(path)))"),
    "the relay home no longer builds its socket through `socketUrl`",
  );
});

// ─────────────────────────────── WHAT MAKES A SECOND COPY RED ───────────────────────────────

Deno.test("client: neither platform file spells a shared rule itself, and both import the one module", async () => {
  // THE MUTANT THIS EXISTS FOR, in one sentence: paste either rule back into EITHER platform file - a fix
  // applied locally, which is exactly what happened twice - and a count below stops being zero.
  const rules = [
    { what: "the session-id guard", spelling: /typeof id !== "string"/ },
    { what: "the socket's scheme", spelling: /location\.protocol === "https:"/ },
  ];
  const theHomes: [string, URL][] = [
    ["client/platform.js", PLATFORM],
    ["client/platform.relay.js", RELAY],
  ];
  for (const [home, url] of theHomes) {
    const code = await codeOf(url);
    for (const rule of rules) {
      assertEquals(
        (code.match(rule.spelling) ?? []).length,
        0,
        home + " spells " + rule.what + " itself: it belongs in client/platform.shared.js",
      );
    }
    // AND IT MUST ASK THE SHARED MODULE FOR IT, which is the half a deletion alone would not catch.
    assert(
      code.includes('from "./platform.shared.js"'),
      home + " does not import ./platform.shared.js",
    );
  }
  // AND THE SHARED MODULE IS THE ONE PLACE: each rule is spelled once there, and NEITHER HOME IS IMPORTED -
  // which is the cycle the seam exists to avoid (that import would be the relay file asking for itself).
  const sharedCode = await codeOf(SHARED);
  for (const rule of rules) {
    assertEquals(
      (sharedCode.match(rule.spelling) ?? []).length,
      1,
      "the rule is not spelled in client/platform.shared.js",
    );
  }
  for (const other of ["./platform.js", "./platform.relay.js"]) {
    assertEquals(
      sharedCode.includes(other),
      false,
      "client/platform.shared.js imports " + other +
        ", which is the cycle the seam exists to avoid",
    );
  }
});

Deno.test("client: the build still substitutes ONLY the platform file, never the shared one", async () => {
  // THE ALIAS, AS THE BUILD DECLARES IT. If `./platform.shared.js` were ever added to this map the two homes
  // would stop sharing anything; if the map's one entry moved, the relay build would get the stub. Both are
  // silent at run time, and both are one line.
  const build = await Deno.readTextFile(new URL("../tools/client_build.ts", import.meta.url));
  const seam = build.match(/const PLATFORM_SEAM[^{]*\{([\s\S]*?)\}/);
  assert(seam, "tools/client_build.ts no longer declares PLATFORM_SEAM");
  const entries = (seam[1].match(/"[^"]+"\s*:/g) ?? []).map((e) =>
    e.replace(/[\s:]/g, "").replace(/"/g, "")
  );
  assertEquals(
    entries,
    ["./platform.js"],
    "the seam substitutes something other than ./platform.js",
  );
  assert(
    build.includes('"./platform.relay.js"'),
    "the seam no longer answers ./platform.js with ./platform.relay.js",
  );
});
