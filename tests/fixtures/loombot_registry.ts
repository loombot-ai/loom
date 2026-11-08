// A loombot to test against: a temp HOME, an index file under it, session directories made on demand, a
// real server over HTTP, and the sockets and frames a page would see.
//
// SPLIT 2026-10-10 (board t20261009-223009-ad45): `Fix`, `fixture`, `withServer` and the CLI-written
// conversations were the head of `loombot_disk_history_and_push_test.ts` — the fixture half of the disk
// world, used by that file and by the two page tests that also need a real registry.
//
// `WebItem` comes from `loombot/web_items.ts` and NOT from the `loombot/web.ts` barrel, which re-exports it
// alongside PANEL_JS and PAGE: importing the barrel here would put every test that uses this fixture on
// the page script's import graph, and a page-only change would select the disk tests.
import { Registry } from "../../loombot/registry.ts";
import { serveRegistry } from "../../loombot/serve.ts";
import { AUTH } from ".././authed.ts";
import { type WebItem } from "../../loombot/web_items.ts";
import { DEFAULT_MAX_CONTEXT } from "../../loom/worker/rollout.ts";
import { join } from "@std/path";
import { scratchDir } from "./scratch.ts";

/** One token for the file: the sockets and the server have to agree, and a literal per call site invites a typo. */
/**
 * The SCOPE this server runs in. A loombot is a daemon for one folder since 2026-09-23: `serveRegistry` takes
 * it, the picker may not leave it, and the session cookie’s NAME carries a hash of it so two instances on
 * one host cannot overwrite each other’s sessions (loombot/auth.ts `cookieName`).
 *
 * A FIXED string rather than the fixture’s temp dir: these tests project transcripts and push frames and
 * never reach the picker, so the scope is here to name the cookie — and one constant is what the socket
 * client and the server have to share.
 */
export const SCOPE = "/loombot-disk-history-test";

export interface Fix {
  reg: Registry;
  /**
   * START A SESSION, the way the page's first message does, and return what the panel calls it: an id and the
   * workdir every session of this fixture works in. The `name` is only a label a test reads in its own
   * output — a session has no directory to name, since 2026-11-08 the folders of one workdir ARE the list.
   */
  open: (name: string) => Promise<{ id: string; path: string }>;
  /**
   * A SECOND Registry over the same WORKDIR — what a RESTART of loombot is: the folders under
   * `<workdir>/.loom/sessions/` are the whole list, so everything about a row (including its place in the
   * order) has to be recoverable from the session's own folder.
   */
  restart: () => Registry;
  cleanup: () => Promise<void>;
}

/**
 * A temp HOME and a temp WORKDIR, with the sessions made on demand inside it.
 *
 * `sessionOptions` is spelled exactly as `serve.ts` spells it — no `sessionFile`, and a `workdir` that is not
 * the workdir at all. That is the point of the fixture: the registry has to resolve the conversation path and
 * the workdir from the SESSION's workdir, because no caller will. HOME is a temp directory for the same
 * reason it always was: no test may write a person's config, devices or library.
 */
export const SWITCHED_MAX_CONTEXT = 567_890;

export async function fixture(steps?: unknown[]): Promise<Fix> {
  const root = await scratchDir("loombot_disk_");
  const home = join(root, "home");
  await Deno.mkdir(home, { recursive: true });
  const script = join(root, "s.json");
  await Deno.writeTextFile(
    script,
    JSON.stringify(steps ?? Array.from({ length: 20 }, () => ({ final: "ACK" }))),
  );
  // HONOURS `model` (Xiaohu, 2026-10-11): a session may name its own model, and `Registry.setModel` and
  // `start()` both ask through this one door with `{id, path, model}`. An arrow that ignored the argument
  // silently handed every session the machine default, which made a handover look like a no-op.
  const sessionOptions = (o?: { id: string; path: string; model?: string }) => ({
    // A SESSION THAT NAMES A MODEL GETS A WINDOW NOTHING ELSE HAS (Xiaohu, 2026-10-15). The real
    // resolution reads it off the model ENTRY, so a fixture that returned one number for every model
    // could not tell "the session adopted the new window" from "nothing happened". This number is
    // deliberately not DEFAULT_MAX_CONTEXT and appears nowhere else.
    maxContext: o?.model ? SWITCHED_MAX_CONTEXT : DEFAULT_MAX_CONTEXT,
    workdir: join(root, "not-a-workspace"),
    provider: o?.model ?? `scripted:${script}`,
    task: "",
    mode: "interactive" as const,
  });
  const reg = new Registry({ workdir: root, home, sessionOptions });
  return {
    reg,
    restart: () => new Registry({ workdir: root, home, sessionOptions }),
    open: (_name: string) => {
      // ONE WORKDIR, MANY SESSIONS: `create` makes the folder itself, and every row of this fixture carries
      // the same `path` — which is what the panel shows without drawing it.
      const r = reg.create();
      if (!r.ok) throw new Error(r.reason);
      return Promise.resolve({ id: r.sess.id, path: root });
    },
    cleanup: async () => {
      await reg.closeAll();
      await Deno.remove(root, { recursive: true }).catch(() => {});
    },
  };
}

