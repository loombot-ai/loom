// What the read scope actually holds against — measured, because the docs claimed more than it does.
//
// `AGENTS.md` said that with `--no-repl-sh` the workdir scoping is "a real boundary". It is
// nearly that, and the gap is worth pinning in a test rather than in prose: Deno checks a read
// against the path as *written*, not against where it resolves. So a symlink the workdir already
// contained is a way out. What saves it from being a free-for-all is that the agent cannot create
// one — `Deno.symlink()` demands UNSCOPED read and write, which no repl has.
//
// Both halves are Deno's behaviour rather than loom's, so they are tested at that level: a scoped
// subprocess, no harness. If a future Deno resolves paths before checking them, the first test
// fails and the docs it guards get corrected instead of quietly becoming wrong.
import { assert, assertEquals } from "@std/assert";
import { join } from "@std/path";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/** Run one snippet with read+write scoped to `dir`, exactly as a repl is scoped. */
async function scoped(dir: string, code: string): Promise<{ out: string; ok: boolean }> {
  // Fed on stdin (`run -`) rather than `deno eval`, which is fussy about flags before the code.
  const child = new Deno.Command(Deno.execPath(), {
    args: ["run", `--allow-read=${dir}`, `--allow-write=${dir}`, "-"],
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const w = child.stdin.getWriter();
  await w.write(new TextEncoder().encode(code));
  await w.close();
  const { code: status, stdout, stderr } = await child.output();
  return {
    out: new TextDecoder().decode(stdout) + new TextDecoder().decode(stderr),
    ok: status === 0,
  };
}

Deno.test("sandbox: a read follows a symlink OUT of the scope", async () => {
  // The workdirs people actually have are full of these — a ExampleBuildSystem package's `build/`, a
  // node_modules tree, a checkout with shared fixtures.
  const outside = await scratchDir("loom-outside-");
  const workdir = await scratchDir("loom-scope-");
  await Deno.writeTextFile(join(outside, "secret.txt"), "OUTSIDE");
  await Deno.symlink(outside, join(workdir, "build"));

  const r = await scoped(
    workdir,
    `console.log(await Deno.readTextFile("${join(workdir, "build", "secret.txt")}"));`,
  );
  assert(
    r.out.includes("OUTSIDE"),
    `expected the read to escape via the link; got: ${r.out.slice(0, 200)}`,
  );
});

Deno.test("sandbox: but the agent cannot CREATE one", async () => {
  // This is what keeps the hole a property of the directory rather than an escalation the agent
  // can perform at will.
  const workdir = await scratchDir("loom-scope-");
  const r = await scoped(
    workdir,
    `await Deno.symlink("/", "${join(workdir, "out")}");`,
  );
  assertEquals(r.ok, false, "Deno.symlink must not succeed under a scoped grant");
  assert(
    r.out.includes("NotCapable") && r.out.includes("unscoped"),
    `expected an unscoped-permission refusal; got: ${r.out.slice(0, 200)}`,
  );
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
