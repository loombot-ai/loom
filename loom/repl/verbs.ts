/**
 * The in-repl VERBS, named once.
 *
 * Two consumers need this list and must not disagree: `js_repl.ts` binds the verbs into the repl's
 * global scope, and `buildSystem` (worker/agent.ts) names them in the system prompt so the agent
 * knows what to call `help()` on. `help()` takes a NAME, so a verb the prompt never names is one the
 * agent can only find by guessing it exists — which is how `readLib` (since removed) shipped fully specced and
 * undiscoverable.
 *
 * Why a third module rather than `agent.ts` importing `js_repl.ts`: that file is a subprocess ENTRY
 * POINT with a top-level `while (true)` stdin loop and no `import.meta.main` guard, so importing it
 * into the harness would start the repl protocol inside the parent process.
 *
 * The SIGNATURES come from `verbspecs.ts`, which both sides import — that file exists so they can.
 * `tests/rollout_surface_test.ts` fails if the two lists ever drift.
 */

import { NATIVE_SPECS, signature } from "./verbspecs.ts";

/** Verbs every repl has, whatever it was granted. */
const BASE_VERBS = ["read", "search", "edit", "attach", "help"] as const;

/**
 * Verbs a capability gates. `sh` is what `allowSh` gates — `NATIVE_SPECS` skips it when the binding
 * is absent (js_repl.ts), and the prompt must skip it for the same reason: the surface advertised has
 * to equal the surface held, or the agent spends a turn discovering it was denied.
 */
export const GATED_VERBS = { sh: "allowSh" } as const;

/**
 * The verbs actually bound, given the grants. Order is stable so the cached prompt prefix does not move.
 *
 * Built by FILTERING the declared lists, never by slicing at a position: the first version did
 * `BASE_VERBS.slice(0, 4)` to put `sh` before `help`, which silently dropped any verb added after the
 * fourth — caught by mutation-testing the drift check, which passed with a bogus verb in the list.
 */
export function verbNames(caps: { allowSh?: boolean } = {}): string[] {
  const granted = (v: string) =>
    !(v in GATED_VERBS) || caps[GATED_VERBS[v as keyof typeof GATED_VERBS]] !== false;
  return [...BASE_VERBS, ...Object.keys(GATED_VERBS)].filter(granted)
    // `help` last: it is the one that explains the others, so it reads as the pointer it is.
    .sort((a, b) => (a === "help" ? 1 : b === "help" ? -1 : 0));
}

/**
 * The verbs WITH their signatures, as the prompt names them.
 *
 * Names alone were not enough, and it cost a task. On SWE-bench `sympy-20916` the prompt said `read`
 * existed and nothing more; the model called `read(path, {start, end})` — the range is `{from, to}` —
 * and got the whole 8.3 KB file back silently, fell back to `sed -n` for the range on the next turn,
 * and ran out of budget on a task the same model resolved in 23 turns with a correct call.
 *
 * `help(read)` has the answer and was called ZERO times across 20 trials, against 3 in the run before:
 * it costs a round trip and guessing is free. 135 characters of signature removes the guess.
 *
 * A spec's `note` renders in parentheses after its signature, for any verb that sets one — the same
 * reasoning one step further: a fact that has to be known before the call goes where the call is read.
 */
export function verbList(caps: { allowSh?: boolean } = {}): string {
  const q = verbNames(caps).map((v) => {
    const sp = NATIVE_SPECS[v];
    const sig = "`" + (sp ? signature(sp) : v) + "`";
    return sp?.note ? `${sig} (${sp.note})` : sig;
  });
  return q.slice(0, -1).join(", ") + " and " + q[q.length - 1];
}
