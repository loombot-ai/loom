// The TUI's layout and keys, checked on what it DRAWS: the real ink tree rendered into a fake terminal
// (`tui_rig.ts`), driven by a real Session on a scripted provider, and read back as screen rows.
//
// These replace tests that read `loom/cli/tui.tsx` as text — "`<SystemLine` comes before `<InputBox`
// in the source", "the string `dimColor` appears between these two markers". Each of those passed
// whether or not the frame looked that way, and broke on a refactor that changed nothing on screen.
import { assert, assertEquals } from "@std/assert";
import { KEY, openTui, type Tui } from "./tui_rig.ts";
import { COMMANDS } from "../loom/cli/commands.ts";
import { display } from "../loom/cli/tui.tsx";
import { removeScratchAtEnd } from "./fixtures/scratch.ts";

/** A turn that holds its exec open for `ms`, so the frame can be read MID-turn. */
const slowExec = (ms: number, tail = "") => ({
  tool: "repl_run",
  args: { code: `await new Promise((r) => setTimeout(r, ${ms})); return 42${tail}` },
});

/** The visible screen down to its last non-blank row: the log, then the live region, box last. */
const shown = (t: Tui) => {
  const s = t.vt.screen();
  while (s.length && s.at(-1) === "") s.pop();
  return s;
};
const statusRow = (t: Tui) => shown(t).findIndex((l) => /^ {2}(running|idle|thinking)\b/.test(l));
const CLEAR_TERMINAL = "\x1b[2J";

Deno.test("tui: the frame is log, open machinery, air, status, air, box — and the box is last", async () => {
  // Placement is the feature. The box must be the LAST row ink draws, or the live region stops being
  // the last thing written and every erase lands somewhere else. State (the status row) goes below
  // events (the collapsed run), because the eye looks for the newest event where the log ends. One
  // blank row — air, not a drawn rule — on each side of the status row; a `<Text>` with no child is
  // height zero and draws nothing, which is how this row disappeared twice.
  const t = await openTui([slowExec(1500), { final: "done" }], { cols: 60 });
  try {
    t.type("go" + KEY.enter);
    await t.until("the open run and a running status", (t) => {
      const s = shown(t);
      return s.some((l) => l.includes("[1 worker message")) && statusRow(t) > 0;
    });
    const s = shown(t);
    const you = s.indexOf("» go");
    const run = s.findIndex((l) => l.includes("[1 worker message"));
    const status = statusRow(t);
    const box = s.length - 1;
    assert(you >= 0 && you < run, "your turn is in the log, above the open run:\n" + s.join("\n"));
    assert(run < status, "the open run sits above the status row");
    assertEquals(s[status - 1], "", "air above the status row");
    assertEquals(s[status + 1], "", "air below it");
    assertEquals(status + 2, box, "and then the box");
    assertEquals(s[box], "»", "the box is the last row drawn");
    // The open run is machinery, so it is grey; the status row and the box are not.
    for (let i = run; i < status - 1; i++) assert(t.vt.style(i).dim, `machinery row ${i} is grey`);
    assert(!t.vt.style(box).dim, "the box is not");
  } finally {
    await t.close();
  }
});

Deno.test("tui: the air above the box does not depend on who spoke last", async () => {
  // What this REPLACES: the same blank row, skipped when you had just spoken. As a SECTION boundary it
  // is structural — the status row sits between the log and the box either way.
  const t = await openTui([{ final: "the agent's answer" }], { cols: 60 });
  try {
    const air = (what: string) => {
      const s = shown(t);
      const status = statusRow(t);
      assertEquals([s[status - 1], s[status + 1]], ["", ""], `air around the status row ${what}`);
      assertEquals(s.at(-1), "»", `and the box last ${what}`);
    };
    air("before anything is said");
    t.type("a question" + KEY.enter);
    await t.until("the answer", (t) => shown(t).some((l) => l.includes("the agent's answer")));
    await t.settle();
    air("after the agent spoke");
  } finally {
    await t.close();
  }
});

