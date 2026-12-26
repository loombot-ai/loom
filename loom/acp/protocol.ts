// THE ACP WIRE, and nothing else: JSON-RPC 2.0 over newline-delimited stdio, the Agent Client Protocol's
// methods mapped onto a `Backend`, and the projection of a loom transcript into `session/update`s.
//
// PURE ON PURPOSE. Nothing here imports the harness: the agent loop, the prompt, the repl, the tools, the
// library, sub-agents and compaction are loom's own, reached through `Backend` (`./backend.ts`, which is a
// `Session` like the CLI's). So the protocol is testable with a fake backend (`tests/acp_protocol_test.ts`),
// and nothing about the agent forks for ACP — this file only says what crossed the wire.
//
// Spec: https://agentclientprotocol.com (protocol version 1). Shapes checked against the Python SDK
// `agent-client-protocol` 1.1.0, which is what Harbor's `acp_runner.py` speaks.
import type { ChatMessage } from "../providers/types.ts";
import type { McpServerSpec } from "../mcp.ts";
import { callResult, isHarness } from "../provenance.ts";

export const PROTOCOL_VERSION = 1;

/** JSON-RPC error codes the spec uses. */
export const RPC = {
  PARSE: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL: -32603,
  /** ACP's own code for a resource that does not exist — `session/load` of an id loom has no conversation for. */
  RESOURCE_NOT_FOUND: -32002,
} as const;

export class RpcError extends Error {
  constructor(readonly code: number, message: string, readonly data?: unknown) {
    super(message);
  }
}

// ---------------------------------------------------------------------------------------------------------
// MCP servers: ACP's shape -> loom's `McpServerSpec` (`../mcp.ts`) and the `startWorker.mcp` call that starts one

export interface AcpMcpServer {
  type?: "http" | "sse" | "stdio";
  name: string;
  command?: string;
  args?: string[];
  env?: { name: string; value: string }[];
  url?: string;
  headers?: { name: string; value: string }[];
}

/**
 * One ACP server as loom's `McpServerSpec` and the `startWorker.mcp` call that starts it the way an agent would
 * - so its value is the load report a self-mount gets - or the REASON it cannot be started. The call carries no
 * env or header VALUES: a client's are often credentials, so the harness adds them to the root's mount of that
 * server (`SessionOptions.clientServers`) and they never reach the transcript. A refusal is said in the opening,
 * by name, never sent as `startWorker.mcp("", "")`: loom speaks stdio and Streamable HTTP, and `initialize`
 * advertises `sse: false`.
 */
export function fromAcp(
  s: AcpMcpServer,
): { name: string; spec: McpServerSpec; call: string } | { name: string; refused: string } {
  const name = String(s?.name ?? "").trim();
  if (!name) return { name: "(unnamed)", refused: "an MCP server needs a name" };
  if (s.type === "sse") {
    return { name, refused: "the SSE transport is not spoken by loom (Streamable HTTP is)" };
  }
  const pairs = (xs?: { name: string; value: string }[]) =>
    Object.fromEntries((xs ?? []).map((p) => [String(p.name), String(p.value)]));
  const remote = s.type === "http" || Boolean(s.url && !s.command);
  if (remote && !s.url) return { name, refused: "an http server needs a url" };
  if (!remote && !s.command) return { name, refused: "a stdio server needs a command" };
  const spec: McpServerSpec = remote
    ? { url: s.url!, headers: pairs(s.headers) }
    : { command: s.command!, args: s.args ?? [], env: pairs(s.env) };
  const argv: unknown[] = [name, spec.url ?? spec.command];
  if (spec.args?.length) argv.push(spec.args);
  return { name, spec, call: `startWorker.mcp(${argv.map((x) => JSON.stringify(x)).join(", ")})` };
}

/**
 * THE OPENING'S MOUNTS, as `repl_run` bodies: ONE call that starts every server CONCURRENTLY and answers a short,
 * stable list in the client's order (each name, started or why not), keeping the outcomes in `__loomOpening`,
 * which the LAST of these calls deletes, so nothing of the opening outlives it in the model's repl; then one call per server loom tried to start, answering its load report - the very string `startWorker.mcp`
 * returned - or, for one that failed, the same `not started — <reason>` line as a VALUE. Not a throw: a thrown
 * error also arrives as a `[loom] repl:` message carrying a stack with this run's paths, AFTER the first message,
 * which would make the opening neither in one place nor the same bytes twice. Each result stays under the repl's output cap,
 * and a slow or dead server holds no other back.
 */
