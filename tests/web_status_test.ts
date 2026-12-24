// The status row and the agent card, images in a reply, and the composer's attachments: a pasted image
// and a pasted PDF, the image cap, and a refused send, over the fake DOM in `fixtures/loombot_page.ts`.
// 'registry+web: a picture lands on the machinery that made it' reaches both worlds (the registry
// projects the items and the page draws them), so it lives with the page.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { SHEET_TEXT } from "../shared/sheet_text.ts";
import { join } from "@std/path";
import { shownDir } from "../loom/shown.ts";
import { PAGE } from "../loombot/web.ts";
import { projectRich, type WebItem } from "../loombot/web_items.ts";
import {
  type Armed,
  byTag,
  fireArmed,
  pasteFiles,
  press,
  renderMd,
  runPage,
  settled,
  textOf,
} from "./fixtures/loombot_page.ts";
import { fixture, PICTURE_HIST, writeCliSession } from "./fixtures/loombot_registry.ts";
import { removeScratchAtEnd } from "./fixtures/scratch.ts";
import { minified } from "./css_rules.ts";

/**
 * A picture is rendered in the turn that MADE it, in the projection and on the page. There is one
 * render path, `projectRich`, for an open agent and a closed one alike. `machineryFor` walks a list
 * that holds an `undefined` slot for each assistant tool CALL (a line with no message of its own), so
 * its cursor, which advances by the machine item's `count` of LINES, stays on the right window.
 * Filtering `machinery` to messages fails both halves here: the picture appears on the FIRST machine
 * item and the second has none.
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
    //
    // THE PICTURE IS A KEY AND A FILE, NOT BYTES IN THE FRAME. The item carries a content-hash name, the
    // page asks the snapshot route for it, and the bytes are in `shown/` beside the conversation, where
    // `readSnapshot` finds them. All three are asserted, because "by reference" fails three ways: a data URL
    // left in the frame, a key that names no file, or a page that builds the URL from something else.
    const pic = items[4].blocks.find((b) => b.kind === "image");
    assert(pic, "the machinery carries a picture");
    assert("key" in pic, "as a KEY — a block with no key draws nothing at all");
    assertEquals(
      JSON.stringify(items).includes("iVBORw0KGgo"),
      false,
      "and not one byte of the picture is in the payload every socket is sent",
    );
    const file = join(shownDir(f.reg.conversationFile(ws)), pic.key);
    assert(Deno.statSync(file).size > 0, "the key names the file the route serves: " + file);

    const { log, deliver } = runPage({ here: "ws" });
    deliver({ type: "state", items, busy: false });
    await settled();
    assertEquals(log.children.length, 6, "one node per item");
    const shown = byTag(log.children[4], "img");
    assertEquals(shown.length, 1, "the picture is drawn in the turn that made it");
    assertEquals(
      shown[0].src,
      "/session/ws/shown/" + pic.key,
      "fetched from the snapshot route, at the key",
    );
    assertEquals(
      byTag(log.children[1], "img").length,
      0,
      "and NOT against the earlier turn, which is where the drift used to put it",
    );
  } finally {
    await f.cleanup();
  }
});
/**
 * The status line carries the CONTEXT reading, in the CLI's shape (`ctx 222k/500k`): the one number that
 * says how close a conversation is to compaction. Its WORD is the frame's `status`, which IS
 * `root.status` (routes.ts), the word the card, the panel row and the CLI all draw.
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
  // NO PERCENT: the pair carries it, and the CLI prints none either, so the two still agree.
  // THE WORD IS THE SERVER'S, DRAWN AS IT IS. A session waiting on the model says `thinking`, not
  // `running`, so the page can tell a model call from a command. MUTANT: fold `thinking` into `busy` in
  // `loombot/state.ts`, or `busy` into `running` in `client/conversation.js`, and this line reads
  // "running".
  assertEquals([status.textContent, ctxEl.textContent], ["thinking", "ctx 222k/500k"]);

  // THE PAIR THIS EXISTS FOR: a turn in flight that is RUNNING A COMMAND. The root's own word is `running` -- the
  // model is not the only thing outstanding (loom/worker/worker.ts) -- so the row must NOT say thinking, which is
  // the narrower word and would be the overclaim. The two words are now distinguishable AT ALL, which is what the
  // folding cost: this test and the one above it are the same frame with one field changed, and they must read
  // differently.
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

  // A WORD THE ROW WOULD NOT HAVE SHOWN AT ALL UNTIL NOW: the root is in its own wait(), which is not a turn in
  // flight at all (`waiting` is deliberately outside `isTurn`) -- and it is still what the root is doing, so it is
  // still the row's word. The row CLASSIFIES nothing: it draws the word it was sent.
  deliver({
    type: "state",
    items: [],
    busy: false,
    status: "waiting",
    context: 48153,
    contextLimit: 500000,
  });
  // AND `waiting` IS ITS OWN WORD ON THE ROW: a root parked in a `wait()` of its own asking is not idling
  // and not running, and the row says which. `idle` alone is the row's silence.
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
 * line. Drawn from the frame's `agents` aggregate, which loombot computes (`loombot/agent_stats.ts`).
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
  // A COMMAND-RUNNING turn, so the root's word is `running`.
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
  // makes them agree. MUTANT: drop `status` from pushFrame (routes.ts) and the row says nothing here; compose
  // it from `busy` and it says "thinking…".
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
  // THE PAGE HALF of the ended-agents cap. The cap is loombot's (agent_stats.ts, ENDED_AGENTS_SHOWN) and
  // the payload carries the number it left out; the card draws that as one row, so a capped list does not
  // read as a run that only ever had a few agents.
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
  // THE RULE IS IN THE SHELL SHEET: `#agents` and `#agentcard` are the panel top row, so the rule is in
  // panel.css with them. The claim is that the rule exists for both states, not how the space between
  // the selectors is spelled.
  assertStringIncludes(
    minified(SHEET_TEXT.panel),
    "#agents:hover#agentcard,#agents:focus-within#agentcard{display:grid;}",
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

/**
 * PICTURES, both lanes (images-attach-in-markdown-out step 4). A reply's `![alt](path)` draws its SNAPSHOT,
 * full size, from this page's own route; one without a snapshot stays the literal text it always was. A
 * TOOL-RESULT image in the machine lane draws as a folded thumbnail that expands on click.
 */
