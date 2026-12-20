// THE ENVIRONMENT A PROCESS THE AGENT CHOOSES INHERITS - issue #66 section 5. The rule is stated once, in
// `loom/repl/proc.ts` `inheritableEnv`; these tests pin it at both doors (a shell worker, a repl child) and
// pin that the pii list read is the RUN's (`HomeArg`), from a scratch home rather than the process's own.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { addPii, piiPath } from "../loom/pii.ts";
import { inheritableEnv } from "../loom/repl/proc.ts";
import { ShellWorker } from "../loom/worker/shell.ts";
import { withEnvWindow } from "./fixtures/env_window.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
import { agentSaw, js, run } from "./rollout_fixtures.ts";

/** A scratch home with no `~/.loom/pii.json` yet, and the path one would be written to. */
async function freshHome(): Promise<{ home: string; pii: string }> {
  const home = await scratchDir("loom-scrub-home-");
  return { home, pii: piiPath(home)! };
}

Deno.test("a shell worker spawns with the scrubbed environment - no *_API_KEY, no LOOM_*, no PII_KEYS", async () => {
  const names = ["ANTHROPIC_API_KEY", "LOOM_TEST_ENV_PROBE", "PII_KEYS"];
  await withEnvWindow(names, async () => {
    for (const name of names) Deno.env.set(name, "not-a-real-key-" + name.length);
    const dir = await scratchDir("loom-shell-env-");
    await Deno.mkdir(join(dir, "log"), { recursive: true });
    const out = join(dir, "env.txt");
    // AN EMPTY HOME, so what is being asserted is `mustScrub`'s half of the rule and not a name this
    // machine's own `~/.loom/pii.json` happens to hold.
    const { home } = await freshHome();
    const probe = ["$ANTHROPIC_API_KEY", "$LOOM_TEST_ENV_PROBE", "$PII_KEYS", "$PATH"]
      .map((v) => '"' + v + '"').join(" ");
    const w = new ShellWorker({
      id: "w-1",
      name: "env",
      workdir: dir,
      token: "t",
      logDir: join(dir, "log"),
      home,
      cmd: "printf '%s\n' " + probe + " > '" + out + "'",
    });
    w.start();
    await w.done;
    const [key, loom, pii, path] = (await Deno.readTextFile(out)).split("\n");
    assertEquals(key, "", "ANTHROPIC_API_KEY reached the shell worker");
    assertEquals(loom, "", "a LOOM_ variable reached the shell worker");
    assertEquals(pii, "", "the harness's PII_KEYS reached the shell worker");
    // AND IT IS A SCRUB, NOT A WIPE: the command still finds its binaries.
    assertEquals(path, Deno.env.get("PATH"), "the shell worker lost PATH");
  });
});

Deno.test("a pii.json NAME is not inherited, and a pii entry named PATH does not remove PATH", async () => {
  const name = "CF_token";
  await withEnvWindow([name], async () => {
    Deno.env.set(name, "abcdefgh12345678");
    const { home, pii } = await freshHome();
    // THE CONTROL, and without it the assertion below would pass against any environment that never had
    // this variable: BEFORE the entry is registered, the name IS inherited.
    assert(
      name in inheritableEnv(home),
      "this name must start out inherit-able, or nothing is being proved",
    );
    assertEquals(addPii(name, "abcdefgh12345678", pii).code, 0);
    assert(
      !(name in inheritableEnv(home)),
      "a NAME registered in pii.json reached the environment a child inherits",
    );
    assert("PATH" in inheritableEnv(home), "the scrub took the environment with it");
    // THE EXEMPTION, both halves: a person CAN register a value under an OS variable's name (`pii add PATH`
    // is a legal entry), and a child still inherits the machine's PATH - by name is the only way it gets
    // that value (`piiEnv`), never by making every child lose the variable.
    assertEquals(addPii("PATH", "abcdefgh12345678", pii).code, 0);
    assertEquals(
      inheritableEnv(home).PATH,
      Deno.env.get("PATH"),
      "a pii entry named PATH took PATH off every child",
    );
  });
});

Deno.test("a shell worker does not inherit an env var named like a registered pii entry", async () => {
  // THE SAME RULE AT THE SHELL'S DOOR, and the RUN's list rather than the process's (`WorkerInit.home` ->
  // `inheritableEnv(home)` in `loom/worker/shell.ts`).
  const name = "CF_token";
  await withEnvWindow([name], async () => {
    Deno.env.set(name, "abcdefgh12345678");
    const { home, pii } = await freshHome();
    assertEquals(addPii(name, "abcdefgh12345678", pii).code, 0);
    const dir = await scratchDir("loom-shell-pii-name-");
    await Deno.mkdir(join(dir, "log"), { recursive: true });
    const out = join(dir, "env.txt");
    const w = new ShellWorker({
      id: "w-1",
      name: "pii-names",
      workdir: dir,
      token: "t",
      logDir: join(dir, "log"),
      home,
      cmd: 'printf \'%s\\n\' "$CF_token" "$PATH" > \'' + out + "'",
    });
    w.start();
    await w.done;
    const [value, path] = (await Deno.readTextFile(out)).split("\n");
    assertEquals(value, "", "a name registered in the run's pii.json reached the shell worker");
    assertEquals(path, Deno.env.get("PATH"), "the shell worker lost PATH");
  });
});

Deno.test("a ROLLOUT's home decides the pii list a repl child is scrubbed against", async () => {
  // THE OTHER HOP OF THE SAME VALUE (`Rollout` -> `WorkerInit.home` -> `ReplOptions.home` -> `Proc`): the
  // list a child is scrubbed against is the RUN's, told to the worker, not the process's own HOME. Without
  // the pass-through the agent's repl would read whichever `~/.loom/pii.json` the harness happened to have.
  const name = "CF_token";
  await withEnvWindow([name], async () => {
    Deno.env.set(name, "abcdefgh12345678");
    const { home, pii } = await freshHome();
    assertEquals(addPii(name, "abcdefgh12345678", pii).code, 0);
    const { result } = await run([
      js(
        'return [Deno.env.get("CF_token") === undefined ? "SCRUBBED" : "LEAKED", ' +
          '(Deno.env.get("PATH") ?? "").length > 0 ? "PATH-KEPT" : "NO-PATH"];',
      ),
      { final: "ok" },
    ], { rollout: { home } });
    const saw = agentSaw(result.transcript);
    assertStringIncludes(
      saw,
      "SCRUBBED",
      "the agent's repl inherited the pii REGISTRATION: " + saw,
    );
    assertStringIncludes(saw, "PATH-KEPT", "the scrub took PATH with it: " + saw);
    assert(!saw.includes("LEAKED"), "the value reached the agent's repl: " + saw);
  });
});

removeScratchAtEnd();
