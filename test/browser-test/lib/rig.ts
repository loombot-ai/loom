/**
 * WHAT EVERY RIG SAYS THE SAME WAY, so `deno task browser-rigs` (tools/browser_rigs.ts) can read it off the log.
 *
 * - `evidence(name)`: where the rig writes its pictures and report - `--evidence <dir>` when given, else a fresh
 *   temporary directory - created, and printed as `evidence: <dir>`, so a rig needs no argument to run.
 * - `judged(n)`: the line `<n> claims judged`, printed once when the rig reaches its verdict. A rig that exits 0
 *   having judged ZERO claims proved nothing (on 2026-12-20 a rig judged five roles over zero elements and passed
 *   them), so the runner calls that a crash, and calls a missing line one too.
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

/** The verdict line the runner counts. */
export function judged(n: number): void {
  console.log(n + " claims judged");
}

export const retiredClaims: { claim: string; commit: string; why: string; saw?: unknown }[] = [];

/** A claim whose premise the commit `commit` removed: printed once, never counted as held. `saw` is the reading. */
export function retired(claim: string, commit: string, why: string, saw?: unknown): void {
  if (retiredClaims.some((r) => r.claim === claim)) return;
  retiredClaims.push({ claim, commit, why, saw });
  console.log("RETIRED " + commit + ": " + claim + " -- " + why);
}
