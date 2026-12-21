---
name: building-a-loom-app
description: "Read BEFORE building a loom app — a page in the browser with an agent behind it — or writing a generated UI, or starting an app channel: an app is FETCH-FIRST and has no socket, and this says how a page reads its data, when it re-reads, what it cannot do (streaming), what belongs in the app's own rules (instant) and what is a decision worth a turn boundary."
as_of: "2026-12-18"
---

# A loom app: an MCP server that hands loombot a UI, and a rule about who answers what

**To build an app: copy `example-ttt/` (or `example/`) beside this file, write `src/`, `rules.ts` and `build.ts`, run `deno task build`, and start `app_mcp.ts` with `--dir <your app>/assets --rules <your app>/rules.ts` — [start.md](start.md) has the command. A rule answers with a VALUE, never a promise, and no model sits in the path of a mechanical answer (both below).** Then read the file for the part you are writing: what is registered and what you do not assemble, and the two examples — [registration-and-examples.md](registration-and-examples.md); an agent-owned app's brief — [brief.md](brief.md); refining with `publish` — [refine.md](refine.md); where the app shows up — [top-row.md](top-row.md); the look and cached assets — [look-and-assets.md](look-and-assets.md); FETCH-FIRST, no socket, and what an app cannot do — [fetch-first.md](fetch-first.md) and [fetch-failure.md](fetch-failure.md); THE PAGE CONTRACT, rules 1-6 — [page-contract.md](page-contract.md), rule 7 — [page-contract-7.md](page-contract-7.md), rule 8 — [page-contract-8.md](page-contract-8.md) and [page-contract-8-viewer.md](page-contract-8-viewer.md), and no 'nobody is looking' notice — [page-contract-nobody.md](page-contract-nobody.md); two pages on one app — [two-pages.md](two-pages.md); letting the person close it — [closing.md](closing.md); `rules.ts` — [rules.md](rules.md); traps already paid for and the proof — [traps-and-proof.md](traps-and-proof.md).

**An app IS an MCP server.** You write the files anywhere you like, start the server, and it REGISTERS
them with loombot — which then holds the bytes and serves the page. Xiaohu, 2026-09-24: "Loom app is a
special mcp. When the mcp start... the loom app mcp will register itself to loombot. This way, loombot does not
need to scan the .loom/apps folder. Since it is a mcp, it can be anywhere."

So there are **four files to write and one command**, and **no directory is special**:

    <anywhere>/src/index.html      what the browser loads
              /src/app.js          its behaviour — sends EVENTS, renders ACTIONS
              /src/<name>.css      its own LAYOUT (every colour is /assets/theme.css's)
              /rules.ts            what is MECHANICAL: answered without you, in ms
              /build.ts            `deno task build`: src/ -> assets/, minified and measured

**`assets/` IS ONLY WHAT `deno task build` WRITES, and it is the folder the app REGISTERS.** So the start is
`--dir <your app>/assets` (and `--rules <your app>/rules.ts`, because the rules sit at the app's top: a `.ts`
is never handed to a browser). One shape for every app in this tree — `loom/library/file-viewer`,
`task-board` and both examples — and it is a GATE rather than a habit: `deno task app-shape` refuses an app
that went back to a `page/` folder, a hand-written `<style>` block, or no build at all. `example-ttt/build.ts`
is the one to copy, and `loom/library/build_step.ts` is the size table, the minification signatures and the
write/prune step all four share.

**A RULE MUST ANSWER WITH A VALUE, NOT A PROMISE OF ONE, because a promise is taken FOR an answer.**
`app_mcp.ts` calls `rules.event(...)` without `await`, then tests the result with `out === null || out === undefined`
to decide whether this was a DECISION worth waking you for. An `async` rule returns a promise, which is neither `null`
nor `undefined` — so it is not treated as a decision, the agent is NEVER asked, and the page waits for an answer that
never comes. Not a refusal, not an error: silence, which reads as a broken page. Read files synchronously
(`Deno.readTextFileSync`) and keep every rule synchronous.

**AND NOTHING TYPE-CHECKS IT FOR YOU.** `app_mcp.ts` loads your module through `as Partial<AppRules>` — a cast — so an
`async` method typechecks perfectly where it stands and `deno check` says nothing. There is no type-level guard behind
this rule: the whole defence is keeping every rule synchronous, which is why this paragraph is here rather than in a type.
`rules.ts` is optional in exactly one way: an app with NOTHING its page sends that needs deciding — every behaviour
is arithmetic in the page — leaves it out and is a **static app** (below). Absent rules mean every browser
event is REFUSED, never that every event becomes your decision.

THREE files you write, and **nothing generated lands among them**: the rules' state goes under `TMPDIR` —
`$TMPDIR/<name>/channel-state.json`, `TMPDIR` being the RUN's own scratch directory — written by the server,
never by you, and `--state` moves it. It defaulted to `<the app's own dir>/channel-state.json` until
2026-09-24, which put a generated file inside whatever directory you kept the app in; two of those ship inside
the loom repo, so playing the example dirtied a git tree. PER-RUN STATE IS TEMP BY DEFINITION, so it lives in
the one directory that is temp and dies with the run. Something that must OUTLIVE the run is durable data
instead, and that has its own path — see `{ data: true }` below.

Registration hands over that folder MINUS anything a browser cannot use: dotfiles, `.ts` (your `rules.ts`
is the channel's code, not the page's) and `node_modules`. `index.html` is required, because it is the
file the page loads. Up to 256 files and 16 MiB; past that the start FAILS, naming the limit.

What the registered folder is, what you do NOT need to assemble, that every file in it is yours, and the two working examples: [registration-and-examples.md](registration-and-examples.md).

## The one rule that is not negotiable: never put a model in the path of a rule

**An agent answers at TURN boundaries.** Measured (`loom-hq/docs/.md`): one Bedrock round trip
asking for a chess move is **2,026ms** at its absolute best — "reply with ONLY your move" — and **7,412ms**
when the prompt invites commentary. That 2s is the FLOOR, before loom's own turn boundary, the transcript
and the tool schemas.

So:

| the click                            | who answers    | what it costs                          |
| ------------------------------------ | -------------- | -------------------------------------- |
| legality, limits, redraw, whose turn | `rules.ts`     | about a millisecond, no agent involved |
| a judgement with no rule behind it   | you, the agent | one notification and a turn boundary   |

Two seconds for "here is my move" reads as thinking. Two seconds for "that square is taken" reads as
broken. **An app whose every click needs the model is a chat box with a picture of an app** — and the split
is asserted, not hoped for: `tests/app_mcp_test.ts` fails if a mechanical event produces any notification
at all.
