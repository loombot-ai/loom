// THE ROOT'S HARNESS NOTICES IN THE WEB UI: the bug Xiaohu reported on 2026-09-25, and the property the
// design trades for.
//
// What happened: his apex workspace conversation was refused by Bedrock on every turn (6 documents, the cap
// is 5 per request — fixed since, `a9e2382`). The TUI would have shown the reason, because a root handoff
// reaches its driver live and `Handoff.notices` says which lines are loom's (`cli/mod.ts`). The web page is
// projected from MESSAGES, and a harness notice is deliberately NOT a message — so the page showed an idle
// agent and nothing else, in the page and in the loombot log, and a restart of loombot left nothing behind.
//
// So these tests drive a REAL Registry and a REAL Session against a provider that refuses every request
// with Bedrock's own words, and assert: the reason reaches the page, it is still there when the
// conversation is re-read from disk (a reload, and a restart of loombot over the same workspace), and the
// TRANSCRIPT IS UNCHANGED by the failed turn — which is why the notice cannot simply be appended to it.
//
// Every test names the mutant that falsifies it.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { until } from "./poll.ts";
import { Registry } from "../loombot/registry.ts";
import { projectRich, type WebItem } from "../loombot/web_items.ts";
import { noticesFile, readNotices } from "../loombot/notices.ts";
import { serveRegistry } from "../loombot/serve.ts";
import { AUTH, authedSocket, opened } from "./authed.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { completionSseResponse } from "./fixtures/fake_streams.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/**
 * BEDROCK'S OWN WORDS, verbatim — curly apostrophe and all (`providers/attachment_limits.ts`, measured
 * live on 2026-09-25 against claude-haiku-4-5). The honest fake: this is the string that killed the real
 * conversation, on every turn, and a 400 is the status it came with.
 */
/** One token for the file, and the SCOPE the cookie's name carries — the socket and the server must agree. */
const SCOPE = "/loombot-notices-test";

const REFUSAL = "You can\u2019t include more than 5 documents in a request. " +
  "Reduce the number of documents and retry your request.";

/**
 * A provider that refuses EVERY request, permanently, the way a history already past the cap does.
 *
 * `refuseFirst` refuses that many and then answers, which is how the HEALING half is tested: a stall is a
 * state the conversation leaves, not a flag someone has to clear.
 */
function refusingProvider(refuseFirst = Infinity): {
  spec: string;
  asks: () => number;
  /** Every request body, in order, exactly as the provider sent it — what "continue" replays. */
  bodies: string[];
  /** Hold the NEXT request open, so a test can observe a turn in flight. Released by the returned thunk. */
  hold: () => () => void;
  shutdown: () => Promise<void>;
} {
  let asks = 0;
  const bodies: string[] = [];
  let held: Promise<void> | undefined;
  let release = () => {};
  const server = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen() {} }, async (req) => {
    asks++;
    bodies.push(await req.text());
    if (held) {
      const wait = held;
      held = undefined;
      await wait;
    }
    if (asks > refuseFirst) {
      // STREAMED: the provider asks `stream: true` since 2026-09-25, and a JSON answer is now an error.
      return completionSseResponse({
        choices: [{ message: { role: "assistant", content: "fine now" } }],
      });
    }
    // An OpenAI-compatible 400. Not retried by either SDK or by `retry.ts` (4xx is a decision, not a
    // hiccup), so the agent reaches its provider-error branch on the first attempt.
    return Response.json({ error: { message: REFUSAL, type: "invalid_request_error" } }, {
      status: 400,
    });
  });
  const port = (server.addr as Deno.NetAddr).port;
  return {
    spec: `openai:m@http://127.0.0.1:${port}/v1`,
    asks: () => asks,
    bodies,
    hold: () => {
      held = new Promise<void>((r) => release = r);
      return release;
    },
    shutdown: () => {
      release();
      return server.shutdown();
    },
  };
}

