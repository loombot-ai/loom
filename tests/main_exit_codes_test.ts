// loom's EXIT CODE for a throw, through the real `main.ts` as a child process: 2 = the command was wrong,
// 1 = the run failed (`loom-hq/docs/runner.md` §Exit code). The outer catch used to answer 2 for EVERY throw, so a
// harness fault in `Session.open` or `session.close()` read as bad usage.
//
// `loom` is a conversation and needs a terminal on stdin, so every case past the parser runs under the pty
// fixture (tests/fixtures/tui_pty.ts `atTerminal`), which hands back the exit code and stderr. Skipped, said out loud, where no pty can be had.
//
// A fault is INJECTED with `deno run --preload`: the preload imports the same `session.ts` module `main.ts`
// does (one URL, one instance) and replaces a `Session` method before `main` runs. Nothing in loom knows about
// it, so the process under test is the shipped entry point unchanged.
import { assertEquals, assertStringIncludes } from "@std/assert";
import { fromFileUrl, join, toFileUrl } from "@std/path";
import { PROVIDER_PROTOCOLS } from "../loom/providers/config.ts";
import { atTerminal, ptySupport } from "./fixtures/tui_pty.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const root = fromFileUrl(import.meta.resolve("../"));
const sessionUrl = toFileUrl(join(root, "loom", "session.ts")).href;

const missing = await ptySupport();
if (missing) console.log("exit-code pty tests SKIPPED: " + missing);

const PRELOADS: Record<string, string> = {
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

/**
 * `loom <args>` at a terminal (`atTerminal`). `converse`: the screen text to wait for (the welcome, or an
 * answer) before Ctrl-D ends the conversation; absent, loom is expected to exit on its own before any UI.
 */
async function loom(
  args: string[],
  { fault, provider, setup, converse }: {
    fault?: keyof typeof PRELOADS;
    provider?: string;
    setup?: (workdir: string) => Promise<void>;
    converse?: string;
  } = {},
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
  try {
    return await atTerminal(workdir, [
      Deno.execPath(),
      "run",
      "-A",
      ...pre,
      join(root, "loom", "main.ts"),
      "--provider",
      provider ?? "scripted:" + script,
      ...args,
    ], { converse });
  } finally {
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
}

const withPty = (name: string, fn: () => Promise<void>) =>
  Deno.test({ name, ignore: missing !== null, sanitizeResources: false, fn });

Deno.test("exit codes: a usage error thrown from the parser is 2, printed as one line", async () => {
  // The parser runs before the terminal is asked for, so a pipe is enough here.
  const out = await new Deno.Command(Deno.execPath(), {
    args: [
      "run",
      "-A",
      join(root, "loom", "main.ts"),
      "--provider",
      "scripted:x.json",
      "--no-such-flag",
    ],
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  }).output();
  const err = new TextDecoder().decode(out.stderr);
  assertEquals(out.code, 2, err);
  assertStringIncludes(err, "unknown option --no-such-flag");
  assertEquals(err.includes("harness fault"), false, err);
});

Deno.test("exit codes: a second positional is a usage error, 2, and no conversation is written", async () => {
  // `loom fix the bug` sent "fix" and dropped the rest. The message is ONE argument (`loom "fix the bug"`).
  const dir = await scratchDir("loom-exit-words-");
  const script = join(dir, "script.json");
  await Deno.writeTextFile(script, JSON.stringify([{ final: "DONE" }]));
  const out = await new Deno.Command(Deno.execPath(), {
    args: [
      "run",
      "-A",
      join(root, "loom", "main.ts"),
      "--provider",
      "scripted:" + script,
      "fix",
      "the",
      "bug",
    ],
    cwd: dir,
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  }).output();
  const err = new TextDecoder().decode(out.stderr);
  assertEquals(out.code, 2, err);
  assertStringIncludes(err, '"fix the bug"');
  assertEquals(err.includes("harness fault"), false, err);
  const sessions = await Deno.stat(join(dir, ".loom", "sessions")).then(() => true, () => false);
  assertEquals(sessions, false, "no session was opened");
});

withPty(
  "exit codes: the control — a conversation ended with Ctrl-D, nothing injected, exits 0",
  async () => {
    const r = await loom(["task"], { converse: "DONE" });
    assertEquals(r.code, 0, r.err);
  },
);

withPty(
  "exit codes: a fault in close() is 1, even after a conversation that went well",
  async () => {
    const r = await loom(["task"], { fault: "close", converse: "DONE" });
    assertEquals(r.code, 1, r.err);
    assertStringIncludes(r.err, "[loom] harness fault");
    assertStringIncludes(r.err, "INJECTED close fault");
  },
);

withPty(
  "exit codes: a bad provider spec is 2, and WHICH half refuses it depends on the half",
  async () => {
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
    // In PARALLEL: each is its own process and pty, and they share nothing, so five spawns cost one.
    const runs = await Promise.all(
      [...resolved, ...factory].map((spec) => loom(["task"], { provider: spec })),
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
  },
);

withPty(
  'exit codes: a fault in Session.open is 1 even when its message says "not found"',
  async () => {
    const r = await loom(["task"], { fault: "open" });
    assertEquals(r.code, 1, r.err);
    assertStringIncludes(r.err, "[loom] harness fault");
    assertStringIncludes(r.err, "INJECTED open fault");
  },
);

// A conversation written before messages carried `from` is refused (9ef950b). That is input the user can
// act on (move it aside), so it is bad USAGE: exit 2, one line, no stack. It was a "harness fault" with a
// stack trace and exit 1. Falsified by `UnconvertedConversationError extends Error` (not UsageError).
withPty(
  "exit codes: an old-format conversation is 2, one line naming the file and what it is",
  async () => {
    let file = "";
    const r = await loom(["--resume", "old", "task"], {
      setup: async (workdir) => {
        await Deno.mkdir(join(workdir, ".loom", "sessions", "old"), { recursive: true });
        file = join(workdir, ".loom", "sessions", "old", "conversation.jsonl");
        await Deno.writeTextFile(file, JSON.stringify({ role: "user", content: "hi" }) + "\n");
        file = Deno.realPathSync(file); // what loom names: the resolved path
      },
    });
    assertEquals(r.code, 2, r.err);
    assertEquals(r.err.includes("harness fault"), false, r.err);
    const lines = r.err.split("\n").filter((l) => l.trim());
    assertEquals(lines.length, 1, "one line, no stack: " + r.err);
    assertStringIncludes(r.err, "conversation.jsonl");
    assertStringIncludes(r.err, file + " is a conversation in loom's OLD format");
    assertEquals(r.err.includes("deno task"), false, "names no command that is gone: " + r.err);
  },
);

removeScratchAtEnd();
