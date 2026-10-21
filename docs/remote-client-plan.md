> **History — all six steps below landed on 2026-10-17/18; the record is the commits.**

# The remote client: the real one, not a third one

Written 2026-10-17 after Xiaohu said, twice, that the page I built is unusable: _"那个页面根本用不了"_ and
_"loombot客户端应该和loomd几乎一样，一个走relay一个走直连"_. He is right, and the design already said
so - `docs/client-split.md` (2026-10-13) is the plan, and this file records only what is left to do and
what was learned by getting it wrong.

## What went wrong (so nobody repeats it)

`relay/peer/client_page.ts` (589 lines) + `relay/peer/client_shell.ts` (193) + `ui/` (186) is a THIRD
client: a new page with its own hand-written markup and CSS, sharing NOT ONE LINE with `client/` (5839
lines of panel, conversation and styles). The design's own words: **the two clients are ONE SOURCE with two
builds**, differing by the mount (`apiBase`: `/` locally, `/d/<device>/` on the edge).
`ui/README.md` even predicted this: _"two copies of a panel is how two pages come to disagree"_.

It is unusable in a concrete, measurable way: the session rows carry no click handler, no link and no
button, so a session cannot be opened or read; `client_page.ts:314` says it itself - _"THE ONE ACTION:
`POST /sessions`"_ - and `start()` returns silently when there is no connection.

## The seam, and it is already half-built

`client/panel.js` makes every request through ONE function, `authedFetch(url, init)` (`:1363`), which is a
bare `fetch(url, init)` plus a 401-renewal. `deviceMount()` (`:3293`) already derives the mount from
`location.pathname`. That is the design's `apiBase`, already there.

The relay side already has the pieces, and they are tested:

| what                                            | where                      |
| ----------------------------------------------- | -------------------------- |
| `LoomClient` (the client proper)                | `relay/peer/client.ts`     |
| `toResponse`, `TunnelRequest`, `TunnelResponse` | `relay/peer/peer_http.ts`  |
| `tunnelWebSocket`                               | `relay/peer/peer_ws.ts`    |
| `claimTicket`, `ticketFromSearch`               | `relay/peer/credential.ts` |

`toResponse(tunnelResponse)` is exactly what `authedFetch` needs: a real `Response`.

## The steps, each verifiable alone

1. **`client/remote.tunnel.js`** - the file that `client/remote.local.js` is the empty implementation of.
   `startRemote()` connects the tunnel; a `tunnelFetch(url, init)` turns a request into a `TunnelRequest`,
   sends it and answers `toResponse(...)`. A few dozen lines, not a page.
2. **The build** - `tools/page_build.ts` (esbuild, for loomd's own page) and `relay/peer/build.ts` (what the
   relay serves) must each resolve `client/` and `relay/peer/` in one bundle. The design lists this
   ("a module + two builds") and it is the real work.
3. **Locally first**: serve the edge build from a local static server and check it against the SAME loomd,
   same-origin, exactly as `docs/client-split-step2.md` step 2b says. Only then point it down a tunnel.
4. **Through the tunnel**: the relay serves the build at `/client/`, the page's `apiBase` is the tunnel,
   and the credential flow that already works (`credential_check.ts`, 42 checks) is what proves it.
5. **Retire the third client** - `client_page.ts`, `client_shell.ts` and the page half of `ui/`. Its
   TRANSPORT stays (`relay/peer/client.ts`, `peer_http.ts`, `peer_ws.ts` - all tested on their own).
6. **Then the per-build pruning the design asks for**: the remote build drops the local pairing panel and
   local-only routes; the local build drops the account/device UI (`client-split.md:122-123`, Xiaohu:
   _"本地面板只管本机"_).

## What is NOT to be done

- Do not write another page. The page is `client/`, and it is already written.
- Do not delete `/version` or call it dead: it is step **2a** of this plan and `loomd/version.ts` is the
  contract. (A cleanup pass on 2026-10-17 listed it as having no reader; that was correct about the reader
  and wrong about the route - the route is what THIS work reads.)
- Do not delete `client/remote.local.js`: it is the seam's empty implementation, and its two exports are
  exactly what a build substitutes.
