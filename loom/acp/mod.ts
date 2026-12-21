// `loom acp` — loom as an Agent Client Protocol agent on stdio (https://agentclientprotocol.com).
//
// The wire is `./protocol.ts`; the agent is `./backend.ts`, on the session lifecycle task mode shares (`./live.ts`).
// So `loom acp` is a MODE of the one harness, not a second agent: the loop, the prompt, the repl and its
// verbs, the library, sub-agents and compaction are unchanged, and only the front end differs.
//
// STDOUT IS THE PROTOCOL. Every line on it is one JSON-RPC message; anything loom would print goes to
// stderr (`console.log` is pointed there for the life of the process), because one stray line on stdout is
// a parse error in the client.
//
// Configuration: the flags `loom` takes, plus the environment a client that can set nothing else needs
// (`./README.md` "Environment" says why each one exists).
import { detectShell } from "../detect_shell.ts";
import { flushOnSignal } from "../flush_on_signal.ts";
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

Environment: LOOM_ACP_PROVIDER (or --provider), LOOM_ACP_TRACE_DIR,
LOOM_ACP_TTL_SEC (or --task-ttl), LOOM_SYSTEM_LIBRARY, LOOM_EXTRA_LIBRARY, and the
provider's credentials.`;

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

  const { configPath, emptyConfig, loadConfig, missingKeyEntry, noKeySentence, resolveProvider } =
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
    const missing = missingKeyEntry(r.choice.entry);
    if (missing) {
      throw new Error(
        noKeySentence(missing, "add it with `loom pii add " + missing + " <your key>`"),
      );
    }
    return { spec: r.choice.spec, entry: r.choice.entry };
  };

  const env = (k: string) => Deno.env.get(k)?.trim() || undefined;
  // ONE time limit: `--task-ttl`, the flag task mode reads, or LOOM_ACP_TTL_SEC for a client that can set only
  // the environment (Harbor's agent computes it per task).
  const ttlRaw = args["task-ttl"] ?? env("LOOM_ACP_TTL_SEC");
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
    resolve,
    shell: args["repl-sh"] === false ? undefined : await detectShell(),
    traceDir: env("LOOM_ACP_TRACE_DIR"),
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

  // Closing writes every session's trace; the composed library copy goes after (a session reads it until then).
  let closing: Promise<void> | undefined;
  const closeAll =
    () => (closing ??= backend.close().finally(() =>
      composed.scratch
        ? Deno.remove(composed.scratch, { recursive: true }).catch(() => {})
        : undefined
    ));
  flushOnSignal(closeAll);

  // Lines are dispatched WITHOUT awaiting their answers, so a `session/cancel` can overtake the prompt it
  // cancels. End of input: nobody is left to read an answer, so closing stops whatever still runs.
  const dec = new TextDecoder();
  let buf = "";
  for await (const chunk of Deno.stdin.readable) {
    buf += dec.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      void server.line(line);
    }
  }
  if (buf.trim()) await server.line(buf);
  await closeAll();
  return 0;
}
