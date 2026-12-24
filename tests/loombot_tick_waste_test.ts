// WHAT A PUSH DOES WHEN NOBODY IS WATCHING, AND WHAT IT DOES NOT REBUILD.
//
//   1. `routes.ts frameFor` holds every frame under its key, the empty one included - a session created and not
//      yet spoken in cannot change, so its frame is never rebuilt.
//   2. `stateTick` observes the sessions only while someone reads its answer: a page, or the relay link.
//
// Both are COUNTS: `items` is the projection and `stalled` is the observation, each spied on a real `Registry`
// behind a real loombot on a real port. A push runs once per microtask turn in which something changed
// (`Registry.onChange`), so `changed()` below is one change and an awaited promise is the turn after it.
import { assertEquals } from "@std/assert";
import { join } from "@std/path";
import { VIA_RELAY_HEADER } from "../loombot/auth.ts";
import { Registry } from "../loombot/registry.ts";
import { serveRegistry } from "../loombot/serve.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { AUTH } from "./authed.ts";
import { scratchDir } from "./fixtures/scratch.ts";
import { until } from "./poll.ts";

const MARK = "tick-waste-mark";
const RELAYED: Record<string, string> = { [VIA_RELAY_HEADER]: MARK };
async function withLoombot(
  fn: (c: {
    base: string;
    reg: Registry;
    empty: string;
    items: () => number;
    stalled: () => number;
  }) => Promise<void>,
  opts: { relayOn?: boolean } = {},
): Promise<void> {
  const dir = await scratchDir("tick_waste_");
  const home = join(dir, "home");
  await Deno.mkdir(home, { recursive: true });
  const script = join(dir, "script.json");
  await Deno.writeTextFile(script, JSON.stringify([{ final: "ACK" }]));
  const reg = new Registry({
    home,
    workdir: home,
    sessionOptions: () => ({
      workdir: "",
      provider: "scripted:" + script,
      maxContext: DEFAULT_MAX_CONTEXT,
    }),
  });
  let projected = 0;
  const itemsOf = reg.items.bind(reg);
  reg.items = (id: string) => {
    projected++;
    return itemsOf(id);
  };
  let observed = 0;
  const stalledOf = reg.stalled.bind(reg);
  reg.stalled = (id: string) => {
    observed++;
    return stalledOf(id);
  };
  // A SESSION WITH NO CONVERSATION AT ALL: the empty key, which the cache must not refuse.
  const made = reg.create();
  if (!made.ok) throw new Error(made.reason);
  const empty = made.sess.id;
  const server = serveRegistry(reg, 0, {
    ...AUTH,
    scope: home,
    hostname: "127.0.0.1",
    home,
    relay: {
      isOn: () => opts.relayOn ?? true,
      start: () => Promise.resolve(),
      stop: () => {},
      tunnelMark: MARK,
    },
  });
  const base = "127.0.0.1:" + (server.addr as Deno.NetAddr).port;
  try {
    await fn({ base, reg, empty, items: () => projected, stalled: () => observed });
  } finally {
    await server.shutdown();
    await reg.closeAll();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}

/** One change, and the microtask turn its push runs in. */
async function changed(reg: Registry): Promise<void> {
  reg.onChange();
  await Promise.resolve();
}

Deno.test("tick waste: a machine with NO reader at all observes nothing", async () => {
  // NO PAGE AND NO RELAY: there is nobody to tell, so a change spends nothing on the states.
  await withLoombot(async (c) => {
    const before = c.stalled();
    await changed(c.reg);
    assertEquals(c.stalled() - before, 0, "no page and no relay, so nothing to observe for");
  }, { relayOn: false });
});

Deno.test("tick waste: the RELAY is a reader, so a machine with no page still observes a change", async () => {
  // THE OWNER'S BUG, as a test (2026-11-09): `every time I open a browser I get one push notification`. The
  // state frame is also what the relay reads to decide whether to notify, so skipping the observation while no
  // LOCAL page was open froze the states, and the first push after a page connected reported every moved
  // session as a transition - one notification each.
  await withLoombot(async (c) => {
    const before = c.stalled();
    await changed(c.reg);
    assertEquals(c.stalled() - before > 0, true, "the relay is watching, so a change is observed");
  }, { relayOn: true });
});

Deno.test("tick waste: a page on a session with no conversation is projected once, not once per push", async () => {
  await withLoombot(async (c) => {
    const sock = new WebSocket(
      "ws://" + c.base + "/session/" + encodeURIComponent(c.empty) + "/ws",
      {
        headers: RELAYED,
      },
    );
    const text: string[] = [];
    sock.onmessage = (ev) => {
      if (typeof ev.data === "string") text.push(ev.data);
    };
    await new Promise((resolve, reject) => {
      sock.onopen = resolve;
      sock.onerror = () => reject(new Error("the page's socket was refused"));
    });
    sock.send(JSON.stringify({ type: "watch" }));
    // DRAWN ONCE, then changes that must find the same empty key. A relayed socket hears a state word on open
    // and one answering `watch`, so the second means the watch has been read too.
    const said = (key: string) => text.filter((f) => key in JSON.parse(f)).length;
    await until(
      "the frame drawn and the watch answered",
      () => said("items") >= 1 && said("peer") >= 2,
    );
    const before = c.items();
    for (let i = 0; i < 5; i++) await changed(c.reg);
    assertEquals(
      c.items() - before,
      0,
      "an empty conversation's frame cannot change, so a push must not rebuild it",
    );
    sock.close();
  });
});
