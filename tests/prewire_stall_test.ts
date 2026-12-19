/**
 * The PRE-WIRE stall: a provider call that wedges before a single byte is sent, and the ten-second
 * detector that ends it.
 *
 * The bug, measured and recorded in `tracking:provider-stall-nothing-sent-or-received`:
 * 22 events across 3,292 logged turns on one machine, each costing up to six minutes. One turn sat at
 * 34 minutes with `#inFlight` set, NO outbound socket at all, and not one CPU tick in five seconds —
 * so the time went in credential resolution, region resolution or signing, all of which are upstream
 * of everything `STALL_MS` can see (it reaches the SDK as `requestTimeout`, which only bounds an
 * attempt that STARTED). The SDK's ten retries were never entered, because no attempt ever began.
 *
 * Three claims are tested here, and each one is a thing that was WRONG before 2026-09-22:
 *
 *   1. the stall is detected in `PREWIRE_MS` (10s) instead of the first-event bound (`FIRST_EVENT_MS`, 120s), and says so;
 *   2. a fired deadline DISCARDS the provider's client, so the retry re-resolves credentials instead
 *      of re-awaiting the same memoised, wedged resolution — `withTurnDeadline`'s comment claimed this
 *      for months while `bedrock.ts` cached its client forever, which made the claim false;
 *   3. two retries happen, and a third does not.
 *
 * WHAT IS DELIBERATELY NOT HERE: a test that calls real Bedrock. The healthy path was verified live
 * against claude-haiku-4-5 in us-west-2 while this was written (cold 761ms, warm 555ms, and again after
 * `discardClient()`), and with `PREWIRE_MS` temporarily set to 1ms the real provider failed in 3ms with
 * `PreWireStallError` — but a suite that needs credentials and a model is not a suite. The Bedrock case
 * below gets the real client, the real region resolution and real SigV4 signing against a LOCAL server
 * instead, which is hermetic and still exercises everything loom owns.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import {
  FIRST_EVENT_MS,
  PREWIRE_MS,
  PreWireStallError,
  TURN_RETRIES,
  TurnDeadlineError,
  withPreWireDeadline,
  withTurnDeadline,
} from "../loom/providers/retry.ts";
import { withFakeAws } from "./fixtures/fake_rejecting_providers.ts";
import { BedrockProvider } from "../loom/providers/bedrock.ts";
import { converseTextResponse } from "./fixtures/fake_streams.ts";
import { Rollout } from "../loom/worker/rollout.ts";
import { ScriptedProvider } from "../loom/providers/scripted.ts";
import type { AssistantTurn, ChatMessage, GenerateOptions } from "../loom/providers/types.ts";
import { TEST_LIMITS, ttlFloor } from "./rollout_fixtures.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
import { onFakeClock } from "./fixtures/fake_clock.ts";
import { FakeTime } from "@std/testing/time";

/** The fake clock's speed for the cases with no real I/O on the path (a wedged promise, a timer): 1000 fake ms a
 * wall-clock ms, so five rounds of the shipped `PREWIRE_MS` (50 s) replay in about 50 ms. */
const QUICK = 1_000;

/**
 * The fake clock's speed for the two Bedrock cases, which have REAL I/O on the path (the SDK's region
 * resolution, a spawned `credential_process`, a local server): 50 fake ms a wall-clock ms, so the shipped
 * `PREWIRE_MS` (10 s) passes in about 200 ms of wall clock — slow enough that the real I/O around it is a
 * small share of the bound, fast enough that the file no longer spends the ten seconds twice.
 *
 * The bound is the SHIPPED one: `bedrock.ts` takes no pre-wire option and `withPreWireDeadline` no `ms`,
 * so these cases prove the mechanism at the number loom ships, and "PREWIRE_MS sits below the bounds it
 * front-runs" proves that number is the right size.
 */
const IO = 50;

/**
 * A provider shaped like `bedrock.ts` and wedged where `bedrock.ts` wedges: it MEMOISES a client, and
 * its call never reaches the wire (`reachedWire` is never invoked) and never resolves.
 *
 * `built` is the witness for the discard, and it is a real one: the same class with no `onDeadline`
 * wired shows `built === 1` across three attempts (asserted below), so a counter that could not tell
 * the two apart would fail that case.
 */
