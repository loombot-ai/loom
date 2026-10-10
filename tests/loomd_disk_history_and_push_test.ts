// The two bugs Xiaohu reported on 2026-09-21: a session resumed from disk showed no history, and a text
// selection vanished while the UI flickered. Separate causes, one report, so they are pinned together.
//
// REWORKED 2026-09-22 for d11f5de, ONE AGENT PER WORKSPACE: the ids below used to be session names typed into
// loomd, and each is now a DIRECTORY that was opened. The bug this file is about survived the redesign as a
// question — is the session opened at the file the list read? — so the tests are the same tests against the
// new model, not new ones.
//
// Every test here was checked by BREAKING the thing it is about and confirming it fails — the mutants are
// named in each test, because a guard nothing can violate is not a test.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { until } from "./poll.ts";
import { Registry } from "../loomd/registry.ts";
import { serveRegistry } from "../loomd/serve.ts";
import { AUTH, authedFetch, authedSocket, opened } from "./authed.ts";

/** One token for the file: the sockets and the server have to agree, and a literal per call site invites a typo. */
/**
 * The SCOPE this server runs in. A loomd is a daemon for one folder since 2026-09-23: `serveRegistry` takes
 * it, the picker may not leave it, and the session cookie’s NAME carries a hash of it so two instances on
 * one host cannot overwrite each other’s sessions (loomd/auth.ts `cookieName`).
 *
 * A FIXED string rather than the fixture’s temp dir: these tests project transcripts and push frames and
 * never reach the picker, so the scope is here to name the cookie — and one constant is what the socket
 * client and the server have to share.
 */
const SCOPE = "/loomd-disk-history-test";
import { PAGE, projectRich, type WebItem } from "../loomd/web.ts";

import { PAGE_SCRIPT, withoutImports } from "./page_script.ts";
import { listSessions } from "../loom/sessions.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { EMPHASIS_EXAMPLES } from "./fixtures/commonmark_emphasis.ts";

interface Fix {
  reg: Registry;
  /** Open a directory as a workspace, the way "open workspace" does, and return what the panel calls it. */
  open: (name: string) => Promise<{ id: string; path: string }>;
  /**
   * A SECOND Registry over the same index file — what a RESTART of loomd is, as far as the panel is
   * concerned: the index is the only thing loomd keeps of its own, so everything else about a row
   * (including its place in the order) has to be recoverable from the session's own directory.
   */
  restart: () => Registry;
  cleanup: () => Promise<void>;
}

/**
 * A temp HOME, an index file under it, and session directories made on demand.
 *
 * `sessionOptions` is spelled exactly as `serve.ts` spells it — no `sessionFile`, and a `workdir` that is not
 * a workspace at all. That is the point of the fixture: the registry has to resolve the conversation path and
 * the workdir from the WORKSPACE, because no caller will. And the index goes under the temp HOME, because
 * production is ~/.loom/loomd/sessions.json and no test may write a person panel.
 */
