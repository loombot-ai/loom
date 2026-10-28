/**
 * THE WIRING, AGAINST A REAL LOOMD (card t20261025-042734-8733, the card's step 2): a subscription
 * handed over the SESSION SOCKET lands in the machine's own config; the machine's tick decides a
 * turn finished, encrypts, signs, and pushes DIRECTLY to the subscription's endpoint - no relay, no
 * account service, and the endpoint here is this test's own HTTP server; and a service that answers
 * 410 has its subscription pruned from the config, so a dead phone is not pushed to forever.
 *
 * THE DECISION LAYER'S RULES ARE NOT RE-TESTED HERE - `loomd_notify_test.ts` drives them purely.
 * What this file proves is the part a pure test cannot: the socket frame the page sends is read by
 * THIS server, the config file is written where the card says, and the bytes that leave the machine
 * decrypt to the decided format.
 */
import { assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { VIA_RELAY_HEADER } from "../loomd/auth.ts";
import { Registry } from "../loomd/registry.ts";
import { serveRegistry } from "../loomd/serve.ts";
import { pushPathOf } from "../loomd/push.ts";
import { encodeNotifyFrame, type NotifyAsk } from "../relay/protocol.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { bytesToB64url } from "../loomd/push_web.ts";
import { AUTH, sessionCookie } from "./authed.ts";
import { aBrowser, decrypt } from "./fixtures/push_decrypt.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const MARK = "boot-secret";
const RELAYED: Record<string, string> = { [VIA_RELAY_HEADER]: MARK };

/** A real loomd, with a relay link up, on a port nobody else has - the client-socket rig's shape. */
async function withLoomd(
  what: (base: string, reg: Registry, home: string) => Promise<void>,
  /**
   * WHAT THE RELAY LINK ANSWERS WHEN ASKED TO NOTIFY, and `undefined` for the ordinary box: the hosted path
   * (card t20261026-050930-1717) is the ONE thing here a test has to stand in for, because the other end is a
   * Durable Object on somebody else's edge. Every existing test leaves it out, and leave it out safely: they mint
   * the machine's own key, so `hosted` is false and nothing asks.
   */
  relayNotify?: (ask: NotifyAsk) => boolean,
): Promise<void> {
  const root = await scratchDir("notify_wiring_");
  const home = join(root, "home");
  await Deno.mkdir(home, { recursive: true });
  // A `scripted:` PROVIDER NAMES A FILE, and its first turn CALLS A TOOL THAT TAKES REAL TIME: the
  // tick observes the machine every 250ms, and a turn that starts and ends between two ticks is a
  // transition nothing can see - the tick would only ever have seen `idle`. A `sleep 3` is a turn
  // the tick catches mid-flight, the way every real provider turn is caught.
  const script = join(root, "script.json");
  await Deno.writeTextFile(
    script,
    JSON.stringify([{ tool: "repl_sh", args: { cmd: "sleep 3" } }, { final: "idle" }]),
  );
  const reg = new Registry({
    home,
    indexFile: join(home, ".loom", "loomd", "workspaces.json"),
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
    relay: {
      isOn: () => true,
      start: () => Promise.resolve(),
      stop: () => {},
      // THE BOX HANDS THE DECISION ON, so a test can see WHAT was asked for and not only that something was (card
      // t20261028-040757-2093). It is the same seam the hosted branch calls: a `(ask) => boolean`, absent when the
      // test mints the machine's own key and the hosted branch is never reached.
      notify: (ask) => relayNotify?.(ask) ?? true,
      tunnelMark: MARK,
    },
  });
  const base = "127.0.0.1:" + (server.addr as Deno.NetAddr).port;
  try {
    await what(base, reg, home);
  } finally {
    await server.shutdown();
    await reg.closeAll();
  }
}

/** The page's socket, opened the way a page opens one - down the link, with the door's mark. */
function openConversation(base: string, id: string): Promise<WebSocket> {
  const socket = new WebSocket("ws://" + base + "/a/" + encodeURIComponent(id) + "/ws", {
    headers: RELAYED,
  });
  return new Promise((resolve, reject) => {
    socket.onopen = () => resolve(socket);
    socket.onerror = () => reject(new Error("the page's own socket was refused"));
    setTimeout(() => reject(new Error("the page's own socket never opened")), 5000);
  });
}

function nextFrame(socket: WebSocket, ms = 10_000): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("no frame arrived within " + ms + "ms")), ms);
    socket.addEventListener("message", (event) => {
      clearTimeout(timer);
      resolve(JSON.parse(String(event.data)));
    }, { once: true });
  });
}

