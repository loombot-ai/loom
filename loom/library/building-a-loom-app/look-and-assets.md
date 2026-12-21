# building-a-loom-app: assets cached by content, and looking like loombot

Part of the `building-a-loom-app` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

## Assets are cached by content, never by time

loombot serves every registered file with `cache-control: no-cache` and a strong ETag, the SHA-256 of its
bytes. A reload or a navigation revalidates each file and gets a 304 for anything unchanged, so a multi-page
app can share modules and css across pages freely, and republishing the WHOLE app to change one file is
cheap: only that file's ETag moves. Do not add version query strings (`app.js?v=3`) to force freshness —
loombot already guarantees it, and a query string defeats the 304s. There is no `max-age`, on purpose: a
stale `app.js` across a publish is the page-and-server drift registration exists to prevent.

**The version is what an open page is reloaded BY, and so it is the BYTES' number.** The panel reloads a
frame whose app's version moved (`client/conversation.js`), which is right for new bytes and wrong for
anything else — so a re-registration of the same files keeps the version it had (2026-10-25, card
t20261025-051703-9964). An MCP server is restarted by things that never touched a file, and before that rule
every such restart threw away what every open page of that app was showing.

**Types come from the extension, case-insensitively**: html, js/mjs, css, json/map, webmanifest, txt, md, csv,
xml, wasm, svg, png, jpg/jpeg, gif, webp, avif, ico, woff/woff2/ttf/otf, mp3/wav/ogg/m4a, mp4/webm, pdf.
Anything else — including a name with no dot — is `application/octet-stream`, which Chrome DOWNLOADS rather
than renders. A missing type belongs in `TYPES` in `loombot/apps.ts`, not in a `blob:` workaround. Not
supported yet: HEAD and `Range` requests, which matters for seeking in long audio or video.

## Make it LOOK like loombot: one line, and no colours of your own

    <link rel="stylesheet" href="/assets/theme.css">

loombot serves its own palette there (`shared/theme.ts`), same origin as your app's assets, above the cookie
gate — so it works inside the panel's iframe and in a standalone tab, before first paint, with no JS. Then
spend the variables: `--bg --fg --panel --line --dim --danger-fg --notice --ok`, and `--str --kw --num --fn`
for code. Both shipped examples here do exactly that, and `Canvas`/`CanvasText` fallbacks on `body` keep a
page readable if the stylesheet ever fails to load.

**Do not write a hex code, and do not ask the browser which theme it is in.** An app that guesses will
sometimes guess differently from the panel around it: on 2026-09-24 the file viewer came up dark inside a
light loombot, because Firefox tells a framed document that its preferred scheme is its EMBEDDER'S used
scheme (Chromium tells it nothing of the kind, which is why only one browser showed the bug). The link
inherits both the variables and the `color-scheme` declaration, so there is nothing left to disagree about.
There is no theme toggle in loombot and an app must not invent one — see `foldApp` and `#appclose` in `client/conversation.js`.
