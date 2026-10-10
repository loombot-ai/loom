// The system-status row: the counts, the text, and where it sits in the frame.
//
// It is testable at all because it is a pure builder over the worker tree (`status.ts`), the same
// shape `/jobs`'s `walk` has. Rendering needs a terminal; what matters here does not.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { elapsed, formatStatus, type SystemStatus } from "../loom/cli/status.ts";

const base: SystemStatus = {
  repls: 1,
  running: 0,
  status: "running" as const,
  agents: 0,
  procsUsed: 1,
  procBudget: 24,
  context: 0,
  contextLimit: 120_000,
  compacting: 0,
  // No cache traffic in the fixture, so the row says nothing about the cache — which is itself the
  // contract: a provider without prompt caching must not grow a "cache 0%" that is about our fixtures.
  cacheRead: 0,
  cacheWrite: 0,
};

Deno.test("status line: thinking is a status, so the row cannot contradict describe()", () => {
  // "running" answered the lifecycle question and nothing else, so a session 18 minutes into a
  // provider call looked exactly like one wedged. `thinking` is now a WorkerStatus rather than a
  // second `activity` axis reported beside it: two vocabularies for one question is what let the row
  // and `describe()` disagree about the same worker in 18 of 30 combinations, and `executing` is gone
  // because work of any kind is already `running`.
  assertEquals(
    formatStatus({ ...base, status: "thinking" as const }),
    "  thinking · 1 repl · procs 1/24",
  );
  assertEquals(formatStatus(base), "  running · 1 repl · procs 1/24");
  // `waiting` is its own state and outranks both: the agent ASKED to park, which is not thinking.
  assertEquals(
    formatStatus({ ...base, status: "waiting" as const }),
    "  waiting · 1 repl · procs 1/24",
  );
});

Deno.test("status: a resting session says what it is, then what it is holding", () => {
  // Resting means the TREE says so, hence an explicit parked fixture: `base` is `running`, and a
  // not-busy running worker is running.
  const line = formatStatus({ ...base, status: "parked" as const });
  assertEquals(line, "  parked · 1 repl · procs 1/24");
  // Zeroes are dropped: a row that always mentions sub-agents is a row you stop reading.
  assert(!line.includes("sub-agent"), "no sub-agents, so no mention of them");
  assert(!line.includes("worker"), "same for code workers");
  assert(!line.includes("ctx"), "and no context before the first provider call");
});

Deno.test("status: running vs parked is the one part never dropped", () => {
  // "Is it working, or is it my turn?" has to be answerable by LOOKING. A user watched a turn go
  // quiet, asked "is the task done?", and had no way to tell from the screen — so this word is the
  // only thing a row will print when there is nothing else to say.
  assertEquals(
    formatStatus({ ...base, status: "parked" as const, repls: 0, procsUsed: 0 }),
    "  parked",
  );
  assertEquals(formatStatus({ ...base, repls: 0, procsUsed: 0 }), "  running");
  assertEquals(formatStatus(base), "  running · 1 repl · procs 1/24");
  // A word, not a colour: it survives a monochrome terminal, a colourblind reader, and being
  // pasted into a bug report — which is how this defect was reported in the first place.
  assert(!formatStatus(base).includes("\x1b"), "no escape codes carry the meaning");
});

Deno.test("status: everything live is named, and the counts read as English", () => {
  const line = formatStatus(
    {
      ...base,
      repls: 2,
      running: 1,
      agents: 1,
      procsUsed: 7,
      context: 48_153,
    },
  );
  // "mid-exec", not "(1 running)": `running` is already the line's first word, where it means the
  // AGENT is working. A repl executing code is a different fact and must not reuse the word.
  assertEquals(
    line,
    "  running · 2 repls (1 mid-exec) · 1 sub-agent · procs 7/24 · ctx 48.2k/120k",
  );
});