interface Fix {
  reg: Registry;
  /** A registered, unopened workspace directory. */
  add: (name: string) => Promise<{ id: string; path: string }>;
  /** A SECOND Registry over the same index file — what a RESTART of loombot is (see the sibling suite). */
  restart: () => Registry;
  cleanup: () => Promise<void>;
}

/**
 * A temp HOME with an index under it, and the provider spelled by the caller.
 *
 * `sessionOptions` is spelled as `loombot/serve.ts` spells it — no `sessionFile`, and a `workdir` that is not
 * a workspace — so the registry has to resolve both from the WORKSPACE, which is where the notices file
 * lives too.
 */
async function fixture(provider: string): Promise<Fix> {
  const root = await scratchDir("loombot_notices_");
  const home = join(root, "home");
  await Deno.mkdir(home, { recursive: true });
  const indexFile = join(home, ".loom", "loombot", "sessions.json");
  const sessionOptions = () => ({
    maxContext: DEFAULT_MAX_CONTEXT,
    workdir: join(root, "not-a-workspace"),
    provider,
    task: "",
    mode: "interactive" as const,
  });
  const reg = new Registry({ indexFile, home, sessionOptions });
  return {
    reg,
    restart: () => new Registry({ indexFile, home, sessionOptions }),
    add: async (name: string) => {
      const path = join(root, name);
      await Deno.mkdir(path, { recursive: true });
      const r = reg.create(path);
      if (!r.ok) throw new Error(r.reason);
      return { id: r.sess.id, path };
    },
    cleanup: async () => {
      await reg.closeAll();
      await Deno.remove(root, { recursive: true });
    },
  };
}

/** The harness notices among what the page would draw. */
function harnessNotices(items: WebItem[]): WebItem[] {
  return items.filter((i) => i.kind === "notice" && i.harness);
}

function textOf(it: WebItem): string {
  return it.blocks.map((b) => b.kind === "text" ? b.text : "(image)").join("\n");
}

Deno.test("notices: a refused turn reaches the page, and survives a reload and a RESTART of loombot", async () => {
  // THE REPORTED BUG. MUTANTS, each fails here:
  //  - drop the `onHandoff` hook in `Registry.start` (nothing is ever recorded)
  //  - drop the `notices` argument from `projectRich` in `Registry.items` (the live page loses it)
  //  - drop it from `diskItems` (the restart loses it — which is the half a live-only banner would miss)
  const llm = refusingProvider();
  const f = await fixture(llm.spec);
  try {
    const ws = await f.add("apex");
    const session = await f.reg.open(ws.id);
    session.send("how many documents can you see?");
    await until(
      "the refusal to be recorded beside the conversation",
      () => f.reg.notices(ws.id).length > 0,
      () => `asks=${llm.asks()} notices=${JSON.stringify(f.reg.notices(ws.id))}`,
    );

    // ON THE PAGE, as a harness notice and not as anybody's words.
    const live = f.reg.items(ws.id);
    assertEquals(harnessNotices(live).length, 1, `one notice, got ${JSON.stringify(live)}`);
    const notice = harnessNotices(live)[0];
    assertStringIncludes(textOf(notice), "provider error");
    assertStringIncludes(textOf(notice), "5 documents in a request");
    assert(typeof notice.at === "number" && notice.at > 0, "stamped with when it arrived");
    // It is the LAST thing on the page: it happened after the question.
    assertEquals(live.at(-1), notice);
    assert(
      !live.some((i) => (i.kind === "you" || i.kind === "agent") && textOf(i).includes("provider")),
      "the reason is loom's voice, never yours and never the agent's",
    );

    // A RELOAD is the same projection asked for again — it holds nothing of its own.
    assertEquals(
      JSON.stringify(f.reg.items(ws.id)),
      JSON.stringify(live),
      "a reload draws the same",
    );

    // A RESTART of loombot: a second Registry over the same index, reading the same workspace from disk.
    // This is the half that was lost tonight — he restarted loombot and still saw nothing.
    await f.reg.close(ws.id);
    const after = f.restart();
    const drawn = after.items(ws.id);
    assertEquals(harnessNotices(drawn).length, 1, `still there, got ${JSON.stringify(drawn)}`);
    assertStringIncludes(textOf(harnessNotices(drawn)[0]), "5 documents in a request");
    assertEquals(
      JSON.stringify(drawn),
      JSON.stringify(live),
      "and the page a restart draws is the page a reload drew",
    );
  } finally {
    await f.cleanup();
    await llm.shutdown();
  }
});

