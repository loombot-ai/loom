// loom's EXIT CODE for a throw, through the real `main.ts` as a child process: 2 = the command was wrong,
// 1 = the run failed (`loom-hq/docs/runner.md` §Exit code). The outer catch used to answer 2 for EVERY throw, so a
// harness fault in `session.run()` or `session.close()` read as bad usage.
//
// A fault is INJECTED with `deno run --preload`: the preload imports the same `session.ts` module `main.ts`
// does (one URL, one instance) and replaces a `Session` method on the prototype before `main` runs. Nothing
// in loom knows about it, so the process under test is the shipped entry point unchanged.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { fromFileUrl, join, toFileUrl } from "@std/path";
import { completionSseResponse } from "./fixtures/fake_streams.ts";
import { runTextSync } from "./fixtures/run_text.ts";
import { PROVIDER_PROTOCOLS } from "../loom/providers/config.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const root = fromFileUrl(import.meta.resolve("../"));
const sessionUrl = toFileUrl(join(root, "loom", "session.ts")).href;

const PRELOADS: Record<string, string> = {
  // run() throws; the `finally` in main still closes the session, so teardown is real.
  run: [
    "import { Session } from " + JSON.stringify(sessionUrl) + ";",
    'Session.prototype.run = function () { return Promise.reject(new Error("INJECTED run fault")); };',
  ].join("\n"),
  // Session.open throws a FAULT whose text is exactly what the old regex matched on — `No such file`,
  // `not found`. Only its class says what it is, and it is not a UsageError.
  open: [
    "import { Session } from " + JSON.stringify(sessionUrl) + ";",
    'Session.open = () => Promise.reject(new Deno.errors.NotFound("No such file or directory (os error 2): INJECTED open fault, not found"));',
  ].join("\n"),
  // close() does its real work and THEN throws, as a trace write failing at the end would.
  close: [
    "import { Session } from " + JSON.stringify(sessionUrl) + ";",
    "const real = Session.prototype.close;",
    "Session.prototype.close = async function (...a) {",
    "  await real.apply(this, a);",
    '  throw new Error("INJECTED close fault");',
    "};",
  ].join("\n"),
};

