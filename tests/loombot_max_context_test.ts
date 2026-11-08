// THE CONTEXT WINDOW: asked for as a flag on 2026-09-23 ("How can I specify the context window size for
// agents in loombot? there is only provider, but I also need --max-context"), and moved 2026-10-05.
//
// **THE FLAG IS REFUSED NOW, AND THE WINDOW COMES FROM THE MODEL ENTRY** (Xiaohu, 2026-10-05). A window is
// a property of the MODEL and not of the machine: 200k is Claude's, 32k is a local vLLM's, and a machine
// that runs three models has three answers. So it sits beside the model in ~/.loom/config.json, and loombot
// reads it there - per session, at the moment the session is created.
//
// THIS FILE HOLDS BOTH HALVES OF THE CLAIM, and it used to hold one of them twice over (the flag on loombot's
// own side, then the flag after the separator). What has to hold now is:
//   1. the refusal NAMES the flag and says where the window lives, so an alias or a plist that worked
//      yesterday costs one line to fix; and
//   2. the number on the ENTRY reaches a session - the banner loombot prints on the way up, and
//      `Session.contextLimit`, which is the number a browser reads in a state frame.
// (2)'s last hop is the one `tests/loombot_loom_args_test.ts` used to cover through the separator. It is
// covered HERE now, through the path that replaced it, and with a window nothing in loom has (12345), so
// the number in the session can only have come from the file.
//
// THE REAL BINARY IS SPAWNED for the refusal and the banner, for the reason tests/auth_test.ts spawns it: a
// unit test cannot prove that `main()` prints what it read out of the file the child will read.
import { assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { agentSessionOptions, parseLoombotArgv, sessionOptionsFor } from "../loombot/serve.ts";
import { Registry } from "../loombot/registry.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { childEnv, scriptedProvider } from "./spawned.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const LOOMBOT = new URL("../loombot/main.ts", import.meta.url).pathname;

/** The parse that must have SUCCEEDED: every argv here is loombot's own, and none of them is the flag. */
function ok(argv: string[]) {
  const p = parseLoombotArgv(argv);
  if (p.kind !== "ok") {
    throw new Error(
      `expected a parse, got ${p.kind}: ${p.kind === "error" ? p.message : "(usage)"}`,
    );
  }
  return p.args;
}

/** loombot, run to completion. Only used for the paths that EXIT: a refusal, or --help. */
async function ran(args: string[], cwd: string, home: string = cwd) {
  const out = await new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", LOOMBOT, ...args],
    stdout: "piped",
    stderr: "piped",
    // Its own cwd and HOME: the cwd is the SCOPE, so a child inheriting the runner's would write
    // .loom/loombot/sessions.json into the repository.
    cwd,
    env: childEnv({ HOME: home }),
  }).output();
  const dec = new TextDecoder();
  return { code: out.code, err: dec.decode(out.stderr), out: dec.decode(out.stdout) };
}

