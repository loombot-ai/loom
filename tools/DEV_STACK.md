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

Proven by `deno task devstack:test` — all five green, in about 11 s, twice in a row and once with `--local`:

1. one command, one address printed, every segment on it;
2. `GET /` is the home page out of `landing/dist` (its own `<title>`, read from the frozen file);
3. `GET /d/sw.js` is the relay's real service worker: 200, `text/javascript; charset=utf-8`,
   `Service-Worker-Allowed: /`, `no-cache`, **byte-identical to `relay/worker/assets/d/sw.js`**;
4. `POST /device/code` answers 200 with six digits **and a `verification_uri` on this origin** — the
   one-origin claim in the account's own words, since the worker built that URL from the origin it believes it
   is deployed on;
5. without a browser: `GET /signin?as=<name>` (303 + cookie) -> `POST /device/code` -> the approval page ->
   `POST /account/device/approve` (303) -> `POST /device/token` -> **`POST /lease` answers a signed
   `loom-lease.v1.…`**, and the cookie `/signin` set is accepted later by `/devices` and `/account`. That last
   line is the property three ports would have broken.

Not proven here, and not pretended: **criterion 5, a real browser** (a console with no CORS in it needs Chrome
or Safari — and the browser still has to be pointed at the stack by hand); **WebSocket upgrades** (`Deno.serve`
takes an upgrade for itself, so the relay's device socket `/d/<id>/device` does not cross the front router;
pages, assets and every JSON route do); a deploy, TLS, DNS, a route, hibernation — `relay/worker/edge_check.ts`
lists that half; and the relay runs **without `LEASE_PUBLIC_JWK`**, so it serves `/d/sw.js` and the remote
client while admitting no device.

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