Deno.test("notices: the failed turn appends NOTHING to the transcript, so a retry is byte-identical", async () => {
  // THE PROPERTY THE DESIGN TRADES FOR, and the reason a notice is not simply pushed into the transcript:
  // nothing is appended, so "continue" re-sends the same bytes and the prompt cache still hits
  // (`worker/agent.ts`, the provider-error branch). Pinned on the FILE, which is what the next request is
  // rebuilt from after a restart.
  //
  // MUTANT: make `recordNotices` push the notice into `root.transcript` as well. The prefix assertion
  // below fails — the file grows by a message the model never saw before.
  const llm = refusingProvider();
  const f = await fixture(llm.spec);
  try {
    const ws = await f.add("apex");
    const session = await f.reg.open(ws.id);
    const convo = f.reg.conversationFile(ws);
    session.send("first");
    await until("the first refusal", () => f.reg.notices(ws.id).length === 1);
    const before = await Deno.readTextFile(convo);

    session.send("continue");
    await until("the second refusal", () => f.reg.notices(ws.id).length === 2);
    const now = await Deno.readTextFile(convo);

    assert(now.startsWith(before), "the failed turn rewrote nothing that was already there");
    const added = now.slice(before.length).trim().split("\n").filter((l) => l);
    assertEquals(added.length, 1, `exactly one message was added, got ${JSON.stringify(added)}`);
    assertEquals(JSON.parse(added[0]).from, "human", "and it is the words you typed, nothing else");
    assert(
      !now.includes("provider error"),
      "the notice is NOT in the transcript — that is the whole point of the record",
    );
    // Both are on the page, in arrival order, each after the message it followed.
    const items = f.reg.items(ws.id);
    assertEquals(harnessNotices(items).length, 2);
    assertEquals(items.map((i) => i.kind), ["you", "notice", "you", "notice"]);

    // "CONTINUE" REPLAYS EXACTLY — pinned on the WIRE, not just the file. The retry's request is the failed
    // request, byte for byte, plus the one message you typed: every earlier message is re-sent unchanged,
    // which is what keeps the prompt cache hitting. And a RESTART of loombot rebuilds the same bytes from
    // disk. MUTANT: push the notice into `root.transcript` — the second request carries it and the
    // prefix check fails; and the file assertions above fail too.
    const sent = llm.bodies.map((b) => JSON.parse(b).messages as unknown[]);
    assertEquals(sent.length, 2, "one request per refused turn, none retried behind your back");
    const replayed = (prev: unknown[], next: unknown[], why: string) => {
      assertEquals(next.length, prev.length + 1, why + ": exactly one message more");
      assertEquals(
        JSON.stringify(next.slice(0, prev.length)),
        JSON.stringify(prev),
        why + ": the failed request is re-sent byte for byte",
      );
      assertEquals(
        JSON.stringify(next.at(-1)),
        JSON.stringify({ role: "user", content: "continue" }),
      );
    };
    replayed(sent[0], sent[1], "the retry");

    await f.reg.close(ws.id);
    const again = f.restart();
    const reopened = await again.open(ws.id);
    reopened.send("continue");
    await until("the refusal after a restart", () => llm.bodies.length === 3);
    replayed(sent[1], JSON.parse(llm.bodies[2]).messages, "after a restart");
    await again.close(ws.id);
  } finally {
    await f.cleanup();
    await llm.shutdown();
  }
});

