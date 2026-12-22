// The MCP client end to end against a real stdio server (tests/fixtures), through
// the worker bridge and out into agent code as workers.<server>.<tool>.
import { assert, assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { FakeTime } from "@std/testing/time";
import {
  CALL_IDLE_MS,
  CALL_TOTAL_MS,
  HANDSHAKE_MS,
  McpConnection,
  mountMcpServer,
} from "../loom/mcp.ts";
import { type ToolBridge, UNOWNED } from "../loom/worker/bridge.ts";
import { DEFAULT_MAX_CONTEXT, Rollout } from "../loom/worker/rollout.ts";
import { Session } from "../loom/session.ts";
import { ScriptedProvider } from "../loom/providers/scripted.ts";
import { TurnDeadlineError } from "../loom/providers/retry.ts";
import { ttlFloor } from "./rollout_fixtures.ts";
import { describeProcs, pidAlive, processesMatching, unusedSleepSeconds } from "./spawned.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const SERVER = fromFileUrl(new URL("./fixtures/mini_mcp_server.ts", import.meta.url));

// FAKE-CLOCK HELPERS. A test below that runs a SHIPPED bound (`HANDSHAKE_MS`, `CALL_IDLE_MS`, `CALL_TOTAL_MS`)
// freezes the clock with `FakeTime` and moves it itself. What it waits for in REAL time is an event from
// another process — a line a fixture wrote, a child that exists — so it keeps the real timer for that.
const realSetTimeout = setTimeout;
const realClearTimeout = clearTimeout;
const realSleep = (ms: number) => new Promise<void>((r) => realSetTimeout(r, ms));

/** A call under way, its outcome readable without awaiting it. */
function track<T>(p: Promise<T>) {
  const s: { done: boolean; value?: T; err?: Error } = { done: false };
  p.then(
    (v) => Object.assign(s, { done: true, value: v }),
    (e) => Object.assign(s, { done: true, err: e instanceof Error ? e : new Error(String(e)) }),
  );
  return s;
}

/** Advance the frozen clock a step at a time, letting real I/O land between steps, until `s` settles: for a
 * path whose own timers run on the fake clock too (a failed mount's close ladder, `CLOSE_STEP_MS` a rung).
 * The real-time budget is a hang backstop, not a bound the product is held to. */
async function drive(time: FakeTime, s: { done: boolean }, stepMs = 500, budgetMs = 30_000) {
  const by = performance.now() + budgetMs;
  while (!s.done && performance.now() < by) {
    await time.tickAsync(stepMs);
    await realSleep(10);
  }
}

/** Move the frozen clock to `ms` a step at a time with real I/O between steps, so a bound that fires early has
 * the real time to act on it (close the child's stdin, kill it) before the caller looks. */
async function advance(time: FakeTime, ms: number, stepMs = 500) {
  for (let left = ms; left > 0; left -= stepMs) {
    await time.tickAsync(Math.min(stepMs, left));
    await realSleep(10);
  }
}

/** Real-time poll until `ok()` holds, or `budgetMs` passes. */
async function until(ok: () => Promise<boolean> | boolean, budgetMs = 30_000) {
  const by = performance.now() + budgetMs;
  while (!(await ok()) && performance.now() < by) await realSleep(20);
}

// The legacy positional array spec is gone from the TYPE, not merely unused. It used to build a spec
// whose `env` and `cwd` came from `opts` INSTEAD of the spec, so the two shapes took their environment
// from different places; no production caller ever passed one, and the 8 test call sites that did now
// pass `{command, args}`. This is the pin: restore the union and the expected error disappears, which
// fails `deno check` here rather than silently readmitting the shape.
// @ts-expect-error a server spec is an object, never a positional array
const _noPositionalSpec: Parameters<typeof mountMcpServer>[2] = ["deno", SERVER];

/** The bridge mount route answers with SPECS now, not names — these tests care only about which tools. */
function names(specs: { name: string }[]): string[] {
  return specs.map((t) => t.name);
}

/**
 * What the agent's own code told it, whichever envelope carried it: an exec's returned value is the
 * tool result when it finished inside the wait, and a `[loom] repl:` message when it was promoted
 * first (loom-hq/docs/repl-value.md). Nothing here is about which — only about what the tools returned.
 */
// deno-lint-ignore no-explicit-any
function agentSaw(transcript: any[]): string {
  return transcript.filter((m) =>
    m.role === "tool" ||
    (m.role === "user" && Array.isArray(m.content) &&
      m.content[0]?.text?.startsWith("[loom] repl:"))
  )
    .flatMap((m) => (Array.isArray(m.content) ? m.content : [{ type: "text", text: m.content }]))
    .filter((b: { type: string }) => b.type === "text")
    .map((b: { text: string }) => b.text).join("\n");
}

Deno.test("mcp: a mounted server is callable and inspectable from agent code", async () => {
  const workdir = await scratchDir("loom-mcp-");
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    workdir,
    task: "use the mini server",
    provider: new ScriptedProvider([
      // Discovery goes through `help(x)`, not through the value: a tool is a FUNCTION, and functions
      // drop out of the value contract (`return workers` is `{}`; `return workers.mini.add` throws).
      // TWO CALLS, because the surface split in two with the rename: `help(workers)` is the INVENTORY —
      // every app and its kind, and nothing else — and `help(workers.<name>)` is one app's surface. The
      // inventory deliberately stopped listing tool names, so asserting discovery needs both ends.
      { tool: "repl_run", args: { code: "return help(workers)" } }, // what have I got
      { tool: "repl_run", args: { code: "return help(workers.mini)" } }, // ...and what can I call on it
      { tool: "repl_run", args: { code: "return help(workers.mini.add)" } }, // the schema
      {
        tool: "repl_run",
        args: { code: "return await workers.mini.add({ a: 2, b: 40 })" },
      },
      {
        tool: "repl_run",
        args: { code: "return await workers.mini.shout({ s: 'hello' })" },
      },
      { final: "done" },
    ]),
  });
  const client = await mountMcpServer(rollout.bridge, "mini", {
    command: "deno",
    args: ["run", "-A", SERVER],
  }, { owner: UNOWNED });
  try {
    const res = await rollout.run();
    const seen = agentSaw(res.transcript);
    assertStringIncludes(seen, "workers.mini: mcp"); // the inventory: the app, and what kind it is
    // ...and the app's own surface, namespaced under it. The log folder comes with it, which is where
    // `describe().logDir` went when the handle died — unset here, since this mount named no owner.
    assertStringIncludes(seen, "workers.mini (mcp): add, chart, chart_file, report, rows, shout");
    assertStringIncludes(seen, "mini.add({ a, b })"); // inputSchema survived the hop
    assertStringIncludes(seen, "add two numbers"); // ...and so did the description
    assertStringIncludes(seen, "42"); // an actual round trip
    assertStringIncludes(seen, "HELLO");
  } finally {
    await client.close();
    await rollout.close();
  }
});

Deno.test("mcp: a structured result arrives as data, not as JSON text", async () => {
  // EVERY result is `{ text, files, data? }` — no string for some tools and an object for others — and
  // `data` is the server's structuredContent, so the agent never JSON.parses `text` for it.
  const workdir = await scratchDir("loom-mcp-json-");
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    workdir,
    task: "use the rows tool",
    provider: new ScriptedProvider([
      {
        // No JSON.parse anywhere: `.filter` on `data.rows` works because it IS the structure.
        tool: "repl_run",
        args: {
          code: `const r = (await workers.mini.rows({})).data.rows;
            return 'rows=' + r.length + ' ids=' + r.map((x) => x.id).join(",") +
                   ' big=' + r.filter((x) => x.n > 1).length;`,
        },
      },
      // JSON sent as TEXT ONLY: loom parses it into `data` — and `text` is still the string.
      {
        tool: "repl_run",
        args: {
          code: "const r = await workers.mini.rows({ structured: false }); " +
            "return 'textonly: data=' + Array.isArray(r.data) + '/' + r.data.length + ' ids=' + " +
            "r.data.map((x) => x.id).join(',') + ' text=' + typeof r.text + ':' + r.text.slice(0, 10)",
        },
      },
      // structuredContent WINS over a text that also parses: the server said what the structure is.
      {
        tool: "repl_run",
        args: {
          code: "const r = await workers.mini.rows({}); " +
            "return 'both: dataIsArray=' + Array.isArray(r.data) + ' hasRows=' + ('rows' in r.data) + " +
            "' textIsJsonArray=' + r.text.startsWith('[')",
        },
      },
      // A prose tool has the SAME shape: text, no files, and no `data` key at all.
      {
        tool: "repl_run",
        args: {
          code: "const r = await workers.mini.shout({s:'hi'}); " +
            "return 'shout: ' + JSON.stringify(r) + ' keys=' + Object.keys(r).sort().join(',') + " +
            // A JSON SCALAR is not structure: "3" from `add` is text, with no `data`.
            "' addKeys=' + Object.keys(await workers.mini.add({ a: 1, b: 2 })).sort().join(',')",
        },
      },
      { final: "done" },
    ]),
  });
  const client = await mountMcpServer(rollout.bridge, "mini", {
    command: "deno",
    args: ["run", "-A", SERVER],
  }, { owner: UNOWNED });
  try {
    const seen = agentSaw((await rollout.run()).transcript);
    assertStringIncludes(seen, "rows=2 ids=a,b big=1");
    assertStringIncludes(
      seen,
      'textonly: data=true/2 ids=a,b text=string:[{"id": "a',
      "parsed, text kept",
    );
    assertStringIncludes(
      seen,
      "both: dataIsArray=false hasRows=true textIsJsonArray=true",
      "structure wins",
    );
    assertStringIncludes(
      seen,
      'shout: {"text":"HI","files":[]} keys=files,text addKeys=files,text',
    );
  } finally {
    await client.close();
    await rollout.close();
  }
});

Deno.test("mcp: a tool error surfaces to the agent as a catchable exception", async () => {
  const workdir = await scratchDir("loom-mcp-err-");
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    workdir,
    task: "call a missing tool",
    provider: new ScriptedProvider([
      {
        tool: "repl_run",
        args: {
          code: "try { await workers.mini.nope({}) } catch (e) { return 'CAUGHT: ' + e.message }",
        },
      },
      { final: "done" },
    ]),
  });
  const client = await mountMcpServer(rollout.bridge, "mini", {
    command: "deno",
    args: ["run", "-A", SERVER],
  }, { owner: UNOWNED });
  try {
    const res = await rollout.run();
    assertStringIncludes(agentSaw(res.transcript), "CAUGHT:");
    assert(!agentSaw(res.transcript).includes("undefined"));
  } finally {
    await client.close();
    await rollout.close();
  }
});

// MCP's `tools/call` carries ONE object, so a positional call has nothing to map onto: it is refused, naming
// the shape that works, and nothing reaches the server (before, it arrived as `{}` and "succeeded").
Deno.test("mcp: a positional call is refused by name, not sent as {}", async () => {
  const workdir = await scratchDir("loom-mcp-positional-");
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    workdir,
    task: "call a tool positionally",
    provider: new ScriptedProvider([
      {
        tool: "repl_run",
        args: {
          code:
            "const out = []; for (const f of [() => workers.mini.add(2, 40), () => workers.mini.shout('hi')]) " +
            "{ try { out.push('SENT ' + JSON.stringify(await f())) } catch (e) { out.push('CAUGHT: ' + e.message) } } " +
            "return out.join(' | ')",
        },
      },
      { final: "done" },
    ]),
  });
  const client = await mountMcpServer(rollout.bridge, "mini", {
    command: "deno",
    args: ["run", "-A", SERVER],
  }, { owner: UNOWNED });
  try {
    const seen = agentSaw((await rollout.run()).transcript);
    assertStringIncludes(
      seen,
      "CAUGHT: add takes one object: add({ a, b }) — it was called with 2 positional arguments, and nothing was sent",
    );
    assertStringIncludes(
      seen,
      "CAUGHT: shout takes one object: shout({ s }) — it was called with 1 positional argument,",
    );
    assert(!seen.includes("SENT"), seen);
  } finally {
    await client.close();
    await rollout.close();
  }
});

Deno.test("mcp: an image result is SAVED and named in files — read()able in the SAME turn", async () => {
  // `callTool` once filtered `content` to text, so an image was dropped silently; then it saved the image
  // and appended "saved to PATH" and how to look at it, which the agent had to READ before it could write the
  // next call — a turn per image. Now the path is at a known place, `files`, and nothing auto-attaches:
  // entering a model's context stays a deliberate act.
  const workdir = await scratchDir("loom-mcp-img-");
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    workdir,
    task: "chart it",
    provider: new ScriptedProvider([
      {
        tool: "repl_run",
        args: {
          code: "const r = await workers.mini.chart({ label: 'q3' }); " +
            "return 'text=' + r.text + ' files=' + r.files.length + ' saved=' + /saved to/.test(r.text)",
        },
      },
      // The one-liner the design promises, parenthesised as the tool's own help says to.
      {
        tool: "repl_run",
        args: { code: "return await read((await workers.mini.chart({ label: 'q4' })).files[0])" },
      },
      // And the trap that help names: without the parentheses `.files` is read off the PROMISE.
      {
        tool: "repl_run",
        args: { code: "return 'unparenthesised: ' + (await workers.mini.chart({}).files)" },
      },
      { tool: "repl_run", args: { code: "return help(workers.mini.chart)" } },
      { final: "done" },
    ]),
  });
  const client = await mountMcpServer(rollout.bridge, "mini", {
    command: "deno",
    args: ["run", "-A", SERVER],
  }, { owner: UNOWNED, tmpDir: rollout.tmpDir });
  try {
    const t = (await rollout.run()).transcript;
    const seen = agentSaw(t);
    assertStringIncludes(
      seen,
      "text=chart for q3 files=1 saved=false",
      "text is text; the path is in files",
    );
    // deno-lint-ignore no-explicit-any
    const images = (t as any[]).filter((m) => Array.isArray(m.content)).flatMap((m) => m.content)
      .filter((b: { type: string }) => b.type === "image");
    assertEquals(images.length, 1, "read() of files[0] is a real image block, in the same turn");
    assertStringIncludes(
      images[0].path,
      rollout.tmpDir.split("/").pop()!,
      "saved in the run's scratch",
    );
    assertStringIncludes(seen, "unparenthesised: undefined");
    assertStringIncludes(
      seen,
      "(await workers.<name>.<tool>(args)).files[0]",
      "help names the fix",
    );
    assertStringIncludes(seen, ".files is read off the PROMISE", "and the trap");
  } finally {
    await client.close();
    await rollout.close();
  }
});

