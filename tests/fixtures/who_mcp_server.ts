/**
 * A stdio MCP server whose IDENTITY is an argument, so two of them can hold the SAME name.
 *
 * A DENO PEER, and not a wrapper over `@modelcontextprotocol/sdk`: loom's client IS that SDK
 * (loom/mcp.ts), so a fixture built on it would test the SDK against itself. The wire below is written
 * out by hand instead. Ported from `who_mcp_server.py`, which it replaces.
 *
 * argv[1] is what `who` answers, which is the whole point: `mini_mcp_server.ts` proves the plumbing,
 * and this one proves WHOSE plumbing — two agents may each mount a server called `tally`, and a test
 * can only tell them apart if the servers disagree about something.
 *
 * argv[2], when given, is a file to write this process's PID into. That is how a test observes that a
 * server DIED with its owner: the connection going out of a registry is a harness-side claim, a pid
 * that is gone is the process actually being reaped.
 *
 * The envelope is compact (JSON.stringify) where the Python file used json.dumps's spaced form: every
 * line is parsed, and no test reads these bytes back.
 *
 *   deno run -A who_mcp_server.ts <who> [pidfile]
 */

const WHO = Deno.args[0] ?? "?";
// Written before anything is read off stdin, as the Python fixture did at import time: a test waits for
// the handshake and then expects the file to be there.
if (Deno.args.length > 1) Deno.writeTextFileSync(Deno.args[1], String(Deno.pid));

const TOOLS = [
  {
    name: "who",
    description: "which server this is",
    inputSchema: { type: "object", properties: {} },
  },
];

const encoder = new TextEncoder();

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

function reply(rid: unknown, result: unknown): void {
  Deno.stdout.writeSync(encoder.encode(JSON.stringify({ jsonrpc: "2.0", id: rid, result }) + "\n"));
}

for await (const raw of stdinLines()) {
  const line = raw.trim();
  if (line === "") continue;
  const m = JSON.parse(line) as { method?: string; id?: unknown; params?: Record<string, unknown> };
  const method = m.method, rid = m.id, params = m.params ?? {};
  if (method === "initialize") {
    reply(rid, {
      protocolVersion: params.protocolVersion ?? "2025-06-18",
      capabilities: { tools: {} },
      serverInfo: { name: "who-" + WHO, version: "0.0.1" },
    });
  } else if (method === "notifications/initialized") {
    // notification, no reply
  } else if (method === "tools/list") {
    reply(rid, { tools: TOOLS });
  } else if (method === "tools/call") {
    reply(rid, { content: [{ type: "text", text: WHO }] });
  } else if (rid !== undefined && rid !== null) {
    reply(rid, {});
  }
}
