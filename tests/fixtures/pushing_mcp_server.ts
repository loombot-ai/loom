/**
 * A stdio MCP server that PUSHES. Exists so a test can prove an unsolicited notification reaches the
 * agent, which loom dropped entirely before `onNotification`.
 *
 * A DENO PEER, and not a wrapper over `@modelcontextprotocol/sdk`: loom's client IS that SDK
 * (loom/mcp.ts), so a fixture built on it would test the SDK against itself. The wire below is written
 * out by hand instead. Ported from `pushing_mcp_server.py`, which it replaces.
 *
 * It pushes two shapes, because they are the two that matter and only one is in the spec's tool list:
 * a `notifications/message` log record, and an implementation-specific method carrying DATA. The second
 * is what a channel server needs — inbound traffic is not a log line.
 *
 * The envelope is compact (JSON.stringify) where the Python file used json.dumps's spaced form: every
 * line is parsed, and no test reads these bytes back.
 *
 * With `--on-list` it pushes while answering `tools/list` instead, so the push lands INSIDE the mount —
 * what a test of the window between a mount and the first prompt needs.
 *
 *   deno run -A pushing_mcp_server.ts [--on-list]
 */

const TOOLS = [
  { name: "ping", description: "returns pong", inputSchema: { type: "object", properties: {} } },
];

const encoder = new TextEncoder();

function send(o: unknown): void {
  Deno.stdout.writeSync(encoder.encode(JSON.stringify(o) + "\n"));
}

function push(): void {
  // After a beat, so the handshake is done and the test is not racing initialize.
  send({
    jsonrpc: "2.0",
    method: "notifications/message",
    params: { level: "info", logger: "probe", data: "LOG-PUSH-1" },
  });
  // A method this client was never taught. The SDK has no handler, so it reaches the catch-all —
  // which is the whole reason `onNotification` is a fallback and not a logging-only hook.
  send({
    jsonrpc: "2.0",
    method: "notifications/probe/inbound",
    params: { data: "CUSTOM-PUSH-2" },
  });
}

// The Python fixture's daemon thread: an UNREF'd timer, so the push happens while stdin is being read
// but never keeps this process alive on its own.
const ON_LIST = Deno.args.includes("--on-list");
if (!ON_LIST) Deno.unrefTimer(setTimeout(push, 300));

/** Lines of stdin: split on \n, and a last partial line counts, as `for line in sys.stdin` reads them. */
async function* stdinLines(): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buf = "";
  for await (const chunk of Deno.stdin.readable) {
    buf += decoder.decode(chunk, { stream: true });
    let i = buf.indexOf("\n");
    while (i >= 0) {
      yield buf.slice(0, i);
      buf = buf.slice(i + 1);
      i = buf.indexOf("\n");
    }
  }
  buf += decoder.decode();
  if (buf !== "") yield buf;
}

for await (const raw of stdinLines()) {
  const line = raw.trim();
  if (line === "") continue;
  let m: { method?: string; id?: unknown };
  try {
    m = JSON.parse(line);
  } catch {
    continue;
  }
  const method = m.method, mid = m.id;
  if (method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: mid,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {}, logging: {} },
        serverInfo: { name: "pusher", version: "1" },
      },
    });
  } else if (method === "tools/list") {
    if (ON_LIST) push();
    send({ jsonrpc: "2.0", id: mid, result: { tools: TOOLS } });
  } else if (method === "tools/call") {
    send({ jsonrpc: "2.0", id: mid, result: { content: [{ type: "text", text: "pong" }] } });
  } else if (mid !== undefined && mid !== null) {
    send({ jsonrpc: "2.0", id: mid, result: {} });
  }
}
