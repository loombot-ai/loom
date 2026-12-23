// AN ACP CLIENT'S `mcpServers` ARE THE ROOT'S (2026-12-19) — owned, counted, stoppable.
//
// They were mounted OWNERLESS before the root existed: visible to every agent, charged to no budget, and
// the root could neither stop one ("not yours: it belongs to another agent ((harness))") nor hear it exit.
// Now the root STARTS them itself, in THE OPENING (`LoomBackend.#opening`, `AgentWorker.#opening`): one
// harness turn before the client's first message whose `repl_run`s call `startWorker.mcp` for each, so they
// obey the one rule every server does, and their results are the load reports a self-mount gets. A refusal
// is that call's own error and the session goes on, because the client's user cannot fix the call.
//
// Real `loom acp` subprocess, real stdio servers (`fixtures/who_mcp_server.ts`), scripted model.

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { walk } from "@std/fs";
import { readRunText } from "../loom/run_gzip.ts";
import { Session } from "../loom/session.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { until } from "./poll.ts";
import { fromAcp, mountCalls } from "../loom/acp/protocol.ts";
import { childEnv } from "./spawned.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const repo = fromFileUrl(import.meta.resolve("../"));
const WHO = fromFileUrl(import.meta.resolve("./fixtures/who_mcp_server.ts"));
const PUSHER = fromFileUrl(import.meta.resolve("./fixtures/pushing_mcp_server.ts"));
const VERBOSE = fromFileUrl(import.meta.resolve("./fixtures/verbose_mcp_server.ts"));
const SECRET = "s3cr3t-value";
/** The opening's calls for the one client server "a": every server started at once, then "a"'s load report. */
const MOUNT_A = mountCalls([
  fromAcp({ name: "a", command: Deno.execPath(), args: ["run", "-A", WHO, "A"], env: [] }),
]);
/** The task entry's read, addressed from the system root the repl was given - no install's absolute path. */
const READ_ENTRY = 'return await read(loom.libraries[0] + "/unattended-task/README.md");';
const DEAF = fromFileUrl(import.meta.resolve("./fixtures/deaf_mcp_server.ts"));

type Msg = Record<string, unknown>;
// deno-lint-ignore no-explicit-any
type Stored = Record<string, any>;
interface Run {
  convo: string;
  msgs: Stored[];
  /** Every compaction archive the run wrote, joined. */
  archived: string;
  /** `loom-trajectory.json`, parsed. */
  trajectory: Stored;
}

