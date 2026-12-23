// The ROOT agent is told which front end it talks through, in one line of its system prompt — and nothing
// else is: a sub-agent's person is its parent. Pinned here: each front end's line, the ABSENT case being
// byte-identical to the prompt from before the option existed, root-only (a child and the root's own
// compactor), the wiring at every door (main.ts "terminal" in either mode; loom acp "client", always), and
// the resume notice in both directions and its absence when unchanged or unknown.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { buildSystem, FRONT_END_LINE, type FrontEnd } from "../loom/worker/system_prompt.ts";
import { DEFAULT_MAX_CONTEXT, Rollout } from "../loom/worker/rollout.ts";
import type { AgentWorker } from "../loom/worker/agent.ts";
import { Session, type SessionOptions } from "../loom/session.ts";
import { appendSession, readSession } from "../loom/sessions.ts";
import { parseFlags } from "../loom/flags.ts";
import { sessionOptions } from "../loom/main.ts";
import { LoomBackend } from "../loom/acp/backend.ts";
import type { ChatMessage } from "../loom/providers/types.ts";
import { testProvider } from "./rollout_fixtures.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const WEB = FRONT_END_LINE.web;
const TERMINAL = FRONT_END_LINE.terminal;
const CLIENT = FRONT_END_LINE.client;
const EVERY: FrontEnd[] = ["web", "terminal", "client"];

Deno.test("front end: the three interfaces' lines, byte for byte — web and terminal unchanged", () => {
  // Written out, so a reword of any line is a decision this test makes visible. web and terminal are the
  // lines from before `client` existed, unchanged.
  // MUTANT: reword any entry of FRONT_END_LINE. Its equality fails.
  assertEquals(
    WEB,
    "You are talking to a person through the loombot web page; they may not be at this machine. Show a file " +
      "rather than naming a path — `![alt](path)` for an image, or the file viewer.",
  );
  assertEquals(
    TERMINAL,
    "You are talking to a person in a terminal on this machine. A terminal cannot draw an image — " +
      "`![alt](path)` in your reply shows only as its text and path, so name the path; the web-only library " +
      "entries (apps, the file viewer) do not work here.",
  );
  assertEquals(CLIENT, "A client program shows your replies, and a person may answer them.");
});

function systemOf(m: ChatMessage[]): string {
  assertEquals(m[0].role, "system");
  return m[0].content as string;
}

Deno.test("front end: each one's line is in the prompt, and only its own", () => {
  // MUTANT: swap two entries of FRONT_END_LINE's lookup (web -> terminal). The asserts for both fail.
  for (const fe of EVERY) {
    const told = buildSystem({ allowSh: true }, "", [], fe);
    assertStringIncludes(told, FRONT_END_LINE[fe], fe);
    for (const other of EVERY) {
      if (other !== fe) {
        assert(!told.includes(FRONT_END_LINE[other]), fe + " must not carry " + other);
      }
    }
  }
  // What the lines claim, so an edit that drops a claim is seen: the web page draws a markdown image, the
  // terminal does not, and neither names an address (ruling 4: no URL or port).
  assertStringIncludes(WEB, "![alt](path)");
  assertStringIncludes(TERMINAL, "name the path");
  for (const line of [WEB, TERMINAL, CLIENT]) {
    assert(!/https?:|localhost|127\.0\.0\.1|:\d{2,5}\b/.test(line), "no URL or port: " + line);
    assert(!line.includes("\n"), "ONE line");
  }
});

Deno.test("front end: ABSENT is byte-identical to the prompt without the option, for every shape", () => {
  // The rule addDirs follows: a run that never heard of the option gets the prompt it always had. Stated as
  // an equality with the web prompt minus exactly its line, so ANY other byte the option adds is caught.
  // MUTANT: make the absent branch "" -> "\n" (a stray blank line). Fails on every shape.
  const shapes: [Parameters<typeof buildSystem>[0], string, string[]][] = [
    [{}, "", []],
    [{ allowSh: true, shell: "bash" }, "# ctx\nlibrary", ["/elsewhere"]],
    [{ allowSh: false, shell: "bash" }, "ctx", []],
  ];
  for (const [caps, ctx, dirs] of shapes) {
    const absent = buildSystem(caps, ctx, dirs);
    assertEquals(buildSystem(caps, ctx, dirs, undefined), absent);
    for (const fe of EVERY) {
      const told = buildSystem(caps, ctx, dirs, fe);
      assertEquals(
        told.replace("\n\n" + FRONT_END_LINE[fe], ""),
        absent,
        "only the line differs: " + fe,
      );
    }
    for (const fe of EVERY) assert(!absent.includes(FRONT_END_LINE[fe]), fe);
    assert(!/front end|loombot web page|in a terminal on this machine/.test(absent));
  }
});

