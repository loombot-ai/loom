// Session — a rollout plus its surroundings (MCP servers, traces), with no idea
// what is driving it. This is the seam between loom and its *interfaces*: the CLI
// is one, a web UI or a gym is another, and each supplies only a driver.
//
// A driver needs four things, all here: open(), then either run() for one shot or
// start()/send()/end() for a conversation, then close(). Progress arrives through
// `onHandoff` — the same handoff a parent worker would receive.
import { basename, dirname, join } from "@std/path";
import { type McpConnection, type McpExit, type McpServerSpec, mountMcpServer } from "./mcp.ts";
import { makeProvider } from "./providers/factory.ts";
import { homeOf } from "./home.ts";
import { AGENT_LOG, mcpLogDir, rootAgentDir } from "./layout.ts";
import { snapshotReply } from "./shown.ts";
import { appendSession, readSession, runDir, stamp, trim, writeSession } from "./sessions.ts";
import { writeTraces } from "./traces.ts";
import {
  lastFrontEnd,
  pruneLine,
  pruneRuns,
  sweepRunScratch,
  writeRunStart,
} from "./prune_runs.ts";
import { appendLine } from "./start_notes.ts";
import { Rollout, type RolloutOptions, type RolloutResult } from "./worker/rollout.ts";
import { UNOWNED } from "./worker/bridge.ts";
import type { AgentWorker } from "./worker/agent.ts";
import type { Worker } from "./worker/worker.ts";
import type {
  AppLayer,
  ContentBlock,
  Handoff,
  Progress,
  TerminalStatus,
  ToolSpec,
} from "./worker/types.ts";
import type { ChatMessage } from "./providers/types.ts";
import type { AttachmentLimits } from "./repl/sendable.ts";
import type { FrontEnd } from "./worker/system_prompt.ts";
import { ProcScan } from "./proctree.ts";
import { UsageError } from "./usage_error.ts";
import { DEFAULT_MAX_INLINE_IMAGES } from "./worker/output.ts";
import { settleAll } from "./teardown.ts";
import { emptyInventory, endingFor, type Inventory, type ShutdownRecorder } from "./shutdown.ts";

export type { Progress };

/** Re-exported so a driver imports one name from one place. */
export type { Handoff };

/**
 * Everything a `Rollout` takes, plus the two things only a *session* has — and it is derived
 * rather than restated, so a new rollout knob does not have to be declared twice and threaded
 * through by hand. (It was, for `allowSh`, `onProgress`, `procBudget` and
 * `endOnIdle` in turn; 14 of 16 fields were duplicates.)
 *
 * `provider` is the one genuine difference: a **spec string** at the CLI boundary
 * (`openai:MODEL` | `bedrock:MODEL_ID` | `anthropic:MODEL` | `scripted:PATH.json`), resolved to a `Provider` here.
 */
export type SessionOptions = Omit<RolloutOptions, "provider"> & {
  provider: string;
  /** Override the folder the agent tree hangs off. Defaults to the run directory itself: the root
   * agent's folder is `<runDir>/root/` and everything else nests inside it (`loom/layout.ts`). There
   * is no `logs/` level any more — a conversation lives with its own logs. */
  logDir?: string;
  /** Cap on one assistant turn. Provider-specific; only Bedrock needs it explicitly. */
  maxTokens?: number;
  // No `maxContext` here: it is inherited from `RolloutOptions` above, where it is required and
  // positive. Restating it as optional is what let a Session be opened with no window — which is
  // how `loomd` shipped sessions that never compacted (audit item 9).
  /**
   * A durable conversation (`sessions.ts`). One path does both jobs: the root's transcript
   * is appended here after every handoff, **and** an existing file is resumed — so a driver
   * that wants to continue passes the same path it saved to. Unset writes nothing, which is
   * a task-mode run's default.
   */
  sessionFile?: string;
  /**
   * What can PUBLISH a UI in this run — the thing an app MCP registers itself with.
   *
   * Session-only, like `sessionFile`, because it is a fact about the SURROUNDINGS rather than about the
   * rollout: loomd passes one when it opens a session (`loomd/registry.ts`), and a terminal run leaves
   * it unset so `/app/register` refuses with `NO_APP_LAYER`. There is no flag and no address here on
   * purpose (`tracking:apps-register-themselves` ruling 4): an app never learns loomd's port, and the
   * relay is a function call in the process loomd already is.
   */
  apps?: AppLayer;
  /**
   * Which front end the ROOT agent talks to its person through — told to it in one line of its system
   * prompt (`FRONT_END_LINE`, `worker/system_prompt.ts`).
   *
   * Session-only for the same reason as `apps`: a fact about the SURROUNDINGS. loomd passes `"web"`
   * (`loomd/registry.ts`), an interactive `loom` passes `"terminal"` (`main.ts`), and task mode, tests and
   * harbor pass nothing — absent is a prompt byte-identical to one from before this existed. It reaches the
   * ROOT only (`Rollout.start`); a sub-agent's person is its parent. No URL or port (ruling 4 of
   * `tracking:apps-register-themselves`), and loomd's bind address is not what a remote person uses.
   *
   * Recorded in the run's run.json, and a resume whose previous run recorded the OTHER one appends one
   * harness notice saying so (`frontEndNotice`).
   */
  frontEnd?: FrontEnd;
  /**
   * A conversation to START FROM — a `.jsonl` `--task-file` (`sessions.ts` `loadTaskConversation`),
   * minus its last message, which is the `task`: the root begins with these messages already in its
   * transcript and the task is sent AFTER them — exactly a resume, from a file that is not this run's
   * conversation. Recorded in the run's `meta.json` as `task` (`taskRecord`), so an audit can tell the
   * file's turns — the first `messages` lines of `root/trace/trace.jsonl`, the request last, until a
   * compaction replaces that head — from the run's own.
   */
  seed?: { path: string; messages: ChatMessage[] };
};

/**
 * The harness notice for a conversation reopened through a different front end than it was last open in —
 * or `undefined` when there is nothing to say: either side unknown (a task run, or a previous run whose
 * run.json predates the record) or the same front end.
 */
export function frontEndNotice(
  now: FrontEnd | undefined,
  was: FrontEnd | undefined,
): ChatMessage | undefined {
  if (!now || !was || now === was) return undefined;
  const where = (fe: FrontEnd) => fe === "web" ? "the loomd web page" : "a terminal";
  const text = `[loom] resumed in ${where(now)}; this conversation was last open in ${where(was)}.`;
  return {
    role: "user",
    from: "loom",
    about: { kind: "front-end" },
    at: Date.now(),
    content: [{ type: "text", text }],
  };
}

/**
 * THE NOTICE FOR A SAVE THAT FAILED — what the conversation file does NOT hold, and what a `--resume`
 * of it would have had.
 *
 * The rule it keeps is the oldest one in this repo about writes: a write that did not happen must not
 * look like one (`repl/js/fileverbs.ts`, and `edit` refusing rather than no-opping). So the failure is
 * not swallowed, and it is said on STDERR as well as in the conversation — the file is the very thing
 * that is broken, and a notice that exists only inside a file nothing can write is not a notice.
 *
 * Both halves come back because they go to different places: `text` to stderr and the log, `message`
 * into the conversation where the failure happened, and so into the file with the first save that
 * lands. `missing` is the number of messages the file did not have, and `trace` is where they still are.
 */
export function saveFailedNotice(
  file: string,
  trace: string,
  missing: number,
  why: string,
): { text: string; message: ChatMessage } {
  const text =
    `[loom] at ${stamp()}: could not save ${file} (${why}). It was left exactly as it was, so a ` +
    `--resume at that moment would not have had the ${missing} message(s) written after it — they are in ` +
    `memory and in ${trace} until a save lands. This line is where that happened, and it was written by ` +
    `the first save that landed.`;
  return {
    text,
    message: {
      role: "user",
      from: "loom",
      about: { kind: "save" },
      at: Date.now(),
      content: [{ type: "text", text }],
    },
  };
}

/**
 * How long `end()` waits for a turn that is already in flight before abandoning it.
 *
 * Five seconds because this is a QUIT, not a deadline for useful work: the question is only whether a
 * call that has already been issued is about to return. A wedged one never will — see `end()` for the
 * twelve-minute measurement that made this a bound rather than an open wait.
 *
 * **THE DEFAULT IS THE SHIPPED BEHAVIOUR AND IS UNCHANGED: five seconds.** Nothing in loom sets the
 * override, no flag exposes it, and a quit any user ever sees still waits exactly as long as it did.
 *
 * `LOOM_QUIT_GRACE_MS` exists for the tests, and is read at CALL TIME rather than at module load so a
 * test can set it around the one call it is measuring instead of at import. The test that proves the
 * bound FIRES has to wait the whole grace out — it wedges a repl exec on purpose, so nothing can land
 * inside the window — and that is 5s of a test suite spent watching a constant. A junk or non-positive
 * value falls back to the default: a typo must not be a way to disable the bound, because the failure
 * it protects against (a quit that never returns) is invisible until someone is waiting on it.
 */
const QUIT_GRACE_DEFAULT_MS = 5_000;

/** The grace in force for this call — the default unless `LOOM_QUIT_GRACE_MS` says otherwise. */
export function quitGraceMs(): number {
  const raw = Deno.env.get("LOOM_QUIT_GRACE_MS");
  if (raw === undefined || raw === "") return QUIT_GRACE_DEFAULT_MS;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : QUIT_GRACE_DEFAULT_MS;
}

