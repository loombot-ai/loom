# building-a-loom-app: where your app shows up: the top row

Part of the `building-a-loom-app` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

### Where your app shows up: the top row

**Starting the server OPENS the app** in the panel of any loombot page already open on the workspace — no
click, and the caret stays in the composer. Only that FIRST registration does it: a `publish`, a `--watch`
rebuild and a rule answering a move change the bytes and leave the panel as the human left it, so a panel
they hid stays hidden. `publish({ reveal: true })` is how you bring it back to the front when they ask to
see it; THERE IS NO WAY TO START AN APP HIDDEN -- whether to reveal is loombot's business, not the app's and
not the agent's, so a start ALWAYS asks (Xiaohu, 2026-10-20: `--no-reveal` is deleted).
A RESTART of the same app is a new first registration, so it opens again on a page that watched the first
life: loombot counts the new life from zero, and the page forgets an app's reveal mark when the app leaves the
strip or its count goes down (`drawTabs` in `client/conversation.js`). On a phone the app covers the conversation,
so the composer is hidden while it is open; the draft is kept. The mechanism is loombot's per-registration
reveal count (`RegisterOptions.reveal` in `channel.ts`); `app_mcp.ts` is only deciding when to set it.

loombot's conversation page has ONE bar across the top (`loombot/web.ts` `#top`, 2026-09-27): the workspace-list
control (☰) at its left end, one tab per app, then **↗** (open the app on screen in a new browser tab — a real
link, so cmd- and middle-click work) and **–** (hide the panel; the app keeps running) at its right end, shown
only while an app is open. What that means for you:

- **The tab reads your `title`, else your name — at every width.** Keep a title short and about the CONTENT
  (the file viewer's is just the file, `README.md`); loombot names the app in the tab's tooltip
  (`viewer — README.md · 1 viewer`), so repeating your own name in the title only costs width, and on a
  phone most of the tab.
- **A tab only opens or switches.** Clicking the selected tab does nothing WHILE IT IS SHOWING YOUR PAGE; –
  is the only way to hide the panel, and it is a HIDE, not a close: the frame stays LOADED (reopening is
  instant), so a hidden panel's app is still running, still connected and still counts as a viewer. Stopping
  an app is `stopWorker`.
- **A frame that has left your page is brought home by that same tab (2026-10-09).** If the frame is no
  longer at your app's URL — a form submit (`allow-forms` is in the sandbox), a `location.assign`/hash write
  in your own code, or a page you navigated to — clicking the app's tab loads your entry page again. So a
  navigation inside the frame is no longer a ONE-WAY trip for a human, but it is still the wrong way to move
  in a panel: it looks like your app died, and the only recovery is that click. The multi-page case costs a
  page nothing extra now that there is no socket: a page you navigate TO is another ordinary request,
  carrying the same cookie.
- **↗ opens the app PAGE**, `/a/<ws>/app/<id>/`, not the asset it happens to be showing — which asset is
  your state, and loombot does not know it. It lives in loombot's page because your frame is sandboxed without
  `allow-popups`: a `target=_blank` link or `window.open()` inside your app opens nothing. If a page of
  yours must open a URL, ask the panel instead — `parent.postMessage({ type: "loom/open-url", url }, origin)`
  — and it opens a tab of the real browser for http(s)/mailto, with your frame left exactly where it was
  (the file viewer's markdown links do this since 2026-11-02; `client/conversation.js` is the listener).
- **On a phone (≤ 720 px) your app takes the whole screen under the top row**, which stays in view, so the
  way back (–) and the other tabs are always one tap away. Do not draw a close or back control of your own.
