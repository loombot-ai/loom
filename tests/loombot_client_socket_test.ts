/**
 * LOOMBOT'S OWN SOCKET FOR THE CLIENT: `/client/ws`, the SESSION-LEVEL channel a remote client opens, and the
 * ONE place loombot pushes change (Phase 2 of the relay rewrite; the design is loom-hq
 * `pairing-account-binding-and-the-client-channel.md`, §1.4, §1.6 and Phase 2).
 *
 * WHAT THIS FILE EXISTS TO PIN, in three parts and nothing else:
 *
 *   1. THE PATH IS ONE PATH AT TWO LAYERS. The client dials it at the RELAY's name, where the edge admits it
 *      on a client lease, and inside the tunnel it is this route the client asks for. A relay that admitted
 *      one path and a machine that answered another is a 404 in a place nobody looks, so the two constants
 *      are asserted to be the same string.
 *   2. THE ADMISSION IS THE DOOR'S MARK, because the LEASE was compared at the relay — which is the only
 *      place a lease CAN be compared. loombot holds no account public key and does not try; a caller that
 *      reached this port without coming down the link is refused, and a browser's cookie is not a substitute
 *      (this branch is above the guard, so a session is not what opens it).
 *   3. THE VOCABULARY IS TWO WORDS AND ONE RULE: an event carries its name and nothing else, because every
 *      event's consequence has to be readable from a full snapshot — so the socket says nothing at all until
 *      something changes, and the thing it says is a nudge rather than a fact.
 *
 * The server is a real one on a real port, the mark is the value `serve.ts` mints and hands to both the link
 * and the routes, and the socket is a real WebSocket carrying that mark as a header - the same shape the door
 * stamps onto a request that comes down the link (`relay/door.ts` `TunnelStamp`).
 */
import { assertEquals, assertNotEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { VIA_RELAY_HEADER } from "../loombot/auth.ts";
import { Registry } from "../loombot/registry.ts";
import { serveRegistry } from "../loombot/serve.ts";
import {
  CLIENT_EVENT_APPS,
  CLIENT_EVENT_PROVIDER,
  CLIENT_EVENT_SESSIONS,
  CLIENT_WS,
} from "../loombot/routes.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { CLIENT_SOCKET_PATH } from "../relay/protocol.ts";
import { AUTH, sessionCookie } from "./authed.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
import { until } from "./poll.ts";

/** This process's own value, as `serve.ts` mints one: it is called a mark and it is a secret. */
const MARK = "boot-secret";

/** What every request carries when it came down this machine's relay link. */
const RELAYED: Record<string, string> = { [VIA_RELAY_HEADER]: MARK };

/**
 * A real loombot, with a relay link up, on a port nobody else has.
 *
 * THE REGISTRY IS HANDED TO THE TEST TOO (`reg`), because one thing about this socket is only reachable
 * through the server's own state: an app registering under a session is what moves that session's strip, and
 * the strip's nudge is one of the two this file is about (2026-10-19, card t20261019-213042-a6d0).
 */
async function withLoombot(
  what: (base: string, reg: Registry, home: string) => Promise<void>,
): Promise<void> {
  const root = await scratchDir("client_socket_");
  const home = join(root, "home");
  await Deno.mkdir(home, { recursive: true });
  // A `scripted:` PROVIDER NAMES A FILE, and a session has to be OPENABLE here: `POST /apis/sessions` validates
  // the spec it is handed, and this one answers `idle` and nothing else.
  const script = join(root, "script.json");
  await Deno.writeTextFile(script, JSON.stringify([{ final: "idle" }]));
  const reg = new Registry({
    home,
    // THE LOOMBOT WORKDIR: every session this process starts works here, and it is what `POST /apis/sessions`
    // refuses to invent when it is missing.
    workdir: home,
    sessionOptions: () => ({
      workdir: "",
      provider: "scripted:" + script,
      maxContext: DEFAULT_MAX_CONTEXT,
    }),
  });
  const server = serveRegistry(reg, 0, {
    ...AUTH,
    scope: home,
    hostname: "127.0.0.1",
    home,
    relay: { isOn: () => true, start: () => Promise.resolve(), stop: () => {}, tunnelMark: MARK },
  });
  const base = "127.0.0.1:" + (server.addr as Deno.NetAddr).port;
  try {
    await what(base, reg, home);
  } finally {
    await server.shutdown();
    await reg.closeAll();
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
}

/** The client's socket, opened the way the client opens one: at the relay's name, carrying the door's mark. */
function openClient(base: string): Promise<WebSocket> {
  const socket = new WebSocket("ws://" + base + CLIENT_WS, { headers: RELAYED });
  return new Promise((resolve, reject) => {
    socket.onopen = () => resolve(socket);
    socket.onerror = () => reject(new Error("the relayed client's handshake was refused"));
    setTimeout(() => reject(new Error("the client's socket never opened")), 5000);
  });
}

/** The next event this socket is told. */
function nextEvent(socket: WebSocket, ms = 5000): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("no event arrived within " + ms + "ms")), ms);
    socket.onmessage = (event) => {
      clearTimeout(timer);
      resolve(JSON.parse(String(event.data)));
    };
  });
}