async function loom(
  args: string[],
  fault?: keyof typeof PRELOADS,
  provider?: string,
  setup?: (workdir: string) => Promise<void>,
  after?: (workdir: string) => void,
) {
  const workdir = await scratchDir("loom-exit-");
  await setup?.(workdir);
  const script = join(workdir, "script.json");
  await Deno.writeTextFile(script, JSON.stringify([{ final: "DONE" }]));
  const pre: string[] = [];
  if (fault) {
    const p = join(workdir, "preload.js");
    await Deno.writeTextFile(p, PRELOADS[fault]);
    pre.push("--preload", p);
  }
  const out = await new Deno.Command(Deno.execPath(), {
    args: [
      "run",
      "-A",
      ...pre,
      join(root, "loom", "main.ts"),
      "--provider",
      provider ?? "scripted:" + script,
      ...args,
    ],
    cwd: workdir,
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  }).output();
  const dec = new TextDecoder();
  try {
    after?.(workdir);
  } finally {
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
  return { code: out.code, out: dec.decode(out.stdout), err: dec.decode(out.stderr) };
}

Deno.test("exit codes: a usage error thrown from the parser is 2, printed as one line", async () => {
  const r = await loom(["task", "--no-such-flag"]);
  assertEquals(r.code, 2, r.err);
  assertStringIncludes(r.err, "unknown option --no-such-flag");
  assertEquals(r.err.includes("harness fault"), false, r.err);
  // An unreadable --task-file is the command being wrong too, and it is a throw from deeper in main.
  const f = await loom(["--task-file", "/nonexistent/loom-task.txt"]);
  assertEquals(f.code, 2, f.err);
  assertStringIncludes(f.err, "--task-file");
});

Deno.test("exit codes: the control — the same run with no fault injected exits 0", async () => {
  const r = await loom(["task"]);
  assertEquals(r.code, 0, r.err);
  assertStringIncludes(r.out, "DONE");
});

Deno.test("exit codes: a harness fault during run() is 1, with the error printed", async () => {
  const r = await loom(["task"], "run");
  assertEquals(r.code, 1, r.err);
  assertStringIncludes(r.err, "[loom] harness fault");
  assertStringIncludes(r.err, "INJECTED run fault");
});

Deno.test("exit codes: a fault in close() is 1, even after a run that succeeded", async () => {
  const r = await loom(["task"], "close");
  assertEquals(r.code, 1, r.err);
  assertStringIncludes(r.out, "DONE");
  assertStringIncludes(r.err, "INJECTED close fault");
});

Deno.test("exit codes: a bad provider spec is 2, and WHICH half refuses it depends on the half", async () => {
  const bad = await scratchDir("loom-exit-bad-");
  const notJson = join(bad, "script.json");
  await Deno.writeTextFile(notJson, "{not json");
  // TWO DOORS, and this test names which one refuses what (2026-10-05):
  //
  //   RESOLUTION (config.ts) reads the shapes - a spec whose first half is not a PROTOCOL, one with no model -
  //   and refuses with the types it may name, which is the message a person can act on.
  //   THE FACTORY opens the path and the endpoint, so it is what refuses a file that is missing or is not
  //   a script, and an `openai:` one-off with no endpoint.
  const resolved = [
    "nope:model", // not a type
    "bedrock:", // a type, and no model id
  ];
  const factory = [
    "scripted:/nonexistent/loom-script.json", // a path the user gave that is not there
    "scripted:" + notJson, // a file that is not a script (this one used to exit 1)
    "openai:qwen38", // a one-off with no endpoint
  ];
  // In PARALLEL: each is its own process and they share nothing, so five spawns cost one.
  const runs = await Promise.all(
    [...resolved, ...factory].map((spec) => loom(["task"], undefined, spec)),
  );
  [...resolved, ...factory].forEach((spec, k) => {
    const r = runs[k];
    assertEquals(r.code, 2, spec + ": " + r.err);
    assertEquals(r.err.includes("harness fault"), false, spec + ": " + r.err);
  });
  assertStringIncludes(runs[0].err, '"nope" is not a PROTOCOL', "nope:model");
  assertStringIncludes(
    runs[0].err,
    "Protocols: " + PROVIDER_PROTOCOLS.join(", "),
    "and the message names every type a one-off may carry",
  );
  assertStringIncludes(runs[1].err, "has no model of its own", "bedrock:");
  for (const k of [2, 3, 4]) {
    assertStringIncludes(runs[k].err, "bad provider", runs[k].err.slice(0, 80));
  }
  await Deno.remove(bad, { recursive: true });
});

Deno.test('exit codes: a fault in Session.open is 1 even when its message says "not found"', async () => {
  const r = await loom(["task"], "open");
  assertEquals(r.code, 1, r.err);
  assertStringIncludes(r.err, "[loom] harness fault");
  assertStringIncludes(r.err, "INJECTED open fault");
});

Deno.test("exit codes: a task run whose model call fails permanently (HTTP 400) is 1, not 0", async () => {
  // A real OpenAI-compatible endpoint that refuses every request, so the failure travels the real path:
  // the openai client, the retry layer (a 400 is not retried), the agent loop, the rollout result.
  let calls = 0;
  const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen() {} }, () => {
    calls++;
    return Response.json(
      { error: { message: "INJECTED permanent 400", type: "invalid_request_error" } },
      { status: 400 },
    );
  });
  try {
    const url = "http://127.0.0.1:" + server.addr.port + "/v1";
    const r = await loom(["task", "--task-ttl", "60"], undefined, "openai:m@" + url);
    assertEquals(r.code, 1, "a provider error must not report success: " + r.out + r.err);
    assertStringIncludes(r.out + r.err, "INJECTED permanent 400");
    assertEquals(
      r.err.includes("--task-ttl exceeded"),
      false,
      "it failed on the error, not the clock",
    );
    assertEquals(calls > 0, true, "the endpoint was reached");
  } finally {
    await server.shutdown();
  }
});