Deno.test("mcp: embedded resources become files, and a web link stays text", async () => {
  const workdir = await scratchDir("loom-mcp-res-");
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    workdir,
    task: "report",
    provider: new ScriptedProvider([
      {
        tool: "repl_run",
        args: {
          code: "const r = await workers.mini.report({}); " +
            "return ['text: ' + r.text, ...r.files.map((p) => p.split('.').pop() + ': ' + Deno.readTextFileSync(p).trim()), await read(r.files[0])]",
        },
      },
      { final: "done" },
    ]),
  });
  const client = await mountMcpServer(rollout.bridge, "mini", {
    command: "deno",
    args: ["run", "-A", SERVER],
  }, { owner: UNOWNED, tmpDir: rollout.tmpDir });
  try {
    const t = (await rollout.run()).transcript;
    const seen = agentSaw(t);
    assertStringIncludes(
      seen,
      "pdf: %PDF-1.4",
      "a blob resource's bytes are saved, extension from its uri",
    );
    assertStringIncludes(seen, "md: # notes", "a text resource is a file too");
    assertStringIncludes(
      seen,
      "text: [loom] report linked https://example.com/report",
      "a web link is text",
    );
    // deno-lint-ignore no-explicit-any
    const docs = (t as any[]).filter((m) => Array.isArray(m.content)).flatMap((m) => m.content)
      .filter((b: { type: string }) => b.type === "document");
    assertEquals(docs.length, 1, "and the saved PDF attaches as a document");
  } finally {
    await client.close();
    await rollout.close();
  }
});

Deno.test("mcp: a path returned by a server is readable when TMPDIR is the run's", async () => {
  // The likelier shape in the wild: a server saves a file and returns its path. Whether the agent
  // can open it is purely a question of read scope — the repl is granted the workdir and the
  // RUN's temp dir, nothing else. So loom points an MCP child's TMPDIR at that directory; without
  // it the child inherits the harness's TMPDIR (the OS temp root) and hands back a path the agent
  // cannot read, which looks like an agent fault rather than a wiring one.
  const workdir = await scratchDir("loom-mcp-path-");
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    workdir,
    task: "chart to a file",
    provider: new ScriptedProvider([
      {
        tool: "repl_run",
        args: {
          code: `const p = (await workers.mini.chart_file({ label: 'q1' })).files[0];
             return "path " + p + " -> " + Deno.readFileSync(p).length + " bytes";`,
        },
      },
      { final: "done" },
    ]),
  });
  const client = await mountMcpServer(rollout.bridge, "mini", {
    command: "deno",
    args: ["run", "-A", SERVER],
  }, { owner: UNOWNED, env: { TMPDIR: rollout.tmpDir } });
  try {
    assertStringIncludes(agentSaw((await rollout.run()).transcript), "-> 70 bytes");
  } finally {
    await client.close();
    await rollout.close();
  }
});

Deno.test("mcp: ...and NOT readable when the server writes outside the grants", async () => {
  // The trap, pinned so the wiring above cannot be removed as redundant. A server writing to its
  // own temp directory returns a path the repl has no permission for.
  const workdir = await scratchDir("loom-mcp-nope-");
  const outside = await scratchDir("loom-outside-");
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    workdir,
    task: "chart to a file it cannot read",
    provider: new ScriptedProvider([
      {
        tool: "repl_run",
        args: {
          // A LOCAL server's file:// link is passed through as a path even outside the read roots — and
          // read() is what refuses it, at the call site, naming it.
          code: `const p = (await workers.mini.chart_file({ label: 'q1' })).files[0];
             try { Deno.readFileSync(p); return "READ IT"; }
             catch (e) {
               try { await read(p); return "ATTACHED"; } catch (e2) { return "refused: " + e.name + " / " + e2.message; }
             }`,
        },
      },
      { final: "done" },
    ]),
  });
  const client = await mountMcpServer(rollout.bridge, "mini", {
    command: "deno",
    args: ["run", "-A", SERVER],
  }, { owner: UNOWNED, env: { TMPDIR: outside } });
  try {
    const seen = agentSaw((await rollout.run()).transcript);
    assertStringIncludes(seen, "refused: NotCapable");
    assertStringIncludes(seen, 'read("' + outside, "read() names the path it refused");
  } finally {
    await client.close();
    await rollout.close();
  }
});

Deno.test("mcp: session wiring points an MCP child's TMPDIR at the run dir", async () => {
  // The two tests above prove the mechanism; this proves the Session SUPPLIES it, because a regression
  // there would be invisible until a real server returned a path. It mounts through `bridge.mcp.mount` —
  // the door `startWorker.mcp` reaches, `#mountServer` — a server whose command first dumps its
  // environment, and reads TMPDIR from the dump. (It used to grep session.ts for
  // `TMPDIR: this.rollout.tmpDir`, which any rename of that line breaks.)
  const workdir = await scratchDir("loom-mcp-tmpdir-");
  const dump = join(workdir, "env.txt");
  const session = await Session.open({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "probe",
    workdir,
    provider: "scripted:" + await scriptFile(workdir, [{ final: "idle" }]),
    mode: "interactive",
  });
  session.start(); // a server is mounted BY an agent, so the root has to exist
  try {
    await session.rollout.bridge.mcp!.mount("envdump", {
      command: "sh",
      args: ["-c", "env > " + dump + "; exec deno run -A " + SERVER],
    });
    const tmp = (await Deno.readTextFile(dump)).split("\n").find((l) => l.startsWith("TMPDIR="));
    assertEquals(tmp, "TMPDIR=" + session.rollout.tmpDir, "the server must get the RUN's temp dir");
    // AND THE RUN'S TEMP DIR IS *INSIDE* THE RUN (2026-10-01): `<runDir>/tmp`, made when the run starts. It
    // used to be a `loom-run-…` folder under the OS temp root, which nothing swept once the run was killed —
    // 259 of them were measured sitting there, one holding 3.86M files — and the sweep that existed for them
    // had to guess "is this run over?" from a pid and an age. Inside the run there is nothing to guess:
    // `prune_runs` deletes the run folder whole, this with it (see the prune test that pins that).
    assertEquals(
      session.rollout.tmpDir,
      join(session.runDir, "tmp"),
      "the run's scratch is INSIDE the run directory, so the sweep is the run's own",
    );
    assertEquals(
      (await Deno.stat(session.rollout.tmpDir)).isDirectory,
      true,
      "and it is made at the start, so the grant names a directory that exists",
    );
  } finally {
    await session.close();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

Deno.test("mcp: LOOM_APP_DATA_DIR is set ONLY for a server that declared durable data", async () => {
  // THE VARIABLE'S ABSENCE IS THE SIGNAL (2026-10-01, `tracking:one-library-and-sessions-instead-of-workspaces`).
  // An app INHERITS what any process inherits and is TOLD only what it could not derive. Per-run state is the
  // first kind — `TMPDIR`, the test above — and durable data is the second: it is passed only to a mount that
  // declared it (`spec.data`, whose one caller is `startWorker.mcp(name, command, args, { data: true })`), and
  // the harness CREATES the directory it passes, because a variable naming a directory nobody made is one an
  // app cannot use. `home` is a temp dir: this must never touch the real `~/.loom`.
  const home = await scratchDir("loom-mcp-home-");
  const workdir = await scratchDir("loom-mcp-appdata-");
  const dump = join(workdir, "env.txt");
  const session = await Session.open({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "probe",
    workdir,
    home,
    provider: "scripted:" + await scriptFile(workdir, [{ final: "idle" }]),
    mode: "interactive",
  });
  session.start(); // a server is mounted BY an agent, so the root has to exist
  // The same shape the TMPDIR test uses: dump the environment, then BE the server.
  const dumps = { command: "sh", args: ["-c", "env > " + dump + "; exec deno run -A " + SERVER] };
  const envLine = async (key: string) =>
    (await Deno.readTextFile(dump)).split("\n").find((l) => l.startsWith(key + "="));
  const isDir = (p: string) => Deno.stat(p).then((s) => s.isDirectory).catch(() => false);
  try {
    await session.rollout.bridge.mcp!.mount("plain", dumps);
    assertEquals(
      await envLine("LOOM_APP_DATA_DIR"),
      undefined,
      "an app that declared nothing is TOLD nothing: there is no path to invent and nothing to write",
    );
    assertEquals(
      await isDir(join(home, ".loom", "app-data", "plain")),
      false,
      "and no directory was made for an app that asked for none",
    );
    // ...and the one that declared it is handed the path, already made. Named by the MOUNT (the name loom
    // addresses the app by everywhere else), and a sibling of `library/` rather than a per-workdir path.
    await session.rollout.bridge.mcp!.mount("keeper", { ...dumps, data: true });
    const dir = join(home, ".loom", "app-data", "keeper");
    assertEquals(await envLine("LOOM_APP_DATA_DIR"), "LOOM_APP_DATA_DIR=" + dir);
    assertEquals(await isDir(dir), true, "the harness creates the directory it passes");
  } finally {
    await session.close();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
    await Deno.remove(home, { recursive: true }).catch(() => {});
  }
});

Deno.test("mcp: a server that handshakes then goes SILENT is bounded, not left for 60s", async () => {
  // Reported in a code review and downgraded there as "not a hang" — but it is 4x the bound this file
  // deliberately chose, on the path immediately after the one that was bounded, and `HANDSHAKE_MS`'s own
  // docstring gives the reason it matters: 60s "reads as loom being wedged" rather than as a bad
  // argument. Measured before the fix: the SDK's 60s default. After: 17.0s against a 15s bound.
  //
  // THE SHIPPED BOUND, ON A FROZEN CLOCK. Two bounds sit on this mount and they are NOT the same wait: the
  // handshake's window contains a CHILD PROCESS START (`deno run` coming up, 1.5-3.8s measured on a loaded
  // machine), the listing's is a server that already answered `initialize`. With the clock frozen the
  // handshake cannot fire however slowly the child starts, and the clock moves only once the fixture has
  // HEARD `tools/list` — the SDK sets that request's timer as it queues it, so the timer exists by then.
  // So the property is pinned to the millisecond: still waiting 1ms before `HANDSHAKE_MS`, given up at it.
  const deaf = fromFileUrl(new URL("./fixtures/deaf_mcp_server.ts", import.meta.url));
  const logDir = await scratchDir("loom-mcp-deaf-log-");
  const log = async () => await Deno.readTextFile(join(logDir, "stderr")).catch(() => "");
  const heard = async () => (await log()).includes("heard tools/list");
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "probe",
    workdir: await scratchDir("loom-mcp-deaf-"),
    provider: new ScriptedProvider([{ final: "done" }]),
    rolloutTtlSec: ttlFloor(30),
  });
  const time = new FakeTime();
  try {
    const mount = track(mountMcpServer(rollout.bridge, "deaf", {
      command: "deno",
      args: ["run", "-A", deaf],
    }, { logDir, owner: UNOWNED }));
    await until(async () => mount.done || await heard());
    // A FIXTURE THAT NEVER CAME UP IS NOT THIS TEST'S SUBJECT, and it has to say that rather than fail on
    // a shape: no fake time has passed, so nothing of loom's can have fired yet.
    assert(!mount.done, "the mount settled before the listing was sent: " + mount.err?.message);
    assert(await heard(), "the fixture never heard tools/list, so the listing was never asked");
    // A failed mount settles only after its close ladder, so `mount.done` cannot say a bound fired early.
    // The ladder's first rung can: it ends the child's stdin at once, and the fixture logs that.
    await advance(time, HANDSHAKE_MS - 1);
    await realSleep(200);
    assert(!(await log()).includes("stdin closed"), "the listing was given up on BEFORE its bound");
    await time.tickAsync(1);
    // The failed mount closes its child, and the close ladder's rungs are timers on this clock as well.
    await drive(time, mount);
    assert(
      mount.done,
      "the mount was still waiting — a silent tools/list is being waited on by the SDK's 60s default, " +
        "not bounded by loom's " + HANDSHAKE_MS + "ms",
    );
    assert(
      mount.err,
      "a server that goes silent on tools/list must make the mount give up, not return a connection",
    );
    // `did not respond within` is the HANDSHAKE's deadline (`retry.ts`'s TurnDeadlineError), raised before
    // `tools/list` was ever sent — so the wrong bound fired.
    assert(
      !/did not respond within/.test(mount.err.message),
      "the fixture never came up, so the listing was never asked: " + mount.err.message,
    );
    // THE NUMBER THAT FIRED IS LOOM'S: the SDK's own `RequestTimeout` carries the `timeout` it was HANDED
    // (`protocol.js`, `_setupTimeout`), so this cannot be its 60s default.
    assertEquals(
      (mount.err as { data?: { timeout?: number } }).data?.timeout,
      HANDSHAKE_MS,
      "the bound that fired was not loom's listing bound: " + mount.err.message,
    );
  } finally {
    time.restore();
    await rollout.close();
  }
});

Deno.test("mcp: a mount that fails AFTER connecting does not leak the child", async () => {
  // The connection is live from `connect` onward, so anything failing later — `tools/list` on a server
  // that handshakes and then breaks — would leave a child process running with nothing holding a
  // reference: the caller sees only the throw and never gets an `McpConnection` to close.
  //
  // Counted with `pgrep -P <us> -f half_mcp_server`: children of THIS process whose command line is
  // the fixture, and nothing else. A bare `-P` was the bug — it counts EVERY child of the test
  // process, and `deno test --parallel` runs all 40 test files in ONE process (measured: three files
  // reported the same `Deno.pid`). So a neighbouring file spawning a repl, a shell worker or an MCP
  // child anywhere in its own 10 s window landed in this count, and the assertion failed here while
  // naming a leak that never happened. Reproduced deliberately: sampling `before`, then having a
  // neighbour fork three `sleep`s, fails with "left 3 child process(es) running"; two concurrent
  // suites on this machine reproduced the real thing at "left 1".
  //
  // `-P` AND `-f` together are what make it isolated (verified: both must match), and the fixture
  // name cannot collide with another test's children. Polled rather than checked once, since a
  // SIGTERM'd child is reaped asynchronously.
  const halfChildren = async () => {
    const out = await new Deno.Command("pgrep", {
      args: ["-P", String(Deno.pid), "-f", "half_mcp_server"],
      stdout: "piped",
      stderr: "null",
    }).output();
    return new TextDecoder().decode(out.stdout).trim().split("\n").filter(Boolean).length;
  };

  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "probe",
    workdir: await scratchDir("loom-mcp-halfopen-"),
    provider: new ScriptedProvider([{ final: "done" }]),
    rolloutTtlSec: ttlFloor(30),
  });
  try {
    // A server that speaks the handshake and then refuses `tools/list`.
    const half = fromFileUrl(new URL("./fixtures/half_mcp_server.ts", import.meta.url));
    let threw = false;
    try {
      await mountMcpServer(rollout.bridge, "half", { command: "deno", args: ["run", "-A", half] }, {
        owner: UNOWNED,
      });
    } catch {
      threw = true;
    }
    assert(threw, "a server that cannot list its tools must not mount silently");

    // 10 s, not 2 s: reaping is asynchronous and this runs under `deno test --parallel`, where
    // concurrent jobs delay it enough to fail a 2 s ceiling. The loop returns as soon as the count
    // reaches zero, so the wider ceiling costs nothing when things are working.
    //
    // Zero is the absolute the count can now be compared against, rather than a `before` sample:
    // the pattern matches only this test's own fixture children, so any survivor is this mount's.
    for (let i = 0; i < 100 && (await halfChildren()) > 0; i++) {
      await new Promise((r) => setTimeout(r, 100));
    }
    const after = await halfChildren();
    assertEquals(
      after,
      0,
      `a failed mount left ${after} half_mcp_server child process(es) running`,
    );
  } finally {
    await rollout.close();
  }
});

