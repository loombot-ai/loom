// Training-ready trace dump: every agent writes its own conversation INSIDE ITS OWN FOLDER
// (<agent>/trace/trace.jsonl), plus the run summary at the run root. See loom/layout.ts for the whole
// tree and why it is shaped that way.
//
// A trace is just the agent's transcript — provider-format ChatMessages, one per line — so an RL
// pipeline can read it without knowing anything about loom. Two things are NOT in it:
//
//   * The SYSTEM MESSAGE, which now lives once per run in prompt/system-<sha8>.md. It was message 0 of
//     every trace file: 13,703 characters in a session with thirteen agents is ~180,000 characters of
//     the same prompt, thirteen times. The wire form is {"role":"system","content":<that file>} and
//     needs no storage of its own.
//   * The messages compaction REMOVED, which are archived by the agent itself, in order, to
//     <agent>/trace/history-<n>.jsonl. trace.jsonl is the CURRENT transcript — what the agent would
//     send on its next turn — so history-1 + history-2 + ... + trace is the whole history.
//
// trace.jsonl is written BY THE AGENT, EVERY TURN (`TraceFile`), not by `writeTraces` at close: a
// SIGKILL, an OOM or a dead laptop skips close entirely, and a 13-hour 768-turn transcript that existed
// only in memory went with it (tracking:session-review-2026-09 item 3). Close only finishes what a turn
// cannot know — meta.json and prompt/ — and flushes whatever the last turn left unsaved.
import { join, relative } from "@std/path";
import { appendWhole } from "./append.ts";
import { AGENT_META, promptDirOf, sha8, TRACE_FILE, traceDirOf, USAGE_FILE } from "./layout.ts";

export interface AgentTrace {
  id: string;
  name: string;
  /** This agent's FOLDER — where its trace, its logs and its children already are. Supplied by the
   * rollout, which is the only thing that knows the tree: a trace that derived its own path would be
   * the second place the layout is spelled, and paths are strings. */
  dir: string;
  transcript: unknown[];
  /** The tool schemas this agent sends. Half of the cached prefix, and nothing on disk recorded them
   * before — the commonest question asked of a saved prompt this week was a cache question. */
  tools?: unknown[];
  /** The provider spec this agent's requests went to, and the context budget it compacted inside — a
   * sub-agent may run on another model than its parent (`startWorker.agent(..., { provider })`). */
  provider?: string;
  maxContext?: number;
  /** Bring this agent's own per-turn trace file up to date (`TraceFile.save`) and say whether it now
   * holds the transcript. Absent — a trace built by hand — or false, and `writeTraces` writes the file
   * whole, as it always did. */
  persist?: () => boolean;
}

interface TraceDump {
  finalText: string;
  steps: number;
  agents: AgentTrace[];
}

/** The system prompt as the file holds it: markdown, not JSONL, so `cat` shows you what the agent was
 * told. A non-string content (no producer today) is serialised rather than dropped. */
function promptText(content: unknown): string {
  return typeof content === "string" ? content : JSON.stringify(content, null, 2);
}

/**
 * Write <run>/prompt/<kind>-<sha8>.<ext> unless that exact content is already there, and return the hash.
 *
 * Content-addressed, so "shared by every agent" is a FACT ON DISK: one prompt in the run means one file
 * however many agents ran, and the day a sub-agent's prompt legitimately differs (a child in a git
 * worktree names its parent's loom library by absolute path, so its listing does) there are two files and the per-agent meta.json says which is
 * whose. Nothing has to be assumed and nothing fails silently.
 */
async function sharedPrompt(
  run: string,
  kind: "system" | "tools",
  ext: "md" | "json",
  body: string,
): Promise<string> {
  const hash = await sha8(body);
  const path = join(promptDirOf(run), kind + "-" + hash + "." + ext);
  try {
    Deno.statSync(path);
    return hash; // already written, by an earlier agent or an earlier close
  } catch { /* first agent to use this prompt */ }
  await atomicWrite(path, body);
  return hash;
}

