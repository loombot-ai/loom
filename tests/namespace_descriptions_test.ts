// `help(workers)` and `help(tools)` — the inventories — give each namespace one line, with what it is for
// taken from what already says so: an MCP server's `initialize` instructions, a loaded module's `@module`
// comment, a sub-agent's task, a shell worker's command. None, and the line says nothing more.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { Session } from "../loom/session.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { scratchDir } from "./fixtures/scratch.ts";
import { until } from "./poll.ts";
import { agentSaw, js, run } from "./rollout_fixtures.ts";

const WORKBENCH = fromFileUrl(import.meta.resolve("./fixtures/workbench_mcp_server.ts"));
const MINI = fromFileUrl(import.meta.resolve("./fixtures/mini_mcp_server.ts"));

/** The line `help(...)` gives one namespace. */
const lineOf = (text: string, ns: string) => text.split("\n").find((l) => l.startsWith(ns + ":"));

Deno.test("help(workers): a server's line is the first sentence of its initialize instructions, and one without has none", async () => {
  const dir = await scratchDir("ns-describe-");
  const deno = JSON.stringify(Deno.execPath());
  const code = `await startWorker.mcp("wb", ${deno}, ["run", "-A", ${
    JSON.stringify(WORKBENCH)
  }, "--instructions"]);
await startWorker.mcp("mini", ${deno}, ["run", "-A", ${JSON.stringify(MINI)}]);
await Deno.writeTextFile("inventory.txt", help(workers));
await stopWorker("wb");
await stopWorker("mini");
return "ok";`;
  await Deno.writeTextFile(
    join(dir, "script.json"),
    JSON.stringify([{ tool: "repl_run", args: { code } }, { final: "done" }]),
  );
  const session = await Session.open({
    maxContext: DEFAULT_MAX_CONTEXT,
    workdir: dir,
    provider: "scripted:" + join(dir, "script.json"),
    home: dir,
  });
  try {
    const root = session.start();
    session.send("start them");
    await until("the turn", () => root.transcript.some((m) => m.from === "agent") && !session.busy);
    const inventory = await Deno.readTextFile(join(dir, "inventory.txt"));
    assertEquals(
      lineOf(inventory, "workers.wb"),
      "workers.wb: mcp — Tools for a small office: email, calendar and a CRM.",
    );
    assertEquals(
      lineOf(inventory, "workers.mini"),
      "workers.mini: mcp",
      "no instructions, nothing invented",
    );
    assert(
      inventory.endsWith("help(workers.<name>): one worker's surface, and where its output goes"),
    );
  } finally {
    await session.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

Deno.test("help(workers) and help(tools): a sub-agent's task, a shell's command and a module's @module comment, each on one line", async () => {
  const MODULE = [
    "/**",
    " * Reads a trace by step. Three functions, each paged to the output cap.",
    " *",
    " * @module",
    " */",
    "",
    "/** Say hi. */",
    "export function hi(): string {",
    "  return 'hi';",
    "}",
  ].join("\n");
  const { result, workdir } = await run([
    js(`await startWorker.agent("kid", ".", "SUBTASK: count the files\\nthen report the number");
        await startWorker.shell("ticker", "while true; do sleep 5; done");
        await startWorker.shell("long", "sleep 600 # " + "x".repeat(200));
        await loadTools("doc", "doc.ts");
        await loadTools("bare", "bare.ts");
        return help(workers) + "\\n----\\n" + help(tools);`),
    // A reload of a module that lost its comment shows none, and an unload takes its line away.
    js(`await Deno.writeTextFile("doc.ts", "export const hi = () => 'hi';\\n");
        await loadTools("doc", "doc.ts");
        const reloaded = help(tools).split("\\n").find((l) => l.startsWith("tools.doc:"));
        await unloadTools("doc");
        return { reloaded, unloaded: help(tools).includes("tools.doc:") };`),
    js(
      `await stopWorker("ticker"); await stopWorker("long"); await stopWorker("kid"); return "stopped";`,
    ),
    { final: "done" },
  ], {
    allowSh: true,
    maxProcesses: 8,
    // A top comment WITHOUT `@module` is not the module's: `deno doc` reads it as no module doc at all.
    files: { "doc.ts": MODULE, "bare.ts": "/** Greets. */\n\nexport const greet = () => 'hi';\n" },
    routes: { "SUBTASK": [{ final: "3 files" }] },
  });
  const seen = agentSaw(result.transcript);
  assertEquals(lineOf(seen, "workers.kid"), "workers.kid: agent — SUBTASK: count the files");
  assertEquals(
    lineOf(seen, "workers.ticker"),
    "workers.ticker: shell — while true; do sleep 5; done",
  );
  const long = lineOf(seen, "workers.long") ?? "";
  assertEquals(
    long.length,
    "workers.long: shell — ".length + 120,
    "a long command is cut to 120: " + long,
  );
  assert(long.endsWith("…"), long);
  assertEquals(lineOf(seen, "tools.doc"), "tools.doc: 1 export — Reads a trace by step.");
  assertEquals(
    lineOf(seen, "tools.bare"),
    "tools.bare: 1 export",
    "a top comment without @module, and nothing invented",
  );
  assertStringIncludes(seen, "help(tools.<name>): one module's surface");
  assertStringIncludes(seen, '"reloaded":"tools.doc: 1 export"');
  assertStringIncludes(seen, '"unloaded":false');
  await Deno.remove(workdir, { recursive: true });
});
