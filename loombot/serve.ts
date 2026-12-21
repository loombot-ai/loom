// `loombot` — the loom daemon: many agents, many people, over HTTP.
//
// **Why a second binary rather than more flags on `loom`** (Xiaohu, 2026-09-17). The boundary is scope:
//
//     loom     one agent, one conversation, your terminal
//     loombot    many agents, served over HTTP
//
// Drawing it once decides a class of argument in advance — multi-tenancy, auth, listing and idle
// collection all belong here and never muddy `loom` — and it keeps `loom` a small single-agent tool
// instead of one growing server flags. Everything below the entry point is SHARED: `Session`, the
// renderer (`web.ts` `PAGE`), the projection. Two binaries, one library.
//
// `loom --serve` is GONE: this binary is the only HTTP door, and the tests drive `serveRegistry` directly
// rather than through a second entry point (`registry.ts` records the same thing).
//
// **LOOMBOT HAS ITS OWN COMMAND LINE, AND IT IS SHORT**. The separator and the second
// half are GONE: `loombot` does not start `loom`, and the two are LAUNCHERS with different jobs. What is
// left here is what a command line is the only place for - the port it binds, the names it answers to,
// and the GRANTS AND CAPABILITIES every agent it starts runs with. Everything else has a home that is not
// argv: the model and the provider are configured in the panel and read from `~/.loom/config.json`, the
// context window belongs to the model ENTRY, the scope is the directory loombot was started in, and the key
// is a file. `parseLoombotArgv` refuses each of those by saying WHERE THAT THING WENT rather than "unknown
// option", and `USAGE` is one line per flag with no argument in it: a flag's why lives in its refusal and
// in the docs (loom-hq/docs/runner.md for the loombot sections, loom-hq/docs/remote-access.md for the tunnels).
//
// **WHERE THE PIECES ARE** (split 2026-09-25, a pure move: same exports, same bytes on the wire). This file
// is loombot as a PROCESS — argv in, a listening server out: the usage text, the two-half parse, what every
// agent is opened with, and `main`, which locks a scope to a port and brings the server up.
//   `routes.ts`       `serveRegistry`: every route, the socket push loop, the app relay
//   `web_page_html.ts` the page at `/`, at `/session/<id>` and at the edge: ONE document, no session on `/`
//   `app_channel.ts`  who is on an app channel, and `PANEL_LEFT`: loombot's words for why they went
// THE ARGV PARSE STAYS HERE, and not because it fits: `tests/loombot_loom_args_test.ts` reads THIS FILE's
// source and asserts that no loom flag is spelled in it. Move the parser and that assertion still passes
// while guarding a file with no parser in it, so the split stops where the test's evidence stops.
import { type HomeArg, homeDir } from "../loom/home.ts";
import { parseArgs } from "@std/cli/parse-args";
import { join } from "@std/path";
import { sweepStaleRunDirsAtStart } from "../loom/tmpdir.ts";
import { replChild } from "../loom/repl/repl.ts";
import { Registry } from "./registry.ts";
import { newToken, startupUrl, VIA_RELAY_HEADER } from "./auth.ts";
import { pairBanner, pairBootLine, PairCode, printPairLine } from "./pair_code.ts";
import { DEFAULT_PORT } from "./ports.ts";
import { type Device, DeviceRepo, devicesPath, isLive } from "./devices.ts";
import { NonceTable, SessionTable } from "./sessions.ts";
// LOOM'S OWN FLAG MAPPING, still shared - and no longer the whole of anybody's argv. loombot builds an
// object of the shape `parseFlags` returns out of the flags IT declares, and hands it to loom's own
// `checkFlagValues` and `agentOptions`: the mapping from a flag to a session knob, and the refusal a bad
// VALUE earns, exist once. What is gone is the other half of the old arrangement - loombot no longer parses
// or forwards loom's argv, so a flag added to `loom` does NOT reach a loombot agent, and `USAGE` says why
// that is the point rather than a cost.
import { type AgentFlags, agentOptions, checkFlagValues, type LoomArgs } from "../loom/flags.ts";
// The machine's provider config: the model a session runs on (there is no flag for it any more), the
// ENTRY the window and the turn cap come from (`agentSessionOptions`), and the key NAMES that must not
// reach an agent (see `sessionProvider` and `main`).
import {
  configPath,
  loadConfig,
  type LoomConfig,
  missingKeyEntry,
  noKeySentence,
  resolveProvider,
  resolveSpec,
  type SpecChoice,
} from "../loom/providers/config.ts";
import { UsageError } from "../loom/usage_error.ts";
import { flushOnSignal } from "../loom/flush_on_signal.ts";
import type { SessionOptions } from "../loom/session.ts";
import {
  announceShutdown,
  fileSink,
  ShutdownOut,
  ShutdownReport,
  streamSink,
} from "../loom/shutdown.ts";
// `RelayBox` is the ONE mutable thing handed to the routes: the panel's Sign in and Sign out press on it
// (`routes.ts`), and this file is what owns the link behind it.
import { type RelayBox, serveRegistry } from "./routes.ts";
import { relayConfigOf, type RelayHandle, startRelay } from "./relay.ts";
import { relayPathOf } from "../loom/providers/config.ts";
// THE LINK'S OWN FILE (2026-11-18): every line the dial-out says, kept in "<scope>/.loom/loombot/relay.log"
// beside "shutdown.log", because stderr is a terminal that scrolls and his machine's night left NOTHING to
// read. Events only, 1 MB x 2 files, and stderr is unchanged - "relay/log_file.ts" is the whole of it.
import { RelayLog, relaySink } from "../relay/log_file.ts";
import {
  accountOrigin,
  readAccount,
  readLease,
  renewLeaseOnFile,
  serverIdHere,
} from "./account.ts";
import { VERSION } from "../loom/version.ts";

// The surface is unchanged: every name serve.ts exported before the split it still exports.
export { serveRegistry };

const USAGE = `usage: loombot [--port N] [--public-host NAME]... [--add-dir DIR]...
             [--max-processes N] [--max-inline-imgs N] [--max-tokens N]
             [--no-repl-sh] [--version] [--help]

A loombot serves loom conversations over HTTP in the directory it is started in:
every session works there and its conversation is a file inside it. Start it
where the work is, in the foreground or from a service manager.

Put TLS IN FRONT of it (a tunnel or a reverse proxy) and never expose this
port to the network: whoever gets past this login drives an agent with
access to your system.

  --port N             listen on 127.0.0.1:N (default ${DEFAULT_PORT}); one server per port
  --public-host NAME   a name this loombot answers to besides loopback; repeatable
  --add-dir DIR        READ AND WRITE for every agent, in every session; repeatable
  --max-processes N    live subprocesses an agent tree may have (default 24)
  --max-inline-imgs N  images pasted into one turn, at most this many (default 4)
  --max-tokens N       one assistant turn's cap, in tokens
  --no-repl-sh         take the shell away from every agent (default: allowed)
  --version            print the version and exit 0
  --help               this text

loom-hq/docs/runner.md (the loombot sections) and loom-hq/docs/remote-access.md (the tunnels).`;

/**
 * WHAT LOOMBOT TAKES, in one line, for every refusal below to end with. `USAGE` is the same list - one line
 * per flag, NO reasoning (2026-10-05): a flag's why lives in its own refusal below, which says where the
 * thing it named went, and in loom-hq/docs/runner.md and loom-hq/docs/remote-access.md. A test asserts `--help` names each
 * of these, so the two cannot drift apart without a test going red.
 *
 * ONE SENTENCE IS THE EXCEPTION, AND IT IS ABOUT THE WIRE (2026-10-10, card 28e8): the paragraph above
 * says TLS goes IN FRONT of loombot and the port is never exposed. Every OTHER why can wait for a refusal
 * that names where the thing went; this one cannot, because the mistake is not a flag spelled wrongly but
 * a loombot reachable from a public interface - the shape a phone reported as
 * `Not Secure - 73.169.158.72:7777`, and the shape `--host`'s removal exists to make unrepresentable
 * (loom-hq/docs/remote-access.md section 3.1).
 *
 * THE WARNING IS XIAOHU'S SENTENCE, WORD FOR WORD (2026-10-10: "whoever gets past this login drives an
 * agent with access to your system"). It names no flag and no mechanism, on purpose: two earlier drafts
 * tried to explain the grant, and both sent a reader looking for something that does not exist -
 * `--allow-all` is DENO's flag, baked into the released launchers at build time (`tools/package.ts`), and
 * loombot refuses the word. What it must not do instead is OVERCLAIM. Deno's grant lifts the runtime's
 * sandbox - network, files, subprocesses, the environment - and that is ONE LAYER of this stack. Above it
 * loom still bounds every agent: the tool surface it acts through (`read`/`search`/`edit`/`sh`/`workers`),
 * `--add-dir`, the harness's own refusals (`allowSh`, `allowGlobalUpdate`), and whatever the model decides
 * to do. So "the agent can do anything", "unrestricted" and "no sandbox" are claims this help must not
 * make - the last is jargon for one layer of the stack - and "access to your system" is the one that is
 * true. `tests/loombot_loom_args_test.ts` asserts that the sentence is there, that it says what is at stake,
 * and that it claims no more than that, so it cannot drift quietly in either direction.
 */
const LOOMBOT_TAKES =
  "--port, --public-host, --add-dir, --max-processes, --max-inline-imgs, --max-tokens, --no-repl-sh" +
  " (plus --help and --version)";

/**
 * THE FOUR PLACES A SETTING LIVES INSTEAD OF A COMMAND LINE, as the paragraph an unknown flag gets.
 *
 * EVERY REFUSAL ANSWERS "WHERE DID IT GO", and the answer is one of these four or the `loom` launcher, so
 * nobody is left holding a name that has no home.
 */
