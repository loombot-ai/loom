// The FLAG SPEC and the FLAG MAPPING: loom's command-line surface, and how each flag becomes a knob a
// `Session` takes. No argv is read here and nothing is printed — a door calls these three functions.
//
// **It lives in the shared library because there are TWO doors onto the same agent.** `loom` reads its
// own argv with `parseFlags`; `loombot` (2026-10-05) has its own short flag list, builds an object of the
// same shape out of it, and hands that to `checkFlagValues` and `agentOptions` (`loombot/serve.ts`). So a
// flag's MEANING lives once even though the two launchers disagree about which flags exist — and `loombot`
// no longer parses or forwards loom's argv at all: the separator is gone, and with it the arrangement
// that had `--provider` and `--max-context` hand-forwarded into loombot's session options.
//
// So: the SPEC (`parseFlags`), the value REFUSALS every door owes (`checkFlagValues`), and the MAPPING
// to session knobs (`agentOptions`). What is NOT here is anything a door decides for itself — the
// workdir, the task, the session file, the mode — because those are what the doors disagree about on
// purpose: `loom` takes them from the invocation, and loombot from the workspace that was clicked.
import { parseArgs } from "@std/cli/parse-args";
import { resolve } from "@std/path";
import { BUNDLED } from "./root.ts";
import type { SessionOptions } from "./session.ts";
import { UsageError } from "./usage_error.ts";
/** Re-exported: `flags.ts` is where a caller of the parser reaches for it. */
export { UsageError };
import { DEFAULT_MAX_CONTEXT, DEFAULT_TTL_SEC } from "./worker/rollout.ts";

/**
 * The flag SPEC, which is a declaration and not logic — so it sits on its own rather than as the first
 * forty lines of `main`.
 */
export function parseFlags(argv: string[]) {
  return parseArgs(argv, {
    string: [
      "add-dir",
      "library",
      // THE ENTRY'S NAME, and nothing else (2026-10-05): the kind, model, endpoint, key and context
      // window come from that entry in `~/.loom/config.json`. The old `NAME:MODEL[@URL]` value is
      // REFUSED by `providers/config.ts` `resolveProvider`, not deprecated - nothing has been released.
      "provider",
      // THE TWO OVERRIDES, and the only things that belong on a command line beside the name: a model id
      // and an endpoint, each beating the entry for this run.
      "model",
      // THE SESSION TO RESUME, and it TAKES AN ID: the id names the conversation FOLDER
      // (`<workdir>/.loom/sessions/<id>/conversation.jsonl`). A session has a display NAME as well as an
      // id, and two sessions may share a name, so a flag spelled `--session` would suggest the name is
      // what it takes. It is not aliased: an unknown flag is this CLI's standing answer to a rename
      // (`main.ts`).
      //
      // IT MAY BE BARE, which parses as the empty string and means "the LAST session here" — see
      // `sessionPath`. That is why this is a `string` and not a boolean-and-value pair: the difference
      // between absent (a new conversation) and present-with-no-value (the last one) is the whole flag.
      "resume",
      // THE PII NAME A ONE-OFF `--provider PROTOCOL:MODEL@URL`'s key is read from (a config entry names its own,
      // `keyEntry`). Absent: the protocol's default name. A name with no value sends no key.
      "provider-key",
      "task-file",
      "max-tokens",
      "max-context",
      "max-processes",
      "task-ttl",
      "max-inline-imgs",
    ],
    // Repeatable, so `--add-dir a --add-dir b` collects rather than the last one winning.
    collect: ["add-dir"],
    // `prod` LEFT this list and `negatable` 2026-10-02 (Xiaohu): prod mode is
    // environment-plus-default now, so there is no flag to declare, negate or help-list. `--prod` and
    // `--no-prod` are unknown options like any other gone flag, which is this CLI's standing answer to a
    // name that is gone.
    //
    // `global-update` LEFT the same way 2026-10-05, and `repl-sh` is the only negatable left. Xiaohu:
    // "我觉得不需要做隔离" - the isolation a measured run needs is now `--library`, which REPLACES the
    // personal library rather than sitting beside it, so there is nothing for a grant/deny switch to
    // decide. `--global-update` and `--no-global-update` are unknown options now.
    boolean: [
      "help",
      "repl-sh",
    ],
    negatable: ["repl-sh"],
    /**
     * **The FLAG has no default, deliberately.** A default has to name a concrete model, and no model is
     * available to everyone — one requiring an OpenAI key fails at the first turn for anybody without
     * one, and fails by talking to OpenAI, so the error reads as a credentials problem rather than "you
     * have not chosen a model". A guess that is wrong more often than right is worse than a required
     * answer: the wrong guess fails far from the thing you forgot. Same rule as the endpoint in
     * `providers/openai.ts`.
     *
     * A MACHINE may still have one, and that is not this kind of guess: `~/.loom/config.json` names a
     * `default` that the user chose (`providers/config.ts`, and `loom providers` prints where the answer
     * came from). What is refused is a default WE invent.
     */
    default: {
      "repl-sh": true,
      // NOT a second default: the one decision lives in the prompt's own constant, and it is seeded here
      // because `parseArgs` gives a declared boolean `false` when the flag is absent — so without this
      // the CLI would DENY by omission while `new Rollout({})` granted, which is the bug one door over
      // from the one this replaced.
    },
    /**
     * An unknown flag is an ERROR, not something to ignore.
     *
     * Measured the moment `--no-allow-run` became `--no-repl-sh`: the old spelling was accepted,
     * ignored, and the run proceeded **with subprocesses enabled** — the exact opposite of what
     * whoever typed it wanted. A capability flag that fails open is the one kind of typo that must
     * never be silent, and every other flag here has the same shape of consequence (a `--task-ttl`
     * misspelling means no wall clock at all).
     *
     * No special case for a flag that was RENAMED or MOVED, and no exception for the ones that left for
     * `--doctor`: `--help` lists what exists, and a per-name hint is migration scaffolding that
     * outlives the migration. `--doctor` had one for a day (2026-09-23) and it is deleted with the rest
     * of them (`tracking:tools-and-workers-split`) — an unknown option is this CLI's standing answer to
     * a name that is gone.
     */
    unknown: (arg: string) => {
      if (!arg.startsWith("-")) return true; // a positional: the task
      throw new UsageError(`unknown option ${arg}. Run 'loom --help' for the list.`);
    },
  });
}

