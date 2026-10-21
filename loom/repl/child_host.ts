// THE ARTIFACT AS ITS OWN REPL CHILD — `__repl-child`, and what it does before it runs a line of yours.
//
// `deno_cli.ts` decides the COMMAND (this binary, with the marker, instead of a `deno` on PATH). This
// file is the other end of it: what that child does first, and what it cannot do.
//
// ONE ACT, BEFORE ANY USER CODE, AND IT IS NOT OPTIONAL. A `deno compile`d artifact carries `--allow-all`
// (`tools/package.ts` PERMISSIONS), so a child that did nothing would start with read/write/net/run/ffi/
// sys/import whenever its parent had them — the whole machine, handed to an agent's repl, silently. That
// is exactly the class of bug `deno_cli.ts` was rewritten to end, so the child narrows its own grant as
// its first statement and REFUSES TO START if a narrowing it asked for did not take.
//
// WHAT A REVOKE CAN DO, MEASURED 2026-10-21 on deno 2.9.7, twice — under `deno run -A` and under a
// compiled `--allow-all` artifact, which answered identically (`tests/deno_cli_test.ts` runs the same
// script in a subprocess so the list cannot drift):
//
//   ffi, sys, import, run    a BOOLEAN grant. `revoke({name})` -> state `prompt`, and the operation is
//                            refused (`new Deno.Command(...)` -> "Requires run access to /bin/echo").
//                            So `run` IS narrowable after all — what the card and the old comment
//                            assumed could not be — and `--allowSh: false` is honoured in a compiled
//                            child by taking `run` away. Nor is `import` optional: `-A` allows a remote
//                            `import()` from ANY host, where a source run gets Deno's default allow-list.
//   read, write, net         a PATH/HOST scope, and `-A` grants it GLOBALLY. `revoke({path})` is a
//                            silent NO-OP: it returns `granted` and the read still happens, because
//                            deno's `revoke_desc` purges granted DESCRIPTORS and never touches
//                            `granted_global` (runtime/permissions/lib.rs, v2.9.7). And it is a one-way
//                            ratchet: after `revoke({name})` the grant is gone, and
//                            `request({path})` answers `denied` with no tty — a child's stdin is the
//                            wire. So a compiled repl child can read and write the WHOLE MACHINE.
//
// THAT LAST LINE IS THE PRODUCT'S PROBLEM, NOT A DETAIL: `#spawn` documents read scoped to the workdir
// and the libraries, and a compiled loom cannot deliver it. What it can do is SAY SO, once, in the one
// place a person reads (`bakedGrantNote`, printed by `repl.ts` at the first spawn and asserted by the
// release build), because a silent widening is the bug this card exists to prevent. Whether a compiled
// loom should instead REFUSE the repl is a product call and is not made here.
import { toFileUrl } from "@std/path";
import { CHILD_MARKER, CHILD_NO_RUN, ReplUnavailableError } from "../deno_cli.ts";

/** The grants a compiled child ALWAYS drops: `--allow-all` bakes them in, `#spawn` never grants them. */
const ALWAYS_DROPPED = ["ffi", "sys", "import"] as const;

/** One line for a person, never a stack: `main.ts` prints this and exits 1. */
function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * THE NARROWING, and it THROWS rather than warning.
 *
 * The returned state is the state AFTER the revoke (deno queries it at the end of `revoke_desc`), so
 * `granted` is the one answer that means "nothing happened" — and it is the answer a path-scoped revoke
 * of a global grant gives, which is why this tests for it rather than trusting the call.
 *
 * `prompt` is the expected answer for a boolean grant that was globally granted: the permission is no
 * longer held, and an attempt is refused because there is no tty to ask on.
 */
async function revokeOrThrow(desc: Deno.PermissionDescriptor, what: string): Promise<void> {
  let state: Deno.PermissionState;
  try {
    state = (await Deno.permissions.revoke(desc)).state;
  } catch (e) {
    throw new ReplUnavailableError(
      "[loom] the repl child could not drop the `" + what +
        "` permission this binary was compiled " +
        "with (" + message(e) + "), so it stopped before running anything.",
    );
  }
  if (state === "granted") {
    throw new ReplUnavailableError(
      "[loom] the repl child could not drop the `" + what +
        "` permission: `Deno.permissions.revoke` " +
        "answered `granted`, so this binary would run your code with a grant a source run never gives " +
        "it. Nothing was run. That is a fault of the build (`tools/package.ts` PERMISSIONS) or of the " +
        "runtime, not of the request.",
    );
  }
}

/**
 * Cut the build's grant down to the one `#spawn` documents, or throw.
 *
 * Only the boolean grants can be cut (`revoke` cannot scope read/write/net — see the header), so this is
 * the complete list of what a compiled child is asked to give up, and it is `run` that the HARNESS
 * decides: it is the only side that knows whether the run allowed `sh`.
 */
export async function narrowSpawnGrant(o: { allowRun: boolean }): Promise<void> {
  for (const name of ALWAYS_DROPPED) await revokeOrThrow({ name }, name);
  if (!o.allowRun) await revokeOrThrow({ name: "run" }, "run");
}

