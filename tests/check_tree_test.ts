// THE GATE'S TYPE CHECK IS THE WHOLE TREE NOW (`tools/check_tree.ts`), so the only way a file escapes it is
// a NAMED EXCLUSION — and these are the assertions that keep those names honest.
//
// Why they exist (card t20261019-101809-592b, measured 2026-10-19): the gate type-checked ONE entry point
// (`deno check relay/peer/dev_check.ts`) and `deno test` loads what its 189 test files import, so **54 of
// the tree's 440 `.ts`/`.tsx` files were reached by NEITHER** — `loombot/main.ts`, the daemon's own binary,
// among them. Nothing was broken that night (`deno check loombot/main.ts` was green); the hole was that
// nothing WOULD have said so, which is the same hole that let `tests/fixtures/relay_worker_fakes.ts` sit
// there with a `TS2307` on a path in no tree.
//
// The fix is not a longer list of entry points but the end of reachability as the criterion: every file is a
// ROOT of one `deno check`. What remains to defend is the SHORT LIST of files left out, and the walk's own
// skip rules — a walk with a skip list can only prove that what it skips is what it says it skips.
import { assert, assertEquals } from "@std/assert";
import { dirname, fromFileUrl, join } from "@std/path";
import { EXCLUDED, treeFiles } from "../tools/check_tree.ts";

const ROOT = dirname(dirname(fromFileUrl(import.meta.url)));

async function hasGit(): Promise<boolean> {
  try {
    await Deno.stat(join(ROOT, ".git"));
    return true;
  } catch {
    return false;
  }
}

const GIT = await hasGit();

Deno.test("every exclusion in tools/check_tree.ts carries a REASON, not a word", () => {
  for (const e of EXCLUDED) {
    assert(!e.path.startsWith("/"), e.path + " is an absolute path: exclusions are repo-relative");
    assert(
      e.reason.length >= 40,
      e.path + "'s reason is too short to be a reason: " + JSON.stringify(e.reason),
    );
    // A reason nobody can check is a silent exclusion with extra words. It has to name a date it was
    // measured, a mechanism, or a line of configuration - `tests/AGENT.md`'s rule for every claim here.
    assert(
      /20\d\d-\d\d-\d\d|measured|loadTools|deno\.json|transpile/.test(e.reason),
      e.path + "'s reason names no measurement and no mechanism: " + JSON.stringify(e.reason),
    );
  }
});

Deno.test("an exclusion that has become checkable, or a stale one, REDS this test", async () => {
  // A name for a file that is gone is the other half of a silent exclusion: it reads like coverage and
  // excludes nothing.
  for (const e of EXCLUDED) await Deno.stat(join(ROOT, e.path));
  // ONE ROW AT A TIME: checked together, one row that always fails would hide another that has become
  // checkable.
  for (const e of EXCLUDED) await failsCheck(e.path);
});

async function failsCheck(path: string): Promise<void> {
  const out = await new Deno.Command(Deno.execPath(), {
    args: ["check", path],
    cwd: ROOT,
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  }).output();
  const said = new TextDecoder().decode(out.stdout) + new TextDecoder().decode(out.stderr);
  assert(
    !out.success,
    path + " is excluded from `deno task check` and now PASSES `deno check` — remove it from " +
      "EXCLUDED in tools/check_tree.ts, where its reason is written",
  );
  assert(
    /TS\d+/.test(said),
    path + " failed to type-check without naming a TS error, so the exclusion is hiding " +
      "something else — say what, in the reason: " + said.slice(0, 400),
  );
}

Deno.test({
  name: "the walk leaves nothing out: every .ts git tracks is checked, or excluded by name",
  ignore: !GIT,
  fn: async () => {
    // GIT IS THE INDEPENDENT ENUMERATION, and that is the whole point: `treeFiles` and this test must not
    // share a skip list, or the test only proves the walk skips what the walk says it skips. git knows what
    // the repository owns; the walk knows what it walked; the difference must be exactly the NAMED
    // exclusions plus `deno.json`'s own `exclude` list.
    const tracked = await new Deno.Command("git", {
      args: ["ls-files", "-z", "*.ts", "*.tsx"],
      cwd: ROOT,
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
    }).output();
    assert(
      tracked.success,
      "git ls-files failed in a checkout: " +
        new TextDecoder().decode(tracked.stderr),
    );
    const owned = new TextDecoder().decode(tracked.stdout).split("\0").filter(Boolean);
    assert(
      owned.length > 400,
      "git listed only " + owned.length + " .ts files — is this the repo root?",
    );

    const cfg = JSON.parse(await Deno.readTextFile(join(ROOT, "deno.json"))) as {
      exclude?: string[];
    };
    const under = (rel: string, dir: string) => rel === dir || rel.startsWith(dir + "/");
    const byConfig = (rel: string) => (cfg.exclude ?? []).some((d) => under(rel, d));
    const byName = new Set(EXCLUDED.map((e) => e.path));
    const files = new Set(await treeFiles(ROOT));

    // **A FILE THE WORKING TREE HAS DELETED IS NOT WALKED, AND THAT IS NOT AN EXCLUSION** (2026-12-03): `git
    // ls-files` lists what the INDEX tracks, so a deletion that has not been committed yet reads as a file
    // the gate walks past. It is not: it is gone. The gate asks the filesystem, which is what it walks.
    const missed = owned.filter((f) =>
      !files.has(f) && !byName.has(f) && !byConfig(f) &&
      // a tracked path with no file behind it is a pending deletion, not a silent exclusion
      (() => {
        try {
          Deno.statSync(new URL(f, new URL("../", import.meta.url)));
          return true;
        } catch {
          return false;
        }
      })()
    );
    assertEquals(
      missed,
      [],
      "the gate walks past these tracked files — a silent exclusion, which is what produced " +
        "card t20261019-101809-592b. Add each one to EXCLUDED in tools/check_tree.ts WITH ITS REASON, or " +
        "stop the walk from skipping it: " + missed.join(", "),
    );
  },
});

Deno.test("deno.json runs the tree check as the gate's type step, and keeps `typecheck` for a hand run", async () => {
  const cfg = JSON.parse(await Deno.readTextFile(join(ROOT, "deno.json"))) as {
    tasks: Record<string, string>;
  };
  assert(
    cfg.tasks.check.includes("tools/check_tree.ts"),
    "`check` no longer type-checks the tree, so the 54 files no gate reached are back: " +
      cfg.tasks.check,
  );
  assertEquals(
    cfg.tasks.typecheck,
    "deno run -A tools/check_tree.ts",
    "`typecheck` is the hand-run door to the same check the gate runs",
  );
});