/**
 * EVERY FRAME A CONVERSATION SOCKET IS TOLD, collected from its CONSTRUCTOR: the server answers a CONNECT with a
 * `peer:"state"` frame (`routes.ts` `stateSnapshot`) and answers a `watch` with that same frame again, so the two
 * are told apart by ORDER — and a listener attached once `open` has resolved has already missed the first.
 */
const pageFrames = new WeakMap<WebSocket, Record<string, unknown>[]>();

/**
 * A PAGE'S OWN SOCKET — `/session/<id>/ws`, the conversation — opened the way a page opens one. It carries the same
 * door's mark the client's does, because it is the same link that reached it; what a browser holds instead is
 * its cookie, and `routes.ts` admits either.
 */
function openConversation(base: string, id: string): Promise<WebSocket> {
  const socket = new WebSocket("ws://" + base + "/session/" + encodeURIComponent(id) + "/ws", {
    headers: RELAYED,
  });
  const frames: Record<string, unknown>[] = [];
  pageFrames.set(socket, frames);
  socket.addEventListener("message", (event) => frames.push(JSON.parse(String(event.data))));
  return new Promise((resolve, reject) => {
    socket.onopen = () => resolve(socket);
    socket.onerror = () => reject(new Error("the page's own socket was refused"));
    setTimeout(() => reject(new Error("the page's own socket never opened")), 5000);
  });
}

/**
 * THE NEXT EVENT A CONVERSATION SOCKET IS TOLD, and the difference from `nextEvent` above is the point: this
 * socket carries the STATE frames of the conversation it is on as well, so a waiter that resolved on whatever
 * arrived first would be as likely to catch a transcript as an event. Bound BEFORE the change it waits for,
 * for the reason the client-socket test above measured. `only` narrows it to ONE word, for a test whose claim
 * is that a word arrives rather than that nothing else arrived before it.
 */
function nextPageEvent(socket: WebSocket, ms = 5000, only?: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("no " + (only ?? "") + " event arrived within " + ms + "ms")),
      ms,
    );
    const on = (e: MessageEvent) => {
      const frame = JSON.parse(String(e.data));
      if (frame.event === undefined) return;
      if (only !== undefined && frame.event !== only) return;
      clearTimeout(timer);
      socket.removeEventListener("message", on);
      resolve(frame);
    };
    socket.addEventListener("message", on);
  });
}

