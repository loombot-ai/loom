# Review: the loom app machinery, for what could be deleted

Card `t20261020-162344-d786`, branch `app-review`, worktree `/Users/xxie/Workspace/loom-wt-appreview`,
base `a88d9ca`. Xiaohu: "再看一个agent去review一下loom app有没有可以简化的地方，像我们之前讨论的哪些".

It is a review for DELETION, not for quality. Each proposal below names one of the eight shapes the
card lists, says what is LOST and MEASURES it, and says what STAYS. Nothing was changed: no proposal
here was a one-line deletion with a test that goes red without it (the two that came closest are noted
at the end), so the tree is as it was found and this file is the whole of the work.

**ALL NINE ARE SETTLED, 2026-10-20.** Rows 2, 3, 5, 6 and 8 landed on branch `app-rows` (none of them
touches `client/`), row 1 was taken by the lead (`1d71f18`), and rows 4, 7 and 9 landed on branch
`rows-47` - the two the first pass left for being real care, plus `--no-reveal`, which Xiaohu decided
while they were being worked (whether to reveal is loomd's business, not the app's: DELETED, not LEFT).
Each row below says TAKEN and what went with the words. The three functions the scan called dead are
REFUTED - see "The three dead functions the card named" below.

## The file list

**Read in full or in the cited regions** (34 files):

    loomd/app_channel.ts                       loomd/apps.ts
    loomd/routes.ts           (lines 830-1200, 1380-1520, 1860-2100, 2430-2475 and the app route matches)
    loomd/registered.ts       (lines 90-130, 260-430, 490-540)
    loomd/admissions.ts                        loomd/serve.ts (searched, nothing app-facing)
    client/conversation.js    (1-700, 820-860, 1120-1200)
    client/panel.js           (searched for app code; read 1310-1420, 3290-3330, 3610-3620)
    shared/web_page_html.ts   (128-245)        shared/web_shell_css.ts (the tab/dot/app rules)
    loom/library/building-a-loom-app/app_mcp.ts (1-130, 216-380, 436-700, 926-1010, 1060-1156)
    loom/library/building-a-loom-app/channel.ts (1-430, 560-700)
    loom/library/building-a-loom-app/SKILL.md  (the flag list, the refine loop, the page contract)
    loom/library/building-a-loom-app/example/* and example-ttt/* (the app.js handlers)
    loom/library/file-viewer/viewer_mcp.ts     (1-180, 340-360, 470-560, 995-1060)
    loom/library/file-viewer/SKILL.md          (315-380)
    loom/library/file-viewer/files.ts          (the caps and the image budget)
    loom/library/file-viewer/page/app.js, index.html
    loom/library/task-board/board_mcp.ts, rules.ts, page/app.js
    loom/library/task-board/SKILL.md, mode-in-loom/MEMORY.md, simplification-opportunities/MEMORY.md
    tests/app_mcp_test.ts, app_mcp_build_test.ts, app_route_test.ts, app_e2e_test.ts, app_register_test.ts,
    app_viewer_test.ts, app_viewer_edit_test.ts, channel_test.ts, web_app_test.ts    (read for what is pinned)

**Grepped only, never read as a whole**: `tests/web_conversation_test.ts`, `tests/loomd_panel_test.ts`,
`tests/fixtures/loomd_page.ts`, `tools/*`, `loom_harbor/*`, `loom/worker/*` (except `types.ts`), the
rest of `client/panel.js`, `shared/web_page_template.ts`, `docs/*`, and the whole of `loom/` outside
the app machinery.

**Two scans, run over the stripped corpus** (comments removed; 558 files, 10.5 MiB):

- every `function`/`const` the app machinery declares, with its references counted repo-wide: **zero
  dead functions and zero dead consts in `loomd/`, `client/`, `loom/library/`, `shared/`**. (Repo-wide
  the scan found three: `subscribe` in `loom/cli/store.ts`, `lastRootCompactionRun` and `processStarts`
  in `loom/prune_runs.ts` - all outside the app machinery.)

  **THE THIRD OF THOSE IS WRONG (measured 2026-10-20, branch `app-rows`): every one of the three has
  references in this tree, at `a88d9ca` as well as now. See "The three dead functions the card named"
  below for the sites.**
- every import in the app machinery, with its uses counted in its own file: **zero unused imports**.

So there is no dead code to delete here. Everything below is a _shape_: a word, a distinction, a field,
a hook, or a fact written in more than one place.

## What could go, ranked

Ranked by lines deleted per unit of risk (0 = nothing can change, 1 = a pure refactor or test-only,
2 = something a person or an agent sees, 3 = lifecycle/ordering).

### 1. A cap the viewer does not enforce, printed as if it were loomd's

**WHERE** `loom/library/file-viewer/viewer_mcp.ts:352` (the refusal a person sees) and `:1042` (the
refusal the mount dies on). Smallest version: delete the clause

    "memory and caps it at " + MAX_APP_BYTES + " bytes (16 MiB), of which the page itself is " + LITE_BYTES

and, in the same act, stop calling this app's own budget `MAX_APP_BYTES` (`:121`), a name that in
`loomd/registered.ts:78` means 16 MiB.

**WHY IT IS WRONG, MEASURED** `MAX_APP_BYTES` is `2 * 1024 * 1024` here and `16 * 1024 * 1024` in
loomd. So the sentence the human reads when a PDF is too big is

    ... and this app can carry at most 3318792 bytes (3.17 MiB) of file — loomd holds an app's whole
    registration in memory and caps it at 2097152 bytes (16 MiB), of which the page itself is 3318792.

- two caps in one sentence: `2097152 bytes` and `(16 MiB)`;
- and both numbers are this app's, attributed to loomd. `grep -n MAX_APP_BYTES` over the tree: 2
  constants, one per repo layer, same name, different value. The comment above it (`:116-120`) even
  says the value is "Duplicated from `loomd/registered.ts` on purpose" - and it is not that value.
- the startup path prints the same wrong attribution: "the page is N bytes, over loomd's
  2097152-byte cap" (`:1042`), while the REAL ceiling that bites long before loomd's is
  `PAGE_BYTES > MAX_APP_BYTES - RESERVE` (`:1040`).
- a test already proves the gap: `tests/app_viewer_edit_test.ts:287` asserts the page "fits
  MAX_APP_BYTES with half to spare" against **loomd's** 16 MiB (`total < MAX_APP_BYTES / 2`, `:297`),
  which a page the viewer would refuse to boot on (over 2 MiB - 4 KiB) passes.

**WHICH SHAPE** 7 - one fact written in several places, the code contradicting three of them.

**WHAT IS LOST** nothing but a sentence that names two numbers. **WHAT STAYS** the app's own limit,
already stated in the first half of the same sentence (`"... can carry at most BUDGET bytes ..."`), and
the file's size. Loomd's real 16 MiB cap belongs to loomd, which enforces it and names it in its own
refusal (`registered.ts:338-345`).

**PRICE OF THE FIX** ~3 lines. The empty `deno task check` cost is one test change if the assertion is
added: `tests/app_viewer_test.ts:828` already asserts the surviving half of the sentence, and nothing
anywhere asserts the clause above.

### 2. A skill paragraph about a hook that was deleted the same day

**TAKEN 2026-10-20** (`app-rows`). The 8-line paragraph is deleted and nothing replaced it: the two
facts an agent needs are the page's own already (`show`'s last sentence, and
`notifications/app/closed`). Nothing tests SKILL prose, so nothing went red - which is the point.

**WHERE** `loom/library/file-viewer/SKILL.md:340-347`. Smallest version: delete the paragraph.

**WHAT IT SAYS, AND WHY IT IS NOT TRUE** "`channel.ts` CALLS the function this server passes as
`notifyWhenIdle` when loomd closes the player socket cleanly ... the viewer drops its per-page 'this
page is dirty' memory there ... **THE NAME AND THE FUNCTION ARE DELIBERATELY UNCHANGED** while the
refusal that this backstops is redesigned - the card that redesigns it deletes the call".

Every clause is false in this tree: `channel.ts:164-169` says the parameter, the call, its `ChannelInit`
entry and `idleHint` all went; `ChannelInit` (`channel.ts:316-331`) now documents the absence ("a
caller that passes nothing is now the ONLY caller"); `viewer_mcp.ts:487-492` says "NO `notifyWhenIdle`
AND NO `idleHint` HERE (2026-10-20)"; and the refusal it backed up was deleted by rule 6 of the page
contract, which the SAME file states 20 lines earlier (`SKILL.md:315-337`, "the notice is deleted").
The paragraph even promises the deletion in the future tense - the card it names has landed
(`9448192`, `13b18e8`).

**WHICH SHAPE** 8 - a hook kept for a reason that no longer existed (here: the _story_ of the hook,
kept where an agent reads it).

**WHAT IS LOST** nothing. **WHAT STAYS** the two facts an agent needs, and they are in the same page:
`show`'s last sentence carries `channel.watching()`'s three states (`SKILL.md:349-355`), and
`notifications/app/closed` is still the one notice (`:357-359`).

**PRICE** 8 lines of prose, zero risk. Nothing tests SKILL prose, so no test can go red either way.

### 3. Two comments in `app_mcp.ts` describing the parameter deleted beside them

**TAKEN 2026-10-20** (`app-rows`). Both comments rewritten. `:589-592` now says THE TWO THINGS and names
them: WHAT a frame from a browser MEANS (handed to the app's `rules.ts` as `onFrame`) and WHAT the bytes
are. The clause "WHAT that notice says" went with the wake-up one rather than being re-pointed: its
antecedent, the idle notice, is the same deletion, and this file decides no notice's words (it passes no
`closedText` and adds no text to `ch.close`). `:602-605` no longer says the file viewer sets a hook - it
says the true thing, that nothing is passed for that moment by either app.

**WHERE** `loom/library/building-a-loom-app/app_mcp.ts:588-593` and `:602-605`.

- `:589-592` - "THE THREE THINGS THIS FILE STILL DECIDES ... WHETHER the owner is woken when the last
  browser leaves (the app's `rules.ts` says, and the default is no)". There is no such decision:
  `notifyWhenIdle` is gone (`channel.ts:164-169`) and `app_mcp` hands the channel five fields, none of
  them a wake-up (`:594-606`). It is now two things, not three.
- `:602-605` - "NOTHING IS HANDED OVER FOR THE LAST PAGE LEAVING ... (The file viewer sets it, because
  it does have per-page memory; nothing reads its answer any more, and `ChannelInit` says why.)" The
  file viewer does NOT set it (`viewer_mcp.ts:487-492`, quoted above), and `ChannelInit` says the
  opposite of what this parenthesis claims.

**WHICH SHAPE** 8 (left behind by the deletion) with a dash of 7 (the same fact told two ways in two
files).

**WHAT IS LOST** nothing. **WHAT STAYS** the real fact both passages are trying to state, already said
correctly at `channel.ts:316-331` and `:602-609` (the departure is one log line, and the channel
redials unconditionally).

**PRICE** ~6 lines of prose, risk 0.

### 4. The client is called "the poll" on 47 lines and there is no poll

**TAKEN 2026-10-20** (branch `rows-47`). THE WRONG CLOCK NAME WENT AND EVERY GUARD KEPT ITS REASON. The
review's own price was "delete the word, not the guards", and that is what this is: not one line of code
in `client/` changed meaning, so nothing on screen moved.

THE ONE THAT MATTERED, `client/conversation.js:46-51`, did not merely misname the mechanism - it ARGUED
FOR POLLING AGAINST THE PUSH THAT SHIPS ("Polled rather than pushed, and deliberately ... a push wired
through the wrong socket shows nothing and says nothing"), which is the failure the strip exists to
prevent. It now says what is true - the strip is redrawn by `refreshTabs` when loomd sends
`{"event":"apps"}` on the socket the page already holds - and points at the long note further down for
the cost of the clock and for the three guards the redraw still sits behind.

*** THE CENSUS IN THIS ROW WAS RIGHT ABOUT ITS THREE FILES AND WRONG AS A TOTAL. *** 47 lines is what
`grep -rni poll` finds in the three files it names (`conversation.js` 18, `panel.js` 27, `home.js` 2) and
the same clock is named in NINE more files - and the count in the row-4 commit message, 96, was an
estimate whose parts do not sum to it. COUNTED, before and after this pass, per file, with
`git show 3010382:<file> | grep -ic poll` and `grep -ic poll <file>`:

    client/conversation.js     18 ->  6      loomd/routes.ts             16 -> 10
    client/panel.js            27 ->  3      loomd/AGENT.md               5 ->  3
    client/pages/home.js        2 ->  1      loomd/page_boot.ts           3 ->  0
    client/AGENT.md             2 ->  0      loomd/home_page.ts           1 ->  0   (both deleted 2026-10-22)
    client/README.md            1 ->  0      loomd/settings_page.ts       2 ->  0
    client/boot.js              1 ->  0      loomd/registry.ts            3 ->  0
    client/device.js            3 ->  0      loomd/registered.ts          2 ->  0
    client/platform.js          1 ->  0      loomd/auth.ts                2 ->  0
    client/platform.relay.js    1 ->  0      loomd/app_channel.ts         1 ->  0
    loom/library/file-viewer/SKILL.md  1 ->  0
    tests/loomd_panel_test.ts        36 ->  3

**WHAT IS LEFT, LINE BY LINE, IS THE HISTORY OR A DIFFERENT MECHANISM.** `client/`: the two long notes
("THE 3-SECOND POLL IS GONE FROM THIS PAGE" and the picker's twin it used to share with the deleted
`client/pages/home.js`) with the cost measurements they carry - which is the whole point of this row, the notes stay - plus `panel.js`'s setter doc saying that no
page here starts a timer any more, and the 2026-10-06 note that says WHEN the poll was what met the 401.
`loomd/`: `routes.ts` and `AGENT.md` still name the 250 ms push-loop timer and loomd's own log line about
the polling secret, `routes.ts:890` and `:930` say what the apps nudge replaced, and the device-token flow
(`loomd/account.ts`, 9 lines, never touched) is a poll that is still alive and meant to be.
`tests/loomd_panel_test.ts`: three lines whose whole job is that the poll is deleted and that re-adding it
reds a test. `client/pages/settings.js` (4 lines) is the page whose poll was DELETED rather than converted
on 2026-10-20, left as the record of that. `loomd/app_channel.ts:84` named a defect and the name moved one
word with it.
**WHAT IS LOST** nothing on screen and nothing anywhere else: what went is a name for a mechanism that
does not exist. **WHAT STAYS, IN THE GUARDS' OWN WORDS**: the reveal high-water reset (`:170`) and the
phone fold (`:303`) are still about "a redraw that says an app has gone" - they lost the clock's name and
kept their reason, including the 2026-10-09 bug report beside the fold. The long note at `:607-635` is
untouched and is now the only account of the removal anywhere.

**NOT TOUCHED, MEASURED, AND LEFT WITH A REASON**: `setPanelTimer`'s only caller passes `null`
(`client/conversation.js:635`), so `panelTimer` is never a handle and `leaveForDoor`'s `clearInterval`
never fires. That is a MECHANISM rather than a name: deleting it means editing `leaveForDoor` and the fake
rig that reaches the handle by hand (`tests/loomd_panel_test.ts`), and the page's own comment says why the
call was kept. A later pass can take it; this row's job was the word. Its doc comment now tells the truth
about not being started by any page in this tree.

**NO TEST GOES RED WITHOUT THIS CHANGE, AND THAT WAS CHECKED RATHER THAN INVENTED.** Prose is not
observable: the served script is MINIFIED, so no comment reaches the bytes a test reads, and the claim
that matters is already pinned by `tests/web_conversation_test.ts:814` ("the conversation page has no poll
clock, and the nudges are what redraw it", asserting `page.clock() === null`). What this pass ran itself is the
other half: `tests/web_conversation_test.ts` (18 passed), `tests/loomd_panel_test.ts` (30 passed),
`tests/app_route_test.ts` (23), `tests/app_e2e_test.ts` (5), `tests/channel_test.ts` (8) and
`tests/app_mcp_test.ts` (19) - all green, and the three gate runs above cover the rest, including
`tests/loomd_routes_test.ts`. That is what "nothing on screen moved" means.

**PRICE** 0 lines of code. 136 insertions and 124 deletions across 20 files (`git show --numstat 8f32ab1`, this document excluded), every one of them a word or a clause, risk 0.

### 5. `ChannelInit.title`: a field no caller passes

**TAKEN 2026-10-20** (`app-rows`). The field and the `?? ""` are gone, and `app`'s own doc line no
longer says the tab shows the name "unless `title` is set" - a REGISTRATION is the only thing that
relabels a tab (`RegisterOptions.title`), which is what both real apps do. LIBRARY API, same caveat as
row 6: three `channel()` call sites in this tree (`app_mcp.ts:594`, `viewer_mcp.ts:486`,
`tests/channel_test.ts:185`) and none passed it.

**WHERE** `loom/library/building-a-loom-app/channel.ts:301-305` (the field) and `:443`
(`let title = init.title ?? ""`). Smallest version: delete the field and the `?? ""`.

**MEASURED** `channel()` has three call sites - `app_mcp.ts:594`, `viewer_mcp.ts:478`,
`tests/channel_test.ts:185` - and `grep -n 'title'` over all three: **zero pass a title in the init**.
Both real apps set the label the way the contract documents, per registration
(`RegisterOptions.title`: `app_mcp` on `publish`, the viewer on every `show`), and
`tests/channel_test.ts:496` pins that path. `init.title` is read once, by the channel, and set nowhere.

**WHICH SHAPE** 3 - an opt-in nobody turns on (the smallest one in this review).

**WHAT IS LOST** a way to say the first registration's title at construction time - which every caller
can already say at registration time. **WHAT STAYS** the title itself: the sticky-per-registration
behaviour, its rename semantics in loomd (`registered.ts:380-385`) and the test that pins it.

**PRICE** ~6 lines, risk 1 (the type is public; a caller outside this repo would stop compiling).

### 6. `CloseOptions.notify`: an opt-out no caller takes

**TAKEN 2026-10-20** (`app-rows`). The field, its doc line, the `(opts.notify: false skips it)` half of
`close()`'s order list and the `if (opts.notify !== false)` guard are gone: the notice is unconditional.
THIS IS A LIBRARY API (`channel.ts` is called by apps outside this repo): in THIS tree the guard's only
`notify: false` was its own doc line, neither `ch.close` call site passed it (`app_mcp.ts:1090`
`{by, flush}`, `viewer_mcp.ts:1007` `{data, text}`) and no test did; an app outside the tree could not be
grepped for, and would now stop compiling rather than exit silently.

**WHERE** `loom/library/building-a-loom-app/channel.ts:212-213` and the branch that reads it, `:673`.
Smallest version: delete the field, its doc line and the `if (opts.notify !== false)` guard.

**MEASURED** `grep -rn 'notify: *false'` over the tree: **one hit, and it is the doc line itself**
(`channel.ts:407`). `ch.close(...)` has two call sites - `app_mcp.ts:1090`
(`{by, flush}`) and `viewer_mcp.ts:1007` (`{data, text}`) - and neither passes it. No test passes it.
The doc's own excuse for it is "For an app whose close is not news (say so in its SKILL)", and both
shipped SKILLs say the notice is the point, not something to skip (`building-a-loom-app/SKILL.md`,
`file-viewer/SKILL.md:357-359`).

**WHICH SHAPE** 3.

**WHAT IS LOST** an app's ability to exit silently. **WHAT STAYS** `by` ("channel"/"user"/"agent"), the
one notice, and `text`, which the viewer really does use to name the file and the unsaved edit.

**PRICE** ~4 lines, risk 1.

### 7. The departure note's code table, for exactly one cause, read only by a log line

**TAKEN 2026-10-20** (branch `rows-47`), THE REVIEW'S SMALLEST VERSION, and nothing beyond it. What went:
`LEAVING_WHY` (the table, 11 lines with its doc), the unknown-code 400 that named what was accepted (12
lines of the route), the `why` field on the wire (`sayLeaving(id, why)` -> `sayLeaving(id)`, and the one
word `"switched"` at its call site), and `REVEAL_AT_START`'s sibling in the route's doc. `appLeaving` went
from `Map<string, {reason, at}>` to `Map<string, number>` - the TIME is all that is left to carry, because
the sentence is now one constant (`PANEL_LEFT`) in `app_channel.ts`.

**WHY THE SMALLEST VERSION AND NOT THE WHOLE CHAIN.** The chain's own justification is stale in one place -
`app_channel.ts` said the sentence "ends up in a notification a model reads", and that notice was deleted
on 2026-10-20, so its only reader is the one log line at `channel.ts:607` - but what STAYS is exactly what
the review called the part that matters: the AWAITED POST before the frame is torn down (a beacon races the
browser), the freshness window, the fallback sentence, and that log line. Deleting the table is a deletion
with no loss of what anybody reads; deleting the POST would trade the diagnosis away, and the review's own
note says the diagnosis is most of this row's price.

**WHAT IS LOST, SAID OUT LOUD** (1) the extension point: adding a second cause used to be one entry in a
table, and it is now a line of code in `app_channel.ts` beside the window that bounds it - which is where
the doc comment now sends the next reader. (2) the wire's vocabulary and the refusal that enforced it: an
unknown code was a 400 naming what IS accepted, and there is nothing to refuse now because nothing a page
sends is read at all. (3) `LEAVING_WHY` as a NAME - it is exported and gone, so anything outside this
repo importing it stops compiling rather than silently losing a cause.

**WHAT IS NOT LOST** - and this corrects the review's own WHAT IS LOST line: the distinction between "the
panel switched" and "the socket just went" SURVIVES the smallest version. `appLeaving` still exists, the
window still bounds it, and `PANEL_LEFT` is still the sentence that reaches the close reason and the log.
What is gone is the indirection, not the diagnosis.

**THE WITNESS: A TEST THAT REDS WITHOUT THE CHANGE.** `tests/app_route_test.ts` - the 400 test FLIPS rather
than dying: it used to send an injection as `why` and assert a 400 that named `switched`; it now sends the
same injection and asserts (a) 204, because a body is not read, and (b) the close reason is `the panel
switched to another app` and the injection is nowhere in it. Put the table back and that POST is a 400, the
note is never filed, the reason falls back to `no viewers left` and the test is RED. The first test in the
file was changed the same way (no body at all), and it is red for the same reason.

**AND MEASURED, NOT REASONED** (2026-10-20): with the route and the table put back
(`git checkout 3010382 -- loomd/app_channel.ts loomd/routes.ts`, this pass's tests kept),
`tests/app_route_test.ts` is 21 passed / **2 failed** - both leaving tests - and `tests/app_e2e_test.ts` is
3 passed / **2 failed** (both `r.leaving()` callers). Four witnesses, all red, and the tree restored.

**WHERE** `loomd/app_channel.ts` (the header paragraph, `appLeaving`, `PANEL_LEFT`, `leavingReason`),
`loomd/routes.ts` (the route and its import), `loomd/serve.ts` (the map of what lives where),
`client/conversation.js` (`sayLeaving` and its call site), `tests/app_route_test.ts` (two tests),
`tests/app_e2e_test.ts` (the helper's signature and its two calls).

*** THIS ROW DOES MOVE `client/` - `client/conversation.js` is in it, and the brief that asked for it said
the opposite. So it owes the bundle rebuild too; see Gates, below. ***

### 8. The viewer page prints loomd's registration version

**TAKEN 2026-10-20** (`app-rows`). The writer (`el("ver")...`), the `<span id="ver">`, both CSS rules
and `"ver"` in the layout assertion are gone. The CSS: `#ver { white-space: nowrap }` is deleted, rule
and all; and the `#facts, #ver` selector list - which held one colour and no layout - collapsed to
`#facts` and MERGED into the other `#facts` rule, which is now the only one. That merge is not cosmetic:
TWO OTHER SOURCE ASSERTIONS locate `#facts {` in the page by text (`ruleBody("#facts")`,
`tests/app_viewer_edit_test.ts:2015`, and a slice boundary in `tests/app_viewer_test.ts:1539`), and a new
`#facts` rule BEFORE `#meta` left one of them reading the wrong body - it read "" - and the other
finding a rule with no nowrap in it. `index.html` has one `#facts` rule, after `#meta`, holding both
declarations; the slice in `app_viewer_test.ts` now ends at `#meta {`, which is what it always meant.

THE LAYOUT IS STILL PINNED, by the same assertion: it
still asserts `meta` before its spans, the spans in MARKUP ORDER, `actions` last inside `</header>`, and
`#meta > span:empty { display: none }` (untouched) still keeps an empty span off the row - there is
simply one fewer element to place. SAID OUT LOUD: a page opened on its own now gets NO on-screen sign
that the app's bytes were replaced; `app_replaced` still arrives and is deliberately not answered, and
the page's `onMessage` says so in words (the show frame describing the swap follows on the same socket).

**WHERE** `loom/library/file-viewer/page/app.js:232` - `el("ver").textContent = "v" + msg.data.version`,
with the element at `page/index.html:445` and its two CSS rules at `:93` and `:130`.

**MEASURED** the version is loomd's count of registrations for the app (`loomd/registered.ts:393`;
`tests/app_viewer_edit_test.ts:838` says so in words: "The version is loomd's count of registrations").
It is written by that one line and read by nothing: `grep -rn '"ver"'` finds the writer, the markup, the
CSS and one LAYOUT assertion (`tests/app_viewer_edit_test.ts:1991` lists `"ver"` in the header's
element order - presence and order, never the text). On screen it appears only when a replacement
arrives, and the frame that describes the replacement follows on the same socket, so the label is
"a label and nothing more" in the file's own words (`:230-231`).

**WHICH SHAPE** 1 - a word on screen naming internal bookkeeping. The strip's "player gone" / "no
player" / "1 viewer" were deleted on 2026-10-20 (Xiaohu: it means nothing to the person reading it);
this is the same word one layer down, inside the app's own page.

**WHAT IS LOST** for a page opened on its own (`loomd`'s ↗, outside the panel), the only on-screen sign
that the app's bytes were replaced. It reloads nothing today and reads a number, so if that case wants
a signal it wants the page's own words ("this file changed - reload"), not loomd's counter. **WHAT
STAYS** the fact - `app_replaced` still arrives, and the panel still reloads on a version move
(`client/conversation.js:140-153`).

**PRICE** 1 writer + 1 span + 2 CSS rules + 1 test line, risk 1.

### 9. `--no-reveal`: the second spelling of "do not open the panel", used by no shipped app

**TAKEN 2026-10-20** (branch `rows-47`). XIAOHU DECIDED IT, and his rule is what turned the review's last
row into a deletion: whether to reveal is LOOMD's business, not the app's and not the agent's - an agent
just starts an app, loomd manages the display, and opening the panel for a NEW app is the more reasonable
behaviour. THE TREE ALREADY AGREED WITH HIM: `loom/worker/types.ts:112` said `starting an app is asking
to see it` and that the flag is set on the FIRST registration only. THE OPT-OUT WAS THE EXCEPTION TO A
RULE THE PROTOCOL ALREADY STATES, which is the shape that goes.

What went: both usage spellings (the header's list and the usage string), the header's "two ways to change
that" (one is left: `publish({reveal: true})`), the `REVEAL_AT_START` const and its own comment, the
clause in `RegisterOptions.reveal`'s doc, `SKILL.md`'s flag list and its "how a sub-agent keeps an app it
runs for itself out of the way" sentence, and the parenthetical in `loom/worker/types.ts`. `23 lines
deleted, 4 written back` - `publishNow("startup", {reveal: true})` carries the REASON now, because the
call site is where the exception would grow back.

**WHAT IS LOST** the opt-out itself: an agent that starts an app for its own use has no way to keep the
panel from opening. The review's counter-argument is answered by Xiaohu's rule rather than by a
measurement - starting an app IS asking to see it, and the person it appeared to can close it.

**WHAT STAYS** the whole mechanism: `RegisterOptions.reveal` and the per-registration count
(`loomd/registered.ts:397`), the page's high-water mark (`client/conversation.js`), the
first-registration-reveals rule, and `publish({reveal: true})`, which the file viewer relies on for every
`show({path})`.

**THE WITNESS: THE TEST FLIPS RATHER THAN DYING, which is the nicest part of this row.** Its own MUTANT
note said "ignore the flag (REVEAL_AT_START always true) and the 0 is a 1"; THAT MUTANT IS NOW THE
SPECIFICATION. `tests/app_mcp_test.ts` still starts the server with `["--no-reveal"]` on its argv and now
asserts the registration ASKED to be seen (`[1, 1]`), then that `publish({reveal: true})` still asks
(`[2, 2]`). An unknown argv is ignored by `app_mcp.ts`'s `flag()`/`flags()` readers, so that argv is an
inert spelling - and the test reds the moment somebody grows the flag back.

**AND MEASURED**: with `app_mcp.ts` put back (`git checkout 3010382 --
loom/library/building-a-loom-app/app_mcp.ts`) and this pass's test kept, the flipped test is RED -
"Values are not equal: the start asks, flag or no flag" - which is the flag being read again.

**WHERE** `app_mcp.ts:7, 112, 217-220, 1110, 1130`; `channel.ts:227`; `SKILL.md:183, 244`;
`loom/worker/types.ts:112`; `tests/app_mcp_test.ts:866-890`. **PRICE** 27 lines plus a flipped test, risk 2.

## The three dead functions the card named - REFUTED

The card (and the scan near the top of this file) calls these three the cheapest thing on it. All three
have references in THIS tree, and all three had them at this review's own base commit `a88d9ca`:

    subscribe               loom/cli/store.ts:149    imported and used at loom/cli/tui.tsx:53 and :177
                                                     (`useSyncExternalStore(subscribe, snapshot)`)
    lastRootCompactionRun   loom/prune_runs.ts:227   called at loom/prune_runs.ts:424, inside `pruneRuns`
    processStarts           loom/prune_runs.ts:288   called at loom/prune_runs.ts:432, in `pruneRuns`'s
                                                     default `alive` probe

Nothing was deleted, on branch `app-rows` or anywhere else. How the scan came to report zero is not
something I measured; what I measured is that both shapes it would have to miss are here - `subscribe`
is never CALLED as `subscribe(`, it is passed as a value, and the two in `prune_runs.ts` are called only
from the file that declares them, which a scan that skips a file's own body reads as zero. Either way
3 of 3 are REFUTED, and "the cheapest thing on the card" needed three separate call sites to find out.

## The one change the card allows, and why nothing here took it

The card permits one kind of edit: a one-line deletion WITH A TEST THAT GOES RED WITHOUT IT (read here
as: the test fails if the deleted line comes back). Three candidates were close, and each fails on its
own terms:

- **The viewer page's version line** (`page/app.js:232`, finding 8) is a genuine one-line deletion. What
  stops it is everything that goes with it: the span (`index.html:445`), its two CSS rules (`:93`,
  `:130`) and a layout assertion that names `"ver"` in the header's element order
  (`tests/app_viewer_edit_test.ts:1991`). Deleting only the writer leaves a dead span behind, which is
  worse than the word, and a test that "goes red without it" would have to assert an ABSENCE - the test
  would be new and would prove only that I had edited the file.
- **`--no-reveal`** (finding 9) is the shape the card's own example deleted, and the test that pins it
  (`tests/app_mcp_test.ts:866-890`) is part of the removal rather than evidence against it. But it is
  ten sites, not one line, and the capability has no replacement.
- **The cap clause** (finding 1) is the one I would most like to fix. Its removal is a rewrite of a
  string concatenation ("of file - " becomes "of file. ") rather than a deletion, and the test that
  would pin it does not exist yet; `tests/app_viewer_test.ts:826-829` asserts the two halves of the
  sentence it must keep.

So at the end of the FIRST pass the tree was as it was found, and every finding above was a proposal with
a price rather than a diff. THAT IS NO LONGER THE STATE: eight of the nine landed the same day, and the two
rows this section was written about landed as deletions - finding 8 by the lead's pass, finding 9 by
Xiaohu's ruling (see both rows above). The paragraph above stands as the reason the first pass stopped, not
as a claim about the tree.

## What must NOT go, and why

- **`player` and `viewers` in `/apps`, and `appPresence` behind them.** `client/conversation.js:66,73`
  still reads `app.player`: it is what the dot is. `viewers` has no reader in `client/` (grep: two
  comment hits, no code) and that is exactly the case the card warns about - `file-viewer/SKILL.md:335`
  tells an agent to ASK for it ("when you want to know whether anybody is there, ask. `/a/<id>/apps`
  reports `viewers` per app"), and the viewer exposes NO `state()` tool of its own (`viewer_mcp.ts:734`
  is its whole tool surface: `show`), so the field is the only answer that agent move has. Deleting it
  would delete the fact, not a label. (The commit message of `fc407c2` justifies keeping `viewers` by
  "the redial and the departure call read them" - neither does any more, and THAT sentence is what is
  stale; the field is still load-bearing for the reason above.)
- **The `refusals` count in the status frame** (`routes.ts:1017-1021`) with no drawer, and the
  `admissions` ring behind it (`loomd/admissions.ts`). The comment says so ("NOTHING DRAWS IT ... the
  field stays the number for whoever asks this process"), the count is what makes a refusal visible to
  an operator as one log line per refusal, and `tests/app_page_token_test.ts` reads the ring to answer
  a question no client can see. Shape 2 says a distinction nobody acts on may go; this one is acted on
  by a test and a log.
- **`--build` / `--watch` and the whole watch cycle** (`app_mcp.ts:686-930`). No shipped app in this
  repo passes either, which makes it LOOK like shape 3 - and it is not: the driving case is named in
  the test header (`tests/app_mcp_build_test.ts:8-19`: a spelling-bee trainer whose pages are rendered
  by a build) and in `loomd/apps.ts:150-152` ("the spelling-bee port (5 pages, 14 modules, 107 JSON
  files, audio next)"). Five things are pinned there, including "a change DURING a build is exactly one
  more" and "a build into `--dir` does not trigger itself". Keep it.
- **`.tab.gone` beside `.dot.down`** (`client/conversation.js:66,73`;
  `shared/web_shell_css.ts:552,558-559`). One state painted twice - the tab's own border and text, and
  the 7px dot inside it - and that is deliberate: `fc407c2` changed `.tab.gone`'s colour rather than
  deleting it, and the CSS comment at `:543-545` keeps `.tab.here` before it so a warning border
  survives a selected tab. It reads as "this whole tab is broken", which a dot alone does not.
- **`framed` guards in `foldApp` / `markTabs` / `frameIsHome`** (`client/conversation.js:281-382`).
  Every one of them is a measured bug report (2026-09-30, 2026-10-09, 6176) and every one has a
  mutant in `tests/web_app_test.ts`.
- **The app-socket credentials** (`loomd/routes.ts:1406-1500`, `loomd/registered.ts:490-540`). Three
  ways in, one plain 401 out, and the `?cred` half is what makes a published page possible at all.
  Nothing here is duplicated; the two tokens are two audiences.

## Anything wrong in the card

- **"the app routes in `routes.ts` and `serve.ts`"** - `loomd/serve.ts` has no app route at all
  (`grep -n app loomd/serve.ts`: its own header at `:29-31` says `routes.ts` holds "every route, the
  socket push loop, the app relay", and every other hit is prose about something else). The app routes
  are in `serveRegistry` in `loomd/routes.ts`.
- **"`client/` ... `panel.js`"** for the app panel - the app panel's script is
  `client/conversation.js` (openApp, foldApp, the strip, the resize grip). `panel.js` is the workspace
  panel and the chrome every page shares; its only app code is one line that closes the app menu with
  the drawer (`:3320`) and two comments that hand off to PAGE_JS (`:3612-3614`).
- Everything else in the card checked out: the eight shapes are in the tree exactly as described (the
  strip's words, the amber union, `notifyWhenIdle`, the revocation branch, the Connect press, the
  synthetic-row test, the four lease spellings, the refusal-clearing hook), and the four files named
  under `loom/library/` exist as written.

- **"rows 4 and 7 (both touch `client/`, so both owe loom-hq a bundle rebuild)"** - the LEAD'S NOTE ON THE
  CARD IS RIGHT, and the brief that asked for this pass was wrong: it said "THE FILE IS NOT `client/`" for
  row 7, and that only row 4 owes the rebuild. Row 7's chain STARTS in `client/` - `sayLeaving` and its one
  call site are in `client/conversation.js` - and this pass changed them (the `why` argument is gone), so
  BOTH rows move the bundle. Checked by reading the chain, not by assuming it.
- **Finding 4's own census** ("the word appears on 47 lines across three files") is true of those three
- **Finding 4's own census** ("the word appears on 47 lines across three files") is true of those three
  files and false as a total, and the number that replaced it in the first draft of the row - 96 - was an
  estimate whose parts did not sum to it. The entry now carries the per-file counts, before and after,
  with the command that produces them, and `client/AGENT.md` - the entry written FOR agents - was one of
  the files the original grep never looked at. Said in full in finding 4.
- **One heading was written twice** ("The one change the card allows, and why nothing here took it").
  Collapsed to one; nothing else in the document repeated.

## Gates

`deno task check` on this branch, **run 1** (the first attempt; no 139, so nothing was re-run, no
timeout raised and no parallelism lowered):

    pre-commit: ok - deno fmt on 1 and deno lint on 0 staged file(s)
    Checked 567 files                                     (deno fmt --check)
    Checked 468 files                                     (deno lint)
    typecheck: 448 files as entry points, 2 excluded by name (loom/library/browser-for-online-tasks/
               chrome.ts, .../safari.ts), 4 dirs skipped by deno.json's exclude
    ok | 2241 passed (8 steps) | 0 failed | 5 ignored (3m41s)      (deno test -A --parallel)

Load average when the gate started: **3.73 13.94 24.65** (09:43, up 54 days).

No file under `loom/client/` and no `.ts` file anywhere was changed, so loom-hq's
`relay_assets_test.ts` is unaffected by this branch and no bundle rebuild is owed.

## Rows 4, 7 and 9 - branch `rows-47`, 2026-10-20

ONE COMMIT PER ROW: `e2dff75` (row 7), `8d664ab` (row 9), `8f32ab1` (row 4). Each row's section in this
document landed with that row's commit. THREE COMMITS FOLLOW, AND NONE IS A ROW: `c243cf4` is the rebuilt
artifact plus this record, `a602d55` is the census corrected to per-file counts, and the last one carries
run 3 below. All three are prose or a built artifact - none of them changes a test.

`deno task check`, SIX RUNS ON THIS BRANCH - one line each, fmt/lint/typecheck clean in every one:

    12:32  FAILED | 2244 passed | 1 failed | 5 ignored   <- loomd/page_assets.json stale (see below)
    12:37  FAILED | 2242 passed | 1 failed | 7 ignored   <- the same stale artifact
    12:40  ok     | 2245 passed | 0 failed | 5 ignored   <- after `deno run -A tools/page_build.ts`
    12:47  ok     | 2243 passed | 0 failed | 7 ignored
    12:49  ok     | 2243 passed | 0 failed | 7 ignored   <- on `a602d55`, the tree this document describes
    12:52  FAILED | 2244 passed | 1 failed | 5 ignored   <- NOT a file this pass touches (below)

    Checked 568 files                                     (deno fmt --check)
    Checked 469 files                                     (deno lint)
    typecheck: 449 files as entry points, 2 excluded by name, 4 dirs skipped by deno.json's exclude

Load averages at the start of those runs: 2.25, 78.79, 78.79, 11.68, 23.98, 35.18 (up 54 days). **NO 139 IN
ANY RUN** - not one segfault on a tokio-runtime-worker thread - and nothing was re-run, no timeout raised
and no parallelism lowered. The passed/ignored split moves by two between runs (timing-dependent skips),
and that is the whole of the difference.

THE ONE FAILURE THAT IS NOT THE ARTIFACT is in a file this pass never touches: `tests/app_viewer_edit_test.ts`
"unsaved work NEVER refuses the agent's show - the page is told what is waiting" reds at `:755` ("the human's
text was replaced") in ONE loaded run (load 35), and is GREEN IN ISOLATION on the same machine at load 52 -
`deno test -A tests/app_viewer_edit_test.ts` -> 48 passed, 0 failed - and green in every other full run. That
is the shape `tests/AGENT.md` describes: a suite that fails a DIFFERENT test each run under load. One more
of that shape was seen while mutation-checking row 9: `tests/app_mcp_test.ts`'s latency assertion ("worst was
170ms" against a 2026ms floor) red once under load and green in every quiet run of its own file. Both are
reported as measured rather than re-run away.
*** THE ONE FAILURE WAS A BUILD, AND IT WAS THE RIGHT TEST TO FAIL: `tests/loomd_page_assets_test.ts`
("the committed artifact is the bytes the sources make") - `loomd/page_assets.json` had to be rebuilt with
`deno run -A tools/page_build.ts`, which moved 4 lines (the session page's dev and release hash+text). AND
IT WAS OWED BY ROW 7, NOT BY ROW 4: the 73 lines this pass changed under `client/` moved NOTHING in
the artifact - both bundles are minified, so a comment is already gone and the hashes are content hashes -
while `sayLeaving`'s changed body moved the session bundle. Measured by rebuilding and reading the diff. ***

`deno task check`, **run 2**, on the tree with that artifact rebuilt:

    ok | 2245 passed (8 steps) | 0 failed | 5 ignored (4m22s)      (deno test -A --parallel)

`deno task check`, **run 3**, on the settled tree (`a602d55`, clean worktree - the commits after it are
doc-only):

    Checked 568 files                                               (deno fmt --check)
    Checked 469 files                                               (deno lint)
    typecheck: 449 files as entry points, 2 excluded by name, 4 dirs skipped by deno.json's exclude
    ok | 2243 passed (8 steps) | 0 failed | 7 ignored (6m56s)       (deno test -A --parallel)

Load average when it started: **23.98 33.62 32.25** (12:49, up 54 days). NO 139 IN ANY OF THE THREE RUNS,
and nothing was re-run, no timeout raised and no parallelism lowered. (Runs 1 and 2 differ from run 3
only in the artifact and this document: 2242/2245/2243 passed and 7/5/7 ignored are the same suite with
timing-dependent skips moving by two, and run 1's single failure is the stale artifact above. One
OTHER test - a latency assertion in `tests/app_mcp_test.ts` - reds on this machine under load 24-40 and is
green in every gate run and in every quiet run of its own file, said here so nobody chases it.)

*** AND BOTH ROWS OWE loom-hq THE SAME REBUILD. The brief that asked for this pass said only row 4 moves
`client/`, and that the card was wrong to say both do; THE CARD IS RIGHT - row 7's chain starts at
`client/conversation.js` (`sayLeaving` and its one call site) - so `apps/loom-relay/tests/relay_assets_test.ts`
is red until `cd apps/loom-relay && deno task build` is run and committed THERE. That test was NOT RUN here:
`/Users/xxie/Workspace/loom-hq` does not exist on this machine (checked, not assumed), so whether its mapping
hashes sources or output - and so whether row 4's prose ALONE reds it - is unmeasured, and said so. ***