Deno.test("tui: your turn is drawn ONCE, from the transcript — never echoed", async () => {
  // One path to the screen. Echoing locally is how the display grew a second account of the
  // conversation, and the two accounts then disagreed.
  const t = await openTui([{ final: "ok" }], { cols: 60 });
  try {
    t.type("hello there" + KEY.enter);
    await t.until("the reply", (t) => t.vt.all().includes("ok"));
    await t.settle();
    assertEquals(t.vt.all().filter((l) => l === "» hello there").length, 1, t.vt.all().join("\n"));
  } finally {
    await t.close();
  }
});

Deno.test("tui: the prompt marker is a constant green », and busy is a WORD in the status row", async () => {
  // `»` is ALWAYS the prompt. It was briefly replaced by `···` while working, which removed "this is
  // where you type" at the moment reassurance is wanted — and you can still type then.
  const t = await openTui([slowExec(1200), { final: "done" }], { cols: 60 });
  try {
    const marker = (when: string) => {
      const s = shown(t);
      assert(s.at(-1)!.startsWith("»"), `the box starts with » ${when}`);
      assertEquals(t.vt.style(s.length - 1).fg, "32", `and it is green ${when}`);
    };
    marker("at rest");
    t.type("go" + KEY.enter);
    await t.until("running", (t) => shown(t)[statusRow(t)]?.trim().startsWith("running"));
    marker("while the agent works");
    await t.until("done", (t) => t.vt.all().includes("done"));
    await t.until("idle", (t) => shown(t)[statusRow(t)]?.trim().startsWith("idle"));
    marker("after");
  } finally {
    await t.close();
  }
});

Deno.test("tui: an open menu takes the place of the air and status row, at a CONSTANT height", async () => {
  // The menu is derived from the line on every frame, never stored — so it follows a paste or a
  // recall. It takes the three rows it displaces (air, status, air) rather than pushing the box down,
  // and it is MENU_ROWS tall whatever the filter leaves, so typing a command never resizes the frame.
  const t = await openTui([{ final: "ok" }], { cols: 60 });
  try {
    const rest = shown(t).length;
    t.type("/");
    await t.until("the menu", (t) => shown(t).some((l) => l.includes("/help")));
    assertEquals(statusRow(t), -1, "the status row yields to the menu");
    assertEquals(shown(t).length, rest, "the menu costs exactly the rows it displaced");
    t.type("he");
    await t.until("the filtered menu", (t) => !shown(t).some((l) => l.includes("/jobs")));
    assert(shown(t).some((l) => l.includes("/help")), "the match is still listed");
    assertEquals(shown(t).length, rest, "filtering the list does not change the frame's height");
    // Esc dismisses it for THIS text, and ANY edit clears the dismissal — including one that comes back
    // to the same text, or Esc on "/he" would suppress the menu for "/he" for the rest of the session.
    t.type(KEY.esc);
    await t.until("the dismissal", (t) => statusRow(t) > 0);
    t.type("l");
    await t.until(
      "the menu again, after an edit",
      (t) => shown(t).some((l) => l.includes("/help")),
    );
    t.type("\x7f"); // backspace: the line is "/he" again
    await t.settle();
    assertEquals(statusRow(t), -1, "the dismissed text, retyped, gets its menu back");
    assert(shown(t).some((l) => l.includes("/help")));
  } finally {
    await t.close();
  }
});

