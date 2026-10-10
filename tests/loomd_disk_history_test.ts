// The two bugs Xiaohu reported on 2026-09-21: a session resumed from disk showed no history, and a
// text selection vanished while the UI flickered. This file is the DISK half of that report: the
// registry's projection, the push loop, the panel's order and the page route, against a real loomd
// over HTTP and a socket.
//
// SPLIT 2026-10-10 (board t20261009-223009-ad45). This was lines 1-1052 of
// `loomd_disk_history_and_push_test.ts` — 4736 lines and 80 tests, of which 65 were the fake-DOM web
// suite, so the file's name described 6 of its tests. Its header read 'Separate causes, one report, so
// they are pinned together', and that sentence stops being a reason here: the pin is what made a change
// to ONE page file select all 80 tests. The page half is now `web_conversation_test.ts`,
// `web_markdown_test.ts`, `web_app_test.ts` and `web_status_test.ts` over the harness in
// `fixtures/loomd_page.ts`, and the fixture that used to sit in this file is
// `fixtures/loomd_registry.ts`.
//
// `WebItem` is imported from `loomd/web_items.ts` and not from the `loomd/web.ts` barrel, which
// re-exports it ALONGSIDE PANEL_JS and PAGE: going through the barrel put this file on the page
// script's import graph, so a change to the page's own script selected these tests (measured: 10 of
// 159 test files, this one among them). Nothing in this file reaches the page.
//
// REWORKED 2026-09-22 for d11f5de, ONE AGENT PER WORKSPACE: the ids below used to be session names
// typed into loomd, and each is now a DIRECTORY that was opened. The bug this file is about survived
// the redesign as a question — is the session opened at the file the list read? — so the tests are the
// same tests against the new model, not new ones.
//
// Every test here was checked by BREAKING the thing it is about and confirming it fails — the mutants
// are named in each test, because a guard nothing can violate is not a test.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { until } from "./poll.ts";
import { authedFetch, authedSocket, opened } from "./authed.ts";
import { type WebItem } from "../loomd/web_items.ts";
import { listSessions } from "../loom/sessions.ts";
import {
  convoPath,
  drawnCount,
  fixture,
  HIST,
  HOLD,
  SCOPE,
  withServer,
  writeCliSession,
} from "./fixtures/loomd_registry.ts";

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
 * TWO SESSIONS, AND THE ROWS DO NOT TRADE PLACES (Xiaohu, 2026-10-10): "当两个 session 同时工
 * 作的时候，右边的 session selector ... 在两个 session 间跳来跳去 ... chat 面板与 app 面板稳定在当前
 * session".
 *
 * THE PANEL IS A LIST A PERSON AIMS A CURSOR AT, so its order is an ANSWER rather than a picture of the
 * moment: two rows must not be able to swap because a process came up or went away. This is the same claim
 * the two tests above make about a turn and a click, asked of the one thing that still moved a row -- the
 * LIVENESS of the session itself.
 *
 * Asserted as ORDER plus the CURRENT row's index, and the index is the mark: `drawPanel` draws `.here` on
 * the row whose id is the id the page is on, so a row that changes index is a mark that moves on screen
 * (the drawing itself is pinned in `loomd_panel_test.ts`, which is why nothing here touches the DOM).
 *
 * The session that is USED is the one created first, because that is the direction the old key got wrong:
 * a row only ever climbed, so the second-created row sat on top until the first one was started.
 *
 * MUTANTS, confirmed to fail this test (both runs): the key this replaced (`running ? [1, startedAt] :
 * [0, stoppedAt]` — the code the test was written against, and the run that wrote it), and liveness first
 * with the rest unchanged (`(y.running ? 1 : 0) - (x.running ? 1 : 0)`, then `created`): either one
 * puts a start on top.
 */
Deno.test("panel order: using one of two sessions does not move a row, so the two cannot swap", async () => {
  const f = await fixture();
  try {
    const a = await f.open("report-a");
    const b = await f.open("report-b");
    const ids = () => f.reg.list().map((r) => r.id);
    const placeOf = (id: string) => f.reg.list().findIndex((r) => r.id === id);
    // BOTH ROWS ARE CLOSED to begin with: a session that has just been created is not running yet, which
    // is also the state every row comes back in after a loomd restart.
    const order = ids();
    const mark = placeOf(a.id);
    assert(order.length === 2 && mark >= 0, "two rows, and the page's own row is one of them");
    // THE CONVERSATION PAGE FOR `a` IS OPENED: the session starts, and its row must stay where it is.
    await f.reg.open(a.id);
    assertEquals(
      ids(),
      order,
      "starting a session put its row somewhere else: the two rows swapped places on the panel",
    );
    assertEquals(placeOf(a.id), mark, "and the mark the panel draws on that row moved with it");
    // THE OTHER ONE TOO, so this is the pair rather than one lucky direction.
    await f.reg.open(b.id);
    assertEquals(ids(), order, "starting the other session swapped them again");
    // AND THE TRANSITIONS THE OTHER WAY: a stop is a transition out of the running group too.
    await f.reg.close(a.id);
    assertEquals(ids(), order, "a stop moved a row: the two swapped places on the panel");
    await f.reg.close(b.id);
    assertEquals(ids(), order, "and so did the second stop");
    assertEquals(placeOf(a.id), mark, "the mark is still on the same row, at the same place");
  } finally {
    await f.cleanup();
  }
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
