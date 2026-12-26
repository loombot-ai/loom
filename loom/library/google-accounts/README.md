---
name: google-accounts
description: "Read when a Gmail account or a Google Drive has to be reachable from an agent on this machine."
as_of: "2026-12-27"
---

# Google accounts an agent can reach

**Pick the entry below for the account the task needs, and follow its setup to the end before the first call.**
Each is a folder here: `read('<this folder>/<name>')`.

- [gmail](gmail/README.md) — when a Gmail account has to be reachable: the OAuth client, the state directory, the run script, and the traps.
- [drive](drive/README.md) — when a Google Drive has to be reachable: searching ALL of it (which `drive.file` cannot), Docs and Sheets as text, uploads.
