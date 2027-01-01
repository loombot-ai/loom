# Changelog

## Unreleased

- **`release:r2` publishes the bucket's root `install.sh` with every release, before it moves `current`.**
  It was a hand step and it was forgotten: v0.4.1 shipped with the bucket still serving the script from
  before the `loomd` -> `loombot` rename, which wrote a `loomd` launcher pointing at a file the bundle no
  longer has and no `loombot` launcher at all. It is published only from the checkout whose `deno.json`
  names the release being published (another tree's script under an older pointer is refused), and
  re-fetched from the public host and compared with the checkout's bytes, like every other object.

- **The file viewer's download offer belongs to the file on show, not to one frame of it.** Every show frame
  drawn for the same file (a fresh page's `ready`, a retitle, a re-read) minted a new token, withdrawing the
  one the page held — so editing a file and then pressing Download answered `refused: this viewer is not
  offering that download any more` (the editor was open, so the frame was adopted, not drawn, and the new
  token never reached the page). The offer is kept on the frame, a re-read of the same file carries it over,
  and the page takes a frame's offer with its text.

- **The file viewer no longer reloads a PDF when the person comes back to the tab.** The tab-return re-read
  draws the same file again, and the draw's reset set the PDF frame to `about:blank` before `drawUrl` could see
  that the `src` was unchanged, so every return reloaded the PDF — a flash, and back to page 1. The reset now
  leaves the frame alone when the next frame is the same PDF (same `src`, `?v=` included); a changed file, another
  file or another kind still clears it (`test/browser-test/viewer_pdf_survives_a_return.ts`).

- **`loombot --help` and the README state the real `--max-processes` default (32, was printed as 24).** The usage
  line now prints `DEFAULT_MAX_PROCESSES` rather than a literal, so it cannot drift again.

## 0.4.1 — 2026-12-26

**THE FILE VIEWER WRITES THROUGH TO THE FILE — NO SAVE — AND THE SHELL IS NOW THE VISUAL VIEWPORT'S BAND
(OFFSET AND HEIGHT), SO THE COMPOSER SITS ABOVE THE PHONE'S KEYBOARD.**

- **The prompt's list of shipped library entries is ~10 KB smaller.** The root is written once, in the read form
  (`await read('<root>/<name>')`), and each row is the entry's name and a when-to-read sentence of at most 120
  characters. Browser and web entries are nested under `web`, Gmail and Drive under `google-accounts`, and the
  red-gate, timeout, module-cache and shared-repo entries under `software-engineering`. Four entries about changing
  loom itself moved beside the code they are about: `client/AGENT-layout.md`, `loom/providers/AGENT-prompt-cache.md`,
  `loom/AGENT-forcing-compaction.md` and `docs/modes-in-loom/`.
- **`help(<ns>)` — and so what a start or a load returns — lists each tool by name and the first clause of
  its description**, one line each, and its last line says `help(<root>.<ns>.<tool>)` gives a tool's arguments, to
  look up before calling it. `startWorker.mcp`'s and `loadTools`' descriptions say the same.
- **The texts about what the run's end stops now name the way past it.** `sh`'s and `repl_sh`'s
  `killAfterSec`, `startWorker.shell` and the prompt say that workers and repl jobs stop when the run ends, and that
  a service the task asks you to leave running is started in its own daemon mode, else
  `setsid nohup cmd >log 2>&1 </dev/null &`, never as a worker or a plain `nohup … &`, which stop with the run.
- **The repl's inline output cap is 16 KiB** (`DEFAULT_MAX_INLINE_BYTES`, was 8 KiB): a result up to
  16 KiB arrives whole, and the prompt and `help(search)` now derive the number they state from the constant.
- **A system-library entry, `reading-a-trace`, reads a trace by step.** Its `trace.ts` (`loadTools('trace', …)`)
  gives `steps`, `flags` and `step` over an ATIF trajectory, a loom `trace.jsonl` / `history-<n>.jsonl` (gzipped or
  not), any JSON of `{role, content}` messages, or a run folder, told apart by the data; it imports nothing, so it
  loads from a packaged loom too. The library's root README names it for a detail a compaction summary omitted.
- **ATIF step metrics carry `cache_write_1h_tokens`**, the 1-hour part of `cache_write_tokens` from
  `usage.jsonl`'s `cacheWrite1h` (Bedrock `cacheDetails`, the Anthropic API's `cache_creation`): a 1-hour write is
  billed 2x base input and a 5-minute one 1.25x, so a trajectory's cache cost can now be priced.
- **`loom acp` sends a tool result ONCE per `tool_call_update`, in `content`.** `rawOutput` carried the same text
  again (`rawOutput.output`), so a ~32 KiB repl result made a JSON-RPC line over 64 KiB — the per-line limit of
  asyncio's `StreamReader`, which a common ACP client reads each message with (`LimitOverrunError: Separator is found,
  but chunk is longer than limit`) — and that client's session died mid-task. `rawOutput` is no longer sent.
- **The file viewer's editor only flushes text into the file it holds.** `flush()` now checks
  `ed.path() === cur.path`: a markdown file's view mode never reloads the editor, so after switching
  files the editor still held the PREVIOUS file's text while `cur` was the new one, and pressing Edit
  flushed that old buffer under the new path — overwriting the new file (2026-12-25: Iris's Story.md
  got Untitled.md's 35 lines).
- **The shell is placed at the visual viewport's BAND, not just sized to it.** `sizeShell()` also
  writes `visualViewport.offsetTop` to `--vvt` (clamped to the layout viewport's bottom) and `body`
  carries `margin-top: var(--vvt, 0px); height: var(--vvh, 100%)` — `html` goes back to `height: 100%`:
  iOS pans the visual viewport when the keyboard opens (the visible band is `[offsetTop, offsetTop +
  height]`), so sizing the shell without placing it left the phone showing the shell's last slice — the
  composer at the top of the screen with blank under it (#197's follow-up).
- **The page's shell is the visual viewport's height** (the band placement is the entry above: `body`
  reads `--vvh`/`--vvt`; `html` stays `height: 100%`). `sizeShell()` (`client/panel.js`) writes
  `visualViewport.height` to `--vvh` on every resize and scroll of it, so the composer — the shell's last grid row — sits above the on-screen keyboard by construction.
  The walk correction (`walkShortfall`, `barSeat`, `setWalk` — a margin under `#bar`), the remembered
  `keysAreUp()`/`restingHeight` and their gates are gone; a keyboard resize now just re-follows the
  transcript's end. A page pinch-zoom also resizes the shell now (it writes whatever
  `visualViewport.height` reports, zoomed or not).
- **`search`'s `limit` description says to return only what the agent will read**: the repl shows about
  8 KB of a value in all (about the first 5 KB and the last 3 KB), so the example is
  `const r = await search(...); return { truncated: r.truncated, files: r.files.slice(0, 10).map(f =>
  ({ path: f.path, score: f.score, hits: f.hits.length, more: f.more,
  description: f.lib?.description?.slice(0, 120) })) }`. The old advice — `result.files.slice(0, 50)` —
  was tens of KB (measured 17–157 KB) of ranked library files and came back as a head+tail preview.
- **`search`'s result items are called FILES, not "rows".** The tool description and the `limit` error
  said "the most ROWS returned" for an array that is `files` — one item per file — and now say files; the
  comments with them. `DEFAULTS.rows` is `DEFAULTS.files`, `HITS_PER_ROW` is `HITS_PER_FILE`, the `Row`
  type is `FileItem`. No behaviour: the defaults, the shape and the order are as they were.
- **A `relay` key in `~/.loom/config.json` now refuses the config like any unknown field.** Delete the key;
  the relay a workdir dials is its own `.loom/relay.json`.
- **loombot's removed flags (`--scope`, `--max-context`) and loom's `--model` and `--resume` get the same
  refusal as any other flag loombot does not take**, which lists what it does take and where the rest lives.
- **Removed one-off tools from `tools/`** with their tasks: `library:plan`, `library:tree`, `library:inventory`,
  `census:repl-payloads`, `census:state-lines`, `paths:prose`, `traces:upload`, `latency`, plus
  `tools/sessreview/`, `codex_auth_shape.ts` and `stream_live_check.ts`.
- **`deno task check` runs the app-shape gate** (`tools/app_shape.ts`). The `traces:audit` task (the same command
  as `traces:segments`) and `tools/viewer_page_probe.ts` (the release tarball's library-tree and shipped-program
  checks in `tools/package.ts` cover the viewer page) are removed.
- **`loombot --provider` gets the same refusal as any other name loombot does not take**, which lists what it
  does take and says the model and provider are configured in the panel.
- **The file viewer writes through to the file: no Save.** What the human types is written to the file on show
  (debounced, atomic, at the version on show; a stale edit is dropped and its page re-synced), every page gets
  the new text, and whatever is on show — text, a read-only file, a folder, a PDF, an image — follows the disk
  through a watcher on its directory. Save, Cancel, Refresh, the conflict screen, the local draft and the
  `saved` notification (`--save-notice-ms`, `--no-save-notice`) are removed; the menu's Edit row toggles to
  View. New read-only MCP tool `getView()`: what is on show and its version.
