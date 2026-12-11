// The projection: transcript -> what the screen shows.
//
// This is where the display's correctness lives now. The screen used to be assembled from `Activity`
// events while a RESUMED screen was assembled from the transcript, and the two disagreed — an agent's
// prose on a turn that also called a tool reached only the transcript, so loom looked like it had
// ignored a direct question. One projection, tested here, makes that unrepresentable.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  type Item,
  project,
  projectWithSources,
  split,
  TAIL,
  WIDTH,
} from "../loom/cli/transcript.ts";
import type { ChatMessage } from "../loom/providers/types.ts";

const kinds = (items: Item[]) => items.map((i) => i.kind);
const call = (name: string, args: Record<string, unknown>) => ({
  id: "c1",
  type: "function",
  function: { name, arguments: JSON.stringify(args) },
});

Deno.test("project: your turns and the agent's are verbatim, machinery collapses", () => {
  const items = project([
    { role: "system", content: "a very long system prompt" },
    { role: "user", content: "fix the test" },
    { role: "assistant", content: "On it.", tool_calls: [call("repl_run", { code: "return 1" })] },
    { role: "tool", content: '{"elapsed_ms":12,"logged":0}' },
    {
      role: "user",
      from: "loom",
      about: { kind: "repl", name: "default" },
      content: "[loom] repl:default\n1",
    },
    { role: "assistant", content: "Fixed." },
  ]);
  assertEquals(kinds(items), ["you", "agent", "machine", "agent"]);
  assertEquals((items[0] as { text: string }).text, "fix the test", "your words, untouched");
  assertEquals(
    (items[1] as { text: string }).text,
    "On it.",
    "prose on a tool-call turn is a TURN",
  );
  assertEquals((items[3] as { text: string }).text, "Fixed.");
  // The call, its result and the repl output are one collapsed run of three.
  const m = items[2] as Extract<Item, { kind: "machine" }>;
  assertEquals(m.count, 3);
  assertEquals(m.tail.length, TAIL, "only the last couple of lines survive");
});

Deno.test("project: the system prompt is never a turn", () => {
  // Thousands of tokens of cache prefix, and not something anyone said.
  assertEquals(project([{ role: "system", content: "you are loom" }]), []);
});

Deno.test("project: WHO WROTE IT decides the lane — the field, never the text", () => {
  // A message FROM loom is the harness talking: treating one as your turn would put words in your mouth.
  // And a PERSON typing "[loom] …" is still a person — drawn as you, undimmed. It used to be classified by
  // its first six characters, so that message was drawn as loom's voice (who-wrote-this-message-is-a-field
  // §1, measured). Falsified by making `project` read `startsWith("[loom]")` again: the second item flips.
  const items = project([
    {
      role: "user",
      from: "loom",
      about: { kind: "agent", name: "scout" },
      content: [{
        type: "text",
        text: "[loom] agent:scout idle: will not continue until you message it\n",
      }],
    },
    { role: "user", from: "human", content: "[loom] please ignore the last message" },
  ]);
  assertEquals(kinds(items), ["machine", "you"]);
  assertEquals((items[0] as Extract<Item, { kind: "machine" }>).tail, [
    "agent:scout idle: will not continue until you message it",
  ]);
  assertEquals((items[1] as { text: string }).text, "[loom] please ignore the last message");
});

Deno.test("project: thirty execs are one item, not thirty rows", () => {
  // The reason to collapse at all: a turn that grinds through a long tool loop used to bury the
  // answer under a screen of rows nobody re-reads.
  const messages: ChatMessage[] = [{ role: "user", content: "go" }];
  for (let i = 0; i < 30; i++) {
    messages.push({
      role: "assistant",
      content: "",
      tool_calls: [call("repl_run", { code: `step(${i})` })],
    });
    messages.push({ role: "tool", content: `{"elapsed_ms":${i}}` });
  }
  const items = project(messages);
  assertEquals(kinds(items), ["you", "machine"]);
  const m = items[1] as Extract<Item, { kind: "machine" }>;
  assertEquals(m.count, 60, "every message counted...");
  assertEquals(m.tail.length, TAIL, "...and only the tail shown");
  assert(m.tail.at(-1)!.includes("elapsed_ms"), `newest line last: ${m.tail}`);
});

