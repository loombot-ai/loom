#!/usr/bin/env -S deno run -A
/**
 * PUSH THIS REPOSITORY, THEN PUBLISH THE LIBRARY MIRROR - `deno task push [git push args]`.
 *
 * **WHY A WRAPPER AND NOT A HOOK** (2026-12-11, card 212f). The mirror has to be published AFTER the loom
 * push SUCCEEDS: publishing first would leave the public PROVENANCE naming a commit nobody can fetch, or a
 * mirror commit about bytes the remote refused. git has no client-side post-push hook - `pre-push` runs
 * before the transfer and cannot see its outcome, and `post-receive`/`post-update` are the SERVER's. So the
 * ordering is carried by the command that does the two things in order, and `deno task push` IS that command.
 * `tools/hooks/pre-push` still runs the gate and says out loud that a bare `git push` does not mirror: a
 * silent difference between two ways to publish would be worse than either.
 *
 * A FAILED MIRROR IS NOT A FAILED PUSH, and this says so: the loom commit IS on the remote by then, so the
 * exit code is non-zero and the message says the push succeeded and the mirror did not - the next run
 * continues from the mirror's own checkout.
 */
const args = Deno.args.filter((a) => a !== "--");
const pushed = await new Deno.Command("git", {
  args: ["push", ...args],
  stdout: "inherit",
  stderr: "inherit",
}).output();
if (pushed.code !== 0) {
  console.error("loom push: git push exited " + pushed.code + " - nothing was mirrored.");
  Deno.exit(pushed.code);
}
console.log("loom push: pushed.");
const mirror = await new Deno.Command("deno", {
  args: ["run", "-A", "tools/library_mirror.ts"],
  stdout: "inherit",
  stderr: "inherit",
}).output();
if (mirror.code !== 0) {
  console.error(
    "loom push: THE PUSH SUCCEEDED AND THE LIBRARY MIRROR DID NOT (exit " + mirror.code + ")." +
      "\n  The loom commit is on the remote; loombot-ai/library is not updated for it." +
      "\n  Fix what the mirror refused, then:  deno task library:mirror",
  );
  Deno.exit(mirror.code);
}
console.log("loom push: pushed, and the library mirror published.");
