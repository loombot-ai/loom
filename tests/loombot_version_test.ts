// THE CONTRACT A CLIENT READS BEFORE IT TRUSTS ANYTHING: one route, one list of behaviour names.
//
// WHY IT NEEDS A TEST OF ITS OWN. `loombot/version.ts` carries the argument (names, not version numbers; behaviours,
// not URLs). What can only be measured here is the ACCESS: the remote client is served from the edge and may hold
// NO COOKIE AT ALL — a loombot too old to bind must still be readable, and the client reads this before it has any
// session. So the first case below asks as a STRANGER, which is the case `/apis/instance` next door deliberately refuses
// (it 404s every non-loopback peer).
//
// WHAT THIS FILE CANNOT SEE, said out loud: it runs on 127.0.0.1, so every request here IS loopback — the
// non-loopback half of that contrast, and the tunnel half, are measured on a real phone against the relay in the
// deployment step that installs the route (docs/client-split-step2.md, 2d). A test that pretended otherwise would be
// asserting the address it dialled.
import { assert, assertEquals } from "@std/assert";
import { join } from "@std/path";
import type { AgentFlags } from "../loom/flags.ts";
import { Registry } from "../loombot/registry.ts";
import { parseLoombotArgv, serveRegistry, sessionOptionsFor } from "../loombot/serve.ts";
import { pageSlots, servedPage } from "../loombot/page_assets.ts";
import { CAPABILITIES, PROTOCOL } from "../loombot/version.ts";
import { AUTH } from "./authed.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

function loombotAgent(): AgentFlags {
  const parsed = parseLoombotArgv([]);
  if (parsed.kind !== "ok") throw new Error("this argv must parse");
  return parsed.args.agent;
}

async function withServer(body: (base: string) => Promise<void>): Promise<void> {
  const home = await scratchDir("loombot-version-");
  const reg = new Registry({
    home,
    indexFile: join(home, ".loom", "loombot", "sessions.json"),
    workdir: home,
    sessionOptions: sessionOptionsFor(loombotAgent(), { home }),
  });
  const server = serveRegistry(reg, 0, { ...AUTH, scope: home, home });
  try {
    await body("127.0.0.1:" + (server.addr as Deno.NetAddr).port);
  } finally {
    await server.shutdown();
    await reg.closeAll();
    await Deno.remove(home, { recursive: true }).catch(() => {});
  }
}

Deno.test("version: a STRANGER reads it — no cookie, because the client has none yet", async () => {
  await withServer(async (base) => {
    // NO COOKIE, NO PAIRING, NOTHING PRESENTED. This is the whole requirement: the client that needs this answer
    // is one served from the edge to a machine it has never talked to. A 401 or a redirect to /pairing would
    // leave it with no way to say what it needs or to notice it is too new for the loombot it found.
    const res = await fetch("http://" + base + "/apis/version", {
      headers: { accept: "application/json" },
    });
    assertEquals(res.status, 200, "a stranger must be able to read the contract");
    const body = await res.json() as { protocol: unknown; capabilities: unknown };
    assertEquals(body.protocol, PROTOCOL);
    assertEquals(body.capabilities, [...CAPABILITIES]);
  });
});

Deno.test("version: the names are BEHAVIOURS, and the list is the module's own — sorted and unique", () => {
  // A NAME IS A PROMISE A CLIENT CAN TEST FOR ("I need devices.list"), so it must be stable and it must be a
  // behaviour rather than a URL: `/apis/devices/revoke` may be renamed or re-served and the power is the same.
  assert(CAPABILITIES.length > 0, "a contract with no names refuses every client");
  const names = [...CAPABILITIES];
  assertEquals(
    names,
    [...names].sort(),
    "the order must be stable: two looms with equal powers must not differ",
  );
  assertEquals(new Set(names).size, names.length, "a duplicate name is a promise made twice");
  for (const n of names) {
    assert(/^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)+$/.test(n), "not a dotted behaviour name: " + n);
    assert(!n.includes("/"), "a capability names a BEHAVIOUR, not a route: " + n);
  }
});

Deno.test("slots: the strings loombot's own document carries are the ones pageSlots produces", () => {
  // THE ASSERTION THAT MAKES DRIFT IMPOSSIBLE, and the reason this test is a unit test rather than a request:
  // `servedPage` substitutes these values into the document it sends, and the edge fetches them to substitute
  // into the same sketch on another host. If the two ever came from different code, the machine's panel and
  // the phone's panel would say different things — and only the phone's would be wrong, in front of someone
  // who cannot see the machine to compare.
  const view = { signedIn: true, deviceId: "a".repeat(32), relayOn: true };
  const slots = pageSlots({ account: view });
  const document = servedPage({
    rows: [],
    account: view,
    provider: { configured: false, entries: [] } as never,
    closeable: false,
  });
  assert(
    document.includes(slots.account),
    "the document does not carry the account line the route answers with",
  );
  assert(
    document.includes(slots.account),
    "the document does not carry the account line the route answers",
  );
  assert(!document.includes("\u0000"), "an unfilled hole reached the document");
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
