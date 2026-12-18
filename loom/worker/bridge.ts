// ToolBridge — the localhost endpoint every Repl calls back into. Two jobs:
//
//  1. Tools. The catalogue lives HERE, never in the system prompt, so mounting a
//     server leaves the request prefix byte-identical and the provider's prefix
//     cache warm (loom-design §2b).
//  2. The worker surface: spawn and purge, plus the per-target routes (status, stdin). Only an AGENT
//     calls them: a shell worker has no loom surface at all, though it can be the TARGET of one
//     (`/worker/stdin` writes its pipe).
//
// There is no /attach: an image reaches context as a returned `read(path)` Attachment, and the Repl reads and
// encodes the file harness-side, so image bytes never cross this wire.
//
//  3. THE REPL CHANNEL: `/repl/connect`, the WebSocket each repl child's requests and events travel on
//     (`../repl/channel.ts`), so none of them share an fd a grandchild inherits
//     (tracking:repl-protocol-shares-stdio). It has credentials of its own — one per repl, one-shot.
//
// Token-guarded PER WORKER, because every /worker/* call needs to know who asked:
// spawn needs a parent, and only an agent may spawn or be sent input.
import type { AppAssets, AppCaller, AppLayer, ContentBlock, McpLayer, ToolSpec } from "./types.ts";
import type { Worker } from "./worker.ts";
import { ShellWorker } from "./shell.ts";
import { docSpecs } from "./docspec.ts";
import { inputOf } from "../blocks.ts";
import { publishChannels, ReplChannels, withdrawChannels } from "../repl/channel.ts";

/**
 * Why a worker did not resolve.
 *
 * It carried a second case until 2026-09-22: `workers.subagent` resolved to a HANDLE, and
 * `workers.get` took the id STRING, so passing the spawn RESULT produced `no such worker:
 * [object Object]` — a mistake I made writing a test, which was a fair sign an agent would too. Both
 * halves of it are gone with the rename: a mount returns the SURFACE it created, never an object to
 * pass on, and the address an agent holds is the NAME it chose. The id below is the repl's own
 * accounting key, so reaching this at all means a record the repl kept outlived the worker.
 */
function noSuchWorker(id: unknown): string {
  return `no such worker: ${id}`;
}

// deno-lint-ignore no-explicit-any
type ToolFn = (args: Record<string, any>, positional: any[]) => unknown | Promise<unknown>;

export interface MountedTool extends ToolSpec {
  fn: ToolFn;
}

/**
 * One MCP tool call made from repl code, as the bridge saw it — what `ToolBridge.onToolCall` is told, once
 * when the call starts and once when it ends. These calls happen INSIDE a `repl_run` and so are in no
 * transcript; a front end that wants them (`loom acp` streams them and records them in its ATIF) has only
 * this. Observation only: the call is made the same way whether anyone listens.
 */
export interface ToolCallEvent {
  phase: "start" | "end";
  /** Unique per bridge, the same in both phases. */
  id: string;
  worker: { id: string; name: string; parent?: string };
  server: string;
  name: string;
  kwargs: Record<string, unknown>;
  positional: unknown[];
  at: number;
  /** End only. */
  ms?: number;
  ok?: boolean;
  result?: unknown;
  error?: string;
}

export interface SpawnRequest {
  name?: string;
  dir?: string;
  /** What the sub-agent is asked to do — its whole prompt. */
  task?: string;
  /**
   * Attachments that ride with `task`. Built HERE, by the bridge, from the parts the caller sent and the
   * caller's own grants — never taken from the wire, which carries parts rather than blocks.
   */
  taskBlocks?: ContentBlock[];
  /** `"agent"` (the default) or `"shell"`. Two verbs, one route: both reserve a name and a slot in
   * the process budget, and the only thing that differs is what gets constructed. */
  kind?: "agent" | "shell";
  /** A process worker's command LINE. Ignored for an agent, which has a `task`. */
  cmd?: string;
  opts?: Record<string, unknown>;
}