Deno.test("client socket: the PICKER's socket is /ws — this machine's own page, and the cookie is the key", async () => {
  // `/` IS THE SESSION DOCUMENT NOW (2026-10-22, card t20261022-043219-09eb), so the page served at `/`
  // opens `contentBase() + "/ws"` — nothing in front of it. Before that route existed the picker retried a
  // socket that could never answer, for ever, on the one screen everybody starts from.
  //
  // AND IT IS NOT `CLIENT_WS` WITH ANOTHER SPELLING. That one is admitted by the RELAY's mark and lives ABOVE
  // the cookie guard, because a phone holds no cookie; this one is the machine's own page and sits BELOW it.
  // Both of those are asserted here, because the difference is what keeps the session list off a stranger's
  // screen: a `/ws` above the guard would have described every session to any relayed request naming the path.
  await withLoombot(async (base, _reg, home) => {
    const cookie = await sessionCookie(home);
    // A PLAIN GET OF A SOCKET'S PATH IS NOT A WAY TO ASK WHETHER THE SOCKET IS HERE: 426, everywhere.
    const plain = await fetch("http://" + base + "/ws", { headers: { cookie } });
    assertEquals(plain.status, 426);
    await plain.body?.cancel();
    // NO COOKIE, NO SOCKET — and not the same answer, because it is the guard that refuses it.
    const anon = await fetch("http://" + base + "/ws", { headers: { upgrade: "websocket" } });
    assertNotEquals(anon.status, 426, "the guard answers this path, not the socket branch");
    await anon.body?.cancel();
    // AND WITH THE COOKIE IT OPENS, and it is a CLIENT socket: a change to the machine's sessions is pushed
    // to it as the bare word, exactly as it is to the relay client's.
    const socket = new WebSocket("ws://" + base + "/ws", { headers: { cookie } });
    await new Promise<void>((resolve, reject) => {
      socket.onopen = () => resolve();
      socket.onerror = () => reject(new Error("the picker's handshake was refused"));
      setTimeout(() => reject(new Error("the picker's socket never opened")), 5000);
    });
    const waited = nextEvent(socket);
    const made = await fetch("http://" + base + "/apis/sessions", {
      method: "POST",
      headers: { ...RELAYED, "content-type": "application/json" },
      body: JSON.stringify({ text: "a session the machine's own page started" }),
    });
    assertEquals(made.status, 200, await made.clone().text());
    // AND THE FRAME CARRIES THE ROW THAT MOVED, WITH ITS `rev` (2026-10-22, card
    // t20261022-t20261023-031657-add6). This assertion used to be the bare word, and the change is the point
    // of the card: a page answering a name has to read the whole list, so one status flip cost O(N) bytes and
    // O(N) DOM. What the frame carries now is still nothing a snapshot does not also carry — `Registry.list`
    // puts the same row, with the same number, in `GET /apis/sessions`.
    const frame = await waited as {
      event: string;
      rows: { id: string; rev: number }[];
      gone?: string[];
    };
    assertEquals(frame.event, CLIENT_EVENT_SESSIONS);
    assertEquals(
      Object.keys(frame).sort(),
      ["event", "order", "rows"],
      "the word, the rows that moved, and the list's order",
    );
    assertEquals(frame.rows.length, 1, "one session was created, so one row is announced");
    assertEquals(
      frame.rows[0].rev > 0,
      true,
      "and it carries the counter that orders it against a snapshot",
    );
    socket.close();
  });
});

/** Whether anything arrives at all over the next `ms`. */
function saidSomething(socket: WebSocket, ms = 700): Promise<boolean> {
  return new Promise((resolve) => {
    let heard = false;
    socket.onmessage = () => {
      heard = true;
    };
    setTimeout(() => resolve(heard), ms);
  });
}

Deno.test("client socket: the path the relay admits is the path loombot answers, spelled once each", () => {
  assertEquals(CLIENT_WS, CLIENT_SOCKET_PATH);
});

Deno.test("client socket: the mark is the admission, and a socket is what the path is", async () => {
  await withLoombot(async (base) => {
    // A BROWSER AT A PORT, which is every request this machine has ever received from one: no mark, and here
    // no cookie either. The sentence names what is missing - the lease, and where it is compared.
    const bare = await fetch("http://" + base + CLIENT_WS);
    assertEquals(bare.status, 401);
    assertStringIncludes(await bare.text(), "lease the relay compares");
    // AND WITH THE DOOR'S MARK IT IS THIS PATH'S OWN ANSWER: it is a socket, so a plain GET of it is nothing
    // else. That is the 426 loombot gives a socket's path everywhere.
    const plain = await fetch("http://" + base + CLIENT_WS, { headers: RELAYED });
    assertEquals(plain.status, 426);
    // AND A REAL SOCKET THROUGH THE SAME DOOR OPENS.
    const socket = await openClient(base);
    assertEquals(socket.readyState, WebSocket.OPEN);
    socket.close();
  });
});