const WHERE_THINGS_LIVE =
  "  Everything else has a home that is not a command line: the model and the provider are configured in" +
  "\n  the panel at this loombot's own page (saved in ~/.loom/config.json), the context window is in the" +
  "\n  model ENTRY beside them, and the scope IS the directory you started loombot in." +
  "\n  A flag that belongs to a terminal agent goes to 'loom', which is a different launcher.";

/**
 * THE FLAGS THAT ARE NOT LOOMBOT'S, each with the sentence that says where the thing it named WENT.
 *
 * REFUSED RATHER THAN ANSWERED WITH "unknown option". Every name here was either a
 * loombot flag or reached loombot through the separator, so whoever types one has a working habit behind it --
 * and "unknown option --provider" is true, useless, and one step away from the fix, which is a PLACE TO GO
 * rather than a flag to spell differently. Checked against the RAW words before anything parses them,
 * because not one of these is declared in this file any more.
 *
 * A name this table does not hold gets `notALoombotFlag` below, which names what was typed and carries the
 * same four destinations. Nothing is refused without saying where the thing went.
 */
const ELSEWHERE: Record<string, string> = {
  scope:
    "loombot: --scope is not a loombot flag — the scope IS the directory you started loombot in." +
    "\n    cd ~/work && loombot" +
    "\n  A service manager writes the same thing as WorkingDirectory=/home/you/work in the unit.",
  provider:
    "loombot: --provider is not a loombot flag — it and the model are configured in the panel." +
    "\n  Open this loombot's page at /settings and press 'add model': it goes in ~/.loom/config.json," +
    "\n  and the NEXT session picks it up with no restart.",
  model:
    "loombot: --model is not a loombot flag — the model is chosen in the panel, with the provider" +
    '\n  it goes to. Both land in ~/.loom/config.json as an ENTRY, and the file\'s "default" names' +
    "\n  the entry a new session runs on. 'loom providers' prints the same entries.",
  "max-context":
    "loombot: --max-context is not a loombot flag — the context window belongs to the MODEL ENTRY." +
    '\n  It sits beside the model in ~/.loom/config.json ("maxContext"): 200k is Claude\'s and 32k is' +
    "\n  a local vLLM's, and the next session uses it with no restart.",
  host: "loombot: --host is not a loombot flag — loombot listens on 127.0.0.1 and only there." +
    "\n  To reach it from another machine, put a door in front that terminates TLS and forwards to" +
    "\n  127.0.0.1:  tailscale serve https / http://127.0.0.1:" + DEFAULT_PORT +
    "\n              cloudflared tunnel --url http://127.0.0.1:" + DEFAULT_PORT +
    "\n              caddy, nginx." +
    "\n  See loom-hq/docs/remote-access.md.",
  resume:
    "loombot: --resume is not a loombot flag — loombot names every session's conversation after the session." +
    "\n  A session is started from the page or opened from the list, and its history is" +
    "\n  <workdir>/.loom/sessions/<id>/conversation.jsonl; 'loom --resume <id>' in that directory opens" +
    "\n  the same one.",
  "task-file":
    "loombot: --task-file is not a loombot flag — a loombot agent is a conversation you talk to in the" +
    "\n  browser, not a one-shot run with a task. Start a session and type the request there.",
};

/**
 * A NAME LOOMBOT DOES NOT HAVE: what it DOES take, and where the rest lives.
 *
 * A FUNCTION rather than a line inside the parser, because the separator's refusal ends with the same
 * paragraph and the two must not come to say different things about where a setting goes.
 */
function notALoombotFlag(typed: string): string {
  return "loombot: " + typed + " is not a loombot flag. loombot takes: " + LOOMBOT_TAKES + "." +
    "\n" + WHERE_THINGS_LIVE +
    "\n  Run 'loombot --help' for the list.";
}

/**
 * THE SEPARATOR IS GONE: `loombot` and `loom` are TWO LAUNCHERS.
 *
 * The old shape was `loombot <loombot-args> -- <loom-args>`, and the reason it existed was real at the time:
 * loombot did not want a copy of loom's flag list, so everything after `--` was LOOM's, parsed by loom and
 * applied to every agent loombot started. What ended it is the other half of that same argument. The flags
 * loombot actually needed were not "loom's" at all - they were loombot's own grants and capabilities - and
 * the ones that WERE settings (the provider, the window) found a better home than any command line: the
 * model entry, which the page writes and both doors read. A separator that forwards the rest of a flag
 * list a loombot cannot use is one more way for a start to be wrong in a way the process cannot see.
 */
const SEPARATOR_GONE =
  "loombot: -- is not a separator here — loombot and loom are TWO LAUNCHERS, and loombot does not" +
  " start loom." +
  "\n  loombot takes: " + LOOMBOT_TAKES + "." +
  "\n" + WHERE_THINGS_LIVE +
  "\n  For a terminal agent, start 'loom' yourself, in the directory you want it to work in.";

/** What loombot's own argv decides, and nothing else: loom's flags are not read here at all. */
interface LoombotArgs {
  port: number;
  /** Not a flag any more: 127.0.0.1, and `--host` is refused (see `parseLoombotArgv`). */
  host: string;
  /** Names beyond loopback this loombot answers to (`--public-host`): a tunnel's hostname. */
  publicHosts: string[];
  /**
   * THE GRANTS AND CAPABILITIES, MAPPED BY LOOM'S OWN MAPPING (`loom/flags.ts` `agentOptions`).
   *
   * loombot builds an object of the same shape loom's parser returns and hands it to the same two functions
   * `loom` hands its own to, so `--add-dir` cannot mean one thing typed at `loom` and another typed at
   * `loombot` -- and a bad VALUE (a budget that is not a number) is refused in one wording.
   */
  agent: AgentFlags;
}

/** Parsed, or the one thing to print: the usage text, or the message that says what was wrong. */
type LoombotParse =
  | { kind: "ok"; args: LoombotArgs }
  | { kind: "help" }
  | { kind: "error"; message: string };

/** `--name`, `--name=value` or a lone word: the flag's name as it was TYPED, for a refusal to quote. */
function flagName(word: string): string | undefined {
  if (!word.startsWith("--")) return undefined;
  const body = word.slice(2);
  const eq = body.indexOf("=");
  return eq === -1 ? body : body.slice(0, eq);
}

/**
 * `loombot [options]`: argv in, everything loombot starts with out.
 *
 * A FUNCTION rather than the first eighty lines of `main`, and it prints nothing and exits nothing: the
 * refusals are the interesting part of this file, and a parser that calls `Deno.exit` can only be tested
 * by spawning a process. `main` owns the printing and the exit code.
 *
 * THREE STEPS, and the order is the teaching. The SEPARATOR first, because it changes the shape of a
 * command line and a person who typed it learns the most from that one answer. Then every flag that is not
 * loombot's, BY NAME, checked against the RAW words -- so the refusal quotes the flag exactly as it was typed
 * and catches a spelling this file never declared. Only then are loombot's own flags parsed. Nothing reaches
 * `parseArgs` before those two passes, which is what keeps "unknown option" from ever being the answer.
 *
 * AND THE DIRECTORY A RELATIVE PATH RESOLVES AGAINST IS AN ARGUMENT (`cwd`), not a `Deno.cwd()` read
 * inside. `Deno.cwd()` is a PROCESS global and `deno test --parallel` runs every file in ONE process,
 * so a test could only pin what `--add-dir pkg` means by moving a global its neighbours also read.
 * Production passes nothing.
 */