export class Session {
  /**
   * Connected servers, by OWNER and then by name — the pair `stopWorker(name)` closes.
   *
   * ONE map per run until 2026-09-22, which made every name run-global: spawn three children and brief
   * them the same way — the normal thing to do — and the first mounted `tally` while the second and
   * third were refused, by an error that never mentioned a sibling. Per owner, the refusal in
   * `#mountServer` is per AGENT, and a name another agent holds is not found here rather than guarded
   * by a check.
   */
  #clients = new Map<string, Map<string, McpConnection>>();
  /**
   * Mounts IN FLIGHT, by owner — counted against the budget from the moment the check passes.
   *
   * The connect is asynchronous, so without this two `startWorker.mcp` calls issued together (a
   * `Promise.all`, which is the shape the prompt teaches) would each see the same last slot free and
   * both take it. The check and the reservation are one synchronous step; the release is a `finally`.
   */
  #pending = new Map<string, number>();
  /** The NAMES of those in-flight mounts, by owner — so a second mount of one name is refused while the first connects. */
  #mounting = new Map<string, Set<string>>();
  /**
   * The bridge credential of each connected server, by owner and then by name — the token that server's
   * environment carries, kept so that closing the connection can take it back.
   *
   * Parallel to `#clients` rather than a field on `McpConnection`: the connection is `mcp.ts`'s and knows
   * nothing about the bridge, and the pair (owner, server) is already the identity every other path here
   * uses. Absent for an ownerless mount, which has no agent to be a credential for.
   */
  #mcpCreds = new Map<string, Map<string, string>>();
  #root?: AgentWorker;
  /**
   * The in-flight `close()`, so a second caller joins it instead of racing it.
   *
   * `main.ts` closes from TWO places on a signal: `flushOnSignal`'s handler and the `finally` of the
   * run loop. Both used to run `writeTraces` over the same paths concurrently, and `Deno.writeTextFile`
   * opens with O_TRUNC — so the second call zeroed the root's trace (`main.jsonl` in that layout, now
   * `root/trace/trace.jsonl`) and `Deno.exit(130)` could land before it wrote anything. Measured:
   * 0 bytes beside a complete 1116-byte `meta.json`, 2 runs
   * in 12 under load, surfacing as "got 0 messages" in the session kill test.
   *
   * Idempotent by PROMISE rather than a boolean: the second caller must not return before the traces
   * are on disk, or it would report a clean shutdown while the write was still going.
   */
  #closing?: Promise<void>;
  /**
   * Moves the conversation file's watermark, for the ONE thing besides a save that can: clearing a
   * conversation in place (`resetConversation`). Set by `open`, because the watermark it moves is a
   * closure over `open`'s locals (`saved`, `rewrite`) and nothing outside can reach them.
   */
  #clearWatermark?: () => void;
  /**
   * A SAVE NOW, whatever the saver's latch says — for `close`, which is the last moment the file can
   * have the messages a full disk kept out of it. Set by `open` for the same reason `#clearWatermark`
   * is: what it moves are `open`'s own locals and nothing outside can reach them.
   */
  #saveNow?: () => void;

  /** What a resume restored — empty for a fresh conversation. A driver needs the messages,
   * not just a count: a resume seeds the model's context and NOT your scrollback, so the
   * terminal has to reprint the tail itself (see `cli/tui.tsx` replay). */
  readonly resumed: ChatMessage[];

  private constructor(
    private opts: SessionOptions & { runDir: string },
    readonly rollout: Rollout,
    resumed: ChatMessage[] = [],
  ) {
    this.resumed = resumed;
  }

  /** How many messages a `.jsonl` `--task-file` put in front of its request — 0 for any other run. */
  get seeded(): number {
    return this.opts.seed?.messages.length ?? 0;
  }

  /**
   * The run's `meta.json` `task` for a `.jsonl` `--task-file`: its path; `messages`, the WHOLE file's
   * count — the seeded turns AND the live request, so the root trace's first `messages` lines are the
   * file as written; and the provider-billed input tokens of the FIRST request — the conversation's real
   * size, which a sample asserts on (the estimate a resume starts from is four characters a token; this
   * is the provider's count). `null` until a request reported usage; `undefined` for any other run.
   */
  taskRecord():
    | { path: string; messages: number; firstRequestTokens: number | null }
    | undefined {
    const h = this.opts.seed;
    if (!h) return undefined;
    return {
      path: h.path,
      messages: h.messages.length + 1,
      firstRequestTokens: this.rollout.root?.firstRequestTokens ?? null,
    };
  }

  /** Everything this run wrote: `meta.json`, `prompt/` and the `root/` agent folder. */
  get runDir(): string {
    return this.opts.runDir;
  }

  /**
   * THE MODEL THIS SESSION RUNS ON, as the resolved spec (`NAME:MODEL[@URL]`).
   *
   * THE SAME STRING ON BOTH DOORS, which is the only reason a page and a terminal may both name it: `loomd`
   * builds these options from `SpecChoice.spec` (`serve.ts`, sessionOptionsFor) and the CLI assigns
   * `args.provider = chosen.choice.spec` (`main.ts`) before it builds them. So "the model this session is on"
   * is one string, not two — the trap this accessor exists to close.
   */
  get spec(): string {
    return this.opts.provider;
  }