Deno.test("notices: a notice is drawn where it ARRIVED, by TIME, and the `[loom]` prefix is the model's marker", () => {
  // The placement rule on its own, with no processes: every message carries `at` (stamped as it lands),
  // and a notice goes before the first item holding a message NEWER than it. The compaction summary and
  // the system prompt carry no `at` and move nothing.
  //
  // MUTANTS: append the notices instead of walking the items' times (`withNotices`) — the order below
  // fails, the stalled turn's reason under a reply that came after it; compare with <= instead of < — the
  // notice stamped in the same ms as "first answer" jumps above it.
  const messages = [
    { role: "system", content: "PROMPT" },
    {
      role: "user",
      from: "loom",
      about: { kind: "compaction" },
      content:
        "[loom] Summary of what happened:\nthe old turns\n\nThe full text is in the archive...",
    },
    { role: "user", from: "human", content: "one", at: 900 },
    { role: "assistant", from: "agent", content: "first answer", at: 1000 },
    { role: "user", from: "human", content: "two", at: 2500 },
    { role: "assistant", from: "agent", content: "second answer", at: 2600 },
  ];
  const items = projectRich(messages, {
    notices: [
      { at: 1000, text: "[loom] provider error: 429 slow down" },
      { at: 2000, text: "[loom] interrupted by you before that turn finished." },
      { at: 3000, text: "[loom] compaction failed" },
    ],
  });
  assertEquals(items.map((i) => i.kind), [
    "machine",
    "you",
    "agent",
    "notice",
    "notice",
    "you",
    "agent",
    "notice",
  ]);
  // Arrival order among the two between the same pair of messages.
  assertStringIncludes(textOf(items[3]), "provider error: 429");
  assertStringIncludes(textOf(items[4]), "interrupted by you");
  // The prefix is stripped for the page, which draws the lane itself; the record keeps it verbatim.
  assertEquals(textOf(items[3]), "provider error: 429 slow down");
  assertEquals(items[3].harness, true);
  assertEquals(items[3].at, 1000);
  // Nothing is added when there are no notices: the common conversation is untouched.
  assertEquals(projectRich(messages).map((i) => i.kind), [
    "machine",
    "you",
    "agent",
    "you",
    "agent",
  ]);
  // A NOTICE OLDER THAN EVERY STAMPED MESSAGE — the compaction case: it happened inside what the summary
  // now stands for. It sits after the summary and above everything newer; by index it was drawn LAST, as
  // the newest thing on the page (2026-09-28).
  const old = projectRich(messages, { notices: [{ at: 500, text: "[loom] interrupted by you" }] });
  assertEquals(old.map((i) => i.kind), ["machine", "notice", "you", "agent", "you", "agent"]);
});

Deno.test("notices: a compaction buries the notices of the turns it summarized away", () => {
  // THE PILE XIAOHU REPORTED on 2026-10-14: after a compaction the page opened on the banner and then every
  // provider error of the week above it (they are older than the whole remaining transcript, so the
  // placement rule above deliberately draws them FIRST). Those turns are inside the summary now, so a
  // notice describing one refers to something the page cannot show - the same reason a CLEAR takes the
  // notices with it (`notices.ts` `clearNotices`).
  const messages = [
    { role: "system", content: "PROMPT" },
    {
      role: "user",
      from: "loom",
      about: { kind: "compaction" },
      // THE STAMP IS THE WHOLE MECHANISM: it is the moment everything before this was summarized away.
      at: 800,
      content:
        "[loom] Summary of what happened:\nthe old turns\n\nThe full text is in the archive...",
    },
    { role: "user", from: "human", content: "one", at: 900 },
    { role: "assistant", from: "agent", content: "first answer", at: 1000 },
  ];
  const items = projectRich(messages, {
    notices: [
      { at: 500, text: "[loom] provider error: 400 Only text and image_url are supported." },
      { at: 1000, text: "[loom] interrupted by you before that turn finished." },
    ],
  });
  assertEquals(items.map((i) => i.kind), ["machine", "you", "agent", "notice"]);
  assertEquals(harnessNotices(items).length, 1, JSON.stringify(items));
  assertStringIncludes(textOf(harnessNotices(items)[0]), "interrupted by you");
  // A notice raised in the SAME millisecond as the compaction is kept: it may describe the turn that had
  // just finished, which is the case this file exists for. MUTANTS: draw the notices below the floor
  // (`withNotices` `notices[n].at >= floor`) - the 500 one is back at the top and this test reds; flip that
  // condition to `> floor` - a notice stamped in the compaction own millisecond disappears instead.
});

