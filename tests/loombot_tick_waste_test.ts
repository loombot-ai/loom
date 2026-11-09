// WHAT THE TICK STILL DID WHEN NOBODY WAS WATCHING (2026-11-09, card t20261109-144103-2ab2).
//
// Two wastes, both found by reading the daemon after a 100%-CPU measurement pointed at its tick:
//   1. `routes.ts frameFor` held every frame under a key EXCEPT the empty one - which is exactly a session
//      created and not yet spoken in, so that frame was rebuilt (`projectRich`) on every tick, four times a
//      second, for something that cannot change.
//   2. `stateTick` was called on the same 250 ms line as `pushClients`, and BEFORE that function's own
//      `clients.size === 0` guard - so with no browser attached every session was still observed, which reads
//      the notices file and scans the transcript.
//
// Both are COUNTS, so both are tests rather than benchmarks: `items` is the projection and `stalled` is the
// observation, and each is spied on a real `Registry` behind a real loombot on a real port.
import { assertEquals } from "@std/assert";
import { join } from "@std/path";
import { VIA_RELAY_HEADER } from "../loombot/auth.ts";
import { Registry } from "../loombot/registry.ts";
import { serveRegistry } from "../loombot/serve.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { AUTH } from "./authed.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const MARK = "tick-waste-mark";
const RELAYED: Record<string, string> = { [VIA_RELAY_HEADER]: MARK };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function withLoombot(
  fn: (c: {
    base: string;
    reg: Registry;
    empty: string;
    items: () => number;
    stalled: () => number;
  }) => Promise<void>,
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
      task: "",
      mode: "interactive",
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
  // A SESSION WITH NO CONVERSATION AT ALL: the empty key, which is the case the cache used to refuse.
  const made = reg.create();
  if (!made.ok) throw new Error(made.reason);
  const empty = made.sess.id;
  const server = serveRegistry(reg, 0, {
    ...AUTH,
    scope: home,
    hostname: "127.0.0.1",
    home,
    relay: { isOn: () => true, start: () => Promise.resolve(), stop: () => {}, tunnelMark: MARK },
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

Deno.test("tick waste: with no page attached, no session is observed", async () => {
  await withLoombot(async (c) => {
    const before = c.stalled();
    // FOUR SECONDS IS SIXTEEN TICKS, which is what the old code spent observing a machine nobody was watching.
    await sleep(4000);
    assertEquals(c.stalled() - before, 0, "no socket, so nothing to observe for");
  });
});

Deno.test("tick waste: a page on a session with no conversation is projected once, not four times a second", async () => {
  await withLoombot(async (c) => {
    const sock = new WebSocket("ws://" + c.base + "/a/" + encodeURIComponent(c.empty) + "/ws", {
      headers: RELAYED,
    });
    const text: string[] = [];
    sock.onmessage = (ev) => {
      if (typeof ev.data === "string") text.push(ev.data);
    };
    await new Promise((resolve, reject) => {
      sock.onopen = resolve;
      sock.onerror = () => reject(new Error("the page's socket was refused"));
      setTimeout(() => reject(new Error("the page's socket never opened")), 8000);
    });
    sock.send(JSON.stringify({ type: "watch" }));
    // ONE TICK TO DRAW IT, then three seconds of ticks that must find the same empty key.
    await sleep(400);
    const before = c.items();
    await sleep(3000);
    assertEquals(
      c.items() - before,
      0,
      "an empty conversation's frame cannot change, so the tick must not rebuild it",
    );
    sock.close();
  });
});

// THE SCRATCH DIRECTORIES THIS FILE MADE GO WHEN THE FILE IS DONE (`tests/scratch_registration_test.ts`).
removeScratchAtEnd();
