/**
 * A COMMAND THAT WAS WRONG, as opposed to a run that failed — the one distinction `loom`'s exit code draws:
 * 2 is bad usage, 1 is a harness fault (`loom-hq/docs/runner.md` §Exit code). A throw of this class is the only throw
 * `main.ts` turns into 2; every other throw that reaches it is a fault and exits 1.
 *
 * Thrown AT THE SOURCE — where an argument the user gave is judged (`flags.ts`, `providers/factory.ts`,
 * `main.ts` `readTaskFile`) — because that is the only place that knows the input was theirs. Sorting
 * errors by their TEXT afterwards is what this replaced: a regex over messages sent any fault that
 * happened to say "not found" to exit 2.
 *
 * Its own file, importing nothing, so `providers/factory.ts` can throw it without loading `flags.ts`.
 */
export class UsageError extends Error {
  override name = "UsageError";
}