export function parseLoombotArgv(argv: string[], cwd: string = Deno.cwd()): LoombotParse {
  if (argv.includes("--")) return { kind: "error", message: SEPARATOR_GONE };
  for (const word of argv) {
    const refused = ELSEWHERE[flagName(word) ?? ""];
    if (refused !== undefined) return { kind: "error", message: refused };
  }

  // RECORDED rather than exited on, for the reason above. `loom`'s posture otherwise: a flag nobody
  // declared is a typo, and silently ignoring one means a server that does not do what was asked and never
  // says so.
  let unknown: string | undefined;
  let positional: string | undefined;
  const args = parseArgs(argv, {
    string: ["port", "max-processes", "max-inline-imgs", "max-tokens"],
    // REPEATABLE, twice for the same reason: a machine may be reachable by more than one name, and a
    // grant may name more than one directory. See `--public-host` and `--add-dir` in USAGE.
    collect: ["public-host", "add-dir"],
    boolean: ["help", "repl-sh"],
    negatable: ["repl-sh"],
    /**
     * **THE DEFAULT IS NOT DECORATION.** `parseArgs` gives a declared boolean `false` when its flag is
     * absent (measured, @std/cli 1.0.32), so without this line every agent loombot starts would have NO
     * SHELL -- a capability denied by omission, which is the one direction a default must never fall.
     * `loom/flags.ts` carries the same line for the same reason and records the same measurement.
     */
    default: { "repl-sh": true },
    unknown: (a) => {
      if (a.startsWith("-")) {
        unknown ??= a;
        return false;
      }
      positional ??= a;
      return true;
    },
  });
  if (unknown !== undefined) return { kind: "error", message: notALoombotFlag(unknown) };
  if (positional !== undefined) {
    // A TASK, in loom's vocabulary -- and loombot has none to give: its agent is a conversation you start
    // and talk to. Refused rather than dropped, like every flag above.
    return {
      kind: "error",
      message: "loombot: " + JSON.stringify(positional) +
        " is not a loombot argument, and loombot takes no task." +
        "\n  A loombot agent is a conversation you start and talk to: start loombot, start a session, and" +
        "\n  type it there.",
    };
  }
  if (args.help) return { kind: "help" };

  const port = Number(args.port ?? DEFAULT_PORT);
  // AN INTEGER, not merely finite: `--port 1.5` passed `isFinite` and then made `Deno.serve` throw a
  // TypeError that `main` does not catch (it catches AddrInUse), so a typo exited with a stack trace.
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    return {
      kind: "error",
      message: `loombot: --port wants a port, got ${JSON.stringify(args.port)}`,
    };
  }

  // THE GRANTS AND CAPABILITIES, IN LOOM'S OWN WORDS. `loomArgs` is an object of the shape loom's parser
  // returns, built from the flags above and handed straight to loom's own two functions -- so the mapping
  // from a flag to a session knob (`addDirs`, `maxProcesses`, `allowSh`, ...) and the refusal a bad VALUE
  // earns exist ONCE. A hand-mapping here would be the third copy of something this repo has already paid
  // for twice.
  const str = (v: unknown): string | undefined => v === undefined ? undefined : String(v);
  const loomArgs: LoomArgs = {
    _: [],
    help: false,
    "add-dir": (args["add-dir"] ?? []).map((d) => String(d)),
    "max-processes": str(args["max-processes"]),
    "max-inline-imgs": str(args["max-inline-imgs"]),
    "max-tokens": str(args["max-tokens"]),
    "repl-sh": args["repl-sh"] !== false,
  };
  // The value refusals loom itself owes, from loom's own file, with loombot's name on them: a budget or a
  // cap loom calls impossible cannot be one loombot accepts.
  const badValue = checkFlagValues(loomArgs, "loombot");
  if (badValue) return { kind: "error", message: badValue };
  const agent = agentOptions(loomArgs, undefined, cwd);
  // **--add-dir IS RESOLVED AT LOOMBOT'S PARSE TIME, against the cwd this parse was handed**
  // (`Deno.cwd()` in production) -- by `agentOptions`, the same
  // mapping `loom` uses, for the reason it gives (`loom/flags.ts`): a relative path would be read against
  // the harness's cwd and granted against the repl's, and those differ. Through loombot the gap is wider
  // still, because loombot's cwd is wherever it was started while every session has a directory of its own --
  // so `--add-dir ../pkg` can only mean one thing if it means it once, here.
  const asAsked = loomArgs["add-dir"];
  for (const [i, dir] of (agent.addDirs ?? []).entries()) {
    // AND IT MUST EXIST. A typo'd capability grant that silently grants nothing is the worst of the three
    // outcomes: the agent is told in its prompt that it may read and write a path it cannot open, and
    // whoever granted it believes it worked. `statSync` because this is startup, once, before a port is
    // bound -- and a FILE is refused too, since what this grants is a package.
    let ok = false;
    try {
      ok = Deno.statSync(dir).isDirectory;
    } catch {
      ok = false;
    }
    if (!ok) {
      return {
        kind: "error",
        message: `loombot: --add-dir ${asAsked[i]} is not a directory` +
          (asAsked[i] === dir ? "" : ` (resolved to ${dir} against ${cwd})`) +
          ".\n  It would grant READ AND WRITE to every agent in every session, so a path that is not there" +
          "\n  is refused rather than granted to nothing.",
      };
    }
  }

  return {
    kind: "ok",
    args: {
      port,
      // NOT A FLAG ANY MORE: `--host` is refused above, so this is the only value it can be.
      host: "127.0.0.1",
      // `collect` arrives as an ARRAY; `String`ed and emptied here so the rest of the server has one type
      // and no blank names to reason about.
      publicHosts: (args["public-host"] ?? []).map((n) => String(n)).filter((n) => n !== ""),
      agent,
    },
  };
}

/**
 * The session options EVERY session's agent gets: the grants and capabilities loombot was started with, plus
 * what loombot owns.
 *
 * The granted half is spread FIRST and loombot's own decisions written after it, so nothing that was granted
 * can reach the workdir or the conversation file -- the same ordering rule `Registry.open` applies one
 * level down, and for the same reason.
 *
 * **THE WINDOW AND THE TURN CAP COME FROM THE MODEL'S ENTRY**, passed in with the spec. Both numbers are
 * properties of a model -- 200k is Claude's, 32k is a local vLLM's, and a machine that runs three models
 * has three answers -- so neither has any business on a daemon's command line: `--max-context` is refused
 * (`ELSEWHERE`) and the entry is where the window lives. `agent.maxContext` is therefore the DEFAULT and
 * the entry BEATS it; the turn cap keeps the flag first (`--max-tokens`, which IS loombot's), because a flag
 * is this run's decision and the entry is the standing one.
 *
 * **This is why every agent here is true of SUB-AGENTS too.** These options become one `Rollout`, and
 * `Rollout.#common` (`loom/worker/rollout.ts`) builds every worker it makes out of them -- `readAlso`,
 * `writeAlso`, `addDirs`, `caps`, `maxContext` and `maxTokens` alike -- so a child is granted what the root
 * was rather than something narrower. Read rather than assumed: a grant that stopped at the root would
 * surprise the first person whose sub-agent needed it.
 */
export function agentSessionOptions(
  agent: AgentFlags,
  provider: string,
  /** The entry the spec resolved through: it carries the window and the turn cap (`config.ts`). */
  entry?: { maxContext?: number; maxTokens?: number },
): SessionOptions {
  return {
    ...agent,
    // **A REQUIRED ARGUMENT, AND NOT READ OFF THE GRANTED FLAGS.** The spec comes from the config file,
    // resolved at the moment a session is created (`sessionProvider`); a caller that forgot to pass it
    // would be a caller quietly running every session on something nobody chose.
    provider,
    maxContext: entry?.maxContext ?? agent.maxContext,
    maxTokens: agent.maxTokens ?? entry?.maxTokens,
    // NO `workdir` and no `sessionFile`, deliberately: the registry overrides both from the session's own
    // directory, so the
    // directory an agent may write and the file it appends to cannot disagree with the row that was clicked.
    // The old code spelled the session path at this call site and `list()` spelled another, which is exactly
    // how a CLI-made conversation came to be opened at a path that did not exist and greeted as new.
    workdir: "",
    task: "",
    mode: "interactive",
  };
}

/**
 * LOOMBOT'S OWN WORDS FOR "NOTHING CHOSE A PROVIDER".
 *
 * The shared message (`config.ts` `noProviderMessage`) opens with `--provider is required`, and
 * `noModelMessage` says "pass --model MODEL_ID": both are true for `loom` and FALSE here, because loombot's
 * command line has no such flags any more - it refuses them BY NAME (`parseLoombotArgv`). A FIRST-RUN loombot is
 * exactly where a person reads this message for the first time, so it is the worst possible place to send
 * them to a flag whose answer is "gone".
 *
 * WHAT IT SAYS INSTEAD IS WHAT IS TRUE, and it is the same fix the page's own empty state names
 * (`provider_api.ts` `NO_MODEL_YET`): the PAGE is the way in, the FILE is where the answer lands, and a save
 * takes effect for the next session with no restart. Two surfaces describing different fixes for one state
 * is the failure this message exists to prevent.
 *
 * It reaches BOTH ways a file can leave a session nothing to run on: no `default` at all (`why.name`
 * absent), and a `default` whose ENTRY names no model (`why.name` is the entry).
 */
function noModelAtLoombot(why: { path?: string; name?: string }): string {
  const file = why.path ?? "~/.loom/config.json";
  const none = why.name === undefined
    ? file + ' has no "default", so there is nothing for a new session to run on'
    : '"' + why.name +
      '" is the entry this machine runs, and it names no model, so there is nothing to put on the wire';
  return [
    "  " + none + ".",
    "  Set it on the page: open /settings, press 'add model' and pick a protocol and a model - paste a key",
    "  or name the variable it lives in, then Save. It is written to " + file +
    ", and a new session",
    "  uses it straight away, with no restart.",
    "  There is no flag for this: loombot's command line configures nothing about the model, and the file",
    "  above is the one both doors read ('loom providers' reports what it holds).",
  ].join("\n");
}
/**
 * THE MODEL A NEW SESSION RUNS ON, RESOLVED WHEN THE SESSION IS CREATED RATHER THAN ONCE AT BOOT.
 *
 * **THE REASON, IN THE WORDS OF THE PERSON THIS IS FOR**: a first-run user has just started this daemon,
 * and asked whether they want a model they will open the page, pick one, save - and then be told to
 * restart the process they started a minute ago. Nobody accepts that, and the alternative costs nothing:
 * `registry.ts` asks for a session's options at the moment it builds the agent (`Registry.open` ->
 * `start`), so resolving HERE - inside the answer to that question - is what makes a save in the page take
 * effect for the NEXT session with no restart. A session that is already running keeps what it started
 * with, which is the honest half of the same rule: a conversation cannot be moved onto a different model
 * halfway through.
 *
 * THE PRECEDENCE, which is the spec's DECIDED order and lives in one place (`config.ts` `resolveSpec`):
 *
 *     the file's `default`  >  nothing at all
 *
 * **THERE IS NO FLAG ANY MORE**: `--provider` is refused by name (`ELSEWHERE`), and
 * the panel WRITES the file this reads, so "which model is this machine on" has one answer a person can go
 * and look at - and a save in the page is that same answer changing under a running daemon.
 *
 * IT ANSWERS WITH THE WHOLE CHOICE rather than the spec string, because the ENTRY rides with it: the window
 * and the turn cap are properties of the model (`agentSessionOptions`), and reading the file twice for one
 * answer is how the two halves of one decision come to disagree.
 *
 * The third case -- nothing at all -- is NOT an error here. It is a loombot with no model yet: the page, the
 * panel and this server all work, and what fails is a SESSION, with a message that says how to fix it - the
 * same rule as the empty state being visible rather than being a startup refusal.
 *
 * A FILE THAT CANNOT BE READ throws too, with the file and the field in it: the one thing it must not do is
 * resolve to something ELSE, because a session running on a provider nobody chose is worse than a session
 * that refuses to start and says why.
 */
