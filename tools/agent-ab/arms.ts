// Building an experiment's arms, and the before/after hashes that prove no trial touched a real library.
import { dirname, fromFileUrl, join } from "@std/path";
import type { ArmSpec, Edit, Spec } from "./spec.ts";
import { gitEnv } from "../../loom/gitenv.ts";

export const HERE = dirname(fromFileUrl(import.meta.url));
/** The checkout the harness itself lives in: the default tree, and the git repo trees and pins come from. */
export const REPO = join(HERE, "..", "..");

export async function run(cmd: string[], opts: Deno.CommandOptions = {}) {
  const o = await new Deno.Command(cmd[0], {
    args: cmd.slice(1),
    stdout: "piped",
    stderr: "piped",
    ...opts,
  }).output();
  const td = new TextDecoder();
  return { code: o.code, stdout: td.decode(o.stdout), stderr: td.decode(o.stderr) };
}

async function must(cmd: string[], opts: Deno.CommandOptions = {}) {
  const r = await run(cmd, opts);
  if (r.code) throw new Error(cmd.join(" ") + ": " + r.stderr.trim());
  return r.stdout;
}

/** A content hash of a directory tree: every file's path and bytes, plus every directory's path. "absent" if none. */
export async function treeHash(dir: string): Promise<string> {
  try {
    await Deno.stat(dir);
  } catch {
    return "absent";
  }
  const r = await run([
    "sh",
    "-c",
    'cd "$1" && find . -print | LC_ALL=C sort | while read -r p; do ' +
    'if [ -f "$p" ]; then printf "%s %s\\n" "$p" "$(shasum -a 256 < "$p" | cut -d" " -f1)"; ' +
    'else printf "%s\\n" "$p"; fi; done | shasum -a 256 | cut -d" " -f1',
    "sh",
    dir,
  ]);
  if (r.code) throw new Error(r.stderr);
  return r.stdout.trim();
}

/** The library roots a trial must never touch: the personal root, and any the spec names. The main
 * checkout's `.loom/library` is NOT one of them — a per-workdir library is not a root — because an inert
 * path in a before/after hash makes a measurement say nothing. */
export function realRoots(spec?: Pick<Spec, "realRoots">): string[] {
  return [
    join(Deno.env.get("HOME")!, ".loom", "library"),
    ...(spec?.realRoots ?? []),
  ];
}

export async function hashRoots(roots: string[]): Promise<Record<string, string>> {
  const h: Record<string, string> = {};
  for (const r of roots) h[r] = await treeHash(r);
  return h;
}

/** Apply exact-once replacements under dir. Throws naming the edit that matched 0 or 2+ times. */
export async function applyEdits(dir: string, edits: Edit[]) {
  for (const e of edits) {
    const f = join(dir, e.file);
    const text = await Deno.readTextFile(f);
    const count = text.split(e.find).length - 1;
    if (count !== 1) {
      throw new Error(
        e.file + ": the edit's find text occurs " + count + " times, not once: " +
          JSON.stringify(e.find.slice(0, 80)),
      );
    }
    await Deno.writeTextFile(f, text.replace(e.find, () => e.replace));
  }
}

/**
 * Apply a unified diff (-p1) to dir, which need not be a git repo.
 *
 * THE ENVIRONMENT IS COMPOSED, NOT INHERITED. A git hook exports GIT_DIR into every child — `deno task
 * check` inherits one from tools/hooks/pre-push — and GIT_DIR BEATS `cwd`, so `git apply` resolved the
 * patch against the HOOK's repository and failed with "loom/verbs.ts: No such file or directory" on a
 * tree that has it. See loom/gitenv.ts.
 */
export async function applyPatch(dir: string, patch: string) {
  await must(["git", "apply", "-p1", "--whitespace=nowarn", patch], {
    cwd: dir,
    clearEnv: true,
    env: gitEnv(),
  });
}

