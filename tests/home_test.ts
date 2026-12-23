// "No HOME means no ~" (Xiaohu, 2026-09-25): one `homeDir()` (`loom/home.ts`) behind every home lookup, and
// no fallback in any of them. Before, each guessed differently — the library and the spawn records `""`,
// loombot's picker `"."` (its cwd) and its registry `"/"` (the machine's root) — and a guessed home decides
// what an agent may read and write. loombot refuses to start without one; the loom CLI runs on without the
// personal library and says so once.
import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import { type Msg, spawnAcp } from "../loom/acp/client.ts";
import { AUTH } from "./authed.ts";
import { fromFileUrl, join } from "@std/path";
import { homeDir, homeOf } from "../loom/home.ts";
import { globalDir, libraryContext } from "../loom/library.ts";
import { sessionDir } from "../loombot/registry.ts";
import { serveRegistry } from "../loombot/routes.ts";
import { childEnv } from "./spawned.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const root = fromFileUrl(import.meta.resolve("../"));

/** An environment of exactly these variables, for `homeDir`'s reader: nothing here moves this process's HOME. */
const envOf = (vars: Record<string, string>) => (key: string): string | undefined => vars[key];

Deno.test("home: no HOME, or an empty one, is undefined — never a guessed directory", () => {
  // Asked of an INJECTED environment, not by moving this process's HOME: `deno test --parallel` runs every
  // file in one process, and a HOME moved here was the HOME a sibling file's prompt was built from
  // (tracking:a-test-leaks-its-temporary-home). The subprocess tests below cover the real-environment door.
  const homeless: Record<string, string>[] = [{}, { HOME: "" }, { HOME: "", USERPROFILE: "" }];
  for (const vars of homeless) {
    assertEquals(homeDir(envOf(vars)), undefined, JSON.stringify(vars));
  }
  assertEquals(homeDir(envOf({ HOME: "/some/home" })), "/some/home");
  assertEquals(
    homeDir(envOf({ USERPROFILE: "/win/home" })),
    "/win/home",
    "Windows's spelling of the same fact",
  );
  // The default reader is this process's environment — production reads exactly what it always did.
  assertEquals(homeDir(), Deno.env.get("HOME") || Deno.env.get("USERPROFILE") || undefined);
});

Deno.test("home: a home handed in — null (or empty) is nobody's, omitted is the process's", () => {
  for (const none of [null, ""]) {
    assertEquals(homeOf(none), undefined, JSON.stringify(none));
    assertEquals(globalDir(none), undefined, "no home, no personal root");
    assert(
      !libraryContext(undefined, undefined, false).includes(
        ".loom/library/README.md` — read in EVERY",
      ),
      "and none is named",
    );
  }
  assertEquals(globalDir("/some/home"), join("/some/home", ".loom", "library"));
  assertEquals(homeOf(undefined), homeDir(), "omitted is the process's HOME, unchanged");
  assertEquals(globalDir(), globalDir(homeDir()));
});

Deno.test("home: loombot's registry refuses a ~ path with no HOME instead of reading it as /", () => {
  // It used to register "/" — the whole machine — for a typed `~`.
  assertThrows(() => sessionDir("~", null), Error, "no HOME");
  assertThrows(() => sessionDir("~/work", null), Error, "no HOME");
  assertEquals(sessionDir("/abs/work", null), "/abs/work", "a path given in full needs no home");
  assertEquals(
    sessionDir("~/work", "/h"),
    "/h/work",
    "and a home handed in is the one `~` means",
  );
});

Deno.test("home: serveRegistry refuses to serve with no HOME rather than read ~ as its cwd", async () => {
  const scope = await scratchDir("loom-home-scope-");
  try {
    let server: Deno.HttpServer | undefined;
    try {
      // The registry is never reached: the refusal comes before anything is served.
      server = serveRegistry({} as never, 0, { ...AUTH, scope, home: null });
    } catch (e) {
      assertStringIncludes((e as Error).message, "no HOME");
    }
    if (server) {
      await server.shutdown();
      throw new Error("serveRegistry served with no HOME");
    }
  } finally {
    await Deno.remove(scope, { recursive: true });
  }
});

