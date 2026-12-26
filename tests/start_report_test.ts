// A capped start report gives EVERY tool its typed signature before any tool gets longer docs
// (`startReport` in loom/repl/js_repl.ts). The surface is WorkBench-shaped — 27 tools with real argument
// names and docstring-length descriptions — because that is where filling the cap with full docs in order
// left 24 of 27 tools as bare names, and the model guessed their arguments.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { Session } from "../loom/session.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { scratchDir } from "./fixtures/scratch.ts";
import { until } from "./poll.ts";
import { TOOLS } from "./fixtures/workbench_mcp_server.ts";

const SERVER = fromFileUrl(import.meta.resolve("./fixtures/workbench_mcp_server.ts"));

/** Start the server as `wb` in a real session, and read back its start report and one tool's help. */
async function startWb(argv: string[]): Promise<{ report: string; help: string }> {
  const dir = await scratchDir("start-report-");
  const args = JSON.stringify(["run", "-A", SERVER, ...argv]);
  const code = "const r = await startWorker.mcp('wb', " + JSON.stringify(Deno.execPath()) + ", " +
    args + ");\nawait Deno.writeTextFile('report.txt', r);\n" +
    "await Deno.writeTextFile('help.txt', help(workers.wb.customer_relationship_manager_add_customer));\n" +
    "await stopWorker('wb');\nreturn 'ok';";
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
    session.send("start it");
    await until("the turn", () => root.transcript.some((m) => m.from === "agent") && !session.busy);
    return {
      report: await Deno.readTextFile(join(dir, "report.txt")),
      help: await Deno.readTextFile(join(dir, "help.txt")),
    };
  } finally {
    await session.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}

/** An argument's type as help prints it: an enum's values replace the type. */
const typeOf = (v: { type: string; enum?: string[] }) =>
  v.enum ? v.enum.map((e) => JSON.stringify(e)).join(" | ") : v.type;

/** The one-line signature a tool must get: every argument, typed, the optional ones marked `?`. */
function typedSignature(t: (typeof TOOLS)[number]): string {
  const args = Object.entries(t.inputSchema.properties).map(([k, v]) =>
    (t.inputSchema.required.includes(k) ? k : k + "?") + ": " +
    typeOf(v)
  );
  return "wb." + t.name + "({ " + args.join(", ") + " })";
}

function assertEveryTool(report: string): void {
  assert(report.length <= 4000, "the whole report stays within the cap, got " + report.length);
  assertStringIncludes(report, "workers.wb: 27 tools");
  const missing = TOOLS.filter((t) => !report.includes(typedSignature(t))).map((t) => t.name);
  assertEquals(missing, [], "every tool's typed signature is in the report");
  assertStringIncludes(report, "help(workers.wb.<tool>) for one tool's full docs");
}

Deno.test("start report: all 27 WorkBench-shaped tools get a typed signature within the cap", async () => {
  const { report } = await startWb([]);
  assertEveryTool(report);
  // The room left after the signatures goes to the descriptions' first clauses.
  assertStringIncludes(report, "Retrieves specific details of an email by its ID.");
});

Deno.test("start report: one tool with a huge description does not push the others out", async () => {
  const { report } = await startWb(["huge"]);
  assertEveryTool(report);
  assert(!report.includes("Very long notes."), "the huge description is not what fills the cap");
});

Deno.test("help() of a tool a capped report shortened shows its full schema", async () => {
  const { report, help } = await startWb([]);
  const add = TOOLS.find((t) => t.name === "customer_relationship_manager_add_customer")!;
  assert(!report.includes(add.description), "the report shortened this tool");
  assertStringIncludes(help, "wb.customer_relationship_manager_add_customer({ customer_name, ");
  assertStringIncludes(help, add.description, "its whole description");
  for (const [k, v] of Object.entries(add.inputSchema.properties)) {
    assertStringIncludes(
      help,
      "  " + k + ": " + typeOf(v) + " — " + v.description,
      "argument " + k,
    );
  }
});
