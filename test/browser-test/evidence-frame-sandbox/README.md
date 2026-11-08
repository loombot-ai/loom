# The app frame's sandbox attribute: what it was, what it buys, what it cost

Measured 2026-11-06 by `test/browser-test/frame_sandbox_console.ts` — headless Chrome (Chrome for Testing),
the real panel document from the committed artifact, a real app page under loombot's real page contract
(`appPageSnippet`), and the stack the owner's console named: `drawTabs → refreshTabs → restoreOpenApps →
mountApp → makeFrame`.

Two folders, one capture:

- `before/` — the artifact at HEAD, whose `makeFrame` still called
  `setAttribute("sandbox", "allow-scripts allow-forms allow-same-origin allow-downloads")`
  (`--before /tmp/loom-before-tree`, a `git archive HEAD` extraction).
- `after/` — this tree's artifact, where the attribute is gone.

## The console, same capture code in both flavours

| viewport   | before                                                               | after |
| ---------- | -------------------------------------------------------------------- | ----- |
| 390 x 844  | 4 × `security/warning` "An iframe which has both allow-scripts and…" | 0     |
| 1280 x 800 | 4 × the same warning                                                 | 0     |

The four are two frame creations × two console entries each (the frame and its document). The `after` run
also carries a POSITIVE CONTROL: a throwaway iframe given the old attribute string, in the same document,
produces the warning exactly once — so "0" is a measurement of the frame, not of a dead listener.

## What the app still does, in both flavours and both viewports

| cell                                       | before                      | after              |
| ------------------------------------------ | --------------------------- | ------------------ |
| frames in the pool after the restore       | 1                           | 1                  |
| the frame's `sandbox` attribute            | the old token list          | `null`             |
| the app's own `__event` read               | answered (`action: "read"`) | answered           |
| a real mouse press on the app's own button | 1 press, drawn `1`          | 1 press, drawn `1` |
| the frame's `location.origin`              | the page's origin           | the page's origin  |

## Why the honest sandbox was not adopted (`noSameOrigin` in each `report.json`)

The same app page under `allow-scripts allow-forms allow-downloads` (no `allow-same-origin`), measured in
the same document by the same rig:

| what an app uses                   | shipped frame (same-origin)       | without `allow-same-origin` |
| ---------------------------------- | --------------------------------- | --------------------------- |
| `document.cookie`                  | the session cookie                | `THROWS SecurityError`      |
| `localStorage`                     | works                             | `THROWS SecurityError`      |
| its one `fetch` to `__event`       | `200`                             | `THROWS TypeError` (CORS)   |
| this panel's reads (`frameIsHome`) | `contentWindow.location.pathname` | `THROWS SecurityError`      |

And what the shipped attribute did NOT stop, measured from inside the frame: `parent.document` read the
panel's own text, and `frameElement.removeAttribute("sandbox")` succeeded — the frame's next document
loaded with no sandbox at all.

## Re-running

    # after (this tree)
    deno run -A test/browser-test/frame_sandbox_console.ts --evidence test/browser-test/evidence-frame-sandbox/after
    # before (any older tree, extracted)
    git archive HEAD | tar -x -C /tmp/loom-before-tree
    deno run -A test/browser-test/frame_sandbox_console.ts --before /tmp/loom-before-tree \
      --evidence test/browser-test/evidence-frame-sandbox/before

Screenshots: `panel-390x844.png` and `panel-1280x800.png` in each flavour, taken with the app on screen
after the restore.