Deno.test("notices: a compaction with no date of its own buries nothing, on purpose", () => {
  // THE LIMITATION, PINNED SO IT CANNOT BE QUIETLY "FIXED". Every compaction written before 2026-10-14
  // carries no `at`, and the only dates near it belong to messages AFTER it. Taking a floor from one of
  // those would hide any notice raised between the compaction and the next landed message - and that
  // notice is a provider error on the very next request, the stall the whole notices file was built for.
  // So an undated compaction leaves the page as it was; the next one has a date.
  const messages = [
    { role: "system", content: "PROMPT" },
    {
      role: "user",
      from: "loom",
      about: { kind: "compaction" },
      content:
        "[loom] Summary of what happened:\nthe old turns\n\nThe full text is in the archive...",
    },
    { role: "user", from: "human", content: "one", at: 900 },
  ];
  const items = projectRich(messages, {
    notices: [{
      at: 500,
      text: "[loom] provider error: Connection error.",
    }],
  });
  assertEquals(harnessNotices(items).length, 1, "an undated compaction hides nothing");
  // MUTANT: derive the floor from the next stamped message instead of leaving it alone - this test reds,
  // and the notice it hides would be the one explaining why the agent is not answering.
});

Deno.test("notices: a torn last line costs that line only, and a clear takes the record with it", async () => {
  // The file is appended to by a live process, so a kill mid-write leaves a torn LAST line — and this is
  // read from the push loop, where a throw ends loombot and every workspace's agents with it
  // (`registry.diskItems` records the measured case).
  //
  // MUTANTS: `JSON.parse` the lines without the try (this throws); drop `clearNotices` from
  // `Registry.clear` (the cleared conversation still shows the old notices).
  const f = await fixture("scripted:/nonexistent.json");
  try {
    const ws = await f.add("torn");
    const convo = f.reg.conversationFile(ws);
    await Deno.mkdir(join(ws.path, ".loom", "sessions", ws.id), { recursive: true });
    await Deno.writeTextFile(
      convo,
      JSON.stringify({ role: "user", from: "human", content: "hello" }) + "\n",
    );
    const file = noticesFile(convo);
    await Deno.writeTextFile(
      file,
      JSON.stringify({ at: 5, text: "[loom] provider error: whole" }) + "\n" +
        '{"at":6,"text":"[loom] provider err',
    );
    assertEquals(readNotices(file).length, 1, "the whole line survives, the torn one is dropped");
    const items = f.reg.items(ws.id);
    assertEquals(harnessNotices(items).length, 1);
    assertStringIncludes(textOf(items.at(-1)!), "provider error: whole");

    // A SECOND notice with the conversation UNCHANGED — which is exactly what a refused turn is, since the
    // failed turn appends nothing. The projection of a CLOSED workspace is memoised on the file's identity,
    // so the notices file has to be part of that key or the new one waits for the next transcript write.
    //
    // MUTANT: drop `|${this.noticeKey(ws)}` from `diskItems`. Fails here.
    await Deno.writeTextFile(
      file,
      // A newline FIRST: the torn line above stays torn, exactly as a real appender would leave it.
      "\n" + JSON.stringify({ at: 7, text: "[loom] provider error: second" }) + "\n",
      { append: true },
    );
    assertEquals(
      harnessNotices(f.reg.items(ws.id)).length,
      2,
      "a new notice alone redraws the page",
    );

    const deleted = await f.reg.delete(ws.id);
    assert(deleted.ok);
    assertEquals(readNotices(file).length, 0, "the record went with the conversation");
    assertEquals(harnessNotices(f.reg.items(ws.id)).length, 0);
    // ARCHIVED, not destroyed: deleting a session is undoable, and the notices go into the archive with the
    // transcript they are anchored to rather than being left beside a conversation that is gone.
    const kept = deleted.archived!.replace(/\.jsonl$/, "") + "-notices.jsonl";
    assertStringIncludes(await Deno.readTextFile(kept), "provider error: whole");
  } finally {
    await f.cleanup();
  }
});

