// The two bugs Xiaohu reported on 2026-09-21: a session resumed from disk showed no history, and a
// text selection vanished while the UI flickered. This file is the DISK half of that report: the
// registry's projection, the push loop, the panel's order and the page route, against a real loombot
// over HTTP and a socket.
//
// SPLIT 2026-10-10 (board t20261009-223009-ad45). This was lines 1-1052 of
// `loombot_disk_history_and_push_test.ts` — 4736 lines and 80 tests, of which 65 were the fake-DOM web
// suite, so the file's name described 6 of its tests. Its header read 'Separate causes, one report, so
// they are pinned together', and that sentence stops being a reason here: the pin is what made a change
// to ONE page file select all 80 tests. The page half is now `web_conversation_test.ts`,
// `web_markdown_test.ts`, `web_app_test.ts` and `web_status_test.ts` over the harness in
// `fixtures/loombot_page.ts`, and the fixture that used to sit in this file is
// `fixtures/loombot_registry.ts`.
//
// `WebItem` is imported from `loombot/web_items.ts` and not from the `loombot/web.ts` barrel, which
// re-exports it ALONGSIDE PANEL_JS and PAGE: going through the barrel put this file on the page
// script's import graph, so a change to the page's own script selected these tests (measured: 10 of
// 159 test files, this one among them). Nothing in this file reaches the page.
//
// REWORKED 2026-09-22 for d11f5de, ONE AGENT PER WORKSPACE: the ids below used to be session names
// typed into loombot, and each is now a DIRECTORY that was opened. The bug this file is about survived
// the redesign as a question — is the session opened at the file the list read? — so the tests are the
// same tests against the new model, not new ones.
//
// Every test here was checked by BREAKING the thing it is about and confirming it fails — the mutants
// are named in each test, because a guard nothing can violate is not a test.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { until } from "./poll.ts";
import { authedFetch, authedSocket, opened } from "./authed.ts";
import { listSessions } from "../loom/sessions.ts";
import {
  convoPath,
  fixture,
  HIST,
  SCOPE,
  withServer,
  writeCliSession,
} from "./fixtures/loombot_registry.ts";
import { removeScratchAtEnd } from "./fixtures/scratch.ts";

