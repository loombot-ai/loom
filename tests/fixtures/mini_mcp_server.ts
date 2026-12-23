/**
 * A tiny stdio MCP server (no imports): tools `add`, `shout`, `rows`, `chart`, `chart_file`, `report`.
 * For testing Loom's MCP client end to end without any SDK.
 *
 * A DENO PEER on purpose, and hand-written rather than built on `@modelcontextprotocol/sdk`: loom's client
 * IS that SDK (loom/mcp.ts), so a fixture built on the same SDK would test it against itself. A SECOND
 * implementation of the wire — newline-delimited JSON-RPC over stdio — is what makes these tests mean
 * anything, and it is the reason this file is not a thin wrapper over anything. Ported from
 * `mini_mcp_server.py`, which it replaces; it keeps the bytes that file emitted, Python's `json.dumps`
 * spacing included, because `mcp_test.ts` reads ten characters of a tool's `text` back out of the agent's
 * transcript.
 *
 *   deno run -A mini_mcp_server.ts [--exit-after-list CODE]
 */

// A 1x1 red PNG, base64 as MCP carries it. Real enough to prove the plumbing: the client has to
// decode it, write it somewhere the repl can read, and say where — an image block used to be
// dropped silently, which looked exactly like a tool that returned nothing.
const RED_DOT_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==";

/**
 * Python's `json.dumps`: `", "` and `": "` between items, and every non-ASCII character escaped.
 * JSON.stringify would emit the same JSON with no spaces, and a `text` payload is read back as
 * BYTES by a test (`rows` sends `json.dumps(rows)` as its text), so the spacing is part of what the
 * port has to keep. Inline rather than imported: this file has no imports at all, on purpose.
 */
function pyStr(s: string): string {
  // Code UNIT by code unit, not `for...of`, which iterates code POINTS: an astral character would
  // then be escaped once, with its high surrogate, and lose the low one — where Python escapes the
  // pair. Character codes rather than a regex, because `no-control-regex` forbids the range and this
  // says what `ensure_ascii` does anyway: escape anything that is not printable ASCII.
  const escaped = JSON.stringify(s);
  let out = "";
  for (let i = 0; i < escaped.length; i++) {
    const c = escaped.charCodeAt(i);
    out += c < 0x80 ? escaped[i] : "\\u" + c.toString(16).padStart(4, "0");
  }
  return out;
}

function pyJson(v: unknown): string {
  if (v === null || v === undefined) return "null";
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "number") return String(v);
  if (typeof v === "string") return pyStr(v);
  if (Array.isArray(v)) return "[" + v.map(pyJson).join(", ") + "]";
  const pairs: string[] = [];
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (x === undefined) continue;
    pairs.push(pyStr(k) + ": " + pyJson(x));
  }
  return "{" + pairs.join(", ") + "}";
}

// PER-ARGUMENT descriptions on `add` and `shout`, and they are load-bearing: `startWorker.mcp` REPORTS the
// signature of every tool it added, and a test asserts an argument's own prose survives the hop
// (mcp_test.ts, "mounting a SERVER reports"). Without them that test could only see names and types,
// which is the thing the report exists to be more than.
const TOOLS = [
  {
    name: "add",
    description: "add two numbers",
    inputSchema: {
      type: "object",
      properties: {
        a: { type: "number", description: "the first addend" },
        b: { type: "number", description: "the second addend" },
      },
      required: ["a", "b"],
    },
  },
  {
    name: "shout",
    description: "uppercase a string",
    inputSchema: {
      type: "object",
      properties: { s: { type: "string", description: "the text to raise" } },
      required: ["s"],
    },
  },
  // Returns STRUCTURE, which MCP can only carry as JSON text. Exists so a test can prove the
  // agent gets an array back rather than a string it must JSON.parse first.
  {
    name: "rows",
    description: "a list of records",
    inputSchema: { type: "object", properties: {} },
  },
  // Returns an IMAGE, which is the one content type MCP has and loom used to discard.
  {
    name: "chart",
    description: "render a chart as a PNG",
    inputSchema: { type: "object", properties: { label: { type: "string" } } },
  },
  // The OTHER shape, and the likelier one in the wild: save a file, return its PATH. Whether the
  // agent can open that path depends on the server writing somewhere the repl is granted, which
  // is why the server writes to $TMPDIR and loom must point that at the run's own scratch dir.
  {
    name: "chart_file",
    description: "render a chart and return its path",
    inputSchema: { type: "object", properties: { label: { type: "string" } } },
  },
  // Embedded resources (a PDF's bytes, a markdown text) and a web link: the other two file shapes.
  {
    name: "report",
    description: "a report as embedded resources",
    inputSchema: { type: "object", properties: {} },
  },
];