/** A fetch that carries the session cookie, exactly as a browser's would. */
async function call(
  base: string,
  home: string,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("cookie", await sessionCookie(home));
  return fetch("http://" + base + path, { ...init, headers });
}

/** THE PUSH SERVICE, STANDING IN FOR APPLE: one endpoint, every request recorded, and the status
 * the test tells it to answer - 201 while the phone lives, 410 the moment it is dead. */
function aPushService(): Promise<{
  url: string;
  requests: { headers: Headers; body: Uint8Array }[];
  status: () => number;
  setStatus: (s: number) => void;
  close: () => Promise<void>;
}> {
  const requests: { headers: Headers; body: Uint8Array }[] = [];
  let answering = 201;
  let server: Deno.HttpServer | undefined;
  const ready = new Promise<{ url: string; close: () => Promise<void> }>((resolve) => {
    server = Deno.serve({ hostname: "127.0.0.1", port: 0 }, async (req) => {
      requests.push({
        headers: req.headers,
        body: new Uint8Array(await req.arrayBuffer()),
      });
      return new Response(null, { status: answering });
    });
    const addr = server.addr as Deno.NetAddr;
    resolve({
      url: "http://127.0.0.1:" + addr.port + "/push",
      close: () => (server ? server.shutdown() : Promise.resolve()),
    });
  });
  return ready.then(({ url, close }) => ({
    url,
    requests,
    status: () => answering,
    setStatus: (s: number) => {
      answering = s;
    },
    close,
  }));
}

Deno.test("a subscription handed over a socket lands in the machine's config, and a bad one is refused", async () => {
  const push = await aPushService();
  try {
    await withLoomd(async (base, _reg, home) => {
      // THE STATE BEFORE ANYTHING: off, and no public key to subscribe with.
      const before = await (await call(base, home, "/apis/push")).json();
      // ABSENT, NOT NULL, when there is no key: the field is the public half, and there is none yet.
      assertEquals(before, { on: false });

      // THE FIRST TOGGLE'S ASK: the machine mints the key it signs with and serves the public
      // half. NO PASTE ANYWHERE - the answer is the half the page subscribes with.
      const mint = await call(base, home, "/apis/push/key", { method: "POST" });
      const keyed = await mint.json() as { ok: boolean; on: boolean; publicKey: string };
      assertEquals(mint.status, 200, JSON.stringify(keyed));
      assertEquals(keyed.ok, true);
      assertEquals(keyed.on, false, "a key with no subscription is not pushing yet");
      // THE FILE IS 0600: the private half is the machine's own secret, in its own workdir.
      assertEquals((Deno.statSync(pushPathOf(home)).mode ?? 0) & 0o777, 0o600);
      // THE SECOND ASK (a second device's toggle) lands on the SAME half: an existing key is never
      // regenerated, or the second toggle would break the first device's subscription.
      const again = await call(base, home, "/apis/push/key", { method: "POST" });
      assertEquals(((await again.json()) as { publicKey: string }).publicKey, keyed.publicKey);
      // AND THE GET AGREES with what the POST serves.
      const served = await (await call(base, home, "/apis/push")).json();
      assertEquals(served.on, false);
      assertEquals(served.publicKey, keyed.publicKey);

      // A SESSION, so this page holds a session socket.
      const made = await call(base, home, "/apis/sessions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: "the wiring test's session" }),
      });
      assertEquals(made.status, 200, await made.clone().text());
      const { id } = await made.json() as { id: string };
      const socket = await openConversation(base, id);

      // THE HAND-OVER, and the machine answers on the socket - correlated by the request's id.
      // THE SUBSCRIPTION IS MADE WITH THE SERVED HALF: this is the machine's own crypto acceptance
      // answering a page that did nothing but ask.
      const browser = await aBrowser();
      socket.send(JSON.stringify({
        type: "notify-subscribe",
        id: "r1",
        subscription: {
          endpoint: push.url,
          expirationTime: null,
          keys: browser.keys,
          applicationServerKey: keyed.publicKey,
        },
      }));
      const answer = await nextFrame(socket);
      assertEquals(answer.type, "notify-saved");
      assertEquals(answer.id, "r1");
      assertEquals(answer.error, undefined);

      // ON DISK, in the workdir's own file - the card's "the machine stores it in its own config".
      const file = JSON.parse(await Deno.readTextFile(pushPathOf(home)));
      assertEquals(file.subscriptions.length, 1);
      assertEquals(file.subscriptions[0].endpoint, push.url);
      const state = await (await call(base, home, "/apis/push")).json();
      assertEquals(state.on, true);

      // AND A SUBSCRIPTION MADE FOR ANOTHER KEY is refused with the sentence, not stored.
      socket.send(JSON.stringify({
        type: "notify-subscribe",
        id: "r2",
        subscription: {
          endpoint: push.url + "2",
          keys: browser.keys,
          applicationServerKey: bytesToB64url(new Uint8Array(65).fill(7)),
        },
      }));
      const refusal = await nextFrame(socket);
      assertEquals(refusal.type, "notify-saved");
      assertEquals(refusal.id, "r2");
      assertStringIncludes(String(refusal.error), "different VAPID key");
      assertEquals(
        JSON.parse(await Deno.readTextFile(pushPathOf(home))).subscriptions.length,
        1,
        "a refused subscription was stored",
      );
      socket.close();
    });
  } finally {
    await push.close();
  }
});

