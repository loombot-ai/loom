// THE FRONT ENDS DO NOT DRIFT: what every front end (the CLI, `loom acp`, loombot) needs from a session is
// decided ONCE, in the shared core, so no door can describe or check it differently.

import { assert, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { Session } from "../loom/session.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { detectShell } from "../loom/detect_shell.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/** The system prompt a session's root is given, opened the way every front end opens one. */
async function promptOf(extra: Record<string, unknown>): Promise<string> {
  const dir = await scratchDir("front-end-drift-");
  const script = join(dir, "s.json");
  await Deno.writeTextFile(script, "[]");
  const session = await Session.open({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "",
    workdir: dir,
    provider: "scripted:" + script,
    mode: "interactive",
    home: dir,
    ...extra,
  });
  try {
    const root = session.start();
    return String(root.transcript.find((m) => m.role === "system")?.content ?? "");
  } finally {
    await session.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}

Deno.test("shell line: a session given no shell has it DETECTED by the core — loombot passes none", async () => {
  const shell = await detectShell();
  assert(shell, "this machine has a /bin/sh");
  assertStringIncludes(await promptOf({}), "`sh` runs `/bin/sh` (" + shell + ").");
});

Deno.test("shell line: none when commands are denied (--no-repl-sh)", async () => {
  assert(!(await promptOf({ allowSh: false })).includes("`sh` runs `/bin/sh`"));
});

Deno.test("shell line: detected ONCE per process, however many sessions open", () => {
  assert(detectShell() === detectShell(), "one probe, shared");
});

removeScratchAtEnd();
