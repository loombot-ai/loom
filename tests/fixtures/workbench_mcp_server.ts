/**
 * A stdio MCP server whose tools are shaped like WorkBench's: real argument names, and between them a
 * required and an optional argument, an enum, a union (`["integer", "null"]`), an array and a nested object.
 * Each description opens with one sentence and says more after it.
 *
 *   deno run -A workbench_mcp_server.ts [--instructions]
 *
 * `--instructions` puts `INSTRUCTIONS` in its `initialize` result, as a server says what it is for.
 */

/** What the server says it is for, when started with `--instructions`. */
export const INSTRUCTIONS =
  "Tools for a small office: email, calendar and a CRM. Search before you add.";

const str = (description: string) => ({ type: "string", description });

export const TOOLS = [
  {
    name: "email_get_email_information_by_id",
    description: "Retrieves specific details of an email by its ID. Fails on an unknown ID.",
    inputSchema: {
      type: "object",
      properties: {
        email_id: str("the 8-digit ID of the email"),
        field: str("sender, subject or body"),
      },
      required: ["email_id", "field"],
    },
  },
  {
    name: "email_search_emails",
    description: "Searches emails by subject, body or sender. Every word of the query must match.",
    inputSchema: {
      type: "object",
      properties: {
        query: str("words to search for"),
        date_min: str("a date in YYYY-MM-DD format"),
        page: { type: ["integer", "null"], description: "which page of 5 results" },
      },
      required: [] as string[],
    },
  },
  {
    name: "email_send_email",
    description: "Sends an email. The recipients must be addresses.",
    inputSchema: {
      type: "object",
      properties: {
        recipients: { type: "array", items: { type: "string" }, description: "email addresses" },
        subject: str("the subject line"),
        body: str("the message"),
      },
      required: ["recipients", "subject"],
    },
  },
  {
    name: "customer_relationship_manager_add_customer",
    description: "Adds a new customer record. A name without a status is refused.",
    inputSchema: {
      type: "object",
      properties: {
        customer_name: str("the customer's full name"),
        status: {
          type: "string",
          enum: ["Qualified", "Won", "Lost", "Lead", "Proposal"],
          description: "where the customer is in the pipeline",
        },
        notes: str("anything else worth keeping"),
      },
      required: ["customer_name", "status"],
    },
  },
  {
    name: "calendar_create_event",
    description: "Creates a calendar event. Times are local.",
    inputSchema: {
      type: "object",
      properties: {
        event_name: str("what the event is called"),
        when: {
          type: "object",
          properties: { start: str("YYYY-MM-DD HH:MM"), end: str("YYYY-MM-DD HH:MM") },
          required: ["start"],
          description: "when it starts and, optionally, ends",
        },
      },
      required: ["event_name", "when"],
    },
  },
  {
    name: "company_directory_find_email_address",
    description: "Finds the email address of an employee by their name.",
    inputSchema: {
      type: "object",
      properties: { name: str("the employee's name, or part of it") },
      required: ["name"],
    },
  },
];

if (import.meta.main) {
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
          serverInfo: { name: "workbench", version: "0.0.1" },
          ...(Deno.args.includes("--instructions") ? { instructions: INSTRUCTIONS } : {}),
        });
      } else if (m.method === "tools/list") reply(m.id, { tools: TOOLS });
      else if (m.method === "tools/call") reply(m.id, { content: [{ type: "text", text: "ok" }] });
      else if (m.id !== undefined && m.id !== null) reply(m.id, {});
    }
  }
}
