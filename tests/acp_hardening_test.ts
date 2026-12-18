/**
 * `loom acp` UNDER A CLIENT'S DEADLINE, AND WITH A LIBRARY FROM THE ENVIRONMENT.
 *
 * Harbor sends no `session/cancel` and no signal on its agent timeout — the container is torn down — so
 * loom has to end itself first, and whatever kills it must still find the trace on disk. Pinned here, each
 * against the real CLI and a scripted provider whose second step is a `repl_sh sleep 30`:
 *
 *   - LOOM_ACP_TTL_SEC ends the turn (the prompt answers, `_meta.loom.timedOut`) and closes the session:
 *     the conversation, the trace with the in-flight call, and `loom-trajectory.json` are written;
 *   - SIGTERM mid-call: the process exits and leaves the same three;
 *   - SIGKILL mid-call: nothing can run, and the trace and the trajectory are on disk anyway (live writes);
 *   - LOOM_EXTRA_LIBRARY lists a skill folder in the system library; LOOM_SYSTEM_LIBRARY replaces it;
 *   - a provider error that outlived its retries ends the prompt as a JSON-RPC ERROR (ACP has no "error" stop
 *     reason), its notice in the error's `_meta.loom.notices` — never a quiet `end_turn`; the next prompt works.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { childEnv } from "./spawned.ts";
import { readRunText } from "../loom/run_gzip.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
import { FOLDER_ENTRY_FILES } from "../loom/library.ts";
// What the test spawns, imported so `tools/test_changed.ts`'s graph connects this file to the code it drives.
import "../loom/acp/mod.ts";

/** Another ecosystem's skill file, the last name a folder is read through (assembled in `../loom/library.ts`). */
const FOREIGN_SKILL_FILE = FOLDER_ENTRY_FILES[FOLDER_ENTRY_FILES.length - 1];

const root = fromFileUrl(import.meta.resolve("../"));
type Msg = Record<string, unknown>;

