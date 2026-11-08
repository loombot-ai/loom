// THE RELAY DOOR'S STAMP, AND THE ONE READING OF IT - the two halves of the fact that tells loombot which
// door a request came in by (`relay/door.ts` `TunnelStamp`, `loombot/auth.ts` `viaRelay`).
//
// IT IS A TEST AND NOT A COMMENT because both halves are silent when they break: a door that stopped
// stamping would make every phone unpaired again (which looks exactly like the bug this change fixes), and a
// comparison that accepted anything would make every LOCAL process a phone. Measured 2026-10-13 with the
// real pipeline in `~/.loom/library/phone-page-render-rig` as well.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { VIA_RELAY_HEADER, viaRelay } from "../loombot/auth.ts";
import { loopbackDoor } from "../relay/door.ts";
import { Registry } from "../loombot/registry.ts";
import { serveRegistry } from "../loombot/serve.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { join } from "@std/path";
import { AUTH } from "./authed.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const MARK = "boot-secret";

Deno.test("door: every request it carries is stamped, and a header of that name from the wire is dropped", async () => {
  const seen: Record<string, string>[] = [];
  const server = Deno.serve({ port: 0, hostname: "127.0.0.1" }, (req) => {
    seen.push(Object.fromEntries(req.headers));
    return new Response("ok");
  });
  const port = (server.addr as Deno.NetAddr).port;
  try {
    const withStamp = loopbackDoor(port, { stamp: { name: VIA_RELAY_HEADER, value: MARK } });
    const answer = await withStamp({
      head: {
        method: "GET",
        target: "/",
        // A PEER'S OWN ATTEMPT, and the point of the strip: `stamped` must not let it stand.
        headers: { host: "127.0.0.1:" + port, "x-loom-via-relay": "from-the-wire" },
      },
      body: new Uint8Array(0),
    });
    assertEquals(answer.head.status, 200);
    assertEquals(seen.length, 1, "the request reached loombot's own door");
    assertEquals(seen[0][VIA_RELAY_HEADER], MARK, "the door's value wins over what arrived");
    // AND WITHOUT A STAMP THE HEAD GOES AS IT WAS: the door is not the thing that refuses, and the guard
    // must see the wire's own value so that it can fail to match it.
    const bare = loopbackDoor(port);
    await bare({
      head: {
        method: "GET",
        target: "/",
        headers: { host: "127.0.0.1:" + port, "x-loom-via-relay": "from-the-wire" },
      },
      body: new Uint8Array(0),
    });
    assertEquals(seen[1][VIA_RELAY_HEADER], "from-the-wire");
  } finally {
    await server.shutdown();
  }
});

Deno.test("auth: viaRelay matches only the process's own value, and an empty mark matches nothing", () => {
  const ask = (value?: string) =>
    new Request("http://127.0.0.1/", {
      headers: value === undefined ? {} : { [VIA_RELAY_HEADER]: value },
    });
  assert(viaRelay(ask(MARK), MARK), "the door's own value is the fact");
  assert(!viaRelay(ask(MARK), "another"), "a guess is not");
  assert(!viaRelay(ask("from-the-wire"), MARK), "a value off the wire is not");
  assert(!viaRelay(ask(), MARK), "and a request with no mark at all is not");
  assert(!viaRelay(ask(MARK), ""), "no relay means no way in");
  assert(!viaRelay(ask(MARK), undefined), "and an absent mark is not a wildcard");
});

/**
 * THE WHOLE CHAIN, AGAINST A REAL LOOMBOT: the door's stamp is what makes the guard answer, and the SAME
 * request with no door is still the pairing page.
 *
 * The two halves above are the door and the comparison; this is the decision they are FOR, and it is the one
 * sentence the change exists to make true (`routes.ts`: `check` first, then the mark). The server is a real
 * one on a real port, the door is the module `serve.ts` itself hands to the link (`loopbackDoor` with the
 * stamp), and the control is the same request carried by a door with NO stamp - which is every request this
 * machine has ever received from a browser sitting at it.
 */
Deno.test("guard: the door's stamp is the panel, and the same request off the door is the pairing page", async () => {
  const root = await scratchDir("relay_mark_guard_");
  const home = join(root, "home");
  await Deno.mkdir(home, { recursive: true });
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
    ...AUTH,
    scope: home,
    hostname: "127.0.0.1",
    home,
    // THE MACHINE IS RELAYED, and the mark is this process's own: exactly what `serve.ts` mints and hands to
    // both the link and the routes.
    relay: { isOn: () => true, start: () => Promise.resolve(), stop: () => {}, tunnelMark: MARK },
  });
  const port = (server.addr as Deno.NetAddr).port;
  try {
    // A BROWSER THAT HAS PAIRED WITH NOTHING, asking for the panel: no cookie, no session, nothing.
    const head = {
      method: "GET",
      target: "/",
      headers: { host: "127.0.0.1:" + port, accept: "text/html" },
    };
    const carried = await loopbackDoor(port, { stamp: { name: VIA_RELAY_HEADER, value: MARK } })({
      head,
      body: new Uint8Array(0),
    });
    assertEquals(carried.head.status, 200, "a relayed request IS the panel");
    // AND THE SAME REQUEST WITH NO DOOR IS THE OLD ANSWER, untouched: the pairing page and its code box.
    const refused = await loopbackDoor(port)({ head, body: new Uint8Array(0) });
    assertEquals(refused.head.status, 303, "a local browser is still sent to the door");
    assertStringIncludes(refused.head.headers["location"] ?? "", "/pairing", "which is /pairing");
  } finally {
    await server.shutdown();
    await reg.closeAll();
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
