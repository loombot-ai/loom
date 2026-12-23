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
import { flushOnSignal } from "../flush_on_signal.ts";
import { checkFlagValues, parseFlags, UsageError } from "../flags.ts";
import { ensureUserLibrary, userLibrary } from "../library.ts";
import { homeDir } from "../home.ts";
import { replChild } from "../repl/repl.ts";
import { VERSION } from "../version.ts";
import { AcpServer } from "./protocol.ts";
import { LoomBackend } from "./backend.ts";
import { CANCEL_SETTLE_MS } from "./live.ts";
import { composeSystemLibrary } from "./library_env.ts";

export const ACP_USAGE =
  `usage: loom acp [--provider SPEC] [--model ID] [--library DIR] [--no-repl-sh] ...

Speak the Agent Client Protocol on stdin/stdout: a client (an editor, Harbor's
ACP agent) spawns this and drives sessions over JSON-RPC. Every session is a
full loom session in the client's cwd; nothing about the agent differs.

Environment: LOOM_ACP_PROVIDER (or --provider), LOOM_ACP_TRACE_DIR,
LOOM_SYSTEM_LIBRARY, LOOM_EXTRA_LIBRARY, and the provider's credentials.
There is no time limit: the client's own deadline applies; on SIGTERM loom
ends the turn and closes cleanly.`;

/** How long a close waits for the prompts it cancelled to be answered: twice the cancel's own settle (10 s). */
const ANSWER_BOUND_MS = CANCEL_SETTLE_MS * 2;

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
  const args = parseFlags(argv);
  if (args.help) {
    console.error(ACP_USAGE);
    return 0;
  }
  if (args._.length) throw new UsageError("loom acp takes no task: the client sends prompts");
  // Nothing may reach stdout but the protocol.
  console.log = (...a: unknown[]) => console.error(...a);
  console.info = console.log;

  // THE SHARED RESOLVER (`providers/config.ts` `chooseProvider`): the one-off rule, then the entry. A keyless
  // entry resolves - `setModel` accepts it, and the first prompt is the provider error naming the key.
  const { chooseProvider } = await import("../providers/config.ts");
  const resolve = (flag: string | undefined) => {
    const r = chooseProvider({ flag, model: args.model });
    if (!r.ok) throw new Error(r.message);
    return { spec: r.choice.spec, entry: r.choice.entry };
  };

  const env = (k: string) => Deno.env.get(k)?.trim() || undefined;
  const badValue = checkFlagValues(args, "loom acp");
  if (badValue) throw new UsageError(badValue);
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
  // The CLI's start sweeps run per session cwd, in the background, from the backend (`LoomBackend` `#sweep`).
  const backend = new LoomBackend({
    args,
    defaultSpec: args.provider ?? env("LOOM_ACP_PROVIDER"),
    resolve,
    traceDir: env("LOOM_ACP_TRACE_DIR"),
    systemLibraryDir: composed.systemLibraryDir,
    version: VERSION,
    log: (line) => console.error(line),
  });
  const server = new AcpServer(lineWriter(Deno.stdout), backend, {
    name: "loom",
    version: VERSION,
  });

  // Lines are dispatched WITHOUT awaiting their answers, so a `session/cancel` can overtake the prompt it
  // cancels; each is held here until it is answered.
  const answering = new Set<Promise<void>>();
  const dispatch = (line: string) => {
    const p = server.line(line).catch(() => {}).finally(() => answering.delete(p));
    answering.add(p);
  };

  // A CLOSE ENDS THE TURN IN FLIGHT FIRST — a signal's and end of input's alike: every session is cancelled as
  // `session/cancel` cancels it, and the prompts in flight are ANSWERED (`cancelled`, within the cancel's own
  // settle) before anything closes. Then every session's trace and summary; the composed library copy goes after
  // (a session reads it until then).
  let closing: Promise<void> | undefined;
  const closeAll = () => (closing ??= (async () => {
    backend.cancelAll();
    let bound: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      // A SNAPSHOT: the prompts in flight when the close began. A line dispatched after it is not waited for.
      Promise.all([...answering]),
      new Promise((r) => bound = setTimeout(r, ANSWER_BOUND_MS)),
    ]);
    clearTimeout(bound);
    await backend.close();
    if (composed.scratch) await Deno.remove(composed.scratch, { recursive: true }).catch(() => {});
  })());
  flushOnSignal(closeAll);

  const dec = new TextDecoder();
  let buf = "";
  for await (const chunk of Deno.stdin.readable) {
    buf += dec.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      dispatch(line);
    }
  }
  if (buf.trim()) await server.line(buf);
  await closeAll();
  return 0;
}