export function sessionProvider(opts: { home?: HomeArg; model?: string } = {}): SpecChoice {
  const path = configPath(opts.home);
  let config: LoomConfig;
  try {
    config = loadConfig({ home: opts.home });
  } catch (e) {
    throw new UsageError(
      "loombot: no session can start - the provider config cannot be read.\n  " +
        (e instanceof Error ? e.message : String(e)),
    );
  }
  // **THE WORDS ARE LOOMBOT'S OWN** (`noModelAtLoombot`): the shared message teaches `--provider`, which this
  // door refuses by name, and this is the first thing a person with nothing configured reads.
  // A CHOICE MADE FOR THIS CONVERSATION WINS, and goes through the one function both doors resolve a
  // provider with (`resolveProvider`: the flag, else the file default). The DOORS differ in which spellings
  // reach it - the flag takes an entry name, the file default takes a spec - so a stored choice is written
  // in the flag spelling (`registry.setModel`).
  const chosen = opts.model ? resolveProvider({ config, path, flag: opts.model }) : undefined;
  const choice = chosen?.ok ? chosen : resolveSpec({ config, path, noModel: noModelAtLoombot });
  // A STORED CHOICE THAT NO LONGER RESOLVES DOES NOT REFUSE THE START: the conversation opens on the default
  // rather than becoming unopenable because a model was renamed or a tap was removed out from under it. The
  // refusal belongs where the choice is MADE, not where it is obeyed - `specResolves` below is what the page
  // asks before it writes one, so a person is told at the moment they pick, while a stale file on disk is a
  // session that still opens.
  if (!choice.ok) {
    throw new UsageError(
      "loombot: no session can start - no model is configured.\n" + choice.message,
    );
  }
  return choice.choice;
}

/**
 * THE REGISTRY'S `sessionOptions`, WITH THE MODEL RESOLVED ONCE PER SESSION AND REMEMBERED.
 *
 * A FACTORY rather than a function, because the memory is per DAEMON and has to live somewhere: this is the
 * closure `main` hands to the registry, and a test can hand the same one to a registry of its own, which is
 * how "a save in the page reaches the NEXT session and does not move a running one" is measured without
 * spawning a process.
 *
 * **THE MEMORY IS NOT AN OPTIMISATION.** `registry.ts` asks this question more than once for one session -
 * the open, and the GREETING an empty conversation draws before its first turn (`items`) - and answering the
 * second one by re-reading the file would let a save in the page relabel a session that is already running
 * on something else. It also means a config file that goes bad WHILE a session runs cannot break that
 * session's push loop. What is held is the whole CHOICE (spec and ENTRY), so the window and the turn cap
 * belong to the same moment as the model they came with.
 *
 * KEYED BY SESSION ID, which is never reused (`registry.ts` retires an id rather than reissuing one), so a
 * deleted session leaves no stale answer behind for a later one; the map grows by one small record per
 * session this daemon ever starts, which is the same order as the session list itself.
 */
/**
 * THE REGISTRY'S `sessionOptions`, plus the one hook it needs back: `forget` is called when a session's
 * agent is torn down, so that the next start of the same id resolves the model again instead of remembering
 * the one that run was on (`sessionOptionsFor` says why).
 */
type SessionOptionsFor =
  & ((sess: { id: string; path: string; model?: string }) => SessionOptions)
  & { forget?: (id: string) => void };

export function sessionOptionsFor(
  agent: AgentFlags,
  opts: { home?: HomeArg } = {},
): SessionOptionsFor {
  const choiceOf = new Map<string, SpecChoice>();
  const options: SessionOptionsFor = (sess) => {
    let choice = choiceOf.get(sess.id);
    if (choice === undefined) {
      // **THE CHOICE RIDES WITH THE SESSION** (2026-10-11): `sess.model` is the spec this conversation
      // stored beside its own transcript (`registry.ts`), and `sessionProvider` is the ONE place that
      // decides between it and the file's default - so passing it here is the whole of "a session's own
      // model takes effect at its NEXT start", and omitting it is a button that writes a file nothing
      // reads.
      choice = sessionProvider({ home: opts.home, model: sess.model });
      choiceOf.set(sess.id, choice);
    }
    return agentSessionOptions(agent, choice.spec, choice.entry);
  };
  // A SESSION THAT HAS STOPPED FORGETS ITS MODEL (Xiaohu, 2026-10-03: "不动已有 session，重启 session 或新
  // session 受影响"). The memory above answers the SAME RUN's later questions - the greeting an empty
  // conversation draws - and it must not outlive the agent it was resolved for: without this, changing the
  // model in the page and then RESTARTING that session would leave it on the old one, which is the one case
  // the settings surface promises does not happen. `registry.ts` calls this from `teardown`, after the agent
  // is gone, so the next start of the same id resolves afresh - while a session still RUNNING is untouched,
  // because nothing forgets while it runs.
  options.forget = (id: string) => void choiceOf.delete(id);
  return options;
}