export interface BridgeHost {
  spawn(req: SpawnRequest, parent: Worker): Promise<Worker>;
  get(id: string): Worker | undefined;
  /**
   * The LIVE worker holding this name, anywhere in the run.
   *
   * A DIAGNOSTIC, never the lookup that acts: `/worker/purge` resolves a name against the CALLER's own
   * children, and this only decides the wording when that found nothing — the same shape
   * `Session.#unmountServer` uses for a server another agent holds. A name is unique among living
   * workers (`Rollout.spawn` refuses a clash), so at most one can answer.
   */
  named(name: string): Worker | undefined;
  /** Kill a worker AND forget its record; with no id, sweep terminal records. */
  purge(target: Worker): Promise<number>;
}

/**
 * The owner key for tools nobody mounted: `bridge.mount(server, tools)` with no owner at all, which is
 * how the harness and the test fixtures insert a namespace with no process behind it, and an MCP mount
 * that happened before the root existed.
 *
 * They belong to no agent, so they cannot be scoped to one and every agent sees them. That is not a hole
 * in the per-agent registry: an agent's own mount ALWAYS has an owner (`Session` falls back to the root),
 * so nothing reachable from agent code lands here. Parenthesised because no `WorkerId` (`w-1`, `w-2`, …)
 * can collide with it.
 */
export const UNOWNED = "(harness)";

/**
 * Why an app cannot be registered in this run, spelled ONCE and in full.
 *
 * It is the answer to the question `--loombot-addr` was proposed for: a terminal session has no browser,
 * no page and nothing holding assets, so there is no address to pass it and no UI for it to publish. A
 * run WITH a UI is one loombot opened, and loombot installs the layer when it opens the session
 * (`loombot/registry.ts`). Refused with 409 — understood, and declined because of what this run IS.
 */
export const NO_APP_LAYER =
  "no app layer in this run: nothing here can serve a UI. An app registers with loombot, which holds the " +
  "assets and serves the page, and this session was not opened by one — so there is no browser for an " +
  "app to appear in. Run the workspace under loombot and start this server again.";

export class ToolBridge {
  /**
   * owner → server → tool name → impl. Three levels because a server is OWNED: two agents may each hold
   * a `tally` and the pair (owner, name) is what identifies one. Keyed by owner rather than filtered by
   * it so that dispatch cannot reach another agent's server by construction — there is no ownership check
   * anywhere below, because there is nothing else to find.
   */
  readonly servers = new Map<string, Map<string, Map<string, MountedTool>>>();
  #tokens = new Map<string, Worker>();
  /**
   * Tokens held by an MCP SERVER, and what they add: the same identity as its owner, plus WHICH server.
   *
   * A server needs a credential at all so that a loom app can register its UI (`AppLayer`), and it could
   * have been handed the owner's own token — two lines, and what the design brief proposed. This map is
   * that idea plus the one thing it could not do: a REGISTRATION HAS TO DIE WITH ITS SERVER (ruling 2),
   * and the owner token says only "some server of this agent", so an agent holding two app MCPs would
   * have one stop drop both. Keying the token to the connection answers "which one" for free.
   *
   * It is also NARROWER than the owner token, which is the second reason to keep it separate: this
   * credential reaches `/app/*` and nothing else (see `#handle`), so an MCP server still cannot spawn a
   * sub-agent or call another server's tools. The widening the brief accepted — every MCP server able to
   * do whatever its agent may do — is not in this build.
   */
  #mcpTokens = new Map<string, { worker: Worker; server: string }>();
  #server?: Deno.HttpServer;
  port = 0;
  /** Every repl's protocol channel — see (3) at the top of this file. */
  readonly repls = new ReplChannels();

  constructor(private host: BridgeHost) {}

  /** An OBSERVER of every MCP tool call routed here (see `ToolCallEvent`). A throw in it is ignored: watching a
   * call must never be what fails it. */
  onToolCall?: (e: ToolCallEvent) => void;
  #calls = 0;