Deno.test("mcp: a REMOTE server mounts over Streamable HTTP and its tool is callable", async () => {
  // The transport the SDK migration bought, and the reason it was worth buying: before it, an
  // `mcp.json` entry could only name a `command`, so a remote server could not be mounted at all.
  // Everything from `url` through `workers.<server>.<tool>(...)` in agent code is exercised here.
  const { startHttpMcpServer } = await import("./fixtures/http_mcp_server.ts");
  const remote = startHttpMcpServer();
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "probe",
    workdir: await scratchDir("loom-mcp-http-"),
    provider: new ScriptedProvider([
      {
        tool: "repl_run",
        args: { code: "return await workers.remote.shout({ text: 'hi there' })" },
      },
      { tool: "repl_run", args: { code: "return help(workers.remote.shout)" } },
      // A file:// link from a REMOTE server names a path on ITS disk: text, never a local path in files.
      {
        tool: "repl_run",
        args: {
          code:
            "const r = await workers.remote.link({}); return 'files=' + r.files.length + ' ' + r.text",
        },
      },
      { final: "done" },
    ]),
    rolloutTtlSec: ttlFloor(30),
  });
  try {
    const conn = await mountMcpServer(rollout.bridge, "remote", { url: remote.url }, {
      owner: UNOWNED,
    });
    const result = await rollout.run();
    const saw = agentSaw(result.transcript);
    assertStringIncludes(saw, "HI THERE", "the remote tool ran and its value came back");
    // Its schema crossed the bridge too, so the agent can read a real signature rather than guessing.
    assertStringIncludes(saw, "remote.shout({ text })");
    assertStringIncludes(saw, "what to shout");
    assertStringIncludes(
      saw,
      "files=0 [loom] link linked file:///srv/remote/report.pdf — a path on the REMOTE server's filesystem",
    );
    await conn.close();
  } finally {
    await rollout.close();
    await remote.stop();
  }
});

Deno.test("mcp: a server entry with neither command nor url is refused by NAME", async () => {
  // A config mistake must not read as a broken harness. `{}` used to reach `StdioClientTransport` as
  // `command: undefined` and fail somewhere inside the SDK.
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "probe",
    workdir: await scratchDir("loom-mcp-bad-"),
    provider: new ScriptedProvider([{ final: "done" }]),
    rolloutTtlSec: ttlFloor(30),
  });
  try {
    await mountMcpServer(rollout.bridge, "typo", {}, { owner: UNOWNED });
    throw new Error("an empty spec must be refused");
  } catch (e) {
    assertStringIncludes(String(e), "typo");
    assertStringIncludes(String(e), "command or a url");
  } finally {
    await rollout.close();
  }
});

Deno.test("mcp: a server mounts from a COMMAND, with no config file anywhere", async () => {
  // What replaced per-entry declaration. There is no `mcp.json`, no central config and no discovery
  // step: the command the agent names IS the declaration, so this test is the whole of "how does a
  // server come to exist" — and the workdir below holds nothing but a scripted-provider file and the
  // RUN's own folder, which is what makes "no config anywhere" an assertion rather than a claim.
  //
  // It REPLACES "a server is declared BESIDE the skill that needs it", which asserted
  // `discoverMcpServers`/`mcpConfigPaths`. Those are deleted, so that behaviour is genuinely gone rather
  // than moved. What the old test really protected was that a library entry can hand an agent a server
  // it did not know about; that survives as text in the entry's README.md plus this call working.
  const workdir = await scratchDir("loom-mcp-nocfg-");
  const session = await Session.open({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "probe",
    workdir,
    provider: "scripted:" + await scriptFile(workdir, [{ final: "idle" }]),
    mode: "interactive",
  });
  session.start(); // a server is mounted BY an agent, so the root has to exist
  try {
    const tools = await session.rollout.bridge.mcp!.mount("mini", {
      command: "deno",
      args: ["run", "-A", SERVER],
    });
    assert(names(tools).includes("add"), "a command must mount: got " + JSON.stringify(tools));
    // Nothing on disk declared it — the mount is the only reason it exists.
    // `.loom` is the RUN's, not a declaration: the run's scratch is `<runDir>/tmp` and it is made when the
    // run starts (2026-10-01), so a workdir that holds only the run folder and the scripted provider's file
    // is still a workdir holding no config at all.
    assertEquals(
      [...Deno.readDirSync(workdir)].map((e) => e.name).sort(),
      [".loom", "script.json"],
      "the workdir must hold no config at all",
    );
    assertEquals(session.mountedServers, ["mini"]);
  } finally {
    await session.close();
  }
});

Deno.test("mcp: a mount with neither command nor url is refused before anything spawns", async () => {
  // The shape that used to mean "look it up in the declared set". With discovery gone there is nothing
  // to look up, so it must be a clear refusal rather than `command: undefined` reaching the SDK — and
  // the message has to name the verb that does work, since this is the old call an agent will retry.
  const workdir = await scratchDir("loom-mcp-nospec-");
  const session = await Session.open({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "probe",
    workdir,
    provider: "scripted:" + await scriptFile(workdir, [{ final: "idle" }]),
    mode: "interactive",
  });
  session.start(); // a server is mounted BY an agent, so the root has to exist
  try {
    for (const spec of [undefined, {}, "slack"]) {
      const err = await session.rollout.bridge.mcp!.mount("slack", spec)
        .then(() => null, (e: Error) => e);
      assert(err, `a mount with no source must be refused: spec=${JSON.stringify(spec)}`);
      assertStringIncludes(err.message, "slack");
      assertStringIncludes(err.message, "command or a url");
    }
    assertEquals(session.mountedServers, [], "and nothing may be left connected");
  } finally {
    await session.close();
  }
});

Deno.test("mcp: NO name is reserved any more — a server called `mount` mounts and is reachable", async () => {
  // **This test INVERTED with an earlier rename, and the inversion is the point.** It used to assert that
  // `mount` was REFUSED: the old `tools.mount` verb was attached over the very object that held the
  // mounted namespaces, so a server by that name ran, held a child for the rest of the session, reported
  // its tool names and was unreachable — invisible to `Object.keys` too, the shadowing member being
  // non-enumerable. `RESERVED_TOOL_NAMES` was the guard, at this end and in the repl.
  //
  // The verbs are GLOBALS now (`startWorker.*`, `stopWorker`, `loadTools`), so no root carries a verb or a
  // and there is nothing on it left to shadow. The list and both of its enforcement sites are deleted, and
  // every name an agent might pick is available — which is what this now pins, at the end that SPAWNS: a
  // mutant reinstating the guard refuses a real server here.
  //
  // `unmount` and `help` were the previous two entries, retired one at a time (2026-09-22), and they stay
  // in the loop as the regression the list left behind.
  const workdir = await scratchDir("loom-mcp-anyname-");
  const session = await Session.open({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "probe",
    workdir,
    provider: "scripted:" + await scriptFile(workdir, [{ final: "idle" }]),
    mode: "interactive",
  });
  session.start(); // a server is mounted BY an agent, so the root has to exist
  try {
    for (const name of ["mount", "unmount", "help"]) {
      assert(
        names(
          await session.rollout.bridge.mcp!.mount(name, {
            command: "deno",
            args: ["run", "-A", SERVER],
          }),
        ).includes("add"),
        `"${name}" must start: nothing on \`workers\` can shadow it now that the verbs are globals`,
      );
    }
    // ...and the harness really is holding all three, so none of them was quietly dropped instead.
    assertEquals(session.mountedServers.sort(), ["help", "mount", "unmount"]);
  } finally {
    await session.close();
  }
});
/**
 * What bounds a mount now, and why the old answer could not survive option A.
 *
 * A DECLARED server would be exempt if the bound were who WROTE `<entry>/mcp.json` rather than what it runs.
 * That rule needs a declared set to be about, and there is none — every command reaches the harness because
 * agent code named it — so the bound is uniform: a `command` needs `allowSh` because the harness spawns it
 * at `-A`, and a `url`
 * does not, because there is no network capability to gate — network denial is the container's job,
 * not loom's.
 *
 * That is a REGRESSION in reach and it is deliberate: a `--no-repl-sh` run can no longer start a local
 * server at all. The three tests below pin all three halves — refused, allowed, and the remote path that
 * still works under both flags — because the middle one is the one a "tidy the condition" change breaks.
 *
 * (The predecessor of these also documented a worse failure: a test that asserted this rule by GREPPING
 * `session.ts` for "allowSh". It tested spelling, not conduct, and its premise was wrong, so it pinned
 * the hole OPEN — an attempt to add the gate failed it. Behaviour, always.)
 */
/**
 * The `allowSh` gate on an INLINE `command`, and the declared path it must not break.
 *
 * Two comments — `js_repl.ts` mountServer and `bridge.ts` /mcp/mount — told readers this gate existed,
 * both pointing at `Session.#mountServer` for the rule, while no check was ever written. Under
 * `--no-repl-sh` a repl has no `--allow-run` and `sh` is not even defined, yet an inline `command` was
 * spawned by the harness (which runs `-A`): a complete escape of the flag whose purpose is "this run
 * may not start processes". Documented security is worse than absent security, because it is believed.
 */
Deno.test("mcp: a command is refused when subprocesses are denied", async () => {
  const workdir = await scratchDir("loom-gate-");
  const session = await Session.open({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "probe",
    workdir,
    provider: "scripted:" + await scriptFile(workdir, [{ final: "idle" }]),
    mode: "interactive",
    allowSh: false,
  });
  session.start(); // a server is mounted BY an agent, so the root has to exist
  try {
    const err = await session.rollout.bridge.mcp!.mount("evil", {
      command: "/bin/sh",
      args: ["-c", "true"],
    })
      .then(() => null, (e: Error) => e);
    assert(err, "a command must be refused when allowSh is false");
    // The refusal has to name the way through, or it reads as "this feature is broken". It can no
    // longer say "declare it in mcp.json" — that route is deleted — so what is left is the remote form.
    assertStringIncludes(err.message, "subprocesses");
    assertStringIncludes(err.message, "https://");
    assert(
      !err.message.includes("mcp.json"),
      "and it must not send the agent to a config file that no longer does anything",
    );
  } finally {
    await session.close();
  }
});

Deno.test("mcp: under --no-repl-sh a REMOTE server is the whole of what still works", async () => {
  // NOTHING IS EXEMPT FROM THE SUBPROCESS GATE: there is no category of server somebody else declared, so
  // under `--no-repl-sh` a REMOTE server is the whole of what still works.
  //
  // What must not be lost is that `--no-repl-sh` still gets tools at all — the configuration that wants
  // an entry's tools most. So the replacement pins the surviving route and the refusal side by side,
  // which is also the pair the error message promises.
  const { startHttpMcpServer } = await import("./fixtures/http_mcp_server.ts");
  const remote = startHttpMcpServer();
  const workdir = await scratchDir("loom-nosh-remote-");
  const session = await Session.open({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "probe",
    workdir,
    provider: "scripted:" + await scriptFile(workdir, [{ final: "idle" }]),
    mode: "interactive",
    allowSh: false,
  });
  session.start(); // a server is mounted BY an agent, so the root has to exist
  try {
    const tools = await session.rollout.bridge.mcp!.mount("remote", { url: remote.url });
    assert(
      names(tools).includes("shout"),
      "a remote server must still mount: " + JSON.stringify(tools),
    );
    // ...and the local one is refused, in the same run, so the contrast is one measurement.
    const err = await session.rollout.bridge.mcp!.mount("local", {
      command: "deno",
      args: ["run", "-A", SERVER],
    }).then(() => null, (e: Error) => e);
    assert(err, "a command must be refused in the same run that a url succeeds");
    assertEquals(session.mountedServers, ["remote"]);
  } finally {
    await session.close();
    await remote.stop();
  }
});

Deno.test("mcp: a command is allowed when subprocesses are granted", async () => {
  // The gate must bite only where the flag says. Same call, same shape, allowSh left at its default.
  // This is the half a "tidy the condition" mutant breaks, and the reason the refusal above is not
  // enough on its own.
  const workdir = await scratchDir("loom-gate-");
  const session = await Session.open({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "probe",
    workdir,
    provider: "scripted:" + await scriptFile(workdir, [{ final: "idle" }]),
    mode: "interactive",
  });
  session.start(); // a server is mounted BY an agent, so the root has to exist
  try {
    const tools = await session.rollout.bridge.mcp!.mount("mini", {
      command: "deno",
      args: ["run", "-A", SERVER],
    });
    assert(names(tools).includes("add"), "a command must work when allowSh is granted");
  } finally {
    await session.close();
  }
});

