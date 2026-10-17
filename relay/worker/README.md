# The relay's Worker, and one Durable Object per device

This is the half of the relay that is not loomd: the edge that accepts a device's dial-out, keeps one Durable
Object per device id, and moves WebSocket messages between that one resident device socket and every browser that reaches that id. It is
the peer `relay/client.ts` has been waiting for.

    relay/worker/
      index.ts        the edge: device id out of the URL, the admission check, one lookup, the handshake to the object
      object.ts       RelayDevice - the object, the four properties that are the whole cost argument, and two circuit breakers
      routing.ts      the only three facts this relay reads (device id, the /device bit, the upgrade header)
      say.ts          the only two things it ever says: a log line, and a refusal
      workerd.ts      the runtime's own face (WebSocketPair, the auto-response pair, the 101), in one file
      contract.ts     the source contract for the four properties and the order of admission
      dev_check.ts    the hand-run rig: everything `wrangler dev` can prove, against real workerd
      wrangler.toml   the deployable

## Run it locally

    deno run -A relay/worker/dev_check.ts [--port 8789] [--keep]

It starts `wrangler dev`, drives real WebSockets through it (a device and several browsers, and a stranger
holding no key), and prints twenty-eight checks with their numbers.
It kills what it started, by pid, after reading `ps`. `--keep` leaves the server up so you can point a browser
at it. Nothing here needs a Cloudflare account, and **nothing here deploys anything**.

The automated half, which runs in the gate:

    deno test -A tests/relay_worker_test.ts tests/relay_worker_contract_test.ts

## What the Worker decides

Seven decisions, all made before an object exists, and each cheap and silent about the request. In order:

1. **A URL that names no device is a 404.** The id is the path segment after `/d/` and nothing else is read
   for it (`routing.ts`), so `..` or a 64-byte segment never reaches `idFromName`.
2. **A request that is not a WebSocket upgrade is a 426.**
3. **The DEVICE'S own path wants the device's key, and a handshake without it is a 403** (`relay/admission.ts`,
   `docs/relay-admission.md`). A device offers `Sec-WebSocket-Protocol: loom-relay.2, loom-admit.<token>`; the
   id in the path must be the first 128 bits of SHA-256 of the token. Missing, malformed, another device's, and
   two tokens are one answer, whose body names the rule and quotes nothing the client sent; the log line is
   the fixed `refused NOT_ADMITTED`. The check is in front of the call that wakes an object (contract rule
   `admission-before-object`), so a stranger costs one hash. The relay stores nothing: no registry, no list of
   valid ids. An id of any other length, such as 16 hex digits, fails this check like any other wrong id.
   **A phone or a client never holds that key**: it offers `loom-relay.2, loom-client.<lease>` instead, on a
   path of its own - the next two decisions.
4. **Every other path is the CLIENT'S, and only a NAMED CLASS of them is the client's at all** (`routing.ts`
   `isClientPath`): the one tunnel a client holds, `/panel`, and a session's own socket, `/a/<session>/ws`. A
   path below the device that is outside that class - `/stop`, `/v1/chat`, `/upload/...`, an app socket - is a
   403 with no signature check and no object woken, with the SAME body the credential refusal uses. MEASURED
   before it was narrowed (2026-10-17): on the credential alone every path below a device was admitted, so a
   lease could put `/stop` on the machine.
5. **A handshake on one of the client's paths wants ITS OWN credential, a client lease, and a 403 is ONE
   answer** - missing, mis-signed, for another device, expired, and a path outside the class are the same
   body (`this phone has no client lease for this device`). A revoked phone is refused by EXPIRY and not by a
   lookup: the account stops renewing the phone, so the lease in its hand runs out.
6. **The routing lookup:** `idFromName(deviceId)` is the whole routing table.
7. **The handshake is handed to the object**, which echoes only `loom-relay.2`. The token is never sent back.

What the object decides is not admission but behaviour: `MAX_PEERS_PER_DEVICE` browsers at once (503),
`MAX_JOINS_PER_MINUTE` admitted browsers in any sliding minute (429), and a browser that sends more than
`MAX_PEER_MESSAGES_PER_SECOND` in one second is closed with 1008. Those two counters live in memory and reset
when the object hibernates: they are circuit breakers, not a ledger.

## The four properties, and where each is kept

