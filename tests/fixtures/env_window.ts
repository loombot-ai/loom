/**
 * A WINDOW ON THE PROCESS ENVIRONMENT, AND THE LOCK THAT SERIALISES IT ACROSS ISOLATES (2026-10-17).
 *
 * `deno test --parallel` (deno.json:13) gives every test FILE its own ISOLATE, and the ENVIRONMENT is not
 * per-isolate: it is the OS's, so a `Deno.env.set` in one file is read by EVERY sibling at that moment
 * (measured with four probe files: four module loads, one pid — `tests/env_isolation_test.ts:193`). Two
 * files that each "save and restore in a finally" are therefore NOT synchronised: TWO WINDOWS ARE NOT A
 * LOCK, and the failure it makes is a red that names another file's value.
 *
 * THE LOCK IS THE FILE SYSTEM, because that is the one thing every isolate of the run shares: `Deno.mkdirSync`
 * creates a directory or throws `AlreadyExists` with no moment in between, so exactly one isolate wins. This
 * is the shape `tests/fixtures/fake_rejecting_providers.ts` measured for the AWS variables (2026-10-09, two
 * probe files both red with the window lock in place as a MODULE — a module is per-file, so it excluded
 * nothing); it lives here so there is ONE implementation, and that file now calls `takeEnvWindow("aws", ...)`.
 *
 * NAMED FOR THE PROCESS, AND FOR THE RESOURCE. `Deno.pid`, because exclusion is needed exactly between the
 * isolates of ONE process — they share ONE environment — so a lock left behind cannot outlive the run that
 * made it, and two `deno test` runs by two agents on this machine do NOT queue behind each other. The
 * resource, because a window over ANOTHER VARIABLE has no reason to wait: a provider-key window must not
 * queue behind an AWS window, which can sit for a whole retry storm inside a wedged credential chain
 * (`tests/prewire_stall_test.ts`). Two windows that touch a SHARED variable must name the same resource.
 *
 * A HOLDER THAT DIED is the one way this could hang, and the heartbeat is what makes silence mean dead: a
 * live window rewrites `owner` every `BEAT_MS` however long it runs, so `STALE_MS` of silence is the ABSENCE
 * of a holder and not a slow one. Breaking it is a RENAME — atomic, so exactly one waiter wins, and the name
 * it takes becomes its own; `release()` checks the token, so a live-but-starved owner that releases late
 * cannot remove its successor's lock. A released window removes its directory; one whose worker was CANCELLED
 * mid-window leaves it behind, which is why the stale break exists at all.
 */

/** TMPDIR belongs to the OS and not to the isolate, so every worker of a run resolves this same root. */
const LOCK_ROOT = (Deno.env.get("TMPDIR") ?? "/tmp").replace(/\/+$/, "");

/** How often a HELD window says it is alive, and how long silence may last before the lock is abandoned. */
const BEAT_MS = 5_000;
const STALE_MS = 60_000;

/** A waiter sleeps this long between tries. A window is one test body (seconds); this is not a spin. */
const POLL_MS = 10;

/** THE WALL CLOCK, taken at import: a lock's age is compared with a file's mtime, which is wall time, and a
 * `FakeTime` running at 100x in a waiter would otherwise age a sibling's LIVE lock past `STALE_MS` in under a
 * second and break it. `FakeTime` replaces `Date`; this reference is to the original function. */
const wallNow = Date.now;

/** This isolate's claim on the locks it takes, so a release can tell its own from a successor's. */
const LOCK_TOKEN = crypto.randomUUID();

/** ONE RESOURCE'S LOCK, named for the process: `loom-aws-window-<pid>` holds AWS windows, for instance. */
function lockDirFor(resource: string): string {
  return LOCK_ROOT + "/loom-" + resource + "-window-" + Deno.pid;
}

/** How long the holder of `dir` has been silent — the older of its `owner` file and the directory itself. */
function ageOfLock(dir: string, owner: string): number | undefined {
  for (const p of [owner, dir]) {
    try {
      const mtime = Deno.statSync(p).mtime;
      if (mtime) return wallNow() - mtime.getTime();
    } catch { /* not written yet, or gone */ }
  }
  return undefined;
}