Deno.test("client socket: it says what changed, says nothing first, and carries no state", async () => {
  await withLoombot(async (base) => {
    const socket = await openClient(base);
    // NOT AN ECHO, AND NOT A POLL: the client takes its own snapshot the moment its socket opens, so an
    // event for the state it just read would be a nudge to re-read what it has. 700ms is nearly three ticks
    // of the push loop, so a loop that announced the current state would have announced it by now.
    assertEquals(
      await saidSomething(socket),
      false,
      "the socket said something before anything changed",
    );
    // SOMETHING ACTUALLY CHANGES, through the same door a client's own call comes through.
    // **THE WAITER IS BOUND BEFORE THE CHANGE, AND THAT ORDER IS THE WHOLE FIX (2026-10-18).** The push loop
    // sends on CHANGE and never repeats itself, so an event that lands while nothing is listening is gone for
    // good - and no deadline can wait longer for something that will not come. The red this replaces was never
    // a late tick, and here is the measurement behind that sentence rather than an argument: a replica of this
    // harness with an event-loop lag canary measured the tick's delivery after a change at 0-38ms at worst -
    // alone, immediately after this suite's own 106-test batch, and with all eight cores saturated - and an
    // event-loop lag of at most 49ms over ~450 samples, so the 5s deadline `nextEvent` keeps has ~130x the
    // margin it needs. The loss was produced deliberately: with a 300ms gap between the change and binding the
    // next waiter, the stale `onmessage` that `saidSomething` above leaves behind swallowed the event
    // (stale=1, fresh=0), while the same change with the waiter bound first arrived in 24ms.
    const waited = nextEvent(socket);
    const made = await fetch("http://" + base + "/apis/sessions", {
      method: "POST",
      headers: { ...RELAYED, "content-type": "application/json" },
      body: JSON.stringify({ text: "a session a relayed client asked for" }),
    });
    assertEquals(made.status, 200, await made.clone().text());
    // WHAT COMES DOWN IS THE ROWS THAT MOVED, and nothing beyond what a snapshot carries — 1.6's rule in its
    // own words: an event may not say anything a snapshot does not also say, and this one says exactly the
    // row `GET /apis/sessions` would hand the same page (`loombot/routes.ts` CLIENT_EVENT_SESSIONS).
    const frame = await waited as { event: string; rows: { title: string }[]; gone?: string[] };
    assertEquals(frame.event, CLIENT_EVENT_SESSIONS);
    assertEquals(
      frame.rows.map((r) => r.title),
      ["a session a relayed client asked for"],
      "one row, and it is the one that changed",
    );
    assertEquals(frame.gone, undefined, "and nothing was removed");
    socket.close();
  });
});

Deno.test("client socket: the words are the vocabulary, and each one names its own snapshot", () => {
  // A WORD IS A DESIGN DECISION AND NOT AN EDIT, which is what this test is here to say: the names are pinned,
  // and the rule for one is in `loombot/routes.ts` beside them (delete the event: is the client WRONG without
  // it, or only late?).
  //
  // THE THIRD ARRIVED ON 2026-10-19 (card t20261019-213042-a6d0) by that rule and under it: a page that never
  // heard `apps` is LATE — its strip moves at the next read — and not WRONG, and the word is spoken on a
  // CONVERSATION socket alone, which is the only socket that is on a session at all.
  const words: string[] = [CLIENT_EVENT_SESSIONS, CLIENT_EVENT_PROVIDER, CLIENT_EVENT_APPS];
  assertEquals(words, ["sessions", "provider", "apps"]);
  assertEquals(new Set(words).size, words.length, "three words, and they are different words");
});

/**
 * **A NEW ROW IS ANNOUNCED UNDER ITS NAME, HOWEVER LONG ITS AGENT TAKES TO START** (regression: the name used
 * to be written after `registry.open()` and the first send, so a push tick that fell inside a slow open told
 * every client about a row called "(unnamed)", and the name followed one tick later — the flicker the note on
 * `POST /apis/sessions` says naming at creation exists to prevent).
 *
 * DETERMINISTIC RATHER THAN SLOW: `open()` is held until the client socket has HEARD the new row, so the first
 * announcement is made, by construction, while the agent is still starting. Nothing here races a clock — a
 * route that names after the open fails every run, and one that names before it passes every run.
 */