Deno.test("tui: no live row is full width, the input WRAPS, and a durable row reaches the terminal unbroken", async () => {
  // A row of exactly `columns` characters costs the terminal two physical rows while ink counts one,
  // so `log-update` erases one row too few per repaint and the leftovers stack: every live row is laid
  // out to `columns - 1`. Inside that, ink wraps — nothing is cut to the width by hand, because a row
  // sized to the width is re-wrapped by the TERMINAL the moment the window narrows.
  //
  // The log is the opposite: `<Static>` never re-renders, so a line ink broke at today's width would
  // stay broken after a resize. A durable row is written as ONE line and the terminal wraps it.
  const COLS = 40;
  const reply = "done " + "word ".repeat(20).trim();
  const t = await openTui([slowExec(5000), { final: reply }], {
    cols: COLS,
  });
  try {
    t.type("go" + KEY.enter);
    await t.until("the open run", (t) => shown(t).some((l) => l.includes("worker message")));
    // A queued turn holding one long unbroken token: ink must hard-wrap it, at exactly the width it
    // lays the live region out to — so this is the row that shows what that width is.
    t.type("q".repeat(100) + KEY.enter);
    await t.until("the queued turn", (t) => shown(t).some((l) => l.includes("queued — read at")));
    const long = "x".repeat(90);
    t.type(long);
    // Counted on the box's rows only: "mid-exec" in the status row has an x of its own.
    const inBox = (t: Tui) => shown(t).filter((l) => /^(» | {2})x+$/.test(l));
    await t.until("the whole input", (t) => inBox(t).join("").split("x").length - 1 === 90);
    // The LIVE region: from the queued turn down. Rows above it are the log, which may be full width.
    const s = shown(t);
    const live = s.slice(s.findIndex((l) => l.startsWith("» qqq"))); // queued turns open the region
    assert(shown(t)[statusRow(t)].trim().startsWith("running"), "and the turn is still open");
    const tooWide = live.filter((l) => l.length >= COLS);
    assertEquals(tooWide, [], "no live row may reach the full width");
    assert(
      inBox(t).length >= 3,
      "90 characters in 39 columns wrap onto three rows, all visible",
    );
    await t.until("the reply", (t) => t.vt.all().some((l) => l.startsWith("done word")), 8000);
    assert(
      t.written.some((w) => w.includes(reply + "\n")),
      "the reply is written as one line, for the terminal to wrap",
    );
    assert(!t.vt.all().includes(reply), "and the terminal did wrap it: it does not fit in 40");
  } finally {
    await t.close();
  }
});

Deno.test("tui: the live region never outgrows the terminal — queued turns and a long paste are budgeted", async () => {
  // At `rows` or more, ink stops erasing and rewrites clearTerminal + the whole log per keystroke.
  // So the input box gets what is LEFT after the machinery it draws and every queued turn with its
  // note: those rows are charged against the budget, and drawn exactly as charged.
  const ROWS = 16;
  const t = await openTui([slowExec(1500), { final: "first answer" }, { final: "more" }], {
    cols: 60,
    rows: ROWS,
  });
  try {
    t.type("go" + KEY.enter);
    await t.until("the open run", (t) => shown(t).some((l) => l.includes("worker message")));
    t.type("second" + KEY.enter);
    await t.until("the queued turn", (t) => shown(t).some((l) => l.includes("queued — read at")));
    const s = shown(t);
    const queuedAt = s.indexOf("» second");
    const runAt = s.findIndex((l) => l.includes("worker message"));
    assert(queuedAt >= 0 && queuedAt < runAt, "your queued turn is drawn above the machinery");
    assert(!t.vt.style(queuedAt).dim, "not grey: it is the conversation, not machinery");
    const before = t.written.length;
    t.type(Array.from({ length: 40 }, (_, i) => "line " + i).join("\n"));
    await t.until("the paste", (t) => shown(t).some((l) => l.includes("line 39")));
    await t.settle();
    const cleared = t.written.slice(before).filter((w) => w.includes(CLEAR_TERMINAL));
    assertEquals(cleared.length, 0, "the frame stayed under the terminal's height: no full redraw");
    assert(shown(t).some((l) => l.includes("queued — read at")), "the queued note is still drawn");
    assert(shown(t).some((l) => l.includes("worker message")), "and so is the machinery");
    // Drained — read at the next turn boundary — each queued turn becomes an ordinary row, exactly once.
    await t.until("the answer", (t) => t.vt.all().includes("first answer"), 8000);
    await t.until("the queue empty", (t) => !shown(t).some((l) => l.includes("queued — read at")));
    assertEquals(
      t.vt.all().filter((l) => l === "» second").length,
      1,
      "drawn once after the drain",
    );
  } finally {
    await t.close();
  }
});