/** INFERRED from the spec above, so nothing below can describe a flag set that does not exist. */
export type LoomArgs = ReturnType<typeof parseFlags>;

/** A flag that is a NUMBER on the wire but arrives as a string. */
const num = (v: string | undefined) => v === undefined ? undefined : Number(v);

/** The task time limit's environment form, for a client that can set only the environment. */
export const TASK_TTL_ENV = "LOOM_TASK_TTL";

/**
 * THE TASK TIME LIMIT, as written — `--task-ttl`, else `LOOM_TASK_TTL` — or undefined. ONE parse for every
 * front end: task mode and `loom acp` read the same two names, and `checkFlagValues` refuses a bad value of
 * either.
 */
export function taskTtlRaw(args: LoomArgs): string | undefined {
  return args["task-ttl"] ?? (Deno.env.get(TASK_TTL_ENV)?.trim() || undefined);
}

/**
 * The refusal the ENVIRONMENT form owes, checked only where the limit is READ — CLI task mode and `loom acp`;
 * an interactive `loom` and loombot read no limit from the environment, so a stale variable in a shell
 * profile does not stop them. The OLD NAME is refused, not read: `LOOM_ACP_TTL_SEC` became `LOOM_TASK_TTL`
 * when task mode began to read it too, and a client still setting it would otherwise run with no limit and
 * say nothing. A value must be FINITE as well as positive (the flag's own check, `checkFlagValues`):
 * `Infinity` passes `> 0` and then removes the clock.
 */
export function taskTtlEnvRefusal(args: LoomArgs, who: string): string | undefined {
  if (Deno.env.get("LOOM_ACP_TTL_SEC") !== undefined) {
    return `${who}: LOOM_ACP_TTL_SEC is no longer read — set ${TASK_TTL_ENV} (or pass --task-ttl) instead.`;
  }
  const v = args["task-ttl"] === undefined ? taskTtlRaw(args) : undefined;
  if (v !== undefined && !(Number.isFinite(Number(v)) && Number(v) > 0)) {
    return `${who}: ${TASK_TTL_ENV}=${v} is not a time limit — pass a positive number of seconds.`;
  }
  return undefined;
}

