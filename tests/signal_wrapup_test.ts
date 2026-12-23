/**
 * A SIGNAL OR A CANCEL ENDS THE TURN, AND THE RUN'S RECORDS ARE WRITTEN BEFORE THE PROCESS GOES.
 *
 * loom has no time limit of its own (`flags.ts` `NO_TIME_LIMIT`): a client ends a run by `session/cancel`, SIGTERM
 * or SIGINT. Each is driven here through the real process and a scripted model whose turn is in a `repl_sh sleep 30`
 * when the ending arrives, and each must leave the close-time summary (`meta.json`, saying HOW the run ended:
 * `outcome: "cancelled"`, and the signal when there was one), the usage (`usage.jsonl`) and, where the front end
 * writes one, the ATIF trajectory:
 *
 *   - `loom acp`, SIGTERM and SIGINT: the prompt in flight is ANSWERED `cancelled` before the process exits;
 *   - `loom acp`, `session/cancel`, then end of input;
 *   - CLI task mode, SIGTERM and SIGINT (`LOOM_TRAJECTORY` for its trajectory);
 *   - CLI interactive, SIGTERM (a real pty: a terminal is what makes a run interactive).
 *
 * A SIGKILL cannot be caught; what it leaves is `acp_hardening_test.ts`'s.
 */
import { assert, assertEquals } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { walk } from "@std/fs";
import { childEnv } from "./spawned.ts";
import { type Msg, spawnAcp } from "../loom/acp/client.ts";
import { readRunText } from "../loom/run_gzip.ts";
import { until } from "./poll.ts";
import { Pty, ptySupport } from "./fixtures/tui_pty.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
// What the tests spawn, imported so `tools/test_changed.ts`'s graph connects this file to the code it drives.
import "../loom/acp/mod.ts";
import "../loom/main.ts";

const repo = fromFileUrl(import.meta.resolve("../"));

/** A turn that is mid-call for 30 s, with a usage line for the model call that started it. */
const SLEEPY = [
  { tool: "repl_sh", args: { cmd: "sleep 30" }, usage: { input: 120, output: 7, cacheRead: 0 } },
  { final: "done" },
];

/** The newest run folder under `base` (a session folder, or a whole workdir). */
async function runOf(base: string): Promise<string> {
  const runs: string[] = [];
  for await (const e of walk(base, { includeFiles: false, match: [/\/run-[^/]+$/] })) {
    runs.push(e.path);
  }
  assert(runs.length, "no run folder under " + base);
  return runs.sort().at(-1)!;
}

/** What the run's close wrote and what it would have lost without it: the summary, and the usage lines. */
async function records(base: string) {
  const run = await runOf(base);
  const meta = JSON.parse(await Deno.readTextFile(join(run, "meta.json")));
  const usage = (await readRunText(join(run, "root", "trace", "usage.jsonl"))).trim().split("\n")
    .filter(Boolean);
  return { meta, usage };
}

/** The trace holds the call, so the turn really was in flight. */
async function inFlight(base: string): Promise<boolean> {
  for await (const e of walk(base, { match: [/root\/trace\/trace\.jsonl(\.gz)?$/] })) {
    if ((await readRunText(e.path.replace(/\.gz$/, ""))).includes("sleep 30")) return true;
  }
  return false;
}

async function exited(child: Deno.ChildProcess, what: string): Promise<Deno.CommandStatus> {
  let t: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      child.status,
      new Promise<never>((_, no) =>
        t = setTimeout(() => no(new Error(what + ": no exit in 20 s")), 20_000)
      ),
    ]);
  } finally {
    clearTimeout(t);
  }
}

async function acpRig() {
  const dir = await scratchDir("signal-acp-");
  const ws = join(dir, "ws");
  const traces = join(dir, "traces");
  await Deno.mkdir(ws, { recursive: true });
  const script = join(dir, "script.json");
  await Deno.writeTextFile(script, JSON.stringify(SLEEPY));
  const acp = spawnAcp({
    cwd: ws,
    args: ["--library", join(dir, "lib")],
    env: childEnv({
      LOOM_ACP_PROVIDER: `scripted:${script}`,
      LOOM_ACP_TRACE_DIR: traces,
      HOME: dir,
    }),
  });
  return { acp, dir, traces };
}

const isSleepCall = (m: Msg) =>
  m.method === "session/update" &&
  ((m.params as Msg).update as Msg).sessionUpdate === "tool_call" &&
  ((m.params as Msg).update as Msg).title === "repl_sh";

for (const sig of ["SIGTERM", "SIGINT"] as const) {
  Deno.test(`loom acp, ${sig} mid-call: the prompt answers cancelled, and the summary, usage and trajectory are written`, async () => {
    // MUTANT: drop the cancel in LoomBackend.close - the prompt is never answered (the process dies first).
    // MUTANT: drop the signal reading in Session.#close - meta.json says "completed" for a killed turn.
    const { acp, traces } = await acpRig();
    try {
      const sid = await acp.open();
      const prompt = acp.call("session/prompt", {
        sessionId: sid,
        prompt: [{ type: "text", text: "go" }],
      });
      await acp.until(isSleepCall, "the repl_sh tool_call");
      acp.child.kill(sig);
      const answer = await prompt;
      assertEquals((answer.result as Msg)?.stopReason, "cancelled", JSON.stringify(answer));
      const status = await exited(acp.child, sig);
      assert(!status.success, "a signalled run is not a success");
      const { meta, usage } = await records(join(traces, sid));
      assertEquals([meta.outcome, meta.signal], ["cancelled", sig], JSON.stringify(meta));
      assertEquals(usage.length, 1, "the one model call's usage");
      const trajectory = JSON.parse(await Deno.readTextFile(join(traces, "loom-trajectory.json")));
      assert(
        JSON.stringify(trajectory).includes("sleep 30"),
        "the trajectory holds the call in flight",
      );
    } finally {
      await acp.close();
    }
  });
}

