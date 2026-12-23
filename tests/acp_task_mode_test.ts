/**
 * TASK MODE AS A CLIENT OF THE ACP BACKEND'S SESSION WATCH (`loom/acp/live.ts`): `loom "<task>"` runs the same
 * watched Session `loom acp` does, and only the transport (stdout + exit code) and the ending's mapping differ.
 *
 *   - the task contract is unchanged: the final text on stdout, exit 0, nothing extra in the run folder;
 *   - LOOM_TRAJECTORY=<path> writes the same `loom-trajectory.json` `loom acp` writes, with the calls;
 *   - a provider error that outlived its retries is exit 1 (`RolloutResult.exitCode`), as before.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { childEnv } from "./spawned.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
// What the test spawns, imported so `tools/test_changed.ts`'s graph connects this file to the code it drives.
import "../loom/acp/live.ts";

const root = fromFileUrl(import.meta.resolve("../"));

async function task(script: unknown[], env: Record<string, string> = {}) {
  const dir = await scratchDir("acp-task-");
  const ws = join(dir, "ws");
  await Deno.mkdir(ws, { recursive: true });
  const scriptPath = join(dir, "script.json");
  await Deno.writeTextFile(scriptPath, JSON.stringify(script));
  const out = await new Deno.Command(Deno.execPath(), {
    args: [
      "run",
      "-A",
      join(root, "loom/main.ts"),
      "--provider",
      `scripted:${scriptPath}`,
      "do the thing",
    ],
    cwd: ws,
    env: childEnv({ HOME: dir, ...env }),
    stdout: "piped",
    stderr: "piped",
  }).output();
  const files: string[] = [];
  const walk = async (d: string, rel: string) => {
    for await (const e of Deno.readDir(d)) {
      if (e.isDirectory) await walk(join(d, e.name), `${rel}${e.name}/`);
      else files.push(`${rel}${e.name}`);
    }
  };
  await walk(ws, "");
  return {
    dir,
    code: out.code,
    stdout: new TextDecoder().decode(out.stdout),
    stderr: new TextDecoder().decode(out.stderr),
    files,
  };
}

const OK = [
  { tool: "repl_run", args: { code: "return 2 + 3;" } },
  { tool: "repl_sh", args: { cmd: "echo hi" } },
  { final: "the answer is 5" },
];

Deno.test("task mode: the contract is unchanged, and no trajectory is written unless asked for", async () => {
  const r = await task(OK);
  assertEquals(r.code, 0, r.stderr);
  assertEquals(r.stdout, "the answer is 5\n");
  assert(!r.files.some((f) => f.endsWith("loom-trajectory.json")), r.files.join("\n"));
  assert(!r.files.some((f) => f.endsWith("acp-mcp-calls.jsonl")), r.files.join("\n"));
  assert(
    r.files.some((f) => /run-[^/]+\/root\/trace\/trace\.jsonl(\.gz)?$/.test(f)),
    r.files.join("\n"),
  );
});

Deno.test("task mode: LOOM_TRAJECTORY writes the loom acp trajectory, with every call", async () => {
  const dir = await scratchDir("acp-task-out-");
  const out = join(dir, "loom-trajectory.json");
  const r = await task(OK, { LOOM_TRAJECTORY: out });
  assertEquals(r.code, 0, r.stderr);
  assertEquals(r.stdout, "the answer is 5\n");
  const t = JSON.parse(await Deno.readTextFile(out));
  assertEquals(t.schema_version.startsWith("ATIF"), true);
  const calls = t.steps.flatMap((s: Record<string, unknown>) =>
    ((s.tool_calls as Record<string, unknown>[] | undefined) ?? []).map((c) => c.function_name)
  );
  // The first is the OPENING's read of the task entry: task mode always has a time limit, so it is a task.
  assertEquals(calls, ["repl_run", "repl_run", "repl_sh"]);
  assertStringIncludes(JSON.stringify(t.steps.at(-1)), "the answer is 5");
});

Deno.test("task mode: a provider error that outlived its retries is still exit 1", async () => {
  const r = await task([{ tool: "repl_run", args: { code: "return 1;" } }, {
    throws: "upstream 503",
  }]);
  assertEquals(r.code, 1, r.stderr);
  assertStringIncludes(r.stdout, "[loom] provider error: upstream 503");
});

Deno.test("task mode: a trace that cannot be written at close is still exit 1 (a harness fault), as in v0.3.18", async () => {
  // The task makes its own run folder read-only, so the traces written at close fail.
  const r = await task([
    { tool: "repl_sh", args: { cmd: 'chmod a-w "$(dirname "$TMPDIR")"' } },
    { final: "done" },
  ]);
  // put the write bit back, or the scratch cleanup cannot remove it
  await new Deno.Command("chmod", { args: ["-R", "u+w", r.dir] }).output();
  assertEquals(r.code, 1, r.stderr);
  assertEquals(r.stdout, "done\n");
  assertStringIncludes(r.stderr, "harness fault");
});

removeScratchAtEnd();
