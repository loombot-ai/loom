/**
 * WHAT A CONNECT IS TOLD ABOUT A SESSION'S STATE (card t20261107-033909-4884: the owner's question was why
 * the status row is EMPTY after connecting, and the answer is that nothing was ever sent).
 *
 * A `peer:"state"` FRAME IS A TRANSITION (`loombot/state.ts` SessionStates): the first observation of a session
 * is a baseline, and the frame is sent only when the word CHANGES. So a page that arrives to a session which
 * is already parked - or busy, or closed - waited for a change that might never come, and the row had no word
 * at all. `loombot/routes.ts` `stateSnapshot` answers the connect (and the page's `watch`) with the state of the
 * moment: the same vocabulary, the same encoder, the same observation as every transition, and NO `notify` -
 * a snapshot is an answer to a reader, and a banner is news.
 *
 * WHAT IS REAL HERE: a real loombot on a real port (`serveRegistry`, what `loombot/main.ts` wires), a session
 * through the real `POST /apis/sessions` route, and a real WebSocket carrying the door's cookie. THE PARKED
 * STATE IS A FIXTURE: `scripted:` answers at once, so no turn can be interrupted; the record's TEXT is a real
 * interrupt captured on 2026-09-26 (`fixtures/notices-stale-20260926.jsonl`) and only its `at` is this run's
 * clock - `Registry.stalled` compares it with the newest message in the transcript, and a September stamp
 * would be older than the turn this test just ran.
 */
import { assertEquals } from "@std/assert";
import { join } from "@std/path";
import { Registry } from "../loombot/registry.ts";
import { serveRegistry } from "../loombot/serve.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { AUTH, sessionCookie } from "./authed.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const FIXTURE = new URL("./fixtures/notices-stale-20260926.jsonl", import.meta.url);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Every text frame one socket heard, in order, with a way to wait for one that matches. */
function hearing(socket: WebSocket) {
  const frames: string[] = [];
  socket.addEventListener("message", (e) => {
    if (typeof e.data === "string") frames.push(e.data);
  });
  return {
    frames,
    /** The first frame that matches, waiting up to `ms`; null when none does. */
    async until(match: (f: string) => boolean, ms = 3000): Promise<string | null> {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        const hit = frames.find(match);
        if (hit !== undefined) return hit;
        await sleep(20);
      }
      return null;
    },
    forget() {
      frames.length = 0;
    },
  };
}

/** A real loombot, a session on it, and a socket to that session. */
async function withSession(
  what: (ctx: {
    base: string;
    id: string;
    reg: Registry;
    home: string;
    cookie: string;
    socket: () => Promise<{ sock: WebSocket; heard: ReturnType<typeof hearing> }>;
  }) => Promise<void>,
): Promise<void> {
  const root = await scratchDir("state_snapshot_");
  const home = join(root, "home");
  await Deno.mkdir(home, { recursive: true });
  const script = join(root, "script.json");
  await Deno.writeTextFile(script, JSON.stringify([{ final: "Forty-one lines." }]));
  const reg = new Registry({
    home,
    indexFile: join(home, ".loom", "loombot", "sessions.json"),
    workdir: home,
    sessionOptions: () => ({
      workdir: "",
      provider: "scripted:" + script,
      task: "",
      mode: "interactive",
      maxContext: DEFAULT_MAX_CONTEXT,
    }),
  });
  const server = serveRegistry(reg, 0, { ...AUTH, scope: home, home });
  const base = "127.0.0.1:" + (server.addr as Deno.NetAddr).port;
  const cookie = await sessionCookie(home);
  try {
    const made = await fetch("http://" + base + "/apis/sessions", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ text: "read src/dates.py and tell me what it does" }),
    });
    const row = await made.json() as { ok: boolean; id?: string };
    assertEquals(row.ok, true, "a session: " + JSON.stringify(row));
    const id = row.id!;
    await sleep(1200); // the scripted turn answers at once; this lands it as a message
    /** A socket to that session, opened the way the page opens one: at its own path, with the cookie. */
    const socket = async () => {
      const sock = new WebSocket("ws://" + base + "/a/" + id + "/ws", { headers: { cookie } });
      const heard = hearing(sock);
      await new Promise<void>((ok, bad) => {
        sock.onopen = () => ok();
        sock.onerror = () => bad(new Error("the session's socket was refused"));
        setTimeout(() => bad(new Error("the session's socket never opened")), 5000);
      });
      return { sock, heard };
    };
    await what({ base, id, reg, home, cookie, socket });
  } finally {
    await server.shutdown();
    await reg.closeAll();
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
}

/**
 * THE ONE THIS CARD IS ABOUT: a page that connects to a session which is ALREADY PARKED is told so, once, on
 * the socket it opened - a state frame that no change produced.
 *
 * RED BEFORE THE FIX: the only frames a connecting socket ever received were conversation frames (`type:
 * "state"`, carrying `items`), and the `peer:"state"` frame existed only as a transition - so this test timed
 * out with "nothing said the state" and the row above the composer stayed empty until something moved.
 */