Deno.test("status: the mid-exec count carries the oldest exec's AGE once it is old enough", () => {
  // A BARE COUNT WAS NOT ENOUGH, which is the whole of this bug: an exec outstanding for 13.5 hours and
  // one outstanding for 2 seconds both rendered as `(1 mid-exec)`, so the row a human watches all day
  // could not distinguish a hang from healthy work
  // (tracking:an-exec-can-hang-for-hours-unseen-and-unkillable).
  const row = (execSec?: number) => formatStatus({ ...base, repls: 2, running: 1, execSec });
  // Quiet while young — `systemStatus` only fills `execSec` past `SLOW_EXEC_SEC`, and a digit ticking
  // through every normal build is how a row stops being read. Same rule as `waitingSec`.
  assertEquals(row(), "  running · 2 repls (1 mid-exec) · procs 1/24");
  // Inside the parenthetical it qualifies, not appended to the row: it is about THIS count.
  assertEquals(row(143), "  running · 2 repls (1 mid-exec 2m) · procs 1/24");
  assertEquals(row(48_620), "  running · 2 repls (1 mid-exec 13.5h) · procs 1/24");
  // And it cannot appear without something to be the age OF.
  assertEquals(
    formatStatus({ ...base, repls: 1, running: 0, execSec: 48_620 }),
    "  running · 1 repl · procs 1/24",
    "no repl is mid-exec, so there is no age to report",
  );
});

Deno.test("status: an elapsed time is a magnitude a human reads, not a raw second count", () => {
  // `48620s` is complete and unreadable, and the point of printing an age at all is that a multi-hour
  // one cannot be mistaken for ordinary work. Seconds while a person would still be counting them.
  assertEquals(elapsed(0), "0s");
  assertEquals(elapsed(89), "89s");
  assertEquals(elapsed(90), "2m", "past a minute and a half, minutes");
  assertEquals(elapsed(143), "2m");
  assertEquals(elapsed(5399), "90m");
  assertEquals(elapsed(5400), "1.5h", "past 90 minutes, hours with one decimal");
  assertEquals(elapsed(48_620), "13.5h", "the age this whole field exists for");
});

Deno.test("status: context is a magnitude, never an exact count", () => {
  const ctx = (n: number) => formatStatus({ ...base, context: n }).split("ctx ")[1];
  assertEquals(ctx(940), "940/120k");
  assertEquals(ctx(48_153), "48.2k/120k");
  assertEquals(ctx(240_000), "240k/120k", "past the mark is worth seeing, not clamping");
});

// REMOVED: "no compaction mark means no denominator to invent". It built `contextLimit: 0` by hand, a
// value only `--max-context 0` could produce — the never-compact mode, deleted in audit item 9. Every
// producer of a `SystemStatus` reads `Session.contextLimit`, which cannot be 0 now, so the state it
// asserted on is unreachable and the two branches in `formatStatus` that served it are gone. The row
// with its mark is pinned above ("context is a magnitude"), and the door's refusal in `compact_test.ts`.

Deno.test("status: waiting beats running, because a wait is not work", () => {
  // Inside a `wait()` call a tool call is open, so `busy` is set — but nothing is being computed.
  // Reporting "running" there is what made a long delegation look like a hang.
  assertEquals(
    formatStatus({ ...base, status: "waiting" as const }),
    "  waiting · 1 repl · procs 1/24",
  );
  assertEquals(
    formatStatus({ ...base, status: "waiting" as const }),
    "  waiting · 1 repl · procs 1/24",
  );
  // And the three states stay distinct.
  assertEquals(formatStatus({ ...base, repls: 0, procsUsed: 0 }), "  running");
  assertEquals(
    formatStatus({ ...base, status: "parked" as const, repls: 0, procsUsed: 0 }),
    "  parked",
  );
  assertEquals(
    formatStatus({ ...base, repls: 0, procsUsed: 0, status: "waiting" as const }),
    "  waiting",
  );
});

Deno.test("status: every state prints itself, including the terminal ones", () => {
  // The row used to recompute its word from the CLI's `busy` flag and consult `status` only for
  // "waiting", so a worker that had exited still rendered as "running" while `busy` stayed set — the
  // row claiming work from something that had already died. Measured over the 30 combinations of the
  // old (status, activity, busy): 18 disagreed with `describe()` about the same worker. There is no
  // second input left to disagree with now, and no `busy` parameter to pass.
  for (
    const status of [
      "running",
      "thinking",
      "waiting",
      "parked",
      "idle",
      "exited",
      "failed",
      "stopped",
    ] as const
  ) {
    assertEquals(
      formatStatus({ ...base, status, repls: 0, procsUsed: 0 }),
      `  ${status}`,
      `${status} must print as itself`,
    );
  }
});

