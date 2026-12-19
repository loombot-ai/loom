// MCP servers, mounted into a ToolBridge so the agent reaches them as `tools.<server>.<tool>(...)`.
//
// The client is the official SDK's, because the alternative is a hand-rolled one: newline-delimited
// JSON-RPC 2.0 framing, an id→resolver map, per-call timeouts, and support for stdio and `tools/*` only.
// "It would add a dependency" does not answer that here: zod arrived for the tool schemas, and zod is the
// SDK's only substantial dep.
//
// What the swap bought, beyond deleting ~140 lines: **a remote server can be mounted at all.** A
// `url` speaks Streamable HTTP, where before loom could only spawn a local process. Protocol version
// negotiation, cancellation and the notification plumbing come with it.
//
// What stays here is the part no SDK can know: how a tool RESULT becomes something a loom agent can
// use — see `callTool`.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { type ToolBridge, UNOWNED } from "./worker/bridge.ts";
import { LogSink } from "./worker/output.ts";
import { TurnDeadlineError, withTurnDeadline } from "./providers/retry.ts";
import { decodeBase64 } from "@std/encoding/base64";
import type { OwnedGroup } from "./proctree.ts";
import { fromFileUrl, join } from "@std/path";
import { inheritableEnv } from "./repl/proc.ts";
import { StdioTransport } from "./mcp_stdio.ts";
import { ErrorCode } from "@modelcontextprotocol/sdk/types.js";

/**
 * One server from the standard `mcpServers` config shape.
 *
 * `command` and `url` are alternatives, not options: a local process or a remote endpoint. The agent
 * never writes this shape — `startWorker.mcp(name, command)` and its `https://` form build it — but the
 * client takes it whole, so a programmatic caller can pass `env`, `cwd` and `headers` too.
 */
export interface McpServerSpec {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  /**
   * THIS APP KEEPS DURABLE DATA, declared by whoever mounts it (2026-10-01).
   *
   * Set it and the harness makes `~/.loom/app-data/<name>` and passes it as `LOOM_APP_DATA_DIR`; omit it —
   * the common case — and the variable is ABSENT, which is how an app is told it keeps nothing across runs.
   * Per-run state needs no declaration at all: `TMPDIR` is already the run's own scratch directory.
   *
   * A FIELD ON THE SPEC because this is the LAST thing known before the child exists: a run cannot ask a
   * server where its own files should live, and an app's registration over the bridge arrives long after
   * its process was spawned with the environment it will read. `js_repl.ts` refuses it for a remote
   * server, whose directory this is not.
   */
  data?: boolean;
  /** A remote server, over Streamable HTTP. The deprecated HTTP+SSE transport is not spoken. */
  url?: string;
  headers?: Record<string, string>;
}

/**
 * How long a server gets to complete `initialize`.
 *
 * A real one answers at once — a local process on stdio, or one network round trip — so this bounds a
 * mistake rather than a slow server: a command that is not an MCP server, or an endpoint that accepts
 * and never replies. Both were unbounded or good as (60s and 417s+ measured), and both read as loom
 * hanging rather than as a bad argument.
 */
export const HANDSHAKE_MS = 15_000;

/**
 * How long a TOOL CALL may go with neither an answer nor a progress notification from the server.
 *
 * The SDK's own default (`DEFAULT_REQUEST_TIMEOUT_MSEC`), kept: a server that says nothing for a minute
 * still fails where it always did. What changed is that a `notifications/progress` restarts this clock,
 * so a tool that runs for minutes and REPORTS that it is working is no longer cut off at 60s.
 */
export const CALL_IDLE_MS = 60_000;

/**
 * The hard ceiling on one tool call, progress or not.
 *
 * Needed because progress resets the idle clock without limit: a server stuck in a loop that keeps
 * reporting progress would otherwise hold the call open forever. 30 minutes is far beyond any tool a
 * person waits on in one turn (a build, a query, a model call), and short enough that a runaway one ends
 * within the same sitting.
 */
export const CALL_TOTAL_MS = 30 * 60_000;

/**
 * How a stdio server's process ENDED on its own — nobody called `close()`.
 *
 * `exited` is a zero exit code; anything else — a non-zero code, or a signal — is `failed`, the same split
 * a shell worker makes (`ShellWorker`: `status.success ? "exited" : "failed"`), read off the same
 * `Deno.CommandStatus`, so the two kinds of worker spell one crash one way.
 */
export interface McpExit {
  status: "exited" | "failed";
  code: number;
  signal?: string;
}