Deno.test("web images: a reply draws its snapshot from the route, an unsnapshotted one stays text", async () => {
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
  await settled();
  const imgs = byTag(log.children[0], "img");
  assertEquals(imgs.length, 1, "only the snapshotted reference is a picture");
  assertEquals(
    imgs[0].src,
    "/session/ws/shown/ab12.png",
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

Deno.test("web images: a tool-result image draws FOLDED in the machine lane and expands on click", async () => {
  const { log, deliver } = runPage({ here: "ws" });
  deliver({
    type: "state",
    items: [{
      kind: "machine",
      count: 1,
      blocks: [{ kind: "text", text: "repl_run" }, {
        kind: "image",
        key: "ab12.png",
      }],
    }],
    busy: false,
  });
  await settled();
  const [img] = byTag(log.children[0], "img");
  assert(img, "the image is drawn");
  assertEquals(
    img.src,
    "/session/ws/shown/ab12.png",
    "from the snapshot route — the frame carried the key, not the bytes",
  );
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
  // The CSS that makes the class names mean something. It is in the SHELL sheet: `.machine` is the
  // transcript lane, which belongs to the panel chrome. The page loads both sheets.
  assertStringIncludes(minified(SHEET_TEXT.panel), ".machineimg.thumb{");
  assertStringIncludes(minified(SHEET_TEXT.panel), ".machineimg.thumb.open{");
});

/**
 * A picture the machine does not have is SAID, not drawn broken. `readSnapshot` answers 404 for a key
 * it cannot read (`routes.ts`) -- a session folder replaced, a run directory swept -- and a browser's own
 * answer to a 404 in an `<img>` is a broken-image glyph with no explanation. Dropping the `img.onerror`
 * assignment in `conversation.js`, or the `!b.key` branch (a frame with `missing`), fails this.
 */
Deno.test("web images: a picture whose snapshot 404s is left as the browser's own broken glyph", async () => {
  const { log, deliver } = runPage({ here: "ws" });
  deliver({
    type: "state",
    items: [{
      kind: "machine",
      count: 1,
      blocks: [{ kind: "image", key: "ab12.png" }],
    }],
    busy: false,
  });
  await settled();
  const [img] = byTag(log.children[0], "img");
  assert(img, "the page asks for the picture first — the key exists, so it tries");
  assertEquals(img.src, "/session/ws/shown/ab12.png");

  // THE 404, as the browser reports it: the bytes are gone under a page that was told they exist. AND
  // THE PAGE SAYS NOTHING ABOUT IT: an empty box is clear enough for a picture that failed, so the <img>
  // STAYS where it is, still failing, and no note takes its place.
  img.onerror?.();
  assertEquals(
    byTag(log.children[0], "img").length,
    1,
    "the img is left where it is, showing the browser's own broken-image glyph",
  );
  assert(
    !textOf(log.children[0]).includes("a picture here is not shown"),
    "and no sentence is drawn for it",
  );
});

/**
 * AND THE OTHER HALF: a block the machine could not snapshot at all. It never gets a key, so no request is
 * made — the sentence is drawn from the frame alone, which is the cheap half of the same behaviour.
 */
Deno.test("web images: a block with no key draws nothing, and asks for nothing", async () => {
  const { log, deliver } = runPage({ here: "ws" });
  deliver({
    type: "state",
    items: [{
      kind: "machine",
      count: 1,
      blocks: [{ kind: "image", missing: "the machine could not write the snapshot" }],
    }],
    busy: false,
  });
  await settled();
  assertEquals(
    byTag(log.children[0], "img").length,
    0,
    "no request is made for a picture with no key",
  );
  // AND NOTHING IS SAID ABOUT IT EITHER: a block that names no picture draws nothing. The item's own text
  // still reads, and `missing` still travels in the frame; the page does not turn it into prose.
  assert(
    !textOf(log.children[0]).includes("could not write the snapshot"),
    "and it draws no sentence about what is not there",
  );
});

/**
 * AN IMAGE-ONLY TURN STILL HAS ITS MARKER. "» " is a ".you .inner > :first-child::before" rule and an <img> draws
 * no ::before, so a pasted picture sent with no words had no marker at all. The page puts an empty .para in
 * front of an opening image for the rule to land on; the agent lane has no marker, so it gets none.
 */
Deno.test("web images: an item that opens with an image keeps its turn marker", () => {
  const img = { kind: "image", key: "ab12.png" };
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

/**
 * PASTE: the draft holds the BYTES, and nothing is uploaded until the message is sent. A paste is a
 * `Blob` into IndexedDB, a `key` into the draft beside the words, and a thumbnail from
 * `URL.createObjectURL` of those bytes, so a refresh restores the picture without the machine. The
 * machine is told at the SEND, once per attachment, and the ids go into `frame.uploads`. A real
 * browser measures the same (`test/browser-test/upload_local.ts`).
 *
 * Mutants this fails: POSTing the file in `attachOne` (`p.uploads` not empty); storing `{id}` in
 * `saveChips` (the reload finds a pointer); drawing from `assetUrl` instead of the blob (no `blob:` src);
 * dropping `frame.uploads` from `sendFrame`; keeping the bytes after `sent` (the object URL and the
 * record survive).
 */
Deno.test("web: a pasted image is BYTES in the draft, and is uploaded only when the message is sent", async () => {
  const store = new Map<string, string>();
  // THE BYTES OUTLIVE THE LOAD too, as a browser's do: without this map a "reload" would be a page with an
  // empty IndexedDB, which is not a refresh but a cleared browser.
  const draft = new Map<string, unknown>();
  const p = runPage({ store, draft, here: "w" });
  const e = pasteFiles(p.nodes, ["shot.png"]);
  assert(e.prevented, "a paste with a file in it is the page's, not the textarea's");
  await settled();
  // **NOT ONE REQUEST**, which is the reading this whole card is about: before it, the paste itself was a POST.
  assertEquals(p.uploads, [], "a paste is not an upload: the machine is told at the SEND");
  assertEquals(p.nodes.chips.children.length, 1);
  assertEquals(p.nodes.chips.hidden, false);
  // THE DRAFT IS A KEY AND TWO WORDS, and the bytes are under that key.
  const list = JSON.parse(store.get("loom.chips.w")!);
  assertEquals(list.length, 1);
  assertEquals(list[0].id, undefined, "no pointer to a file on the machine");
  assertEquals(list[0].kind, "image");
  assertEquals(list[0].name, "shot.png");
  assertEquals(draft.size, 1, "the bytes are in the draft, in IndexedDB");
  const blob = draft.get(list[0].key) as Blob;
  assert(blob instanceof Blob, "and they are bytes: " + String(blob));
  assertEquals(blob.size, 12, "the file the paste carried, whole");
  // AND THE THUMBNAIL IS THOSE BYTES, with no fetch behind it.
  const img = byTag(p.nodes.chips, "img")[0];
  assert(img.src.startsWith("blob:rig/"), "the thumbnail is an object URL: " + img.src);
  assertEquals(p.urls.get(img.src), blob, "of exactly the bytes the draft holds");
  assertStringIncludes(
    p.nodes.chips.children[0].textContent +
      JSON.stringify(p.nodes.chips.children[0].children.map((c) => c.textContent)),
    "shot.png",
  );
  // A text-only paste is left to the textarea.
  assertEquals(pasteFiles(p.nodes, []).prevented, false);
  p.nodes.in.value = "look at this";
  (p.nodes.in as unknown as { oninput: () => void }).oninput();

  // ── THE REFRESH: a new page over the same words AND the same bytes, which is what a browser does.
  const q = runPage({ store, draft, here: "w" });
  await settled();
  assertEquals(q.nodes.in.value, "look at this", "the words came back");
  assertEquals(
    q.nodes.chips.children.length,
    1,
    "and so did the chip — from BYTES, not from a path",
  );
  // DRAWN FROM THE STORED BYTES, and the reload asked the machine for NOTHING — which is the difference
  // between a picture that survives a refresh and a chip that can only re-GET a path.
  const back = byTag(q.nodes.chips, "img")[0];
  assert(back.src.startsWith("blob:rig/"), "an object URL of the stored bytes: " + back.src);
  assertEquals(back.src === img.src, false, "a fresh URL for this load, not the last page's");
  assertEquals(q.urls.get(back.src), blob, "over the very blob the first page kept");
  assertEquals(q.uploads, [], "and nothing was asked of the machine to draw it");
  // THE BYTES ARE NOT IN localStorage, which is the quota argument for IndexedDB (`client/draft.js`) and the
  // reason a few megabytes cannot break the panel's own session.
  assert(
    !JSON.stringify([...store.values()]).includes("base64") &&
      store.get("loom.chips.w")!.length < 200,
    "the draft holds a key, not bytes: " + store.get("loom.chips.w"),
  );
  // The budget is the SERVER's (`--max-inline-imgs` in the state frame), not a number the page assumes.
  // MUTANT: drop the page's `maxImages = msg.maxImages` — the second image attaches.
  q.deliver({ type: "state", items: [], queued: [], maxImages: 1 });
  pasteFiles(q.nodes, ["second.png"]);
  await settled();
  assertEquals(q.nodes.chips.children.length, 1, "a restored chip counts against the budget");
  assertStringIncludes(q.nodes.composermsg.textContent, "--max-inline-imgs 1");

  press(q.nodes, "Enter");
  // THE UPLOAD IS PART OF THE SEND NOW, so the frame waits for it: this is the one place a send is not in the
  // same tick as the keypress, and `settled` is what a real round trip would have taken.
  await settled();
  assertEquals(q.uploads, ["shot.png"], "the POST happens at the SEND, one per attachment");
  const chipFrame = JSON.parse(q.sent.at(-1)!);
  assertEquals(
    { type: chipFrame.type, text: chipFrame.text, uploads: chipFrame.uploads },
    { type: "send", text: "look at this", uploads: ["up1.png"] },
    "the words and the ids of what just went up ride one frame",
  );
  assertEquals(typeof chipFrame.id, "string", "and it names itself, so the answer can be its own");
  // THE CHIP LEAVES ON THE MACHINE'S WORD, NOT ON THE SOCKET'S: until the server says it has taken the
  // message, the chip is still the person's, so a refusal does not find the pictures gone with the
  // words. `sent` echoes the request back, and that echo is the correlation.
  assertEquals(q.nodes.chips.children.length, 1, "unconfirmed: the chip is still in the composer");
  assert(store.get("loom.chips.w") !== undefined, "and still in the draft");
  q.deliver({ type: "sent", text: "look at this", uploads: ["up1.png"] });
  assertEquals(q.nodes.chips.children.length, 0, "taken: the chip leaves the composer");
  assertEquals(store.get("loom.chips.w"), undefined, "and the draft");
  assertEquals(store.get("loom.draft.w"), undefined, "with the words it carried");
  await settled();
  assertEquals(
    draft.size,
    0,
    "AND THE BYTES GO: the machine holds the picture now, and `sent` is the frame",
  );
});

/**
 * THE PICKER AT `/` PASTES: `/` is the session document with no session in it, so it does what the test
 * above asserts of a conversation -- a chip, a key in the draft, and not one request. Serving a separate
 * page at `/` with no `#chips` element fails every assertion below at once.
 */
Deno.test("web: the PICKER at `/` pastes a picture — a chip, a draft entry, and not one request", async () => {
  const store = new Map<string, string>();
  const draft = new Map<string, unknown>();
  const p = runPage({ store, draft, path: "/" });
  assertEquals(p.page.here, "new", "/ is the picker: no session id in the address");
  const e = pasteFiles(p.nodes, ["shot.png"]);
  assert(e.prevented, "a paste with a file in it is the page's, not the textarea's");
  await settled();
  // NOT ONE REQUEST, exactly as on a conversation: the machine is told at the SEND, and the send needs a
  // session id that does not exist yet -- which is what the `hold` path of the first message is for.
  assertEquals(p.uploads, [], "a paste is not an upload");
  assertEquals(p.nodes.chips.children.length, 1);
  assertEquals(p.nodes.chips.hidden, false);
  // A KEY AND TWO WORDS IN THE PICKER'S OWN SLOT, `loom.chips.new`, and the bytes under that key.
  const list = JSON.parse(store.get("loom.chips.new")!);
  assertEquals(list.length, 1);
  assertEquals(list[0].id, undefined, "no pointer to a file on the machine");
  assertEquals(list[0].kind, "image");
  assertEquals(list[0].name, "shot.png");
  assertEquals(draft.size, 1, "the bytes are in the draft, in IndexedDB");
  const blob = draft.get(list[0].key) as Blob;
  assert(blob instanceof Blob, "and they are bytes: " + String(blob));
  assertEquals(blob.size, 12, "the file the paste carried, whole");
  // AND THE THUMBNAIL IS THOSE BYTES, drawn with no fetch behind it.
  const img = byTag(p.nodes.chips, "img")[0];
  assert(img.src.startsWith("blob:rig/"), "the thumbnail is an object URL: " + img.src);
  assertEquals(p.urls.get(img.src), blob, "of exactly the bytes the draft holds");
});

/**
 * THE FIRST MESSAGE WITH A PICTURE, ON `/`. A picture cannot be uploaded before its session exists, so
 * the press creates the row and NOTHING ELSE (`hold`), uploads under its id, then sends words and
 * pictures as ONE ordinary message (`startWithPictures` in `client/conversation.js`). Dropping `hold`
 * from the request lets the machine deliver the words before the ids come back; the first assertion
 * fails.
 */
Deno.test("web: a first message with a picture asks for the ROW first, then uploads, then sends both", async () => {
  const store = new Map<string, string>();
  const draft = new Map<string, unknown>();
  const p = runPage({
    store,
    draft,
    path: "/",
    started: { ok: true, id: "20261022T210000", held: true },
  });
  pasteFiles(p.nodes, ["shot.png"]);
  await settled();
  p.nodes.in.value = "look at this";
  p.nodes.in.oninput!();
  press(p.nodes, "Enter");
  await settled();
  // ONE REQUEST, AND IT ASKS FOR THE ROW AND NOTHING MORE: no text delivered, no picture anywhere yet.
  assertEquals(p.starts, [{ text: "look at this", hold: true }]);
  // THE UPLOAD NAMES THE SESSION THE ROW GAVE IT -- the machine's own address, not `/client/upload`,
  // which the machine answers 404 for.
  assertEquals(p.uploads, ["shot.png"]);
  // AND THE MESSAGE IS HELD AS TEXT AND IDS, in sessionStorage, for the page that opens next to send.
  const held = JSON.parse(store.get("loom.first.20261022T210000")!);
  assertEquals(held.text, "look at this");
  assertEquals(held.uploads.length, 1, "one id, not the bytes: " + JSON.stringify(held.uploads));
  assert(
    !JSON.stringify(held).includes("data:"),
    "nothing about the picture is in the stored message",
  );
});

/**
 * A machine that does not know `hold` answers `{ok, id}` with no `held`, having already delivered the
 * text itself. The pictures cannot join a message that has gone, so they go to the composer of the
 * session this page is moving to (`handOver`), where one Enter sends them. Deleting the `!made.held`
 * branch fails this on `p.uploads`: the page would upload against a message it cannot change.
 */
Deno.test("web: an OLDER machine that answers without `held` gets the pictures in the session's COMPOSER", async () => {
  const store = new Map<string, string>();
  const draft = new Map<string, unknown>();
  // NO `held` IN THE ANSWER: a machine from before this card, which delivered the words as it always had.
  const p = runPage({ store, draft, path: "/", started: { ok: true, id: "20261022T210001" } });
  pasteFiles(p.nodes, ["shot.png"]);
  await settled();
  p.nodes.in.value = "look at this";
  p.nodes.in.oninput!();
  press(p.nodes, "Enter");
  await settled();
  assertEquals(p.starts, [{ text: "look at this", hold: true }], "the page still ASKS for the row");
  assertEquals(p.uploads, ["shot.png"], "and still uploads, so nothing is lost");
  // THE FALLBACK: the chips are written into THAT SESSION's composer key, by ID.
  const carried = JSON.parse(store.get("loom.chips.20261022T210001")!);
  assertEquals(carried.length, 1);
  assert(carried[0].id, "an id the machine already has: " + JSON.stringify(carried[0]));
  // AND NOT HELD AS A FIRST MESSAGE, because there is nothing left to hold: the words are the agent's already.
  assertEquals(store.has("loom.first.20261022T210001"), false);
});

/**
 * The refusals are WORDS IN THE COMPOSER. The COUNT cap is refused at the paste (this page's own
 * arithmetic). The SIZE and the TYPE are refused at the SEND, because a paste is bytes in this browser
 * and only the machine can judge them: it answers the upload with its own sentence and `send` says it
 * under the composer. A `refused` send comes back into the composer WHOLE, bytes and all, so the person
 * may press send again.
 *
 * Mutants this fails: `if (!r.ok) return;` in `uploadChips`; `> maxImages` for `>=` (a fifth chip); the
 * `refused` branch removed from onFrame; `forgetBytes` in the refusal; a chip's remove button doing
 * nothing.
 */
Deno.test("web: the count cap is refused at the paste, the machine's refusal at the send, and a refused send comes back whole", async () => {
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
  // A FILE THE MACHINE WILL NOT TAKE IS STILL A PASTE SOMEBODY MADE: it becomes a chip (nothing has been asked,
  // and nothing could be), and the machine says its own words when the message goes.
  pasteFiles(p.nodes, ["notes.txt"]);
  await settled();
  assertEquals(
    p.nodes.chips.children.length,
    1,
    "the paste is kept: there is no server here to refuse it",
  );
  assertEquals(p.uploads, [], "and nothing was uploaded to find out");
  assertEquals(p.nodes.composermsg.hidden, true, "the pasting person has nothing to be told yet");

  pasteFiles(p.nodes, ["a.png", "b.png", "c.png"]);
  await settled();
  assertEquals(
    p.nodes.chips.children.length,
    4,
    "four attach, the text file counting against the cap",
  );
  pasteFiles(p.nodes, ["e.png"]);
  await settled();
  assertEquals(p.uploads, [], "and the fifth is refused here, without asking anybody");
  // THE FILE, and a message about it: which sentence carries the refusal is copy.
  assertStringIncludes(p.nodes.composermsg.textContent, "e.png");
  assertStringIncludes(p.nodes.composermsg.textContent, "--max-inline-imgs 4");

  // THE MACHINE REFUSES THE ONE IT WAS GIVEN AT THE SEND, in its own words, and the chip and its bytes stay.
  press(p.nodes, "Enter");
  await settled();
  assertEquals(p.uploads, ["notes.txt"], "the send is what asks the machine");
  assertEquals(
    p.nodes.chips.children.length,
    4,
    "nothing left the composer: the message did not go",
  );
  assertEquals(p.bytes.size, 4, "and every picture is still here to try again");
  assertStringIncludes(p.nodes.composermsg.textContent, "notes.txt");
  // A chip is removable before send, and its bytes go with it.
  const x = p.nodes.chips.children[0].children.at(-1) as unknown as { onclick: () => void };
  x.onclick();
  await settled();
  assertEquals(p.nodes.chips.children.length, 3);
  assertEquals(p.bytes.size, 3, "a removed chip takes its bytes with it");

  p.nodes.in.value = "three of them";
  press(p.nodes, "Enter");
  await settled();
  // NOTHING HAS LEFT THE COMPOSER YET: a send is unconfirmed until the server answers it.
  assertEquals(p.nodes.chips.children.length, 3);
  const ids = JSON.parse(p.sent.at(-1)!).uploads;
  assertEquals(ids.length, 3, "three pictures went up, and their ids are what the frame carries");
  const bytesBefore = p.bytes.size;
  const uploadsBefore = p.uploads.length;
  // The server refuses (say the run ended under the uploads): nothing reached the agent, so the words and the
  // chips stay exactly where they are and the reason is said beside them — AND SO DO THE BYTES, because the
  // next press would otherwise have nothing to upload.
  p.deliver({
    type: "refused",
    error: "a pasted file is gone — paste it again",
    text: "three of them",
    uploads: ids,
  });
  assertEquals(p.nodes.in.value, "three of them");
  assertEquals(p.nodes.chips.children.length, 3, "the chips never left");
  assertEquals(p.bytes.size, bytesBefore, "and neither did their bytes");
  assertStringIncludes(p.nodes.composermsg.textContent, "is gone");
  // AND THE NEXT PRESS SENDS THEM AGAIN, REUSING WHAT ALREADY WENT UP: the ids are kept on the chips, so a
  // person who presses send twice does not wait for the same megabytes a second time.
  press(p.nodes, "Enter");
  await settled();
  assertEquals(p.uploads.length, uploadsBefore, "no second upload of the same bytes");
  assertEquals(JSON.parse(p.sent.at(-1)!).uploads, ids, "the same ids go in the frame");
});

/**
 * An upload answer the page cannot read (the route throwing a bare 500 in text, an edge's error page, a
 * text 404) says what is known in words and names no code; a link that fails names itself; and the
 * chip stays either way, with its × and its bytes, because the next press is the retry. Mutants this
 * fails: a "(why=...)" code on the person's line; a fallback that names no attachment; `forgetBytes` in
 * the upload's catch.
 */
Deno.test("web: an upload answer this page cannot read, and one that never arrives, are refused WITH a reason and the chip stays", async () => {
  // THE ANSWER THAT IS NOT A REFUSAL THIS PAGE CAN READ: the shape a bare 500 or an edge's 502 page takes.
  {
    const p = runPage({
      store: new Map<string, string>(),
      here: "w",
      uploadText: "<html>502 Bad Gateway</html>",
      uploadStatus: 502,
    });
    p.deliver({ type: "state", items: [], queued: [], maxImages: 4 });
    pasteFiles(p.nodes, ["image.png"]);
    await settled();
    p.nodes.in.value = "look at this";
    press(p.nodes, "Enter");
    await settled();
    assertStringIncludes(
      p.nodes.composermsg.textContent,
      "image.png did not get a readable answer from the machine",
    );
    assertEquals(
      String(p.nodes.composermsg.textContent).includes("(why="),
      false,
      "an internal reason code is on the line a person reads: " + p.nodes.composermsg.textContent,
    );
    assertEquals(
      String(p.nodes.composermsg.textContent).includes("(HTTP "),
      false,
      "the status number is on the line a person reads: " + p.nodes.composermsg.textContent,
    );
    assertEquals(p.nodes.chips.children.length, 1, "the chip stays: the next press is the retry");
    assertEquals(p.bytes.size, 1, "and its bytes are still here");
    // AND THE × STILL WORKS: a person who gives up removes the chip, bytes and all.
    const x = p.nodes.chips.children[0].children.at(-1) as unknown as { onclick: () => void };
    x.onclick();
    await settled();
    assertEquals(p.nodes.chips.children.length, 0);
    assertEquals(p.bytes.size, 0, "a removed chip takes its bytes with it");
  }
  // THE LINK FAILING: the fetch itself throws, and the refusal names the attachment and the branch
  // instead of leaving the browser's "Failed to fetch" to stand alone.
  {
    const p = runPage({
      store: new Map<string, string>(),
      here: "w",
      uploadThrows: () => "Failed to fetch",
    });
    p.deliver({ type: "state", items: [], queued: [], maxImages: 4 });
    pasteFiles(p.nodes, ["image.png"]);
    await settled();
    p.nodes.in.value = "look at this";
    press(p.nodes, "Enter");
    await settled();
    assertStringIncludes(
      p.nodes.composermsg.textContent,
      "image.png did not reach the machine -- Failed to fetch",
    );
    assertEquals(
      String(p.nodes.composermsg.textContent).includes("(why="),
      false,
      "an internal reason code is on the line a person reads: " + p.nodes.composermsg.textContent,
    );
    assertEquals(p.nodes.chips.children.length, 1, "the chip stays here too");
  }
});

/**
 * An upload that meets the guard's 401. The same `POST /session/<id>/upload` answers `200` against a
 * live session cookie and `401 text/plain` against one that is gone, with nothing staged. That is an
 * ordinary state: a session expires fifteen minutes after it was minted (`sessions.ts`
 * `SESSION_TTL_MS`; `verify` never extends it) and the table lives in memory, so a restart expires
 * every page, and on a phone that has been away the press after unlocking is the FIRST request out.
 *
 * Every other request goes through `panel.js` `authedFetch` ("a 401 is a session that has run out: sign
 * in again and ask once more"); the upload goes through `platform.machineFetch`, so it handles the 401
 * itself. With a device key the 401 becomes a renewal and a second ask (one chip, no sentence); without
 * one the machine's own words are quoted.
 *
 * Mutants this fails: `uploadFetch` returning the 401 instead of asking again; reading `json()` only
 * (the machine's words lost); a renewal not followed by a retry.
 */
Deno.test("web: an upload that meets the guard's 401 is signed in again and asked once more - and says the machine's words when it cannot be", async () => {
  // ① THE BROWSER HAS A DEVICE KEY: the 401 is a session that ran out, not a refusal.
  {
    const key = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign", "verify"],
    );
    const p = runPage({
      store: new Map<string, string>(),
      here: "w",
      uploadStale: 1,
      device: { id: "aa65045a", key: key.privateKey },
    });
    p.deliver({ type: "state", items: [], queued: [], maxImages: 4 });
    pasteFiles(p.nodes, ["image.png"]);
    await settled();
    p.nodes.in.value = "look at this";
    press(p.nodes, "Enter");
    await settled();
    assertEquals(p.renewals, ["challenge", "session"], "the door signed this browser in again");
    assertEquals(p.uploads.length, 2, "and the upload was asked ONCE more");
    const frame = JSON.parse(p.sent.at(-1)!) as unknown as { uploads: string[] };
    const ids = frame.uploads;
    assertEquals(ids, ["up2.png"], "the SECOND attempt's chip is what the frame carries");
    assertEquals(
      String(p.nodes.composermsg.textContent).includes("did not"),
      false,
      "nothing was refused, so nothing is said",
    );
    // AND THE SEND IS ORDINARY FROM THERE: the server's own confirmation takes the chip, which is what a
    // message with a picture does on any other day.
    p.deliver({ type: "sent", text: "look at this", uploads: ids });
    await settled();
    assertEquals(p.nodes.chips.children.length, 0, "the chip went with the confirmed message");
  }
  // ② NO DEVICE KEY, SO NOTHING TO RENEW: what the machine said is what the person reads.
  {
    const p = runPage({ store: new Map<string, string>(), here: "w", uploadStale: 1 });
    p.deliver({ type: "state", items: [], queued: [], maxImages: 4 });
    pasteFiles(p.nodes, ["image.png"]);
    await settled();
    p.nodes.in.value = "look at this";
    press(p.nodes, "Enter");
    await settled();
    assertEquals(p.renewals, [], "the door was never asked: there is no key in this browser");
    assertEquals(p.uploads.length, 1, "and one attempt is all there was to make");
    assertEquals(
      String(p.nodes.composermsg.textContent).includes("(HTTP "),
      false,
      "the status number is on the line a person reads: " + p.nodes.composermsg.textContent,
    );
    assertStringIncludes(p.nodes.composermsg.textContent, "401 unauthorized");
    assertEquals(
      String(p.nodes.composermsg.textContent).includes("(why="),
      false,
      "an internal reason code is on the line a person reads: " + p.nodes.composermsg.textContent,
    );
    assertEquals(
      String(p.nodes.composermsg.textContent).includes("(HTTP "),
      false,
      "the status number is on the line a person reads: " + p.nodes.composermsg.textContent,
    );
    assertEquals(p.nodes.chips.children.length, 1, "the chip stays: the next press is the retry");
  }
});

Deno.test("web: a refused send WITHOUT attachments brings back its words and no earlier message's chips", async () => {
  // A send that cannot reach the agent comes back as `refused` whatever stopped it (routes.ts), not only
  // for pasted files, and a refused text-only send must not bring back the pictures of an earlier
  // message that has already gone (`lastSent` is set only by a send WITH chips).
  //
  // The composer keeps an unconfirmed message, so a second Enter while the first is in flight is refused
  // here (send()'s `sending` guard, asserted in the composer test below). So the first message is
  // CONFIRMED first (which clears the chip it carried) and the words-only message after it is the one
  // that comes back.
  const p = runPage({ here: "w", upload: () => undefined as unknown as Record<string, unknown> });
  p.deliver({ type: "state", items: [], queued: [], maxImages: 4 });
  pasteFiles(p.nodes, ["a.png"]);
  await settled();
  p.nodes.in.value = "with a picture";
  press(p.nodes, "Enter");
  // THE PICTURE'S BYTES GO UP FIRST, so the frame is one turn behind the keypress.
  await settled();
  p.deliver({
    type: "sent",
    text: "with a picture",
    uploads: [JSON.parse(p.sent.at(-1)!).uploads[0]],
  });
  await settled();
  assertEquals(
    p.nodes.chips.children.length,
    0,
    "the picture went with the message that was taken",
  );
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
 * THE COMPOSER IS DISABLED WHILE A MESSAGE IS IN FLIGHT, AND KEEPS ITS TEXT until the message has been
 * taken.
 *
 * THE CONFIRMATION IS MATCHED BY THE REQUEST ID the page mints and the server echoes (`answersOurSend`):
 * two copies of one message are one string, so the words cannot correlate. An answer with somebody
 * else's id is not this message's; an answer with NO id (a loombot older than the page, which the edge
 * client can meet because it is deployed separately) is still matched on the words.
 *
 * Mutants this fails: `inp.value = ""` in send() (the box empties before the ack); the `sending` guard
 * dropped (a second frame on the wire); the box left ENABLED in flight; matching on `msg.text` instead
 * of the id (the foreign-id echo clears the box); `setComposerBusy(false)` dropped from the sent branch.
 */
Deno.test("web: the composer is disabled in flight and keeps its words; the machine's id clears it", () => {
  const p = runPage({ here: "w" });
  p.deliver({ type: "state", items: [], queued: [], maxImages: 4 });
  const sends = () => p.sent.map((s) => JSON.parse(s)).filter((f) => f.type === "send");
  p.nodes.in.value = "the words";
  p.nodes.in.oninput!();
  // THE CARET IS IN THE BOX, as it is when a person presses Enter in it — which is what makes "the caret
  // comes back" a question with an answer rather than a coincidence.
  p.nodes.in.focus();
  press(p.nodes, "Enter");

  const frame = sends().at(-1)!;
  assertEquals(sends().length, 1);
  assertEquals(frame.text, "the words");
  assertEquals(typeof frame.id, "string", "the page mints a request id and puts it on the wire");
  assert(frame.id !== "", "and it is not empty");
  assertEquals(p.nodes.in.value, "the words", "the box KEEPS them until the machine answers");
  assertEquals(p.nodes.in.disabled, true, "and the composer is UNAVAILABLE while it waits");
  assertEquals(p.nodes.composermsg.hidden, true, "with nothing said about the network");
  assertEquals(p.store.get("loom.draft.w"), "the words", "and the draft still holds them");

  // A SECOND PRESS: nothing reaches the socket, and nothing is said. In a browser it cannot even arrive —
  // a disabled textarea takes no keydown, and Enter is this page's only send control — so the guard in
  // send() is what this half pins.
  press(p.nodes, "Enter");
  assertEquals(sends().length, 1, "nothing else reached the socket");
  assertEquals(p.nodes.in.value, "the words", "and the words are where they were");
  assertEquals(p.nodes.composermsg.hidden, true, "no sentence about the wait");

  // AN ANSWER WITH ANOTHER ID IS NOT THIS MESSAGE'S, even carrying these very words: that is the whole
  // point of an id, and the echo below deliberately says exactly what was sent.
  p.deliver({ type: "sent", id: "not-this-one", text: "the words", uploads: [] });
  assertEquals(p.nodes.in.value, "the words", "an echo with another id is ignored");
  assertEquals(p.nodes.in.disabled, true, "and the composer is still waiting");

  // AN OLD DAEMON'S ECHO HAS NO ID AT ALL, and that is still this message's — matched on the words, the way
  // every page matched before the id existed.
  p.deliver({ type: "sent", text: "the words", uploads: [] });
  assertEquals(p.nodes.in.value, "", "the box clears on the confirmation");
  assertEquals(p.nodes.in.disabled, false, "and the composer takes the next message");
  assertEquals(p.store.get("loom.draft.w"), undefined, "with nothing left as a draft");
  assertEquals(p.nodes.composermsg.hidden, true, "and nothing said");
  assertEquals(
    p.focused.at(-1),
    p.nodes.in,
    "and the caret is back in the box it was taken out of",
  );

  // A REFUSAL KEEPS THE WORDS, says why, and hands the composer back for the next one.
  p.nodes.in.value = "refused words";
  press(p.nodes, "Enter");
  assertEquals(p.nodes.in.disabled, true, "in flight again");
  p.deliver({
    type: "refused",
    id: sends().at(-1)!.id,
    error: "no such workspace: w",
    text: "refused words",
    uploads: [],
  });
  assertEquals(p.nodes.in.value, "refused words", "a refused message keeps its words");
  assertEquals(p.nodes.in.disabled, false, "and hands the composer straight back");
  assertStringIncludes(p.nodes.composermsg.textContent, "no such workspace");
  p.nodes.in.value = "next try";
  press(p.nodes, "Enter");
  const next = sends().at(-1)!;
  assertEquals(next.text, "next try", "the composer takes the next one");
  assertEquals(next.id === frame.id, false, "with an id of its own");
});

/**
 * THE WAIT HAS TO END SOMEWHERE, and a socket's death is the only thing that can end it with no answer
 * (client/conversation.js `onClose`). A frame that HAD left this page is put back on the wire under the
 * id it already has, and the page keeps waiting: a close does not say whether the machine got it, only
 * that the socket that could have answered is gone. `loombot/routes.ts` `alreadySent` makes the repeat
 * harmless, and a fresh id would be a duplicate. A frame still in the page's QUEUE is the opposite act:
 * `onOpen` is already carrying it, so nothing is put back.
 */
Deno.test("web: a socket that dies puts the frame that had gone back under its own id, and leaves the queued one alone", async () => {
  const timers: (() => void)[] = [];
  const p = runPage({ here: "w", timers });
  p.deliver({ type: "state", items: [], queued: [], maxImages: 4 });
  const sends = () => p.sent.map((s) => JSON.parse(s)).filter((f) => f.type === "send");
  p.nodes.in.value = "gone with the socket";
  press(p.nodes, "Enter");
  assertEquals(sends().length, 1, "it left on the open socket");
  assertEquals(p.nodes.in.disabled, true, "and the composer waits with it");
  p.closeSocket();
  await settled();
  // THE MESSAGE IS STILL THE PAGE'S: the id it minted is the ack `answersOurSend` is waiting for, and the
  // one the machine dedupes by, so neither the id nor the box is given up here.
  assertEquals(p.nodes.in.disabled, true, "a dead socket does NOT hand the composer back");
  press(p.nodes, "Enter");
  assertEquals(sends().length, 1, "so the next press sends nothing and mints no second id");
  assertEquals(p.nodes.in.value, "gone with the socket", "and the words never left the box");
  // THE SOCKET COMES BACK: the frame that had gone goes out again, under the id it already had.
  p.openSocket();
  assertEquals(sends().length, 2, "the frame that had gone was put back on the open");
  assertEquals(sends()[1].id, sends()[0].id, "with the SAME id - one press, one message");
  assertEquals(p.nodes.in.disabled, true, "and its one answer is still owed");
  press(p.nodes, "Enter");
  assertEquals(sends().length, 2, "still one message in flight, so nothing else goes out");
  p.deliver({ type: "sent", id: sends()[0].id, text: "gone with the socket", uploads: [] });
  await settled();
  assertEquals(p.nodes.in.value, "", "the one answer empties the composer");
  assertEquals(p.nodes.in.disabled, false, "and hands it back");

  // THE OTHER HALF: a frame that never left is never put back. It is in `pending`; the open carries it.
  p.closeSocket();
  await settled();
  p.nodes.in.value = "still queued";
  press(p.nodes, "Enter");
  assertEquals(
    sends().length,
    2,
    "a closed socket is handed nothing: the frame waits in the queue",
  );
  p.openSocket();
  assertEquals(sends().length, 3, "the open flushes it - ONCE");
  assertEquals(
    sends()[2].text,
    "still queued",
    "and the frame it carries is the one that was waiting",
  );
});

/**
 * NOTHING IN THIS STATE MACHINE MAY WAIT FOR EVER. A link that goes silent (a suspended phone, a tunnel
 * peer gone without a close frame, a NAT that dropped the flow) leaves the socket OPEN from the page's
 * side: `send()` succeeds and no answer ever comes. So a send not acknowledged FAILS: visibly, with its
 * words still in the box, and with the composer handed back.
 *
 * TWO CLOCKS, BOTH ARMED AT THE PRESS. `SEND_DEADLINE_MS` (4 000) does not give up; it ASKS the link
 * (`linkIsDead`, then `probeLink`). `SEND_CEILING_MS` (15 000, from the Enter) ends in the sentence. On
 * this home the link is always a link (`client/platform.js`), so nothing is re-sent or re-dialled; this
 * pins the SHAPE: the two numbers, armed together, nothing armed by asking, the sentence once, and
 * never a second copy of the message.
 *
 * A clock from an earlier send cannot disturb a later message: each callback carries the id it was
 * armed for and does nothing unless that id is still in flight, so the guard is the cancellation and
 * there is no `clearTimeout`. Dropping the id check makes the stale pair fired below speak for the
 * second message.
 */
Deno.test("web: a send the machine never answers fails visibly and gives the composer back", () => {
  const timers: Armed[] = [];
  const clock = { at: 0 };
  const p = runPage({ here: "w", timers, clock });
  p.deliver({ type: "state", items: [], queued: [], maxImages: 4 });
  const sends = () => p.sent.map((s) => JSON.parse(s)).filter((f) => f.type === "send");

  // THE FIRST SEND IS ANSWERED NORMALLY, and leaves its two clocks behind it, unfired.
  p.nodes.in.value = "answered";
  press(p.nodes, "Enter");
  p.deliver({ type: "sent", id: sends().at(-1)!.id, text: "answered", uploads: [] });
  assertEquals(sends().length, 1);
  assertEquals(
    timers.map((t) => t.ms),
    [4000, 15000],
    "the press armed the deadline, then the ceiling",
  );

  // THE SECOND SEND'S LINK GOES SILENT: nothing is delivered, and nothing closes.
  p.nodes.in.value = "no answer";
  p.nodes.in.focus();
  press(p.nodes, "Enter");
  assertEquals(p.nodes.in.disabled, true, "waiting");
  assertEquals(timers.length, 4, "and its own two clocks armed");

  // THE FIRST SEND'S CLOCKS FIRE LATE — its deadline AND its ceiling: neither is this message's, and both
  // must do nothing. The ceiling is the one that matters, because it is the one that speaks.
  timers[0]();
  timers[1]();
  assertEquals(
    p.nodes.in.disabled,
    true,
    "a stale clock cannot hand back a composer that is still waiting",
  );
  assertEquals(p.nodes.in.value, "no answer", "nor touch the words");
  assertEquals(
    p.nodes.composermsg.textContent,
    "",
    "and an answered press's ceiling does not speak for the next one",
  );

  // THIS MESSAGE'S DEADLINE FIRES: the page ASKS about the link and says nothing yet (card c1de). The
  // machine's silence has not been called a failure - that is what the ceiling is for.
  fireArmed(timers, 4000);
  assertEquals(
    p.nodes.in.disabled,
    true,
    "the composer stays with the message while the link is asked",
  );
  assertEquals(p.nodes.in.value, "no answer", "and the words stay where they are");
  assertEquals(
    p.nodes.composermsg.textContent,
    "",
    "nothing is said until the whole ceiling has been spent",
  );
  // AND ASKING ARMS NOTHING: the ceiling was armed at the press, which is what makes it a ceiling.
  assertEquals(timers.length, 4, "the deadline armed no second wait");
  fireArmed(timers, 15000);
  assertEquals(p.nodes.in.disabled, false, "the composer comes back");
  assertEquals(p.nodes.in.value, "no answer", "with the words still in it");
  assert(
    p.nodes.composermsg.textContent.trim() !== "",
    "the composer said the send went nowhere",
  );
  assertEquals(p.store.get("loom.draft.w"), "no answer", "and the draft is untouched");
  assertEquals(
    sends().length,
    2,
    "and nothing was sent twice: the link answered, the machine is slow",
  );

  // AND THE NEXT ENTER SENDS THEM AGAIN.
  press(p.nodes, "Enter");
  assertEquals(sends().length, 3, "the message the machine never took goes out again");
  assertEquals(sends().at(-1)!.text, "no answer");
  assertEquals(p.nodes.in.disabled, true, "and it is in flight again");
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
 * The frame's refusal count is NOT drawn on the row. A refusal is read where it happens: one line on
 * loombot's log per refusal, naming the door and why (`loombot/admissions.ts`, pinned end to end in
 * `app_page_token_test.ts`). The count still crosses in the frame (`routes.ts`) as a NUMBER -- what
 * reaches a browser cannot be a copy of anything secret -- and NOTHING DRAWS IT. Giving the row an
 * element for it, or reading `msg.refusals` in client/conversation.js, fails this.
 */
Deno.test("web status: the refusal count the frame carries is NOT drawn on the row", () => {
  const { deliver, nodes } = runPage();
  // NO ELEMENT FOR IT: the row is word, count, reading (web_page_html.ts), so there is nothing the page
  // could draw a refusal count into anywhere on it.
  assert(!("refusals" in nodes), "the row has no refusals part: " + Object.keys(nodes).join(","));
  const frame = (extra: Record<string, unknown>) => ({
    type: "state",
    items: [],
    busy: false,
    status: "running",
    context: 48153,
    contextLimit: 500000,
    ...extra,
  });
  const parts = () => [nodes.status.textContent, nodes.ctx.textContent];
  deliver(frame({}));
  const without = parts();
  // THE SAME FRAME WITH A COUNT DRAWS NOTHING ELSE: a part that is gone cannot be filled or emptied.
  deliver(frame({ refusals: 3 }));
  assertEquals(parts(), without, "a refusal count in the frame draws nothing on the row");
  assertEquals(without, ["running", "ctx 48.2k/500k"], "the row's word and its reading, unchanged");
});

/**
 * THE MODEL IS ONE LINE FOR THE SESSION, NOT ONE PER AGENT. The choice is resolved once per SESSION
 * (`loombot/serve.ts` sessionOptionsFor) and every agent of a run shares it, so a line per row would
 * imply the rows could differ. It sits directly ABOVE the compaction line, a cache-hit rate, which is a
 * fact about a model and its provider. Moving the append inside the loop over `ag.agents` (three model
 * lines) or below the compaction line fails this.
 */
Deno.test("web: the agent card names the session model ONCE, above the cache-hit line it explains", () => {
  const { deliver, nodes } = runPage();
  const agents = {
    live: 3,
    agents: [
      { name: "root", status: "running", ended: false, cache: 0.8, root: true },
      { name: "kid", status: "running", ended: false, cache: null },
      { name: "old-kid", status: "stopped", ended: true, cache: 0.304 },
    ],
    compaction: { count: 3, cache: 0.714 },
  };
  deliver({
    type: "state",
    items: [],
    busy: false,
    status: "running",
    agents,
    model: "deepseek:deepseek-ai/DeepSeek-V3",
  });
  const lines = nodes.agentcard.children.map(textOf);
  const modelLines = lines.filter((s) => s.startsWith("model: "));
  assertEquals(modelLines.length, 1, "one line for the whole session, however many agents it has");
  assertEquals(modelLines[0], "model: deepseek:deepseek-ai/DeepSeek-V3");
  assertEquals(
    lines.indexOf(modelLines[0]) + 1,
    lines.findIndex((s) => s.startsWith("compaction:")),
    "the model sits directly above the cache-hit line it is about",
  );
});

/**
 * A SESSION THE MACHINE HAS NO AGENT FOR SAYS SO, and the row is never a blank line. When the registry
 * holds no live agent for the id, `loombot/routes.ts` `frameTail` builds a frame with `agents` absent
 * and `context` 0, so the count hides and the reading goes; the word has to carry the state.
 * `closed` is a state the machine spells (`loombot/state.ts` SESSION_STATES: "nobody started it, or it
 * was stopped: there is no agent"), and `wordFor` answering "" for it fails this.
 */
Deno.test("web status: a session with no agent says closed, and says it without a reload", () => {
  const { deliver, nodes } = runPage({ here: "s1" });
  const parts = () => [nodes.status.textContent, nodes.ctx.textContent, nodes.agents.hidden];
  const agents = {
    live: 2,
    agents: [
      { name: "root", status: "idle", ended: false, cache: 0.8, root: true },
      { name: "kid", status: "idle", ended: false, cache: null },
    ],
    compaction: { count: 0, cache: null },
  };
  // THE ROW AFTER A RELOAD: the count and the reading, and no word -- idling is not news.
  deliver({
    type: "state",
    items: [],
    queued: [],
    context: 279000,
    contextLimit: 600000,
    agents,
  });
  assertEquals(parts(), ["", "ctx 279k/600k", false], "two agents and the reading, no word");
  assertEquals(nodes.agentcount.textContent, "2 agents");

  // THE STOP, in the two frames the machine sends for it: the conversation frame with no `agents` in it at
  // all (routes.ts:1433) and `context` 0, then the transition that says why.
  deliver({ type: "state", items: [], queued: [], context: 0, contextLimit: 0 });
  deliver({ peer: "state", session: "s1", state: "closed", since: Date.now() });
  assertEquals(
    parts(),
    ["closed", "", true],
    "no agent: the count and the reading are gone, and the row says what happened instead of nothing",
  );
});

/**
 * THE COUNT AND THE READING COME BACK FROM THE FRAME THAT FOLLOWS, with the page still open. Every 250
 * ms `routes.ts` `push()` rebuilds a session's frame when its KEY moved (`frameFor`), and the tail -- the
 * agents and the reading -- is in that key (`frameTail`), so a session that starts again is a frame. The
 * word comes from the `peer:state` transition that accompanies it. Leaving the aggregate out of the
 * card's signature (`const sig = JSON.stringify([model || null, stalled || null])`) fails this.
 */
Deno.test("web status: the count and the reading come back from the frame that follows, no reload", () => {
  const { deliver, nodes } = runPage({ here: "s1" });
  const parts = () => [nodes.ctx.textContent, nodes.agents.hidden, nodes.agentcount.textContent];
  const agents = (live: number, cache: number | null) => ({
    live,
    agents: [
      { name: "root", status: "idle", ended: false, cache: 0.8, root: true },
      ...(live > 1 ? [{ name: "kid", status: "idle", ended: false, cache }] : []),
    ],
    compaction: { count: 0, cache: null },
  });
  deliver({
    type: "state",
    items: [],
    queued: [],
    context: 8309,
    contextLimit: 200000,
    agents: agents(1, null),
  });
  assertEquals(
    parts(),
    ["ctx 8.3k/200k", false, "1 agent"],
    "a run with one agent, mid-conversation",
  );

  // STOPPED: nothing to count and nothing read.
  deliver({ type: "state", items: [], queued: [], context: 0, contextLimit: 0 });
  deliver({ peer: "state", session: "s1", state: "closed", since: Date.now() });
  assertEquals(
    parts(),
    ["", true, "1 agent"],
    "the DOM keeps the last count; the row does not draw it",
  );

  // AND THE SAME SESSION STARTED AGAIN - the first message after a stop, or `/session/<id>/open` - which is one
  // more frame on the socket the page already holds. Two agents this time, so the COUNT is what says the
  // page learned it: 1 -> 2 without a load.
  deliver({
    type: "state",
    items: [],
    queued: [],
    context: 279000,
    contextLimit: 600000,
    agents: agents(2, null),
  });
  deliver({ peer: "state", session: "s1", state: "idle", since: Date.now() });
  assertEquals(
    parts(),
    ["ctx 279k/600k", false, "2 agents"],
    "refilled by the frame, with no reload",
  );
});

/**
 * A RECONNECT DOES NOT BLANK THE WORD THE ROW ALREADY HAD. A `peer:state` frame is sent ONCE PER
 * TRANSITION (`loombot/state.ts` SessionStates: the first observation is a baseline and sends nothing),
 * so a session that is parked and stays parked never sends another; an `onOpen` that cleared the word
 * on a re-dial would leave it empty until a reload. MUTANT: `status.textContent = ""` in `onOpen`.
 */
Deno.test("web status: a reconnect keeps the word the row already had", () => {
  const { deliver, nodes, openSocket } = runPage({ here: "s1" });
  deliver({ type: "state", items: [], queued: [], context: 48153, contextLimit: 500000 });
  deliver({ peer: "state", session: "s1", state: "parked", since: Date.now() - 240000 });
  assertEquals(
    nodes.status.textContent,
    "parked",
    "the machine's word for a turn that stopped on a notice and waits for the person",
  );
  assertEquals(nodes.ctx.textContent, "ctx 48.2k/500k");
  // THE SOCKET COMES BACK, as it does after a laptop lid or a tunnel: `onOpen` is the whole of what the
  // page does about it, and nothing about this session's state has changed.
  openSocket();
  assertEquals(
    nodes.status.textContent,
    "parked",
    "a word that was true before the reconnect is still true after it - no frame will come to say it again",
  );
});

/**
 * A PAGE THAT LOADED AFTER THE STOP LEARNS IT FROM THE ROW, because no `peer:state` frame will ever say
 * it (the first observation is a baseline). The session's own ROW, in a `sessions` frame
 * (`panelApplyFrame`) or the full read (`drawPanel`), teaches `panelStates` through `panelLearnState`;
 * the state is learned for a row this page has not seen, and the word is redrawn when a `sessions` frame
 * lands. Mutants this fails: `panelLearnState(list[i])` taken out of `panelApplyFrame`'s `at < 0`
 * branch, and `drawWord()` taken out of the `sessions` branch in `frameText`.
 */
Deno.test("web status: a page that arrives after the stop learns it from the row", () => {
  const { deliver, nodes } = runPage({ here: "s1" });
  // THE MACHINE'S FRAME FOR THAT SESSION, as `Registry.row` builds one: no agent, so `running` false and the
  // state is `closed` (`routes.ts` stateTick).
  deliver({
    event: "sessions",
    rows: [{
      id: "s1",
      title: "read src/dates.py",
      where: "work/dates",
      status: "closed",
      running: false,
      rev: 7,
    }],
  });
  assertEquals(
    nodes.status.textContent,
    "closed",
    "the row is where a state that sent no frame arrives, so the word has to come from it",
  );
});
/**
 * THE STATE A CONNECT IS ANSWERED WITH ALONE DRAWS THE WORD. The machine's half is `loombot/routes.ts`
 * `stateSnapshot`: one `peer:"state"` frame at the moment the socket opened, and again when the page
 * asks. The page's half is this test: that frame and nothing else (`lastStatusMsg` still null) puts the
 * word on the row. Taking `drawWord()` out of the `peer:"state"` branch fails this.
 */
Deno.test("web status: the state a connect is answered with alone draws the word", () => {
  const { deliver, nodes } = runPage({ here: "s1" });
  // THE PAGE'S OWN WORD UNTIL THE MACHINE SAYS SOMETHING, so the assertion below is about the frame.
  assertEquals(nodes.status.textContent, "connecting…", "before the machine has said anything");
  deliver({ peer: "state", session: "s1", state: "parked", since: Date.now() - 60_000 });
  assertEquals(
    nodes.status.textContent,
    "parked",
    "the snapshot alone is enough: no conversation frame has arrived and the row is not empty",
  );
});
// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.

/**
 * ═══ THE SENTENCE MUST BE ABLE TO COME BACK ═══
 *
 * A message the transcript already shows is an answer. The `sent` frame is taken only while `sending`
 * still holds that press (`answersOurSend`), so when its ack is lost the machine's own copy of the
 * words in `items`/`queued` is what confirms the send; otherwise the ceiling would say "no answer"
 * beside a transcript that contradicts it. These five tests are that rule, and each names the mutant
 * it kills.
 */
Deno.test("web: a message the transcript already shows takes the sentence back, and empties the box", () => {
  // THE CARD'S OWN SHAPE: the echo arrives AFTER the page has given up. MUTANT: drop `retractTheNotice(null)`
  // from the state handler (`client/conversation.js`) and the sentence stands for ever over a message the page
  // is drawing.
  const timers: Armed[] = [];
  // THE CLOCK IS THE TEST'S: the ceiling is counted from the press with Date.now(), so a wall clock would
  // arm it for 14 999 ms and firing it by the number it asked for would miss.
  const p = runPage({ here: "w", timers, clock: { at: 0 } });
  p.deliver({ type: "state", items: [], queued: [], maxImages: 4 });
  p.nodes.in.value = "look at this";
  press(p.nodes, "Enter");
  fireArmed(timers, 4000);
  fireArmed(timers, 15000);
  assertStringIncludes(
    textOf(p.nodes.composermsg),
    "no answer from the machine",
    "the ceiling said its sentence, as it does",
  );
  assertEquals(p.nodes.in.value, "look at this", "with the words still in the box");

  // AND NOW THE MACHINE'S OWN COPY IS DRAWN: the words are in the transcript, so they arrived.
  p.deliver({
    type: "state",
    items: [{ kind: "you", blocks: [{ kind: "text", text: "look at this" }] }],
    queued: [],
    maxImages: 4,
  });
  assertEquals(textOf(p.nodes.composermsg), "", "the sentence the transcript contradicted is gone");
  assertEquals(p.nodes.in.value, "", "and the composer is handed back EMPTY - what `sent` does");
  assertEquals(p.nodes.in.disabled, false, "and live");
  assertEquals(
    p.store.get("loom.draft.w"),
    undefined,
    "the stored copy goes with it - a draft with nothing in it is dropped, not kept empty",
  );
});

Deno.test("web: an echo that arrives before the ceiling means nothing is said at all", () => {
  // THE ORDER ON SCREEN: transcript first, sentence second. A page whose evidence is already on screen
  // must not print a claim its own transcript contradicts. MUTANT: drop `theMachineHasIt(held)` from
  // `giveUpOnSend` and the ceiling speaks over the message it is drawing.
  const timers: Armed[] = [];
  // THE CLOCK IS THE TEST'S: the ceiling is counted from the press with Date.now(), so a wall clock would
  // arm it for 14 999 ms and firing it by the number it asked for would miss.
  const p = runPage({ here: "w", timers, clock: { at: 0 } });
  p.deliver({ type: "state", items: [], queued: [], maxImages: 4 });
  p.nodes.in.value = "already there";
  press(p.nodes, "Enter");
  p.deliver({
    type: "state",
    items: [{ kind: "you", blocks: [{ kind: "text", text: "already there" }] }],
    queued: [],
    maxImages: 4,
  });
  assertEquals(textOf(p.nodes.composermsg), "", "an answered press says nothing while it waits");

  fireArmed(timers, 4000);
  fireArmed(timers, 15000);
  assertEquals(
    textOf(p.nodes.composermsg),
    "",
    "and the ceiling finds the answer already on screen",
  );
  assertEquals(p.nodes.in.value, "", "the composer is back, empty");
  assertEquals(p.nodes.in.disabled, false, "and live");
  assertEquals(
    p.sent.map((s) => JSON.parse(s)).filter((f) => f.type === "send").length,
    1,
    "one press, one frame - nothing was re-sent",
  );
});

Deno.test("web: an identical earlier message is not a receipt - the COUNT has to move", () => {
  // THE CASE A SEARCH FOR THE WORDS CANNOT SEE: "ok" said an hour ago, "ok" said now, and a send that really
  // failed. MUTANT: match on "does the transcript contain these words" instead of "does it contain one MORE
  // copy than the press recorded" (`copiesInTranscript`), and the sentence below is taken back by the OLD
  // message, telling the person a message that never arrived was delivered.
  const timers: Armed[] = [];
  // THE CLOCK IS THE TEST'S: the ceiling is counted from the press with Date.now(), so a wall clock would
  // arm it for 14 999 ms and firing it by the number it asked for would miss.
  const p = runPage({ here: "w", timers, clock: { at: 0 } });
  p.deliver({
    type: "state",
    items: [{ kind: "you", blocks: [{ kind: "text", text: "ok" }] }],
    queued: [],
    maxImages: 4,
  });
  p.nodes.in.value = "ok";
  press(p.nodes, "Enter");
  fireArmed(timers, 15000);
  assertStringIncludes(
    textOf(p.nodes.composermsg),
    "no answer from the machine",
    "the transcript already held one 'ok', and it is not this one",
  );
  assertEquals(p.nodes.in.value, "ok", "so the words stay where they are");

  // THE SECOND COPY IS THE EVIDENCE, and now there is one more than the press recorded.
  p.deliver({
    type: "state",
    items: [
      { kind: "you", blocks: [{ kind: "text", text: "ok" }] },
      { kind: "you", blocks: [{ kind: "text", text: "ok" }] },
    ],
    queued: [],
    maxImages: 4,
  });
  assertEquals(
    textOf(p.nodes.composermsg),
    "",
    "one MORE copy of the words takes the sentence back",
  );
  assertEquals(p.nodes.in.value, "", "and hands the composer back");
});

Deno.test("web: the ack for a send already given up on is still an answer, by its id and no other", () => {
  // THE OTHER RECEIPT, EXACT: a `sent` that arrives after the ceiling, carrying the id this press minted.
  // MUTANT: correlate the gave-up send by its WORDS alone - the frame below carrying a DIFFERENT id would then
  // take the sentence back.
  const timers: Armed[] = [];
  // THE CLOCK IS THE TEST'S: the ceiling is counted from the press with Date.now(), so a wall clock would
  // arm it for 14 999 ms and firing it by the number it asked for would miss.
  const p = runPage({ here: "w", timers, clock: { at: 0 } });
  p.deliver({ type: "state", items: [], queued: [], maxImages: 4 });
  p.nodes.in.value = "slow machine";
  press(p.nodes, "Enter");
  const id = p.sent.map((s) => JSON.parse(s)).filter((f) => f.type === "send")[0].id as string;
  fireArmed(timers, 15000);
  assert(
    textOf(p.nodes.composermsg).trim() !== "",
    "the composer said the send went nowhere",
  );

  // AN ANSWER TO ANOTHER SEND IS NOT THIS ONE'S, even carrying the same words.
  p.deliver({ type: "sent", id: "not-this-one", text: "slow machine", uploads: [] });
  assertStringIncludes(
    textOf(p.nodes.composermsg),
    "no answer from the machine",
    "an answer with another id is not an answer about this message",
  );
  assertEquals(p.nodes.in.value, "slow machine", "and does not touch the box");

  // THE ONE THAT IS: the press's own id.
  p.deliver({ type: "sent", id, text: "slow machine", uploads: [] });
  assertEquals(textOf(p.nodes.composermsg), "", "the machine's own answer takes the sentence back");
  assertEquals(p.nodes.in.value, "", "and empties the composer it belongs to");
  assertEquals(p.nodes.in.disabled, false, "and hands it back");
});

Deno.test("web: an arrival about an earlier message does not take the composer a later press owns", () => {
  // THE ONE COMPOSER ACT THE RETRACTION MAY NOT DO: after a give-up the person presses Enter again, and the
  // FIRST message's echo then arrives. It clears the sentence - which is about the first message - and leaves
  // the box, the words and the disabled state alone, because those belong to the second press now.
  const timers: Armed[] = [];
  // THE CLOCK IS THE TEST'S: the ceiling is counted from the press with Date.now(), so a wall clock would
  // arm it for 14 999 ms and firing it by the number it asked for would miss.
  const p = runPage({ here: "w", timers, clock: { at: 0 } });
  p.deliver({ type: "state", items: [], queued: [], maxImages: 4 });
  p.nodes.in.value = "the first copy";
  press(p.nodes, "Enter");
  fireArmed(timers, 15000);
  assert(
    textOf(p.nodes.composermsg).trim() !== "",
    "the composer said the send went nowhere",
  );
  assertEquals(p.nodes.in.disabled, false, "the composer is back, and the words with it");

  press(p.nodes, "Enter");
  assertEquals(
    p.sent.map((s) => JSON.parse(s)).filter((f) => f.type === "send").length,
    2,
    "a second press sends the same words under a new id",
  );
  assertEquals(p.nodes.in.disabled, true, "and it is in flight again");

  p.deliver({
    type: "state",
    items: [{ kind: "you", blocks: [{ kind: "text", text: "the first copy" }] }],
    queued: [],
    maxImages: 4,
  });
  assertEquals(
    textOf(p.nodes.composermsg),
    "",
    "the first message's arrival takes the sentence back",
  );
  assertEquals(p.nodes.in.value, "the first copy", "and does NOT empty a box a later press owns");
  assertEquals(p.nodes.in.disabled, true, "nor hand back a composer that is still waiting");
});

removeScratchAtEnd();
