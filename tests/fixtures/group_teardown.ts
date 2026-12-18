/**
 * `tests/process_group_test.ts`'s subject: ONE teardown path, run in a process of its own so its `PATH` can
 * put a `ps` in front of the real one that RECORDS every call. A teardown that walked a tree would leave a
 * line in that log; one that killed by process group leaves none.
 *
 * In a CHILD because `PATH` is process state: changing it in the test process would change it for every
 * isolate of a `--parallel` run.
 *
 *     deno run -A tests/fixtures/group_teardown.ts <mode> <dir> <secs>
 *
 * `mode` is the path: `repl_stop` (`Repl.close()` with no scan), `stop_worker` (`ShellWorker.stop()`, what
 * `stopWorker` calls), `mcp_close` (`McpConnection.close()`), `quit` (`Rollout.close()` over an agent with a
 * repl and a shell worker under it — the cascade a quit runs), and `control` (a plain `descendants()` walk,
 * the positive control that the recording `ps` is reached at all). Each path starts, under the thing it tears down,
 * a backgrounded `sleep <secs>` and a listening server, writes their pids to `<dir>/*.pid`, and prints ONE
 * line of JSON when the teardown has returned: `{ pids, before, after, ms }` — whether each pid was alive
 * just before, and just after (a 2 s grace for the reaping).
 */
import { join } from "@std/path";
import { Repl } from "../../loom/repl/repl.ts";
import { ShellWorker } from "../../loom/worker/shell.ts";
import { AgentWorker } from "../../loom/worker/agent.ts";
import { DEFAULT_MAX_CONTEXT, Rollout } from "../../loom/worker/rollout.ts";
import { mountMcpServer } from "../../loom/mcp.ts";
import { descendants, ProcScan } from "../../loom/proctree.ts";
import type { Provider } from "../../loom/providers/types.ts";
import { TEST_LIMITS } from "../rollout_fixtures.ts";

const [mode, dir, secsArg] = Deno.args;
const secs = Number(secsArg);
const MCP_SERVER = new URL("./mini_mcp_server.ts", import.meta.url).pathname;

/** A server that listens, and writes its own pid: started BELOW the thing under test, never by us. */
const serverJs = (pidFile: string) =>
  "Deno.writeTextFileSync(" + JSON.stringify(pidFile) + ", String(Deno.pid)); " +
  'Deno.serve({ port: 0, onListen() {} }, () => new Response("x"));';

/** The shell line every path runs below itself: a backgrounded sleep and a server, each recording its pid. */
function children(tag: string): string {
  const sleepPid = join(dir, tag + "-sleep.pid");
  const serverPid = join(dir, tag + "-server.pid");
  return "sleep " + secs + " >/dev/null 2>&1 & echo $! > " + sleepPid + "; " +
    "'" + Deno.execPath() + "' eval '" + serverJs(serverPid) + "' >/dev/null 2>&1 & ";
}

function alive(pid: number): boolean {
  try {
    Deno.kill(pid, 0);
    return true;
  } catch (e) {
    return e instanceof Deno.errors.PermissionDenied;
  }
}

/** Every `*.pid` the children wrote, once all `want` of them are there and alive (10 s bound). */
async function pids(want: number): Promise<Record<string, number>> {
  const until = Date.now() + 10_000;
  for (;;) {
    const found: Record<string, number> = {};
    for await (const e of Deno.readDir(dir)) {
      if (!e.name.endsWith(".pid")) continue;
      const n = Number((await Deno.readTextFile(join(dir, e.name)).catch(() => "")).trim());
      if (n > 0 && alive(n)) found[e.name] = n;
    }
    if (Object.keys(found).length >= want || Date.now() > until) return found;
    await new Promise((r) => setTimeout(r, 50));
  }
}

const provider = {
  name: "stub",
  attachmentLimits: TEST_LIMITS,
  generate: () => {
    throw new Error("no provider calls in a teardown fixture");
  },
} as unknown as Provider;

function newRepl(name: string): Repl {
  return new Repl({
    name,
    workdir: dir,
    logDir: dir,
    bridgeUrl: "http://127.0.0.1:1",
    token: "t",
    workerId: "w-1",
    attachmentLimits: TEST_LIMITS,
    onOutput: () => {},
    onPromotedMs: () => {},
  });
}

