// `loom` CLI — argv in, a Session out. Everything else lives in session.ts (the
// interface-agnostic part) and cli/mod.ts (the terminal driver), so a different
// front end replaces one file instead of refactoring loom.
//
//   loom "task"                  one shot in the current directory
//   loom                         a conversation, when stdin is a terminal
//   echo "task" | loom           one shot, task from the pipe
//
// Exit code: 0 for every agent outcome — a spent step budget, a wrong answer — because
// scoring is the gym's job (loom-hq/docs/runner.md §Exit code). 2 is BAD USAGE (the command was
// wrong: an unknown flag, a refused value, no task). 1 is everything else that stops a run:
// a harness fault (provider/bridge failure, --task-ttl, a throw from run or close). 3 is the
// provider REFUSING the content (a safety filter; `ContentRefusal`) — neither an answer nor a fault.
import { agentOptions, checkFlagValues, type LoomArgs, parseFlags, UsageError } from "./flags.ts";
import { type Handoff, Session } from "./session.ts";
import { replChild } from "./repl/repl.ts";
import {
  endingNotice,
  isConversationTaskFile,
  listSessions,
  loadTaskConversation,
  resumeNotice,
  sessionId,
  sessionName,
  sessionPath,
} from "./sessions.ts";
import type { ChatMessage } from "./providers/types.ts";
// The library owns the default because the PROMPT sentence is built there; the USAGE text below reads the
// same constant, and `flags.ts` seeds the flag from it, so no door can default differently.
import { ensureUserLibrary, userLibrary } from "./library.ts";
import { homeDir } from "./home.ts";
import { AGENT_LOG, rootAgentDir } from "./layout.ts";
import { join } from "@std/path";
import { startNotes } from "./start_notes.ts";
import {
  DEFAULT_MAX_CONTEXT,
  DEFAULT_MAX_PROCESSES,
  DEFAULT_TTL_SEC,
  type RunMode,
} from "./worker/rollout.ts";
import { DEFAULT_MAX_INLINE_IMAGES } from "./worker/output.ts";

// Bedrock's output cap from its import-free file, NOT from `bedrock.ts`, which would load the AWS SDK into
// every run (`providers/bedrock_limits.ts` says why).
import { BEDROCK_DEFAULT_MAX_TOKENS as BEDROCK_MAX_TOKENS } from "./providers/bedrock_limits.ts";
import { VERSION } from "./version.ts";
// The one error a run cannot answer as a tool result: the installation cannot run a repl at all.
import { CHILD_MARKER, ReplUnavailableError } from "./deno_cli.ts";
// The wizard's IO shapes. TYPE-ONLY, so this adds no edge to the startup graph (`wizard.ts` is loaded
// dynamically, when a bare `loom` finds nothing configured).

// Every default below is INTERPOLATED, never retyped. Each used to appear twice — once as the real
// value and once as a number in this text — with nothing keeping them equal, and a `--help` that
// misstates a default is worse than one that omits it.
const USAGE = `usage: loom [task] [options]

A TASK puts loom in TASK MODE: solve it and exit. NO task means an
INTERACTIVE conversation - a line you type is a message, Ctrl-D finishes.
The task is the argument, --task-file, or stdin; with no task and no
terminal there is nothing to do, which is an error.

  --task-file FILE     the task from a file; its name decides the shape.
                       A FILE ending in .jsonl is a CONVERSATION, whose
                       LAST message must be a user message - the request this
                       run answers. NOT checked: that the
                       conversation matches the disk
  --task-ttl SEC       wall clock for the whole run, the ONLY bound the harness
                       has (task mode default ${DEFAULT_TTL_SEC}; interactive: none).
                       Exceeding it is exit 1
  --add-dir DIR        another package the agent may READ AND WRITE, beyond the
                       workdir; repeatable
  --library DIR        THE USER LIBRARY for this run: read AND written, created
                       if absent (default ~/.loom/library)
  --provider NAME      the entry in ~/.loom/config.json this run uses.
                       TYPE:MODEL[@URL] (openai, anthropic, bedrock, scripted)
                       is a ONE-OFF that saves nothing. Absent, the entry the
                       file's "default" names is used
  --model ID           the model for this run, overriding the entry's
  --resume ID          resume the session ID names. OMIT the flag and loom
                       starts a NEW conversation; bare --resume resumes the
                       LAST session in this workdir
  --max-processes N    live subprocesses: workers + repls (default ${DEFAULT_MAX_PROCESSES})
  --max-inline-imgs N  attachments per payload (default ${DEFAULT_MAX_INLINE_IMAGES})
  --max-tokens N       cap one assistant turn (bedrock/anthropic; default ${BEDROCK_MAX_TOKENS})
  --max-context N      the model's context window, positive (default ${DEFAULT_MAX_CONTEXT})
  --no-repl-sh         deny the repl subprocesses: no sh, no Deno.Command, no
                       startWorker.shell, no local MCP command (default: allowed)
  --doctor             what loom left running on this machine, in five rows, and
                       whether this build can run a repl here: the RUNTIME row is
                       that question, answered by one exec the check writes its
                       evidence for in .loom/doctor/, with no model and no
                       network - and THAT ROW'S ANSWER IS THE EXIT CODE. The
                       report is printed and, on every run, written for machines
                       to .loom/doctor/report.json
  --version            print the version and exit 0
  --install-system-library
                       write this build's system tree beside the binary, where a
                       run and every server it starts can read it with no HOME at
                       all. install.sh runs it at install time; a run of a binary
                       nobody installed does it itself. A checkout or a bundle
                       reads its tree in place and writes nothing
  --help               this text

--doctor is how a person asks whether this build can run a repl here: its RUNTIME
row is that question and its exit code is that row's answer. It takes no other
flag - the report is PRINTED, and .loom/doctor/report.json is written on every
run for machines. --version, --help and every command that spawns no repl run
without a deno on PATH.

loom-hq/docs/runner.md §A is this list with the reasons: what each flag is FOR, and
why a value is refused.
`;