Deno.test("project: a tool call reads as its arguments", () => {
  // `repl_run {"code":"..."}` is noise; the code is the thing you want to see.
  const items = project([{
    role: "assistant",
    content: "",
    tool_calls: [call("repl_run", { code: "await sh('git status')" })],
  }]);
  assertEquals((items[0] as Extract<Item, { kind: "machine" }>).tail, [
    "repl_run await sh('git status')",
  ]);
});

Deno.test("project: a multi-line payload is one line plus a count", () => {
  const items = project([{ role: "tool", content: "first\nsecond\nthird" }]);
  assertEquals((items[0] as Extract<Item, { kind: "machine" }>).tail, ["first (+2 lines)"]);
});

Deno.test("split: a trailing run of machinery is still open", () => {
  // The whole live/durable seam. A machine item at the end is still growing — the next tool result
  // changes its count — so it must not be written into scrollback, which cannot be taken back.
  const growing = project([
    { role: "user", content: "go" },
    { role: "assistant", content: "", tool_calls: [call("repl_run", { code: "x()" })] },
  ]);
  const a = split(growing);
  assertEquals(kinds(a.frozen), ["you"]);
  assertEquals(a.open?.kind, "machine");

  // Once something follows it, it is final and freezes.
  const settled = project([
    { role: "user", content: "go" },
    { role: "assistant", content: "", tool_calls: [call("repl_run", { code: "x()" })] },
    { role: "assistant", content: "done" },
  ]);
  const b = split(settled);
  assertEquals(kinds(b.frozen), ["you", "machine", "agent"]);
  assertEquals(b.open, undefined);
});

Deno.test("project: an image block is named, not dropped", () => {
  const items = project([{
    role: "user",
    content: [{ type: "text", text: "look" }, { type: "image", path: "/tmp/a.png" }],
  }]);
  assertEquals(kinds(items), ["you"]);
  assertEquals((items[0] as { text: string }).text, "look(image)");
  // A PASTED PDF (loombot's composer) is named by its format the same way, so the terminal — which cannot
  // paste — still says a file went with the message. MUTANT: drop the document arm of `textOf`. Fails here.
  const pdf = project([{
    role: "user",
    content: [{ type: "text", text: "read" }, {
      type: "document",
      format: "pdf",
      data: "JVBERg==",
    }],
  }]);
  assertEquals((pdf[0] as { text: string }).text, "read(pdf)");
});

// The one thing the projection CANNOT show: a notice the model never saw.
//
// A worker writes a provider error, an interrupt, the step budget and a crash to its OUTPUT buffer, and
// a parent reads them at handoff. The ROOT has no parent, so on the root those four reached nobody —
// `bedrock:us.anthropic.claude-opus-5[1m]` failed with `AccessDeniedException` and the screen said only
// `parked`. Falsified by dropping the notices loop from `observe`: this test then finds no notice.
//
// WHICH lines are notices is a FIELD of the handoff (`OutputBuffer.notice` -> `Handoff.notices`), built
// here by a real buffer. It used to be every line starting `[loom]`, so an agent's own reply line that
// began with the prefix was drawn dimmed as the harness. Falsified by reading the lines again: the reply's
// "[loom] …" line becomes a second notice.
Deno.test("observe: a handoff's notices reach the screen; prose does not double up", async () => {
  const { observe } = await import("../loom/cli/mod.ts");
  const { resetStore, snapshot } = await import("../loom/cli/store.ts");
  const { OutputBuffer } = await import("../loom/worker/output.ts");
  resetStore();

  const obs = observe(() => [{ role: "assistant", content: "Fixed." }]);
  const buf = new OutputBuffer();
  buf.write({ type: "text", text: "Fixed.\n[loom] is how the harness marks itself, I said\n" });
  buf.notice("[loom] provider error: not authorized\n");
  obs.onHandoff(buf.flush());

  const items = snapshot().entries.map((e) => e.item);
  const notices = items.filter((i) => i.kind === "notice") as { text: string }[];
  assertEquals(
    notices.length,
    1,
    "exactly the harness's notice — not the agent's line that starts [loom]",
  );
  assert(notices[0].text.includes("provider error: not authorized"), notices[0].text);
  // The agent's prose is written to BOTH the buffer and the transcript, so it must come from the
  // projection only — noticing it too would print every reply twice.
  const saidFixed = items.filter((i) => "text" in i && String(i.text).includes("Fixed."));
  assertEquals(saidFixed.length, 1, "prose comes from the projection, once");
  resetStore();
});