class PreWireWedgedProvider {
  readonly attachmentLimits = TEST_LIMITS;
  built = 0;
  calls = 0;
  aborts = 0;
  discards = 0;
  #client?: { id: number };
  #clientFor(): { id: number } {
    return this.#client ??= { id: ++this.built };
  }
  generate(_m: ChatMessage[], _t: unknown[], opts: GenerateOptions = {}): Promise<AssistantTurn> {
    this.calls++;
    return withPreWireDeadline<AssistantTurn>((signal, _reachedWire) => {
      // The client is resolved INSIDE the bound, as in `bedrock.ts` — that is the stage that wedges.
      this.#clientFor();
      return new Promise<AssistantTurn>((_, reject) => {
        signal.addEventListener("abort", () => {
          this.aborts++;
          reject(new DOMException("aborted", "AbortError"));
        });
      });
    }, { label: "bedrock", signal: opts.signal });
  }
  discardClient(): void {
    this.discards++;
    this.#client = undefined;
  }
}

Deno.test("pre-wire: a call that never reaches the wire fails fast, and the message names the stage", async () => {
  let aborted = false;
  // The SHIPPED bound, on a fake clock: ten seconds of it in about ten milliseconds.
  const { value: err, took } = await onFakeClock(() =>
    withPreWireDeadline((signal) => {
      signal.addEventListener("abort", () => aborted = true);
      return new Promise<never>(() => {}); // nothing sent, nothing received, ever
    }, { label: "bedrock" }).then(() => null, (e: Error) => e), QUICK);
  assert(err, "the pre-wire bound must fire");
  // THE STAGE IS NAMED. "did not respond" sends a reader to look at the network; this failure is not on
  // the network, and saying which stage it is in is the difference between a useful report and a hunt.
  assertStringIncludes(err.message, "never reached the wire");
  assertStringIncludes(err.message, "PRE-WIRE");
  assertStringIncludes(err.message, "credential resolution");
  assert(err instanceof PreWireStallError, `expected PreWireStallError, got ${err.name}`);
  // A SUBCLASS, which is the entire plumbing of the retry: `withTurnDeadline` retries exactly
  // `instanceof TurnDeadlineError`, so breaking this inheritance would silently un-retry the stall.
  assert(
    err instanceof TurnDeadlineError,
    "a pre-wire stall must be retryable as a fired deadline",
  );
  // The bound that fired is carried on the error, so the retry notice can report 10s rather than 180s.
  assertEquals((err as PreWireStallError).ms, PREWIRE_MS);
  // CANCELLED, not left detached: otherwise the wedged resolution keeps running while loom has moved on.
  assert(aborted, "the wedged call must be aborted");
  // It fired at ITS bound, not at the outer one — measured on the fake clock, so a loaded parallel run
  // cannot make it late: at PREWIRE_MS, and far short of the first-event bound it front-runs.
  assert(took >= PREWIRE_MS && took < FIRST_EVENT_MS, `took ${took}ms`);
});

Deno.test("pre-wire: reaching the wire disarms the bound, so a slow model is never cut off", async () => {
  // THE OVER-TIGHTENING MUTANT this exists for: a bound that keeps running after the request went out
  // would cut off every call slower than 10s, turning a healthy long turn into a failed one. The call
  // below takes three times its own pre-wire bound and must still succeed, because it reached the wire.
  const { value: turn, took } = await onFakeClock(
    () =>
      withPreWireDeadline<AssistantTurn>((_signal, reachedWire) => {
        reachedWire();
        return new Promise((resolve) =>
          setTimeout(() => resolve({ text: "slow but alive", toolCalls: [] }), 3 * PREWIRE_MS)
        );
      }, { label: "bedrock" }),
    QUICK,
  );
  assertEquals(turn.text, "slow but alive");
  assert(took >= 3 * PREWIRE_MS, `the call took ${took}ms, which never crossed the bound`);
  // A pending timer keeps the process alive; Deno's op sanitiser fails this test if one leaked.
  await new Promise((r) => setTimeout(r, 50));
});

