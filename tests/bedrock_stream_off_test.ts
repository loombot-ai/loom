/**
 * `#stream=off`: A BEDROCK SPEC CAN START ON THE NON-STREAMED CONVERSE.
 *
 * Some proxies in front of Bedrock serve `/model/<id>/converse` and answer `/model/<id>/converse-stream`
 * with a 404 (`UnknownOperationException`). The provider streams by default, and its runtime fallback to
 * `Converse` fires only on the IAM refusal of `InvokeModelWithResponseStream` — never on a 404 — so such a
 * proxy could not be used at all. `bedrock:MODEL@URL#stream=off` (with `#http=1.1`, as
 * `#http=1.1&stream=off`) selects the non-streamed path from the first call.
 *
 * Every transport claim is asserted on WHAT THE STUB RECEIVED: a `node:http` (HTTP/1.1, like the proxies
 * this is for) server that serves `/converse` only. `withFakeAws(null)` puts the ambient endpoint at the
 * wall, so a spec whose `@URL` were dropped fails to connect instead of reaching real AWS.
 */
import http from "node:http";
import { join } from "@std/path";
import { assert, assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { makeProvider, splitModelSpec, takeSpecFragment } from "../loom/providers/factory.ts";
import { clearProviderRegistry, registerProviders } from "../loom/providers/config.ts";
import {
  FIRST_EVENT_MS,
  NONSTREAM_TURN_MS,
  nonStreamTurnMs,
  turnBoundMs,
} from "../loom/providers/retry.ts";
import { ScriptedProvider } from "../loom/providers/scripted.ts";
import { DEFAULT_MAX_CONTEXT, Rollout } from "../loom/worker/rollout.ts";
import { withFakeAws } from "./fixtures/fake_rejecting_providers.ts";
import { ttlFloor } from "./rollout_fixtures.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/** A complete non-streamed Converse reply, as the service returns it. */
const RES = {
  output: { message: { role: "assistant", content: [{ text: "ok" }] } },
  stopReason: "end_turn",
  usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
  metrics: { latencyMs: 1 },
};

/** A proxy that serves the non-streamed Converse ONLY: every other path is the proxy's 404. */
async function converseOnlyStub() {
  const paths: string[] = [];
  const server = http.createServer((req, res) => {
    const path = req.url ?? "";
    paths.push(path);
    req.resume();
    req.on("end", () => {
      if (/^\/model\/[^/]+\/converse$/.test(path)) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(RES));
        return;
      }
      res.writeHead(404, {
        "content-type": "application/json",
        "x-amzn-errortype": "UnknownOperationException",
      });
      res.end(JSON.stringify({ message: "Unknown operation" }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    paths,
    url: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

const MSGS = [{ role: "user" as const, content: "hi" }];

Deno.test("#stream=off: the turn is answered by /converse, with no streaming attempt", async () => {
  const srv = await converseOnlyStub();
  try {
    await withFakeAws(null, async () => {
      const provider = await makeProvider(`bedrock:test-model@${srv.url}#http=1.1&stream=off`);
      assertEquals(provider.streams, false, "non-streamed from the FIRST call, not discovered");
      assertEquals((await provider.generate(MSGS, [])).text, "ok");
      assertEquals(
        srv.paths,
        ["/model/test-model/converse"],
        "one request, and never converse-stream",
      );
    });
  } finally {
    await srv.close();
  }
});

Deno.test("#stream=off on an ENTRY's spec reaches the same path", async () => {
  const srv = await converseOnlyStub();
  registerProviders({ providers: { awsbox: { protocol: "bedrock", region: "eu-west-3" } } });
  try {
    await withFakeAws(null, async () => {
      const provider = await makeProvider(`awsbox:test-model@${srv.url}#http=1.1&stream=off`);
      assertEquals((await provider.generate(MSGS, [])).text, "ok");
      assertEquals(srv.paths, ["/model/test-model/converse"]);
    });
  } finally {
    clearProviderRegistry();
    await srv.close();
  }
});

Deno.test("without #stream=off: unchanged — ConverseStream is asked for, and the proxy's 404 fails the call", async () => {
  const srv = await converseOnlyStub();
  try {
    await withFakeAws(null, async () => {
      const provider = await makeProvider(`bedrock:test-model@${srv.url}#http=1.1`);
      assertEquals(provider.streams, true);
      await assertRejects(() => provider.generate(MSGS, []));
      assert(srv.paths.length >= 1, "the stream request reached the stub");
      for (const p of srv.paths) assertEquals(p, "/model/test-model/converse-stream");
      assertEquals(provider.streams, true, "a 404 is not the IAM refusal: no fallback, no latch");
    });
  } finally {
    await srv.close();
  }
});

Deno.test("parsing: #stream=off alone, with #http=1.1 either way round, and near-misses left alone", () => {
  const form = "bedrock:MODEL_ID@URL";
  const u = "http://proxy:4000/v1?x=1";
  assertEquals(splitModelSpec(`m@${u}#stream=off`, "s", form), {
    model: "m",
    baseUrl: u,
    nonStream: true,
  });
  for (const frag of ["#http=1.1&stream=off", "#stream=off&http=1.1"]) {
    assertEquals(
      splitModelSpec(`m@${u}${frag}`, "s", form),
      { model: "m", baseUrl: u, http1: true, nonStream: true },
      frag,
    );
  }
  // `#http=1.1` alone is exactly what it was: no `stream` key at all.
  assertEquals(splitModelSpec(`m@${u}#http=1.1`, "s", form), {
    model: "m",
    baseUrl: u,
    http1: true,
  });
  // READ FROM THE LAST '#': loom's trailing fragments come off, a fragment of the URL's own before them stays.
  assertEquals(takeSpecFragment(`${u}#section#http=1.1`), { baseUrl: `${u}#section`, http1: true });
  // AND ONE FRAGMENT IS THE WHOLE OF WHAT LOOM OWNS (2026-12-18): the part before the last `#` is the URL's, even
  // when it spells a flag loom knows - walking back past the last `#` is how a URL's own fragment gets eaten.
  assertEquals(takeSpecFragment(`${u}#section#http=1.1#stream=off`), {
    baseUrl: `${u}#section#http=1.1`,
    nonStream: true,
  });
  // A '#' part holding anything loom does not own is the URL's, WHOLE — not half-consumed.
  for (
    const frag of [
      "#stream=false",
      "#STREAM=off",
      "#http=1.1&section",
      "#section",
      "#stream=off#section",
      "#",
    ]
  ) {
    assertEquals(takeSpecFragment(u + frag), { baseUrl: u + frag }, frag);
  }
});

const VAR = "LOOM_FIRST_EVENT_MS";
async function withEnv<T>(value: string | undefined, fn: () => Promise<T> | T): Promise<T> {
  const before = Deno.env.get(VAR);
  if (value === undefined) Deno.env.delete(VAR);
  else Deno.env.set(VAR, value);
  try {
    return await fn();
  } finally {
    if (before === undefined) Deno.env.delete(VAR);
    else Deno.env.set(VAR, before);
  }
}

Deno.test("the non-streamed bound: 480 s by default, RAISED by a larger LOOM_FIRST_EVENT_MS, never lowered", async () => {
  await withEnv(undefined, () => assertEquals(nonStreamTurnMs(), NONSTREAM_TURN_MS));
  await withEnv("900000", () => assertEquals(nonStreamTurnMs(), 900_000));
  // A small value (a test's, or a buffering-proxy setting under 8 min) must not shrink the whole-call bound.
  await withEnv("1500", () => assertEquals(nonStreamTurnMs(), NONSTREAM_TURN_MS));
});

Deno.test("turnBoundMs, the bound the agent loop arms: non-streamed honours the raise, streamed is first-event", async () => {
  await withEnv("900000", () => assertEquals(turnBoundMs(false), 900_000));
  await withEnv(undefined, () => assertEquals(turnBoundMs(undefined), FIRST_EVENT_MS));
  await withEnv("900000", () => assertEquals(turnBoundMs(true), 900_000));
});

/** Collect what goes to stderr, so a warning can be asserted rather than hoped for. */
async function withStderr<T>(fn: () => Promise<T> | T): Promise<{ value: T; lines: string[] }> {
  const lines: string[] = [];
  const real = console.error;
  console.error = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
  try {
    return { value: await fn(), lines };
  } finally {
    console.error = real;
  }
}

Deno.test("a junk LOOM_FIRST_EVENT_MS on the non-streamed path names the bound IN FORCE, once", async () => {
  const { value, lines } = await withStderr(() =>
    withEnv("10m", () => [turnBoundMs(false), turnBoundMs(false), turnBoundMs(false)])
  );
  assertEquals(value, [NONSTREAM_TURN_MS, NONSTREAM_TURN_MS, NONSTREAM_TURN_MS]);
  assertEquals(lines.length, 1, "one warning for three calls: " + JSON.stringify(lines));
  assertStringIncludes(lines[0], '"10m"');
  assertStringIncludes(lines[0], "480s non-streamed bound");
  assertEquals(lines[0].includes("120s"), false, "no claim of the 120 s first-event bound");
});

/** A scripted provider that says it does not stream, the way `#stream=off` makes bedrock say it. */
class NonStreaming extends ScriptedProvider {
  readonly streams = false;
}

/** Non-streaming, and its FIRST call fails as a 500 would (not a 503: that is a throttle round,
 * `throttled`, retried by `withTurnDeadline`); later calls are the script's. */
class NonStreamingFailsOnce extends NonStreaming {
  #failed = false;
  override generate(...a: Parameters<ScriptedProvider["generate"]>) {
    if (this.#failed) return super.generate(...a);
    this.#failed = true;
    return Promise.reject(
      Object.assign(new Error("Internal Server Error"), {
        name: "InternalServerException",
        $metadata: { httpStatusCode: 500 },
      }),
    );
  }
}

async function usageRows(provider: ScriptedProvider) {
  const workdir = await scratchDir("loom-stream-off-");
  const runDir = join(workdir, "run-20261219T000000");
  const rollout = new Rollout({
    workdir,
    logDir: runDir,
    maxContext: DEFAULT_MAX_CONTEXT,
    maxProcesses: 8,
    replWaitMs: 30_000,
    rolloutTtlSec: ttlFloor(60),
    task: "ROOT: work",
    provider,
  });
  try {
    await rollout.run();
    const text = await Deno.readTextFile(join(runDir, "root", "trace", "usage.jsonl"));
    return text.trim().split("\n").map((l) => JSON.parse(l));
  } finally {
    await rollout.close();
  }
}

Deno.test("the trace says which path a call took: usage.jsonl carries streamed:false only when it was not", async () => {
  const usage = { input: 1, output: 1 };
  const [off] = await usageRows(new NonStreaming([{ final: "done", usage }]));
  assertEquals(off.streamed, false, JSON.stringify(off));
  const [on] = await usageRows(new ScriptedProvider([{ final: "done", usage }]));
  assertEquals(
    "streamed" in on,
    false,
    "a streamed call's line is unchanged: " + JSON.stringify(on),
  );
  assertStringIncludes(JSON.stringify(on), '"status":"ok"');
});

Deno.test("a FAILED non-streamed call's usage line carries streamed:false too", async () => {
  const rows = await usageRows(
    new NonStreamingFailsOnce([{ final: "done", usage: { input: 1, output: 1 } }]),
  );
  const failed = rows.filter((r) => r.status === "error");
  assertEquals(
    failed.length >= 1,
    true,
    "the failed attempt wrote a line: " + JSON.stringify(rows),
  );
  for (const r of failed) assertEquals(r.streamed, false, JSON.stringify(r));
});

removeScratchAtEnd();
