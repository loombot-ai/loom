// AgentWorker — a worker with an LLM loop. Five native tools, forever: the surface
// does not grow with tools, repls or workers (loom-design §4).
//
// All output goes ONE way: whatever its repls produce lands in this worker's OWN
// input queue as `output` messages, and an exec's tool result carries only metadata.
// So there is one buffer here, not two — the public one its parent drains at handoff.
import type { ChatMessage, Provider, ToolCall, UnparsedArguments } from "../providers/types.ts";
import {
  announceReasoningRetry,
  REASONING_RETRIES,
  ReasoningOnlyTurn,
  turnBoundMs,
  withTurnDeadline,
} from "../providers/retry.ts";
import { makeProvider } from "../providers/factory.ts";
import { ContentRefusal, ProviderRejection, refusalNotice } from "../providers/rejection.ts";
import { attachmentsInTranscript } from "../providers/attachment_cap.ts";
import { describeLoss, quoteProvider, rewrites, sinceAccepted } from "../refused_turn.ts";
import { estimateTokens } from "../estimate.ts";
// THE MASK ON THE WAY OUT: what a person registered in `~/.loom/pii.json` never reaches a provider.
import { PII_KEYS_VAR, piiAgentNames, piiEnv, piiMaskMessage, piiPath } from "../pii.ts";
import { homeOf } from "../home.ts";

/**
 * How often to nudge the observer while a provider call is open.
 *
 * Only the elapsed-seconds display depends on it, so this is "often enough that a number counting
 * seconds is not visibly wrong" and no finer — each tick is a re-render of one row.
 */
const PROGRESS_TICK_MS = 1000;
/**
 * How many COMPACTIONS for requests refused as too long, in a row (`AgentWorker.#repair`), before the turn
 * fails with the provider's own words. Counted apart from the REWRITES, which are bounded by what they are:
 * one of what the refused request added, one of the whole history, each at most once in a row. A
 * compaction must not use up a rewrite: a too-long refusal followed by one about an old picture needs the
 * compaction AND the whole-history rewrite. Two, because a second compaction is what a summary that came
 * out too long needs; a third would cut a history that two cuts did not bring under the limit. Reset
 * whenever a request is accepted.
 *
 * Measured without any cap (two benchmark runs, 2026-12): 5,347 and 5,309 refusals in 1,800 s each, every
 * one "repaired".
 */
const MAX_COMPACTIONS = 2;
import { join, resolve } from "@std/path";
import { AGENT_LOG, replLogDir, traceDirOf } from "../layout.ts";
import { TraceFile, UsageLog } from "../traces.ts";
import { readScope, Repl } from "../repl/repl.ts";
// The ONE error a tool call must not swallow: a repl that cannot be spawned at all is a fault of the
// installation, not an answer to this call - see the rethrow in `repl_run` below.
import { ReplUnavailableError } from "../deno_cli.ts";
import type { SendScope } from "../blocks.ts";
import { DEFAULT_MAX_INLINE_IMAGES } from "./output.ts";
import { Worker, type WorkerInit } from "./worker.ts";
import type { ProcScan } from "../proctree.ts";
import { settleAll } from "../teardown.ts";
import type { ContentBlock, Message, Progress, ToolSpec, WorkerInfo } from "./types.ts";
import type { Author } from "../provenance.ts";
import { applyCompaction, fitSummary, safeCut, summaryCap, tailCut } from "../compact.ts";
import { captureSegment, captureSessionName, type Sink } from "../trace_upload.ts";
import { compressFinal, inRunFolder } from "../run_gzip.ts";
import { runFolderOf } from "../segments.ts";
import { type CompactorWorker, runCompaction, type SpawnCompactor } from "./compactor.ts";
import { z } from "zod";
import { NATIVE_TOOL_NAMES, splitSchema } from "../toolschema.ts";
// ONE WORDING FOR ONE FACT: `SH_CMD` is also what `help(sh)` prints. The alternative was what this file
// had — a paraphrase of `sh`'s own `cmd` — and two paraphrases cannot drift visibly, which is the failure
// mode the whole card is about.
import { SH_CMD } from "../repl/verbspecs.ts";
import { verbNames } from "../repl/verbs.ts";

// THE SYSTEM PROMPT — `buildSystem` and the capability-gated sections — lives in
// `system_prompt.ts`; see its header for why that is a seam. Re-exported here because this module's
// surface is unchanged by the move: everything that imported `buildSystem` or `Caps` from `agent.ts`
// still does.
//
// The per-tool prose did NOT move and must not: a native tool's agent-facing words live in its own
// `.describe()` below, beside the handler that reads its arguments.
import { buildSystem, type Caps, type FrontEnd } from "./system_prompt.ts";

/** The compaction clock, 180 s — MEASURED, see its use in `#maybeCompact`'s fork (`ttlSec`). */
export const COMPACTION_TTL_MS = 180_000;

/**
 * HOW LONG A RUN'S END WAITS FOR ITS LAST UPLOAD: 5 s.
 *
 * The compaction seam awaits its upload UNBOUNDEDLY, and says why (a compaction that dropped its object
 * whenever the store was slow would lose exactly the archive that compaction wrote). A run's end cannot
 * afford that, because the same await sits in front of a person's Stop and a session being deleted — and
 * a measured session teardown is MILLISECONDS (4-35 ms per worker), so 5 s is a hundred times the tree's
 * own cost and still under what anybody notices a quit costing.
 *
 * WHAT EXPIRES WITH IT. The segment, and nothing else: the trace stays on disk, the run ends, the teardown
 * runs, and one line in the agent's `handoff.log` names the file that was not stored. The wait is bounded,
 * not the request — a PUT already in flight is not aborted, so a slow store can still land the object
 * after the line says the segment was missed.
 */
export const END_OF_RUN_UPLOAD_MS = 5_000;
export { buildSystem, type Caps };

/**
 * The repl a tool means when it names none.
 *
 * A helper rather than a line in each handler, because bare `name` resolves to the DOM global
 * `window.name` — a string — so dropping this default COMPILED and silently named every repl "".
 * Four promotion tests caught it; `deno check` could not.
 */
function replName(named?: string): string {
  return typeof named === "string" && named ? named : DEFAULT_REPL;
}

/**
 * The one-line NAME of a failed exec, for the tool result's `meta.error`.
 *
 * `error` is a STRING here, not an `Error`: `Repl.run` returns the exec's error already rendered for
 * the agent (`repl.ts` `#error`), so there is no `.name`/`.message` to read off it. What each of the
 * renderings puts on the FIRST line is exactly the name and the message — a throw arrives as `e.stack`,
 * whose first line is V8's own `Name: message`; a parse failure (`syntaxReport`) and an unserialisable
 * return (`valueError`) are reports whose leading line is the summary; and `repl died` is one line to
 * begin with (`valueError` is one line to begin with too, so all of that prose survives).
 *
 * One line and NO STACK, on purpose: the whole of it is PROMOTED as the `[loom] repl:<name>` message,
 * which stays the faithful record. This field exists so the tool RESULT is self-describing without a
 * reader joining two records by timestamp. A multi-line `Error.message` keeps its first line only
 * HERE, for that same reason — the promoted message has every line of it.
 */
function errorLine(error: string): string {
  return error.split("\n", 1)[0].trim();
}

/**
 * WHAT A FAILED ATTEMPT ADDS TO ITS `usage.jsonl` LINE: `httpStatus` when the failure carried one,
 * `error` (the class) and `reason` (its first line, cut short) always.
 *
 * Both, not either. A 400 from Bedrock arrives as a `ProviderRejection` whose `status` is the number, and a
 * fired deadline arrives as a `TurnDeadlineError` with no number at all — a harness grouping errors by
 * status alone would file every deadline under "no status", and one grouping by class alone could not tell
 * a 400 from a 502. `reason` is cut because it is written once per attempt and re-read by a script: it is
 * there to say WHAT happened, not to carry a stack.
 */
function usageFailure(e: unknown): { httpStatus?: number; error: string; reason: string } {
  const status = (e as { status?: unknown })?.status;
  const httpStatus = typeof status === "number" && Number.isFinite(status) ? status : undefined;
  const error = e instanceof Error ? e.name : typeof e;
  const reason = errorLine(e instanceof Error ? e.message : String(e)).slice(0, 200);
  return { ...(httpStatus !== undefined ? { httpStatus } : {}), error, reason };
}

/** A handler's way to answer the call it was given — see `#replyFor`. */
type Reply = (text: string, blocks?: ContentBlock[], meta?: Record<string, unknown>) => ChatMessage;

/** The repl you get when you name none. `default`, not `repl`, so the rendered header reads
 * `repl:default` rather than the stuttering `repl:repl`. */
const DEFAULT_REPL = "default";

/**
 * The longest `wait` may park for. Ten minutes, and it is also the DEFAULT.
 *
 * A schedule would be the wrong shape: the call returns the moment anything actionable arrives, so
 * the number is only the backstop for "nothing ever came". Making the default anything smaller would
 * mean an agent waiting on a slow child pays a provider call per interval to say "still waiting" —
 * which is the polling this exists to remove.
 */
const MAX_WAIT_SEC = 600;

/**
 * `procs_free` BELOW this — and only then — the metadata line also says how much of what is spent is
 * PARKED.
 *
 * The two questions a running-out budget raises are "is there room" and "what would make room", and
 * they have OPPOSITE answers: `procs_free: 0` while the machine works means WAIT, and `procs_free: 0`
 * with nothing working means RECLAIM. One number answered both, so it answered neither. Measured
 * 2026-10-21: `procs_free: 0` refused every new worker for hours while TWENTY-ONE finished agents sat
 * idle holding slots at 97-99% context, seven of them from earlier sessions and never stopped.
 * Stopping them took `procs_free` from 0 to 21 — the machine had been idle the whole time.
 *
 * A THRESHOLD rather than a field on every result, which is the half of the old decision that stands
 * (see the comment at the meta object below): the count is a per-exec cost on EVERY result, and the
 * common result has nothing to say here. Below the threshold, the result that is about to refuse
 * something is exactly the result that should explain why.
 */
export const PARKED_REPORT_BELOW_FREE = 3;

/**
 * How long a worker must have been idle before its slots count as PARKED.
 *
 * Idle is `status === "idle"` — nothing in its subtree can progress without new input — so the number
 * is a grace period, not a diagnosis: a child that has just reported is about to be given its next
 * instruction, and counting it would make every delegation look like a leak for a moment.
 *
 * TWO MINUTES, and the reason it can be this short is the status test beside it. `quietForSec` alone
 * would NOT be safe: it measures since the last HANDOFF, and an agent doing two hours of reading
 * between reports measures as two hours quiet while working (measured 2026-10-19 — the record says so
 * because the mistake cost a sub-agent its work). `idle` is what excludes that case; this only has to
 * outlast a turn boundary.
 */
export const PARKED_IDLE_SEC = 120;

/**
 * One worker's claim on the process budget, reduced to the four facts that decide whether it is parked.
 *
 * A plain shape rather than a `Worker`, because the count is arithmetic and a test of it must not have
 * to spawn anything: the state is numbers here, so a test constructs a parked agent, a parked shell and
 * a live one out of literals.
 */
export interface ParkedClaim {
  /** Its WHOLE reserved budget — what stopping it hands back, per `Worker.procSpent`'s one summation. */
  slots: number;
  /** Nothing under it can progress without new input, i.e. it will sit there until somebody acts. */
  idle: boolean;
  /** Seconds since it last handed off; `undefined` before its first, where "how long quiet" has no meaning. */
  quietForSec?: number;
  /** `true` once it has finished AND been stopped. */
  terminal: boolean;
}

/**
 * The slots held by workers that will not move again on their own.
 *
 * THREE EXCLUSIONS, each one a case that would otherwise report a reclaimable slot that is not one:
 *
 * - **`terminal`** — its budget is ALREADY back (`Worker.procSpent` skips a terminal child), so it
 *   cannot be part of a low `procs_free` and counting it would name a reclaim that buys nothing.
 *   The twenty-one agents above were not terminal: a worker that has reported is still `parked` or
 *   `idle` and still holding, which is exactly why stopping them freed the budget.
 * - **not `idle`** — `running`/`thinking`/`waiting` is somebody working, and `parked` is a worker whose
 *   DESCENDANTS are working. Both must read as WAIT, not RECLAIM.
 * - **quiet for less than `PARKED_IDLE_SEC`** — see the constant; it is the turn-boundary grace.
 */
export function countParkedSlots(claims: ParkedClaim[]): number {
  let n = 0;
  for (const c of claims) {
    if (c.terminal || !c.idle) continue;
    if (c.quietForSec === undefined || c.quietForSec < PARKED_IDLE_SEC) continue;
    n += c.slots;
  }
  return n;
}

/**
 * The field, or nothing at all — the WHOLE of the cost decision, in one place a test can pin both ways.
 *
 * `0` is still emitted below the threshold, deliberately: "nothing is parked" is the answer to "what
 * would make room" when the answer is "nothing — the slots are your own repls", and omitting the field
 * there would leave a reader unable to tell that from a run that never counted.
 */
export function parkedMeta(procFree: number, parked: number): { procs_parked?: number } {
  return procFree < PARKED_REPORT_BELOW_FREE ? { procs_parked: parked } : {};
}

/**
 * The native surface, DECLARED. A schema says what a tool is, what it returns and when — the prose
 * prompt then carries only what no single tool owns (the capability wordings, the `[loom]` boundary,
 * the process budget, the stop condition), and technique lives in the library.
 *
 * Why here rather than in prose: a schema is the declaration that travels WITH the call, both
 * providers forward `description` verbatim (bedrock into `toolSpec`, openai as the function object),
 * and it cannot drift from the argument list beside it. Saying the same thing in prose as well is how
 * this file ended up describing `repl_run`'s value contract three times — schema, prompt and root
 * entry — with the schema copy the one that went stale.
 *
 * Constant for the whole rollout, so the request prefix does not move: schemas travel in their own
 * field (`toolConfig` / `tools`), separate from the cached `system` block.
 */
/**
 * A native tool as the PROVIDER wire wants it — not a `ToolSpec`, which is the repl's shape.
 *
 * The two are different on purpose: a `ToolSpec` names a `server` and carries `inputSchema`, because it
 * describes something callable from JavaScript. A native tool is never callable from JS; it is a
 * function declaration sent with every request, and `parameters` is the field openai takes verbatim and
 * bedrock maps to `inputSchema.json`.
 */
interface NativeSchema {
  name: string;
  description: string;
  // deno-lint-ignore no-explicit-any
  parameters: any;
}

/**
 * The five native tools, declared ONCE as Zod schemas.
 *
 * One object is three things that used to be three: the JSON Schema the provider is sent
 * (`z.toJSONSchema`), the TypeScript type the handler destructures (`z.infer`), and the runtime check
 * the arguments pass on the way in. They cannot disagree, because there is nothing to keep in step.
 *
 * This replaced `deno doc` on this module's own source, which derived the same schema from the handler
 * methods' argument types and JSDoc. That worked, and its cost was the reason to stop: reading your own
 * source at runtime means a subprocess per process (~35ms), no `deno compile`, and — the part that
 * mattered — NO VALIDATION. The derived schema was a description of the wire, never a check on it, so a
 * non-number `seconds` silently became the ten-minute ceiling and a non-string `name` silently became
 * `default`.
 *
 * The agent-facing prose therefore lives in `.describe()` rather than in JSDoc, and it is the ONLY place
 * it lives. JSDoc on these methods is now maintainer prose like any other comment. **This is the one
 * exception to the repo's rule that JSDoc is agent-facing** — tools mounted from a library entry keep that rule, since a
 * file the agent wrote must not need a dependency to document three functions.
 */
const NAME_ARG = z.string().optional().describe(
  `Repl name; defaults to '${DEFAULT_REPL}'. It is how you address a repl and how results are labelled.`,
);

/**
 * The two lists of native tool names exist separately because the repl child cannot import this
 * module — its top-level stdin loop would run — and the hint that explains `repl_list is not defined`
 * needs the names inside the sandbox. `satisfies` is what keeps the copy honest: a tool added here and
 * not to `NATIVE_TOOL_NAMES` (or the reverse) is a `deno check` failure rather than a test failure.
 * Falsified both ways — an extra key is TS2353, a missing one TS1360 — and it does NOT widen the value,
 * so the `z.infer` below still narrows to each tool's own shape.
 *
 * Still exported, for the tests that read the declared surface rather than the wire form. Nothing
 * imports it to CALL a tool: dispatch is `#dispatch` below, which the type system already ties to
 * these keys.
 */
export const NATIVE_ARGS = {
  repl_run: z.object({
    code: z.string().describe("JavaScript to run."),
    // The name and the wording are Xiaohu's (2026-10-19): a STRING parameter, not a map, because a
    // string's rendering is attested in both tool-call template families on this machine (a bare
    // parameter in Claude's, a JSON string in Qwen's and Mistral's), and because the payload never
    // has to be written as part of the JS literal that `code` IS - which is the measured failure.
    // `literal` and not `env`/`text`/`payload` for TWO reasons, both in the card: it is rare as a
    // local name (declaring it anyway is a PARSE error, so a common one would break ordinary
    // bodies) and it does not collide with `Deno.env` or with the mounted `tools.payload`.
    literal: z.string().optional().describe(
      "A text payload the body reads as `literal`: the bytes arrive byte-identical, never escaped and never parsed. Use it for anything awkward inside `code` — a quote, a backtick, `${...}`, a newline — so the text never passes through a JavaScript string literal, which is where payloads break. Two traps: do NOT declare `literal` in the body (a redeclaration is a PARSE error, before anything runs), and it is PER CALL — `globalThis.x = literal` keeps it. A MISSING one hands the body `undefined`, so `literal.split(...)` fails with `Cannot read properties of undefined` — an error that names the METHOD, not the argument you forgot. THE COMMONEST USE IS WRITING A FILE, and it is worth seeing once: send the whole text as \`literal\`, and a body of \`await Deno.writeTextFile('notes.md', literal)\` writes it. The text never appears inside the JavaScript, so a backtick, a quote or a template interpolation in it cannot break the call. The same shape serves a commit message, a card body, a sub-agent brief, and a schema you are quoting back.",
    ),
    name: NAME_ARG,
    // THE NAMES OF PII VALUES THIS CALL MAY USE, as environment variables of the repl's child: a value a
    // person flagged `agent: true` in the private-info page, injected as `LOOM_PI_<name>=value` for this
    // exec. The body reads it with `Deno.env.get("LOOM_PI_<name>")` and `sh` with `$LOOM_PI_<name>` - the
    // prefix is what `mustScrub` already drops from any process the agent starts (`LOOM_`). It works on ANY
    // repl, a running one included: the value rides the exec, so a value the person changed since the repl
    // started is the new one. `LOOM_PI` (in the repl's environment) is how the agent reads WHICH names
    // it may ask for; an unknown, unflagged or non-variable name is a refusal.
    pii: z.array(z.string()).optional().describe(
      'PII value names this repl may read as environment variables for this call, each as `LOOM_PI_<name>` ($LOOM_PI_<name> in sh, Deno.env.get("LOOM_PI_<name>") in the body). `LOOM_PI` lists the names you may ask for. Each call that names a value gets its current value. Masking covers what is sent to the provider only: a value you print or return is written in the clear to the repl log.',
    ),
    create: z.boolean().optional().describe(
      `Start a NEW process under this name. Omit \`name\` and you get the '${DEFAULT_REPL}' repl, which is always there and never needs this — that is the normal way to run code. A NAME means you are asking for a SEPARATE namespace and you own its life: pass this to start it, and again after it was stopped or its process died, because in both cases the variables are gone.`,
    ),
  }).describe(
    `Run code in a persistent repl: \`code\` is the BODY OF AN ASYNC FUNCTION, so \`await\` works at the top level and the value you \`return\` is this call's result. Deno, and PLAIN JAVASCRIPT — TypeScript type syntax is a SyntaxError. Relative paths resolve against your workdir. To FIND something in code or a library, \`await search(...)\` — no shell, so no quoting. What it takes, the \
row shape it returns and what it skips are printed in your prompt, and \`help(search)\` renders the same text.

ASYNCHRONOUS: either the value is this call's result, or the code KEEPS GOING in the background and its value reaches you later as a \`[loom] repl:<name>\` message. Either way the value reaches you exactly once.

A payload whose text is awkward inside \`code\` goes in \`literal\` — its own description says what it is for and what a missing one does.\n\nNothing is echoed: \`return\` a value or you see nothing. \`console.log\` goes to the repl's log file, never to you, and the result says how many lines went there. ONE value per call, delivered when the body ends: a string, number, boolean, null, a plain object/array, or a list of those — and an Attachment anywhere in it, which is what \`read(path)\` returns for a file whose bytes are an image (PNG/JPEG/GIF/WEBP) or a document (PDF, CSV, DOC/DOCX, XLS/XLSX, HTML, TXT, MD). An Attachment puts that file in front of YOU, or of a child; ![alt](path) in your reply puts it in front of the HUMAN, and putting a file on the HUMAN's screen to read or edit is the File Viewer's job, not \`read\`'s. An \`undefined\` field is dropped (\`null\` in an array) and a Date becomes its ISO string, which \`[meta]\` reports as \`coerced\`; anything else throws, naming what it choked on.

Large output is CAPPED, not refused: about 8 KB survives as a head+tail preview, with a marker naming the \
lines and bytes dropped and the log file holding the rest — a file your own repl can \`read()\`.

The LAST line of every result is loom's metadata about the call, never part of your value: \`[meta] {"elapsed_ms":273,"procs_free":7,"returned":true}\`. \`logged\` counts the lines that went to the log, and \`message\` says why there is no value here.

A body can be one line, and that is the whole of it: \`return await read("src/dates.py");\``,
  ),

  repl_sh: z.object({
    // The facts are `SH_CMD` (verbspecs.ts) — the same string `help(sh)` prints, because it is the same
    // `/bin/sh -c` underneath and a second phrasing here could only disagree with that one in silence.
    cmd: z.string().describe(SH_CMD),

    name: NAME_ARG,
    // THE SAME `pii` AS `repl_run` (it hands the call to `repl_run`), on any repl, each call.
    pii: z.array(z.string()).optional().describe(
      "PII value names this call may read as environment variables for this call - the same as `repl_run`'s `pii` (each as `LOOM_PI_<name>`), and the same `LOOM_PI` list of names you may ask for.",
    ),
    create: z.boolean().optional().describe(
      "Start a NEW repl under this name — same rule as `repl_run`, since it is the same repl.",
    ),
    // NOT on `repl_run`, deliberately, and the asymmetry is the point. There is no per-exec abort:
    // `repl.ts:592` says "Only the agent kills, via close()", so a timeout on `repl_run` could only
    // kill the WHOLE repl and every `x = 1` global with it. Same word, same position, blast radius
    // differing by everything — which is the shape this repo has spent a day removing. The command
    // case is covered here; arbitrary JS that hangs is what `repl_stop` is for.
    killAfterSec: z.number().optional().describe(
      "Seconds, after which the COMMAND is killed — the shell and every process it started, not just the shell; the repl and its variables survive. A bounded command OWNS everything it starts: what it backgrounds is killed when it ends, on time or not (without this, a background job runs until the repl stops; for a lasting server or watcher use startWorker.shell). The run's end stops every repl and every job it started, nohup or not. No default: nothing else stops a command. You get whatever it printed before the kill, plus `[killed after Ns]`.",
    ),
  }).describe(
    `Run a shell command line in the repl, returning its output AS TEXT — stderr appended, \`[exit N]\` on failure.

Use it whenever the turn is just a command: no JS wrapper, and no escaping a regex or a quoted path through JavaScript AND JSON. \
**Its point is that the command never passes through JavaScript at all**: nothing in it is \
quoted, escaped or paren-balanced by you — which is exactly what assembling a shell line inside \
\`repl_run\` asks of every \`$\`, nested quote and pipe.

Each command is its own subprocess, so \`cd\` and \`export\` last one call — chain with \`&&\`. Output is capped like \`repl_run\`'s (and ends with the same \`[meta] {...}\` line), so pipe to \`head\` or \`tail\` when you only want part of it. Use \`repl_run\` when you need \`sh()\`'s \`{code, stdout, stderr}\` in JavaScript, or two commands at once.

    grep -rn "parse_dates" src/`,
  ),
  // NO `file_write`: writing a file is `repl_run`'s `literal` argument, and reading one is `read` (Xiaohu's
  // call, card t20261019-151158-4da5). A third door would be a second way to do it, with its own schema to
  // keep true.
  repl_stop: z.object({ name: NAME_ARG }).describe(
    `Kill a repl, discarding its variables. The workdir is untouched, and it works on a wedged or busy one. A NAMED repl then holds nothing, so restarting it is \`repl_run\` with \`create: true\`; '${DEFAULT_REPL}' comes back on the next exec, since it is the repl you get by not asking for one.`,
  ),

  wait: z.object({
    seconds: z.number().optional().describe(
      `How long to wait at most (default and max ${MAX_WAIT_SEC}).`,
    ),
  }).describe(
    `Wait for a background task to finish — a queued message, a child reporting, or the value of a \`repl_run\` still running. Returns as soon as one arrives. Waiting costs nothing and does not end your turn, so never poll.

\`wait()\` is the same as \`wait(${MAX_WAIT_SEC})\`: omitting the argument is not a different kind of wait. \`seconds\` is a maximum, not a fixed delay — anything arriving sooner returns sooner, and nothing promises the full duration elapses. Max ${MAX_WAIT_SEC}s.`,
  ),

  repl_list: z.object({}).describe(
    "Your repls: name, whether code is still running in each, how long it has been idle, and its log FOLDER — `stdout` holds every console.log line, `stderr` the real stderr, both readable with ordinary code. This is how you answer 'what is happening' with facts instead of guessing.",
  ),
} as const satisfies Record<typeof NATIVE_TOOL_NAMES[number], z.ZodObject>;