// A conversation written before messages carried `from` is refused (9ef950b). That is input the user can
// act on (move it aside), so it is bad USAGE: exit 2, one line, no stack. It was a "harness fault" with a
// stack trace and exit 1. Falsified by `UnconvertedConversationError extends Error` (not UsageError).
Deno.test("exit codes: an old-format conversation is 2, one line naming the file and what it is", async () => {
  let file = "";
  const r = await loom(["--resume", "old", "task"], undefined, undefined, async (workdir) => {
    await Deno.mkdir(join(workdir, ".loom", "sessions", "old"), { recursive: true });
    file = join(workdir, ".loom", "sessions", "old", "conversation.jsonl");
    await Deno.writeTextFile(file, JSON.stringify({ role: "user", content: "hi" }) + "\n");
    file = Deno.realPathSync(file); // what loom names: the resolved path
  });
  assertEquals(r.code, 2, r.err);
  assertEquals(r.err.includes("harness fault"), false, r.err);
  const lines = r.err.split("\n").filter((l) => l.trim());
  assertEquals(lines.length, 1, "one line, no stack: " + r.err);
  assertStringIncludes(r.err, "conversation.jsonl");
  assertStringIncludes(r.err, file + " is a conversation in loom's OLD format");
  assertEquals(r.err.includes("deno task"), false, "names no command that is gone: " + r.err);
});

/** The first file under `dir` whose path matches. */
function find(dir: string, ok: (p: string) => boolean): string | undefined {
  for (const e of Deno.readDirSync(dir)) {
    const p = join(dir, e.name);
    if (e.isFile && ok(p)) return p;
    if (e.isDirectory) {
      const hit = find(p, ok);
      if (hit) return hit;
    }
  }
  return undefined;
}

// A CONTENT REFUSAL is exit 3 — neither an answer (0) nor a fault (1) — and meta.json says `refused`
// (`RolloutResult.outcome`; the unit tests are tests/poisoned_history_test.ts, CONTENT REFUSALS).