Deno.test("notices: the status says PARKED with the reason, where it used to say idle", async () => {
  // THE SECOND HALF OF THE REPORT, and arguably the worse bug: the page showed `idle` while every turn was
  // being refused. The worker's own status really is `idle` — nothing moves without you — so this asserts
  // both sides: the enum is unchanged, and loombot says beside it what idle cannot.
  //
  // MUTANTS, each fails here: make `stalled` ignore the anchor (it never heals); make it ignore
  // `session.busy` (it claims a stall over a running turn); drop `stalled` from the panel row.
  const llm = refusingProvider(1);
  const f = await fixture(llm.spec);
  try {
    const ws = await f.add("apex");
    const session = await f.reg.open(ws.id);
    session.send("how many documents can you see?");
    await until("the refusal", () => f.reg.notices(ws.id).length === 1);

    assertEquals(session.rollout.root!.status, "idle", "the WORKER is idle: that is not the lie");
    const stalled = f.reg.stalled(ws.id)!;
    assert(stalled, "...and loombot knows it is parked on a failed turn");
    assertStringIncludes(stalled.text, "5 documents in a request");
    assert(stalled.at > 0, "with when it happened");
    const row = () => f.reg.list().find((r) => r.id === ws.id)!;
    // ONE VOCABULARY, AND THE ROW SAYS THE STATE A PERSON ACTS ON: `parked` (`loombot/state.ts`), which is the
    // same word the state control frame carries — the reason the row no longer needs a `stalled` flag beside a
    // status that reads `idle` (card t20261104-060017-0253).
    assertEquals(row().state, "parked", "the panel says the row needs attention");

    // IT HEALS. The provider answers the retry, the transcript moves past the anchor, and the page stops
    // claiming a stall — while the notice itself stays in the log, where the record belongs.
    session.send("continue");
    await until(
      "the answered turn",
      () => JSON.stringify(f.reg.items(ws.id)).includes("fine now"),
      () => JSON.stringify(f.reg.items(ws.id)),
    );
    assertEquals(f.reg.stalled(ws.id), undefined, "the stall is over");
    assertEquals(row().state, "idle", "and the row says so, in the same four words");
    assertEquals(harnessNotices(f.reg.items(ws.id)).length, 1, "the notice is still in the log");
  } finally {
    await f.cleanup();
    await llm.shutdown();
  }
});

