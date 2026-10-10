// Minimal stdio JSON-RPC MCP *server* base — the stdlib mirror of the client in
// loom/mcp.ts. Give it a map of tool fns + schemas and it speaks MCP over
// stdin/stdout, which is all a mocked domain (email, calendar, ...) needs to be.
//
// This is the piece Harbor does NOT provide: a task's `[[environment.mcp_servers]]`
// declares a server to spawn, and this is what makes writing one a few lines.

export interface ToolDef {
  // deno-lint-ignore no-explicit-any
  fn: (args: any) => unknown | Promise<unknown>;
  description?: string;
  inputSchema?: unknown;
}

export async function serveStdio(tools: Record<string, ToolDef>): Promise<void> {
  const enc = new TextEncoder();
  const write = (obj: unknown) => Deno.stdout.writeSync(enc.encode(JSON.stringify(obj) + "\n"));
  const reply = (id: unknown, result: unknown) => write({ jsonrpc: "2.0", id, result });
  const list = Object.entries(tools).map(([name, t]) => ({
    name,
    description: t.description ?? "",
    inputSchema: t.inputSchema ?? { type: "object", properties: {} },
  }));

  const dec = new TextDecoder();
  let carry = "";
  for await (const chunk of Deno.stdin.readable) {
    carry += dec.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = carry.indexOf("\n")) >= 0) {
      const line = carry.slice(0, nl).trim();
      carry = carry.slice(nl + 1);
      if (!line) continue;
      const m = JSON.parse(line);
      if (m.method === "initialize") {
        reply(m.id, {
          protocolVersion: m.params?.protocolVersion ?? "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "loom-gym", version: "0.0.1" },
        });
      } else if (m.method === "notifications/initialized") {
        // notification, no reply
      } else if (m.method === "tools/list") {
        reply(m.id, { tools: list });
      } else if (m.method === "tools/call") {
        const t = tools[m.params?.name];
        if (!t) {
          reply(m.id, {
            content: [{ type: "text", text: `no tool ${m.params?.name}` }],
            isError: true,
          });
          continue;
        }
        try {
          const out = await t.fn(m.params.arguments ?? {});
          const text = typeof out === "string" ? out : JSON.stringify(out);
          reply(m.id, { content: [{ type: "text", text }] });
        } catch (e) {
          reply(m.id, { content: [{ type: "text", text: String(e) }], isError: true });
        }
      } else if (m.id !== undefined && m.id !== null) {
        reply(m.id, {});
      }
    }
  }
}