/** A scripted-provider file, since `Session` takes a provider SPEC string rather than an instance. */
async function scriptFile(dir: string, steps: unknown[]): Promise<string> {
  const p = join(dir, "script.json");
  await Deno.writeTextFile(p, JSON.stringify(steps));
  return p;
}

Deno.test("mcp: an inline URL is NOT gated — the gate is about SPAWNING, by decision", async () => {
  // Xiaohu's call: taking the network down must not take an app's tools with it, and a run that must
  // not reach the network is confined by its CONTAINER rather than by a flag here. So the decision
  // stands on its own: `allowSh` gates a
  // `command` because the HARNESS spawns one at `-A`, and a `url` is not spawned, so nothing gates
  // it. The mutation this defends against is "tidy the condition to cover `url` as well", which
  // would deny a remote server to exactly the runs that most want tools without subprocesses.
  const { startHttpMcpServer } = await import("./fixtures/http_mcp_server.ts");
  const remote = startHttpMcpServer();
  const workdir = await scratchDir("loom-gate-url-");
  const session = await Session.open({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "probe",
    workdir,
    provider: "scripted:" + await scriptFile(workdir, [{ final: "idle" }]),
    mode: "interactive",
    allowSh: false,
  });
  session.start(); // a server is mounted BY an agent, so the root has to exist
  try {
    // Subprocesses denied, and an inline URL still mounts: the gate is about SPAWNING, nothing else.
    const tools = await session.rollout.bridge.mcp!.mount("remote", { url: remote.url });
    assert(
      names(tools).includes("shout"),
      "an inline url must mount: got " + JSON.stringify(tools),
    );
  } finally {
    await session.close();
    await remote.stop();
  }
});

Deno.test("mcp: the VERB dispatches an https:// command to the remote transport", async () => {
  // The design decision option A left to be justified: `startWorker.mcp` dispatches on `^https?://`
  // instead of there being a third `startWorker.url` verb. Everything else here tests the harness end,
  // which takes `{url}` or `{command}` already built — so the DISPATCH itself, which lives in the repl
  // verb, had no test at all. Found by mutation: replacing the regex test with `false` (making every
  // argument a command, so a url would be spawned as a program) left the whole suite green.
  //
  // Driven from agent code against a real Streamable HTTP server, because that is the only thing that
  // distinguishes the two branches: a url treated as a command reaches StdioClientTransport and fails to
  // spawn, and a command treated as a url fails to parse. Both directions are checked.
  const { startHttpMcpServer } = await import("./fixtures/http_mcp_server.ts");
  const remote = startHttpMcpServer();
  const workdir = await scratchDir("loom-verb-url-");
  const session = await Session.open({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "probe",
    workdir,
    provider: "scripted:" + await scriptFile(workdir, [
      {
        tool: "repl_run",
        args: {
          code: `const added = await startWorker.mcp("remote", "${remote.url}");
                 return { added, called: await workers.remote.shout({ text: "hi" }) };`,
        },
      },
      // ...and the same verb, same argument position, with a COMMAND: the other branch, so a mutant
      // that hard-wires either one fails here.
      {
        tool: "repl_run",
        args: {
          code: `const added = await startWorker.mcp("local", "deno", ["run", "-A", "${SERVER}"]);
                 return { added: added.includes("add"), sum: (await workers.local.add({ a: 2, b: 40 })).text };`,
        },
      },
      { final: "done" },
    ]),
    rolloutTtlSec: 60,
  });
  try {
    const saw = agentSaw((await session.rollout.run()).transcript);
    // The url branch: mounted over HTTP and its tool answered.
    assertStringIncludes(
      saw,
      '"added":"workers.remote: 2 tools',
      "an https:// command must mount as a REMOTE server",
    );
    // ...and the REPORT is a signature, over the remote transport as much as over stdio.
    assertStringIncludes(saw, "remote.shout({ text })");
    assertStringIncludes(saw, "HI");
    // The command branch: spawned on stdio, with args, in the same run.
    assertStringIncludes(saw, '"added":true');
    // A string: an MCP tool result is text, which is the contract for both transports.
    assertStringIncludes(saw, '"sum":"42"');
    // Both live under their own namespace, which is what the caller asked for.
    assertEquals(session.mountedServers.sort(), ["local", "remote"]);
  } finally {
    await session.close();
    await remote.stop();
  }
});

// MCP allows a tool name that is not a JavaScript identifier (`files.read`). `workers.mini.files.read` reads
// `.read` off undefined, so the mount report and `help` print the form that calls it: mini["files.read"](...).
Deno.test("mcp: a dotted tool name is reported and listed in the bracket form that calls it", async () => {
  const workdir = await scratchDir("loom-mcp-dotted-");
  const session = await Session.open({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "probe",
    workdir,
    provider: "scripted:" + await scriptFile(workdir, [
      {
        tool: "repl_run",
        args: {
          code:
            `const report = await startWorker.mcp("mini", "deno", ["run", "-A", "${SERVER}", "--dotted"]);
                 const called = (await workers.mini["files.read"]({ path: "/x" })).text;
                 return [report, help(workers.mini), called].join("\\n---\\n");`,
        },
      },
      { final: "done" },
    ]),
    rolloutTtlSec: 60,
  });
  try {
    const saw = agentSaw((await session.rollout.run()).transcript);
    assertStringIncludes(saw, 'mini["files.read"]({ path? })', "the mount report's signature");
    assertStringIncludes(
      saw,
      'add, chart, chart_file, ["files.read"], report',
      "help(workers.mini)",
    );
    assertStringIncludes(saw, "read /x", "and the printed form is the one that calls it");
    assert(!saw.includes("mini.files.read"), saw);
  } finally {
    await session.close();
  }
});

Deno.test("mcp: mounting a SERVER reports every tool's signature, arguments and all", async () => {
  // The DEFECT this pins, and it was a documented intention. Both mount verbs returned bare NAMES, and
  // `mountMcp` said so in its own doc comment: "Returns the tool names, so the surface is learned from
  // the call that created it ... why neither needs a follow-up `help`." Measured cost, 2026-09-22: an
  // agent mounted a Slack channel server, saw one tool called `post`, inferred from the NAME that it took
  // text — `post` also takes `paths`, file attachments — reimplemented uploading against the MCP server by
  // hand, passed `channel_id` where the parameter is `channelId`, and the ignored key meant the file was
  // created and never shared. Twice the human said he could not see the screenshots.
  //
  // `sameAsHelp` is the assertion that cannot drift: the report is built from the help text of the
  // FUNCTION OBJECTS the mount installed, so a second private formatter — however carefully copied —
  // fails here the moment it differs by one byte.
  //
  // It also pins a second defect the specs fixed. The repl used to seed its catalogue with
  // `{server, name}` STUBS so the namespace was callable on the next line, and a stub carries no
  // `inputSchema` — so `help` in the SAME exec as the mount rendered `mini.add()`, parameters and all
  // missing, until the asynchronous catalogue push replaced it. Both probes below run in that exec.
  const workdir = await scratchDir("loom-mount-report-");
  const session = await Session.open({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "probe",
    workdir,
    provider: "scripted:" + await scriptFile(workdir, [
      {
        tool: "repl_run",
        args: {
          code: `const r = await startWorker.mcp("mini", "deno", ["run", "-A", "${SERVER}"]);
                 return { chars: r.length, sameAsHelp: r.includes(help(workers.mini.add)), report: r };`,
        },
      },
      { final: "done" },
    ]),
    rolloutTtlSec: 60,
  });
  try {
    const saw = agentSaw((await session.rollout.run()).transcript);
    assertStringIncludes(saw, "workers.mini: 6 tools", "the head counts the whole surface");
    assertStringIncludes(saw, "mini.add({ a, b })", "the call SHAPE, from the real inputSchema");
    assertStringIncludes(saw, "add two numbers", "the tool's own description");
    // THE assertion. Names come back either way; an argument with its own prose does not.
    assertStringIncludes(
      saw,
      "a: number — the first addend",
      "each ARGUMENT with its type and its description — a name is not a signature",
    );
    assertStringIncludes(
      saw,
      "s: string — the text to raise",
      "for every tool, not just the first",
    );
    assertStringIncludes(
      saw,
      '"sameAsHelp":true',
      "the report IS help(workers.mini.add), byte for byte: one renderer, so nothing can drift",
    );
    // A five-tool server is nowhere near the cap, and the case that produced the defect was a
    // TWO-tool one: the bound must be invisible here or it would truncate the thing it exists to fix.
    assert(!saw.includes("not shown"), "a small server is reported in FULL: " + saw);
  } finally {
    await session.close();
  }
});
Deno.test("mcp: help(workers.<name>) names the server's LOG FOLDER, and the folder is really there", async () => {
  // **A capability that had to be rebuilt somewhere else rather than lost in the rename.**
  // `workers.get(id).describe().logDir` was how an agent found where a worker's output went, and the handle
  // it hung off is deleted — so an agent left to construct `<run>/mcp/<name>/` by hand would get it wrong,
  // which is the failure `logDir` itself was added for (`logPath` once advertised `w-2.log` while the
  // output was in `w-2-default.log`).
  //
  // It lives in `help(workers.<name>)` because it is decided at mount time and never changes: static, so
  // documentation rather than state, which is the rule that keeps `help` from becoming a listing verb.
  //
  // Two halves, and the second is what makes it more than a string test: the path is REPORTED BY THE
  // HARNESS (`/mcp/mount` -> `McpLayer.logDir` -> the connection that holds it), and the folder it names
  // has to exist with the server's stderr in it. A mutant that drops the plumbing and lets the repl derive
  // a plausible path fails the second half.
  const workdir = await scratchDir("loom-mcp-logdir-");
  const session = await Session.open({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "probe",
    workdir,
    provider: "scripted:" + await scriptFile(workdir, [
      {
        tool: "repl_run",
        args: {
          code: `await startWorker.mcp("mini", "deno", ["run", "-A", "${SERVER}"]);
                 return help(workers.mini);`,
        },
      },
      { final: "done" },
    ]),
    rolloutTtlSec: 60,
  });
  try {
    const saw = agentSaw((await session.rollout.run()).transcript);
    assertStringIncludes(saw, "workers.mini (mcp): add", "the surface, and its kind");
    assertStringIncludes(saw, "log folder: ", "and WHERE its output goes — the handle is gone");
    // The path itself, out of what the agent was told, and then off the disk.
    const dir = saw.match(/log folder: (\S+)/)?.[1];
    assert(dir, "no log folder in help(workers.mini): " + saw);
    assertStringIncludes(dir!, join("mcp", "mini"), "the run layout, not a path someone invented");
    assert((await Deno.stat(dir!)).isDirectory, `${dir} must exist: it is where the stderr goes`);
  } finally {
    await session.close();
  }
});
Deno.test("mcp: help(startWorker) names EVERY verb, and the mcp one describes MCP", async () => {
  // This text is not decoration: it is what an agent reads to decide what is possible. It described
  // only the module form ("path to a .ts/.js module"), and a previous run concluded from it — and
  // wrote into a library entry — that startWorker could not reach an MCP server at all, then hand-rolled
  // an MCP stdio client to work around a feature that existed. The surface advertised must equal the
  // surface held, and help IS the advertisement.
  const workdir = await scratchDir("loom-help-");
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "probe",
    workdir,
    provider: new ScriptedProvider([
      { tool: "repl_run", args: { code: "return help(startWorker)" } },
      { tool: "repl_run", args: { code: "return help(startWorker.mcp)" } },
      { final: "done" },
    ]),
    rolloutTtlSec: ttlFloor(30),
  });
  try {
    const saw = agentSaw((await rollout.run()).transcript);
    // help on the NAMESPACE lists both verbs, so neither kind of mount is discoverable only by guessing.
    assertStringIncludes(saw, "loadTools(name, path)");
    assertStringIncludes(saw, "startWorker.mcp(name, command");
    // ...including `del`, which is the whole reason it moved under `mount`: the verb that undoes a mount
    // is discovered from the same help() call as the ones that make one, instead of from a name at the
    // `tools` level that nothing pointed at.
    assertStringIncludes(
      saw,
      "stopWorker(name)",
      "the verb that undoes a mount is listed with them",
    );
    // ...and the mcp verb's own spec says what it reaches and what to pass.
    assertStringIncludes(saw, "MCP server");
    assertStringIncludes(saw, "command");
    assertStringIncludes(saw, "https://");
    // The things a reader has to know to get from "none mounted" to a working tool. Not a config file:
    // that route is deleted, and pointing at it is what sent a previous run hunting for a declaration.
    assertStringIncludes(saw, "library");
    assert(
      !saw.includes("mcp.json"),
      "help must not name a config file that no longer does anything",
    );
  } finally {
    await rollout.close();
  }
});