/**
 * PROD MODE: what the environment says, and — when it says nothing — WHICH SHAPE THIS PROGRAM IS.
 *
 * Its own function because the EXTRACTION is the part worth testing and it was a ternary inside an options
 * literal, where nothing could reach it. The rules, and the last one is the one this function went without
 * for as long as an installed artifact has existed:
 *
 *   - **Only the exact string `"1"` enables it.** `LOOM_PROD=0`, `LOOM_PROD=false` and `LOOM_PROD=` all mean
 *     off, which is what someone writing `LOOM_PROD=0` to disable it expects — and a truthiness test would
 *     have turned all three ON. A value that is PRESENT and not `"1"` returns `false` rather than
 *     `undefined`: `LOOM_PROD=0` is a decision someone made, while only silence is "nothing happened".
 *   - **The environment wins in BOTH directions**, so a release can be debugged (`LOOM_PROD=0` on an
 *     installed loombot hands the dev-only control back) and a checkout can be made to behave like a release.
 *   - **SILENCE MEANS THE BUNDLE, and a bundle IS a release.** `BUNDLED` (`loom/root.ts`) is the one test
 *     that tells the two layouts apart, and it is already load-bearing: every runtime file a program reads
 *     is found through it. An installed program is `<root>/loombot.js` run by `bin/loombot` (`tools/package.ts`
 *     `stageBundles`), so `BUNDLED` is true there and false in a checkout — which is the whole of the
 *     dev/release answer, decided by the SHAPE of the thing that is running rather than by a variable
 *     somebody has to remember to export.
 *
 *     **THE BUG THIS RULE REPLACES** (card t20261029-013212-1c76, measured 2026-10-29 on the PUBLISHED
 *     0.3.2 installed from `downloads.loombot.dev`): with no third rule, an installed loombot read as "no
 *     decision" and served the DEV page — TERMINATE LOOMBOT, its `/apis/close` route and all. The session
 *     script it served was 116,480 bytes carrying the control, while the 114,862-byte release half sat
 *     unused in the same artifact. The dev/release CUT was never wrong (`tools/page_build.ts` builds both
 *     halves and the release one is clean); the answer to "is this a release?" was, and it was given by
 *     silence.
 *
 *     A `deno compile`d artifact used to default to prod (`Deno.build.standalone`), and that rule was
 *     deleted because no artifact of that shape ships — true, and it is why the default is keyed on the
 *     shape that DOES: a `deno bundle`, whose own `import.meta.url` says it is one.
 *
 * `bundled` is a parameter rather than a direct read of `BUNDLED` so that both answers are reachable from a
 * test that is itself running out of the checkout: `resolveProd(undefined, true)` is what an installed loombot
 * asks, and it must answer `true`.
 */
export function resolveProd(
  env: string | undefined,
  bundled: boolean = BUNDLED,
): boolean | undefined {
  if (env !== undefined) return env === "1";
  // NOTHING SET: a bundle is a release. A CHECKOUT IS UNCHANGED — `undefined`, so a run that sets nothing
  // keeps exactly the options it always had, and the dev-only control stays a checkout's to show.
  return bundled ? true : undefined;
}

/**
 * The value refusals EVERY door owes: a flag that parses and then names something impossible.
 *
 * Returns the message, or `undefined` when the flags are usable — so the caller owns printing and the
 * exit code, and two doors cannot come to hold different rules about the same flag. `who` is the name of
 * the binary that was typed, because the prefix is the only part of a usage error that differs between
 * `loom` and `loombot` and a reader has to know which command refused.
 *
 * Only flags whose bad values are the same bad values everywhere. `--provider` is NOT here: `loom`
 * requires it and says so in its own words, while `loombot` has no such flag at all any more (the model is
 * configured in the panel, which writes `~/.loom/config.json`), so the remedy differs and each door
 * prints its own.
 */
