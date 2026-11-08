# The relay, as it stands: an inventory of accretion

Card `t20261028-174048-36e1`, 2026-10-28. **Review only — nothing in this document is a patch.**
Read in this order: `relay/` (dial_out, protocol, door, peer/*, account_origin), `client/platform.relay.js`
and the send half of `client/conversation.js`, `loom-hq/apps/loom-relay/`, and
`loom-hq/apps/loom-account/src/clients.ts`.

The model is the file viewer's card (`t20261028-022447-aa96`): the cost there was **not size, it was a
fact with two writers and a branch answering a question nobody asked any more**. This is the same hunt,
run over the relay. The classes are, exactly as the card asks:

- **DELETION** — a layer, branch, parameter, test or comment that answers a premise that is gone
  (the finding names the premise and when it died).
- **MERGE** — two rules for one fact that have drifted or can drift (the finding names the single rule).
- **MISSING SENTENCE** — a path that gives up silently where a person or a log needed one line.

Everything is ranked by what it costs a **person** — a lost message, a dead link, a sentence that is not
true — before what it costs a **reader**.

---

## 0. The numbers this document turns on

| What                                                   | Count                                                                         | Where         |
| ------------------------------------------------------ | ----------------------------------------------------------------------------- | ------------- |
| Places that answer "is this link alive"                | **17**, over **6** different questions                                        | §2 R5, R6, R7 |
| Machines on the client page that decide to **re-dial** | **5**, spending **8** numbers                                                 | §2 R5         |
| Timeouts between Enter and an ack                      | **8**                                                                         | §1 R4         |
| Worst case, Enter → "no answer from the machine"       | **19 000 ms** (the code says 15 000)                                          | §1 R4         |
| Spellings of the predicate `ready === true`            | **4** in code, 1 more in a comment                                            | §2 R6         |
| Spellings of one session's address                     | **3** (`/a/`, `/s/`, `/d/<dev>/a/`) + 2 functions both named `sessionAddress` | §3 R13        |
| Places that must agree on the peer-tag format          | **6**                                                                         | §3 R14        |
| Rules for "how many browsers may one device have"      | **2**, in two repos, two scopes (8 account-wide, 8 per device)                | §3 R15        |
| Implementations of "is this client live"               | **3** (`clientIsLive`, `countLiveClients`, the account page's)                | §3 R16        |
| Branches on a WebSocket close code, client side        | **3** (4002, 4003, 4404) — **0** on `code === 0`                              | §2 R9         |
| Push-spike lines still deployed in the relay           | **1 448** (448 + 711 + 289)                                                   | §5 R20        |
| Comment share of `client/platform.relay.js`            | **54 %** (1 371 of 2 500 lines)                                               | §6 R24        |
| Comment share of `client/conversation.js`              | **50 %** (1 696 of 3 370 lines)                                               | §6 R24        |

The last two are the owner's actual complaint ("不可读"). They are not a headline in themselves — the
prose is why this code is maintainable at all — but 3 067 lines of explanation around 2 803 lines of code
is what a reader is asked to hold, and every deletion below should take its prose with it.

---

## 1. A message can arrive twice

### R1 — MERGE — `loombot` has no dedupe: the page's request id is a correlation token and nothing else

- `loombot/routes.ts:2883-2890` — `isSend`, then `const rid = isSend && typeof msg.id === "string" && msg.id.length <= 64 ? msg.id : ""`.
- `loombot/routes.ts:2904`, `:2941` — `rid` appears in exactly two places, the `refused` echo and the
  `sent` echo.
- `client/conversation.js:2052-2055` (`newSendId`), `:2219` (the retry re-sends `{ type: "send", id: held.id, text: held.text }`),
  `:2063-2067` (`answersOurSend`, which _requires_ the id to be identical across attempts).

**The premise that died:** until 2026-10-22 the id was only ever "which of my sends is this an answer
to", and a send went out once. Since the 4 s timeout and the repair (`t20261028-032448-c1de`,
`t20261028-042133-a642`) the page deliberately **re-sends the same message under the same id**, and the
machine was never taught that a repeated id is a repeat. The two halves of that change landed in
different repositories on different days; only the page half exists.

**What the single rule would be:** a bounded per-session map of recently handled ids in the send handler
(`loombot/routes.ts:2883`), answer `{ type: "sent", id }` again and **deliver nothing** — the same entry as
the first time. Bounded at a handful (one message is in flight at a time, `conversation.js:2960`), so this
is one small table and one branch, not a protocol.

**Cost:** every duplicate is a second agent turn in the transcript, and the same words billed twice. It is
the only finding here that a person sees as a _wrong answer_, not as a slow one.

**Instrument to confirm which path produced the second copy:** count `rid` values that repeat in
`routes.ts`'s send handler (one `console.error` per repeat), or `select` the transcript for two user
messages with the same text inside 20 s. Both settle it in one phone session.

### R2 — MERGE — "the message is still in the box" is false while the frame is still queued

- `client/conversation.js:1794-1809` — `pending` holds every frame that could not be handed to a socket.
- `client/conversation.js:1834` — `onOpen` drains it: `while (pending.length) ws.send(pending.shift())`.
- `client/conversation.js:2162-2167` — `giveUpOnSend()` sets `sending = null`, hands the composer back and
  says "your message is still in the box, and Enter sends it again". It does **not** touch `pending`.
- `client/conversation.js:3009` — `sending = { id, text, uploads, wire: wsSend(frame) }`; the `wire` string
  is the only handle on the queued copy, and it dies with `sending`.

**The fact with two writers:** "has this message left this page" is written in three places — `pending`
(a string in an array), `sending` (an object) and `sending.retried` (a boolean, `:2213`) — and read in a
fourth (`onClose`, `:1768`).

**What the single rule would be:** the frame owns its own state, and `giveUpOnSend` either removes it from
`pending` (the words are then truly only in the box) or does not print "still in the box".

**Cost:** the duplicate the owner reported has a second, independent route here. If the link was dead when
Enter was pressed, the frame is queued; at 11 s the person is told it never left; they press Enter (a **new**
`newSendId`); the link comes back and `onOpen` flushes the **old** frame as well. Two messages, two ids, and
R1 cannot save it because the ids differ.

### R3 — MERGE — two recovery rules for one lost ack, and they disagree about the id

- `client/conversation.js:1761-1773` (`onClose`): a frame that **had** left is dropped, `sending = null`, the
  composer comes back, and the next Enter is a **new id**.
- `client/conversation.js:2207-2224` (`retryTheSend`): a frame that had left is re-sent **under the same id**.

Both are answers to "the socket died with a frame on it", and which one a person gets depends on whether the
close arrived before or after 4 s. The comment at `:1765-1767` already concedes the duplicate ("a message that
did arrive may then be both in the transcript and sent a second time"), which is a duplicate that R1's one
rule would make harmless — this is the argument for fixing R1 first.

**What the single rule would be:** the timeout's rule. A close does not throw away the id; it arms the same
clock. With R1 in place neither rule can produce two copies, so this one can stay as it is until then.

### R4 — MISSING SENTENCE — nobody counts the duplicate, and the ceiling in the comment is 4 s short

- `client/conversation.js:2031-2038` says "4000 + 11000 IS THE OLD CEILING". The path is
  `SEND_TIMEOUT_MS` (4 000, `:2028`) → `sendTimedOut` (`:2173`) → `probeLink`, given `LINK_PING_MS`
  (4 000, `client/platform.relay.js:925`) → `retryTheSend` → `armSendTimeout(id, true)` with
  `SEND_RETRY_MS` (11 000, `:2039`). **Worst case 19 000 ms, not 15 000.** A person waiting 19 s for a
  sentence that says 15 is a small thing; a ceiling nobody re-derived after the probe was inserted is the
  shape the file viewer's card was about.
- Nothing logs the duplicate at either end. `loombot` logs a refusal (`routes.ts:2898`) and nothing on success.

**One line needed:** a counter, not a sentence — see R1's instrument. A duplicate rate is the number that
tells the owner whether the 4 s/11 s split is right at all.

---

## 2. A link can be given up on, or never put back

### R5 — MERGE — five machines on one page decide to re-dial, and each has its own counter, timer and sentence

| Machine                                                                  | Numbers                                       | Sentence it ends with               |
| ------------------------------------------------------------------------ | --------------------------------------------- | ----------------------------------- |
| `boundedRedial` / `redialRefused` (`platform.relay.js:192-273`, `:1315`) | 3 attempts, 1 500 / 3 000 / 1 500 ms          | `REFUSED_SENTENCE` (`:430`)         |
| `absentStep` / `readAgain` (`:764-833`, `:1670`)                         | 2 re-reads, 2 500 ms apart, 8 000 ms deadline | the "no machine" sentence (`:1699`) |
| `handshakeStep` / `handshakeExpired` (`:836-881`, `:1622`)               | 10 000 ms per dial                            | `REFUSED_SENTENCE`, again           |
| `resumeStep` (`:905`, `:1010`)                                           | 10 000 ms hidden                              | none — it dials                     |
| the peer's own `Reconnect` (`relay/protocol.ts:1489-1620`)               | 500 ms → 30 000 ms backoff, 60 000 ms stable  | none (`relay/peer.ts:401`)          |

Plus `client/conversation.js:1748`'s session-socket backoff (1 s → 15 s), which is a sixth, for the other
socket.

**The fact with five writers:** "this page has no usable link; put one back". Each machine calls
`client.stop()` on its own — **4 call sites** (`:700`, `:1301`, `:1649`, `:1687`) — and `client = null` in
**3** (`:1303`, `:1689`, `:1907`).

**Cost:** this is the finding that makes the file unreadable — a reader tracing one close has to hold five
counters. It is also how two of the three phone symptoms become hard to attribute: **the same sentence can
come out of two of these machines** (R10).

**What the single rule would be:** one supervisor with one counter, and each machine reduced to _a trigger_
that asks it. The machines' decisions are already pure functions (`redialStep`, `absentStep`,
`handshakeStep`, `resumeStep`, `linkDead`), which is the good news: the extraction has been done, and what
is left is five callers of one answer.

### R6 — MERGE — one predicate, four spellings

- `client/platform.relay.js:346` `tunnelUp(held)` → `held !== null && held !== undefined && held.ready === true`
- `client/platform.relay.js:1354` `upNow()` → `client !== null && client.ready === true`
- `client/platform.relay.js:1322` inline, inside `redialRefused`'s `up`
- `client/platform.relay.js:1625` inline, inside `handshakeExpired`
- and `:948` repeats it again **in prose**, inside `linkDead`'s own documentation.

`upNow`'s comment (`:1351-1353`) says it was "named once" on 2026-10-28 — and three other copies of the same
expression stayed. **Single rule:** `upNow()` is the predicate; `tunnelUp` is deleted and its four callers
(`:365`, `:1320`…) use it. `held !== undefined` in `tunnelUp` also answers a case the others do not, which is
exactly the drift a merge removes.

**Cost:** low on its own. The reason it is ranked here is that it is the _cheapest_ item in this document and
it removes one of the five things a reader must reconcile before touching `linkDead`.

### R7 — MERGE — two idle timeouts for the same wire, and nobody chose the second

- `relay/protocol.ts:105` — `IDLE_TIMEOUT_MS = 90_000` (three heartbeats; the daemon's patience).
- `relay/peer/client.ts:164-165` — the client page's `heartbeatMs: 30_000, idleTimeoutMs: 75_000`.
- `relay/peer/client.ts:158-163` — its own comment: "WHY 75_000, AND WHY THAT EXACT NUMBER IS NOT A DECISION
  ANYTHING RECORDS … it is on NO grid".

**What the single rule would be:** either the number is a decision (write it as `HEARTBEAT_MS * 2` or *3 and
say which end is impatient), or it is `IDLE_TIMEOUT_MS` and the difference is deleted. "A value nobody chose"
is the one kind of constant that cannot be defended in review.

**Cost:** a link is called dead at 75 s by one end and 90 s by the other. Nothing breaks today because the
client concludes first — which is the point: the second number has never been exercised, so nobody knows
whether it is right.

### R8 — DELETION — `REDIAL_PATIENCE_MS` is `REDIAL_FIRST_GAP_MS` under another name

- `client/platform.relay.js:194` and `:196` — two `export const … = 1500`, six lines apart.
- `client/platform.relay.js:207-216` — `redialStep` returns `REDIAL_PATIENCE_MS` in the terminal case and
  `REDIAL_FIRST_GAP_MS` elsewhere, and `:189-190`'s own arithmetic treats them as the same 1.5 s
  ("the same 1.5s, hence six seconds").

**The premise that died:** they were separated when the last dial's patience was a different question from
the gap between dials; the doc block at `:195` now says it _is_ the same number. **Single rule:** one
constant, one name, and the sentence "six seconds" derived rather than asserted.

### R9 — MISSING SENTENCE — a close with `code=0` is named as a close code, and nothing reads it as an application close

**Answering the card's question directly: no, nothing in the tree treats `code === 0` as an application
close.**

- The only branches on a close code in the client path are `relay/peer.ts:384` (`NO_DEVICE_CLOSE`, 4003),
  `relay/peer.ts:393` (`DEVICE_GONE_CLOSE`, 4002) and `client/conversation.js:1774` (`4404`, the session
  socket). **Three, none of them `0`.**
- This tree cannot emit `0`: `relay/peer_ws.ts:659` finishes an abnormal end with **1006**, and the relay
  object's own closes are 1000 / 1008 / 4002 / 4003 (`loom-hq/apps/loom-relay/object.ts:121-131`), with
  `:429` mapping a runtime error to 1006.
- So `0` comes from the layer under the socket — a runtime teardown, exactly as the card says. (See §7 for
  the one thing I could not prove.)

**What the tree does with it:** `relay/peer.ts:401-407` counts it as a failure and builds
`"socket closed: code=0 reason=\"\""` for `why`. Two problems, both small and both real:

1. **That sentence names a code no frame can carry.** RFC 6455 leaves 0 unassigned; a person reading
   `code=0` in a log is being told there was a close frame with an empty code, which is the opposite of
   what happened.
2. **The sentence never reaches a person anyway.** `client/platform.relay.js:1866-1873` replaces it with
   "the link to that machine dropped" for the `stopped` phase, and the string survives only in the
   `globalThis.__peer.why` probe (`:1793`).

**A missing sentence:** "the runtime closed this socket without a close frame" is the one line that would
tell the next reader whether the three disconnects in twenty minutes were deploys. Ranked here (not higher)
because a person is not misled — an operator just cannot see.

**One durable effect worth knowing, and it is not a bug:** `relay/protocol.ts:1583-1592`'s `disconnected()`
forgives a close if the link had been up ≥ `BACKOFF_STABLE_MS` (60 000). A deploy after a long-lived link
therefore costs **no** backoff; two deploys inside a minute cost one doubling. Nothing to fix — but a deploy
burst _looks_ like a failing link to the backoff, which is why it should not be re-diagnosed as one.

### R10 — DELETION — `REFUSED_SENTENCE` is not a relay refusal in its commonest source

`"the relay refused this page; reload to rejoin the session"` (`client/platform.relay.js:430`) has exactly
two producers:

1. **`handshakeExpired()` (`:1622-1632`)** → `redialRefused({ ok: false, why: REFUSED_SENTENCE })`. The
   trigger is `HANDSHAKE_DEADLINE_MS` (10 000 ms, `:836`) running out with the phase still `dialing` or
   `handshaking` (`:850-864`). **No relay answer is involved.** This is the path a deploy takes: the Worker
   that held the socket is replaced, the new one's hello never crosses, and ten seconds later the page
   accuses the relay.
2. **`renew()` → `nothingToRenew` (`:454-458`) → `renewalAnswer` → `"redial"` → `redialRefused` (`:1920`).**
   Reachable only when `renew()`'s own re-read at `:438` finds the credential **fine** while the status gate
   at `:1882` (`renewal.due`) required it to be expired — i.e. the lease in the store changed between two
   reads of the same key (`leaseHeld` vs `readCredential`, `:433`). That is a stale local copy, not a relay
   refusal.

**The premise that died:** when `fc1d22e` wrote this sentence, a refused dial and an expired credential were
the only two ways to arrive here, and both were things the relay had said. The handshake deadline (added
2026-10-25/26) made a _third_ way that the relay knows nothing about, and it reused the words rather than
earning its own.

**Cost:** the sentence tells a person the relay refused them when the page gave up on its own — and the
advice ("reload") is right in every case, which is what has kept it alive. It is also the sentence that
sends people to look at the relay for a fault that is on the page.

**What a deletion looks like:** `handshakeExpired` gets its own sentence ("the page gave up waiting for the
relay to answer the handshake"), and `REFUSED_SENTENCE` keeps only producer 2 — at which point it should be
deleted too, because producer 2 is not a refusal either.

**Hidden cost of the change:** `tests/client_redial_test.ts:405-410` asserts the literal appears **exactly
once** in `platform.relay.js`. Splitting the sentence means editing that assertion, which is the point of it.

### R11 — MISSING SENTENCE — the relay's refusal has a sentence, and the browser throws it away

- `loom-hq/apps/loom-relay/index.ts:64` — `NO_CLIENT_LEASE = "this phone has no client lease for this device"`,
  the one body every client-path refusal returns (`say.ts` `refusal`).
- `client/platform.relay.js:1884-1886` — the page's own note: "the relay answers NOT_ENTITLED before the 101
  … and a browser reports only a failed handshake - never the reason".

So a refusal the relay words carefully, so that no prober can tell which half was wrong, is a sentence
**nobody can ever read**, and the page substitutes its own guess (R10). The design is deliberate; what is
missing is the page saying _that it cannot know_. "The relay would not admit this tab and cannot say why —
reload, and if it happens twice, open the account page" is a sentence with a remedy in it.

**Ranked here and not higher** because the remedy ("reload") is the same either way.

### R12 — DELETION — `renew()`'s `nothingToRenew` answer exists to route a case one caller cannot produce

`client/platform.relay.js:432-458`, `renewalAnswer` (`:514-520`), the `"redial"` arm at `:1919-1922`. The
only caller is `:1899`, inside `renewal.due(...)` (`:1882`), which requires `needsRenewal(held)` — the same
test `renew()` re-runs at `:438`. The branch therefore fires only on the store changing under the page
(see R10.2). Two files later, `boundedRedial` — three fresh dials and a 6-second window — exists to serve
that branch.

**What it costs:** it is the reason the page can say "the relay refused this page" without a relay, and the
reason `REDIAL_ATTEMPTS`/`REDIAL_PATIENCE_MS` exist at all on this path. If R1 lands, a stale local lease is
recoverable by dialling with the credential the store _now_ holds, which is one line and no window.

**Marked DELETION rather than MERGE because the premise is gone, not duplicated:** `renew()` was written when
one credential could be expired and the relay's refusal was the only other answer.

---

## 3. Two rules for one fact

### R13 — MERGE — one session has three addresses and two functions with one name

| Where                                            | Spelling                               | Who serves it                                    |
| ------------------------------------------------ | -------------------------------------- | ------------------------------------------------ |
| `client/platform.js:212` `sessionAddress`        | `/a/<id>`                              | loombot                                          |
| `client/platform.relay.js:2446` `sessionAddress` | `/s/<id>`                              | the relay edge (`index.ts`, `/^\/s\/[^/]+\/?$/`) |
| `client/platform.relay.js:2473` `machinePath`    | `/s/<id>` → `/a/<id>`                  | the tunnel                                       |
| `relay/peer/sw_source.ts:99` `CARRIED`           | `/d/<device>/a/<session>/app/<name>/…` | the relay edge (`routing.ts`)                    |

Four spellings of one thing, and the two `sessionAddress` implementations have the **same name and different
answers** — the seam is a name, not a contract. `machinePath` is the one place that knows the mapping
(`:2193` says so), and it is the right place; what has grown around it is the number of consumers that
re-derive the address instead of asking it (`conversation.js:2231`, `:2334`, `:2734`, `:2837`, `:2852`,
`:3178`, `:3325`).

**What the single rule would be:** one function that answers "the address of session X for the page I am
running as", with the edge's mapping inside `machinePath` and nowhere else.

### R14 — MERGE — the peer tag: one writer, six places that must agree, and two readers that disagree about what it is

- Writer: `client/platform.relay.js:111-121` (`peerTag()`, a `crypto.randomUUID()` in `sessionStorage`, with
  its own alphabet check `/^[A-Za-z0-9_-]{1,128}$/`).
- Carrier 1: `relay/peer/client.ts:43-46` (`withPeerTag`, adds `PEER_TAG_PREFIX + tag`).
- Carrier 2: `relay/admission.ts:161-166` (`peerTagOffered`).
- Reader/store: `loom-hq/apps/loom-relay/object.ts:300-310` (retire the twin), `:339` (`serializeAttachment`).
- Constant: `relay/protocol.ts:1229` (`PEER_TAG_PREFIX = "loom-peer."`), and `""` as the "no tag" sentinel (`object.ts:300`).

**The drift that is already there:** `peerTagOffered` returns `found[0]` — the **whole** protocol string,
prefix included — while its twin `tokenOffered` (`relay/admission.ts:146-151`) returns
`found[0].slice(ADMISSION_PREFIX.length)`. Two readers of the same header, two ideas of what "the tag" is.
Nothing breaks today because both sides of the object's comparison come from the same function, which is
exactly the kind of agreement that a third reader would break.

**What the single rule would be:** one parser beside `PEER_TAG_PREFIX` that returns the bare tag or null, used
by `admission.ts`, and the object comparing bare tags.

### R15 — MERGE — "how many browsers may this device serve" is 8 in two repos, on two scopes, with two sentences

- `relay/protocol.ts:1208-1209` — `MAX_PEERS_PER_DEVICE = 8`: per **device**, enforced by the relay object
  (`object.ts:319-326`, close 1008 "this device already serves as many browsers as it can").
  **[Renamed and re-numbered 2026-10-31, commit `940b4a3`: `MAX_CLIENT_SOCKETS_PER_DEVICE = 2`, refused with
  close `4006`. What the number counts is a client SOCKET — one per tab — which is the fact the old name made
  sound like other people at the other end.]**
- `loom-hq/apps/loom-account/src/clients.ts:115` — `CLIENT_LIMIT = 8`: per **user**, enforced twice on the
  way in (`:311` exchange, `:404` renewal, both via `countLiveClients`), with the account's own sentence
  telling the person to kick one of eight phones.

Both numbers are 8 and neither knows about the other. The cases where they disagree are reachable today: one
account, two machines, four browsers each — the account says fine, the relay says the ninth on that device is
refused with a code the page turns into "the link to that machine dropped".

**What the single rule would be:** they are genuinely two facts (an account's budget, a device's sockets) —
so the fix is not one number, it is **one sentence each, and the relay's 1008 translated into the account's
words** so a person at the limit on one device is told to close a tab, not to kick a phone. That translation
is missing; the class is MERGE because today one fact's answer is being applied to the other's question.

### R16 — MERGE — "is this client live" is implemented three times, and the doc says so

`clients.ts:108-113`: "The two ask one question, `clientIsLive` below and `liveSince` in `src/lease.ts`, and
the page asks it a third time about the same rows."

- `loom-hq/apps/loom-account/src/lease.ts:70-88` — `liveSince(now)` and `clientIsLive(...)`.
- `loom-hq/apps/loom-account/src/db.ts:754-778` — `countLiveClients`, which binds `liveSince(now)` and says
  "so there is no second number to drift" (it is right about the boundary; it is a second _copy_ of the rule
  in SQL).
- `loom-hq/apps/loom-account/src/page.ts:543-572` — the page's own reading of the same rows.

**What the single rule would be:** `liveSince(now)` already is the boundary. The one change that makes the
third copy safe is that the page ask the server (it already renders the rows) rather than re-deriving.
**Marked MERGE, not DELETION,** because the SQL copy is a performance decision someone made on purpose.

### R17 — DELETION — a loom-side comment names a rewrite the edge deleted on 2026-10-21

- `relay/peer/account_origin.ts:3-8`: "the deployment that stands beside a different account REWRITES that
  line on the way out, and that rewrite is the EDGE's own (`loom-hq` `apps/loom-relay/remote.ts`
  `withAccountOrigin`, called from its `index.ts` `clientPage`) - not a function in this file."
- `loom-hq/apps/loom-relay/remote.ts` (bottom third): "WHAT LIVED HERE WAS THAT REWRITE -
  `withAccountOrigin` … BOTH ARE GONE (2026-10-21, card `t20261021-061458-4c40`) … a deployment that stands
  beside another account builds ITS bytes instead of having them rewritten on the way out".

**The premise that died:** 2026-10-21, `t20261021-061458-4c40`. The function the comment names does not
exist, in either repository, and the mechanism it describes (a serve-time rewrite) was deliberately deleted
because it could not fix a file cached `immutable` for a year.

**Why it is ranked above the push leftovers:** it is a **cross-repo citation that reads as a live
contract**. The next person who needs "where does the account origin come from" is sent to a file that
explains why they must not do what the comment says is being done. This is precisely the class `clients.ts:128`
already refuses to leave in place ("THE CITATIONS THAT USED TO SIT IN THIS PARAGRAPH ARE STALE, AND THEY ARE
NAMED HERE SO THEY ARE NOT PUT BACK").

Two sentences replace it: the build writes it (`tools/client_build.ts` `accountOriginLine`), the document
carries it, `documentAccountOrigin` reads it and throws if absent.

---

## 4. Give-ups with no sentence

### R18 — MISSING SENTENCE — a dial that throws is recorded in a probe global and nowhere else

`client/platform.relay.js:1947-1956`: `startRemote`'s whole body is inside a `try`, and the catch writes
`globalThis.__dial.threw = String(e.message)` and comments "THE SILENT KIND OF FAILURE … nothing on the page,
nothing in the log". A page whose dial constructor throws sits at `connecting…` for ever, with the reason
readable only by a person who opens devtools on that phone and types `__dial`.

**The one line:** `announce({ ok: false, why: "this page could not dial: " + message })`, which is the same
pair `stayActs` (`:1641`) uses for the other three settled failures. **Cost:** this is the state that makes a
person reload — and a reload is what the reviewer then cannot see.

### R19 — MERGE — the relay's "no device" answer is carried as prose and read by comparing prose

- `relay/protocol.ts:1457-1467` — `NO_DEVICE_CLOSE`, with its own rule stated: "AND IT HAS TO BE A CLOSE
  RATHER THAN A REFUSAL … a client must not parse prose to decide what happened."
- `relay/peer.ts:386-388` — sets `why = NO_DEVICE_CLOSE.reason` (the **sentence**).
- `client/platform.relay.js:735` — `if (status.why === NO_DEVICE_CLOSE.reason) return NO_MACHINE;`

The page parses the prose. One character changed in that sentence — a typographic fix, a translation, an
extra clause — and `leavingFor` stops matching: the absent window never opens, `readAgain` never dials, and a
machine that came back inside five seconds produces "the link to that machine dropped" instead. Silently:
there is no test that asserts the sentence is the one the peer wrote (both sides import the constant, so
they agree today, which is the same "agreement by accident" R14 has).

**What the single rule would be:** the carry the protocol already has — `status.phase === "stopped"` **and**
a `close` code on the status (`4003`), compared as a number, exactly as `relay/peer.ts:384` already compares
it one file away.

---

## 5. What tonight's push removal left behind

Commit `2754afe` ("push leaves the relay") removed `/push/key`, `/push/wake` and the notify frame. What is
still **deployed** or still **compiled**:

### R20 — DELETION — the two spikes are still deployed and still billed

`loom-hq/apps/loom-relay/`:

| Thing                                                     | Where                                                                                            | Size              |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ----------------- |
| `push_spike.ts` (class `PushSpike`)                       | whole file                                                                                       | 448 lines         |
| `push_spike_hosted.ts` (class `PushSpikeHosted`)          | whole file                                                                                       | 711 lines         |
| `push_web.ts` (VAPID signing, used only by the two above) | whole file                                                                                       | 289 lines         |
| imports + branches + exports                              | `index.ts:46`, `:54-56`, `:72`, `:77`, `:354-361`, `:364-370`                                    | 2 blocks          |
| bindings                                                  | `wrangler.toml:71-73`, `:84-86`                                                                  | 2 Durable Objects |
| routes                                                    | `wrangler.toml:234-236` (`/push-test/*`), `:250` (`/push-spike/*`), `:254` (`/push-spike-view/`) | 3                 |
| assets                                                    | `assets/push-test/`, `assets/push-spike/`                                                        | 2 trees           |

**1 448 lines and two live Durable Objects** for an experiment whose product half was deleted tonight.

**The one thing that CANNOT be deleted, and it is the reason this is a list and not a patch:**
`wrangler.toml:257-268`'s `[[migrations]]` tags **v2** and **v3** must stay. Both files say it themselves —
"a migration that has run is history, and history is not edited" — and deleting a tag the account has applied
is a deploy failure, not a cleanup. So four lines of `wrangler.toml` outlive the classes they created, and
the deletion must be: bindings, routes, `run_worker_first` entries, exports and files — **not** the
migrations.

### R21 — DELETION — the notify frame has a writer, a reader and a test, and no production caller

- `relay/protocol.ts:1358` `encodeNotifyFrame` — called only from `relay/dial_out.ts:440`.
- `relay/protocol.ts:1371` `decodeNotifyFrame` — called **only from tests** (`tests/relay_protocol_test.ts:955`,
  `:960`, `:1002`, `:1016`, `:1019`). Not even `relay/peer.ts`'s `notice()` (`:445`) uses it.
- `relay/dial_out.ts:428-441` `DialOut.notify` — called only from `loombot/relay.ts:390`.
- `loombot/relay.ts:116-119` `RelayHandle.notify` — the interface member and the wiring.
- `loombot/serve.ts:879` `notify: (ask) => relay?.notify(ask) ?? false`.
- `loombot/routes.ts:423` `readonly notify?: (ask: Decision) => boolean;` and `:441` `notify: () => false`.
  **Searched for `opts.notify`, `notify?.(` and `.notify(` across `loombot/` and `tests/`: the only two hits are
  the definitions above.** `notifyTick` (`:984-989`) says why in one line: "THE HOSTED PATH IS A NO-OP".
- `tests/loombot_notify_wiring_test.ts:66-69` keeps `notify: () => true` on the shape with a comment
  acknowledging nothing asks it ("It stays because `RelayHandle` is the link's own shape").

**So: five files, one interface member, one option, one test fixture and one ~80-line protocol suite
(`tests/relay_protocol_test.ts:940-1020`, including a `LEGACY_NOTIFY_FRAME` decoder at `:1016`) all describe a
frame nothing in production writes and nothing in production reads.** This is the file-viewer shape exactly:
a whole layer kept for a premise ("the machine tells the relay, the relay wakes the phone") that died tonight.

**What must NOT go with it:** `loombot/notify.ts`, `loombot/push.ts`, `loombot/push_api.ts`, `loombot/push_spike.ts`.
The machine's **own** key still signs its own pushes (`routes.ts:989` `pushStore.enabled`, `:1009-1034`
`pushTo`), and `/apis/push/key` is live (`push_api.ts:30`, called from `client/panel.js:4232`). The removal
was of the _relay's_ half only.

### R22 — DELETION — `assets/push-spike/index.html` reads a `/push/key` that now 404s

- `loom-hq/apps/loom-relay/assets/push-spike/index.html:108` —
  `fetch("/push/key", { cache: "no-store" })`, and `:117` prints "could not read /push/key: …".
- `index.ts:371-374` — the comment that says `/push/key` is gone and now falls to the ordinary 404.

So the hosted spike's own page is the one page on the origin that **cannot** work any more, and it is served
by a branch that answers before every other branch (`index.ts:364`). It is the single clearest "delete this
today" in the document, and it is 1 page + 2 routes.

### R23 — DELETION — `tests/notify_no_heartbeat_test.ts` is **not** a push leftover (a correction to the card)

The card lists it among tonight's leftovers. It is not: it guards the **page-visibility heartbeat** deleted on
2026-10-28 (`t20261028-041748-2963`), which is a different mechanism, and it is still live and still worth
its lines (`loombot/notify.ts` must not grow a `QUIET_TTL_MS` back; `client/conversation.js` must keep its
report event-driven).

**The one dead line inside it:** `tests/notify_no_heartbeat_test.ts:36-41` puts `client/platform.relay.js` in
`PAGE_SOURCES`, and then asserts it contains none of `NOTIFY_BEAT_MS`, `visibleBeat`, `reportVisibility`,
`type: "visible"`. Those names only ever existed in `conversation.js` and `panel.js`; the relay page never
reported visibility to anyone (it cannot — it has no session socket to loombot). One filename removed from a
four-item list.

---

## 6. What costs only a reader

### R24 — DELETION — the prose that outlives the code

- `client/platform.relay.js` — 1 371 comment lines of 2 500 (54 %).
- `client/conversation.js` — 1 696 of 3 370 (50 %).
- `relay/protocol.ts:1301-1386` — ~85 lines of doc block around `encodeNotifyFrame`/`decodeNotifyFrame`, the
  pair R21 deletes.
- `relay/protocol.ts:1386` — "before it reaches a notification a person reads or a push a phone is woken by",
  in a file whose push left tonight.
- `relay/dial_out.ts:428-441` — a 14-line doc block around a method with no caller (R21).

The prose is not the problem; the _prose without its subject_ is. **The rule for the deletions in this
document: each one takes its paragraph with it**, because that is the only way the ratio moves.

### R25 — DELETION — two datasets with no reader

- `relay/peer/mutations.json` (5 071 B) and `relay/peer/mutations-log.json` (5 875 B). Searched the tree for
  `mutations` excluding the two files: the only hits are two _library-entry names_ in `tools/library_plan.ts`.
  No runner, no test, no script reads them.
- `relay/worker/` — an empty directory.

Trivial, and listed only so the reader can see that this document counts things at every size.

---

## 7. What is NOT a finding (with the count that says so)

- **`loombot/push.ts` (≈350), `push_api.ts`, `push_spike.ts` (≈900)** — reachable from `routes.ts:960` and
  `:2094`, and the self-hosted push still fires (`:1009-1034`). **3 files, ~1 400 lines, all alive.**
- **`relay/peer/dev_check.ts` (527 lines)** — a dev rig, deliberately type-checked (`tools/check_tree.ts:45`,
  `tests/check_tree_test.ts:5`). Not tests, not dead.
- **`renewing()` (`client/platform.relay.js:418-420`)** — always `false`, and correct: it is the platform
  seam's answer that _this_ home has no renewal in flight, and `client/platform.js` answers the same name.
- **`client/panel.js:4232` (`POST /apis/push/key`)** — the machine's own key, live (see R21).
- **`wrangler.toml` `[[migrations]]` v2/v3** — see R20; deleting them is a deploy failure.
- **`client/conversation.js`'s 1 s → 15 s reconnect** — five machines on one page is too many (R5), but this
  one is a _different socket_ with a different failure, and folding it in would be one rule for two facts.

---

## 8. The three symptoms, end to end

### 8.1 "no answer from the machine … Enter sends it again", then the message arrives twice

The chain, with every clock on it:

| Hop                     | Clock                          | Owner                           | If it expires                   |
| ----------------------- | ------------------------------ | ------------------------------- | ------------------------------- |
| Enter → frame           | none (same tick)               | `conversation.js:3002-3018`     | —                               |
| uploads, if any         | `UPLOAD_TIMEOUT_MS` 15 000     | `conversation.js:2050`          | "not sent: …"                   |
| frame out → ack         | `SEND_TIMEOUT_MS` 4 000        | `conversation.js:2151`          | nothing is said                 |
| the probe               | `LINK_PING_MS` 4 000           | `platform.relay.js:925`/`:1436` | link judged dead                |
| the repair              | 3 dials over ~6 000            | `platform.relay.js:192-273`     | "the relay refused this page …" |
| the second wait         | `SEND_RETRY_MS` 11 000         | `conversation.js:2158`          | "no answer from the machine …"  |
| the handshake behind it | `HANDSHAKE_DEADLINE_MS` 10 000 | `platform.relay.js:1622`        | the same refusal sentence       |

Worst case to the sentence: **19 000 ms** (4 000 + 4 000 + 11 000) — R4. Then the person presses Enter, and
there are three independent ways to get two copies, all of which end in the same place:

1. **The ack was lost, the frame was delivered.** `retryTheSend` re-sends the same message **under the same
   id** (`conversation.js:2219`), and `loombot/routes.ts:2890` reads that id only to echo it. Two turns. — R1.
2. **The frame never left.** `giveUpOnSend` says "still in the box" without clearing `pending`, the next
   `onOpen` flushes it (`:1834`), and the person's new Enter carries a **new** id. Two turns, two ids. — R2.
3. **The socket died with the frame on it.** `onClose` drops `sending` (`:1768-1769`) and hands the words
   back; the first copy is already in the machine's queue and the next Enter is a new id. — R3.

**Where the single rule belongs:** in `loombot/routes.ts:2883`'s send handler, not on the page. The page cannot
know whether a frame arrived, a reload forgets anything the page remembers, and the page has three
recovery rules already. One small table of recently handled ids per session, replaying the `sent` entry and
delivering nothing, makes all three paths above harmless — and makes `retryTheSend`'s same-id design (which is
right) actually safe.

**Why the id is the right key and not the text:** `conversation.js:2065` already treats "the same id" as
identity and falls back to the words only for an old daemon. The wire already carries it. Nothing new is
needed on the wire; only the machine's attention.

### 8.2 "the relay refused this page; reload to rejoin the session"

**What refusal is it?** There are two, and the sentence covers both:

- **A real relay refusal**: `loom-hq/apps/loom-relay/index.ts:64`'s `403 this phone has no client lease for
  this device`, before the 101. The page cannot read it — a refused WebSocket handshake has no body a browser
  will show (`platform.relay.js:1884-1886` says so), so the page **infers** it from its own credential.
- **No refusal at all**: `handshakeExpired()` (`:1622`), the page's own 10-second clock, which fires on a
  deploy that replaced the Worker mid-handshake, on a phone that locked in the middle of one, and on a link
  that was merely slow.

**Is the sentence true?** In the second case, no — nothing refused anything; the page gave up. In the first
case, something refused but not verifiably with these words. The **advice is true in both**: a reload dials
again with the same lease and rejoins, which is why this has survived. What the person is not told is which
of the two happened, and that a reload costs nothing else. — R10, R11.

### 8.3 Three disconnects in twenty minutes, each `code=0 reason=""`

- `0` is not a code any close frame carries (RFC 6455 leaves it unassigned), and **this tree cannot emit it**:
  `relay/peer_ws.ts:659` finishes an abnormal end with 1006, and the relay object closes with 1000 / 1008 /
  4002 / 4003 only (`object.ts:121-131`, `:429`).
- **Nothing in the tree treats it as an application close.** Three branches on a close code exist client-side
  (`relay/peer.ts:384` 4003, `:393` 4002, `client/conversation.js:1774` 4404) and none is 0. The dial path
  needs no change, as the card says.
- What _does_ happen: `relay/peer.ts:401` counts it as a failure, which the backoff forgives if the link had
  been up ≥ 60 000 ms (`protocol.ts:1477`, `:1583-1592`) — so three deploys over twenty minutes of a
  long-lived link cost nothing but the redial, and two inside one minute cost one doubling.
- What is missing is the sentence (`relay/peer.ts:404-407` builds `socket closed: code=0 reason=""`, and
  `platform.relay.js:1872` replaces it with "the link to that machine dropped"). — R9.

---

## 9. What I could not prove, and the instrument that would settle it

1. **Which layer reports `code=0`.** No code in either repository emits it, so it is the runtime under the
   socket. _Instrument:_ `globalThis.__peer.why` on the live page (`platform.relay.js:1793`) captured at the
   moment of a disconnect, plus the edge's own log — `say.ts` `note()` already carries close codes, and
   `object.ts:310` already logs "browser twin retired", so a `webSocketClose` line naming the code is one
   line in an existing shape.
2. **Whether the three disconnects were deploys.** _Instrument:_ `wrangler deployments list` timestamps
   against the times in `__peer.why` / `__dial`. Both are already recorded; nobody has put them side by side.
3. **Which of R1's three duplicate routes produced the owner's two copies.** _Instrument:_ the repeat-`rid`
   counter at `loombot/routes.ts:2890` (one line), or a transcript query for two user messages with the same
   text inside 20 s. R2's route would show **two different ids**; R1's would show **one id twice**.
4. **Whether 75 000 ms (`peer/client.ts:165`) has ever mattered.** _Instrument:_ `__peer.why` reading
   `code=…` ~75 s after a silence, which would mean the client concluded before the wire did. Not observed
   on the phone reports.

---

## 10. The order I would delete in

The card asks for the inventory first and deletions one at a time, each with a green gate and a measured
before/after. This is the order, chosen by user cost and by what unblocks the rest:

1. **R1 — the dedupe in `loombot`.** Not a deletion; the one addition in this document, and the only one that
   stops a person reading a message twice. Measure: duplicates per session before and after, from the counter
   in R4. Everything in §1 is harmless once this exists.
2. **R10 + R11 — the refusal sentence splits.** Measure: how often the two reasons occur, from the `why=`
   reason word already carried in the account page's address (`platform.relay.js:1129`, `:666`).
3. **R20 + R22 — the two spikes.** Nothing user-facing depends on either; the gate is a deploy that keeps
   `[[migrations]]` v2/v3 and drops two bindings, three routes and 1 448 lines. Measure: `wrangler tail`
   showing no `/push-test/*` or `/push-spike/*` request for a week before, which is the honest precondition.
4. **R21 — the notify frame's five files.** Gate: the ~80-line protocol suite goes with it, and
   `tests/loombot_notify_wiring_test.ts:66-69`'s fixture line goes back to a hole in the shape (which is what
   the comment says it is avoiding — worth one sentence in the commit).
5. **R5 + R6 — the five redial machines, collapsed to one supervisor.** This is the biggest reader win and the
   riskiest change, which is why it is last: it should follow R1 so that a mistake in it cannot also lose a
   message.

**R2, R3, R7, R8, R13, R14, R19, R24, R25** are each small and independent; none of them needs its own
deploy, and any of them can go first if a later card wants a warm-up.

---

_Written 2026-10-28 on branch `relay-review`, worktree `/Users/xxie/Workspace/loom-worktrees/relay-review`.
Nothing outside this file was changed. Line numbers are this branch's parent (`64267dc`, main)._
