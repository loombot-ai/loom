import { assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { fromFileUrl } from "@std/path";
import { spawnAcp } from "../loom/acp/client.ts";
import { childEnv } from "./spawned.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

// A stand-in for `loom acp` (`command`): it prints ONE message once the test creates the marker, then holds stdin.
Deno.test("client until(): a wait that timed out is gone - a later message never reaches its predicate", async () => {
  const dir = await scratchDir("acp-client-");
  const marker = join(dir, "go");
  const script =
    'while [ ! -f "$M" ]; do sleep 0.02; done; echo \'{"jsonrpc":"2.0","method":"late"}\'; cat >/dev/null';
  const acp = spawnAcp({
    cwd: dir,
    env: { M: marker },
    command: ["sh", "-c", script, "fake"],
    waitMs: 300,
  });
  let asked = 0;
  try {
    await assertRejects(
      () => acp.until(() => (asked++, true), "the timed-out wait"),
      Error,
      "none in 300ms",
    );
    Deno.writeTextFileSync(marker, "");
    await acp.until((m) => m.method === "late", "the late message");
    assertEquals(asked, 0, "the timed-out waiter's predicate saw the late message");
  } finally {
    await acp.close();
  }
});

/** `client.ts` as a COMMAND (what loom_harbor runs): one session, one prompt, the answer on stdout. */
async function oneShot(script: unknown[]) {
  const dir = await scratchDir("acp-client-main-");
  const scriptPath = join(dir, "script.json");
  await Deno.writeTextFile(scriptPath, JSON.stringify(script));
  const root = fromFileUrl(import.meta.resolve("../"));
  const out = await new Deno.Command(Deno.execPath(), {
    args: [
      "run",
      "-A",
      join(root, "loom/acp/client.ts"),
      ...[Deno.execPath(), "run", "-A", join(root, "loom/main.ts")],
      "acp",
      "--provider",
      "scripted:" + scriptPath,
      "--library",
      join(dir, "lib"),
      "--",
      "do the thing",
    ],
    cwd: dir,
    env: childEnv({ HOME: dir }),
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  }).output();
  const dec = new TextDecoder();
  return { code: out.code, stdout: dec.decode(out.stdout), stderr: dec.decode(out.stderr), dir };
}

Deno.test("client as a command: the task is one prompt, its answer is stdout, end_turn is exit 0, and the session is on disk", async () => {
  const r = await oneShot([{ tool: "repl_run", args: { code: "return 2 + 3;" } }, {
    final: "the answer is 5",
  }]);
  assertEquals(r.code, 0, r.stderr);
  assertEquals(r.stdout, "the answer is 5\n");
  const sessions = [...Deno.readDirSync(join(r.dir, ".loom", "sessions"))];
  assertEquals(sessions.length, 1, "the session lives under the cwd, where a harness collects it");
});

Deno.test("client as a command: a provider error past its retries is exit 1, said on stderr", async () => {
  const r = await oneShot([{ throws: "upstream 503" }]);
  assertEquals(r.code, 1, r.stderr);
  assertStringIncludes(r.stderr, "upstream 503");
});

removeScratchAtEnd();