/** A native tool name. The handler table is keyed by this, so a schema with no handler is a type error. */
type Native = keyof typeof NATIVE_ARGS;

/** What a handler receives: the PARSED arguments, so its type and its check are the same declaration. */
type Args<K extends Native> = z.infer<typeof NATIVE_ARGS[K]>;

/**
 * The provider wire form, computed once.
 *
 * `splitSchema` does the stripping and the lifting, and is shared with the repl's own specs so the two
 * cannot disagree about the shape — see `toolschema.ts` for why each is done.
 */
let wireSchemas: NativeSchema[] | undefined;
function nativeSchemas(): NativeSchema[] {
  return wireSchemas ??= Object.entries(NATIVE_ARGS).map(([name, args]) => {
    const { description, schema } = splitSchema(z.toJSONSchema(args) as Record<string, unknown>);
    return { name, description, parameters: schema };
  });
}

/** The schemas, for tests that check the declared surface rather than the prose. */
export function toolSchemas(): NativeSchema[] {
  return nativeSchemas();
}

/** What the model reads before the opening's calls (`AgentWorker.#opening`). */
const OPENING_NOTE =
  "[loom] Before the first message, loom ran the calls below in your repl to set this session up. Their " +
  "results are real, and what they started is yours, as if you had started it.";

interface AgentWorkerInit extends WorkerInit {
  task: string;
  /** Attachments that ride with `task`, already built by the bridge from the SPAWNER's grants. */
  taskBlocks?: ContentBlock[];
  /** My FIRST read is `read(true)`, as after an interrupt: a push before the user's first message waits for it.
   * Set by `Rollout.start` for a root with no task, so a push before the first message starts no turn. */
  firstReadAwaitsUser?: boolean;
  /** `repl_run` bodies the harness runs as ONE turn before my first message (`#opening`). */
  opening?: string[];
  /** MY provider — the root's, or the one my spawn named (`Rollout.#childModel`). FIXED FOR MY LIFE EXCEPT AT A
   * TURN BOUNDARY (Xiaohu, 2026-10-11): `setPendingModel` lets my owner hand me a different model, and I adopt
   * it at the top of my next turn, where nothing is in flight. So a window and a cache CAN change under my
   * transcript now - the old rule was "they never do", which is no longer true - but never during a call, and
   * never mid-turn. `providerSpec` below moves with it, because a label that named the old model would make
   * the run report and the turn lines say something the provider did not do. */
  provider: Provider;
  /** The spec `provider` was built from, as a label: my `meta.json`, my turn lines and my spawn report
   * name it. Absent only where a test builds an agent by hand. */
  providerSpec?: string;

  /**
   * Build a provider from a spec - the ROLLOUT own `#providerFor`, so a model adopted mid-session comes through
   * the same door the root and every child did, sharing one instance per spec per session. Absent on a
   * hand-built agent (tests), where the factory is called directly.
   */
  providerFor?: (spec: string) => Promise<Provider>;
  /**
   * WHERE UPLOADED TRACE SEGMENTS GO (`../trace_upload.ts`), when the workdir has consented.
   *
   * ABSENT IS THE STATE OF THIS MACHINE, and it means nothing is ever sent however a consent record
   * reads: the transport half is a card of its own, so nothing constructs a sink yet. INJECTED rather
   * than looked up - no default, no registry, no environment variable - because a lookup would be this
   * file deciding where a person's traces go, and that decision is not this file's to make.
   */
  traceSink?: Sink;
  /**
   * THE FOLDER WHOSE `.loom/consent.json` GOVERNS MY SEGMENTS: the RUN's workdir, not my own.
   *
   * MY `workdir` IS WHERE I WORK, WHICH IS NOT THE SAME QUESTION AS WHO CONSENTED. A sub-agent is spawned with
   * a `dir` - `/Users/xxie/Workspace/loom`, a worktree under the run's tmp, a lane's checkout - and a run's
   * ten sub-agents routinely work in three different folders. Asked of those folders, consent reads OFF (there
   * is no `.loom/consent.json` in somebody else's checkout) and `captureSegment` answers `no-consent` SILENTLY,
   * so every sub-agent of a consented run stored nothing while the run's own sink was built from, and its
   * credential read out of, the folder that DID consent. Measured 2026-11-08 (`t20261109-004755-88af`): a run
   * with twenty sub-agents answered ONE key in the store, a compaction archive, and not one of the twenty logs
   * held a `trace upload` line - the silent branch is what made it invisible for a day.
   *
   * SO IT IS A FIELD RATHER THAN A LOOKUP: the sink cannot be asked (four verbs, no fifth), the run resolves
   * both from one folder (`../worker/rollout.ts` `#traceSink`), and the pair travels together. Absent, this
   * agent's own `workdir` is used - which is right for a hand-built agent and for the root, whose two are the
   * same folder.
   */
  traceWorkdir?: string;
  /**
   * How long a run's END waits for its upload (default `END_OF_RUN_UPLOAD_MS`). A TEST SEAM, like
   * `compactionTtlMs`: 5 s of wall clock is not a test, and the compaction seam's await is unbounded.
   */
  endOfRunUploadMs?: number;
  /** A sub-agent's one-line spawn report of what it runs on and why its budget is what it is. */
  runsOn?: string;
  bridgeUrl: string;
  catalogue?: ToolSpec[];
  /** This agent's library roots, as its prompt names them — its repls' `loom.libraries`. */
  library?: string[];
  readAlso?: string[];
  /**
   * Paths OUTSIDE the workdir the repl may write. The personal library root, when granted.
   *
   * Not merged into `readAlso`: everything named must be readable, but only the personal tree may be
   * written, and one list for both would hand write access to the SYSTEM tree — which is the one
   * thing a skill-discovery run must not be able to edit, since it would be rewriting the library
   * being measured.
   */
  writeAlso?: string[];
  /** Paths the repl may NOT write even where a broader grant covers them. Forwarded, not interpreted. */
  denyWrite?: string[];
  /** A private temp dir for this run, granted to every repl (see `Repl`). */
  tmpDir?: string;
  system?: string;
  /** A saved conversation to continue (non-system messages only — the system prompt is
   * always rebuilt, so a resumed session picks up an edited one).
   *
   * A root resuming a session, and the COMPACTOR — a fork seeded with the parent's whole history, of
   * which it summarises the leading part (`worker/compactor.ts`). Both want the same thing: this history
   * under a freshly built prompt. */
  resume?: ChatMessage[];
  /**
   * What this worker IS, when it is not an ordinary agent. Only the compactor sets it, and it reaches
   * the provider on every call as `GenerateOptions.purpose`.
   *
   * It is not cosmetic: compaction used to be identifiable as the call with no tool schemas, and a fork
   * that must match the parent's cached prefix sends the same schemas as anything else. See
   * `providers/types.ts`.
   *
   * It is also the RECURSION GUARD: `#maybeCompact` refuses to compact a compactor, whose history is
   * the parent's entire history and therefore over the mark from its first turn — the parent crossed
   * that mark before spawning it. That used to be a `maxContext: 0` at the spawn, which only worked
   * while 0 meant never-compact.
   */
  purpose?: "compaction";
  /**
   * Spawn the harness's compactor for me. Absent means compaction cannot run at all — which is the
   * honest state for a worker built without a `Rollout` (a unit test), and for the compactor itself.
   *
   * HARNESS-OWNED, not my child: the budget is a governor on what the AGENT chooses to spawn, and
   * compaction is not a choice — it fires on a threshold the agent never asked for and cannot decline.
   */
  compactor?: SpawnCompactor;
  /** How long to wait for a `repl_run` before looking at whether to promote it. Tests lower it. */
  replWaitMs?: number;
  /** The hang backstop. A TEST SEAM, like `replWaitMs`: 120s of wall clock is not a test. */
  replMaxWaitMs?: number;
  /**
   * Called after each turn is appended to the transcript — the seam a DURABLE transcript needs.
   *
   * Distinct from `onHandoff`, which fires when the worker goes IDLE or TERMINAL. A task-mode run never
   * idles between turns, so a handoff-driven save writes nothing until the run ENDS — and a run that is
   * SIGKILLed (a wedged agent in a container, killed by an operator or a harness) therefore leaves no
   * transcript at all. Measured 2026-09-20: two wedged eval trials left an empty root trace (then
   * `main.jsonl`), so the
   * phase the hang happened in could not be established.
   */
  onTurn?: () => void;

  /**
   * The pictures a reply shows the HUMAN (`loom/shown.ts`): called with the reply's text as it lands, and
   * the map it returns is written onto the stored assistant message as `shown`, so the snapshot travels
   * with the message itself. Only the ROOT has one — a sub-agent's reply goes to its parent, not a person.
   * Loom-only, like `from` and `at`: no provider adapter copies it to the wire.
   */
  shownFor?: (text: string) => Record<string, string> | undefined;

  /** The provider call's stall bounds — time to the first stream event, and silence between events.
   * TEST SEAMS, like `replMaxWaitMs`: unset stays undefined down to `withTurnDeadline`, whose defaults
   * are `FIRST_EVENT_MS` / `SILENCE_MS` and whose file holds the measurements behind them. */
  firstEventMs?: number;
  silenceMs?: number;
  /** The compaction clock (default `COMPACTION_TTL_MS`). A TEST SEAM: 180 s of wall clock is not a test. */
  compactionTtlMs?: number;
  /** What this agent can actually do — mirrored into its prompt and its REPL. */
  caps?: Caps;
  /** Packages outside the workdir the agent may read and write (`--add-dir`). Named in the prompt. */
  addDirs?: string[];
  /** The ROOT's front end (`system_prompt.ts` `FrontEnd`), told in one prompt line. Set by `Rollout.start`
   * for the root and its compactor only — never for a sub-agent, whose person is its parent. */
  frontEnd?: FrontEnd;
  /** The workdir's library index, pre-rendered (see `library.ts`). */
  context?: string;
  /**
   * The model's context window, in tokens — the number compaction is a fraction OF (`SOFT`/`HARD`,
   * see `#maybeCompact`).
   *
   * **It is stated, never detected.** loom talks to any endpoint a spec can name, so there is no
   * reliable way to ask; a per-model table would be a second source of truth that goes stale the
   * week a model ships. Being the WINDOW rather than a trigger is what makes it answerable, though:
   * it is a fact printed on the model card, so pointing loom at a 1M deployment is one number rather
   * than a re-derivation of where to compact. It was `compactAt`, the trigger itself, which asked
   * the caller to do that arithmetic and defaulted to 120,000 — a mark that quietly threw away 88%
   * of a 1M window.
   *
   * **Required and positive** (`Rollout` refuses anything else, and it is the only thing that builds
   * these). It was optional, and `#maybeCompact` read it as `this.init.maxContext ?? 0` — so the
   * absence of a number, three layers up at whatever door built the rollout, silently meant an agent
   * that never compacts. A compactor is exempt by being a compactor (`purpose`), never by its window.
   */
  maxContext: number;
  // No `compactDir`: the archive is this agent's own removed history, so it goes in this agent's own
  // `trace/` — derived from `logDir` in `#compact`. It used to be plumbed from the Rollout as "the RUN
  // dir, beside main.jsonl", which needed two sites to agree about a path neither of them owned.
  /** Set on the root only, by an interactive driver that wants to show progress. */
  onProgress?: Progress;
}

/** Messages that must accumulate between compactions. Below this, summarising costs a cache miss
 * and a provider call to reclaim almost nothing. Overridden at `HARD` — see `#maybeCompact`. */
const MIN_GROWTH = 12;

/**
 * Where compaction fires, as fractions of `maxContext`.
 *
 * `SOFT` starts a summary in the background; `HARD` stops and waits for one. Both leave headroom for
 * the turn in flight, which is the whole reason neither is 1.0: the check runs BETWEEN turns, so the
 * next request has to fit under the real limit without having been measured yet.
 */
const SOFT = 0.7;
const HARD = 0.9;

/**
 * Who wrote a queued message, as the field a STORED message carries (`../provenance.ts`).
 *
 * Derived from what the message IS — its kind, its sender, its source — never from the text `render` gives
 * the model. An input from anyone is the principal speaking ("human"); an output and a handoff are the
 * harness speaking ABOUT one of my things, which is exactly what their `[loom] kind:name` header encodes.
 */
function authorOf(m: Message): Author {
  if (m.kind === "input") return { from: "human" };
  if (m.kind === "output") return { from: "loom", about: { kind: m.source, name: m.name } };
  return { from: "loom", about: { kind: m.worker, name: m.name } };
}

/** A queued message as the transcript STORES it: what the model reads (`render`), plus who wrote it. */
export function stored(m: Message): ChatMessage {
  return { ...render(m), ...authorOf(m) };
}

/** Message -> ChatMessage: transport becomes context. Exported for its test. */
export function render(m: Message): ChatMessage {
  // An input with attachments is content BLOCKS, shaped exactly like an output's below: the text first,
  // then the blocks in the order they were sent. Without any it stays a plain string, which is what every
  // provider adapter and transcript reader has always seen for an instruction.
  //
  // **No words, no text part.** An image-only message (a screenshot pasted and sent) is its blocks alone:
  // an EMPTY text block is refused by the providers (Bedrock and Anthropic both reject a blank text), and
  // a refused message in the transcript is re-sent, and refused, on every later request.
  if (m.kind === "input") {
    return m.blocks?.length
      ? {
        role: "user",
        content: [...(m.text ? [{ type: "text" as const, text: m.text }] : []), ...m.blocks],
      }
      : { role: "user", content: m.text };
  }
  // My own code speaking to me. Named by SESSION, which is what ties a message that
  // arrives turns later back to the exec that produced it (loom-design §7).
  if (m.kind === "output") {
    return {
      role: "user",
      // Newline-terminated: these are separate content blocks, but a provider flattens them, and
      // without a separator the header ran straight into the output — `[loom] repl:defaulttrue`.
      // The old `repl '<name>':` form ended in a colon, which hid the problem.
      // `repl:` or `process:` — the speaker, not a guess. It was hard-coded `repl:` while a repl was
      // the only thing that could produce an output message; a process worker can now too, and a
      // header that names the wrong speaker is worse than a verbose one.
      content: [{ type: "text", text: `[loom] ${m.source}:${m.name}\n` }, ...m.blocks],
    };
  }
  // The sender's own status at flush time says everything the old "blocked" flag did,
  // and more: `parked` means its own children are still working, `idle` means nothing
  // in its subtree will move without input from me. The note SAYS that consequence: it read
  // `idle, waiting for input` for both until 2026-12-10, and a parent took a child's "I'll start
  // now" over that header and reported work as running that nothing was doing.
  const why = m.status === "idle"
    ? "idle: will not continue until you message it"
    : m.status === "parked"
    // **`parked` KEEPS `waits for input`** (owner, 2026-12-09: parked应该保留waits for input不动). The first
    // draft of this line said "will continue when its own workers report", and that is a NEW false claim of
    // exactly the kind this change exists to remove: `Registry.stalled` decides on "the last notice is the
    // newest thing in the transcript" - a question, an interrupt, a TTL expiry, a quarantined turn, a failed
    // compaction - and a turn that expired or was quarantined continues for nobody. `loombot/state.ts:97`
    // already says it in the product's own words ("it waits for input"), so this note and that sentence agree.
    ? "parked: waits for input"
    : `${m.status}${m.code === undefined ? "" : ` code=${m.code}`}`;
  // `agent:name` or `shell:name`, matching `repl:default` — one shape for every machine message, and
  // the kind is the REAL speaker. This was hard-coded `agent:` while an agent was the only thing that
  // could hand off; a `ShellWorker` exiting then read as `agent:ticker`, which is a header that lies.
  // The worker ID stays out of it: names are unique among the parent's living workers and the message
  // goes only to that parent, so it added a token and no information.
  const head = `[loom] ${m.worker}:${m.name} ${why}\n`;
  return { role: "user", content: [{ type: "text", text: head }, ...m.blocks] };
}

/**
 * What the model is told when a call's `arguments` did not parse — the ONE answer such a call ever gets.
 *
 * It has to be ACTIONABLE, because nothing in the model's own turn says "the JSON you are writing is about
 * to be cut off": the truncation is the provider's output limit (or a stream that died), invisible from the
 * inside. So the tool, the characters that actually arrived, the parser's own words and `finish_reason` are
 * all named, and the last sentence is the action — the same call again, in smaller pieces.
 */
function truncatedArguments(name: string, un: UnparsedArguments): string {
  return `[loom] ${name}: the provider's arguments for this call were TRUNCATED — ${un.raw.length} ` +
    `characters of JSON arrived and could not be parsed (${un.error}). NOT run, and no argument was ` +
    `guessed: send the call again in smaller pieces, since a long file body, command or string is what ` +
    `overruns the limit.` +
    finishSaid(un);
}

/** `finish_reason` in the words the model needs: `length` is the one that says what to do differently. */
function finishSaid(un: UnparsedArguments): string {
  if (!un.finishReason) return "";
  if (un.finishReason === "length") {
    return " `finish_reason` was `length`: the model's output limit was reached mid-call.";
  }
  return ` finish_reason: ${un.finishReason}.`;
}

export class AgentWorker extends Worker {
  readonly kind = "agent" as const;

  readonly transcript: ChatMessage[];
  /**
   * My `trace/trace.jsonl`, saved after EVERY turn and at every handoff (`persistTrace`) — so a SIGKILL
   * costs at most the turn in flight, for me as for the root's conversation file. It used to be written
   * only at close, from the rollout's records, and nine sub-agent logs ending mid-turn were the evidence
   * of what a crash took (tracking:session-review-2026-09 item 3).
   */
  #trace!: TraceFile;

  /**
   * My `trace/usage.jsonl`: one line per model call ATTEMPT, appended as the attempt ends — answered or
   * failed (`traces.ts` `UsageLog`). A record, never a reason to fail a turn that answered.
   */
  #usageLog!: UsageLog;

  /**
   * Which attempt of THIS turn the next provider call is, 1-based: reset as each turn starts, incremented
   * as each call is made. It is what `usage.jsonl`'s `attempt` / `retryOf` are counted from, and it is
   * counted HERE rather than inside `withTurnDeadline` because only this loop knows a turn's boundary —
   * the deadline wrapper sees one call and its own retries, and a repair's next turn is a new turn.
   */
  #attempts = 0;

  /** Whose `~/.loom/pii.json` this agent reads — `WorkerInit.home`, the run's (`../home.ts`). */
  #home: string | undefined;