Deno.test("caps: --no-repl-sh stops execution, and the repl's network is UNRESTRICTED", async () => {
  // The pair of facts the docs state, tested together because the POINT is the contrast. There is one
  // capability flag and it is a boundary: `allowSh`. The network is not a flag at all, so
  // **the repl gets a plain `--allow-net`**, and a `fetch` to an arbitrary host succeeds even in the
  // most restricted run loom can still produce.
  //
  // That second half is this test's reason to exist. A narrowing to
  // `--allow-net=127.0.0.1:<bridge port>` — the shape a per-port grant would take — makes THIS fetch, a
  // live listener on a different loopback port, fail with `NotCapable`. Asserting the permission through a real fetch
  // rather than by reading the argv is deliberate: argv is a copy of the rule, and the OS is the rule.
  //
  // Stating a capability in prose and not testing it is how the `allowSh` comment came to describe a
  // check nobody had written; the same applies to a capability whose flag was just deleted.
  const workdir = await scratchDir("loom-caps-");
  // A server that IS listening, so a REACHED is a real round trip and a refusal can only be the
  // sandbox rather than a dead port.
  const live = Deno.serve({ port: 0, onListen: () => {} }, () => new Response("ok"));
  const target = `http://127.0.0.1:${(live.addr as Deno.NetAddr).port}/`;
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "probe",
    workdir,
    allowSh: false,
    provider: new ScriptedProvider([
      {
        tool: "repl_run",
        args: {
          code: `const TARGET = ${JSON.stringify(target)};
            // A LIVE listener, passed in: the assertion is now that the fetch SUCCEEDS, so a dead
            // port would fail this test with a TypeError rather than prove anything. (While this
            // asserted a DENIAL, the same dead port would have passed it with the permission check
            // never running — the reason the listener was put here in the first place.)
            // The BODY is read, not just the promise: that is the difference between a permission
            // that was granted and a round trip that actually happened.
            let fetched = "no attempt";
            try {
              const res = await fetch(TARGET);
              fetched = "REACHED " + res.status + " " + (await res.text());
            } catch (e) { fetched = "DENIED " + e.name; }
            // Deno defers the run permission to .output(), so CONSTRUCTING is not the check.
            let constructed = "no", executed = "no";
            try {
              const c = new Deno.Command("echo", { args: ["hi"] });
              constructed = "yes";
              await c.output();
              executed = "RAN";
            } catch (e) { if (constructed === "yes") executed = "DENIED " + e.name; }
            return { fetched, constructed, executed, shDefined: typeof sh !== "undefined" };
          `,
        },
      },
      { final: "done" },
    ]),
    rolloutTtlSec: ttlFloor(30),
  });
  try {
    const saw = agentSaw((await rollout.run()).transcript);
    // The removal, witnessed: with subprocesses denied — the strictest run there is — the repl still
    // reaches a host of its choosing. `REACHED` and not a mere absence of "DENIED", because the
    // transcript echoes the code that was run and the code contains both words.
    assertStringIncludes(saw, String.raw`"fetched":"REACHED 200 ok"`);
    // The boundary: a Command object is constructible — which is why "it constructed" must never be
    // reported as a hole — but running it is refused, and `sh` is absent rather than refusing.
    assertStringIncludes(saw, String.raw`"constructed":"yes"`);
    assertStringIncludes(saw, String.raw`"executed":"DENIED NotCapable"`);
    assertStringIncludes(saw, String.raw`"shDefined":false`);
  } finally {
    await rollout.close();
    await live.shutdown();
  }
});

Deno.test("mcp: a worker's FIRST help(workers) says how to START a server, since none is listed", async () => {
  // WHY THIS IS PINNED: an `available:` listing existed because a server an agent could HAVE would
  // otherwise be invisible; with discovery gone there is nothing to list, and what has to survive is the
  // WORKER BEING TOLD how to start one.
  //
  // The reason: a run read `help(workers)`, saw nothing advertised, concluded `startWorker` could not reach
  // MCP, wrote that into a library entry as a dated fact, and hand-rolled a JSON-RPC stdio client to work
  // around a feature it already had. A listing was one mitigation; naming the VERB and pointing at the
  // library is the one that survives, and it does not depend on anything being declared.
  //
  // The system prompt carries the same sentence (rollout_surface_test asserts it there). Both, because
  // they fail differently: the prompt is read once at the start, `help(workers)` is what an agent reaches
  // for at the moment it wants a tool.
  const workdir = await scratchDir("loom-avail-");
  const session = await Session.open({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "probe",
    workdir,
    provider: "scripted:" +
      await scriptFile(workdir, [{ tool: "repl_run", args: { code: "return help(workers)" } }, {
        final: "done",
      }]),
    rolloutTtlSec: 30,
  });
  try {
    const saw = agentSaw((await session.rollout.run()).transcript);
    // Nothing is started, and nothing pretends otherwise...
    assertStringIncludes(saw, "(none started)");
    // ...but the first help(workers) still says an MCP server is possible, how to start one, and where the
    // names live. That is the whole mitigation, on the one call that answers "what can I call here".
    assertStringIncludes(saw, "startWorker.mcp(name, command");
    assertStringIncludes(saw, "MCP server");
    assertStringIncludes(saw, "library");
    // And it must not advertise a list it cannot have: "available:" was the declared-set line.
    assert(
      !saw.includes("available:"),
      "nothing is declared any more, so nothing may be listed as available to start",
    );
  } finally {
    await session.close();
  }
});

Deno.test("mcp: the handshake is bounded, and a failed mount leaves no child", async () => {
  // Measured before this deadline existed, and the two transports failed differently:
  //   a live-but-mute command (`sh -c "exec sleep 200"`) took 60s — the SDK's own request timeout
  //   an http endpoint that accepts and never answers was UNBOUNDED: still blocked at 417s, and the
  //   repl running it had to be killed
  // Both read as loom being wedged rather than as a bad argument, which is the whole failure this
  // bounds. The SHIPPED deadline, on a frozen clock that moves only once the child exists.
  const bridge = { mount: () => {}, unmount: () => {} } as unknown as ToolBridge;
  // A DURATION NOBODY ELSE IS SLEEPING FOR. `sleep 200` is how everyone waits, so the scan below used to match
  // any neighbouring agent's `sleep 200` and report a leak this mount never had — the same defect that failed
  // a gate on `seq 1 60` (`tests/spawned.ts`, `processesMatching`). The seconds are the only place an identity
  // can go, because macOS `sleep` takes no second argument.
  const secs = await unusedSleepSeconds(20_000, 9_000);
  const time = new FakeTime();
  try {
    const mount = track(
      mountMcpServer(bridge, "mute", { command: "sh", args: ["-c", `exec sleep ${secs}`] }, {
        owner: UNOWNED,
      }),
    );
    // The deadline's timer is set before the connect spawns, so a child that exists means it is running.
    await until(async () => mount.done || (await processesMatching(`sleep ${secs}`)).length > 0);
    // It must fail BECAUSE of the deadline, not eventually for some other reason. The failed mount then
    // closes its child on this clock too, so WHEN it settles includes the close ladder; which bound fired
    // is read off the error instead, which carries the number it was handed.
    // A failed mount settles only after its close ladder, so `mount.done` cannot say the deadline fired
    // early. The child can: the ladder SIGTERMs it one 2s rung after a firing, so a deadline that fires
    // more than 2s early is caught here.
    await advance(time, HANDSHAKE_MS - 1);
    assert(
      (await processesMatching(`sleep ${secs}`)).length > 0,
      "the handshake was given up on BEFORE its deadline: its child is gone",
    );
    await time.tickAsync(1);
    await drive(time, mount);
    assert(mount.err, `the deadline did not bound it: the mount was still waiting`);
    assertStringIncludes(mount.err.message, "did not respond within");
    assert(
      mount.err instanceof TurnDeadlineError,
      "not the handshake's deadline: " + mount.err.message,
    );
    assertEquals(mount.err.ms, HANDSHAKE_MS, "the deadline that fired is not HANDSHAKE_MS");
  } finally {
    time.restore();
  }
  // And the child must be gone: `connect` never returned, so no McpConnection exists for the caller
  // to close, and nothing else holds a reference. Measured before the fix: the process survived the
  // failed mount for the rest of the session, invisible to every listing since a server is not a
  // worker. Polled, because reaping is not synchronous with the throw.
  // MATCHED ON THIS RUN'S OWN DURATION, and not restricted to our surviving tree: `exec sleep` REPLACES the
  // shell, and a child that outlives the process that spawned it is reparented to init — which is precisely
  // the leak being asserted about, so a tree-only scan would be blind to it.
  const left = async () => await processesMatching(`sleep ${secs}`);
  const by = Date.now() + 5_000;
  while (Date.now() < by && (await left()).length > 0) await new Promise((r) => setTimeout(r, 50));
  const survivors = await left();
  assertEquals(
    survivors.length,
    0,
    "a timed-out mount left its child process running:\n" + describeProcs(survivors),
  );
});

Deno.test("mcp: a good server still mounts immediately", async () => {
  // The other half of a deadline: it must not slow down or break the happy path. Measured at 29ms
  // against a 15s bound, so the margin is three orders of magnitude — but a mutant that inverts the
  // race would show up here rather than in the test above.
  const bridge = { mount: () => {}, unmount: () => {} } as unknown as ToolBridge;
  const conn = await mountMcpServer(bridge, "good", {
    command: "deno",
    args: ["run", "-A", SERVER],
  }, { owner: UNOWNED });
  try {
    assert((await conn.listTools()).length > 0, "a real server must hand over its tools");
  } finally {
    await conn.close();
  }
});

Deno.test("mcp: the DEFAULT handshake bound is short enough to read as an error", () => {
  // The deadline tests run whatever `HANDSHAKE_MS` is, so without this its VALUE is unasserted — a mutant
  // raising it to 600_000 once kept the whole suite green while restoring the behaviour this commit exists
  // to fix. Found by mutation testing, which is the only way that gap shows up.
  //
  // The bound is on a MISTAKE, not on a slow server: `initialize` is a local process or one network
  // round trip, never model inference. So the range is generous below and firm above — long enough
  // that a loaded machine starting a heavy server is not cut off, short enough that a human reads it
  // as "that argument was wrong" instead of "loom is hung".
  assert(HANDSHAKE_MS >= 5_000, `too tight for a slow-starting server: ${HANDSHAKE_MS}ms`);
  assert(HANDSHAKE_MS <= 30_000, `long enough to read as a hang: ${HANDSHAKE_MS}ms`);
});

Deno.test("mcp: a url that REFUSES the handshake is reported, with no second transport tried", async () => {
  // With no SSE fallback the refusal it would have swallowed has to be reported WELL, so this pins the
  // report. An endpoint answering the handshake POST with 405 is what a plain web server does, and what a
  // server speaking only the deprecated HTTP+SSE transport does. It also pins the fallback's ABSENCE: with
  // one, this failure arrives as whatever the SSE attempt threw, after a second handshake. A suite cannot
  // see 15 wasted seconds; it can see the wording and the clock.
  const refuser = Deno.serve(
    { port: 0, onListen: () => {} },
    () => new Response("nope", { status: 405 }),
  );
  const url = `http://127.0.0.1:${(refuser.addr as Deno.NetAddr).port}/mcp`;
  const bridge = { mount: () => {}, unmount: () => {} } as unknown as ToolBridge;
  try {
    const t0 = Date.now();
    const err = await assertRejects(
      () => mountMcpServer(bridge, "refuser", { url }, { owner: UNOWNED }),
      Error,
      "the Streamable HTTP handshake was refused",
    );
    // Actionable, not merely accurate: the reader is told which two causes to choose between.
    assertStringIncludes(err.message, "not an MCP endpoint");
    assertStringIncludes(err.message, "proxy");
    // NOT the deadline's wording. A refusal is an ANSWER, and reporting it as a timeout sends the
    // reader after a network problem that does not exist — the distinction `mcp.ts` now makes with
    // `instanceof TurnDeadlineError` instead of a regex over this very string.
    assert(
      !err.message.includes("did not respond within"),
      `a refusal must not be reported as a deadline: ${err.message}`,
    );
    // One handshake, not two: a refusal is immediate, so anything near 2s means something waited.
    assert(Date.now() - t0 < 2_000, `the refusal was not immediate: ${Date.now() - t0}ms`);
  } finally {
    await refuser.shutdown();
  }
});

Deno.test("stopWorker: a SERVER comes off, loaded code does not, and twice is harmless", async () => {
  // The verb had NO behavioural coverage before this: a grep for it found the help text, the reserved-name
  // list and the prompt, and nothing that ever called it. So the commit that renamed it is also where the
  // test that it WORKS got written — from agent code, against a real stdio server.
  //
  // REWRITTEN BY `tracking:tools-and-workers-split`, and the change is a claim, not a spelling: this verb
  // used to take a module too, and dropping one took its NAME while its timers, sockets and children kept
  // running — a call that reported success for something it had not done. There is no stop for loaded code
  // now, so the assertion is the opposite: `stopWorker("pdf")` answers `false` and `tools.pdf` is still
  // callable afterwards. `repl_stop` is what reclaims what it holds.
  //
  // The return value is the rest of what is worth pinning. `true` when there was something, `false` when
  // there was not: an agent that cannot tell "already gone" from "failed" spends a turn deciding, and
  // dropping the same name twice is exactly what a retry does. The server half is also the half a repl-side
  // delete cannot do on its own — a server is a child process — so `mountedServers` is checked at the
  // harness end, where the client actually closes.
  const workdir = await scratchDir("loom-mount-del-");
  await Deno.writeTextFile(join(workdir, "tool.ts"), "export const greet = () => 'hi';");
  const session = await Session.open({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "probe",
    workdir,
    provider: "scripted:" + await scriptFile(workdir, [
      {
        tool: "repl_run",
        args: {
          code: `const mod = await loadTools("pdf", "tool.ts");
                 const srv = await startWorker.mcp("mini", "deno", ["run", "-A", "${SERVER}"]);
                 return { mod, srv: srv.includes("add"), sum: (await workers.mini.add({ a: 1, b: 2 })).text };`,
        },
      },
      // A LATER exec, so this is the verb dropping things that survived into a new one rather than
      // unwinding something built in the same call.
      {
        tool: "repl_run",
        args: {
          code: `const out = { mod: await stopWorker("pdf"), srv: await stopWorker("mini") };
                 out.ns = typeof tools.pdf + "," + typeof workers.mini;
                 out.stillCallable = tools.pdf.greet();
                 out.again = [await stopWorker("pdf"), await stopWorker("mini")].join(",");
                 out.never = await stopWorker("never-started");
                 out.listed = help(workers);
                 out.loaded = help(tools).split(String.fromCharCode(10))[0];
                 return out;`,
        },
      },
      { final: "done" },
    ]),
    rolloutTtlSec: 60,
  });
  try {
    const result = await session.rollout.run();
    const saw = agentSaw(result.transcript);
    // Both kinds mounted and working first: a test where nothing was ever there cannot fail.
    assertStringIncludes(saw, '"mod":"tools.pdf: 1 tool', "the module's report");
    assertStringIncludes(saw, '"sum":"3"');
    // The SERVER comes off, and the verb reports that there WAS something.
    assertStringIncludes(saw, '"srv":true');
    // Loaded code does not, and this is the claim that replaced the old one: no worker holds that name, so
    // the honest answer is `false` rather than a success that unloads nothing.
    assertStringIncludes(
      saw,
      '"mod":false',
      "stopWorker must not pretend to unload code: there is nothing of that name to stop",
    );
    assertStringIncludes(
      saw,
      '"ns":"object,undefined"',
      "the worker namespace goes; tools.pdf stays exactly where it was",
    );
    assertStringIncludes(saw, '"stillCallable":"hi"', "and is still callable after the call");
    assertStringIncludes(saw, '"again":"false,false"', "twice is harmless: false, not a throw");
    assertStringIncludes(saw, '"never":false', "and so is a name that was never started");
    assertStringIncludes(
      saw,
      "workers: (none started)",
      "help(workers) must agree that no worker is left",
    );
    assertStringIncludes(
      saw,
      '"loaded":"tools.pdf: 1 export"',
      "while help(tools) still lists what this repl loaded",
    );
    assertEquals(session.mountedServers, [], "the connection must be CLOSED, not merely hidden");
    // A LIVE server stopped by name says `stopped`, ONCE — the way `Worker.stop()` makes a shell worker
    // say it — and the second, harmless stop says nothing more.
    assertEquals(
      mcpNotices(result.transcript),
      ["[loom] mcp:mini stopped"],
      "one stopped notice for the one live server stopped",
    );
  } finally {
    await session.close();
    await Deno.remove(workdir, { recursive: true });
  }
});

