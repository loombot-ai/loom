/**
 * POLL FOR A CONDITION. The suite's one waiting primitive — `tests/` had seven copies of it and 127
 * fixed sleeps beside them.
 *
 * WHY POLLING BEATS SLEEPING, which is the whole reason this file exists. `await sleep(2000)` followed
 * by an assertion buys two bad things: it pays the full 2s even when the condition arrived in 20ms, and
 * when the condition does NOT arrive it proceeds to an assertion that fails with "expected 1, got 0" —
 * a message that names neither what was being waited for nor that waiting is what failed. A poll pays
 * only the real latency and fails LOUDLY on timeout, naming the condition and printing the caller's own
 * `detail()` snapshot of the world. The 2000 stops being a delay and becomes a ceiling.
 *
 * THE ONE CASE THIS IS WRONG FOR: a sleep that proves something does NOT happen inside a window is not
 * convertible, because there the waiting IS the assertion — `assertEquals(got, [])` after 500ms says
 * "nothing arrived in 500ms", and no poll can say that. Leave those as sleeps, and say in a comment
 * which window the claim rests on.
 *
 * ```ts
 * await until("the worker to report its line", () => got.length > 0, () => JSON.stringify(got));
 * ```
 */
type PollOpts = {
  /** Ceiling on the wait, not a delay: the poll returns as soon as `pred` is true. */
  timeoutMs?: number;
  /** Gap between attempts. 10ms is below the noise floor of anything this suite observes. */
  everyMs?: number;
};

/**
 * How long `until` waits when a caller does not say. Long enough for a real process to start — UNDER
 * THE SUITE, which is the only machine this runs on. 20s was that number for an idle box; under
 * `deno test --parallel` a measured 2-5x inflation took a viewer server past it (2026-10-09:
 * `app_viewer_edit_test.ts` timed out after 20005ms and 1644 polls under the 6-job suite, and passed
 * in 7s when the file was re-run alone). A poll is a HANG DETECTOR: the wait costs nothing when the
 * condition arrives, and only a real hang pays the ceiling, so the ceiling can afford to be generous.
 */
const DEFAULT_TIMEOUT_MS = 60_000;

export async function until(
  what: string,
  pred: () => boolean | Promise<boolean>,
  detail?: (() => string | Promise<string>) | null,
  opts: number | PollOpts = {},
): Promise<void> {
  const o = typeof opts === "number" ? { timeoutMs: opts } : opts;
  const timeoutMs = o.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const everyMs = o.everyMs ?? 10;
  const t0 = Date.now();
  const deadline = t0 + timeoutMs;
  let attempts = 0;
  for (;;) {
    attempts++;
    if (await pred()) return;
    if (Date.now() >= deadline) break;
    await new Promise((r) => setTimeout(r, everyMs));
  }
  // The snapshot is the caller's, and a broken one must not hide the timeout it was explaining.
  let extra = "";
  if (detail) {
    try {
      extra = "\n" + await detail();
    } catch (e) {
      extra = "\n(detail() itself threw: " + (e instanceof Error ? e.message : String(e)) + ")";
    }
  }
  throw new Error(
    "timed out after " + (Date.now() - t0) + "ms (" + attempts + " polls) waiting for " + what +
      extra,
  );
}

/**
 * Is there a file under `dir` whose path matches `re` — and, with `holds`, whose text contains it?
 *
 * The poll condition for "the spawned loom has got far enough to be worth signalling". Every fixed
 * 4-8s sleep before a `kill` in the quit tests was guessing at exactly this, and each one was a number
 * measured on an idle machine ("the first turn reaches disk at ~255ms") standing in for the state it
 * implied. A missing directory is not an error: not-created-yet is the normal case while polling.
 */
export async function fileUnder(dir: string, re: RegExp, holds?: string): Promise<boolean> {
  let found = false;
  const walk = async (d: string) => {
    for await (const e of Deno.readDir(d)) {
      const p = d + "/" + e.name;
      if (e.isDirectory) await walk(p);
      else if (re.test(p)) {
        if (holds === undefined) found = true;
        else found ||= (await Deno.readTextFile(p).catch(() => "")).includes(holds);
      }
      if (found) return;
    }
  };
  await walk(dir).catch(() => {});
  return found;
}

/**
 * Does `pred` hold at some point inside `ms`? A BOOLEAN instead of a throw, for the one claim `until`
 * cannot make: that something does NOT happen inside a window.
 *
 * `assertEquals(await happensWithin(() => calls() > before, 2_500), false, "...")` is the shape, and it
 * costs the full window BY DESIGN — the waiting is the assertion. It is not a quieter `until`: a `true`
 * from here says only "sometime in 2.5s", so a POSITIVE claim should use `until` and get the message.
 */
export async function happensWithin(
  pred: () => boolean | Promise<boolean>,
  ms: number,
): Promise<boolean> {
  const deadline = Date.now() + ms;
  for (;;) {
    if (await pred()) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((r) => setTimeout(r, 10));
  }
}

/**
 * Sleep — for the case above that a poll cannot express, and for a body that is deliberately slow.
 * Named so a reader can grep the suite for the waits that are still waits.
 */
export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
