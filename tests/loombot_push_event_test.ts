/**
 * ONE PUSH PER CHANGE (`loombot/routes.ts` `nudge`): no timer drives loombot's frames. Each source of change
 * causes the push once per microtask turn, however many times it fires in that turn, and a push with nothing new
 * sends nothing. Driven through a real loombot on a real port, with real sockets.
 */
import { assert, assertEquals } from "@std/assert";
import { join } from "@std/path";
import { VIA_RELAY_HEADER } from "../loombot/auth.ts";
import { Registry } from "../loombot/registry.ts";
import { serveRegistry } from "../loombot/serve.ts";
import { CLIENT_WS } from "../loombot/routes.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { AUTH } from "./authed.ts";
import { until } from "./poll.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const MARK = "push-event-mark";
const RELAYED: Record<string, string> = { [VIA_RELAY_HEADER]: MARK };
/** How long a test listens for a SECOND frame that must not come: an absence needs a window. */
const QUIET_MS = 300;
const quiet = () => new Promise((r) => setTimeout(r, QUIET_MS));

async function withLoombot(
  fn: (c: { base: string; reg: Registry; id: string }) => Promise<void>,
): Promise<void> {
  const dir = await scratchDir("push_event_");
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
  const made = reg.create();
  if (!made.ok) throw new Error(made.reason);
  await reg.open(made.sess.id);
  const server = serveRegistry(reg, 0, {
    ...AUTH,
    scope: home,
    hostname: "127.0.0.1",
    home,
    relay: { isOn: () => true, start: () => Promise.resolve(), stop: () => {}, tunnelMark: MARK },
  });
  const base = "127.0.0.1:" + (server.addr as Deno.NetAddr).port;
  try {
    await fn({ base, reg, id: made.sess.id });
  } finally {
    await server.shutdown();
    await reg.closeAll();
  }
}

/** A socket and every frame it is sent, from its constructor on. */
async function open(url: string): Promise<{ sock: WebSocket; frames: Record<string, unknown>[] }> {
  const sock = new WebSocket(url, { headers: RELAYED });
  const frames: Record<string, unknown>[] = [];
  sock.addEventListener("message", (e) => frames.push(JSON.parse(String(e.data))));
  await new Promise((resolve, reject) => {
    sock.onopen = resolve;
    sock.onerror = () => reject(new Error("refused: " + url));
  });
  return { sock, frames };
}

const states = (frames: Record<string, unknown>[]) => frames.filter((f) => Array.isArray(f.items));

Deno.test("push: three appends in one turn are ONE frame, and nothing more follows", async () => {
  await withLoombot(async ({ base, reg, id }) => {
    const page = await open("ws://" + base + "/session/" + encodeURIComponent(id) + "/ws");
    await until("the first frame", () => states(page.frames).length > 0, undefined, 5_000);
    await quiet();
    const before = states(page.frames).length;
    const root = reg.sessions.get(id)!.agent!.rollout.root!;
    for (const text of ["one", "two", "three"]) {
      root.pushMessage({ role: "assistant", from: "agent", content: text, at: Date.now() });
    }
    await until(
      "a frame for the change",
      () => states(page.frames).length > before,
      undefined,
      5_000,
    );
    await quiet();
    const added = states(page.frames).slice(before);
    // MUTANT: run the push inside \`nudge\` without the \`nudged\` latch — three frames.
    assertEquals(added.length, 1, "one frame for one turn of changes");
    assert(JSON.stringify(added[0]).includes("three"), "and it holds all three");
    page.sock.close();
  });
});

Deno.test("push: an emptied conversation is one frame", async () => {
  await withLoombot(async ({ base, reg, id }) => {
    const root = reg.sessions.get(id)!.agent!.rollout.root!;
    root.pushMessage({
      role: "assistant",
      from: "agent",
      content: "something to empty",
      at: Date.now(),
    });
    const page = await open("ws://" + base + "/session/" + encodeURIComponent(id) + "/ws");
    await until("the first frame", () => states(page.frames).length > 0, undefined, 5_000);
    await quiet();
    const before = states(page.frames).length;
    assert(
      reg.sessions.get(id)!.agent!.resetConversation(),
      "the conversation can be emptied at rest",
    );
    await until(
      "a frame for the reset",
      () => states(page.frames).length > before,
      undefined,
      5_000,
    );
    await quiet();
    assertEquals(states(page.frames).length - before, 1);
    page.sock.close();
  });
});

Deno.test("push: a rename is one rows frame on the panel's socket, and an idle machine sends nothing", async () => {
  await withLoombot(async ({ base, id }) => {
    const client = await open("ws://" + base + CLIENT_WS);
    await quiet();
    assertEquals(client.frames, [], "nothing changed, so nothing was sent");
    const res = await fetch("http://" + base + "/session/" + encodeURIComponent(id) + "/rename", {
      method: "POST",
      headers: { ...RELAYED, "content-type": "application/json" },
      body: JSON.stringify({ name: "a new name" }),
    });
    await res.body?.cancel();
    assertEquals(res.status, 200);
    await until("the rows frame", () => client.frames.length > 0, undefined, 5_000);
    await quiet();
    const rows = client.frames.filter((f) => f.event === "sessions");
    assertEquals(rows.length, 1, JSON.stringify(client.frames));
    assert(JSON.stringify(rows[0]).includes("a new name"), "carrying the renamed row");
    client.sock.close();
  });
});

/** A rows frame that carries `id` as running. */
const startedIn = (f: Record<string, unknown>, id: string) =>
  Array.isArray(f.rows) &&
  (f.rows as Record<string, unknown>[]).some((r) => r.id === id && r.running === true);

Deno.test("push: a start's push brings every client socket the row and its place in the list", async () => {
  // `POST /session/<id>/open` answers with the row alone: its place is the push's to carry, to every client
  // socket, because a non-GET request nudges.
  await withLoombot(async ({ base, reg }) => {
    const made = reg.create();
    if (!made.ok) throw new Error(made.reason);
    const shut = made.sess.id;
    const client = await open("ws://" + base + CLIENT_WS);
    const res = await fetch("http://" + base + "/session/" + encodeURIComponent(shut) + "/open", {
      method: "POST",
      headers: RELAYED,
    });
    await res.body?.cancel();
    assertEquals(res.status, 200);
    await until(
      "the start's rows frame",
      () => client.frames.some((f) => startedIn(f, shut)),
      undefined,
      5_000,
    );
    const frame = client.frames.find((f) => startedIn(f, shut))!;
    assertEquals(frame.order, reg.list().map((r) => r.id), "with the list's order");
    client.sock.close();
  });
});

removeScratchAtEnd();