export function mountCalls(servers: ReturnType<typeof fromAcp>[]): string[] {
  if (!servers.length) return [];
  const started = servers.filter((s): s is Extract<typeof s, { call: string }> => "call" in s);
  const said = (s: (typeof servers)[number]) =>
    "refused" in s
      ? `  ${JSON.stringify(`${s.name}: ${notStarted(s.refused)}`)},`
      : `  ${JSON.stringify(s.name + ": ")} + (${HELD}[${started.indexOf(s)}].said ?? "started"),`;
  const summary = ["return [", ...servers.map(said), "];"];
  if (!started.length) return [summary.join("\n")];
  return [
    [
      // Held only for the opening's own calls, under a harness name, and deleted by the last of them.
      `globalThis.${HELD} = (await Promise.allSettled([`,
      ...started.map((s) => `  ${s.call},`),
      `])).map((r) => r.status === "fulfilled" ? { report: r.value } : { said: ${
        JSON.stringify(notStarted(""))
      } + (r.reason?.message ?? r.reason) });`,
      ...summary,
    ].join("\n"),
    ...started.map((_, i) =>
      [
        `const o = ${HELD}[${i}];`,
        ...(i === started.length - 1 ? [`delete globalThis.${HELD};`] : []),
        "return o.report ?? o.said;",
      ].join("\n")
    ),
  ];
}

/** The opening's one piece of repl state, named as the harness's and gone when the opening ends. */
const HELD = "__loomOpening";

/** How a server that did not start is said, in the summary and in its own report alike. */
const notStarted = (reason: string) => `not started — ${reason}`;

// ---------------------------------------------------------------------------------------------------------
// Models: ACP clients (and Harbor) name a model `provider/model`; loom's one-off spec is `provider:model`.

const KINDS = ["bedrock", "anthropic", "openai", "chatgpt", "scripted"];

/** `bedrock/us.anthropic.claude-sonnet-5-5` -> `bedrock:us.anthropic.claude-sonnet-5-5`; a loom spec or a
 * config entry name passes through unchanged. */
export function specOfModelValue(value: string): string {
  const v = value.trim();
  const slash = v.indexOf("/");
  if (!v.includes(":") && slash > 0 && KINDS.includes(v.slice(0, slash))) {
    return `${v.slice(0, slash)}:${v.slice(slash + 1)}`;
  }
  return v;
}

/** The inverse, for the value a config option ADVERTISES: Harbor matches `-m bedrock/X` against it. */
export function modelValueOfSpec(spec: string): string {
  const colon = spec.indexOf(":");
  if (colon > 0 && KINDS.includes(spec.slice(0, colon)) && !spec.includes("@")) {
    return `${spec.slice(0, colon)}/${spec.slice(colon + 1)}`;
  }
  return spec;
}

export function modelConfigOption(current: string, extra: string[] = []) {
  const values = [...new Set([current, ...extra].filter(Boolean))];
  return {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue: current,
    options: values.map((v) => ({ value: v, name: v })),
  };
}

// ---------------------------------------------------------------------------------------------------------
// The projection: what a loom transcript gained -> ACP session updates

export type Update = Record<string, unknown> & { sessionUpdate: string };

/** Who an update is about, when it is not the root: a sub-agent's calls carry it in `_meta.loom`. */
export interface AgentLabel {
  id: string;
  name: string;
  parentId?: string;
  /** The PARENT's tool call that was open when this agent was first seen — inferred, not recorded. */
  parentToolCallId?: string;
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((p) => {
      if (typeof p === "string") return p;
      if (p && typeof p === "object") {
        const o = p as Record<string, unknown>;
        if (o.type === "text" && typeof o.text === "string") return o.text;
        if (o.type === "image") return `[image ${o.path ?? o.media_type ?? ""}]`.replace(" ]", "]");
        if (o.type === "document") return `[document ${o.name ?? ""}]`;
      }
      return "";
    }).join("");
  }
  return "";
}

function parseArgs(fn: Record<string, unknown> | undefined): unknown {
  const a = fn?.arguments;
  if (typeof a !== "string") return a ?? {};
  try {
    return JSON.parse(a);
  } catch {
    return { raw: a };
  }
}

