/**
 * An MCP server that completes the handshake and then FAILS `tools/list`.
 *
 * A DENO PEER, and not a wrapper over `@modelcontextprotocol/sdk`: loom's client IS that SDK
 * (loom/mcp.ts), so a fixture built on it would test the SDK against itself. The wire below —
 * newline-delimited JSON-RPC over stdio — is written out by hand, which is the only thing that makes
 * the client's behaviour here mean anything. Ported from `half_mcp_server.py`, which it replaces.
 *
 * The shape a leak needs: the transport is live and its child process is running by the time the failure
 * happens, so a client that does not close on the way out orphans it. `mini_mcp_server.ts` is the working
 * counterpart; this one exists only to be broken at exactly the right moment.
 *
 * The envelope is compact (JSON.stringify) where the Python file used json.dumps's spaced form: every
 * line is parsed, and no test reads these bytes back. `mini_mcp_server.ts` carries a Python-shaped
 * serializer for the one payload that IS read back.
 *
 *   deno run -A half_mcp_server.ts
 */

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

const encoder = new TextEncoder();

for await (const raw of stdinLines()) {
  const line = raw.trim();
  if (line === "") continue;
  let msg: { id?: unknown; method?: string };
  try {
    msg = JSON.parse(line);
  } catch {
    continue;
  }
  if (msg.id === undefined || msg.id === null) continue; // a notification: acknowledged by saying nothing
  const out = msg.method === "initialize"
    ? {
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "half", version: "0.0.1" },
      },
    }
    // Everything else, tools/list included, is an error. This is the point of the fixture.
    : {
      jsonrpc: "2.0",
      id: msg.id,
      error: { code: -32603, message: "this server cannot list its tools" },
    };
  Deno.stdout.writeSync(encoder.encode(JSON.stringify(out) + "\n"));
}