export function checkFlagValues(args: LoomArgs, who: string): string | undefined {
  // `--task-ttl 0` is REFUSED, not honoured as "no limit". `rollout.ts` guards its clock with
  // `if (ttl && Number.isFinite(ttl))`, and 0 is falsy — so it fell through to an unbounded
  // `await root.done`. Measured: a task-mode run with a wedged turn and `--task-ttl 0` was still alive
  // at 20s with no clock at all, and would have run forever.
  //
  // That is the exact opposite of what this flag promises. Its own `--help` text calls it "the ONLY
  // bound the harness has" and `loom-hq/docs/runner.md` repeats it in bold, so a value that silently removes
  // the bound is a documentation lie rather than an escape hatch — and it removes it on the UNATTENDED
  // path, where nobody is watching. Interactive has no TTL by design because you are sitting there; a
  // gym trial has nobody, and this is where a hung run burns a container until an outer harness kills it.
  //
  // Refused rather than clamped: someone who types 0 means something, and quietly substituting an hour
  // would be a different run than they asked for. Someone who genuinely wants effectively-no-limit can
  // pass a large number and SEE that they did.
  //
  // Only 0 is checked here, and the reason is measured rather than assumed: a negative never reaches a
  // clock at all, because `parseArgs` reads `--task-ttl -5` as the flag followed by an unknown option
  // `-5` and `main` already refuses that with exit 2. I first wrote that a negative "fires the timer
  // immediately, which is a bound" — plausible, and not what happens.
  if (args["task-ttl"] !== undefined && num(args["task-ttl"]) === 0) {
    return (
      `${who}: --task-ttl 0 is not a way to say 'no limit'. Omit the flag for the default ` +
      `(${DEFAULT_TTL_SEC}s in task mode, none interactive), or pass the seconds you want, e.g. ` +
      `--task-ttl 3600.`
    );
  }

  // `--max-context 0` is REFUSED, and so is a negative or a non-number, because there is no value of
  // this flag left that turns compaction off. 0 used to, by falling through `?? 0` deep inside the agent
  // — so the flag carried a mode nothing at the call site named, and any door that forgot the option got
  // that mode by accident (audit item 9; `loombot` was shipping it). Compaction is what keeps a long run
  // alive: without it a run does not go faster, it dies at the provider's context limit, and a
  // context-length error is not transient so no retry can save the session.
  //
  // Refused rather than clamped to `DEFAULT_MAX_CONTEXT`, on the `--task-ttl 0` precedent above:
  // somebody who types 0 means something, and handing them a 200K window instead is a different run
  // than they asked for. Somebody who wants compaction to be effectively unreachable passes a large
  // number and SEES that they did.
  //
  // Unlike `--task-ttl`, the NEGATIVE case is reachable here: `--max-context=-5` is a single argv word,
  // so parseArgs reads `-5` as this flag's value rather than as an unknown option. `Number.isFinite`
  // covers the third form, `--max-context abc`, which arrives as NaN — and NaN is the worst of the
  // three, because every threshold comparison against it is false and compaction is off again, by a
  // route no message would have named.
  // NOT A NUMBER AT ALL — `--task-ttl 10m`, `--max-processes lots` — is refused for every numeric flag,
  // because `Number()` makes it NaN and NaN reaches each consumer as a different silent mode: the TTL guard
  // `if (ttl && Number.isFinite(ttl))` in `rollout.ts` is false, so `--task-ttl 10m` removed the clock
  // exactly as `0` did; a NaN process budget passed agent.ts's `procFree < 1` (unlimited repls) and failed
  // rollout.ts's `procFree >= cost` (no workers ever); a NaN `--max-tokens` went to Bedrock as the cap.
  // A negative is refused on the same grounds: none of these has a meaning below zero.
  for (
    const flag of [
      "task-ttl",
      "max-tokens",
      "max-processes",
      "max-inline-imgs",
    ] as const
  ) {
    const raw = args[flag];
    if (raw === undefined) continue;
    const n = num(raw);
    if (n === undefined || !Number.isFinite(n) || n < 0 || String(raw).trim() === "") {
      return `${who}: --${flag} ${JSON.stringify(raw)} is not a number of ${
        flag === "task-ttl" ? "seconds" : flag === "max-tokens" ? "tokens" : "items"
      } — pass a plain non-negative number (e.g. --${flag} ${flag === "task-ttl" ? "3600" : "8"}).`;
    }
  }

  const ctxWindow = num(args["max-context"]);
  if (ctxWindow !== undefined && !(Number.isFinite(ctxWindow) && ctxWindow > 0)) {
    return (
      `${who}: --max-context ${args["max-context"]} is not a window. Pass a positive number of ` +
      `tokens, e.g. --max-context 1000000, or omit the flag for the default (${DEFAULT_MAX_CONTEXT}).`
    );
  }
  return undefined;
}

/**
 * Everything a flag decides about an AGENT, ready to spread into `SessionOptions`.
 *
 * `provider` is optional HERE, and each door resolves it in the same order — this flag, else the default
 * in `~/.loom/config.json` — and then refuses in its OWN words when neither exists: `loom` cannot run
 * without a model, while `loombot` serves the page so the model can be set there (`loombot/provider_api.ts`
 * is that surface). It stopped being "optional here and required there" when loombot learned to boot
 * with nothing configured (2026-10-03).
 */
