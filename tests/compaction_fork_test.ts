// Compaction as a FORK of the agent: what the fork is sent, who owns it, and what comes back.
//
// These three properties are the ones that break SILENTLY. A tool list or a system prompt that drifts
// from the parent costs a whole cached prefix and reports nothing; a compactor charged to the agent
// budget starves compaction exactly when it is needed; and a summary taken from the handoff would
// arrive head+tail-truncated at `maxInlineBytes` with a marker where the middle used to be.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { walk } from "../loom/cli/commands.ts";
import { systemStatus } from "../loom/cli/status.ts";
import { fakeSession, sendAndSettle, testProvider } from "./rollout_fixtures.ts";
import { join } from "@std/path";
import { Rollout } from "../loom/worker/rollout.ts";
import { ScriptedProvider } from "../loom/providers/scripted.ts";
import type { AssistantTurn, ChatMessage, GenerateOptions } from "../loom/providers/types.ts";
import { ttlFloor } from "./rollout_fixtures.ts";
import { FRONT_END_LINE, type FrontEnd } from "../loom/worker/system_prompt.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/** One recorded call, in order: everything a prefix cache is computed from, plus which kind it was. */
interface Seen {
  messages: ChatMessage[];
  tools: unknown[];
  compaction: boolean;
}

/**
 * A rollout driven over the HARD mark, with the compaction call answered by `summary`.
 *
 * The shape is the one in `hang_backstop_test.ts`: twenty big turns, because MIN_GROWTH is 12 messages
 * past the last compaction and a shorter script never compacts at all. The steps carry LONG results on
 * purpose, so `replaced * 0.5` leaves room for a summary well past `maxInlineBytes`.
 */
async function forkRun(
  summary: string,
  onCompactionCall?: (r: Rollout) => void,
  extra: { maxProcesses?: number; frontEnd?: FrontEnd } = {},
) {
  // Several compactions fire over a script this long, and only the FIRST is being measured: the rest
  // summarise a transcript that already contains a summary, so their caps are a different question.
  let compacted = 0;
  const workdir = await scratchDir("loom-fork-");
  const big = { input: 200_000, output: 10 };
  const small = { input: 10, output: 1 };
  const script: unknown[] = [{ final: "first answer", usage: small }];
  // SMALL usage until the very end, unlike the hang-backstop fixture. There the first compaction fires
  // at the hard mark with two messages in hand, which is right for that test and useless here: the cap
  // is half of what is being replaced, so a two-message slice cannot hold a summary bigger than
  // `maxInlineBytes`. Crossing the mark only on the last turn buys a slice worth summarising.
  for (let i = 0; i < 20; i++) {
    script.push({
      tool: "repl_run",
      args: { code: `return "line ${i} " + "A".repeat(4000)` },
      usage: small,
    });
  }
  script.push({ final: "second answer", usage: big });
  const inner = new ScriptedProvider(script as never);
  const seen: Seen[] = [];
  const provider = {
    generate(messages: ChatMessage[], tools: unknown[], opts: GenerateOptions = {}) {
      // DEEP COPIED at call time: `applyCompaction` rewrites the transcript array in place, so a
      // reference here would be a view of the compacted conversation by the time it is asserted on.
      const compaction = opts.purpose === "compaction";
      // Sampled INSIDE the compaction call, which is the only moment `compacting` is true — the promise is
      // cleared in a `finally`, so anything asserted after the run sees false.
      // `rollout` is declared below but ASSIGNED before this ever runs — a compaction cannot happen until
      // the rollout is driving. Passing it is what lets a caller read the live tree mid-compaction.
      if (compaction) onCompactionCall?.(rollout);
      seen.push({
        messages: structuredClone(messages),
        tools: structuredClone(tools),
        compaction,
      });
      if (compaction) {
        // USAGE on the compaction reply too, and it matters: the fork arrives with a history that is
        // above the soft mark by construction, so its own `#maybeCompact` would fire — unless its
        // `purpose: "compaction"` stopped it. Without a usage number here the fork measures 0 tokens and
        // the recursion guard is never exercised at all.
        //
        // This said `maxContext: 0` until audit item 9: the guard was spelled as a window of zero, which
        // worked only while zero meant never-compact. The fork now inherits the rollout's window like
        // every other worker and is exempt for being a compactor.
        return Promise.resolve({
          text: compacted++ ? "a later summary" : summary,
          toolCalls: [],
          usage: big,
        } as AssistantTurn);
      }
      return inner.generate(messages, tools as never, opts);
    },
  };
  const logDir = join(workdir, "logs");
  const rollout = new Rollout({
    ...extra,
    task: "",
    workdir,
    logDir,
    provider: testProvider(provider),
    rolloutTtlSec: ttlFloor(30),
    compactionTtlMs: 10_000,
    maxContext: 210_000,
    mode: "interactive",
  });
  const root = rollout.start();
  for (const msg of ["remember this first request", "now do twenty things"]) {
    await sendAndSettle(root, msg);
  }
  // MORE MESSAGES, until a compaction has actually been APPLIED, and this is the part of the loop
  // worth knowing about. `#maybeCompact` runs after a turn and after a parked `read()` returns, so a
  // compaction fires on the input that wakes the agent — and the summary it produces lands in
  // `#compaction` as `ready`, which the NEXT `#maybeCompact` splices in. So a summary always costs one further
  // message to appear, and polling on `status` cannot see any of it: the root is still `parked` at the
  // instant `send` returns. `compactions` counts SWAPS, which is the event this test is about.
  //
  // Stopping at the first swap also keeps the assertion honest: a second compaction would re-cut a
  // transcript whose message 1 IS the summary, and replace it.
  //
  // WAITING ON THE AGENT, NOT THE CLOCK. This loop used to sleep 25ms up to 200 times after each
  // send — 5s of dead waiting per test, because the swap it polls for cannot arrive until the NEXT
  // message is sent, so the first pass always ran the ceiling out in full.
  for (let i = 0; i < 6 && root.compactions === 0; i++) {
    await sendAndSettle(root, "keep going " + i);
  }
  return { rollout, root, workdir, logDir, seen };
}