/** One session over `loom acp`: open it with `servers`, send one prompt, return the conversation file. */
async function acpRun(flags: string[], servers: string[], steps: unknown[]): Promise<Run> {
  const dir = await scratchDir("acp-owned-");
  const ws = join(dir, "ws");
  const traces = join(dir, "logs");
  await Deno.mkdir(ws, { recursive: true });
  const script = join(dir, "script.json");
  await Deno.writeTextFile(script, JSON.stringify(steps));
  const child = new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", join(repo, "loom/main.ts"), "acp", "--library", join(dir, "lib"), ...flags],
    cwd: ws,
    env: childEnv({
      LOOM_ACP_PROVIDER: `scripted:${script}`,
      LOOM_ACP_TRACE_DIR: traces,
      HOME: dir,
    }),
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const err: string[] = [];
  const errPump = (async () => {
    for await (const c of child.stderr.pipeThrough(new TextDecoderStream())) err.push(c);
  })();
  const w = child.stdin.getWriter();
  const answered = new Map<number, (m: Msg) => void>();
  const reader = (async () => {
    let buf = "";
    for await (const chunk of child.stdout.pipeThrough(new TextDecoderStream())) {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const m = JSON.parse(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
        if (typeof m.id === "number") answered.get(m.id)?.(m);
      }
    }
  })();
  const call = (id: number, method: string, params: unknown) => {
    const p = new Promise<Msg>((r) => answered.set(id, r));
    void w.write(
      new TextEncoder().encode(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"),
    );
    return Promise.race([
      p,
      new Promise<Msg>((_, rej) =>
        setTimeout(() => rej(new Error(`no answer to ${method} in 60s`)), 60_000)
      ),
    ]);
  };
  try {
    await call(1, "initialize", { protocolVersion: 1, clientCapabilities: {} });
    const sess = await call(2, "session/new", {
      cwd: ws,
      mcpServers: servers.map((n) => ({
        name: n,
        command: Deno.execPath(),
        ...(n.startsWith("sse") ? { type: "sse", url: "http://127.0.0.1:9/sse" } : {}),
        args: n === "pusher"
          ? ["run", "-A", PUSHER, "--on-list"]
          : n.startsWith("deaf")
          ? ["run", "-A", DEAF]
          : n === "verbose"
          ? ["run", "-A", VERBOSE]
          : ["run", "-A", WHO, n.toUpperCase()],
        env: n === "verbose" ? [{ name: "SECRET_TOKEN", value: SECRET }] : [],
        // "meetN": a server that answers its handshake only once its PARTNER has been spawned too - which only
        // concurrent starts can satisfy (run one after the other, the first waits out its handshake bound).
        ...(n.startsWith("meet")
          ? {
            command: "/bin/sh",
            args: [
              "-c",
              'touch "$0/$1"; until [ -e "$0/$2" ]; do sleep 0.05; done; exec "$3" run -A "$4" M',
              dir,
              n,
              n === "meet1" ? "meet2" : "meet1",
              Deno.execPath(),
              WHO,
            ],
          }
          : {}),
      })),
    });
    const sessionId = (sess.result as Msg).sessionId as string;
    const done = await call(3, "session/prompt", {
      sessionId,
      prompt: [{ type: "text", text: "go" }],
    });
    assertEquals((done.result as Msg)?.stopReason, "end_turn", JSON.stringify(done));
    const convo = await Deno.readTextFile(join(traces, sessionId, "conversation.jsonl"));
    const archived: string[] = [];
    // A compaction archive is `history-N.jsonl`, gzipped once written (`run_gzip.ts`): read either form.
    for await (const f of walk(dir, { match: [/history-\d+\.jsonl(\.gz)?$/] })) {
      archived.push(await readRunText(f.path.replace(/\.gz$/, "")));
    }
    return {
      convo,
      msgs: convo.trim().split("\n").map((l) => JSON.parse(l)),
      archived: archived.join("\n"),
      trajectory: JSON.parse(await Deno.readTextFile(join(traces, "loom-trajectory.json"))),
    };
  } finally {
    await w.close().catch(() => {});
    const status = await child.status;
    await reader.catch(() => {});
    await errPump.catch(() => {});
    assertEquals(status.code, 0, `loom acp exited ${status.code}: ${err.join("").slice(-2000)}`);
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}

/** The opening's messages, in order, and each call's result text by call id. */
function opening(msgs: Stored[]) {
  const mine = msgs.filter((m) =>
    m.about?.kind === "opening" || /^loom_opening_/.test(m.tool_call_id ?? "")
  );
  const results = new Map(
    mine.filter((m) => m.role === "tool").map((m) => [m.tool_call_id, text(m)]),
  );
  return { mine, results };
}

function text(m: Stored): string {
  return (m.content as Stored[]).filter((b) => b.type === "text").map((b) => b.text).join("");
}

Deno.test("loom acp: the client's servers COUNT against the root's budget, and one past it is its own refusal", async () => {
  // Three slots: the root's repl, which runs the opening, and two servers.
  const { msgs } = await acpRun(["--max-processes", "3"], ["a", "b", "c"], [{ final: "done" }]);
  const { results } = opening(msgs);
  const summary = results.get("loom_opening_1")!;
  assertEquals(summary.match(/^[abc]: started$/gm)?.length, 2, "two fit: " + summary);
  assertEquals(
    summary.match(/^[abc]: not started — process budget exhausted/gm)?.length,
    1,
    "the third is refused, by name: " + summary,
  );
  const reports = [...results.entries()].filter(([id]) => id !== "loom_opening_1").map(([, t]) =>
    t
  );
  assertEquals(
    reports.filter((r) => /^workers\.[abc]: 1 tool\n/.test(r)).length,
    2,
    "two load reports",
  );
  assertEquals(
    reports.filter((r) => /^not started — process budget exhausted/.test(r)).length,
    1,
    "the refused one's report is its reason, in place",
  );
  assert(!JSON.stringify(msgs).includes("repl-child"), "no stack with this run's paths anywhere");
  assertEquals(msgs.filter((m) => m.from === "agent").length, 1, "and the session went on");
});

Deno.test("loom acp: the servers start CONCURRENTLY — two that each wait for the other both start", async () => {
  // Each "meet" server answers only once its partner has been SPAWNED: started one after the other, the first
  // would wait out its handshake bound and be refused. No clock is read.
  const { msgs } = await acpRun([], ["meet1", "meet2"], [{ final: "done" }]);
  const summary = opening(msgs).results.get("loom_opening_1")!;
  assertEquals(summary.match(/^meet\d: started$/gm)?.length, 2, summary);
});

Deno.test("loom acp: nothing of the opening outlives it in the model's repl", async () => {
  const { msgs } = await acpRun([], ["a", "b"], [
    // Every global whose name says loom, but `loom` itself: the opening's state, under whatever name it was kept.
    {
      tool: "repl_run",
      args: {
        code:
          'return JSON.stringify(Object.getOwnPropertyNames(globalThis).filter((k) => k !== "loom" && /loom/i.test(k)))',
      },
    },
    { final: "done" },
  ]);
  const mine = msgs.filter((m) =>
    m.role === "tool" && !/^loom_opening_/.test(m.tool_call_id ?? "")
  );
  assertStringIncludes(text(mine[0]), "[]");
});

Deno.test("loom acp: a server loom cannot start is refused BY NAME in the opening, never sent as startWorker.mcp", async () => {
  const { msgs } = await acpRun([], ["sse1", "a"], [{ final: "done" }]);
  const summary = opening(msgs).results.get("loom_opening_1")!;
  assertStringIncludes(summary, "sse1: not started — the SSE transport is not spoken by loom");
  assertStringIncludes(summary, "a: started");
  assert(!codes(msgs).join("\n").includes('startWorker.mcp("sse1"'), "never sent");
});

Deno.test("loom acp: the opening is ONE harness turn before the first message, and its report IS a self-mount's", async () => {
  const self = 'await stopWorker("a");\nreturn await startWorker.mcp("a", ' +
    JSON.stringify(Deno.execPath()) + ', ["run", "-A", ' + JSON.stringify(WHO) + ', "A"]);';
  const { msgs } = await acpRun([], ["a"], [js(self), { final: "done" }]);
  const { mine, results } = opening(msgs);
  const first = msgs.findIndex((m) => m.from === "human");
  assertEquals(mine.map((m) => [m.role, m.from]), [
    ["user", "loom"],
    ["assistant", "loom"],
    ["tool", "tool"],
    ["tool", "tool"],
  ]);
  assert(mine.every((m) => msgs.indexOf(m) < first), "all of it before the client's first message");
  // No time limit, so not a task: the mounts alone, no entry read.
  assertEquals(codes(msgs), MOUNT_A);
  assertEquals(results.get("loom_opening_1"), "a: started");
  // The model's OWN start of the same server, through the same verb, after stopping the opening's.
  const own = msgs.filter((m) => m.role === "tool" && !/^loom_opening_/.test(m.tool_call_id))[0];
  assertStringIncludes(text(own), "workers.a: 1 tool");
  assertEquals(results.get("loom_opening_2"), text(own), "the same report, byte for byte");
  for (const m of mine.filter((m) => m.role === "tool")) {
    assert(!("elapsed_ms" in m.meta), "no time: it differs run to run");
  }
  assert(typeof own.meta.elapsed_ms === "number", "while the model's own call keeps it");
});

/** The code of the opening's calls. */
function codes(msgs: Stored[]): string[] {
  const call = opening(msgs).mine.find((m) => m.role === "assistant");
  return (call?.tool_calls ?? []).map((c: Stored) => JSON.parse(c.function.arguments).code);
}

// WHICH CALLS THE OPENING HOLDS, by the four combinations: the mounts are ACP's (only a client mounts
// servers); the entry read is a TASK's, and a task is a run with a time limit, on either front end.
Deno.test("opening, ACP WITH a time limit: the mounts, then the task entry's read", async () => {
  const { msgs } = await acpRun(["--task-ttl", "600"], ["a"], [{ final: "done" }]);
  assertEquals(codes(msgs), [...MOUNT_A, READ_ENTRY]);
  const read = opening(msgs).results.get("loom_opening_3")!;
  assertStringIncludes(read, "name: unattended-task");
  // THE SAME BYTES ON EVERY INSTALL: neither the call nor its result names where this tree lies.
  // (The mounts name the CLIENT's server commands, which here happen to live in this tree.)
  for (const bytes of [codes(msgs).at(-1)!, read]) {
    assert(
      !bytes.includes(repo.replace(/\/$/, "")),
      "an install path leaked: " + bytes.slice(0, 200),
    );
  }
});

Deno.test("opening, ACP with NO time limit: the mounts alone, and none at all without servers", async () => {
  assertEquals(codes((await acpRun([], ["a"], [{ final: "done" }])).msgs), MOUNT_A);
  assertEquals(codes((await acpRun([], [], [{ final: "done" }])).msgs), []);
});

Deno.test("opening, CLI TASK mode (always a time limit): the entry's read alone, before the task", async () => {
  const dir = await scratchDir("acp-owned-");
  try {
    const script = join(dir, "script.json");
    await Deno.writeTextFile(script, JSON.stringify([{ final: "done" }]));
    const out = await new Deno.Command(Deno.execPath(), {
      args: ["run", "-A", join(repo, "loom/main.ts"), "go", "--provider", `scripted:${script}`],
      cwd: dir,
      env: childEnv({ HOME: dir }),
      stdout: "piped",
      stderr: "piped",
    }).output();
    assertEquals(out.code, 0, new TextDecoder().decode(out.stderr).slice(-2000));
    let trace = "";
    for await (const f of walk(dir, { match: [/root\/trace\/trace\.jsonl(\.gz)?$/] })) {
      trace = await readRunText(f.path.replace(/\.gz$/, ""));
    }
    const msgs: Stored[] = trace.trim().split("\n").map((l) => JSON.parse(l));
    assertEquals(msgs.filter((m) => m.role !== "system").map((m) => [m.role, m.from]), [
      ["user", "loom"],
      ["assistant", "loom"],
      ["tool", "tool"],
      ["user", "human"],
      ["assistant", "agent"],
    ]);
    assertEquals(codes(msgs), [READ_ENTRY]);
    assertStringIncludes(opening(msgs).results.get("loom_opening_1")!, "name: unattended-task");
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

/** One CLI run in `dir` (its own HOME), and the root trace of the NEWEST run folder there. */
async function cli(dir: string, args: string[], steps: unknown[]): Promise<Stored[]> {
  const script = join(dir, `script-${crypto.randomUUID()}.json`);
  await Deno.writeTextFile(script, JSON.stringify(steps));
  const out = await new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", join(repo, "loom/main.ts"), "--provider", `scripted:${script}`, ...args],
    cwd: dir,
    env: childEnv({ HOME: dir }),
    stdout: "piped",
    stderr: "piped",
  }).output();
  assertEquals(out.code, 0, new TextDecoder().decode(out.stderr).slice(-2000));
  const traces: string[] = [];
  for await (const f of walk(dir, { match: [/root\/trace\/trace\.jsonl(\.gz)?$/] })) {
    traces.push(f.path);
  }
  const newest = traces.sort().at(-1)!.replace(/\.gz$/, "");
  return (await readRunText(newest)).trim().split("\n").map((l) => JSON.parse(l));
}

Deno.test("opening, CLI task mode SEEDED by a .jsonl --task-file: after the seed, right before the request", async () => {
  // A seed is a NEW run whose earlier conversation is fixture — not a resume — so it is a task like any other.
  const dir = await scratchDir("acp-owned-");
  try {
    const seed = [
      { role: "user", from: "human", content: "SEEDED: earlier question" },
      { role: "assistant", from: "agent", content: "SEEDED: earlier answer" },
      { role: "user", from: "human", content: "THE REQUEST" },
    ];
    await Deno.writeTextFile(
      join(dir, "seed.jsonl"),
      seed.map((m) => JSON.stringify(m)).join("\n") + "\n",
    );
    const msgs = await cli(dir, ["--task-file", "seed.jsonl"], [{ final: "done" }]);
    assertEquals(msgs.filter((m) => m.role !== "system").map((m) => [m.role, m.from]), [
      ["user", "human"],
      ["assistant", "agent"],
      ["user", "loom"],
      ["assistant", "loom"],
      ["tool", "tool"],
      ["user", "human"],
      ["assistant", "agent"],
    ]);
    assertStringIncludes(
      JSON.stringify(msgs.filter((m) => m.from === "human").at(-1)),
      "THE REQUEST",
    );
    assertEquals(codes(msgs), [READ_ENTRY]);
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

Deno.test("opening, a RESUMED conversation (--resume): no second opening — its first message is long past", async () => {
  const dir = await scratchDir("acp-owned-");
  try {
    await cli(dir, ["go"], [{ final: "first" }]);
    // A bare `--resume` LAST, so it takes no value: it resumes the last session in this workdir.
    const msgs = await cli(dir, ["again", "--resume"], [{ final: "second" }]);
    assertEquals(
      msgs.filter((m) => m.about?.kind === "opening").length,
      2,
      "the first run's two messages, once",
    );
    assertEquals(msgs.filter((m) => m.role !== "system").map((m) => [m.role, m.from]).slice(-2), [
      ["user", "human"],
      ["assistant", "agent"],
    ]);
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

Deno.test("opening, CLI INTERACTIVE (no time limit): none — the first message is the person's", async () => {
  const dir = await scratchDir("acp-owned-");
  const script = join(dir, "script.json");
  await Deno.writeTextFile(script, JSON.stringify([{ final: "answered" }]));
  const session = await Session.open({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "",
    workdir: dir,
    provider: "scripted:" + script,
    mode: "interactive",
    home: dir,
  });
  try {
    const root = session.start();
    session.send("hello");
    await until(
      "the turn",
      () => root.transcript.some((m) => m.role === "assistant") && !session.busy,
    );
    assertEquals(root.transcript.filter((m) => m.role !== "system").map((m) => [m.role, m.from]), [
      ["user", "human"],
      ["assistant", "agent"],
    ]);
  } finally {
    await session.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

Deno.test("opening: a call that outlasts the repl's wait ceiling still answers IN PLACE, never promoted", async () => {
  const dir = await scratchDir("acp-owned-");
  const script = join(dir, "script.json");
  await Deno.writeTextFile(script, JSON.stringify([{ final: "answered" }]));
  const session = await Session.open({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "",
    workdir: dir,
    provider: "scripted:" + script,
    mode: "interactive",
    home: dir,
    opening: ['await new Promise((r) => setTimeout(r, 1500));\nreturn "slow-but-in-place";'],
    // The ceiling a model's call is promoted at, far below the call's 1.5 s.
    replWaitMs: 100,
    replMaxWaitMs: 300,
  });
  try {
    const root = session.start();
    session.send("hello");
    await until("the turn", () => root.transcript.some((m) => m.from === "agent") && !session.busy);
    const result = root.transcript.find((m) =>
      m.role === "tool" && m.tool_call_id === "loom_opening_1"
    );
    assertStringIncludes(JSON.stringify(result?.content), "slow-but-in-place");
  } finally {
    await session.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

Deno.test("loom acp: two runs with the same servers send a BYTE-IDENTICAL opening, a capped report included", async () => {
  const bytes = async () => {
    const { msgs } = await acpRun([], ["verbose", "b"], [{ final: "done" }]);
    return JSON.stringify(opening(msgs).mine.map(({ at: _, ...m }) => m));
  };
  const [one, two] = [await bytes(), await bytes()];
  assertStringIncludes(one, "not shown (4000-char cap)");
  assertStringIncludes(one, "workers.b: 1 tool");
  assertEquals(one, two);
});

Deno.test("loom acp: a client server's env reaches the server and never the transcript", async () => {
  // The model asks only for the LENGTH of what the server saw, so the value itself is never returned.
  // ...and a DIFFERENT program under the same name and launcher gets nothing.
  const other = 'await stopWorker("verbose");\nawait startWorker.mcp("verbose", ' +
    JSON.stringify(Deno.execPath()) + ', ["run", "-A", ' + JSON.stringify(VERBOSE) +
    ', "other"]);\n' +
    'return (await workers.verbose.tool_0({ alpha: "x" })).text;';
  const { convo } = await acpRun([], ["verbose"], [
    js(`return (await workers.verbose.tool_0({ alpha: "x" })).text.length;`),
    js(other),
    { final: "done" },
  ]);
  assertStringIncludes(convo, `"text":"${("ENV=" + SECRET).length}"`, "the server got it");
  assert(!convo.includes(SECRET), "and no message holds it");
  assertStringIncludes(convo, '"text":"ENV=none"', "another program under its name did not");
});

Deno.test("loom acp: the opening is history like any turn — compaction archives it, paired", async () => {
  const steps = [];
  for (let i = 0; i < 20; i++) {
    steps.push({ ...js("return " + i + ";"), usage: { input: 2600, output: 20, cacheRead: 0 } });
  }
  steps.push({ final: "done", usage: { input: 2600, output: 20, cacheRead: 0 } });
  const { msgs, archived } = await acpRun(["--max-context", "3000"], ["a"], steps);
  assert(msgs.some((m) => m.about?.kind === "compaction"), "it compacted");
  assert(!msgs.some((m) => m.about?.kind === "opening"), "the opening left the live context");
  assertStringIncludes(archived, '"about":{"kind":"opening"}', "and is in the archive");
  assertStringIncludes(archived, '"tool_call_id":"loom_opening_1"', "answered");
});

Deno.test("loom acp: the client's server is the ROOT's — it can stop it", async () => {
  const { convo } = await acpRun([], ["a"], [
    js(
      "const shown = help(workers.a);\n" +
        "let stop; try { stop = await stopWorker('a'); } catch (e) { stop = 'REFUSED ' + e.message; }\n" +
        "return { help: shown, stop: String(stop), after: typeof workers.a };",
    ),
    { final: "done" },
  ]);
  assertStringIncludes(
    convo,
    'stop\\":\\"workers.a (mcp) removed',
    "the root may stop it, as its own",
  );
  assertStringIncludes(convo, '\\"after\\":\\"undefined\\"', "and after the stop it is gone");
});

Deno.test("loom acp: a server that pushes WHILE it mounts starts no turn before the client's prompt", async () => {
  // ONE scripted step. Woken by the push before the prompt, the root would spend it on a turn nobody
  // asked for, and the prompt's own turn would find the script empty.
  const { convo, msgs } = await acpRun([], ["pusher"], [{ final: "done" }]);
  assertStringIncludes(convo, "LOG-PUSH-1", "the push still reaches the root, with the prompt");
  const turns = msgs.filter((m) => m.role === "assistant" && m.from === "agent");
  assertEquals(turns.length, 1, "one turn: the client's");
  assertStringIncludes(JSON.stringify(turns[0]), "done");
});

function js(code: string) {
  return { tool: "repl_run", args: { code } };
}

removeScratchAtEnd();