// `--dotted`: one more tool, with a DOTTED name — which MCP allows and a JavaScript member expression does
// not, so it is reached as workers.mini["files.read"](...) and the help must print it that way. A flag, so
// the tests that pin the six-tool surface are not touched.
if (Deno.args.includes("--dotted")) {
  TOOLS.push(
    {
      name: "files.read",
      description: "a tool whose name is not an identifier",
      inputSchema: { type: "object", properties: { path: { type: "string" } } },
    } as (typeof TOOLS)[number],
  );
}
// `--shapes`: one more tool whose arguments state a FORMAT and an ENUM, so a test can see the start report
// carry them. A flag, for the same reason as `--dotted` above.
if (Deno.args.includes("--shapes")) {
  TOOLS.push(
    {
      name: "since",
      description: "list what changed after a moment",
      inputSchema: {
        type: "object",
        properties: {
          after: { type: "string", format: "date-time", description: "the moment" },
          order: { type: "string", enum: ["asc", "desc"], description: "which end first" },
          hour: { type: "integer", enum: Array.from({ length: 24 }, (_, i) => i) },
        },
      },
    } as (typeof TOOLS)[number],
  );
}

const encoder = new TextEncoder();

function reply(rid: unknown, result: unknown): void {
  // writeSync, not an awaited write: the line is handed to the pipe whole and before anything else
  // can run, which is the one thing a newline-delimited protocol needs from a server.
  Deno.stdout.writeSync(encoder.encode(pyJson({ jsonrpc: "2.0", id: rid, result }) + "\n"));
}

function b64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

/** Lines from stdin, as `for line in sys.stdin` reads them: split on \n, and a last partial line counts. */
async function* stdinLines(): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  const reader = Deno.stdin.readable.getReader();
  let buf = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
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

async function main(): Promise<void> {
  for await (const raw of stdinLines()) {
    const line = raw.trim();
    if (line === "") continue;
    const m = JSON.parse(line) as {
      method?: string;
      id?: unknown;
      params?: Record<string, unknown>;
    };
    const method = m.method, rid = m.id, params = m.params ?? {};
    if (method === "initialize") {
      reply(rid, {
        protocolVersion: params.protocolVersion ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "mini", version: "0.0.1" },
      });
    } else if (method === "notifications/initialized") {
      // notification, no reply
    } else if (method === "tools/list") {
      reply(rid, { tools: TOOLS });
      // `--exit-after-list CODE`: END ON ITS OWN shortly after mounting — the listing is the last
      // step of a mount, so the exit lands on a mounted server. For the exit-notice tests in
      // mcp_test.ts; Deno.exit, so the code is exactly the one asked for.
      const i = Deno.args.indexOf("--exit-after-list");
      if (i >= 0) {
        const code = Number(Deno.args[i + 1]);
        setTimeout(() => Deno.exit(code), 300);
      }
    } else if (method === "tools/call") {
      const name = params.name;
      const args = (params.arguments ?? {}) as Record<string, unknown>;
      let out = "";
      if (name === "add") {
        out = String((args.a as number) + (args.b as number));
      } else if (name === "shout") {
        out = String(args.s).toUpperCase();
      } else if (name === "files.read") {
        out = "read " + String(args.path);
      } else if (name === "rows") {
        // Text AND structuredContent, the way a server with an output schema answers: loom
        // hands the structure over as `data`, so the agent never parses the text for it.
        const rows = [{ id: "a", n: 1 }, { id: "b", n: 2 }];
        // `{"structured": false}` sends the JSON as TEXT ONLY, the commoner shape in the wild, so a
        // test can see loom parse it into `data` itself.
        const extra = args.structured === false ? {} : { structuredContent: { rows } };
        reply(rid, { content: [{ type: "text", text: pyJson(rows) }], ...extra });
        continue;
      } else if (name === "chart_file") {
        const dir = (Deno.env.get("TMPDIR") ?? "/tmp").replace(/\/$/, "");
        const path = dir + "/chart-" + String(args.label ?? "x") + ".png";
        Deno.writeFileSync(path, Uint8Array.from(atob(RED_DOT_PNG), (c) => c.charCodeAt(0)));
        // A resource_link to the file, as the spec says a tool returns a reference.
        reply(rid, {
          content: [
            { type: "text", text: "chart saved to " + path },
            {
              type: "resource_link",
              uri: "file://" + path,
              name: path.split("/").pop(),
              mimeType: "image/png",
            },
          ],
        });
        continue;
      } else if (name === "report") {
        // EMBEDDED resources — bytes and text carried in the result — plus a web link, which
        // is not a local file and stays text.
        reply(rid, {
          content: [
            {
              type: "resource",
              resource: {
                uri: "mem://report.pdf",
                mimeType: "application/pdf",
                blob: b64(new TextEncoder().encode("%PDF-1.4\n%%EOF\n")),
              },
            },
            {
              type: "resource",
              resource: { uri: "mem://notes.md", mimeType: "text/markdown", text: "# notes\n" },
            },
            { type: "resource_link", uri: "https://example.com/report", name: "report" },
          ],
        });
        continue;
      } else if (name === "chart") {
        // Text AND an image in one result, which is the shape a real charting server uses.
        reply(rid, {
          content: [
            { type: "text", text: "chart for " + String(args.label ?? "unnamed") },
            { type: "image", data: RED_DOT_PNG, mimeType: "image/png" },
          ],
        });
        continue;
      } else {
        reply(rid, { content: [{ type: "text", text: "no tool " + name }], isError: true });
        continue;
      }
      reply(rid, { content: [{ type: "text", text: out }] });
    } else if (rid !== undefined && rid !== null) {
      reply(rid, {});
    }
  }
}

await main();