Deno.test("tui: an idle frame is not redrawn — the status row has no timer of its own", async () => {
  // It re-renders because the store commits, which is when its counts change. An interval would
  // repaint the live region while you type, and for nothing most of the time.
  const t = await openTui([{ final: "ok" }], { cols: 60 });
  try {
    await t.settle(200);
    const n = t.written.length;
    await t.settle(700);
    assertEquals(t.written.length, n, "nothing was written while nothing happened");
  } finally {
    await t.close();
  }
});

// --- Overlays: the pager and the session picker ------------------------------------------------------

/** The pager's or picker's footer: `at/total`. */
const footerRow = (t: Tui) => t.vt.screen().findIndex((l) => /^\s*\d+\/\d+\b/.test(l));

Deno.test("tui: an overlay takes the ALTERNATE screen, and gives the conversation back untouched", async () => {
  // The pager used to draw in the live region: a frame `rows - 6` tall scrolled the log up, and `q`
  // left the prompt near the top with the scrolled-off conversation unrecoverable. On the alternate
  // screen the overlay has a screen to itself, and leaving it restores the primary exactly — `less`.
  const t = await openTui([{ final: "the answer" }], { cols: 60, rows: 16 });
  try {
    t.type("a question" + KEY.enter);
    await t.until("the answer", (t) => t.vt.all().includes("the answer"));
    await t.settle();
    const before = t.vt.screen();
    const log = t.vt.all();
    t.type("/prompt" + KEY.enter);
    await t.until("the pager", (t) => t.vt.altScreen && footerRow(t) > 0);
    // Going in, the live region is erased FIRST, so the restored screen ends at the log and the prompt
    // is drawn fresh under it instead of twice. Nothing of the pager is on the primary screen.
    const primary = t.vt.all();
    assertEquals(primary, log.slice(0, primary.length), "the primary keeps the log, as it was");
    assert(primary.includes("the answer") && !primary.includes("»"), "minus the live region");
    assert(!primary.some((l) => l.includes("j/k")), "and none of the pager");
    await t.press(..."jjjjjG");
    await t.settle();
    t.type("q");
    await t.until("the box back", (t) => !t.vt.altScreen && shown(t).at(-1) === "»");
    await t.settle();
    assertEquals(t.vt.screen(), before, "the primary screen is exactly as it was");
  } finally {
    await t.close();
  }
});

Deno.test("tui: <Static> stays mounted through an overlay — what arrives meanwhile is held, then drawn once", async () => {
  // A crash fix. Returning the pager IN PLACE of the tree unmounted `<Static>`, whose yoga node ink keeps
  // reading: freed WASM memory, and "memory access out of bounds" a few keystrokes later. The overlay is
  // a sibling, and durable rows that land while it is up are HELD — written to the alternate screen they
  // would vanish with it — and drawn to the conversation when it closes.
  const t = await openTui([slowExec(600), { final: "late answer" }, { final: "second answer" }], {
    cols: 60,
    rows: 16,
  });
  try {
    t.type("go" + KEY.enter);
    await t.until("the open run", (t) => shown(t).some((l) => l.includes("worker message")));
    t.type("/prompt" + KEY.enter);
    await t.until("the pager", (t) => t.vt.altScreen && footerRow(t) > 0);
    // Churn the pager's nodes while the turn finishes underneath it.
    for (let i = 0; i < 20; i++) await t.press(i % 2 ? "j" : "k");
    await t.press("G", "g");
    await t.until("the turn over", (t) => !t.session.busy, 8000);
    await t.settle(150);
    assert(
      !t.vt.all().includes("late answer"),
      "held while the overlay is up, not written under it",
    );
    t.type("q");
    await t.until("the held answer", (t) => t.vt.all().includes("late answer"));
    // And the conversation carries on after it: <Static> still works.
    t.type("again" + KEY.enter);
    await t.until("the next answer", (t) => t.vt.all().includes("second answer"));
    await t.settle();
    const log = t.vt.all();
    for (const row of ["» go", "late answer", "» again", "second answer"]) {
      assertEquals(log.filter((l) => l === row).length, 1, `${row} is drawn exactly once`);
    }
    assert(log.indexOf("late answer") < log.indexOf("» again"), "in order");
  } finally {
    await t.close();
  }
});

