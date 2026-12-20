# building-a-loom-app: start it, and renaming it

Part of the `building-a-loom-app` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

## Start it

    await startWorker.mcp("tally", "deno", [
      "run", "-A", "<loom>/loom/library/building-a-loom-app/app_mcp.ts",
      "--dir", "<your app>/assets", "--rules", "<your app>/rules.ts",
      "--app", "tally",
    ]);

That is the whole of it. **There is no port and no id to assemble**, and nothing in loom could have told
you either: loombot's port is not published to a session, and a workspace id is a slug of the last path
segment with a collision suffix. The server finds `LOOM_BRIDGE_URL`/`LOOM_BRIDGE_TOKEN` in the environment
loom gives every MCP server, registers through them, and is told the rest.

**AN APP THAT KEEPS SOMETHING ACROSS RUNS SAYS SO AT THE MOUNT** — a fourth argument:

    await startWorker.mcp("bee", "deno", ["run", "-A", ".../app_mcp.ts", "--dir", dir, "--app", "bee"],
      { data: true });

Only then does loom create `~/.loom/app-data/<name>` — a sibling of `library/` on this machine rather than in
your workdir — and pass it as `LOOM_APP_DATA_DIR`. **OMIT IT AND THE VARIABLE IS ABSENT**, which is how the
app is told it keeps nothing durable; per-run state (`TMPDIR`) needs no declaration at all. Your `rules.ts`
reads the path itself and writes there only when it is present. A device preference belongs in the page's
`localStorage`, and what the AGENT should remember in the library — neither is this.

**`app_mcp.ts` imports `channel.ts` beside it**: the app-channel protocol — registration, the player socket and
its `?player`, the retry ladder, the idle facts, the log, the graceful unmount — which the file viewer shares, so
a protocol change is one edit. Mount it from the library where it stands; copying `app_mcp.ts` on its own leaves
that import dangling.

**`startWorker.mcp` REFUSES a command ending in `.ts`** — that suffix is `loadTools`' argument, and
the check exists so the wrong verb reads as the wrong verb instead of a 15s handshake timeout. So the
command is `deno` and the script is an argument. Optional flags:

    --app <name>         otherwise the asset directory's own name
    --dir <path>         the files handed to loombot; otherwise the CWD
    --rules <path>       otherwise <dir>/rules.ts — and if THAT is absent the app is static (below).
                         Named explicitly and missing or broken, the start FAILS: a typo is not static.
    --build "<cmd>"      sh -c <cmd> in the SERVER'S CWD (your workdir, not --dir) before EVERY
                         registration; a non-zero exit registers nothing
    --watch <path>       repeatable; a change rebuilds and republishes on its own (below)
    --state <path>       otherwise $TMPDIR/<app>/channel-state.json — TMPDIR being the RUN's scratch dir
                         (a server you start BY HAND, with no TMPDIR, falls back to <cwd>/.loom/app-state/)
    --log <path>         otherwise $TMPDIR/loom-app-mcp-<app>.log

**A registration that is refused kills the start**, on purpose: the cap, a name loombot will not serve, a
manifest with no `index.html`. The reason is in the log (below) and on the server's stderr, because the
alternative is a mount that "worked" and a tab that never appears.

### Renaming it: a TITLE, never a new name

Asked to "rename the app" (or "call the tab X"), re-register under the SAME name with a title:

    await workers.tally.publish({ title: "Budget planner" })   // the tab reads "Budget planner"

The NAME is the id, the URL and the worker you address; the title is only what the tab
shows. So a rename keeps the URL, and when the files did not change it keeps loombot's version too — an open
panel is relabelled in place, NOT reloaded, and loombot's version does not move. That is now the general rule
and not a rename's exception: ANY re-registration of the same bytes keeps the version, under any title
(`loombot/registered.ts` `register`, 2026-10-25). The title sticks across
later publishes; `publish({ title: "" })` goes back to the name. loombot trims it, refuses anything that is not
a string or is over 64 characters (the publish fails with its sentence and nothing changes), and renders it
as text, never markup. Restarting under a new NAME is not a rename: it is a second app with a new URL, and
the old tab goes when its server does. From your own channel code it is `ch.register({ title })`
(`channel.ts`, `RegisterOptions.title`), or `title` in `channel({...})` for the first registration.
