# `servers/` — mocked domain MCP servers

A Harbor task declares the MCP servers its environment should spawn (`[[environment.mcp_servers]]`),
but it does not supply them. These are ours: a domain is a long-lived stdio MCP server with seeded
state, so a task composes existing domains instead of writing tools of its own.

| File       | What it does                                                                                                                                                    |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `stdio.ts` | **`serveStdio(tools)`** — the MCP _server_ half of the protocol whose client is `loom/mcp.ts`. A map of `{fn, description, inputSchema}` becomes a real server. |

The shape a domain follows:

- **seeded from a state dir** — `--state DIR` of JSON files, loaded on boot, so the same server
  serves many tasks with different fixtures;
- **persist-on-write** — every mutating tool writes state back, so the dir is always the current
  dump and the verifier reads it with no dump verb;
- **no loom import** — a domain server is an ordinary MCP server. Any agent can drive it.
