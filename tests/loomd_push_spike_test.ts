/**
 * THE SPIKE'S OWN JUDGMENTS (card t20261027-035613-3b36). What can be judged here is everything
 * except the one question the card asks, which only a phone can answer - so this file is about the
 * three ways the spike could return a FALSE answer:
 *
 *   1. **The worker never asks.** The receipt is the measurement, so the source string is RUN against
 *      a fake `self`, a fake `clients` and a fake `fetch` (`tests/relay_sw_source_test.ts` judges
 *      loom's edge worker the same way) - and the assertion is that BOTH matchAll questions are asked,
 *      that an uncontrolled visible client is what makes `wouldSuppress` true, and that a hidden one
 *      does not.
 *   2. **The worker shows nothing.** iOS REVOKES the subscription of a worker that accepts a push and
 *      shows no banner (8733's measured rule). So a banner that fails to appear is asserted on the
 *      path where `matchAll` THROWS - because that is the case a careful worker gets wrong.
 *   3. **The push is not encrypted, or is pushed to the wrong device.** A plain JSON body is answered
 *      201 by the push service and dropped by the browser in silence (8733 again), and a subscription
 *      made for another VAPID key can never be pushed to. Both are judged here: a real loopback push
 *      service receives the record and the INDEPENDENT decryptor (`tests/fixtures/push_decrypt.ts`,
 *      written from the spec, not from `push_web.ts`) opens it.
 *
 * Plus the shapes the spike's own results depend on: the page outside the worker's scope really is
 * outside it (experiment D is worthless otherwise), and every route needs the token.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  SPIKE_LOG_PATH,
  SPIKE_MANIFEST_PATH,
  SPIKE_OTHER_PAGE_PATH,
  SPIKE_PAGE_PATH,
  SPIKE_SEND_PATH,
  SPIKE_STATE_PATH,
  SPIKE_SUBSCRIBE_PATH,
  SPIKE_SW_PATH,
  spikeRoute,
  spikeStatePath,
  SpikeStore,
  SW_SOURCE,
} from "../loomd/push_spike.ts";
import { PushStore } from "../loomd/push.ts";
import { aBrowser, decrypt } from "./fixtures/push_decrypt.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/** The token every real page carries; the mint is the store's, so a test uses the real one. */
const TOKEN_IN_THE_PAYLOAD = "spike-token-in-the-payload";

interface Posted {
  url: string;
  body: Record<string, unknown>;
}

interface Saw {
  notices: { title: string; options: Record<string, unknown> }[];
  posted: Posted[];
}

/**
 * RUN THE WORKER, exactly as the browser would: `new Function` over the served string, a `self` that
 * records what it was asked, and one `push` event.
 *
 * The two matchAll answers are given separately, because that IS the spike: `includeUncontrolled`
 * absent answers "the clients I control", and present answers "every client of this origin". A rig
 * that answered both the same way would report the card's answer as yes whatever iOS does.
 */
async function runWorker(opts: {
  controlled?: unknown[];
  everyone?: unknown[];
  throws?: boolean;
  payload?: Record<string, unknown> | null;
}): Promise<{ receipt: Record<string, unknown>; saw: Saw }> {
  const listeners: Record<string, ((event: unknown) => void)[]> = {};
  const saw: Saw = { notices: [], posted: [] };
  const self = {
    addEventListener: (type: string, fn: (event: unknown) => void) => {
      (listeners[type] ??= []).push(fn);
    },
    skipWaiting: () => {},
    clients: {
      claim: () => Promise.resolve(),
      openWindow: () => Promise.resolve(null),
      matchAll: (query: { includeUncontrolled?: boolean }) => {
        if (opts.throws === true) {
          return Promise.reject(new Error("matchAll is not available in this worker"));
        }
        return Promise.resolve(
          query.includeUncontrolled === true ? (opts.everyone ?? []) : (opts.controlled ?? []),
        );
      },
    },
    registration: {
      scope: "/push-spike/",
      active: { scriptURL: "/push-spike/sw.js" },
      showNotification: (title: string, options: Record<string, unknown>) => {
        saw.notices.push({ title, options });
        return Promise.resolve();
      },
    },
  };
  const payload = opts.payload === undefined
    ? { title: "push spike", k: TOKEN_IN_THE_PAYLOAD }
    : opts.payload;
  const event = {
    data: {
      byteLength: 42,
      json: () => payload,
      text: () => "",
    },
    waitUntil: (work: Promise<unknown>) => {
      waited = work;
    },
  };
  let waited: Promise<unknown> = Promise.resolve();
  const fetch = (url: string, init?: { body?: string }) => {
    saw.posted.push({ url, body: JSON.parse(String(init?.body)) });
    return Promise.resolve(new Response("{}", { status: 200 }));
  };
  new Function("self", "Notification", "fetch", SW_SOURCE)(
    self,
    { permission: "granted" },
    fetch,
  );
  const push = listeners.push?.[0];
  assert(push !== undefined, "the worker registers no push listener at all");
  push(event);
  await waited;
  assertEquals(saw.posted.length, 1, "the worker posted no receipt");
  return { receipt: saw.posted[0].body, saw };
}

