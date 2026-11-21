# The relay, as it is: four questions and the answers this code gives

Written 2026-10-28, after a night in which the relay was suspected of three faults and had one
(a Durable Object advertising a device socket whose far end had gone). It describes WHAT IS, not what
should be. Where this document and the code disagree, the code is right and this file is a bug.

## 0. The pieces

| piece               | where                                  | what it is                                                                             |
| ------------------- | -------------------------------------- | -------------------------------------------------------------------------------------- |
| the account service | `loombot.ai` (`apps/loom-account`)     | identity, devices, pairing, subscriptions. Owns the D1. Signs leases.                  |
| the relay           | `relay.loombot.ai` (`apps/loom-relay`) | one Worker for routing + one Durable Object per device for sockets. Holds no database. |
| the machine         | `loombot` on the person's computer     | serves the local page, runs agents, dials OUT to the relay                             |
| the client page     | `relay.loombot.ai/client/` today       | the panel, in a browser or an installed web app                                        |

Nothing in the relay can be reached by a person as a page except `/client/` (the panel) and its assets.
The two sockets are the whole data plane.

## 1. What the relay is responsible for, and what it refuses to be

**It does exactly four things.**

1. **Accept a machine's socket** at `/d/<device>/device`, after the Worker has verified a lease.
2. **Accept a browser's socket** at `/client/ws`, up to `MAX_CLIENT_SOCKETS_PER_DEVICE` (**3**) per device
   (commit `940b4a3`, 2026-10-31) — one number, read both by the refusal (close `4006`, section 3) and by the
   account page's own count, so the ceiling is not written twice. What it counts is a client SOCKET, one per
   tab, and not a person or a device.
3. **Carry bytes between them**, tagging every message with the peer it belongs to and untagging it on
   the way out (`relay/protocol.ts` `tagMessage`/`untagMessage`). The relay never parses a payload.
4. **Say who is present**: `join`/`leave` control frames to the machine, `presence` to the account.

**It refuses, on purpose:**

- to store a routing table (the sockets ARE the state — that is what keeps it hibernating and cheap)
- to answer a cross-device question in one call: one object per device means "which of my machines are
  there" is one call PER DEVICE, so the only global place (the account) asks only where the answer could be
  yes, and never mirrors who is connected
