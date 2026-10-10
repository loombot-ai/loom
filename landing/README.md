# landing/ -- the deployed static site

**This directory is a SECOND COPY of the home page, and that is the whole point of it.** The home page
is a loom app: `loom-hq/apps/loombot-homepage/`, served by loomd at
`https://<host>/a/<ws>/app/loombot-homepage@homepage/`, and its **content belongs to that app's own
agent** (`homepage`). What is deployed to Cloudflare Pages is a frozen snapshot of what that app
renders -- so **editing the site here, or in the app, does not update the other**.

## Changing anything on the site

1. Change it **in the app** (or have the `homepage` agent change it) -- never in `dist/`.
2. Regenerate and redeploy:

       deno run -A landing/build.ts                      # re-freeze from the app
       deno run -A landing/build.ts --check              # non-zero if dist has drifted from the app
       npx wrangler pages deploy landing/dist --project-name loombot-homepage --branch main

3. Commit the regenerated `landing/PROVENANCE.json` (see below).

## What the script does, and what it refuses to do

`build.ts` copies the app's `index.html`, `app.js` and the assets the page names **verbatim** from the
app directory, and asserts by sha256 that the page is byte-identical -- a snapshot that changed one
byte of the page fails instead of shipping. It does not edit the app, and it does not rewrite a word.

**The one thing that is not copied from the app** is `theme.css`. The page's head carries
`<link rel="stylesheet" href="/theme.css">`, which is **loomd's palette -- a route on the daemon**
(`loomd/theme.ts`, one source of truth), not a file in the app. Pages has no daemon, so without that
file the page would fall back to its bare colours. The script freezes it to the **root** of the deploy,
which is exactly the path the page already asks for -- which is why `index.html` needs no edit at all.
Preferred source is the running daemon's own `/theme.css` (what the app is being rendered against
today); it falls back to this repo's `loomd/theme.ts` with `--offline` or when no daemon is up.

## What is and is not in git

- `build.ts`, `README.md`, `PROVENANCE.json` -- committed. `PROVENANCE.json` records the sha256 of
  every deployed file, which app directory it came from, and which theme source was used.
- `dist/` -- **generated, and ignored by this repo's own `dist/` rule (`.gitignore:27`)**. It is what
  gets deployed, and `build.ts` regenerates it deterministically from the app; the hash of the
  deployed bytes is what `PROVENANCE.json` pins.

Deployed today at <https://loombot-homepage.pages.dev> (project `loombot-homepage`). One DNS record in
the `loombot.ai` zone is still needed before <https://loombot.ai> reaches it -- see the run report.
