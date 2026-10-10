// Every overlay's height, at every width — the assertion the four shipped layout bugs were one away
// from being impossible.
//
// The rule they all break differently: **the frame must be shorter than the terminal.** At
// `outputHeight >= stdout.rows` ink stops using `log-update` and writes
// `clearTerminal + fullStaticOutput + output`, which is the whole conversation re-dumped on every
// keystroke — and for an overlay that happens on the alternate screen, where you cannot even scroll
// back to what it overwrote.
//
// Each of these promises a height in prose somewhere and did not keep it:
//
//  - the pager promises `rows + 2` (header, viewport, footer) — its chrome wrapped below 66 columns
//  - the menu promises exactly `MENU_ROWS`, so it costs the region nothing — its rows wrapped below 80
//  - the input box promises at most `maxRows` — the trailing hint pushed the cursor row to wrap
//  - the picker promises `rows + 2` — it drew every session, 59 rows for the 58 in this workspace
//
// `.loom/skills/terminal-ui/` covers what a real terminal does with these frames. This covers what ink
// says they are, which is the number every budget in `tui.tsx` is computed from.
import { assertEquals } from "@std/assert";
import { InputBox, Menu, Pager, Picker } from "../loom/cli/tui.tsx";
import { emptyEdit } from "../loom/cli/editor.ts";
import { MENU_ROWS, menuItems } from "../loom/cli/menu.ts";
import { height, WIDTHS } from "./ink.tsx";

/** What `App` lays the live region and every overlay out to: one column short of the terminal. */
const cols = (columns: number) => Math.max(20, columns - 1);

Deno.test("height: a report is header + viewport + footer at every width", () => {
  const rows = 12;
  const mode = {
    kind: "pager" as const,
    title: "prompt",
    top: 0,
    lines: Array.from({ length: 400 }, (_, i) => `line ${i} of a document`),
  };
  for (const columns of WIDTHS) {
    assertEquals(
      height(<Pager mode={mode} rows={rows} cols={cols(columns)} />, columns),
      rows + 2,
      `a report is ${rows + 2} rows at ${columns} columns, or the budget in App is wrong`,
    );
  }
  // A committed search adds nothing: the query shares the footer with the position.
  const searching = { ...mode, find: { q: "line 3", typing: false } };
  for (const columns of [40, 80, 200]) {
    assertEquals(
      height(<Pager mode={searching} rows={rows} cols={cols(columns)} />, columns),
      rows + 2,
    );
  }
});

Deno.test("height: the picker is header + viewport + footer, whatever the list holds", () => {
  const rows = 12;
  // 58 sessions, which is what this workspace actually has — the number that made this a bug.
  const long = (n: number) =>
    `${String(n).padStart(4)} msg  started   2d ago  used   5m ago  ${
      "a long first message ".repeat(3)
    }`;
  const mode = {
    kind: "picker" as const,
    title: "j/k or ↑/↓, d/u half, space/b page, g/G, Enter to switch, q to cancel",
    items: Array.from({ length: 58 }, (_, i) => long(i)),
    // deno-lint-ignore no-explicit-any
    sessions: [] as any,
    at: 0,
  };
  for (const columns of WIDTHS) {
    assertEquals(
      height(<Picker mode={mode} rows={rows} cols={cols(columns)} />, columns),
      rows + 2,
      `the picker is ${rows + 2} rows at ${columns} columns`,
    );
  }
});

Deno.test("height: the open menu is MENU_ROWS, which is what makes it cost the region nothing", () => {
  // The claim in `menu.ts`: three rows, because three is what it displaces (two blank rows and the
  // status row), so opening it changes the live region's height by nothing at all. That claim is only
  // true if no row of it ever wraps — and the longest help string decides that, not the code.
  for (const columns of WIDTHS) {
    for (const line of ["/", "/p", "/re"]) {
      const items = menuItems(line);
      if (!items.length) continue;
      assertEquals(
        height(<Menu items={items} at={0} />, columns),
        MENU_ROWS,
        `"${line}" opens ${MENU_ROWS} rows at ${columns} columns, not ${
          height(<Menu items={items} at={0} />, columns)
        }`,
      );
    }
  }
});

Deno.test("height: the input box never exceeds the rows it was budgeted", () => {
  // It is the one part of the live region that can grow without bound, so it is the one given a budget
  // (`boxRows` in `App`). Drawing `maxRows + 1` spends the slack that a wrapping machinery line needs,
  // and with both the region is exactly `rows` — the re-dump branch.
  const maxRows = 8;
  const cases: Record<string, string> = {
    empty: "",
    "one short line": "fix the thing",
    "a line that fills the width": "x".repeat(300),
    "a 40-line paste": Array.from({ length: 40 }, (_, i) => `pasted line ${i}`).join("\n"),
    "40 lines and a long tail": Array.from(
      { length: 40 },
      (_, i) => `pasted line ${i} ${"y".repeat(120)}`,
    ).join("\n"),
  };
  for (const columns of WIDTHS) {
    for (const [what, text] of Object.entries(cases)) {
      const edit = { ...emptyEdit(), text, cur: text.length };
      const h = height(<InputBox edit={edit} cols={cols(columns)} maxRows={maxRows} />, columns);
      assertEquals(
        h <= maxRows,
        true,
        `${what} at ${columns} columns drew ${h} rows, budgeted ${maxRows}`,
      );
    }
  }
  // And the cursor's own row is not a special case: put it in the middle of a long paste, where the
  // trailing hint is appended to a row that is already full.
  const text = Array.from({ length: 40 }, (_, i) => `pasted line ${i}`).join("\n");
  for (const columns of WIDTHS) {
    for (const cur of [0, 40, Math.floor(text.length / 2), text.length]) {
      const h = height(
        <InputBox edit={{ ...emptyEdit(), text, cur }} cols={cols(columns)} maxRows={maxRows} />,
        columns,
      );
      assertEquals(h <= maxRows, true, `cursor at ${cur}, ${columns} columns: drew ${h}`);
    }
  }
});

Deno.test("height: a highlighted search is the same height as an unhighlighted one", () => {
  // Reverse video adds escapes, never columns, so marking the matches must not cost a row. (Whether the
  // escapes are emitted at all is not visible here — `frame()` has no TTY, so chalk emits none; the
  // marking itself is tested as `segments`, and the pty probe reads it off a real terminal.)
  const rows = 6;
  const mode = {
    kind: "pager" as const,
    title: "prompt",
    top: 0,
    lines: ["a repl runs code", "no match here", "REPL again and repl twice"],
    find: { q: "repl", typing: false, at: 0 },
  };
  const plain = { ...mode, find: undefined };
  for (const columns of WIDTHS) {
    assertEquals(
      height(<Pager mode={mode} rows={rows} cols={cols(columns)} />, columns),
      height(<Pager mode={plain} rows={rows} cols={cols(columns)} />, columns),
      `a highlighted frame is the same height at ${columns} columns`,
    );
  }
});