| property                              | why it is the design                                                                                                    | asserted by                                                                                                                                          |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `acceptWebSocket`, never `accept`     | a plain `accept()` keeps the object awake for the life of the socket; hibernation is what makes an idle connection free | contract rule `hibernation`, and the message path (an object that used `accept()` cannot find its peers with `getWebSockets()`, so nothing forwards) |
| the ping/pong auto-response           | loomd pings every 30 s; answered by the runtime it is free, answered by the object it is a billable request every 30 s  | contract rule `auto-response`, plus a construction test and the rig's check that the pong comes back and the browser gets nothing                    |
| who is connected is `getWebSockets()` | no routing table anywhere, and nothing durable but a browser's id on its socket                                         | contract rule `no-routing-table`, a host whose `storage` throws, and a test that wakes a second object over the same sockets                         |
| the frame path adds no messages       | every WebSocket message is a billed request; the relay adds only a 4-byte browser tag, and only towards the device      | a counted in-process test, and the rig's 200 in / 200 out                                                                                            |

`tests/relay_worker_contract_test.ts` also feeds the checker twenty-three BROKEN COPIES of these files, so a rule
that had quietly stopped matching fails rather than passing green.

**AND A BROKEN COPY CAN GO DEAD, which is the same failure one step further out.** Each case is a
`String.replace` on the file it breaks, so a REFORMAT of that file can leave a replacement matching nothing -
and a case that mutates nothing asserts nothing (`NOT RED`). One had: the names `index.ts` reads out of
`../lease.ts` were split one per line, and the case had been silently dead behind an earlier failure. The
anchor is now a shape that cannot drift (`import {`).

## What `wrangler dev` cannot prove

**Hibernation and wake-up.** A locally emulated object does not go away and come back the way a deployed one
does, so neither "an idle connection costs nothing" nor "the registration survives being thrown away" is
measured locally. The code is written so that both are properties rather than hopes - the object holds no socket
in a field, the pair is registered with the state, and the only thing it keeps is a socket attachment - but the
first real verification is a deploy, and that is a step somebody takes on purpose.

**The cost of a refusal, and the cost of the breakers, on Cloudflare.** The rig shows that a stranger wakes no
object (the `[relay] awake` count does not move) and that the 429 and the 1008 happen, on this machine's clock. It
cannot show what a stranger's 403 is billed as at the edge, nor that the counters reset on a real hibernation
rather than only on the emulator's wake; and in workerd the clock advances across I/O, so how closely a real
object's one-second window follows wall time is also a deploy-time fact.

The rig prints how many times the object announced itself locally. **That number is not the deployed wake
rate**, and it says so.

## The shapes

One host, one shape. A device dials, and a peer (a phone, a browser) reaches the same id:

    https://relay.loombot.ai/client/           THE CLIENT'S PAGE: one built document, markup + bundle inline
    wss://relay.loombot.ai/client/ws            its ONE socket, same origin, on a client lease

**THE ROOT WAS THE CLIENT'S PAGE UNTIL 2026-10-17, AND IT IS NOTHING NOW.** `/`, `/a/<id>` and `/settings`
were loomd's own three documents, rendered at the edge from `relay/worker/remote_assets.json`, with their
hashed files under `/__loom/...` and a service worker at `/__loom/sw.js` carrying their data calls down the
tunnel. That page, the artifact behind it and the worker are ONE RETIREMENT (the page refuses to start
without the registration), and the relay's answer at those paths is now its own 404: it routes by device id.
The text below is the relay's OWN reasoning and is left as it was written, so dates in it are the dates it
was written on -- where it says the client's page is the root, read `/client/`.
wss://relay.loombot.ai/d/<deviceId>/device the device's own connection, and only the device's key opens it
wss://relay.loombot.ai/d/<deviceId>/panel the one tunnel a phone or a client holds, on a client lease
wss://relay.loombot.ai/d/<deviceId>/a/<id>/ws a session's own socket, on the same client lease
wss://relay.loombot.ai/d/<deviceId>/<other> NOT the client's: a 403, whatever the handshake holds

**THE PAGE IS AT THE ROOT OF THE RELAY'S OWN HOST, AND THE TUNNEL IS ON THE SAME ONE** (2026-10-15, second
move; card t20261015-152157-drop). `relay.loombot.ai` is a SUBDOMAIN of the account's domain, and both halves
of that matter:

- THE ROOT IS THE CLIENT'S, so loomd's own root-absolute paths work -- a panel row is a real
  `<a href="/a/<id>">` (`loomd/page_boot.ts`), and on the first move's host (`loombot.ai/d/<deviceId>`, whose
  root belongs to the ACCOUNT) clicking one left this Worker and landed on the marketing page;
