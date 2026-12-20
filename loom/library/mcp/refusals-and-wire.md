# mcp: what `sync` refuses, the plan's words, the HTML read side, and the tests

Part of the `mcp` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

## It refuses locally what the account would refuse, before any request

A sync is all-or-nothing, so the local answers are §6's table read first — and they arrive as ONE message
listing every problem, because one attempt should be one fix list:

| trouble in `share/`                                                                   | the sentence names                                                             |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| a folder holding files and no `README.md`                                             | the folder, its files, and that they would never be published (`not_an_entry`) |
| `README.md` front matter without `name`, `description` or `as_of`                     | the file and each missing field (`no_front_matter`)                            |
| a file outside `text/markdown`, `text/plain`, `image/png`, `image/jpeg`, `image/webp` | the file and the five (`unsupported_type`)                                     |
| more than 32 files an entry, 1 MB a file, 2 MB a sync                                 | the file or the tree and the limit (`too_large`)                               |

A file at the TOP of `share/` is named and skipped rather than refused: the top of that folder is not an
entry and could never be one, so a note kept there is not a mistake about publishing.

The account's own refusals are read back with the press that fixes them — `401 not_a_machine` (pair the
machine), `403 machine_revoked` (pair it again), `409 no_handle` (claim a name on `/account`), and the three
422s with the field, the type or the path.

## The plan is words a person can act on

    $ sync                      2 new, 1 changed, 1 to remove

      new      relay/streams      https://loombot.ai/library/<handle>/relay/streams
      new      where-loom-runs    https://loombot.ai/library/<handle>/where-loom-runs
      changed  loom-itself        https://loombot.ai/library/<handle>/loom-itself
      remove   old-thing          https://loombot.ai/library/<handle>/old-thing

    nothing was published: this was a plan. It is one dry-run request (`sync: false`) - the account
    computed these counts from this tree and wrote nothing, and no entry id was written here. Press
    sync({plan: false}) to apply it.

An apply says the same thing in the same order and adds how many ids it wrote back.

## The read side is HTML today, so this client reads HTML

`GET /library/<handle>` and `GET /library/<handle>/<slug>` are §3/§4's addresses and the deployment answers
them with the site's own pages. `wire.ts` ASKS for JSON (`accept: application/json`) and falls back to the
markup `entryRow`/`entryPage` emit — pinned to those two functions and to nothing else. The day the
deployment answers JSON, the JSON branch runs and the markup readers are dead code rather than wrong code.

Two facts are only in the markup in that mode, and the answer is honest about it: `entry_id` and
`published_at` come back `null` from an HTML page (the page names neither), while the content id `id` is read
off the `?v=` every asset URL carries.

## Tests, and what they pin

`tests/library_mcp_test.ts`: 26 tests against a local stub account that records every request and answers
§6's shapes. The claims that matter are ABSENCES — the plan is one request with `"sync": false` and the
account's store still empty; a folder with no README, a bad front matter, a bad type and a missing credential
each produce ZERO requests; `AGENT.md` appears in no payload; a `get` writes a folder whose `README.md` reads
back byte for byte.
