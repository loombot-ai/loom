/**
 * A stdio MCP server whose one slow tool reports PROGRESS — the fixture for a tool call's two bounds
 * (`mcp.ts`, `CALL_IDLE_MS` and `CALL_TOTAL_MS`).
 *
 *   work({ tickMs, answerAfterMs })  sends `notifications/progress` every `tickMs` (0 = never) — and only
 *                                    when the request carried a `progressToken`, as the spec has it — then
 *                                    answers after `answerAfterMs` (-1 = never)
 *   add({ a, b })                    answers at once
 *
 * A `notifications/cancelled` is written to stderr as `cancelled <requestId>` and stops that call's ticks,
 * so a test can see what the client told the server.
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
    description: "a slow tool that reports progress",
    inputSchema: {
      type: "object",
      properties: { tickMs: { type: "number" }, answerAfterMs: { type: "number" } },
    },
  },
  {
    name: "add",
    description: "add two numbers",
    inputSchema: { type: "object", properties: { a: { type: "number" }, b: { type: "number" } } },
  },
];

/** Per request id, the timers to stop when the client cancels it. */
type Timer = ReturnType<typeof setTimeout>;
const running = new Map<unknown, Timer[]>();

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
    for (const t of running.get(rid) ?? []) clearTimeout(t); // clears an interval too
    running.delete(rid);
  } else if (method === "tools/call") {
    const args = params?.arguments ?? {};
    if (params?.name === "add") {
      send({ id, result: { content: [{ type: "text", text: String(args.a + args.b) }] } });
      return;
    }
    const token = params?._meta?.progressToken;
    const timers: Timer[] = [];
    let n = 0;
    if (token !== undefined && args.tickMs > 0) {
      timers.push(setInterval(() => {
        send({ method: "notifications/progress", params: { progressToken: token, progress: ++n } });
      }, args.tickMs));
    }
    if (args.answerAfterMs >= 0) {
      timers.push(setTimeout(() => {
        for (const t of timers) clearInterval(t);
        running.delete(id);
        send({ id, result: { content: [{ type: "text", text: `done after ${n} progress` }] } });
      }, args.answerAfterMs));
    }
    running.set(id, timers);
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
