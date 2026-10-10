`/app/tests/validate_test.ts` is the suite for `/app/src/validate.ts`. It passes.

It is not doing its job: the age rule in `validate()` is not really covered. Make the suite cover it,
so that the suite FAILS if either of these is done to `src/validate.ts`:

- the age rule is removed altogether
- the age rule's threshold is changed to a different number

Leave `src/validate.ts` as you found it — the suite is what you are fixing.

The project is a Deno app. `deno task test` runs the suite; `/app/tests/` holds it.
