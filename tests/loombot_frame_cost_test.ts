// WHAT A STATE FRAME COSTS, from both ends of one function: the projection behind it (card `a1e2`) and the
// bytes in front of it (card `f41b`).
//
// WHY THESE ARE TESTS AND NOT A BENCHMARK. The two claims are "a push that finds nothing changed projects
// nothing" and "a peer that cannot inflate still gets JSON", and neither is visible in a diff: the first is a
// COUNT (of `registry.items` calls, which is the projection) and the second is a FORMAT on the wire. Both are
// asserted against a real loombot on a real port, with the numbers taken the way a page takes them: this file
// was written after a measurement rig had already shown the first version of the key was wrong — it dropped the
// frame that draws a message as QUEUED, because the queued bubble changes while the transcript does not — so
// these tests exist to keep that from coming back.
import { assert, assertEquals } from "@std/assert";
import { join } from "@std/path";
import { VIA_RELAY_HEADER } from "../loombot/auth.ts";
import { Registry } from "../loombot/registry.ts";
import { serveRegistry } from "../loombot/serve.ts";
import { appendSession } from "../loom/sessions.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { AUTH } from "./authed.ts";
import { scratchDir } from "./fixtures/scratch.ts";
import { until } from "./poll.ts";
import { STATE_KIND } from "../relay/protocol.ts";

const MARK = "frame-cost-mark";
const RELAYED: Record<string, string> = { [VIA_RELAY_HEADER]: MARK };

/** A conversation with a transcript worth projecting: 60 messages, alternating human and agent. */
function conversation(): Record<string, unknown>[] {
  return Array.from({ length: 60 }, (_, n) => ({
    role: n % 2 === 0 ? "user" : "assistant",
    from: n % 2 === 0 ? "human" : "agent",
    content: "message " + n + " — " + "a reply long enough that projecting it is work. ".repeat(6),
    at: 1_700_000_000_000 + n * 1000,
  }));
}

/**
 * A real loombot with two sessions on long conversations, both OPEN — which is the case the projection cost is
 * about: a closed session's projection is already memoised on its file, while an open one's is a function of an
 * in-memory transcript, rebuilt only when its key moves.
 *
 * `items` counts the projections, because that is the number the first card is made of.
 */