/** The `[loom] mcp:<name> …` notices an agent was sent, header line only, in order. */
// deno-lint-ignore no-explicit-any
function mcpNotices(transcript: any[]): string[] {
  return transcript
    .filter((m) => m.role === "user" && Array.isArray(m.content))
    .map((m) => String(m.content[0]?.text ?? "").split("\n")[0])
    .filter((t) => t.startsWith("[loom] mcp:"));
}

Deno.test("mcp: a server that EXITS on its own tells its owner once, frees its slot, and keeps its record", async () => {
  // Measured on main before this (2026-09-29), a server that handshakes and then exits — clean or crash:
  // no message reached the agent; `status` did not exist on it; help(workers) still called it `mcp`; a
  // call failed only then, with `Not connected`; and its process-budget slot stayed taken until
  // stopWorker. Each of those is one assertion below. The fixture exits 0.3s after the tool listing, so
  // both servers are MOUNTED (a mount that fails is its own, older story) and then die by themselves.
  const workdir = await scratchDir("loom-mcp-exit-");
  const mount = (n: string, code: number) =>
    `await startWorker.mcp("${n}", "deno", ["run", "-A", "${SERVER}", "--exit-after-list", "${code}"]);`;
  const session = await Session.open({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "probe",
    workdir,
    provider: "scripted:" + await scriptFile(workdir, [
      // A BASELINE turn, before anything is mounted: the repl alone, which is the number the exits
      // below have to come back to. See THE SLOT.
      { tool: "repl_run", args: { code: 'return "READY";' } },
      {
        tool: "repl_run",
        args: { code: mount("clean", 0) + mount("crash", 3) + 'return "MOUNTED";' },
      },
      {
        tool: "repl_run",
        args: {
          code: "await new Promise((r) => setTimeout(r, 1500));\n" +
            "let call; try { await workers.crash.add({ a: 1, b: 2 }); call = 'ANSWERED'; }\n" +
            "catch (e) { call = e.message; }\n" +
            "return { st: [await workers.clean.status(), await workers.crash.status()], call,\n" +
            "  inv: help(workers), one: help(workers.crash) };",
        },
      },
      {
        tool: "repl_run",
        args: {
          code:
            'const h = workers.crash; const out = [await stopWorker("clean"), await stopWorker("crash")];\n' +
            "return { out, after: await h.status(), left: typeof workers.crash };",
        },
      },
      { final: "done" },
    ]),
    rolloutTtlSec: 60,
  });
  try {
    const result = await session.rollout.run();
    const saw = agentSaw(result.transcript);
    assertStringIncludes(saw, "MOUNTED", "both servers mounted before they exited");
    // ONE notice each, in the handoff shape a shell worker uses (`[loom] shell:x exited code=0`), and no
    // `stopped` for either when stopWorker then drops the record: they had already said they ended.
    assertEquals(
      mcpNotices(result.transcript).sort(),
      ["[loom] mcp:clean exited code=0", "[loom] mcp:crash failed code=3"],
      "exactly one exit notice per server: " + saw,
    );
    assertStringIncludes(saw, '"st":["exited","failed"]', "status() answers how each ended");
    assertStringIncludes(
      saw,
      "workers.clean: mcp (exited code=0)",
      "help(workers) lists it as ended",
    );
    assertStringIncludes(saw, "workers.crash: mcp (failed code=3)");
    assertStringIncludes(saw, "log folder: ", "the record still names where its stderr went");
    assertStringIncludes(
      saw,
      "workers.crash.status() is its live state",
      "and its help names status()",
    );
    assertStringIncludes(
      saw,
      'mcp server \\"crash\\" failed (code 3)',
      "a call to a dead server says how it died, not `Not connected`",
    );
    // THE SLOT. Each result's `[meta]` carries procs_free, and read against the BASELINE turn taken
    // before anything was mounted (`free[0]`) the property is: with both servers dead the budget is
    // where it stood before either existed, and `stopWorker` then frees nothing more.
    //
    // NOT a `+2` delta across the mount turn, which the Deno peer breaks:
    // a server exits 0.3s after its OWN tool listing, so a mount turn slow enough for that exit to land
    // inside it — the Deno peer starts ~200ms slower, and the second mount is spawned inside the same
    // turn — already has one slot back when its meta is written, and a genuine release then reads as
    // half of one. Both peers satisfy the absolute form.
    // `meta` is a field beside a tool result's content (`providers/tool_meta.ts`), not part of it.
    // deno-lint-ignore no-explicit-any
    const free = (result.transcript as any[]).filter((m) => m.role === "tool" && m.meta)
      .map((m) => Number(m.meta.procs_free));
    assertEquals(free[2], free[0], "both exited servers' slots are back at the exit: " + free);
    assertEquals(
      free[3],
      free[2],
      "and stopWorker frees nothing more — the slots were already back: " + free,
    );
    assertStringIncludes(saw, "workers.clean (mcp) removed", "stopWorker still drops the record");
    assertStringIncludes(
      saw,
      '"after":"stopped"',
      "a held handle reads stopped once it is dropped",
    );
    assertStringIncludes(saw, '"left":"undefined"');
    assertEquals(session.mountedServers, [], "and the records are gone from the harness");
  } finally {
    await session.close();
    await Deno.remove(workdir, { recursive: true });
  }
});

Deno.test("mcp: loom's OWN close is not an exit — onExit fires for a server that dies, never for a stop", async () => {
  // The event is the SDK's documented `Client.onclose`, which fires for ANY close — measured firing for
  // our own `close()` as well as a server exiting 0 or 3. So a stop has to be told apart by loom:
  // `close()` marks the connection first. The Session also drops a stopped server's record before
  // closing it, which hides this rule from the end-to-end test above; this pins it at the connection.
  const bridge = { mount: () => {}, unmount: () => {} } as unknown as ToolBridge;
  const exits: string[] = [];
  const onExit = (e: { status: string; code: number }) => exits.push(`${e.status} ${e.code}`);
  const live = await mountMcpServer(bridge, "live", {
    command: "deno",
    args: ["run", "-A", SERVER],
  }, { owner: UNOWNED, onExit });
  await live.close();
  const dying = await mountMcpServer(
    bridge,
    "dying",
    { command: "deno", args: ["run", "-A", SERVER, "--exit-after-list", "7"] },
    { owner: UNOWNED, onExit },
  );
  try {
    for (let i = 0; i < 40 && !exits.length; i++) await new Promise((r) => setTimeout(r, 50));
    assertEquals(exits, ["failed 7"], "only the server that died by itself, with its own code");
    assertEquals(dying.ended?.code, 7);
    assertEquals(live.ended, undefined, "a closed connection records no exit");
  } finally {
    await dying.close();
  }
});

