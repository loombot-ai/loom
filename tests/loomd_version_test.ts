// THE CONTRACT A CLIENT READS BEFORE IT TRUSTS ANYTHING: one route, one list of behaviour names.
//
// WHY IT NEEDS A TEST OF ITS OWN. `loomd/version.ts` carries the argument (names, not version numbers; behaviours,
// not URLs). What can only be measured here is the ACCESS: the remote client is served from the edge and may hold
// NO COOKIE AT ALL — a loomd too old to bind must still be readable, and the client reads this before it has any
// session. So the first case below asks as a STRANGER, which is the case `/instance` next door deliberately refuses
// (it 404s every non-loopback peer).
//
// WHAT THIS FILE CANNOT SEE, said out loud: it runs on 127.0.0.1, so every request here IS loopback — the
// non-loopback half of that contrast, and the tunnel half, are measured on a real phone against the relay in the
// deployment step that installs the route (docs/client-split-step2.md, 2d). A test that pretended otherwise would be
// asserting the address it dialled.
import { assert, assertEquals } from "@std/assert";
import { join } from "@std/path";
import type { AgentFlags } from "../loom/flags.ts";
import { Registry } from "../loomd/registry.ts";
import { parseLoomdArgv, serveRegistry, sessionOptionsFor } from "../loomd/serve.ts";
import { pageSlots, servedPage } from "../loomd/page_assets.ts";
import { CAPABILITIES, PROTOCOL } from "../loomd/version.ts";
import { AUTH } from "./authed.ts";

function loomdAgent(): AgentFlags {
  const parsed = parseLoomdArgv([]);
  if (parsed.kind !== "ok") throw new Error("this argv must parse");
  return parsed.args.agent;
}

async function withServer(body: (base: string) => Promise<void>): Promise<void> {
  const home = await Deno.makeTempDir({ prefix: "loomd-version-" });
  const reg = new Registry({
    home,
    indexFile: join(home, ".loom", "loomd", "sessions.json"),
    workdir: home,
    sessionOptions: sessionOptionsFor(loomdAgent(), { home }),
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
    // leave it with no way to say what it needs or to notice it is too new for the loomd it found.
    const res = await fetch("http://" + base + "/version", {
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
  // behaviour rather than a URL: `/devices/revoke` may be renamed or re-served and the power is the same.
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

Deno.test("slots: a STRANGER reads the two strings a sketch asks for", async () => {
  await withServer(async (base) => {
    // THE CALLER IS THE EDGE'S WORKER, which holds no cookie and never will — the same access as `/version`
    // beside it, and the same reason: the client is served from a host that has no session on this machine.
    const res = await fetch("http://" + base + "/slots");
    assertEquals(res.status, 200, "the edge cannot substitute a hole it cannot read");
    const slots = await res.json() as { workdir: string | null; account: string };
    // THE DIRECTORY IS THIS SERVER'S OWN, checked against the route that already answers it: `/instance`
    // (`{loomd, scope}`) is loopback-only and this test IS loopback, so it is a second, independent witness
    // of the same fact rather than a second copy of the first assertion.
    const instance = await (await fetch("http://" + base + "/instance")).json() as {
      scope: string;
    };
    assertEquals(slots.workdir, instance.scope);
    // THE ACCOUNT VALUE IS MARKUP, because it is what goes INTO the document: a sentence and the one control
    // that changes it. Asserting only that it is non-empty would pass on a placeholder, which is exactly the
    // failure this route exists to prevent.
    assert(slots.account.length > 0, "an empty account line is an unfilled hole");
    assert(
      slots.account.includes("</p>"),
      "the account line is the markup the document carries, not a prose summary",
    );
  });
});

Deno.test("slots: they are the SAME strings the document served here carries — one producer, two consumers", () => {
  // THE ASSERTION THAT MAKES DRIFT IMPOSSIBLE, and the reason this test is a unit test rather than a request:
  // `servedPage` substitutes these values into the document it sends, and the edge fetches them to substitute
  // into the same sketch on another host. If the two ever came from different code, the machine's panel and
  // the phone's panel would say different things — and only the phone's would be wrong, in front of someone
  // who cannot see the machine to compare.
  const view = { signedIn: true, deviceId: "a".repeat(32), relayOn: true };
  const slots = pageSlots({ workdir: "/tmp/a-workdir", account: view });
  const document = servedPage({
    kind: "home",
    workdir: "/tmp/a-workdir",
    rows: [],
    account: view,
    provider: { configured: false, entries: [] } as never,
    closeable: false,
  });
  assert(
    document.includes(slots.workdir!),
    "the document does not carry the directory the route answers",
  );
  assert(
    document.includes(slots.account),
    "the document does not carry the account line the route answers",
  );
  assert(!document.includes("\u0000"), "an unfilled hole reached the document");
});