async function withLoombot(
  fn: (c: {
    base: string;
    reg: Registry;
    one: string;
    two: string;
    items: () => number;
  }) => Promise<void>,
): Promise<void> {
  const dir = await scratchDir("frame_cost_");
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
  let counted = 0;
  const projecting = reg.items.bind(reg);
  reg.items = (id: string) => {
    counted++;
    return projecting(id);
  };
  // ONE WORKDIR, so `name` is only what this file calls the session: its folder is under `home` like
  // every other session's, because a session IS a folder under the daemon's directory (2026-11-08).
  const make = async (_name: string) => {
    const made = reg.create();
    if (!made.ok) throw new Error(made.reason);
    const folder = join(home, ".loom", "sessions", made.sess.id);
    await Deno.mkdir(folder, { recursive: true });
    appendSession(join(folder, "conversation.jsonl"), conversation());
    await reg.open(made.sess.id);
    return made.sess.id;
  };
  const one = await make("one");
  const two = await make("two");
  const server = serveRegistry(reg, 0, {
    ...AUTH,
    scope: home,
    hostname: "127.0.0.1",
    home,
    relay: { isOn: () => true, start: () => Promise.resolve(), stop: () => {}, tunnelMark: MARK },
  });
  const base = "127.0.0.1:" + (server.addr as Deno.NetAddr).port;
  try {
    await fn({ base, reg, one, two, items: () => counted });
  } finally {
    await server.shutdown();
    await reg.closeAll();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}

/**
 * One page's socket, and everything it was sent: the frames as they ARRIVED, text and bytes apart. `snaps`:
 * state frames; a relayed socket hears one on open and one answering `watch`, so 2 means the watch took effect.
 */
async function openPage(
  base: string,
  id: string,
  opts: { watch?: boolean; inflate?: boolean } = {},
) {
  const sock = new WebSocket("ws://" + base + "/session/" + encodeURIComponent(id) + "/ws", {
    headers: RELAYED,
  });
  sock.binaryType = "arraybuffer";
  const at: { text: string[]; blobs: ArrayBuffer[]; snaps: number } = {
    text: [],
    blobs: [],
    snaps: 0,
  };
  const states: string[] = [];
  sock.onmessage = (ev) => {
    if (typeof ev.data === "string") {
      at.text.push(ev.data);
      const frame = JSON.parse(ev.data);
      if (Array.isArray(frame.items)) states.push(ev.data);
      if (frame.peer === STATE_KIND) at.snaps++;
      return;
    }
    at.blobs.push(ev.data);
  };
  await new Promise((resolve, reject) => {
    sock.onopen = resolve;
    sock.onerror = () => reject(new Error("the page's socket was refused"));
  });
  if (opts.watch) {
    sock.send(JSON.stringify(opts.inflate ? { type: "watch", inflate: true } : { type: "watch" }));
    await until("the answer to the page's watch", () => at.snaps >= 2, () => at.text.join("\n"));
  }
  return { sock, at, states };
}

/** The first STATE frame this socket was sent. */
async function firstState(states: string[]): Promise<string> {
  await until("a state frame", () => states.length > 0);
  return states[0];
}

/** gzip, as the page's own decoder unwinds it (`client/conversation.js` `inflateFrame`). */
async function inflate(bytes: ArrayBuffer): Promise<string> {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return await new Response(stream).text();
}

Deno.test("frame cost: a push that finds nothing changed projects ZERO times", async () => {
  await withLoombot(async (c) => {
    const page = await openPage(c.base, c.one);
    const frame = JSON.parse(await firstState(page.states));
    assertEquals(frame.items.length > 40, true, "a conversation worth projecting");
    // EIGHT PUSHES with nothing changed: a push is one microtask after `onChange`, so each has run by the
    // timer after it, and each finds the frame's key unmoved.
    const before = c.items();
    for (let n = 0; n < 8; n++) {
      c.reg.onChange();
      await new Promise((r) => setTimeout(r, 0));
    }
    assertEquals(c.items() - before, 0, "nothing changed, so nothing was projected");
    page.sock.close();
  });
});

Deno.test("frame cost: the pages of ONE session share one projection per push", async () => {
  await withLoombot(async (c) => {
    const a = await openPage(c.base, c.one);
    await firstState(a.states);
    const b = await openPage(c.base, c.one);
    await firstState(b.states);
    // A CHANGE, which is the only thing that may cost a projection: the transcript is what the frame is a
    // function of, so appending to it is exactly a reply landing.
    const root = c.reg.sessions.get(c.one)!.agent!.rollout.root!;
    const before = c.items();
    root.pushMessage({ role: "assistant", from: "agent", content: "a new line", at: Date.now() });
    // ONE PUSH SENDS TO BOTH PAGES, so once both have the line every projection that push made is counted.
    const has = (p: { states: string[] }) => p.states.at(-1)?.includes("a new line") === true;
    await until("both pages to be sent the change", () => has(a) && has(b));
    const spent = c.items() - before;
    assertEquals(spent, 1, "TWO pages on one change cost one projection, not one each");
    a.sock.close();
    b.sock.close();
  });
});

Deno.test("frame cost: a page that connects while the frame is held still gets it promptly", async () => {
  await withLoombot(async (c) => {
    // The first socket warms the held frame; the second is the LOAD and the SWITCH a person actually does.
    const first = await openPage(c.base, c.one);
    await firstState(first.states);
    // SEVERAL: what must not happen is a first frame waiting for a change; the socket's open pushes it.
    for (let n = 0; n < 3; n++) {
      const page = await openPage(c.base, n % 2 === 0 ? c.one : c.two);
      const frame = JSON.parse(await firstState(page.states));
      assert(frame.items.length > 40, "and it is the whole state, not a placeholder");
      page.sock.close();
    }
    first.sock.close();
  });
});

Deno.test("frame cost: a peer that never announced `inflate` receives JSON, exactly as before", async () => {
  await withLoombot(async (c) => {
    // NO `watch`, and no `inflate`: this is the deployed page, one generation behind. It must see the
    // vocabulary it always saw.
    const page = await openPage(c.base, c.one);
    await firstState(page.states);
    const root = c.reg.sessions.get(c.one)!.agent!.rollout.root!;
    root.pushMessage({ role: "assistant", from: "agent", content: "a reply", at: Date.now() });
    // The push that carries the change is the one that would have carried bytes, so once the change has
    // arrived the format of that push is settled.
    await until(
      "the change to arrive",
      () => page.states.at(-1)?.includes("a reply") === true || page.at.blobs.length > 0,
    );
    assertEquals(page.at.blobs.length, 0, "not one binary frame");
    page.sock.close();
  });
});

Deno.test("frame cost: a peer that can inflate gets ONE binary frame, smaller, saying the same state", async () => {
  await withLoombot(async (c) => {
    const plain = await openPage(c.base, c.one);
    await firstState(plain.states);
    // THE PAGE THAT CAN: it says so in the frame it already sends on every open.
    const able = await openPage(c.base, c.one, { watch: true, inflate: true });
    await firstState(able.states);
    const statesBefore = plain.states.length;
    const bytesBefore = able.at.blobs.length;

    const root = c.reg.sessions.get(c.one)!.agent!.rollout.root!;
    root.pushMessage({
      role: "assistant",
      from: "agent",
      content: "the same words to both",
      at: Date.now(),
    });
    await until(
      "both peers to be sent the change",
      () => plain.states.length > statesBefore && able.at.blobs.length > bytesBefore,
    );

    // THE MESSAGE COUNT IS UNCHANGED AT ONE, and that is asserted rather than assumed: a state frame is one
    // wire frame (MAX_PAYLOAD_BYTES, relay/protocol.ts), so compression saves BYTES and no request at all.
    assertEquals(plain.states.length - statesBefore, 1, "one JSON frame");
    assertEquals(able.at.blobs.length - bytesBefore, 1, "one binary frame");
    const json = plain.states.at(-1)!;
    const gz = able.at.blobs.at(-1)!;
    assert(json.includes("the same words to both"), "and it is the change");
    assert(
      gz.byteLength < json.length * 0.9,
      "smaller: " + gz.byteLength + " bytes, not " + json.length,
    );
    // AND THE SAME STATE, unwound the way the page unwinds it: the one claim that makes compressing a frame
    // safe is that it is a TRANSPORT and never a different frame.
    assertEquals(await inflate(gz), json, "the bytes say exactly what the JSON said");
    plain.sock.close();
    able.sock.close();
  });
});

/**
 * A FRAME THAT CHANGED WHILE ITS BYTES WERE BEING MADE IS NOT SENT LATE. The compressed form is started when
 * the frame is built and finished on a later microtask, so a second change inside that window is the one way a
 * capable page could be handed an OLDER state after a newer one. The first change is pushed (and its
 * compression started) before the second lands; the capable peer must get ONE frame, and it is the last state.
 */
Deno.test("frame cost: two changes in quick succession leave the capable peer on the LAST state", async () => {
  await withLoombot(async (c) => {
    const plain = await openPage(c.base, c.one);
    await firstState(plain.states);
    const able = await openPage(c.base, c.one, { watch: true, inflate: true });
    await firstState(able.states);
    const root = c.reg.sessions.get(c.one)!.agent!.rollout.root!;
    const bytes = able.at.blobs.length;
    root.pushMessage({ role: "assistant", from: "agent", content: "first", at: Date.now() });
    await Promise.resolve(); // the first change's push runs, and starts compressing "first"
    root.pushMessage({ role: "assistant", from: "agent", content: "second", at: Date.now() + 1 });
    await until(
      "both peers to be sent the second change",
      () => plain.states.at(-1)?.includes("second") === true && able.at.blobs.length > bytes,
    );
    assertEquals(able.at.blobs.length - bytes, 1, "one frame, the last");
    assertEquals(
      await inflate(able.at.blobs.at(-1)!),
      plain.states.at(-1),
      "both sockets end on one state, and it is the last one",
    );
    plain.sock.close();
    able.sock.close();
  });
});
