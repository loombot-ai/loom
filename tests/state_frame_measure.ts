// A MEASUREMENT, NOT A TEST: what one real turn puts on the wire, counted at both readers.
//
// It runs the SAME rig the frame-cost tests use: a real loombot on a real port, a real Registry with a scripted
// provider, a real socket per reader. What it prints is the table the card asks for - and it is a script rather
// than a `Deno.test` because it has to run against a tree that does not have the thing it measures yet.
//
//   deno run -A --no-check tests/state_frame_measure.ts
//
// The reader on the LEFT is a page on this machine (`/a/<id>/ws`, a cookie, no relay mark): it hears what the
// machine says to its own pages. The reader on the RIGHT is a RELAY CLIENT (`/client/ws`, admitted by the relay
// mark): its frames are the ones a Durable Object forwards, and each one is a billable request.
import { join } from "@std/path";
import { AUTH, sessionCookie } from "./authed.ts";
import { Registry } from "../loombot/registry.ts";
import { serveRegistry } from "../loombot/serve.ts";
import { appendSession } from "../loom/sessions.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { scratchDir } from "./fixtures/scratch.ts";

const MARK = "state-frame-mark";
const RELAYED: Record<string, string> = { "x-loom-via-relay": MARK };

const dir = await scratchDir("state_frame_measure_");
const home = join(dir, "home");
await Deno.mkdir(home, { recursive: true });
const script = join(dir, "script.json");
// ONE TURN THAT OUTLASTS A TICK: the tick is 250ms and a state frame is one per transition, so a turn that
// began and ended between two ticks would be a turn no reader saw. A slow tool is how a hermetic rig takes 900ms.
await Deno.writeTextFile(
  script,
  JSON.stringify([
    { tool: "repl_run", args: { code: "await new Promise((r) => setTimeout(r, 900)); return 1;" } },
    { final: "ACK" },
  ]),
);
const reg = new Registry({
  home,
  indexFile: join(home, ".loom", "loombot", "workspaces.json"),
  workdir: home,
  sessionOptions: () => ({
    workdir: "",
    provider: "scripted:" + script,
    task: "",
    mode: "interactive",
    maxContext: DEFAULT_MAX_CONTEXT,
  }),
});
const path0 = join(home, "one");
Deno.mkdirSync(path0, { recursive: true });
const made = reg.create(path0);
if (!made.ok) throw new Error(made.reason);
const folder = join(path0, ".loom", "sessions", made.sess.id);
await Deno.mkdir(folder, { recursive: true });
appendSession(
  join(folder, "conversation.jsonl"),
  Array.from({ length: 20 }, (_, n) => ({
    role: n % 2 === 0 ? "user" : "assistant",
    from: n % 2 === 0 ? "human" : "agent",
    content: "message " + n,
    at: 1_700_000_000_000 + n * 1000,
  })),
);
await reg.open(made.sess.id);
const id = made.sess.id;

/** What went UP the device link: the frame a relay gets. `notify` on the old tree, `state` on the new one. */
const up: { kind: string; frame: string }[] = [];
const trace: { busy: boolean; status: string | null; up: number }[] = [];
const relayBox = {
  isOn: () => true,
  start: () => Promise.resolve(),
  stop: () => {},
  tunnelMark: MARK,
  state: (frame: string) => {
    up.push({ kind: "state", frame });
    return true;
  },
  notify: (ask: unknown) => {
    up.push({ kind: "notify", frame: JSON.stringify(ask) });
    return true;
  },
};
// A RELAY BOX TYPED AS THE MEASUREMENT NEEDS IT RATHER THAN AS TODAY'S INTERFACE: this file has to run against a tree
// where the seam is called `notify` and a tree where it is called `state`, which is the whole point of measuring
// before and after. The extra member is ignored by whichever tree does not have it.
const server = serveRegistry(reg, 0, {
  ...AUTH,
  scope: home,
  hostname: "127.0.0.1",
  home,
  relay: relayBox as unknown as NonNullable<Parameters<typeof serveRegistry>[2]["relay"]>,
});
const base = "127.0.0.1:" + (server.addr as Deno.NetAddr).port;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One socket, and everything it was sent. */
async function open(path: string, headers: Record<string, string>, watch: boolean) {
  const sock = new WebSocket("ws://" + base + path, { headers });
  const got: Record<string, unknown>[] = [];
  sock.onmessage = (ev) => {
    if (typeof ev.data === "string") got.push(JSON.parse(ev.data));
    else got.push({ binary: true, bytes: ev.data.byteLength });
  };
  await new Promise((resolve, reject) => {
    sock.onopen = resolve;
    sock.onerror = () => reject(new Error("refused: " + path));
    setTimeout(() => reject(new Error("never opened: " + path)), 8000);
  });
  if (watch) sock.send(JSON.stringify({ type: "watch" }));
  return { sock, got };
}

const cookie = await sessionCookie(home);
const local = await open("/a/" + encodeURIComponent(id) + "/ws", { cookie }, true);
const client = await open("/client/ws", RELAYED, false);
await sleep(600);
const before = { local: local.got.length, client: client.got.length, up: up.length };

// ONE REAL TURN: the message goes in, the scripted provider answers, the state goes busy and back to idle.
const sess = reg.sessions.get(id)!;
try {
  sess.agent!.send("hello");
} catch (e) {
  console.log("SEND FAILED: " + (e instanceof Error ? e.message : String(e)));
}
// WAIT FOR THE TURN TO END rather than for a fixed time: the scripted provider answers in one step, and a
// measurement that closed the sockets early would count half a turn.
for (let n = 0; n < 60; n++) {
  await sleep(100);
  trace.push({
    busy: sess.agent!.busy,
    status: sess.agent!.rollout.root ? sess.agent!.rollout.root.status : null,
    up: up.length,
  });
}
await sleep(600);

const mark = (list: Record<string, unknown>[]) => ({
  // A CONVERSATION FRAME is `type: "state"` with `items`: the content the panel's session page draws.
  content: list.filter((m) => m && m.type === "state" && Array.isArray(m.items)).length,
  // THE PANEL'S ROWS: `{event:"sessions"}` — the diff frame a relay forwards.
  rows: list.filter((m) => m && m.event === "sessions").length,
  // THE STATE CONTROL FRAME, on the new tree only.
  state: list.filter((m) => m && m.peer === "state").length,
  states: list.filter((m) => m && m.peer === "state").map((m) => m.state),
  // A STATUS WORD INSIDE A CONTENT FRAME is the duplicate: `status`/`busy` on the old tree, gone on the new one.
  contentWithStatus:
    list.filter((m) =>
      m && m.type === "state" && Array.isArray(m.items) && ("status" in m || "busy" in m)
    ).length,
  total: list.length,
});
const out = {
  trace,
  session: id,
  deviceLink: up.map((u) => ({ kind: u.kind, frame: u.frame })),
  local: { ...mark(local.got), new: local.got.length - before.local },
  client: { ...mark(client.got), new: client.got.length - before.client },
};
console.log(JSON.stringify(out, null, 2));
local.sock.close();
client.sock.close();
await server.shutdown();
await reg.closeAll();
await Deno.remove(dir, { recursive: true }).catch(() => {});