export async function writeTraces(
  run: string,
  dump: TraceDump,
  meta: Record<string, unknown> = {},
): Promise<void> {
  await Deno.mkdir(run, { recursive: true });
  const files: string[] = [];
  for (const agent of dump.agents) {
    const msgs = agent.transcript as { role?: string; content?: unknown }[];
    // The system message is message 0 or it is not there at all (a resumed fork is still given one).
    // Removed from the trace rather than copied into prompt/ AND kept here: two copies of a 14 KB
    // string is what this change exists to stop, and the file would be the stale one.
    const system = msgs[0]?.role === "system" ? msgs[0] : undefined;
    const body = system ? agent.transcript.slice(1) : agent.transcript;
    const file = join(traceDirOf(agent.dir), TRACE_FILE);
    files.push(relative(run, file));
    // Already on disk, turn by turn: the agent's own `TraceFile` appended it, and this call appends
    // only what the last turn left (usually nothing). Rewriting it here is the bulk dump the per-turn
    // file replaced — only for a trace that has no file of its own, or one whose writes failed.
    if (!agent.persist?.()) await atomicWrite(file, lines(body));
    // Per-agent meta: which prompt this agent was sent, and the worker id that ran it. The ids stay —
    // the status tree and the cost accounting are keyed by them — they just stop being something a
    // human has to parse out of a path (design, decision 4).
    await atomicWrite(
      join(agent.dir, AGENT_META),
      JSON.stringify(
        {
          worker: agent.id,
          name: agent.name,
          prompt: system
            ? await sharedPrompt(run, "system", "md", promptText(system.content))
            : null,
          tools: agent.tools
            ? await sharedPrompt(run, "tools", "json", JSON.stringify(agent.tools, null, 2))
            : null,
          ...(agent.provider ? { provider: agent.provider } : {}),
          ...(agent.maxContext ? { maxContext: agent.maxContext } : {}),
        },
        null,
        2,
      ),
    );
  }
  await atomicWrite(
    join(run, "meta.json"),
    JSON.stringify(
      { ...meta, num_steps: dump.steps, final_text: dump.finalText, traces: files },
      null,
      2,
    ),
  );
}

/** One JSON line per message, EACH newline-terminated — so a file built by appends is byte-identical to one
 * written whole, and an empty transcript is an empty file rather than a lone blank line. */
function lines(msgs: readonly unknown[]): string {
  return msgs.map((m) => JSON.stringify(m) + "\n").join("");
}

/**
 * ONE AGENT'S trace.jsonl, kept durable after every turn — the conversation file's model (`sessions.ts`
 * `appendSession`) applied to every agent: the root, each sub-agent and each compaction fork alike, because
 * each is an `AgentWorker` and the worker is what saves (`AgentWorker.persistTrace`).
 *
 * APPEND-ONLY and O(new): a save writes the messages pushed since the last one and nothing else, so a turn
 * costs the size of that turn, never the size of the conversation. SYNCHRONOUS, like the conversation's
 * save, so the file is turn-aligned at every turn and handoff: a kill costs at most the turn in flight. And
 * it NEVER THROWS — a trace is a record, and a turn must not fail over a full disk. A failed write is
 * counted, reported through `onError` (once per run of failures, not once per turn), and makes the next
 * save a whole rewrite, so one torn append cannot leave a gap that later appends would build on.
 *
 * The ONE rewrite is the one the conversation file has, for the same reason (`writeSession`): compaction
 * REPLACES the head of the transcript and a quarantine changes an earlier message in place, and an append
 * can express neither. trace.jsonl is the CURRENT transcript (this file's header), so after either the file
 * is replaced — temp file plus rename, so a reader sees the old file or the new one, never half of one. That
 * is once per compaction, which already costs the whole transcript (its fork is sent all of it), and the
 * head it drops is already in history-<n>.jsonl. The FIRST save of a run is a whole write too: this run's
 * file starts empty, and a resumed root's restored history is new to it.
 */
export class TraceFile {
  readonly path: string;
  readonly #agentDir: string;
  readonly #onError?: (e: unknown) => void;
  /** How much of the transcript the file holds (an index, exclusive). -1: nothing trustworthy — write whole. */
  #saved = -1;
  #compactions = 0;
  #quarantines = 0;
  #failures = 0;
  #healthy = true;

  constructor(agentDir: string, onError?: (e: unknown) => void) {
    this.#agentDir = agentDir;
    this.#onError = onError;
    this.path = join(agentDir, "trace", TRACE_FILE);
  }

  /** Writes that failed. Each one is also why the next save is a whole rewrite. */
  get failures(): number {
    return this.#failures;
  }

