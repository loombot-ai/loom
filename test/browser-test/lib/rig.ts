/**
 * WHAT EVERY RIG SAYS THE SAME WAY. `deno task browser-rigs` (tools/browser_rigs.ts) reads a rig's EXIT CODE only:
 * 0 held, 1 failed, 3 skipped (`precondition`), anything else a crash.
 *
 * - `evidence(name)`: where the rig writes its pictures and report - `--evidence <dir>` when given, else a fresh
 *   temporary directory - created, and printed as `evidence: <dir>`, so a rig needs no argument to run.
 * - `precondition(why)`: this machine lacks what the rig needs (the account service, a test account, wrangler, the
 *   real CLI, an hour): one `PRECONDITION: <why>` line and exit 3, before anything is judged.
 * - `gone(".old")`: a selector the rig asserts the page does NOT draw. It returns the selector unchanged; what it is
 *   for is `tools/rig_selectors.ts`, which skips its argument, so an absence claim needs no allowance list.
 *   An element the rig draws ITSELF (a stand-in page, a probe) takes a `rig-` id or class, which is skipped too.
 * - `retired(claim, commit, why)`: a claim a LATER DECISION removed the premise of. It is not a pass and is not
 *   deleted: it is printed ONCE per run as `RETIRED <commit>: <claim> -- <why>`, the commit being the change that
 *   moved the design, and kept in `retiredClaims` (with what the page measures now) for the rig's report.
 */

/** `--evidence <dir>`, or a fresh temporary directory; created, and printed. */
export async function evidence(name: string): Promise<string> {
  const at = Deno.args.indexOf("--evidence");
  const dir = at >= 0 && Deno.args[at + 1]
    ? Deno.args[at + 1]
    : await Deno.makeTempDir({ prefix: "rig-" + name + "-" });
  await Deno.mkdir(dir, { recursive: true });
  console.log("evidence: " + dir);
  return dir.replace(/\/+$/, "");
}

/** This machine cannot run the rig: said once, exit 3. */
export function precondition(why: string): never {
  console.error("PRECONDITION: " + why);
  Deno.exit(3);
}

/** Whether `cmd` is a command on PATH, for a rig's own precondition check. */
export function onPath(cmd: string): boolean {
  return new Deno.Command("sh", { args: ["-c", 'command -v "$0" >/dev/null', cmd] }).outputSync()
    .success;
}

/** Whether `path` exists, for a rig's own precondition check. */
export function exists(path: string): boolean {
  try {
    Deno.statSync(path);
    return true;
  } catch {
    return false;
  }
}

/** A selector the page must NOT draw: returned as is, and skipped by the markup check. */
export function gone(selector: string): string {
  return selector;
}

export const retiredClaims: { claim: string; commit: string; why: string; saw?: unknown }[] = [];

/** A claim whose premise the commit `commit` removed: printed once, never counted as held. `saw` is the reading. */
export function retired(claim: string, commit: string, why: string, saw?: unknown): void {
  if (retiredClaims.some((r) => r.claim === claim)) return;
  retiredClaims.push({ claim, commit, why, saw });
  console.log("RETIRED " + commit + ": " + claim + " -- " + why);
}
