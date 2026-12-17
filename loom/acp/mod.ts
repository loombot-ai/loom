// `loom acp` — loom as an Agent Client Protocol agent on stdio (https://agentclientprotocol.com).
//
// The wire is `./protocol.ts`; the agent is `./backend.ts`, which opens the same `Session` the CLI does.
// So `loom acp` is a MODE of the one harness, not a second agent: the loop, the prompt, the repl and its
// verbs, the library, sub-agents and compaction are unchanged, and only the front end differs.
//
// STDOUT IS THE PROTOCOL. Every line on it is one JSON-RPC message; anything loom would print goes to
// stderr (`console.log` is pointed there for the life of the process), because one stray line on stdout is
// a parse error in the client.
//
// Configuration is the environment, like any ACP agent a client spawns:
//   LOOM_ACP_PROVIDER    the model a session starts on (a loom spec, `bedrock:<id>`, or a config entry);
//                        `--provider` wins, the config file's default is the fallback. A client may pick
//                        another before the first prompt with the `model` config option.
//   LOOM_ACP_MODELS      more values to advertise in that option (comma-separated)
//   LOOM_ACP_TRACE_DIR   where each session's conversation and run folder go (default `<cwd>/.loom`); with
//                        it set, `loom-trajectory.json` (ATIF) is written there after every prompt
//   LOOM_ACP_SUBAGENTS   `off` to stream only the root's tool calls
//   LOOM_ACP_TTL_SEC     wall clock for the whole process (alias LOOM_TASK_TTL, flag --task-ttl): when it runs
//                        out the turn in flight ends and its session is closed, traces written. Set it below
//                        the client's own deadline — Harbor sends no session/cancel and no signal
//   LOOM_SYSTEM_LIBRARY / LOOM_EXTRA_LIBRARY / LOOM_LIBRARY   the library roots (`library_env.ts`)
//   AWS_* / ANTHROPIC_API_KEY / OPENAI_API_KEY   the provider's credentials, as for `loom`
import { parseFlags, UsageError } from "../flags.ts";
import { ensureUserLibrary, userLibrary } from "../library.ts";
import { homeDir } from "../home.ts";
import { replChild } from "../repl/repl.ts";
import { VERSION } from "../version.ts";
import { AcpServer } from "./protocol.ts";
import { LoomBackend } from "./backend.ts";
import { composeSystemLibrary } from "./library_env.ts";

export const ACP_USAGE =
  `usage: loom acp [--provider SPEC] [--model ID] [--library DIR] [--no-repl-sh] ...

Speak the Agent Client Protocol on stdin/stdout: a client (an editor, Harbor's
ACP agent) spawns this and drives sessions over JSON-RPC. Every session is a
full loom session in the client's cwd; nothing about the agent differs.

Environment: LOOM_ACP_PROVIDER, LOOM_ACP_MODELS, LOOM_ACP_TRACE_DIR,
LOOM_ACP_SUBAGENTS=off, LOOM_ACP_QUIESCE_MS, LOOM_ACP_TTL_SEC (or LOOM_TASK_TTL,
--task-ttl), LOOM_SYSTEM_LIBRARY, LOOM_EXTRA_LIBRARY, LOOM_LIBRARY, and the
provider's credentials.`;

/** The exit status a shell reports for a process ended by each signal: 128 + its number. */
const SIGNAL_EXIT: Partial<Record<Deno.Signal, number>> = {
  SIGHUP: 129,
  SIGINT: 130,
  SIGTERM: 143,
};

async function detectShell(): Promise<string | undefined> {
  try {
    const out = await new Deno.Command("sh", {
      args: ["-c", "echo ${BASH_VERSION:-}"],
      stdin: "null",
      stdout: "piped",
      stderr: "null",
    }).output();
    const v = new TextDecoder().decode(out.stdout).trim();
    return v ? `bash ${v.split("(")[0]}` : "POSIX sh, not bash";
  } catch {
    return undefined;
  }
}

/** A writer that puts each message on stdout as ONE line, whole, in call order. */
export function lineWriter(
  out: { writeSync(p: Uint8Array): number },
): (msg: Record<string, unknown>) => void {
  const enc = new TextEncoder();
  return (msg) => {
    const bytes = enc.encode(JSON.stringify(msg) + "\n");
    let off = 0;
    while (off < bytes.length) off += out.writeSync(bytes.subarray(off));
  };
}

