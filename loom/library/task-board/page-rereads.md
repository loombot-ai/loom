# task-board: the page has no socket — re-reads, and clicks across pages

Part of the `task-board` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

**THE PAGE HAS NO SOCKET, AND BOTH OF THOSE REACH IT AS A RE-READ** (card t20261024-022904-fb60).
The page asks its own app one question at a time — `POST __event` under its own address — and the answer is
the frame it draws. So `select` is not a frame the page receives: the tool folds it into STATE
(`remember` — the same fold a page's own `showing` takes), loombot tells the panel the app said something, the
panel posts one message into the frame, and the page reads again — the same `board` frame, now carrying the
new `showing`. `refresh` is the same shape, and it is why neither of them is a code change. One consequence
to know rather than discover: an id that is NOT on the board is `select`'s ERROR, said to the agent that
made the call and to nobody else — nothing is applied, nothing is pushed, and the card a person was reading
simply stays. The page still says `no task <id> on the board that was last read` for its OWN paths (a link
in a record, a pasted address, a Back): two audiences, two channels.

Every `board` frame carries `showing` beside the ROWS, which is the whole of how a page that connects
LATE, reloads, or is swapped back into the panel opens the same task rather than the list. A selection that
is not on the board is not remembered: the id is checked against `board/` when the app is told, from either
side. `state()` answers the other half of "has anyone been looking" too — `watching` is `true` once a page
has spoken to the app and `null` before that, and there is no `false` (card t20261024-022904-fb60: a page
is a request, loombot counts no pages, and the close that used to say the last one left went with the page's
socket). `live` is the different fact: it is about the socket to loombot, and that stays up while nobody is
watching.

**A CLICK IN ONE PAGE DOES NOT MOVE ANOTHER PAGE**, and that is a decision rather than an omission (card
t20261009-193432-d5f1; the `showing` event above answers with no action for exactly this reason). It is
also not a move a rule HAS: a rule's frames are ANSWERS to the request that produced them — each carries
that request's `reply` id and reaches the page that asked — so the only frame every open page answers is a
PUSH, which is the agent's `select`/`refresh` and never a rule's reply. (The two kinds of frame are stated
once, where `rules.ts` documents its `event()`.) What follows is why it would not be wanted even if a rule
could do it — it would move every page to the task one reader just opened:

- **a second page is not a stale copy of the first.** The panel shows one app at a time, so a second page
  is one somebody opened ON PURPOSE elsewhere — another device — and the two
  are two readers at two places. Moving one of them mid-read is an interruption with no way back (the
  panel keeps no history), and it makes a second tab useless for holding a second card at all;
- **what it costs not to is bounded, and it heals.** `showing` is what the app REMEMBERS — the last place
  a click, an agent `select` or a pasted address pointed — not a census of what each page is drawing, and
  both of its jobs still hold: a page connecting late opens it, and `state()` tells the agent where the
  human was last taken. Any page that reloads, reconnects or hits Refresh syncs to it;
- **the two directions are deliberately different.** The AGENT's `select` reaches every page, because
  pointing the page at a task is the agent's act, not a reader's — the tool folds it and every page
  follows; a `refresh` re-reads the board for all of them for the same reason. A reader's click is the
  reader's;
- **the honest cost**: two pages can show two tasks while the state names one. The FILE VIEWER answers the
  same question the other way, and the difference is what each app IS: there, the file on show is the
  app's identity — the tab is titled after it, so two pages showing two files are two tabs lying about
  what this is — while a card open on one page of a board is a reader's place inside a document.

`src/` holds the hand-written half (`index.html`, `app.js`, `board.css`) and `assets/` is what `deno task build` writes from it — what `board_mcp.ts` registers: grouped by state with open and claimed expanded and the older
states one click away, a search over id, title and body, and a click for the detail — title, why, the
acceptance criteria, links, tags, owner, worktree, where it came from and the two times. The page reads
nothing itself, keeps no index and no cache, and draws the selection from the frame: `board/` is the only
store of the records, and Refresh re-reads it.
