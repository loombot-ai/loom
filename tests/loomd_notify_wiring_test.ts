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
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { bytesToB64url } from "../loomd/push_web.ts";
import { AUTH, sessionCookie } from "./authed.ts";
import { aBrowser } from "./fixtures/push_decrypt.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const MARK = "boot-secret";
const RELAYED: Record<string, string> = { [VIA_RELAY_HEADER]: MARK };

/** A real loomd, with a relay link up, on a port nobody else has - the client-socket rig's shape. */
async function withLoomd(
  what: (base: string, reg: Registry, home: string) => Promise<void>,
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
      // NOTHING ASKS THIS ANY MORE (card t20261028-172947-31f9): the hosted branch of `notifyTick` is a no-op and
      // the self-hosted path signs its own pushes, so the link carries a frame nobody sends. It stays because
      // `RelayHandle` is the link's own shape and a hole in it would be a second thing to argue about.
      notify: () => true,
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

Deno.test("a finished turn is pushed to NOBODY, and the subscription is kept", async () => {
  // **THE PRODUCT'S ONE TRIGGER, WIRED** (card t20261031-213512-50fb): `notify.ts` `NOTIFY_ON` is `asked`
  // alone, so a turn that merely ENDS must not reach a subscription - and this is the end-to-end half of the
  // pure test in `tests/loomd_notify_test.ts`, through a real loomd, a real config file, a real push service
  // and a subscription handed over a real session socket.
  //
  // WHAT THIS FILE STOPPED BEING, said plainly: it used to drive a FINISHED turn through the self-hosted push
  // and assert the sealed payload, the VAPID header, the format and the 410 prune. Those four are still
  // covered - the crypto byte-for-byte in `tests/loomd_push_test.ts`, the format in `tests/loomd_notify_test.ts`,
  // the prune in `tests/loomd_push_test.ts`'s table - and what is NOT covered by any test tonight is the
  // SELF-HOSTED send driven by an ASK, because producing an app's ask needs an app in a rig and the account
  // path is the one with a live end-to-end proof. Said here rather than left to be discovered.
  const push = await aPushService();
  // THE SERVICE WOULD SAY THE PHONE IS GONE IF ANYTHING WERE SENT: so a push that arrives is a push this
  // machine should never have made, and the 410 also proves that nothing was pruned behind the assertion.
  push.setStatus(410);
  try {
    await withLoomd(async (base, _reg, home) => {
      const mint = await call(base, home, "/apis/push/key", { method: "POST" });
      const answered = await mint.json() as { publicKey: string };
      assertEquals(mint.status, 200, JSON.stringify(answered));
      const { publicKey } = answered;
      const browser = await aBrowser();

      const made = await call(base, home, "/apis/sessions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: "the wiring test's turn" }),
      });
      assertEquals(made.status, 200, await made.clone().text());
      const { id } = await made.json() as { id: string };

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

      // THE TURN ENDS - the exact transition that used to push - and the grace (6.5s) runs out on a later
      // tick. The window below is 9s: long enough for the grace plus two ticks, and the assertion is the
      // ABSENCE of a request.
      socket.send(JSON.stringify({ type: "send", text: "the second turn, which must not notify" }));
      await new Promise((r) => setTimeout(r, 9_000));
      assertEquals(
        push.requests.length,
        0,
        "a finished turn pushed " + push.requests.length + " time(s), and it must push none",
      );
      // AND NOTHING WAS PRUNED: a subscription is only removed when a push service answers 404/410 to a push
      // this machine actually sent, and it sent none.
      const file = JSON.parse(await Deno.readTextFile(pushPathOf(home)));
      assertEquals(file.subscriptions.length, 1);
      const off = await (await call(base, home, "/apis/push")).json();
      assertEquals(off, { on: true, publicKey });
      socket.close();
    });
  } finally {
    await push.close();
  }
});

removeScratchAtEnd();