  /** AND THIS IS THE ONE WAY INTO THE TRANSCRIPT: every message - whatever its role - is masked as it
   * enters (`../pii.ts` `piiMaskMessage`; the why is in that file's header). A list that cannot be read
   * THROWS here, and the turn fails rather than storing the value. */
  #push(message: ChatMessage): void {
    this.transcript.push(piiMaskMessage(message, this.#home));
  }

  /**
   * APPEND A MESSAGE THE HARNESS ITSELF WROTE - `session.ts`'s save-failed notice is the one message pushed
   * from outside this loop - through the SAME masked path as every other message (`#push`). It carries no
   * registered value today, and it is still masked: an exemption for loom-authored text is where the next
   * exemption gets added.
   */
  pushMessage(message: ChatMessage): void {
    this.#push(message);
  }

  /**
   * What the loop has DRAINED and not yet appended to the transcript — the one place a message is in
   * neither the queue nor the transcript. Set at every drain (`#take`), cleared at the append.
   *
   * The window is not instant: after a handoff the loop does `read()` and THEN `#maybeCompact()`, and
   * at the hard mark that awaits the compactor — 180s measured on 2026-09-25. A message sent then was
   * drained and invisible for the whole wait. And a loop that ends between the drain and the append (a
   * stop, a crash) never appends at all, so what is left here is exactly what was never read, which is
   * what loombot hands back to the composer. Holds the queue's own items; their shape is not this field's.
   */
  #taken: Message[] = [];

  /** Remember what a drain returned until the loop appends it. `null` (the loop is ending) holds nothing. */
  #take<T extends Message[] | null>(msgs: T): T {
    this.#taken = msgs ?? [];
    return msgs;
  }

  /**
   * My PRINCIPAL's messages still in my queue — sent, not yet drained into the transcript — rendered
   * exactly as the drain will render them. READ-ONLY: it consumes nothing and decides nothing.
   *
   * It exists for a screen. A message sent mid-turn waits here until my next turn boundary, which for
   * a long turn is minutes, and in that window it is in neither the input box nor the transcript
   * (loombot drew it nowhere). Rendered through `render` rather than exposing the raw queue items, so a
   * change to what an input carries changes both sides of the drain together, and the queued copy and
   * the transcript copy project to the same item. Filtered with the same principal rule the interrupt
   * path uses: a repl result or a child's handoff is not somebody's words waiting to be read.
   *
   * INCLUDES `#taken`: drained but not yet appended. See there for why that window is not instant.
   */
  get queuedInputs(): ChatMessage[] {
    const principal = this.parent ? this.parent.id : "user";
    return [...this.#taken, ...this.inputQueue.peek()]
      .filter((m) => m.kind === "input" && m.from === principal)
      .map(stored);
  }

  /**
   * What this worker's turns have cost. Reported in `describe()`, so it reaches `meta.json`
   * and `/jobs` — the two places you go to ask why a run was expensive.
   *
   * `lastInput` is the context high-water mark rather than a sum: a transcript only grows
   * within a run, so the newest turn's input is what every further turn has to pay again.
   * Summing inputs would instead measure how many turns happened, which `turns` says.
   */
  readonly #usage = {
    turns: 0,
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    lastInput: 0,
    /**
     * Wall clock, split two ways — because "loom is slow" was not answerable without it.
     *
     * Tokens alone cannot tell you where a 22-minute task went. Reconstructing one session took a
     * token count plus a separate latency probe, and the answer (~50% model, ~45% the commands it
     * ran, ~0% harness) was invisible in `meta.json`. Two counters make it a subtraction instead.
     *
     * ponytail: totals, not a per-turn series, so this gives means and not tails. A distribution
     * needs a row per turn, which belongs in the trace rather than in a summary.
     */
    llmMs: 0,
    execMs: 0,
  };

  /** A copy: these counters are this worker's own, and `describe()` output travels into
   * traces and `/jobs` where nothing should be able to write back. */
  override get usage() {
    return { ...this.#usage };
  }
  /** Named repls, created lazily by the exec that first names one. */
  #repls = new Map<string, Repl>();
  /**
   * Names that have actually HAD a process. NOT a permission — `#repls` is the only thing that grants
   * an exec without `create` (see `#repl`). It exists to make two messages truthful: the refusal can
   * say "gone" rather than "never existed", and `default` can say its namespace is fresh instead of
   * silently pretending to be the one from before the stop.
   *
   * It replaced a `#known` set that DID grant exec rights to any name used once, which is what made a
   * stopped name silently re-creatable.
   */
  #spawned = new Set<string>();
  #catalogue: ToolSpec[];
  /** My live stdin workers, the other half of what a repl's `workers` namespace is made of. Kept as a
   * SNAPSHOT for the same reason the catalogue is: a repl created later copies it. */
  #workers: WorkerInfo[] = [];
  #provider: Provider;
  /**
   * A model chosen for the NEXT turn boundary, not yet adopted: `spec` plus the window compaction is a
   * fraction of. Set by the owner (loombot, from a session choice); adopted in `#adoptPendingModel`, which the
   * turn loop calls before its first provider call - the one place where nothing is in flight.
   */
  #pendingModel?: { spec: string; maxContext: number };
  /** Undefined means NO OPINION: `Repl.run` applies `REPL_WAIT_MS`, the only place it is stated. */
  #replWaitMs: number | undefined;
  /**
   * Did a `repl_run` in THIS turn already come back with an answer?
   *
   * If one did, the turn has something worth showing, so a slow sibling is promoted as soon as the fast one answers
   * rather than blinding the agent until `REPL_MAX_WAIT_MS`. Measured before this existed: a batch of
   * one fast read and one long build delivered NEITHER for up to two minutes, because a run that
   * finishes inside its wait resolves its own tool result and never touches the input queue — so the
   * wake predicate, which only watched the queue, could not see it.
   *
   * Turn-scoped, and reset per dispatch: a completion from a previous turn is not a reason to promote
   * anything in this one.
   */
  #answeredThisTurn = false;
  /** While `#opening` runs: a call is never promoted (it answers with its own result) and keeps no time. */
  #inOpening = false;
  /**
   * Resolves the moment a `repl_run` in THIS turn answers, so a `wait` dispatched beside it stops
   * parking.
   *
   * Deliberately NOT explained in the `wait` schema. The pairing is rare, and with this deferred in
   * place it is a pure no-op — measured, including the case I expected to be an exception: the same
   * body with and without a sibling `wait` ran 3035ms vs 3036ms and both delivered the value, because
   * a live repl keeps the run alive until the body finishes. Every reason the wait can return for is
   * one the run's own wait already ends on. A schema sentence is paid on every single request, so it
   * must earn its tokens by changing what the agent does; warning about a harmless rare case does
   * not.
   *
   * The flag alone cannot do it: `wait` blocks in `Promise.race`, so it needs something to race
   * against, and the two orderings differ — the sibling may answer before `wait` starts parking or
   * after. A deferred covers both, since a promise already resolved wins the race immediately.
   *
   * Measured before this existed: `repl_run('return "FAST"')` + `wait()` in one turn ran for the
   * full 60s `rolloutTtlSec` and the agent saw NOTHING — the fast value sat in a finished tool
   * result that `Promise.all` would not return until `wait` timed out ten minutes later.
   */
  #answered = Promise.withResolvers<void>();
  /** Undefined means NO OPINION, exactly like `#replWaitMs`. */
  #replMaxWaitMs: number | undefined;
  /** The provider-hang backstop. A TEST SEAM, exactly like `replMaxWaitMs`: ten minutes of wall
   * clock is not a test, and a test that waited it out would be a hang of its own. */
  #compactionTtlMs: number;
  #steps = 0;
  /**
   * The in-flight provider call, if any — the handle an interrupt pulls.
   *
   * A turn spent waiting on a model cannot be stopped any other way: there is nothing to
   * poll and no state to check. `fetch` takes a signal, so the abort has to originate here
   * and be threaded down through the provider.
   */
  #inFlight?: AbortController;
  /**
   * When the open provider call started, for the elapsed seconds the status row shows.
   *
   * Set and cleared in lockstep with `#inFlight` — the two are one fact, so they must not be able to
   * disagree. Undefined means no call is open, which is why `thinkingSec` returns undefined rather
   * than 0 there: "0s" would claim a call is in flight.
   */
  #inFlightSince?: number;
  /**
   * THE INTERRUPT LATCH. Set by `interrupt()` and held until the turn ends: a provider call the turn starts
   * while it is set is refused before it is sent, so ONE `interrupt()` stops a turn that was inside an exec
   * when it was pressed. Read by the loop's catch to tell an abort from a real failure, and cleared there
   * (the turn it stopped has ended) and whenever `read()` returns (a new turn begins).
   */
  #interrupted = false;
  /** `AgentWorkerInit.firstReadAwaitsUser`, read once, by the loop's first `read`. */
  readonly #firstReadAwaitsUser: boolean;

  /** Set for the duration of a `wait` call, so the display can say "waiting" rather than "running" —
   * the agent is deliberately idle, which is not the same as working. */
  #waiting = false;

  override get waiting(): boolean {
    return this.#waiting;
  }
  /**
   * Compaction, as ONE state: `idle -> running -> ready -> idle`.
   *
   * - `running`: a summarising call in flight, and the RE-ENTRANCY GUARD — a second compaction must be
   *   refused, not queued, or two of them race to rewrite the same prefix. `worker` is the compactor working
   *   for me, once `runCompaction` has spawned it, so an interrupt or a teardown can end it. Not a child: it
   *   is harness-owned and absent from `children`, so nothing else would stop it.
   * - `ready`: the finished summary (or its truncation fallback), waiting to be spliced in at the next safe
   *   point by `#applyPending`.
   *
   * Three optional fields (`#compacting`, `#compactor`, `#pending`) until simplification item 11: they
   * allowed eight combinations for four meaningful states, and "a summary is ready while another compaction
   * runs" or "a compactor held with nothing running" were merely unreached rather than unrepresentable.
   */
  #compaction:
    | { is: "idle" }
    | { is: "running"; worker?: CompactorWorker }
    | { is: "ready"; cut: number; text: string; path: string } = { is: "idle" };

  /**
   * Am I compacting right now?
   *
   * Public because a compaction is the one thing loom does that **spends a real OS process no budget
   * accounts for.** `maxProcesses` is the AGENTS' quota — processes an agent chooses to create — and a
   * compactor is harness-initiated and parentless, which is precisely what lets a `procBudget: 1` agent
   * compact at all. So it is outside the quota by design, not by oversight.
   *
   * What was missing was not accounting but VISIBILITY: a host sized from `maxProcesses` could be running
   * more than that and nothing said so. One word in the status row fixes the whole of the real harm, which
   * is why this is a getter and not a semaphore — gating the compactor on a host slot would make compaction
   * BLOCK when the host is saturated, and an agent that cannot compact dies at its context limit.
   */
  get compacting(): boolean {
    return this.#compaction.is === "running";
  }

  /**
   * The compactor worker itself, while one is running — for `/jobs`.
   *
   * **It is not in `children` and must not be**, which is exactly why this getter exists. The accounting
   * depends on that (`procSpent` sums children, `#makeRoom` evicts them, `help(workers)` lists them), so a
   * tree walk cannot find it and `/jobs` showed nothing at all.
   *
   * Xiaohu's call, and the right one: **`/jobs` is for a human debugging, so visibility wins over structural
   * purity.** A compactor does belong to an agent in every sense that matters to a person reading the
   * output — it is compacting THAT agent's conversation — so it is rendered under it and marked to show it
   * is not a child.
   */
  get compactorWorker(): CompactorWorker | undefined {
    return this.#compaction.is === "running" ? this.#compaction.worker : undefined;
  }
  #compactions = 0;
  /** Compactions actually APPLIED. `#compactions` counts attempts, including discarded ones. */
  #swaps = 0;

  /**
   * How many compactions have been applied to this transcript.
   *
   * A monotone counter rather than something inferable, because it is NOT inferable: a compaction
   * replaces the older ~60% and keeps the rest, so the transcript can shrink relative to itself and
   * still end up LONGER than it was at the last handoff. Comparing lengths across handoffs therefore
   * misses it — measured, that was a first attempt at this that silently never fired. The session
   * writer watches this to know that an append cannot express what happened (see `session.ts`).
   */
  get compactions(): number {
    return this.#swaps;
  }
  #quarantines = 0;
  /** Compactions for a request refused as too long since the last ACCEPTED one (`#repair`, at most
   * `MAX_COMPACTIONS`). */
  #compactedForLength = 0;
  /** Repairs of any kind since the last ACCEPTED request — only for the failure's own words (`#unrepaired`). */
  #repairs = 0;
  /** Rewrites since the last ACCEPTED request: none, what the refused request added ("delta"), then the
   * whole history ("whole"). Each at most once in a row; after "whole" there is no further rewrite. */
  #rewrote: "none" | "delta" | "whole" = "none";
  /** The compaction in flight, so a request refused as too long can wait for it (`#compactNow`). */
  #compactRun?: Promise<void>;
  /** The content refusal my LAST model call ended in, if it did — see the loop's catch. */
  #refusal?: ContentRefusal;
  get refusal(): ContentRefusal | undefined {
    return this.#refusal;
  }
  /** Refused requests rewritten in this transcript (`#rewrite`). Like `compactions`, a change the session file can only
   * follow by a REWRITE: an earlier message changed in place, and an append would miss it. */
  get quarantines(): number {
    return this.#quarantines;
  }
  #firstRequestTokens?: number;
  /**
   * What my FIRST provider call that reported usage was billed as input — the context it read, cache
   * included, the same sum as `lastInput`. Kept because `lastInput` is overwritten every turn and a run
   * started from a `.jsonl` `--task-file` records the conversation's real size from it (`Session.taskRecord`).
   */
  get firstRequestTokens(): number | undefined {
    return this.#firstRequestTokens;
  }
  /** A swap has happened since `lastInput` was measured, so that number describes a transcript that no
   * longer exists. Cleared by the next provider call that reports usage. See `#contextTokens`. */
  #staleSinceSwap = false;

  /**
   * How big my context is, in tokens, for compaction to reason about: the provider's own count of the
   * last request — unless a swap has happened since, when that count describes a transcript that no longer
   * exists and the resume estimate (`../estimate.ts`: four characters a token for text, images and
   * documents by their documented cost) stands in until the next call measures.
   *
   * Reading the stale count compacted the summary just spliced in: a soft summary landing after a turn
   * that measured past HARD read 0.95 off the compacted transcript, and the hard override (`MIN_GROWTH`
   * does not gate it) forked again on it. Measured: two forks, two swaps, one real measurement. `tailCut`
   * reads this too, because it calibrates characters against the same count. `usage.lastInput` itself is
   * left alone: it is a REPORT of what was charged, and an estimate must not be reported as one.
   */
  #contextTokens(): number {
    return this.#staleSinceSwap ? estimateTokens(this.transcript) : this.#usage.lastInput;
  }
  /** Transcript length at the last compaction, so a second one waits for real growth. */
  #compactedAt = 0;
  /** Has the HARD mark already spent its one `MIN_GROWTH` override this episode? Cleared whenever
   * context falls back under the mark — see `#maybeCompact`. */
  #hardTried = false;

  /** My provider, my spec and my context budget — what a child of mine inherits when its spawn names none. */
  /**
   * THE MODEL THIS WORKER WILL USE FROM ITS NEXT TURN (Xiaohu, 2026-10-11). A worker in flight is NEVER
   * interrupted: a parked or busy one keeps its old model until it runs again, which is what "at its own
   * turn boundary" means.
   *
   * The window rides with it because it is not a separate setting - the entry carries it, compaction fires
   * as a fraction of it (`SOFT`/`HARD` above), and these three are read together everywhere.
   */
  adoptModelAtNextTurn(spec: string, maxContext: number): void {
    this.#pendingModel = { spec, maxContext };
  }

