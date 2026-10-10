// A mocked email domain, as a stdio MCP server.
//
//   deno run -A servers/email.ts --state /state/email
//
// Two properties make it usable as evaluation ground truth:
//
//  1. **State lives outside the workdir.** `--state` points somewhere the agent's own
//     sandbox does not reach (`/state/...`, never `/app`), so the only way to change an
//     inbox is to call a tool. An agent that edited the JSON directly would be scoring
//     itself.
//  2. **Persist-on-write.** Every mutating tool writes the whole state back immediately, so
//     the dir is *always* the current dump and the verifier needs no "finish" verb — which
//     is good, because an agent that crashes or is killed never calls one.
import { serveStdio, type ToolDef } from "./stdio.ts";

interface Mail {
  id: string;
  from: string;
  to: string;
  subject: string;
  body: string;
  /** ISO 8601. Seeded fixtures use the task's clock (see FAKETIME). */
  date: string;
  /** Inbox only. `read` flips it, which is what makes "unread" mean anything. */
  read?: boolean;
  /** Workspace-relative paths, recorded verbatim — see `send`. */
  attachments?: string[];
}

interface State {
  inbox: Mail[];
  sent: Mail[];
}

// Argv and paths by hand, so `servers/` needs NO import map. These files get copied into
// images and launched by absolute path from an arbitrary cwd, where Deno's config discovery
// (cwd upwards, not entry-file upwards) would not find one — and a `jsr:` fetch would fail
// anyway inside a trial, whose seeded clock invalidates TLS. Self-contained is simpler than
// any of the fixes for that.
const flag = Deno.args.indexOf("--state");
// "" rather than undefined: the guard below exits, but TypeScript does not carry that
// narrowing into save()'s closure, and `dir!` would hide a real mistake later.
const dir = (flag >= 0 ? Deno.args[flag + 1] : "") ?? "";
if (!dir) {
  console.error("email: --state DIR is required (and must be outside the agent's workdir)");
  Deno.exit(2);
}

const file = `${dir.replace(/\/+$/, "")}/state.json`;
const state: State = load();

function load(): State {
  try {
    const raw = JSON.parse(Deno.readTextFileSync(file)) as Partial<State>;
    return { inbox: raw.inbox ?? [], sent: raw.sent ?? [] };
  } catch {
    // A missing seed is an empty mailbox, not an error: a task may want one.
    return { inbox: [], sent: [] };
  }
}

function save(): void {
  Deno.mkdirSync(dir, { recursive: true });
  Deno.writeTextFileSync(file, JSON.stringify(state, null, 2) + "\n");
}

/** What a listing shows: enough to choose what to read, never the body. */
const summary = (m: Mail) => ({
  id: m.id,
  from: m.from,
  subject: m.subject,
  date: m.date,
  read: m.read === true,
  ...(m.attachments?.length ? { attachments: m.attachments } : {}),
});

const tools: Record<string, ToolDef> = {
  list: {
    description:
      "List messages in a mailbox, newest first. Returns summaries without bodies — use read(id) for one. Filter with unread_only to see what has not been opened.",
    inputSchema: {
      type: "object",
      properties: {
        mailbox: { type: "string", enum: ["inbox", "sent"], description: "Default 'inbox'." },
        unread_only: { type: "boolean", description: "Inbox only. Default false." },
      },
    },
    fn: (a: { mailbox?: string; unread_only?: boolean }) => {
      const box = a?.mailbox === "sent" ? state.sent : state.inbox;
      const rows = a?.unread_only ? box.filter((m) => m.read !== true) : box;
      return [...rows].sort((x, y) => y.date.localeCompare(x.date)).map(summary);
    },
  },

  read: {
    description:
      "Read one message in full, by id. This MARKS IT READ — the mailbox changes, so a later list(unread_only=true) will not show it.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", description: "Message id from list()." } },
      required: ["id"],
    },
    fn: (a: { id?: string }) => {
      const m = state.inbox.find((x) => x.id === a?.id) ??
        state.sent.find((x) => x.id === a?.id);
      if (!m) throw new Error(`no message with id '${a?.id}'`);
      if (state.inbox.includes(m) && m.read !== true) {
        m.read = true;
        save();
      }
      return m;
    },
  },

  send: {
    description:
      "Send a message. Attachments are workdir-relative paths. They are recorded as given and NOT checked to exist — a wrong path is a wrong answer, not a tool error.",
    inputSchema: {
      type: "object",
      properties: {
        to: { type: "string", description: "Recipient address." },
        subject: { type: "string" },
        body: { type: "string" },
        attachments: {
          type: "array",
          items: { type: "string" },
          description: "Workspace-relative file paths, e.g. note/summary.md.",
        },
      },
      required: ["to", "subject", "body"],
    },
    fn: (a: { to?: string; subject?: string; body?: string; attachments?: string[] }) => {
      if (!a?.to) throw new Error("send: 'to' is required");
      const mail: Mail = {
        id: `sent-${state.sent.length + 1}`,
        from: Deno.env.get("EMAIL_ME") ?? "me@loom.com",
        to: a.to,
        subject: a.subject ?? "",
        body: a.body ?? "",
        // The environment's clock, which a task seeds (FAKETIME). Same "now" the agent sees.
        date: new Date().toISOString(),
        ...(a.attachments?.length ? { attachments: a.attachments } : {}),
      };
      state.sent.push(mail);
      save();
      return { id: mail.id, status: "sent" };
    },
  },
};

await serveStdio(tools);