Deno.test("the fork is sent the EXACT PARENT PREFIX, so the provider cache matches from token zero", async () => {
  // The parent's transcript AS IT STOOD when the compaction call went out. Sampled rather than read
  // afterwards: `applyCompaction` rewrites that array in place, so by the end of the run it is the
  // compacted conversation and a comparison against it would be a diff of the prefix against its future.
  let parentAt: ChatMessage[] | undefined;
  const { rollout, logDir, seen } = await forkRun("a short summary", (r) => {
    parentAt ??= structuredClone(r.root!.transcript);
  });
  try {
    const at = seen.findIndex((s) => s.compaction);
    assert(at > 0, "no compaction fired, so this test proves nothing");
    const c = seen[at];
    // The ordinary turn IMMEDIATELY BEFORE it — the prefix that was just warmed. A later turn is the
    // wrong comparison: by then the transcript has been rewritten around the summary.
    const last = seen[at - 1];
    // THE TOOL SET MUST MATCH. Tool definitions participate in the cached prefix, so a compactor given
    // a different list misses the cache entirely and misses it silently, just costing more. This is
    // what promotes "special tools: NONE" from a simplicity preference to a performance requirement —
    // and it is exactly what a later reader would "optimise" by trimming the tools of the compactor.
    assertEquals(JSON.stringify(c.tools), JSON.stringify(last.tools));
    assert(
      c.tools.length > 0,
      "an agent always sends its schemas; a tool-less call is not this one",
    );
    // The system prompt is the cache anchor and it is IDENTICAL for every worker — a compactor-only
    // system prompt would be the version that breaks caching.
    assertEquals(c.messages[0].role, "system");
    assertEquals(c.messages[0].content, last.messages[0].content);
    // THE PARENT'S WHOLE HISTORY, sampled from the parent itself at the moment of the call. The turns
    // are not a serialisation of anything: they ARE the parent's turns, verbatim and in order, and the
    // TAIL beyond the cut is in there too — which is the change.
    //
    // It was the 60% SLICE, and that is the cache defect this asserts the fix for: the prefix boundary
    // the fork asked the provider for was one the parent had last written when the parent was that
    // short — 54 to 347 minutes earlier across this machine's 13 archives, against a five-minute TTL, so
    // the request missed by construction and could only read the system+tools point every call rewrites.
    // The full history is a prefix the parent wrote SECONDS ago.
    const history = c.messages.slice(1, -1);
    assert(history.length > 10, `the fork got ${history.length} messages of history`);
    const parent = parentAt as ChatMessage[];
    assert(parent, "the parent was never sampled, so this test compares nothing");
    assertEquals(history, parent.slice(1), "the fork was not sent the parent's whole history");
    // ...and the parent's last REQUEST is a prefix of it, which is the cache-relevant statement. The two
    // are not the same length and cannot be: the parent appends its own reply (and, on the tool-result
    // hook, the results) between that request and the compaction, so the fork is 1-2 messages AHEAD of
    // the payload whose cache entry it wants to read. That is harmless and is the arithmetic worth
    // knowing: the extra messages are all APPENDED, so every one of the parent's cache points still sits
    // inside a byte-identical prefix — and the parent's TAIL point, the end of its last request, is the
    // fork's "where the previous request ended" point too (`cachePositions`), so the read lands on it.
    const asked = last.messages.slice(1);
    assertEquals(history.slice(0, asked.length), asked, "the parent's own request is not a prefix");
    const ahead = history.length - asked.length;
    assert(
      ahead >= 1 && ahead <= 2,
      `the fork is ${ahead} messages ahead of the parent's last request; 1 (its reply) or 2 (a reply ` +
        `with tool results) is the whole of what may be appended between the call and the compaction`,
    );
    // The delta on the wire is that plus exactly ONE instruction, and nothing else.
    assertEquals(c.messages.length, last.messages.length + ahead + 1);
    // ...and the instruction is the LAST message, never the system block.
    const instruction = JSON.stringify(c.messages.at(-1));
    assertStringIncludes(instruction, "[loom] COMPACTION REQUEST");
    assertStringIncludes(instruction, "IS the compacted message");
    // ONE fork, not a fork of the fork: the compactor is spawned with `purpose: "compaction"`, which
    // `#maybeCompact` refuses to compact, and its own history is above the SOFT mark by construction —
    // so without that guard it would compact itself, at the window it inherits like any other worker.
    const forks = [...rollout.workers.values()].filter((w) => w.name.startsWith("compact-"));
    assertEquals(forks.length, seen.filter((s) => s.compaction).length);
    assertEquals(forks[0].parent, undefined, "harness-owned: the compactor is nobody child");
    // AND THE FORK DID NOT COMPACT ITSELF. Its history is the slice, so it arrives above the soft mark
    // by construction — with compaction left on it would summarise a conversation it had just replaced
    // with a truncation pointer, and the only visible trace of that is an archive file of its own. So
    // every archive on disk must belong to the agent, and the `purpose` guard is what keeps that true.
    // IN THE AGENT'S OWN `trace/`, beside the conversation the slice was cut from. The folder is what
    // says whose history it is now — the id used to be in the filename — so a fork that compacted
    // itself would leave an archive under `compact/1/trace/`, which is what this walks for.
    const archives = [...Deno.readDirSync(join(logDir, "root", "trace"))].map((f) => f.name)
      .filter((n) => n.startsWith("compacted-"));
    assert(archives.length > 0, "no archive was written at all");
    for (const a of archives) assertStringIncludes(a, "compacted-");
    for (const w of [...rollout.workers.values()].filter((w) => w.name.startsWith("compact-"))) {
      // The fork's `trace/` holds its OWN trace.jsonl — every agent saves its transcript per turn — so
      // what must be absent is a `compacted-*` of the fork's: a fork that never compacted never wrote one —
      // and it is still a real assertion: a fork that DID compact would have created that folder to
      // put its own `compacted-1.jsonl` in, which is exactly what this looks for.
      const forkTrace = join(w.logDir, "trace");
      const own = (() => {
        try {
          return [...Deno.readDirSync(forkTrace)].map((f) => f.name);
        } catch {
          return [];
        }
      })().filter((n) => n.startsWith("compacted-"));
      assertEquals(own, [], "a fork must not compact itself: " + forkTrace);
    }
  } finally {
    await rollout.close();
  }
});