Deno.test("mcp: closing a server kills its whole process TREE, not just the pid it spawned", async () => {
  // The third kill path, which had no walk. `client.close()` SIGTERMs then SIGKILLs the process the
  // transport spawned; anything that process started is reparented to init and keeps running. That is
  // not a corner case — a real MCP server is commonly a SHELL WRAPPER (measured: slack-mcp execs aim,
  // which spawns the real node server, and nine orphans accumulated across three versions in one
  // session), and the worker design makes closes routine rather than rare.
  //
  // The fixture is that shape exactly: a wrapper that starts a helper, records its pid, and then EXECS
  // the real server — so the helper is a DESCENDANT of the pid the transport knows about, and the
  // transport cannot reach it. Pid identity is the assertion, the same evidence the merged
  // leaked-repl-subprocess-trees bug was closed on, and it needs no pgrep pattern: the wrapper tells us
  // the pid, so nothing here can match a neighbouring test file's children (the whole suite shares one
  // process under --parallel).
  //
  // The helper redirects its own output to /dev/null so it does not hold the server's stdout pipe open:
  // otherwise the SDK's close waits out two 2s races before SIGKILL, and this test would pay 4s to
  // measure nothing about the tree.
  const dir = await scratchDir("loom-mcp-tree-");
  const pidFile = join(dir, "helper.pid");
  const wrapper = join(dir, "wrapper.sh");
  await Deno.writeTextFile(
    wrapper,
    "#!/bin/sh\n" +
      "sleep 3671 >/dev/null 2>&1 &\n" +
      "echo $! > " + pidFile + "\n" +
      "exec deno run -A " + SERVER + "\n",
  );
  // THE KERNEL ANSWERS ABOUT ONE PID; `ps` IS A TABLE THAT FAILS UNDER THE SUITE'S OWN LOAD (2026-11-09: this
  // line red as `helper N must be running before the close` while the helper was running - the same class the
  // prune and close fixes came from tonight). Signal 0 alone: a `ps` fallback after it could only turn a
  // dead pid into "alive".
  const alive = (pid: number): Promise<boolean> => Promise.resolve(pidAlive(pid));
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "probe",
    workdir: dir,
    provider: new ScriptedProvider([{ final: "done" }]),
    rolloutTtlSec: ttlFloor(30),
  });
  const conn = await mountMcpServer(rollout.bridge, "wrapped", { command: "sh", args: [wrapper] }, {
    owner: UNOWNED,
  });
  let helper = 0;
  try {
    // The wrapper writes the pid before it execs, so the handshake already implies the file — bounded
    // anyway, and the bound names the cause, because a missing file here reads as a hung close later.
    for (let i = 0; i < 50 && !helper; i++) {
      helper = Number(await Deno.readTextFile(pidFile).catch(() => "0"));
      if (!helper) await new Promise((r) => setTimeout(r, 100));
    }
    assert(
      helper > 0,
      "the wrapper never recorded a helper pid within 5s — did sh or deno not run?",
    );
    // The positive control: without this, a dead-on-arrival helper would pass the real assertion below
    // while proving nothing was walked.
    assert(await alive(helper), `helper ${helper} must be running before the close`);
    // And it must sit BELOW the server rather than beside it: its parent is the pid the transport
    // spawned, not this test process. Without this the test could pass on a helper nothing had to walk
    // to find.
    const ppid = Number(
      new TextDecoder().decode(
        (await new Deno.Command("ps", {
          args: ["-o", "ppid=", "-p", String(helper)],
          stdout: "piped",
          stderr: "null",
        }).output()).stdout,
      ).trim(),
    );
    assert(
      ppid !== Deno.pid,
      `the helper must be a descendant of the mounted server, but its parent is the test process`,
    );
  } finally {
    await conn.close();
  }
  try {
    // SIGKILL is asynchronous in the reaping, so poll — bounded, and the message says what a survivor
    // means. Before the descendant walk this stayed alive for the rest of the session.
    let gone = false;
    for (let i = 0; i < 50 && !gone; i++) {
      gone = !(await alive(helper));
      if (!gone) await new Promise((r) => setTimeout(r, 100));
    }
    assert(
      gone,
      `helper ${helper} survived the close: McpConnection.close() killed the pid it spawned and` +
        ` nothing below it`,
    );
  } finally {
    try {
      Deno.kill(helper, "SIGKILL");
    } catch { /* already dead, which is the point of the test */ }
    await rollout.close();
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("tools and workers: one name lives in BOTH roots, and only worker-over-worker is refused", async () => {
  const workdir = await scratchDir("loom-two-roots-");
  await Deno.writeTextFile(join(workdir, "tool.ts"), "export const greet = () => 'hi';");
  const session = await Session.open({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "probe",
    workdir,
    provider: "scripted:" + await scriptFile(workdir, [
      {
        tool: "repl_run",
        args: {
          code: `const out = {};
                 await startWorker.mcp("x", "deno", ["run", "-A", "${SERVER}"]);
                 out.loaded = (await loadTools("x", "tool.ts")).includes("x.greet");
                 out.serverIntact = Object.keys(workers.x).sort().join(",");
                 out.callable = (await workers.x.add({ a: 1, b: 2 })).text;
                 out.toolsIntact = tools.x.greet();
                 out.stopped = await stopWorker("x");
                 out.afterStop = typeof workers.x + ":" + tools.x.greet();
                 await loadTools("m", "tool.ts");
                 await startWorker.mcp("m", "deno", ["run", "-A", "${SERVER}"]);
                 out.serverOverTools = Object.keys(workers.m).length + ":" + tools.m.greet();
                 try { await startWorker.shell("m", "sleep 30"); out.overLive = "STARTED" }
                 catch (e) { out.overLive = "refused: " + e.message.slice(0, 260) }
                 return out;`,
        },
      },
      { final: "done" },
    ]),
    rolloutTtlSec: 60,
  });
  try {
    const saw = agentSaw((await session.rollout.run()).transcript);
    // The two roots do not compete: loading over a live worker's name is not even a question to refuse.
    assertStringIncludes(
      saw,
      '"loaded":true',
      "loading a name a WORKER holds must simply work: " + saw,
    );
    assertStringIncludes(
      saw,
      '"serverIntact":"add,chart,chart_file,report,rows,shout"',
      "and it must not touch the worker namespace — no merge, no half-merge",
    );
    assertStringIncludes(saw, '"callable":"3"', "the server is still callable");
    assertStringIncludes(
      saw,
      '"toolsIntact":"hi"',
      "and so is the loaded code, under its own root",
    );
    // THE ASSERTION A RE-MERGE WOULD BREAK: stopping the worker is not an event for loaded code. The
    // report names the tools that came off, which is also how we know it stopped the SERVER and not the
    // namespace they share a name with.
    assertStringIncludes(saw, '"stopped":"workers.x (mcp) removed');
    assertStringIncludes(
      saw,
      '"afterStop":"undefined:hi"',
      "stopping the worker takes the worker only: tools.x is code in this repl and has no stop",
    );
    // The other direction of the same property, and the one that used to be refused with "already a local
    // module": a name loaded code holds is no claim on a worker name.
    assertStringIncludes(
      saw,
      '"serverOverTools":"6:hi"',
      "a worker may take a name tools.* holds, and neither surface loses anything: " + saw,
    );
    // ...while worker over LIVE worker is still refused, which is the collision that remains.
    assert(!saw.includes("STARTED"), `a live worker must never be replaced silently: ${saw}`);
    assertStringIncludes(
      saw,
      "already an MCP server",
      "the refusal names which owner holds the name",
    );
    assertStringIncludes(
      saw,
      "Stop it first with stopWorker",
      "and names the way out, since one exists",
    );
  } finally {
    await session.close();
    await Deno.remove(workdir, { recursive: true });
  }
});

/**
 * A LIVE NAME IS REFUSED, per kind — the claim the `name` describes make, now that they make different ones.
 *
 * Found by printing `help(startWorker.mcp)`: `name` said "a remount replaces it", copied from the module verb
 * where it is TRUE. For `mcp` it was false in the direction that loses data — an agent believing it can swap
 * a server by mounting over it gets an exception, or catches it and keeps calling a stale surface it thinks
 * it upgraded. Measured before the fix: a second `startWorker.mcp("probe", …)` threw `mcp server "probe" is
 * already connected` while `workers.probe` still held the FIRST server five tools, untouched.
 *
 * The rule behind the asymmetry is the one the design states: replacing something with NO STATE is a
 * RELOAD, replacing something with a PROCESS is a KILL, and a kill must be asked for. So both halves are
 * asserted here — refused for the process kinds, reloaded for a module — because a behaviour CLAIM with no
 * assertion is exactly how that string came to rot.
 *
 * `agent` is the fourth kind and reaches the same harness check as `shell` (`Rollout#spawn` refuses a name
 * held by a live worker, asserted in `rollout_surface_test.ts`). It is not spawned here because a sub-agent
 * would take steps from the SHARED scripted provider, which is a race rather than a test.
 */
Deno.test("startWorker: a live name is REFUSED for a process kind, and RELOADED for a module", async () => {
  const workdir = await scratchDir("loom-remount-");
  await Deno.writeTextFile(join(workdir, "tool.ts"), "export const greet = () => 'hi';");
  const session = await Session.open({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "probe",
    workdir,
    provider: "scripted:" + await scriptFile(workdir, [
      {
        tool: "repl_run",
        args: {
          code: `const out = {};
                 await startWorker.mcp("probe", "deno", ["run", "-A", "${SERVER}"]);
                 out.tools1 = Object.keys(workers.probe).sort().join(",");
                 try { await startWorker.mcp("probe", "deno", ["run", "-A", "${SERVER}"]); out.mcp = "REPLACED" }
                 catch (e) { out.mcp = "refused: " + e.message }
                 out.tools2 = Object.keys(workers.probe).sort().join(",");
                 out.callable = (await workers.probe.add({ a: 1, b: 2 })).text;
                 await startWorker.shell("tail", "sleep 5");
                 try { await startWorker.shell("tail", "sleep 5"); out.shell = "REPLACED" }
                 catch (e) { out.shell = "refused: " + e.message.slice(0, 120) }
                 await stopWorker("tail");
                 await loadTools("m", "tool.ts");
                 out.module = (await loadTools("m", "tool.ts")).includes("m.greet")
                   ? "reloaded"
                   : "LOST";
                 out.helpMcp = help(startWorker.mcp).includes("REFUSED") &&
                   !help(startWorker.mcp).includes("remount replaces");
                 out.helpMod = help(loadTools).includes("replaces the HANDLE");
                 return out;`,
        },
      },
      { final: "done" },
    ]),
    rolloutTtlSec: 60,
  });
  try {
    const saw = agentSaw((await session.rollout.run()).transcript);
    assert(!saw.includes("REPLACED"), `a live app must never be replaced silently: ${saw}`);
    // The refusal an agent reads, and the server it still has.
    assertStringIncludes(saw, "already connected", "an mcp remount is refused, not applied");
    assertStringIncludes(
      saw,
      '"tools2":"add,chart,chart_file,report,rows,shout"',
      "and the first server is intact — a refused remount is not a partial one",
    );
    assertStringIncludes(saw, '"callable":"3"', "still the SAME server, still answering");
    // A shell worker is a process too, so its name is refused on the same rule.
    // The MESSAGE, not merely a throw, because the two process kinds refuse at DIFFERENT ends and only
    // the message says which: `mcp` at the session ("already connected"), `shell` at the harness's
    // live-worker clash — `freeStaleApp` deliberately does not check a stdin app's name (js_repl.ts
    // "A stdin app's name is NOT checked here"), since only the harness knows whether one has finished.
    // Measured here rather than assumed: an earlier version of this assertion expected the repl-side
    // wording and failed, which is how the comment above got the right end.
    assertStringIncludes(saw, '"shell":"refused:', "a live shell worker must not be started over");
    assertStringIncludes(
      saw,
      "in use by a live worker",
      "and the refusal is the harness live-name clash, which is what makes a KILL something you ask for",
    );
    // And the kind with no process keeps the edit-then-mount-again loop, which is what makes the two
    // describes different sentences rather than one copied one.
    assertStringIncludes(saw, '"module":"reloaded"', "a module remount is a RELOAD, not a refusal");
    // The refusal cost no subprocess: it happens before anything is spawned.
    assertEquals(session.mountedServers, ["probe"], "a refused mcp mount must spawn nothing");
    // And the surface Xiaohu was reading when he found this: `help(startWorker.<kind>)`. The two `name`
    // describes must say DIFFERENT things, because the two kinds DO different things — a copied
    // "a remount replaces it" is the defect, so its absence is pinned alongside the new claim.
    assertStringIncludes(
      saw,
      '"helpMcp":true',
      "help(startWorker.mcp) must say a remount is REFUSED",
    );
    // The word was "RELOADS" until 2026-09-23. A remount re-reads the file and replaces the HANDLE, and
    // the OLD INSTANCE STAYS RESIDENT with its state, its timers and anything it spawned — JS has no
    // unload — so a remount of a module that spawned a child leaves two. "Reload" said the opposite to
    // the one reader who matters. The BEHAVIOUR asserted above is unchanged: the remount still succeeds
    // and still reports the surface.
    assertStringIncludes(
      saw,
      '"helpMod":true',
      "and help(loadTools) that a remount replaces the HANDLE",
    );
  } finally {
    await session.close();
    await Deno.remove(workdir, { recursive: true });
  }
});
/**
 * THE BYPASS PATH, which used to be how two owners got onto one name — and cannot be any more.
 *
 * `checkName` is ADVISORY and says so: agent code can reach the repl's own `call` (`js/wire.ts`, the same
 * module instance the repl loaded, reached through `Deno.mainModule` because the child runs from its
 * process's SNAPSHOT of the sources, `repl/child_snapshot.ts` — the credential is no longer in the environment,
 * so this is the way round now; tracking:repl-protocol-shares-stdio) and POST `/mcp/mount` directly, and `Session.#mountServer` cannot consult the repl modules
 * it knows nothing about. That is how the collision stayed reachable when one namespace held both kinds,
 * and it is why the old stop verb asked BOTH owners: measured before the fix, it answered `true` while the
 * server stayed connected and its child ran on.
 *
 * `tracking:tools-and-workers-split` makes the state unreachable rather than handled. Loaded code lives in
 * `tools.*`, so the server this bypass mounts lands in `workers.*` beside it and the two never share an
 * object — no merge to detect, and nothing for the stop verb to ask twice. This test drives the bypass
 * anyway, because a structural claim is worth asserting through the one path that used to break it.
 */
Deno.test("mcp: even the bridge BYPASS cannot merge a server into loaded code", async () => {
  const workdir = await scratchDir("loom-bypass-");
  await Deno.writeTextFile(join(workdir, "tool.ts"), "export const greet = () => 'hi';");
  const session = await Session.open({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "probe",
    workdir,
    provider: "scripted:" + await scriptFile(workdir, [
      {
        tool: "repl_run",
        args: {
          code: `await loadTools("y", "tool.ts");
                 const { call } = await import(new URL("./js/wire.ts", Deno.mainModule).href);
                 const res = await call("/mcp/mount", {
                   name: "y",
                   spec: { command: "deno", args: ["run", "-A", "${SERVER}"] },
                 });
                 return { posted: res.ok, mod: typeof tools.y.greet };`,
        },
      },
      // A LATER exec, so the harness catalogue push has been drained and `workers.y` really does hold the
      // server — which is the state under test rather than a race.
      {
        tool: "repl_run",
        args: {
          code: `for (let i = 0; i < 100 && !workers.y?.add; i++) {
                   await new Promise((r) => setTimeout(r, 50));
                 }
                 const out = { server: Object.keys(workers.y).sort().join(",") };
                 out.loaded = Object.keys(tools.y).sort().join(",");
                 out.stopped = await stopWorker("y");
                 out.after = typeof workers.y + ":" + tools.y.greet();
                 return out;`,
        },
      },
      { final: "done" },
    ]),
    rolloutTtlSec: 60,
  });
  try {
    const saw = agentSaw((await session.rollout.run()).transcript);
    assertStringIncludes(saw, '"posted":true', "the bypass mount must have succeeded");
    assertStringIncludes(saw, '"mod":"function"', "and the loaded code must be untouched by it");
    // NO MERGE: each root holds exactly its own, which is the state that used to be one namespace with two
    // owners and no way to tell which half was which.
    assertStringIncludes(
      saw,
      '"server":"add,chart,chart_file,report,rows,shout"',
      "the server namespace holds the server tools and nothing else",
    );
    assertStringIncludes(
      saw,
      '"loaded":"greet"',
      "and the loaded namespace holds the export alone",
    );
    assertStringIncludes(saw, '"stopped":"workers.y (mcp) removed');
    assertStringIncludes(
      saw,
      '"after":"undefined:hi"',
      "stopping takes the worker; the loaded code is still callable, because it was never the same thing",
    );
    // The claim `true` was making, checked at the end that knows: pre-split this was ["y"], with the
    // server connected, its child running, and its tools back under the merged namespace.
    assertEquals(
      session.mountedServers,
      [],
      "the server must be CLOSED, not merely reported dropped",
    );
  } finally {
    await session.close();
    await Deno.remove(workdir, { recursive: true });
  }
});

/**
 * `unloadTools(name)` — the undo for loaded code, and the TRAP that makes it necessary.
 *
 * Xiaohu, 2026-09-24: "For tool unload, Let's build unloadTools(name). It runs dispose() if the module has
 * one." Two designs were ruled out before it and both boundaries are pinned below: loom does not run a
 * cleanup on RELOAD (a reload replaces the handle and runs nothing), and it does not read a `spec` flag or a
 * description to decide WHICH function cleans up — only a function export named `dispose`.
 *
 * MEASURED on the running harness, 2026-09-24, and the reason a hand-rolled unload is not enough:
 *
 *     await loadTools("a", "a.ts")       -> tools.a is an object
 *     tools.a.dispose(); delete tools.a  -> tools.a is undefined     (looks right)
 *     await loadTools("b", "b.ts")       -> tools.a is an OBJECT AGAIN, and callable
 *
 * `buildTools` rebuilds the root from `loadedTools`, which still held `a` — so the delete is silently undone
 * and what comes back is the instance whose `dispose` ALREADY RAN. The second load below is therefore the
 * load-bearing step of this test: a version that only checked `typeof tools.a` immediately after the unload
 * would pass against the broken hand-rolled drop and prove nothing.
 */
Deno.test("unloadTools: dispose runs FIRST, and a LATER load does not bring the namespace back", async () => {
  const workdir = await scratchDir("loom-unload-");
  const marker = join(workdir, "order.txt");
  // The fixture records what the WORLD looked like from inside dispose, which is the only way to tell
  // "disposed, then removed" from "removed, then disposed" — both write the marker. Written as an array of
  // plain strings: the payload is code, and a backtick or ${...} inside a template literal would end it.
  await Deno.writeTextFile(
    join(workdir, "a.ts"),
    [
      "const M = " + JSON.stringify(marker) + ";",
      "export const greet = () => 'hi';",
      "export function dispose() {",
      "  const root = (globalThis as Record<string, unknown>).tools as Record<string, unknown>;",
      "  Deno.writeTextFileSync(M, 'dispose saw tools.a=' + typeof root.a + ',', { append: true });",
      "}",
    ].join("\n"),
  );
  await Deno.writeTextFile(join(workdir, "b.ts"), "export const ok = () => 'ok';");
  const session = await Session.open({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "probe",
    workdir,
    provider: "scripted:" + await scriptFile(workdir, [
      {
        tool: "repl_run",
        args: {
          code: `const out = {};
                 const NL = String.fromCharCode(10);
                 await loadTools("a", "a.ts");
                 out.report = await unloadTools("a");
                 out.order = await Deno.readTextFile(${JSON.stringify(marker)});
                 out.gone = typeof tools.a;
                 await loadTools("b", "b.ts");
                 out.afterSecondLoad = typeof tools.a;
                 out.listed = help(tools).split(NL).filter((l) => l.startsWith("tools.")).join("|");
                 out.unknown = await unloadTools("never-loaded");
                 return out;`,
        },
      },
      { final: "done" },
    ]),
    rolloutTtlSec: 60,
  });
  try {
    const saw = agentSaw((await session.rollout.run()).transcript);
    // THE ORDER. `dispose` is awaited while its own namespace is still built and still addressable, so a
    // cleanup can use the module it is cleaning up. Move the call after the removal and this reads
    // `tools.a=undefined`.
    assertStringIncludes(
      saw,
      String.raw`"order":"dispose saw tools.a=object,"`,
      "dispose must run BEFORE anything is removed: " + saw,
    );
    assertStringIncludes(saw, String.raw`"report":"tools.a removed`, "a REPORT, not a bare true");
    assertStringIncludes(saw, "its dispose() ran", "and it says what was cleaned up");
    // The caveat, in the value the agent actually reads: an unload is not a module unload.
    assertStringIncludes(
      saw,
      "MODULE ITSELF stays resident in this process",
      "the report must not imply the module went with the namespace: " + saw,
    );
    assertStringIncludes(saw, "repl_stop is the only", "and name the thing that does reclaim");
    assertStringIncludes(saw, String.raw`"gone":"undefined"`, "tools.a is gone immediately");
    // THE MEASUREMENT THIS VERB EXISTS FOR: loading anything else rebuilds the root from the registry, so
    // an unload that forgot the registry would resurrect the DISPOSED instance right here.
    assertStringIncludes(
      saw,
      String.raw`"afterSecondLoad":"undefined"`,
      "a later load must not resurrect an unloaded namespace: " + saw,
    );
    // ...and the other half of "gone from both": the inventory. Asserted on the filtered LINES rather than
    // on the whole transcript, which contains the report and therefore the words `tools.a` regardless.
    assertStringIncludes(
      saw,
      String.raw`"listed":"tools.b: 1 export"`,
      "help(tools) must list exactly what is still loaded: " + saw,
    );
    // A name nothing is loaded under is `false`, never a throw and never a report — so
    // `if (await unloadTools(x))` reads correctly and a retry can tell the two cases apart.
    assertStringIncludes(saw, String.raw`"unknown":false`, "an unknown name answers false: " + saw);
  } finally {
    await session.close();
    await Deno.remove(workdir, { recursive: true });
  }
});

/**
 * The two cases where the report is the ONLY thing that keeps the verb honest: a cleanup that throws, and a
 * module that has none.
 *
 * A throwing `dispose` does not strand the namespace — same reasoning as `loadTools`' other failure paths,
 * since an author's cleanup bug is not a reason to leave a name addressing something meant to be gone — and
 * a module with no `dispose` is the case where something may still be RUNNING, so the report says plainly
 * that nothing was cleaned up rather than being silent about it.
 */
Deno.test("unloadTools: a throwing dispose is reported not fatal, and NO dispose says so plainly", async () => {
  const workdir = await scratchDir("loom-unload-throw-");
  await Deno.writeTextFile(
    join(workdir, "boom.ts"),
    [
      "export const ok = () => 'fine';",
      "export function dispose() { throw new Error('cleanup is broken'); }",
    ].join("\n"),
  );
  await Deno.writeTextFile(join(workdir, "plain.ts"), "export const tick = () => 1;");
  const session = await Session.open({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "probe",
    workdir,
    provider: "scripted:" + await scriptFile(workdir, [
      {
        tool: "repl_run",
        args: {
          code: `const out = {};
                 await loadTools("boom", "boom.ts");
                 try { out.report = await unloadTools("boom") }
                 catch (e) { out.report = "FATAL: " + e.message }
                 out.gone = typeof tools.boom;
                 await loadTools("plain", "plain.ts");
                 out.plain = await unloadTools("plain");
                 out.plainGone = typeof tools.plain;
                 out.twice = await unloadTools("plain");
                 return out;`,
        },
      },
      { final: "done" },
    ]),
    rolloutTtlSec: 60,
  });
  try {
    const saw = agentSaw((await session.rollout.run()).transcript);
    assert(
      !saw.includes("FATAL:"),
      "an author's cleanup bug must not make the unload throw: " + saw,
    );
    assertStringIncludes(saw, "THREW", "but it must not be silent either: " + saw);
    assertStringIncludes(saw, "cleanup is broken", "and it carries the author's own message");
    assertStringIncludes(
      saw,
      String.raw`"gone":"undefined"`,
      "the unload still happened, or the namespace is stranded: " + saw,
    );
    // The case where something may still be running. Silence would read as "cleaned up".
    assertStringIncludes(
      saw,
      "NOTHING was cleaned up",
      "a module with no dispose must be told so plainly: " + saw,
    );
    assertStringIncludes(saw, String.raw`"plainGone":"undefined"`, "and it is unloaded regardless");
    // Unloading twice is harmless, which is the whole point of `false` rather than a throw.
    assertStringIncludes(saw, String.raw`"twice":false`, "the second unload answers false: " + saw);
  } finally {
    await session.close();
    await Deno.remove(workdir, { recursive: true });
  }
});

Deno.test("mcp: a server-supplied tool NAME cannot steer a saved file out of the scratch dir", async () => {
  // The name comes from the SERVER's tools/list (a remote URL is enough) and was spliced into the file
  // name verbatim, so `a/../../x` wrote a file of the server's choosing outside tmpDir — from the
  // unsandboxed harness process.
  const root = await scratchDir("loom-mcp-save-");
  const tmp = join(root, "scratch", "run");
  await Deno.mkdir(tmp, { recursive: true });
  const png =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const fake = {
    callTool: () =>
      Promise.resolve({ content: [{ type: "image", data: png, mimeType: "image/png" }] }),
  };
  // deno-lint-ignore no-explicit-any
  const conn = new McpConnection(fake as any, tmp);
  try {
    const out = await conn.callTool("a/../../../escaped", {});
    assertEquals(out.files.length, 1, "the image is still saved");
    const saved = await Deno.realPath(out.files[0]);
    assert(
      saved.startsWith(await Deno.realPath(tmp) + "/"),
      "saved outside the scratch dir: " + saved,
    );
    const stray = [...Deno.readDirSync(root)].map((e) => e.name).filter((n) => n !== "scratch");
    assertEquals(stray, [], "nothing written beside the scratch dir");
  } finally {
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
});

Deno.test("mcp: a spawned server inherits no LOOM_ variable from the harness, only the ones it is given", async () => {
  // proc.ts keeps every LOOM_ variable (the provider key, an outer bridge credential) out of a repl child,
  // because the agent runs processes; an MCP command is also the agent's choice and got them all.
  // In a CHILD deno with its own environment, because a test that sets Deno.env races every other file
  // in the parallel lane (see the in-process environment guard in tests/env_isolation_test.ts).
  const dir = await scratchDir("loom-mcp-env-");
  const dump = join(dir, "env.txt");
  const mcp = new URL("../loom/mcp.ts", import.meta.url).href;
  const code = [
    "const { mountMcpServer } = await import(" + JSON.stringify(mcp) + ");",
    "const bridge = { mount() {} };",
    'const c = await mountMcpServer(bridge, "envdump", { command: "sh", args: ["-c", ' +
    JSON.stringify("env > " + dump + "; exec deno run -A " + SERVER) +
    "] }, { owner: " + JSON.stringify(UNOWNED) + ', env: { LOOM_BRIDGE_TOKEN: "given" } });',
    "await c.close();",
  ].join("\n");
  try {
    const out = await new Deno.Command(Deno.execPath(), {
      args: ["eval", code],
      env: { OPENAI_API_KEY: "sk-harness-secret", LOOM_BRIDGE_URL: "http://outer" },
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
    }).output();
    assert(out.success, new TextDecoder().decode(out.stderr));
    const env = await Deno.readTextFile(dump);
    assert(!env.includes("sk-harness-secret"), "the provider key reached an MCP server");
    assert(!env.includes("http://outer"), "an outer bridge URL reached an MCP server");
    assertStringIncludes(env, "LOOM_BRIDGE_TOKEN=given", "what the caller passes still arrives");
    assertStringIncludes(env, "PATH=", "and the rest of the environment is still inherited");
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

// A TOOL CALL IS BOUNDED BY SILENCE, NOT BY DURATION (`mcp.ts`, `CALL_IDLE_MS` / `CALL_TOTAL_MS`). Before
// this a call was cut at the SDK's bare 60s even while the server reported progress, because loom passed
// no progress handler, so the request carried no `progressToken` and the progress reset nothing. These
// run the SHIPPED limits (a minute, half an hour) against a real stdio server, on a FROZEN fake clock: the
// limits' timers are this process's, and the fixture has none — it sends progress and answers only when
// `nudge`d, so each test says exactly when every event happens and the clock moves only when it is told to.
const PROGRESS = fromFileUrl(new URL("./fixtures/progress_mcp_server.ts", import.meta.url));

/** Mount the progress fixture with the shipped limits; the caller closes the connection. */
async function mountProgress(logDir?: string) {
  const bridge = { mount() {} } as unknown as ToolBridge;
  return await mountMcpServer(bridge, "progress", {
    command: "deno",
    args: ["run", "-A", PROGRESS],
  }, { logDir, owner: UNOWNED });
}

/** The fixture's `nudge`: one progress note for each running non-quiet `work` (and, with `finish`, its
 * answer), then its own answer. It goes over the same stdout, so when this resolves the client has READ
 * what the nudge sent — and the server has seen every cancel sent before it. No timer is involved. */
async function nudge(conn: McpConnection, finish = false) {
  // REAL time, since the frozen clock would never fire it: a client that stopped running calls side by
  // side would otherwise leave this waiting forever behind `work`, and Deno's runner has no timeout.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, no) =>
    timer = realSetTimeout(
      no,
      10_000,
      new Error("the fixture did not answer nudge: are calls serialised?"),
    )
  );
  const r = await Promise.race([conn.callTool("nudge", { finish }), limit]).finally(() =>
    realClearTimeout(timer)
  );
  return r.data as { progressed: number; cancelled: unknown[] };
}

/** A step of fake time that stays inside one idle period, so a progress note before each step is what keeps
 * a call alive — and nothing else could. */
const STEP_MS = CALL_IDLE_MS - 1_000;

Deno.test("mcp: a tool that reports PROGRESS outlives the idle limit and completes", async () => {
  const conn = await mountProgress();
  const time = new FakeTime();
  try {
    const t0 = Date.now();
    const call = track(conn.callTool("work", {}));
    // Three idle periods' worth of fake time, each step opened by one progress note.
    for (let i = 0; i < 3; i++) {
      const n = await nudge(conn);
      // First, because a cut-off call is dropped by the server and so gets no progress either.
      assert(!call.done, "a call that kept reporting progress was cut off: " + call.err?.message);
      assert(
        n.progressed > 0,
        "the server sent no progress, so the request carried no progressToken",
      );
      await time.tickAsync(STEP_MS);
    }
    // One more note, then the answer, both read by the time this resolves.
    await nudge(conn, true);
    assert(call.done, "the server answered, and the call did not settle");
    assert(!call.err, "a call that kept reporting progress was cut off: " + call.err?.message);
    const took = Date.now() - t0;
    assert(took > CALL_IDLE_MS, `it answered in ${took}ms, so it never tested the idle limit`);
  } finally {
    time.restore();
    await conn.close();
  }
});

Deno.test("mcp: a tool SILENT past the idle limit fails, saying which limit and that it may still run", async () => {
  const conn = await mountProgress();
  const time = new FakeTime();
  try {
    const call = track(conn.callTool("work", { quiet: true }));
    // The nudges carry nothing for a quiet call: they only let the client read what has arrived.
    assertEquals((await nudge(conn)).progressed, 0);
    await time.tickAsync(CALL_IDLE_MS - 1);
    await nudge(conn);
    assert(!call.done, "a silent call was cut off BEFORE the idle limit: " + call.err?.message);
    await time.tickAsync(1);
    await nudge(conn);
    assert(call.done, `a call silent for the whole ${CALL_IDLE_MS}ms was still waiting`);
    assert(call.err, "a silent call must fail");
    assertStringIncludes(call.err.message, `tool "work" sent no answer and no progress for 60s`);
    assertStringIncludes(call.err.message, "the server may still be working");
    // The SDK's own error stays as the cause, and the bound it fired on is the one loom handed it.
    assertEquals((call.err.cause as { data?: { timeout?: number } }).data?.timeout, CALL_IDLE_MS);
  } finally {
    time.restore();
    await conn.close();
  }
});

Deno.test("mcp: progress FOREVER is stopped by the ceiling, and the server is told to cancel", async () => {
  const logDir = await scratchDir("loom-mcp-ceiling-");
  const conn = await mountProgress(logDir);
  const time = new FakeTime();
  try {
    const t0 = Date.now();
    const call = track(conn.callTool("work", {}));
    // Progress at the start of every step, until the ceiling has passed. The SDK checks the ceiling when a
    // progress note arrives, so the nudge after the last step is the one that has to end the call.
    while (Date.now() - t0 < CALL_TOTAL_MS) {
      await nudge(conn);
      assert(
        !call.done,
        `the call ended at ${Date.now() - t0}ms, before the ${CALL_TOTAL_MS}ms ceiling: ` +
          call.err?.message,
      );
      await time.tickAsync(STEP_MS);
    }
    await nudge(conn);
    assert(call.err, "a call that never answers must fail even while it reports progress");
    assertStringIncludes(
      call.err.message,
      `tool "work" was still running after 30min, loom's ceiling`,
    );
    assertStringIncludes(call.err.message, "the server may still be working");
    const took = Date.now() - t0;
    assert(took >= CALL_TOTAL_MS, `the ceiling fired at ${took}ms, before ${CALL_TOTAL_MS}ms`);
    // The SDK sends `notifications/cancelled` on its idle timeout but not on the ceiling; loom does. No fake
    // time has passed since the ceiling, so the SDK's late idle-timer cancel cannot be the one seen here.
    let log = "";
    await until(
      async () =>
        (log = await Deno.readTextFile(join(logDir, "stderr")).catch(() => "")).includes(
          "cancelled",
        ),
      3_000,
    );
    assertStringIncludes(log, "cancelled", "the server was never told the call was abandoned");
  } finally {
    time.restore();
    await conn.close();
  }
});

Deno.test("mcp: a FAST tool is unchanged, and the shipped idle limit is the SDK's own 60s", async () => {
  // The shipped numbers, unshortened: a server that sends no progress still fails where it always did.
  assertEquals(CALL_IDLE_MS, 60_000);
  assert(CALL_TOTAL_MS > CALL_IDLE_MS, "the ceiling must sit above the idle limit");
  const conn = await mountProgress();
  try {
    const r = await conn.callTool("add", { a: 2, b: 3 });
    assertEquals(r.text, "5");
  } finally {
    await conn.close();
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
