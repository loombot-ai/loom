// What starting a server returns IS `help(workers.<ns>)`, and that help gives EVERY tool its typed
// one-line signature (`?` on an optional argument) and its description's first clause, then the call for
// one tool's full docs. The surface is WorkBench-shaped: six tools covering a required and an optional
// argument, an enum, a union, an array and a nested object.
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

/** The one-line signature a tool must get: every argument, typed, the optional ones marked `?`. */
function typedSignature(t: (typeof TOOLS)[number]): string {
  const args = Object.entries(t.inputSchema.properties).map(([k, v]) =>
    (t.inputSchema.required.includes(k) ? k : k + "?") + ": " +
    typeOf(v)
  );
  return "wb." + t.name + "({ " + args.join(", ") + " })";
}

Deno.test("start report: what startWorker.mcp returns IS help(workers.<ns>)", async () => {
  const { report, nsHelp } = await startWb();
  assertEquals(report, nsHelp);
});

Deno.test("start report: every WorkBench-shaped tool, each its typed signature with ? on optionals, and its first clause", async () => {
  const { report } = await startWb();
  assertStringIncludes(report, "workers.wb (mcp): 6 tools");
  const missing = TOOLS.filter((t) => !report.includes(typedSignature(t))).map((t) => t.name);
  assertEquals(missing, [], "every tool's typed signature is in the report");
  // Each shape as the signature prints it: optional, a union, an enum, an array, a nested object.
  assertStringIncludes(
    report,
    "wb.email_search_emails({ query?: string, date_min?: string, page?: integer | null })",
  );
  assertStringIncludes(
    report,
    'status: "Qualified" | "Won" | "Lost" | "Lead" | "Proposal", notes?: string })',
  );
  assertStringIncludes(
    report,
    "wb.email_send_email({ recipients: array, subject: string, body?: string })",
  );
  assertStringIncludes(report, "wb.calendar_create_event({ event_name: string, when: object })");
  assertStringIncludes(report, "  Retrieves specific details of an email by its ID.");
  assertEquals(report.split("\n").at(-1), "help(workers.wb.<tool>) for one tool's full docs.");
});

Deno.test("start report: a tool whose arguments carry prose names the help that shows it, with the count", async () => {
  const { report } = await startWb();
  for (const t of TOOLS) {
    const n = Object.values(t.inputSchema.properties).filter((v) => v.description).length;
    assertStringIncludes(
      report,
      "  help(workers.wb." + t.name + ") documents its " + n + " argument" + (n === 1 ? "" : "s") +
        ".",
    );
  }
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