/**
 * What `/bin/sh` actually is, so the prompt can say so.
 *
 * The agent cannot find this out without spending a turn, and guessing wrong is a confusing class of
 * failure: `/bin/sh` is bash on macOS, so bashisms work, and usually dash on Linux, so they do not.
 * `BASH_VERSION` asks the direct question — only bash sets it — rather than inspecting a symlink,
 * which varies by distro.
 *
 * Best-effort: any failure yields undefined and the prompt omits it, which beats asserting something
 * wrong. Only called when commands are permitted, since it is itself a subprocess.
 */
/**
 * ONE LINE FROM THE TERMINAL, for the wizard - and the ONLY place in loom that reads a line of input.
 *
 * THE QUESTION GOES TO STDERR: stdout carries a task run's result, and a prompt printed there would land in
 * a gym's answer. The terminal is in cooked mode, so the tty echoes what is typed and this reads a byte at
 * a time until the newline.
 *
 * `undefined` MEANS THE INPUT ENDED, which is how Ctrl-D abandons the wizard. The alternative - returning
 * an empty line - is a closed stream asking the same question forever, which is the one failure mode a
 * wizard must not have.
 */
async function askAtTerminal(question: string): Promise<string | undefined> {
  await Deno.stderr.write(new TextEncoder().encode(question));
  const byte = new Uint8Array(1);
  const typed: number[] = [];
  while (true) {
    const read = await Deno.stdin.read(byte);
    if (read === null) {
      return typed.length ? new TextDecoder().decode(new Uint8Array(typed)) : undefined;
    }
    if (byte[0] === 0x0a) break; // the newline ends the line
    if (byte[0] !== 0x0d) typed.push(byte[0]);
  }
  return new TextDecoder().decode(new Uint8Array(typed));
}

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

/**
 * WHAT to do and HOW to read it: the task, and whether this is a conversation.
 *
 * Three sources in priority order — `--task-file`, the positional, then stdin — and the mode falls out
 * of the same question. Keyed on `isTerminal` rather than merely "no task", so `echo task | loom` still
 * works: a pipe means stdin carries the task, a terminal means it carries chat.
 *
 * `null` means bad usage: no task, no terminal, and nothing on stdin.
 */
/** A `--task-file` that cannot be read is the COMMAND being wrong (exit 2), not the run failing. */
async function readTaskFile(path: string): Promise<string> {
  try {
    return await Deno.readTextFile(path);
  } catch (e) {
    throw new UsageError(`cannot read --task-file ${path}: ${e instanceof Error ? e.message : e}`);
  }
}

async function resolveTask(
  args: Args,
): Promise<
  { task: string; mode: RunMode; seed?: { path: string; messages: ChatMessage[] } } | null
> {
  // A `.jsonl` --task-file is a CONVERSATION whose last message is the task (`loadTaskConversation`);
  // decided by the name alone. The positional and stdin are always plain text.
  const file = args["task-file"];
  if (file && isConversationTaskFile(file)) {
    const { seed, request } = loadTaskConversation(file);
    return { task: request, mode: "task", seed: { path: file, messages: seed } };
  }
  let task = file ? await readTaskFile(file) : (args._[0] as string | undefined) ?? "";
  // DERIVED, never forced: a task means TASK mode, no task means a conversation. There is deliberately
  // no flag to override it — a mode you can state in one sentence beats one you can also force, and
  // forcing it only ever mattered for a pipe, where stdin is ambiguous between the task and chat input.
  // This is the only door that derives a mode; every other caller passes one or gets
  // `DEFAULT_RUN_MODE`.
  const mode: RunMode = !task && Deno.stdin.isTerminal() ? "interactive" : "task";
  if (mode === "task" && !task) {
    task = Deno.stdin.isTerminal() ? "" : (await new Response(Deno.stdin.readable).text()).trim();
    if (!task) return null;
  }
  return { task, mode };
}

/** What only the call site knows: the invocation, and the display it is driving. */
interface OpenCtx {
  workdir: string;
  /** Empty on every session after the first — the task belongs to the invocation, not to each one. */
  task: string;
  sessionFile: string;
  mode: RunMode;
  shell?: string;
  obs?: { onHandoff: (h: Handoff) => void; onProgress: () => void };
  /** A `.jsonl` `--task-file`'s messages BEFORE its request: the first session only, like the task. */
  seed?: { path: string; messages: ChatMessage[] };
}

/**
 * Flags -> `SessionOptions`: the shared mapping, plus the four things only THIS door knows.
 *
 * Every knob a flag decides is in `agentOptions` (`loom/flags.ts`), which `loomd` spreads too — so a new
 * flag is added once and both doors have it. What is left here is the invocation: where the agent works,
 * what it was asked, which file the conversation lives in, and whether this is a conversation at all.
 */