Deno.test("registry: a conversation the CLI wrote in the session's directory RESUMES, not starts fresh beside it", async () => {
  // The reported symptom, at its real cause. `list()` folds in `listSessions`, which lists both on-disk
  // shapes; the call site only ever spelled one of them. So a conversation started by `loom` in that
  // directory was listed, clicked, opened at a path that does not exist, and the load returned [] for it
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
  // Found in the loombot review (2026-09-25). `diskItems` rethrew anything but an unconverted file, and it
  // runs inside the push: a torn last line (a writer killed mid-append) in a closed workspace one tab was
  // watching made loombot EXIT, every workspace's agents with it.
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

Deno.test("serve: a push that changes nothing for a socket sends it nothing", async () => {
  // A push runs for EVERY session socket on every change anywhere, so a socket whose frame did not change
  // must be skipped, or an idle agent's transcript is rebuilt by the client on every change elsewhere - and
  // a text selection, which anchors to the very text nodes being replaced, does not survive it.
  //
  // THE EVENT IS THE OTHER SOCKET'S FRAME: a message in another session is one push (`routes.ts` `nudge`), which
  // draws every session socket in one pass, so once the other socket has its frame this one's turn is over.
  //
  // MUTANT: drop `if (sent.get(ws) === entry.frame) return;`. Fails here.
  await withServer(async (base, f) => {
    const ws = await f.open("quiet");
    const other = await f.open("other");
    await writeCliSession(ws, HIST);
    const sock = await authedSocket(`ws://${base}/session/${ws.id}/ws`, SCOPE);
    const frames: string[] = [];
    sock.addEventListener("message", (e) => frames.push(String(e.data)));
    await opened(sock);
    await until("the first frame to arrive", () => frames.length > 0, () => "no frames yet", 8000);
    assertStringIncludes(frames[0], "REMEMBER-ME-FROM-DISK", "the first frame carries the history");
    const elsewhere = await authedSocket(`ws://${base}/session/${other.id}/ws`, SCOPE);
    const theirs: string[] = [];
    elsewhere.addEventListener("message", (e) => theirs.push(String(e.data)));
    await opened(elsewhere);
    await until("the other socket's first frame", () => theirs.length > 0, () => "", 8000);
    const settled = frames.length;
    const seen = theirs.length;
    const root = f.reg.sessions.get(other.id)!.agent!.rollout.root!;
    root.pushMessage({
      role: "assistant",
      from: "agent",
      content: "SAID-ELSEWHERE",
      at: Date.now(),
    });
    await until("the other session's frame", () => theirs.length > seen, () => "", 8000);
    // AND THEN A FRAME THIS SOCKET IS OWED, on the same connection: a duplicate the push sent it would have to
    // arrive first, so the next frame here being this one is what says no duplicate was sent.
    f.reg.sessions.get(ws.id)!.agent!.rollout.root!.pushMessage({
      role: "assistant",
      from: "agent",
      content: "SAID-HERE",
      at: Date.now(),
    });
    await until("this session's own frame", () => frames.length > settled, () => "", 8000);
    assertStringIncludes(
      frames[settled],
      "SAID-HERE",
      "the push for another session sent this one a frame that said nothing new",
    );
    sock.close();
    elsewhere.close();
  });
});

Deno.test("serve: a workspace that cannot be drawn does not stop the push, or the process", async () => {
  // Whatever makes ONE frame fail, a throw out of the push would stop it for every socket after this one. So
  // the push guards each socket, says the failure on stderr ONCE, and goes on to the next socket, which must
  // still get its frame.
  //
  // MUTANT: drop the try/catch around `pushFrame(id)` in `routes.ts`. Fails here: the good socket is never drawn.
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
      const a = await authedSocket(`ws://${base}/session/${bad.id}/ws`, SCOPE);
      await opened(a);
      const b = await authedSocket(`ws://${base}/session/${good.id}/ws`, SCOPE);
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
      // A SECOND PUSH, and the event that it ran: a message in the good session is drawn on its socket in
      // the same pass that meets the broken one again. A per-push log would now show a count above one.
      const drawn = frames.length;
      f.reg.sessions.get(good.id)!.agent!.rollout.root!.pushMessage({
        role: "assistant",
        from: "agent",
        content: "SECOND-PUSH",
        at: Date.now(),
      });
      await until("the second push", () => frames.length > drawn, () => "", 8000);
      const about = said.filter((l) => l.includes("PROJECTION-BROKE"));
      assertEquals(about.length, 1, "said once, not once per push: " + JSON.stringify(said));
      assertStringIncludes(about[0], bad.id);
      a.close();
      b.close();
    } finally {
      console.error = was;
    }
  });
});