  /**
   * Build and adopt the pending model. Called at the TOP of a turn, before the first provider call: nothing
   * is in flight there, which is the whole reason the swap is allowed at all - the field comments in
   * `AgentWorkerInit` say a provider used to be fixed for the worker whole life precisely so that no window
   * or cache ever changed under a transcript.
   */
  /**
   * RE-ASK THE ROLLOUT FOR THIS WORKER'S PROVIDER, at the top of a turn: it answers with the one it holds
   * UNLESS THE PII LIST'S KEY FOR THIS SPEC HAS CHANGED, in which case it built a new one (`Rollout`
   * `#providerFor`). So a key saved by `loom pii add`, the settings page or a hand edit reaches the next
   * turn of a session that is already running - no restart and nothing to notify.
   */
  async #refreshProvider(): Promise<void> {
    const build = this.init.providerFor;
    const spec = this.init.providerSpec;
    if (!build || !spec) return;
    const now = await build(spec);
    if (now !== this.#provider) {
      this.#provider = now;
      this.init.provider = now;
    }
  }

  async #adoptPending(): Promise<void> {
    const pending = this.#pendingModel;
    if (!pending) return;
    this.#pendingModel = undefined;
    // THE SAME DOOR A START USES: the rollout builds one provider per distinct spec per session, so a swap to
    // a spec already built SHARES that instance - and no `maxTokens` is passed, because a start does not pass
    // one either: a worker that adopted this model must be indistinguishable from one that started on it.
    const provider = await (this.init.providerFor ?? ((s: string) => makeProvider(s)))(
      pending.spec,
    );
    this.#provider = provider;
    this.init.provider = provider;
    this.init.providerSpec = pending.spec;
    this.init.maxContext = pending.maxContext;
  }

  get provider(): Provider {
    return this.#provider;
  }
  get providerSpec(): string | undefined {
    return this.init.providerSpec;
  }
  get maxContext(): number {
    return this.init.maxContext;
  }
  get runsOn(): string | undefined {
    return this.init.runsOn;
  }

  constructor(private init: AgentWorkerInit) {
    // `log/handoff.log` — what I said UPWARD, plus compaction and spill notices. My repls' output is
    // in `repl/<name>/` and my children's in `agents/<name>/`, so this file is only
    // ever my own voice.
    super(init, AGENT_LOG);
    // Logged, never thrown: a trace that cannot be written must not fail the turn that produced it.
    this.#trace = new TraceFile(this.logDir, (e) =>
      this.logs.writeLine(
        "[loom] trace: could not save " + this.#trace.path + ": " +
          (e instanceof Error ? e.message : String(e)) + " — the next save rewrites it whole",
      ));
    this.#usageLog = new UsageLog(this.logDir, (e) =>
      this.logs.writeLine(
        "[loom] usage: could not append " + this.#usageLog.path + ": " +
          (e instanceof Error ? e.message : String(e)),
      ));
    this.#provider = init.provider;
    // Whose `~/.loom/pii.json` this agent reads (`../pii.ts`), which is the RUN's home and the same for
    // every agent in it. Unset on a hand-built agent (a test, `Workers` in `shutdown_cascade_test.ts`),
    // and then it is the process's own home — the one a person is actually sitting at.
    this.#home = homeOf(init.home);
    // TEST SEAMS, and nothing more: unset stays undefined all the way down to `Repl.run`, which
    // defaults them to `REPL_WAIT_MS` (the grace, 5s) and `REPL_MAX_WAIT_MS` (the hang
    // backstop, 2min). No `??` here on purpose — the numbers and the measurements that justify them
    // live beside the constants in `repl.ts`, stated once, so the two layers cannot come to disagree.
    this.#replWaitMs = init.replWaitMs;
    this.#replMaxWaitMs = init.replMaxWaitMs;
    this.#compactionTtlMs = init.compactionTtlMs ?? COMPACTION_TTL_MS;
    this.#catalogue = init.catalogue ?? [];
    // The system prompt is BUILT, never replayed: resuming a session is how you pick up
    // an edited prompt. `#steps` restarting at 0 is fine — an interactive root has no
    // step budget (rollout.ts).
    // MASKED THROUGH THE SAME HELPER AS EVERY OTHER MESSAGE (`#push`): the system prompt is one, and a
    // resumed history is masked again here, which costs one pass and means nothing can enter unmasked.
    this.transcript = [];
    this.#push({
      role: "system",
      content: init.system ?? buildSystem(init.caps, init.context, init.addDirs, init.frontEnd),
    });
    for (const m of init.resume ?? []) this.#push(m);
    // A RESUMED transcript has to be measured before it is sent, not after.
    //
    // Compaction triggers on `#usage.lastInput`, which is only set from a completed provider call —
    // so on a resume it is 0, the pre-loop check passes, and the first call sends the whole restored
    // history. That is merely expensive when it fits and fatal when it does not: a context-length
    // error is not transient, retry cannot help, and compaction never gets its measurement. A long
    // enough session became unresumable rather than slow.
    //
    // So seed it with an estimate. Four characters per token is crude, and it does not need to be
    // better: it is compared against a fraction of `--max-context`, and both `SOFT` and `HARD` leave
    // more headroom than the estimate's error. Crossing that mark early costs one summary; crossing
    // it late costs the session.
    if (init.resume?.length) {
      // Images and documents by their REAL cost, not their base64 length (`../estimate.ts`).
      this.#usage.lastInput = estimateTokens(this.transcript);
    }
    // The initial task is just the first input message. An interactive run may
    // start with none — don't enqueue a blank turn for the model to answer.
    if (init.task || init.taskBlocks?.length) this.send(init.task, "user", "user", init.taskBlocks);
    this.#firstReadAwaitsUser = init.firstReadAwaitsUser === true;
  }

  /** My repls' read roots — the grants that proved any file I attach — plus the cap and my log. */
  override sendScope(): SendScope {
    return {
      roots: readScope({
        workdir: this.workdir,
        readAlso: this.init.readAlso,
        tmpDir: this.init.tmpDir,
      }),
      cap: this.init.maxInlineImages ?? DEFAULT_MAX_INLINE_IMAGES,
      // The provider's image limits. A child's model is the same provider (`Rollout` hands every agent
      // the one it was given), so the sender's limits are the receiver's.
      limits: this.#provider.attachmentLimits,
      log: this.logs,
    };
  }

  /**
   * A pid for `describe()`: the default repl's if it exists, else any repl's.
   *
   * An agent is not one process — it is a loop that owns several — so this is a
   * best-effort handle for a human reading `/jobs`, not an identity. It used to return
   * whichever repl was created FIRST while claiming to be the default one, which is a
   * different repl as soon as the agent names one.
   */
  get pid(): number | undefined {
    return (this.#repls.get(DEFAULT_REPL) ?? [...this.#repls.values()][0])?.pid;
  }

  get steps(): number {
    return this.#steps;
  }

  /**
   * Stop the turn in flight and come back to the prompt, keeping the session alive.
   *
   * Returns what it was able to stop, because that is not the same as what you wanted
   * stopped: a turn waiting on the MODEL is abortable, and code already running inside a repl is not.
   * Saying "interrupted" when an exec kept running would be a lie, so the caller gets the truth and
   * can say it.
   *
   * IT IS NOT A MISSING "cancel verb in the repl protocol". A repl is a SUBPROCESS holding a live
   * namespace, so there is nothing finer to implement: the only way to end an exec is to end the process,
   * which is `stopRepl` — `repl_stop` (the AGENT's spelling; a human drives it through a subagent,
   * Xiaohu 2026-09-24). So this really does return
   * `execRunning: true` and leave the subprocess running, and the way out is to say "stop that repl",
   * which promotes the exec within ~5s and lets the agent do it. The cost is always the variables
   * (tracking:an-exec-can-hang-for-hours-unseen-and-unkillable).
   *
   * **Mine only — it does not cascade into children.** Making it recursive was tried and rejected
   * (Xiaohu's call): Ctrl-C means "stop the turn I am waiting on", and a sub-agent doing work I
   * delegated is not that turn. Quitting while a child is still going is Ctrl-D's job, and pressing
   * it twice now does exactly that (`cli/tui.tsx`) — so the wedge that motivated the cascade has a
   * fix that does not overload the interrupt key.
   */
  interrupt(): { aborted: boolean; execRunning: boolean } {
    const execRunning = this.hasLiveWork;
    const abort = this.#inFlight;
    // Latched whether or not a call is open: the next one this turn starts is refused (`#interrupted`).
    this.#interrupted = true;
    abort?.abort(new DOMException("interrupted by the user", "AbortError"));
    // A COMPACTION IS THE TURN I AM WAITING ON. At the hard mark the loop awaits it, so without this
    // Ctrl-C could not reach a wedged compaction at all — the same hole the direct summariser closed by
    // registering its abort controller. This is not the cascade-into-children rule above: the compactor
    // is not a child, it is infrastructure serving THIS turn. Stopping it makes the wait fail loudly,
    // which lands in the truncation fallback, so the conversation survives the interrupt — and the latch
    // then ends the turn at its next call, as any interrupt does.
    const compactor = this.compactorWorker;
    if (compactor) void compactor.stop();
    return { aborted: !!abort || !!compactor, execRunning };
  }

  /**
   * `stop()` aborts my provider call, reusing the interrupt's own machinery.
   *
   * NOT flagged as `#interrupted`: that flag makes the loop's catch print "interrupted by you" and
   * park for new input, which is right for Ctrl-C and wrong here — the worker is being torn down and
   * has nobody to park for. The abort alone is what `stop()` needs: it unblocks the await so
   * `dispose()` is not queued behind a call that will never answer.
   */
  /**
   * Bring my trace file up to my transcript. Returns whether it now holds it; never throws.
   *
   * Called where the root's conversation is saved — after each turn is appended, and after a quarantine —
   * and at every HANDOFF (`emitHandoff`), because the last assistant reply before an agent parks lands
   * after the turn's save and before anything else would trigger one. At close `writeTraces` calls it
   * once more, which writes whatever is left (normally nothing) instead of the whole file again.
   */
  persistTrace(): boolean {
    return this.#trace.save(this.transcript, this.compactions, this.quarantines);
  }

  /** The file `persistTrace` keeps — for a reader that wants the path, and for its failure count. */
  get traceFile(): TraceFile {
    return this.#trace;
  }

  /**
   * EMPTY THIS CONVERSATION, in place: the transcript keeps its system prompt and nothing else.
   *
   * For loombot's `/clear`, which used to STOP the agent in order to empty a conversation
   * (`Registry.clear`): a person clearing a conversation they are finished with wants a fresh one to
   * type into, not a dead row to start over. Everything else about the worker stays exactly where it
   * is — its repls, its children, its mounts — which is what makes the next message cost nothing.
   *
   * REFUSED while a turn is in flight or a tool call is open (`running`, `thinking`, `waiting`), and
   * that is not politeness. There, the provider is reading THIS array, or the loop is about to append a
   * `tool` result whose own `tool_calls` message would have just been removed — an unpaired result,
   * which every provider refuses and which no repair can locate. A caller that wants it empty NOW has
   * `interrupt()` first.
   *
   * NOT a compaction and NOT a new session. `#usage`'s cumulative counters stay: they report what was
   * CHARGED, and clearing a conversation refunds nothing. Everything that DESCRIBES the transcript goes
   * with it — the high-water mark compaction reasons about, the compaction bookkeeping, the last
   * refusal. The FILE is the caller's half of this (`Session.resetConversation` moves the saver's
   * watermark; loombot archives the conversation itself), so nothing here writes it.
   */
  resetConversation(): boolean {
    const s = this.status;
    if (s === "running" || s === "thinking" || s === "waiting") return false;
    if (this.#inFlight) return false;
    // IN PLACE, like `#applyPending`'s splice: the field is readonly and other readers hold this same
    // array (the trace writer, the session writer, loombot's item projection).
    const system = this.transcript[0];
    this.transcript.length = 0;
    if (system) this.#push(system);
    // ZERO is the absence of a measurement here, not a measurement: `#contextTokens` reads it, and the
    // stale 120k of the conversation just emptied would make the pre-turn compaction check fire on the
    // two-message conversation that replaced it — forking a summariser to replace nothing.
    this.#usage.lastInput = 0;
    this.#staleSinceSwap = false;
    this.#compactedAt = 0;
    this.#hardTried = false;
    this.#refusal = undefined;
    // The trace is the CURRENT transcript, and this is a shorter one: its next save rewrites the file.
    // Deliberately not saved HERE — the caller is about to move the conversation file itself, and a
    // write in that window is the one thing that could archive an empty file over a real history.
    return true;
  }

  /** A turn begins when `read()` returns, so an interrupt latched before it (while parked, or after the last
   * call of the turn before) is not carried into it. */
  override async read(awaitUser = false): Promise<Message[] | null> {
    const msgs = await super.read(awaitUser);
    this.#interrupted = false;
    return msgs;
  }

  protected override emitHandoff(code?: number): void {
    this.persistTrace();
    super.emitHandoff(code);
  }

  protected override cancelInFlight(): void {
    this.#inFlight?.abort(new DOMException("worker stopped", "AbortError"));
    // `stop()` does not cascade here on its own: the compactor is harness-owned, so it is not in
    // `children` and teardown would otherwise wait out its whole `ttlSec` with nobody reading the
    // result. Measured shape, not hypothetical — it is why the rollout stops every worker it tracks.
    void this.compactorWorker?.stop();
  }

  /** A promoted exec is live work: it keeps me `parked` instead of `idle`, so neither
   * the reaper nor a task-mode root's quiescence check can end the run under it. */
  protected override get hasLiveWork(): boolean {
    for (const r of this.#repls.values()) if (r.busy) return true;
    return false;
  }

  /**
   * Is a provider call in flight? THAT is `thinking` — and it SHADOWS `running`, busy repl or not.
   *
   * The precedence used to be the other way: live work first, because both are true whenever an exec
   * was promoted, and saying "thinking" was held to hide the subprocess holding the run alive. Reversed
   * on 2026-09-23 (Xiaohu's call), and the argument is promotion itself. If a provider call is open,
   * any exec still going HAS been promoted — that is what promotion means — so it is no longer what
   * this turn is waiting on: its value arrives later as a `[loom] repl:<name>` message. `running`
   * therefore described the thing blocking nothing while hiding the thing a user's patience is
   * actually being spent on.
   *
   * NOTHING IS LOST BY IT, which is what makes this safe rather than a taste call: the busy subprocess
   * is reported as a SEPARATE field, not by the word. `cli/status.ts` prints
   * `2 repls (1 mid-exec)` beside the status and says in situ why it is spelled that way — "the word
   * is already taken by the line's first part". That field is the old justification, already satisfied;
   * what the word carried and the field cannot is the elapsed counter and "Ctrl-C to abandon", which
   * qualify the status word. With any repl busy they read `running 143s — Ctrl-C to abandon`: a hint
   * that names the wait but blames it on the one thing Ctrl-C does not abandon. Measured in the
   * incident this comes from — an exec outstanding for hours, a call then stalled, the row saying
   * `running` throughout, and the session killed
   * (`tracking:thinking-is-masked-by-any-busy-repl`).
   *
   * `hasLiveWork` is UNTOUCHED and still routes everything it routed: whether a turn may end, what
   * keeps me `parked` rather than `idle`, and `status`'s post-handoff branch — where no call is open
   * by construction, so a promoted exec between turns still reads `running`. Only the word moved.
   *
   * COVERED NOW, and it was not before: `tests/status_tree_test.ts` holds the window open with a
   * provider that blocks on the second call while a promoted exec runs. Three earlier attempts failed
   * because a scripted provider returns synchronously, so `#inFlight` was never open at a sampleable
   * moment; two execs in one turn (the fast one's answer promotes the slow one) plus a blocking
   * provider is what reaches it.
   */
  override get thinking(): boolean {
    return this.#inFlight !== undefined;
  }

  /**
   * Seconds the current provider call has been open, or undefined if none is.
   *
   * Exists because a stalled call is SILENT: before streaming, one attempt was bounded at 300s, and a
   * stalled attempt printed nothing until it fired and retried — so a run that recovers on attempt 2 shows
   * five minutes of an unchanging "thinking" and looks identical to a wedged one. It was diagnosed
   * with `sample`, twice, which is not a thing a user should need.
   */
  get thinkingSec(): number | undefined {
    return this.#inFlightSince === undefined
      ? undefined
      : Math.round((Date.now() - this.#inFlightSince) / 1000);
  }

  /** Live repls, each holding a subprocess and so charged to my `procBudget`
   * (loom-design §4 — one budget covering repls and children alike). */
  override get replCount(): number {
    return this.#repls.size;
  }

  /**
   * The slots I am spending on workers that will not move again on their own — the number behind
   * `procs_parked`, and asked for only when `procs_free` is low enough for it to be worth reading.
   *
   * EVERY KIND, and the sum has `procSpent`'s shape on purpose: my own live MCP servers cost a slot
   * each, and every child costs its whole RESERVED budget. The two therefore agree, so what this
   * reports as parked is exactly what stopping those things gives back — a count that missed one
   * kind would be the stale shape this replaces, and one that double-counted would promise a refund
   * that does not arrive.
   *
   * A child's OWN repls and servers are inside its budget and are not counted again: they are its
   * business, and it is the whole child you would stop.
   *
   * MCP is the one kind with no idleness to read. `McpLayer` offers `count` and a status BY NAME, and
   * the names cannot be enumerated; `McpConnection` carries no timestamp at all. So every LIVE server
   * counts — it holds a slot and produces nothing until it is called, which is the only sense of
   * parked a server has. An ENDED one does not: it has already given its slot back.
   */
  get parkedSlots(): number {
    return countParkedSlots(
      this.children.map((c) => ({
        slots: c.procBudget,
        idle: c.status === "idle",
        quietForSec: c.quietForSec,
        terminal: c.terminal,
      })),
    ) + (this.mcp?.count(this) ?? 0);
  }

  /**
   * My repls, for whoever is asking: `repl_list` (the agent), `/jobs` and the status row (a human at
   * the CLI) read the same thing rather than each computing it.
   *
   * AT MOST ONE CLOCK, and which one is decided here rather than by every caller: `busyForSec` while an
   * exec is outstanding, `idleForSec` while none is. They answer opposite questions — "how long has
   * this been running" versus "how long since it did anything" — so a single field whose meaning
   * depended on the `running` flag beside it is a number a reader can misread, and the direction it
   * used to be reported in was the useless one for a hung exec
   * (tracking:an-exec-can-hang-for-hours-unseen-and-unkillable). The KEY names the meaning, which is
   * why this is two optional fields and not one.
   */
  get repls(): {
    name: string;
    running: boolean;
    busyForSec?: number;
    idleForSec?: number;
    logDir: string;
  }[] {
    return [...this.#repls.values()].map((r) => {
      const busyForSec = r.busyForSec;
      return {
        name: r.name,
        running: r.busy,
        ...(busyForSec === undefined ? { idleForSec: r.idleForSec } : { busyForSec }),
        logDir: r.logDir,
      };
    });
  }

  /**
   * Everything my repls address as `workers.<name>`: the bridge's tools, and my stdin workers.
   *
   * Kept as a SNAPSHOT as well as pushed, because a repl created later copies the snapshot — pushing
   * alone leaves the next repl stale, and the snapshot alone leaves running repls stale. Driven by
   * `Rollout.refreshCatalogue`, which is the one place that decides what an agent can see.
   *
   * ONE method and one message for both, deliberately: an MCP server and a shell worker are the same kind
   * of thing to a repl — a worker of this agent's, started somewhere, addressed by name — and two pushes
   * would be two things that can arrive out of order and disagree.
   */
  setCatalogue(tools: ToolSpec[], workers: WorkerInfo[] = []): void {
    this.#catalogue = tools;
    this.#workers = workers;
    for (const r of this.#repls.values()) r.setCatalogue(tools, workers);
  }

  /**
   * The repl by that name.
   *
   * **The rule: a NAMED repl is usable without `create` exactly while `repl_list` lists it.** Not
   * listed — never started, stopped, or its process died — and `create: true` is required, because in
   * all three cases the next exec gets an empty namespace and the difference between them is history
   * the caller cannot see. So `create` means what it says: start a process.
   *
   * `default` is not an exception to that rule so much as the OTHER case, which is Xiaohu's framing
   * (2026-09-22) and the reason this reads as two sentences instead of a rule plus a footnote: naming
   * nothing means "just run this", and it always works. Naming something means asking for a separate
   * namespace deliberately, and then you own its life.
   *
   * It also could not be otherwise. Requiring `create` for `default` would make the first exec of every
   * run a refusal — 48 bare call sites in the suite and 142 doc mentions write it unconditionally — and
   * eager-spawning it so that "not listed" never covered it was measured at 48 MB and 60-130 ms per
   * agent, spent from birth: the compactor fork (`procBudget: 1`, never runs code) would hold its only
   * slot forever, and a deliberately cheap `procBudget: 1` sub-agent could no longer choose to delegate
   * at all. Being the implicit repl is also why its name cannot be typed wrong, which is what the rule
   * protects against.
   */
  #repl(name: string, create = false): { repl: Repl; fresh: boolean } {
    const found = this.#repls.get(name);
    // `create` means "a NEW namespace", so asking for one that is LIVE is a mistake worth naming:
    // silently handing back the existing repl is how two intentions come to share one namespace.
    //
    // Live, not ever-used. A stopped or dead name is free again, which is what makes `repl_stop` then
    // `create` a restart — the same reason worker names are only unique among the living. Checked
    // before the early return below, which would otherwise hand the repl back and never reach here.
    if (create && found && !found.dead) {
      throw new Error(
        `repl:${name} is already running — drop create: true to run in it, or repl_stop it first ` +
          `to start a fresh one under the same name.`,
      );
    }
    if (found && !found.dead) return { repl: found, fresh: false };
    // A dead entry is a BACKSTOP now, not the normal path: `onDied` drops one as it dies. It stays
    // because `Repl` does not require that handler — a caller owning a single repl (a test) wires none.
    if (found) this.#repls.delete(name);
    // Not listed and no `create`: refused. Measured, which is why the never-used half exists: one
    // session used eight repls, seven of them once or twice, and three execs died instantly on `F is
    // not defined` because a helper had been defined in a different one. The prompt already warned that
    // repls do not share variables — it was in that session's prompt — so prose was not the fix.
    //
    // A STOPPED or DEAD name is refused on the same terms, and that is Xiaohu's call, 2026-09-22. It
    // used to be re-created silently, which made `repl_run({name})` mean either "continue where I was"
    // or "start over with nothing" depending on history no reader could see. Two messages rather than
    // one, because the fixes differ: a name never used is probably a typo or the wrong repl, while a
    // name that HAD a process tells the agent its variables are gone for good.
    if (!create && name !== DEFAULT_REPL) {
      const listed = [...this.#repls.keys()].map((n) => `'${n}'`).join(", ") || "none";
      throw new Error(
        this.#spawned.has(name)
          ? `repl:${name} is GONE — it was stopped, or its process died, so its variables cannot be ` +
            `recovered. Pass create: true to start a fresh process under that name (listed: ${listed}).`
          : `no repl named '${name}' (you have: ${listed}). Variables are NOT shared between repls, so ` +
            `a helper defined elsewhere will be undefined here. Either run this in a repl you already ` +
            `have, or pass create: true to start '${name}' deliberately.`,
      );
    }
    // A repl is a subprocess, so it is charged to the same budget children are. The
    // check lives here because this is the only place one is created.
    if (this.procFree < 1) {
      throw new Error(
        `process budget exhausted: ${this.procBudget} in use — repl_stop another repl or stopWorker a worker before starting '${name}'`,
      );
    }
    const repl = new Repl({
      name,
      workdir: this.workdir,
      // MY folder, not the run's: `<my dir>/repl/<name>/`. This is the callsite that produced
      // `w-2-default.log` — a file beside the one `describe()` advertised.
      logDir: replLogDir(this.logDir, name),
      bridgeUrl: this.init.bridgeUrl,
      token: this.token,
      workerId: this.id,
      depth: this.depth,
      catalogue: this.#catalogue,
      workers: this.#workers,
      readAlso: this.init.readAlso,
      library: this.init.library,
      writeAlso: this.init.writeAlso,
      denyWrite: this.init.denyWrite,
      tmpDir: this.init.tmpDir,
      caps: this.init.caps,
      maxInlineBytes: this.init.maxInlineBytes,
      maxInlineImages: this.init.maxInlineImages,
      attachmentLimits: this.#provider.attachmentLimits,
      // What MY transcript already holds, so a payload that pushes this conversation past the provider's
      // per-REQUEST attachment cap is delivered with a note naming what later requests now leave out
      // (`providers/attachment_cap.ts`: the cap is per request, and a request re-sends everything).
      attachedNow: () => attachmentsInTranscript(this.transcript, this.#provider.attachmentLimits),
      // ALL output goes one way: into my own queue, as a message I will drain at the
      // next safe point. Never spliced into the transcript directly — a promoted exec can
      // finish between an assistant tool_calls turn and its tool results.
      // The time `run()` could not charge, because the exec outran its wait window and `run()` had already
      // returned. Measured: without this, `llmMs + execMs` explained only 68% of wall clock across 19
      // SWE-bench trials — two of them hiding 1743s of real work in backgrounded execs.
      onPromotedMs: (ms) => {
        this.#usage.execMs += ms;
      },
      // RELEASED on death, not lazily on the next use of this name. A dead repl left in the map is
      // charged to `procBudget` (`replCount` is `#repls.size`), listed by `repl_list` as an ordinary
      // idle repl — `running` is `busy`, which a corpse also is not — and its two log handles stay
      // open, because the replacement path deletes the entry without closing it. So a crashed repl used
      // to cost a process slot the agent could not see or reclaim, and `procs_free` understated the
      // truth for the rest of the session.
      onDied: () => {
        // Guarded by identity, not by name: if this name already holds a REPLACEMENT, dropping it
        // would delete a live repl on the strength of an older one's death.
        const cur = this.#repls.get(name);
        if (cur?.dead !== true) return;
        this.#repls.delete(name);
        // Closes the log handles and reaps whatever is left of the process tree. Nothing awaits it:
        // this runs on the repl's read loop, and the name is already free.
        void cur.close().catch(() => {});
        this.init.onProgress?.();
      },
      onOutput: (blocks) => {
        if (this.terminal) return; // nobody will read this queue again
        this.inputQueue.push({
          from: this.id,
          name,
          at: Date.now(),
          kind: "output",
          source: "repl",
          blocks,
        });
        this.init.onProgress?.();
      },
    });
    this.#repls.set(name, repl);
    // Did a name that HAS ALREADY HAD a process just get another one? Only `default` can reach this
    // silently now — every other name needs `create`, and a caller passing it knows what it asked for —
    // but `default` is the most-used repl, and a crash of it followed by an exec would otherwise read
    // exactly like continuing in the namespace that died.
    const fresh = this.#spawned.has(name);
    this.#spawned.add(name);
    return { repl, fresh };
  }

  /** Fire-and-forget: nobody awaits a child (loom-design §6). */
  start(): void {
    // An unexpected throw in the loop must still settle `done`, or the rollout waits
    // on a worker that will never speak again. The catch is the backstop for bugs;
    // expected failures (provider, dispatch) are handled inside the loop.
    this.#loop()
      .catch((e) => {
        if (this.terminal) return;
        this.output.notice(
          `[loom] worker crashed: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}\n`,
        );
        this.finish("failed", 1);
      })
      .finally(() => this.settleDone());
  }

  async #loop(): Promise<void> {
    // The initial task — or, for a root with none, the user's first message (`firstReadAwaitsUser`).
    let msgs = this.#take(await this.read(this.#firstReadAwaitsUser));
    // THE OPENING goes BEFORE that first message, then the first message and whatever arrived meanwhile (a
    // server it started may push while it connects) are one turn, as they would have been without it.
    if (msgs !== null && this.init.opening?.length) {
      await this.#opening(this.init.opening);
      msgs = this.#take([...msgs, ...this.inputQueue.drain()]);
    }
    // Not once `read()` has said the run is over: see the same guard at the bottom of the loop.
    if (msgs !== null) await this.#maybeCompact();
    while (msgs !== null) {
      // Not only `read()`'s null: a tool-call turn drains the queue without reading, and while I am
      // `stopping` that drain holds my children's teardown handoffs — a turn on them is aborted unread.
      // Stamped as it lands, so a trace can answer "where did the time go" without a second source.
      // `at` is dropped by every provider: each one REBUILDS the wire message explicitly ({role, content},
      // verified in bedrock.ts and openai.ts) rather than spreading, so an extra key never reaches
      // an API. Resume tolerates it for the same reason — `ChatMessage` is `Record<string, any>`.
      const at = Date.now();
      for (const m of msgs) this.#push({ ...stored(m), at });
      // Appended, so no longer only in `#taken`: the same synchronous step, so no frame sees them twice.
      this.#taken = [];
      this.#steps++;
      // The transcript just grew, so persist it: a kill after this point costs at most the turn in
      // flight rather than the whole conversation.
      this.persistTrace();
      this.init.onTurn?.();

      for (const m of msgs) {
        if (m.kind === "handoff") {
          this.init.onProgress?.();
        }
      }

      let turn;
      const t0 = Date.now();
      this.#attempts = 0;
      this.init.onProgress?.();
      const abort = new AbortController();
      this.#inFlight = abort;
      this.#inFlightSince = t0;
      // Nudge the observer while the call is open, so the elapsed seconds actually advance.
      //
      // The row redraws when the store commits and nothing commits during a silent wait, so without
      // this the number would freeze at its first value — correct only when it is not needed. The
      // interval lives HERE rather than in the TUI for the reason `tui.tsx` has none: it exists only
      // while a provider call is open, so it cannot repaint the live region while you type. Cleared in
      // the same `finally` that clears the timer, or a pending interval keeps the process alive.
      // Not a poll under `loom/AGENT.md`'s rule: what changes is the elapsed seconds, a clock a person
      // reads, and the passing of time sends no event to react to.
      const ticker = this.init.onProgress
        ? setInterval(() => this.init.onProgress?.(), PROGRESS_TICK_MS)
        : undefined;
      try {
        // Bounded from OUT HERE, not inside the SDK: the stall watchdog (`withTurnDeadline`) times the
        // first stream event and every silence after it. An SDK timeout can only cut off an attempt that
        // reached the wire; a call that wedges BEFORE the first byte — credential or region resolution,
        // signing — is invisible to it. That
        // was measured: 34 minutes of `thinking` with no socket and no CPU, unkillable because the
        // promise never settled, so the loop's catch never ran and Ctrl-C had nothing to land on.
        // THE LATCH: an interrupt that landed while no call was open (inside an exec) ends the turn here.
        // The same `DOMException` shape `interrupt()` aborts a call with, on purpose: the catch's interrupt
        // branch keys on that shape, so it owns this refusal and the abort, and nothing else.
        if (this.#interrupted) throw new DOMException("interrupted by the user", "AbortError");
        await this.#adoptPending();
        await this.#refreshProvider();
        // THE ONE PLACE A TRANSCRIPT LEAVES FOR A MODEL (card t20261124-051901-6a51).
        //
        // Every provider takes THIS array — `generate(messages, tools, opts)` — and rebuilds its own wire
        // shape from it downstream (`toAnthropic`, `toMessages`, `toConverse`), which is what makes one
        // hook here cover all of them, the compaction fork and every sub-agent: they are all this loop. A
        // hook per adapter would be one place per provider to forget, and the next provider would start
        // uncovered.
        //
        // THE ARRAY SENT IS THE TRANSCRIPT ITSELF: every message in it was masked as it entered (`#push`),
        // so the request and the stored history are the same bytes - a prompt cache keeps hitting, and an
        // exit-time re-mask of old messages (which a newly registered value would change) never happens.
        // A list that cannot be read THREW at the push that read it, so nothing unmasked is here.
        const call = () =>
          withTurnDeadline(
            (signal, onWire, onEvent, onRestart, onRefused) =>
              this.#provider.generate(this.transcript, nativeSchemas(), {
                signal,
                onWire,
                // Every refusal the SDK retried silently, so a deadline can name it (`refusedClause`).
                onRefused,
                // EVERY stream event re-arms the stall watchdog. Without it a streamed answer is bounded
                // by the first-event clock as a WHOLE, and a long healthy answer is killed at 120 s.
                onEvent,
                // A retry after a mid-stream failure is a new request: first-event bound again.
                onRestart,
                // MARKED, not inferred. `nativeSchemas()` is sent by every agent including the
                // compactor — a fork misses the prefix cache if its tool list differs — so this is the
                // only thing that says which kind of call this is.
                ...(this.init.purpose ? { purpose: this.init.purpose } : {}),
              }),
            {
              signal: abort.signal,
              // A PROVIDER THAT REPORTS NO EVENTS IS TIMED AS A WHOLE, so it needs the whole-call number
              // and not the first-event one. `withTurnDeadline` already behaves correctly here — with no
              // `onEvent` its `ms` bounds the entire call — but `FIRST_EVENT_MS` budgets prefill, not
              // prefill PLUS generation, and would kill a healthy long turn (`nonStreamTurnMs`).
              //
              // An explicit `firstEventMs` still wins: it is a test seam, and a test that shortens the
              // bound must keep shortening it. Read per turn because `streams` can flip mid-session, on
              // the turn bedrock discovers the stream action is denied.
              //
              // THEN THE ENVIRONMENT, then the non-stream number: `LOOM_FIRST_EVENT_MS` is the door for a
              // proxy that BUFFERS the whole reply — it accepts the stream action, so `streams` stays
              // true and the 8-minute fallback below never applies, while nothing arrives until the
              // generation is done (`retry.ts`, `turnBoundMs`). The env is read through the function
              // rather than here so the default, the junk fallback and its one warning live in one place.
              ms: this.init.firstEventMs ?? turnBoundMs(this.#provider.streams),
              silenceMs: this.init.silenceMs,
              label: "the model",
              // DROP THE CLIENT WHEN THE DEADLINE FIRES. Without this the retry re-enters the same
              // memoised credential resolution — the thing that was wedged — so the second attempt could
              // only fail the same way; `retry.ts` says so at length under `PREWIRE_MS`. Optional on the
              // interface because only a provider that caches a client has anything to drop.
              onDeadline: () => this.#provider.discardClient?.(),
            },
          );
        // THE REPAIR PATH for a poisoned history (`#repair`): a request refused as INVALID would be refused
        // again on every later turn, because the history is re-sent. So the history is changed and the
        // request sent again AT ONCE, in this turn: what the refused request ADDED is rewritten as text
        // (`../refused_turn.ts`), then — if that did not cure it — the whole history; a request refused
        // for its LENGTH is compacted instead (at most `MAX_COMPACTIONS` in a row, counted apart from the
        // rewrites, of which there are at most two). A repair that changes nothing is no repair: then the
        // turn fails with the provider's own words, ONCE. The model's next
        // answer is to the rewritten history, which tells it what it tried and why it was refused, so it
        // carries on from there — the same "add the error and let the agent continue" as before, without
        // the harness ever having to know which block the provider meant.
        //
        // It used to end the turn after one repair and send its notice as the next turn. Nothing bounded
        // that across turns, and a repair that swapped a placeholder for a placeholder counted as done:
        // 5,347 refusals in one 30-minute rollout (WebArena, 2026-12). Anything else — a throttle, an
        // interrupt — is thrown exactly as it always was.
        //
        // ONE EXCEPTION IS RE-SENT, AND IT IS NOT A REFUSAL: a turn whose reasoning ran into the output cap
        // with no answer (`ReasoningOnlyTurn`). Nothing in the request is wrong — how long a model thinks is
        // sampled — so the SAME request goes again, unchanged and so still cached, at most
        // `REASONING_RETRIES` times; a model that thinks past the cap every time still ends the turn, with
        // the provider's own sentence and the number of attempts that all came back the same.
        for (let redraws = 0;;) {
          this.#attempts++;
          try {
            turn = await call();
            this.#compactedForLength = 0;
            this.#rewrote = "none";
            break;
          } catch (e) {
            // What a reasoning-only turn was BILLED: the provider reported it, so unlike a refusal's line
            // this one carries tokens, and they count toward the worker's totals (not toward `turns`).
            const spent = e instanceof ReasoningOnlyTurn ? e.usage : undefined;
            // AN ATTEMPT THAT FAILED IS A LINE TOO (issue #6, follow-up to #4). Written BEFORE the repair
            // below, so the 400 that a repair then cures is in the file: it was a call that was made,
            // it was refused, and a harness reconciling spend against attempts needs to see it. The line
            // carries no token fields, because a refused request reported no usage — `0` would be a claim —
            // EXCEPT a reasoning-only turn's (`spent`), which is an answer the provider did report and bill.
            this.#usageLog.add({
              at: Date.now(),
              agent: this.name,
              ...(this.init.providerSpec ? { model: this.init.providerSpec } : {}),
              status: "error",
              attempt: this.#attempts,
              ...(this.#provider.streams === false ? { streamed: false } : {}),
              ...(this.#attempts > 1 ? { retryOf: this.#attempts - 1 } : {}),
              ...usageFailure(e),
              ...(spent
                ? {
                  input: spent.input,
                  cacheRead: spent.cacheRead ?? 0,
                  cacheWrite: spent.cacheWrite ?? 0,
                  ...(spent.cacheWrite1h ? { cacheWrite1h: spent.cacheWrite1h } : {}),
                  output: spent.output,
                }
                : {}),
            });
            if (e instanceof ReasoningOnlyTurn) {
              if (spent) {
                this.#usage.input += spent.input;
                this.#usage.output += spent.output;
                this.#usage.cacheRead += spent.cacheRead ?? 0;
                this.#usage.cacheWrite += spent.cacheWrite ?? 0;
              }
              // Never past an interrupt: an abort that landed as the answer did is a decision.
              if (redraws < REASONING_RETRIES && !abort.signal.aborted) {
                announceReasoningRetry("the model", redraws + 2, REASONING_RETRIES + 1);
                this.logs.writeLine(
                  `[loom] ${e.message}; sending the same request again (attempt ${redraws + 2}/${
                    REASONING_RETRIES + 1
                  })`,
                );
                redraws++;
                continue;
              }
              if (redraws > 0) {
                throw new ReasoningOnlyTurn(
                  `${e.message} (the same on all ${redraws + 1} attempts)`,
                  e.usage,
                );
              }
              throw e;
            }
            if (!(e instanceof ProviderRejection) || abort.signal.aborted) throw e;
            if (await this.#repair(e)) continue;
            throw this.#unrepaired(e);
          }
        }
        // Accumulated per worker, because "which agent burned the context" is the question
        // a sub-agent tree makes hard to answer after the fact.
        //
        // A turn is counted whether or not TOKENS were reported: a turn happened either way, and
        // gating the counter on `usage` meant every scripted run — a gym trial's oracle, every
        // e2e test — reported zero turns while plainly taking several.
        this.#usage.turns++;
        if (turn.usage) {
          this.#usage.input += turn.usage.input;
          this.#usage.output += turn.usage.output;
          this.#usage.cacheRead += turn.usage.cacheRead ?? 0;
          // Accumulated, not merely read for `lastInput` below. A write is a cost, and one that only shows
          // up as a subtraction is one nobody checks.
          this.#usage.cacheWrite += turn.usage.cacheWrite ?? 0;
          // The context the model actually READ, which with caching on is NOT `input` — that
          // counts only the uncached remainder (measured: 432 billed against 4432 cached for the
          // same 4864-token context). Compaction reasons about context size, so it must see the
          // sum or it reads a few hundred tokens and never fires.
          this.#usage.lastInput = turn.usage.input + (turn.usage.cacheRead ?? 0) +
            (turn.usage.cacheWrite ?? 0);
          // ONE LINE PER CALL, APPENDED NOW — not in a summary at close, which a kill never reaches. An
          // evaluation harness reads loom's tokens and cost from this file, and a step cancelled on
          // timeout is exactly the call a close-time summary would lose (issue #4).
          this.#usageLog.add({
            at: Date.now(),
            agent: this.name,
            ...(this.init.providerSpec ? { model: this.init.providerSpec } : {}),
            status: "ok",
            attempt: this.#attempts,
            // WHICH PATH THE CALL TOOK, read after it: a stream refused mid-call has already fallen back.
            ...(this.#provider.streams === false ? { streamed: false } : {}),
            ...(this.#attempts > 1 ? { retryOf: this.#attempts - 1 } : {}),
            input: turn.usage.input,
            cacheRead: turn.usage.cacheRead ?? 0,
            cacheWrite: turn.usage.cacheWrite ?? 0,
            ...(turn.usage.cacheWrite1h ? { cacheWrite1h: turn.usage.cacheWrite1h } : {}),
            output: turn.usage.output,
          });
          this.#firstRequestTokens ??= this.#usage.lastInput;
          this.#staleSinceSwap = false;
        }
        const llmMs = Date.now() - t0;
        this.#usage.llmMs += llmMs;
        // ONE LINE PER TURN, so a stall bound can be argued from a distribution instead of an
        // instinct. Nothing recorded per-turn model latency before this: `handoff.log` lines carry no
        // timestamps, `conversation.jsonl` has no timing field at all (its `elapsed_ms` values are repl
        // execution times, not provider latency), and `thinkingSec` drives the status row and is then
        // discarded. `meta.json` persists `usage.llmMs` and `usage.turns`, which gives a per-worker MEAN
        // and cannot show a TAIL — and a deadline is a statement about the tail, so the mean is the one
        // statistic that could not settle the question.
        //
        // Deliberately not a metrics system: an append to the log this worker already opens, parseable
        // with `grep -o 'model [0-9]*ms'`. It carries the CONTEXT SIZE too, because latency scales with
        // it — a 4s turn on 8k tokens and a 90s turn on 190k are the same health, and a bound derived
        // without that number would be derived from the wrong population. Written on the SUCCESS path
        // only: a fired deadline is already logged, with its own bound named, by the loop's catch.
        //
        // And the SPLIT of that context, because a cache question cannot be answered from the sum:
        // replaying 19,349 of these lines against the cache rules (2026-09-27) could only MODEL where the
        // reads and writes went, and `meta.json` keeps per-worker totals only. Appended after `tokens`, so
        // anything matching the older prefix still matches.
        const u = turn.usage;
        const split = u
          ? ` (cache read ${u.cacheRead ?? 0}, write ${u.cacheWrite ?? 0}${
            u.cacheWrite1h ? ` of which 1h ${u.cacheWrite1h}` : ""
          }, uncached ${u.input}; out ${u.output})`
          : "";
        this.logs.writeLine(
          // The SPEC last, so a mixed tree's log says which model each turn went to (a sub-agent may run
          // on another provider than its parent), and every older prefix still matches.
          `[loom] turn ${this.#usage.turns}: model ${llmMs}ms, context ${this.#usage.lastInput} tokens${split}` +
            (this.init.providerSpec ? ` on ${this.init.providerSpec}` : ""),
        );
        this.init.onProgress?.();
        this.#inFlight = undefined;
        this.#inFlightSince = undefined;
        // A turn that ANSWERED ends any refusal: it describes the last call, not the conversation.
        this.#refusal = undefined;
      } catch (e) {
        this.#inFlight = undefined;
        this.#inFlightSince = undefined;
        // Whatever this call ended in is the one `refusal` describes — set again below if it is one.
        this.#refusal = undefined;
        // STOPPED, not failed: `stop()` aborted this call (`cancelInFlight`) and has already handed off for
        // me. Going on would print a "provider error" that never happened and call `read()`, which hands off
        // a SECOND time — measured: two `stopped` handoffs from one ending, the second saying "provider
        // error: worker stopped" — and then parks for ever on a queue nobody will write to.
        // The one exit from this catch that leaves the latch (`#interrupted`) set: harmless, since a
        // terminal worker never starts another call.
        if (this.terminal) return;
        // An interrupt is a DECISION, not a failure. The transcript is clean — the abort
        // happened before any assistant message was pushed — so the turn can simply be
        // retried, or redirected, from whatever is said next.
        //
        // Keyed on the latch AND the shape: the latch stays set until the turn ends, so any other throw
        // while it is set (building a provider, say) is still a failure and reaches the provider-error
        // branch below. Only the gate's refusal and `interrupt()`'s abort are this `AbortError` — the
        // deadline wrapper rejects with the caller's own abort reason (`withTurnDeadline`).
        if (this.#interrupted && e instanceof DOMException && e.name === "AbortError") {
          this.#interrupted = false;
          this.output.notice(
            "[loom] interrupted by you before that turn finished. Nothing was lost — " +
              "say what to do instead.\n",
          );
          // Park for something NEW **only when nothing queued is from the USER**.
          //
          // The watermark is here for a real reason: with a live child the queue is never empty, so a plain
          // `read()` started the next provider call at once and Ctrl-C could not reach the prompt however
          // many times it was pressed. But it could not tell a child's handoff from a message you typed, and
          // so it ignored both.
          //
          // Reported 2026-09-21 and reproduced exactly: a stalled call, two messages typed while waiting,
          // Ctrl-C. The first had already started its turn so it landed; the second was below the watermark
          // and sat unread — `queue=1`, status `running`, forever. It was not lost (a third message would
          // have delivered both, since `read` drains everything once woken) but nothing said so, and the
          // session had to be killed. Xiaohu's framing is the right one: Ctrl-C should abort the request and
          // RESUME THE LOOP, and resuming while ignoring what you already said is not resuming.
          //
          // So: your input wins immediately; a queue of nothing but handoffs still parks, which keeps the
          // property the watermark was added for.
          msgs = this.#take(await this.read(true));
          continue;
        }
        // THE ONE PLACE A CONTENT REFUSAL IS HANDLED, whichever provider raised it (`ContentRefusal`).
        // Nothing here or upstream retries it — the same content is refused again — so it differs from
        // any other provider error only in what it SAYS and in what it is recorded as: the notice names
        // the provider's refusal and why "continue" will not help, and `refusal` is what a task run's
        // outcome (`RolloutResult.outcome`) and a compaction's fallback read.
        this.#refusal = e instanceof ContentRefusal ? e : undefined;
        this.output.notice(
          (e instanceof ContentRefusal
            ? refusalNotice(e)
            : `[loom] provider error: ${e instanceof Error ? e.message : String(e)}`) + "\n",
        );
        // A provider error is usually TRANSIENT — a 429 or a 503 that outlived the retry
        // budget — so whether it should be fatal depends on whether anyone can retry.
        //
        // A TASK run has nobody: no further input is coming, and a gym needs the non-zero exit to
        // score it. Fail. Read through `fatalOnProviderError` rather than `endOnIdle`, so this branch
        // names the policy it is applying instead of borrowing the lifetime flag.
        //
        // A conversation has you. Failing there makes a rate limit unrecoverable: the
        // worker goes terminal, and the next thing you type is refused with "w-1 (root) is
        // failed — it cannot be sent to", which loses the whole session to a hiccup. So
        // hand the error off and park instead; saying "continue" retries with the same
        // transcript, because nothing was appended to it.
        if (this.fatalOnProviderError) {
          this.finish("failed", 1);
          return;
        }
        msgs = this.#take(await this.read());
        continue;
      } finally {
        // ALWAYS, including on a throw: a pending interval keeps the process alive, which would make a
        // short task-mode run hang after its work was done — the same trap `withTurnDeadline` documents
        // for its timer. Two hand-placed clears in divergent branches is the shape that leaks one.
        if (ticker !== undefined) clearInterval(ticker);
      }
      const shown = turn.text ? this.init.shownFor?.(turn.text) : undefined;
      this.#push({
        role: "assistant",
        from: "agent",
        ...(shown ? { shown } : {}),
        // When the provider call RETURNED. The gap from the previous message's `at` is that call's
        // latency, which is the number every "why is a turn slow" question needs.
        at: Date.now(),
        content: turn.text,
        // Stored, never displayed: `cli/transcript.ts` renders `content`, so thinking stays out of the
        // screen while staying in the history the next request is built from. Providers put it back on
        // the wire in their own spelling (`reasoning_content` / `reasoningContent`).
        //
        // **On BEDROCK this is the SIGNATURE, and on Opus 5 a summary beside it.** Anthropic returns the
        // thinking ENCRYPTED as `signature`, a base64 blob whose length tracks the effort spent (measured: 768
        // chars for an arithmetic question, 2,128 for a proof, 7,628 for a debugging one), and `parseTurn`
        // keeps it so `toConverse` can hand it straight back — its only valid use; it is ciphertext, never
        // read. `text` is "" except on Opus 5, which is sent `thinking.display: "summarized"`
        // (`bedrock.ts` `streamingFields`) and returns a readable SUMMARY there — stored and sent back with
        // its signature (measured 2026-09-25: a three-turn tool loop on us.anthropic.claude-opus-5 accepted
        // it). A vLLM-served model returns its reasoning as plain text with no signature.
        ...(turn.reasoning ? { reasoning: turn.reasoning } : {}),
        ...(turn.toolCalls.length
          ? {
            tool_calls: turn.toolCalls.map((c) => ({
              id: c.id,
              type: "function",
              // `{}` for a call that did not parse (`ToolCall.unparsed`): this message is REPLAYED
              // verbatim (`openai.ts` `toMessages` passes `tool_calls` through), so it has to be JSON a
              // provider accepts — and the tool result answering the call is where the truncation is said.
              function: { name: c.name, arguments: JSON.stringify(c.arguments) },
            })),
          }
          : {}),
      });

      if (turn.toolCalls.length) {
        // ALL AT ONCE, results appended in CALL order.
        //
        // This was a `for … await`, which meant two `repl_run`s in one turn serialised: the second
        // did not start until the first's wait window closed, so asking for two things at once cost
        // twice the latency of asking for one. Dispatching together gives them ONE shared window —
        // each exec's promotion timer starts at the same instant — so the whole turn's work either
        // lands together in one batch of results, or the slow ones are promoted together.
        //
        // Serial dispatch was not protecting anything: `#repl()` is synchronous end to end (budget
        // check, create, register), so two calls cannot interleave inside it, and `procSpent` is
        // DERIVED from live children rather than a counter that could be double-spent. What is
        // genuinely given up is the order of `repl_stop` + `repl_run` on the SAME name in one turn,
        // which becomes a race — a pairing with no sensible meaning anyway.
        //
        // The results are pushed in call order regardless of which finished first, because a
        // provider requires every `tool_call` to be answered and reading them in the order they
        // were asked is what makes the transcript legible.
        await this.#answer(turn.toolCalls);
        // Every result for this turn is now appended, so NOTHING is outstanding — which is the
        // real precondition for rewriting history. A handoff also satisfies it, but only
        // sufficiently: an agent working through a long tool-call loop hands off almost never,
        // and that is precisely the run that fills the context. Compacting only at handoffs
        // would have missed the case it exists for.
        await this.#maybeCompact();
        // NON-blocking: an agent must not park with work in flight.
        msgs = this.#take(this.inputQueue.drain());
        continue;
      }

      // Stopped producing. The response goes in my public buffer; read() then finds
      // the queue empty, so it flushes — that flush IS the handoff — and parks me.
      // Newline-terminated: a buffer holds an unterminated line, and a "blocked"
      // handoff does not promote partials — an agent's response is a complete line.
      if (turn.text) this.output.write({ type: "text", text: turn.text + "\n" });
      msgs = this.#take(await this.read());
      // `null` is the END — a task-mode root gone idle, or a stop releasing me — so there is no next turn
      // for a summary to serve. Compacting anyway spawned a compactor for a finished conversation, and a
      // task run's `done` waited for it (up to the whole compaction clock: 180s in production).
      if (msgs === null) break;
      await this.#maybeCompact();
    }
    // read() returned null: the tree is quiescent (task-mode root) or we were
    // reaped. The final handoff has already been emitted by read().
    this.settleDone();
  }

  /**
   * THE OPENING (`AgentWorkerInit.opening`): one turn the HARNESS takes before the first message — a notice,
   * then one assistant turn of `repl_run` calls REALLY dispatched as the model's are, and their real results;
   * from then on ordinary history (persisted, cached, compacted, archived). Its messages carry `from: "loom"`,
   * `about: { kind: "opening" }`. Fixed ids, fixed code, no `elapsed_ms`: two runs send the same bytes (the
   * prompt cache). The calls run ONE AT A TIME (work that should be concurrent goes inside one call, as the
   * mounts do: `acp/protocol.ts` `mountCalls`): concurrent execs in one repl count each other's open fetches as
   * their `resources`, and one exec holding every report would pass the repl's output cap, whose preview names
   * this run's log path — either way the bytes would differ from run to run.
   */
  async #opening(codes: string[]): Promise<void> {
    const about = { kind: "opening" as const };
    const calls: ToolCall[] = codes.map((code, i) => ({
      id: `loom_opening_${i + 1}`,
      name: "repl_run",
      arguments: { code },
    }));
    this.#push({ role: "user", from: "loom", about, at: Date.now(), content: OPENING_NOTE });
    this.#push({
      role: "assistant",
      from: "loom",
      about,
      at: Date.now(),
      content: "",
      tool_calls: calls.map((c) => ({
        id: c.id,
        type: "function",
        function: { name: c.name, arguments: JSON.stringify(c.arguments) },
      })),
    });
    this.#inOpening = true;
    try {
      for (const c of calls) await this.#answer([c]);
    } finally {
      this.#inOpening = false;
    }
    this.persistTrace();
    this.init.onTurn?.();
  }

  /**
   * Run one assistant turn's tool calls and append their results: ALL AT ONCE, results in CALL order (see
   * the loop). In the opening a result keeps no `elapsed_ms`, the one byte that differs between two runs.
   */
  async #answer(calls: ToolCall[]): Promise<void> {
    this.#answeredThisTurn = false;
    this.#answered = Promise.withResolvers();
    //
    // EVERY CALL ANSWERED, even by a dispatch that THROWS. Handlers are written to reply rather than
    // throw, but one that throws anyway used to reject this `Promise.all`: the assistant turn with
    // its `tool_calls` was already in the transcript, no result was ever appended, and the throw left
    // the loop — "worker crashed", terminal, with a call and no result as the last thing on disk
    // (measured: `tests/poisoned_history_test.ts`, a `repl_list` that throws). The throw becomes
    // that call's result instead, so the model reads it and the pairing holds; the person still sees
    // it as a notice, because it is a loom bug and not the model's.
    // The fault of the INSTALLATION, held to be thrown after every call is answered.
    let unavailable: unknown;
    const replies = await Promise.all(
      calls.map((c) =>
        this.#dispatch(c).catch((e): ChatMessage => {
          const why = e instanceof Error ? e.message : String(e);
          // KEPT, not swallowed. `repl_run` rethrows this one because a repl that cannot exist is
          // not an answer to a tool call (deno_cli.ts), and the catch below is designed to keep an
          // answered call paired - not to convert "this machine cannot run a repl" into something
          // the model is invited to retry. The reply still happens (the transcript pairs, the
          // reason is in context); the RUN ends at the end of this turn.
          if (e instanceof ReplUnavailableError && unavailable === undefined) unavailable = e;
          this.output.notice(`[loom] ${c.name} threw inside loom: ${why}\n`);
          return {
            role: "tool",
            name: c.name,
            tool_call_id: c.id,
            content: [{ type: "text", text: `[loom] ${c.name} failed inside loom: ${why}` }],
          };
        })
      ),
    );
    // Stamped on arrival: the gap from the assistant message is how long the TOOLS took, which is
    // what separates provider latency from work done in the repl.
    const toolAt = Date.now();
    for (const r of replies) {
      if (this.#inOpening && r.meta) {
        const { elapsed_ms: _, ...meta } = r.meta;
        r.meta = meta;
      }
      this.#push({ ...r, from: "tool", at: toolAt });
    }
    // THROWN OUTSIDE that catch, and here rather than in the handler: the transcript now pairs, so
    // a fault of the installation can fail the run the way any other harness fault does. This is the
    // difference between a build that is told what it is missing (CLI exit 1, `main.ts`) and one that
    // answers 0 having done nothing, which is the bug this whole change is about.
    if (unavailable !== undefined) throw unavailable;
  }

  /**
   * Compact if the context has grown past the threshold.
   *
   * Called at both points where **nothing is outstanding**: after `read()` (a handoff just
   * happened) and right after a turn's tool results are all appended. The second matters more
   * than it looks — an agent grinding through a long tool-call loop hands off almost never, and
   * that is exactly the run that fills the context, so a handoff-only hook would miss the case
   * compaction exists for.
   *
   * **Two thresholds, because a background summary lands late.** At the SOFT mark (`SOFT` of
   * `maxContext`) the summarising call is fired and the agent keeps working; the swap happens at a
   * later safe point. But context keeps growing meanwhile, so a run that fills fast could pass the
   * model's real limit before the summary arrives — at the HARD mark (`HARD`) it therefore compacts
   * SYNCHRONOUSLY and eats the pause. The hard path should almost never run; when it does it saved
   * the session.
   *
   * **Both are FRACTIONS of `--max-context`, which is why that flag is the window and not a
   * trigger.** They were `compactAt` and `compactAt * 1.3`, and that arithmetic could put the hard
   * mark past the window it exists to stay under: `--compact-at 180000` on a 200K model made the
   * hard mark 234,000, so the request the hard path protects against was refused before the path
   * could ever run. Any soft mark above 0.77x the window had the same hole. Stated as fractions the
   * hard mark is below the limit by construction.
   *
   * **`MIN_GROWTH` gates the soft path only.** It exists so compaction cannot thrash — measured
   * seven times in one short run — but at the hard mark thrashing is the better outcome: a transcript
   * that reaches 0.9 of the window in under twelve messages (one big `read`, a long tool result) was
   * otherwise refused a compaction at exactly the point it could not survive without one, which is
   * the same silent-failure shape as a notice nothing renders.
   *
   * **The summariser is a FORK of me**, spawned by the harness rather than by me: same system prompt,
   * same tool schemas, my own messages as its history, and one `[loom]` instruction appended. See
   * `compactor.ts` — including why it is not my child and why its report is not its handoff.
   */
  async #maybeCompact(): Promise<void> {
    // Splice in a finished summary first: it is free, and it is what the next request will carry.
    this.#applyPending();
    // A COMPACTOR DOES NOT COMPACT — the one exemption, and it is a property of the worker rather than
    // of a number. A fork's history IS THE PARENT'S WHOLE HISTORY, which is above the HARD mark by
    // construction — that is the arithmetic that fired the compaction in the first place — so left to
    // the numbers it would compact the conversation it was just handed, and it would now do so on its
    // very first turn with more certainty than when it was resumed from the 60% slice. This was
    // `maxContext: 0` at the spawn site while 0 meant never-compact, so the
    // guard and the config switch were the same line — and that switch is the mode audit item 9
    // removed. `maxContext` is now positive for every worker, so a reader of this function can no
    // longer be looking at an agent that never compacts.
    //
    // A fork also gets no `compactor` (`rollout.ts #compactorFor` omits it), and that is NOT a
    // substitute for this line: `#compact` writes the archive BEFORE it reaches `if (!spawn) throw`,
    // so a fork without this guard still archives a slice of its own and only then fails. Measured by
    // deleting this line: `compaction_fork_test` fails on archive ownership, which is the assertion
    // that says every `history-<n>.jsonl` is in the folder of the agent whose history it was.
    if (this.init.purpose === "compaction") return;
    const max = this.init.maxContext;
    const used = this.#contextTokens();
    if (used < max * SOFT) return;
    if (this.#compaction.is === "running") return; // already running; refuse rather than queue
    const hard = used >= max * HARD;
    if (!hard) this.#hardTried = false; // back under the mark: the next emergency gets its one go
    // Enough new material to be worth summarising. Without this the loop thrashes: compacting
    // leaves the context still over the threshold (the system prompt alone may exceed it), so it
    // compacts again on the very next turn — seven times in one short run, measured.
    //
    // The HARD mark overrides it ONCE per episode. Overriding it unconditionally reintroduced the
    // thrash it exists to prevent, in the one place that cannot afford an extra provider call per
    // turn: when a summary is DISCARDED (not smaller than what it replaced) the override fires again
    // next turn, and again, for as long as context stays high — measured here, three summariser calls
    // in one short run, none of which landed. One attempt is what the emergency needs; if that one is
    // discarded, `MIN_GROWTH` governs the retry like any other.
    const grown = this.transcript.length >= this.#compactedAt + MIN_GROWTH;
    if (!grown && (!hard || this.#hardTried)) return;
    if (!grown) this.#hardTried = true;
    // `running` BEFORE the call, so there is no moment it is running and unmarked. The `finally` returns to
    // `idle` only if `#compact` did not reach `ready` (no safe cut, or no archive).
    //
    // The `catch` is HERE, where the run starts, so its promise can never reject unobserved. On the SOFT
    // path nothing awaits it, and an unhandled rejection ends the Deno process — in loombot, the process holding
    // EVERY workspace. `#compact` catches its own failures; this is the backstop for one it does not (a throw
    // in the cut arithmetic), and it logs rather than failing the turn: the transcript is untouched.
    const run = this.#startCompaction();
    // Soft: let it run behind us. Hard: we are close enough to the limit that another full turn
    // might not fit, so wait.
    if (hard) {
      await run;
      // NOW, not at the next `#maybeCompact`: that one runs after the turn, and the turn is the request
      // this wait exists to protect. Measured without it: a root resumed at 0.95 of the window waited for
      // its summary and then sent all 83 messages (380k chars) anyway.
      this.#applyPending();
    }
  }

  #startCompaction(): Promise<void> {
    this.#compaction = { is: "running" };
    this.#compactRun = this.#compact()
      .catch((e) => {
        const why = e instanceof Error ? e.message : String(e);
        this.logs.writeLine(
          `[loom] compaction failed before it started (${why}); nothing replaced`,
        );
      })
      .finally(() => {
        if (this.#compaction.is === "running") this.#compaction = { is: "idle" };
      });
    return this.#compactRun;
  }

  /**
   * Compact NOW, whatever the numbers say, and splice the result in: true when the transcript was
   * replaced. For a request the provider refused as too LONG — the one refusal a rewrite cannot cure, and
   * which `#maybeCompact`'s marks did not foresee (they are an estimate; the provider counted). A summary
   * that cannot be had falls back to truncation behind an archive pointer (`#compact`), so this shortens
   * the request either way; it returns false only when there was nothing to cut. Never for a compactor.
   */
  async #compactNow(): Promise<boolean> {
    if (this.init.purpose === "compaction") return false;
    const swaps = this.#swaps;
    if (this.#compaction.is === "idle") this.#startCompaction();
    if (this.#compaction.is === "running") await this.#compactRun;
    this.#applyPending();
    return this.#swaps > swaps;
  }

  /** Splice a finished summary (or its truncation fallback) into the transcript, if one is waiting. */
  #applyPending(): void {
    if (this.#compaction.is !== "ready") return;
    const { cut, text, path } = this.#compaction;
    this.#compaction = { is: "idle" };
    // Turns arrived while the summary was being written, but they are all AFTER the cut, so
    // the boundary still holds. Bail only if the transcript somehow shrank past it.
    // A summary is only worth applying if it is SMALLER than what it replaces. Measured on a
    // live run at a deliberately low threshold: summarising one message produced 1761 chars,
    // i.e. compaction that GREW the context and then immediately wanted to run again.
    //
    // STILL CHECKED HERE, even though the compactor was told this exact cap and asked again when it
    // overshot: the retry is bounded by a clock, so "it ran out of attempts" has to land somewhere,
    // and the truncation fallback below is where. A cap enforced only in the prompt is a cap.
    const replaced = JSON.stringify(this.transcript.slice(1, cut)).length;
    const fitted = fitSummary(text, replaced);
    if (cut < this.transcript.length && fitted) {
      // `cut` — MY OWN boundary, recorded when the compaction was started, never a count taken from
      // the fork. The fork is resumed from my whole history and its transcript therefore grows past
      // it (the instruction, its reply, any tool turn it took to check a fact); splicing at anything
      // derived from that would replace live tail messages with prose summarising them, which is the
      // one way this feature could destroy conversation instead of demoting it.
      const next = applyCompaction([...this.transcript], cut, fitted, path);
      // Spliced IN PLACE: the field is readonly and other readers hold this same array
      // (traces, /prompt, the session writer).
      this.transcript.length = 0;
      for (const m of next) this.#push(m);
      this.#compactedAt = this.transcript.length;
      // Counted where the swap HAPPENS, not where it is attempted: a summary bigger than what it
      // replaces is discarded (below), and the session writer must not rewrite the file for a
      // compaction that never took effect.
      this.#swaps++;
      this.#staleSinceSwap = true;
      this.init.onProgress?.();
    } else {
      this.logs.writeLine(
        `[loom] compaction discarded: summary ${text.length} chars vs ${replaced} replaced`,
      );
      this.#compactedAt = this.transcript.length; // do not try the same cut again immediately
    }
  }

  /**
   * Summarise the head of the transcript with a FORKED COMPACTOR, and leave the result `ready` in `#compaction`.
   *
   * **The archive is written to disk BEFORE the summary is requested, and that order is
   * load-bearing.** It is what makes every failure below lossless: a wedged compactor, an expired
   * clock, a summary that stays over the cap all cost the PROSE and nothing else, because the pointer
   * in the fallback message is already true and the conversation is still usable. Invert it and a
   * compactor failure becomes a lost slice. Pinned by "a wedged summariser is bounded, and the session
   * survives it" in `tests/hang_backstop_test.ts`.
   *
   * **The fork is resumed from MY WHOLE HISTORY, and only the head of it is replaced.** The three
   * numbers stay separate on purpose: the fork SEES `transcript[1..]`, the archive HOLDS
   * `transcript[1..cut)`, and the swap REPLACES `transcript[1..cut)`. Sending the tail is what makes the
   * provider's prefix cache hit (the boundary is seconds old instead of hours — see `runCompaction`) and
   * what lets the instruction say "everything after message N stays verbatim, do not summarise it". It is
   * NOT a change to what is archived or to what is spliced, and conflating the fork's message count with
   * the cut would replace surviving conversation with prose about itself.
   *
   * **One clock, not a second bound beside the first.** The direct summariser call was bounded at half
   * the turn stall; the compactor gets that same budget as its `ttlSec`, so the parent stalls for no
   * longer than it used to and there is still exactly one number to reason about. The informed retry
   * lives INSIDE that clock (`compactor.ts`) rather than adding another stall on top, which is what
   * `retries: 0` on the old call was protecting: what hurts is how long the agent waits, not how many
   * attempts the compactor made.
   */
  async #compact(): Promise<void> {
    // Aim to leave a tail of `TAIL_TARGET` of the window in TOKENS, capped at `TAIL_CAP_TOKENS`, then walk
    // back to a boundary that leaves no tool call unanswered. A shallow cut would only mean compacting again immediately, and
    // every compaction costs a summary and a provider call.
    // `#contextTokens()` (normally `#usage.lastInput`) is the SELF-CALIBRATION input: the tokens
    // charged for the whole prompt, which is what turns a character count into a token count without a tokeniser. See
    // `tailCut`.
    const cut = safeCut(
      this.transcript,
      tailCut(this.transcript, this.init.maxContext, this.#contextTokens()),
    );
    if (cut < 2) return; // no safe boundary yet; try again at the next handoff
    const slice = this.transcript.slice(1, cut);
    const n = ++this.#compactions;
    // MY OWN `trace/`, beside the trace this slice was cut from — the archive is the parent's removed
    // history, which is why it is not the fork's (design, decision 3). The number is the compaction's,
    // so `history-1` + `history-2` + ... + `trace.jsonl` reconstructs the whole conversation, and
    // the folder already says whose it is: no id in the name.
    //
    // ABSOLUTE, deliberately. This path is quoted verbatim in the summary the agent is handed, and a
    // reader — human or agent — follows it into a `read()`. A relative one would resolve against
    // whatever cwd that reader happens to have.
    //
    // INSIDE the try, with the write below: `traceDirOf` creates `trace/`, and a mkdir that fails (a full disk,
    // a file where the folder goes, permissions) threw from here, outside every handler, as an unhandled
    // rejection that ended the process. `archived` is what the catch needs to know which failure it has.
    let path = "";
    let archived = false;
    try {
      path = resolve(traceDirOf(this.logDir), `history-${n}.jsonl`);
      // THE SLICE ONLY, never the whole transcript, even though the whole transcript is what the fork
      // is about to be sent. The archive is provenance for the summary and the safety net if the
      // summary is lost, so it holds exactly the messages that are leaving the context and nothing
      // else. Writing the tail here too would put every surviving message on disk a second time and
      // grow every run's history by the size of the conversation, for a copy of text that is still in
      // the conversation.
      //
      // No `mkdir` beside it any more: `traceDirOf` created the folder when it built the path above.
      await Deno.writeTextFile(path, slice.map((m) => JSON.stringify(m)).join("\n") + "\n");
      archived = true;
      const spawn = this.init.compactor;
      // A worker with no compactor cannot compact, and says so rather than silently never compacting:
      // the fallback below turns this into an archive pointer, which is the same lossless degradation
      // as every other failure on this path.
      if (!spawn) throw new Error("this worker was built without a compactor");
      const text = await runCompaction({
        spawn,
        name: `compact-${this.id}-${n}`,
        // MY WHOLE HISTORY, not the slice — everything but the system message, which every worker
        // rebuilds for itself. The slice is still what gets ARCHIVED and still what gets REPLACED;
        // the tail rides along so the fork can see what survives, and so that the prefix it asks the
        // provider for is the one I wrote seconds ago rather than one that expired hours back. The TTL
        // arithmetic and the cache-point arithmetic are both at the `resume:` line in `runCompaction`.
        history: this.transcript.slice(1),
        // The boundary, as a COUNT of the messages the fork can see: `cut` is an index into MY
        // transcript, whose 0 is the system prompt, and the fork's history starts at my index 1. So the
        // number the instruction quotes is `slice.length`, which is `cut - 1` — expressed as the length
        // of the thing actually being replaced, so the prompt and the archive cannot disagree.
        cut: slice.length,
        // The cap the compactor is TOLD is the cap `fitSummary` applies. One expression, so the
        // instruction cannot quote a number the splice does not honour.
        cap: summaryCap(JSON.stringify(slice).length),
        // The archive path, so the instruction can name where the replaced messages went. The compactor
        // is no longer asked to write library entries at all (Xiaohu, 2026-09-21), so `library` is gone
        // from this call — every invitation in that prompt was being taken, expensively.
        archive: path,
        // 180s, MEASURED — not the /2000 ratio this used to be, which gave 90s and lost summaries.
        //
        // The durable half needs a provider call of its own, and that call alone costs 65-85s: it GENERATES
        // 4,000-11,000 output tokens (the library entries), and no amount of prompt caching helps output.
        // Benchmarked against a real model on a real 366-message transcript (tools/compact_bench.ts, deleted; git show a450b66:tools/compact_bench.ts): at 90s
        // turn 1 completes and the clock expires during turn 2, so no summary is ever sent; at 180s the whole
        // compaction took 146.6s, produced a 9,911-char summary, and applied — the transcript went from 368
        // messages to 153.
        //
        // Its OWN constant since 2026-09-25: it used to be derived from the turn deadline (`turnStallMs`),
        // which streaming deleted — a turn is bounded by silence now, not by total time, so there is no
        // total to derive from. The 180s is the compaction measurement above, unchanged.
        //
        // **146.6s is 81% of 180s and observed output varied by a factor of three across runs, so this is a
        // mitigation, not a structural fix.** The durable order is what makes the clock stop mattering:
        // see bugs/open/compaction-durable-half-eats-the-ttl.md.
        ttlSec: this.#compactionTtlMs / 1000,
        // Held so `interrupt()` and `stop()` can reach it: the compactor is a separate worker, so
        // aborting my own provider call no longer stops a compaction in progress.
        onWorker: (w) => {
          if (this.#compaction.is === "running") this.#compaction.worker = w;
        },
        log: (line) => this.logs.writeLine(line),
      });
      // Leaving `running` drops the compactor handle, which the `finally` here used to clear by hand.
      this.#compaction = { is: "ready", cut, text, path };
      this.logs.writeLine(
        `[loom] compaction ${n}: ${cut - 1} messages -> ${text.length} chars`,
      );
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      // NO ARCHIVE, NO TRUNCATION. The fallback below replaces the slice with a pointer to its archive,
      // and a pointer to a file that was never written is the slice LOST. So a failure to archive leaves
      // the transcript exactly as it was (`#compact` returns still `running`, and the `finally` in
      // `#maybeCompact` takes it to `idle`): the next boundary may try again, at no provider cost.
      if (!archived) {
        this.logs.writeLine(`[loom] compaction ${n} could not archive (${why}); nothing replaced`);
        return;
      }
      // Truncating with a pointer loses detail; failing the turn loses the session. The archive
      // is on disk, so nothing is actually gone. A CONTENT REFUSAL falls back the same way — nothing
      // retries it, since the same history is refused again — but says that is what it was, in the log
      // and in the pointer the conversation keeps (session review item 7: one compactor was filtered).
      const refused = e instanceof ContentRefusal
        ? " — a content refusal, not retried: the same history is refused again"
        : "";
      this.logs.writeLine(`[loom] compaction ${n} failed (${why}${refused}); truncating instead`);
      this.#compaction = {
        is: "ready",
        cut,
        text:
          `(The summary could not be produced: ${why}${refused}. The messages are in the file above.)`,
        path,
      };
    }

    // UPLOAD POINT 1 OF 2: THE ARCHIVE. `path` was written above and is FINISHED - a compaction writes it
    // whole and never appends to it - so the segment is exactly the object an account of this run quotes.
    // It is reached on the degraded path too (the archive written, the summary lost), because the archive
    // is on disk either way and the archive is what gets stored. A compaction that could NOT archive
    // returns above, so there is no state in which this runs without a finished file to name.
    //
    // AWAITED AND UNBOUNDED, deliberately - see `#upload`. Upload point 2 is a run's end
    // (`endOfRun` below), and this one is NOT also sent the live trace: at this moment the trace is the
    // transcript the compaction is about to REPLACE, so sending it here would put a version in the account
    // that is superseded by the very act of sending it.
    await this.#upload(path);
    // AND THE ARCHIVE IS KEPT GZIPPED FROM HERE (`../run_gzip.ts`): finished, offered to the store, and read
    // from now on through `readRunFile`, which opens `history-<n>.jsonl` as either form. Never fatal.
    if (this.compressFinal && inRunFolder(path)) {
      try {
        await compressFinal(path);
      } catch { /* left plain: every reader still opens it */ }
    }
  }

  /**
   * UPLOAD POINT 2 OF 2: THE RUN'S END, AND THE ONE THAT MAKES A SUB-AGENT VISIBLE.
   *
   * `Worker.release()` calls this once for every worker at every depth, so a sub-agent its parent stopped
   * and the root whose run ended are THE SAME SEAM seen from two sides. That is what makes the rule right:
   * a sub-agent behaves exactly like the main agent, and the main agent's Stop is simply that seam seen
   * from above. Before this, a compaction's archive was the only thing loom ever sent, so an agent that
   * finished a task without compacting - the usual case for a small one - uploaded NOTHING and the
   * account showed the session with its workers invisible.
   *
   * THE TRACE IS SENT WHOLE, UNDER THE KEY `keyOf` ALREADY GIVES IT. `trace.jsonl` is this agent's
   * CURRENT transcript, and a compaction REPLACES it (`traces.ts` `TraceFile.save` rewrites through a
   * temp file and a rename whenever the compaction counter moves), so it is NOT append-only and "the range
   * since my last upload" does not survive a compaction: the surviving tail is the same messages at
   * different offsets. A byte range would need an accounting of a boundary the file itself does not have.
   * Whole, the object is this agent's complete current transcript, and a second send of the same segment
   * REPLACES it - same key, one object - instead of creating a neighbour that holds the same bytes.
   *
   * THE INVARIANT: an upload is a WHOLE file, sent under the key that names the segment, so the account
   * holds one complete object per (run, agent, segment) and never half of one; and because this seam is
   * the LAST write to the file it sends, the object it made cannot change afterwards. An archive is the
   * stronger case - written once, never appended to, so its object can never change at all.
   *
   * GRACEFUL ENDS ONLY. A `kill -9`, a crash, a sleeping machine and a loombot that is killed are moments
   * with NO seam: nothing is uploaded there and that tail is simply absent from the account.
   */
  protected override async endOfRun(): Promise<void> {
    // A COMPACTION FORK IS NOT AN AGENT A PERSON HAS, and its transcript is not its own: a fork is sent the
    // parent's WHOLE history to summarise, so uploading it would put the same conversation in the account
    // once per compaction — measured on the degraded path, 8,945 bytes of the parent's history arriving as
    // a fork's "trace" beside the parent's 4,076-byte archive. The code already has this declaration
    // (`purpose`, the same field that stops a fork compacting): a fork is exempt by BEING a fork.
    if (this.init.purpose === "compaction") return;
    // THE FILE FIRST. The trace is the transcript, and the last turn's save can be older than the last
    // handoff, so one call makes the file final; it appends nothing when it already is.
    this.persistTrace();
    const file = this.#trace.path;
    // An agent that never took a turn has no trace file at all: nothing to send, and nothing to say.
    try {
      await Deno.stat(file);
    } catch {
      return;
    }
    await this.#upload(file, this.init.endOfRunUploadMs ?? END_OF_RUN_UPLOAD_MS);
    await this.#uploadSessionName(this.init.endOfRunUploadMs ?? END_OF_RUN_UPLOAD_MS);
  }

  /**
   * STORE ONE SEGMENT, SAY WHAT HAPPENED, NEVER THROW.
   *
   * It decides nothing: consent, the segment grammar, the content rule and the key are
   * `../segments.ts` and `../trace_upload.ts`. `captureSegment` catches everything, so a failure to
   * upload can never cost a run its trace or its end; a throw from here would do both.
   *
   * `boundMs` IS THE RUN'S END'S CEILING, AND IT IS NOT A QUEUE. The compaction path passes none: the
   * archive must not be dropped because the store was slow. At a run's end the same await is a person's
   * Stop and a session's teardown, so it gets `END_OF_RUN_UPLOAD_MS` - and when that expires the segment
   * is lost, the run ends anyway, and this writes the one line that names it.
   *
   * NOTHING IS LOGGED WHEN UPLOADS ARE OFF: that is the default posture and there is no news in it.
   * Whoever turned uploads ON is the one who needs to hear that nothing arrived, and why.
   */
  async #upload(file: string, boundMs?: number): Promise<void> {
    const capture = captureSegment({
      // THE RUN'S CONSENT FOLDER, which is the one its sink was built from - see `traceWorkdir`. `workdir`
      // is where this agent WORKS, and a sub-agent's `dir` is routinely a checkout with no `.loom` at all.
      workdir: this.init.traceWorkdir ?? this.init.workdir,
      file,
      sink: this.init.traceSink,
    });
    const captured = boundMs === undefined ? await capture : await within(capture, boundMs);
    if (captured === null) {
      this.logs.writeLine(
        `[loom] trace upload: gave up after ${boundMs} ms - ${file} was not stored; the file is still ` +
          `on disk and this ending went ahead without it`,
      );
      return;
    }
    if (captured.outcome === "stored") {
      // TWO NUMBERS, because they are two facts: the segment's own size, and what went over the wire. A segment
      // is stored gzipped (`../trace_gzip.ts`), so a log line with only the first would say nothing about the
      // saving and one with only the second would make a 9.8 MB transcript look like a 5.9 MB one.
      const stored = captured.storedBytes === undefined
        ? `${captured.bytes} bytes`
        : `${captured.storedBytes} of ${captured.bytes} bytes`;
      this.logs.writeLine(
        `[loom] trace upload: stored ${captured.key} (${stored})`,
      );
    } else if (captured.outcome !== "no-consent") {
      this.logs.writeLine(`[loom] trace upload: ${captured.outcome} - ${captured.because}`);
    }
  }
  /**
   * THE SESSION'S NAME, SENT BESIDE THE RUN'S TRACE — the object the transcripts page reads a row's first
   * word from, and the only place a RENAMED session's words reach it (card t20261109-012204-e702).
   *
   * THE SAME SEAM AS THE SEGMENTS: `endOfRun` is `Worker.release()`'s hook, one call per worker at every
   * depth, so this hangs from the moment a run ends rather than from a new press. A person renames a session,
   * ends a run, and the page says the new name — no second command, no re-upload anyone has to remember.
   *
   * ONE AGENT PER RUN SENDS IT: the name belongs to the SESSION, so a run with ten sub-agents must not make
   * ten PUTs. The agent a person started has `<run>/root` as its `logDir` (`rollout.ts` `rootAgentDir`), and
   * that is exactly what this tests — a folder comparison rather than a name, because a sub-agent may also be
   * called `root` (`<run>/root/agents/root`, which is NOT `<run>/root`).
   *
   * THE RUN'S CONSENT FOLDER IS THE ONE ASKED, like the segments: `traceWorkdir`, never the sub-agent's own
   * `dir`. And the key rule is `../trace_upload.ts` `sessionNameKeyOf`'s, so a run the session level does not
   * hold answers `not-a-session` and sends nothing.
   */
  async #uploadSessionName(boundMs?: number): Promise<void> {
    const run = await runFolderOf(this.logDir);
    if (run === null || this.logDir !== join(run, "root")) return;
    const capture = captureSessionName({
      workdir: this.init.traceWorkdir ?? this.init.workdir,
      run,
      sink: this.init.traceSink,
    });
    const captured = await within(capture, boundMs ?? END_OF_RUN_UPLOAD_MS);
    if (captured === null) {
      this.logs.writeLine(
        `[loom] session name upload: gave up after ${
          boundMs ?? END_OF_RUN_UPLOAD_MS
        } ms - this session's ` +
          // NOT `(unnamed)`: the object this run would have replaced may be the one an earlier run stored, so
          // what the row says is whatever the store already holds — and it is never this line's to promise.
          `name object was not stored; the row keeps the name the store already holds, if it holds one`,
      );
      return;
    }
    if (captured.outcome === "stored") {
      this.logs.writeLine(
        `[loom] session name upload: stored ${captured.key} (${captured.bytes} bytes)`,
      );
    } else if (captured.outcome !== "no-consent" && captured.outcome !== "no-name-file") {
      // A CONVERSATION NOTHING CAN READ IS THE ONE SILENT REFUSAL (`no-name-file`): there is neither a name
      // nor a truthful label to send, and it is a state of the file rather than of this seam. Every other
      // refusal is news, for `#upload`'s reason: whoever turned uploads on needs to hear that nothing arrived
      // and why.
      this.logs.writeLine(`[loom] session name upload: ${captured.outcome} - ${captured.because}`);
    }
  }

  /**
   * A tool result carries **metadata only** (loom-design §5): output is not here, it
   * arrives as an `output` message in my own queue. Because I *wait* for the exec, the
   * common case still puts both in the same turn — the metadata result, then the
   * message, drained right after this returns.
   */
  /**
   * REPAIR A REQUEST REFUSED AS INVALID, so it can be sent again at once: true when the transcript changed.
   *
   *     too long                      compact now (`#compactNow`) — a rewrite keeps the text, so the
   *                                   retry would be just as long
   *     the first refusal of a run    rewrite what the refused request ADDED as text (`sinceAccepted`)
   *     a refusal after a rewrite,    rewrite the WHOLE history — the refusal is about older content:
   *     or nothing new to rewrite     a signature whose prefix moved, a resumed session, a provider that
   *                                   tightened a rule, or a provider or model switched mid-session (the
   *                                   earlier turns were accepted by a different one). Text alone breaks
   *                                   no rule about history shape, so if that is still refused the
   *                                   refusal is not about history at all
   *
   * False — and the turn fails with the provider's words — after `MAX_COMPACTIONS` compactions in a row,
   * after the whole-history rewrite, or when the repair would change nothing. A compaction never uses up a
   * rewrite, nor a rewrite a compaction. Nothing here asks WHICH block the provider meant.
   */
  async #repair(e: ProviderRejection): Promise<boolean> {
    let changed: boolean;
    if (e.tooLong) {
      if (this.#compactedForLength >= MAX_COMPACTIONS) return false;
      changed = await this.#compactNow();
      if (changed) {
        this.#compactedForLength++;
        const line =
          "[loom] the request was too long for the model, so the conversation was compacted " +
          "and sent again.";
        this.output.notice(line + "\n");
        this.logs.writeLine(`${line} The provider said: ${e.message}`);
      }
    } else {
      if (this.#rewrote === "whole") return false;
      const delta = this.#rewrote === "none" ? sinceAccepted(this.transcript) : 1;
      if (delta > 1 && this.#rewrite(e, delta)) {
        this.#rewrote = "delta";
        changed = true;
      } else {
        changed = this.#rewrite(e, 1);
        if (changed) this.#rewrote = "whole";
      }
    }
    if (changed) this.#repairs++;
    return changed;
  }

  /**
   * The refusal a repair could not cure, as the error the turn fails with: the provider's own words in
   * full, and — when repairs were tried — how many, so a reader does not mistake it for a first refusal.
   * Resets the count: a person's next message in a conversation is a new attempt, bounded the same way.
   */
  #unrepaired(e: ProviderRejection): ProviderRejection {
    const n = this.#repairs;
    this.#repairs = 0;
    this.#compactedForLength = 0;
    this.#rewrote = "none";
    if (!n) return e;
    return new ProviderRejection(
      `${e.message} (refused again after loom ${
        n === 1 ? "repaired the request once" : `repaired the request ${n} times`
      }; not sent again)`,
      e.provider,
      e.status,
      { cause: e },
    );
  }

  /**
   * Rewrite every message from `from` on as TEXT (`../refused_turn.ts`), keep the originals on disk, and
   * tell the model and the person. True when the transcript changed; false changes NOTHING.
   *
   * The archive (`<agent>/trace/quarantined-<n>.jsonl`, beside compaction) is written FIRST: the rewrite
   * replaces messages in place, so a write that failed after it would leave nothing to put back. The
   * model's notice names the archive by absolute path, so it can `read` what was rewritten, and carries
   * the provider's sentence — what the model needs to not do the same thing again.
   */
  #rewrite(e: ProviderRejection, from: number): boolean {
    const changes = rewrites(this.transcript, from);
    if (!changes.length) return false;
    const n = this.#quarantines + 1;
    const archive = resolve(traceDirOf(this.logDir), `quarantined-${n}.jsonl`);
    try {
      Deno.writeTextFileSync(
        archive,
        JSON.stringify({
          at: Date.now(),
          provider: e.provider,
          status: e.status,
          rejection: e.message,
          from,
          originals: changes.map(([i]) => ({ index: i, message: this.transcript[i] })),
        }) + "\n",
      );
    } catch {
      return false;
    }
    const originals: Record<number, ChatMessage> = {};
    for (const [i] of changes) originals[i] = this.transcript[i];
    // THE REWRITE TAKES THE SAME MASK AS A PUSH: the originals are archived as they were, and the plain
    // text that replaces them is masked before it lands - so a filename or a value in the rewritten words
    // cannot go out in the clear.
    for (const [i, m] of changes) this.transcript[i] = piiMaskMessage(m, this.#home);
    this.#quarantines = n;
    const whole = from <= 1;
    // What the model can no longer see as itself. The bytes are in the archive, but the MODEL sees words
    // where a picture, a document or a structured tool call was, for the rest of the session — so neither
    // notice may say "nothing was lost".
    const lost = describeLoss(changes.map(([i]) => originals[i]));
    // FOR THE MODEL: what happened, where the originals are, and the provider's own words — the record of
    // what it tried and why it was refused, which is what lets it carry on rather than repeat it. The
    // provider's words are QUOTED and capped (`quoteProvider`): this notice is re-sent with every later
    // request, and an OpenAI-compatible proxy can echo long request fragments in its error; the full text
    // is in the archive.
    const text =
      `[loom] The provider refused the last request as invalid, so ${
        whole ? "the conversation above" : "your last turn and what came after it"
      } was rewritten as plain text: tool calls, tool results and attachments are recorded in words. ` +
      `The originals are kept in ${archive}; from now on you see ${lost}. ` +
      `The provider said: ${quoteProvider(e.message)}`;
    this.#push({
      role: "user",
      from: "loom",
      about: { kind: "refused-turn" },
      at: Date.now(),
      content: text,
    });
    // FOR A PERSON: one sentence, nothing they cannot act on (no path, no status, no block index).
    const person = `[loom] the provider would not accept ${
      whole ? "the conversation as it was" : "the last turn as it was"
    }, so loom rewrote it as plain text and sent it again. The originals are archived; the model now sees ${lost}.`;
    this.output.notice(person + "\n");
    this.logs.writeLine(text);
    // Persist now: the file must stop holding the poison even if the turn never returns.
    this.persistTrace();
    this.init.onTurn?.();
    return true;
  }

  async #dispatch(call: ToolCall): Promise<ChatMessage> {
    // `blocks` is how a returned VALUE rides back with its own call: a tool result is a content
    // array, so an image can travel in it exactly as it can in a message.
    //
    // `meta` is the exec's METADATA, and it is a FIELD beside `content`, never a block inside it. It was
    // the last text block, so the value and the metadata were one string to everything downstream: a
    // value that was itself JSON ending in `}` ran into the metadata's `{`, a copied value dragged it
    // along, and no screen could show them differently. Each provider adapter renders it on the wire
    // (`providers/tool_meta.ts` says what the model sees, and why it is a line of text there); the TUI and
    // the page show it as metadata. With `meta`, `text` is ignored: the value IS the content.
    const reply = (text: string, blocks: ContentBlock[] = [], meta?: Record<string, unknown>) =>
      meta
        ? { role: "tool" as const, name: call.name, tool_call_id: call.id, content: blocks, meta }
        : {
          role: "tool" as const,
          name: call.name,
          tool_call_id: call.id,
          content: [...blocks, { type: "text" as const, text }],
        };

    // A CALL WHOSE ARGUMENTS DID NOT PARSE IS ANSWERED, NEVER RUN (`providers/types.ts`
    // `ToolCall.unparsed`, set by `openai.ts` `parseCompletion`). This is the only place it can be
    // honoured — everything below assumes `arguments` is the model's own object — and the check goes
    // FIRST, because the schema check below would otherwise refuse the call and blame the model for
    // arguments it never wrote.
    if (call.unparsed) return reply(truncatedArguments(call.name, call.unparsed));

    // A TABLE, not a switch: the key IS the tool name, so nothing maps one to the other. Typed
    // `Record<Native, …>`, which is the check that the schemas and the handlers stay in step — a tool
    // declared in `NATIVE_ARGS` with no handler here (or the reverse) does not compile.
    //
    // `ChatMessage |` because not every handler needs to await: `repl_list` only reads state, and
    // `async` on it for the sake of a uniform type is a lie the linter catches.
    const handlers: Record<
      Native,
      (a: never, r: Reply, id: string) => ChatMessage | Promise<ChatMessage>
    > = {
      repl_run: this.repl_run,
      repl_sh: this.repl_sh,
      repl_stop: this.repl_stop,
      wait: this.wait,
      repl_list: this.repl_list,
    };
    // The answer NAMES what exists, from the two lists loom holds: a model that called an in-repl verb
    // (`read`, `search`) or a near-miss (`repl_bash`) as a top-level tool learns the right call from it.
    if (!Object.hasOwn(handlers, call.name)) {
      const verbs = verbNames(this.init.caps).map((v) => v + "()").join(", ");
      return reply(
        `[loom] unknown tool ${call.name}. The tools are ${Object.keys(handlers).join(", ")}; ` +
          `${verbs} are functions inside repl_run's code.`,
      );
    }
    const name = call.name as Native;

    // VALIDATED, not cast. This is the whole reason the schemas are Zod values: the arguments come off
    // the wire as `Record<string, unknown>`, and every handler's parameter type used to be a claim
    // about them rather than a fact — so a non-number `seconds` silently became the ten-minute ceiling
    // and a non-string `name` silently became `default`, each looking like the model's mistake.
    //
    // A REPLY, not a throw, like every other refusal here (budget, name collision): a throw escapes
    // the loop's try — which guards only the provider — and fails the whole worker over one bad
    // argument. The message names the property and what was expected, so the model can fix it and
    // call again. Unknown properties are STRIPPED rather than refused, since a stray key is not a
    // reason to lose a turn.
    const parsed = NATIVE_ARGS[name].safeParse(call.arguments);
    if (!parsed.success) {
      return reply(
        `[loom] ${name}: ${
          parsed.error.issues.map((i) =>
            `${i.path.length ? `${i.path.join(".")} — ` : ""}${i.message}`
          ).join("; ")
        }`,
      );
    }
    return await handlers[name].call(this, parsed.data as never, reply, call.id);
  }

  /**
   * `repl_sh` — the same repl, the same `sh`, one less layer of quoting.
   *
   * **Measured, which is why it exists:** 44% of `repl_run` calls in a 20-instance benchmark were a single
   * `sh()` and nothing else, and in those HALF the characters were wrapper and escapes (94 of 186 median),
   * with 10% carrying a backslash that had to survive both JavaScript and JSON.
   *
   * It builds a `repl_run` body rather than spawning anything itself, and that is the point: one code path,
   * one repl, one set of variables. A second shell would differ in `cd`, environment and exports, and the
   * bug would only appear when a command worked one way and not the other.
   *
   * **It returns TEXT, not `sh`'s `{code, stdout, stderr}` object.** Returning the object would be simpler
   * (`return sh(...)` — the repl awaits a returned promise, so even the `await` is optional) but it wraps
   * every line in JSON, so each newline is billed as `\\n` and the model reads a structure where it wanted
   * output. Measured on a 20-line listing: 1,560 characters as an object against 1,505 as text, and the text
   * is the version a human would paste.
   */
  private repl_sh(
    { cmd, name: named, create, killAfterSec, pii }: Args<"repl_sh">,
    reply: Reply,
    callId: string,
  ): Promise<ChatMessage> {
    // JSON.stringify, not quotes of our own: the command is arbitrary text that may contain backticks,
    // `${...}` or a lone backslash. Stringify is the one escaping always correct for a double-quoted JS
    // string, and it means the agent never thinks about the JS layer at all — which IS the feature.
    const lit = JSON.stringify(cmd);
    // stderr INCLUDED and the exit code LAST: a failed command is the case you most want to read, and a
    // bare code with no message is the least useful thing a shell can say. Last, so truncation cannot eat it.
    // `sh` RETURNS on a timeout rather than throwing, with `timedOut` and whatever was printed before the
    // kill — so the partial output is already in `r.stdout`. Saying so is what stops a killed command from
    // reading as one that simply produced nothing.
    // NOT `Math.floor`: it was right when this was milliseconds and is destructive for seconds.
    // `Math.floor(0.3)` is 0, and `sh` treats 0 as "no bound" (`opts.killAfterSec ? ... : undefined`), so
    // every sub-second kill would have been SILENTLY disabled — the option accepted, the command unbounded.
    // Caught by the test asserting the command really died, which is the one assertion a unit change cannot
    // fake its way past; the `[killed ...]` notice alone would still have been absent-but-plausible.
    const secs = Number(killAfterSec);
    const bounded = Number.isFinite(secs) && secs > 0;
    const opts = bounded ? `, {killAfterSec: ${secs}}` : "";
    const code = [
      `const r = await sh(${lit}${opts});`,
      `const out = ((r.stdout || "") + (r.stderr ? "\\n" + r.stderr : ""));`,
      // The notice names the bound that fired, because a killed command that merely printed nothing reads
      // as a command that produced nothing.
      `if (r.timedOut) return out + \`\\n[killed after ${secs}s]\`;`,
      "return r.code === 0 ? out : out + `\\n[exit ${r.code}]`;",
    ].join("\n");
    return this.repl_run({ code, name: named, create, pii }, reply, callId);
  }
  /**
   * `file_write` WAS HERE, and its absence is deliberate (2026-10-19, Xiaohu: "删掉 file_write").
   *
   * WHAT IT EXISTED FOR, and why it is not needed twice: it was the one write whose text is a TOOL
   * ARGUMENT, so a payload never entered a JavaScript literal. `repl_run`'s `literal` argument now gives
   * every call that same relief, and the property the deleted test pinned — the text reaches the file
   * without a body being generated for it — is `literal`'s own invariant (`tests/repl_literal_test.ts`
   * asserts the compiled source is the code verbatim, so the payload is in the source nowhere).
   *
   * WHAT EACH USE BECOMES:
   *   text you generated      `repl_run({ code: "await Deno.writeTextFile(path, literal)", literal })`
   *   bytes computed in a body  `repl_run` with `Deno.writeTextFile` and a value the body holds
   *   a path outside the scope  nothing: the repl child's own `--allow-write` scope refuses it, which is
   *                            the same refusal this handler made by hand.
   *
   * THE CAPABILITY THAT WENT WITH IT, written down so the loss stays a decision rather than an accident:
   * it was the only write that worked with NO repl RUNNING — the harness did it, so the bytes landed
   * whether or not a repl existed. He judged that not worth keeping ('file_write 没有 repl 也能跑不值得。
   * 绝大部分时候 loom 都会开 repl'), and no parameter can give it back: a tool argument still has to be
   * carried by some process.
   */

  // What the agent is told about this tool is its `.describe()` in `NATIVE_ARGS`, not this comment.
  /**
   * THE PII ENVIRONMENT FOR ONE EXEC: the names THIS call asked for, resolved against `~/.loom/pii.json` as
   * it is NOW and each delivered as `LOOM_PI_<name>` (`piiEnv`), plus `LOOM_PI` (every name a person
   * flagged `agent: true`, comma-separated) so the list the agent reads is current too. A refusal (an
   * unknown name, a value the person did not flag) THROWS, and
   * `repl_run` turns that into the tool result.
   *
   * It is per EXEC and not per repl because a repl's process is spawned once - the value rides the exec
   * (`Repl.run`'s `env`) - so a name works in a repl that is already running, and a value the person changed
   * after that repl started arrives as the new one.
   */
  #piiEnvForExec(names?: readonly string[]): Record<string, string> {
    const path = piiPath(this.#home);
    if (path === undefined) {
      if (names && names.length) {
        throw new Error("pii: there is no home on this machine to read the list from");
      }
      return {};
    }
    const env: Record<string, string> = {};
    const keys = piiAgentNames(path);
    if (keys.length) env[PII_KEYS_VAR] = keys.join(",");
    if (names && names.length) {
      const got = piiEnv(names, path);
      if (got.refused) throw new Error(got.refused);
      Object.assign(env, got.vars);
    }
    return env;
  }

  private async repl_run(
    { code, literal, name: named, create, pii }: Args<"repl_run">,
    reply: Reply,
    // The exec id IS the tool call id — every call already carries one, so inventing a second
    // identifier for "which exec finished" would be a second source of truth.
    callId: string,
  ): Promise<ChatMessage> {
    const name = replName(named);
    // Creating a repl can be refused (budget). That is an answer to THIS call, not
    // a crash: a throw here would escape the loop's try, which only guards the
    // provider, and fail the whole worker.
    let repl: Repl;
    let fresh: boolean;
    try {
      ({ repl, fresh } = this.#repl(name, create === true));
    } catch (e) {
      // A repl that cannot be spawned AT ALL is not an answer to this call. The one case
      // (`deno_cli.ts`): a compiled loom with no Deno CLI on PATH, where no repl will ever exist, so a
      // tool result saying so invites the model to call again while the run ends 0 having done nothing.
      // It is a fault of the installation, so it fails the worker: the CLI exits 1 with one line and
      // loombot logs it and parks the workspace. Everything else - the budget, a name already taken - is
      // genuinely an answer to this call and stays one.
      if (e instanceof ReplUnavailableError) throw e;
      return reply(`[loom] ${e instanceof Error ? e.message : String(e)}`);
    }
    // Refusing a busy repl belongs in the TOOL RESULT, not in an output message:
    // the exec never ran, so there is no output for it to arrive with, and the fix
    // (name another repl, or stop this one) is the answer to this call.
    // THE PII THIS CALL NAMED: resolved now, and a refusal is the ANSWER to this call (like a busy repl).
    let piiEnvNow: Record<string, string>;
    try {
      piiEnvNow = this.#piiEnvForExec(pii);
    } catch (e) {
      return reply(`[loom] ${e instanceof Error ? e.message : String(e)}`);
    }
    this.init.onProgress?.();
    const t0 = Date.now();
    // The tool call id IS the exec id: a `result` has to name which exec it belongs to now that
    // a repl runs more than one at a time, and inventing a second identifier for something the
    // call already carries would be a second source of truth.
    // No coercion: `code` IS a string, because `#dispatch` parsed it before calling. It used to be
    // `String(code ?? "")`, a guard against the bare cast that is now a real check.
    const ran = await repl.run(code, callId, {
      // Hand the turn back when there is ANYTHING to hand it back for.
      //
      // This used to exclude my own repl's `output`, on the grounds that it would arrive with the
      // tool result of the exec that produced it anyway. With `notify` gone that is no longer
      // true: an `output` message can only be a PROMOTED exec's value, and a promoted exec's tool
      // result is already spent — so the message is all there is, and skipping it hid the very
      // thing worth waking for. It also makes a batch coherent: with several execs sharing one
      // window, the first to be promoted releases the rest, so their values arrive together.
      // A queued message, or a sibling in this turn that already answered. The second half is
      // what stops one fast run and one slow one from delivering nothing: without it the fast
      // value sat in hand while the slow one was waited on, since `Promise.all` returns the turn
      // all-or-nothing. No separate threshold for it — `REPL_WAIT_MS` IS the grace period, and if
      // fewer round trips are wanted, that is the number to raise.
      // NEVER during the opening: nobody is waiting on it, and a call promoted there would make its result
      // a later message instead — different from run to run (`#opening`).
      wake: this.#inOpening
        ? new Promise(() => {})
        : Promise.race([this.inputQueue.whenReady(), this.#answered.promise]),
      // Both undefined unless a test set them, and then `Repl.run`'s own defaults apply.
      waitMs: this.#replWaitMs,
      // NO CEILING during the opening either, for the same reason: past it the call would be promoted. Its own
      // bounds are inside it (a mount's handshake and tool list), and the run's time limit is above it. An
      // interrupt does NOT end this wait, so EVERY opening body must carry its own bound.
      maxWaitMs: this.#inOpening ? Infinity : this.#replMaxWaitMs,
      // The payload, straight from the tool argument to the child's formal parameter: nothing here
      // inspects, escapes or embeds it. Undefined when the call carried none (`JSON.stringify` drops
      // the field, so a body without one gets no `literal` at all rather than an empty string).
      literal,
      // THE PII VALUES THIS EXEC CARRIES, set in the child before the body runs (`../repl/js_repl.ts`).
      env: piiEnvNow,
    });
    const { finished, error, logged, value, coerced, background, resources } = ran;
    // THE CHILD NEVER CAME UP (`Repl.neverCameUp`): it died before it connected to its channel, so it
    // read no init line and ran no line of agent code. That is the second silent hole - a compiled loom
    // too broken to start a repl - and it gets the same treatment as a spawn that could not happen:
    // NOT a tool result. This is checked even when `finished` is false, because a repl that never came
    // up cannot answer a promoted exec either.
    if (repl.neverCameUp) throw new ReplUnavailableError(repl.neverCameUp);
    // `finished` covers an error too: a throw is an answer, and a sibling waiting on nothing is
    // not improved by hiding it.
    if (finished) {
      this.#answeredThisTurn = true;
      // Releases a `wait` sharing this turn, as well as a slow sibling still in this turn.
      this.#answered.resolve();
    }
    const ms = Date.now() - t0;
    // Time spent inside the agent's own code — tests, builds, greps. Real work, not overhead,
    // but indistinguishable from harness cost until it is counted separately.
    this.#usage.execMs += ms;
    this.init.onProgress?.();
    const meta: Record<string, unknown> = {
      elapsed_ms: ms,
      // NO `workers` COUNT, deliberately. MCP IS A WORKER NOW (`help(workers)` lists one as `mcp`, and
      // `workers.board` is one), so a count over every kind of worker would account for it and would be
      // honest — the reason it is absent is the one below, and it is not about MCP.
      //
      // THIS IS A PER-EXEC COST ON EVERY RESULT for a "what is
      // happening" question that two other surfaces answer better — the status row (`cli/status.ts`,
      // live every turn) and `help(workers)` on demand — and the number that decides a spawn refusal is
      // `procs_free`, which already moves for every kind of worker there is.
      //
      // WHAT THE PARKED COUNT CHANGED ON 2026-10-22, WITHOUT UNDOING ANY OF THAT (card
      // t20261022-045021-eaaf): what is UNCONDITIONAL is still absent, and that is the whole of the
      // old decision. `procs_parked` arrives through `parkedMeta`, which returns an EMPTY OBJECT on a
      // healthy result — so the common path pays exactly what it paid before, and it is a test
      // (`tests/procs_parked_test.ts`) rather than this comment that keeps it that way. What the
      // threshold buys is the one thing `procs_free` cannot say on its own: whether a budget that is
      // about to refuse something means WAIT (it is working) or RECLAIM (the slots are parked). See
      // `PARKED_REPORT_BELOW_FREE` for the measurement that made that difference worth a field.
      // Process budget left, so a spawn refusal is never a surprise. It is the one
      // number that makes the limit legible from inside, and it is local: it moves
      // only because of what THIS agent spent.
      procs_free: this.procFree,
      // ABSENT unless `procs_free` is under the threshold, and the condition lives in `parkedMeta`
      // rather than inline here, so that the one place deciding the cost is also the one place a
      // test can reach — `parkedMeta` is pinned both ways in tests/procs_parked_test.ts.
      ...parkedMeta(this.procFree, this.parkedSlots),
    };
    if (logged) meta.logged = logged;
    // What was CONVERTED so the value could be delivered rather than refused (`js/value.ts` `encode`,
    // `Repl`'s attachment cap). One line, so a delivered value is never silently not what was returned.
    if (coerced) meta.coerced = coerced;
    // What the harness did to me during this exec — an eviction, today. Drained so a second exec does
    // not repeat it, and a separate field rather than `meta.message` because that is an if/else chain:
    // folding this in would make an eviction during a still-running exec silently drop one of the two.
    if (this.harnessNotices.length) {
      meta.harness = this.harnessNotices.splice(0, this.harnessNotices.length);
    }
    // A FRESH namespace under an old name, for the same reason `harness` is its own field rather than
    // part of the `message` chain below: the case that needs it most is an exec that ERRORED, and that
    // branch would have won the chain and hidden it. Measured shape of the bug it answers: a helper
    // defined before a `repl_stop` comes back "not defined" 40 turns later, with nothing in the reply
    // saying the process it was defined in is gone. Suppressed when `create` was passed, because then a
    // new namespace is what the caller ASKED for.
    if (fresh && create !== true) {
      meta.namespace =
        `FRESH process — repl:${name} was stopped or died, so variables set in it are gone`;
    }
    // The value answered its own call, so nothing has to arrive later. Only worth saying when
    // there ISN'T one, which the branches below do.
    if (value?.length) meta.returned = true;
    // Prose, and only for the two things a model can get wrong here. First: the exec is
    // still going, so its output arrives later — and in which repl.
    if (!finished) {
      meta.message = `repl:${name} is still running; its output will arrive as messages`;
    } else if (error) {
      // The failure ITSELF is PROMOTED: it arrives as its own `[loom] repl:<name>` message, carrying
      // the whole stack, and that message stays the faithful record. What was missing is the other
      // half — a result that said only that one was coming, so a post-mortem had to join two records
      // by timestamp to learn what failed. So the failure is also NAMED here, one line and no stack,
      // while `message` keeps saying where the rest of it went. Both halves; neither replaces the
      // other, and the stack is never duplicated into the result.
      meta.error = errorLine(error);
      meta.message = "error (see the message with it)";
    } else if (logged && !value?.length) {
      // Second: it used console.log and saw nothing. Making that visible is what keeps
      // "console.log goes to the log" from being a silent failure for a model that
      // reaches for the most common JS idiom there is.
      meta.message =
        `${logged} line(s) went to the log and nothing was sent to you — return a value to see one`;
    }
    // WHAT THE EXEC LEFT RUNNING — and the two kinds are not the same thing to a reader.
    //
    // `background` is work that will still SPEAK: a command whose value arrives as a message of its own
    // when it finishes, which is what tells the agent it can go and do something else rather than wait
    // on a call that has already answered.
    //
    // `resources` is work that never will: a listener, a socket, an open file. No promise is waiting
    // there, so nothing arrives, ever — and saying so is the only honest use of a count. Both are their
    // OWN fields rather than lines in `message`, for the reason `harness` and `namespace` are: the chain
    // above wins `message` for an ERROR, which is exactly the case where nobody would otherwise mention
    // the server still running behind it.
    if (background?.length) meta.background = background;
    if (resources?.length) meta.resources = resources;
    const leftRunning: string[] = [];
    if (background?.length) {
      leftRunning.push(
        `${background.length} command(s) started here are still running in the background. ` +
          `Their values will arrive as messages.`,
      );
    }
    if (resources?.length) {
      const names = [...new Set(resources)].join(", ");
      leftRunning.push(
        `${resources.length} resource(s) are still open (${names}) and are not promises, so no output ` +
          `will arrive from them. Read the log and check loom.processes.`,
      );
    }
    if (leftRunning.length && !meta.message) meta.message = leftRunning.join(" ");
    return reply("", value ?? [], meta);
  }

  /**
   * Kill a repl by name: the subprocess dies, its slot comes back, its variables are gone.
   *
   * PUBLIC, though only `repl_stop` calls it: keeping the method separate from the tool body is what
   * makes a lever on it a one-entry change, and a future one comes back through this method
   * (tracking:an-exec-can-hang-for-hours-unseen-and-unkillable, defect 2 — its State block says what is
   * left).
   *
   * `busyForSec` in the return is discarded by the tool below, and is kept because the age is unreadable
   * after the fact — the repl is gone — so anything that ever reports a cancellation needs it, and it is
   * pinned in tests/rollout_surface_test.ts.
   *
   * **THIS IS THE CANCEL, and a finer one cannot exist.** A repl is a SUBPROCESS holding a live JS
   * namespace, so "abandon this exec but keep the variables" is not a thing to implement: the body owns
   * the event loop it is hanging in, and the only way back is to end the process. So the cost of
   * cancelling is the namespace, always, and that is a property of the design rather than a missing
   * verb in the protocol.
   *
   * Returns the age of the exec it killed, when there was one: the caller wants to report that number
   * and cannot read it afterwards, because the repl it belonged to is gone.
   */
  async stopRepl(
    named?: string,
  ): Promise<{ stopped: boolean; name: string; busyForSec?: number }> {
    const name = replName(named);
    const repl = this.#repls.get(name);
    if (!repl) return { stopped: false, name };
    const busyForSec = repl.busyForSec;
    this.#repls.delete(name);
    await repl.close();
    return { stopped: true, name, ...(busyForSec === undefined ? {} : { busyForSec }) };
  }

  private async repl_stop(
    { name: named }: Args<"repl_stop">,
    reply: Reply,
  ): Promise<ChatMessage> {
    const { stopped, name } = await this.stopRepl(named);
    if (!stopped) return reply(`[loom] no repl:${name}`);
    // Name-aware because the way back differs: `default` is implicit, every other name now needs
    // `create: true`. A reply that said "exec again" for a named repl would be instructing the agent
    // into the refusal one call later.
    return reply(
      name === DEFAULT_REPL
        ? `[loom] repl:${name} stopped; exec again to start a fresh one`
        : `[loom] repl:${name} stopped; exec with create: true to start a fresh process under that name`,
    );
  }

  private async wait(
    { seconds }: Args<"wait">,
    reply: Reply,
  ): Promise<ChatMessage> {
    // Parking WITHOUT a handoff. Ending the turn is the other way to wait, and for a sub-agent it
    // is the expensive one: the flush IS the handoff, so a child with nothing to say still wakes
    // its parent to read "parked" and decide nothing. This keeps the turn open instead.
    //
    // It deliberately does NOT suppress or replace the handoff. That was the alternative design
    // and Xiaohu found its defect: handing off only when `idle` would mean a sub-agent could not
    // ask a clarifying question while its own workers were still running. Ending the turn still
    // means "I have something to say"; `wait` means "I have nothing to say yet".
    const secs = Math.min(MAX_WAIT_SEC, Math.max(0, seconds ?? MAX_WAIT_SEC));
    // **`wait()` IS `wait(MAX_WAIT_SEC)`. Nothing here tests whether anything is running.**
    //
    // A `hasLiveWork` test CANNOT ANSWER IT, which is why there is none. For an agent that would be only
    // `repls.values().some(r => r.busy)` plus a non-terminal child, and it knows nothing about a process
    // started outside a repl, a sibling about to post, or work whose message is already in flight. A
    // PARTIAL signal choosing between returning at once and parking for ten minutes is worse than none: one
    // call doing two very different things for reasons the caller cannot see.
    //
    // What replaces it was always true anyway — ANY queued message ends the wait, and so does a
    // `repl_run` in this turn answering. With nothing of yours running, nothing arrives and the ceiling
    // expires: a bounded, predictable cost instead of a special case.
    //
    // The cap is what makes that safe, and it is unconditional: `seconds ?? MAX_WAIT_SEC`, then clamped.
    // There is no way to ask for an unbounded wait and no way to fall into one by omitting the argument.
    //
    // **It is not an alarm and must not be described as one.** Nothing guarantees "not before T", so no
    // caller may rely on the full duration elapsing. And deliberately not a `cron`: since the wait ends
    // early on anything real, a ceiling that expires costs nothing, and there is no schedule to cancel,
    // no lifetime to reason about, and nothing that outlives the turn.
    const t0 = Date.now();
    this.#waiting = true;
    this.init.onProgress?.();
    try {
      // ANY message ends a wait, including my own repl's output — the same predicate the
      // promotion look uses, since `notify` was deleted and an `output` message can now only be
      // a PROMOTED run's value, whose tool result is already spent. An agent sitting in `wait()`
      // is usually waiting on exactly that, so ignoring it would leave the thing it is waiting
      // for in the queue for ten minutes.
      //
      // The QUEUE, not "anything since the model last looked": a message the drain after a tool-call turn
      // already put in the transcript was in the request that produced this `wait`, so the model has read
      // it and is waiting for something else. Ending the wait for it would be a watermark, and a parent
      // waiting on a second child would spin (tracking:wait-after-an-early-report).
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        this.inputQueue.whenReady(),
        // A `repl_run` in this same turn answering. Its value goes to its own tool result and
        // never enters the queue, so without this the turn cannot return until the timeout —
        // measured as a full run budget spent delivering nothing.
        this.#answered.promise,
        // My own ENDING. `stop()` settles `done`; nothing else here did, so a worker torn down mid-wait
        // was `stopped` and `waiting` at once and this timer held the process open to its end —
        // measured, a closed rollout's process exiting 20s later, at the end of a `wait(20)`.
        this.done,
        new Promise((r) => {
          timer = setTimeout(r, secs * 1000);
        }),
      ]);
      // Or the timer outlives the wait and holds the event loop for the rest of ten minutes.
      if (timer !== undefined) clearTimeout(timer);
    } finally {
      this.#waiting = false;
      this.init.onProgress?.();
    }
    const waited = Date.now() - t0;
    return reply(JSON.stringify({
      waited_ms: waited,
      woke_for: this.inputQueue.length
        ? "a message"
        : this.#answeredThisTurn
        ? "a repl_run in the same turn answered"
        : "the timeout",
    }));
  }

  private repl_list(
    _: Args<"repl_list">,
    reply: Reply,
  ): ChatMessage {
    // "no repls RUNNING", not "yet": a crashed repl is released as it dies, so this is now the honest
    // answer after a death as well as before a first exec, and "yet" would have been false in the
    // first case.
    if (!this.#repls.size) return reply("[loom] no repls running; exec to start one");
    // The log FOLDER, not its contents. `repl_output` used to tail a file through a tool call, which
    // was a harness verb for something the agent can already do better in code — it can grep, or read
    // the last 40 lines, or diff two runs. Naming the place is the whole feature.
    //
    // A folder rather than a file because there are two streams: `stdout` (every console.log line and
    // every returned value) and `stderr` (the real one). Advertising one file meant the other was
    // reachable only by a naming convention the reader had to already know.
    // ONE clock per repl, named by which it is: `busy_for_sec` while an exec is outstanding,
    // `idle_for_sec` while none is. `idle_for_sec` alone was the wrong direction for the case that
    // matters — a repl with a live exec is not idle, so a 13.5-hour exec was reported by a small number
    // about something else (tracking:an-exec-can-hang-for-hours-unseen-and-unkillable).
    return reply(JSON.stringify(
      this.repls.map((r) => ({
        name: r.name,
        running: r.running,
        ...(r.busyForSec === undefined
          ? { idle_for_sec: r.idleForSec }
          : { busy_for_sec: r.busyForSec }),
        log_dir: r.logDir,
      })),
    ));
  }

  /**
   * **REPLS TOGETHER.** This was `for (const r of ...) await r.close()`, and a repl close was not the
   * 1-3 ms the first profile of it claimed: `Proc.kill()` walked the repl's subtree with its own `ps` then,
   * so it measured 25-31 ms each and 10 repls cost 251-299 ms of a quit
   * (`tracking:serial-shutdown-teardown`). It is a group kill now, with no `ps`; repls are independent of
   * one another, so they still close together.
   *
   * `settleAll`, so one repl whose kill throws cannot leave the rest of them — and my own log — open.
   */
  protected async dispose(scan?: ProcScan): Promise<void> {
    // NO PID ON THIS LINE, deliberately. `AgentWorker.pid` is its DEFAULT REPL's pid (see the getter),
    // and each repl records itself below — naming it here too would report one process twice and make the
    // summary's arithmetic a lie. An agent is not a process; the things under it are.
    const record = scan?.report?.begin({
      kind: "agent",
      id: this.id,
      name: this.name,
      parent: this.parent?.id,
    });
    await settleAll(
      "closing the repls of " + this.name,
      [...this.#repls.values()].map((r) => r.close(scan)),
      this.logs,
    );
    this.#repls.clear();
    this.logs.close();
    record?.done({ ending: "closed" });
  }
}

/**
 * `work`, or `null` once `ms` has passed — the bounded wait a run's end gets (`AgentWorker.#upload`).
 *
 * It bounds the WAIT and not the request: nothing is aborted, so a PUT already in flight can still land.
 * The timer is cleared on the way out either way, or a finished upload would hold the event loop for the
 * rest of the ceiling — the trap `wait()` documents for its own timer.
 */
async function within<T>(work: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<null>((r) => {
        timer = setTimeout(() => r(null), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