  /** Build the rollout and mount every configured MCP server. */
  static async open(opts: SessionOptions): Promise<Session> {
    const file = opts.sessionFile;
    const onDisk = file ? readSession(file) : undefined;
    // Seeding a conversation that already HAS turns would put the fixture after (or instead of) them,
    // and either answer is a guess — so a named session with something in it is refused, not merged.
    if (opts.seed && onDisk?.length) {
      throw new UsageError(
        `--task-file ${opts.seed.path} cannot seed ${file}: that conversation already has ${onDisk.length} message(s) — name a new --session, or omit it`,
      );
    }
    const resume = opts.seed ? opts.seed.messages : onDisk && trim(onDisk);
    // A crash between a tool call and its results leaves that orphan as the file's last line, and `trim`
    // drops it from what the model sees. The FILE must lose it too, at the first save: appended after, every
    // later turn would sit behind it, and the next load would trim back to the crash and drop them all.
    // A seeded history is not in the file yet, so the first save writes it whole — which is what makes
    // the run's own conversation resumable like any other.
    let rewrite = opts.seed !== undefined ||
      (onDisk !== undefined && resume!.length !== onDisk.length);
    // Messages already on disk. Starts at 1 because a session file holds NON-SYSTEM
    // messages only — the prompt is rebuilt on every resume, which is what lets an edited
    // one take effect.
    let saved = 1 + (resume?.length ?? 0);
    // Compactions the file already reflects. Watched rather than inferred: a compaction can leave the
    // transcript longer than it was at the last handoff, so no comparison of lengths can detect it.
    let compactions = 0;
    // Quarantines, likewise: a quarantine changes an EARLIER message in place (`quarantine.ts`), so only a
    // rewrite takes the poison out of the file — an append would resume it straight back in.
    let quarantines = 0;
    // Everything this run writes goes in one directory: `meta.json`, `prompt/`, and the agent tree
    // under `root/`. Per RUN rather than per session, because a session spans every resume and
    // /restart while these describe one process — sharing a directory is what made each run
    // overwrite the last one's traces.
    //
    // AND THE SCRATCH OF RUNS THAT ARE OVER GOES AT THE START TOO, not only at a stop
    // (`prune_runs.ts` sweepRunScratch). A run that is SIGKILLed runs no handler, so the next clean stop
    // used to be the only door there was - and a conversation nobody reopened never got one. BEFORE this
    // run's own folder exists, so nothing here can be looking at the run it is starting; bounded, and
    // never fatal.
    const scratchLine = file ? await Session.sweepOldScratchLine(file) : undefined;
    const run = runDir(file, opts.workdir);
    // THE RUN'S SCRATCH DIR IS *INSIDE* THE RUN — `<runDir>/tmp` — and it is made HERE, as the run starts
    // (2026-10-01). It is the same directory the `loom-run-…` folder used to be: granted to every repl,
    // exported as `TMPDIR`, where an MCP image is written. Only its HOME moved. Under the OS temp root
    // nothing swept it — 259 abandoned dirs were measured sitting there, one holding 3.86M files from killed
    // test suites — and a person reading a shutdown report had to be told `rm -rf` to reclaim one. Inside
    // the run it is swept WITH the run by the next stop's `prune_runs` (a run folder is deleted whole), and
    // what a dead run left is visible exactly where an operator already looks for that run.
    const tmpDir = join(run, "tmp");
    await Deno.mkdir(tmpDir, { recursive: true });
    // What that sweep did is said in THIS run's log, which is where the stop's own prune line goes as
    // well: one conversation, and the runs it has left behind.
    if (scratchLine) appendLine(join(rootAgentDir(run), AGENT_LOG), scratchLine);
    // AT START, not at close with meta.json: a later stop's prune keeps a run whose process is alive
    // (`prune_runs.ts`, rule 4), and a crashed run's close never comes. Only with a conversation: that is
    // EVERY RUN, WITH OR WITHOUT A CONVERSATION (2026-10-19). This used to be written only when there was a
    // `file`, on the argument that a run folder is pruned BESIDE a conversation and
    // `#pruneIfNothingWasSaid` removes what nothing was said into. That argument left the ONE run shape
    // that has no conversation of its own — `<workdir>/.loom/runs/<run>` - with NO `run.json`, and
    // `run.json` is what makes a folder a run AT ALL: `segments.ts` `runFolderOf` is asked before anything
    // else on the upload path, so such a run's archive was `not-a-segment` and its whole trace was never
    // uploaded, silently. Nothing prunes these folders by the conversation rules either way
    // (`#pruneIfNothingWasSaid` returns at once with no `file`), so the record costs nothing and it is what
    // makes the shape's segments nameable in the first place.
    // The front end this conversation was LAST open in, read before this run records its own. Only from the
    // conversation's own folder: a run under the shared `.loom/runs` could be any conversation's.
    const notice = file && !opts.seed && resume?.length && dirname(run) === dirname(file)
      ? frontEndNotice(opts.frontEnd, lastFrontEnd(dirname(run), basename(run)))
      : undefined;
    writeRunStart(run, opts.provider, undefined, undefined, opts.frontEnd);
    // Appended AFTER `saved` was counted, so the first save writes it to the file like any new message.
    const resumed = notice ? [...resume!, notice] : resume;
    /**
     * Persist the root transcript, compaction-aware. Called from TWO hooks and defined once.
     *
     * A SHRUNK transcript means compaction replaced its head — that is the only thing that makes it
     * shorter, since turns are otherwise only ever pushed. Rewrite rather than append: the summary
     * belongs where the messages it replaced were, and the tail it preserved is already in the file.
     * (This used to be silent: `slice(saved)` came out empty, nothing was written, and the mark quietly
     * reset — so the file kept the full uncompacted history and resume reloaded all of it, undoing the
     * compaction.)
     *
     * The file holds NON-SYSTEM messages, so index 0 is dropped; the archived head lives on in
     * `<agent>/trace/compacted-<n>.jsonl`, written before the summariser ran.
     *
     * A SAVE THAT FAILS DOES NOT END THE RUN (2026-10-09). It threw straight out of here, up through
     * `emitHandoff` and `AgentWorker.finish` and out of loom: six sub-agents died with the process and
     * five worktrees were left holding uncommitted work, over a cause (a full disk) that a person fixes
     * in seconds. It is a RECORD failure and not a WORK failure — every message is still in
     * `root.transcript` and in `<agent>/trace/trace.jsonl` — so what a failed save costs is only how
     * current the file is. What must NOT happen is that cost passing unmentioned: it is said out loud
     * (stderr, the agent log, and a `[loom]` notice in the conversation) and the gap is MARKED, so a
     * reader of the file later sees where it stopped rather than a conversation that looks continuous.
     *
     * The marks move LAST, and that is the whole of the recovery: `saved`, `rewrite` and the two
     * counters advance only on a write that LANDED, so a failed save leaves every message it wanted
     * exactly where it found it and the next save writes them all again.
     */
    // HOW LONG A LATCHED SAVER WAITS before it touches the disk again. A full disk is a STATE, not an
    // event: retrying at every handoff would hit the same disk with the same bytes and say the same
    // thing again, so the retry is spaced. Nothing waits on it — `saved` has not moved, so every
    // message since the failure is still where it was — and `close()` forces one last attempt whatever
    // the clock says, because a run that ends as the disk comes back should still land whole.
    const SAVE_RETRY_MS = 30_000;
    /** When a save last failed; 0 while healthy. What the retry spacing and the notice read. */
    let saveFailedAt = 0;
    /** Has the CURRENT gap been reported? Said once, not once per attempt. */
    let gapReported = false;

    /**
     * What a save that failed does, in one place: latch it, distrust the file, and SAY SO — to the
     * person now, and to the file at the next save that lands.
     *
     * `rewrite` is set because a failed write leaves nothing trustworthy: `appendSession` rolls a
     * partial line back, and a rollback that could not leaves one that nothing may append after. A
     * whole rewrite is the one write that is right in both cases, and it is the rule the trace file
     * (`traces.ts`) already follows.
     */
    const saveFailed = (root: AgentWorker, path: string, e: unknown) => {
      const why = e instanceof Error ? e.message : String(e);
      saveFailedAt = Date.now();
      rewrite = true;
      if (gapReported) {
        root.logs.writeLine(`[loom] still cannot save ${path}: ${why}`);
        return;
      }
      gapReported = true;
      const notice = saveFailedNotice(
        path,
        root.traceFile.path,
        Math.max(0, root.transcript.length - saved),
        why,
      );
      // PUSHED, not spliced in. Splicing it at the gap is the tempting version and it is wrong: the
      // transcript is an array other things hold INDEXES into — the trace writer marks how much of it its
      // file holds — and inserting in the middle makes every one of them stale (measured while writing
      // this: the root trace came out with the task message in it twice). Pushed on the end, nothing moves.
      // The position is still the right one: the failure happened just after the messages the file does
      // not have, so the mark sits directly behind them and every LATER turn is written after it.
      root.transcript.push(notice.message);
      root.output.notice(notice.text + "\n");
      root.logs.writeLine(notice.text);
      console.error(notice.text);
    };

    const saveConversation = (force = false) => {
      if (!file) return;
      const root = rollout.root;
      // A handoff can only come from a started root, but the type does not know that and asserting it
      // is how the "quit before typing" crash got in.
      if (!root) return;
      if (!force && saveFailedAt && Date.now() - saveFailedAt < SAVE_RETRY_MS) return;
      // ONE write, tried TWICE: the failure worth retrying is the transient one (full a moment ago,
      // freed a moment later) and a second attempt costs a syscall. More often is pointless — a disk
      // that is still full answers the same way every time.
      const write = () => {
        if (rewrite || root.compactions !== compactions || root.quarantines !== quarantines) {
          writeSession(file, root.transcript.slice(1));
        } else {
          appendSession(file, root.transcript.slice(saved));
        }
      };
      try {
        write();
      } catch {
        try {
          write();
        } catch (e) {
          saveFailed(root, file, e);
          return;
        }
      }
      // A write LANDED: only now do the marks move, and only now is there nothing to report.
      rewrite = false;
      compactions = root.compactions;
      quarantines = root.quarantines;
      saved = root.transcript.length;
      saveFailedAt = 0;
      gapReported = false;
    };
    // THE OTHER WAY THE WATERMARK MOVES, and the only one that is not a save. A clear archives the file
    // this session is saving to, so what is left is a conversation the file does not hold at all — the
    // saved index has to go back to 1 (the system message, which the file never carries) and the next
    // save must write the transcript WHOLE. Append instead and the fresh conversation would be written
    // only once it grew past the OLD conversation's length: every message below that mark, on disk
    // nowhere, in an archive that says the clear was the end of it.
    const fileStartsAgain = () => {
      saved = 1;
      rewrite = true;
    };

    // Spread, not a field-by-field copy: the extra `mcp`/`traces` keys are harmless to
    // Rollout, and forwarding by hand is exactly what went stale each time a knob was added.
    const rollout = new Rollout({
      ...opts,
      // Passed rather than computed inside `Rollout`: only a SESSION has a run directory, and a bare
      // `Rollout` (every test, and `child_snapshot.ts`) must keep the `loom-run-…` folder under the OS
      // temp root, which is the only thing `makeRunTmpDir`'s owner marker and start-time sweep exist for.
      tmpDir,
      logDir: opts.logDir ?? run,
      provider: await makeProvider(opts.provider, opts.maxTokens),
      // A sub-agent's `{ provider }` is built by the SAME factory with the SAME `--max-tokens`: a
      // session flag, which each provider applies to its own model.
      providerSpec: opts.provider,
      providerFor: (spec) => makeProvider(spec, opts.maxTokens),
      task: opts.task ?? "",
      resume: resumed,
      // ONE saver, called from two hooks. Duplicating this logic is how the compaction mark got
      // quietly reset once already (see the comment below), so the per-turn and per-handoff paths
      // share it rather than each keeping their own copy.
      // A root handoff is the moment the agent has stopped producing, so the file is always
      // turn-aligned: a crash costs at most the turn in flight, never half a turn.
      // EVERY TURN, not only at idle: `onHandoff` fires when the root goes idle or terminal, and a
      // task-mode run never idles between turns — so a handoff-driven save writes nothing until the run
      // ends, and a SIGKILLed run leaves no transcript at all. Measured 2026-09-20: two wedged eval
      // trials left an empty transcript, so the phase the hang happened in could not be established.
      onTurn: saveConversation,
      // THE PICTURES A REPLY SHOWS THE HUMAN, snapshotted as the reply LANDS: the first moment loom holds it,
      // while the run's TMPDIR certainly exists (`loom/shown.ts`). The map rides on the stored message. Only
      // with a conversation file, which is what `shown/` sits beside. Never fatal: a snapshot that fails
      // leaves the reference as text.
      ...(file
        ? {
          shownFor: (text: string): Record<string, string> | undefined => {
            try {
              return snapshotReply(file, text, {
                workdir: opts.workdir,
                roots: [opts.workdir, ...(opts.addDirs ?? []), rollout.tmpDir],
              }, (line) => {
                try {
                  const dir = join(rootAgentDir(opts.logDir ?? run), "log");
                  Deno.mkdirSync(dir, { recursive: true });
                  Deno.writeTextFileSync(join(dir, "shown.log"), line + "\n", { append: true });
                } catch { /* a log that cannot be written is not a reason to lose the turn */ }
              });
            } catch (e) {
              console.error(`[loom] snapshotting a reply's images failed: ${(e as Error).message}`);
              return undefined;
            }
          },
        }
        : {}),
      onHandoff: file
        ? (h) => {
          saveConversation();
          opts.onHandoff?.(h);
        }
        : opts.onHandoff,
    });
    // A seeded history is not a RESUME of this conversation, so `resumed` stays empty and nothing
    // announces one; `seeded` is how a driver sees it.
    const session = new Session(
      { ...opts, runDir: run },
      rollout,
      opts.seed ? [] : resumed ?? [],
    );
    // The clear's half of the save bookkeeping — see `resetConversation`.
    session.#clearWatermark = fileStartsAgain;
    // The END of the run tries once more whatever the latch says: a run that finishes while a disk is
    // full would otherwise leave its last turns in memory only, and this is the last moment they can
    // reach the file at all.
    session.#saveNow = () => saveConversation(true);
    // How `/mcp/mount` reaches this Session. Installed before any mounting, so a server the agent
    // asks for on its first turn is reachable even though nothing is mounted at open.
    rollout.bridge.mcp = {
      mount: (name, spec, owner) => session.#mountServer(name, spec, owner),
      unmount: (name, owner) => session.#unmountServer(name, owner),
      // The two questions an OWNER asks about its own servers: what they cost it, and how they die with
      // it. Installed here with the other two because this is the object every worker is handed
      // (`Rollout.#common`), and `Session` is the only thing that holds a connection.
      // LIVE servers only: one whose process has ended holds no process, so it holds no slot either —
      // its record stays until `stopWorker`, as a finished shell worker's does, but the slot comes back at
      // the exit. Measured before this: two dead servers held two slots until they were stopped by name.
      count: (owner) =>
        [...(session.#clients.get(owner.id)?.values() ?? [])].filter((c) => !c.ended).length +
        (session.#pending.get(owner.id) ?? 0),
      status: (name, owner) => {
        const conn = session.#clients.get(session.#keyOf(owner))?.get(name);
        return conn ? (conn.ended?.status ?? "running") : undefined;
      },
      closeAll: (owner, scan) => session.#closeServers(owner.id, scan),
      // Where the server's stderr goes, answered from the CONNECTION that holds it rather than computed
      // a second time: `help(workers.<name>)` is where an agent reads it now that the handle is gone, and
      // two places deriving the run layout is two places that can be wrong about it.
      logDir: (name, owner) => session.#clients.get(session.#keyOf(owner))?.get(name)?.logDir,
    };
    // How `/app/*` reaches something that can serve a page. Passed straight through rather than wrapped:
    // the layer's whole job is state the Session does not hold, and the identity the routes need is
    // assembled by the bridge from the token that was presented. Unset for every run but a loomd one.
    rollout.bridge.app = opts.apps;
    // NOTHING is started here, and nothing is DISCOVERED either: there is no declared set to scan for.
    // A server exists for this run exactly when the agent named its command — `startWorker.mcp` — so a
    // library of a hundred entries costs nothing, and a run cannot be affected by a server it never
    // mounted.
    return session;
  }

  /**
   * Connect one server and mount its tools. The single path every mount goes through, so there is one
   * place the environment is composed and one place a failure is reported.
   *
   * **A `command` needs `allowSh`; a `url` does not.** That line is where the grant falls, and it took a
   * demonstration to place it correctly.
   *
   * A `command` is an arbitrary program, and the harness runs with `-A`, so the child is spawned **more
   * privileged than the repl that asked for it**. Under `--no-repl-sh` the repl has no `--allow-run` at
   * all and `sh` is not even defined — yet `startWorker.mcp("x", "./script")` would run that script as
   * the harness. Measured, not reasoned: the script wrote a file containing `SPAWNED AS HARNESS` while a
   * control in the same shape confirmed the sandbox was genuinely on. That is a complete escape of the
   * flag whose entire purpose is "this run may not start processes".
   *
   * Two comments once told readers this gate existed — `js_repl.ts` mountServer and `bridge.ts`
   * `/mcp/mount`, both pointing HERE for the rule — while no check was ever written. Documented
   * security is worse than absent security: it is believed. This makes them true.
   *
   * **What changed when declared servers went away.** The gate used to exempt a server declared in
   * `<entry>/mcp.json`, on the ground that the bound was who WROTE the declaration rather than what it
   * ran. There is no declaration any more: every command reaches here because agent code named it, so
   * there is nothing left to exempt and the exemption is gone. The cost is real and is stated in the
   * refusal — a `--no-repl-sh` run can no longer start a local server at all, only a remote one — and it
   * is the honest side of the trade, because the alternative is a flag that means nothing.
   *
   * `url` stays ungated, and after 2026-09-22 there is nothing left that could gate it: `allowNet`
   * is gone, so gating a remote server would be a NEW rule rather than the enforcement of a promised
   * one, and it would deny an HTTP server to exactly the sandboxed runs that most want tools without
   * subprocesses. A run that must not reach a host denies it at the container.
   */
  /**
   * `~/.loom/app-data/<app>` — an app's DURABLE home, made on demand for a mount that declared one.
   *
   * A SIBLING OF `library/` under the person's loom folder, so "where did my data go" has one answer for
   * every app on this machine rather than one per workdir. `home.ts` decides whose home; with NO home there
   * is no personal root at all (the same rule the library roots follow), and an app that declared durable
   * data is then told NOTHING rather than handed a guessed path — loomd refuses to start without HOME and the
   * CLI says so once, so this is a corner, not a policy.
   *
   * Named by the MOUNT's name, which is the app's identity everywhere else too (its MCP namespace, its tab,
   * its log file). An app may spell a different `--app` for itself, and then the two disagree — the harness
   * cannot see inside another program's argv, and the name it holds is the one it was given.
   */
  async #appDataDir(name: string): Promise<string | undefined> {
    const home = homeOf(this.opts.home);
    if (!home) return undefined;
    const dir = join(home, ".loom", "app-data", name);
    await Deno.mkdir(dir, { recursive: true });
    return dir;
  }

  async #mountServer(name: string, spec?: unknown, owner?: Worker): Promise<ToolSpec[]> {
    if (!name) throw new Error("startWorker.mcp(name, command): a server needs a name");
    const key = this.#keyOf(owner);
    // PER AGENT, and the words are unchanged: what was a collision between two agents that could not
    // see each other is now only a collision with yourself, which is a mistake the message already fits.
    // A server whose process has ENDED is not a claim on its name — the rule a shell worker and a sub-agent
    // follow (`freeStaleWorker` in `js_repl.ts`): its record is dropped, quietly, and the mount goes on.
    // Quietly because it already said it ended; a `stopped` notice for it would be a second one.
    if (this.#clients.get(key)?.get(name)?.ended) await this.#dropServer(key, name);
    if (this.#clients.get(key)?.has(name)) {
      throw new Error(`mcp server "${name}" is already connected`);
    }
    // ...or CONNECTING: `#clients` is written only after the connect resolves, so without this two mounts of
    // one name issued together both passed the check above, and the second `set` replaced the first
    // connection — which nothing could close any more, so its process outlived the run.
    if (this.#mounting.get(key)?.has(name)) {
      throw new Error(`mcp server "${name}" is already connecting`);
    }
    // NO RESERVED-NAME CHECK, and nothing replaces it. `mount` was refused here and in `checkName`
    // because the old `tools.mount` verb was attached over the very object that held the mounted
    // namespaces, so a server by that name ran, held a child, and was unreachable. The mount verbs are
    // GLOBALS now — neither root carries a verb or a field — so there is no name left to shadow, and the
    // list went with both of its enforcement sites.
    //
    // The asymmetry the deleted comment measured still holds for every check that REMAINS below, and is
    // why they are here: repl code holds its worker's bridge credential — that is how a worker's tools
    // reach the harness — so it can call `/mcp/mount` itself (through its own `call`, `repl/js/wire.ts`)
    // and skip the verb entirely. The credential is no longer in the repl's ENVIRONMENT, so a process it
    // spawns cannot (tracking:repl-protocol-shares-stdio); the repl's own code still can.
    // `js_repl.ts` is the ergonomic error; this is the enforced one.
    // No declared set to fall back on: a mount that names no source has nothing to start, and saying so
    // here means the bridge cannot be driven into the SDK with `command: undefined`.
    if (!spec || typeof spec !== "object") {
      throw new Error(
        `mcp server "${name}": needs a command or a url — startWorker.mcp(name, command).`,
      );
    }
    const s = spec as McpServerSpec;
    // A `command` spawns as the HARNESS (`-A`), which is wider than anything the repl can do by itself
    // — so it needs the flag that governs starting processes. Every command is the agent's own now, so
    // there is no exempt case; see the doc comment.
    if (s.command && this.opts.allowSh === false) {
      throw new Error(
        `mcp server "${name}": starting a \`command\` needs subprocesses, which this run denies ` +
          `(--no-repl-sh) — the child would be spawned by the harness at -A, past the flag. A remote ` +
          `server still works: startWorker.mcp("${name}", "https://…").`,
      );
    }

    // **A SERVER IS A PROCESS, and until 2026-09-22 nothing counted it.** It comes out of the MOUNTING
    // AGENT's budget at the same 1 a repl costs, refused in the same words (`agent.ts`'s repl path), so
    // an agent meets one rule about processes rather than two. `#makeRoom` guards spawns and repls and a
    // mount reached neither: global name-uniqueness was the only thing bounding duplication — one
    // `slack` per run, by accident — and per agent that bound is gone.
    //
    // REFUSED, never EVICTED. `#makeRoom` stops the caller's idle children to make room for a spawn;
    // doing that here would make "mount a server" able to kill a sub-agent, which is new behaviour
    // nobody has argued for (`apps-refactor-survey.md` §2.5). A refusal naming what to free is enough.
    //
    // Nothing to charge when there is no owner: a mount before the root exists belongs to no agent, and
    // only a test can reach that (the one production path is a repl request, inside a turn).
    const who = this.#ownerOf(owner);
    if (who && who.procFree < 1) {
      throw new Error(
        `process budget exhausted: ${who.procBudget} in use — repl_stop another repl or ` +
          `stopWorker a worker before starting '${name}'`,
      );
    }
    // RESERVED before the first await, released in the `finally`: see `#pending`.
    this.#pending.set(key, (this.#pending.get(key) ?? 0) + 1);
    const mounting = this.#mounting.get(key) ?? new Set<string>();
    mounting.add(name);
    this.#mounting.set(key, mounting);

    // THE BRIDGE CREDENTIAL FOR THIS SERVER, minted before it is spawned because it goes into the
    // environment. This is what makes a loom app possible at all: a server can now call back in, and
    // `ToolBridge.#mcpTokens` records which server it is so its registrations can die with it.
    //
    // Only when there is an OWNER. An ownerless mount (before the root exists, or a bare `Rollout` in a
    // test) has no agent whose app it would be, and a credential resolving to nobody is one nothing can
    // authorise or clean up.
    const cred = who ? crypto.randomUUID().replaceAll("-", "") : "";
    if (who) this.rollout.bridge.registerMcp(cred, who, name);

    // THE ONE DURABLE PATH, AND ONLY WHEN THE APP DECLARED IT (2026-10-01). `~/.loom/app-data/<name>` is
    // made HERE, by the harness, because a variable naming a directory nobody created is a variable an app
    // cannot use — and it is made for a mount that SAID SO (`spec.data`, i.e. `startWorker.mcp(name,
    // command, args, { data: true })`), so its absence is the answer "you keep nothing durable" rather than
    // an invitation to invent a path. `undefined` is the common case.
    const dataDir = s.data === true ? await this.#appDataDir(name) : undefined;

    try {
      const conn = await mountMcpServer(this.rollout.bridge, name, s, {
        // TMPDIR first, so a task that sets its own still wins.
        //
        // Without this an MCP server inherits the HARNESS's TMPDIR — the OS temp root — and a
        // server that saves a file and returns its path hands back a path the repl cannot open,
        // because the repl is granted the run's temp dir and not that one. The failure surfaces
        // as the agent being unable to read a path a tool just gave it, which reads like an
        // agent fault. Returning a path is the commonest way a real server hands over an image,
        // so this is the shape most likely to bite.
        // TMPDIR, then the bridge, then the spec's own — so a task that sets either still wins.
        //
        // `LOOM_BRIDGE_*` is the pair an app MCP registers with (a repl gets the same two on its `hello`
        // line, never in its env — `repl/repl.ts`), and it has to be injected HERE
        // for the reason TMPDIR does: `mcp.ts` spawns with `{...Deno.env.toObject(), ...opts.env,
        // ...spec.env}`, and that first spread is the HARNESS's environment, which holds neither value —
        // the bridge's port is ephemeral and the token is per worker. Without these two lines an app MCP
        // sees nothing to register with.
        //
        // **A PER-RUN STATE DIRECTORY NEEDS NO VARIABLE OF ITS OWN** (2026-10-01, dropping
        // `LOOM_APP_STATE_DIR`, which this block used to set). Per-run state is TEMP BY DEFINITION, and
        // the app already inherits the one variable that says where temp is: `TMPDIR`, above. Its
        // lifetime guarantee is unchanged and now structural rather than promised — `this.rollout.tmpDir`
        // is `<runDir>/tmp`, so state written there dies with the session and is swept with the run by
        // `prune_runs`. If something must OUTLIVE the run it was never per-run state, and `LOOM_APP_DATA_DIR`
        // below is where that goes.
        //
        // **`LOOM_APP_DATA_DIR` IS THE OTHER KIND OF FACT** — a path an app could not have derived, told
        // only to an app that declared it needs one (see `dataDir` above). THE ABSENCE OF THE VARIABLE IS
        // THE SIGNAL: an app that keeps nothing durable has nothing to write, and the page's `localStorage`
        // covers a device preference without loom being involved at all.
        //
        // IT IS A CONVENTION, NOT A CAPABILITY. An MCP server has no sandbox, so this invites rather than
        // restricts and an app could write there whether or not it declared anything; enforcement is the
        // capability-manifest milestone.
        env: {
          TMPDIR: this.rollout.tmpDir,
          ...(dataDir ? { LOOM_APP_DATA_DIR: dataDir } : {}),
          ...(cred ? { LOOM_BRIDGE_URL: this.rollout.bridge.url, LOOM_BRIDGE_TOKEN: cred } : {}),
          ...s.env,
        },
        cwd: s.cwd ?? this.opts.workdir,
        // ...and inline image blocks are written here for the same reason.
        tmpDir: this.rollout.tmpDir,
        // `<owner>/mcp/<name>/stderr`, so a server that complains is readable where everything else
        // about the agent that started it is. **The OWNER's folder, not the root's** — a sub-agent's
        // server lives at `root/agents/<name>/mcp/<server>/`, which is the folder the run layout
        // already gives it (`tracking:loom-apps-as-mcp`, "Delegating to a sub-agent").
        // This said the ROOT for a while, on the ground that a server outlives any one exec so there
        // was no other agent to attribute it to; the mounting worker IS that agent, and it is the one
        // reading the log. Absent before the root exists — a mount can only happen during a turn, so
        // the production path always has one, and a test that mounts earlier keeps the old
        // `stderr: "ignore"`.
        logDir: who ? mcpLogDir(who.logDir, name) : undefined,
        // Whose registry the tools go into, which is the same answer as whose folder they log to.
        owner: key,
        // A push from the server becomes a message to the agent that MOUNTED it, the same way a shell
        // worker's stdout line does: onto `inputQueue` as an `output`, since this is the agent's OWN
        // machinery speaking to it rather than an instruction from anyone. A parked agent therefore wakes
        // on it, because any queued message ends a `wait`.
        //
        // **THE OWNER, NOT THE ROOT — this is what makes delegating a worker real.** The design's
        // sub-agent case (`tracking:loom-apps-as-mcp`) is one sentence: the SUB-AGENT
        // mounts the channel and "its notifications wake the sub-agent, not the parent". Pushing to the
        // root instead means a parent that delegated a worker is woken for every decision its child was
        // given the app to make — the context saving that delegation is FOR, spent twice. Measured in
        // `tests/app_e2e_test.ts`, which is where the child's own wake is asserted.
        //
        // A TERMINAL owner falls back to the root, because a push nobody will read is a push lost: the
        // root is the agent that can still answer it, or `stopWorker` the server that sent it.
        // A mount can only happen DURING a turn — the one production path is a repl request
        // (`bridge.ts`: `this.mcp.mount(...)`), and repl code runs inside an exec — so `#root` exists by
        // the time any notification can arrive. Nothing is buffered for the pre-start case on purpose:
        // there is no config-driven mount to reach it (`mcp_test.ts` asserts the workdir holds no config
        // at all), and a queue with no reader is a leak rather than a feature.
        onNotification: ({ method, params }) => {
          const to = owner && !owner.terminal ? owner : this.#root;
          if (!to || to.terminal) return; // nobody will read it
          // `notifications/message` carries {level, logger, data}; anything else is a server's own
          // method. Both are rendered as text because the agent reads text — the method name is kept so
          // a custom push is distinguishable from a log line.
          //
          // **A `data` that is not a STRING is structure, and it is JSON like the rest of the params.**
          // `String(params.data)` was applied to any `data` at all, which is right for a log record and
          // destroys anything else: measured in `tests/app_e2e_test.ts`, an app channel's
          // `notifications/app/event` — whose `data` is the browser event's payload — reached the agent
          // as the eight characters `[object Object]`. The agent was woken and told nothing: no event
          // name, no state, not even the tool to answer with. A push whose content cannot survive the
          // trip is worse than no push, because the turn is spent either way.
          const p = (typeof params === "object" && params !== null ? params : {}) as Record<
            string,
            unknown
          >;
          const body = typeof p.data === "string" ? p.data : JSON.stringify(p);
          to.inputQueue.push({
            from: name,
            name,
            at: Date.now(),
            kind: "output",
            source: "mcp",
            blocks: [{ type: "text", text: `${method} ${body}` }],
          });
        },
        // The server's process ENDED ON ITS OWN — see `#serverExited`.
        onExit: (e) => this.#serverExited(key, name, e),
      });
      const mine = this.#clients.get(key) ?? new Map<string, McpConnection>();
      mine.set(name, conn);
      this.#clients.set(key, mine);
      if (cred) {
        const creds = this.#mcpCreds.get(key) ?? new Map<string, string>();
        creds.set(name, cred);
        this.#mcpCreds.set(key, creds);
      }
      // Every live repl learns the new namespace, and so does the next one created — see
      // `Rollout.refreshCatalogue`, which is what makes a post-open mount reachable at all.
      this.rollout.refreshCatalogue();
      // The SPECS, in the order the server listed them. `.map((t) => t.name)` stood here, and the repl
      // could then only report names — see `startReport` in `js_repl.ts` for what that cost.
      return this.rollout.bridge.catalogue(key).filter((t) => t.server === name);
    } catch (e) {
      // A SERVER THAT NEVER MOUNTED HOLDS NO CREDENTIAL. The child may have been spawned before the
      // handshake failed, so the token has to be taken back here rather than left live for a process
      // nothing is tracking.
      if (cred) this.rollout.bridge.forgetMcp(cred);
      throw new Error(
        `mcp server "${name}" failed to mount: ${e instanceof Error ? e.message : String(e)}`,
        { cause: e },
      );
    } finally {
      // The reservation goes whether the connect succeeded (the connection now holds the slot) or threw
      // (nothing holds it). A refused mount that kept its slot would be a leak nothing could free.
      const n = (this.#pending.get(key) ?? 1) - 1;
      if (n > 0) this.#pending.set(key, n);
      else this.#pending.delete(key);
      mounting.delete(name);
      if (!mounting.size) this.#mounting.delete(key);
    }
  }

  /**
   * WHOSE mount this is.
   *
   * An OWNERLESS mount belongs to the ROOT (decided by Xiaohu, 2026-09-22): the parameter is optional,
   * 16 test call sites rely on that, and the root is already the fallback for the log folder and for a
   * server's notifications. Before the root exists there is no agent to attribute one to, so it belongs
   * to nobody — visible to every agent (`UNOWNED`) and charged to no budget, which is exactly what a
   * mount at open was before any of this.
   */
  #ownerOf(owner?: Worker): Worker | undefined {
    return owner ?? this.#root;
  }

  /** The registry key for an owner — see `#ownerOf`. */
  #keyOf(owner?: Worker): string {
    return this.#ownerOf(owner)?.id ?? UNOWNED;
  }

  /**
   * Close one server and drop its namespace. The counterpart `startWorker.mcp` needs: without it a long
   * session only ever accumulates, and a server started for one task keeps running for the rest.
   *
   * Returns whether there was anything to close, so "not connected" is an answer rather than an error —
   * disconnecting twice is harmless and should not cost a turn.
   *
   * **Scoped BY CONSTRUCTION since 2026-09-22.** It used to take a name and close it for any caller, so
   * a child could close its parent's server and be told `true`; now it looks only in the caller's own
   * registry and there is no ownership check anywhere, because there is nothing of anyone else's to
   * find. What the change needed was not a check but a WORDING — see the refusal below.
   *
   * How many servers a run may hold is now bounded, which it was not: each one costs its owner a process
   * slot (`#mountServer`), so a loop inventing names (`x1`, `x2`, …) stops at the budget rather than
   * running until the machine does.
   */
  async #unmountServer(name: string, owner?: Worker): Promise<boolean> {
    const key = this.#keyOf(owner);
    const mine = this.#clients.get(key);
    const conn = mine?.get(name);
    if (!conn) {
      // Two different mistakes reach here and they must not get the same answer. A name NOBODY has is
      // `false`, and that stays: dropping the same name twice is what a retry does and it must not cost
      // a turn (`mcp_test.ts`, "twice is harmless"). A name ANOTHER AGENT has is a refusal — the old
      // code closed it and answered `true`, and an agent told "no such server" would conclude the name
      // is free and go on to mount its own under it.
      //
      // The lookup below is a DIAGNOSTIC, not the check: the teardown is already scoped, and this only
      // decides the wording.
      const holder = [...this.#clients.entries()].find(([k, m]) => k !== key && m.has(name));
      if (holder) {
        const whose = this.rollout.workers.get(holder[0])?.name ?? holder[0];
        const held = [...(mine?.keys() ?? [])];
        throw new Error(
          `mcp server "${name}" is not yours: it belongs to another agent (${whose}), and a server is ` +
            `closed by the agent that mounted it. You have: ${
              held.length ? held.join(", ") : "no servers"
            }.`,
        );
      }
      // A REPL IS NOT A WORKER, and its name is the likeliest miss that reaches here: the two do not
      // share a namespace, and the verb that ends a repl is NATIVE and outside — a repl is the thing a
      // worker is started FROM. Named rather than answered `false`, because the agent asking holds a name
      // it believes is stoppable, and this error is the only place that mapping can reach it.
      const asRepl = (owner as AgentWorker | undefined)?.repls?.find((r) => r.name === name);
      if (asRepl) {
        throw new Error(
          `"${name}" is a REPL, not a worker — stopWorker stops workers. A repl is ended with the repl_stop ` +
            `TOOL, which is native and outside the repl, because a repl is what a worker is started from.`,
        );
      }
      return false;
    }
    const wasLive = !conn.ended;
    await this.#dropServer(key, name);
    // A LIVE server stopped by name says `stopped`, the way `Worker.stop()` makes a shell worker or a
    // sub-agent say it (`[loom] shell:<name> stopped`). One that had already ended said so then, and
    // stopping it only drops the record — a second notice would announce the same death twice.
    if (wasLive) this.#notifyEnded(key, name, { status: "stopped" });
    return true;
  }

  /** Close one server, take back what it held, and drop its record and its namespace. The body of both a
   * `stopWorker` and a mount over an ended record; says nothing to the agent, which is its callers' call. */
  async #dropServer(key: string, name: string): Promise<void> {
    const mine = this.#clients.get(key);
    const conn = mine?.get(name);
    if (!conn || !mine) return;
    // Out of the map FIRST, synchronously, so a second caller racing this one finds nothing to drop.
    mine.delete(name);
    if (mine.size === 0) this.#clients.delete(key);
    const ended = conn.ended;
    await conn.close();
    // An ENDED server already gave its credential and its apps back, at the exit (`#serverExited`).
    if (!ended) await this.#serverGone(key, name);
    this.rollout.bridge.unmount(name, key);
    this.rollout.refreshCatalogue();
  }

