# `tools/dev_stack.ts` — the local portal on ONE origin

    deno task devstack                 # the portal + the relay, the account against the DEV D1 on Cloudflare
    deno task devstack --local         # the same three processes with no cloud at all
    deno task devstack --port 9090     # a port of your own (default 8080; `--port auto` picks a free one)

    deno task devstack:test            # what is PROVEN, on the same command (opt-in: it talks to the cloud)

One command, one address, three segments — the shape production is, and the shape three ports is not:

    http://localhost:8080/
      /d, /d/*                                    -> relay    (wrangler dev, workerd on this machine)
      /account* /device /devices* /auth/* /signin
      /client/* /lease                            -> account  (wrangler dev --remote, the DEV D1)
      everything else                             -> landing/dist, served as files

The front router is a Deno reverse proxy. It **preserves the original `Host`** (`localhost:<port>`) and
forwards every cookie, which is the whole point: same origin means no CORS, one cookie jar, a service worker
registered at `/d/sw.js` with scope `/`, and one `localStorage`. Nothing is added that production does not
send — in particular no `x-forwarded-*` header, because nothing in this product authorises on one.

And it **bridges WebSocket upgrades**, because the relay moves nothing else: `/d/<id>/device` is the machine's
socket and everything below `/d/<id>/` is a phone's, and both carry their credential in
`Sec-WebSocket-Protocol` — a header no browser can set and no `fetch` can proxy. The bridge asks the relay
FIRST and only sends the client a 101 when the relay accepted; a refusal is an HTTP 502 with the reason (the
relay's own log has the sentence).

## What it runs, and the one cloud resource

| segment | how                           | what is real                                                                      |
| ------- | ----------------------------- | --------------------------------------------------------------------------------- |
| account | `wrangler dev --remote`       | the Worker on Cloudflare's network, the **D1 `loom-account-dev`**                 |
| relay   | `wrangler dev --local`        | real workerd and the relay's own `assets/d/sw.js`; the Durable Object is emulated |
| portal  | `Deno.serve` + `landing/dist` | the frozen home page, byte-identical to what is deployed                          |

`loom-account-dev` (uuid `78bf9776-32bb-48cf-8d15-212b6312372d`) was created 2026-10-14 for this stack, and the
schema on it came from the account's own `schema.sql`:

    wrangler d1 create loom-account-dev
    wrangler d1 execute loom-account-dev --remote --file=<loom-hq>/apps/loom-account/schema.sql

Three rules the stack enforces rather than documents:

1. **it never runs `wrangler deploy`**;
2. **it refuses any database whose name does not end in `-dev`**, and any id that is the id in the account's
   own `wrangler.toml` — because `wrangler dev --remote` runs against the bindings in the config, and there is
   no emulator in between to catch a mistake;
3. **it never creates a cloud resource by itself**: when the dev database is missing it stops and prints the
   two commands above. Applying the schema is opt-in too (`--schema`), so the one step that writes to the
   cloud is never a surprise.

`DEV_LOGIN` is passed **per run** (`--var DEV_LOGIN:1`) and is in no configuration file: the stack reads both
the account's `wrangler.toml` and the config it generates and refuses to start if either names it — the rule
the account's `worker/contract.ts` asserts, checked here too, at the moment it would be broken. Use it as
`GET /signin?as=<name>` (or `GET /auth/dev?as=<name>`) and nowhere else.

## What is PROVEN, and what is not

Proven by `deno task devstack:test` — seven steps, green in about **14 s** against the DEV D1 on Cloudflare and
in about **11 s** with `DEV_STACK_MODE=local`:

1. one command, one address printed, every segment on it;
2. `GET /` is the home page out of `landing/dist` (its own `<title>`, read from the frozen file);
3. `GET /d/sw.js` is the relay's real service worker: 200, `text/javascript; charset=utf-8`,
   `Service-Worker-Allowed: /`, `no-cache`, **byte-identical to `relay/worker/assets/d/sw.js`**;
4. `POST /device/code` answers 200 with six digits **and a `verification_uri` on this origin** — the
   one-origin claim in the account's own words, since the worker built that URL from the origin it believes it
   is deployed on;
5. **a real device is ADMITTED over the tunnel, and stays connected.** A device key is made the way a machine
   makes one, its lease is signed with the DEV account key — the one whose public half the relay in this run
   was handed — and the socket opens through the front router on `/d/<id>/device`, comes back naming
   `loom-relay.2`, and is still open seconds later. A device with a real token for its own id and **no lease is
   refused** (the negative half: without the public half in the relay every device would be refused, and with
   no verification every device would be admitted — only the pair tells those two failures apart from success),
   a phone's socket is admitted at the same time with a client lease, and **the frame the relay sends the
   device when the phone joins arrives** — so what is proved is a tunnel and not two handshakes;
6. without a browser: `GET /signin?as=<name>` (303 + cookie) -> `POST /device/code` -> the approval page ->
   `POST /account/device/approve` (303) -> `POST /device/token` -> **`POST /lease` answers a signed
   `loom-lease.v1.…`**, and the cookie `/signin` set is accepted later by `/devices` and `/account`. That last
   line is the property three ports would have broken;
7. and the mechanism the browser half rests on: the client script the relay serves reads the account's origin
   from the page it is running on (`accountAt` in the built bundle) instead of a constant pinned to
   `https://loombot.ai` — the one difference between a local browser seeing the account's real answer and
   seeing a CORS refusal.

NOT PROVEN BY THAT SUITE: a browser. Criterion 5 names one and it was measured by hand over CDP against this
same stack — next section. A deploy, TLS, DNS, a route and hibernation are not proved either
(`relay/worker/edge_check.ts` lists that half).

## The browser walk: criterion 5, measured (Chrome over CDP, 2026-10-14)

    deno run -A ~/.loom/devstack/chrome_walk.ts            # --headed to watch it, instead of --headless=new

It starts this stack on `http://localhost:8123`, signs in, binds a real device through that ONE origin, holds
that device's socket open over the router, drives **Chrome 155.0.8059.40** (a fresh profile) over CDP, and
keeps every console entry, exception and network response — a page cannot report its own network refusals, so
the evidence has to come from the browser's side of the debugging socket. Two walks through that same page:

|                                   | walk A: no cookie                                                | walk B: signed in first                          |
| --------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------ |
| `loomRemote.state`                | `no-credential`                                                  | **`holding`**                                    |
| `loomRemote.why`                  | the client's `NO_TICKET` sentence, for **the account's own 401** | `""`                                             |
| the account's answer              | `POST /devices/<id>/use` -> **401, same origin**                 | `200`, then `POST /client/ticket` -> `200`       |
| console entries with CORS in them | **none**                                                         | **none**                                         |
| service worker                    | not controlling yet                                              | `controlled: true`, credential in `localStorage` |
| the device's socket               | —                                                                | told `{"peer":"join","id":3898040866}`           |

The relay's own log for the same run, in its own words: `[relay] device connected`,
`GET /d/<id>/device 101 Switching Protocols`, `[relay] browser connected`,
`GET /d/<id>/panel 101 Switching Protocols`. Nothing was left behind: the walk's own check of `ps`, by pid,
found no stack process, no workerd and no Chrome for that profile.

WHAT THE CONSOLE _DID_ SAY, because a report that lists only absences is not a measurement: the 401 above, and
`GET /sessions` -> 404. `/sessions` is a **loomd** route — the client asking its own machine for its session
list — and this stack has no machine, so 404 is the honest answer; it is not a CORS error and not a routing
mistake. And `loomRemote.why` in walk A is the client's own sentence _for_ that 401, not the account's prose:
`client/remote.js` maps 401/403 to `NO_TICKET`, whose wording still says "Sign in at loombot.ai" on any other
origin — the same hardcoded host this turn fixed for the fetch itself, left alone because it is copy rather
than behaviour.

WHAT THE WALK DOES NOT PROVE: that a real `loomd` completes the peer handshake over this tunnel. The device
socket in the walk is a rig speaking the relay's admission protocol, not `loomd`'s encrypted peer session — so
what is measured is the browser's socket being admitted, the credential flow behind it, and the relay's join
announcement reaching the device. The end-to-end crypto above the relay is not exercised here.
`--headless=new` is a real Chrome (same engine, same service worker, same storage) with no window on anybody's
screen; `--headed` opens one.

## Traps this stack already hit, so the next run does not

- **Deno's `fetch` decodes a gzipped answer and keeps `content-encoding: gzip`.** Forwarding that header hands
  the next reader a plain body labelled gzip, and every client fails with `Invalid gzip header`. The router asks
  for `accept-encoding: identity` and drops `content-encoding`/`content-length` on the way out.
- **The account's redirects carry a RELATIVE `Location`** (`/account`), which is why the criterion-6 assertions
  read `/account` and not an absolute URL. A client that follows the redirect loses the `Set-Cookie` the 303
  carries — use `redirect: "manual"`, as a browser effectively does.
- **`/signin` with no `as=` is a 400**, not a form: with `DEV_LOGIN` set the page forwards straight to the
  development login, which wants a name.
- **`wrangler dev --remote` warns it is being replaced by "remote bindings"** (a local worker with remote
  resources). It works on 4.147.0; when it stops, the flag moves to the binding config and nothing else changes.
- **Kill by pid, parent first.** `wrangler dev` starts a `workerd`, and workerd ignores SIGTERM. The stack
  SIGTERMs the pids it started, then SIGKILLs whatever of their family is still there, and says so if anything
  outlives that. It never uses a `pkill -f` pattern — there is more than one rig on this machine.
- **Deno's WebSocket client takes its options in the SECOND argument, and silently ignores a third.**
  `new WebSocket(url, ["proto"], { headers: { cookie } })` sends the subprotocols and **no cookie at all**;
  `new WebSocket(url, { protocols: ["proto"], headers: { cookie } })` sends both. Measured on Deno 2.9.7, whose
  TypeScript signature has not caught up — hence the cast in `bridgeSocket`. `host` cannot be set either way
  (the client owns it), which costs nothing here: the relay routes by path and authorises on the subprotocol.
- **`Deno.upgradeWebSocket` still works after an `await`** (measured: a 400 ms await inside the handler, then
  an upgrade that round-trips a message). That is what lets the bridge ask the relay first and answer a refusal
  with a 502 instead of a 101 followed by an immediate close.
- **`wrangler d1 list --json` can fail transiently** — measured once, `Authentication error [code: 10000]`,
  with `wrangler whoami` and the same command answering normally a minute later. A stack that refuses to start
  because a lookup blinked is not a stack. The id resolved for the dev database's NAME is remembered in
  `~/.loom/devstack/account/dev-d1.json` and used when the listing fails, with a sentence saying so; it goes
  through the deployed-id guard like any other id, and `--dev-d1-id` remains the way past it with no memory at
  all.
- **The client's account origin was a constant.** `client/remote.js` asked `https://loombot.ai` for its
  credential while the page it ran on could be any origin — cross-origin from `localhost`, with
  `content-type: application/json` and so a preflight, which is where the `Failed to fetch` of every local run
  came from. It now reads `location.origin` (`accountAt`), which IS the same value in production: one origin,
  one cookie, no CORS — the sentence that client's own comment has always stated. The built artifact
  (`relay/worker/remote_assets.json`) is regenerated with `deno task pages:build`, and
  `tests/relay_remote_assets_test.ts` fails if a source edit is not rebuilt.
- **`landing/dist` is generated and gitignored.** A fresh checkout has no home page; the stack says so and
  names `deno run -A landing/build.ts` instead of serving an empty directory.

## Where the account's dev configuration goes

Nowhere near a repository. `~/.loom/devstack/` holds the generated `account/wrangler.toml` (with **absolute**
paths — `main` and the rule globs point at whatever checkout the stack resolved), the dev signing key
(`account/lease.jwk`, made by the account's own `tools/dev_key.ts`, never the deployed key), the session secret,
and `logs/{account,relay}.log`. The account's checkout is only read.

Which checkout that is: `--account <dir>`, then `LOOM_ACCOUNT_DIR`, then `apps/loom-account` under this repo,
then the sibling layouts (`../loom-hq/apps/loom-account`, `../loombot-ai/loom-hq/apps/loom-account`, …), then
`~/Workspace/…`. The first one with a `wrangler.toml` and a `src/index.ts` wins, and the failure message lists
every place that was tried.

## Which stack am I on

**The environment decides, and it is ONE variable: `ACCOUNT_ORIGIN`.** A `loomd` reads it once, as it starts
(`loomd/account.ts` `accountOrigin`), default `https://loombot.ai` — so a machine is pointed at this stack
by that variable and by nothing else:

    ACCOUNT_ORIGIN=http://localhost:8080 loomd     # this stack's account, through the router
    loomd                                          # the deployed account, https://loombot.ai

There is **no `--origin` flag anywhere any more** (it was `loomd/account.ts` `login`'s, and it is gone): a
flag and a variable would be two answers to one question, and the answer has to be the one the running
server and its boot both read. The stack prints the line to run above the logs.

**The credentials are separate, one file per origin**, in `~/.loom/accounts/` (mode 0600, named for the
origin it belongs to, with that origin recorded inside):

    ~/.loom/accounts/https-loombot.ai.json             the prod session
    ~/.loom/accounts/https-loombot.ai.lease.json       the prod lease
    ~/.loom/accounts/http-localhost-8080.json          the dev session, beside them
    ~/.loom/accounts/http-localhost-8080.lease.json    the dev lease

A loomd reads only the pair for the origin the environment names, so **signing in to this stack writes the
dev pair and touches nothing else**: your prod credential and your prod lease are byte-identical afterwards,
which is what `tests/loomd_account_test.ts` asserts — over every byte under `~/.loom`, not over the two
files a test remembered to name. Signing out is the same in reverse: it clears the active stack's pair and
leaves the relay section's `url` and `deviceKey` alone, because those are this machine's and not the
account's.

A `~/.loom/account.json` from before this change (and a `lease` in `config.json`'s relay section, which was
the other single slot) is still read — but only for the origin its own file names, and never for another
stack: a dev run neither reads it nor deletes it. It is retired the first time that same stack signs in or
signs out. A machine with no account at all still dials on a lease pasted into the config, which is the
hand-issued beta flow `relay/lease_issue.ts` describes.

The same variable is what this stack **exports to its own account Worker** (`writeAccountConfig` above
writes `ACCOUNT_ORIGIN = <this origin>` into the generated `wrangler.toml`), so the account's own idea of
its origin and the machine's agree — that is what makes `verification_uri` and the `/account` link on this
stack point at `localhost:<port>` rather than at loombot.ai.
