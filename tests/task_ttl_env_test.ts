// THE TASK TIME LIMIT'S ENVIRONMENT FORM, `LOOM_TASK_TTL` — read by BOTH front ends through one parse
// (`flags.ts` `taskTtlRaw`), and the old name `LOOM_ACP_TTL_SEC` refused at startup rather than read.
//
// Subprocesses only: the suite runs every file in ONE process, so setting a variable here would reach them all.

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { childEnv } from "./spawned.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const repo = fromFileUrl(import.meta.resolve("../"));

async function loom(args: string[], env: Record<string, string>, stdin = "") {
  const dir = await scratchDir("task-ttl-env-");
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

async function script(steps: unknown[]): Promise<string> {
  const dir = await scratchDir("task-ttl-script-");
  const p = join(dir, "s.json");
  await Deno.writeTextFile(p, JSON.stringify(steps));
  return p;
}

Deno.test("CLI task mode: LOOM_TASK_TTL is its time limit when --task-ttl is not given", async () => {
  const s = await script([{ tool: "repl_sh", args: { cmd: "sleep 30" } }, { final: "done" }]);
  const r = await loom(["go", "--provider", `scripted:${s}`], { LOOM_TASK_TTL: "3" });
  assertEquals(r.code, 1, r.stderr);
  assertStringIncludes(r.stderr, "--task-ttl exceeded");
  assert(r.ms < 25_000, `the 3 s limit ended it, not the 30 s sleep: ${r.ms}ms`);
});

Deno.test("LOOM_TASK_TTL that is not a positive finite number is refused, as --task-ttl 0 is", async () => {
  // `Infinity` is the one that would pass a bare `> 0` and then remove the clock.
  for (const v of ["soon", "0", "-5", "Infinity"]) {
    const r = await loom(["go", "--provider", "scripted:/nonexistent.json"], { LOOM_TASK_TTL: v });
    assertEquals(r.code, 2, v + ": " + r.stderr);
    assertStringIncludes(r.stderr, `LOOM_TASK_TTL=${v} is not a time limit`);
  }
});

Deno.test("the OLD name LOOM_ACP_TTL_SEC refuses to start, naming the new one — on both front ends", async () => {
  const cli = await loom(["go", "--provider", "scripted:/nonexistent.json"], {
    LOOM_ACP_TTL_SEC: "60",
  });
  assertEquals(cli.code, 2, cli.stderr);
  assertStringIncludes(cli.stderr, "LOOM_ACP_TTL_SEC is no longer read — set LOOM_TASK_TTL");
  const acp = await loom(["acp", "--provider", "scripted:/nonexistent.json"], {
    LOOM_ACP_TTL_SEC: "60",
  });
  assertEquals(acp.code, 2, acp.stderr);
  assertStringIncludes(acp.stderr, "LOOM_ACP_TTL_SEC is no longer read — set LOOM_TASK_TTL");
});

// WHERE THE LIMIT IS NOT READ, NEITHER VARIABLE IS CHECKED: an interactive `loom` and loombot take no limit from
// the environment, so a stale `LOOM_ACP_TTL_SEC` or a bad `LOOM_TASK_TTL` in a shell profile must not stop them.
const STALE = { LOOM_ACP_TTL_SEC: "60", LOOM_TASK_TTL: "Infinity" };

Deno.test("loombot parses its flags with a stale LOOM_ACP_TTL_SEC and a bad LOOM_TASK_TTL set", async () => {
  const code = `import { parseLoombotArgv } from ${JSON.stringify(join(repo, "loombot/serve.ts"))};
    console.log(JSON.stringify(parseLoombotArgv([])));`;
  const dir = await scratchDir("task-ttl-env-");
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

Deno.test("interactive loom starts with a stale LOOM_ACP_TTL_SEC and a bad LOOM_TASK_TTL set", async () => {
  // A TERMINAL is what makes a run interactive, so it runs under `script`'s pty; Ctrl-D ends it.
  const dir = await scratchDir("task-ttl-env-");
  const steps = join(dir, "s.json");
  await Deno.writeTextFile(steps, "[]");
  const child = new Deno.Command("/usr/bin/script", {
    args: [
      "-q",
      join(dir, "typescript"),
      Deno.execPath(),
      "run",
      "-A",
      join(repo, "loom/main.ts"),
      "--provider",
      `scripted:${steps}`,
    ],
    cwd: dir,
    env: childEnv({ HOME: dir, ...STALE }),
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const w = child.stdin.getWriter();
  let out = "";
  const pump = child.stdout.pipeThrough(new TextDecoderStream()).pipeTo(
    new WritableStream({ write: (t) => void (out += t) }),
  );
  try {
    const t0 = Date.now();
    while (
      !out.includes("no longer read") && !out.includes("is not a time limit") &&
      Date.now() - t0 < 4_000
    ) {
      await new Promise((r) => setTimeout(r, 200));
    }
    assert(
      !out.includes("no longer read") && !out.includes("is not a time limit"),
      out.slice(-800),
    );
    await w.write(new TextEncoder().encode("\x04"));
    await w.close();
    const status = await Promise.race([
      child.status,
      new Promise<null>((r) => setTimeout(() => r(null), 15_000)),
    ]);
    if (status === null) child.kill("SIGKILL");
    else assert(status.code !== 2, `exit ${status.code}: ${out.slice(-800)}`);
  } finally {
    await child.status.catch(() => {});
    await pump.catch(() => {});
    await child.stderr.cancel().catch(() => {});
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

removeScratchAtEnd();
