// What starting a server returns IS `help(workers.<ns>)`, and that help gives EVERY tool its name and its
// description's first clause, no arguments, then the call that gives one tool's arguments. The surface is
// WorkBench-shaped: six tools covering a required and an optional argument, an enum, a union, an array and a
// nested object.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { Session } from "../loom/session.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { scratchDir } from "./fixtures/scratch.ts";
import { until } from "./poll.ts";
import { TOOLS } from "./fixtures/workbench_mcp_server.ts";

const SERVER = fromFileUrl(import.meta.resolve("./fixtures/workbench_mcp_server.ts"));

/** Start a server as `wb` in a real session: what the start returned, the namespace's help, one tool's help. */
async function startWb(
  tool = "customer_relationship_manager_add_customer",
): Promise<{ report: string; nsHelp: string; help: string }> {
  const dir = await scratchDir("start-report-");
  const args = JSON.stringify(["run", "-A", SERVER]);
  const code = "const r = await startWorker.mcp('wb', " + JSON.stringify(Deno.execPath()) + ", " +
    args + ");\nawait Deno.writeTextFile('report.txt', r);\n" +
    "await Deno.writeTextFile('ns.txt', help(workers.wb));\n" +
    "await Deno.writeTextFile('help.txt', help(workers.wb." + tool + "));\n" +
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
    const read = (f: string) => Deno.readTextFile(join(dir, f));
    return {
      report: await read("report.txt"),
      nsHelp: await read("ns.txt"),
      help: await read("help.txt"),
    };
  } finally {
    await session.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}

/** An argument's type as help prints it: an enum's values replace the type; a list of types is a union. */
const typeOf = (v: { type: string | string[]; enum?: string[] }) =>
  v.enum ? v.enum.map((e) => JSON.stringify(e)).join(" | ") : [v.type].flat().join(" | ");

Deno.test("start report: what startWorker.mcp returns IS help(workers.<ns>)", async () => {
  const { report, nsHelp } = await startWb();
  assertEquals(report, nsHelp);
});

Deno.test("start report: every WorkBench-shaped tool by its name and first clause, and none of its arguments", async () => {
  const { report } = await startWb();
  assertStringIncludes(report, "workers.wb (mcp): 6 tools");
  const line = (t: (typeof TOOLS)[number]) => "wb." + t.name + " — " + t.description.split(". ")[0];
  const missing = TOOLS.filter((t) => !report.includes(line(t))).map((t) => t.name);
  assertEquals(missing, [], "every tool's name and first clause is in the report");
  assertStringIncludes(
    report,
    "wb.email_get_email_information_by_id — Retrieves specific details of an email by its ID.\n",
  );
  const args = TOOLS.flatMap((t) => Object.keys(t.inputSchema.properties)).filter((k) =>
    report.includes(k + ":") || report.includes(k + "?:")
  );
  assertEquals(args, [], "no argument is named in the namespace's help");
  assertEquals(
    report.split("\n").at(-1),
    "help(workers.wb.<tool>) for a tool's arguments — look it up before you call it.",
  );
});

Deno.test("start report: help() of one tool is still its full docs — description and every argument", async () => {
  const { report, help } = await startWb();
  const add = TOOLS.find((t) => t.name === "customer_relationship_manager_add_customer")!;
  assert(!report.includes(add.description), "the namespace shows the first clause, not the whole");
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