- **`loom --doctor` says when it could not read the process table** (`ps` missing or failing) and prints no
  process rows (`report.json`'s `processes` is null), where it reported "0 processes scanned" and no orphans.

## 0.4.0 — 2026-12-23

**CLI TASK MODE IS GONE — `loom` OPENS THE CONVERSATION AND `loom acp` IS HOW A TASK RUNS UNATTENDED; A ROLLOUT'S ROOT IS ALWAYS A CONVERSATION, AND LOOMBOT PUSHES ON CHANGE.**

- **An interrupted or failed turn stops the once-a-second progress signal when it parks**, where it went on until
  the next message arrived.
- **`loom` takes no message argument**: it opens the conversation, and any positional is a usage error (exit 2).
- **loombot pushes on change; the 250 ms timer is gone.** Every frame, panel row and state frame is sent once per
  microtask turn in which something changed in this process. The panel's order within each group is the last
  message (a finished turn moves its row up; opening, clicking and viewing move nothing; an agent starting or
  stopping moves it to the other group), and every `sessions` frame and `/open` answer carries the list's
  `order`, so the page draws the server's order.
- **`LOOM_EXTRA_LIBRARY` is removed**; `LOOM_SYSTEM_LIBRARY` still replaces the system library.
- **A user message in the panel starts where a reply's text does.** The `»` marker now hangs in the
  lane's left padding instead of sitting in the line behind a 1.2em hanging indent that was wider than the
  glyph: a wrapped question lines up under its first line, at the column a reply starts at.
- **Every message an agent appends is on disk at once, and `loom acp` hears it as it happens.** The agent writes each
  message to its trace before announcing it (`onAppend`; a compaction or an emptied conversation is `onReset`), and
  `loom acp` projects updates and rewrites `loom-trajectory.json` on that event: the 250 ms re-read of every
  transcript and the 2 s trajectory throttle are gone.
- **`loom-trajectory.json` says how the conversation was entered**: `extra.loom_entry` is `{ state, trimmed_calls }`,
  `fresh`, `resumed` or `trimmed` (a crash left calls with no result, and these are the ones loom answered), from
  `run.json`'s new `entry`.
- **A loaded `loom acp` session no longer repeats its opening's call ids.** Each process runs a new opening of the
  client's mounts; its calls are now numbered past the highest opening id already in the history, where they started again
  at `loom_opening_1` and a provider refuses a request that repeats a call id.
- **The result loom supplies for a call whose own never landed is the harness's.** A crash between a call and its
  result is repaired on load (and in the request, by the pairing guard) with a tool result `from: "loom"`,
  `about: { kind: "no-result" }`, and `loom acp` replays
  that call as `failed`. A stored repair from an earlier loom (`from: "tool"`) is read as written.
- **A `Rollout`'s root is always a conversation.** `RolloutOptions.mode`, `RunMode`, `DEFAULT_RUN_MODE`,
  `RolloutOptions.task`, `SessionOptions.task` and `Rollout.run()` are deleted: the root waits for its first message,
  hands a provider error back for "continue", and ends when `Session.end()` says no more input is coming. With them
  go the run outcome `refused` (exit 3) and `meta.json`'s `refusal` key; `loom acp` reports a refusal as the
  `refusal` stop reason, as before.
- **`POST /apis/provider` refuses any field it does not take, by name, and writes nothing.** The page's
  save sends only the fields the route reads. A transcript stored before image results were labelled
  `[attachment N]` may now show its old `[img N]` label as text.
- **CLI task mode is gone: `loom "x"` opens the conversation with x as its first message.** The argument is sent
  as if it had been typed (a `/command` is a command), the conversation stays open, and Ctrl-D ends it;
  `loom --resume <id> "x"` continues that conversation with x. A pipe on stdin is no longer the task: the
  conversation reads it as typed lines and ends at its end. `--task-file` (text or a `.jsonl` seed) is deleted
  and is now an unknown option (exit 2). Gone with task mode: the answer on stdout, its exit codes 1 (a provider
  error past its retries) and 3 (a content refusal), `LOOM_TRAJECTORY`, the `.jsonl` seed and its
  `[loom] --task-file: …` lines, and `meta.json`'s `task` key. **To run a task unattended, use `loom acp` and a
  client** (an editor, Harbor's `acp` agent): the same endings are ACP's `end_turn`, `refusal` and a JSON-RPC
  error (`loom/acp/README.md`). A seed is a resume: write it as a session, then `loom --resume <id> "<request>"` or
  ACP `session/load`.
- **`loom_harbor/` is gone** (the in-repo Harbor adapter and the Claude Code baseline agent): run loom under Harbor
  with its built-in `acp` agent and `loom acp`.
- **`tools/agent-ab` is gone.**
- **A signal or a cancel ends the turn and the run's records say so.** SIGTERM, SIGINT and SIGHUP — in
  `loom`, `loom acp` and loombot — and an ACP `session/cancel` followed by end of input now write
  `meta.json` with `outcome: "cancelled"` (and `signal: "SIGTERM"` etc. for a signal) instead of `completed`.
  `loom acp` on a signal or at end of input first cancels every session's turn, so the prompt in flight is answered
  `stopReason: "cancelled"` before the process goes; the trajectory and `usage.jsonl` are written as before.
- **The system prompt's front-end line is one per interface: web, terminal, client.** `loom acp` always says
  `client` ("A client program shows your replies, and a person may answer them."); the CLI says `terminal`. The resume notice names a client front end too.
- **The opening no longer reads the `unattended-task` entry**, and the entry left the system library. A run that is
  unattended says so in its own instruction. `loom acp`'s opening is the client's MCP mounts and nothing else.
- **loom has no time limit of its own** (`--task-ttl` is gone): the client's deadline applies.
- **A `loom acp` session is stored under its ACP session id, and `loom --resume <id>` opens it from the CLI.**
  `session/new` writes the conversation to `<cwd>/.loom/sessions/<id>/conversation.jsonl` (the id is the UUID
  `session/new` answered with), so session listings show an ACP session by that id rather than a timestamped name,
  and `loom --resume <id>` run from that cwd continues it. With `LOOM_ACP_TRACE_DIR` set the conversation is
  `<LOOM_ACP_TRACE_DIR>/<id>/conversation.jsonl` instead, and nothing is written under the cwd: resume it with
  `loom --resume <LOOM_ACP_TRACE_DIR>/<id>/conversation.jsonl` (a path is used as given). `session/load` (new)
  looks in the same one place.
- **A conversation stored by an older loom may render differently.** A refusal notice stored under its old
  kind, or a tool result whose metadata was stored inside its text, is shown as plain text; nothing rewrites
  the file.

## 0.3.22 — 2026-12-21

**A PII VALUE REACHES THE SHELL AS `LOOM_PI_<name>`, THE PAGE IS THE PROSE FACE WITH MONOSPACE FOR LITERALS, AND THE THREE TEXT SIZES HAVE ONE NAME SET.**

- **A provider key now lives in `~/.loom/pii.json`, and the config's `keyEntry` (renamed from `keyEnv`)
  names the pii entry** (#71). No provider path reads a key out of the environment any more: an exported
  `OPENAI_API_KEY` or `ANTHROPIC_API_KEY` is ignored. Name the pii entry in `keyEntry` (or leave it
  absent and use the protocol's default name) and store the value with `loom pii add NAME -`, which reads
  it from stdin so the key is never on a command line.

- **A PII value's environment variable is `LOOM_PI_<name>`, and the list is `LOOM_PI`.** `$NAME` and
  `PII_KEYS` are no longer set: `repl_run({ pii: ["NAME"] })` (and `repl_sh`) delivers the value as
  `$LOOM_PI_NAME` (`Deno.env.get("LOOM_PI_NAME")` in the body) and the names that may be asked for as
  `LOOM_PI`. `LOOM_` is what the environment scrub already drops, so a delivered value cannot reach a child
  the agent starts, and the child's own booted variables (`PATH`, `HOME`) can no longer be shadowed - the
  collision refusal is gone.

- **A PII entry NAME must now be an environment variable name** - letters, digits and `_`, not starting
  with a digit - because the value is delivered as `LOOM_PI_<name>`. An existing `~/.loom/pii.json` that
  holds a name with `-` (or starting with a digit) is refused at read, and that name must be renamed by
  hand.

- **The page is the prose face; monospace is kept for what a machine wrote** (#85). A reply's paragraph,
  heading, list, quote, table and the person's own message inherit `--type-face-prose`; `pre.code`, the
  tool lane, the notice's stamp, the status row and `code.inline` spend `--type-face-mono`. The 0.9em
  inline-code size is unchanged; two redundant face lines and stale comments are gone (#87, #89).

- **The `--fs-body` / `--fs-ui` / `--fs-meta` tokens are REMOVED - the three text sizes have one name
  set now** (#89). They held the same three values as `--type-body` / `--type-label` / `--type-meta`,
  which `/theme.css` publishes from the type scale's `:root`, and were declared a second time beside
  them. An app page that spent `--fs-*` should spend `--type-*`: no alias is kept, so the old names
  resolve to nothing.

- **Smaller fixes** (#79, #82, #84): pii variants are number-only (a word-like value has just its typed
  form) and masking covers both Unicode normalisation forms, and the task board refuses a field inside a
  note or a source it does not store rather than dropping it.

## 0.3.21 — 2026-12-19

**A SENSITIVE VALUE CAN NOW BE USED BY CODE WITHOUT THE MODEL SEEING IT, AND A TAG RELEASES END TO END.**

- **PII, used and not shown** (#42, #43, #46, #47). A value in `~/.loom/pii.json` can be marked
  `agent: true` on the settings page; `repl_run({ pii: ["NAME"] })` (and `repl_sh`) then has it in the
  repl's environment for that call — `$NAME` in `sh`, `Deno.env.get("NAME")` in the body — while the model
  still only ever receives `[[masked NAME]]`. The value rides the EXEC (`execScope`), not the process: two
  execs in flight do not cross, and a call that names nothing gets nothing. `PII_KEYS` (in every repl's
  environment) lists the names that may be asked for. A name the child booted with (`PATH`, `HOME`) is
  refused rather than overwritten; `*_API_KEY` was scrubbed at spawn and still gets through. The flag is a
  consent record, not a boundary: masking covers what is sent to the provider only, and a value that is
  printed or returned is written to the repl log. The edit dialog's value box now says `leave empty to keep
  the value`.

- **The settings page's checkbox is the browser's** (#45). The page no longer hides a real checkbox and
  paints a glyph of its own — which left the private-info form's checkbox invisible when the glyph was not
  drawn with it.

- **A tag releases everything, with no hand step** (#48). `release:r2` — the R2 upload and the public-host
  verification of every object, `current` last — and the Homebrew formula update (from the bytes just
  published) now run in the release workflow after the GitHub release. `release_r2.ts` treats a missing
  `wrangler` binary as a failed command so its `npx wrangler` fallback runs on a CI runner.

- **Test fixes** (#41 and two flakes): the account-link rig asks only what its decision needs, a shutdown
  test gives the slow-removal case its budget, and the app-mcp latency claim is the median under 100 ms
  with every sample inside half a second (a quarter of its 2,026 ms floor).

## 0.3.20 — 2026-12-18

**THE STATUS ROW BECOMES A COMPONENT, THE DIALOG IS FITTED, AND A WEEK OF TEST SEAMS IS DELETED.**

- **The status row has one owner.** `client/status_row.js` owns the word, the dot, the hint and the card; the
  conversation calls `showStatus(...)` and never touches `#status` itself. The card is a SIBLING of the word (a
  `textContent` assignment deleted a child card on the first frame), and it is shown only when it has something to
  say — a ready page carries no hint and no box. `linkReady()` is whether the link is up NOW (`upNow(client)`), not
  what it last announced: a page that was ready, hidden and dialling again used to be called ready. The hover's
  third line ends with `link ready` / `link NOT ready`, then the peer's own phase, so a stuck page says which
  stuck page it is.

- **The dialog fits the screen again.** `dialogFit` read a variable that exists in `dialogBuild` (`cover`) where
  the element is `els.cover` — the throw killed the height line, so three CSS fixes changed nothing. The card is a
  grid (`minmax(0, 1fr) max-content`) and is bounded by `max-height`, so a one-sentence card keeps its natural
  height.

- **The test-only options are gone, and the tests moved to the boundary** (#23 providers, #35 loombot, #38 mcp):
  `callIdleMs`, `callTotalMs`, `tickMs`, `ttlMs`, `now`, `appReapMs` and the rest no longer exist; the tests drive
  a `FakeTime` clock over the shipped constants and real child processes.

- **Every MCP server belongs to one agent** (#30, #36): a child can be given servers at birth, `Session.#held` went
  with the second queue, and `UNOWNED` is named by the callers that mean it.

- **The process group is the unit of a bounded `sh()`** (#17, #24); run files compress (#18); refusals are text
  (#19); the provider retry ladder is the SDK's own (#14); worker names are unique per parent (#27); a streamable-http
  harbor server starts by its url (#28); `test:changed` diffs against the merge base, not a moving `origin/main`
  (#34).

- **The browser rigs say what they are** (#37): `deno task browser-rigs` runs them, and a no-browser gate in
  `deno task check` refuses a rig that asks for a name the product no longer draws.

- **The pty harness speaks util-linux.** `script -c` and `stty -F` join the BSD spellings, and ink runs interactive
  on a TTY even with `CI` set (#40) — the Linux runner's pty tests now pass (9 red → 0), with a `settle()` wait
  where a fixed pump was shorter than a repaint.

## 0.3.19 — 2026-12-17

**TWO THINGS A PHONE SHOWED THAT NO TEST WAS ASKING ABOUT.**

- **The status row's hover works again.** `#status.title` had TWO writers - `sayLink`, for the link's own counts,
  and `drawStatusRow`, for a stalled agent's sentence - and `drawStatusRow` runs on every frame, so a frame with
  nothing stalled set the title to `""` and erased the link's text in the same tick. The hover was never visible on
  any page. There is one writer now (`applyStatusTitle`), a stalled agent's sentence wins over the link's counts,
  and a session switch clears through the same door. A test pins the count of `status.title =` to one.

- **A long PII shape wraps instead of widening the page.** `.piishape` is `white-space: pre` on purpose (the spaces
  in a shape are part of it), which also means "never break" - so a sixty-character run of `#` was one word wider
  than the phone and the whole page scrolled sideways. `overflow-wrap: anywhere` breaks it only where nothing else
  can. The block's content line gets the same guard, so a URL or a token in a row's facts cannot widen a page
  either.

## 0.3.18 — 2026-12-16

**THE STATUS LINE'S HOVER ACTUALLY WORKS, AND THE GATE RUNS ONCE.**

- **`linkDetail` is exported by BOTH homes.** It was added to `client/platform.relay.js` only, and
  `conversation.js` imports `./platform.js` - which resolves to the relay's file on a relay page and to the local
  one everywhere else. esbuild said it plainly: `Import "linkDetail" will always be undefined because there is no
  matching export`, so the hover built for four different stuck pages said nothing at all, on every page. The local
  home now spells it out and returns `""`, because there the socket IS the link and there is no second surface to
  explain.

- **The pre-push gate runs `deno task check` ONCE.** It used to give a SIGSEGV one more run, on the theory that a
  crash might be luck. With a death rate near one run in four, "crashed twice" refused pushes that had nothing
  wrong with them, and the only way through was `--no-verify` - which skips the gate. One run, one verdict; a crash
  is reported as a crash and names the files that were in flight, which is the measurement the retry was standing
  in for.

- **The fake HTTP/2 server closes its connections.** `close()` called `server.close()` and waited, but a client
  that keeps its session alive (the AWS SDK reuses one) holds that callback open forever, so the file finished with
  a live server and live sockets behind it. `closeAllConnections()` is called first now.

## 0.3.17 — 2026-12-16

**THREE THINGS THAT ENDED A RUN OR A PAGE EARLY, AND ONE LINE THAT SAYS WHY.**

- **A turn whose reasoning ran into the output cap is sent again, once** (#10). Bedrock, Anthropic and OpenAI all
  answered `stopReason: max_tokens` / `finish_reason: length` with a reasoning block and no text and no tool call,
  which threw, and a task run treats any provider error as fatal - so one turn ended a 273 s run. The three parsers
  now throw `ReasoningOnlyTurn` for exactly that shape, `worker/agent.ts` sends the SAME request once more (no
  transcript change, so the prompt cache still hits), and the error after that says `(the same on all 2 attempts)`.
  Every other empty turn is still a plain error.

- **An MCP tool call is bounded by silence, not by duration** (#11). `callTool` passed no `RequestOptions`, so the
  SDK's bare 60 s bounded the whole call and - with no `onprogress` handler - no `progressToken` was sent, so a
  server reporting progress reset nothing. A call now carries `CALL_IDLE_MS` (60 s, the SDK's own default, restarted
  by every `notifications/progress`) under a `CALL_TOTAL_MS` ceiling (30 min), and the ceiling sends
  `notifications/cancelled` at once. A server that reports no progress behaves exactly as before. The timeout error
  now names which limit fired and says the server may still be working.

- **The status line's hover says which stuck page this is.** `#status` reads `connecting…` for four different
  failures; its `title` now carries the last sentence the page said, the absent-ask budget (`asks 10/10`), the
  redial and probe counts, and when the last probe was answered - all of them facts the page already kept in
  `__dial`.

## 0.3.16 — 2026-12-13

**ONE NAME PER ASSET.** `/theme.css` and `/loom.js` are gone; `/assets/theme.css` is the sheet an app page links,
and there is no `/loom.js` at all.

WHY: `/theme.css` and `/assets/theme.css` answered the same 6,970 bytes with the same ETag — one file wearing two
names, and the two apps linked the OLD one, so the canonical name was the one nobody used. `/loom.js` was published
for an app page to import loom's components, and measuring both apps found no importer: `task-board/src/app.js` has
no bare specifier and `file-viewer/src/app.js` imports only its own `./code.js`. Both apps draw loom's chrome from
class names and the sheet's rules, which is the arrangement that works.

BREAKING for anything that still links `/theme.css`: the two app pages (their `index.html` in both `src/` and
`assets/`), eight test files, and the library mirror were updated in the same change.

## 0.3.15 — 2026-12-12

**EVERY ASSET IS A STABLE NAME, REVALIDATED BY ITS OWN BYTES.** `product.<hash>.css`, `session.<hash>.js` and the
rest become `product.css`, `session.js`: the name no longer moves, and the answer carries `ETag: "<content hash>"`
with `cache-control: public, max-age=0, must-revalidate`, so a browser that already holds the file pays one 304
and no bytes.

WHY, in one sentence: a hashed name can only be written by a document built with it, and that single fact had
produced a query-string hash on the website, an import map for a module an app page imports, a rewriting pass
over every page loom serves, and a transition window where two names answered for one file. The cost of the
change is measured rather than asserted - the panel's document names four assets, so a navigation costs four
conditional requests, in parallel, which at 127.0.0.1 is nothing and over the relay is one round trip.

`/theme.css` and `/loom.js` were `no-store`, which is worse than a 304: they are now served by the same helper as
every other asset, and `themeResponse()` is gone - it answered a route that no longer needed it.

## 0.3.14 — 2026-12-11

**`client/row.js` IS `client/block.js`, AND THE RELAY PUBLISHES IT AS `/loom.js`.** The file has exported `Block`
since 2026-12-05 and kept its old name, so one module had three names: the file, the asset a page imported, and
the component it exported. What an app page imports is now `/loom.js` - the components loom draws its own pages
with - and the file says which component it is about.

**`/theme.css` IS THE BUILT SHEET ON EVERY ORIGIN.** The daemon served the authored string - 12,058 bytes with its
comments - while the relay and the homepage both shipped `minifyStyle(THEME_CSS)`, 2,702. It is a build asset now
(`page_assets.json` `theme`), every origin answers the same bytes, and two tests hold it there:
`tests/app_theme_test.ts` pins the daemon's copy to the minifier, and
`apps/loom-relay/tests/theme_parity_test.ts` pins the two edges to the pinned source.

## 0.3.13 — 2026-12-09

**`/theme.css` IS A PUBLISHED SHEET, AND WHAT IT PUBLISHES IS FENCED.** An app page — a document an MCP
server hands to loom — links `/theme.css` and gets loom's palette plus the chrome it draws with loom's own
class names (`.loom-icons`, `.loom-icon`, `.loom-menu`, `.loom-menu-panel`). The published region is marked
by two comment fences rather than found by searching for `:root` and `.loom-menu {`: the search changed what
it published whenever a rule was inserted above either anchor, and twice today the sheet a page linked had
lost its menu rules while every request answered 200. `tests/app_theme_test.ts` fails if a `.loom-*` rule
appears outside the fence, so the next piece of chrome cannot be published by accident or withheld by it.

**THE PANEL'S FIRST PAINT IS NEVER AN EMPTY CARD.** `panelFirstPaint` called its renderer only when the
served page carried rows — so a machine with no sessions, and any page arriving before its first frame, drew
no greeting at all while the status line said `connecting…`. It renders with `[]` now: the words first, and
no list, which is what a machine nobody has used yet should say.

**AN IDLE CHILD'S NOTE STATES THE CONSEQUENCE: `idle: will not continue until you message it`.**
`parked` keeps `waits for input`. A parent took a child's "I'll start on steps 1-2 now" over a header that
read `idle, waiting for input` and told its user the work was running; `Registry.stalled` decides `parked`
on "the last notice is the newest thing in the transcript", and a turn that expired or was quarantined
continues for nobody.

**A SHEET THAT DOES NOT BALANCE IS A GATE NOW.** Two stray braces in `shared/panel.css` had been truncating
the sheet from that line on, which is why the file viewer's buttons fell back to the user agent's boxes on a
page where every request answered 200. Each built sheet's braces are asserted, so a sheet that stops early
fails the build rather than the page.

## 0.3.12 — 2026-12-08

**THE LICENCE IS AGPL-3.0, AND THE BUSINESS MODEL IS SAID OUT LOUD.** The repository said Apache-2.0 in three
places (`LICENSE`, `deno.json`, the README's licence section) and none of them had ever been published, so this is
the first licence the project actually offers rather than a change to one already granted. AGPL keeps the harness
free to read, run, change and learn from - including inside a company - and makes selling it a decision somebody
makes on purpose, with us. `COMMERCIAL.md` is the way in, `CONTRIBUTING.md` says the one thing a contribution must
carry (the copyright assignment, without which the commercial licence cannot exist), and `TRADEMARK.md` keeps the
name out of a fork while leaving everything else in it.

**THE CELL THAT WAS CUT OFF IS A GRID ITEM THAT COULD NOT BE NARROWER THAN ITS CONTENT.** The relay's
servers page loaded the panel's shell, whose `body` is a three-row grid, and a grid item's
`min-width: auto` refuses to go below its content's min-content width. One `nowrap` facts line made the
page wider than a phone: measured at a 375px viewport, `main` 426 against 375, and `body`'s
`overflow: hidden` clipped the right-hand 51px instead of letting anybody scroll to it. `main` now
carries `min-width: 0`. The same session also found a `.blockbody` rule that could never match
(`.blockbody:has(.block-card)` asks the body for the title, which is in the head) - so every card had
been drawing its prose at the meta size, on one line, clipped at the card's edge.

**TWO TITLE SIZES, AND A ROW'S IS THE SMALLER ONE.** `Title({size})` had three: `row` at 16, `card` at
14, `hero` at 20 with no caller at all. A card is bigger than a row, so the two are now `row` (the label
size, 14), `card` and `welcome` (the body size, 16) - and `hero` is deleted, with the two
`:has(.block-hero)` rules that could never match anything. A title is one line and ends in an ellipsis;
what wraps is the block's content, because a name broken across two lines stops being recognisable at a
glance and a sentence should be cut where it is written.

**THE SETTINGS DOOR DRAWS `#settings`, SO THE EDGE ANSWERS NO `/settings`.** The anchor shipped
`href="/settings"` and the script rewrote it at load, which left the real address with exactly one
reader: a page whose script never runs. That reader is not one this product designs for, so the markup
names the fragment, the relay's branch and its `SETTINGS_PATH` are gone, and the address is the
daemon's own (`shared/settings_path.ts`) - it left `relay/seam.ts`, whose own test refuses a string only
one runtime reads. The push key moved with it: `/push/key` is `/apis/push/key`, beside
`/apis/push/subscription`, and the old path is a 404 rather than a redirect.

**`/account` DRAWS NO TRAIL, AND THE PAGES UNDER IT START AT `account`.** The crumb was
`loombot.ai / your account` - a root naming the site over a step that repeated the h1 under it, and the
header's mark goes home from every page already. The sessions trail is `account / your sessions` and
then the session. The relay's door lost its crumb for the same reason and, because the crumb had been
the only way back to the account from that host, the name in its header is now the link.

**A RELEASE IS THREE SHEETS.** `apps/shared/page.css`, `apps/shared/product.css` and the generated
`theme.css`, with the account's `html.acct` tail folded into the page sheet, `type_scale.css` deleted
after measuring that its 57 declarations were already byte-identical copies of the vocabulary's, and the
homepage's two copies turned into build output. Every surface loads the same vocabulary in the same
order; 56,932 computed values were compared against the previous build across four surfaces at two
widths and two themes, with no differences.

**AND THE PANEL'S DOCUMENT CARRIES NO WORDS A PERSON READS.** `#status` and `#welcomewhat` ship empty
and the greeting's heading is drawn by the script, so the served bytes hold no copy that a redraw would
have to keep in step.

**A RETURNED VALUE IS NOT LOST OVER ONE `undefined` FIELD, A `Date`, OR A FIFTH IMAGE.** The
coercion that makes a repl's answer serialisable dropped images past the fourth, threw on a `Date`, and
lost a reply carrying one `undefined`. Every conversion is now reported on the `[meta]` line.

**A PAGE CHANGE SHIPS WITH ITS SHELL, NOT WITH THE WORKER.** `loombot.ai/account` is a Pages document
whose script is built into the homepage's `dist`; deploying the account Worker changed nothing, and a
`Current Version ID` is not evidence that a page changed. The bundles are content-hashed, so the check
is the served `asset/app-<hash>.js` against the built one.

## 0.3.10 — 2026-11-21

**A BANNER SAYS WHY, IN THE MACHINE'S OWN WORDS.** `notify` carries `{title, body}` (0.3.9), and
the body was still the generic sentence for the state. It is now the NOTICE's own sentence when the
machine has one - "the turn failed: rate limit", or the question an agent asked - and the state's
sentence only as a fallback (or when the reason flattens to nothing). The owner's words: park a turn
on a real error and the banner should say so, because loombot is the one that decides what to send.

**AND `parked` IS NOT A FAILURE.** Its sentence was "the turn failed and needs you", in the panel
and in every doc comment, while `Registry.stalled` - the function that actually decides - means "the
last thing that happened was a notice to you": a question, an interrupt, a TTL expiry, a quarantined
turn, a failed compaction, all the same word. The panel row said `parked · last turn failed`, which
was the same false claim on a customer's screen. Every one of them now says `waits for input`, and
the comments that taught the wrong meaning are corrected to the predicate.

## 0.3.9 — 2026-11-21

**A BANNER SAYS WHAT HAPPENED, AND THE MACHINE SAYS IT.** `notify` on the state frame carried the
session's name and nothing else, so the relay filled the body with one constant - and a `parked`
turn, the machine stopped and waiting for an answer, arrived on the lock screen saying "A turn
finished". The relay could not fix it by reading `state`: `notify-path-reads-no-state-words` says the
delivery path reads `notify` and nothing else, and the attempt to read the state word went red,
correctly. So the field now holds the two strings a banner needs - `{title, body}`, each bounded at
160 - and the edge prints them and owns no copy of them: `BODY`, `sessionNameOf`, `MAX_NAME` and the
ellipsis are deleted from it, and `git grep "A turn finished" apps/loom-relay` returns nothing. A
contract check now asserts the payload is built from `notify.title` and `notify.body`, so an edge
that takes the words back is red. `MAX_STATE_FRAME` grew 512 -> 2087, derived rather than guessed:
135 (a frame with no banner) + 32 (the keys) + 6 x (160 + 160), because JSON writes a control
character as `\u0000`.

**AND THE WORDS ARE ONE LINE.** The edge used to flatten and cap the name it printed; it no longer
prints anything of its own, so `bannerWords` flattens both strings before cutting them (`\s` and
`\p{Cc}` runs become one space, then trimmed), which is the 2026-11-01 complaint about a banner
wrapping. Cut first would spend the title's 160 characters on whitespace and turn a good session name
into no banner at all, so the order is asserted: 200 newlines before a name still yield the name.

## 0.3.8 — 2026-11-20

**THE LINK KEEPS A FILE, AND IT IS EMPTY WHEN NOTHING HAPPENED.** Every line the machine's end of the link
wrote - `connected`, `dead:`, `woke:`, `waiting Nms after K failures`, `stale:` - went to the daemon's stderr,
which is whatever terminal started it, and `shutdown.log` holds shutdown records only; so "which link broke"
could not be answered after the fact, and the night that cost the most - a link sitting on a peer that is not
there - was exactly the case that leaves nothing to read: six measured hours of it produce ONE line.
`<scope>/.loom/loombot/relay.log` now takes one line per EVENT with an ISO stamp in front and NOTHING between
events - no heartbeat, no timer, no per-tick line anywhere in `relay/log_file.ts` - so a healthy link for ten
simulated minutes (600 ticks, ~300 answered probes) leaves the file byte-identical, and "nothing since
yesterday" is a fact instead of a hole. A header per daemon start (`=== <ISO time> run <run id> pid <pid> ===`)
is written when the link starts rather than on the first event; rotation is 1 MB x 2 files with the old
generation RENAMED to `relay.log.1`; every record is one `writeSync` of one buffer, so a reader never sees half
a line; and stderr is unchanged, so the file is an addition and not a move.

**A DIAL THAT IS NEVER ANSWERED IS GIVEN UP ON.** `open` and `closed` are the only two events that end a dial,
so an upgrade the far end never answered left the link in `dialing` for ever - and nothing in that state asks
any question: `liveness()` answers only in `live`, and the retry branch belongs to `waiting`. Measured
2026-11-17 on real sockets against a frozen peer (a stub relay, SIGSTOP, nobody attached, the real 1 s tick):
the corpse WAS concluded at 45 s, the socket was taken down, the first rung waited 442 ms and the redial went
out - and the link then sat in `dialing` for the rest of the run, 104 s, not one frame sent, not one line
logged, both sockets still ESTABLISHED because the peer's kernel ACKs a handshake nothing answers.
`/apis/server` reads that state as "reconnecting" with a `since` that never moves again, so a machine in it was
one only a restart brought back. `DIAL_TIMEOUT_MS` is 30 s, two probe intervals, read on the tick the link
already runs; the abandoned socket needs no new bookkeeping, because the per-dial generation guard already
closes a dial this end gave up on and logs its close as stale.

**AND THE LADDER'S FLOOR IS PINNED, BECAUSE WHAT IT CANNOT LEAVE WAS THE WHOLE FAILURE.** Six hours on a hand
clock against a peer that never answers (no `open`, no `close`, so the dial deadline is the only thing that ends
an attempt) is 655 attempts, a delay never above `maxMs`, and one line per attempt; an hour of the edge's
runtime answering every probe on a dead object is ONE dial and ONE line ("connected") - a healthy link's log and
a corpse's log are the same log, which is why the overnight failure was invisible. A greeting was the whole
exit from that state, and it is gone (below). Two tests and the numbers they pin; no behaviour change.

**THE BROWSER'S SEND ANSWERS, AND A REFUSED WRITE CONCLUDES THE LINK IS DEAD.** `PeerConnection.send` declared
`void` while `RelayConnection.send` answered `boolean` - the same question, and the peer's end threw the answer
away - so a page's frame on a half-open socket was lost in silence and the page learned only from its own
liveness probe. The disagreement had already been paid for once: a rig whose fake transport answered
`undefined` (which under the shared contract means "refused") killed its own link on frame #1 and took seven
tests red, while `void` on the declaration is what let the fake type-check while saying nothing. Both ends now
share it word for word - `send(data): boolean`, `false` = it was NOT written and the socket is not open any
more, and an implementation never throws for a write it could not make - and a refused write concludes the
socket's death: drop the connection, `closed()`, the ladder owns the next dial, `onLinkLost` tells the page,
which fails its in-flight requests. NOT a retry: no queue, no timer, the frame is lost and the next `join`
re-syncs the page. Pinned by five tests in `tests/relay_peer_write_failure_test.ts`, and the transport seam
asks `readyState` because Deno's `send` discards bytes in silence on a CLOSED socket and throws only while
CONNECTING.

**A PAGE SOCKET THAT WILL NOT TAKE A FRAME IS CLOSED, AND THE LOOP KEEPS GOING.** `serveRegistry` sent a state
frame to every page socket in a loop guarded by nothing but `readyState`, and a `send` on a socket that is not
actually writable throws: one throw escaped the loop, and the frames to every socket behind it in that walk
never went out. A failed write now means that socket is gone - the conclusion `loombot/relay.ts` `connectionFor` draws
for the relay seam - and the failed sockets are collected and closed AFTER the walk, because closing inside the
loop mutates the set being walked.

**THE MACHINE STOPS SENDING ITS OWN PRESENCE BEAT, AND THE HOLE IT LEAVES IS NAMED.** The evidence was one
daemon run of the owner's own log: 38 hours, 324 lines, 117 `connected` links. Of the links that died, 5 were
caught by the free, runtime-answered liveness probe and 6 by the dial deadline; the beat's own verdict (`dead:
no traffic for <idleTimeoutMs>`) fired NOT ONCE, while costing 120 DO requests per attached panel-hour - the
largest line on the bill. `tick`'s keepalive branch and the `idleTimeoutMs` option nothing reads any more are
gone; kept deliberately are the liveness probe and its 45 s verdict, `wokeAfter`, the dial deadline, the
write-failure conclusion and the join/leave bookkeeping, and the peer end still beats (`relay/peer/client.ts`,
75 s). What it costs, written down where the code is: `LINK_ALIVE` is answered by the edge's RUNTIME, which
outlives the object, so a machine whose object was replaced under an open socket is no longer detected by
anything from this side - it waits for the owner's restart.

**THE GREETING IS GONE FROM THE WIRE.** `LINK_GREETING` (`loom-new`) and `LINK_GREETING_ACK` (`loom-new-ack`),
the machine's arm that redialled on one, and the `greeted:` line that named it - a vocabulary with no speaker:
the edge stopped sending the first on 2026-11-19 (`loom-hq` `bb333a0`, deployed), so every dial was answering
with one dead frame per redial, and the machine's arm was unreachable. The writes went first and the words
second, in that order, because the edge refuses a text frame that is not on `textIsControl`'s list: deleting a
word while this end still wrote it would have bought one refusal line per dial. A device sent `loom-new` now
treats it as any text it did not ask for - nothing, and no line - and the wire keeps `ping`, `loom-alive`,
`join`/`leave` from a device and the device's state frame, which is the whole of the check.

**STARTING LOOMBOT IS SILENT.** The owner, 2026-11-12: `loombot启动的时候会推送a turn finished`. `bannerWords`
asked for a banner whenever a session ENTERED `idle` or `parked` from anything that was not already one of
them - and `closed -> idle` is exactly what a restart produces. The predecessor that has to be refused is
`closed`, not only `undefined`: the table now flips `closed -> idle` and a missing predecessor to `undefined`,
so a new call site has to say where the state came from instead of inheriting a silence that looks like a
decision, and `tests/loombot_state_test.ts` gains "STARTING loombot is silent", which walks the daemon's own
order. Two mutants confirmed red - the old `idle`/`parked`-only guard, and a `was === undefined`-only guard,
which leaves the reported banner exactly where it was. Not fixed here, because it is loom-hq's: the push BODY is
a constant ("A turn finished"), so a `parked` banner - the turn failed and the agent waits on a person - says
what an `idle` one says.

**A FAILURE SENDS YOU TO THE DOOR, NOT TO A PAGE THAT NO LONGER LISTS YOUR SERVERS.** The owner, 2026-11-12:
"连不上的时候loombot还是提示跳到账户页 … relay主页是不是更合理". It is, and the sentence had gone STALE rather than
wrong: 0.3.7 took the machine list off `/account`, so the press a failure offered landed a person on a page that
cannot show his server, Connect it or refresh it, while the page that can is the relay's own front page, where
the servers are listed with Connect and Refresh under them. `pressDoor` and `repairDoor` now draw
`doorAddress(location.origin)` - the relay's root, DERIVED from the document because the relay is what serves
this page, so production is relay.loombot.ai and a local stack sends its own person to its own door with no
hostname in a bundle - and the words on the press say "your servers". The account's four 403s still land on the
account page, because those sentences are the account's own and one of them names it. No reason word rides a
door any more: `?why=` was the account's arrival card and the servers list reads no query, so the word lives on
the SENTENCE, which is the part a person pastes back to us. `accountAddress` has exactly one caller left, so a
press cannot reach the account page again without the count moving.

**THE VIEWER'S WALK SURVIVES A RELOAD, SO BACK IS NOT GREY OVER ONE.** The owner (2026-11-12): "file viewer的back
按钮有问题，经常是灰色的。是不是浏览历史管理有问题。你审一下代码". Grey is ONE line - `el("back").disabled =
past.length === 0` - and `past` is emptied by nothing but a walk that lands, so the case that is not honest is
the document that REPLACED one at the same address (a frame reload, a re-registration, an eviction and re-open,
a panel reload): the browser keeps its entries across a reload and `timeOrigin` does not, so the new document
stood on an empty stack OVER a real walk. Measured in real Chrome: after the reload `past` was [], the row
GREY, and the browser's own Back landed on an entry the document could not name, asked NOTHING and renamed it -
[a.md, b.md] became [b.md, b.md] and the picture did not move. The walk is now kept where the read is kept
(`app:<ws>:<app>:walk`) and ADOPTED by a document that arrives on an entry a viewer document already named,
gated on the record's own `here` agreeing with what is on screen. A FRESH open is still grey, and right to be.

**AND A BACK THAT MOVES THE BROWSER AND NOT THE VIEW WRITES NOTHING.** `walked`'s unnamed branch used
`replaceState` to copy the view on screen into an entry the document had landed on and refused to ask for, "so
the browser agrees with the screen". Measured with the page's own harness - a fake browser that reports every
entry's name, which a real one only lets you read by walking it: entries ["/w/a.md", "/w/c.md"] became
["/w/c.md", "/w/c.md"] - two adjacent entries naming ONE view, a Back and a Forward between them that can never
show anything, and the only record that the first stood for a.md destroyed. It bought nothing either: the press
after one lands on the entry behind, renamed or not, in the same one step. A guard is a reason to refuse, not
to write. Every other history write was audited the same way, `history.length` taken over CDP on a document
started clean: the kept read writes NOTHING, a landing replaces its own arrival entry (+0), a move pushes
exactly one (+1), the same view drawn twice is +0, a reload is +0 with the entry's name kept, a Back is +0 (a
walk is not a write), a frame navigation takes the next joint entry (count 3 -> 3, index 1 -> 2 in Chrome).

**THE SYSTEM LIBRARY THAT SHIPS IS A PINNED COMMIT, AND THE PUBLISH IS A COMMAND.** The public library was a
HAND copy of the system library's entries, so the two could drift with nothing to detect it - measured at the
commit the pin names, they already had: eight apps' built `src/app.js`/`assets/app.js`, and an `mcp/deno.lock`
the published tree did not have. `library.pin.json` names the repo, the full commit, the 16 entry folders whose
one source is the public repo, and the 7 KEPT here with a reason each (they carry `*_mcp.ts`, the two browser
drivers, `example.ts` and `payload.ts` - programs an agent STARTS with `deno run`, which a build-time embed
cannot serve). The build embeds the pin from the cache and never from the checkout, and `verifyTarball`
recomputes `PIN.json` from the UNPACKED bytes, so a bundle cannot silently carry a stale library.
`deno task library:publish` is five steps that stop at the first failure - gate the source, stage the whole
public tree, write the provenance in BOTH places a reader looks (the commit message's first line and a
`PROVENANCE` file at the public root, `from loom <40-hex>, library as of <YYYY-MM-DD>`), push, then verify from
the remote's own refs by sha256 - and a publish of an unchanged tree is a NO-OP that writes only differing
bytes.

**THE PANEL'S ORDER IS TOTAL.** Two conversations written inside one millisecond tie, and a tie left the order
to `Array.sort`'s stability - so it was whatever order the rows had been inserted in, which after a restart is
the folder listing. `Registry.list()` now ends its comparator on the session id, descending, so the same
sessions come back in the same order from the same disk; "most recent on top" survives the one millisecond it
cannot resolve by saying which session was made later, instead of leaving it to luck.

**A WRITE THAT FAILS IS A SOCKET THAT IS DEAD.** `connectionFor(ws).send` called `ws.send` with no guard, and
`sayState` runs on a 250 ms interval, where an uncaught throw exits the process - so one socket that would not
take a frame took every agent on the machine with it. `RelayConnection.send` now answers whether the bytes
went out (the seam asks `readyState`, because Deno's `send` discards them in silence on a closed socket and
throws only while CONNECTING), and the link concludes from a failed write exactly what three unanswered probes
conclude: drop the socket, climb the ladder, dial again. The frame is not retried - a state frame is a
transition, and the next join re-syncs the page.

## 0.3.7 — 2026-11-11

**A SERVER'S ADDRESS SAYS WHAT IT IS.** The panel used to live at `/d/<device>/s/<session>`. It is now
`/server/<id>/session/<id>`, on the relay and on the machine both, and the two old spellings answer 404 -
there is no alias, because an alias is a second name for the same thing and the point was to have one. The
mount is the tunnel's own prefix, so this touched the seam, the edge, the Durable Object and every rig that
walks a session; the machine's own segment moved from `a` (its word for a conversation) to `session`, which
leaves **one** translation between two vocabularies where there were two.

**A CREDENTIAL NO LONGER STORES A PATH.** The file at `<scope>/.loom/relay.json` held the whole relay URL,
including a mount the current build derives - so renaming the mount stranded a healthy machine, and the only
symptom was a phone saying "that server is not connected to the relay". The address is now derived when it
is read (`SERVER_MOUNT` + the stored id + `DEVICE_PATH`), a stored path that disagrees is repaired rather
than obeyed, and the file keeps only what cannot be derived: the id and the key. This is the second time a
stored derived value stranded a machine; the fix is the shape, not the string.

**THE ACCOUNT'S USER IS `servers`, AND ITS PAGE IS SMALLER.** `/apis/devices` became `/apis/servers` on the
account, and `/account` stopped listing machines: it keeps your profile, your subscription, session backup
and signing out, plus one link to the servers at the relay. Two places listing the same machines was the
defect the move existed to remove.

**A MACHINE THAT CANNOT DIAL SAYS SO.** `/apis/server` used to answer `relay: null` for both "never bound"
and "bound but will not connect". It now says `state: "off"` with a `why` sentence from the daemon itself.

## 0.3.6 — 2026-11-11

**A BROWSER THAT LEAVES NO LONGER LEAVES A REQUEST BEHIND.** Measured on an idle machine: 13.3% of leaves
(8 of 60) left a relayed request alive for ever, with two sockets still established and nothing anywhere to
time it out - `AbortSignal` fires in about a millisecond, but it cannot interrupt a body read that is already
pending, so the door stayed open with nobody on the other end. The body is read through a reader now and the
session's cancel closes it; 0 of 120 in the same rig. A leak that accrues while the machine is idle is the
kind that is only found by looking for it.

**THE SIDEBAR IS ONE STATUS LINE AND ONE PRESS.** `loombot online` with a green dot, or `offline` with a grey
one - `loombot` is the link to the account page - and under it the one press that changes that answer:
`Enable remote access` or `Disable remote access`, with the phone glyph. The three sentences about
reachability are gone; the instant a link has been trying moved into the row's tooltip.

**A SERVER'S IDENTITY IS ITS KEY AND ITS PORT.** `H(key, port)` for every port, no `instance` concept, no
default-port carve-out: one machine running one loombot on one port is one server with one id, and a second
port is a second server. The bind press now compares the id in the credential with the id this server dials,
and repairs an address that names another server instead of answering "you are already bound" - which is what
made a machine unreachable with a press that did nothing. `/apis/instance` is `/apis/server`.

**THE FILE VIEWER'S BACK IS GREY UNTIL THERE IS SOMEWHERE TO GO.** A kept read used to stamp memory's path as
the entry the document arrived on, so an app's own first frame looked like a move away from it and Back was
live on a page that had never moved. A fresh document's Back row is disabled, and a `popstate` naming an entry
this document never showed asks nothing instead of producing a server refusal.

**THE VIEWER KEEPS YOUR EDITOR WHEN YOU SWITCH AWAY.** Coming back to a browser re-read the file that was
already on show, and every draw returned to view - so Edit, switch to another application, come back, and the
editor was gone. A draw that lands on the file already on show, in edit mode, keeps the editor; a draw that
moves you to another file still returns to view.

**THE BANNER SAYS WHICH SESSION, AND THE APP SAYS WHICH PRODUCT.** `Loombot: <session>` over `A turn
finished` was the product's name twice on one lock screen - iOS prints the app's own name as `from <name>` -
so the title is the session's name alone, and the app is called `loombot` from either page you install it.

**THE SILENCE RULE IS ONE LINE IN THE RELAY.** A Durable Object is per machine, so the browsers attached to
it ARE "somebody is in front of this machine": with one attached, a state a person could act on is not pushed
to their phone. Nothing is recorded at a Connect press, so nothing can go stale.

**ONE ENTRY FILE: `README.md`.** A library entry used to hold either `SKILL.md` — "how to do something" — or
`MEMORY.md` — "something a later run should know". The boundary between those two is blurred in the entries
themselves, so the name sometimes asserted a TYPE that was not true, and an agent selecting on it ("stuck, so
read a MEMORY; doing this, so read a SKILL") was misled by the very thing it selected on. Both are now
`README.md`: what the entry is and how to USE it, read by a person and by an agent. `AGENT.md` keeps its name,
because its folder is code, not an entry — it is the file to read before CHANGING the thing it is about.

**WHAT CARRIES THE SELECTION JOB NOW IS `description`, AND IT IS ENFORCED.** It already read as "when to read
this"; a gate now refuses one that is merely a title, because with the type gone from the file name nothing
else tells a reader what kind of thing they are picking up. `as_of` became required of EVERY entry and means
one thing: the date the person who maintains it last checked it and still agreed with it — a maintenance claim,
so a timeless principle carries a date too. The dates on entries that had none came from each file's own
modification time, never invented.

**NOBODY LOSES AN ENTRY.** Every reader decides "is this folder an entry?" by the file name, so a half-done
rename would have lost entries in silence. A gate refuses the old names anywhere in either repository, and a
test reads each library twice and asserts that every folder holding a `README.md` is still found.

## 0.3.5 — 2026-11-08

The release where the machine's name becomes the product's name, its workers stop being invisible, and the
panel stops lying about what it is doing.

**TWO COMMANDS, AND THE OLD NAME IS GONE.** `loom` is the terminal entry point — one session, and it ends with
the process. `loombot` is the page: many sessions, a second device through the relay. The old daemon name no longer exists
anywhere: not in the binary, not in the install path, not in a page, not in an error, not in the docs, nor on
`loombot.ai`. A gate in the tree refuses the retired word, so it cannot come back by accident. Your runtime
directory `~/.loom` does not move; the one folder inside it that followed the binary is now `~/.loom/loombot/`.

**EVERY AGENT'S TRANSCRIPT IS SAVED WHEN ITS RUN ENDS.** Before this, the only thing that ever uploaded a
transcript was a compaction — so a subagent that finished without one left nothing behind, and the account
showed the main session while its workers were invisible. Now an agent's run end is an upload point at every
depth: an agent that finishes, one its parent stops, one you stop, and a session you delete. A compaction
still uploads its archive. Nothing is uploaded twice: one file, one key, and the latest complete copy wins.

**YOUR TRANSCRIPTS HAS TWO LEVELS.** The account page stopped listing sessions — it is the subscription, your
machines, and one line that opens your transcripts, so it no longer grows with your machine's history. One
level in: a session per row, with how much is in it. One level further: that session's records by name, each
with a size, a download, and the same red trash the page already taught you. Records saved under the old file
names appear with the new ones; nothing was migrated.

**THE FILE VIEWER'S MENU IS ON TOP, AND BACK MOVES.** The menu was drawn under the code pane, so `Back` was
half-covered — a stacking bug, not a clipping one. And `Back` itself could stop at `going back…` for ever: a
document that booted from what it last showed named its arrival entry by nothing, so the first change of view
overwrote that entry instead of adding one, and the press had nowhere to go. It now presses the browser only
when the browser has somewhere behind it, and asks the machine otherwise. A listing no longer prints its own
path twice, and no longer offers `../` beside the crumb that already does that.

**THE DIAGRAM'S TYPE SCALES WITH ITS SHAPES.** A breakpoint raised the drawing's text at phone widths while
the viewBox shrank the boxes, so labels spilled out of their own shapes; the type is now in user units, one
size, no overrides. A figure's caption sits under its picture, centred on it.

**AND THE MACHINE STOPS LEAVING ITS OWN PROCESSES BEHIND.** A pty test's `script` wrapper survived a killed
test process and held the pty for ever; it is now reaped by a supervisor that cannot miss a crash. A dev server
is stopped as a whole tree, parents first, answering only when its port refuses. And `loom doctor`, on a
terminal, offers to kill the orphans it found — with the pids it read, never a name to pattern-match.

## 0.3.4 — 2026-11-06

A patch release: four things a person sitting at the panel would have noticed, and nothing else changed.

**THE TUNNEL PROVES ITSELF ALIVE, AND COMES BACK WITHOUT BEING ASKED.** A relay deploy replaces the object
that terminates the machine's socket, and from the machine's side that does not look like an error — the link
just goes quiet, the page stays up, and nothing arrives to say the tunnel died. loombot now asks a question the
relay's own runtime answers for free, one after 15 s of quiet, and three unanswered is a corpse at 45 s, so a
socket the relay no longer has is redialled instead of waiting for the next thing somebody types (`1cbc4d3`).
A link that is carrying anything is never probed, so this costs nothing while you are working.

- **`parked` says parked, and no longer counts** (`1cbc4d3`). The word carries no duration: how long you
  walked away is a number nobody acts on, and a missing instant used to print "waiting for 498327h".
- **A tab the server refuses is dropped — itself, its row, its saved draft, its chips and its apps**
  (`837fb7a`). It used to stay on screen and be retried, so one dead session left a row that could never
  open, one socket and one request per redraw, for ever. A machine that is merely restarting is still
  retried exactly as before.
- **The panel's console is clean** (`1cbc4d3`): nothing puts `aria-hidden` on what has focus, and an app
  frame no longer carries a `sandbox` attribute — the one it had blocked the frame's own storage and its
  console, and an app here is this page's own content, not a stranger's. The reason lives in the comment
  where the attribute used to be.

## 0.3.3 — 2026-11-06

115 commits and 246 files since 0.3.2, which is mostly the client and this machine agreeing about what a
page is allowed to do without asking.

**A RELEASE NOW SERVES THE RELEASE PAGE.** 0.3.2 shipped a bundle that read as a checkout, because nothing
set `LOOM_PROD` and the flag's third rule did not exist: an installed loombot served the DEV half of its own
page — a working **Terminate loombot** button and a paragraph about what dies. A bundle is now a release by
its own construction (`2b85f76`), every way a page differs between a checkout and a bundle is written down
and asserted (`5a70c08`), and the system prompt is the same bytes in both (`641177d`).
`tests/bundle_release_test.ts` asks it of the ARTIFACT rather than of the source.

**A CHATGPT SUBSCRIPTION IS A PROVIDER HERE, AND ITS ENDPOINT IS UNPROVEN.** `chatgpt:MODEL[@URL]` is the
one provider that is not `baseUrl + apiKey`: it reads the OAuth token the CODEX CLI wrote
(`$CODEX_HOME/auth.json`, at call time, never copied, cached or logged) and posts to the endpoint that
subscription entitles. The file, endpoint, headers and body were read out of the reference client; what has
NOT happened is an answer — there was no subscription to try it on, so a stub that speaks the documented
shape is the evidence. One command settles it the day there is one: `deno task test:live:chatgpt`.
"Add model" learns it: one chip, one block that says who you are, one press that runs `codex login`.

- **Notifications are the ACCOUNT's business, not the daemon's** (`726c78b`): loombot sends up an INTENT on
  the session's state — a turn that ended, or one that failed — and the relay's object gates it on live
  sockets. A finished turn pushes nobody.
- **A session's state is one control frame** (`2a46857`), and a switch is a new document, so its transcript
  lands at the bottom (`4b0d46a`).
- **Two client sockets per device, and the action is DISCONNECT a tab** (`6a0a431`).
- **`drop` is deleted** (`c5123bb`): a peer the relay introduced is live, so loombot has no word for ending a
  browser's session, and the terminal-1008 sentence went with the frame that produced it.
- **The asking has a budget** (`20178fb`) and it says "failed to connect"; **a connected machine that did not
  answer says so** in its own sentence instead of looking like a dead one (`67adfe9`).
- **The machine is silent when nobody is looking** (`46beee5`): the beat became a question asked while
  somebody is watching — measured 0 requests and 0 frames in an hour of an idle panel.
- **The file viewer**: the menu fits inside its box, Back walks FILES, a markdown link is a link, a URL opens
  in a tab of the real browser, and a download in a RELAYED page comes over the app's own channel in 512 KiB
  chunks — the loopback listener that served only the un-relayed case is deleted.
- **Four compatibility mechanisms and four legacy file-format readers are deleted** (`c6ced90`, `eae3a24`):
  one machine, restarted on request, so there is no version skew left to be compatible with.
- **The release job is ONE job** (`669e0a2`): a full Actions artifact quota can no longer skip a publish,
  which is how 0.3.1 and 0.3.2 both came to be finished by hand.

**KNOWN AND NOT FIXED IN THIS RELEASE:** the ChatGPT endpoint above has never answered; and the presence
fan-out on a large account, carried over from 0.3.2 unchanged.

## 0.3.2 — 2026-10-28

**THE POINTER MOVES OFF 0.3.1, WHOSE BUILD RAN THE REPL WITH `--allow-all`.** That experiment — a compiled
loom that re-execs itself as the repl child — was measured, refused (a runtime `revoke({path})` against a
global grant is a silent no-op) and reverted on main (`9254fb5`), so this build spawns a real `deno` scoped
to the workdir again.

**THIS RELEASE CARRIES NO NOTIFICATIONS AT ALL.** Push was removed from the relay tonight (relay `8400886d`
and later): `/push/key` and `/push/wake` answer 404 on the live relay, the service worker keeps only its
app-fetch carriage, and the two push spikes were deleted with a migration (v4). Nothing in this release
stands in for them; the notification moved to loombot.ai and ships in a later release.

- **The machine answers a repeated send id instead of delivering the message twice.** loombot keeps the last
  eight ids per session, so the page's retry — the same message under the same id — is answered again and
  delivered once.
- **One recovery rule for a lost ack.** A frame that left is re-sent under its own id; a frame that never
  left is the composer's only copy — and the sentence a person reads says which of the two it is.
- **A sentence names what the page knows.** "The relay refused this page" is gone: the page's own handshake
  clock says so in its own words, and a relay refusal's own reason reaches the person instead of a guess.
- **The relay stops introducing a browser to a device that has gone quiet** — 60 s without a word — and the
  object answers the device's beat itself, so a quiet healthy machine is not mistaken for a dead one.
- **The client's dial path has one predicate, one clock and one budget.** Four spellings of "ready"
  collapsed to one, four stop-and-dial paths to one, two idle timeouts to one.
- **The shell is a grid: the transcript is the only scroller.** The composer cannot move, and nothing can
  cover it.
- **A locked phone comes back to a live link** (resume, then redial).
- **The settings sheet is its own view** — the mark, the title and one way out; the app strip is not
  reachable under it.
- **Push and 1,448 deployed lines of experiment are gone from the relay.** The relay's runtime is ~1,700
  lines doing four jobs.
- **The relay cannot be rolled back to a config without migration v4.** Cloudflare refuses it: the code can
  move in either direction, the config only moves forward.
- **KNOWN AND NOT FIXED IN THIS RELEASE:** notifications (moved to loombot.ai, a later release), and the
  presence fan-out on a large account.

- **A download works in a RELAYED page: the bytes come over the app's own channel, in chunks**.
  Xiaohu pressed Download on a file in the viewer from his PHONE and nothing
  happened. The route was `http://127.0.0.1:<port>/d/<token>` (`download.ts`, `Deno.serve` on an ephemeral
  loopback port) — and that URL is resolved by THE BROWSER'S machine, where 127.0.0.1 is the phone. The
  app channel is the one carriage a relayed page has (`relay/peer/sw_source.ts` `CARRIED_FRAME` carries
  `/d/<device>/a/<session>/app/<name>/...`), so the frame now carries `download {token, name, bytes,
  chunk}` and the page POSTs `__event {event: "download", data: {token, offset}}` until the answer says
  `done`, collects the base64 into ONE Blob, and presses an `<a download>` on a `blob:` URL. THE LOOPBACK
  LISTENER IS DELETED, not kept beside it: it served exactly the case the channel also serves, and one path
  is one thing to keep true. `CHUNK_BYTES` is 512 KiB because that is 699,052 base64 bytes — ONE
  device-tunnel frame (`MAX_PAYLOAD_BYTES` 1 MiB) and ~4% of the relay's message cap (`MAX_MESSAGE_BYTES`
  16 MiB), with the app's own socket measured at 32 MiB carried. Tests: `tests/app_viewer_edit_test.ts`
  drives the chunk protocol against the real server (2*CHUNK+7 non-UTF-8 bytes, a boundary past a chunk, an
  empty file, undeclared and withdrawn tokens) and drives a RELAYED page — the edge's real `CARRIED_FRAME`,
  everything else a network refusal, as 127.0.0.1 is on a phone — through a real loombot to the file's own
  bytes on disk (5 MiB + 123, eleven answers); the page's own unit test presses the row and compares the
  Blob to the file, and refuses an answer whose base64 does not decode to the length it states;
  `test/browser-test/folder_check.ts` saves NINE MEGABYTES in real Chrome inside the panel's own sandbox and
  reads the file back off disk. Mutants run and red: a frame carrying a loopback URL, a chunk encoded as
  UTF-8 text, and a boundary that seeks one byte past the offset it reports.

- **The upload answered the guard's 401 instead of renewing, so a stale session was a picture that never
  landed**. Xiaohu's screenshots failed with "did not get a readable answer
  from the machine -- press send again (why=upload-answer)" and `<run>/uploads/` stayed empty. MEASURED on a
  loombot started for the purpose: `POST /a/<id>/upload` with a live session cookie answers `200` with the
  chip and stages the file, and the same POST with a cookie that names a session the machine no longer has
  answers `401 text/plain` ("Open /pairing in a browser and type the six-digit code loombot printed in its
  terminal") and stages nothing. The state is ordinary: `SESSION_TTL_MS` is fifteen minutes and ABSOLUTE
  (`sessions.ts` `verify` never extends it) and the session table is in memory, so every loombot restart puts
  every open page in it; on a phone that has been away, the press after unlocking is the first request out.
  The EDGE was measured too and is not the branch: the same POST down a real tunnel (a real relay worker and
  a client lease, the route `relay/peer/dev_check.ts` drives) answers `200` — `/s/<id>/upload` is a
  plain-text 404 the page never sends, and a body past the door's 8 MiB cap is a stream RESET
  (`why=upload-link`). The upload was the ONE request that went out through `platform.machineFetch` instead
  of the page's own rule (`panel.js` `authedFetch`: a 401 is a session that has run out, renew and ask once
  more — the guard runs ahead of every route, so a second ask is not a replay); it now does (`uploadFetch`),
  and a renewal that cannot happen does not navigate away mid-send, it hands the 401 back. AND THE ANSWER IS
  READ AS TEXT BEFORE IT IS PARSED (`unreadableAnswer`): a non-JSON answer used to be discarded whole, which
  is how the machine's own sentence came out as "no readable answer". Pinned against the real page in
  `tests/web_status_test.ts`: with a device key the 401 becomes `challenge`+`session` and a second POST whose
  chip rides the frame; without one the composer quotes `401 unauthorized` and `(HTTP 401)`. Mutant:
  `uploadFetch` returning the 401 instead of re-asking turns the test red.

- **An app closes with loombot: bridge death is an exit, not a recovery**.- **An app closes with loombot: bridge death is an exit, not a recovery**.
  Xiaohu's ruling reverses app-revive - 'loombot重启就mcp就没了，app也消失': a loombot restart takes the
  registration, the tab and the panel with it, so the process f6b7's re-registration ladder kept alive
  was re-mounting a page on a strip nobody can see. In the shared channel layer
  (`loom/library/building-a-loom-app/channel.ts`, which `app_mcp`, `viewer_mcp` and `board_mcp` all
  mount) the re-registration ladder is DELETED - `reregister()`, `giveUp()`, `MAX_REGISTERS`,
  `REGISTER_RETRY_MS`, the `maxRegisters`/`registerRetryMs` init options and the
  `recovered()`/`lastRecovery()` state, with the `state` tool's two recovery fields in `app_mcp`. When
  the dial ladder runs out - three dials, KEPT, because they ride out a socket that died under a loombot
  that is still there - `bridgeGone()` logs 'loombot is gone; this app closes with it (<why>)', tells the
  agent one `notifications/app/closed {by: "channel"}` whose verb is starting the app again once loombot
  is back, flushes the tail and exits 0. THE DISTINCTION THE RULING DRAWS: an intentional unmount
  round-trip (the agent's stop, a rule's close - anything that set `stopping`) keeps its graceful path
  and never reaches the death exit, so a self-unmount cannot be mistaken for bridge death. Tests: the
  two re-registration tests are inverted (a loombot that stays gone ends the app within the dial ladder's
  bound, exit 0, the reason named in the log and the notice, and NOTHING re-registered; the ending is
  said exactly once and then the process stops), a new test pins that an intentional unmount does not
  death-exit, and the second-outage test keeps the reset property and now ends on the second outage.

- **A ghost registration cannot outlive its server: an ending tells loombot before it exits, and loombot
  reaps what a killed process leaves**. Captured live on 2026-10-26:
  the viewer MCP was SIGTERM'd mid-life, its unregister never landed, and loombot kept the registration —
  so every re-registration after it, INCLUDING from a fresh process, was refused with "cannot register
  app viewer: it is already registered by MCP server ...". The app's name was held by a corpse and the
  only cure was a loombot restart, which ruling 2 (an app lives exactly as long as its MCP) is supposed to
  make impossible. TWO HALVES, because either one alone leaves a door open. (1) THE SHUTDOWN ORDER
  (`loom/library/building-a-loom-app/channel.ts`): `unmount` posts `/app/unregister` itself, bounded at
  `UNREGISTER_GIVE_UP_MS` (2s), as the last thing it does, and `close` reuses it — it was the other way
  round, `close` posting and awaiting nothing while every other ending (`app_mcp`'s SIGTERM, its stdin
  closing, `viewer_mcp`'s both) exited without posting at all. (2) THE REAP (`loombot/routes.ts`,
  `loombot/registered.ts`): the harness's `serverGone` is somebody else's bookkeeping, so loombot now reads
  the evidence it has — when an app's last player socket closes it arms `APP_REAP_MS` (10s, unref'd) and
  drops what is still registered if nothing reconnects, `RegisteredApps.corpse` answering the narrow
  question (a socket that existed and went, nothing connected now, no re-registration since) — and a
  fresh server of the same owner does not wait for the bound: `register` takes a corpse over at once AS A
  REPLACEMENT, so the version, the etag and the player credential carry forward and an open page is not
  reloaded for nothing. Two guards kept and one added: a live server's registration is never reaped (a
  redial cancels the timer), two agents may still register one name (the reap is keyed by the served id,
  which carries the agent), and `unregister` now matches the SERVER as well as the owner — awaiting the
  POST is what lets it arrive after the successor is mounted, and owner alone would delete a live app.
  MEASURED: the card's rig (SIGTERM an MCP, mount a fresh one at once) PASSES on main in one process —
  `Session.#serverExited` calls `serverGone` — so it is kept as a pin and the doors it does not cover
  carry the new tests (`tests/app_ghost_test.ts`, plus `tests/channel_test.ts`). Six mutants, each
  compiled and each killed; two of the first attempts were vacuous and the mutants said so.
- **The machine mints its own VAPID key the first time Notifications turns on, and the paste field
  dies**. Asking a self-hosted user to paste a private JWK was spike
  plumbing, not product: on the first toggle that can subscribe, the page asks `POST /apis/push/key`
  and the machine generates an EC P-256 pair over WebCrypto, stores it in `<scope>/.loom/push.json`
  (0600), and serves the public half - the page subscribes with that half and hands the subscription
  over the session socket exactly as before (`notify-subscribe`). AN EXISTING KEY IS NEVER
  REGENERATED: a subscription is bound to the key it was made with, so a second device's toggle lands
  on the same half (`PushStore.ensureKey` returns the held key unchanged, and two overlapping first
  toggles share one in-flight generation rather than minting two). `POST /apis/push/vapid` and both
  paste fields (the private-JWK field and the subscription textarea) are removed: a subscription can
  only ever be made with the half the machine itself serves, so a paste had nothing left to hand
  over. `PushStore.setVapid` is gone with its route - a machine never replaces its key now - and a
  key that cannot sign is refused when the config is READ (`parseVapid` on load), not when a push
  needs it. Tests judge all three acceptances (first toggle mints and serves, the file 0600; a
  second toggle lands on the same key with the held subscription surviving; the served half verifies
  the signing key through `vapidAuthorization` - the crypto acceptance from the push card, reused)
  and both mutants are killed: a toggle that regenerates an existing key, and a served half that
  does not match the signing key.

- **A SIGSEGV from the test RUNNER is now a sentence, not a re-run invitation**.
  Measured on 2026-10-24: `deno test -A --parallel tests/` died with exit 139
  **3 of 6 runs** (plus the five the card records), every one of them the `deno test` process ITSELF, with
  **zero failures** and the last lines of output being tests that PASSED — so the gate's last words taught
  the reader to run it again until it was green, which is the reflex `a-red-gate-is-a-question` exists to
  stop. The three crash reports this session produced agree byte for byte: the same 13 native frames, 8 JIT
  frames, `KERN_INVALID_ADDRESS at 0x8`, on a `tokio-runtime-worker` thread, ~200 s in, and the machine's
  own ceilings were clear at every death (~32 deno and ~950 processes under a 1,392 limit, ~2.5 GiB of deno
  RSS of 8 GiB, 1,048,575 files) — so this is not a process, descriptor or memory ceiling the suite reaches,
  and the crashed runs were on a LIGHTER box than the ones that finished (load 32 against 35-37), which is
  the opposite of the load story. `tests/stream_differential_test.ts` passes alone 3 of 3 (32 tests, 0.6 s),
  and `DENO_V8_FLAGS=--no-concurrent-recompilation` — on the step since 2026-10-16 for exactly this — was
  ON for all six measured runs, so a V8 flag does not close it. `tools/run_tests.ts` now runs the step: it
  keeps the flag, passes the child's exit code through unchanged, and when the child dies of a SIGNAL it
  prints one block that names the runner, says there is no failing test behind it, and says what to do
  instead (the files you changed; count runs, never one green one). `tests/run_tests_test.ts` pins the
  sentence, and `tests/test_changed_test.ts` pins that the step has a wrapper at all.

- **A machine that was away for a MOMENT is no longer reported as a machine that is gone**.
  Xiaohu restarted loombot at about 2:25 and read the address the account page had been
  reached by: `why=no-machine&device=0ee9507ec6d31077132cf25347d859f0`, the machine OFFLINE on that page — and a
  refresh a moment later said ONLINE and connectable. The relay knows a machine by the socket it holds, so for the
  seconds the machine spent reconnecting its object answered "there is no machine here", the relay client's status
  callback called `leave(NO_MACHINE)`, and a MOMENT WAS TREATED AS A FACT. **No path navigates on its own any
  more**: `leave()` is reachable only from a person's press, a rule the four 403s joined on 2026-10-24
  (`99439e3`) with the claim refusal, and the two that were left are now with them — the NO_MACHINE status and the
  visit with no credential at all. A relay "no machine" is READ AGAIN before it is believed: the answer that
  starts the window and two more re-dials 2.5 s apart, about five seconds, with nothing said, drawn or navigated
  while it runs (`client/platform.relay.js` `absentStep`, `ABSENT_REREADS`/`ABSENT_GAP_MS`/`ABSENT_DEADLINE_MS`).
  A machine that comes back inside the window produces NOTHING AT ALL; one that stays absent earns the relay's own
  sentence, the reason word (`why=no-machine`) and ONE press at `accountAddress('no-machine', device, origin)`,
  drawn on the composer's own line by the same `client/panel.js` `panelMsgDoor` a refusal uses. **A read is a DIAL
  and not a status**, which is the dev stack's own finding: after `NO_DEVICE_CLOSE` the peer stops and the page's
  ticker repeats the same frozen answer once a second, so a window that counted statuses counted three reads in two
  seconds and said the sentence before its first re-dial; and `handshaking` counts as the machine being back,
  because the relay admits the page's socket before loombot's hello arrives (a window waiting only for `ready` said
  the sentence over a machine already there). Bounded twice, against the 2026-10-18 forever-page: the count, and
  `ABSENT_DEADLINE_MS` for a window that no answer ever closes. **MEASURED IN CHROME against
  `deno task devstack --local`** (`test/browser-test/relay_redirect.ts`, 7 of 7): the four states all STAY and say
  their own sentence with a door carrying the right `why=`; a press lands on the account; and the 2:25
  reproduction itself — the machine's socket killed and restored inside the window — says nothing, offers nothing
  and does not move, where its control (killed and left dead) says the sentence and still does not move.
  `tests/client_redirect_test.ts` drives the window, the frozen status, the return, the deadline, and a door
  pressed twice. What is NOT changed: the four 403 sentences and their behaviours, and `fc1d22e`'s sentence for a
  refused dial (card 2804's lane).

- **The task board's list carries a ROW, and a card's body is its own request**.
  Measured on Xiaohu's own board: 164 cards, 1,556,519 bytes of text of which the
  front matter is 71,138 (4.6%) — and every re-read sent all of it, because `rules.ts` `boardFrame` read
  every file and put every record's full text in the frame, while a click did not ask for a row (`showing`
  folded the state and the page drew the detail out of the frame it already had). The same board today, 259
  cards, measured before and after the change in one process: the list's frame is **1,977,123 bytes before
  and 58,208 after** — 7,633 bytes a card down to 225, and 93.8% of what used to travel was text nobody had
  opened. Three reads now, each mechanical and none of them a turn: `board` (`ready`/`reload`/`refresh`)
  carries a **ROW** per record — id, title, state, tags, owner, worktree, updated, and nothing else
  (`rowOf`); `card` carries **ONE card**, whole, rendered beside its own words (`cardFrame`, the same
  `rendered` the markdown tests already pinned); `search` carries the **IDS** a query matched (`searchFrame`).
  **THE FILTER STILL REACHES THE BODY, and that moved rather than went**: `matches` is now `rules.ts`'s, run
  over the record read off disk, so the page holds no corpus and a query is one request whose answer is ids —
  the page's own `matches(rec)` is gone, and so is the assertion that a keystroke sends nothing, because both
  lived in the arithmetic that needed the corpus; `tests/board_page_test.ts` asserts the same visible result
  (a word that is in `why` and in no title still finds the card) plus, on the rules side, that `matches` reads
  both halves of a body and requires every word. What this costs is stated: one request per card opened and
  one per narrowing keystroke — plus ONE MORE when a re-read arrives with a query still in the box, because
  the ids the page holds are an answer and new rows are not what they were computed from — each a synchronous
  `readBoard`, 19-31 ms for 259 cards on this machine and 81-126 ms with it at load average 34, against the
  old frame's 247-289 ms, of which 217 ms was the markdown renderer running over every one of the 259 bodies a
  list never draws. **The mtime/size cache is deliberately NOT here**: the server still re-reads every file,
  that fix is independent of the bytes on the wire, and two changes in one commit cannot be measured apart.
  The browser proof is Xiaohu's; `test/browser-test/`'s board rigs were not run for this.

- **An app's push NAMES THE PARTS that changed and carries ONE NUMBER for how new it is**
  (Xiaohu: "the file viewer is a file or folder path plus
  an optional line number; the board is the task list... but if a TASK's status changes, does that change also
  force the front end to switch what it is showing?"). `CLIENT_EVENT_APP` is now
  `{event:"app", app, parts:["list"], rev:12}`, and every frame an app writes to a page carries the same two
  fields — answers and `ack`s included (`loombot/routes.ts`, `channel.ts` `named`/`touched`). `parts` is WHAT
  changed, in the app's own vocabulary (`file`, `tree`, `cursor`, `shown` for the viewer; `list`, `card`,
  `shown` for the board); `rev` is one monotonic number per app, moved where the app's state is assigned and
  never on a request, so the answer to a page's own save makes the push that echoes it free — **a save whose
  own change is pushed costs ONE request instead of two**, asserted in `tests/app_viewer_edit_test.ts`.
  **THE POINTER IS ITS OWN PART** (`shown`), which is the whole answer to the question above: a status change
  writes `list`, `shown` is not in it, so nothing about a data change can move a page off the card its reader
  is reading — `tests/board_page_test.ts` changes a listed task's state under an open card and asserts the
  card stays, and asks nothing of the server. **A NAME CAN ONLY EVER SAVE A READ**: a page reads the parts it
  is DRAWING among those named, and an unknown name — or a push naming none — means READ EVERYTHING, so a
  forgotten name, a wrong name and an older loombot each cost a request and none can cost an update
  (`loom/library/building-a-loom-app/SKILL.md`, the page contract, rule 7, which also states what the number
  CANNOT do: one number cannot certify which parts a page holds). Both directions are backward compatible and
  tested: an app that names nothing sends neither field, and a page in front of a loombot that carries neither
  reads on every notice. `loombot/app_channel.ts` keeps nothing — the dedupe is the page's, because the page is
  the only thing that knows what it has drawn.

- **A refusal says WHICH of the account's four it was, and stops taking the page away**.
  `POST /client/lease` answered **403 five times in four hours against eighteen
  successes** on Xiaohu's own relay page, and every one of them redirected to the account page in the same
  turn the answer arrived - so the sentence the account had just sent (`phone_revoked`, `device_revoked`,
  `not_entitled`, `too_many_clients`: one status, four different remedies) was never on a screen he could
  read. The page now STAYS on a 403 and draws the account's `message` **verbatim** where a phone actually
  looks - the composer's own status line, and the panel's record beside it, the two slots `03ed` gave the 401
  (`client/platform.relay.js` `refusalSentence`/`refusalAct`, `client/panel.js` `panelMsgDoor`) - with the
  account page for THIS machine as ONE PRESS under it (`refusalDoor`: the same `accountAddress` a redirect
  used to carry, so a press is never a worse destination than the navigation it replaces). It overturns
  `03ed`'s exit decision on the one thing that decision never weighed: **a page that navigates cannot say
  why**, so "say it, then leave" was incoherent and the sentence left with the document. A body the page
  cannot parse is still a sentence - refused, and that its reason was not readable (`relay/peer/credential.ts`
  `UNREADABLE_REFUSAL`, the 403 fallback) - because silence is the defect this card is about. The 401 path is
  UNCHANGED, and the two states with nothing to say still leave (`no-credential`, `no-machine`).
  `tests/client_redirect_test.ts` drives all four through the account's own body one by one (a test that only
  asked "was a sentence said" is the test that let one sentence stand for four), asserts the unparseable body
  and the 401, and reads `client/platform.relay.js` for the `leave(REFUSED)` that must not come back.
  `test/browser-test/lease_renewal_probe.ts`'s r3 verdict is now the sentence on screen and the press, and its
  browser proof has not been run: that is Xiaohu's.

- **An app is fetch-first: its data is one POST, and a change is one message**
  (Xiaohu: "I want simple and efficient"). The service worker at the edge already
  carries an app's HTML, CSS and `app.js` under `/d/<device>/a/<session>/app/<name>/`, so the app's DATA now
  takes that same carriage instead of the socket that had none: the page POSTs `{event, data}` to
  `__event` under its own address (`loombot/routes.ts`, resolved by `app_channel.ts` `appCall` — one request at
  a time per app, correlated by a `reply` id that `channel.ts` puts on every frame produced while answering,
  and stripped before the page sees it). A frame from an app with nothing waiting for it is a PUSH: it reaches
  the page that holds the frame as ONE word (`CLIENT_EVENT_APP`), the page posts
  `{type:"loom/app-changed"}` into the frame, and the frame re-reads. `relay/peer/sw_source.ts` carries the
  POST and its body beside the GET it already carried, and `client/platform.relay.js` `assetUrl` no longer
  falls back to a `blob:` FRAME: a browser with no service worker is given a sentence in the panel, because a
  `blob:` document is a third kind of app with an opaque origin. `loom/library/building-a-loom-app/SKILL.md`
  is the contract now, including what an app CANNOT do — no high-frequency streaming, a decision is not
  answerable in a request, and an app in its own tab loads and works but hears no change. **The two shipped
  apps still open their socket and are unchanged**: converting `task-board` and `file-viewer` (each with its
  own page test) is the rest of the card, and the injected token, redial and frame-decode jobs in
  `appPageSnippet` are deleted with the last of them.

- **Unbind revokes again: loombot was asking a path the account service does not own**.
  `revokeSelf` posted to `<account>/apis/devices/<id>/revoke` — commit `99f7d23`
  moved every one of LOOMBOT'S OWN actions under `/apis` and swept an EXTERNAL URL up with them — so the POST
  landed on the web site, which answers a page path with **405 and an empty body**. Nothing was ever revoked:
  seven rig runs left seven machine rows on the test account, each reported as `409 the account has no machine
  of this id any more`. The path is the account's `/devices/<id>/revoke` again, and the no-such-machine answer
  is now reached by the account's own word (`404 no_such_device`) rather than by a status number — every other
  4xx, a 405 and a body that is not JSON included, is reported as THE ACCOUNT'S REFUSAL, which is the fact a
  person can act on. Measured end to end by `test/browser-test`, which grew an eighth step for it: bind,
  unbind as the device, read the account's list. The machine leaves it, and the rig no longer revokes by hand.

- **REVERTED: `4dbbc78`, "a compiled loom re-execs itself for its repl child"**.
  It worked: with `PATH=` emptied, `loom --doctor` exited 0 and a repl turn wrote
  its file, and the child revoked `ffi`, `sys`, remote `import` and `run` — every grant that CAN be narrowed
  at runtime. What it could not do is the thing the card was for: `Deno.permissions.revoke({path})` on a
  globally granted read/write/net is a silent no-op, because it purges granted DESCRIPTORS and never
  `granted_global`, which is non-empty under `--allow-all`. So the child was the artifact itself and could
  read and write THE WHOLE MACHINE, where the release before it spawned a real `deno` with
  `--allow-read=<workdir>` and stayed inside the workdir. Measured, then reverted: a shipped loom's repl
  being scoped is worth more than a Deno CLI not being needed. The grant is the thing; the dependency is
  the price. `tests/deno_cli_test.ts` still pins what a compiled loom requires, and the mechanism is
  recorded in the library so the next attempt starts from the measurement rather than from the hope.

## 0.3.0 — 2026-10-17

- **The repository has a name, and the boundary has a test.** `xiao-hu/loombot` is `xiao-hu/loom`, and the
  directory is `loom/`. The interface the rest of the system builds on is now a NAMED, COMPUTABLE thing: the
  16 files under `relay/` whose imports never leave `relay/` (`protocol`, `admission`, `lease`, `clock`,
  `crypto`, `stream`, `http`, `client`, `device`, `device_url`, `door`, `peer`, `peer_crypto`, `peer_http`,
  `peer_ws`, `lease_issue`).

- **The edge is not in this repository any more.** The worker, its `wrangler.toml`, its assets, its two
  rigs and its tests are `loom-hq/apps/loom-relay`, and it reaches the wire through ONE GENERATED LINE
  (`wire_source.ts`, three relative re-exports, checked in its gate) rather than a copy. The copy was built
  first and a measurement killed it: `wrangler deploy --dry-run` bundles a relative path into the other
  repository perfectly well. `landing/`, `tools/dev_stack.ts` and loombot.ai's own icon test went with it -
  so this repository now has no `wrangler.toml` and does not name the other one anywhere it does not have to.

- **The phone's shell and the client's document are built by the edge, from here.** `relay/peer/shell.ts`
  exports `phonePage()` and writes nothing: the content is this repository's page and the home is that one's
  asset.

- **The client split is finished.** One source (`client/panel.js`), two platforms (a fetch one and a tunnel
  one), two builds; the third client - a page of its own - is retired, with 7,378 lines of the design it
  belonged to.

- **The edge's account line says the bound sentence** (`bound to loom · remote access is on`), because the
  reader of that document is by definition reaching the machine through a link that only exists when the
  machine is bound.

- **Formatting is one width (100) across both repositories**, with `board/` and `docs/` excluded and prose
  left wrapped as written.

## 0.2.6 — 2026-10-17

- **The relay serves ONE page again, and it is the client's own.** The old path is retired: 7,378 lines gone
  (`client/remote.js`'s remote half, the artifact it carried, the service worker and its registration, the
  `/slots` route, the second copy of the worker, the esbuild crypto seam). What replaces it is one built
  document at `/client/`, one socket at `/client/ws`, and a page that fetches nothing.

- **A person can now actually get to it.** The account's Connect button has always answered with a link to
  the relay's root and a one-time ticket, and the root was a 404: the link opened nothing. The root is now a
  307 to `/client/`, the page spends the ticket with the account, and the lease it gets back is what the tab
  keeps. Measured end to end by `relay/worker/credential_check.ts` - a real browser, a real relay, a real
  account, a real loombot, 42 checks.

- **The client lease loses `clientId`.** A field required by the format and read by nothing that decides
  anything. A lease that still carries it is refused AT THE READER, so an un-updated account is refused
  loudly rather than accepted quietly; the account's own one-line change ships with this.

- **`DEFAULT_MAX_PROCESSES` 64 -> 32**, and `DENO_V8_FLAGS=--no-concurrent-recompilation` on the test task.
  The first is the agents' own quota, lowered because a quota nobody spends is unspent attention; the second
  is because the `EXIT=139` that kept killing suite runs is upstream (`deno_core` drops a realm's op contexts
  before `Isolate::Dispose` joins V8's concurrent-optimization jobs), and the flag takes it to zero.

- **One module both pages compile in** (`ui/`, 186 lines importing nothing): the tokens and the three renders
  the client page and loombot's own panel actually share. A component takes WHAT A SESSION IS and never takes
  WHERE IT CAME FROM - which is checkable, and is what makes it a library rather than a second client.

- **`loombot`'s own page LIVES**, and the design now says so. Eight of the fourteen routes once listed as
  'dying with the old page' are its chrome, and it does not die.

- And a pass over twenty-seven stale comments and dead code that four read-only audits found: a live refusal
  message telling users to pass a flag that was removed in October, a gate that could never fire, four
  comments about an insertion that stopped happening, and `AGENTS.md` telling every agent there was no
  pre-commit hook while one sat installed in the same clone.

## 0.2.5 — 2026-10-15

- **A compiled `loom` could not start at all: it printed NOTHING in a terminal and hung forever.** The cause
  was a cycle in the VALUE-import graph — `loom/cli/tui.tsx` imported `dim`/`paint`/`spaced` from
  `./mod.ts`, which re-exports `chat` from `./tui.tsx`. A source run is unharmed (the Deno loader resolves
  it, which is why nobody saw this), and the release pipeline resolves it differently: the binary stopped at
  that module's instantiation, wrote not one byte, and created no session — while `--doctor`, task mode and
  `loombot` stayed fine, which is what made it hard to read. Measured by building the release locally and
  giving the binary a pty: **85 bytes of output before, 395 after** (the source run emits 397, and both print
  the welcome and draw the frame). The fix moves the item-look functions into a leaf, `loom/cli/paint.ts`,
  and `mod.ts` re-exports them, so no caller moved.

- **`tests/import_cycle_test.ts`: the value-import graph of `loom/` must stay acyclic.** The cheap half of
  the bug above, and the half that would have caught it. Type-only imports do not count — they are erased
  before a module graph exists, and with them included this repo has two cycles that cannot hang anything.
  Verified both ways: restoring the cycle fails with the path (`cli/tui.tsx -> cli/mod.ts -> cli/tui.tsx`).

- **The app panel cannot take more than 75% of the viewport.** Shrinking the window from a large screen to a
  small one left the conversation crushed to one character per line while the panel kept the pixel width it
  had been given, and reopening the app simply re-applied that stored width. `--appw` still holds what the
  person chose; `--appw-eff` is `min(var(--appw), 75vw)`, spent by `#app`, `#log` and `#bar` alike. A resize
  handler would have to run on every path that restores state — a drag, an open, a restored session — and
  would still miss one; a clamp in the sheet cannot be forgotten by a caller.

- **One content lane: `--lane` in `loombot/theme.ts`, instead of `900px` written out nine times.** The same
  value now drives `.inner`, `#row`, `#chips`, `#composermsg`/`#startmsg` and `#statusrow`, and it is
  defined in BOTH colour schemes (`app_viewer_test.ts` holds every published name to appearing in each).
  The file viewer, which is its own document in the app frame and cannot read the variable, spends the same
  number with a comment naming it — its reading column was 46rem (≈736px) against the shell's 900px.

- **"The shipped library" is now "the system library".** It is the tree loom itself owns, as against the
  user library (`~/.loom/library`) and the workdir library; "shipped" names a distribution event, and the
  same tree exists in a checkout where nothing was shipped. 202 occurrences replaced across 39 files; the
  167 that remain are ordinary English about artifacts (and the value of a shipped default). Public shapes
  that changed: `loom --doctor`'s `report.json` root kind is `"system"`, and agent-ab's task spec takes
  `root: "system" | "global"`.

- **`docs/release.md` names a fourth blind spot: the interactive path of a compiled binary.** `package`
  verifies `--version`, `--doctor`, a real repl exec and a `loombot` boot on every artifact — and none of those
  loads the TUI, which is how the cycle above shipped through 0.2.0 to 0.2.4 — measured on the 0.2.0 binary as well.

## 0.2.4 — 2026-10-15

- **The file viewer's header is at most two rows.** A long path pushed the grey facts and the buttons onto
  rows of their own, so the header grew with the path: measured in Chrome 155 at 390x844, 136.44px became
  88.45px (four bands to two), and all eight long-path cells now hold two rows. The cause was
  `#meta { min-width: min(100%, 26ch) }` inside `@container (max-width: 32rem)`; `min-width: 0` lets the
  facts wrap under the path instead of pushing the buttons down. The wide-header control is untouched
  (85.08px before and after) and `#actions` is the same width (144/92/190.67), so no click target shrank.

- **Comments that had drifted are true again - and one of them was a test.** Seventeen files of citations,
  prose and byte counts were corrected against the tree: names of tests that had been renamed, modules cited
  in the present tense after they were deleted, and two figures replaced by ones git can reproduce
  (`341,056` at `ddda062^` against `80,584` at `ddda062`, the commit that took KaTeX out). The test fix is
  `tests/repl_background_test.ts`: it demanded a sentence that `agent.ts` only builds when the resource count
  was actually taken, while the assertion four lines above explicitly allows the count to be absent - two
  assertions that contradicted each other, which is what made the pre-push gate red twice. It now asserts per
  branch, keeps the strong case unchanged, and passes 8/8 five times.

- **loombot's panel says which account it is bound to, and can leave it: `Bind to loom`,
  `bound to loom: <account>`, `Unbind`.** `Sign out` left that line, because the lease is per USER - signing
  out from one workspace would affect every workspace of that user - so it belongs to the account page, which
  already has it. The account is read from the credential (the service already answered it and loombot was
  discarding it), or from the lease for a credential written by an older loombot, and it is FILTERED rather than
  escaped, like the device id beside it. `Unbind` is deliberately not best effort: forgetting a credential is
  local, but unbinding is an account act, so a refusal is the account's own 409 and nothing changes.

## 0.2.3 — 2026-10-15

- **A bundle you can run without the 80 MB binary, on a DENO WE PIN.** `LOOM_FLAVOR=bundle` asks the
  installer for a `.tar.gz` holding the same two programs as JavaScript bundles, the files they read at
  run time, a launcher and `DENO_VERSION` (2.9.7) instead of a compiled artifact: 1.9 MB against 84 MB
  on the same machine. The launcher refuses any other Deno BY NAME, and the build refuses to run on one.
  The compiled door stays the default and is untouched; macOS bundles are attached here, and CI now
  builds one per target so the next release carries all four.

- **Bold next to CJK punctuation works.** `这是**"下一次发版"**的坑` arrived with the asterisks literal:
  CommonMark needs whitespace or punctuation OUTSIDE a delimiter run whose inside is punctuation, and an
  ideograph is a letter, so Chinese prose - which writes no spaces - could never open or close there.
  GitHub own renderer renders it literal too (measured), so this is a deliberate divergence, written down
  where `emFlank` lives, with both halves pinned by tests: the Chinese cases that now work and the
  English ones that must not move.

- **A session window that follows the model it was handed.** The status row draws
  `ctx <used>/<Session.contextLimit>`, and a session kept the window it was OPENED with even after
  `setModel` handed every worker the new one - two windows in one session, and no renderer said so.
  `Session.adoptContextLimit` is called by the same code that hands the number down.

- **`release:r2` retries an upload, and prefers the wrangler that is installed.** Publishing v0.2.2
  failed three times on the large artifacts with the wrangler that `npx` resolves, while the installed
  one uploaded the same bytes (sometimes on the third try for the 109 MB file). Ten files in the bucket
  and one missing reads as a published release.

## 0.2.2 — 2026-10-15

- **A compaction now takes the notices of the turns it summarized away with it.** The page opened on the
  compaction banner and then every provider error of the week above it: a notice older than the whole
  remaining transcript is drawn FIRST, which is right while the turns it describes are still on screen and
  wrong after a compaction, where they are inside the summary. Same argument as a cleared conversation,
  which already takes its notices with it. The compaction message carries its own `at` from here on — the
  stamp its sibling `quarantine` message always had — and an undated compaction deliberately takes nothing
  away, because the only dates near it belong to messages after it and hiding the provider error raised
  between them is the one case the notices file exists for.

- **A credential and a lease PER STACK, and `ACCOUNT_ORIGIN` decides which one.** A dev sign-in used to
  overwrite the prod credential (one slot, `~/.loom/account.json`) and a dev renewal overwrote the prod
  lease. Both live per origin now (`~/.loom/accounts/<scheme>-<host>[-<port>].json` and `.lease.json`, 0600),
  each checked against the origin it names on every read, and the active stack is read from the environment
  — once per server, default `https://loombot.ai` — rather than inferred from a file. The `--origin` flag
  is gone from `loombot/account.ts`; the CLI reads the same value. Legacy slots are read-only and adopted
  only for the origin they name.

## 0.2.0 — 2026-10-11

- **The transcript's dimmed lines dim with a colour now, so the top row covers them again.** Scroll the
  transcript under loombot's top row and a result's meta line used to float ACROSS it while ordinary text was
  covered — heard most on a phone. The row is `position:fixed` and FIRST in the body, and the page declares
  no z-index anywhere (a test pins that zero), so it covers normal flow by document order alone; an `opacity`
  below 1 is a STACKING CONTEXT and paints over it instead. The three rules that can sit inside the log — a
  result's meta line, a notice's age, a queued item's line — now dim with `color-mix` against the page's own
  background, which is the same pixels over an opaque background (`loombot/web_shell_css.ts`), and a regression
  test refuses `opacity` in the transcript from here on.

- **The tab wears the mark, and the menu button does too.** loombot's pages had no icon at all: a browser drew
  its blank-document glyph and a phone's home screen had nothing to add. The icon is an inline `data:` URI
  built from one constant (`loombot/brand_icon.ts`) and spliced into all four page heads, so there is no PNG
  pipeline to keep in step; `apple-touch-icon` points at `https://loombot.ai/apple-touch-icon.png`, and the
  ☰ in the menu button became the same mark, whose 16px ceiling is measured (at 18px the badge bites the
  caret). The two status-row sentences that meant the same thing — the first connect and a dropped socket
  coming back — are one sentence now, `connecting…`: the row called a socket "reconnecting" that had never
  been open, which is what a phone saw the most.

- **The relay's shell acts on a failed script, not on silence — a page that asks for nothing is not a dead
  page.** An unpaired loombot page left open drifted into a false "the page is gone" notice after eight quiet
  beats and was reloaded, because the shell read silence as evidence; a page waiting to be paired sends
  nothing, by design. `Tunnel.lostScript` now records a script frame that could not be forwarded, and the
  notice and the reload need BOTH that and the silence, so a page sitting quietly stays as it is. The shell is
  served by the relay worker, so this took effect without restarting loombot.

- **`install.sh` installs the release the bucket points at, and publishing proves the bytes arrived.** The
  installer's version was a hard-coded default, so a release that forgot to edit it would hand every new
  Linux user the OLD one, silently — the same shape as a `wrangler r2 object put` that writes to a local
  bucket and still prints "Upload complete". The bucket root now carries a version-independent pointer,
  `current`, which the installer reads and falls back from (to its built-in default) rather than failing when
  it cannot be read. `deno task release:r2` is the publishing step: every artifact, then `SHA256SUMS`, then
  the pointer LAST — and then every object is re-fetched from the public host and compared by sha256, which is
  how the published 0.1.0 set turned out to be a DIFFERENT build from its GitHub release.

- **An app page redials its own channel instead of asking to be reloaded.** Every app page said "the channel
  closed. Reload when loom is back." on the first dropped socket — heard most on a phone, where iOS silently
  kills a backgrounded page's socket, and gone again after "switch to another app and back", which reloads
  the frame and dials once. The PAGE half of the channel had no retry of its own (the process half has had
  one all along, \`channel.ts\`); it has one now, written into the one line loombot splices into every app page
  it serves (\`loombot/routes.ts\`, \`appPageSnippet\` job 3), so every app gets it at once and no app's
  \`app.js\` changed for it: a bounded ladder of six dials over about a minute, no dialling at all while the
  tab is hidden, a dial at once when the person comes back or the network returns, and — only once the whole
  ladder has failed — the app's own close handler runs, which is where that sentence belongs. What an app
  sees changed with it: \`open\` fires on EVERY dial that succeeds, and \`close\` means the host has stopped
  trying (\`loom/library/building-a-loom-app/channel.ts\`, \`SKILL.md\`). A loombot that was REPLACED is not this
  case and no retry can be: a registration and both of its credentials live in that process's memory and its
  shutdown tears every agent's servers down, so there is nothing left to dial at — the agent is told
  (\`app/closed\`) and mounts the app again, which is a new registration and a fresh page.

- **The rename dialog can be left only with Save or Cancel.** A press on the scrim and a press of Escape no
  longer close it, and neither one drops what is typed: this dialog holds an edit that is stored nowhere, and
  the phone argument that first put the scrim on the list runs the other way — a thumb lands outside a dialog
  constantly, so a scrim press is the most likely ACCIDENTAL dismiss rather than the safety net it was read as.
  Save and Cancel behave exactly as before (`loombot/web_panel_js.ts`), and a press on the scrim still cannot
  move the caret out of the field. This is that one dialog: the panel's own pointer-down dismiss, and the
  chrome's Escape for the drawer, are untouched.

- **The doctor is a flag of the CLI again: `loom --doctor`.** `loom-doctor` was a binary of its own from
  2026-09-23; it is one flag now, and it only REPORTS — `--kill`, the pid list and everything that acted on a
  finding are gone, so no run of it can be the thing that ended somebody's session. Five rows are the whole
  report: RUNTIME (one real repl exec in the directory it was run in), ORPHANED, PARKED, UNKNOWN, LIVE. The
  exit code is the RUNTIME row's alone — nonzero when a repl cannot run here, 0 for the leaks it merely
  reports, so a leftover process on a build machine cannot fail a release. Its evidence goes to
  `<workdir>/.loom/doctor/repl-ran.txt` and the machine-readable form of the report to
  `<workdir>/.loom/doctor/report.json`, on every run, which is why it takes no other flag; `--check-runtime`
  is an unknown option now, and a release carries two artifacts instead of three.
- **`loombot --help` is a page you can read**: 114 lines of argument became 19 — a synopsis, one line per flag
  with no reasoning in it, and one pointer at `docs/runner.md` and `docs/remote-access.md`, where the why
  lives (a flag's own refusal still says where the thing it named went).

- **loom is Apache-2.0** (`LICENSE`), and the hosted product is not part of this repository: the harness may be
  used, forked and sold, the `loombot` name is reserved, and the licence now travels with every artifact as
  well as with the repository.

What a release CARRIES changed, and so did the way prod mode is set.

- **`--prod` is gone; prod mode is the ENVIRONMENT.** `LOOM_PROD=1` turns it on, anything else turns it
  off, and with the variable ABSENT a compiled artifact is ON while a checkout is off — the release still
  defaults to prod, which was the flag's whole purpose. A host that passed the flag exports the variable;
  `LOOM_PROD=0` in front of the command is how to see loom's own design on a host that ships it.
  (**That last clause is history as of 2026-10-29**: the "do not disclose how you are built" section the
  variable turned on was deleted, so `LOOM_PROD` now decides only the page half and `/apis/close` --
  what the agent is told is the same in a checkout and in a bundle.)
- **The six design READMEs under `loom/` no longer travel with a release** — `loom/README.md`, `cli/`,
  `providers/`, `worker/`, `repl/` and `worker/compactor.md`: 109,903 bytes of prose no code path reads.
  They stay in the repository, which is where they are read.
- **The repl child ships stripped.** Comments and type annotations are removed from every `.ts` the child
  runs, EXCEPT under `loom/library/**`, where a script's JSDoc IS its tool spec (`deno doc --json`). The
  `.ts` extension is kept, so every relative specifier still resolves. What is NOT hidden, and this is the
  point of saying it: the prompt, the tool descriptions and the library all remain — the design is
  readable by whoever looks.
- **`/prompt` and `/jobs` stay in a release.** Whoever wants to see what the agent is told will; the
  operator seeing it is the same stance as not minifying.

The artifacts are about 2 MB smaller for it (loom 132,552,144 → 130,391,792 bytes), because the tree the
release compiles from is both stripped and pruned of the build-only dependency.

## 0.1.0 — 2026-09-30

The first release. Nothing before this was published, so this is also the description of what loom is.

**Loom is a code-mode agent harness.** The agent does not call tools one at a time — it writes JavaScript into a
persistent repl, and that is where it reads, searches, edits, runs commands and delegates. What it learns is kept
in a library of skills and memories that ships with it and grows as it works. `loombot` is the browser UI; `loom
doctor` finds processes and temp dirs that outlived their run.

What is in this release:

- **The repl**, with per-exec grants scoped to your workdir, and a library that holds what earlier runs learned.
- **Sub-agents and workers** — long or parallel work in its own process, reporting back on its own.
- **loombot**, the web UI: sessions, files, an agent card, a workspace drawer, apps. It fits a phone, and the file
  viewer reconnects rather than sitting grey.
- **The doctor**, which reclaims what a killed run could not: a spawned process is recorded, so a later start can
  prove it is ours and sweep it.
- **Packaging**: `deno task package` compiles one artifact per platform and RUNS every host artifact before it
  exits 0.

How to install:

- **From a checkout**: `deno task install` writes three launchers into `~/.deno/bin`. This path needs the Deno
  runtime and the checkout.
- **From this release**: download the artifact for your platform, verify it, make it executable and run it.

  ```sh
  gh release download v0.1.0 -R xiao-hu/loom -p 'loom-0.1.0-x86_64-apple-darwin' -p SHA256SUMS
  grep x86_64-apple-darwin SHA256SUMS | shasum -a 256 -c --ignore-missing -   # OK
  chmod +x loom-0.1.0-x86_64-apple-darwin      # AN ASSET DOWNLOADS WITHOUT THE EXECUTABLE BIT: without this,
                                               # running it is `Permission denied` and exit 126
  xattr -d com.apple.quarantine loom-0.1.0-x86_64-apple-darwin   # macOS; unsigned and unnotarized
  ./loom-0.1.0-x86_64-apple-darwin --version   # 0.1.0
  ```

  The binary needs no checkout. Two things about it are worth knowing before you rely on it: a macOS download is
  quarantined until you clear it, and the repl needs the Deno CLI on PATH (see the limitations below).

Known limitations, stated rather than discovered later:

- **The agent CLI needs the Deno CLI on PATH**, because every repl is a child process holding its own grants, and
  a compiled binary cannot host one itself. It says so plainly and exits nonzero when Deno is missing;
  `--version`, `loom-doctor` and loombot's own boot work without it. (2026-10-05: the doctor is `loom --doctor`,
  so a download carries two binaries — see Unreleased. `loom --doctor` DOES need Deno: it answers the
  question by running a repl.)
- **Each artifact is about 132 MB** — the V8 runtime plus the embedded library. There is no Windows artifact until
  somebody runs loom on Windows.
- **A first repl on a machine with a cold `DENO_DIR` needs the network**, because the child resolves its own
  dependencies.
