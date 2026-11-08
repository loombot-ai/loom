# App management, measured: five facts, and every hand that writes each

Card `t20261028-031909-bb8a`. Xiaohu, 2026-10-27: _"I worry that over time this part also got bloated,
not just the file viewer app but the overall app management system."_

The viewer's lesson was DUPLICATION, not size: one label with two writers, one dispatch with two keys, one
editor created by the wrong path. So this is not a line count. It is a census of **the facts the app system
keeps**, and of **how many places write each one**. A fact with two writers is a fact with two truths, and
the two will disagree exactly where nobody is looking — which is what the flash tonight was.

**How to read the citations.** Line numbers are those of `fed19b8` (this commit's parent), measured in a
worktree of it. This commit deletes 8 lines at `loombot/routes.ts:254`, so a `routes.ts` citation at or above
262 sits 8 lines higher in this commit's tree. Nothing else moves.

**The tree was LIVE while this was measured.** On 2026-10-27/28 another session had an uncommitted edit to
`client/conversation.js` (`saveOpenApps`/`restoreOpenApps`, "a folded panel restores folded"). That is not a
nuisance to the measurement — it is row B7 of the table, happening in real time.

---

## 0. The count, first

| what                                        | lines  |
| ------------------------------------------- | ------ |
| `loombot/apps.ts` (vocabulary, no state)    | 182    |
| `loombot/registered.ts` (the registrations) | 692    |
| `loombot/app_channel.ts` (the app's socket) | 190    |
| `loombot/routes.ts`, the app routes + reap  | ~300   |
| `client/conversation.js`, frames + menu     | ~450   |
| tests: `app_*`, `web_app_*`                 | ~3,700 |

**Size is not the problem, and saying so is the honest answer to the worry.** 1,364 lines of loombot app code
and ~450 of client is small for what it does (an app registers, is served from memory, is framed, is
reaped). What the tables below show is that **five facts are written by between two and six places each**,
and that is where every bug in this area has come from.

---

## 1. FACT (a) — WHICH BYTES A FRAME DISPLAYS

The good news is here: **exactly one function assigns a frame's `src`** — `pointFrame`
(`client/conversation.js:501`), and its comment already records the measurement that makes it the only one
("every assignment loads, even of the identical string", headless Chrome 2026-10-09). The bad news is that
**six records claim to say which bytes those are**, and four different sites decide "re-point this frame
now".

| #  | record of the byte identity                      | writers (file:line)                                                                                     | readers (file:line)                                            |
| -- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| A1 | `rec.etag` — the pool's record                   | `conversation.js:490` (born from the strip), `:185` (moved by a strip)                                  | `:184` (compares), `:518` (spells a repair address)            |
| A2 | `rec.version`                                    | `conversation.js:490`, `:186`, `:197`                                                                   | `:196` (compares), `:517` (spells a repair address)            |
| A3 | `rec.repaired` — "the address I last tried"      | `conversation.js:520`                                                                                   | `:519`                                                         |
| A4 | the SERVED document's ETag                       | `loombot/routes.ts:2492` (`etagOf` of the page with the contract spliced in)                            | the browser cache; `routes.ts:2498` (if-none-match)            |
| A5 | the MANIFEST's `etag`                            | `loombot/registered.ts:507` (`appEtagOf`, `:127`)                                                       | `routes.ts:906` → the strip → A1                               |
| A6 | `window.loomApp.built` — the tag inside the page | `routes.ts:261` — **DEAD: it sits inside the block comment opened at `:253`**                           | **none** — `frameIsHome`'s comparison was deleted at `fed19b8` |
| —  | the one assigner                                 | `conversation.js:501` `pointFrame` (callers: `:190`, `:198`, `:521` via `:217`/`:1355`, `:710`, `:715`) | —                                                              |

**Writers of the fact: 6. Deciders of "reload this frame": 4** — the strip's etag rule (`:184`), the strip's
version fallback (`:196`), `repairFrame`'s identity memo (`:519`), and `openApp`'s `home` gate (`:679`,
which decides whether a re-show reloads).

**A6 is the flash's corpse, and it is worse than the commit said.** `fed19b8` ("a re-show does not reload
the frame") deleted the _reader_ and left the _writer_. Measured here, in the emitted snippet:

```
$ deno eval … appPageSnippet('"TAG123"')
built at char 4204
last /* at 3501   last */ at 2854   => inside comment: true
```

The `/*` was added in `fa50e49` (2026-10-27 08:31) with the renewal prose, and the assignment to
`window.loomApp.built` was written _inside it_. **No app page has ever carried the tag**, from the commit
that introduced it until today. Two consequences worth stating plainly:

1. `frameIsHome`'s tag comparison could not have fired — `typeof undefined === "string"` is false, so the
   branch fell through to `return true`. If tonight's flash was a reload on re-show, its cause is **still
   there**: the only remaining reload path on a re-show is `openApp:679` → `home === false` → `pointFrame`
   (`:715`). `home` is false when `w.location.pathname !== rec.home` (`:588`) or `!w.loomApp` (`:597`). On
   the relay, `rec.home` is a mount spelling and the frame's document is served through the service worker,
   so **the pathname comparison is the thing to measure next**, not the tag.
2. `tests/app_page_renew_test.ts:197` ("the page reports WHICH BYTES it was built from") passed for the
   wrong reason: it `assertStringIncludes` the emitted TEXT, which was a comment. The test was checking a
   comment for a day and nobody could have noticed.

**Single-owner rule for (a).** _The strip is the only decider that the bytes moved; `pointFrame` is the only
assigner; no other site may re-point a frame on a byte claim._ What it deletes:

- A6 entirely — **done in this commit** (see §5).
- A2 as a _wire_ field: `version` is a fallback for "an older loombot or an edge bundle that has no `etag`"
  (`:194-199`). Keep the fallback, delete the second decision: one predicate, `bytesMoved(rec, strip)`,
  used by both branches, instead of two comparisons 12 lines apart.
- A3's spelling: `repairFrame` rebuilds the address from `rec.version` **and** `rec.etag` (`:517-518`), a
  fourth spelling of one identity. Have `pointFrame` return the URL it wrote and store it on `rec`; the
  repair memo becomes "the address this frame is at", not a string rebuilt from two numbers.

---

## 2. FACT (b) — WHICH APP IS IN FRONT

This is the worst fact in the system, and it is where the bug being fixed in the tree _right now_ lives.

| #  | record                                         | writers (file:line)                                                     | readers (file:line)                                                |
| -- | ---------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------ |
| B1 | `openedApp` — a NAME                           | `conversation.js:692` (openApp), `:160` (app gone), `:909` (page close) | `:273`, `:283`, `:678`, `:747`, `:654`, `:905`                     |
| B2 | `openedKey` — a POOL KEY                       | `conversation.js:693`, `:161`, `:910`                                   | `:156`, `:559`, `:678`, `:747`, `:905`, `:912`                     |
| B3 | `appOwner` — which SESSION owns the surface    | `conversation.js:726`, `:444`, `:3128`                                  | `:442`                                                             |
| B4 | `document.body.dataset.app` — "on screen"      | `conversation.js:730` (on), `:398` (off)                                | `:390` `appShowing()`, then `:273`, `:283`, `:654`, `:678`, `:747` |
| B5 | `visitApp[session]` — per-visit surface record | `conversation.js:736` (open), `:443` (fold = `null`)                    | `:3096` (switchTo)                                                 |
| B6 | `pendingApp` — the app a NEW strip should open | `conversation.js:3150` (switchTo)                                       | `:147-150` (drawTabs, consumes)                                    |
| B7 | `sessionStorage["loom.apps.<session>"]`        | `conversation.js:649` — `saveOpenApps`, called from `:719` **only**     | `:659` `restoreOpenApps`                                           |
| B8 | `revealSeen[id]` — the reveal high-water mark  | `conversation.js:241`, `:248`                                           | `:246`, `:251`                                                     |

**Writers of "which app is in front": 5 live records (B1+B2 written as a pair in 3 places, B3, B4, B5) plus
3 transients (B6, B7, B8).** One question — what is on screen — answered by a name, a key, a session id, a
DOM attribute, a per-session map, a module variable and a `sessionStorage` key.

**Bugs it has already produced, from the code's own comments:**

- `conversation.js:310-316`: a strip read that answered about the session just left mounted an app into the
  wrong visit — _"MEASURED on the relay, about one run in three"_ (card `t20261025-022128-31f0`).
- **B7, today**: `saveOpenApps` saved `opened: openedApp`, but `openedApp` survives a fold — so a refresh
  re-opened a panel the person had hidden. The uncommitted fix in the main tree changes the saved value to
  `appShowing() ? openedApp : null`, i.e. it makes B7 a _projection_ of B1+B4. It is the right fix and it is
  exactly the shape this section proposes for all of them.
- `openApp:678-679` needs three records (`openedApp`, `openedKey`, `frameIsHome`) to answer one question.
- `revealApp:747` needs the same three again, spelled differently.

**Single-owner rule for (b).** _One record — the front display's pool key — and everything else derived._
`setFront(key | null)` is the only writer; it writes, in one function: the key, the `data-app` attribute
(CSS needs an attribute, not a variable), `visitApp[session]`, and the storage projection. Then:

- `openedApp` stops existing as a stored variable (`nameOf(frontKey)`), which deletes 3 writes and 3 reads.
- `openedKey` becomes `frontKey` — the same variable with one owner instead of three.
- `appOwner` is deleted: it is `frontKey`'s session, and that is what `appKey` already encodes.
- B7 stops being written by `openApp` alone (the reason it drifted) and becomes what `setFront` persists.
- `pendingApp` folds into `setFront`, called by `drawTabs` when the strip proves the app exists — one
  ordering rule instead of a variable that means "maybe later".

Net: 5 writers → 1, and the class of bug that produced "an app opens in the wrong visit / a fold comes back
unfolded" dies with it.

---

## 3. FACT (c) — WHETHER AN APP IS REGISTERED / ALIVE

Two different questions are answered here, and the code answers each more than once.

**Membership of the registration table** (`loombot/registered.ts:323` `#byWs`):

| #  | writer                                             | line                |
| -- | -------------------------------------------------- | ------------------- |
| C1 | `register` → `mine.set(id, next)`                  | `registered.ts:522` |
| C2 | `unregister` → `mine.delete(id)`                   | `registered.ts:559` |
| C3 | `drop` (the reap's) → `mine.delete(id)`            | `registered.ts:604` |
| C4 | `serverGone` (its MCP stopped) → `mine.delete(id)` | `registered.ts:619` |
| C5 | `dropSession` (session gone / backstop)            | `registered.ts:631` |

Five writers of one `Map`'s membership: **1 setter, 4 deleters**, each with its own guard and its own
comment explaining why it is the one that is right. (`unregister` needs owner+server `:558`; `serverGone`
needs owner+server `:618`; `drop` needs nothing because `corpse` decided `:602`; `dropSession` needs nothing
at all.)

**Aliveness — a different fact, with its own records:**

| #   | record                                     | writers (file:line)                                           | readers (file:line)                                       |
| --- | ------------------------------------------ | ------------------------------------------------------------- | --------------------------------------------------------- |
| C6  | `appPeers` — the app's own socket set      | `loombot/routes.ts:1431` (open), `:1442` (close)              | `app_channel.ts:173` `appPlayer`, `routes.ts:1550` `live` |
| C7  | `appGoneAt` — when the last socket closed  | `routes.ts:1448` (set), `:1435` (a redial clears it), `:1530` | `routes.ts:1551` → `corpse` (`registered.ts:587`)         |
| C8  | `reg.at` — when this registration was made | `registered.ts:520` — **one writer, ever**                    | `registered.ts:590` — **one reader** (`corpse`)           |
| C9  | `reaps` — the timers                       | `routes.ts:1541`, cleared `:1513`, `:1436`, `:3181`           | the reap itself (`:1524-1539`)                            |
| C10 | the strip's `player: boolean`              | `routes.ts:912` (projected from C6)                           | `conversation.js:80`, `:88`                               |
| C11 | the strip's `registered: true`             | `routes.ts:911`                                               | **none anywhere** (dead field)                            |

**Single-owner rules for (c).**

1. _Membership: `register` adds and ONE `remove(sessionId, id)` deletes, whoever asks and for whatever
   reason; the guard belongs to the CALLER, and the four deleters become four call sites of one body._ This
   deletes three independent delete bodies and the drift between them — which is precisely the ghost
   registration (`t20261026-194612-b639`): a SIGTERM'd server whose `unregister` lost the race left a
   registration that only `dropSession`/`drop` could remove, and nothing else would call them.
2. _Aliveness: the peer set (C6) is the only record; `appGoneAt` (C7) is derived from its close event and
   belongs in `app_channel.ts` beside it, not in `routes.ts`._ One bookkeeping module for "who is
   connected" instead of two files holding halves of it through an interface (`AppChannels`, `:316`).
3. `reg.at` (C8) can then go: its whole job is "did anything re-register after the socket died", and a
   socket-generation counter in `app_channel.ts` answers it without a second clock on the registration.

---

## 4. FACT (d) — WHAT CHANGED: four numbers

The card said four numbers describe a change and one is probably doing another's job. Measured:

| #  | number    | its EXACT question                                                                     | written by                                                                              | read by                                                                                                                  |
| -- | --------- | -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| D1 | `version` | "how many distinct sets of bytes has this app had **in this process's life**?"         | `registered.ts:494` (only; bytes-only since `t20261025-051703-9964`)                    | `routes.ts:899` → strip → `conversation.js:196` (fallback reload), `:707` (a new frame's birth), `:517` (repair address) |
| D2 | `etag`    | "are these THE SAME BYTES, and does the same tag mean the same bytes in another life?" | `registered.ts:507` (`appEtagOf`); **plus** `routes.ts:2492`, the served page's own tag | `routes.ts:906` → strip → `conversation.js:184` (the reload rule), `:518` (repair address); `routes.ts:2498` (304)       |
| D3 | `reveal`  | "how many times has a HUMAN asked to be shown this app?" — a serial, never cleared     | `registered.ts:511` — **one writer**                                                    | `routes.ts:910` → `conversation.js:233-252` (`revealSeen`, the per-page high-water mark)                                 |
| D4 | `rev`     | "which of the APP'S OWN data states is this?"                                          | **the app itself** (its own frame, `routes.ts:1479`)                                    | the app's own page (`conversation.js:1366-1369` → `detail.rev`) — **loombot never stores or compares it**                |

**Which two could be ONE: D1 and D2.** They answer one question ("did the bytes move?") and D2 answers it
strictly better — it survives a restart, which D1's direction cannot (`routes.ts:900-905` says so itself).
D1's only remaining jobs are (i) the fallback when a page is served by a bundle older than the loombot that
answers it, and (ii) an address fragment in `repairFrame`. (ii) is **D1 doing D2's job** — a version number
spelled into a cache-busting URL whose whole point is byte identity.

What that deletes: `version` from the projection and from the pool record, with the fallback moved into the
strip reader (`bytesMoved(rec, strip)` comparing tags, and only when a tag is absent, versions). It does NOT
delete `reveal` (a genuinely different question, and the only serial in the system) and it does NOT delete
`rev` — but it should **rename** `rev` in the app channel, because `loombot/registry.ts:1253` already mints a
`rev` for SESSION rows and the two are unrelated numbers travelling in the same wire vocabulary. One of them
will eventually be read for the other's job; today the only thing preventing it is that they travel on
different events.

---

## 5. FACT (e) — WHO MAY CLOSE AN APP

Two vocabularies, and the code uses both words for both things.

**"Closed" = GONE FROM THE STRIP (the registration is deleted):**

| #  | closer                              | where                                                                                                    |
| -- | ----------------------------------- | -------------------------------------------------------------------------------------------------------- |
| E1 | the app's own unregister            | `registered.ts:546`; reached from the channel's `unmount` (`building-a-loom-app/channel.ts:879`, `:977`) |
| E2 | its MCP stopped                     | `registered.ts:613` ← `loom/session.ts:1056` (four call sites: `:979`, `:1002`, `:1104`)                 |
| E3 | the reap, `APP_REAP_MS` = 10 s      | `routes.ts:1521-1542` (armed `:1449`, cancelled `:1436`)                                                 |
| E4 | a fresh server taking a CORPSE over | `registered.ts:466` + `corpse:583`                                                                       |
| E5 | the session went                    | `registered.ts:629` ← `loombot/registry.ts:1479`                                                         |

**"Closed" = NOT ON SCREEN (the frame goes, the app runs on):**

| #   | closer                                  | where                                                                                             |
| --- | --------------------------------------- | ------------------------------------------------------------------------------------------------- |
| E6  | `#appclose` — the Hide control          | `conversation.js:962-965` (the button) → `foldApp:392`; it does NOT unregister anything           |
| E7  | the page's own `window.loomApp.close()` | splice `routes.ts:322-324` → `{type:"loom/app-close"}` → `conversation.js:899-913` (evict + fold) |
| E8  | the frame cap (6)                       | `lruTrim:556` → `evictFrame:546`                                                                  |
| E9  | a strip that no longer names it         | `drawTabs:157-162` (fold + evict)                                                                 |
| E10 | the app declining to be closed          | `routes.ts:187-193` (`detached`), the app may answer no                                           |

**So "who may close an app" has 5 registration closers and 5 frame closers, and NO single predicate.** The
ghost bug is exactly E1..E5 disagreeing: the honest answer to "may this registration go?" was spread over
four bodies (`unregister`'s owner+server check, `corpse`'s three conditions, `drop`'s nothing, and the
reap's timer).

**Single-owner rule for (e).** _One predicate — `mayRemove(sessionId, id, who)` — and one remover,
`remove(sessionId, id)`; every closer in E1..E5 calls it, and `corpse` becomes the branch of the predicate
that a TIMER asks (no credential available) rather than a separate question the reap re-asks._ Client side,
the mirror rule already exists and is stated at `conversation.js:152-155` ("the strip is witness only for
THIS session's frame") — keep it, and make E6/E7/E8/E9 all go through `setFront(null)` (fact (b)).

---

## 6. The order to do them in — ranked by (bugs it would have prevented) × (risk taken)

"Bugs it would have prevented" is not a guess here: each row names the bugs the code's own comments record,
plus the ones the shape makes unavoidable. "Risk" is the size of the blast radius and how well a gate would
catch a mistake. The product is what orders the list: **do the top of it first, and one per pass.**

| rank | consolidation                             | bugs it would have prevented (evidence in the tree)                                                                                                                                                                                                                        | risk                                                                                                                                                           | product  |
| ---- | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| 1    | (b) ONE record of "what is in front"      | 3 recorded: the wrong-visit mount "about one run in three" (`conversation.js:310-316`, card 31f0); the folded panel restoring unfolded (B7, being fixed in the tree today); the reveal-vs-switch baseline (`:228`, `:3151`). It is also the fact with the MOST writers — 5 | **LOW** — client only, and `tests/web_app_test.ts` pins the surface: 67 tests green across the five files this card names                                      | **high** |
| 2    | (c) ONE membership writer, ONE `remove()` | the ghost registration (card b639 — a SIGTERM'd server's name held until a loombot restart, three nights); every "which closer wins" question between E1 and E5                                                                                                            | **MEDIUM-HIGH** — `tests/app_ghost_test.ts` pins the reap and takeover timings and `app_register_test.ts` the refusals, which is what makes it safe to attempt | **high** |
| 3    | (e) ONE `mayRemove()` predicate           | the same b639 class from the other end: "may this registration go?" is answered in four bodies, and the reap asks a fifth time (`corpse`)                                                                                                                                  | MEDIUM — same tests as rank 2; this is rank 2's vocabulary, so it is cheap once that lands                                                                     | med-high |
| 4    | (a) ONE decider that the bytes moved      | the re-show reload (tonight's flash) once its real mechanism is measured — the surviving path is `openApp:679` → `home === false`, NOT the tag; plus the `?v=`/`?e=` double spelling of one address (`repairFrame:517-518`)                                                | **LOW** — `pointFrame` is already the only assigner and each reload rule is covered by a named test                                                            | med      |
| 5    | (d) D1 folded into D2 on the wire         | one recorded (a byte-identical republish reloaded a board out from under a reader, card 9964) — already fixed by making `version` bytes-only, so what is left is small                                                                                                     | LOW, and low payoff too: the `etag`-absent fallback has a real reason (an edge bundle older than the loombot that answers it)                                  | low      |

**Rank 1 is the recommendation for the next pass.** It is the fact with the most writers, the most recorded
bugs, the smallest blast radius and the best gate — and the fix already exists in the working tree in
miniature (B7 becoming a projection of `appShowing()`). Doing (b) makes the other four cheaper: `setFront` is
where (e)'s frame closers and (a)'s repairs both want to point.

**Do not do them all in one commit.** Ranks 2 and 3 share their tests and should land together or not at
all. Rank 4 needs the §1 measurement first — which path actually reloads on a re-show — because the tag is
not it.

## 7. The one deletion this commit makes

**`window.loomApp.built` — the byte identity's second copy in the document.** Provably redundant, in the
strict sense the card asks for: **no reader.**

- Its only reader was `frameIsHome`'s comparison, deleted at `fed19b8`.
- Before that deletion it could not fire either: the assignment sat inside the block comment opened at
  `routes.ts:253` (measured above: the assignment is at char 4204, the covering `/*` at 3501, its `*/` at
  2854).
- Its only remaining effect was to change the served page's bytes on every republish — so `index.html`
  re-downloaded on every republish even when not one byte of it moved. `tests/app_route_test.ts:689` used to
  assert exactly that price, for a reader that no longer exists.

Deleted: `appPageSnippet(tag?)` → `appPageSnippet()`; `appPageBytes(html, tag?)` → `appPageBytes(html)`;
the 8 lines of the assignment + its paragraph in `routes.ts`; the call site's second argument. Tests
updated, all in the same commit and all green:

- `tests/app_page_renew_test.ts` — "the page reports WHICH BYTES it was built from" becomes **"NO byte tag
  travels into the page"**, asserting the fact is gone rather than that a string is present.
- `tests/web_app_test.ts` — the fake windows stop modelling a field nothing reads (2 rig sites), and the
  stale doc comment above the re-show test now states the single-owner rule.
- `tests/app_route_test.ts` — "a republish changes the ETag of a CHANGED file only (the page excepted)"
  becomes "— the page included": a republish that changed no page byte moves no page tag.

Verified in the worktree at `apps-audit-measure`:

```
deno test -A tests/web_app_test.ts tests/app_register_test.ts tests/app_ghost_test.ts \
             tests/app_route_test.ts tests/app_page_renew_test.ts
ok | 67 passed | 0 failed (14s)
deno fmt --check / deno lint / deno check   clean
```

## 8. Dead surface found on the way (recorded, NOT deleted — each needs its own test)

| what                                  | where                 | evidence                                                                          |
| ------------------------------------- | --------------------- | --------------------------------------------------------------------------------- |
| `appPresence(key)`                    | `app_channel.ts:188`  | zero callers in the tree (only its own doc)                                       |
| `appQueue(key)`                       | `app_channel.ts:162`  | zero callers; its doc says "for a test", no test                                  |
| `samePlayer(…)`                       | `registered.ts:662`   | zero callers — the route uses `verdict` (`:1855`)                                 |
| `registered: true` on every strip row | `routes.ts:911`       | no reader in `client/` or in `tests/`                                             |
| `loomApp.token` in three browser rigs | `test/browser-test/*` | the page token was deleted (card `t20261024-022904-fb60`); the rigs still read it |

Each is the same shape as the deletion above: a writer (or a surface) kept alive by nothing. None of them is
a bug; together they are why reading this layer takes longer than it should.

## 9. How to re-measure

Every number here is a `grep -n` away, which is the point: this report is a claim about writers, so it is
checkable by counting. The two that were NOT cheap, and are therefore worth keeping, are:

```
# the dead splice: is the tag INSIDE the comment the page emits?
deno eval -A 'import {appPageSnippet} from "./loombot/routes.ts";
  const s = appPageSnippet("T"); const at = s.indexOf("loomApp.built");
  const b = s.slice(0, at); console.log(at, b.lastIndexOf("/*"), b.lastIndexOf("*/"));'

# the five deleters of one Map, and their guards
grep -n 'mine\.delete\|#byWs\.delete' loombot/registered.ts
```
