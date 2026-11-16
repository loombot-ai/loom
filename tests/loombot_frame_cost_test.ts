// WHAT A STATE FRAME COSTS, from both ends of one function: the projection behind it (card `a1e2`) and the
// bytes in front of it (card `f41b`).
//
// WHY THESE ARE TESTS AND NOT A BENCHMARK. The two claims are "a tick that finds nothing changed projects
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
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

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
 * in-memory transcript and was rebuilt on every tick.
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
      task: "",
      mode: "interactive",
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

/** One page's socket, and everything it was sent: the frames as they ARRIVED, text and bytes apart. */
async function openPage(
  base: string,
  id: string,
  opts: { watch?: boolean; inflate?: boolean } = {},
) {
  const sock = new WebSocket("ws://" + base + "/session/" + encodeURIComponent(id) + "/ws", {
    headers: RELAYED,
  });
  sock.binaryType = "arraybuffer";
  const at: { text: string[]; bytes: number; blobs: ArrayBuffer[] } = {
    text: [],
    bytes: 0,
    blobs: [],
  };
  const states: string[] = [];
  sock.onmessage = (ev) => {
    if (typeof ev.data === "string") {
      at.text.push(ev.data);
      if (Array.isArray(JSON.parse(ev.data).items)) states.push(ev.data);
      return;
    }
    at.bytes += ev.data.byteLength;
    at.blobs.push(ev.data);
  };
  await new Promise((resolve, reject) => {
    sock.onopen = resolve;
    sock.onerror = () => reject(new Error("the page's socket was refused"));
    setTimeout(() => reject(new Error("the page's socket never opened")), 8000);
  });
  if (opts.watch) {
    sock.send(JSON.stringify(opts.inflate ? { type: "watch", inflate: true } : { type: "watch" }));
  }
  return { sock, at, states };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The first STATE frame this socket was sent, or a failure that says what it saw instead. */
async function firstState(states: string[], ms = 3000): Promise<string> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (states.length > 0) return states[0];
    await sleep(20);
  }
  throw new Error("no state frame arrived within " + ms + "ms");
}

/** gzip, as the page's own decoder unwinds it (`client/conversation.js` `inflateFrame`). */
async function inflate(bytes: ArrayBuffer): Promise<string> {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return await new Response(stream).text();
}

Deno.test("frame cost: an idle page is projected ZERO times, where it used to be four times a second", async () => {
  await withLoombot(async (c) => {
    const page = await openPage(c.base, c.one);
    const frame = JSON.parse(await firstState(page.states));
    assertEquals(frame.items.length > 40, true, "a conversation worth projecting");
    // THE TICKS IT WOULD HAVE PROJECTED ON. Two seconds is eight of them, and the old loop did the whole
    // 60-message projection on every one.
    await sleep(300);
    const before = c.items();
    await sleep(2000);
    assertEquals(c.items() - before, 0, "nothing changed, so nothing was projected");
    page.sock.close();
  });
});

Deno.test("frame cost: the pages of ONE session share one projection per tick", async () => {
  await withLoombot(async (c) => {
    const a = await openPage(c.base, c.one);
    await firstState(a.states);
    const b = await openPage(c.base, c.one);
    await firstState(b.states);
    // A CHANGE, which is the only thing that may cost a projection: the transcript is what the frame is a
    // function of, so appending to it is exactly a reply landing.
    const transcript = c.reg.sessions.get(c.one)!.agent!.rollout.root!.transcript;
    const before = c.items();
    transcript.push({ role: "assistant", from: "agent", content: "a new line", at: Date.now() });
    await sleep(600);
    const spent = c.items() - before;
    assert(spent >= 1, "the change was projected");
    assert(spent <= 2, "and TWO pages on it cost one projection, not one each: " + spent);
    a.sock.close();
    b.sock.close();
  });
});

Deno.test("frame cost: a page that connects while the frame is held still gets it promptly", async () => {
  await withLoombot(async (c) => {
    // The first socket warms the held frame; the second is the LOAD and the SWITCH a person actually does.
    const first = await openPage(c.base, c.one);
    await firstState(first.states);
    // SEVERAL, because one measurement of a 250 ms tick can land anywhere in it: what must not happen is a
    // first frame waiting for a change, and the whole tick is the outer bound.
    for (let n = 0; n < 3; n++) {
      const started = performance.now();
      const page = await openPage(c.base, n % 2 === 0 ? c.one : c.two);
      const frame = JSON.parse(await firstState(page.states, 2000));
      const ms = performance.now() - started;
      assert(
        ms < 1000,
        "the first frame came on a tick, not on a change (" + Math.round(ms) + "ms)",
      );
      assert(frame.items.length > 40, "and it is the whole state, not a placeholder");
      page.sock.close();
      await sleep(120);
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
    const transcript = c.reg.sessions.get(c.one)!.agent!.rollout.root!.transcript;
    transcript.push({ role: "assistant", from: "agent", content: "a reply", at: Date.now() });
    await sleep(700);
    assertEquals(page.at.blobs.length, 0, "not one binary frame");
    const last = JSON.parse(page.states.at(-1)!) as { items: { blocks?: unknown[] }[] };
    assertEquals(
      JSON.stringify(last).includes("a reply"),
      true,
      "and the change arrived as JSON, as it always did",
    );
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
    await sleep(400);
    const textsBefore = plain.at.text.length;
    const bytesBefore = able.at.blobs.length;

    const transcript = c.reg.sessions.get(c.one)!.agent!.rollout.root!.transcript;
    transcript.push({
      role: "assistant",
      from: "agent",
      content: "the same words to both",
      at: Date.now(),
    });
    await sleep(900);

    // THE MESSAGE COUNT IS UNCHANGED AT ONE, and that is asserted rather than assumed: a state frame is one
    // wire frame (MAX_PAYLOAD_BYTES, relay/protocol.ts), so compression saves BYTES and no request at all.
    assertEquals(plain.at.text.length - textsBefore, 1, "one JSON frame");
    assertEquals(able.at.blobs.length - bytesBefore, 1, "one binary frame");
    const json = plain.at.text.at(-1)!;
    const gz = able.at.blobs.at(-1)!;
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
 * the frame is built and finished on a later microtask, so two changes inside that window are the one way a
 * capable page could be handed an OLDER state after a newer one. Checked by the END STATE rather than by
 * timing: whatever the two sockets saw in between, the capable one finishes where the plain one finishes.
 */
Deno.test("frame cost: two changes in quick succession leave the capable peer on the LAST state", async () => {
  await withLoombot(async (c) => {
    const plain = await openPage(c.base, c.one);
    await firstState(plain.states);
    const able = await openPage(c.base, c.one, { watch: true, inflate: true });
    await firstState(able.states);
    await sleep(400);
    const transcript = c.reg.sessions.get(c.one)!.agent!.rollout.root!.transcript;
    const said = plain.at.text.length;
    const bytes = able.at.blobs.length;
    transcript.push({ role: "assistant", from: "agent", content: "first", at: Date.now() });
    transcript.push({ role: "assistant", from: "agent", content: "second", at: Date.now() + 1 });
    await sleep(1200);
    assert(able.at.blobs.length > bytes, "the capable peer was sent the change");
    const last = await inflate(able.at.blobs.at(-1)!);
    assertEquals(
      last,
      plain.at.text.at(-1),
      "both sockets end on one state, and it is the last one",
    );
    assertEquals(last.includes("second"), true, "which is the newer of the two changes");
    assert(plain.at.text.length > said, "and the plain peer moved too");
    plain.sock.close();
    able.sock.close();
  });
});

removeScratchAtEnd();