export type AgentFlags =
  & Omit<SessionOptions, "workdir" | "task" | "sessionFile" | "mode" | "provider">
  & {
    provider?: string;
  };

/**
 * Flags -> the knobs an AGENT runs with. A MAPPING, so it is one function rather than forty lines inside
 * a loop — and the ONLY place a flag becomes a session knob, so a new flag has one home and both doors
 * get it at once.
 *
 * Everything interesting about it is per-field and commented per-field. What a CALLER still owes is the
 * four things a flag cannot say: the workdir, the task, the session file and the mode.
 */
export function agentOptions(
  args: LoomArgs,
  /**
   * THE ENTRY `--provider` (or the file's `default`) resolved to, when there is one. Optional because a
   * door may have no entry at all (a built-in kind in the file's `default`, an unconfigured loombot) and
   * because `loombot` calls this with the flags alone - the two numbers below then fall back exactly as
   * they did before, so nothing that did not pass an entry changes behaviour.
   */
  entry?: { maxContext?: number; maxTokens?: number },
  /**
   * WHAT A RELATIVE PATH IN THESE FLAGS RESOLVES AGAINST — an argument rather than a `Deno.cwd()`
   * read inside, so a caller that HAS the directory can hand it over instead of moving a process
   * global. PRODUCTION PASSES NOTHING, so this is `Deno.cwd()` exactly as before; `loombot`'s parser
   * passes one because `Deno.cwd()` is shared by every file of a `deno test --parallel` run (they
   * share ONE process), which left a test no way to say what a relative `--add-dir` means except by
   * chdir'ing its neighbours.
   */
  cwd: string = Deno.cwd(),
): AgentFlags {
  return {
    // Whatever was asked for, or nothing: the door that requires a model says so in its own words.
    provider: args.provider,
    ...(args["provider-key"] ? { providerKey: args["provider-key"] } : {}),
    // No `mcp` field, and no discovery: a server exists when the agent names its command
    // (`startWorker.mcp`). `<entry>/mcp.json` was deleted 2026-09-17 — a library entry names
    // its server in prose now, which is what an agent reads anyway.
    // THE USER LIBRARY (2026-10-05) - what `--library` names, replacing `~/.loom/library` rather than
    // being read beside it. Resolved here so the prompt, the repl's `loom.libraries` and the write grant
    // all carry the same absolute path: a relative one would be read against the harness's cwd and
    // granted against the repl's, which differ.
    libraryDir: args.library ? resolve(cwd, args.library) : undefined,
    // Resolved HERE for the same reason `--library` is: a relative path would be read against the
    // harness's cwd and granted against the repl's, and those differ.
    addDirs: (args["add-dir"] ?? []).map((d) => resolve(cwd, d)),
    maxProcesses: num(args["max-processes"]),
    // No step budget anywhere. `--max-steps` went first, because it could only ever bound the ROOT's
    // own turns and so named a tree-wide limit it did not have; the per-child `maxSteps` option went
    // with it, because in 118 measured eval runs no agent ever passed one and its only remaining
    // callers were tests working around a shared test fixture. TIME is now the single bounding
    // concept for the whole tree: `--task-ttl` here, and `{ttlSec}` on a spawn.
    rolloutTtlSec: num(args["task-ttl"]),
    maxInlineImages: num(args["max-inline-imgs"]),
    // THE FLAG, THEN THE ENTRY, THEN THE ADAPTER'S OWN DEFAULT (2026-10-05): both numbers are properties
    // of a MODEL, so the entry that names the model may carry them, and the flag overrides for one run.
    // Omission stays the only thing defaulted - a value that is present has already been checked positive.
    maxTokens: num(args["max-tokens"]) ?? entry?.maxTokens,
    // OMISSION is the only thing defaulted: a value that is present has already been checked for
    // being positive by `checkFlagValues` above, and 0 no longer means anything. Compaction is not optional —
    // a run that dies at the provider's context limit is strictly worse than one that pauses to
    // summarise, and there is no flag for "die instead".
    maxContext: num(args["max-context"]) ?? entry?.maxContext ?? DEFAULT_MAX_CONTEXT,
    allowSh: args["repl-sh"],
    prod: resolveProd(Deno.env.get("LOOM_PROD")),
  };
}
