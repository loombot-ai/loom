// The conversation page: notices, the status row, interrupt and the ... menu, the queue, and the
// composer (drafts, IME composition, kill-word). The real page script runs against the fake DOM.
//
// SPLIT 2026-10-10 (board t20261009-223009-ad45): the conversation quarter of the web half of
// `loombot_disk_history_and_push_test.ts`. It also holds the one test the disk half could not keep —
// 'serve: a message sent MID-TURN is pushed as queued at once, and moves into the log at its drain' —
// because it asserts the page draws the queued thumbnail, so it needs this file's harness AND a real
// loombot (`withServer`). That split is by what a test NEEDS, not by the word its name starts with.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { until } from "./poll.ts";
import { authedFetch, authedSocket, opened } from "./authed.ts";
import { type WebItem } from "../loombot/web_items.ts";
import {
  buttonIn,
  byTag,
  El,
  openMenu,
  panelRowEl,
  press,
  runPage,
  settled,
  textOf,
} from "./fixtures/loombot_page.ts";
import { drawnCount, HOLD, SCOPE, withServer } from "./fixtures/loombot_registry.ts";
import { removeScratchAtEnd } from "./fixtures/scratch.ts";

/**
 * A STATE FRAME THAT ARRIVES COMPRESSED IS DRAWN, AND ONE THAT WILL NOT INFLATE IS SAID (2026-10-24, card
 * `f41b`).
 *
 * THE PAGE ANNOUNCES THE CAPABILITY AND THE MACHINE ACTS ON IT, which is the whole reason a binary frame can
 * reach this socket: `onOpen` sends `{type:"watch", inflate:true}`, so a loombot that predates the field reads
 * the frame it always read and answers JSON, and an old PAGE never sends the field at all. Both are checked
 * here - the announcement on the first open, and the decode behind it.
 *
 * MUTANT: drop the `inflate` field from the `watch` frame. Then no loombot ever compresses, and the first
 * assertion below fails on the wire.
 * MUTANT: let `onFrame` `JSON.parse(String(ev.data))` a Blob. `[object Blob]` is not JSON, the throw lands in a
 * promise nobody sees, and the page draws nothing while saying nothing.
 */
