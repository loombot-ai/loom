// THE CONTEXT WINDOW COMES FROM THE MODEL ENTRY. A window is a property of the MODEL and not of the machine:
// 200k is Claude's, 32k is a local vLLM's, and a machine that runs three models has three answers. So it sits
// beside the model in ~/.loom/config.json, and loombot reads it there - per session, at the moment the session
// is created.
//
// The number on the ENTRY reaches a session - the banner loombot prints on the way up, and
// `Session.contextLimit`, which is the number a browser reads in a state frame - driven with a window nothing
// in loom has (12345), so the number in the session can only have come from the file.
//
// THE REAL BINARY IS SPAWNED for the banner, for the reason tests/auth_test.ts spawns it: a unit test cannot
// prove that `main()` prints what it read out of the file the child will read.
import { assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { agentSessionOptions, parseLoombotArgv, sessionOptionsFor } from "../loombot/serve.ts";
import { Registry } from "../loombot/registry.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { childEnv, scriptedProvider } from "./spawned.ts";
import { scratchDir } from "./fixtures/scratch.ts";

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