Deno.test("the worker asks BOTH matchAll questions, and an uncontrolled visible client suppresses", async () => {
  const { receipt, saw } = await runWorker({
    // THE PRODUCT'S ARRANGEMENT: the worker controls nothing, and the page a person is looking at is
    // elsewhere on the origin - so only the includeUncontrolled answer can see it.
    controlled: [],
    everyone: [
      {
        url: "https://machine.test/push-spike-view/?k=x",
        visibilityState: "visible",
        focused: true,
      },
    ],
  });
  assertEquals(receipt.matchAllDefault, { count: 0, clients: [] });
  assertEquals(receipt.matchAllIncludeUncontrolled, {
    count: 1,
    clients: [{
      url: "https://machine.test/push-spike-view/?k=x",
      visibilityState: "visible",
      focused: true,
    }],
  });
  assertEquals(receipt.visibleCount, 1);
  assertEquals(receipt.wouldSuppress, true);
  assertEquals(receipt.scope, "/push-spike/");
  assertEquals(receipt.failure, null);
  // THE RECEIPT GOES TO THIS MACHINE, with the token that arrived inside the encrypted payload: the
  // worker has no other way to hold one, and a receipt posted without it is a 403 and a lost answer.
  assertEquals(saw.posted[0].url, "/push-spike/log?k=" + TOKEN_IN_THE_PAYLOAD);
  // AND THE BANNER SHOWS ANYWAY. The spike measures; it does not suppress. (What the product would do
  // is the `wouldSuppress` field, and the banner's own body says it out loud.)
  assertEquals(saw.notices.length, 1);
  assertStringIncludes(String(saw.notices[0].options.body), "same-origin 1, visible 1");
});

Deno.test("a client that says it is HIDDEN is not a reason to suppress", async () => {
  const { receipt } = await runWorker({
    controlled: [],
    everyone: [
      { url: "https://machine.test/push-spike/", visibilityState: "hidden", focused: false },
    ],
  });
  assertEquals(receipt.visibleCount, 0);
  assertEquals(receipt.wouldSuppress, false);
});

Deno.test("a worker that cannot ask still shows the banner, and says why it could not ask", async () => {
  const { receipt, saw } = await runWorker({ throws: true });
  assertStringIncludes(String(receipt.failure), "matchAll is not available");
  assertEquals(receipt.wouldSuppress, false);
  assertEquals(saw.notices.length, 1, "a push with no banner is a subscription iOS will revoke");
});

Deno.test("the page outside the worker's scope is really outside it", () => {
  // EXPERIMENT D IS THE CARD'S ANSWER, and it is only an answer if this page is uncontrolled. A
  // subdirectory would be inside the scope, and the spike would report a yes it never measured.
  assert(
    !SPIKE_OTHER_PAGE_PATH.startsWith(SPIKE_PAGE_PATH),
    SPIKE_OTHER_PAGE_PATH + " starts with " + SPIKE_PAGE_PATH + ": the worker would control it",
  );
  assertEquals(SPIKE_OTHER_PAGE_PATH, "/push-spike-view/");
});

/** One spike, in its own temp scope: a real PushStore (so the key is the machine's own mint) and a
 * real state file on disk, because the file IS the state. */