Deno.test("the ROOT's fork is told the root's FRONT END too, so its system prompt still matches", async () => {
  // The root alone is told its front end (tests/front_end_test.ts). Its compactor is built from
  // Rollout.#common, which does NOT carry it — so unless the root's compactor is handed it explicitly, the
  // fork's system prompt is the root's minus one line and the cache misses from token zero, silently.
  // MUTANT: drop the frontEnd argument from the root's #compactorFor call. The equality fails.
  const { rollout, logDir, seen } = await forkRun("a short summary", undefined, {
    frontEnd: "terminal",
  });
  try {
    const at = seen.findIndex((s) => s.compaction);
    assert(at > 0, "no compaction fired, so this test proves nothing");
    assertStringIncludes(seen[at - 1].messages[0].content as string, FRONT_END_LINE.terminal);
    assertEquals(seen[at].messages[0].content, seen[at - 1].messages[0].content);
  } finally {
    await rollout.close();
    await Deno.remove(join(logDir, ".."), { recursive: true }).catch(() => {});
  }
});

Deno.test("the ARCHIVE still holds only the slice, though the fork was sent everything", async () => {
  // INVARIANT 1, and it is the one a well-meaning reader breaks while making the fork see more: the fork
  // is now resumed from the whole transcript, so "write what the fork was sent" looks like the same
  // thought as "write what is being replaced". It is not. The archive is provenance for the summary and
  // the net under every failure on this path, so it holds exactly the messages LEAVING the context.
  // Writing the tail as well would copy every surviving message to disk a second time and grow every
  // run's on-disk history by the size of the conversation, for text that is still in the conversation.
  let parentAt: ChatMessage[] | undefined;
  const { rollout, logDir, seen } = await forkRun("a short summary", (r) => {
    parentAt ??= structuredClone(r.root!.transcript);
  });
  try {
    const at = seen.findIndex((s) => s.compaction);
    assert(at > 0, "no compaction fired, so this test proves nothing");
    const instruction = String(JSON.stringify(seen[at].messages.at(-1)));
    // The number the instruction quotes is the contract between the prompt and the disk: the fork is told
    // "the first N messages are being replaced" and N must be what the archive contains, or the summary
    // is written against a boundary that is not where the cut is.
    const named = instruction.match(/first\\n(\d+) messages are being REPLACED/);
    assert(
      named,
      "the instruction does not name the boundary at all: " + instruction.slice(0, 400),
    );
    // In the compacting agent's OWN `trace/`, beside the trace the slice was cut from — the folder
    // says whose history it is, so the filename is just the compaction's number.
    const archive = join(logDir, "root", "trace", "compacted-1.jsonl");
    const lines = (await Deno.readTextFile(archive)).trimEnd().split("\n");
    assertEquals(
      lines.length,
      Number(named[1]),
      "the archive is not the slice the instruction named",
    );
    // ...and it is STRICTLY SHORTER than what the fork was sent, which is what fails if the whole
    // transcript is written here. The fork saw the tail; the archive must not contain it.
    const sent = (parentAt as ChatMessage[]).length - 1;
    assert(
      lines.length < sent,
      `the archive holds ${lines.length} of the ${sent} messages the fork was sent — the tail was ` +
        `archived too, which doubles every run's history on disk`,
    );
    // The last message the fork was sent is in the conversation, NOT in the archive: the sharpest form of
    // the same statement, because it is the one message the 60% cut can never legitimately include.
    const tailMost = JSON.stringify((parentAt as ChatMessage[]).at(-1));
    assertEquals(
      (await Deno.readTextFile(archive)).includes(tailMost),
      false,
      "a surviving tail message was archived as though it were being replaced",
    );
  } finally {
    await rollout.close();
  }
});

