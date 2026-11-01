// Shared worker vocabulary. See loom-hq/docs/object-design.md §1.
//
// `McpLayer` names a `Worker` and nothing else here does; the import is type-only, so the cycle
// (worker.ts -> types.ts -> worker.ts) is erased rather than real.
//
// The one distinction to keep straight: a `Message` is ours — it travels in a
// worker's InputQueue. A `ChatMessage` (providers/types.ts) is the provider chat
// format and lives in an agent's transcript. Transport vs context.

import type { Worker } from "./worker.ts";
import type { ProcScan } from "../proctree.ts";
import type { WorkerKind } from "../provenance.ts";

export type WorkerId = string;
/** One mounted tool, as pushed to a repl and served by the bridge. */
export interface ToolSpec {
  server: string;
  name: string;
  description?: string;
  // deno-lint-ignore no-explicit-any
  inputSchema?: any;
  /** What a call returns, rendered by `help` as `returns:` — the MCP result shape, for a server's tool. */
  returns?: string;
}

/**
 * ONE stdin worker — a shell command or a sub-agent — as its owner's repls are told about it.
 *
 * The list of these is pushed with the tool catalogue (`Rollout.refreshCatalogue`), because a shell
 * worker and a sub-agent are AGENT-level exactly the way an MCP server is: the process outlives the repl
 * that started it, the name is unique across the agent, the slot is the agent's, and its output and exit
 * notice reach the agent. Only the HANDLE used to be repl-local, which made a live worker of mine
 * unaddressable from any other repl of mine (`tracking:agent-level-apps`).
 *
 * There is no tool SPEC here because there is nothing to sign: a stdin worker's surface is `stdin` and
 * `status`, the same two members for every one of them. What a repl cannot derive is exactly these four
 * fields — the name it is addressed by, the accounting key the two per-target bridge routes take, which
 * kind it is (`help(workers)` names it), and where its output goes.
 */
export interface WorkerInfo {
  name: string;
  kind: "shell" | "agent";
  /** The harness's accounting key (`w-3`). The agent never sees it: the NAME is the address. */
  id: WorkerId;
  logDir: string;
}

export type Progress = () => void;

/**
 * The MCP layer, as the rest of the harness sees it — installed by `Session`, which owns the
 * connections and composes a server's environment.
 *
 * An indirection rather than an import, so neither `bridge.ts` nor `worker.ts` has to know what an
 * MCP server is: the bridge routes and authenticates, a worker knows only that it holds some and what
 * they cost. Unset — a `Rollout` built with no `Session`, which is most of the suite — means the
 * `/mcp/*` routes refuse and a worker holds nothing.
 *
 * `owner` is the agent whose repl asked, and it is the KEY to everything per-agent: its registry, its
 * log folder, its notifications, and the budget slot the server costs. Optional because 16 test call
 * sites mount with no owner at all; those are attributed to the ROOT (decided 2026-09-22), or to
 * nobody when there is no root yet.
 */
export interface McpLayer {
  mount(name: string, spec?: unknown, owner?: Worker): Promise<ToolSpec[]>;
  unmount(name: string, owner?: Worker): Promise<boolean>;
  /**
   * Where a mounted server's stderr goes, for the repl to report in `help(workers.<name>)`.
   *
   * OPTIONAL, and that is deliberate: a `Rollout` used with no `Session` has no folder layout to answer
   * from, and the 16 ownerless test mounts must keep working. Undefined means "nobody named one", which
   * is what the repl then says rather than inventing a path — the failure this exists to prevent is an
   * agent constructing a run-folder path by hand.
   */
  logDir?(name: string, owner?: Worker): string | undefined;
  /** How many servers this worker holds. One process each, charged like a repl. */
  count(owner: Worker): number;
  /**
   * One server's state, for `workers.<name>.status()`: `running`, or how its process ended on its own
   * (`exited`/`failed`). Undefined when this owner holds no server by that name — the bridge answers
   * `stopped` then, since a record is dropped only by a stop. Optional for the same reason `logDir` is.
   */
  status?(name: string, owner?: Worker): "running" | "exited" | "failed" | undefined;
  /** Close every server this worker mounted — a server dies with its owner. `scan` is the teardown's
   * shared `ps` snapshot when there is one (`loom/proctree.ts`); without it each close takes its own. */
  closeAll(owner: Worker, scan?: ProcScan): Promise<void>;
}

/**
 * One app's assets, as its MCP hands them OVER: a file name relative to the app's own root, and its
 * contents. Not a path anywhere — loomd HOLDS the bytes (`tracking:apps-register-themselves` ruling 1),
 * which is what makes the page and the server behind it one unit instead of two things that drift.
 *
 * A plain string is UTF-8 text, which is the whole of what a v1 app is (three small files, 7.7 KB and
 * 10.9 KB measured for the two shipped examples). `{base64}` is the escape hatch for a png or a font, so
 * a binary asset needs no second call direction — but see the cap: a big one belongs behind the
 * pull-on-demand follow-on, not in a JSON body.
 */