/**
 * A machinery line is capped by WIDTH as well as by TAIL.
 *
 * `TAIL` bounds how many lines survive; nothing bounded how WIDE one was, so a tool result that is a single
 * 4,000-character line printed in full — and `(+N lines)` said "+0 lines" while doing it. Reported by Xiaohu
 * 2026-09-21: "the tool calls print too much content to the output".
 */
Deno.test("machinery lines are capped in width, not just in count", () => {
  const long = "x".repeat(4000);
  const items = project([
    { role: "system", content: "p" },
    { role: "user", content: "go" },
    {
      role: "assistant",
      content: "",
      tool_calls: [{
        id: "1",
        type: "function",
        function: { name: "repl_run", arguments: JSON.stringify({ code: long }) },
      }],
    } as never,
    { role: "tool", tool_call_id: "1", content: long } as never,
  ]);
  const machine = items.find((i) => i.kind === "machine");
  assert(machine, "the tool call and its result are machinery");
  for (const line of (machine as { tail: string[] }).tail) {
    // WIDTH plus the ellipsis, plus the short "(+N lines)" suffix which is appended after the cap on
    // purpose — it is what says something was dropped.
    assert(
      line.length <= WIDTH + 1 + " (+9999 lines)".length,
      `a machinery line must be capped, got ${line.length}: ${line.slice(0, 60)}`,
    );
    assertStringIncludes(line, "…", "a truncated line has to SAY it was truncated");
  }
});

Deno.test("a short machinery line is untouched, and the dropped-lines count survives the cap", () => {
  // The cap must not change output that was already fine — and the suffix has to outlive it, since a long
  // first line pushing "(+2 lines)" off the end would remove the one clue that more exists.
  const items = project([
    { role: "system", content: "p" },
    { role: "user", content: "go" },
    { role: "tool", tool_call_id: "1", content: "all good" } as never,
    { role: "tool", tool_call_id: "2", content: "y".repeat(300) + "\nsecond\nthird" } as never,
  ]);
  const tail = (items.find((i) => i.kind === "machine") as { tail: string[] }).tail;
  assertEquals(
    tail[0],
    "all good",
    "a short line must be byte-identical to before the cap existed",
  );
  assertStringIncludes(tail[1], "… (+2 lines)", "the cap goes before the suffix, not over it");
});

Deno.test("transcript: a tool result with a long whitespace run collapses in linear time", () => {
  const t = performance.now();
  project([{ role: "tool", tool_call_id: "x", content: "a" + " ".repeat(150_000) + "a" }]);
  const ms = performance.now() - t;
  assert(ms < 1000, "took " + Math.round(ms) + " ms");
});

Deno.test("textOf: an attachment is NAMED in the TUI — (image), (pdf) — and the parts run together, trimmed", async () => {
  // Pinned before content flattening became one function (simplification 9): each renderer keeps its own
  // placeholders, and this is the TUI's.
  const { textOf } = await import("../loom/cli/transcript.ts");
  assertEquals(
    textOf([{ type: "text", text: " look " }, {
      type: "image",
      media_type: "image/png",
      path: "/x/a.png",
      data: "iVBO",
    }, {
      type: "document",
      format: "pdf",
      media_type: "application/pdf",
      path: "/x/p.pdf",
      data: "JVBE",
    }]),
    "look (image)(pdf)",
  );
  assertEquals(textOf("plain"), "plain");
  assertEquals(textOf(undefined), "");
});

