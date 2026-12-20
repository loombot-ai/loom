# task-board: the page (`board_mcp.ts`, `rules.ts`, `src/`, `assets/`)

Part of the `task-board` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

## The page: `board_mcp.ts`, `rules.ts`, `src/` and `assets/`

An agent can put ONE PAGE in front of a board, out of the same entry:

    await startWorker.mcp("board", "deno", [
      "run", "-A", "<the library root the prompt names>/task-board/board_mcp.ts",
      "--board", "board",          // optional: `board/` under the CWD is the default
    ]);

`board_mcp.ts` is the app's server and writes none of it: an app IS an MCP server that registers its
page with loombot, and that server already exists. So this entry IMPORTS
`../building-a-loom-app/app_mcp.ts` WHERE IT STANDS — copying it would leave the `./channel.ts` it imports beside itself dangling — and adds
this entry's own layout as DEFAULTS: `--dir <entry>/assets`, `--app board`, `--rules <entry>/rules.ts`. A
flag already on argv wins, which is what makes the call above the whole command.

`rules.ts` is the mechanical layer, and it is the whole reason a page turn is never a turn of the
agent's: it reads the board by importing `tasks.ts` BESIDE IT — one parser, no second implementation of
the record format anywhere in a browser — and answers `ready`, `reload` and `refresh` with every record
in one action. There is no event that writes a RECORD. Claiming a task and changing its state stay with
the agent (`claim`/`release`/`update` in [README.md](README.md)), which is also the repo's own lesson: loombot refereed a board
once, and two writers corrupted one state file in silence.

**The one thing it remembers is WHICH TASK IS SHOWING**, and that is what makes the panel follow the app
instead of following the last action: a `select` reaches whoever is connected at that instant and is never
replayed, so a task pointed at while the human had another app in the panel used to open on nobody's screen.
The fact now lives in the app's state and travels BOTH ways:

    await workers.board.select({ id })      // the agent points — checked against the board, opens it AND remembers it
    await workers.board.refresh()           // the agent moved a RECORD: every page re-draws a fresh read, NO version bump
    a click on a row in the page            // the human's own choice: sends `showing`
    (await workers.board.state()).data      // ...and `showing` is what the app remembers

*** THE AGENT'S DOOR IS THE APP'S OWN TOOLS, AND AN ILLEGAL CALL IS THE TOOL'S ERROR (1aeb; card
t20261024-183002-8072, audit 097b). *** `rules.ts` declares `select({id})` and `refresh()` as the app's own
mcp tools (`AppTool[]`, the way example-ttt declares `move`), registered beside the three GENERIC tools every
app_mcp surface carries — `send`, `state`, `publish`, which is the whole surface an app that declares NO
tools is left with. A tool's run goes through the same `readBoard`/`remember` the page's own `showing` fold
takes — one rules module, two audiences — and the answer is the TOOL RESULT: an id the board does not hold
is `select`'s error, naming the ids the last read held, and NOTHING moves (no fold, no frame, no parts
broadcast, no notification); a board that cannot be re-read is `refresh`'s error, and the pages keep the
read they have. The generic `send` stays on the surface and is NOT the door: its answer ("sent select to
the app; rules.action folded it into state") is written before anyone asks what the fold did.

*** AND `refresh` IS NOT `publish`, WHICH IS THE ONE MISTAKE THAT COSTS A READER THEIR SCREEN (Xiaohu, 2026-10-20,
with a screenshot: "task 更新后看板会空掉，我必须点击刷新按钮才能重新显示"). *** `publish({})` RE-REGISTERS the app —
it bumps the version, every open panel reloads its page, and a reload MINTS A FRESH PLAYER CREDENTIAL, so there
is a window where the page is up and its first read has not been answered yet. A page asks for the board the
moment it loads, nobody can answer in that window, and THE BOARD STAYS EMPTY UNTIL SOMEONE PRESSES REFRESH. Use
`publish` when the app's BYTES change (a UI edit) and `refresh` when a RECORD does; only one of them is a code
change, and only a code change has any business reloading the page.

The page has no socket, what reaches it as a re-read, and why a click in one page does not move another: [page-rereads.md](page-rereads.md).

The three requests, links in a record, pointing the page at one task, handing a card over as a URL, and how long the app lives: [page-requests-and-links.md](page-requests-and-links.md).