export type AppAssets = Record<string, string | { base64: string }>;

/** What an app hands over to become visible: its NAME and its bytes, and nothing about where it lives. */
export interface AppRegistration {
  name: string;
  files: AppAssets;
  /**
   * REVEAL: put this app in front of the human NOW, in the panel, without waiting for a click.
   *
   * OFF BY DEFAULT and set per REGISTRATION, which is the whole design: loomd cannot tell "the human asked
   * for this" from "the agent decided to push state" — a board app registers on every move — so the only
   * place that knows is the app, at the moment it acts on a request. The file viewer sets it on every
   * `show({path})`, because that call IS the human asking. `app_mcp.ts` (every agent-built app and both
   * examples) sets it on its FIRST registration only -- starting an app is asking to see it, and since
   * 2026-10-20 the exception (`--no-reveal`) is deleted, so a start ALWAYS asks -- and on
   * `publish({reveal: true})`; never on a plain publish or a `--watch` cycle.
   */
  reveal?: boolean;
  /**
   * THE LABEL THE TAB SHOWS, instead of the name — display only. The NAME stays the id and the URL, so
   * renaming an app is re-registering under the SAME name with a new title: same URL, and an open panel is
   * not reloaded when the bytes did not change (loomd/registered.ts). Trimmed, at most 64 characters
   * (MAX_APP_TITLE), refused if it is not a string; absent or blank means the tab shows the name.
   */
  title?: string;
}

/**
 * What comes BACK — every fact the app could not have known, which is the whole point of registering
 * rather than being told a port and an id (`--loomd-addr`, refused).
 */
export interface AppRegistered {
  /** The name as registered, which is what a human reads. */
  name: string;
  /**
   * The URL segment this registration is served under: the name, or `name@<agent>` when the app belongs
   * to a sub-agent. Two agents may register one NAME (ruling 4) and neither may serve the other's bytes,
   * so the served id carries the agent when the owner is not the root.
   */
  id: string;
  /** The title as loomd stored it (trimmed), when there is one. */
  title?: string;
  /** Bumped on every re-registration that is not a pure rename, so a page can tell NEW ASSETS from a
   * reconnect. The same bytes under a new title keep it (loomd/registered.ts). */
  version: number;
  /** The page, absolute. */
  url: string;
  /** The player socket, absolute, WITHOUT the credential. */
  socket: string;
  /** The player credential, minted per registration and gone with it. */
  player: string;
}

/**
 * WHO is registering — established by the bridge from the token the call carried, never a field the
 * caller could get wrong or lie about. `worker`/`agent` is the owning agent (the one whose tab it is and
 * whose notifications already reach it); `server` is the MCP server the call came from, which is what a
 * registration's LIFETIME is keyed to (ruling 2: the app goes when its MCP stops).
 */
export interface AppCaller {
  worker: string;
  agent: string;
  /** Whether that worker is the run's root agent — the one case whose apps are served under a bare name. */
  root: boolean;
  server?: string;
}

/**
 * ONE MESSAGE ARRIVING, as the session's own queue saw it - the whole of what a notification is decided from.
 *
 * `busy` IS THE TREE'S OWN "is anything running", READ AT THE ARRIVAL AND NOT LATER: `Session.busy` - the same
 * predicate `Observation.busy` carries - is a turn in flight (`running` or `thinking`), and false is a session
 * with nothing in flight: `finished` when its status is `idle`, `parked` when the last turn failed. IT HAS TO
 * BE READ HERE because the message is what starts the turn: 250ms later the agent is `thinking` and the answer
 * would be about the turn the message caused.
 *
 * `from`/`kind` ARE THE SENDER, and they are what makes the owner's one exclusion decidable: a message the
 * person typed in the panel arrives as `kind: "input"` from `user`, and nobody needs to be told about their
 * own sentence.
 */
export interface MessageArrival {
  readonly at: number;
  /** `user`, or the id of the worker that spoke. */
  readonly from: string;
  readonly kind: "input" | "output" | "handoff";
  /** For an `output`: which of the agent's own things spoke - a repl, a shell worker, an MCP server. */
  readonly source?: "repl" | "shell" | "mcp";
  /** A turn in flight at the instant it landed (`Session.busy`). */
  readonly busy: boolean;
}

/**
 * What a run that can PUBLISH a UI installs on the bridge. Exactly the shape `McpLayer` has and for the
 * same reason: the bridge routes and authenticates, and something else owns the state.
 *
 * loomd installs one (it has a browser, a port and a page); a terminal session does not, and the routes
 * then REFUSE. That refusal is the answer to "how does a terminal session publish a UI" — it does not.
 */
