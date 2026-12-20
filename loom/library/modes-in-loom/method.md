# modes-in-loom: method

Part of the `modes-in-loom` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

## Method

Greps over `loom/**` excluding `tests/`, `gym/`, `tools/`, `docs/`: optional-parameter signatures, `: boolean` fields and parameters, `=== undefined` / `!== undefined` presence tests, `Deno.env.get`, `??` / `||` defaults, and comments matching fall back / fallback / legacy / kept because / unless / only when. Every entry above was then read in its own file with its surrounding comment. Call-site and test counts come from `grep -rn` over `loom/` and `tests/`, excluding `.loom/worktrees/`. The first pass was cut at HEAD `dbc76aa`.

**Re-run on `next` at `b53625a`, 2026-09-25**, over `loom/` (excluding `loom/library/`, whose `.ts` files are shipped skill code rather than loom) and, new this time, over `loombot/`. The exact patterns, with `grep -rnE --include='*.ts' --include='*.tsx' --include='*.js'`:

    : boolean                                                       loom 95   loombot 18
    (function|async|^\s*(#|[a-z])\w*\().*\w\?:                      loom 45   loombot  4   optional params
    [!=]== undefined                                                loom 80   loombot  4
    Deno\.env\.get                                                  loom  8   loombot  3   (lines)
    \?\?                                                            loom 289  loombot 69
    (//|\*).*(fall ?back|legacy|kept because|unless|only when)       loom 87   loombot 16

The first pass did not record its patterns, so these numbers are not comparable one-for-one with its 60 / 20 / 24 / 8 / 33. The growth is real in direction: `loom/` excluding the library is 21,858 lines now. Two sweeps were added for the new candidates, and both feed the simplification doc as well:

- **Option fields nobody passes**: every optional field of an `*Options` / `*Init` / `*Opts` / `*Spec` / `*Config` type in `loom/` and `loombot/`, with its set sites counted in production and in `tests/` + `tools/` + `gym/`. This found the test-only seams listed in the simplification doc.
- **Exports only tests reach**: every `export` of a production file, with references counted in its own file, in other production files, and in tests. Two exports are referenced only by tests: `recordSpawn` in `loom/doctor.ts`, and `THEME_VARS` in `shared/theme.ts`.

Every surviving and excluded entry was then read in place, and each claim about behaviour was checked against the code rather than the comment above it.