Deno.test("tui: the pager is a CONSTANT height, however short the page", async () => {
  // Padded to the viewport, so a short page does not shrink the frame (and the footer stays put).
  // `rows - 3`: a header, the slots, a footer, and one row of slack — at exactly `rows` ink stops
  // erasing and rewrites clearTerminal + the whole log per keystroke.
  const ROWS = 20;
  const t = await openTui([{ final: "ok" }], { cols: 60, rows: ROWS });
  try {
    t.type("/jobs" + KEY.enter);
    await t.until("the pager", (t) => t.vt.altScreen && footerRow(t) > 0);
    assertEquals(footerRow(t), ROWS - 2, "the footer sits below a full viewport of slots");
  } finally {
    await t.close();
  }
});

Deno.test("tui: `/prompt` breaks a long line at a SPACE, and never inside a word", async () => {
  // THE BUG XIAOHU SAW. A `/prompt` line is one paragraph — a schema description runs to 735 characters
  // and the prompt's verb tier carries `help(search)`'s 1,260 — and the pager chopped every row at
  // exactly `cols` code points, mid-word. He read `search(pat` / `tern` in a saved `/prompt` and went
  // looking for the line-continuation backslash that had "eaten" the newline. Nothing was missing.
  //
  // Drawn at 199 columns on purpose: no single token in the page is that wide, so every break has a
  // space to land on and "a full row ends with a space" is exact rather than approximate.
  const COLS = 200;
  const t = await openTui([{ final: "ok" }], { cols: COLS, rows: 20 });
  try {
    t.type("/prompt" + KEY.enter);
    await t.until("the pager", (t) => t.vt.altScreen && footerRow(t) > 0);
    const cmd = COMMANDS.find((c) => c.name === "prompt")!;
    const page = (await cmd.run({ session: t.session, arg: "" })).page ?? "";
    const width = COLS - 1;
    const lines = page.split("\n");
    assert(
      Math.max(...lines.map((l) => [...l].length)) > width,
      "the page really does hold lines wider than a row",
    );
    const { rows: want, startOf } = display(lines, width, "word");
    // A newline the TEXT carries is not a wrap and is not this function's business — the library's own
    // README.md is hand-wrapped at ~103 columns, so its prose arrives in the prompt as several lines that
    // end mid-sentence (at spaces). Only the boundaries BETWEEN those lines are wraps.
    const textLines = new Set(startOf);
    for (let i = 0; i < want.length - 1; i++) {
      if (textLines.has(i + 1)) continue;
      if ([...want[i]].length === width) {
        assert(
          want[i].endsWith(" "),
          `a full row ends at a space, not mid-word: …${want[i].slice(-24)}`,
        );
      }
      assert(
        !(/\w$/.test(want[i]) && /^\w/.test(want[i + 1])),
        `no word is cut in half: …${want[i].slice(-24)} | ${want[i + 1].slice(0, 24)}…`,
      );
    }
    // And this is what the pager DREW: the rows above, not a re-wrap of them.
    const body = t.vt.screen().slice(1, footerRow(t));
    assert(
      want.length >= body.length,
      "the page overruns one screen, so there is a real break to see",
    );
    assertEquals(
      body.map((l) => l.trimEnd()),
      want.slice(0, body.length).map((l) => l.trimEnd()),
      "the screen shows the word-wrapped rows",
    );
  } finally {
    await t.close();
  }
});