Deno.test("loom acp, session/cancel then end of input: the summary says cancelled, usage and trajectory written", async () => {
  // MUTANT: drop the `cancelled` override in LoomBackend.close - meta.json says "completed".
  const { acp, traces } = await acpRig();
  let sid = "";
  try {
    sid = await acp.open();
    const prompt = acp.call("session/prompt", {
      sessionId: sid,
      prompt: [{ type: "text", text: "go" }],
    });
    await acp.until(isSleepCall, "the repl_sh tool_call");
    acp.notify("session/cancel", { sessionId: sid });
    assertEquals(((await prompt).result as Msg)?.stopReason, "cancelled");
  } finally {
    assertEquals((await acp.close()).code, 0, acp.err().slice(-2000));
  }
  const { meta, usage } = await records(join(traces, sid));
  assertEquals([meta.outcome, meta.signal], ["cancelled", undefined], JSON.stringify(meta));
  assertEquals(usage.length, 1, "the one model call's usage");
  const trajectory = JSON.parse(await Deno.readTextFile(join(traces, "loom-trajectory.json")));
  assert(
    JSON.stringify(trajectory).includes("sleep 30"),
    "the trajectory holds the cancelled call",
  );
});

for (const sig of ["SIGTERM", "SIGINT"] as const) {
  Deno.test(`CLI task mode, ${sig} mid-call: the summary says cancelled by ${sig}, usage and trajectory written`, async () => {
    // MUTANT: drop the signal reading in Session.#close - meta.json says "completed".
    const dir = await scratchDir("signal-task-");
    const ws = join(dir, "ws");
    await Deno.mkdir(ws, { recursive: true });
    const script = join(dir, "script.json");
    await Deno.writeTextFile(script, JSON.stringify(SLEEPY));
    const trajectory = join(dir, "loom-trajectory.json");
    const child = new Deno.Command(Deno.execPath(), {
      args: [
        "run",
        "-A",
        join(repo, "loom/main.ts"),
        "--provider",
        `scripted:${script}`,
        "do the thing",
      ],
      cwd: ws,
      env: childEnv({ HOME: dir, LOOM_TRAJECTORY: trajectory }),
      stdin: "null",
      stdout: "null",
      stderr: "null",
    }).spawn();
    try {
      await until("the turn in its repl_sh call", () => inFlight(ws), null, 20_000);
      child.kill(sig);
      const status = await exited(child, sig);
      assertEquals(status.signal, sig, "the process dies of the signal it was sent");
      const { meta, usage } = await records(join(ws, ".loom"));
      assertEquals([meta.outcome, meta.signal], ["cancelled", sig], JSON.stringify(meta));
      assertEquals(usage.length, 1, "the one model call's usage");
      assert(
        (await Deno.readTextFile(trajectory)).includes("sleep 30"),
        "the trajectory holds the call",
      );
    } finally {
      try {
        child.kill("SIGKILL");
      } catch { /* gone */ }
      await child.status;
    }
  });
}

/** The pid of the loom process under a pty (`script` runs it): the one whose command names `marker`. */
async function loomPid(marker: string): Promise<number | undefined> {
  const out = await new Deno.Command("ps", { args: ["-A", "-o", "pid=,command="], stdout: "piped" })
    .output();
  for (const line of new TextDecoder().decode(out.stdout).split("\n")) {
    const m = line.trim().match(/^(\d+)\s+(.*)$/);
    if (m && m[2].includes(marker) && m[2].includes("main.ts") && !/^\S*script\s/.test(m[2])) {
      return Number(m[1]);
    }
  }
  return undefined;
}

const noPty = await ptySupport();
Deno.test({
  name:
    "CLI interactive, SIGTERM mid-call: the summary says cancelled by SIGTERM, and the usage is written",
  ignore: noPty !== null,
  sanitizeResources: false,
  fn: async () => {
    // MUTANT: drop the signal reading in Session.#close - meta.json says "completed".
    const dir = await scratchDir("signal-tui-");
    const script = join(dir, `script-${crypto.randomUUID()}.json`);
    await Deno.writeTextFile(script, JSON.stringify(SLEEPY));
    const pty = await Pty.open({
      cwd: dir,
      cols: 160,
      rows: 30,
      argv: [
        "deno",
        "run",
        "-A",
        "--config",
        join(repo, "deno.json"),
        join(repo, "loom", "main.ts"),
        "--provider",
        `scripted:${script}`,
      ],
      env: { TERM: "xterm-256color", NO_COLOR: "1", CI: "true", HOME: dir },
    });
    try {
      await pty.waitFor(
        () => pty.someRow((row) => row.includes("Welcome to loom")),
        60,
        "the welcome banner",
      );
      await pty.write("go\r");
      // The screen says the call is running (an interactive run persists its trace at the turn's end, not live).
      await pty.waitFor(
        () => pty.someRow((row) => row.includes("1 mid-exec")),
        20,
        "the repl_sh call running",
      );
      const pid = await loomPid(script);
      assert(pid, "no loom process found under the pty");
      Deno.kill(pid, "SIGTERM");
      await until("loom to exit", async () => (await loomPid(script)) === undefined, null, 20_000);
      const { meta, usage } = await records(join(dir, ".loom"));
      assertEquals([meta.outcome, meta.signal], ["cancelled", "SIGTERM"], JSON.stringify(meta));
      assertEquals(usage.length, 1, "the one model call's usage");
    } finally {
      await pty.close();
    }
  },
});

removeScratchAtEnd();