Deno.test("cli: a task whose model filters the content exits 3 and meta.json records outcome `refused`", async () => {
  let calls = 0;
  const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen() {} }, async (req) => {
    await req.body?.cancel();
    calls++;
    return completionSseResponse({
      choices: [{ message: { role: "assistant", content: "" }, finish_reason: "content_filter" }],
    });
  });
  const workdir = await scratchDir("loom-refusal-cli-");
  try {
    const out = await new Deno.Command(Deno.execPath(), {
      args: [
        "run",
        "-A",
        new URL("../loom/main.ts", import.meta.url).pathname,
        "--provider",
        "openai:m@http://127.0.0.1:" + server.addr.port + "/v1",
        "--task-ttl",
        "60",
        "task",
      ],
      cwd: workdir,
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
    }).output();
    const text = new TextDecoder().decode(out.stdout) + new TextDecoder().decode(out.stderr);
    assertEquals(out.code, 3, text);
    assertEquals(calls, 1, "one request: nothing retried it");
    assertStringIncludes(text, "the provider refused this content");
    const metaPath = find(workdir, (p) => /run-[^/]+\/meta\.json$/.test(p));
    assert(metaPath, "no run meta.json under " + workdir + ":\n" + text);
    const meta = JSON.parse(Deno.readTextFileSync(metaPath));
    // MUTANT: drop `outcome` from the meta written at close — this is undefined.
    assertEquals(meta.outcome, "refused");
    assertEquals(meta.refusal.signal, "finish_reason: content_filter");
  } finally {
    await server.shutdown();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

// A `.jsonl` --task-file is a CONVERSATION (`tracking:task-file-conversation-history`, Xiaohu's decision
// of 2026-09-28): its last message is the live request. Refusals are bad USAGE, before any request.
const SEED = [
  { role: "user", from: "human", content: "SEEDED: read notes.md, then write the summary" },
  {
    role: "assistant",
    from: "agent",
    content: "",
    tool_calls: [{ id: "t1", type: "function", function: { name: "repl_run", arguments: "{}" } }],
  },
  { role: "tool", from: "tool", name: "repl_run", tool_call_id: "t1", content: "SEEDED notes" },
  { role: "assistant", from: "agent", content: "SEEDED: read it, summary next" },
];
const REQUEST = { role: "user", from: "human", content: "NEW REQUEST: also add a test" };
const writeSeed = (msgs: unknown[], name = "seed.jsonl") => async (workdir: string) => {
  await Deno.writeTextFile(
    join(workdir, name),
    msgs.map((m) => JSON.stringify(m)).join("\n") + "\n",
  );
};

Deno.test("exit codes: a .jsonl --task-file unreadable, unpaired, not ending in a user message, or seeding a used --resume is 2", async () => {
  const [gone, unpaired, endsAssistant, used] = await Promise.all([
    loom(["--task-file", "/nonexistent/seed.jsonl"]),
    // MUTANT: skip `loadTaskConversation`'s pairing check — this becomes a run (the resume heals the orphan): exit 0.
    loom(
      ["--task-file", "seed.jsonl"],
      undefined,
      undefined,
      writeSeed([SEED[0], SEED[1], REQUEST]),
    ),
    // MUTANT: drop the last-message-is-user check in `loadTaskConversation` — the seed's own last reply
    // is sent as the task, and the run exits 0.
    loom(["--task-file", "seed.jsonl"], undefined, undefined, writeSeed(SEED)),
    // MUTANT: drop the `opts.seed && onDisk?.length` refusal in Session.open — the fixture is merged: exit 0.
    loom(["--task-file", "seed.jsonl", "--resume", "used"], undefined, undefined, async (w) => {
      await writeSeed([...SEED, REQUEST])(w);
      await Deno.mkdir(join(w, ".loom", "sessions", "used"), { recursive: true });
      await writeSeed([REQUEST], join(".loom", "sessions", "used", "conversation.jsonl"))(w);
    }),
  ]);
  for (
    const [r, says] of [
      [gone, "cannot read --task-file /nonexistent/seed.jsonl"],
      [unpaired, "--task-file seed.jsonl: line 2 calls a tool (id t1) whose result is not"],
      [
        endsAssistant,
        "--task-file seed.jsonl: line 4 is the last message and its role is assistant; the last must be a USER message",
      ],
      [used, "--task-file seed.jsonl cannot seed "],
    ] as const
  ) {
    assertEquals(r.code, 2, r.err);
    assertStringIncludes(r.err, says);
    assertEquals(r.err.trim().split("\n").length, 1, "one line, no stack: " + r.err);
  }
});

Deno.test("cli: a .jsonl --task-file seeds the FIRST request — its messages, the last as the request, once — and a .txt holding the same JSON is text", async () => {
  const bodies: { messages: { role: string; content: unknown }[] }[] = [];
  const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen() {} }, async (req) => {
    bodies.push(await req.json());
    return completionSseResponse({
      choices: [{ message: { role: "assistant", content: "DONE" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 4321, completion_tokens: 2, total_tokens: 4323 },
    });
  });
  const endpoint = "openai:m@http://127.0.0.1:" + server.addr.port + "/v1";
  let meta: Record<string, unknown> = {};
  let trace: unknown[] = [];
  let convo: unknown[] = [];
  const TXT_REQUEST = { ...REQUEST, content: "TXT REQUEST" };
  try {
    const [r, txt] = await Promise.all([
      loom(
        ["--task-file", "seed.jsonl", "--task-ttl", "60"],
        undefined,
        endpoint,
        writeSeed([...SEED, REQUEST]),
        (workdir) => {
          const m = find(workdir, (p) => /run-[^/]+\/meta\.json$/.test(p));
          assert(m, "no run meta.json under " + workdir);
          meta = JSON.parse(Deno.readTextFileSync(m));
          // Either stored form: the run keeps its root trace gzipped once it ends (`loom/run_gzip.ts`).
          const t = find(workdir, (p) => /root\/trace\/trace\.jsonl(\.gz)?$/.test(p));
          assert(t, "no root trace under " + workdir);
          trace = runTextSync(t.replace(/\.gz$/, "")).trim().split("\n").map((l) => JSON.parse(l));
          const c = find(
            join(workdir, ".loom", "sessions"),
            (p) => p.endsWith("conversation.jsonl"),
          );
          assert(c, "no conversation.jsonl for the run under " + workdir);
          convo = Deno.readTextFileSync(c).trim().split("\n").map((l) => JSON.parse(l));
        },
      ),
      // The rule is the EXTENSION, never the content: the same JSON lines in a .txt are one text task.
      // MUTANT: `isConversationTaskFile` sniffs the content (`JSON.parse` of the first line succeeds) — this
      // run seeds a conversation and its first request has six messages, not two.
      loom(
        ["--task-file", "seed.txt", "--task-ttl", "60"],
        undefined,
        endpoint,
        writeSeed([...SEED, TXT_REQUEST], "seed.txt"),
      ),
    ]);
    assertEquals(r.code, 0, r.err);
    assertStringIncludes(r.out, "DONE");
    assertEquals(txt.code, 0, txt.err);
    // The FIRST request is the wire proof: system, the four seeded messages in order, then the request —
    // ONCE. MUTANT: `isConversationTaskFile` returns false — the file is one text task (system + user).
    // MUTANT: seed ALL the file's messages (`seed: msgs`) — the request is sent twice (seven messages).
    // MUTANT: `resume = onDisk && trim(onDisk)` (ignore opts.seed) — the request is system + task only.
    const first = bodies.find((b) => JSON.stringify(b).includes("NEW REQUEST"));
    assert(first, "no request carried the .jsonl run's request");
    const sent = first.messages;
    // Between the seed and the request: the TASK's opening (a notice, the entry read, its result) — a seed is
    // a new task run, not a resume (`Session.open`).
    assertEquals(sent.map((m) => m.role), [
      "system",
      "user",
      "assistant",
      "tool",
      "assistant",
      "user",
      "assistant",
      "tool",
      "user",
    ]);
    assertStringIncludes(JSON.stringify(sent[1].content), "SEEDED: read notes.md");
    assertStringIncludes(JSON.stringify(sent[3].content), "SEEDED notes");
    assertStringIncludes(JSON.stringify(sent[7].content), "unattended-task");
    assertStringIncludes(JSON.stringify(sent[8].content), "NEW REQUEST: also add a test");
    assertEquals(
      JSON.stringify(sent).split("NEW REQUEST").length - 1,
      1,
      "the request exactly once",
    );
    // The .txt run: ONE user message whose text is the file, JSON and all.
    const asText = bodies.find((b) => JSON.stringify(b).includes("TXT REQUEST"));
    assert(asText, "no request carried the .txt run's content");
    // (after the task's opening: its notice, the entry read and its result)
    assertEquals(asText.messages.map((m) => m.role), [
      "system",
      "user",
      "assistant",
      "tool",
      "user",
    ]);
    assertStringIncludes(JSON.stringify(asText.messages[4].content), "SEEDED: read notes.md");
    assertEquals(txt.err.includes("seeded"), false, "a .txt is not a conversation: " + txt.err);
    // The seed's size, on stderr and in meta.json.
    // MUTANT: drop `this.#firstRequestTokens ??= ...` in agent.ts — firstRequestTokens is null.
    assertStringIncludes(
      r.err,
      "[loom] --task-file: seeded 4 message(s) from seed.jsonl, then its last line as the request",
    );
    assertStringIncludes(r.err, "[loom] --task-file: first request billed 4321 input tokens");
    // `messages` is the WHOLE file, the request included. MUTANT: drop the `task` key from
    // Session.#close's meta — this is undefined; `messages: h.messages.length` — this is 4.
    assertEquals(meta.task, { path: "seed.jsonl", messages: 5, firstRequestTokens: 4321 });
    assertEquals(meta.history, undefined, "the old key is gone");
    // Provenance by OFFSET: the root trace's first `messages` lines ARE the file, the rest the run's own.
    assertEquals(trace.slice(0, 4), SEED);
    assertEquals(trace.slice(4, 7).map((m) => (m as { from?: string }).from), [
      "loom",
      "loom",
      "tool",
    ]);
    assertStringIncludes(JSON.stringify(trace[7]), "NEW REQUEST");
    assertEquals(
      JSON.stringify(trace).split("NEW REQUEST").length - 1,
      1,
      "trace: the request once",
    );
    // The run's own conversation holds the seed, then the request once — resumable like any other.
    // MUTANT: `let rewrite = false` in Session.open — only the run's own turns are appended, no seed.
    // (Dropping only the `opts.seed !== undefined` term is EQUIVALENT: a new session reads as `[]`, so
    // the length test already fires.)
    assertEquals(convo.slice(0, 4), SEED);
    assertEquals(
      JSON.stringify(convo).split("NEW REQUEST").length - 1,
      1,
      "conversation: the request once",
    );
    assertEquals(
      r.err.includes("resumed"),
      false,
      "a seeded run is not announced as a resume: " + r.err,
    );
  } finally {
    await server.shutdown();
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
