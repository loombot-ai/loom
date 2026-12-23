// THE FRONT ENDS DO NOT DRIFT: what every front end (the CLI, `loom acp`, loombot) needs from a session is
// decided ONCE, in the shared core, so no door can describe or check it differently.

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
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

Deno.test("shell line: detected ONCE per process — one `sh` child, however many sessions ask", async () => {
  // A FRESH copy of the module (its own cache), and `Deno.Command` counted for the length of this test only.
  const fresh = await import(`../loom/detect_shell.ts?count=${crypto.randomUUID()}`);
  const Real = Deno.Command;
  let spawned = 0;
  Object.defineProperty(Deno, "Command", {
    configurable: true,
    writable: true,
    value: class extends Real {
      constructor(...a: ConstructorParameters<typeof Deno.Command>) {
        super(...a);
        spawned++;
      }
    },
  });
  try {
    const answers = await Promise.all([
      fresh.detectShell(),
      fresh.detectShell(),
      fresh.detectShell(),
    ]);
    await fresh.detectShell();
    assertEquals(spawned, 1, "one probe, shared by every caller");
    assertEquals(new Set(answers).size, 1);
  } finally {
    Object.defineProperty(Deno, "Command", { configurable: true, writable: true, value: Real });
  }
});

removeScratchAtEnd();