  /**
   * A SERVER'S PROCESS ENDED ON ITS OWN — a clean exit or a crash, never a close loom asked for.
   *
   * It is treated the way `Worker.finish` treats a shell worker or a sub-agent that ended: ONE message
   * on the owner's queue in the handoff shape (`[loom] mcp:<name> exited code=0`, `failed code=3`), its
   * slot released (`count` skips it), its credential and apps given back now rather than at the stop, and
   * its RECORD kept — `help(workers)` lists it as ended, `status()` answers, `help(workers.<name>)` still
   * names its log folder — until `stopWorker` drops it. Measured on main before this (2026-09-29): no
   * message in 6s, clean or crash; the dead server still held its slot; a call failed only then, with
   * `Not connected`.
   *
   * NOT a message to the human: it is one more notification the agent decides whether to report
   * (Xiaohu, 2026-09-29).
   */
  #serverExited(key: string, name: string, e: McpExit): void {
    const conn = this.#clients.get(key)?.get(name);
    // Not registered: the exit came during a mount that then threw, and that caller was told already.
    if (!conn?.ended) return;
    void this.#serverGone(key, name);
    this.rollout.bridge.markEnded(name, key, `${e.status} code=${e.code}`);
    this.rollout.refreshCatalogue();
    this.#notifyEnded(key, name, e, conn.logDir);
  }

  /** The one notice an ending MCP worker sends its owner — see `#serverExited`. */
  #notifyEnded(
    key: string,
    name: string,
    e: { status: TerminalStatus; code?: number },
    logDir?: string,
  ): void {
    // The OWNER, the agent the server's notifications already go to. A terminal owner reads nothing, and
    // its servers are being closed with it anyway, so there is nobody to tell.
    const to = this.rollout.workers.get(key) as AgentWorker | undefined;
    if (!to || to.terminal) return;
    to.inputQueue.push({
      from: name,
      name,
      at: Date.now(),
      kind: "handoff",
      worker: "mcp",
      status: e.status,
      ...(e.code === undefined ? {} : { code: e.code }),
      // What a shell worker's handoff carries is its output; a server's output is its stderr, which is
      // in a FILE — so the notice names where, for the crash worth reading about.
      blocks: logDir ? [{ type: "text", text: `log folder: ${logDir}\n` }] : [],
    });
  }

  /**
   * A SERVER IS GONE: its credential stops working, and every app it registered goes with it.
   *
   * Ruling 2 of `tracking:apps-register-themselves` in one method — "loomd should remove the app once the
   * app mcp is stopped" — and it is called from both endings, the explicit `stopWorker` and the cascade
   * when the owning agent finishes. Keyed by the PAIR (owner, server), which is why the credential is per
   * connection: an agent holding two app MCPs must not have one stop drop the other's tab.
   *
   * It never throws. A teardown that failed because a tab strip could not be updated would turn "the app
   * went away" into "the run did not close", and the app layer is the least important thing here.
   */
  async #serverGone(key: string, name: string): Promise<void> {
    const creds = this.#mcpCreds.get(key);
    const cred = creds?.get(name);
    if (cred && creds) {
      this.rollout.bridge.forgetMcp(cred);
      creds.delete(name);
      if (creds.size === 0) this.#mcpCreds.delete(key);
    }
    const app = this.rollout.bridge.app;
    if (!app) return;
    const who = this.rollout.workers.get(key);
    try {
      await app.serverGone({
        worker: key,
        agent: who?.name ?? key,
        root: who ? !who.parent : false,
        server: name,
      });
    } catch { /* see above: an app that will not unregister must not hold up a quit */ }
  }

  /**
   * Close every server one owner holds — the other end of A SERVER DIES WITH ITS OWNER.
   *
   * Called from `Worker.release()` through `bridge.mcp.closeAll`, which is the one place both of a
   * worker's endings pass through, and from `close()` for whatever is left at the end of the run (the
   * unowned bucket, and the root's own, since a root gets no `stop()` of its own before this).
   *
   * The map entry is dropped BEFORE the awaits, so a purge racing the run's own close cannot close the
   * same connection twice.
   */
  async #closeServers(key: string, scan?: ProcScan): Promise<void> {
    const mine = this.#clients.get(key);
    if (!mine) return;
    this.#clients.delete(key);
    // TOGETHER, for the reason `Worker.stop()` states: `McpConnection.close()` walks the server's subtree
    // with a `ps` (a real server is often a shell wrapper whose helpers would be orphaned), so a serial
    // loop cost ~26 ms per server — five of them were 129 ms of a 204 ms quit. Each pairing of close +
    // unmount stays together inside its own task, so a server is never unmounted before it is closed.
    await settleAll(
      "closing the MCP servers of " + key,
      [...mine].map(async ([name, conn]) => {
        // The record is closed as soon as the PROCESS is (`loom/shutdown.ts`), not after the unmount: the
        // line is about a killed server, and an app that is slow to unregister must not hold the entry
        // open and have it reported as "did not settle".
        const pid = conn.pid;
        const record = scan?.report?.begin({
          kind: "mcp",
          id: key + "/" + name,
          name,
          parent: key,
          pid,
        });
        const ended = conn.ended;
        const doomed = await conn.close(scan);
        record?.done({
          ending: endingFor(pid, pid === undefined ? undefined : scan?.sawPid(pid)),
          pid,
          procs: doomed.length,
        });
        if (!ended) await this.#serverGone(key, name); // an ended one gave these back at its exit
        this.rollout.bridge.unmount(name, key);
      }),
    );
    this.rollout.refreshCatalogue();
  }

  /**
   * What an attachment to this session may be at all — the session's provider's limits, fixed at
   * `Session.open`. Read by a loomd paste, which can arrive before the root exists.
   */
  get attachmentLimits(): AttachmentLimits {
    return this.rollout.attachmentLimits;
  }

  /**
   * The one image budget (`--max-inline-imgs`) — as CONFIGURED, fixed at `Session.open`. Read by a loomd
   * paste and send, which can arrive before the root exists: reading it off the root, with a default when
   * there was none, ignored the flag for the first send (round-2 D2, round 1's item-14 shape).
   */
  get imageCap(): number {
    return this.opts.maxInlineImages ?? DEFAULT_MAX_INLINE_IMAGES;
  }

  /** Where this conversation is being saved, if anywhere — so a driver offering to switch
   * can tell "somewhere else" from "the one you are already in". */
  get sessionFile(): string | undefined {
    return this.opts.sessionFile;
  }

  /**
   * The context size a driver should measure "how full is the context" against: the model's WINDOW
   * (`--max-context`). Always positive — a session with no window cannot be opened.
   *
   * This used to be the compaction TRIGGER, which made the status row's percentage a fraction of a
   * tuning knob — so `ctx 48.0k/120k 40%` said nothing about how much room was actually left, and
   * passing 100% was normal rather than alarming. Against the window it means what it reads as.
   *
   * Exposed here rather than read off the root because it is a SESSION setting — the number
   * `main.ts` was given — and a status row must not have to know that compaction is where it
   * currently lives.
   */
  get contextLimit(): number {
    return this.opts.maxContext;
  }

  /**
   * ADOPT A NEW WINDOW WHEN THE MODEL UNDER THIS SESSION CHANGES (Xiaohu, 2026-10-15).
   *
   * The window lives beside the MODEL in the config entry, so it can change under a running session.
   * loomd already hands the new `maxContext` to every worker at its next turn (`adoptModelAtNextTurn`),
   * and until this method existed the session kept the number it was OPENED with - so the status row
   * drew `ctx <used>/<old window>` while compaction ran inside the new one: two windows in one session,
   * and neither renderer said so. Read here, by the same code that hands it down, so the two cannot
   * disagree.
   *
   * WHAT THIS DOES NOT COVER: editing a model entry with no model switch at all. Nothing observes that,
   * and a session keeps what it opened with - which is why a new session is still the answer there.
   */
  adoptContextLimit(maxContext: number): void {
    this.opts.maxContext = maxContext;
  }

  /**
   * Every connected server's NAME, whoever owns it — for the status row (`main.ts`) and `loomd`'s
   * registry, neither of which knows about workers.
   *
   * Flat, and therefore ambiguous now that the registry is per agent: two agents may each hold a
   * `tally` and this says `tally` once. Kept as it is because it is the only harness-side proof in the
   * suite that an unmount CLOSED a connection rather than hiding it (`mcp_test.ts`: "the connection must
   * be CLOSED, not merely hidden").
   *
   * The owner-qualified shape it was deferred to is STILL UNBUILT, and the deferral has expired: it was
   * to be the naming step of the apps refactor, which landed on 2026-09-22 (`2affed9`) without touching
   * this. So this is a known ambiguity, not a pending one — and the way to resolve it is a second getter
   * beside this one, because both consumers here (`main.ts`'s banner, `loomd`'s greeting) want exactly
   * the flat list they read today.
   */
  get mountedServers(): string[] {
    const out = new Set<string>();
    for (const mine of this.rollout.bridge.servers.values()) {
      for (const name of mine.keys()) out.add(name);
    }
    return [...out];
  }

  /** One shot: resolves when the tree goes quiescent. */
  run(): Promise<RolloutResult> {
    return this.rollout.run();
  }

  /** Conversation: start the root and return immediately. Nobody awaits a worker. */
  start(): AgentWorker {
    this.#root = this.rollout.start();
    // **AN ARRIVAL IS AN EVENT, AND THIS IS THE MOMENT IT HAPPENS** (card t20261101-022930-f840). Every message
    // that lands on the session's own queue passes here - an app's report, a child's handoff, a shell worker's
    // line, a person's instruction - and loomd is TOLD, through the app layer, which is how a front end that
    // publishes a UI listens to a run (a terminal run has no layer, and asks nobody).
    //
    // IT IS THE ROOT'S QUEUE AND ONLY THE ROOT'S: that queue IS the session's inbox, the thing the panel
    // writes to and the thing the session row is about. A SUB-AGENT has a queue of its own, and a message
    // there (an app the child mounted, a line of its own shell) wakes THE CHILD - which is the delegation
    // working - so this feature speaks about the session and not about its children.
    //
    // `busy` IS READ HERE AND NOW, not by whoever consumes the arrival: the message is what starts the turn, so
    // 250ms later the agent is `thinking` and the answer would be about the turn rather than the arrival.
    //
    // NOTHING HERE MAY THROW: this runs inside `InputQueue.push`, and a hook that threw would lose the message
    // it was called about - a turned-off notification feature is worth less than a lost instruction.
    this.#root.inputQueue.onArrive = (m) => {
      try {
        this.rollout.bridge.app?.arrived?.({
          at: m.at,
          from: String(m.from),
          kind: m.kind,
          ...(m.kind === "output" ? { source: m.source } : {}),
          busy: this.busy,
        });
      } catch { /* see above: an arrival nobody recorded must not cost the message */ }
    };
    return this.#root;
  }

  /**
   * Is a turn in flight?
   *
   * The same question `end()` answers internally by deciding whether to wait, exposed so a driver
   * can decide BEFORE tearing its UI down — a driver that quits first has already lost the screen
   * it needed to say "still working". `status !== "idle"` is the root's own account of it, which
   * is what `main.ts` tested after the fact.
   */
  get busy(): boolean {
    const root = this.#root;
    // The ROOT's own activity, not its subtree's. `status !== "idle"` conflated two questions: "is a
    // turn in flight" (what a driver is asking) and "is anything alive below me". A live shell worker
    // or repl makes the root `parked`, never `idle`, so this returned true with nothing in flight —
    // which is why Ctrl-D said "finishing this turn" over a finished turn, and why `outcome.abandoned`
    // recorded turns that never existed. `waiting` is deliberately NOT busy: an agent parked in its own
    // `wait()` has handed off and is not computing.
    return !!root && (root.status === "running" || root.status === "thinking");
  }

  /**
   * EMPTY THIS CONVERSATION WITHOUT ENDING THE RUN: the agent stays where it is — its repls, its
   * children, its mounts with it — and the file starts again from nothing. loomd's `/clear`
   * (`Registry.clear`), which used to have to stop the agent in order to empty a conversation, so the
   * person clearing one got a dead row to start over instead of a fresh conversation to type into.
   *
   * Returns FALSE, having changed nothing, when the transcript cannot be replaced in place: no root yet,
   * or a turn (or an open tool call) that is reading it — `AgentWorker.resetConversation` refuses for
   * the reasons stated there. A caller keeps its older answer for that case rather than tearing a live
   * turn's transcript out from under it.
   *
   * The FILE is the caller's half: it archives the conversation this empties. This moves the watermark
   * that says "the file already holds these messages" onto the new, empty conversation, and both steps
   * are synchronous so that no save can land between them.
   */
  resetConversation(): boolean {
    const root = this.#root;
    if (!root || !this.#clearWatermark) return false;
    if (!root.resetConversation()) return false;
    this.#clearWatermark();
    return true;
  }

  /**
   * Stop the turn in flight and return to the prompt. The session stays alive; this is not
   * `end()`. Reports what it could stop — a model call yes, code already running in a repl
   * no — so a driver can say something true rather than something reassuring.
   */
  interrupt(): { aborted: boolean; execRunning: boolean } {
    return this.#root?.interrupt() ?? { aborted: false, execRunning: false };
  }

  /**
   * One user turn. Revives the root if it is parked. `blocks` are the images a person pasted with it
   * (loomd's composer), already built through `imageBlock`: they ride the SAME input message as the text.
   */
  send(text: string, blocks: ContentBlock[] = []): void {
    (this.#root ?? this.start()).send(text, "user", "user", blocks);
  }

  /**
   * End a conversation gracefully. "No more input" is exactly task-mode semantics, so
   * the root's next park ends its loop; if it is already idle nothing would ever wake
   * it, so stop it outright.
   */
  async end(): Promise<RolloutResult> {
    const root = this.#root;
    if (root) {
      root.endOnIdle = true;
      // Wait for a TURN, never for the subtree. `endOnIdle` only lands at a park where the root reads
      // `idle`, and `idle` requires every child to be idle or terminal — so one live shell worker (a
      // Slack tailer, a log follower: things that never exit BY DESIGN) meant `await root.done` never
      // resolved. Measured: 162s to quit with one such worker, and the only escape was Ctrl-D twice.
      //
      // A turn genuinely in flight is still awaited, because abandoning a model call mid-answer loses
      // work the user asked for. Anything else — a promoted exec, a live worker, a sub-agent — is
      // stopped by `close()`, which cascades depth-first and awaits each `dispose()`: repls closed,
      // shell descendants collected via `ps` BEFORE the shell dies and then killed, logs flushed. That
      // is the graceful release; waiting for the work to finish first is not part of it.
      //
      // **BOUNDED, because "in flight" and "wedged" are indistinguishable from here.** Waiting
      // unconditionally is what made quitting take TWELVE MINUTES: measured from one session's own
      // files, `handoff.log` last written 17:49:19 and traces at 18:01:20 — with `TURN_STALL_MS` at 600s
      // and ONE retry, which is the arithmetic that produced that number, plus a background summariser at
      // half of it.
      //
      // `await root.done` cannot resolve until the turn loop's provider call finishes, and there is no
      // TOTAL-TIME bound left that ends a wedged call: streaming deleted it (2026-09-25), so what bounds an
      // attempt is per-stream — `FIRST_EVENT_MS` (120s) to the first event and `SILENCE_MS` (30s) between
      // events after it — and a call that keeps talking is bounded by neither. A retried attempt
      // (`TURN_RETRIES` = 2) that never produces an event is therefore 3 x 120s = 6 minutes at worst, where
      // the old arithmetic was 3 x 180s = 9. The compaction summariser beside it is not half of anything
      // either: its clock is its own 180s (`COMPACTION_TTL_MS`, `agent.ts`, which says why it stopped being
      // derived from the turn deadline).
      //
      // The wedge actually observed is far cheaper: one that never reaches the wire is caught by
      // `PREWIRE_MS` in 10s, so all three attempts of it cost ~30s. Shorter than twelve minutes and still
      // nothing anyone waits through for a quit. Reproduced minimally: a prompt then EOF with a call in
      // flight exits in 89s, against 1s with nothing in flight.
      //
      // The quit grace (`quitGraceMs()`) is the whole trade, and it is deliberately generous enough to
      // be invisible: a healthy turn that is nearly done lands inside it, and one that does not was
      // not going to land
      // in a useful time anyway. Past it we ABANDON — the same choice the second Ctrl-D already
      // offers, made automatically for the exit that cannot be declined (stdin closing on a pipe, a
      // session switch), which is the path a scripted or piped loom takes without anyone to press a key.
      if (this.busy) {
        const grace = quitGraceMs();
        const landed = await Promise.race([
          root.done.then(() => true),
          new Promise<false>((r) => setTimeout(() => r(false), grace)),
        ]);
        // `stop()` aborts the call rather than leaving it running behind us, and settles the worker so
        // nothing downstream waits on a turn nobody is reading.
        if (!landed) {
          console.error(
            `[loom] the turn in flight did not finish within ${
              Math.round(grace / 1000)
            }s — abandoning it`,
          );
          await root.stop();
        }
      } else {
        // SAY WHAT IS BEING CANCELLED. A parked root is not busy, so the grace race above never runs and
        // `stop()` is immediate for everything EXCEPT a child mid-provider-call: `Worker.stop()` recurses
        // into children first, then `cancelInFlight()`, so quitting must abort a live HTTPS request and
        // wait for the SDK to acknowledge it. That is the whole of the "Ctrl-D is slow" report — three
        // sightings, each with a sub-agent thinking, each immediate without one
        // (`bugs/deferred/slow-ctrl-d-is-child-call-cancellation.md`).
        //
        // Without this line a three-second cancel and a wedged call look identical from the outside, which
        // is what the operator actually asked for each time: not a faster quit, an explicable one. Named
        // rather than counted, because "which child" is the next question and it is free to answer here.
        // `thinking` ONLY, and `kind === "agent"` ONLY. `worker.ts:164` documents `thinking` as "a NARROWER
        // running: the only thing outstanding is the model", which is exactly the state whose cancellation
        // costs the seconds. Including `running` would have named a live SHELL worker as an in-flight model
        // call — it has no model call, and its teardown was measured at 35 ms — so the message would have
        // blamed the wait on the one thing that is not causing it.
        const calling = root.children.filter(
          (c) => !c.terminal && c.kind === "agent" && c.status === "thinking",
        );
        if (calling.length) {
          console.error(
            `[loom] cancelling ${calling.length} in-flight model call${
              calling.length > 1 ? "s" : ""
            } (${
              calling.map((c) => c.name).join(", ")
            }) — waiting for the provider to acknowledge the abort`,
          );
        }
        await root.stop();
      }
    }
    return this.rollout.result();
  }

  /**
   * WHAT A SHUTDOWN IS ABOUT TO KILL, counted before it starts.
   *
   * The opening line of a quit needs this before the cascade has recorded anything, and it is the one
   * number the report cannot derive from what happened. RELEASED workers are skipped: their processes are
   * already gone, they will record nothing, and counting them would promise lines that cannot appear —
   * which is the one way this output could mislead someone counting leftovers.
   *
   * The SUMMARY at the end counts the lines instead, so the two can legitimately differ when something
   * ends between the count and the kill. That is a fact about the run, not an error.
   */
  inventory(): Inventory {
    const inv = { ...emptyInventory(), runs: 1 };
    for (const w of this.rollout.workers.values()) {
      if (w.released) continue;
      if (w.kind === "agent") {
        inv.agents++;
        inv.repls += w.replCount;
      } else {
        inv.shells++;
      }
    }
    for (const mine of this.#clients.values()) {
      for (const c of mine.values()) if (!c.ended) inv.mcp++; // an ended one has nothing left to kill
    }
    return inv;
  }

  /**
   * Finish the run's files, then tear down MCP servers and the worker tree.
   *
   * Every agent's TRANSCRIPT is already on disk: each agent appends its own `trace/trace.jsonl` after
   * every turn (`AgentWorker.persistTrace`, `tracking:session-review-2026-09` item 3), with or without a
   * close. What close adds is what a turn cannot know — the run's `meta.json`, each agent's `meta.json`
   * and `prompt/` — plus whatever the last turn left unsaved. ALWAYS (round-2 D1, option (b)): a `result`
   * passed in is used — `main.ts` passes `run()`'s, which knows whether the TTL fired — and without one the
   * rollout's own `result()` is, so no caller can forget and write nothing. That was the mode: loomd shipped
   * passing none, and 0 of 6 web runs had a `meta.json`.
   *
   * Runs ONCE however many times it is called — see `#closing`. The first call does the work and
   * every later one awaits the same promise, because two concurrent closes corrupted the trace they
   * were both trying to save.
   */
  close(result?: RolloutResult, record?: ShutdownRecorder): Promise<void> {
    return this.#closing ??= this.#close(result, record);
  }

  async #close(result?: RolloutResult, record?: ShutdownRecorder): Promise<void> {
    // THE LAST SAVE, ahead of the traces and whatever the latch says. A latched saver skipped turns that
    // are in the transcript and nowhere else, and this is the final moment the file can have them. It goes
    // INSIDE the try below, for the reason written there: a record that fails must not skip the teardown
    // that stops the processes.
    //
    // The traces are a RECORD, the teardown is what stops processes: a trace write that throws (disk full, a
    // read-only run dir) must not skip closing the servers and the tree, or every process of the run
    // outlives the quit. Its error is thrown AFTER the teardown, so it is still reported.
    let traceError: unknown;
    try {
      this.#saveNow?.();
      const r = result ?? this.rollout.result();
      await writeTraces(this.opts.runDir, {
        finalText: r.finalText,
        steps: r.steps,
        agents: this.rollout.agentTraces(),
      }, {
        provider: this.opts.provider,
        workdir: this.opts.workdir,
        timed_out: r.timedOut,
        // The run's ENDING as a category (`RolloutResult.outcome`): what an eval counts, so a content
        // refusal reads as `refused` and not as a wrong answer or a generic fault.
        outcome: r.outcome,
        ...(r.refusal ? { refusal: r.refusal } : {}),
        workers: [...this.rollout.workers.values()].map((w) => w.describe()),
        // One cost number for the whole run, including workers that were purged — the per-worker
        // list cannot provide it, because purging removes the record along with what it spent.
        totals: this.rollout.totals(),
        ...(this.opts.seed ? { task: this.taskRecord() } : {}),
      });
    } catch (e) {
      traceError = e;
    }
    // Whatever is LEFT. A worker's own servers went with it (`Worker.release`), so this is the unowned
    // bucket plus the root's, which has no `stop()` before this point.
    //
    // ONE `ps` SNAPSHOT FOR THE WHOLE QUIT, created here because this is the top of it: every
    // `descendants()` walk below — each MCP server, each repl, each shell worker — reads it instead of
    // taking its own at ~25 ms a piece (`tracking:serial-shutdown-teardown`). Lazy, so a quit with
    // nothing holding a process still costs no `ps` at all.
    //
    // The SHUTDOWN RECORD rides on it (`loom/shutdown.ts`): the scan is already handed to every kill site
    // in the cascade, so nothing below gains a parameter and no call order changes. Absent — the terminal's
    // own quit, and every test — nothing is recorded.
    const scan = new ProcScan(record);
    await settleAll(
      "closing the MCP servers left at the end of the run",
      [...this.#clients.keys()].map((key) => this.#closeServers(key, scan)),
    );
    await this.rollout.close(scan);
    this.#pruneIfNothingWasSaid();
    await this.#pruneOldRuns();
    if (traceError !== undefined) throw traceError;
  }

  /**
   * THE START-TIME SWEEP of this conversation's older runs' SCRATCH, as a line for this run's log - or
   * undefined when it had nothing to say (`prune_runs.ts` sweepRunScratch has the rule and the budget).
   * Never throws: a sweep that fails is a line, never a reason to refuse a session.
   *
   * Public rather than private only because `Session.open` is static and builds one: the object it
   * becomes does not exist yet when the sweep is worth doing (before its own run folder does).
   */
  static async sweepOldScratchLine(file: string): Promise<string | undefined> {
    try {
      return pruneLine(await sweepRunScratch(file));
    } catch (e) {
      return "[loom] the start-time sweep of older runs' scratch failed: " + (e as Error).message;
    }
  }

  /**
   * THE STOP-TIME PRUNE of this conversation's older runs (`prune_runs.ts` has the rule). A session that
   * STOPS is when it runs - a loom quit, and loomd closing each session at shutdown - bounded by
   * STOP_PRUNE_BUDGET_MS and never fatal: every decision is read off the disk, so whatever this skips or is
   * cut short on, the next clean stop catches up.
   */
  async #pruneOldRuns(): Promise<void> {
    const file = this.opts.sessionFile;
    if (!file) return;
    try {
      const r = await pruneRuns(file);
      const line = pruneLine(r);
      if (line) appendLine(join(rootAgentDir(this.opts.runDir), AGENT_LOG), line);
      // A SCRATCH DIR THAT COULD NOT BE REMOVED IS NOT JUST A LINE IN A LOG. A stop is the last moment
      // this process can say where it is, and `tmpdir.ts` sets the standard for a leftover: the PATH, on
      // the way out, so a person can `rm -rf` it rather than go looking for it. Whatever else a budget
      // cut short is caught by the next start (`sweepRunScratch`).
      if (line && r.scratchLeft.length) console.error(line);
    } catch (e) {
      console.error("[loom] pruning old runs at stop failed: " + (e as Error).message);
    }
  }

  /**
   * Remove this run's folder when the conversation is empty.
   *
   * Opening loom and quitting without typing still created `<sessions>/<id>/run-.../logs/`,
   * because a worker's log directory is made when the worker is, before anyone has said
   * anything. The result was a litter of session folders that hold no conversation — invisible
   * to `/resume`, which filters them, but confusing on disk and growing once per launch.
   *
   * Deliberately timid: the run folder is ours and goes recursively, then the session folder is
   * removed **non-recursively**, so anything unexpected in there stops the delete instead of
   * being swept up.
   */
  #pruneIfNothingWasSaid(): void {
    const file = this.opts.sessionFile;
    if (!file) return;
    // "Nothing was said" is a fact about the TRANSCRIPT, not about whether a file exists. Keying
    // off the file was wrong: a run killed during its first turn has no conversation file yet but
    // does have real work, and pruning then deleted the traces the signal handler had just
    // written to save it — the flush undoing itself.
    const said = (this.rollout.root?.transcript.length ?? 0) > 1; // >1: more than the system prompt
    if (said) return;
    try {
      Deno.statSync(file);
      return; // a conversation exists on disk; keep it whatever the transcript says
    } catch { /* nothing on disk and nothing in memory */ }
    try {
      Deno.removeSync(this.opts.runDir, { recursive: true });
      Deno.removeSync(join(file, ".."));
    } catch { /* someone else's file in there, or already gone — leave it */ }
  }
}