/**
 * Take `resource`'s window, waiting for whoever holds it. Returns the release.
 *
 * `label` names the caller in the one line this prints when it has to break a dead holder's lock, because
 * the reader of that line needs to know WHICH helper took a lock nobody released.
 */
export async function takeEnvWindow(resource: string, label: string): Promise<() => void> {
  const dir = lockDirFor(resource);
  const owner = dir + "/owner";
  try {
    Deno.mkdirSync(LOCK_ROOT, { recursive: true });
  } catch { /* the parent exists in every case that matters: the mkdir below is the lock */ }
  for (;;) {
    try {
      Deno.mkdirSync(dir);
      break;
    } catch (e) {
      if (!(e instanceof Deno.errors.AlreadyExists)) throw e;
      const age = ageOfLock(dir, owner);
      if (age !== undefined && age > STALE_MS) {
        const aside = dir + ".abandoned-" + wallNow();
        try {
          Deno.renameSync(dir, aside);
        } catch { /* another waiter broke it first, which is the same outcome */ }
        console.warn(
          label + ": a window lock was " + Math.round(age / 1000) + "s silent (" + aside +
            ") — its holder died without releasing it; taking it",
        );
        continue;
      }
      await new Promise((r) => setTimeout(r, POLL_MS));
    }
  }
  try {
    Deno.writeTextFileSync(owner, LOCK_TOKEN);
  } catch { /* exclusion is the DIRECTORY; the token is only how a release knows its own */ }
  const beat = setInterval(() => {
    try {
      Deno.writeTextFileSync(owner, LOCK_TOKEN);
    } catch { /* broken under us; release() will find out */ }
  }, BEAT_MS);
  return () => {
    clearInterval(beat);
    try {
      if (Deno.readTextFileSync(owner) === LOCK_TOKEN) {
        Deno.removeSync(dir, { recursive: true });
      }
    } catch { /* already broken, or not ours: nothing to release */ }
  };
}

/**
 * Run `fn` with `vars` set to whatever it sets them to, and NOTHING ELSE of the process's environment
 * changing underneath it: every isolate of this run that swaps the same variables waits its turn.
 *
 * THE RULE FOR A CALLER: NAME EVERY VARIABLE YOU TOUCH. `vars` is what is saved and put back (a value, or
 * nothing, for a variable the process did not have) — a variable set inside the window and not named here
 * would still be set when the window closes, which is the leak this helper exists to end.
 *
 * A `HOME` IS NOT A CALLER: `tests/env_isolation_test.ts` fails any test that moves the process's HOME,
 * because there is a seam to HAND the code under test its home and a lock is the weaker cure. This helper is
 * for the variables that have no such seam — a provider key a factory reads out of the environment at request
 * time, which the wire assertion in `tests/factory_test.ts` is about.
 *
 * The in-isolate chain is on top of the file lock, exactly as `withFakeAws` has it: two windows in ONE file
 * queue without touching the file system, and the tail swallows rejections (`catch`) so one failing test
 * cannot wedge every later caller — while `run` itself is returned unswallowed, so that test still fails.
 */
export function withEnvWindow<T>(
  vars: readonly string[],
  fn: () => T | Promise<T>,
  resource = "env",
): Promise<T> {
  const run = envWindow.then(() => withEnvWindowNow(vars, fn, resource));
  envWindow = run.catch(() => {});
  return run;
}

/** The tail every `withEnvWindow` queues behind. One chain per ISOLATE; the file lock does the rest. */
let envWindow: Promise<unknown> = Promise.resolve();

async function withEnvWindowNow<T>(
  vars: readonly string[],
  fn: () => T | Promise<T>,
  resource: string,
): Promise<T> {
  const release = await takeEnvWindow(resource, "withEnvWindow");
  const saved = new Map(vars.map((k) => [k, Deno.env.get(k)]));
  try {
    return await fn();
  } finally {
    for (const [k, v] of saved) {
      if (v === undefined) Deno.env.delete(k);
      else Deno.env.set(k, v);
    }
    release();
  }
}
