/**
 * Shared fixtures for the rollout suites.
 *
 * These `rollout_*_test.ts` files were ONE 4,000-line module taking 71 s — 76% of the whole 94 s
 * suite — which `deno test --parallel` cannot split, because it parallelises across MODULES and not
 * within one. Splitting is what lets the wall clock fall; this file exists so that splitting does not
 * mean copying the harness into four files.
 *
 * Everything here came from that module unchanged, comments included; only `export` was added.
 * `RoutedProvider` and `fakeSession` sat MID-FILE there, used by helpers above them through
 * hoisting — which is exactly why a split has to move them here rather than leave them behind.
 */

import { join } from "@std/path";
import { DEFAULT_MAX_CONTEXT, Rollout, type RolloutOptions } from "../loom/worker/rollout.ts";
import { ScriptedProvider } from "../loom/providers/scripted.ts";
import { BEDROCK_LIMITS } from "../loom/providers/attachment_limits.ts";
import type { Provider } from "../loom/providers/types.ts";
import type { AttachmentLimits } from "../loom/repl/sendable.ts";
import { type MountedTool, UNOWNED } from "../loom/worker/bridge.ts";

import type { Worker } from "../loom/worker/worker.ts";
import type { AgentWorker } from "../loom/worker/agent.ts";
import { until } from "./poll.ts";
// THE WORKDIR DIES AT THE END OF THE FILE THAT CALLED `run()` — see `fixtures/scratch.ts` for why not here:
// `run()` returns `workdir` because callers assert on files the agent wrote.
import { scratchDir } from "./fixtures/scratch.ts";

// End-to-end: a real Rollout, real subprocess repls, real bridge. Scripted
// provider so the assertions are about the harness, not a model.
//
// The contract these tests pin down (loom-design §5, loom-hq/docs/repl-value.md): an exec's RETURN is what
// the agent sees, and WHERE it lands is decided by timing, not by type — finished inside the wait, it
// is the tool result of the call that asked; promoted, it arrives later as a `[loom] repl:<name>`
// message. A child's work arrives as a handoff. Hence `agentSaw` below: almost every test cares that
// the agent saw something, not which envelope carried it.

/**
 * A repl's stdout log, reached from the worker's ADVERTISED `logDir` and nothing else.
 *
 * These tests used to build `${workdir}/.loom/logs/${id}-default.log` by hand — the flat layout's
 * naming convention, restated in six places. That convention was the bug: `describe().logPath`
 * advertised `<id>.log` while a repl wrote `<id>-default.log`, so a reader following the one field
 * loom published found an empty file. Going through `logDir` here means a test can only pass if the
 * advertised folder really does contain the output.
 */
export function replLog(w: Worker, repl = "default"): string {
  return join(w.describe().logDir, "repl", repl, "stdout");
}

// deno-lint-ignore no-explicit-any
export type Step = Record<string, any>;
export const js = (code: string, name?: string, create?: boolean): Step => ({
  tool: "repl_run",
  args: name ? { code, name, ...(create ? { create: true } : {}) } : { code },
});

/**
 * The floor a test's hang backstop is raised to — see the call site in `run()` for why.
 *
 * 300 s is >10x the worst legitimate run measured under two concurrent suites (29 s), where the old
 * 30 s left 1.03x. Anything at or below `TTL_IS_THE_POINT` is passed through untouched, because a
 * test asserting that the clock FIRES has to be allowed a short one.
 */
const TTL_IS_THE_POINT = 5;
const TTL_FLOOR_SEC = 300;
export function ttlFloor(sec?: number): number | undefined {
  if (sec === undefined) return undefined;
  return sec <= TTL_IS_THE_POINT ? sec : Math.max(sec, TTL_FLOOR_SEC);
}

