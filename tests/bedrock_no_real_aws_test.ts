/**
 * NO BEDROCK REQUEST FROM THIS SUITE CAN BE AIMED AT THE SERVICE.
 *
 * Measured 2026-10-09, before the wall existed: `deno test -A --parallel` over the ten Bedrock-touching
 * files, `--jobs 8`, three runs — one run produced `UnrecognizedClientException: The security token
 * included in the request is invalid.` That is an AWS RESPONSE BODY, parsed by the SDK's own protocol
 * layer, and the string is in neither this repo nor the SDK's npm cache, so it came over the wire from
 * `bedrock-runtime.*.amazonaws.com`. The same runs produced five to seven `connect ECONNREFUSED
 * 127.0.0.1:<port>` failures: requests aimed at a sibling's fake server that had already shut down.
 *
 * The mechanism is in `loom/providers/bedrock.ts`: the endpoint and the identity are read from the
 * PROCESS ENVIRONMENT when the `BedrockRuntimeClient` is CONSTRUCTED, and `discardClient()` (the fired
 * deadline's path, `loom/worker/agent.ts`) throws that client away so the next attempt builds a new
 * one. A rebuild landing between two `withFakeAws` windows therefore signs with the machine's own
 * `~/.aws` identity and points at the real regional endpoint — measured live the same day with the
 * SDK's `requestHandler` recording the target and refusing: the `default` profile's key, `us-east-1`,
 * `https://bedrock-runtime.us-east-1.amazonaws.com/model/<id>/converse`, and an HTTP 400
 * `ValidationException` carrying an AWS request id. That is the card's `Operation not allowed`, and it
 * is money.
 *
 * SO: `tests/fixtures/fake_rejecting_providers.ts` installs a WALL (`AWS_WALL`) as the process's
 * default bedrock endpoint, and `withFakeAws(null)` leaves it standing rather than deleting the
 * variable. These are the wall's teeth: each test measures WHERE a client built in a given condition
 * would send, with a request handler that records the target and then refuses. No socket is ever
 * opened, so the test costs nothing, cannot be fooled by a slow network, and fails the moment the wall
 * goes.
 *
 * WHAT THIS CANNOT SEE, said rather than pretended away: it builds the client the way
 * `BedrockProvider.#bedrock()` builds one (the same `resolveRegion()`/`awsCredentials()` defaults), not
 * through the provider's private client — and it cannot cover a test file that never imports the
 * fixture, which is where the wall is installed. `tests/bedrock_target_test.ts` covers the
 * injected-target half, and `tests/env_isolation_test.ts` keeps `AWS_*` writes in that one file.
 */
import { assert, assertEquals } from "@std/assert";
import { BedrockRuntimeClient, ConverseCommand } from "@aws-sdk/client-bedrock-runtime";
import { AWS_WALL, withFakeAws } from "./fixtures/fake_rejecting_providers.ts";

type ClientConfig = NonNullable<ConstructorParameters<typeof BedrockRuntimeClient>[0]>;

/** The identity every fake-AWS window hands out. A wall test must not read the machine's own. */
const FAKE = { accessKeyId: "AKIATEST", secretAccessKey: "secret" };

const MSGS = [{ role: "user" as const, content: [{ text: "hi" }] }];

/**
 * WHERE a client would send, without sending: the handler records the target and throws. The SDK's
 * own retry strategy calls it once per attempt, so every attempt is a data point rather than a gap.
 */
async function targetsOf(config: ClientConfig): Promise<string[]> {
  const targets: string[] = [];
  const handler = {
    metadata: { handlerProtocol: "http/1.1" },
    handle: (req: { hostname?: string; port?: number; path?: string }) => {
      targets.push((req.hostname ?? "?") + ":" + (req.port ?? "?") + (req.path ?? ""));
      return Promise.reject(new Error("LOCAL-REFUSAL: this handler never opens a socket"));
    },
    updateHttpClientConfig: () => {},
    httpHandlerConfigs: () => ({}),
  };
  const client = new BedrockRuntimeClient({
    ...config,
    requestHandler: handler as unknown as ClientConfig["requestHandler"],
  });
  try {
    await client.send(new ConverseCommand({ modelId: "test-model", messages: MSGS }));
  } catch {
    // The refusal, and every retry of it. The targets are the evidence.
  }
  return targets;
}

const WHY = "the machine's own ~/.aws identity would sign it, and the answer would be billed";

/** Every target is a loopback address: the service is not among them. */
function assertAllLoopback(targets: string[], where: string) {
  assert(targets.length > 0, "the client never chose a target, so this measured nothing: " + where);
  for (const t of targets) {
    const host = t.slice(0, t.indexOf(":"));
    assert(
      host === "127.0.0.1" || host === "localhost",
      where + " aimed a request at " + t + " — " + WHY,
    );
  }
}

Deno.test("between windows, a bedrock client is aimed at the WALL, never at the service", async () => {
  // The ambient environment, as a client built outside every window sees it: the endpoint the fixture
  // installed at import, and the region/identity a caller resolves the way the provider does.
  const targets = await targetsOf({ region: "us-east-1", credentials: FAKE });
  assertAllLoopback(targets, "a client built between two fake-AWS windows");
  const ambient = Deno.env.get("AWS_ENDPOINT_URL_BEDROCK_RUNTIME");
  // Not `=== AWS_WALL`: a SIBLING window may legitimately hold its own fake server there, and that is
  // still loopback. What must never be true is that it is the service.
  assert(
    ambient !== undefined && /^http:\/\/127\.0\.0\.1:\d+$/.test(ambient),
    "the process's default bedrock endpoint must be a loopback wall, found: " + ambient,
  );
});

Deno.test("a null window — no fake endpoint — is STILL a wall", async () => {
  await withFakeAws(null, async () => {
    const targets = await targetsOf({ region: "us-west-2", credentials: FAKE });
    assertAllLoopback(targets, "a client built inside withFakeAws(null)");
  });
});

Deno.test("a window still points at ITS server: the wall is not what a window means", async () => {
  const srv = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen: () => {} },
    () => Response.json({}),
  );
  const port = (srv.addr as Deno.NetAddr).port;
  try {
    await withFakeAws("http://127.0.0.1:" + port, async () => {
      const targets = await targetsOf({ region: "us-west-2", credentials: FAKE });
      assertAllLoopback(targets, "a client built inside a window");
      for (const t of targets) {
        assertEquals(
          t.slice(0, t.indexOf("/")),
          "127.0.0.1:" + port,
          "a window's own endpoint is what a client built in it sends to",
        );
      }
    });
  } finally {
    await srv.shutdown();
  }
});

Deno.test("the wall the fixture installs is the dead loopback, not a service", () => {
  assertEquals(AWS_WALL, "http://127.0.0.1:1");
});
