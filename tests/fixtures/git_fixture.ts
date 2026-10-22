/**
 * THE GIT FIXTURES THE SUITE BUILDS, in ONE place — so the rule that keeps them inside their own temp dir
 * cannot be got right in one file and forgotten in the next. It was got wrong in two: this helper was copied
 * as a private `git()` in `tests/doctor_library_test.ts` and as `gitRepo()`'s loop in
 * `tools/agent-ab/agent_ab_test.ts`, and BOTH handed a real repository the fixture's index and commits.
 *
 * THE RULE, measured: an inherited `GIT_DIR`/`GIT_INDEX_FILE` — which a git hook exports into every child of
 * `deno task check`, and `tools/hooks/pre-push` runs it — BEATS `git -C <dir>`. `gitIn()` therefore spawns
 * git with `clearEnv: true` and `env: gitEnv(...)`, so the directory is the only thing left that can decide
 * which repository is touched. `loom/gitenv.ts` carries the measurement and what the damage looked like.
 */
import { dirname, join } from "@std/path";
import { gitEnv } from "../../loom/gitenv.ts";
import { scratchDirSync } from "./scratch.ts";

function tmp(prefix: string): string {
  return Deno.realPathSync(scratchDirSync(prefix));
}

function write(path: string, text: string) {
  Deno.mkdirSync(dirname(path), { recursive: true });
  Deno.writeTextFileSync(path, text);
}

/**
 * Run git in `cwd`, in an environment that cannot point it anywhere else, with the fixture's own identity.
 * Returns stdout; throws naming git's stderr when the command fails. `date` fixes both timestamps; `env` is
 * the caller's own additions (identity, or a variable the case under test needs).
 */
export async function gitIn(
  cwd: string,
  args: string[],
  opts: { date?: string; env?: Record<string, string> } = {},
): Promise<string> {
  const extra: Record<string, string> = {
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
    ...(opts.env ?? {}),
  };
  if (opts.date) {
    Object.assign(extra, { GIT_AUTHOR_DATE: opts.date, GIT_COMMITTER_DATE: opts.date });
  }
  const r = await new Deno.Command("git", {
    // THE TWO LINES THAT MATTER: nothing is inherited, and nothing in what is composed relocates the repo.
    clearEnv: true,
    env: gitEnv(extra),
    args: [
      "-C",
      cwd,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    stdout: "piped",
    stderr: "piped",
    stdin: "null",
  }).output();
  if (!r.success) {
    throw new Error(
      "git " + args.join(" ") + " in " + cwd + ": " + new TextDecoder().decode(r.stderr),
    );
  }
  return new TextDecoder().decode(r.stdout);
}

/** A repo with src/a.ts (changed 2026-03-01), src/b.ts (never changed) and src/gone.ts (deleted). */
export async function citedFileRepo(): Promise<string> {
  const dir = tmp("doclib-");
  await gitIn(dir, ["init", "-q"]);
  write(join(dir, "src/a.ts"), "one\n");
  write(join(dir, "src/b.ts"), "b\n");
  write(join(dir, "src/gone.ts"), "g\n");
  await gitIn(dir, ["add", "-A"], { date: "2026-01-01T10:00:00" });
  await gitIn(dir, ["commit", "-qm", "first"], { date: "2026-01-01T10:00:00" });
  write(join(dir, "src/a.ts"), "two\n");
  await gitIn(dir, ["commit", "-qam", "change a"], { date: "2026-03-01T10:00:00" });
  await gitIn(dir, ["rm", "-q", "src/gone.ts"], { date: "2026-03-02T10:00:00" });
  await gitIn(dir, ["commit", "-qm", "drop gone"], { date: "2026-03-02T10:00:00" });
  return dir;
}