export async function run(script: Step[], opts: {
  tools?: Record<string, MountedTool[]>;
  task?: string;
  maxProcesses?: number;
  procBudget?: number;
  replWaitMs?: number;
  replMaxWaitMs?: number;
  shellIdleFlushMs?: number;
  maxInlineBytes?: number;
  maxInlineImages?: number;
  rolloutTtlSec?: number;
  allowSh?: boolean;
  /** Files to write into the workdir before the run — for anything the agent must `mount` or read. */
  files?: Record<string, string>;
  /**
   * Extra scripts, keyed by a string that appears in the TASK of the agent they belong to — so a
   * sub-agent's turns come from its own list instead of racing the root for the next step of a
   * shared one. Without this a nested test is timing-dependent: whichever agent calls the provider
   * first consumes the step meant for the other.
   */
  routes?: Record<string, Step[]>;
  // deno-lint-ignore no-explicit-any
  resume?: any[];
  /**
   * Runs after the root exists and BEFORE its turns - the one seam where a test can hand the root
   * something (a model to adopt, say). `Rollout.start()` is idempotent and `run()` calls it, so this is
   * the same root the turns will use.
   */
  afterStart?: (root: ReturnType<Rollout["start"]>) => void;
  /** Anything else `Rollout` takes, applied LAST — a test that brings its own provider(s) passes them here. */
  rollout?: Partial<RolloutOptions>;
} = {}) {
  const workdir = await scratchDir("loom-rollout-");
  for (const [rel, body] of Object.entries(opts.files ?? {})) {
    await Deno.mkdir(join(workdir, rel, ".."), { recursive: true });
    await Deno.writeTextFile(join(workdir, rel), body);
  }
  // Counted, not captured: `onProgress` is a bare "look again" signal now, carrying nothing. It used
  // to be a seven-variant union, which the display stopped reading when it became a projection of
  // the transcript — nine construction sites and zero payload readers. What a test can still assert
  // is that the signal FIRES, which is the whole of its contract.
  let ticks = 0;
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    workdir,
    onProgress: () => ticks++,
    // `routes` reuses `RoutedProvider` (declared below): the ROOT's task keys `script`, and each
    // extra entry keys the sub-agent whose task contains it.
    provider: (() => {
      const base = opts.routes
        ? new RoutedProvider({ [opts.task ?? "do the thing"]: script, ...opts.routes }) as never
        : new ScriptedProvider(script);
      return base;
    })(),
    task: opts.task ?? "do the thing",
    resume: opts.resume,
    maxProcesses: opts.procBudget ?? opts.maxProcesses,
    replWaitMs: opts.replWaitMs ?? 30_000,
    replMaxWaitMs: opts.replMaxWaitMs,
    shellIdleFlushMs: opts.shellIdleFlushMs,
    maxInlineBytes: opts.maxInlineBytes,
    maxInlineImages: opts.maxInlineImages,
    // FLOORED, not passed through: a test's `rolloutTtlSec` is a HANG BACKSTOP, and every caller
    // picked a number (20, 30, 40, 60) that reads as "comfortably more than this test needs" on an
    // idle machine. Under `--parallel` with a second suite alongside, the same tests were measured
    // at up to 29 s — against a 30 s kill, a 1.03x margin — and the clock then fired mid-run and
    // failed the assertion that the run had NOT needed the wall clock. Two tests died that way
    // ("must not need the wall clock to finish", and an `elapsed_ms` of 30003 where the TTL cut an
    // exec short).
    //
    // The floor keeps the backstop real while removing it from the measurement: a genuinely wedged
    // test still fails, in five minutes rather than hanging the suite forever. The one test that
    // ASSERTS the TTL fires passes `rolloutTtlSec: 1` and needs it honoured, so a value that small is
    // deliberate and is left alone — the floor applies only where a test asked for a backstop, not
    // where it asked for a deadline.
    //
    // Why a floor here rather than 40 edited call sites: this is the one place they all funnel
    // through, so the class is fixed once and a new test cannot reintroduce it by copying a neighbour.
    rolloutTtlSec: ttlFloor(opts.rolloutTtlSec),
    allowSh: opts.allowSh,
    ...opts.rollout,
  });
  for (const [server, tools] of Object.entries(opts.tools ?? {})) {
    rollout.bridge.mount(server, tools, UNOWNED);
  }
  try {
    const root = rollout.start();
    opts.afterStart?.(root);
    const result = await rollout.run();
    return { result, rollout, workdir, ticks: () => ticks };
  } finally {
    await rollout.close();
  }
}

/**
 * The prompt with runs of whitespace collapsed, for asserting on PROSE.
 *
 * Needed because half the prompt is now a preloaded Markdown file rather than JS template literals,
 * and Markdown is wrapped at 100 columns — so a sentence the agent reads as one line contains a
 * newline in the middle, and `includes("depends on seeing its result")` fails on text that says
 * exactly that. Every one of these assertions is about whether an IDEA is in the prompt; where the
 * line happens to break is `deno fmt`'s business.
 */
export function flat(s: string): string {
  return s.replace(/\s+/g, " ");
}

/** Every text block of a given role, flattened. */
// deno-lint-ignore no-explicit-any
export function textOf(transcript: any[], role: string): string {
  return transcript.filter((m) => m.role === role)
    .flatMap((m) => [
      ...(Array.isArray(m.content) ? m.content : [{ type: "text", text: m.content }]),
      // A tool result's METADATA is a field beside its content now (`loom/providers/tool_meta.ts`), not
      // its last text block — so it is added here as its own line, JSON, which is the shape every test
      // reading `metaText` already looks for (a line starting `{`).
      ...(m.meta ? [{ type: "text", text: JSON.stringify(m.meta) }] : []),
    ])
    .filter((b: { type: string }) => b.type === "text")
    .map((b: { text: string }) => b.text).join("\n");
}