Deno.test("state snapshot: a connect to a PARKED session is told the word, with no change to announce", async () => {
  await withSession(async ({ reg, id, socket, home }) => {
    // THE FAILED TURN, as a record beside the conversation - the same file `output.notice` appends to.
    const record = JSON.parse((await Deno.readTextFile(FIXTURE)).trim().split("\n")[0]);
    const notices = join(home, ".loom", "sessions", id, "notices.jsonl");
    await Deno.writeTextFile(notices, JSON.stringify({ ...record, at: Date.now() }) + "\n");
    await sleep(400);
    assertEquals(reg.stalled(id) !== undefined, true, "the session is parked: " + notices);

    const { sock, heard } = await socket();
    try {
      const said = await heard.until((f) => (JSON.parse(f) as { peer?: string }).peer === "state");
      assertEquals(
        said !== null,
        true,
        "the connect is answered with the state: heard " +
          JSON.stringify(heard.frames.map((f) => Object.keys(JSON.parse(f)))),
      );
      const frame = JSON.parse(said!) as Record<string, unknown>;
      assertEquals(Object.keys(frame).sort(), ["peer", "session", "since", "state"], "the shape");
      assertEquals(frame.session, id);
      assertEquals(
        frame.state,
        "parked",
        "the word the row draws, and the one the panel's row draws",
      );
      assertEquals(typeof frame.since, "number", "and when it began, as every state frame says it");
      assertEquals(frame.notify, undefined, "A SNAPSHOT IS NOT NEWS: nothing rings a phone for it");
    } finally {
      sock.close();
    }
    // THE SAME MACHINE, ASKED AGAIN: the page's own `watch` is answered the same way, so a page that missed the
    // open's frame (or joined a machine that only just started tracking it) is not left without a word.
    const again = await socket();
    try {
      await again.heard.until((f) => (JSON.parse(f) as { peer?: string }).peer === "state");
      again.heard.forget();
      again.sock.send(JSON.stringify({ type: "watch" }));
      const said = await again.heard.until(
        (f) => (JSON.parse(f) as { peer?: string }).peer === "state",
        1500,
      );
      assertEquals(said !== null, true, "the ask is answered with the state as it is now");
      assertEquals((JSON.parse(said!) as { state?: string }).state, "parked");
    } finally {
      again.sock.close();
    }
    // AND IT IS THE SAME WORD THE LIST GIVES, from the registry's own row: two accounts of one session.
    assertEquals(
      reg.row(id)!.state,
      "parked",
      "the row `GET /apis/sessions` serves says the same word",
    );
  });
});

/**
 * THE CLOSED WORD, on the same socket: an agent that goes away is a TRANSITION (`closed`), and asking again
 * afterwards answers with `closed` as a snapshot - the two paths cannot spell one session two ways.
 */
/**
 * THE CLOSED WORD, on the same socket: an agent that goes away is a TRANSITION (`closed`), and the ask that
 * follows is answered with `closed` as a SNAPSHOT - the two paths cannot spell one session two ways.
 *
 * A PAGE SENDS `watch` ON EVERY OPEN (client/conversation.js `onOpen`), which is also how its socket joins the
 * set a transition is broadcast to - so both frames are heard here, in the order a page hears them.
 */
Deno.test("state snapshot: a stopped agent is `closed` on the wire, as a change and as a snapshot", async () => {
  await withSession(async ({ reg, id, socket, base, cookie }) => {
    const { sock, heard } = await socket();
    try {
      // THE PAGE'S OWN FIRST TWO FRAMES: the open's snapshot, then the ask.
      sock.send(JSON.stringify({ type: "watch" }));
      const first = await heard.until((f) => (JSON.parse(f) as { peer?: string }).peer === "state");
      assertEquals(
        (JSON.parse(first!) as { state?: string }).state,
        "idle",
        "a settled session, at the connect",
      );
      const stop = await fetch("http://" + base + "/a/" + id + "/stop", {
        method: "POST",
        headers: { cookie },
      });
      assertEquals(
        (await stop.json() as { stopped: boolean }).stopped,
        true,
        "the agent went away",
      );
      const moved = await heard.until((f) => {
        const p = JSON.parse(f) as { peer?: string; state?: string };
        return p.peer === "state" && p.state === "closed";
      });
      assertEquals(moved !== null, true, "the transition says `closed`");
      assertEquals(reg.row(id)!.state, "closed", "and the list's row says it too");
      // AND A PAGE THAT ARRIVES NOW - or asks again - is told `closed` AT ONCE, which is the half of this card
      // the owner asked for: no live agent, and the row says so rather than drawing nothing.
      heard.forget();
      sock.send(JSON.stringify({ type: "watch" }));
      const asked = await heard.until((f) => {
        const p = JSON.parse(f) as { peer?: string; state?: string };
        return p.peer === "state" && p.state === "closed";
      }, 1500);
      assertEquals(asked !== null, true, "the ask is answered with `closed`");
      assertEquals(
        Object.keys(JSON.parse(asked!)).sort(),
        ["peer", "session", "since", "state"],
        "the same four fields, and no banner",
      );
    } finally {
      sock.close();
    }
  });
});
removeScratchAtEnd();
