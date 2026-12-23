/**
 * `LOOM_FIRST_EVENT_MS`: the first-event bound has to be RAISABLE, because a proxy that buffers the whole
 * reply never sends a first event until the generation is finished.
 *
 * The failure it exists for is not hypothetical and not a stall: a `BaseHTTPRequestHandler` in front of the
 * model (or a vLLM path that does not flush) ACCEPTS the stream action and then sends nothing until the
 * answer is complete, so the first event IS the whole turn. `FIRST_EVENT_MS` (120 s) fires on a healthy long
 * turn, loom retries it (`TURN_RETRIES`) and pays the same wait each time. The 8-minute non-stream fallback
 * does not apply — it is chosen by `provider.streams === false`, which such a proxy never sets.
 *
 * WHAT IS ASSERTED, and why it is not "a call whose first event arrives at 2 s completes": that call, on the
 * old tree, fails at 120 s, and 120 s is not a unit test. So the bound is tested where it is RESOLVED — the
 * three cases of the environment, plus the junk case that must WARN rather than silently keep 120 s — and
 * then once end to end, through the real agent loop, with the env set to a small number and a provider that
 * never answers: the turn must fail in ~the env's bound, which is 120 s away from the shipped one.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { DEFAULT_MAX_CONTEXT, Rollout } from "../loom/worker/rollout.ts";
import { FIRST_EVENT_MS, firstEventMs, TURN_RETRIES } from "../loom/providers/retry.ts";
import type { AssistantTurn, ChatMessage, GenerateOptions } from "../loom/providers/types.ts";
import { testProvider } from "./rollout_fixtures.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
import { answered, begin } from "./fixtures/one_task.ts";

const VAR = "LOOM_FIRST_EVENT_MS";

/** Run `fn` with `LOOM_FIRST_EVENT_MS` set to `value` (`undefined` = unset), and restore what was there.
 * Restored in a `finally` because `deno test --parallel` runs every file of the suite in ONE process, so a
 * leaked value would move the bound for a neighbouring file. */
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

Deno.test("firstEventMs: unset is the shipped 120 s, unchanged", async () => {
  // THE DEFAULT IS THE PRODUCT. Everything below moves the bound for a test or for one machine's proxy; the
  // number a user who sets nothing gets must stay exactly the one `hang_backstop_test.ts` pins to its
  // measurements. Asserted as an identity with the constant, not as 120000 retyped.
  await withEnv(undefined, () => {
    assertEquals(firstEventMs(), FIRST_EVENT_MS);
  });
  // An EMPTY value is "unset" too — the shape `quiesceGraceMs()` and `quitGraceMs()` both use, and the one
  // `tests/spawned.ts` relies on to mean "the shipped grace" in a spawned child's environment.
  await withEnv("", () => {
    assertEquals(firstEventMs(), FIRST_EVENT_MS);
  });
  assertEquals(FIRST_EVENT_MS, 120_000, "the shipped first-event bound is two minutes");
});

Deno.test("firstEventMs: a positive finite number is the bound, read at CALL time", async () => {
  // The case the whole change exists for: a proxy that buffers needs a LONGER bound, and the value is read
  // per call rather than at module load, so this is a statement about the function and not about import order.
  for (const [raw, want] of [["1500", 1_500], ["600000", 600_000], ["1", 1]] as const) {
    await withEnv(raw, () => {
      assertEquals(firstEventMs(), want, `${VAR}=${raw}`);
    });
  }
  // ...and it is not sticky: unset again is the default again.
  await withEnv("1500", () => firstEventMs());
  await withEnv(undefined, () => assertEquals(firstEventMs(), FIRST_EVENT_MS));
});