Deno.test("serve: one torn conversation file costs nothing — every page answers and every row is listed", async () => {
  // Found in the loombot review (2026-09-25): `Registry.list()` reads every session through `listSessions`,
  // and `list()` is the first paint of `/`, of every `/session/<id>` and of the panel's poll — so a torn line in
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
    for (const path of ["/", `/session/${fine.id}`, `/session/${torn.id}`, "/apis/sessions"]) {
      const res = await authedFetch(`http://${base}${path}`, SCOPE);
      const body = await res.text();
      assertEquals(res.status, 200, `${path} answered ${res.status}: ${body.slice(0, 200)}`);
    }
    const rows = await (await authedFetch(`http://${base}/apis/sessions`, SCOPE)).json() as {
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
    const sock = await authedSocket(`ws://${base}/session/${ws.id}/ws`, SCOPE);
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
    // THE AGENT COUNT RIDES THE SAME FRAME, aggregated by the server (`loombot/agent_stats.ts`): one live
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
 * THE PANEL'S ORDER (Xiaohu, 2026-12-23): two groups, running above the line and closed below it, and inside
 * a group the most recently USED first — its last message, or its creation while nothing is written in it.
 * A finished turn moves its row up; a click, a view or a reload of a row moves nothing.
 *
 * ORDER is what this asserts, never a timestamp: the panel is a list of rows a human aims a cursor at.
 *
 * MUTANT, confirmed to fail this test: `lastUsed` returning `created` alone — the turn does not move its row.
 */
Deno.test("panel order: a turn moves its row up, and a click or a view reorders nothing", async () => {
  await withServer(async (base, f) => {
    const older = await f.open("made-first");
    const newer = await f.open("made-second");
    const order = () => f.reg.list().map((r) => r.id);
    const visit = async (id: string) => {
      const r = await authedFetch("http://" + base + "/session/" + encodeURIComponent(id), SCOPE);
      assertEquals(r.status, 200, "the workspace page is served");
      await r.text();
    };
    // BOTH STARTED, through the page request a click is. Neither has a message, so creation orders them.
    await visit(older.id);
    await visit(newer.id);
    assert(f.reg.list().every((r) => r.running), "both are running");
    assertEquals(order(), [newer.id, older.id], "nothing said yet: the newer row is first");
    // CLICKS AND RELOADS, on each row, in both orders: a view writes no message.
    for (const id of [older.id, newer.id, older.id]) await visit(id);
    assertEquals(order(), [newer.id, older.id], "a click on a running row reorders nothing");

    // A WHOLE TURN through the row at the BOTTOM, over its socket the way a page sends one.
    const sock = await authedSocket("ws://" + base + "/session/" + older.id + "/ws", SCOPE);
    const frames: string[] = [];
    sock.addEventListener("message", (e) => frames.push(String(e.data)));
    await opened(sock);
    await until("the first frame to arrive", () => frames.length > 0, () => "no frames yet", 8000);
    sock.send(JSON.stringify({ type: "send", text: "does-this-move" }));
    const rowOf = (id: string) => f.reg.list().find((r) => r.id === id)!;
    await until(
      "the agent to go back to idle",
      () => rowOf(older.id).state === "idle" && frames.some((fr) => fr.includes("ACK")),
      () => "state is " + rowOf(older.id).state,
    );
    assert(rowOf(older.id).turns > 0, "the turn really happened in the row at the bottom");
    assertEquals(order(), [older.id, newer.id], "the row a turn was finished in is first");
    sock.close();

    // AND CLICKS AGAIN: the order the turn made stays.
    for (const id of [newer.id, older.id, newer.id]) await visit(id);
    assertEquals(order(), [older.id, newer.id], "a click after the turn reorders nothing");
  });
});

/**
 * THE TRANSITIONS, each through the path a person takes: a click on a closed row (the page request, which
 * starts it), the panel's stop action (POST /session/<id>/stop), and a root that ends on its own.
 *
 *   closed -> running   the row crosses the line into the running group
 *   running -> closed   the row crosses the line into the closed group
 *
 * Where it lands INSIDE its new group is the one key both groups use: its last message, or its creation while
 * nothing is written in it — never the top because it just moved. Asserted as ORDER plus the group flag the
 * divider is drawn from.
 *
 * MUTANT, confirmed to fail this test: `isRunning()` as `Boolean(sess.agent)` — the dead root stays in the
 * running group.
 */
Deno.test("panel order: a start moves a row into running, a stop into closed, each in its own place", async () => {
  await withServer(async (base, f) => {
    // Made in this order, and none of them spoken in: creation orders them, c newest.
    const a = await f.open("order-a");
    const b = await f.open("order-b");
    const c = await f.open("order-c");
    const rows = () => f.reg.list().map((r) => r.id + (r.running ? "+" : "-"));
    const click = async (id: string) => {
      const r = await authedFetch("http://" + base + "/session/" + encodeURIComponent(id), SCOPE);
      assertEquals(r.status, 200, "the workspace page is served");
      await r.text();
    };
    const stop = async (id: string) => {
      const r = await authedFetch(
        "http://" + base + "/session/" + encodeURIComponent(id) + "/stop",
        SCOPE,
        { method: "POST" },
      );
      assertEquals(await r.json(), { stopped: true }, "the stop action stopped it");
    };
    // CLOSED -> RUNNING, oldest first: each crosses the line, and the running group is still newest-first.
    await click(a.id);
    await click(b.id);
    await click(c.id);
    assertEquals(rows(), [c.id + "+", b.id + "+", a.id + "+"], "three starts, in creation order");

    // RUNNING -> CLOSED from the bottom and then from the top.
    await stop(a.id);
    assertEquals(
      rows(),
      [c.id + "+", b.id + "+", a.id + "-"],
      "a stopped row is below every running one",
    );
    await stop(c.id);
    assertEquals(
      rows(),
      [b.id + "+", c.id + "-", a.id + "-"],
      "and inside the closed group it is in its own place: c is newer than a",
    );

    // A CLICK ON A CLOSED ROW starts it, and it lands BELOW b, which is newer — not on top.
    await click(a.id);
    assertEquals(rows(), [b.id + "+", a.id + "+", c.id + "-"], "a start lands in its own place");
    await click(b.id);
    await click(a.id);
    assertEquals(
      rows(),
      [b.id + "+", a.id + "+", c.id + "-"],
      "a click on a running row moves nothing",
    );

    // A ROOT THAT ENDS ON ITS OWN is a stop with nobody clicking: its session is still open, and it cannot
    // be sent to, so it is not running.
    const root = f.reg.sessions.get(b.id)!.agent!.rollout.root!;
    await root.stop();
    const runningOf = (id: string) => f.reg.list().find((r) => r.id === id)!.running;
    await until("b's ending to be seen", () => !runningOf(b.id), () => rows().join(" "));
    assertEquals(
      rows(),
      [a.id + "+", c.id + "-", b.id + "-"],
      "a root that ends on its own is a stop, and lands in its own place: below c, which is newer",
    );
    // And a click on it STARTS it again — a fresh session over the same conversation — rather than
    // handing back the dead one.
    await click(b.id);
    assertEquals(
      rows(),
      [b.id + "+", a.id + "+", c.id + "-"],
      "a click on a dead root restarts it",
    );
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
      return { running: r.running, open: r.open, state: r.state };
    };
    const CLOSED = { running: false, open: false, state: "closed" };
    const load = async (id: string, headers: Record<string, string>) => {
      const r = await authedFetch("http://" + base + "/session/" + encodeURIComponent(id), SCOPE, {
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
 * ORDERING ACROSS A RESTART, and the other half of why it is not re-read per poll.
 *
 * loombot keeps only a list of paths, so a restarted panel would come back in index order with every row at
 * zero. The seed is the last write to the workspace's own conversation, read ONCE when the workspace is
 * adopted: after a restart the order reflects disk activity, and from then on only a human opening one moves
 * it. Reading it once is what makes that true — folding the disk time into every list() call, which is what
 * the code did before, put a running agent's own saves back in charge of the order.
 *
 * After a restart every workspace is CLOSED — no session survives the process — so this is the closed group's
 * order, and its key is the disk seed.
 *
 * MUTANT: `lastUsed` returning `created` alone fails the first assertion (the order becomes creation order).
 *
 * WHY THE STAMPS ARE PINNED (2026-11-11): this test failed ONCE inside `deno test -A tests/`, on two
 * sessions made in the same second (`…025801` and `…025801-2`), coming back in index order. The id
 * collision is incidental — the seed is an mtime, and two files written a few hundred microseconds
 * apart carry the same millisecond often: 60 of 150 runs in a warm isolate, all 60 in the wrong
 * order. The fix is a fixed clock, not a retry or a longer sleep — the two mtimes are pinned a minute
 * apart below, which is what the assertion always meant.
 */
Deno.test("panel order: a restart recovers the order from disk, and reads it once", async () => {
  const f = await fixture();
  try {
    const quiet = await f.open("never-talked-to");
    const chatty = await f.open("talked-to-already");
    await writeCliSession(chatty, HIST);
    // **THE DISK FACTS ARE STATED, NOT RACED.** The order is the conversation
    // file's mtime, and a millisecond is the finest it gets: these two files are written a few
    // hundred microseconds apart, so they often carry the SAME millisecond. Measured 2026-11-11,
    // this exact sequence inside a warm `deno test` isolate: the two mtimes were EQUAL in 60 of 150
    // runs, and in **60 of those 60** the panel came back in FOLDER-LISTING order — the failure. A
    // test that asserts an order has to state what the disk says; a pin turns "one conversation is a
    // minute older" into a fact. Both stamps are in the PAST, so the write further down is newer than
    // either of them and has to move its row.
    const at = Date.now();
    const quietFile = f.reg.conversationFile(quiet);
    const chattyFile = f.reg.conversationFile(chatty);
    Deno.utimeSync(quietFile, new Date(at - 120_000), new Date(at - 120_000));
    Deno.utimeSync(chattyFile, new Date(at - 60_000), new Date(at - 60_000));
    // THE PRECONDITION ITSELF, asserted: a pin that stopped taking would otherwise show up as a wrong
    // order, which reads as the code under test being broken.
    assert(
      Deno.statSync(chattyFile).mtime!.getTime() > Deno.statSync(quietFile).mtime!.getTime(),
      "this test's own setup: chatty's conversation is the newer one on disk",
    );
    const after = f.restart();
    assertEquals(
      after.list().map((r) => r.id),
      [chatty.id, quiet.id],
      "a workspace with a conversation on disk outranks one with none: a restart is not a reshuffle",
    );
    assert(
      after.list().every((r) => !r.running),
      "after a restart nothing is running, so there is one group",
    );
    // A WRITE WHILE LOOMBOT RUNS is a message too — the CLI resuming that conversation — so it moves the row,
    // once the listing is read again (its memo is a second, `Registry.listingOf`). Waited for, not slept on.
    await writeCliSession(quiet, HIST);
    await until(
      "the conversation the CLI wrote in to rise",
      () => after.list()[0].id === quiet.id,
      () => after.list().map((r) => r.id).join(" "),
    );
    assertEquals(
      after.list().map((r) => r.id),
      [quiet.id, chatty.id],
      "a conversation written in rises",
    );
  } finally {
    await f.cleanup();
  }
});

/**
 * THE TIE, WHICH IS THE HALF OF THE ORDER NOTHING EVER DECIDED (2026-11-11).
 *
 * The seed is a conversation file's mtime, and a millisecond is the finest it gets, so two sessions CAN carry
 * the same instant — two agents that finished inside one millisecond, or two files written by the same script.
 * On a tie the comparator used to say nothing, and `Array.sort` is stable, so the order became INSERTION order:
 * the order `create` was called in, or, after a restart, whatever `sessionFolders` listed. That is a promise
 * `list()` never made — it depends on a second function's sort, on the engine's stability, and on `Deno.readDir`
 * — so the panel was free to come back in a different order from the same disk.
 *
 * WHAT THE FIX BUYS is not "which of these is more recent", which nobody can know inside one millisecond: it is
 * ONE ANSWER, always. The id breaks the tie, descending, so within the unknowable millisecond the later-created
 * session is on top — the direction the closed group already reads in.
 *
 * THE EXPECTED ORDER IS STATED, NOT DERIVED. Computing it with the same comparator as the code (a `.sort()` on
 * the ids) would agree with ANY tie-break, including none, which is the shape of a test that proves nothing.
 *
 * MUTANT (confirmed to fail): drop `|| idLast(x.sess.id, y.sess.id)` from `list()`'s comparator. The three
 * stamps tie, so the sort falls back to insertion order — which after a restart is `sessionFolders`' ASCENDING
 * id order — and the panel comes back [first, second, third]: exactly the reverse of what is asserted here.
 */
Deno.test("panel order: conversations with the SAME mtime come back in one order — the later session above", async () => {
  const f = await fixture();
  try {
    const first = await f.open("tied-first");
    const second = await f.open("tied-second");
    const third = await f.open("tied-third");
    for (const ws of [first, second, third]) await writeCliSession(ws, HIST);
    // THE DISK FACT IS STATED, NOT RACED: one instant, on all three conversations, in the PAST. A test that
    // asserts an order has to say what the disk says; here the disk says "these three are equally recent",
    // which is the tie this test is about.
    const at = Date.now() - 60_000;
    for (const ws of [first, second, third]) {
      Deno.utimeSync(convoPath(ws), new Date(at), new Date(at));
    }
    // THE PRECONDITION ITSELF, asserted: a pin that stopped taking would leave the order right for the wrong
    // reason — three distinct mtimes — and the tie-break would go on never being exercised.
    const stamps = [first, second, third].map((ws) =>
      Deno.statSync(convoPath(ws)).mtime!.getTime()
    );
    assertEquals(
      new Set(stamps).size,
      1,
      "this test's own setup: ONE mtime on all three, " + JSON.stringify(stamps),
    );

    const wanted = [third.id, second.id, first.id];
    const after = f.restart();
    assertEquals(
      after.list().map((r) => r.id),
      wanted,
      "a restart breaks the tie on the id, newest first",
    );
    // A RE-READ of the same registry: the order is a function of the sessions and their ids, not of when it was
    // asked for.
    assertEquals(after.list().map((r) => r.id), wanted, "and a second read says the same");
    // A SECOND RESTART, from the same disk: nothing has changed on it, so nothing may change about the panel.
    assertEquals(f.restart().list().map((r) => r.id), wanted, "and so does the next restart");
  } finally {
    await f.cleanup();
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
