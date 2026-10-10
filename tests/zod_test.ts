// The one thing Zod costs us that a linter cannot see: TWO version pins.
//
// `js_repl.ts` is spawned with no `--config` — its cwd is the agent's workdir — so a bare `"zod"`
// there would resolve against whatever `deno.json` happens to sit above that directory, or fail outright
// with `Import "zod" not a dependency`. It therefore pins the version in the specifier, and `deno.json`
// pins the same one for the harness. Nothing but this test keeps them equal, and a drift would be quiet:
// two zod versions in one run, both working, until a schema built by one is parsed by the other.
import { assert, assertEquals } from "@std/assert";
import { moduleGraph } from "./module_graph.ts";
import { fromFileUrl } from "@std/path";

const root = fromFileUrl(import.meta.resolve("../"));

Deno.test("zod: the repl's pinned version equals the one deno.json declares", async () => {
  const config = JSON.parse(await Deno.readTextFile(root + "deno.json"));
  const declared = config.imports?.zod as string | undefined;
  assertEquals(typeof declared, "string", "deno.json must declare zod");

  // What the repl child actually RESOLVES, from the module graph deno builds for js_repl.ts, rather than
  // a regex over its import line: the pin may move to any file the child imports and this still holds.
  // js_repl.ts pins zod in its own specifier because the child used to run with no config, so the two
  // versions are declared in two places and must be bumped together.
  const graph = await moduleGraph(root + "loom/repl/js_repl.ts");
  const zods = graph.loaded.filter((s) => /^npm:\/?zod@/.test(s)).map((s) =>
    s.replace(/^npm:\/?/, "npm:")
  );
  assert(
    zods.length > 0,
    "the repl child no longer loads zod — then this test guards nothing; delete it",
  );
  assertEquals(
    [...new Set(zods)],
    [declared],
    "the repl child resolves a different zod than deno.json declares; bump both together",
  );

  // An EXACT pin, not a range. A range would let the two resolve differently on different machines
  // even while these strings agree, which is the drift this test cannot otherwise see.
  assertEquals(
    /^npm:zod@\d+\.\d+\.\d+$/.test(declared!),
    true,
    `zod must be pinned exactly, got ${declared}`,
  );
});