- THE TWO HOSTS ARE SAME-SITE, so the page's fifteen-minute renewal is a request from `relay.loombot.ai` to
  `loombot.ai` that the account's `SameSite=Lax` cookie RIDES ON. The cookie is NOT widened with `Domain=`:
  host-only for `loombot.ai` is enough, and the page's account calls are answered by ONE CORS origin
  (`apps/loom-account/src/http.ts`, which also says why this Worker does not proxy them instead).

The device id is still the routing key and still in the path -- `/d/<deviceId>/...` is the tunnel and every
request a service worker carries. What left the address is the LANDING PAGE's copy of it: the device comes out
of the credential the exchange signs.
`relay.loombot.dev` appears nowhere: it is unbound, it answers 530, and nothing points at it.

The id is in the path and not in the host because a route is host + path: `<deviceId>.<zone>` would want a DNS
record, a wildcard certificate and a route per device, while the path costs one route for every device there
will ever be. `wrangler dev` serves the same `/d/<deviceId>/...` from `127.0.0.1`, and the host is never read,
which is what makes the local rig evidence about the deployed relay.
The relay sends a device no name: its address is the `relay.url` it was configured with.

One device socket is resident; each browser has its own socket to the same object and its own session with
the device (hello, key, counters). A browser's connection is the whole of a phone session: the HTTP requests and
the panel WebSocket travel as streams inside it (`relay/http.ts`), which is why the relay only ever sees
WebSocket messages. The relay tells browsers apart by a random u32 id it chooses (never 0, unique among those
connected), puts it in front of each binary message on its way to the device, and takes it off what the device
sends back (`relay/protocol.ts` `tagMessage`/`untagMessage`). Three JSON texts ride the channel the relay already
uses for the device: `{"peer":"join"|"leave","id"}` from the relay and `{"peer":"drop","id"}` from the device.

- A device must offer the subprotocol `loom-relay.2`; the 101 echoes it, and a device without it gets a 426
  that says to update loomd and restart it.
- A browser arriving with no device is accepted and held, and gets its `join` when the device connects.
- The device socket going away, or being replaced by a second device socket, closes every browser with
  `4002` ("the device went away; dial again"). A browser leaving costs the device one `leave`.
- At most `MAX_PEERS_PER_DEVICE` browsers; the next gets a 503. A refused browser is not a join, so refusals
  cannot use up the minute's allowance.

## Deploying (a step, not a consequence)

1. `wrangler deploy` from this directory. The first deploy creates the `RelayDevice` class from the
   `[[migrations]]` entry; it is SQLite-backed because that is the only kind the free plan can create.
2. Nothing to add by hand for the domain this file binds: `wrangler.toml` binds `relay.loombot.ai` as a custom
   domain, and Cloudflare writes the DNS record and the certificate. THE PHONE AND THE MACHINE BOTH USE IT -
   the page, its files and the tunnel are one host, and no dashboard route is needed anywhere
   (card t20261015-152157-drop). THE OLD `loombot.ai/d/*` ZONE ROUTE IS REMOVED WITH THIS MOVE: nothing mints
   that address any more (`clients.ts` `phoneLink`), and what its removal breaks is a stale link or a bookmark
   of `/d/<id>?ticket=...`, which is a 404 rather than a page.
3. Point a device at `wss://relay.loombot.ai/d/<deviceId>/device`, where `<deviceId>` is the 32 hex digits its key
   makes (`deviceIdOfKey`; it is written into `~/.loom/config.json` as `relay.url`) and watch the Worker's log for `[relay] awake` and
   `[relay] device connected`.

The log lines are fixed prose: no device key, no token, no nonce, no payload byte, no cookie, and no device id. `say.ts`
is the only file that writes one, and both the unit test and the rig scan for exactly that.

## What is not here yet

- **The peer.** This Worker moves opaque frames; a phone still needs a client that speaks the inner protocol
  (the hello, the frame format, the streams) - the next slice, and it is a browser library rather than
  anything in here.
- **Any account, device record or revocation.** `idFromName(deviceId)` is the whole routing table and an id is
  valid when a key makes it, so nothing can be revoked here: a new key is a new id. What a holder of the key can
  do is reach the object; the identity boundary for content is the pinned device key at the inner layer
  (`docs/remote-access.md` 7).
- **A limit the device declares.** Streams live inside encrypted frames, which the relay cannot see; it counts
  what it can see (browsers, joins, messages).
- **Batching.** The relay cannot batch the frames it forwards: one WebSocket message is one frame, and a
  message carrying a second frame is refused `FRAME_TRAILING` by the far end (`protocol.ts`, measured in
  `tests/relay_worker_test.ts`). So the message count is the sender's to change, and the relay's job is the one
  it does - forward each message once, byte for byte, so a sender that later batches keeps its batch.
