/**
 * THE HOSTED SENDER, AS TESTS (card t20261031-213512-50fb): what this machine says to the account, with what
 * credential, and what it says when the account says no.
 *
 * NOTHING HERE NEEDS A NETWORK, AN ACCOUNT OR A MACHINE: `sendHostedNotice` takes the `fetch` it is given, so
 * one stub is the whole of the far end. What the stub is FOR is the pinned shape - a POST to the device's own
 * path, the device session in a header and never in a URL, and a body of exactly three fields, none of which
 * a transcript could reach.
 */
import { assertEquals, assertStringIncludes } from "@std/assert";
import { HOSTED_TIMEOUT_MS, hostedNotifyPath, sendHostedNotice } from "../loomd/notify_account.ts";

/** The account as a machine holds it: one origin, one device, one session. */
const DEPS = {
  origin: "https://account.example.test",
  deviceId: "391719646ec02b295b6fb7270cc9ce17",
  session: "device-session-token-9b30",
};

/** One captured request, as the far end would have seen it. */
interface Captured {
  readonly url: string;
  readonly method: string;
  readonly headers: Headers;
  readonly body: string;
}

/** A `fetch` that records the one call and answers with `status` and a JSON body. */
function stub(status: number, body: unknown = {}): { fetch: typeof fetch; sent: Captured[] } {
  const sent: Captured[] = [];
  const fetchImpl = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const request = input as Request;
    sent.push({
      url: String(input),
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? init.body : "",
    });
    void request;
    return Promise.resolve(
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      }),
    );
  };
  return { fetch: fetchImpl as unknown as typeof fetch, sent };
}

Deno.test("the path names the device the credential proves, and nothing else", () => {
  assertEquals(
    hostedNotifyPath("391719646ec02b295b6fb7270cc9ce17"),
    "/devices/391719646ec02b295b6fb7270cc9ce17/notify",
  );
});

Deno.test("one POST, the session in a header, and a body of exactly three fields", async () => {
  const { fetch, sent } = stub(200, { subscriptions: 2, sent: 2, pruned: 0, failed: 0 });
  const verdict = await sendHostedNotice(
    { ...DEPS, fetch },
    { session: "s-0042", state: "asked", name: "fix the red gates" },
  );
  // A SENT NOTIFICATION IS AN EMPTY VERDICT, which is what makes the tick's log line disappear when things work.
  assertEquals(verdict, "");
  assertEquals(sent.length, 1);
  assertEquals(sent[0].method, "POST");
  assertEquals(sent[0].url, "https://account.example.test/devices/" + DEPS.deviceId + "/notify");
  // THE CREDENTIAL IS A HEADER AND NEVER A QUERY - a URL ends up in a log and a header does not.
  assertEquals(sent[0].headers.get("authorization"), "Bearer " + DEPS.session);
  assertEquals(sent[0].url.includes(DEPS.session), false, "the session is in the URL");
  // AND THE WHOLE OF WHAT LEAVES: a session id, one state word, the session's name. A field a transcript could
  // reach - a message, a tool result, a path, a model's sentence - would fail this line.
  assertEquals(JSON.parse(sent[0].body), {
    session: "s-0042",
    state: "asked",
    name: "fix the red gates",
  });
  assertEquals(Object.keys(JSON.parse(sent[0].body)).sort(), ["name", "session", "state"]);
});

Deno.test("the account's refusal is a sentence, not an exception", async () => {
  // A REFUSED CREDENTIAL: the machine signed out, or the row was revoked. The tick must keep ticking.
  const refused = stub(401, { error: "no_device", message: "that machine is not signed in" });
  const verdict = await sendHostedNotice(
    { ...DEPS, fetch: refused.fetch },
    { session: "s-0042", state: "asked", name: "" },
  );
  assertStringIncludes(verdict, "401");
  assertStringIncludes(verdict, "no_device");
  // A DEPLOYMENT WITH NO PUSH KEY IS THE SAME KIND OF ANSWER (503 `no_push_key`), and so is a proxy's HTML page:
  // the body is read with a guard, so a `SyntaxError` never reaches the log where the status should be.
  const noKey = stub(503, { error: "no_push_key" });
  assertStringIncludes(
    await sendHostedNotice({ ...DEPS, fetch: noKey.fetch }, {
      session: "s-0042",
      state: "asked",
      name: "",
    }),
    "no_push_key",
  );
  const html = (() =>
    Promise.resolve(
      new Response("<html>bad gateway</html>", {
        status: 502,
        headers: { "content-type": "text/html" },
      }),
    )) as unknown as typeof fetch;
  assertStringIncludes(
    await sendHostedNotice({ ...DEPS, fetch: html }, {
      session: "s-0042",
      state: "asked",
      name: "",
    }),
    "502",
  );
});

Deno.test("an unreachable account is one line, never a throw", async () => {
  const dead =
    (() => Promise.reject(new TypeError("connection refused"))) as unknown as typeof fetch;
  assertStringIncludes(
    await sendHostedNotice({ ...DEPS, fetch: dead }, {
      session: "s-0042",
      state: "asked",
      name: "",
    }),
    "unreachable",
  );
});

Deno.test("a send is bounded, so a tick cannot pile up on a silent account", () => {
  // THE ONLY NUMBER HERE THAT IS A POLICY: the tick runs four times a second and must never await this.
  assertEquals(HOSTED_TIMEOUT_MS, 5000);
});