export function sessionOptions(
  args: Args,
  ctx: OpenCtx,
  /** The entry the provider resolved to, when there is one: it carries "maxContext" and "maxTokens". */
  entry?: { maxContext?: number; maxTokens?: number },
): Parameters<typeof Session.open>[0] {
  return {
    ...agentOptions(args, entry),
    workdir: ctx.workdir,
    // Non-null because `main` refuses a missing `--provider` as bad usage before reaching here. The
    // assertion is the type system's price for validating in the one place that can print usage.
    provider: args.provider!,
    // The task belongs to the invocation, not to every session you visit afterwards.
    task: ctx.task,
    sessionFile: ctx.sessionFile,
    mode: ctx.mode,
    ...(ctx.seed ? { seed: ctx.seed } : {}),
    // The person is at a TERMINAL only when this is interactive; task mode is a pipe, and says nothing.
    ...(ctx.mode === "interactive" ? { frontEnd: "terminal" as const } : {}),
    shell: ctx.shell,
    // Both are the same signal — "look at the transcript again". Interactive only: task-mode
    // stdout is the result channel a gym parses.
    onHandoff: ctx.obs?.onHandoff,
    onProgress: ctx.obs?.onProgress,
  };
}

/**
 * Save the conversation when the process is killed.
 *
 * A kill must not take the conversation with it. Every transcript — the root's and every sub-agent's —
 * lives only in memory until a handoff (the session file) or `close()` (the traces), so a run killed
 * mid-turn lost the whole turn, the user's own message included. Four session folders from one day held
 * repl logs and no transcript for exactly that reason.
 *
 * Registered for BOTH modes: a task-mode gym trial is if anything more likely to be killed (a harness
 * timeout) than an interactive session, and the first version of this only covered the interactive
 * path — which is why the test caught nothing.
 *
 * Ctrl-C is MOSTLY not this path — but it is not never, which is what this used to get wrong. While
 * the TUI holds the terminal in raw mode Ctrl-C arrives as a byte and `cli/tui.tsx` handles it as the
 * interrupt (Esc lost that job; it dismisses what is on screen). Raw mode is released the moment the UI
 * unmounts, and deliberately again while SUSPENDED (Ctrl-Z) — and in those windows Ctrl-C is a real
 * SIGINT that lands HERE. Measured: a Deno signal listener suppresses the default action completely, so
 * two SIGINTs were caught and the process was still alive after 4s. The handler that exists to save a
 * transcript was, in that window, the reason the one key everyone presses to escape did nothing.
 *
 * So: flush, then get out of the way and let the signal do what it means. Removing the listeners and
 * re-raising is what makes that true, rather than `Deno.exit(130)` guessing at the right code for a
 * signal we did not identify — SIGTERM and SIGINT differ in what a shell reports, and `kill -TERM` on a
 * process that exits 130 looks like it was interrupted at a keyboard nobody touched.
 *
 * Returns a disposer, and the caller must use it: this was registered per SESSION inside the resume
 * loop with nothing ever removed, so every `/resume` stacked another handler holding a DEAD session.
 * Three switches meant one `kill` running three concurrent `close()` calls, two of them on sessions
 * already torn down.
 */
function flushOnSignal(session: Session): () => void {
  const sigs = ["SIGTERM", "SIGHUP", "SIGINT"] as Deno.Signal[];
  // Per-signal, so the re-raise below can be the signal that actually arrived.
  const handlers = new Map<Deno.Signal, () => void>();
  const remove = () => {
    for (const [sig, h] of handlers) {
      try {
        Deno.removeSignalListener(sig, h);
      } catch { /* never registered on this platform */ }
    }
    handlers.clear();
  };
  let flushing = false;
  for (const sig of sigs) {
    // GUARDED: a second Ctrl-C while the flush is still writing must not start a second one, and it
    // must not be swallowed either — the re-raise at the end is what ends the process.
    const h = () => {
      if (flushing) return;
      flushing = true;
      void (async () => {
        // AWAITED before re-raising, or the write loses the race with the process ending.
        await session.close().catch(() => {});
        remove();
        // The default action, now that nothing is listening: the process dies with the status a shell
        // expects for this signal.
        try {
          Deno.kill(Deno.pid, sig);
        } catch {
          Deno.exit(130); // no permission to signal ourselves; the old behaviour is the fallback
        }
      })();
    };
    handlers.set(sig, h);
    try {
      Deno.addSignalListener(sig, h);
    } catch {
      handlers.delete(sig); /* not available on this platform */
    }
  }
  return remove;
}

/** INFERRED from the spec in `flags.ts`, so the helpers here cannot describe a flag set that does not exist. */
type Args = LoomArgs;