/** A loom tool call id, made unique across agents: two agents both number their calls `c1_0`. */
export function callIdOf(id: string, agent?: AgentLabel): string {
  return agent ? `${agent.id}/${id}` : id;
}

/**
 * The updates one batch of NEW transcript messages stands for. The root's prose is `agent_message_chunk`;
 * every `repl_run` / `repl_sh` (any tool) is a `tool_call` when the model asks for it and a
 * `tool_call_update` with its result when the result lands. A SUB-AGENT's calls are the same two updates
 * with `_meta.loom.agent` saying whose they are (a client that knows nothing of `_meta` still sees a
 * well-formed call); its prose is not sent, since a client would fold it into the root's reply.
 *
 * Messages a model reads but did not write — the user's prompt, a repl's promoted output, a child's
 * handoff — are not tool calls and are not projected.
 */
export function project(messages: ChatMessage[], agent?: AgentLabel): Update[] {
  const out: Update[] = [];
  const meta = agent
    ? {
      _meta: {
        loom: {
          agent: agent.name,
          agentId: agent.id,
          ...(agent.parentId ? { parentAgentId: agent.parentId } : {}),
          ...(agent.parentToolCallId ? { parentToolCallId: agent.parentToolCallId } : {}),
        },
      },
    }
    : {};
  for (const m of messages) {
    if (!m || typeof m !== "object") continue;
    if (m.role === "assistant") {
      const text = textOf(m.content);
      // The ROOT's prose is the reply; the harness's own turn (the opening) has calls and no reply.
      if (text && !agent && !isHarness(m)) {
        out.push({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
      }
      for (const tc of (m.tool_calls ?? []) as Record<string, unknown>[]) {
        const fn = tc.function as Record<string, unknown> | undefined;
        const name = String(fn?.name ?? tc.name ?? "tool");
        out.push({
          sessionUpdate: "tool_call",
          toolCallId: callIdOf(String(tc.id), agent),
          // `kind: "other"` so a client names the call by its TITLE — Harbor's converter takes the
          // function name from `kind` unless it is "other", and "execute" would hide repl_run vs repl_sh.
          title: agent ? `${agent.name}: ${name}` : name,
          kind: "other",
          status: "in_progress",
          rawInput: parseArgs(fn),
          ...meta,
        });
      }
    } else if (m.role === "tool") {
      const error = m.meta && typeof m.meta === "object"
        ? (m.meta as Record<string, unknown>).error
        : undefined;
      // A result the harness SUPPLIED for a call whose own never landed (`noResult`) is a failed call too.
      const failed = !!error || callResult([m], String(m.tool_call_id)) === "no-result";
      // A repl call that THREW has no value, so its content is empty and the error is in `meta.error` (the
      // model reads it on the meta line); the client is shown that error rather than an empty result.
      const text = textOf(m.content) || (failed ? String(error) : "");
      out.push({
        sessionUpdate: "tool_call_update",
        toolCallId: callIdOf(String(m.tool_call_id), agent),
        status: failed ? "failed" : "completed",
        // The result goes once, in `content` (what an ACP client shows): a client may read each JSON-RPC message as
        // one line under a fixed limit (asyncio's 64 KiB).
        content: [{ type: "content", content: { type: "text", text } }],
        ...meta,
      });
    }
  }
  return out;
}

/**
 * A STORED conversation as the updates `session/load` replays: every assistant message and tool result as `project`
 * sends it live — the harness's own included, so the opening's calls and their results ARE replayed, as the history
 * they are — plus the person's own lines as `user_message_chunk` (a live prompt is the client's, so it is never
 * echoed; a replay has to say it). A user-role message the harness wrote (`isHarness`: the opening's note, a
 * compaction notice) is the model's input and nobody's message, so it is not replayed.
 */
export function replay(messages: ChatMessage[]): Update[] {
  const out: Update[] = [];
  for (const m of messages) {
    if (!m || typeof m !== "object") continue;
    if (m.role === "user") {
      const text = isHarness(m) ? "" : textOf(m.content);
      if (text) out.push({ sessionUpdate: "user_message_chunk", content: { type: "text", text } });
    } else out.push(...project([m]));
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------
// The backend the server drives — `./backend.ts` is the real one, the tests carry a fake.

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cachedReadTokens: number;
  cachedWriteTokens: number;
}

export type StopReason = "end_turn" | "cancelled" | "refusal" | "max_tokens" | "max_turn_requests";

export interface Backend {
  newSession(p: { cwd: string; mcpServers: AcpMcpServer[] }): Promise<{
    sessionId: string;
    model: string;
  }>;
  /**
   * Open a STORED conversation under its own id (ACP `session/load`): its history, as the updates to replay.
   * Absent = not supported, and `initialize` says `loadSession: false`.
   */
  loadSession?(p: { sessionId: string; cwd: string; mcpServers: AcpMcpServer[] }): Promise<{
    model: string;
    history: Update[];
  }>;
  setModel(sessionId: string, value: string): Promise<void>;
  prompt(
    sessionId: string,
    text: string,
    emit: (u: Update) => void,
  ): Promise<{ stopReason: StopReason; usage?: Usage; meta?: Record<string, unknown> }>;
  cancel(sessionId: string): void;
  close(): Promise<void>;
}

export interface AgentInfo {
  name: string;
  version: string;
}

/** The ACP text of a prompt: text blocks verbatim, a resource as its text or its uri. */
export function promptText(blocks: unknown): string {
  if (!Array.isArray(blocks)) return "";
  return blocks.map((b) => {
    const o = (b ?? {}) as Record<string, unknown>;
    if (o.type === "text") return String(o.text ?? "");
    if (o.type === "resource_link") return `[${o.name ?? "resource"}](${o.uri ?? ""})`;
    if (o.type === "resource") {
      const r = (o.resource ?? {}) as Record<string, unknown>;
      return typeof r.text === "string" ? `${r.uri ?? ""}\n${r.text}` : String(r.uri ?? "");
    }
    return "";
  }).filter(Boolean).join("\n\n");
}

// ---------------------------------------------------------------------------------------------------------
// The server

type Msg = { jsonrpc?: string; id?: string | number | null; method?: string; params?: unknown };

export class AcpServer {
  #sessions = new Set<string>();
  /** Per session: the model chosen now, and the one it started on (which stays selectable). */
  #models = new Map<string, { current: string; start: string }>();
  #busy = new Set<string>();

  constructor(
    private readonly send: (msg: Record<string, unknown>) => void,
    private readonly backend: Backend,
    private readonly info: AgentInfo,
  ) {}

  /** One line off the wire. Never throws: every failure is a JSON-RPC error on the wire, or ignored for a
   * notification (which has no id to answer). Returns when the request it carried is ANSWERED — callers
   * must not await it before reading the next line, or a `session/cancel` could never overtake a prompt. */
  async line(text: string): Promise<void> {
    if (!text.trim()) return;
    let msg: Msg;
    try {
      msg = JSON.parse(text);
    } catch {
      this.send({ jsonrpc: "2.0", id: null, error: { code: RPC.PARSE, message: "parse error" } });
      return;
    }
    if (!msg || typeof msg !== "object" || typeof msg.method !== "string") {
      // A RESPONSE to something we asked (we ask nothing in this version) or junk: answer junk only.
      if (msg && typeof msg === "object" && ("result" in msg || "error" in msg)) return;
      this.send({
        jsonrpc: "2.0",
        id: (msg as Msg)?.id ?? null,
        error: { code: RPC.INVALID_REQUEST, message: "invalid request" },
      });
      return;
    }
    const isRequest = msg.id !== undefined && msg.id !== null;
    try {
      const result = await this.#dispatch(
        msg.method,
        (msg.params ?? {}) as Record<string, unknown>,
      );
      if (isRequest) this.send({ jsonrpc: "2.0", id: msg.id, result: result ?? {} });
    } catch (e) {
      if (!isRequest) return;
      const err = e instanceof RpcError
        ? { code: e.code, message: e.message, ...(e.data !== undefined ? { data: e.data } : {}) }
        : { code: RPC.INTERNAL, message: e instanceof Error ? e.message : String(e) };
      this.send({ jsonrpc: "2.0", id: msg.id, error: err });
    }
  }

  #session(p: Record<string, unknown>): string {
    const id = String(p.sessionId ?? "");
    if (!this.#sessions.has(id)) throw new RpcError(RPC.INVALID_PARAMS, `unknown session: ${id}`);
    return id;
  }

  async #dispatch(method: string, p: Record<string, unknown>): Promise<unknown> {
    switch (method) {
      case "initialize":
        return {
          protocolVersion: PROTOCOL_VERSION,
          agentCapabilities: {
            loadSession: typeof this.backend.loadSession === "function",
            promptCapabilities: { image: false, audio: false, embeddedContext: true },
            mcpCapabilities: { http: true, sse: false },
          },
          authMethods: [],
          agentInfo: { name: this.info.name, title: "loom", version: this.info.version },
        };
      case "authenticate":
        // No auth methods are advertised: credentials come from ~/.loom/pii.json, as for `loom` itself.
        return {};
      case "session/new": {
        const cwd = String(p.cwd ?? "");
        if (!cwd.startsWith("/")) {
          throw new RpcError(RPC.INVALID_PARAMS, "session/new: cwd must be an absolute path");
        }
        const servers = Array.isArray(p.mcpServers) ? p.mcpServers as AcpMcpServer[] : [];
        const s = await this.backend.newSession({ cwd, mcpServers: servers });
        this.#sessions.add(s.sessionId);
        const models = { current: s.model, start: s.model };
        this.#models.set(s.sessionId, models);
        return {
          sessionId: s.sessionId,
          configOptions: [modelConfigOption(models.current, [models.start])],
        };
      }
      case "session/load": {
        // THE SPEC'S ORDER: the whole history is streamed as `session/update`s, THEN the request is answered,
        // so a client that renders updates has the transcript before it sends the next prompt.
        if (!this.backend.loadSession) {
          throw new RpcError(RPC.METHOD_NOT_FOUND, "method not found: session/load");
        }
        const cwd = String(p.cwd ?? "");
        if (!cwd.startsWith("/")) {
          throw new RpcError(RPC.INVALID_PARAMS, "session/load: cwd must be an absolute path");
        }
        const sessionId = String(p.sessionId ?? "");
        if (this.#sessions.has(sessionId)) {
          throw new RpcError(RPC.INVALID_REQUEST, `session/load: ${sessionId} is already open`);
        }
        const servers = Array.isArray(p.mcpServers) ? p.mcpServers as AcpMcpServer[] : [];
        const s = await this.backend.loadSession({ sessionId, cwd, mcpServers: servers });
        for (const update of s.history) {
          this.send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update } });
        }
        this.#sessions.add(sessionId);
        const models = { current: s.model, start: s.model };
        this.#models.set(sessionId, models);
        return { configOptions: [modelConfigOption(models.current, [models.start])] };
      }
      case "session/set_config_option": {
        const id = this.#session(p);
        if (p.configId !== "model") {
          throw new RpcError(RPC.INVALID_PARAMS, `unknown config option: ${String(p.configId)}`);
        }
        const value = String(p.value ?? "");
        await this.backend.setModel(id, specOfModelValue(value));
        const m = this.#models.get(id)!;
        m.current = value;
        return { configOptions: [modelConfigOption(m.current, [m.start])] };
      }
      case "session/set_model": {
        // The older, still-unstable name for the same thing (`session/set_model {modelId}`).
        const id = this.#session(p);
        const value = String(p.modelId ?? "");
        await this.backend.setModel(id, specOfModelValue(value));
        this.#models.get(id)!.current = value;
        return {};
      }
      case "session/prompt": {
        const id = this.#session(p);
        if (this.#busy.has(id)) {
          throw new RpcError(RPC.INVALID_REQUEST, "a prompt is already running in this session");
        }
        this.#busy.add(id);
        try {
          const r = await this.backend.prompt(
            id,
            promptText(p.prompt),
            (update) =>
              this.send({
                jsonrpc: "2.0",
                method: "session/update",
                params: { sessionId: id, update },
              }),
          );
          return {
            stopReason: r.stopReason,
            ...(r.usage
              ? {
                usage: {
                  totalTokens: r.usage.inputTokens + r.usage.outputTokens,
                  inputTokens: r.usage.inputTokens,
                  outputTokens: r.usage.outputTokens,
                  cachedReadTokens: r.usage.cachedReadTokens,
                  cachedWriteTokens: r.usage.cachedWriteTokens,
                },
              }
              : {}),
            ...(r.meta ? { _meta: { loom: r.meta } } : {}),
          };
        } finally {
          this.#busy.delete(id);
        }
      }
      case "session/cancel": {
        const id = String(p.sessionId ?? "");
        if (this.#sessions.has(id)) this.backend.cancel(id);
        return undefined;
      }
      default:
        throw new RpcError(RPC.METHOD_NOT_FOUND, `method not found: ${method}`);
    }
  }
}