Deno.test("status line: a long provider call says how long, a short one stays quiet", () => {
  // The bug this closes was diagnosed twice with `sample(1)` and both times the process was FINE:
  // every thread parked, no CPU, no socket. An async request pending on the provider is invisible to a
  // sampler, so the tool the user reaches for cannot see the thing that is wrong. Meanwhile
  // `STALL_MS` (300s) bounds one attempt and a stalled attempt prints NOTHING until it fires and
  // retries — so a call that recovers on attempt 2 is five silent minutes that look exactly like a
  // deadlock. The row is where that becomes legible.
  //
  // Quiet below the threshold, because a digit ticking every second through normal work is how a row
  // stops being read at all.
  assertEquals(
    formatStatus({ ...base, status: "thinking" as const, waitingSec: undefined }),
    "  thinking · 1 repl · procs 1/24",
  );
  // Past it, the number qualifies the word it follows rather than hiding at the end of the row, and it
  // names the way out: Ctrl-C aborts the call, the transcript stays clean, so "continue" retries it.
  assertStringIncludes(
    formatStatus({ ...base, status: "thinking" as const, waitingSec: 143 }),
    "thinking 143s — Ctrl-C to abandon",
  );
  // The hint is tied to the WAIT, not to the word: a normal turn must not offer to cancel work that is
  // about to land, or the row trains you to ignore it.
  assertEquals(
    formatStatus({ ...base, status: "thinking" as const, waitingSec: undefined }).includes(
      "Ctrl-C",
    ),
    false,
    "a short call must not advertise an escape nobody needs",
  );
  // It survives a row that holds nothing else — the early-return path for an idle session, which is
  // exactly when a wedged first turn happens and the one case a naive `parts.push` would drop.
  assertStringIncludes(
    formatStatus({
      ...base,
      repls: 0,
      procsUsed: 0,
      context: 0,
      status: "thinking" as const,
      waitingSec: 305,
    }),
    "thinking 305s",
  );
});

Deno.test("status line: a compaction is SHOWN, because it is the process the quota does not count", () => {
  // `maxProcesses` is the AGENTS' quota — processes an agent chooses to create. A compactor is
  // harness-initiated and parentless, which is exactly what lets a `procBudget: 1` agent compact at all,
  // so its repl is a real OS process that `procsUsed` does not count and `procBudget` does not limit.
  //
  // That is the definition, not a leak. What was missing was VISIBILITY: a host sized from `procBudget`
  // could be running more than that and the row silently denied it. Hence one word.
  assertEquals(
    formatStatus({ ...base, compacting: 1 }),
    "  running · 1 repl · compacting · procs 1/24",
  );
  // Adjacent to `procs`, and BEFORE it, because it is the term that number excludes: reading
  // "compacting · procs 1/1" tells you the host is running two.
  assertStringIncludes(
    formatStatus({ ...base, compacting: 1, procsUsed: 1, procBudget: 1 }),
    "compacting · procs 1/1",
  );
  // The bare word at one, since that is the common case and a "1" reads as though the count were the
  // point. A number only when there is genuinely more than one.
  assertEquals(
    formatStatus({ ...base, compacting: 3 }),
    "  running · 1 repl · 3 compacting · procs 1/24",
  );
  // Zero is dropped like every other zero in this row — a resting session must not gain chrome.
  assertEquals(formatStatus(base), "  running · 1 repl · procs 1/24");
  // And it counts as HOLDING something: a session whose only live thing is a compaction still reports,
  // or the one case this field exists for would be the one case the row stays silent about.
  assertStringIncludes(
    formatStatus({ ...base, repls: 0, procsUsed: 0, compacting: 1 }),
    "compacting",
  );
});