Deno.test("front end: the ROOT is told and a SUB-AGENT is not", async () => {
  // MUTANT: add "frontEnd: this.opts.frontEnd" to Rollout.#common. The child's prompt then carries the line.
  const workdir = await scratchDir("loom-frontend-kid-");
  const provider = testProvider({
    generate: () => new Promise((r) => setTimeout(() => r({ text: "ok", toolCalls: [] }), 20)),
  });
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "",
    workdir,
    logDir: join(workdir, "logs"),
    provider,
    rolloutTtlSec: 60,
    mode: "interactive",
    frontEnd: "web",
  });
  try {
    const root = rollout.start();
    const kid = await rollout.spawn({ task: "CHILD-TASK", name: "kid" }, root);
    const rootSys = systemOf(root.transcript);
    const kidSys = systemOf((kid as AgentWorker).transcript);
    assertStringIncludes(rootSys, WEB, "the root is told");
    assert(!kidSys.includes(WEB) && !kidSys.includes(TERMINAL), "the child is not");
    // And that is the ONLY difference: the child is not missing anything else the root has.
    assertEquals(rootSys.replace("\n\n" + WEB, ""), kidSys);
  } finally {
    await rollout.close();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

Deno.test("front end: main.ts says terminal in both modes - one line per interface, never per mode", () => {
  // MUTANT: make task mode pass nothing again (`ctx.mode === "interactive" ? ... : {}`). The task assert fails.
  const args = parseFlags(["--provider", "scripted:x.json"]);
  const ctx = { workdir: "/w", task: "", sessionFile: "/w/c.jsonl" };
  assertEquals(sessionOptions(args, { ...ctx, mode: "interactive" }).frontEnd, "terminal");
  assertEquals(sessionOptions(args, { ...ctx, mode: "task" }).frontEnd, "terminal");
});

/** The system prompt `loom acp`'s root was given — read from the run's `prompt/system-*.md`. */
async function acpSystemPrompt(): Promise<string> {
  const dir = await scratchDir("loom-frontend-acp-");
  const script = join(dir, "s.json");
  await Deno.writeTextFile(script, JSON.stringify([{ final: "ACK" }]));
  const backend = new LoomBackend({
    args: parseFlags([]),
    defaultSpec: "scripted:" + script,
    resolve: (spec) => ({ spec: spec ?? "scripted:" + script }),
    traceDir: join(dir, "traces"),
    version: "test",
    log: () => {},
  });
  try {
    const { sessionId } = await backend.newSession({ cwd: dir, mcpServers: [] });
    await backend.prompt(sessionId, "hello", () => {});
    await backend.close();
    const session = join(dir, "traces", sessionId);
    const run = [...Deno.readDirSync(session)].find((e) => e.name.startsWith("run-"))!.name;
    const prompt = [...Deno.readDirSync(join(session, run, "prompt"))].find((e) =>
      e.name.startsWith("system-")
    )!.name;
    return Deno.readTextFileSync(join(session, run, "prompt", prompt));
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}

Deno.test("front end: loom acp tells the root a client shows its replies", async () => {
  // MUTANT: drop the frontEnd line from LoomBackend.#open. The first assert fails.
  const sys = await acpSystemPrompt();
  assertStringIncludes(sys, CLIENT);
  for (const fe of ["web", "terminal"] as const) {
    assert(!sys.includes(FRONT_END_LINE[fe]), fe);
  }
});

// ── the resume notice ─────────────────────────────────────────────────────────

const HIST: ChatMessage[] = [
  { role: "user", from: "human", content: "hello from before" },
  { role: "assistant", from: "agent", content: "hi" },
];

/** A conversation with one EARLIER run whose run.json says prev (undefined: a run.json with no frontEnd;
 * null: no run.json at all, a run that predates it). Opened with now. */
async function reopen(prev: FrontEnd | undefined | null, now: FrontEnd | undefined) {
  const workdir = await scratchDir("loom-frontend-resume-");
  const folder = join(workdir, ".loom", "sessions", "c");
  const file = join(folder, "conversation.jsonl");
  Deno.mkdirSync(join(folder, "run-20200101T000000"), { recursive: true });
  appendSession(file, HIST);
  if (prev !== null) {
    const rec = { pid: 1, startedAt: "2020-01-01T00:00:00Z", ...(prev ? { frontEnd: prev } : {}) };
    Deno.writeTextFileSync(join(folder, "run-20200101T000000", "run.json"), JSON.stringify(rec));
  }
  const script = join(workdir, "s.json");
  Deno.writeTextFileSync(script, JSON.stringify([{ final: "ACK" }]));
  const session = await Session.open({
    maxContext: DEFAULT_MAX_CONTEXT,
    workdir,
    provider: "scripted:" + script,
    task: "",
    mode: "interactive",
    sessionFile: file,
    ...(now ? { frontEnd: now } : {}),
  });
  const notices = () =>
    session.resumed.filter((m) =>
      m.from === "loom" && (m.about as { kind: string }).kind === "front-end"
    );
  const done = async () => {
    await session.close();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  };
  return { session, file, notices, done };
}

function text(m: ChatMessage): string {
  return JSON.stringify(m.content);
}

Deno.test("resume notice: web -> terminal says so, ONCE, and it reaches the conversation file", async () => {
  // MUTANT: return undefined unconditionally from frontEndNotice. No notice, both notice tests fail.
  const r = await reopen("web", "terminal");
  try {
    const n = r.notices();
    assertEquals(n.length, 1);
    assertStringIncludes(
      text(n[0]),
      "[loom] resumed in a terminal; this conversation was last open in the loombot web page.",
    );
    // It is the LAST thing the root is resumed with, after the history and before anything new.
    const root = r.session.start();
    assertEquals(root.transcript.at(-1), n[0]);
    // And it is SAVED like any new message — appended once, not counted as already on disk.
    r.session.send("next");
    const { until } = await import("./poll.ts");
    await until("the turn to be saved", () => readSession(r.file).length >= 5);
    const disk = readSession(r.file);
    assertEquals(disk.filter((m) => m.from === "loom").length, 1, JSON.stringify(disk));
    assertEquals(disk[2].from, "loom", "right after the history it resumed");
    // This run records its OWN front end, for the next one to compare with.
    const rec = JSON.parse(Deno.readTextFileSync(join(r.session.runDir, "run.json")));
    assertEquals(rec.frontEnd, "terminal");
  } finally {
    await r.done();
  }
});

Deno.test("resume notice: terminal -> web says so the other way round", async () => {
  const r = await reopen("terminal", "web");
  try {
    const n = r.notices();
    assertEquals(n.length, 1);
    assertStringIncludes(
      text(n[0]),
      "[loom] resumed in the loombot web page; this conversation was last open in a terminal.",
    );
  } finally {
    await r.done();
  }
});

Deno.test("resume notice: the client front end is named, and read back from run.json", async () => {
  // MUTANT: restore lastFrontEnd's web|terminal filter. The client -> terminal case says nothing.
  const cases: [FrontEnd, FrontEnd, string][] = [
    [
      "web",
      "client",
      "[loom] resumed in a client program; this conversation was last open in the loombot web page.",
    ],
    [
      "client",
      "terminal",
      "[loom] resumed in a terminal; this conversation was last open in a client program.",
    ],
  ];
  for (const [prev, now, said] of cases) {
    const r = await reopen(prev, now);
    try {
      const n = r.notices();
      assertEquals(n.length, 1, prev + " -> " + now);
      assertStringIncludes(text(n[0]), said);
    } finally {
      await r.done();
    }
  }
});

Deno.test("resume notice: NOTHING when unchanged, unknown, or this run names no front end", async () => {
  // MUTANT: drop "now === was" from frontEndNotice's guard. The unchanged cases then say "resumed in a
  // terminal; ... last open in a terminal".
  const cases: [FrontEnd | undefined | null, FrontEnd | undefined, string][] = [
    ["web", "web", "unchanged (web)"],
    ["terminal", "terminal", "unchanged (terminal)"],
    [null, "terminal", "the previous run has no run.json: it predates the record"],
    [undefined, "web", "the previous run recorded no front end (written before this)"],
    ["web", undefined, "this run names none (a test opening a session directly)"],
    ["pager" as FrontEnd, "web", "the previous run recorded a front end this build does not know"],
  ];
  for (const [prev, now, why] of cases) {
    const r = await reopen(prev, now);
    try {
      assertEquals(r.notices(), [], why);
      assertEquals(r.session.resumed.length, HIST.length, why);
      const rec = JSON.parse(Deno.readTextFileSync(join(r.session.runDir, "run.json")));
      assertEquals(rec.frontEnd, now, "run.json records exactly what was passed: " + why);
    } finally {
      await r.done();
    }
  }
});

Deno.test("session: whether traces are written is not an option (modes round 2)", () => {
  // `traces: false` was set at 31 test sites and nowhere else, and was a no-op at every one: `close()`
  // writes traces only when handed a result, and none of those sites ever closed with one.
  const o: Partial<SessionOptions> = {
    // @ts-expect-error traces is not an option
    traces: false,
  };
  assertEquals(Object.keys(o), ["traces"]);
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
