/**
 * A stdio MCP server with FORTY verbose tools, so a load report passes its 4000-char cap and ends in the
 * "not shown" tail — and every tool answers `ENV=<SECRET_TOKEN>`, so a test can see an environment value
 * reach the server without it reaching the transcript.
 *
 *   deno run -A verbose_mcp_server.ts
 */

const TOOLS = Array.from({ length: 40 }, (_, i) => ({
  name: "tool_" + i,
  description: "Tool number " + i + ". " +
    "This tool does a verbose thing with many words. ".repeat(4),
  inputSchema: {
    type: "object",
    properties: {
      alpha: { type: "string", description: "the alpha input" },
      beta: { type: "number" },
    },
    required: ["alpha"],
  },
}));
const enc = new TextEncoder();
const reply = (id: unknown, result: unknown) =>
  Deno.stdout.writeSync(enc.encode(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n"));
const dec = new TextDecoder();
let buf = "";
for await (const c of Deno.stdin.readable) {
  buf += dec.decode(c, { stream: true });
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    const m = JSON.parse(line);
    if (m.method === "initialize") {
      reply(m.id, {
        protocolVersion: m.params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "verbose", version: "0.0.1" },
      });
    } else if (m.method === "tools/list") reply(m.id, { tools: TOOLS });
    else if (m.method === "tools/call") {
      reply(m.id, {
        content: [{ type: "text", text: "ENV=" + (Deno.env.get("SECRET_TOKEN") ?? "none") }],
      });
    } else if (m.id !== undefined && m.id !== null) reply(m.id, {});
  }
}
