/**
 * The in-repl VERBS, named once.
 *
 * Two consumers need this list and must not disagree: `js_repl.ts` binds the verbs into the repl's
 * global scope, and `buildSystem` (worker/system_prompt.ts) prints them — with `help(verb)`'s own text,
 * `verbHelps` below — into the system prompt so the agent knows what it can call. `help()` takes a NAME,
 * so a verb nothing names is one the agent can only find by guessing it exists — which is how `readLib`
 * (since removed) shipped fully specced and undiscoverable.
 *
 * Why a third module rather than `agent.ts` importing `js_repl.ts`: that file is a subprocess ENTRY
 * POINT with a stdin loop, so importing it into the harness starts the repl protocol — and installs the
 * repl's globals — inside the parent process.
 *
 * The SPECS, and the rendering of them, come from `verbspecs.ts`, which both sides import — that file
 * exists so they can. `tests/rollout_surface_test.ts` fails if the two lists ever drift.
 */

import { NATIVE_SPECS, renderLoomHelp, renderSpec } from "./verbspecs.ts";

/** Verbs every repl has, whatever it was granted. */
const BASE_VERBS = ["read", "search", "edit", "help"] as const;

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
 * EVERY GRANTED VERB'S HELP, exactly as `help(verb)` prints it, then `help(loom)`.
 *
 * This is what the system prompt carries for the repl tier, and on 2026-10-21 it replaced a hand-written
 * paragraph (Xiaohu's call): `Functions: `await read(…)` and … `help(read)` gives any of them in full …`
 * — 941 bytes on ONE line of 1,234 characters, which said less than the helps do and restated three facts
 * that already live here. The prompt is paid on every turn, but it is CACHED, so the marginal cost of
 * 7,702 bytes of help is near zero; the drift it ends cost four commits in a single session.
 *
 * The measurement that put a verb list in the prompt at all, kept because it is the reason the helps are
 * here and not just the names. On SWE-bench `sympy-20916` the prompt said `read` existed and nothing more;
 * the model called `read(path, {start, end})` — the range is `{from, to}` — and got the whole 8.3 KB file
 * back silently, fell back to `sed -n` for the range on the next turn, and ran out of budget on a task the
 * same model resolved in 23 turns with a correct call. `help(read)` has the answer and was called ZERO
 * times across 20 trials: it costs a round trip and guessing is free. 135 characters of signature removed
 * THAT guess and left the next one, because a signature is a list of parameter names and the help is what
 * says what they mean.
 *
 * ONE SOURCE, which is the point of printing it rather than paraphrasing it: `renderSpec` is the function
 * `help(x)` itself runs, so the prompt cannot disagree with `help(x)` — there is only one text.
 * `tests/rollout_surface_test.ts` asserts the prompt's block EQUALS `help(verb)` for every bound verb, so
 * a formatter that grew a second opinion fails there rather than drifting quietly.
 *
 * The gate is the one `verbNames` applies, not a second one: a `--no-repl-sh` run is told nothing about
 * `sh`, because the surface advertised must equal the surface held. `help` and `loom` are always there.
 */
export function verbHelps(caps: { allowSh?: boolean } = {}): string {
  const blocks = verbNames(caps).map((v) => renderSpec(NATIVE_SPECS[v]));
  // `loom` LAST, and it is a surface rather than a verb: no signature, no spec, just the read-only facts
  // `help(loom)` lists. The prompt used to spend a hand-written clause on them.
  blocks.push(renderLoomHelp());
  return blocks.join("\n\n");
}
