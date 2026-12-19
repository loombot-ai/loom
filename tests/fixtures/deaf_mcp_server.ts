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
 * Every method it hears after the handshake is written to stderr as `heard <method>`, unanswered: that line
 * is how a test on a fake clock knows the request it is about to time out has been SENT. A closed stdin does
 * not end it: the parent must stop it, which is the close path a failed mount has to take. It logs
 * `stdin closed`, which is how a test knows that path has started.
 *
 * The envelope is compact (JSON.stringify) where the Python file used json.dumps's spaced form: every
 * line is parsed, and no test reads these bytes back.
 *
 *   deno run -A deaf_mcp_server.ts
 */

const encoder = new TextEncoder();
const decoder = new TextDecoder();
let buf = "";
let answered = false;
for await (const chunk of Deno.stdin.readable) {
  buf += decoder.decode(chunk, { stream: true });
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    const req = JSON.parse(line) as { id: unknown; method?: string };
    if (answered) {
      Deno.stderr.writeSync(encoder.encode(`heard ${req.method}\n`));
      continue;
    }
    answered = true;
    Deno.stdout.writeSync(
      encoder.encode(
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
  }
}
// Alive and silent after stdin closes too. The parent must not wait for us forever.
Deno.stderr.writeSync(encoder.encode("stdin closed\n"));
setInterval(() => {}, 60_000);