/** `git archive <rev>` of the harness's repo, unpacked into dest. */
export async function archiveTree(rev: string, dest: string, repo = REPO) {
  await Deno.mkdir(dest, { recursive: true });
  // The same rule as applyPatch's: the DIRECTORY decides, so nothing a hook exported may reach this child.
  const r = await run([
    "sh",
    "-c",
    'git -C "$1" archive "$2" | tar -x -C "$3"',
    "sh",
    repo,
    rev,
    dest,
  ], { clearEnv: true, env: gitEnv() });
  if (r.code) throw new Error("git archive " + rev + ": " + r.stderr.trim());
}

export interface BuiltArm {
  name: string;
  /** The tree loom runs from. */
  tree: string;
  /** The system library template (copied per trial). */
  library: string;
  /** The argv `acp` is appended to: each trial is one `loom acp` session (`trial.ts` `acpTrial`). */
  command: string[];
  env: Record<string, string>;
}

export const armDir = (out: string, name: string) => join(out, "arms", name);

export function commandOf(a: ArmSpec, tree: string): string[] {
  const cmd = a.command ??
    ["deno", "run", "-A", "--config", "{tree}/deno.json", "{tree}/loom/main.ts"];
  return cmd.map((s) => s.replaceAll("{tree}", tree));
}

/**
 * One arm on disk under out/arms/<name>/: `tree/` (only when the arm names a rev) and `library/`, plus
 * arm.json saying what was built. Idempotent: an existing arm folder is rebuilt from scratch.
 */
export async function buildArm(out: string, a: ArmSpec, repo = REPO): Promise<BuiltArm> {
  const d = armDir(out, a.name);
  await Deno.remove(d, { recursive: true }).catch(() => {});
  await Deno.mkdir(d, { recursive: true });
  let tree = repo;
  if (a.tree) {
    tree = join(d, "tree");
    await archiveTree(a.tree, tree, repo);
    if (a.patch) await applyPatch(tree, a.patch);
    if (a.edits) await applyEdits(tree, a.edits);
  }
  const library = join(d, "library");
  await must(["cp", "-R", a.library?.from ?? join(tree, "loom", "library"), library]);
  if (a.library?.patch) await applyPatch(library, a.library.patch);
  if (a.library?.edits) await applyEdits(library, a.library.edits);
  const built = { name: a.name, tree, library, command: commandOf(a, tree), env: a.env ?? {} };
  await Deno.writeTextFile(join(d, "arm.json"), JSON.stringify({ ...built, spec: a }, null, 1));
  return built;
}

export async function loadArm(out: string, name: string): Promise<BuiltArm> {
  return JSON.parse(await Deno.readTextFile(join(armDir(out, name), "arm.json")));
}

/** Files that differ between two arms' trees and libraries (the audit of what an arm changed). */
export async function armDiff(
  x: BuiltArm,
  y: BuiltArm,
): Promise<{ files: string[]; diff: string }> {
  const pairs: [string, string][] = [[x.library, y.library]];
  if (x.tree !== y.tree) pairs.push([x.tree, y.tree]);
  let diff = "";
  const files: string[] = [];
  for (const [p, q] of pairs) {
    const r = await run(["diff", "-ru", p, q]);
    diff += r.stdout;
    const q2 = await run(["diff", "-rq", p, q]);
    files.push(...q2.stdout.split("\n").filter(Boolean));
  }
  return { files, diff };
}

/** After-hashes against setup's before-hashes, and no trial checkout left registered. */
export async function verify(out: string) {
  const before: Record<string, string> = JSON.parse(
    await Deno.readTextFile(join(out, "hash-before.json")),
  );
  const after = await hashRoots(Object.keys(before));
  await Deno.writeTextFile(join(out, "hash-after.json"), JSON.stringify(after, null, 2));
  await run(["git", "-C", REPO, "worktree", "prune"]);
  const wt = (await run(["git", "-C", REPO, "worktree", "list"])).stdout;
  const leftoverWorktrees = wt.split("\n").filter((l) => l.includes(join(out, "trials")));
  const changed = Object.keys(before).filter((r) => before[r] !== after[r]);
  return { before, after, unchanged: changed.length === 0, changed, leftoverWorktrees };
}