async function aSpike() {
  const scope = await scratchDir("loomd_push_spike_");
  const pushStore = PushStore.load(scope);
  const publicKey = await pushStore.ensureKey();
  const store = SpikeStore.load(scope);
  const said: string[] = [];
  const deps = { store, pushStore, say: (line: string) => said.push(line) };
  const token = store.token;
  const ask = async (
    path: string,
    init: { method?: string; body?: unknown; token?: string | null } = {},
  ): Promise<Response | undefined> => {
    const given = init.token === undefined ? token : init.token;
    const url = "http://machine.test" + path +
      (given === null ? "" : "?k=" + encodeURIComponent(given));
    const req = new Request(url, {
      method: init.method ?? "GET",
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
    return await spikeRoute(req, new URL(url), deps);
  };
  return { scope, pushStore, publicKey, store, said, deps, token, ask };
}

Deno.test("every route but the worker needs the token, and the refusal names the file", async () => {
  const spike = await aSpike();
  const refused = await spike.ask(SPIKE_STATE_PATH, { token: null });
  assertEquals(refused?.status, 403);
  assertStringIncludes(await refused!.text(), spikeStatePath(spike.scope));
  assertEquals((await spike.ask(SPIKE_PAGE_PATH, { token: "not-the-token" }))?.status, 403);
  // THE WORKER'S BYTES ARE PUBLIC ON PURPOSE: the browser fetches a registration's script itself, and
  // the token check here answered that fetch with a 403 - measured in a real Chrome, where the phone
  // would have seen only a button that did nothing.
  assertEquals((await spike.ask(SPIKE_SW_PATH, { token: null }))?.status, 200);
  // AND A PATH THAT IS NOT THE SPIKE'S FALLS THROUGH untouched, so the mount is one `if` and the
  // guard behind it still decides everything else.
  assertEquals(await spike.ask("/sessions"), undefined);
});

Deno.test("the page, the worker and the manifest are what the phone needs", async () => {
  const spike = await aSpike();
  const page = await spike.ask(SPIKE_PAGE_PATH);
  assertEquals(page?.status, 200);
  assertStringIncludes(page!.headers.get("content-type") ?? "", "text/html");
  const html = await page!.text();
  // THE ADDRESS THE PAGE REGISTERS, the manifest, and the key INLINED (the permission prompt must not
  // wait for a fetch), and the token, which is the only credential the page's requests carry.
  assertStringIncludes(html, SPIKE_SW_PATH);
  assertStringIncludes(html, SPIKE_MANIFEST_PATH);
  assertStringIncludes(html, JSON.stringify(spike.publicKey));
  assertStringIncludes(html, JSON.stringify(spike.token));
  assertStringIncludes(html, "applicationServerKey: decodeKey(PUBLIC_KEY)");

  const sw = await spike.ask(SPIKE_SW_PATH);
  assertEquals(sw?.status, 200);
  assertStringIncludes(sw!.headers.get("content-type") ?? "", "text/javascript");
  assertEquals(sw!.headers.get("service-worker-allowed"), SPIKE_PAGE_PATH);
  assertEquals(sw!.headers.get("cache-control"), "no-cache");

  const manifest = JSON.parse(await (await spike.ask(SPIKE_MANIFEST_PATH))!.text());
  assertEquals(manifest.display, "standalone");
  assertEquals(manifest.scope, SPIKE_PAGE_PATH);
  assertStringIncludes(manifest.start_url, "?k=" + encodeURIComponent(spike.token));

  // AND THE OTHER PAGE: no subscribe button, and no scope of its own.
  const other = await (await spike.ask(SPIKE_OTHER_PAGE_PATH))!.text();
  assertEquals(other.includes('id="on"'), false);
  assertStringIncludes(other, "outside the worker's scope");
});

Deno.test("a subscription made for another VAPID key is refused; the right one is kept, 0600", async () => {
  const spike = await aSpike();
  const browser = await aBrowser();
  const subscription = {
    endpoint: "https://push.example.test/send/abc",
    keys: browser.keys,
  };
  const wrong = await spike.ask(SPIKE_SUBSCRIBE_PATH, {
    method: "POST",
    body: { ...subscription, applicationServerKey: "another-key" },
  });
  assertEquals(wrong?.status, 400);
  assertStringIncludes(await wrong!.text(), "different VAPID key");
  assertEquals(spike.store.subscription, undefined);

  const right = await spike.ask(SPIKE_SUBSCRIBE_PATH, {
    method: "POST",
    body: { ...subscription, applicationServerKey: spike.publicKey },
  });
  assertEquals(right?.status, 200);
  assertEquals(await right!.json().then((j) => j.ok), true);
  assertEquals(spike.store.subscription?.endpoint, subscription.endpoint);

  const file = JSON.parse(await Deno.readTextFile(spikeStatePath(spike.scope)));
  assertEquals(file.subscription.endpoint, subscription.endpoint);
  assertEquals(file.token, spike.token);
  assertEquals((await Deno.stat(spikeStatePath(spike.scope))).mode! & 0o777, 0o600);
});

Deno.test("the machine pushes an encrypted record, and an independent reader opens it", async () => {
  const spike = await aSpike();
  const browser = await aBrowser();
  const received: { headers: Headers; body: Uint8Array }[] = [];
  const sink = Deno.serve({ hostname: "127.0.0.1", port: 0 }, async (req) => {
    received.push({ headers: req.headers, body: new Uint8Array(await req.arrayBuffer()) });
    return new Response(null, { status: 201 });
  });
  try {
    const endpoint = "http://127.0.0.1:" + sink.addr.port + "/push/abc";
    const subscribed = await spike.ask(SPIKE_SUBSCRIBE_PATH, {
      method: "POST",
      body: { endpoint, keys: browser.keys, applicationServerKey: spike.publicKey },
    });
    assertEquals(subscribed?.status, 200);
    assertEquals(
      (await (await spike.ask(SPIKE_STATE_PATH))!.json()).subscribed.service,
      "127.0.0.1",
    );

    const sent = await spike.ask(SPIKE_SEND_PATH, { method: "POST", body: { delay: 0 } });
    assertEquals(sent?.status, 200);
    const answer = await sent!.json();
    assertEquals(answer.ok, true);
    assertEquals(answer.status, 201);

    assertEquals(received.length, 1);
    const head = received[0].headers;
    assertEquals(head.get("content-encoding"), "aes128gcm");
    assertStringIncludes(head.get("authorization") ?? "", "vapid t=");
    // THE INDEPENDENT JUDGE: the decryptor is written from RFC 8291, not from the encryptor that
    // produced these bytes (8733's first round trip passed WITH a fault in it, because both ends were
    // the same hand).
    const opened = JSON.parse(new TextDecoder().decode(await decrypt(received[0].body, browser)));
    assertEquals(opened.title, "push spike");
    assertEquals(opened.tag, "push-spike");
    // THE TOKEN RIDES INSIDE THE RECORD, which is how the worker can post a receipt at all.
    assertEquals(opened.k, spike.token);
    assert(
      !new TextDecoder().decode(received[0].body).includes("push spike"),
      "the payload is readable in the body: this is not encrypted",
    );
    assert(spike.said.some((line) => line.includes("the push service took it")));
  } finally {
    await sink.shutdown();
  }
});

Deno.test("a delayed press is queued, and nothing waits for it", async () => {
  const spike = await aSpike();
  const browser = await aBrowser();
  // A DEAD LOOPBACK ENDPOINT: the point of this one is the ANSWER, not the delivery. A press that
  // returns "queued" without the push having been attempted is the behaviour a person needs - they are
  // about to leave the app, and a button that waits on a push service is a button that holds them.
  await spike.ask(SPIKE_SUBSCRIBE_PATH, {
    method: "POST",
    body: {
      endpoint: "http://127.0.0.1:9/push/dead",
      keys: browser.keys,
      applicationServerKey: spike.publicKey,
    },
  });
  const queued = await spike.ask(SPIKE_SEND_PATH, { method: "POST", body: { delay: 20 } });
  assertEquals(queued?.status, 200);
  assertEquals(await queued!.json(), { scheduled: 20 });
  assert(spike.said.some((line) => line.includes("queued for 20s")));
});

Deno.test("the worker's receipt lands in the machine's state, and its summary is one log line", async () => {
  const spike = await aSpike();
  const receipt = {
    at: 1_700_000_000_000,
    bytes: 42,
    scope: "/push-spike/",
    permission: "granted",
    matchAllDefault: { count: 0, clients: [] },
    matchAllIncludeUncontrolled: {
      count: 1,
      clients: [{ visibilityState: "visible", focused: true }],
    },
    visibleCount: 1,
    wouldSuppress: true,
    failure: null,
  };
  const posted = await spike.ask(SPIKE_LOG_PATH, { method: "POST", body: receipt });
  assertEquals(posted?.status, 200);
  const seen = await (await spike.ask(SPIKE_STATE_PATH))!.json();
  assertEquals(seen.receipts.length, 1);
  assertEquals(seen.receipts[0].wouldSuppress, true);
  // THE LINE A PERSON (AND THE CARD) READS: what the worker saw, and what the product would have done.
  assert(
    spike.said.some((line) =>
      line.includes("controlled 0, same-origin 1, visible 1") && line.includes("SUPPRESS")
    ),
    "the machine's log line did not say what the worker saw: " + spike.said.join(" | "),
  );
  // A receipt that is not an object is a refusal with a sentence, not a crash in the daemon.
  assertEquals((await spike.ask(SPIKE_LOG_PATH, { method: "POST", body: 7 }))?.status, 400);
});

removeScratchAtEnd();