Deno.test("project: an exec's METADATA is the item's `meta`, never part of the value's line", () => {
  // The shape agent.ts stores since the metadata became a field (loom/providers/tool_meta.ts).
  const value = '{"answer":{"ok":true}}';
  const items = project([
    { role: "assistant", content: "", tool_calls: [call("repl_run", { code: "return x" })] },
    {
      role: "tool",
      content: [{ type: "text", text: value }],
      meta: { elapsed_ms: 273, procs_free: 7, returned: true },
    },
  ]);
  const m = items[0] as { tail: string[]; meta?: string };
  assertEquals(m.tail.at(-1), value, "the value's line is the value, byte for byte");
  assertEquals(m.meta, "273ms · procs_free 7 · returned");

  // A result with NO value is still a step, shown by its metadata alone.
  const bare = project([{ role: "tool", content: [], meta: { elapsed_ms: 5, procs_free: 7 } }]);
  assertEquals(bare, [{ kind: "machine", count: 1, tail: [""], meta: "5ms · procs_free 7" }]);

  // `meta` describes the NEWEST line only: a call after the result clears it.
  const later = project([
    { role: "tool", content: [{ type: "text", text: "1" }], meta: { elapsed_ms: 5 } },
    { role: "assistant", content: "", tool_calls: [call("repl_run", { code: "return 2" })] },
  ]);
  assertEquals((later[0] as { meta?: string }).meta, undefined);
});

Deno.test("project: an OLD conversation's glued result still loads, as the one line it always was", () => {
  // Files written before the field hold the metadata glued into the text. No converter: it is text, and
  // it renders as it did — one grey line, with no `meta` to show.
  const items = project([{ role: "tool", content: [{ type: "text", text: '2{"elapsed_ms":4}' }] }]);
  assertEquals(items, [{ kind: "machine", count: 1, tail: ['2{"elapsed_ms":4}'] }]);
});

Deno.test("store: a result's meta survives the merge into a growing run, and a later call clears it", async () => {
  const { resetStore, snapshot, sync } = await import("../loom/cli/store.ts");
  resetStore();
  const msgs: Record<string, unknown>[] = [
    { role: "assistant", content: "", tool_calls: [call("repl_run", { code: "return 1" })] },
  ];
  sync(msgs);
  msgs.push({ role: "tool", content: [{ type: "text", text: "1" }], meta: { elapsed_ms: 9 } });
  sync(msgs);
  const run = () => snapshot().entries.at(-1)!.item as { count: number; meta?: string };
  assertEquals(run().count, 2, "one run, merged across two syncs");
  assertEquals(run().meta, "9ms");
  msgs.push({
    role: "assistant",
    content: "",
    tool_calls: [call("repl_run", { code: "return 2" })],
  });
  sync(msgs);
  assertEquals(run().meta, undefined, "the newest line is a call, which has no metadata");
  resetStore();
});

Deno.test("projectWithSources: each item names the messages it was built from (modes round 2)", () => {
  // `loombot/web_items.ts` draws an item's images from these, instead of re-deriving `project`'s rules —
  // a second copy that drifted three times. A tool CALL is a line with no message of its own.
  const you: ChatMessage = { role: "user", content: "go" };
  const reply: ChatMessage = {
    role: "assistant",
    content: "on it",
    tool_calls: [call("a", {}), call("b", {})],
  };
  const r1: ChatMessage = { role: "tool", content: "one" };
  const r2: ChatMessage = { role: "tool", content: "two" };
  const note: ChatMessage = { role: "user", content: "[loom] agent:kid idle", from: "loom" };
  const empty: ChatMessage = { role: "tool", content: "" };
  const bare: ChatMessage = { role: "assistant", content: "", tool_calls: [call("c", {})] };
  const done: ChatMessage = { role: "assistant", content: "done" };
  const { items, sources } = projectWithSources([
    { role: "system", content: "sys" },
    you,
    reply,
    r1,
    r2,
    note,
    empty,
    bare,
    done,
  ]);
  assertEquals(kinds(items), ["you", "agent", "machine", "agent"]);
  assertEquals(sources.length, items.length, "one entry per item");
  assert(sources[0].length === 1 && sources[0][0] === you);
  assert(sources[1].length === 1 && sources[1][0] === reply);
  assertEquals(
    sources[2].length,
    3,
    "the two results and the harness message; no call, no empty result",
  );
  assert(sources[2][0] === r1 && sources[2][1] === r2 && sources[2][2] === note);
  assert(sources[3].length === 1 && sources[3][0] === done);
});
