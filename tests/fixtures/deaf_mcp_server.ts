/**
 * Handshakes, then never answers again — for testing that `tools/list` is BOUNDED.
 *
 * A DENO PEER, and not a wrapper over `@modelcontextprotocol/sdk`: loom's client IS that SDK
 * (loom/mcp.ts), so a fixture built on it would test the SDK against itself. The wire below is written
 * out by hand instead. Ported from `deaf_mcp_server.py`, which it replaces.
 *
 * Distinct from `half_mcp_server.ts`, which REFUSES `tools/list`: a refusal returns promptly and tests
 * the cleanup path, while silence tests the timeout. Without a bound this hangs for the MCP SDK's 60s
 * default, four times the bound loom chose for the handshake one call earlier.
 *
 * The envelope is compact (JSON.stringify) where the Python file used json.dumps's spaced form: every
 * line is parsed, and no test reads these bytes back.
 *
 *   deno run -A deaf_mcp_server.ts
 */

/** ONE line of stdin, read without releasing the lock: stdin stays open, as Python held it here. */
async function readLine(): Promise<string> {
  const decoder = new TextDecoder();
  const reader = Deno.stdin.readable.getReader();
  let buf = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const i = buf.indexOf("\n");
    if (i >= 0) return buf.slice(0, i);
  }
  return buf;
}

const req = JSON.parse(await readLine()) as { id: unknown };
Deno.stdout.writeSync(
  new TextEncoder().encode(
    JSON.stringify({
      jsonrpc: "2.0",
      id: req.id,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "deaf", version: "1" },
      },
    }) + "\n",
  ),
);
// Alive and silent, and not reading stdin again — which is the state this fixture exists to put a client
// in. The parent must not wait for us forever.
setInterval(() => {}, 60_000);