Deno.test("notices: the frame the page is pushed carries the notice and the reason it is parked", async () => {
  // THE WIRE, end to end: a real server, a real socket, the frame a browser acts on. The two halves of this
  // change are two fields of it, and a page cannot draw what the frame does not carry.
  //
  // MUTANTS: drop `...(stalled ? { stalled } : {})` from `pushFrame`; drop the notices from
  // `registry.items`. One each.
  const llm = refusingProvider();
  const f = await fixture(llm.spec);
  const server = serveRegistry(f.reg, 0, { ...AUTH, scope: SCOPE });
  const port = (server.addr as Deno.NetAddr).port;
  try {
    const ws = await f.add("apex");
    const session = await f.reg.open(ws.id);
    session.send("six documents, please");
    await until("the refusal", () => f.reg.notices(ws.id).length === 1);
    const sock = await authedSocket(`ws://127.0.0.1:${port}/a/${ws.id}/ws`, SCOPE);
    // deno-lint-ignore no-explicit-any
    const frames: any[] = [];
    sock.addEventListener("message", (e) => frames.push(JSON.parse(String(e.data))));
    await opened(sock);
    await until(
      "a frame that says what is wrong",
      () => frames.some((fr) => fr.stalled),
      () => JSON.stringify(frames.at(-1) ?? null),
    );
    const frame = frames.find((fr) => fr.stalled);
    assertStringIncludes(frame.stalled.text, "5 documents in a request");
    // AND THE FRAME CARRIES NO STATE WORD AT ALL ANY MORE (card t20261104-060017-0253): `busy` and `status` left
    // it for the control frame, which is why a turn that only moved a state stopped re-sending a transcript. What
    // is left of the stall here is the CONTENT of it - the notice and its words - and the state is a frame of its
    // own, asserted beside this one.
    assertEquals("busy" in frame, false, "the content frame carries no state any more");
    assertEquals("status" in frame, false, "not the root's word either");
    // AND NO STATE FRAME, because this socket opened AFTER the stall: the first observation of a state is a
    // BASELINE and not a transition (`loombot/state.ts`), so a page that arrives late reads the row's snapshot
    // instead - `GET /apis/sessions` carries the same word, from the same function.
    assertStringIncludes(JSON.stringify(frame.items), "provider error");
    assert(
      frame.items.some((i: WebItem) => i.kind === "notice" && i.harness),
      "the reason is in the log as a harness notice too",
    );
    // The ROOT is marked in the agent card's data, so the card can say it about the right line.
    assertEquals(frame.agents.agents[0].root, true);
    assertEquals(frame.agents.agents[0].status, "idle");
    sock.close();
  } finally {
    await server.shutdown();
    await f.cleanup();
    await llm.shutdown();
  }
});

Deno.test("notices: a turn IN FLIGHT is thinking, never parked — even when the record outruns the transcript", async () => {
  // The guard that makes `stalled` a statement about the LAST thing that happened rather than about the
  // newest record. Normally the times alone settle it, because a turn starts from a message stamped as it
  // lands, which is newer than every notice before it. A record NEWER than the transcript breaks that — a
  // wall clock that stepped back, or a message still queued behind the turn — and without this guard the
  // page would say "parked, provider error" over an agent visibly thinking.
  //
  // MUTANT: drop `|| session.busy` from `Registry.stalled`. Fails here.
  const llm = refusingProvider(0);
  const f = await fixture(llm.spec);
  try {
    const ws = await f.add("skewed");
    const session = await f.reg.open(ws.id);
    // A record NEWER than anything the turn will land, so only `session.busy` keeps it from reading as parked.
    await Deno.mkdir(join(ws.path, ".loom", "sessions", ws.id), { recursive: true });
    await Deno.writeTextFile(
      noticesFile(f.reg.conversationFile(ws)),
      JSON.stringify({ at: Date.now() + 3_600_000, text: "[loom] provider error: newer" }) + "\n",
    );
    const release = llm.hold();
    session.send("still working on it");
    await until("the turn to be in flight", () => session.busy, () => `asks=${llm.asks()}`);
    assertEquals(f.reg.stalled(ws.id), undefined, "thinking is not parked");
    release();
    await until("the turn to end", () => !session.busy);
  } finally {
    await f.cleanup();
    await llm.shutdown();
  }
});