Deno.test("the SWAP still replaces only [1..cut), so the tail the fork saw stays verbatim", async () => {
  // INVARIANT 2, and the way to break it is to splice at a count taken from the FORK. The fork's
  // transcript is the parent's whole history plus the instruction plus its own reply, so any boundary
  // derived from it is past the cut — and splicing there would replace live tail messages with prose
  // summarising them. That is the one way this feature could destroy conversation rather than demote it,
  // and nothing downstream would report it: the transcript would still be valid, just quietly missing the
  // recent turns the agent is in the middle of.
  let parentAt: ChatMessage[] | undefined;
  const { rollout, root, seen } = await forkRun("a short summary", (r) => {
    parentAt ??= structuredClone(r.root!.transcript);
  });
  try {
    const at = seen.findIndex((s) => s.compaction);
    assert(at > 0, "no compaction fired, so this test proves nothing");
    assertEquals(root.compactions, 1, "exactly one swap, or the assertions below span two of them");
    const before = parentAt as ChatMessage[];
    const instruction = String(JSON.stringify(seen[at].messages.at(-1)));
    const named = instruction.match(/first\\n(\d+) messages are being REPLACED/);
    assert(named, "the instruction does not name the boundary at all");
    // Everything the fork saw BEYOND the boundary it was given, which is exactly what must survive.
    const tail = before.slice(1 + Number(named[1]));
    assert(tail.length > 0, `the cut kept no tail at all, so this proves nothing`);
    const now = JSON.stringify(root.transcript);
    for (const m of tail) {
      assertStringIncludes(
        now,
        JSON.stringify(m),
        "a message after the cut is gone from the transcript: the swap used the wrong boundary",
      );
    }
    // And the shape is [system, summary, ...tail]: the summary sits at 1, and nothing the fork saw after
    // the cut was consumed by it.
    assertStringIncludes(JSON.stringify(root.transcript[1]), "Summary of what happened:");
    assert(
      root.transcript.length >= 2 + tail.length,
      `the transcript is ${root.transcript.length} messages but the tail alone was ${tail.length}`,
    );
  } finally {
    await rollout.close();
  }
});