Deno.test("tui: the session picker is WINDOWED — forty sessions on a short terminal draw one screen", async () => {
  // Sessions accumulate on their own (58 in one workspace). Drawn whole, the picker is taller than the
  // terminal, which is ink's re-dump-everything branch: measured, three clearTerminals in one /resume.
  const ROWS = 12;
  const COLS = 40;
  const t = await openTui([{ final: "ok" }], {
    cols: COLS,
    rows: ROWS,
    setup: async (dir) => {
      for (let i = 0; i < 40; i++) {
        await Deno.mkdir(`${dir}/.loom/sessions/s${i}`, { recursive: true });
        await Deno.writeTextFile(`${dir}/.loom/sessions/s${i}/conversation.jsonl`, "");
      }
    },
  });
  try {
    const before = t.written.length;
    t.type("/resume" + KEY.enter);
    await t.until("the picker", (t) => t.vt.altScreen && footerRow(t) > 0);
    await t.press(..."j".repeat(30));
    await t.until("the 31st row", (t) => t.vt.screen()[footerRow(t)].trim().startsWith("31/40"));
    const screen = t.vt.screen();
    assert(footerRow(t) < ROWS - 1, "the picker fits the screen");
    assertEquals(screen.filter((l) => l.length >= COLS), [], "and no row wraps: each is truncated");
    const lit = screen.map((_, i) => t.vt.style(i).inverse).filter(Boolean).length;
    assertEquals(lit, 1, "the chosen row is on screen, and only it is highlighted");
    const cleared = t.written.slice(before).filter((w) => w.includes(CLEAR_TERMINAL));
    assertEquals(cleared.length, 0, "never taller than the terminal, so never a full redraw");
  } finally {
    await t.close();
  }
});

// --- Keys that leave the input box: Ctrl-Z, Ctrl-C, Esc, Ctrl-D, and a resize ------------------------

/** Whether the cursor is visible, by the last show/hide written — the only record a terminal keeps. */
const cursorShown = (t: Tui) => {
  const all = t.written.join("");
  return all.lastIndexOf("\x1b[?25h") > all.lastIndexOf("\x1b[?25l");
};
/** What bash prints between a Ctrl-Z and the resumed program's first byte. */
const SHELL = "^Z\r\n[1]+  Stopped                 loom\r\n$ fg\r\nloom\r\n";
/** `fg`: the SIGCONT the shell sends. To this process, which is where `chat`'s listener lives. */
const fg = () => Deno.kill(Deno.pid, "SIGCONT");