export async function acpCommand(argv: string[]): Promise<number> {
  // The TTL is counted from here: the client's clock started when it spawned us.
  const startedAt = Date.now();
  const args = parseFlags(argv);
  if (args.help) {
    console.error(ACP_USAGE);
    return 0;
  }
  if (args._.length) throw new UsageError("loom acp takes no task: the client sends prompts");
  // Nothing may reach stdout but the protocol.
  console.log = (...a: unknown[]) => console.error(...a);
  console.info = console.log;

  const { configPath, emptyConfig, loadConfig, missingKeyVar, noKeySentence, resolveProvider } =
    await import(
      "../providers/config.ts"
    );
  const resolve = (flag: string | undefined) => {
    const f = flag?.trim();
    const oneOff = !!f && (f.includes(":") || f.includes("@"));
    const r = resolveProvider({
      flag: f,
      model: args.model,
      config: oneOff ? emptyConfig() : loadConfig(),
      path: configPath(),
    });
    if (!r.ok) throw new Error(r.message);
    const missing = missingKeyVar(r.choice.entry);
    if (missing) {
      throw new Error(noKeySentence(missing, "export it in the environment that starts loom acp"));
    }
    return { spec: r.choice.spec, entry: r.choice.entry };
  };

  const env = (k: string) => Deno.env.get(k)?.trim() || undefined;
  if (!args.library && env("LOOM_LIBRARY")) args.library = env("LOOM_LIBRARY");
  const ttlRaw = args["task-ttl"] ?? env("LOOM_ACP_TTL_SEC") ?? env("LOOM_TASK_TTL");
  const ttlSec = ttlRaw === undefined ? undefined : Number(ttlRaw);
  if (ttlSec !== undefined && !(ttlSec > 0)) {
    throw new UsageError(
      `loom acp: the time limit must be a positive number of seconds, not ${ttlRaw}`,
    );
  }
  const extras = (env("LOOM_EXTRA_LIBRARY") ?? "").split(":").map((s) => s.trim()).filter(Boolean);
  const composed = await composeSystemLibrary(
    env("LOOM_SYSTEM_LIBRARY"),
    extras,
    () => Deno.makeTempDir({ prefix: "loom-acp-library-" }),
  );
  if (composed.added.length) {
    console.error(`[loom acp] system library + ${composed.added.join(", ")}`);
  }
  for (const s of composed.skipped) console.error(`[loom acp] extra library entry skipped: ${s}`);
  const lib = ensureUserLibrary(userLibrary(args.library, homeDir()));
  if (!lib.ok) {
    console.error("[loom acp] " + lib.message);
    return 1;
  }
  replChild();
  const backend = new LoomBackend({
    args,
    defaultSpec: args.provider ?? env("LOOM_ACP_PROVIDER"),
    models: (env("LOOM_ACP_MODELS") ?? "").split(",").map((s) => s.trim()).filter(Boolean),
    resolve,
    shell: args["repl-sh"] === false ? undefined : await detectShell(),
    traceDir: env("LOOM_ACP_TRACE_DIR"),
    subagentCalls: env("LOOM_ACP_SUBAGENTS") !== "off",
    quiesceMs: env("LOOM_ACP_QUIESCE_MS") ? Number(env("LOOM_ACP_QUIESCE_MS")) : undefined,
    systemLibraryDir: composed.systemLibraryDir,
    ttlSec,
    startedAt,
    version: VERSION,
    log: (line) => console.error(line),
  });
  const server = new AcpServer(lineWriter(Deno.stdout), backend, {
    name: "loom",
    version: VERSION,
  });

  // A KILL MUST NOT TAKE THE TRACE WITH IT — the same rule as `main.ts` `flushOnSignal`: a client's timeout
  // (Harbor's) ends us with a signal, and `Session.close` is what writes the transcripts out.
  // THE COMPOSED LIBRARY COPY (`LOOM_EXTRA_LIBRARY`) is a full copy of the base library in TMPDIR, so it goes
  // when we do: after the sessions are closed (a session reads it until then), on both exit paths.
  const removeScratch = () =>
    composed.scratch
      ? Deno.remove(composed.scratch, { recursive: true }).catch(() => {})
      : Promise.resolve();
  let closing: Promise<void> | undefined;
  const closeAll = () => (closing ??= backend.close().finally(removeScratch));
  for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"] as Deno.Signal[]) {
    try {
      Deno.addSignalListener(sig, () => {
        // 128 + the signal's number, the status a shell reports for it.
        void closeAll().finally(() => Deno.exit(SIGNAL_EXIT[sig] ?? 143));
      });
    } catch { /* not on this platform */ }
  }

  // Lines are dispatched WITHOUT awaiting their answers, so a `session/cancel` can overtake the prompt it
  // cancels. What is awaited is all of them, at end of input.
  const inflight = new Set<Promise<void>>();
  const dec = new TextDecoder();
  let buf = "";
  for await (const chunk of Deno.stdin.readable) {
    buf += dec.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      const p = server.line(line).finally(() => inflight.delete(p));
      inflight.add(p);
    }
  }
  if (buf.trim()) await server.line(buf);
  // End of input: the client is gone, so nobody is left to read an answer. A prompt still running is not
  // waited for; closing the sessions stops it and writes its trace, exactly as a kill would.
  await closeAll();
  return 0;
}
