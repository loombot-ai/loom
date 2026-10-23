/**
 * A CHILD WITH ITS OWN HOME MUST NOT GET ITS OWN MODULE CACHE.
 *
 * Nine test files spawn a real child with `env: { HOME: <tempdir> }` — right, and the thing that keeps a
 * suite out of a person's `~/.loom`. But Deno's module cache lives UNDER HOME (`Library/Caches/deno` on
 * macOS, `$XDG_CACHE_HOME/deno` or `~/.cache/deno` on Linux), so the same line isolated the cache and every
 * spawn recompiled the tree: 1,743 ms and 14,466 files under HOME per spawn, against 180 ms and zero with
 * the runner's cache shared. One run left 3,862,873 files in a temp dir and a Ctrl-C spent 113.9 s deleting
 * them.
 *
 * `childEnv` in `tests/spawned.ts` is the one place a child env is built, and it always carries DENO_DIR.
 * THIS FILE IS THE GUARD, and it is behavioural on purpose: no assertion here reads the suite's source text
 * (six tests in this repo assert against source and every one has blocked a refactor). It spawns a real
 * child through the helper and looks at what the child WROTE, so it fails for a helper that stops carrying
 * the variable — the only way the next spawn can regress while it goes through the helper.
 *
 * WHAT IT CANNOT SEE, said plainly: a NEW spawn that writes `env: { HOME: dir }` inline, bypassing the
 * helper. Nothing behavioural can see that — `Deno.Command` is not interceptable — and the alternative is a
 * grep over `tests/*.ts`, which is the assert-against-source shape this repo has been burned by. The helper
 * being the only builder, and its doc comment carrying the measurement, is what a reviewer has instead.
 */
import { assert, assertEquals } from "@std/assert";
import { existsSync, walk } from "@std/fs";
import { fromFileUrl, join } from "@std/path";
import { childEnv, denoCacheDir, RUNNER_DENO_DIR } from "./spawned.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const ROOT = fromFileUrl(new URL("../", import.meta.url));
const dec = new TextDecoder();

Deno.test("child cache: the runner's cache is where deno itself says it is", async () => {
  // DENO'S OWN WORD, not a path this file spells: `deno info --json` reports the directory the runner
  // compiles into, whatever platform and whatever DENO_DIR. A resolver that disagrees with it would send
  // children at a cache nothing populates, which is the slow path wearing the fast path's clothes.
  const out = await new Deno.Command(Deno.execPath(), {
    args: ["info", "--json"],
    stdout: "piped",
    stderr: "piped",
  }).output();
  assert(out.success, "deno info --json: " + dec.decode(out.stderr));
  const denoDir = JSON.parse(dec.decode(out.stdout)).denoDir as string;
  assertEquals(RUNNER_DENO_DIR, denoDir, "the resolved cache is the one deno reports");
});

Deno.test("child cache: the default comes from the environment, on every platform", () => {
  // Parameterised so the platforms this machine is NOT are checkable too: a hard-coded macOS path would
  // pass here and break the first time anyone runs the suite on Linux.
  const envOf = (vars: Record<string, string>) => (key: string) => vars[key];
  assertEquals(denoCacheDir(envOf({ HOME: "/h" }), "darwin"), "/h/Library/Caches/deno");
  assertEquals(denoCacheDir(envOf({ HOME: "/h" }), "linux"), "/h/.cache/deno");
  assertEquals(denoCacheDir(envOf({ HOME: "/h", XDG_CACHE_HOME: "/x" }), "linux"), "/x/deno");
  assertEquals(denoCacheDir(envOf({ LOCALAPPDATA: "/local" }), "windows"), "/local/deno");
  assertEquals(
    denoCacheDir(envOf({ HOME: "/h", DENO_DIR: "/d" }), "darwin"),
    "/d",
    "a runner that sets DENO_DIR means it, and the child follows the runner",
  );
});

Deno.test("child cache: a child spawned through childEnv writes no cache under its HOME", async () => {
  const home = await scratchDir("child-cache-");
  try {
    // A REAL loom child, and the heaviest cheap one: `--help` still type-checks and compiles the whole
    // tree, which is what filled those temp dirs.
    const out = await new Deno.Command(Deno.execPath(), {
      args: ["run", "-A", join(ROOT, "loom", "main.ts"), "--help"],
      cwd: home,
      stdout: "piped",
      stderr: "piped",
      env: childEnv({ HOME: home }),
    }).output();
    assert(out.success, "the child ran: " + dec.decode(out.stderr));

    // THE PLATFORM'S CACHE DIRECTORY, RESOLVED UNDER THE CHILD'S HOME — the same function the helper uses,
    // so this asks about Library/Caches/deno on macOS and .cache/deno on Linux without naming either.
    const wouldBe = denoCacheDir((key) => (key === "HOME" ? home : undefined), Deno.build.os);
    assertEquals(
      existsSync(wouldBe),
      false,
      "no module cache under the child's HOME: " + wouldBe,
    );
    // And nothing cache-shaped under any other spelling either: a compiled tree is ~14,500 files.
    let files = 0;
    const sample: string[] = [];
    for await (const e of walk(home, { includeDirs: false })) {
      files++;
      if (sample.length < 5) sample.push(e.path.slice(home.length));
    }
    assert(
      files < 100,
      "a child sharing the cache writes almost nothing under HOME; got " + files +
        " files, e.g. " + sample.join(", "),
    );
  } finally {
    await Deno.remove(home, { recursive: true });
  }
});

Deno.test("child cache: the HOME the caller asked for is the HOME the child gets", async () => {
  // THE ISOLATION IS THE POINT AND THE CACHE IS THE ADDITION. A helper that dropped HOME would make every
  // spawn fast and let a test write into the real ~/.loom, so the child is asked what it sees.
  const home = await scratchDir("child-home-");
  try {
    const out = await new Deno.Command(Deno.execPath(), {
      args: ["eval", "console.log(Deno.env.get('HOME') ?? '<unset>')"],
      stdout: "piped",
      stderr: "piped",
      env: childEnv({ HOME: home }),
    }).output();
    assert(out.success, "the child ran: " + dec.decode(out.stderr));
    assertEquals(dec.decode(out.stdout).trim(), home, "the child's HOME is the temp one");
  } finally {
    await Deno.remove(home, { recursive: true });
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