Deno.test("tui: Ctrl-Z hands the terminal back, and `fg` redraws under the shell without erasing the conversation", async () => {
  // Job control is implemented, not inherited: raw mode clears ISIG, so \x1a arrives as a byte. What the
  // shell gets must be a terminal it can use — cooked, cursor visible, bracketed paste off, primary
  // screen — and what `fg` gets back must be the conversation. The bug this pins (93d4645): the old
  // resume repainted through ink's `writeToStdout`, whose first act is `eraseLines(<frame height>)` from
  // BELOW the shell's rows, so a live region taller than those rows walked up into the log and took the
  // last question and answer off the screen for good. A four-line draft makes the frame that tall.
  let atStop: { raw: boolean; cursor: boolean; alt: boolean; paste: boolean } | undefined;
  const t = await openTui([{ final: "the answer" }], {
    cols: 60,
    rows: 20,
    onStop: (t) => {
      const all = t.written.join("");
      atStop = {
        raw: t.raw(),
        cursor: cursorShown(t),
        alt: t.vt.altScreen,
        paste: all.lastIndexOf("\x1b[?2004h") > all.lastIndexOf("\x1b[?2004l"),
      };
      t.vt.write(SHELL);
    },
  });
  try {
    t.type("a question" + KEY.enter);
    await t.until("the answer", (t) => t.vt.all().includes("the answer"));
    t.type("one\ntwo\nthree\nfour");
    await t.until("the draft", (t) => shown(t).at(-1)?.startsWith("  four") === true);
    await t.settle();
    t.type(KEY.ctrlZ);
    await t.until("the stop", (t) => t.stops === 1);
    assertEquals(
      atStop,
      { raw: false, cursor: true, alt: false, paste: false },
      "the shell gets a cooked terminal, a caret, no bracketed paste, the primary screen",
    );
    fg();
    await t.until("the box back", (t) => t.raw() && shown(t).at(-1)?.startsWith("  four") === true);
    await t.settle();
    const all = t.vt.all();
    assert(all.includes("» a question"), "the question survives the resume:\n" + all.join("\n"));
    assert(all.includes("the answer"), "and so does the answer");
    assert(all.some((l) => l.includes("Stopped")), "the shell's rows stay above the redraw");
    assertEquals(all.filter((l) => l.startsWith("  four")).length, 1, "the frame is drawn once");
    assert(!cursorShown(t), "ours again: the cursor is hidden, as ink believes it is");
  } finally {
    await t.close();
  }
});

Deno.test("tui: Ctrl-Z works with an overlay up, and `fg` puts the overlay back", async () => {
  // The pager and the picker claim every key they are handed, so a suspend handled after them never ran
  // with a report open. And the alternate screen is OURS, not ink's: the shell must get the primary
  // screen, and `fg` must land back on the overlay before ink redraws it, or the pager is drawn over
  // the conversation.
  let altAtStop: boolean | undefined;
  const t = await openTui([], {
    cols: 60,
    rows: 16,
    onStop: (t) => {
      altAtStop = t.vt.altScreen;
      t.vt.write(SHELL);
    },
  });
  try {
    t.type("/prompt" + KEY.enter);
    await t.until("the pager", (t) => t.vt.altScreen && footerRow(t) > 0);
    const pager = t.vt.screen();
    t.type(KEY.ctrlZ);
    await t.until("the stop", (t) => t.stops === 1);
    assertEquals(altAtStop, false, "the shell is handed the primary screen");
    assert(!t.vt.all().some((l) => /^\s*\d+\/\d+\b/.test(l)), "with none of the pager on it");
    const n = t.written.length;
    fg();
    await t.until("the pager back", (t) => t.vt.altScreen && footerRow(t) > 0);
    await t.settle();
    assertEquals(t.vt.screen(), pager, "the overlay comes back as it was");
    // Back onto the alternate screen BEFORE ink redraws, or the pager is drawn over the conversation.
    const after = t.written.slice(n).join("");
    const drawn = after.search(/\d+\/\d+/);
    assert(
      after.indexOf("\x1b[?1049h") !== -1 && after.indexOf("\x1b[?1049h") < drawn,
      "?1049h precedes the redraw",
    );
    t.type("q");
    await t.until("the box", (t) => !t.vt.altScreen && shown(t).at(-1) === "»");
  } finally {
    await t.close();
  }
});

Deno.test("tui: Ctrl-C is the only key that interrupts a turn — Esc does not", async () => {
  // One key, one meaning: Esc dismisses what is on screen. It also closes a hazard — an unbound
  // sequence decodes as a bare Esc plus text, so while Esc interrupted, a stray function key could
  // abort a turn.
  const t = await openTui([{ final: "first answer" }, slowExec(3000), { final: "never" }], {
    cols: 60,
  });
  try {
    t.type("go" + KEY.enter);
    await t.until("the first answer", (t) => t.vt.all().includes("first answer"));
    t.type("again" + KEY.enter);
    await t.until("the open run", (t) => shown(t).some((l) => l.includes("worker message")));
    t.type(KEY.esc);
    await t.settle(200);
    assert(t.session.busy, "Esc left the turn running");
    // Not even "nothing to interrupt": Esc with nothing open is a no-op, so it reaches no interrupt.
    assert(
      !t.vt.all().some((l) => /interrupt|nothing in flight/.test(l)),
      "and said nothing about it",
    );
    t.type(KEY.ctrlC);
    await t.until(
      "the interrupt",
      (t) => t.vt.all().some((l) => /interrupted|nothing to interrupt/.test(l)),
    );
  } finally {
    await t.close();
  }
});