/** A bound as a reader says it: `60s`, `30min`, `0.8s`. */
function span(ms: number): string {
  return ms >= 120_000 && ms % 60_000 === 0 ? `${ms / 60_000}min` : `${ms / 1000}s`;
}

/** What every MCP tool call returns, whatever the server sent — see `McpConnection.callTool`. */
interface ToolResult {
  text: string;
  /** Local paths: images and embedded resources saved to scratch, and local `file://` links. */
  files: string[];
  /** The result as structure, if it has any: `structuredContent`, else the text when it is JSON. */
  data?: unknown;
}

/**
 * A result's TEXT as JSON, or `undefined` — the rule the repl-side `decode()` (repl/js/help.ts) applied
 * to MCP results before `data` existed, kept exactly: the WHOLE text (every text block, joined by
 * newlines — the same string `text` holds), trimmed, parsed only when it opens and closes as an object or
 * an array. A JSON scalar ("42", "true") is not structure: a server emitting plain text that happens to
 * look like a number meant the text. Measured reason it exists: an agent that got a JSON list as a string
 * spent a turn forgetting to parse it.
 */
function jsonOf(text: string): unknown {
  const s = text.trim();
  if (!(s.startsWith("{") && s.endsWith("}")) && !(s.startsWith("[") && s.endsWith("]"))) {
    return undefined;
  }
  try {
    return JSON.parse(s);
  } catch {
    return undefined; // prose that merely opens with a brace
  }
}

/**
 * The `returns:` line on every MCP tool's help. The precedence trap is HERE, on the verb, because a model
 * writes it the natural way: `await x.getPhoto().files` reads `.files` off the PROMISE — `undefined`.
 */
const TOOL_RETURNS = "{ text, files, data? } — files: local paths (read() one to look at it); " +
  "data: the result as structure, if it has any — the server's structuredContent, else its text parsed " +
  "when that text is JSON (text stays the string either way). Read a field as (await workers.<name>.<tool>(args)).files[0] — " +
  "without the parentheses, .files is read off the PROMISE.";

type McpBlock = {
  type?: string;
  text?: string;
  data?: string;
  mimeType?: string;
  uri?: string;
  resource?: { uri?: string; mimeType?: string; blob?: string; text?: string };
};

/** A mounted server: the SDK client, plus where the files its tools return are written. */
export class McpConnection {
  /** Where image blocks are written; unset means a caller that never configured one. */
  readonly #tmpDir?: string;

  /**
   * The process group the stdio transport SPAWNED, when there was one — unset for a remote server, which
   * has no process at all. Held so `close()` can kill it, through `OwnedGroup`'s guard against a reused id.
   */
  readonly #group?: OwnedGroup;

  /**
   * Where this server's stderr goes, when the caller gave it a folder.
   *
   * PUBLIC and read back out, because `help(workers.<name>)` is where an agent finds a worker's output now
   * that `describe().logDir` has gone with the handle. Held by the connection rather than recomputed by
   * whoever asks: one place derives the run layout, so there is only one place to be wrong about it.
   */
  readonly logDir?: string;

  /**
   * THE SINK THIS SERVER'S STDERR IS DRAINED INTO (`<logDir>/stderr`), CLOSED BY `close()`. It used to be
   * left open, and the transport's close gives up after its SIGKILL step without waiting for stderr to drain
   * (a grandchild — npx → node — can hold the pipe). The owner's release then compressed `stderr` with the
   * sink still writing: a dying server's last lines went into a deleted file and `droppedLines` stayed 0.
   * Closed, a late line takes `LogSink`'s closed path: appended if the plain file is still there, else
   * dropped AND counted.
   */
  stderrLog?: LogSink;

  /** The spawned pid, for the shutdown record — which has to name what it is killing (`shutdown.ts`). */
  get pid(): number | undefined {
    return this.#group?.pgid;
  }

  /** A REMOTE server: its `file://` links name someone else's filesystem, so they stay text. */
  readonly #remote: boolean;

  /** Set by `close()` BEFORE it closes anything, so the process exit that close causes is not reported
   * as the server exiting on its own. */
  #closing = false;

  /**
   * How the process ended, when it ended by itself — unset while it runs, and unset after a `close()`.
   * PUBLIC because the owner (`Session`) reads it to answer `workers.<name>.status()` and to stop
   * charging a slot for a process that is gone.
   */
  ended?: McpExit;

  /** The server's name, for the one error a dead server's tools answer with. */
  name?: string;