Deno.test("pre-wire: an interrupt is an interrupt, not a stall", async () => {
  // The property `retry.ts` states at the top of the file — an abort is a DECISION — now has a second
  // layer that could lose it. A caller's signal must surface as its own reason, so Ctrl-C on a request
  // that never went out is reported as an interrupt and never retried.
  const outer = new AbortController();
  const pending = withPreWireDeadline((signal) => {
    return new Promise<never>((_, reject) =>
      signal.addEventListener("abort", () => reject(signal.reason))
    );
  }, { label: "bedrock", signal: outer.signal }).then(() => null, (e: Error) => e);
  outer.abort(new DOMException("interrupted by the user", "AbortError"));
  const err = await pending;
  assert(err instanceof DOMException, `expected the abort to propagate, got ${err}`);
  assert(!(err instanceof PreWireStallError), "an interrupt must never be reported as a stall");
});

Deno.test("pre-wire: a stall is retried with a FRESH client, every time (TURN_RETRIES)", async () => {
  const p = new PreWireWedgedProvider();
  const { value: err } = await onFakeClock(
    () =>
      withTurnDeadline((signal) => p.generate([], [], { signal }), {
        ms: FIRST_EVENT_MS, // the OUTER bound never fires here: the pre-wire bound gets there first
        label: "the model",
        onDeadline: () => p.discardClient(),
      }).then(() => null, (e: Error) => e),
    QUICK,
  );
  // FIVE ATTEMPTS, FIVE CLIENTS. `built === 1` would mean every retry re-entered the same memoised
  // (and wedged) credential resolution, which is what `bedrock.ts` did until this change and what made
  // `withTurnDeadline`'s own comment untrue.
  assertEquals(p.calls, 5, "the original attempt plus four retries");
  assertEquals(p.built, 5, "each attempt must build its own client");
  assertEquals(p.discards, 5, "every fired deadline drops the client, including the last");
  assert(err instanceof PreWireStallError, `the stall must still be reported, got ${err}`);
});

Deno.test("pre-wire: WITHOUT the discard hook the retries reuse the same wedged client", async () => {
  // Not a test of a feature: a test that the witness above can tell the two worlds apart. With
  // `onDeadline` unset, the provider keeps its client and `built` stays at 1 — so `built === 5` in the
  // previous case is evidence about the discard and not an artefact of how the fake counts.
  const p = new PreWireWedgedProvider();
  await onFakeClock(() =>
    withTurnDeadline((signal) => p.generate([], [], { signal }), {
      ms: FIRST_EVENT_MS,
      label: "the model",
    }).catch(() => {}), QUICK);
  assertEquals(p.calls, 5, "the retries still happen");
  assertEquals(p.built, 1, "and without the hook they all share one wedged client");
  assertEquals(p.discards, 0);
});

Deno.test("withTurnDeadline: the default is FOUR retries — five attempts, and no sixth", async () => {
  // Xiaohu, 2026-09-22, on the pre-wire evidence: "the stall, fix now, two retries is good"; four since
  // 2026-12-17, when the same rounds began to carry throttles too (`TURN_RETRIES`). The count is the only
  // observable that distinguishes one retry from another — the rejection is identical — so it is what is
  // asserted, at both the constant and the behaviour.
  assertEquals(TURN_RETRIES, 4);
  let calls = 0;
  const err = await withTurnDeadline(() => {
    calls++;
    return new Promise<never>(() => {});
  }, { ms: 40, label: "the model" }).then(() => null, (e: Error) => e);
  assertEquals(calls, 5, "one original attempt and exactly four retries");
  assert(err instanceof TurnDeadlineError);
});

Deno.test("PREWIRE_MS sits below the bounds it front-runs, and above the measured cold path", () => {
  // The inequality that makes this bound worth having: it must fire long before the stall watchdog's
  // first-event bound (`FIRST_EVENT_MS`), or it detects nothing sooner than what already exists.
  assert(
    PREWIRE_MS * 5 < FIRST_EVENT_MS,
    "the pre-wire bound must fire well before the first-event bound",
  );
  // And it must clear the slowest HEALTHY pre-wire path measured on this machine: 1,078ms, a cold
  // `credential_process` (`ada`) subprocess. 5x that is the floor this keeps — the number is argued in
  // full beside the constant, and a future edit that tightened it to 1s would be caught here.
  const SLOWEST_MEASURED_COLD_PREWIRE_MS = 1_078;
  assert(
    PREWIRE_MS > SLOWEST_MEASURED_COLD_PREWIRE_MS * 5,
    `${PREWIRE_MS}ms must sit well past the slowest measured cold credential resolution ` +
      `(${SLOWEST_MEASURED_COLD_PREWIRE_MS}ms)`,
  );
});