export async function main(argv: string[]): Promise<number> {
  // Before the parse and before the token check, like loom's: a release artifact must be able to say
  // what it is without a HOME, a scope or a token.
  if (argv.includes("--version")) {
    console.log(VERSION);
    return 0;
  }
  const parsed = parseLoombotArgv(argv);
  if (parsed.kind === "help") {
    console.log(USAGE);
    return 0;
  }
  if (parsed.kind === "error") {
    console.error(parsed.message);
    return 2;
  }
  // NO HOME, NO START. loombot is a per-user server, and home is part of what it grants: a typed `~` in the
  // picker and the registry, and the personal library every agent is told it may read. Each of those used
  // to guess (`"."`, `"/"`) — so a loombot started from a launchd plist or a stripped environment decided
  // what agents may read and write from a directory nobody named. Refused after the usage checks, so a
  // typo is still reported as a typo, and before anything is spawned or bound.
  // WHICH ACCOUNT THIS MACHINE TALKS TO, READ ONCE PER SERVER AND PASSED ON EVERYWHERE IT IS NEEDED:
  // `ACCOUNT_ORIGIN`, default https://loombot.ai (`account.ts` `accountOrigin`). It is read HERE, before
  // anything is spawned or bound, so the relay this process dials and the routes it serves cannot disagree
  // about which stack the machine is on - and it is passed to `serveRegistry` rather than read again there,
  // which is the argument `prod` is resolved once by (`agent.prod`).
  const accountAt = accountOrigin();
  const home = homeDir();
  if (home === undefined) {
    console.error(
      "loombot: HOME is not set — loombot is a per-user server and will not guess whose; set HOME and start it again.",
    );
    return 2;
  }
  // THE CONFIG FILE, WHICH IS NOW TWO THINGS AT ONCE.
  //
  // ONE: the key VARIABLES it names must not reach an agent. `keyEntry` is data a page writes, so no static
  // list in `loom/providers/keyvars.ts` knows it, and a name nobody scrubs is a secret every process the
  // agent starts inherits. `loadConfig` is the door that registers them, and this is still the call that
  // does it.
  //
  // TWO: it holds the MODEL a session runs on, when the command line did not give one. That is what this
  // milestone added, and it moves the cost of a broken file from 'loombot does not start' to 'a SESSION does
  // not start' - deliberately. A file that cannot be READ is a WARNING here and a REFUSAL AT THE SESSION
  // (see `sessionProvider`), because the page, the panel and this server must all come up: the page is what
  // fixes it, and a daemon that refused to boot would be a daemon with no way to repair itself.
  //
  // What the warning must not hide is which names went unregistered, and it says so. It reads ONCE, here, for
  // the banner below; the per-session read is `sessionProvider`, on the moment a session is created.
  let bootConfig: LoomConfig | undefined;
  try {
    // THE HOME IS NAMED: `loadConfig` also remembers it as the home a pii key is looked up in
    // (`config.ts` `registryHome`), so a loombot serving a home other than the process's reads THAT
    // home's pii list.
    bootConfig = loadConfig({ home });
  } catch (e) {
    console.error(
      "[loombot] " + (e instanceof Error ? e.message : String(e)) +
        "\n  (its key NAMES are not registered for this run; every statically known one still is)" +
        "\n  (and no session can start on it: fix the file, or move it aside)",
    );
  }

  const { port, host, publicHosts, agent } = parsed.args;
  // THE REPL CHILD, SNAPSHOTTED NOW (`repl/repl.ts` `replChild`): every repl this process starts is spawned from
  // a copy of `js_repl.ts` and its local imports taken at this start, so a merge while it runs cannot put a
  // newer child under this older harness. Once per process, ~55ms measured on this laptop.
  replChild();
  // **THE SCOPE: the directory loombot was STARTED IN, and it is not a flag** (Xiaohu, 2026-09-23 for the
  // folder, 2026-10-05 for the flag's removal). "loombot will use the folder as the scope for the picker,
  // e.g. if loombot starts from ~/workspace, then the picker will be limited to ~/workspace or its
  // subfolders. This would also mean loombot will use the config saved in ./.loom/loombot instead of
  // ~/.loom/loombot." So a loombot is a daemon FOR a folder, the way `loom` is an agent for one.
  //
  // `Deno.cwd()` and not the module's directory, which is the whole point of the feature and the thing
  // that breaks once installed: an installed `loombot` is a launcher script somewhere in ~/.deno/bin, so
  // anything resolved relative to the SOURCE would make every install share one scope no matter where it
  // was invoked. `tests/loombot_scope_test.ts` runs it from a directory that is neither.
  //
  // IT IS ALSO WHY THERE IS NO FLAG FOR IT. A shell already says it (`cd`) and a service manager already
  // says it (`WorkingDirectory=`), so a second spelling would be a second answer to "where does this loombot
  // work" - and the refusal for `--scope` names both of those rather than the flag it does not want
  // (`ELSEWHERE`).
  //
  // **REAL PATH.** Every confinement check below is a string comparison against this value, so a scope
  // spelled through a symlink (/tmp on macOS is /private/tmp; a symlinked checkout) would match nothing and
  // refuse everything — and a path that resolves OUT of the scope cannot be smuggled past a check made on
  // the resolved form. One resolution here, at the edge, rather than one per comparison.
  const asked = Deno.cwd();
  let scope: string;
  try {
    scope = await Deno.realPath(asked);
    if (!(await Deno.stat(scope)).isDirectory) {
      console.error(`loombot: scope ${scope} is not a directory`);
      return 2;
    }
  } catch (e) {
    console.error(
      `loombot: cannot use ${asked} as the scope: ${e instanceof Error ? e.message : String(e)}`,
    );
    return 2;
  }
  // **THE SESSION LIST IS THE DISK, AND IT IS THIS DIRECTORY'S** (2026-11-08, card
  // t20261108-160047-11f1). It used to be one machine-level file under HOME — `<scope>/.loom/loombot/`'s
  // replacement — because a session list was held to be a fact about the person rather than about one
  // folder. The rename of the daemon's directory under `~/.loom` priced that: the file was not at the new
  // path, loombot found nothing, wrote an empty one, and every workspace a person had vanished with nothing
  // able to warn him — a machine-level file is invisible to every workdir that could have held a copy. And
  // the reason the file gave has gone: `POST /apis/sessions` takes only `{text}`, so a session exists only
  // in this daemon's own directory. So the list is `<scope>/.loom/sessions/`: the folders that hold a
  // conversation ARE the sessions, and there is no second copy of that fact to go missing.
  //
  // WHAT IS STILL A FILE — `<scope>/.loom/sessions/retired.json` — is the one thing a folder cannot say: the
  // ids a delete let go of, which are never reissued because a browser tab holds one in its URL, its socket
  // and its localStorage. It lives inside the scope, so a workspace that is moved or removed takes its
  // retired ids with it, and no rename under `~/.loom` can reach it.
  //
  // **A FILE IN ANOTHER SHAPE IS A REFUSAL, NOT AN EMPTY PANEL** (2026-11-04). `readRetiredFile` reads one
  // spelling and throws on any other - the path, the shape it expected, and what the file holds - so
  // `Registry` here does not build and this process exits WITHOUT binding. Nothing catches it: the previous
  // behaviour was a tolerant read, and the tolerant read turned a stale file into a panel that came up
  // quietly empty, which is the failure nobody can see. One machine, one spelling, said out loud at boot.
  const registry = new Registry({
    // THE SESSION BOUNDARY, and it is the SCOPE: the directory loombot was started in, resolved once above.
    // Every session works here — there is no per-session directory and no request can name one — and it is
    // what a session's agent gets as its read/write grant and what the new-session page states out loud.
    // One value rather than two, so the confinement and the boundary cannot drift apart: since 2026-10-05
    // this IS the scope, and the directory loombot was started in is the only place it can come from.
    workdir: scope,
    // The SAME options in every session: the grants and capabilities this process was started with, and
    // `agentSessionOptions` says what loombot decides on top of them.
    //
    // **THE MODEL IN THEM IS RESOLVED AT THIS CALL, WHICH IS THE MOMENT A SESSION IS CREATED** - see
    // `sessionProvider`, and `sessionOptionsFor` just above, which is the one extra thing on top of it: the
    // answer (the spec AND its entry, so the window and the turn cap come with it) is remembered per
    // SESSION, so the rest of that session's life asks a question that already has an answer. That is what
    // makes 'a running session keeps what it started with' true rather than likely, and it is also what
    // keeps a config file that goes bad WHILE a session runs from turning a push into a failure: the file
    // is consulted for the NEXT session, not for this one.
    sessionOptions: sessionOptionsFor(agent, { home }),
  });
  // `refuseReason` used to live here, refusing `--no-token` on a non-loopback bind. It went with the flag:
  // an empty token is now impossible to ask for and `serveRegistry` throws on one, which covers every host
  // rather than only the ones that are not loopback.
  // THE PAIRING CODE, one per process: the same store is handed to `serveRegistry` so that a redemption and a
  // showing cannot disagree about which code is live. What may be done to it is the rule (`pair_code.ts`): a
  // request for the page may SHOW what is live, and nothing anywhere may REPLACE a live one.
  const pairCodes = new PairCode();
  // **WHERE A CODE IS SHOWN, AND THE ONE PLACE THAT DECIDES IT.** `pairBanner` answers with the live code, or
  // with a first one when there is none, or with the sentence saying there is no terminal; `printPairLine`
  // puts a code on stdout and that sentence on stderr. A REQUEST for the page is the only caller of
  // `pairBanner` - and this closure is what `serveRegistry` takes as `showPairCode` - so the page cannot
  // invent a second rule, a second format, or a second account of which code is live. The boot line below goes
  // through `pair_code.ts` too and takes no code store at all, which is that rule as a signature.
  //
  // ONCE, for every caller: stdout cannot stop being a terminal while the process runs, so the terminal check
  // is made here rather than per request, and `pairWhere` is the pair of facts every showing needs.
  const pairWhere = { at: startupUrl(port, host), isTerminal: Deno.stdout.isTerminal() };
  const showPairCode = () => printPairLine(pairBanner(pairCodes, pairWhere));
  // THE DEVICE TABLE, READ ONCE, BEFORE THE FIRST REQUEST. A table that cannot be read has to be known now,
  // because the answer it produces is "refuse every device" rather than "there are no devices" (`devices.ts`).
  // Nothing dies here while the table is readable: a device already paired still works, and a code asked for
  // at the pairing page - printed on this terminal - is the way back in.
  const devices = await DeviceRepo.open(devicesPath(scope));
  if (!devices.readable) {
    console.error(
      "loombot: the device table could not be read (" + devices.why +
        "): every paired device is refused until " +
        "it can be, and this server will not write over it.",
    );
  }
  // In memory, per process: a restart ends every session, and a device re-signs itself in without a human
  // (`loom-hq/docs/remote-access.md` 7.4d). That is the whole cost of not signing cookies any more.
  const sessions = new SessionTable();
  const nonces = new NonceTable();
  /**
   * THE MARK A REQUEST CARRIES WHEN IT CAME DOWN THE RELAY LINK (`auth.ts` `viaRelay`). Minted HERE, once
   * per process, and held only in memory: the door the relayed request comes in by stamps it
   * (`relay.ts` `stamp` -> `relay/door.ts`) and the guard compares it, so it is never written to a file, a
   * log or a page. A restart therefore invalidates every value in flight, which costs nothing: the next
   * request from a phone is stamped with the new one.
   */
  // **A RIG SAYS ITS MARK; A DEPLOYMENT NEVER DOES** (2026-12-01). The mark is minted per process and written
  // nowhere, which is right for every deployment and leaves a browser rig with no way in at all: the pairing
  // code goes to a terminal a spawned loombot does not have, and a device signature needs a session in THIS
  // process's table. `LOOMBOT_RIG_MARK` is that way in, and it is a RIG's because nothing but a checkout sets
  // it - `main` refuses to start with it set in a bundle (`prod`), so a release cannot be talked into it by an
  // environment variable somebody exports.
  const rigMark = Deno.env.get("LOOMBOT_RIG_MARK") ?? "";
  if (rigMark !== "" && agent.prod === true) {
    console.error(
      "loombot: LOOMBOT_RIG_MARK is set and this is a release - refusing to start: a release",
    );
    console.error(
      "  takes no rig mark, and one exported by accident would let anyone who knows it in.",
    );
    return 2;
  }
  const tunnelMark = rigMark !== "" ? rigMark : newToken();
  // The relay link, if this machine is registered with one. Started below, once the door is listening,
  // because a relayed request is served BY that door - and stopped by the one teardown.
  let relay: RelayHandle | undefined;
  /**
   * THE LINK'S RECORD ON DISK, and THE ONE SINK that writes it (relay/log_file.ts).
   *
   * ONE INSTANCE PER DAEMON, built here rather than inside "startRelayLink" - which runs twice (at boot, and
   * again when a panel sign-in lands a session) - so the run's header is written once and the file has exactly
   * one writer. The sink prints the line to stderr first and writes the same text to the file: the file is an
   * ADDITION, and a person watching the terminal sees exactly what they saw before this existed.
   */
  const relayLog = new RelayLog({ scope });
  const relayLine = relaySink(
    relayLog,
    (line: string) => console.error("[loombot] relay: " + line),
  );
  /**
   * WHY THIS MACHINE HAS A RELAY SECTION AND NO LINK (`relay.ts` `onRefuse`), and when it said so.
   *
   * IT IS KEPT BECAUSE `relay: null` WAS A LIE WITH A REASON BEHIND IT (2026-11-11). A workdir with no
   * section and a workdir whose section cannot be dialled gave `/apis/server` the same answer - no link - so
   * the machine looked like remote access switched off while it was in fact unreachable and saying nothing.
   * The sentence is the daemon's own, written once in `startRelay` and handed here, so this is not a second
   * diagnosis of the same fault.
   */
  let relayRefused: { readonly why: string; readonly at: number } | null = null;
  /**
   * **START THE LINK FROM THE CONFIG -- THE ONE PATH, TAKEN TWICE.** Once at boot (below, when the door is
   * listening) and once when the panel's Sign in lands a session (`routes.ts` -> the box below). It is a
   * function rather than two copies of the same twenty lines because a second copy would be a second policy
   * about when a machine dials, and the one that mattered would be whichever a later fix happened to touch.
   *
   * THE BODY IS THE BOOT BLOCK MOVED, comments and all: each of its lines carries a reason that took a
   * measurement to learn, and a move that dropped them would be a rewrite.
   *
   * A MACHINE WITH NO ACCOUNT FILE, OR NO RELAY SECTION, DOES NOTHING HERE AND LOGS NOTHING: absence is the
   * ordinary state, and a start that says nothing is a start that changed nothing. Only a renewal that
   * happened, or a reason worth reading, gets a line - and a failure says WHY, once, because loombot's stderr
   * IS its log and a machine that stopped relaying without a reason is the bug this try/catch exists for.
   */
  async function startRelayLink(): Promise<void> {
    try {
      // NOTHING IS RENEWED HERE ANY MORE, AND THAT IS THE FIX (2026-10-19, card t20261019-030658-bf89). A
      // renewal in this function happened ONCE - at boot, or when a panel sign-in landed a session - while a
      // lease's life is 24 hours, so a machine that stayed up dialled a wire the relay refuses a day later and
      // nothing could replace it. The renewal now belongs to the LINK and rides the tick it already runs
      // (`relay.ts` `renew`), which is the one occasion that is reachable by a machine whose lease has already
      // run out: the option below is handed the ask and nothing else.
      // A SECOND SIGN-IN RE-READS EVERYTHING, so last time's refusal is not this time's: it is cleared here
      // and set again only if this read refuses.
      relayRefused = null;
      // THE READ DERIVES THE ADDRESS AND REPAIRS THE FILE ONCE IF IT DISAGREES (`relay.ts` `relayConfigOf`),
      // which is what makes a mount renamed under a credential a repair rather than an outage. Its own line
      // goes to the same stderr every relay line goes to.
      const relayConfig = relayConfigOf({
        scope,
        log: (line) => console.error("[loombot] relay: " + line),
      });
      if (relayConfig === null) return;
      // **THE HEADER GOES IN WHEN THE LINK DOES** (2026-11-18): this is the one path a machine that relays
      // takes, so it is also the only place a run's start can be recorded - and a workdir with no relay
      // section grows no file, because absence is the ordinary state and a file that says nothing is noise.
      // Idempotent: the second call (a sign-in) is not a second start.
      relayLog.open();
      // THE NAME A RELAYED REQUEST CARRIES, DECLARED FROM THE CONFIG.
      //
      // A request that comes through the relay is handed to the door above with the name the PHONE typed
      // still on it - `relay.loombot.ai` now that a phone's page is served from the relay's own host, which is
      // also the name this machine dials - and `auth.ts` accepts a host it has been TOLD about. The device
      // id is in the PATH (`loom-hq/apps/loom-relay/routing.ts`), so no request carries a host of its own and the relay
      // sends no name to learn. Declaring what a person will actually type, from the address this machine
      // dials, keeps the two in step by construction.
      const relayHost = new URL(relayConfig.url).host;
      if (!publicHosts.includes(relayHost)) publicHosts.push(relayHost);
      // THE LEASE COMES FROM THIS WORKDIR'S OWN FILE (`account.ts` `readLease`), which is what makes a dev
      // loombot dial on the dev lease and a prod loombot on prod's. THERE IS NO OTHER SOURCE AND NO FALLBACK:
      // the machine-level `config.relay.lease` this once fell back to is not a field any more, so a
      // hand-pasted one is refused when the config is parsed rather than picked up here.
      // Whether this machine MAY dial on the lease it gets is decided in ONE place,
      // `startRelay`, beside its check on the id the url names: absence, expiry and another device's lease
      // are one answer there, and a refusal to dial is a null carrying the sentence that explains it.
      relay = await startRelay({
        config: relayConfig,
        port,
        lease: await readLease({ scope, origin: accountAt }),
        // **THE RENEWAL, AND THE WHOLE OF IT IS THIS CLOSURE.** What it writes is THIS WORKDIR'S OWN LEASE
        // (`<scope>/.loom/lease.json`, `loombot/account.ts` `leasePathOf` - the stack is a field in the file, not
        // a directory), never the config: a renewal on the dev stack must not touch the prod lease. It is asked
        // before the lease above is used and again whenever the link finds the wire
        // it holds unusable, and it answers with the wire READ BACK from that file - which is why a renewal
        // that failed leaves the machine exactly as it was.
        renew: async () => {
          // A MACHINE WITH NO ACCOUNT HAS NOTHING TO RENEW, and that is the ordinary state of a workdir that
          // has never bound: nothing is asked of the account service and NOTHING IS SAID, because absence is
          // not news. This is read as a STATE rather than compared against `renewLeaseOnFile`'s own words,
          // which is what went wrong here before: that comparison quoted two exact sentences, one of them went
          // stale in the 2026-10-18 move, and a machine that had not bound got a line about it on every boot.
          if (await readAccount({ scope, origin: accountAt }) === null) {
            return { lease: null };
          }
          const said = await renewLeaseOnFile({ scope, origin: accountAt });
          return { lease: await readLease({ scope, origin: accountAt }), said };
        },
        // THE FACTS A RELAYED REQUEST IS IDENTIFIED BY, handed to the ONE writer of them.
        stamp: { name: VIA_RELAY_HEADER, value: tunnelMark },
        // THE ONE WRITER: every line the link says, to the terminal and to the file (relay/log_file.ts).
        log: relayLine,
        // AND THE REFUSAL, KEPT FOR `/apis/server` - a second sign-in clears it, because this call is what
        // reads the section and the lease again.
        onRefuse: (why) => {
          relayRefused = { why, at: Date.now() };
        },
      }) ?? undefined;
      // A relay that refused to start has said why, in its own line; this one is for the one that did. A link
      // with no wire is NOT dialing (finding 1 of card t20261020-0844): it is up and asking, and it has already
      // said which lease is missing - a line promising a dial here would be the same lie the old comment told.
      if (relay !== undefined && relay.client.state !== "idle") {
        relayLine("dialing out (the address is in " + relayPathOf(scope) + ")");
      }
    } catch (e) {
      console.error(
        "[loombot] relay: " + (e instanceof Error ? e.message : String(e)) +
          "\n  (no relay this run; loombot answers on loopback and any --public-host as before)",
      );
    }
  }
  /**
   * THE BOX THE ROUTES HOLD (`routes.ts` `RelayBox`), and it is `relay` itself that is mutable - not the box.
   * `isOn` is what the panel states, `start` is what a sign-in does, `stop` is what a sign-out does and what
   * the one teardown below does.
   *
   * **A LINK WITH NO WIRE IS NOT "ON"** (2026-10-20, finding 1 of card t20261020-0844). Since that fix a
   * machine with no usable lease gets a LINK - it asks for one again on its own tick - so `relay !== undefined`
   * stopped being the question the panel is asking. `client.state` is `idle` exactly while a link has never
   * dialled, which is the machine with no wire, and "remote access is off" is what that means to a reader
   * (`routes.ts` `relayOn`, `shared/account_line.ts`). Every other state has a dial out or a socket behind it.
   *
   * `start` IS IDEMPOTENT FOR A LINK THAT IS UP: a second sign-in cannot stack a second dialer, and a failure
   * at boot (a relay that refused) is not remembered here - the next sign-in tries again, which is exactly what
   * a person pressing Sign in after fixing their config means. A link that has NEVER DIALLED is replaced
   * instead, because this call is what reads the lease again and the link it replaces owns a timer.
   */
  const relayBox: RelayBox = {
    isOn: () => relay !== undefined && relay.client.state !== "idle",
    // **THE SERVER'S OWN IDENTITY, ASKED RATHER THAN REMEMBERED** (2026-11-10, card t20261110-214539-c416).
    // `GET /apis/server` answers "which server is this" with the id it DIALS AS, and that id is derived
    // from this workdir's key and the port this process serves on - the same two facts `startRelay` above is
    // handed, so the id a page reads cannot be one this server does not dial as. Read per call, because a
    // Bind press mints the key mid-life and an identity cached at boot would be null for ever.
    //
    // AND IT IS THE ONE READER (2026-11-11): `loombot/account.ts` `serverIdHere` is what the Bind press asks
    // before it answers "you are already bound", so the id this route reports, the id the press compares and
    // the id the dial announces are one call with one port - the drift between them was the owner's
    // unreachable machine.
    identity: () => serverIdHere(scope, port),
    // **THE THIRD ANSWER, AND THE ONE A PERSON NEEDED (2026-11-06).** "Remote access is off" was drawn for a
    // link that was dialing, a link that was waiting out a backoff and a machine with no lease at all - three
    // different situations, and the one the owner met was a link that did not know it was dead. The link's own
    // states collapse to three words here and nowhere else, because `shared/account_line.ts` is rendered by the
    // edge's built document too and may not know the wire.
    //
    // THE INSTANT IS CONVERTED, not passed through: `client.since` is monotonic (the link's clock is guarded
    // against a wake or an NTP step), so the age it reports is subtracted from a wall clock HERE, at read time.
    link: () => {
      // **NO LINK IS TWO ANSWERS, AND THEY ARE NOT THE SAME ONE** (2026-11-11): a workdir that never bound
      // has nothing to say (`null`, unchanged), while a machine whose section exists and could not be dialled
      // has a SENTENCE. That is the person a phone told "that server is not connected to the relay", asking
      // their own daemon why - and `state: "off"` alone would draw the same row a switched-off machine gets.
      if (relay === undefined) {
        return relayRefused === null
          ? null
          : { state: "off", failures: 0, since: relayRefused.at, why: relayRefused.why };
      }
      const state = relay.client.state;
      return {
        state: state === "live"
          ? "connected"
          : state === "idle" || state === "stopped"
          ? "off"
          : "reconnecting",
        // **HOW MANY DIALS IN A ROW HAVE FAILED** (2026-11-10, card t20261110-214539-c416): the lead's
        // question on 2026-11-09, when the machine went unreachable after a relay deploy and the only answer
        // was 'restart it'. `since` says when the state began, this says whether it is the first retry or the
        // fortieth, and `relay/protocol.ts` `Reconnect` is where both come from - nothing is counted here.
        failures: relay.client.failures,
        since: Date.now() - relay.client.stateAgeMs,
      };
    },
    // ONE FRAME UP THE DEVICE SOCKET, and `false` when there is no socket to put it on: the tick logs that and
    // moves on (cards t20261026-050930-1717 and t20261028-040757-2093). The frame carries the session and the state
    // and nothing else; nothing here decides anything - `notify.ts` already did.
    state: (frame) => relay?.state(frame) ?? false,
    tunnelMark,
    start: async () => {
      if (relay !== undefined && relay.client.state !== "idle") return;
      relay?.stop();
      relay = undefined;
      await startRelayLink();
    },
    stop: () => {
      relay?.stop();
      relay = undefined;
    },
  };
  // SIGINT, SIGTERM AND SIGHUP, through the CLI's own listener (`loom/flush_on_signal.ts`). SIGHUP was
  // missing here: loom's children lead process groups of their own and have no controlling terminal
  // (`loom/proctree.ts`), so a closed terminal hangs up loombot ALONE, and without a listener its default
  // action ended loombot with no teardown — the repls, shell workers and MCP servers were reparented to init
  // and kept running (tests/loombot_hangup_pty_test.ts). The shared listener also starts the teardown only
  // once: a second Ctrl-C while it runs is not a second `closeAll`. `shutdown` ends in `Deno.exit(0)`, so
  // the re-raise after it is never reached and the exit code stays the one it always was.
  //
  // **BEFORE THE DOOR, NOT AFTER THE START-UP TAIL** (measured 2026-12-21, tests/loombot_hangup_pty_test.ts).
  // This used to sit at the very end of serve(), AFTER `serveRegistry` — so from the instant the port was
  // bound, loombot answered HTTP with NO signal listener, and two awaited steps stood between the two: the
  // relay dial, and `sweepStaleRunDirsAtStart` — whose 300 ms budget is a TIMER over an awaited walk plus a
  // `ps` that arrives by dynamic import, so how long it takes is the machine's (a cold-cache import of
  // `loom/doctor.ts` measured 471 ms here). A terminal that closed in that window ended loombot by the
  // DEFAULT SIGHUP action: no `shutdown`, no `closeAll`, no group kills — the repl, the shell worker and
  // everything in their groups were reparented to init and kept running, which is exactly the failure this
  // handler exists to end, and the pid list is the one the CI red printed. No test sees it without widening
  // the tail: with the tail widened, the file failed on that same list ("sleep", "shell", "cmdjob" alive,
  // repl and cmd gone), and this line, above the door, is what made it pass at the same 3 s tail.
  // `shutdown` is a hoisted declaration and reads only `relay`, `scope` and `registry`, all bound above.
  flushOnSignal(shutdown);

  let server: Deno.HttpServer;
  try {
    // THE DEV-ONLY CLOSE, wired here because this file owns both halves of it: whether this is a RELEASE
    // -- `agent.prod`, resolved by `resolveProd` in the shared flag mapping, the same value every
    // session option is built from, not a second reading of the environment -- and the teardown the
    // route runs, which is the Ctrl-C path below and nothing else.
    server = serveRegistry(registry, port, {
      scope,
      hostname: host,
      prod: agent.prod === true,
      close: shutdown,
      // THE SAME ORIGIN THE RELAY ABOVE DIALS WITH, read once at the top of this function: the panel's
      // account view, a sign-in and a sign-out are all about the stack this machine is on.
      accountAt,
      // NO `provider`, AND NOW NO SUCH OPTION AT ALL: it was "the model the COMMAND
      // LINE forced", loombot's command line has no --provider to force one with (`ELSEWHERE`), and the panel is
      // the one place a model is chosen. So the option itself is gone from `serveRegistry` (`routes.ts`),
      // along with the panel notice about a flag beating the file that only it could produce - the choice is
      // the file's, and there is nothing left to disagree with it.
      // What other NAMES this server answers to. An empty list is the loopback names alone, which is the
      // whole of what a loombot with no tunnel in front needs.
      publicHosts,
      // The ONE live pairing code, the same instance the boot banner shows from: a redemption and a showing
      // cannot disagree about which code is live if there is only one store.
      pairCodes,
      // SHOWING IT WHEN THE PAGE IS ASKED FOR: the closure above, so a request prints through the one
      // decision - and a request that carries a live device cookie never reaches this call at all, because
      // the route asks who is calling first (`routes.ts`).
      showPairCode,
      devices,
      sessions,
      nonces,
      // THE RELAY, as the two account routes and the panel see it (`RelayBox`): one mutable box over the
      // link this file owns, so signing in turns on the very thing boot would have started, and signing out
      // turns it off.
      relay: relayBox,
    });
  } catch (e) {
    // **ONE INSTANCE PER PORT, AND THE BIND IS THE LOCK** (Xiaohu, 2026-10-28: "the problem is binding,
    // right? if one loombot has already bound, is there a way to stop a second one from binding?"). It already
    // is: the kernel refuses the second listener on a held port, and that refusal is the whole of what stops
    // it - so nothing here adds a lock file, a pid file or a scan of the workdir. What was wrong was only
    // WHAT A PERSON SEES, and it is now ONE SENTENCE: the port, the likeliest holder, and the escape hatch.
    // Auto-picking a free port instead would be worse than refusing: the address is printed once and then
    // lives in a bookmark, so a loombot that silently moved is a loombot you cannot find.
    //
    // `Deno.serve` throws AddrInUse SYNCHRONOUSLY (measured, Deno 2.9), which is why this is a try rather
    // than a promise rejection - and it throws BEFORE the door exists, which is why a refused second loombot
    // has not dialled the relay: `startRelayLink` is called below, once a port is held.
    if (!(e instanceof Deno.errors.AddrInUse)) throw e;
    // WHAT THE PROBE ADDS IS A PARENTHETICAL, never a second sentence: which loombot holds the port, when the
    // holder answers. `scopeHolding` answers null for every way of not knowing, and the sentence keeps the
    // shape it has without it.
    const other = await scopeHolding(host, port);
    const holder = other === null
      ? " — it did not answer GET /apis/server with a loombot's own record, so it is not a loombot, or not one that is listening"
      : other === scope
      ? ` — a loombot serving this same directory (${scope})`
      : ` — a loombot scoped to ${other}, while this one is scoped to ${scope}`;
    const free = freePortNear(host, port);
    console.error(
      `loombot: port ${port} is already in use, so another loombot is probably already running there` +
        `${holder}; start this one with ${free === undefined ? "--port <n>" : "--port " + free}.`,
    );
    return 2;
  }
  // THE WORKDIR, said on the way up, and the sentence changed with the model: this is not a scope a picker
  // may not leave, it is THE directory every session works in — the read/write grant of every agent here,
  // chosen once, at the moment the process started. It is inferred from the working directory rather than
  // passed, so a person who started loombot in the wrong folder has one line to notice it in, and the
  // new-session page says the same thing to whoever is about to type in it.
  console.error(
    `[loombot] workdir ${scope} — every session may read and write there, and no session chooses another`,
  );
  // WHAT EVERY AGENT HERE RUNS WITH, one line per flag that CHANGES something. The grants and capabilities
  // are the one way a loombot can be wrong about every session at once, and argv is not on screen for a loombot
  // started from a shell alias, a launchd plist or a detached shell - so what was actually asked for is
  // said. The DEFAULT is not printed: a line nobody typed is noise, and the start worth reading is the one
  // where somebody typed something.
  for (const dir of agent.addDirs ?? []) {
    console.error(`[loombot] --add-dir ${dir} — READ AND WRITE for every agent, in every session`);
  }
  if (agent.allowSh === false) {
    console.error(
      "[loombot] --no-repl-sh — every agent has no shell: repl_sh and the workers it starts are refused",
    );
  }
  if (agent.maxProcesses !== undefined) {
    console.error(
      `[loombot] --max-processes ${agent.maxProcesses} — live subprocesses per agent tree`,
    );
  }
  if (agent.maxInlineImages !== undefined) {
    console.error(
      `[loombot] --max-inline-imgs ${agent.maxInlineImages} — images per turn, at most`,
    );
  }
  if (agent.maxTokens !== undefined) {
    console.error(`[loombot] --max-tokens ${agent.maxTokens} — one assistant turn's cap`);
  }
  // **WHAT A SESSION STARTED NOW WOULD RUN ON, AND WHERE THAT CAME FROM.** A REPORT of one moment rather
  // than a claim about the future: the answer is recomputed per session, and a save in the page can change
  // it while this process runs. It is the always-worth-it item the tracking note asks for - a found
  // provider used to be silent, and "why is it answering with the wrong model" is a question this one line
  // answers. THERE IS NO FLAG IN IT ANY MORE (`--provider` is refused): the file's `default` is the whole
  // of where a model comes from, and the panel is what writes it.
  const bootChoice = bootConfig === undefined
    ? undefined
    : resolveSpec({ config: bootConfig, path: configPath() });
  if (bootChoice?.ok) {
    console.error(
      `[loombot] a new session runs on ${bootChoice.choice.spec} ` +
        `(the default in ${configPath() ?? "~/.loom/config.json"})`,
    );
    // **THE ONE THING ABOUT THIS START THAT CANNOT BE FIXED FROM THE PAGE** (card t20261108-160706-4711).
    // The entry names a key variable this process's environment does not have, so the first session would
    // call the provider with whatever resolution fell through to and answer `401 Token is invalid`. Said HERE,
    // on the way up, because this is the moment a person is looking at the terminal they started it from - and
    // said in the panel too (`provider_api.ts` `notices`), since the same absence is what makes a session
    // fail a minute later.
    //
    // A WARNING RATHER THAN A REFUSAL: a loombot with no usable key still serves the page, the sessions that
    // do not need one, and the sheet where the model is chosen. What this line must not do is let somebody
    // discover it as a 401 in a conversation.
    const bootKey = missingKeyEntry(bootChoice.choice.entry);
    if (bootKey) {
      console.error(
        "[loombot] " +
          noKeySentence(
            bootKey,
            "add it on the settings page, or with `loom pii add " + bootKey + " <your key>`",
          ),
      );
    }
  } else if (bootChoice) {
    console.error(
      "[loombot] no model is configured yet - a new session will say so. Open the page at /settings and press " +
        "'add model': a save takes effect for the next session, with no restart.",
    );
  }
  // The WINDOW, said on the way up for the same reason as the scope: it governs how every agent here
  // behaves, it is the one thing about a session's agent a person cannot see in the browser, and a typo in
  // a service unit is otherwise invisible until a conversation compacts earlier than expected. **IT COMES
  // FROM THE MODEL ENTRY NOW** (there is no flag), so the line says which of the two answered - the entry
  // that names the window, or the default when that entry names none. Like the line above, it is this
  // moment's answer: a session resolves its own.
  const fromEntry = bootChoice?.ok ? bootChoice.choice.entry?.maxContext : undefined;
  console.error(
    `[loombot] context window ${fromEntry ?? agent.maxContext} tokens` +
      (fromEntry === undefined ? " (the model entry names no window, so the default)" : "") +
      " — the older half is summarised before it fills",
  );
  // STDERR, so piping stdout does not mix loombot's own noise into whatever reads it. The ADDRESS only: the
  // line below it is the one that says whether there is a code to type, and it says so better than this can.
  console.error(`[loombot] ${startupUrl(port, host)} — Ctrl-C to stop`);
  // The DECLARED names, because they decide whether a phone's request is answered at all, and "why does my
  // tunnel get a 403" is a question the boot line can answer before it is asked.
  if (publicHosts.length) {
    console.error(`[loombot] also answers to ${publicHosts.join(", ")} (--public-host)`);
  } else {
    // THE NEGATIVE CASE, said out loud: with no declared name, a phone's request is refused BY NAME, and
    // "why does my phone get a 403" is a question this line answers before it is asked (`routes.ts`
    // `nameRefusal` says the same thing to the caller, and `loom-hq/docs/remote-access.md` section 5 to the operator).
    console.error(
      `[loombot] no --public-host declared — a phone reaching this through a tunnel gets a 403 until one is`,
    );
  }
  // THE RELAY, IF THIS MACHINE IS REGISTERED WITH ONE, and started here because a relayed request is
  // handed back to the door above. The boot line says it is dialing and never where: the address lives in
  // the config file, and a URL is the wrong thing to put in a log. THE SAME CALL THE PANEL'S SIGN IN MAKES
  // (`relayBox.start`), so there is one policy about when a machine dials.
  await startRelayLink();
  // A blank line, so what follows reads as its own block in a terminal.
  console.error();
  // **A START PRINTS NO CODE — THE PHONE'S WAY IN IS ASKED FOR, NOT ANNOUNCED** (Xiaohu, 2026-10-06, his last
  // word on it). This line printed six digits on the way up, then printed them only while the table held no
  // live device; now it prints none under any circumstances, because A CODE IS PRINTED WHEN SOMEBODY REQUESTS
  // THE DOOR - not on the first start of a fresh machine, and not for a local browser either. What is left here
  // is which of TWO SENTENCES to say, and the device table opened above is what picks it:
  //
  //   paired    "already paired — to add another device, open <at>pairing"
  //   unpaired  "no device paired yet — a code is printed when somebody opens <at>pairing, which is where it is
  //             typed in" — the page is where a person was going to end up anyway, so naming it is not an
  //             extra step.
  //
  // Xiaohu asked for a QR on this line once (2026-10-03); it went on 2026-10-05, because the relay's device
  // list is what does the discovering and a QR drawn now is a thing the next release deletes. Six digits are
  // still the shape, because tapping six digits is the shape a phone can do - they are just printed by the
  // request below rather than here.
  //
  // **AND A REQUEST FOR THE PAGE IS THE ONE THING THAT PRINTS ONE**: a phone opens
  // `/pairing` while somebody is standing at this machine, and the terminal may have scrolled past the code -
  // so the page re-prints the LIVE one, and never rotates it. `pairBanner` is reached from that page and from
  // nowhere else, which is what "no second caller" means; a second caller is the bug. THE PAGE IS TWO
  // REQUESTS SINCE 2026-11-08 - the `GET` for a person at the door, and `POST /pairing/code` for a browser
  // whose own sign-in failed (`routes.ts`, `pair_code.ts` `pairDoor`) - and neither of them rotates anything,
  // which is the property "no second caller" was protecting. What ends a code is the clock, a redemption,
  // three wrong tries, or the process, which is what it was before any of this.
  //
  // **STDOUT, AND ONLY WHEN THAT IS A REAL TERMINAL — WHICH IS THE SECURITY OF IT.** A code goes to stdout
  // because stderr IS loombot's log, and a code in a log is a code an agent can read: that is exactly the hole
  // this closes (`bugs/open/agent-can-read-the-provider-key-file.md`). `isTerminal()` is what makes "shown
  // where a person is looking" true rather than hoped for: under a service manager, behind a `> file`, or
  // through a pipe, NO CODE IS MINTED AT ALL and one line says why (`PAIR_CODE_NEEDS_TTY` - which is also the
  // only line that says a terminal is required, because that is the only situation in which one is). NEITHER
  // SENTENCE ABOVE IS A CODE, so neither goes to stdout: they are log lines, like the one above them.
  //
  // WHAT IT COSTS, said plainly: once somebody asks for the page, that code sits in the terminal's scrollback
  // and is a way IN for five minutes - one use, three wrong tries, and then it is gone. That is the whole of
  // the trade, and the start no longer makes it on anybody's behalf.
  const paired = devices.list().some((d: Device) => isLive(d, Date.now()));
  printPairLine(pairBootLine({ ...pairWhere, paired }));
  // STALE RUN TEMP DIRS, now that the server is up. A loombot quit bounds its own removal (`TMP_REMOVE_MS`)
  // and a killed one removes nothing, so a start is the only place the leftovers can go. Awaited up to
  // `START_SWEEP_BUDGET_MS` (300 ms), then left in the background — the same rule as `loom` (C4,
  // `tracking:on-disk-layout`). Never fatal; it says what it removed, and a failure says
  // WHY, once, because loombot's stderr IS its log and a directory disappearing (or refusing to) silently is
  // what made this bug hard to see (`loom/tmpdir.ts`).
  await sweepStaleRunDirsAtStart({
    log: (line) => console.error(line),
    warn: (line) => console.error(line.replace(/^\[loom\]/, "[loombot]")),
  });

  // Flush on the way out: `closeAll` writes traces and tears down MCP servers per agent. Without it a
  // Ctrl-C leaks whatever each open agent spawned, which is the orphan problem the Slack channel just
  // taught us to take seriously.
  //
  // **ONE TEARDOWN, TWO CALLERS.** This function is what the signal listener below runs AND what
  // the dev-only `POST /apis/close` runs: it is handed to `serveRegistry` as `opts.close` above, and the route
  // calls it (`routes.ts`). Two teardowns is the thing that must not exist here -- the flush is the whole
  // reason a close is a close and not a kill, and a second copy would drift from this one. Declared as a
  // FUNCTION so it hoists: the route is wired up before this line is reached.
  async function shutdown(): Promise<void> {
    // The link first: nothing should still be dialing or ticking while agents are being torn down.
    relay?.stop();
    // **SAY WHAT IS BEING TERMINATED** (Xiaohu, 2026-09-24: "when we stop loombot, can we log what is being
    // terminated to the screen to give more visibility what is going on?"). One line before anything is
    // killed, so a person knows it heard them; the tree and a summary when the cascade has settled.
    // `loom/shutdown.ts` holds the whole shape and explains why nothing prints from inside a `stop()`.
    //
    // TWO SINKS, because a detached loombot has no terminal: the write to stderr is wrapped and a failure is
    // counted, and the file under the scope's own `.loom/loombot/` keeps the record when the pipe is gone.
    const report = new ShutdownReport();
    const out = new ShutdownOut("[loombot] ", [
      streamSink(Deno.stderr),
      fileSink(join(scope, ".loom", "loombot", "shutdown.log")),
    ]);
    await announceShutdown({
      out,
      report,
      inventory: registry.shutdownInventory(),
      close: () => registry.closeAll(report),
    });
    Deno.exit(0);
  }
  await server.finished;
  return 0;
}

