import { assert, assertEquals } from "@std/assert";
import { fromFileUrl } from "@std/path";
import { Session } from "../loom/session.ts";
import { happensWithin, until } from "./poll.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const PUSHER = fromFileUrl(new URL("./fixtures/pushing_mcp_server.ts", import.meta.url));

/** A one-step scripted provider on disk. Local, as in `mcp_test.ts` — the fixtures module has no such helper. */
async function scriptFile(dir: string, steps: unknown[]): Promise<string> {
  const p = `${dir}/script.json`;
  await Deno.writeTextFile(p, JSON.stringify(steps));
  return p;
}

/**
 * An MCP server can speak UNPROMPTED, and what it says must reach the agent.
 *
 * MEASURED before this existed: a server pushing `notifications/message` every 700ms was mounted, its tool
 * call returned normally, and ZERO notifications surfaced — loom registered no notification handler at all, so
 * every push was discarded. The tool path working is what made it invisible.
 *
 * Asserted on the TRANSCRIPT, not the queue. The queue is a conveyor: an idle root drains it and appends, so a
 * test that drains it first is racing loom for the same messages and would flake. The transcript is where the
 * agent actually reads, which is the claim worth making.
 */
Deno.test("mcp: an unsolicited notification reaches the agent", async () => {
  const workdir = await scratchDir("loom-mcp-push-");
  const session = await Session.open({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "probe",
    workdir,
    provider: "scripted:" + await scriptFile(workdir, [{ final: "idle" }]),
    mode: "interactive",
  });
  try {
    // START first: that is what creates the root, and it is the real order too — a mount arrives from repl
    // code, which only runs inside a turn (`bridge.ts` -> `Session.#mountServer`).
    const root = session.start();
    const tools = await session.rollout.bridge.mcp!.mount("probe", {
      command: "deno",
      args: ["run", "-A", PUSHER],
    });
    assertEquals(tools.map((t) => t.name), ["ping"], "the server must still mount normally");

    const pushed = () =>
      root.transcript.filter((m) => JSON.stringify(m).includes("[loom] mcp:probe"));
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline && pushed().length < 2) {
      await new Promise((r) => setTimeout(r, 50));
    }
    const seen = pushed().map((m) => JSON.stringify(m)).join("\n");
    assertEquals(pushed().length, 2, "both pushes must reach the transcript; saw: " + seen);

    // The LOG-shaped push: `notifications/message`, carrying params.data.
    assert(seen.includes("LOG-PUSH-1"), "the log notification must arrive: " + seen);
    assert(seen.includes("notifications/message"), "labelled with its method: " + seen);
    // The DATA-shaped push, on a method this client was never taught. THIS is the one that matters for a
    // server that pushes data rather than logs, and it only arrives because the handler is a catch-all
    // (`fallbackNotificationHandler`) rather than a logging-only hook.
    assert(seen.includes("CUSTOM-PUSH-2"), "a custom method must arrive too: " + seen);
    assert(seen.includes("notifications/probe/inbound"), "with its own method name: " + seen);
  } finally {
    await session.close();
  }
});

/**
 * A no-task root's first turn is the user's (`firstReadAwaitsUser`): a push before the first message is not
 * busy, starts no turn, and arrives WITH that message. One scripted step: a turn of its own would spend it.
 */
Deno.test("mcp: a push before a no-task root's first message waits for it, in one turn", async () => {
  const workdir = await scratchDir("loom-mcp-push-first-");
  const session = await Session.open({
    maxContext: DEFAULT_MAX_CONTEXT,
    task: "",
    workdir,
    provider: "scripted:" + await scriptFile(workdir, [{ final: "answered" }]),
    mode: "interactive",
    frontEnd: "web",
  });
  try {
    const root = session.start();
    await session.rollout.bridge.mcp!.mount("probe", {
      command: "deno",
      args: ["run", "-A", PUSHER],
    });
    const assistant = () => root.transcript.filter((m) => m.role === "assistant");
    await until("both pushes queued", () => root.inputQueue.length >= 2);
    // A push the park ignores is not a turn in flight, or `end()` would wait out a quit grace for it.
    assertEquals(session.busy, false, `busy with nothing in flight: ${root.status}`);
    // An absence, so the window IS the assertion (`poll.ts`).
    assertEquals(
      await happensWithin(() => assistant().length > 0, 1_000),
      false,
      "no turn before the user",
    );
    session.send("hello");
    await until("the user's turn", () => assistant().length > 0 && !session.busy);
    const seen = JSON.stringify(root.transcript);
    assert(
      seen.includes("LOG-PUSH-1") && seen.includes("CUSTOM-PUSH-2") && seen.includes("hello"),
      seen,
    );
    assertEquals(assistant().length, 1, "one turn: " + seen);
  } finally {
    await session.close();
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