Deno.test("notices: an INTERRUPT is the same class — on the page as loom's, and the status says why it is parked", async () => {
  // The record is not provider-error-specific: whatever the root hands off in `Handoff.notices` is kept.
  // This drives the second member of the class through the real Session — a turn held open at the
  // provider, then stopped the way the page's stop button stops it (`Session.interrupt`).
  //
  // MUTANT: make `recordNotices` keep only notices containing "provider error". Fails here, and nowhere
  // above — every other test in this file is a provider error.
  const llm = refusingProvider(0);
  const f = await fixture(llm.spec);
  try {
    const ws = await f.add("stopped");
    const session = await f.reg.open(ws.id);
    const release = llm.hold();
    session.send("take your time");
    await until("the request in flight", () => llm.asks() === 1 && session.busy);
    session.interrupt();
    release();
    await until(
      "the interrupt notice",
      () => f.reg.notices(ws.id).length === 1,
      () => JSON.stringify(f.reg.notices(ws.id)),
    );
    const items = f.reg.items(ws.id);
    assertEquals(items.map((i) => i.kind), ["you", "notice"]);
    assertStringIncludes(textOf(harnessNotices(items)[0]), "interrupted by you");
    assertStringIncludes(f.reg.stalled(ws.id)!.text, "interrupted by you");
    assert(!JSON.stringify(items).includes("fine now"), "the answer that was stopped never landed");
  } finally {
    await f.cleanup();
    await llm.shutdown();
  }
});

Deno.test("notices: a notice from BEFORE A COMPACTION is neither the current state nor the last item", async () => {
  // THE 2026-09-28 REPORT. The page said, last on the log and in the status row, 'interrupted by you
  // before that turn finished... 9:09:27 AM' and 'parked — interrupted by you · 47h ago' over a root that
  // was working. The record was real and two days old: `tests/fixtures/notices-stale-20260926.jsonl` is
  // the live file, verbatim — {at: Sep 26 09:09:27 PDT, after: 489}. The anchor was a transcript INDEX, and
  // the root had compacted twice since, so 489 was 'at or past the end' of a far shorter live transcript.
  // Here the transcript is three messages: the same shape, and exactly what the old predicate misread.
  //
  // MUTANTS: make `newestAt` return 0 (the comparison ignores the messages' times) — stalled is claimed;
  // make `withNotices` append every notice at the end — the old notice is drawn last.
  const llm = refusingProvider(0);
  const f = await fixture(llm.spec);
  try {
    const ws = await f.add("compacted");
    const session = await f.reg.open(ws.id);
    session.send("working normally");
    await until(
      "the answered turn",
      () => JSON.stringify(f.reg.items(ws.id)).includes("fine now") && !session.busy,
      () => JSON.stringify(f.reg.items(ws.id)),
    );
    const stale = await Deno.readTextFile(
      new URL("./fixtures/notices-stale-20260926.jsonl", import.meta.url),
    );
    assertStringIncludes(
      stale,
      '"after":489',
      "the fixture is the real record, old anchor and all",
    );
    await Deno.writeTextFile(noticesFile(f.reg.conversationFile(ws)), stale);
    assertEquals(f.reg.notices(ws.id).length, 1, "the old record still reads");
    assert(
      session.rollout.root!.transcript.filter((m) => m.role !== "system").length <= 489,
      "the index anchor would have said 'at or past the end'",
    );

    assertEquals(
      f.reg.stalled(ws.id),
      undefined,
      "a two-day-old notice is not why a working root is idle",
    );
    assertEquals(f.reg.list().find((r) => r.id === ws.id)!.state, "idle", "nor on the panel");
    // PLACED BY TIME: older than every message, so above them — not at the bottom as the newest thing.
    const items = f.reg.items(ws.id);
    assertEquals(items.map((i) => i.kind), ["notice", "you", "agent"], JSON.stringify(items));
    assertEquals(items[0].at, 1790438967450);
  } finally {
    await f.cleanup();
    await llm.shutdown();
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