Deno.test("tui: Ctrl-D mid-turn is DECLINED in the log, above the prompt, and the turn goes on", async () => {
  // Ctrl-D during a turn used to commit to the exit and print "finishing the turn in flight" BELOW the
  // prompt, on stderr, after the UI had gone. It means "no more input", which is only true with nothing
  // in flight: mid-turn it declines, says so where you are reading, and the prompt stays.
  const t = await openTui([slowExec(1200), { final: "the answer" }], { cols: 60 });
  let exited = false;
  t.exited.then(() => exited = true);
  try {
    t.type("go" + KEY.enter);
    await t.until("the open run", (t) => shown(t).some((l) => l.includes("worker message")));
    t.type(KEY.ctrlD);
    await t.until("the notice", (t) => shown(t).some((l) => l.includes("finishing this turn")));
    const s = shown(t);
    const at = s.findIndex((l) => l.includes("finishing this turn"));
    assert(at < statusRow(t), "the notice is in the log, above the live region:\n" + s.join("\n"));
    assert(t.vt.style(at).dim, "grey: the driver talking, not the agent");
    await t.until("the answer", (t) => t.vt.all().includes("the answer"), 8000);
    await t.settle();
    assert(!exited, "the Ctrl-D did not quit under the answer");
    assertEquals(shown(t).at(-1), "»", "the prompt is still there");
    t.type(KEY.ctrlD);
    await t.until("the exit, now nothing is in flight", () => exited);
  } finally {
    await t.close();
  }
});

Deno.test("tui: a resize is ink's alone — the box comes back, with no padding written", async () => {
  // A second resize handler used to write newline padding before ink repainted: ~780 newlines for one
  // drag-resize, 87% of scrollback blank, and the box absent from the screen afterwards.
  const t = await openTui([{ final: "the answer" }], { cols: 60, rows: 16 });
  try {
    t.type("a question" + KEY.enter);
    await t.until("the answer", (t) => t.vt.all().includes("the answer"));
    t.type("draft");
    await t.until("the draft", (t) => shown(t).at(-1) === "» draft");
    const n = t.written.length;
    t.resize(40, 16);
    await t.settle(150);
    t.resize(60, 16);
    await t.settle(150);
    const after = t.written.slice(n).join("");
    assert(!after.includes("\n\n\n"), "no run of blank rows: " + JSON.stringify(after));
    assertEquals(shown(t).at(-1), "» draft", "the box is back, with the typed buffer intact");
  } finally {
    await t.close();
  }
});

Deno.test("tui: quitting with an overlay up leaves the alternate screen, and hands the terminal back", async () => {
  // A process that exits on the alternate buffer leaves the SHELL on it: the conversation gone from
  // view and the prompt on a blank screen. Closing the pager leaves it; this is every other way out —
  // here, stdin ending (a pipe's EOF is the same statement as Ctrl-D) while the pager is open.
  const t = await openTui([], { cols: 60, rows: 16 });
  try {
    t.type("/prompt" + KEY.enter);
    await t.until("the pager", (t) => t.vt.altScreen && footerRow(t) > 0);
    t.close();
    await t.exited;
    assertEquals(t.vt.altScreen, false, "back on the primary screen");
    assertEquals(t.raw(), false, "cooked");
    const all = t.written.join("");
    assert(all.lastIndexOf("\x1b[?2004l") > all.lastIndexOf("\x1b[?2004h"), "no bracketed paste");
  } finally {
    await t.close();
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