- to hold a copy of the wire format (the client's protocol module is compiled into it, one source)
- to decide anything about a person (it has no user, only a device id and a lease)
- to be needed for the local page: `127.0.0.1:7777` works with the relay switched off

## 2. Identity and credentials: who knows what, and for how long

```
person ──signs in──> account (cookie: loom_acct, host-only on loombot.ai)
machine ──device code──> account (pairs) ──> device id + a long-lived device key in <workdir>/.loom/relay.json
account ──signs a LEASE (Ed25519)──> the machine presents it when it dials the relay
relay ──verifies the lease with the account's public key──> admits the socket, learns the ACCOUNT id
```

Three subjects, THREE SECRETS OF TWO KINDS - and the distinction is the whole of this section:

| subject     | the long-lived secret that proves "this is me" | what it presents on a connection                                        |
| ----------- | ---------------------------------------------- | ----------------------------------------------------------------------- |
| the person  | the `loom_acct` cookie                         | nothing: it does not dial, it signs                                     |
| the machine | the device key in `<workdir>/.loom/relay.json` | a DEVICE lease, signed by the account, time-limited                     |
| the browser | none at all                                    | a CLIENT lease, signed by the account, for one device and one client id |

**A device id is not a credential** - it is in the URL (`/d/<device>/device`) and anybody can read it. What
proves "this machine" is the key; what the relay verifies is the lease the account signed for it.

AND BOTH THE MACHINE AND THE BROWSER PRESENT A LEASE - one signing key, two kinds of lease ("account A
owns device B" and "account A, device B, client C"). That is why the relay's verification is ONE piece of
code and why the relay can be small: it never asks WHO is calling, only whether the account vouched for the
claim, and for which ids.

THE CREDENTIAL MODEL AS IT IS NOW (2026-10-31, commit `0da00bc`, card `t20261031-194335-9947`): **the lease is
the BROWSER's**, held in `localStorage` under one key per device (`loom.client.lease:<device>` in
`client/platform.relay.js`, and `relay/peer/credential.ts` `credentialKeyFor` keeps that shape for the client
that predates it), bounded by its own `exp`. Two tabs on ONE machine share one lease - which is what "an
authorisation for the browser" means - and two tabs on two machines never read each other's. **The device id is
in the PATH and in NO STORE**: `/d/<device>/` (and `/d/<device>/s/<id>`) is how a tab knows which machine it is
for (`relay/peer/credential.ts` `deviceFromPanelPath`, read by `platform.relay.js` `deviceHeld`), and the two
keys that used to answer that question are deleted. The measurement behind it is the owner's own morning: a
browser discarded a sleeping tab's `sessionStorage` and, with it, the lease AND the device id beside it, so the
page could not even ask for a new one and said "no lease in this tab and no ticket on its address" over an
address that had been working for hours. What this does not change is WHY THE LEASE EXISTS AT ALL: `loom_acct` is
host-only on `loombot.ai`, so a WebSocket handshake to `relay.loombot.ai` does not carry the person's session,
and widening it to `.loombot.ai` would hand the cookie to every subdomain and let the relay act as the person.

THE THREE TTLs, AS THEY ARE (`apps/loom-account/src/lease.ts`), and they are NOT to be shortened to look
tidy: `CLIENT_LEASE_MS` **15 minutes**, `DEVICE_LEASE_MS` **24 hours**, `TICKET_TTL_MS` 5 minutes. The
browser's is already short enough that stealing one is not worth it; the machine's is long ON PURPOSE - a
machine offline for a day must still be able to dial when it comes back, and its renewal needs the account,
so a short device lease would turn "the account was down" into "this machine cannot reach the relay".
The price is that a revoked machine keeps relaying for up to 24 hours, and that is the accepted trade.

THE DEVICE KEY IS A FILE WITH MODE 0600 (measured 2026-10-28 on both a real workdir and a test one): it is
the machine, so a copy of that file is a copy of the machine, and the permission is what makes a shared
account on one computer not immediately fatal.

So a bearer proof scoped to one device must cross the origin boundary; that is the lease, and no same-origin
change removes it — and the panel stays on the relay's origin (section 6), so a renewal is still a cross-origin
call to the account (`relay/peer/credential.ts` `renewCredential` -> `POST /client/lease`, sent with the
browser's cookie, which is the one thing a kicked client cannot do). THE LEASE IS THEREFORE MINUTES AND NOT A
DAY: `CLIENT_LEASE_MS` is 15 minutes, and the window in which a stolen client lease is worth stealing is exactly
its TTL (see the Origin rule below, and the revocation question above). That number is the account's; what the
page adds is an `exp` check, so a lease past its own deadline reads as no lease at all.

BOUND TO AN ORIGIN SINCE 2026-10-28 (relay `d2d6efef`): the relay requires the handshake's `Origin` header on CLIENT dials and refuses a foreign one with the same bytes as every other client refusal (`origin.ts`, `CLIENT_ORIGINS`). This paragraph used to begin "what is not bound, yet".
A CLIENT LEASE STOLEN BY A PAGE CAN BE USED FROM THAT PAGE. "Bound to an origin" cannot mean "it lives in
`localStorage`" - storage isolation only says another origin cannot READ it, not that it cannot be USED.
The binding has to be a server rule: the browser always sends `Origin` on a WebSocket handshake and page
JavaScript cannot forge it, so requiring `https://relay.loombot.ai` (and later `https://loombot.ai`) stops
a hostile page - it does not stop curl, and the complete answer stays short TTL + revocation + the device
binding. Card `t20261029-origin`.

- **The relay never sees the person's session.** It gets an account id and a device id, both from the
  lease and the URL, and nothing else. That is why the cookie is never widened to subdomains: the
  relay has no business reading it.
- **A browser's credential is per device and per client id**, minted by the account (`POST /client/ticket` for
  an exchange, `POST /client/lease` to renew) and held in the browser's `localStorage` under the device's key
  (commit `0da00bc`). A credential is what a dial carries; the relay refuses a dial whose lease does not match
  the device in the path.
- **The ticket is `?t=`, one-time, five minutes, and stripped in the same turn it is read**
  (`client/platform.relay.js` `stripTicket`, before the exchange is even awaited). What it is for NOW is
  narrow: a page that holds nothing but its address — a bookmark, or a link the account page minted
  (`/d/<device>/?t=`) — spends it for its first lease. A page already holding a lease never needs one, and a
  page holding nothing but a device in its path MINTS instead (`relay/peer/credential.ts` `mintTicket` ->
  `POST /devices/<id>/use`, the same handler the account page's Connect button posts to), which is what makes a
  browser whose storage was cleared need no Connect press at all.
- **The limits are TWO FACTS, and neither is a lease count.** Three MACHINES per account (the owner set four on
  2026-10-31 and three on 2026-11-08) and THREE client sockets per device (`MAX_CLIENT_SOCKETS_PER_DEVICE`,
  refused with `4006`); the
  lease is not the thing anybody wants to stop — a TAB is — so the account page's action is DISCONNECT a socket
  (`4007`) rather than revoke a credential. That is why the old "one rule kept in step across two
  repositories" sentence is gone: the number that matters is the socket's, and it lives in the transport.
- **A cross-device question is only ever for DISPLAY.** One object per device means "is this machine
  there" is one call, and "which of my machines are there" is one call PER DEVICE - there is no global
  place to ask. So the account asks only where the answer could be yes, and NEVER keeps a mirror of who
  is connected: a mirror is a second source of truth, it drifts, and every join and leave would write to
  storage. The four-device cap is what keeps the fan-out bounded (worst case four calls for a list read).

## 3. The protocol between the two sockets

One tape per device object, frames tagged by peer.

| direction              | what crosses                                                    |
| ---------------------- | --------------------------------------------------------------- |
| machine → browser      | the machine's own wire (hello, patches, session frames), tagged |
| browser → machine      | the page's frames (send, asks), tagged                          |
| relay → machine (text) | `join`, `leave`, `bye`, `ping` (the question: §4)               |
| machine → relay (text) | `ping`, `pong`, and the intent (`{"peer":"notify",…}`)          |
| browser → relay (text) | `ping`, so the page can ask "are you a link?"                   |
| relay → browser (text) | `{"peer":"joined"}`: the machine answered this page's join      |

**AND THE TWO TRANSPORT TYPES ARE TWO CHANNELS, on both sockets (an invariant, 2026-10-29).** TEXT is the
relay's own channel — `ping`/`pong`, the peer controls, and the one frame the relay sends a browser — and
BINARY is a tagged payload (`tagMessage`: four bytes of browser id, then bytes the relay does not read). It is
not a convention to be polite about: it is the whole reason the relay can forward a message without parsing
one. A text frame is a frame the relay is allowed to READ, so a payload that arrives as text can only be
parsed (a promise broken) or forwarded as this channel's vocabulary (a page able to write `{"peer":"leave"}`
and speak to the machine as the relay). That rule was a `return` in the middle of a function until 2026-10-29; it is
checked now on both sockets, and a frame that breaks it is refused with ONE log line naming the refusal by
code and the socket it came from — never a byte of what arrived (`refused TEXT_NOT_CONTROL from the client
socket: not a known control frame`), the same shape the `PEER_TAG_*` refusals already use.

**The machine speaks first.** A browser's socket is accepted and then waits: the relay introduces it
to the machine, the machine sends a hello for that peer, and only then does the page have a session.
That is why a browser that receives nothing is not necessarily broken — it is waiting, and the wait is
the RELAY's to end (see "one clock" below): the page has no clock of its own on it any more.

**Close codes are the relay's vocabulary, and they mean things:**

| code                                    | meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `4004` `DEVICE_REPLACED_CLOSE`          | another connection claimed THIS SERVER'S slot (a duplicate of the same server, or a re-dial that won a race). The displaced socket is told, and **the machine waits its backoff and dials again** — the park that used to stand here is deleted (2026-11-10, card t20261110-214539-c416): a server's identity is its key PLUS its port, so two loombots on one machine are two slots that never evict each other. **The code is the whole message** and the sentence beside it is for a person reading a log: nothing compares it (2026-10-29). |
| `4002` `DEVICE_GONE_CLOSE`              | the machine went away; its browsers are retired, and each is told to dial again at once                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `4003` `NO_DEVICE_CLOSE`                | no live machine for this credential — a page that arrives with NO DEVICE AT ALL is told this, and since 2026-10-29 nothing else is (see `4005`) below                                                                                                                                                                                                                                                                                                                                                                                           |
| `4005` `DEVICE_UNANSWERED_CLOSE`        | the machine is CONNECTED and did not answer this page's join — a live socket, an application that said nothing inside `JOIN_ANSWER_MS`. Not terminal: the machine may answer the NEXT join                                                                                                                                                                                                                                                                                                                                                      |
| `1000` "replaced by a newer connection" | a BROWSER's own older socket, retired by its own redial under the same tag. Not a machine's close, and unchanged                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `1008`                                  | this connection sent faster than the relay carries — a fact about a flood, counted here, and NOT a sentence the page says (the terminal half of it was deleted with `drop`, 2026-11-03)                                                                                                                                                                                                                                                                                                                                                         |

**AND THE TWO CLOSES THAT ARE ABOUT TABS (2026-10-31, commit `940b4a3`, card `t20261031-233723-823b`; the
count was raised to three on 2026-11-08, card `t20261108-223136-1d7c`).**
`MAX_CLIENT_SOCKETS_PER_DEVICE` is **3**, and the number is the owner's rather than a measurement. Three is what
a person actually has open: the phone in their pocket, the panel on the laptop in front of them, and one more
window on either of those two — the tab opened to watch a second conversation, or the machine's own panel beside
a client page. At two that third window was turned away; at three the socket past the line is the FOURTH tab,
which is a tab somebody forgot rather than a fourth conversation. It is TOLD instead of silently evicting one of
the three that were working: `TOO_MANY_SOCKETS_CLOSE` is **4006**, "this machine already has 3 client sockets
open; close one on your account page" — the number in that sentence IS the constant, and the two things it names
are the two a person can act on. It is a CLOSE and not a refused handshake for the reason `4003` is one: a
refused handshake reaches a browser as a socket that failed, with no status, no body and no reason, so a page
cannot word it — and what the sentence must not say is anything about the MACHINE, which is fine and may be
talking through its other three tabs.
`DISCONNECTED_CLOSE` is **4007**, "your account page disconnected this tab", and it is the act that replaced
revoking a lease: a lease is not the thing anybody wants to stop, what is open NOW is a tab.
**4006 IS REFUSED-BUT-NOT-TERMINAL AND 4007 IS TERMINAL, and the difference is who decided.** A fourth tab's
socket is stopped like a `4005`: `relay/peer.ts` stops this socket's own redial on the code and hands the fact to
the page's absent window (`client/platform.relay.js` `absentStep`, which reads the reason as `NO_ROOM`), so the
tab KEEPS ASKING on that window's slow cadence (`ABSENT_RETRY_MS`, 10 s) with the same give-up budget and the
same press — and a slot that frees brings it back WITHOUT A RELOAD, which is what a person who closes a tab on
the account page then sees. `4007` is the opposite act: somebody pressed DISCONNECT, and a page that redialled
by itself would undo that press one round trip later, so `relay/peer.ts` stops the reconnect on this code and
the page says the relay's own sentence and offers the one press that dials again.

**THE MACHINE HAS NO WORD ABOUT A BROWSER AT ALL (2026-11-03, card `t20261103-162746-54c1`).** `drop` is
deleted, and with it the one close that told a person their session was over (`1008`, "the device ended this
session"). The reason is a division of knowledge: `MAX_CLIENT_SOCKETS_PER_DEVICE` is the RELAY's count of live
sockets, and the relay refuses the fourth one truthfully with `4006`; loombot learns a peer's id only when the
introduces it, and an introduction is proof the peer is live, so a second vote from loombot could only ever be a
guess about its OWN stale memory (a lost `leave` stays in its map for the life of the link). loombot's map is now a
ROUTING CACHE with a bound of its own - `relay/dial_out.ts` `SESSION_CACHE_BOUND`, 16, evicted oldest-first, a
cache's bound and never a product limit - and NO JOIN IS EVER REFUSED. The whole close vocabulary is
`relay/protocol.ts` `CLOSE_CODES`, and exactly one entry in it is terminal: `4007`, a person's press.
**AND THE MACHINE'S PARK WAS A SENTENCE UNTIL 2026-10-29, which is the whole of the change above.** The close
was `1000` with the sentence in this table, and `relay/dial_out.ts` decided to park by comparing that sentence
character for character — so one edited word in prose nobody had thought of as an interface was an infinite
mutual eviction between two machines on one key, and `1000` also means "normal closure", which says nothing.
Measured on the two-dial rig before the change: with the sentence exactly as the relay sends it, one dial each
and the older machine parked; with the sentence ending in a full stop instead of nothing, **seven dials each in
sixty seconds** and neither parked. The park now matches `4004` alone, and the reason is never read.

**THE DEPLOY WINDOW IS CLOSED, AND IT WAS ONE DAY LONG (2026-10-29 → 2026-10-30).** For that day a replacement
could be said two ways, because a relay deploys in seconds and a machine updates when its owner restarts it: the
machine accepted `1000` + the old sentence as well as `4004` (`LEGACY_DEVICE_REPLACED_CLOSE`), and it stated
`REPLACED_CODE_CAPABILITY` ("this machine parks on a code, never on a sentence") so `object.ts` `deviceArrives`
could pick which close to send it. **Both are deleted.** There is ONE machine, its owner restarts it whenever it
is asked, and nothing is launched — so no dial can come from a build that predates the code, and the relay sends
`4004` to every device socket it replaces. THE ORDER OF A DEPLOY IS THE WHOLE RISK: a machine still running
pre-2026-10-30 code does not know `4004` and would redial into the machine that took its slot for ever, so the
machine is restarted IMMEDIATELY AFTER the relay is deployed — never left running across it.

**AND A DEPLOY IS NOT THE DISCONNECT IT IS SOMETIMES SAID TO BE (measured 2026-10-29).** Deploying this
Worker did NOT close a running machine's socket: `lsof` on that loombot showed the same local port to
`2606:4700:…:443` before and after, `npx wrangler deploy` reported one new version id, and `wrangler tail`
showed that object's message events — the machine's own beat — arriving on the NEW `scriptVersion.id` seconds
later. So the two versions do not meet for a moment at a deploy and part: an old object can be answering while
the script that replaced it is already the one handling its next event, which is the other reason the choice
above is made per handshake and stored on the socket rather than at deploy time.

The legacy pair is a **deletion waiting for a date**: it goes when no machine built before 2026-10-29 is
installed, and it is the only place in the relay where a sentence is still compared.

**ONE CLOCK, AND IT IS THE RELAY'S (decided 2026-10-29).** The page held a 10-second `HANDSHAKE_DEADLINE_MS`
of its own beside the relay's answers. Two clocks made two terminal states: a tab whose timers the browser
throttled while it was hidden came back with the deadline already expired and no socket, and nothing exited
that state - the reported bug, "a tab that was already open does not reconnect until I refresh". Each fact
that decides whether a page is connected now has ONE owner, and it is never the page guessing:

| the fact                                         | who knows it           | how it is said                                                   |
| ------------------------------------------------ | ---------------------- | ---------------------------------------------------------------- |
| there is no machine                              | the relay              | `NO_DEVICE_CLOSE` (4003)                                         |
| the machine WAS there and went away              | the relay              | `DEVICE_GONE_CLOSE`                                              |
| the machine is there but did not answer the join | the relay, and only it | `DEVICE_UNANSWERED_CLOSE` (4005), 10 s after the join            |
| the machine ANSWERED the join                    | the relay, and only it | `{"peer":"joined"}`, at once, one message before its first frame |
| THIS socket died                                 | the browser            | the socket's own `close`, and `visibilitychange` on return       |

So the page has two jobs and no deadline: redial when its socket closes, look again when it becomes
visible. A page told the device is GONE waits (the relay holds it); a page with no device at all says so
AND KEEPS ASKING — the relay's answer is a fact about now, and the only way it can change is the machine
attaching its socket again, which nobody can tell a page with no socket. The asking is a cadence
(`ABSENT_RETRY_MS`, 10 s: one dial, refused in about two) WITH A BUDGET (`ABSENT_GIVE_UP_ASKS`, ten asks, so
about a minute and fifty seconds from opening the page), and the state it ends in is stated rather than
inherited: `#status` reads `failed to connect`, the sentence stays, and it carries ONE PRESS - `retry`, which
is the same act a returning tab takes. A failure whose only exit is a reload is the bug this section is
about, so the budget's end is a press and a `visibilitychange`, never a dead end (Xiaohu, 2026-10-29). Measured 2026-10-29 on this stack: with the sentence as the end of the asking, a
machine restarted six seconds after a hidden tab came back was never found — forty seconds of "not
connected" and not one dial, which is the reported bug and why a refresh was the only cure.

**THE THIRD ROW WAS A CLAIM WITH NO CODE UNDER IT UNTIL 2026-10-29.** This table said the relay owned "the
machine is there but did not answer the join" and that it was said by "the join went out and nothing came
back" — and nothing did that. `object.ts` `tell(device, "join", peer)` wrote one control frame and forgot it,
so a page whose machine never answered sat at `connecting…` until the machine's socket had been silent for
a minute _and_ some other browser's arrival happened to look at it again. That is
exactly the state this section says a page cannot be in, and it is how a table can be right about who is
responsible and wrong about whether anything happens.

WHAT THE RELAY DOES NOW, and it is the whole of the mechanism: the join is recorded (`awaited`, browser id →
when), a timer is spent on it (`JOIN_ANSWER_MS`, 10 s, inside the machine's 30 s heartbeat and its 60 s
silence), and a machine that has said nothing about that browser by then costs that browser a
`DEVICE_UNANSWERED_CLOSE` (4005). WHAT THE PAGE SEES is a DIFFERENT SENTENCE FROM AN ABSENT MACHINE'S — "the
machine is connected but did not answer", with its own reason word (`why=not-answering`) on the account page's
address — and then its own asking, one dial every `ABSENT_RETRY_MS`, so the tab picks the machine up the moment
it starts answering, for ten asks (`ABSENT_GIVE_UP_ASKS`) and then no more until a person presses `retry` or the
tab comes back visible. THE WINDOW AND THE ASKING ARE THE ABSENT MACHINE'S, UNCHANGED (`absentStep`, `readAgain`,
the budget, the press): a page with no machine and a page whose machine is not answering are asked about on the
same cadence and given up on at the same budget, because everything except the sentence is the same fact. It is
the WORD and the SENTENCE that are new, and no mechanism is.

WHY IT COULD NOT KEEP REUSING `NO_DEVICE_CLOSE`, WHICH IT DID UNTIL 2026-10-29: the page's sentence for 4003 is
"no machine is connected", and that is a claim a person can check — the account page's row for that machine says
ONLINE, because its socket is held — so a page that says it over a machine that is right there is the same class
of lie as the frozen `connecting…` this section is about. AND THE PAGE'S VOCABULARY IS THE RELAY'S CODES: one it
has never heard of is a close it cannot word (`closeStep` says a sentence only for `1008`, and `leavingFor` knows
two answers), so a new FACT needs a new CODE rather than new prose under an old one — the lesson of the machine's
park below, arrived at from the other side.

AND WHAT AN OLD PAGE DOES WITH 4005, WHICH IS THE DEPLOY WINDOW AND CANNOT BE AVOIDED: nothing terminal, and that
is measured rather than hoped (2026-10-29, main's own bytes driven through `tests/fixtures/relay_peer_fakes.ts`: a
4005 close leaves the OLD peer at `phase=waiting` with `failures=1` and its log line on `why`, and the OLD page
answers `leavingFor` null, `closeStep` "nothing" and `absentStep` "nothing"). So an old tab opens no window, says
no sentence, and its own reconnect redials on the backoff ladder — it keeps asking, which is the property that
matters, and it ends in neither a dead end nor a false sentence. A tab reloaded after the deploy has the new
bundle and the new sentence; nothing is negotiated, because this code only ever travels relay → page.

WHAT IS NOT DONE TO THE MACHINE: nothing. A machine that missed one join may answer the next, and its own silence
is the QUESTION's business now (`presence()` below), not this deadline's.

THE LIMIT, stated so that nobody reads that as a guarantee: the record is the object's memory, and what keeps
it alive for its ten seconds is the deadline's own timer. A hibernation inside the window loses the record,
and the page then keeps the behaviour it had before the check existed — no sentence, and no false one.

**AND THE POSITIVE HALF, which is the same bookkeeping read out loud (2026-10-29).** The deadline above answers
"the machine never answered"; nothing answered "the machine answered" until the machine's PAYLOAD arrived, and
a payload is the wrong evidence for a state: the page has to hand it to a session that may refuse it (a machine
that re-paired, a nonce this page has already seen), so a page whose machine had answered and whose hello it
could not use concluded that the LINK was bad. Until then `connecting…` was the phase of a live machine and of
no machine at once — the same ambiguity `absentStep` was already carrying for `handshaking`. So when the object
stops waiting for a join — the machine's first frame for that peer, whatever it says, or the machine refusing
that peer — the browser is sent `{"peer":"joined"}` (`relay/protocol.ts` `encodePeerAck`).

WHAT IT IS AND IS NOT. It is the relay's OWN frame, generated from its own record and forwarded to nobody, so
the tape stays opaque: the relay still reads a tag and nothing after it. It is named in the vocabulary the two
sockets already share and in the PAST tense on purpose — `decodePeerControl` returns `null` for `joined`, so a
`joined` that ever arrived on a DEVICE socket would be refused as an unknown control frame rather than acted on
as a `join`. ON THE PAGE it moves the phase to `joined` (`relay/peer.ts`): connected, because a machine answered,
and NOT `ready`, because nothing may be sealed on a link whose key is not made — `whenReady` still waits for the
hello, and a send queued in that window goes back in the queue rather than failing.

THE ORDER IS NOT PART OF IT, and the page is written that way. The ack and the machine's first frame are two
messages to the same browser and this relay writes the ack first, but a page that required that order would
break the day the relay stated the fact a moment later — so EITHER is taken as the answer, ONCE, and the second
one cannot fire the same state change again (`markAnswered`, and `linkUpStep` on the page: one announcement per
connection, `joined` and `ready` are not two).

AND AN OLD RELAY SENDS NOTHING, WHICH IS WHY NOTHING IS NEGOTIATED FOR IT AND NO CAPABILITY WAS ADDED. A
machine's first frame already IS the answer — that is what `JOIN_ANSWER_MS` stops waiting for — so the ack is an
ACCELERATOR of a fact the old path delivers rather than a second path, and every combination of the two ends
produces one state, once. What it costs is ONE outbound message per JOIN (not per frame, and bounded by
`MAX_JOINS_PER_MINUTE`), which is the one exception to `object.ts` property 4 and is written there.

## 4. Who decides "alive", and from what evidence

This is where every fault of 2026-10-28 lived, so it is written as a list of EVIDENCE, strongest first.

1. **A frame from the far end, recently — REPLACED BY A QUESTION (2026-11-04, card
   t20261104-064308-d5a4).** This entry used to describe `liveDevices()`: a stamp written on the device
   socket's attachment on accept and on every message, and `SILENT_DEVICE_MS = HEARTBEAT_MS * 2` (60 s)
   deciding a machine silent for two beats was gone. IT WORKED ONLY BECAUSE THE MACHINE BEAT EVERY 30 s FOR
   EVER, whether or not any browser was attached — 5,760 frames a day per machine and one object wake per
   beat, spent so a green dot would already be fresh if somebody happened to look. The owner's rule
   (2026-11-01: "哪怕这样机器也不需要beat，只是账户页面开着的时候beat对吗？") says the beat is a question asked while
   somebody is looking, so the machine now sends nothing on a clock (`relay/dial_out.ts` `tick()`: no browser
   session, no frames) and the filter went with the beat — a clock that reads a beat nobody sends ages out
   every quiet machine, the healthy one included, and refuses every browser after it.

   WHAT REPLACED IT IS THE QUESTION, ASKED WHEN SOMEBODY NEEDS THE ANSWER. `presence()` writes `LINK_PING` on
   the device socket and waits `PRESENCE_ASK_MS` (800 ms) for the answer, which is the wire's existing
   `LINK_PONG` — no new vocabulary, and `relay/dial_out.ts` `text()` answers it now. The account gets TWO
   booleans, `{asked, live}`: `asked && live` is a machine that answered about itself just now,
   `asked && !live` is this object holding no socket for it, and `!asked` is NOBODY ANSWERING — the third
   answer, drawn as "could not ask" and never as offline-and-therefore-fine.

   **AND THE MEASUREMENT IS PULLED, NOT PUSHED** — still a fact about the code with a consequence a reader
   must know. The question is asked only from an arrival: a page render (`src/presence.ts`), or the Connect
   press with `?fresh=1` (which bypasses the object's `PRESENCE_CACHE_MS`). A machine that dies while nobody
   is asking is noticed at the next question and not before — the card's own accepted cost, and why a person
   pressing Connect gets a refusal in words rather than a ticket for a machine nobody can reach. Silence is
   not an event, so a machine's own quiet cannot wake the object; with no page open there is nothing to wake
   it for.
2. **A close frame with a code.** The far end saying it left. Distinguishable from a drop.
3. **`readyState === OPEN`.** An answer about THIS end only. It can be true for ever while the socket
   is a corpse. It is not evidence of life, and the bug of 2026-10-28 was to treat it as such. It is now
   the one thing this object records about a device: no stamp, no filter, no clock.
4. **`ping`/`pong` answered by the runtime** (`setWebSocketAutoResponse`). The DO does NOT wake for it, so it
   proves the relay is alive and says nothing about the machine. **The object answers a machine's beat itself
   now for exactly this reason** — a runtime-answered ping is not a word the object hears — and the same
   reason makes the object's OWN question readable: the machine's `pong` has to arrive at `webSocketMessage`
   for `presence()` to have an answer at all.
5. **The account's `online`/`reach`.** The relay's presence answer, restated, and since 2026-11-04 that
   answer is the machine's own rather than a socket's: `reach=live` means the machine answered a ping at that
   render, and `reach=unanswered` is the third answer — nobody answered, so nothing may be claimed about the
   machine.
   stopped talking still holds one, so the green dot can lie until the silence filter catches up.

The page's liveness rules are the client's own, and after 2026-10-28 there is ONE predicate, ONE clock
and ONE budget for a dial (`client/platform.relay.js`, `docs/relay-one-predicate-2026-10-28.md`).

## 5. What the relay does that is not a socket — and the notification gate it is meant to be

The service worker at the relay's origin carries an **app's** fetches over the page's tunnel: `GET
/d/<device>/a/<session>/app/<name>/…` and `POST …/__event` become frames on the browser's socket and
are answered by the machine. An app is fetch-first and has no socket of its own; this is its only
transport. That is why the SW stays on the relay's origin after push leaves.

**AND A NOTIFICATION IS DELIVERED BY THE DEVICE'S OWN OBJECT — BUILT 2026-11-01, GATE DELETED 2026-11-10 (cards
t20261101-035251-6387, t20261110-051705-1fd2).** The chain is `loombot -> DO -> account -> web push`. A decided state
goes up the machine's own socket as ONE `{"peer":"state",…}` frame (`relay/protocol.ts` `encodeStateFrame`,
`relay/dial_out.ts` `sayState`, sent by `routes.ts` `sendState`). The machine puts `notify` on it when a person
should be told (`loombot/state.ts` `bannerWords`: `idle` and `parked` only, and only out of `busy` - a banner
is a turn that FINISHED, so a first observation and a session being opened carry none, 2026-11-12). AND `notify` IS
TWO STRINGS SINCE 2026-11-12, `{"title":…,"body":…}` - the session's name and the sentence for the state - because
the edge may not read the state word to choose one (contract rule `notify-path-reads-no-state-words`) and used to
print a single constant, so a `parked` banner said "A turn finished". The object forwards those bytes to
every page attached to the device and hands the SAME bytes to the account over its own `[[services]]` binding, to
`POST /push/deliver`, and the account signs and sends the web push: the title and the body as it received them.

**THERE IS NO GATE ON SOCKETS ANY MORE, AND THE REASON IS ONE FACT ABOUT A WEBSOCKET.** A `send` is
fire-and-forget: the edge knows a socket was OPEN, never that bytes arrived or that anybody read them. So "who is
looking" had two truthful sources — a per-message acknowledgement, which cost one relay round trip per message per
visible page (about fifty a turn), or the SERVICE WORKER on the panel's own origin, which is the same object that
decides whether to show a banner and costs nothing. The first is deleted and nothing replaced it: the page says
nothing about what it has seen, and the relay hands over every frame the machine put `notify` on. The trade, the
owner's: a phone banners while a laptop is showing the same session (`不要跨设备静音` — an ack from one device must
not silence another, and now it cannot silence anything).

BOTH COSTS ARE WRITTEN WHERE THEY ARE PAID, rather than discovered later. THE SENDER IS THE MACHINE, so a machine
that dies immediately after parking delivers nothing (`routes.ts` `sendState` names that, and names the alternative
that was rejected — the object inferring a state from the frames it carries — with its reason). AND THE OBJECT
CANNOT TELL WHICH CONVERSATION a person is looking at, because it may not learn one: it reads `notify.title`,
`notify.body` and the session id as opaque strings and hands the frame on byte for byte, which is what buys a relay
that still cannot read a conversation.

## 6. Not settled

The three questions that used to be here are DECIDED, and each moved to the section that carries it:

- **Where the panel lives - DECIDED, AND THEN UNDECIDED (2026-10-29).** It stays at `relay.loombot.ai/client/`.
  The move to `loombot.ai` was going to happen for three reasons, and the strongest one dissolved: a service
  worker needs a root origin, but it needs IT and not the panel - `loombot.ai/sw.js` can be registered by the
  ACCOUNT page (which is already there), subscribe the person to push, and open a panel URL from the
  notification. So the migration, its cost (the panel joining the highest-privilege origin, where a bug in it
  could read the account cookie), and its ticket work all buy nothing. App pages stay on the relay, as
  before, and the third-party rule is unchanged. What is left behind is the ticket and the cross-origin
  renewal - both kept, and neither needing a migration to live with (card `t20261029-044226-1af0` fixes the
  renewal without moving anything). Card `t20261028-234824-2a90` is closed by this.
- **Two machines, one identity** - the relay's replacement rule is right and the machine parks on it; the
  bind IS the lock, and nothing else stops a second process on another port (section 2, and
  `~/.loom/library/two-machines-one-device-key-replace-each-other/`).
- **The presence fan-out** - solved by asking only where the answer could be yes: one call, not 84
  (section 5).

What is actually open now, all of it in section 5's one non-socket answer:

1. **Does a presence question wake the device's object, and how many does one page load cost?**
   NOTHING POLLS (measured 2026-10-29 in `apps/loom-account/src/flow.ts`: the call is made on every account
   page LOAD, and only where the answer could be yes). So the risk is not a poll loop but a page load: each
   question that reaches a device can wake its object, and the four-machine cap exists partly because "a
   device is not a row here - it is a Durable Object namespace and a presence call on every page load".
   What is still unmeasured is how many object wakes one page load causes at the cap.
2. **What does it answer when it does not know?** With silence as the only evidence, "not connected" is
   what a quiet-but-live device gets, which is section 4's problem in a different place: the answer needs
   a third value (unknown, or "transport there, application not answering" - the same distinction as the
   new close code).

**AND THE THIRD QUESTION IS DELETED RATHER THAN ANSWERED, because the socket list answers the question under it
(2026-10-31, commit `940b4a3`).** It asked "who is allowed to ask?" about a presence INFERENCE, and presence is
no longer inferred: the device's object holds the list of client sockets it is serving NOW, that list answers
`MAX_CLIENT_SOCKETS_PER_DEVICE` as its own `limit`, and the account page prints "1 of 3" from the relay's number
with a DISCONNECT per socket — and the tab that is disconnected is told so, by the relay, with `4007`. So the
answer to "who may ask" is that nobody has to: the only party that knows is the party that says, and what it
says is a list a person can act on. That is the presence question answered properly, at the socket, instead of
guessed at from silence. The two questions above stand on their own — they are about the MACHINE's socket, which
its object still infers from silence (section 4).