/**
 * WHICH SCOPE holds a port, by asking whatever is listening on it: `GET /apis/server`, which every loombot
 * answers on loopback and nothing else does.
 *
 * ASKED rather than looked up. A file of live instances under `~` would be a second account of the truth —
 * stale after a kill -9, and a machine-global one at that, which is the shape this whole change is moving
 * away from. The process holding the port is the only thing that cannot be wrong about holding it.
 *
 * `null` for every way of not knowing — nothing listening any more, something that is not a loombot, a
 * body that is not the JSON we expect, a hang — because the caller has one useful thing to say in all of
 * those cases and it is not "which of my guesses was nearly right".
 */
async function scopeHolding(host: string, port: number): Promise<string | null> {
  // A wildcard bind failed against something that may be on loopback only, so ask loopback: the caller is
  // another process on THIS machine either way, which is the only caller this route has.
  const at = host === "0.0.0.0" || host === "::" || host === "[::]" ? "127.0.0.1" : host;
  try {
    const res = await fetch(`http://${at}:${port}/apis/server`, {
      signal: AbortSignal.timeout(1500),
    });
    const body = await res.json() as { loombot?: unknown; scope?: unknown };
    return body.loombot === true && typeof body.scope === "string" ? body.scope : null;
  } catch {
    return null;
  }
}

/**
 * A port near the one that was taken, so the suggestion is a command line rather than homework.
 *
 * UPWARD from the port asked for, not an ephemeral one from `port: 0`: the number goes into a bookmark and
 * gets typed again tomorrow, so 7778 is worth more than 54321. It is a SUGGESTION and nothing binds it —
 * the race between this check and the next start is real and harmless, and losing it means reading this
 * message once more with a different number in it.
 */
function freePortNear(host: string, from: number): number | undefined {
  for (let p = from + 1; p <= from + 20 && p <= 65535; p++) {
    try {
      Deno.listen({ hostname: host, port: p }).close();
      return p;
    } catch { /* taken too */ }
  }
  return undefined;
}
