/**
 * The repl code `loom_harbor/agent.py` writes is a Python string, so no check of loom's reads it. This
 * takes every call in it rooted at a repl global and asks a REAL repl whether each is a function there.
 * Known gaps: calls built by interpolation or concatenation, chains split across lines, bracket access,
 * and arguments (`help(workers.x)` checks only `help`). `workers.<x>.<y>` chains are skipped: those
 * workers exist only in a task.
 */
import { assert, assertEquals } from "@std/assert";
import { verbNames } from "../loom/repl/verbs.ts";
import { agentSaw, js, run } from "./rollout_fixtures.ts";
import { removeScratchAtEnd } from "./fixtures/scratch.ts";

Deno.test("harbor adapter: every repl call loom_harbor writes is a function in a real repl", async () => {
  const globals = "tools workers loadTools unloadTools startWorker stopWorker".split(" ");
  const roots = [...verbNames({ allowSh: true }), ...globals];
  const call = new RegExp(
    `(?<![\\w$.])((?:${roots.join("|")})(?:\\.[A-Za-z_$][\\w$]*)*)\\s*\\(`,
    "g",
  );
  const src = await Deno.readTextFile(new URL("../loom_harbor/agent.py", import.meta.url));
  const chains = [...new Set([...src.matchAll(call)].map((m) => m[1]))]
    .filter((c) => !/^workers\.[^.]+\./.test(c)).sort();
  assert(
    chains.some((c) => c.endsWith(".mcp")),
    `the scan found no .mcp call, so it checks nothing: ${chains}`,
  );

  const probe = `const seen = {};
    for (const c of ${JSON.stringify(chains)}) {
      try { seen[c] = typeof eval(c); } catch (e) { seen[c] = "throws: " + e.message; }
    }
    return "VERBS=" + JSON.stringify(seen);`;
  const { result } = await run([js(probe), { final: "done" }]);
  const seen = JSON.parse(agentSaw(result.transcript).match(/VERBS=(\{.*?\})/)![1]);
  const missing = chains.filter((c) => seen[c] !== "function").map((c) => `${c} -> ${seen[c]}`);
  assertEquals(missing, [], "loom_harbor writes repl code calling what the repl lacks");
});

removeScratchAtEnd();