/**
 * The conversation path for the session created in `ws`, spelled out here rather than asked of the code
 * under test. The folder is named after the SESSION ID — which for a directory `x/api` is `api` — because
 * that is what lets two sessions work in one directory without sharing a transcript (2026-10-01).
 */
// **THE FOLDER IS THE SESSION'S ID**, which is a stamp and NOT the directory's name: a session's id and the
// directory it works in are two different things since 2026-10-01, so the caller's id has to be passed in.
// Spelling the path here rather than asking the code under test is deliberate — this is the file the CLI
// and loombot have to agree about.
export function convoPath(ws: { id: string; path: string }): string {
  return join(ws.path, ".loom", "sessions", ws.id, "conversation.jsonl");
}

/** A conversation in the shape the `loom` CLI writes it: the session FOLDER, with conversation.jsonl in it. */
export async function writeCliSession(
  ws: { id: string; path: string },
  lines: unknown[],
): Promise<string> {
  const path = convoPath(ws);
  await Deno.mkdir(join(path, ".."), { recursive: true });
  await Deno.writeTextFile(path, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  return path;
}

// `until` is shared — tests/poll.ts. The copy here threw "timed out waiting for a condition", which
// named neither the condition nor the caller; the shared one takes the name as its first argument.

export const HIST = [
  { role: "user", from: "human", content: "REMEMBER-ME-FROM-DISK" },
  { role: "assistant", from: "agent", content: "I-ANSWERED-EARLIER" },
];

/**
 * The transcript Xiaohu's report is about: a turn that called a tool and made no picture, then a turn
 * whose tool result carries one. Written in the shape the CLI writes it, because the defect is in how the
 * projection pairs items back to messages, and a shorter fixture cannot express a pairing.
 */
export const PICTURE_HIST = [
  { role: "user", from: "human", content: "add them up" },
  {
    role: "assistant",
    from: "agent",
    content: "",
    tool_calls: [{
      id: "t1",
      type: "function",
      function: { name: "repl_run", arguments: '{"code":"return 1 + 1"}' },
    }],
  },
  {
    role: "tool",
    from: "tool",
    name: "repl_run",
    tool_call_id: "t1",
    content: '2{"elapsed_ms":4}',
  },
  { role: "assistant", from: "agent", content: "two" },
  { role: "user", from: "human", content: "now show me the dot" },
  {
    role: "assistant",
    from: "agent",
    content: "",
    tool_calls: [{
      id: "t2",
      type: "function",
      function: { name: "repl_run", arguments: '{"code":"return await read(dot.png)"}' },
    }],
  },
  {
    role: "tool",
    from: "tool",
    name: "repl_run",
    tool_call_id: "t2",
    content: [
      { type: "text", text: '[attachment 1](image){"elapsed_ms":68,"returned":true}' },
      // A REAL 1x1 PNG, so the data URL the page builds is one a browser would actually decode.
      {
        type: "image",
        media_type: "image/png",
        data:
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAEAQH/7gAWxAAAAABJRU5ErkJggg==",
      },
    ],
  },
  { role: "assistant", from: "agent", content: "there it is" },
];
/** The server, with the same fixture registry. Mirrors `app_route_test.ts` so the teardown is identical. */
export async function withServer(
  fn: (base: string, f: Fix) => Promise<void>,
  steps?: unknown[],
): Promise<void> {
  const f = await fixture(steps);
  // A real token, because loombot has no unauthenticated mode since the login form landed — this used to pass
  // "", which `serveRegistry` now throws on. The sockets below carry the cookie themselves through
  // `tests/authed.ts`, which is what a browser does from its cookie jar.
  const server = serveRegistry(f.reg, 0, { ...AUTH, scope: SCOPE });
  const port = (server.addr as Deno.NetAddr).port;
  try {
    await fn(`127.0.0.1:${port}`, f);
  } finally {
    await server.shutdown();
    await f.cleanup();
  }
}
/**
 * A TURN HELD OPEN by a repl_run that waits for a file the test writes: the root is mid-turn for exactly as
 * long as the test wants, with no timing guess in it.
 */
export const HOLD = {
  tool: "repl_run",
  args: {
    code: 'while (!(await Deno.stat("gate").then(() => true, () => false))) ' +
      'await new Promise((r) => setTimeout(r, 30)); return "released"',
  },
};

/** How many times a string occurs in a frame's log plus its queued list — what the page will draw. */
export function drawnCount(
  frame: { items: WebItem[]; queued?: WebItem[] },
  needle: string,
): number {
  return [...frame.items, ...(frame.queued ?? [])].filter((it) =>
    JSON.stringify(it).includes(needle)
  ).length;
}