  /**
   * Bring the file up to `transcript`. True when it now holds it. `compactions` and `quarantines` are the
   * worker's monotone counters (`AgentWorker.compactions`): a change in either is the only thing that says
   * an EARLIER message changed, since the transcript can come out of a compaction longer than it went in.
   */
  save(transcript: readonly unknown[], compactions = 0, quarantines = 0): boolean {
    let tmp: string | undefined;
    try {
      const whole = this.#saved < 0 || compactions !== this.#compactions ||
        quarantines !== this.#quarantines || transcript.length < this.#saved;
      if (whole) {
        // The system message is message 0 or not there at all; it lives in prompt/ (see the header).
        const first = transcript[0] as { role?: string } | undefined;
        const body = transcript.slice(first?.role === "system" ? 1 : 0);
        tmp = join(traceDirOf(this.#agentDir), "." + crypto.randomUUID().slice(0, 8) + ".tmp");
        Deno.writeTextFileSync(tmp, lines(body));
        Deno.renameSync(tmp, this.path);
        tmp = undefined;
      } else if (transcript.length > this.#saved) {
        // Rolled back when it fails (`appendWhole`), so what a reader finds is never half a line.
        appendWhole(this.path, lines(transcript.slice(this.#saved)));
      }
      this.#saved = transcript.length;
      this.#compactions = compactions;
      this.#quarantines = quarantines;
      this.#healthy = true;
      return true;
    } catch (e) {
      if (tmp) {
        try {
          Deno.removeSync(tmp);
        } catch { /* never written; the write's error is the one that matters */ }
      }
      this.#failures++;
      // A failed append is rolled back (`appendWhole`), so the file is whole — but a file whose last
      // write is not KNOWN to have landed is not appended to, since a rollback can fail as well. The
      // next save rewrites it from scratch.
      this.#saved = -1;
      if (this.#healthy) {
        this.#healthy = false;
        try {
          this.#onError?.(e);
        } catch { /* a reporter that throws must not reach the turn either */ }
      }
      return false;
    }
  }
}

/**
 * ONE MODEL CALL'S TOKENS, as a line of `<agent>/trace/usage.jsonl` (issue #4).
 *
 * An evaluation harness needs loom's tokens and cost per call, and until this existed it could only get
 * them by putting a relay between loom and the provider. `input` is what was billed at full price, so the
 * context a call read is `input + cacheRead + cacheWrite` — the same sum `AgentWorker` compacts against.
 *
 * **ONE LINE PER ATTEMPT, AND AN ATTEMPT THAT FAILED IS ONE OF THEM** (issue #6, follow-up to #4). The file
 * used to carry answered calls only, so a harness could not reconcile what was spent against what was
 * ATTEMPTED: a 400, a 502 or a fired deadline left nothing at all, and a run that spent six calls and got
 * three answers read as a run of three. So a failed attempt writes a line too, and `status` says which
 * kind it is. The shape is ADDITIVE: every field an earlier line carried is still there, under the same
 * name, so a reader written against the old file keeps working — `status` is simply absent there, and
 * absent reads as `ok` (the only thing the old file ever held).
 */
export interface UsageLine {
  /** When the call ANSWERED, or when the attempt FAILED, ms since the epoch. */
  at: number;
  /** The agent that made it — `root`, or a sub-agent's name. */
  agent: string;
  /** The provider spec the call went to (`providerSpec`): a sub-agent may run on another model. */
  model?: string;
  /**
   * `ok` for an answered call, `error` for an attempt that threw. ABSENT on a line written before this
   * field existed, which is every line of an older run — so a reader must treat absent as `ok`.
   */
  status?: "ok" | "error";
  /** The HTTP status the provider answered with, when the failure carried one (a 400, a 502). */
  httpStatus?: number;
  /** The error's CLASS (`ProviderRejection`, `TurnDeadlineError`, `AbortError`), for a failure with no status. */
  error?: string;
  /** The error's own first line, cut short: enough to group by, never a stack trace. */
  reason?: string;
  /**
   * 1-based, within THIS turn: attempt 1 is the call the loop made, attempt 2 the call the loop made after
   * the first failed, and so on. ALWAYS written — absent means a line from before this field existed, and
   * reading that as 1 is the only thing it could mean.
   */
  attempt?: number;
  /**
   * The `attempt` this one retries, when it retries one. Present exactly when `attempt > 1`: a line that
   * says it is a retry names the attempt it followed, so a harness counts retries without inferring them
   * from order.
   */
  retryOf?: number;
  /**
   * `false` when the call went out NON-STREAMED (`Converse`, not `ConverseStream`): a spec's `#stream=off`,
   * or bedrock's fallback after the stream action was refused. ABSENT means streamed, which is every other
   * call and every line written before this field existed.
   */
  streamed?: false;
  // THE TOKEN FIELDS ARE ABSENT ON A FAILED ATTEMPT, not zero: a refused request reported no usage, and
  // `input: 0` would be a claim that it read nothing rather than that nobody said.
  input?: number;
  cacheRead?: number;
  cacheWrite?: number;
  /** The part of `cacheWrite` written under a 1-hour TTL, when the provider reported one. */
  cacheWrite1h?: number;
  output?: number;
}

/**
 * `<agent>/trace/usage.jsonl`: ONE LINE PER MODEL CALL ATTEMPT, appended as the attempt ends — answered
 * or failed (`UsageLine.status`).
 *
 * **APPENDED, never written at close, and that is the whole point.** A harness that cancels a step on
 * timeout kills the process, and a run summary written at close is exactly what a kill never reaches —
 * so the usage of the cancelled step would be the one thing missing from the file meant to explain it.
 * `appendWhole` is the same append the transcript uses: a failed write is rolled back, so a reader never
 * finds half a line.
 *
 * A write that fails is REPORTED and swallowed: a token count is not worth failing a turn that answered.
 */
export class UsageLog {
  readonly path: string;
  readonly #onError?: (e: unknown) => void;

  constructor(agentDir: string, onError?: (e: unknown) => void) {
    this.#onError = onError;
    this.path = join(traceDirOf(agentDir), USAGE_FILE);
  }

  /** Append one call. True when it landed. */
  add(line: UsageLine): boolean {
    try {
      appendWhole(this.path, JSON.stringify(line) + "\n");
      return true;
    } catch (e) {
      try {
        this.#onError?.(e);
      } catch { /* a reporter that throws must not reach the turn either */ }
      return false;
    }
  }
}

/**
 * Write via a temp file and `rename`, because a trace is read while the process is dying.
 *
 * `Deno.writeTextFile` opens with O_TRUNC: the file is zero bytes from the open until the write
 * lands, so any reader in that window sees an EMPTY file, and a reader that got only part of the
 * write sees a torn last line. Both parse as garbage — `JSON.parse("")` is "Unexpected end of JSON
 * input" — which reads as "the transcript was lost" when it was not.
 *
 * That window is reachable, and MEASURED, not theoretical. `main.ts` closes the session from two
 * places: `flushOnSignal`'s handler and the `finally` of the run loop. On SIGTERM both run, so
 * `writeTraces` is called twice over the same paths, and the handler's `Deno.exit(130)` can land
 * between the second call's truncate and its write. Instrumented output from a losing run:
 *
 *     close-enter | writeTraces lens=3 | after-writeTraces | close-enter | writeTraces lens=4 → exit
 *
 * and the root's trace (`main.jsonl` then, `root/trace/trace.jsonl` now) was 0 bytes on disk while
 * `meta.json` was complete at 1116 bytes — the first
 * close had finished that one, and only the re-truncated file was lost. Reproduced 2 runs in 12
 * under load; it is what failed "session: a run killed mid-turn keeps its transcript" with
 * "expected the task to survive, got 0 messages".
 *
 * A rename is atomic within a directory, so a concurrent writer cannot be observed half-done: every
 * reader sees either the previous complete file or the new complete one. The temp name carries a
 * random suffix so two writers racing cannot share one scratch path. This fixes the class rather
 * than the case — serialising the two closes would leave any other reader of a trace exposed to the
 * same truncate window.
 */
async function atomicWrite(path: string, body: string): Promise<void> {
  const tmp = `${path}.${crypto.randomUUID().slice(0, 8)}.tmp`;
  try {
    await Deno.writeTextFile(tmp, body);
    await Deno.rename(tmp, path);
  } catch (e) {
    await Deno.remove(tmp).catch(() => {}); // may never have been written; the write's error is the one
    throw e;
  }
}