  /** THE BOUND THIS CONNECTION'S `tools/list` GETS, and the name says so. It read `#handshakeMs` until
   * 2026-10-09 because ONE seam fed BOTH stages then, so shortening the handshake silently shortened
   * this too — the conflation a test paid for. See `mountMcpServer`'s `handshakeMs` and `listToolsMs`. */
  #listToolsMs: number;

  /** The two bounds on a tool call — `CALL_IDLE_MS` and `CALL_TOTAL_MS` unless a test shortened them. */
  #callLimits: { idleMs: number; totalMs: number };

  constructor(
    private client: Client,
    tmpDir?: string,
    group?: OwnedGroup,
    logDir?: string,
    remote = false,
    listToolsMs: number = HANDSHAKE_MS,
    callLimits: { idleMs: number; totalMs: number } = {
      idleMs: CALL_IDLE_MS,
      totalMs: CALL_TOTAL_MS,
    },
  ) {
    this.#remote = remote;
    this.#tmpDir = tmpDir;
    this.#group = group;
    this.logDir = logDir;
    this.#listToolsMs = listToolsMs;
    this.#callLimits = callLimits;
  }

  // deno-lint-ignore no-explicit-any
  async listTools(): Promise<{ name: string; description?: string; inputSchema?: any }[]> {
    // BOUNDED like the handshake, because it is part of the same operation. `mountMcpServer` calls this
    // immediately after `connect`, and a server that completes `initialize` and then never answers
    // `tools/list` used to hang on the SDK's 60s default — four times the bound this file deliberately
    // chose one call earlier, on the path immediately after it, and long enough to read as loom being
    // wedged rather than as a bad argument. That is `HANDSHAKE_MS`'s own stated reason for existing.
    //
    // THE BOUND IS THE ONE THE MOUNT WAS GIVEN, not the constant. It read HANDSHAKE_MS directly until
    // 2026-09-30, which meant `mountMcpServer`'s `handshakeMs` seam bounded the handshake and NOT the call
    // right after it — so the one test of this path had to wait out the full 15s (measured: 17.0s, 65% of
    // that file's whole runtime). A seam that covers one of two adjacent bounds is a seam that does not work.
    //
    // THEN ONE SEAM FED BOTH STAGES, and that is the half paid for on 2026-10-09: shortening the handshake
    // to 600ms silently shortened this too, and the two are NOT the same wait. The handshake's window
    // contains a CHILD PROCESS START (`deno run` coming up); this one is a server that already answered
    // `initialize` and then went quiet. Measured on a loaded machine, the start plus `initialize` alone
    // misses a 600ms handshake bound even for `mini_mcp_server`, which answers EVERYTHING: 1.5s, and
    // 1.5-3.8s across concurrency levels. So they are two numbers now — a bound that has to cover a
    // process start cannot be the bound that proves a silent listing is cut off.
    return (await this.client.listTools(undefined, { timeout: this.#listToolsMs })).tools ?? [];
  }

  /**
   * Call a tool and return what the agent should see — ONE shape for every tool: `{ text, files, data? }`.
   *
   * **The bridge normalises; servers are not asked to cooperate** (design doc §2, "the objections").
   * MCP already standardises how a tool returns a file, and third-party servers will not change:
   *
   *     text            → `text`, the text blocks joined by newlines
   *     image           → `files`: base64 bytes saved to scratch
   *     resource        → `files`: an EMBEDDED resource's blob (or text) saved to scratch
   *     resource_link   → `files`: a `file://` link from a LOCAL server, as its path — passed through even
   *                       outside the read roots, where read() throws at the call site naming it
   *                     → `text`: any other link, and a `file://` one from a REMOTE server, which names
   *                       a path on someone else's filesystem
   *     structuredContent → `data`, so the agent never JSON.parses `text` for it; with none, a JSON
   *                       text is parsed into `data` too (`jsonOf`), and `text` stays the string
   *
   * **Files are NAMED, never attached** (Xiaohu, 2026-09-25): entering a model's context is a deliberate
   * act, and a path is worth more than an attachment — it can be `read()`, handed to a child, put in
   * a reply as `![](path)`, or ignored. So `return await read((await workers.photos.getPhoto({ id })).files[0])`
   * is one turn, where the sentence this replaced ("saved to PATH", and how to look at it) cost one.
   *
   * Scratch is the run's temp dir rather than the workdir: the bytes are not the agent's material, and
   * every repl is granted that directory, so `read()` accepts them. Before any of this an image block
   * was silently DROPPED, which read exactly like a tool that did nothing — so a block this cannot keep
   * says so in `text` instead.
   */
  async callTool(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    // DELIBERATELY NOT `HANDSHAKE_MS`. A handshake that is slow is broken; a TOOL that is slow may be
    // working — a build, a query, a model call behind an MCP server. So a call is bounded by SILENCE,
    // not by duration: `CALL_IDLE_MS` (the SDK's own 60s) with no answer and no progress, restarted by
    // every `notifications/progress`, under the `CALL_TOTAL_MS` ceiling. Until this, the SDK's bare 60s
    // applied to the whole call and a server reporting progress could not extend it — no handler was
    // passed, so no `progressToken` was sent and the server's progress reset nothing.
    //
    // A server whose process has ENDED answers with what happened, not the SDK's bare `Not connected` —
    // measured before this: that string was the only sign an agent got that its server had died.
    if (this.ended) {
      const who = this.name ? `mcp server "${this.name}"` : "this mcp server";
      throw new Error(
        `${who} ${this.ended.status} (code ${this.ended.code}) — its tools are gone. stopWorker(` +
          `${
            JSON.stringify(this.name ?? "<name>")
          }) drops its record; starting it again under the same ` +
          `name does that for you.`,
      );
    }
    const { idleMs, totalMs } = this.#callLimits;
    // Aborted only when the CEILING fires, so the server hears `notifications/cancelled` AT ONCE, as it
    // does on the idle limit. The SDK's own `maxTotalTimeout` path sends none; a cancel arrived only one
    // idle period later, from an idle timer that path leaves running (SDK 1.30, `_resetTimeout`).
    const stop = new AbortController();
    let res;
    try {
      res = await this.client.callTool({ name, arguments: args }, undefined, {
        timeout: idleMs,
        resetTimeoutOnProgress: true,
        maxTotalTimeout: totalMs,
        // PASSING A HANDLER IS THE POINT: it is what makes the SDK attach a `progressToken`, and a server
        // sends progress only for a request that carries one. The content is not read.
        onprogress: () => {},
        signal: stop.signal,
      });
    } catch (e) {
      // The SDK's `McpError`, read by its CODE: either limit firing is `RequestTimeout` (-32001), and its
      // `data` says which — `{ timeout }` for the idle limit, `{ maxTotalTimeout }` for the ceiling.
      const err = e as { code?: unknown; message?: string; data?: { maxTotalTimeout?: number } };
      if (!(e instanceof Error) || err.code !== ErrorCode.RequestTimeout) throw e;
      const data = err.data;
      const ceiling = data?.maxTotalTimeout !== undefined;
      if (ceiling) stop.abort(e);
      const who = `${this.name ? `mcp server "${this.name}"` : "this mcp server"}: tool "${name}"`;
      throw new Error(
        (ceiling
          ? `${who} was still running after ${span(totalMs)}, loom's ceiling for one call`
          : `${who} sent no answer and no progress for ${span(idleMs)}`) +
          ` — loom stopped waiting, but the server may still be working (${err.message})`,
        { cause: e },
      );
    }
    const text: string[] = [];
    const files: string[] = [];
    const keep = (bytes: Uint8Array, mimeType: string | undefined, what: string, uri?: string) => {
      const path = this.#save(name, bytes, mimeType, uri);
      if (path) files.push(path);
      else {
        text.push(
          `[loom] ${name} returned ${what}, but this client has nowhere to put it ` +
            `(no scratch directory configured), so it could not be saved`,
        );
      }
    };
    for (const b of (res.content ?? []) as McpBlock[]) {
      if (b.type === "text") text.push(b.text ?? "");
      else if (b.type === "image" && b.data) keep(decodeBase64(b.data), b.mimeType, "an image");
      else if (b.type === "resource" && b.resource) {
        const r = b.resource;
        if (typeof r.blob === "string") keep(decodeBase64(r.blob), r.mimeType, "a resource", r.uri);
        else if (typeof r.text === "string") {
          keep(new TextEncoder().encode(r.text), r.mimeType ?? "text/plain", "a resource", r.uri);
        }
      } else if (b.type === "resource_link" && b.uri) {
        const local = !this.#remote && b.uri.startsWith("file://");
        if (local) files.push(fromFileUrl(b.uri));
        else {
          text.push(
            b.uri.startsWith("file://")
              ? `[loom] ${name} linked ${b.uri} — a path on the REMOTE server's filesystem, not this one`
              : `[loom] ${name} linked ${b.uri}`,
          );
        }
      } else {
        text.push(
          `[loom] ${name} returned a ${b.type ?? "untyped"} block, which loom does not read`,
        );
      }
    }
    const joined = text.join("\n");
    // `data` is the result AS STRUCTURE, if it has any: the server's own structuredContent when it sends
    // one (it wins — the server said what the structure is), else the text itself when it is JSON. `text`
    // is the string either way; nothing replaces it.
    const data = res.structuredContent !== undefined ? res.structuredContent : jsonOf(joined);
    const out: ToolResult = { text: joined, files, ...(data !== undefined ? { data } : {}) };
    if (res.isError) throw new Error(out.text || `tool ${name} failed`);
    return out;
  }

  /** Write one file's bytes to scratch, returning its path — or null when there is no scratch dir. */
  #save(tool: string, bytes: Uint8Array, mimeType?: string, uri?: string): string | null {
    if (!this.#tmpDir) return null;
    // The link's own extension when it has one (`report.pdf`), else the MIME subtype. Cosmetic either
    // way: read() decides the type from the BYTES.
    const fromUri = uri?.match(/\.([A-Za-z0-9]{1,8})$/)?.[1];
    const ext = fromUri ?? (mimeType ?? "application/octet-stream").split("/")[1]?.split("+")[0] ??
      "bin";
    // The tool name and the MIME type are the SERVER's words, so neither may carry a separator: a tool
    // listed as `a/../../x` wrote outside the scratch dir, from the unsandboxed harness (tests/mcp_test.ts).
    const safe = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, "_");
    const file = join(this.#tmpDir, `mcp-${safe(tool)}-${++McpConnection.#images}.${safe(ext)}`);
    try {
      Deno.writeFileSync(file, bytes);
      return file;
    } catch {
      // A tool result is not the place to fail a run.
      return null;
    }
  }

  /** Counter across connections, so two servers returning images cannot collide on a filename. */
  static #images = 0;

  /**
   * Close the connection AND kill everything the server started.
   *
   * `client.close()` ends the server's stdin, then SIGTERMs and SIGKILLs **the process the transport
   * spawned** — and nothing below it. That was the whole of this method, under a comment saying "the
   * transport kills its child", which was true and was not enough: a real MCP server is often a SHELL
   * WRAPPER that execs something else, so its helpers are DESCENDANTS of that pid and are reparented to
   * init rather than killed. Measured in a library entry: `slack-mcp` execs `aim`, which spawns the
   * real node server, and nine orphans accumulated across three tool versions in one session.
   *
   * This was the THIRD kill path to get a `ps` walk; it now kills by PROCESS GROUP like the other two (a
   * repl, `repl/proc.ts`, and a shell worker, `worker/shell.ts`): the transport spawns the server as the
   * leader of a group of its own (`mcp_stdio.ts`), its ladder sends the SIGTERM to the whole group, and
   * the group SIGKILL here takes whatever outlived it — a helper that ignored SIGTERM, or one whose wrapper
   * exited on stdin EOF and left it running. No `ps`, and a helper reparented to init is still in the
   * group, so it is still found. `proctree.ts` says why one that LEFT the group is the doctor's.
   *
   * Returns whether the group was alive when the close began — the shutdown record's "killed" vs
   * "already gone", read with a signal 0 before stdin is closed (after it, a server that exits on EOF is
   * gone, and "already gone" would be wrong about a close that worked).
   */
  async close(): Promise<boolean> {
    this.#closing = true;
    const alive = this.#group?.alive() ?? false;
    try {
      await this.client.close();
    } catch { /* already gone; the group kill below is what the transport could not do */ }
    // Nothing is sent when the server exited on its own: its group was swept then (`OwnedGroup`).
    this.#group?.kill("SIGKILL");
    // BEFORE the owner compresses `stderr` (`worker/worker.ts` `release` → `closeAll`, then
    // `run_gzip.ts`): from here a late line is counted, never written into a file about to be deleted.
    this.stderrLog?.close();
    return alive;
  }

  /**
   * Report the spawned process ending ON ITS OWN, once, to `onExit`.
   *
   * The EVENT is the SDK's documented `Client.onclose` ("invoked when the connection is closed for any
   * reason ... as well [as] when close() is called"), measured firing ~1.5s after a server that exits 0
   * and one that exits 3. It fires for OUR close too, so a close we asked for sets `#closing` first and
   * is not reported: that is a stop, and whoever stopped it says so. The CODE is loom's own, from the
   * transport that spawned the child (`mcp_stdio.ts`), which records it before calling `onclose`.
   */
  watchExit(transport: StdioTransport, onExit: (e: McpExit) => void): void {
    const prior = this.client.onclose;
    this.client.onclose = () => {
      prior?.();
      const st = transport.exit;
      if (this.#closing || this.ended || !st) return;
      this.ended = {
        status: st.success ? "exited" : "failed",
        // Deno reports a signalled child as 128 + its number, which is what a shell prints for it.
        code: st.code,
        ...(st.signal ? { signal: st.signal } : {}),
      };
      try {
        onExit(this.ended);
      } catch { /* a notice that cannot be delivered must not become an unhandled error */ }
    };
  }
}

/**
 * Mount an MCP server into the worker bridge under its own namespace, so the
 * agent reaches it as `tools.<server>.<tool>(...)`. Keeps `inputSchema`, which is
 * what makes `help(workers.<server>.<tool>)` a real signature.
 *
 * A remote URL speaks **Streamable HTTP**, the transport the spec has specified since 2025-03-26. A
 * refused handshake is reported rather than retried over the deprecated HTTP+SSE transport: that
 * fallback existed, was never exercised by a test, and doubled the wait before the same failure.
 */
export async function mountMcpServer(
  bridge: ToolBridge,
  server: string,
  spec: McpServerSpec,
  opts: {
    env?: Record<string, string>;
    cwd?: string;
    tmpDir?: string;
    /** Override `HANDSHAKE_MS` for the CONNECT: the spawn and the `initialize` that follows it. A TEST
     * SEAM, like `replMaxWaitMs`: an honest test of the deadline otherwise costs 15s of wall clock, and a
     * test that shortens it is testing the real path. IT DOES NOT BOUND `tools/list` — that is
     * `listToolsMs`, a separate knob (see `mcp_test`'s deaf case). */
    handshakeMs?: number;
    /** Override `HANDSHAKE_MS` for the `tools/list` that hands the tools over. A SEPARATE SEAM ON PURPOSE,
     * because it is a different wait: this one is a server that already answered `initialize` and then
     * went silent, while the handshake's window contains a CHILD PROCESS START — a bound that must cover
     * `deno run` coming up is not the bound that proves a silent listing is cut off, and giving the two
     * one number is how a test ends up red under load and green alone. Defaults to `HANDSHAKE_MS`: in
     * production both stages want the same 15s, and they are SEQUENTIAL, so nothing there races. */
    listToolsMs?: number;
    /** Override `CALL_IDLE_MS` and `CALL_TOTAL_MS`, the two bounds on a tool call. TEST SEAMS, like the two
     * above: an honest test of either limit otherwise costs a minute or half an hour of wall clock. */
    callIdleMs?: number;
    callTotalMs?: number;
    /**
     * This server's folder in the run tree — `<agent>/mcp/<server>/`, where its `stderr` goes.
     *
     * Unset keeps the old behaviour exactly: `stderr: "ignore"`, the child's diagnostics dropped. A
     * pipe NOBODY DRAINS fills and blocks the server, so piping is conditional on having somewhere to
     * drain it to — which is the whole reason this is a path and not a boolean.
     */
    logDir?: string;
    /**
     * Whose registry this server's tools go into — a `WorkerId`, or `UNOWNED` when nothing said (a test
     * that calls this directly; `Session` always names the agent).
     *
     * Passed through rather than resolved here, because who owns a mount is a `Session` decision (an
     * ownerless mount is the root's) and this function is the mechanism, not the policy.
     */
    owner?: string;
    /**
     * An unsolicited message from the server, for whoever mounted it to deliver.
     *
     * A CATCH-ALL, not `notifications/message` alone. The SDK answers the protocol's own notifications
     * (`cancelled`, `progress`) itself, so this sees what is left: `notifications/message` and any
     * implementation-specific method a server invents. That second case is the one that matters — it is
     * what lets a server push DATA rather than a log line, which a channel server needs.
     *
     * Never awaited and never allowed to throw: a server that pushes garbage must not break the mount.
     */
    onNotification?: (n: { method: string; params?: unknown }) => void;
    /**
     * The server's PROCESS ended by itself after mounting — a clean exit or a crash, never a `close()`.
     *
     * Stdio servers only. A REMOTE server has no process of ours, and Streamable HTTP holds no connection
     * whose loss would mean the server is gone: each call is its own POST, and the SDK fires no
     * `onclose` when a server stops answering — only a failed call says so, which is where the agent
     * hears it. Reporting a remote "exit" would mean inventing one from a timeout. Never awaited.
     */
    onExit?: (e: McpExit) => void;
  } = {},
): Promise<McpConnection> {
  const client = new Client({ name: "loom", version: "0.0.1" });
  // BEFORE `connect`, because a server may push while the handshake is still settling and a handler
  // attached afterwards would miss it. `fallbackNotificationHandler` is the catch-all: the SDK routes
  // the protocol's own notifications to its own handlers, so what arrives here is a log message or a
  // method this client was never taught — which is exactly what should reach the agent.
  if (opts.onNotification) {
    client.fallbackNotificationHandler = (n: { method: string; params?: unknown }) => {
      // Swallow everything. This runs on the transport's read loop, so a throw here would surface as a
      // protocol error and kill a working mount over a malformed push.
      try {
        opts.onNotification!({ method: n.method, params: n.params });
      } catch { /* the mount outlives a bad notification */ }
      return Promise.resolve();
    };
  }
  // The HANDSHAKE is bounded, and both transports needed it for different reasons. Measured before
  // this existed: an http endpoint that accepts the connection and never answers blocked for 417s and
  // was still going when the repl running it was killed — nothing bounded it at all. A command that
  // stays alive without speaking MCP (`sh -c "sleep 300"`) failed after 60s, the SDK's own request
  // timeout, which is long enough to read as loom being wedged.
  //
  // Seconds, not minutes, because a real server answers `initialize` immediately — it is a local
  // process or one network round trip, not model inference. `withTurnDeadline` is reused rather than
  // a second timer written: it rejects with the diagnostic BEFORE aborting (so the caller sees what
  // happened instead of a bare "aborted"), and always clears its timer, which a pending one would
  // otherwise keep the process alive on.
  //
  // NO RETRY (`retries: 0`), unlike a model turn. `withTurnDeadline` retries a fired deadline (up to
  // `TURN_RETRIES` times) because an unattended rollout would otherwise lose a trial to a pre-wire wedge; a handshake has
  // the opposite economics. There is a human at the CLI watching a mount, the failure is reported and
  // recoverable by mounting again, and a silent second 15s wait would read as loom being slower than
  // it was.
  const shake = <T>(fn: () => Promise<T>) =>
    withTurnDeadline(() => fn(), {
      ms: opts.handshakeMs ?? HANDSHAKE_MS,
      label: `mcp server "${server}"`,
      retries: 0,
    });
  // The spawned process group, for `McpConnection.close()`'s group kill. Only the stdio branch has one,
  // and only AFTER `connect` — building the transport spawns nothing.
  let group: OwnedGroup | undefined;
  // The stdio transport, for `McpConnection.watchExit`. Stdio only: a remote server has no process of
  // ours to end, and a dropped HTTP connection is not an exit — see `onExit` above.
  let stdio: StdioTransport | undefined;
  /** The stdio branch's stderr sink, handed to the connection so its `close()` closes it. */
  let stderrLog: LogSink | undefined;
  if (spec.url) {
    const url = new URL(spec.url);
    const requestInit = spec.headers ? { headers: spec.headers } : undefined;
    // ONE transport. Streamable HTTP is what the spec has specified since its 2025-03-26 revision,
    // and the SSE fallback that stood here was the shape this file's own comments warn about: a
    // primary mechanism plus a secondary one that nothing exercised. No test reached it — the SDK's
    // `SSEClientTransport` appeared nowhere under `tests/` — its trigger was a REGEX on another
    // module's error text (`/did not respond within/`, which `retry.ts` documented as unchangeable
    // for exactly that reason), and it charged a refused endpoint a SECOND 15s handshake before the
    // caller heard anything. If a server speaking only the deprecated HTTP+SSE transport turns up, it
    // comes back as an explicit field on the spec, chosen at the call site, with a fixture behind it.
    const transport = new StreamableHTTPClientTransport(url, { requestInit });
    try {
      await shake(() => client.connect(transport));
    } catch (e) {
      // Closed on failure: a transport that got as far as a socket holds it otherwise.
      await transport.close().catch(() => {});
      // A fired DEADLINE is an endpoint that is not answering, and its message already says so —
      // adding protocol advice there would send the reader after the wrong thing. Anything else is a
      // handshake the server REFUSED, and loom cannot tell "not an MCP endpoint" from "speaks the old
      // transport" — but the reader can act on being told which two they are choosing between.
      if (e instanceof TurnDeadlineError) throw e;
      throw new Error(
        `mcp server "${server}": the Streamable HTTP handshake was refused — ${
          e instanceof Error ? e.message : e
        }. loom speaks Streamable HTTP only, so either this URL is not an MCP endpoint, or it offers ` +
          `only the deprecated HTTP+SSE transport and needs a proxy in front of it.`,
        { cause: e },
      );
    }
  } else if (spec.command) {
    // Named, so the deadline wraps only the CONNECT — building the transport spawns nothing.
    //
    // LOOM'S OWN transport (`mcp_stdio.ts`), not the SDK's `StdioClientTransport`: it is the only way to
    // know how the child EXITED through documented surface — see that file.
    const log = opts.logDir ? new LogSink(join(opts.logDir, "stderr")) : undefined;
    stderrLog = log;
    stdio = new StdioTransport({
      command: spec.command,
      args: spec.args ?? [],
      // Our whole environment first — the server needs PATH and HOME, and nothing is inherited
      // implicitly (`clearEnv`). Then the caller's additions (`TMPDIR`, which is why a server's saved
      // file is readable by the repl), then the spec's own, which is the most specific. Both layers
      // matter: merging only the spec's silently dropped `TMPDIR`, which is the failure `session.ts`
      // documents at its call site.
      //
      // Our environment WITHOUT its `LOOM_` variables (the provider key, an outer loom's bridge pair): the
      // command is the agent's choice, exactly like a repl child's subprocesses, which never see them
      // (`repl/proc.ts`). What the caller passes — the per-server bridge credential — still arrives.
      env: { ...inheritableEnv(), ...(opts.env ?? {}), ...(spec.env ?? {}) },
      cwd: spec.cwd ?? opts.cwd,
      // DRAINED into a file when there is a folder, dropped otherwise. A pipe nobody drains fills and
      // blocks the server, and a chatty server must not interleave its diagnostics with the terminal UI —
      // so the third option, a file, is the only one that keeps the output at all. Errors are swallowed
      // for the reason LogSink swallows its own.
      onStderr: log ? (text) => log.writeLine(text.replace(/\n$/, "")) : undefined,
    });
    const transport = stdio;
    // On a fired deadline the child is ALREADY SPAWNED and nothing else holds a reference to it —
    // `connect` never returned, so there is no `McpConnection` for the caller to close. Measured
    // before this: a failed mount of `sh -c "sleep 300"` left the process running for the rest of the
    // session, invisible to every listing because a server is not a worker.
    try {
      await shake(() => client.connect(transport));
    } catch (e) {
      await transport.close().catch(() => {}); // the connect error is the one worth reporting
      log?.close();
      throw e;
    }
    group = transport.group;
  } else {
    throw new Error(`mcp server "${server}": needs either a command or a url`);
  }

  const conn = new McpConnection(
    client,
    opts.tmpDir,
    group,
    opts.logDir,
    !!spec.url,
    opts.listToolsMs ?? HANDSHAKE_MS,
    { idleMs: opts.callIdleMs ?? CALL_IDLE_MS, totalMs: opts.callTotalMs ?? CALL_TOTAL_MS },
  );
  conn.name = server;
  conn.stderrLog = stderrLog;
  // Watched from HERE, after the connect and before `tools/list`: a server that dies during the listing
  // makes the mount throw, and the `close()` in that catch sets `#closing` — so no notice is sent for a
  // mount the caller was told failed.
  if (opts.onExit && stdio) conn.watchExit(stdio, opts.onExit);
  // Everything after `connect` runs under this, because the connection is ALREADY LIVE by now: a
  // server that handshakes and then fails `tools/list` would otherwise leave a child process running
  // with nothing holding a reference to it — the caller only ever sees the throw, and never gets a
  // `McpConnection` to close.
  try {
    bridge.mount(
      server,
      (await conn.listTools()).map((t) => ({
        server,
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema,
        returns: TOOL_RETURNS,
        fn: (kwargs: Record<string, unknown>) => conn.callTool(t.name, kwargs),
      })),
      // AN ABSENT OWNER IS A TEST MOUNTING THIS DIRECTLY (`mcp_test.ts`), never a `Session` - `#mountServer`
      // always names the agent. The `UNOWNED` key is what such a mount lands on, and it is written out here
      // rather than defaulted on `bridge.mount`, so forgetting the argument in production cannot land there.
      opts.owner ?? UNOWNED,
    );
  } catch (e) {
    await conn.close();
    throw e;
  }
  return conn;
}