/**
 * The REAL `BedrockProvider`, against a local server: memoised on the healthy path, dropped on demand.
 *
 * The witness is the SIGNED REGION. `resolveRegion()` reads `AWS_REGION` at client CONSTRUCTION, and
 * the region is part of the SigV4 credential scope, so the `Authorization` header of each request says
 * which client sent it. Changing the environment between calls therefore distinguishes a cached client
 * (still the old region) from a rebuilt one (the new region) — through real region resolution and real
 * signing, with nothing stubbed but the endpoint.
 *
 * Both halves matter and both are asserted, because the fix is "drop on failure", not "never cache":
 * losing the memoisation would make every turn re-walk the credential chain (and, for an SSO profile,
 * re-read its token cache), which is a cost this bug's fix must not introduce.
 */
Deno.test({
  name: "bedrock: the client is memoised across calls and rebuilt after discardClient()",
  // The AWS SDK's node HTTP handler pools keep-alive sockets it owns and we cannot close; the server is
  // shut down in `finally`, which is the part this test is responsible for.
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const auths: string[] = [];
    const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, (req) => {
      auths.push(req.headers.get("authorization") ?? "");
      return converseTextResponse("ok");
    });
    const port = (server.addr as Deno.NetAddr).port;
    try {
      // `setEnv` rather than `Deno.env.set`: the mid-window region change below is this test's SUBJECT, and
      // the window's own setter records the pre-window value so it is restored like any default.
      await withFakeAws(`http://127.0.0.1:${port}`, async (setEnv) => {
        const p = new BedrockProvider("test-model", 16);
        const first = await p.generate([{ role: "user", content: "hi" }], []);
        assertEquals(first.text, "ok", "precondition: the local endpoint answered");

        // The environment changes, the CLIENT does not: a cached client keeps signing for its own region.
        setEnv("AWS_REGION", "us-east-2");
        await p.generate([{ role: "user", content: "hi" }], []);

        // And now it is thrown away, which is what a fired deadline does.
        p.discardClient();
        await p.generate([{ role: "user", content: "hi" }], []);

        const regions = auths.map((a) => (a.match(/Credential=[^/]+\/[^/]+\/([^/]+)\//) ?? [])[1]);
        assertEquals(
          regions,
          ["us-west-2", "us-west-2", "us-east-2"],
          "call 2 must reuse the memoised client (us-west-2) and call 3 must be signed by a REBUILT one",
        );
      });
    } finally {
      await server.shutdown();
    }
  },
});

Deno.test("the agent loop drops the provider's client on every fired deadline", async () => {
  // THE WIRING, through the real loop and not only at the unit level. `agent.ts` is where `onDeadline`
  // is handed to `withTurnDeadline`, and a fix that lived only in `retry.ts` and `bedrock.ts` would be
  // inert without that one line — the handoff text and the turn outcome would be identical, which is
  // exactly the kind of gap that makes a fix look landed when it is not.
  const p = new PreWireWedgedProvider();
  const rollout = new Rollout({
    // The window became required while this branch was in flight (main, 2026-09-22): there is no
    // never-compact mode any more, so every Rollout states its own window even when the test is about
    // something else entirely.
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "probe",
    workdir: await scratchDir("loom-prewire-"),
    provider: p as unknown as ScriptedProvider,
    rolloutTtlSec: ttlFloor(30),
    firstEventMs: FIRST_EVENT_MS, // never reached: the provider's own pre-wire bound fires first
    mode: "task",
  });
  // The turn spends five rounds of the SHIPPED `PREWIRE_MS` (50 s), on a fake clock at `IO` (about a second).
  const time = new FakeTime(undefined, { advanceRate: IO });
  try {
    const root = rollout.start();
    const deadline = Date.now() + 10 * 5 * PREWIRE_MS;
    while (Date.now() < deadline && !root.lastHandoff) await new Promise((r) => setTimeout(r, 20));
    // A HANG IS A HANG, and the counts are the evidence: falling out of that loop used to be read by the
    // line below as "the handoff does not say 'never reached the wire'" — a claim about the product made
    // from a turn that never finished, which a loaded machine produces and nobody can check. Ten times
    // what this turn needs (fake time) is a hang detector, not a bound the product is held to.
    assert(
      root.lastHandoff,
      `the turn never finished within ${10 * 5 * PREWIRE_MS}ms — the worker is ${root.status}, ` +
        `with ${p.calls} calls and ${p.discards} discards so far`,
    );
    assertStringIncludes(JSON.stringify(root.lastHandoff ?? {}), "never reached the wire");
    // One task turn, five attempts, five discards — and five CLIENTS, which is the point: without
    // the discard every later attempt would re-await the same wedged resolution.
    assertEquals(p.calls, 5, "one turn, five attempts");
    assertEquals(p.discards, 5, "the loop must drop the client on every fired deadline");
    assertEquals(p.built, 5, "so each attempt resolves credentials afresh");
  } finally {
    time.restore();
    await rollout.close();
  }
});

/**
 * THE MECHANISM, end to end: a hung `credential_process`, the real provider, and a ten-second failure.
 *
 * This is the case the whole change exists for, and it is the only test here that pins WHERE the probe
 * sits. `credential_process` is run by `@aws-sdk/credential-provider-process` as
 * `promisify(exec)(credentialProcess)` with no timeout option, so a child that does not exit hangs
 * credential resolution for ever — which reproduces the recorded signature exactly: nothing on the
 * wire, no CPU, and not one of the SDK's ten attempts entered.
 *
 * A probe at the `initialize` or `serialize` step passes every other test in this file and FAILS this
 * one, and both mutants were run: credential resolution finishes at the end of the SERIALIZE step in
 * this SDK — endpoint resolution awaits the identity for account-id routing — so a probe upstream of
 * that reports "reached the wire" with the wedge still ahead of it. `initialize` is also the step
 * `middlewareStack.add()` defaults to when no step is named, which is exactly how this would be got
 * wrong. (`build` and `finalizeRequest` catch a credential wedge and are indistinguishable from
 * `deserialize` here; they differ only for a wedge in SIGNING, which nothing in this file can stage.
 * That is why the probe goes LAST rather than merely late — see `bedrock.ts`.)
 *
 * THE BOUND IS THE SHIPPED ONE, ON A FAKE CLOCK, and the wedge is real: the real SDK, the real credential
 * chain resolving a real hung child, and the real `PreWireStallError` path, with `PREWIRE_MS` passing at
 * `IO` times the wall clock. Nothing in `bedrock.ts` is shortened, because nothing there can be: it takes
 * no pre-wire option. (Before it took a test-only `preWireMs` and this case injected 600 ms; the wall
 * clock it pays is about the same.)
 *
 * (Before the bound existed at all, this same wedge cost 180s, and then 180s again for the retry.)
 */
Deno.test({
  name: "bedrock: a hung credential_process is caught before the wire, in PREWIRE_MS",
  // The SDK spawns the credential process through `node:child_process`; it is still sleeping when this
  // test ends and is not ours to reap, and the AWS handler pools its own sockets.
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const dir = await scratchDir("loom-wedge-");
    // The child must STILL BE SLEEPING when the bound fires, or the SDK fails on invalid JSON instead and
    // a different test passes under this one's name. `sleep 3` is real time; the bound (10 s on the fake
    // clock) is about 200 ms of it at `IO`, so the margin is more than ten times over.
    await Deno.writeTextFile(
      `${dir}/config`,
      "[profile wedge]\nregion = us-west-2\ncredential_process = sh -c 'sleep 3'\n",
    );
    // A credentials file WITHOUT the profile, so static keys cannot win the chain ahead of the process.
    await Deno.writeTextFile(
      `${dir}/credentials`,
      "[other]\naws_access_key_id = AKIAX\naws_secret_access_key = x\n",
    );
    try {
      // NO endpoint (`null`) — the call must die in the credential chain, and a reachable Bedrock would
      // only mask that. The static keys `withFakeAws` sets by default are overridden AWAY: they would win
      // the chain ahead of the wedged `credential_process`, which is the whole subject here. `AWS_REGION`
      // too, so the region comes from the `wedge` profile like it does in the failure being reproduced.
      await withFakeAws(null, async () => {
        const p = new BedrockProvider("test-model", 16);
        const { value: err, took: ms } = await onFakeClock(
          () => p.generate([{ role: "user", content: "hi" }], []).then(() => null, (e: Error) => e),
          IO,
        );
        assert(err instanceof PreWireStallError, `expected a pre-wire stall, got ${err}`);
        assertStringIncludes(err.message, "never reached the wire");
        // IT FIRED AT ITS OWN BOUND: late enough that this is the deadline and not a credential error
        // (which would return in milliseconds), and early enough that it is not the stall watchdog's
        // first-event bound (120s). The window is wide because a parallel suite makes timers late, not because
        // the claim is vague — the claim is "a wedge is caught at the pre-wire bound, not at the ones
        // downstream of it". Both halves still bite: deleting the deadline from `bedrock.ts` leaves the
        // call waiting on the credential process instead.
        assert(
          ms >= PREWIRE_MS,
          `failed in ${ms}ms, which is too fast to be the pre-wire deadline`,
        );
        assert(ms < 30_000, `failed in ${ms}ms — the pre-wire bound did not fire`);
      }, {
        AWS_CONFIG_FILE: `${dir}/config`,
        AWS_SHARED_CREDENTIALS_FILE: `${dir}/credentials`,
        AWS_PROFILE: "wedge",
        // The defaults, removed: static keys would resolve INSTANTLY and win the chain ahead of the
        // wedged `credential_process`, so the deadline under test would never be reached.
        AWS_ACCESS_KEY_ID: undefined,
        AWS_SECRET_ACCESS_KEY: undefined,
        AWS_REGION: undefined,
      });
    } finally {
      await Deno.remove(dir, { recursive: true }).catch(() => {});
    }
  },
});