Deno.test("client socket: a session created without hold is announced under its name while open() is still running", async () => {
  await withLoombot(async (base, reg) => {
    const socket = await openClient(base);
    const first = nextEvent(socket);
    // THE SLOW OPEN, injected on the very registry the routes hold: it waits for the first announcement (or
    // gives up after 3s, so a route that never announces fails on the assertion below rather than hanging).
    const realOpen = reg.open.bind(reg);
    let heard = false;
    reg.open = async (id: string) => {
      await Promise.race([first.catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
      heard = true;
      return await realOpen(id);
    };
    const made = await fetch("http://" + base + "/apis/sessions", {
      method: "POST",
      headers: { ...RELAYED, "content-type": "application/json" },
      body: JSON.stringify({ text: "named before its agent starts" }),
    });
    assertEquals(made.status, 200, await made.clone().text());
    assertEquals((await made.json() as { name: string }).name, "named before its agent starts");
    assertEquals(heard, true, "the route went through the slow open");
    const frame = await first as { event: string; rows: { title: string }[] };
    assertEquals(frame.event, CLIENT_EVENT_SESSIONS);
    assertEquals(
      frame.rows.map((r) => r.title),
      ["named before its agent starts"],
      "the first announcement of the row already carries its name",
    );
    socket.close();
  });
});

/**
 * **A REMOVAL CANNOT BE DESCRIBED BY A ROW, SO THE FRAME HAS TO SAY IT** (2026-10-22, card
 * t20261022-t20261023-031657-add6).
 *
 * With a name, a deleted session disappeared because the next FULL READ did not contain it. A page that
 * patches rows has nothing to compare against — no row can arrive to mean "no row" — so the frame carries
 * `gone`, and the page drops that row without reading anything. Without it a deleted session would sit on
 * the panel until something else happened to make the page re-read, which is the drift this half prevents.
 */
Deno.test("client socket: a DELETED session is announced as gone, so no read is needed to find out", async () => {
  await withLoombot(async (base) => {
    const post = (text: string) =>
      fetch("http://" + base + "/apis/sessions", {
        method: "POST",
        headers: { ...RELAYED, "content-type": "application/json" },
        body: JSON.stringify({ text }),
      });
    // BOTH ROWS EXIST BEFORE THE SOCKET OPENS, so its own snapshot is the whole list and the only change the
    // tick can find afterwards is the deletion.
    const doomed = await post("the row that will be deleted");
    assertEquals(doomed.status, 200, await doomed.clone().text());
    const { id } = await doomed.json() as { id: string };
    (await post("and one that stays")).body?.cancel();
    const socket = await openClient(base);
    const waited = nextEvent(socket);
    const gone = await fetch("http://" + base + "/session/" + encodeURIComponent(id) + "/delete", {
      method: "POST",
      headers: RELAYED,
    });
    assertEquals(gone.status, 200, await gone.clone().text());
    const frame = await waited as { event: string; rows: unknown[]; gone?: string[] };
    assertEquals(frame.event, CLIENT_EVENT_SESSIONS);
    assertEquals(frame.gone, [id], "the id that is gone, named rather than described");
    assertEquals(frame.rows, [], "and no row at all, because a removal has none to send");
    // THE ROW THAT STAYED IS NOT MENTIONED, which is the difference between a patch and a list.
    socket.close();
  });
});

/**
 * **A PAGE ASKS TO BE NUDGED ON THE SOCKET IT ALREADY HOLDS** (2026-10-19, card t20261019-213042-a6d0).
 *
 * This is the shape that let a session page stop polling without a second socket, a new path or a new
 * admission — and it is a change in what loombot DOES, not only in what the client says: the page sends `watch`
 * on its conversation socket and that socket joins the set the client channel is nudged from. Its own words
 * are the client's own afterwards (`sessions` for the list, `apps` for this session's strip).
 *
 * THE HALF THAT KEEPS EVERYTHING ELSE SAFE IS THE SECOND SOCKET. Every consumer of a conversation socket that
 * does not ask — every test that collects its frames, a client built before this — must keep seeing exactly
 * the state frames it saw before, so the assertion is not "the quiet socket heard no `apps`" but "the quiet
 * socket heard NO EVENT AT ALL", while two changes it could have been told about happened under it.
 */
Deno.test("client socket: a page that ASKS is nudged on its own socket, and one that does not is untouched", async () => {
  await withLoombot(async (base, reg) => {
    // A SESSION, through the door a client's own call comes through, because a page's socket only exists for
    // one: `/session/<id>/ws` is one page's view of one conversation.
    const made = await fetch("http://" + base + "/apis/sessions", {
      method: "POST",
      headers: { ...RELAYED, "content-type": "application/json" },
      body: JSON.stringify({ text: "the page that asks" }),
    });
    assertEquals(made.status, 200, await made.clone().text());
    const { id } = await made.json() as { id: string };

    const asking = await openConversation(base, id);
    const quiet = await openConversation(base, id);

    // **THE ASK'S OWN ANSWER IS THE EVENT TO WAIT ON.** `watch` is a MESSAGE: it joins this socket to the set a
    // nudge goes to and TAKES the snapshot every later nudge is a diff against, when the server handles it
    // (`routes.ts` `pushClients`). Sent in the same breath as the next session's POST, that handler can run after
    // the row has stopped moving: the diff is empty, NOTHING IS EVER SENT, and no ceiling can wait it out.
    // Its answer is the same `peer:"state"` frame the CONNECT gets, so it is the SECOND one this socket hears.
    asking.send(JSON.stringify({ type: "watch" }));
    const frames = pageFrames.get(asking)!;
    await until(
      "the watch's own answer — the second state frame, so the socket is registered",
      () => frames.filter((f) => f.peer === "state").length >= 2,
      () =>
        "frames heard: " + JSON.stringify(frames.map((f) => f.event ?? f.peer ?? f.type ?? "?")),
    );

    // THE CHANGE. The waiter for its nudge is bound BEFORE it, which is the rule the test above measured: the
    // loop sends on a change and never repeats itself, so an event that lands while nothing is listening is
    // gone for good.
    const sessions = nextPageEvent(asking);
    const second = await fetch("http://" + base + "/apis/sessions", {
      method: "POST",
      headers: { ...RELAYED, "content-type": "application/json" },
      body: JSON.stringify({ text: "and a second one" }),
    });
    assertEquals(second.status, 200, await second.clone().text());
    // AND WHAT COMES DOWN IS THE ROW THAT MOVED, under the word — the rule 1.6 states, obeyed in the shape a
    // patching page needs: the second session, and not a list of both.
    const changed = await sessions as { event: string; rows: { title: string }[] };
    assertEquals(changed.event, CLIENT_EVENT_SESSIONS);
    assertEquals(
      changed.rows.map((r) => r.title),
      ["and a second one"],
      "one row: the one that was created",
    );

    // THE STRIP, which is a list only a socket ON a session can be told about: an app registered under the
    // session this page is watching, by the one mechanism that makes a tab (`loombot/registered.ts`).
    // **THE APPS WORD, AND NOT MERELY THE NEXT WORD.** The second session above keeps moving after its POST
    // answers — its agent starts and runs its first turn — and each move is a `sessions` nudge this page asked
    // for. Whether one of those lands between the register and the strip's tick is the scheduler's business
    // (a slow `open()` put one there), so what is asserted is that `apps` ARRIVES, not that it arrives first.
    const strip = nextPageEvent(asking, 5000, CLIENT_EVENT_APPS);
    reg.registered.register(
      id,
      { name: "viewer", files: { "index.html": "<h1>hi</h1>" } },
      { worker: "w-1", agent: "root", root: true, server: "viewer" },
    );
    assertEquals(await strip, { event: CLIENT_EVENT_APPS });

    // **BOTH CHANGES ABOVE HAPPENED UNDER THIS SOCKET**, which never asked: what it heard is state and
    // conversation frames, and no event word at all.
    assertEquals(
      pageFrames.get(quiet)!.filter((f) => f.event !== undefined),
      [],
      "a conversation socket that never asked is not nudged at all",
    );
    asking.close();
    quiet.close();
  });
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