Deno.test("conversation: a compressed state frame is drawn, and a payload that will not inflate is SAID", async () => {
  const gzip = async (text: string) =>
    new Uint8Array(
      await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream("gzip")))
        .arrayBuffer(),
    );
  const page = runPage({ here: "api" });
  // THE ANNOUNCEMENT: this page can inflate, and it says so in the frame it already sends on every open
  // (`onOpen`, fired here the way a socket that came up fires it).
  page.openSocket();
  assertEquals(
    page.sent.some((frame) => frame.includes('"inflate":true')),
    true,
    "the page's own hello carries the capability: " + JSON.stringify(page.sent),
  );

  const frame = {
    type: "state",
    items: [
      { kind: "you", blocks: [{ kind: "text", text: "first-thing-I-said" }] },
      { kind: "agent", blocks: [{ kind: "text", text: "GZIPPED-REPLY" }] },
    ],
    queued: [],
    busy: false,
  };
  page.deliverBytes(await gzip(JSON.stringify(frame)));
  await until(
    "the compressed frame to be drawn",
    () => textOf(page.log).includes("GZIPPED-REPLY"),
    () => "the log says: " + textOf(page.log),
    5000,
  );
  assertEquals(page.log.children.length, 2, "both items, exactly as the JSON frame draws them");

  // AND A CORRUPT PAYLOAD IS SAID RATHER THAN SWALLOWED: the page would otherwise keep showing the state
  // before it, which reads exactly like a machine with nothing to say.
  page.deliverBytes(new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00]));
  await until(
    "the page to say it could not read the frame",
    () => page.nodes.composermsg.textContent.includes("could not read a frame"),
    () => "the composer says: " + JSON.stringify(page.nodes.composermsg.textContent),
    5000,
  );
  assertEquals(
    textOf(page.log).includes("GZIPPED-REPLY"),
    true,
    "and it keeps drawing what it had",
  );
});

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
    const sock = await authedSocket(`ws://${base}/session/${ws.id}/ws`, SCOPE);
    const frames: { items: WebItem[]; queued?: WebItem[]; busy: boolean }[] = [];
    // THE STATE FRAMES ONLY. The socket now also ANSWERS a `send` with `sent` (routes.ts, 2026-10-21), which
    // carries no items at all, and every assertion here is about what a pushed state frame draws.
    sock.addEventListener("message", (e) => {
      const msg = JSON.parse(String(e.data));
      if (Array.isArray(msg.items)) frames.push(msg);
    });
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
    const up = await (await authedFetch(`http://${base}/session/${ws.id}/upload`, SCOPE, {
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
    // THE STATE IS ITS OWN FRAME NOW (card t20261104-060017-0253): the conversation frame carries the queue and the
    // transcript and no state at all - the page draws the dot from the control frame. This socket is a RELAYED one
    // (the fixture's, the phone's case), so the state frame is the RELAY's to forward and never arrives here; what
    // this end can say is that the content frame stopped carrying the state, and (below) that the machine's turn
    // was still held, which is the fact the assertion was ever about.
    // `assertEquals` RATHER THAN `assert`, because Deno's `assert` is an ASSERTION SIGNATURE and `!("busy" in mid)`
    // narrows `mid` to `never` - a type check that turns the four lines below into errors is a test that proves
    // nothing about the frame.
    assertEquals(
      "busy" in mid,
      false,
      "the content frame carries no state: " + JSON.stringify(Object.keys(mid)),
    );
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
    // AND THE PICTURE IS A KEY THE MACHINE WROTE, not bytes in the frame: `queued()` projects through the
    // same `projectRich` with the same picture store (`registry.ts`), so a message that is queued and the
    // item it becomes name ONE file (card t20261023-035736-5d77).
    const pic = mid.queued![0].blocks[1];
    assert(pic.kind === "image" && "key" in pic, "the queued picture arrives as a snapshot key");
    const page = runPage({ here: ws.id });
    page.deliver(mid);
    await settled();
    const drawn = page.log.children.at(-1)!;
    assertStringIncludes(drawn.className, "queued");
    const thumb = byTag(drawn, "img");
    assertEquals(thumb.length, 1, "the queued message draws its thumbnail");
    assertEquals(
      thumb[0].src,
      "/session/" + ws.id + "/shown/" + pic.key,
      "fetched from the snapshot route",
    );
    assert(
      !JSON.stringify(mid.items).includes("iVBORw0KGgo"),
      "and the frame carries no picture bytes at all",
    );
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

/**
 * A TAB ON A DELETED SESSION IS TOLD SO, and stops. Ids are never reused (loombot/registry.ts `adopt`), so a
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
  assertEquals(gone.probes, ["/session/api/ws"], "it asked about ITS OWN session, once");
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
    assertEquals(p.nodes.status.textContent, "connecting…", String(probe));
    assertEquals(later.length, n + 1, "a retry is scheduled: " + probe);
    later[n]();
    assertEquals(p.sockets(), 2, "and firing it builds a new socket: " + probe);
  }

  // CLOSED BY A FORGET: loombot closes the socket with 4404 (routes.ts), and the page needs to ask nothing.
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

  // VERBATIM, "[loom] " and all: that is how the record stores it (loombot/notices.ts), because the marker is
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
  // THE STATUS ROW KEEPS THE STATE AND THE AGE, AND NOT THE REASON (RESTATED 2026-10-19, not deleted).
  // Xiaohu reported the page showing ONE interrupt sentence twice: in full in the transcript, and in this
  // row cut at 72 characters ("...say wha…") -- in the one line that stays on screen while a person
  // decides what to say. The row's word is now exactly the state plus how long; the reason and the whole
  // sentence are the transcript's, and the notice itself is still one hover away (title, asserted below).
  // Both halves of this are the point: EQUALITY, so the sentence cannot grow back a clause at a time, and
  // the "parked" half, so a later edit cannot take the state away from the row either -- a row that says
  // NOTHING about a parked run is the 2026-09-25 bug ("nothing" reads as "fine").
  // THE AGE IS STILL THERE and it is drawn from the instant the state began - the control frame's `since`, which
  // this rig takes from the stall's own `at` - so the row reads the way it did before the word moved.
  assertEquals(nodes.status.textContent, "parked");
  assert(
    !nodes.status.textContent.includes("5 documents in a request"),
    "the reason is the transcript's, not the row's: " + nodes.status.textContent,
  );
  assert(
    !nodes.status.textContent.includes("…"),
    "and the row never draws a truncated sentence: " + nodes.status.textContent,
  );
  assertStringIncludes(nodes.ctx.textContent, "ctx ", "and it keeps saying the rest");
  assertEquals(nodes.status.className, "stalled", "in the notice colour");
  assert(!nodes.status.textContent.includes("[loom]"), nodes.status.textContent);
  assertEquals(nodes.status.title, said, "with the whole notice one hover away");
  // THE CARD: the root's row, and the WORD is the state's - the reason is the HOVER, because a paragraph in
  // a table cell is what Xiaohu asked to have removed (2026-10-24): at the panel width it wrapped to ten
  // lines and buried the one word a person scans for. The colour says something is wrong; the sentence is
  // one hover away; and neither the reason nor the [loom] marker may grow back into the cell.
  const card = textOf(nodes.agentcard);
  assertStringIncludes(card, "parked");
  assert(!card.includes("provider error"), "the reason is the hover, not the cell: " + card);
  assert(!card.includes("[loom]"), card);
  // The card's own `title` is set on the same line as the row's, and the row's is asserted above; a DOM
  // walk here would be testing the rig's element type rather than the page.

  // AND IT HEALS: a frame without the field goes back to the plain reading.
  deliver({ type: "state", items: [], busy: false, context: 1200, contextLimit: 200000, agents });
  assert(!nodes.status.textContent.includes("parked"), nodes.status.textContent);
  assertEquals(nodes.status.className, "");
  assertEquals(nodes.status.title, "");
  assert(!textOf(nodes.agentcard).includes("provider error"), textOf(nodes.agentcard));
});

/**
 * AN OLD SESSION WITH NO RECORDED INSTANT SAYS `parked` - not `waiting for 498327h` (2026-11-06).
 *
 * THE RECORD, AND IT IS THE SHAPE ON THE OWNER'S DISK. A session whose last turn failed days ago has: a
 * notice in its transcript stamped with that instant (notices.jsonl), and NO state frame - the machine
 * states a transition ONCE, to the pages open at the time, and after a loombot restart `SessionStates` makes
 * its first observation of a session a BASELINE and sends nothing at all. So what this page can read is the
 * row from GET /apis/sessions, and a row carries `state: "parked"` - a WORD - with no `since` in it.
 *
 * 498327 hours is 20763 days, and 20763 days before 2026-11-06 is December 1969: the absence was stored as
 * 0 and measured from the epoch. RED BEFORE THE FIX: the first assertion reads
 * "parked · waiting for 498327h".
 *
 * MUTANT: drop `instantAt` from `panelParked` (`client/panel.js`) and the first and second assertions fail
 * with that string; drop the month branch and the last one reads "waiting for 1080 hours".
 */
Deno.test("web: an old session with no recorded instant says parked, not `waiting for 498327h`", async () => {
  const old = {
    id: "old",
    label: "work/loom",
    title: "an old session",
    at: Date.now() - 20 * 86400_000,
    turns: 3,
    open: false,
    running: false,
    last: "",
  };
  const page = runPage({ here: "old", workspaces: [{ ...old, state: "parked" }] });
  await settled();
  // THE CONVERSATION FRAME, carrying no state of its own: this page draws its word from `panelStateOf`, which
  // the ROW read just filled with the word and no instant. (`deliver` synthesizes a state frame only for a
  // frame that still names `status`, `busy` or `stalled` - the ones the wire no longer carries.)
  page.deliver({ type: "state", items: [] });
  assertEquals(page.nodes.status.textContent, "parked", "the state, and nothing about how long");
  assert(
    !page.nodes.status.textContent.includes("waiting for"),
    "no duration from a record with no time: " + page.nodes.status.textContent,
  );
  assertEquals(page.nodes.status.className, "stalled", "still loom's colour: the turn did fail");

  // THE SAME ABSENCE ARRIVING AS A NUMBER: a frame that states a state and says 0. 0 is not 1970, it is
  // silence, and it must not take the word away either.
  page.deliver({ peer: "state", session: "old", state: "parked", since: 0 });
  assertEquals(
    page.nodes.status.textContent,
    "parked",
    "a frame with no instant says nothing about how long",
  );

  // AND WHEN THE MACHINE CAN SAY WHEN: a short duration, in the unit a person reads. The rig derives the
  // frame from the stall's own `at`, which is what a real machine puts on the wire.
  page.deliver({
    type: "state",
    items: [],
    stalled: { at: Date.now() - 4 * 60_000, text: "[loom] provider error: 400" },
  });
  assertEquals(page.nodes.status.textContent, "parked");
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
  // would silently lose the marker (recorded in ~/.loom/library/loombot-page-in-real-chrome).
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
/**
 * STOP LIVES IN THE WORKSPACE'S ⋯ MENU (Xiaohu, 2026-09-29: "send and stop take too much space"), and the rule
 * from ca60ab7 went with it: an interrupt is sent on an OPEN socket or not at all, never queued.
 *
 * The 2026-09-28 report behind that rule: wsSend QUEUES a frame while the socket is not open and flushes it
 * on the next open -- right for a message, wrong for an interrupt, which means 'stop the turn I am
 * looking at': replayed after a reconnect to a restarted loombot, it stops the NEW session's first turn as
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
  // THE WATCH ASK IS NOT ONE OF THESE. It rides every open by design (`client/conversation.js` `onOpen`,
  // card t20261019-213042-a6d0) and it is the page's own business, not the queue's. THE VISIBILITY REPORT THAT USED
  // TO RIDE WITH IT IS GONE (card t20261028-041748-2963) - no heartbeat on either side - so the only frame a
  // reconnect flushes besides the ask is the typed message, and never the interrupt.
  const flushed = sent.map((s) => JSON.parse(s).type).filter((t) => t !== "watch")
    .slice(1);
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
 * switch workspace on loombot."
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
 * draft is not poured into the picker, is in `loombot_panel_test.ts`, where the picker's own script is what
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
  const { nodes, sent, deliver } = runPage({ here: "alpha", store });
  nodes.in.value = "ship it";
  nodes.in.oninput!();
  press(nodes, "Enter");
  assertEquals(sent.length, 1, "the Enter press really sent");
  // IT IS STILL THE DRAFT UNTIL THE MACHINE TAKES IT (2026-10-21), and stops being one the moment it does:
  // the composer holds the words until `sent` arrives, so the page must not restore them as something still
  // unsent only once they have actually gone.
  assertEquals(store.get("loom.draft.alpha"), "ship it", "unconfirmed: still the draft");
  deliver({ type: "sent", text: "ship it", uploads: [] });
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
  // Found in the loombot review (2026-09-25), in headless Chrome over CDP: with a composition open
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
  const { nodes, sent, deliver } = runPage();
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
  // THE SOCKET DOES NOT CLEAR THE BOX (2026-10-21): the machine's own `sent` does, because `wsSend` returning
  // says only that the bytes left this page and the server can still refuse the message.
  assertEquals(inp.value, "ship it", "the words stay until the machine answers");
  deliver({ type: "sent", text: "ship it", uploads: [] });
  assertEquals(inp.value, "", "and the confirmation clears the box");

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
 * **THE PAGE HAS NO CLOCK, AND THE NUDGES ARE WHAT REDRAW IT** (2026-10-19, card t20261019-213042-a6d0).
 *
 * WHAT WAS THERE: this page set a 3 s interval that re-read the session list and the app strip
 * (`conversation.js`, the block above `onFrame`). On localhost that is free; on the relay both reads ride the
 * tunnel, so each tick was two exchanges the Durable Object had to forward — a measured open tab cost ~1,200
 * requests and ~460 GB-s PER HOUR, which is 85% of the daily free duration over a day
 * (`loom-hq/apps/loom-relay/COST-2026-10-19.md` §2d). GB-s is memory x awake-seconds, so the bill is THE
 * WAKING and not the bytes.
 *
 * WHAT REPLACED IT: the server pushes a name at the page's own socket, and the page re-reads the list that
 * name points at. Three claims, each of which was separately false before this change:
 *
 *   1. NO CLOCK. The rig's `clock()` reads the timer the page installed, and there is none.
 *   2. A NUDGE IS A NUDGE, and `{"event":"apps"}` redraws the strip from a fresh SERVER answer.
 *      **`sessions` IS THE EXCEPTION SINCE 2026-10-22** (card t20261022-t20261023-031657-add6): it carries
 *      the rows that moved and the ids that are gone, so a status flip costs NO read at all. The bare name
 *      used to be answered with a full read and is not any more (2026-10-30, the test below): nothing sends
 *      it, and the two tests after this one are what measure the half that stayed.
 *   3. AN UNKNOWN EVENT IS IGNORED, which is what makes a tab left open across this deploy keep working.
 */
Deno.test("web: the conversation page has no poll clock, and the nudges are what redraw it", async () => {
  const settle = () => new Promise((r) => setTimeout(r, 0));
  const rows: Record<string, unknown>[] = [
    { id: "api", label: "work/api", status: "idle", open: true, running: true, last: "", turns: 1 },
  ];
  const apps: { name: string; player?: boolean; viewers?: number; version?: number }[] = [];
  const page = runPage({ here: "api", workspaces: rows, apps });
  await settle();
  assertEquals(page.clock(), null, "this page installs NO 3 s clock");
  assertEquals(page.nodes.wslist.children.length, 1, "the read at load drew the one row");
  assertEquals(page.nodes.tabs.children.length, 0, "and no app is registered under it yet");

  // THE LIST MOVES ELSEWHERE: a second row the page has never been told about.
  rows.push({
    id: "notes",
    label: "work/notes",
    status: "idle",
    open: true,
    running: true,
    last: "",
    turns: 1,
  });
  await page.nudge("sessions", { rows: [rows[1]] });
  assertEquals(page.nodes.wslist.children.length, 2, "a sessions nudge draws the row it carries");

  // AND THIS SESSION'S STRIP: an app appearing is not a session-list change at all, which is why it has a
  // word of its own.
  apps.push({ name: "viewer", player: true, viewers: 1, version: 1 });
  page.deliver({ event: "apps" });
  await settle();
  assertEquals(page.nodes.tabs.children.length, 1, "an apps nudge draws the tab");

  // A WORD THIS PAGE HAS NEVER HEARD OF: no list, no redraw, and no throw — the frames a later deploy adds
  // and the `provider` event nothing here draws are both this shape.
  page.deliver({ event: "something-a-later-deploy-adds" });
  page.deliver({ event: "provider" });
  await settle();
  assertEquals(page.nodes.wslist.children.length, 2, "an unknown event changes no list");
  assertEquals(page.nodes.tabs.children.length, 1, "in either of them");
});

/**
 * **THE BARE NAME IS NOT ANSWERED ANY MORE, BECAUSE NOTHING SENDS IT** (2026-10-30).
 *
 * A `sessions` frame with neither `rows` nor `gone` used to be answered by re-reading the whole list: the page
 * was written to talk to a machine OLDER THAN ITSELF, and the machine was written to nudge a page older than
 * it. THAT PAIR CANNOT EXIST - the page is served BY the machine, so meeting one older than it took not
 * restarting either - and with one machine, restarted whenever its owner is asked, the branch went.
 *
 * SO THIS TEST ASSERTS THE ABSENCE, which is the only way the deletion is visible: the frame that used to cost
 * a read now costs nothing and draws nothing. The test above is the other half (a frame WITH its rows still
 * draws), so a page that had simply stopped applying frames would fail there rather than pass here.
 */
Deno.test("web: a `sessions` frame with no rows is not a read any more - nothing sends the bare name", async () => {
  const settle = () => new Promise((r) => setTimeout(r, 0));
  const page = runPage({
    here: "api",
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
  await settle();
  const atLoad = page.reads.length;
  assertEquals(page.nodes.wslist.children.length, 1, "the read at load drew the one row");

  page.deliver({ event: "sessions" });
  await settle();
  assertEquals(
    page.reads.length,
    atLoad,
    "the bare name no longer sends GET /apis/sessions: " + page.reads.join(", "),
  );
  assertEquals(
    page.nodes.wslist.children.length,
    1,
    "and it draws nothing, because it carries nothing",
  );
});

/**
 * **A `sessions` FRAME CARRIES ITS ROWS, SO A CHANGE COSTS NO READ AND A REMOVAL NEEDS NO RE-READ** (2026-10-22,
 * card t20261022-t20261023-031657-add6).
 *
 * This is the card's whole point stated as a test, and each arm is a different way it can be wrong: the frame
 * must be APPLIED (not dropped), a STALE row must lose to the one the page holds (or a slow snapshot undoes a
 * fast frame), and a row the server says is GONE must leave without the page fetching anything — the half a
 * name could never do, because a name means "read the list and find out".
 *
 * `reads` is the rig's own count of `GET /apis/sessions`, so "costs no read" is measured rather than implied.
 */
Deno.test("web: a sessions frame carries its rows, so a status flip costs no read and a deletion needs none", async () => {
  const settle = () => new Promise((r) => setTimeout(r, 0));
  const row = (id: string, title: string, extra: Record<string, unknown> = {}) => ({
    id,
    title,
    last: "",
    path: "/work/" + id,
    created: Date.parse("2026-10-01T09:15:00Z"),
    at: Date.parse("2026-10-01T10:00:00Z"),
    turns: 2,
    open: true,
    status: "idle",
    running: true,
    ...extra,
  });
  const page = runPage({
    here: "api",
    workspaces: [row("api", "the parser", { rev: 3 }), row("notes", "the lexer", { rev: 5 })],
  });
  await settle();
  assertEquals(page.nodes.wslist.children.length, 2, "the read at load drew both rows");
  const atLoad = page.reads.length;

  // ① ONE ROW MOVES: a status flip, which is the common thing Xiaohu named. The frame carries that row and
  // its new rev, and the page costs NOTHING.
  await page.nudge("sessions", {
    rows: [row("notes", "the lexer", { rev: 6, status: "running" })],
  });
  assertEquals(page.reads.length, atLoad, "a frame with its rows costs no read at all");
  assertEquals(page.nodes.wslist.children.length, 2, "and the list is not rebuilt from a read");
  const drawn = page.nodes.wslist.children.map(textOf).join(" | ");
  assertStringIncludes(drawn, "running", "the row says what the frame said it says");
  assertStringIncludes(drawn, "the lexer", "and it is still the same row");

  // ② A STALE ROW LOSES. A snapshot read that was in flight when that frame landed would arrive holding the
  // row as it was at rev 5 — and drawing it would be the drift this card exists to remove.
  await page.nudge("sessions", { rows: [row("notes", "the lexer", { rev: 5, status: "idle" })] });
  assertStringIncludes(
    page.nodes.wslist.children.map(textOf).join(" | "),
    "running",
    "an older account of a row the page holds never replaces it",
  );
  assertEquals(page.reads.length, atLoad, "and it costs no read either");

  // ③ A ROW IS GONE. Nothing a row can say means "there is no row", so the frame says it by id — and the row
  // leaves the panel with no read to discover it.
  await page.nudge("sessions", { rows: [], gone: ["notes"] });
  assertEquals(page.reads.length, atLoad, "a deletion costs no read");
  assertEquals(page.nodes.wslist.children.length, 1, "and the row is gone from the list");
  assertEquals(
    textOf(page.nodes.wslist.children[0]).includes("the lexer"),
    false,
    "it is the deleted one that left",
  );
});

/**
 * PRESSING A CLOSED ROW STARTS IT, AND THE WORD SAYS SO WHILE IT IS STARTING (card t20261024-035214-0959).
 *
 * THE SWITCH INSIDE THE DOCUMENT IS THE ONLY KIND THE RELAY HOME HAS (`switchTo`): no document loads, so
 * nothing on that path reached `registry.open` and a closed row pressed on a phone started nothing at all —
 * its conversation on screen, its row under the divider still saying `closed`. Measured on the page rather
 * than argued: what the reader saw was a current row marked as `closed`, which reads as a broken page.
 *
 * SO THE PRESS ASKS THE MACHINE (`POST /session/<id>/open`), and this test is about the two halves of that:
 *
 *   ① A PRESS ON A CLOSED ROW ISSUES EXACTLY ONE CALL, and the row stops saying `closed` immediately rather
 *     than at the next nudge — the word a reader is looking at while the start happens.
 *   ② A PRESS ON A RUNNING ROW ISSUES NONE. Xiaohu's rule (2026-09-25) is that pressing a running agent must
 *     not move its row; the route is idempotent anyway, and a page that does not ask cannot be wrong.
 *   ③ THE ANSWER IS THE ROW, AND IT IS DRAWN: the session appears in the running group, above the divider,
 *     with the server's own word — not the page's guess at what a start looks like.
 *
 * MUTANT: drop the `panelOpen(id)` call from `switchTo` — the first assertion (no call at all) fails, and the
 * row keeps saying `closed`.
 * MUTANT: move `panelOpening = id` after the request — the 'opening' word is never on screen while the reader
 * waits, which is the only time it is worth anything.
 * MUTANT: drop the `!arriving.running` guard in `panelOpen` — the second assertion (no call for a running
 * row) fails.
 */
Deno.test("web: a press on a CLOSED row asks the machine to start it once, and a RUNNING one asks nothing", async () => {
  const row = (id: string, title: string, extra: Record<string, unknown> = {}) => ({
    id,
    title,
    last: "",
    path: "/work/" + id,
    created: Date.parse("2026-10-01T09:15:00Z"),
    at: Date.parse("2026-10-01T10:00:00Z"),
    turns: 2,
    open: false,
    status: "closed",
    running: false,
    ...extra,
  });
  const page = runPage({
    here: "api",
    // TWO CLOSED ROWS, not one: the word this card adds is for the row you PRESSED, and a page that said
    // `opening` on every closed row would be a different (and wrong) claim that one row cannot expose.
    workspaces: [
      row("api", "the parser", { open: true, status: "idle", running: true, rev: 4 }),
      row("notes", "the lexer", { rev: 3 }),
      row("older", "the printer", { rev: 1 }),
    ],
    // THE MACHINE'S ANSWER to the open: the same row, now running. The rev is newer, which is what makes the
    // page prefer it to the row it is holding (client/panel.js applyRow).
    open: (id) =>
      id === "notes"
        ? row("notes", "the lexer", { open: true, status: "idle", running: true, rev: 4 })
        : undefined,
  });
  await settled();
  const list = page.nodes.wslist;
  // THE PREMISE, in the panel's own terms: the running row above the divider, the closed ones below it.
  assertEquals(
    list.children.map((c) => c.className.split(" ")[0]),
    ["wsrow", "wsgap", "wsrow", "wsrow"],
    "one running row, the line, then the closed ones: " + JSON.stringify(list.children.map(textOf)),
  );
  assertStringIncludes(
    textOf(panelRowEl(list, "notes")!),
    "closed",
    "the row to be pressed says closed",
  );

  // ① THE PRESS ON THE CLOSED ROW. A plain left click on the row's own link, taken by the page exactly as a
  // browser would hand it over.
  const pressed = (id: string) => {
    const anchor = panelRowEl(list, id)!.children[0];
    let prevented = false;
    page.fire("click", {
      button: 0,
      defaultPrevented: false,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      preventDefault: () => {
        prevented = true;
      },
      target: { closest: () => anchor },
    });
    return { prevented };
  };
  const first = pressed("notes");
  assertEquals(
    first.prevented,
    true,
    "the page takes the press rather than letting the browser navigate",
  );
  assertEquals(
    page.address.map((a) => a.how),
    ["pushState"],
    "and the address moves to the session",
  );

  // THE WORD, SYNCHRONOUSLY, while the request is still out: this is the state Xiaohu saw, and the whole of
  // what the card asks for on the page's side.
  assertStringIncludes(
    textOf(panelRowEl(list, "notes")!),
    "opening",
    "the current row says it is opening, not closed: " + textOf(panelRowEl(list, "notes")!),
  );
  const dotOf = (e: El) => byTag(e, "span").find((s) => s.className.indexOf("dot") === 0)!;
  assertEquals(
    dotOf(panelRowEl(list, "notes")!).className,
    "dot opening",
    "and its dot wears the same word, not the hollow closed one",
  );
  // AND ONLY THAT ROW. A FRAME THAT REBUILDS THE OTHER CLOSED ROW is what makes this sayable at all: a
  // node the previous draw reused still carries the word it was built with, so a page that said `opening`
  // on every closed row would look correct until something redrew one. The frame below is delivered
  // synchronously — before the open's own answer comes back — so it is built while the press is still
  // opening, which is the exact state a loose `panelWord` would get wrong.
  page.nudge("sessions", { rows: [row("older", "the printer", { rev: 6 })] });
  assertStringIncludes(
    textOf(panelRowEl(list, "older")!),
    "closed",
    "the row nobody pressed still says closed: " + textOf(panelRowEl(list, "older")!),
  );
  assertEquals(
    dotOf(panelRowEl(list, "older")!).className,
    "dot closed",
    "and its dot is still hollow",
  );

  // ② AND THE CALL ARRIVED: one, for the row that said it was closed.
  await settled();
  assertEquals(page.opens, ["notes"], "one open, for the closed row, and nothing else");

  // ③ THE ANSWER IS DRAWN: the started row joins the running group — at its top, which is where a row that
  // just started belongs — the line moves down under it, and nothing else changes places.
  assertEquals(
    list.children.map((c) => c.className.split(" ")[0]),
    ["wsrow", "wsrow", "wsgap", "wsrow"],
    "the started row joins the running group and the line moves under it: " +
      JSON.stringify(list.children.map(textOf)),
  );
  assertStringIncludes(textOf(panelRowEl(list, "notes")!), "idle", "with the server's own word");
  assertEquals(
    textOf(panelRowEl(list, "notes")!).includes("opening"),
    false,
    "and not the word it was wearing while it started",
  );

  // ④ A PRESS ON A RUNNING ROW ASKS NOTHING — and the row it presses is the one already on screen, so what
  // this measures is the guard and not an absence of rows.
  const back = pressed("api");
  assertEquals(back.prevented, true, "the press is still the page's");
  await settled();
  assertEquals(
    page.opens,
    ["notes"],
    "a running row issues no open: nothing to start, nothing to ask",
  );
});

/**
 * THE PAGE ASKS FOR THE NUDGES ON THE SOCKET IT ALREADY HOLDS, and on every open of it: no second socket, no
 * new path, no new admission (`loombot/routes.ts`, the `watch` branch in the conversation socket's own
 * handler). Asking is what keeps every other reader of that socket — a client that predates this, and every
 * test that collects its frames — seeing exactly the frames it saw before.
 */
Deno.test("web: the page asks its own socket to watch, once per open", () => {
  const page = runPage({ here: "api", workspaces: [], apps: [] });
  page.openSocket();
  // AND NOTHING ELSE. The visibility report that used to ride this open is GONE from the page and from the machine
  // (card t20261028-041748-2963): which session a page is showing is told to the SERVICE WORKER, on load, on
  // `visibilitychange` and on a session switch - never to loombot, and never on a timer. A frame here would be a
  // heartbeat back, so the assertion is exact rather than a subset.
  assertEquals(
    page.sent.map((s) => JSON.parse(s).type),
    ["watch"],
    "the ask, on the socket the page already had, and no visibility report",
  );
  assertEquals(page.sockets(), 1, "and no second socket was built to carry them");
});

/**
 * **A SEND THE MACHINE TAKES IS ANSWERED, AND THE ANSWER IS THE REQUEST ECHOED BACK** (2026-10-21). The page
 * keeps its composer until this frame (`client/conversation.js` `sending`), because `wsSend` returning means
 * only that the bytes reached the socket: without an answer, the words of a message the server refused are
 * gone.
 *
 * **BOTH ANSWERS CARRY THE REQUEST'S OWN `id` BACK WHEN IT SENT ONE** (2026-10-22, card
 * t20261022-030129-84c5), and the page matches on that rather than on the words: a request with no id — an
 * older page, or an older machine — is answered exactly as it was before, with `text` and `uploads` only,
 * because the two ends are deployed separately and neither may insist the other has changed.
 *
 * MUTANT: drop the `sent` frame from the socket handler in routes.ts — the first `until` times out. Send it
 * from the `refuse` branch as well — the refused message claims to have been taken, and the last assertion
 * fails. Echo the id on `sent` but not on `refused` — the page then waits for ever on a refusal it cannot
 * place, which the id-on-a-refusal assertion below is here to catch.
 */
Deno.test("serve: a send the machine takes is answered with `sent`, and a refused one is not", async () => {
  await withServer(async (base, f) => {
    const ws = await f.open("ack");
    const sock = await authedSocket(`ws://${base}/session/${ws.id}/ws`, SCOPE);
    const answers: { type: string; text?: string; uploads?: string[]; id?: string }[] = [];
    sock.addEventListener("message", (e) => {
      const msg = JSON.parse(String(e.data));
      if (msg.type === "sent" || msg.type === "refused") answers.push(msg);
    });
    await opened(sock);
    sock.send(JSON.stringify({ type: "send", text: "TAKE-THIS" }));
    await until(
      "the machine to say it took the message",
      () => answers.some((a) => a.type === "sent"),
      () => JSON.stringify(answers),
      8000,
    );
    assertEquals(answers[0], { type: "sent", text: "TAKE-THIS", uploads: [] });

    // THE ONE IT REFUSES: an upload id nothing minted, so `pastedInput` throws before the agent hears of it.
    sock.send(JSON.stringify({ type: "send", text: "GONE", uploads: ["nowhere.png"] }));
    await until(
      "the refusal",
      () => answers.some((a) => a.type === "refused"),
      () => JSON.stringify(answers),
      8000,
    );
    const refused = answers.find((a) => a.type === "refused")!;
    assertEquals(refused.text, "GONE", "the refused message comes back, so the page can match it");
    assertEquals(refused.uploads, ["nowhere.png"]);
    assertEquals(
      answers.filter((a) => a.type === "sent" && a.text === "GONE").length,
      0,
      "and nothing said it was taken",
    );

    // THE SAME TWO ANSWERS, WITH THE PAGE'S OWN REQUEST ID ON THEM: it goes out and comes back, which is
    // what the page correlates on now.
    sock.send(JSON.stringify({ type: "send", id: "req-7", text: "WITH-AN-ID" }));
    await until(
      "the machine to take the named message",
      () => answers.some((a) => a.type === "sent" && a.text === "WITH-AN-ID"),
      () => JSON.stringify(answers),
      8000,
    );
    const named = answers.find((a) => a.type === "sent" && a.text === "WITH-AN-ID")!;
    assertEquals(named.id, "req-7", "the request's own id, back on the confirmation");

    // AND ON A REFUSAL, which is the other way the wait ends: a refusal the page cannot place would leave
    // its composer disabled until the timeout fired.
    sock.send(
      JSON.stringify({ type: "send", id: "req-8", text: "GONE-NAMED", uploads: ["nowhere.png"] }),
    );
    await until(
      "the named refusal",
      () => answers.some((a) => a.type === "refused" && a.text === "GONE-NAMED"),
      () => JSON.stringify(answers),
      8000,
    );
    const namedRefusal = answers.find((a) => a.type === "refused" && a.text === "GONE-NAMED")!;
    assertEquals(namedRefusal.id, "req-8", "and on the refusal, the same id");
    sock.close();
  });
});

Deno.test("web: the welcome is the picker's, and the session list never decides it", async () => {
  // **`HERE === "new"` IS THE ONLY CONDITION** (card t20261022-t20261023-012413-c951). The markup is in the
  // document (`shared/web_page_html.ts` #welcome, shipped `hidden`), because the edge serves ONE file at `/`,
  // `/client/` and `/s/<id>` and so cannot decide a greeting per request -- the PATH is what says this document
  // is a picker. This is the reading of the line that decides it, at both counts and on both kinds of page.
  //
  // MUTANT, confirmed to fail here (2026-10-22): `welcomeEl.hidden = false` unconditionally -- the assignment
  // that stops asking what page this is -- and the THIRD arm goes red. THE OTHER MUTANT IS PROVED ONE LEVEL
  // UP, on purpose: "show it only when there are no sessions" reads the session rows, and this line cannot see
  // them (they arrive from a fetch a tick later), so `tests/loombot_routes_test.ts` "the welcome is on the picker
  // ALWAYS" is where that edit is caught -- it fails at "with 3 sessions" when `servedPage` drops the block for
  // a machine that has rows, and passes with none.
  const rows = [
    { id: "a", title: "alpha", where: "work/alpha", status: "idle", running: true },
    { id: "b", title: "beta", where: "work/beta", status: "waiting", running: true },
    { id: "c", title: "gamma", where: "work/gamma", status: "closed" },
  ];
  const settle = () => new Promise((r) => setTimeout(r, 0));
  const none = runPage({ here: "new" });
  assertEquals(
    none.nodes.welcome.hidden,
    false,
    "the picker shows the greeting with no session at all",
  );
  const several = runPage({ here: "new", workspaces: rows });
  await settle();
  // THE PREMISE, so the arm below is a reading and not a gap: the sidebar really does hold the three sessions.
  // "Several" has to mean several, or the second arm says nothing the first one did not already say.
  const listed = several.nodes.wslist.children.length;
  assert(listed >= 3, "the sidebar lists the three sessions, not " + listed);
  assertEquals(
    several.nodes.welcome.hidden,
    false,
    "and the same page with several sessions in the sidebar: the list is not part of the question",
  );
  const conversation = runPage({ here: "20260101T000000", workspaces: rows });
  assertEquals(
    conversation.nodes.welcome.hidden,
    true,
    "and a conversation does not carry a greeting over its transcript",
  );
});

/**
 * **AN IDLE PANEL ASKS NOTHING ON ANY FRAME, AND HOLDS NO CLOCK TO ASK ON ONE** (card t20261104-065342-1355).
 *
 * THE CARD'S CLAIM, IN ITS OWN WORDS: "the panel reads its session list every ~11.5 s and that read is what
 * wakes the object ~314 times an hour, per open page, whether or not anything changed". Measured against a real
 * loombot in a real browser, an idle page asks NOTHING (see `test/browser-test/idle_panel_frames.ts`). This test
 * is the property that keeps that true, and the two ways round it are named as mutants below.
 *
 * WHAT AN HOUR OF AN IDLE PAGE IS, exactly: every frame a machine sends while nothing a person did changed
 * anything - a `state` control frame (one per transition, `loombot/routes.ts` `sendState`), a `sessions` frame
 * carrying the rows that moved (`pushClients`), this session's `apps` strip, and the words a later deploy adds
 * that this page has never heard of. One hour is sixty rounds; what a round costs is what an hour costs, and
 * no assertion here reads a wall clock.
 *
 * `reads` is the rig's own count of `GET /apis/sessions` (`tests/fixtures/loombot_page.ts`), so "asks nothing" is
 * counted rather than implied. `clock()` is the timer slot the page's own `setInterval` lands in, and it is
 * null: this page installs none, because the refresh is a frame, a link and a look - never a clock.
 *
 * MUTANTS THIS TEST EXISTS TO FAIL:
 *   - a read on every frame (`onFrame` answering a `sessions` frame with `refreshPanel(HERE)` instead of
 *     applying the rows it carries) -> sixty reads, and the assertion below names them;
 *   - a read on a clock (a page arming `setPanelTimer(setInterval(...))`, which is what the 3 s poll was before
 *     card t20261019-213042-a6d0 deleted it) -> `clock()` is no longer null, red before a frame is delivered.
 */
Deno.test("web: an idle panel asks for the session list on no frame, and holds no clock to ask on one", async () => {
  const settle = () => new Promise((r) => setTimeout(r, 0));
  const row = (extra: Record<string, unknown> = {}) => ({
    id: "api",
    label: "work/api",
    title: "work/api",
    path: "/work/api",
    status: "idle",
    open: true,
    running: true,
    last: "",
    turns: 1,
    created: Date.parse("2026-10-01T09:15:00Z"),
    at: Date.parse("2026-10-01T10:00:00Z"),
    ...extra,
  });
  const page = runPage({
    here: "api",
    workspaces: [row()],
    apps: [{ name: "viewer", player: true, viewers: 1, version: 1 }],
  });
  await settle();
  assertEquals(page.clock(), null, "this page installs NO clock of its own");
  const atLoad = page.reads.length;
  assert(
    atLoad >= 1,
    "the load's own read happened, so what follows is a delta and not an absence: " + atLoad,
  );
  assertEquals(page.nodes.wslist.children.length, 1, "the read at load drew the one row");

  let since = Date.parse("2026-10-01T10:00:00Z");
  for (let round = 0; round < 60; round++) {
    // A TRANSITION THE MACHINE ANNOUNCES, one control frame, exactly as `sendState` writes it.
    since += 1;
    page.deliver({
      peer: "state",
      session: "api",
      state: round % 2 === 0 ? "busy" : "idle",
      since: since,
    });
    // AND THE LIST MOVING: the frame carries the row, which is the whole reason the page need not ask.
    page.deliver({ event: "sessions", rows: [row({ status: round % 2 === 0 ? "idle" : "busy" })] });
    // THIS SESSION'S STRIP, whose answer is NOT carried: it costs a strip read and never a session-list one.
    page.deliver({ event: "apps" });
    // AND THE WORDS A LATER DEPLOY ADDS, which this page must ignore rather than answer with a read.
    page.deliver({ event: "something-a-later-deploy-adds" });
    page.deliver({ event: "provider" });
    await settle();
  }

  assertEquals(
    page.reads.length,
    atLoad,
    "no frame of an idle hour read the session list: " + page.reads.join(", "),
  );
  assert(
    page.nodes.wslist.children.length >= 1,
    "and the panel is still drawing a row, so the silence is silence and not a page that stopped working",
  );
  assertEquals(page.clock(), null, "and still no clock, after every frame the machine sends");
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
