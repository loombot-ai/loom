/**
 * A stdio MCP server whose 27 tools are shaped like WorkBench's (email, calendar, analytics, project
 * management, CRM, directory): real argument names and types (one a union, `["integer", "null"]`), and docstring-length descriptions, so the
 * whole surface is well past a start report's cap. `huge` as the first argument gives the FIRST tool a
 * 20,000-character description.
 *
 *   deno run -A workbench_mcp_server.ts [huge]
 */

type Arg = [name: string, type: string, required: boolean, description: string];
const tool = (name: string, what: string, args: Arg[]) => ({
  name,
  description: what + "\n\nArgs:\n" +
    args.map(([n, t, , d]) => "    " + n + " (" + t + "): " + d).join("\n") +
    "\n\nReturns:\n    A message saying whether it worked, or the matching records as a list of " +
    "dictionaries. Fails with a message naming the first missing or invalid field.",
  inputSchema: {
    type: "object",
    properties: Object.fromEntries(
      args.map((
        [n, t, , d],
      ) => [
        n,
        t === "status"
          ? { type: "string", enum: STATUS, description: d }
          : { type: t.includes("|") ? t.split("|") : t, description: d },
      ]),
    ),
    required: args.filter((a) => a[2]).map((a) => a[0]),
  },
});
/** Fewer than help's 10 shown enum values, so a test can expect every one. */
const STATUS = ["Qualified", "Won", "Lost", "Lead", "Proposal"];
const date = (n: string, req = false): Arg => [n, "string", req, "a date in YYYY-MM-DD format"];