Deno.test("firstEventMs: junk falls back to the default AND says so once", async () => {
  // A TYPO MUST NOT BE A SILENT WAY TO KEEP 120 s. The other env doors in loom fall back quietly; here that
  // is the wrong way round, because the person setting this is already fighting a bound that fires on a
  // healthy turn, and `120s`/`2m` are the two spellings they will reach for first. `Number("120s")` is NaN,
  // so without the warning they would believe they had raised it and wait two minutes to find out.
  const junk = ["120s", "2m", "0", "-1", "NaN", "Infinity", " ", "1e999"];
  for (const raw of junk) {
    const { value, lines } = await withStderr(() => withEnv(raw, () => firstEventMs()));
    assertEquals(value, FIRST_EVENT_MS, `${JSON.stringify(raw)} must fall back to the default`);
    assertEquals(
      lines.length,
      1,
      `one warning for ${JSON.stringify(raw)}, got ${JSON.stringify(lines)}`,
    );
    assertStringIncludes(lines[0], VAR, "the warning names the variable");
    assertStringIncludes(lines[0], JSON.stringify(raw), "the warning names the value it ignored");
    assertStringIncludes(
      lines[0],
      "120s",
      "and the bound actually in force, so the wait is predictable",
    );
  }
  // A GOOD value warns about nothing: a line printed on every call would be noise, and noise is how a real
  // warning gets ignored.
  const ok = await withStderr(() => withEnv("1500", () => firstEventMs()));
  assertEquals(ok.value, 1_500);
  assertEquals(ok.lines, []);
});

/** A provider that accepts everything and never answers — the buffering proxy, without the proxy: it is
 * handed `onEvent` and never calls it, exactly as a proxy that holds the body until the generation ends. */
class BufferingProvider {
  readonly attachmentLimits = testProvider({}).attachmentLimits;
  calls = 0;
  generate(_m: ChatMessage[], _t: unknown[], opts: GenerateOptions = {}): Promise<AssistantTurn> {
    this.calls++;
    return new Promise<AssistantTurn>((_, reject) => {
      opts.signal?.addEventListener(
        "abort",
        () => reject(new DOMException("aborted", "AbortError")),
      );
    });
  }
}

Deno.test("LOOM_FIRST_EVENT_MS moves the deadline the AGENT LOOP arms, not just a function", async () => {
  // THE INTEGRATION SHAPE. `firstEventMs()` returning 1500 proves nothing about a turn: `agent.ts` has to
  // READ it where it builds `withTurnDeadline`'s `ms`, and it must do so on the branch a buffering proxy
  // takes — `streams` unset, i.e. "this provider streams" — because that is the branch where the 8-minute
  // non-stream number is NOT chosen. A provider that never answers must then end the turn in ~1.5 s per attempt, not 120 s.
  //
  // The bound is asserted by TIME and by the message, because either alone can pass for the wrong reason:
  // a turn that failed instantly for an unrelated reason would satisfy the clock, and the message alone
  // would be the same at 120 s.
  const BOUND = 1_500;
  await withEnv(String(BOUND), async () => {
    const p = new BufferingProvider();
    const rollout = new Rollout({
      maxContext: DEFAULT_MAX_CONTEXT,
      workdir: await scratchDir("loom-first-event-"),
      provider: p as never,
    });
    try {
      const t0 = Date.now();
      const root = begin(rollout, "probe");
      const by = Date.now() + 30_000;
      while (Date.now() < by && !answered(root)) await new Promise((r) => setTimeout(r, 20));
      const ms = Date.now() - t0;
      const text = JSON.stringify(root.lastHandoff ?? {});
      assert(
        answered(root),
        `the turn never ended; the env bound did not reach the loop (${ms}ms)`,
      );
      // Each attempt is bounded at 1.5 s and `TURN_RETRIES` is 4, so one turn is five attempts (7.5 s).
      // Anything near the shipped 120 s is the failure this test exists to catch, and the ceiling is set
      // well under it so a mutant HANGS into a failure rather than passing on a slow machine.
      assert(ms < 20_000, `the turn took ${ms}ms — the env bound did not reach withTurnDeadline`);
      assertStringIncludes(text, "did not respond within");
      // `fmtMs` renders sub-second deadlines in ms and everything else in rounded seconds, so 1500
      // reads "2s" — the point is that it is the ENV number and not the shipped "120s".
      assertStringIncludes(text, "did not respond within 2s");
      assertEquals(
        p.calls,
        TURN_RETRIES + 1,
        "every attempt bounded by the env bound, retried TURN_RETRIES times",
      );
    } finally {
      await rollout.close();
    }
  });
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file (measured: 972 directories left behind without it).
removeScratchAtEnd();