/** What the agent's OWN code told it — `output` messages from its repls. */
// deno-lint-ignore no-explicit-any
export function replText(transcript: any[]): string {
  const out: string[] = [];
  for (const m of transcript) {
    if (m.role !== "user" || !Array.isArray(m.content)) continue;
    const head = m.content[0];
    if (head?.type === "text" && head.text.startsWith("[loom] repl:")) {
      out.push(
        ...m.content.filter((b: { type: string }) => b.type === "text").map((
          b: { text: string },
        ) => b.text),
      );
    }
  }
  return out.join("\n");
}

/** What OTHER workers told it — handoffs (everything user-role that isn't repl output). */
// deno-lint-ignore no-explicit-any
export function handoffText(transcript: any[]): string {
  const all = textOf(transcript, "user");
  const mine = replText(transcript);
  return all.split("\n").filter((l) => !mine.includes(l)).join("\n");
}

/** The tool results — metadata, plus a returned value when the exec finished inside the wait. */
// deno-lint-ignore no-explicit-any
export const metaText = (t: any[]) => textOf(t, "tool");

/**
 * Everything the agent saw from its OWN code, whichever envelope carried it.
 *
 * A value lands in the tool result or in a later message depending purely on whether the exec beat
 * the promotion timer — so a test that asserts the envelope is asserting a race. Use `metaText` or
 * `replText` directly only where the envelope IS the point (the promotion and wait tests).
 */
// deno-lint-ignore no-explicit-any
export const agentSaw = (t: any[]) => metaText(t) + "\n" + replText(t);

/**
 * The metadata object of each tool result, in order.
 *
 * An exec's is the message's `meta` FIELD (`loom/providers/tool_meta.ts`). Every other tool's reply
 * (`wait`, `repl_list`) is JSON as its content, and that is parsed instead.
 */
// deno-lint-ignore no-explicit-any
export function metas(t: any[]): Record<string, any>[] {
  return t.filter((m) => m.role === "tool").map((m) => {
    if (m.meta) return m.meta;
    const texts = (Array.isArray(m.content) ? m.content : [])
      .filter((b: { type: string }) => b.type === "text");
    return JSON.parse(texts[texts.length - 1].text);
  });
}

// ── output: one way, and nothing implicit ────────────────────────────────────

/**
 * Poll until `ok()` or give up — the loop is async, so a handoff lands a tick later.
 *
 * A thin shim over `until` (tests/poll.ts), kept because 40-odd call sites read well as `waitFor`.
 * It passes the PREDICATE'S SOURCE as the description: "waitFor timed out" named nothing, and the
 * source text of `() => got.length > 0` is the closest thing to a name a caller never had to write.
 */
export async function waitFor(ok: () => boolean, ms = 5000, what?: string): Promise<void> {
  await until(what ?? String(ok), ok, undefined, ms);
}

/**
 * Send `text` and wait for the agent to TAKE IT UP and come back to rest.
 *
 * The shape this replaces is the most expensive sleep in the suite, because it is a sleep pretending
 * to be a poll: `send(msg)` then `for (j < 200) await sleep(25)` polling for something that cannot
 * happen until the NEXT message is sent burns the whole 5s ceiling every time, and did so once per
 * test across nine compaction tests. `steps` is the honest progress signal — it is incremented when
 * the turn loop PICKS THE MESSAGE UP, so "steps moved and we are at rest again" is exactly one turn,
 * and `#maybeCompact` has already run by then.
 */
export async function sendAndSettle(root: AgentWorker, text: string, ms = 20_000): Promise<void> {
  const step = root.steps;
  root.send(text);
  await until(
    "the agent to take up " + JSON.stringify(text.slice(0, 40)) + " and come back to rest",
    () => root.steps > step && (root.status === "parked" || root.status === "idle"),
    () => `steps ${step}->${root.steps} status=${root.status} compactions=${root.compactions}`,
    ms,
  );
}

// ── a child that is TERMINAL, deliberately ───────────────────────────────────