/**
 * A transcript with the SHAPE of a real one: prose turns, tool calls, and tool results that dominate.
 *
 * Four messages per group, sized from the traces the cache bug was measured in — a result is roughly an
 * order of magnitude bigger than the prose around it, which is exactly why a fixed fraction of MESSAGES
 * is a poor proxy for tokens and why the tail the fork now sees is worth measuring rather than assuming.
 */
function realisticHistory(groups: number): ChatMessage[] {
  const out: ChatMessage[] = [{
    role: "user",
    content: "TASK: work through the plan in docs/plan.md",
  }];
  for (let i = 0; i < groups; i++) {
    out.push({
      role: "assistant",
      content: "Next I read the file and check the failing case. " +
        "Reasoning about step ".repeat(6),
      tool_calls: [{
        id: "call-" + i,
        function: {
          name: "repl_run",
          arguments: JSON.stringify({ code: `return await read("src/${i}.ts")` }),
        },
      }],
    });
    out.push({
      role: "tool",
      tool_call_id: "call-" + i,
      content: `line ${i}: ` + "source text ".repeat(330),
    });
    out.push({
      role: "assistant",
      content: `That file defines step ${i}. ` + "Narration of what it means. ".repeat(12),
    });
    out.push({ role: "user", content: `carry on with step ${i + 1}` });
  }
  return out;
}

/** The estimate the AGENT ITSELF uses for a resumed transcript (agent.ts): four characters per token. */
const estTokens = (messages: ChatMessage[]) => Math.floor(JSON.stringify(messages).length / 4);

