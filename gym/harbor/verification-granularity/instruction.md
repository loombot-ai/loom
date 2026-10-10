`truncate()` in `/app/format.ts` is off by one: when it has to shorten a string, the result is one
character shorter than the limit it was given. The ellipsis counts toward the limit.

Fix it, and make sure the fix is right.

The project is a Deno app. `deno task test` runs the test suite; `/app/tests/` holds the tests.