/**
 * Repl code that leaves a child of this agent TERMINAL by the time it returns.
 *
 * This replaces the `{maxSteps: 0}` idiom that stood at eight call sites. That option was never a
 * budget there: a sub-agent born with no turns was terminal before its first provider call, so
 * (a) its ending was an event in the parent queue almost at once — which is what PROMOTES a slow
 * exec, since promotion needs the queue to hold something actionable — and (b) it never touched the
 * shared `ScriptedProvider`.
 *
 * `{ttlSec: 0.05}` gives neither half. A child on a clock is LIVE until the clock fires, and while it
 * is live it EATS THE SCRIPT: measured, a `{ttlSec: 0.05}` child consumed the two turns after the
 * spawn, so "repl_stop kills a wedged repl" never reached its `repl_stop` and sat out the 300 s hang
 * backstop. The same hazard is written up in `rollout_surface_test.ts` ("a sub-agent with any step
 * budget calls the provider, and the scripted provider is SHARED — so an e2e version has the child
 * eating one of the root steps, which is a race, not a test").
 *
 * A SHELL worker is the honest substitute. It makes no provider call, so it cannot steal a turn, and
 * it is the only kind of worker that still ends BY ITSELF: `finish()` produces exited/failed only,
 * `agent.ts` calls it only with `failed`, so `shell.ts` is the one remaining path to `exited`. Its
 * exit hands off into this agent queue exactly as the born-terminal child did.
 *
 * The POLL is what makes it deliberate rather than lucky. Measured both ways: on an idle machine the
 * process starts and exits well inside the 333 ms promotion look, so the seven promotion tests pass
 * without it — but `list() returns ALL children` fails without it every time, because it reads the
 * child's status and log the moment this returns. So the poll is load-bearing for one test and
 * insurance for the rest: these tests tune `setTimeout`s against that 333 ms look, and a loaded
 * machine is exactly where a process start stops being free.
 */
export function terminalChild(name = "quick"): string {
  return `{
    await startWorker.shell(${JSON.stringify(name)}, "echo done");
    ${untilTerminal(name)}
  }`;
}

/**
 * Repl code that polls an APP until its status is terminal — `waitFor`, but inside the
 * agent rather than in the test process, since a test cannot reach into a repl to await anything.
 *
 * Needed on its own for the one test that needs a terminal AGENT rather than merely a terminal
 * child: an agent has no ending of its own any more, so `{ttlSec}` plus this poll is the only way to
 * reach one deliberately instead of racing the clock.
 */
export function untilTerminal(name: string, ms = 5_000): string {
  return `{
    const until = Date.now() + ${ms};
    while (Date.now() < until) {
      const s = await workers.${name}.status();
      if (s === "exited" || s === "failed" || s === "stopped") break;
      await new Promise((r) => setTimeout(r, 10));
    }
  }`;
}

/**
 * The attachment limits a test double declares. `Provider.attachmentLimits` is REQUIRED — it is the one
 * source every consumer enforces — so a double states them rather than leaving an absence for
 * `imageBlock`, the repl child or a paste to interpret. Bedrock's, the strictest a real run uses.
 */
export const TEST_LIMITS: AttachmentLimits = BEDROCK_LIMITS;

/**
 * A partial provider double — one cast to `Provider` because it implements only what its test reaches —
 * given the one field every double must carry: `attachmentLimits`. Mutates and returns `p`, so a
 * double's closures and counters are the ones the test holds.
 */
export function testProvider(p: object): Provider {
  return Object.assign(p, { attachmentLimits: TEST_LIMITS }) as unknown as Provider;
}

/** Provider that answers by task, so several agents can share one rollout. */
export class RoutedProvider {
  readonly attachmentLimits = TEST_LIMITS;
  #turns = new Map<string, Step[]>();
  #at = new Map<string, number>();
  constructor(routes: Record<string, Step[]>) {
    for (const [k, v] of Object.entries(routes)) this.#turns.set(k, v);
  }
  // deno-lint-ignore no-explicit-any
  generate(messages: any[]): Promise<any> {
    const text = JSON.stringify(messages);
    const key = [...this.#turns.keys()].find((k) => text.includes(k)) ?? "";
    const script = this.#turns.get(key) ?? [];
    const i = this.#at.get(key) ?? 0;
    this.#at.set(key, i + 1);
    const step = script[i];
    if (!step) return Promise.resolve({ text: "[end]", toolCalls: [] });
    if ("final" in step) return Promise.resolve({ text: step.final, toolCalls: [] });
    return Promise.resolve({
      text: "",
      toolCalls: [{ id: `${key}-${i}`, name: step.tool, arguments: step.args ?? {} }],
    });
  }
}

/** `dispatch` only reaches `session.rollout` for `/jobs`, so a whole Session would need a provider
 * spec and MCP mounting for a display test. The spec IS here now, because `/jobs` prints it: one line for
 * the whole tree (loom/cli/commands.ts), which is the thing a test of that line needs. */
// deno-lint-ignore no-explicit-any
export const fakeSession = (r: Rollout, spec = "test:test-model") => ({ rollout: r, spec }) as any;