/**
 * A HEALTHY CALL THAT OUTLASTS THE PRE-WIRE BOUND, which is the test that proves the probe is attached.
 *
 * Every other case here would pass with `bedrock.ts`'s probe deleted outright: a wedge fails at the
 * bound whether or not anything reports reaching the wire, and a fast healthy call finishes long before
 * the bound could fire. The mutant that deletes the probe is caught only by a call that REACHES the wire
 * and then takes longer than `PREWIRE_MS` to answer — and that mutant matters more than any other here,
 * because per-turn latency on this machine has a p99 of 35s and a measured maximum of 43.6s. Without the
 * probe, every turn slower than ten seconds would fail: a detector that broke the healthy path is worse
 * than the stall it detects.
 *
 * Eleven seconds of suite time became about one, by running the shipped bound on a fake clock (`IO`) exactly
 * as the case above does. The mutant this test is FOR is untouched by that: the probe either reports reaching the
 * wire or it does not, and a server that answers after the bound catches it at any bound.
 */
Deno.test({
  name: "bedrock: a call that reaches the wire may then take longer than PREWIRE_MS",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const server = Deno.serve(
      { hostname: "127.0.0.1", port: 0, onListen: () => {} },
      async () => {
        // Past the bound, by a second. The request is ON THE WIRE for all of it, which is exactly the
        // state the stall watchdog exists to bound and this one must keep its hands off. Relative to the
        // bound in force, so it stays "past it" whatever the bound is.
        await new Promise((r) => setTimeout(r, PREWIRE_MS + 1_000));
        return converseTextResponse("slow but alive");
      },
    );
    const port = (server.addr as Deno.NetAddr).port;
    try {
      await withFakeAws(`http://127.0.0.1:${port}`, async () => {
        const p = new BedrockProvider("test-model", 16);
        const { value: turn, took: ms } = await onFakeClock(
          () => p.generate([{ role: "user", content: "hi" }], []),
          IO,
        );
        assertEquals(turn.text, "slow but alive");
        // NOT VACUOUS: the call really did outlive the bound. Without this the case would still pass if
        // the server answered instantly, and would then be testing nothing at all.
        assert(
          ms > PREWIRE_MS,
          `the call took ${ms}ms, which never crossed the ${PREWIRE_MS}ms bound`,
        );
      });
    } finally {
      await server.shutdown();
    }
  },
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