/**
 * Which of read/write/net this process holds GLOBALLY — the widening a revoke cannot undo.
 *
 * The test is `query({name})` with NO path/host: deno answers `granted` there only when the grant is
 * global (`granted_global`), and `prompt` otherwise, so a checkout's `--allow-read=<scope>` answers
 * `prompt` and a compiled child answers `granted`. Not an inference — `query_desc(None)` falls through
 * to `Prompt` unless `granted_global` is set.
 */
export function bakedGrantWidening(): string[] {
  const wide: string[] = [];
  for (const name of ["read", "write", "net"] as const) {
    try {
      if (Deno.permissions.querySync({ name }).state === "granted") wide.push(name);
    } catch { /* a permission this runtime does not have is not a widening */ }
  }
  return wide;
}

/** The fragment `tools/package.ts` looks for in a release artifact's stderr, so the sentence cannot be
 * quietly dropped from the build. */
export const BAKED_GRANT_MARK = "runs with the grant THIS BUILD was compiled with";

/**
 * WHAT A COMPILED LOOM OWES THE PERSON RUNNING IT, in one place so no surface can disagree.
 *
 * `null` when there is nothing to say — a checkout child is scoped, and read/write/net are not global.
 * `repl.ts` prints this ONCE per process at the first spawn; the packaging step asserts the release
 * artifact says it.
 */
export function bakedGrantNote(wide: readonly string[] = bakedGrantWidening()): string | null {
  if (!wide.length) return null;
  return [
    "[loom] this is a compiled binary, so the repl child " + BAKED_GRANT_MARK + " (`--allow-all`),",
    "  not the scoped one a source run gives it: " + wide.join(", ") +
    " answer yes for the WHOLE machine.",
    "  `Deno.permissions.revoke` cannot narrow a permission granted globally at build time (measured: it",
    "  answers `granted` and the read still happens), so the child drops what it can before any of your",
    "  code runs - ffi, sys, remote imports, and subprocesses when the run denies `sh`.",
    "  Run from a checkout (`deno task loom`) for `--allow-read=<workdir>` and the rest of the boundary.",
  ].join("\n");
}

/**
 * BE THE REPL CHILD: `<artifact> __repl-child <child-bundle> [--no-run]`.
 *
 * Called from `main.ts` before `--version`, so it is the first thing this process does. The narrow comes
 * FIRST and the child's own code is imported SECOND, which is the order that matters: importing the
 * bundle runs its module-scope code (it installs the repl's globals), and no line of that may run with a
 * grant the child asked to drop.
 *
 * The bundle is the one `repl/child_snapshot.ts` `snapshotBundled` wrote out of the binary's embedded
 * filesystem onto real disk. A compiled artifact CAN import it (measured, deno 2.9.7) — `file://` under
 * the run's temp directory, no config, one file, nothing to resolve.
 */
export async function runReplChild(argv: readonly string[]): Promise<number> {
  const [entry, ...flags] = argv;
  if (!entry) {
    throw new ReplUnavailableError(
      "[loom] `" + CHILD_MARKER +
        "` needs the path of this build's repl child bundle. It is how a " +
        "compiled loom re-execs itself for a repl (`deno_cli.ts` `replChildStart`), not a command to " +
        "run by hand.",
    );
  }
  await narrowSpawnGrant({ allowRun: !flags.includes(CHILD_NO_RUN) });

  let loaded: { start?: unknown };
  try {
    loaded = await import(toFileUrl(entry).href);
  } catch (e) {
    throw new ReplUnavailableError(
      "[loom] the repl child's bundle at " + entry + " did not load (" + message(e) + ").",
    );
  }
  // The one export this file asks of it. `js_repl.ts` guarded its loop with `import.meta.main`, which is
  // FALSE for a dynamically imported module — from inside an artifact as much as anywhere — so the child
  // exposes `start()` and this is the only caller. A bundle without it is not this build's child.
  if (typeof loaded.start !== "function") {
    throw new ReplUnavailableError(
      "[loom] " + entry + " exports no `start()`, so it is not this build's repl child bundle " +
        "(`loom/repl/js_repl.ts`). Was this artifact built without its embedded child?",
    );
  }
  await (loaded.start as () => Promise<void>)();
  // AND THEN NEVER RETURN. `start()` CONNECTS and returns once the channel is up; what keeps a child
  // alive after that is the open socket, and `main.ts` is `Deno.exit(await main())` — so returning 0
  // here would kill a repl that is serving perfectly. MEASURED the first time this ran: the artifact
  // connected, answered the handshake, and exited 0 about 20 ms later, and `--doctor` reported `repl
  // died` with the RUNTIME row reading NO.
  //
  // A pending promise does not itself hold the event loop open, so this is the same life the child has
  // when it is run as a program (`js_repl.ts`'s module-scope `await start()`): it lives exactly as long
  // as its channel, its execs and its spawned commands do, and the `exit` op still ends it on purpose.
  return await new Promise<number>(() => {});
}