async function main(): Promise<number> {
  // THE HIDDEN FIRST WORD, ANSWERED BEFORE EVERYTHING ELSE: a compiled loom re-execs ITSELF for every
  // repl child, because a release has no `deno` on PATH to spawn (`deno_cli.ts` `replChildStart`).
  // `repl/child_host.ts` narrows the grant the binary was compiled with and then runs the child
  // program, and NOTHING below this line happens in a child: no parse, no provider, no session, no
  // library resolution. The child is a repl, not a second CLI.
  //
  // It is answered here rather than as a flag in `flags.ts` for `--version`'s reason and one more: this
  // word is not a command a person has any use for, and a spec shared with `loomd` would accept it
  // there too and drop it.
  if (Deno.args[0] === CHILD_MARKER) {
    const { runReplChild } = await import("./repl/child_host.ts");
    return await runReplChild(Deno.args.slice(1));
  }
  // ANSWERED BEFORE THE PARSE, and before anything else can fail: `--version` must work on a machine
  // with no HOME, no provider and no terminal, which is the state a release artifact is first run in.
  // It is not a declared flag in `flags.ts` because that spec is shared with `loomd`, where a flag
  // nobody maps would be accepted and dropped.
  if (Deno.args.includes("--version")) {
    console.log(VERSION);
    return 0;
  }
  // `loom --install-system-library` — WRITE THIS BUILD'S SYSTEM TREE BESIDE THE BINARY, ONCE, NOW.
  // `install.sh` runs it as the last step of a compiled install (`loom/system_library.ts` says where the
  // tree goes and why that address is the binary's and not $HOME's), and it is answered here for
  // `--version`'s reason: the machine it has to work on has no HOME to write, no provider and no terminal,
  // and resolving a provider first would fail before the one thing it was asked for.
  //
  // IT IS ALSO WHAT MAKES THE FLAG WORTH HAVING OVER THE IMPLICIT WRITE. `library.ts` resolves
  // `BUILTIN_DIR` while this file is being imported, so a compiled loom writes its tree out at start
  // anyway - silently, and whether or not anyone asked. This is that same write made a COMMAND: it can be
  // run at install time, it says where the tree went on stdout and why if it could not, and its exit code
  // is the answer - which the installer reports as a warning rather than failing an install over it (a
  // binary that cannot write beside itself still runs, from the HOME copy).
  //
  // TAKES NO OTHER WORD, like `--doctor`: a second argument here would be a flag quietly ignored beside an
  // action that already happened.
  if (Deno.args.includes("--install-system-library")) {
    const rest = Deno.args.filter((a) => a !== "--install-system-library");
    if (rest.length > 0) {
      console.error(
        "loom: --install-system-library writes this build's system tree and starts nothing else, so it " +
          "takes no other argument; got " + rest.join(" ") + ".",
      );
      return 2;
    }
    const { installSystemLibrary } = await import("./system_library.ts");
    if (!Deno.build.standalone) {
      // A checkout or a bundle has real files already, and copying nothing is the whole of the answer
      // (`install.sh`'s bundle door does not call this; a person asking gets told why it is empty).
      const { BUILTIN_DIR } = await import("./library.ts");
      console.log("system library: read in place at " + BUILTIN_DIR + " (nothing to install)");
      return 0;
    }
    const done = installSystemLibrary();
    if (!done.ok) {
      console.error(
        "[loom] the system library could not be written beside this binary (" + done.why + "). " +
          "A run of this loom will copy it under $HOME instead, the first time it starts - and a machine " +
          "whose HOME cannot be written has no copy another process can read, which is what " +
          "`--install-system-library` exists to prevent. Write to " +
          (done.root ?? "the install directory") +
          " and run this again.",
      );
      return 1;
    }
    console.log(
      "system library: " + done.dir + (done.wrote ? " (written now)" : " (already this build's)"),
    );
    return 0;
  }
  // (THE BUILD CHECK ITSELF MOVED UNDER `--doctor` on 2026-10-05. There was a `--check-runtime` flag here,
  // answered as early as `--version` is and for the same reason: it has to run on a release artifact,
  // where no provider is configured, there may be no HOME and there is no terminal. It is the RUNTIME
  // row of that report now, and the ROW'S ANSWER IS THE REPORT'S EXIT CODE, so nothing about such a
  // machine is lost - and the evidence it leaves is `.loom/doctor/repl-ran.txt`, which is what lets
  // `tools/package.ts` check the child's work from OUTSIDE the artifact.)
  // `loom --doctor` — WHAT THIS MACHINE IS CARRYING, and whether this build can run a repl here.
  // Answered here, before the parse and before a provider is resolved, for `--version`'s reason: it is a
  // question about the MACHINE, not about a conversation, and it needs no provider, no task and no
  // terminal. It was a second binary (`loom-doctor`) from 2026-09-23 to 2026-10-05 and is one flag again
  // (Xiaohu) — cheap, because `loom` already imports `doctor.ts` for its own startup sweep, which is the
  // same file this reaches.
  //
  // EXACTLY `--doctor`, WITH NO OPTION AT ALL (2026-10-05): the report is printed and the machine-readable
  // form is written to `.loom/doctor/report.json` on every run, so there is nothing left for a flag to
  // choose. Any other word is REFUSED by the command itself, because a flag quietly ignored beside a report
  // is a run that did not do what was asked. `--help` is the one exception, and it prints THIS page: the
  // flag is documented where a person finds flags, not in a second usage text.
  if (Deno.args.includes("--doctor")) {
    const rest = Deno.args.filter((a) => a !== "--doctor");
    if (rest.includes("--help") || rest.includes("-h")) {
      console.log(USAGE);
      return 0;
    }
    const { doctorCommand } = await import("./doctor.ts");
    return await doctorCommand(rest);
  }
  // `loom providers` — WHAT THIS MACHINE WOULD RUN, and the state of the file that decides it. Answered
  // here, before the parse and before a provider is resolved, for `--version`'s reason: this is the command
  // a machine with nothing configured needs, and that is exactly the machine where resolving a provider
  // would fail first and print something else.
  //
  // EXACTLY the one word, with nothing after it but `--help` (the report IS this command's help). There are
  // NO SUBCOMMANDS, deliberately (Xiaohu, 2026-10-05): the wizard a bare `loom` runs is how an entry gets
  // created, so this stays the thing that TELLS you what a machine would run. `providers` is ALSO a legal
  // TASK - the positional truly is the task (`resolveTask`) - so the word stays reserved as narrowly as it
  // can be:
  // is also a legal TASK — the positional really is the task (`resolveTask`) — so the word is reserved as
  // narrowly as it can be: `loom providers do a thing` still reaches the task path rather than becoming a
  // command that silently ignored what it was given.
  if (
    Deno.args[0] === "providers" &&
    (Deno.args.length === 1 || (Deno.args.length === 2 && (Deno.args[1] === "--help" ||
      Deno.args[1] === "-h")))
  ) {
    const { providersCommand } = await import("./providers/config.ts");
    return await providersCommand(Deno.args.slice(1));
  }
  const args = parseFlags(Deno.args);
  if (args.help) {
    console.log(USAGE);
    return 0;
  }

  // WHERE THE PROVIDER COMES FROM, in the one order that is a rule (`providers/config.ts` `resolveSpec`):
  // `--provider` if given, else the config file's `default`, else a message that teaches BOTH ways. Checked
  // HERE rather than left to `makeProvider`, so "you did not pick a model" is bad usage with the forms in
  // front of you, rather than a provider fault thrown after the workdir is resolved.
  //
  // THE FILE IS READ FOR A SECOND REASON, and it is why a file that cannot be READ stops the run: it names
  // the KEY VARIABLES that must not reach an agent (`keyEnv`), and those names are data — no static list
  // knows them. `loadConfig` is the door that registers them (`providers/keyvars.ts`), so a run that
  // shrugged at a broken file would be a run with an unknown scrub list. A MISSING file is not an error:
  // that is a machine which configured nothing, and `--provider` alone is still enough.
  const {
    configPath,
    emptyConfig,
    loadConfig,
    migrateConfigFile,
    OPENAI_ENV_KEY_VAR,
    resolveProvider,
  } = await import(
    "./providers/config.ts"
  );
  // THE FILE'S OLD SPELLING, REWRITTEN FOR A PERSON, ONCE, SAID ONCE (2026-10-05). A real
  // `~/.loom/config.json` spelled its endpoint `url`; the reader accepts that (so the entry WORKS), and this
  // puts the file back in the house spelling the moment a run needs a provider at all.
  //
  // ON STDERR RATHER THAN `startNote`: a start note needs the run's log to exist, and this line is said
  // before there is a run - it is a fact about the FILE, and the first thing a person should see is that
  // their config was touched (and why). It is a NOTE, never a refusal: a machine that cannot write its own
  // home still runs, and the line says that instead.
  const migrated = migrateConfigFile();
  if (migrated) console.error(migrated);
  // ONE CLOSURE, because the WIZARD writes the file and the answer then has to be asked for again:
  // `--provider NAME` (an entry)  >  the file's `default`  >  the de-facto OPENAI_API_KEY triple  >  a
  // message that teaches all three. `--model` overrides the model that produced, and that is the ONE
  // override the command line has: pointing at another ENDPOINT means using another service, which is an
  // entry rather than a flag.
  //
  // A ONE-OFF SPEC NEVER READS THE FILE, and that is a RULE rather than an optimisation: it needs nothing
  // from it - no entry, no `default` - so a machine whose `~/.loom/config.json` is broken (or holds an
  // entry this build refuses) can still run a hermetic `scripted:` test or a one-off against another
  // endpoint. A BARE NAME does read it, because the entry has to be found; so does an absent flag, which
  // is the whole point of `default`. Measured: a real `~/.loom/config.json` carrying a field the reader
  // refuses failed every `scripted:` run in the suite until this line existed.
  const resolveOnce = () => {
    const flag = args.provider?.trim();
    const oneOff = flag !== undefined && flag !== "" && (flag.includes(":") || flag.includes("@"));
    return resolveProvider({
      flag,
      model: args.model,
      config: oneOff ? emptyConfig() : loadConfig(),
      path: configPath(),
    });
  };
  let chosen;
  try {
    chosen = resolveOnce();
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 2;
  }
  if (!chosen.ok) {
    // THE WIZARD, AND ONLY WHEN THE USER DID NOT GIVE ONE. Two conditions, and both are the rule
    // (Xiaohu, 2026-10-05): "如果用户没有提供provider，那就在启动的时候询问使用哪个或新建" - at STARTUP,
    // when NOTHING WAS PROVIDED, and only with a TERMINAL on stdin.
    //
    // A FLAG THAT WAS PROVIDED AND REFUSED IS NOT THIS CASE: it is a typo, and a prompt cannot fix a typo -
    // it would ask somebody to create an entry they did not need, and (with a TTY) could even write one
    // before re-failing on the same bad flag. So the refusal is printed and the exit is 2. A prompt that
    // blocks a CI job is worse than a usage error, which is the other half of the condition: a pipe, a
    // redirect or a closed stdin never reaches this line.
    const flagGiven = (args.provider ?? "").trim() !== "";
    if (!flagGiven && Deno.stdin.isTerminal()) {
      const { runWizard } = await import("./providers/wizard.ts");
      const wrote = await runWizard({
        ask: askAtTerminal,
        say: (line) => console.error(line),
      });
      if (wrote) {
        try {
          chosen = resolveOnce();
        } catch (err) {
          console.error(err instanceof Error ? err.message : String(err));
          return 2;
        }
      }
    }
    if (!chosen.ok) {
      console.error(chosen.message);
      return 2;
    }
  }
  if (chosen.choice.source === "env") {
    // SAID OUT LOUD, once, on stderr: nothing else in the run would mention that no entry exists and the
    // key came from the environment. This is the honest half of the zero-config path.
    console.error(
      "[loom] no config entry: running on " + OPENAI_ENV_KEY_VAR +
        " from the environment, with the model from --model. 'loom providers add' writes the entry this",
    );
    console.error("[loom] stands in for; 'loom providers' reports it while it does not exist.");
  }
  // PUT BACK ON THE PARSED FLAGS: every other reader of the provider (`sessionOptions`, the welcome line,
  // every sub-agent) already reads `args.provider`, and what they want is the RESOLVED spec. One place
  // knows about the file; nothing downstream has to.
  args.provider = chosen.choice.spec;

  // The VALUE refusals — `--task-ttl 0`, and a `--max-context` that is not a window — live in
  // `flags.ts` beside the spec, with the reason each is refused rather than clamped. Both doors call
  // this, so `loomd` cannot come to accept a window `loom` refuses; only the `loom:` prefix is ours.
  const badValue = checkFlagValues(args, "loom");
  if (badValue) {
    console.error(badValue);
    return 2;
  }

  // A WRITABLE USER LIBRARY IS A REQUIREMENT (2026-10-05), not a nicety: the prompt tells the agent to
  // keep what it works out in that directory, and a destination the sandbox refuses is the exact failure
  // `libraryContext` exists to prevent. So this is checked BEFORE the run, not discovered at the first
  // write - and a machine with NO HOME has no user library at all, which is the same failure rather than a
  // milder one. ONE line, naming the path (or the missing variable), the reason and the flag; then out.
  // Exit 1 rather than 2: nothing about the COMMAND is wrong - the machine cannot do what the command asks
  // - which is the same distinction `loom-hq/docs/runner.md` draws everywhere else. loomd refuses the same way
  // (`loomd/serve.ts`): a server guessing a home is a different risk, not a smaller one.
  const userLib = userLibrary(args.library, homeDir());
  const libOk = ensureUserLibrary(userLib);
  if (!libOk.ok) {
    console.error("[loom] " + libOk.message);
    return 1;
  }

  // The agent works where loom was STARTED. There is no flag for it: a caller that wants a different
  // directory chdirs, which every caller can do — a shell with `cd`, a spawn with its own `cwd`, an
  // exec API with `sh -lc 'cd X && …'`. A flag would create a second notion of "where" that can
  // disagree with the process's own, and the repl already runs with `cwd=workdir`, so they would
  // have to be reconciled anyway.
  const workdir = Deno.cwd();

  // THE REPL CHILD, SNAPSHOTTED NOW (`repl/repl.ts` `replChild`): every repl this process starts is spawned from
  // a copy of `js_repl.ts` and its local imports taken at this start, so a merge while it runs cannot put a
  // newer child under this older harness. Once per process, ~55ms measured on this laptop.
  replChild();

  // A START-TIME CLEANUP THAT FAILS SAYS WHY, ONCE: on stderr while nothing is drawn, as an ink notice once
  // the interactive UI is up (a late failure used to land raw in the middle of a frame), and in the run's log
  // once there is a run (`loom/start_notes.ts`). It used to be swallowed, and a dir the sweep cannot remove
  // is one it fails on at every start, silently. Only failures come through here: the removal lines stay
  // quiet in the CLI (below).
  const notes = startNotes();
  const startNote = notes.note;

  // THE ONE SWEEP THAT HAPPENS WITHOUT BEING ASKED, and it is here rather than in a daemon or a cron for
  // the reason `bugs/merged/leaked-slack-mcp-trees.md` gives: SIGKILL runs no handler, so the only place
  // a leak can be reclaimed is the NEXT start. It acts only where a dead run of THIS workdir is provable
  // — see `sweepDeadRuns` — and reports what it did, because a process disappearing silently is the
  // thing that made this bug take three days to notice. Before the UI exists, so a line cannot land in
  // the middle of an ink frame.
  try {
    const { sweepDeadRuns } = await import("./doctor.ts");
    const swept = await sweepDeadRuns(workdir);
    for (const line of swept.lines) console.error(line);
  } catch (e) {
    // Never fatal, and never silent either: a sweep that cannot run fails the same way at every start.
    startNote("[loom] start-time cleanup of dead runs failed: " + (e as Error).message);
  }

  // THE SAME ARGUMENT FOR DISK: the temp dirs of runs that are over.
  //
  // A quit removes its own and gives up after a second (`TMP_REMOVE_MS`), and a killed run removes nothing,
  // so the leftovers can only be reclaimed here — 259 of them were in the temp root when this was written,
  // one holding 3.86M files left by killed test suites and costing an unrelated `find` 12 seconds.
  // AWAITED UP TO `START_SWEEP_BUDGET_MS` (300 ms), THEN LEFT IN THE BACKGROUND. Fired-and-forgotten, it
  // never finished in a task run: `Deno.exit` came ~0.4 s later and a dead run's dir survived three task
  // starts in a row (`tracking:on-disk-layout`, P5). What is left past the budget still
  // dies with the process, so a huge sweep costs a start 300 ms, not its length. The REMOVAL lines are
  // silent here on purpose — `loom` is a full-screen ink app a moment from now; `loomd` passes a log, its
  // stderr being its log (`loom/tmpdir.ts`). A FAILURE is not silent (`startNote`, above).
  try {
    const { sweepStaleRunDirsAtStart } = await import("./tmpdir.ts");
    await sweepStaleRunDirsAtStart({ warn: startNote });
  } catch (e) {
    startNote("[loom] start-time cleanup of stale temp dirs failed: " + (e as Error).message);
  }

  const invocation = await resolveTask(args);
  if (invocation === null) {
    console.error(USAGE);
    return 2;
  }
  const { task, mode, seed } = invocation;

  // The terminal layer, only when there is a terminal to drive. A TASK run — which is what a gym does —
  // prints one string and never needs a renderer or a line editor.
  const ui = mode === "interactive" ? await import("./cli/mod.ts") : undefined;
  // From here a start note is DRAWN: the temp sweep may still be running past its budget.
  if (ui) notes.toScreen((line) => ui.notice(ui.dim(line)));

  // A loop, because `/resume` switches conversations by opening a NEW session: the transcript
  // belongs to a live worker tree, so the honest way to change it is to tear the tree down and
  // build another rather than swap state underneath it.
  // ALWAYS a session, whether or not one was named. It costs a file nobody has to look at,
  // and it buys a single home for everything a run writes — without it, unnamed runs needed a
  // second root (`.loom/runs/`) and "where are the logs" had two answers.
  //
  // No try: `sessionPath` cannot fail any more. Every spelling now resolves to a path — a name that
  // exists is resumed, a name that does not is started, and an absent flag means the newest
  // conversation here (interactive) or a fresh one (task). The two throws it used to have were the two
  // behaviours that are gone: `--resume last` with nothing saved, and a bare name that had to exist.
  let sessionFile = sessionPath(args.resume, workdir);
  // Resolved once, not per session: it cannot change under a running process, and it is a
  // subprocess — so it is skipped entirely when commands are not permitted.
  const shell = args["repl-sh"] === false ? undefined : await detectShell();
  let first = true;
  // THE SESSION THIS RUN ENDS IN, set on the one exit that ends an INTERACTIVE run, and reported after the
  // loop below. The loop rather than the exit because a `/new` changes the session mid-run: what belongs on
  // the way out is where you ended, which is the session the next `--resume` would need.
  let endedFile: string | undefined;
  // What the loop breaks with. Only the interactive exit reaches it: a task run returns its own code from
  // inside.
  let exitCode = 0;
  while (true) {
    // The display is a projection of the root's transcript, so the observer needs a way to reach it —
    // and the callbacks have to be handed to `Session.open` before there IS a root. A getter closes
    // that circle: nothing reads it until the first event, by which time `start()` has run.
    // deno-lint-ignore prefer-const -- assigned below, after Session.open resolves.
    let live: Session | undefined;
    const obs = ui?.observe(
      () => live?.rollout.root?.transcript ?? [],
      () => live?.rollout.root?.queuedInputs ?? [],
    );
    // NO catch here. A bad spec or a missing script throws `UsageError` where it is judged
    // (`providers/factory.ts`), and the outer catch at the bottom of this file turns that into one line
    // and exit 2; anything else is a fault, exit 1 with its stack. This used to catch everything and sort
    // it by matching the MESSAGE against `bad provider|No such file|not found`, so any fault that said
    // "not found" read as bad usage.
    const session = await Session.open(sessionOptions(args, {
      workdir,
      task: first ? task : "",
      sessionFile,
      mode,
      shell,
      obs,
      ...(first && seed ? { seed } : {}),
    }, chosen.choice.entry));
    first = false;
    notes.toRunLog(join(rootAgentDir(session.runDir), AGENT_LOG));

    // On stderr: stdout carries the result, and a gym parses it.
    //
    // Say when a resume happened. It restores the model's context, not the terminal's
    // scrollback, so without this line a resumed conversation is indistinguishable from a
    // cold one until you ask the agent something only the old turns would explain.
    live = session;
    // Start before the first projection: the root owns the transcript, and a resumed session's
    // messages are already in it. Idempotent, and `chat()` calls it again for its own reasons.
    session.start();
    const servers = session.mountedServers;
    // The seed's SIZE, said before the first request so a log shows it even if that request dies; its
    // billed tokens follow once the run is over (below), and both are in meta.json's `task`.
    const started = session.taskRecord();
    if (started) {
      console.error(
        `[loom] --task-file: seeded ${session.seeded} message(s) from ${started.path}, then its last line as the request`,
      );
    }
    if (session.resumed.length) {
      // WHICH SESSION, BY NAME AND BY ID. The count alone said a resume happened and never which one, and
      // with a name per session that line can now BE the answer: the name is what a person recognizes, and
      // the id is what they type to come back to it. The CLI half of the shared naming mechanism — the
      // panel shows the same name, from the same rule (`sessions.ts` `sessionName`).
      console.error(
        resumeNotice(sessionName(sessionFile), sessionId(sessionFile), session.resumed.length),
      );
      // No separate replay path any more: a resumed conversation is just a transcript that already
      // has messages in it, and the first tick projects the whole thing. That is the point of
      // projecting — the resumed screen and the live screen are built by the same code, so they
      // cannot disagree about what was said (they used to, and the live one was the liar).
      obs?.onProgress();
    } else {
      // NEW, and said out loud — this is the other half of "a name creates or resumes". A name that
      // resumes prints its message count above; a name that STARTED something has to say so, or a typo
      // (`--session notse`) reads exactly like the conversation you meant, empty. The neighbours are
      // named too, because that is what turns the line into a correction you can act on.
      //
      // Skipped for a plain task run, which always starts a fresh conversation and would be announcing
      // the weather. A task run that NAMED a session still gets the line, on stderr, where a gym's
      // stdout contract is not.
      if (args.resume !== undefined || mode === "interactive") {
        const others = listSessions(workdir).filter((s) => s.path !== sessionFile);
        const where = args.resume ? `'${args.resume}'` : "a new conversation";
        console.error(
          `[loom] started ${where} — nothing to resume` +
            (others.length
              ? ` (${others.length} other session(s) here: ${
                others.slice(0, 3).map((s) => s.id).join(", ")
              })`
              : ""),
        );
      }
      // A new conversation gets an orientation; a resumed one gets its own turns back, which
      // says where you are far better than a banner would.
      ui?.welcome({ provider: args.provider, workdir: workdir, servers });
    }
    if (servers.length && !ui) {
      // One-shot: on stderr, because stdout carries the result a gym parses. Interactive folds
      // this into the welcome line instead of spending a row on it.
      console.error(`[loom] mounted ${servers.length} MCP server(s): ${servers.join(", ")}`);
    }

    // Removed in the `finally`, so a session switch does not leave a handler holding this session.
    const unflush = flushOnSignal(session);

    let result;
    try {
      if (mode === "task") {
        result = await session.run();
        const record = session.taskRecord();
        if (record) {
          console.error(
            `[loom] --task-file: first request billed ${
              record.firstRequestTokens ?? "no reported"
            } input tokens`,
          );
        }
        // Interactive already printed every handoff as it happened; only the TASK
        // contract says "the final text goes to stdout".
        console.log(result.finalText);
        if (result.timedOut) console.error("[loom] --task-ttl exceeded");
        if (result.refusal) console.error("[loom] outcome: refused — " + result.refusal.message);
        return result.exitCode;
      }
      // The UI owns the screen until it exits (Ctrl-D, or a session switch); ending the
      // conversation is ours, so the last turn is flushed and MCP servers are torn down.
      const outcome = await ui!.chat(session);
      // Still said on stderr, but no longer for Ctrl-D at the keyboard: the UI declines that while a
      // turn is in flight and says so IN the conversation, where you are looking (`tui.tsx`). What
      // reaches here is the exit that cannot be declined — stdin closing on a pipe, or a session
      // switch — where the UI is genuinely gone by this line and `end()` still has to wait for the
      // turn rather than throw its work away. The stall that made it minutes long is bounded
      // (`quitGraceMs()` in `session.ts`, 5s by default), and Ctrl-C still abandons the turn outright.
      // `end()` waits for the root to settle, so it must not be called on a turn the user
      // ABANDONED (a second Ctrl-D): a root parked on a wedged sub-agent never settles, and waiting
      // is the hang they just pressed a key to escape. `close()` in the `finally` stops the tree.
      if (outcome.abandoned) {
        console.error("[loom] quit with a turn still in flight — it was not waited for");
        result = session.rollout.result();
      } else {
        if (session.busy) {
          console.error("[loom] finishing the turn in flight — Ctrl-C to abandon it");
        }
        result = await session.end();
      }
      if (result.timedOut) console.error("[loom] --task-ttl exceeded");
      if (!outcome.switchTo) {
        endedFile = sessionFile;
        exitCode = result.exitCode;
        break;
      }
      sessionFile = outcome.switchTo;
      // `/clear` — archived HERE, after the session settled, because `close()` in the `finally` below
      // is the last writer and would otherwise append the turns being cleared to a file already moved.
      // The conversation keeps its name and folder: what is cleared is the CONTEXT, and
      // `cleared-<stamp>.jsonl` beside it keeps the record, the way compaction archives the head it
      // replaces.
      // A new conversation starts with a clean screen rather than the previous one's log.
      ui!.resetStore();
    } finally {
      unflush();
      await session.close(result);
    }
  }

  // THE MIRROR OF THE RESUME NOTICE: which session this run was IN, and the command that comes back to it.
  // Interactive only, on stderr with the other [loom] lines, because a scripted or task run's output is a
  // result and annotating it would be a lie about the contract.
  //
  // Nothing here means nothing was created: a conversation the run never wrote a byte to is not a session,
  // and the file is the proof -- `--version`, a usage error and a run that died before its first turn all
  // leave none. `sessionId` gives the folder's name (the id `--resume` takes) or the path, for a
  // conversation a wrapper pinned somewhere else.
  if (endedFile) {
    let written = true;
    try {
      Deno.statSync(endedFile);
    } catch {
      written = false;
    }
    if (written) {
      console.error(endingNotice(sessionName(endedFile), sessionId(endedFile)));
    }
  }
  return exitCode;
}

