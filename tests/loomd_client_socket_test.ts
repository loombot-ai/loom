/**
 * LOOMD'S OWN SOCKET FOR THE CLIENT: `/client/ws`, the SESSION-LEVEL channel a remote client opens, and the
 * ONE place loomd pushes change (Phase 2 of the relay rewrite; the design is loom-hq
 * `pairing-account-binding-and-the-client-channel.md`, §1.4, §1.6 and Phase 2).
 *
 * WHAT THIS FILE EXISTS TO PIN, in three parts and nothing else:
 *
 *   1. THE PATH IS ONE PATH AT TWO LAYERS. The client dials it at the RELAY's name, where the edge admits it
 *      on a client lease, and inside the tunnel it is this route the client asks for. A relay that admitted
 *      one path and a machine that answered another is a 404 in a place nobody looks, so the two constants
 *      are asserted to be the same string.
 *   2. THE ADMISSION IS THE DOOR'S MARK, because the LEASE was compared at the relay — which is the only
 *      place a lease CAN be compared. loomd holds no account public key and does not try; a caller that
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
import { assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { VIA_RELAY_HEADER } from "../loomd/auth.ts";
import { Registry } from "../loomd/registry.ts";
import { serveRegistry } from "../loomd/serve.ts";
import { CLIENT_EVENT_PROVIDER, CLIENT_EVENT_SESSIONS, CLIENT_WS } from "../loomd/routes.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { CLIENT_SOCKET_PATH } from "../relay/protocol.ts";
import { AUTH } from "./authed.ts";

/** This process's own value, as `serve.ts` mints one: it is called a mark and it is a secret. */
const MARK = "boot-secret";

/** What every request carries when it came down this machine's relay link. */
const RELAYED: Record<string, string> = { [VIA_RELAY_HEADER]: MARK };

/** A real loomd, with a relay link up, on a port nobody else has. */
async function withLoomd(what: (base: string) => Promise<void>): Promise<void> {
  const root = await Deno.makeTempDir({ prefix: "client_socket_" });
  const home = join(root, "home");
  await Deno.mkdir(home, { recursive: true });
  // A `scripted:` PROVIDER NAMES A FILE, and a session has to be OPENABLE here: `POST /apis/sessions` validates
  // the spec it is handed, and this one answers `idle` and nothing else.
  const script = join(root, "script.json");
  await Deno.writeTextFile(script, JSON.stringify([{ final: "idle" }]));
  const reg = new Registry({
    home,
    indexFile: join(home, ".loom", "loomd", "workspaces.json"),
    // THE LOOMD WORKDIR: every session this process starts works here, and it is what `POST /apis/sessions`
    // refuses to invent when it is missing.
    workdir: home,
    sessionOptions: () => ({
      workdir: "",
      provider: "scripted:" + script,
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
    relay: { isOn: () => true, start: () => Promise.resolve(), stop: () => {}, tunnelMark: MARK },
  });
  const base = "127.0.0.1:" + (server.addr as Deno.NetAddr).port;
  try {
    await what(base);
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

Deno.test("client socket: the path the relay admits is the path loomd answers, spelled once each", () => {
  assertEquals(CLIENT_WS, CLIENT_SOCKET_PATH);
});

Deno.test("client socket: the mark is the admission, and a socket is what the path is", async () => {
  await withLoomd(async (base) => {
    // A BROWSER AT A PORT, which is every request this machine has ever received from one: no mark, and here
    // no cookie either. The sentence names what is missing - the lease, and where it is compared.
    const bare = await fetch("http://" + base + CLIENT_WS);
    assertEquals(bare.status, 401);
    assertStringIncludes(await bare.text(), "lease the relay compares");
    // AND WITH THE DOOR'S MARK IT IS THIS PATH'S OWN ANSWER: it is a socket, so a plain GET of it is nothing
    // else. That is the 426 loomd gives a socket's path everywhere.
    const plain = await fetch("http://" + base + CLIENT_WS, { headers: RELAYED });
    assertEquals(plain.status, 426);
    // AND A REAL SOCKET THROUGH THE SAME DOOR OPENS.
    const socket = await openClient(base);
    assertEquals(socket.readyState, WebSocket.OPEN);
    socket.close();
  });
});

Deno.test("client socket: it says what changed, says nothing first, and carries no state", async () => {
  await withLoomd(async (base) => {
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
    // WHAT COMES DOWN IS THE WORD AND NOTHING ELSE - asserted exactly, because this IS 1.6's rule: an event
    // may say "look", and only a snapshot may say "this is so".
    assertEquals(await waited, { event: CLIENT_EVENT_SESSIONS });
    socket.close();
  });
});

Deno.test("client socket: the words are the vocabulary, and each one names its own snapshot", () => {
  // A THIRD WORD IS A DESIGN DECISION AND NOT AN EDIT, which is what this test is here to say: the two names
  // are pinned, and the rule for a third is in `loomd/routes.ts` beside them (delete the event: is the client
  // WRONG without it, or only late?).
  const words: string[] = [CLIENT_EVENT_SESSIONS, CLIENT_EVENT_PROVIDER];
  assertEquals(words, ["sessions", "provider"]);
  assertEquals(new Set(words).size, words.length, "two words, and they are different words");
});
