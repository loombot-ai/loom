// AN ACP CLIENT'S `mcpServers` ARE THE ROOT'S (2026-12-19) — owned, counted, stoppable.
//
// They were mounted OWNERLESS before the root existed: visible to every agent, charged to no budget, and
// the root could neither stop one ("not yours: it belongs to another agent ((harness))") nor hear it exit.
// Now `LoomBackend` mounts them for the root after `start()`, so they obey the one rule every server does.
// A refusal stays SOFT — a "Not mounted" line in the first prompt — because the client's user cannot fix
// the call.
//
// Real `loom acp` subprocess, real stdio servers (`fixtures/who_mcp_server.ts`), scripted model.

import { assertEquals, assertStringIncludes } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { childEnv } from "./spawned.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const repo = fromFileUrl(import.meta.resolve("../"));
const WHO = fromFileUrl(import.meta.resolve("./fixtures/who_mcp_server.ts"));
const PUSHER = fromFileUrl(import.meta.resolve("./fixtures/pushing_mcp_server.ts"));

type Msg = Record<string, unknown>;

/** One session over `loom acp`: open it with `servers`, send one prompt, return the conversation file. */
async function acpRun(flags: string[], servers: string[], steps: unknown[]): Promise<string> {
  const dir = await scratchDir("acp-owned-");
  const ws = join(dir, "ws");
  const traces = join(dir, "logs");
  await Deno.mkdir(ws, { recursive: true });
  const script = join(dir, "script.json");
  await Deno.writeTextFile(script, JSON.stringify(steps));
  const child = new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", join(repo, "loom/main.ts"), "acp", "--library", join(dir, "lib"), ...flags],
    cwd: ws,
    env: childEnv({
      LOOM_ACP_PROVIDER: `scripted:${script}`,
      LOOM_ACP_TRACE_DIR: traces,
      HOME: dir,
    }),
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const err: string[] = [];
  const errPump = (async () => {
    for await (const c of child.stderr.pipeThrough(new TextDecoderStream())) err.push(c);
  })();
  const w = child.stdin.getWriter();
  const answered = new Map<number, (m: Msg) => void>();
  const reader = (async () => {
    let buf = "";
    for await (const chunk of child.stdout.pipeThrough(new TextDecoderStream())) {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const m = JSON.parse(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
        if (typeof m.id === "number") answered.get(m.id)?.(m);
      }
    }
  })();
  const call = (id: number, method: string, params: unknown) => {
    const p = new Promise<Msg>((r) => answered.set(id, r));
    void w.write(
      new TextEncoder().encode(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"),
    );
    return Promise.race([
      p,
      new Promise<Msg>((_, rej) =>
        setTimeout(() => rej(new Error(`no answer to ${method} in 60s`)), 60_000)
      ),
    ]);
  };
  try {
    await call(1, "initialize", { protocolVersion: 1, clientCapabilities: {} });
    const sess = await call(2, "session/new", {
      cwd: ws,
      mcpServers: servers.map((n) => ({
        name: n,
        command: Deno.execPath(),
        args: n === "pusher"
          ? ["run", "-A", PUSHER, "--on-list"]
          : ["run", "-A", WHO, n.toUpperCase()],
        env: [],
      })),
    });
    const sessionId = (sess.result as Msg).sessionId as string;
    const done = await call(3, "session/prompt", {
      sessionId,
      prompt: [{ type: "text", text: "go" }],
    });
    assertEquals((done.result as Msg)?.stopReason, "end_turn", JSON.stringify(done));
    return await Deno.readTextFile(join(traces, sessionId, "conversation.jsonl"));
  } finally {
    await w.close().catch(() => {});
    const status = await child.status;
    await reader.catch(() => {});
    await errPump.catch(() => {});
    assertEquals(status.code, 0, `loom acp exited ${status.code}: ${err.join("").slice(-2000)}`);
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}

Deno.test("loom acp: the client's servers COUNT against the root's budget, and one past it is a soft 'Not mounted'", async () => {
  const convo = await acpRun(["--max-processes", "2"], ["a", "b", "c"], [{ final: "done" }]);
  // Mounted in PARALLEL, so which of the three loses the race for the last slot is not fixed.
  assertEquals(convo.match(/- workers\.[abc]: who/g)?.length, 2, "two fit");
  assertStringIncludes(convo, "Not mounted:");
  assertEquals(
    convo.match(/- [abc]: process budget exhausted/g)?.length,
    1,
    "and the third is refused by the budget",
  );
});

Deno.test("loom acp: the client's server is the ROOT's — it can stop it", async () => {
  const convo = await acpRun([], ["a"], [
    js(
      "const shown = help(workers.a);\n" +
        "let stop; try { stop = await stopWorker('a'); } catch (e) { stop = 'REFUSED ' + e.message; }\n" +
        "return { help: shown, stop: String(stop), after: typeof workers.a };",
    ),
    { final: "done" },
  ]);
  assertStringIncludes(
    convo,
    'stop\\":\\"workers.a (mcp) removed',
    "the root may stop it, as its own",
  );
  assertStringIncludes(convo, '\\"after\\":\\"undefined\\"', "and after the stop it is gone");
});

Deno.test("loom acp: a server that pushes WHILE it mounts starts no turn before the client's prompt", async () => {
  // ONE scripted step. Woken by the push before the prompt, the root would spend it on a turn nobody
  // asked for, and the prompt's own turn would find the script empty.
  const convo = await acpRun([], ["pusher"], [{ final: "done" }]);
  assertStringIncludes(convo, "LOG-PUSH-1", "the push still reaches the root, with the prompt");
  const turns = convo.trim().split("\n").map((l) => JSON.parse(l)).filter((m) =>
    m.role === "assistant"
  );
  assertEquals(turns.length, 1, "one turn: the client's");
  assertStringIncludes(JSON.stringify(turns[0]), "done");
});

function js(code: string) {
  return { tool: "repl_run", args: { code } };
}

removeScratchAtEnd();