/** A child with NO HOME at all: `clearEnv`, then only what a process needs to run and find its cache. */
function homeless(args: string[], cwd: string) {
  const env = childEnv({ PATH: Deno.env.get("PATH") ?? "/usr/bin:/bin" });
  const tmp = Deno.env.get("TMPDIR");
  if (tmp) env.TMPDIR = tmp;
  return new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", ...args],
    cwd,
    clearEnv: true,
    env,
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
    // A loombot that did NOT refuse would serve for ever: bound, so that mutant fails instead of hanging.
    signal: AbortSignal.timeout(20_000),
  }).output();
}

Deno.test("home: loombot with HOME removed refuses to start — exit 2, one line saying why", async () => {
  const dir = await scratchDir("loom-home-loombot-");
  try {
    // A port that was free a moment ago: never Xiaohu's 7777, and a loombot that did not refuse binds it.
    const probe = Deno.listen({ hostname: "127.0.0.1", port: 0 });
    const port = String((probe.addr as Deno.NetAddr).port);
    probe.close();
    const out = await homeless(
      [
        join(root, "loombot", "main.ts"),
        "--port",
        port,
        // NO `--provider` and no separator any more (2026-10-05), and nothing to name here anyway: this
        // child has no HOME, so there is no config file it could read a model out of.
      ],
      dir,
    );
    const err = new TextDecoder().decode(out.stderr).trim();
    assertEquals(out.code, 2, err);
    assertEquals(err.split("\n").length, 1, "one line: " + err);
    // The VARIABLE it is missing, and the exit code above; how the line explains itself is copy.
    assertStringIncludes(err, "HOME");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("home: with HOME removed `loom acp` REFUSES in one line, and --library is the remedy", async () => {
  // WHAT MOVED (2026-10-05). A run REQUIRES a writable user library - it is where the run keeps what it
  // learns - so a machine with no HOME has none, and saying so is the honest answer. The old behaviour was
  // to carry on with a notice, which meant every write the run made to its own library went nowhere.
  // Driven through `loom acp` (it was task mode until 2026-12-20): the refusal is at START, before the
  // first JSON-RPC answer, so the client sees the process end and the exit status says so.
  const dir = await scratchDir("loom-home-cli-");
  try {
    const script = join(dir, "script.json");
    await Deno.writeTextFile(script, JSON.stringify([{ final: "DONE" }]));
    const env = childEnv({
      PATH: Deno.env.get("PATH") ?? "/usr/bin:/bin",
      LOOM_ACP_PROVIDER: "scripted:" + script,
    });
    const tmp = Deno.env.get("TMPDIR");
    if (tmp) env.TMPDIR = tmp;
    const refused = spawnAcp({ cwd: dir, env, clearEnv: true, waitMs: 20_000 });
    await assertRejects(() => refused.open(), Error, "closed its stdout");
    const out = await refused.close();
    const err = refused.err().trim();
    assertEquals(out.code, 1, err);
    // The missing variable and THE FLAG THAT FIXES IT -- two names, no sentence.
    assertStringIncludes(err, "HOME");
    assertStringIncludes(err, "--library");
    assertEquals(err.split("\n").length, 1, "one line: " + err);
    // NAMING ONE IS THE REMEDY - the same command plus `--library` - and the directory is CREATED, which
    // is what "requires a writable user library" means in practice.
    const lib = join(dir, "lib");
    const ok = spawnAcp({
      cwd: dir,
      env,
      clearEnv: true,
      args: ["--library", lib],
      waitMs: 20_000,
    });
    try {
      const sid = await ok.open();
      const res = await ok.prompt(sid, "go");
      assertEquals((res.result as Msg | undefined)?.stopReason, "end_turn", JSON.stringify(res));
      assertStringIncludes(ok.answer(sid), "DONE");
    } finally {
      const status = await ok.close();
      assertEquals(status.code, 0, ok.err());
    }
    assert((await Deno.stat(lib)).isDirectory, "the named user library is created");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
