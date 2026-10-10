// A minimal **Streamable HTTP** MCP server, for testing the transport loom reaches a remote server
// with. The counterpart of `mini_mcp_server.ts`, which does the same job over stdio.
//
// Hand-written on purpose, and it is not the wheel `mcp.ts` stopped reimplementing: that was a
// production CLIENT, this is a mock SERVER in a test. The SDK's own server half is Node-shaped
// (`handleRequest(req, res)` over `node:http`) and would not complete a handshake under Deno's compat
// layer — measured — so a fixture we control is both smaller and steadier than debugging that.
//
// The protocol subset is exactly what a `tools.*` mount needs: `initialize`, the `initialized`
// notification, `tools/list`, `tools/call`. A POST carrying a request gets `application/json` back,
// which the spec permits in place of an SSE stream; a notification has no id and gets 202 with no body.

const PROTOCOL_VERSION = "2025-06-18";

// deno-lint-ignore no-explicit-any
type Json = any;

/** Start on an ephemeral port. `url` is what an `mcp.json` entry would carry; `stop()` when done. */
export function startHttpMcpServer(): { url: string; stop: () => Promise<void> } {
  const server = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen: () => {} }, async (req) => {
    if (req.method !== "POST") return new Response("method not allowed", { status: 405 });
    let msg: Json;
    try {
      msg = await req.json();
    } catch {
      return new Response("bad json", { status: 400 });
    }

    // A notification (no `id`) is acknowledged and nothing comes back — `notifications/initialized`
    // is the one the handshake sends, and answering it with a JSON-RPC response breaks the client.
    if (msg.id === undefined) return new Response(null, { status: 202 });

    const reply = (result: Json) =>
      Response.json({ jsonrpc: "2.0", id: msg.id, result }, {
        headers: { "content-type": "application/json" },
      });

    switch (msg.method) {
      case "initialize":
        return reply({
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: "http-fixture", version: "0.0.1" },
        });
      case "tools/list":
        return reply({
          tools: [{
            name: "shout",
            description: "Upper-case the text.",
            inputSchema: {
              type: "object",
              required: ["text"],
              properties: { text: { type: "string", description: "what to shout" } },
            },
          }, {
            // A file:// link from a REMOTE server names a path on ITS filesystem, so loom must keep it
            // text rather than hand the agent a local path (mcp_test, "a REMOTE file:// link").
            name: "link",
            description: "Link a report on the server's own disk.",
            inputSchema: { type: "object", properties: {} },
          }],
        });
      case "tools/call": {
        if (msg.params?.name === "link") {
          return reply({
            content: [{
              type: "resource_link",
              uri: "file:///srv/remote/report.pdf",
              name: "report.pdf",
            }],
          });
        }
        const text = String(msg.params?.arguments?.text ?? "");
        if (!text) {
          return reply({ content: [{ type: "text", text: "text is required" }], isError: true });
        }
        return reply({ content: [{ type: "text", text: text.toUpperCase() }] });
      }
      default:
        return Response.json({
          jsonrpc: "2.0",
          id: msg.id,
          error: { code: -32601, message: `no method ${msg.method}` },
        });
    }
  });
  return {
    url: `http://127.0.0.1:${server.addr.port}/mcp`,
    stop: () => server.shutdown(),
  };
}
