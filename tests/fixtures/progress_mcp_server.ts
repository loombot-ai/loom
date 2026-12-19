/**
 * A stdio MCP server whose one slow tool reports PROGRESS — the fixture for a tool call's two bounds
 * (`mcp.ts`, `CALL_IDLE_MS` and `CALL_TOTAL_MS`).
 *
 *   work({ quiet })     never answers by itself: it waits for a `nudge`
 *   nudge({ finish })   first sends ONE `notifications/progress` for every running `work` that is not
 *                       `quiet` and whose request carried a `progressToken` (only those, as the spec has
 *                       it); with `finish`, then answers them; then answers itself with JSON
 *                       `{ progressed, cancelled }` — how many progress notes it just sent, and the id of
 *                       every request the client has cancelled so far
 *   add({ a, b })       answers at once
 *
 * NO TIMERS, so a test on a fake clock decides when everything happens. One stdout carries all of it in
 * order, so by the time a `nudge` answer reaches the client, the progress it sent has been read before it,
 * and a cancel the client sent before the `nudge` has been seen.
 *
 * A `notifications/cancelled` is also written to stderr as `cancelled <requestId>`, and drops that call.
 *
 *   deno run -A progress_mcp_server.ts
 */

const encoder = new TextEncoder();
const send = (msg: unknown) =>
  Deno.stdout.writeSync(
    encoder.encode(JSON.stringify({ jsonrpc: "2.0", ...msg as object }) + "\n"),
  );

const TOOLS = [
  {
    name: "work",
    description: "a slow tool that reports progress when nudged",
    inputSchema: { type: "object", properties: { quiet: { type: "boolean" } } },
  },
  {
    name: "nudge",
    description: "send progress for every running work call, and optionally finish them",
    inputSchema: { type: "object", properties: { finish: { type: "boolean" } } },
  },
  {
    name: "add",
    description: "add two numbers",
    inputSchema: { type: "object", properties: { a: { type: "number" }, b: { type: "number" } } },
  },
];

/** The running `work` calls, by request id. */
const running = new Map<unknown, { token: unknown; quiet: boolean; n: number }>();
/** Every request id the client has cancelled. */
const cancelled: unknown[] = [];
const text = (t: string) => ({ content: [{ type: "text", text: t }] });

// deno-lint-ignore no-explicit-any
function handle(msg: any): void {
  const { id, method, params } = msg;
  if (method === "initialize") {
    send({
      id,
      result: {
        protocolVersion: params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "progress", version: "1" },
      },
    });
  } else if (method === "tools/list") {
    send({ id, result: { tools: TOOLS } });
  } else if (method === "notifications/cancelled") {
    const rid = params?.requestId;
    Deno.stderr.writeSync(encoder.encode(`cancelled ${rid}\n`));
    cancelled.push(rid);
    running.delete(rid);
  } else if (method === "tools/call") {
    const args = params?.arguments ?? {};
    if (params?.name === "add") {
      send({ id, result: text(String(args.a + args.b)) });
    } else if (params?.name === "work") {
      running.set(id, { token: params?._meta?.progressToken, quiet: !!args.quiet, n: 0 });
    } else if (params?.name === "nudge") {
      let progressed = 0;
      for (const [rid, w] of running) {
        if (!w.quiet && w.token !== undefined) {
          send({
            method: "notifications/progress",
            params: { progressToken: w.token, progress: ++w.n },
          });
          progressed++;
        }
        if (args.finish) {
          running.delete(rid);
          send({ id: rid, result: text(`done after ${w.n} progress`) });
        }
      }
      send({ id, result: text(JSON.stringify({ progressed, cancelled })) });
    } else {
      send({ id, error: { code: -32602, message: `no tool ${params?.name}` } });
    }
  } else if (id !== undefined) {
    send({ id, error: { code: -32601, message: `no method ${method}` } });
  }
}

let buf = "";
const decoder = new TextDecoder();
for await (const chunk of Deno.stdin.readable) {
  buf += decoder.decode(chunk, { stream: true });
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (line) handle(JSON.parse(line));
  }
}
// stdin closed: the client is gone, and so is this server.
Deno.exit(0);