/** Repl code that starts the children UNAWAITED, through `sh()` — the shape that leaked before the walk. */
const replCode = (tag: string) => "await sh(" + JSON.stringify(children(tag)) + "); return 'up';";

function shell(id: string, tag: string, parent?: AgentWorker): ShellWorker {
  return new ShellWorker({
    id,
    name: tag,
    workdir: dir,
    token: "t",
    logDir: join(dir, "log-" + tag),
    parent,
    cmd: children(tag) + "wait",
  });
}

let teardown: () => Promise<void>;
let want = 2;
if (mode === "repl_stop") {
  const repl = newRepl("default");
  const out = await repl.run(replCode("repl"), "e1", { waitMs: 15_000, wake: () => false });
  if (!out.finished) throw new Error("the repl exec did not finish: " + JSON.stringify(out));
  teardown = () => repl.close();
} else if (mode === "stop_worker") {
  await Deno.mkdir(join(dir, "log-shell"), { recursive: true });
  const w = shell("w-1", "shell");
  w.start();
  teardown = () => w.stop();
} else if (mode === "mcp_close") {
  const wrapper = join(dir, "wrapper.sh");
  await Deno.writeTextFile(
    wrapper,
    "#!/bin/sh\n" + children("mcp") + "\nexec '" + Deno.execPath() + "' run -A " + MCP_SERVER +
      "\n",
  );
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "probe",
    workdir: dir,
    provider,
  });
  const conn = await mountMcpServer(rollout.bridge, "wrapped", { command: "sh", args: [wrapper] });
  teardown = async () => {
    await conn.close();
    await rollout.close();
  };
} else if (mode === "quit") {
  want = 4;
  await Deno.mkdir(join(dir, "log-root"), { recursive: true });
  await Deno.mkdir(join(dir, "log-shell"), { recursive: true });
  const root = new AgentWorker({
    id: "w-1",
    name: "root",
    workdir: dir,
    token: "t",
    logDir: join(dir, "log-root"),
    task: "",
    provider,
    maxContext: DEFAULT_MAX_CONTEXT,
    bridgeUrl: "http://127.0.0.1:1",
    procBudget: 4,
  });
  // The agent's own repl_run, reached past `private` as `tests/shutdown_cascade_test.ts` does: the point is
  // `AgentWorker.dispose()` closing a repl it owns, which no public door reaches.
  const priv = root as unknown as {
    repl_run(a: { code: string }, reply: (x: unknown) => void, id: string): Promise<void>;
  };
  const replies: unknown[] = [];
  await priv.repl_run({ code: replCode("repl") }, (x) => replies.push(x), "call-1");
  if (root.replCount !== 1) throw new Error("no repl: " + JSON.stringify(replies));
  const w = shell("w-2", "shell", root);
  w.start();
  const rollout = new Rollout({
    task: "",
    workdir: dir,
    logDir: join(dir, "logs"),
    provider,
    maxContext: DEFAULT_MAX_CONTEXT,
    mode: "interactive",
  });
  for (const x of [root, w]) rollout.workers.set(x.id, x);
  const scan = new ProcScan();
  teardown = async () => {
    await rollout.close(scan);
    if (scan.scans !== 0) throw new Error("the quit took " + scan.scans + " ps snapshot(s)");
  };
} else if (mode === "control") {
  // THE POSITIVE CONTROL: a walk, so the test can prove the recording `ps` is the one a walk reaches.
  want = 0;
  teardown = async () => {
    await descendants(Deno.pid);
  };
} else {
  throw new Error("unknown mode " + mode);
}

const found = await pids(want);
const before = Object.fromEntries(Object.entries(found).map(([k, p]) => [k, alive(p)]));
const t0 = performance.now();
await teardown();
const ms = Math.round(performance.now() - t0);
const until = Date.now() + 2000;
while (Object.values(found).some(alive) && Date.now() < until) {
  await new Promise((r) => setTimeout(r, 20));
}
const after = Object.fromEntries(Object.entries(found).map(([k, p]) => [k, alive(p)]));
console.log(JSON.stringify({ pids: found, before, after, ms }));
Deno.exit(0);
