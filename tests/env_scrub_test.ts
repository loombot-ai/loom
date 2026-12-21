// THE ENVIRONMENT A PROCESS THE AGENT CHOOSES INHERITS: `loom/repl/proc.ts` `inheritableEnv`. It is ONE
// rule - `mustScrub`: every `*_API_KEY` and every `LOOM_` name - and it reads no pii file.
//
// A PII VALUE IS DELIVERED AS `LOOM_PI_<name>` AND THE LIST AS `LOOM_PI` (`loom/pii.ts`), which is `LOOM_` -
// so the scrub already covers both.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { inheritableEnv } from "../loom/repl/proc.ts";
import { ShellWorker } from "../loom/worker/shell.ts";
import { withEnvWindow } from "./fixtures/env_window.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
import { agentSaw, js, run } from "./rollout_fixtures.ts";

Deno.test("a shell worker spawns with the scrubbed environment - no *_API_KEY, no LOOM_*, no LOOM_PI_*", async () => {
  const names = ["ANTHROPIC_API_KEY", "LOOM_TEST_ENV_PROBE", "LOOM_PI", "LOOM_PI_CF_token"];
  await withEnvWindow(names, async () => {
    for (const name of names) Deno.env.set(name, "not-a-real-key-" + name.length);
    const dir = await scratchDir("loom-shell-env-");
    await Deno.mkdir(join(dir, "log"), { recursive: true });
    const out = join(dir, "env.txt");
    const probe = [
      "$ANTHROPIC_API_KEY",
      "$LOOM_TEST_ENV_PROBE",
      "$LOOM_PI",
      "$LOOM_PI_CF_token",
      "$PATH",
    ]
      .map((v) => '"' + v + '"').join(" ");
    const w = new ShellWorker({
      id: "w-1",
      name: "env",
      workdir: dir,
      token: "t",
      logDir: join(dir, "log"),
      cmd: "printf '%s\n' " + probe + " > '" + out + "'",
    });
    w.start();
    await w.done;
    const [key, loom, list, value, path] = (await Deno.readTextFile(out)).split("\n");
    assertEquals(key, "", "ANTHROPIC_API_KEY reached the shell worker");
    assertEquals(loom, "", "a LOOM_ variable reached the shell worker");
    assertEquals(list, "", "the harness's LOOM_PI list reached the shell worker");
    assertEquals(value, "", "a delivered LOOM_PI_<name> reached the shell worker");
    // AND IT IS A SCRUB, NOT A WIPE: the command still finds its binaries.
    assertEquals(path, Deno.env.get("PATH"), "the shell worker lost PATH");
  });
});

Deno.test("inheritableEnv drops a delivered LOOM_PI_<name> - and the bare name is not its business", async () => {
  // A VALUE IS DELIVERED AS `LOOM_PI_<name>`, WHICH `LOOM_` ALREADY COVERS; nothing here reads pii.json.
  const name = "CF_token";
  const delivered = "LOOM_PI_" + name;
  await withEnvWindow([name, delivered], () => {
    Deno.env.set(name, "abcdefgh12345678");
    Deno.env.set(delivered, "abcdefgh12345678");
    const env = inheritableEnv();
    assert(!(delivered in env), "a LOOM_PI_ name reached the environment a child inherits");
    assert(name in env, "a plain name in this process's environment is not the scrub's business");
    assert("PATH" in env, "the scrub took the environment with it");
  });
});

Deno.test("a ROLLOUT's repl child does not inherit a delivered LOOM_PI_ value", async () => {
  const name = "LOOM_PI_CF_token";
  await withEnvWindow([name], async () => {
    Deno.env.set(name, "abcdefgh12345678");
    const { result } = await run([
      js(
        'return [Deno.env.get("LOOM_PI_CF_token") === undefined ? "SCRUBBED" : "LEAKED", ' +
          '(Deno.env.get("PATH") ?? "").length > 0 ? "PATH-KEPT" : "NO-PATH"];',
      ),
      { final: "ok" },
    ]);
    const saw = agentSaw(result.transcript);
    assertStringIncludes(saw, "SCRUBBED", "the agent's repl inherited a LOOM_PI_ value: " + saw);
    assertStringIncludes(saw, "PATH-KEPT", "the scrub took PATH with it: " + saw);
    assert(!saw.includes("LEAKED"), "the value reached the agent's repl: " + saw);
  });
});

removeScratchAtEnd();