// `resolveProd` lives in `flags.ts` with the rest of the flag mapping — the environment/default rule is
// part of the mapping, not part of this door. Re-exported here because this is the module a reader (and
// `tests/rollout_surface_test.ts`) reaches for it at.
export { resolveProd } from "./flags.ts";

/**
 * THE EXIT CODE OF A THROW: 2 only for a `UsageError`, 1 for everything else.
 *
 * The contract (`loom-hq/docs/runner.md` §Exit code) is 2 = the command was wrong, 1 = the run failed. This catch
 * used to answer 2 for ANY throw, so a harness fault in `session.run()` or `session.close()` — a bridge that
 * died, a trace that could not be written — told the caller "you typed it wrong", the one misreading a
 * caller cannot recover from by looking at stderr. Usage is now a CLASS (`flags.ts` `UsageError`) thrown
 * where the command is judged, so nothing downstream can come to exit 2 by accident.
 *
 * A usage error is a MESSAGE, not a stack trace: the one line that matters ("unknown option
 * --no-allow-run") must not be buried in frames pointing into this file. A fault is the opposite — the
 * stack is the only evidence of where the harness broke, so it is printed whole.
 */
if (import.meta.main) {
  try {
    Deno.exit(await main());
  } catch (e) {
    if (e instanceof UsageError) {
      console.error(`[loom] ${e.message}`);
      Deno.exit(2);
    }
    // THE INSTALL CANNOT RUN A REPL (`deno_cli.ts`): one line, the reason named, exit 1 - and no
    // stack, because the message IS the whole finding and a frame list buries it. Two throws land
    // here: the harness when a child died before it became a repl (`childNeverCameUp` quoted its own
    // stderr), and a COMPILED CHILD that could not narrow the grant its binary carries
    // (`repl/child_host.ts` `narrowSpawnGrant`) - the same message in both, because both are the
    // installation refusing to run this repl rather than an answer to the exec.
    if (e instanceof ReplUnavailableError) {
      console.error(e.message);
      Deno.exit(1);
    }
    console.error(
      `[loom] harness fault: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`,
    );
    Deno.exit(1);
  }
}
