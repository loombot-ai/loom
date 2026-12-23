// The agent count and its cache card — what loombot pushes so the page can say "3 agents" beside the
// context reading and, on hover or focus, how well each agent of the run hit the provider's prompt cache.
//
// AGGREGATED HERE, not in the browser: the page is sent one small object per frame and never walks the
// transcript for it. The frame is rebuilt on every push and compared as bytes (`routes.ts` push), so this is
// a walk over `rollout.workers` — tens of records — and a handful of additions, nothing that reads a file.

import type { Rollout } from "../loom/worker/rollout.ts";
import type { WorkerStatus } from "../loom/worker/types.ts";

/** The three input-token counters loom already sums per agent (`AgentWorker` `#usage`). */
interface CacheTokens {
  /** Uncached input: what the provider billed at the full rate. */
  input: number;
  cacheRead: number;
  cacheWrite: number;
}

/**
 * THE CACHE HIT RATE, defined once: tokens read from the cache ÷ ALL input tokens of the requests
 * (cache reads + cache writes + uncached input), each summed over the requests first. Token-weighted,
 * NOT a mean of per-request or per-agent percentages — a 10-token request at 0% must not pull a
 * 100k-token one at 90% down to 45%.
 *
 * `null` — drawn as "—", never 0% — when no request reported a cache field. The provider adapters OMIT
 * a cache field that is zero (`providers/bedrock.ts`, `providers/openai.ts`) and the agent sums them
 * with `?? 0`, so "reported nothing" and "reported zero reads and zero writes" arrive as the same
 * numbers. Both mean there is no cache activity to rate; a caching provider writes on its first
 * request, so a run that genuinely used the cache always has one of the two above zero.
 */
export function cacheRate(usages: readonly CacheTokens[]): number | null {
  let read = 0, write = 0, fresh = 0;
  for (const u of usages) {
    read += u.cacheRead;
    write += u.cacheWrite;
    fresh += u.input;
  }
  if (read + write === 0) return null;
  return read / (read + write + fresh);
}

/** One line of the card: one agent of this run. */
interface AgentLine {
  name: string;
  status: WorkerStatus;
  /** Terminal: stopped, exited or failed. Listed while the card still has room for ended rows
   * (ENDED_AGENTS_SHOWN), so a recently finished child's rate does not vanish. */
  ended: boolean;
  /**
   * THE ROOT — the agent the person is talking to, marked so the card can say something about IT.
   *
   * A field rather than "the first live line": the order comes from `rollout.workers`, which is spawn
   * order, and a card that pinned the root by position would be one purge away from marking a child.
   * Absent on every other line.
   */
  root?: true;
  /** `cacheRate` of this agent's requests, or null for "—". */
  cache: number | null;
}

/**
 * HOW MANY ENDED AGENTS the payload carries. The cap lives HERE, in the projection every reader of the
 * count gets, rather than in the page that draws it: the popup had grown into the run's HISTORY — 16
 * rows, 13 of them ended, under a footer reading "4 agents" — while the CLI tree, status.ts and `live`
 * itself all speak of what is LIVE (Xiaohu, 2026-10-05).
 *
 * The root and every live agent are always listed; of the ended ones only the most recent few, and the
 * rest are COUNTED in AgentStats.endedEarlier for the one row that accounts for them. One number, so
 * raising it to a hundred is the whole of "show them all".
 */
export const ENDED_AGENTS_SHOWN = 3;

interface AgentStats {
  /** LIVE agents — the root plus every sub-agent at any depth that has not ended. The number drawn. */
  live: number;
  /**
   * The agents the card draws rows for: every LIVE one, live first in spawn order, then the most
   * recently ENDED ones — at most ENDED_AGENTS_SHOWN of them, the root always among them.
   */
  agents: AgentLine[];
  /**
   * How many ended agents the list does NOT carry — the rest of the run's history, as a number for the
   * one summary row ("and 9 ended earlier"). 0 when every ended agent is drawn. Never added to `live`:
   * the count beside the context reading is live agents, and it is not this.
   */
  endedEarlier: number;
  /**
   * Every compaction of the run as ONE rate: `cacheRate` over the requests of ALL compactor forks
   * together (token-weighted across compactions, not an average of their percentages), and how many
   * there were. One compactor fork is one compaction (`worker/compactor.ts` `runCompaction`).
   */
  compaction: { count: number; cache: number | null };
}

/**
 * The projection loombot pushes. COMPACTORS ARE NOT IN `live` OR `agents`: they are harness forks with no
 * parent, absent from the agent's own `help(workers)` (`Rollout` `#compactorFor`), and they have their
 * own line — listing each `w-<n>` fork would bury the agents the person started under infrastructure.
 * Shell workers are not agents and are not counted.
 */
export function agentStats(
  rollout:
    & Pick<Rollout, "workers" | "retiredAgents" | "compactorIds">
    & Partial<Pick<Rollout, "root">>,
): AgentStats {
  const live: AgentLine[] = [];
  const ended: AgentLine[] = [];
  const compactions: CacheTokens[] = [];
  let count = 0;
  const zero = { input: 0, cacheRead: 0, cacheWrite: 0 };
  for (const w of rollout.workers.values()) {
    if (w.kind !== "agent") continue;
    const u = w.usage ?? zero;
    if (rollout.compactorIds.has(w.id)) {
      count++;
      compactions.push(u);
      continue;
    }
    const line = {
      name: w.name,
      status: w.status,
      ended: w.terminal,
      cache: cacheRate([u]),
      ...(rollout.root && w.id === rollout.root.id ? { root: true as const } : {}),
    };
    (line.ended ? ended : live).push(line);
  }
  // PURGED agents: their records are gone from `workers`, so the rollout kept who they were.
  for (const r of rollout.retiredAgents) {
    if (r.compactor) {
      count++;
      compactions.push(r.usage);
      continue;
    }
    ended.push({ name: r.name, status: r.status, ended: true, cache: cacheRate([r.usage]) });
  }
  // THE CUT. `ended` is spawn order with purged records appended, so its TAIL is the most recently
  // ended — the ones a person watching the run has just seen finish. The ROOT is taken out of the set
  // being capped rather than allowed to spend one of the three rows: it is the agent the person is
  // talking to, and an ended root (a session whose agent was stopped) must not go missing from its own
  // card. It keeps its place at the head of the ended group.
  const root = ended.find((l) => l.root);
  const rest = ended.filter((l) => l !== root);
  const kept = rest.slice(-ENDED_AGENTS_SHOWN);
  return {
    live: live.length,
    agents: [...live, ...(root ? [root] : []), ...kept],
    endedEarlier: rest.length - kept.length,
    compaction: { count, cache: count ? cacheRate(compactions) : null },
  };
}