Deno.test("a finished turn is pushed to the subscription, and a 410 prunes it", async () => {
  const push = await aPushService();
  // THE SERVICE'S ANSWER, from the first push on: the phone is gone. The test still records the
  // request (so the format is judged), and the machine is told what a real dead subscription gets.
  push.setStatus(410);
  try {
    await withLoomd(async (base, _reg, home) => {
      // THE MACHINE MINTS ITS OWN KEY - the toggle's ask - and the subscription below is made with
      // the half the answer serves, exactly as the page subscribes with it.
      const mint = await call(base, home, "/apis/push/key", { method: "POST" });
      const answered = await mint.json() as { publicKey: string };
      assertEquals(mint.status, 200, JSON.stringify(answered));
      const { publicKey } = answered;
      const browser = await aBrowser();

      // THE SESSION FIRST: its turn runs for three seconds, so the subscription below is in place
      // while the machine is mid-turn, and the transition the tick decides is the one it WATCHED -
      // running, then idle, then the grace, then the push.
      const made = await call(base, home, "/apis/sessions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: "the wiring test's turn" }),
      });
      assertEquals(made.status, 200, await made.clone().text());
      const { id } = await made.json() as { id: string };
      // THE NAME THE NOTIFICATION CARRIES is the row's - the session is named by its first request,
      // the same derivation the panel reads - so the row, not the POST answer, is what the test
      // holds the body up against.
      const rows = await (await call(base, home, "/apis/sessions")).json();
      const title = (rows as { id: string; title: string }[]).find((r) => r.id === id)?.title;

      const socket = await openConversation(base, id);
      socket.send(JSON.stringify({
        type: "notify-subscribe",
        id: "r1",
        subscription: {
          endpoint: push.url,
          keys: browser.keys,
          applicationServerKey: publicKey,
        },
      }));
      const answer = await nextFrame(socket);
      assertEquals(
        answer.error,
        undefined,
        "the subscription was refused: " + JSON.stringify(answer),
      );

      // THE SECOND TURN, sent the way the page sends one, ends idle - a transition - and the grace
      // (6.5s) runs out on a later tick. THE PUSH IS THE ASSERTION: the machine pushed DIRECTLY to
      // this endpoint - no relay, no account service - encrypted, signed, and carrying the decided
      // format and nothing else. The second message queues behind the turn still running; the
      // transition the tick decides belongs to whichever turn the tick watched end.
      socket.send(JSON.stringify({ type: "send", text: "the second turn, which notifies" }));
      const deadline = Date.now() + 30_000;
      while (push.requests.length === 0) {
        if (Date.now() > deadline) {
          throw new Error(
            "no push arrived within 30s - the transition was never decided, or the push failed",
          );
        }
        await new Promise((r) => setTimeout(r, 250));
      }
      const req = push.requests[0];
      assertEquals(req.headers.get("content-encoding"), "aes128gcm");
      assertEquals(req.headers.get("content-type"), "application/octet-stream");
      assertEquals(req.headers.get("ttl"), "86400");
      assertStringIncludes(req.headers.get("authorization") ?? "", "vapid t=");
      const opened = JSON.parse(new TextDecoder().decode(await decrypt(req.body, browser)));
      assertEquals(opened.title, "loom");
      assertEquals(opened.subtitle, Deno.hostname());
      assertEquals(opened.body, title + " - a turn finished");
      assertEquals(opened.tag, title);

      // THE SERVICE SAYS THE PHONE IS GONE: this endpoint has answered every push 410, so the push
      // above was both delivered to the test AND refused by the service - and the config stops
      // holding a subscription the service has said is dead.
      const prunedDeadline = Date.now() + 30_000;
      for (;;) {
        const file = JSON.parse(await Deno.readTextFile(pushPathOf(home)));
        if (file.subscriptions.length === 0) break;
        if (Date.now() > prunedDeadline) {
          throw new Error(
            "the subscription was never pruned: the config still holds " +
              JSON.stringify(file.subscriptions),
          );
        }
        await new Promise((r) => setTimeout(r, 250));
      }
      const off = await (await call(base, home, "/apis/push")).json();
      assertEquals(off, { on: false, publicKey });
      socket.close();
    });
  } finally {
    await push.close();
  }
});