async function rig(env: Record<string, string>, script: unknown[]) {
  const dir = await scratchDir("acp-hard-");
  const ws = join(dir, "ws");
  const traces = join(dir, "logs");
  await Deno.mkdir(ws, { recursive: true });
  const scriptPath = join(dir, "script.json");
  await Deno.writeTextFile(scriptPath, JSON.stringify(script));
  const child = new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", join(root, "loom/main.ts"), "acp", "--library", join(dir, "lib")],
    cwd: ws,
    env: childEnv({
      LOOM_ACP_PROVIDER: `scripted:${scriptPath}`,
      LOOM_ACP_TRACE_DIR: traces,
      HOME: dir,
      ...env,
    }),
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const w = child.stdin.getWriter();
  const enc = new TextEncoder();
  const got: Msg[] = [];
  const answered = new Map<number, (m: Msg) => void>();
  const waiters: { pred: (m: Msg) => boolean; res: (m: Msg) => void }[] = [];
  const err: string[] = [];
  const errPump = (async () => {
    for await (const c of child.stderr.pipeThrough(new TextDecoderStream())) err.push(c);
  })();
  const reader = (async () => {
    let buf = "";
    for await (const chunk of child.stdout.pipeThrough(new TextDecoderStream())) {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const m = JSON.parse(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
        got.push(m);
        if (typeof m.id === "number") answered.get(m.id)?.(m);
        for (const x of [...waiters]) {
          if (x.pred(m)) {
            waiters.splice(waiters.indexOf(x), 1);
            x.res(m);
          }
        }
      }
    }
  })();
  const bounded = <T>(p: Promise<T>, what: string, ms = 60_000) =>
    Promise.race([
      p,
      new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`${what}: none in ${ms}ms`)), ms)),
    ]);
  const call = (id: number, method: string, params: unknown) => {
    const p = new Promise<Msg>((r) => answered.set(id, r));
    void w.write(enc.encode(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"));
    return bounded(p, method);
  };
  const notify = (method: string, params: unknown) =>
    void w.write(enc.encode(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n"));
  const until = (pred: (m: Msg) => boolean, what: string) =>
    bounded(new Promise<Msg>((res) => waiters.push({ pred, res })), what);
  const open = async () => {
    await call(1, "initialize", { protocolVersion: 1, clientCapabilities: {} });
    const s = await call(2, "session/new", { cwd: ws, mcpServers: [] });
    return (s.result as Msg).sessionId as string;
  };
  const finish = async () => {
    await w.close().catch(() => {});
    const status = await child.status;
    await reader.catch(() => {});
    await errPump.catch(() => {});
    return status;
  };
  return { dir, ws, traces, child, got, call, notify, until, open, finish, err };
}

const SLEEPY = [
  { tool: "repl_run", args: { code: "return 'first';" } },
  { tool: "repl_sh", args: { cmd: "sleep 30" } },
  { final: "done" },
];

const isCall = (title: string) => (m: Msg) =>
  m.method === "session/update" &&
  ((m.params as Msg).update as Msg).sessionUpdate === "tool_call" &&
  ((m.params as Msg).update as Msg).title === title;

const isSleepCall = (m: Msg) =>
  m.method === "session/update" &&
  ((m.params as Msg).update as Msg).sessionUpdate === "tool_call" &&
  ((m.params as Msg).update as Msg).title === "repl_sh";

async function traceOf(traces: string, sid: string): Promise<string> {
  const base = join(traces, sid);
  for await (const e of Deno.readDir(base)) {
    if (e.isDirectory && e.name.startsWith("run-")) {
      // Either stored form: a finished run keeps its trace gzipped (`loom/run_gzip.ts`).
      return await readRunText(join(base, e.name, "root", "trace", "trace.jsonl"));
    }
  }
  return "";
}

async function trajectoryCalls(traces: string): Promise<string[]> {
  const t = JSON.parse(await Deno.readTextFile(join(traces, "loom-trajectory.json")));
  return t.steps.flatMap((s: Msg) =>
    ((s.tool_calls as Msg[] | undefined) ?? []).map((c) => String(c.function_name))
  );
}

Deno.test("LOOM_ACP_TTL_SEC ends the turn before the client's deadline, and the session's records are written", async () => {
  const r = await rig({ LOOM_ACP_TTL_SEC: "4" }, SLEEPY);
  try {
    const sid = await r.open();
    const t0 = Date.now();
    const res = await r.call(3, "session/prompt", {
      sessionId: sid,
      prompt: [{ type: "text", text: "go" }],
    });
    const took = Date.now() - t0;
    assert(
      took < 20_000,
      `the TTL is what ended this, so it is near 4s, not the 30s sleep: ${took}ms`,
    );
    const loomMeta = ((res.result as Msg)._meta as Msg).loom as Msg;
    assertEquals(loomMeta.timedOut, true);
    const thoughts = r.got.filter((m) =>
      ((m.params as Msg | undefined)?.update as Msg | undefined)?.sessionUpdate ===
        "agent_thought_chunk"
    );
    assertStringIncludes(JSON.stringify(thoughts), "LOOM_ACP_TTL_SEC");
    // closed: the conversation file holds the in-flight call, and so do the trace and the trajectory
    assertStringIncludes(
      await Deno.readTextFile(join(r.traces, sid, "conversation.jsonl")),
      "sleep 30",
    );
    assertStringIncludes(await traceOf(r.traces, sid), "sleep 30");
    assertEquals((await trajectoryCalls(r.traces)).includes("repl_sh"), true);
    // a second prompt on a closed session is refused, not hung
    const again = await r.call(4, "session/prompt", {
      sessionId: sid,
      prompt: [{ type: "text", text: "more" }],
    });
    assert(again.error, "a prompt after the TTL is an error");
  } finally {
    const status = await r.finish();
    assertEquals(status.code, 0, r.err.join("").slice(-2000));
  }
});

Deno.test("SIGTERM mid-call: loom acp exits and leaves the trace, the in-flight call and loom-trajectory.json", async () => {
  const r = await rig({}, SLEEPY);
  try {
    const sid = await r.open();
    void r.call(3, "session/prompt", { sessionId: sid, prompt: [{ type: "text", text: "go" }] })
      .catch(() => {});
    await r.until(isSleepCall, "the repl_sh tool_call");
    r.child.kill("SIGTERM");
    const status = await Promise.race([
      r.child.status,
      new Promise<Deno.CommandStatus>((_, rej) =>
        setTimeout(() => rej(new Error("no exit 20s after SIGTERM")), 20_000)
      ),
    ]);
    assert(!status.success, "a signalled run is not a success");
    assertStringIncludes(await traceOf(r.traces, sid), "sleep 30");
    assertEquals((await trajectoryCalls(r.traces)).includes("repl_sh"), true);
    // close ran: the run folder has its meta.json
    const runs = [...Deno.readDirSync(join(r.traces, sid))].filter((e) =>
      e.name.startsWith("run-")
    );
    Deno.statSync(join(r.traces, sid, runs[0].name, "meta.json"));
  } finally {
    await r.finish();
  }
});

Deno.test("SIGKILL mid-call: nothing runs, and the trace and the trajectory already hold the in-flight call", async () => {
  const r = await rig({}, SLEEPY);
  try {
    const sid = await r.open();
    void r.call(3, "session/prompt", { sessionId: sid, prompt: [{ type: "text", text: "go" }] })
      .catch(() => {});
    await r.until(isSleepCall, "the repl_sh tool_call");
    await new Promise((res) => setTimeout(res, 1_000));
    r.child.kill("SIGKILL");
    await r.child.status;
    assertStringIncludes(await traceOf(r.traces, sid), "sleep 30");
    assertEquals((await trajectoryCalls(r.traces)).includes("repl_sh"), true);
  } finally {
    await r.finish();
  }
});

Deno.test("LOOM_EXTRA_LIBRARY lists a skill folder in the system library; LOOM_SYSTEM_LIBRARY replaces the root", async () => {
  const lib = await scratchDir("acp-lib-");
  await Deno.mkdir(join(lib, "skills", "fiscal-calendar"), { recursive: true });
  await Deno.writeTextFile(
    join(lib, "skills", "fiscal-calendar", FOREIGN_SKILL_FILE),
    "---\nname: fiscal-calendar\ndescription: Read when a date must be converted to the ACME fiscal quarter\n---\n# body\n",
  );
  await Deno.mkdir(join(lib, "candidate", "only-entry"), { recursive: true });
  await Deno.writeTextFile(
    join(lib, "candidate", "README.md"),
    "# CANDIDATE-ROOT-MARKER\nThe candidate library.\n",
  );
  await Deno.writeTextFile(
    join(lib, "candidate", "only-entry", "README.md"),
    "---\nname: only-entry\ndescription: Read when testing a candidate library root\nas_of: 2026-12-17\n---\nx\n",
  );
  const promptOf = async (env: Record<string, string>) => {
    const r = await rig(env, [{ final: "ok" }]);
    let sid = "";
    try {
      sid = await r.open();
      await r.call(3, "session/prompt", { sessionId: sid, prompt: [{ type: "text", text: "hi" }] });
    } finally {
      await r.finish(); // the prompt files are written when the session closes
    }
    const run =
      [...Deno.readDirSync(join(r.traces, sid))].find((e) => e.name.startsWith("run-"))!.name;
    const pdir = join(r.traces, sid, run, "prompt");
    const f = [...Deno.readDirSync(pdir)].find((e) => e.name.startsWith("system-"))!.name;
    return await Deno.readTextFile(join(pdir, f));
  };
  const withSkill = await promptOf({ LOOM_EXTRA_LIBRARY: join(lib, "skills") });
  assertStringIncludes(withSkill, "fiscal-calendar");
  assertStringIncludes(withSkill, "ACME fiscal quarter");
  assertStringIncludes(withSkill, "reading-a-pdf", "loom's own entries are still listed beside it");
  const candidate = await promptOf({ LOOM_SYSTEM_LIBRARY: join(lib, "candidate") });
  assertStringIncludes(candidate, "CANDIDATE-ROOT-MARKER");
  assertStringIncludes(candidate, "only-entry");
  assert(
    !candidate.includes("reading-a-pdf"),
    "a replaced system root lists only the candidate's entries",
  );
});

Deno.test("a provider error that outlives its retries is the prompt's JSON-RPC error, not end_turn; the session goes on", async () => {
  const r = await rig({}, [
    { tool: "repl_run", args: { code: "return 'first';" } },
    { throws: "upstream 503: the model is overloaded" },
    { final: "recovered" },
  ]);
  try {
    const sid = await r.open();
    const res = await r.call(3, "session/prompt", {
      sessionId: sid,
      prompt: [{ type: "text", text: "go" }],
    });
    assertEquals(res.result, undefined, JSON.stringify(res));
    const error = res.error as Msg;
    assertEquals(error.code, -32001);
    assertStringIncludes(String(error.message), "[loom] provider error: upstream 503");
    const loom = ((error.data as Msg)._meta as Msg).loom as Msg;
    assertEquals(loom.outcome, "provider_error");
    assert(
      (loom.notices as string[]).some((n) => n.includes("upstream 503")),
      JSON.stringify(loom),
    );
    // An interactive session is not lost to it: the next prompt retries and answers.
    const again = await r.call(4, "session/prompt", {
      sessionId: sid,
      prompt: [{ type: "text", text: "continue" }],
    });
    assertEquals((again.result as Msg).stopReason, "end_turn", JSON.stringify(again));
  } finally {
    r.child.kill("SIGTERM");
    await r.finish();
  }
});

Deno.test("session/cancel during a running repl call stops that turn: the next prompt gets its own reply", async () => {
  const r = await rig({}, [
    { tool: "repl_sh", args: { cmd: "sleep 6" } },
    { final: "first-final" },
    { final: "second-final" },
    { final: "third-final" },
  ]);
  try {
    const sid = await r.open();
    const one = r.call(3, "session/prompt", {
      sessionId: sid,
      prompt: [{ type: "text", text: "one" }],
    });
    await r.until(isCall("repl_sh"), "the sleep call");
    const t0 = Date.now();
    r.notify("session/cancel", { sessionId: sid });
    const res1 = await one;
    assertEquals((res1.result as Msg).stopReason, "cancelled", JSON.stringify(res1));
    assert(
      Date.now() - t0 < 4_000,
      `the cancel stopped the sleep rather than waiting it out: ${Date.now() - t0}ms`,
    );
    const from = r.got.length;
    const two = await r.call(4, "session/prompt", {
      sessionId: sid,
      prompt: [{ type: "text", text: "two" }],
    });
    assertEquals((two.result as Msg).stopReason, "end_turn", JSON.stringify(two));
    const window = r.got.slice(from);
    const said = window.filter((m) => m.method === "session/update")
      .map((m) => (m.params as Msg).update as Msg)
      .filter((u) => u.sessionUpdate === "agent_message_chunk")
      .map((u) => String((u.content as Msg).text));
    assertEquals(said, ["second-final"], JSON.stringify(window));
    const stale = window.filter((m) =>
      m.method === "session/update" &&
      ((m.params as Msg).update as Msg).sessionUpdate === "tool_call_update"
    );
    assertEquals(stale, [], "the cancelled turn's call result must not land in prompt two");
  } finally {
    r.child.kill("SIGTERM");
    await r.finish();
  }
});

Deno.test("two sessions write two trajectories: the first at the top (where Harbor reads it), the next in its own folder", async () => {
  const r = await rig({}, [{ tool: "repl_run", args: { code: "return 'x';" } }, { final: "ok" }]);
  try {
    const a = await r.open();
    const sb = await r.call(5, "session/new", { cwd: r.ws, mcpServers: [] });
    const b = (sb.result as Msg).sessionId as string;
    const ra = await r.call(6, "session/prompt", {
      sessionId: a,
      prompt: [{ type: "text", text: "from A" }],
    });
    const rb = await r.call(7, "session/prompt", {
      sessionId: b,
      prompt: [{ type: "text", text: "from B" }],
    });
    const pathOf = (res: Msg) =>
      (((res.result as Msg)._meta as Msg).loom as Msg).trajectory as string;
    assertEquals(pathOf(ra), join(r.traces, "loom-trajectory.json"));
    assertEquals(pathOf(rb), join(r.traces, b, "loom-trajectory.json"));
    await r.finish();
    const ta = JSON.parse(await Deno.readTextFile(pathOf(ra)));
    const tb = JSON.parse(await Deno.readTextFile(pathOf(rb)));
    assertEquals([ta.session_id, tb.session_id], [a, b]);
    assertStringIncludes(JSON.stringify(ta), "from A");
    assert(!JSON.stringify(ta).includes("from B"), "A's trajectory holds only A");
    assertStringIncludes(JSON.stringify(tb), "from B");
  } finally {
    try {
      r.child.kill("SIGTERM");
    } catch { /* already ended at end of input */ }
    await r.finish().catch(() => {});
  }
});

Deno.test("the LOOM_EXTRA_LIBRARY composed copy is removed at end of input and on SIGTERM", async () => {
  const lib = await scratchDir("acp-lib-gone-");
  await Deno.mkdir(join(lib, "skills", "one"), { recursive: true });
  await Deno.writeTextFile(
    join(lib, "skills", "one", "README.md"),
    "---\nname: one\ndescription: Read when testing\nas_of: 2026-12-18\n---\nx\n",
  );
  const copies = (dir: string) =>
    [...Deno.readDirSync(dir)].filter((e) => e.name.startsWith("loom-acp-library-")).map((e) =>
      e.name
    );
  for (const end of ["eof", "SIGTERM"] as const) {
    const tmp = await scratchDir("acp-tmp-");
    const r = await rig({ LOOM_EXTRA_LIBRARY: join(lib, "skills"), TMPDIR: tmp }, [{
      final: "ok",
    }]);
    try {
      const sid = await r.open();
      await r.call(3, "session/prompt", { sessionId: sid, prompt: [{ type: "text", text: "hi" }] });
      assertEquals(copies(tmp).length, 1, "the composed library is there while the agent runs");
      if (end === "SIGTERM") r.child.kill("SIGTERM");
    } finally {
      await r.finish();
    }
    assertEquals(copies(tmp), [], `the composed library is removed (${end})`);
  }
});

Deno.test("a signal ends loom acp with the shell's status for it: SIGHUP 129, SIGTERM 143", async () => {
  for (const [sig, code] of [["SIGHUP", 129], ["SIGTERM", 143]] as const) {
    const r = await rig({}, [{ final: "ok" }]);
    try {
      await r.open();
      r.child.kill(sig);
      const status = await r.child.status;
      assertEquals(status.code, code, sig);
    } finally {
      await r.finish();
    }
  }
});

removeScratchAtEnd();
