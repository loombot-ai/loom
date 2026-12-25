/**
 * A TURN ON A FAKE CLOCK, with what it said on stderr. `FakeTime` replaces `Date` and the timers, so every wait
 * on the path - a provider's retry backoff (`backoffMs` + `abortableSleep`), an SDK's retry sleep, a watchdog,
 * a fake server's pause - runs at its SHIPPED length on it, while the local network stays real time. That is
 * what lets a test run the shipped retry ladder (`ATTEMPTS`, about a minute of backoff) in well under a second
 * instead of handing the provider a shorter budget or a fake sleep: the code under test takes no option.
 *
 * `rate` is fake ms per wall-clock ms (0 FREEZES the clock: no wait ends by itself). `"announced"` freezes it
 * too and moves it only by the waits the code ANNOUNCES (`retrying in Xs`, `announcedWaits`), each by that
 * wait, so no wall-clock stall (a loaded machine, a slow request) can reach a watchdog the test did not mean
 * to fire; the price is that a wait nobody announces never ends, so a hang there hangs the test. `took` is
 * the fake time `fn` took, which is what a test asserts to show the announced waits were actually SLEPT, not
 * just printed (not under `"announced"`, where it is the announcements themselves). stderr is captured
 * because that is where every retry is announced, with its delay (`announcedWaits`).
 */
import { assert } from "@std/assert";
import { FakeTime } from "@std/testing/time";

/** 100 fake ms a wall-clock ms: one shipped ladder (55-62 s of backoff) replays in about 0.6 s. The rate for a
 * path with a WATCHDOG on it, whose bounds the test writes as `n * RATE` so they keep their wall-clock room. */
export const RATE = 100;

/** 1000 fake ms a wall-clock ms: the shipped ladder (about a minute) in about 60 ms. For a call with no bound
 * but the backoff itself (a bare `generate`), or one whose bounds are all scaled by the rate it runs at. NOT
 * for a test that asserts `took` (`assertSlept`): at 1000x the requests' own wall time alone covers a ladder's
 * backoff (measured, a provider sleeping 1 ms showed 40 s of fake time), so use RATE there. */
export const FAST_RATE = 1_000;

// **NEVER TAKE AN ENV WINDOW UNDER A FAKE CLOCK** (`fixtures/env_window.ts`): enter `withEnvWindow` /
// `withFakeAws` first and start the clock inside. The window's heartbeat and its waiter's poll are timers, so
// `FakeTime` owns them while it runs and DROPS them at `restore()` (measured: an interval started under it
// never fires again), so a window that outlives its clock stops beating and a sibling file breaks it after
// `STALE_MS`. Its stale check reads the wall clock captured at import, so a fake `Date.now` cannot age a
// live lock, but the timers are the clock's.

export async function onFakeClock<T>(
  fn: () => Promise<T>,
  rate: number | "announced" = RATE,
): Promise<{ value: T; lines: string[]; took: number }> {
  const lines: string[] = [];
  const orig = console.error;
  const time = typeof rate === "number" && rate > 0
    ? new FakeTime(undefined, { advanceRate: rate })
    : new FakeTime();
  // The wait's timer must be set within the macrotask that printed it: `tickAsync` lets one real
  // `setTimeout(0)` pass before it moves the clock, and a timer set later is never reached. The notice
  // rounds the delay to 0.1 s, so the clock moves 50 ms past it.
  let moved = Promise.resolve();
  console.error = (...a: unknown[]) => {
    const line = a.map(String).join(" ");
    lines.push(line);
    if (rate !== "announced") return;
    for (const ms of announcedWaits([line])) moved = moved.then(() => time.tickAsync(ms + 50));
  };
  const t0 = Date.now();
  try {
    const value = await fn();
    return { value, lines, took: Date.now() - t0 };
  } finally {
    time.restore();
    console.error = orig;
  }
}

/** The delays the retry notices announced, in ms, in order: `backoffMs` prints and sleeps in one function, so
 * the announced delay IS the one waited (to its printed 0.1 s). */
export function announcedWaits(lines: readonly string[]): number[] {
  return lines.flatMap((l) => {
    const m = l.match(/retrying in (\d+(?:\.\d+)?)s/);
    return m ? [Math.round(Number(m[1]) * 1000)] : [];
  });
}

/** The announced waits were SLEPT: `took` (fake ms) covers their sum, less the 0.05 s each notice rounds off. A
 * provider that prints the right wait and sleeps 1 ms fails here, where `announcedWaits` alone passes it. */
export function assertSlept(took: number, waits: readonly number[]): void {
  const owed = waits.reduce((a, b) => a + b, 0) - 50 * waits.length;
  assert(
    took >= owed,
    `announced ${waits.join(" + ")} ms of backoff, but only ${took} fake ms passed`,
  );
}