export const TOOLS = [
  tool("email_get_email_information_by_id", "Retrieves specific details of an email by its ID.", [[
    "email_id",
    "string",
    true,
    "the 8-digit ID of the email",
  ], ["field", "string", true, "the field to return: sender, subject, sent_datetime, body"]]),
  tool(
    "email_search_emails",
    "Searches for emails matching the given query across subject, body, or sender fields. An email matches if every word of the query is found.",
    [["query", "string", false, "words to search for"], date("date_min"), date("date_max"), [
      "page",
      "integer",
      false,
      "which page of 5 results",
    ]],
  ),
  tool(
    "email_send_email",
    "Sends an email to the specified recipient. Look up the address with company_directory_find_email_address first.",
    [["recipient", "string", true, "the email address of the recipient"], [
      "subject",
      "string",
      true,
      "the subject line",
    ], ["body", "string", true, "the body text"]],
  ),
  tool("email_delete_email", "Deletes an email by its ID.", [[
    "email_id",
    "string",
    true,
    "the 8-digit ID of the email",
  ]]),
  tool("email_forward_email", "Forwards an email to the specified recipient.", [[
    "email_id",
    "string",
    true,
    "the 8-digit ID of the email",
  ], ["recipient", "string", true, "the email address of the recipient"]]),
  tool("email_reply_email", "Replies to an email by its ID.", [[
    "email_id",
    "string",
    true,
    "the 8-digit ID of the email",
  ], ["body", "string", true, "the body text"]]),
  tool("calendar_get_event_information_by_id", "Returns the event for a given ID.", [[
    "event_id",
    "string",
    true,
    "the 8-digit ID of the event",
  ], [
    "field",
    "string",
    true,
    "the field to return: event_name, participant_email, event_start, duration",
  ]]),
  tool("calendar_search_events", "Returns the events for a given query, with pagination.", [
    ["query", "string", false, "words to search for"],
    ["time_min", "string", false, "lower bound, YYYY-MM-DD HH:MM:SS"],
    ["time_max", "string", false, "upper bound, YYYY-MM-DD HH:MM:SS"],
    ["page", "integer|null", false, "which page of 5 results"],
  ]),
  tool("calendar_create_event", "Creates a new event.", [
    ["event_name", "string", true, "the name of the event"],
    ["participant_email", "string", true, "the email address of the participant"],
    ["event_start", "string", true, "the start time, YYYY-MM-DD HH:MM:SS"],
    ["duration", "string", true, "the length in minutes"],
  ]),
  tool("calendar_delete_event", "Deletes an event.", [[
    "event_id",
    "string",
    true,
    "the 8-digit ID of the event",
  ]]),
  tool("calendar_update_event", "Updates an event.", [
    ["event_id", "string", true, "the 8-digit ID of the event"],
    ["field", "string", true, "the field to update"],
    ["new_value", "string", true, "the new value of the field"],
  ]),
  tool("analytics_engaged_users_count", "Returns the number of engaged users on a given date.", [
    date("time_min", true),
    date("time_max", true),
  ]),
  tool(
    "analytics_get_visitor_information_by_id",
    "Returns the analytics data for a given visitor ID.",
    [["visitor_id", "string", true, "the ID of the visitor"]],
  ),
  tool(
    "analytics_create_plot",
    "Plots the analytics data for a given time range and value. Creates a file the grader can see.",
    [date("time_min", true), date("time_max", true), [
      "value_to_plot",
      "string",
      true,
      "total_visits, session_duration_seconds, user_engaged, or a traffic source",
    ], ["plot_type", "string", true, "bar, line, scatter or histogram"]],
  ),
  tool(
    "analytics_traffic_source_count",
    "Returns the number of visits from a traffic source in a time range.",
    [date("time_min", true), date("time_max", true), [
      "traffic_source",
      "string",
      true,
      "direct, referral, search engine or social media",
    ]],
  ),
  tool(
    "analytics_total_visits_count",
    "Returns the number of visits on each day in a time range.",
    [date("time_min", true), date("time_max", true)],
  ),
  tool(
    "analytics_get_average_session_duration",
    "Returns the average session duration in a time range.",
    [date("time_min", true), date("time_max", true)],
  ),
  tool(
    "project_management_get_task_information_by_id",
    "Returns the task information for a given ID.",
    [["task_id", "string", true, "the 8-digit ID of the task"], [
      "field",
      "string",
      true,
      "the field to return",
    ]],
  ),
  tool("project_management_search_tasks", "Searches for tasks matching every argument given.", [
    ["task_name", "string", false, "the name of the task"],
    ["assigned_to_email", "string", false, "the assignee's email"],
    ["list_name", "string", false, "Backlog, In Progress, In Review or Completed"],
    date("due_date"),
    ["board", "string", false, "the board: Back end, Front end or Design"],
  ]),
  tool("project_management_create_task", "Creates a new task.", [
    ["task_name", "string", true, "the name of the task"],
    ["assigned_to_email", "string", true, "the assignee's email"],
    ["list_name", "string", true, "Backlog, In Progress, In Review or Completed"],
    date("due_date", true),
    ["board", "string", true, "the board"],
  ]),
  tool("project_management_delete_task", "Deletes a task by ID.", [[
    "task_id",
    "string",
    true,
    "the 8-digit ID of the task",
  ]]),
  tool("project_management_update_task", "Updates a task by ID.", [
    ["task_id", "string", true, "the 8-digit ID of the task"],
    ["field", "string", true, "the field to update"],
    ["new_value", "string", true, "the new value of the field"],
  ]),
  tool(
    "customer_relationship_manager_search_customers",
    "Searches for customers matching every argument given.",
    [
      ["customer_name", "string", false, "the customer's name"],
      ["customer_email", "string", false, "the customer's email"],
      ["product_interest", "string", false, "Software, Hardware, Services, Consulting or Training"],
      ["status", "status", false, "the customer's status"],
      ["assigned_to_email", "string", false, "the owning salesperson's email"],
      date("last_contact_date_min"),
      date("last_contact_date_max"),
      ["follow_up_by_min", "string", false, "YYYY-MM-DD"],
      ["follow_up_by_max", "string", false, "YYYY-MM-DD"],
      ["page", "integer", false, "which page of 5 results"],
    ],
  ),
  tool("customer_relationship_manager_update_customer", "Updates a customer record by ID.", [
    ["customer_id", "string", true, "the ID of the customer"],
    ["field", "string", true, "the field to update"],
    ["new_value", "string", true, "the new value of the field"],
  ]),
  tool(
    "customer_relationship_manager_add_customer",
    "Adds a new customer record. Status must be one of the listed values, capitalised.",
    [
      ["customer_name", "string", true, "the customer's name"],
      ["assigned_to_email", "string", true, "the owning salesperson's email"],
      ["status", "status", true, "the customer's status"],
      ["customer_email", "string", false, "the customer's email"],
      ["customer_phone", "string", false, "the customer's phone"],
      date("last_contact_date"),
      ["product_interest", "string", false, "Software, Hardware, Services, Consulting or Training"],
      ["notes", "string", false, "free text"],
      ["follow_up_by", "string", false, "YYYY-MM-DD"],
    ],
  ),
  tool("customer_relationship_manager_delete_customer", "Deletes a customer record by ID.", [[
    "customer_id",
    "string",
    true,
    "the ID of the customer",
  ]]),
  tool(
    "company_directory_find_email_address",
    "Finds the email address of an employee by their name.",
    [["name", "string", true, "the employee's name, or part of it"]],
  ),
];

if (import.meta.main) {
  if (Deno.args[0] === "huge") TOOLS[0].description += " Very long notes.".repeat(1200);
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
        });
      } else if (m.method === "tools/list") reply(m.id, { tools: TOOLS });
      else if (m.method === "tools/call") reply(m.id, { content: [{ type: "text", text: "ok" }] });
      else if (m.id !== undefined && m.id !== null) reply(m.id, {});
    }
  }
}