async function fixture(steps?: unknown[]): Promise<Fix> {
  const root = await Deno.makeTempDir({ prefix: "loomd_disk_" });
  const home = join(root, "home");
  await Deno.mkdir(home, { recursive: true });
  const script = join(root, "s.json");
  await Deno.writeTextFile(
    script,
    JSON.stringify(steps ?? Array.from({ length: 20 }, () => ({ final: "ACK" }))),
  );
  const indexFile = join(home, ".loom", "loomd", "sessions.json");
  const sessionOptions = () => ({
    maxContext: DEFAULT_MAX_CONTEXT,
    workdir: join(root, "not-a-workspace"),
    provider: `scripted:${script}`,
    task: "",
    mode: "interactive" as const,
  });
  const reg = new Registry({ indexFile, home, sessionOptions });
  return {
    reg,
    restart: () => new Registry({ indexFile, home, sessionOptions }),
    open: async (name: string) => {
      const path = join(root, name);
      await Deno.mkdir(path, { recursive: true });
      const r = reg.create(path);
      if (!r.ok) throw new Error(r.reason);
      return { id: r.sess.id, path };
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
// and loomd have to agree about.
function convoPath(ws: { id: string; path: string }): string {
  return join(ws.path, ".loom", "sessions", ws.id, "conversation.jsonl");
}

/** A conversation in the shape the `loom` CLI writes it: the session FOLDER, with conversation.jsonl in it. */
async function writeCliSession(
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

const HIST = [
  { role: "user", from: "human", content: "REMEMBER-ME-FROM-DISK" },
  { role: "assistant", from: "agent", content: "I-ANSWERED-EARLIER" },
];

Deno.test("registry: a conversation the CLI wrote in the session's directory RESUMES, not starts fresh beside it", async () => {
  // The reported symptom, at its real cause. `list()` folds in `listSessions`, which lists both on-disk
  // shapes; the call site only ever spelled one of them. So a conversation started by `loom` in that
  // directory was listed, clicked, opened at a path that does not exist, and `loadSession` returned [] for it
  // without complaint — the history was gone and the page was greeted as a new conversation.
  //
  // Since d11f5de there is ONE spelling, `conversationFile`, and `loom --session <id>` in that directory is
  // the same file — the folder inside `.loom/sessions/` is named after the session id and nothing else. MUTANT: `Session.open(this.opts.sessionOptions(...))` with no override, so the caller
  // spelling wins. Fails here — measured, because that is what the landed code did.
  const f = await fixture();
  try {
    const ws = await f.open("cli-made");
    await writeCliSession(ws, HIST);

    const row = f.reg.list().find((r) => r.id === ws.id);
    assert(row, "the workspace is listed");
    assertEquals(
      row.turns,
      1,
      "and the list says it has its one request — so a blank page contradicts the list",
    );

    const s = await f.reg.open(ws.id);
    const opened = JSON.stringify(f.reg.items(ws.id));
    assertStringIncludes(opened, "REMEMBER-ME-FROM-DISK", "the resumed request is on the page");
    assertStringIncludes(opened, "I-ANSWERED-EARLIER", "and so is the reply");
    assert(
      !opened.includes("Welcome to loom"),
      "a resumed conversation is not greeted as a new one",
    );

    // The consequence that made this worse than a blank page: the first reply used to write a second file
    // BESIDE the folder, giving one conversation two files. `listSessions` then returned it as two rows —
    // the second account of one conversation that `transcript.ts` and `web.ts` exist to make unrepresentable.
    s.send("a-brand-new-turn");
    await until(
      "the ACK to land in the workspace's items",
      () => JSON.stringify(f.reg.items(ws.id)).includes("ACK"),
      () => JSON.stringify(f.reg.items(ws.id)),
    );
    await f.reg.close(ws.id);
    const names = [...Deno.readDirSync(join(ws.path, ".loom", "sessions"))].map((e) => e.name)
      .sort();
    assertEquals(
      names,
      [ws.id],
      `no second file for one session, got ${JSON.stringify(names)}`,
    );
    assertEquals(
      listSessions(ws.path).filter((i) => i.id === ws.id).length,
      1,
      "one session, one conversation on disk",
    );
    // And the new turn landed in the file that already held the history, not in a fresh one.
    const body = await Deno.readTextFile(convoPath(ws));
    assertStringIncludes(body, "REMEMBER-ME-FROM-DISK", "the old history is still there");
    assertStringIncludes(body, "a-brand-new-turn", "and the new turn was appended to it");
  } finally {
    await f.cleanup();
  }
});

Deno.test("registry: a session that is not loaded projects its file, and the same items a loaded one does", async () => {
  // The other half of symptom 1, and the one `/stop` hits: `items()` used to return [] whenever no Session
  // was loaded, so stopping an agent blanked the transcript of the conversation you had just been reading,
  // though nothing had been lost.
  //
  // The equality is the load-bearing assertion. It is what says this is not a SECOND ACCOUNT: the closed
  // path reads the same bytes with the same reader and runs the same projection, so it cannot disagree with
  // the open path about what was said.
  //
  // MUTANT: `if (!s) return [];` in `items()`. Fails here.
  const f = await fixture();
  try {
    const ws = await f.open("closed-one");
    await writeCliSession(ws, HIST);

    const fromDisk = f.reg.items(ws.id);
    assertStringIncludes(JSON.stringify(fromDisk), "REMEMBER-ME-FROM-DISK");
    assert(
      !JSON.stringify(fromDisk).includes("Welcome to loom"),
      "still NO greeting when closed: with no session there is no provider to name",
    );

    await f.reg.open(ws.id);
    const fromLive = f.reg.items(ws.id);
    assertEquals(
      fromLive,
      fromDisk,
      "loaded and not loaded project identical items — one account of the conversation, not two",
    );

    // And after a stop the history is still on screen rather than blanked. Compared against the LIVE array,
    // so this cannot pass by handing back the same object the closed path already returned.
    await f.reg.close(ws.id);
    assertEquals(
      f.reg.items(ws.id),
      fromLive,
      "stopping an agent does not erase its transcript",
    );
  } finally {
    await f.cleanup();
  }
});

Deno.test("registry: a closed conversation that does not PARSE projects a notice naming the file, and never throws", async () => {
  // Found in the loomd review (2026-09-25). `diskItems` rethrew anything but an unconverted file, and it
  // runs on the push loop's timer: a torn last line (a writer killed mid-append) in a closed workspace one
  // tab was watching made loomd EXIT within one tick, every workspace's agents with it.
  //
  // MUTANT: `if (!(e instanceof UnconvertedConversationError)) throw e;` back in `diskItems`. Fails here.
  const f = await fixture();
  try {
    const ws = await f.open("torn");
    const path = await writeCliSession(ws, HIST);
    await Deno.writeTextFile(path, '{"role":"assistant","from":"ag', { append: true });
    const items = f.reg.items(ws.id);
    assertEquals(items.length, 1, "one notice, not a throw and not a blank page");
    assertEquals(items[0].kind, "notice");
    const said = JSON.stringify(items[0].blocks);
    assertStringIncludes(
      said,
      path,
      "the notice names the file, so a person can go and look at it",
    );
    assertStringIncludes(said, "cannot read the conversation");
  } finally {
    await f.cleanup();
  }
});

Deno.test("registry: a workspace with no conversation projects nothing, and is not greeted", async () => {
  // The half of the old rule that WAS load-bearing, kept: a greeting names a provider, and a workspace that
  // is not loaded has none. Nothing on disk means nothing to show — not a banner claiming otherwise.
  //
  // MUTANT: returning `[welcomeItem(...)]` from `diskItems` when there is no file. Fails here.
  const f = await fixture();
  try {
    const ws = await f.open("nothing-said-here");
    assertEquals(f.reg.items(ws.id), [], "no file, no items, no greeting");
    assertEquals(
      f.reg.items("not-a-workspace-at-all"),
      [],
      "and an id that is no workspace is empty too",
    );
  } finally {
    await f.cleanup();
  }
});

/**
 * The transcript Xiaohu's report is about: a turn that called a tool and made no picture, then a turn
 * whose tool result carries one. Written in the shape the CLI writes it, because the defect is in how the
 * projection pairs items back to messages, and a shorter fixture cannot express a pairing.
 */
const PICTURE_HIST = [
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
      function: { name: "repl_run", arguments: '{"code":"return attach(dot.png)"}' },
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

/**
 * A picture is rendered in the turn that MADE it, in the projection and on the page.
 *
 * Xiaohu, 2026-09-23: "I didn't see any of the images in the previous session. Now that I restart, I see
 * many images in the chat history." Two disagreeing render paths were suspected and there is only one —
 * `projectRich`, reached identically for an open agent and a closed one — so those are two views of ONE
 * defect. `machineryFor` advanced its cursor by the machine item's `count`, which counts machinery LINES,
 * across a list that held only machinery MESSAGES. An assistant's tool CALL is a line with no message of
 * its own, so the cursor ran one slot ahead per tool call and, from the SECOND machine item on, read the
 * wrong window: the picture rendered against an item EARLIER than the one it happened in — never at the
 * bottom of a running session where the person who asked for it is looking, and scattered up the history
 * that a restart then scrolls through.
 *
 * MUTANT: filter `machinery` to messages again, dropping the `undefined` slot a tool call rides in. Fails
 * here on both halves — the picture appears on the FIRST machine item and the second has none. Measured
 * against the unfixed code, which is where this test was written.
 */
Deno.test("registry+web: a picture lands on the machinery that made it, not an earlier item", async () => {
  const f = await fixture();
  try {
    const ws = await f.open("made-a-picture");
    await writeCliSession(ws, PICTURE_HIST);

    const items = f.reg.items(ws.id);
    assertEquals(
      items.map((i) => i.kind),
      ["you", "machine", "agent", "you", "machine", "agent"],
      "two turns, each a request, its machinery and a reply",
    );
    const hasImage = (i: WebItem) => i.blocks.some((b) => b.kind === "image");
    assert(!hasImage(items[1]), "the first turn made no picture, so its machinery carries none");
    assert(hasImage(items[4]), "the second turn's picture belongs to the second turn's machinery");

    // And the placeholder is dropped exactly where the picture replaced it.
    const textIn = (i: WebItem) =>
      i.blocks.filter((b) => b.kind === "text").map((b) => b.kind === "text" ? b.text : "").join(
        "\n",
      );
    assert(
      !textIn(items[4]).includes("[attachment 1]"),
      `the placeholder goes where the picture is drawn, got: ${textIn(items[4])}`,
    );

    // THE LIVE PATH, which is the one reported broken: an open agent projects the same items, so this is
    // not a disk-only repair.
    await f.reg.open(ws.id);
    assertEquals(f.reg.items(ws.id), items, "a loaded agent projects what a closed one does");

    // And the page, because an item is only ever drawn where the payload puts it: the <img> is inside the
    // machinery node of the turn that made it, and nowhere else.
    const { log, deliver } = runPage();
    deliver({ type: "state", items, busy: false });
    assertEquals(log.children.length, 6, "one node per item");
    const shown = byTag(log.children[4], "img");
    assertEquals(shown.length, 1, "the picture is drawn in the turn that made it");
    assertStringIncludes(shown[0].src, "data:image/png;base64,");
    assertEquals(
      byTag(log.children[1], "img").length,
      0,
      "and NOT against the earlier turn, which is where the drift used to put it",
    );
  } finally {
    await f.cleanup();
  }
});
/** The server, with the same fixture registry. Mirrors `app_route_test.ts` so the teardown is identical. */
async function withServer(
  fn: (base: string, f: Fix) => Promise<void>,
  steps?: unknown[],
): Promise<void> {
  const f = await fixture(steps);
  // A real token, because loomd has no unauthenticated mode since the login form landed — this used to pass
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

Deno.test("serve: an idle agent is not sent the same state twice", async () => {
  // Symptom 2 at its source. The push loop sent every socket the whole item list every 250ms with no
  // changed-check, and the client rebuilt the transcript from it — so a text selection, which anchors to
  // the very text nodes being replaced, could not last 250ms.
  //
  // Measured on the unfixed code over three idle seconds: 12 frames, 11 byte-identical to the one before,
  // 1 distinct payload. Idle is the worst case because nothing there justifies a single redraw.
  //
  // MUTANT: drop `if (sent.get(ws) === frame) continue;`. Fails here.
  await withServer(async (base, f) => {
    const ws = await f.open("quiet");
    await writeCliSession(ws, HIST);
    const sock = await authedSocket(`ws://${base}/a/${ws.id}/ws`, SCOPE);
    const frames: string[] = [];
    sock.addEventListener("message", (e) => frames.push(String(e.data)));
    await opened(sock);
    await until("the first frame to arrive", () => frames.length > 0, () => "no frames yet", 8000);
    assertStringIncludes(frames[0], "REMEMBER-ME-FROM-DISK", "the first frame carries the history");
    const settled = frames.length;

    // Six ticks of the 250ms loop with nothing happening at all.
    await new Promise((r) => setTimeout(r, 1600));
    assertEquals(
      frames.length,
      settled,
      `an idle agent pushed ${frames.length - settled} frames that said nothing new`,
    );
    sock.close();
  });
});

Deno.test("serve: a workspace that cannot be drawn does not stop the push loop, or the process", async () => {
  // The other half of the same crash: whatever makes ONE frame fail, the push loop runs on a bare timer,
  // and a throw out of it is an uncaught error that ends loomd. So the loop guards each socket, says the
  // failure on stderr, and goes on to the next socket, which must still get its frame.
  //
  // MUTANT: drop the try/catch around `pushFrame(id)` in `routes.ts`. Fails here, as an uncaught error.
  await withServer(async (base, f) => {
    const bad = await f.open("cannot-draw");
    const good = await f.open("still-drawn");
    await writeCliSession(good, HIST);
    const items = f.reg.items.bind(f.reg);
    f.reg.items = (id: string) => {
      if (id === bad.id) throw new Error("PROJECTION-BROKE");
      return items(id);
    };
    const was = console.error;
    const said: string[] = [];
    console.error = (...a: unknown[]) => void said.push(a.map(String).join(" "));
    try {
      // The broken one FIRST, so a loop that stopped at it would starve the good one.
      const a = await authedSocket(`ws://${base}/a/${bad.id}/ws`, SCOPE);
      await opened(a);
      const b = await authedSocket(`ws://${base}/a/${good.id}/ws`, SCOPE);
      const frames: string[] = [];
      b.addEventListener("message", (e) => frames.push(String(e.data)));
      await opened(b);
      await until(
        "the good workspace to be drawn",
        () => frames.length > 0,
        () => "no frame",
        8000,
      );
      assertStringIncludes(frames[0], "REMEMBER-ME-FROM-DISK");
      // Several ticks, so a per-tick log would show up as a count above one.
      await new Promise((r) => setTimeout(r, 800));
      const about = said.filter((l) => l.includes("PROJECTION-BROKE"));
      assertEquals(about.length, 1, "said once, not four times a second: " + JSON.stringify(said));
      assertStringIncludes(about[0], bad.id);
      a.close();
      b.close();
    } finally {
      console.error = was;
    }
  });
});

Deno.test("serve: one torn conversation file costs nothing — every page answers and every row is listed", async () => {
  // Found in the loomd review (2026-09-25): `Registry.list()` reads every session through `listSessions`,
  // and `list()` is the first paint of `/`, of every `/a/<id>` and of the panel's poll — so a torn line in
  // ONE session's conversation file made all three a 500 for EVERY session. Two layers now hold that line:
  // the core review made `listSessions` LIST such a file (a3245a4), and `Registry.list` still catches a
  // throw per session (its row names the error) so no future throw there can take every page down. No input
  // reaches that catch today — `listSessions` swallows unreadable folders too — so this asserts the SYMPTOM,
  // end to end, whichever layer holds it. (The torn file is a LEGACY-shaped folder, `sessions/<name>/`,
  // because that is the shape a CLI-run session leaves and exactly what `listSessions` walks.)
  //
  // MUTANT: make `listSessions` throw on a torn file again AND drop the catch in `Registry.list`: 500s here.
  await withServer(async (base, f) => {
    const torn = await f.open("has-a-torn-cli-session");
    const fine = await f.open("fine");
    const tornFile = join(
      torn.path,
      ".loom",
      "sessions",
      torn.id + "-cli-run",
      "conversation.jsonl",
    );
    await Deno.mkdir(join(tornFile, ".."), { recursive: true });
    await Deno.writeTextFile(tornFile, '{"role":"us');
    for (const path of ["/", `/a/${fine.id}`, `/a/${torn.id}`, "/sessions"]) {
      const res = await authedFetch(`http://${base}${path}`, SCOPE);
      const body = await res.text();
      assertEquals(res.status, 200, `${path} answered ${res.status}: ${body.slice(0, 200)}`);
    }
    const rows = await (await authedFetch(`http://${base}/sessions`, SCOPE)).json() as {
      id: string;
      title: string;
    }[];
    assertEquals(rows.map((r) => r.id).sort(), [fine.id, torn.id].sort(), "both rows listed");
    assertEquals(
      rows.find((r) => r.id === fine.id)?.title,
      "(unnamed)",
      "and the other row is untouched: a session with nothing said in it says exactly that",
    );
  });
});

Deno.test("serve: a real change is still pushed", async () => {
  // The test above is passed trivially by a server that stops sending anything, so this is not optional:
  // suppression has to be of UNCHANGED state specifically.
  await withServer(async (base, f) => {
    const ws = await f.open("talky");
    await writeCliSession(ws, HIST);
    const sock = await authedSocket(`ws://${base}/a/${ws.id}/ws`, SCOPE);
    const frames: string[] = [];
    sock.addEventListener("message", (e) => frames.push(String(e.data)));
    await opened(sock);
    await until("the first frame to arrive", () => frames.length > 0, () => "no frames yet", 8000);

    sock.send(JSON.stringify({ type: "send", text: "a-fresh-question" }));
    await until(
      "the fresh question to be pushed",
      () => frames.some((fr) => fr.includes("a-fresh-question")),
      () => frames.join(" | "),
    );
    await until(
      "the ACK to be pushed",
      () => frames.some((fr) => fr.includes("ACK")),
      () => frames.join(" | "),
    );
    // THE AGENT COUNT RIDES THE SAME FRAME, aggregated by the server (`loomd/agent_stats.ts`): one live
    // agent — the root — and no compactions yet. The page draws it and never derives it.
    const last = JSON.parse(frames[frames.length - 1]);
    assertEquals(last.agents.live, 1, "the root, live: " + frames[frames.length - 1]);
    assertEquals(last.agents.agents.length, 1);
    assertEquals(last.agents.agents[0].ended, false);
    assertEquals(last.agents.compaction, { count: 0, cache: null });
    // The turn was written into the WORKSPACE, which is the only place a socket turn may land.
    await f.reg.close(ws.id);
    assertStringIncludes(
      await Deno.readTextFile(convoPath(ws)),
      "a-fresh-question",
      "a turn sent over the socket is saved in that workspace own conversation",
    );
    sock.close();
  });
});
/**
 * A TURN HELD OPEN by a repl_run that waits for a file the test writes: the root is mid-turn for exactly as
 * long as the test wants, with no timing guess in it.
 */
const HOLD = {
  tool: "repl_run",
  args: {
    code: 'while (!(await Deno.stat("gate").then(() => true, () => false))) ' +
      'await new Promise((r) => setTimeout(r, 30)); return "released"',
  },
};

/** How many times a string occurs in a frame's log plus its queued list — what the page will draw. */
function drawnCount(frame: { items: WebItem[]; queued?: WebItem[] }, needle: string): number {
  return [...frame.items, ...(frame.queued ?? [])].filter((it) =>
    JSON.stringify(it).includes(needle)
  ).length;
}

Deno.test("serve: a message sent MID-TURN is pushed as queued at once, and moves into the log at the drain", async () => {
  // THE BUG: a message sent while the root was mid-turn went into its input queue and joined the transcript
  // only at the next turn boundary. The frame was a function of the transcript alone, so for the whole
  // turn the message was on screen nowhere — out of the box, not in the log.
  //
  // Asked of the frames the server ACTUALLY PUSHED, and of every one of them: once the message has been
  // drawn at all, each frame draws it exactly once (never zero — a gap; never two — a duplicate).
  //
  // MUTANT: drop `queued:` from the frame in routes.ts. The mid-turn wait below times out.
  await withServer(async (base, f) => {
    const ws = await f.open("held");
    const sock = await authedSocket(`ws://${base}/a/${ws.id}/ws`, SCOPE);
    const frames: { items: WebItem[]; queued?: WebItem[]; busy: boolean }[] = [];
    sock.addEventListener("message", (e) => frames.push(JSON.parse(String(e.data))));
    await opened(sock);
    await until("the first frame", () => frames.length > 0, () => "no frames yet", 8000);
    sock.send(JSON.stringify({ type: "send", text: "start-the-long-turn" }));
    const root = () => f.reg.sessions.get(ws.id)?.agent?.rollout.root;
    await until(
      "the held exec to be running",
      () => !!root()?.repls.some((r) => r.running),
      () => `status=${root()?.status}`,
      15_000,
    );

    // WITH A PASTED IMAGE, so the same frames prove a queued message draws its thumbnail (image-design
    // step 3) — folded in here rather than a second held turn, which would cost a repl spawn (~3s).
    const png = Uint8Array.from(
      atob(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      ),
      (ch) => ch.charCodeAt(0),
    );
    const up = await (await authedFetch(`http://${base}/a/${ws.id}/upload`, SCOPE, {
      method: "POST",
      headers: { "x-loom-name": "shot.png" },
      body: png,
    })).json();
    assert(up.ok, JSON.stringify(up));
    sock.send(JSON.stringify({ type: "send", text: "QUEUED-WORDS", uploads: [up.id] }));
    await until(
      "the queued message in a pushed frame while the turn is still held",
      () =>
        frames.some((fr) =>
          (fr.queued ?? []).some((q) => JSON.stringify(q).includes("QUEUED-WORDS"))
        ),
      () => JSON.stringify(frames.at(-1)),
      8000,
    );
    const mid = frames.find((fr) => drawnCount(fr, "QUEUED-WORDS") > 0)!;
    assert(mid.busy, "it was pushed while the turn was still in flight");
    assert(
      root()?.repls.some((r) => r.running),
      "and the turn is STILL held: nothing has drained it",
    );
    assertEquals(mid.queued!.length, 1, "exactly the one message is queued");
    assertEquals(mid.queued![0].kind, "you", "drawn as your own words");
    // ITS PICTURE rides the queued item (the input message carries the block — `render` in agent.ts — and
    // `projectRich` keeps it), and the page draws it there, marked queued.
    // MUTANT: `session.send(input.text)` in routes.ts, dropping the blocks. Fails here.
    assertEquals(
      mid.queued![0].blocks.map((b) => b.kind),
      ["text", "image"],
      "the words and the picture",
    );
    const page = runPage({ here: ws.id });
    page.deliver(mid);
    const drawn = page.log.children.at(-1)!;
    assertStringIncludes(drawn.className, "queued");
    const thumb = byTag(drawn, "img");
    assertEquals(thumb.length, 1, "the queued message draws its thumbnail");
    assertStringIncludes(thumb[0].src, "data:image/png;base64,");
    assert(!JSON.stringify(mid.items).includes("QUEUED-WORDS"), "and not yet in the transcript");

    await Deno.writeTextFile(join(ws.path, "gate"), "");
    await until(
      "the drained message to be in the log",
      () => JSON.stringify(frames.at(-1)?.items ?? []).includes("QUEUED-WORDS"),
      () => JSON.stringify(frames.at(-1)),
      15_000,
    );
    const after = frames.at(-1)!;
    assertEquals(after.queued, [], "once read it has left the queue");
    const first = frames.indexOf(mid);
    for (const [i, fr] of frames.slice(first).entries()) {
      assertEquals(
        drawnCount(fr, "QUEUED-WORDS"),
        1,
        `frame ${first + i} draws it once: ${JSON.stringify(fr)}`,
      );
    }
    sock.close();
  }, [HOLD, { final: "FIRST-DONE" }, { final: "SECOND-DONE" }, { final: "THIRD-DONE" }]);
});

Deno.test("serve: STOP keeps a queued message; CLOSING the workspace hands it back for the draft", async () => {
  // MEASURED before the handback existed, in this same shape: stop mid-turn left the message queued and
  // it was read when the turn went on (a stop during a PROVIDER call is covered by hang_backstop_test
  // "a message typed BEFORE Ctrl-C is consumed"); but closing the workspace with it queued dropped it —
  // gone from the frame, from the queue and from the conversation on disk.
  //
  // MUTANT: skip keepUnsent in teardown. The wait for `unsent` times out.
  await withServer(async (base, f) => {
    const ws = await f.open("held-close");
    const sock = await authedSocket(`ws://${base}/a/${ws.id}/ws`, SCOPE);
    const frames: {
      items: WebItem[];
      queued?: WebItem[];
      busy: boolean;
      unsent?: { seq: number; texts: string[] };
    }[] = [];
    sock.addEventListener("message", (e) => frames.push(JSON.parse(String(e.data))));
    await opened(sock);
    await until("the first frame", () => frames.length > 0, () => "no frames yet", 8000);
    sock.send(JSON.stringify({ type: "send", text: "go" }));
    const root = () => f.reg.sessions.get(ws.id)?.agent?.rollout.root;
    await until(
      "the held exec",
      () => !!root()?.repls.some((r) => r.running),
      () => `${root()?.status}`,
      15_000,
    );

    // STOP, with a message queued. An exec cannot be aborted, so the turn goes on and the message waits.
    sock.send(JSON.stringify({ type: "send", text: "Q-BEFORE-STOP" }));
    await until(
      "it queued",
      () => drawnCount(frames.at(-1)!, "Q-BEFORE-STOP") === 1,
      () => "",
      8000,
    );
    sock.send(JSON.stringify({ type: "interrupt" }));
    await new Promise((r) => setTimeout(r, 600));
    assertEquals(
      drawnCount(frames.at(-1)!, "Q-BEFORE-STOP"),
      1,
      "a stop does not drop it: " + JSON.stringify(frames.at(-1)),
    );

    // CLOSE, with two queued. Neither will ever be read.
    sock.send(JSON.stringify({ type: "send", text: "Q-SECOND" }));
    await until(
      "both queued",
      () => (frames.at(-1)!.queued ?? []).length === 2,
      () => JSON.stringify(frames.at(-1)),
      8000,
    );
    await f.reg.close(ws.id);
    await until(
      "the unsent words to be offered back",
      () => !!frames.at(-1)!.unsent,
      () => JSON.stringify(frames.at(-1)),
      8000,
    );
    const back = frames.at(-1)!.unsent!;
    assertEquals(back.texts, ["Q-BEFORE-STOP", "Q-SECOND"], "both, in the order they were sent");
    assertEquals(frames.at(-1)!.queued, [], "and no longer drawn as queued");
    const disk = await Deno.readTextFile(convoPath(ws));
    assert(!disk.includes("Q-SECOND"), "the agent really never read them");

    // The page takes them. A stale seq clears nothing; the right one clears them — without restarting
    // the workspace that was just closed.
    sock.send(JSON.stringify({ type: "unsent-taken", seq: back.seq - 1 }));
    await new Promise((r) => setTimeout(r, 400));
    assert(frames.at(-1)!.unsent, "a stale acknowledgement takes nothing");
    sock.send(JSON.stringify({ type: "unsent-taken", seq: back.seq }));
    await until(
      "the offer to be withdrawn",
      () => !frames.at(-1)!.unsent,
      () => JSON.stringify(frames.at(-1)),
      8000,
    );
    assert(!f.reg.sessions.get(ws.id)?.agent, "taking them back did not restart the workspace");
    sock.close();
  }, [HOLD, { final: "A" }, { final: "B" }, { final: "C" }]);
});

/**
 * THE PANEL'S ORDER. Three reports from Xiaohu, and the third is the last of this class: on 2026-09-24 rows
 * moved while a turn ran ("the frequent reorder make it hard to click"), on 2026-09-25 a click on a RUNNING
 * workspace still sent it to the top — and on 2026-10-10, with two sessions in use, "右边的 session selector
 * 和顶部的 app selector 在两个 session 间跳来跳去".
 *
 * The model since the third: a row's place is the session's OWN BEGINNING (`Registry.list`), so no
 * transition moves a row at all — not a turn, not the agent's own save hitting the disk, not a start, not a
 * stop. The two earlier reports are contained in that: a click on a running workspace and a reload were
 * already no-ops, and now a click that STARTS a closed one is a no-op too.
 *
 * ORDER is what this asserts, never a timestamp: the panel is a list of rows a human aims a cursor at, and a
 * test on stamp values would pass a fix that stamped consistently and still resorted the list.
 *
 * MUTANTS, confirmed to fail this test:
 *   - list()'s key back to liveness first ([isRunning(sess) ? 1 : 0, ...]): the two visits below are STARTS,
 *     so the second one puts `top` above `bottom` and the baseline assertion fails.
 *   - key: [0, sess.created] (oldest first): the baseline is the newest session on top.
 */
Deno.test("panel order: a turn never reorders the panel, and neither does opening a RUNNING workspace", async () => {
  await withServer(async (base, f) => {
    const top = await f.open("stays-on-top");
    const bottom = await f.open("stays-at-bottom");
    const order = () => f.reg.list().map((r) => r.id);
    // The BASELINE is the order the two were MADE in — newest first — which is now the whole of the panel's
    // order. It used to be set THROUGH the human seam (two page requests, each starting a closed workspace,
    // the most recent first); the visits stay because the claims after this are about RUNNING workspaces,
    // and what changed on 2026-10-10 is that they no longer decide where anything sits.
    const baseline = [bottom.id, top.id];
    const visit = async (id: string) => {
      const r = await authedFetch("http://" + base + "/a/" + encodeURIComponent(id), SCOPE);
      assertEquals(r.status, 200, "the workspace page is served");
      await r.text();
    };
    await visit(bottom.id);
    await visit(top.id);
    assertEquals(
      order(),
      baseline,
      "the newest session is first, and starting the two did not move them",
    );

    // A WHOLE TURN through the row at the BOTTOM. One socket message drives every mechanism the old code
    // re-stamped on: registry.open() per frame, the root going thinking then idle, the 250ms push loop, and
    // the session writing its conversation into the workspace.
    const sock = await authedSocket("ws://" + base + "/a/" + bottom.id + "/ws", SCOPE);
    const frames: string[] = [];
    sock.addEventListener("message", (e) => frames.push(String(e.data)));
    await opened(sock);
    await until("the first frame to arrive", () => frames.length > 0, () => "no frames yet", 8000);
    sock.send(JSON.stringify({ type: "send", text: "does-this-reorder" }));
    await until(
      "the ACK to be pushed",
      () => frames.some((fr) => fr.includes("ACK")),
      () => frames.join(" | "),
    );
    const rowOf = (id: string) => f.reg.list().find((r) => r.id === id)!;
    // The status is the symptom he reported — thinking, then back to idle — and it lands a moment after the
    // reply frame, so this is WAITED for rather than asserted on the spot, where it would be a race.
    await until(
      "the agent to go back to idle",
      () => rowOf(bottom.id).status === "idle",
      () => "status is " + rowOf(bottom.id).status,
    );
    assert(rowOf(bottom.id).turns > 0, "the turn really happened in the workspace at the bottom");
    assertEquals(
      order(),
      baseline,
      "a turn, a status change and a save left the order alone",
    );
    // AND AFTER THE SAVE, which is the other machine event that used to sort the panel: `list()` folded the
    // conversation file's mtime in on every call, so a workspace climbed as its own agent wrote to it. This
    // waits for the WRITE rather than sleeping, so it asserts a consequence and not an interval.
    await until(
      "the turn to reach the conversation file on disk",
      () => {
        try {
          return Deno.statSync(convoPath(bottom)).size > 0;
        } catch {
          return false;
        }
      },
      () => "nothing written under " + bottom.path,
    );
    assertEquals(order(), baseline, "and not when the agent's own save hits the disk");
    sock.close();

    // THE INVERTED CLAIM. Both workspaces are RUNNING, so a page request for either is a click on a running
    // agent — and that, per the request, keeps its position. The bottom row is the one a "stamp every visit"
    // registry would move; a reload of the top one is the same request on the page you are already on.
    await visit(bottom.id);
    assertEquals(
      order(),
      baseline,
      "clicking a RUNNING workspace does not reorder the panel",
    );
    await visit(top.id);
    assertEquals(order(), baseline, "nor does reloading one");
    assert(f.reg.list().every((r) => r.running), "and both really were running throughout");
  });
});

/**
 * THE TRANSITIONS, each through the path a person takes: a click on a closed row (the page request, which
 * starts it), the panel's stop action (POST /a/<id>/stop), and a root that ends on its own.
 *
 *   closed -> running   the FLAG on the row changes; the row's place does not
 *   running -> closed   the same, the other way
 *   a click on running  nothing at all (the no-op half is also pinned by the test above)
 *
 * Asserted as ORDER plus the flags beside it, never as stamps: in a list ordered by the session's own
 * beginning there is no transition that can move a row, and this drives every transition there is.
 *
 * MUTANTS, confirmed to fail this test:
 *   - list()'s key back to liveness first ([isRunning(sess) ? 1 : 0, ...]): every stop sends its row to the
 *     other end of the list.
 *   - key: [0, sess.created] (oldest first): the baseline is the newest session on top.
 */
Deno.test("panel order: a start and a stop move the flag on a row, and never the row", async () => {
  await withServer(async (base, f) => {
    const a = await f.open("order-a");
    const b = await f.open("order-b");
    const c = await f.open("order-c");
    const order = () => f.reg.list().map((r) => r.id);
    const flags = () => f.reg.list().map((r) => (r.running ? "+" : "-"));
    const rows = () => f.reg.list().map((r) => r.id + (r.running ? "+" : "-"));
    const click = async (id: string) => {
      const r = await authedFetch("http://" + base + "/a/" + encodeURIComponent(id), SCOPE);
      assertEquals(r.status, 200, "the workspace page is served");
      await r.text();
    };
    const stop = async (id: string) => {
      const r = await authedFetch(
        "http://" + base + "/a/" + encodeURIComponent(id) + "/stop",
        SCOPE,
        { method: "POST" },
      );
      assertEquals(await r.json(), { stopped: true }, "the stop action stopped it");
    };
    // THE ORDER THE THREE WERE MADE IN, newest first, and it is the order the whole test holds to.
    const made = [c.id, b.id, a.id];
    assertEquals(order(), made, "the newest session is first");

    // CLOSED -> RUNNING, three times: each click STARTS a closed workspace, and a start is not a move.
    await click(a.id);
    await click(b.id);
    await click(c.id);
    assertEquals(order(), made, "three starts did not move a row");
    assertEquals(flags(), ["+", "+", "+"], "and every one of them is running");

    // RUNNING -> CLOSED from the BOTTOM of the list: the flag moves, the row does not.
    await stop(a.id);
    assertEquals(order(), made, "a stop moved a row");
    assertEquals(flags(), ["+", "+", "-"], "the stopped row's flag is the thing that moved");
    // ...and from the TOP, which is where the old code put a row above the one that stopped before it.
    await stop(c.id);
    assertEquals(order(), made, "the second stop moved a row");
    assertEquals(flags(), ["-", "+", "-"], "and only its own flag moved");

    // A CLICK ON A CLOSED ROW starts it again: the flag comes back, the row does not move.
    await click(a.id);
    assertEquals(order(), made, "restarting it moved a row");
    assertEquals(flags(), ["-", "+", "+"], "and its flag is back");
    // A click on a RUNNING row: nothing at all (the no-op half is also pinned by the test above).
    await click(b.id);
    assertEquals(order(), made, "a click on a running row moved a row");
    assertEquals(flags(), ["-", "+", "+"], "nor did it change a flag");

    // A ROOT THAT ENDS ON ITS OWN is a stop with nobody clicking: its session is still open, and it cannot
    // be sent to, so it is not running — and the row is drawn with the flag off, where it stands.
    const root = f.reg.sessions.get(b.id)!.agent!.rollout.root!;
    await root.stop();
    // Waited on the FLAG, not on a position, so a registry that fails to notice the ending fails the
    // assertions below with the flags it chose rather than timing out.
    const runningOf = (id: string) => f.reg.list().find((r) => r.id === id)!.running;
    await until("b's ending to be seen", () => !runningOf(b.id), () => rows().join(" "));
    assertEquals(order(), made, "a root that ended on its own moved a row");
    assertEquals(
      flags(),
      ["-", "-", "+"],
      "its flag is off, which is how the panel shows the ending",
    );
    // And a click on it STARTS it again — a fresh session over the same conversation — rather than handing
    // back the dead one.
    await click(b.id);
    assertEquals(order(), made, "restarting the dead root moved a row");
    assertEquals(flags(), ["-", "+", "+"], "and its flag is back");
    assert(f.reg.sessions.get(b.id)!.agent!.rollout.root !== root, "with a new root");
    assert(f.reg.sessions.get(b.id)!.agent!.rollout.root !== root, "with a new root");
  });
});
/**
 * ONLY A REAL NAVIGATION STARTS A WORKSPACE. The page route starts a closed one (37f7216), which makes a load
 * side-effecting — and prefetches and prerenders are loads the browser made on a guess. They are marked
 * (`Sec-Purpose`, the older `Purpose`, Firefox's `X-Moz`), and a marked load must get a correct page and
 * start nothing.
 *
 * The third half is the DECISION, pinned so it cannot drift silently: a load with no Fetch Metadata at all
 * (curl, an older browser, this test's own client) is NOT speculative and still starts. See `isSpeculative`.
 *
 * MUTANT: drop `!isSpeculative(req.headers)` from the page route — the first prefetch starts the workspace.
 */
Deno.test("page route: a prefetch or prerender starts nothing, a navigation starts the workspace", async () => {
  await withServer(async (base, f) => {
    const ws = await f.open("speculative");
    const other = await f.open("no-metadata");
    const state = (id: string) => {
      const r = f.reg.list().find((x) => x.id === id)!;
      return { running: r.running, open: r.open, status: r.status };
    };
    const CLOSED = { running: false, open: false, status: "closed" };
    const load = async (id: string, headers: Record<string, string>) => {
      const r = await authedFetch("http://" + base + "/a/" + encodeURIComponent(id), SCOPE, {
        headers,
      });
      const body = await r.text();
      assertEquals(r.status, 200, "a page is served either way: " + JSON.stringify(headers));
      // A CORRECT page, not an error page: the embedded panel names this workspace.
      assertStringIncludes(body, JSON.stringify(id).slice(1, -1));
    };
    for (
      const marks of <Record<string, string>[]> [
        { "sec-purpose": "prefetch" },
        { "sec-purpose": "prefetch;prerender" },
        { "purpose": "prefetch" },
        { "x-moz": "prefetch" },
        // A prefetch that ALSO says navigate is still a prefetch: the purpose wins over the mode.
        { "sec-purpose": "prefetch", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" },
      ]
    ) {
      await load(ws.id, marks);
      assertEquals(state(ws.id), CLOSED, "a speculative load started it: " + JSON.stringify(marks));
    }
    await load(ws.id, { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" });
    assertEquals(state(ws.id).running, true, "a real navigation starts it");
    // THE DECISION: no Fetch Metadata is not a speculative load, so it starts too.
    await load(other.id, {});
    assertEquals(state(other.id).running, true, "a load with no Fetch Metadata still starts it");
  });
});
/**
 * A RESTART IS NOT A RESHUFFLE. loomd keeps only a list of paths, so a restarted panel used to come back in
 * index order with every row at zero — which is why a session was once stamped from the last write to its own
 * conversation on disk, read ONCE when it was adopted. Since 2026-10-10 the panel's order is the session's
 * own beginning, carried IN THE ID: it survives a restart without reading anything, and it cannot move at all.
 *
 * What the disk seed used to decide is decided by the id now, so the load-bearing half of this test is the
 * negative one: activity on the disk — a CLI appending in that folder, or that session's own agent saving a
 * turn — must not reorder the panel, neither just after a restart nor while loomd has been running all along.
 *
 * MUTANT, confirmed to fail: key: [0, sess.created] (oldest first) — the first assertion is newest-first.
 */
Deno.test("panel order: a restart keeps the order, which is the session's own beginning", async () => {
  const f = await fixture();
  try {
    const quiet = await f.open("never-talked-to");
    const chatty = await f.open("talked-to-already");
    await writeCliSession(chatty, HIST);
    const after = f.restart();
    assertEquals(
      after.list().map((r) => r.id),
      [chatty.id, quiet.id],
      "the newest session is first, and a restart is not a reshuffle",
    );
    assert(
      after.list().every((r) => !r.running),
      "after a restart every row is drawn closed",
    );
    // A write while loomd is RUNNING is machine activity — the CLI appending in that folder, or that
    // workspace's own agent saving a turn — and the panel must not move under it.
    await new Promise((r) => setTimeout(r, 10));
    await writeCliSession(quiet, HIST);
    assertEquals(
      after.list().map((r) => r.id),
      [chatty.id, quiet.id],
      "a conversation written while loomd runs does not reorder the panel",
    );
  } finally {
    await f.cleanup();
  }
});

// ---- the client renderer, against a DOM small enough to assert node IDENTITY on ----
//
// Not a browser: the property at issue is whether the node a selection anchors to is the same object
// after an update, and that is decided by the renderer, not by the browser. `new Function` runs the real
// page script, so this cannot drift from what is shipped the way a transcribed copy would.

/**
 * THE APP PANEL'S DOCUMENT. An iframe is a separate document, which is the whole reason the page needs a
 * second dismiss path: a pointer down inside the frame is dispatched in THERE and never reaches the parent's
 * window. `fire` drives the listeners the page registered in there, as the app's own click would.
 */
class Doc {
  listeners: { type: string; fn: (e: unknown) => void; capture?: boolean }[] = [];
  addEventListener(type: string, fn: (e: unknown) => void, capture?: boolean): void {
    this.listeners.push({ type, fn, capture });
  }
  fire(type: string, e: unknown): void {
    for (const l of this.listeners) if (l.type === type) l.fn(e);
  }
}

class El {
  /** Real elements know what they ARE, and the markdown renderer's whole output is a choice of tag — a fake
   * that forgets it can only be asserted on by text, which is how a table and a paragraph look identical. */
  tag: string;
  constructor(tag = "") {
    this.tag = tag.toLowerCase();
  }
  /**
   * Set as plain properties by the page (`a.href = ...`), read back through the DOM accessor.
   *
   * Indexed rather than cast: the page assigns whatever a real element would carry, and an index signature
   * says that truthfully instead of switching the type checker off for the line.
   */
  getAttribute(name: string): string | null {
    return (this as unknown as Record<string, string | undefined>)[name] ?? null;
  }
  children: El[] = [];
  className = "";
  /** A REAL TOOLTIP, which the page sets on a thumbnail, on the status row and on a stalled card cell.
   * Every one of those is a property assignment a real element accepts, and a fake without it throws. */
  title = "";
  /**
   * THE FRAME'S URL, WITH A WRITE LOG. The page loads a frame by ASSIGNING this, and Chrome was measured to
   * run that load on EVERY assignment -- even of the string the attribute already holds (2026-10-09, the
   * sandbox this page ships). So "did the panel load it again" is NOT readable from the value: an assignment
   * to the same URL leaves `src` exactly as it was, which is precisely the case the app panel turns on
   * (openApp re-points a frame that walked away at the URL it still holds). `srcWrites` is what the value
   * cannot say, and it is empty until the page assigns one.
   */
  #src = "";
  get src(): string {
    return this.#src;
  }
  set src(v: string) {
    this.#src = v;
    this.srcWrites.push(v);
  }
  srcWrites: string[] = [];
  /**
   * An iframe with no src has an about:blank document and a cross-origin one has none to give: the fake
   * starts NULL, and it STAYS null now — the page no longer reads it (2026-10-02). It is kept because the
   * guard's absence is what a test asserts: nothing in the frame's document may have a listener on it.
   */
  contentDocument: Doc | null = null;
  /**
   * AND THE FRAME'S WINDOW, which is what a message from the app is validated against (`e.source`). A
   * cross-origin frame has one of these and no document, which is exactly the case the message path is for.
   */
  contentWindow: unknown = null;
  disabled = false;
  value = "";
  #text = "";
  get textContent(): string {
    return this.#text;
  }
  set textContent(v: string) {
    this.#text = String(v);
    this.children.length = 0;
  }
  /** Itself or any descendant, which is what a real `Node.contains` answers. The app menu's
   * click-anywhere-else dismiss asks it of both the button and the menu. */
  contains(other: unknown): boolean {
    if (other === this) return true;
    for (const c of this.children) if (c.contains(other)) return true;
    return false;
  }
  appendChild(c: El): El {
    this.children.push(c);
    return c;
  }
  replaceChild(nu: El, old: El): El {
    this.children[this.children.indexOf(old)] = nu;
    return old;
  }
  removeChild(c: El): El {
    this.children.splice(this.children.indexOf(c), 1);
    return c;
  }
  /** Real elements have one, and the page's autoGrow writes to it. A fake missing a property the DOM
   * always has is a fake that fails for the wrong reason. */
  style: Record<string, string> = {};
  /** The agent count is shown and hidden through this DOM property, which a real element always has. */
  hidden = false;
  /** Called by the agent count's Escape handler; counted, like focus(), rather than modelled. */
  blurCalls = 0;
  blur(): void {
    this.blurCalls++;
  }
  /**
   * THE CARET. A real text control always has one, and the page's kill keys (Ctrl-W, Ctrl-U) read it — so a
   * fake without it would make them throw, which is the same 'fails for the wrong reason' as above. 0/0 is
   * what a freshly created empty textarea reports.
   */
  selectionStart = 0;
  selectionEnd = 0;
  /**
   * The page uses `setRangeText` and not `value = ...`, because it keeps the browser's native undo stack.
   *
   * Only `selectionMode: "end"` is implemented, which is the one the page passes; anything else THROWS
   * rather than quietly doing the wrong thing, so a future edit hears about it here instead of in a browser.
   * (The DOM's own default is "preserve", so silently treating every mode as "end" would be a lie.)
   */
  setRangeText(replacement: string, start: number, end: number, mode: string): void {
    if (mode !== "end") {
      throw new Error("fake setRangeText: only selectionMode 'end' is implemented");
    }
    this.value = this.value.slice(0, start) + replacement + this.value.slice(end);
    this.selectionStart = this.selectionEnd = start + replacement.length;
  }
  /** Assigned by the page (`inp.onkeydown = ...`) and called by the tests: driving the REAL handler is the
   * only way to assert on a key chord at all. */
  onkeydown?: (e: KeyEv) => void;

  /** The page clears the frame with removeAttribute when an app disappears, and clears the open-in-a-tab
   * anchor the same way when the app folds, so the fake needs the verb a real element has — otherwise
   * those branches throw instead of being exercised. Generic, and paired with getAttribute above: both
   * go through the plain property the page assigns, so "set it then remove it" behaves as the DOM does. */
  removeAttribute(name: string): void {
    if (name === "src") this.src = "";
    else delete (this as unknown as Record<string, unknown>)[name];
  }
  /** The page marks the tab on screen with aria-current through this. Stored as the same plain property
   * getAttribute reads and removeAttribute deletes, so set, read and remove agree as they do in a DOM. */
  setAttribute(name: string, value: string): void {
    (this as unknown as Record<string, string>)[name] = String(value);
  }
  /** Assigned by the page for the tab strip and the fold button, and CALLED by the tests: a click is only
   * testable by driving the page's own handler. */
  onclick?: (e: ClickEv) => void;
  /** The frame's load, which is when its document EXISTS from: the hook the page attaches the app-panel
   * dismiss on, because every navigation replaces that document. */
  onload?: () => void;

  /** Assigned by the page to the open-in-a-tab anchor, which cancels mousedown so the click does not take
   * focus off the composer. Only a fake that carries the property can show that it is wired at all. */
  onmousedown?: (e: { preventDefault: () => void }) => void;

  /** Assigned by the page to the input box (autoGrow, and saving the draft). Typing is what a test
   * simulates by setting `value` and calling this, exactly as a browser would. */
  oninput?: () => void;

  /**
   * FOCUS, RECORDED RATHER THAN MODELLED. The fake has no focus model and pretending to have one would be
   * the fiction; what IS assertable is whether the page ever ASKED for the caret, and for the app panel the
   * answer has to be never — a reveal that mounted an app and stole focus would eat the next thing typed
   * into the composer. Every call lands in `focusCalls`, which `runPage` hands back.
   */
  focus(): void {
    focusCalls.push(this);
  }

  get lastChild(): El {
    return this.children[this.children.length - 1];
  }
}

/** Every element the page called focus() on, newest last. Cleared by each runPage(). */
const focusCalls: El[] = [];

function textOf(e: El): string {
  return e.textContent + e.children.map(textOf).join("");
}

/**
 * The keydown fields the page's handler reads, and nothing else — a fake event carrying more would be
 * pretending to be a KeyboardEvent.
 */
interface KeyEv {
  key: string;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  preventDefault: () => void;
}

/**
 * The click fields the tab handler reads. The four modifiers are all of it, and they matter: a modified
 * click must be LEFT to the browser, so a fake that omitted them could not tell the two paths apart.
 */
interface ClickEv {
  metaKey?: boolean;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  preventDefault: () => void;
  /** The open-in-a-new-tab arrow inside a tab stops its click here, so the tab under it never sees it.
   * The fake has no bubbling, so a test that means "bubbled" calls the tab's handler itself unless this
   * was called -- which is what the browser does. */
  stopPropagation?: () => void;
}

interface Sockish {
  onmessage?: (e: { data: string }) => void;
}

function runPage(
  opts: {
    execCommand?: true | false | "throw";
    /** `id` is separate from `name` on purpose: a sub-agent's app is registered as `<name>@<owner>`, and
     * the id is what every URL on this page is built from. */
    apps?: {
      name: string;
      id?: string;
      agent?: string;
      player?: boolean;
      viewers?: number;
      /** New bytes under the app (a re-registration). The panel reloads a frame it is already showing. */
      version?: number;
      /** The app's display label, when it registered one: the tab and the panel bar show it, the URL never. */
      title?: string;
      /** How many times this app has asked to be REVEALED — loomd's own count, never reset, so a page acts
       * on it MOVING and not on its value (loomd/registered.ts, loomd/web.ts drawTabs). */
      reveal?: number;
    }[];
    /** Which workspace this load is of — the page reads it out of the path, as `HERE`. */
    here?: string;
    /** A storage that OUTLIVES the load, so a switch away and back can be tested: three loads sharing
     * one Map is what a browser does, and one runPage call cannot show it. */
    store?: Map<string, string>;
    /** What POST /a/<id>/upload answers for a pasted file of this name; the default is a chip. */
    upload?: (name: string, n: number) => Record<string, unknown>;
    /** What a plain GET of the page's own /ws path answers once its socket has closed — the question the
     * page asks before retrying. A status, or `"unreachable"` for a server that is not there (a restart). */
    probe?: number | "unreachable";
    /** When given, the page's setTimeout callbacks are COLLECTED here instead of run, so a test can see
     * whether a retry was scheduled and fire it by hand. Absent, setTimeout is the real one. */
    timers?: (() => void)[];
    /** What GET /workspaces answers (the panel poll), as registry.list() rows. Absent, the old non-array
     * answer, which the panel ignores. */
    workspaces?: Record<string, unknown>[];
    /** The viewport width the page sees as innerWidth: 1280 (a desktop) unless given. 720 and under is
     * the phone layout, where the workspace list is a drawer. */
    width?: number;
    /** What THIS window is as `innerHeight`: 800 unless given. A page inside a frame as tall as its own
     * content reads its own height here, which is the geometry `frame` exists to reproduce. */
    innerHeight?: number;
    /** THE SHELL'S WINDOW, when this load is served as a same-origin FRAME -- the relay's own structure,
     * and the only one in which the window that scrolls is SOMEBODY ELSE'S. The page then reads and writes
     * the parent's place and listens to the parent's events (PANEL_JS, readerParent): `scrollHeight` is how
     * far down the shell can be scrolled and `innerHeight` the window the reader is looking through.
     * Absent -- the default -- the page is a top document, which is what loomd serves directly. */
    frame?: { scrollY?: number; innerHeight?: number; scrollHeight?: number };
  } = {},
): {
  log: El;
  nodes: Record<string, El>;
  deliver: (payload: unknown) => void;
  sent: string[];
  body: { dataset: Record<string, string>; scrollHeight: number };
  store: Map<string, string>;
  /** Fire the page's own 3s poll and let it settle — the only way a SECOND /apps answer reaches drawTabs. */
  poll: () => Promise<void>;
  /** Every element the page asked for the caret, in order. Empty is the claim the app panel makes. */
  focused: El[];
  /** The names of the files the page UPLOADED, in order — a paste refused at the page is not in here. */
  uploads: string[];
  /** Close the current socket, as a server going away does — or, with a code, as loomd closing it does. */
  closeSocket: (code?: number) => void;
  /** Fire the CURRENT socket's onopen, as a reconnect that succeeded does -- the page flushes its queue. */
  openSocket: () => void;
  /** How many sockets the page has built: 1 at load, one more per reconnect. */
  sockets: () => number;
  /** The URLs the page fetched to ask why its socket closed. */
  probes: string[];
  /**
   * Every scrollTo the page asked for, oldest first, as [y, x]. foldApp's phone-only jump to the bottom is
   * one of these -- and so is every render that happened while the page was already at the bottom.
   */
  scrolls: [number, number][];
  /** Put the reader where they are, in px from the top: the page reads it as scrollY (see runPage). */
  scrollY: (y: number) => void;
  /** Fire the page's DOCUMENT-level listeners for one event type, as a real document would dispatch it. */
  fire: (type: string, e: unknown) => void;
  /** The same for the WINDOW's, which is where Escape and the click-anywhere-else dismiss live. */
  win: (type: string, e?: unknown) => void;
  /** THE SHELL'S window, when `frame` was given: where it is scrolled to, the events the page would hear
   * from it, and every scroll the page asked IT for (the frame's OWN window is `scrolls`). */
  parent?: {
    scrolls: [number, number][];
    scrollY: (y: number) => void;
    scrollHeight: (h: number) => void;
    fire: (type: string) => void;
  };
} {
  const probes: string[] = [];
  const scrolls: [number, number][] = [];
  // HOW FAR DOWN THE READER IS, mutable: the page reads the bare name (atBottom, and the reader's place
  // it keeps), so a test that only ever sees 0 cannot build "scrolled up in the history" at all. It is
  // handed to the script as an object with a valueOf, which every use in the page coerces anyway.
  let pageScrollY = 0;
  let built = 0;
  const uploads: string[] = [];
  // Every frame the page put on the wire. Recorded rather than discarded so a test can assert a key chord
  // did NOT send the draft — silence is the property, and a no-op send() cannot show it.
  const sent: string[] = [];
  focusCalls.length = 0;
  // THE POLL CLOCK, faked. The page polls /workspaces and /a/<id>/apps on a 3s interval and a test cannot
  // wait three seconds — so the callback is captured and fired by hand. Everything drawTabs does on a
  // SECOND answer (a reveal, new bytes under an open app, an app that has gone) is unreachable without it,
  // and the fake also stops every runPage() leaving a real repeating timer behind the test that made it.
  let tick: (() => void) | null = null;
  const m = PAGE.match(PAGE_SCRIPT);
  assert(m, "the page has a script block");
  const nodes: Record<string, El> = {
    log: new El(),
    in: new El(),
    status: new El(),
    // THE CONTEXT READING is its own element, between the count and the end of the row (2026-10-09): the row
    // is word, then count, then ctx, and the dots between them are CSS, so a part with nothing to say
    // leaves no separator behind.
    ctx: new El(),
    // THE AGENT COUNT and its card, beside the status text (`loomd/web.ts` #statusrow).
    statusrow: new El(),
    agents: new El(),
    agentcount: new El(),
    agentcard: new El(),
    // THE APP PANEL. getElementById returns undefined for anything missing here, so an element the page
    // uses unconditionally — appframe has its src assigned — must exist or the whole script throws before
    // a single test runs. (The panel's bar -- appname, appopen, appfold -- is gone: 2026-09-26.)
    tabs: new El(),
    app: new El(),
    appframe: new El(),
    appgrip: new El(),
    // THE COMPOSER'S ATTACHMENT CHIPS and its refusal line (a paste that was not attached).
    chips: new El(),
    composermsg: new El(),
    // THE TOP ROW (loomd/web.ts #top): the list control and its attention badge, which ships hidden; where
    // you are (phone only, by CSS); the app's open-in-a-new-tab link and its close button.
    menu: new El("button"),
    menubadge: Object.assign(new El("span"), { hidden: true }),
    // #where itself: the line a phone draws, which now carries the tooltip that used to be only on the
    // name inside it, since the stylesheet hides the name (2026-10-02).
    where: new El("span"),
    wheredot: new El("span"),
    wherename: new El("span"),
    // THE APP CONTROL and its menu (2026-09-30): one button in the row, everything else behind it.
    //
    // BOTH SHIP IN THEIR CLOSED STATE, as the markup does — a fake element does not parse HTML, so an
    // attribute the page relies on being there at load has to be set here or the test reads null where a
    // browser reads "false". The markup itself is asserted in "web top row".
    appmenubtn: Object.assign(new El("button"), { "aria-expanded": "false" }),
    appmenulabel: new El("span"),
    appmenu: Object.assign(new El(), { hidden: true }),
    appmenusep: new El(),
    appopen: new El("a"),
    appclose: new El("button"),
    // THE WORKSPACE LIST and the phone drawer's scrim, which the page wires at load.
    panel: new El(),
    scrim: new El(),
    // THE LIST ITSELF, which drawPanel fills from the /workspaces answer -- and where each row's ⋯ menu,
    // and so 'Interrupt', lives.
    wslist: new El(),
  };
  const doc = {
    getElementById: (id: string) => nodes[id],
    createElement: (t: string) => new El(t),
    // The panel's click-anywhere-else dismiss registers here AT LOAD, so this must exist for the same
    // reason `appframe` does: one missing member and the whole script throws before a test runs. Recorded
    // rather than dropped, so a test in this file could fire one if it ever needs to.
    docListeners: [] as [string, (e: unknown) => void][],
    addEventListener(type: string, fn: (e: unknown) => void) {
      doc.docListeners.push([type, fn]);
    },
    createTextNode: (t: string) => {
      const e = new El("#text");
      e.textContent = t;
      return e;
    },
    // dataset is how the panel marks itself open, and style.setProperty is how the grip stores the split
    // width — both on <body>, both real DOM surfaces, so the fake carries them rather than the page
    // working around their absence.
    body: {
      scrollHeight: 0,
      dataset: {} as Record<string, string>,
      style: {
        props: {} as Record<string, string>,
        setProperty(k: string, v: string) {
          this.props[k] = v;
        },
      },
    },
    /**
     * THE EDITOR, which the kill keys go through on purpose: a textarea edited with `value` or
     * `setRangeText` cannot be undone, and only a deletion performed by the editor lands on the undo stack
     * (measured in Chrome — see the page comment). So the page calls this, and a fake without it would make
     * every kill throw.
     *
     * Models what Chrome does with a selection: the selected text goes and the caret collapses where it
     * started. It acts on `#in` because that is the only thing the page ever edits and the fake has no
     * focus model — pretending to track focus would be the fiction here, not this.
     *
     * `opts.execCommand` is how the page FALLBACK gets tested: `false` is a browser that refuses the
     * command, `"throw"` one that has removed it. Both must still delete the text, without undo.
     */
    execCommand: (cmd: string): boolean => {
      if (cmd !== "delete") throw new Error("fake execCommand: only 'delete' is implemented");
      if (opts.execCommand === "throw") throw new Error("execCommand is gone in this browser");
      if (opts.execCommand === false) return false;
      const i = nodes.in;
      i.value = i.value.slice(0, i.selectionStart) + i.value.slice(i.selectionEnd);
      i.selectionEnd = i.selectionStart;
      return true;
    },
  };
  // THE SHELL'S WINDOW, when this page is a FRAME in one (opts.frame). It is a window only in the parts
  // the page touches: where it is scrolled to, how tall the window is, how far down its document goes, the
  // scrolls it is asked for, and its scroll events. Absent, the page is a top document and reads its own
  // (PANEL_JS, readerParent).
  const parentScrolls: [number, number][] = [];
  const parentListeners: [string, (e: unknown) => void][] = [];
  const parentWin = {
    scrollY: opts.frame?.scrollY ?? 0,
    innerHeight: opts.frame?.innerHeight ?? 800,
    document: { body: { scrollHeight: opts.frame?.scrollHeight ?? 0 } },
    scrollTo: (y: number, x: number) => void parentScrolls.push([y, x]),
    addEventListener: (type: string, fn: (e: unknown) => void) =>
      void parentListeners.push([type, fn]),
  };
  let sock: Sockish & {
    onclose?: (e: { code: number }) => void;
    onopen?: () => void;
    readyState?: number;
  } = {};
  class FakeWS {
    static OPEN = 1;
    readyState = 1;
    onmessage?: (e: { data: string }) => void;
    onclose?: (e: { code: number }) => void;
    onopen?: () => void;
    constructor(_url: string) {
      sock = this;
      built++;
    }
    addEventListener(): void {}
    send(frame: string): void {
      sent.push(frame);
    }
  }
  // THE POLLS, faked. The page fetches /workspaces for the panel and /a/<id>/apps for the tab strip; until
  // now both reached the REAL global and tried 127.0.0.1:1 on every runPage() — an actual network attempt in
  // a unit test, invisible only because a failed poll is caught and ignored. Faking it also makes the strip
  // and the panel testable at all, since a tab only exists once a poll has returned one.
  const fetchFake = (url: string, init?: { method?: string; headers?: Record<string, string> }) => {
    // THE QUESTION A CLOSED SOCKET ASKS: a plain GET of the socket's own path (loomd/routes.ts answers 404
    // for a workspace that is not registered, 426 for one that is).
    if (url.endsWith("/ws")) {
      probes.push(url);
      if (opts.probe === "unreachable") return Promise.reject(new TypeError("Failed to fetch"));
      return Promise.resolve({
        status: opts.probe ?? 426,
        ok: false,
        text: () => Promise.resolve(""),
      });
    }
    // A PASTE: the page POSTs the file's bytes and gets a chip back, or the refusal it shows.
    if (url.endsWith("/upload") && init?.method === "POST") {
      const name = decodeURIComponent(init.headers?.["x-loom-name"] ?? "");
      uploads.push(name);
      const n = uploads.length;
      return Promise.resolve({
        json: () =>
          Promise.resolve(
            opts.upload?.(name, n) ?? { ok: true, id: `up${n}.png`, kind: "image", name, size: 70 },
          ),
      });
    }
    return Promise.resolve({
      status: 200,
      ok: true,
      json: () =>
        Promise.resolve(
          url.endsWith("/apps")
            ? { ok: true, apps: opts.apps ?? [] }
            : url === "/sessions" && opts.workspaces
            ? opts.workspaces
            : { ok: true, workspaces: [] },
        ),
    });
  };
  // Deno's own localStorage THROWS without --location, which the page survives only because every access is
  // wrapped. A real one here means the remembering can be asserted instead of merely tolerated.
  const store = opts.store ?? new Map<string, string>();
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
  // THE WINDOW'S LISTENERS, kept. They used to be dropped on the floor (`() => {}`), which made every
  // window-level behaviour on this page untestable — the app menu's Escape and its click-anywhere-else
  // dismiss are two, and both are real exits a menu has to have.
  const winListeners: [string, (e: unknown) => void][] = [];
  new Function(
    "document",
    "location",
    "WebSocket",
    "addEventListener",
    "innerHeight",
    "innerWidth",
    "scrollY",
    "scrollTo",
    "fetch",
    "localStorage",
    // SESSIONSTORAGE TOO, and the same Map: the reader's place is kept there rather than in
    // localStorage (it should die with the tab), and a page that reads a name the rig never injects
    // fails in a way no assertion sees -- the page's own try/catch turns a missing global into "no
    // note", which is exactly the state a test would then assert as correct.
    "sessionStorage",
    "setInterval",
    "clearInterval",
    "setTimeout",
    "frameElement",
    "parent",
    withoutImports(m[1]),
  )(
    doc,
    { pathname: "/a/" + (opts.here ?? "x"), host: "127.0.0.1:1", origin: "http://127.0.0.1:1" },
    FakeWS,
    (type: string, fn: (e: unknown) => void) => void winListeners.push([type, fn]),
    opts.innerHeight ?? 800,
    opts.width ?? 1280,
    { valueOf: () => pageScrollY } as unknown as number,
    (y: number, x: number) => void scrolls.push([y, x]),
    fetchFake,
    storage,
    storage,
    (fn: () => void) => {
      tick = fn;
      return 1;
    },
    () => {
      tick = null;
    },
    opts.timers
      ? (fn: () => void) => {
        opts.timers!.push(fn);
        return 0;
      }
      : setTimeout,
    opts.frame ? new El("iframe") : null,
    parentWin,
  );
  return {
    log: nodes.log,
    nodes,
    /** Fire every window listener of a type, the way the browser would. */
    win: (type: string, e: unknown = {}) => {
      for (const [t, fn] of winListeners) if (t === type) fn(e);
    },
    deliver: (payload: unknown) => sock.onmessage?.({ data: JSON.stringify(payload) }),
    sent,
    scrolls,
    scrollY: (y: number) => void (pageScrollY = y),
    body: doc.body,
    store,
    poll: async () => {
      assert(tick, "the page installed a poll clock at load");
      tick();
      // One macrotask drains every microtask the poll chains: fetch, json, drawTabs, and the leaving note
      // openApp awaits before it swaps the frame.
      await new Promise((r) => setTimeout(r, 0));
    },
    focused: focusCalls,
    uploads,
    closeSocket: (code = 1006) => {
      // CLOSED, as a real socket is by the time its onclose runs: a send the page tries now must not
      // reach the wire, and one that it QUEUES shows up at the next openSocket().
      sock.readyState = 3;
      sock.onclose?.({ code });
    },
    openSocket: () => sock.onopen?.(),
    sockets: () => built,
    probes,
    fire: (type: string, e: unknown) => {
      for (const [t, fn] of doc.docListeners) if (t === type) fn(e);
    },
    // THE SHELL'S SIDE OF IT, and only when there is a shell: `page.parent` is how a test scrolls the
    // window the reader is really looking through, fires the event that comes with it, and reads back what
    // the page asked that window to do. Undefined for a page served directly -- there is no parent to be.
    parent: opts.frame
      ? {
        scrolls: parentScrolls,
        scrollY: (y: number) => void (parentWin.scrollY = y),
        scrollHeight: (h: number) => void (parentWin.document.body.scrollHeight = h),
        fire: (type: string) => {
          for (const [t, fn] of parentListeners) if (t === type) fn({});
        },
      }
      : undefined,
  };
}

/**
 * A TAB ON A DELETED SESSION IS TOLD SO, and stops. Ids are never reused (loomd/registry.ts `adopt`), so a
 * socket path that 404s is gone for good; before this the page said "disconnected — retrying…" forever,
 * backing off to 15s, over a session that was never coming back. So a closed socket first ASKS, with a plain
 * fetch of its own path, and only a 404 ends the retrying — a server that is down (a restart) or one that
 * answers anything else is retried exactly as before, which is the half that must not regress. The close code
 * itself (4404) is the other half: DELETE closes the tabs on the row it took.
 *
 * MUTANT: onClose schedules the retry without asking — the deleted case keeps retrying and says so.
 */
Deno.test("web: a socket that closes on a DELETED session says so and stops retrying", async () => {
  const settle = async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  };
  // DELETED: the question is a 404.
  const timers: (() => void)[] = [];
  const gone = runPage({ here: "api", probe: 404, timers });
  const before = timers.length;
  gone.closeSocket();
  await settle();
  assertEquals(gone.probes, ["/a/api/ws"], "it asked about ITS OWN session, once");
  assertEquals(
    gone.nodes.status.textContent,
    "this session was deleted — start a new one from the panel",
  );
  assertEquals(timers.length, before, "and scheduled no retry");
  assertEquals(gone.sockets(), 1, "so no second socket, ever");
  // NOTHING CAN BE SENT INTO IT, and the button that used to carry that disabled flag is gone
  // (2026-09-30). Enter is the only path now, and what this checks is that a send into a DELETED session
  // reaches no socket at all: it is closed and no retry is ever scheduled, so the frame sits in the queue
  // and no byte goes on the wire. (The composer still claims the key -- preventDefault -- not a newline.)
  const wire = gone.sent.length;
  gone.nodes.in.value = "anyone there?";
  assert(press(gone.nodes, "Enter"), "the composer still claims Enter");
  assertEquals(gone.sent.length, wire, "and the words go nowhere: the socket is closed for good");

  // STILL THERE (a 426: the path is a live socket), and UNREACHABLE (the server is restarting): retried.
  for (const probe of [426, "unreachable"] as const) {
    const later: (() => void)[] = [];
    const p = runPage({ here: "api", probe, timers: later });
    const n = later.length;
    p.closeSocket();
    await settle();
    assertEquals(p.nodes.status.textContent, "disconnected — retrying…", String(probe));
    assertEquals(later.length, n + 1, "a retry is scheduled: " + probe);
    later[n]();
    assertEquals(p.sockets(), 2, "and firing it builds a new socket: " + probe);
  }

  // CLOSED BY A FORGET: loomd closes the socket with 4404 (routes.ts), and the page needs to ask nothing.
  // MUTANT: onClose ignoring the code — it probes, and here the probe says 426, so it retries.
  const told: (() => void)[] = [];
  const t = runPage({ here: "api", probe: 426, timers: told });
  const n = told.length;
  t.closeSocket(4404);
  await settle();
  assertEquals(
    t.nodes.status.textContent,
    "this session was deleted — start a new one from the panel",
  );
  assertEquals(t.probes, [], "no question asked: the close said it");
  assertEquals(told.length, n, "and no retry");
});

Deno.test("web: an unchanged item keeps its DOM node, so a selection survives a real update", () => {
  // Not pushing identical state is necessary and NOT sufficient: the moment an agent really appends a
  // reply, a wholesale rebuild takes out a selection made anywhere above it. So the renderer has to
  // touch only what changed.
  //
  // MUTANT: `log.textContent = ""` followed by appending every item. Fails here.
  const { log, deliver } = runPage();
  const a = { kind: "you", blocks: [{ kind: "text", text: "first-thing-I-said" }] };
  const b = { kind: "agent", blocks: [{ kind: "text", text: "the-reply" }] };
  deliver({ type: "state", items: [a, b], busy: false });
  assertEquals(log.children.length, 2, "both items rendered");
  const keptA = log.children[0], keptB = log.children[1];

  // A REAL update: a third item arrives. Nothing above it changed.
  const c = { kind: "agent", blocks: [{ kind: "text", text: "and-more" }] };
  deliver({ type: "state", items: [a, b, c], busy: true });
  assertEquals(log.children.length, 3, "the new item is rendered");
  assert(log.children[0] === keptA, "the node a selection anchors to is the SAME object");
  assert(log.children[1] === keptB, "...for every item whose payload did not change");
  assertStringIncludes(textOf(log.children[2]), "and-more");

  // An item that DID change is discarded and rebuilt whole, so the DOM stays a function of the payload
  // and cannot disagree with the projection.
  const b2 = { kind: "agent", blocks: [{ kind: "text", text: "the-reply-extended" }] };
  deliver({ type: "state", items: [a, b2, c], busy: false });
  assert(log.children[1] !== keptB, "a changed item is not patched in place, it is rebuilt");
  assertStringIncludes(textOf(log.children[1]), "the-reply-extended");
  assert(log.children[0] === keptA, "and its neighbours are still untouched");
  assertEquals(log.children.length, 3);

  // A shorter payload must not strand the nodes past its end on screen.
  deliver({ type: "state", items: [a], busy: false });
  assertEquals(log.children.length, 1, "trailing nodes are removed");
  assert(log.children[0] === keptA);
});

Deno.test("web: a queued message draws at the bottom, marked, and becomes an ordinary item at the drain", () => {
  // The page half of the queued-message fix: msg.queued is drawn after the log as your own words, marked
  // queued; when the agent reads one, the SAME frame has it in items and not in queued, and the page must
  // draw it once, unmarked — not the new item plus a stale queued copy.
  //
  // MUTANT: make msg.queued sticky in the page (keep the last non-empty list). The count below finds 2.
  const { log, deliver } = runPage();
  const a = { kind: "you", blocks: [{ kind: "text", text: "first-thing-I-said" }] };
  const b = { kind: "agent", blocks: [{ kind: "text", text: "working-on-it" }] };
  const q = { kind: "you", blocks: [{ kind: "text", text: "said-while-busy" }] };
  deliver({ type: "state", items: [a, b], queued: [q], busy: true });
  assertEquals(log.children.length, 3, "the log and then the queued message");
  const keptA = log.children[0];
  const drawn = log.children[2];
  assertStringIncludes(textOf(drawn), "said-while-busy");
  assert(drawn.className.includes("queued"), "marked queued: " + drawn.className);
  assert(drawn.className.includes("you"), "and drawn as your own words");
  // No hint line: the dim colour is the mark, and the words live in the tooltip only (so they are never
  // read as part of the message). MUTANT: put the note element back — the text check below finds it.
  assert(
    !textOf(drawn).includes("read at the agent's next turn"),
    "no hint text in the message: " + textOf(drawn),
  );
  assertEquals(
    drawn.title,
    "queued — read at the agent's next turn",
    "the words are in the tooltip",
  );

  // The drain: the message leaves the queue and enters the transcript in ONE frame.
  deliver({ type: "state", items: [a, b, q], queued: [], busy: true });
  assertEquals(log.children.length, 3, "nothing is drawn twice");
  const all = log.children.map(textOf).join("\n");
  assertEquals(all.split("said-while-busy").length - 1, 1, "the words appear exactly once: " + all);
  assert(!log.children[2].className.includes("queued"), "and are no longer marked queued");
  assert(!all.includes("queued —"), "no queued note survives the drain");
  assert(log.children[0] === keptA, "the log above it was not rebuilt");

  // A frame without the field at all (a closed workspace) draws the log alone.
  deliver({ type: "state", items: [a], busy: false });
  assertEquals(log.children.length, 1);
});

Deno.test("web: the status row and the agent card say PARKED, not idle, when the last turn failed", () => {
  // The page half of the worse half: `idle` is what it said through six refused turns. The status row said
  // nothing at all, which reads as "fine", and the card said the enum's word.
  //
  // MUTANTS, each fails here: drop the `msg.stalled` part from the status row; drop the `why` branch in
  // drawAgents (the card says plain "idle"); leave `stalled` out of the card signature (the card keeps its
  // first drawing and never updates).
  const { nodes, deliver } = runPage();
  const agents = {
    live: 1,
    agents: [{ name: "root", status: "idle", ended: false, cache: null, root: true }],
    compaction: { count: 0, cache: null },
  };
  // FIRST the healthy frame, so the card exists and the update below has to change it.
  deliver({ type: "state", items: [], busy: false, context: 1200, contextLimit: 200000, agents });
  assertStringIncludes(nodes.ctx.textContent, "ctx ");
  assert(!nodes.status.textContent.includes("parked"), "nothing is wrong yet");
  assertStringIncludes(textOf(nodes.agentcard), "idle");

  // VERBATIM, "[loom] " and all: that is how the record stores it (loomd/notices.ts), because the marker is
  // what tells the MODEL who is speaking. The page strips it — a row drawn in loom's colour saying "parked"
  // does not need it, and a real browser read "parked — [loom] provider error: …" before this.
  const text =
    "[loom] provider error: 400 You can\u2019t include more than 5 documents in a request. " +
    "Reduce the number of documents and retry your request.";
  const said = text.slice("[loom] ".length);
  deliver({
    type: "state",
    items: [],
    busy: false,
    context: 1200,
    contextLimit: 200000,
    agents,
    stalled: { at: Date.now() - 4 * 60 * 1000, text },
  });
  // THE STATUS ROW: the word, the reason, and how long it has been that way.
  assertStringIncludes(nodes.status.textContent, "parked");
  assertStringIncludes(nodes.status.textContent, "5 documents in a request");
  assertStringIncludes(nodes.status.textContent, "4m ago");
  assertStringIncludes(nodes.ctx.textContent, "ctx ", "and it keeps saying the rest");
  assertEquals(nodes.status.className, "stalled", "in the notice colour");
  assert(!nodes.status.textContent.includes("[loom]"), nodes.status.textContent);
  assertEquals(nodes.status.title, said, "with the whole notice one hover away");
  // THE CARD: the root's row, not a sibling's, and the status word kept beside the reason.
  const card = textOf(nodes.agentcard);
  assertStringIncludes(card, "idle — provider error");
  assert(!card.includes("[loom]"), card);

  // AND IT HEALS: a frame without the field goes back to the plain reading.
  deliver({ type: "state", items: [], busy: false, context: 1200, contextLimit: 200000, agents });
  assert(!nodes.status.textContent.includes("parked"), nodes.status.textContent);
  assertEquals(nodes.status.className, "");
  assertEquals(nodes.status.title, "");
  assert(!textOf(nodes.agentcard).includes("provider error"), textOf(nodes.agentcard));
});
Deno.test("web: a HARNESS notice is drawn as loom speaking, with the time it arrived", () => {
  // The page half of the 2026-09-25 report: the reason a turn was refused has to be readable as a harness
  // notice — not as the agent, not as one more dim machinery line — and stamped, because the case it exists
  // for spanned an evening and a restart ("which turn was this" is the first question).
  //
  // MUTANTS: drop `if (it.harness) div.className += " harness"` (the marker rule and the rule stop applying,
  // so it reads as the welcome line); drop the `.noticewhen` block (no time).
  const { log, deliver } = runPage();
  // TODAY, so the stamp is the time alone (a notice from another day carries its date: the next test).
  const at = Date.now();
  const notice = {
    kind: "notice",
    harness: true,
    at,
    blocks: [{
      kind: "text",
      text: "provider error: 400 You can\u2019t include more than 5 documents in a request.",
    }],
  };
  const welcome = { kind: "notice", blocks: [{ kind: "text", text: "Welcome to loom." }] };
  deliver({ type: "state", items: [welcome, notice], busy: false });
  assertEquals(log.children.length, 2);
  const drawn = log.children[1];
  assert(drawn.className.includes("notice"), "the notice lane: " + drawn.className);
  assert(drawn.className.includes("harness"), "marked as the harness: " + drawn.className);
  assertStringIncludes(textOf(drawn), "5 documents in a request");
  // The text sits in a `.para` ELEMENT, not a bare text node: the lane markers are
  // `:first-child::before` rules and CSS structural pseudo-classes do not count text nodes, so a bare one
  // would silently lose the marker (recorded in ~/.loom/library/loomd-page-in-real-chrome).
  const inner = drawn.children[0];
  assertEquals(inner.className, "inner");
  assertEquals(inner.children[0].className, "para");
  // WHEN, from the browser's own clock — the server never guesses a zone.
  const when = inner.children.find((c: El) => c.className === "noticewhen");
  assert(when, "the time is drawn: " + inner.children.map((c: El) => c.className).join(","));
  assertEquals(when!.textContent, new Date(at).toLocaleTimeString());
  // THE PAGE'S OWN GREETING is a notice too, and is not the harness reporting a failure.
  assert(!log.children[0].className.includes("harness"), "the welcome line is unmarked");
  assert(
    !byTag(log.children[0], "div").some((d) => d.className === "noticewhen"),
    "and unstamped",
  );
});
Deno.test("web: a notice from ANOTHER DAY is stamped with its date, and one from today with the time alone", () => {
  // The page half of the 2026-09-28 report: a two-day-old interrupt drew as 9:09:27 AM with no date, over a
  // root that was working, and read as this morning. Every transcript timestamp goes through stamp().
  //
  // MUTANT: make stamp() return the time alone (drop the toDateString comparison). The old item fails.
  const { log, deliver } = runPage();
  const now = Date.now();
  const old = now - 2 * 86_400_000;
  const item = (at: number, text: string) => ({
    kind: "notice",
    harness: true,
    at,
    blocks: [{ kind: "text", text }],
  });
  deliver({
    type: "state",
    items: [item(old, "interrupted by you"), item(now, "provider error")],
    busy: false,
  });
  const when = (k: number) =>
    log.children[k].children[0].children.find((c: El) => c.className === "noticewhen")!.textContent;
  const d = new Date(old);
  const date = d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  assertEquals(when(0), date + " " + d.toLocaleTimeString(), "the date, then the time");
  assertEquals(when(1), new Date(now).toLocaleTimeString(), "today: the time alone, as before");
});
/** The row of the workspace with this id in #wslist, found by its link -- the panel draws one per row. */
function panelRowEl(list: El, id: string): El | undefined {
  return list.children.find((r) =>
    r.className.split(" ").includes("wsrow") && r.children[0]?.getAttribute("href") === "/a/" + id
  );
}
/** A button under an element, by its words -- what a person reads. */
function buttonIn(e: El, words: string): El | undefined {
  for (const c of e.children) {
    if (c.tag === "button" && c.textContent === words) return c;
    const hit = buttonIn(c, words);
    if (hit) return hit;
  }
  return undefined;
}
/** Open a row's ⋯ menu the way a click does, and return the row as redrawn. */
function openMenu(list: El, id: string): El {
  buttonIn(panelRowEl(list, id)!, "\u22ef")!.onclick!({ preventDefault: () => {} });
  return panelRowEl(list, id)!;
}
/**
 * STOP LIVES IN THE WORKSPACE'S ⋯ MENU (Xiaohu, 2026-09-29: "send and stop take too much space"), and the rule
 * from ca60ab7 went with it: an interrupt is sent on an OPEN socket or not at all, never queued.
 *
 * The 2026-09-28 report behind that rule: wsSend QUEUES a frame while the socket is not open and flushes it
 * on the next open -- right for a message, wrong for an interrupt, which means 'stop the turn I am
 * looking at': replayed after a reconnect to a restarted loomd, it stops the NEW session's first turn as
 * 'interrupted by you'. And the old Stop stayed enabled across a disconnect, because only a frame set it.
 *
 * MUTANTS, each confirmed to fail here: turnStopButton's 'b.disabled = !panelTurn.busy()' made false (idle
 * offers a live stop); panelTurn.stop calling wsSend (the interrupt is flushed at the reconnect); onClose
 * without setTurnBusy(false) (a dead socket keeps it live); the 'w.id === panelCurrentSeen' guard dropped
 * (another row offers a stop this page has no socket for); setTurnBusy not redrawing (an open menu stays
 * gray through the turn it should stop).
 */
Deno.test("web: Interrupt is in the ⋯ menu, live only mid-turn, and an interrupt is NEVER queued", async () => {
  const settle = async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  };
  const timers: (() => void)[] = [];
  const page = runPage({
    here: "api",
    probe: "unreachable",
    timers,
    workspaces: [
      {
        id: "api",
        label: "work/api",
        status: "idle",
        open: true,
        running: true,
        last: "",
        turns: 1,
      },
      {
        id: "notes",
        label: "work/notes",
        status: "idle",
        open: true,
        running: true,
        last: "",
        turns: 1,
      },
    ],
  });
  await settle();
  const { nodes, deliver, sent } = page;
  const list = nodes.wslist;
  const interrupts = () => sent.filter((s) => JSON.parse(s).type === "interrupt").length;
  const STOP = "Interrupt";
  // THE COMPOSER HAS NO STOP: the page never asks for one.
  assertEquals(
    nodes.stop,
    undefined,
    "no #stop in this fake's element list, and the script runs without it",
  );
  // IDLE: offered, where it always is, but disabled -- a browser delivers no click to a disabled button.
  deliver({ type: "state", items: [], busy: false });
  let row = openMenu(list, "api");
  let stop = buttonIn(row, STOP);
  assert(stop, "the menu of the workspace on screen has it");
  assertEquals(stop!.disabled, true, "no turn running: nothing to stop");
  assertEquals(interrupts(), 0);
  // ANOTHER ROW: this page holds one socket, and it is not that workspace's.
  assertEquals(
    buttonIn(openMenu(list, "notes"), STOP),
    undefined,
    "not offered for a workspace off screen",
  );
  assert(
    buttonIn(panelRowEl(list, "notes")!, "stop agent"),
    "that row's own menu is otherwise intact",
  );
  // MID-TURN, with the menu ALREADY OPEN: the frame that says busy lights the item in place.
  row = openMenu(list, "api");
  assertEquals(buttonIn(row, STOP)!.disabled, true);
  deliver({ type: "state", items: [], busy: true });
  stop = buttonIn(panelRowEl(list, "api")!, STOP);
  assertEquals(
    stop!.disabled,
    false,
    "a busy turn on an open socket can be stopped, from an open menu",
  );
  // THE MOUSE DOES NOT TAKE THE CARET: mousedown is cancelled, as the top row's controls do.
  let prevented = false;
  stop!.onmousedown!({ preventDefault: () => (prevented = true) });
  assert(prevented, "pressing it leaves the caret and the draft in the composer");
  nodes.in.value = "a draft";
  stop!.onclick!({ preventDefault: () => {} });
  assertEquals(interrupts(), 1, "the menu's stop on an open socket interrupts");
  assertEquals(
    JSON.parse(sent.at(-1)!),
    { type: "interrupt" },
    "the same frame the stop button sent",
  );
  assertEquals(nodes.in.value, "a draft", "and the draft is untouched");
  assertEquals(page.focused.at(-1), nodes.in, "the caret goes back to the composer on a desktop");
  assertEquals(buttonIn(panelRowEl(list, "api")!, STOP), undefined, "and the menu closes");
  // DISCONNECTED: a live-looking stop for a session that may be gone is the old bug.
  page.closeSocket();
  await settle();
  assertEquals(
    buttonIn(openMenu(list, "api"), STOP)!.disabled,
    true,
    "disconnected: nothing to stop",
  );
  // A press that races the close (a stale item): it must go nowhere, not into a queue.
  stop!.onclick!({ preventDefault: () => {} });
  // A MESSAGE typed while disconnected is still queued -- the queue's own purpose, which must not regress.
  nodes.in.value = "typed while away";
  press(nodes, "Enter");
  assertEquals(sent.length, 1, "nothing reached a closed socket");
  // RECONNECT: the retry builds a new socket and it opens, which flushes the queue.
  assert(timers.length > 0, "a retry was scheduled");
  timers.shift()!();
  assertEquals(page.sockets(), 2);
  page.openSocket();
  const flushed = sent.slice(1).map((s) => JSON.parse(s).type);
  assertEquals(flushed, ["send"], "the message is delivered and the interrupt is not: " + flushed);
  assertEquals(interrupts(), 1, "no interrupt was replayed into the new session");
  // And it stays off until a frame from the NEW session says a turn is running. (The stale press above closed
  // the menu, as every press of the item does, so it is opened again.)
  assertEquals(buttonIn(openMenu(list, "api"), STOP)!.disabled, true);
  deliver({ type: "state", items: [], busy: true });
  assertEquals(buttonIn(panelRowEl(list, "api")!, STOP)!.disabled, false);
});
/**
 * ON A PHONE the list is a drawer, and the stop is still one tap into it: the menu is the same, and pressing
 * the item closes the drawer so the turn you stopped is what you see -- without asking for the caret, which
 * on a phone would pop the keyboard over it.
 *
 * MUTANT, confirmed to fail: panelTurn.stop without 'if (onPhone()) setDrawer(false)'.
 */
Deno.test("web: on a phone, stopping the turn from the drawer's menu closes the drawer", async () => {
  const page = runPage({
    here: "api",
    width: 390,
    workspaces: [{
      id: "api",
      label: "work/api",
      status: "idle",
      open: true,
      running: true,
      last: "",
      turns: 1,
    }],
  });
  await new Promise((r) => setTimeout(r, 0));
  page.nodes.menu.onclick!({ preventDefault: () => {} });
  assertEquals(page.body.dataset.drawer, "open", "the list control opens the drawer");
  page.deliver({ type: "state", items: [], busy: true });
  const stop = buttonIn(openMenu(page.nodes.wslist, "api"), "Interrupt")!;
  assertEquals(stop.disabled, false);
  stop.onclick!({ preventDefault: () => {} });
  assertEquals(page.sent.map((s) => JSON.parse(s).type), ["interrupt"]);
  assertEquals(page.body.dataset.drawer, "closed", "the drawer closes onto the conversation");
  assertEquals(page.focused.length, 0, "and the page did not ask for the caret");
});
Deno.test("web: words handed back as unsent go into the draft once, ahead of what is typed, and are acknowledged", () => {
  // The page half of the handback: a close that ended a session with your messages still queued.
  //
  // MUTANT: drop the seq guard in the page. The second delivery pastes them twice.
  const { nodes, deliver, sent, store } = runPage();
  nodes.in.value = "half-typed";
  const frame = {
    type: "state",
    items: [],
    busy: false,
    unsent: { seq: 7, texts: ["one", "two"] },
  };
  deliver(frame);
  assertEquals(nodes.in.value, "one\n\ntwo\n\nhalf-typed");
  assert([...store.values()].includes(nodes.in.value), "saved as the draft, so a reload keeps it");
  assert(
    sent.some((s) => s.includes("unsent-taken") && s.includes("7")),
    "acknowledged: " + sent.join(" | "),
  );
  deliver(frame);
  assertEquals(
    nodes.in.value,
    "one\n\ntwo\n\nhalf-typed",
    "a repeat of the same handback is not pasted again",
  );
});

/** Every element of a given tag in the tree, depth first. */
function byTag(root: El, tag: string): El[] {
  const out: El[] = [];
  const walkEl = (e: El) => {
    if (e.tag === tag) out.push(e);
    for (const c of e.children) walkEl(c);
  };
  walkEl(root);
  return out;
}

/** Render one message of a given KIND through the REAL page script and return the node it produced. */
function renderAs(kind: string, md: string): El {
  const { log, deliver } = runPage();
  deliver({
    type: "state",
    items: [{ kind, blocks: [{ kind: "text", text: md }] }],
    busy: false,
  });
  return log.children[0];
}

/** Render one agent message through the REAL page script and return the node it produced. */
/** Every element with this class, anywhere under root. A table's scroll WRAPPER is the one that matters, and
 * an assertion on the parent is what shows the table is inside something that scrolls. */
function byClass(root: El, cls: string): El[] {
  const out: El[] = [];
  const walk = (e: El) => {
    if (e.className === cls) out.push(e);
    for (const c of e.children) walk(c);
  };
  walk(root);
  return out;
}

function renderMd(md: string): El {
  return renderAs("agent", md);
}

/**
 * MARKDOWN, through the real page script against the DOM fake.
 *
 * Xiaohu reported that a table "looks bad" in loomd while rendering properly in the CLI. It did: the web
 * renderer handled fenced code and inline code and NOTHING else, so a table arrived as literal pipes. This
 * covers the twelve constructs `loom/cli/markdown.ts` renders, now that the page can use regexes at all.
 *
 * Asserted on TAGS, not text: a paragraph and a table have the same text and completely different meaning.
 */
Deno.test("web markdown: a GFM table becomes a real table, with alignment from the delimiter row", () => {
  const node = renderMd("| a | b | c |\n|---|---:|:--:|\n| 1 | 2 | 3 |\n| 4 | 5 | 6 |");
  const tables = byTag(node, "table");
  assertEquals(tables.length, 1, "a delimiter row makes the line above it a header");
  assertEquals(byTag(node, "tr").length, 3, "header plus two body rows");
  assertEquals(byTag(node, "th").length, 3);
  assertEquals(byTag(node, "td").length, 6);
  // The browser does the layout, so alignment is just text-align — this is the whole reason the web version
  // is smaller than the terminal one, which has to measure and pad.
  const lastRow = byTag(node, "tr")[2];
  assertEquals(lastRow.children.map((c) => c.style.textAlign ?? ""), ["", "right", "center"]);

  // AND IT SITS IN A SCROLL CONTAINER OF ITS OWN (reported 2026-10-01, from a phone: a table too wide for the
  // screen was squeezed into it, every cell wrapping onto three lines). The wrapper is what scrolls and what
  // carries the width cap; the table keeps the width its columns ask for inside it. A PARENT assertion,
  // because one element cannot do both -- that is the trap web_test.ts pins in the CSS.
  // MUTANT: return the table itself from tableEl. Fails here.
  const wraps = byClass(node, "tablewrap");
  assertEquals(wraps.length, 1, "one scroll container for the one table");
  assertEquals(wraps[0].children.length, 1, "holding just the table");
  assertEquals(wraps[0].children[0], tables[0], "the very table measured above");
});

Deno.test("web markdown: a line of pipes WITHOUT a delimiter row stays prose", () => {
  // The delimiter is what makes a table; pipes alone are a paragraph. Getting this wrong turns any sentence
  // containing a pipe into a one-row table.
  //
  // TWO LINES, deliberately. The first version of this test passed a single line — and the table branch is
  // guarded by `i + 1 < lines.length`, so it was never even reached: the test proved nothing, and a mutant
  // that removed the delimiter check survived it. A following line is what forces the check to run.
  const node = renderMd("this | that | other\nand a second line | with pipes");
  assertEquals(byTag(node, "table").length, 0, "only a delimiter row may create a table");
  // And a table that IS valid still works two lines in, so this is not passing by refusing everything.
  const real = renderMd("intro\n\n| a | b |\n|---|---|\n| 1 | 2 |");
  assertEquals(byTag(real, "table").length, 1);
});

Deno.test("web markdown: headings, lists, blockquote and rule all get their own element", () => {
  const node = renderMd(
    "# h one\n## h two\n\n- a\n- b\n\n1. one\n2. two\n\n> quoted\n> more\n\n---\n",
  );
  assertEquals(byTag(node, "h1").length, 1);
  assertEquals(byTag(node, "h2").length, 1);
  assertEquals(byTag(node, "ul").length, 1);
  assertEquals(byTag(node, "ol").length, 1);
  // Consecutive items merge into ONE list rather than one list each.
  assertEquals(byTag(node, "li").length, 4);
  assertEquals(byTag(node, "blockquote").length, 1);
  assertEquals(byTag(node, "hr").length, 1);
});

/**
 * CommonMark numbers an ordered list from its FIRST item and ignores every number after it (6.3),
 * and the page builds a real ol -- so the one number the page can get wrong is the one the list
 * STARTS at, and without the attribute "3. 4. 5." drew as 1. 2. 3. (Xiaohu, 2026-10-06).
 */
Deno.test("web markdown: an ordered list starts where its first item says", () => {
  const ones = renderMd("1. a\n1. b\n1. c");
  assertEquals(byTag(ones, "ol").length, 1, "one list");
  assertEquals(byTag(ones, "li").length, 3, "three items, numbered by the browser");
  assertEquals(
    byTag(ones, "ol")[0].getAttribute("start"),
    null,
    "a list starting at 1 needs no attribute",
  );
  // The first item is where the list starts; the 7 and the 9 are ignored.
  const three = renderMd("3. a\n7. b\n9. c");
  assertEquals(byTag(three, "ol")[0].getAttribute("start"), "3");
  assertEquals(byTag(three, "li").map(textOf), ["a", "b", "c"]);
  // 0 is a start HTML honours, and it must not be dropped along with the 1.
  assertEquals(byTag(renderMd("0. a\n0. b"), "ol")[0].getAttribute("start"), "0");
  // An unordered list stays a ul and gets no attribute at all.
  const ul = renderMd("- a\n- b");
  assertEquals(byTag(ul, "ul").length, 1, "still an unordered list");
  assertEquals(byTag(ul, "ol").length, 0);
  assertEquals(byTag(ul, "ul")[0].getAttribute("start"), null);
});

Deno.test("web markdown: bold, italic, strike and links", () => {
  const node = renderMd("**b** and *i* and ~~s~~ and [t](https://e.com/x)");
  assertEquals(byTag(node, "strong").length, 1);
  assertEquals(byTag(node, "em").length, 1);
  assertEquals(byTag(node, "s").length, 1);
  const links = byTag(node, "a");
  assertEquals(links.length, 1);
  assertEquals(links[0].getAttribute("href"), "https://e.com/x");
});

/**
 * MARKDOWN STILL RENDERS, through the page's OWN parser -- the one INLINED into the page's script at
 * assembly time (loomd/web_parser_js.ts), not the module the test rig used to pass in.
 *
 * The assembly strips the parser's export keywords and puts its source in a scope of its own, so this is
 * the assertion that the result is a WORKING parser and not merely a text that parses: a fence and an
 * http link come out as the elements the renderer is supposed to build.
 */
Deno.test("web markdown: a fence and a link render through the page's inlined parser", () => {
  const node = renderMd("```js\nconst x = 1; // note\n```\n\nsee [docs](https://e.com/x)");
  const pre = byTag(node, "pre");
  assertEquals(pre.length, 1, "a fence is a pre");
  assertEquals(pre[0].className, "code");
  assertEquals(byTag(pre[0], "span")[0].className, "lang");
  assertEquals(
    byTag(pre[0], "span")[0].textContent,
    "js",
    "the fence's own language, on the block",
  );
  const code = byTag(pre[0], "code");
  assertEquals(code.length, 1);
  // The fence's MARKERS are gone and its text is there, as text nodes and token spans.
  const text = (e: El): string => e.children.length ? e.children.map(text).join("") : e.textContent;
  assertStringIncludes(text(code[0]), "const x = 1;", "the code, not the backticks");
  assert(!text(code[0]).includes("```"), "no fence markers survive");
  assert(byTag(pre[0], "span").length > 1, "the highlighter tokenised it into spans");
  const links = byTag(node, "a");
  assertEquals(links.length, 1, "the link is an anchor");
  assertEquals(links[0].getAttribute("href"), "https://e.com/x");
});

/**
 * The three ordering traps `loom/cli/markdown.ts` already paid for.
 *
 * Each is invisible until it corrupts output. CORRECTED 2026-09-24: these used to be credited to the
 * ALTERNATION ORDER of a single scan, and that claim was false -- see the table-driven test below, where a
 * FAILED `**` left a lone `*` to the LEFT of a code span and emphasis won on leftmost matching. `inlineInto`
 * now parks code spans and links behind a sentinel first, which is what actually keeps emphasis out of them.
 */
Deno.test("web markdown: emphasis never reaches inside code or a url, and spaced stars are not italic", () => {
  // 1. An underscore inside a code span is not italics — and neither is a STAR, which is the case that
  // catches the ** branch being reordered ahead of the code branch.
  const stars2 = renderMd("use `a**b**c` here");
  assertEquals(byTag(stars2, "strong").length, 0, "bold must not be found inside a code span");
  assertEquals(byTag(stars2, "code")[0].textContent, "a**b**c");
  const code = renderMd("use `snake_case_name` here");
  assertEquals(byTag(code, "em").length, 0, "emphasis must not see inside a code span");
  assertEquals(byTag(code, "code")[0].textContent, "snake_case_name");

  // 2. A url's underscores are not italics, and the href survives whole.
  const link = renderMd("see [docs](https://e.com/a_b_c) now");
  assertEquals(byTag(link, "em").length, 0, "emphasis must not see inside a url");
  assertEquals(byTag(link, "a")[0].getAttribute("href"), "https://e.com/a_b_c");

  // 3. `a * b * c` is arithmetic, not italics — the non-space lookahead is what makes that true.
  const stars = renderMd("a * b * c");
  assertEquals(byTag(stars, "em").length, 0, "a star followed by a space cannot open emphasis");
});

/**
 * THE PRECEDENCE RULE, TABLE-DRIVEN: a code span binds tighter than emphasis, which is CommonMark and was not
 * what this renderer did.
 *
 * Reported by Xiaohu 2026-09-24, as a list item whose bold wrapped a code span containing a star:
 *
 *     - **`grep notifyWhenIdle loomd/*.ts`** finds one *comment* and no code.
 *
 * It rendered with no bold, a stray leading star, and `loomd/.ts` -- the star INSIDE the code span deleted.
 * The old single scan's bold branch could not cross that star ([^*]), so `**` never matched at the item's
 * first star; one character later the ITALIC branch did, opening to the LEFT of the code span and closing on
 * the star inside it, and leftmost matching handed emphasis a code span it had swallowed. `inlineInto` now
 * parks code spans and links behind a private-use sentinel before any delimiter is looked for.
 *
 * A TABLE, because the risk in this fix is repairing one input and breaking three.
 *
 * `***both***` USED to be pinned as `*<strong>both</strong>*`, the regex renderer's limitation. Since the
 * delimiter-run algorithm (2026-09-25, nested emphasis) it is CommonMark's `<em><strong>both</strong></em>`
 * (spec example 467); the full 6.2 table is its own test below.
 *
 * MUTANTS of the REGEX renderer this table was written against (2026-09-24), all four confirmed to fail it: the old single-scan regex restored; the italic branch's
 * non-space lookahead removed; the bold branch's [^*] made a lazy .+?; and `parked` dropped from one
 * `emphInto` recursion, which leaks the sentinel into the text.
 */
Deno.test("web markdown: a code span binds tighter than emphasis, across a table of inline cases", () => {
  /** tag(text, children) -- a paragraph and a table have the same text, so the SHAPE is the claim. */
  const shape = (e: El): string =>
    e.tag === "#text" ? JSON.stringify(e.textContent) : e.tag + "(" +
      (e.textContent ? JSON.stringify(e.textContent) : "") + e.children.map(shape).join("") + ")";
  const B = "`"; // a backtick, named so the sources below stay readable
  const cases: [string, string, string][] = [
    [
      "the reported case: bold wrapping a code span whose content holds a star",
      "- **" + B + "grep notifyWhenIdle loomd/*.ts" + B + "** finds one *comment* and no code.",
      'div(div(ul(li(strong(code("grep notifyWhenIdle loomd/*.ts"))" finds one "em("comment")" and no code."))))',
    ],
    ["bold", "**bold**", 'div(div(div(strong("bold"))))'],
    ["italic", "*italic*", 'div(div(div(em("italic"))))'],
    ["a code span", B + "code" + B, 'div(div(div(code("code"))))'],
    [
      "underscores inside a code span are not italics",
      "x " + B + "_underscores_" + B + " y",
      'div(div(div("x "code("_underscores_")" y")))',
    ],
    [
      "stars inside a code span are not bold",
      "x " + B + "a**b**c" + B + " y",
      'div(div(div("x "code("a**b**c")" y")))',
    ],
    ["a * b * c is arithmetic, not italics", "a * b * c", 'div(div(div("a * b * c")))'],
    [
      "***both*** is em wrapping strong, CommonMark example 467",
      "***both***",
      'div(div(div(em(strong("both")))))',
    ],
    ["strikethrough", "~~strike~~", 'div(div(div(s("strike"))))'],
    [
      "a url whose path holds an underscore keeps it, and is not italicised",
      "see [docs](https://e.com/a_b_c) now",
      'div(div(div("see "a("docs")" now")))',
    ],
    ["bold wrapping a link", "**[t](https://e.com/x)**", 'div(div(div(strong(a("t")))))'],
    [
      "bold SPANNING a code span, which the parked sentinel must not break",
      "**a " + B + "b" + B + " c**",
      'div(div(div(strong("a "code("b")" c"))))',
    ],
  ];
  for (const [name, src, want] of cases) {
    const node = renderMd(src);
    assertEquals(shape(node), want, name);
    // The sentinel is an implementation detail; a single one on screen is a rendering bug of its own.
    assert(!textOf(node).includes("\uE000"), name + ": no sentinel reached the text");
  }
  // THE PROPERTY THE BUG VIOLATED, asserted on its own and against the SOURCE rather than a literal: a code
  // span's text is the bytes between its backticks, whatever emphasis surrounds it.
  for (const [name, src] of cases) {
    const want = [...src.matchAll(new RegExp(B + "([^" + B + "]+)" + B, "g"))].map((m) => m[1]);
    assertEquals(
      byTag(renderMd(src), "code").map((c) => c.textContent),
      want,
      name + ": every code span holds the source between its backticks, byte for byte",
    );
  }
  // And the URL survives whole, which the shape above cannot show.
  assertEquals(
    byTag(renderMd("see [docs](https://e.com/a_b_c) now"), "a")[0].getAttribute("href"),
    "https://e.com/a_b_c",
  );
});
Deno.test("web markdown: markup in model output is TEXT — the DOM output builds nodes, never parses HTML", () => {
  // The parser hands the DOM output plain strings, and the DOM output only ever sets textContent or makes a
  // text node. So a tag in a label, in emphasis, in a heading, in a cell or in a code span stays visible text.
  const md =
    "# <img src=x onerror=alert(1)>\n\n**<script>alert(1)</script>** [<b>x</b>](https://e.com) `<i>`\n\n" +
    "| <u>h</u> |\n|---|\n| <s>c</s> |";
  const node = renderMd(md);
  for (const tag of ["script", "img", "b", "i", "u"]) assertEquals(byTag(node, tag).length, 0, tag);
  const text = textOf(node);
  for (
    const raw of [
      "<img src=x onerror=alert(1)>",
      "<script>alert(1)</script>",
      "<b>x</b>",
      "<i>",
      "<u>h</u>",
    ]
  ) {
    assertStringIncludes(text, raw);
  }
  // The structure around the text is still real: strong, the link, the inline code and the table.
  assertEquals(byTag(node, "strong").length, 1);
  assertEquals(byTag(node, "a").length, 1);
  assertEquals(byTag(node, "table").length, 1);
  // A soft line break is part of its text node, not a node of its own: the paragraph reads as it was written.
  assertEquals(mdShape(renderMd("a\nb *c*")), 'div(div(div("a\\nb "em("c"))))');
});

Deno.test("web markdown: a non-http link is rendered as TEXT, never as an href", () => {
  // This renders MODEL OUTPUT, so a javascript: url is the one injection a DOM-building renderer can still
  // let through. Anything that is not http(s) stays visible text.
  for (const bad of ["javascript:alert(1)", "data:text/html,<b>x", "vbscript:x"]) {
    const node = renderMd("click [here](" + bad + ")");
    assertEquals(byTag(node, "a").length, 0, bad + " must not become a link");
  }
});

/**
 * CODE SPANS OF ANY BACKTICK RUN, CommonMark 6.1. Reported by Xiaohu 2026-09-25: a reply holding
 * `` `x ${attach(p)}` `` -- a DOUBLE-backtick span whose content starts and ends with a backtick -- rendered
 * as fragments. Phase 1 knew only single-backtick spans (a backtick, non-backticks, a backtick), so the
 * first match was the two inner backticks around a SPACE, and the rest fell apart.
 *
 * The rule now: a run of N backticks opens, the next run of EXACTLY N closes; line endings become spaces;
 * one space is stripped from each end when both ends are spaces and the content is not all spaces; an
 * unmatched opening run is literal text and the scan resumes after it; backslash is not an escape inside.
 */
/** tag(text, children) -- the same shape notation as the precedence table above. */
function mdShape(e: El): string {
  return e.tag === "#text" ? JSON.stringify(e.textContent) : e.tag + "(" +
    (e.textContent ? JSON.stringify(e.textContent) : "") + e.children.map(mdShape).join("") + ")";
}

Deno.test("web markdown: the reported double-backtick span, in strong and in a table cell", () => {
  // The two lines of the reply that showed it, verbatim.
  const strong = renderMd("**`` `x ${attach(p)}` `` now throws**");
  assertEquals(mdShape(strong), 'div(div(div(strong(code("`x ${attach(p)}`")" now throws"))))');
  const table = renderMd(
    "| form | before | after |\n|---|---|---|\n" +
      "| `` `chart: ${f(p)}` `` | works | throws, naming the list form (0 real call sites) |",
  );
  const tds = byTag(table, "td");
  assertEquals(tds.length, 3, "one body row of three cells");
  assertEquals(mdShape(tds[0]), 'td(code("`chart: ${f(p)}`"))');
  assertEquals(textOf(tds[1]), "works");
  assertEquals(textOf(tds[2]), "throws, naming the list form (0 real call sites)");
});

Deno.test("web markdown: CommonMark 6.1 code-span examples", () => {
  // [spec example number, source, shape of the paragraph]. 344 and 346 are skipped: they are about raw HTML
  // and autolinks winning over a code span, and this renderer has neither.
  const P = (s: string) => "div(div(div(" + s + ")))";
  const cases: [number, string, string][] = [
    [328, "`foo`", P('code("foo")')],
    [329, "`` foo ` bar ``", P('code("foo ` bar")')],
    [330, "` `` `", P('code("``")')],
    [331, "`  ``  `", P('code(" `` ")')],
    [332, "` a`", P('code(" a")')],
    [333, "`\u00a0b\u00a0`", P('code("\u00a0b\u00a0")')],
    [334, "` `\n`  `", P('code(" ")"\\n"code("  ")')],
    [335, "``\nfoo\nbar  \nbaz\n``", P('code("foo bar   baz")')],
    [336, "``\nfoo \n``", P('code("foo ")')],
    [337, "`foo   bar \nbaz`", P('code("foo   bar  baz")')],
    [338, "`foo\\`bar`", P('code("foo\\\\")"bar`"')],
    [339, "``foo`bar``", P('code("foo`bar")')],
    [340, "` foo `` bar `", P('code("foo `` bar")')],
    [341, "*foo`*`", P('"*foo"code("*")')],
    [342, "[not a `link](/foo`)", P('"[not a "code("link](/foo")")"')],
    [343, '`<a href="foo`">`', P('code("<a href=\\"foo")"\\">`"')],
    [345, "`<https://foo.bar.`baz>`", P('code("<https://foo.bar.")"baz>`"')],
    [347, "```foo``", P('"```foo``"')],
    [348, "`foo", P('"`foo"')],
    [349, "`foo``bar``", P('"`foo"code("bar")')],
  ];
  for (const [n, src, want] of cases) {
    const node = renderMd(src);
    assertEquals(mdShape(node), want, "CommonMark example " + n + ": " + JSON.stringify(src));
    assert(!textOf(node).includes("\uE000"), n + ": no sentinel reached the text");
  }
});

Deno.test("web markdown: a code span binds tighter than emphasis and links, at any run length", () => {
  const P = (s: string) => "div(div(div(" + s + ")))";
  const cases: [string, string, string][] = [
    [
      "the brief's case: the star inside the span is not a delimiter",
      "*a`*`b*",
      P('em("a"code("*")"b")'),
    ],
    ["the same at run length two", "*a`` * ``b*", P('em("a"code("*")"b")')],
    [
      "a span wrapping link syntax is code, not a link",
      "``[t](https://e.com/x)``",
      P('code("[t](https://e.com/x)")'),
    ],
    [
      "a span inside link text holding a ]",
      "[a `]` b](https://e.com/x)",
      P('a("a "code("]")" b")'),
    ],
    [
      "a span swallowing a link's url breaks the link",
      "[a](https://e.com/`x)`",
      P('"[a](https://e.com/"code("x)")'),
    ],
    ["a span wholly inside a url stays part of it", "[a](https://e.com/`x`)", P('a("a")')],
    [
      "bold spanning a double-backtick span with a lone backtick inside",
      "**a `` ` `` b**",
      P('strong("a "code("`")" b")'),
    ],
    ["an unmatched run is literal and a later span still opens", "``a `b`", P('"``a "code("b")')],
  ];
  for (const [name, src, want] of cases) {
    assertEquals(mdShape(renderMd(src)), want, name);
  }
  assertEquals(
    byTag(renderMd("[a](https://e.com/`x`)"), "a")[0].getAttribute("href"),
    "https://e.com/`x`",
  );
});

/**
 * NESTED EMPHASIS, reported by Xiaohu 2026-09-25 as one line of an agent reply (BT is a backtick):
 *
 *     - **BTattachBT is for what a model must *see*, not for any file.** That means images and PDFs, recognised
 *
 * rendered as a stray star, an italic run from the SECOND star of the opening ** to the star before see, and
 * a second italic to the star after it. Bold was a regex whose content class was [^*], so it could not hold
 * the *see* inside it and never matched; the italic branch then paired stars one at a time. The list, the
 * code span and the trailing .** were all innocent: the bare paragraph fails identically.
 */
Deno.test("web markdown: the reported line, emphasis nested inside strong", () => {
  const line =
    "**`attach` is for what a model must *see*, not for any file.** That means images and PDFs, recognised";
  const inner = 'strong(code("attach")" is for what a model must "em("see")", not for any file.")' +
    '" That means images and PDFs, recognised"';
  assertEquals(
    mdShape(renderMd("- " + line)),
    "div(div(ul(li(" + inner + "))))",
    "inside a list item",
  );
  assertEquals(mdShape(renderMd(line)), "div(div(div(" + inner + ")))", "as a bare paragraph");
});

Deno.test("web markdown: a code span beside a delimiter flanks as the punctuation it replaced", () => {
  // The sentinel stands where a backtick stood, and a backtick is punctuation to 6.2's flanking rules. Checked
  // against the reference parser's rule: foo**BTxBT** is literal (a ** after a letter and before punctuation
  // is not left-flanking), and BTxBT_foo_ is emphasis (an _ after punctuation may open).
  const B = "\x60";
  assertEquals(
    mdShape(renderMd("foo**" + B + "x" + B + "**")),
    'div(div(div("foo**"code("x")"**")))',
  );
  assertEquals(mdShape(renderMd(B + "x" + B + "_foo_")), 'div(div(div(code("x")em("foo"))))');
});

/** A paragraph node as HTML, attributes limited to href: the shape the spec's examples are written in. */
function mdHtml(e: El): string {
  const esc = (s: string) =>
    s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll(
      '"',
      "&quot;",
    );
  if (e.tag === "#text") return esc(e.textContent);
  const href = e.tag === "a" ? ' href="' + esc(e.getAttribute("href") ?? "") + '"' : "";
  return "<" + e.tag + href + ">" + (e.textContent ? esc(e.textContent) : "") +
    e.children.map(mdHtml).join("") +
    "</" + e.tag + ">";
}

Deno.test("web markdown: CommonMark 6.2 emphasis examples", () => {
  // The fixture names what is skipped and why. This renderer follows only http(s) links, so the spec's
  // relative /url is rewritten to an absolute one on both sides; nothing else is changed. 353 (NBSP-a-NBSP
  // between stars) is no longer skipped: the old list marker took the NBSP as a bullet; the parser does not.
  const abs = (s: string) =>
    s.replaceAll("(/url)", "(https://e.com/url)").replaceAll('"/url"', '"https://e.com/url"');
  const failed: string[] = [];
  for (const [n, md, html] of EMPHASIS_EXAMPLES) {
    const para = renderMd(abs(md)).children[0].children[0];
    const got = para.children.map(mdHtml).join("");
    if (got !== abs(html)) {
      failed.push(n + ": " + JSON.stringify(md) + "\n   want " + abs(html) + "\n   got  " + got);
    }
  }
  assertEquals(failed, [], failed.length + " of " + EMPHASIS_EXAMPLES.length + " examples differ");
});

Deno.test("web markdown: a pipe inside a code span does not split a table cell", () => {
  const table = renderMd(
    "| expr | note |\n|---|---|\n| `a | b` | one |\n| `` x|`|y `` | two |\n| a \\| b | escaped |",
  );
  const rows = byTag(table, "tr").slice(1);
  assertEquals(rows.map((r) => r.children.length), [2, 2, 2], "every body row keeps two cells");
  assertEquals(mdShape(rows[0].children[0]), 'td(code("a | b"))');
  assertEquals(mdShape(rows[1].children[0]), 'td(code("x|`|y"))');
  // GFM's own escape for a pipe in a cell, outside any span.
  assertEquals(textOf(rows[2].children[0]), "a | b");
  // And a row whose only pipes are inside a span is not a table row at all.
  assertEquals(byTag(renderMd("`a | b`\n|---|---|"), "table").length, 0);
});

/**
 * MARKDOWN IS THE AGENT REPLY ONLY. Every other kind renders as literal text.
 *
 * Asked for by Xiaohu 2026-09-23: "no need to apply markdown syntax to the tool call/results/notification
 * (gray out text) on web UI. markdown format should only be applied to loom response." renderItem called
 * textNodes for EVERY text block regardless of kind, so a tool result containing pipes became a table and
 * one containing stars went bold — machinery output was reformatted as prose.
 *
 * On TAGS, not text, for the reason above: a paragraph and a table have the same text. And the literal text
 * has to SURVIVE, or this would also pass for a renderer that dropped the block altogether.
 */
Deno.test("web markdown: only the agent reply is parsed, machine/notice/you stay literal", () => {
  const md = [
    "| a | b |",
    "|---|---|",
    "| 1 | 2 |",
    "",
    "# heading",
    "",
    "**bold** and *italic* and " + "`code`" + " and [x](https://e.com)",
    "",
    "- item one",
  ].join("\n");
  // THE CONTROL, first: the agent still gets all of it. Without this the assertions below would also pass
  // against a renderer that had stopped parsing markdown anywhere at all.
  const agent = renderAs("agent", md);
  for (const tag of ["table", "h1", "strong", "em", "code", "ul", "a"]) {
    assertEquals(byTag(agent, tag).length, 1, tag + " is still built for the agent");
  }
  for (const kind of ["machine", "notice", "you"]) {
    const node = renderAs(kind, md);
    for (
      const tag of ["table", "tr", "th", "td", "h1", "strong", "em", "code", "pre", "ul", "li", "a"]
    ) {
      assertEquals(byTag(node, tag).length, 0, "<" + tag + "> must not be built for kind " + kind);
    }
    // NOT PARSED rather than not rendered: every character the model sent is still on screen.
    const text = textOf(node);
    for (const lit of ["| a | b |", "# heading", "**bold**", "*italic*", "- item one"]) {
      assertStringIncludes(text, lit, lit + " survives verbatim for kind " + kind);
    }
    // The turn markers ("» " for you, "···  " for machine) are ".inner > :first-child::before" rules, and
    // CSS structural pseudo-classes do not count text nodes — so the plain text must stay inside an
    // ELEMENT or both markers silently vanish. A bare createTextNode here would have done exactly that.
    assertEquals(node.children[0].className, "inner");
    assertEquals(
      node.children[0].children[0].className,
      "para",
      "the marker hangs on an element child, never on a text node",
    );
  }
});
/** Press a key in the input box, through the page OWN handler. Returns whether the page cancelled it. */
function press(
  nodes: Record<string, El>,
  key: string,
  mods: { ctrl?: boolean; shift?: boolean; meta?: boolean } = {},
): boolean {
  let prevented = false;
  nodes.in.onkeydown!({
    key,
    ctrlKey: !!mods.ctrl,
    shiftKey: !!mods.shift,
    metaKey: !!mods.meta,
    altKey: false,
    preventDefault: () => {
      prevented = true;
    },
  });
  return prevented;
}

/**
 * READLINE KILLS in the input box: Ctrl-W for the word, Ctrl-U for the line. Asked for by Xiaohu 2026-09-23.
 *
 * Driven through the REAL page handler against the DOM fake, which is why the fake grew a caret: the whole
 * behaviour is a function of selectionStart/selectionEnd, and a fake without them could only have been
 * worked around.
 */

/**
 * THE DRAFT, PER WORKSPACE. Xiaohu, 2026-09-23: "the input box content of one workspace will be gone once I
 * switch to another workspace and back. Please fix this so that my type for each workdir is not lost when
 * switch workspace on loomd."
 *
 * Three page LOADS sharing one storage, because that is what switching workspace is -- every workspace is
 * its own URL, so the textarea is a new empty element each time. A single runPage cannot show any of this.
 */
Deno.test("web input: a draft survives a workspace switch, and every workspace keeps its own", () => {
  const store = new Map<string, string>();
  const first = runPage({ here: "alpha", store });
  first.nodes.in.value = "half a thought";
  first.nodes.in.oninput!();
  assertEquals(store.get("loom.draft.alpha"), "half a thought");

  // ANOTHER WORKSPACE IS NOT YOURS. Its box comes up empty -- a shared key would put alpha's half-written
  // message into beta's conversation, which is worse than losing it -- and typing here cannot touch alpha's.
  const other = runPage({ here: "beta", store });
  assertEquals(other.nodes.in.value, "");
  other.nodes.in.value = "beta's own";
  other.nodes.in.oninput!();
  assertEquals(store.get("loom.draft.alpha"), "half a thought");
  assertEquals(store.get("loom.draft.beta"), "beta's own");

  // AND BACK: in the BOX, not merely in storage. Restoring into storage only would pass a weaker test and
  // still show him an empty box.
  assertEquals(runPage({ here: "alpha", store }).nodes.in.value, "half a thought");

  // EMPTYING THE BOX IS AN INSTRUCTION TOO: clearing it drops the key, so nothing comes back next time.
  const back = runPage({ here: "alpha", store });
  back.nodes.in.value = "";
  back.nodes.in.oninput!();
  assertEquals(store.has("loom.draft.alpha"), false);
});

/**
 * THE PICKER'S SLOT IS NOT A SESSION'S, from the conversation side.
 *
 * The page at / has no session, so it keys its draft on a name no session can have ("loom.draft.new", an id
 * being a run stamp). A conversation must restore only ITS own slot: the other direction, that a session's
 * draft is not poured into the picker, is in `loomd_panel_test.ts`, where the picker's own script is what
 * runs.
 *
 * MUTANT: key the draft on one shared slot and both assertions here fail -- which is the bug Xiaohu reported on
 * 2026-09-23, in the other direction.
 */
Deno.test("web input: the picker draft is not restored into a session", () => {
  const store = new Map<string, string>([["loom.draft.new", "half a first message"]]);
  assertEquals(
    runPage({ here: "alpha", store }).nodes.in.value,
    "",
    "a conversation restores only its own slot",
  );
  store.set("loom.draft.alpha", "alpha own half-written message");
  assertEquals(
    runPage({ here: "alpha", store }).nodes.in.value,
    "alpha own half-written message",
    "and its own is still there",
  );
});
Deno.test("web input: a SENT message is not a draft, and a killed word stays killed", () => {
  const store = new Map<string, string>();
  const { nodes, sent } = runPage({ here: "alpha", store });
  nodes.in.value = "ship it";
  nodes.in.oninput!();
  press(nodes, "Enter");
  assertEquals(sent.length, 1, "the Enter press really sent");
  assertEquals(
    store.has("loom.draft.alpha"),
    false,
    "a message already on its way to the agent must not be restored as something still unsent",
  );
  assertEquals(runPage({ here: "alpha", store }).nodes.in.value, "");

  // A PROGRAMMATIC edit fires no 'oninput' at all, so Ctrl-W has to save for itself -- otherwise the next
  // load restores the word that was just killed, which is the opposite of what the key is for.
  nodes.in.value = "foo bar";
  nodes.in.selectionStart = 7;
  nodes.in.selectionEnd = 7;
  press(nodes, "w", { ctrl: true });
  assertEquals(nodes.in.value, "foo ");
  assertEquals(store.get("loom.draft.alpha"), "foo ");
});
Deno.test("web input: Enter that COMMITS an IME composition does not send", () => {
  // Found in the loomd review (2026-09-25), in headless Chrome over CDP: with a composition open
  // (`Input.imeSetComposition` "nihao"), Enter arrived as key "Enter", keyCode 229, isComposing true — and
  // the page sent the half-composed text to the agent. Pinyin, kana and hangul all commit with Enter.
  //
  // MUTANT: drop `if (e.isComposing || e.keyCode === 229) return;` from onkeydown. Fails here.
  const { nodes, sent } = runPage();
  nodes.in.value = "nihao";
  const key = (extra: Record<string, unknown>) =>
    nodes.in.onkeydown!({
      key: "Enter",
      ctrlKey: false,
      shiftKey: false,
      metaKey: false,
      altKey: false,
      preventDefault: () => {},
      ...extra,
    });
  key({ isComposing: true, keyCode: 229 });
  key({ isComposing: false, keyCode: 229 });
  assertEquals(sent.length, 0, "an Enter inside a composition is the IME's, not a send");
  assertEquals(nodes.in.value, "nihao", "and the text stays in the box");
  key({ isComposing: false, keyCode: 13 });
  assertEquals(sent.length, 1, "the next, ordinary Enter sends it");
});
Deno.test("web input: Ctrl-W kills the word before the caret, Ctrl-U the line, and neither sends", () => {
  const { nodes, sent } = runPage();
  const inp = nodes.in;
  const draft = (v: string, caret = v.length) => {
    inp.value = v;
    inp.selectionStart = caret;
    inp.selectionEnd = caret;
  };

  // THE WHITESPACE BEFORE THE CARET GOES FIRST, then the word: both of these leave "foo ".
  draft("foo bar   ");
  assert(press(nodes, "w", { ctrl: true }), "the page claims the chord");
  assertEquals(inp.value, "foo ");
  draft("foo bar");
  press(nodes, "w", { ctrl: true });
  assertEquals(inp.value, "foo ");
  // Mid-string: only what is BEHIND the caret goes, and the caret lands where the kill started.
  draft("alpha beta gamma", 10);
  press(nodes, "w", { ctrl: true });
  assertEquals(inp.value, "alpha  gamma");
  assertEquals(inp.selectionStart, 6);
  assertEquals(inp.selectionEnd, 6);

  // CTRL-U IS THE CURRENT LINE, not the whole box. This is the decision the multi-line textarea forces, and
  // it is the one thing here a reader is most likely to disagree with, so it is pinned: the earlier lines of
  // a draft survive, because nothing can bring them back.
  draft("first line" + "\n" + "second line");
  press(nodes, "u", { ctrl: true });
  assertEquals(inp.value, "first line" + "\n");
  draft("just this");
  press(nodes, "u", { ctrl: true });
  assertEquals(inp.value, "", "one line and no newline: the line IS the box");

  // A SELECTION is killed exactly, by either key — the user pointed at it.
  for (const key of ["w", "u"]) {
    inp.value = "abcdef";
    inp.selectionStart = 1;
    inp.selectionEnd = 4;
    press(nodes, key, { ctrl: true });
    assertEquals(inp.value, "aef", "Ctrl-" + key + " deletes the selection and nothing more");
  }

  // CARET AT 0: nothing happens. Nothing is deleted and — the trap worth pinning — nothing is SENT, because
  // a kill that fell through to the Enter path would fire the draft off mid-edit.
  draft("untouched", 0);
  press(nodes, "w", { ctrl: true });
  press(nodes, "u", { ctrl: true });
  assertEquals(inp.value, "untouched");
  assertEquals(sent.length, 0, "a kill key never sends");

  // AND ENTER STILL SENDS, so the kills were added to the handler rather than replacing it.
  draft("ship it");
  assert(press(nodes, "Enter"));
  assertEquals(sent.length, 1);
  assertStringIncludes(sent[0], "ship it");
  assertEquals(inp.value, "", "send() clears the box");

  // WHAT THE PAGE MUST NOT TOUCH: an ordinary keypress, and a chord that belongs to the browser. Neither is
  // cancelled and neither edits the draft — "w" without Ctrl is a character you are typing, and Cmd-W is
  // close-tab on macOS.
  draft("hello");
  assertEquals(press(nodes, "w"), false, "a bare letter is left to the browser");
  assertEquals(inp.value, "hello");
  assertEquals(press(nodes, "w", { ctrl: true, meta: true }), false, "Cmd-Ctrl-W is not ours");
  assertEquals(inp.value, "hello");
  assertEquals(
    press(nodes, "Enter", { shift: true }),
    false,
    "Shift+Enter is a newline, not a send",
  );
  assertEquals(sent.length, 1, "nothing above sent anything");
});

/**
 * THE FALLBACK, because the kill goes through document.execCommand("delete") — deprecated, and the only form
 * measured to keep a kill undoable. A browser that refuses it (false) or has removed it (throws) must still
 * get the deletion; a key that silently does nothing is a worse failure than a lost undo entry.
 */
Deno.test("web input: a kill still happens when the editor command is refused or gone", () => {
  for (const mode of [false, "throw"] as const) {
    const { nodes, sent } = runPage({ execCommand: mode });
    const inp = nodes.in;
    inp.value = "foo bar";
    inp.selectionStart = inp.selectionEnd = 7;
    assert(press(nodes, "w", { ctrl: true }), "the chord is still claimed, execCommand: " + mode);
    assertEquals(inp.value, "foo ", "the word goes via setRangeText, execCommand: " + mode);
    assertEquals(inp.selectionStart, 4);
    assertEquals(sent.length, 0);
  }
});
/**
 * THE APP PANEL: a tab opens its app BESIDE the conversation rather than in another browser tab (Xiaohu,
 * 2026-09-23), driven through the page's own click handler -- the only way to tell "opened the panel" from
 * "navigated away" is whether the click was cancelled.
 *
 * A TAB OPENS OR SWITCHES TO ITS APP -- NOTHING ELSE (unified-panels (b), Xiaohu 2026-09-27). Clicking the
 * selected tab does nothing WHILE THE FRAME IS THE APP, which is what this test pins; the one case where it
 * does something is a frame that has walked away, and that is the test below. The top row's x is the one
 * control that closes, and after it any tab opens again. The frame stays loaded through a close, so reopening
 * is instant. A modified click is the browser's.
 *
 * MUTANTS, each confirmed to fail here: the old toggle back in openApp (the second click folds); #appclose not
 * wired (the close does nothing); its mousedown or the tab's not cancelled (the press takes the caret).
 */
Deno.test("web: a tab opens its app and nothing else -- the selected tab does nothing, x closes, a modified click is the browser's", async () => {
  const { nodes, body, store, focused } = runPage({
    apps: [{ name: "tally", player: true, viewers: 0 }],
  });
  // The strip is drawn by a POLL, so a tab exists only once that fetch has settled.
  await new Promise((r) => setTimeout(r, 0));
  const tab = nodes.tabs.children[0];
  assert(tab, "the poll drew a tab");
  const click = (mods: Record<string, boolean> = {}) => {
    let prevented = false;
    tab.onclick!({ ...mods, preventDefault: () => void (prevented = true) });
    return prevented;
  };
  // OPEN. Claimed, so the browser does not navigate; the frame points at the app with its TRAILING SLASH
  // (/app/<name> is a 301, and a redirect inside a frame is a wasted round trip on every open).
  // A PRESS ON A TAB keeps the caret in the composer too: focus moves on mousedown, and the tab cancels it.
  let pressed = false;
  tab.onmousedown!({ preventDefault: () => void (pressed = true) });
  assert(pressed, "a press on a tab does not move focus");
  assert(click(), "a plain click is claimed rather than left to navigate");
  assertEquals(body.dataset.app, "on");
  assertEquals(nodes.appframe.src, "/a/x/app/tally/");
  assertEquals(store.get("loom.app.x"), "tally", "and it is remembered per workspace");

  // THE SELECTED TAB DOES NOTHING: still claimed (no navigation), still open, still remembered -- and NOT
  // loaded again, which is the half a browser makes expensive (the assignment IS the load: El.srcWrites).
  assert(click(), "claimed, so it does not navigate either");
  assertEquals(body.dataset.app, "on", "clicking the selected tab does not close it");
  assertEquals(store.get("loom.app.x"), "tally");
  assertEquals(
    nodes.appframe.srcWrites,
    ["/a/x/app/tally/"],
    "and it is not pointed at the app a second time, which would reload it",
  );

  // X CLOSES, and keeps the caret: a mouse press on it is cancelled, so focus never leaves the composer.
  let cancelled = false;
  nodes.appclose.onmousedown!({ preventDefault: () => void (cancelled = true) });
  assert(cancelled, "a press on x does not move focus");
  nodes.appclose.onclick!({ preventDefault: () => {} });
  assertEquals(body.dataset.app, "off", "x closes the panel");
  assertEquals(
    nodes.appframe.src,
    "/a/x/app/tally/",
    "the frame stays LOADED, so reopening is instant",
  );
  assertEquals(store.get("loom.app.x"), undefined, "a closed app is not reopened on the next load");

  // AFTER X, THE TAB OPENS IT.
  click();
  assertEquals(body.dataset.app, "on", "after x, clicking the tab opens it");

  // A MODIFIED CLICK BELONGS TO THE BROWSER: neither cancelled nor allowed to touch the panel.
  nodes.appclose.onclick!({ preventDefault: () => {} });
  assertEquals(click({ metaKey: true }), false, "cmd-click is not claimed");
  assertEquals(body.dataset.app, "off", "and opens nothing in the panel");
  assertEquals(focused, [], "no part of this ever asked for the caret");
});
/**
 * **THE TAB OF THE APP ALREADY ON SCREEN IS THE WAY BACK FOR A FRAME THAT WALKED AWAY** (board card
 * t20261009-191431-65a0). 6176 closed the panel's own half of this -- our pages no longer build hrefs --
 * but an APP can still navigate ITSELF: a form submit is allowed by the sandbox, and so is any location write
 * in the app's own code. The panel assigns `src` only when the app CHANGES, so a frame that had walked off
 * could not be brought back: the only exit was loomd's ↗, in another tab. openApp now asks where the frame
 * actually IS (frameIsHome) and points it at the app when it is somewhere else.
 *
 * WHAT IS MEASURED: the selected tab still does NOTHING while the frame IS the app -- ruling (b), including
 * that no load is asked for, which is `El.srcWrites` below -- and it re-points the frame at the app when the
 * frame is somewhere else. The FOLDED case is in here too, because a fold keeps its frame loaded: an app that
 * wandered while the panel was hidden must come back to the APP and not to its wander.
 *
 * THE TWO CASES THAT CANNOT BE ASKED, stated rather than assumed: a frame with NO window to ask (this rig
 * never had one, and neither has a frame that has not loaded) counts as home, and a location that CANNOT BE
 * READ is a frame from another origin, which is a departure like any other.
 *
 * MUTANTS, each confirmed to fail here: the assignment made UNCONDITIONAL (a fold then LOADS, which is the
 * one thing foldApp's own comment says a fold must not do -- the last assertion here); `frameIsHome` dropped
 * from openApp's early return (a walked-away frame can never come home); the same-app case left out of the
 * assignment (the frame stays where it wandered); and the caught throw dropped, which escapes openApp as a
 * rejected promise and takes the page's own click handler with it.
 */
Deno.test("web: the tab of the app already on screen brings a frame that walked away back to the app", async () => {
  const { nodes, body } = runPage({ apps: [{ name: "tally", player: true, viewers: 1 }] });
  // The strip is drawn by a POLL, so a tab exists only once that fetch has settled.
  await new Promise((r) => setTimeout(r, 0));
  const tab = nodes.tabs.children[0];
  assert(tab, "the poll drew a tab");
  const click = () => tab.onclick!({ preventDefault: () => {} });
  const frame = nodes.appframe;
  /** WHERE THE FRAME IS, as its own window answers: the app's URL, or anywhere else. */
  const frameAt = (pathname: string) => {
    frame.contentWindow = { location: { pathname } } as unknown;
  };
  click();
  assertEquals(
    frame.srcWrites,
    ["/a/x/app/tally/"],
    "opening the app points the frame at it, once",
  );
  assertEquals(body.dataset.app, "on");

  // A FRAME THAT IS HOME: nothing happens, and nothing is LOADED -- the assignment IS the load in a browser,
  // so "no new write" is what "no reload" means here.
  frameAt("/a/x/app/tally/");
  click();
  assertEquals(
    frame.srcWrites,
    ["/a/x/app/tally/"],
    "the selected tab does not reload the app on screen",
  );
  assertEquals(body.dataset.app, "on", "and it does not close the panel either");

  // IT WALKED AWAY: the app's own form submit or location write left the frame on a document that is not the
  // app (the board's task-id link, before 6176, landed on loomd's 404 text this way).
  frameAt("/a/x/app/tally/gone");
  click();
  assertEquals(
    frame.srcWrites,
    ["/a/x/app/tally/", "/a/x/app/tally/"],
    "the tab of the app on screen brings the frame back to the app's own URL",
  );
  assertEquals(body.dataset.app, "on");

  // AND FROM A CROSS-ORIGIN WANDER, where the location cannot even be READ: the throw is the answer, not a
  // reason to leave the frame alone. Both shapes are here -- a window whose location cannot be touched at
  // all, and the one Chrome really gives (measured 2026-10-09: `location` itself is readable and the PROPERTY
  // read throws, which is why both reads sit inside frameIsHome's guard).
  frame.contentWindow = {
    get location() {
      throw new Error("SecurityError");
    },
  } as unknown;
  click();
  assertEquals(
    frame.srcWrites.length,
    3,
    "a window with no readable location is a frame that left",
  );
  frame.contentWindow = {
    location: {
      get pathname(): string {
        throw new Error("SecurityError");
      },
    },
  } as unknown;
  click();
  assertEquals(
    frame.srcWrites,
    ["/a/x/app/tally/", "/a/x/app/tally/", "/a/x/app/tally/", "/a/x/app/tally/"],
    "and so is a location Chrome refuses to read",
  );

  // FOLDED, WITH A FRAME THAT WANDERED WHILE IT WAS HIDDEN: unfolding brings the app back, not the wander.
  frameAt("/a/x/app/tally/");
  nodes.appclose.onclick!({ preventDefault: () => {} });
  assertEquals(body.dataset.app, "off", "the fold hides the panel and KEEPS the frame");
  frameAt("/a/x/app/tally/gone");
  click();
  assertEquals(body.dataset.app, "on", "the tab unfolds it");
  assertEquals(
    frame.srcWrites,
    [
      "/a/x/app/tally/",
      "/a/x/app/tally/",
      "/a/x/app/tally/",
      "/a/x/app/tally/",
      "/a/x/app/tally/",
    ],
    "and a frame that wandered while folded is brought home too",
  );

  // AND THE OTHER HALF OF THE CONDITION, with a frame that stayed home: a fold KEEPS its frame loaded -- the
  // whole reason a fold is worth having over a close, and the reason openApp does not simply load on every
  // click of the selected tab. The early return cannot say this (a folded panel is not `appShowing()`), so
  // it is the condition on the assignment that does.
  frameAt("/a/x/app/tally/");
  nodes.appclose.onclick!({ preventDefault: () => {} });
  click();
  assertEquals(body.dataset.app, "on", "the tab unfolds it again");
  assertEquals(frame.srcWrites.length, 5, "and unfolding a frame that stayed home loads nothing");
});

/**
 * A PHONE'S CONVERSATION COMES BACK AT THE BOTTOM (reported from a phone, 2026-09-30).
 *
 * On a phone an open app covers the conversation (body[data-app="on"] #log is display:none in web.ts), and
 * a box that is not rendered has no scroll position at all -- so folding the app brought the person back at
 * the TOP of a long conversation, a long scroll away from where they were. foldApp now puts the page at the
 * bottom, and ONLY on a phone: on a desktop the log never left, so scrolling there would yank a reader who
 * was up in the history -- the bug in the other direction, which is why the two widths are asserted against
 * each other rather than the phone one alone.
 *
 * MUTANT, confirmed to fail: dropping the onPhone() guard from foldApp -- the desktop case records a scroll.
 */
Deno.test("web: folding the app brings a phone's conversation back at the bottom, and leaves a desktop's alone", async () => {
  const apps = [{ name: "paper", player: true, viewers: 1, version: 1, reveal: 0 }];
  /**
   * Open the app and fold it, and hand back every scrollTo the fold asked for. A LONG conversation, and a
   * NON-ZERO height on purpose: at zero, "the bottom" and "the top" are the same number, and a mutant that
   * scrolled to 0 would pass the phone assertion.
   */
  const fold = async (width: number): Promise<[number, number][]> => {
    const page = runPage({ apps, width });
    await new Promise((r) => setTimeout(r, 0)); // the strip is drawn by a poll
    const tab = page.nodes.tabs.children[0];
    assert(tab, "the poll drew the tab at width " + width);
    tab.onclick!({ preventDefault: () => {} });
    assertEquals(page.body.dataset.app, "on", "the app is on screen at width " + width);
    page.body.scrollHeight = 5000;
    page.scrolls.length = 0; // the load and the open both scrolled; only the fold is the question
    page.nodes.appclose.onclick!({ preventDefault: () => {} });
    assertEquals(page.body.dataset.app, "off", "the fold folded at width " + width);
    return page.scrolls;
  };
  assertEquals(
    await fold(390),
    [[0, 5000]],
    "on a phone the fold puts the reader at the bottom of the conversation it just brought back",
  );
  assertEquals(
    await fold(1280),
    [],
    "on a desktop the log never left, so a fold that yanked the reader would be the bug the other way",
  );
});

/**
 * A FOLD THAT HIDES NOTHING MOVES NOBODY (Xiaohu, 2026-10-09, relay on a phone only: "every few seconds the
 * history jumps back to the end and I have to scroll up again").
 *
 * drawTabs calls foldApp when an app that was selected has left the strip, and the 3s poll is what makes
 * that periodic. On a phone the old foldApp then scrolled to the bottom UNCONDITIONALLY -- even though the
 * panel was already folded, so the log had been on screen the whole time and the reader was up in it. A
 * desktop never showed it: the scroll sat behind onPhone().
 *
 * THREE CLAIMS, each one a mutant confirmed to fail here:
 *   1. a reader who was UP when the panel went up comes back at THEIR offset, never at the live edge
 *      (mutant: reading hiddenAtBottom as true -- [[0, 5000]] where this says [[0, 3000]]);
 *   2. a fold that hides nothing moves nobody, even with an offset remembered for it
 *      (mutant: dropping `wasShowing` -- the poll leaves a second [0, 3000] behind);
 *   3. and the reported bug itself, the reader sent to the live edge
 *      (mutant: the original unconditional `if (onPhone()) scrollTo(0, scrollHeight)`).
 */
Deno.test("web: a fold that hides nothing, and a reader who was up, are both left alone", async () => {
  const apps = [{ name: "paper", player: true, viewers: 1, version: 1, reveal: 0 }];
  const page = runPage({ apps, width: 390, here: "x" });
  await new Promise((r) => setTimeout(r, 0)); // the strip is drawn by a poll
  // THE READER IS UP IN THE HISTORY: 3000px into a 5000px conversation, before the panel ever opens.
  page.scrollY(3000);
  page.body.scrollHeight = 5000;
  page.win("scroll");
  const tab = page.nodes.tabs.children[0];
  assert(tab, "the poll drew the tab");
  tab.onclick!({ preventDefault: () => {} });
  page.scrolls.length = 0; // the load and the open are not the question
  page.nodes.appclose.onclick!({ preventDefault: () => {} });
  assertEquals(page.body.dataset.app, "off", "the panel is folded");
  assertEquals(page.scrolls, [[0, 3000]], "a fold puts a reader who was up back where they were");
  // THE POLL THAT FINDS THE APP GONE: the answer no longer lists it, which is what a phone sees whenever an
  // app's server restarts or its registration goes.
  apps.length = 0;
  await page.poll();
  assertEquals(page.body.dataset.app, "off", "still folded: the log never left the screen");
  assertEquals(page.scrolls, [[0, 3000]], "and a fold that hides nothing moves nobody");
});

/**
 * **A PAGE WRITTEN OVER ANOTHER KEEPS THE READER'S PLACE; A PAGE THE BROWSER LOADED DOES NOT** (2026-10-10,
 * the 2026-10-09 phone report one load later). The place is kept OUTSIDE the document (sessionStorage,
 * keyed by the page's own name, web_panel_js.ts) because a page written over another IS a new document: no
 * scroll position, and a fresh document believes it is at the live edge.
 *
 * BUT A NEW DOCUMENT IS NOT ALWAYS THE SAME READER. The note reads the same whether the BROWSER loaded the
 * page again (a refresh -- the reader is arriving, and the newest message is what they came back for) or the
 * RELAY SHELL wrote it over the page already on screen (the reader never left, and taking them to the end is
 * the yank this note exists to prevent). Only the shell can say which, and it says it as the ordinal of that
 * write in its own life (relay/peer/main.ts -> document.body.dataset.relayWrites), which a refresh resets to
 * 1. The rig's body carries that mark here because that is where the shell puts it: after document.write,
 * before the deferred module script runs.
 *
 * SIX THINGS ARE PINNED, and each was a real failure in real headless Chrome first:
 *   - THE OFFSET IS READ BACK. A note of "up:3000" is a reader at 3000; until this change every offset read
 *     back as 0, because the note is WRITTEN "up:" + y and its reader sliced TWO characters, leaving the
 *     colon on the front of the number: parseInt(":3000") is NaN, and `|| 0` made that 0. So the "up" worked
 *     (atBottom went false) and the offset never did -- which is the whole report: a page whose note began
 *     with "up" landed at the TOP of its conversation, on every reload, whatever the offset had been.
 *     Mutant: `said.slice(2)` back.
 *   - A WRITTEN-OVER PAGE KEEPS THE READER (mutant: readerWrittenOver() returning true unconditionally --
 *     the refresh case below then stops going to the live edge).
 *   - A REFRESHED PAGE GOES TO THE LIVE EDGE whatever the note says (mutant: honoring the note at load,
 *     which is what shipped). A refresh of a RELAYED page is the same case: the shell reloaded with it, so
 *     the page it writes is write ONE of that shell's life.
 *   - A SCROLL EVENT IN A DOCUMENT THAT HAS DRAWN NOTHING IS NOT THE READER'S. A written document fires one
 *     of its own before the first frame -- measured: body.scrollHeight 154px against an 844px viewport, #log
 *     with no children, y=0 -- and reading it as the reader overwrote the note with where the layout was.
 *     Mutant: dropping the guard in readerRemember (the note becomes "edge" here, and the next document has
 *     nothing to put its reader back to).
 *   - AND THE BROWSER'S OWN SCROLL EVENT CAN LAND AFTER THAT FIRST FRAME, which is the far side of the
 *     same race: read as the reader it pins atBottom to true off a layout `document.open()` has not laid
 *     out yet, and every later frame then scrolls a reader who is up to the live edge -- with the note for
 *     that reader written "edge" on the way past, because a document whose DOM HAS drawn is one
 *     readerRemember does not refuse either.
 *     Mutant: dropping the guard at the top of the scroll listener -- the note becomes "edge" and the
 *     message after it is a [0, 5000].
 */
Deno.test("web: a page written over another keeps the reader's place, and a refresh goes to the live edge", async () => {
  const apps = [{ name: "paper", player: true, viewers: 1, version: 1, reveal: 0 }];
  const store = new Map<string, string>(); // ONE browser: the note outlives the document
  const frame = {
    type: "state",
    items: [{ kind: "you", blocks: [{ kind: "text", text: "hello" }] }],
    busy: false,
  };
  // THE READER IS UP IN THE HISTORY: 3000px into a 5000px conversation.
  const first = runPage({ apps, width: 390, store, here: "x" });
  first.body.scrollHeight = 5000;
  first.deliver(frame);
  first.scrollY(3000);
  first.win("scroll");
  assertEquals(
    store.get("loom.reader.x"),
    "up:3000",
    "the place is written down without the document",
  );

  // AND THE SHELL WRITES THE PAGE OVER THE ONE ON SCREEN: its second write in a shell that is still alive.
  const second = runPage({ apps, width: 390, store, here: "x" });
  second.body.dataset.relayWrites = "2";
  await new Promise((r) => setTimeout(r, 0));
  // THE BROWSER'S OWN SCROLL EVENT ARRIVES FIRST, in a document that has drawn nothing yet: it is the layout
  // moving, not the reader, and it must not be what the note is written from.
  second.body.scrollHeight = 172;
  second.win("scroll");
  assertEquals(
    store.get("loom.reader.x"),
    "up:3000",
    "an empty document's scroll is not the reader",
  );
  second.body.scrollHeight = 5000;
  second.scrolls.length = 0;
  second.deliver(frame);
  assertEquals(
    second.scrolls,
    [[0, 3000]],
    "a reader who never left is put back where they were, and not at the live edge",
  );

  // AND THE BROWSER'S OWN SCROLL EVENT CAN LAND ON THE OTHER SIDE OF THAT FIRST FRAME. `document.open()`
  // reports the position it reset against the layout the browser has NOT computed yet -- measured in Chrome:
  // body.scrollHeight 154px in an 844px window, y=0 -- and that is as true of the event that arrives after
  // this first frame as of the one readerRemember refuses to write a note from. Read as the reader it says
  // "at the bottom" of a page that has no bottom to be at, and nothing takes it back: readerSettle is the
  // only other thing that sets atBottom, it runs at the FIRST frame, and only once.
  second.scrolls.length = 0;
  second.body.scrollHeight = 172; // the document open() left behind, with nothing laid out in it yet
  second.scrollY(0);
  second.win("scroll");
  second.body.scrollHeight = 5000;
  second.deliver(frame);
  assertEquals(
    second.scrolls,
    [],
    "a document that has drawn nothing has no reader to read, on this side of the frame either",
  );
  assertEquals(
    store.get("loom.reader.x"),
    "up:3000",
    "and the note is not written over from it: the place is the reader's, and it outlives the document",
  );

  // AND A REFRESH OF THE SAME TAB IS A READER ARRIVING: the same note, in the same tab's sessionStorage, in
  // a window no shell wrote over.
  const third = runPage({ apps, width: 390, store, here: "x" });
  await new Promise((r) => setTimeout(r, 0));
  third.body.scrollHeight = 5000;
  third.deliver(frame);
  assertEquals(
    third.scrolls,
    [[0, 5000]],
    "a refreshed page lands on the newest message, whatever offset the note remembers",
  );

  // AND THE SAME REFRESH THROUGH THE RELAY: the phone reloads the shell, which fetches the page and writes
  // it -- write ONE of that shell's life. Above 1 is the shell still being the same one, and this is the
  // boundary the reported case sits on.
  const fourth = runPage({ apps, width: 390, store, here: "x" });
  fourth.body.dataset.relayWrites = "1";
  await new Promise((r) => setTimeout(r, 0));
  fourth.body.scrollHeight = 5000;
  fourth.deliver(frame);
  assertEquals(
    fourth.scrolls,
    [[0, 5000]],
    "a refresh of a relayed page is a new document too: the shell's FIRST write is not a rewrite",
  );
});
/**
 * **THE SAME PAGE INSIDE THE SHELL'S FRAME: THE READER'S PLACE BELONGS TO THE SHELL'S WINDOW.** The relay
 * does not serve this page as the tab's document: the shell carries it as a same-origin FRAME (relay/peer/
 * main.ts, relay/peer/sw.ts), and in that structure the window the reader scrolls is the PARENT's. Nothing in
 * the frame ever scrolls, so its own scroll event never comes, its innerHeight is the height of the frame
 * rather than the window the reader is looking through, and a scrollTo taken here moves nobody. Read off the
 * frame, "is the reader at the bottom" is a reading of a document with nothing to scroll: it comes out TRUE
 * wherever the reader is standing, and atBottom then never leaves the true it started as.
 *
 * WHAT THIS PINS is the reading and the window it is taken from -- the frame's own scrollTo moves nobody, so a
 * fake DOM is where the two halves can be told apart at all: where the NOTE comes from, and which window a
 * new message is sent to. A real browser agrees with the reading (both windows measured in Chrome, and the
 * frame cannot move its reader -- the probe and its numbers are in the same commit's report).
 *
 * THREE THINGS, each red on the source before this change:
 *   - A SCROLL IN THE SHELL IS THE READER'S SCROLL. Mutant: the listener on this window only, which is what
 *     shipped -- the parent's scroll is never heard and the note is never written at all, so the place is
 *     lost and a shell rewrite puts the reader at the live edge instead of where they were.
 *   - THE PLACE IS AN OFFSET IN THE WINDOW THAT SCROLLS. Mutant: readerY reading scrollY -- "up:0" for a
 *     reader 3000px into the shell's history, which is the same place as no note at all.
 *   - A MESSAGE GOES TO THE SHELL'S WINDOW, both ways round: nothing at all for a reader who is up (mutant:
 *     atBottom read off the frame's own innerHeight, which is what shipped -- the page scrolls ITSELF,
 *     [0, 5000], and moves a window nobody is looking at), and the live edge once they are back at its
 *     bottom.
 */
Deno.test("web: a page served as the shell's frame reads the reader's place off the shell's window", () => {
  const frame = {
    type: "state",
    items: [{ kind: "you", blocks: [{ kind: "text", text: "hello" }] }],
    busy: false,
  };
  const store = new Map<string, string>();
  // THE SHELL: 5000px of history in a window 800px tall, with this page carried as a frame AS TALL AS ITS
  // CONTENT -- the geometry the card describes, and the one where the frame's own reading says "at the
  // bottom" wherever the reader is.
  const page = runPage({
    store,
    here: "x",
    innerHeight: 5000,
    frame: { innerHeight: 800, scrollHeight: 5000 },
  });
  const shell = page.parent;
  assert(shell, "a page served as a frame has a shell window");
  page.body.scrollHeight = 5000;
  page.deliver(frame);
  // THE READER SCROLLS UP IN THE SHELL, which is the only window there is to scroll: the event is the
  // parent's, and the place the page remembers has to come from it.
  shell.scrollY(3000);
  shell.fire("scroll");
  assertEquals(
    store.get("loom.reader.x"),
    "up:3000",
    "the place is the shell window's, and the frame's own window is not what says it",
  );
  // AND A MESSAGE ARRIVES WHILE THEY ARE UP THERE: neither window is moved.
  shell.scrolls.length = 0;
  page.scrolls.length = 0;
  page.deliver(frame);
  assertEquals(shell.scrolls, [], "a reader who is up in the shell is not sent to the live edge");
  assertEquals(
    page.scrolls,
    [],
    "and the frame's own window is not asked to move anybody: it cannot",
  );
  // THE READER COMES BACK TO THE SHELL'S BOTTOM BY HAND, and follows again with no other switch: 4200 is the
  // end of 5000 in an 800px window.
  shell.scrollY(4200);
  shell.fire("scroll");
  assertEquals(store.get("loom.reader.x"), "edge", "back at the live edge, the note says so");
  shell.scrolls.length = 0;
  page.scrolls.length = 0;
  page.deliver(frame);
  assertEquals(shell.scrolls, [[0, 5000]], "and the shell's window is the one that goes there");
  assertEquals(page.scrolls, [], "still not the frame's own");
});
/**
 * OPEN IN A NEW TAB is ONE link at the top row's right end, before x, and no tab carries an arrow any more
 * (unified-panels, Xiaohu 2026-09-27: "remove the per-app open-in-tab button"). It has to live in loomd's own
 * page: the app frame is sandboxed without allow-popups, so from inside an app a target=_blank click opens
 * nothing (measured 2026-09-24). A REAL LINK -- target=_blank, rel=noopener, a real href -- so cmd-click and
 * middle-click work and following it needs no script; the href is appUrl of the app ON SCREEN (the same
 * function the frame uses, trailing slash and encoded id), and there is none while nothing is.
 *
 * MUTANTS, each confirmed to fail here: markTabs not writing the href (open, switch); the removeAttribute
 * branch dropped (a closed panel keeps an href); the href built without appUrl (no trailing slash, no
 * encoding); the per-tab arrow restored; the link's mousedown not cancelled.
 */
Deno.test("web top row: open-in-a-new-tab is one real link to the app on screen, hide beside it, and no tab carries an arrow", async () => {
  // THE BAR IS GONE: inside the panel, only the grip comes before the frame.
  const panel = PAGE.slice(PAGE.indexOf('<div id="app"'), PAGE.indexOf('<iframe id="appframe"'));
  assertEquals(
    panel.replace(/<!--[\s\S]*?-->/g, "").replace(/\s+/g, ""),
    '<divid="app"aria-label="apppanel"><divid="appgrip"></div>',
    "no bar between the panel's top and its frame",
  );
  // THE MARKUP. The top row carries the list control and ONE app control; the apps and the two actions are in
  // that control's menu, which sits at the END of the body so document order paints it over the app panel
  // (no z-index anywhere on this page — tests/web_test.ts asserts the zero).
  const top = PAGE.slice(PAGE.indexOf('<div id="top">'), PAGE.indexOf('<div id="log">'))
    .replace(/<!--[\s\S]*?-->/g, "");
  const atTop = (id: string) => top.indexOf('id="' + id + '"');
  assert(
    atTop("menu") >= 0 && atTop("menu") < atTop("appmenubtn"),
    "the list control is at the left end",
  );
  assert(atTop("tabs") < 0 && atTop("appmenu") < 0, "the apps and their menu are NOT in the row");
  assertStringIncludes(
    top,
    '<button id="appmenubtn" class="topbtn" type="button" aria-haspopup="true" aria-expanded="false"',
    "a real button that says it owns a menu, and whether it is open",
  );
  // THE MENU, in this order: the apps, a rule, then the two things you can do to the one on screen.
  const menu = PAGE.slice(PAGE.indexOf('<div id="appmenu"'), PAGE.indexOf('<script type="module">'))
    .replace(/<!--[\s\S]*?-->/g, "");
  const at = (id: string) => menu.indexOf('id="' + id + '"');
  assert(at("tabs") >= 0, "the apps are in the menu");
  assert(
    at("tabs") < at("appmenusep") && at("appmenusep") < at("appclose") &&
      at("appclose") < at("appopen"),
    "apps, then a rule, then Hide, then Open in Tab",
  );
  // AND THE MENU IS AFTER THE APP PANEL, which is the whole reason it needs no z-index.
  assert(
    PAGE.indexOf('<div id="app"') < PAGE.indexOf('<div id="appmenu"'),
    "the menu comes after #app, so it paints over it by document order",
  );
  assertStringIncludes(
    menu,
    '<a id="appopen" class="appitem" role="menuitem" target="_blank" rel="noopener" title="Open the app in a new browser tab"',
    "a real link to a new browser tab, with no window.opener onto this page",
  );
  assertStringIncludes(menu, 'aria-label="Open the app in a new browser tab">Open in Tab</a>');
  assertStringIncludes(
    menu,
    '<button id="appclose" class="appitem" type="button" role="menuitem" title="Hide the panel (the app keeps running)" aria-label="Hide the panel (the app keeps running)">Hide</button>',
    "a real button, labelled for the mouse and a screen reader -- and labelled HIDE, because foldApp keeps the app running and connected",
  );
  // MUTANT: the old "Close the app" / multiplication-sign button back in web.ts. It never closed anything.
  assert(!menu.includes("Close the app"), "the button does not claim to close the app");

  const apps = [
    { id: "example-ttt@player", name: "example-ttt", agent: "player", player: true, viewers: 0 },
    { name: "viewer", player: true, viewers: 1 },
  ];
  const { nodes, body, poll, focused } = runPage({ apps });
  await new Promise((r) => setTimeout(r, 0));
  const tabs = () => nodes.tabs.children;
  const href = () => nodes.appopen.getAttribute("href");
  const arrows = () => tabs().map((t) => t.children.filter((c) => c.className === "open").length);
  assertEquals(href(), null, "nothing on screen: nowhere to go");
  let cancelled = false;
  nodes.appopen.onmousedown!({ preventDefault: () => void (cancelled = true) });
  assert(cancelled, "a press on it does not move focus off the composer");
  // ITS CLICK SHUTS THE MENU AND NOTHING ELSE. It exists so that coming back to this tab does not find the
  // menu hanging open; what it must NOT do is cancel the navigation, so it never calls preventDefault -- the
  // default (a new browser tab) is the whole point of the control.
  let navCancelled = false;
  nodes.appopen.onclick!({ preventDefault: () => void (navCancelled = true) });
  assert(!navCancelled, "its click is the browser's: nothing cancels the new tab");

  tabs()[0].onclick!({ preventDefault: () => {} });
  assertEquals(
    href(),
    "/a/x/app/example-ttt%40player/",
    "the app on screen, encoded, with its slash",
  );
  assertEquals(arrows(), [0, 0], "no tab carries an arrow");
  tabs()[1].onclick!({ preventDefault: () => {} });
  await new Promise((r) => setTimeout(r, 0));
  assertEquals(href(), "/a/x/app/viewer/", "it follows a switch");
  await poll();
  assertEquals(href(), "/a/x/app/viewer/", "and survives the redraw");
  assertEquals(arrows(), [0, 0]);
  nodes.appclose.onclick!({ preventDefault: () => {} });
  assertEquals(href(), null, "closed: no href pointing at an app that is not on screen");
  tabs()[1].onclick!({ preventDefault: () => {} });
  assertEquals(href(), "/a/x/app/viewer/");
  apps.splice(1, 1);
  await poll();
  assertEquals(body.dataset.app, "off", "the app went away, and the panel with it");
  assertEquals(href(), null, "and so did the link");
  assertEquals(focused, [], "no part of this ever asked for the caret");
});
/**
 * THE REVEAL: an app loom was ASKED for opens itself, and nothing else does.
 *
 * Xiaohu, 2026-09-24: "when user ask loom to open a loom app, can we open it by default, instead of asking
 * the user to click the view button?" The panel restored only an app this browser had opened before
 * (localStorage, and only once the poll proved it exists), so a new app always waited for a click.
 *
 * loomd CANNOT tell "the human asked" from "the agent decided": a board app re-registers on every move and
 * a sub-agent starts apps for its own reasons, so mounting on any registration or any version bump would
 * yank the panel around. The APP knows — the file viewer sets the flag on every show({path}), because that
 * call IS the human asking — so the signal rides on the push as a COUNT (loomd/registered.ts) and this page
 * acts on the count moving while it was watching.
 */
Deno.test("web reveal: a push that says the human asked mounts an app nobody clicked, switches from the one that was open, and survives a fold", async () => {
  const apps = [
    { name: "viewer", player: true, viewers: 0, version: 1, reveal: 0 },
    { name: "tally", player: true, viewers: 0, version: 1, reveal: 0 },
  ];
  const { nodes, body, store, poll, focused } = runPage({ apps });
  // The strip is drawn by a poll, so the tabs exist only once that fetch has settled.
  await new Promise((r) => setTimeout(r, 0));
  assertEquals(nodes.tabs.children.length, 2, "the poll drew both tabs");
  assertEquals(
    body.dataset.app,
    undefined,
    "and NOTHING is mounted: two registered apps, no click and no reveal",
  );

  // A HUMAN ASKS FOR A FILE. The viewer re-registers with the flag set, so its reveal count moves — and its
  // version with it, because a show replaces the app bytes.
  // MUTANT: read apps[k].version instead of apps[k].reveal in drawTabs. Fails at the next test.
  apps[0].reveal = 1;
  apps[0].version = 2;
  await poll();
  assertEquals(
    body.dataset.app,
    "on",
    "the panel opened itself, with nobody having clicked the tab",
  );
  assertEquals(nodes.appframe.src, "/a/x/app/viewer/");
  assertEquals(
    nodes.tabs.children[0].getAttribute("aria-current"),
    "true",
    "and its tab is the selected one",
  );
  assertEquals(
    nodes.appopen.getAttribute("href"),
    "/a/x/app/viewer/",
    "and open-in-a-new-tab points at it",
  );
  assertEquals(
    store.get("loom.app.x"),
    "viewer",
    "a revealed app is remembered like a clicked one",
  );
  // THE CARET STAYS IN THE COMPOSER. A panel that mounts itself mid-sentence must not take the keyboard —
  // the same rule the open-in-a-tab anchor cancels mousedown for.
  // MUTANT: appFrame.focus() in revealApp. Fails here.
  assertEquals(focused, [], "revealing an app asks for focus on nothing at all");

  // A SECOND REVEAL OF THE APP ALREADY SHOWING IS NOT A TOGGLE. A tab click closes what it opened, which is
  // the whole navigation on a phone; a reveal means "put this in front of me" and may never close it.
  apps[0].reveal = 2;
  apps[0].version = 3;
  await poll();
  assertEquals(body.dataset.app, "on", "asking twice leaves it open");
  assertEquals(
    nodes.appframe.src,
    "/a/x/app/viewer/?v=3",
    "and the frame is reloaded onto the bytes the new push carried",
  );

  // IT SWITCHES. Asking for a file while a board is open is a real thing, so the reveal takes the panel off
  // the app that had it — and tells loomd why, which is what makes the other app stop saying "1 viewer".
  apps[1].reveal = 1;
  await poll();
  assertEquals(nodes.appframe.src, "/a/x/app/tally/");

  // A POLL THAT SAYS NOTHING NEW DOES NOTHING: the count is a high-water mark, not a flag to re-fire.
  await poll();
  assertEquals(nodes.appframe.src, "/a/x/app/tally/", "no reveal, no reload, no switch");

  // AND THE FOLD GAP, which is the case that was invisible: folding keeps the frame loaded, so a workers.viewer.show()
  // after a fold changed bytes nobody could see and said nothing about it. Closed by the top row's x, the
  // only control that closes.
  nodes.appclose.onclick!({ preventDefault: () => {} });
  assertEquals(body.dataset.app, "off");
  apps[1].reveal = 2;
  apps[1].version = 2;
  await poll();
  assertEquals(body.dataset.app, "on", "a show after a fold is visible again");
  assertEquals(nodes.appframe.src, "/a/x/app/tally/?v=2", "showing what the push actually carried");
  assertEquals(
    store.get("loom.app.x"),
    "tally",
    "and remembered, because the human is looking at it",
  );
  assertEquals(focused, [], "no part of this ever asked for the caret");
});
/**
 * THE TAB YOU ARE LOOKING AT LOOKS SELECTED (Xiaohu, 2026-09-25): "It is not intuitive to tell which is the
 * one the user is viewing, so I often have to click each to find out. Instead of showing the number of
 * viewers, can we just use a different background colour". His strip read "paper 0 viewers" beside
 * "viewer 1 viewer", styled identically.
 *
 * Selected = the class that carries the background (.tab.here in web.ts) AND aria-current, on at most one
 * tab: the app in the panel, and only while the panel is on screen. It moves on every path that changes
 * what is on screen WITHOUT waiting for a poll, and a poll's rebuild keeps it.
 *
 * MUTANTS, each confirmed to fail here: markTabs() dropped from openApp (the open assertion); dropped from
 * foldApp (the fold assertion); dropped from the end of drawTabs (the redraw assertion); "&& appShowing()"
 * dropped from markTabs (the fold assertion); the live-player label put back as the count (the label
 * assertion).
 */
Deno.test("web tabs: the tab on screen is the selected one — open, switch, fold, unfold, reveal, and through a redraw", async () => {
  const apps = [
    { name: "paper", player: true, viewers: 0, version: 1, reveal: 0 },
    { name: "viewer", player: true, viewers: 1, version: 1, reveal: 0 },
  ];
  const { nodes, body, poll } = runPage({ apps });
  await new Promise((r) => setTimeout(r, 0));
  const tabs = () => nodes.tabs.children;
  // Which tabs say they are selected — and the class and the attribute must never disagree about it.
  const selected = () => {
    for (const t of tabs()) {
      assertEquals(
        / here$/.test(t.className),
        t.getAttribute("aria-current") === "true",
        "the background and aria-current say the same thing: " + t.className,
      );
    }
    return tabs().filter((t) => t.getAttribute("aria-current") === "true").map((t) =>
      t.children[1].textContent
    );
  };
  const click = (i: number) => tabs()[i].onclick!({ preventDefault: () => {} });
  const close = () => nodes.appclose.onclick!({ preventDefault: () => {} });
  assertEquals(tabs().length, 2);
  assertEquals(selected(), [], "nothing open: nothing selected");

  // THE LABEL: a live player's tab no longer carries the count; it is in the tooltip instead.
  assertEquals(textOf(tabs()[0]), "paper", "no '0 viewers' in the label");
  assertEquals(textOf(tabs()[1]), "viewer", "no '1 viewer' in the label");
  assertEquals(tabs()[0].title, "paper \u00b7 0 viewers \u00b7 click to show");
  assertEquals(tabs()[1].title, "viewer \u00b7 1 viewer \u00b7 click to show");
  assertEquals(tabs()[0].children[0].className, "dot idle", "the dot stays");

  // OPEN: synchronous, no poll.
  click(0);
  assertEquals(selected(), ["paper"], "the opened app's tab is selected at once");

  // SWITCH: the switch awaits the leaving note (one loopback fetch), then swaps the frame -- and the tab.
  click(1);
  await new Promise((r) => setTimeout(r, 0));
  assertEquals(nodes.appframe.src, "/a/x/app/viewer/");
  assertEquals(selected(), ["viewer"], "the selection moved with the panel");

  assertEquals(
    tabs()[1].title,
    "viewer \u00b7 1 viewer \u00b7 on screen",
    "the tooltip says it is on screen",
  );
  // CLICKING THE SELECTED TAB DOES NOTHING (unified-panels (b)).
  click(1);
  assertEquals(body.dataset.app, "on", "the selected tab does not fold");
  assertEquals(selected(), ["viewer"]);
  // CLOSE, by the top row's x: the frame stays loaded, the selection goes.
  close();
  assertEquals(body.dataset.app, "off");
  assertEquals(
    nodes.appframe.src,
    "/a/x/app/viewer/",
    "the frame stays LOADED, so reopening is instant",
  );
  assertEquals(selected(), [], "a closed panel shows nothing, so no tab is selected");
  click(1);
  assertEquals(selected(), ["viewer"], "after x, the tab opens it again");

  // THE REDRAW: every poll replaces every tab element, and the new ones carry the selection.
  const before = tabs()[1];
  await poll();
  assert(tabs()[1] !== before, "the poll really did rebuild the strip");
  assertEquals(selected(), ["viewer"], "the selection survives the rebuild");
  // ...and a close survives one too.
  close();
  await poll();
  assertEquals(selected(), [], "a redraw of a folded panel selects nothing");

  // REVEAL: an app asking to be shown mounts, and its tab is selected in the same redraw.
  apps[0].reveal = 1;
  await poll();
  assertEquals(nodes.appframe.src, "/a/x/app/paper/");
  assertEquals(selected(), ["paper"], "a reveal selects what it revealed");

  // THE APP GOES AWAY: the panel folds and the strip it leaves has nothing selected.
  apps.splice(0, 1);
  await poll();
  assertEquals(body.dataset.app, "off");
  assertEquals(selected(), [], "the selected app vanished; nothing else is selected in its place");
});
/**
 * A TITLE IS WHAT THE TAB SAYS, and renaming does not disturb what is open. The strip shows the title, else
 * the name; the href and the frame are built from the id. A re-registration that only changed the title
 * keeps the version (loomd/registered.ts), so the frame is not reloaded. (The panel had a bar repeating the
 * label, relabelled here too; it went on 2026-09-26, and the selected tab is the one place the label is.)
 *
 * MUTANT, confirmed to fail here: tabEl showing app.name (the label assertion).
 */
Deno.test("web tabs: the tab shows the title, and a rename relabels in place without reloading the frame", async () => {
  const apps = [
    { name: "paper", player: true, viewers: 0, version: 4, title: "Draft 1" },
    { name: "viewer", player: true, viewers: 0, version: 1 },
  ];
  const { nodes, body, poll } = runPage({ apps });
  await new Promise((r) => setTimeout(r, 0));
  const tabs = () => nodes.tabs.children;
  assertEquals(tabs()[0].children[1].textContent, "Draft 1", "the title, not the name");
  assertEquals(tabs()[1].children[1].textContent, "viewer", "no title: the name");
  // THE TOOLTIP NAMES THE APP, because the label is the title (the file viewer's is just the file).
  // MUTANT: tabTip without the app's name -- fails here.
  assertEquals(tabs()[0].title, "paper \u2014 Draft 1 \u00b7 0 viewers \u00b7 click to show");
  assertEquals(
    tabs()[1].title,
    "viewer \u00b7 0 viewers \u00b7 click to show",
    "no title: just the name",
  );
  assertEquals(
    tabs()[0].getAttribute("href"),
    "/a/x/app/paper",
    "the URL is the id, whatever the label says",
  );
  tabs()[0].onclick!({ preventDefault: () => {} });
  assertEquals(nodes.appframe.src, "/a/x/app/paper/");

  apps[0].title = "Final";
  await poll();
  assertEquals(tabs()[0].children[1].textContent, "Final", "renamed in place");
  assertEquals(
    nodes.appframe.src,
    "/a/x/app/paper/",
    "the frame was NOT reloaded: same version, same src",
  );
  assertEquals(body.dataset.app, "on", "and the panel is still open");
  assertEquals(tabs()[0].getAttribute("aria-current"), "true", "still the selected tab");
});
/**
 * THE TWO WORDS THAT STAY. Viewers with no player is a window open onto nothing -- the state the strip
 * exists to show -- and it must read differently from an app nobody is behind at all. Dropping the count
 * from a LIVE tab must not drop these. MUTANT: the whole status span removed. Fails here.
 */
Deno.test("web tabs: 'no player' and 'player gone' still render, and a viewed gone tab is still selected", async () => {
  const { nodes } = runPage({
    apps: [
      { name: "lost", player: false, viewers: 2 },
      { name: "idle", player: false, viewers: 0 },
    ],
  });
  await new Promise((r) => setTimeout(r, 0));
  const [lost, idle] = nodes.tabs.children;
  assertEquals(textOf(lost), "lostplayer gone", "viewers and no player: the warning words stay");
  assertEquals(lost.className, "tab gone");
  assertEquals(
    lost.title,
    "lost \u00b7 2 viewers \u00b7 click to show",
    "the count is still one hover away",
  );
  assertEquals(textOf(idle), "idleno player", "nobody behind it and nobody looking: says so");
  assertEquals(idle.children[0].className, "dot closed");
  lost.onclick!({ preventDefault: () => {} });
  assertEquals(
    lost.className,
    "tab gone here",
    "gone AND selected: the warning is kept, the selection added",
  );
  assertEquals(lost.getAttribute("aria-current"), "true");
  assertEquals(idle.getAttribute("aria-current"), null);
});
/**
 * A RESTART IS A START (2026-09-29). loomd drops an app's registration with its server and counts the next
 * life from zero, so a page that kept the first life's high-water mark (1 or more) swallowed the restart's 1 —
 * measured in Chrome: a restarted app never opened itself on a page that had watched it before. The mark is
 * now forgotten when the app leaves the strip, and reset when the count goes DOWN between polls (a restart
 * faster than the poll, which never shows the app gone). The first-strip baseline still holds.
 *
 * MUTANTS, each confirmed to fail here: drop the forget-when-gone loop in drawTabs (the vanish case); drop
 * the count-went-down reset (the fast-restart case); drop the drewStrip guard (the fresh page).
 */
Deno.test("web reveal: an app that leaves and comes back reveals again, and so does one whose count went down", async () => {
  const apps: {
    id: string;
    name: string;
    player: boolean;
    viewers: number;
    version: number;
    reveal: number;
  }[] = [
    { id: "tally", name: "tally", player: true, viewers: 0, version: 1, reveal: 0 },
  ];
  const { nodes, body, poll, focused } = runPage({ apps });
  await new Promise((r) => setTimeout(r, 0));
  // THE FIRST LIFE: started (1), then the human hides it. The restart below also arrives at 1 — the SAME
  // count, so only forgetting the mark while the app was gone can make it an event.
  apps[0].reveal = 1;
  await poll();
  assertEquals(body.dataset.app, "on", "the start reveals");
  nodes.appclose.onclick!({ preventDefault: () => {} });
  assertEquals(body.dataset.app, "off");

  // STOPPED: the app leaves the strip (and the panel folds, as it always has).
  apps.splice(0, 1);
  await poll();
  assertEquals(nodes.tabs.children.length, 0);
  // RESTARTED: a new life, counting from zero — its first registration is reveal 1, equal to the old mark.
  apps.push({ id: "tally", name: "tally", player: true, viewers: 0, version: 1, reveal: 1 });
  await poll();
  assertEquals(body.dataset.app, "on", "a restart is a start: its first reveal counts");
  assertEquals(nodes.appframe.src, "/a/x/app/tally/");

  // A RESTART INSIDE ONE POLL: the page never sees the app gone, only its count drop (3 -> 1).
  apps[0].reveal = 3;
  apps[0].version = 3;
  await poll();
  nodes.appclose.onclick!({ preventDefault: () => {} });
  assertEquals(body.dataset.app, "off");
  apps[0].reveal = 1;
  apps[0].version = 1;
  await poll();
  assertEquals(
    body.dataset.app,
    "on",
    "a count that went down is a new life, and its reveal counts",
  );
  // And a poll that says nothing new still does nothing: the reset did not turn the mark into a flag.
  nodes.appclose.onclick!({ preventDefault: () => {} });
  await poll();
  assertEquals(body.dataset.app, "off", "the same count again is not a reveal");
  assertEquals(focused, [], "none of it took the caret");

  // THE BASELINE STILL HOLDS: a page loaded after the restart does not open the app for its old count.
  const fresh = runPage({
    apps: [{ id: "tally", name: "tally", player: true, viewers: 0, version: 1, reveal: 1 }],
  });
  await new Promise((r) => setTimeout(r, 0));
  assertEquals(fresh.nodes.tabs.children.length, 1);
  assertEquals(fresh.body.dataset.app, undefined, "a fresh page's first strip reveals nothing");
});
/**
 * THE OTHER HALF OF THE RULE, and the one that protects everybody who did not ask: new bytes are not a
 * request. app_mcp.ts (both example apps) sets the flag on its FIRST registration only, and a publish or a
 * rebuild pushes new bytes without it — so a panel that mounted on a version bump would open an app nobody
 * asked to see, over whatever the human was reading.
 */
Deno.test("web reveal: a version bump on an app nobody opened mounts nothing, and a reveal that predates the page is not an event", async () => {
  const apps = [{
    id: "example-ttt@player",
    name: "example-ttt",
    agent: "player",
    player: true,
    viewers: 1,
    version: 1,
    reveal: 0,
  }];
  const { nodes, body, poll, focused } = runPage({ apps });
  await new Promise((r) => setTimeout(r, 0));
  // THREE MOVES, three registrations, and the panel must not so much as flicker.
  for (const v of [2, 3, 4]) {
    apps[0].version = v;
    await poll();
  }
  assertEquals(body.dataset.app, undefined, "no click and no reveal: no panel");
  assertEquals(nodes.appframe.src, "", "and nothing was ever pointed at the app");
  assertEquals(
    nodes.tabs.children[0].children.filter((c) => c.className === "open").length,
    0,
    "no open-in-a-new-tab arrow: nothing is on screen",
  );
  assertEquals(focused, []);

  // A REVEAL THAT HAPPENED BEFORE THIS PAGE LOADED IS NOT AN EVENT EITHER. The count is not cleared by
  // loomd — clearing it would mean one browser consuming a reveal the other needed — so the first strip a
  // page draws takes a BASELINE. Otherwise every reload would reopen a file somebody asked for an hour ago.
  // MUTANT: drop the drewStrip guard in drawTabs. Fails here.
  const later = runPage({
    apps: [{ name: "viewer", player: true, viewers: 0, version: 9, reveal: 3 }],
  });
  await new Promise((r) => setTimeout(r, 0));
  assertEquals(later.nodes.tabs.children.length, 1, "the app is in the strip");
  assertEquals(
    later.body.dataset.app,
    undefined,
    "a page loaded after the asking does not open the panel: only the app this browser had open is restored",
  );
});
/**
 * The status line carries the CONTEXT reading, in the CLI's shape, and its WORD is the root's own status.
 *
 * Asked for by Xiaohu, 2026-09 (and narrowed by him on 2026-10-10, when both rows lost the percentage and
 * kept the pair): the terminal row showed `ctx 222k/500k 44%` and the page showed nothing, so the one
 * number that says how close a conversation is to compaction was invisible in the browser.
 *
 * The word was the page's own until 2026-10-05 -- "thinking…" whenever the frame said `busy` -- and this
 * row and the agent card could then name one root two ways in one instant. It is now the frame's `status`,
 * which IS `root.status` (routes.ts), the word the card, the panel row and the CLI all draw.
 */
Deno.test("web status: the context reading is composed like the CLI row, and zeroes are dropped", () => {
  const { deliver, nodes } = runPage();
  const status = nodes.status;
  const ctxEl = nodes.ctx;

  // THE WORD IS THE ROOT'S OWN STATUS, straight from the frame: one vocabulary, the CLI row's. `busy` is
  // a LOSSY PROJECTION of it (running or thinking, loom/session.ts) and composing a word from a projection
  // is where the second one came from.
  deliver({
    type: "state",
    items: [],
    busy: true,
    status: "thinking",
    context: 221963,
    contextLimit: 500000,
  });
  // NO PERCENT since 2026-10-10 (Xiaohu: the pair carries it) - the CLI dropped its own in the same
  // change, so the pair still has to agree, which is what this test is for.
  assertEquals([status.textContent, ctxEl.textContent], ["thinking", "ctx 222k/500k"]);

  // THE PAIR THIS EXISTS FOR: a turn in flight that is RUNNING A COMMAND. `busy` is true and the root's own
  // word is `running` -- the model is not the only thing outstanding (loom/worker/worker.ts) -- so the row
  // must NOT say thinking, which is the narrower word and was the overclaim. MUTANT: compose the word from
  // `busy` again (web_page_js.ts) and this line reads "thinking… · ctx ..." and fails.
  deliver({
    type: "state",
    items: [],
    busy: true,
    status: "running",
    context: 221963,
    contextLimit: 500000,
  });
  assertEquals([status.textContent, ctxEl.textContent], ["running", "ctx 222k/500k"]);
  assert(!status.textContent.includes("thinking"), status.textContent);

  // A WORD THE ROW WOULD NOT HAVE SHOWN AT ALL: the root is in its own wait(), which is NOT busy
  // (`waiting` is deliberately outside session.busy) -- and it is still what the root is doing, so it is
  // still the row's word. The row CLASSIFIES nothing: it draws the word it was sent.
  deliver({
    type: "state",
    items: [],
    busy: false,
    status: "waiting",
    context: 48153,
    contextLimit: 500000,
  });
  assertEquals([status.textContent, ctxEl.textContent], ["waiting", "ctx 48.2k/500k"]);

  // AT REST the word goes and the number stays: `idle` is the one word this row drops, because idling is
  // not news -- the panel's dot and the agent card are where a resting agent is read. Same zero-dropping.
  deliver({
    type: "state",
    items: [],
    busy: false,
    status: "idle",
    context: 48153,
    contextLimit: 500000,
  });
  // THE WORD GOES AND THE NUMBER STAYS, in its own element: the count and the reading are the session's,
  // the word is what the root is doing right now.
  assertEquals([status.textContent, ctxEl.textContent], ["", "ctx 48.2k/500k"]);

  // Under 1000 is exact, because a magnitude of "0.4k" says less than "412".
  deliver({
    type: "state",
    items: [],
    busy: false,
    status: "idle",
    context: 412,
    contextLimit: 500000,
  });
  assertEquals([status.textContent, ctxEl.textContent], ["", "ctx 412/500k"]);

  // NOTHING to say: empty, which is what lets `#status:empty` collapse the line and give a phone its width
  // back. A row that always renders something would undo that -- and an idle root (the status IS in this
  // frame) is still NO word: idling is not news.
  deliver({
    type: "state",
    items: [],
    busy: false,
    status: "idle",
    context: 0,
    contextLimit: 500000,
  });
  assertEquals([status.textContent, ctxEl.textContent], ["", ""]);

  // No limit IN THE FRAME (`contextLimit: 0`): the fraction is meaningless, so only the count is shown. No
  // door produces that any more — `--max-context 0`, the never-compact mode, went in audit item 9 — so this
  // pins the renderer against a frame it must still render sanely, not a mode you can ask for.
  deliver({ type: "state", items: [], busy: false, context: 1234, contextLimit: 0 });
  assertEquals([status.textContent, ctxEl.textContent], ["", "ctx 1.2k"]);
});

/**
 * THE AGENT COUNT beside the ctx reading, and its card: every agent of the run, one row each (name, status,
 * cache hit), live first and ended ones marked; a dash for a provider with no cache fields; one compaction
 * line. Drawn from the frame's `agents` aggregate, which loomd computes (`loomd/agent_stats.ts`).
 */
Deno.test("web status: the agent count is drawn beside ctx, and its card lists the agents it is sent", () => {
  const { deliver, nodes } = runPage();
  const agents = {
    live: 2,
    agents: [
      { name: "root", status: "running", ended: false, cache: 0.8, root: true },
      { name: "kid", status: "running", ended: false, cache: null },
      { name: "old-kid", status: "stopped", ended: true, cache: 0.304 },
    ],
    compaction: { count: 3, cache: 0.714 },
  };
  // A COMMAND-RUNNING turn, so the root's word is `running` while `busy` is true -- the pair the row used
  // to get wrong by saying "thinking…".
  deliver({
    type: "state",
    items: [],
    busy: true,
    status: "running",
    context: 48153,
    contextLimit: 500000,
    agents,
  });
  assertEquals(
    [nodes.status.textContent, nodes.ctx.textContent],
    ["running", "ctx 48.2k/500k"],
    "the root's own status word, and the ctx text untouched",
  );
  assertEquals(nodes.agents.hidden, false, "the count is shown");
  assertEquals(nodes.agentcount.textContent, "2 agents");
  const cells = nodes.agentcard.children.map((c) => c.textContent);
  assertEquals(cells, [
    "agent",
    "status",
    "cache hit",
    "root",
    "running",
    "80%",
    "kid",
    "running",
    "—",
    "old-kid",
    "stopped",
    "30%",
    "compaction: 71% cache hit over 3 compactions",
  ]);
  // THE PAIR, FROM ONE FRAME: the row's first part IS the word the card draws for that root. Nothing else
  // makes them agree -- until 2026-10-05 they were two vocabularies, and at an instant like this one the row
  // read "thinking…" while the card read "running" about one turn. MUTANT: drop `status` from pushFrame
  // (routes.ts) and the row says nothing here; compose it from `busy` again and it says "thinking…".
  assertEquals(cells[4], "running", "the card's root word");
  assertEquals(
    nodes.status.textContent,
    cells[4],
    "the row says the card's word: " + nodes.status.textContent,
  );
  // The ended row is marked ended -- name AND status cell -- and that class is what dims them. The
  // STATUS cell matters as much as the name: the grey is the whole of what says this one has stopped now
  // that the status word carries the ending itself ("stopped", not "ended (stopped)").
  assert(nodes.agentcard.children[9].className.includes("ended"), "the ended row is marked ended");
  assert(
    nodes.agentcard.children[10].className.includes("ended"),
    "the status word of an ended row is grey",
  );
  assert(!nodes.agentcard.children[3].className.includes("ended"), "a live row is not");
  assert(
    !nodes.agentcard.children[4].className.includes("ended"),
    "and neither is a live row's status",
  );

  // One agent, no compactions yet: singular, and the card SAYS there were none.
  deliver({
    type: "state",
    items: [],
    busy: false,
    context: 412,
    contextLimit: 500000,
    agents: {
      live: 1,
      agents: [{ name: "root", status: "idle", ended: false, cache: 0 }],
      compaction: { count: 0, cache: null },
    },
  });
  assertEquals(nodes.agentcount.textContent, "1 agent");
  const last = nodes.agentcard.children[nodes.agentcard.children.length - 1];
  assertEquals(last.textContent, "compaction: none yet");
  assertEquals(nodes.agentcard.children[5].textContent, "0%", "a real zero is 0%, not a dash");

  // Before the first turn (nothing else on the line, one agent) the count stays hidden, so the row collapses.
  deliver({
    type: "state",
    items: [],
    busy: false,
    context: 0,
    contextLimit: 500000,
    agents: {
      live: 1,
      agents: [{ name: "root", status: "idle", ended: false, cache: null }],
      compaction: { count: 0, cache: null },
    },
  });
  assertEquals(nodes.agents.hidden, true);
  // A frame WITHOUT the field (no session) draws no count.
  deliver({ type: "state", items: [], busy: true, context: 10, contextLimit: 0 });
  assertEquals(nodes.agents.hidden, true);
});

Deno.test("web status: the card draws the rows it is sent and one row for the ended ones it is not", () => {
  // THE PAGE HALF of the 2026-10-05 cut. The cap is loomd's (agent_stats.ts, ENDED_AGENTS_SHOWN) and the
  // payload carries the number it left out; the card's whole job is to draw that as one row, so a capped
  // list does not read as a run that only ever had a few agents.
  //
  // MUTANTS, each fails below: drop the endedEarlier block (no summary row at all); draw it
  // unconditionally (the two frames after it grow a row saying "and 0 ended earlier" and then
  // "and undefined ended earlier"); count the summary into agentcount (the footer is live agents).
  const { deliver, nodes } = runPage();
  const gone = (name: string) => ({ name, status: "stopped", ended: true, cache: null });
  const agents = {
    live: 2,
    agents: [
      { name: "root", status: "thinking", ended: false, cache: 0.8 },
      { name: "kid", status: "running", ended: false, cache: null },
      gone("gone-4"),
      gone("gone-5"),
      gone("gone-6"),
    ],
    endedEarlier: 9,
    compaction: { count: 0, cache: null },
  };
  deliver({ type: "state", items: [], busy: true, context: 1200, contextLimit: 200000, agents });
  assertEquals(
    nodes.agentcard.children.map((c) => c.textContent),
    [
      "agent",
      "status",
      "cache hit",
      "root",
      "thinking",
      "80%",
      "kid",
      "running",
      "—",
      "gone-4",
      "stopped",
      "—",
      "gone-5",
      "stopped",
      "—",
      "gone-6",
      "stopped",
      "—",
      "and 9 ended earlier",
      "compaction: none yet",
    ],
    "the rows the payload carries, then the one row that accounts for the rest",
  );
  assertEquals(nodes.agentcount.textContent, "2 agents", "the count stays LIVE agents");
  const summary = nodes.agentcard.children[nodes.agentcard.children.length - 2];
  assert(
    summary.className.includes("earlier"),
    "the summary row is its own class: " + summary.className,
  );
  assert(
    !nodes.agentcard.children.some((c) =>
      c.textContent.startsWith("gone-") && c.textContent < "gone-4"
    ),
    "a row the payload does not carry is not invented",
  );

  // NOTHING TO ACCOUNT FOR: no row, so a run whose ended agents all fit is drawn exactly as before.
  const short = agents.agents.slice(0, 4);
  deliver({
    type: "state",
    items: [],
    busy: false,
    context: 1200,
    contextLimit: 200000,
    agents: { live: 2, agents: short, endedEarlier: 0, compaction: { count: 0, cache: null } },
  });
  assert(!textOf(nodes.agentcard).includes("ended earlier"), textOf(nodes.agentcard));

  // AND A FRAME WITH NO FIELD AT ALL (a payload from before this, a closed workspace) draws no row for a
  // number that is not there: "undefined" must never reach the card.
  deliver({
    type: "state",
    items: [],
    busy: true,
    context: 1200,
    contextLimit: 200000,
    agents: { live: 2, agents: short, compaction: { count: 0, cache: null } },
  });
  assert(!textOf(nodes.agentcard).includes("ended earlier"), textOf(nodes.agentcard));
  assert(!textOf(nodes.agentcard).includes("undefined"), textOf(nodes.agentcard));
});

Deno.test("web status: the agent card is keyboard-reachable — focusable, described, Escape closes it", () => {
  // The markup: the count is in the tab order and names its card, so focus opens it (the CSS rule is
  // :focus-within, the same rule as :hover).
  assertStringIncludes(PAGE, '<div id="agents" tabindex="0" aria-describedby="agentcard"');
  assertStringIncludes(PAGE, 'id="agentcard" role="tooltip"');
  assertStringIncludes(
    PAGE,
    "#agents:hover #agentcard, #agents:focus-within #agentcard { display:grid }",
  );
  const { nodes } = runPage();
  nodes.agents.onkeydown!({ key: "a", preventDefault: () => {} });
  assertEquals(nodes.agents.blurCalls, 0, "another key leaves the card open");
  nodes.agents.onkeydown!({ key: "Escape", preventDefault: () => {} });
  assertEquals(
    nodes.agents.blurCalls,
    1,
    "Escape takes focus off the count, which closes the card",
  );
});

Deno.test("web markdown: an image is drawn as it was before the shared parser, a '!' and its link", () => {
  // Image-design step 4 will draw pictures here; until then this is main's behaviour, node for node: the
  // link inside the image (an http(s) one an anchor, any other its source text) after a literal "!".
  const P = (s: string) => "div(div(div(" + s + ")))";
  const cases: [string, string][] = [
    ["see ![a pic](https://e.com/p.png) here", P('"see !"a("a pic")" here"')],
    ["![](https://e.com/p.png)", P('"![](https://e.com/p.png)"')],
    ["![rel](shot.png)", P('"!""[rel](shot.png)"')],
    ["![x](javascript:alert)", P('"!""[x](javascript:alert)"')],
    ["**b ![i](https://e.com/i.png) b**", P('strong("b !"a("i")" b")')],
  ];
  for (const [md, want] of cases) assertEquals(mdShape(renderMd(md)), want, md);
  assertEquals(byTag(renderMd("![x](https://e.com/x.png)"), "img").length, 0, "no <img> yet");
});

/**
 * PICTURES, both lanes (images-attach-in-markdown-out step 4). A reply's `![alt](path)` draws its SNAPSHOT,
 * full size, from this page's own route; one without a snapshot stays the literal text it always was. A
 * TOOL-RESULT image in the machine lane draws as a folded thumbnail that expands on click.
 */
Deno.test("web images: a reply draws its snapshot from the route, an unsnapshotted one stays text", () => {
  const { log, deliver } = runPage({ here: "ws" });
  const text = "Here: ![the panel](shots/a.png) and ![too big](big.png)";
  deliver({
    type: "state",
    items: [{
      kind: "agent",
      blocks: [{ kind: "text", text }],
      shown: { "shots/a.png": "ab12.png" },
    }],
    busy: false,
  });
  const imgs = byTag(log.children[0], "img");
  assertEquals(imgs.length, 1, "only the snapshotted reference is a picture");
  assertEquals(
    imgs[0].src,
    "/a/ws/shown/ab12.png",
    "drawn from the snapshot route, never from the href",
  );
  assertEquals(imgs[0].getAttribute("alt"), "the panel");
  assertEquals(imgs[0].className, "shown", "full size: not the folded thumbnail");
  const said = textOf(log.children[0]);
  assertStringIncludes(said, "![too big](big.png)", "a refused reference stays literal markdown");
  assertEquals(said.includes("shots/a.png"), false, "and a drawn one is not also printed");
  // THE CONTROL: the same reply with no snapshot map draws no picture at all.
  assertEquals(byTag(renderMd(text), "img").length, 0);
});

Deno.test("web images: a tool-result image draws FOLDED in the machine lane and expands on click", () => {
  const { log, deliver } = runPage();
  deliver({
    type: "state",
    items: [{
      kind: "machine",
      count: 1,
      blocks: [{ kind: "text", text: "repl_run" }, {
        kind: "image",
        dataUrl: "data:image/png;base64,AAAA",
      }],
    }],
    busy: false,
  });
  const [img] = byTag(log.children[0], "img");
  assert(img, "the image is drawn");
  assertEquals(img.className, "thumb", "folded to a thumbnail");
  const click = (img as unknown as { onclick: () => void }).onclick;
  assert(
    typeof click === "function",
    "and it has a click handler, as a property -- not an inline attribute",
  );
  click();
  assertEquals(img.className, "thumb open", "a click expands it");
  click();
  assertEquals(img.className, "thumb", "and a second folds it again");
  // The CSS that makes the class names mean something.
  assertStringIncludes(PAGE, ".machine img.thumb {");
  assertStringIncludes(PAGE, ".machine img.thumb.open {");
});

/**
 * AN IMAGE-ONLY TURN STILL HAS ITS MARKER. "» " is a ".you .inner > :first-child::before" rule and an <img> draws
 * no ::before, so a pasted picture sent with no words had no marker at all. The page puts an empty .para in
 * front of an opening image for the rule to land on; the agent lane has no marker, so it gets none.
 */
Deno.test("web images: an item that opens with an image keeps its turn marker", () => {
  const img = { kind: "image", dataUrl: "data:image/png;base64,AAAA" };
  const first = (kind: string) => {
    const { log, deliver } = runPage();
    deliver({ type: "state", items: [{ kind, count: 1, blocks: [img] }], busy: false });
    return log.children[0].children[0];
  };
  for (const kind of ["you", "machine"]) {
    const inner = first(kind);
    assertEquals(
      inner.children[0].className,
      "para",
      kind + ": the marker has an element to hang on",
    );
    assertEquals(byTag(inner.children[0], "img").length, 0, kind + ": and it is not the image");
    assertEquals(byTag(inner, "img").length, 1, kind + ": the image is still drawn, once");
  }
  assertEquals(
    first("agent").children[0].className ?? "",
    "",
    "the agent lane opens with the image itself",
  );
});

/** Every promise the page's paste chain makes (fetch, json, the chip) settled. */
async function settled(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
}

/** A paste event carrying files, as a browser fires it. `prevented` says whether the page took it. */
function pasteFiles(nodes: Record<string, El>, names: string[]): { prevented: boolean } {
  const e = {
    prevented: false,
    clipboardData: { files: names.map((name) => ({ name })) },
    preventDefault() {
      e.prevented = true;
    },
  };
  (nodes.in as unknown as { onpaste: (e: unknown) => void }).onpaste(e);
  return e;
}

/**
 * PASTE (tracking:images-attach-in-markdown-out, step 3): a pasted image becomes a CHIP with a thumbnail,
 * rides the send frame as an upload id, and a draft holding one survives a reload — the draft stores the
 * id, and the thumbnail is fetched back by it, so no bytes live in localStorage.
 *
 * MUTANTS, each measured failing here: drop `frame.uploads = ...` from send() — the frame carries no
 * upload; `void savedChips.filter(` for the restore — the reloaded page has no chip.
 */
Deno.test("web: a pasted image is a chip with a thumbnail, rides the send, and survives a reload", async () => {
  const store = new Map<string, string>();
  const p = runPage({ store, here: "w" });
  const e = pasteFiles(p.nodes, ["shot.png"]);
  assert(e.prevented, "a paste with a file in it is the page's, not the textarea's");
  await settled();
  assertEquals(p.uploads, ["shot.png"], "uploaded AT THE PASTE");
  assertEquals(p.nodes.chips.children.length, 1);
  assertEquals(p.nodes.chips.hidden, false);
  const img = byTag(p.nodes.chips, "img")[0];
  assertEquals(
    img.src,
    "/a/w/upload/up1.png",
    "the thumbnail is the upload, fetched back by its id",
  );
  assertStringIncludes(
    p.nodes.chips.children[0].textContent +
      JSON.stringify(p.nodes.chips.children[0].children.map((c) => c.textContent)),
    "shot.png",
  );
  // A text-only paste is left to the textarea.
  assertEquals(pasteFiles(p.nodes, []).prevented, false);
  p.nodes.in.value = "look at this";
  (p.nodes.in as unknown as { oninput: () => void }).oninput();

  // RELOAD: a new page over the same storage.
  const q = runPage({ store, here: "w" });
  assertEquals(q.nodes.in.value, "look at this", "the words came back");
  assertEquals(q.nodes.chips.children.length, 1, "and so did the chip");
  assertEquals(byTag(q.nodes.chips, "img")[0].src, "/a/w/upload/up1.png");
  assert(
    !JSON.stringify([...store.values()]).includes("base64"),
    "the draft holds a reference, not bytes",
  );
  // The budget is the SERVER's (`--max-inline-imgs` in the state frame), not a number the page assumes.
  // MUTANT: drop the page's `maxImages = msg.maxImages` — the second image attaches.
  q.deliver({ type: "state", items: [], queued: [], maxImages: 1 });
  pasteFiles(q.nodes, ["second.png"]);
  await settled();
  assertEquals(q.nodes.chips.children.length, 1, "a restored chip counts against the budget");
  assertStringIncludes(q.nodes.composermsg.textContent, "--max-inline-imgs 1");

  press(q.nodes, "Enter");
  assertEquals(JSON.parse(q.sent.at(-1)!), {
    type: "send",
    text: "look at this",
    uploads: ["up1.png"],
  });
  assertEquals(q.nodes.chips.children.length, 0, "sent: the chip leaves the composer");
  assertEquals(store.get("loom.chips.w"), undefined, "and the draft");
});

/**
 * The refusals are WORDS IN THE COMPOSER: a file the server refused (a text file), the paste past
 * `--max-inline-imgs`, and a send the server refused — which comes back into the composer whole.
 *
 * MUTANTS, each measured failing here: `if (!r.ok) return;` (the refusal not said) — no words for the text
 * file; `> maxImages` for `>=` — a fifth chip; the `refused` branch removed from onFrame — the message is
 * not restored; a chip's remove button doing nothing — the count stays.
 */
Deno.test("web: a refused paste, the paste past the image cap and a refused send are all said in the composer", async () => {
  const p = runPage({
    here: "w",
    upload: (name) =>
      name.endsWith(".txt")
        ? {
          ok: false,
          error:
            `${name} was not attached: a paste must be an image (PNG, JPEG, GIF, WebP) or a PDF`,
        }
        : undefined as unknown as Record<string, unknown>,
  });
  p.deliver({ type: "state", items: [], queued: [], maxImages: 4 });
  pasteFiles(p.nodes, ["notes.txt"]);
  await settled();
  assertEquals(p.nodes.chips.children.length, 0, "no chip for a refused file");
  assertEquals(p.nodes.composermsg.hidden, false);
  assertStringIncludes(p.nodes.composermsg.textContent, "notes.txt was not attached");

  pasteFiles(p.nodes, ["a.png", "b.png", "c.png", "d.png", "e.png"]);
  await settled();
  assertEquals(p.nodes.chips.children.length, 4, "four attach");
  assertEquals(
    p.uploads,
    ["notes.txt", "a.png", "b.png", "c.png", "d.png"],
    "the fifth is never uploaded",
  );
  assertStringIncludes(p.nodes.composermsg.textContent, "e.png was not attached");
  assertStringIncludes(p.nodes.composermsg.textContent, "--max-inline-imgs 4");

  // A chip is removable before send.
  const x = p.nodes.chips.children[0].children.at(-1) as unknown as { onclick: () => void };
  x.onclick();
  assertEquals(p.nodes.chips.children.length, 3);

  p.nodes.in.value = "three of them";
  press(p.nodes, "Enter");
  assertEquals(p.nodes.chips.children.length, 0);
  // The server refuses (say the run ended under the uploads): nothing was sent, so it comes BACK.
  const ids = JSON.parse(p.sent.at(-1)!).uploads;
  p.deliver({
    type: "refused",
    error: "a pasted file is gone — paste it again",
    text: "three of them",
    uploads: ids,
  });
  assertEquals(p.nodes.in.value, "three of them");
  assertEquals(p.nodes.chips.children.length, 3, "the chips are back");
  assertStringIncludes(p.nodes.composermsg.textContent, "is gone");
});

Deno.test("web: a refused send WITHOUT attachments brings back its words and no earlier message's chips", async () => {
  // A send that cannot reach the agent now comes back as `refused` whatever stopped it (routes.ts), not
  // only for pasted files. The page restored chips from `lastSent`, which only a send WITH chips set - so
  // a refused text-only send brought back the pictures of an earlier message that had already gone.
  const p = runPage({ here: "w", upload: () => undefined as unknown as Record<string, unknown> });
  p.deliver({ type: "state", items: [], queued: [], maxImages: 4 });
  pasteFiles(p.nodes, ["a.png"]);
  await settled();
  p.nodes.in.value = "with a picture";
  press(p.nodes, "Enter");
  p.nodes.in.value = "words only";
  press(p.nodes, "Enter");
  p.deliver({ type: "refused", error: "no such workspace: w", text: "words only", uploads: [] });
  assertEquals(p.nodes.in.value, "words only");
  assertEquals(
    p.nodes.chips.children.length,
    0,
    "the earlier message's picture is not re-attached",
  );
  assertStringIncludes(p.nodes.composermsg.textContent, "no such workspace");
});

/**
 * A pasted PDF is NAMED in the sent message — a browser has no thumbnail to draw for one, and a message that
 * silently hid a file would say less than the terminal does. MUTANT: drop the document arm of `blocksOf`
 * in web_items.ts. Fails here.
 */
Deno.test("web: a message carrying a pasted PDF names it", () => {
  const items = projectRich([{
    role: "user",
    content: [{ type: "text", text: "read this" }, {
      type: "document",
      format: "pdf",
      data: "JVBERg==",
    }],
  }]);
  assertEquals(items.map((i) => i.kind), ["you"]);
  assertEquals(items[0].blocks, [{ kind: "text", text: "read this" }, {
    kind: "text",
    text: "(pdf)",
  }]);
});

Deno.test("web: a result's metadata is its own small row, not text inside the value", () => {
  // projectRich carries it as a FIELD on the machine item (loom/providers/tool_meta.ts)...
  const value = '{"answer":{"ok":true}}';
  const [item] = projectRich([
    {
      role: "tool",
      from: "tool",
      content: [{ type: "text", text: value }],
      meta: { elapsed_ms: 273, procs_free: 7 },
    },
  ]);
  assertEquals(item.meta, "273ms · procs_free 7");
  assertEquals(item.blocks, [{ kind: "text", text: value }], "the value alone in the blocks");

  // ...and the page draws it as a `.meta` element of its own, after the value.
  const { log, deliver } = runPage();
  deliver({ type: "state", items: [item], busy: false });
  const inner = log.children[0].children[0];
  const meta = inner.children.filter((c) => c.className === "meta");
  assertEquals(meta.length, 1, "one metadata row");
  assertEquals(textOf(meta[0]), "273ms · procs_free 7");
  assertEquals(
    textOf(inner.children[0]),
    value,
    "the value's own node holds the value and nothing else",
  );
  assert(inner.children.indexOf(meta[0]) > 0, "after the value");
});

/**
 * THE LIST CONTROL ON A DESKTOP (unified-panels (a), Xiaohu 2026-09-27: the rail goes). #menu at the top row's
 * left end shows and hides the workspace list -- body data-side, which the CSS turns into a pushed column or
 * none -- says what a press will do (title and aria-label) and whether the list is shown (aria-expanded), and
 * keeps the choice as loom.side, the key the rail used. Only "hidden" is stored, and the rail's stored "rail"
 * still means hidden, so nobody's collapsed list springs open at the upgrade. A desktop never opens the drawer.
 *
 * MUTANTS, each confirmed to fail here: the click not writing loom.side (the reload half); aria-expanded not
 * following (the announcement); "rail" not read as hidden (the upgrade line); the mousedown not cancelled.
 */
Deno.test("web: the list control shows and hides the session list on a desktop, announced, remembered as loom.side", () => {
  assertStringIncludes(
    PAGE,
    '<button id="menu" class="topbtn" type="button" aria-controls="panel" aria-expanded="true"',
    "a real button naming what it controls",
  );
  const store = new Map<string, string>();
  const p = runPage({ store });
  const m = p.nodes.menu;
  assertEquals(p.body.dataset.side, "open", "shown by default");
  assertEquals(m.getAttribute("aria-expanded"), "true");
  assertEquals(m.title, "Hide the session list", "says what a press will do");
  assertEquals(m.getAttribute("aria-label"), m.title);
  let cancelled = false;
  m.onmousedown!({ preventDefault: () => void (cancelled = true) });
  assert(cancelled, "a mouse press does not move focus off the composer");

  m.onclick!({ preventDefault: () => {} });
  assertEquals(p.body.dataset.side, "hidden", "one click hides it");
  assertEquals(m.getAttribute("aria-expanded"), "false", "and says so");
  assertEquals(m.title, "Show the session list");
  assertEquals(m.getAttribute("aria-label"), m.title);
  assertEquals(store.get("loom.side"), "hidden", "and remembers it");
  assertEquals(p.body.dataset.drawer, "closed", "a desktop never opens the phone drawer");
  assertEquals(p.focused, [], "and asked for nobody's focus");

  const again = runPage({ store });
  assertEquals(again.body.dataset.side, "hidden", "a reload comes up hidden");
  assertEquals(again.nodes.menu.getAttribute("aria-expanded"), "false");
  again.nodes.menu.onclick!({ preventDefault: () => {} });
  assertEquals(again.body.dataset.side, "open", "and the same button shows it");
  assertEquals(store.has("loom.side"), false, "shown is the default, so nothing is stored");
  assertEquals(runPage({ store }).body.dataset.side, "open", "and a reload stays shown");

  // THE UPGRADE: a browser that collapsed the old rail stored "rail", and that is still hidden.
  const railed = runPage({ store: new Map([["loom.side", "rail"]]) });
  assertEquals(
    railed.body.dataset.side,
    "hidden",
    "the rail's stored state carries over as hidden",
  );
});

/**
 * THE LIST CONTROL ON A PHONE (<= 720px): a DRAWER over whatever is showing, which STARTS CLOSED whatever a
 * desktop remembered, and which nothing remembers. The list control opens it and closes it; so do the scrim, a
 * workspace chosen from it and Esc. Esc with the drawer shut does nothing, so the composer and the agent card
 * keep theirs. A click in the list that is NOT a link (a row's menu) leaves it open.
 *
 * MUTANTS, each confirmed to fail here: onPhone() always false (the click hides the desktop list instead);
 * the scrim not wired; the list's link check dropped (every click closes, the menu included) or the handler
 * dropped (choosing does not close); Esc not checking the drawer; the drawer opened from a stored state.
 */
Deno.test("web: on a phone the list is a drawer that starts closed; the scrim, a session, the control and Esc close it", () => {
  const store = new Map([["loom.side", "hidden"]]);
  const p = runPage({ store, width: 390 });
  const m = p.nodes.menu;
  const drawer = () => p.body.dataset.drawer;
  // WHAT THE STORE HELD BEFORE THE DRAWER WAS TOUCHED. It is not empty: the page notes its own load
  // count and the reader's place in the same Map (web_panel_js.ts, 2026-10-09). What this test is about
  // is that the drawer adds NOTHING to it, so the comparison is against this, not against empty.
  const stored = [...store.entries()];
  assertEquals(drawer(), "closed", "a phone starts with the drawer closed");
  assertEquals(m.getAttribute("aria-expanded"), "false");
  assertEquals(m.title, "Show the session list");

  m.onclick!({ preventDefault: () => {} });
  assertEquals(drawer(), "open", "the control opens the drawer");
  assertEquals(m.getAttribute("aria-expanded"), "true");
  assertEquals(m.title, "Hide the session list");
  assertEquals(p.body.dataset.side, "hidden", "and leaves the desktop's choice alone");
  assertEquals(
    [...store.entries()],
    stored,
    "nothing about the drawer is stored",
  );
  m.onclick!({ preventDefault: () => {} });
  assertEquals(drawer(), "closed", "the control again closes it");

  // THE SCRIM, which does not take the caret either.
  m.onclick!({ preventDefault: () => {} });
  let cancelled = false;
  p.nodes.scrim.onmousedown!({ preventDefault: () => void (cancelled = true) });
  assert(cancelled, "a tap on the scrim does not move focus");
  p.nodes.scrim.onclick!({ preventDefault: () => {} });
  assertEquals(drawer(), "closed", "a tap on the scrim closes it");

  // CHOOSING A SESSION closes it; a click on something in the list that is not a link does not.
  m.onclick!({ preventDefault: () => {} });
  p.nodes.panel.onclick!({ target: new El("button") } as unknown as ClickEv);
  assertEquals(drawer(), "open", "a row's menu button is not a choice");
  const row = Object.assign(new El("a"), { href: "/a/other" });
  p.nodes.panel.onclick!({ target: row } as unknown as ClickEv);
  assertEquals(drawer(), "closed", "choosing a session closes it");

  // ESC closes an open drawer, and does nothing with the drawer shut or for any other key.
  m.onclick!({ preventDefault: () => {} });
  p.fire("keydown", { key: "a" });
  assertEquals(drawer(), "open", "another key is not Esc");
  p.fire("keydown", { key: "Escape" });
  assertEquals(drawer(), "closed", "Esc closes it");
  p.fire("keydown", { key: "Escape" });
  assertEquals(drawer(), "closed", "and with it shut, Esc changes nothing");
  assertEquals(p.focused, [], "no control here ever asked for the caret");

  const reload = runPage({ store, width: 390 });
  assertEquals(reload.body.dataset.drawer, "closed", "and a reload starts closed again");
});

/**
 * A HIDDEN LIST DOES NOT HIDE A WORKSPACE THAT NEEDS YOU: the panel poll lights #menubadge, the badge on the
 * list control, with the dot colours the rows wear -- amber for a stalled row, red for failed or stopped (red
 * wins) -- and NAMES them on the control itself (title and aria-label), because the badge is 8px. A healthy
 * or merely waiting set leaves it hidden and the label plain.
 *
 * MUTANTS, each confirmed to fail here: drawPanel not calling drawPanelMark (no badge); drawPanelMark not
 * calling drawMenu (the label never names them); red not winning.
 */
Deno.test("web: a session needing attention lights the badge on the list control and names itself there", async () => {
  const settle = () => new Promise((r) => setTimeout(r, 0));
  const stalled = runPage({
    workspaces: [
      {
        id: "a",
        title: "alpha",
        where: "work/alpha",
        status: "idle",
        stalled: true,
        running: true,
      },
      { id: "b", title: "beta", where: "work/beta", status: "waiting", running: true },
    ],
  });
  await settle();
  const b = stalled.nodes.menubadge;
  assertEquals(b.hidden, false, "a stalled row lights the badge");
  assertEquals(b.className, "dot stalled", "in the stalled row's own colour");
  assertStringIncludes(b.title, "alpha (last turn failed)");
  assert(!b.title.includes("beta"), "waiting is a wait the agent asked for, not attention");
  const m = stalled.nodes.menu;
  assertEquals(m.title, "Hide the session list \u2014 needs attention: alpha (last turn failed)");
  assertEquals(m.getAttribute("aria-label"), m.title, "and a screen reader hears the same");
  m.onclick!({ preventDefault: () => {} });
  assertStringIncludes(
    m.title,
    "Show the session list \u2014 needs attention: alpha",
    "through a toggle too",
  );

  const red = runPage({
    workspaces: [
      { id: "a", title: "alpha", where: "work/alpha", status: "idle", stalled: true },
      { id: "c", title: "gamma", where: "work/gamma", status: "failed" },
    ],
  });
  await settle();
  assertEquals(red.nodes.menubadge.className, "dot failed", "red wins over amber");
  assertStringIncludes(red.nodes.menubadge.title, "gamma (failed)");
  assertStringIncludes(red.nodes.menubadge.title, "alpha (last turn failed)");

  const calm = runPage({
    workspaces: [{ id: "a", label: "alpha", status: "idle" }, {
      id: "b",
      label: "beta",
      status: "closed",
    }],
  });
  await settle();
  assertEquals(calm.nodes.menubadge.hidden, true, "nothing to say, no badge");
  assertEquals(calm.nodes.menu.title, "Hide the session list", "and nothing added to the label");
});

/**
 * WHERE YOU ARE, on a phone's top row, in place of the old "workspace \u00b7 <name>" banner: the current
 * SESSION's status dot -- the class its own row wears -- and its title, with where it works and the status in
 * words in the tooltip. Drawn from the same rows as the list, so the two cannot disagree. The TITLE and not
 * the directory, because with two sessions in one directory "which workspace am I in" is no longer a question.
 *
 * MUTANT, confirmed to fail here: drawPanel not calling drawPanelWhere.
 */
Deno.test("web: the top row names the current SESSION with its own status dot", async () => {
  const p = runPage({
    here: "b",
    workspaces: [
      { id: "a", title: "alpha", where: "work/alpha", status: "idle" },
      { id: "b", title: "loom", where: "work/loom", status: "idle", stalled: true },
    ],
  });
  await new Promise((r) => setTimeout(r, 0));
  assertEquals(p.nodes.wherename.textContent, "loom", "the session this page is, BY TITLE");
  assertEquals(p.nodes.wheredot.className, "dot stalled", "with the dot its row wears");
  assertEquals(
    p.nodes.wherename.title,
    "loom \u00b7 work/loom \u00b7 last turn failed",
    "and the tooltip says where it works and what the dot means",
  );
  // AND THE SAME WORDS SIT ON THE LINE ITSELF (#where), because the phone stylesheet HIDES the name: a
  // tooltip that went off screen with the text it explains would be no tooltip at all (Xiaohu, 2026-10-02).
  // Compared against the name's own title rather than retyped, so the two cannot drift apart -- the literal
  // above is what pins the words.
  assertEquals(
    p.nodes.where.title,
    p.nodes.wherename.title,
    "the tooltip is on the line a phone draws, not only on the hidden name",
  );
});

/**
 * THE APP MENU: one control in the row, and every exit a menu has.
 *
 * The row used to carry a tab PER APP plus two icon buttons, so n apps cost n boxes in a row that had already
 * run out of width on a phone — a 34-character filename in a tab pushed the controls towards the edge
 * (reported 2026-09-30). One button whatever the number, and it NAMES the app on screen, so the row still
 * answers "what am I looking at" without being opened.
 *
 * MUTANTS, each confirmed to fail here: the button not toggling (aria-expanded stuck); the label left at
 * "Apps" while an app is on screen; data-apps never set (the control shows with an empty menu); a pick not
 * closing the menu; Hide not closing it; Escape or the outside pointerdown dropped; the containment test
 * dropped, so a pointer down INSIDE the menu closes it before the row's own handler runs.
 */
Deno.test("web app menu: one button names the app, and the menu closes on every exit", async () => {
  const apps = [
    { id: "example-ttt@player", name: "example-ttt", agent: "player", player: true, viewers: 0 },
    { name: "viewer", title: "README.md", player: true, viewers: 1 },
  ];
  const { nodes, body, poll, win, fire } = runPage({ apps });
  await new Promise((r) => setTimeout(r, 0));
  const open = () => !nodes.appmenu.hidden;
  const expanded = () => nodes.appmenubtn.getAttribute("aria-expanded");
  const label = () => nodes.appmenulabel.textContent;
  const click = (el: El) => el.onclick!({ preventDefault: () => {} });

  await poll();
  assertEquals(body.dataset.apps, "some", "there are apps, so the control has something behind it");
  assertEquals(open(), false, "and it starts shut");
  assertEquals(expanded(), "false");
  assertEquals(
    label(),
    "Apps",
    "nothing on screen yet: the button offers the menu and names no app",
  );

  // THE BUTTON TOGGLES, and says so to a screen reader both ways.
  click(nodes.appmenubtn);
  assertEquals([open(), expanded()], [true, "true"], "one click opens it");
  click(nodes.appmenubtn);
  assertEquals([open(), expanded()], [false, "false"], "and another shuts it");

  // A PICK IS AN EXIT, and the label then names what was picked — its TITLE when it has one, which is the
  // whole point of the button: "README.md", not "viewer", and never the id.
  click(nodes.appmenubtn);
  const rows = () => nodes.tabs.children;
  assertEquals(rows().length, 2, "one row per app, in the menu");
  click(rows()[1]);
  assertEquals(open(), false, "picking an app closes the menu");
  assertEquals(body.dataset.app, "on", "and puts it on screen");
  assertEquals(label(), "README.md", "the button names it");
  assertEquals(
    nodes.appmenubtn.getAttribute("aria-label"),
    "Apps: README.md",
    "and so does its accessible name, which a bare 'Apps' would not",
  );

  // HIDE closes the menu with the panel: a menu left open over nothing is a menu about nothing.
  click(nodes.appmenubtn);
  assertEquals(open(), true);
  click(nodes.appclose);
  assertEquals(
    [open(), body.dataset.app],
    [false, "off"],
    "Hide folds the panel and shuts the menu",
  );
  assertEquals(label(), "Apps", "with nothing on screen the button goes back to offering the menu");

  // ESCAPE, the keyboard exit — and it is the DOCUMENT's, not the window's (2026-10-09): the menu is a layer
  // on the one escape stack (web_panel_js.ts escLayers), whose single listener is registered on the document,
  // so that is where a browser's keydown meets it. See the next test for what the ranking buys.
  click(nodes.appmenubtn);
  fire("keydown", { key: "Escape" });
  assertEquals(open(), false, "Escape shuts it");
  // And it is not a key-eater: a keydown while the menu is shut changes nothing.
  fire("keydown", { key: "Escape" });
  assertEquals(open(), false);

  // A POINTER DOWN OUTSIDE shuts it; one INSIDE does not, or a click on an app row would never reach the
  // row's own handler.
  click(nodes.appmenubtn);
  win("pointerdown", { target: nodes.appmenu.children[0] });
  assertEquals(open(), true, "a press inside the menu leaves it open");
  win("pointerdown", { target: nodes.appmenubtn });
  assertEquals(open(), true, "and so does one on the button, whose own click does the toggling");
  win("pointerdown", { target: nodes.log });
  assertEquals(open(), false, "a press anywhere else shuts it");

  // AND THE APP PANEL, which is a SEPARATE DOCUMENT: a pointer down in there never reaches the window
  // listener above. This is the report that put the second path in (the menu stayed open over an app the
  // human had clicked into, while the same press on the banner or the chat shut it).
  //
  // **IT IS A MESSAGE NOW, and this page no longer reaches into the frame at all.** The page used to attach
  // a capture-phase pointerdown listener through `appFrame.contentDocument`, which compiles only while the
  // frame is SAME-ORIGIN — the very thing a PUBLISHED app stops being, where contentDocument is null and the
  // app is not this page's to listen to. The app's own document posts `{type:"loom/panel-dismiss"}` (the
  // line loomd splices into every page it serves) and this page filters it.
  //
  // EVERY WAY OF GETTING THE FILTER WRONG IS BELOW, because a dismiss that fires on any message at all is a
  // menu that shuts whenever some other window happens to post: another window's source, another origin, a
  // different type, and a string instead of an object.
  // MUTANT: drop the source or the origin check, or re-attach a listener in the frame's document.
  const frameWindow = {};
  nodes.appframe.contentWindow = frameWindow;
  const elsewhere = {};
  const HERE = "http://127.0.0.1:1";
  click(nodes.appmenubtn);
  assertEquals(open(), true, "open over the app panel");
  win("message", { source: elsewhere, origin: HERE, data: { type: "loom/panel-dismiss" } });
  assertEquals(open(), true, "a message from a window that is not the frame leaves the menu alone");
  win("message", {
    source: frameWindow,
    origin: "http://elsewhere.example",
    data: { type: "loom/panel-dismiss" },
  });
  assertEquals(open(), true, "and so does one claiming another origin");
  win("message", { source: frameWindow, origin: HERE, data: { type: "not/the-dismiss" } });
  assertEquals(open(), true, "another type is not a dismiss");
  win("message", { source: frameWindow, origin: HERE, data: "loom/panel-dismiss" });
  assertEquals(open(), true, "and a bare string is not an object with a type");
  // THE ONE THAT COUNTS: the frame's own window, this page's origin, the dismiss.
  win("message", { source: frameWindow, origin: HERE, data: { type: "loom/panel-dismiss" } });
  assertEquals(open(), false, "the app's document shuts the menu, over a message");
  // AND THE CLICK STILL LANDS, which is the half pointer-events:none could not have: a press the page can
  // see is a press the page could swallow. Nothing here is in the app's document to swallow anything — the
  // press happened in there and all that arrived was the news of it — and a cross-origin frame, which has
  // no document to hand over, is now the SAME path rather than an untested one.
  const panelDoc = new Doc();
  nodes.appframe.contentDocument = panelDoc;
  assertEquals(
    panelDoc.listeners.length,
    0,
    "nothing this page installs lives in the app\u2019s document",
  );
});

/**
 * ESCAPE CLOSES ONE LAYER, AND THE APP MENU IS THE ONE ON TOP (2026-10-09). The app menu and the phone's
 * drawer can be open at once — a tab pressed in the menu switches the app UNDER a drawer that stayed open,
 * which is why the menu is one of the drawer's exits at all — and until this landed ONE press closed BOTH:
 * the app menu's listener was on the window and the drawer's on the document, with no order between them.
 * Both are layers on the one stack now (web_panel_js.ts escLayers: the menu is PAGE_JS's own row at rank 80,
 * the drawer's at 60), and the ranks are paint order — the menu is at the end of the body, over the scrim.
 *
 * MUTANT, confirmed to fail: registering the app menu at a rank UNDER the drawer's, which closes the drawer
 * first and leaves the menu hanging over the page it was opened from.
 */
Deno.test("web app menu: one Escape closes the app menu and leaves the drawer under it open", async () => {
  const apps = [{ name: "viewer", player: true, viewers: 1 }];
  const { nodes, body, fire } = runPage({ apps, width: 390 });
  await new Promise((r) => setTimeout(r, 0));
  const click = (el: El) => el.onclick!({ preventDefault: () => {} });
  const open = () => !nodes.appmenu.hidden;

  click(nodes.menu); // the list control: on a phone the list is a DRAWER
  assertEquals(body.dataset.drawer, "open", "the drawer is open");
  click(nodes.appmenubtn);
  assertEquals(open(), true, "and the app menu is open over it");

  fire("keydown", { key: "Escape", preventDefault: () => {} });
  assertEquals(open(), false, "Escape closes the APP MENU: it is the layer on top");
  assertEquals(body.dataset.drawer, "open", "and the drawer UNDER it stays open");
  fire("keydown", { key: "Escape", preventDefault: () => {} });
  assertEquals(
    body.dataset.drawer,
    "closed",
    "the next press has the drawer to close, and closes it",
  );
});

/** WITH NO APPS the control is not there at all: a button labelled "Apps" opening an empty menu is a dead
 * end, and on a phone it would be 60px of the row spent saying nothing. An open menu whose last app goes
 * away closes itself, for the same reason. */
Deno.test("web app menu: no apps, no control", async () => {
  // The SAME array the page polls, so emptying it here is the app going away.
  const apps = [{ name: "viewer", player: true, viewers: 1 }];
  const { nodes, body, poll } = runPage({ apps });
  await new Promise((r) => setTimeout(r, 0));
  await poll();
  assertEquals(body.dataset.apps, "some");
  nodes.appmenubtn.onclick!({ preventDefault: () => {} });
  assertEquals(nodes.appmenu.hidden, false, "open, over the one app there is");
  apps.length = 0;
  await poll();
  assertEquals(body.dataset.apps, "none", "the control goes when the last app does");
  assertEquals(
    nodes.appmenu.hidden,
    true,
    "and the open menu closes rather than showing a rule alone",
  );
});