Deno.test("loombot --max-context: REFUSED, and the refusal says the window is in the model entry", async () => {
  // THE THREE SPELLINGS the old tests used, each of which used to be a VALUE refusal (0, abc, -5 were
  // `is not a window`). They are now refused one step earlier and for a different reason - the flag has no
  // home on this command line - and the answer is a PLACE, which is strictly more useful than a rule about
  // what a window may be.
  //
  // MUTANT: put `max-context` back in loombot's `string` list. The flag parses, the assertion on the refusal
  // fails, and the window silently becomes the default for every session.
  const dir = await scratchDir("loombot-maxctx-");
  try {
    for (
      const argv of [["--max-context", "400000"], ["--max-context=0"], ["--max-context=abc"], [
        "--max-context",
      ]]
    ) {
      const r = await ran(argv, dir);
      assertEquals(r.code, 2, `${argv[0]} must be refused, not accepted: ${r.err}`);
      assertStringIncludes(r.err, "--max-context is not a loombot flag", argv.join(" "));
      assertStringIncludes(
        r.err,
        "belongs to the MODEL ENTRY",
        "and where the window lives instead",
      );
      assertStringIncludes(r.err, "~/.loom/config.json", "naming the file, not just the idea");
      assertStringIncludes(r.err, "maxContext", "and the field inside it");
    }
    // AND THE USAGE DOES NOT OFFER IT: a help text that offers what the parser refuses is the worst half
    // of both. PRE-EXISTING RED, fixed here 2026-10-05: the two assertions below used to require the
    // usage to CARRY the reasoning ("the CONTEXT WINDOW", "the model's ENTRY in that file"), which the
    // 19-line usage has not said since the refusals took that job over - so the test was asserting text
    // that is nowhere in the file at HEAD. The window being a SETTING is asserted in the refusal above,
    // where a person meets it.
    const help = await ran(["--help"], dir);
    assertEquals(help.code, 0, help.err);
    assertEquals(
      help.out.includes("--max-context"),
      false,
      "the usage must not name a flag its own parser refuses",
    );
    assertStringIncludes(help.out, "loom-hq/docs/runner.md", "and points at the docs for the why");
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

Deno.test("loombot: the entry's window reaches a SESSION, and the default stands when it names none", () => {
  // THE PRECEDENCE, in one place and without a process: a window is the ENTRY's, the default is only what
  // an entry that names none leaves, and the TURN CAP keeps the flag first - `--max-tokens` IS loombot's, so
  // a flag beats the entry there, while nothing can beat it for the window.
  const agent = ok([]).agent;
  assertEquals(
    agentSessionOptions(agent, "test:x").maxContext,
    DEFAULT_MAX_CONTEXT,
    "an entry that names no window leaves the default (from the constant, not a copy)",
  );
  assertEquals(
    agentSessionOptions(agent, "test:x", { maxContext: 3000 }).maxContext,
    3000,
    "and the entry's window beats that default",
  );
  assertEquals(
    agentSessionOptions(agent, "test:x", { maxTokens: 10 }).maxTokens,
    10,
    "an entry may carry the turn cap too",
  );
  assertEquals(
    agentSessionOptions(ok(["--max-tokens", "77"]).agent, "test:x", { maxTokens: 10 }).maxTokens,
    77,
    "and the FLAG beats the entry for the cap, because the flag is this run's decision",
  );
});

Deno.test("loombot: a session's contextLimit comes from the ENTRY, through the wiring main uses", async () => {
  const root = await scratchDir("loombot-maxctx-session-");
  const home = join(root, "home");
  await Deno.mkdir(home, { recursive: true });
  const script = join(root, "s.json");
  await Deno.writeTextFile(script, JSON.stringify([{ final: "ACK" }]));
  // 12345 IS A MADE-UP WINDOW, which is the point: nothing in loom has this number, so a session that runs
  // with it can only have read it out of the file - not from a flag (there is none) and not from the
  // default (200,000).
  scriptedProvider(home, script, "test", { maxContext: 12345 });
  const reg = new Registry({
    home,
    indexFile: join(home, ".loom", "loombot", "sessions.json"),
    workdir: root,
    // EXACTLY what `serve.ts` `main` passes, and all of it: one function, so a test cannot be reading a
    // spelling production does not use.
    sessionOptions: sessionOptionsFor(ok([]).agent, { home }),
  });
  try {
    const made = reg.create(root);
    if (!made.ok) throw new Error(made.reason);
    const session = await reg.open(made.sess.id);
    assertEquals(
      session.contextLimit,
      12345,
      "the window every agent runs with came from the model entry",
    );
    // And the SESSION still decides the conversation file and the directory: the entry can move neither.
    // The folder is named after the session id, which is what makes two sessions in one directory possible.
    assertEquals(
      session.sessionFile,
      join(root, ".loom", "sessions", made.sess.id, "conversation.jsonl"),
    );
  } finally {
    await reg.closeAll();
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
});

Deno.test("loombot: the banner says the window it took from the entry", async () => {
  // THE OTHER END OF THE SAME NUMBER. loombot's stderr IS its log, and the window is the one thing about a
  // session's agent a person cannot see in the browser - so which of the two answered (the entry or the
  // default) is said on the way up. A report of this moment, like the model line above it: a session
  // resolves its own, so a save in the page moves the NEXT one.
  const root = await scratchDir("loombot-maxctx-banner-");
  const home = join(root, "home");
  await Deno.mkdir(home, { recursive: true });
  const script = join(root, "s.json");
  await Deno.writeTextFile(script, JSON.stringify([{ final: "ACK" }]));
  scriptedProvider(home, script, "test", { maxContext: 12345 });
  const probe = Deno.listen({ port: 0 });
  const port = (probe.addr as Deno.NetAddr).port;
  probe.close();
  const child = new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", LOOMBOT, "--port", String(port)],
    stdout: "piped",
    stderr: "piped",
    cwd: root,
    env: childEnv({ HOME: home }),
  }).spawn();
  try {
    // Read stderr until the line arrives rather than sleeping: startup is a compile plus a bind, and a
    // fixed sleep is either flaky under load or slow for everyone.
    const reader = child.stderr.pipeThrough(new TextDecoderStream()).getReader();
    let seen = "";
    const deadline = Date.now() + 60_000;
    while (!seen.includes("context window") && Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      seen += value;
    }
    await reader.cancel();
    assertStringIncludes(
      seen,
      "context window 12345 tokens",
      "the entry's window, on screen: " + seen,
    );
  } finally {
    child.kill("SIGKILL");
    await child.status;
    await child.stdout.cancel();
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