export interface AppLayer {
  register(reg: AppRegistration, who: AppCaller): Promise<AppRegistered>;
  /** Drop ONE app of the caller's by name. `false` means it held none, which a retry must not pay for. */
  unregister(name: string, who: AppCaller): Promise<boolean>;
  /** Everything ONE MCP server registered, dropped because that server is gone (ruling 2). */
  serverGone(who: AppCaller): Promise<number>;
  /**
   * A MESSAGE LANDED ON THE SESSION'S OWN QUEUE, AS IT LANDED - the arrival itself, not a reading of the
   * conversation afterwards (card t20261101-022930-f840: loomd's `askWaiting` asked "is the NEWEST
   * transcript entry a report", and a report ARRIVES AS A MESSAGE THAT STARTS A TURN, so the agent's own
   * entry always followed it and the answer was false every time).
   *
   * IT CARRIES NO OPINION, ONLY THE ARRIVAL: who sent it, what kind of message it was, and whether anything
   * was running at that instant. Waking somebody for it - and for which of them - is the layer's question,
   * and a terminal run has no layer and asks nobody.
   *
   * SYNCHRONOUS, AND IT MUST NOT DELAY OR BREAK THE MESSAGE: the message is already on the queue by the time
   * this returns, and the queue's own push is what wakes the agent.
   */
  arrived?(m: MessageArrival): void;
}

/**
 * ONE axis: what is this worker doing, and can it progress without me.
 *
 * `running`  — acting, with no provider call open: a promoted exec of my own, a queued message, or
 *              a turn between two calls.
 * `thinking` — a provider call is in flight. A narrower `running`, kept because "18 minutes into a
 *              provider call" and "wedged" look identical without it, and it SHADOWS `running` when
 *              both could apply — a repl still busy beside an open call has been promoted, so it is
 *              not what the turn is waiting on, and it is reported by its own count ("N mid-exec")
 *              rather than by this word (`AgentWorker.thinking`).
 * `waiting`  — parked in a `wait()` of its own asking. Not working, not stopped, and it can be
 *              woken by a message or its own repl answering.
 * `parked`   — I stopped producing, but a descendant is still working.
 * `idle`     — I stopped producing AND my whole subtree has too: nothing progresses
 *              without new input. This is the reapable, rollout-ending one.
 * The terminal three are the ones a reader has to ask about. Only the terminal state is stored; the rest are
 * derived, so there
 * is no state machine to keep in sync.
 *
 * There used to be a second `activity` axis (`thinking` | `executing` | undefined) reported beside
 * this one, and keeping two vocabularies for one question is what let them disagree: over the 30
 * combinations of (status, activity, busy) the CLI row and `describe()` gave different answers for
 * the same worker 18 times. `executing` is gone because it added nothing — work of any kind is
 * `running`, and the predicate that reported `executing` is the same `hasLiveWork` that already
 * routes a live exec to `running`. `thinking` survives as a lifecycle state because it answers the
 * lifecycle question differently from `running`: it says the only thing outstanding is the model.
 *
 * NOT every worker can reach every state. A `ShellWorker` is `running` until it is terminal — it
 * never hands off, so `parked`/`idle` are unreachable, it has no provider call to be `thinking` in,
 * and it cannot ask to `wait`. That is a property of the subclass, not a second enum.
 */
/**
 * THE STATES A WORKER CAN BE IN, as the two groups that matter to every reader of a status: something to
 * do, or GONE. Derived from the groups, which is what keeps "the last three are terminal" true by
 * construction rather than by a reader counting: the three terminal names were also written out by hand
 * in `session.ts` (the type of an exit notice) and in `repl/js_repl.ts` (the test for "is this worker
 * gone, so a start over it would be wrong"), so a rename or a fourth group member was three edits with
 * nothing failing if one was missed.
 */
export const LIVE_STATUSES = ["running", "thinking", "waiting", "parked", "idle"] as const;

/** The terminal three: a worker in one of these is gone, and its record is what `stopWorker` drops. */
export const TERMINAL_STATUSES = ["exited", "failed", "stopped"] as const;

/** One terminal status. Derived from the list, so the type and the list cannot disagree. */
export type TerminalStatus = (typeof TERMINAL_STATUSES)[number];

/** Every state a worker's row can be in. */
export type WorkerStatus = (typeof LIVE_STATUSES)[number] | (typeof TERMINAL_STATUSES)[number];

