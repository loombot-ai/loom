// The frame: what may wrap, what may not, and where each thing sits.
//
// Two regions with OPPOSITE rules, which is the thing to keep straight:
//
//  - **Durable rows** (`<Static>`) are handed to the terminal unbroken, so the terminal wraps them and
//    re-wraps them on resize. ink is given a container wider than any terminal precisely so it does
//    not break them itself.
//  - **Live rows** are erased and redrawn, so they are fitted and must never wrap: ink erases the
//    number of rows it believes it wrote, and a wrapped row makes that count wrong.
//
// Measured in a PTY before any of this was written (20x80, one turn):
//   - with newline padding: ~780 newlines for a single drag-resize, 87% of scrollback blank, box
//     absent from the screen after one resize.
//   - without it: 87 newlines, no blank scrollback, box present with the typed buffer intact.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import type { Item } from "../loom/cli/transcript.ts";
import { moduleGraph } from "./module_graph.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const src = await Deno.readTextFile(new URL("../loom/cli/tui.tsx", import.meta.url));

/** Strip SGR. Built from a code point rather than a literal escape: a control character inside a
 * regex literal is a lint error, and suppressing it in five places is worse than one helper. */
const strip = (t: string) =>
  t.replace(new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g"), "");

Deno.test("cli: a user turn is a block; the agent's prose is plain", async () => {
  const { paint } = await import("../loom/cli/mod.ts");
  const you = paint({ kind: "you", text: "hello" });

  // Background AND foreground: a background alone inherits the theme's foreground, and a dark block
  // with dark text is unreadable on a light terminal.
  assertStringIncludes(you, "48;5;238");
  assertStringIncludes(you, "38;5;255");
  // `»` carries the same distinction without colour, so it survives a paste and a mono terminal.
  assertEquals(strip(you), "» hello");

  // No padding and no hand-wrapping — both freeze the width they were written at. Padding leaves
  // literal spaces that wrap into ragged half-highlighted rows once you narrow the window, and
  // `\x1b[K` (which would let the terminal fill the row instead) is stripped by ink: verified, our
  // `\x1b[0m` came back out as `\x1b[39m\x1b[49m` and the EL was gone.
  assert(!/ {4}/.test(you), "no runs of literal spaces");
  assert(!you.includes("\x1b[K"), "ink strips EL, so it must not be relied on");
  const long = paint({ kind: "you", text: "x".repeat(400) });
  assertEquals(strip(long), "» " + "x".repeat(400), "not broken, not cut");

  // A Ctrl-J message keeps its own newlines, indented under the marker.
  assertEquals(
    strip(paint({ kind: "you", text: "first\nsecond" })),
    "» first\n  second",
  );

  const agent = paint({ kind: "agent", text: "hi there" });
  assert(
    !agent.includes("48;5;"),
    "no block on the agent's prose, so the contrast means something",
  );
  assert(!agent.includes("»"), "and no marker, which belongs to you");
});

Deno.test("cli: a collapsed run shows how much there was, then the tail", async () => {
  const { paint } = await import("../loom/cli/mod.ts");
  const grey = paint({
    kind: "machine",
    count: 31,
    tail: ["repl_run step(30)", "{elapsed_ms:12}"],
  });
  assertStringIncludes(grey, "\x1b[2m", "grey, because none of it is the conversation");
  assertStringIncludes(grey, "[31 worker messages…]", "the count is what carries information");
  assertStringIncludes(grey, "repl_run step(30)");
  assertEquals(grey.split("\n").length, 3, "a head and TAIL lines, never more");
  // Singular reads as English rather than "1 worker messages".
  assertStringIncludes(paint({ kind: "machine", count: 1, tail: ["x"] }), "[1 worker message…]");
});

Deno.test("cli: colour is applied per ROW, not around the block", async () => {
  // ink re-emits SGR for every row it draws and does not carry ours across a line break — measured. So
  // one pair of codes around a multi-line block colours only its first line, which is how a collapsed
  // run ended up with a grey head and plain tail lines ("repl 'repl':== replay == (+83 lines)" showing
  // up at full contrast), and how a multi-line message lost its background after row one.
  const { paint } = await import("../loom/cli/mod.ts");

  const grey = paint({
    kind: "machine",
    count: 3,
    tail: ["repl 'repl':== replay == (+83 lines)", "{elapsed_ms:9}"],
  });
  const greyRows = grey.split("\n");
  assertEquals(greyRows.length, 3);
  for (const row of greyRows) {
    assert(row.startsWith("\x1b[2m"), `row not dimmed: ${JSON.stringify(row)}`);
    assert(row.endsWith("\x1b[22m"), `row does not close the attribute: ${JSON.stringify(row)}`);
  }

  const block = paint({ kind: "you", text: "first\nsecond\nthird" }).split("\n");
  assertEquals(block.length, 3);
  for (const row of block) {
    assertStringIncludes(row, "48;5;238", `row lost the background: ${JSON.stringify(row)}`);
    assertStringIncludes(row, "38;5;255", `row lost the foreground: ${JSON.stringify(row)}`);
  }
});

Deno.test("cli: a blank line marks a change of speaker, and only that", async () => {
  // Spacing is a property of the SEQUENCE. When it lived in the per-turn renderer it prepended a
  // newline to everything, which double-spaced a run of eight agent replies into what read as eight
  // separate answers.
  const { spaced } = await import("../loom/cli/mod.ts");
  const you: Item = { kind: "you", text: "q" };
  const agent: Item = { kind: "agent", text: "a" };
  const machine: Item = { kind: "machine", count: 1, tail: ["x"] };

  assertEquals(spaced(undefined, you), false, "nothing above the first line to separate from");
  assertEquals(spaced(agent, you), true, "air at the change of speaker");
  assertEquals(spaced(you, agent), true, "and on the way back");
  assertEquals(spaced(you, you), false, "none between two of your own turns");
  assertEquals(spaced(agent, agent), false, "none inside a run of loom talking");
  // Machinery is loom's voice, not a third one: a grey line between two replies must not split one
  // stretch in half.
  assertEquals(spaced(agent, machine), false);
  assertEquals(spaced(machine, agent), false);
  assertEquals(spaced(machine, you), true);
});

Deno.test("store: the record is a projection, appended to and never rewritten", async () => {
  const { resetStore, snapshot, sync, notice } = await import("../loom/cli/store.ts");
  resetStore();

  sync([{ role: "user", content: "go" }]);
  assertEquals(snapshot().entries.map((e) => e.item.kind), ["you"]);

  // Only what is NEW is folded in — the same transcript twice must not duplicate anything.
  sync([{ role: "user", content: "go" }]);
  assertEquals(snapshot().entries.length, 1, "idempotent on an unchanged transcript");

  sync([
    { role: "user", content: "go" },
    { role: "assistant", content: "", tool_calls: [{ function: { name: "repl_run" } }] },
  ]);
  assertEquals(snapshot().entries.map((e) => e.item.kind), ["you", "machine"]);
  const id = snapshot().entries[1].id;

  // More machinery merges into the open run rather than appending — and keeps its identity, so
  // `<Static>` does not treat a growing group as a new row.
  sync([
    { role: "user", content: "go" },
    { role: "assistant", content: "", tool_calls: [{ function: { name: "repl_run" } }] },
    { role: "tool", content: "{}" },
  ]);
  assertEquals(snapshot().entries.length, 2, "still one collapsed run");
  assertEquals(snapshot().entries[1].id, id, "and the same entry");

  // A notice interleaves in arrival order: it is the driver talking, with no transcript to come from.
  notice("interrupted");
  assertEquals(snapshot().entries.at(-1)!.item.kind, "notice");
  resetStore();
});

Deno.test("store: compaction does not rewrite the screen", async () => {
  // Compaction REPLACES a span of the transcript with a summary, so it can get shorter. Scrollback is
  // a historical record and `<Static>` cannot take a row back, so the view is an append-only
  // projection rather than a mirror: the model's context shrinks, what you already read stays.
  const { resetStore, snapshot, sync } = await import("../loom/cli/store.ts");
  resetStore();
  sync([
    { role: "user", content: "one" },
    { role: "assistant", content: "first answer" },
    { role: "user", content: "two" },
    { role: "assistant", content: "second answer" },
  ]);
  const before = snapshot().entries.length;
  assertEquals(before, 4);

  // The transcript is compacted down to a summary plus the last turn.
  sync([{ role: "user", content: "[loom] summary of earlier turns" }]);
  assertEquals(snapshot().entries.length, before, "nothing re-emitted, nothing removed");

  // ...and growth from the new, shorter transcript still lands.
  sync([
    { role: "user", content: "[loom] summary of earlier turns" },
    { role: "assistant", content: "third answer" },
  ]);
  assertEquals(snapshot().entries.length, before + 1);
  assertEquals((snapshot().entries.at(-1)!.item as { text: string }).text, "third answer");
  resetStore();
});

Deno.test("cli: the prompt marker is constant; busy is a word in the status row", async () => {
  // `»` is ALWAYS the prompt. It was briefly replaced by `···` while working, which removed the
  // "this is where you type" affordance at the moment reassurance is wanted — and you can still type
  // then, so the prompt was lying about it.
  // What it LOOKS like — green, and unchanged while working — is drawn and checked in tui_render_test.
  const { resetStore, setBusy, snapshot } = await import("../loom/cli/store.ts");
  resetStore();
  assertEquals(snapshot().busy, false, "a fresh session is waiting for you");
  setBusy(true);
  assertEquals(snapshot().busy, true);
  resetStore();
});

Deno.test("status: the row is built, never truncated", async () => {
  // formatStatus used to take a width and cut the line to `width - 1`. Same bug, same fix: it is one
  // of the rows ink wraps, so ink counts it.
  const { formatStatus } = await import("../loom/cli/status.ts");
  const wide = {
    repls: 4,
    running: 2,
    status: "running" as const,
    agents: 3,
    procsUsed: 9,
    procBudget: 24,
    context: 99_000,
    contextLimit: 120_000,
    compacting: 0,
    cacheRead: 88_000,
    cacheWrite: 4_000,
  };
  const line = formatStatus(wide);
  assert(line.length > 60, `the whole row is emitted, uncut: ${line}`);
  assert(!line.includes("…"), "no ellipsis: nothing is being truncated");
  assertStringIncludes(line, "running");
  assertStringIncludes(line, "4 repls (2 mid-exec)");
  assertStringIncludes(line, "ctx 99.0k/120k");
});

Deno.test("retry: the backoff notice is grey", async () => {
  // Ten retries at full contrast read as ten errors. It is machinery, so it is dim — and it must stay
  // on stderr, where task-mode and gym runs can still see it. Observed on the notice backoffMs actually
  // PRINTS, and on the module graph retry.ts loads — it used to slice retry.ts's text from its first
  // `console.error(` and search for the escape codes and an import line.
  const { backoffMs } = await import("../loom/providers/retry.ts");
  const said: string[] = [];
  const real = console.error;
  console.error = (...a: unknown[]) => void said.push(a.join(" "));
  try {
    backoffMs(0, "probe");
  } finally {
    console.error = real;
  }
  assertEquals(said.length, 1, "one notice per retry, on stderr");
  assert(
    said[0].startsWith("\x1b[2m"),
    "the retry notice should be dimmed: " + JSON.stringify(said[0]),
  );
  assert(said[0].endsWith("\x1b[22m"), "and should reset the attribute afterwards");
  const graph = await moduleGraph(new URL("../loom/providers/retry.ts", import.meta.url).pathname);
  assertEquals(
    graph.loaded.filter((m) => m.includes("/loom/cli/")),
    [],
    "a provider must not load the terminal driver",
  );
});

Deno.test("tui: <Static> is never unmounted — the pager is a SIBLING, not a replacement", () => {
  // A crash fix with a structural invariant, so it is checked structurally — and it is the one claim
  // here that STAYS a source check. Measured 2026-09-26: wrapping `<Static>` in `mode.kind === "input" &&`
  // (unmounting it under an overlay) passes every test in tui_render_test.ts, because the fault needs a
  // freed yoga node REUSED by heap churn, which a short test does not produce. Nothing on screen differs
  // until the WASM heap faults, so there is no frame to assert on.
  //
  // ink records the `<Static>` node once (`finalizeInitialChildren` → `rootNode.staticNode`) and never
  // clears that reference. Unmounting it runs `cleanupYogaNode` → `freeRecursive()`, and every later
  // render still reads the freed node:
  //
  //   renderer() → new Output({ width: node.staticNode.yogaNode.getComputedWidth(), … })
  //
  // A freed yoga node does not throw. Measured directly against yoga-layout 3.2.1: it returns 0, and
  // after enough heap churn it returns garbage — 8589934592 in one run — which ink passes to `Output`
  // as a width, and the WASM heap faults with "memory access out of bounds". Reported from
  // `getComputedWidth` in `renderer`, at row 66 of a 579-row page: the read is only fatal once the
  // freed region has been reused, so it takes a few keystrokes of node churn to land.
  //
  // So an early `return <Pager …>` — which is how this was written — is the bug, and nothing else in
  // the file can be allowed to reintroduce it.
  const body = src.slice(src.indexOf("function App("));
  const early = [...body.matchAll(/return\s*<(Pager|Picker)\b/g)].map((m) => m[1]);
  assertEquals(
    early,
    [],
    "an overlay must not replace the tree: that unmounts <Static> and frees a node ink keeps reading",
  );
  // Both overlays are rendered inside the same fragment as the Static node.
  const stat = body.indexOf("<Static items=");
  assert(stat !== -1, "the Static node should still be here");
  assert(body.indexOf("<Pager ", stat) > stat, "the pager renders after the Static node");
  assert(body.indexOf("<Picker ", stat) > stat, "and so does the picker");
  // The live region is HIDDEN rather than unmounted, for the same reason.
  assert(
    /display=\{mode\.kind === "input" \? "flex" : "none"\}/.test(body),
    "the live region is hidden with display:none, not unmounted",
  );
});

Deno.test("tui: quitting while busy is not the keyboard's path any more", () => {
  // `main.ts` still warns, because two exits CANNOT be declined — stdin closing on a pipe and a
  // session switch both leave no UI to say it in, and `end()` still has to wait for the turn rather
  // than discard its work. What must not come back is the keyboard reaching that line: the whole
  // point is that Ctrl-D no longer commits to an exit it cannot show you the result of.
  const main = Deno.readTextFileSync(new URL("../loom/main.ts", import.meta.url));
  assertStringIncludes(main, "if (session.busy)", "the warning is still there for the pipe path");
  // The UI's own guard, the one that handles a keypress, is drawn and checked in tui_render_test.ts
  // ("Ctrl-D mid-turn is DECLINED").
});

Deno.test("store: two sends in one held turn both draw as queued, and each draws once after the drain", async () => {
  // The bug the old single echo had: `session.send` pushes onto the root's input queue, drained at the
  // next turn boundary, and the echo held ONE string — so a second send overwrote the first, which was
  // then on screen nowhere until the drain. Now the store draws the root's own `queuedInputs`.
  //
  // A REAL root, its first provider call held on a gate so the turn stays in flight; wired through the
  // same `observe` main.ts uses, and `refresh()` after each send exactly as `submit` does.
  //
  // MUTANT: keep only the last queued item in `sync` (the single echo). The first assertion fails.
  const { resetStore, snapshot, refresh } = await import("../loom/cli/store.ts");
  const { observe } = await import("../loom/cli/mod.ts");
  const { Rollout, DEFAULT_MAX_CONTEXT } = await import("../loom/worker/rollout.ts");
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let calls = 0;
  const { BEDROCK_LIMITS } = await import("../loom/providers/attachment_limits.ts");
  const provider = {
    attachmentLimits: BEDROCK_LIMITS,
    async generate() {
      calls++;
      if (calls === 1) await gate;
      return { text: "reply " + calls, toolCalls: [] };
    },
  };
  const workdir = await scratchDir("loom-tui-queued-");
  const rollout = new Rollout({
    task: "",
    workdir,
    logDir: workdir + "/logs",
    // deno-lint-ignore no-explicit-any
    provider: provider as any,
    maxContext: DEFAULT_MAX_CONTEXT,
    rolloutTtlSec: 60,
    mode: "interactive",
  });
  resetStore();
  const yous = () =>
    snapshot().entries.filter((e) => e.item.kind === "you").map((e) =>
      (e.item as { text: string }).text
    );
  const queued = () =>
    snapshot().queued.map((it) =>
      (it as { kind: string; text: string }).kind + ":" + (it as { text: string }).text
    );
  try {
    const root = rollout.start();
    observe(() => root.transcript, () => root.queuedInputs);
    root.send("first");
    refresh();
    for (let i = 0; i < 200 && calls < 1; i++) await new Promise((r) => setTimeout(r, 10));
    assertEquals(calls, 1, "the first turn is in flight, held");
    root.send("SEND-ONE");
    refresh();
    root.send("SEND-TWO");
    refresh();
    assertEquals(
      queued(),
      ["you:SEND-ONE", "you:SEND-TWO"],
      "BOTH sends draw, in order, as your turns",
    );
    assertEquals(yous(), ["first"], "and neither is in scrollback yet");

    release();
    for (let i = 0; i < 300 && !JSON.stringify(root.transcript).includes("SEND-TWO"); i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    refresh();
    assertEquals(queued(), [], "read: nothing is drawn as queued");
    assertEquals(
      yous(),
      ["first", "SEND-ONE", "SEND-TWO"],
      "each is an ordinary row, exactly once",
    );
  } finally {
    release();
    await rollout.close();
    resetStore();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

Deno.test("cli: a result's metadata is its OWN row, italic and marked, apart from the value", async () => {
  const { paint, META_ON, META_OFF } = await import("../loom/cli/mod.ts");
  const rows = paint({
    kind: "machine",
    count: 2,
    tail: ["repl_run return x", '{"answer":{"ok":true}}'],
    meta: "273ms · procs_free 7",
  }).split("\n");
  assertEquals(rows.length, 4, "head, two tail lines, and the metadata row");
  assertStringIncludes(rows[2], '{"answer":{"ok":true}}');
  assert(!rows[2].includes("273ms"), "the value's row does not carry the metadata");
  assertStringIncludes(rows[3], "└ " + META_ON + "273ms · procs_free 7" + META_OFF);
  // A value-less result prints no empty row for its value: only the metadata.
  const bare = paint({ kind: "machine", count: 1, tail: [""], meta: "5ms" }).split("\n");
  assertEquals(bare.length, 2);
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