Deno.test("at the HARD mark the fork's full-transcript prompt still FITS the window", async () => {
  // THE RISK THIS CHANGE TAKES, measured instead of argued. Compaction fires at 0.7 of the window (SOFT)
  // or 0.9 (HARD). The fork used to be sent ~60% of the transcript; it is now sent all of it, so its
  // prompt goes from ~0.6 of that to the parent's own 0.9 plus what has been appended since. If it did
  // not fit, the failure would be a compaction that cannot run at exactly the moment the session cannot
  // survive without one — so the number below is a real gate, and if it ever goes the other way the answer
  // is a policy decision (truncate the tail we send? fall back to the slice? lower HARD?) and not a patch.
  //
  // Driven HONESTLY: the usage this provider reports is measured from the request it was actually handed,
  // not a number a script asserts. A declared 200k against a 40k-char transcript fires the same code path
  // and proves nothing about fit.
  const workdir = await Deno.makeTempDir({ prefix: "loom-hard-fit-" });
  // 13,928 chars is the real system block, measured in tools/cache_prefix_diff.ts, deleted; git show e1c75e5:tools/cache_prefix_diff.ts. Supplied explicitly
  // here so the window can be computed exactly rather than guessed at.
  const system = "SYSTEM PROMPT. ".repeat(929).slice(0, 13_928);
  const resume = realisticHistory(30);
  // THE WINDOW IS CHOSEN FROM THE TRANSCRIPT, so the mark is hit exactly rather than approximately: the
  // resumed history sits at 0.60 of it, BELOW the SOFT mark of 0.7. That matters for more than margin. A
  // resumed worker seeds `#usage.lastInput` from a chars/4 estimate of its own history, and `#maybeCompact`
  // runs before the first turn — so a root resumed ALREADY above the mark compacts before it has ever
  // called the provider, and measured that way there is no parent request to compare against at all (the
  // first recorded call is the compaction). That case is real but it is not this one, and its cache
  // behaviour is hopeless for a reason this change cannot help: nothing is warm yet.
  const resumed = estTokens([{ role: "system", content: system }, ...resume]);
  const maxContext = Math.floor(resumed / 0.6);
  // ...and then ONE large input carries the conversation past HARD in a single turn, which is the shape
  // the hard path exists for: a big paste, a long tool result, a file read. 0.33 of the window on top of
  // 0.60 lands the request at ~0.93.
  const paste = "here is the log you asked for:\n" + "L".repeat(Math.floor(maxContext * 4 * 0.33));
  const seen: { est: number; messages: number; compaction: boolean }[] = [];
  const provider = {
    generate(messages: ChatMessage[], _tools: unknown[], opts: GenerateOptions = {}) {
      const compaction = opts.purpose === "compaction";
      const est = estTokens(messages);
      seen.push({ est, messages: messages.length, compaction });
      // The honest number, reported the way a provider reports it: `#usage.lastInput` is what compaction
      // triggers on, and it is `input + cacheRead + cacheWrite`.
      return Promise.resolve({
        text: compaction ? "a summary of the first part of this conversation" : "step done",
        toolCalls: [],
        usage: { input: est, output: 20 },
      } as AssistantTurn);
    },
  };
  const rollout = new Rollout({
    task: "",
    workdir,
    logDir: join(workdir, "logs"),
    provider: testProvider(provider),
    system,
    resume,
    rolloutTtlSec: ttlFloor(30),
    compactionTtlMs: 10_000,
    maxContext,
    mode: "interactive",
  });
  const root = rollout.start();
  try {
    // The paste crosses the mark and the compaction fires at the end of that turn; the summary then lands
    // `ready` in `#compaction` and the NEXT `#maybeCompact` splices it in, so the swap always costs one further
    // message — the same loop `forkRun` uses, and for the same reason.
    await sendAndSettle(root, paste);
    for (let i = 0; i < 6 && root.compactions === 0; i++) {
      await sendAndSettle(root, "keep going " + i);
    }
    const at = seen.findIndex((s) => s.compaction);
    assert(at > 0, "no compaction fired, so the fit of its prompt was never tested");
    const parent = seen[at - 1];
    const fork = seen[at];
    // WE REALLY WERE AT THE HARD MARK. Without this the fit below could be the easy case: a fork sent a
    // transcript at 40% of the window fits trivially and says nothing about the moment that matters.
    // HARD is 0.9 in agent.ts.
    assert(
      parent.est >= maxContext * 0.9,
      `the parent was at ${parent.est}/${maxContext} = ${
        (parent.est / maxContext).toFixed(3)
      } of the ` +
        `window, below the HARD mark of 0.9 — this is the SOFT path and not the case under test`,
    );
    // THE ASSERTION. It fits, and the headroom is the number to read.
    assert(
      fork.est < maxContext,
      `the compaction prompt is ${fork.est} tokens against a ${maxContext} window: it DOES NOT FIT, so ` +
        `the fix cannot compact at the hard mark. Do not patch this — it is a policy choice`,
    );
    // The summary landed, which is the end-to-end form of the same claim. At least one: the run is still
    // driving turns while this is asserted, and a second compaction at a lower mark is not a failure.
    assert(root.compactions >= 1, "the compaction did not apply at the hard mark");
    assertStringIncludes(JSON.stringify(root.transcript[1]), "Summary of what happened:");
    // Printed because this number IS the deliverable of the test: a later reader should not have to
    // instrument the suite to find out how much headroom the hard mark actually has.
    console.log(
      `[hard-mark fit] window=${maxContext} parent=${parent.est} ` +
        `(${(parent.est / maxContext).toFixed(3)}) fork=${fork.est} ` +
        `(${(fork.est / maxContext).toFixed(3)}) headroom=${maxContext - fork.est} tokens ` +
        `messages=${parent.messages}->${fork.messages}`,
    );
  } finally {
    await rollout.close();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

Deno.test("the compactor is OFF the agent process budget, because compaction is not a choice", async () => {
  const { rollout, root, seen } = await forkRun("a short summary");
  try {
    // Not in `children`, which is the whole accounting: `procSpent` sums children, `help(workers)`
    // lists them, and `#makeRoom` evicts them. An agent that never asked for this worker cannot be
    // charged for it, cannot see it, and cannot have its own sub-agent evicted to make room for it.
    assertEquals(root.children.length, 0);
    assertEquals(root.procFree, root.procBudget - root.replCount);
    assert(root.replCount > 0, "the agent held a repl throughout, which is when compaction fires");
    // Tracked by the ROLLOUT all the same, so teardown stops it and `agentTraces` can show what it did.
    const traced = rollout.agentTraces().filter((t) => t.name.startsWith("compact-"));
    assertEquals(traced.length, seen.filter((s) => s.compaction).length);
    assert(traced.length > 0 && traced[0].transcript.length > 0);
  } finally {
    await rollout.close();
  }
});

Deno.test("a summary larger than maxInlineBytes survives whole, middle included", async () => {
  // The report is the last PROSE-ONLY assistant turn of the compactor, not its handoff. A handoff is
  // flushed through `OutputBuffer`, which caps at `maxInlineBytes` (8 KB) and replaces the middle with a
  // marker — so taking it would silently truncate exactly the message this design exists to stop
  // truncating silently, and the loss would be invisible in the log line, which reports only a length.
  const summary = "S".repeat(6000) + "|THE-MIDDLE|" + "E".repeat(6000);
  const { rollout, root } = await forkRun(summary);
  try {
    const landed = JSON.stringify(root.transcript[1]);
    assertStringIncludes(landed, "|THE-MIDDLE|");
    assert(landed.length > 12_000, `the summary landed at ${landed.length} chars`);
    // The ARCHIVE POINTER rides with it, or compaction is forgetting rather than demotion.
    assertStringIncludes(landed, join("root", "trace", "compacted-1.jsonl"));
  } finally {
    await rollout.close();
  }
});

Deno.test("systemStatus reports a compaction IN FLIGHT, which is the process no budget counts", async () => {
  // The row's `compacting` field exists because `maxProcesses` is the AGENTS' quota: a compactor is
  // harness-initiated and parentless (which is what lets a `procBudget: 1` agent compact at all), so its
  // repl is a real OS process `procsUsed` does not count. The definition is fine; the invisibility was not.
  //
  // THIS TEST EXISTS BECAUSE THE RENDERER TEST WAS NOT ENOUGH. Mutating the getter to `return false`, and
  // dropping the root from the count, both left every `status_test.ts` assertion passing — those cover
  // `formatStatus`, a pure function over data someone else gathers. This one goes through the tree.
  let sampled: { compacting: number; procsUsed: number } | undefined;
  // Sampled on the FIRST compaction, inside the provider call: `#compaction` leaves `running` when it ends, so
  // anything read after the run sees false. An earlier version drove a SECOND compaction to get hold of the
  // rollout and observed none — the script is exhausted by then, so its usage never crosses the mark again.
  const { rollout } = await forkRun("a short summary", (r) => {
    if (sampled === undefined) {
      const s = systemStatus(fakeSession(r));
      if (s) sampled = { compacting: s.compacting, procsUsed: s.procsUsed };
    }
  });
  try {
    const got = sampled;
    assert(got, "no compaction was observed — the test proves nothing without one");
    assertEquals(
      got.compacting,
      1,
      "the ROOT's own compaction must be counted; it is the agent most likely to be compacting",
    );
    // And the point of the field: the compactor's process is NOT in the quota, so a host is sized as
    // `procBudget` plus these, and the row has to show both numbers.
    assertEquals(
      rollout.root!.children.length,
      0,
      "the compactor is not a child, so it is not charged",
    );
  } finally {
    await rollout.close();
  }
});

Deno.test("/jobs shows a running compactor under its agent, marked as not a child", async () => {
  // `/jobs` is for a human debugging, so visibility wins over structural purity (Xiaohu's call). The
  // compactor is deliberately NOT in `children` — that is the accounting guarantee — so `walk` could not
  // reach it and a compaction was invisible in the one report you open to ask "what is running".
  //
  // Asserted through `walk`, the real builder `/jobs` calls, and sampled INSIDE the compaction so there is
  // genuinely one to see.
  let lines: string[] | undefined;
  const { rollout } = await forkRun("a short summary", (r) => {
    if (lines === undefined && r.root) {
      const out: string[] = [];
      walk(r.root, out);
      lines = out;
    }
  });
  try {
    const got = lines as string[] | undefined;
    assert(got, "no compaction was observed, so this proves nothing");
    const text = got.join("\n");
    assertStringIncludes(text, "[compacting]", "a running compactor must appear in /jobs");
    // MARKED, not rendered as a child: the brackets are what stop it being read as one, since a `└─` line
    // would imply an ownership the accounting explicitly denies.
    assertEquals(
      /└─ .*compact-/.test(text),
      false,
      "it must not be drawn with the child glyph — it is not a child",
    );
    // And it says so in words, because the glyph alone is a convention a reader has to know.
    assertStringIncludes(text, "not a child, off the process quota");
  } finally {
    await rollout.close();
  }
});

/**
 * A budget-1 agent can STILL COMPACT, which is the property that made the compactor parentless.
 *
 * Preserved from `compaction_durable_test.ts`, deleted on 2026-09-21 with the durable half it tested.
 * That file asserted this alongside "and its compactor can still write an entry"; the writing is gone but
 * the availability is the load-bearing half and belongs here.
 *
 * The objection this answers, recorded in the module the fork replaced: "a direct provider call costs no
 * process budget, so a budget-1 worker can still compact, which a spawn could not do." True of a SPAWN —
 * `startWorker.agent` reserves the child out of the parent through `#makeRoom`, so an agent holding its one
 * process in a repl cannot make one. Not true here: the compactor has no parent, so there is nothing to
 * reserve it out of.
 */
Deno.test("compaction is available to a budget-1 agent, which a spawn would be refused", async () => {
  const { rollout, root, seen } = await forkRun("a short summary", undefined, { maxProcesses: 1 });
  try {
    assertEquals(root.procBudget, 1, "the whole rollout was given one process");
    assert(seen.some((s) => s.compaction), "a compaction happened at all");
    // Not charged: no children, so nothing was reserved out of the agent that never asked for it.
    assertEquals(root.children.length, 0);
  } finally {
    await rollout.close();
  }
});

Deno.test("a fork whose provider call FAILS ends the compaction at once, not at the clock", async () => {
  // A compactor is an interactive-mode agent (`fatalOnProviderError` false), so a provider error in the
  // fork was handled as it is for a human at a prompt: print the error, hand off, park, wait to be told
  // "continue". `runCompaction` saw a handoff with no prose, kept waiting, and nobody ever spoke again —
  // so the parent sat out the whole compaction clock (`compactionTtlMs`, 180s in production) on an error that
  // arrived in 15ms. The likeliest error there is not transient either: the fork is sent the parent's
  // WHOLE history plus an instruction, at the moment that history crossed the mark.
  // MUTANT: drop `fatalOnProviderError: true` from `#compactorFor`. The first turn waits the full 10s.
  const workdir = await Deno.makeTempDir({ prefix: "loom-fork-fails-" });
  const resume: ChatMessage[] = [{ role: "user", content: "TASK" }];
  for (let i = 0; i < 40; i++) {
    resume.push({ role: "assistant", content: "a" + i + " " + "x".repeat(9000) });
    resume.push({ role: "user", content: "u" + i });
  }
  const t0 = Date.now();
  const mainAt: number[] = [];
  const provider = {
    generate(_m: ChatMessage[], _t: unknown[], opts: GenerateOptions = {}) {
      if (opts.purpose === "compaction") {
        return Promise.reject(new Error("prompt is too long: 205000 tokens > 200000 maximum"));
      }
      mainAt.push(Date.now() - t0);
      return Promise.resolve({ text: "done", toolCalls: [], usage: { input: 20_000, output: 10 } });
    },
  };
  const rollout = new Rollout({
    task: "go",
    workdir,
    logDir: join(workdir, "logs"),
    provider: testProvider(provider),
    resume, // ~0.95 of the window by the resume estimate: the pre-turn compaction is HARD and awaited
    maxContext: 100_000,
    compactionTtlMs: 10_000,
  });
  try {
    await rollout.run();
    assertEquals(mainAt.length, 1, "the root made its one turn");
    assert(
      mainAt[0] < 3_000,
      "the root waited " + mainAt[0] + "ms on a compactor that had already failed",
    );
    // ...and the failure still degraded the way every compaction failure does: to the archive pointer.
    assertEquals(rollout.root!.compactions, 1);
    const log = await Deno.readTextFile(join(rollout.root!.logDir, "log", "handoff.log"));
    assertStringIncludes(log, "prompt is too long");
  } finally {
    await rollout.close();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
