// NO TIME LIMIT: `--task-ttl`, `LOOM_TASK_TTL` and `LOOM_ACP_TTL_SEC` are REFUSED (exit 2) with the sentence that
// names what replaced them (`flags.ts` `NO_TIME_LIMIT`), never ignored — a harness still setting one expects a clock.
//
// Subprocesses only: the suite runs every file in ONE process, so setting a variable here would reach them all.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { childEnv } from "./spawned.ts";
import { Pty, ptySupport } from "./fixtures/tui_pty.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const repo = fromFileUrl(import.meta.resolve("../"));

async function loom(args: string[], env: Record<string, string>, stdin = "") {
  const dir = await scratchDir("no-time-limit-");
  const child = new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", join(repo, "loom/main.ts"), ...args],
    cwd: dir,
    env: childEnv({ HOME: dir, ...env }),
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const w = child.stdin.getWriter();
  if (stdin) await w.write(new TextEncoder().encode(stdin));
  await w.close();
  const t0 = Date.now();
  const out = await child.output();
  const dec = new TextDecoder();
  await Deno.remove(dir, { recursive: true }).catch(() => {});
  return {
    code: out.code,
    stdout: dec.decode(out.stdout),
    stderr: dec.decode(out.stderr),
    ms: Date.now() - t0,
  };
}

const SAID =
  "no time limit: the client's own deadline applies; on SIGTERM loom ends the turn and closes cleanly";

Deno.test("--task-ttl is refused with exit 2 and the replacement, on both front ends, in either spelling", async () => {
  // MUTANT: drop the `--task-ttl` case from parseFlags' `unknown` - the generic "unknown option" is said instead.
  for (
    const args of [["go", "--task-ttl", "60"], ["go", "--task-ttl=60"], ["acp", "--task-ttl", "60"]]
  ) {
    const r = await loom([...args, "--provider", "scripted:/nonexistent.json"], {});
    assertEquals(r.code, 2, args.join(" ") + ": " + r.stderr);
    assertStringIncludes(r.stderr, "--task-ttl is not read: " + SAID);
  }
});

Deno.test("LOOM_TASK_TTL and LOOM_ACP_TTL_SEC are refused with exit 2 and the replacement — task mode and loom acp", async () => {
  // MUTANT: return undefined from timeLimitRefusal - each run starts (and fails on the missing script, exit 2 with
  // another message, or runs) without naming the replacement.
  for (const name of ["LOOM_TASK_TTL", "LOOM_ACP_TTL_SEC"]) {
    for (const front of [["go"], ["acp"]]) {
      const r = await loom([...front, "--provider", "scripted:/nonexistent.json"], {
        [name]: "600",
      });
      assertEquals(r.code, 2, name + " " + front[0] + ": " + r.stderr);
      assertStringIncludes(r.stderr, `${name} is not read: ${SAID}. Unset it.`);
    }
  }
});

// WHERE THE LIMIT WAS NEVER READ, NEITHER VARIABLE IS CHECKED: an interactive `loom` and loombot took no limit from
// the environment, so a stale `LOOM_ACP_TTL_SEC` or `LOOM_TASK_TTL` in a shell profile must not stop them.
const STALE = { LOOM_ACP_TTL_SEC: "60", LOOM_TASK_TTL: "60" };

Deno.test("loombot parses its flags with a stale LOOM_ACP_TTL_SEC and LOOM_TASK_TTL set", async () => {
  const code = `import { parseLoombotArgv } from ${JSON.stringify(join(repo, "loombot/serve.ts"))};
    console.log(JSON.stringify(parseLoombotArgv([])));`;
  const dir = await scratchDir("no-time-limit-");
  const out = await new Deno.Command(Deno.execPath(), {
    args: ["eval", "--config", join(repo, "deno.json"), code],
    cwd: dir,
    env: childEnv({ HOME: dir, ...STALE }),
    stdout: "piped",
    stderr: "piped",
  }).output();
  const said = new TextDecoder().decode(out.stdout) + new TextDecoder().decode(out.stderr);
  assertEquals(out.code, 0, said);
  assert(!said.includes('"kind":"error"'), said);
  await Deno.remove(dir, { recursive: true }).catch(() => {});
});

const noPty = await ptySupport();
Deno.test({
  name: "interactive loom STARTS with a stale LOOM_ACP_TTL_SEC and LOOM_TASK_TTL set",
  // A TERMINAL is what makes a run interactive: the shared pty rig (`fixtures/tui_pty.ts`, BSD and util-linux
  // `script` alike). Skipped where no pty can be had, and says why.
  ignore: noPty !== null,
  sanitizeResources: false,
  fn: async () => {
    const dir = await scratchDir("no-time-limit-");
    const steps = join(dir, "s.json");
    await Deno.writeTextFile(steps, "[]");
    const pty = await Pty.open({
      cwd: dir,
      cols: 160,
      rows: 30,
      argv: [
        "deno",
        "run",
        "-A",
        "--config",
        join(repo, "deno.json"),
        join(repo, "loom", "main.ts"),
        "--provider",
        `scripted:${steps}`,
      ],
      env: { TERM: "xterm-256color", NO_COLOR: "1", CI: "true", HOME: dir, ...STALE },
    });
    try {
      // STARTED, not merely "said nothing": the TUI drew its banner. A refusal would have ended it first.
      await pty.waitFor(
        () => pty.someRow((row) => row.includes("Welcome to loom")),
        60,
        "the welcome banner",
      );
      assert(
        !(await pty.someRow((r) => r.includes("is not read"))),
        "and nothing refused it",
      );
    } finally {
      await pty.write("\u0004");
      await pty.pump(1.0);
      await pty.close();
      await Deno.remove(dir, { recursive: true }).catch(() => {});
    }
  },
});

removeScratchAtEnd();