  #tell(e: ToolCallEvent): void {
    try {
      this.onToolCall?.(e);
    } catch { /* an observer cannot fail the call */ }
  }

  start(): this {
    this.#server = Deno.serve(
      { hostname: "127.0.0.1", port: 0, onListen: () => {} },
      (req) => this.#handle(req),
    );
    this.port = (this.#server.addr as Deno.NetAddr).port;
    // Published by URL because a `Repl` is told the URL and nothing else (`ReplOptions.bridgeUrl`).
    publishChannels(this.url, this.repls);
    return this;
  }

  get url(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  register(worker: Worker): void {
    this.#tokens.set(worker.token, worker);
  }

  /** A credential for ONE MCP server of `worker`, minted by `Session.#mountServer` and injected into
   * that server's environment. Forgotten when the connection closes, so a killed server's token is not
   * a way back in. */
  registerMcp(token: string, worker: Worker, server: string): void {
    this.#mcpTokens.set(token, { worker, server });
  }

  /** The other half: a token nobody holds any more. Called from both close paths. */
  forgetMcp(token: string): void {
    this.#mcpTokens.delete(token);
  }

  mount(server: string, tools: MountedTool[], owner: string = UNOWNED): void {
    const mine = this.servers.get(owner) ?? new Map<string, Map<string, MountedTool>>();
    const ns = mine.get(server) ?? new Map<string, MountedTool>();
    for (const t of tools) ns.set(t.name, { ...t, server });
    mine.set(server, ns);
    this.servers.set(owner, mine);
  }

  /** Drop a whole namespace, from ONE owner. Returns whether there was one, so a caller can say "not
   * mounted" — and a name another agent holds is simply absent here. */
  unmount(server: string, owner: string = UNOWNED): boolean {
    this.#ended.get(owner)?.delete(server);
    const mine = this.servers.get(owner);
    if (!mine?.delete(server)) return false;
    if (mine.size === 0) this.servers.delete(owner);
    return true;
  }

  /** Servers whose process has ENDED, by owner then name, with how (`failed code=3`) — see `markEnded`. */
  readonly #ended = new Map<string, Map<string, string>>();

  /**
   * Record that one owner's server has ended, so the catalogue push says so (`ToolSpec.ended`) and
   * `help(workers)` lists it as ended rather than as a live `mcp`. Its tools stay mounted until the stop,
   * because the record does: a call to one answers with how it ended (`McpConnection.callTool`).
   */
  markEnded(server: string, owner: string = UNOWNED, how: string): void {
    const mine = this.#ended.get(owner) ?? new Map<string, string>();
    mine.set(server, how);
    this.#ended.set(owner, mine);
  }

  /**
   * How `/mcp/*` reaches the MCP layer, installed by `Session`.
   *
   * An INDIRECTION rather than an import, so `bridge.ts` still knows nothing about MCP: the bridge
   * routes and authenticates, the Session owns the connections and their lifetime. Unset — a Rollout
   * used on its own, as most tests do — means the routes refuse rather than throw.
   *
   * The SPECS, not the names, come back from `mount`: `startWorker.mcp` reports the signature of
   * everything it added, and a name cannot carry one. It also means the repl can seed its own catalogue
   * with real `inputSchema`s instead of stubs, so `help` right after a mount is not empty. See
   * `startReport` in `js_repl.ts`. The shape itself is `McpLayer` (`types.ts`), because a WORKER needs
   * two of its methods as well — what its servers cost, and how they die with it.
   */
  mcp?: McpLayer;

  /**
   * How `/app/*` reaches whatever can hold an app's UI — installed by `Session` from the run's options,
   * which in practice means loombot and nothing else.
   *
   * The same INDIRECTION as `mcp` above, for the same reason: the bridge routes and authenticates, and
   * the thing that holds the assets is not in this file's world at all. Unset is the ordinary state of a
   * terminal run and of every test that builds a bare `Rollout`, and it makes the routes refuse rather
   * than throw — see `NO_APP_LAYER`, which is the sentence a `--loombot-addr` flag would have replaced.
   */
  app?: AppLayer;

  /**
   * What gets pushed to ONE agent's repls so `help(workers)` can describe itself: that agent's own
   * servers, plus the unowned ones the harness inserted.
   *
   * It used to take no argument and every agent got every tool — the broadcast. A child was told it
   * could call servers whose pushes it would never receive, and could close one out from under its
   * parent. `Rollout.refreshCatalogue` is the other half of that deletion.
   */
  catalogue(owner: string = UNOWNED): ToolSpec[] {
    const out: ToolSpec[] = [];
    const keys = owner === UNOWNED ? [UNOWNED] : [owner, UNOWNED];
    for (const k of keys) {
      for (const [server, ns] of this.servers.get(k) ?? []) {
        const ended = this.#ended.get(k)?.get(server);
        for (const t of ns.values()) {
          out.push({
            server,
            ...(ended ? { ended } : {}),
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
            // An MCP tool's result shape and its precedence trap (`TOOL_RETURNS` in ../mcp.ts).
            ...(t.returns ? { returns: t.returns } : {}),
          });
        }
      }
    }
    return out;
  }

  async close(): Promise<void> {
    if (this.port) withdrawChannels(this.url);
    this.repls.close();
    await this.#server?.shutdown();
  }

  async #handle(req: Request): Promise<Response> {
    // A repl's channel carries its OWN credential, which is not a worker token and reaches nothing else.
    if (new URL(req.url).pathname === "/repl/connect") return this.repls.handle(req);
    // TWO KINDS OF CALLER, one header. A worker's own token is the repl's; an MCP server of that
    // worker gets its own (`#mcpTokens`), which resolves to the same identity and carries the server
    // name with it. Looked up in that order because only the second can name a server, and a token in
    // both maps is impossible — both are fresh UUIDs.
    const presented = req.headers.get("X-Loom-Token") ?? "";
    const asServer = this.#mcpTokens.get(presented);
    const caller = asServer?.worker ?? this.#tokens.get(presented);
    if (!caller) return Response.json({ ok: false, error: "unauthorized" }, { status: 403 });
    // A token is never unregistered, so a worker that has finished still authenticates. Its
    // repl is dead, which is why this is a backstop rather than a live path — but `spawn`
    // from a terminal parent would attach a child whose handoffs go to a queue nobody reads,
    // and `send` already refuses for exactly that reason.
    if (caller.terminal) {
      return Response.json({ ok: false, error: `${caller.id} is ${caller.status}` }, {
        status: 409,
      });
    }
    const path = new URL(req.url).pathname;
    // AN MCP SERVER'S TOKEN REACHES THE APP ROUTES AND NOTHING ELSE. It exists so a loom app can hand
    // over its UI; letting it call `/tool` or `/worker/spawn` as well would give every server the whole
    // of what its agent may do, which is a widening nobody has asked for and this build does not make.
    if (asServer && !path.startsWith("/app/")) {
      return Response.json({
        ok: false,
        error:
          `this is the credential of MCP server "${asServer.server}": it reaches /app/register and ` +
          `/app/unregister and nothing else. ${path} is the owning agent's to call, from its repl.`,
      }, { status: 403 });
    }
    let body: Record<string, unknown> = {};
    try {
      body = await req.json();
    } catch { /* empty body is fine */ }

    try {
      switch (path) {
        case "/tool":
          return Response.json(await this.#tool(body, caller));
        // Connecting an MCP server AT RUNTIME, so a skill can start the one it needs instead of every
        // server spawning at open whether used or not. The grant rules live in `Session`, not here —
        // this route only carries the request. An inline `command` needs `allowSh` there (spawning as
        // the HARNESS is wider than anything the repl can do by itself); mounting a declared server by
        // name does not. That check was documented HERE and in `js_repl.ts` for a while before it
        // existed anywhere, which is how a promised boundary came to be believed and unenforced.
        case "/mcp/mount": {
          if (!this.mcp) {
            return Response.json({ ok: false, error: "no mcp layer in this run" }, { status: 409 });
          }
          const name = String(body.name ?? "");
          const tools = await this.mcp.mount(name, body.spec, caller);
          // The log FOLDER travels with the mount, because `help(workers.<name>)` is where an agent now
          // reads it: `describe().logDir` went with the handle, and an agent left to construct a
          // run-folder path by hand gets it wrong. Absent for a layer that does not track one.
          return Response.json({ ok: true, tools, logDir: this.mcp.logDir?.(name, caller) });
        }
        // `workers.<name>.status()` for a SERVER. Answered by the layer that holds the connection; a name
        // this caller holds no server under reads `stopped`, because a record is only ever dropped by a
        // stop (an ended server's record stays until then).
        case "/mcp/status": {
          if (!this.mcp) {
            return Response.json({ ok: false, error: "no mcp layer in this run" }, { status: 409 });
          }
          const status = this.mcp.status?.(String(body.name ?? ""), caller) ?? "stopped";
          return Response.json({ ok: true, status });
        }
        case "/mcp/unmount": {
          if (!this.mcp) {
            return Response.json({ ok: false, error: "no mcp layer in this run" }, { status: 409 });
          }
          return Response.json({
            ok: true,
            was: await this.mcp.unmount(String(body.name ?? ""), caller),
          });
        }
        // AN APP HANDS OVER ITS UI. The two routes a loom app calls, and the reason it needs no port, no
        // workspace id and no credential path: everything it could not know comes back in the response,
        // and everything loombot needs to know about WHO is asking is `asServer`/`caller` above rather than
        // a field in the body. Same optional-layer shape as `/mcp/*`, same 409 when there is none.
        case "/app/register": {
          if (!this.app) return Response.json({ ok: false, error: NO_APP_LAYER }, { status: 409 });
          const reg = {
            name: String(body.name ?? ""),
            files: (body.files ?? {}) as AppAssets,
            // REVEAL, and === true rather than a cast: this is the one field of a registration that CHANGES
            // WHAT THE HUMAN'S SCREEN DOES, so anything that is not the literal flag — absent, a string, a
            // truthy accident — must read as "no". The default is off for every app that never says it.
            reveal: body.reveal === true,
            // THE TAB LABEL, passed through as sent: the layer is what checks it (checkTitle in
            // loombot/apps.ts) and refuses a non-string or an over-long one with a sentence.
            title: body.title as string | undefined,
          };
          // The layer THROWS on a bad name or a payload past the cap, and the catch below turns that into
          // `{ok: false, error}` — the app's own startup is where that has to surface (a tab that never
          // appears is the failure mode this refusal replaces).
          return Response.json({
            ok: true,
            ...await this.app.register(reg, this.#appCaller(caller, asServer)),
          });
        }
        case "/app/unregister": {
          if (!this.app) return Response.json({ ok: false, error: NO_APP_LAYER }, { status: 409 });
          return Response.json({
            ok: true,
            was: await this.app.unregister(
              String(body.name ?? ""),
              this.#appCaller(caller, asServer),
            ),
          });
        }
        // Specs for a module the repl is mounting, read from its SOURCE. Done here because it spawns
        // `deno doc`, and the repl must never be able to spawn `deno` — `deno run -A` is total escape,
        // so a scoped `--allow-run=deno` would be wider than `allowSh`, not narrower. The path is
        // scope-checked inside `docSpecs` against the caller's own workdir, since the harness has
        // `-A` and would otherwise read whatever it was handed.
        case "/doc":
          return Response.json({
            ok: true,
            specs: await docSpecs(String(body.path ?? ""), caller.workdir),
          });
        case "/worker/spawn":
          return Response.json(await this.#spawn(caller, body as unknown as SpawnRequest));
        case "/worker/purge": {
          // A NAME instead of an id, and it is the spelling agent code uses for a stdin worker: the
          // address an agent holds is the name it chose, and a repl that did not start the worker never
          // learned the id. Separate from the id branch below, because a name that resolves to nothing
          // must answer "nothing held it" rather than being read as no target at all.
          if (body.name !== undefined) return Response.json(await this.#purgeNamed(body, caller));
          // A TARGET IS REQUIRED. The no-target sweep was deleted with the agent verb that reached it
          // (`stopWorker(name)` always takes a name, `tracking:tools-and-workers-split`), and it freed
          // nothing but the record: `procSpent` counts live children only, so a finished worker already
          // holds no slot and no name. Nothing in the harness swept either, so keeping the branch would
          // have left an unowned mode of a route — which is the thing that decision was about.
          const target = body.id ? this.host.get(String(body.id)) : undefined;
          if (!target) {
            return Response.json({
              ok: false,
              error: body.id
                ? noSuchWorker(body.id)
                : "/worker/purge needs a name or an id: there is no sweep",
            });
          }
          if (target && !caller.subtree().includes(target)) {
            return Response.json({ ok: false, error: `worker ${target.id} is not yours` });
          }
          // The log FOLDERS, collected before the records go: purging drops the only pointer to what
          // the worker did, and the folders outlive it on disk — deliberately, since its work is
          // exactly why you would look. Returning a count alone made "purge then read its log"
          // impossible unless you had saved the path beforehand.
          //
          // Every folder in the subtree, not just the top one: a purged parent's folder CONTAINS its
          // children's, so the top alone would do — but naming each keeps the list what it says it is
          // (one entry per record dropped) rather than something the reader has to walk.
          const dropped = [target];
          const logs = dropped.flatMap((v) => v.subtree().map((w) => w.logDir));
          // The NAMES as well as the count, because the repl holds `workers.<name>` for each one and the
          // call has to leave that list honest: it forgets exactly what the harness dropped rather than
          // guessing which of its workers were terminal.
          const names = dropped.map((w) => w.name);
          return Response.json({ ok: true, purged: await this.host.purge(target), logs, names });
        }
        default:
          // Already a `Response`: these routes carry their own status, since an unknown path is a 404
          // and not an ordinary declined request.
          return this.#handleRoute(path, caller, body);
      }
    } catch (e) {
      return Response.json({ ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  }

  /**
   * Identity for the app layer, ASSEMBLED HERE so nothing downstream has to trust a request field.
   *
   * `root` travels because it decides the URL segment (a root's app is served under its bare name, a
   * sub-agent's under `name@<agent>`), and a worker with no parent is the root — the same test
   * `#purgeNamed` uses to say "the run's own root".
   */
  #appCaller(caller: Worker, asServer?: { server: string }): AppCaller {
    return {
      worker: caller.id,
      agent: caller.name,
      root: !caller.parent,
      server: asServer?.server,
    };
  }

  /** THE CALLER's own tools, and the unowned ones. A server another agent mounted is not reachable
   * here at all, which is what makes the per-agent catalogue a boundary rather than a display choice. */
  async #tool(body: Record<string, unknown>, caller: Worker): Promise<unknown> {
    const server = String(body.server ?? "");
    const name = String(body.name ?? "");
    const tool = this.servers.get(caller.id)?.get(server)?.get(name) ??
      this.servers.get(UNOWNED)?.get(server)?.get(name);
    if (!tool) return { ok: false, error: `no such tool: ${server}.${name}` };
    const kwargs = (body.kwargs ?? {}) as Record<string, unknown>;
    const positional = (body.args ?? []) as unknown[];
    if (!this.onToolCall) return { ok: true, result: await tool.fn(kwargs, positional) };
    const base = {
      id: `mcp-${++this.#calls}`,
      worker: {
        id: caller.id,
        name: caller.name,
        ...(caller.parent ? { parent: caller.parent.id } : {}),
      },
      server,
      name,
      kwargs,
      positional,
    };
    const at = Date.now();
    this.#tell({ ...base, phase: "start", at });
    try {
      const result = await tool.fn(kwargs, positional);
      this.#tell({ ...base, phase: "end", at, ms: Date.now() - at, ok: true, result });
      return { ok: true, result };
    } catch (e) {
      this.#tell({
        ...base,
        phase: "end",
        at,
        ms: Date.now() - at,
        ok: false,
        error: e instanceof Error ? e.message : String(e),
      });
      throw e;
    }
  }

  /**
   * `stopWorker(name)` for a shell worker or a sub-agent, resolved HERE rather than in the repl.
   *
   * The whole point of the round trip: a repl's record of its agent's workers is a copy of something the
   * harness owns, and only the harness can tell the three cases apart — a worker of yours (whichever repl
   * started it, and whether or not this one has heard of it yet), one belonging to another AGENT, and a
   * name nothing anywhere holds. The old answer to the middle case was `false`, which reads as "already
   * gone" and taught the agent the name was free.
   *
   * The id is preferred when the caller has one and it is still a child of the caller, because a name can
   * be held by a terminal RECORD and a live worker at once — a name comes free when a worker finishes,
   * while its record stays until it is stopped by name. A stale id (another repl dropped it) falls back to
   * the name rather than failing, which is the case that used to answer `no such worker: w-7`.
   */
  async #purgeNamed(body: Record<string, unknown>, caller: Worker): Promise<unknown> {
    const name = String(body.name ?? "");
    const byId = body.id ? this.host.get(String(body.id)) : undefined;
    const target = byId && caller.children.includes(byId) ? byId : (
      caller.children.find((c) => !c.terminal && c.name === name) ??
        caller.children.find((c) => c.name === name)
    );
    if (!target) {
      const holder = this.host.named(name);
      if (holder === caller) {
        return {
          ok: false,
          error: `"${name}" is YOU (${caller.id}) — an agent does not stop itself. ` +
            `Your own ending is a handoff, and the agent that started you is the one that can stop you.`,
        };
      }
      if (holder) {
        const whose = holder.parent
          ? `another agent (${holder.parent.name})`
          : "the run's own root";
        const held = caller.children.map((c) => c.name);
        return {
          ok: false,
          error:
            `worker "${name}" is not yours: it belongs to ${whose}, and a worker is stopped by ` +
            `the agent that started it. You have: ${held.length ? held.join(", ") : "no workers"}.`,
        };
      }
      // A name NOBODY has is not an error, for the reason `Session.#unmountServer` states: dropping the
      // same name twice is what a retry does, and it must not cost a turn.
      return { ok: true, purged: 0, logs: [], names: [] };
    }
    const logs = target.subtree().map((w) => w.logDir);
    return {
      ok: true,
      purged: await this.host.purge(target),
      logs,
      names: [target.name],
    };
  }

  /** A send's parts as an input's text and blocks, against the CALLER's grants — see `inputOf`. */
  #input(
    caller: Worker,
    parts: unknown,
    what: string,
  ): { task: string; taskBlocks: ContentBlock[] } {
    const scope = caller.sendScope();
    if (!scope) throw new Error(`${what}: ${caller.name} has no repl to send from`);
    const { text, blocks } = inputOf(parts ?? [], scope, what);
    return { task: text, taskBlocks: blocks };
  }

  /** The id is the repl's accounting key; the `logDir` is what `help(workers.<name>)` reports, for the
   * reason given at `/mcp/mount`. Neither is a handle: the NAME the agent chose is the address. */
  async #spawn(caller: Worker, req: SpawnRequest): Promise<unknown> {
    // The task arrives as PARTS (text, and files read() into Attachments). Resolved before anything is reserved, so a
    // missing file or one past the cap fails the spawner's call and starts nothing.
    const { taskBlocks: _ignored, ...rest } = req;
    const w = await this.host.spawn(
      rest.kind === "shell"
        ? { ...rest, task: undefined }
        : { ...rest, ...this.#input(caller, rest.task, "startWorker.agent: the task") },
      caller,
    );
    // `runsOn`: a sub-agent's model and context budget, so the spawner's report says what it started.
    const runsOn = (w as { runsOn?: string }).runsOn;
    return { ok: true, id: w.id, logDir: w.logDir, ...(runsOn ? { runsOn } : {}) };
  }

  /**
   * The per-TARGET routes: everything whose body names another worker by id.
   *
   * Declared as a set because the PATH has to be validated before the id is, and a `switch` cannot
   * do that — it is the check itself. Previously this function looked the worker up first, so an
   * unknown path with no `id` in the body never reached the `default` branch at all: it returned
   * `no such worker: undefined` and the "no such route" message below was unreachable. Measured
   * through the bridge: `POST /does/not/exist {}` answered
   * `200 {"ok": false, "error": "no such worker: undefined"}`, which names the wrong mistake and,
   * being a 200, is also the wrong HTTP answer for a route that does not exist.
   */
  static readonly #TARGET_ROUTES = new Set([
    "/worker/status",
    "/worker/stdin",
  ]);

  /**
   * A `Response`, not a bare object, because an unknown route needs a STATUS as well as a message.
   * The rest of this class answers `ok: false` with 200 for an ordinary refusal — a tool that does
   * not exist, a worker that is not yours — and that is right: the request was understood and
   * declined. A path nobody serves is a different thing, and 404 is what says so.
   */
  #handleRoute(path: string, caller: Worker, body: Record<string, unknown>): Response {
    // THE PATH FIRST. An unknown route is not a question about a worker, so it must not be answered
    // by looking one up — that is what made this diagnostic name `id` when `path` was the mistake.
    if (!ToolBridge.#TARGET_ROUTES.has(path)) {
      return Response.json({ ok: false, error: `no such route: ${path}` }, { status: 404 });
    }
    const target = this.host.get(String(body.id ?? ""));
    if (!target) return Response.json({ ok: false, error: noSuchWorker(body.id) });
    // A worker may only inspect its own subtree.
    if (!caller.subtree().includes(target)) {
      return Response.json({ ok: false, error: `worker ${target.id} is not yours` });
    }
    switch (path) {
      case "/worker/status":
        return Response.json({ ok: true, status: target.status });
      case "/worker/stdin":
        // Two mechanisms behind one verb, because "send text to its input" is one intention: a process
        // gets bytes on its actual stdin pipe, an agent gets an `input` message in its queue. Dispatched
        // on the worker, not on a flag from the caller — the caller holds an id, not a kind.
        // Refused LOUDLY for a shell, naming its kind: an image on a pipe is bytes to a program that asked
        // for text, which is a different feature (the design doc's §4). The repl refuses first; this is the
        // same rule for a call that did not come through it.
        if (target instanceof ShellWorker) {
          const parts = Array.isArray(body.parts) ? body.parts : [];
          if (parts.some((p) => p?.type !== "text")) {
            return Response.json({
              ok: false,
              error:
                `workers.${target.name} is a SHELL worker — its stdin is a pipe of text to a program, ` +
                `so it cannot take an attachment. Send the path as text instead.`,
            });
          }
          target.write(parts.map((p) => String(p.text)).join(""));
        } else {
          try {
            const { task: text, taskBlocks: blocks } = this.#input(
              caller,
              body.parts,
              `workers.${target.name}.stdin`,
            );
            target.send(text, caller.id, caller.name, blocks);
          } catch (e) {
            return Response.json({ ok: false, error: e instanceof Error ? e.message : String(e) });
          }
        }
        return Response.json({ ok: true });
      default:
        // UNREACHABLE, and deliberately so: `#TARGET_ROUTES` is the guard, and this switch covers
        // every member of it. It stays as the compiler's proof that the two lists agree — adding a
        // path to the set without a case here lands you here rather than somewhere silent.
        return Response.json({ ok: false, error: `no such route: ${path}` }, { status: 404 });
    }
  }
}