export type ContentBlock =
  | { type: "text"; text: string }
  // `path` lets a buffer name an image it declined to inline (see OutputBuffer).
  | { type: "image"; media_type: string; data: string; path?: string }
  /**
   * A DOCUMENT — a PDF and friends, which models read natively and which is NOT an image.
   *
   * Separate from `image` because the wire formats are different and conflating them is what broke:
   * a PDF sent as `image/png` reached Bedrock and came back `Could not process image` (2026-09-18).
   * Bedrock wants `document: { format, name, source: { bytes } }` where format is one of
   * pdf/csv/doc/docx/xls/xlsx/html/txt/md; Anthropic and OpenAI take a base64 document part.
   *
   * `name` is required by Bedrock and must be non-empty, so it is not optional here.
   */
  | {
    type: "document";
    media_type: string;
    format: string;
    name: string;
    data: string;
    path?: string;
  };

/** The fields every message carries, whichever direction it goes. */
interface Common {
  from: WorkerId | "user";
  name: string; // human-readable, for legible injection into a transcript
  at: number;
}

/**
 * Upward: output + why I stopped, in ONE message.
 *
 * `status` is the sender's WorkerStatus **snapshotted at flush** — not a second
 * vocabulary, and not read live at render time: a transcript has to render the same
 * way forever, and a child revived after flushing must not rewrite its own history.
 */
export type Handoff = Common & {
  kind: "handoff";
  blocks: ContentBlock[];
  status: WorkerStatus;
  code?: number;
  /**
   * WHICH kind of worker stopped, so the header names the real speaker.
   *
   * A handoff had exactly one possible sender while `AgentWorker` was the only kind, and `render`
   * hard-coded `[loom] agent:`. `ShellWorker` (2026-09-11) broke that silently: a shell exiting read as
   * `[loom] agent:ticker exited`, and the test I wrote for it asserted the wrong label without either of
   * us noticing.
   *
   * `mcp` is the third sender and not a `WorkerKind`: an MCP server is a connection the Session holds,
   * not a `Worker`, so it never describes itself or owns a queue — but when its process ends it says so
   * in this same shape (`Session.#serverExited`), because an ending is one kind of news whoever ended.
   */
  worker: WorkerKind | "mcp";
  /**
   * The HARNESS notices among `blocks` — a provider error, an interrupt, a crash, images not inlined —
   * each also present in `blocks` as text, since that is how the parent MODEL reads them.
   *
   * Here as a field so a front end can show loom's voice without reading it off the text: the TUI used to
   * dim every line of a root handoff that started `[loom]`, which included any line of the agent's own
   * reply that did. Absent when there were none. See `OutputBuffer.notice` and `../provenance.ts`.
   */
  notices?: string[];
};

/**
 * Downward: an instruction — text, and optionally the attachments that ride with it.
 *
 * `blocks` exists for the same reason `Output.blocks` does: an instruction can carry a picture ("match
 * this mockup"), and a string cannot. They are already built — through `imageBlock` in `../blocks.ts`,
 * by whoever accepted the send — so a transcript renders the same way forever, whatever happens to the
 * file afterwards.
 */
type Input = Common & { kind: "input"; text: string; blocks?: ContentBlock[] };

/**
 * Self to self: my own code speaking to me. What a PROMOTED exec's returned value arrives as: the
 * call that asked for it was already answered, so the value has no tool result left to ride in.
 *
 * It is a third kind because it claims neither of the other two things: nothing has
 * stopped producing (a handoff's claim) and nobody is instructing anyone (an input's).
 * `name` is the SESSION it came from, so a message that lands turns later can still be
 * tied to the exec that produced it.
 */
type Output = Common & {
  kind: "output";
  blocks: ContentBlock[];
  /**
   * WHICH of my own things is speaking — a `repl` exec's value, a `process` I started, or an `mcp`
   * server I mounted pushing a NOTIFICATION at me (nobody asked; that is the point).
   *
   * Explicit rather than defaulted, because it decides the message header (`[loom] repl:default` vs
   * `[loom] shell:cron`) and a header that lies about the speaker is worse than one that is verbose.
   * There are two because a process worker exists again (2026-09-11); until then `repl` was the only
   * possible source and `render` hard-coded it.
   */
  source: "repl" | "shell" | "mcp";
};

/** What `push()` accepts — everything but the seq, which the receiving queue owns. */
// Named for what distinguishes it from `Message` — the missing `seq` — not for a
// direction. It used to be `Outgoing`, which was wrong once there were three kinds going
// three different ways: a handoff up, an input down, an output to itself.
export type Unstamped = Handoff | Input | Output;

/**
 * A queued message. `seq` is assigned by the RECEIVING queue, so a worker's inbox
 * has a total order. Defined as Unstamped + seq (rather than Unstamped as Omit of
 * this) because Omit over a union collapses it to the keys they share.
 */
export type Message = Unstamped & { seq: number };