removeScratchAtEnd();

Deno.test("on a relay with no key of its own, a decided transition is ONE FRAME and no push", async () => {
  // THE HOSTED SHAPE (card t20261026-050930-1717): this machine never mints a VAPID key, because the key an edge
  // page subscribes with belongs to the SERVICE. What leaves the machine is one frame up the device socket - and
  // the decision that produced it is the same `NotifyDecider` the test above drives, because both shapes come
  // through the same tick.
  const frames: string[] = [];
  await withLoomd(async (base, _reg, home) => {
    // NOTHING IS MINTED, and nothing is subscribed on this machine: `/apis/push` says off, which is what makes the
    // `hosted` branch the one under test rather than the direct push.
    const state = await (await call(base, home, "/apis/push")).json();
    assertEquals(state.on, false);

    const made = await call(base, home, "/apis/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "the hosted wiring test's turn" }),
    });
    assertEquals(made.status, 200, await made.clone().text());
    const { id } = await made.json() as { id: string };
    const socket = await openConversation(base, id);
    socket.send(JSON.stringify({ type: "send", text: "the second turn, which notifies" }));

    // THE GRACE IS 6.5 SECONDS AND THE TICK IS 250ms, so this waits for a decision rather than for a clock.
    const deadline = Date.now() + 30_000;
    while (frames.length === 0) {
      if (Date.now() > deadline) {
        throw new Error(
          "no notify frame was asked for within 30s - the hosted branch was never reached",
        );
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    // ONE FRAME PER DECISION, and what crosses is the DECISION: the session the turn was in and one of three state
    // words. The machine's name, the session's NAME and the sentence are not in it - and neither is a byte of what
    // the turn said. This is the whole of the machine's half of a hosted notification (card t20261028-040757-2093).
    assertEquals(frames.length, 1);
    assertEquals(JSON.parse(frames[0]), {
      loom: "notify",
      session: id,
      state: "finished",
    });
    assertEquals(Object.keys(JSON.parse(frames[0])), ["loom", "session", "state"]);
    // AND NO TRANSCRIPT: the words the turn carried appear nowhere in the frame.
    assertEquals(frames[0].includes("the second turn"), false);
    socket.close();
  }, (ask) => {
    // THE DECISION ITSELF, which is what the box is handed: two fields and no third. The frame above is this, encoded.
    assertEquals(Object.keys(ask).sort(), ["session", "state"]);
    frames.push(encodeNotifyFrame(ask));
    return true;
  });
});
